import type { CanvasBoardPayload, CanvasQuoteLocation, CanvasSurface } from '@shared/canvas-types'
import type { CanvasLibraryItem, CanvasLibraryScope } from '@shared/canvas-library'
import { canvasLibraryClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { quoteOrigin, useCanvasQuoteTarget } from '../composer/workbench-reference'
import { isSurfaceVisibleInSession, selectCanvasSession, useCanvasStore } from './canvas-store'
import { closeCanvasHistory, showCanvasHistory } from './canvas-library-store'
import { canRevisitReview } from './review/review-session'

type Resolution = {
  route: 'live' | 'reopen' | 'history' | 'retained'
  scope: CanvasLibraryScope
  surface: CanvasSurface
  item?: CanvasLibraryItem
  changed: boolean
}

function hasLocation(board: CanvasBoardPayload, location: CanvasQuoteLocation) {
  const card = location.expandedNodeId ? board.nodes.find(n => n.id === location.expandedNodeId) : undefined
  if (location.expandedNodeId && !card) return false
  const nodes = new Set(board.nodes.map(n => n.id))
  const strokes = new Set((card ? card.strokes : board.strokes)?.map(s => s.id))
  return (location.nodeIds ?? []).every(id => nodes.has(id)) && (location.strokeIds ?? []).every(id => strokes.has(id))
}

/** Preview never reopens a tab. Resolve exactly the quoted physical version, never the current alias. */
export async function resolveCanvasQuote(location: CanvasQuoteLocation, retained = false): Promise<Resolution | null> {
  const ui = useUIStore.getState()
  const scope = { sessionFile: selectCanvasSession(ui), workspaceRoot: ui.currentWorkspace || null }
  const boardId = location.surfaceId
  const current = quoteOrigin()
  const active = useCanvasStore.getState().surfaces.find(s => s.id === boardId)
  const matches = (surface: CanvasSurface) => surface.id === boardId && surface.kind === 'board' &&
    isSurfaceVisibleInSession(surface, scope.sessionFile) && hasLocation(surface.payload as CanvasBoardPayload, location)
  if (active && !matches(active)) return null
  if (active && !retained) {
    const valid = !location.review || await canRevisitReview(location, { ...scope, boardId })
    if (!current()) return null
    if (valid && useCanvasStore.getState().surfaces.some(s => s.id === boardId &&
        s.hub?.epoch === active.hub?.epoch && s.hub?.instance === active.hub?.instance && matches(s))) {
      return { surface: active, scope, route: 'live', changed: !location.review && active.updatedAt !== location.updatedAt }
    }
  }
  const result = await canvasLibraryClient.open({ ...scope, mode: 'view', boardId })
  if (!result.ok || !current() || !matches(result.surface)) return null
  const { surface, item } = result
  if (location.review && !await canRevisitReview(location, { ...scope, boardId }, surface.payload as CanvasBoardPayload)) return null
  if (!current()) return null
  const historical = item.latest.boardId !== boardId
  return {
    surface, scope, item,
    route: historical ? 'history' : active || retained ? 'retained' : 'reopen',
    changed: !location.review && surface.updatedAt !== location.updatedAt,
  }
}

export async function navigateCanvasQuote(location: CanvasQuoteLocation, retained = false) {
  const current = quoteOrigin()
  const allowed = () => current() && !useCanvasStore.getState().popoutOpen
  if (!allowed()) return false
  const result = await resolveCanvasQuote(location, retained)
  if (!result || !allowed()) return false
  const { surface, scope, item, route } = result
  if ((route === 'history' || route === 'retained') && item) {
    showCanvasHistory(scope, item, surface)
  } else {
    if (route === 'reopen') {
      const fresh = await canvasLibraryClient.open({ ...scope, mode: 'reopen', boardId: surface.id })
      if (!fresh.ok || fresh.readonly || !allowed() || fresh.surface.id !== surface.id) return false
      if (!useCanvasStore.getState().surfaces.some(board => board.id === surface.id)) {
        await useCanvasStore.getState().refreshBoard(surface.id)
      }
    }
    const store = useCanvasStore.getState()
    if (!allowed() || !store.surfaces.some(board => board.id === surface.id)) return false
    closeCanvasHistory()
    store.selectSurface(surface.id)
  }
  useCanvasQuoteTarget.setState({ target: location })
  return true
}
