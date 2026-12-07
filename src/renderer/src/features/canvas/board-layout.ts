import type {
  CanvasBoardBackground,
  CanvasBoardEdge,
  CanvasBoardEdgeSide,
  CanvasBoardLayout,
  CanvasBoardNode,
  CanvasBoardNodeType,
  CanvasBoardOverlap,
  CanvasBoardPayload,
  CanvasBoardPlace,
  CanvasBoardSpatialReport,
  CanvasBoardViewportState,
  CanvasInkStroke,
  CanvasNodeRuntimeMeta,
} from '@shared/canvas-types'
import { normalizeInkStroke, summarizeInkRegions } from './ink-engine'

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
  'delegation-tree': { w: 620, h: 420 },
  group: { w: 760, h: 440 },
}

const DEFAULT_GAP = 32
const GROUP_PAD_X = 24
const GROUP_PAD_TOP = 46
const GROUP_PAD_BOTTOM = 24
const MIN_NODE_W = 180
const MIN_NODE_H = 84

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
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
      // Find existing children inside this group to stack cleanly without overlap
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

export function layoutBoardNodes(
  rawNodes: readonly CanvasBoardNode[],
  layout: CanvasBoardLayout,
  options?: { columns?: number; gap?: number; forceRelayout?: boolean },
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

  // First honor explicit `place` directives when not forcing a full global relayout.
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
    // Group content by groupId when storyboard or groups exist so scenes stay cleanly separated.
    const effectiveLayout: CanvasBoardLayout =
      layout === 'free' ? (needsLayout.length <= 3 ? 'row' : 'grid') : layout

    // Starting anchor: below existing placed nodes if partial layout, else (48, 48).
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
      let ux = originX
      const uy = originY
      if (assignedIds.size > 0) ux = cursorX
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
      // 'grid'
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
  }

  // Ensure empty groups without children still get valid coordinates
  let groupCursorX = 48
  for (const grp of groups) {
    if (num(grp.x) === undefined) {
      grp.x = groupCursorX
      groupCursorX += (grp.w ?? 400) + gap
    }
    if (num(grp.y) === undefined) grp.y = 48
  }

  const withGroups = fitGroupsAroundChildren(nodes, explicitGroupSizes)
  // Strip transient `place` once materialized so future moves/reads stay exact.
  return withGroups.map(({ place: _ignored, ...rest }) => rest)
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
    edges,
    strokes,
    expandedNodeId,
  }
}

export interface BoardPatchInput {
  upsertNodes?: CanvasBoardNode[]
  removeNodeIds?: string[]
  upsertEdges?: CanvasBoardEdge[]
  removeEdgeIds?: string[]
  upsertStrokes?: CanvasInkStroke[]
  removeStrokeIds?: string[]
  clearAuthorStrokes?: 'ai' | 'user' | 'all'
  replaceStrokes?: CanvasInkStroke[]
  background?: CanvasBoardBackground
  filePath?: string
  expandedNodeId?: string | null
  autoLayout?: Exclude<CanvasBoardLayout, 'free'>
  focusNodeId?: string
}

export function applyBoardPatch(
  existing: CanvasBoardPayload,
  patch: BoardPatchInput,
): CanvasBoardPayload {
  let nodes = [...(existing.nodes ?? [])]
  let edges = [...(existing.edges ?? [])]
  let strokes = [...(existing.strokes ?? [])]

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
      // Resolve relative placement immediately against current board state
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
      strokes = strokes.filter((s) => s.author !== 'ai')
    } else if (patch.clearAuthorStrokes === 'user') {
      strokes = strokes.filter((s) => s.author === 'ai')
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

  const nextLayout = patch.autoLayout ?? existing.layout ?? 'free'
  nodes = layoutBoardNodes(nodes, nextLayout, {
    columns: existing.columns,
    gap: existing.gap,
    forceRelayout: Boolean(patch.autoLayout),
  })

  const validIds = new Set(nodes.map((n) => n.id))
  edges = edges.filter((e) => validIds.has(e.from) && validIds.has(e.to))
  const nextExpanded =
    patch.expandedNodeId !== undefined
      ? patch.expandedNodeId && validIds.has(patch.expandedNodeId)
        ? patch.expandedNodeId
        : null
      : existing.expandedNodeId && validIds.has(existing.expandedNodeId)
        ? existing.expandedNodeId
        : null

  return {
    ...existing,
    layout: nextLayout,
    nodes,
    edges,
    strokes,
    expandedNodeId: nextExpanded,
    ...(patch.background ? { background: { ...existing.background, ...patch.background } } : {}),
    ...(patch.filePath !== undefined ? { filePath: patch.filePath } : {}),
    ...(patch.focusNodeId
      ? { focusNodeId: patch.focusNodeId, focusNonce: Date.now() }
      : {}),
  }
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
  // Cubic Bezier midpoint at t = 0.5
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
): { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null {
  if (nodes.length === 0) return null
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
  return {
    minX: Math.round(minX),
    minY: Math.round(minY),
    maxX: Math.round(maxX),
    maxY: Math.round(maxY),
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  }
}

/**
 * Produces a compact, deterministic spatial & runtime report so the AI understands
 * exact geometry, pairwise overlaps, relative directional/group relationships,
 * media duration/resolution/playback state, and user interactions.
 */
export function computeBoardSpatialReport(
  payload: CanvasBoardPayload,
  runtimeMeta: Readonly<Record<string, CanvasNodeRuntimeMeta>> = {},
  viewport: CanvasBoardViewportState | null = null,
  selectedNodeIds: readonly string[] = [],
  activePlayingNodeId: string | null = null,
): CanvasBoardSpatialReport {
  const nodes = payload.nodes ?? []
  const edges = payload.edges ?? []
  const contentNodes = nodes.filter((n) => n.type !== 'group')
  const groups = nodes.filter((n) => n.type === 'group')
  const bounds = computeBoardBounds(nodes)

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
  // 1. Group containment (explicit groupId or geometric center containment)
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

  // 2. Nearest directional neighbors (keeps prompt concise even on larger boards)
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

  // 3. Viewport visibility check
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

  const strokes = Array.isArray(payload.strokes) ? payload.strokes : []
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
