"""Run inside Blender: --background studio.blend --python-exit-code 1 --python blender-review.py -- -o studio.pi-review"""

import argparse
import base64
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import types
import uuid

import bpy


class ObjectIdentity:
    """Attach only review metadata, never the object's arbitrary custom properties."""

    is_critical = True

    def gather_node_hook(self, node, obj, _settings):
        if node.mesh is not None and obj is not None:
            node.extras = {'piObject': {
                'name': obj.name_full,
                'type': obj.type,
                'data': obj.data.name_full if obj.data else '',
                'parent': obj.parent.name_full if obj.parent else '',
                'materials': [slot.material.name_full for slot in obj.material_slots if slot.material],
            }}


SCENE_GLB_LIMIT = 128 * 1024 * 1024
REVIEW_LIMIT = 192 * 1024 * 1024
TEXEL_LIMIT = 128 * 1024 * 1024
NODE_LIMIT = 16384


def _image_texels(buf, mime):
    if mime == 'image/png' and len(buf) >= 24 and buf[:4] == b'\x89PNG':
        w, h = struct.unpack_from('>II', buf, 16)
        return w * h
    if mime == 'image/jpeg' and len(buf) >= 11 and buf[:2] == b'\xff\xd8':
        i = 2
        while i + 9 < len(buf) and buf[i] == 0xFF:
            marker = buf[i + 1]
            if 0xC0 <= marker <= 0xC3:
                h, w = struct.unpack_from('>HH', buf, i + 5)
                return w * h
            size = struct.unpack_from('>H', buf, i + 2)[0]
            if size < 2:
                break
            i += 2 + size
    return 0


def _scene_texels(glb, doc, bin_start):
    views = doc.get('bufferViews', [])
    total = 0
    for img in doc.get('images', []):
        bv = views[img['bufferView']]
        start = bin_start + bv.get('byteOffset', 0)
        total += _image_texels(glb[start:start + bv['byteLength']], img.get('mimeType', ''))
    return total


def _run_gltf_export(path, image_format='AUTO'):
    props = bpy.ops.export_scene.gltf.get_rna_type().properties
    extra = {}
    if 'export_image_format' in props:
        extra['export_image_format'] = image_format
    if image_format == 'JPEG' and 'export_jpeg_quality' in props:
        extra['export_jpeg_quality'] = 85
    status = bpy.ops.export_scene.gltf(
        filepath=str(path), export_format='GLB', use_active_scene=True, use_visible=True,
        export_extras=False, export_materials='EXPORT', export_yup=True, export_apply=True,
        export_animations=False, export_current_frame=True, export_skins=False, export_morph=False,
        export_cameras=False, export_lights=False, export_gpu_instances=False, **extra,
    )
    if 'FINISHED' not in status:
        raise RuntimeError('Blender glTF export did not finish')


def export_scene(path):
    # Blender discovers glTF user extensions on enabled modules. Register only for
    # this export, without installing an add-on or touching any source datablock.
    module = types.ModuleType('pi_review_' + uuid.uuid4().hex)
    module.glTF2ExportUserExtension = ObjectIdentity
    addons = bpy.context.preferences.addons
    entry = addons.new()
    sys.modules[module.__name__] = module
    restores = []
    try:
        entry.module = module.__name__
        _run_gltf_export(path, 'AUTO')
        glb = path.read_bytes()
        length = struct.unpack_from('<I', glb, 12)[0]
        doc = json.loads(glb[20:20 + length])
        texels = _scene_texels(glb, doc, 20 + length + 8)
        # Auto-compact oversized textures in-memory when raw PNG textures blow the review budget.
        if len(glb) > 28 * 1024 * 1024 or texels > TEXEL_LIMIT:
            for img in bpy.data.images:
                w, h = img.size[0], img.size[1]
                if img.has_data and max(w, h) > 2048:
                    scale = 2048.0 / max(w, h)
                    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
                    restores.append((img, w, h, list(img.pixels)))
                    img.scale(nw, nh)
            _run_gltf_export(path, 'JPEG')
            glb = path.read_bytes()
            length = struct.unpack_from('<I', glb, 12)[0]
            doc = json.loads(glb[20:20 + length])
    finally:
        for img, w, h, px in restores:
            img.scale(w, h)
            img.pixels[:] = px
        addons.remove(entry)
        del sys.modules[module.__name__]
    if len(glb) > SCENE_GLB_LIMIT:
        raise ValueError('Scene too large for a 192 MiB review')
    targets = [n for n in doc.get('nodes', []) if 'mesh' in n]
    if not targets or any('piObject' not in n.get('extras', {}) for n in targets):
        raise ValueError('No visible geometry or missing Blender object identity')
    if len(doc['nodes']) > NODE_LIMIT or any('uri' in item for field in ('buffers', 'images') for item in doc.get(field, [])):
        raise ValueError(f'Expected a self-contained scene with at most {NODE_LIMIT} nodes')
    return base64.b64encode(glb).decode('ascii')


def present(output, window_only=False, *, native=False):
    output = Path(output).absolute()
    if output.suffix != '.pi-review' or output.is_symlink():
        raise ValueError('Choose a separate .pi-review output')
    views = [] if native else [dict(id='Blender', title='Blender', kind='window', application='blender')]
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.pi-blender-') as tmp:
        if not window_only:
            scene = export_scene(Path(tmp) / 'scene.glb')
            views.extend([
                dict(id='Scene', title=bpy.context.scene.name_full, kind='scene', glb=scene),
                dict(id='Objects', title='Blender · Objects', kind='objects'),
            ])
        header = dict(format='pi-review/1', views=[v['id'] for v in views])
        data = (json.dumps(header) + '\n' + json.dumps(views, ensure_ascii=False, separators=(',', ':'))).encode()
        if len(data) > REVIEW_LIMIT:
            raise ValueError('Review exceeds 192 MiB')
        temp = Path(tmp) / 'snapshot'
        temp.write_bytes(data)
        os.replace(temp, output)


class Viewport:
    """Background Blender 5.2 on Windows. Call draw() at modeling checkpoints, on Blender's main thread."""

    width, height = 960, 540

    def __enter__(self):
        if not bpy.app.background or sys.platform != 'win32':
            raise RuntimeError('Use background Blender on Windows, or export with --native only')
        import ctypes
        import mmap
        import _winapi as win
        import gpu

        self.window, self.area = next(((w, a) for w in bpy.context.window_manager.windows
                                      for a in w.screen.areas if a.type == 'VIEW_3D'), (None, None))
        if not self.area or not hasattr(gpu, 'init'):
            raise RuntimeError('No background 3D viewport; use --native only')
        self.region = next(r for r in self.area.regions if r.type == 'WINDOW')
        # Both endpoints derive the local mapping from verified process identity, never a tool argument.
        times = [ctypes.c_uint64() for _ in range(4)]
        if not ctypes.windll.kernel32.GetProcessTimes(ctypes.c_void_p(win.GetCurrentProcess()),
                                                       *(ctypes.byref(t) for t in times)):
            raise ctypes.WinError()
        name = rf'Local\pi-canvas-blender-v1-{os.getpid()}-{times[0].value}'
        self.gpu = gpu
        self.win = win
        self.frame = None
        self.data = mmap.mmap(-1, 4 + self.width * self.height * 4, tagname=name)
        if self.data[:4] != bytes(4):
            self.data.close()
            raise RuntimeError('A viewport is already published by this process')
        self.events = []
        try:
            for suffix in ['-request', '-ready']:
                self.events.append(win.CreateEventW(0, False, False, name + suffix))
            self.data[:4] = b'PI01'
        except BaseException:
            self.close()
            raise
        return self

    def matrices(self, scene, graph):
        from mathutils import Matrix, Vector
        if scene.camera and scene.camera.type == 'CAMERA':
            camera = scene.camera.evaluated_get(graph)
            return camera.matrix_world.normalized().inverted(), camera.calc_matrix_camera(graph, x=self.width, y=self.height)
        # Do not insert a camera into a model just to preview it.
        points = [obj.matrix_world @ Vector(p) for obj in bpy.context.visible_objects
                  if obj.type in {'MESH', 'CURVE', 'SURFACE', 'FONT', 'META'} for p in obj.bound_box]
        lo, hi = (Vector([fn((p[i] for p in points), default=0) for i in range(3)]) for fn in (min, max))
        radius = max(0.001, (hi - lo).length * 0.58)
        direction = Vector((1, -1.5, 1.15)).normalized()
        eye = direction.to_track_quat('Z', 'Y').to_matrix().to_4x4()
        eye.translation = (lo + hi) * 0.5 + direction * radius * 3
        proj = Matrix.Diagonal((self.height / self.width / radius, 1 / radius, -0.25 / radius, 1.0))
        proj[2][3] = -0.75
        return eye.inverted(), proj

    def draw(self, timeout_ms=0, *, play=False):
        # One outstanding request. No viewer => no frame advance, GPU initialization or readback.
        if self.win.WaitForSingleObject(self.events[0], timeout_ms) != 0:
            return False
        import numpy as np
        if self.frame is None:
            self.gpu.init()
            self.frame = self.gpu.types.GPUOffScreen(self.width, self.height)
            self.start = time.monotonic()
        with bpy.context.temp_override(window=self.window, area=self.area, region=self.region):
            scene, layer, space = bpy.context.scene, bpy.context.view_layer, self.area.spaces.active
            if play:
                fps = scene.render.fps / scene.render.fps_base
                scene.frame_set(scene.frame_start + int((time.monotonic() - self.start) * fps) % max(1, scene.frame_end - scene.frame_start + 1))
            layer.update()
            view, proj = self.matrices(scene, bpy.context.evaluated_depsgraph_get())
            self.frame.draw_view3d(scene, layer, space, self.region, view, proj, do_color_management=True)
            with self.frame.bind():
                pixels = self.gpu.state.active_framebuffer_get().read_color(0, 0, self.width, self.height, 4, 0, 'UBYTE')
                rgba = np.frombuffer(pixels, dtype=np.uint8).reshape(self.height, self.width, 4)
                bgra = np.ndarray(rgba.shape, dtype=np.uint8, buffer=self.data, offset=4)
                bgra[:, :, :3] = rgba[::-1, :, 2::-1]
                bgra[:, :, 3] = 255
        self.win.SetEvent(self.events[1])
        return True

    def close(self):
        self.data[:4] = b'DONE'
        for event in self.events:
            self.win.SetEvent(event)
            self.win.CloseHandle(event)
        self.data.close()
        if self.frame:
            self.frame.free()

    def __exit__(self, *_):
        self.close()

    def play(self, seconds):
        scene = bpy.context.scene
        original = scene.frame_current, scene.frame_subframe
        try:
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                self.draw(100, play=True)
        finally:
            scene.frame_set(original[0], subframe=original[1])


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('-o', '--out', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--window-only', action='store_true', help='Prepare just the window selector without exporting geometry')
    mode.add_argument('--native', action='store_true', help='Export the interactive scene and objects without a window selector')
    mode.add_argument('--preview', type=int, metavar='SECONDS', help='Native export plus on-demand Windows background timeline preview (1–600 s)')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    if args.preview is not None and not 1 <= args.preview <= 600:
        parser.error('--preview must be between 1 and 600 seconds')
    present(args.out, args.window_only, native=args.native or args.preview is not None)
    if args.preview:
        with Viewport() as viewport:
            print('Blender viewport ready', flush=True)
            viewport.play(args.preview)
