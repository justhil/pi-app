import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { boardCardTitle } from './board-card-title'
import { ArrowLeft, Maximize2 } from '@renderer/components/icons'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import { MermaidBlock } from '@renderer/features/timeline/mermaid-block'
import { useCanvasQuoteTarget } from '@renderer/features/composer/workbench-reference'
import { sanitizeHtml } from '@renderer/lib/sanitize'
import { cn } from '@renderer/lib/utils'
import type {
  CanvasBoardNode, CanvasBoardPageFrame, CanvasBoardPayload, CanvasBoardViewportState, CanvasSurface,
} from '@shared/canvas-types'
import { computeBoardBounds, computeEdgeGeometry, nodeRect } from './board-layout'
import { CardAttachedInkOverlay, CompareImageNodeBody } from './board-rich-nodes'
import { historyPosition } from './canvas-window-view'
import { CanvasViewport } from './canvas-viewport'
import { buildBoardBackgroundStyle, drawInkStrokeToContext } from './ink-engine'
import { LinkedMediaStatus } from './linked-media-status'
import { CanvasAudioPlayer, CanvasVideoPlayer, useCanvasMediaUrl } from './media-playback'
import { reviewFrameStyle } from './review/review-frame'
import { useBoardTheme } from './use-board-theme'
import { useCanvasFileSync } from './use-canvas-file-sync'

const ReviewView = lazy(() => import('./review/review-view'))
type Bounds = NonNullable<ReturnType<typeof computeBoardBounds>>

function HistoryImage({ node, expanded }: { node: CanvasBoardNode; expanded: boolean }) {
  const { t } = useTranslation()
  const media = useCanvasMediaUrl(node)
  if (media.loading) return null
  if (!media.url || media.error) return <LinkedMediaStatus state="missing" />
  const image = <img src={media.url} alt={node.alt || node.title || t('canvas:library.readOnly')}
    draggable={false} className={expanded ? 'max-w-none' : 'size-full object-contain'} />
  return expanded ? <CanvasViewport className="size-full">{image}</CanvasViewport> : image
}

function HistoryPage({ page }: { page: CanvasBoardPageFrame }) {
  const background = useCanvasFileSync({ filePath: page.linkedState ? undefined : page.backgroundFilePath, mode: 'image' })
  return <div className="absolute rounded-lg border border-border/70 bg-[var(--bg-base)]"
    data-history-page={page.id} style={{ left: page.x, top: page.y, width: page.w, height: page.h }}>
    <div className="absolute -top-6 text-xs text-foreground-secondary">{page.title || 'P' + (page.index + 1)}</div>
    {page.linkedState || background.error
      ? <LinkedMediaStatus state={page.linkedState ?? 'missing'} filePath={page.backgroundFilePath} />
      : background.dataUrl && <img src={background.dataUrl} alt={page.title ?? ''} draggable={false}
          className={cn('size-full object-contain', page.invertInDark && 'dark:invert')} />}
  </div>
}

function HistoryInk({ board, bounds, color, dark }: {
  board: CanvasBoardPayload; bounds: Bounds; color: string; dark: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { minX, minY, width, height } = bounds
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !board.strokes?.length) return
    const factor = Math.min(2, 4096 / Math.max(width, height, 1))
    canvas.width = Math.max(1, Math.ceil(width * factor))
    canvas.height = Math.max(1, Math.ceil(height * factor))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(factor, 0, 0, factor, -minX * factor, -minY * factor)
    for (const stroke of board.strokes) {
      if (board.hideGradingLayer && (stroke.author === 'ai' || stroke.layer === 'grading')) continue
      drawInkStrokeToContext(ctx, stroke, color, undefined, { isDarkSurface: dark })
    }
    return () => { canvas.width = canvas.height = 0 }
  }, [board, color, dark, height, width, minX, minY])
  return board.strokes?.length ? <canvas ref={ref} data-history-ink=""
    className="pointer-events-none absolute inset-0 size-full" /> : null
}

interface CardProps {
  node: CanvasBoardNode
  surface: CanvasSurface
  expanded: boolean
  covered?: boolean
}

/** Static content and local navigation only. Never mount a prototype, live capture or device controller here. */
function HistoryBody({ node, surface, expanded, covered }: CardProps) {
  const { t } = useTranslation()
  if (node.linkedState) return <LinkedMediaStatus state={node.linkedState}
    filePath={node.filePath} compareFilePath={node.compareFilePath} trustScope={node.trustScope ?? (surface.source === 'user' ? 'user' : 'ai')} />
  if (node.type === 'review-view') {
    return <Suspense fallback={null}><ReviewView history expanded={expanded} covered={covered}
      node={node} surface={surface} /></Suspense>
  }
  if (covered) return null
  if (node.type === 'device-stream' || node.type === 'delegation-tree') {
    return <div className="grid h-full place-items-center text-xs text-foreground-secondary">{t('canvas:library.liveUnavailable')}</div>
  }
  if ([node.src, node.compareSrc].some(url => url && !url.startsWith('data:'))) {
    return <LinkedMediaStatus state="unverified" />
  }
  const trustScope = node.trustScope ?? surface.source
  const media = { filePath: node.filePath, src: node.src, trustScope, title: node.title,
    caption: node.caption, markers: node.markers, compact: !expanded }
  if (node.type === 'audio') return <CanvasAudioPlayer {...media} />
  if (node.type === 'video') return <CanvasVideoPlayer {...media} />
  if (node.type === 'image') {
    if (node.imageMode === 'compare' || node.compareSrc || node.compareFilePath) {
      return <CompareImageNodeBody node={node} trustScope={trustScope} />
    }
    return <HistoryImage node={node} expanded={expanded} />
  }
  if (node.type === 'html' || node.type === 'ui-block') {
    const source = node.htmlPayload?.code || node.htmlPayload?.html || node.uiBlockPayload?.raw ||
      JSON.stringify(node.htmlPayload ?? node.uiBlockPayload, null, 2)
    return <div data-canvas-scrollable="true" className="h-full select-text overflow-auto overscroll-contain p-3">
      <p className="mb-2 text-[11px] text-foreground-secondary">{t('canvas:library.sourceOnly')}</p>
      <pre className="whitespace-pre-wrap break-words text-xs">{source}</pre>
    </div>
  }
  if (node.type === 'diagram') {
    return node.diagramFormat === 'svg'
      ? <div className="size-full [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: sanitizeHtml(node.code || '') }} />
      : <MermaidBlock code={node.code || ''} streaming={false} />
  }
  return <div data-canvas-scrollable="true" data-history-note={node.id}
    className="h-full cursor-text select-text overflow-auto overscroll-contain px-3 py-2 text-xs">
    <MarkdownView>{node.markdown || node.caption || ''}</MarkdownView>
  </div>
}

function HistoryCard({ onToggle, foreground, ...props }: CardProps & { onToggle: () => void; foreground: string }) {
  const { t } = useTranslation()
  const { node, expanded, surface } = props
  const title = boardCardTitle(node)
  const label = expanded ? t('canvas:board.collapseCard') : t('canvas:board.expandNamed', { title })
  const r = nodeRect(node)
  const Icon = expanded ? ArrowLeft : Maximize2
  return <div data-history-card={node.id} className={cn('absolute flex min-h-0 flex-col overflow-hidden bg-background',
    expanded ? 'inset-0' : 'rounded-xl border border-border/70')}
    style={{ containerType: 'size', ...(!expanded && { left: r.x, top: r.y, width: r.w, height: r.h }) }}>
    <div className={cn('flex shrink-0 items-center gap-2 border-b border-border/60 bg-[var(--bg-1)] px-2 text-xs font-medium',
      expanded ? 'h-8' : 'h-7')} onDoubleClick={onToggle}>
      <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
      <button type="button" title={label} aria-label={label} onClick={onToggle} data-history-expand=""
        className="inline-flex h-6 items-center gap-1 rounded px-1 hover:bg-[var(--bg-hover)]">
        <Icon className="size-3.5" />{expanded && label}
      </button>
    </div>
    <div className="relative min-h-0 flex-1 cursor-auto overflow-hidden" data-card-body=""
      style={reviewFrameStyle(node, expanded)}>
      <HistoryBody {...props} />
      <CardAttachedInkOverlay strokes={node.strokes} resolvedForeground={foreground}
        showAiLayer={!(surface.payload as CanvasBoardPayload).hideGradingLayer} />
    </div>
  </div>
}

function initialViewport(surface: CanvasSurface, bounds: Bounds) {
  if (surface.interactionState?.manualViewport !== true) return {}
  const previous = surface.interactionState.viewport as CanvasBoardViewportState | undefined
  if (!previous || !(previous.zoom > 0) || !previous.stageWidth || !previous.stageHeight) return {}
  const scale = previous.zoom
  const x = previous.panX + (bounds.minX + bounds.width / 2) * scale - previous.stageWidth / 2
  const y = previous.panY + (bounds.minY + bounds.height / 2) * scale - previous.stageHeight / 2
  return Number.isFinite(x + y) ? { initial: { x, y, scale } } : {}
}

export function CanvasHistorySurface({ surface }: { surface: CanvasSurface }) {
  const board = surface.payload as CanvasBoardPayload
  const { resolvedForeground, isDarkSurface } = useBoardTheme(board.background)
  const root = useRef<HTMLDivElement>(null)
  const [position] = useState(() => historyPosition(surface.id))
  const [expandedId, expand] = useState(position.expandedNodeId === undefined ? board.expandedNodeId : position.expandedNodeId)
  const [mark, setMark] = useState<{ minX: number; minY: number; maxX: number; maxY: number }>()
  const rememberFrame = useCallback((frame?: typeof position.frame) => { position.frame = frame }, [position])
  useLayoutEffect(() => {
    position.expandedNodeId = expandedId
  }, [position, expandedId])
  const toggle = (id: string | null) => {
    expand(id)
    root.current?.focus({ preventScroll: true })
  }
  const target = useCanvasQuoteTarget(s => s.target?.surfaceId === surface.id ? s.target : null)
  const nodes = useMemo(() => new Map(board.nodes.map(node => [node.id, node])), [board])
  const bounds = useMemo(() => {
    const box = computeBoardBounds(board.nodes, board.pages, board.strokes)
    const x = box?.minX ?? 0, y = box?.minY ?? 0
    const width = Math.max(1, box?.width ?? 480), height = Math.max(1, box?.height ?? 320)
    return { minX: x - 16, minY: y - 24, width: width + 32, height: height + 40, maxX: x + width + 16, maxY: y + height + 16 }
  }, [board])
  const [restore] = useState(() => position.frame ? { initial: position.frame } : initialViewport(surface, bounds))
  const focus = useMemo(() => mark && ({
    x: (mark.minX + mark.maxX) / 2 - bounds.minX - bounds.width / 2,
    y: (mark.minY + mark.maxY) / 2 - bounds.minY - bounds.height / 2,
    w: mark.maxX - mark.minX, h: mark.maxY - mark.minY,
  }), [bounds, mark])
  const expanded = expandedId && nodes.get(expandedId)
  const background = buildBoardBackgroundStyle(board.background, { x: -bounds.minX, y: -bounds.minY }, 1)
  useEffect(() => {
    if (!target) return
    toggle(target.expandedNodeId ?? null)
    setMark(target.expandedNodeId ? undefined : target.region)
    if (!target.review) useCanvasQuoteTarget.setState({ target: null })
  }, [target])
  return <div ref={root} className="relative flex size-full overflow-hidden outline-none" data-canvas-history-surface={surface.id}
    onPointerDownCapture={() => { if (mark) setMark(undefined) }}
    data-board-stage="" tabIndex={-1} onKeyDown={event => {
      if (event.key === 'Escape' && expanded) {
        event.stopPropagation()
        toggle(null)
      }
    }}>
    <CanvasViewport className={cn('size-full', expanded && 'invisible')} board={{ ...restore, onChange: rememberFrame, focus }} resetKey={surface.id}>
      <div className={cn('relative shrink-0', background.surfaceClass)}
        style={{ width: bounds.width, height: bounds.height, ...background.style }}>
        <div className="absolute" style={{ left: -bounds.minX, top: -bounds.minY }}>
          {board.pages?.map(page => <HistoryPage key={page.id} page={page} />)}
          <svg className="pointer-events-none absolute overflow-visible" width="1" height="1">
            {board.edges?.map(edge => {
              const start = nodes.get(edge.from), end = nodes.get(edge.to)
              if (!start || !end) return null
              const geometry = computeEdgeGeometry(start, end, edge.fromSide, edge.toSide)
              return <g key={edge.id}><path d={geometry.path} fill="none" stroke="currentColor" strokeWidth="2"
                opacity=".55" strokeDasharray={edge.style === 'dashed' ? '6 6' : undefined} />
                {edge.label && <text x={geometry.labelX} y={geometry.labelY} fontSize="12" fill="currentColor">{edge.label}</text>}
              </g>
            })}
          </svg>
          {board.nodes.map(node => <HistoryCard key={node.id} surface={surface} node={node} foreground={resolvedForeground}
            expanded={false} covered={!!expanded} onToggle={() => toggle(node.id)} />)}
        </div>
        <HistoryInk board={board} color={resolvedForeground} dark={isDarkSurface} bounds={bounds} />
        {mark && <div data-history-region="" aria-hidden
          className="pointer-events-none absolute rounded border-2 border-[var(--brand)] bg-[color-mix(in_srgb,var(--brand)_8%,transparent)]"
          style={{ left: mark.minX - bounds.minX, top: mark.minY - bounds.minY, width: mark.maxX - mark.minX, height: mark.maxY - mark.minY }} />}
      </div>
    </CanvasViewport>
    {expanded && <HistoryCard key={expanded.id} surface={surface} node={expanded} foreground={resolvedForeground}
      expanded onToggle={() => toggle(null)} />}
  </div>
}
