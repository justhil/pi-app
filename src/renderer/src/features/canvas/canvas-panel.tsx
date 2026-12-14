import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  useAnchoredMenuPosition,
  useDismissContextMenu,
} from '@renderer/features/workspace/context-menu-shared'
import type {
  AdbDeviceInfo,
  CanvasBoardDocumentV1,
  CanvasBoardNode,
  CanvasBoardPayload,
  CanvasSurface,
} from '@shared/canvas-types'
import { canClearSurface, isLocalReviewSurface } from '@shared/canvas-types'
import type { ReviewPick, ReviewPickResult } from '@shared/canvas-review'
import { CANVAS_TOOL_DEFS } from '@shared/canvas-tools'
import {
  Boxes,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  GitFork,
  Image as ImageIcon,
  Layers,
  ListX,
  Monitor,
  MoreHorizontal,
  Music,
  Plus,
  RefreshCw,
  Smartphone,
  Sparkles,
  Upload,
  Wrench,
  X,
} from '@renderer/components/icons'
import { SessionPinGlyph } from '@renderer/lib/pinned-sessions'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  canvasPersistStorage,
  normalizeIncomingSurfaceToBoard,
  selectCanvasSession,
  selectHiddenSessionCount,
  selectVisibleSurfaces,
  useCanvasStore,
} from './canvas-store'
import { SpatialBoardSurface } from './surfaces/spatial-board-surface'
import { activateCanvasBoard, useCanvasLibrary } from './canvas-library'
import { describeWindowView } from './canvas-window-view'
import { CanvasResumeList } from './canvas-resume-list'
import { CanvasLibraryDialog } from './canvas-library-dialog'
import { CanvasHistoryWorkspace, CanvasLibraryButton, CanvasVersionsButton } from './canvas-library-history'
import { closeCanvasHistory, sameLibraryScope, useCanvasLibraryStore } from './canvas-library-store'
import './canvas-library.css'
import { computeBoardBounds, DEFAULT_NODE_SIZE } from './board-layout'
import { inferMediaKindFromPath } from './media-playback'
import {
  getActiveCanvasSessionFile,
  getActiveCanvasWorkspaceRoot,
  isCanvasPopoutWindowMode,
  openBoardDocumentInCanvas,
} from './canvas-bridge'

function BoardTabGlyph({ surface, className }: { surface: CanvasSurface; className?: string }) {
  const bp = surface.kind === 'board' ? (surface.payload as CanvasBoardPayload) : null
  const nodes = bp?.nodes ?? []
  if (nodes.length === 1) {
    switch (nodes[0].type) {
      case 'device-stream':
        return <Smartphone className={className} />
      case 'delegation-tree':
        return <GitFork className={className} />
      case 'ui-block':
        return <Sparkles className={className} />
      case 'html':
        return <FileCode2 className={className} />
      case 'diagram':
        return <Boxes className={className} />
      case 'image':
        return <ImageIcon className={className} />
      case 'audio':
      case 'video':
        return <Music className={className} />
      case 'note':
        return <FileText className={className} />
      default:
        return <Layers className={className} />
    }
  }
  return <Layers className={className} />
}

function SurfaceBody({ surface }: { surface: CanvasSurface }) {
  const unifiedSurface = useMemo<CanvasSurface>(() => {
    if (surface.kind === 'board') return surface
    return {
      ...surface,
      kind: 'board',
      payload: normalizeIncomingSurfaceToBoard(
        surface.kind,
        surface.title,
        surface.payload,
        surface.source === 'user' ? 'user' : 'ai',
      ),
    }
  }, [surface])
  return <SpatialBoardSurface surface={unifiedSurface} />
}

export function CanvasPanel({ isPopoutHost = false }: { isPopoutHost?: boolean } = {}) {
  const { t } = useTranslation()
  const stageId = useId()
  const allSurfaces = useCanvasStore((s) => s.surfaces)
  const activeSurfaceId = useCanvasStore((s) => s.activeSurfaceId)
  const showAllSessions = useCanvasStore((s) => s.showAllSessions)
  const protocolDrawerOpen = useCanvasStore((s) => s.protocolDrawerOpen)
  const popoutOpen = useCanvasStore((s) => s.popoutOpen)
  const mirroredSessionFile = useCanvasStore((s) => s.mirroredSessionFile)
  const presentSurface = useCanvasStore((s) => s.presentSurface)
  const updateSurface = useCanvasStore((s) => s.updateSurface)
  const heldSurfaceId = useCanvasStore(s => s.heldSurfaceId)
  const removeSurface = useCanvasStore((s) => s.removeSurface)
  const togglePinSurface = useCanvasStore((s) => s.togglePinSurface)
  const setShowAllSessions = useCanvasStore((s) => s.setShowAllSessions)
  const setProtocolDrawerOpen = useCanvasStore((s) => s.setProtocolDrawerOpen)
  const clearNonPinned = useCanvasStore((s) => s.clearNonPinned)

  const uiSessionFile = useUIStore(selectCanvasSession)
  const popout = isPopoutHost || isCanvasPopoutWindowMode()
  const historySessionFile = popout ? mirroredSessionFile : uiSessionFile
  const library = useCanvasLibrary(historySessionFile, popout, popout || !popoutOpen)
  const { history, directory, unread } = library
  const transferring = useCanvasLibraryStore(s => s.transferring)

  const canvasHeaderMode = useUIStore((s) => s.uiCustomization.shellCanvasHeaderMode)

  const surfaces = useMemo(
    () => selectVisibleSurfaces(allSurfaces, historySessionFile, showAllSessions),
    [allSurfaces, historySessionFile, showAllSessions],
  )
  const hiddenOtherSessionCount = useMemo(
    () => selectHiddenSessionCount(allSurfaces, historySessionFile),
    [allSurfaces, historySessionFile],
  )

  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [panelDragOver, setPanelDragOver] = useState(false)
  const [adbScanning, setAdbScanning] = useState(false)
  const [adbPickerDevices, setAdbPickerDevices] = useState<AdbDeviceInfo[] | null>(null)
  const [adbScanError, setAdbScanError] = useState<string | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const focusAfterClose = useRef<string>()
  const hadHistory = useRef(Boolean(history))
  const openMenuAtEnd = useRef(false)
  useDismissContextMenu(moreMenuOpen, moreMenuRef, () => setMoreMenuOpen(false), moreBtnRef)
  const moreMenuPos = useAnchoredMenuPosition(moreMenuOpen, moreBtnRef, moreMenuRef, { align: 'end', gap: 6 })

  const activeSurface = surfaces.find((s) => s.id === activeSurfaceId) ?? surfaces[0] ?? null
  const displayedId = history
    ? surfaces.find(surface => surface.library?.itemId === history.itemId)?.id
    : activeSurface?.id
  const clearScope = showAllSessions ? 'visible' : 'session'
  const closableCount = surfaces.filter(board => canClearSurface(board, historySessionFile, clearScope)).length
  const unreadIds = useMemo(() => new Set(unread), [unread])
  const recent = useMemo(() => !surfaces.length ? (library.catalog.data?.items ?? [])
    .filter(item => item.status === 'closed' && !item.latest.unavailable).slice(0, 3) : [],
  [surfaces.length, library.catalog.data])
  const showCanvasHeader =
    surfaces.length > 0 &&
    (canvasHeaderMode === 'always' ||
      (canvasHeaderMode === 'multi-only' &&
        (surfaces.length > 1 || protocolDrawerOpen || hiddenOtherSessionCount > 0 || showAllSessions)))

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const selected = panel.querySelector<HTMLButtonElement>('[data-canvas-tab][aria-selected="true"]')
    selected?.parentElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    const exited = hadHistory.current && !history
    hadHistory.current = Boolean(history)
    if (exited || (focusAfterClose.current && !useCanvasStore.getState().surfaces.some(board => board.id === focusAfterClose.current))) {
      focusAfterClose.current = undefined
      if (!directory && document.activeElement === document.body) {
        (selected ?? panel.querySelector<HTMLButtonElement>('[data-testid="canvas-library-trigger"]'))?.focus()
      }
    }
  }, [displayedId, surfaces.length, showCanvasHeader, history])

  useLayoutEffect(() => {
    if (!moreMenuOpen) return
    const entries = moreMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled')
    if (entries?.length) entries[openMenuAtEnd.current ? entries.length - 1 : 0].focus()
    openMenuAtEnd.current = false
  }, [moreMenuOpen])

  const changeSessionFilter = (all: boolean) => {
    setShowAllSessions(all)
    useCanvasStore.getState().restoreSessionActiveSurface(historySessionFile)
  }

  const closeTab = (id: string) => {
    if (panelRef.current?.contains(document.activeElement) || moreMenuRef.current?.contains(document.activeElement)) {
      focusAfterClose.current = id
    }
    removeSurface(id)
  }
  const handleTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Delete') {
      event.preventDefault()
      if (!event.repeat) closeTab(surfaces[index].id)
      return
    }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? surfaces.length - 1 :
      event.key === 'ArrowLeft' ? (index + surfaces.length - 1) % surfaces.length :
      event.key === 'ArrowRight' ? (index + 1) % surfaces.length : -1
    if (next < 0) return
    event.preventDefault()
    activateCanvasBoard(surfaces[next].id)
    panelRef.current?.querySelectorAll<HTMLButtonElement>('[data-canvas-tab]')[next]?.focus()
  }

  const stillInScope = () => sameLibraryScope(library.scope, {
    sessionFile: getActiveCanvasSessionFile(), workspaceRoot: getActiveCanvasWorkspaceRoot(),
  }) && useCanvasLibraryStore.getState().history === history

  const nextNonOverlappingPosition = (targetBoard: CanvasSurface): { x: number; y: number } => {
    const bp = targetBoard.payload as CanvasBoardPayload
    const bounds = computeBoardBounds(bp.nodes ?? [])
    if (!bounds) return { x: 40, y: 40 }
    return { x: Math.round(bounds.maxX + 36), y: Math.round(bounds.minY) }
  }

  const mountLiveDelegationTree = () => {
    setMoreMenuOpen(false)
    if (!history && activeSurface?.kind === 'board') {
      const bp = activeSurface.payload as CanvasBoardPayload
      const existingNode = (bp.nodes ?? []).find((n) => n.type === 'delegation-tree')
      if (existingNode) {
        updateSurface(activeSurface.id, { focusNodeId: existingNode.id })
        return
      }
      const pos = nextNonOverlappingPosition(activeSurface)
      const node: CanvasBoardNode = {
        id: `delegation-${Date.now().toString(36)}`,
        type: 'delegation-tree',
        x: pos.x,
        y: pos.y,
        w: DEFAULT_NODE_SIZE['delegation-tree'].w,
        h: DEFAULT_NODE_SIZE['delegation-tree'].h,
        title: t('canvas:liveDelegationTree'),
        delegationPayload: { source: 'live', title: t('canvas:liveDelegationTree') },
        trustScope: 'user',
      }
      updateSurface(activeSurface.id, { upsertNodes: [node], focusNodeId: node.id })
      return
    }
    closeCanvasHistory()
    presentSurface({
      id: 'live-delegation-tree-' + crypto.randomUUID(),
      title: t('canvas:liveDelegationTree'),
      kind: 'delegation-tree',
      payload: { source: 'live', title: t('canvas:liveDelegationTree') },
      source: 'user',
      sessionFile: historySessionFile ?? null,
      focus: true,
    })
  }

  const createSpatialBoard = () => {
    closeCanvasHistory()
    presentSurface({
      id: 'board-' + crypto.randomUUID(),
      title: t('canvas:panel.spatialBoardTitle'),
      kind: 'board',
      payload: { layout: 'free', nodes: [], edges: [], strokes: [] },
      source: 'user',
      sessionFile: historySessionFile ?? null,
      focus: true,
    })
    setMoreMenuOpen(false)
  }

  const pickReview = async (reviewWindow?: ReviewPick['reviewWindow']) => {
    setMoreMenuOpen(false)
    try {
      const panel = moreBtnRef.current?.closest<HTMLElement>('[data-pi-slot="ai-canvas-panel"]')
      const result: ReviewPickResult = await ipcClient.invoke('canvas.review.pick', {
        boardId: crypto.randomUUID(), title: reviewWindow === 'app' ? t('canvas:review.live.app') : reviewWindow ? 'Blender' : t('canvas:review.title'), reviewWindow,
        wide: !!panel && panel.clientWidth >= Math.max(880, panel.clientHeight * 1.15),
        workspaceRoot: getActiveCanvasWorkspaceRoot(), sessionFile: getActiveCanvasSessionFile(),
      } satisfies ReviewPick)
      if (result?.ok) {
        if (stillInScope()) closeCanvasHistory()
      }
      else if (!result?.cancelled) {
        toast.error(t(result?.error === 'review_size' ? 'canvas:review.tooLarge' : 'canvas:review.invalid'))
      }
    } catch {
      toast.error(t('canvas:review.unavailable'))
    }
  }

  const pickOpenCanvasBoardFile = async () => {
    setMoreMenuOpen(false)
    try {
      const res = await ipcClient.invoke('canvas.board.pickOpen', {
        workspaceRoot: getActiveCanvasWorkspaceRoot(),
      })
      if (res?.cancelled || !stillInScope()) return
      if (!res?.ok || !res.document) {
        const errCode = String(res?.error || 'open_failed')
        toast.error(errCode === 'board_document_too_large' || errCode === 'file_too_large'
          ? t('canvas:fileTooLarge')
          : t('canvas:fileReadFailed', { error: errCode }))
        return
      }
      closeCanvasHistory()
      openBoardDocumentInCanvas(res.document as CanvasBoardDocumentV1, { reveal: false })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const openPopoutWindow = async () => {
    setMoreMenuOpen(false)
    canvasPersistStorage?.flush()
    const cs = useCanvasStore.getState()
    const ui = useUIStore.getState()
    try {
      const reply = await ipcClient.invoke('canvas.popout.open', {
        view: describeWindowView(),
        activeSurfaceId: cs.activeSurfaceId,
        showAllSessions: cs.showAllSessions,
        workspaceRoot: getActiveCanvasWorkspaceRoot(),
        sessionFile: getActiveCanvasSessionFile(),
        aiRunState: {
          running: Boolean(ui.streamingAssistantId || ui.runState.status === 'running'),
          updatedAt: Date.now(),
        },
      })
      if (!reply.ok) toast.message(t('canvas:library.error.busy'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const recallFromPopout = async () => {
    try {
      const reply = await ipcClient.invoke('canvas.popout.close', {})
      if (!reply.ok) toast.message(t('canvas:library.error.busy'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const mountLocalMediaPaths = async (paths: string[]) => {
    const registered: Array<{ absPath: string; fileName: string; mediaKind: 'audio' | 'video' | 'image' }> = []
    const ws = getActiveCanvasWorkspaceRoot()
    const sessionFile = historySessionFile ?? getActiveCanvasSessionFile()
    for (const filePath of paths) {
      const inferred = inferMediaKindFromPath(filePath)
      if (inferred === 'image') {
        const ingested = await ipcClient.invoke('canvas.asset.ingestFile', {
          filePath,
          sessionFile,
          workspaceRoot: ws,
        })
        if (ingested?.ok && typeof ingested.assetPath === 'string') {
          registered.push({
            absPath: ingested.assetPath,
            fileName: String(ingested.fileName || filePath.split(/[\\/]/).pop() || 'image'),
            mediaKind: 'image',
          })
          continue
        }
      }
      const res = await ipcClient.invoke('canvas.media.register', {
        filePath,
        workspaceRoot: ws,
        sessionFile,
        trustScope: 'user',
      })
      if (res?.ok && typeof res.absPath === 'string' && res.mediaKind) {
        registered.push({
          absPath: res.absPath,
          fileName: String(res.fileName || res.absPath.split(/[\\/]/).pop() || 'media'),
          mediaKind: res.mediaKind as 'audio' | 'video' | 'image',
        })
      }
    }
    if (registered.length === 0) {
      toast.error(t('canvas:panel.unsupportedMediaFiles'))
      return
    }
    const newNodes = registered.map((item, idx) => ({
      id: `${item.mediaKind}-${Date.now().toString(36)}-${idx}`,
      type: item.mediaKind,
      w: DEFAULT_NODE_SIZE[item.mediaKind].w,
      h: DEFAULT_NODE_SIZE[item.mediaKind].h,
      title: item.fileName,
      filePath: item.absPath,
      trustScope: 'user' as const,
    }))
    // Unified Board-first model: if the active surface is already a board, append cleanly onto it;
    // otherwise create a single spatial board (1 file auto-fits cleanly; dropping more adds side-by-side).
    if (!stillInScope()) return
    if (!history && activeSurface?.kind === 'board') {
      updateSurface(activeSurface.id, { upsertNodes: newNodes })
      return
    }
    closeCanvasHistory()
    presentSurface({
      id: 'board-' + crypto.randomUUID(),
      title:
        registered.length === 1
          ? registered[0].fileName
          : t('canvas:panel.mediaBoardTitle', { count: registered.length }),
      kind: 'board',
      payload: {
        layout: registered.length === 1 ? 'free' : 'grid',
        nodes: newNodes,
        edges: [],
      },
      source: 'user',
      sessionFile: historySessionFile ?? null,
      focus: true,
    })
  }

  const pickLocalMediaForCanvas = async () => {
    setMoreMenuOpen(false)
    try {
      const res = await ipcClient.invoke('canvas.media.pick', {})
      if (!stillInScope() || !res?.ok || !Array.isArray(res.items) || res.items.length === 0) return
      const paths = res.items
        .map((it: { absPath?: string }) => it.absPath)
        .filter((p: unknown): p is string => typeof p === 'string' && p.length > 0)
      if (paths.length > 0) await mountLocalMediaPaths(paths)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const mountAdbDevice = (device: AdbDeviceInfo) => {
    const devPayload = {
      deviceName: device.model || device.serial,
      serial: device.serial,
      platform: 'android' as const,
      resolution: device.resolution ?? { width: 1080, height: 2400 },
      streamMode: 'adb-screencap' as const,
      autoStream: true,
      controlMode: 'control' as const,
      battery: device.battery,
      activeApp: device.activeApp,
      status: 'connecting' as const,
    }
    if (!history && activeSurface?.kind === 'board') {
      const bp = activeSurface.payload as CanvasBoardPayload
      const existingNode = (bp.nodes ?? []).find(
        (n) => n.type === 'device-stream' && n.devicePayload?.serial === device.serial,
      )
      if (existingNode) {
        updateSurface(activeSurface.id, { focusNodeId: existingNode.id })
        setAdbPickerDevices(null)
        setAdbScanError(null)
        return
      }
      const pos = nextNonOverlappingPosition(activeSurface)
      const node: CanvasBoardNode = {
        id: `adb-${device.serial}`,
        type: 'device-stream',
        x: pos.x,
        y: pos.y,
        w: DEFAULT_NODE_SIZE['device-stream'].w,
        h: DEFAULT_NODE_SIZE['device-stream'].h,
        title: device.model || device.serial,
        devicePayload: devPayload,
        trustScope: 'user',
      }
      updateSurface(activeSurface.id, { upsertNodes: [node], focusNodeId: node.id })
      setAdbPickerDevices(null)
      setAdbScanError(null)
      return
    }
    closeCanvasHistory()
    presentSurface({
      id: 'adb-' + crypto.randomUUID(),
      title: device.model || device.serial,
      subtitle: device.serial,
      kind: 'device-stream',
      payload: devPayload,
      source: 'user',
      pinned: true,
      sessionFile: historySessionFile ?? null,
      focus: true,
    })
    setAdbPickerDevices(null)
    setAdbScanError(null)
  }

  const scanAndConnectAdb = async () => {
    setMoreMenuOpen(false)
    setAdbScanning(true)
    setAdbScanError(null)
    try {
      const res = await ipcClient.invoke('canvas.adb.listDevices', {})
      if (!stillInScope()) return
      if (!res?.ok) {
        const msg =
          res?.error === 'adb_not_found'
            ? t('canvas:adb.notFound')
            : String(res?.error || t('canvas:adb.scanFailed'))
        setAdbScanError(msg)
        toast.error(msg)
        return
      }
      const online = ((res.devices ?? []) as AdbDeviceInfo[]).filter((d) => d.state === 'device')
      if (online.length === 0) {
        const msg = t('canvas:adb.noDevices')
        setAdbScanError(msg)
        toast.message(msg)
        return
      }
      if (online.length === 1) {
        mountAdbDevice(online[0])
        return
      }
      setAdbPickerDevices(online)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setAdbScanError(msg)
      toast.error(msg)
    } finally {
      setAdbScanning(false)
    }
  }

  const renderOverflowMenu = () => (
    <div className="relative">
      <button
        ref={moreBtnRef}
        type="button"
        onClick={() => setMoreMenuOpen((v) => !v)}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          openMenuAtEnd.current = event.key === 'ArrowUp'
          setMoreMenuOpen(true)
        }}
        aria-expanded={moreMenuOpen}
        aria-haspopup="menu"
        title={t('canvas:panel.options')}
        aria-label={t('canvas:panel.options')}
        className={cn(
          'flex h-6 w-6 items-center justify-center rounded-md transition-colors',
          moreMenuOpen
            ? 'bg-foreground/[0.08] text-foreground'
            : 'text-foreground-secondary/75 hover:bg-foreground/[0.05] hover:text-foreground',
        )}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      {moreMenuOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={moreMenuRef}
              role="menu"
              aria-label={t('canvas:panel.options')}
              data-browser-overlay=""
              style={moreMenuPos}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={event => {
                if (event.key === 'Escape' || event.key === 'Tab') {
                  if (event.key === 'Escape') event.preventDefault()
                  event.stopPropagation()
                  setMoreMenuOpen(false)
                  moreBtnRef.current?.focus()
                  return
                }
                if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
                event.preventDefault()
                const entries = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'))
                const index = entries.findIndex(entry => entry === document.activeElement)
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 :
                  (index + entries.length + (event.key === 'ArrowDown' ? 1 : -1)) % entries.length
                entries[next]?.focus()
              }}
              className="canvas-library-menu electron-no-drag fixed z-[500] w-[min(254px,94vw)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-border/65 bg-popover p-1 text-[12px] text-popover-foreground shadow-xl"
            >
              {(surfaces.length === 1 || !showCanvasHeader) && activeSurface && !history && <>
                <button type="button" role="menuitem" onClick={() => { togglePinSurface(activeSurface.id); setMoreMenuOpen(false) }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)]">
                  <SessionPinGlyph className="size-3 shrink-0" filled={Boolean(activeSurface.pinned)} />
                  <span className="truncate">{t(activeSurface.pinned ? 'canvas:panel.unpinNamed' : 'canvas:panel.pinNamed', { title: activeSurface.title })}</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { closeTab(activeSurface.id); setMoreMenuOpen(false) }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)]">
                  <X className="size-3 shrink-0" /><span className="truncate">{t('canvas:panel.closeNamed', { title: activeSurface.title })}</span>
                </button>
              </>}
              {activeSurface && !history && (
                <button type="button" role="menuitem" data-testid="canvas-follow"
                  onClick={() => { activateCanvasBoard(activeSurface.id, heldSurfaceId !== activeSurface.id); setMoreMenuOpen(false) }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]">
                  <Eye className="size-3.5 shrink-0 text-foreground-secondary" />
                  {t(heldSurfaceId === activeSurface.id ? 'canvas:library.follow' : 'canvas:library.hold')}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={createSpatialBoard}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <Layers className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:panel.newSpatialBoard')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-open-review=""
                onClick={() => void pickReview()}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <Layers className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:review.open')}</span>
              </button>
              {window.piDesktop?.platform === 'win32' && <button type="button" role="menuitem" data-open-window=""
                onClick={() => void pickReview('app')}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]">
                <Monitor className="size-3.5 text-foreground-secondary" />
                <span>{t('canvas:review.live.app')}</span>
              </button>}
              {window.piDesktop?.platform === 'win32' && <button type="button" role="menuitem" data-open-blender=""
                onClick={() => void pickReview('blender')}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]">
                <Monitor className="size-3.5 text-foreground-secondary" />
                <span>{t('canvas:review.live.open')}</span>
              </button>}
              <button
                type="button"
                role="menuitem"
                onClick={() => void pickOpenCanvasBoardFile()}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:panel.openCanvasFile', '打开 .canvas.json…')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void pickLocalMediaForCanvas()}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <Music className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:panel.mountLocalMediaMenu')}</span>
              </button>
              {!isPopoutHost ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void openPopoutWindow()}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-foreground-secondary" />
                  <span>{t('canvas:panel.popoutWindow', '弹出独立窗口')}</span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={mountLiveDelegationTree}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <GitFork className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:panel.mountDelegationTree')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={adbScanning}
                onClick={() => void scanAndConnectAdb()}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                {adbScanning ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-foreground-secondary" />
                ) : (
                  <Smartphone className="h-3.5 w-3.5 text-foreground-secondary" />
                )}
                <span>{t('canvas:panel.connectAdb')}</span>
              </button>
              <div className="my-1 h-px bg-border/45" />
              {hiddenOtherSessionCount > 0 || showAllSessions ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    changeSessionFilter(!showAllSessions)
                    setMoreMenuOpen(false)
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                >
                  <Layers className="h-3.5 w-3.5 text-foreground-secondary" />
                  <span>
                    {showAllSessions
                      ? t('canvas:panel.onlyCurrentSessionCanvases')
                      : t('canvas:panel.showAllSessions', { count: hiddenOtherSessionCount })}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProtocolDrawerOpen(!protocolDrawerOpen)
                  setMoreMenuOpen(false)
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
              >
                <Wrench className="h-3.5 w-3.5" />
                <span>{protocolDrawerOpen ? t('canvas:panel.hideProtocol') : t('canvas:panel.showProtocol')}</span>
              </button>
              {closableCount > 0 ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="canvas-close-unpinned"
                  onClick={() => {
                    setMoreMenuOpen(false)
                    clearNonPinned(historySessionFile, clearScope)
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
                >
                  <ListX className="size-3.5 shrink-0" />
                  <span>{t(showAllSessions ? 'canvas:library.closeVisible' : 'canvas:library.closeSession', { count: closableCount })}</span>
                </button>
              ) : null}
              {!showCanvasHeader && surfaces.length > 1 && (
                <div role="group" aria-label={t('canvas:panel.views')} className="mt-1 border-t border-border/60 pt-1">
                  {surfaces.map(board => (
                    <button key={board.id} type="button" role="menuitem" aria-current={displayedId === board.id ? 'true' : undefined}
                      title={board.title} className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]',
                        displayedId === board.id && 'bg-foreground/[0.06] font-medium')}
                      onClick={() => { activateCanvasBoard(board.id); setMoreMenuOpen(false) }}>
                      <BoardTabGlyph surface={board} className="size-3.5 text-foreground-secondary" />
                      <span className="truncate">{board.title}</span>
                      {unreadIds.has(board.id) && <span className="canvas-library-accent ml-auto shrink-0">{t('canvas:library.new')}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  )

  if (!isPopoutHost && popoutOpen) {
    return (
      <div
        data-pi-slot="ai-canvas-panel"
        data-canvas-popout-placeholder="true"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-[var(--bg-base)] px-6 text-center"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border/55 bg-[var(--bg-1)] text-foreground-secondary">
          <ExternalLink className="h-4 w-4" />
        </div>
        <div>
          <div className="text-[13px] font-medium text-foreground">
            {t('canvas:panel.popoutActiveTitle', '画布已在独立窗口打开')}
          </div>
          <p className="mt-1 max-w-[280px] text-[12px] leading-relaxed text-foreground-secondary">
            {t(
              'canvas:panel.popoutActiveHint',
              '可拖到副屏或数位屏全屏手写，所有批改与 AI 工具调用已自动路由到独立窗口。',
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void openPopoutWindow()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border/65 bg-background px-3 text-[12px] font-medium text-foreground hover:bg-[var(--bg-hover)]"
          >
            <ExternalLink className="h-3.5 w-3.5 text-foreground-secondary" />
            <span>{t('canvas:panel.focusPopout', '聚焦独立窗口')}</span>
          </button>
          <button
            type="button"
            onClick={() => void recallFromPopout()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-3 text-[12px] font-medium text-background hover:opacity-90"
          >
            <span>{t('canvas:panel.recallPopout', '召回主窗口')}</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      ref={panelRef}
      data-pi-slot="ai-canvas-panel"
      onDragOver={(e) => {
        if (history || directory) {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
          return
        }
        if (activeSurface?.kind === 'board') return
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          if (!panelDragOver) setPanelDragOver(true)
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setPanelDragOver(false)
      }}
      onDrop={(e) => {
        if (history || directory) {
          e.preventDefault()
          setPanelDragOver(false)
          return
        }
        if (activeSurface?.kind === 'board') return
        const files = Array.from(e.dataTransfer.files ?? [])
        const mediaPaths: string[] = []
        for (const f of files) {
          try {
            const p = window.piDesktop?.getPathForFile?.(f)
            if (p && inferMediaKindFromPath(p)) mediaPaths.push(p)
          } catch {
            /* ignore */
          }
        }
        if (mediaPaths.length > 0) {
          e.preventDefault()
          setPanelDragOver(false)
          void mountLocalMediaPaths(mediaPaths)
        } else {
          setPanelDragOver(false)
        }
      }}
      className="group/canvas relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-base)]"
    >
      {directory && <CanvasLibraryDialog route={directory} library={library} />}
      {showCanvasHeader ? (
        <div
          data-pi-slot={surfaces.length === 1 && !isPopoutHost ? 'canvas-document' : 'ai-canvas-tabs'}
          className="canvas-library-toolbar flex h-9 shrink-0 items-center gap-1 border-b border-border/50 bg-[var(--bg-base)] px-2"
        >
          <CanvasLibraryButton library={library} />
          <div className="right-panel-tabs-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
            role="tablist" aria-label={t('canvas:panel.views')}
            onWheel={event => {
              if (!event.ctrlKey && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY
            }}>
            {surfaces.map((item, index) => {
              const active = displayedId === item.id
              const single = surfaces.length === 1 && !isPopoutHost
              const canFocus = active || (!displayedId && index === 0)
              const isNew = unreadIds.has(item.id)
              const closeName = t('canvas:panel.closeNamed', { title: item.title })
              return (
                <div key={item.library?.itemId ?? item.id} data-board-id={item.id} data-item-id={item.library?.itemId}
                  onMouseDown={event => { if (event.button === 1) event.preventDefault() }}
                  onAuxClick={event => {
                    if (event.button !== 1) return
                    event.preventDefault()
                    closeTab(item.id)
                  }}
                  className={cn('group/tab flex h-7 items-center gap-1 rounded-md pl-1.5 pr-0.5 text-[12px]',
                    single ? 'min-w-0 flex-1' : 'max-w-[230px] shrink-0',
                    active ? cn('font-medium text-foreground', !single && 'bg-foreground/[0.07]')
                      : 'text-foreground-secondary hover:bg-foreground/[0.04] hover:text-foreground')}>
                  <BoardTabGlyph surface={item} className="size-3.5 shrink-0 text-foreground-secondary" />
                  <button type="button" role="tab" data-canvas-tab="" aria-selected={active} aria-controls={stageId}
                    id={stageId + '-tab-' + index}
                    aria-describedby={isNew ? stageId + '-new-' + index : undefined}
                    tabIndex={canFocus ? 0 : -1}
                    onClick={() => activateCanvasBoard(item.id)}
                    onKeyDown={event => handleTabKey(event, index)}
                    title={item.subtitle ? item.title + ' · ' + item.subtitle : item.title}
                    className="h-full min-w-0 flex-1 truncate rounded text-left">
                    {item.title}
                  </button>
                  {isNew && <span data-canvas-unread="" id={stageId + '-new-' + index} className="canvas-library-accent shrink-0 text-[11px] font-medium">
                    {t('canvas:library.new')}
                  </span>}
                  <CanvasVersionsButton library={library} surface={item} tabIndex={canFocus ? 0 : -1} />
                  {!single && <button type="button" tabIndex={canFocus ? 0 : -1}
                    aria-label={t(item.pinned ? 'canvas:panel.unpinNamed' : 'canvas:panel.pinNamed', { title: item.title })}
                    aria-pressed={Boolean(item.pinned)}
                    title={isLocalReviewSurface(item)
                      ? t('canvas:review.pinScope')
                      : item.pinned ? t('canvas:panel.pinnedHint') : t('canvas:panel.pinHint')}
                    onClick={() => togglePinSurface(item.id)}
                    className={cn('canvas-tab-action grid size-5 shrink-0 place-items-center rounded hover:bg-foreground/[0.08] focus-visible:opacity-100',
                      item.pinned ? 'text-[var(--brand)]' : 'opacity-0 group-hover/tab:opacity-75 group-focus-within/tab:opacity-75')}>
                    <SessionPinGlyph className="size-3" filled={Boolean(item.pinned)} />
                  </button>}
                  <button type="button" tabIndex={canFocus ? 0 : -1} aria-label={closeName} title={closeName}
                    onClick={() => closeTab(item.id)}
                    className={cn('canvas-tab-action grid size-5 shrink-0 place-items-center rounded hover:bg-foreground/[0.08] focus-visible:opacity-100',
                      active || single ? 'opacity-70 hover:opacity-100' : 'opacity-0 group-hover/tab:opacity-75 group-focus-within/tab:opacity-75')}>
                    <X className="size-3" />
                  </button>
                </div>
              )
            })}
          </div>
          <button type="button" onClick={createSpatialBoard} title={t('canvas:panel.newSpatialBoard')}
            aria-label={t('canvas:panel.newSpatialBoard')}
            className="grid size-6 shrink-0 place-items-center rounded-md text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground">
            <Plus className="size-3.5" />
          </button>
          {hiddenOtherSessionCount > 0 || showAllSessions ? (
            <button type="button" onClick={() => changeSessionFilter(!showAllSessions)}
              title={showAllSessions ? t('canvas:panel.onlyCurrentSession') : t('canvas:panel.showOtherSessions', { count: hiddenOtherSessionCount })}
              aria-label={showAllSessions ? t('canvas:panel.onlyCurrentSession') : t('canvas:panel.showOtherSessions', { count: hiddenOtherSessionCount })}
              className={cn('canvas-library-session-toggle h-6 shrink-0 rounded-md px-1.5 text-[11px] tabular-nums',
                showAllSessions ? 'bg-foreground/[0.08] font-medium text-foreground' : 'text-foreground-secondary hover:bg-[var(--bg-hover)]')}>
              {showAllSessions ? t('canvas:panel.all') : '+' + hiddenOtherSessionCount}
            </button>
          ) : null}
          {!isPopoutHost && (
            <button type="button" onClick={() => void openPopoutWindow()}
              title={t('canvas:panel.popoutWindow')} aria-label={t('canvas:panel.popoutWindow')}
              className="canvas-library-popout grid size-6 shrink-0 place-items-center rounded-md text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground">
              <ExternalLink className="size-3" />
            </button>
          )}
          {renderOverflowMenu()}
        </div>
      ) : history ? (
        <div className="flex h-7 shrink-0 items-center justify-between px-2">
          <CanvasLibraryButton library={library} empty />
          {renderOverflowMenu()}
        </div>
      ) : activeSurface ? (
        <div className="canvas-library-floating canvas-hide-on-capture absolute right-2 top-2 z-20 flex items-center gap-0.5 rounded-lg border border-border/50 bg-background p-0.5 shadow-sm">
          <CanvasLibraryButton library={library} />
          <CanvasVersionsButton library={library} surface={activeSurface} />
          {renderOverflowMenu()}
        </div>
      ) : null}

      {/* Optional developer protocol drawer */}
      {protocolDrawerOpen ? (
        <div className="shrink-0 border-b border-border/35 bg-[var(--bg-1)]/65 px-3.5 py-2.5 text-[11.5px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">{t('canvas:panel.protocolTitle')}</span>
            <button
              type="button"
              onClick={() => setProtocolDrawerOpen(false)}
              className="text-[11px] text-foreground-secondary hover:text-foreground"
            >
              {t('canvas:panel.collapse')}
            </button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {CANVAS_TOOL_DEFS.map((tool) => (
              <div
                key={tool.name}
                className="rounded-lg border border-border/35 bg-background/80 px-2.5 py-1.5"
              >
                <div className="font-mono text-[11px] font-medium text-foreground">{tool.name}</div>
                <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-4 text-foreground-secondary">
                  {tool.description}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Inline multi-device ADB picker when >1 Android devices are connected */}
      {adbPickerDevices && adbPickerDevices.length > 0 ? (
        <div className="shrink-0 border-b border-border/35 bg-[var(--bg-1)]/70 px-3.5 py-2.5 text-[11.5px]">
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">{t('canvas:adb.pickDevice')}</span>
            <button
              type="button"
              onClick={() => setAdbPickerDevices(null)}
              className="text-[11px] text-foreground-secondary hover:text-foreground"
            >
              {t('canvas:cancel')}
            </button>
          </div>
          <div className="mt-1.5 flex flex-col gap-1">
            {adbPickerDevices.map((dev) => (
              <button
                key={dev.serial}
                type="button"
                onClick={() => mountAdbDevice(dev)}
                className="flex items-center justify-between rounded-lg border border-border/45 bg-background px-2.5 py-1.5 text-left hover:border-foreground/25"
              >
                <span className="flex items-center gap-2 font-medium text-foreground">
                  <Smartphone className="h-3.5 w-3.5 text-emerald-500" />
                  <span>{dev.model || dev.serial}</span>
                </span>
                <span className="font-mono text-[10.5px] text-foreground-secondary">
                  {dev.serial}
                  {dev.resolution ? ` · ${dev.resolution.width}×${dev.resolution.height}` : ''}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Main Canvas Stage Content */}
      <div id={stageId} role={showCanvasHeader && displayedId ? 'tabpanel' : undefined}
        aria-labelledby={showCanvasHeader && displayedId ? stageId + '-tab-' + surfaces.findIndex(board => board.id === displayedId) : undefined}
        className="relative min-h-0 flex-1 overflow-hidden">
        {transferring ? (
          <div role="status" className="grid size-full place-items-center text-xs text-foreground-secondary">
            {t('canvas:review.loading')}
          </div>
        ) : history ? (
          <CanvasHistoryWorkspace history={history} library={library} />
        ) : surfaces.length === 0 ? (
          <div className="canvas-library-empty flex h-full flex-col items-center gap-4 overflow-y-auto px-4 py-4 text-center">
            <div className="flex max-w-[360px] flex-col items-center gap-1.5">
              <Layers aria-hidden className="mb-1 size-6 text-foreground-secondary" />
              <h2 className="text-[15px] font-medium text-foreground">{t(recent.length ? 'canvas:library.resume' : 'canvas:panel.emptyTitle')}</h2>
              <p className="text-pretty text-[12px] leading-relaxed text-foreground-secondary">
                {t(recent.length ? 'canvas:library.resumeHint' : 'canvas:panel.emptyHint')}
              </p>
            </div>
            <CanvasResumeList library={library} recent={recent} current={stillInScope} />
            <div className="canvas-library-start flex max-w-[400px] flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={createSpatialBoard}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border/60 bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:panel.newSpatialBoard')}</span>
              </button>
              <button
                type="button"
                onClick={() => void pickLocalMediaForCanvas()}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border/60 bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Music className="h-3.5 w-3.5 text-foreground-secondary" />
                <span>{t('canvas:panel.mountLocalMedia')}</span>
              </button>
              <button type="button" onClick={() => void pickReview()} data-open-review-file=""
                title={t('canvas:review.open')} aria-label={t('canvas:review.open')}
                className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg border border-border/60 px-2.5 text-xs hover:bg-[var(--bg-hover)]">
                <FolderOpen className="size-3.5 text-foreground-secondary" />
                {t('canvas:review.open')}
              </button>
              <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-border/45 bg-transparent">
                {renderOverflowMenu()}
              </div>
            </div>
            <CanvasLibraryButton library={library} empty />
            {hiddenOtherSessionCount > 0 ? (
              <button
                type="button"
                onClick={() => changeSessionFilter(true)}
                className="text-[11.5px] text-foreground-secondary underline-offset-2 hover:text-foreground hover:underline"
              >
                {t('canvas:panel.viewOtherSessions', { count: hiddenOtherSessionCount })}
              </button>
            ) : null}
            {adbScanError ? (
              <p className="max-w-[300px] text-[11px] leading-relaxed text-destructive/90">{adbScanError}</p>
            ) : null}
          </div>
        ) : activeSurface ? (
          <SurfaceBody key={JSON.stringify([activeSurface.id, activeSurface.hub?.epoch, activeSurface.hub?.instance])}
            surface={activeSurface} />
        ) : null}
        {panelDragOver && !history && !directory ? (
          <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-foreground/35 bg-[var(--bg-base)]/88 backdrop-blur-sm">
            <Upload className="h-6 w-6 text-foreground/75" />
            <div className="text-[12.5px] font-medium text-foreground">{t('canvas:panel.dropMediaTitle')}</div>
            <div className="text-[11px] text-foreground-secondary">{t('canvas:panel.dropMediaHint')}</div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
