import { randomUUID } from 'node:crypto'
import { sessionFilesEqual } from '@shared/session-file-key'
import type { ReviewLive } from '@shared/canvas-review'
import type { CanvasBoardPayload, CanvasSurface, CanvasWindowOffer } from '@shared/canvas-types'
import type { WorkerSlot } from '../worker-manager-types'

type Slot = Pick<WorkerSlot, 'sessionFile' | 'agentTurnActive' | 'stopping'> & {
  worker: Pick<WorkerSlot['worker'], 'kind' | 'pid'>
}
type Permission = { session: string; sender: number }
type Task = { slot: Slot; worker: Slot['worker']; since: number }
type Binding = { boardId: string; epoch: string; instance: number; source: string; nodeId: string; view: string; revision: string }
type Offer = Binding & { id: string; app: string; expires: number }

/** One visible desktop conversation. No stored grants, desktop inventory, or process IDs from tools. */
export class WindowTasks {
  private permission?: Permission
  private task?: Task
  private binding?: Binding
  private pending?: Offer
  private active?: { app: string; stop: () => void }

  allow(session: string | null, sender: number) {
    this.end()
    this.binding = undefined
    this.permission = session ? { session, sender } : undefined
  }

  permit(session: string | undefined, sender?: number) {
    const p = this.permission
    return p && p.sender === sender && sessionFilesEqual(session, p.session) ? p : undefined
  }

  begin(slot: Slot, permit?: Permission) {
    this.end(slot)
    if (!permit || permit !== this.permission || !sessionFilesEqual(permit.session, slot.sessionFile) ||
      slot.worker.kind !== 'utilityProcess' || !slot.worker.pid || slot.stopping || slot.agentTurnActive) return
    if (this.task) this.end()
    this.task = { slot, worker: slot.worker, since: Date.now() }
  }

  end(slot?: Slot) {
    if (slot && this.task?.slot !== slot) return
    this.task = undefined
    this.pending = undefined
    this.active?.stop()
    this.active = undefined
  }

  /** Capture before awaiting file registration: a slot can serve another turn by the time it resolves. */
  current(slot: Slot) {
    return this.task?.slot === slot && this.task.worker === slot.worker && slot.agentTurnActive && !slot.stopping &&
      sessionFilesEqual(this.permission?.session, slot.sessionFile) ? this.task : undefined
  }

  /** Only re-target a selector originally offered by this grant. Never mutate the board. */
  owns(task: Task, surface: CanvasSurface, view: string) {
    const b = this.binding
    return this.current(task.slot) === task && !!b && b.view === view && b.boardId === surface.id && b.epoch === surface.hub?.epoch &&
      b.instance === surface.hub.instance && sessionFilesEqual(surface.sessionFile, task.slot.sessionFile) &&
      (surface.payload as CanvasBoardPayload).nodes.some(n => n.type === 'review-view' && n.id === b.nodeId && n.review?.source === b.source &&
        n.review.view === b.view && n.review.revision === b.revision)
  }

  offer(task: Task, surface: CanvasSurface, view: 'Window' | 'Blender', app: string, fresh: boolean): CanvasWindowOffer | undefined {
    if (this.current(task.slot) !== task || !surface.hub || !sessionFilesEqual(surface.sessionFile, task.slot.sessionFile)) return
    if (!fresh && !this.owns(task, surface, view)) return
    const nodes = (surface.payload as CanvasBoardPayload).nodes
    const node = fresh ? nodes[0] : nodes.find(n => n.id === this.binding?.nodeId)
    if (node?.type !== 'review-view' || node.review?.view !== view) return
    const boardId = surface.id
    const { source, revision } = node.review
    if (!fresh && (this.active?.app === app || this.pending?.app === app && this.pending.expires > Date.now())) return
    this.active?.stop()
    this.binding = { boardId, source, nodeId: node.id, revision, view, instance: surface.hub.instance, epoch: surface.hub.epoch }
    const id = randomUUID()
    this.pending = { ...this.binding, id, app, expires: Date.now() + 6000 }
    return { type: 'canvas-window-offer', boardId, nodeId: node.id, source, id }
  }

  claim(req: Extract<ReviewLive, { boardId: string }>, surface: CanvasSurface, stop: () => void) {
    const p = this.pending
    const task = this.task
    if (req.action !== 'claim' || !task || !p || p.id !== req.id || !this.owns(task, surface, req.view) || p.boardId !== req.boardId ||
        p.source !== req.source || p.nodeId !== req.nodeId || p.revision !== req.revision || p.view !== req.view ||
        !sessionFilesEqual(req.sessionFile, task.slot.sessionFile) || !task.worker.pid || p.expires <= Date.now()) return
    this.pending = undefined
    const active = { app: p.app, stop }
    this.active = active
    return {
      request: { app: p.app, since: task.since, worker: task.worker.pid },
      valid: () => this.active === active && this.current(task.slot) === task,
      release: (takeOver: boolean) => {
        if (this.active !== active) return
        this.active = undefined
        if (takeOver) this.end(task.slot)
      },
    }
  }
}

export const windowTasks = new WindowTasks()
