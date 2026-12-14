import type { CanvasBoardNode } from '@shared/canvas-types'
import { reviewPose } from '@shared/canvas-review'

export function reviewFrameStyle(node: CanvasBoardNode, expanded: boolean) {
  if (node.type !== 'review-view' || !node.strokes?.length) return undefined
  const frame = reviewPose.safeParse(node.reviewPose).data?.frame
  if (!frame) return undefined
  const ratio = frame[0] / frame[1]
  const available = expanded ? '100cqh - 2rem' : '100cqh - 1.75rem'
  return {
    flex: 'none', margin: 'auto', width: 'min(100cqw, (' + available + ') * ' + ratio + ')',
    height: 'min(' + available + ', 100cqw / ' + ratio + ')',
  }
}
