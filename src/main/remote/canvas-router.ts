import { randomBytes } from 'node:crypto'
import { nodeRect } from '@shared/canvas-board-engine'
import { sessionFilesEqual } from '@shared/session-file-key'
import type {
  CanvasBoardEdge,
  CanvasBoardNode,
  CanvasBoardPageFrame,
  CanvasBoardPayload,
  CanvasEphemeralStrokeFrame,
  CanvasInkPoint,
  CanvasInkStroke,
  CanvasPatchOp,
  CanvasSurface,
} from '@shared/canvas-types'
import {
  CANVAS_ASSET_MAX_BYTES,
  type CanvasBoardSnapshotWire,
  type CanvasEdgeWire,
  type CanvasEphemeralFrameWire,
  type CanvasNodeWire,
  type CanvasOpenResultWire,
  type CanvasPageFrameWire,
  type CanvasPatchBodyWire,
  type CanvasStrokeWire,
  type CanvasSummaryWire,
  type Cursor,
  type MethodParams,
} from '@shared/remote'
import { canShareCanvasAsset, CanvasUploadRequired, readCanvasBoardAsset, saveCanvasBoardAsset } from '../canvas/canvas-assets'
import { CanvasHub } from '../canvas/canvas-hub'
import { RpcFail } from './errors'
import type { HubClient, SessionHub } from './session-hub'

function toStrokeWire(s: CanvasInkStroke): CanvasStrokeWire {
  return {
    id: s.id,
    tool: s.tool,
    ...(s.brush ? { brush: s.brush } : {}),
    color: s.color || 'ink',
    size: s.size,
    ...(typeof s.opacity === 'number' ? { opacity: s.opacity } : {}),
    ...(s.author ? { author: s.author } : {}),
    ...(s.layer ? { layer: s.layer } : {}),
    ...(typeof s.hasRealPressure === 'boolean' ? { hasRealPressure: s.hasRealPressure } : {}),
    ...(typeof s.straight === 'boolean' ? { straight: s.straight } : {}),
    ...(typeof s.rawInput === 'boolean' ? { rawInput: s.rawInput } : {}),
    points: s.points.map((pt) => [...pt]),
    ...(s.bbox ? { bbox: { ...s.bbox } } : {}),
    ...(typeof s.createdAt === 'number' ? { createdAt: Math.round(s.createdAt) } : {}),
  }
}

function fromStrokeWire(s: CanvasStrokeWire): CanvasInkStroke {
  return {
    id: s.id,
    tool: s.tool,
    ...(s.brush ? { brush: s.brush } : {}),
    color: s.color,
    size: s.size,
    ...(typeof s.opacity === 'number' ? { opacity: s.opacity } : {}),
    ...(s.author ? { author: s.author } : {}),
    ...(s.layer ? { layer: s.layer } : {}),
    ...(typeof s.hasRealPressure === 'boolean' ? { hasRealPressure: s.hasRealPressure } : {}),
    ...(typeof s.straight === 'boolean' ? { straight: s.straight } : {}),
    ...(typeof s.rawInput === 'boolean' ? { rawInput: s.rawInput } : {}),
    points: s.points.map((pt) => [pt[0], pt[1], pt[2] ?? 0.5, ...(pt.length >= 5 ? [pt[3] ?? 0, pt[4] ?? 0] : [])] as CanvasInkPoint),
    ...(s.bbox ? { bbox: { ...s.bbox } } : {}),
    ...(typeof s.createdAt === 'number' ? { createdAt: s.createdAt } : {}),
  }
}

function toNodeWire(n: CanvasBoardNode): CanvasNodeWire {
  const r = nodeRect(n)
  if (n.type === 'review-view') {
    return { id: n.id, type: 'note', x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h),
      locked: true, markdown: 'Local review · desktop only' }
  }
  return {
    id: n.id,
    type: n.type,
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.w),
    h: Math.round(r.h),
    ...(n.title ? { title: n.title } : {}),
    ...(n.caption ? { caption: n.caption } : {}),
    ...(n.tone ? { tone: n.tone } : {}),
    ...(n.groupId ? { groupId: n.groupId } : {}),
    ...(typeof n.locked === 'boolean' ? { locked: n.locked } : {}),
    ...(typeof n.markdown === 'string' ? { markdown: n.markdown } : {}),
    ...(n.noteStyle ? { noteStyle: n.noteStyle } : {}),
    ...(n.diagramFormat ? { diagramFormat: n.diagramFormat } : {}),
    ...(typeof n.code === 'string' ? { code: n.code } : {}),
    ...(n.filePath ? { filePath: n.filePath } : {}),
    ...(n.src ? { src: n.src } : {}),
    ...(n.alt ? { alt: n.alt } : {}),
    ...(n.imageMode ? { imageMode: n.imageMode } : {}),
    ...(n.compareFilePath ? { compareFilePath: n.compareFilePath } : {}),
    ...(n.compareSrc ? { compareSrc: n.compareSrc } : {}),
    ...(n.leftLabel ? { leftLabel: n.leftLabel } : {}),
    ...(n.rightLabel ? { rightLabel: n.rightLabel } : {}),
    ...(Array.isArray(n.strokes) && n.strokes.length > 0 ? { strokes: n.strokes.map(toStrokeWire) } : {}),
  }
}

function fromNodeWire(n: CanvasNodeWire): CanvasBoardNode {
  return {
    id: n.id,
    type: n.type,
    x: n.x,
    y: n.y,
    w: n.w,
    h: n.h,
    ...(n.title ? { title: n.title } : {}),
    ...(n.caption ? { caption: n.caption } : {}),
    ...(n.tone ? { tone: n.tone } : {}),
    ...(n.groupId ? { groupId: n.groupId } : {}),
    ...(typeof n.locked === 'boolean' ? { locked: n.locked } : {}),
    ...(typeof n.markdown === 'string' ? { markdown: n.markdown } : {}),
    ...(n.noteStyle ? { noteStyle: n.noteStyle } : {}),
    ...(n.diagramFormat ? { diagramFormat: n.diagramFormat } : {}),
    ...(typeof n.code === 'string' ? { code: n.code } : {}),
    ...(n.filePath ? { filePath: n.filePath } : {}),
    ...(n.src ? { src: n.src } : {}),
    ...(n.alt ? { alt: n.alt } : {}),
    ...(n.imageMode ? { imageMode: n.imageMode } : {}),
    ...(n.compareFilePath ? { compareFilePath: n.compareFilePath } : {}),
    ...(n.compareSrc ? { compareSrc: n.compareSrc } : {}),
    ...(n.leftLabel ? { leftLabel: n.leftLabel } : {}),
    ...(n.rightLabel ? { rightLabel: n.rightLabel } : {}),
    ...(n.strokes ? { strokes: n.strokes.map(fromStrokeWire) } : {}),
  }
}

function toEdgeWire(e: CanvasBoardEdge): CanvasEdgeWire {
  return {
    id: e.id,
    from: e.from,
    to: e.to,
    ...(e.label ? { label: e.label } : {}),
    ...(e.style ? { style: e.style } : {}),
    ...(e.arrow ? { arrow: e.arrow } : {}),
    ...(e.tone ? { tone: e.tone } : {}),
  }
}

function toPageWire(p: CanvasBoardPageFrame): CanvasPageFrameWire {
  return {
    id: p.id,
    index: Math.max(0, Math.round(p.index)),
    ...(p.title ? { title: p.title } : {}),
    ...(p.preset ? { preset: p.preset } : {}),
    x: Math.round(p.x),
    y: Math.round(p.y),
    w: Math.max(1, Math.round(p.w)),
    h: Math.max(1, Math.round(p.h)),
    ...(p.backgroundFilePath ? { backgroundFilePath: p.backgroundFilePath } : {}),
    ...(typeof p.invertInDark === 'boolean' ? { invertInDark: p.invertInDark } : {}),
  }
}

function toBoardSnapshotWire(surface: CanvasSurface): CanvasBoardSnapshotWire {
  const bp = surface.payload as CanvasBoardPayload
  return {
    id: surface.id,
    ...(surface.library && surface.library.version > 1 && { version: surface.library.version }),
    title: surface.title,
    ...(surface.subtitle ? { subtitle: surface.subtitle } : {}),
    source: surface.source,
    pinned: Boolean(surface.pinned),
    layout: bp.layout ?? 'free',
    nodes: (bp.nodes ?? []).map(toNodeWire),
    edges: (bp.edges ?? []).map(toEdgeWire),
    strokes: (bp.strokes ?? []).map(toStrokeWire),
    ...(Array.isArray(bp.pages) && bp.pages.length > 0 ? { pages: bp.pages.map(toPageWire) } : {}),
    ...(bp.background ? { background: { ...bp.background } } : {}),
    ...(typeof bp.hideGradingLayer === 'boolean' ? { hideGradingLayer: bp.hideGradingLayer } : {}),
    ...(bp.expandedNodeId ? { expandedNodeId: bp.expandedNodeId } : {}),
    ...(bp.filePath ? { filePath: bp.filePath } : {}),
    updatedAt: Math.round(surface.updatedAt),
  }
}

function toPatchWire(patch: CanvasPatchOp): CanvasPatchBodyWire {
  return {
    ...(patch.opId ? { opId: patch.opId } : {}),
    ...(patch.actor ? { actor: patch.actor } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.upsertNodes ? { upsertNodes: patch.upsertNodes.map(toNodeWire) } : {}),
    ...(patch.removeNodeIds ? { removeNodeIds: [...patch.removeNodeIds] } : {}),
    ...(patch.upsertEdges ? { upsertEdges: patch.upsertEdges.map(toEdgeWire) } : {}),
    ...(patch.removeEdgeIds ? { removeEdgeIds: [...patch.removeEdgeIds] } : {}),
    ...(patch.upsertStrokes ? { upsertStrokes: patch.upsertStrokes.map(toStrokeWire) } : {}),
    ...(patch.removeStrokeIds ? { removeStrokeIds: [...patch.removeStrokeIds] } : {}),
    ...(patch.clearAuthorStrokes ? { clearAuthorStrokes: patch.clearAuthorStrokes } : {}),
    ...(patch.replaceStrokes ? { replaceStrokes: patch.replaceStrokes.map(toStrokeWire) } : {}),
    ...(patch.upsertPages ? { upsertPages: patch.upsertPages.map(toPageWire) } : {}),
    ...(patch.removePageIds ? { removePageIds: [...patch.removePageIds] } : {}),
    ...(patch.background ? { background: { ...patch.background } } : {}),
    ...(patch.hideGradingLayer !== undefined ? { hideGradingLayer: patch.hideGradingLayer } : {}),
    ...(patch.expandedNodeId ? { expandedNodeId: patch.expandedNodeId } : {}),
    ...(patch.focus !== undefined ? { focus: patch.focus } : {}),
  }
}

function fromPatchWire(patch: CanvasPatchBodyWire): CanvasPatchOp {
  return {
    ...(patch.opId ? { opId: patch.opId } : {}),
    actor: patch.actor ?? 'mobile',
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.upsertNodes ? { upsertNodes: patch.upsertNodes.map(fromNodeWire) } : {}),
    ...(patch.removeNodeIds ? { removeNodeIds: [...patch.removeNodeIds] } : {}),
    ...(patch.upsertEdges ? { upsertEdges: [...patch.upsertEdges] } : {}),
    ...(patch.removeEdgeIds ? { removeEdgeIds: [...patch.removeEdgeIds] } : {}),
    ...(patch.upsertStrokes ? { upsertStrokes: patch.upsertStrokes.map(fromStrokeWire) } : {}),
    ...(patch.removeStrokeIds ? { removeStrokeIds: [...patch.removeStrokeIds] } : {}),
    ...(patch.clearAuthorStrokes ? { clearAuthorStrokes: patch.clearAuthorStrokes } : {}),
    ...(patch.replaceStrokes ? { replaceStrokes: patch.replaceStrokes.map(fromStrokeWire) } : {}),
    ...(patch.upsertPages ? { upsertPages: [...patch.upsertPages] } : {}),
    ...(patch.removePageIds ? { removePageIds: [...patch.removePageIds] } : {}),
    ...(patch.background ? { background: { ...patch.background } } : {}),
    ...(patch.hideGradingLayer !== undefined ? { hideGradingLayer: patch.hideGradingLayer } : {}),
    ...(patch.expandedNodeId !== undefined ? { expandedNodeId: patch.expandedNodeId } : {}),
    ...(patch.focus !== undefined ? { focus: patch.focus } : {}),
  }
}

function rethrowCanvasError(error: unknown): never {
  if (error instanceof CanvasUploadRequired) throw new RpcFail('conflict', error.message)
  throw error
}

type PendingWatch = { sessionKey: string; boardId?: string }

export class RemoteCanvasRouter {
  private readonly watchersByBoard = new Map<string, Set<HubClient>>()
  private readonly listSubscribers = new Map<HubClient, string>()
  private readonly pending = new Map<HubClient, Set<PendingWatch>>()
  private readonly unsubHub: () => void
  private readonly fallbackAssetsDir?: string
  private readonly sessionsRoot?: string
  private currentPatchOriginClientId: string | null = null

  constructor(
    readonly hub: CanvasHub,
    private readonly sessionHub: SessionHub,
    opts: { fallbackAssetsDir?: string; sessionsRoot?: string } = {},
  ) {
    this.fallbackAssetsDir = opts.fallbackAssetsDir
    this.sessionsRoot = opts.sessionsRoot ?? hub.sessionsRoot
    this.unsubHub = hub.subscribe((ev) => {
      if (ev.type === 'patch') {
        if (this.hub.isLocalReview(ev.boardId)) return
        const subs = this.watchersByBoard.get(ev.boardId)
        if (!subs || subs.size === 0) return
        const payload = {
          epoch: ev.epoch,
          seq: ev.seq,
          boardId: ev.boardId,
          updatedAt: Math.round(ev.surface.updatedAt),
          activePeerCount: ev.activePeerCount,
          patch: toPatchWire(ev.patch),
          ...(ev.snapshot ? { board: toBoardSnapshotWire(ev.surface) } : {}),
        }
        for (const client of subs) {
          if (client.id === this.currentPatchOriginClientId ||
              !this.hub.isBoardAccessibleBySession(ev.boardId, this.listSubscribers.get(client))) continue
          client.sendEvent('canvas.patch', payload)
        }
      } else if (ev.type === 'list-changed') {
        for (const [client, subscribedSessionFile] of this.listSubscribers) {
          if (ev.sessionFile && subscribedSessionFile && !sessionFilesEqual(ev.sessionFile, subscribedSessionFile)) {
            continue
          }
          client.sendEvent('canvas.listChanged', {
            epoch: ev.epoch,
            seq: ev.seq,
            ...(ev.sessionFile ? { sessionKey: ev.sessionFile } : {}),
            ...(ev.removedIds && ev.removedIds.length > 0 ? { removedIds: ev.removedIds } : {}),
          })
        }
      } else if (ev.type === 'ephemeral') {
        if (this.hub.isLocalReview(ev.frame.boardId)) return
        const subs = this.watchersByBoard.get(ev.frame.boardId)
        if (!subs || subs.size === 0) return
        const frameWire: CanvasEphemeralFrameWire = {
          boardId: ev.frame.boardId,
          actorId: ev.frame.actorId,
          strokeId: ev.frame.strokeId,
          tool: ev.frame.tool,
          ...(ev.frame.brush ? { brush: ev.frame.brush } : {}),
          color: ev.frame.color,
          size: ev.frame.size,
          ...(typeof ev.frame.opacity === 'number' ? { opacity: ev.frame.opacity } : {}),
          ...(ev.frame.author ? { author: ev.frame.author } : {}),
          ...(ev.frame.layer ? { layer: ev.frame.layer } : {}),
          ...(typeof ev.frame.straight === 'boolean' ? { straight: ev.frame.straight } : {}),
          points: ev.frame.points.map((pt) => [...pt]),
          ...(typeof ev.frame.ended === 'boolean' ? { ended: ev.frame.ended } : {}),
          at: Math.round(ev.frame.at),
        }
        for (const client of subs) {
          if (client.id === ev.frame.actorId ||
              !this.hub.isBoardAccessibleBySession(ev.frame.boardId, this.listSubscribers.get(client))) continue
          client.sendEvent('canvas.ephemeral', frameWire)
        }
      } else if (ev.type === 'capture-request') {
        const subs = this.watchersByBoard.get(ev.boardId)
        if (!subs || subs.size === 0) return
        const first = [...subs].find(c => this.hub.isBoardAccessibleBySession(ev.boardId, this.listSubscribers.get(c)))
        if (first) {
          first.sendEvent('canvas.captureRequest', {
            requestId: ev.requestId,
            boardId: ev.boardId,
          })
        }
      }
    })
  }

  dispose(): void {
    this.unsubHub()
    this.watchersByBoard.clear()
    this.listSubscribers.clear()
    this.pending.clear()
  }

  detach(client: HubClient): void {
    this.hub.forgetRemoteEdits(client.id)
    this.unwatch(client)
  }

  /** Discovery and saving can outlive a tab. Return the RPC result but never reattach a
   * departed peer or replace the session they subscribed to while waiting for disk. */
  private async resolveWatch<T>(
    client: HubClient, sessionKey: string, boardId: string | undefined, read: () => Promise<T>,
  ): Promise<[T, boolean]> {
    const pending = this.pending.get(client) ?? new Set<PendingWatch>()
    this.pending.set(client, pending)
    for (const old of pending) {
      if (!sessionFilesEqual(old.sessionKey, sessionKey)) pending.delete(old)
    }
    const ticket = { sessionKey, boardId }
    pending.add(ticket)
    try {
      const value = await read()
      return [value, this.pending.get(client) === pending && pending.has(ticket)]
    } finally {
      pending.delete(ticket)
      if (!pending.size && this.pending.get(client) === pending) this.pending.delete(client)
    }
  }

  private watch(client: HubClient, sessionFile: string, boardId?: string): void {
    const previous = this.listSubscribers.get(client)
    if (previous && !sessionFilesEqual(previous, sessionFile)) {
      for (const [id, peers] of this.watchersByBoard) {
        if (peers.has(client) && !this.hub.isBoardAccessibleBySession(id, sessionFile)) this.dropBoard(client, id)
      }
    }
    this.listSubscribers.set(client, sessionFile)
    if (!boardId) return
    const peers = this.watchersByBoard.get(boardId) ?? new Set<HubClient>()
    this.watchersByBoard.set(boardId, peers)
    peers.add(client)
    this.hub.watchBoard(client.id, boardId)
  }

  private async discover(sessionKey: string): Promise<string> {
    const { entry, projectId } = await this.sessionHub.authorize(sessionKey)
    await this.hub.discoverWorkspaceBoards(projectId, entry.sessionFile)
    return entry.sessionFile
  }

  async list(
    client: HubClient,
    sessionKey: string,
    allSessions = false,
  ): Promise<{ epoch: string; seq: number; activeBoardId?: string; boards: CanvasSummaryWire[] }> {
    const [sessionFile, current] = await this.resolveWatch(client, sessionKey, undefined, () => this.discover(sessionKey))
    if (current) this.watch(client, sessionFile)

    const snap = this.hub.getSnapshot()
    const visible = this.hub.listForSession(sessionFile, allSessions).filter(s => !this.hub.isLocalReview(s.id))
    const boards: CanvasSummaryWire[] = visible.map((s) => {
      const bp = s.payload as CanvasBoardPayload
      return {
        id: s.id,
        ...(s.library && s.library.version > 1 && { version: s.library.version }),
        title: s.title,
        ...(s.subtitle ? { subtitle: s.subtitle } : {}),
        source: s.source,
        pinned: Boolean(s.pinned),
        nodeCount: bp.nodes?.length ?? 0,
        strokeCount: bp.strokes?.length ?? 0,
        pageCount: bp.pages?.length ?? 0,
        activePeerCount: this.hub.activePeerCount(s.id),
        updatedAt: Math.round(s.updatedAt),
        ...(bp.filePath ? { filePath: bp.filePath } : {}),
      }
    })
    const active =
      snap.activeSurfaceId && boards.some((b) => b.id === snap.activeSurfaceId)
        ? snap.activeSurfaceId
        : boards[0]?.id

    return {
      epoch: snap.epoch,
      seq: snap.seq,
      ...(active ? { activeBoardId: active } : {}),
      boards,
    }
  }

  async open(
    client: HubClient,
    sessionKey: string,
    boardId: string,
    cursor?: Cursor,
  ): Promise<CanvasOpenResultWire> {
    const [sessionFile, current] = await this.resolveWatch(client, sessionKey, boardId, () => this.discover(sessionKey))
    if (!this.hub.isBoardAccessibleBySession(boardId, sessionFile)) {
      throw new RpcFail('not_found', `board "${boardId}" not found`)
    }

    if (this.hub.isLocalReview(boardId)) throw new RpcFail('not_found', 'Local board')
    const opened = this.hub.openBoard(boardId, cursor ?? null)
    if (!opened) throw new RpcFail('not_found', `board "${boardId}" not found`)
    if (current) this.watch(client, sessionFile, boardId)

    if (opened.kind === 'replay') {
      return {
        boardId: opened.boardId,
        epoch: opened.epoch,
        seq: opened.seq,
        kind: 'replay',
        patches: (opened.patches ?? []).map((item) => ({
          seq: item.seq,
          updatedAt: Math.round(item.updatedAt),
          patch: toPatchWire(item.patch),
        })),
        activePeerCount: this.hub.activePeerCount(boardId),
      }
    }

    return {
      boardId: opened.boardId,
      epoch: opened.epoch,
      seq: opened.seq,
      kind: 'snapshot',
      ...(opened.resync ? { resync: opened.resync } : {}),
      ...(opened.surface ? { board: toBoardSnapshotWire(opened.surface) } : {}),
      activePeerCount: this.hub.activePeerCount(boardId),
    }
  }

  private dropBoard(client: HubClient, boardId: string): void {
    const peers = this.watchersByBoard.get(boardId)
    if (!peers?.delete(client)) return
    if (peers.size === 0) this.watchersByBoard.delete(boardId)
    this.hub.unwatchBoard(client.id, boardId)
  }

  unwatch(client: HubClient, boardId?: string): void {
    if (boardId) {
      const pending = this.pending.get(client)
      if (pending) for (const ticket of pending) if (ticket.boardId === boardId) pending.delete(ticket)
      this.dropBoard(client, boardId)
      return
    }
    this.pending.delete(client)
    this.listSubscribers.delete(client)
    for (const id of this.watchersByBoard.keys()) this.dropBoard(client, id)
  }

  async create(
    client: HubClient, params: MethodParams<'canvas.create'>,
  ): Promise<{ epoch: string; seq: number; board: CanvasBoardSnapshotWire }> {
    const save = () => this.createBoard(params)
    const [created, current] = params.watch === false
      ? [await save(), false] as const
      : await this.resolveWatch(client, params.sessionKey, params.boardId, save)
    const { sessionFile, surface, seq } = created
    if (current) this.watch(client, sessionFile, surface.id)
    return { epoch: this.hub.epoch, seq, board: toBoardSnapshotWire(surface) }
  }

  private async createBoard(params: MethodParams<'canvas.create'>) {
    const { entry, projectId } = await this.sessionHub.authorize(params.sessionKey)
    const id = params.boardId?.trim() || `board-${randomBytes(4).toString('hex')}`
    await this.hub.ensureHydrated()
    if (this.hub.hasBoardId(id)) throw new RpcFail('bad_request', 'Board id unavailable')
    const payload: CanvasBoardPayload = {
      layout: 'free',
      nodes: (params.nodes ?? []).map(fromNodeWire),
      edges: [],
      strokes: (params.strokes ?? []).map(fromStrokeWire),
      ...(params.pages && params.pages.length > 0 ? { pages: params.pages } : {}),
      ...(params.background ? { background: params.background } : {}),
    }
    const { surface, seq } = await this.hub.createSurface({
      id,
      title: params.title,
      subtitle: params.subtitle,
      kind: 'board',
      payload,
      source: 'user',
      pinned: Boolean(params.pinned),
      sessionFile: entry.sessionFile,
      workspaceRoot: projectId,
      focus: params.watch !== false,
    }, { shared: true }).catch(rethrowCanvasError)

    return { sessionFile: entry.sessionFile, surface, seq }
  }

  async patch(
    client: HubClient,
    sessionKey: string,
    boardId: string,
    patchBody: CanvasPatchBodyWire,
  ): Promise<{ epoch: string; seq: number; updatedAt: number; duplicate?: boolean }> {
    const { entry, projectId } = await this.sessionHub.authorize(sessionKey)
    if (!this.hub.isBoardAccessibleBySession(boardId, entry.sessionFile)) {
      throw new RpcFail('not_found', `board "${boardId}" not found`)
    }
    if (this.hub.isLocalReview(boardId)) {
      throw new RpcFail('not_found', 'Local review is read-only on this device')
    }
    this.currentPatchOriginClientId = client.id
    let applied: ReturnType<CanvasHub['applyPatch']>
    try {
      applied = this.hub.applyPatch(boardId, fromPatchWire(patchBody), projectId, false, { clientId: client.id })
    } catch (error) {
      rethrowCanvasError(error)
    } finally {
      this.currentPatchOriginClientId = null
    }
    if (!applied) throw new RpcFail('not_found', `board "${boardId}" not found`)
    return {
      epoch: this.hub.epoch,
      seq: applied.seq,
      updatedAt: Math.round(applied.surface.updatedAt),
      ...(applied.duplicate ? { duplicate: true } : {}),
    }
  }

  async close(
    sessionKey: string,
    boardId?: string,
    clearNonPinned?: boolean,
  ): Promise<{ removed: string[] }> {
    const { entry } = await this.sessionHub.authorize(sessionKey)
    if (clearNonPinned) {
      return { removed: await this.hub.clearNonPinned(entry.sessionFile, 'shared') }
    }
    if (!boardId) throw new RpcFail('bad_request', 'provide boardId or clearNonPinned: true')
    if (!this.hub.isBoardAccessibleBySession(boardId, entry.sessionFile)) {
      throw new RpcFail('not_found', `board "${boardId}" not found`)
    }
    if (this.hub.isLocalReview(boardId)) throw new RpcFail('not_found', 'Local board')
    const ok = await this.hub.removeSurface(boardId)
    return { removed: ok ? [boardId] : [] }
  }

  async uploadAsset(
    sessionKey: string,
    name: string,
    mime: string,
    dataBase64: string,
  ): Promise<{ assetPath: string; sha256: string; size: number; mime: string }> {
    const { entry, projectId } = await this.sessionHub.authorize(sessionKey)
    const bytes = Buffer.from(dataBase64, 'base64')
    if (!bytes.length) throw new RpcFail('bad_request', 'empty asset')
    if (bytes.length > CANVAS_ASSET_MAX_BYTES) throw new RpcFail('bad_request', 'asset exceeds 16 MB limit')
    const saved = await saveCanvasBoardAsset({
      bytes,
      mime,
      name,
      sessionFile: entry.sessionFile,
      workspaceRoot: projectId,
      sessionsRoot: this.sessionsRoot,
      fallbackAssetsDir: this.fallbackAssetsDir,
      sharedUpload: true,
    })
    return {
      assetPath: saved.assetPath,
      sha256: saved.sha256,
      size: saved.size,
      mime: saved.mime,
    }
  }

  async getAsset(sessionKey: string, filePath: string): Promise<{ mime: string; data: string }> {
    const { entry, projectId } = await this.sessionHub.authorize(sessionKey)
    const referenced = this.hub.referencedAssetPathsForSession(entry.sessionFile)
    const loaded = await readCanvasBoardAsset({
      filePath,
      sessionFile: entry.sessionFile,
      workspaceRoot: projectId,
      referencedPaths: referenced,
      sharedOnly: true,
      sessionsRoot: this.sessionsRoot,
    })
    if (!loaded || !canShareCanvasAsset(filePath, entry.sessionFile,
      this.hub.referencedAssetPathsForSession(entry.sessionFile), this.sessionsRoot)) {
      throw new RpcFail('not_found', 'canvas asset not found or unauthorized')
    }
    const { prepareSharedCanvasAssetBytes } = await import('../canvas/canvas-assets')
    const prepared = await prepareSharedCanvasAssetBytes(loaded, CANVAS_ASSET_MAX_BYTES).catch(() => null)
    if (!prepared) throw new RpcFail('bad_request', 'asset exceeds 16 MB limit')
    return {
      mime: prepared.mime,
      data: Buffer.from(prepared.bytes).toString('base64'),
    }
  }

  publishEphemeral(client: HubClient, frame: CanvasEphemeralFrameWire): boolean {
    const set = this.watchersByBoard.get(frame.boardId)
    if (!set?.has(client) || this.hub.isLocalReview(frame.boardId)) return false
    const internal: CanvasEphemeralStrokeFrame = {
      boardId: frame.boardId,
      actorId: client.id,
      strokeId: frame.strokeId,
      tool: frame.tool,
      ...(frame.brush ? { brush: frame.brush } : {}),
      color: frame.color,
      size: frame.size,
      opacity: frame.opacity,
      author: frame.author,
      layer: frame.layer,
      ...(typeof frame.straight === 'boolean' ? { straight: frame.straight } : {}),
      points: frame.points.map((pt) => [pt[0], pt[1], pt[2] ?? 0.5] as CanvasInkPoint),
      ended: frame.ended,
      at: frame.at,
    }
    this.hub.publishEphemeralStroke(internal)
    return true
  }

  respondCapture(requestId: string, mime?: string, data?: string): boolean {
    if (data && mime) {
      this.hub.resolveCaptureRequest(requestId, { data, mimeType: mime })
      return true
    }
    this.hub.resolveCaptureRequest(requestId, null)
    return false
  }
}
