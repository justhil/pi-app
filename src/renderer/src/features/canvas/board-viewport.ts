import type { CanvasBoardNode, CanvasBoardPayload, CanvasBoardViewportState, CanvasSurface } from '@shared/canvas-types'
import { summarizeBoardOverlaps } from '@shared/canvas-board-engine'
import { nodeRect, rectOverlapArea } from './board-layout'
import { BoardHistoryStack } from './board-input-state'

interface StageSize { w: number; h: number }
interface Visit {
  viewport: CanvasBoardViewportState
  manual: boolean
  focusNonce?: number
}

const visits = new Map<string, Visit>()
const edits = new Map<string, { epoch: string; instance: number; history: BoardHistoryStack }>()

function visitKey(board: CanvasSurface) {
  return JSON.stringify([board.library?.itemId ?? board.sessionFile, board.id])
}

/** Keep a world point at the centre even if the sidebar or window is a different size. */
export function recenter(viewport: CanvasBoardViewportState, stage: StageSize) {
  return {
    x: viewport.panX + (stage.w - viewport.stageWidth) / 2,
    y: viewport.panY + (stage.h - viewport.stageHeight) / 2,
  }
}

export function rememberVisit(key: string, visit: Visit) {
  visits.delete(key)
  visits.set(key, visit)
  if (visits.size > 96) visits.delete(visits.keys().next().value!)
}

export function boardVisit(board: CanvasSurface): { key: string; visit?: Visit } {
  const key = visitKey(board)
  const interaction = board.interactionState
  const v = interaction?.viewport as CanvasBoardViewportState | undefined
  if (v && [v.panX, v.panY, v.stageWidth, v.stageHeight, v.zoom].every(Number.isFinite) &&
    v.stageWidth > 0 && v.stageHeight > 0 && v.zoom >= .01 && v.zoom <= 4) {
    return { key, visit: { viewport: v, manual: interaction?.manualViewport !== false,
      focusNonce: typeof interaction?.viewedFocusNonce === 'number' ? interaction.viewedFocusNonce : undefined } }
  }
  return { key, visit: visits.get(key) }
}

/** Keep the current framing across deliveries only for a matching, still-visible
 * card. A new layout or a completely different model should get its own first fit. */
export function compatibleViewport(previous: CanvasSurface, next: CanvasSurface) {
  if (previous.kind !== 'board' || next.kind !== 'board' || !previous.library ||
    previous.library.itemId !== next.library?.itemId) return
  const visit = boardVisit(previous).visit
  if (!visit?.manual) return
  const { panX, panY, zoom, stageWidth, stageHeight } = visit.viewport
  const visible = { x: -panX / zoom, y: -panY / zoom, w: stageWidth / zoom, h: stageHeight / zoom }
  const original = new Map((previous.payload as CanvasBoardPayload).nodes.map(n => [n.id, n]))
  const stable = (next.payload as CanvasBoardPayload).nodes.some(node => {
    const before = original.get(node.id)
    if (!before || before.type !== node.type || node.type === 'group' || node.review?.view !== before.review?.view) return false
    const a = nodeRect(before), b = nodeRect(node)
    return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && rectOverlapArea(visible, b) > 0
  })
  if (stable) return { manualViewport: true, viewport: visit.viewport }
}

export function historyForBoard(board: CanvasSurface) {
  const { id, hub } = board
  if (!hub) return new BoardHistoryStack()
  const cached = edits.get(id)
  edits.delete(id)
  const history = cached && cached.epoch === hub.epoch && cached.instance === hub.instance
    ? cached.history : new BoardHistoryStack()
  edits.set(id, { epoch: hub.epoch, instance: hub.instance, history })
  // Undo snapshots can retain large diagrams. Limit this to recently used open
  // boards. A new physical instance never inherits another board's edit stack.
  if (edits.size > 8) edits.delete(edits.keys().next().value!)
  return history
}

export function forgetBoardHistory(id: string) { edits.delete(id) }

/** The HUD needs only this count. Full spatial reports also compute every
 * relationship, ink region and media state and belong to explicit reads. */
export function countOverlaps(nodes: readonly CanvasBoardNode[]) {
  return summarizeBoardOverlaps(nodes).count
}
