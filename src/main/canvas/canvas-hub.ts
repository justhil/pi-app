import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  applyBoardPatch,
  buildBoardExportSvg,
  computeBoardSpatialReport,
  normalizeBoardPayload,
  normalizeIncomingSurfaceToBoard,
} from '@shared/canvas-board-engine'
import {
  CANVAS_EVENT_CHANNEL,
  type CanvasBoardDocumentV1,
  type CanvasBoardPayload,
  type CanvasBoardViewportState,
  type CanvasEphemeralStrokeFrame,
  type CanvasEvent,
  type CanvasInkStroke,
  type CanvasNodeRuntimeMeta,
  type CanvasOverlayMarker,
  type CanvasPatchOp,
  type CanvasSequencedPatch,
  type CanvasSurface,
  type CanvasSurfaceKind,
  type CanvasSurfacePayload,
} from '@shared/canvas-types'
import { sessionFilesEqual } from '@shared/session-file-key'
import {
  collectReferencedBoardAssetPaths,
  deleteManagedCanvasBoardFile,
  gcUnusedSessionAssets,
  migrateSessionAssetVault,
  readCanvasBoardAsset,
} from './canvas-assets'

export interface CanvasToolExecutionResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
  isError?: boolean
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

interface PersistedHubIndex {
  version: 1
  activeSurfaceId: string | null
  entries: Array<{
    id: string
    title: string
    subtitle?: string
    filePath?: string
    source: 'ai' | 'user'
    pinned?: boolean
    sessionFile?: string | null
    workspaceRoot?: string | null
    createdAt: number
    updatedAt: number
  }>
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
    | { type: 'patch'; epoch: string; seq: number; boardId: string; patch: CanvasPatchOp; surface: CanvasSurface; activePeerCount: number }
    | { type: 'list-changed'; epoch: string; seq: number; sessionFile?: string | null; workspaceRoot?: string | null; removedIds?: string[] }
    | { type: 'ephemeral'; frame: CanvasEphemeralStrokeFrame }
    | { type: 'capture-request'; requestId: string; boardId: string; sessionFile?: string | null },
) => void

export function isSurfaceVisibleForSession(
  surface: Pick<CanvasSurface, 'pinned' | 'sessionFile'>,
  sessionFile: string | null | undefined,
): boolean {
  if (surface.pinned) return true
  if (!surface.sessionFile) return !sessionFile
  if (!sessionFile) return false
  return sessionFilesEqual(surface.sessionFile, sessionFile)
}

export interface CanvasHubOptions {
  indexPath?: string
  sessionsRoot?: string
  persistToDisk?: boolean
  broadcastToElectron?: (event: CanvasEvent) => void
  headlessRasterizer?: (svg: string) => Promise<{ data: string; mimeType: 'image/png' } | null>
}

export class CanvasHub {
  readonly epoch = `cv_${randomBytes(6).toString('base64url')}`
  private seq = 0
  private readonly surfaces = new Map<string, CanvasSurface>()
  private readonly workspaceByBoard = new Map<string, string>()
  private activeSurfaceId: string | null = null
  private readonly ring: CanvasSequencedPatch[] = []
  private readonly seenOpIds = new Set<string>()
  private readonly viewersByBoard = new Map<string, Set<string>>()
  private readonly listeners = new Set<CanvasHubListener>()
  private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private indexTimer: ReturnType<typeof setTimeout> | null = null
  private hydratedPromise: Promise<void> | null = null
  private readonly discoveredWorkspaces = new Set<string>()
  private readonly pendingCaptures = new Map<
    string,
    { resolve: (img: { data: string; mimeType: string } | null) => void; timer: ReturnType<typeof setTimeout> }
  >()

  private readonly indexPath: string
  private readonly sessionsRoot?: string
  private readonly persistToDisk: boolean
  private readonly broadcastToElectron: (event: CanvasEvent) => void
  private readonly headlessRasterizer: (svg: string) => Promise<{ data: string; mimeType: 'image/png' } | null>

  constructor(opts: CanvasHubOptions = {}) {
    this.indexPath = opts.indexPath ?? DEFAULT_INDEX_PATH
    this.sessionsRoot = opts.sessionsRoot
    this.persistToDisk = opts.persistToDisk ?? true
    this.broadcastToElectron =
      opts.broadcastToElectron ??
      ((ev) => {
        void Promise.all([import('../window'), import('./canvas-popout-window')])
          .then(([{ getMainWindow }, { getCanvasPopoutWindow }]) => {
            for (const win of [getMainWindow(), getCanvasPopoutWindow()]) {
              if (win && !win.isDestroyed()) {
                win.webContents.send(CANVAS_EVENT_CHANNEL, ev)
              }
            }
          })
          .catch(() => {})
      })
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
    if (!this.hydratedPromise) {
      this.hydratedPromise = this.hydrateFromIndex().catch((err) => {
        console.warn('[canvas-hub] index hydration skipped:', err)
      })
    }
    await this.hydratedPromise
  }

  private async hydrateFromIndex(): Promise<void> {
    const raw = await readFile(this.indexPath, 'utf8').catch(() => null)
    if (!raw) return
    let parsed: PersistedHubIndex
    try {
      parsed = JSON.parse(raw) as PersistedHubIndex
    } catch {
      return
    }
    if (!parsed || !Array.isArray(parsed.entries)) return
    for (const entry of parsed.entries) {
      if (!entry?.id || this.surfaces.has(entry.id)) continue
      let payload: CanvasBoardPayload = { layout: 'free', nodes: [], edges: [], strokes: [] }
      if (entry.filePath) {
        const { openCanvasBoardDocument } = await import('./canvas-board-files')
        const loaded = await openCanvasBoardDocument({
          filePath: entry.filePath,
          workspaceRoot: entry.workspaceRoot ?? null,
          allowAnyPath: true,
        }).catch(() => null)
        if (loaded?.ok && loaded.document) {
          payload = normalizeBoardPayload(loaded.document.payload)
        } else {
          continue
        }
      }
      if (entry.workspaceRoot) this.workspaceByBoard.set(entry.id, entry.workspaceRoot)
      this.surfaces.set(entry.id, {
        id: entry.id,
        title: entry.title || 'Canvas Board',
        subtitle: entry.subtitle,
        kind: 'board',
        payload,
        source: entry.source === 'user' ? 'user' : 'ai',
        pinned: Boolean(entry.pinned),
        sessionFile: entry.sessionFile ?? null,
        createdAt: entry.createdAt || Date.now(),
        updatedAt: entry.updatedAt || Date.now(),
      })
    }
    if (parsed.activeSurfaceId && this.surfaces.has(parsed.activeSurfaceId)) {
      this.activeSurfaceId = parsed.activeSurfaceId
    } else {
      const first = this.surfaces.keys().next()
      this.activeSurfaceId = first.done ? null : first.value
    }
  }

  async discoverWorkspaceBoards(_workspaceRoot: string | null | undefined, _sessionFile?: string | null): Promise<void> {
    await this.ensureHydrated()
  }

  private scheduleBoardPersist(boardId: string): void {
    if (!this.persistToDisk) return
    const prev = this.saveTimers.get(boardId)
    if (prev) clearTimeout(prev)
    this.saveTimers.set(
      boardId,
      setTimeout(() => {
        this.saveTimers.delete(boardId)
        void this.persistBoardNow(boardId)
      }, SAVE_DEBOUNCE_MS),
    )
    this.scheduleIndexPersist()
  }

  private async persistBoardNow(boardId: string): Promise<void> {
    if (!this.persistToDisk) return
    const surface = this.surfaces.get(boardId)
    if (!surface || surface.kind !== 'board') return
    const payload = surface.payload as CanvasBoardPayload
    const ws = this.workspaceByBoard.get(boardId) ?? null
    const { saveCanvasBoardDocument } = await import('./canvas-board-files')
    const saved = await saveCanvasBoardDocument({
      id: surface.id,
      title: surface.title,
      subtitle: surface.subtitle,
      payload,
      filePath: payload.filePath ?? null,
      sessionFile: surface.sessionFile ?? null,
      workspaceRoot: ws,
      sessionsRoot: this.sessionsRoot,
    }).catch(() => null)
    if (saved?.ok && saved.filePath && payload.filePath !== saved.filePath) {
      payload.filePath = saved.filePath
      this.scheduleIndexPersist()
    }
  }

  private scheduleIndexPersist(): void {
    if (!this.persistToDisk) return
    if (this.indexTimer) clearTimeout(this.indexTimer)
    this.indexTimer = setTimeout(() => {
      this.indexTimer = null
      void this.persistIndexNow()
    }, SAVE_DEBOUNCE_MS)
  }

  private async persistIndexNow(): Promise<void> {
    if (!this.persistToDisk) return
    const index: PersistedHubIndex = {
      version: 1,
      activeSurfaceId: this.activeSurfaceId,
      entries: [...this.surfaces.values()].map((s) => ({
        id: s.id,
        title: s.title,
        subtitle: s.subtitle,
        filePath: (s.payload as CanvasBoardPayload)?.filePath,
        source: s.source,
        pinned: s.pinned,
        sessionFile: s.sessionFile ?? null,
        workspaceRoot: this.workspaceByBoard.get(s.id) ?? null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
    }
    try {
      await mkdir(dirname(this.indexPath), { recursive: true })
      const tmp = `${this.indexPath}.${process.pid}.tmp`
      await writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
      await rename(tmp, this.indexPath)
    } catch (err) {
      console.warn('[canvas-hub] failed writing hub index:', err)
    }
  }

  async flushAll(): Promise<void> {
    for (const [boardId, timer] of this.saveTimers) {
      clearTimeout(timer)
      this.saveTimers.delete(boardId)
      await this.persistBoardNow(boardId)
    }
    if (this.indexTimer) {
      clearTimeout(this.indexTimer)
      this.indexTimer = null
    }
    await this.persistIndexNow()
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
    if (set.size !== before) this.broadcastFullStateToElectron()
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
    if (changed) this.broadcastFullStateToElectron()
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
    if (this.activePeerCount(frame.boardId) < 2) return
    this.broadcastToElectron({ type: 'canvas-hub-ephemeral', frame })
    this.emit({ type: 'ephemeral', frame })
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
    if (includeAllSessions) return all
    return all.filter((s) => isSurfaceVisibleForSession(s, sessionFile))
  }

  getSurface(boardId: string): CanvasSurface | null {
    return this.surfaces.get(boardId) ?? null
  }

  getBoardWorkspace(boardId: string): string | null {
    return this.workspaceByBoard.get(boardId) ?? null
  }

  isBoardAccessibleBySession(boardId: string, sessionFile?: string | null): boolean {
    const s = this.surfaces.get(boardId)
    if (!s) return false
    return isSurfaceVisibleForSession(s, sessionFile)
  }

  referencedAssetPathsForSession(sessionFile?: string | null): Set<string> {
    const out = new Set<string>()
    for (const s of this.surfaces.values()) {
      if (s.kind !== 'board') continue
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
    const target = toSessionFile.trim()
    if (!target) return 0
    const affected: CanvasSurface[] = []
    for (const s of this.surfaces.values()) {
      if (s.pinned) continue
      const matches = fromSessionFile
        ? Boolean(s.sessionFile && sessionFilesEqual(s.sessionFile, fromSessionFile))
        : !s.sessionFile
      if (matches) affected.push(s)
    }
    if (affected.length === 0) return 0

    const rewrites = await migrateSessionAssetVault(fromSessionFile, target, this.sessionsRoot).catch(
      () => new Map<string, string>(),
    )
    const rewriteUri = (u: string | undefined): string | undefined => (u ? (rewrites.get(u.trim()) ?? u) : u)

    for (const s of affected) {
      const oldFp = (s.payload as CanvasBoardPayload).filePath
      const bp = s.payload as CanvasBoardPayload
      const nextPayload: CanvasBoardPayload = {
        ...bp,
        filePath: undefined,
        nodes: (bp.nodes ?? []).map((n) => ({
          ...n,
          filePath: rewriteUri(n.filePath),
          compareFilePath: rewriteUri(n.compareFilePath),
          poster: rewriteUri(n.poster),
        })),
        pages: bp.pages?.map((p) => ({
          ...p,
          backgroundFilePath: rewriteUri(p.backgroundFilePath),
        })),
      }
      const nextSurface: CanvasSurface = {
        ...s,
        sessionFile: target,
        payload: nextPayload,
        updatedAt: Date.now(),
      }
      this.surfaces.set(s.id, nextSurface)
      if (workspaceRoot) this.workspaceByBoard.set(s.id, workspaceRoot)
      if (oldFp) void deleteManagedCanvasBoardFile(oldFp, this.sessionsRoot)
      this.scheduleBoardPersist(s.id)
    }

    this.seq++
    this.scheduleIndexPersist()
    this.broadcastFullStateToElectron()
    this.emit({
      type: 'list-changed',
      epoch: this.epoch,
      seq: this.seq,
      sessionFile: target,
      workspaceRoot: workspaceRoot ?? null,
    })
    return affected.length
  }

  /** Seamless one-time migration / hydration of any surfaces still held in Renderer localStorage. */
  importFromRenderer(input: {
    surfaces: CanvasSurface[]
    activeSurfaceId?: string | null
    workspaceRoot?: string | null
  }): { epoch: string; seq: number; surfaces: CanvasSurface[]; activeSurfaceId: string | null } {
    let mutated = false
    for (const incoming of input.surfaces) {
      if (!incoming?.id) continue
      const current = this.surfaces.get(incoming.id)
      if (!current || (incoming.updatedAt ?? 0) > (current.updatedAt ?? 0)) {
        const normalizedPayload = normalizeIncomingSurfaceToBoard(
          incoming.kind ?? 'board',
          incoming.title || 'Canvas Board',
          incoming.payload,
          incoming.source === 'user' ? 'user' : 'ai',
        )
        const next: CanvasSurface = {
          ...incoming,
          kind: 'board',
          payload: normalizedPayload,
          createdAt: current?.createdAt ?? incoming.createdAt ?? Date.now(),
          updatedAt: incoming.updatedAt || Date.now(),
        }
        this.surfaces.set(next.id, next)
        if (input.workspaceRoot && !this.workspaceByBoard.has(next.id)) {
          this.workspaceByBoard.set(next.id, input.workspaceRoot)
        }
        this.scheduleBoardPersist(next.id)
        mutated = true
      }
    }
    if (!this.activeSurfaceId && input.activeSurfaceId && this.surfaces.has(input.activeSurfaceId)) {
      this.activeSurfaceId = input.activeSurfaceId
      mutated = true
    }
    if (mutated) {
      this.seq++
      this.scheduleIndexPersist()
      this.broadcastFullStateToElectron()
    }
    return {
      epoch: this.epoch,
      seq: this.seq,
      surfaces: [...this.surfaces.values()],
      activeSurfaceId: this.activeSurfaceId,
    }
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

    const oldestSeq = this.ring.length > 0 ? this.ring[0].seq : this.seq + 1
    if (cursor.seq + 1 < oldestSeq) {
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

  presentSurface(input: {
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
  }): { surface: CanvasSurface; seq: number } {
    const now = Date.now()
    const existing = this.surfaces.get(input.id)
    const source = input.source ?? 'ai'
    const boardPayload = normalizeIncomingSurfaceToBoard(
      input.kind,
      input.title,
      input.payload,
      source === 'user' ? 'user' : 'ai',
    )
    if (existing?.kind === 'board') {
      const prevFp = (existing.payload as CanvasBoardPayload).filePath
      if (prevFp && !boardPayload.filePath) boardPayload.filePath = prevFp
    }
    if (input.workspaceRoot) {
      this.workspaceByBoard.set(input.id, input.workspaceRoot)
    }

    const nextSurface: CanvasSurface = {
      id: input.id,
      title: input.title,
      subtitle: input.subtitle,
      kind: 'board',
      payload: boardPayload,
      source,
      pinned: input.pinned ?? existing?.pinned ?? false,
      sessionFile: input.sessionFile !== undefined ? input.sessionFile : (existing?.sessionFile ?? null),
      badge: input.badge ?? existing?.badge,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      interactionState: existing?.interactionState,
    }

    this.surfaces.set(input.id, nextSurface)
    if (input.focus !== false || !this.activeSurfaceId) {
      this.activeSurfaceId = nextSurface.id
    }

    const seq = ++this.seq
    const fullPatch: CanvasPatchOp = {
      actor: source === 'ai' ? 'ai' : 'desktop',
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
      focus: input.focus !== false,
    }
    this.appendRing({ seq, boardId: nextSurface.id, updatedAt: now, patch: fullPatch })
    this.scheduleBoardPersist(nextSurface.id)

    const peerCount = this.activePeerCount(nextSurface.id)
    this.broadcastToElectron({
      type: 'canvas-hub-patch',
      epoch: this.epoch,
      seq,
      boardId: nextSurface.id,
      patch: fullPatch,
      surface: nextSurface,
      activePeerCount: peerCount,
    })
    this.emit({
      type: 'patch',
      epoch: this.epoch,
      seq,
      boardId: nextSurface.id,
      patch: fullPatch,
      surface: nextSurface,
      activePeerCount: peerCount,
    })
    this.emit({
      type: 'list-changed',
      epoch: this.epoch,
      seq,
      sessionFile: nextSurface.sessionFile ?? null,
      workspaceRoot: this.workspaceByBoard.get(nextSurface.id) ?? null,
    })
    return { surface: nextSurface, seq }
  }

  applyPatch(
    boardId: string,
    patch: CanvasPatchOp,
    workspaceRoot?: string | null,
  ): { surface: CanvasSurface; seq: number; duplicate?: boolean } | null {
    const existing = this.surfaces.get(boardId)
    if (!existing) return null
    if (workspaceRoot && !this.workspaceByBoard.has(boardId)) {
      this.workspaceByBoard.set(boardId, workspaceRoot)
    }

    if (patch.opId) {
      const dedupeKey = `${boardId}:${patch.opId}`
      if (this.seenOpIds.has(dedupeKey)) {
        return { surface: existing, seq: this.seq, duplicate: true }
      }
      this.seenOpIds.add(dedupeKey)
      if (this.seenOpIds.size > SEEN_OP_MAX) {
        const oldest = this.seenOpIds.values().next().value
        if (oldest) this.seenOpIds.delete(oldest)
      }
    }

    const basePayload = existing.payload as CanvasBoardPayload
    const nextPayload = applyBoardPatch(basePayload, patch)
    const now = Date.now()
    const nextSurface: CanvasSurface = {
      ...existing,
      title: patch.title ?? existing.title,
      subtitle: patch.subtitle ?? existing.subtitle,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      payload: nextPayload,
      updatedAt: now,
    }

    this.surfaces.set(boardId, nextSurface)
    if (patch.focus) this.activeSurfaceId = boardId

    const seq = ++this.seq
    this.appendRing({ seq, boardId, updatedAt: now, patch })
    this.scheduleBoardPersist(boardId)

    const peerCount = this.activePeerCount(boardId)
    this.broadcastToElectron({
      type: 'canvas-hub-patch',
      epoch: this.epoch,
      seq,
      boardId,
      patch,
      surface: nextSurface,
      activePeerCount: peerCount,
    })
    this.emit({
      type: 'patch',
      epoch: this.epoch,
      seq,
      boardId,
      patch,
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

  removeSurface(boardId: string): boolean {
    const existing = this.surfaces.get(boardId)
    if (!existing) return false
    const ws = this.workspaceByBoard.get(boardId) ?? null
    const oldFilePath = (existing.payload as CanvasBoardPayload)?.filePath
    const ownerSession = existing.sessionFile ?? null
    this.surfaces.delete(boardId)
    this.workspaceByBoard.delete(boardId)
    this.viewersByBoard.delete(boardId)
    const timer = this.saveTimers.get(boardId)
    if (timer) {
      clearTimeout(timer)
      this.saveTimers.delete(boardId)
    }
    if (this.persistToDisk) {
      if (oldFilePath) void deleteManagedCanvasBoardFile(oldFilePath, this.sessionsRoot)
      void gcUnusedSessionAssets(ownerSession, this.referencedAssetPathsForSession(ownerSession), this.sessionsRoot)
    }
    if (this.activeSurfaceId === boardId) {
      const remaining = [...this.surfaces.keys()]
      this.activeSurfaceId = remaining.length > 0 ? remaining[remaining.length - 1] : null
    }
    const seq = ++this.seq
    this.scheduleIndexPersist()
    this.broadcastToElectron({
      type: 'canvas-hub-removed',
      epoch: this.epoch,
      seq,
      removedIds: [boardId],
      activeSurfaceId: this.activeSurfaceId,
    })
    this.emit({
      type: 'list-changed',
      epoch: this.epoch,
      seq,
      sessionFile: existing.sessionFile ?? null,
      workspaceRoot: ws,
      removedIds: [boardId],
    })
    return true
  }

  clearNonPinned(scopeSessionFile?: string | null): string[] {
    const removed: string[] = []
    const touchedSessions = new Set<string | null>()
    for (const [id, s] of this.surfaces) {
      if (s.pinned) continue
      const inScope = scopeSessionFile === undefined
        ? true
        : isSurfaceVisibleForSession(s, scopeSessionFile)
      if (inScope) {
        const oldFilePath = (s.payload as CanvasBoardPayload)?.filePath
        touchedSessions.add(s.sessionFile ?? null)
        this.surfaces.delete(id)
        this.workspaceByBoard.delete(id)
        this.viewersByBoard.delete(id)
        const timer = this.saveTimers.get(id)
        if (timer) {
          clearTimeout(timer)
          this.saveTimers.delete(id)
        }
        if (this.persistToDisk && oldFilePath) {
          void deleteManagedCanvasBoardFile(oldFilePath, this.sessionsRoot)
        }
        removed.push(id)
      }
    }
    if (this.persistToDisk) {
      for (const sf of touchedSessions) {
        void gcUnusedSessionAssets(sf, this.referencedAssetPathsForSession(sf), this.sessionsRoot)
      }
    }
    if (removed.length > 0) {
      if (this.activeSurfaceId && !this.surfaces.has(this.activeSurfaceId)) {
        const remaining = [...this.surfaces.keys()]
        this.activeSurfaceId = remaining.length > 0 ? remaining[remaining.length - 1] : null
      }
      const seq = ++this.seq
      this.scheduleIndexPersist()
      this.broadcastToElectron({
        type: 'canvas-hub-removed',
        epoch: this.epoch,
        seq,
        removedIds: removed,
        activeSurfaceId: this.activeSurfaceId,
      })
      this.emit({
        type: 'list-changed',
        epoch: this.epoch,
        seq,
        sessionFile: scopeSessionFile ?? null,
        removedIds: removed,
      })
    }
    return removed
  }

  private appendRing(entry: CanvasSequencedPatch): void {
    this.ring.push(entry)
    if (this.ring.length > RING_MAX) {
      this.ring.splice(0, this.ring.length - RING_MAX)
    }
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

  // ── Direct Main-Process AI Tool Execution (`canvas_present`, `canvas_update`, `canvas_read`, `canvas_close`) ──

  async executeToolCall(
    tool: string,
    args: Record<string, unknown>,
    ctx: { sessionFile?: string | null; cwd?: string | null },
  ): Promise<CanvasToolExecutionResult> {
    await this.discoverWorkspaceBoards(ctx.cwd, ctx.sessionFile)

    const textResult = (text: string, isError = false): CanvasToolExecutionResult => ({
      content: [{ type: 'text', text }],
      ...(isError ? { isError: true } : {}),
    })

    try {
      if (tool === 'canvas_present') {
        const id = String(args.id ?? '').trim()
        const title = String(args.title ?? '').trim()
        const kind = String(args.kind ?? '') as CanvasSurfaceKind
        if (!id || !title || !VALID_KINDS.has(kind)) {
          return textResult('canvas_invalid_args: id, title, and a valid kind are required', true)
        }
        const payload = (args.payload && typeof args.payload === 'object' ? args.payload : {}) as CanvasSurfacePayload
        const wantsFocus = args.focus !== false
        const { surface } = this.presentSurface({
          id,
          title,
          subtitle: typeof args.subtitle === 'string' ? args.subtitle : undefined,
          kind,
          payload,
          source: 'ai',
          pinned: Boolean(args.pin),
          sessionFile: ctx.sessionFile ?? null,
          workspaceRoot: ctx.cwd ?? null,
          focus: wantsFocus,
        })
        const boardReport = computeBoardSpatialReport(surface.payload as CanvasBoardPayload)
        return textResult(
          JSON.stringify({
            ok: true,
            id: surface.id,
            kind: surface.kind,
            title: surface.title,
            focused: wantsFocus,
            nodeCount: boardReport.nodeCount,
            edgeCount: boardReport.edgeCount,
            bounds: boardReport.bounds,
            overlaps: boardReport.overlaps,
          }),
        )
      }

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
        const applied = this.applyPatch(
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
          ctx.cwd ?? null,
        )
        if (!applied) {
          return textResult(`canvas_not_found: surface "${id}" does not exist`, true)
        }
        const boardReport = computeBoardSpatialReport(applied.surface.payload as CanvasBoardPayload)
        return textResult(
          JSON.stringify({
            ok: true,
            id: applied.surface.id,
            updatedAt: applied.surface.updatedAt,
            nodeCount: boardReport.nodeCount,
            edgeCount: boardReport.edgeCount,
            strokeCount: boardReport.strokeCount,
            overlaps: boardReport.overlaps,
          }),
        )
      }

      if (tool === 'canvas_read') {
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        const allSessions = args.allSessions === true
        const scoped = this.listForSession(ctx.sessionFile, allSessions)
        const list = id ? scoped.filter((s) => s.id === id) : scoped
        const summary = list.map((s) => {
          const inter = (s.interactionState ?? {}) as Record<string, unknown>
          const runtimeMeta = (inter.nodeRuntimeMeta ?? {}) as Record<string, CanvasNodeRuntimeMeta>
          const viewport = (inter.viewport ?? null) as CanvasBoardViewportState | null
          const selectedNodeIds = Array.isArray(inter.selectedNodeIds) ? (inter.selectedNodeIds as string[]) : []
          const activePlayingNodeId =
            typeof inter.activePlayingNodeId === 'string' ? inter.activePlayingNodeId : null
          const spatial = computeBoardSpatialReport(
            s.payload as CanvasBoardPayload,
            runtimeMeta,
            viewport,
            selectedNodeIds,
            activePlayingNodeId,
          )
          return {
            id: s.id,
            title: s.title,
            kind: s.kind,
            source: s.source,
            pinned: Boolean(s.pinned),
            sessionFile: s.sessionFile ?? null,
            active: s.id === this.activeSurfaceId,
            activePeerCount: this.activePeerCount(s.id),
            spatial,
            interactionState: s.interactionState ?? null,
            updatedAt: s.updatedAt,
          }
        })
        const textPayload = JSON.stringify(
          {
            activeSurfaceId: this.activeSurfaceId,
            scopedSession: allSessions ? 'all' : (ctx.sessionFile ?? null),
            surfaces: summary,
          },
          null,
          2,
        )

        if (args.includeScreenshot === true) {
          const targetId = id || (list.find((s) => s.id === this.activeSurfaceId)?.id ?? list[0]?.id ?? null)
          if (targetId) {
            const shot = await this.captureBoardScreenshot(targetId, ctx.sessionFile, ctx.cwd)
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
          const removed = this.clearNonPinned(ctx.sessionFile ?? null)
          return textResult(JSON.stringify({ ok: true, removed: removed.length }))
        }
        const id = String(args.id ?? '').trim()
        if (!id) return textResult('canvas_invalid_args: provide id or all: true', true)
        const removed = this.removeSurface(id)
        return textResult(JSON.stringify({ ok: removed, id }))
      }

      return textResult(`canvas_unknown_tool: ${tool}`, true)
    } catch (err) {
      return textResult(`canvas_error: ${err instanceof Error ? err.message : String(err)}`, true)
    }
  }
}

export const canvasHub = new CanvasHub()
