import { useEffect, useState } from 'react'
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
  Sparkles,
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

const PEN_BRUSH_OPTIONS: readonly { id: Exclude<CanvasInkBrush, 'laser'>; label: string; hint: string }[] = [
  { id: 'gel', label: '压感', hint: '标准压感钢笔（Logistic 压感曲线 + 圆润收笔）' },
  { id: 'fountain', label: '斜尖', hint: '35° 扁尖书法钢笔（按运笔方向角自然粗细变化）' },
  { id: 'speed', label: '走珠', hint: '速写走珠笔（运笔越快线条越锋利，无压感设备亦有笔锋）' },
  { id: 'taper', label: '毛笔', hint: '秀丽毛笔（起笔饱满、收笔顺滑出锋）' },
  { id: 'fineliner', label: '针管', hint: '等宽工程针管笔（恒定线宽，适合坐标轴与框图）' },
  { id: 'dashed', label: '虚线', hint: '虚线辅助线笔（支持手绘与停顿自动拉直几何辅助线）' },
]

function PaperPatternGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" className={className} aria-hidden>
      <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2" />
      <path d="M2.2 6.2h11.6M2.2 10h11.6M6.2 2.2v11.6M10 2.2v11.6" opacity="0.55" />
    </svg>
  )
}

const AI_QUICK_PROMPTS = [
  {
    id: 'grade',
    label: '批改并回写画布',
    prompt:
      '请仔细查看这张画布截图与其中我的手写解题过程/标注，逐题批改对错、指出错误步骤原因，并用 canvas_update 直接在对应题目旁以批改便签（place: { relativeTo, side: "right" }，避开手写区域 inkRegions）和红/绿批改笔迹（upsertStrokes, author: "ai", layer: "grading"）回写到当前画布。',
  },
  {
    id: 'explain',
    label: '讲解思路',
    prompt:
      '请结合这张画布截图里的题目、笔记与我圈出的位置，分步讲解核心思路与易错点；如有需要请顺手在画布空白处用 canvas_update 补充一张要点总结便签。',
  },
  {
    id: 'sketch',
    label: '点评草图',
    prompt:
      '请从工业产品概念/交互原型角度评审这张画布截图中的草图：指出结构比例、人机交互或功能布局上的改进点，并用 canvas_update 在旁侧贴出改进建议卡片或示意标注。',
  },
] as const

export interface BoardHudProps {
  surfaceId: string
  toolMode: BoardToolId
  spacePressed: boolean
  onToolModeChange: (tool: BoardToolId) => void

  // Brush & Eraser config
  inkBrush: Exclude<CanvasInkBrush, 'laser'>
  onInkBrushChange: (brush: Exclude<CanvasInkBrush, 'laser'>) => void
  stabilizeLevel: StabilizeLevel
  onStabilizeLevelChange: (level: StabilizeLevel) => void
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
  showAiLayer: boolean
  onToggleAiLayer: () => void
  onClearUserStrokes: () => void
  onClearAiStrokes: () => void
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

  // Close secondary drawer on Escape
  useEffect(() => {
    if (!openDrawer) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenDrawer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openDrawer])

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

  return (
    <div
      data-canvas-hud="true"
      className="canvas-hide-on-capture pointer-events-none absolute inset-x-3 bottom-3 z-30 flex flex-col items-center gap-2"
    >
      {/* Secondary contextual popover above main dock */}
      {openDrawer === 'brush' ? (
        <div className="pointer-events-auto flex max-w-[min(820px,calc(100vw-24px))] flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-background/96 px-3 py-2 text-[11px] text-foreground shadow-xl backdrop-blur-md">
          {props.toolMode === 'pen' ? (
            <>
              <div className="inline-flex items-center rounded-lg border border-border/60 bg-[var(--bg-1)] p-0.5">
                {PEN_BRUSH_OPTIONS.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    title={b.hint}
                    onClick={() => props.onInkBrushChange(b.id)}
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[10.5px] transition-colors',
                      props.inkBrush === b.id
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-foreground-secondary hover:text-foreground',
                    )}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              <div className="h-4 w-px bg-border/60" />
            </>
          ) : (
            <span className="font-medium text-foreground-secondary">荧光笔</span>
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
                    active ? 'border-foreground ring-2 ring-foreground/25' : 'border-border/70',
                  )}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full"
                    style={{ background: c.swatch }}
                  />
                </button>
              )
            })}
          </div>
          <div className="h-4 w-px bg-border/60" />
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
                    active ? 'bg-foreground/[0.12] font-semibold text-foreground' : 'text-foreground-secondary hover:bg-foreground/[0.05]',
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
              className="h-1.5 w-16 accent-foreground"
            />
          </div>
          <div className="h-4 w-px bg-border/60" />
          {props.toolMode === 'highlighter' ? (
            <button
              type="button"
              onClick={() => props.onHighlighterStraightChange(!props.highlighterStraight)}
              title="开启后荧光笔拖拽直接拉成水平/直线高亮条（手绘停顿 0.3s 亦可自动拉直或规整为高亮框）"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors',
                props.highlighterStraight
                  ? 'border-foreground/45 bg-foreground/[0.1] font-medium text-foreground'
                  : 'border-border/60 text-foreground-secondary hover:text-foreground',
              )}
            >
              <span>直线高亮</span>
            </button>
          ) : (
            <div className="inline-flex items-center gap-1" title="1-Euro 速度自适应防抖（慢速滤除微颤，快速连笔自动跟手）">
              <span className="text-[10px] text-foreground-secondary">防抖</span>
              <div className="inline-flex rounded-md border border-border/60 bg-[var(--bg-1)] p-0.5">
                {STABILIZE_PRESETS.map((st) => (
                  <button
                    key={st.level}
                    type="button"
                    onClick={() => props.onStabilizeLevelChange(st.level)}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px] transition-colors',
                      props.stabilizeLevel === st.level
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-foreground-secondary hover:text-foreground',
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
            onClick={() => props.onPenOnlyDrawChange(!props.penOnlyDraw)}
            title="开启后：手写笔落笔直接书写，单指触摸直接拖动画布，双指捏合缩放"
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors',
              props.penOnlyDraw
                ? 'border-foreground/45 bg-foreground/[0.1] font-medium text-foreground'
                : 'border-border/60 text-foreground-secondary hover:text-foreground',
            )}
          >
            <StylusOnlyGlyph className="h-3 w-3" />
            <span>仅笔书写</span>
          </button>
          {props.pressureStatus !== 'idle' ? (
            <span
              title={
                props.pressureStatus === 'real'
                  ? '已检测到真实手写笔压感'
                  : '当前输入未提供硬件压感（已启用速度模拟压感；数位板请确认驱动已开启 Windows Ink）'
              }
              className="rounded border border-border/50 bg-[var(--bg-1)] px-1.5 py-0.5 text-[10px] text-foreground-secondary"
            >
              {props.pressureStatus === 'real' ? '压感: 硬件' : '压感: 模拟'}
            </span>
          ) : null}
        </div>
      ) : null}

      {openDrawer === 'shape' ? (
        <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-border/70 bg-background/96 px-2.5 py-1.5 text-[11px] text-foreground shadow-xl backdrop-blur-md">
          {(
            [
              { id: 'line', label: '直线', icon: <LineGlyph className="h-3.5 w-3.5" /> },
              { id: 'arrow', label: '箭头 (A)', icon: <ArrowRight className="h-3.5 w-3.5" /> },
              { id: 'rect', label: '矩形 (R)', icon: <Square className="h-3.5 w-3.5" /> },
              { id: 'ellipse', label: '椭圆 (O)', icon: <Circle className="h-3.5 w-3.5" /> },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                props.onToolModeChange(item.id)
              }}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px]',
                props.toolMode === item.id
                  ? 'bg-foreground/[0.12] font-medium text-foreground'
                  : 'text-foreground-secondary hover:bg-foreground/[0.05] hover:text-foreground',
              )}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
          <div className="mx-1 h-4 w-px bg-border/60" />
          <button
            type="button"
            onClick={() => props.onShapeDashedChange(!props.shapeDashed)}
            className={cn(
              'inline-flex h-6 items-center rounded-md border px-2 text-[10.5px]',
              props.shapeDashed
                ? 'border-foreground/45 bg-foreground/[0.1] font-medium text-foreground'
                : 'border-border/60 text-foreground-secondary hover:text-foreground',
            )}
          >
            虚线
          </button>
          <div className="mx-1 h-4 w-px bg-border/60" />
          <div className="flex items-center gap-1">
            {INK_COLOR_PRESETS.map((c) => (
              <button
                key={c.id}
                type="button"
                title={c.label}
                onClick={() => props.onInkColorChange(c.value)}
                className={cn(
                  'flex h-5 w-5 items-center justify-center rounded-full border',
                  props.inkColor === c.value ? 'border-foreground ring-1 ring-foreground/30' : 'border-border/70',
                )}
              >
                <span className="h-3 w-3 rounded-full" style={{ background: c.swatch }} />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {openDrawer === 'eraser' ? (
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-background/96 px-3 py-2 text-[11px] text-foreground shadow-xl backdrop-blur-md">
          <div className="inline-flex rounded-lg border border-border/60 bg-[var(--bg-1)] p-0.5">
            <button
              type="button"
              onClick={() => props.onEraserModeChange('stroke')}
              className={cn(
                'rounded-md px-2 py-0.5 text-[10.5px] transition-colors',
                props.eraserMode === 'stroke'
                  ? 'bg-background font-medium text-foreground shadow-xs'
                  : 'text-foreground-secondary hover:text-foreground',
              )}
            >
              整笔擦
            </button>
            <button
              type="button"
              onClick={() => props.onEraserModeChange('brush')}
              className={cn(
                'rounded-md px-2 py-0.5 text-[10.5px] transition-colors',
                props.eraserMode === 'brush'
                  ? 'bg-background font-medium text-foreground shadow-xs'
                  : 'text-foreground-secondary hover:text-foreground',
              )}
            >
              局部笔刷擦
            </button>
          </div>
          <div className="flex items-center gap-1">
            {ERASER_SIZE_PRESETS.map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => props.onEraserSizeChange(sz)}
                className={cn(
                  'h-6 rounded-md px-1.5 font-mono text-[10px]',
                  props.eraserSize === sz
                    ? 'bg-foreground/[0.12] font-semibold text-foreground'
                    : 'text-foreground-secondary hover:bg-foreground/[0.05]',
                )}
              >
                {sz}px
              </button>
            ))}
          </div>
          <label
            title="开启后：使用画笔在已有字迹上来回快速折返涂抹（>=5 折），自动识别并连同涂抹笔迹一并擦除"
            className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-foreground-secondary"
          >
            <input
              type="checkbox"
              checked={props.scribbleErase}
              onChange={(e) => props.onScribbleEraseChange(e.target.checked)}
              className="h-3 w-3 accent-foreground"
            />
            <span>涂抹擦除</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-foreground-secondary">
            <input
              type="checkbox"
              checked={props.allowEraseAi}
              onChange={(e) => props.onAllowEraseAiChange(e.target.checked)}
              className="h-3 w-3 accent-foreground"
            />
            <span>允许擦除 AI 批改</span>
          </label>
          <div className="h-4 w-px bg-border/60" />
          <button
            type="button"
            disabled={props.userStrokeCount === 0}
            onClick={() => {
              props.onClearUserStrokes()
              setOpenDrawer(null)
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-destructive/35 bg-destructive/[0.07] px-2 text-[10.5px] font-medium text-destructive hover:bg-destructive/[0.14] disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空我的笔迹 ({props.userStrokeCount})</span>
          </button>
          {props.aiStrokeCount > 0 ? (
            <button
              type="button"
              onClick={() => {
                props.onClearAiStrokes()
                setOpenDrawer(null)
              }}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 px-2 text-[10.5px] text-foreground-secondary hover:text-foreground"
            >
              <span>清空 AI 批改 ({props.aiStrokeCount})</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {openDrawer === 'background' ? (
        <div className="pointer-events-auto flex flex-wrap items-center gap-2.5 rounded-xl border border-border/70 bg-background/96 px-3 py-2 text-[11px] text-foreground shadow-xl backdrop-blur-md">
          <span className="font-medium text-foreground-secondary">底纹</span>
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'dots', label: '默认点阵' },
                { id: 'grid', label: '工程方格' },
                { id: 'ruled', label: '横线纸' },
                { id: 'isometric', label: '等轴测草图' },
                { id: 'blank', label: '纯净空白' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => props.onBackgroundChange({ pattern: p.id, tone: currentTone })}
                className={cn(
                  'h-6 rounded-md px-2 text-[10.5px] transition-colors',
                  currentPattern === p.id
                    ? 'bg-foreground/[0.12] font-medium text-foreground'
                    : 'text-foreground-secondary hover:bg-foreground/[0.05] hover:text-foreground',
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="h-4 w-px bg-border/60" />
          <span className="font-medium text-foreground-secondary">纸面</span>
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'default', label: '跟随主题', dot: 'var(--bg-1)' },
                { id: 'paper', label: '暖白稿纸', dot: '#f5efe2' },
                { id: 'slate', label: '深灰黑板', dot: '#1e242c' },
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
                    ? 'border-foreground/50 bg-foreground/[0.08] font-medium text-foreground'
                    : 'border-border/50 text-foreground-secondary hover:text-foreground',
                )}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full border border-border/80"
                  style={{ background: tone.dot }}
                />
                <span>{tone.label}</span>
              </button>
            ))}
          </div>
          <div className="h-4 w-px bg-border/60" />
          <button
            type="button"
            onClick={() => {
              props.onExportPng()
              setOpenDrawer(null)
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] text-foreground-secondary hover:bg-foreground/[0.05] hover:text-foreground"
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
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] text-foreground-secondary hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <span>导出 SVG</span>
          </button>
          <button
            type="button"
            onClick={() => {
              props.onSaveAsFile()
              setOpenDrawer(null)
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] text-foreground-secondary hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <span>另存 .canvas.json</span>
          </button>
        </div>
      ) : null}

      {openDrawer === 'ai' ? (
        <div
          data-canvas-ai-bar="true"
          className="pointer-events-auto flex w-[min(560px,calc(100vw-32px))] flex-col gap-2 rounded-xl border border-border/75 bg-background/97 p-2.5 text-[11.5px] text-foreground shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium">
              <Sparkles className="h-3.5 w-3.5 text-foreground-secondary" />
              <span>当前画布页发给 AI（自动附带高清截图 + 空间结构）</span>
            </div>
            <button
              type="button"
              onClick={() => setOpenDrawer(null)}
              aria-label={t('canvas:cancel', '关闭')}
              className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {AI_QUICK_PROMPTS.map((q) => (
              <button
                key={q.id}
                type="button"
                disabled={sendingAi}
                onClick={() => void triggerAiSend(q.prompt, true)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-border/65 bg-[var(--bg-1)] px-2 text-[11px] font-medium text-foreground transition-colors hover:border-foreground/45 hover:bg-foreground/[0.06] disabled:opacity-50"
              >
                <Sparkles className="h-2.5 w-2.5" />
                <span>{q.label}</span>
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const text = aiDraft.trim() || AI_QUICK_PROMPTS[0].prompt
              void triggerAiSend(text, true)
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={aiDraft}
              onChange={(e) => setAiDraft(e.target.value)}
              placeholder="输入给 AI 的指令（如：批改第2题并把解析写回画布），回车直发…"
              className="h-7 min-w-0 flex-1 rounded-lg border border-border/70 bg-[var(--bg-1)] px-2.5 text-[11.5px] text-foreground outline-none focus:border-foreground/50"
            />
            <button
              type="button"
              disabled={sendingAi}
              onClick={() =>
                void triggerAiSend(aiDraft.trim() || '请查看这张画布截图并继续协助。', false)
              }
              title="将当前页截图与上下文填入主输入框"
              className="h-7 shrink-0 rounded-lg border border-border/65 px-2 text-[11px] text-foreground-secondary hover:text-foreground disabled:opacity-50"
            >
              填入输入框
            </button>
            <button
              type="submit"
              disabled={sendingAi}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-foreground px-2.5 text-[11px] font-medium text-background hover:opacity-90 disabled:opacity-50"
            >
              {sendingAi ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              <span>直发 AI</span>
            </button>
          </form>
        </div>
      ) : null}

      {/* Primary compact floating capsule HUD */}
      <div className="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl border border-border/65 bg-background/94 px-1.5 py-1 text-[11px] text-foreground-secondary shadow-lg backdrop-blur-md">
        {/* Pointer / Hand / Lasso */}
        <button
          type="button"
          aria-label="选择工具 (V)"
          aria-pressed={props.toolMode === 'select' && !props.spacePressed}
          title="选择 / 移动卡片 / 空白区左键框选 (V)"
          onClick={() => {
            props.onToolModeChange('select')
            setOpenDrawer(null)
          }}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            props.toolMode === 'select' && !props.spacePressed
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <SelectPointerGlyph className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="抓手平移 (H)"
          aria-pressed={props.toolMode === 'pan' || props.spacePressed}
          title="平移画布 (H · 任意处中键 / Ctrl+左键 / 空格拖拽)"
          onClick={() => {
            props.onToolModeChange('pan')
            setOpenDrawer(null)
          }}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            props.toolMode === 'pan' || props.spacePressed
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <PanHandGlyph className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="套索圈选 (L)"
          aria-pressed={props.toolMode === 'lasso'}
          title="套索圈选范围：圈中笔迹/卡片后可整体拖动、缩放或直接发给 AI (L)"
          onClick={() => {
            props.onToolModeChange('lasso')
            setOpenDrawer(null)
          }}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            props.toolMode === 'lasso'
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <LassoGlyph className="h-3.5 w-3.5" />
        </button>

        <div className="mx-0.5 h-3.5 w-px shrink-0 bg-border/55" />

        {/* Pen / Highlighter / Shapes / Eraser */}
        <button
          type="button"
          aria-label="钢笔书写 (P)"
          aria-pressed={props.toolMode === 'pen'}
          title="压感钢笔 (P · 再次点击调节颜色/粗细/仅笔书写)"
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
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <Pencil className="h-3.5 w-3.5" />
          <span
            className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-background"
            style={{
              background: props.inkColor === 'ink' ? 'var(--text-primary)' : props.inkColor,
            }}
          />
        </button>
        <button
          type="button"
          aria-label="荧光笔 (M)"
          aria-pressed={props.toolMode === 'highlighter'}
          title="荧光笔高亮 (M · 再次点击调节颜色与宽度)"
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
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <HighlighterGlyph className="h-3.5 w-3.5" />
          <span
            className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-background"
            style={{ background: props.highlighterColor }}
          />
        </button>
        <button
          type="button"
          aria-label="激光教鞭 (K)"
          aria-pressed={props.toolMode === 'laser'}
          title="瞬态激光教鞭 (K · 松手自动渐隐消散，实时同步对端，不污染画布记录)"
          onClick={() => {
            props.onToolModeChange('laser')
            setOpenDrawer(null)
          }}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            props.toolMode === 'laser'
              ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <LaserPointerGlyph className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="基础图形"
          aria-pressed={isShapeActive}
          title="直线 / 箭头 / 矩形 / 椭圆 (R/O/A · Shift 锁定正形)"
          onClick={() => {
            if (!isShapeActive) props.onToolModeChange('rect')
            setOpenDrawer((d) => (d === 'shape' ? null : 'shape'))
          }}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            isShapeActive
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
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
          aria-label="橡皮擦 (E)"
          aria-pressed={props.toolMode === 'eraser'}
          title="橡皮擦 (E · 支持整笔擦/局部笔刷擦与清空笔迹，笔尾自动切换)"
          onClick={() => {
            if (props.toolMode === 'eraser') {
              setOpenDrawer((d) => (d === 'eraser' ? null : 'eraser'))
            } else {
              props.onToolModeChange('eraser')
              setOpenDrawer('eraser')
            }
          }}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            props.toolMode === 'eraser'
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <EraserGlyph className="h-3.5 w-3.5" />
        </button>

        {/* Undo / Redo */}
        <button
          type="button"
          aria-label="撤销 (Ctrl+Z)"
          title="撤销 (Ctrl+Z / 双指轻点)"
          disabled={!props.canUndo}
          onClick={props.onUndo}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-35"
        >
          <Undo2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="重做 (Ctrl+Shift+Z)"
          title="重做 (Ctrl+Shift+Z / 三指轻点)"
          disabled={!props.canRedo}
          onClick={props.onRedo}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-35"
        >
          <RedoGlyph className="h-3.5 w-3.5" />
        </button>

        <div className="mx-0.5 h-3.5 w-px shrink-0 bg-border/55" />

        {/* Add media / note / background */}
        <button
          type="button"
          onClick={props.onPickMedia}
          title="按路径挂载本地语音/视频/图片（不复制原文件）"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <Plus className="h-3 w-3" />
          <span>媒体</span>
        </button>
        <button
          type="button"
          onClick={props.onAddNote}
          title="添加文字便签卡"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <FileText className="h-3 w-3" />
          <span>便签</span>
        </button>
        <button
          type="button"
          aria-label="背景与导出"
          aria-pressed={openDrawer === 'background'}
          title="切换画布底纹与纸面（默认点阵 / 方格 / 横线 / 等轴测 / 空白）及导出"
          onClick={() => setOpenDrawer((d) => (d === 'background' ? null : 'background'))}
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
            openDrawer === 'background'
              ? 'bg-foreground/[0.12] text-foreground'
              : 'hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          {currentTone !== 'default' ? <Palette className="h-3.5 w-3.5" /> : <PaperPatternGlyph className="h-3.5 w-3.5" />}
        </button>

        {/* AI grading layer visibility toggle (appears when AI has drawn grading strokes) */}
        {props.aiStrokeCount > 0 ? (
          <button
            type="button"
            onClick={props.onToggleAiLayer}
            title={props.showAiLayer ? '隐藏 AI 批改笔迹层' : '显示 AI 批改笔迹层'}
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[10.5px]',
              props.showAiLayer
                ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                : 'text-foreground-secondary hover:bg-foreground/[0.05]',
            )}
          >
            {props.showAiLayer ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>批改</span>
          </button>
        ) : null}

        {/* Auto-arrange */}
        {props.overlapCount > 0 ? (
          <button
            type="button"
            onClick={props.onAutoLayout}
            title="检测到卡片重叠，点击一键整理"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300"
          >
            <AlertTriangle className="h-3 w-3" />
            <span>整理 ({props.overlapCount})</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={props.onAutoLayout}
            title="自动整理排版"
            aria-label="自动整理排版"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Columns2 className="h-3 w-3" />
          </button>
        )}

        <div className="mx-0.5 h-3.5 w-px shrink-0 bg-border/55" />

        {/* Zoom */}
        <button
          type="button"
          onClick={props.onZoomOut}
          title="缩小"
          aria-label="缩小"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <Minus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={props.onFitView}
          title="适应全览 (0)"
          className="h-6 shrink-0 rounded-md px-1.5 font-mono text-[10.5px] tabular-nums hover:bg-foreground/[0.05] hover:text-foreground"
        >
          {Math.round(props.zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={props.onZoomIn}
          title="放大"
          aria-label="放大"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <Plus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={props.onReset100}
          title="重置 100%"
          aria-label="重置 100%"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <RotateCcw className="h-3 w-3" />
        </button>

        <div className="mx-0.5 h-3.5 w-px shrink-0 bg-border/55" />

        {/* One-click Send current page to AI (stay on canvas) & Quote */}
        <button
          type="button"
          aria-label="当前页发给 AI"
          aria-expanded={openDrawer === 'ai'}
          onClick={() => setOpenDrawer((d) => (d === 'ai' ? null : 'ai'))}
          title="一键将当前画布页（含笔迹与题目卡片）发给 AI 批改/点评，不离开画布"
          className={cn(
            'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors',
            openDrawer === 'ai'
              ? 'border-foreground bg-foreground text-background'
              : 'border-foreground/30 bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.13]',
          )}
        >
          <Sparkles className="h-3 w-3" />
          <span>发给 AI</span>
        </button>
        <button
          type="button"
          onClick={props.onQuoteBoard}
          title="引用选中节点或整板空间位置与媒体路径到对话"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border/55 bg-background px-1.5 text-[11px] font-medium text-foreground-secondary hover:border-border hover:text-foreground"
        >
          <MessageSquarePlus className="h-3 w-3" />
          <span>{props.selectedCount > 0 ? `引用 (${props.selectedCount})` : '引用画板'}</span>
        </button>
      </div>
    </div>
  )
}

/**
 * Compact non-intrusive top-right AI activity & `.canvas.json` save pill so users never have to leave
 * the Canvas page while waiting for AI grading/feedback to write back onto the board.
 */
export function BoardTopStatusOverlay({
  filePath,
  saveState,
}: {
  filePath?: string
  saveState: 'idle' | 'saving' | 'saved' | 'error'
}) {
  const isPopout = isCanvasPopoutWindowMode()
  const mainRunStatus = useUIStore((s) => s.runState.status)
  const mainStreamingId = useUIStore((s) => s.streamingAssistantId)
  const mainTimeline = useUIStore((s) => s.timelineItems)
  const mirroredAi = useCanvasStore((s) => s.mirroredAiRunState)
  const [expanded, setExpanded] = useState(false)

  const running = isPopout ? mirroredAi.running : Boolean(mainStreamingId || mainRunStatus === 'running')
  const latestReply = (() => {
    if (isPopout) return mirroredAi.lastReplyPreview || ''
    for (let i = mainTimeline.length - 1; i >= 0; i--) {
      const it = mainTimeline[i] as { role?: string; text?: string; content?: string }
      if (it?.role === 'assistant') {
        const raw = typeof it.text === 'string' ? it.text : typeof it.content === 'string' ? it.content : ''
        if (raw.trim()) return raw.trim().slice(0, 600)
      }
    }
    return ''
  })()

  const shortFileName = filePath ? filePath.split(/[\\/]/).pop() : null

  return (
    <div
      data-canvas-status-overlay="true"
      className="canvas-hide-on-capture pointer-events-none absolute right-3 top-2.5 z-30 flex max-w-[320px] flex-col items-end gap-1.5"
    >
      <div className="pointer-events-auto flex items-center gap-1.5">
        {shortFileName ? (
          <span
            title={`自动保存至 ${filePath}`}
            className="inline-flex h-6 max-w-[190px] items-center gap-1 rounded-lg border border-border/55 bg-background/88 px-2 font-mono text-[10px] text-foreground-secondary shadow-xs backdrop-blur-md"
          >
            <span
              className={cn(
                'h-1.5 w-1.5 shrink-0 rounded-full',
                saveState === 'saving'
                  ? 'bg-amber-500 animate-pulse'
                  : saveState === 'error'
                    ? 'bg-destructive'
                    : 'bg-emerald-500',
              )}
            />
            <span className="truncate">{shortFileName}</span>
          </span>
        ) : null}

        {running || latestReply ? (
          <div className="inline-flex h-6 items-center gap-1 rounded-lg border border-border/65 bg-background/92 px-2 text-[10.5px] text-foreground shadow-sm backdrop-blur-md">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1.5 hover:opacity-80"
            >
              {running ? (
                <Loader2 className="h-3 w-3 animate-spin text-foreground" />
              ) : (
                <Sparkles className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
              )}
              <span className="font-medium">{running ? 'AI 批改/生成中…' : 'AI 回复'}</span>
            </button>
            {running ? (
              <button
                type="button"
                onClick={() => {
                  void abortActiveAiRunFromCanvas()
                  toast.message('已发送停止指令')
                }}
                title="停止本次 AI 回复"
                className="ml-1 rounded bg-destructive/12 px-1.5 py-0.5 text-[10px] font-medium text-destructive hover:bg-destructive/20"
              >
                停止
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {expanded && latestReply ? (
        <div className="pointer-events-auto max-h-[210px] w-[300px] overflow-y-auto rounded-xl border border-border/70 bg-background/96 p-2.5 text-[11.5px] leading-relaxed text-foreground shadow-xl backdrop-blur-md">
          <div className="mb-1 flex items-center justify-between text-[10.5px] text-foreground-secondary">
            <span>最近一次 AI 回复</span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="rounded p-0.5 hover:bg-foreground/[0.06]"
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
