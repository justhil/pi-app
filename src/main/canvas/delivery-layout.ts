import { isPlainRecord, layoutBoardNodes, nodeRect } from '@shared/canvas-board-engine'
import { reviewPose } from '@shared/canvas-review'
import type { CanvasBoardNode, CanvasBoardPayload, CanvasSurface } from '@shared/canvas-types'

/** A coordinate, sheet or spatial annotation is part of the requested output. */
export function automaticPlacement(raw: unknown): boolean {
  if (!isPlainRecord(raw)) return false
  if (raw.layout || raw.gap || raw.columns || (Array.isArray(raw.pages) && raw.pages.length) ||
      (Array.isArray(raw.strokes) && raw.strokes.length)) return false
  return !Array.isArray(raw.nodes) || !raw.nodes.some(n => isPlainRecord(n) && (
    n.type === 'group' || n.groupId || n.place || (Array.isArray(n.strokes) && n.strokes.length) ||
    n.x != null || n.y != null || n.w != null || n.h != null
  ))
}

function compatiblePose(prior: CanvasBoardNode, next: CanvasBoardNode) {
  if (!prior.review || !next.review || !prior.reviewPose) return
  const pose = reviewPose.safeParse(prior.reviewPose).data
  if (!pose) return
  // The old coordinate system and table filters are safe only for identical
  // documents. A model camera has a separate fit check against decoded bounds.
  if (prior.review.revision === next.review.revision) {
    const { frame: _frame, isolate: _part, ...navigation } = pose
    return navigation
  }
  if (pose.camera && prior.title === next.title) return { camera: pose.camera, explode: pose.explode }
}

/** Carry presentation geometry only. Selection, review grants, content, ink
 * and media paths must always come from the new delivery. */
export function carryDeliveryLayout(previous: CanvasSurface, next: CanvasSurface): CanvasSurface {
  const before = previous.payload as CanvasBoardPayload
  const after = next.payload as CanvasBoardPayload
  if (!before.nodes?.length || !after.nodes?.length) return next
  const byId = new Map(before.nodes.map(n => [n.id, n]))
  let moved = false
  const nodes = after.nodes.map(n => {
    const prior = byId.get(n.id)
    if (!prior || prior.type !== n.type || prior.groupId || prior.review?.view !== n.review?.view) {
      return { ...n, x: undefined, y: undefined }
    }
    const rect = nodeRect(prior)
    if (n.x !== rect.x || n.y !== rect.y || n.w !== rect.w || n.h !== rect.h) moved = true
    const pose = compatiblePose(prior, n)
    if (pose && JSON.stringify(n.reviewPose) !== JSON.stringify(pose)) moved = true
    return { ...n, ...rect, ...(pose && { reviewPose: pose }) }
  })
  if (!moved) return next
  const positioned = layoutBoardNodes(nodes, after.layout ?? 'free', { columns: after.columns, gap: after.gap })
  return { ...next, payload: { ...after, nodes: positioned } }
}
