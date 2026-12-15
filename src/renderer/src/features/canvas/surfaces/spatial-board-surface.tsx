import { useTranslation } from 'react-i18next'
import { boardCardTitle } from '../board-card-title'
import { reviewPose, type ReviewLocation } from '@shared/canvas-review'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { userActionToast } from '@renderer/lib/startup-toast-guard'
import type {
  CanvasBoardBackground,
  CanvasBoardEdge,
  CanvasBoardEdgeSide,
  CanvasBoardNode,
  CanvasBoardPageFrame,
  CanvasBoardPayload,
  CanvasBoardTone,
  CanvasBoardViewportState,
  CanvasInkBrush,
  CanvasInkPoint,
  CanvasInkStroke,
  CanvasMediaMarker,
  CanvasNodeRuntimeMeta,
  CanvasSurface,
} from '@shared/canvas-types'
import {
  KalmanPointerPredictor,
  LazyStringFilter,
  OneEuroStabilizer,
  detectScribbleErasedStrokeIds,
  simplifyInkStrokePoints,
  type StabilizeLevel,
} from '@shared/canvas-stroke-engine'
import { useUIStore } from '@renderer/stores/ui-store'
import { useWorkbenchDraft } from '@renderer/lib/workbench-drafts'
import { quoteOrigin, useCanvasQuoteTarget } from '@renderer/features/composer/workbench-reference'
import {
  AlertTriangle,
  ArrowLeft,
  Boxes,
  Copy,
  FileCode2,
  FileText,
  FolderOpen,
  GitFork,
  Image as ImageIcon,
  Maximize2,
  MessageSquarePlus,
  Minus,
  Music,
  Plus,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { useBoardTheme } from '../use-board-theme'
import { sanitizeHtml } from '@renderer/lib/sanitize'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import { MermaidBlock } from '@renderer/features/timeline/mermaid-block'
import {
  computeBoardBounds,
  computeBoardSpatialReport,
  computeEdgeGeometry,
  DEFAULT_NODE_SIZE,
  nodeRect,
} from '../board-layout'
import {
  captureCanvasRectPng,
  markCanvasInteraction,
  quoteCanvasToComposer,
  useCanvasStore,
} from '../canvas-store'
import { useTouchOwner } from '../board-gestures'
import { boardVisit, countOverlaps, historyForBoard, recenter, rememberVisit } from '../board-viewport'
import { attachBoardInput, registerBoardFlush } from '../board-transitions'
import {
  computePointerAnchoredPan,
  isForcePanPointerEvent,
  NODE_DRAG_DEADZONE_PX,
  reviewInputRegion,
  reviewWheelOwner,
  shouldLetTargetScrollOnWheel,
  useSpacePanKey,
} from '../canvas-navigation'
import {
  CanvasAudioPlayer,
  CanvasVideoPlayer,
  formatMediaTime,
  inferMediaKindFromPath,
  useCanvasMediaUrl,
} from '../media-playback'
import {
  buildBoardBackgroundStyle,
  buildBoardExportSvg,
  compactInkPoints,
  computeStrokeBBox,
  detectRealPressure,
  drawInkStrokeToContext,
  EraserDraft,
  hitTestLassoSelection,
  normalizeInkStroke,
  recognizeFreehandShape,
  round1,
  round3,
  shapeToInkStroke,
  strokeBBox,
  transformInkStrokes,
  type InkBBox,
  type InkPathCache,
} from '../ink-engine'
import {
  boardSnapshot,
  computeAlignmentSnap,
  StylusTouchArbiter,
  type SnapGuide,
} from '../board-input-state'
import {
  BoardFloatingHud,
  BoardTopStatusOverlay,
  isInkDrawingTool,
  isInkInteractiveTool,
  type BoardToolId,
} from '../board-hud'
import {
  getActiveCanvasSessionFile,
  getActiveCanvasWorkspaceRoot,
  isCanvasPopoutWindowMode,
  submitCanvasPromptToAi,
} from '../canvas-bridge'
import { useCanvasFileSync } from '../use-canvas-file-sync'
import { reviewFrameStyle } from '../review/review-frame'
import { boardScreenshotContext } from '../board-screenshot-context'
import { LinkedMediaStatus } from '../linked-media-status'
import {
  CARD_INK_NORM_SCALE,
  CardAttachedInkOverlay,
  CompareImageNodeBody,
  RichBoardNodeBody,
} from '../board-rich-nodes'

const MIN_ZOOM = 0.01
const MAX_ZOOM = 4.0
const ZOOM_STEP = 0.15

function BoardPageFrameItem({
  page,
  selected,
  interactive,
  zoom,
  onSelectPage,
  onMovePage,
  onBeginMove,
  onDeletePage,
  onSubmitPage,
}: {
  page: CanvasBoardPageFrame
  selected: boolean
  interactive: boolean
  zoom: number
  onSelectPage: (pageId: string, additive: boolean) => void
  onBeginMove: () => void
  onMovePage: (page: CanvasBoardPageFrame, nextX: number, nextY: number) => void
  onDeletePage: (pageId: string) => void
  onSubmitPage: (page: CanvasBoardPageFrame) => void
}) {
  const { t } = useTranslation()
  const bgSync = useCanvasFileSync({
    filePath: page.linkedState ? undefined : page.backgroundFilePath,
    watch: false,
    mode: 'image',
  })
  const startHeaderOrFrameDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    onSelectPage(page.id, e.shiftKey)
    const startClientX = e.clientX
    const startClientY = e.clientY
    const origX = page.x
    const origY = page.y
    const safeZoom = Math.max(0.15, zoom)
    let moved = false
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      const dx = (ev.clientX - startClientX) / safeZoom
      const dy = (ev.clientY - startClientY) / safeZoom
      if (moved || Math.hypot(dx, dy) >= 3) {
        if (!moved) onBeginMove()
        moved = true
        onMovePage(page, Math.round(origX + dx), Math.round(origY + dy))
      }
    }
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  return (
    <div
      data-board-page-id={page.id}
      style={{ left: page.x, top: page.y, width: page.w, height: page.h }}
      onPointerDown={interactive ? startHeaderOrFrameDrag : undefined}
      className={cn(
        'absolute rounded-xl border bg-white shadow-[0_2px_12px_rgba(0,0,0,0.06)] transition-shadow dark:bg-zinc-900/95',
        interactive ? 'pointer-events-auto cursor-move' : 'pointer-events-none',
        selected ? 'border-sky-500 ring-2 ring-sky-500/30' : 'border-border/75',
      )}
    >
      <div
        onPointerDown={startHeaderOrFrameDrag}
        className="pointer-events-auto absolute -top-7 left-0 right-0 flex cursor-move items-center justify-between gap-2 px-1"
      >
        <span
          className={cn(
            'truncate font-mono text-[11px] font-medium',
            selected ? 'text-sky-600 dark:text-sky-400' : 'text-foreground-secondary',
          )}
        >
          P{page.index + 1}{page.title ? ` · ${page.title}` : ''}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onSubmitPage(page)}
            className="rounded-md border border-border/65 bg-[var(--bg-1)]/90 px-2 py-0.5 text-[10.5px] font-medium text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
          >
            {t('canvas:board.reviewPage')}
          </button>
          <button
            type="button"
            title={t('canvas:board.removePage')}
            aria-label={t('canvas:board.removePageNumber', { index: page.index + 1 })}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onDeletePage(page.id)}
            className="rounded-md border border-border/65 bg-[var(--bg-1)]/90 px-1.5 py-0.5 text-[10.5px] text-foreground-secondary transition-colors hover:border-rose-500/40 hover:text-rose-600 dark:hover:text-rose-400"
          >
            ×
          </button>
        </div>
      </div>
      {page.linkedState ? <LinkedMediaStatus state={page.linkedState} filePath={page.backgroundFilePath} /> : bgSync.dataUrl ? (
        <img
          src={bgSync.dataUrl}
          alt={page.title || `Page ${page.index + 1}`}
          draggable={false}
          className={cn(
            'h-full w-full rounded-xl object-contain select-none',
            page.invertInDark && 'dark:[filter:invert(0.91)_hue-rotate(180deg)]',
          )}
        />
      ) : null}
    </div>
  )
}

const TONE_GROUP_STYLE: Record<CanvasBoardTone, string> = {
  neutral: 'border-border/75 bg-foreground/[0.025]',
  blue: 'border-sky-500/40 bg-sky-500/[0.05]',
  emerald: 'border-emerald-500/40 bg-emerald-500/[0.05]',
  amber: 'border-amber-500/45 bg-amber-500/[0.055]',
  rose: 'border-rose-500/40 bg-rose-500/[0.05]',
  violet: 'border-violet-500/40 bg-violet-500/[0.05]',
}

const TONE_CARD_ACCENT: Record<CanvasBoardTone, string> = {
  neutral: 'border-border/65',
  blue: 'border-sky-500/45',
  emerald: 'border-emerald-500/45',
  amber: 'border-amber-500/45',
  rose: 'border-rose-500/45',
  violet: 'border-violet-500/45',
}

const TONE_EDGE_STROKE: Record<CanvasBoardTone, string> = {
  neutral: 'color-mix(in srgb, var(--text-secondary) 62%, transparent)',
  blue: '#0284c7',
  emerald: '#16a34a',
  amber: '#d97706',
  rose: '#e11d48',
  violet: '#7c3aed',
}

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(z.toFixed(z < 0.25 ? 3 : 2))))
}

const DEFAULT_NOTE_PLACEHOLDER = '双击或交给 AI 更新此卡片说明。'

interface DelegatedInkPresenter {
  updateInkTrailStartPoint(event: PointerEvent, style: { color: string; diameter: number }): void
}

function BoardImageLightbox({
  image,
  onClose,
}: {
  image: { src: string; title?: string; filePath?: string } | null
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null)
  const suppressBackdropCloseRef = useRef(false)

  useEffect(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [image?.src])

  useEffect(() => {
    if (!image) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      } else if (e.key === '+' || e.key === '=') {
        setScale((s) => Math.min(4, Math.round((s + 0.25) * 100) / 100))
      } else if (e.key === '-') {
        setScale((s) => Math.max(0.5, Math.round((s - 0.25) * 100) / 100))
      } else if (e.key === '0') {
        setScale(1)
        setOffset({ x: 0, y: 0 })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [image, onClose])

  if (!image || typeof document === 'undefined') return null

  const zoomOut = () => setScale((s) => Math.max(0.5, Math.round((s - 0.25) * 100) / 100))
  const zoomIn = () => setScale((s) => Math.min(4, Math.round((s + 0.25) * 100) / 100))
  const resetView = () => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.title || t('canvas:board.imagePreviewLabel')}
      data-board-lightbox=""
      onClick={(e) => {
        if (suppressBackdropCloseRef.current) {
          suppressBackdropCloseRef.current = false
          return
        }
        if (e.target === e.currentTarget) onClose()
      }}
      onWheel={(e) => {
        e.preventDefault()
        setScale((s) => Math.min(4, Math.max(0.5, Math.round((s + (e.deltaY < 0 ? 0.2 : -0.2)) * 100) / 100)))
      }}
      style={{
        width: 'calc(100vw / var(--ui-zoom, 1))',
        height: 'calc(100vh / var(--ui-zoom, 1))',
      }}
      className="overlay-backdrop electron-no-drag fixed left-0 top-0 z-[700] flex flex-col bg-black/84 px-5 pb-5 pt-10 text-white backdrop-blur-sm"
    >
      <div
        className="relative z-20 mx-auto flex w-full max-w-5xl shrink-0 items-center justify-between gap-3 pb-3 text-[12px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <div className="truncate font-medium text-white/95">{image.title || t('canvas:board.imagePreview')}</div>
          {image.filePath ? (
            <div className="truncate font-mono text-[10.5px] text-white/60">{image.filePath}</div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={zoomOut}
            aria-label={t('canvas:viewport.zoomOut')}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={resetView}
            title={t('canvas:board.reset100Key')}
            className="h-8 rounded-lg border border-white/20 bg-white/10 px-2.5 font-mono text-[11.5px] tabular-nums text-white hover:bg-white/20"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={zoomIn}
            aria-label={t('canvas:viewport.zoomIn')}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('canvas:board.closePreview')}
            className="ml-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/30 bg-white/95 px-3 text-[12px] font-medium text-neutral-900 shadow-md transition-colors hover:bg-white"
          >
            <X className="h-3.5 w-3.5" />
            <span>{t('canvas:board.close')}</span>
          </button>
        </div>
      </div>

      <div
        data-board-lightbox-backdrop=""
        className="relative z-10 flex min-h-0 flex-1 items-center justify-center overflow-hidden"
        onClick={(e) => {
          if (suppressBackdropCloseRef.current) {
            suppressBackdropCloseRef.current = false
            return
          }
          if (e.target === e.currentTarget) onClose()
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return
          const dx = e.clientX - dragRef.current.x
          const dy = e.clientY - dragRef.current.y
          if (Math.hypot(dx, dy) >= 3) dragRef.current.moved = true
          setOffset({
            x: dragRef.current.ox + dx,
            y: dragRef.current.oy + dy,
          })
        }}
        onPointerUp={() => {
          if (dragRef.current?.moved) suppressBackdropCloseRef.current = true
          dragRef.current = null
        }}
        onPointerCancel={() => {
          dragRef.current = null
        }}
      >
        <img
          src={image.src}
          alt={image.title || 'zoomed image'}
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation()
            if (Math.abs(scale - 1) > 0.05) resetView()
            else setScale(2)
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 && e.button !== 1) return
            e.preventDefault()
            e.stopPropagation()
            ;(e.currentTarget.parentElement as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
            dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, moved: false }
          }}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            transformOrigin: 'center center',
          }}
          className="max-h-full max-w-full cursor-grab rounded-lg object-contain shadow-2xl active:cursor-grabbing"
        />
      </div>

      <div
        className="pointer-events-none relative z-20 mt-2 text-center text-[11px] text-white/55"
        aria-hidden
      >
        {t('canvas:board.previewHint')}
      </div>
    </div>,
    document.body,
  )
}

function ImageNodeBody({
  node,
  trustScope,
  onRuntimeChange,
  onZoom,
}: {
  node: CanvasBoardNode
  trustScope: 'user' | 'ai'
  onRuntimeChange: (meta: CanvasNodeRuntimeMeta) => void
  onZoom: (src: string, title?: string, filePath?: string) => void
}) {
  const { t } = useTranslation()
  const media = useCanvasMediaUrl({
    filePath: node.filePath,
    src: node.src,
    trustScope: node.trustScope ?? trustScope,
  })
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const onRuntimeChangeRef = useRef(onRuntimeChange)
  onRuntimeChangeRef.current = onRuntimeChange
  const lastRuntimeSigRef = useRef('')

  useEffect(() => {
    const status: CanvasNodeRuntimeMeta['status'] = media.loading
      ? 'loading'
      : media.missing
        ? 'missing'
        : media.error
          ? 'error'
          : 'ready'
    const meta: CanvasNodeRuntimeMeta = {
      status,
      error: media.error,
      absPath: media.absPath,
      mimeType: media.mimeType,
      sizeBytes: media.size,
      naturalWidth: natural?.w,
      naturalHeight: natural?.h,
    }
    const sig = JSON.stringify(meta)
    if (sig === lastRuntimeSigRef.current) return
    lastRuntimeSigRef.current = sig
    onRuntimeChangeRef.current(meta)
  }, [media.loading, media.missing, media.error, media.absPath, media.mimeType, media.size, natural])

  if (media.missing || media.error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 p-3 text-center text-[11px] text-destructive">
        <AlertTriangle className="h-4 w-4" />
        <span>{media.missing ? t('canvas:board.imageMissing') : media.error}</span>
      </div>
    )
  }

  return (
    <div
      className="group/img relative flex h-full min-h-0 flex-col bg-[var(--bg-1)]/55"
      onPointerDown={(e) => {
        if (e.button === 0 && !e.ctrlKey) e.stopPropagation()
      }}
    >
      <div
        className="relative flex min-h-0 flex-1 cursor-zoom-in items-center justify-center overflow-hidden p-1.5"
        onDoubleClick={() => {
          if (media.url) onZoom(media.url, node.title || node.alt, media.absPath || node.filePath)
        }}
      >
        {media.url ? (
          <>
            <img
              src={media.url}
              alt={node.alt || node.title || 'canvas image'}
              draggable={false}
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              className={cn(
                'h-full w-full rounded',
                node.fit === 'cover' ? 'object-cover' : 'object-contain',
              )}
            />
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onZoom(media.url, node.title || node.alt, media.absPath || node.filePath)
              }}
              title={t('canvas:board.viewLarger')}
              aria-label={t('canvas:board.viewLarger')}
              className="canvas-hide-on-capture absolute bottom-2 right-2 inline-flex h-6 items-center gap-1 rounded-md border border-black/15 bg-black/65 px-2 text-[10.5px] font-medium text-white opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/img:opacity-100 hover:bg-black/80"
            >
              <Maximize2 className="h-2.5 w-2.5" />
              <span>{t('canvas:board.enlarge')}</span>
            </button>
          </>
        ) : (
          <span className="text-[11px] text-foreground-secondary">{t('canvas:media.loading')}</span>
        )}
      </div>
      {node.caption || natural ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/35 bg-[var(--bg-base)] px-2.5 py-1 text-[10.5px] text-foreground-secondary">
          <span className="truncate">{node.caption || node.filePath?.split(/[\\/]/).pop() || ''}</span>
          {natural ? (
            <span className="shrink-0 font-mono text-[10px] opacity-70">
              {natural.w}×{natural.h}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const ReviewView = lazy(() => import('../review/review-view'))

// Letterbox the view and both ink layers together. Never stretch an annotated engineering drawing.
function NodeTypeGlyph({ type }: { type: CanvasBoardNode['type'] }) {
  switch (type) {
    case 'audio':
      return <Music className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'video':
      return <Video className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'image':
      return <ImageIcon className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'review-view':
    case 'diagram':
      return <Boxes className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'html':
      return <FileCode2 className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'ui-block':
      return <Sparkles className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'device-stream':
      return <Smartphone className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'delegation-tree':
      return <GitFork className="h-3 w-3 shrink-0 text-foreground-secondary" />
    default:
      return <FileText className="h-3 w-3 shrink-0 text-foreground-secondary" />
  }
}

function getAnchorPoint(
  rect: { x: number; y: number; w: number; h: number },
  side: Exclude<CanvasBoardEdgeSide, 'auto'>,
): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: rect.x + rect.w / 2, y: rect.y }
    case 'right':
      return { x: rect.x + rect.w, y: rect.y + rect.h / 2 }
    case 'bottom':
      return { x: rect.x + rect.w / 2, y: rect.y + rect.h }
    case 'left':
      return { x: rect.x, y: rect.y + rect.h / 2 }
  }
}

export function SpatialBoardSurface({ surface }: { surface: CanvasSurface }) {
  const { t } = useTranslation()
  const payload = surface.payload as CanvasBoardPayload
  const nodes = useMemo(() => payload.nodes ?? [], [payload.nodes])
  const edges = useMemo(() => payload.edges ?? [], [payload.edges])
  const hasReview = useMemo(() => nodes.some(n => n.type === 'review-view'), [nodes])
  const boardStrokes = useMemo(() => payload.strokes ?? [], [payload.strokes])
  const expandedNode = useMemo(
    () => (payload.expandedNodeId ? nodes.find((n) => n.id === payload.expandedNodeId) ?? null : null),
    [nodes, payload.expandedNodeId],
  )
  const strokes = useMemo(
    () => (expandedNode ? (expandedNode.strokes ?? []) : boardStrokes),
    [boardStrokes, expandedNode],
  )
  const writeSurface = useCanvasStore((s) => s.updateSurface)
  const recordInteraction = useCanvasStore((s) => s.recordInteraction)
  const defaultTrustScope: 'user' | 'ai' = surface.source === 'user' ? 'user' : 'ai'

  const surfaceRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const dryCanvasRef = useRef<HTMLCanvasElement>(null)
  const wetCanvasRef = useRef<HTMLCanvasElement>(null)
  const pathCacheRef = useRef<InkPathCache>(new WeakMap())
  const inkPresenterRef = useRef<DelegatedInkPresenter | null>(null)
  const arbiterRef = useRef<StylusTouchArbiter>(new StylusTouchArbiter())
  const acceptTouch = useTouchOwner()
  const [history] = useState(() => historyForBoard(surface))
  const [{ key: visitKey, visit }] = useState(() => boardVisit(surface))
  const updateSurface = useCallback<typeof writeSurface>((id, patch) => {
    const next = writeSurface(id, patch)
    if (next) history.commit(boardSnapshot(next.payload as CanvasBoardPayload), patch.upsertPages?.[0]?.id)
    return next
  }, [history, writeSurface])
  const markerPrefix = `board-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 32, y: 32 })
  const [zoom, setZoom] = useState(1)
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 })
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([])
  const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([])
  const [lassoSelectionBounds, setLassoSelectionBounds] = useState<InkBBox | null>(null)
  const [toolMode, setToolMode] = useState<BoardToolId>('select')

  // Brush, eraser & touch preferences
  const [inkBrush, setInkBrushState] = useState<Exclude<CanvasInkBrush, 'laser'>>('gel')
  const [brushSizes, setBrushSizes] = useState<Record<Exclude<CanvasInkBrush, 'laser'>, number>>({
    gel: 3.5,
    fountain: 5.5,
    speed: 4.0,
    taper: 5.0,
    fineliner: 2.5,
    dashed: 2.5,
  })
  const [stabilizeLevel, setStabilizeLevel] = useState<StabilizeLevel>(1)
  const [rawInputMode, setRawInputMode] = useState<boolean>(false)
  const [highlighterStraight, setHighlighterStraight] = useState<boolean>(false)
  const [shapeDashed, setShapeDashed] = useState<boolean>(false)
  const [scribbleErase, setScribbleErase] = useState<boolean>(false)
  const [inkColor, setInkColor] = useState<string>('ink')
  const inkSize = brushSizes[inkBrush] ?? 3.5
  const setInkSize = useCallback(
    (nextSize: number) => {
      setBrushSizes((prev) => ({ ...prev, [inkBrush]: nextSize }))
    },
    [inkBrush],
  )
  const setInkBrush = useCallback((nextBrush: Exclude<CanvasInkBrush, 'laser'>) => {
    setInkBrushState(nextBrush)
  }, [])
  const [highlighterColor, setHighlighterColor] = useState<string>('#facc15')
  const [highlighterSize, setHighlighterSize] = useState<number>(22)
  const [eraserMode, setEraserMode] = useState<'stroke' | 'brush'>('stroke')
  const [eraserSize, setEraserSize] = useState<number>(24)
  const [allowEraseAi, setAllowEraseAi] = useState<boolean>(false)
  const [penModeOverride, setPenModeOverride] = useState<'auto' | 'pen-only' | 'touch-draw'>('auto')
  const [penDetected, setPenDetected] = useState<boolean>(false)
  const penOnlyDraw = penModeOverride === 'auto' ? penDetected : penModeOverride === 'pen-only'
  const setPenOnlyDraw = useCallback((next: boolean) => {
    setPenModeOverride(next ? 'pen-only' : 'touch-draw')
  }, [])
  const [showAiLayer, setShowAiLayer] = useState<boolean>(() => !payload.hideGradingLayer)
  const activePeerCount = useCanvasStore((s) => s.activePeersByBoard[surface.id] ?? 0)
  const remoteEphemeralMap = useCanvasStore((s) => s.ephemeralStrokesByBoard[surface.id])

  useEffect(() => {
    if (payload.hideGradingLayer !== undefined) {
      setShowAiLayer(!payload.hideGradingLayer)
    }
  }, [payload.hideGradingLayer])
  const [pressureStatus, setPressureStatus] = useState<'idle' | 'real' | 'simulated'>('idle')
  const [historyTick, setHistoryTick] = useState(0)
  const [fallbackSaveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [canvasPromptPending, setCanvasPromptPending] = useState(false)
  const mainRunStatus = useUIStore((s) => s.runState.status)
  const mainStreamingId = useUIStore((s) => s.streamingAssistantId)

  useEffect(() => {
    if (!mainStreamingId && mainRunStatus !== 'running' && canvasPromptPending) {
      setCanvasPromptPending(false)
    }
  }, [canvasPromptPending, mainRunStatus, mainStreamingId])

  const [dragFileOver, setDragFileOver] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title?: string; filePath?: string } | null>(null)
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [editingNoteDraft, setEditingNoteDraft] = useState('')
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null)
  const [editingTitleDraft, setEditingTitleDraft] = useState('')
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null)
  const [editingEdgeDraft, setEditingEdgeDraft] = useState('')
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  // Eraser ring moves its own DOM element so hovering never re-renders the whole board
  const [eraserCursorShown, setEraserCursorShown] = useState(false)
  const eraserCursorRef = useRef<HTMLDivElement>(null)
  const eraserCursorPosRef = useRef({ x: 0, y: 0 })
  const [lassoAskOpen, setLassoAskOpen] = useState(false)
  const sessionFile = useUIStore(s => s.historySessionFile)
  const workspace = useUIStore(s => s.currentWorkspace)
  const [lassoAskDraft = '', setLassoAskDraft] = useWorkbenchDraft<string>(JSON.stringify(['lasso', workspace, sessionFile, surface.id]))
  const [interactiveUnlockedNodeId, setInteractiveUnlockedNodeId] = useState<string | null>(null)
  const expandedBodyRef = useRef<HTMLDivElement>(null)
  const spacePressed = useSpacePanKey(true)

  const setExpandedNodeId = useCallback(
    (nodeId: string | null) => {
      setSelectedIds(nodeId ? [nodeId] : [])
      setSelectedStrokeIds([])
      setLassoSelectionBounds(null)
      setLassoAskOpen(false)
      updateSurface(surface.id, { expandedNodeId: nodeId })
    },
    [surface.id, updateSurface],
  )

  const commitActiveStrokes = useCallback(
    (nextList: CanvasInkStroke[]) => {
      if (expandedNode) {
        const host = expandedBodyRef.current
        let next = expandedNode
        if (expandedNode.type === 'review-view' && host) {
          const view = host.querySelector<HTMLElement>('[data-review-pose]')
          if (!view && nextList.length) return
          const pose = reviewPose.safeParse(JSON.parse(view?.dataset.reviewPose ?? '{}')).data ?? {}
          next = { ...expandedNode, reviewPose: { ...pose,
            frame: nextList.length ? pose.frame ?? [host.clientWidth, host.clientHeight] : undefined } }
        }
        updateSurface(surface.id, { upsertNodes: [{ ...next, strokes: nextList }] })
      } else {
        updateSurface(surface.id, { replaceStrokes: nextList })
      }
    },
    [expandedNode, surface.id, updateSurface],
  )

  // Transient 60fps interaction state (drag-panning writes straight to DOM once per rAF)
  const [panning, setPanning] = useState(false)
  const panOriginRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const livePanRef = useRef<{ x: number; y: number } | null>(null)
  const livePanFrameRef = useRef<number | null>(null)
  const pinchOriginRef = useRef<{
    centroidX: number
    centroidY: number
    distance: number
    panX: number
    panY: number
    zoom: number
  } | null>(null)

  const [movingIds, setMovingIds] = useState<string[]>([])
  const [movingStrokeIds, setMovingStrokeIds] = useState<string[]>([])
  const [moveDelta, setMoveDelta] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 })
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const moveRef = useRef<{
    nodeIds: string[]
    strokeIds: string[]
    startX: number
    startY: number
    activated: boolean
    baseBounds?: InkBBox | null
  } | null>(null)

  const [resizingId, setResizingId] = useState<string | null>(null)
  const [resizeDelta, setResizeDelta] = useState<{ dw: number; dh: number }>({ dw: 0, dh: 0 })
  const resizeRef = useRef<{ id: string; startX: number; startY: number; baseW: number; baseH: number } | null>(null)

  // Lasso selection box scale drag
  const [lassoScalePreview, setLassoScalePreview] = useState<{
    sx: number
    sy: number
    ox: number
    oy: number
  } | null>(null)
  const lassoScaleRef = useRef<{
    startX: number
    startY: number
    bounds: InkBBox
    nodeIds: string[]
    strokeIds: string[]
  } | null>(null)

  // Marquee / Lasso drawing state
  const [marqueeRect, setMarqueeRect] = useState<InkBBox | null>(null)
  const marqueeRef = useRef<{ startX: number; startY: number } | null>(null)
  const [lassoPoints, setLassoPoints] = useState<{ x: number; y: number }[]>([])
  const lassoRef = useRef<{ points: { x: number; y: number }[]; rectStart?: { x: number; y: number } } | null>(null)

  // Edge connection drag from node 4-side anchor handles
  const [connectingEdge, setConnectingEdge] = useState<{
    fromId: string
    fromSide: Exclude<CanvasBoardEdgeSide, 'auto'>
    startX: number
    startY: number
    curX: number
    curY: number
  } | null>(null)

  // Wet ink & eraser mutable refs (zero React re-renders during 240Hz drawing!)
  const activeInkRef = useRef<{
    pointerId: number
    pointerType: string
    stroke: CanvasInkStroke
    rawPoints: CanvasInkPoint[]
    predictedTail?: CanvasInkPoint[]
    startTimeMs: number
    lazyFilter: LazyStringFilter | null
    stabilizer: OneEuroStabilizer | null
    predictor: KalmanPointerPredictor
    rawMode: boolean
    realPressureLocked?: boolean
    isLaser?: boolean
    straightHighlighter?: boolean
    temporaryEraser?: boolean
    snappedToShape?: boolean
    holdAnchor?: { x: number; y: number }
  } | null>(null)
  const fadingLasersRef = useRef<{ stroke: CanvasInkStroke; endedAt: number }[]>([])
  const laserRafRef = useRef<number | null>(null)
  const holdSnapTimerRef = useRef<number | null>(null)
  const lastEphemeralSentAtRef = useRef<number>(0)
  const activeEraserRef = useRef<{
    pointerId: number
    points: { x: number; y: number }[]
    draft: EraserDraft
    mode: 'stroke' | 'brush'
  } | null>(null)

  const runtimeMetaRef = useRef<Record<string, CanvasNodeRuntimeMeta>>({})
  const flushTimerRef = useRef<number | null>(null)
  const saveState = surface.hub?.state ?? fallbackSaveState
  const saveTimerRef = useRef<number | null>(null)
  const lastFlushedSigRef = useRef('')
  const lastAutoFitSigRef = useRef('')
  const lastSavedSigRef = useRef('')
  const hydratedFileRef = useRef<string | null>(null)
  const userAdjustedViewportRef = useRef(visit?.manual ?? false)
  const lastFocusNonceRef = useRef(visit?.focusNonce)
  const lastStageSize = useRef<{ w: number; h: number } | null>(null)

  const latestFlushInputsRef = useRef({
    pan,
    zoom,
    stageSize,
    selectedIds,
  })
  latestFlushInputsRef.current = { pan, zoom, stageSize, selectedIds }

  // Pointer capture does not cover wheel events. Freeze the actual observation
  // frame before the first stroke is saved, even above native model controls.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const holdView = (event: WheelEvent) => {
      if (!activeInkRef.current && !activeEraserRef.current && !lassoRef.current &&
          !moveRef.current && !resizeRef.current && !pinchOriginRef.current && !panOriginRef.current) return
      event.preventDefault()
      event.stopPropagation()
    }
    stage.addEventListener('wheel', holdView, { capture: true, passive: false })
    return () => stage.removeEventListener('wheel', holdView, true)
  }, [])

  // Captured pointer events may outlive their board or expanded card.
  useEffect(() => {
    activeInkRef.current = null
    activeEraserRef.current = null
    arbiterRef.current.reset()
    if (holdSnapTimerRef.current !== null) window.clearTimeout(holdSnapTimerRef.current)
    holdSnapTimerRef.current = null
  }, [surface.id, surface.hub?.epoch, surface.hub?.instance, expandedNode?.id])

  const clearToast = useRef<string | number | null>(null)
  const dismissClearToast = useCallback(() => {
    if (clearToast.current !== null) toast.dismiss(clearToast.current)
    clearToast.current = null
  }, [])

  // A new board instance starts with no transient selection or pointer state.
  useEffect(() => {
    setSelectedIds([])
    setSelectedStrokeIds([])
    setLassoSelectionBounds(null)
    setSelectedEdgeId(null)
    pathCacheRef.current = new WeakMap()
    return dismissClearToast
  }, [dismissClearToast, surface.id, surface.hub?.epoch, surface.hub?.instance])

  // Request Chromium OS-level Delegated Ink Presenter when supported (Windows DirectComposition)
  useEffect(() => {
    const canvas = wetCanvasRef.current
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { ink?: { requestPresenter?: (opts: { presentationArea: HTMLElement }) => Promise<DelegatedInkPresenter> } }) : null
    if (!canvas || !nav?.ink?.requestPresenter) return
    let cancelled = false
    void nav.ink
      .requestPresenter({ presentationArea: canvas })
      .then((presenter) => {
        if (!cancelled) inkPresenterRef.current = presenter
      })
      .catch(() => {
        inkPresenterRef.current = null
      })
    return () => {
      cancelled = true
      inkPresenterRef.current = null
    }
  }, [surface.id])

  // Cold-boot only: reload strokes from linked `.canvas.json` on initial mount if localStorage stripped heavy strokes (>180)
  useEffect(() => {
    if (hydratedFileRef.current !== null) return
    hydratedFileRef.current = payload.filePath ?? '__mounted__'
    const fp = payload.filePath
    if (surface.hub || !fp || strokes.length > 0) return
    void ipcClient
      .invoke('canvas.board.open', {
        filePath: fp,
        workspaceRoot: getActiveCanvasWorkspaceRoot(),
      })
      .then((res) => {
        if (res?.ok && res.document?.payload) {
          const diskPayload = res.document.payload as CanvasBoardPayload
          const current = useCanvasStore.getState().surfaces.find(s => s.id === surface.id)
          if (!current?.hub && current?.payload === payload && (diskPayload.strokes?.length ?? 0) > 0) {
            updateSurface(surface.id, {
              replaceStrokes: diskPayload.strokes,
              ...(diskPayload.background ? { background: diskPayload.background } : {}),
            })
          }
        }
      })
      .catch(() => {})
  }, [payload, strokes.length, surface.hub, surface.id, updateSurface])

  // Only legacy, renderer-owned boards need a fallback. Hub acknowledgements own the normal path.
  useEffect(() => {
    if (surface.hub) return
    const hasCardStrokes = nodes.some((n) => (n.strokes?.length ?? 0) > 0)
    if (nodes.length === 0 && boardStrokes.length === 0 && !hasCardStrokes && !payload.filePath) return
    const sig = JSON.stringify({
      title: surface.title,
      nodes,
      edges,
      strokes: boardStrokes,
      background: payload.background,
    })
    if (sig === lastSavedSigRef.current) return
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    setSaveState('saving')
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      const ws = getActiveCanvasWorkspaceRoot()
      void ipcClient
        .invoke('canvas.board.save', {
          id: surface.id,
          title: surface.title,
          subtitle: surface.subtitle,
          payload: {
            ...payload,
            nodes,
            edges,
            strokes: boardStrokes,
          },
          filePath: payload.filePath ?? null,
          workspaceRoot: ws,
        })
        .then((res) => {
          if (res?.ok && res.filePath) {
            lastSavedSigRef.current = sig
            setSaveState('saved')
            if (res.filePath !== payload.filePath) {
              updateSurface(surface.id, { filePath: String(res.filePath) })
            }
          } else {
            setSaveState('error')
          }
        })
        .catch(() => {
          setSaveState('error')
        })
    }, 800)
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    }
  }, [boardStrokes, edges, nodes, payload, surface.hub, surface.id, surface.subtitle, surface.title, updateSurface])

  // Deferred actions (toast, drop, page drag) may run after a peer edit or board replacement.
  const captureSnapshot = useCallback(() => {
    const live = useCanvasStore.getState().surfaces.find(s => s.id === surface.id)
    if (live?.kind !== 'board' || live.hub?.epoch !== surface.hub?.epoch || live.hub?.instance !== surface.hub?.instance) return null
    return boardSnapshot(live.payload as CanvasBoardPayload)
  }, [surface.id, surface.hub?.epoch, surface.hub?.instance])

  const pushHistory = useCallback(() => {
    const before = captureSnapshot()
    if (!before) return
    dismissClearToast()
    history.push(before)
    setHistoryTick((n) => n + 1)
  }, [captureSnapshot, dismissClearToast, history])

  const travelHistory = useCallback((direction: 'undo' | 'redo') => {
    const live = captureSnapshot()
    if (!live) return
    const next = history[direction](live)
    if (!next) return
    dismissClearToast()
    updateSurface(surface.id, { payloadPatch: { ...next, pages: next.pages ?? [] } })
    setSelectedPageIds([])
    setSelectedStrokeIds([])
    setLassoSelectionBounds(null)
    setHistoryTick((n) => n + 1)
  }, [captureSnapshot, dismissClearToast, surface.id, updateSurface, history])

  const handleUndo = useCallback(() => travelHistory('undo'), [travelHistory])
  const handleRedo = useCallback(() => travelHistory('redo'), [travelHistory])

  const offerUndo = (message: string) => {
    const id = userActionToast.success(message, {
      action: { label: t('canvas:board.undo'), onClick: () => { if (clearToast.current === id) handleUndo() } },
    })
    clearToast.current = id
  }

  const flushInteraction = useCallback(() => {
    if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current)
    flushTimerRef.current = null
    const { pan: p, zoom: z, stageSize: ss, selectedIds: sel } = latestFlushInputsRef.current
    if (!(ss.w > 0 && ss.h > 0)) return
    const metaSnapshot = { ...runtimeMetaRef.current }
    const playingId =
      Object.entries(metaSnapshot).find(([, m]) => m.playing)?.[0] ?? null
    const viewport: CanvasBoardViewportState = {
      panX: Math.round(p.x),
      panY: Math.round(p.y),
      zoom: z,
      stageWidth: Math.round(ss.w),
      stageHeight: Math.round(ss.h),
    }
    const manualViewport = userAdjustedViewportRef.current
    const viewedFocusNonce = lastFocusNonceRef.current
    rememberVisit(visitKey, { viewport, manual: manualViewport, focusNonce: viewedFocusNonce })
    const nextPayload = {
      manualViewport, viewedFocusNonce,
      nodeRuntimeMeta: metaSnapshot,
      viewport,
      selectedNodeIds: sel,
      activePlayingNodeId: playingId,
    }
    const sig = JSON.stringify(nextPayload)
    if (sig === lastFlushedSigRef.current) return
    lastFlushedSigRef.current = sig
    return recordInteraction(surface.id, nextPayload)
  }, [recordInteraction, surface.id, visitKey])

  const scheduleFlushInteraction = useCallback(() => {
    if (flushTimerRef.current === null) flushTimerRef.current = window.setTimeout(flushInteraction, 120)
  }, [flushInteraction])

  useEffect(() => {
    const root = surfaceRef.current
    if (!root) return
    const detach = attachBoardInput(surface.id, root, () => markCanvasInteraction(surface.id))
    const unregister = registerBoardFlush(surface.id, flushInteraction)
    return () => {
      detach()
      unregister()
      if (flushTimerRef.current !== null) void flushInteraction()
    }
  }, [surface.id, flushInteraction])

  useEffect(() => {
    scheduleFlushInteraction()
  }, [pan.x, pan.y, zoom, stageSize.w, stageSize.h, selectedIds, scheduleFlushInteraction])

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setStageSize(prev =>
        prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height })
    }
    measure()
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const { themeTokens, isDarkSurface, resolvedForeground } = useBoardTheme(payload.background)

  // Render dry strokes onto the GPU-backed dry `<canvas>` (supports both free-board world coords and expanded-card 0..1000 coords)
  const renderDryInkCanvas = useCallback(
    (strokeList: readonly CanvasInkStroke[], viewPan?: { x: number; y: number }) => {
      const panX = viewPan ? viewPan.x : pan.x
      const panY = viewPan ? viewPan.y : pan.y
      const canvas = dryCanvasRef.current
      if (!canvas || typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return
      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
      const hostRect = expandedNode
        ? expandedBodyRef.current?.getBoundingClientRect()
        : null
      const w = Math.max(1, Math.round(hostRect?.width || stageSize.w))
      const h = Math.max(1, Math.round(hostRect?.height || stageSize.h))
      const targetW = Math.round(w * dpr)
      const targetH = Math.round(h * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      const ctx = (() => {
        try {
          return canvas.getContext('2d')
        } catch {
          return null
        }
      })()
      if (!ctx) return
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, targetW, targetH)
      if (strokeList.length === 0) return

      if (expandedNode) {
        ctx.setTransform((w / CARD_INK_NORM_SCALE) * dpr, 0, 0, (h / CARD_INK_NORM_SCALE) * dpr, 0, 0)
      } else {
        ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY)
      }

      const visMinX = expandedNode ? -64 : -panX / zoom - 64
      const visMinY = expandedNode ? -64 : -panY / zoom - 64
      const visMaxX = expandedNode ? CARD_INK_NORM_SCALE + 64 : (w - panX) / zoom + 64
      const visMaxY = expandedNode ? CARD_INK_NORM_SCALE + 64 : (h - panY) / zoom + 64

      const movingSet = movingStrokeIds.length > 0 ? new Set(movingStrokeIds) : null
      const selectedSet = selectedStrokeIds.length > 0 ? new Set(selectedStrokeIds) : null

      for (const stroke of strokeList) {
        if (!showAiLayer && stroke.author === 'ai') continue
        const b = strokeBBox(stroke)
        const isMoving = Boolean(movingSet?.has(stroke.id))
        const isScaling = Boolean(lassoScalePreview && selectedSet?.has(stroke.id))
        if (
          !isMoving &&
          !isScaling &&
          (b.maxX < visMinX || b.minX > visMaxX || b.maxY < visMinY || b.minY > visMaxY)
        ) {
          continue
        }
        ctx.save()
        if (isMoving && (moveDelta.dx !== 0 || moveDelta.dy !== 0)) {
          ctx.translate(moveDelta.dx, moveDelta.dy)
        } else if (isScaling && lassoScalePreview) {
          ctx.translate(lassoScalePreview.ox, lassoScalePreview.oy)
          ctx.scale(lassoScalePreview.sx, lassoScalePreview.sy)
          ctx.translate(-lassoScalePreview.ox, -lassoScalePreview.oy)
        }
        drawInkStrokeToContext(ctx, stroke, resolvedForeground, pathCacheRef.current, { isDarkSurface })
        ctx.restore()
      }
    },
    [
      expandedNode,
      isDarkSurface,
      lassoScalePreview,
      moveDelta.dx,
      moveDelta.dy,
      movingStrokeIds,
      pan.x,
      pan.y,
      resolvedForeground,
      selectedStrokeIds,
      showAiLayer,
      stageSize.h,
      stageSize.w,
      zoom,
    ],
  )

  useEffect(() => {
    const draft = activeEraserRef.current?.draft
    draft?.rebase(strokes)
    renderDryInkCanvas(draft?.strokes ?? strokes, livePanRef.current ?? undefined)
  }, [renderDryInkCanvas, strokes])

  const paintLivePan = () => {
    livePanFrameRef.current = null
    const live = livePanRef.current
    if (!live) return
    if (worldRef.current) {
      worldRef.current.style.transform = `translate3d(${live.x}px, ${live.y}px, 0) scale(${zoom})`
    }
    const backgroundPosition = buildBoardBackgroundStyle(payload.background, live, zoom).style.backgroundPosition
    if (stageRef.current && typeof backgroundPosition === 'string') {
      stageRef.current.style.backgroundPosition = backgroundPosition
    }
    renderDryInkCanvas(strokes, live)
  }

  const scheduleLivePan = (next: { x: number; y: number }) => {
    livePanRef.current = next
    if (livePanFrameRef.current == null) {
      livePanFrameRef.current = requestAnimationFrame(paintLivePan)
    }
  }

  const commitLivePan = (): { x: number; y: number } | null => {
    if (livePanFrameRef.current != null) {
      cancelAnimationFrame(livePanFrameRef.current)
      paintLivePan()
    }
    const live = livePanRef.current
    livePanRef.current = null
    if (live) setPan(live)
    return live
  }

  useEffect(
    () => () => {
      if (livePanFrameRef.current != null) cancelAnimationFrame(livePanFrameRef.current)
    },
    [],
  )

  // Render live wet stroke directly onto wet `<canvas>` without React state churn
  const paintWetStroke = useCallback(
    (stroke: CanvasInkStroke | null) => {
      const canvas = wetCanvasRef.current
      if (!canvas || (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))) return
      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
      const hostRect = expandedNode
        ? expandedBodyRef.current?.getBoundingClientRect()
        : null
      const w = Math.max(1, Math.round(hostRect?.width || stageSize.w))
      const h = Math.max(1, Math.round(hostRect?.height || stageSize.h))
      const targetW = Math.round(w * dpr)
      const targetH = Math.round(h * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      const ctx = (() => {
        try {
          return canvas.getContext('2d')
        } catch {
          return null
        }
      })()
      if (!ctx) return
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, targetW, targetH)
      const now = Date.now()
      fadingLasersRef.current = fadingLasersRef.current.filter((it) => now - it.endedAt < 700)
      const fadingLasers = fadingLasersRef.current
      const remoteFrames = expandedNode ? [] : Object.values(remoteEphemeralMap ?? {})
      const hasLocal = Boolean(stroke && stroke.points.length > 0)
      const eraserTrail =
        activeEraserRef.current && eraserMode === 'stroke' && activeEraserRef.current.points.length >= 2
          ? activeEraserRef.current.points.slice(-18)
          : null
      if (!hasLocal && remoteFrames.length === 0 && fadingLasers.length === 0 && !eraserTrail) return
      if (expandedNode) {
        ctx.setTransform((w / CARD_INK_NORM_SCALE) * dpr, 0, 0, (h / CARD_INK_NORM_SCALE) * dpr, 0, 0)
      } else {
        ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * pan.x, dpr * pan.y)
      }
      if (eraserTrail) {
        ctx.save()
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        const invScale = expandedNode ? CARD_INK_NORM_SCALE / Math.max(1, w) : 1 / Math.max(0.25, zoom)
        for (let i = 1; i < eraserTrail.length; i++) {
          const frac = i / (eraserTrail.length - 1)
          ctx.beginPath()
          ctx.moveTo(eraserTrail[i - 1].x, eraserTrail[i - 1].y)
          ctx.lineTo(eraserTrail[i].x, eraserTrail[i].y)
          ctx.strokeStyle = isDarkSurface
            ? `rgba(248, 113, 113, ${(0.12 + 0.42 * frac).toFixed(2)})`
            : `rgba(225, 29, 72, ${(0.10 + 0.36 * frac).toFixed(2)})`
          ctx.lineWidth = (1.5 + 2.2 * frac) * invScale
          ctx.stroke()
        }
        ctx.restore()
      }
      for (const rf of remoteFrames) {
        if (!rf.points.length) continue
        if (!showAiLayer && (rf.author === 'ai' || rf.layer === 'grading')) continue
        drawInkStrokeToContext(
          ctx,
          {
            id: rf.strokeId,
            tool: rf.tool,
            brush: rf.brush,
            color: rf.color,
            size: rf.size,
            opacity: rf.opacity,
            author: rf.author,
            layer: rf.layer,
            hasRealPressure: true,
            straight: rf.straight,
            points: rf.points,
          },
          resolvedForeground,
          undefined,
          { isDarkSurface },
        )
      }
      for (const fl of fadingLasers) {
        const age = Math.max(0, Math.min(1, (now - fl.endedAt) / 700))
        const fadeOpacity = (1 - age) * (1 - age)
        drawInkStrokeToContext(
          ctx,
          { ...fl.stroke, opacity: fadeOpacity },
          resolvedForeground,
          undefined,
          { isDarkSurface },
        )
      }
      if (hasLocal && stroke) {
        drawInkStrokeToContext(ctx, stroke, resolvedForeground, undefined, {
          isDarkSurface,
          predictedTail: activeInkRef.current?.predictedTail,
        })
      }
    },
    [eraserMode, expandedNode, isDarkSurface, pan.x, pan.y, remoteEphemeralMap, resolvedForeground, showAiLayer, stageSize.h, stageSize.w, zoom],
  )

  const wetFrameRef = useRef<number | null>(null)
  const pendingWetStrokeRef = useRef<CanvasInkStroke | null>(null)
  const renderWetStroke = useCallback(
    (stroke: CanvasInkStroke | null) => {
      if (!stroke) {
        if (wetFrameRef.current != null) {
          cancelAnimationFrame(wetFrameRef.current)
          wetFrameRef.current = null
        }
        pendingWetStrokeRef.current = null
        paintWetStroke(null)
        return
      }
      pendingWetStrokeRef.current = stroke
      if (wetFrameRef.current == null) {
        wetFrameRef.current = requestAnimationFrame(() => {
          wetFrameRef.current = null
          const pending = pendingWetStrokeRef.current
          if (pending) paintWetStroke(pending)
        })
      }
    },
    [paintWetStroke],
  )

  useEffect(
    () => () => {
      if (wetFrameRef.current != null) cancelAnimationFrame(wetFrameRef.current)
    },
    [],
  )

  useEffect(() => {
    renderWetStroke(activeInkRef.current?.stroke ?? null)
  }, [remoteEphemeralMap, renderWetStroke])

  const fitBounds = useCallback(
    (targetNodes: readonly CanvasBoardNode[], includeStrokes = false) => {
      const el = stageRef.current
      const w = el?.clientWidth || stageSize.w
      const h = el?.clientHeight || stageSize.h
      const bounds = includeStrokes
        ? computeBoardBounds(targetNodes, payload.pages, boardStrokes)
        : computeBoardBounds(targetNodes)
      if (!bounds || w <= 0 || h <= 0) {
        setPan({ x: 32, y: 32 })
        setZoom(1)
        return
      }
      const pad = targetNodes.every(n => n.type === 'review-view') ? 18 : targetNodes.length === 1 && strokes.length === 0 ? 36 : 48
      const scaleX = (w - pad * 2) / Math.max(1, bounds.width)
      const scaleY = (h - pad * 2 - 48) / Math.max(1, bounds.height)
      const maxAutoZoom = targetNodes.length === 1 && strokes.length === 0 ? 1.15 : 1
      const nextZoom = clampZoom(Math.min(maxAutoZoom, scaleX, scaleY))
      const nextX = (w - bounds.width * nextZoom) / 2 - bounds.minX * nextZoom
      const nextY = (h - 40 - bounds.height * nextZoom) / 2 - bounds.minY * nextZoom
      setZoom(nextZoom)
      setPan({ x: Math.round(nextX), y: Math.round(nextY) })
    },
    [stageSize.h, stageSize.w, boardStrokes, payload.pages],
  )

  useLayoutEffect(() => {
    const { w, h } = stageSize
    if (w < 64 || h < 64) return
    const prior = lastStageSize.current
    lastStageSize.current = stageSize
    if (userAdjustedViewportRef.current) {
      if (!prior && visit) {
        setPan(recenter(visit.viewport, stageSize))
        setZoom(visit.viewport.zoom)
      } else if (prior && (w !== prior.w || h !== prior.h)) {
        setPan(p => ({ x: p.x + (w - prior.w) / 2, y: p.y + (h - prior.h) / 2 }))
      }
      return
    }
    // Only content geometry and the available pane can change an automatic fit.
    // Do not reframe on every saved pose, selection, remote stroke or presence echo.
    const bounds = computeBoardBounds(nodes, payload.pages)
    const sig = [Math.round(w), Math.round(h), nodes.length,
      bounds?.minX, bounds?.minY, bounds?.width, bounds?.height].join('/')
    if (sig === lastAutoFitSigRef.current) return
    lastAutoFitSigRef.current = sig
    if (bounds || boardStrokes.length) fitBounds(nodes, true)
  }, [boardStrokes.length, fitBounds, nodes, payload.pages, stageSize, visit])

  useLayoutEffect(() => {
    if (!stageSize.w || !stageSize.h || !payload.focusNodeId || payload.focusNonce === lastFocusNonceRef.current) return
    lastFocusNonceRef.current = payload.focusNonce
    if (payload.focusNodeId === 'fit') {
      userAdjustedViewportRef.current = false
      fitBounds(nodes, true)
      return
    }
    const target = nodes.find((n) => n.id === payload.focusNodeId)
    if (target) {
      userAdjustedViewportRef.current = true
      fitBounds([target])
      setSelectedIds([target.id])
    }
  }, [fitBounds, nodes, payload.focusNodeId, payload.focusNonce, stageSize])

  // Revisit a snapshot without changing the stored snapshot or publishing a synthetic board edit.
  const quoteTarget = useCanvasQuoteTarget(s => s.target)
  useEffect(() => {
    const el = stageRef.current
    if (!quoteTarget || quoteTarget.surfaceId !== surface.id || !el?.clientWidth || !el.clientHeight) return
    if (!quoteTarget.review) useCanvasQuoteTarget.setState({ target: null })
    const expanded = quoteTarget.expandedNodeId && nodes.some(n => n.id === quoteTarget.expandedNodeId)
      ? quoteTarget.expandedNodeId : null
    if ((expandedNode?.id ?? null) !== expanded) setExpandedNodeId(expanded)
    const box = quoteTarget.region
    if (!box) return
    if (!expanded) {
      const scale = clampZoom(Math.min(1.6, (el.clientWidth - 60) / Math.max(1, box.maxX - box.minX),
        (el.clientHeight - 148) / Math.max(1, box.maxY - box.minY)))
      userAdjustedViewportRef.current = true
      setZoom(scale)
      setPan({ x: (el.clientWidth - (box.minX + box.maxX) * scale) / 2,
        y: (el.clientHeight - (box.minY + box.maxY) * scale) / 2 })
    }
    const ids = nodes.filter(n => quoteTarget.nodeIds?.includes(n.id)).map(n => n.id)
    const ink = (expanded ? nodes.find(n => n.id === expanded)?.strokes ?? [] : boardStrokes)
      .filter(stroke => quoteTarget.strokeIds?.includes(stroke.id)).map(stroke => stroke.id)
    setSelectedIds(ids)
    setSelectedStrokeIds(ink)
    setLassoSelectionBounds(ids.length || ink.length ? box : null)
  }, [quoteTarget, surface.id, stageSize, nodes, boardStrokes, expandedNode, setExpandedNodeId])

  const overlapCount = useMemo(() => countOverlaps(nodes), [nodes])
  const spatialReport = useCallback(() => {
    const { pan, zoom, stageSize, selectedIds } = latestFlushInputsRef.current
    return computeBoardSpatialReport(payload, runtimeMetaRef.current, {
      panX: pan.x, panY: pan.y, zoom, stageWidth: stageSize.w, stageHeight: stageSize.h,
    }, selectedIds)
  }, [payload])

  const handleNodeRuntime = useCallback(
    (nodeId: string, meta: CanvasNodeRuntimeMeta) => {
      runtimeMetaRef.current[nodeId] = meta
      scheduleFlushInteraction()
    },
    [scheduleFlushInteraction],
  )

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      if (expandedNode) {
        const rect = (expandedBodyRef.current ?? stageRef.current)?.getBoundingClientRect()
        if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 500, y: 500 }
        return {
          x: round1(((clientX - rect.left) / rect.width) * CARD_INK_NORM_SCALE),
          y: round1(((clientY - rect.top) / rect.height) * CARD_INK_NORM_SCALE),
        }
      }
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect) return { x: 48, y: 48 }
      return {
        x: round1((clientX - rect.left - pan.x) / zoom),
        y: round1((clientY - rect.top - pan.y) / zoom),
      }
    },
    [expandedNode, pan.x, pan.y, zoom],
  )

  const worldBoxToViewportRect = useCallback(
    (box: InkBBox, pad = 12): { left: number; top: number; width: number; height: number } | null => {
      if (expandedNode) {
        const rect = (expandedBodyRef.current ?? stageRef.current)?.getBoundingClientRect()
        if (!rect || rect.width <= 0 || rect.height <= 0) return null
        const left = Math.max(rect.left, rect.left + (box.minX / CARD_INK_NORM_SCALE) * rect.width - pad)
        const top = Math.max(rect.top, rect.top + (box.minY / CARD_INK_NORM_SCALE) * rect.height - pad)
        const right = Math.min(rect.right, rect.left + (box.maxX / CARD_INK_NORM_SCALE) * rect.width + pad)
        const bottom = Math.min(rect.bottom, rect.top + (box.maxY / CARD_INK_NORM_SCALE) * rect.height + pad)
        if (right - left < 16 || bottom - top < 16) return null
        return { left, top, width: right - left, height: bottom - top }
      }
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect) return null
      const left = Math.max(rect.left, rect.left + box.minX * zoom + pan.x - pad)
      const top = Math.max(rect.top, rect.top + box.minY * zoom + pan.y - pad)
      const right = Math.min(rect.right, rect.left + box.maxX * zoom + pan.x + pad)
      const bottom = Math.min(rect.bottom, rect.top + box.maxY * zoom + pan.y + pad)
      if (right - left < 16 || bottom - top < 16) return null
      return { left, top, width: right - left, height: bottom - top }
    },
    [expandedNode, pan.x, pan.y, zoom],
  )

  const probeImageDimensions = (dataUrl: string): Promise<{ w: number; h: number } | null> =>
    new Promise((resolve) => {
      if (typeof Image === 'undefined') {
        resolve(null)
        return
      }
      const img = new Image()
      const timer = window.setTimeout(() => resolve(null), 1500)
      img.onload = () => {
        window.clearTimeout(timer)
        resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : null)
      }
      img.onerror = () => {
        window.clearTimeout(timer)
        resolve(null)
      }
      img.src = dataUrl
    })

  const computeFittedImageCardSize = (nat?: { w: number; h: number } | null): { w: number; h: number } => {
    if (!nat || nat.w <= 0 || nat.h <= 0) return DEFAULT_NODE_SIZE.image
    const maxW = 580
    const maxH = 460
    const minW = 180
    const minH = 120
    const scale = Math.min(1, maxW / nat.w, maxH / nat.h)
    let w = Math.round(nat.w * scale)
    let h = Math.round(nat.h * scale)
    if (w < minW && h < minH) {
      const up = Math.min(minW / w, minH / h)
      w = Math.round(w * up)
      h = Math.round(h * up)
    }
    return { w: Math.max(140, Math.min(maxW, w)), h: Math.max(100, Math.min(maxH, h)) }
  }

  const insertImageAssetNodeAt = useCallback(
    (
      assetPath: string,
      title: string,
      naturalSize?: { w: number; h: number } | null,
      dropWorld?: { x: number; y: number },
    ) => {
      const size = computeFittedImageCardSize(naturalSize)
      const cx = dropWorld?.x ?? Math.round((stageSize.w / 2 - pan.x) / zoom)
      const cy = dropWorld?.y ?? Math.round((stageSize.h / 2 - pan.y) / zoom)
      const node: CanvasBoardNode = {
        id: `image-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'image',
        x: Math.round(cx - size.w / 2),
        y: Math.round(cy - size.h / 2),
        w: size.w,
        h: size.h,
        title: title || t('canvas:cardNames.image'),
        filePath: assetPath,
        trustScope: 'user',
      }
      pushHistory()
      updateSurface(surface.id, { upsertNodes: [node] })
      setSelectedIds([node.id])
      toast.success(t('canvas:board.assetAdded'))
    },
    [pan.x, pan.y, pushHistory, stageSize.h, stageSize.w, surface.id, updateSurface, zoom],
  )

  const addMediaFilesAt = useCallback(
    async (filePaths: string[], dropWorld?: { x: number; y: number }) => {
      const added: CanvasBoardNode[] = []
      const baseX = dropWorld?.x ?? Math.round((stageSize.w / 2 - pan.x) / zoom - 170)
      const baseY = dropWorld?.y ?? Math.round((stageSize.h / 2 - pan.y) / zoom - 110)
      const ws = getActiveCanvasWorkspaceRoot()
      const sessionFile = surface.sessionFile ?? getActiveCanvasSessionFile()

      for (let i = 0; i < filePaths.length; i++) {
        const fp = filePaths[i]
        const trimmed = fp.trim()
        if (!trimmed) continue

        // Images (local disk or already `canvas-asset://`) are ingested directly into the current Session's Managed Asset Vault
        // so desktop, popout, and mobile all read from one isolated authority with zero `outside_allowed_roots` conflicts.
        const inferred = trimmed.startsWith('canvas-asset://') ? 'image' : inferMediaKindFromPath(trimmed)
        if (inferred === 'image') {
          let assetPath = trimmed
          let title = trimmed.split(/[\\/]/).pop() || t('canvas:cardNames.image')
          if (!trimmed.startsWith('canvas-asset://')) {
            const ingested = await ipcClient.invoke('canvas.asset.ingestFile', {
              filePath: trimmed,
              sessionFile,
              workspaceRoot: ws,
            })
            if (!ingested?.ok || !ingested.assetPath) {
              toast.error(ingested?.error === 'asset_too_large'
                ? t('canvas:fileTooLarge')
                : t('canvas:board.assetFailed', { name: title }))
              continue
            }
            assetPath = String(ingested.assetPath)
            title = String(ingested.fileName || title)
          }
          const size = DEFAULT_NODE_SIZE.image
          added.push({
            id: `image-${Date.now().toString(36)}-${i}`,
            type: 'image',
            x: Math.round(baseX + i * 36),
            y: Math.round(baseY + i * 36),
            w: size.w,
            h: size.h,
            title,
            filePath: assetPath,
            trustScope: 'user',
          })
          continue
        }

        const res = await ipcClient.invoke('canvas.media.register', {
          filePath: trimmed,
          workspaceRoot: ws,
          sessionFile,
          trustScope: 'user',
        })
        if (!res?.ok || !res.absPath || !res.mediaKind) {
          toast.error(t('canvas:board.skippedFile', { name: trimmed.split(/[\\/]/).pop() || trimmed }))
          continue
        }
        const kind = res.mediaKind as 'audio' | 'video' | 'image'
        const size = DEFAULT_NODE_SIZE[kind]
        added.push({
          id: `${kind}-${Date.now().toString(36)}-${i}`,
          type: kind,
          x: Math.round(baseX + i * 36),
          y: Math.round(baseY + i * 36),
          w: size.w,
          h: size.h,
          title: String(res.fileName || trimmed.split(/[\\/]/).pop() || kind),
          filePath: String(res.absPath),
          trustScope: 'user',
        })
      }
      if (added.length > 0) {
        pushHistory()
        updateSurface(surface.id, { upsertNodes: added })
        setSelectedIds(added.map((n) => n.id))
        toast.success(t('canvas:board.filesAdded', { n: added.length }))
      }
    },
    [pan.x, pan.y, pushHistory, stageSize.h, stageSize.w, surface.id, surface.sessionFile, updateSurface, zoom],
  )

  const pickMediaFiles = async () => {
    try {
      const res = await ipcClient.invoke('canvas.media.pick', {})
      if (!res?.ok || !Array.isArray(res.items) || res.items.length === 0) return
      const paths = res.items
        .map((it: { absPath?: string }) => it.absPath)
        .filter((p: unknown): p is string => typeof p === 'string' && p.length > 0)
      if (paths.length > 0) await addMediaFilesAt(paths)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const addNoteCard = (table = false) => {
    const center = {
      x: Math.round((stageSize.w / 2 - pan.x) / zoom - 150),
      y: Math.round((stageSize.h / 2 - pan.y) / zoom - 90),
    }
    const id = `note-${Date.now().toString(36)}`
    pushHistory()
    updateSurface(surface.id, {
      upsertNodes: [
        {
          id,
          type: 'note',
          x: center.x,
          y: center.y,
          w: 280,
          h: 160,
          title: table ? t('canvas:hud.table') : t('canvas:board.noteTitle'),
          markdown: table ? '|   |   |   |\n|---|---|---|\n|   |   |   |\n|   |   |   |' : t('canvas:board.notePlaceholder', DEFAULT_NOTE_PLACEHOLDER),
          tone: table ? 'neutral' : 'amber',
          noteStyle: 'sticky',
        },
      ],
    })
    setSelectedIds([id])
  }

  const startEditingNote = (node: CanvasBoardNode) => {
    if (node.locked) return
    setEditingNoteId(node.id)
    setEditingNoteDraft(node.markdown ?? node.caption ?? '')
    setSelectedIds([node.id])
  }

  const commitEditingNote = (node: CanvasBoardNode, value: string) => {
    setEditingNoteId(null)
    const next = value.trim().length > 0 ? value : t('canvas:board.notePlaceholder', DEFAULT_NOTE_PLACEHOLDER)
    if (next === (node.markdown ?? node.caption ?? '')) return
    pushHistory()
    updateSurface(surface.id, {
      upsertNodes: [{ ...node, markdown: next }],
    })
  }

  const cancelEditingNote = () => setEditingNoteId(null)

  // The board stays mounted under the expanded card. Mounting two autofocus
  // editors would blur the first and commit it before the user can type.
  const renderNoteEditor = (node: CanvasBoardNode, expanded: boolean) => (
    <textarea
      autoFocus
      data-board-note-editor={node.id}
      aria-label={t('canvas:board.editNote')}
      placeholder={t('canvas:board.notePlaceholderEdit')}
      value={editingNoteDraft}
      onFocus={({ currentTarget }) => {
        if (currentTarget.value === DEFAULT_NOTE_PLACEHOLDER || currentTarget.value === t('canvas:board.notePlaceholder')) {
          currentTarget.select()
        }
      }}
      onChange={(e) => setEditingNoteDraft(e.target.value)}
      onBlur={() => commitEditingNote(node, editingNoteDraft)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault()
          commitEditingNote(node, editingNoteDraft)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancelEditingNote()
        }
      }}
      className={cn(
        'studio-thin-scroll min-h-0 flex-1 resize-none border bg-background text-foreground outline-none',
        expanded ? 'rounded-lg border-border/65 p-3 text-[13px]' : 'rounded border-border/60 px-2 py-1.5 text-[12px] focus:border-foreground/45',
      )}
    />
  )

  const startEditingTitle = (node: CanvasBoardNode) => {
    if (node.locked) return
    setEditingTitleId(node.id)
    setEditingTitleDraft(boardCardTitle(node))
  }

  const commitEditingTitle = (node: CanvasBoardNode, value: string) => {
    setEditingTitleId(null)
    const trimmed = value.trim()
    if (!trimmed || trimmed === node.title) return
    pushHistory()
    updateSurface(surface.id, {
      upsertNodes: [{ ...node, title: trimmed }],
    })
  }

  const commitEditingEdge = (edge: CanvasBoardEdge, label: string) => {
    setEditingEdgeId(null)
    const trimmed = label.trim()
    if (trimmed === (edge.label ?? '')) return
    pushHistory()
    updateSurface(surface.id, {
      upsertEdges: [{ ...edge, label: trimmed || undefined }],
    })
  }

  const handleClearUserStrokes = () => {
    const remaining = strokes.filter((s) => s.author === 'ai')
    if (remaining.length === strokes.length) return
    pushHistory()
    commitActiveStrokes(remaining)
    setSelectedStrokeIds([])
    setLassoSelectionBounds(null)
    offerUndo(t(expandedNode ? 'canvas:board.clearedCardInk' : 'canvas:board.clearedMyInk'))
  }

  const handleClearAiStrokes = () => {
    const remaining = strokes.filter((s) => s.author !== 'ai')
    if (remaining.length === strokes.length) return
    pushHistory()
    commitActiveStrokes(remaining)
    offerUndo(t('canvas:board.clearedAiInk'))
  }

  const handleClearBoardAll = () => {
    if (expandedNode) {
      handleClearUserStrokes()
      return
    }
    const hasAnything = strokes.length > 0 || nodes.length > 0 || (payload.pages?.length ?? 0) > 0
    if (!hasAnything) return
    pushHistory()
    updateSurface(surface.id, {
      removeNodeIds: nodes.map((n) => n.id),
      removeEdgeIds: edges.map((e) => e.id),
      removePageIds: (payload.pages ?? []).map((p) => p.id),
      replaceStrokes: [],
    })
    setSelectedIds([])
    setSelectedPageIds([])
    setSelectedStrokeIds([])
    setLassoSelectionBounds(null)
    setSelectedEdgeId(null)
    offerUndo(t('canvas:board.clearedBoard'))
  }

  const handleDeleteSelection = useCallback(() => {
    if (selectedIds.length === 0 && selectedPageIds.length === 0 && selectedStrokeIds.length === 0 && !selectedEdgeId) return
    pushHistory()
    if (expandedNode) {
      if (selectedStrokeIds.length > 0) {
        const rm = new Set(selectedStrokeIds)
        commitActiveStrokes(strokes.filter((s) => !rm.has(s.id)))
      }
    } else {
      updateSurface(surface.id, {
        ...(selectedIds.length > 0 ? { removeNodeIds: selectedIds } : {}),
        ...(selectedPageIds.length > 0 ? { removePageIds: selectedPageIds } : {}),
        ...(selectedStrokeIds.length > 0 ? { removeStrokeIds: selectedStrokeIds } : {}),
        ...(selectedEdgeId ? { removeEdgeIds: [selectedEdgeId] } : {}),
      })
    }
    setSelectedIds([])
    setSelectedPageIds([])
    setSelectedStrokeIds([])
    setLassoSelectionBounds(null)
    setSelectedEdgeId(null)
  }, [commitActiveStrokes, expandedNode, pushHistory, selectedEdgeId, selectedIds, selectedPageIds, selectedStrokeIds, strokes, surface.id, updateSurface])

  const handleDuplicateSelection = useCallback(() => {
    if (selectedIds.length === 0 && selectedStrokeIds.length === 0) return
    pushHistory()
    const offset = 28
    const suffix = Date.now().toString(36).slice(-4)
    const dupNodes: CanvasBoardNode[] = selectedIds
      .map((id) => nodes.find((n) => n.id === id))
      .filter((n): n is CanvasBoardNode => Boolean(n && n.type !== 'group'))
      .map((n, idx) => {
        const r = nodeRect(n)
        return {
          ...n,
          id: `${n.id}-dup-${suffix}-${idx}`,
          x: Math.round(r.x + offset),
          y: Math.round(r.y + offset),
        }
      })
    const dupStrokes: CanvasInkStroke[] = selectedStrokeIds
      .map((id) => strokes.find((s) => s.id === id))
      .filter((s): s is CanvasInkStroke => Boolean(s))
      .map((s, idx) => {
        const pts: CanvasInkPoint[] = s.points.map((pt): CanvasInkPoint =>
          pt.length >= 5
            ? [round1(pt[0] + offset), round1(pt[1] + offset), pt[2], pt[3] ?? 0, pt[4] ?? 0]
            : [round1(pt[0] + offset), round1(pt[1] + offset), pt[2]],
        )
        const next: CanvasInkStroke = { ...s, id: `stroke-dup-${suffix}-${idx}`, points: pts }
        next.bbox = computeStrokeBBox(next)
        return next
      })
    updateSurface(surface.id, {
      ...(dupNodes.length > 0 ? { upsertNodes: dupNodes } : {}),
      ...(dupStrokes.length > 0 ? { upsertStrokes: dupStrokes } : {}),
    })
    setSelectedIds(dupNodes.map((n) => n.id))
    setSelectedStrokeIds(dupStrokes.map((s) => s.id))
    if (lassoSelectionBounds) {
      setLassoSelectionBounds({
        minX: lassoSelectionBounds.minX + offset,
        minY: lassoSelectionBounds.minY + offset,
        maxX: lassoSelectionBounds.maxX + offset,
        maxY: lassoSelectionBounds.maxY + offset,
      })
    }
  }, [lassoSelectionBounds, nodes, pushHistory, selectedIds, selectedStrokeIds, strokes, surface.id, updateSurface])

  // Bind the image and its coordinates to one capture, including during a
  // popout handoff, a zoom gesture, a board update or a session change.
  const captureOrigin = useCallback(() => {
    const current = quoteOrigin()
    const stage = stageRef.current
    const before = latestFlushInputsRef.current
    const bounds = stage?.getBoundingClientRect()
    const revision = useCanvasStore.getState().surfaces.find(s => s.id === surface.id)?.updatedAt
    return () => {
      const now = latestFlushInputsRef.current
      const rect = stage?.getBoundingClientRect()
      return current() && stage?.isConnected === true && stage === stageRef.current &&
        before.zoom === now.zoom && before.pan.x === now.pan.x && before.pan.y === now.pan.y &&
        !!rect && !!bounds && rect.x === bounds.x && rect.y === bounds.y && rect.width === bounds.width && rect.height === bounds.height &&
        useCanvasStore.getState().surfaces.find(s => s.id === surface.id)?.updatedAt === revision
    }
  }, [surface.id])

  const handleSendCurrentPageToAi = useCallback(
    async (instruction: string, sendImmediately: boolean) => {
      const el = stageRef.current
      if (!el) return false
      if (hasReview) {
        toast.message(t('canvas:review.explicit'))
        return false
      }
      const current = captureOrigin()
      const rect = el.getBoundingClientRect()
      const shot = await captureCanvasRectPng(rect, { maxWidth: 1600, format: 'png' })
      if (!current() || !el.isConnected) { toast.message(t('common:workbench.moved')); return false }
      if (!shot) { toast.error(t('common:workbench.unavailable')); return false }
      const area = expandedNode ? { minX: 0, minY: 0, maxX: CARD_INK_NORM_SCALE, maxY: CARD_INK_NORM_SCALE } : {
        minX: -pan.x / zoom, minY: -pan.y / zoom, maxX: (rect.width - pan.x) / zoom, maxY: (rect.height - pan.y) / zoom,
      }
      const contextBlock = boardScreenshotContext({ board: surface, nodes, area, expandedId: expandedNode?.id })
      const promptText = `${contextBlock}\n\n${instruction}`
      const res = await submitCanvasPromptToAi({
        text: promptText,
        imageBase64: shot?.data,
        imageMimeType: shot?.mimeType ?? 'image/png',
        imageName: `${surface.id}-page.png`,
        location: { surfaceId: surface.id, title: surface.title, updatedAt: surface.updatedAt },
        sendImmediately,
      })
      if (res.ok) {
        if (sendImmediately) setCanvasPromptPending(true)
        toast.success(sendImmediately ? t('canvas:hud.sent') : t('canvas:hud.staged'))
      } else if (res.error === 'no_workspace') {
        toast.message(t('canvas:board.filledPickProject'))
      } else {
        toast.error(t('canvas:board.sendFailed', { error: res.error || t('canvas:board.unknownError') }))
      }
      return res.ok || res.error === 'no_workspace'
    },
    [captureOrigin, expandedNode, hasReview, nodes, pan, surface, t, zoom],
  )

  const handleSendLassoRegionToAi = useCallback(
    async (instruction: string, sendImmediately: boolean) => {
      if (!lassoSelectionBounds) return
      const current = captureOrigin()
      let review: ReviewLocation | undefined
      let objectIdentity: string | undefined
      let verifyFrame: (() => Promise<boolean>) | undefined
      if (hasReview) {
        const ref = expandedNode?.review
        const el = expandedBodyRef.current?.querySelector<HTMLElement>('[data-review-status="ready"]')
        if (!el || !ref) return toast.message(t('canvas:review.explicit'))
        const { readReview } = await import('../review/review-session')
        const { reviewSelection, reviewPose: frame } = el.dataset
        objectIdentity = el.dataset.reviewObject
        verifyFrame = async () => {
          const result = await readReview({ boardId: surface.id, sessionFile: getActiveCanvasSessionFile(),
            workspaceRoot: getActiveCanvasWorkspaceRoot() }, ref.source, 'verify')
          return current() && result.ok && result.revision === ref.revision && el.isConnected &&
            el.dataset.reviewStatus === 'ready' && el.dataset.reviewPose === frame && el.dataset.reviewSelection === reviewSelection
        }
        if (!await verifyFrame()) return toast.message(t('canvas:review.stale'))
        review = { ...ref, object: reviewSelection || undefined, pose: reviewPose.parse(JSON.parse(frame ?? '{}')) }
      }
      const clipRect = worldBoxToViewportRect(lassoSelectionBounds)
      const shot = clipRect ? await captureCanvasRectPng(clipRect, { maxWidth: 1600, format: 'png' }) : null
      if (!current() || !stageRef.current) return toast.message(t('common:workbench.moved'))
      if (!shot) return toast.error(t('common:workbench.unavailable'))
      if (verifyFrame && !await verifyFrame()) return toast.message(t('canvas:review.stale'))
      const contextBlock = review ? [review.view, review.revision.slice(0, 12), objectIdentity].filter(Boolean).join(' · ') : boardScreenshotContext({
        board: surface, nodes, area: lassoSelectionBounds, expandedId: expandedNode?.id,
        selected: selectedIds, strokeCount: selectedStrokeIds.length,
      })
      const promptText = `${contextBlock}\n\n${instruction}`
      const res = await submitCanvasPromptToAi({
        text: promptText,
        imageBase64: shot?.data,
        imageMimeType: shot?.mimeType ?? 'image/png',
        imageName: `${surface.id}-selection.png`,
        location: { surfaceId: surface.id, title: surface.title, updatedAt: surface.updatedAt, region: lassoSelectionBounds, review,
          expandedNodeId: expandedNode?.id, nodeIds: selectedIds, strokeIds: selectedStrokeIds },
        sendImmediately,
      })
      if (res.ok) {
        if (sendImmediately) setCanvasPromptPending(true)
        toast.success(sendImmediately ? t('canvas:hud.sent') : t('canvas:hud.staged'))
        setLassoAskOpen(false)
        setLassoAskDraft('')
      } else if (res.error === 'no_workspace') {
        toast.message(t('canvas:board.filledPickProject2'))
      } else {
        toast.error(t('canvas:board.sendFailed', { error: res.error || t('canvas:board.unknownError') }))
      }
    },
    [captureOrigin, lassoSelectionBounds, selectedIds, selectedStrokeIds, surface, t, expandedNode, hasReview, nodes, worldBoxToViewportRect],
  )

  const handleSendPageFrameToAi = useCallback(
    async (page: CanvasBoardPageFrame) => {
      if (nodes.some(n => n.type === 'review-view')) return toast.message(t('canvas:review.explicit'))
      const pageBounds: InkBBox = {
        minX: page.x,
        minY: page.y,
        maxX: page.x + page.w,
        maxY: page.y + page.h,
      }
      const current = captureOrigin()
      const stage = stageRef.current
      const clipRect = worldBoxToViewportRect(pageBounds, 0)
      if (!stage || !clipRect || clipRect.width < page.w * zoom - 1 || clipRect.height < page.h * zoom - 1) {
        return toast.message(t('canvas:board.partialPage'))
      }
      if (page.linkedState) return toast.message(t('canvas:board.quoteUnavailable'))
      const shot = await captureCanvasRectPng(clipRect, { maxWidth: 1800, format: 'png' })
      if (!current() || !stage.isConnected) return toast.message(t('common:workbench.moved'))
      if (!shot) return toast.error(t('common:workbench.unavailable'))
      const contextBlock = boardScreenshotContext({ board: surface, nodes, area: pageBounds })
      const instruction = t('canvas:board.reviewPrompt', { index: page.index + 1 })
      const res = await submitCanvasPromptToAi({
        text: `${contextBlock}\n\n${instruction}`,
        imageBase64: shot?.data,
        imageMimeType: shot?.mimeType ?? 'image/png',
        imageName: `${surface.id}-page-${page.index + 1}.png`,
        sendImmediately: true,
      })
      if (res.ok) {
        toast.success(t('canvas:board.pageSent'))
      } else if (res.error === 'no_workspace') {
        toast.message(t('canvas:board.filledPickProject2'))
      } else {
        toast.error(t('canvas:board.sendFailed', { error: res.error || t('canvas:board.unknownError') }))
      }
    },
    [captureOrigin, nodes, surface, t, worldBoxToViewportRect, zoom],
  )

  const handleExportPng = useCallback(async () => {
    const el = stageRef.current
    if (!el) return
    const shot = await captureCanvasRectPng(el.getBoundingClientRect(), { maxWidth: 2560, format: 'png' })
    if (!shot) {
      toast.error('导出 PNG 失败')
      return
    }
    const a = document.createElement('a')
    a.href = `data:${shot.mimeType};base64,${shot.data}`
    a.download = `${surface.title || surface.id}.png`
    a.click()
    toast.success(t('canvas:board.exportPngDone'))
  }, [surface.id, surface.title])

  const handleExportSvg = useCallback(() => {
    const svg = buildBoardExportSvg({
      title: surface.title,
      nodes,
      strokes: showAiLayer ? strokes : strokes.filter((s) => s.author !== 'ai'),
      nodeRectFn: nodeRect,
      foregroundColor: resolvedForeground,
      backgroundColor:
        payload.background?.tone === 'blueprint'
          ? '#0f2440'
          : payload.background?.tone === 'slate'
            ? '#181c22'
            : payload.background?.tone === 'paper'
              ? '#faf7f0'
              : themeTokens.bgBase,
    })
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${surface.title || surface.id}.svg`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast.success(t('canvas:board.exportSvgDone'))
  }, [nodes, payload.background?.tone, resolvedForeground, showAiLayer, strokes, surface.id, surface.title, themeTokens.bgBase])

  const handleSaveAsFile = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('canvas.board.pickSave', {
        id: surface.id,
        title: surface.title,
        subtitle: surface.subtitle,
        payload: { ...payload, nodes, edges, strokes },
        workspaceRoot: getActiveCanvasWorkspaceRoot(),
      })
      if (res?.cancelled) return
      if (res?.ok && res.filePath) {
        updateSurface(surface.id, { filePath: String(res.filePath) })
        setSaveState('saved')
        toast.success(t('canvas:board.savedTo', { path: String(res.filePath) }))
      } else {
        toast.error(t('canvas:board.saveFailed', { error: res?.error || t('canvas:board.unknownError') }))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }, [edges, nodes, payload, strokes, surface.id, surface.subtitle, surface.title, updateSurface])

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDragFileOver(false)
    const droppedFiles = Array.from(e.dataTransfer.files ?? [])
    const paths: string[] = []
    for (const f of droppedFiles) {
      try {
        const p = window.piDesktop?.getPathForFile?.(f)
        if (p) paths.push(p)
      } catch {
        /* ignore */
      }
    }
    if (paths.length === 0) {
      const uriList = e.dataTransfer.getData('text/plain')?.trim()
      if (uriList && inferMediaKindFromPath(uriList)) {
        paths.push(uriList.replace(/^["']|["']$/g, ''))
      }
    }
    if (paths.length > 0) {
      void addMediaFilesAt(paths, screenToWorld(e.clientX, e.clientY))
    }
  }

  const ingestClipboardImageBlob = useCallback(
    async (blob: File | Blob, fallbackName?: string) => {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => resolve('')
        reader.readAsDataURL(blob)
      })
      const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '')
      if (!base64) return false
      const ws = getActiveCanvasWorkspaceRoot()
      const sessionFile = surface.sessionFile ?? getActiveCanvasSessionFile()
      const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png'
      const name = fallbackName || ('name' in blob && blob.name ? blob.name : `paste-${Date.now().toString(36)}.png`)
      const [saved, nat] = await Promise.all([
        ipcClient.invoke('canvas.asset.put', {
          dataBase64: base64,
          mime,
          name,
          sessionFile,
          workspaceRoot: ws,
        }),
        probeImageDimensions(dataUrl),
      ])
      if (!saved?.ok || !saved.assetPath) {
        toast.error(t('canvas:board.pasteFailed', { error: String(saved?.error || t('canvas:hud.saveError')) }))
        return false
      }
      insertImageAssetNodeAt(String(saved.assetPath), name, nat)
      return true
    },
    [insertImageAssetNodeAt, surface.sessionFile],
  )

  const processClipboardPaste = useCallback(
    async (clipboardData: DataTransfer | null | undefined, preventDefault: () => void) => {
      // 1. Clipboard image Blob (`Win+Shift+S`, WeChat, browser copy image)
      const items = Array.from(clipboardData?.items ?? [])
      const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'))
      if (imgItem) {
        const blob = imgItem.getAsFile()
        if (blob) {
          preventDefault()
          await ingestClipboardImageBlob(blob)
          return true
        }
      }

      // 2. Clipboard files (e.g. Windows Explorer Ctrl+C on image/media files)
      const files = Array.from(clipboardData?.files ?? [])
      if (files.length > 0) {
        const filePaths: string[] = []
        const inlineImageBlobs: File[] = []
        for (const f of files) {
          let diskPath = ''
          try {
            diskPath = window.piDesktop?.getPathForFile?.(f) || ''
          } catch {
            /* ignore */
          }
          if (diskPath) {
            filePaths.push(diskPath)
          } else if (f.type.startsWith('image/')) {
            inlineImageBlobs.push(f)
          }
        }
        if (filePaths.length > 0 || inlineImageBlobs.length > 0) {
          preventDefault()
          if (filePaths.length > 0) await addMediaFilesAt(filePaths)
          for (const b of inlineImageBlobs) await ingestClipboardImageBlob(b, b.name)
          return true
        }
      }

      // 3. Plain-text local file paths
      const text = clipboardData?.getData('text/plain')?.trim() ?? ''
      if (text) {
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^["']|["']$/g, ''))
          .filter((l) => Boolean(inferMediaKindFromPath(l)))
        if (lines.length > 0) {
          preventDefault()
          await addMediaFilesAt(lines)
          return true
        }
        // Regular non-path text: do NOT hijack clipboard if text exists and no image item
        return false
      }

      // 4. Native Electron clipboard bitmap fallback (Snipaste / QQ / CF_DIB bitmaps where Chromium items is empty)
      try {
        const nativeImg = await ipcClient.invoke('canvas.clipboard.readImage', {})
        if (nativeImg?.ok && nativeImg.dataBase64) {
          preventDefault()
          const ws = getActiveCanvasWorkspaceRoot()
          const sessionFile = surface.sessionFile ?? getActiveCanvasSessionFile()
          const name = `paste-${Date.now().toString(36)}.png`
          const saved = await ipcClient.invoke('canvas.asset.put', {
            dataBase64: String(nativeImg.dataBase64),
            mime: String(nativeImg.mime || 'image/png'),
            name,
            sessionFile,
            workspaceRoot: ws,
          })
          if (saved?.ok && saved.assetPath) {
            const nat =
              typeof nativeImg.width === 'number' && typeof nativeImg.height === 'number'
                ? { w: nativeImg.width, h: nativeImg.height }
                : null
            insertImageAssetNodeAt(String(saved.assetPath), name, nat)
            return true
          }
        }
      } catch {
        /* ignore non-electron test env */
      }
      return false
    },
    [addMediaFilesAt, ingestClipboardImageBlob, insertImageAssetNodeAt, surface.sessionFile],
  )

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    const tag = target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return
    void processClipboardPaste(e.clipboardData, () => e.preventDefault())
  }

  // Stage-aware window `paste` fallback so `Ctrl+V` works right after drawing/panning even if stage div lost focus!
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onWindowPaste = (e: ClipboardEvent) => {
      const stage = stageRef.current
      if (!stage) return
      // Skip if stage is hidden/unmounted or already handled by the stage's React `onPaste`
      const rect = stage.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const target = e.target as HTMLElement | null
      if (target && stage.contains(target)) return
      const active = (document.activeElement as HTMLElement | null) ?? target
      const tag = active?.tagName
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        active?.isContentEditable ||
        active?.closest('[contenteditable="true"], .xterm, [data-composer-input="true"]')
      ) {
        return
      }
      // Only intercept at window level when clipboard actually carries an image or file (never steal plain text!)
      const items = Array.from(e.clipboardData?.items ?? [])
      const hasClipboardImageOrFile =
        items.some((it) => it.kind === 'file' && it.type.startsWith('image/')) ||
        (e.clipboardData?.files?.length ?? 0) > 0
      const hasText = Boolean(e.clipboardData?.getData('text/plain')?.trim())
      if (!hasClipboardImageOrFile && hasText) return
      void processClipboardPaste(e.clipboardData, () => e.preventDefault())
    }
    window.addEventListener('paste', onWindowPaste)
    return () => window.removeEventListener('paste', onWindowPaste)
  }, [processClipboardPaste])

  const beginViewportPan = (e: ReactPointerEvent<HTMLDivElement>, clearSelection: boolean) => {
    userAdjustedViewportRef.current = true
    if (clearSelection) {
      setSelectedIds([])
      setSelectedStrokeIds([])
      setLassoSelectionBounds(null)
      setSelectedEdgeId(null)
    }
    const basePan = commitLivePan() ?? pan
    panOriginRef.current = { clientX: e.clientX, clientY: e.clientY, panX: basePan.x, panY: basePan.y }
    setPanning(true)
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const scheduleLaserFadeTick = useCallback(() => {
    if (laserRafRef.current !== null || typeof window === 'undefined') return
    const tick = () => {
      laserRafRef.current = null
      renderWetStroke(activeInkRef.current?.stroke ?? null)
      if (fadingLasersRef.current.length > 0) {
        laserRafRef.current = window.requestAnimationFrame(tick)
      }
    }
    laserRafRef.current = window.requestAnimationFrame(tick)
  }, [renderWetStroke])

  useEffect(() => {
    return () => {
      if (laserRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(laserRafRef.current)
      }
    }
  }, [])

  const beginInkStroke = (e: ReactPointerEvent<HTMLDivElement>, tool: BoardToolId) => {
    userAdjustedViewportRef.current = true
    const world = screenToWorld(e.clientX, e.clientY)
    const p = e.pressure > 0 ? round3(e.pressure) : 0.5
    const tx = typeof e.tiltX === 'number' ? Math.round(e.tiltX) : 0
    const ty = typeof e.tiltY === 'number' ? Math.round(e.tiltY) : 0
    const firstPt: CanvasInkPoint = tx || ty ? [world.x, world.y, p, tx, ty] : [world.x, world.y, p]
    const isLaser = tool === 'laser'
    const isHl = tool === 'highlighter'
    const isShape = tool === 'line' || tool === 'arrow' || tool === 'rect' || tool === 'ellipse'
    const wireTool: CanvasInkStroke['tool'] = isLaser ? 'pen' : (tool as CanvasInkStroke['tool'])
    const wireBrush: CanvasInkBrush | undefined = isLaser
      ? 'laser'
      : tool === 'pen'
        ? inkBrush
        : isShape && shapeDashed
          ? 'dashed'
          : undefined
    const baseSize = isLaser ? 4.2 : isHl ? highlighterSize : inkSize
    const hostRect = expandedNode ? (expandedBodyRef.current ?? stageRef.current)?.getBoundingClientRect() : null
    const coordScale =
      expandedNode && hostRect && hostRect.width > 0
        ? CARD_INK_NORM_SCALE / hostRect.width
        : 1
    const startTimeMs = e.nativeEvent.timeStamp || performance.now()
    // World coordinates are in CSS pixels (1 CSS px == 1 dp), so `dpPerWorldUnit = zoom` (NOT `zoom / dpr`!).
    const speedScale = expandedNode ? 1 / Math.max(0.2, coordScale) : zoom
    const straightHl = isHl && highlighterStraight
    const useRaw = rawInputMode && !isLaser && !isShape && !straightHl
    const isMouseLike = !e.pointerType || e.pointerType === 'mouse'
    const lazyFilter =
      !useRaw && (tool === 'pen' || (isHl && !straightHl)) && !isLaser
        ? LazyStringFilter.forLevel(stabilizeLevel, speedScale, isMouseLike)
        : null
    lazyFilter?.start(world.x, world.y)
    const stabilizer =
      !useRaw && (tool === 'pen' || (isHl && !straightHl)) && !isLaser
        ? OneEuroStabilizer.forLevel(stabilizeLevel, speedScale)
        : null
    stabilizer?.start(world.x, world.y, 0)
    const predictor = new KalmanPointerPredictor()
    predictor.reset(world.x, world.y, 0)

    const stroke: CanvasInkStroke = {
      id: `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      tool: wireTool,
      ...(wireBrush ? { brush: wireBrush } : {}),
      color: isLaser ? '#e11d48' : isHl ? highlighterColor : inkColor,
      size: round1(baseSize * coordScale),
      opacity: isHl ? (isDarkSurface ? 0.42 : 0.34) : 1,
      author: 'user',
      layer: 'ink',
      hasRealPressure: e.pointerType === 'pen' && p !== 0.5,
      ...(straightHl ? { straight: true } : {}),
      ...(useRaw ? { rawInput: true } : {}),
      points: straightHl ? [firstPt, firstPt] : [firstPt],
      createdAt: Date.now(),
    }
    activeInkRef.current = {
      pointerId: e.pointerId,
      pointerType: e.pointerType || 'mouse',
      stroke,
      rawPoints: [firstPt],
      predictedTail: undefined,
      startTimeMs,
      lazyFilter,
      stabilizer,
      predictor,
      rawMode: useRaw,
      isLaser,
      straightHighlighter: straightHl,
    }
    if (e.pointerType === 'touch') {
      arbiterRef.current.markTouchStrokeStarted()
    }
    stageRef.current?.setPointerCapture?.(e.pointerId)
    renderWetStroke(stroke)
  }

  const effectiveEraserRadiusWorld = useCallback(() => {
    // Whole-stroke eraser (`stroke`) uses a razor-sharp fixed pointer swipe radius (4px screen) — NO big brush circle!
    const pxRadius = (activeEraserRef.current?.mode ?? eraserMode) === 'stroke' ? 4 : eraserSize
    if (expandedNode) {
      const hostRect = (expandedBodyRef.current ?? stageRef.current)?.getBoundingClientRect()
      const scale = hostRect && hostRect.width > 0 ? CARD_INK_NORM_SCALE / hostRect.width : 1
      return pxRadius * scale
    }
    return pxRadius / zoom
  }, [eraserMode, eraserSize, expandedNode, zoom])

  const beginEraserStroke = (e: ReactPointerEvent<HTMLDivElement>) => {
    const world = screenToWorld(e.clientX, e.clientY)
    const draft = new EraserDraft(strokes)
    activeEraserRef.current = { pointerId: e.pointerId, points: [world], draft, mode: eraserMode }
    if (draft.erase([world], effectiveEraserRadiusWorld(), eraserMode, allowEraseAi)) renderDryInkCanvas(draft.strokes)
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  // Capture-phase unified pointer arbiter:
  // 1) Palm rejection + multi-touch pinch-zoom + 2nd-finger stray stroke rollback
  // 2) Middle-click / Ctrl+Left / Space+Left / Hand tool pan directly over any card/media
  // 3) Stylus tail eraser (`buttons === 32`) auto-switches to eraser regardless of active tool
  // 4) Ink / Eraser / Lasso tools intercept directly over cards so students can write on top of exam cards!
  const handleStagePointerDownCapture = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (
      target?.closest('[data-canvas-hud="true"]') ||
      target?.closest('[data-canvas-status-overlay="true"]') ||
      target?.closest('[data-lasso-toolbar="true"]') ||
      target?.closest('[data-review-tools]') ||
      target?.closest('[data-expanded-card-header="true"]')
    ) {
      return
    }

    const forcePan = isForcePanPointerEvent(e, spacePressed)
    const handToolPan = toolMode === 'pan' && e.button === 0
    const insideReview = reviewInputRegion(target) === 'viewport' && !isInkInteractiveTool(toolMode) &&
      !StylusTouchArbiter.isPenEraserEvent(e) && (!!expandedNode || (!forcePan && !handToolPan))
    if (!acceptTouch(e, insideReview, arbiterRef.current.isPalmTouch(e))) return
    if (insideReview) {
      if (e.button === 0 && e.isPrimary) {
        if (selectedIds.length) setSelectedIds([])
        if (selectedPageIds.length) setSelectedPageIds([])
        if (selectedStrokeIds.length) setSelectedStrokeIds([])
        setSelectedEdgeId(null)
        setLassoSelectionBounds(null)
        setInteractiveUnlockedNodeId(null)
      }
      return
    }

    // Keep stage focused so Ctrl+V paste and tool shortcuts always route to the active board
    if (
      target?.tagName !== 'INPUT' &&
      target?.tagName !== 'TEXTAREA' &&
      !target?.isContentEditable
    ) {
      stageRef.current?.focus({ preventScroll: true })
    }

    // Re-lock interactive iframe/ADB shield when clicking outside the unlocked card
    if (interactiveUnlockedNodeId && !target?.closest(`[data-board-node-id="${interactiveUnlockedNodeId}"]`)) {
      setInteractiveUnlockedNodeId(null)
    }

    // Track stylus priority & palm rejection
    if (e.pointerType === 'pen') {
      arbiterRef.current.onPenDown(e.pointerId)
      if (!penDetected) setPenDetected(true)
    } else if (e.pointerType === 'touch') {
      const t = arbiterRef.current.onTouchDown({
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        width: e.width,
        height: e.height,
      })
      if (t.ignoredAsPalm) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (t.shouldRollbackRecentTouchStroke && activeInkRef.current) {
        activeInkRef.current = null
        renderWetStroke(null)
      }
      if (t.shouldStartPinch) {
        const metrics = arbiterRef.current.getActivePinchMetrics()
        if (metrics) {
          userAdjustedViewportRef.current = true
          panOriginRef.current = null
          const basePan = commitLivePan() ?? pan
          setPanning(false)
          pinchOriginRef.current = {
            centroidX: metrics.centroid.x,
            centroidY: metrics.centroid.y,
            distance: metrics.distance,
            panX: basePan.x,
            panY: basePan.y,
            zoom,
          }
        }
        e.preventDefault()
        e.stopPropagation()
        return
      }
    }

    // Force pan (middle-click / Ctrl+Left / Space+Left) or Hand tool (only in free-board view)
    if (!expandedNode && (forcePan || handToolPan)) {
      e.preventDefault()
      e.stopPropagation()
      beginViewportPan(e, false)
      return
    }

    // Pen-only draw mode: single finger touch pans the board smoothly while pen draws
    if (!expandedNode && penOnlyDraw && e.pointerType === 'touch' && isInkInteractiveTool(toolMode)) {
      e.preventDefault()
      e.stopPropagation()
      beginViewportPan(e, false)
      return
    }

    // Stylus inverted tail/barrel eraser auto-erases without manually switching tool
    if (StylusTouchArbiter.isPenEraserEvent(e)) {
      e.preventDefault()
      e.stopPropagation()
      beginEraserStroke(e)
      return
    }

    // When a drawing/eraser/lasso tool is active, intercept primary pointer over cards & media
    if (e.button === 0 && isInkInteractiveTool(toolMode)) {
      // Allow clicking/dragging inside existing lasso selection box to move it
      if (toolMode === 'lasso' && target?.closest('[data-lasso-box="true"]')) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      if (toolMode === 'eraser') {
        beginEraserStroke(e)
      } else if (toolMode === 'lasso') {
        const world = screenToWorld(e.clientX, e.clientY)
        setSelectedIds([])
        setSelectedStrokeIds([])
        setLassoSelectionBounds(null)
        setLassoAskOpen(false)
        if (e.shiftKey) {
          lassoRef.current = { points: [], rectStart: world }
          setMarqueeRect({ minX: world.x, minY: world.y, maxX: world.x, maxY: world.y })
        } else {
          lassoRef.current = { points: [world] }
          setLassoPoints([world])
        }
        stageRef.current?.setPointerCapture?.(e.pointerId)
      } else if (isInkDrawingTool(toolMode)) {
        if (hasReview && !expandedNode) {
          toast.message(t('canvas:review.expandInk'))
          return
        }
        if (expandedNode?.type === 'review-view' && !target?.closest('[data-review-status="ready"]')) return
        beginInkStroke(e, toolMode)
      }
    }
  }

  const startNodeMove = (node: CanvasBoardNode, e: ReactPointerEvent) => {
    if (node.locked || e.button !== 0 || e.ctrlKey || spacePressed || toolMode !== 'select') return
    e.stopPropagation()
    const multiSelect = e.shiftKey
    const nextSel = multiSelect
      ? selectedIds.includes(node.id)
        ? selectedIds.filter((id) => id !== node.id)
        : [...selectedIds, node.id]
      : selectedIds.includes(node.id)
        ? selectedIds
        : [node.id]
    setSelectedIds(nextSel)
    setSelectedStrokeIds([])
    setLassoSelectionBounds(null)
    setSelectedEdgeId(null)

    const dragIds = new Set<string>(nextSel)
    for (const id of [...dragIds]) {
      const candidate = nodes.find((n) => n.id === id)
      if (candidate?.type === 'group') {
        const gr = nodeRect(candidate)
        for (const other of nodes) {
          if (other.type === 'group' || other.id === candidate.id) continue
          const or = nodeRect(other)
          const cx = or.x + or.w / 2
          const cy = or.y + or.h / 2
          if (other.groupId === candidate.id || (cx >= gr.x && cx <= gr.x + gr.w && cy >= gr.y && cy <= gr.y + gr.h)) {
            dragIds.add(other.id)
          }
        }
      }
    }
    const ids = [...dragIds]
    moveRef.current = { nodeIds: ids, strokeIds: [], startX: e.clientX, startY: e.clientY, activated: false }
    setMovingIds(ids)
    setMovingStrokeIds([])
    setMoveDelta({ dx: 0, dy: 0 })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const startLassoSelectionMove = (e: ReactPointerEvent) => {
    if (e.button !== 0 || !lassoSelectionBounds) return
    e.preventDefault()
    e.stopPropagation()
    moveRef.current = {
      nodeIds: [...selectedIds],
      strokeIds: [...selectedStrokeIds],
      startX: e.clientX,
      startY: e.clientY,
      activated: false,
      baseBounds: { ...lassoSelectionBounds },
    }
    setMovingIds([...selectedIds])
    setMovingStrokeIds([...selectedStrokeIds])
    setMoveDelta({ dx: 0, dy: 0 })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const startLassoSelectionScale = (e: ReactPointerEvent) => {
    if (e.button !== 0 || !lassoSelectionBounds) return
    e.preventDefault()
    e.stopPropagation()
    lassoScaleRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      bounds: { ...lassoSelectionBounds },
      nodeIds: [...selectedIds],
      strokeIds: [...selectedStrokeIds],
    }
    setLassoScalePreview({ sx: 1, sy: 1, ox: lassoSelectionBounds.minX, oy: lassoSelectionBounds.minY })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const startNodeResize = (node: CanvasBoardNode, e: ReactPointerEvent) => {
    if (node.locked || e.button !== 0 || e.ctrlKey || spacePressed || toolMode !== 'select') return
    e.stopPropagation()
    const r = nodeRect(node)
    resizeRef.current = { id: node.id, startX: e.clientX, startY: e.clientY, baseW: r.w, baseH: r.h }
    setResizingId(node.id)
    setResizeDelta({ dw: 0, dh: 0 })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const startEdgeConnect = (
    node: CanvasBoardNode,
    side: Exclude<CanvasBoardEdgeSide, 'auto'>,
    e: ReactPointerEvent,
  ) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const anchor = getAnchorPoint(nodeRect(node), side)
    setConnectingEdge({
      fromId: node.id,
      fromSide: side,
      startX: anchor.x,
      startY: anchor.y,
      curX: anchor.x,
      curY: anchor.y,
    })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  // Empty stage pointer down (Select tool -> marquee multi-select on mouse, pan on touch)
  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (
      expandedNode ||
      target?.closest('[data-canvas-hud="true"]') ||
      target?.closest('[data-canvas-status-overlay="true"]') ||
      target?.closest('[data-lasso-toolbar="true"]')
    ) {
      return
    }
    if (e.button !== 0 && e.button !== 1) return

    if (e.button === 0 && toolMode === 'select' && e.pointerType !== 'touch') {
      if (!e.shiftKey) {
        setSelectedIds([])
        setSelectedStrokeIds([])
        setLassoSelectionBounds(null)
        setSelectedEdgeId(null)
      }
      const world = screenToWorld(e.clientX, e.clientY)
      marqueeRef.current = { startX: world.x, startY: world.y }
      setMarqueeRect({ minX: world.x, minY: world.y, maxX: world.x, maxY: world.y })
      stageRef.current?.setPointerCapture?.(e.pointerId)
      return
    }

    beginViewportPan(e, e.button === 0 && !e.shiftKey)
  }

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Track stylus hover to activate palm guard even slightly before pen touches glass
    if (e.pointerType === 'pen' && e.buttons === 0) {
      arbiterRef.current.notePenHover()
      if (!penDetected) setPenDetected(true)
    }

    // Update floating eraser size ring cursor ONLY in partial-brush mode (stroke mode uses clean crosshair + swipe trail)
    if (toolMode === 'eraser' && eraserMode === 'brush' && stageRef.current) {
      const r = stageRef.current.getBoundingClientRect()
      const pos = { x: e.clientX - r.left, y: e.clientY - r.top }
      eraserCursorPosRef.current = pos
      const ring = eraserCursorRef.current
      if (ring) {
        ring.style.left = `${pos.x}px`
        ring.style.top = `${pos.y}px`
      }
      if (!eraserCursorShown) setEraserCursorShown(true)
    } else if (eraserCursorShown) {
      setEraserCursorShown(false)
    }

    // Active two-finger pinch zoom & pan
    if (e.pointerType === 'touch') {
      const m = arbiterRef.current.onTouchMove({
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
      })
      if (pinchOriginRef.current && m.touchCount >= 2 && m.centroid && m.distance && stageRef.current) {
        const orig = pinchOriginRef.current
        const rect = stageRef.current.getBoundingClientRect()
        const ratio = m.distance / Math.max(10, orig.distance)
        const nextZoom = clampZoom(orig.zoom * ratio)
        // Keep the world point under the initial midpoint pinned to the current midpoint (zero drift)
        const worldMidX = (orig.centroidX - rect.left - orig.panX) / orig.zoom
        const worldMidY = (orig.centroidY - rect.top - orig.panY) / orig.zoom
        const nextPanX = Math.round(m.centroid.x - rect.left - worldMidX * nextZoom)
        const nextPanY = Math.round(m.centroid.y - rect.top - worldMidY * nextZoom)
        setZoom(nextZoom)
        setPan({ x: nextPanX, y: nextPanY })
        return
      }
    }

    // Live high-frequency wet ink stroke capture (coalesced 240Hz events + OS delegated ink)
    if (activeInkRef.current && e.pointerId === activeInkRef.current.pointerId) {
      const state = activeInkRef.current
      const native = e.nativeEvent as PointerEvent & {
        getCoalescedEvents?: () => PointerEvent[]
        getPredictedEvents?: () => PointerEvent[]
      }
      const samples =
        typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [native]
      const list = samples.length > 0 ? samples : [native]

      if (state.straightHighlighter) {
        const start = state.rawPoints[0]
        const w = screenToWorld(e.clientX, e.clientY)
        const snapped = e.shiftKey
          ? (() => {
              const dx = w.x - start[0]
              const dy = w.y - start[1]
              return Math.abs(dx) >= Math.abs(dy) ? { x: w.x, y: start[1] } : { x: start[0], y: w.y }
            })()
          : w
        state.stroke.points = [start, [round1(snapped.x), round1(snapped.y), 0.7]]
        state.predictedTail = undefined
      } else if (!state.snappedToShape && (state.stroke.tool === 'pen' || state.stroke.tool === 'highlighter')) {
        let lastNibX = 0
        let lastNibY = 0
        let lastP = 0.5
        let lastTipTime = 0
        const minGateWorld = state.rawMode ? 0.05 : Math.min(0.55, 0.55 / Math.max(0.25, zoom))

        for (const ev of list) {
          const w = screenToWorld(ev.clientX, ev.clientY)
          const p = ev.pressure > 0 ? round3(ev.pressure) : 0.5
          const tx = typeof ev.tiltX === 'number' ? Math.round(ev.tiltX) : 0
          const ty = typeof ev.tiltY === 'number' ? Math.round(ev.tiltY) : 0
          const elapsedMs = Math.max(0, (ev.timeStamp || performance.now()) - state.startTimeMs)
          lastNibX = w.x
          lastNibY = w.y
          lastP = p

          if (state.rawMode) {
            const prev = state.rawPoints[state.rawPoints.length - 1]
            if (!prev || Math.abs(w.x - prev[0]) + Math.abs(w.y - prev[1]) >= minGateWorld) {
              state.rawPoints.push(tx || ty ? [w.x, w.y, p, tx, ty] : [w.x, w.y, p])
            }
            continue
          }

          state.predictor.record(w.x, w.y, elapsedMs)
          let fx = w.x
          let fy = w.y
          if (state.lazyFilter) {
            const pulled = state.lazyFilter.step(fx, fy)
            fx = pulled.x
            fy = pulled.y
          }
          let sx = fx
          let sy = fy
          if (state.stabilizer) {
            const st = state.stabilizer.step(fx, fy, elapsedMs)
            sx = round1(st.x)
            sy = round1(st.y)
            lastTipTime = st.tipTimeMs
          } else {
            sx = round1(fx)
            sy = round1(fy)
            lastTipTime = elapsedMs
          }

          const prev = state.rawPoints[state.rawPoints.length - 1]
          if (!prev || Math.abs(sx - prev[0]) + Math.abs(sy - prev[1]) >= minGateWorld) {
            state.rawPoints.push(tx || ty ? [sx, sy, p, tx, ty] : [sx, sy, p])
          }
        }
        // Keep laser trail crisp & bounded (sliding 48-point comet tail while moving)
        if (state.isLaser && state.rawPoints.length > 48) {
          state.rawPoints.splice(0, state.rawPoints.length - 48)
        }
        state.stroke.points = state.rawPoints
        if (!state.realPressureLocked) {
          state.stroke.hasRealPressure = detectRealPressure(state.rawPoints, state.pointerType)
          state.realPressureLocked = state.stroke.hasRealPressure
        }

        if (state.rawMode) {
          state.predictedTail = undefined
        } else {
          // Build provisional zero-lag predicted tip: Chromium 3-state KalmanPredictor + OS `getPredictedEvents()`
          const steadyLast = state.rawPoints[state.rawPoints.length - 1]
          const osPredicted =
            typeof native.getPredictedEvents === 'function' ? native.getPredictedEvents() : []
          const tail: CanvasInkPoint[] = []
          const bridge = state.predictor.predictBridge({
            steadyX: steadyLast[0],
            steadyY: steadyLast[1],
            nibX: lastNibX,
            nibY: lastNibY,
            pressure: lastP,
            tipTimeMs: lastTipTime,
            horizonMs: osPredicted.length > 0 ? 4 : 14,
            maxLookaheadWorld: 20 / Math.max(0.35, zoom),
          })
          for (const bp of bridge) {
            tail.push([round1(bp.x), round1(bp.y), round3(bp.pressure)])
          }
          if (osPredicted.length > 0) {
            for (const pev of osPredicted.slice(0, 2)) {
              const pw = screenToWorld(pev.clientX, pev.clientY)
              if (Math.hypot(pw.x - lastNibX, pw.y - lastNibY) <= 22 / Math.max(0.35, zoom)) {
                tail.push([round1(pw.x), round1(pw.y), round3(Math.max(0.12, lastP * 0.85))])
              }
            }
          }
          state.predictedTail = tail.length > 0 ? tail : undefined

          // 280ms Hold-to-Snap geometric & cubic curve recognizer (disabled when rawInputMode is ON)
          if (!state.isLaser && state.rawPoints.length >= 8) {
            const holdToleranceWorld = 5 / Math.max(0.25, zoom)
            if (
              !state.holdAnchor ||
              Math.hypot(lastNibX - state.holdAnchor.x, lastNibY - state.holdAnchor.y) > holdToleranceWorld
            ) {
              state.holdAnchor = { x: lastNibX, y: lastNibY }
              if (holdSnapTimerRef.current !== null) window.clearTimeout(holdSnapTimerRef.current)
              holdSnapTimerRef.current = window.setTimeout(() => {
                holdSnapTimerRef.current = null
                const cur = activeInkRef.current
                if (!cur || cur !== state || cur.snappedToShape || cur.isLaser || cur.rawMode) return
                const recognized = recognizeFreehandShape(cur.rawPoints)
                if (!recognized) return
                const snapped = shapeToInkStroke(cur.stroke, recognized)
                cur.stroke = snapped
                cur.snappedToShape = true
                cur.predictedTail = undefined
                cur.rawPoints = snapped.points.slice()
                renderWetStroke(cur.stroke)
              }, 280)
            }
          }
        }

        if (inkPresenterRef.current && state.stroke.tool === 'pen') {
          try {
            inkPresenterRef.current.updateInkTrailStartPoint(native, {
              color: state.stroke.color === 'ink' ? resolvedForeground : state.stroke.color,
              diameter: Math.max(1.5, state.stroke.size * zoom),
            })
          } catch {
            /* ignore unsupported delegated ink call */
          }
        }
      } else if (state.snappedToShape && state.stroke.tool === 'pen') {
        // Snapped multi-vertex polyline stays crisp as held
      } else {
        // Shape preview (line / arrow / rect / ellipse) with Shift constraint
        const start = state.rawPoints[0]
        const w = screenToWorld(e.clientX, e.clientY)
        let ex = w.x
        let ey = w.y
        if (e.shiftKey) {
          const dx = ex - start[0]
          const dy = ey - start[1]
          if (state.stroke.tool === 'line' || state.stroke.tool === 'arrow') {
            const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
            const len = Math.hypot(dx, dy)
            ex = round1(start[0] + Math.cos(angle) * len)
            ey = round1(start[1] + Math.sin(angle) * len)
          } else {
            const side = Math.max(Math.abs(dx), Math.abs(dy))
            ex = round1(start[0] + Math.sign(dx || 1) * side)
            ey = round1(start[1] + Math.sign(dy || 1) * side)
          }
        }
        state.stroke.points = [start, [ex, ey, 0.5]]
      }
      renderWetStroke(state.stroke)
      if (
        !expandedNode &&
        activePeerCount >= 2 &&
        typeof window !== 'undefined' &&
        window.piDesktop &&
        Date.now() - lastEphemeralSentAtRef.current >= 33
      ) {
        lastEphemeralSentAtRef.current = Date.now()
        void ipcClient
          .invoke('canvas.hub.ephemeral', {
            boardId: surface.id,
            actorId: isCanvasPopoutWindowMode() ? 'popout' : 'desktop',
            strokeId: state.stroke.id,
            tool: state.stroke.tool,
            ...(state.stroke.brush ? { brush: state.stroke.brush } : {}),
            color: state.stroke.color,
            size: state.stroke.size,
            opacity: state.stroke.opacity,
            author: state.stroke.author,
            layer: state.stroke.layer,
            ...(state.stroke.straight ? { straight: true } : {}),
            points:
              state.stroke.tool === 'pen' || state.stroke.tool === 'highlighter'
                ? compactInkPoints(state.stroke.points).slice(-256)
                : state.stroke.points,
            at: lastEphemeralSentAtRef.current,
          })
          .catch(() => {})
      }
      return
    }

    // Active eraser sweep (consumes 240Hz coalesced stylus/mouse events so fast swipes never skip strokes)
    if (activeEraserRef.current && e.pointerId === activeEraserRef.current.pointerId) {
      const native = e.nativeEvent
      const list =
        typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [native]
      const samples = list.length > 0 ? list : [native]
      const startIdx = Math.max(0, activeEraserRef.current.points.length - 1)
      for (const ev of samples) {
        activeEraserRef.current.points.push(screenToWorld(ev.clientX, ev.clientY))
      }
      const recent = activeEraserRef.current.points.slice(startIdx)
      if (activeEraserRef.current.points.length > 64) {
        activeEraserRef.current.points.splice(0, activeEraserRef.current.points.length - 64)
      }
      const { draft, mode } = activeEraserRef.current
      if (draft.erase(recent, effectiveEraserRadiusWorld(), mode, allowEraseAi)) renderDryInkCanvas(draft.strokes)
      if (mode === 'stroke') {
        paintWetStroke(null)
      }
      return
    }

    // Active lasso drag
    if (lassoRef.current) {
      const world = screenToWorld(e.clientX, e.clientY)
      if (lassoRef.current.rectStart) {
        const s = lassoRef.current.rectStart
        setMarqueeRect({
          minX: Math.min(s.x, world.x),
          minY: Math.min(s.y, world.y),
          maxX: Math.max(s.x, world.x),
          maxY: Math.max(s.y, world.y),
        })
      } else {
        const pts = lassoRef.current.points
        const last = pts[pts.length - 1]
        if (!last || Math.hypot(world.x - last.x, world.y - last.y) >= 4) {
          pts.push(world)
          setLassoPoints([...pts])
        }
      }
      return
    }

    // Active empty-space marquee box (Select mode)
    if (marqueeRef.current) {
      const world = screenToWorld(e.clientX, e.clientY)
      const s = marqueeRef.current
      setMarqueeRect({
        minX: Math.min(s.startX, world.x),
        minY: Math.min(s.startY, world.y),
        maxX: Math.max(s.startX, world.x),
        maxY: Math.max(s.startY, world.y),
      })
      return
    }

    // Active manual edge connection preview
    if (connectingEdge) {
      const world = screenToWorld(e.clientX, e.clientY)
      setConnectingEdge((prev) => (prev ? { ...prev, curX: world.x, curY: world.y } : null))
      return
    }

    // Active lasso selection scaling
    if (lassoScaleRef.current) {
      const { startX, startY, bounds } = lassoScaleRef.current
      const baseW = Math.max(24, bounds.maxX - bounds.minX)
      const baseH = Math.max(24, bounds.maxY - bounds.minY)
      const dw = (e.clientX - startX) / zoom
      const dh = (e.clientY - startY) / zoom
      const rawSx = Math.max(0.25, Math.min(4, (baseW + dw) / baseW))
      const rawSy = Math.max(0.25, Math.min(4, (baseH + dh) / baseH))
      const uniform = e.shiftKey ? Math.max(rawSx, rawSy) : null
      setLassoScalePreview({
        sx: round3(uniform ?? rawSx),
        sy: round3(uniform ?? rawSy),
        ox: bounds.minX,
        oy: bounds.minY,
      })
      return
    }

    // Moving cards + optionally lasso-selected strokes with 6px alignment snap guides
    if (moveRef.current) {
      const rawDx = e.clientX - moveRef.current.startX
      const rawDy = e.clientY - moveRef.current.startY
      if (!moveRef.current.activated) {
        if (Math.hypot(rawDx, rawDy) < NODE_DRAG_DEADZONE_PX) return
        userAdjustedViewportRef.current = true
        moveRef.current.activated = true
      }
      let dx = Math.round(rawDx / zoom)
      let dy = Math.round(rawDy / zoom)

      if (!e.altKey && moveRef.current.nodeIds.length > 0 && moveRef.current.strokeIds.length === 0) {
        const primary = nodes.find((n) => n.id === moveRef.current!.nodeIds[0])
        if (primary) {
          const pr = nodeRect(primary)
          const others = nodes
            .filter((n) => n.type !== 'group' && !moveRef.current!.nodeIds.includes(n.id))
            .map((n) => nodeRect(n))
          const snap = computeAlignmentSnap({ x: pr.x + dx, y: pr.y + dy, w: pr.w, h: pr.h }, others, 6)
          dx += Math.round(snap.dx)
          dy += Math.round(snap.dy)
          setSnapGuides(snap.guides)
        }
      } else if (snapGuides.length > 0) {
        setSnapGuides([])
      }
      setMoveDelta({ dx, dy })
      return
    }

    if (resizeRef.current) {
      setResizeDelta({
        dw: Math.round((e.clientX - resizeRef.current.startX) / zoom),
        dh: Math.round((e.clientY - resizeRef.current.startY) / zoom),
      })
      return
    }

    if (panOriginRef.current) {
      scheduleLivePan({
        x: Math.round(panOriginRef.current.panX + (e.clientX - panOriginRef.current.clientX)),
        y: Math.round(panOriginRef.current.panY + (e.clientY - panOriginRef.current.clientY)),
      })
    }
  }

  const handleStagePointerUp = (e: Pick<PointerEvent, 'pointerType' | 'pointerId' | 'clientX' | 'clientY' | 'pressure' | 'type'>) => {
    if (e.pointerType === 'pen') arbiterRef.current.onPenUp(e.pointerId)
    const up = e.pointerType === 'touch' ? arbiterRef.current.onTouchUp(e.pointerId) : null
    if (up && up.touchCount < 2) pinchOriginRef.current = null

    // A rejected palm can still send pointerup/pointercancel to the captured stage.
    const owner = activeInkRef.current ?? activeEraserRef.current
    if (owner && e.pointerId !== owner.pointerId) return
    if (e.type === 'pointerup' && up?.tapGesture === 'two-finger-undo') return handleUndo()
    if (e.type === 'pointerup' && up?.tapGesture === 'three-finger-redo') return handleRedo()

    // Commit wet ink stroke
    if (activeInkRef.current) {
      if (holdSnapTimerRef.current !== null) {
        window.clearTimeout(holdSnapTimerRef.current)
        holdSnapTimerRef.current = null
      }
      const state = activeInkRef.current
      activeInkRef.current = null
      state.predictedTail = undefined

      // Land final physical nib coordinate cleanly if stabilizer/string filter was trailing slightly
      if (e.type === 'pointerup' && !state.rawMode && !state.snappedToShape && !state.straightHighlighter && (state.stabilizer?.moved || state.lazyFilter)) {
        const endW = screenToWorld(e.clientX, e.clientY)
        const endP = e.pressure > 0 ? round3(e.pressure) : 0.5
        state.rawPoints.push([endW.x, endW.y, endP])
      }

      if (!expandedNode && activePeerCount >= 2 && typeof window !== 'undefined' && window.piDesktop) {
        void ipcClient
          .invoke('canvas.hub.ephemeral', {
            boardId: surface.id,
            actorId: isCanvasPopoutWindowMode() ? 'popout' : 'desktop',
            strokeId: state.stroke.id,
            tool: state.stroke.tool,
            ...(state.stroke.brush ? { brush: state.stroke.brush } : {}),
            color: state.stroke.color,
            size: state.stroke.size,
            points: [],
            ended: true,
            at: Date.now(),
          })
          .catch(() => {})
      }

      // Ephemeral laser pointer: smoothly fade out over 700ms without committing to persistent board or undo stack
      if (state.isLaser) {
        if (state.rawPoints.length >= 2) {
          fadingLasersRef.current.push({
            stroke: { ...state.stroke, points: state.rawPoints.slice() },
            endedAt: Date.now(),
          })
          scheduleLaserFadeTick()
        } else {
          renderWetStroke(null)
        }
        return
      }

      renderWetStroke(null)
      const hasReal = state.snappedToShape
        ? Boolean(state.stroke.hasRealPressure)
        : detectRealPressure(state.rawPoints, state.pointerType)
      setPressureStatus(hasReal ? 'real' : 'simulated')

      // Scribble-to-erase check (skipped when rawMode is active)
      if (
        !state.rawMode &&
        scribbleErase &&
        !state.snappedToShape &&
        state.stroke.tool === 'pen' &&
        state.rawPoints.length >= 12
      ) {
        const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
        const dpPerWorld = expandedNode ? 1 : zoom / Math.max(1, dpr)
        const hitIds = detectScribbleErasedStrokeIds(
          state.rawPoints,
          state.stroke.size,
          strokes,
          dpPerWorld,
          allowEraseAi,
        )
        if (hitIds.length > 0) {
          pushHistory()
          if (expandedNode) {
            const hitSet = new Set(hitIds)
            commitActiveStrokes(strokes.filter((s) => !hitSet.has(s.id)))
          } else {
            updateSurface(surface.id, { removeStrokeIds: hitIds })
          }
          return
        }
      }

      const drawScale = expandedNode ? 1 : 1 / Math.max(0.25, zoom)
      const finalPoints =
        state.rawMode
          ? state.rawPoints
          : !state.snappedToShape && !state.straightHighlighter && (state.stroke.tool === 'pen' || state.stroke.tool === 'highlighter')
            ? simplifyInkStrokePoints(state.rawPoints, {
                brush: state.stroke.brush ?? 'gel',
                size: state.stroke.size,
                hasRealPressure: hasReal,
                scale: drawScale,
              })
            : state.stroke.points
      if (finalPoints.length >= 1) {
        const finalized = normalizeInkStroke({
          ...state.stroke,
          hasRealPressure: hasReal,
          points: finalPoints,
        })
        pushHistory()
        if (expandedNode) {
          commitActiveStrokes([...strokes, finalized])
        } else {
          updateSurface(surface.id, { upsertStrokes: [finalized] })
        }
      }
      return
    }

    // Commit eraser batch
    if (activeEraserRef.current) {
      const { draft, mode } = activeEraserRef.current
      activeEraserRef.current = null
      paintWetStroke(null)
      draft.rebase(strokes)
      const next = draft.strokes
      if (next === strokes || (next.length === strokes.length && next.every((s, i) => s === strokes[i]))) return
      pushHistory()
      if (!expandedNode && mode === 'stroke') {
        const kept = new Set(next.map(s => s.id))
        updateSurface(surface.id, { removeStrokeIds: strokes.filter(s => !kept.has(s.id)).map(s => s.id) })
      } else {
        commitActiveStrokes(next)
      }
      return
    }

    // Finish lasso selection
    if (lassoRef.current) {
      const state = lassoRef.current
      lassoRef.current = null
      const rectModeBox = state.rectStart ? marqueeRect : null
      setMarqueeRect(null)
      setLassoPoints([])
      const hit = hitTestLassoSelection({
        polygon: state.points,
        rect: rectModeBox,
        nodes: expandedNode ? [] : nodes,
        strokes: showAiLayer ? strokes : strokes.filter((s) => s.author !== 'ai'),
        nodeRectFn: nodeRect,
      })
      setSelectedIds(expandedNode ? [expandedNode.id] : hit.nodeIds)
      setSelectedStrokeIds(hit.strokeIds)
      if (hit.bounds && (expandedNode || hit.nodeIds.length || hit.strokeIds.length)) {
        setLassoSelectionBounds(hit.bounds)
      } else {
        setLassoSelectionBounds(null)
      }
      return
    }

    // Finish empty-space marquee select
    if (marqueeRef.current) {
      marqueeRef.current = null
      const box = marqueeRect
      setMarqueeRect(null)
      if (box && (box.maxX - box.minX > 6 || box.maxY - box.minY > 6)) {
        const hit = hitTestLassoSelection({
          polygon: [],
          rect: box,
          nodes,
          strokes: showAiLayer ? strokes : strokes.filter((s) => s.author !== 'ai'),
          nodeRectFn: nodeRect,
        })
        setSelectedIds(hit.nodeIds)
        setSelectedStrokeIds(hit.strokeIds)
        if ((hit.nodeIds.length || hit.strokeIds.length) && hit.bounds) {
          setLassoSelectionBounds(hit.bounds)
        }
      }
      return
    }

    // Finish manual edge connection
    if (connectingEdge) {
      const conn = connectingEdge
      setConnectingEdge(null)
      const targetNode = nodes.find((n) => {
        if (n.id === conn.fromId || n.type === 'group') return false
        const r = nodeRect(n)
        return conn.curX >= r.x - 16 && conn.curX <= r.x + r.w + 16 && conn.curY >= r.y - 16 && conn.curY <= r.y + r.h + 16
      })
      if (targetNode) {
        pushHistory()
        const id = `edge-${Date.now().toString(36)}`
        updateSurface(surface.id, {
          upsertEdges: [
            {
              id,
              from: conn.fromId,
              to: targetNode.id,
              fromSide: conn.fromSide,
              toSide: 'auto',
              arrow: 'end',
            },
          ],
        })
        setSelectedEdgeId(id)
      }
      return
    }

    // Commit lasso scale transform
    if (lassoScaleRef.current) {
      const state = lassoScaleRef.current
      const preview = lassoScalePreview
      lassoScaleRef.current = null
      setLassoScalePreview(null)
      if (preview && (Math.abs(preview.sx - 1) > 0.01 || Math.abs(preview.sy - 1) > 0.01)) {
        pushHistory()
        const strokeSet = new Set(state.strokeIds)
        const nextStrokes =
          strokeSet.size > 0
            ? transformInkStrokes(strokes, strokeSet, {
                scaleX: preview.sx,
                scaleY: preview.sy,
                originX: preview.ox,
                originY: preview.oy,
              })
            : undefined
        if (expandedNode) {
          if (nextStrokes) commitActiveStrokes(nextStrokes)
        } else {
          const nextNodes: CanvasBoardNode[] = state.nodeIds
            .map((id) => nodes.find((n) => n.id === id))
            .filter((n): n is CanvasBoardNode => Boolean(n))
            .map((n) => {
              const r = nodeRect(n)
              return {
                ...n,
                x: Math.round(preview.ox + (r.x - preview.ox) * preview.sx),
                y: Math.round(preview.oy + (r.y - preview.oy) * preview.sy),
                w: Math.max(180, Math.round(r.w * preview.sx)),
                h: Math.max(96, Math.round(r.h * preview.sy)),
              }
            })
          updateSurface(surface.id, {
            ...(nextNodes.length > 0 ? { upsertNodes: nextNodes } : {}),
            ...(nextStrokes ? { replaceStrokes: nextStrokes } : {}),
          })
        }
        setLassoSelectionBounds({
          minX: state.bounds.minX,
          minY: state.bounds.minY,
          maxX: round1(state.bounds.minX + (state.bounds.maxX - state.bounds.minX) * preview.sx),
          maxY: round1(state.bounds.minY + (state.bounds.maxY - state.bounds.minY) * preview.sy),
        })
      }
      return
    }

    // Commit move (cards + strokes together)
    if (moveRef.current) {
      const { nodeIds, strokeIds, activated, baseBounds } = moveRef.current
      const { dx, dy } = moveDelta
      moveRef.current = null
      setMovingIds([])
      setMovingStrokeIds([])
      setMoveDelta({ dx: 0, dy: 0 })
      setSnapGuides([])
      if (activated && (Math.abs(dx) > 0 || Math.abs(dy) > 0)) {
        pushHistory()
        const strokeSet = new Set(strokeIds)
        const nextStrokes =
          strokeSet.size > 0 ? transformInkStrokes(strokes, strokeSet, { dx, dy }) : undefined
        if (expandedNode) {
          if (nextStrokes) commitActiveStrokes(nextStrokes)
        } else {
          const patchedNodes: CanvasBoardNode[] = nodeIds
            .map((id) => nodes.find((n) => n.id === id))
            .filter((n): n is CanvasBoardNode => Boolean(n))
            .map((n) => {
              const r = nodeRect(n)
              return { ...n, x: Math.round(r.x + dx), y: Math.round(r.y + dy) }
            })
          updateSurface(surface.id, {
            ...(patchedNodes.length > 0 ? { upsertNodes: patchedNodes } : {}),
            ...(nextStrokes ? { replaceStrokes: nextStrokes } : {}),
          })
        }
        if (baseBounds) {
          setLassoSelectionBounds({
            minX: round1(baseBounds.minX + dx),
            minY: round1(baseBounds.minY + dy),
            maxX: round1(baseBounds.maxX + dx),
            maxY: round1(baseBounds.maxY + dy),
          })
        }
      }
      return
    }

    if (resizeRef.current) {
      const { id, baseW, baseH } = resizeRef.current
      const { dw, dh } = resizeDelta
      resizeRef.current = null
      setResizingId(null)
      setResizeDelta({ dw: 0, dh: 0 })
      if (Math.abs(dw) > 1 || Math.abs(dh) > 1) {
        userAdjustedViewportRef.current = true
        const target = nodes.find((n) => n.id === id)
        if (target) {
          pushHistory()
          updateSurface(surface.id, {
            upsertNodes: [{ ...target, w: Math.max(200, baseW + dw), h: Math.max(100, baseH + dh) }],
          })
        }
      }
      return
    }

    if (panOriginRef.current) {
      panOriginRef.current = null
      commitLivePan()
      setPanning(false)
    }
  }

  const releaseInterrupted = useRef(handleStagePointerUp)
  releaseInterrupted.current = handleStagePointerUp
  useEffect(() => {
    const interrupt = (event?: PointerEvent) => {
      const stage = stageRef.current
      if (event && (!stage || event.target !== stage || stage.hasPointerCapture(event.pointerId))) return
      const owner = activeInkRef.current ?? activeEraserRef.current
      if (event && (owner ? owner.pointerId !== event.pointerId : !event.buttons)) return
      if (owner || panOriginRef.current || moveRef.current || resizeRef.current || lassoRef.current) {
        releaseInterrupted.current({ pointerId: owner?.pointerId ?? event?.pointerId ?? -1, pointerType: event?.pointerType ?? '',
          clientX: 0, clientY: 0, pressure: 0, type: 'pointercancel' })
      }
      arbiterRef.current.reset()
      pinchOriginRef.current = null
    }
    const blur = () => interrupt()
    const stage = stageRef.current
    window.addEventListener('blur', blur)
    stage?.addEventListener('lostpointercapture', interrupt)
    return () => {
      window.removeEventListener('blur', blur)
      stage?.removeEventListener('lostpointercapture', interrupt)
    }
  }, [])

  const patchNodeMarkers = useCallback(
    (nodeId: string, updater: (prev: CanvasMediaMarker[]) => CanvasMediaMarker[]) => {
      const target = nodes.find((n) => n.id === nodeId)
      if (!target) return
      updateSurface(surface.id, {
        upsertNodes: [{ ...target, markers: updater(target.markers ?? []) }],
      })
    },
    [nodes, surface.id, updateSurface],
  )

  const quoteBoardContext = (explicitNodeIds?: string[]) => {
    if (hasReview) {
      toast.message(t('canvas:review.explicit'))
      return
    }
    const liveSpatial = spatialReport()
    const focusIds = explicitNodeIds && explicitNodeIds.length > 0 ? explicitNodeIds : selectedIds
    const chosen =
      focusIds.length > 0 ? liveSpatial.nodes.filter((n) => focusIds.includes(n.id)) : liveSpatial.nodes
    if (nodes.some(node => node.linkedState && (!focusIds.length || focusIds.includes(node.id)))) {
      toast.message(t('canvas:board.quoteUnavailable'))
      return
    }
    const files: { path: string; name: string; kind: string }[] = []
    const lines = chosen.map((n) => {
      const rt = n.runtime
      const metaBits: string[] = [`pos=(${n.x},${n.y}) ${n.w}×${n.h}`]
      if (rt?.durationSec) metaBits.push(`时长 ${formatMediaTime(rt.durationSec)}`)
      if (rt?.currentTimeSec && rt.currentTimeSec > 0) metaBits.push(`当前 ${formatMediaTime(rt.currentTimeSec)}`)
      if (rt?.naturalWidth && rt?.naturalHeight) metaBits.push(`${rt.naturalWidth}×${rt.naturalHeight}`)
      const pathStr = rt?.absPath || n.filePath
      if (pathStr) {
        files.push({
          path: pathStr,
          name: pathStr.split(/[\\/]/).pop() || n.title || n.id,
          kind: n.type,
        })
      }
      return `- [${n.type}] ${n.id}${n.title ? ` (${n.title})` : ''} · ${metaBits.join(', ')}${pathStr ? ` · 路径: ${pathStr}` : ''}`
    })
    const rels = liveSpatial.relations.filter(
      (r) => focusIds.length === 0 || focusIds.some((id) => r.includes(id)),
    )
    const text = [
      `[空间画板 · ${surface.title} (id=${surface.id})]`,
      ...(payload.filePath ? [`文件: ${payload.filePath}`] : []),
      ...lines,
      ...(rels.length > 0 ? [`空间关系: ${rels.slice(0, 8).join('; ')}`] : []),
    ].join('\n')
    quoteCanvasToComposer(text, files)
    toast.success(t('canvas:board.nodesQuoted', { n: chosen.length }))
  }

  const effectiveNodes = useMemo(
    () =>
      nodes.map((n) => {
        const r = nodeRect(n)
        const moved = movingIds.includes(n.id)
        const resized = resizingId === n.id
        const scaled = lassoScalePreview && selectedIds.includes(n.id)
        return {
          ...n,
          x: scaled
            ? Math.round(lassoScalePreview.ox + (r.x - lassoScalePreview.ox) * lassoScalePreview.sx)
            : moved
              ? r.x + moveDelta.dx
              : r.x,
          y: scaled
            ? Math.round(lassoScalePreview.oy + (r.y - lassoScalePreview.oy) * lassoScalePreview.sy)
            : moved
              ? r.y + moveDelta.dy
              : r.y,
          w: scaled
            ? Math.max(180, Math.round(r.w * lassoScalePreview.sx))
            : resized
              ? Math.max(200, r.w + resizeDelta.dw)
              : r.w,
          h: scaled
            ? Math.max(96, Math.round(r.h * lassoScalePreview.sy))
            : resized
              ? Math.max(100, r.h + resizeDelta.dh)
              : r.h,
        }
      }),
    [
      lassoScalePreview,
      moveDelta.dx,
      moveDelta.dy,
      movingIds,
      nodes,
      resizeDelta.dh,
      resizeDelta.dw,
      resizingId,
      selectedIds,
    ],
  )

  const effectiveById = useMemo(() => new Map(effectiveNodes.map((n) => [n.id, n])), [effectiveNodes])
  const groupNodes = useMemo(() => effectiveNodes.filter((n) => n.type === 'group'), [effectiveNodes])
  const cardNodes = useMemo(() => effectiveNodes.filter((n) => n.type !== 'group'), [effectiveNodes])

  const handleBoardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return

    if (e.defaultPrevented || e.nativeEvent.isComposing || target?.closest('dialog')) return
    if (e.key === 'Escape' && e.currentTarget.querySelector('[data-board-drawer]')) return
    if (e.key !== 'Escape' && reviewInputRegion(target)) return
    if (activeInkRef.current || activeEraserRef.current) return
    const mod = e.ctrlKey || e.metaKey
    if (mod) {
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) handleRedo()
        else handleUndo()
        return
      }
      if (e.key.toLowerCase() === 'y') {
        e.preventDefault()
        e.stopPropagation()
        handleRedo()
        return
      }
      if (e.key.toLowerCase() === 'd') {
        e.preventDefault()
        e.stopPropagation()
        handleDuplicateSelection()
        return
      }
      return
    }
    if (e.altKey) return

    const k = e.key.toLowerCase()
    if (k === 'v') setToolMode('select')
    else if (k === 'h') setToolMode('pan')
    else if (k === 'l') setToolMode('lasso')
    else if (k === 'p') setToolMode('pen')
    else if (k === 'm') setToolMode('highlighter')
    else if (k === 'k') setToolMode('laser')
    else if (k === 'r') setToolMode('rect')
    else if (k === 'o') setToolMode('ellipse')
    else if (k === 'a') setToolMode('arrow')
    else if (k === 'e') setToolMode('eraser')
    else if (k === '0') {
      userAdjustedViewportRef.current = false
      fitBounds(nodes, true)
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedIds.length > 0 || selectedPageIds.length > 0 || selectedStrokeIds.length > 0 || selectedEdgeId) {
        e.preventDefault()
        handleDeleteSelection()
      }
    } else if (e.key === 'Escape') {
      if (expandedNode || lassoSelectionBounds || selectedStrokeIds.length || selectedIds.length || selectedPageIds.length || selectedEdgeId || lassoAskOpen) e.stopPropagation()
      if (lassoSelectionBounds || selectedStrokeIds.length > 0 || selectedIds.length > 0 || selectedPageIds.length > 0 || selectedEdgeId || lassoAskOpen) {
        setSelectedIds([])
        setSelectedPageIds([])
        setSelectedStrokeIds([])
        setLassoSelectionBounds(null)
        setSelectedEdgeId(null)
        setLassoAskOpen(false)
      } else if (expandedNode) {
        e.preventDefault()
        setExpandedNodeId(null)
      }
    }
  }

  const effectiveCursorClass = panning
    ? 'cursor-grabbing'
    : spacePressed || toolMode === 'pan'
      ? 'cursor-grab'
      : isInkDrawingTool(toolMode) || toolMode === 'lasso'
        ? 'cursor-crosshair'
        : toolMode === 'eraser'
          ? eraserMode === 'brush'
            ? 'cursor-none'
            : 'cursor-crosshair'
          : 'cursor-default'

  const bgConfig = useMemo(
    () => buildBoardBackgroundStyle(payload.background, pan, zoom),
    [payload.background, pan, zoom],
  )

  const userStrokeCount = useMemo(() => strokes.filter((s) => s.author !== 'ai').length, [strokes])
  const aiStrokeCount = strokes.length - userStrokeCount
  const canUndo = useMemo(() => history.canUndo(), [historyTick, history])
  const canRedo = useMemo(() => history.canRedo(), [historyTick, history])

  const liveLassoBox: InkBBox | null = useMemo(() => {
    if (!lassoSelectionBounds) return null
    if (lassoScalePreview) {
      return {
        minX: lassoSelectionBounds.minX,
        minY: lassoSelectionBounds.minY,
        maxX: round1(lassoSelectionBounds.minX + (lassoSelectionBounds.maxX - lassoSelectionBounds.minX) * lassoScalePreview.sx),
        maxY: round1(lassoSelectionBounds.minY + (lassoSelectionBounds.maxY - lassoSelectionBounds.minY) * lassoScalePreview.sy),
      }
    }
    if (movingStrokeIds.length > 0 || (movingIds.length > 0 && moveRef.current?.baseBounds)) {
      return {
        minX: lassoSelectionBounds.minX + moveDelta.dx,
        minY: lassoSelectionBounds.minY + moveDelta.dy,
        maxX: lassoSelectionBounds.maxX + moveDelta.dx,
        maxY: lassoSelectionBounds.maxY + moveDelta.dy,
      }
    }
    return lassoSelectionBounds
  }, [lassoScalePreview, lassoSelectionBounds, moveDelta.dx, moveDelta.dy, movingIds.length, movingStrokeIds.length])

  return (
    <div
      ref={surfaceRef}
      data-canvas-surface-id={surface.id}
      tabIndex={0}
      onKeyDown={handleBoardKeyDown}
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragFileOver) setDragFileOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragFileOver(false)
      }}
      onDrop={handleDrop}
      className="relative flex h-full min-h-0 flex-col bg-[var(--bg-base)] outline-none"
    >
      <div
        ref={stageRef}
        tabIndex={-1}
        data-board-stage=""
        data-board-pattern={bgConfig.pattern}
        data-board-tone={bgConfig.tone}
        data-board-surface={isDarkSurface ? 'dark' : 'light'}
        onPointerDownCapture={handleStagePointerDownCapture}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onPointerLeave={() => setEraserCursorShown(false)}
        onAuxClick={(e) => {
          if (e.button === 1) e.preventDefault()
        }}
        onWheel={(e) => {
          if (!stageRef.current || expandedNode || !e.deltaY || reviewWheelOwner(e.target) !== 'board') return
          if (!e.ctrlKey && !e.metaKey && shouldLetTargetScrollOnWheel(e.target, e.deltaY, e.deltaX, stageRef.current)) {
            return
          }
          e.preventDefault()
          userAdjustedViewportRef.current = true
          const rect = stageRef.current.getBoundingClientRect()
          // Smooth logarithmic zoom works cleanly for both discrete mouse wheels and continuous macOS trackpad pinch streams
          const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1)
          const factor = Math.exp(-Math.max(-.7, Math.min(.7, pixels * (e.ctrlKey ? .008 : .001))))
          const nextZoom = clampZoom(zoom * factor)
          if (nextZoom === zoom) return
          setZoom(nextZoom)
          setPan(
            computePointerAnchoredPan({
              clientX: e.clientX,
              clientY: e.clientY,
              rectLeft: rect.left,
              rectTop: rect.top,
              panX: pan.x,
              panY: pan.y,
              zoom,
              nextZoom,
            }),
          )
        }}
        style={{
          ...bgConfig.style,
          touchAction: 'none',
        }}
        className={cn(
          'relative min-h-0 flex-1 select-none overflow-hidden outline-none',
          bgConfig.surfaceClass,
          effectiveCursorClass,
        )}
      >
        {/* World plane: cards, groups, edges, snap guides, lasso box */}
        <div
          ref={worldRef}
          data-board-world=""
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
          className="absolute left-0 top-0 will-change-transform"
        >
          {/* 0. Imported PDF page frames (selectable, draggable & deletable) */}
          {(payload.pages ?? []).map((pg) => (
            <BoardPageFrameItem
              key={pg.id}
              page={pg}
              selected={selectedPageIds.includes(pg.id)}
              interactive={toolMode === 'select'}
              zoom={zoom}
              onSelectPage={(pid, additive) => {
                setSelectedPageIds((prev) =>
                  additive ? (prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]) : [pid],
                )
                if (!additive) {
                  setSelectedIds([])
                  setSelectedStrokeIds([])
                }
              }}
              onBeginMove={pushHistory}
              onMovePage={(p, nextX, nextY) => {
                updateSurface(surface.id, { upsertPages: [{ ...p, x: nextX, y: nextY }] })
              }}
              onDeletePage={(pid) => {
                pushHistory()
                updateSurface(surface.id, { removePageIds: [pid] })
                setSelectedPageIds((prev) => prev.filter((x) => x !== pid))
              }}
              onSubmitPage={handleSendPageFrameToAi}
            />
          ))}

          {/* 1. Group frame containers */}
          {groupNodes.map((grp) => {
            const tone: CanvasBoardTone = grp.tone ?? 'neutral'
            const selected = selectedIds.includes(grp.id)
            return (
              <div
                key={grp.id}
                data-board-node-id={grp.id}
                style={{ left: grp.x, top: grp.y, width: grp.w, height: grp.h }}
                className={cn(
                  'absolute rounded-2xl border-2 border-dashed transition-shadow',
                  TONE_GROUP_STYLE[tone],
                  selected && 'ring-2 ring-foreground/30',
                )}
              >
                <div
                  onPointerDown={(e) => startNodeMove(grp, e)}
                  className="flex h-9 cursor-move items-center justify-between gap-2 px-3.5 text-[12px] font-semibold text-foreground/85"
                >
                  <span className="truncate">{grp.title || grp.id}</span>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      pushHistory()
                      updateSurface(surface.id, { removeNodeIds: [grp.id] })
                    }}
                    title={t('canvas:board.removeGroup')}
                    className="canvas-hide-on-capture flex h-5 w-5 items-center justify-center rounded opacity-45 hover:bg-destructive/10 hover:text-destructive hover:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
                <div
                  onPointerDown={(e) => startNodeResize(grp, e)}
                  className="absolute bottom-1 right-1 h-4 w-4 cursor-nwse-resize rounded-br-xl opacity-40 hover:opacity-100"
                />
              </div>
            )
          })}

          {/* 2. Directed SVG edge curves + live connection drag preview + alignment snap guides */}
          <svg
            width={1}
            height={1}
            style={{ overflow: 'visible' }}
            className="pointer-events-none absolute left-0 top-0 z-[5]"
          >
            <defs>
              {(['neutral', 'blue', 'emerald', 'amber', 'rose', 'violet'] as const).map((tone) => (
                <marker
                  key={tone}
                  id={`${markerPrefix}-${tone}`}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  markerUnits="userSpaceOnUse"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.2 L 9.5 5 L 0 8.8 z" fill={TONE_EDGE_STROKE[tone]} />
                </marker>
              ))}
            </defs>
            {edges.map((edge) => {
              const fromNode = effectiveById.get(edge.from)
              const toNode = effectiveById.get(edge.to)
              if (!fromNode || !toNode) return null
              const geom = computeEdgeGeometry(fromNode, toNode, edge.fromSide ?? 'auto', edge.toSide ?? 'auto')
              const tone: CanvasBoardTone = edge.tone ?? 'neutral'
              const stroke = selectedEdgeId === edge.id ? '#2563eb' : TONE_EDGE_STROKE[tone]
              const arrow = edge.arrow ?? 'end'
              return (
                <g key={edge.id}>
                  {/* Wide transparent hit area for clicking/double-clicking edges */}
                  <path
                    d={geom.path}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                    style={{ pointerEvents: toolMode === 'select' ? 'stroke' : 'none', cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation()
                      setSelectedEdgeId(edge.id)
                      setSelectedIds([])
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      setEditingEdgeId(edge.id)
                      setEditingEdgeDraft(edge.label ?? '')
                    }}
                  />
                  <path
                    d={geom.path}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={selectedEdgeId === edge.id ? 2.6 : 1.8}
                    strokeDasharray={edge.style === 'dashed' ? '6 4' : undefined}
                    markerEnd={arrow === 'end' || arrow === 'both' ? `url(#${markerPrefix}-${tone})` : undefined}
                    markerStart={arrow === 'both' ? `url(#${markerPrefix}-${tone})` : undefined}
                  />
                </g>
              )
            })}
            {connectingEdge ? (
              <line
                x1={connectingEdge.startX}
                y1={connectingEdge.startY}
                x2={connectingEdge.curX}
                y2={connectingEdge.curY}
                stroke="#2563eb"
                strokeWidth={2}
                strokeDasharray="5 4"
              />
            ) : null}
            {snapGuides.map((g, i) =>
              g.orientation === 'v' ? (
                <line
                  key={`sg-${i}`}
                  x1={g.pos}
                  y1={g.start}
                  x2={g.pos}
                  y2={g.end}
                  stroke="#0ea5e9"
                  strokeWidth={1 / zoom}
                  strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                />
              ) : (
                <line
                  key={`sg-${i}`}
                  x1={g.start}
                  y1={g.pos}
                  x2={g.end}
                  y2={g.pos}
                  stroke="#0ea5e9"
                  strokeWidth={1 / zoom}
                  strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                />
              ),
            )}
          </svg>

          {/* 2b. Edge midpoint labels (click to select, double-click to edit inline) */}
          <div className="pointer-events-none absolute left-0 top-0 z-[25]">
            {edges.map((edge) => {
              const fromNode = effectiveById.get(edge.from)
              const toNode = effectiveById.get(edge.to)
              if (!fromNode || !toNode) return null
              const isEditing = editingEdgeId === edge.id
              if (!edge.label && !isEditing && selectedEdgeId !== edge.id) return null
              const geom = computeEdgeGeometry(fromNode, toNode, edge.fromSide ?? 'auto', edge.toSide ?? 'auto')
              return (
                <div
                  key={`lbl-${edge.id}`}
                  style={{ left: geom.labelX, top: geom.labelY }}
                  className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2"
                >
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={editingEdgeDraft}
                      onChange={(e) => setEditingEdgeDraft(e.target.value)}
                      onBlur={() => commitEditingEdge(edge, editingEdgeDraft)}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') commitEditingEdge(edge, editingEdgeDraft)
                        else if (e.key === 'Escape') setEditingEdgeId(null)
                      }}
                      placeholder={t('canvas:board.edgeLabelPlaceholder')}
                      className="h-6 w-28 rounded-md border border-foreground/45 bg-background px-1.5 text-[11px] text-foreground shadow-md outline-none"
                    />
                  ) : (
                    <span
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        setEditingEdgeId(edge.id)
                        setEditingEdgeDraft(edge.label ?? '')
                      }}
                      title={t('canvas:board.editEdgeLabel')}
                      className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-[color:var(--composer-shell-border)] bg-[var(--bg-base)]/95 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground shadow-sm"
                    >
                      <span>{edge.label || t('canvas:board.addLabel')}</span>
                      {selectedEdgeId === edge.id ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            pushHistory()
                            updateSurface(surface.id, { removeEdgeIds: [edge.id] })
                            setSelectedEdgeId(null)
                          }}
                          title={t('canvas:board.deleteEdge')}
                          className="ml-0.5 text-destructive hover:opacity-80"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      ) : null}
                    </span>
                  )}
                </div>
              )
            })}
          </div>

          {/* 3. Multimodal content nodes */}
          {cardNodes.map((node) => {
            const tone: CanvasBoardTone = node.tone ?? 'neutral'
            const selected = selectedIds.includes(node.id)
            return (
              <div
                key={node.id}
                data-board-node-id={node.id}
                data-node-type={node.type}
                style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || e.ctrlKey || spacePressed || toolMode !== 'select') return
                  e.stopPropagation()
                  setSelectedEdgeId(null)
                  if (!selectedIds.includes(node.id)) {
                    setSelectedIds(e.shiftKey ? [...selectedIds, node.id] : [node.id])
                  }
                }}
                className={cn(
                  'group/card absolute flex flex-col overflow-visible rounded-xl border bg-[var(--bg-base)] text-[var(--text-primary)] shadow-[var(--composer-shell-shadow)] transition-shadow',
                  selected ? 'canvas-node-selected z-20' : cn('z-10', TONE_CARD_ACCENT[tone]),
                )}
              >
                <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl"
                  style={node.type === 'review-view' ? { containerType: 'size' } : undefined}>
                  {/* Draggable node title bar */}
                  <div
                    data-board-node-titlebar={node.id}
                    onPointerDown={(e) => {
                      if (editingTitleId === node.id) {
                        e.stopPropagation()
                        return
                      }
                      startNodeMove(node, e)
                    }}
                    className={cn(
                      'flex h-7 shrink-0 items-center justify-between gap-1.5 border-b border-border/60 bg-[var(--bg-1)] px-2 text-[12px]',
                      spacePressed || toolMode === 'pan' ? 'cursor-grab' : 'cursor-move',
                    )}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-foreground">
                      <NodeTypeGlyph type={node.type} />
                      {editingTitleId === node.id ? (
                        <input
                          type="text"
                          autoFocus
                          data-board-title-input={node.id}
                          value={editingTitleDraft}
                          onChange={(e) => setEditingTitleDraft(e.target.value)}
                          onBlur={() => commitEditingTitle(node, editingTitleDraft)}
                          onKeyDown={(e) => {
                            e.stopPropagation()
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              commitEditingTitle(node, editingTitleDraft)
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              setEditingTitleId(null)
                            }
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          className="h-5 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-[11px] font-medium text-foreground outline-none focus:border-foreground/45"
                        />
                      ) : (
                        <span
                          className="truncate"
                          title={t('canvas:board.renameHint')}
                          onDoubleClick={(e) => {
                            e.stopPropagation()
                            startEditingTitle(node)
                          }}
                        >
                          {boardCardTitle(node)}
                        </span>
                      )}
                    </span>
                    <div
                      className="canvas-hide-on-capture canvas-card-actions flex shrink-0 items-center gap-0.5"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedNodeId(node.id)}
                        title={t('canvas:board.expandCardHint')}
                        aria-label={t('canvas:board.expandNamed', { title: boardCardTitle(node) })}
                        className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary hover:bg-foreground/[0.08] hover:text-foreground"
                      >
                        <Maximize2 className="h-3 w-3" />
                      </button>
                      {node.filePath ? (
                        <button
                          type="button"
                          onClick={() => void ipcClient.invoke('shell.showItemInFolder', { path: node.filePath! })}
                          title={t('canvas:media.openFolder')}
                          className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary hover:bg-foreground/[0.08] hover:text-foreground"
                        >
                          <FolderOpen className="h-3 w-3" />
                        </button>
                      ) : null}
                      {node.type !== 'review-view' && <button
                        type="button"
                        onClick={() => quoteBoardContext([node.id])}
                        title={t('canvas:board.quoteCard')}
                        className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary hover:bg-foreground/[0.08] hover:text-foreground"
                      >
                        <MessageSquarePlus className="h-3 w-3" />
                      </button>}
                      {!node.locked ? (
                        <button
                          type="button"
                          onClick={() => {
                            pushHistory()
                            updateSurface(surface.id, { removeNodeIds: [node.id] })
                          }}
                          title={t('canvas:board.removeFromBoard')}
                          className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* Card body */}
                  <div className="relative min-h-0 flex-1 overflow-hidden" style={reviewFrameStyle(node, false)}>
                    {node.linkedState ? <LinkedMediaStatus state={node.linkedState}
                        filePath={node.filePath} compareFilePath={node.compareFilePath} trustScope={node.trustScope ?? defaultTrustScope} /> : node.type === 'review-view' ? (
                      <Suspense fallback={null}><ReviewView surface={surface} node={node} covered={!!expandedNode} compact={node.w * zoom < 360 || node.h * zoom < 200} /></Suspense>
                    ) : node.type === 'audio' ? (
                      <CanvasAudioPlayer
                        filePath={node.filePath}
                        src={node.src}
                        title={node.title}
                        caption={node.caption}
                        trustScope={node.trustScope ?? defaultTrustScope}
                        markers={node.markers}
                        compact
                        onAddMarker={(m) => patchNodeMarkers(node.id, (prev) => [...prev, m])}
                        onRemoveMarker={(mid) => patchNodeMarkers(node.id, (prev) => prev.filter((x) => x.id !== mid))}
                        onQuote={(ctx) => {
                          const p = ctx.absPath || ctx.filePath || ''
                          const label = node.title || p.split(/[\\/]/).pop() || node.id
                          const text = [
                            `[画板音频节点 · ${label} (board=${surface.id}, node=${node.id})]`,
                            ...(p ? [`路径: ${p}`] : []),
                            `时间点: ${formatMediaTime(ctx.currentTimeSec)}${ctx.durationSec ? ` / ${formatMediaTime(ctx.durationSec)}` : ''}`,
                          ].join('\n')
                          quoteCanvasToComposer(text, p ? [{ path: p, name: label, kind: 'audio' }] : [])
                          toast.success(t('canvas:board.audioQuoted'))
                        }}
                        onRuntimeChange={(meta) => handleNodeRuntime(node.id, meta)}
                      />
                    ) : node.type === 'video' ? (
                      <CanvasVideoPlayer
                        filePath={node.filePath}
                        src={node.src}
                        poster={node.poster}
                        title={node.title}
                        caption={node.caption}
                        trustScope={node.trustScope ?? defaultTrustScope}
                        markers={node.markers}
                        muted={node.muted}
                        loop={node.loop}
                        compact
                        onAddMarker={(m) => patchNodeMarkers(node.id, (prev) => [...prev, m])}
                        onRemoveMarker={(mid) => patchNodeMarkers(node.id, (prev) => prev.filter((x) => x.id !== mid))}
                        onCaptureFrame={async (dataUrl, timeSec) => {
                          const base64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '')
                          try {
                            const saved = await ipcClient.invoke('clipboard.writeTempImage', {
                              data: base64,
                              mimeType: 'image/png',
                            })
                            const label = `${node.title || node.id} @ ${formatMediaTime(timeSec)}`
                            const imgPath = saved?.path ? String(saved.path) : ''
                            quoteCanvasToComposer(
                              `[视频静帧 · ${label}]\n${imgPath ? `截图路径: ${imgPath}` : ''}`,
                              imgPath ? [{ path: imgPath, name: `${node.id}-${Math.round(timeSec)}s.png`, kind: 'image' }] : [],
                            )
                            toast.success(t('canvas:board.videoFrameQuoted', { time: formatMediaTime(timeSec) }))
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : String(err))
                          }
                        }}
                        onQuote={(ctx) => {
                          const p = ctx.absPath || ctx.filePath || ''
                          const label = node.title || p.split(/[\\/]/).pop() || node.id
                          const text = [
                            `[画板视频节点 · ${label} (board=${surface.id}, node=${node.id})]`,
                            ...(p ? [`路径: ${p}`] : []),
                            `时间点: ${formatMediaTime(ctx.currentTimeSec)}${ctx.durationSec ? ` / ${formatMediaTime(ctx.durationSec)}` : ''}`,
                          ].join('\n')
                          quoteCanvasToComposer(text, p ? [{ path: p, name: label, kind: 'video' }] : [])
                          toast.success(t('canvas:board.videoQuoted'))
                        }}
                        onRuntimeChange={(meta) => handleNodeRuntime(node.id, meta)}
                      />
                    ) : node.type === 'image' && (node.imageMode === 'compare' || Boolean(node.compareSrc || node.compareFilePath)) ? (
                      <CompareImageNodeBody node={node} trustScope={defaultTrustScope} />
                    ) : node.type === 'image' ? (
                      <ImageNodeBody
                        node={node}
                        trustScope={defaultTrustScope}
                        onRuntimeChange={(meta) => handleNodeRuntime(node.id, meta)}
                        onZoom={(src, title, filePath) => setLightboxImage({ src, title, filePath })}
                      />
                    ) : node.type === 'html' ||
                      node.type === 'ui-block' ||
                      node.type === 'device-stream' ||
                      node.type === 'delegation-tree' ? (
                      <RichBoardNodeBody
                        parentSurface={surface}
                        node={node}
                        expanded={false}
                        interactiveUnlocked={interactiveUnlockedNodeId === node.id}
                        blockInternalPointer={isInkInteractiveTool(toolMode) || toolMode === 'pan' || spacePressed}
                        onUnlockInteractive={() => setInteractiveUnlockedNodeId(node.id)}
                        onExpand={() => setExpandedNodeId(node.id)}
                      />
                    ) : node.type === 'diagram' ? (
                      <div
                        data-canvas-scrollable="true"
                        className="studio-thin-scroll flex h-full items-center justify-center overflow-auto bg-[var(--bg-1)]/35 p-2.5 text-[var(--text-primary)]"
                        onPointerDown={(e) => {
                          if (e.button === 0 && !e.ctrlKey && !spacePressed && toolMode === 'select') e.stopPropagation()
                        }}
                      >
                        {node.diagramFormat === 'svg' ? (
                          <div
                            className="h-full w-full text-[var(--text-primary)] [&_svg]:h-full [&_svg]:w-full [&_svg]:object-contain [&_svg]:text-current"
                            dangerouslySetInnerHTML={{ __html: sanitizeHtml(node.code || '') }}
                          />
                        ) : (
                          <MermaidBlock code={node.code || ''} streaming={false} />
                        )}
                      </div>
                    ) : !expandedNode && editingNoteId === node.id ? (
                      <div
                        data-canvas-scrollable="true"
                        className="flex h-full flex-col bg-background/85 p-2"
                        onPointerDown={(e) => {
                          if (e.button === 0 && !e.ctrlKey && !spacePressed && toolMode === 'select') e.stopPropagation()
                        }}
                      >
                        {renderNoteEditor(node, false)}
                        <div className="mt-1 flex shrink-0 items-center justify-between text-[10px] text-foreground-secondary">
                          <span>{t('canvas:board.noteKeys')}</span>
                          <button
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault()
                              commitEditingNote(node, editingNoteDraft)
                            }}
                            className="rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-foreground/[0.06]"
                          >
                            {t('canvas:board.done')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        data-canvas-scrollable="true"
                        data-board-note-body={node.id}
                        title={node.locked ? undefined : t('canvas:board.editNoteHint')}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          startEditingNote(node)
                        }}
                        className="studio-thin-scroll h-full cursor-text select-text overflow-y-auto px-3 py-2 text-[12px]"
                        onPointerDown={(e) => {
                          if (e.button === 0 && !e.ctrlKey && !spacePressed && toolMode === 'select') e.stopPropagation()
                        }}
                      >
                        <MarkdownView>{node.markdown || node.caption || ''}</MarkdownView>
                      </div>
                    )}

                    {/* Card-attached normalized ink annotations (perfectly aligned when collapsed from expanded view!) */}
                    <CardAttachedInkOverlay
                      strokes={node.strokes}
                      showAiLayer={showAiLayer}
                      resolvedForeground={resolvedForeground}
                    />
                  </div>
                </div>

                {/* 4-side edge connection handles (visible on card hover in Select mode) */}
                {toolMode === 'select' && !node.locked ? (
                  <>
                    {(
                      [
                        { side: 'top', cls: '-top-1.5 left-1/2 -translate-x-1/2' },
                        { side: 'right', cls: '-right-1.5 top-1/2 -translate-y-1/2' },
                        { side: 'bottom', cls: '-bottom-1.5 left-1/2 -translate-x-1/2' },
                        { side: 'left', cls: '-left-1.5 top-1/2 -translate-y-1/2' },
                      ] as const
                    ).map((h) => (
                      <button
                        key={h.side}
                        type="button"
                        aria-label={t('canvas:board.connectFrom', { side: h.side })}
                        title={t('canvas:board.connectHint')}
                        onPointerDown={(e) => startEdgeConnect(node, h.side, e)}
                        className={cn(
                          'canvas-hide-on-capture absolute z-30 h-3 w-3 rounded-full border border-foreground/60 bg-background opacity-0 shadow-xs transition-opacity group-hover/card:opacity-100 hover:scale-125 hover:border-sky-500 hover:bg-sky-500',
                          h.cls,
                        )}
                      />
                    ))}
                  </>
                ) : null}

                {/* Corner resize grip */}
                {!node.locked && toolMode === 'select' ? (
                  <div
                    onPointerDown={(e) => startNodeResize(node, e)}
                    title={t('canvas:board.resizeHint')}
                    className="canvas-hide-on-capture absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize"
                  >
                    <svg viewBox="0 0 12 12" className="h-3 w-3 text-foreground-secondary/40">
                      <path d="M10 3 L3 10 M10 7 L7 10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                  </div>
                ) : null}
              </div>
            )
          })}

          {/* 4. Active Marquee box & Freehand Lasso trail */}
          {marqueeRect ? (
            <div
              className="canvas-hide-on-capture pointer-events-none absolute z-[35] rounded border border-sky-500 bg-sky-500/10"
              style={{
                left: marqueeRect.minX,
                top: marqueeRect.minY,
                width: Math.max(2, marqueeRect.maxX - marqueeRect.minX),
                height: Math.max(2, marqueeRect.maxY - marqueeRect.minY),
              }}
            />
          ) : null}

          {lassoPoints.length > 1 ? (
            <svg
              width={1}
              height={1}
              style={{ overflow: 'visible' }}
              className="canvas-hide-on-capture pointer-events-none absolute left-0 top-0 z-[36]"
            >
              <polygon
                points={lassoPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="rgba(14, 165, 233, 0.10)"
                stroke="#0284c7"
                strokeWidth={1.6 / zoom}
                strokeDasharray={`${5 / zoom} ${4 / zoom}`}
              />
            </svg>
          ) : null}

          {/* 5. Interactive Lasso Selection Box (drag to move strokes+cards together, handle to scale, bar to send to AI) */}
          {liveLassoBox ? (
            <div
              data-lasso-box="true"
              style={{
                left: liveLassoBox.minX - 6,
                top: liveLassoBox.minY - 6,
                width: Math.max(28, liveLassoBox.maxX - liveLassoBox.minX + 12),
                height: Math.max(28, liveLassoBox.maxY - liveLassoBox.minY + 12),
              }}
              onPointerDown={startLassoSelectionMove}
              className="canvas-hide-on-capture absolute z-[38] cursor-move rounded-lg border-2 border-dashed border-sky-500/85 bg-sky-500/[0.04]"
            >
              {/* Scale corner handle */}
              <div
                onPointerDown={startLassoSelectionScale}
                title={t('canvas:board.scaleLassoHint')}
                className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-sky-600 bg-background shadow-sm"
              />

              {/* Floating action bar anchored above lasso selection */}
              <div
                data-lasso-toolbar="true"
                data-board-surface={isDarkSurface ? 'dark' : 'light'}
                data-board-tone-mode={bgConfig.tone === 'slate' || bgConfig.tone === 'blueprint' ? 'dark-paper' : bgConfig.tone === 'paper' ? 'light-paper' : 'theme'}
                onPointerDown={(e) => e.stopPropagation()}
                style={{ transform: `scale(${1 / zoom})`, transformOrigin: 'bottom left' }}
                className="canvas-floating-shell absolute -top-9 left-0 flex items-center gap-1 whitespace-nowrap rounded-lg border px-1.5 py-1 text-[11px]"
              >
                <span className="px-1 text-[10px] text-[var(--text-secondary)]">
                  {t('canvas:board.selectedCount', { n: selectedIds.length + selectedStrokeIds.length })}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSendLassoRegionToAi('', false)}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--text-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-base)] hover:opacity-90"
                >
                  <span>{t('canvas:board.quoteToChat')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLassoAskOpen((v) => !v)}
                  className="h-6 rounded-md border border-[color:var(--border-base)] px-1.5 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  {t('common:workbench.ask')}
                </button>
                <button
                  type="button"
                  onClick={handleDuplicateSelection}
                  title={t('canvas:board.duplicateSelection')}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-foreground-secondary hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <Copy className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={handleDeleteSelection}
                  title={t('canvas:board.deleteSelection')}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>

              {lassoAskOpen ? (
                <form
                  data-lasso-toolbar="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const q = lassoAskDraft.trim()
                    void handleSendLassoRegionToAi(q, false)
                  }}
                  style={{ transform: `scale(${1 / zoom})`, transformOrigin: 'top left' }}
                  className="absolute left-0 top-full mt-2 flex w-[300px] items-center gap-1 rounded-lg border border-border/75 bg-background/96 p-1.5 shadow-xl backdrop-blur-md"
                >
                  <input
                    type="text"
                    autoFocus
                    value={lassoAskDraft}
                    onChange={(e) => setLassoAskDraft(e.target.value)}
                    placeholder={t('canvas:board.selectionDraft')}
                    className="h-6 min-w-0 flex-1 rounded border border-[color:var(--border-base)] bg-[var(--bg-1)] px-2 text-[11px] text-[var(--text-primary)] outline-none"
                  />
                  <button
                    type="submit"
                    className="h-6 rounded bg-foreground px-2 text-[10.5px] font-medium text-background"
                  >
                    {t('canvas:quote')}
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* 5b. Full-canvas Expanded Card Stage (containment model: expand any card full-stage, write card-attached ink, Esc/button to shrink back to board) */}
        {expandedNode ? (
          <div
            data-expanded-card-stage={expandedNode.id}
            style={expandedNode.type === 'review-view' ? { containerType: 'size' } : undefined}
            className="absolute inset-0 z-[22] flex flex-col bg-[var(--bg-base)] pb-14"
          >
            <div
              data-expanded-card-header="true"
              className="canvas-hide-on-capture flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-[var(--bg-1)]/85 px-3 text-[11.5px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExpandedNodeId(null)}
                  aria-label={t('canvas:board.collapseCard')}
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-[color:var(--border-base)] bg-[var(--bg-base)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>{t('canvas:board.collapseCard')}</span>
                </button>
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                  <NodeTypeGlyph type={expandedNode.type} />
                  <span className="truncate">{boardCardTitle(expandedNode)}</span>
                </span>
                {(expandedNode.strokes?.length ?? 0) > 0 ? (
                  <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] text-foreground-secondary">
                    {t('canvas:board.cardInkCount', { n: expandedNode.strokes!.length })}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5 pr-28 text-[10.5px] text-foreground-secondary">
                <span>{t('canvas:board.escToCollapse')}</span>
              </div>
            </div>

            <div
              ref={expandedBodyRef}
              data-expanded-card-body={expandedNode.id}
              style={reviewFrameStyle(expandedNode, true)}
              className="relative min-h-0 flex-1 overflow-hidden"
            >
              {expandedNode.linkedState ? <LinkedMediaStatus state={expandedNode.linkedState}
                        filePath={expandedNode.filePath} compareFilePath={expandedNode.compareFilePath} trustScope={expandedNode.trustScope ?? defaultTrustScope} /> : expandedNode.type === 'review-view' ? (
                <Suspense fallback={null}><ReviewView surface={surface} node={expandedNode} expanded /></Suspense>
              ) : expandedNode.type === 'audio' ? (
                <CanvasAudioPlayer
                  filePath={expandedNode.filePath}
                  src={expandedNode.src}
                  title={expandedNode.title}
                  caption={expandedNode.caption}
                  trustScope={expandedNode.trustScope ?? defaultTrustScope}
                  markers={expandedNode.markers}
                  onAddMarker={(m) => patchNodeMarkers(expandedNode.id, (prev) => [...prev, m])}
                  onRemoveMarker={(mid) => patchNodeMarkers(expandedNode.id, (prev) => prev.filter((x) => x.id !== mid))}
                  onRuntimeChange={(meta) => handleNodeRuntime(expandedNode.id, meta)}
                />
              ) : expandedNode.type === 'video' ? (
                <CanvasVideoPlayer
                  filePath={expandedNode.filePath}
                  src={expandedNode.src}
                  poster={expandedNode.poster}
                  title={expandedNode.title}
                  caption={expandedNode.caption}
                  trustScope={expandedNode.trustScope ?? defaultTrustScope}
                  markers={expandedNode.markers}
                  muted={expandedNode.muted}
                  loop={expandedNode.loop}
                  onAddMarker={(m) => patchNodeMarkers(expandedNode.id, (prev) => [...prev, m])}
                  onRemoveMarker={(mid) => patchNodeMarkers(expandedNode.id, (prev) => prev.filter((x) => x.id !== mid))}
                  onRuntimeChange={(meta) => handleNodeRuntime(expandedNode.id, meta)}
                />
              ) : expandedNode.type === 'image' &&
                (expandedNode.imageMode === 'compare' || Boolean(expandedNode.compareSrc || expandedNode.compareFilePath)) ? (
                <CompareImageNodeBody node={expandedNode} trustScope={defaultTrustScope} />
              ) : expandedNode.type === 'image' ? (
                <ImageNodeBody
                  node={expandedNode}
                  trustScope={defaultTrustScope}
                  onRuntimeChange={(meta) => handleNodeRuntime(expandedNode.id, meta)}
                  onZoom={(src, title, filePath) => setLightboxImage({ src, title, filePath })}
                />
              ) : expandedNode.type === 'html' ||
                expandedNode.type === 'ui-block' ||
                expandedNode.type === 'device-stream' ||
                expandedNode.type === 'delegation-tree' ||
                expandedNode.type === 'diagram' ? (
                <RichBoardNodeBody
                  parentSurface={surface}
                  node={expandedNode}
                  expanded
                  interactiveUnlocked
                  blockInternalPointer={isInkInteractiveTool(toolMode)}
                  onUnlockInteractive={() => {}}
                  onExpand={() => {}}
                />
              ) : editingNoteId === expandedNode.id ? (
                <div className="flex h-full flex-col bg-background p-4">
                  {renderNoteEditor(expandedNode, true)}
                </div>
              ) : (
                <div
                  data-canvas-scrollable="true"
                  data-board-note-body={expandedNode.id}
                  onDoubleClick={() => startEditingNote(expandedNode)}
                  className="studio-thin-scroll h-full overflow-y-auto px-6 py-4 text-[13px]"
                >
                  <MarkdownView>{expandedNode.markdown || expandedNode.caption || ''}</MarkdownView>
                </div>
              )}

              {/* Dry & wet ink overlays scoped precisely to the expanded card body */}
              <canvas
                ref={dryCanvasRef}
                data-board-ink-dry=""
                className="pointer-events-none absolute inset-0 z-[26] h-full w-full"
              />
              <canvas
                ref={wetCanvasRef}
                data-board-ink-wet=""
                className="pointer-events-none absolute inset-0 z-[27] h-full w-full"
              />

              {/* Expanded-mode lasso overlay */}
              {lassoPoints.length > 1 ? (
                <svg className="canvas-hide-on-capture pointer-events-none absolute inset-0 z-[28] h-full w-full" viewBox={`0 0 ${CARD_INK_NORM_SCALE} ${CARD_INK_NORM_SCALE}`} preserveAspectRatio="none">
                  <polygon
                    points={lassoPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                    fill="rgba(14, 165, 233, 0.10)"
                    stroke="#0284c7"
                    strokeWidth={3}
                    strokeDasharray="10 8"
                  />
                </svg>
              ) : null}

              {liveLassoBox ? (
                <div
                  data-lasso-box="true"
                  style={{
                    left: `${(liveLassoBox.minX / CARD_INK_NORM_SCALE) * 100}%`,
                    top: `${(liveLassoBox.minY / CARD_INK_NORM_SCALE) * 100}%`,
                    width: `${Math.max(3, ((liveLassoBox.maxX - liveLassoBox.minX) / CARD_INK_NORM_SCALE) * 100)}%`,
                    height: `${Math.max(3, ((liveLassoBox.maxY - liveLassoBox.minY) / CARD_INK_NORM_SCALE) * 100)}%`,
                  }}
                  onPointerDown={startLassoSelectionMove}
                  className="canvas-hide-on-capture absolute z-[29] cursor-move rounded-lg border-2 border-dashed border-sky-500/85 bg-sky-500/[0.04]"
                >
                  <div
                    data-lasso-toolbar="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute -top-9 left-0 flex items-center gap-1 whitespace-nowrap rounded-lg border border-border/75 bg-background/96 px-1.5 py-1 text-[11px] text-foreground shadow-xl backdrop-blur-md"
                  >
                    <button
                      type="button"
                  onClick={() => void handleSendLassoRegionToAi('', false)}
                      className="inline-flex h-6 items-center gap-1 rounded-md bg-foreground px-2 text-[10.5px] font-medium text-background"
                    >
                      <Sparkles className="h-3 w-3" />
                  <span>{t('canvas:board.quoteToChat')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteSelection}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-destructive hover:bg-destructive/10"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* 6. Free-board Dual-layer GPU-accelerated vector Ink Canvases (mounted when not in expanded card mode) */}
        {!expandedNode ? (
          <>
            <canvas
              ref={dryCanvasRef}
              data-board-ink-dry=""
              className="pointer-events-none absolute inset-0 z-[26] h-full w-full"
            />
            <canvas
              ref={wetCanvasRef}
              data-board-ink-wet=""
              className="pointer-events-none absolute inset-0 z-[27] h-full w-full"
            />
          </>
        ) : null}

        {/* Real-size eraser cursor ring (only in partial-brush mode; stroke mode uses crisp swipe trail) */}
        {toolMode === 'eraser' && eraserMode === 'brush' && eraserCursorShown ? (
          <div
            ref={eraserCursorRef}
            data-eraser-cursor="true"
            className="canvas-hide-on-capture pointer-events-none absolute z-[39] -translate-x-1/2 -translate-y-1/2 rounded-full border border-foreground/75 bg-background/15"
            style={{
              left: eraserCursorPosRef.current.x,
              top: eraserCursorPosRef.current.y,
              width: Math.max(10, eraserSize * 2),
              height: Math.max(10, eraserSize * 2),
            }}
          />
        ) : null}

        {/* Empty board guidance (contrasted against actual paper/theme surface) */}
        {nodes.length === 0 && strokes.length === 0 && (payload.pages?.length ?? 0) === 0 ? (
          <div
            style={{ color: resolvedForeground }}
            className="canvas-hide-on-capture pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-6 text-center"
          >
            <div className="text-[13px] font-medium opacity-90">{t('canvas:board.emptyTitle', '空白画板')}</div>
            <p className="max-w-[320px] text-[11.5px] leading-relaxed opacity-60">
              {t('canvas:board.emptyHint', '拖入或粘贴图片、按 P 书写、按 L 圈选提问；中键或双指平移缩放。')}
            </p>
          </div>
        ) : null}

        {/* Quiet transient status overlay (hidden in default idle state) */}
        <BoardTopStatusOverlay
          filePath={payload.filePath}
          saveState={saveState}
          canvasPromptPending={canvasPromptPending}
          isDarkSurface={isDarkSurface}
          tone={bgConfig.tone}
        />

        {/* Draggable & collapsible floating tool dock */}
        <BoardFloatingHud
          surfaceId={surface.id}
          isDarkSurface={isDarkSurface}
          toolMode={toolMode}
          spacePressed={spacePressed}
          onToolModeChange={setToolMode}
          inkBrush={inkBrush}
          onInkBrushChange={setInkBrush}
          stabilizeLevel={stabilizeLevel}
          onStabilizeLevelChange={setStabilizeLevel}
          rawInputMode={rawInputMode}
          onRawInputModeChange={setRawInputMode}
          highlighterStraight={highlighterStraight}
          onHighlighterStraightChange={setHighlighterStraight}
          shapeDashed={shapeDashed}
          onShapeDashedChange={setShapeDashed}
          scribbleErase={scribbleErase}
          onScribbleEraseChange={setScribbleErase}
          inkColor={inkColor}
          onInkColorChange={setInkColor}
          inkSize={inkSize}
          onInkSizeChange={setInkSize}
          highlighterColor={highlighterColor}
          onHighlighterColorChange={setHighlighterColor}
          highlighterSize={highlighterSize}
          onHighlighterSizeChange={setHighlighterSize}
          eraserMode={eraserMode}
          onEraserModeChange={setEraserMode}
          eraserSize={eraserSize}
          onEraserSizeChange={setEraserSize}
          allowEraseAi={allowEraseAi}
          onAllowEraseAiChange={setAllowEraseAi}
          penOnlyDraw={penOnlyDraw}
          onPenOnlyDrawChange={setPenOnlyDraw}
          pressureStatus={pressureStatus}
          background={payload.background}
          onBackgroundChange={(bg: CanvasBoardBackground) => {
            updateSurface(surface.id, { background: bg })
          }}
          userStrokeCount={userStrokeCount}
          aiStrokeCount={aiStrokeCount}
          hasBoardContent={strokes.length > 0 || nodes.length > 0 || (payload.pages?.length ?? 0) > 0}
          showAiLayer={showAiLayer}
          onToggleAiLayer={() => setShowAiLayer((v) => !v)}
          onClearUserStrokes={handleClearUserStrokes}
          onClearAiStrokes={handleClearAiStrokes}
          onClearBoard={expandedNode ? undefined : handleClearBoardAll}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={handleUndo}
          onRedo={handleRedo}
          overlapCount={overlapCount}
          selectedCount={selectedIds.length + selectedPageIds.length + selectedStrokeIds.length}
          zoom={zoom}
          filePath={payload.filePath}
          saveState={saveState}
          onPickMedia={() => void pickMediaFiles()}
          onAddNote={() => addNoteCard()}
          onAddTable={() => addNoteCard(true)}
          onAutoLayout={() => {
            pushHistory()
            updateSurface(surface.id, { autoLayout: groupNodes.length > 0 ? 'storyboard' : 'grid' })
          }}
          onZoomOut={() => {
            userAdjustedViewportRef.current = true
            setZoom((z) => clampZoom(z - ZOOM_STEP))
          }}
          onZoomIn={() => {
            userAdjustedViewportRef.current = true
            setZoom((z) => clampZoom(z + ZOOM_STEP))
          }}
          onFitView={() => {
            userAdjustedViewportRef.current = false
            fitBounds(nodes, true)
          }}
          onReset100={() => {
            userAdjustedViewportRef.current = true
            setZoom(1)
            setPan({ x: 32, y: 32 })
          }}
          onQuoteBoard={() => {
            if (lassoSelectionBounds) void handleSendLassoRegionToAi('', false)
            else if (nodes.some(node => node.type === 'audio' || node.type === 'video')) quoteBoardContext()
            else if (strokes.length || nodes.length) void handleSendCurrentPageToAi('', false)
            else quoteBoardContext()
          }}
          onSendCurrentPageToAi={handleSendCurrentPageToAi}
          onExportPng={() => void handleExportPng()}
          onExportSvg={handleExportSvg}
          onSaveAsFile={() => void handleSaveAsFile()}
        />

        {/* Drag-and-drop overlay */}
        {dragFileOver ? (
          <div className="canvas-hide-on-capture pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-foreground/35 bg-[var(--bg-base)]/85 backdrop-blur-sm">
            <Upload className="h-6 w-6 text-foreground/75" />
            <div className="text-[12.5px] font-medium text-foreground">{t('canvas:board.dropFiles')}</div>
            <div className="text-[11px] text-foreground-secondary">{t('canvas:board.dropFilesHint')}</div>
          </div>
        ) : null}
      </div>

      <BoardImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  )
}
