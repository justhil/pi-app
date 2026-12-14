import { waitForBoardEdits } from './board-confirmations'

type Flusher = () => void | Promise<void>
const flushers = new Map<string, Set<Flusher>>()
const transitions = new Map<string, { boards: Set<string>; abort: AbortController }>()
const inputs = new Map<string, Set<BoardInput>>()

export function registerBoardFlush(boardId: string, flush: Flusher) {
  const list = flushers.get(boardId) ?? new Set<Flusher>()
  list.add(flush)
  flushers.set(boardId, list)
  return () => {
    list.delete(flush)
    if (!list.size) flushers.delete(boardId)
  }
}

interface BoardInput {
  idle: (signal: AbortSignal, resume?: (id: string) => void) => Promise<boolean>
  protect: (value: boolean) => void
}

export function boardChanging(id: string) {
  for (const entry of transitions.values()) if (entry.boards.has(id)) return true
  return false
}

/**
 * Track the press in capture phase even when a model or text editor consumes it.
 * A pointer may be released outside its original card. Let the release handler
 * commit first. Editing a note waits for blur instead of accepting half an IME word.
 */
export function attachBoardInput(boardId: string, root: HTMLElement, interact: () => void) {
  const pointers = new Set<number>()
  const waiters = new Set<() => void>()
  const active = () => pointers.size > 0 || (root.contains(document.activeElement) &&
    document.activeElement?.matches('input,textarea,[contenteditable="true"]'))
  let resumeOnRelease: ((id: string) => void) | undefined
  const check = () => {
    for (const listener of waiters) listener()
    if (resumeOnRelease && (!root.isConnected || !active())) {
      const resume = resumeOnRelease
      resumeOnRelease = undefined
      resume(boardId)
    }
  }
  // React dispatches capture handlers from its host root. An ink handler can
  // stop propagation there before a native listener on the board ever fires.
  const inside = (event: Event) => event.composedPath().includes(root)
  const press = (event: PointerEvent) => {
    if (!inside(event)) return
    pointers.add(event.pointerId)
    interact()
  }
  const observe = (event: Event) => { if (inside(event)) interact() }
  const release = (event: PointerEvent) => {
    if (pointers.delete(event.pointerId) && (waiters.size || resumeOnRelease)) window.setTimeout(check, 0)
  }
  const blur = () => { if (waiters.size || resumeOnRelease) window.setTimeout(check, 0) }
  const leaveWindow = () => { pointers.clear(); blur() }
  window.addEventListener('blur', leaveWindow)
  window.addEventListener('pointerdown', press, true)
  window.addEventListener('keydown', observe, true)
  window.addEventListener('wheel', observe, { capture: true, passive: true })
  root.addEventListener('focusout', blur, true)
  window.addEventListener('pointerup', release, true)
  window.addEventListener('pointercancel', release, true)
  const entry: BoardInput = {
    idle: (signal, resume) => new Promise(resolve => {
      resumeOnRelease = undefined
      const finish = (ok: boolean) => {
        waiters.delete(ready)
        signal.removeEventListener('abort', cancel)
        resolve(ok)
      }
      const cancel = () => {
        // A long pan, card inspection or IME draft can outlive the main
        // process handshake without producing a persisted edit to wake it.
        resumeOnRelease = resume
        finish(false)
        if (resume) window.setTimeout(check, 0)
      }
      const ready = () => {
        if (signal.aborted) return cancel()
        if (root.isConnected && active()) return
        root.inert = true
        finish(true)
      }
      waiters.add(ready)
      signal.addEventListener('abort', cancel, { once: true })
      ready()
    }),
    protect: value => { root.inert = value },
  }
  const members = inputs.get(boardId) ?? new Set<BoardInput>()
  members.add(entry)
  inputs.set(boardId, members)
  if (boardChanging(boardId)) entry.protect(true)
  return () => {
    members.delete(entry)
    if (!members.size) inputs.delete(boardId)
    window.removeEventListener('blur', leaveWindow)
    window.removeEventListener('pointerdown', press, true)
    window.removeEventListener('keydown', observe, true)
    window.removeEventListener('wheel', observe, true)
    root.removeEventListener('focusout', blur, true)
    window.removeEventListener('pointerup', release, true)
    window.removeEventListener('pointercancel', release, true)
    pointers.clear()
    queueMicrotask(check)
    root.inert = false
  }
}

export async function prepareBoardTransition(
  requestId: string, boardIds: string[], resume?: (id: string) => void,
): Promise<boolean> {
  const boards = new Set(boardIds)
  const abort = new AbortController()
  transitions.set(requestId, { boards, abort })
  try {
    const ready = await Promise.all(boardIds.flatMap(id =>
      Array.from(inputs.get(id) ?? [], entry => entry.idle(abort.signal, resume))))
    if (!ready.every(Boolean) || abort.signal.aborted) return false
    await Promise.all(boardIds.flatMap(id => Array.from(flushers.get(id) ?? [], flush => flush())))
    if (abort.signal.aborted) return false
    const accepted = await Promise.all(boardIds.map(waitForBoardEdits))
    return accepted.every(Boolean) && !abort.signal.aborted
  } catch {
    return false
  }
}

export function finishBoardTransition(requestId: string) {
  const entry = transitions.get(requestId)
  if (!entry) return
  transitions.delete(requestId)
  entry.abort.abort()
  for (const id of entry.boards) {
    if (!boardChanging(id)) for (const input of inputs.get(id) ?? []) input.protect(false)
  }
}
