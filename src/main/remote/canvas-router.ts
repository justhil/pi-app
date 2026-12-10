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
} from '@shared/remote'
import { readCanvasBoardAsset, saveCanvasBoardAsset } from '../canvas/canvas-assets'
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

export class RemoteCanvasRouter {
  private readonly watchersByBoard = new Map<string, Set<HubClient>>()
  private readonly listSubscribers = new Map<HubClient, string>()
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
    this.sessionsRoot = opts.sessionsRoot
    this.unsubHub = hub.subscribe((ev) => {
      if (ev.type === 'patch') {
        const subs = this.watchersByBoard.get(ev.boardId)
        if (!subs || subs.size === 0) return
        const payload = {
          epoch: ev.epoch,
          seq: ev.seq,
          boardId: ev.boardId,
          updatedAt: Math.round(ev.surface.updatedAt),
          activePeerCount: ev.activePeerCount,
          patch: toPatchWire(ev.patch),
          ...(ev.patch.payloadPatch || ev.patch.autoLayout ? { board: toBoardSnapshotWire(ev.surface) } : {}),
        }
        for (const client of subs) {
          if (client.id === this.currentPatchOriginClientId) continue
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
          if (client.id === ev.frame.actorId) continue
          client.sendEvent('canvas.ephemeral', frameWire)
        }
      } else if (ev.type === 'capture-request') {
        const subs = this.watchersByBoard.get(ev.boardId)
        if (!subs || subs.size === 0) return
        const first = subs.values().next().value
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
  }

  detach(client: HubClient): void {
    this.listSubscribers.delete(client)
    for (const [boardId, set] of this.watchersByBoard) {
      if (set.delete(client)) {
        if (set.size === 0) this.watchersByBoard.delete(boardId)
        this.hub.unwatchBoard(client.id, boardId)
      }
    }
  }

  async list(
    client: HubClient,
    sessionKey: string,
    allSessions = false,
  ): Promise<{ epoch: string; seq: number; activeBoardId?: string; boards: CanvasSummaryWire[] }> {
    const { entry, projectId } = await this.sessionHub.authorize(sessionKey)
    await this.hub.discoverWorkspaceBoards(projectId, entry.sessionFile)
    this.listSubscribers.set(client, entry.sessionFile)

    const snap = this.hub.getSnapshot()
    const visible = this.hub.listForSession(entry.sessionFile, allSessions)
    const boards: CanvasSummaryWire[] = visible.map((s) => {
      const bp = s.payload as CanvasBoardPayload
      return {
        id: s.id,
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
    const { entry, projectId } = await this.sessionHub.authorize(sessionKey)
    await this.hub.discoverWorkspaceBoards(projectId, entry.sessionFile)
    if (!this.hub.isBoardAccessibleBySession(boardId, entry.sessionFile)) {
      throw new RpcFail('not_found', `board "${boardId}" not found`)
    }

    let set = this.watchersByBoard.get(boardId)
    if (!set) {
      set = new Set()
      this.watchersByBoard.set(boardId, set)
    }
    set.add(client)
    this.listSubscribers.set(client, entry.sessionFile)
    this.hub.watchBoard(client.id, boardId)

    const opened = this.hub.openBoard(boardId, cursor ?? null)
    if (!opened) {
      set.delete(client)
      this.hub.unwatchBoard(client.id, boardId)
      throw new RpcFail('not_found', `board "${boardId}" not found`)
    }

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

  unwatch(client: HubClient, boardId?: string): void {
    if (boardId) {
      const set = this.watchersByBoard.get(boardId)
      if (set?.delete(client) && set.size === 0) {
        this.watchersByBoard.delete(boardId)
      }
      this.hub.unwatchBoard(client.id, boardId)
      return
    }
    for (const [bid, set] of this.watchersByBoard) {
      if (set.delete(client)) {
        if (set.size === 0) this.watchersByBoard.delete(bid)
        this.hub.unwatchBoard(client.id, bid)
      }
    }
  }

  async create(
    client: HubClient,
    params: {
      sessionKey: string
      boardId?: string
      title: string
      subtitle?: string
      pinned?: boolean
      background?: CanvasBoardPayload['background']
      nodes?: CanvasNodeWire[]
      pages?: CanvasPageFrameWire[]
      strokes?: CanvasStrokeWire[]
    },
  ): Promise<{ epoch: string; seq: number; board: CanvasBoardSnapshotWire }> {
    const { entry, projectId } = await this.sessionHub.authorize(params.sessionKey)
    const id = params.boardId?.trim() || `board-${randomBytes(4).toString('hex')}`
    const payload: CanvasBoardPayload = {
      layout: 'free',
      nodes: (params.nodes ?? []).map(fromNodeWire),
      edges: [],
      strokes: (params.strokes ?? []).map(fromStrokeWire),
      ...(params.pages && params.pages.length > 0 ? { pages: params.pages } : {}),
      ...(params.background ? { background: params.background } : {}),
    }
    const { surface, seq } = this.hub.presentSurface({
      id,
      title: params.title,
      subtitle: params.subtitle,
      kind: 'board',
      payload,
      source: 'user',
      pinned: Boolean(params.pinned),
      sessionFile: entry.sessionFile,
      workspaceRoot: projectId,
      focus: true,
    })

    // Auto-watch for the creator
    let set = this.watchersByBoard.get(surface.id)
    if (!set) {
      set = new Set()
      this.watchersByBoard.set(surface.id, set)
    }
    set.add(client)
    this.listSubscribers.set(client, entry.sessionFile)
    this.hub.watchBoard(client.id, surface.id)

    return {
      epoch: this.hub.epoch,
      seq,
      board: toBoardSnapshotWire(surface),
    }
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
    this.currentPatchOriginClientId = client.id
    let applied: ReturnType<CanvasHub['applyPatch']>
    try {
      applied = this.hub.applyPatch(boardId, fromPatchWire(patchBody), projectId)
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
      return { removed: this.hub.clearNonPinned(entry.sessionFile) }
    }
    if (!boardId) throw new RpcFail('bad_request', 'provide boardId or clearNonPinned: true')
    if (!this.hub.isBoardAccessibleBySession(boardId, entry.sessionFile)) {
      throw new RpcFail('not_found', `board "${boardId}" not found`)
    }
    const ok = this.hub.removeSurface(boardId)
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
      sessionsRoot: this.sessionsRoot,
    })
    if (!loaded) throw new RpcFail('not_found', 'canvas asset not found or unauthorized')
    return {
      mime: loaded.mime,
      data: Buffer.from(loaded.bytes).toString('base64'),
    }
  }

  publishEphemeral(client: HubClient, frame: CanvasEphemeralFrameWire): boolean {
    const set = this.watchersByBoard.get(frame.boardId)
    if (!set?.has(client)) return false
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
