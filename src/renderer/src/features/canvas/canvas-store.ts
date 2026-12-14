import { create } from 'zustand'
import { CANVAS_GUIDE, canvasReadResult, canvasReceipt } from '@shared/canvas-tool-results'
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
  CanvasEphemeralStrokeFrame,
  CanvasHubInkEvent,
  CanvasHubPatchBroadcastEvent,
  CanvasHubSaveEvent,
  CanvasHubStateSyncEvent,
  CanvasHubSurfaceRemovedEvent,
  CanvasInkStroke,
  CanvasMarkdownPayload,
  CanvasOverlayMarker,
  CanvasPatchActor,
  CanvasPopoutSyncEvent,
  CanvasSurface,
  CanvasSurfaceKind,
  CanvasSurfacePayload,
  CanvasToolCallEvent,
} from '@shared/canvas-types'
import { canClearSurface, type CanvasClearScope, isLocalReviewSurface, isSurfaceVisibleInSession } from '@shared/canvas-types'
import { ipcClient } from '@renderer/lib/ipc-client'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { useUIStore } from '@renderer/stores/ui-store'
import type { UIState } from '@renderer/stores/ui-store-types'
import { isDraftSessionKey } from '@renderer/stores/session-state'
import { promoteCanvasProjection } from '@renderer/lib/canvas-projection'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import {
  applyBoardPatch,
  BOARD_TOP_LEVEL_KEYS,
  deepMergeRecord,
  isPlainRecord,
  normalizeBoardPayload,
  normalizeIncomingSurfaceToBoard as normalizeSurface,
  patchNodeWithLegacyShorthand,
} from './board-layout'
import { confirmedBoard, forgetBoard, reconcileBoard, trackEdit } from './board-confirmations'
import { inferMediaKindFromPath } from './media-playback'
import { compatibleViewport, forgetBoardHistory } from './board-viewport'
import { continueReviewSelection } from './review/review-observation'
import { isCanvasLibraryBusy, showCanvasPrevious } from './canvas-library-store'
import { deliveryNavigation, rememberBoard, remainingNavigation, type CanvasNavigation } from './canvas-tab-selection'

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

interface CanvasState extends CanvasNavigation {
  surfaces: CanvasSurface[]
  layoutMode: CanvasLayoutMode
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
  clearNonPinned: (scopeSessionFile: string | null, scope?: CanvasClearScope) => number
  selectSurface: (id: string, manual?: boolean, markRead?: boolean) => void
  restoreSessionActiveSurface: (sessionFile: string | null | undefined) => void
  rebindSessionSurfaces: (fromSessionFile: string | null | undefined, toSessionFile: string) => void
  togglePinSurface: (id: string) => void
  setLayoutMode: (mode: CanvasLayoutMode) => void
  setShowAllSessions: (showAll: boolean) => void
  setProtocolDrawerOpen: (open: boolean) => void
  setPopoutState: (open: boolean, alwaysOnTop: boolean) => void
  applyPopoutSync: (event: CanvasPopoutSyncEvent) => void
  applyHubState: (event: Omit<CanvasHubStateSyncEvent, 'type'>) => void
  applyHubPresence: (peers: Record<string, number>) => void
  applyHubInk: (event: CanvasHubInkEvent) => void
  applyHubPatch: (event: CanvasHubPatchBroadcastEvent, revealOnFocus?: boolean) => void
  refreshBoard: (id: string) => Promise<void>
  applyHubSave: (event: CanvasHubSaveEvent) => void
  applyHubRemoved: (event: CanvasHubSurfaceRemovedEvent) => void
  applyHubEphemeral: (frame: CanvasEphemeralStrokeFrame) => void
  recordInteraction: (id: string, patch: Record<string, unknown>) => Promise<void>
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

export { deepMergeRecord }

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
  promoteCanvasProjection(from, sessionFile)
  const store = useCanvasStore.getState()
  store.rebindSessionSurfaces(from, sessionFile)
  void ipcClient.invoke('canvas.hub.rebindSession', {
    fromSessionFile: from, toSessionFile: sessionFile, workspaceRoot,
  }).catch(() => console.warn('[canvas] Could not migrate draft board assets'))
}

export { isSurfaceVisibleInSession }

export function selectVisibleSurfaces(
  surfaces: readonly CanvasSurface[],
  currentSessionFile: string | null | undefined,
  showAllSessions = false,
): CanvasSurface[] {
  return surfaces.filter(s => isSurfaceVisibleInSession(s, currentSessionFile, showAllSessions))
}

export function selectHiddenSessionCount(
  surfaces: readonly CanvasSurface[],
  currentSessionFile: string | null | undefined,
): number {
  let count = 0
  for (const s of surfaces) {
    if (!isSurfaceVisibleInSession(s, currentSessionFile) && !isLocalReviewSurface(s)) count++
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

// Preserve the desktop player's extension and fragment rules for legacy media.
export function normalizeIncomingSurfaceToBoard(
  kind: CanvasSurfaceKind,
  title: string,
  payload: CanvasSurfacePayload,
  defaultScope: 'user' | 'ai',
): CanvasBoardPayload {
  return normalizeSurface(kind, title, payload, defaultScope, inferMediaKindFromPath)
}

// A peer can disappear before its final pen-up frame. Keep previews only while
// their board instance is live, the tip is uncommitted and peers are present.
function boardInventory(state: CanvasState, surfaces: CanvasSurface[], peers?: Record<string, number>) {
  const previous = new Map(state.surfaces.map(s => [s.id, s]))
  const activePeersByBoard: CanvasState['activePeersByBoard'] = {}
  const ephemeralStrokesByBoard: CanvasState['ephemeralStrokesByBoard'] = {}
  for (const board of surfaces) {
    const { id, hub } = board
    const old = previous.get(id)
    previous.delete(id)
    const same = old === board || (hub && old?.hub?.epoch === hub.epoch && old.hub.instance === hub.instance)
    const count = peers ? peers[id] : same ? state.activePeersByBoard[id] : 0
    if (count) activePeersByBoard[id] = count
    const frames = state.ephemeralStrokesByBoard[id]
    if (!same || !frames || (peers && !(count >= 2))) continue
    if (old === board) {
      ephemeralStrokesByBoard[id] = frames
      continue
    }
    const remaining = { ...frames }
    for (const stroke of (board.payload as CanvasBoardPayload).strokes ?? []) delete remaining[stroke.id]
    if (Object.keys(remaining).length) ephemeralStrokesByBoard[id] = remaining
  }
  for (const id of previous.keys()) {
    forgetBoard(id)
    forgetBoardHistory(id)
  }
  return { surfaces, activePeersByBoard, ephemeralStrokesByBoard }
}

// A full inventory proves absence for all IDs at its cursor. Between inventories
// only a removal of this exact board can prove absence (seq is shared by all boards).
let inventory: Pick<CanvasHubStateSyncEvent, 'epoch' | 'seq'> | undefined
const removed = new Map<string, { epoch: string; seq: number }>()
function wasRemoved(id: string, event: { epoch: string; seq: number }): boolean {
  const at = removed.get(id) ?? inventory
  return at?.epoch === event.epoch && event.seq <= at.seq
}

let suppressHubForwarding = false
let localOpCounter = 0
const closingBoards = new Set<string>()

function viewingSession(state: CanvasState): string | null {
  return currentRendererActor() === 'popout' ? state.mirroredSessionFile : selectCanvasSession(useUIStore.getState())
}

export function markCanvasInteraction(surfaceId?: string) {
  const state = useCanvasStore.getState()
  const id = surfaceId ?? state.activeSurfaceId
  if (!id || id !== state.activeSurfaceId || (state.heldSurfaceId === id && !state.unreadSurfaceIds.includes(id))) return
  useCanvasStore.setState(rememberBoard(state, id, viewingSession(state), true))
}

function requestClose(boards: CanvasSurface[]) {
  const pending = boards.filter(board => !closingBoards.has(board.id))
  if (!pending.length) return
  for (const { id } of pending) closingBoards.add(id)
  // Close exactly the tabs the user saw, even if more deliveries arrive meanwhile.
  void Promise.all(pending.map(async board => {
    try {
      const result = await ipcClient.invoke('canvas.hub.remove', {
        boardId: board.id, expected: board.hub && { epoch: board.hub.epoch, instance: board.hub.instance },
      })
      return !!result?.ok && result.removed?.includes(board.id)
    } catch {
      return false
    } finally {
      closingBoards.delete(board.id)
    }
  })).then(async ok => {
    const closed = pending.filter((_, i) => ok[i])
    const { notifyCanvasClosed } = await import('./canvas-library-actions')
    notifyCanvasClosed(closed, pending.length - closed.length)
  })
}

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
      recentSurfaceIds: [],
      heldSurfaceId: null,
      unreadSurfaceIds: [],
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
        forgetBoard(input.id)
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
        // The renderer never publishes a writable tab before Main has acknowledged creation.
        if (!suppressHubForwarding && hasDesktopBridge()) {
          const ws = useUIStore.getState().currentWorkspace || get().mirroredWorkspaceRoot || null
          void ipcClient.invoke('canvas.hub.present', {
            id: nextSurface.id, title: nextSurface.title, subtitle: nextSurface.subtitle,
            kind: 'board', payload: nextSurface.payload, source: nextSurface.source,
            pinned: nextSurface.pinned, sessionFile: nextSurface.sessionFile ?? null,
            workspaceRoot: ws, badge: nextSurface.badge, focus: input.focus,
          }).then(result => {
            if (!result?.ok) throw new Error('save_failed')
          }).catch(async () => {
            const { canvasLibraryError } = await import('./canvas-library-actions')
            const { toast } = await import('sonner')
            toast.error(canvasLibraryError('save_failed'))
          })
          return nextSurface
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
            ...boardInventory(s, surfaces),
            activeSurfaceId: nextActive,
            activeSurfaceIdBySession:
              input.focus === false
                ? s.activeSurfaceIdBySession
                : { ...s.activeSurfaceIdBySession, [sessionBucket]: nextSurface.id },
          }
        })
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
          hub: existing.hub && { ...existing.hub, state: 'saving' },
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
          const outgoing = { ...patch, actor, opId }
          const edit = trackEdit(existing, outgoing, () => { void get().refreshBoard(id) })
          const ws = useUIStore.getState().currentWorkspace || get().mirroredWorkspaceRoot || null
          void ipcClient.invoke('canvas.hub.patch', {
            boardId: id, patch: outgoing, workspaceRoot: ws, ackOnly: true,
            expected: existing.hub && { epoch: existing.hub.epoch, instance: existing.hub.instance },
          }).then(res => {
            if (!res?.ok || res.duplicate) edit?.expire()
            else edit?.accepted(res.seq)
          }).catch(() => edit?.expire())
        }
        return updated
      },

      removeSurface: (id) => {
        const board = get().surfaces.find(s => s.id === id)
        if (!board) return false
        if (!suppressHubForwarding && hasDesktopBridge()) {
          requestClose([board])
          return true
        }
        set(s => {
          const surfaces = s.surfaces.filter(item => item.id !== id)
          return { ...boardInventory(s, surfaces), ...remainingNavigation(s, surfaces, viewingSession(s)) }
        })
        return true
      },

      clearNonPinned: (scopeSessionFile, scope = 'session') => {
        const cur = get().surfaces
        const eligible = cur.filter(s => canClearSurface(s, scopeSessionFile, scope))
        if (!eligible.length) return 0
        if (!suppressHubForwarding && hasDesktopBridge()) {
          requestClose(eligible)
        } else {
          const kept = cur.filter(s => !canClearSurface(s, scopeSessionFile, scope))
          set(s => ({ ...boardInventory(s, kept), ...remainingNavigation(s, kept, viewingSession(s)) }))
        }
        return eligible.length
      },

      selectSurface: (id, manual = true, markRead = true) =>
        set((s) => {
          const target = s.surfaces.find((item) => item.id === id)
          if (!target) return s
          const navigation = rememberBoard(s, id, viewingSession(s), manual)
          return markRead ? navigation : { ...navigation, unreadSurfaceIds: s.unreadSurfaceIds }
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
            if (item.pinned && !isLocalReviewSurface(item)) return item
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
        const board = get().surfaces.find(item => item.id === id)
        if (board) get().updateSurface(id, { pinned: !board.pinned })
      },

      setLayoutMode: (layoutMode) => set({ layoutMode }),

      setShowAllSessions: (showAllSessions) => set({ showAllSessions }),

      setProtocolDrawerOpen: (protocolDrawerOpen) => set({ protocolDrawerOpen }),

      setPopoutState: (popoutOpen, popoutAlwaysOnTop) => set({ popoutOpen, popoutAlwaysOnTop }),

      applyPopoutSync: (event) =>
        set((s) => ({
          ...(event.surfaces && boardInventory(s, event.surfaces.map(item =>
            reconcileBoard(item, s.surfaces.find(old => old.id === item.id))))),
          ...(event.view && event.activeSurfaceId
            ? rememberBoard(s, event.activeSurfaceId, event.sessionFile ?? null, event.view.held)
            : { activeSurfaceId: event.activeSurfaceId !== undefined ? event.activeSurfaceId : s.activeSurfaceId }),
          showAllSessions: typeof event.showAllSessions === 'boolean' ? event.showAllSessions : s.showAllSessions,
          ...(event.source === 'main' && {
            mirroredWorkspaceRoot: event.workspaceRoot !== undefined ? event.workspaceRoot : s.mirroredWorkspaceRoot,
            mirroredSessionFile: event.sessionFile !== undefined ? event.sessionFile : s.mirroredSessionFile,
            mirroredAiRunState: event.aiRunState ?? s.mirroredAiRunState,
          }),
        })),

      applyHubState: (event) => {
        const { epoch, seq } = event
        if (inventory?.epoch === epoch && inventory.seq > seq) return
        suppressHubForwarding = true
        try {
          for (const [id, at] of removed) if (at.epoch !== epoch || at.seq <= seq) removed.delete(id)
          inventory = { epoch, seq }
          set((s) => {
            const previous = new Map(s.surfaces.map(b => [b.id, b]))
            const surfaces = event.surfaces.filter(item => !removed.has(item.id)).map(item => {
              const live = previous.get(item.id)
              previous.delete(item.id)
              return reconcileBoard(item, live)
            })
            for (const board of previous.values()) {
              if (board.hub?.epoch === epoch && board.hub.seq > seq) surfaces.push(board)
            }
            const navigation = remainingNavigation(s, surfaces, viewingSession(s), event.activeSurfaceId)
            return { ...boardInventory(s, surfaces, event.activePeersByBoard), ...navigation }
          })
        } finally {
          suppressHubForwarding = false
        }
      },

      applyHubPresence: (peers) => set(s => boardInventory(s, s.surfaces, peers)),

      applyHubInk: (event) => {
        const { boardId, epoch, instance, seq, baseSeq, stroke, opId, updatedAt, activePeerCount, state } = event
        const live = get().surfaces.find(s => s.id === boardId)
        if (!live && wasRemoved(boardId, event)) return
        const base = live && confirmedBoard(live)
        if (base?.hub?.epoch === epoch && base.hub.seq >= seq) return
        if (!base?.hub || base.hub.epoch !== epoch || base.hub.instance !== instance || base.hub.seq !== baseSeq) {
          void get().refreshBoard(boardId)
          return
        }
        const previous = base.payload as CanvasBoardPayload
        const payload = { ...previous, strokes: [...(previous.strokes ?? []), stroke] }
        if (event.filePath) payload.filePath = event.filePath
        get().applyHubPatch({
          type: 'canvas-hub-patch', boardId, epoch, seq, appendBase: baseSeq, activePeerCount,
          surface: { ...base, payload, updatedAt, hub: { epoch, instance, seq, state } },
          patch: { opId, upsertStrokes: [stroke] },
        })
      },

      applyHubPatch: (event, revealOnFocus = true) => {
        suppressHubForwarding = true
        try {
          const live = get().surfaces.find(item => item.id === event.boardId)
          if (!live && wasRemoved(event.boardId, event)) return
          if (live?.hub?.epoch === event.epoch && live.hub.seq > event.seq) return
          const incomingSurface = reconcileBoard(event.surface, live, event)
          const state = get()
          const session = viewingSession(state)
          const current = state.surfaces.find(item => item.id === state.activeSurfaceId &&
            isSurfaceVisibleInSession(item, session, state.showAllSessions))
          const dock = useRightDockStore.getState()
          const ui = useUIStore.getState()
          const popout = currentRendererActor() === 'popout'
          const visible = popout || (!state.popoutOpen && !ui.rightPanelCollapsed &&
            (dock.topActive === 'canvas' || dock.bottomActive === 'canvas'))
          const { follow, preserve, replace } = deliveryNavigation(state, current, incomingSurface, {
            focus: Boolean(event.patch.focus || incomingSurface.library?.refresh),
            local: event.patch.actor === 'desktop' || event.patch.actor === 'popout',
            foreground: isForegroundEvent(incomingSurface.sessionFile),
            visible, browsing: isCanvasLibraryBusy(),
            hidden: (!popout && state.popoutOpen) || (typeof document !== 'undefined' && document.hidden),
          })
          if (incomingSurface.library?.refresh && !live) {
            const previous = state.surfaces.find(item => item.id === incomingSurface.library?.previousBoardId)
            if (previous) continueReviewSelection(previous, incomingSurface)
          }
          if (preserve && current?.library && visible) {
            showCanvasPrevious({
              sessionFile: current.sessionFile ?? null,
              workspaceRoot: current.library.workspaceRoot ?? state.mirroredWorkspaceRoot ?? (ui.currentWorkspace || null),
            }, current)
          }
          set((s) => {
            const idx = s.surfaces.findIndex((item) => item.id === event.boardId)
            const previousId = !live && incomingSurface.library?.previousBoardId
            const oldIndex = previousId ? s.surfaces.findIndex(item => item.id === previousId) : -1
            const carry = oldIndex >= 0 ? compatibleViewport(s.surfaces[oldIndex], incomingSurface) : undefined
            const mergedSurface: CanvasSurface = {
              ...incomingSurface,
              interactionState: idx >= 0 ? s.surfaces[idx].interactionState : carry ?? incomingSurface.interactionState,
            }
            const slot = idx >= 0 ? idx : oldIndex
            const nextSurfaces = slot >= 0
              ? s.surfaces.map((item, i) => (i === slot ? mergedSurface : item))
              : [...s.surfaces, mergedSurface]
            const activePeersByBoard = { ...s.activePeersByBoard, [event.boardId]: event.activePeerCount }
            // No inventory or stroke scan on the normal local append path.
            const boards = s.ephemeralStrokesByBoard[event.boardId]
              ? boardInventory(s, nextSurfaces, activePeersByBoard)
              : { surfaces: nextSurfaces, activePeersByBoard }
            if (follow) {
              return { ...boards, ...rememberBoard(s, event.boardId, session, incomingSurface.source === 'user') }
            }
            if (live) return boards
            const id = mergedSurface.id
            const activeSurfaceId = replace ? id : s.activeSurfaceId ??
              (!mergedSurface.sessionFile || isSurfaceVisibleInSession(mergedSurface, session, s.showAllSessions) ? id : null)
            const unread = s.unreadSurfaceIds.filter(old => old !== previousId && old !== id)
            const unreadSurfaceIds = mergedSurface.source === 'ai' || event.patch.actor === 'mobile' ? [...unread, id] : unread
            return {
              ...boards, activeSurfaceId, unreadSurfaceIds,
              ...(previousId && {
                recentSurfaceIds: s.recentSurfaceIds.map(old => old === previousId ? id : old),
                activeSurfaceIdBySession: Object.fromEntries(Object.entries(s.activeSurfaceIdBySession)
                  .map(([bucket, old]) => [bucket, old === previousId ? id : old])),
                heldSurfaceId: s.heldSurfaceId === previousId ? id : s.heldSurfaceId,
              }),
            }
          })
          if (follow && revealOnFocus && currentRendererActor() === 'desktop' && !state.popoutOpen) {
            revealCanvasStage()
          }
        } finally {
          suppressHubForwarding = false
        }
      },

      refreshBoard: async (id) => {
        const current = get().surfaces.find(s => s.id === id)
        try {
          const result = await ipcClient.invoke('canvas.hub.hydrate', {})
          const surface = (result.surfaces as CanvasSurface[]).find(b => b.id === id)
          const live = get().surfaces.find(s => s.id === id)
          if (!current && !live && surface) {
            get().applyHubPatch({ type: 'canvas-hub-patch', epoch: result.epoch, seq: surface.hub?.seq ?? result.seq,
              boardId: id, patch: {}, surface, activePeerCount: result.activePeersByBoard?.[id] ?? 0 })
            return
          }
          if (!current || !live || live.hub?.instance !== current.hub?.instance) return
          if (surface) {
            const updated = reconcileBoard(surface, live)
            set(s => boardInventory(s, s.surfaces.map(b => b === live ? { ...updated, interactionState: b.interactionState } : b)))
          } else {
            get().applyHubRemoved({ type: 'canvas-hub-removed', epoch: result.epoch, seq: result.seq, removedIds: [id], activeSurfaceId: result.activeSurfaceId })
          }
        } catch {
          set(s => ({ surfaces: s.surfaces.map(b => b === current && b.hub ? { ...b, hub: { ...b.hub, state: 'error' } } : b) }))
        }
      },

      applyHubSave: (event) => {
        const live = get().surfaces.find(s => s.id === event.boardId)
        const item = live && confirmedBoard(live)
        const revision = item?.hub
        if (!item || !revision || revision.epoch !== event.epoch || revision.seq !== event.seq ||
            revision.instance !== event.instance) return
        const payload = item.payload as CanvasBoardPayload
        const updated = {
          ...item,
          hub: { ...revision, state: event.state },
          payload: event.filePath && event.filePath !== payload.filePath ? { ...payload, filePath: event.filePath } : payload,
        }
        const result = reconcileBoard(updated, live)
        set(s => ({ surfaces: s.surfaces.map(surface => surface === live ? result : surface) }))
      },

      applyHubRemoved: (event) => {
        suppressHubForwarding = true
        try {
          const rm = new Set(event.removedIds.filter(id => {
            const revision = get().surfaces.find(item => item.id === id)?.hub
            return revision ? revision.epoch === event.epoch && revision.seq <= event.seq : !wasRemoved(id, event)
          }))
          if (!rm.size) return
          for (const id of rm) removed.set(id, { epoch: event.epoch, seq: event.seq })
          set((s) => {
            const surfaces = s.surfaces.filter((item) => !rm.has(item.id))
            return {
              ...boardInventory(s, surfaces),
              ...remainingNavigation(s, surfaces, viewingSession(s), event.activeSurfaceId),
            }
          })
        } finally {
          suppressHubForwarding = false
        }
      },

      applyHubEphemeral: (frame) => {
        if (frame.actorId === currentRendererActor()) return
        const { boardId, strokeId } = frame
        const { ephemeralStrokesByBoard, surfaces } = get()
        const current = ephemeralStrokesByBoard[boardId]
        const end = frame.ended || frame.points.length === 0
        if (end ? !current?.[strokeId] : !current && !surfaces.some(b => b.id === boardId)) return
        const next = { ...ephemeralStrokesByBoard }
        if (end) {
          const remaining = { ...current }
          delete remaining[strokeId]
          if (Object.keys(remaining).length) next[boardId] = remaining
          else delete next[boardId]
        } else next[boardId] = { ...current, [strokeId]: frame }
        set({ ephemeralStrokesByBoard: next })
      },

      recordInteraction: async (id, patch) => {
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
          await ipcClient.invoke('canvas.hub.interaction', { boardId: id, patch }).catch(() => {})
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
        surfaces: s.surfaces.filter(item => !item.library && !item.hub).slice(-MAX_PERSISTED_SURFACES).map((item) => ({
          ...item,
          payload: sanitizePayloadForPersist(item.kind, item.payload),
          hub: undefined,
          interactionState: undefined,
        })),
        activeSurfaceId: s.activeSurfaceId,
        activeSurfaceIdBySession: s.activeSurfaceIdBySession,
        recentSurfaceIds: s.recentSurfaceIds,
        unreadSurfaceIds: s.unreadSurfaceIds,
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
  const reviewVisible = () => {
    const state = useCanvasStore.getState()
    return isCanvasLibraryBusy() || document.querySelector('[data-review-host]') || state.surfaces.some(s =>
      (s.id === surfaceId || s.id === state.activeSurfaceId) && isLocalReviewSurface(s))
  }
  if (reviewVisible()) return null
  const el = document.querySelector<HTMLElement>(`[data-canvas-surface-id="${CSS.escape(surfaceId)}"]`)
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const shot = await captureCanvasRectPng(rect, { maxWidth: 1600, format: 'png' })
  return shot && el.isConnected && !reviewVisible() ? { data: shot.data, mimeType: shot.mimeType } : null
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
    if (event.tool === 'canvas_read' && args.view === 'guide') return replyText(CANVAS_GUIDE)
    const target = store.surfaces.find(s => s.id === String(args.id ?? '').trim())
    if (event.tool !== 'canvas_read' && isLocalReviewSurface(target)) return replyText('review_readonly', true)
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
      replyText(canvasReceipt(surface, args, {
        id: surface.id, focus: shouldFocusForeground, backgrounded: wantsFocus && !foreground, state: 'placed',
      }))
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
      replyText(canvasReceipt(updated, args, { id: updated.id, update: true }))
      return
    }

    if (event.tool === 'canvas_read') {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      const allSessions = args.allSessions === true
      const scopeSession = event.sessionFile ?? selectCanvasSession(useUIStore.getState())
      const scoped = allSessions
        ? store.surfaces
        : selectVisibleSurfaces(store.surfaces, scopeSession, false)
      const list = scoped.filter(s => (!id || s.id === id) && !isLocalReviewSurface(s))
      const read = canvasReadResult(args, list, { activeId: store.activeSurfaceId, scope: scopeSession ?? null })
      if ('isError' in read) return replyText(read.text, true)
      const textPayload = read.text
      const targetId = id ? list[0]?.id : list.find(s => s.id === store.activeSurfaceId)?.id
      if (args.includeScreenshot === true && foreground && targetId && !isCanvasLibraryBusy()) {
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
        const removed = store.clearNonPinned(scopeSession, 'shared')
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
