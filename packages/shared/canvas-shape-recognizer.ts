/**
 * Scale- and zoom-independent freehand geometric shape recognizer ("hold to snap").
 *
 * Algorithm adapted from `shardulvs/xnotes-android` (`ShapeRecognizer.kt`, MIT License):
 * - Uniform arc-length resampling (64 samples + 128-sample fine retry pass across tight windows [5, 3, 2]
 *   so short edges of narrow rectangles never collapse two corners into one).
 * - Closed-path vs open-path classification relative to bounding-box diagonal (`CLOSED_GAP_FRAC = 0.22`).
 * - Open straight stroke -> `'line'` (with 8° horizontal/vertical axis snap), or `'arrow'` when an
 *   arrowhead hook is drawn at the terminal end.
 * - Closed smooth loop (no sharp corners, low normalized ellipse residual) -> `'ellipse'` (snapped to
 *   exact circle when minor/major aspect >= 0.80).
 * - Closed 4-corner upright box (with trimmed least-squares edge fitting skipping rounded hand-drawn
 *   corners) -> `'rect'`.
 * - Open or closed multi-corner polyline/polygon (3..8 vertices, e.g. triangle, L-connector) -> crisp
 *   straight-segment `'pen'` polyline with axis-snapped edges.
 */

import type { CanvasInkPoint, CanvasInkStroke, CanvasInkTool } from './canvas-types'
import { fitSingleCubicSampled } from './canvas-stroke-engine'

export interface Pt2D {
  x: number
  y: number
}

export type RecognizedShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse' | 'polyline' | 'curve'

export interface RecognizedCanvasShape {
  kind: RecognizedShapeKind
  tool: CanvasInkTool
  start: Pt2D
  end: Pt2D
  /** Populated for `polyline` (e.g. triangles, L-brackets, multi-segment connectors). */
  vertices?: Pt2D[]
}

const MIN_POINTS = 8
const MIN_DIAGONAL = 24.0
const CLOSED_GAP_FRAC = 0.22
const LINE_DEV_FRAC = 0.08
const RESAMPLE_N = 64
const FINE_RESAMPLE_N = 128
const FINE_CORNER_K = [5, 3, 2] as const
const FINE_MAX_VERTS = 6
const ELLIPSE_RESIDUAL_FRAC = 0.11
const CORNER_ANGLE_RAD = (50.0 * Math.PI) / 180.0
const SHARP_CORNER_RAD = (42.0 * Math.PI) / 180.0
const CIRCLE_ASPECT_MIN = 0.80
const RECT_CORNER_FRAC = 0.14
const RECT_CORNER_SHORT_FRAC = 0.36
const AXIS_SNAP_RAD = (8.0 * Math.PI) / 180.0
const EDGE_DEV_FRAC = 0.065
const EDGE_DEV_SHORT_FRAC = 0.25
const CORNER_FIT_TRIM = 0.22
const MAX_POLY_VERTS = 8

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function dist(a: Pt2D, b: Pt2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function pointToSegmentDist(p: Pt2D, a: Pt2D, b: Pt2D): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-6) return dist(p, a)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** Resample polyline uniformly by arc length into `count` points. */
export function resampleByArcLength(pts: readonly Pt2D[], count: number): Pt2D[] {
  if (pts.length <= 1 || count <= 1) return pts.slice()
  const cum = new Array<number>(pts.length)
  cum[0] = 0
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + dist(pts[i - 1], pts[i])
  }
  const total = cum[pts.length - 1]
  if (total <= 1e-5) return pts.slice(0, 2)

  const out: Pt2D[] = [{ x: pts[0].x, y: pts[0].y }]
  let seg = 1
  for (let k = 1; k < count - 1; k++) {
    const target = (total * k) / (count - 1)
    while (seg < pts.length - 1 && cum[seg] < target) seg++
    const prevLen = cum[seg - 1]
    const span = Math.max(1e-9, cum[seg] - prevLen)
    const t = (target - prevLen) / span
    out.push({
      x: pts[seg - 1].x + (pts[seg].x - pts[seg - 1].x) * t,
      y: pts[seg - 1].y + (pts[seg].y - pts[seg - 1].y) * t,
    })
  }
  out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y })
  return out
}

/** Snap segment endpoint `b` relative to `a` onto horizontal/vertical axis when within 8°. */
export function snapAxisAligned(a: Pt2D, b: Pt2D): Pt2D {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len < 4) return b
  const ang = Math.atan2(Math.abs(dy), Math.abs(dx))
  if (ang <= AXIS_SNAP_RAD) {
    return { x: round1(a.x + Math.sign(dx || 1) * len), y: round1(a.y) }
  }
  if (Math.PI / 2 - ang <= AXIS_SNAP_RAD) {
    return { x: round1(a.x), y: round1(a.y + Math.sign(dy || 1) * len) }
  }
  return { x: round1(b.x), y: round1(b.y) }
}

function turnAngleAt(pts: readonly Pt2D[], idx: number, win: number, closed: boolean): number {
  const n = pts.length
  const getPt = (i: number): Pt2D => {
    if (closed) {
      const m = n - 1
      return pts[((i % m) + m) % m]
    }
    return pts[Math.max(0, Math.min(n - 1, i))]
  }
  const prev = getPt(idx - win)
  const curr = getPt(idx)
  const next = getPt(idx + win)
  const v1x = curr.x - prev.x
  const v1y = curr.y - prev.y
  const v2x = next.x - curr.x
  const v2y = next.y - curr.y
  const l1 = Math.hypot(v1x, v1y)
  const l2 = Math.hypot(v2x, v2y)
  if (l1 < 1e-4 || l2 < 1e-4) return 0
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)))
  return Math.acos(cos)
}

function detectCornerIndices(pts: readonly Pt2D[], win: number, closed: boolean): number[] {
  const n = closed ? pts.length - 1 : pts.length
  if (n < win * 2 + 1) return []
  const tightWin = Math.max(2, Math.floor(win / 2))
  const scores = new Array<number>(n).fill(0)
  for (let i = closed ? 0 : win; i < (closed ? n : n - win); i++) {
    const broad = turnAngleAt(pts, i, win, closed)
    const tight = turnAngleAt(pts, i, tightWin, closed)
    if (broad >= CORNER_ANGLE_RAD && tight >= SHARP_CORNER_RAD) {
      scores[i] = broad
    }
  }

  // Non-maximum suppression within window `win`
  const picks: number[] = []
  for (let i = 0; i < n; i++) {
    if (scores[i] <= 0) continue
    let isPeak = true
    for (let d = -win; d <= win; d++) {
      if (d === 0) continue
      const j = closed ? ((i + d) % n + n) % n : i + d
      if (j < 0 || j >= n) continue
      if (scores[j] > scores[i] || (scores[j] === scores[i] && d < 0)) {
        isPeak = false
        break
      }
    }
    if (isPeak) picks.push(i)
  }
  return picks
}

function validateStraightEdges(
  pts: readonly Pt2D[],
  cornerIndices: readonly number[],
  closed: boolean,
  maxDev: number,
): boolean {
  const seq = closed ? [...cornerIndices, cornerIndices[0] + (pts.length - 1)] : [0, ...cornerIndices, pts.length - 1]
  if (seq.length < 2) return false
  for (let s = 0; s < seq.length - 1; s++) {
    const i0 = seq[s]
    const i1 = seq[s + 1]
    if (i1 - i0 < 2) continue
    const a = pts[i0 % (pts.length - (closed ? 1 : 0))]
    const b = closed ? pts[i1 % (pts.length - 1)] : pts[Math.min(pts.length - 1, i1)]
    for (let k = i0 + 1; k < i1; k++) {
      const p = closed ? pts[k % (pts.length - 1)] : pts[k]
      if (pointToSegmentDist(p, a, b) > maxDev) return false
    }
  }
  return true
}

/** Intersect trimmed lines of adjacent edges to refine rounded hand-drawn corners. */
function refinePolygonVertices(pts: readonly Pt2D[], cornerIndices: readonly number[], closed: boolean): Pt2D[] {
  const n = pts.length - (closed ? 1 : 0)
  const ptAt = (idx: number): Pt2D => (closed ? pts[((idx % n) + n) % n] : pts[Math.max(0, Math.min(pts.length - 1, idx))])
  const rawVerts = cornerIndices.map((idx) => ptAt(idx))
  if (!closed || cornerIndices.length < 3) return rawVerts

  const k = cornerIndices.length
  const edges: Array<{ p: Pt2D; d: Pt2D }> = []
  for (let e = 0; e < k; e++) {
    const i0 = cornerIndices[e]
    const i1 = e + 1 < k ? cornerIndices[e + 1] : cornerIndices[0] + n
    const span = i1 - i0
    const trim = Math.max(1, Math.floor(span * CORNER_FIT_TRIM))
    const a = ptAt(i0 + trim)
    const b = ptAt(Math.max(i0 + trim + 1, i1 - trim))
    edges.push({ p: a, d: { x: b.x - a.x, y: b.y - a.y } })
  }

  return rawVerts.map((orig, i) => {
    const prevEdge = edges[(i - 1 + k) % k]
    const nextEdge = edges[i]
    const det = prevEdge.d.x * nextEdge.d.y - prevEdge.d.y * nextEdge.d.x
    const l1 = Math.hypot(prevEdge.d.x, prevEdge.d.y)
    const l2 = Math.hypot(nextEdge.d.x, nextEdge.d.y)
    if (l1 < 1e-3 || l2 < 1e-3 || Math.abs(det) / (l1 * l2) < 0.25) return orig
    const dx = nextEdge.p.x - prevEdge.p.x
    const dy = nextEdge.p.y - prevEdge.p.y
    const t = (dx * nextEdge.d.y - dy * nextEdge.d.x) / det
    const hit = { x: prevEdge.p.x + prevEdge.d.x * t, y: prevEdge.p.y + prevEdge.d.y * t }
    const maxShift = Math.min(l1, l2) * 0.45
    return dist(orig, hit) <= maxShift ? hit : orig
  })
}

function tryClassifyUprightRect(
  verts: readonly Pt2D[],
  bbox: { minX: number; minY: number; maxX: number; maxY: number },
  diag: number,
  shortSide: number,
): { start: Pt2D; end: Pt2D } | null {
  if (verts.length !== 4) return null
  const tol = Math.min(diag * RECT_CORNER_FRAC, shortSide * RECT_CORNER_SHORT_FRAC)
  const targets: Pt2D[] = [
    { x: bbox.minX, y: bbox.minY },
    { x: bbox.maxX, y: bbox.minY },
    { x: bbox.maxX, y: bbox.maxY },
    { x: bbox.minX, y: bbox.maxY },
  ]
  const matched = new Set<number>()
  for (const v of verts) {
    let bestIdx = -1
    let bestD = Infinity
    for (let t = 0; t < 4; t++) {
      if (matched.has(t)) continue
      const d = dist(v, targets[t])
      if (d <= tol && d < bestD) {
        bestD = d
        bestIdx = t
      }
    }
    if (bestIdx < 0) return null
    matched.add(bestIdx)
  }
  return {
    start: { x: round1(bbox.minX), y: round1(bbox.minY) },
    end: { x: round1(bbox.maxX), y: round1(bbox.maxY) },
  }
}

/** Detect an open line ending in a sharp V hook (single-stroke arrow). */
function tryDetectSingleStrokeArrow(pts: readonly Pt2D[], diag: number): { start: Pt2D; end: Pt2D } | null {
  if (pts.length < 12) return null
  // Check if first 78..90% of arc length is straight and final tail hooks back sharply
  const splitStart = Math.floor(pts.length * 0.72)
  const splitEnd = Math.floor(pts.length * 0.92)
  for (let tipIdx = splitEnd; tipIdx >= splitStart; tipIdx--) {
    const start = pts[0]
    const tip = pts[tipIdx]
    const shaftLen = dist(start, tip)
    if (shaftLen < diag * 0.65) continue
    let maxShaftDev = 0
    for (let i = 1; i < tipIdx; i++) {
      maxShaftDev = Math.max(maxShaftDev, pointToSegmentDist(pts[i], start, tip))
    }
    if (maxShaftDev > shaftLen * LINE_DEV_FRAC) continue

    const tailEnd = pts[pts.length - 1]
    const hookLen = dist(tip, tailEnd)
    if (hookLen < shaftLen * 0.08 || hookLen > shaftLen * 0.42) continue
    const sx = tip.x - start.x
    const sy = tip.y - start.y
    const hx = tailEnd.x - tip.x
    const hy = tailEnd.y - tip.y
    const cos = (sx * hx + sy * hy) / (shaftLen * hookLen)
    // Hook points backward (angle > 115 degrees from shaft forward vector)
    if (cos < -0.35) {
      const snappedTip = snapAxisAligned(start, tip)
      return {
        start: { x: round1(start.x), y: round1(start.y) },
        end: snappedTip,
      }
    }
  }
  return null
}

/**
 * Attempt to recognize a freehand stroke into a clean geometric shape.
 * Returns `null` when the stroke looks like handwriting or an organic sketch.
 */
export function recognizeFreehandShape(rawPoints: readonly CanvasInkPoint[]): RecognizedCanvasShape | null {
  if (rawPoints.length < MIN_POINTS) return null
  const pts: Pt2D[] = rawPoints.map((p) => ({ x: p[0], y: p[1] }))

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  const w = maxX - minX
  const h = maxY - minY
  const diag = Math.hypot(w, h)
  if (diag < MIN_DIAGONAL) return null
  const shortSide = Math.max(1, Math.min(w, h))
  const bbox = { minX, minY, maxX, maxY }

  const resampled = resampleByArcLength(pts, RESAMPLE_N)
  const first = resampled[0]
  const last = resampled[resampled.length - 1]
  const gap = dist(first, last)

  // 1. Open straight line check first (fast & unambiguous)
  if (gap > diag * 0.45) {
    let maxLineDev = 0
    for (let i = 1; i < resampled.length - 1; i++) {
      maxLineDev = Math.max(maxLineDev, pointToSegmentDist(resampled[i], first, last))
    }
    if (maxLineDev <= gap * LINE_DEV_FRAC) {
      return {
        kind: 'line',
        tool: 'line',
        start: { x: round1(first.x), y: round1(first.y) },
        end: snapAxisAligned(first, last),
      }
    }
    const arrow = tryDetectSingleStrokeArrow(resampled, diag)
    if (arrow) {
      return { kind: 'arrow', tool: 'arrow', start: arrow.start, end: arrow.end }
    }
  }

  const closed = gap <= diag * CLOSED_GAP_FRAC
  const edgeMaxDev = Math.min(diag * EDGE_DEV_FRAC, Math.max(4, shortSide * EDGE_DEV_SHORT_FRAC))

  // 2. Closed-shape classification: check corners first so boxes/triangles never turn into ellipses
  if (closed) {
    const tryClosedPolygon = (sampled: readonly Pt2D[], win: number, maxVerts: number): RecognizedCanvasShape | null => {
      const corners = detectCornerIndices(sampled, win, true)
      if (corners.length < 3 || corners.length > maxVerts) return null
      if (!validateStraightEdges(sampled, corners, true, edgeMaxDev)) return null
      const verts = refinePolygonVertices(sampled, corners, true)
      const rect = tryClassifyUprightRect(verts, bbox, diag, shortSide)
      if (rect) {
        return { kind: 'rect', tool: 'rect', start: rect.start, end: rect.end }
      }
      // Snap near-axis polygon edges cleanly (e.g. right triangle, diamond, trapezoid)
      const closedVerts: Pt2D[] = verts.map((v) => ({ x: round1(v.x), y: round1(v.y) }))
      for (let i = 1; i < closedVerts.length; i++) {
        closedVerts[i] = snapAxisAligned(closedVerts[i - 1], closedVerts[i])
      }
      closedVerts.push({ ...closedVerts[0] })
      return {
        kind: 'polyline',
        tool: 'pen',
        start: closedVerts[0],
        end: closedVerts[closedVerts.length - 1],
        vertices: closedVerts,
      }
    }

    const coarseHit = tryClosedPolygon(resampled, 5, MAX_POLY_VERTS)
    if (coarseHit) return coarseHit

    // Smooth closed loop with no sharp corners -> test ellipse / circle fit
    const coarseCorners = detectCornerIndices(resampled, 4, true)
    if (coarseCorners.length <= 1 && shortSide >= diag * 0.14) {
      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      const rx = Math.max(4, w / 2)
      const ry = Math.max(4, h / 2)
      let sumSq = 0
      for (const p of resampled) {
        const nr = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1
        sumSq += nr * nr
      }
      const rms = Math.sqrt(sumSq / resampled.length)
      if (rms <= ELLIPSE_RESIDUAL_FRAC) {
        const aspect = Math.min(rx, ry) / Math.max(rx, ry)
        if (aspect >= CIRCLE_ASPECT_MIN) {
          const r = (rx + ry) / 2
          return {
            kind: 'ellipse',
            tool: 'ellipse',
            start: { x: round1(cx - r), y: round1(cy - r) },
            end: { x: round1(cx + r), y: round1(cy + r) },
          }
        }
        return {
          kind: 'ellipse',
          tool: 'ellipse',
          start: { x: round1(minX), y: round1(minY) },
          end: { x: round1(maxX), y: round1(maxY) },
        }
      }
    }

    // Retry on finer 128-sample path for narrow rectangles whose short end merged in coarse window
    const fine = resampleByArcLength(pts, FINE_RESAMPLE_N)
    for (const k of FINE_CORNER_K) {
      const fineHit = tryClosedPolygon(fine, k, FINE_MAX_VERTS)
      if (fineHit) return fineHit
    }
    return null
  }

  // 3. Open multi-segment polyline (e.g. L-connector, check-bracket, 2..5 straight segments)
  const openCorners = detectCornerIndices(resampled, 5, false)
  if (openCorners.length >= 1 && openCorners.length <= 4) {
    if (validateStraightEdges(resampled, openCorners, false, edgeMaxDev)) {
      const rawVerts: Pt2D[] = [
        { x: round1(first.x), y: round1(first.y) },
        ...openCorners.map((idx) => ({ x: round1(resampled[idx].x), y: round1(resampled[idx].y) })),
        { x: round1(last.x), y: round1(last.y) },
      ]
      for (let i = 1; i < rawVerts.length; i++) {
        rawVerts[i] = snapAxisAligned(rawVerts[i - 1], rawVerts[i])
      }
      return {
        kind: 'polyline',
        tool: 'pen',
        start: rawVerts[0],
        end: rawVerts[rawVerts.length - 1],
        vertices: rawVerts,
      }
    }
  }

  // 4. Single clean mathematical cubic Bézier arc (e.g. parabola, arch, smooth connector curve; Schneider 1990)
  if (openCorners.length <= 1) {
    const fitted = fitSingleCubicSampled(resampled, Math.max(3.5, diag * 0.045), 32)
    if (fitted && fitted.length >= 4) {
      return {
        kind: 'curve',
        tool: 'pen',
        start: { x: round1(fitted[0].x), y: round1(fitted[0].y) },
        end: { x: round1(fitted[fitted.length - 1].x), y: round1(fitted[fitted.length - 1].y) },
        vertices: fitted.map((p) => ({ x: round1(p.x), y: round1(p.y) })),
      }
    }
  }

  return null
}

/** Convert a recognized shape into a normalized `CanvasInkStroke` preserving brush style & authorship. */
export function shapeToInkStroke(
  baseStroke: Pick<CanvasInkStroke, 'id' | 'color' | 'size' | 'opacity' | 'author' | 'layer' | 'createdAt'> &
    Partial<Pick<CanvasInkStroke, 'tool' | 'brush'>>,
  shape: RecognizedCanvasShape,
): CanvasInkStroke {
  // Highlighter hold-to-snap (`xnotes` `HighlighterShape.kt`): trace the snapped line/box/curve as crisp highlighter ink!
  if (baseStroke.tool === 'highlighter') {
    return traceHighlighterShape(baseStroke, shape)
  }

  if (shape.kind === 'curve' && shape.vertices && shape.vertices.length >= 2) {
    return {
      ...baseStroke,
      tool: 'pen',
      hasRealPressure: true,
      straight: true,
      points: shape.vertices.map((v): CanvasInkPoint => [round1(v.x), round1(v.y), 0.52]),
    }
  }

  if (shape.kind === 'polyline' && shape.vertices && shape.vertices.length >= 2) {
    const pts: CanvasInkPoint[] = []
    for (let i = 0; i < shape.vertices.length; i++) {
      const v = shape.vertices[i]
      if (i > 0) {
        const prev = shape.vertices[i - 1]
        const segLen = dist(prev, v)
        const steps = Math.max(2, Math.min(24, Math.ceil(segLen / 12)))
        for (let k = 1; k < steps; k++) {
          const t = k / steps
          pts.push([round1(prev.x + (v.x - prev.x) * t), round1(prev.y + (v.y - prev.y) * t), 0.5])
        }
      }
      pts.push([round1(v.x), round1(v.y), 0.5])
    }
    return {
      ...baseStroke,
      tool: 'pen',
      hasRealPressure: true,
      straight: true,
      points: pts,
    }
  }

  return {
    ...baseStroke,
    tool: shape.tool,
    hasRealPressure: false,
    straight: true,
    points: [
      [round1(shape.start.x), round1(shape.start.y), 0.5],
      [round1(shape.end.x), round1(shape.end.y), 0.5],
    ],
  }
}

export function traceHighlighterShape(
  baseStroke: Pick<CanvasInkStroke, 'id' | 'brush' | 'color' | 'size' | 'opacity' | 'author' | 'layer' | 'createdAt'>,
  shape: RecognizedCanvasShape,
): CanvasInkStroke {
  let pts: CanvasInkPoint[]
  if (shape.kind === 'rect') {
    const x0 = Math.min(shape.start.x, shape.end.x)
    const y0 = Math.min(shape.start.y, shape.end.y)
    const x1 = Math.max(shape.start.x, shape.end.x)
    const y1 = Math.max(shape.start.y, shape.end.y)
    pts = [
      [round1(x0), round1(y0), 0.7],
      [round1(x1), round1(y0), 0.7],
      [round1(x1), round1(y1), 0.7],
      [round1(x0), round1(y1), 0.7],
      [round1(x0), round1(y0), 0.7],
    ]
  } else if (shape.kind === 'ellipse') {
    const cx = (shape.start.x + shape.end.x) / 2
    const cy = (shape.start.y + shape.end.y) / 2
    const rx = Math.abs(shape.end.x - shape.start.x) / 2
    const ry = Math.abs(shape.end.y - shape.start.y) / 2
    pts = []
    for (let i = 0; i <= 36; i++) {
      const a = (i / 36) * Math.PI * 2
      pts.push([round1(cx + Math.cos(a) * rx), round1(cy + Math.sin(a) * ry), 0.7])
    }
  } else if (shape.vertices && shape.vertices.length >= 2) {
    pts = shape.vertices.map((v): CanvasInkPoint => [round1(v.x), round1(v.y), 0.7])
  } else {
    pts = [
      [round1(shape.start.x), round1(shape.start.y), 0.7],
      [round1(shape.end.x), round1(shape.end.y), 0.7],
    ]
  }
  return {
    ...baseStroke,
    tool: 'highlighter',
    hasRealPressure: true,
    straight: true,
    points: pts,
  }
}
