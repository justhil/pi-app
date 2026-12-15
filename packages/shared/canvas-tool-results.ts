import type { CanvasBoardPayload, CanvasBoardViewportState, CanvasMediaPayload, CanvasNodeRuntimeMeta, CanvasSurface } from './canvas-types'
import { computeBoardBounds, computeBoardSpatialReport, isPlainRecord, summarizeBoardOverlaps } from './canvas-board-engine'

export const CANVAS_GUIDE = [
  'canvas_present({id,title,kind,payload}) retains a new formal version. canvas_update({id,...patch}) edits the latest ordinary version. No placement fields are needed for routine results.',
  'Single cards: image/media {filePath}, markdown {markdown}, diagram {diagramFormat:"mermaid"|"svg",code}, html {mode:"html"|"react",html?,code?,css?,files?,tailwind?,filePath?,watch?,viewport?}, ui-block {component,props,raw?}.',
  'Board payload: {layout?:"free"|"row"|"column"|"grid"|"storyboard",columns?,gap?,background?,nodes,edges?,strokes?,expandedNodeId?}. Background {pattern?:"dots"|"grid"|"ruled"|"isometric"|"blank",tone?:"default"|"paper"|"slate"|"blueprint"} (keep tone:"default" unless a dark/paper backdrop is requested).',
  'Nodes/upsertNodes: {id,type,title?,caption?,x?,y?,w?,h?,groupId?,place?:{relativeTo,side:"right"|"bottom"|"left"|"top"|"inside",gap?},tone?:"neutral"|"blue"|"emerald"|"amber"|"rose"|"violet"}. note: markdown. image/audio/video: filePath, markers?:[{id,timeSec,endSec?,label}]. Before/after image: imageMode:"compare",compareFilePath,leftLabel?,rightLabel?. diagram: diagramFormat,code. html/ui-block/device-stream/delegation-tree: htmlPayload/uiBlockPayload/devicePayload/delegationPayload. group: frame.',
  'Edges/upsertEdges: {id,from,to,fromSide?,toSide?,label?,style?:"solid"|"dashed",arrow?:"end"|"both"|"none",tone?}. Strokes/upsertStrokes: {id,tool:"pen"|"highlighter"|"line"|"arrow"|"rect"|"ellipse",color,size,opacity?,author:"ai",layer:"grading",points:[[x,y,pressure?]]}. Read by id for exact geometry and inkRegions. Keep marks off user ink. Use autoLayout only for requested reflows.',
  'Read-only .pi-review: workspace-relative reviewFile or reviewFiles, 12 views/192 MiB total. A reviewWindow is a local viewer only. No tool readback, inputs, history or screen access. Close hides a tab, never deletes a result.',
].join('\n')

function wantsLayout(args: Record<string, unknown>): boolean {
  const payload = isPlainRecord(args.payload) ? args.payload : {}
  const nodes = args.upsertNodes ?? payload.nodes
  return !!(payload.layout || args.autoLayout || args.upsertEdges ||
    Array.isArray(nodes) && nodes.some(n => isPlainRecord(n) && ('x' in n || 'y' in n || 'place' in n)))
}

export function canvasReceipt(board: CanvasSurface, args: Record<string, unknown>,
  options: { id: string; update?: boolean; focus?: boolean; backgrounded?: boolean; state?: 'saved' | 'pending' | 'closed' | 'placed' }) {
  const payload = board.kind === 'board' ? board.payload as CanvasBoardPayload : undefined
  const nodes = payload?.nodes ?? []
  const diagnostics = payload && wantsLayout(args) ? summarizeBoardOverlaps(nodes, 6) : undefined
  return JSON.stringify({
    ok: true, id: options.id, state: options.state,
    ...(options.update ? { updatedAt: board.updatedAt, strokeCount: payload?.strokes?.length ?? 0 }
      : { kind: board.kind, focusRequested: !!options.focus }),
    ...(options.backgrounded && { backgrounded: true }),
    nodeCount: nodes.length, edgeCount: payload?.edges?.length ?? 0,
    ...(diagnostics && payload && {
      bounds: computeBoardBounds(nodes, payload.pages, payload.strokes),
      overlaps: diagnostics.overlaps,
      ...(diagnostics.count > diagnostics.overlaps.length && { overlapCount: diagnostics.count }),
    }),
  })
}

function detail(board: CanvasSurface, active: boolean, id: string, peers?: (id: string) => number) {
  const state = board.interactionState
  const spatial = board.kind === 'board' ? computeBoardSpatialReport(
    board.payload as CanvasBoardPayload,
    state?.nodeRuntimeMeta as Record<string, CanvasNodeRuntimeMeta> | undefined,
    (state?.viewport as CanvasBoardViewportState | undefined) ?? null,
    Array.isArray(state?.selectedNodeIds) ? state.selectedNodeIds : [],
    typeof state?.activePlayingNodeId === 'string' ? state.activePlayingNodeId : null,
  ) : undefined
  const mp = board.kind === 'media' ? board.payload as CanvasMediaPayload : null
  const media = mp ? {
    mode: mp.mode ?? (mp.items && mp.items.length > 1 ? 'board' : 'single'),
    items: mp.items ?? (mp.filePath || mp.src
      ? [{ id: 'primary', mediaKind: mp.mediaKind, filePath: mp.filePath, title: mp.title, markers: mp.markers }] : []),
  } : undefined
  return {
    id, title: board.title, kind: board.kind, source: board.source, pinned: !!board.pinned,
    sessionFile: board.sessionFile ?? null, active, activePeerCount: peers?.(board.id), spatial, media,
    interactionState: state ?? null, updatedAt: board.updatedAt,
  }
}

// The cursor is only a stale-list check. It cannot select a board or grant
// access. The caller supplies an independently authorized list on every call.
function listingStamp(boards: readonly CanvasSurface[], scope: string | null, all: boolean): string {
  let hash = 2166136261
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619)
  }
  add(JSON.stringify([scope, all]))
  for (const b of boards) add(JSON.stringify([b.id, b.title, b.pinned, b.hub?.epoch, b.hub?.instance]))
  return (hash >>> 0).toString(36)
}

interface ReadOptions {
  activeId: string | null
  scope: string | null
  publicId?: (surface: CanvasSurface) => string
  peers?: (id: string) => number
}

export function canvasReadResult(args: Record<string, unknown>, boards: readonly CanvasSurface[], opts: ReadOptions) {
  const identified = typeof args.id === 'string' && !!args.id.trim()
  const all = args.allSessions === true
  const publicId = opts.publicId ?? ((board: CanvasSurface) => board.id)
  const active = boards.find(s => s.id === opts.activeId)
  const activeSurfaceId = active ? publicId(active) : null
  const error = (text: string) => ({ text, isError: true })
  if (args.view !== undefined && !['detail', 'summary'].includes(String(args.view))) return error('canvas_invalid_view')
  if (!identified && args.view === 'detail') return error('canvas_detail_requires_id')
  if (identified && args.cursor !== undefined) return error('canvas_cursor_for_list_only')
  if (identified && args.view !== 'summary') {
    return { text: JSON.stringify({
      activeSurfaceId, scopedSession: all ? 'all' : opts.scope,
      surfaces: boards.map(s => detail(s, s === active, publicId(s), opts.peers)),
    }) }
  }
  const first = args.cursor == null ? undefined : /^([a-z0-9]+)\.(\d{1,9})$/.exec(String(args.cursor))
  const offset = first ? Number(first[2]) : 0
  const limit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? Math.max(1, Math.min(32, args.limit)) : 12
  const stamp = first || boards.length > limit ? listingStamp(boards, opts.scope, all) : undefined
  if (args.cursor != null && (!first || first[1] !== stamp || offset >= boards.length)) {
    return error('canvas_stale_cursor: restart list without cursor')
  }
  const page = boards.slice(offset, offset + limit)
  return { text: JSON.stringify({
    activeSurfaceId,
    surfaces: page.map(s => ({
      id: publicId(s), title: s.title.slice(0, 96), kind: s.kind,
      ...(s.pinned && { pinned: true }), ...(s.hub?.state === 'error' && { state: 'error' }),
    })),
    ...(offset + page.length < boards.length && { nextCursor: stamp + '.' + (offset + page.length) }),
  }) }
}
