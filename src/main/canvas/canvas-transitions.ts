import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { CANVAS_EVENT_CHANNEL, type CanvasEvent } from '@shared/canvas-types'

interface Transition {
  boardIds: string[]
  recall?: boolean
  windows: Set<WebContents>
  waiting: Set<WebContents>
  resolve: (ok: boolean) => void
}

/**
 * Only mounted desktop clients can have pending input. Stop accepting new gestures
 * there, let the current gesture and its acknowledgements finish, then let Main
 * commit. A hung renderer must never turn a timeout into permission to discard.
 */
export class CanvasTransitions {
  private readonly clients = new Set<WebContents>()
  private readonly active = new Map<string, Transition>()

  ready(sender: WebContents) {
    if (this.clients.has(sender) || sender.isDestroyed()) return
    this.clients.add(sender)
    const remove = () => {
      this.clients.delete(sender)
      sender.off('destroyed', remove).off('render-process-gone', remove).off('did-start-navigation', onNavigate)
      for (const transition of this.active.values()) {
        transition.windows.delete(sender)
        if (transition.waiting.delete(sender)) transition.resolve(false)
      }
    }
    const onNavigate = (ev: Electron.WebContentsDidStartNavigationEventParams) => {
      if (ev.isMainFrame && !ev.isSameDocument) remove()
    }
    sender.once('destroyed', remove).once('render-process-gone', remove).on('did-start-navigation', onNavigate)
    // A popout can mount between the final acknowledgement and the disk commit.
    for (const [requestId, transition] of this.active) {
      transition.windows.add(sender)
      this.send(sender, { type: 'canvas-prepare-transition', requestId, boardIds: transition.boardIds, recall: transition.recall })
    }
  }

  private send(target: WebContents, event: CanvasEvent) {
    try {
      if (!target.isDestroyed()) {
        target.send(CANVAS_EVENT_CHANNEL, event)
        return true
      }
    } catch {
      // The renderer may have exited after isDestroyed.
    }
    return false
  }

  // One ordered channel for state, transitions and their release. Dynamic
  // imports per event could release the old editor before its replacement.
  broadcast = (event: CanvasEvent) => {
    for (const sender of this.clients) this.send(sender, event)
  }

  prepare = async (boardIds: string[], recall?: boolean): Promise<boolean> => {
    // Even a history-only window with no active board must return its location.
    if ((!boardIds.length && !recall) || !this.clients.size) return true
    const requested = new Set(boardIds)
    for (const current of this.active.values()) {
      if (current.boardIds.some(id => requested.has(id))) return false
    }
    const requestId = randomUUID()
    const windows = new Set(this.clients)
    const ok = await new Promise<boolean>(done => {
      const timer = setTimeout(() => resolve(false), 6500)
      const resolve = (result: boolean) => {
        clearTimeout(timer)
        done(result)
      }
      this.active.set(requestId, { boardIds: [...boardIds], recall, windows, waiting: new Set(windows), resolve })
      for (const sender of windows) {
        if (!this.send(sender, { type: 'canvas-prepare-transition', requestId, boardIds, recall })) resolve(false)
      }
    })
    if (!ok) this.release(requestId)
    return ok
  }

  acknowledge(sender: WebContents, requestId: string, ok: boolean) {
    const transition = this.active.get(requestId)
    if (!transition?.waiting.delete(sender)) return false
    if (!ok || !transition.waiting.size) transition.resolve(ok)
    return true
  }

  private release(requestId: string) {
    const transition = this.active.get(requestId)
    if (!transition) return
    this.active.delete(requestId)
    for (const sender of transition.windows) this.send(sender, { type: 'canvas-transition-finished', requestId })
  }

  finish = (boardIds: string[], recall?: boolean) => {
    const ids = new Set(boardIds)
    for (const [requestId, transition] of this.active) {
      if (recall ? transition.recall : transition.boardIds.some(id => ids.has(id))) this.release(requestId)
    }
  }
}

export const canvasTransitions = new CanvasTransitions()
