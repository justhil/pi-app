import { getStroke, type StrokeOptions } from 'perfect-freehand'
import { buildStrokeRibbon } from './canvas-stroke-engine'
import type {
  CanvasBoardBackground,
  CanvasBoardEdge,
  CanvasBoardEdgeSide,
  CanvasBoardLayout,
  CanvasBoardNode,
  CanvasBoardNodeType,
  CanvasBoardOverlap,
  CanvasBoardPageFrame,
  CanvasBoardPagePreset,
  CanvasBoardPayload,
  CanvasBoardPlace,
  CanvasBoardSpatialReport,
  CanvasBoardViewportState,
  CanvasDelegationPayload,
  CanvasDevicePayload,
  CanvasDiagramPayload,
  CanvasHtmlPayload,
  CanvasImagePayload,
  CanvasInkPoint,
  CanvasInkRegionSummary,
  CanvasInkStroke,
  CanvasMarkdownPayload,
  CanvasMediaKind,
  CanvasMediaPayload,
  CanvasNodeRuntimeMeta,
  CanvasOverlayMarker,
  CanvasPatchOp,
  CanvasSurfaceKind,
  CanvasSurfacePayload,
  CanvasUiBlockPayload,
} from './canvas-types'

export interface InkBBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const DEFAULT_NODE_SIZE: Record<CanvasBoardNodeType, { w: number; h: number }> = {
  audio: { w: 360, h: 164 },
  video: { w: 460, h: 316 },
  image: { w: 420, h: 320 },
  note: { w: 320, h: 200 },
  diagram: { w: 560, h: 380 },
  html: { w: 880, h: 600 },
  'ui-block': { w: 540, h: 380 },
  'device-stream': { w: 400, h: 680 },
  'review-view': { w: 620, h: 440 },
  'delegation-tree': { w: 620, h: 420 },
  group: { w: 760, h: 440 },
}

export const PAGE_PRESET_SIZE: Record<CanvasBoardPagePreset, { w: number; h: number }> = {
  'a4-portrait': { w: 840, h: 1188 },
  'a4-landscape': { w: 1188, h: 840 },
  'tablet-16x10': { w: 960, h: 1536 },
  'tablet-4x3': { w: 960, h: 1280 },
  free: { w: 960, h: 1280 },
}

const DEFAULT_GAP = 32
const GROUP_PAD_X = 24
const GROUP_PAD_TOP = 46
const GROUP_PAD_BOTTOM = 24
const MIN_NODE_W = 180
const MIN_NODE_H = 84

export function round1(v: number): number {
  return Math.round(v * 10) / 10
}

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

export function deepMergeRecord(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  if (depth >= 8) return { ...base, ...patch }
  const out: Record<string, unknown> = { ...base }
  for (const [key, val] of Object.entries(patch)) {
    const prev = out[key]
    if (isPlainRecord(prev) && isPlainRecord(val)) {
      out[key] = deepMergeRecord(prev, val, depth + 1)
    } else {
      out[key] = val
    }
  }
  return out
}

export function inferMediaKindFromExtension(filePath: string): CanvasMediaKind | null {
  const clean = filePath.split('?')[0].split('#')[0].toLowerCase()
  if (/\.(mp3|wav|ogg|m4a|aac|flac|opus)$/.test(clean)) return 'audio'
  if (/\.(mp4|webm|mov|mkv|m4v)$/.test(clean)) return 'video'
  if (/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/.test(clean)) return 'image'
  return null
}

/**
 * Decimate raw 240Hz stylus samples into compact, visually lossless world-space points
 * (0.1px coordinate precision, 0.001 pressure precision, drop points <0.7px apart unless pressure delta is sharp).
 */
export function compactInkPoints(raw: readonly CanvasInkPoint[], minDist = 0.7): CanvasInkPoint[] {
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
    const tx = Math.round(pt[3] ?? 0) || 0, ty = Math.round(pt[4] ?? 0) || 0
    out.push(tx || ty ? [x, y, p, tx, ty] : [x, y, p])
    lastX = x
    lastY = y
    lastP = p
  }
  return out
}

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

/** Shared by dry ink, SVG, conservative bounds and the swept eraser. */
export function arrowWings(a: CanvasInkPoint, b: CanvasInkPoint, size: number): [number, number][] {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
  const length = Math.max(10, size * 3.4), spread = Math.PI / 6.5
  return [angle - spread, angle + spread].map(t => [b[0] - length * Math.cos(t), b[1] - length * Math.sin(t)])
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
  if (stroke.tool === 'arrow' && stroke.points.length > 1) {
    for (const [x, y] of arrowWings(stroke.points[0], stroke.points[stroke.points.length - 1], stroke.size)) {
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  return {
    minX: round1(minX - pad),
    minY: round1(minY - pad),
    maxX: round1(maxX + pad),
    maxY: round1(maxY + pad),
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

export interface RibbonPathSink {
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void
  closePath(): void
}

export function traceRibbonOutlineToSink(
  stroke: CanvasInkStroke,
  sink: RibbonPathSink,
  opts?: { raw?: boolean },
): boolean {
  const rib = buildStrokeRibbon(stroke, { finished: true, raw: opts?.raw ?? stroke.rawInput })
  const n = rib.pointCount
  if (n === 0) return false
  if (n === 1) {
    const cx = round1(rib.centerline[0])
    const cy = round1(rib.centerline[1])
    const r = Math.max(0.5, round1(rib.halfWidths[0]))
    sink.moveTo(round1(cx - r), cy)
    sink.quadraticCurveTo(round1(cx - r), round1(cy - r), cx, round1(cy - r))
    sink.quadraticCurveTo(round1(cx + r), round1(cy - r), round1(cx + r), cy)
    sink.quadraticCurveTo(round1(cx + r), round1(cy + r), cx, round1(cy + r))
    sink.quadraticCurveTo(round1(cx - r), round1(cy + r), round1(cx - r), cy)
    sink.closePath()
    return true
  }

  const linear = opts?.raw === true || stroke.rawInput === true || stroke.straight === true
  sink.moveTo(round1(rib.leftRail[0]), round1(rib.leftRail[1]))
  for (let i = 1; i < n; i++) {
    const lx0 = round1(rib.leftRail[2 * (i - 1)])
    const ly0 = round1(rib.leftRail[2 * (i - 1) + 1])
    const lx1 = round1(rib.leftRail[2 * i])
    const ly1 = round1(rib.leftRail[2 * i + 1])
    if (linear) {
      sink.lineTo(lx1, ly1)
    } else {
      sink.quadraticCurveTo(lx0, ly0, round1((lx0 + lx1) * 0.5), round1((ly0 + ly1) * 0.5))
    }
  }
  const lastIdx = 2 * (n - 1)
  const lastLx = round1(rib.leftRail[lastIdx])
  const lastLy = round1(rib.leftRail[lastIdx + 1])
  const lastRx = round1(rib.rightRail[lastIdx])
  const lastRy = round1(rib.rightRail[lastIdx + 1])
  sink.lineTo(lastLx, lastLy)
  if (stroke.tool !== 'highlighter') {
    const cx = rib.centerline[lastIdx]
    const cy = rib.centerline[lastIdx + 1]
    // Outward tangent from left->right normal: n = (left - center), t = (-ny, nx)
    const nx = rib.leftRail[lastIdx] - cx
    const ny = rib.leftRail[lastIdx + 1] - cy
    const tx = -ny
    const ty = nx
    const tipX = round1(cx + tx)
    const tipY = round1(cy + ty)
    sink.quadraticCurveTo(round1(lastLx + tx), round1(lastLy + ty), tipX, tipY)
    sink.quadraticCurveTo(round1(lastRx + tx), round1(lastRy + ty), lastRx, lastRy)
  } else {
    sink.lineTo(lastRx, lastRy)
  }

  for (let i = n - 2; i >= 0; i--) {
    const rx0 = round1(rib.rightRail[2 * (i + 1)])
    const ry0 = round1(rib.rightRail[2 * (i + 1) + 1])
    const rx1 = round1(rib.rightRail[2 * i])
    const ry1 = round1(rib.rightRail[2 * i + 1])
    if (linear) {
      sink.lineTo(rx1, ry1)
    } else {
      sink.quadraticCurveTo(rx0, ry0, round1((rx0 + rx1) * 0.5), round1((ry0 + ry1) * 0.5))
    }
  }
  const firstRx = round1(rib.rightRail[0])
  const firstRy = round1(rib.rightRail[1])
  const firstLx = round1(rib.leftRail[0])
  const firstLy = round1(rib.leftRail[1])
  sink.lineTo(firstRx, firstRy)
  if (stroke.tool !== 'highlighter') {
    const cx = rib.centerline[0]
    const cy = rib.centerline[1]
    // Backward tangent at stroke start: -t = (ny, -nx)
    const nx = rib.leftRail[0] - cx
    const ny = rib.leftRail[1] - cy
    const bx = ny
    const by = -nx
    const headX = round1(cx + bx)
    const headY = round1(cy + by)
    sink.quadraticCurveTo(round1(firstRx + bx), round1(firstRy + by), headX, headY)
    sink.quadraticCurveTo(round1(firstLx + bx), round1(firstLy + by), firstLx, firstLy)
  }
  sink.closePath()
  return true
}

export function buildRibbonOutlineSvgPath(stroke: CanvasInkStroke, opts?: { raw?: boolean }): string {
  const parts: string[] = []
  const ok = traceRibbonOutlineToSink(
    stroke,
    {
      moveTo: (x, y) => parts.push(`M ${round1(x)} ${round1(y)}`),
      lineTo: (x, y) => parts.push(`L ${round1(x)} ${round1(y)}`),
      quadraticCurveTo: (cx, cy, x, y) => parts.push(`Q ${round1(cx)} ${round1(cy)} ${round1(x)} ${round1(y)}`),
      closePath: () => parts.push('Z'),
    },
    opts,
  )
  return ok ? parts.join(' ') : ''
}

export function buildFreehandPathData(stroke: CanvasInkStroke, opts?: { raw?: boolean }): string {
  if (stroke.points.length === 0) return ''
  return buildRibbonOutlineSvgPath(stroke, { raw: opts?.raw ?? stroke.rawInput })
}

function liftHexForDarkSurface(color: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return color
  const n = Number.parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  // Relative luminance in sRGB
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (lum >= 0.34) return color
  // Lift dark saturated/near-black strokes so they keep >= 4.5:1 legibility on dark themes & blueprint
  const lift = Math.min(0.56, (0.38 - lum) * 1.35)
  const nr = Math.round(r + (255 - r) * lift)
  const ng = Math.round(g + (255 - g) * lift)
  const nb = Math.round(b + (255 - b) * lift)
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`
}

export function resolveInkColor(color: string, resolvedForeground: string, isDarkSurface = false): string {
  if (!color || color === 'ink' || color === 'currentColor') {
    return resolvedForeground || (isDarkSurface ? '#f1f5f9' : '#18181b')
  }
  return isDarkSurface ? liftHexForDarkSurface(color) : color
}

export function summarizeInkRegions(
  strokes: readonly CanvasInkStroke[],
  nodes: readonly CanvasBoardNode[],
  nodeRectFn: (node: CanvasBoardNode) => { x: number; y: number; w: number; h: number } = nodeRect,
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

export function nodeRect(node: CanvasBoardNode): Rect {
  const def = DEFAULT_NODE_SIZE[node.type] ?? DEFAULT_NODE_SIZE.note
  return {
    x: num(node.x) ?? 0,
    y: num(node.y) ?? 0,
    w: Math.max(MIN_NODE_W, num(node.w) ?? def.w),
    h: Math.max(MIN_NODE_H, num(node.h) ?? def.h),
  }
}

export function rectOverlapArea(a: Rect, b: Rect): number {
  const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const yOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  if (xOverlap <= 1 || yOverlap <= 1) return 0
  return Math.round(xOverlap * yOverlap)
}

function resolvePlace(
  node: CanvasBoardNode,
  place: CanvasBoardPlace,
  existingById: Map<string, CanvasBoardNode>,
): { x: number; y: number; groupId?: string } | null {
  const anchor = existingById.get(place.relativeTo)
  if (!anchor) return null
  const ar = nodeRect(anchor)
  const nr = nodeRect(node)
  const gap = Math.max(8, num(place.gap) ?? DEFAULT_GAP)

  switch (place.side) {
    case 'right':
      return { x: Math.round(ar.x + ar.w + gap), y: Math.round(ar.y), groupId: node.groupId ?? anchor.groupId }
    case 'left':
      return { x: Math.round(ar.x - nr.w - gap), y: Math.round(ar.y), groupId: node.groupId ?? anchor.groupId }
    case 'bottom':
      return { x: Math.round(ar.x), y: Math.round(ar.y + ar.h + gap), groupId: node.groupId ?? anchor.groupId }
    case 'top':
      return { x: Math.round(ar.x), y: Math.round(ar.y - nr.h - gap), groupId: node.groupId ?? anchor.groupId }
    case 'inside': {
      const siblings = [...existingById.values()].filter(
        (item) => item.id !== node.id && item.groupId === anchor.id && item.type !== 'group',
      )
      if (siblings.length === 0) {
        return {
          x: Math.round(ar.x + GROUP_PAD_X),
          y: Math.round(ar.y + GROUP_PAD_TOP),
          groupId: anchor.id,
        }
      }
      const rightmost = siblings.reduce((best, item) => {
        const r = nodeRect(item)
        return r.x + r.w > best.x + best.w ? r : best
      }, nodeRect(siblings[0]))
      return {
        x: Math.round(rightmost.x + rightmost.w + gap),
        y: Math.round(rightmost.y),
        groupId: anchor.id,
      }
    }
    default:
      return null
  }
}

function fitGroupsAroundChildren(
  nodes: CanvasBoardNode[],
  explicitGroupSizes: ReadonlyMap<string, { hasW: boolean; hasH: boolean }>,
): CanvasBoardNode[] {
  const childrenByGroup = new Map<string, CanvasBoardNode[]>()
  for (const n of nodes) {
    if (n.type !== 'group' && n.groupId) {
      const list = childrenByGroup.get(n.groupId) ?? []
      list.push(n)
      childrenByGroup.set(n.groupId, list)
    }
  }
  return nodes.map((n) => {
    if (n.type !== 'group') return n
    const kids = childrenByGroup.get(n.id)
    if (!kids || kids.length === 0) return n
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const k of kids) {
      const r = nodeRect(k)
      if (r.x < minX) minX = r.x
      if (r.y < minY) minY = r.y
      if (r.x + r.w > maxX) maxX = r.x + r.w
      if (r.y + r.h > maxY) maxY = r.y + r.h
    }
    const desiredX = Math.round(minX - GROUP_PAD_X)
    const desiredY = Math.round(minY - GROUP_PAD_TOP)
    const desiredW = Math.round(maxX - minX + GROUP_PAD_X * 2)
    const desiredH = Math.round(maxY - minY + GROUP_PAD_TOP + GROUP_PAD_BOTTOM)
    const explicit = explicitGroupSizes.get(n.id)
    return {
      ...n,
      x: desiredX,
      y: desiredY,
      w: explicit?.hasW ? Math.max(desiredW, num(n.w) ?? 0) : desiredW,
      h: explicit?.hasH ? Math.max(desiredH, num(n.h) ?? 0) : desiredH,
    }
  })
}

// Move a batch as a whole so comparison cards keep their relative layout. Only
// automatic additions use this. Strokes can be far apart, so a union of the
// whole drawing would send a new card thousands of pixels off screen.
function clearPaperAndInk(nodes: CanvasBoardNode[], pages: CanvasBoardPageFrame[], strokes: CanvasInkStroke[], gap: number) {
  if (!pages.length && !strokes.length) return
  const block = computeBoardBounds(nodes)
  if (!block) return
  const blockers: InkBBox[] = pages.map(p => ({ minX: p.x, minY: p.y, maxX: p.x + p.w, maxY: p.y + p.h }))
  for (const s of strokes) blockers.push(strokeBBox(s))
  const vertical = blockers.filter(b => b.minX < block.maxX + gap && b.maxX + gap > block.minX)
  if (!vertical.some(b => b.minY < block.maxY + gap && b.maxY + gap > block.minY)) return
  const horizontal = blockers.filter(b => b.minY < block.maxY + gap && b.maxY + gap > block.minY)
  let dx = 0, dy = 0
  for (const b of horizontal.sort((a, b) => a.minX - b.minX)) {
    if (block.maxX + dx + gap <= b.minX) break
    dx = Math.max(dx, Math.ceil(b.maxX + gap - block.minX))
  }
  for (const b of vertical.sort((a, b) => a.minY - b.minY)) {
    if (block.maxY + dy + gap <= b.minY) break
    dy = Math.max(dy, Math.ceil(b.maxY + gap - block.minY))
  }
  for (const n of nodes) {
    if (dx < dy) n.x = n.x! + dx
    else n.y = n.y! + dy
  }
}

export function layoutBoardNodes(
  rawNodes: readonly CanvasBoardNode[],
  layout: CanvasBoardLayout,
  options?: {
    columns?: number
    gap?: number
    forceRelayout?: boolean
    avoid?: { pages: CanvasBoardPageFrame[]; strokes: CanvasInkStroke[] }
  },
): CanvasBoardNode[] {
  const gap = Math.max(12, num(options?.gap) ?? DEFAULT_GAP)
  const force = Boolean(options?.forceRelayout)
  const explicitGroupSizes = new Map<string, { hasW: boolean; hasH: boolean }>()
  const nodes: CanvasBoardNode[] = rawNodes.map((n) => {
    if (n.type === 'group') {
      explicitGroupSizes.set(n.id, { hasW: num(n.w) !== undefined, hasH: num(n.h) !== undefined })
    }
    const def = DEFAULT_NODE_SIZE[n.type] ?? DEFAULT_NODE_SIZE.note
    return {
      ...n,
      w: Math.max(MIN_NODE_W, num(n.w) ?? def.w),
      h: Math.max(MIN_NODE_H, num(n.h) ?? def.h),
    }
  })

  if (nodes.length === 0) return nodes

  const groups = nodes.filter((n) => n.type === 'group')
  const content = nodes.filter((n) => n.type !== 'group')

  const placedMap = new Map<string, CanvasBoardNode>()
  for (const n of nodes) {
    if (!force && num(n.x) !== undefined && num(n.y) !== undefined) {
      placedMap.set(n.id, n)
    }
  }

  if (!force) {
    for (const n of nodes) {
      if (placedMap.has(n.id)) continue
      if (n.place) {
        const resolved = resolvePlace(n, n.place, placedMap)
        if (resolved) {
          n.x = resolved.x
          n.y = resolved.y
          if (resolved.groupId) n.groupId = resolved.groupId
          placedMap.set(n.id, n)
        }
      }
    }
  }

  const needsLayout = force
    ? content
    : content.filter((n) => num(n.x) === undefined || num(n.y) === undefined)

  if (needsLayout.length > 0) {
    const effectiveLayout: CanvasBoardLayout =
      layout === 'free' ? (needsLayout.length <= 3 ? 'row' : 'grid') : layout

    const originX = 48
    let originY = 48
    if (!force && placedMap.size > 0) {
      let maxY = 0
      for (const existing of placedMap.values()) {
        if (existing.type === 'group') continue
        const r = nodeRect(existing)
        if (r.y + r.h > maxY) maxY = r.y + r.h
      }
      if (maxY > 0) originY = Math.round(maxY + gap * 1.5)
    }

    if (effectiveLayout === 'storyboard' && groups.length > 0) {
      let cursorX = originX
      const assignedIds = new Set<string>()
      for (const grp of groups) {
        const kids = needsLayout.filter((n) => n.groupId === grp.id)
        let colY = originY + GROUP_PAD_TOP
        let maxW = 340
        for (const kid of kids) {
          kid.x = Math.round(cursorX + GROUP_PAD_X)
          kid.y = Math.round(colY)
          colY += (kid.h ?? 200) + gap
          maxW = Math.max(maxW, kid.w ?? 340)
          assignedIds.add(kid.id)
        }
        cursorX += maxW + GROUP_PAD_X * 2 + gap * 1.5
      }
      const ungrouped = needsLayout.filter((n) => !assignedIds.has(n.id))
      let ux = assignedIds.size > 0 ? cursorX : originX
      const uy = originY
      for (const kid of ungrouped) {
        kid.x = Math.round(ux)
        kid.y = Math.round(uy)
        ux += (kid.w ?? 340) + gap
      }
    } else if (effectiveLayout === 'row' || effectiveLayout === 'storyboard') {
      let cursorX = originX
      for (const n of needsLayout) {
        n.x = Math.round(cursorX)
        n.y = Math.round(originY)
        cursorX += (n.w ?? 340) + gap
      }
    } else if (effectiveLayout === 'column') {
      let cursorY = originY
      for (const n of needsLayout) {
        n.x = Math.round(originX)
        n.y = Math.round(cursorY)
        cursorY += (n.h ?? 200) + gap
      }
    } else {
      const cols = Math.max(1, Math.min(4, num(options?.columns) ?? (needsLayout.length <= 2 ? needsLayout.length : 3)))
      const colWidths = new Array<number>(cols).fill(0)
      needsLayout.forEach((n, idx) => {
        const c = idx % cols
        colWidths[c] = Math.max(colWidths[c], n.w ?? 340)
      })
      const rowCount = Math.ceil(needsLayout.length / cols)
      const rowHeights = new Array<number>(rowCount).fill(0)
      needsLayout.forEach((n, idx) => {
        const r = Math.floor(idx / cols)
        rowHeights[r] = Math.max(rowHeights[r], n.h ?? 200)
      })
      needsLayout.forEach((n, idx) => {
        const c = idx % cols
        const r = Math.floor(idx / cols)
        let x = originX
        for (let i = 0; i < c; i++) x += colWidths[i] + gap
        let y = originY
        for (let i = 0; i < r; i++) y += rowHeights[i] + gap
        n.x = Math.round(x)
        n.y = Math.round(y)
      })
    }
    if (!force && options?.avoid) clearPaperAndInk(needsLayout, options.avoid.pages, options.avoid.strokes, gap)
  }

  let groupCursorX = 48
  for (const grp of groups) {
    if (num(grp.x) === undefined) {
      grp.x = groupCursorX
      groupCursorX += (grp.w ?? 400) + gap
    }
    if (num(grp.y) === undefined) grp.y = 48
  }

  const withGroups = fitGroupsAroundChildren(nodes, explicitGroupSizes)
  return withGroups.map(({ place: _ignored, ...rest }) => rest)
}

export function normalizePageFrame(frame: CanvasBoardPageFrame, fallbackIndex = 0): CanvasBoardPageFrame {
  const preset: CanvasBoardPagePreset = frame.preset ?? 'a4-portrait'
  const def = PAGE_PRESET_SIZE[preset] ?? PAGE_PRESET_SIZE['a4-portrait']
  return {
    ...frame,
    id: frame.id || `page-${fallbackIndex + 1}`,
    index: typeof frame.index === 'number' && Number.isFinite(frame.index) ? Math.max(0, Math.round(frame.index)) : fallbackIndex,
    preset,
    x: Math.round(num(frame.x) ?? 48),
    y: Math.round(num(frame.y) ?? 48 + fallbackIndex * (def.h + 64)),
    w: Math.max(240, Math.round(num(frame.w) ?? def.w)),
    h: Math.max(240, Math.round(num(frame.h) ?? def.h)),
  }
}

export function normalizeBoardPayload(raw: CanvasBoardPayload): CanvasBoardPayload {
  const layout: CanvasBoardLayout = raw.layout ?? 'free'
  const nodes = layoutBoardNodes(Array.isArray(raw.nodes) ? raw.nodes : [], layout, {
    columns: raw.columns,
    gap: raw.gap,
    forceRelayout: false,
  })
  const nodeIdSet = new Set(nodes.map((n) => n.id))
  const edges = Array.isArray(raw.edges)
    ? raw.edges.filter((e) => e && e.id && nodeIdSet.has(e.from) && nodeIdSet.has(e.to))
    : []
  const strokes = Array.isArray(raw.strokes)
    ? raw.strokes.filter((s) => s && Array.isArray(s.points) && s.points.length > 0).map(normalizeInkStroke)
    : []
  const pages = Array.isArray(raw.pages)
    ? raw.pages
        .filter((p) => p && typeof p === 'object')
        .map((p, idx) => normalizePageFrame(p, idx))
        .sort((a, b) => a.index - b.index)
    : undefined
  const normalizedNodes = nodes.map((n) =>
    Array.isArray(n.strokes) && n.strokes.length > 0
      ? { ...n, strokes: n.strokes.filter((s) => s && Array.isArray(s.points) && s.points.length > 0).map(normalizeInkStroke) }
      : n,
  )
  const expandedNodeId =
    typeof raw.expandedNodeId === 'string' && nodeIdSet.has(raw.expandedNodeId)
      ? raw.expandedNodeId
      : null
  return {
    ...raw,
    layout,
    nodes: normalizedNodes,
    ...(normalizedNodes.some(n => n.type === 'review-view') ? { localReview: true } : {}),
    edges,
    strokes,
    ...(pages && pages.length > 0 ? { pages } : {}),
    expandedNodeId,
  }
}

function upsertOverlayMarkers(
  existing: CanvasOverlayMarker[] | undefined,
  incoming: CanvasOverlayMarker[],
): CanvasOverlayMarker[] {
  const list = [...(existing ?? [])]
  for (const marker of incoming) {
    if (!marker || typeof marker.id !== 'string' || !marker.id.trim()) continue
    const idx = list.findIndex((item) => item.id === marker.id)
    if (idx >= 0) list[idx] = { ...list[idx], ...marker }
    else list.push(marker)
  }
  return list
}

export const BOARD_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'layout',
  'columns',
  'gap',
  'nodes',
  'edges',
  'strokes',
  'pages',
  'hideGradingLayer',
  'background',
  'filePath',
  'expandedNodeId',
  'focusNodeId',
  'focusNonce',
])

export function patchNodeWithLegacyShorthand(
  node: CanvasBoardNode,
  payloadPatch: Record<string, unknown> | undefined,
  mergeMode: 'shallow' | 'deep',
  clearMarkers?: boolean,
  appendMarkers?: CanvasOverlayMarker[],
): CanvasBoardNode {
  const applyObj = (base: Record<string, unknown>, patchObj: Record<string, unknown>): Record<string, unknown> =>
    mergeMode === 'deep' ? deepMergeRecord(base, patchObj) : { ...base, ...patchObj }

  const next: CanvasBoardNode = { ...node }
  if (node.type === 'html') {
    const merged = payloadPatch ? applyObj({ ...(node.htmlPayload ?? {}) }, payloadPatch) : { ...(node.htmlPayload ?? {}) }
    next.htmlPayload = merged as unknown as CanvasHtmlPayload
    if (typeof merged.filePath === 'string') next.filePath = merged.filePath
  } else if (node.type === 'ui-block') {
    const base = { ...(node.uiBlockPayload ?? { component: 'card', props: {} }) } as unknown as Record<string, unknown>
    const merged = payloadPatch ? applyObj(base, payloadPatch) : base
    next.uiBlockPayload = merged as unknown as CanvasUiBlockPayload
    if (typeof merged.caption === 'string') next.caption = merged.caption
  } else if (node.type === 'device-stream') {
    let base: Record<string, unknown> = { ...(node.devicePayload ?? {}) }
    if (clearMarkers) base.markers = []
    if (payloadPatch) base = applyObj(base, payloadPatch)
    if (Array.isArray(appendMarkers) && appendMarkers.length > 0) {
      const existingMarkers = Array.isArray(base.markers) ? (base.markers as CanvasOverlayMarker[]) : undefined
      base.markers = upsertOverlayMarkers(existingMarkers, appendMarkers)
    }
    next.devicePayload = base as unknown as CanvasDevicePayload
  } else if (node.type === 'delegation-tree') {
    const base: Record<string, unknown> = { ...(node.delegationPayload ?? { source: 'live' }) }
    next.delegationPayload = (payloadPatch ? applyObj(base, payloadPatch) : base) as unknown as CanvasDelegationPayload
  } else if (node.type === 'note' && payloadPatch) {
    if (typeof payloadPatch.markdown === 'string') next.markdown = payloadPatch.markdown
    if (typeof payloadPatch.filePath === 'string') next.filePath = payloadPatch.filePath
    if (typeof payloadPatch.watch === 'boolean') next.watch = payloadPatch.watch
  } else if (node.type === 'diagram' && payloadPatch) {
    if (typeof payloadPatch.code === 'string') next.code = payloadPatch.code
    if (payloadPatch.format === 'svg' || payloadPatch.format === 'mermaid') next.diagramFormat = payloadPatch.format
    if (typeof payloadPatch.caption === 'string') next.caption = payloadPatch.caption
  } else if (node.type === 'image' && payloadPatch) {
    if (typeof payloadPatch.src === 'string') next.src = payloadPatch.src
    if (typeof payloadPatch.filePath === 'string') next.filePath = payloadPatch.filePath
    if (typeof payloadPatch.compareSrc === 'string') next.compareSrc = payloadPatch.compareSrc
    if (typeof payloadPatch.compareFilePath === 'string') next.compareFilePath = payloadPatch.compareFilePath
    if (typeof payloadPatch.leftLabel === 'string') next.leftLabel = payloadPatch.leftLabel
    if (typeof payloadPatch.rightLabel === 'string') next.rightLabel = payloadPatch.rightLabel
    if (payloadPatch.mode === 'compare' || payloadPatch.mode === 'single') next.imageMode = payloadPatch.mode
  } else if ((node.type === 'audio' || node.type === 'video') && payloadPatch) {
    if (typeof payloadPatch.filePath === 'string') next.filePath = payloadPatch.filePath
    if (typeof payloadPatch.src === 'string') next.src = payloadPatch.src
    if (typeof payloadPatch.caption === 'string') next.caption = payloadPatch.caption
  }
  return next
}

export type BoardPatchInput = Omit<CanvasPatchOp, 'opId' | 'actor' | 'title' | 'subtitle' | 'pinned' | 'focus'>

export function applyBoardPatch(
  existing: CanvasBoardPayload,
  patch: BoardPatchInput,
): CanvasBoardPayload {
  let base: CanvasBoardPayload = existing

  // Handle legacy single-card payloadPatch / appendMarkers / clearMarkers forwarding cleanly
  if (patch.payloadPatch || patch.clearMarkers || (patch.appendMarkers && patch.appendMarkers.length > 0)) {
    const mergeMode = patch.mergeMode === 'deep' ? 'deep' : 'shallow'
    const isBoardTopLevelPatch =
      patch.payloadPatch != null && Object.keys(patch.payloadPatch).some((k) => BOARD_TOP_LEVEL_KEYS.has(k))
    if (isBoardTopLevelPatch && patch.payloadPatch) {
      const mergedRaw =
        mergeMode === 'deep'
          ? deepMergeRecord(base as unknown as Record<string, unknown>, patch.payloadPatch)
          : { ...(base as unknown as Record<string, unknown>), ...patch.payloadPatch }
      base = normalizeBoardPayload(mergedRaw as unknown as CanvasBoardPayload)
    } else if ((base.nodes?.length ?? 0) > 0) {
      const targetIdx = Math.max(
        0,
        base.nodes.findIndex((n) => n.id === 'primary' || n.type === 'device-stream'),
      )
      const nextNodes = base.nodes.map((n, i) =>
        i === targetIdx
          ? patchNodeWithLegacyShorthand(n, patch.payloadPatch, mergeMode, patch.clearMarkers, patch.appendMarkers)
          : n,
      )
      base = { ...base, nodes: nextNodes }
    }
  }

  let nodes = [...(base.nodes ?? [])]
  let edges = [...(base.edges ?? [])]
  let strokes = [...(base.strokes ?? [])]
  let pages = base.pages ? [...base.pages] : []

  if (Array.isArray(patch.removeNodeIds) && patch.removeNodeIds.length > 0) {
    const rm = new Set(patch.removeNodeIds)
    nodes = nodes.filter((n) => !rm.has(n.id))
    edges = edges.filter((e) => !rm.has(e.from) && !rm.has(e.to))
  }

  if (Array.isArray(patch.upsertNodes) && patch.upsertNodes.length > 0) {
    const byId = new Map(nodes.map((n) => [n.id, n]))
    for (const incoming of patch.upsertNodes) {
      if (!incoming || !incoming.id) continue
      const prev = byId.get(incoming.id)
      const merged: CanvasBoardNode = prev ? { ...prev, ...incoming } : { ...incoming }
      if (Array.isArray(merged.strokes)) {
        merged.strokes = merged.strokes
          .filter((s) => s && Array.isArray(s.points) && s.points.length > 0)
          .map(normalizeInkStroke)
      }
      if (incoming.place) {
        const placed = resolvePlace(merged, incoming.place, byId)
        if (placed) {
          merged.x = placed.x
          merged.y = placed.y
          if (placed.groupId) merged.groupId = placed.groupId
        }
        delete merged.place
      }
      byId.set(merged.id, merged)
    }
    nodes = [...byId.values()]
  }

  if (Array.isArray(patch.removeEdgeIds) && patch.removeEdgeIds.length > 0) {
    const rm = new Set(patch.removeEdgeIds)
    edges = edges.filter((e) => !rm.has(e.id))
  }

  if (Array.isArray(patch.upsertEdges) && patch.upsertEdges.length > 0) {
    const byId = new Map(edges.map((e) => [e.id, e]))
    for (const incoming of patch.upsertEdges) {
      if (!incoming || !incoming.id || !incoming.from || !incoming.to) continue
      const prev = byId.get(incoming.id)
      byId.set(incoming.id, prev ? { ...prev, ...incoming } : { ...incoming })
    }
    edges = [...byId.values()]
  }

  if (Array.isArray(patch.replaceStrokes)) {
    strokes = patch.replaceStrokes.filter((s) => s && Array.isArray(s.points) && s.points.length > 0).map(normalizeInkStroke)
  } else {
    if (patch.clearAuthorStrokes === 'all') {
      strokes = []
    } else if (patch.clearAuthorStrokes === 'ai') {
      strokes = strokes.filter((s) => s.author !== 'ai' && s.layer !== 'grading')
    } else if (patch.clearAuthorStrokes === 'user') {
      strokes = strokes.filter((s) => s.author === 'ai' || s.layer === 'grading')
    }
    if (Array.isArray(patch.removeStrokeIds) && patch.removeStrokeIds.length > 0) {
      const rm = new Set(patch.removeStrokeIds)
      strokes = strokes.filter((s) => !rm.has(s.id))
    }
    if (Array.isArray(patch.upsertStrokes) && patch.upsertStrokes.length > 0) {
      const byId = new Map(strokes.map((s) => [s.id, s]))
      for (const incoming of patch.upsertStrokes) {
        if (!incoming || !Array.isArray(incoming.points) || incoming.points.length === 0) continue
        const normalized = normalizeInkStroke(incoming)
        byId.set(normalized.id, normalized)
      }
      strokes = [...byId.values()]
    }
  }

  if (Array.isArray(patch.removePageIds) && patch.removePageIds.length > 0) {
    const rm = new Set(patch.removePageIds)
    pages = pages.filter((p) => !rm.has(p.id))
  }
  if (Array.isArray(patch.upsertPages) && patch.upsertPages.length > 0) {
    const byId = new Map(pages.map((p) => [p.id, p]))
    for (const incoming of patch.upsertPages) {
      if (!incoming || !incoming.id) continue
      const prev = byId.get(incoming.id)
      const idx = incoming.index ?? prev?.index ?? byId.size
      byId.set(incoming.id, normalizePageFrame(prev ? { ...prev, ...incoming } : incoming, idx))
    }
    pages = [...byId.values()].sort((a, b) => a.index - b.index)
  }

  const nextLayout = patch.autoLayout ?? base.layout ?? 'free'
  nodes = layoutBoardNodes(nodes, nextLayout, {
    columns: base.columns,
    gap: base.gap,
    forceRelayout: Boolean(patch.autoLayout),
    avoid: { pages, strokes },
  })

  const validIds = new Set(nodes.map((n) => n.id))
  edges = edges.filter((e) => validIds.has(e.from) && validIds.has(e.to))
  const nextExpanded =
    patch.expandedNodeId !== undefined
      ? patch.expandedNodeId && validIds.has(patch.expandedNodeId)
        ? patch.expandedNodeId
        : null
      : base.expandedNodeId && validIds.has(base.expandedNodeId)
        ? base.expandedNodeId
        : null

  const out: CanvasBoardPayload = {
    ...base,
    layout: nextLayout,
    nodes,
    ...(existing.localReview || patch.upsertNodes?.some(n => n.type === 'review-view') ? { localReview: true } : {}),
    edges,
    strokes,
    expandedNodeId: nextExpanded,
    ...(patch.background ? { background: { ...base.background, ...patch.background } } : {}),
    ...(patch.hideGradingLayer !== undefined ? { hideGradingLayer: patch.hideGradingLayer } : {}),
    ...(patch.filePath !== undefined ? { filePath: patch.filePath } : {}),
    ...(patch.focusNodeId ? { focusNodeId: patch.focusNodeId, focusNonce: Date.now() } : {}),
  }
  if (pages.length > 0) {
    out.pages = pages
  } else {
    delete out.pages
  }
  return out
}

export function normalizeIncomingSurfaceToBoard(
  kind: CanvasSurfaceKind,
  title: string,
  payload: CanvasSurfacePayload,
  defaultScope: 'user' | 'ai',
  inferMediaKind = inferMediaKindFromExtension,
): CanvasBoardPayload {
  if (kind === 'board') {
    return normalizeBoardPayload(payload as CanvasBoardPayload)
  }

  if (kind === 'media') {
    const mp = payload as CanvasMediaPayload
    const items = Array.isArray(mp.items) ? mp.items : []
    if (mp.mode === 'board' || items.length > 1) {
      const nodes: CanvasBoardNode[] = items.map((item, idx) => {
        const mediaKind =
          item.mediaKind ?? (item.filePath ? inferMediaKind(item.filePath) ?? 'audio' : 'audio')
        const size = DEFAULT_NODE_SIZE[mediaKind]
        return {
          id: item.id || `${mediaKind}-${idx + 1}`,
          type: mediaKind,
          w: size.w,
          h: size.h,
          title: item.title || item.filePath?.split(/[\\/]/).pop() || `${mediaKind}-${idx + 1}`,
          caption: item.caption,
          filePath: item.filePath,
          src: item.src,
          poster: item.poster,
          startSec: item.startSec,
          endSec: item.endSec,
          loop: item.loop,
          muted: item.muted,
          markers: item.markers,
          trustScope: item.trustScope ?? defaultScope,
        }
      })
      return normalizeBoardPayload({ layout: 'grid', nodes, edges: [] })
    }
    const single = items[0]
    const filePath = single?.filePath ?? mp.filePath
    const src = single?.src ?? mp.src
    const mediaKind =
      single?.mediaKind ??
      mp.mediaKind ??
      (filePath ? inferMediaKind(filePath) ?? 'audio' : 'audio')
    const size =
      mediaKind === 'video'
        ? { w: 680, h: 440 }
        : mediaKind === 'image'
          ? { w: 560, h: 400 }
          : { w: 460, h: 184 }
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: single?.id || 'primary',
          type: mediaKind,
          x: 40,
          y: 40,
          w: size.w,
          h: size.h,
          title: single?.title || mp.title || title,
          caption: single?.caption ?? mp.caption,
          filePath,
          src,
          poster: single?.poster,
          startSec: single?.startSec,
          endSec: single?.endSec,
          loop: single?.loop,
          muted: single?.muted,
          markers: single?.markers ?? mp.markers,
          trustScope: single?.trustScope ?? mp.trustScope ?? defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'image') {
    const ip = payload as CanvasImagePayload
    const images = Array.isArray(ip.images) ? ip.images : []
    if (ip.mode === 'gallery' || (ip.mode !== 'compare' && images.length > 1)) {
      const size = DEFAULT_NODE_SIZE.image
      const nodes: CanvasBoardNode[] = images.map((item, idx) => ({
        id: item.id || `image-${idx + 1}`,
        type: 'image',
        w: size.w,
        h: size.h,
        title: item.label || item.filePath?.split(/[\\/]/).pop() || `Image ${idx + 1}`,
        caption: item.caption,
        filePath: item.filePath,
        src: item.src,
        trustScope: defaultScope,
      }))
      return normalizeBoardPayload({ layout: 'grid', nodes, edges: [] })
    }
    const isCompare = ip.mode === 'compare' || Boolean(ip.compareSrc || ip.compareFilePath)
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'image',
          x: 40,
          y: 40,
          w: isCompare ? 720 : 560,
          h: isCompare ? 480 : 400,
          title,
          alt: ip.alt,
          caption: ip.caption,
          filePath: ip.filePath ?? images[0]?.filePath,
          src: ip.src ?? images[0]?.src,
          imageMode: isCompare ? 'compare' : 'single',
          compareSrc: ip.compareSrc,
          compareFilePath: ip.compareFilePath,
          leftLabel: ip.leftLabel,
          rightLabel: ip.rightLabel,
          watch: ip.watch,
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'markdown') {
    const md = payload as CanvasMarkdownPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'note',
          x: 40,
          y: 40,
          w: 680,
          h: 480,
          title,
          markdown: md.markdown ?? '',
          filePath: md.filePath,
          watch: md.watch,
          noteStyle: 'card',
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'diagram') {
    const dp = payload as CanvasDiagramPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'diagram',
          x: 40,
          y: 40,
          w: 660,
          h: 440,
          title,
          diagramFormat: dp.format === 'svg' ? 'svg' : 'mermaid',
          code: dp.code ?? '',
          filePath: dp.filePath,
          watch: dp.watch,
          caption: dp.caption,
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'html') {
    const hp = payload as CanvasHtmlPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'html',
          x: 40,
          y: 40,
          w: 880,
          h: 600,
          title: hp.title || title,
          filePath: hp.filePath,
          watch: hp.watch,
          htmlPayload: { ...hp },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'ui-block') {
    const up = payload as CanvasUiBlockPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'ui-block',
          x: 40,
          y: 40,
          w: 580,
          h: 400,
          title,
          caption: up.caption,
          uiBlockPayload: { ...up },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'device-stream') {
    const dev = payload as CanvasDevicePayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'device-stream',
          x: 40,
          y: 40,
          w: 400,
          h: 680,
          title: dev.deviceName || title,
          devicePayload: { ...dev },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'delegation-tree') {
    const del = payload as CanvasDelegationPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'delegation-tree',
          x: 40,
          y: 40,
          w: 680,
          h: 460,
          title: del.title || title,
          delegationPayload: { ...del },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  return normalizeBoardPayload({ layout: 'free', nodes: [], edges: [] })
}

function portPoint(r: Rect, side: Exclude<CanvasBoardEdgeSide, 'auto'>): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: r.x + r.w / 2, y: r.y }
    case 'bottom':
      return { x: r.x + r.w / 2, y: r.y + r.h }
    case 'left':
      return { x: r.x, y: r.y + r.h / 2 }
    case 'right':
      return { x: r.x + r.w, y: r.y + r.h / 2 }
  }
}

function chooseAutoSides(
  a: Rect,
  b: Rect,
): { fromSide: Exclude<CanvasBoardEdgeSide, 'auto'>; toSide: Exclude<CanvasBoardEdgeSide, 'auto'> } {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2)
  const dy = b.y + b.h / 2 - (a.y + a.h / 2)
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' }
  }
  return dy >= 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' }
}

function controlOffset(side: Exclude<CanvasBoardEdgeSide, 'auto'>, dist: number): { dx: number; dy: number } {
  const k = Math.min(120, Math.max(36, dist * 0.42))
  switch (side) {
    case 'right':
      return { dx: k, dy: 0 }
    case 'left':
      return { dx: -k, dy: 0 }
    case 'bottom':
      return { dx: 0, dy: k }
    case 'top':
      return { dx: 0, dy: -k }
  }
}

export interface ComputedEdgeGeometry {
  path: string
  labelX: number
  labelY: number
  x1: number
  y1: number
  x2: number
  y2: number
}

export function computeEdgeGeometry(
  fromNode: CanvasBoardNode,
  toNode: CanvasBoardNode,
  fromSide: CanvasBoardEdgeSide = 'auto',
  toSide: CanvasBoardEdgeSide = 'auto',
): ComputedEdgeGeometry {
  const a = nodeRect(fromNode)
  const b = nodeRect(toNode)
  const auto = chooseAutoSides(a, b)
  const fs = fromSide === 'auto' ? auto.fromSide : fromSide
  const ts = toSide === 'auto' ? auto.toSide : toSide
  const p1 = portPoint(a, fs)
  const p2 = portPoint(b, ts)
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
  const c1Off = controlOffset(fs, dist)
  const c2Off = controlOffset(ts, dist)
  const cx1 = p1.x + c1Off.dx
  const cy1 = p1.y + c1Off.dy
  const cx2 = p2.x + c2Off.dx
  const cy2 = p2.y + c2Off.dy
  const labelX = 0.125 * p1.x + 0.375 * cx1 + 0.375 * cx2 + 0.125 * p2.x
  const labelY = 0.125 * p1.y + 0.375 * cy1 + 0.375 * cy2 + 0.125 * p2.y
  return {
    path: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
    labelX,
    labelY,
    x1: p1.x,
    y1: p1.y,
    x2: p2.x,
    y2: p2.y,
  }
}

export function computeBoardBounds(
  nodes: readonly CanvasBoardNode[],
  pages?: readonly CanvasBoardPageFrame[],
  strokes?: readonly CanvasInkStroke[],
): { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    const r = nodeRect(n)
    if (r.x < minX) minX = r.x
    if (r.y < minY) minY = r.y
    if (r.x + r.w > maxX) maxX = r.x + r.w
    if (r.y + r.h > maxY) maxY = r.y + r.h
  }
  if (pages) {
    for (const p of pages) {
      if (p.x < minX) minX = p.x
      if (p.y < minY) minY = p.y
      if (p.x + p.w > maxX) maxX = p.x + p.w
      if (p.y + p.h > maxY) maxY = p.y + p.h
    }
  }
  if (strokes) {
    for (const s of strokes) {
      const b = strokeBBox(s)
      if (b.minX < minX) minX = b.minX
      if (b.minY < minY) minY = b.minY
      if (b.maxX > maxX) maxX = b.maxX
      if (b.maxY > maxY) maxY = b.maxY
    }
  }
  if (!Number.isFinite(minX)) return null
  return {
    minX: Math.round(minX),
    minY: Math.round(minY),
    maxX: Math.round(maxX),
    maxY: Math.round(maxY),
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  }
}

/** Count intersections without building a full spatial report. Skip disjoint
 * x ranges and collect only the requested number of diagnostic examples. */
export function summarizeBoardOverlaps(nodes: readonly CanvasBoardNode[], limit = 0) {
  const items = nodes.filter(n => n.type !== 'group').map(n => ({ id: n.id, rect: nodeRect(n) }))
    .sort((a, b) => a.rect.x - b.rect.x)
  const overlaps: CanvasBoardOverlap[] = []
  let count = 0
  for (let i = 0; i < items.length; i++) {
    const a = items[i], right = a.rect.x + a.rect.w
    for (let j = i + 1; j < items.length && items[j].rect.x < right; j++) {
      const b = items[j]
      const area = rectOverlapArea(a.rect, b.rect)
      if (!area) continue
      count++
      if (overlaps.length < limit) overlaps.push({ a: a.id, b: b.id, overlapPx2: area })
    }
  }
  return { count, overlaps }
}

export function computeBoardSpatialReport(
  payload: CanvasBoardPayload,
  runtimeMeta: Readonly<Record<string, CanvasNodeRuntimeMeta>> = {},
  viewport: CanvasBoardViewportState | null = null,
  selectedNodeIds: readonly string[] = [],
  activePlayingNodeId: string | null = null,
): CanvasBoardSpatialReport {
  const nodes = payload.nodes ?? []
  const edges = payload.edges ?? []
  const strokes = Array.isArray(payload.strokes) ? payload.strokes : []
  const pages = Array.isArray(payload.pages) ? payload.pages : []
  const contentNodes = nodes.filter((n) => n.type !== 'group')
  const groups = nodes.filter((n) => n.type === 'group')
  const bounds = computeBoardBounds(nodes, pages, strokes)

  const overlaps: CanvasBoardOverlap[] = []
  for (let i = 0; i < contentNodes.length; i++) {
    const a = contentNodes[i]
    const ra = nodeRect(a)
    for (let j = i + 1; j < contentNodes.length; j++) {
      const b = contentNodes[j]
      const rb = nodeRect(b)
      const area = rectOverlapArea(ra, rb)
      if (area > 0) {
        overlaps.push({ a: a.id, b: b.id, overlapPx2: area })
      }
    }
  }

  const relations: string[] = []
  for (const n of contentNodes) {
    const r = nodeRect(n)
    const cx = r.x + r.w / 2
    const cy = r.y + r.h / 2
    const container =
      groups.find((g) => g.id === n.groupId) ??
      groups.find((g) => {
        const gr = nodeRect(g)
        return cx >= gr.x && cx <= gr.x + gr.w && cy >= gr.y && cy <= gr.y + gr.h
      })
    if (container) {
      relations.push(`${n.id} inside ${container.id}`)
    }
  }

  for (let i = 0; i < contentNodes.length && relations.length < 36; i++) {
    const a = contentNodes[i]
    const ra = nodeRect(a)
    let nearestRight: { id: string; gap: number } | null = null
    let nearestBelow: { id: string; gap: number } | null = null

    for (let j = 0; j < contentNodes.length; j++) {
      if (i === j) continue
      const b = contentNodes[j]
      const rb = nodeRect(b)
      const yOverlap = Math.min(ra.y + ra.h, rb.y + rb.h) - Math.max(ra.y, rb.y)
      if (yOverlap > 20 && rb.x >= ra.x + ra.w - 4) {
        const gap = Math.max(0, Math.round(rb.x - (ra.x + ra.w)))
        if (gap <= 240 && (!nearestRight || gap < nearestRight.gap)) {
          nearestRight = { id: b.id, gap }
        }
      }
      const xOverlap = Math.min(ra.x + ra.w, rb.x + rb.w) - Math.max(ra.x, rb.x)
      if (xOverlap > 20 && rb.y >= ra.y + ra.h - 4) {
        const gap = Math.max(0, Math.round(rb.y - (ra.y + ra.h)))
        if (gap <= 240 && (!nearestBelow || gap < nearestBelow.gap)) {
          nearestBelow = { id: b.id, gap }
        }
      }
    }
    if (nearestRight) relations.push(`${a.id} left-of ${nearestRight.id} (gap ${nearestRight.gap}px)`)
    if (nearestBelow) relations.push(`${a.id} above ${nearestBelow.id} (gap ${nearestBelow.gap}px)`)
  }

  const outOfViewportNodeIds: string[] = []
  if (viewport && viewport.stageWidth > 0 && viewport.stageHeight > 0 && viewport.zoom > 0) {
    const visLeft = -viewport.panX / viewport.zoom
    const visTop = -viewport.panY / viewport.zoom
    const visRight = (viewport.stageWidth - viewport.panX) / viewport.zoom
    const visBottom = (viewport.stageHeight - viewport.panY) / viewport.zoom
    for (const n of contentNodes) {
      const r = nodeRect(n)
      const outside = r.x + r.w < visLeft || r.x > visRight || r.y + r.h < visTop || r.y > visBottom
      if (outside) outOfViewportNodeIds.push(n.id)
    }
  }

  const brokenMediaNodeIds = contentNodes
    .filter((n) => {
      const st = runtimeMeta[n.id]?.status
      return st === 'missing' || st === 'error'
    })
    .map((n) => n.id)

  const userStrokeCount = strokes.filter((s) => s.author !== 'ai').length
  const aiStrokeCount = strokes.length - userStrokeCount
  const inkRegions = strokes.length > 0 ? summarizeInkRegions(strokes, nodes, nodeRect) : []

  return {
    layout: payload.layout ?? 'free',
    nodeCount: nodes.length,
    edgeCount: edges.length,
    strokeCount: strokes.length,
    userStrokeCount,
    aiStrokeCount,
    ...(payload.filePath ? { canvasFilePath: payload.filePath } : {}),
    bounds,
    viewport,
    overlaps,
    relations,
    outOfViewportNodeIds,
    brokenMediaNodeIds,
    selectedNodeIds: [...selectedNodeIds],
    activePlayingNodeId,
    ...(inkRegions.length > 0 ? { inkRegions } : {}),
    ...(pages.length > 0 ? { pages } : {}),
    ...(payload.hideGradingLayer ? { hideGradingLayer: true } : {}),
    nodes: nodes.map((n) => {
      const r = nodeRect(n)
      return {
        id: n.id,
        type: n.type,
        ...(n.title ? { title: n.title } : {}),
        ...(n.caption ? { caption: n.caption } : {}),
        ...(n.groupId ? { groupId: n.groupId } : {}),
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.w),
        h: Math.round(r.h),
        center: { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) },
        ...(n.filePath ? { filePath: n.filePath } : {}),
        ...(n.markers && n.markers.length > 0 ? { markers: n.markers } : {}),
        ...(runtimeMeta[n.id] ? { runtime: runtimeMeta[n.id] } : {}),
      }
    }),
    edges: edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      ...(e.label ? { label: e.label } : {}),
    })),
  }
}

/**
 * Synthesize a complete standalone SVG of a board (page frames, cards, optional resolved data-URL images,
 * edges, card-local normalized strokes, and world-space vector ink/grading strokes).
 * Used both for user SVG export and for Main-process headless PNG rasterization when no GUI window has the board open.
 */
export function buildBoardExportSvg(input: {
  title: string
  nodes: readonly CanvasBoardNode[]
  edges?: readonly CanvasBoardEdge[]
  strokes: readonly CanvasInkStroke[]
  pages?: readonly CanvasBoardPageFrame[]
  hideGradingLayer?: boolean
  imageDataUrlsByPath?: Record<string, string>
  nodeRectFn?: (node: CanvasBoardNode) => { x: number; y: number; w: number; h: number }
  foregroundColor?: string
  backgroundColor?: string
}): string {
  const rectFn = input.nodeRectFn ?? nodeRect
  const fg = input.foregroundColor || '#18181b'
  const bg = input.backgroundColor || '#ffffff'
  const pages = input.pages ?? []
  const visibleStrokes = input.hideGradingLayer
    ? input.strokes.filter((s) => s.author !== 'ai' && s.layer !== 'grading')
    : input.strokes

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const p of pages) {
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x + p.w)
    maxY = Math.max(maxY, p.y + p.h)
  }
  for (const n of input.nodes) {
    const r = rectFn(n)
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.w)
    maxY = Math.max(maxY, r.y + r.h)
  }
  for (const s of visibleStrokes) {
    const b = strokeBBox(s)
    minX = Math.min(minX, b.minX)
    minY = Math.min(minY, b.minY)
    maxX = Math.max(maxX, b.maxX)
    maxY = Math.max(maxY, b.maxY)
  }

  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 840
    maxY = 600
  }
  const pad = 40
  const vx = Math.floor(minX - pad)
  const vy = Math.floor(minY - pad)
  const vw = Math.max(200, Math.ceil(maxX - minX + pad * 2))
  const vh = Math.max(200, Math.ceil(maxY - minY + pad * 2))

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  const pageEls = pages.map((p) => {
    const imgUrl = p.backgroundFilePath ? input.imageDataUrlsByPath?.[p.backgroundFilePath] : undefined
    const title = esc(p.title || `Page ${p.index + 1}`)
    return [
      `<g>`,
      `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8" fill="#ffffff" stroke="rgba(120,120,128,0.35)" stroke-width="1.5"/>`,
      imgUrl ? `<image href="${esc(imgUrl)}" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" preserveAspectRatio="xMidYMid meet"/>` : '',
      `<text x="${p.x + 12}" y="${p.y - 8}" font-family="system-ui, sans-serif" font-size="12" fill="rgba(100,100,110,0.85)">${title}</text>`,
      `</g>`,
    ].join('')
  })

  const renderStrokeSvg = (s: CanvasInkStroke): string => {
    const color = esc(resolveInkColor(s.color, fg))
    const opacity = s.opacity ?? (s.tool === 'highlighter' ? 0.34 : 1)
    const dashAttr =
      s.brush === 'dashed'
        ? ` stroke-dasharray="${round1(Math.max(7, s.size * 2.8))} ${round1(Math.max(5.5, s.size * 2.1))}"`
        : ''
    if (s.tool === 'pen' || s.tool === 'highlighter') {
      if (s.brush === 'dashed' && s.points.length >= 2) {
        const poly = s.points.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${round1(pt[0])} ${round1(pt[1])}`).join(' ')
        return `<path d="${poly}" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${opacity}"${dashAttr}/>`
      }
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
        const [[x1, y1], [x2, y2]] = arrowWings(a, b, s.size).map(pair => pair.map(round1))
        arrowHead = `<path d="M ${x1} ${y1} L ${b[0]} ${b[1]} L ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${opacity}"/>`
      }
      return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${color}" stroke-width="${s.size}" stroke-linecap="round" stroke-opacity="${opacity}"${dashAttr}/>${arrowHead}`
    }
    if (s.tool === 'rect') {
      return `<rect x="${Math.min(a[0], b[0])}" y="${Math.min(a[1], b[1])}" width="${Math.abs(b[0] - a[0])}" height="${Math.abs(b[1] - a[1])}" rx="6" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-opacity="${opacity}"${dashAttr}/>`
    }
    const cx = (a[0] + b[0]) / 2
    const cy = (a[1] + b[1]) / 2
    const rx = Math.max(1, Math.abs(b[0] - a[0]) / 2)
    const ry = Math.max(1, Math.abs(b[1] - a[1]) / 2)
    return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="${color}" stroke-width="${s.size}" stroke-opacity="${opacity}"${dashAttr}/>`
  }

  const nodeEls = input.nodes.map((n) => {
    const r = rectFn(n)
    const title = esc(n.title || n.id)
    const imgSrc =
      (n.src && n.src.startsWith('data:') ? n.src : undefined) ??
      (n.filePath ? input.imageDataUrlsByPath?.[n.filePath] : undefined)
    const bodyLines = (n.markdown || n.caption || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 10)
    const textEls = bodyLines
      .map((line, idx) => `<text x="${r.x + 14}" y="${r.y + 46 + idx * 18}" font-family="system-ui, sans-serif" font-size="12.5" fill="${esc(fg)}" fill-opacity="0.82">${esc(line.slice(0, 96))}</text>`)
      .join('')
    const localStrokes = (n.strokes ?? [])
      .filter((s) => !input.hideGradingLayer || (s.author !== 'ai' && s.layer !== 'grading'))
      .map((s) => {
        const mapped: CanvasInkStroke = {
          ...s,
          points: s.points.map((pt) => [
            round1(r.x + (pt[0] / 1000) * r.w),
            round1(r.y + (pt[1] / 1000) * r.h),
            pt[2] ?? 0.5,
          ]),
        }
        return renderStrokeSvg(mapped)
      })
      .join('')
    return [
      `<g>`,
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="12" fill="#ffffff" fill-opacity="0.94" stroke="rgba(120,120,128,0.38)" stroke-width="1.2"/>`,
      `<text x="${r.x + 14}" y="${r.y + 23}" font-family="system-ui, sans-serif" font-weight="600" font-size="13" fill="${esc(fg)}">${title}</text>`,
      imgSrc ? `<image href="${esc(imgSrc)}" x="${r.x + 8}" y="${r.y + 32}" width="${Math.max(32, r.w - 16)}" height="${Math.max(32, r.h - 40)}" preserveAspectRatio="xMidYMid meet"/>` : textEls,
      localStrokes,
      `</g>`,
    ].join('')
  })

  const byId = new Map(input.nodes.map((n) => [n.id, n]))
  const edgeEls = (input.edges ?? [])
    .map((e) => {
      const from = byId.get(e.from)
      const to = byId.get(e.to)
      if (!from || !to) return ''
      const g = computeEdgeGeometry(from, to, e.fromSide, e.toSide)
      return `<path d="${g.path}" fill="none" stroke="rgba(100,100,115,0.65)" stroke-width="1.8"${e.style === 'dashed' ? ' stroke-dasharray="6 4"' : ''}/>`
    })
    .filter(Boolean)

  const strokeEls = visibleStrokes.map(renderStrokeSvg).filter(Boolean)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">`,
    `<title>${esc(input.title)}</title>`,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${esc(bg)}"/>`,
    ...pageEls,
    ...edgeEls,
    ...nodeEls,
    ...strokeEls,
    '</svg>',
  ].join('\n')
}
