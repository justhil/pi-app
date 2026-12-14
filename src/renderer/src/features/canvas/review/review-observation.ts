import type { CanvasBoardPayload, CanvasSurface } from '@shared/canvas-types'
import type { ReviewPose, ReviewRef } from '@shared/canvas-review'

interface Observation {
  selected?: string
  poses: Map<string, ReviewPose>
}

// Keep only local, lightweight UI values. Workers, decoded documents, hover,
// pointer state and GPU objects must die with their last mounted view.
const recent = new Map<string, Observation>()

function key(boardId: string, ref: ReviewRef, history: boolean) {
  return JSON.stringify([boardId, ref.source, ref.revision, history])
}

export function reviewObservation(boardId: string, ref: ReviewRef, history: boolean) {
  const id = key(boardId, ref, history)
  const entry = recent.get(id) ?? {
    selected: history ? recent.get(key(boardId, ref, false))?.selected : undefined,
    poses: new Map<string, ReviewPose>(),
  }
  recent.delete(id)
  recent.set(id, entry)
  if (recent.size > 96) recent.delete(recent.keys().next().value!)
  return entry
}

// A manual refresh re-issues every grant on the board, including untouched
// siblings with identical filenames and object IDs. Only carry the selection
// across the known node mapping when its *own* content digest did not change.
export function continueReviewSelection(previous: CanvasSurface, next: CanvasSurface) {
  if (!next.library?.refresh || previous.id !== next.library.previousBoardId ||
      previous.kind !== 'board' || next.kind !== 'board') return
  const refs = new Map((previous.payload as CanvasBoardPayload).nodes.map(n => [n.id, n.review]))
  for (const node of (next.payload as CanvasBoardPayload).nodes) {
    const from = refs.get(node.id), to = node.review
    if (!from || !to || from.revision !== to.revision || from.view !== to.view) continue
    const selected = recent.get(key(previous.id, from, false))?.selected
    if (selected) reviewObservation(next.id, to, false).selected = selected
  }
}
