import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import type {
  CanvasBoardBackground,
  CanvasBoardBackgroundPattern,
  CanvasBoardPaperTone,
  CanvasInkBrush,
  CanvasInkTool,
} from '@shared/canvas-types'
import { STABILIZE_PRESETS, type StabilizeLevel } from '@shared/canvas-stroke-engine'
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Circle,
  Columns2,
  CloudDownload,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  MessageSquarePlus,
  Minus,
  Palette,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Undo2,
  X,
} from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  ERASER_SIZE_PRESETS,
  HIGHLIGHTER_COLOR_PRESETS,
  HIGHLIGHTER_SIZE_PRESETS,
  INK_COLOR_PRESETS,
  INK_SIZE_PRESETS,
} from './ink-engine'
import { useCanvasStore } from './canvas-store'
import { abortActiveAiRunFromCanvas, isCanvasPopoutWindowMode } from './canvas-bridge'

export type BoardToolId =
  | 'select'
  | 'pan'
  | 'lasso'
  | 'pen'
  | 'highlighter'
  | 'laser'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'eraser'

export function isInkDrawingTool(tool: BoardToolId): tool is CanvasInkTool | 'laser' {
  return (
    tool === 'pen' ||
    tool === 'highlighter' ||
    tool === 'laser' ||
    tool === 'line' ||
    tool === 'arrow' ||
    tool === 'rect' ||
    tool === 'ellipse'
  )
}

export function isInkInteractiveTool(tool: BoardToolId): boolean {
  return isInkDrawingTool(tool) || tool === 'eraser' || tool === 'lasso'
}

export function SelectPointerGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M3.2 2.4L12.6 8.1L8.3 9.1L6.6 13.4L3.2 2.4Z" />
    </svg>
  )
}

export function PanHandGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M5.5 8.5V4.2a.8.8 0 0 1 1.6 0V7.2M7.1 7.2V3.3a.8.8 0 0 1 1.6 0V7.2M8.7 7.2V4a.8.8 0 0 1 1.6 0V7.5M10.3 7.5V5.3a.8.8 0 0 1 1.6 0V9.7a3.8 3.8 0 0 1-3.8 3.8H7.2a3.3 3.3 0 0 1-2.8-1.6L2.9 9.5a.85.85 0 0 1 1.3-1.1L5.5 9.6" />
    </svg>
  )
}

function LassoGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M4.2 10.6C2.3 9.3 2 6.4 3.9 4.5c2-2 6.2-2.2 8.4-.2 2.1 1.9 1.6 5.3-.9 6.6-1.9 1-4.5.9-6.3.1" strokeDasharray="2.3 1.7" />
      <circle cx="5.2" cy="11.6" r="1.4" />
      <path d="M4.5 12.8L3.4 14.3" />
    </svg>
  )
}

function HighlighterGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M9.8 2.6l3.6 3.6-6.2 6.2-3.8.6.6-3.8 5.8-6.6z" />
      <path d="M2.5 13.8h11" opacity="0.55" />
    </svg>
  )
}

function EraserGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M8.8 3.2l4 4-5.4 5.4H4.2L2.4 10.8 8.8 3.2z" />
      <path d="M5.7 6.8l3.7 3.7" />
      <path d="M7.4 12.6h6.2" />
    </svg>
  )
}

function RedoGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M10.5 4.2L13.5 7.2L10.5 10.2" />
      <path d="M13.2 7.2H6.5a3.4 3.4 0 1 0 0 6.8h2" />
    </svg>
  )
}

function LineGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className={className} aria-hidden>
      <path d="M3 13L13 3" />
    </svg>
  )
}

function StylusOnlyGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M11.6 2.4l2 2-7.4 7.4-2.8.8.8-2.8 7.4-7.4z" />
      <path d="M2.5 13.5h4.2" opacity="0.7" />
    </svg>
  )
}

function LaserPointerGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <circle cx="11.2" cy="4.8" r="2.1" />
      <path d="M11.2 1.5v1.1M14.5 4.8h-1.1M13.5 2.5l-.8.8M3 13l6.5-6.5" />
    </svg>
  )
}

function DragGripGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 10 16" fill="currentColor" className={className} aria-hidden>
      <circle cx="3" cy="3.5" r="1.1" />
      <circle cx="7" cy="3.5" r="1.1" />
      <circle cx="3" cy="8" r="1.1" />
      <circle cx="7" cy="8" r="1.1" />
      <circle cx="3" cy="12.5" r="1.1" />
      <circle cx="7" cy="12.5" r="1.1" />
    </svg>
  )
}

const PEN_BRUSH_OPTIONS: readonly { id: Exclude<CanvasInkBrush, 'laser'>; label: string; hint: string }[] = [
  { id: 'gel', label: '压感', hint: '标准压感笔' },
  { id: 'fountain', label: '斜尖', hint: '35° 扁尖书法笔' },
  { id: 'speed', label: '走珠', hint: '速度变细走珠笔' },
  { id: 'taper', label: '毛笔', hint: '起笔饱满、收笔出锋' },
  { id: 'fineliner', label: '针管', hint: '恒定线宽制图笔' },
  { id: 'dashed', label: '虚线', hint: '虚线辅助线笔' },
]

function PaperPatternGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" className={className} aria-hidden>
      <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2" />
      <path d="M2.2 6.2h11.6M2.2 10h11.6M6.2 2.2v11.6M10 2.2v11.6" opacity="0.55" />
    </svg>
  )
}

const ASK_QUICK_PRESETS = [
  {
    id: 'grade',
    label: '检查推导',
    prompt:
      '逐行检查画板上的手写推导与解答：正确步骤用红笔打勾（upsertStrokes, author: "ai", layer: "grading", color: "#e11d48"），错误步骤圈出并在空白处（避开 inkRegions）添加解析便签。',
  },
  {
    id: 'hint',
    label: '思路提示',
    prompt:
      '查看当前题目与我的推导进度，给出下一步思路提示，不要直接给最终答案；必要时用 canvas_update 在空白处添加简短提示便签。',
  },
  {
    id: 'code',
    label: '生成代码',
    prompt:
      '根据画板上的界面线框草图实现对应代码，并用 canvas_update 在草图右侧放置可预览的 html 或 ui-block 卡片。',
  },
  {
    id: 'diagram',
    label: '转为图表',
    prompt:
      '将画板上的手绘流程或结构草图整理为 Mermaid 或 SVG 图表卡片，用 canvas_update 放在草图右侧。',
  },
] as const

const HUD_POS_STORAGE_KEY = 'pi:canvas-hud-pos-v1'
const HUD_COLLAPSED_STORAGE_KEY = 'pi:canvas-hud-collapsed-v1'

interface HudNormalizedAnchor {
  /** Normalized center X ratio in [0..1] within canvas stage */
  rx: number
  /** Normalized bottom-from-top Y ratio in [0..1] within canvas stage */
  ry: number
}

function loadSavedHudAnchor(): HudNormalizedAnchor | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(HUD_POS_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<HudNormalizedAnchor>
    if (typeof parsed.rx === 'number' && typeof parsed.ry === 'number') {
      return {
        rx: Math.max(0.02, Math.min(0.98, parsed.rx)),
        ry: Math.max(0.02, Math.min(0.98, parsed.ry)),
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

function loadSavedHudCollapsed(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(HUD_COLLAPSED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export interface BoardHudProps {
  surfaceId: string
  toolMode: BoardToolId
  spacePressed: boolean
  onToolModeChange: (tool: BoardToolId) => void

  // Brush, Raw Input & Eraser config
  inkBrush: Exclude<CanvasInkBrush, 'laser'>
  onInkBrushChange: (brush: Exclude<CanvasInkBrush, 'laser'>) => void
  stabilizeLevel: StabilizeLevel
  onStabilizeLevelChange: (level: StabilizeLevel) => void
  rawInputMode: boolean
  onRawInputModeChange: (raw: boolean) => void
  highlighterStraight: boolean
  onHighlighterStraightChange: (straight: boolean) => void
  shapeDashed: boolean
  onShapeDashedChange: (dashed: boolean) => void
  scribbleErase: boolean
  onScribbleEraseChange: (enabled: boolean) => void
  inkColor: string
  onInkColorChange: (color: string) => void
  inkSize: number
  onInkSizeChange: (size: number) => void
  highlighterColor: string
  onHighlighterColorChange: (color: string) => void
  highlighterSize: number
  onHighlighterSizeChange: (size: number) => void
  eraserMode: 'stroke' | 'brush'
  onEraserModeChange: (mode: 'stroke' | 'brush') => void
  eraserSize: number
  onEraserSizeChange: (size: number) => void
  allowEraseAi: boolean
  onAllowEraseAiChange: (allow: boolean) => void
  penOnlyDraw: boolean
  onPenOnlyDrawChange: (v: boolean) => void
  pressureStatus: 'idle' | 'real' | 'simulated'

  // Background
  background?: CanvasBoardBackground
  onBackgroundChange: (bg: CanvasBoardBackground) => void

  // Layers & history
  userStrokeCount: number
  aiStrokeCount: number
  hasBoardContent?: boolean
  showAiLayer: boolean
  onToggleAiLayer: () => void
  onClearUserStrokes: () => void
  onClearAiStrokes: () => void
  onClearBoard?: () => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void

  // Layout, nodes, zoom, export, file
  overlapCount: number
  selectedCount: number
  zoom: number
  filePath?: string
  saveState: 'idle' | 'saving' | 'saved' | 'error'
  onPickMedia: () => void
  onAddNote: () => void
  onAutoLayout: () => void
  onZoomOut: () => void
  onZoomIn: () => void
  onFitView: () => void
  onReset100: () => void
  onQuoteBoard: () => void
  onSendCurrentPageToAi: (instruction: string, sendImmediately: boolean) => Promise<void>
  onExportPng: () => void
  onExportSvg: () => void
  onSaveAsFile: () => void
}

export function BoardFloatingHud(props: BoardHudProps) {
  const { t } = useTranslation()
  const [openDrawer, setOpenDrawer] = useState<'brush' | 'shape' | 'eraser' | 'background' | 'ai' | null>(null)
  const [aiDraft, setAiDraft] = useState('')
  const [sendingAi, setSendingAi] = useState(false)
  const [collapsed, setCollapsed] = useState<boolean>(loadSavedHudCollapsed)
  const [anchor, setAnchor] = useState<HudNormalizedAnchor | null>(loadSavedHudAnchor)
  const [parentSize, setParentSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [barSize, setBarSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })

  const hudRootRef = useRef<HTMLDivElement | null>(null)
  const primaryBarRef = useRef<HTMLDivElement | null>(null)

  const toggleCollapsed = useCallback((next: boolean) => {
    setCollapsed(next)
    if (next) setOpenDrawer(null)
    try {
      window.localStorage.setItem(HUD_COLLAPSED_STORAGE_KEY, next ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [])

  const saveAnchor = useCallback((next: HudNormalizedAnchor | null) => {
    setAnchor(next)
    try {
      if (next) window.localStorage.setItem(HUD_POS_STORAGE_KEY, JSON.stringify(next))
      else window.localStorage.removeItem(HUD_POS_STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }, [])

  // Track stage & full intrinsic dock dimensions so dragging/expanding NEVER clips buttons off-screen
  useEffect(() => {
    const root = hudRootRef.current
    const parent = root?.parentElement
    if (!parent || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const pw = parent.clientWidth
      const ph = parent.clientHeight
      setParentSize({ w: pw, h: ph })
      const bar = primaryBarRef.current
      if (bar) {
        // Measure intrinsic full content width (`scrollWidth`), not a previously shrunk box width
        const fullW = Math.max(bar.offsetWidth, bar.scrollWidth)
        setBarSize({ w: fullW, h: bar.offsetHeight })
      }
    }
    update()
    const raf = window.requestAnimationFrame(update)
    const ro = new ResizeObserver(update)
    ro.observe(parent)
    if (primaryBarRef.current) ro.observe(primaryBarRef.current)
    if (root) ro.observe(root)
    return () => {
      window.cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [collapsed, openDrawer, props.aiStrokeCount, props.overlapCount])

  useEffect(() => {
    if (!openDrawer) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenDrawer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openDrawer])

  const startHudDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const parent = hudRootRef.current?.parentElement
    const bar = primaryBarRef.current
    if (!parent || !bar) return
    e.preventDefault()
    e.stopPropagation()

    const pRect = parent.getBoundingClientRect()
    const bRect = bar.getBoundingClientRect()
    if (pRect.width <= 40 || pRect.height <= 40) return

    const fullBarW = Math.min(Math.max(bRect.width, bar.scrollWidth), Math.max(80, pRect.width - 24))
    const barH = bRect.height || 36
    const grabOffsetX = e.clientX - (bRect.left + fullBarW / 2)
    const grabOffsetY = e.clientY - (bRect.top + barH / 2)
    const margin = 12

    const onMove = (ev: PointerEvent) => {
      const halfW = fullBarW / 2
      const halfH = barH / 2
      let cx = ev.clientX - pRect.left - grabOffsetX
      let cy = ev.clientY - pRect.top - grabOffsetY

      const minX = Math.min(pRect.width / 2, halfW + margin)
      const maxX = Math.max(pRect.width / 2, pRect.width - halfW - margin)
      const minY = Math.min(pRect.height / 2, halfH + margin)
      const maxY = Math.max(pRect.height / 2, pRect.height - halfH - margin)
      cx = Math.max(minX, Math.min(maxX, cx))
      cy = Math.max(minY, Math.min(maxY, cy))

      // Subtle 10px center-X & top/bottom-edge magnetic snap (zero bounce overshoot)
      if (Math.abs(cx - pRect.width / 2) <= 10) cx = pRect.width / 2
      if (Math.abs(cy - maxY) <= 10) cy = maxY
      if (Math.abs(cy - minY) <= 10) cy = minY

      setAnchor({
        rx: Math.max(0.02, Math.min(0.98, cx / pRect.width)),
        ry: Math.max(0.02, Math.min(0.98, cy / pRect.height)),
      })
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setAnchor((latest) => {
        try {
          if (latest) window.localStorage.setItem(HUD_POS_STORAGE_KEY, JSON.stringify(latest))
        } catch {
          /* ignore */
        }
        return latest
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const isShapeActive =
    props.toolMode === 'line' ||
    props.toolMode === 'arrow' ||
    props.toolMode === 'rect' ||
    props.toolMode === 'ellipse'

  const currentPattern: CanvasBoardBackgroundPattern = props.background?.pattern ?? 'dots'
  const currentTone: CanvasBoardPaperTone = props.background?.tone ?? 'default'

  const triggerAiSend = async (instruction: string, sendImmediately: boolean) => {
    if (sendingAi) return
    setSendingAi(true)
    try {
      await props.onSendCurrentPageToAi(instruction, sendImmediately)
      setAiDraft('')
      setOpenDrawer(null)
    } finally {
      setSendingAi(false)
    }
  }

  // Compute exact clamped `left` (NEVER `left + translateX(-50%)` which causes CSS shrink-to-fit truncation
  // to `parentW - left`!) with `width: max-content` so the entire expanded toolbar moves intact without losing buttons.
  const openBelow = anchor !== null && anchor.ry < 0.38
  const positionedStyle: React.CSSProperties | undefined = (() => {
    if (!anchor || parentSize.w <= 0 || parentSize.h <= 0) return undefined
    const margin = 12
    const maxAvailW = Math.max(120, parentSize.w - margin * 2)
    const rootW = hudRootRef.current ? Math.max(hudRootRef.current.offsetWidth, barSize.w) : barSize.w
    const effW = Math.min(Math.max(rootW || 320, barSize.w || 320), maxAvailW)
    const bh = barSize.h || 36
    const maxLeft = Math.max(margin, parentSize.w - effW - margin)
    const clampedLeft = Math.max(margin, Math.min(maxLeft, anchor.rx * parentSize.w - effW / 2))
    const cy = Math.max(margin + bh / 2, Math.min(parentSize.h - margin - bh / 2, anchor.ry * parentSize.h))

    if (openBelow) {
      return {
        left: Math.round(clampedLeft),
        top: Math.round(cy - bh / 2),
        bottom: 'auto',
        right: 'auto',
        width: 'max-content',
        maxWidth: `${Math.round(maxAvailW)}px`,
      }
    }
    return {
      left: Math.round(clampedLeft),
      bottom: Math.round(parentSize.h - (cy + bh / 2)),
      top: 'auto',
      right: 'auto',
      width: 'max-content',
      maxWidth: `${Math.round(maxAvailW)}px`,
    }
  })()

  const shellSurfaceCls =
    'border-[color:var(--border-base)] bg-[var(--bg-base)]/95 text-[var(--text-primary)] shadow-xl backdrop-blur-md'

  const secondaryDrawers = openDrawer !== null ? (
    <>
      {openDrawer === 'brush' ? (
        <div
          className={cn(
            'pointer-events-auto flex max-w-[min(860px,calc(100vw-28px))] flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[11px]',
            shellSurfaceCls,
          )}
        >
          {props.toolMode === 'pen' ? (
            <>
              <div className="inline-flex items-center rounded-lg border border-[color:var(--border-base)] bg-[var(--bg-1)] p-0.5">
                {PEN_BRUSH_OPTIONS.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    title={b.hint}
                    onClick={() => props.onInkBrushChange(b.id)}
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[10.5px] transition-colors',
                      props.inkBrush === b.id
                        ? 'bg-[var(--bg-base)] font-medium text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              <div className="h-4 w-px bg-[var(--border-base)]" />
            </>
          ) : (
            <span className="font-medium text-[var(--text-secondary)]">荧光笔</span>
          )}
          <div className="flex items-center gap-1">
            {(props.toolMode === 'highlighter' ? HIGHLIGHTER_COLOR_PRESETS : INK_COLOR_PRESETS).map((c) => {
              const active =
                (props.toolMode === 'highlighter' ? props.highlighterColor : props.inkColor) === c.value
              return (
                <button
                  key={c.id}
                  type="button"
                  title={c.label}
                  aria-label={c.label}
                  onClick={() =>
                    props.toolMode === 'highlighter'
                      ? props.onHighlighterColorChange(c.value)
                      : props.onInkColorChange(c.value)
                  }
                  className={cn(
                    'flex h-5 w-5 items-center justify-center rounded-full border transition-transform hover:scale-110',
                    active
                      ? 'border-[var(--text-primary)] ring-2 ring-[var(--text-primary)]/25'
                      : 'border-[color:var(--border-base)]',
                  )}
                >
                  <span className="h-3.5 w-3.5 rounded-full" style={{ background: c.swatch }} />
                </button>
              )
            })}
          </div>
          <div className="h-4 w-px bg-[var(--border-base)]" />
          <div className="flex items-center gap-1">
            {(props.toolMode === 'highlighter' ? HIGHLIGHTER_SIZE_PRESETS : INK_SIZE_PRESETS).map((sz) => {
              const active =
                (props.toolMode === 'highlighter' ? props.highlighterSize : props.inkSize) === sz
              return (
                <button
                  key={sz}
                  type="button"
                  onClick={() =>
                    props.toolMode === 'highlighter'
                      ? props.onHighlighterSizeChange(sz)
                      : props.onInkSizeChange(sz)
                  }
                  className={cn(
                    'flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 font-mono text-[10px]',
                    active
                      ? 'bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {sz}
                </button>
              )
            })}
            <input
              type="range"
              min={props.toolMode === 'highlighter' ? 10 : 1.5}
              max={props.toolMode === 'highlighter' ? 44 : 20}
              step={0.5}
              value={props.toolMode === 'highlighter' ? props.highlighterSize : props.inkSize}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (props.toolMode === 'highlighter') props.onHighlighterSizeChange(v)
                else props.onInkSizeChange(v)
              }}
              aria-label="笔刷粗细"
              className="h-1.5 w-16 accent-[var(--text-primary)]"
            />
          </div>
          <div className="h-4 w-px bg-[var(--border-base)]" />
          {props.toolMode === 'highlighter' ? (
            <button
              type="button"
              onClick={() => props.onHighlighterStraightChange(!props.highlighterStraight)}
              title="拖拽直接绘制直线高亮条"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors',
                props.highlighterStraight
                  ? 'border-[var(--text-primary)]/45 bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'border-[color:var(--border-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              <span>直线</span>
            </button>
          ) : (
            <div
              className={cn('inline-flex items-center gap-1', props.rawInputMode && 'pointer-events-none opacity-40')}
              title="1-Euro + Lazy-Brush 防抖档位"
            >
              <span className="text-[10px] text-[var(--text-secondary)]">防抖</span>
              <div className="inline-flex rounded-md border border-[color:var(--border-base)] bg-[var(--bg-1)] p-0.5">
                {STABILIZE_PRESETS.map((st) => (
                  <button
                    key={st.level}
                    type="button"
                    onClick={() => props.onStabilizeLevelChange(st.level)}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px] transition-colors',
                      props.stabilizeLevel === st.level
                        ? 'bg-[var(--bg-base)] font-medium text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => props.onRawInputModeChange(!props.rawInputMode)}
            title="开启后关闭全部防抖、卡尔曼预测、样条平滑与停顿规整，保持 1:1 原生输入"
            aria-pressed={props.rawInputMode}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors',
              props.rawInputMode
                ? 'border-[var(--brand)] bg-[var(--brand)]/15 font-medium text-[var(--text-primary)]'
                : 'border-[color:var(--border-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <span>原生输入</span>
          </button>
          <button
            type="button"
            onClick={() => props.onPenOnlyDrawChange(!props.penOnlyDraw)}
            title="开启后手写笔落墨，手指滑动平移画布"
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors',
              props.penOnlyDraw
                ? 'border-[var(--text-primary)]/45 bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'border-[color:var(--border-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <StylusOnlyGlyph className="h-3 w-3" />
            <span>仅手写笔</span>
          </button>
          {props.pressureStatus !== 'idle' && !props.rawInputMode ? (
            <span className="rounded border border-[color:var(--border-base)] bg-[var(--bg-1)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
              {props.pressureStatus === 'real' ? '硬件压感' : '速度压感'}
            </span>
          ) : null}
        </div>
      ) : null}

      {openDrawer === 'shape' ? (
        <div
          className={cn(
            'pointer-events-auto flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px]',
            shellSurfaceCls,
          )}
        >
          {(
            [
              { id: 'line', label: '直线', icon: <LineGlyph className="h-3.5 w-3.5" /> },
              { id: 'arrow', label: '箭头 (A)', icon: <ArrowRight className="h-3.5 w-3.5" /> },
              { id: 'rect', label: '矩形 (R)', icon: <Square className="h-3.5 w-3.5" /> },
              { id: 'ellipse', label: '椭圆 (O)', icon: <Circle className="h-3.5 w-3.5" /> },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => props.onToolModeChange(s.id)}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px]',
                props.toolMode === s.id
                  ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              {s.icon}
              <span>{s.label}</span>
            </button>
          ))}
          <div className="mx-1 h-4 w-px bg-[var(--border-base)]" />
          <button
            type="button"
            onClick={() => props.onShapeDashedChange(!props.shapeDashed)}
            className={cn(
              'inline-flex h-6 items-center rounded-md border px-2 text-[10.5px]',
              props.shapeDashed
                ? 'border-[var(--text-primary)]/45 bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'border-[color:var(--border-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            虚线
          </button>
          <div className="mx-1 h-4 w-px bg-[var(--border-base)]" />
          <div className="flex items-center gap-1">
            {INK_COLOR_PRESETS.map((c) => (
              <button
                key={c.id}
                type="button"
                title={c.label}
                onClick={() => props.onInkColorChange(c.value)}
                className={cn(
                  'flex h-4 w-4 items-center justify-center rounded-full border',
                  props.inkColor === c.value ? 'border-[var(--text-primary)] ring-1 ring-[var(--text-primary)]/30' : 'border-[color:var(--border-base)]',
                )}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.swatch }} />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {openDrawer === 'eraser' ? (
        <div
          className={cn(
            'pointer-events-auto flex w-[292px] flex-col gap-2.5 rounded-xl border p-3 text-[11px]',
            shellSurfaceCls,
          )}
        >
          {/* 1. Visual 2-card mode switcher */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              aria-label="整笔擦"
              onClick={() => props.onEraserModeChange('stroke')}
              className={cn(
                'flex flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors',
                props.eraserMode === 'stroke'
                  ? 'border-[var(--text-primary)]/45 bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'border-[color:var(--border-base)] bg-[var(--bg-1)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <span className="text-[11px] font-semibold">整笔擦</span>
              <span className="text-[9.5px] opacity-75">划过整笔即清</span>
            </button>
            <button
              type="button"
              aria-label="局部擦"
              onClick={() => props.onEraserModeChange('brush')}
              className={cn(
                'flex flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors',
                props.eraserMode === 'brush'
                  ? 'border-[var(--text-primary)]/45 bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'border-[color:var(--border-base)] bg-[var(--bg-1)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <span className="text-[11px] font-semibold">局部擦</span>
              <span className="text-[9.5px] opacity-75">圆环切分笔迹</span>
            </button>
          </div>

          {/* 2. Live physical radius preview + wide slider + presets (only in partial brush mode) */}
          {props.eraserMode === 'brush' ? (
            <div className="flex flex-col gap-1.5 rounded-lg border border-[color:var(--border-base)] bg-[var(--bg-1)] px-2.5 py-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--bg-base)]">
                  <span
                    className="rounded-full border border-destructive bg-destructive/15 transition-all"
                    style={{
                      width: `${Math.max(5, Math.min(24, Math.round(props.eraserSize * 0.42)))}px`,
                      height: `${Math.max(5, Math.min(24, Math.round(props.eraserSize * 0.42)))}px`,
                    }}
                  />
                </div>
                <input
                  type="range"
                  min={6}
                  max={64}
                  step={2}
                  value={props.eraserSize}
                  onChange={(e) => props.onEraserSizeChange(Number(e.target.value))}
                  aria-label="橡皮擦大小"
                  className="h-1.5 flex-1 accent-[var(--text-primary)]"
                />
                <span className="w-9 text-right font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                  {Math.round(props.eraserSize)}px
                </span>
              </div>
              <div className="flex items-center justify-between gap-1">
                {[10, 22, 38, 56].map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => props.onEraserSizeChange(sz)}
                    className={cn(
                      'flex-1 rounded-md py-0.5 font-mono text-[10px] transition-colors',
                      Math.abs(props.eraserSize - sz) <= 2
                        ? 'bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* 3. Strategy toggles */}
          <div className="flex items-center justify-between gap-2 px-0.5">
            <label
              title="使用画笔在已有字迹上来回折返涂抹（>=5 折）即可一并擦除"
              className="inline-flex cursor-pointer items-center gap-1.5 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <input
                type="checkbox"
                checked={props.scribbleErase}
                onChange={(e) => props.onScribbleEraseChange(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--text-primary)]"
              />
              <span>折返涂抹擦除</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={props.allowEraseAi}
                onChange={(e) => props.onAllowEraseAiChange(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--text-primary)]"
              />
              <span>可擦除批注</span>
            </label>
          </div>

          <div className="h-px w-full bg-[var(--border-base)]" />

          {/* 4. Separated destructive clear actions */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={props.userStrokeCount === 0}
              onClick={() => {
                props.onClearUserStrokes()
                setOpenDrawer(null)
              }}
              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-md border border-destructive/35 bg-destructive/[0.07] px-2 text-[10.5px] font-medium text-destructive hover:bg-destructive/[0.15] disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" />
              <span>清除手写 ({props.userStrokeCount})</span>
            </button>
            {props.onClearBoard ? (
              <button
                type="button"
                aria-label="清屏"
                disabled={!props.hasBoardContent}
                onClick={() => {
                  props.onClearBoard?.()
                  setOpenDrawer(null)
                }}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-destructive/45 bg-destructive/15 px-2.5 text-[10.5px] font-medium text-destructive hover:bg-destructive/25 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" />
                <span>清屏</span>
              </button>
            ) : null}
            {props.aiStrokeCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  props.onClearAiStrokes()
                  setOpenDrawer(null)
                }}
                className="inline-flex h-7 items-center justify-center rounded-md border border-[color:var(--border-base)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <span>清除批注 ({props.aiStrokeCount})</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {openDrawer === 'background' ? (
        <div
          className={cn(
            'pointer-events-auto flex flex-wrap items-center gap-2.5 rounded-xl border px-3 py-2 text-[11px]',
            shellSurfaceCls,
          )}
        >
          <span className="font-medium text-[var(--text-secondary)]">底纹</span>
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'dots', label: '点阵' },
                { id: 'grid', label: '方格' },
                { id: 'ruled', label: '横线' },
                { id: 'isometric', label: '等轴测' },
                { id: 'blank', label: '空白' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => props.onBackgroundChange({ pattern: p.id, tone: currentTone })}
                className={cn(
                  'h-6 rounded-md px-2 text-[10.5px] transition-colors',
                  currentPattern === p.id
                    ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="h-4 w-px bg-[var(--border-base)]" />
          <span className="font-medium text-[var(--text-secondary)]">纸面</span>
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'default', label: '跟随主题', dot: 'var(--bg-1)' },
                { id: 'paper', label: '暖白稿纸', dot: '#faf7f0' },
                { id: 'slate', label: '深灰黑板', dot: '#181c22' },
                { id: 'blueprint', label: '工程蓝图', dot: '#0f2440' },
              ] as const
            ).map((tone) => (
              <button
                key={tone.id}
                type="button"
                onClick={() => props.onBackgroundChange({ pattern: currentPattern, tone: tone.id })}
                className={cn(
                  'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[10.5px]',
                  currentTone === tone.id
                    ? 'border-[var(--text-primary)]/45 bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                    : 'border-[color:var(--border-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full border border-[color:var(--border-base)]"
                  style={{ background: tone.dot }}
                />
                <span>{tone.label}</span>
              </button>
            ))}
          </div>
          <div className="h-4 w-px bg-[var(--border-base)]" />
          <button
            type="button"
            onClick={() => {
              props.onExportPng()
              setOpenDrawer(null)
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <CloudDownload className="h-3 w-3" />
            <span>导出 PNG</span>
          </button>
          <button
            type="button"
            onClick={() => {
              props.onExportSvg()
              setOpenDrawer(null)
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span>导出 SVG</span>
          </button>
          <button
            type="button"
            onClick={() => {
              props.onSaveAsFile()
              setOpenDrawer(null)
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span>另存 .canvas.json</span>
          </button>
        </div>
      ) : null}

      {openDrawer === 'ai' ? (
        <div
          data-canvas-ai-bar="true"
          className={cn(
            'pointer-events-auto flex w-[min(540px,calc(100vw-32px))] flex-col gap-2 rounded-xl border p-2.5 text-[11.5px]',
            shellSurfaceCls,
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-primary)]">提问当前视图</span>
            <button
              type="button"
              onClick={() => setOpenDrawer(null)}
              aria-label={t('canvas:cancel', '关闭')}
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {ASK_QUICK_PRESETS.map((q) => (
              <button
                key={q.id}
                type="button"
                disabled={sendingAi}
                onClick={() => void triggerAiSend(q.prompt, true)}
                className="inline-flex h-6 items-center rounded-md border border-[color:var(--border-base)] bg-[var(--bg-1)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                {q.label}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const text = aiDraft.trim() || ASK_QUICK_PRESETS[0].prompt
              void triggerAiSend(text, true)
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={aiDraft}
              onChange={(e) => setAiDraft(e.target.value)}
              placeholder="输入问题或说明，回车发送…"
              className="h-7 min-w-0 flex-1 rounded-lg border border-[color:var(--border-base)] bg-[var(--bg-1)] px-2.5 text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--focus-border)]"
            />
            <button
              type="button"
              disabled={sendingAi}
              onClick={() =>
                void triggerAiSend(aiDraft.trim() || '请查看当前画板内容。', false)
              }
              title="将截图与坐标填入主对话输入框"
              className="h-7 shrink-0 rounded-lg border border-[color:var(--border-base)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              填入输入框
            </button>
            <button
              type="submit"
              disabled={sendingAi}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--text-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-base)] hover:opacity-90 disabled:opacity-50"
            >
              {sendingAi ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              <span>发送</span>
            </button>
          </form>
        </div>
      ) : null}
    </>
  ) : null

  return (
    <div
      ref={hudRootRef}
      data-canvas-hud="true"
      style={positionedStyle}
      className={cn(
        'canvas-hide-on-capture pointer-events-none absolute z-30 flex items-center gap-2',
        openBelow ? 'flex-col-reverse' : 'flex-col',
        !positionedStyle && 'inset-x-3 bottom-3',
      )}
    >
      {secondaryDrawers}

      {/* Primary draggable & collapsible floating capsule dock (wraps cleanly if narrow, never clips buttons on drag) */}
      <div
        ref={primaryBarRef}
        className={cn(
          'pointer-events-auto flex w-max max-w-full flex-wrap items-center justify-center gap-0.5 rounded-xl border px-1.5 py-1 text-[11px] text-[var(--text-secondary)]',
          shellSurfaceCls,
        )}
      >
        {/* Drag grip handle (double-click resets to bottom-center) */}
        <div
          role="button"
          tabIndex={0}
          aria-label="拖动工具栏（双击复位）"
          title="拖动移动工具栏 · 双击回到默认底部位置"
          onPointerDown={startHudDrag}
          onDoubleClick={() => saveAnchor(null)}
          className="flex h-6 w-4 shrink-0 cursor-grab items-center justify-center rounded text-[var(--text-secondary)]/65 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:cursor-grabbing"
        >
          <DragGripGlyph className="h-3.5 w-2.5" />
        </div>

        {collapsed ? (
          <>
            <button
              type="button"
              aria-label="选择工具 (V)"
              aria-pressed={props.toolMode === 'select' && !props.spacePressed}
              title="选择 / 移动 (V)"
              onClick={() => {
                props.onToolModeChange('select')
                setOpenDrawer(null)
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'select' && !props.spacePressed
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <SelectPointerGlyph className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('canvas:hud.tool.pen', '画笔 (P)')}
              aria-pressed={props.toolMode === 'pen'}
              title="画笔 (P · 再次点击调节笔刷与防抖)"
              onClick={() => {
                if (props.toolMode === 'pen') {
                  setOpenDrawer((d) => (d === 'brush' ? null : 'brush'))
                } else {
                  props.onToolModeChange('pen')
                  setOpenDrawer(null)
                }
              }}
              className={cn(
                'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'pen'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span
                className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-[var(--bg-base)]"
                style={{
                  background: props.inkColor === 'ink' ? 'var(--text-primary)' : props.inkColor,
                }}
              />
            </button>
            <button
              type="button"
              aria-label="荧光笔 (M)"
              aria-pressed={props.toolMode === 'highlighter'}
              title="荧光笔 (M · 再次点击调节粗细)"
              onClick={() => {
                if (props.toolMode === 'highlighter') {
                  setOpenDrawer((d) => (d === 'brush' ? null : 'brush'))
                } else {
                  props.onToolModeChange('highlighter')
                  setOpenDrawer(null)
                }
              }}
              className={cn(
                'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'highlighter'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <HighlighterGlyph className="h-3.5 w-3.5" />
              <span
                className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-[var(--bg-base)]"
                style={{ background: props.highlighterColor }}
              />
            </button>
            <button
              type="button"
              aria-label="橡皮 (E)"
              aria-pressed={props.toolMode === 'eraser'}
              title="橡皮 (E · 选中后再次点击展开擦除方式与清屏)"
              onClick={() => {
                if (props.toolMode === 'eraser') {
                  setOpenDrawer((d) => (d === 'eraser' ? null : 'eraser'))
                } else {
                  props.onToolModeChange('eraser')
                  setOpenDrawer(null)
                }
              }}
              className={cn(
                'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'eraser'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <EraserGlyph className="h-3.5 w-3.5" />
              {props.toolMode === 'eraser' ? (
                <span className="absolute bottom-0.5 right-0.5 h-1 w-1 rounded-full bg-[var(--text-primary)] opacity-70" />
              ) : null}
            </button>

            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-base)]" />

            {/* 3 quick-swap color dots (pen ink or highlighter depending on active tool) */}
            <div className="flex items-center gap-1 px-0.5">
              {(props.toolMode === 'highlighter'
                ? HIGHLIGHTER_COLOR_PRESETS.slice(0, 3)
                : INK_COLOR_PRESETS.slice(0, 3)
              ).map((c) => {
                const isHl = props.toolMode === 'highlighter'
                const selected = isHl ? props.highlighterColor === c.value : props.inkColor === c.value
                return (
                  <button
                    key={c.id}
                    type="button"
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => {
                      if (isHl) {
                        props.onHighlighterColorChange(c.value)
                      } else {
                        props.onInkColorChange(c.value)
                        if (props.toolMode !== 'pen') props.onToolModeChange('pen')
                      }
                    }}
                    className={cn(
                      'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-transform',
                      selected
                        ? 'scale-110 border-[var(--text-primary)] ring-1 ring-[var(--text-primary)]/30'
                        : 'border-[color:var(--border-base)] hover:scale-105',
                    )}
                  >
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.swatch }} />
                  </button>
                )
              })}
            </div>

            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-base)]" />

            <button
              type="button"
              aria-label="撤销 (Ctrl+Z)"
              title="撤销 (Ctrl+Z)"
              disabled={!props.canUndo}
              onClick={props.onUndo}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="重做 (Ctrl+Shift+Z)"
              title="重做 (Ctrl+Shift+Z)"
              disabled={!props.canRedo}
              onClick={props.onRedo}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <RedoGlyph className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => toggleCollapsed(false)}
              title="展开完整工具栏"
              aria-label="展开工具栏"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              aria-label="选择工具 (V)"
              aria-pressed={props.toolMode === 'select' && !props.spacePressed}
              title="选择 / 移动 / 框选 (V)"
              onClick={() => {
                props.onToolModeChange('select')
                setOpenDrawer(null)
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'select' && !props.spacePressed
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <SelectPointerGlyph className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="平移 (H)"
              aria-pressed={props.toolMode === 'pan' || props.spacePressed}
              title="平移画布 (H · 中键 / 空格拖拽)"
              onClick={() => {
                props.onToolModeChange('pan')
                setOpenDrawer(null)
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'pan' || props.spacePressed
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <PanHandGlyph className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="套索 (L)"
              aria-pressed={props.toolMode === 'lasso'}
              title="套索选区 (L)"
              onClick={() => {
                props.onToolModeChange('lasso')
                setOpenDrawer(null)
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'lasso'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <LassoGlyph className="h-3.5 w-3.5" />
            </button>

            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-base)]" />

            <button
              type="button"
              aria-label={t('canvas:hud.tool.pen', '画笔 (P)')}
              aria-pressed={props.toolMode === 'pen'}
              title={t('canvas:hud.tool.penHint', '画笔 (P · 再次点击调节笔刷/防抖/原生输入)')}
              onClick={() => {
                if (props.toolMode === 'pen') {
                  setOpenDrawer((d) => (d === 'brush' ? null : 'brush'))
                } else {
                  props.onToolModeChange('pen')
                  setOpenDrawer('brush')
                }
              }}
              className={cn(
                'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'pen'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span
                className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-[var(--bg-base)]"
                style={{
                  background: props.inkColor === 'ink' ? 'var(--text-primary)' : props.inkColor,
                }}
              />
            </button>
            <button
              type="button"
              aria-label="荧光笔 (M)"
              aria-pressed={props.toolMode === 'highlighter'}
              title="荧光笔 (M)"
              onClick={() => {
                if (props.toolMode === 'highlighter') {
                  setOpenDrawer((d) => (d === 'brush' ? null : 'brush'))
                } else {
                  props.onToolModeChange('highlighter')
                  setOpenDrawer('brush')
                }
              }}
              className={cn(
                'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'highlighter'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <HighlighterGlyph className="h-3.5 w-3.5" />
              <span
                className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-[var(--bg-base)]"
                style={{ background: props.highlighterColor }}
              />
            </button>
            <button
              type="button"
              aria-label="激光笔 (K)"
              aria-pressed={props.toolMode === 'laser'}
              title="激光笔 (K · 松手自动渐隐)"
              onClick={() => {
                props.onToolModeChange('laser')
                setOpenDrawer(null)
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'laser'
                  ? 'bg-rose-500/15 text-rose-500'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <LaserPointerGlyph className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="图形"
              aria-pressed={isShapeActive}
              title="图形 (R/O/A)"
              onClick={() => {
                if (!isShapeActive) props.onToolModeChange('rect')
                setOpenDrawer((d) => (d === 'shape' ? null : 'shape'))
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                isShapeActive
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              {props.toolMode === 'ellipse' ? (
                <Circle className="h-3.5 w-3.5" />
              ) : props.toolMode === 'arrow' ? (
                <ArrowRight className="h-3.5 w-3.5" />
              ) : props.toolMode === 'line' ? (
                <LineGlyph className="h-3.5 w-3.5" />
              ) : (
                <Square className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              aria-label="橡皮 (E)"
              aria-pressed={props.toolMode === 'eraser'}
              title="橡皮 (E · 选中后再次点击展开擦除方式与清屏)"
              onClick={() => {
                if (props.toolMode === 'eraser') {
                  setOpenDrawer((d) => (d === 'eraser' ? null : 'eraser'))
                } else {
                  props.onToolModeChange('eraser')
                  setOpenDrawer(null)
                }
              }}
              className={cn(
                'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                props.toolMode === 'eraser'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <EraserGlyph className="h-3.5 w-3.5" />
              {props.toolMode === 'eraser' ? (
                <span className="absolute bottom-0.5 right-0.5 h-1 w-1 rounded-full bg-[var(--text-primary)] opacity-70" />
              ) : null}
            </button>

            <button
              type="button"
              aria-label="撤销 (Ctrl+Z)"
              title="撤销 (Ctrl+Z)"
              disabled={!props.canUndo}
              onClick={props.onUndo}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="重做 (Ctrl+Shift+Z)"
              title="重做 (Ctrl+Shift+Z)"
              disabled={!props.canRedo}
              onClick={props.onRedo}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <RedoGlyph className="h-3.5 w-3.5" />
            </button>

            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-base)]" />

            <button
              type="button"
              onClick={props.onPickMedia}
              title="挂载本地媒体文件"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3 w-3" />
              <span>媒体</span>
            </button>
            <button
              type="button"
              onClick={props.onAddNote}
              title="新建文字便签"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FileText className="h-3 w-3" />
              <span>便签</span>
            </button>
            <button
              type="button"
              aria-label="背景与导出"
              aria-pressed={openDrawer === 'background'}
              title="底纹、纸面与导出"
              onClick={() => setOpenDrawer((d) => (d === 'background' ? null : 'background'))}
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                openDrawer === 'background'
                  ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                  : 'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              {currentTone !== 'default' ? <Palette className="h-3.5 w-3.5" /> : <PaperPatternGlyph className="h-3.5 w-3.5" />}
            </button>

            {props.aiStrokeCount > 0 ? (
              <button
                type="button"
                onClick={props.onToggleAiLayer}
                title={props.showAiLayer ? '隐藏批注层' : '显示批注层'}
                className={cn(
                  'inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[10.5px]',
                  props.showAiLayer
                    ? 'bg-rose-500/15 text-rose-500'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                )}
              >
                {props.showAiLayer ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                <span>批注</span>
              </button>
            ) : null}

            {props.overlapCount > 0 ? (
              <button
                type="button"
                onClick={props.onAutoLayout}
                title="整理重叠卡片"
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-300"
              >
                <AlertTriangle className="h-3 w-3" />
                <span>整理 ({props.overlapCount})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={props.onAutoLayout}
                title="自动排版"
                aria-label="自动排版"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Columns2 className="h-3 w-3" />
              </button>
            )}

            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-base)]" />

            <button
              type="button"
              onClick={props.onZoomOut}
              title="缩小"
              aria-label="缩小"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Minus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={props.onFitView}
              title="适应视图 (0)"
              className="h-6 shrink-0 rounded-md px-1.5 font-mono text-[10.5px] tabular-nums hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {Math.round(props.zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={props.onZoomIn}
              title="放大"
              aria-label="放大"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={props.onReset100}
              title="100%"
              aria-label="重置 100%"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
            </button>

            <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-base)]" />

            <button
              type="button"
              aria-label="提问"
              aria-expanded={openDrawer === 'ai'}
              onClick={() => setOpenDrawer((d) => (d === 'ai' ? null : 'ai'))}
              title="基于当前画布视图提问"
              className={cn(
                'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors',
                openDrawer === 'ai'
                  ? 'border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--bg-base)]'
                  : 'border-[color:var(--border-base)] bg-[var(--bg-1)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <span>提问</span>
            </button>
            <button
              type="button"
              onClick={props.onQuoteBoard}
              title="引用选中项或画板到输入框"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-[color:var(--border-base)] bg-[var(--bg-base)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <MessageSquarePlus className="h-3 w-3" />
              <span>{props.selectedCount > 0 ? `引用 (${props.selectedCount})` : '引用画板'}</span>
            </button>

            <button
              type="button"
              aria-label="收起工具栏"
              title="收起工具栏"
              onClick={() => toggleCollapsed(true)}
              className="ml-0.5 flex h-6 w-5 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/**
 * Quiet, transient top-right status overlay:
 * - Default idle state shows NOTHING (no permanent auto-generated `.canvas.json` ID slug clutter).
 * - Only surfaces when a save error occurs, when a `canvas_*` tool / canvas-initiated prompt is actively
 *   operating on the canvas, or inside the detached Popout window where the main chat pane is hidden.
 */
export function BoardTopStatusOverlay({
  saveState,
  canvasPromptPending = false,
}: {
  filePath?: string
  saveState: 'idle' | 'saving' | 'saved' | 'error'
  canvasPromptPending?: boolean
}) {
  const isPopout = isCanvasPopoutWindowMode()
  const mainRunStatus = useUIStore((s) => s.runState.status)
  const activeToolName = useUIStore((s) => s.runState.activeTool)
  const mainStreamingId = useUIStore((s) => s.streamingAssistantId)
  const mainTimeline = useUIStore((s) => s.timelineItems)
  const mirroredAi = useCanvasStore((s) => s.mirroredAiRunState)
  const [expanded, setExpanded] = useState(false)

  const mainBusy = Boolean(mainStreamingId || mainRunStatus === 'running')
  const isCanvasToolRunning = Boolean(activeToolName && activeToolName.startsWith('canvas_'))

  // In docked split-view, NEVER falsely trigger during ordinary chat messages (`111`);
  // only show when a canvas_* tool is executing or when the run was initiated from the Canvas itself.
  const showBusyPill = isPopout ? mirroredAi.running : mainBusy && (isCanvasToolRunning || canvasPromptPending)
  const latestReply = (() => {
    if (!isPopout) return ''
    if (mirroredAi.lastReplyPreview) return mirroredAi.lastReplyPreview
    for (let i = mainTimeline.length - 1; i >= 0; i--) {
      const it = mainTimeline[i] as { role?: string; text?: string; content?: string }
      if (it?.role === 'assistant') {
        const raw = typeof it.text === 'string' ? it.text : typeof it.content === 'string' ? it.content : ''
        if (raw.trim()) return raw.trim().slice(0, 600)
      }
    }
    return ''
  })()

  if (saveState !== 'error' && !showBusyPill && !(isPopout && latestReply)) {
    return null
  }

  return (
    <div
      data-canvas-status-overlay="true"
      className="canvas-hide-on-capture pointer-events-none absolute right-3 top-2.5 z-30 flex flex-col items-end gap-1.5"
    >
      <div className="pointer-events-auto flex items-center gap-1.5">
        {saveState === 'error' ? (
          <span className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-destructive/40 bg-[var(--bg-base)]/95 px-2.5 text-[11px] font-medium text-destructive shadow-sm backdrop-blur-md">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-destructive" />
            <span>保存失败</span>
          </span>
        ) : null}

        {showBusyPill || (isPopout && latestReply) ? (
          <div className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[color:var(--border-base)] bg-[var(--bg-base)]/95 px-2.5 text-[11px] text-[var(--text-primary)] shadow-sm backdrop-blur-md">
            {isPopout && latestReply ? (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap hover:opacity-80"
              >
                {showBusyPill ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : null}
                <span className="font-medium">{showBusyPill ? '处理中…' : '查看回复'}</span>
              </button>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium">
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                <span>{isCanvasToolRunning ? '更新画板中…' : '处理中…'}</span>
              </span>
            )}
            {showBusyPill ? (
              <button
                type="button"
                onClick={() => {
                  void abortActiveAiRunFromCanvas()
                  toast.message('已停止')
                }}
                title="停止"
                className="ml-0.5 shrink-0 whitespace-nowrap rounded bg-destructive/12 px-1.5 py-0.5 text-[10px] font-medium text-destructive hover:bg-destructive/20"
              >
                停止
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {isPopout && expanded && latestReply ? (
        <div className="pointer-events-auto max-h-[210px] w-[300px] overflow-y-auto rounded-xl border border-[color:var(--border-base)] bg-[var(--bg-base)]/96 p-2.5 text-[11.5px] leading-relaxed text-[var(--text-primary)] shadow-xl backdrop-blur-md">
          <div className="mb-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
            <span>最新回复</span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="whitespace-pre-wrap break-words">{latestReply}</div>
        </div>
      ) : null}
    </div>
  )
}
