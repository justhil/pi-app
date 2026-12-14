"""Isolated Blender test project; never loads a user .blend or user add-ons."""
import bpy
from pathlib import Path
import time

root = Path.cwd()
bpy.context.preferences.view.show_splash = False
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=1)
body = bpy.context.object
body.name = 'Drive Housing'
body.scale = (1.2, 0.8, 0.9)
body.data.name = 'Shell'
body['internal'] = 'not exported'


def material(name, color):
    mat = bpy.data.materials.new(name)
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    mat.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = color
    return mat


ceramic = material('Warm ceramic', (0.77, 0.29, 0.035, 1))
steel = material('Steel', (0.1, 0.22, 0.34, 1))
# Exercise the real GLB embedded-texture path (including the packaged renderer's CSP).
texture = ceramic.node_tree.nodes.new('ShaderNodeTexImage')
texture.image = bpy.data.images.new('Calibration', width=128, height=128)
texture.image.generated_type = 'COLOR_GRID'
texture.image.pack()
ceramic.node_tree.links.new(texture.outputs['Color'], ceramic.node_tree.nodes.get('Principled BSDF').inputs['Base Color'])
body.data.materials.append(ceramic)
body.data.materials.append(steel)
body.data.polygons[2].material_index = 1
bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=.23, depth=.45, location=(-.28, 0, .59))
left = bpy.context.object
left.name = 'Output.A'
left.data.name = 'Sleeve'
left.parent = body
left.data.materials.append(steel)
right = left.copy()
right.name = 'Output A'
right.location.x = .28
bpy.context.collection.objects.link(right)
bpy.ops.wm.save_as_mainfile(filepath=str(root / (root.parent.parent.name + '.blend')))

if not bpy.app.background:
    start = time.monotonic()

    def spin():
        dt = time.monotonic() - start
        if dt > 70 or (root / 'stop').exists():
            bpy.ops.wm.quit_blender()
            return None
        body.rotation_euler.z = dt * 2
        body.rotation_euler.x = dt
        for area in bpy.context.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()
        return .008

    bpy.app.timers.register(spin)
