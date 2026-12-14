import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ArrowRight, ChevronDown, Columns2, History, Layers, Maximize2, PanelRight, X } from '@renderer/components/icons'
import { canvasLibraryClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { isCanvasPopoutWindowMode } from './canvas-bridge'
import { cn } from '@renderer/lib/utils'
import type { CanvasBoardNode, CanvasBoardPayload, CanvasSurface } from '@shared/canvas-types'
import { CanvasHistorySurface } from './canvas-history-surface'
import { useCanvasStore } from './canvas-store'
import { activateLatestVersion, type CanvasLibrary, useCanvasListing } from './canvas-library'
import { canvasLibraryError } from './canvas-library-actions'
import {
  closeCanvasHistory, exitCanvasComparison, sameLibraryScope, showCanvasDirectory,
  useCanvasLibraryStore, type CanvasHistoryView,
} from './canvas-library-store'

interface CanvasLibraryButtonProps {
  library: CanvasLibrary
  empty?: boolean
}

export function CanvasLibraryButton({ library, empty }: CanvasLibraryButtonProps) {
  const { t } = useTranslation()
  const count = library.updated.size
  const title = t('canvas:library.title') + (count ? ' · ' + t('canvas:library.updatedCount', { count }) : '')
  return (
    <button type="button" data-testid="canvas-library-trigger" aria-label={title} title={title}
      aria-haspopup="dialog" aria-expanded={Boolean(library.directory)}
      onClick={() => showCanvasDirectory(library.scope)}
      className={cn('canvas-library-button inline-flex shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[12px] hover:bg-[var(--bg-hover)] hover:text-foreground',
        empty ? 'h-7 text-foreground' : 'h-6 text-foreground-secondary')}>
      <Layers className="size-3.5 shrink-0" />
      <span className={empty ? undefined : 'canvas-library-button-label'}>{t('canvas:library.title')}</span>
      {count > 0 && <span data-canvas-library-updates="" className="canvas-library-accent font-medium tabular-nums">
        {count}
      </span>}
    </button>
  )
}

interface CanvasVersionsButtonProps {
  surface: CanvasSurface
  library: CanvasLibrary
  tabIndex?: number
}

export function CanvasVersionsButton({ surface, library, tabIndex }: CanvasVersionsButtonProps) {
  const { t } = useTranslation()
  const detail = surface.library
  if (!detail || detail.version < 2 || !sameLibraryScope(library.scope, {
    sessionFile: surface.sessionFile ?? null, workspaceRoot: detail.workspaceRoot ?? library.scope.workspaceRoot,
  })) return null
  const version = library.history?.itemId === detail.itemId ? library.history.surface.library?.version : undefined
  const title = t('canvas:library.versionsOf', { title: surface.title })
  return (
    <button type="button" data-testid="canvas-library-versions" data-item-id={detail.itemId}
      className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded px-1 text-[11px] tabular-nums text-foreground-secondary hover:bg-foreground/[0.08] hover:text-foreground"
      tabIndex={tabIndex} aria-haspopup="dialog" aria-label={title} title={title}
      onClick={() => showCanvasDirectory(library.scope, detail.itemId)}>
      {version && version !== detail.version ? 'v' + version + ' / ' + detail.version : 'v' + detail.version}
      <ChevronDown className="size-3" />
    </button>
  )
}

interface CanvasHistoryWorkspaceProps {
  library: CanvasLibrary
  history: CanvasHistoryView
}

/** A retained editing surface hasn't gone through library.open(view). Don't let a
 * player or page load the current contents of an external path in the meantime. */
function useRetainedSurface(history: CanvasHistoryView): CanvasSurface {
  const { surface, retained, itemId, scope } = history
  const [verified, setVerified] = useState<{ source: CanvasSurface; board: CanvasSurface }>()
  const guarded = useMemo(() => {
    if (!retained || surface.kind !== 'board') return surface
    const payload = surface.payload as CanvasBoardPayload
    const linked = (node: CanvasBoardNode) => node.filePath || node.compareFilePath || node.poster
    if (!payload.nodes.some(linked) && !payload.pages?.some(page => page.backgroundFilePath)) return surface
    const nodes = payload.nodes.map(node => linked(node) ? { ...node, linkedState: 'unverified' as const } : node)
    const pages = payload.pages?.map(page => page.backgroundFilePath
      ? { ...page, linkedState: 'unverified' as const } : page)
    return { ...surface, payload: { ...payload, nodes, pages } }
  }, [retained, surface])
  useEffect(() => {
    setVerified(undefined)
    if (guarded === surface) return
    let current = true
    void canvasLibraryClient.open({ ...scope, mode: 'view', itemId, boardId: surface.id }).then(result => {
      if (!current || !result.ok || !result.readonly || result.item.itemId !== itemId || result.surface.id !== surface.id) return
      setVerified({ source: surface, board: { ...result.surface, interactionState: surface.interactionState } })
    }).catch(() => {
      // The guarded projection stays readable with an explicit "unverified" state.
    })
    return () => { current = false }
  }, [guarded, surface, scope, itemId])
  return verified?.source === surface ? verified.board : guarded
}

export function CanvasHistoryWorkspace({ library, history }: CanvasHistoryWorkspaceProps) {
  const { t, i18n } = useTranslation()
  const { scope, itemId, compareWith } = history
  const surface = useRetainedSurface(history)
  const root = useRef<HTMLDivElement>(null)
  const side = history.showRight ? 1 : 0
  const setSide = (index: number) => {
    if (side !== index) useCanvasLibraryStore.setState({ history: { ...history, showRight: index === 1 } })
  }
  const wide = useUIStore(s => s.canvasChatExpand)
  const expandedHere = useRef(false)
  const resizeLabel = t(wide ? 'canvas:library.compareNarrow' : 'canvas:library.compareWide')
  const Resize = wide ? PanelRight : Maximize2
  const toggleWidth = () => {
    expandedHere.current = !wide
    useUIStore.setState({ canvasChatExpand: !wide, filesPreviewChatExpand: false, browserChatExpand: false })
  }
  const comparing = !!compareWith
  useEffect(() => {
    if (!comparing) return
    return () => {
      if (expandedHere.current) useUIStore.setState({ canvasChatExpand: false })
      expandedHere.current = false
    }
  }, [comparing])
  const [opening, setOpening] = useState(false)
  const listing = useCanvasListing(scope, library.revision, true, itemId, false, false)
  const item = listing.data?.items[0]
  const boards = compareWith ? [surface, compareWith] : [surface]
  const missing = listing.data && boards.some(board =>
    !listing.data?.versions.some(version => version.boardId === board.id && !version.deletedAt))
  const exit = () => {
    if (compareWith && history.returnTo && boards.some(board => board.id === history.returnTo)) {
      exitCanvasComparison()
      return
    }
    const state = useCanvasStore.getState()
    const live = state.surfaces.find(board => board.library?.itemId === itemId)
    if (live) state.selectSurface(live.id)
    closeCanvasHistory()
  }
  const exitTitle = t(compareWith ? 'canvas:library.exitCompare' : 'canvas:library.exitHistory')
  const versionInfo = (board: CanvasSurface) => {
    const latest = board.id === item?.latest.boardId
    const changedTitle = compareWith && compareWith.title !== surface.title
    return changedTitle ? board.title : latest ? t('canvas:library.latest') :
      new Date(board.updatedAt).toLocaleString(i18n.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  const versionLabel = (board: CanvasSurface) =>
    t('canvas:library.version', { version: board.library?.version ?? listing.data?.versions.find(v => v.boardId === board.id)?.version })

  useLayoutEffect(() => {
    if (history.retained || useCanvasLibraryStore.getState().directory) return
    // A historical board never enters the editable inventory. Keep its open tab
    // selected underneath, without marking a newer delivery as already read.
    const state = useCanvasStore.getState()
    const live = state.surfaces.find(board => board.library?.itemId === itemId)
    if (live) state.selectSurface(live.id, true, false)
    root.current?.focus({ preventScroll: true })
  }, [history.retained, surface.id, compareWith?.id, itemId])

  // A deletion in another window also revokes an already displayed read-only version.
  useEffect(() => {
    if (listing.pending || useCanvasLibraryStore.getState().history !== history) return
    if (missing && listing.hasMore) {
      listing.more()
      return
    }
    if (missing || item?.status === 'trash' || listing.error === 'forbidden' || listing.error === 'not_found') {
      closeCanvasHistory()
      toast.error(canvasLibraryError(listing.error ?? 'not_found'))
    }
  }, [history, item, listing, missing])

  const latest = async () => {
    if (!item || opening) return
    const current = () => root.current !== null && useCanvasLibraryStore.getState().history === history
      && !useCanvasLibraryStore.getState().directory
    setOpening(true)
    try {
      const error = await activateLatestVersion(scope, item, current, true)
      if (current() && error) toast.error(canvasLibraryError(error))
    } catch {
      if (current()) toast.error(canvasLibraryError('unavailable'))
    } finally {
      setOpening(false)
    }
  }

  return (
    <div ref={root} tabIndex={-1} data-testid={compareWith ? 'canvas-compare' : 'canvas-history'}
      role="region" aria-label={t('canvas:library.readOnly') + ' · ' + surface.title}
      data-item-id={itemId} className="canvas-history-workspace flex size-full min-h-0 min-w-0 flex-col"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || library.directory) return
        event.stopPropagation()
        exit()
      }}>
      <div className="canvas-history-toolbar flex min-h-8 shrink-0 items-center gap-1 border-b border-border/55 bg-[var(--bg-1)] px-2 py-0.5 text-[12px]">
        <button type="button" aria-label={t('canvas:library.versionsOf', { title: surface.title })}
          title={surface.title} aria-haspopup="dialog" data-testid="canvas-history-versions"
          onClick={() => showCanvasDirectory(scope, itemId)}
          className="inline-flex h-6 min-w-0 items-center gap-1 rounded px-1 font-medium hover:bg-[var(--bg-hover)]">
          {compareWith ? <Columns2 className="size-3.5 shrink-0" /> : <History className="size-3.5 shrink-0" />}
          {!compareWith && <span className="canvas-history-title truncate">{surface.title}</span>}
          <span className="shrink-0 tabular-nums">{compareWith ? t('canvas:library.compareRevisions') : versionLabel(surface)}</span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
        <span className="shrink-0 text-foreground-secondary">{t('canvas:library.shortReadOnly')}</span>
        <div className="flex-1" />
        {item && !compareWith && item.latest.boardId !== surface.id && (
          <button type="button" data-testid="canvas-history-latest" disabled={opening || listing.pending}
            onClick={() => void latest()}
            className="canvas-library-accent inline-flex min-h-6 shrink-0 items-center gap-1 rounded px-1.5 font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50">
            {t('canvas:library.viewLatest', { version: item.latest.version })}<ArrowRight className="size-3" />
          </button>
        )}
        {compareWith && !isCanvasPopoutWindowMode() && (
          <button type="button" data-testid="canvas-compare-resize" aria-pressed={wide}
            className="canvas-compare-resize min-h-6 shrink-0 items-center gap-1 rounded px-1.5 font-medium hover:bg-[var(--bg-hover)]"
            onClick={toggleWidth} title={resizeLabel} aria-label={resizeLabel}>
            <Resize className="size-3.5" /><span>{resizeLabel}</span>
          </button>
        )}
        <button type="button" title={exitTitle} aria-label={exitTitle} data-testid="canvas-history-exit"
          onClick={exit} className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground">
          <span className="canvas-history-exit-label">{exitTitle}</span><X className="size-3.5" />
        </button>
      </div>
      {listing.error && <div role="alert" className="flex flex-wrap items-center gap-1 border-b border-border/55 px-2 text-[12px]">
        <span>{t('canvas:library.historyError')}</span>
        <button type="button" onClick={listing.retry} className="canvas-library-action">{t('canvas:library.retry')}</button>
      </div>}
      {compareWith && <div className="canvas-compare-switch border-b border-border/55 text-[12px]">
        {boards.map((board, index) => (
          <button type="button" key={board.id} aria-pressed={index === side} onClick={() => setSide(index)}
            title={board.title} className={cn('flex min-w-0 flex-1 items-center gap-1.5 px-2.5 py-1.5 text-left',
              index === side ? 'bg-foreground/[0.06] font-medium' : 'text-foreground-secondary hover:bg-[var(--bg-hover)]')}>
            <span className="shrink-0 tabular-nums">{versionLabel(board)}</span>
            <span className="truncate text-foreground-secondary">{versionInfo(board)}</span>
          </button>
        ))}
      </div>}
      <div className="flex min-h-0 min-w-0 flex-1">
        {boards.map((board, index) => (
          <section key={board.id} aria-label={versionLabel(board) + ' · ' + board.title}
            data-canvas-history-pane="" data-board-id={board.id} data-version={board.library?.version}
            data-active={side === index}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {compareWith && <div className="canvas-compare-label items-center gap-2 border-b border-border/55 px-3 py-1.5 text-[12px]">
              <span className="shrink-0 font-medium tabular-nums">{versionLabel(board)}</span>
              <span className="truncate text-foreground-secondary" title={board.title}>{versionInfo(board)}</span>
            </div>}
            <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
              <CanvasHistorySurface key={board.id} surface={board} />
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
