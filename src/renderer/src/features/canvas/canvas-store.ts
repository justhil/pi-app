import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createCoalescedJSONStorage } from '@renderer/lib/coalesced-persist-storage'
import type {
  CanvasAdbFrameEvent,
  CanvasAdbStatusEvent,
  CanvasBoardBackground,
  CanvasBoardEdge,
  CanvasBoardLayout,
  CanvasBoardNode,
  CanvasBoardPageFrame,
  CanvasBoardPayload,
  CanvasBoardViewportState,
  CanvasDelegationPayload,
  CanvasDevicePayload,
  CanvasDiagramPayload,
  CanvasEphemeralStrokeFrame,
  CanvasHtmlPayload,
  CanvasHubPatchBroadcastEvent,
  CanvasHubStateSyncEvent,
  CanvasHubSurfaceRemovedEvent,
  CanvasImagePayload,
  CanvasInkStroke,
  CanvasMarkdownPayload,
  CanvasMediaPayload,
  CanvasNodeRuntimeMeta,
  CanvasOverlayMarker,
  CanvasPatchActor,
  CanvasPopoutSyncEvent,
  CanvasSurface,
  CanvasSurfaceKind,
  CanvasSurfacePayload,
  CanvasToolCallEvent,
  CanvasUiBlockPayload,
} from '@shared/canvas-types'
import { ipcClient } from '@renderer/lib/ipc-client'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { useUIStore } from '@renderer/stores/ui-store'
import type { UIState } from '@renderer/stores/ui-store-types'
import { isDraftSessionKey } from '@renderer/stores/session-state'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import {
  applyBoardPatch,
  computeBoardSpatialReport,
  DEFAULT_NODE_SIZE,
  normalizeBoardPayload,
} from './board-layout'
import { inferMediaKindFromPath } from './media-playback'

export type CanvasLayoutMode = 'single' | 'grid'

export interface PresentSurfaceInput {
  id: string
  title: string
  subtitle?: string
  kind: CanvasSurfaceKind
  payload: CanvasSurfacePayload
  source?: 'ai' | 'user'
  pinned?: boolean
  sessionFile?: string | null
  badge?: string
  focus?: boolean
}

export interface UpdateSurfaceInput {
  opId?: string
  actor?: CanvasPatchActor
  title?: string
  subtitle?: string
  pinned?: boolean
  payloadPatch?: Record<string, unknown>
  mergeMode?: 'shallow' | 'deep'
  upsertNodes?: CanvasBoardNode[]
  removeNodeIds?: string[]
  upsertEdges?: CanvasBoardEdge[]
  removeEdgeIds?: string[]
  upsertStrokes?: CanvasInkStroke[]
  removeStrokeIds?: string[]
  clearAuthorStrokes?: 'ai' | 'user' | 'all'
  replaceStrokes?: CanvasInkStroke[]
  upsertPages?: CanvasBoardPageFrame[]
  removePageIds?: string[]
  background?: CanvasBoardBackground
  hideGradingLayer?: boolean
  filePath?: string
  expandedNodeId?: string | null
  autoLayout?: Exclude<CanvasBoardLayout, 'free'>
  focusNodeId?: string
  appendMarkers?: CanvasOverlayMarker[]
  clearMarkers?: boolean
  focus?: boolean
}

export interface CanvasAiRunState {
  running: boolean
  lastReplyPreview?: string
  updatedAt?: number
}

interface CanvasState {
  surfaces: CanvasSurface[]
  activeSurfaceId: string | null
  activeSurfaceIdBySession: Record<string, string>
  layoutMode: CanvasLayoutMode
  showAllSessions: boolean
  protocolDrawerOpen: boolean
  popoutOpen: boolean
  popoutAlwaysOnTop: boolean
  mirroredWorkspaceRoot: string | null
  mirroredSessionFile: string | null
  mirroredAiRunState: CanvasAiRunState
  activePeersByBoard: Record<string, number>
  ephemeralStrokesByBoard: Record<string, Record<string, CanvasEphemeralStrokeFrame>>

  presentSurface: (input: PresentSurfaceInput) => CanvasSurface
  updateSurface: (id: string, patch: UpdateSurfaceInput) => CanvasSurface | null
  removeSurface: (id: string) => boolean
  clearNonPinned: (scopeSessionFile?: string | null) => number
  selectSurface: (id: string) => void
  restoreSessionActiveSurface: (sessionFile: string | null | undefined) => void
  rebindSessionSurfaces: (fromSessionFile: string | null | undefined, toSessionFile: string) => void
  togglePinSurface: (id: string) => void
  setLayoutMode: (mode: CanvasLayoutMode) => void
  setShowAllSessions: (showAll: boolean) => void
  setProtocolDrawerOpen: (open: boolean) => void
  setPopoutState: (open: boolean, alwaysOnTop: boolean) => void
  applyPopoutSync: (event: CanvasPopoutSyncEvent) => void
  applyHubState: (event: Pick<CanvasHubStateSyncEvent, 'surfaces' | 'activeSurfaceId' | 'activePeersByBoard'>) => void
  applyHubPatch: (event: CanvasHubPatchBroadcastEvent, revealOnFocus?: boolean) => void
  applyHubRemoved: (event: CanvasHubSurfaceRemovedEvent) => void
  applyHubEphemeral: (frame: CanvasEphemeralStrokeFrame) => void
  recordInteraction: (id: string, patch: Record<string, unknown>) => void
  applyAdbFrame: (event: CanvasAdbFrameEvent) => void
  applyAdbStatus: (event: CanvasAdbStatusEvent) => void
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

const MAX_PERSISTED_SURFACES = 24
const MAX_PERSISTED_DATA_URL_CHARS = 96_000

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

export function deepMergeRecord(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  if (depth >= 8) return { ...base, ...patch }
  const out: Record<string, unknown> = { ...base }
  for (const [key, val] of Object.entries(patch)) {
    const prev = out[key]
    if (isPlainRecord(prev) && isPlainRecord(val)) {
      out[key] = deepMergeRecord(prev, val, depth + 1)
    } else {
      out[key] = val
    }
  }
  return out
}

function upsertOverlayMarkers(
  existing: CanvasOverlayMarker[] | undefined,
  incoming: CanvasOverlayMarker[],
): CanvasOverlayMarker[] {
  const list = [...(existing ?? [])]
  for (const marker of incoming) {
    if (!marker || typeof marker.id !== 'string' || !marker.id.trim()) continue
    const idx = list.findIndex((item) => item.id === marker.id)
    if (idx >= 0) list[idx] = { ...list[idx], ...marker }
    else list.push(marker)
  }
  return list
}

function sanitizePayloadForPersist(kind: CanvasSurfaceKind, payload: CanvasSurfacePayload): CanvasSurfacePayload {
  if (!isPlainRecord(payload)) return payload
  const copy: Record<string, unknown> = { ...payload }
  if (kind === 'device-stream') {
    // Never persist raw screen frames into localStorage; reconnect cleanly on demand.
    delete copy.frameDataUrl
    if (copy.status === 'connected' || copy.status === 'connecting') {
      copy.status = 'disconnected'
    }
  }
  if (kind === 'image') {
    if (typeof copy.src === 'string' && copy.src.startsWith('data:') && copy.src.length > MAX_PERSISTED_DATA_URL_CHARS) {
      delete copy.src
    }
    if (
      typeof copy.compareSrc === 'string' &&
      copy.compareSrc.startsWith('data:') &&
      copy.compareSrc.length > MAX_PERSISTED_DATA_URL_CHARS
    ) {
      delete copy.compareSrc
    }
    if (Array.isArray(copy.images)) {
      copy.images = copy.images.map((item) => {
        if (!isPlainRecord(item)) return item
        const next = { ...item }
        if (typeof next.src === 'string' && next.src.startsWith('data:') && next.src.length > MAX_PERSISTED_DATA_URL_CHARS) {
          delete next.src
        }
        return next
      })
    }
  }
  if (kind === 'media') {
    if (typeof copy.src === 'string' && copy.src.startsWith('data:') && copy.src.length > MAX_PERSISTED_DATA_URL_CHARS) {
      delete copy.src
    }
    if (Array.isArray(copy.items)) {
      copy.items = copy.items.map((item) => {
        if (!isPlainRecord(item)) return item
        const next = { ...item }
        if (typeof next.src === 'string' && next.src.startsWith('data:') && next.src.length > MAX_PERSISTED_DATA_URL_CHARS) {
          delete next.src
        }
        return next
      })
    }
  }
  if (kind === 'board') {
    if (Array.isArray(copy.nodes)) {
      copy.nodes = copy.nodes.map((node) => {
        if (!isPlainRecord(node)) return node
        const next: Record<string, unknown> = { ...node }
        if (typeof next.src === 'string' && next.src.startsWith('data:') && next.src.length > MAX_PERSISTED_DATA_URL_CHARS) {
          delete next.src
        }
        if (typeof next.compareSrc === 'string' && next.compareSrc.startsWith('data:') && next.compareSrc.length > MAX_PERSISTED_DATA_URL_CHARS) {
          delete next.compareSrc
        }
        if (isPlainRecord(next.devicePayload)) {
          const devCopy: Record<string, unknown> = { ...next.devicePayload }
          delete devCopy.frameDataUrl
          if (devCopy.status === 'connected' || devCopy.status === 'connecting') {
            devCopy.status = 'disconnected'
          }
          next.devicePayload = devCopy
        }
        return next
      })
    }
    if (typeof copy.filePath === 'string' && copy.filePath && Array.isArray(copy.strokes) && copy.strokes.length > 180) {
      copy.strokes = []
    }
  }
  return copy as unknown as CanvasSurfacePayload
}

/** Canvas vaults accept draft keys. A missing file alone is not an identity: drafts in
 * two different workspaces must not share boards or pasted assets. */
export function selectCanvasSession(ui: Pick<UIState, 'historySessionFile' | 'viewSessionKey' | 'currentWorkspace' | 'ephemeralSandboxDraft'>): string | null {
  if (ui.historySessionFile) return ui.historySessionFile
  return (ui.currentWorkspace || ui.ephemeralSandboxDraft) && isDraftSessionKey(ui.viewSessionKey) ? ui.viewSessionKey : null
}

/** Only a newly created session may adopt its draft. Navigating to an existing file never does. */
export function promoteCanvasDraft(from: string | null, sessionFile: string, workspaceRoot: string): void {
  if (!from || !isDraftSessionKey(from)) return
  const store = useCanvasStore.getState()
  if (!store.surfaces.some(s => !s.pinned && sessionFilesEqual(s.sessionFile, from))) return
  store.rebindSessionSurfaces(from, sessionFile)
  void ipcClient.invoke('canvas.hub.rebindSession', {
    fromSessionFile: from, toSessionFile: sessionFile, workspaceRoot,
  }).catch(() => console.warn('[canvas] Could not migrate draft board assets'))
}

/** Strict session visibility: pinned boards stay visible across sessions; otherwise exact sessionFile match. */
export function isSurfaceVisibleInSession(
  surface: Pick<CanvasSurface, 'pinned' | 'sessionFile'>,
  currentSessionFile: string | null | undefined,
): boolean {
  if (surface.pinned) return true
  if (!surface.sessionFile) return !currentSessionFile
  if (!currentSessionFile) return false
  return sessionFilesEqual(surface.sessionFile, currentSessionFile)
}

export function selectVisibleSurfaces(
  surfaces: readonly CanvasSurface[],
  currentSessionFile: string | null | undefined,
  showAllSessions = false,
): CanvasSurface[] {
  if (showAllSessions) return [...surfaces]
  return surfaces.filter((s) => isSurfaceVisibleInSession(s, currentSessionFile))
}

export function selectHiddenSessionCount(
  surfaces: readonly CanvasSurface[],
  currentSessionFile: string | null | undefined,
): number {
  let count = 0
  for (const s of surfaces) {
    if (!isSurfaceVisibleInSession(s, currentSessionFile)) count++
  }
  return count
}

/** Dispatch a consistent quote/attachment payload to the Composer input. */
export function quoteCanvasToComposer(
  text: string,
  files: { path: string; name: string; kind: string }[] = [],
): void {
  if (typeof window === 'undefined') return
  const trimmed = text.trim()
  if (!trimmed && files.length === 0) return
  window.dispatchEvent(
    new CustomEvent('pi-desktop:composer-attach-files', {
      detail: { files, text: trimmed },
    }),
  )
}

/**
 * Unified 9-into-1 Spatial Board normalizer:
 * Every Canvas tab is a unified spatial `board` (`CanvasBoardPayload`) so users always have
 * pan/zoom, pressure handwriting, lasso ask-AI, `.canvas.json` persistence, and `[⤢ Expand]` on every card.
 * Shorthand `kind` values (`html`, `markdown`, `diagram`, `ui-block`, `image`, `media`, `device-stream`, `delegation-tree`)
 * automatically become a new spatial board containing spacious centered card(s).
 */
export function normalizeIncomingSurfaceToBoard(
  kind: CanvasSurfaceKind,
  title: string,
  payload: CanvasSurfacePayload,
  defaultScope: 'user' | 'ai',
): CanvasBoardPayload {
  if (kind === 'board') {
    return normalizeBoardPayload(payload as CanvasBoardPayload)
  }

  if (kind === 'media') {
    const mp = payload as CanvasMediaPayload
    const items = Array.isArray(mp.items) ? mp.items : []
    if (mp.mode === 'board' || items.length > 1) {
      const nodes: CanvasBoardNode[] = items.map((item, idx) => {
        const mediaKind =
          item.mediaKind ?? (item.filePath ? inferMediaKindFromPath(item.filePath) ?? 'audio' : 'audio')
        const size = DEFAULT_NODE_SIZE[mediaKind]
        return {
          id: item.id || `${mediaKind}-${idx + 1}`,
          type: mediaKind,
          w: size.w,
          h: size.h,
          title: item.title || item.filePath?.split(/[\\/]/).pop() || `${mediaKind}-${idx + 1}`,
          caption: item.caption,
          filePath: item.filePath,
          src: item.src,
          poster: item.poster,
          startSec: item.startSec,
          endSec: item.endSec,
          loop: item.loop,
          muted: item.muted,
          markers: item.markers,
          trustScope: item.trustScope ?? defaultScope,
        }
      })
      return normalizeBoardPayload({ layout: 'grid', nodes, edges: [] })
    }
    const single = items[0]
    const filePath = single?.filePath ?? mp.filePath
    const src = single?.src ?? mp.src
    const mediaKind =
      single?.mediaKind ??
      mp.mediaKind ??
      (filePath ? inferMediaKindFromPath(filePath) ?? 'audio' : 'audio')
    const size =
      mediaKind === 'video'
        ? { w: 680, h: 440 }
        : mediaKind === 'image'
          ? { w: 560, h: 400 }
          : { w: 460, h: 184 }
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: single?.id || 'primary',
          type: mediaKind,
          x: 40,
          y: 40,
          w: size.w,
          h: size.h,
          title: single?.title || mp.title || title,
          caption: single?.caption ?? mp.caption,
          filePath,
          src,
          poster: single?.poster,
          startSec: single?.startSec,
          endSec: single?.endSec,
          loop: single?.loop,
          muted: single?.muted,
          markers: single?.markers ?? mp.markers,
          trustScope: single?.trustScope ?? mp.trustScope ?? defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'image') {
    const ip = payload as CanvasImagePayload
    const images = Array.isArray(ip.images) ? ip.images : []
    if (ip.mode === 'gallery' || (ip.mode !== 'compare' && images.length > 1)) {
      const size = DEFAULT_NODE_SIZE.image
      const nodes: CanvasBoardNode[] = images.map((item, idx) => ({
        id: item.id || `image-${idx + 1}`,
        type: 'image',
        w: size.w,
        h: size.h,
        title: item.label || item.filePath?.split(/[\\/]/).pop() || `Image ${idx + 1}`,
        caption: item.caption,
        filePath: item.filePath,
        src: item.src,
        trustScope: defaultScope,
      }))
      return normalizeBoardPayload({ layout: 'grid', nodes, edges: [] })
    }
    const isCompare = ip.mode === 'compare' || Boolean(ip.compareSrc || ip.compareFilePath)
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'image',
          x: 40,
          y: 40,
          w: isCompare ? 720 : 560,
          h: isCompare ? 480 : 400,
          title,
          alt: ip.alt,
          caption: ip.caption,
          filePath: ip.filePath ?? images[0]?.filePath,
          src: ip.src ?? images[0]?.src,
          imageMode: isCompare ? 'compare' : 'single',
          compareSrc: ip.compareSrc,
          compareFilePath: ip.compareFilePath,
          leftLabel: ip.leftLabel,
          rightLabel: ip.rightLabel,
          watch: ip.watch,
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'markdown') {
    const md = payload as CanvasMarkdownPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'note',
          x: 40,
          y: 40,
          w: 680,
          h: 480,
          title,
          markdown: md.markdown ?? '',
          filePath: md.filePath,
          watch: md.watch,
          noteStyle: 'card',
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'diagram') {
    const dp = payload as CanvasDiagramPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'diagram',
          x: 40,
          y: 40,
          w: 660,
          h: 440,
          title,
          diagramFormat: dp.format === 'svg' ? 'svg' : 'mermaid',
          code: dp.code ?? '',
          filePath: dp.filePath,
          watch: dp.watch,
          caption: dp.caption,
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'html') {
    const hp = payload as CanvasHtmlPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'html',
          x: 40,
          y: 40,
          w: 880,
          h: 600,
          title: hp.title || title,
          filePath: hp.filePath,
          watch: hp.watch,
          htmlPayload: { ...hp },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'ui-block') {
    const up = payload as CanvasUiBlockPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'ui-block',
          x: 40,
          y: 40,
          w: 580,
          h: 400,
          title,
          caption: up.caption,
          uiBlockPayload: { ...up },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'device-stream') {
    const dev = payload as CanvasDevicePayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'device-stream',
          x: 40,
          y: 40,
          w: 400,
          h: 680,
          title: dev.deviceName || title,
          devicePayload: { ...dev },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  if (kind === 'delegation-tree') {
    const del = payload as CanvasDelegationPayload
    return normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'primary',
          type: 'delegation-tree',
          x: 40,
          y: 40,
          w: 680,
          h: 460,
          title: del.title || title,
          delegationPayload: { ...del },
          trustScope: defaultScope,
        },
      ],
      edges: [],
    })
  }

  return normalizeBoardPayload({ layout: 'free', nodes: [], edges: [] })
}

const BOARD_TOP_LEVEL_KEYS = new Set([
  'layout',
  'columns',
  'gap',
  'nodes',
  'edges',
  'strokes',
  'pages',
  'hideGradingLayer',
  'background',
  'filePath',
  'expandedNodeId',
  'focusNodeId',
  'focusNonce',
])

let suppressHubForwarding = false
let localOpCounter = 0

function hasDesktopBridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.piDesktop)
}

function currentRendererActor(): 'desktop' | 'popout' {
  if (typeof window !== 'undefined') {
    try {
      if (new URLSearchParams(window.location.search).get('window') === 'canvas-popout') {
        return 'popout'
      }
    } catch {
      /* ignore */
    }
  }
  return 'desktop'
}

function patchNodeWithLegacyShorthand(
  node: CanvasBoardNode,
  payloadPatch: Record<string, unknown> | undefined,
  mergeMode: 'shallow' | 'deep',
  clearMarkers?: boolean,
  appendMarkers?: CanvasOverlayMarker[],
): CanvasBoardNode {
  const applyObj = (base: Record<string, unknown>, patchObj: Record<string, unknown>): Record<string, unknown> =>
    mergeMode === 'deep' ? deepMergeRecord(base, patchObj) : { ...base, ...patchObj }

  const next: CanvasBoardNode = { ...node }
  if (node.type === 'html') {
    const merged = payloadPatch ? applyObj({ ...(node.htmlPayload ?? {}) }, payloadPatch) : { ...(node.htmlPayload ?? {}) }
    next.htmlPayload = merged as unknown as CanvasHtmlPayload
    if (typeof merged.filePath === 'string') next.filePath = merged.filePath
  } else if (node.type === 'ui-block') {
    const base = { ...(node.uiBlockPayload ?? { component: 'card', props: {} }) } as unknown as Record<string, unknown>
    const merged = payloadPatch ? applyObj(base, payloadPatch) : base
    next.uiBlockPayload = merged as unknown as CanvasUiBlockPayload
    if (typeof merged.caption === 'string') next.caption = merged.caption
  } else if (node.type === 'device-stream') {
    let base: Record<string, unknown> = { ...(node.devicePayload ?? {}) }
    if (clearMarkers) base.markers = []
    if (payloadPatch) base = applyObj(base, payloadPatch)
    if (Array.isArray(appendMarkers) && appendMarkers.length > 0) {
      const existingMarkers = Array.isArray(base.markers) ? (base.markers as CanvasOverlayMarker[]) : undefined
      base.markers = upsertOverlayMarkers(existingMarkers, appendMarkers)
    }
    next.devicePayload = base as unknown as CanvasDevicePayload
  } else if (node.type === 'delegation-tree') {
    const base: Record<string, unknown> = { ...(node.delegationPayload ?? { source: 'live' }) }
    next.delegationPayload = (payloadPatch ? applyObj(base, payloadPatch) : base) as unknown as CanvasDelegationPayload
  } else if (node.type === 'note' && payloadPatch) {
    if (typeof payloadPatch.markdown === 'string') next.markdown = payloadPatch.markdown
    if (typeof payloadPatch.filePath === 'string') next.filePath = payloadPatch.filePath
    if (typeof payloadPatch.watch === 'boolean') next.watch = payloadPatch.watch
  } else if (node.type === 'diagram' && payloadPatch) {
    if (typeof payloadPatch.code === 'string') next.code = payloadPatch.code
    if (payloadPatch.format === 'svg' || payloadPatch.format === 'mermaid') next.diagramFormat = payloadPatch.format
    if (typeof payloadPatch.caption === 'string') next.caption = payloadPatch.caption
  } else if (node.type === 'image' && payloadPatch) {
    if (typeof payloadPatch.src === 'string') next.src = payloadPatch.src
    if (typeof payloadPatch.filePath === 'string') next.filePath = payloadPatch.filePath
    if (typeof payloadPatch.compareSrc === 'string') next.compareSrc = payloadPatch.compareSrc
    if (typeof payloadPatch.compareFilePath === 'string') next.compareFilePath = payloadPatch.compareFilePath
    if (typeof payloadPatch.leftLabel === 'string') next.leftLabel = payloadPatch.leftLabel
    if (typeof payloadPatch.rightLabel === 'string') next.rightLabel = payloadPatch.rightLabel
    if (payloadPatch.mode === 'compare' || payloadPatch.mode === 'single') next.imageMode = payloadPatch.mode
  } else if ((node.type === 'audio' || node.type === 'video') && payloadPatch) {
    if (typeof payloadPatch.filePath === 'string') next.filePath = payloadPatch.filePath
    if (typeof payloadPatch.src === 'string') next.src = payloadPatch.src
    if (typeof payloadPatch.caption === 'string') next.caption = payloadPatch.caption
  }
  return next
}

/**
 * Boards carry whole stroke lists, and pan / zoom / selection update the store many times a
 * second; writing localStorage on each of those froze the board while panning or drawing.
 */
export const canvasPersistStorage = createCoalescedJSONStorage<unknown>(() => localStorage)

export const useCanvasStore = create<CanvasState>()(
  persist(
    (set, get) => ({
      surfaces: [],
      activeSurfaceId: null,
      activeSurfaceIdBySession: {},
      layoutMode: 'single',
      showAllSessions: false,
      protocolDrawerOpen: false,
      popoutOpen: false,
      popoutAlwaysOnTop: false,
      mirroredWorkspaceRoot: null,
      mirroredSessionFile: null,
      mirroredAiRunState: { running: false },
      activePeersByBoard: {},
      ephemeralStrokesByBoard: {},

      presentSurface: (input) => {
        const now = Date.now()
        const existing = get().surfaces.find((s) => s.id === input.id)
        const source = input.source ?? 'ai'
        const boardPayload = normalizeIncomingSurfaceToBoard(
          input.kind,
          input.title,
          input.payload,
          source === 'user' ? 'user' : 'ai',
        )
        if (existing?.kind === 'board') {
          const prevFp = (existing.payload as CanvasBoardPayload).filePath
          if (prevFp && !boardPayload.filePath) {
            boardPayload.filePath = prevFp
          }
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
        set((s) => {
          const idx = s.surfaces.findIndex((item) => item.id === input.id)
          const surfaces =
            idx >= 0
              ? s.surfaces.map((item, i) => (i === idx ? nextSurface : item))
              : [...s.surfaces, nextSurface]
          const sessionBucket = nextSurface.sessionFile || '__draft__'
          const nextActive = input.focus === false ? (s.activeSurfaceId ?? nextSurface.id) : nextSurface.id
          return {
            surfaces,
            activeSurfaceId: nextActive,
            activeSurfaceIdBySession:
              input.focus === false
                ? s.activeSurfaceIdBySession
                : { ...s.activeSurfaceIdBySession, [sessionBucket]: nextSurface.id },
          }
        })
        if (!suppressHubForwarding && hasDesktopBridge()) {
          const ws = useUIStore.getState().currentWorkspace || get().mirroredWorkspaceRoot || null
          void ipcClient
            .invoke('canvas.hub.present', {
              id: nextSurface.id,
              title: nextSurface.title,
              subtitle: nextSurface.subtitle,
              kind: 'board',
              payload: nextSurface.payload,
              source: nextSurface.source,
              pinned: nextSurface.pinned,
              sessionFile: nextSurface.sessionFile ?? null,
              workspaceRoot: ws,
              badge: nextSurface.badge,
              focus: input.focus,
            })
            .catch(() => {})
        }
        return nextSurface
      },

      updateSurface: (id, patch) => {
        const existing = get().surfaces.find((s) => s.id === id)
        if (!existing) return null
        const baseBoard =
          existing.kind === 'board'
            ? (existing.payload as CanvasBoardPayload)
            : normalizeIncomingSurfaceToBoard(
                existing.kind,
                existing.title,
                existing.payload,
                existing.source === 'user' ? 'user' : 'ai',
              )

        let working: Record<string, unknown> = { ...baseBoard }
        let forwardedNodes: CanvasBoardNode[] | undefined

        const patchKeys = patch.payloadPatch && isPlainRecord(patch.payloadPatch) ? Object.keys(patch.payloadPatch) : []
        const hasBoardKeysInPatch = patchKeys.some((k) => BOARD_TOP_LEVEL_KEYS.has(k))
        const hasCardKeysInPatch = patchKeys.length > 0 && !hasBoardKeysInPatch

        if (
          (hasCardKeysInPatch || patch.clearMarkers || (patch.appendMarkers && patch.appendMarkers.length > 0)) &&
          Array.isArray(baseBoard.nodes) &&
          baseBoard.nodes.length > 0
        ) {
          const targetNode =
            baseBoard.nodes.find((n) => n.id === 'primary') ??
            (patch.clearMarkers || patch.appendMarkers?.length
              ? baseBoard.nodes.find((n) => n.type === 'device-stream')
              : undefined) ??
            (baseBoard.nodes.length === 1 ? baseBoard.nodes[0] : undefined)
          if (targetNode) {
            const patchedNode = patchNodeWithLegacyShorthand(
              targetNode,
              hasCardKeysInPatch ? patch.payloadPatch : undefined,
              patch.mergeMode ?? 'shallow',
              patch.clearMarkers,
              patch.appendMarkers,
            )
            forwardedNodes = [patchedNode]
          }
        }

        if (patch.payloadPatch && isPlainRecord(patch.payloadPatch) && !hasCardKeysInPatch) {
          working =
            patch.mergeMode === 'deep'
              ? deepMergeRecord(working, patch.payloadPatch)
              : { ...working, ...patch.payloadPatch }
        }

        const combinedUpsertNodes = [
          ...(forwardedNodes ?? []),
          ...(patch.upsertNodes ?? []),
        ]

        const hasBoardOps =
          combinedUpsertNodes.length > 0 ||
          Boolean(patch.removeNodeIds?.length) ||
          Boolean(patch.upsertEdges?.length) ||
          Boolean(patch.removeEdgeIds?.length) ||
          Boolean(patch.upsertStrokes?.length) ||
          Boolean(patch.removeStrokeIds?.length) ||
          Boolean(patch.clearAuthorStrokes) ||
          Array.isArray(patch.replaceStrokes) ||
          Boolean(patch.upsertPages?.length) ||
          Boolean(patch.removePageIds?.length) ||
          Boolean(patch.background) ||
          patch.hideGradingLayer !== undefined ||
          patch.filePath !== undefined ||
          patch.expandedNodeId !== undefined ||
          Boolean(patch.autoLayout) ||
          Boolean(patch.focusNodeId)

        const mergedPayload = hasBoardOps
          ? applyBoardPatch(working as unknown as CanvasBoardPayload, {
              upsertNodes: combinedUpsertNodes.length > 0 ? combinedUpsertNodes : undefined,
              removeNodeIds: patch.removeNodeIds,
              upsertEdges: patch.upsertEdges,
              removeEdgeIds: patch.removeEdgeIds,
              upsertStrokes: patch.upsertStrokes,
              removeStrokeIds: patch.removeStrokeIds,
              clearAuthorStrokes: patch.clearAuthorStrokes,
              replaceStrokes: patch.replaceStrokes,
              upsertPages: patch.upsertPages,
              removePageIds: patch.removePageIds,
              background: patch.background,
              hideGradingLayer: patch.hideGradingLayer,
              filePath: patch.filePath,
              expandedNodeId: patch.expandedNodeId,
              autoLayout: patch.autoLayout,
              focusNodeId: patch.focusNodeId,
            })
          : normalizeBoardPayload(working as unknown as CanvasBoardPayload)

        const updated: CanvasSurface = {
          ...existing,
          kind: 'board',
          title: patch.title ?? existing.title,
          subtitle: patch.subtitle ?? existing.subtitle,
          pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
          payload: mergedPayload,
          updatedAt: Date.now(),
        }
        set((s) => ({
          surfaces: s.surfaces.map((item) => (item.id === id ? updated : item)),
          activeSurfaceId: patch.focus ? id : s.activeSurfaceId,
        }))
        if (!suppressHubForwarding && hasDesktopBridge()) {
          const actor = patch.actor ?? currentRendererActor()
          const opId = patch.opId ?? `${actor}-${Date.now().toString(36)}-${(++localOpCounter).toString(36)}`
          const ws = useUIStore.getState().currentWorkspace || get().mirroredWorkspaceRoot || null
          void ipcClient
            .invoke('canvas.hub.patch', {
              boardId: id,
              patch: { ...patch, actor, opId },
              workspaceRoot: ws,
            })
            .catch(() => {})
        }
        return updated
      },

      removeSurface: (id) => {
        const exists = get().surfaces.some((s) => s.id === id)
        if (!exists) return false
        set((s) => {
          const surfaces = s.surfaces.filter((item) => item.id !== id)
          const activeSurfaceId =
            s.activeSurfaceId === id ? (surfaces[surfaces.length - 1]?.id ?? null) : s.activeSurfaceId
          return { surfaces, activeSurfaceId }
        })
        if (!suppressHubForwarding && hasDesktopBridge()) {
          void ipcClient.invoke('canvas.hub.remove', { boardId: id }).catch(() => {})
        }
        return true
      },

      clearNonPinned: (scopeSessionFile) => {
        const cur = get().surfaces
        const kept = cur.filter((s) => {
          if (s.pinned) return true
          if (scopeSessionFile === undefined) return false
          return !isSurfaceVisibleInSession(s, scopeSessionFile)
        })
        const removed = cur.length - kept.length
        set((s) => ({
          surfaces: kept,
          activeSurfaceId: kept.some((k) => k.id === s.activeSurfaceId)
            ? s.activeSurfaceId
            : (kept[0]?.id ?? null),
        }))
        if (removed > 0 && !suppressHubForwarding && hasDesktopBridge()) {
          void ipcClient
            .invoke('canvas.hub.remove', {
              clearNonPinned: true,
              sessionFile: scopeSessionFile ?? null,
            })
            .catch(() => {})
        }
        return removed
      },

      selectSurface: (id) =>
        set((s) => {
          const target = s.surfaces.find((item) => item.id === id)
          if (!target) return s
          const sessionBucket =
            get().mirroredSessionFile || selectCanvasSession(useUIStore.getState()) || target.sessionFile || '__draft__'
          return {
            activeSurfaceId: id,
            activeSurfaceIdBySession: { ...s.activeSurfaceIdBySession, [sessionBucket]: id },
          }
        }),

      restoreSessionActiveSurface: (sessionFile) =>
        set((s) => {
          const bucket = sessionFile || '__draft__'
          const visible = selectVisibleSurfaces(s.surfaces, sessionFile, s.showAllSessions)
          const remembered = s.activeSurfaceIdBySession[bucket]
          const nextActive =
            (remembered && visible.some((v) => v.id === remembered) ? remembered : null) ??
            (s.activeSurfaceId && visible.some((v) => v.id === s.activeSurfaceId) ? s.activeSurfaceId : null) ??
            visible[0]?.id ??
            null
          return nextActive === s.activeSurfaceId ? s : { activeSurfaceId: nextActive }
        }),

      rebindSessionSurfaces: (fromSessionFile, toSessionFile) => {
        const target = toSessionFile.trim()
        if (!target) return
        set((s) => {
          let changed = false
          const surfaces = s.surfaces.map((item) => {
            if (item.pinned) return item
            const matches = fromSessionFile
              ? Boolean(item.sessionFile && sessionFilesEqual(item.sessionFile, fromSessionFile))
              : !item.sessionFile
            if (!matches) return item
            changed = true
            return { ...item, sessionFile: target }
          })
          if (!changed) return s
          const oldBucket = fromSessionFile || '__draft__'
          const nextMap = { ...s.activeSurfaceIdBySession }
          if (nextMap[oldBucket] && !nextMap[target]) {
            nextMap[target] = nextMap[oldBucket]
          }
          delete nextMap[oldBucket]
          return { surfaces, activeSurfaceIdBySession: nextMap }
        })
      },

      togglePinSurface: (id) => {
        let nextPinned: boolean | undefined
        set((s) => ({
          surfaces: s.surfaces.map((item) => {
            if (item.id !== id) return item
            nextPinned = !item.pinned
            return { ...item, pinned: nextPinned }
          }),
        }))
        if (nextPinned !== undefined && !suppressHubForwarding && hasDesktopBridge()) {
          const actor = currentRendererActor()
          const opId = `${actor}-pin-${Date.now().toString(36)}-${(++localOpCounter).toString(36)}`
          void ipcClient
            .invoke('canvas.hub.patch', {
              boardId: id,
              patch: { opId, actor, pinned: nextPinned },
            })
            .catch(() => {})
        }
      },

      setLayoutMode: (layoutMode) => set({ layoutMode }),

      setShowAllSessions: (showAllSessions) => set({ showAllSessions }),

      setProtocolDrawerOpen: (protocolDrawerOpen) => set({ protocolDrawerOpen }),

      setPopoutState: (popoutOpen, popoutAlwaysOnTop) => set({ popoutOpen, popoutAlwaysOnTop }),

      applyPopoutSync: (event) =>
        set((s) => ({
          surfaces: Array.isArray(event.surfaces) ? event.surfaces : s.surfaces,
          activeSurfaceId: event.activeSurfaceId !== undefined ? event.activeSurfaceId : s.activeSurfaceId,
          showAllSessions: typeof event.showAllSessions === 'boolean' ? event.showAllSessions : s.showAllSessions,
          mirroredWorkspaceRoot:
            event.workspaceRoot !== undefined ? event.workspaceRoot : s.mirroredWorkspaceRoot,
          mirroredSessionFile:
            event.sessionFile !== undefined ? event.sessionFile : s.mirroredSessionFile,
          mirroredAiRunState: event.aiRunState ?? s.mirroredAiRunState,
        })),

      applyHubState: (event) => {
        suppressHubForwarding = true
        try {
          set((s) => ({
            surfaces: Array.isArray(event.surfaces) ? event.surfaces : s.surfaces,
            activeSurfaceId:
              event.activeSurfaceId !== undefined ? event.activeSurfaceId : s.activeSurfaceId,
            activePeersByBoard: event.activePeersByBoard ?? s.activePeersByBoard,
          }))
        } finally {
          suppressHubForwarding = false
        }
      },

      applyHubPatch: (event, revealOnFocus = true) => {
        suppressHubForwarding = true
        try {
          const incomingSurface = event.surface
          const shouldFocus =
            Boolean(event.patch.focus) && isForegroundEvent(incomingSurface.sessionFile)
          set((s) => {
            const idx = s.surfaces.findIndex((item) => item.id === event.boardId)
            const preservedInteraction =
              idx >= 0 ? s.surfaces[idx].interactionState : incomingSurface.interactionState
            const mergedSurface: CanvasSurface = {
              ...incomingSurface,
              interactionState: preservedInteraction,
            }
            const nextSurfaces =
              idx >= 0
                ? s.surfaces.map((item, i) => (i === idx ? mergedSurface : item))
                : [...s.surfaces, mergedSurface]
            // Clear any in-flight ephemeral stroke whose strokeId just landed in committed strokes
            const committedIds = new Set(
              ((mergedSurface.payload as CanvasBoardPayload)?.strokes ?? []).map((st) => st.id),
            )
            const boardEphem = s.ephemeralStrokesByBoard[event.boardId]
            let nextEphemByBoard = s.ephemeralStrokesByBoard
            if (boardEphem) {
              const filtered = Object.fromEntries(
                Object.entries(boardEphem).filter(([, fr]) => !committedIds.has(fr.strokeId)),
              )
              nextEphemByBoard = { ...s.ephemeralStrokesByBoard, [event.boardId]: filtered }
            }
            return {
              surfaces: nextSurfaces,
              activeSurfaceId: shouldFocus
                ? event.boardId
                : (s.activeSurfaceId ?? mergedSurface.id),
              activePeersByBoard: {
                ...s.activePeersByBoard,
                [event.boardId]: event.activePeerCount,
              },
              ephemeralStrokesByBoard: nextEphemByBoard,
            }
          })
          if (shouldFocus && revealOnFocus && currentRendererActor() === 'desktop') {
            revealCanvasStage()
          }
        } finally {
          suppressHubForwarding = false
        }
      },

      applyHubRemoved: (event) => {
        suppressHubForwarding = true
        try {
          const rm = new Set(event.removedIds)
          set((s) => {
            const surfaces = s.surfaces.filter((item) => !rm.has(item.id))
            const activeSurfaceId =
              event.activeSurfaceId !== undefined &&
              (event.activeSurfaceId === null || surfaces.some((x) => x.id === event.activeSurfaceId))
                ? event.activeSurfaceId
                : surfaces.some((x) => x.id === s.activeSurfaceId)
                  ? s.activeSurfaceId
                  : (surfaces[surfaces.length - 1]?.id ?? null)
            return { surfaces, activeSurfaceId }
          })
        } finally {
          suppressHubForwarding = false
        }
      },

      applyHubEphemeral: (frame) => {
        const myActor = currentRendererActor()
        if (frame.actorId === myActor) return
        set((s) => {
          const prevBoard = { ...(s.ephemeralStrokesByBoard[frame.boardId] ?? {}) }
          if (frame.ended || frame.points.length === 0) {
            delete prevBoard[frame.strokeId]
          } else {
            prevBoard[frame.strokeId] = frame
          }
          return {
            ephemeralStrokesByBoard: {
              ...s.ephemeralStrokesByBoard,
              [frame.boardId]: prevBoard,
            },
          }
        })
      },

      recordInteraction: (id, patch) => {
        set((s) => ({
          surfaces: s.surfaces.map((item) =>
            item.id === id
              ? {
                  ...item,
                  interactionState: {
                    ...(item.interactionState ?? {}),
                    ...patch,
                    updatedAt: Date.now(),
                  },
                }
              : item,
          ),
        }))
        if (!suppressHubForwarding && hasDesktopBridge()) {
          void ipcClient.invoke('canvas.hub.interaction', { boardId: id, patch }).catch(() => {})
        }
      },

      applyAdbFrame: (event) => {
        const cur = get().surfaces
        const hasMatch = cur.some((item) => {
          if (item.kind === 'board') {
            return ((item.payload as CanvasBoardPayload).nodes ?? []).some(
              (n) => n.type === 'device-stream' && n.devicePayload?.serial === event.serial,
            )
          }
          return false
        })
        if (!hasMatch) return
        set((s) => ({
          surfaces: s.surfaces.map((item) => {
            if (item.kind !== 'board') return item
            const bp = item.payload as CanvasBoardPayload
            let touched = false
            const nextNodes = (bp.nodes ?? []).map((n) => {
              if (n.type !== 'device-stream' || n.devicePayload?.serial !== event.serial) return n
              touched = true
              const dev = n.devicePayload
              return {
                ...n,
                devicePayload: {
                  ...dev,
                  frameDataUrl: event.frameDataUrl,
                  resolution:
                    event.width && event.height ? { width: event.width, height: event.height } : dev.resolution,
                  fps: event.fps ?? dev.fps,
                  status: 'connected' as const,
                  error: undefined,
                },
              }
            })
            if (!touched) return item
            return {
              ...item,
              payload: { ...bp, nodes: nextNodes },
              updatedAt: event.at || Date.now(),
            }
          }),
        }))
      },

      applyAdbStatus: (event) => {
        const cur = get().surfaces
        const hasMatch = cur.some((item) => {
          if (item.kind === 'board') {
            return ((item.payload as CanvasBoardPayload).nodes ?? []).some(
              (n) => n.type === 'device-stream' && n.devicePayload?.serial === event.serial,
            )
          }
          return false
        })
        if (!hasMatch) return
        set((s) => ({
          surfaces: s.surfaces.map((item) => {
            if (item.kind !== 'board') return item
            const bp = item.payload as CanvasBoardPayload
            let touched = false
            const nextNodes = (bp.nodes ?? []).map((n) => {
              if (n.type !== 'device-stream' || n.devicePayload?.serial !== event.serial) return n
              touched = true
              const dev = n.devicePayload
              return {
                ...n,
                devicePayload: {
                  ...dev,
                  status: event.status,
                  error: event.error,
                  ...(event.device?.model ? { deviceName: event.device.model } : {}),
                  ...(event.device?.resolution ? { resolution: event.device.resolution } : {}),
                  ...(event.device?.battery != null ? { battery: event.device.battery } : {}),
                  ...(event.device?.activeApp ? { activeApp: event.device.activeApp } : {}),
                },
              }
            })
            if (!touched) return item
            return {
              ...item,
              payload: { ...bp, nodes: nextNodes },
              updatedAt: Date.now(),
            }
          }),
        }))
      },
    }),
    {
      name: 'pi-desktop:canvas-state-v1',
      version: 2,
      // Typed for the partialized shape persist infers below; the storage itself is shape-agnostic JSON.
      storage: canvasPersistStorage as never,
      migrate: (persistedState: unknown) => {
        if (!isPlainRecord(persistedState)) return persistedState
        const rawSurfaces = Array.isArray(persistedState.surfaces) ? persistedState.surfaces : []
        const migrated = rawSurfaces.map((raw) => {
          if (!isPlainRecord(raw)) return raw
          const s = raw as unknown as CanvasSurface
          if (s.kind === 'board') return s
          return {
            ...s,
            kind: 'board' as const,
            payload: normalizeIncomingSurfaceToBoard(
              s.kind,
              s.title || 'Canvas Board',
              s.payload,
              s.source === 'user' ? 'user' : 'ai',
            ),
          }
        })
        return { ...persistedState, surfaces: migrated }
      },
      partialize: (s) => ({
        surfaces: s.surfaces.slice(-MAX_PERSISTED_SURFACES).map((item) => ({
          ...item,
          payload: sanitizePayloadForPersist(item.kind, item.payload),
          interactionState: undefined,
        })),
        activeSurfaceId: s.activeSurfaceId,
        layoutMode: s.layoutMode,
      }),
    },
  ),
)

function revealCanvasStage(): void {
  useRightDockStore.getState().activatePanelSmart('canvas')
  useUIStore.getState().revealRightPanel()
}

function isForegroundEvent(eventSessionFile: string | null | undefined): boolean {
  if (!eventSessionFile) return true
  const current = useCanvasStore.getState().mirroredSessionFile || selectCanvasSession(useUIStore.getState())
  if (!current) return true
  return sessionFilesEqual(eventSessionFile, current)
}

export async function captureCanvasRectPng(
  rect: { left: number; top: number; width: number; height: number },
  opts?: { maxWidth?: number; format?: 'png' | 'jpeg' },
): Promise<{ data: string; mimeType: 'image/png' | 'image/jpeg'; width: number; height: number } | null> {
  if (typeof document === 'undefined') return null
  if (rect.width < 16 || rect.height < 16) return null
  const zoom = Number(document.documentElement.style.zoom) || 1
  document.documentElement.dataset.canvasCapturing = '1'
  await Promise.race([
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, 24)),
  ])
  try {
    const res = await ipcClient.invoke('canvas.captureSurface', {
      rect: {
        x: Math.max(0, Math.floor(rect.left * zoom)),
        y: Math.max(0, Math.floor(rect.top * zoom)),
        width: Math.ceil(rect.width * zoom),
        height: Math.ceil(rect.height * zoom),
      },
      maxWidth: opts?.maxWidth ?? 1600,
      format: opts?.format ?? 'png',
    })
    if (res?.ok && typeof res.data === 'string' && res.data.length > 0) {
      return {
        data: res.data,
        mimeType: res.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png',
        width: Number(res.width) || Math.ceil(rect.width),
        height: Number(res.height) || Math.ceil(rect.height),
      }
    }
  } catch {
    /* ignore screenshot failure */
  } finally {
    delete document.documentElement.dataset.canvasCapturing
  }
  return null
}

export async function captureSurfaceScreenshot(
  surfaceId: string | null,
): Promise<{ data: string; mimeType: string } | null> {
  if (!surfaceId || typeof document === 'undefined') return null
  const el =
    document.querySelector<HTMLElement>(`[data-canvas-surface-id="${CSS.escape(surfaceId)}"]`) ??
    document.querySelector<HTMLElement>('[data-pi-slot="ai-canvas-panel"]')
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const shot = await captureCanvasRectPng(rect, { maxWidth: 1600, format: 'png' })
  return shot ? { data: shot.data, mimeType: shot.mimeType } : null
}

export function handleCanvasToolCallEvent(event: CanvasToolCallEvent): void {
  const store = useCanvasStore.getState()
  const args = event.args ?? {}
  const foreground = isForegroundEvent(event.sessionFile)

  const reply = (
    content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[],
    isError = false,
  ) => {
    void ipcClient
      .invoke('canvas.toolResponse', {
        callId: event.callId,
        isError,
        content,
      })
      .catch(() => {})
  }

  const replyText = (text: string, isError = false) => reply([{ type: 'text', text }], isError)

  try {
    if (event.tool === 'canvas_present') {
      const id = String(args.id ?? '').trim()
      const title = String(args.title ?? '').trim()
      const kind = String(args.kind ?? '') as CanvasSurfaceKind
      if (!id || !title || !VALID_KINDS.has(kind)) {
        replyText('canvas_invalid_args: id, title, and a valid kind are required', true)
        return
      }
      const payload = (args.payload && typeof args.payload === 'object' ? args.payload : {}) as CanvasSurfacePayload
      const wantsFocus = args.focus !== false
      // Background session tool calls persist into their own session slot without stealing foreground focus.
      const shouldFocusForeground = wantsFocus && foreground
      const surface = store.presentSurface({
        id,
        title,
        subtitle: typeof args.subtitle === 'string' ? args.subtitle : undefined,
        kind,
        payload,
        source: 'ai',
        pinned: Boolean(args.pin),
        sessionFile: event.sessionFile ?? selectCanvasSession(useUIStore.getState()),
        focus: shouldFocusForeground,
      })
      if (shouldFocusForeground) revealCanvasStage()
      const boardReport =
        surface.kind === 'board'
          ? computeBoardSpatialReport(surface.payload as CanvasBoardPayload)
          : null
      replyText(
        JSON.stringify({
          ok: true,
          id: surface.id,
          kind: surface.kind,
          title: surface.title,
          focused: shouldFocusForeground,
          backgrounded: wantsFocus && !foreground,
          ...(boardReport
            ? {
                nodeCount: boardReport.nodeCount,
                edgeCount: boardReport.edgeCount,
                bounds: boardReport.bounds,
                overlaps: boardReport.overlaps,
              }
            : {}),
        }),
      )
      return
    }

    if (event.tool === 'canvas_update') {
      const id = String(args.id ?? '').trim()
      if (!id) {
        replyText('canvas_invalid_args: id is required', true)
        return
      }
      const wantsFocus = Boolean(args.focus)
      const shouldFocusForeground = wantsFocus && foreground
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
      const updated = store.updateSurface(id, {
        title: typeof args.title === 'string' ? args.title : undefined,
        subtitle: typeof args.subtitle === 'string' ? args.subtitle : undefined,
        payloadPatch:
          args.payloadPatch && typeof args.payloadPatch === 'object'
            ? (args.payloadPatch as Record<string, unknown>)
            : undefined,
        mergeMode: args.mergeMode === 'deep' ? 'deep' : 'shallow',
        upsertNodes: Array.isArray(args.upsertNodes) ? (args.upsertNodes as CanvasBoardNode[]) : undefined,
        removeNodeIds: Array.isArray(args.removeNodeIds) ? (args.removeNodeIds as string[]) : undefined,
        upsertEdges: Array.isArray(args.upsertEdges) ? (args.upsertEdges as CanvasBoardEdge[]) : undefined,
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
            ? (args.background as CanvasBoardBackground)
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
        focus: shouldFocusForeground,
      })
      if (!updated) {
        replyText(`canvas_not_found: surface "${id}" does not exist`, true)
        return
      }
      if (shouldFocusForeground) revealCanvasStage()
      const boardReport =
        updated.kind === 'board'
          ? computeBoardSpatialReport(updated.payload as CanvasBoardPayload)
          : null
      replyText(
        JSON.stringify({
          ok: true,
          id: updated.id,
          updatedAt: updated.updatedAt,
          ...(boardReport
            ? {
                nodeCount: boardReport.nodeCount,
                edgeCount: boardReport.edgeCount,
                strokeCount: boardReport.strokeCount,
                overlaps: boardReport.overlaps,
              }
            : {}),
        }),
      )
      return
    }

    if (event.tool === 'canvas_read') {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      const allSessions = args.allSessions === true
      const scopeSession = event.sessionFile ?? selectCanvasSession(useUIStore.getState())
      const scoped = allSessions
        ? store.surfaces
        : selectVisibleSurfaces(store.surfaces, scopeSession, false)
      const list = id ? scoped.filter((s) => s.id === id) : scoped
      const summary = list.map((s) => {
        const inter = (s.interactionState ?? {}) as Record<string, unknown>
        let spatial: ReturnType<typeof computeBoardSpatialReport> | undefined
        if (s.kind === 'board') {
          const runtimeMeta = (inter.nodeRuntimeMeta ?? {}) as Record<string, CanvasNodeRuntimeMeta>
          const viewport = (inter.viewport ?? null) as CanvasBoardViewportState | null
          const selectedNodeIds = Array.isArray(inter.selectedNodeIds) ? (inter.selectedNodeIds as string[]) : []
          const activePlayingNodeId =
            typeof inter.activePlayingNodeId === 'string' ? inter.activePlayingNodeId : null
          spatial = computeBoardSpatialReport(
            s.payload as CanvasBoardPayload,
            runtimeMeta,
            viewport,
            selectedNodeIds,
            activePlayingNodeId,
          )
        }
        let mediaSummary: unknown
        if (s.kind === 'media') {
          const mp = s.payload as CanvasMediaPayload
          mediaSummary = {
            mode: mp.mode ?? (mp.items && mp.items.length > 1 ? 'board' : 'single'),
            items:
              mp.items ??
              (mp.filePath || mp.src
                ? [{ id: 'primary', mediaKind: mp.mediaKind, filePath: mp.filePath, title: mp.title, markers: mp.markers }]
                : []),
          }
        }
        return {
          id: s.id,
          title: s.title,
          kind: s.kind,
          source: s.source,
          pinned: Boolean(s.pinned),
          sessionFile: s.sessionFile ?? null,
          active: s.id === store.activeSurfaceId,
          ...(spatial ? { spatial } : {}),
          ...(mediaSummary ? { media: mediaSummary } : {}),
          interactionState: s.interactionState ?? null,
          updatedAt: s.updatedAt,
        }
      })
      const textPayload = JSON.stringify(
        {
          activeSurfaceId: store.activeSurfaceId,
          scopedSession: allSessions ? 'all' : scopeSession,
          surfaces: summary,
        },
        null,
        2,
      )
      if (args.includeScreenshot === true && foreground) {
        const targetId = id || store.activeSurfaceId || list[0]?.id || null
        void captureSurfaceScreenshot(targetId).then((shot) => {
          if (shot) {
            reply([
              { type: 'text', text: textPayload },
              { type: 'image', data: shot.data, mimeType: shot.mimeType },
            ])
          } else {
            replyText(textPayload)
          }
        })
        return
      }
      replyText(textPayload)
      return
    }

    if (event.tool === 'canvas_close') {
      if (args.all === true) {
        const scopeSession = event.sessionFile ?? selectCanvasSession(useUIStore.getState())
        const removed = store.clearNonPinned(scopeSession)
        replyText(JSON.stringify({ ok: true, removed }))
        return
      }
      const id = String(args.id ?? '').trim()
      if (!id) {
        replyText('canvas_invalid_args: provide id or all: true', true)
        return
      }
      const removed = store.removeSurface(id)
      replyText(JSON.stringify({ ok: removed, id }))
      return
    }

    replyText(`canvas_unknown_tool: ${event.tool}`, true)
  } catch (error) {
    replyText(`canvas_error: ${error instanceof Error ? error.message : String(error)}`, true)
  }
}

export type { CanvasMarkdownPayload }
