import { getStroke, type StrokeOptions } from 'perfect-freehand'
import type {
  CanvasBoardBackground,
  CanvasBoardBackgroundPattern,
  CanvasBoardNode,
  CanvasBoardPaperTone,
  CanvasInkPoint,
  CanvasInkRegionSummary,
  CanvasInkStroke,
} from '@shared/canvas-types'

export interface InkBBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export const INK_COLOR_PRESETS = [
  { id: 'ink', label: '自动墨黑', value: 'ink', swatch: 'var(--text-primary)' },
  { id: 'crimson', label: '批改红', value: '#e11d48', swatch: '#e11d48' },
  { id: 'cobalt', label: '工程蓝', value: '#2563eb', swatch: '#2563eb' },
  { id: 'emerald', label: '松针绿', value: '#059669', swatch: '#059669' },
  { id: 'amber', label: '荧光琥珀', value: '#d97706', swatch: '#d97706' },
  { id: 'violet', label: '标注紫', value: '#7c3aed', swatch: '#7c3aed' },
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

export function round1(v: number): number {
  return Math.round(v * 10) / 10
}

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

/**
 * Decimate raw 240Hz stylus samples into compact, visually lossless world-space points
 * (0.1px coordinate precision, 0.001 pressure precision, drop points <0.7px apart unless pressure delta is sharp).
 */
export function compactInkPoints(raw: readonly CanvasInkPoint[], minDist = 0.7): CanvasInkPoint[] {
  if (raw.length <= 2) {
    return raw.map((pt): CanvasInkPoint =>
      pt.length >= 5
        ? [round1(pt[0]), round1(pt[1]), round3(pt[2]), Math.round(pt[3] ?? 0), Math.round(pt[4] ?? 0)]
        : [round1(pt[0]), round1(pt[1]), round3(pt[2])],
    )
  }
  const out: CanvasInkPoint[] = []
  let lastX = NaN
  let lastY = NaN
  let lastP = NaN
  for (let i = 0; i < raw.length; i++) {
    const pt = raw[i]
    const x = round1(pt[0])
    const y = round1(pt[1])
    const p = round3(Math.min(1, Math.max(0, pt[2] ?? 0.5)))
    const isEndpoint = i === 0 || i === raw.length - 1
    if (!isEndpoint && Number.isFinite(lastX)) {
      const dist = Math.hypot(x - lastX, y - lastY)
      const pDelta = Math.abs(p - lastP)
      if (dist < minDist && pDelta < 0.06) continue
    }
    const tx = pt.length >= 5 ? (pt[3] ?? 0) : 0
    const ty = pt.length >= 5 ? (pt[4] ?? 0) : 0
    if (pt.length >= 5 && (Math.abs(tx) > 0 || Math.abs(ty) > 0)) {
      out.push([x, y, p, Math.round(tx), Math.round(ty)])
    } else {
      out.push([x, y, p])
    }
    lastX = x
    lastY = y
    lastP = p
  }
  return out
}

/**
 * Detect whether a pen stroke actually carried real hardware pressure variance.
 * Windows tablets with Windows Ink disabled (WinTab fallback) or basic mice report constant 0.5 or 0.
 * When constant, we seamlessly fall back to velocity-simulated pressure in `perfect-freehand`.
 */
export function detectRealPressure(points: readonly CanvasInkPoint[], pointerType?: string): boolean {
  if (pointerType && pointerType !== 'pen') return false
  if (points.length === 0) return false
  let minP = Infinity
  let maxP = -Infinity
  let hasNonDefault = false
  for (const pt of points) {
    const p = pt[2] ?? 0.5
    if (p > 0 && p < 1 && Math.abs(p - 0.5) > 0.015) hasNonDefault = true
    if (p < minP) minP = p
    if (p > maxP) maxP = p
  }
  return hasNonDefault || maxP - minP > 0.04
}

export function computeStrokeBBox(stroke: Pick<CanvasInkStroke, 'points' | 'size' | 'tool'>): InkBBox {
  const pad = Math.max(2, stroke.size * 0.75)
  if (!stroke.points.length) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const pt of stroke.points) {
    if (pt[0] < minX) minX = pt[0]
    if (pt[1] < minY) minY = pt[1]
    if (pt[0] > maxX) maxX = pt[0]
    if (pt[1] > maxY) maxY = pt[1]
  }
  const extra = stroke.tool === 'arrow' ? Math.max(pad, stroke.size * 2.4) : pad
  return {
    minX: round1(minX - extra),
    minY: round1(minY - extra),
    maxX: round1(maxX + extra),
    maxY: round1(maxY + extra),
  }
}

export function strokeBBox(stroke: CanvasInkStroke): InkBBox {
  return stroke.bbox ?? computeStrokeBBox(stroke)
}

export function normalizeInkStroke(stroke: CanvasInkStroke): CanvasInkStroke {
  const points = compactInkPoints(stroke.points ?? [], stroke.tool === 'pen' || stroke.tool === 'highlighter' ? 0.6 : 0)
  const size = Math.max(1, Math.min(80, Number.isFinite(stroke.size) ? stroke.size : 3.5))
  const normalized: CanvasInkStroke = {
    ...stroke,
    id: stroke.id || `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    tool: stroke.tool ?? 'pen',
    color: stroke.color || 'ink',
    size,
    opacity:
      typeof stroke.opacity === 'number'
        ? Math.min(1, Math.max(0.05, stroke.opacity))
        : stroke.tool === 'highlighter'
          ? 0.34
          : 1,
    author: stroke.author ?? 'user',
    layer: stroke.layer ?? (stroke.author === 'ai' ? 'grading' : 'ink'),
    points,
  }
  normalized.bbox = computeStrokeBBox(normalized)
  return normalized
}

export function buildPerfectFreehandOptions(stroke: CanvasInkStroke): StrokeOptions {
  if (stroke.tool === 'highlighter') {
    return {
      size: stroke.size,
      thinning: 0.08,
      smoothing: 0.65,
      streamline: 0.55,
      simulatePressure: false,
      start: { cap: false, taper: 0 },
      end: { cap: false, taper: 0 },
    }
  }
  const realPressure = Boolean(stroke.hasRealPressure)
  return {
    size: stroke.size,
    thinning: realPressure ? 0.62 : 0.48,
    smoothing: 0.52,
    streamline: 0.45,
    easing: (t) => t,
    simulatePressure: !realPressure,
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
  }
}

/** Convert perfect-freehand outline polygon into a smooth SVG quadratic path string (compatible with Path2D & SVG). */
export function getSvgPathFromOutline(outline: readonly number[][]): string {
  if (outline.length === 0) return ''
  if (outline.length === 1) {
    const [x, y] = outline[0]
    return `M ${round1(x)} ${round1(y)} L ${round1(x + 0.1)} ${round1(y + 0.1)} Z`
  }
  const d: string[] = [`M ${round1(outline[0][0])} ${round1(outline[0][1])}`]
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i]
    const [x1, y1] = outline[(i + 1) % outline.length]
    const mx = round1((x0 + x1) / 2)
    const my = round1((y0 + y1) / 2)
    d.push(`Q ${round1(x0)} ${round1(y0)} ${mx} ${my}`)
  }
  d.push('Z')
  return d.join(' ')
}

export function buildFreehandPathData(stroke: CanvasInkStroke): string {
  if (stroke.points.length === 0) return ''
  const pts = stroke.points.map((pt) => [pt[0], pt[1], pt[2] ?? 0.5] as [number, number, number])
  const outline = getStroke(pts, buildPerfectFreehandOptions(stroke))
  return getSvgPathFromOutline(outline)
}

/**
 * Same outline as `buildFreehandPathData`, built straight into a Path2D. Skipping the SVG string
 * (format, then parse again) roughly halves the cost of redrawing a long wet stroke every frame.
 */
export function buildFreehandPath2D(stroke: CanvasInkStroke): Path2D | null {
  if (stroke.points.length === 0 || typeof Path2D === 'undefined') return null
  const outline = getStroke(stroke.points as unknown as number[][], buildPerfectFreehandOptions(stroke))
  if (outline.length === 0) return null
  const path = new Path2D()
  const [fx, fy] = outline[0]
  path.moveTo(fx, fy)
  if (outline.length === 1) {
    path.lineTo(fx + 0.1, fy + 0.1)
    path.closePath()
    return path
  }
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i]
    const [x1, y1] = outline[(i + 1) % outline.length]
    path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2)
  }
  path.closePath()
  return path
}

export function resolveInkColor(color: string, resolvedForeground: string): string {
  if (!color || color === 'ink' || color === 'currentColor') {
    return resolvedForeground || '#18181b'
  }
  return color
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
): void {
  if (!stroke.points.length) return
  const color = resolveInkColor(stroke.color, resolvedForeground)
  const opacity = stroke.opacity ?? (stroke.tool === 'highlighter' ? 0.34 : 1)

  ctx.save()
  ctx.globalAlpha = opacity
  if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = 'multiply'
  }

  if (stroke.tool === 'pen' || stroke.tool === 'highlighter') {
    let path2d = pathCache?.get(stroke) ?? null
    if (!path2d && typeof Path2D !== 'undefined') {
      path2d = buildFreehandPath2D(stroke)
      if (!path2d) {
        ctx.restore()
        return
      }
      pathCache?.set(stroke, path2d)
    }
    ctx.fillStyle = color
    if (path2d) {
      ctx.fill(path2d)
    } else {
      // Fallback for headless test environments without Path2D
      ctx.strokeStyle = color
      ctx.lineWidth = stroke.size
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.moveTo(stroke.points[0][0], stroke.points[0][1])
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i][0], stroke.points[i][1])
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

  if (stroke.tool === 'line' || stroke.tool === 'arrow') {
    ctx.beginPath()
    ctx.moveTo(start[0], start[1])
    ctx.lineTo(end[0], end[1])
    ctx.stroke()

    if (stroke.tool === 'arrow') {
      const angle = Math.atan2(end[1] - start[1], end[0] - start[0])
      const headLen = Math.max(10, stroke.size * 3.4)
      const spread = Math.PI / 6.5
      ctx.beginPath()
      ctx.moveTo(end[0], end[1])
      ctx.lineTo(end[0] - headLen * Math.cos(angle - spread), end[1] - headLen * Math.sin(angle - spread))
      ctx.moveTo(end[0], end[1])
      ctx.lineTo(end[0] - headLen * Math.cos(angle + spread), end[1] - headLen * Math.sin(angle + spread))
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
): { strokes: CanvasInkStroke[]; changed: boolean } {
  if (eraserPoints.length === 0 || strokes.length === 0) {
    return { strokes: [...strokes], changed: false }
  }

  let changed = false
  const next: CanvasInkStroke[] = []

  for (const stroke of strokes) {
    if (!allowEraseAi && stroke.author === 'ai') {
      next.push(stroke)
      continue
    }

    const hit = eraserPoints.some((ep) => strokeHitByPoint(stroke, ep.x, ep.y, radius))
    if (!hit) {
      next.push(stroke)
      continue
    }

    changed = true
    if (mode === 'stroke' || (stroke.tool !== 'pen' && stroke.tool !== 'highlighter')) {
      // Remove entire stroke (whole-stroke mode, or geometric shape)
      continue
    }

    // Partial brush mode: subdivide long segments first so fast strokes erase cleanly, then split outside radius
    const dense: CanvasInkPoint[] = []
    const step = Math.max(3, radius * 0.45)
    for (let i = 0; i < stroke.points.length; i++) {
      const curr = stroke.points[i]
      if (i > 0) {
        const prev = stroke.points[i - 1]
        const dist = Math.hypot(curr[0] - prev[0], curr[1] - prev[1])
        if (dist > step) {
          const n = Math.min(24, Math.ceil(dist / step))
          for (let k = 1; k < n; k++) {
            const t = k / n
            dense.push([
              round1(prev[0] + (curr[0] - prev[0]) * t),
              round1(prev[1] + (curr[1] - prev[1]) * t),
              round3((prev[2] ?? 0.5) + ((curr[2] ?? 0.5) - (prev[2] ?? 0.5)) * t),
            ])
          }
        }
      }
      dense.push(curr)
    }

    const eraseR = radius + stroke.size * 0.28
    const segments: CanvasInkPoint[][] = []
    let current: CanvasInkPoint[] = []

    const isInsideEraser = (pt: CanvasInkPoint): boolean => {
      for (let i = 0; i < eraserPoints.length; i++) {
        const ep = eraserPoints[i]
        if (Math.hypot(pt[0] - ep.x, pt[1] - ep.y) <= eraseR) return true
        if (i > 0) {
          const prev = eraserPoints[i - 1]
          if (pointToSegmentDistance(pt[0], pt[1], prev.x, prev.y, ep.x, ep.y) <= eraseR) return true
        }
      }
      return false
    }

    for (const pt of dense) {
      if (isInsideEraser(pt)) {
        if (current.length >= 2) segments.push(current)
        current = []
      } else {
        current.push(pt)
      }
    }
    if (current.length >= 2) segments.push(current)

    segments.forEach((seg, idx) => {
      const compacted = compactInkPoints(seg)
      if (compacted.length < 2) return
      const piece: CanvasInkStroke = {
        ...stroke,
        id: idx === 0 ? `${stroke.id}-p0` : `${stroke.id}-p${idx}-${Date.now().toString(36).slice(-3)}`,
        points: compacted,
      }
      piece.bbox = computeStrokeBBox(piece)
      next.push(piece)
    })
  }

  return { strokes: next, changed }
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

/**
 * Cluster ink strokes into coarse spatial regions so `canvas_read` can tell the AI
 * exactly where the user wrote answers/sketches and avoid placing grading notes over handwriting.
 */
export function summarizeInkRegions(
  strokes: readonly CanvasInkStroke[],
  nodes: readonly CanvasBoardNode[],
  nodeRectFn: (node: CanvasBoardNode) => { x: number; y: number; w: number; h: number },
  mergeGapPx = 90,
): CanvasInkRegionSummary[] {
  if (!strokes.length) return []
  interface Cluster {
    author: 'user' | 'ai'
    strokeCount: number
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
  const clusters: Cluster[] = []

  for (const s of strokes) {
    const b = strokeBBox(s)
    const author = s.author === 'ai' ? 'ai' : 'user'
    let merged = false
    for (const c of clusters) {
      if (c.author !== author) continue
      const closeX = !(b.maxX + mergeGapPx < c.minX || b.minX - mergeGapPx > c.maxX)
      const closeY = !(b.maxY + mergeGapPx < c.minY || b.minY - mergeGapPx > c.maxY)
      if (closeX && closeY) {
        c.minX = Math.min(c.minX, b.minX)
        c.minY = Math.min(c.minY, b.minY)
        c.maxX = Math.max(c.maxX, b.maxX)
        c.maxY = Math.max(c.maxY, b.maxY)
        c.strokeCount++
        merged = true
        break
      }
    }
    if (!merged) {
      clusters.push({
        author,
        strokeCount: 1,
        minX: b.minX,
        minY: b.minY,
        maxX: b.maxX,
        maxY: b.maxY,
      })
    }
  }

  return clusters.map((c, idx) => {
    const nearNodeIds: string[] = []
    for (const n of nodes) {
      if (n.type === 'group') continue
      const r = nodeRectFn(n)
      const pad = 120
      const near =
        !(r.x + r.w + pad < c.minX || r.x - pad > c.maxX || r.y + r.h + pad < c.minY || r.y - pad > c.maxY)
      if (near) nearNodeIds.push(n.id)
    }
    return {
      id: `ink-region-${idx + 1}`,
      author: c.author,
      strokeCount: c.strokeCount,
      bounds: {
        minX: Math.round(c.minX),
        minY: Math.round(c.minY),
        maxX: Math.round(c.maxX),
        maxY: Math.round(c.maxY),
        width: Math.round(c.maxX - c.minX),
        height: Math.round(c.maxY - c.minY),
      },
      nearNodeIds,
    }
  })
}

/** Build CSS background styling for manual canvas background patterns & paper tones. */
export function buildBoardBackgroundStyle(
  background: CanvasBoardBackground | undefined,
  pan: { x: number; y: number },
  zoom: number,
): { style: React.CSSProperties; surfaceClass: string; pattern: CanvasBoardBackgroundPattern; tone: CanvasBoardPaperTone } {
  const pattern: CanvasBoardBackgroundPattern = background?.pattern ?? 'dots'
  const tone: CanvasBoardPaperTone = background?.tone ?? 'default'

  const cell = Math.max(12, Math.round(24 * zoom * 100) / 100)
  const majorCell = Math.round(cell * 4 * 100) / 100
  const px = Math.round(pan.x)
  const py = Math.round(pan.y)

  let lineColor = 'color-mix(in srgb, var(--text-secondary) 16%, transparent)'
  let majorLineColor = 'color-mix(in srgb, var(--text-secondary) 28%, transparent)'
  let dotColor = 'color-mix(in srgb, var(--text-secondary) 22%, transparent)'
  let surfaceClass = 'bg-[var(--bg-1)]/40'

  if (tone === 'paper') {
    surfaceClass = 'bg-[#faf7f0] dark:bg-[#1f1d18]'
    lineColor = 'color-mix(in srgb, #78716c 18%, transparent)'
    majorLineColor = 'color-mix(in srgb, #78716c 30%, transparent)'
    dotColor = 'color-mix(in srgb, #78716c 28%, transparent)'
  } else if (tone === 'slate') {
    surfaceClass = 'bg-[#181c22] text-zinc-100'
    lineColor = 'rgba(226, 232, 240, 0.09)'
    majorLineColor = 'rgba(226, 232, 240, 0.18)'
    dotColor = 'rgba(226, 232, 240, 0.22)'
  } else if (tone === 'blueprint') {
    surfaceClass = 'bg-[#0f2440] text-sky-50'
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
    const lineGap = Math.max(18, Math.round(32 * zoom * 100) / 100)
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
    const isoW = Math.max(20, Math.round(34 * zoom * 100) / 100)
    const isoH = Math.round(isoW * 0.57735 * 100) / 100
    return {
      pattern,
      tone,
      surfaceClass,
      style: {
        backgroundImage: [
          `linear-gradient(30deg, ${lineColor} 1px, transparent 1px)`,
          `linear-gradient(150deg, ${lineColor} 1px, transparent 1px)`,
          `linear-gradient(90deg, ${lineColor} 1px, transparent 1px)`,
        ].join(', '),
        backgroundSize: `${isoW}px ${Math.max(12, Math.round(isoH * 2))}px`,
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
      backgroundPosition: `${px}px ${py}px`,
    },
  }
}

/** Export board strokes + nodes summary into a crisp standalone SVG document. */
export function buildBoardExportSvg(input: {
  title: string
  nodes: readonly CanvasBoardNode[]
  strokes: readonly CanvasInkStroke[]
  nodeRectFn: (node: CanvasBoardNode) => { x: number; y: number; w: number; h: number }
  foregroundColor?: string
  backgroundColor?: string
}): string {
  const fg = input.foregroundColor || '#18181b'
  const bg = input.backgroundColor || '#ffffff'
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const n of input.nodes) {
    const r = input.nodeRectFn(n)
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.w)
    maxY = Math.max(maxY, r.y + r.h)
  }
  for (const s of input.strokes) {
    const b = strokeBBox(s)
    minX = Math.min(minX, b.minX)
    minY = Math.min(minY, b.minY)
    maxX = Math.max(maxX, b.maxX)
    maxY = Math.max(maxY, b.maxY)
  }

  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 800
    maxY = 520
  }
  const pad = 40
  const vx = Math.floor(minX - pad)
  const vy = Math.floor(minY - pad)
  const vw = Math.max(200, Math.ceil(maxX - minX + pad * 2))
  const vh = Math.max(200, Math.ceil(maxY - minY + pad * 2))

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  const nodeEls = input.nodes.map((n) => {
    const r = input.nodeRectFn(n)
    const label = esc(n.title || n.markdown?.slice(0, 80) || n.id)
    return `<g><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="12" fill="rgba(127,127,127,0.06)" stroke="rgba(127,127,127,0.35)" stroke-width="1.2"/><text x="${r.x + 12}" y="${r.y + 22}" font-family="system-ui, sans-serif" font-size="13" fill="${esc(fg)}">${label}</text></g>`
  })

  const strokeEls = input.strokes.map((s) => {
    const color = esc(resolveInkColor(s.color, fg))
    const opacity = s.opacity ?? (s.tool === 'highlighter' ? 0.34 : 1)
    if (s.tool === 'pen' || s.tool === 'highlighter') {
      const d = buildFreehandPathData(s)
      if (!d) return ''
      return `<path d="${d}" fill="${color}" fill-opacity="${opacity}"${s.tool === 'highlighter' ? ' style="mix-blend-mode:multiply"' : ''}/>`
    }
    if (s.points.length < 2) return ''
    const a = s.points[0]
    const b = s.points[s.points.length - 1]
    if (s.tool === 'line' || s.tool === 'arrow') {
      let arrowHead = ''
      if (s.tool === 'arrow') {
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
        const headLen = Math.max(10, s.size * 3.4)
        const spread = Math.PI / 6.5
        const x1 = round1(b[0] - headLen * Math.cos(angle - spread))
        const y1 = round1(b[1] - headLen * Math.sin(angle - spread))
        const x2 = round1(b[0] - headLen * Math.cos(angle + spread))
        const y2 = round1(b[1] - headLen * Math.sin(angle + spread))
        arrowHead = `<path d="M ${x1} ${y1} L ${b[0]} ${b[1]} L ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${opacity}"/>`
      }
      return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${color}" stroke-width="${s.size}" stroke-linecap="round" stroke-opacity="${opacity}"/>${arrowHead}`
    }
    if (s.tool === 'rect') {
      return `<rect x="${Math.min(a[0], b[0])}" y="${Math.min(a[1], b[1])}" width="${Math.abs(b[0] - a[0])}" height="${Math.abs(b[1] - a[1])}" rx="6" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-opacity="${opacity}"/>`
    }
    const cx = (a[0] + b[0]) / 2
    const cy = (a[1] + b[1]) / 2
    const rx = Math.max(1, Math.abs(b[0] - a[0]) / 2)
    const ry = Math.max(1, Math.abs(b[1] - a[1]) / 2)
    return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-opacity="${opacity}"/>`
  })

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">`,
    `<title>${esc(input.title)}</title>`,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${esc(bg)}"/>`,
    ...nodeEls,
    ...strokeEls.filter(Boolean),
    '</svg>',
  ].join('\n')
}
