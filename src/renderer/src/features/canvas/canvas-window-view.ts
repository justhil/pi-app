import type { CanvasLibraryScope, CanvasWindowPane, CanvasWindowView } from '@shared/canvas-library'
import type { CanvasBoardPayload, CanvasPopoutSyncEvent, CanvasSurface } from '@shared/canvas-types'
import { canvasLibraryClient } from '@renderer/lib/ipc-client'
import { sameLibraryScope, useCanvasLibraryStore } from './canvas-library-store'
import { useCanvasStore } from './canvas-store'
import { reviewObservation } from './review/review-observation'

type Position = Pick<CanvasWindowPane, 'expandedNodeId' | 'frame'>
const remembered = new Map<string, Position>()
export function historyPosition(boardId: string) {
  const saved = remembered.get(boardId) ?? {}
  remembered.delete(boardId)
  remembered.set(boardId, saved)
  if (remembered.size > 64) remembered.delete(remembered.keys().next().value!)
  return saved
}

function describePane(board: CanvasSurface, history: boolean): CanvasWindowPane {
  const reviews: NonNullable<CanvasWindowPane['reviews']> = []
  if (board.kind === 'board') {
    for (const node of (board.payload as CanvasBoardPayload).nodes) {
      if (!node.review || reviews.length >= 64) continue
      const observation = reviewObservation(board.id, node.review, history)
      const pose = history ? observation.poses.get(node.id) : undefined
      if (pose || observation.selected) reviews.push({ nodeId: node.id, selected: observation.selected, pose })
    }
  }
  return { boardId: board.id, ...(history ? historyPosition(board.id) : {}), reviews }
}

function restorePane(board: CanvasSurface, pane: CanvasWindowPane, history: boolean) {
  if (pane.boardId !== board.id || board.kind !== 'board') return
  const nodes = (board.payload as CanvasBoardPayload).nodes
  if (history) remembered.set(board.id, {
    expandedNodeId: nodes.some(node => node.id === pane.expandedNodeId) ? pane.expandedNodeId : null,
    frame: pane.frame,
  })
  const state = new Map(pane.reviews?.map(v => [v.nodeId, v]))
  for (const node of nodes) {
    if (!node.review) continue
    const observation = reviewObservation(board.id, node.review, history)
    const restored = state.get(node.id)
    observation.selected = restored?.selected
    if (history && restored?.pose && !node.strokes?.length) observation.poses.set(node.id, restored.pose)
    else observation.poses.delete(node.id)
  }
}

export function describeWindowView(): CanvasWindowView {
  const store = useCanvasStore.getState()
  const current = store.surfaces.find(s => s.id === store.activeSurfaceId)
  const { history } = useCanvasLibraryStore.getState()
  return {
    held: !!current && current.id === store.heldSurfaceId,
    current: current && describePane(current, false),
    history: history ? {
      itemId: history.itemId, left: describePane(history.surface, true),
      right: history.compareWith && describePane(history.compareWith, true),
      returnTo: history.returnTo, showRight: history.showRight,
    } : null,
  }
}

/** Main sends fresh hub data only when handing over ownership. A streaming
 * update has no view and cannot reset an observation or reopen the last tab. */
export async function receiveWindowView(event: CanvasPopoutSyncEvent, scopeNow: () => CanvasLibraryScope) {
  const { view, sessionFile, workspaceRoot } = event
  const scope = { sessionFile: sessionFile ?? null, workspaceRoot: workspaceRoot ?? null }
  if (event.source === 'popout' && !sameLibraryScope(scope, scopeNow())) return true
  const store = useCanvasStore.getState()
  if (view) {
    const board = event.surfaces?.find(s => s.id === event.activeSurfaceId)
    if (board && view.current) restorePane(board, view.current, false)
    useCanvasLibraryStore.setState({ history: null, directory: null, transferring: !!view.history })
  }
  store.applyPopoutSync(event)
  if (!view?.history) return true
  const history = view.history
  const route = useCanvasLibraryStore.getState()
  const current = () => useCanvasLibraryStore.getState() === route && sameLibraryScope(scope, scopeNow())
  const load = async (pane: CanvasWindowPane) => {
    const board = await canvasLibraryClient.open({ ...scope, mode: 'view', itemId: history.itemId, boardId: pane.boardId })
    if (!board.ok || !board.readonly || board.item.itemId !== history.itemId || board.surface.id !== pane.boardId) {
      throw new Error('unavailable')
    }
    return board.surface
  }
  try {
    const [surface, compareWith] = await Promise.all([load(history.left), history.right && load(history.right)])
    if (!current()) return true
    restorePane(surface, history.left, true)
    if (compareWith && history.right) restorePane(compareWith, history.right, true)
    useCanvasLibraryStore.setState({ transferring: false, history: {
      scope, itemId: history.itemId, surface, compareWith, returnTo: history.returnTo, showRight: history.showRight,
    } })
    return true
  } catch {
    return !current()
  } finally {
    if (useCanvasLibraryStore.getState() === route) useCanvasLibraryStore.setState({ transferring: false })
  }
}
