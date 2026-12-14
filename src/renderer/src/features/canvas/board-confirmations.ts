import { applyBoardPatch } from '@shared/canvas-board-engine'
import type { CanvasBoardPayload, CanvasHubPatchBroadcastEvent, CanvasPatchOp, CanvasSurface } from '@shared/canvas-types'

interface Pending {
  patch: CanvasPatchOp
  timer: ReturnType<typeof setTimeout>
  seq?: number
}

// Keep the last confirmed state only while local input is ahead of it. Never
// infer a missing operation from gaps in the hub's *global* sequence counter.
const pending = new Map<string, { base: CanvasSurface; edits: Map<string, Pending> }>()

const waiters = new Map<string, Set<(ok: boolean) => void>>()

/** The confirmed base advances only on a Main broadcast, not when invoke resolves. */
export function waitForBoardEdits(id: string): Promise<boolean> {
  if (!pending.has(id)) return Promise.resolve(true)
  return new Promise(resolve => {
    const listeners = waiters.get(id) ?? new Set()
    listeners.add(resolve)
    waiters.set(id, listeners)
  })
}

function settleBoardEdits(id: string, ok: boolean) {
  const listeners = waiters.get(id)
  waiters.delete(id)
  for (const listener of listeners ?? []) listener(ok)
}

export function forgetBoard(id: string) {
  const queue = pending.get(id)
  if (!queue) return
  for (const edit of queue.edits.values()) clearTimeout(edit.timer)
  pending.delete(id)
  settleBoardEdits(id, false)
}

export function confirmedBoard(surface: CanvasSurface): CanvasSurface {
  return pending.get(surface.id)?.base ?? surface
}

export function trackEdit(surface: CanvasSurface, patch: CanvasPatchOp, recover: () => void) {
  if (!surface.hub || !patch.opId) return
  const { id } = surface
  const queue = pending.get(id) ?? { base: surface, edits: new Map<string, Pending>() }
  pending.set(id, queue)
  const key = patch.opId
  const retry = queue.edits.get(key)
  if (retry) clearTimeout(retry.timer)
  const expire = () => {
    if (queue.edits.get(key) !== item || pending.get(id) !== queue) return
    clearTimeout(item.timer)
    queue.edits.delete(key)
    if (!queue.edits.size) pending.delete(id)
    settleBoardEdits(id, false)
    recover()
  }
  const item: Pending = { patch, timer: setTimeout(expire, 2500) }
  queue.edits.set(key, item)
  return { expire, accepted: (seq: number) => { item.seq = seq } }
}

/** Full snapshots also go through this path (presence, recovery, pop-out). */
export function reconcileBoard(incoming: CanvasSurface, live?: CanvasSurface, event?: CanvasHubPatchBroadcastEvent): CanvasSurface {
  const { id, hub } = incoming
  const queue = pending.get(id)
  const base = queue?.base ?? live
  if (live?.hub && hub && live.hub.epoch === hub.epoch && live.hub.seq > hub.seq) return live
  if (!hub || !base?.hub || base.hub.epoch !== hub.epoch || base.hub.instance !== hub.instance) {
    forgetBoard(id)
    return incoming
  }
  let confirmed = incoming
  if (event?.appendBase === base.hub.seq) {
    const old = (base.payload as CanvasBoardPayload).strokes ?? []
    const payload = incoming.payload as CanvasBoardPayload
    const last = payload.strokes?.at(-1)
    if (last && payload.strokes?.length === old.length + 1) {
      const current = (live?.payload as CanvasBoardPayload)?.strokes
      // Only the appended entity crosses this comparison. A changed pressure,
      // colour or geometry must invalidate even a matching stroke ID.
      const same = current?.length === old.length + 1 && current.at(-1)?.id === last.id &&
        old.every((s, i) => current[i] === s) && JSON.stringify(current.at(-1)) === JSON.stringify(last)
      confirmed = { ...incoming, payload: { ...payload, strokes: same ? current : [...old, last] } }
    }
  }
  if (!queue) return confirmed
  queue.base = confirmed
  let result = confirmed
  for (const [opId, edit] of queue.edits) {
    if (opId === event?.patch.opId || (edit.seq !== undefined && edit.seq <= hub.seq)) {
      clearTimeout(edit.timer)
      queue.edits.delete(opId)
      continue
    }
    const { patch } = edit
    result = {
      ...result,
      hub: { ...hub, state: 'saving' },
      title: patch.title ?? result.title,
      subtitle: patch.subtitle ?? result.subtitle,
      pinned: patch.pinned ?? result.pinned,
      payload: applyBoardPatch(result.payload as CanvasBoardPayload, patch),
    }
  }
  if (!queue.edits.size) {
    pending.delete(id)
    settleBoardEdits(id, true)
  }
  return result
}
