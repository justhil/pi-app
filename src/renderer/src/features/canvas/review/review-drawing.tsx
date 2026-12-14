import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import type { ReviewDrawing } from '@shared/canvas-review'
import { RotateCcw } from '@renderer/components/icons'
import { reviewWheelOwner } from '../canvas-navigation'
import type { ViewProps } from './review-session'
import { anchoredDrawingPose, drawingDistance, fit, hitTarget, type DrawingAnchor, type Point } from './review-geometry'
import { ReviewGesture, type ReviewInteraction } from './review-input'

const Layer = memo(function Layer({ svg, bounds }: { svg: string; bounds: ReviewDrawing['bounds'] }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [svg])
  return url ? <image href={url} x={bounds[0]} y={bounds[1]} width={bounds[2]} height={bounds[3]} /> : null
})

export function Drawing({ view, pose, fixed, session, commit, actions }: ViewProps & ReviewInteraction & { view: ReviewDrawing }) {
  const { t } = useTranslation()
  const svg = useRef<SVGSVGElement>(null)
  const [gesture] = useState(() => new ReviewGesture())
  const drag = useRef<DrawingAnchor>()
  const [measure, setMeasure] = useState<Point[] | null>(null)
  const { hover, selected, focus } = useStore(session.store)
  const [x, y, w, h] = view.bounds
  const initial = useMemo(() => fit(view), [view])
  const zoom = pose.zoom ?? initial.zoom ?? 1
  const center: Point = pose.center ?? initial.center ?? [x+w/2, y+h/2]
  const hidden = useMemo(() => new Set(pose.hidden), [pose.hidden])
  const targets = useMemo(() => view.targets.filter(p => !p.layer || !hidden.has(p.layer)), [view, hidden])
  const active = hover ?? selected
  const matches = useMemo(() => active ? targets.filter(p => p.key === active) : [], [active, targets])
  const seen = useRef(focus)
  useLayoutEffect(() => {
    if (!focus || focus === seen.current) return
    seen.current = focus
    if (fixed || gesture.active || !view.targets.some(p => p.key === focus.key)) return
    const layers = new Set(view.targets.filter(p => p.key === focus.key).map(p => p.layer))
    commit({ ...pose, ...fit(view, focus.key), hidden: pose.hidden?.filter(l => !layers.has(l)) })
  }, [focus, view, pose, commit, fixed, gesture])

  function local(e: { clientX: number; clientY: number }) {
    const r = svg.current!.getBoundingClientRect()
    const scale = zoom * Math.min(r.width / w, r.height / h)
    const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2
    const point: Point = [center[0] + dx / scale, center[1] + dy / scale]
    return { point, scale, dx, dy, zoom }
  }
  function beginDrag() {
    const metrics = gesture.metrics()
    drag.current = { ...local(metrics), distance: metrics.distance }
  }
  function cancelDrag() {
    drag.current = undefined
    return gesture.cancel(svg.current)
  }
  function reset() {
    if (fixed || gesture.active) return
    commit({ center: [x+w/2, y+h/2], zoom: 1 })
    setMeasure(null)
  }
  useImperativeHandle(actions, () => ({
    cancelDrag, reset,
    cancelMeasure: () => { if (!measure) return false; setMeasure(null); return true },
    zoomBy: (factor: number) => {
      if (!fixed && !gesture.active) commit({ ...pose, center, zoom: Math.min(192, Math.max(.25, zoom * factor)) })
    },
  }))
  const unit = Math.max(w / 600, h / 365) / zoom
  // Panning and linked hover do not alter the thousands of static target markers.
  const markers = useMemo(() => targets.filter(p => !p.end && p.r > unit * 0.3).map((p,i) =>
    <circle key={i} cx={p.x} cy={p.y} r={Math.min(p.r, unit * 1.7)} strokeWidth={unit * .7} opacity=".65" />
  ), [targets, unit])
  const radius = unit * 5
  const distance = measure?.length === 2 ? drawingDistance(measure[0], measure[1], view.mmPerUnit) : null
  return <>
    <div className="rv-tools" data-review-tools="">
      <button disabled={fixed} title={t('canvas:review.input.fit')} aria-label={t('canvas:review.reset')}
        onClick={reset}><RotateCcw /></button>
      {view.layers.length > 1 && view.layers.map(l => <button key={l.name} data-layer={l.name} disabled={fixed}
        aria-pressed={!hidden.has(l.name)} onClick={() => {
          const next = new Set(hidden)
          if (next.has(l.name)) next.delete(l.name); else next.add(l.name)
          if (next.size < view.layers.length) commit({ ...pose, hidden: [...next] })
        }}>{l.name}</button>)}
      {view.mmPerUnit && <button aria-pressed={!!measure} onClick={() => setMeasure(measure ? null : [])}>
        {t('canvas:review.measure')}</button>}
      <span className="ml-auto tabular-nums">{zoom.toFixed(1)}×</span>
    </div>
    <div className="relative min-h-0 flex-1 overflow-hidden bg-white">
      <svg ref={svg} data-review-plot="" aria-label={view.title} className="absolute inset-0 size-full touch-none" style={{ cursor: measure ? 'crosshair' : hover ? 'pointer' : fixed ? 'default' : 'grab' }}
        viewBox={[center[0]-w/(2*zoom), center[1]-h/(2*zoom), w/zoom, h/zoom].join(' ')}
        onPointerDown={e => {
          if (e.button !== 0 || !gesture.begin(e)) return
          e.currentTarget.setPointerCapture?.(e.pointerId)
          beginDrag()
        }}
        onPointerMove={e => {
          const start = drag.current
          if (!start) {
            if (e.buttons || e.pointerType === 'touch') return
            const { point, scale } = local(e)
            return session.hover(hitTarget(targets, point, 4/scale))
          }
          if (!gesture.move(e) || fixed) return
          const metrics = gesture.metrics()
          const { dx, dy } = local(metrics)
          const factor = start.distance ? metrics.distance / start.distance : 1
          commit({ ...pose, ...anchoredDrawingPose(start, dx, dy, factor) })
        }}
        onPointerLeave={() => session.hover()}
        onPointerCancel={e => { if (gesture.has(e.pointerId)) cancelDrag() }}
        onLostPointerCapture={e => { if (gesture.has(e.pointerId)) cancelDrag() }}
        onPointerUp={e => {
          if (!gesture.has(e.pointerId)) return
          const tap = gesture.end(e)
          if (gesture.active) beginDrag()
          else drag.current = undefined
          if (!tap) return
          const { point, scale } = local(e)
          if (measure) setMeasure(measure.length === 1 ? [measure[0], point] : [point])
          else session.select(hitTarget(targets, point, 5/scale))
        }}
        onWheel={e => {
          if (fixed || gesture.active || !e.deltaY || reviewWheelOwner(e.target) !== 'viewport') return
          const anchor = local(e)
          commit({ ...pose, ...anchoredDrawingPose({ ...anchor, distance: 0 }, anchor.dx, anchor.dy, Math.exp(-e.deltaY * 0.0025)) })
        }}>
        {view.layers.map(l => hidden.has(l.name) ? null : <Layer key={l.name} svg={l.svg} bounds={view.bounds} />)}
        <g pointerEvents="none" stroke="#006ddb" strokeWidth={unit * 1.8} fill="#4aa3ff" fillOpacity=".16">
          {markers}
          {matches.map((p,i) => p.end ? <line key={i} data-match="" x1={p.x} y1={p.y} x2={p.end[0]} y2={p.end[1]} strokeWidth={Math.max(unit*3, p.r*2)} /> :
            <circle key={i} data-match="" cx={p.x} cy={p.y} r={Math.max(radius, p.r)} />)}
        </g>
        {measure && <g pointerEvents="none" stroke="#db3c12" strokeWidth={unit * 1.5} fill="white">
          {measure.map(([u,v],i) => <circle key={i} cx={u} cy={v} r={unit * 3} />)}
          {measure.length === 2 && <line x1={measure[0][0]} y1={measure[0][1]} x2={measure[1][0]} y2={measure[1][1]} />}
        </g>}
      </svg>
      {active && !matches.length && <span className="rv-label">{t('canvas:review.unlinked')}</span>}
      {distance != null && <output className="rv-label">{distance.toFixed(3)} mm</output>}
    </div>
  </>
}
