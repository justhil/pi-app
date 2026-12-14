import type {
  CanvasBoardBackground,
  CanvasBoardBackgroundPattern,
  CanvasBoardNode,
  CanvasBoardPaperTone,
  CanvasInkPoint,
  CanvasInkStroke,
} from '@shared/canvas-types'
import {
  buildFreehandPathData,
  buildBoardExportSvg,
  buildPerfectFreehandOptions,
  compactInkPoints,
  computeStrokeBBox,
  detectRealPressure,
  getSvgPathFromOutline,
  normalizeInkStroke,
  resolveInkColor,
  round1,
  round3,
  strokeBBox,
  summarizeInkRegions,
  arrowWings,
  traceRibbonOutlineToSink,
  type InkBBox,
} from '@shared/canvas-board-engine'

export {
  buildFreehandPathData,
  buildBoardExportSvg,
  buildPerfectFreehandOptions,
  compactInkPoints,
  computeStrokeBBox,
  detectRealPressure,
  getSvgPathFromOutline,
  normalizeInkStroke,
  resolveInkColor,
  round1,
  round3,
  strokeBBox,
  summarizeInkRegions,
  type InkBBox,
}
export {
  recognizeFreehandShape,
  shapeToInkStroke,
  type Pt2D,
  type RecognizedCanvasShape,
  type RecognizedShapeKind,
} from '@shared/canvas-shape-recognizer'

export const INK_COLOR_PRESETS = [
  { id: 'ink', label: '默认墨色', value: 'ink', swatch: 'var(--text-primary)' },
  { id: 'crimson', label: '红', value: '#e11d48', swatch: '#e11d48' },
  { id: 'cobalt', label: '蓝', value: '#2563eb', swatch: '#2563eb' },
  { id: 'emerald', label: '绿', value: '#059669', swatch: '#059669' },
  { id: 'amber', label: '橙', value: '#d97706', swatch: '#d97706' },
  { id: 'violet', label: '紫', value: '#7c3aed', swatch: '#7c3aed' },
] as const

export const HIGHLIGHTER_COLOR_PRESETS = [
  { id: 'hl-yellow', label: '荧光黄', value: '#facc15', swatch: '#facc15' },
  { id: 'hl-green', label: '荧光绿', value: '#4ade80', swatch: '#4ade80' },
  { id: 'hl-cyan', label: '荧光青', value: '#38bdf8', swatch: '#38bdf8' },
  { id: 'hl-pink', label: '荧光粉', value: '#fb7185', swatch: '#fb7185' },
] as const

export const INK_SIZE_PRESETS = [2, 3.5, 6, 11] as const
export const HIGHLIGHTER_SIZE_PRESETS = [14, 22, 32] as const
export const ERASER_SIZE_PRESETS = [12, 24, 42] as const

/**
 * Same variable-width ribbon outline as `buildFreehandPathData`, built straight into a `Path2D`.
 * Skipping the SVG string format + parse halves the cost of redrawing long wet strokes at high Hz.
 */
export function buildFreehandPath2D(stroke: CanvasInkStroke): Path2D | null {
  if (stroke.points.length === 0 || typeof Path2D === 'undefined') return null
  const path = new Path2D()
  const ok = traceRibbonOutlineToSink(stroke, path)
  return ok ? path : null
}

/**
 * Outline cache for committed strokes, keyed by the stroke object itself. Moving, scaling or
 * splitting a stroke always produces a new object, so a cached outline can never be drawn at a
 * stroke's old position, and entries go away with the strokes they belong to.
 */
export type InkPathCache = WeakMap<CanvasInkStroke, Path2D>

/** Render a single stroke directly onto a CanvasRenderingContext2D in world coordinates. */
export function drawInkStrokeToContext(
  ctx: CanvasRenderingContext2D,
  stroke: CanvasInkStroke,
  resolvedForeground: string,
  pathCache?: InkPathCache,
  opts?: { isDarkSurface?: boolean; predictedTail?: readonly CanvasInkPoint[] },
): void {
  if (!stroke.points.length) return
  const isLaser = stroke.brush === 'laser'
  const color = isLaser ? '#f43f5e' : resolveInkColor(stroke.color, resolvedForeground, opts?.isDarkSurface)
  const opacity = stroke.opacity ?? (stroke.tool === 'highlighter' ? (opts?.isDarkSurface ? 0.42 : 0.34) : 1)

  ctx.save()
  ctx.globalAlpha = opacity
  if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = opts?.isDarkSurface ? 'screen' : 'multiply'
  }

  // Laser pointer ephemeral trail: luminous red halo + white-hot core
  if (isLaser) {
    const allPts = opts?.predictedTail?.length ? [...stroke.points, ...opts.predictedTail] : stroke.points
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(allPts[0][0], allPts[0][1])
    for (let i = 1; i < allPts.length; i++) ctx.lineTo(allPts[i][0], allPts[i][1])
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.32)'
    ctx.lineWidth = Math.max(8, stroke.size * 2.6)
    ctx.stroke()
    ctx.strokeStyle = '#e11d48'
    ctx.lineWidth = Math.max(3, stroke.size)
    ctx.stroke()
    ctx.strokeStyle = 'rgba(255, 241, 242, 0.9)'
    ctx.lineWidth = Math.max(1.2, stroke.size * 0.38)
    ctx.stroke()
    ctx.restore()
    return
  }

  if (stroke.tool === 'pen' || stroke.tool === 'highlighter') {
    if (stroke.brush === 'dashed') {
      const allPts = opts?.predictedTail?.length ? [...stroke.points, ...opts.predictedTail] : stroke.points
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(1.2, stroke.size)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.setLineDash([Math.max(7, stroke.size * 2.8), Math.max(5.5, stroke.size * 2.1)])
      ctx.beginPath()
      ctx.moveTo(allPts[0][0], allPts[0][1])
      for (let i = 1; i < allPts.length; i++) ctx.lineTo(allPts[i][0], allPts[i][1])
      ctx.stroke()
      ctx.restore()
      return
    }

    const hasPredicted = Boolean(opts?.predictedTail && opts.predictedTail.length > 0)
    const renderTarget: CanvasInkStroke = hasPredicted
      ? { ...stroke, points: [...stroke.points, ...opts!.predictedTail!] }
      : stroke
    let path2d = !hasPredicted ? (pathCache?.get(stroke) ?? null) : null
    if (!path2d && typeof Path2D !== 'undefined') {
      path2d = buildFreehandPath2D(renderTarget)
      if (!path2d) {
        ctx.restore()
        return
      }
      if (!hasPredicted) {
        pathCache?.set(stroke, path2d)
      }
    }
    ctx.fillStyle = color
    if (path2d) {
      ctx.fill(path2d)
    } else {
      ctx.strokeStyle = color
      ctx.lineWidth = stroke.size
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.moveTo(renderTarget.points[0][0], renderTarget.points[0][1])
      for (let i = 1; i < renderTarget.points.length; i++) {
        ctx.lineTo(renderTarget.points[i][0], renderTarget.points[i][1])
      }
      ctx.stroke()
    }
    ctx.restore()
    return
  }

  // Geometric shapes: line, arrow, rect, ellipse (points[0] = start, points[last] = end)
  const start = stroke.points[0]
  const end = stroke.points[stroke.points.length - 1]
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = Math.max(1.5, stroke.size)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (stroke.brush === 'dashed') {
    ctx.setLineDash([Math.max(7, stroke.size * 2.8), Math.max(5.5, stroke.size * 2.1)])
  }

  if (stroke.tool === 'line' || stroke.tool === 'arrow') {
    ctx.beginPath()
    ctx.moveTo(start[0], start[1])
    ctx.lineTo(end[0], end[1])
    ctx.stroke()

    if (stroke.tool === 'arrow') {
      ctx.setLineDash([])
      ctx.beginPath()
      for (const [x, y] of arrowWings(start, end, stroke.size)) {
        ctx.moveTo(end[0], end[1])
        ctx.lineTo(x, y)
      }
      ctx.stroke()
    }
  } else if (stroke.tool === 'rect') {
    const x = Math.min(start[0], end[0])
    const y = Math.min(start[1], end[1])
    const w = Math.abs(end[0] - start[0])
    const h = Math.abs(end[1] - start[1])
    const r = Math.min(8, w / 4, h / 4)
    ctx.beginPath()
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r)
    } else {
      ctx.rect(x, y, w, h)
    }
    ctx.stroke()
  } else if (stroke.tool === 'ellipse') {
    const cx = (start[0] + end[0]) / 2
    const cy = (start[1] + end[1]) / 2
    const rx = Math.max(1, Math.abs(end[0] - start[0]) / 2)
    const ry = Math.max(1, Math.abs(end[1] - start[1]) / 2)
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()
}

/** Distance from point P to line segment AB. */
export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function strokeHitByPoint(stroke: CanvasInkStroke, x: number, y: number, radius: number): boolean {
  const b = strokeBBox(stroke)
  const r = radius + stroke.size * 0.5
  if (x < b.minX - r || x > b.maxX + r || y < b.minY - r || y > b.maxY + r) return false

  if (stroke.tool === 'rect' && stroke.points.length >= 2) {
    const [a, c] = [stroke.points[0], stroke.points[stroke.points.length - 1]]
    const x1 = Math.min(a[0], c[0])
    const y1 = Math.min(a[1], c[1])
    const x2 = Math.max(a[0], c[0])
    const y2 = Math.max(a[1], c[1])
    return (
      pointToSegmentDistance(x, y, x1, y1, x2, y1) <= r ||
      pointToSegmentDistance(x, y, x2, y1, x2, y2) <= r ||
      pointToSegmentDistance(x, y, x2, y2, x1, y2) <= r ||
      pointToSegmentDistance(x, y, x1, y2, x1, y1) <= r
    )
  }

  if (stroke.tool === 'ellipse' && stroke.points.length >= 2) {
    const [a, c] = [stroke.points[0], stroke.points[stroke.points.length - 1]]
    const cx = (a[0] + c[0]) / 2
    const cy = (a[1] + c[1]) / 2
    const rx = Math.max(1, Math.abs(c[0] - a[0]) / 2)
    const ry = Math.max(1, Math.abs(c[1] - a[1]) / 2)
    const nx = (x - cx) / rx
    const ny = (y - cy) / ry
    const distNorm = Math.hypot(nx, ny)
    const band = r / Math.max(1, Math.min(rx, ry))
    return Math.abs(distNorm - 1) <= band
  }

  if (stroke.points.length === 1) {
    return Math.hypot(x - stroke.points[0][0], y - stroke.points[0][1]) <= r
  }
  for (let i = 1; i < stroke.points.length; i++) {
    const p0 = stroke.points[i - 1]
    const p1 = stroke.points[i]
    if (pointToSegmentDistance(x, y, p0[0], p0[1], p1[0], p1[1]) <= r) return true
  }
  return false
}

function segmentsProperlyCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const ccw = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px)
  const d1 = ccw(ax, ay, bx, by, cx, cy)
  const d2 = ccw(ax, ay, bx, by, dx, dy)
  const d3 = ccw(cx, cy, dx, dy, ax, ay)
  const d4 = ccw(cx, cy, dx, dy, bx, by)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function segmentToSegmentDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  if (segmentsProperlyCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0
  return Math.min(
    pointToSegmentDistance(ax, ay, cx, cy, dx, dy),
    pointToSegmentDistance(bx, by, cx, cy, dx, dy),
    pointToSegmentDistance(cx, cy, ax, ay, bx, by),
    pointToSegmentDistance(dx, dy, ax, ay, bx, by),
  )
}

function strokeHitBySweptPath(
  stroke: CanvasInkStroke,
  eraserPoints: readonly { x: number; y: number }[],
  radius: number,
): boolean {
  if (eraserPoints.length === 0 || stroke.points.length === 0) return false
  const b = strokeBBox(stroke)
  const hitR = radius + stroke.size * 0.5
  let minEx = Infinity
  let minEy = Infinity
  let maxEx = -Infinity
  let maxEy = -Infinity
  for (const ep of eraserPoints) {
    if (ep.x < minEx) minEx = ep.x
    if (ep.y < minEy) minEy = ep.y
    if (ep.x > maxEx) maxEx = ep.x
    if (ep.y > maxEy) maxEy = ep.y
  }
  if (maxEx < b.minX - hitR || minEx > b.maxX + hitR || maxEy < b.minY - hitR || minEy > b.maxY + hitR) {
    return false
  }
  if ((stroke.tool === 'arrow' || stroke.tool === 'line') && stroke.points.length > 1) {
    const start = stroke.points[0], end = stroke.points[stroke.points.length - 1]
    const wings = stroke.tool === 'arrow' ? arrowWings(start, end, stroke.size) : []
    for (let i = 0; i < eraserPoints.length; i++) {
      const p = eraserPoints[Math.max(0, i - 1)], q = eraserPoints[i]
      for (const [x, y] of [start, ...wings]) {
        if (segmentToSegmentDistance(p.x, p.y, q.x, q.y, x, y, end[0], end[1]) <= radius + Math.max(1.5, stroke.size) / 2) return true
      }
    }
    return false
  }
  if (eraserPoints.some((ep) => strokeHitByPoint(stroke, ep.x, ep.y, radius))) return true
  if (eraserPoints.length < 2) return false

  // Fast swept-segment check for single-point dots
  if (stroke.points.length === 1) {
    const p = stroke.points[0]
    for (let i = 1; i < eraserPoints.length; i++) {
      const e0 = eraserPoints[i - 1]
      const e1 = eraserPoints[i]
      if (pointToSegmentDistance(p[0], p[1], e0.x, e0.y, e1.x, e1.y) <= hitR) return true
    }
    return false
  }

  // Swept-segment check for rectangles (4 edges)
  if (stroke.tool === 'rect' && stroke.points.length >= 2) {
    const [a, c] = [stroke.points[0], stroke.points[stroke.points.length - 1]]
    const x1 = Math.min(a[0], c[0])
    const y1 = Math.min(a[1], c[1])
    const x2 = Math.max(a[0], c[0])
    const y2 = Math.max(a[1], c[1])
    const edges: [number, number, number, number][] = [
      [x1, y1, x2, y1],
      [x2, y1, x2, y2],
      [x2, y2, x1, y2],
      [x1, y2, x1, y1],
    ]
    for (let i = 1; i < eraserPoints.length; i++) {
      const e0 = eraserPoints[i - 1]
      const e1 = eraserPoints[i]
      for (const [rx0, ry0, rx1, ry1] of edges) {
        if (segmentToSegmentDistance(e0.x, e0.y, e1.x, e1.y, rx0, ry0, rx1, ry1) <= hitR) return true
      }
    }
    return false
  }

  // Swept-segment check for ellipses (32-chord perimeter)
  if (stroke.tool === 'ellipse' && stroke.points.length >= 2) {
    const [a, c] = [stroke.points[0], stroke.points[stroke.points.length - 1]]
    const cx = (a[0] + c[0]) / 2
    const cy = (a[1] + c[1]) / 2
    const rx = Math.max(1, Math.abs(c[0] - a[0]) / 2)
    const ry = Math.max(1, Math.abs(c[1] - a[1]) / 2)
    const steps = 32
    let px = cx + rx
    let py = cy
    for (let k = 1; k <= steps; k++) {
      const ang = (k / steps) * Math.PI * 2
      const nx = cx + Math.cos(ang) * rx
      const ny = cy + Math.sin(ang) * ry
      for (let i = 1; i < eraserPoints.length; i++) {
        const e0 = eraserPoints[i - 1]
        const e1 = eraserPoints[i]
        if (segmentToSegmentDistance(e0.x, e0.y, e1.x, e1.y, px, py, nx, ny) <= hitR) return true
      }
      px = nx
      py = ny
    }
    return false
  }

  // Freehand polylines: exact swept capsule distance <= hitR
  for (let i = 1; i < eraserPoints.length; i++) {
    const e0 = eraserPoints[i - 1]
    const e1 = eraserPoints[i]
    for (let j = 1; j < stroke.points.length; j++) {
      const p0 = stroke.points[j - 1]
      const p1 = stroke.points[j]
      if (segmentToSegmentDistance(e0.x, e0.y, e1.x, e1.y, p0[0], p0[1], p1[0], p1[1]) <= hitR) return true
    }
  }
  return false
}

// Intersect the ink segment with the eraser capsule in ink-local coordinates.
// Its boundary is two end disks and two offset sides. Convexity gives one interval.
function cutInterval(a: CanvasInkPoint, b: CanvasInkPoint, p: { x: number; y: number },
  q: { x: number; y: number }, radius: number): [number, number] | null {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (!length) return pointToSegmentDistance(a[0], a[1], p.x, p.y, q.x, q.y) <= radius ? [0, 1] : null
  const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length
  const x = (p.x - a[0]) * ux + (p.y - a[1]) * uy, y = (p.y - a[1]) * ux - (p.x - a[0]) * uy
  const dx = (q.x - p.x) * ux + (q.y - p.y) * uy, dy = (q.y - p.y) * ux - (q.x - p.x) * uy
  let lo = Infinity, hi = -Infinity
  const disk = (cx: number, cy: number) => {
    if (Math.abs(cy) > radius) return
    const h = Math.sqrt(Math.max(0, radius * radius - cy * cy))
    lo = Math.min(lo, cx - h)
    hi = Math.max(hi, cx + h)
  }
  disk(x, y)
  disk(x + dx, y + dy)
  if (dy) {
    const k = radius / Math.hypot(dx, dy)
    for (const side of [-k, k]) {
      const t = -(y + dx * side) / dy
      if (t < 0 || t > 1) continue
      const u = x + t * dx - dy * side
      lo = Math.min(lo, u)
      hi = Math.max(hi, u)
    }
  }
  return lo < hi && hi > 0 && lo < length ? [Math.max(0, lo / length), Math.min(1, hi / length)] : null
}

function cutPoint(a: CanvasInkPoint, b: CanvasInkPoint, t: number): CanvasInkPoint {
  const mix = (i: number) => (a[i] ?? 0) * (1 - t) + (b[i] ?? 0) * t
  const point: CanvasInkPoint = [round1(mix(0)), round1(mix(1)), round3(mix(2))]
  if (a.length === 5 || b.length === 5) point.push(Math.round(mix(3)), Math.round(mix(4)))
  return point
}

/**
 * Apply either whole-stroke erasure (`mode: 'stroke'`) or vector partial brush erasure (`mode: 'brush'`).
 * In `'brush'` mode, freehand strokes intersecting the eraser circle are cleanly split into remaining vector segments
 * so industrial sketch cleanup remains crisp vector data and fully undoable.
 */
export function eraseStrokesAlongPath(
  strokes: readonly CanvasInkStroke[],
  eraserPoints: readonly { x: number; y: number }[],
  radius: number,
  mode: 'stroke' | 'brush',
  allowEraseAi: boolean,
  origins?: WeakMap<CanvasInkStroke, string>,
): { strokes: CanvasInkStroke[]; changed: boolean } {
  if (eraserPoints.length === 0 || strokes.length === 0) {
    return { strokes: [...strokes], changed: false }
  }

  let changed = false
  const next: CanvasInkStroke[] = []

  for (const stroke of strokes) {
    if (!allowEraseAi && (stroke.author === 'ai' || stroke.layer === 'grading')) {
      next.push(stroke)
      continue
    }

    const hit = strokeHitBySweptPath(stroke, eraserPoints, radius)
    if (!hit) {
      next.push(stroke)
      continue
    }

    if (mode === 'stroke' || (stroke.tool !== 'pen' && stroke.tool !== 'highlighter')) {
      changed = true
      // Remove entire stroke (whole-stroke mode, or geometric shape)
      continue
    }

    const eraseR = radius + stroke.size * 0.28
    const segments: CanvasInkPoint[][] = []
    let current: CanvasInkPoint[] = []
    let cut = stroke.points.length === 1
    for (let i = 1; i < stroke.points.length; i++) {
      const a = stroke.points[i - 1], b = stroke.points[i]
      const intervals: [number, number][] = []
      for (let j = eraserPoints.length === 1 ? 0 : 1; j < eraserPoints.length; j++) {
        const range = cutInterval(a, b, eraserPoints[Math.max(0, j - 1)], eraserPoints[j], eraseR)
        if (range) intervals.push(range)
      }
      let t = 0
      for (const [start, end] of intervals.sort((u, v) => u[0] - v[0])) {
        if (end <= t) continue
        cut = true
        if (start > t) {
          if (!current.length) current.push(t ? cutPoint(a, b, t) : a)
          current.push(cutPoint(a, b, start))
        }
        if (current.length >= 2) segments.push(current)
        current = []
        t = end
      }
      if (t < 1) {
        if (!current.length) current.push(t ? cutPoint(a, b, t) : a)
        current.push(b)
      }
    }
    if (!cut) { next.push(stroke); continue }
    changed = true
    if (current.length >= 2) segments.push(current)

    segments.forEach(seg => {
      const compacted = compactInkPoints(seg)
      if (compacted.length < 2) return
      const piece: CanvasInkStroke = {
        ...stroke,
        // Source IDs can already occupy the full wire limit or end in a fragment suffix.
        id: `stroke-${crypto.randomUUID()}`,
        points: compacted,
      }
      piece.bbox = computeStrokeBBox(piece)
      origins?.set(piece, origins.get(stroke) ?? stroke.id)
      next.push(piece)
    })
  }

  return { strokes: next, changed }
}

/** While the eraser is down, only cuts belong to this gesture. Keep their
 * source identity across repeated splits, without encoding it in board data. */
export class EraserDraft {
  private readonly origins = new WeakMap<CanvasInkStroke, string>()
  strokes: CanvasInkStroke[]

  constructor(private base: CanvasInkStroke[]) {
    this.strokes = base
  }

  erase(points: readonly { x: number; y: number }[], radius: number, mode: 'stroke' | 'brush', allowAi: boolean) {
    const result = eraseStrokesAlongPath(this.strokes, points, radius, mode, allowAi, this.origins)
    if (result.changed) this.strokes = result.strokes
    return result.changed
  }

  rebase(live: CanvasInkStroke[]) {
    if (live === this.base) return
    const before = new Map(this.base.map(s => [s.id, s]))
    const kept = new Map<string, CanvasInkStroke[]>()
    for (const s of this.strokes) {
      const id = this.origins.get(s) ?? s.id
      const pieces = kept.get(id)
      if (pieces) pieces.push(s)
      else kept.set(id, [s])
    }
    this.strokes = live.flatMap(s => {
      const old = before.get(s.id), pieces = kept.get(s.id)
      if (!old || pieces?.[0] === old) return s
      // Full IPC echoes may clone equal objects. A later edit of the same stroke wins.
      if (old !== s && JSON.stringify(old) !== JSON.stringify(s)) return s
      return pieces ?? []
    })
    this.base = live
  }
}

/** Ray-casting point-in-polygon test for freehand lasso selection. */
export function pointInPolygon(x: number, y: number, polygon: readonly { x: number; y: number }[]): boolean {
  if (polygon.length < 3) return false
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x
    const yi = polygon[i].y
    const xj = polygon[j].x
    const yj = polygon[j].y
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi
    if (intersect) inside = !inside
  }
  return inside
}

export function polygonBBox(polygon: readonly { x: number; y: number }[]): InkBBox | null {
  if (polygon.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of polygon) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

export function hitTestLassoSelection(input: {
  polygon: readonly { x: number; y: number }[]
  rect?: InkBBox | null
  nodes: readonly CanvasBoardNode[]
  strokes: readonly CanvasInkStroke[]
  nodeRectFn: (node: CanvasBoardNode) => { x: number; y: number; w: number; h: number }
}): { nodeIds: string[]; strokeIds: string[]; bounds: InkBBox | null } {
  const isRectMode = Boolean(input.rect)
  const polyBounds = input.rect ?? polygonBBox(input.polygon)
  if (!polyBounds) return { nodeIds: [], strokeIds: [], bounds: null }

  const inRegion = (x: number, y: number): boolean => {
    if (isRectMode && input.rect) {
      return x >= input.rect.minX && x <= input.rect.maxX && y >= input.rect.minY && y <= input.rect.maxY
    }
    return pointInPolygon(x, y, input.polygon)
  }

  const nodeIds: string[] = []
  const strokeIds: string[] = []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const expand = (b: InkBBox) => {
    if (b.minX < minX) minX = b.minX
    if (b.minY < minY) minY = b.minY
    if (b.maxX > maxX) maxX = b.maxX
    if (b.maxY > maxY) maxY = b.maxY
  }

  for (const node of input.nodes) {
    if (node.type === 'group') continue
    const r = input.nodeRectFn(node)
    const cx = r.x + r.w / 2
    const cy = r.y + r.h / 2
    const corners: [number, number][] = [
      [cx, cy],
      [r.x + 8, r.y + 8],
      [r.x + r.w - 8, r.y + 8],
      [r.x + 8, r.y + r.h - 8],
      [r.x + r.w - 8, r.y + r.h - 8],
    ]
    const hit = isRectMode
      ? !(r.x + r.w < polyBounds.minX || r.x > polyBounds.maxX || r.y + r.h < polyBounds.minY || r.y > polyBounds.maxY)
      : corners.some(([px, py]) => inRegion(px, py))
    if (hit) {
      nodeIds.push(node.id)
      expand({ minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h })
    }
  }

  for (const stroke of input.strokes) {
    const b = strokeBBox(stroke)
    if (b.maxX < polyBounds.minX || b.minX > polyBounds.maxX || b.maxY < polyBounds.minY || b.minY > polyBounds.maxY) {
      continue
    }
    const sampleStep = Math.max(1, Math.floor(stroke.points.length / 18))
    let insideCount = 0
    let sampled = 0
    for (let i = 0; i < stroke.points.length; i += sampleStep) {
      sampled++
      if (inRegion(stroke.points[i][0], stroke.points[i][1])) insideCount++
    }
    if (sampled > 0 && insideCount >= Math.max(1, Math.ceil(sampled * 0.3))) {
      strokeIds.push(stroke.id)
      expand(b)
    }
  }

  const bounds =
    Number.isFinite(minX) && Number.isFinite(minY)
      ? { minX: round1(minX), minY: round1(minY), maxX: round1(maxX), maxY: round1(maxY) }
      : polyBounds
  return { nodeIds, strokeIds, bounds }
}

/** Translate or scale a subset of strokes cleanly in world space. */
export function transformInkStrokes(
  strokes: readonly CanvasInkStroke[],
  ids: ReadonlySet<string>,
  opts: { dx?: number; dy?: number; scaleX?: number; scaleY?: number; originX?: number; originY?: number },
): CanvasInkStroke[] {
  const dx = opts.dx ?? 0
  const dy = opts.dy ?? 0
  const sx = opts.scaleX ?? 1
  const sy = opts.scaleY ?? 1
  const ox = opts.originX ?? 0
  const oy = opts.originY ?? 0
  const scaleSize = Math.sqrt(Math.abs(sx * sy))

  return strokes.map((stroke) => {
    if (!ids.has(stroke.id)) return stroke
    const nextPoints: CanvasInkPoint[] = stroke.points.map((pt): CanvasInkPoint => {
      const nx = round1(ox + (pt[0] - ox) * sx + dx)
      const ny = round1(oy + (pt[1] - oy) * sy + dy)
      return pt.length >= 5 ? [nx, ny, pt[2], pt[3] ?? 0, pt[4] ?? 0] : [nx, ny, pt[2]]
    })
    const nextStroke: CanvasInkStroke = {
      ...stroke,
      size: round1(Math.max(1, Math.min(80, stroke.size * scaleSize))),
      points: nextPoints,
    }
    nextStroke.bbox = computeStrokeBBox(nextStroke)
    return nextStroke
  })
}

// Coarsen by powers of two. A retained rule stays on the same world coordinate
// through the zoom threshold, including when the document is moved to Android.
function paperStep(world: number, zoom: number, minimum: number) {
  const base = world * zoom
  if (!(base > 0) || !Number.isFinite(base)) return minimum
  return base >= minimum ? base : base * 2 ** Math.ceil(Math.log2(minimum / base))
}

/** Build CSS background styling for manual canvas background patterns & paper tones. */
export function buildBoardBackgroundStyle(
  background: CanvasBoardBackground | undefined,
  pan: { x: number; y: number },
  zoom: number,
): { style: React.CSSProperties; surfaceClass: string; pattern: CanvasBoardBackgroundPattern; tone: CanvasBoardPaperTone } {
  const pattern: CanvasBoardBackgroundPattern = background?.pattern ?? 'dots'
  const tone: CanvasBoardPaperTone = background?.tone ?? 'default'

  const cell = paperStep(24, zoom, 12)
  const majorCell = cell * 4
  const { x: px, y: py } = pan

  let lineColor = 'color-mix(in srgb, var(--text-secondary) 16%, transparent)'
  let majorLineColor = 'color-mix(in srgb, var(--text-secondary) 28%, transparent)'
  let dotColor = 'color-mix(in srgb, var(--text-secondary) 24%, transparent)'
  // Match the theme paper used by adaptive ink and SVG export (--bg-base on the parent).
  let surfaceClass = 'bg-transparent'

  if (tone === 'paper') {
    // Authentic warm cream paper sheet (isolated from child card text inheritance)
    surfaceClass = 'bg-[#faf7f0]'
    lineColor = 'rgba(120, 113, 108, 0.18)'
    majorLineColor = 'rgba(120, 113, 108, 0.30)'
    dotColor = 'rgba(120, 113, 108, 0.28)'
  } else if (tone === 'slate') {
    surfaceClass = 'bg-[#181c22]'
    lineColor = 'rgba(226, 232, 240, 0.09)'
    majorLineColor = 'rgba(226, 232, 240, 0.18)'
    dotColor = 'rgba(226, 232, 240, 0.22)'
  } else if (tone === 'blueprint') {
    surfaceClass = 'bg-[#0f2440]'
    lineColor = 'rgba(125, 211, 252, 0.14)'
    majorLineColor = 'rgba(125, 211, 252, 0.30)'
    dotColor = 'rgba(125, 211, 252, 0.32)'
  }

  if (pattern === 'blank') {
    return { style: {}, surfaceClass, pattern, tone }
  }

  if (pattern === 'grid') {
    return {
      pattern,
      tone,
      surfaceClass,
      style: {
        backgroundImage: [
          `linear-gradient(to right, ${majorLineColor} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${majorLineColor} 1px, transparent 1px)`,
          `linear-gradient(to right, ${lineColor} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`,
        ].join(', '),
        backgroundSize: `${majorCell}px ${majorCell}px, ${majorCell}px ${majorCell}px, ${cell}px ${cell}px, ${cell}px ${cell}px`,
        backgroundPosition: `${px}px ${py}px`,
      },
    }
  }

  if (pattern === 'ruled') {
    const lineGap = paperStep(32, zoom, 18)
    return {
      pattern,
      tone,
      surfaceClass,
      style: {
        backgroundImage: `linear-gradient(to bottom, ${majorLineColor} 1px, transparent 1px)`,
        backgroundSize: `100% ${lineGap}px`,
        backgroundPosition: `0 ${py}px`,
      },
    }
  }

  if (pattern === 'isometric') {
    const gap = paperStep(34, zoom, 20)
    const height = (2 * gap) / Math.sqrt(3)
    const tile = `${2 * gap}px ${height}px`
    // A line at a gradient's 0% stops at the corner. Cross the middle of
    // each double cell so neighbouring diagonals and verticals meet exactly.
    const diagonal = (deg: number) =>
      `linear-gradient(${deg}deg, transparent calc(50% - 0.5px), ${lineColor} calc(50% - 0.5px) calc(50% + 0.5px), transparent calc(50% + 0.5px))`
    return {
      pattern,
      tone,
      surfaceClass,
      style: {
        backgroundImage: [diagonal(30), diagonal(150), `linear-gradient(90deg, ${lineColor} 1px, transparent 1px)`].join(', '),
        backgroundSize: `${tile}, ${tile}, ${gap}px ${height}px`,
        backgroundPosition: `${px}px ${py}px`,
      },
    }
  }

  // Default: subtle engineering dot grid (preserves exact existing default look)
  return {
    pattern: 'dots',
    tone,
    surfaceClass,
    style: {
      backgroundImage: `radial-gradient(circle, ${dotColor} 1px, transparent 1px)`,
      backgroundSize: `${cell}px ${cell}px`,
      backgroundPosition: `${px + 12 * zoom - cell / 2}px ${py + 12 * zoom - cell / 2}px`,
    },
  }
}
