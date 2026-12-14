import { createStore } from 'zustand/vanilla'
import type { CanvasBoardNode, CanvasBoardPayload, CanvasQuoteLocation } from '@shared/canvas-types'
import { reviewPose, type ReviewPose, type ReviewRef, type ReviewResult } from '@shared/canvas-review'
import { canvasLibraryClient, ipcClient } from '@renderer/lib/ipc-client'
import { registerBoardFlush } from '../board-transitions'
import { useCanvasStore } from '../canvas-store'
import type { View } from './review-format'
import { revisionPose } from './review-geometry'
import { reviewObservation } from './review-observation'

export interface Scope {
  boardId: string
  sessionFile: string | null
  workspaceRoot: string | null
}

export async function readReview(scope: Scope, source: string, mode: 'stat' | 'read' | 'verify' | 'snapshot' | 'snapshot-verify'): Promise<ReviewResult> {
  try {
    return await ipcClient.invoke('canvas.review.read', { ...scope, source, mode })
  } catch {
    return { ok: false }
  }
}

export function currentBoard(id: string) {
  const surface = useCanvasStore.getState().surfaces.find(s => s.id === id)
  return surface?.kind === 'board' ? surface.payload as CanvasBoardPayload : null
}

export async function canRevisitReview(location: CanvasQuoteLocation, scope: Scope, snapshot?: CanvasBoardPayload) {
  const ref = location.review
  if (!ref || !location.expandedNodeId) return false
  if (scope.boardId !== location.surfaceId) return false
  const result = await readReview(scope, ref.source, snapshot ? 'snapshot-verify' : 'verify')
  if (!result.ok || result.revision !== ref.revision) return false
  const node = (snapshot ?? currentBoard(location.surfaceId))?.nodes.find(n => n.id === location.expandedNodeId)
  if (node?.type !== 'review-view' || node.review?.source !== ref.source ||
    node.review.revision !== ref.revision || node.review.view !== ref.view) return false
  const ids = new Set(node.strokes?.map(s => s.id))
  return (location.strokeIds ?? []).every(id => ids.has(id)) &&
    (!ids.size || JSON.stringify(reviewPose.safeParse(node.reviewPose).data) === JSON.stringify(reviewPose.parse(ref.pose)))
}

type ReviewState = {
  status: 'loading' | 'ready' | 'changed' | 'unavailable' | 'invalid' | 'tooLarge' | 'annotated'
  views: View[]
  selected?: string
  hover?: string
  focus?: { key: string }
}

/** One decoder and visibility-bound revision check per local document, never per card or pointer frame. */
export class ReviewSession {
  readonly store = createStore<ReviewState>(() => ({ status: 'loading', views: [] }))
  private stamp = ''
  private epoch = 0
  private worker?: Worker
  private timer?: ReturnType<typeof setInterval>
  private busy = false
  private users = 0
  private readonly pendingPoses: Map<string, ReviewPose>
  private readonly observation: ReturnType<typeof reviewObservation>
  private poseTimer?: ReturnType<typeof setTimeout>

  private unregister?: () => void

  constructor(readonly scope: Scope, readonly ref: ReviewRef, readonly history = false) {
    this.observation = reviewObservation(scope.boardId, ref, history)
    this.pendingPoses = history ? this.observation.poses : new Map()
    if (this.observation.selected) this.store.setState({ selected: this.observation.selected })
  }

  // Locate changes several views at once. Separate patches echo intermediate full-board
  // snapshots back into the renderer and briefly reset the next view under the pointer.
  queuePose(id: string, pose: ReviewPose) {
    this.pendingPoses.set(id, pose)
    if (this.history) return
    clearTimeout(this.poseTimer)
    this.poseTimer = setTimeout(this.flushPoses, 180)
  }

  pendingPose(id: string) { return this.pendingPoses.get(id) }
  discardPose(id: string) { this.pendingPoses.delete(id) }

  flushPoses = () => {
    if (this.history) return
    clearTimeout(this.poseTimer)
    this.poseTimer = undefined
    if (!this.pendingPoses.size) return
    const { boardId } = this.scope
    const upsertNodes: CanvasBoardNode[] = []
    for (const node of currentBoard(boardId)?.nodes ?? []) {
      const pose = this.pendingPoses.get(node.id)
      if (!pose || node.strokes?.length || node.review?.source !== this.ref.source ||
        node.review.revision !== this.ref.revision || JSON.stringify(node.reviewPose ?? {}) === JSON.stringify(pose)) continue
      upsertNodes.push({ ...node, reviewPose: pose })
    }
    this.pendingPoses.clear()
    if (upsertNodes.length) useCanvasStore.getState().updateSurface(boardId, { upsertNodes })
  }

  select = (selected?: string) => {
    this.observation.selected = selected
    this.store.setState({ selected, hover: undefined })
  }
  hover = (hover?: string) => {
    if (hover !== this.store.getState().hover) this.store.setState({ hover })
  }
  focus = () => {
    const key = this.store.getState().selected
    if (key) this.store.setState({ focus: { key } })
  }

  attach() {
    if (++this.users === 1) {
      void this.load(false)
      if (!this.history) {
        this.unregister = registerBoardFlush(this.scope.boardId, this.flushPoses)
        this.timer = setInterval(() => { if (!document.hidden) void this.check() }, 3000)
        window.addEventListener('focus', this.check)
      }
    }
    return () => {
      if (--this.users) return
      this.flushPoses()
      this.unregister?.()
      clearInterval(this.timer)
      window.removeEventListener('focus', this.check)
      this.epoch++
      this.worker?.terminate()
      this.worker = undefined
      this.busy = false
      this.store.setState({ views: [], status: 'loading', hover: undefined })
    }
  }

  private check = async () => {
    if (this.busy) return
    const epoch = this.epoch
    const meta = await readReview(this.scope, this.ref.source, 'stat')
    if (epoch !== this.epoch) return
    if (!meta.ok) this.store.setState({ status: 'unavailable' })
    else if (this.stamp !== meta.stamp || this.store.getState().status === 'unavailable') await this.verify()
  }

  verify = async () => {
    const epoch = this.epoch
    const result = await readReview(this.scope, this.ref.source, this.history ? 'snapshot-verify' : 'verify')
    if (epoch !== this.epoch) return false
    if (!result.ok || result.revision !== this.ref.revision) {
      this.store.setState({ status: result.ok ? 'changed' : 'unavailable' })
      if (result.ok) this.stamp = result.stamp
      return false
    }
    this.stamp = result.stamp
    if (!this.store.getState().views.length) return false
    this.store.setState({ status: 'ready' })
    return true
  }

  private async replace(views: View[], revision: string, annotations?: 'keep-previous') {
    if (this.history) return
    const epoch = this.epoch
    const board = currentBoard(this.scope.boardId)
    if (!board) return
    const nodes = board.nodes.filter(n => n.review?.source === this.ref.source)
    if (!annotations && (board.strokes?.length || nodes.some(n => n.strokes?.length))) {
      this.store.setState({ status: 'annotated' })
      return
    }
    if (nodes.some(n => n.review?.revision !== this.ref.revision || !views.some(v => v.id === n.review?.view))) {
      this.store.setState({ status: 'invalid' })
      return
    }
    const previous = this.store.getState().views
    const poses: Record<string, ReviewPose> = Object.create(null)
    for (const n of nodes) {
      const view = n.review!.view
      const pose = revisionPose(previous.find(v => v.id === view), views.find(v => v.id === view)!,
        this.pendingPose(n.id) ?? reviewPose.safeParse(n.reviewPose).data)
      poses[n.id] = pose
    }
    // Main verifies the new bytes again and publishes a different board. A failed
    // write leaves this decoder, its current viewport and its original grant intact.
    this.flushPoses()
    try {
      const result = await canvasLibraryClient.refreshReview({
        ...this.scope, source: this.ref.source, revision, poses, annotations,
      })
      if (this.epoch === epoch && (!result.ok || result.surface.id === this.scope.boardId)) {
        this.store.setState({ status: result.ok ? 'ready' : 'unavailable' })
      }
    } catch {
      if (this.epoch === epoch) this.store.setState({ status: 'unavailable' })
    }
  }

  load = async (acceptRevision: boolean, annotations?: 'keep-previous') => {
    const epoch = ++this.epoch
    this.worker?.terminate()
    this.busy = true
    this.store.setState({ status: 'loading' })
    let result = await readReview(this.scope, this.ref.source, this.history ? 'snapshot' : 'read')
    if (epoch !== this.epoch) return
    let fallback: 'unavailable' | 'changed' | undefined
    if (!this.history && !acceptRevision && (!result.ok || result.revision !== this.ref.revision)) {
      fallback = result.ok ? 'changed' : 'unavailable'
      this.stamp = result.ok ? result.stamp : ''
      result = await readReview(this.scope, this.ref.source, 'snapshot')
      if (epoch !== this.epoch) return
    }
    if (!result.ok || !result.bytes) {
      this.busy = false
      this.store.setState({ status: 'unavailable' })
      return
    }
    if (!fallback) this.stamp = result.stamp
    const revision = result.revision
    const changed = revision !== this.ref.revision
    // An identical digest already has validated views. Keep their identity (and live GPU contexts).
    if (!changed && this.store.getState().views.length) {
      this.busy = false
      this.store.setState({ status: fallback ?? 'ready' })
      return
    }
    if (changed && (this.history || !acceptRevision)) {
      this.busy = false
      this.store.setState({ status: 'changed' })
      return
    }
    const finish = (payload: View[] | { error: 'tooLarge' } | null) => {
      if (this.epoch !== epoch) return
      this.worker?.terminate()
      this.worker = undefined
      this.busy = false
      if (!payload || !Array.isArray(payload)) {
        this.store.setState({ status: payload && 'error' in payload ? payload.error : 'invalid' })
      } else if (changed) void this.replace(payload, revision, annotations)
      else this.store.setState({ views: payload, status: fallback ?? 'ready' })
    }
    try {
      const worker = new Worker(new URL('./review-worker.ts', import.meta.url), { type: 'module' })
      this.worker = worker
      worker.onmessage = (e: MessageEvent<View[] | { error: 'tooLarge' } | null>) => finish(e.data)
      worker.onerror = () => finish(null)
      worker.postMessage(result.bytes, [result.bytes.buffer])
    } catch {
      finish(null)
    }
  }
}

export interface ViewProps {
  pose: ReviewPose
  fixed: boolean
  session: ReviewSession
  commit: (pose: ReviewPose) => void
}
