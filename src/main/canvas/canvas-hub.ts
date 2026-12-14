import { CANVAS_GUIDE, canvasReadResult, canvasReceipt } from '@shared/canvas-tool-results'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type {
  CanvasLibraryChange, CanvasLibraryChangeResult, CanvasLibraryCleanup, CanvasLibraryCleanupResult, CanvasLibraryError,
  CanvasLibraryList, CanvasLibraryListResult, CanvasLibraryOpen, CanvasLibraryOpenResult,
  CanvasLibraryRefreshReview, CanvasLibraryScope, CanvasLibraryTarget,
} from '@shared/canvas-library'
import {
  applyBoardPatch,
  buildBoardExportSvg,
  normalizeBoardPayload,
  normalizeIncomingSurfaceToBoard,
} from '@shared/canvas-board-engine'
import {
  canClearSurface,
  type CanvasClearScope,
  isLocalReviewSurface,
  isSurfaceVisibleInSession as isSurfaceVisibleForSession,
  type CanvasBoardPayload,
  type CanvasEphemeralStrokeFrame,
  type CanvasEvent,
  type CanvasWindowOffer,
  type CanvasInkStroke,
  type CanvasOverlayMarker,
  type CanvasPatchOp,
  type CanvasSequencedPatch,
  type CanvasSurface,
  type CanvasSurfaceKind,
  type CanvasSurfacePayload,
} from '@shared/canvas-types'
import { sessionFilesEqual } from '@shared/session-file-key'
import { reviewInput, ReviewSources } from './review-source'
import {
  canShareCanvasAsset, CanvasAssetUndo, CanvasUploadRequired, collectReferencedBoardAssetPaths,
  consumeCanvasUploads, isCanvasAssetUri, isReservedCanvasPath, managedAssetFile, parseCanvasAssetUri,
  migrateSessionAssetVault, readCanvasBoardAsset,
} from './canvas-assets'
import {
  describeVersion, emptyLibrary, latest, listLibrary, newItem, publicItem, replaceItem, replaceVersion, retainedBoard,
  sameScope, validTargets, versionOf, type LibraryIndex, type StoredItem, type StoredVersion,
} from './canvas-library'
import { CanvasLibraryFiles } from './canvas-library-files'
import { canvasTransitions } from './canvas-transitions'
import { fileKey, measureLibrary } from './canvas-library-space'
import { verifyLinkedMedia } from './linked-media'
import { automaticPlacement, carryDeliveryLayout } from './delivery-layout'

export interface CanvasToolExecutionResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
  isError?: boolean
}

/** Mobile replaces whole entities, not partial records. Emit normalized values in
 * insertion order; the existing board envelope handles all unrepresentable edits. */
function replayDelta(patch: CanvasPatchOp, before: CanvasBoardPayload, after: CanvasBoardPayload): CanvasPatchOp | null {
  if (patch.payloadPatch || patch.autoLayout || patch.filePath !== undefined || patch.clearMarkers ||
      patch.appendMarkers?.length || patch.upsertNodes?.length || patch.upsertEdges?.length ||
      // The desktop refits the enclosing group after removal; the peer only filters IDs.
      (patch.removeNodeIds?.length && before.nodes.some(n => n.groupId && patch.removeNodeIds!.includes(n.id))) ||
      patch.subtitle === '' || (before.expandedNodeId && !after.expandedNodeId) ||
      (patch.expandedNodeId !== undefined && (!patch.expandedNodeId || patch.expandedNodeId !== after.expandedNodeId))) return null
  const delta = { ...patch }
  if (patch.upsertPages?.length) {
    const ids = new Set(patch.upsertPages.map(p => p.id))
    delta.upsertPages = after.pages?.filter(p => ids.has(p.id)) ?? []
  }
  if (patch.replaceStrokes) delta.replaceStrokes = after.strokes ?? []
  else if (patch.upsertStrokes?.length) {
    const ids = new Set(patch.upsertStrokes.map(s => s.id))
    delta.upsertStrokes = after.strokes?.filter(s => ids.has(s.id)) ?? []
  }
  return delta
}

const VALID_KINDS = new Set<CanvasSurfaceKind>([
  'device-stream',
  'delegation-tree',
  'ui-block',
  'html',
  'diagram',
  'markdown',
  'image',
  'media',
  'board',
])

const RING_MAX = 2000
const SEEN_OP_MAX = 1024
const SAVE_DEBOUNCE_MS = 350
const CAPTURE_TIMEOUT_MS = 2400
const DEFAULT_INDEX_PATH = join(homedir(), '.pi', 'desktop', 'canvases', 'hub-index-v1.json')

interface SurfaceInput {
  id: string
  title: string
  subtitle?: string
  kind: CanvasSurfaceKind
  payload: CanvasSurfacePayload
  source?: 'ai' | 'user'
  pinned?: boolean
  sessionFile?: string | null
  workspaceRoot?: string | null
  badge?: string
  focus?: boolean
}
interface ToolContext {
  sessionFile?: string | null
  cwd?: string | null
  toolCallId?: string
  onPresented?: (surface: CanvasSurface) => void
}

type Presentation = { surface: CanvasSurface; seq: number }
type Handoff = {
  from: string
  next: CanvasSurface
  focus: boolean
  task?: Promise<boolean>
  // Apply a drag ending during the handoff only to an otherwise automatic layout.
  followPlacement: boolean
}

function scopeOf(ctx: ToolContext): CanvasLibraryScope {
  return { sessionFile: ctx.sessionFile ?? null, workspaceRoot: ctx.cwd ?? null }
}

function deliveryKey(ctx: ToolContext): string | undefined {
  return ctx.toolCallId ? createHash('sha256').update(ctx.toolCallId).digest('hex') : undefined
}

export interface CanvasOpenSnapshotOrReplay {
  boardId: string
  epoch: string
  seq: number
  kind: 'snapshot' | 'replay'
  resync?: 'epoch_changed' | 'gap' | 'evicted'
  surface?: CanvasSurface
  patches?: CanvasSequencedPatch[]
  activePeerCount: number
}

export type CanvasHubListener = (
  event:
    | { type: 'patch'; epoch: string; seq: number; boardId: string; patch: CanvasPatchOp; surface: CanvasSurface; activePeerCount: number; snapshot: boolean }
    | { type: 'list-changed'; epoch: string; seq: number; sessionFile?: string | null; workspaceRoot?: string | null; removedIds?: string[] }
    | { type: 'ephemeral'; frame: CanvasEphemeralStrokeFrame }
    | { type: 'capture-request'; requestId: string; boardId: string; sessionFile?: string | null },
) => void

export { isSurfaceVisibleForSession }

export interface CanvasHubOptions {
  indexPath?: string
  sessionsRoot?: string
  persistToDisk?: boolean
  broadcastToElectron?: (event: CanvasEvent) => void
  headlessRasterizer?: (svg: string) => Promise<{ data: string; mimeType: 'image/png' } | null>
}

export class CanvasHub {
  readonly reviews: ReviewSources
  readonly epoch = `cv_${randomBytes(6).toString('base64url')}`
  private seq = 0
  private readonly surfaces = new Map<string, CanvasSurface>()
  private readonly workspaceByBoard = new Map<string, string>()
  private activeSurfaceId: string | null = null
  private readonly ring: CanvasSequencedPatch[] = []
  // Global sequence numbers include other boards, presence and private changes. Only
  // an actual eviction or a non-projectable mutation of THIS board invalidates replay.
  private readonly replayFloor = new Map<string, number>()
  private readonly seenOpIds = new Set<string>()
  private readonly assetUndo = new CanvasAssetUndo()
  private readonly viewersByBoard = new Map<string, Set<string>>()
  private readonly listeners = new Set<CanvasHubListener>()
  private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly pendingWrites = new Set<Promise<void>>()
  private readonly transitions = new Set<Promise<unknown>>()
  private readonly files: CanvasLibraryFiles
  private library = emptyLibrary()
  private readonly byBoard = new Map<string, StoredItem>()
  private readonly drafts = new Map<string, StoredItem>()
  private readonly handoffs = new Map<string, Handoff>()
  private readonly preparing = new Set<string>()
  private readonly sealing = new Set<string>()
  private readonly reservedIds = new Set<string>()
  private deleting = new Set<string>()
  private readonly cleanupPreviews = new Map<string, string>()
  private readonly toolRequests = new Map<string, Promise<CanvasToolExecutionResult>>()
  private prepareTransition?: (boardIds: string[]) => Promise<boolean>
  private finishTransition?: (boardIds: string[]) => void
  private writes = Promise.resolve()
  private hydratedPromise: Promise<void> | null = null
  private unavailable = false
  private readonly pendingCaptures = new Map<
    string,
    { resolve: (img: { data: string; mimeType: string } | null) => void; timer: ReturnType<typeof setTimeout> }
  >()

  readonly sessionsRoot?: string
  private readonly persistToDisk: boolean
  private readonly broadcastToElectron: (event: CanvasEvent) => void
  private readonly headlessRasterizer: (svg: string) => Promise<{ data: string; mimeType: 'image/png' } | null>

  constructor(opts: CanvasHubOptions = {}) {
    this.reviews = new ReviewSources(opts.indexPath ? join(dirname(opts.indexPath), 'review-sources') : undefined)
    this.sessionsRoot = opts.sessionsRoot ?? (opts.indexPath ? join(dirname(opts.indexPath), 'canvas-sessions') : undefined)
    this.persistToDisk = opts.persistToDisk ?? true
    this.files = new CanvasLibraryFiles(opts.indexPath ?? DEFAULT_INDEX_PATH, this.sessionsRoot, this.persistToDisk,
      this.reviews, !opts.indexPath)
    this.broadcastToElectron = opts.broadcastToElectron ?? canvasTransitions.broadcast
    this.headlessRasterizer =
      opts.headlessRasterizer ??
      (async (svg) => {
        const { exportSvgToPng } = await import('./svg-png-exporter')
        const res = await exportSvgToPng({ svg, scale: 2, padding: 24, background: '#ffffff' }).catch(() => null)
        return res?.ok && res.data ? { data: res.data, mimeType: 'image/png' } : null
      })
  }

  subscribe(listener: CanvasHubListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(ev: Parameters<CanvasHubListener>[0]): void {
    for (const listener of this.listeners) {
      try {
        listener(ev)
      } catch (err) {
        console.warn('[canvas-hub] listener failed:', err)
      }
    }
  }

  async ensureHydrated(): Promise<void> {
    if (!this.persistToDisk) return
    this.hydratedPromise ??= this.hydrateFromIndex().catch(async () => {
      // Missing and unreadable are different. Never replace a damaged catalog
      // with an empty index or a stale renderer cache.
      this.unavailable = true
      await this.files.discardStaged().catch(() => {})
      console.warn('[canvas-hub] catalog unavailable, writes disabled')
    })
    await this.hydratedPromise
  }

  get catalogUnavailable(): boolean {
    return this.unavailable
  }

  private installIndex(state: LibraryIndex): void {
    this.library = state
    this.byBoard.clear()
    for (const item of state.items) for (const v of item.versions) this.byBoard.set(v.boardId, item)
  }

  private async hydrateFromIndex(): Promise<void> {
    const state = await this.files.load()
    this.installIndex(state)
    // A synchronous compatibility caller can have created a draft before disk
    // hydration. It has no authority to replace an indexed or retired identity.
    for (const id of this.drafts.keys()) {
      if (!this.byBoard.has(id) && !state.retiredIds.includes(id)) continue
      this.cancelSaveTimer(id)
      this.surfaces.delete(id)
      this.workspaceByBoard.delete(id)
      this.drafts.delete(id)
    }
    for (const item of state.items) {
      if (item.status !== 'open') continue
      const v = latest(item)
      if (this.surfaces.has(v.boardId)) continue
      const surface = await this.files.read(item, v, true).catch(() => null)
      if (!surface) {
        item.status = 'closed'
        v.unavailable = true
        continue
      }
      this.surfaces.set(surface.id, {
        ...surface, hub: { epoch: this.epoch, instance: 0, seq: 0, state: 'saved' },
      })
      if (item.workspaceRoot) this.workspaceByBoard.set(surface.id, item.workspaceRoot)
    }
    if (!this.activeSurfaceId || !this.surfaces.has(this.activeSurfaceId)) {
      this.activeSurfaceId = state.activeSurfaceId && this.surfaces.has(state.activeSurfaceId)
        ? state.activeSurfaceId : this.surfaces.keys().next().value ?? null
    }
  }

  async discoverWorkspaceBoards(_workspaceRoot: string | null | undefined, _sessionFile?: string | null): Promise<void> {
    await this.ensureHydrated()
  }

  /** Serialize catalog mutations and their files, never the renderer's input drain. */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.writes.then(async () => {
      await this.ensureHydrated()
      if (this.unavailable) throw new Error('unavailable')
      try {
        return await run()
      } finally {
        await this.files.discardStaged()
      }
    })
    this.writes = result.then(() => {}, () => {})
    return result
  }

  private async commit(state: LibraryIndex, changed = true, active = this.activeSurfaceId): Promise<void> {
    const next = { ...state, generation: this.library.generation + (changed ? 1 : 0), activeSurfaceId: active }
    await this.files.commit(next)
    this.installIndex(next)
    if (changed) this.cleanupPreviews.clear()
  }

  private notify(sessionFile?: string | null): void {
    this.broadcastToElectron({ type: 'canvas-library-changed', sessionFile, generation: this.library.generation })
  }

  setPrepareTransition(prepare: (boardIds: string[]) => Promise<boolean>, finish?: (boardIds: string[]) => void): void {
    this.prepareTransition = prepare
    this.finishTransition = finish
  }

  private async prepared<T>(ids: string[], run: () => Promise<T>): Promise<T | null> {
    const job = this.prepareAndRun(ids, run)
    this.transitions.add(job)
    try {
      return await job
    } finally {
      this.transitions.delete(job)
    }
  }

  private async prepareAndRun<T>(ids: string[], run: () => Promise<T>): Promise<T | null> {
    if (!ids.length) return this.serial(run)
    if (ids.some(id => this.preparing.has(id))) return null
    for (const id of ids) this.preparing.add(id)
    let ready = false
    try {
      const stamps = ids.map(id => this.surfaces.get(id)?.hub?.instance)
      ready = !this.prepareTransition || await this.prepareTransition(ids)
      if (!ready) return null
      return await this.serial(async () => {
        if (ids.some((id, i) => stamps[i] === undefined || this.surfaces.get(id)?.hub?.instance !== stamps[i])) return null
        for (const id of ids) this.sealing.add(id)
        return run()
      })
    } finally {
      for (const id of ids) {
        this.sealing.delete(id)
        this.preparing.delete(id)
      }
      if (ready) this.finishTransition?.(ids)
    }
  }

  private scheduleBoardPersist(boardId: string): void {
    if (!this.persistToDisk) return
    this.cancelSaveTimer(boardId)
    this.saveTimers.set(boardId, setTimeout(() => {
      this.saveTimers.delete(boardId)
      this.startWrite(boardId)
    }, SAVE_DEBOUNCE_MS))
  }

  private cancelSaveTimer(id: string): void {
    const timer = this.saveTimers.get(id)
    if (timer) clearTimeout(timer)
    this.saveTimers.delete(id)
  }

  private startWrite(boardId: string): void {
    const pending = this.serial(async () => this.persistBoardNow(boardId))
      .then(saved => {
        const record = this.byBoard.get(boardId)
        if (saved && record && this.handoffs.get(record.itemId)?.from === boardId) void this.startHandoff(record.itemId)
      })
      .catch(() => this.reportSaveFailure(boardId))
      .finally(() => this.pendingWrites.delete(pending))
    this.pendingWrites.add(pending)
  }

  private reportSaveFailure(boardId: string): void {
    const current = this.surfaces.get(boardId)
    if (!current?.hub) return
    const hub = { ...current.hub, state: 'error' as const }
    this.surfaces.set(boardId, { ...current, hub })
    this.broadcastToElectron({ type: 'canvas-hub-save', ...hub, boardId })
  }

  /** Must run in the writer queue. Publication requires the index write too. */
  private async persistBoardNow(boardId: string): Promise<boolean> {
    const surface = this.surfaces.get(boardId)
    const record = this.byBoard.get(boardId) ?? this.drafts.get(boardId)
    const version = record && versionOf(record, boardId)
    if (!surface?.hub || !record || !version) return false
    if (surface.hub.state === 'saved') return true
    const { hub } = surface
    try {
      const saved = await this.files.save(surface, record, version)
      const changed = this.drafts.has(boardId) || version.title !== surface.title || record.pinned !== !!surface.pinned ||
        record.localReview !== isLocalReviewSurface(surface)
      const next = replaceVersion({ ...record, pinned: !!surface.pinned, localReview: isLocalReviewSurface(surface) }, saved.version)
      await this.commit(replaceItem(this.library, next), changed)
      this.drafts.delete(boardId)
      const current = this.surfaces.get(boardId)
      if (current?.hub !== hub) return false
      const filePath = (saved.surface.payload as CanvasBoardPayload).filePath
      const stamped = { ...hub, state: 'saved' as const }
      const result = { ...current, hub: stamped, payload: saved.surface.payload }
      this.surfaces.set(boardId, result)
      if (changed) this.notify(result.sessionFile)
      if (filePath && filePath !== (surface.payload as CanvasBoardPayload).filePath && !isLocalReviewSurface(result)) {
        const seq = ++this.seq
        this.replayFloor.set(boardId, seq)
        this.emit({ type: 'patch', epoch: this.epoch, seq, boardId, patch: { filePath }, surface: result,
          snapshot: true, activePeerCount: this.activePeerCount(boardId) })
      }
      this.broadcastToElectron({ type: 'canvas-hub-save', ...stamped, boardId, filePath })
      return true
    } catch {
      await this.files.discardStaged()
      if (this.surfaces.get(boardId)?.hub === hub) this.reportSaveFailure(boardId)
      return false
    }
  }

  private async saveBeforeLeaving(boardId: string): Promise<boolean> {
    this.cancelSaveTimer(boardId)
    return this.persistBoardNow(boardId)
  }

  async flushAll(): Promise<void> {
    await this.hydratedPromise
    if (this.persistToDisk) {
      // Retry a transient failure once on an explicit flush. Never loop on ENOSPC.
      for (const [id, board] of this.surfaces) if (board.hub?.state === 'error') this.startWrite(id)
    }
    let before: Promise<void>
    do {
      for (const id of this.saveTimers.keys()) {
        this.cancelSaveTimer(id)
        this.startWrite(id)
      }
      await Promise.allSettled([...this.pendingWrites, ...this.transitions])
      before = this.writes
      await before
    } while (this.saveTimers.size || this.pendingWrites.size || this.transitions.size || before !== this.writes)
  }

  // ── Peer Presence & Adaptive Ephemeral Nib Stream ──

  watchBoard(peerId: string, boardId: string): number {
    let set = this.viewersByBoard.get(boardId)
    if (!set) {
      set = new Set()
      this.viewersByBoard.set(boardId, set)
    }
    const before = set.size
    set.add(peerId)
    if (set.size !== before) this.broadcastPresence()
    return set.size
  }

  unwatchBoard(peerId: string, boardId?: string): void {
    let changed = false
    if (boardId) {
      const set = this.viewersByBoard.get(boardId)
      if (set?.delete(peerId)) {
        changed = true
        if (set.size === 0) this.viewersByBoard.delete(boardId)
      }
    } else {
      for (const [bid, set] of this.viewersByBoard) {
        if (set.delete(peerId)) {
          changed = true
          if (set.size === 0) this.viewersByBoard.delete(bid)
        }
      }
    }
    if (changed) this.broadcastPresence()
  }

  private broadcastPresence(): void {
    // A local tab switch changes watchers, not the last board focused by a tool.
    this.broadcastToElectron({ type: 'canvas-hub-presence', activePeersByBoard: this.activePeersMap() })
  }

  activePeerCount(boardId: string): number {
    return this.viewersByBoard.get(boardId)?.size ?? 0
  }

  private activePeersMap(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const [bid, set] of this.viewersByBoard) {
      if (set.size > 0) out[bid] = set.size
    }
    return out
  }

  publishEphemeralStroke(frame: CanvasEphemeralStrokeFrame): void {
    if (!frame?.boardId || !frame?.strokeId) return
    if (!this.surfaces.has(frame.boardId) || this.activePeerCount(frame.boardId) < 2) return
    this.broadcastToElectron({ type: 'canvas-hub-ephemeral', frame })
    if (!this.isLocalReview(frame.boardId)) this.emit({ type: 'ephemeral', frame })
  }

  // ── Core State Queries & Mutations ──

  getSnapshot(): {
    epoch: string
    seq: number
    surfaces: CanvasSurface[]
    activeSurfaceId: string | null
    activePeersByBoard: Record<string, number>
  } {
    return {
      epoch: this.epoch,
      seq: this.seq,
      surfaces: [...this.surfaces.values()],
      activeSurfaceId: this.activeSurfaceId,
      activePeersByBoard: this.activePeersMap(),
    }
  }

  listForSession(sessionFile?: string | null, includeAllSessions = false): CanvasSurface[] {
    const all = [...this.surfaces.values()]
    return all.filter((s) => isSurfaceVisibleForSession(s, sessionFile, includeAllSessions))
  }

  getSurface(boardId: string): CanvasSurface | null {
    return this.surfaces.get(boardId) ?? null
  }

  isLocalReview(boardId: string): boolean {
    return isLocalReviewSurface(this.surfaces.get(boardId))
  }

  getBoardWorkspace(boardId: string): string | null {
    return this.workspaceByBoard.get(boardId) ?? this.byBoard.get(boardId)?.workspaceRoot ?? null
  }

  /** Only ReviewSources' static snapshot path may call this. Live capture and
   * all mobile / tool paths continue to consult getSurface exclusively. */
  async getReviewSurface(boardId: string): Promise<CanvasSurface | null> {
    await this.ensureHydrated()
    const active = this.getSurface(boardId)
    if (active) return isLocalReviewSurface(active) ? active : null
    const item = this.byBoard.get(boardId)
    const version = item && versionOf(item, boardId)
    if (!item?.localReview || item.status === 'trash' || !version || version.deletedAt !== undefined) return null
    const board = await this.files.read(item, version)
    return this.byBoard.get(boardId) === item ? board : null
  }

  isBoardAccessibleBySession(boardId: string, sessionFile?: string | null): boolean {
    const s = this.surfaces.get(boardId)
    if (!s) return false
    return isSurfaceVisibleForSession(s, sessionFile)
  }

  referencedAssetPathsForSession(sessionFile?: string | null): Set<string> {
    const out = new Set<string>()
    for (const s of this.surfaces.values()) {
      if (s.kind !== 'board' || isLocalReviewSurface(s)) continue
      if (!isSurfaceVisibleForSession(s, sessionFile)) continue
      for (const p of collectReferencedBoardAssetPaths(s.payload as CanvasBoardPayload)) {
        out.add(p)
      }
    }
    return out
  }

  referencedAssetPathsForWorkspace(workspaceRoot: string | null | undefined, sessionFile?: string | null): Set<string> {
    if (sessionFile !== undefined) {
      return this.referencedAssetPathsForSession(sessionFile)
    }
    const out = new Set<string>()
    const want = workspaceRoot ? resolve(workspaceRoot) : null
    for (const [id, s] of this.surfaces) {
      if (s.kind !== 'board') continue
      const ws = this.workspaceByBoard.get(id)
      if (want && ws && resolve(ws) !== want) continue
      for (const p of collectReferencedBoardAssetPaths(s.payload as CanvasBoardPayload)) {
        out.add(p)
      }
    }
    return out
  }

  async rebindSession(
    fromSessionFile: string | null | undefined,
    toSessionFile: string,
    workspaceRoot?: string | null,
  ): Promise<number> {
    await this.ensureHydrated()
    const target = toSessionFile.trim()
    if (!target || sessionFilesEqual(target, fromSessionFile)) return 0
    const matches = (item: StoredItem) => !(item.pinned && !item.localReview) &&
      sameScope(item, { sessionFile: fromSessionFile ?? null, workspaceRoot: item.workspaceRoot ? workspaceRoot ?? item.workspaceRoot : null })
    for (const item of this.library.items.filter(matches)) {
      if (this.handoffs.has(item.itemId) && !await this.startHandoff(item.itemId)) throw new Error('busy')
    }
    const affected = [...this.library.items, ...this.drafts.values()].filter(matches)
    if (!affected.length) return 0
    const active = affected.flatMap(r => r.versions.map(v => v.boardId)).filter(id => this.surfaces.has(id))
    const result = await this.prepared(active, async () => {
      for (const id of active) if (!await this.saveBeforeLeaving(id)) throw new Error('save_failed')
      const items = this.library.items.filter(matches)
      if (items.some(i => this.handoffs.has(i.itemId) ||
        (i.status === 'open' && !this.sealing.has(latest(i).boardId)))) throw new Error('busy')
      if (items.some(item => item.alias && this.toolItem(item.alias, {
        sessionFile: target, cwd: workspaceRoot ?? item.workspaceRoot,
      }))) throw new Error('canvas_id_in_use')
      const versions = items.flatMap(i => i.versions)
      const refs = new Set(versions.flatMap(v => v.assets))
      const rewrites = await migrateSessionAssetVault(fromSessionFile, target, this.sessionsRoot, refs)
      const rewrite = (uri?: string) => uri && (rewrites.get(uri.trim()) ?? uri)
      const changed: CanvasSurface[] = []
      let next = this.library
      for (const item of items) {
        let record: StoredItem = { ...item, sessionFile: target, workspaceRoot: workspaceRoot ?? item.workspaceRoot }
        for (const v of item.versions) {
          if (v.purging) throw new Error('busy')
          const surface = this.surfaces.get(v.boardId) ?? await this.files.read(item, v)
          if (!surface) throw new Error('unavailable')
          const original = surface.payload as CanvasBoardPayload
          const payload: CanvasBoardPayload = {
            ...original, filePath: undefined,
            nodes: original.nodes.map(n => ({
              ...n, filePath: rewrite(n.filePath), compareFilePath: rewrite(n.compareFilePath), poster: rewrite(n.poster),
            })),
            pages: original.pages?.map(p => ({ ...p, backgroundFilePath: rewrite(p.backgroundFilePath) })),
          }
          const saved = await this.files.save({ ...surface, payload, sessionFile: target }, record,
            { ...v, filePath: undefined, originPath: v.linkedPath ?? v.originPath }, true)
          record = replaceVersion(record, saved.version)
          if (this.surfaces.has(surface.id)) changed.push(saved.surface)
        }
        if (item.localReview) await this.files.moveGrants({
          ids: item.versions.map(v => v.boardId),
          from: { sessionFile: item.sessionFile, workspaceRoot: item.workspaceRoot },
          to: { sessionFile: target, workspaceRoot: record.workspaceRoot },
        })
        next = replaceItem(next, record)
      }
      const moved = new Set(versions.map(v => v.boardId))
      const original = this.library.items
      const measure = () => measureLibrary(original, this.surfaces.values(), this.sessionsRoot, this.reviews, moved, true)
      const before = await measure()
      this.deleting = before.deleting
      try {
        const checked = await measure()
        if (before.signature !== checked.signature) throw new Error('busy')
        await this.commit(next)
        consumeCanvasUploads(rewrites.values(), this.sessionsRoot)
        if ((await checked.cleanup()).failed.size) console.warn('[canvas-hub] some draft copies could not be retired')
      } finally {
        this.deleting = new Set()
      }
      const seq = ++this.seq
      for (const board of changed) {
        const record = this.byBoard.get(board.id)!
        const surface = { ...board,
          library: { itemId: record.itemId, version: latest(record).version, workspaceRoot: record.workspaceRoot },
          hub: { epoch: this.epoch, instance: seq, seq, state: 'saved' as const },
        }
        this.surfaces.set(board.id, surface)
        if (record.workspaceRoot) this.workspaceByBoard.set(board.id, record.workspaceRoot)
        if (!isLocalReviewSurface(surface)) this.replayFloor.set(board.id, seq)
      }
      this.notify()
      this.broadcastFullStateToElectron()
      if (changed.some(s => !isLocalReviewSurface(s))) this.emit({
        type: 'list-changed', epoch: this.epoch, seq, sessionFile: target, workspaceRoot: workspaceRoot ?? null,
      })
      return items.length
    })
    if (result === null) throw new Error('busy')
    return result
  }

  /** Legacy localStorage drops large stroke lists. Merge missing ink before
   * importing; never resurrect closed, retired or permanently cleared IDs. */
  async importLegacyBoards(input: {
    surfaces: CanvasSurface[]
    activeSurfaceId?: string | null
    workspaceRoot?: string | null
  }): Promise<void> {
    await this.ensureHydrated()
    if (this.unavailable || this.library.rendererImported) return
    await this.serial(async () => {
      if (this.library.rendererImported) return
      for (const incoming of input.surfaces) {
        if (!incoming?.id || incoming.hub || incoming.library || this.hasBoardId(incoming.id)) continue
        const surface = this.buildSurface({ ...incoming, kind: incoming.kind ?? 'board',
          source: incoming.source === 'user' ? 'user' : 'ai', title: incoming.title || 'Canvas Board' })
        surface.createdAt = incoming.createdAt || surface.createdAt
        surface.updatedAt = incoming.updatedAt || surface.updatedAt
        let payload = surface.payload as CanvasBoardPayload
        if (payload.filePath && !payload.strokes?.length) {
          const { openCanvasBoardDocument } = await import('./canvas-board-files')
          const disk = await openCanvasBoardDocument({ filePath: payload.filePath, workspaceRoot: input.workspaceRoot })
          if (!disk.document) continue
          const { strokes, background } = disk.document.payload
          payload = { ...payload, strokes, background: background ?? payload.background }
          surface.payload = payload
        }
        const item = newItem(surface, input.workspaceRoot ?? null, surface.source === 'ai' ? surface.id : undefined)
        if (payload.filePath) latest(item).originPath = payload.filePath
        if (item.localReview) await this.reviews.migrate({
          boardId: surface.id, sessionFile: item.sessionFile, workspaceRoot: item.workspaceRoot,
        }, payload)
        await this.createBoard(surface, item, input.activeSurfaceId === surface.id)
      }
      // Only the first explicit renderer cache counts, including []. A read-only
      // hydrate({}) must leave migration available for the desktop's first load.
      await this.commit({ ...this.library, rendererImported: true }, false)
    })
  }

  openBoard(boardId: string, cursor?: { epoch: string; seq: number } | null): CanvasOpenSnapshotOrReplay | null {
    const surface = this.surfaces.get(boardId)
    if (!surface) return null
    const peers = this.activePeerCount(boardId)

    if (!cursor) {
      return {
        boardId,
        epoch: this.epoch,
        seq: this.seq,
        kind: 'snapshot',
        surface,
        activePeerCount: peers,
      }
    }

    if (cursor.epoch !== this.epoch) {
      return {
        boardId,
        epoch: this.epoch,
        seq: this.seq,
        kind: 'snapshot',
        resync: 'epoch_changed',
        surface,
        activePeerCount: peers,
      }
    }

    if (cursor.seq > this.seq) {
      return {
        boardId,
        epoch: this.epoch,
        seq: this.seq,
        kind: 'snapshot',
        resync: 'gap',
        surface,
        activePeerCount: peers,
      }
    }

    if (cursor.seq === this.seq) {
      return {
        boardId,
        epoch: this.epoch,
        seq: this.seq,
        kind: 'replay',
        patches: [],
        activePeerCount: peers,
      }
    }

    if (isLocalReviewSurface(surface) || cursor.seq < (this.replayFloor.get(boardId) ?? 0)) {
      return {
        boardId,
        epoch: this.epoch,
        seq: this.seq,
        kind: 'snapshot',
        resync: 'evicted',
        surface,
        activePeerCount: peers,
      }
    }

    const patches = this.ring.filter((entry) => entry.boardId === boardId && entry.seq > cursor.seq)
    return {
      boardId,
      epoch: this.epoch,
      seq: this.seq,
      kind: 'replay',
      patches,
      activePeerCount: peers,
    }
  }

  hasBoardId(id: string): boolean {
    return this.surfaces.has(id) || this.reservedIds.has(id) || this.byBoard.has(id) || this.library.retiredIds.includes(id)
  }

  private buildSurface(input: SurfaceInput): CanvasSurface {
    const now = Date.now()
    const source = input.source ?? 'ai'
    return {
      id: input.id, title: input.title, subtitle: input.subtitle, source, kind: 'board',
      payload: normalizeIncomingSurfaceToBoard(input.kind, input.title, input.payload, source),
      sessionFile: input.sessionFile ?? null, badge: input.badge, pinned: input.pinned ?? false,
      createdAt: now, updatedAt: now,
    }
  }

  private ownsDeletingAsset(payload: CanvasBoardPayload): boolean {
    if (!this.deleting.size) return false
    for (const uri of collectReferencedBoardAssetPaths(payload)) {
      const path = managedAssetFile(uri, this.sessionsRoot)
      if (path && this.deleting.has(fileKey(path))) return true
    }
    return false
  }

  forgetRemoteEdits(clientId: string): void {
    this.assetUndo.disconnect(clientId)
  }

  private canPublishShared(
    payload: CanvasBoardPayload, sessionFile?: string | null,
    mobile?: { clientId: string; instance: number; boardId: string } | 'create',
  ): boolean {
    const refs = collectReferencedBoardAssetPaths(payload)
    if (refs.size === 0) return true
    const allowed = this.referencedAssetPathsForSession(sessionFile)
    const missing = new Set<string>()
    for (const ref of refs) {
      if (!isCanvasAssetUri(ref)) {
        if (isReservedCanvasPath(ref, this.sessionsRoot)) return false
      } else if (!canShareCanvasAsset(ref, sessionFile, allowed, this.sessionsRoot)) {
        if (!mobile) return false
        if (mobile === 'create' || !this.assetUndo.mayRestore(mobile.boardId, mobile.instance, ref, mobile.clientId)) {
          const prefix = parseCanvasAssetUri(ref)?.fileName.match(/^([a-f0-9]{16})-/)?.[1]
          if (!prefix) return false
          missing.add(prefix)
        }
      }
    }
    if (missing.size) throw new CanvasUploadRequired(missing)
    return true
  }

  /**
   * Immediate in-process creation for local editing and legacy imports.
   * The desktop/remote create endpoints and tools use the durable methods below.
   */
  presentSurface(input: SurfaceInput): Presentation {
    if (!input.id || this.hasBoardId(input.id)) throw new Error('canvas_id_in_use')
    const surface = this.buildSurface(input)
    if (this.ownsDeletingAsset(surface.payload as CanvasBoardPayload)) throw new Error('busy')
    const record = newItem(surface, input.workspaceRoot ?? null)
    this.drafts.set(surface.id, record)
    return this.publish(surface, record, input.focus !== false, { saved: false })
  }

  async createSurface(input: SurfaceInput, options?: { shared: boolean }): Promise<Presentation> {
    return this.serial(async () => {
      if (!input.id || this.hasBoardId(input.id)) throw new Error('canvas_id_in_use')
      const surface = this.buildSurface(input)
      if (options?.shared && (isLocalReviewSurface(surface) ||
        !this.canPublishShared(surface.payload as CanvasBoardPayload, input.sessionFile, 'create'))) throw new Error('forbidden')
      const record = newItem(surface, input.workspaceRoot ?? null)
      const origin = (surface.payload as CanvasBoardPayload).filePath
      if (origin && !options?.shared) latest(record).originPath = origin
      return this.createBoard(surface, record, input.focus !== false, options?.shared ? 'mobile' : undefined)
    })
  }

  async createReviewSurface(input: CanvasLibraryScope & {
    id: string; title: string; wide: boolean; files: string[] | { reviewWindow: 'app' | 'blender' }
  }): Promise<Presentation> {
    return this.serial(async () => {
      if (!input.id || this.hasBoardId(input.id)) throw new Error('canvas_id_in_use')
      const payload = await this.reviews.register(input.files, {
        boardId: input.id, sessionFile: input.sessionFile, workspaceRoot: input.workspaceRoot,
      }, { wide: input.wide })
      try {
        const surface = this.buildSurface({ ...input, source: 'user', kind: 'board', payload })
        return await this.createBoard(surface, newItem(surface, input.workspaceRoot), true)
      } catch (error) {
        if (!this.byBoard.has(input.id)) await this.reviews.discard(input.id)
        throw error
      }
    })
  }

  private async createBoard(surface: CanvasSurface, item: StoredItem, focus: boolean, actor?: 'mobile'): Promise<Presentation> {
    this.reservedIds.add(surface.id)
    try {
      const saved = await this.files.save(surface, item, latest(item), true)
      const record = replaceVersion(item, saved.version)
      await this.commit(replaceItem(this.library, record), true, focus || !this.activeSurfaceId ? surface.id : this.activeSurfaceId)
      const result = this.publish(saved.surface, record, focus, { actor })
      this.notify(item.sessionFile)
      return result
    } finally {
      this.reservedIds.delete(surface.id)
    }
  }

  private publish(
    input: CanvasSurface, item: StoredItem, focus: boolean,
    options: { saved?: boolean; previousBoardId?: string; refresh?: boolean; actor?: CanvasPatchOp['actor'] } = {},
  ): Presentation {
    const { saved = true, previousBoardId, refresh, actor } = options
    const seq = ++this.seq
    const source = input.source
    const boardPayload = input.payload as CanvasBoardPayload
    const nextSurface: CanvasSurface = {
      ...input,
      hub: { epoch: this.epoch, instance: seq, seq, state: saved ? 'saved' : 'saving' },
      library: { itemId: item.itemId, version: latest(item).version, workspaceRoot: item.workspaceRoot },
    }
    consumeCanvasUploads(collectReferencedBoardAssetPaths(boardPayload), this.sessionsRoot)
    if (item.workspaceRoot) this.workspaceByBoard.set(input.id, item.workspaceRoot)
    this.surfaces.set(input.id, nextSurface)
    if (focus || !this.activeSurfaceId || this.activeSurfaceId === previousBoardId) this.activeSurfaceId = input.id
    if (!saved) this.scheduleBoardPersist(input.id)

    const fullPatch: CanvasPatchOp = {
      actor: actor ?? (refresh || source === 'user' ? 'desktop' : 'ai'),
      title: nextSurface.title,
      subtitle: nextSurface.subtitle,
      pinned: nextSurface.pinned,
      upsertNodes: boardPayload.nodes,
      upsertEdges: boardPayload.edges,
      replaceStrokes: boardPayload.strokes ?? [],
      upsertPages: boardPayload.pages,
      background: boardPayload.background,
      hideGradingLayer: boardPayload.hideGradingLayer,
      filePath: boardPayload.filePath,
      expandedNodeId: boardPayload.expandedNodeId,
      focus,
    }
    const peerCount = this.activePeerCount(nextSurface.id)
    // previousBoardId and refresh describe this transition only. An ordinary
    // patch or hydration must never re-run focus/selection logic.
    const delivered = previousBoardId ? {
      ...nextSurface, library: { ...nextSurface.library!, previousBoardId, ...(refresh && { refresh: true }) },
    } : nextSurface
    this.broadcastToElectron({
      type: 'canvas-hub-patch', epoch: this.epoch, seq, boardId: input.id, patch: fullPatch,
      surface: delivered, activePeerCount: peerCount,
    })
    if (!isLocalReviewSurface(nextSurface)) {
      this.replayFloor.set(nextSurface.id, seq)
      this.emit({ type: 'patch', snapshot: true, epoch: this.epoch, seq, boardId: input.id,
        patch: fullPatch, surface: nextSurface, activePeerCount: peerCount })
      this.emit({ type: 'list-changed', epoch: this.epoch, seq, sessionFile: item.sessionFile, workspaceRoot: item.workspaceRoot })
    }
    return { surface: nextSurface, seq }
  }

  applyPatch(
    boardId: string,
    patch: CanvasPatchOp,
    workspaceRoot?: string | null,
    compactInk = false,
    shared: boolean | { clientId: string } = false,
  ): { surface: CanvasSurface; seq: number; duplicate?: boolean } | null {
    const existing = this.surfaces.get(boardId)
    if (!existing || this.sealing.has(boardId) || (shared && isLocalReviewSurface(existing))) return null
    if (workspaceRoot && !this.workspaceByBoard.has(boardId)) {
      this.workspaceByBoard.set(boardId, workspaceRoot)
    }

    const dedupeKey = patch.opId ? JSON.stringify([boardId, existing.hub?.instance, patch.opId]) : null
    if (dedupeKey) {
      if (this.seenOpIds.has(dedupeKey)) {
        return { surface: existing, seq: this.seq, duplicate: true }
      }
    }
    const basePayload = existing.payload as CanvasBoardPayload
    const nextPayload = applyBoardPatch(basePayload, patch)
    const contentChanged = patch.upsertNodes || patch.payloadPatch || patch.upsertPages
    if (contentChanged && this.ownsDeletingAsset(nextPayload)) return null
    const instance = existing.hub?.instance ?? 0
    const mobile = typeof shared === 'object' ? { boardId, instance, clientId: shared.clientId } : undefined
    if (shared && (nextPayload.filePath !== basePayload.filePath || nextPayload.localReview ||
      (contentChanged && !this.canPublishShared(nextPayload, existing.sessionFile, mobile)))) return null
    if (contentChanged || patch.removeNodeIds?.length || patch.removePageIds?.length) {
      const nextRefs = collectReferencedBoardAssetPaths(nextPayload)
      if (contentChanged) consumeCanvasUploads(nextRefs, this.sessionsRoot)
      this.assetUndo.changed(boardId, instance, collectReferencedBoardAssetPaths(basePayload), nextRefs, mobile?.clientId)
    }
    if (dedupeKey) {
      this.seenOpIds.add(dedupeKey)
      if (this.seenOpIds.size > SEEN_OP_MAX) {
        const oldest = this.seenOpIds.values().next().value
        if (oldest) this.seenOpIds.delete(oldest)
      }
    }

    const now = Date.now()
    const nextSurface: CanvasSurface = {
      ...existing,
      hub: { epoch: this.epoch, instance: existing.hub?.instance ?? 0, seq: this.seq + 1, state: 'saving' },
      title: patch.title ?? existing.title,
      subtitle: patch.subtitle ?? existing.subtitle,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      payload: nextPayload,
      updatedAt: now,
    }

    this.surfaces.set(boardId, nextSurface)
    if (patch.focus) this.activeSurfaceId = boardId

    const seq = ++this.seq
    this.scheduleBoardPersist(boardId)

    const peerCount = this.activePeerCount(boardId)
    const old = basePayload.strokes ?? []
    const appended = patch.upsertStrokes?.length === 1 && nextPayload.strokes?.length === old.length + 1 &&
      Object.keys(patch).every(k => k === 'upsertStrokes' || k === 'actor' || k === 'opId') &&
      old.every((stroke, i) => nextPayload.strokes?.[i] === stroke)
    const stroke = appended && nextPayload.strokes?.at(-1)
    if (compactInk && stroke && patch.opId && existing.hub && !isLocalReviewSurface(nextSurface)) {
      this.broadcastToElectron({
        type: 'canvas-hub-ink', ...nextSurface.hub!, boardId, baseSeq: existing.hub.seq,
        opId: patch.opId, stroke, updatedAt: now, activePeerCount: peerCount, filePath: nextPayload.filePath,
      })
    } else {
      this.broadcastToElectron({
        type: 'canvas-hub-patch',
        appendBase: appended ? existing.hub?.seq : undefined,
        epoch: this.epoch,
        seq,
        boardId,
        patch,
        surface: nextSurface,
        activePeerCount: peerCount,
      })
    }
    if (isLocalReviewSurface(nextSurface)) return { surface: nextSurface, seq }
    const delta = replayDelta(patch, basePayload, nextPayload)
    if (delta) this.appendRing({ seq, boardId, updatedAt: now, patch: delta })
    else this.replayFloor.set(boardId, seq)
    this.emit({
      type: 'patch',
      snapshot: !delta,
      epoch: this.epoch,
      seq,
      boardId,
      patch: delta ?? patch,
      surface: nextSurface,
      activePeerCount: peerCount,
    })
    if (patch.title !== undefined || patch.subtitle !== undefined || patch.pinned !== undefined) {
      this.emit({
        type: 'list-changed',
        epoch: this.epoch,
        seq,
        sessionFile: nextSurface.sessionFile ?? null,
        workspaceRoot: this.workspaceByBoard.get(boardId) ?? null,
      })
    }
    return { surface: nextSurface, seq }
  }

  recordInteraction(boardId: string, interactionPatch: Record<string, unknown>): void {
    const existing = this.surfaces.get(boardId)
    if (!existing) return
    this.surfaces.set(boardId, {
      ...existing,
      interactionState: {
        ...(existing.interactionState ?? {}),
        ...interactionPatch,
      },
    })
  }

  /** Close only after the last acknowledged edit and the new status are durable. */
  async removeSurface(boardId: string): Promise<boolean> {
    const closed = await this.closeBoards([boardId])
    return closed.includes(boardId)
  }

  async clearNonPinned(scopeSessionFile?: string | null, scope: CanvasClearScope = 'session'): Promise<string[]> {
    await this.ensureHydrated()
    const ids = [...this.surfaces.values()].filter(s => canClearSurface(s, scopeSessionFile, scope)).map(s => s.id)
    return this.closeBoards(ids, s => canClearSurface(s, scopeSessionFile, scope))
  }

  private async closeBoards(ids: string[], allowed: (surface: CanvasSurface) => boolean = () => true): Promise<string[]> {
    if (!ids.length || ids.some(id => !this.surfaces.has(id))) return []
    const result = await this.prepared(ids, async () => {
      const closed: string[] = []
      for (const id of ids) {
        const surface = this.surfaces.get(id)
        if (!surface || !allowed(surface) || !await this.saveBeforeLeaving(id)) continue
        const record = this.byBoard.get(id)
        if (record && latest(record).boardId === id && record.status === 'open') closed.push(id)
      }
      if (closed.length) {
        const set = new Set(closed)
        const items = this.library.items.map(item => set.has(latest(item).boardId)
          ? { ...item, status: 'closed' as const } : item)
        await this.commit({ ...this.library, items }, true, this.nextActive(set))
        this.detach(closed)
        this.notify()
      }
      return closed
    }).catch(() => null)
    return result ?? []
  }

  private nextActive(removing: ReadonlySet<string>): string | null {
    if (!this.activeSurfaceId || !removing.has(this.activeSurfaceId)) return this.activeSurfaceId
    const removed = this.surfaces.get(this.activeSurfaceId)
    const remaining = [...this.surfaces.values()].reverse().filter(s => !removing.has(s.id))
    return remaining.find(s => isSurfaceVisibleForSession(s, removed?.sessionFile))?.id ?? null
  }

  private detach(ids: string[]): void {
    if (!ids.length) return
    const shared = ids.filter(id => !this.isLocalReview(id))
    this.activeSurfaceId = this.nextActive(new Set(ids))
    for (const id of ids) {
      this.surfaces.delete(id)
      this.replayFloor.delete(id)
      this.viewersByBoard.delete(id)
      this.workspaceByBoard.delete(id)
      this.cancelSaveTimer(id)
    }
    const seq = ++this.seq
    this.broadcastToElectron({ type: 'canvas-hub-removed', epoch: this.epoch, seq, removedIds: ids,
      activeSurfaceId: this.activeSurfaceId })
    if (shared.length) this.emit({ type: 'list-changed', epoch: this.epoch, seq, removedIds: shared })
  }

  async libraryList(req: CanvasLibraryList): Promise<CanvasLibraryListResult> {
    await this.ensureHydrated()
    if (this.unavailable) return { ok: false, error: 'unavailable' }
    try {
      // Synchronous in-process edits may still be awaiting their very first save.
      if (this.drafts.size) await this.serial(async () => {
        for (const [id, item] of this.drafts) {
          if (sameScope(item, req) && !await this.saveBeforeLeaving(id)) throw new Error('save_failed')
        }
      })
      const { items, generation } = this.library
      const records = items.filter(r => sameScope(r, req))
      if (req.includeStorage === false) {
        return listLibrary(req, generation, records.map(record => this.handoffs.has(record.itemId)
          ? { ...record, hasUpdate: true } : record))
      }
      const eligible = new Set(records.flatMap(r => r.versions.map(v => v.boardId)))
      const active = [...this.surfaces.values()].filter(s => eligible.has(s.id))
      const { size, missing } = await measureLibrary(records, active, this.sessionsRoot, this.reviews)
      const summaries = records.map(r => ({
        ...r, hasUpdate: r.hasUpdate || this.handoffs.has(r.itemId), versions: r.versions.map(v => {
          const surface = this.surfaces.get(v.boardId)
          if (surface?.hub?.state === 'saving') return { ...v, ...describeVersion(surface, v.version) }
          return missing.has(v.boardId) ? { ...v, unavailable: true } : v
        }),
      }))
      return listLibrary(req, generation, summaries, size)
    } catch {
      return { ok: false, error: 'unavailable' }
    }
  }

  async libraryOpen(req: CanvasLibraryOpen): Promise<CanvasLibraryOpenResult> {
    await this.ensureHydrated()
    if (this.unavailable) return { ok: false, error: 'unavailable' }
    try {
      // Wait for pending input outside the serial writer. A timeout on a previous
      // attempt leaves the old board live, and a deliberate reopen can try again.
      if (req.mode === 'reopen') {
        const item = req.boardId ? this.byBoard.get(req.boardId) : this.library.items.find(r => r.itemId === req.itemId)
        if (item && sameScope(item, req) && (!req.itemId || item.itemId === req.itemId) &&
          (!req.boardId || latest(item).boardId === req.boardId) && this.handoffs.has(item.itemId) &&
          !await this.startHandoff(item.itemId)) return { ok: false, error: 'busy' }
      }
      return await this.serial(async (): Promise<CanvasLibraryOpenResult> => {
        let item = req.boardId ? this.byBoard.get(req.boardId) : this.library.items.find(r => r.itemId === req.itemId)
        if (!item || (req.itemId && item.itemId !== req.itemId) || !sameScope(item, req)) return { ok: false, error: 'not_found' }
        const v = versionOf(item, req.boardId)
        if (!v) return { ok: false, error: 'not_found' }
        if (item.status === 'trash' || v.deletedAt !== undefined || v.purging) return { ok: false, error: 'forbidden' }
        const readonly = req.mode === 'view'
        if (!readonly && v !== latest(item)) return { ok: false, error: 'forbidden' }
        if (!readonly && this.handoffs.has(item.itemId)) return { ok: false, error: 'busy' }
        const open = this.surfaces.get(v.boardId)
        let surface = open ?? await this.files.read(item, v, true)
        if (!surface) return { ok: false, error: 'unavailable' }
        if (open && readonly) surface = {
          ...open, payload: await verifyLinkedMedia(retainedBoard(open.payload as CanvasBoardPayload), item.workspaceRoot, v.links),
        }
        const { size } = await measureLibrary([item], [], this.sessionsRoot, this.reviews)
        if (!readonly && item.status === 'closed') {
          item = replaceVersion({ ...item, status: 'open', hasUpdate: undefined }, { ...v, unavailable: undefined })
          await this.commit(replaceItem(this.library, item), true, surface.id)
          surface = this.publish(surface, item, true, { actor: 'desktop' }).surface
          this.notify(item.sessionFile)
        }
        return { ok: true, generation: this.library.generation, item: publicItem(item, size), surface, readonly }
      })
    } catch {
      return { ok: false, error: 'save_failed' }
    }
  }

  private findTarget(scope: CanvasLibraryScope, t: CanvasLibraryTarget): StoredItem | undefined {
    const record = this.library.items.find(r => r.itemId === t.itemId)
    return record && sameScope(record, scope) && versionOf(record, t.boardId) ? record : undefined
  }

  async libraryChange(req: CanvasLibraryChange): Promise<CanvasLibraryChangeResult> {
    await this.ensureHydrated()
    if (this.unavailable) return { ok: false, error: 'unavailable' }
    if (!validTargets(req.targets)) return { ok: false, error: 'invalid' }
    if (req.generation !== this.library.generation) return { ok: false, error: 'stale' }
    const ids: string[] = []
    for (const t of req.targets) {
      const item = this.findTarget(req, t)
      if (item?.status === 'open' && !t.boardId && req.action !== 'restore') {
        if (this.handoffs.has(item.itemId) && !await this.startHandoff(item.itemId)) return { ok: false, error: 'busy' }
        ids.push(latest(item).boardId)
      }
    }
    try {
      const result = await this.prepared(ids, async (): Promise<CanvasLibraryChangeResult> => {
        if (req.generation !== this.library.generation) return { ok: false, error: 'stale' }
        const changed: CanvasLibraryTarget[] = []
        const failed: Array<CanvasLibraryTarget & { error: CanvasLibraryError }> = []
        const removed: string[] = []
        const saveFailed = new Set<string>()
        for (const id of ids) if (!await this.saveBeforeLeaving(id)) saveFailed.add(id)
        let state = this.library
        for (const t of req.targets) {
          const record = state.items.find(r => r.itemId === t.itemId && sameScope(r, req))
          const v = record && versionOf(record, t.boardId)
          if (!record || !v) { failed.push({ ...t, error: 'not_found' }); continue }
          if (saveFailed.has(v.boardId)) { failed.push({ ...t, error: 'save_failed' }); continue }
          if (this.handoffs.has(record.itemId)) { failed.push({ ...t, error: 'busy' }); continue }
          let updated: StoredItem | undefined
          if (t.boardId) {
            if (v !== latest(record) && record.status !== 'trash' && !v.purging) {
              if (req.action === 'trash' && v.deletedAt === undefined) {
                updated = replaceVersion(record, { ...v, deletedAt: Date.now() })
              } else if (req.action === 'restore' && v.deletedAt !== undefined) {
                updated = replaceVersion(record, { ...v, deletedAt: undefined })
              }
            }
          } else if (req.action === 'close' && record.status === 'open') {
            updated = { ...record, status: 'closed' }
          } else if (req.action === 'trash' && record.status !== 'trash' && !record.versions.some(v => v.purging)) {
            updated = { ...record, status: 'trash', deletedAt: Date.now() }
          } else if (req.action === 'restore' && record.status === 'trash' && !record.versions.some(v => v.purging)) {
            updated = { ...record, status: 'closed', deletedAt: undefined }
          }
          if (!updated) { failed.push({ ...t, error: 'invalid' }); continue }
          if (record.status === 'open' && updated.status !== 'open') removed.push(v.boardId)
          state = replaceItem(state, updated)
          changed.push(t)
        }
        if (changed.length) {
          await this.commit(state, true, this.nextActive(new Set(removed)))
          this.detach(removed)
          this.notify(req.sessionFile)
        }
        return { ok: true, generation: this.library.generation, changed, failed }
      })
      return result ?? { ok: false, error: 'busy' }
    } catch {
      return { ok: false, error: 'save_failed' }
    }
  }

  async libraryCleanup(req: CanvasLibraryCleanup): Promise<CanvasLibraryCleanupResult> {
    await this.ensureHydrated()
    if (this.unavailable) return { ok: false, error: 'unavailable' }
    if (!validTargets(req.targets) || !req.targets.length) return { ok: false, error: 'invalid' }
    try {
      return await this.serial(async (): Promise<CanvasLibraryCleanupResult> => {
        if (req.generation !== this.library.generation) return { ok: false, error: 'stale' }
        const targets = new Map<CanvasLibraryTarget, string[]>()
        for (const t of req.targets) {
          const item = this.findTarget(req, t)
          if (!item) return { ok: false, error: 'not_found' }
          if (t.boardId) {
            const version = versionOf(item, t.boardId)!
            if (item.status === 'trash' || version.deletedAt === undefined || version === latest(item)) {
              return { ok: false, error: 'forbidden' }
            }
            targets.set(t, [t.boardId])
          } else {
            if (item.status !== 'trash') return { ok: false, error: 'forbidden' }
            targets.set(t, item.versions.map(v => v.boardId))
          }
        }
        const ids = new Set([...targets.values()].flat())
        const measure = () => measureLibrary(this.library.items, this.surfaces.values(), this.sessionsRoot, this.reviews, ids)
        const space = await measure()
        const key = JSON.stringify([req.generation, [...ids].sort(), space.signature])
        const versionCount = ids.size
        if (req.action === 'preview') {
          const token = randomUUID()
          if (this.cleanupPreviews.size >= 32) this.cleanupPreviews.delete(this.cleanupPreviews.keys().next().value!)
          this.cleanupPreviews.set(token, key)
          return { ok: true, generation: this.library.generation, token, bytes: space.bytes, versionCount, failed: [] }
        }
        if (this.cleanupPreviews.get(req.token) !== key) return { ok: false, error: 'stale' }
        this.cleanupPreviews.delete(req.token)
        // Protect the small interval between the final reference check and unlink.
        // Newly added references always invalidate the earlier preview.
        this.deleting = space.deleting
        try {
          const checked = await measure()
          if (space.signature !== checked.signature) return { ok: false, error: 'stale' }
          const pending = this.library.items.map(item => ({ ...item, versions: item.versions.map(v =>
            ids.has(v.boardId) ? { ...v, purging: true } : v) }))
          await this.commit({ ...this.library, items: pending })
          const outcome = await checked.cleanup()
          const failed: Array<CanvasLibraryTarget & { error: CanvasLibraryError }> = []
          const completed = new Set<string>()
          for (const [target, selection] of targets) {
            if (selection.some(id => outcome.failed.has(id))) failed.push({ ...target, error: 'cleanup_failed' })
            else for (const id of selection) completed.add(id)
          }
          const items = pending.map(item => ({
            ...item, versions: item.versions.filter(v => !completed.has(v.boardId)),
          })).filter(item => item.versions.length)
          if (completed.size) {
            try {
              await this.commit({ ...this.library, items, retiredIds: [...this.library.retiredIds, ...completed] })
              this.files.release(completed)
            } catch {
              // The durable pending markers survive. Retry only the remaining files.
              failed.splice(0, failed.length, ...req.targets.map(t => ({ ...t, error: 'cleanup_failed' as const })))
            }
          }
          this.notify(req.sessionFile)
          return { ok: true, generation: this.library.generation, bytes: outcome.bytes, versionCount, failed }
        } finally {
          this.deleting = new Set()
        }
      })
    } catch {
      return { ok: false, error: 'cleanup_failed' }
    }
  }

  private appendRing(entry: CanvasSequencedPatch): void {
    this.ring.push(entry)
    if (this.ring.length > RING_MAX) {
      const old = this.ring.shift()!
      const floor = this.replayFloor.get(old.boardId)
      if (old.seq > (floor ?? 0) && this.surfaces.has(old.boardId) && !this.isLocalReview(old.boardId)) {
        this.replayFloor.set(old.boardId, old.seq)
      }
    }
  }

  offerTaskWindow(offer: CanvasWindowOffer): void {
    this.broadcastToElectron(offer)
  }

  private broadcastFullStateToElectron(): void {
    this.broadcastToElectron({
      type: 'canvas-hub-state',
      epoch: this.epoch,
      seq: this.seq,
      surfaces: [...this.surfaces.values()],
      activeSurfaceId: this.activeSurfaceId,
      activePeersByBoard: this.activePeersMap(),
    })
  }

  // ── Peer Screenshot Capture + Headless Rasterization Fallback ──

  resolveCaptureRequest(requestId: string, image: { data: string; mimeType: string } | null): void {
    const entry = this.pendingCaptures.get(requestId)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pendingCaptures.delete(requestId)
    entry.resolve(image)
  }

  private async captureBoardScreenshot(
    boardId: string,
    sessionFile?: string | null,
    fallbackWorkspaceRoot?: string | null,
  ): Promise<{ data: string; mimeType: string } | null> {
    const surface = this.surfaces.get(boardId)
    if (!surface || surface.kind !== 'board') return null
    // A local review is visible to the human, not to an automatic whole-board read.
    if (this.isLocalReview(boardId)) return null

    // 1. Try asking any active live peer (Mobile or Desktop/Popout) currently viewing this board
    if (this.activePeerCount(boardId) > 0) {
      const requestId = `cap_${randomBytes(6).toString('hex')}`
      const liveImage = await new Promise<{ data: string; mimeType: string } | null>((resolvePromise) => {
        const timer = setTimeout(() => {
          this.pendingCaptures.delete(requestId)
          resolvePromise(null)
        }, CAPTURE_TIMEOUT_MS)
        this.pendingCaptures.set(requestId, { resolve: resolvePromise, timer })
        this.broadcastToElectron({
          type: 'canvas-hub-capture-request',
          requestId,
          boardId,
          sessionFile,
        })
        this.emit({ type: 'capture-request', requestId, boardId, sessionFile })
      })
      if (liveImage && liveImage.data) return liveImage
    }

    // 2. Headless Main-process fallback: synthesize crisp SVG (with embedded local assets + vector ink) -> PNG
    const payload = surface.payload as CanvasBoardPayload
    const ws = this.workspaceByBoard.get(boardId) ?? fallbackWorkspaceRoot ?? null
    const refs = collectReferencedBoardAssetPaths(payload)
    const imageDataUrlsByPath: Record<string, string> = {}
    for (const refPath of refs) {
      const asset = await readCanvasBoardAsset({
        filePath: refPath,
        sessionFile: surface.sessionFile ?? null,
        workspaceRoot: ws,
        referencedPaths: refs,
        sharedOnly: true,
        sessionsRoot: this.sessionsRoot,
      }).catch(() => null)
      if (asset && asset.mime.startsWith('image/')) {
        imageDataUrlsByPath[refPath] = `data:${asset.mime};base64,${Buffer.from(asset.bytes).toString('base64')}`
      }
    }

    const svg = buildBoardExportSvg({
      title: surface.title,
      nodes: payload.nodes ?? [],
      edges: payload.edges ?? [],
      strokes: payload.strokes ?? [],
      pages: payload.pages ?? [],
      hideGradingLayer: payload.hideGradingLayer,
      imageDataUrlsByPath,
    })
    return this.headlessRasterizer(svg)
  }

  // ── Stable tool aliases and physical, independently retained deliveries ──

  private toolItem(id: string, ctx: ToolContext): StoredItem | undefined {
    const scope = scopeOf(ctx)
    const alias = this.library.items.find(r => r.alias === id && sameScope(r, scope))
    if (alias) return alias
    const physical = this.byBoard.get(id) ?? this.drafts.get(id)
    return physical && latest(physical).boardId === id && sameScope(physical, scope) ? physical : undefined
  }

  /** A queued phone question names the physical board, even for a first version whose
   * ID is also the public alias. Never resolve that alias to a replacement on retry. */
  canReferenceLiveBoard(boardId: string, ctx: ToolContext): boolean {
    const item = this.toolItem(boardId, ctx)
    const live = this.surfaces.get(boardId)
    return !!live && !isLocalReviewSurface(live) && item?.status === 'open' &&
      !item.localReview && latest(item).boardId === boardId
  }

  getTaskSurface(id: string, ctx: ToolContext): CanvasSurface | null {
    const item = this.toolItem(id, ctx)
    if (item?.status !== 'open' || !item.localReview || item.alias !== id) return null
    return this.getSurface(latest(item).boardId)
  }

  private async appendDelivery(item: StoredItem, surface: CanvasSurface, focus: boolean, automatic: boolean, call?: string): Promise<void> {
    const previous = latest(item)
    const before = this.handoffs.get(item.itemId)
    const version = { ...describeVersion(surface, previous.version + 1), delivery: call }
    const saved = await this.files.save(surface, item, version, true)
    const record = replaceVersion({ ...item, hasUpdate: item.status === 'closed' || undefined }, saved.version)
    const from = before?.from ?? previous.boardId
    const activate = item.status === 'open' && (focus || this.activeSurfaceId === from)
    await this.commit(replaceItem(this.library, record), true, activate ? surface.id : this.activeSurfaceId)
    consumeCanvasUploads(saved.version.assets, this.sessionsRoot)
    if (item.status === 'open') {
      if (before) {
        before.next = saved.surface
        before.focus = focus
        before.followPlacement = before.followPlacement && automatic
      } else {
        this.handoffs.set(item.itemId, { from, next: saved.surface, focus, followPlacement: automatic })
      }
    }
    this.notify(item.sessionFile)
  }

  // Only pending AI deliveries can resume after a slow gesture. Destructive
  // actions time out normally and must never be retried by a renderer hint.
  async resumeDelivery(boardId: string): Promise<boolean> {
    const record = this.byBoard.get(boardId)
    const pending = record && this.handoffs.get(record.itemId)
    if (!record || !pending || pending.from !== boardId) return false
    if (pending.task) await pending.task
    return this.startHandoff(record.itemId)
  }

  private startHandoff(itemId: string): Promise<boolean> {
    const pending = this.handoffs.get(itemId)
    if (!pending) return Promise.resolve(true)
    if (pending.task) return pending.task
    const task = this.prepared([pending.from], async () => {
      if (!await this.saveBeforeLeaving(pending.from)) return false
      let record = this.byBoard.get(pending.next.id)
      if (!record || record.status !== 'open' || latest(record).boardId !== pending.next.id) return false
      const last = this.surfaces.get(pending.from)
      if (last && pending.followPlacement) {
        const adjusted = carryDeliveryLayout(last, pending.next)
        if (adjusted !== pending.next) {
          const saved = await this.files.save(adjusted, record, latest(record))
          record = replaceVersion(record, saved.version)
          await this.commit(replaceItem(this.library, record))
          pending.next = saved.surface
        }
      }
      this.publish({ ...pending.next, pinned: record.pinned }, record, pending.focus, { previousBoardId: pending.from })
      this.detach([pending.from])
      this.handoffs.delete(itemId)
      this.notify(record.sessionFile)
      return true
    }).then(ok => !!ok, () => false).finally(() => { pending.task = undefined })
    pending.task = task
    return task
  }

  private async deliverToolBoard(args: Record<string, unknown>, ctx: ToolContext, id: string, title: string, kind: CanvasSurfaceKind) {
    const input = args.payload && typeof args.payload === 'object' ? args.payload : {}
    const review = kind === 'board' && ('reviewFile' in input || 'reviewFiles' in input || 'reviewWindow' in input)
    const selectorOnly = review && 'reviewWindow' in input && !('reviewFiles' in input)
    const call = deliveryKey(ctx)
    const delivery = await this.serial(async () => {
      let item = this.toolItem(id, ctx)
      if (item && call && item.versions.some(v => v.delivery === call)) return null
      if (item && (item.alias !== id || item.status === 'trash' || item.source !== 'ai')) throw new Error('canvas_id_in_use')
      if (item && (item.localReview !== review || item.selectorOnly || selectorOnly || (item.kind && item.kind !== kind))) {
        throw new Error(item.localReview ? 'review_readonly' : 'canvas_id_in_use')
      }
      if (item && item.status === 'open') {
        const current = latest(item)
        const live = this.surfaces.get(current.boardId)
        if (live && live.hub?.state !== 'saved') {
          if (!await this.saveBeforeLeaving(live.id) && this.surfaces.get(live.id)?.hub?.state === 'error') throw new Error('save_failed')
          item = this.byBoard.get(live.id) ?? item
        }
      }
      // Preserve the original public ID when free. Every subsequent physical
      // ID is fresh, including cross-session collisions and retired IDs.
      const boardId = item || this.hasBoardId(id) ? randomUUID() : id
      const scope = scopeOf(ctx)
      const focus = args.focus !== false && item?.status !== 'closed'
      this.reservedIds.add(boardId)
      let registered = false
      try {
        let payload = input as CanvasSurfacePayload
        if (review) {
          const parsed = reviewInput.safeParse(input)
          if (!parsed.success) throw new Error('review_invalid')
          try {
            payload = await this.reviews.register(parsed.data, { ...scope, boardId })
            registered = true
          } catch {
            throw new Error('review_invalid')
          }
        }
        let surface = this.buildSurface({
          ...scope, id: boardId, title, kind, payload, source: 'ai',
          subtitle: typeof args.subtitle === 'string' ? args.subtitle : undefined,
          pinned: item?.pinned ?? !!args.pin,
        })
        const board = surface.payload as CanvasBoardPayload
        if (isLocalReviewSurface(surface) !== review || (!review && !this.canPublishShared(board, scope.sessionFile))) {
          throw new Error('forbidden')
        }
        // A model cannot choose a writable board path, even in a top-level payload.
        if (board.filePath) surface.payload = { ...board, filePath: undefined }
        if (item) {
          const automatic = automaticPlacement(input)
          if (automatic) {
            const version = latest(item)
            const previous = this.handoffs.get(item.itemId)?.next ?? this.surfaces.get(version.boardId) ??
              await this.files.read(item, version).catch(() => null)
            if (previous) surface = carryDeliveryLayout(previous, surface)
          }
          await this.appendDelivery(item, surface, focus, automatic, call)
          return { surface, focus, itemId: item.itemId, wait: item.status === 'open' }
        }
        const record = newItem(surface, scope.workspaceRoot, id)
        record.kind = kind
        record.selectorOnly = selectorOnly || undefined
        latest(record).delivery = call
        const result = await this.createBoard(surface, record, focus)
        return { surface: result.surface, focus, itemId: record.itemId, wait: false }
      } catch (error) {
        if (registered && !this.byBoard.has(boardId)) await this.reviews.discard(boardId)
        throw error
      } finally {
        this.reservedIds.delete(boardId)
      }
    })
    if (!delivery) return null
    const visible = () => {
      const live = this.surfaces.get(delivery.surface.id)
      if (live && delivery.focus) ctx.onPresented?.(live)
    }
    if (delivery.wait) {
      // Keep the writable target for the tool separate from the last desktop
      // input. A long pen gesture must not stall the model's next operation.
      const settled = this.startHandoff(delivery.itemId).then(() => visible())
      if (this.prepareTransition) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([settled, new Promise<void>(ready => { timer = setTimeout(ready, 60) })])
        } finally {
          if (timer) clearTimeout(timer)
        }
      } else await settled
    } else visible()
    return delivery
  }

  async refreshReview(req: CanvasLibraryRefreshReview): Promise<CanvasLibraryOpenResult> {
    await this.ensureHydrated()
    const original = this.byBoard.get(req.boardId) ?? this.drafts.get(req.boardId)
    if (!original?.localReview || original.status !== 'open' || latest(original).boardId !== req.boardId ||
      !sameScope(original, req)) return { ok: false, error: 'not_found' }
    try {
      const result = await this.prepared([req.boardId], async (): Promise<CanvasLibraryOpenResult> => {
        if (!await this.saveBeforeLeaving(req.boardId)) return { ok: false, error: 'save_failed' }
        const item = this.byBoard.get(req.boardId)
        const surface = this.surfaces.get(req.boardId)
        if (!surface || !item || item.status !== 'open' || latest(item).boardId !== req.boardId || !sameScope(item, req)) {
          return { ok: false, error: 'stale' }
        }
        const boardId = randomUUID()
        const payload = surface.payload as CanvasBoardPayload
        const next = await this.reviews.prepareRevision({
          boardId: surface.id, workspaceRoot: item.workspaceRoot, sessionFile: item.sessionFile,
        }, payload, req, boardId)
        if (next === payload) {
          const { size } = await measureLibrary([item], [], this.sessionsRoot, this.reviews)
          return { ok: true, generation: this.library.generation, item: publicItem(item, size), surface, readonly: false }
        }
        try {
          const fresh = this.buildSurface({ ...surface, id: boardId, payload: next })
          const saved = await this.files.save(fresh, item, describeVersion(fresh, latest(item).version + 1), true)
          const record = replaceVersion(item, saved.version)
          const { size } = await measureLibrary([record], [], this.sessionsRoot, this.reviews)
          await this.commit(replaceItem(this.library, record), true, boardId)
          const published = this.publish(saved.surface, record, true, { previousBoardId: req.boardId, refresh: true })
          this.detach([req.boardId])
          this.notify(item.sessionFile)
          return { ok: true, generation: this.library.generation, item: publicItem(record, versions =>
            size(versions) + (versions.some(v => v.boardId === fresh.id) ? saved.bytes : 0)),
            surface: published.surface, readonly: false }
        } catch {
          if (!this.byBoard.has(boardId)) await this.reviews.discard(boardId)
          return { ok: false, error: 'save_failed' }
        }
      })
      return result ?? { ok: false, error: 'busy' }
    } catch {
      return { ok: false, error: 'unavailable' }
    }
  }

  private async updateToolBoard(id: string, patch: CanvasPatchOp, ctx: ToolContext): Promise<Presentation | null> {
    const item = this.toolItem(id, ctx)
    if (!item || item.status === 'trash' || item.localReview) return null
    const target = latest(item).boardId
    const live = this.surfaces.get(target)
    if (live) return this.applyPatch(target, patch, ctx.cwd, false, true)
    const incoming = this.handoffs.get(item.itemId)
    if (!incoming && !item.hasUpdate) return null
    return this.serial(async () => {
      const record = this.byBoard.get(target)
      if (!record || record.status === 'trash' || latest(record).boardId !== target || !sameScope(record, scopeOf(ctx))) return null
      const pending = this.handoffs.get(record.itemId)
      // An update accepted for a pending delivery may follow its publication.
      // Closing and reopening a board starts a different editing instance.
      if (!pending && record.status === 'open') {
        return incoming?.next.id === target ? this.applyPatch(target, patch, ctx.cwd, false, true) : null
      }
      const active = pending?.next ?? await this.files.read(record, latest(record))
      if (!active) return null
      const payload = applyBoardPatch(active.payload as CanvasBoardPayload, patch)
      const next = { ...active, title: patch.title ?? active.title, subtitle: patch.subtitle ?? active.subtitle, payload, updatedAt: Date.now() }
      if (isLocalReviewSurface(next) || !this.canPublishShared(payload, record.sessionFile)) return null
      const saved = await this.files.save(next, record, latest(record))
      await this.commit(replaceItem(this.library, replaceVersion(record, saved.version)))
      if (pending) {
        pending.next = saved.surface
        if (patch.autoLayout || patch.payloadPatch || patch.upsertNodes || patch.upsertStrokes) pending.followPlacement = false
      }
      this.notify(record.sessionFile)
      return { surface: saved.surface, seq: this.seq }
    })
  }

  async executeToolCall(tool: string, args: Record<string, unknown>, ctx: ToolContext): Promise<CanvasToolExecutionResult> {
    if (!ctx.toolCallId || tool === 'canvas_read') return this.runTool(tool, args, ctx)
    const key = JSON.stringify([ctx.sessionFile, ctx.cwd, tool, ctx.toolCallId])
    const pending = this.toolRequests.get(key)
    if (pending) return pending
    const result = this.runTool(tool, args, ctx)
    this.toolRequests.set(key, result)
    if (this.toolRequests.size > SEEN_OP_MAX) this.toolRequests.delete(this.toolRequests.keys().next().value!)
    if ((await result).isError) this.toolRequests.delete(key)
    return result
  }

  private async runTool(
    tool: string, args: Record<string, unknown>, ctx: ToolContext,
  ): Promise<CanvasToolExecutionResult> {
    await this.discoverWorkspaceBoards(ctx.cwd, ctx.sessionFile)

    const textResult = (text: string, isError = false): CanvasToolExecutionResult => ({
      content: [{ type: 'text', text }],
      ...(isError ? { isError: true } : {}),
    })

    try {
      const target = String(args.id ?? '').trim()
      if (tool === 'canvas_read' && args.view === 'guide') return textResult(CANVAS_GUIDE)
      if (this.unavailable) return textResult('canvas_unavailable', true)
      if (tool === 'canvas_present') {
        const id = target
        const title = String(args.title ?? '').trim()
        const kind = String(args.kind ?? '') as CanvasSurfaceKind
        if (!id || id.length > 256 || !title || !VALID_KINDS.has(kind)) {
          return textResult('canvas_invalid_args: id, title, and a valid kind are required', true)
        }
        const delivered = await this.deliverToolBoard(args, ctx, id, title, kind)
        if (!delivered) return textResult(JSON.stringify({ ok: true, id, duplicate: true }))
        const { surface, focus } = delivered
        const item = this.byBoard.get(surface.id)
        const state = item?.status === 'closed' ? 'closed' : this.handoffs.has(delivered.itemId) ? 'pending' : 'saved'
        return textResult(canvasReceipt(surface, args, { id, focus, state }))
      }
      if (tool !== 'canvas_read' && this.toolItem(target, ctx)?.localReview) return textResult('review_readonly', true)

      if (tool === 'canvas_update') {
        const id = String(args.id ?? '').trim()
        if (!id) return textResult('canvas_invalid_args: id is required', true)
        const autoLayoutArg = args.autoLayout
        const autoLayout =
          autoLayoutArg === 'row' ||
          autoLayoutArg === 'column' ||
          autoLayoutArg === 'grid' ||
          autoLayoutArg === 'storyboard'
            ? autoLayoutArg
            : undefined
        const clearAuthorArg = args.clearAuthorStrokes
        const clearAuthorStrokes =
          clearAuthorArg === 'ai' || clearAuthorArg === 'user' || clearAuthorArg === 'all'
            ? clearAuthorArg
            : undefined
        if (args.payloadPatch && typeof args.payloadPatch === 'object' &&
          ['nodes', 'edges', 'strokes', 'pages', 'filePath', 'localReview'].some(key => Object.hasOwn(args.payloadPatch!, key))) {
          return textResult('canvas_use_present: a replacement needs a new version. Use upsert/remove for edits.', true)
        }
        const applied = await this.updateToolBoard(
          id,
          {
            actor: 'ai',
            title: typeof args.title === 'string' ? args.title : undefined,
            subtitle: typeof args.subtitle === 'string' ? args.subtitle : undefined,
            payloadPatch:
              args.payloadPatch && typeof args.payloadPatch === 'object'
                ? (args.payloadPatch as Record<string, unknown>)
                : undefined,
            mergeMode: args.mergeMode === 'deep' ? 'deep' : 'shallow',
            upsertNodes: Array.isArray(args.upsertNodes) ? (args.upsertNodes as CanvasBoardPayload['nodes']) : undefined,
            removeNodeIds: Array.isArray(args.removeNodeIds) ? (args.removeNodeIds as string[]) : undefined,
            upsertEdges: Array.isArray(args.upsertEdges) ? (args.upsertEdges as CanvasBoardPayload['edges']) : undefined,
            removeEdgeIds: Array.isArray(args.removeEdgeIds) ? (args.removeEdgeIds as string[]) : undefined,
            upsertStrokes: Array.isArray(args.upsertStrokes)
              ? (args.upsertStrokes as CanvasInkStroke[]).map((st) => ({
                  ...st,
                  author: st.author ?? 'ai',
                  layer: st.layer ?? 'grading',
                }))
              : undefined,
            removeStrokeIds: Array.isArray(args.removeStrokeIds) ? (args.removeStrokeIds as string[]) : undefined,
            clearAuthorStrokes,
            background:
              args.background && typeof args.background === 'object'
                ? (args.background as CanvasBoardPayload['background'])
                : undefined,
            autoLayout,
            focusNodeId: typeof args.focusNodeId === 'string' ? args.focusNodeId : undefined,
            expandedNodeId:
              args.expandedNodeId === null || typeof args.expandedNodeId === 'string'
                ? args.expandedNodeId
                : undefined,
            appendMarkers: Array.isArray(args.appendMarkers)
              ? (args.appendMarkers as CanvasOverlayMarker[])
              : undefined,
            clearMarkers: Boolean(args.clearMarkers),
            focus: Boolean(args.focus),
          },
          ctx,
        )
        if (!applied) {
          return textResult(`canvas_not_found: surface "${id}" does not exist`, true)
        }
        return textResult(canvasReceipt(applied.surface, args, { id, update: true }))
      }

      if (tool === 'canvas_read') {
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        const allSessions = args.allSessions === true
        const scoped = this.listForSession(ctx.sessionFile, allSessions).flatMap(s => {
          const record = this.byBoard.get(s.id) ?? this.drafts.get(s.id)
          if (!record || record.localReview || isLocalReviewSurface(s) || record.status !== 'open' ||
            (!allSessions && !sameScope(record, scopeOf(ctx)))) return []
          // The desktop may still be finishing a stroke on the preceding version.
          // Never read it as the board that the model has just delivered.
          const current = this.handoffs.get(record.itemId)?.next ?? s
          return latest(record).boardId === current.id && !isLocalReviewSurface(current) ? [current] : []
        })
        const boardId = id ? this.toolItem(id, ctx)?.versions.at(-1)?.boardId : undefined
        const list = id ? scoped.filter(s => s.id === boardId) : scoped
        const publicId = (surface: CanvasSurface) => this.byBoard.get(surface.id)?.alias ?? surface.id
        const watching = [...this.viewersByBoard].find(([, peers]) =>
          peers.has('desktop-popout') || peers.has('desktop-main'))?.[0]
        const activeId = watching ?? this.activeSurfaceId
        const read = canvasReadResult(args, list, {
          activeId, scope: ctx.sessionFile ?? null, publicId, peers: id => this.activePeerCount(id),
        })
        if ('isError' in read) return textResult(read.text, true)
        const textPayload = read.text
        if (args.includeScreenshot === true) {
          // No implicit fallback to the first result or to a board in another
          // session when the active host is looking at private content.
          const shotTarget = id ? list[0] : list.find(s => s.id === watching)
          const targetId = shotTarget?.hub && sameScope({
            sessionFile: shotTarget.sessionFile ?? null, workspaceRoot: this.getBoardWorkspace(shotTarget.id),
          }, scopeOf(ctx)) ? shotTarget.id : null
          if (targetId) {
            const shot = await this.captureBoardScreenshot(targetId, ctx.sessionFile, ctx.cwd)
            const owner = this.byBoard.get(targetId) ?? this.drafts.get(targetId)
            if (!owner || latest(owner).boardId !== targetId || owner.status !== 'open' ||
              this.getSurface(targetId)?.hub?.instance !== list.find(s => s.id === targetId)?.hub?.instance ||
              this.isLocalReview(targetId)) return textResult('canvas_not_found', true)
            if (shot) {
              return {
                content: [
                  { type: 'text', text: textPayload },
                  { type: 'image', data: shot.data, mimeType: shot.mimeType },
                ],
              }
            }
          }
        }
        return textResult(textPayload)
      }

      if (tool === 'canvas_close') {
        if (args.all === true) {
          const ids = [...this.surfaces.values()].filter(s => canClearSurface(s, ctx.sessionFile ?? null, 'shared') &&
            sameScope({ sessionFile: s.sessionFile, workspaceRoot: this.getBoardWorkspace(s.id) }, scopeOf(ctx))).map(s => s.id)
          const removed = await this.closeBoards(ids, s => canClearSurface(s, ctx.sessionFile ?? null, 'shared'))
          if (removed.length !== ids.length) return textResult('canvas_close_failed', true)
          return textResult(JSON.stringify({ ok: true, removed: removed.length }))
        }
        const id = String(args.id ?? '').trim()
        if (!id) return textResult('canvas_invalid_args: provide id or all: true', true)
        const record = this.toolItem(id, ctx)
        if (!record || record.status !== 'open' || record.localReview) return textResult('canvas_not_found', true)
        const removed = await this.removeSurface(latest(record).boardId)
        if (!removed) return textResult('canvas_close_failed', true)
        return textResult(JSON.stringify({ ok: removed, id }))
      }

      return textResult(`canvas_unknown_tool: ${tool}`, true)
    } catch (err) {
      const reason = err instanceof Error ? err.message : ''
      return textResult(['review_invalid', 'review_readonly', 'canvas_id_in_use', 'forbidden', 'unavailable'].includes(reason)
        ? reason : 'canvas_save_failed', true)
    }
  }
}

export const canvasHub = new CanvasHub()
