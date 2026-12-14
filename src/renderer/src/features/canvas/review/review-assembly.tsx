import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import {
  Box3, BufferGeometry, DirectionalLight, DoubleSide, HemisphereLight, Line, LineBasicMaterial, Mesh,
  MeshStandardMaterial, PerspectiveCamera, Raycaster, Scene, Texture, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { RotateCcw } from '@renderer/components/icons'
import type { ReviewPose } from '@shared/canvas-review'
import type { Assembly } from './review-format'
import { modelNeedsFit } from './review-geometry'
import { bindReviewZoom, ReviewGesture, type ReviewInteraction } from './review-input'
import type { SceneModel } from './review-scene-format'
import type { ViewProps } from './review-session'

type ModelProps = ViewProps & ReviewInteraction & { view: Assembly | SceneModel; onStatus: (status: 'ready' | 'unsupported') => void }

function loadAssembly(view: Assembly): Mesh[] {
  const loader = new STLLoader()
  return view.parts.map(({ key, binary }, i) => {
    const color = ['#859faf', '#95afa3', '#b7c1cb', '#8799ab'][i % 4]
    const mesh = new Mesh(loader.parse(binary), new MeshStandardMaterial({ roughness: 0.64, side: DoubleSide, color }))
    mesh.name = key
    return mesh
  })
}

function disposeMeshes(meshes: Mesh[], materials = meshes.map(m => m.material)) {
  for (const geo of new Set(meshes.map(m => m.geometry))) geo.dispose()
  const textures = new Set<Texture>()
  for (const material of new Set(materials.flat())) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value)
    material.dispose()
  }
  for (const texture of textures) texture.dispose()
}

function openModel(
  canvas: HTMLCanvasElement, meshes: Mesh[], save: (camera: ReviewPose['camera']) => void,
  ready: () => void, suggestFit: (value: boolean) => void,
) {
  const scene = new Scene()
  const box = new Box3()
  const bounds = new Map<string, Box3>()
  const originals = meshes.map(m => m.material)
  const highlight = new MeshStandardMaterial({ roughness: 0.64, side: DoubleSide, color: '#ff9c42' })
  for (const mesh of meshes) {
    scene.add(mesh)
    const part = bounds.get(mesh.name) ?? new Box3()
    bounds.set(mesh.name, part.expandByObject(mesh))
    box.union(part)
  }
  const center = box.getCenter(new Vector3())
  const span = box.getSize(new Vector3()).length() || 1
  if (!Number.isFinite(span) || !center.toArray().every(Number.isFinite)) throw new Error('invalid_bounds')
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, canvas })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const origins = meshes.map(m => new Vector3().setFromMatrixPosition(m.matrix))
  const offsets = meshes.map(m => bounds.get(m.name)!.getCenter(new Vector3()).sub(center))
  let explosion = 0
  let isolated: Box3 | undefined, highlighted: string | undefined
  const camera = new PerspectiveCamera(35, 1, span / 10000, span * 100)
  camera.up.set(0, 0, 1)
  const controls = new OrbitControls(camera, canvas)
  const unbind = bindReviewZoom(canvas, controls)
  controls.minDistance = span * 0.005
  controls.maxDistance = span * 40
  const keyLight = new DirectionalLight(0xffffff, 2.3)
  keyLight.position.set(0.5, -1, 2)
  scene.add(new HemisphereLight(0xffffff, 0xb3bfca, 1.8), keyLight)
  const indicator = new Line(new BufferGeometry(), new LineBasicMaterial({ color: 0xff6236, depthTest: false }))
  indicator.renderOrder = 10
  indicator.visible = false
  scene.add(indicator)
  let frame = 0, sized = false, painted = false
  let savedCamera: ReviewPose['camera']
  let origin: ReviewPose['camera']
  function draw() {
    if (!frame && sized) frame = requestAnimationFrame(() => {
      frame = 0
      renderer.render(scene, camera)
      if (!painted) { painted = true; ready() }
    })
  }
  const checkFit = () => {
    const p = isolated ? isolated.getCenter(new Vector3()).lerp(center, -explosion) : center
    const size = isolated ? Math.max(isolated.getSize(new Vector3()).length(), controls.minDistance) : span
    // OrbitControls clamps distance on update. Recheck the requested camera after a resize.
    suggestFit((!!savedCamera || !!isolated) &&
      modelNeedsFit(savedCamera ?? snapshot(), [p.x, p.y, p.z], size, camera.aspect, camera.fov))
  }
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    sized = true
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h, false)
    if (!savedCamera && !origin) locate()
    checkFit()
    draw()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  function snapshot(): NonNullable<ReviewPose['camera']> {
    const { x, y, z } = camera.position, p = controls.target
    return [x, y, z, p.x, p.y, p.z]
  }
  const end = () => {
    const before = origin
    origin = undefined
    const next = snapshot()
    if (!before || !before.some((v, i) => Math.abs(v - next[i]) > 1e-7)) return
    savedCamera = next
    checkFit()
    save(next)
  }
  controls.addEventListener('start', () => { origin ??= snapshot() })
  controls.addEventListener('change', draw)
  controls.addEventListener('end', end)
  function locate(key?: string) {
    const part = key ? bounds.get(key) : undefined
    const length = part ? part.getSize(new Vector3()).length() || span : span
    const point = part ? part.getCenter(new Vector3()).lerp(center, -explosion) : center
    const eye = part ? camera.position.clone().sub(controls.target).normalize() : new Vector3(1, -1.5, 1.15).normalize()
    controls.target.copy(point)
    camera.position.copy(point).addScaledVector(eye, 1.9 * length / Math.min(camera.aspect, 1))
    controls.update()
    return snapshot()
  }
  const ray = new Raycaster()
  return {
    locate,
    cancel() {
      if (!origin) return
      // Reconnect only the controls. This releases their document drag listeners on blur or Esc.
      controls.disconnect()
      controls.connect(canvas)
      end()
    },
    zoomBy(factor: number) {
      if (!controls.enabled || origin) return
      origin = snapshot()
      camera.position.lerp(controls.target, 1 - 1 / factor)
      controls.update()
      end()
    },
    update({ pose, fixed }: ViewProps, active?: string) {
      controls.enabled = !fixed
      // A linked hover or save acknowledgement during a drag must never rewind the live orbit.
      if (!origin) {
        const next = pose.camera
        const actual = snapshot()
        if (!next && savedCamera && sized) locate()
        else if (next?.some((x,i) => Math.abs(x - actual[i]) > 1e-7)) {
          camera.position.fromArray(next)
          controls.target.fromArray(next, 3)
          controls.update()
        }
        savedCamera = next
      }
      const isolate = pose.isolate ? bounds.get(pose.isolate) : undefined
      const nextExplosion = (pose.explode ?? 0) * 2
      if (isolate !== isolated || nextExplosion !== explosion || active !== highlighted) {
        meshes.forEach((m,i) => {
          m.visible = !isolate || m.name === pose.isolate
          if (nextExplosion !== explosion) {
            m.position.copy(origins[i]).addScaledVector(offsets[i], nextExplosion)
            m.matrix.setPosition(m.position)
            m.matrixWorldNeedsUpdate = true
          }
          m.material = active === m.name ? highlight : originals[i]
        })
        isolated = isolate
        highlighted = active
        explosion = nextExplosion
      }
      if (!origin) checkFit()
      draw()
    },
    hit(x: number, y: number) {
      const r = canvas.getBoundingClientRect()
      ray.setFromCamera(new Vector2(2 * (x-r.left)/r.width-1, 1-2*(y-r.top)/r.height), camera)
      return ray.intersectObjects(meshes.filter(m => m.visible), false)[0]
    },
    line(points: Vector3[]) {
      indicator.visible = points.length === 2
      if (indicator.visible) {
        indicator.geometry.setFromPoints(points)
        indicator.geometry.computeBoundingSphere()
      }
      draw()
    },
    dispose() {
      observer.disconnect()
      unbind()
      controls.dispose()
      cancelAnimationFrame(frame)
      indicator.geometry.dispose()
      disposeMeshes(meshes, [...originals, highlight, indicator.material])
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}

export default function Model(props: ModelProps) {
  const { t } = useTranslation()
  const { view, pose, session, fixed, commit, onStatus, actions } = props
  const { selected, hover, focus } = useStore(session.store)
  const canvas = useRef<HTMLCanvasElement>(null)
  const model = useRef<ReturnType<typeof openModel>>()
  const [failed, setFailed] = useState(false)
  const [refit, suggestFit] = useState(false)
  const [points, setPoints] = useState<Vector3[] | null>(null)
  const [gesture] = useState(() => new ReviewGesture())
  const current = useRef(props)
  current.current = props
  useEffect(() => {
    let disposed = false
    const mount = async () => {
      const meshes = view.kind === 'scene' ? await (await import('./review-scene')).loadScene(view) : loadAssembly(view)
      if (disposed) { disposeMeshes(meshes); return }
      try {
        model.current = openModel(canvas.current!, meshes, camera => {
          const p = current.current
          if (!p.fixed) p.commit({ ...p.pose, camera })
        }, () => onStatus('ready'), suggestFit)
      } catch (error) {
        disposeMeshes(meshes)
        throw error
      }
      const state = session.store.getState()
      model.current.update(current.current, state.hover ?? state.selected)
    }
    void mount().catch(() => {
      if (!disposed) { setFailed(true); onStatus('unsupported') }
    })
    return () => {
      disposed = true
      model.current?.dispose()
      model.current = undefined
    }
  }, [view, onStatus, session])
  useLayoutEffect(() => { model.current?.update(current.current, hover ?? selected) }, [view, pose, fixed, selected, hover])
  useEffect(() => { model.current?.line(points ?? []) }, [points])
  const seen = useRef(focus)
  useEffect(() => {
    if (!focus || focus === seen.current) return
    seen.current = focus
    if (fixed || gesture.active || !model.current || !view.parts.some(p => p.key === focus.key)) return
    commit({ ...pose, isolate: pose.isolate ? focus.key : undefined, camera: model.current.locate(focus.key) })
  }, [focus, view, commit, pose, fixed, gesture])
  function cancelDrag() {
    if (!gesture.cancel(canvas.current)) return false
    model.current?.cancel()
    return true
  }
  function reset() {
    if (fixed || gesture.active) return
    commit({})
    setPoints(null)
  }
  useImperativeHandle(actions, () => ({
    cancelDrag, reset,
    cancelMeasure: () => { if (!points) return false; setPoints(null); return true },
    zoomBy: (factor: number) => { if (!fixed) model.current?.zoomBy(factor) },
  }))
  if (failed) return <div role="alert" className="m-auto">{t('canvas:review.unsupported')}</div>
  return <>
    <div data-review-tools="" className="rv-tools">
      <button disabled={fixed} aria-label={t('canvas:review.reset')} title={t('canvas:review.input.fit')}
        onClick={reset}><RotateCcw /></button>
      <button disabled={fixed || (!pose.isolate && !view.parts.some(p => p.key === selected))} aria-pressed={!!pose.isolate}
        onClick={() => { commit({ ...pose, isolate: pose.isolate ? undefined : selected }); setPoints(null) }}>{t('canvas:review.isolate')}</button>
      <label className="flex items-center gap-1">{t('canvas:review.explode')}
        <input type="range" min={0} max={1} step={0.01} className="w-16" value={pose.explode ?? 0} disabled={fixed}
          onChange={e => { setPoints(null); commit({ ...pose, explode: Number(e.target.value) }) }} /></label>
      <button aria-pressed={!!points} disabled={!!pose.explode} onClick={() => setPoints(points ? null : [])}>{t('canvas:review.measure')}</button>
    </div>
    <div className="relative min-h-0 flex-1">
      <canvas ref={canvas} className="absolute inset-0 size-full" data-review-model="" aria-label={view.title}
        style={{ cursor: points ? 'crosshair' : fixed ? 'default' : undefined }}
        onPointerDownCapture={e => {
          if (!model.current || !gesture.begin(e)) { e.stopPropagation(); return }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={e => { gesture.move(e) }}
        onPointerCancel={e => { if (gesture.has(e.pointerId)) cancelDrag() }}
        onLostPointerCapture={e => { if (gesture.has(e.pointerId)) cancelDrag() }}
        onPointerUp={e => {
          if (!gesture.end(e)) return
          const hit = model.current?.hit(e.clientX, e.clientY)
          if (points && !pose.explode) {
            if (hit) setPoints(points.length === 1 ? [points[0], hit.point] : [hit.point])
          } else session.select(hit?.object.name)
        }} />
      {refit && !fixed && <button type="button" className="rv-refit" data-review-tools="" onClick={() => {
        if (pose.isolate && model.current) commit({ ...pose, camera: model.current.locate(pose.isolate) })
        else reset()
      }}>
        <RotateCcw />{t('canvas:review.input.fit')}
      </button>}
      {points && <output className="rv-label">{t('canvas:review.approx')} · {points.length === 2 ? '≈ ' + (view.kind === 'scene' ? points[0].distanceTo(points[1]).toPrecision(4) + ' BU' : points[0].distanceTo(points[1]).toFixed(2) + ' mm') : points.length + ' / 2'}</output>}
    </div>
  </>
}
