import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  CanvasBoardNode,
  CanvasDelegationPayload,
  CanvasDevicePayload,
  CanvasDiagramPayload,
  CanvasHtmlPayload,
  CanvasInkStroke,
  CanvasSurface,
  CanvasUiBlockPayload,
} from '@shared/canvas-types'
import { Maximize2 } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { drawInkStrokeToContext } from './ink-engine'
import { useCanvasMediaUrl } from './media-playback'
import { SandboxHtmlSurface } from './surfaces/sandbox-html-surface'
import { UiBlockSurface, DiagramSurface } from './surfaces/ui-block-surface'
import { DeviceStreamSurface } from './surfaces/device-stream-surface'
import { DelegationTreeSurface } from './surfaces/delegation-tree-surface'

/** Virtual normalized coordinate scale (0..1000) for card-attached strokes (`node.strokes`). */
export const CARD_INK_NORM_SCALE = 1000

/**
 * Renders `node.strokes` (stored in 0..1000 normalized card coordinates) smoothly scaled onto
 * the card's current pixel dimensions `(width, height)` on the free spatial board.
 */
export function CardAttachedInkOverlay({
  strokes,
  showAiLayer,
  resolvedForeground,
}: {
  strokes?: readonly CanvasInkStroke[]
  showAiLayer: boolean
  resolvedForeground: string
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [box, setBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 })

  useEffect(() => {
    const el = hostRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setBox({ w: r.width, h: r.height })
    }
    measure()
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))) return
    const w = Math.max(1, Math.round(box.w || canvas.clientWidth || 300))
    const h = Math.max(1, Math.round(box.h || canvas.clientHeight || 200))
    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
    const tw = Math.round(w * dpr)
    const th = Math.round(h * dpr)
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw
      canvas.height = th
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
    ctx.clearRect(0, 0, tw, th)
    if (!strokes || strokes.length === 0) return

    const sx = (w / CARD_INK_NORM_SCALE) * dpr
    const sy = (h / CARD_INK_NORM_SCALE) * dpr
    ctx.setTransform(sx, 0, 0, sy, 0, 0)
    for (const s of strokes) {
      if (!showAiLayer && s.author === 'ai') continue
      drawInkStrokeToContext(ctx, s, resolvedForeground)
    }
  }, [box.h, box.w, resolvedForeground, showAiLayer, strokes])

  if (!strokes || strokes.length === 0) return null

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0 z-[15] overflow-hidden">
      <canvas ref={canvasRef} className="h-full w-full" />
    </div>
  )
}

/** Interactive Before/After comparison slider inside an `image` card (`imageMode === 'compare'`). */
export function CompareImageNodeBody({
  node,
  trustScope,
}: {
  node: CanvasBoardNode
  trustScope: 'user' | 'ai'
}) {
  const { t } = useTranslation()
  const leftMedia = useCanvasMediaUrl({
    filePath: node.filePath,
    src: node.src,
    trustScope: node.trustScope ?? trustScope,
  })
  const rightMedia = useCanvasMediaUrl({
    filePath: node.compareFilePath,
    src: node.compareSrc,
    trustScope: node.trustScope ?? trustScope,
  })
  const hostRef = useRef<HTMLDivElement>(null)
  const [split, setSplit] = useState(50)
  const [dragging, setDragging] = useState(false)

  const leftLabel = node.leftLabel || t('canvas:image.before')
  const rightLabel = node.rightLabel || t('canvas:image.after')

  const updateFromClientX = (clientX: number) => {
    const rect = hostRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setSplit(Math.min(100, Math.max(0, Math.round(pct * 10) / 10)))
  }

  if (!leftMedia.url || !rightMedia.url) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-[11.5px] text-foreground-secondary">
        {t('canvas:board.loadingCompare', '加载对比图中…')}
      </div>
    )
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[var(--bg-1)]/45 p-2.5"
      onPointerDown={(e) => {
        if (e.button === 0 && !e.ctrlKey) e.stopPropagation()
      }}
    >
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        <div
          ref={hostRef}
          onPointerDown={(e) => {
            if (e.button !== 0 || e.ctrlKey) return
            e.stopPropagation()
            e.currentTarget.setPointerCapture?.(e.pointerId)
            setDragging(true)
            updateFromClientX(e.clientX)
          }}
          onPointerMove={(e) => {
            if (dragging) updateFromClientX(e.clientX)
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          className="relative max-h-full max-w-full cursor-ew-resize select-none overflow-hidden rounded-lg border border-border/55 bg-[var(--bg-1)] shadow-sm"
        >
          <img
            src={rightMedia.url}
            alt={rightLabel}
            draggable={false}
            className="block max-h-full max-w-full object-contain"
          />
          <div
            style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
            className="pointer-events-none absolute inset-0"
          >
            <img
              src={leftMedia.url}
              alt={leftLabel}
              draggable={false}
              className="block h-full w-full object-contain"
            />
          </div>
          <div
            style={{ left: `${split}%` }}
            className="pointer-events-none absolute inset-y-0 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_6px_rgba(0,0,0,0.55)]"
          >
            <div className="absolute left-1/2 top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-black/20 bg-white text-[10px] font-bold text-black shadow">
              ↔
            </div>
          </div>
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">
            {leftLabel}
          </span>
          <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">
            {rightLabel}
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * Renders rich specialist node types (`html`, `ui-block`, `device-stream`, `delegation-tree`, and expanded `diagram`)
 * with smart pointer-event gating so iframe/ADB screens never swallow pan, stylus drawing, or lasso selection!
 */
export function RichBoardNodeBody({
  parentSurface,
  node,
  expanded,
  interactiveUnlocked,
  blockInternalPointer,
  onUnlockInteractive,
  onExpand,
}: {
  parentSurface: CanvasSurface
  node: CanvasBoardNode
  expanded: boolean
  interactiveUnlocked: boolean
  /** True when user is actively in Pen / Highlighter / Shape / Eraser / Lasso / Hand / Space-pan mode. */
  blockInternalPointer: boolean
  onUnlockInteractive: () => void
  onExpand: () => void
}) {
  const { t } = useTranslation()
  const virtualSurface = useMemo<CanvasSurface>(() => {
    const base = {
      id: `${parentSurface.id}::${node.id}`,
      title: node.title || parentSurface.title,
      subtitle: node.caption,
      source: parentSurface.source,
      sessionFile: parentSurface.sessionFile,
      createdAt: parentSurface.createdAt,
      updatedAt: parentSurface.updatedAt,
    }
    if (node.type === 'html') {
      const hp: CanvasHtmlPayload = {
        ...(node.htmlPayload ?? {}),
        ...(node.filePath && !node.htmlPayload?.filePath ? { filePath: node.filePath } : {}),
        ...(node.watch !== undefined && node.htmlPayload?.watch === undefined ? { watch: node.watch } : {}),
      }
      return { ...base, kind: 'html', payload: hp }
    }
    if (node.type === 'ui-block') {
      const up: CanvasUiBlockPayload = node.uiBlockPayload ?? { component: 'card', props: {} }
      return { ...base, kind: 'ui-block', payload: up }
    }
    if (node.type === 'device-stream') {
      const dp: CanvasDevicePayload = node.devicePayload ?? {
        deviceName: node.title || 'Android',
        serial: '',
        platform: 'android',
        resolution: { width: 1080, height: 2400 },
        streamMode: 'manual',
        status: 'disconnected',
      }
      return { ...base, kind: 'device-stream', payload: dp }
    }
    if (node.type === 'delegation-tree') {
      const del: CanvasDelegationPayload = node.delegationPayload ?? { source: 'live' }
      return { ...base, kind: 'delegation-tree', payload: del }
    }
    const diag: CanvasDiagramPayload = {
      format: node.diagramFormat === 'svg' ? 'svg' : 'mermaid',
      code: node.code,
      filePath: node.filePath,
      watch: node.watch,
      caption: node.caption,
    }
    return { ...base, kind: 'diagram', payload: diag }
  }, [node, parentSurface])

  const needsShieldInCardMode =
    !expanded && !interactiveUnlocked && (node.type === 'html' || node.type === 'device-stream')

  const disableInnerPointer = blockInternalPointer || needsShieldInCardMode

  return (
    <div
      data-canvas-scrollable="true"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
      onPointerDown={(e) => {
        if (!blockInternalPointer && !needsShieldInCardMode && e.button === 0 && !e.ctrlKey) {
          e.stopPropagation()
        }
      }}
    >
      <div className={cn('flex h-full min-h-0 w-full flex-col', disableInnerPointer && 'pointer-events-none')}>
        {node.type === 'html' ? (
          <SandboxHtmlSurface surface={virtualSurface} />
        ) : node.type === 'ui-block' ? (
          <UiBlockSurface surface={virtualSurface} />
        ) : node.type === 'device-stream' ? (
          <DeviceStreamSurface surface={virtualSurface} />
        ) : node.type === 'delegation-tree' ? (
          <DelegationTreeSurface surface={virtualSurface} />
        ) : (
          <DiagramSurface surface={virtualSurface} />
        )}
      </div>

      {/* Smart shield in free-board mode so iframes & ADB screens never hijack drag/pan until explicitly interacted with */}
      {needsShieldInCardMode && !blockInternalPointer ? (
        <div
          data-card-interactive-shield={node.id}
          onDoubleClick={(e) => {
            e.stopPropagation()
            onUnlockInteractive()
          }}
          className="canvas-hide-on-capture group/shield absolute inset-0 z-10 flex items-end justify-center bg-transparent pb-3"
        >
          <div className="pointer-events-auto flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/92 px-2.5 py-1 text-[11px] text-foreground opacity-0 shadow-md backdrop-blur-md transition-opacity group-hover/shield:opacity-100">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onUnlockInteractive()
              }}
              className="font-medium hover:underline"
            >
              {t('canvas:board.unlockInteractive', '点击操作内部')}
            </button>
            <span className="text-border">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onExpand()
              }}
              className="inline-flex items-center gap-1 text-foreground-secondary hover:text-foreground"
            >
              <Maximize2 className="h-3 w-3" />
              <span>{t('canvas:board.expandFill', '展开铺满')}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
