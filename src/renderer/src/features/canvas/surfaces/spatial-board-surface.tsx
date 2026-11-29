import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { toast } from 'sonner'
import type {
  CanvasBoardNode,
  CanvasBoardPayload,
  CanvasBoardTone,
  CanvasBoardViewportState,
  CanvasMediaMarker,
  CanvasNodeRuntimeMeta,
  CanvasSurface,
} from '@shared/canvas-types'
import {
  AlertTriangle,
  Columns2,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Maximize2,
  MessageSquarePlus,
  Minus,
  Music,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  Video,
  X,
} from '@renderer/components/icons'
import { createPortal } from 'react-dom'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import {
  computeBoardBounds,
  computeBoardSpatialReport,
  computeEdgeGeometry,
  DEFAULT_NODE_SIZE,
  nodeRect,
} from '../board-layout'
import { quoteCanvasToComposer, useCanvasStore } from '../canvas-store'
import {
  CanvasAudioPlayer,
  CanvasVideoPlayer,
  formatMediaTime,
  inferMediaKindFromPath,
  useCanvasMediaUrl,
} from '../media-playback'

const MIN_ZOOM = 0.15
const MAX_ZOOM = 2.4
const ZOOM_STEP = 0.15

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
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100))
}

function BoardImageLightbox({
  image,
  onClose,
}: {
  image: { src: string; title?: string; filePath?: string } | null
  onClose: () => void
}) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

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

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.title || '图片放大预览'}
      onClick={onClose}
      onWheel={(e) => {
        e.preventDefault()
        setScale((s) => Math.min(4, Math.max(0.5, Math.round((s + (e.deltaY < 0 ? 0.2 : -0.2)) * 100) / 100)))
      }}
      className="fixed inset-0 z-[700] flex flex-col bg-black/82 p-4 text-white backdrop-blur-sm"
    >
      <div
        className="mx-auto flex w-full max-w-5xl shrink-0 items-center justify-between gap-3 pb-3 text-[12px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <div className="truncate font-medium text-white/95">{image.title || '图片预览'}</div>
          {image.filePath ? (
            <div className="truncate font-mono text-[10.5px] text-white/60">{image.filePath}</div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, Math.round((s - 0.25) * 100) / 100))}
            aria-label="缩小"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-white/10 hover:bg-white/20"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setScale(1)
              setOffset({ x: 0, y: 0 })
            }}
            className="h-7 rounded-md border border-white/15 bg-white/10 px-2 font-mono text-[11px] tabular-nums hover:bg-white/20"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(4, Math.round((s + 0.25) * 100) / 100))}
            aria-label="放大"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-white/10 hover:bg-white/20"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭放大预览"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-white/10 hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return
          setOffset({
            x: dragRef.current.ox + (e.clientX - dragRef.current.x),
            y: dragRef.current.oy + (e.clientY - dragRef.current.y),
          })
        }}
        onPointerUp={() => {
          dragRef.current = null
        }}
      >
        <img
          src={image.src}
          alt={image.title || 'zoomed image'}
          draggable={false}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transformOrigin: 'center center',
          }}
          className="max-h-[82vh] max-w-[88vw] cursor-grab rounded-lg object-contain shadow-2xl active:cursor-grabbing"
        />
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
        <span>{media.missing ? '图片文件缺失' : media.error}</span>
      </div>
    )
  }

  return (
    <div
      className="group/img relative flex h-full min-h-0 flex-col bg-[var(--bg-1)]/55"
      onPointerDown={(e) => e.stopPropagation()}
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
              title="放大查看图片"
              aria-label="放大查看图片"
              className="absolute bottom-2 right-2 inline-flex h-6 items-center gap-1 rounded-md border border-black/15 bg-black/65 px-2 text-[10.5px] font-medium text-white opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/img:opacity-100 hover:bg-black/80"
            >
              <Maximize2 className="h-2.5 w-2.5" />
              <span>放大</span>
            </button>
          </>
        ) : (
          <span className="text-[11px] text-foreground-secondary">加载中…</span>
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

function NodeTypeGlyph({ type }: { type: CanvasBoardNode['type'] }) {
  switch (type) {
    case 'audio':
      return <Music className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'video':
      return <Video className="h-3 w-3 shrink-0 text-foreground-secondary" />
    case 'image':
      return <ImageIcon className="h-3 w-3 shrink-0 text-foreground-secondary" />
    default:
      return <FileText className="h-3 w-3 shrink-0 text-foreground-secondary" />
  }
}

export function SpatialBoardSurface({ surface }: { surface: CanvasSurface }) {
  const payload = surface.payload as CanvasBoardPayload
  const nodes = useMemo(() => payload.nodes ?? [], [payload.nodes])
  const edges = useMemo(() => payload.edges ?? [], [payload.edges])
  const updateSurface = useCanvasStore((s) => s.updateSurface)
  const presentSurface = useCanvasStore((s) => s.presentSurface)
  const recordInteraction = useCanvasStore((s) => s.recordInteraction)
  const defaultTrustScope: 'user' | 'ai' = surface.source === 'user' ? 'user' : 'ai'

  const stageRef = useRef<HTMLDivElement>(null)
  const markerPrefix = `board-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 32, y: 32 })
  const [zoom, setZoom] = useState(1)
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 800, h: 520 })
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [dragFileOver, setDragFileOver] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title?: string; filePath?: string } | null>(null)

  // Transient 60fps interaction deltas (committed to Zustand on pointerup)
  const [panning, setPanning] = useState(false)
  const panOriginRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(null)
  const [movingIds, setMovingIds] = useState<string[]>([])
  const [moveDelta, setMoveDelta] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 })
  const moveRef = useRef<{ ids: string[]; startX: number; startY: number } | null>(null)
  const [resizingId, setResizingId] = useState<string | null>(null)
  const [resizeDelta, setResizeDelta] = useState<{ dw: number; dh: number }>({ dw: 0, dh: 0 })
  const resizeRef = useRef<{ id: string; startX: number; startY: number; baseW: number; baseH: number } | null>(null)

  // Live runtime meta map (duration, playback, natural dimensions, errors) flushed to store for `canvas_read`
  const runtimeMetaRef = useRef<Record<string, CanvasNodeRuntimeMeta>>({})
  const flushTimerRef = useRef<number | null>(null)
  const lastFlushedSigRef = useRef('')
  const lastAutoFitSigRef = useRef('')
  const userAdjustedViewportRef = useRef(false)
  const lastFocusNonceRef = useRef<number | undefined>(undefined)

  const latestFlushInputsRef = useRef({
    pan,
    zoom,
    stageSize,
    selectedIds,
  })
  latestFlushInputsRef.current = { pan, zoom, stageSize, selectedIds }

  const scheduleFlushInteraction = useCallback(() => {
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null
      const { pan: p, zoom: z, stageSize: ss, selectedIds: sel } = latestFlushInputsRef.current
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
      const nextPayload = {
        nodeRuntimeMeta: metaSnapshot,
        viewport,
        selectedNodeIds: sel,
        activePlayingNodeId: playingId,
      }
      const sig = JSON.stringify(nextPayload)
      if (sig === lastFlushedSigRef.current) return
      lastFlushedSigRef.current = sig
      recordInteraction(surface.id, nextPayload)
    }, 120)
  }, [recordInteraction, surface.id])

  useEffect(() => {
    scheduleFlushInteraction()
  }, [pan.x, pan.y, zoom, stageSize.w, stageSize.h, selectedIds, scheduleFlushInteraction])

  useEffect(
    () => () => {
      if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setStageSize({ w: r.width, h: r.height })
    }
    measure()
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const fitBounds = useCallback(
    (targetNodes: readonly CanvasBoardNode[]) => {
      const el = stageRef.current
      const w = el?.clientWidth || stageSize.w
      const h = el?.clientHeight || stageSize.h
      const bounds = computeBoardBounds(targetNodes)
      if (!bounds || w <= 0 || h <= 0) {
        setPan({ x: 32, y: 32 })
        setZoom(1)
        return
      }
      const pad = 44
      const scaleX = (w - pad * 2) / Math.max(1, bounds.width)
      const scaleY = (h - pad * 2) / Math.max(1, bounds.height)
      const nextZoom = clampZoom(Math.min(1, scaleX, scaleY))
      const nextX = (w - bounds.width * nextZoom) / 2 - bounds.minX * nextZoom
      const nextY = (h - bounds.height * nextZoom) / 2 - bounds.minY * nextZoom
      setZoom(nextZoom)
      setPan({ x: Math.round(nextX), y: Math.round(nextY) })
    },
    [stageSize.h, stageSize.w],
  )

  // Keep board cleanly framed as the Canvas panel animates/resizes until the user manually pans or zooms
  useEffect(() => {
    if (userAdjustedViewportRef.current || nodes.length === 0) return
    if (stageSize.w < 120 || stageSize.h < 120) return
    const bounds = computeBoardBounds(nodes)
    const sig = `${Math.round(stageSize.w)}x${Math.round(stageSize.h)}:${nodes.length}:${bounds?.minX},${bounds?.minY},${bounds?.width},${bounds?.height}`
    if (sig === lastAutoFitSigRef.current) return
    lastAutoFitSigRef.current = sig
    fitBounds(nodes)
  }, [fitBounds, nodes, stageSize.w, stageSize.h])

  // Honor AI `canvas_update({ focusNodeId })`
  useEffect(() => {
    if (!payload.focusNodeId || payload.focusNonce === lastFocusNonceRef.current) return
    lastFocusNonceRef.current = payload.focusNonce
    if (payload.focusNodeId === 'fit') {
      fitBounds(nodes)
      return
    }
    const target = nodes.find((n) => n.id === payload.focusNodeId)
    if (target) {
      fitBounds([target])
      setSelectedIds([target.id])
    }
  }, [fitBounds, nodes, payload.focusNodeId, payload.focusNonce])

  const liveSpatial = useMemo(
    () =>
      computeBoardSpatialReport(
        payload,
        runtimeMetaRef.current,
        { panX: pan.x, panY: pan.y, zoom, stageWidth: stageSize.w, stageHeight: stageSize.h },
        selectedIds,
      ),
    [payload, pan.x, pan.y, zoom, stageSize.w, stageSize.h, selectedIds],
  )

  const handleNodeRuntime = useCallback(
    (nodeId: string, meta: CanvasNodeRuntimeMeta) => {
      runtimeMetaRef.current[nodeId] = meta
      scheduleFlushInteraction()
    },
    [scheduleFlushInteraction],
  )

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect) return { x: 48, y: 48 }
      return {
        x: Math.round((clientX - rect.left - pan.x) / zoom),
        y: Math.round((clientY - rect.top - pan.y) / zoom),
      }
    },
    [pan.x, pan.y, zoom],
  )

  const addMediaFilesAt = useCallback(
    async (filePaths: string[], dropWorld?: { x: number; y: number }) => {
      const added: CanvasBoardNode[] = []
      const baseX = dropWorld?.x ?? Math.round((stageSize.w / 2 - pan.x) / zoom - 170)
      const baseY = dropWorld?.y ?? Math.round((stageSize.h / 2 - pan.y) / zoom - 110)

      for (let i = 0; i < filePaths.length; i++) {
        const fp = filePaths[i]
        const res = await ipcClient.invoke('canvas.media.register', {
          filePath: fp,
          trustScope: 'user',
        })
        if (!res?.ok || !res.absPath || !res.mediaKind) {
          toast.error(`跳过不支持或不可访问的文件：${fp.split(/[\\/]/).pop() || fp}`)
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
          title: String(res.fileName || fp.split(/[\\/]/).pop() || kind),
          filePath: String(res.absPath),
          trustScope: 'user',
        })
      }
      if (added.length > 0) {
        updateSurface(surface.id, { upsertNodes: added })
        setSelectedIds(added.map((n) => n.id))
        toast.success(`已按路径挂载 ${added.length} 个媒体到画板（未复制原文件）`)
      }
    },
    [pan.x, pan.y, stageSize.h, stageSize.w, surface.id, updateSurface, zoom],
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

  const addNoteCard = () => {
    const center = {
      x: Math.round((stageSize.w / 2 - pan.x) / zoom - 150),
      y: Math.round((stageSize.h / 2 - pan.y) / zoom - 90),
    }
    const id = `note-${Date.now().toString(36)}`
    updateSurface(surface.id, {
      upsertNodes: [
        {
          id,
          type: 'note',
          x: center.x,
          y: center.y,
          w: 280,
          h: 160,
          title: '便签',
          markdown: '双击或交给 AI 更新此卡片说明。',
          tone: 'amber',
          noteStyle: 'sticky',
        },
      ],
    })
    setSelectedIds([id])
  }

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

  // Allow Ctrl+V pasting a local media path when board stage is focused
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    const text = e.clipboardData?.getData('text/plain')?.trim()
    if (!text) return
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^["']|["']$/g, ''))
      .filter((l) => Boolean(inferMediaKindFromPath(l)))
    if (lines.length > 0) {
      e.preventDefault()
      void addMediaFilesAt(lines)
    }
  }

  const startNodeMove = (node: CanvasBoardNode, e: ReactPointerEvent) => {
    if (node.locked || e.button !== 0) return
    e.stopPropagation()
    const multiSelect = e.shiftKey || e.ctrlKey || e.metaKey
    const nextSel = multiSelect
      ? selectedIds.includes(node.id)
        ? selectedIds.filter((id) => id !== node.id)
        : [...selectedIds, node.id]
      : selectedIds.includes(node.id)
        ? selectedIds
        : [node.id]
    setSelectedIds(nextSel)

    // When dragging a group frame, carry every enclosed child node along smoothly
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
    moveRef.current = { ids, startX: e.clientX, startY: e.clientY }
    setMovingIds(ids)
    setMoveDelta({ dx: 0, dy: 0 })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const startNodeResize = (node: CanvasBoardNode, e: ReactPointerEvent) => {
    if (node.locked || e.button !== 0) return
    e.stopPropagation()
    const r = nodeRect(node)
    resizeRef.current = { id: node.id, startX: e.clientX, startY: e.clientY, baseW: r.w, baseH: r.h }
    setResizingId(node.id)
    setResizeDelta({ dw: 0, dh: 0 })
    stageRef.current?.setPointerCapture?.(e.pointerId)
  }

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return
    userAdjustedViewportRef.current = true
    setSelectedIds([])
    panOriginRef.current = { clientX: e.clientX, clientY: e.clientY, panX: pan.x, panY: pan.y }
    setPanning(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (moveRef.current) {
      setMoveDelta({
        dx: Math.round((e.clientX - moveRef.current.startX) / zoom),
        dy: Math.round((e.clientY - moveRef.current.startY) / zoom),
      })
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
      setPan({
        x: Math.round(panOriginRef.current.panX + (e.clientX - panOriginRef.current.clientX)),
        y: Math.round(panOriginRef.current.panY + (e.clientY - panOriginRef.current.clientY)),
      })
    }
  }

  const handleStagePointerUp = () => {
    if (moveRef.current) {
      const { ids } = moveRef.current
      const { dx, dy } = moveDelta
      moveRef.current = null
      setMovingIds([])
      setMoveDelta({ dx: 0, dy: 0 })
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        const patched: CanvasBoardNode[] = ids
          .map((id) => nodes.find((n) => n.id === id))
          .filter((n): n is CanvasBoardNode => Boolean(n))
          .map((n) => {
            const r = nodeRect(n)
            return { ...n, x: Math.round(r.x + dx), y: Math.round(r.y + dy) }
          })
        if (patched.length > 0) updateSurface(surface.id, { upsertNodes: patched })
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
        const target = nodes.find((n) => n.id === id)
        if (target) {
          updateSurface(surface.id, {
            upsertNodes: [{ ...target, w: Math.max(200, baseW + dw), h: Math.max(100, baseH + dh) }],
          })
        }
      }
      return
    }
    if (panOriginRef.current) {
      panOriginRef.current = null
      setPanning(false)
    }
  }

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
    const focusIds = explicitNodeIds && explicitNodeIds.length > 0 ? explicitNodeIds : selectedIds
    const chosen =
      focusIds.length > 0 ? liveSpatial.nodes.filter((n) => focusIds.includes(n.id)) : liveSpatial.nodes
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
      ...lines,
      ...(rels.length > 0 ? [`空间关系: ${rels.slice(0, 8).join('; ')}`] : []),
    ].join('\n')
    quoteCanvasToComposer(text, files)
    toast.success(`已引用 ${chosen.length} 个画板节点及空间上下文到输入框`)
  }

  // Compute live visual node rectangles including active drag/resize offsets so SVG edges follow smoothly at 60fps!
  const effectiveNodes = useMemo(
    () =>
      nodes.map((n) => {
        const r = nodeRect(n)
        const moved = movingIds.includes(n.id)
        const resized = resizingId === n.id
        return {
          ...n,
          x: moved ? r.x + moveDelta.dx : r.x,
          y: moved ? r.y + moveDelta.dy : r.y,
          w: resized ? Math.max(200, r.w + resizeDelta.dw) : r.w,
          h: resized ? Math.max(100, r.h + resizeDelta.dh) : r.h,
        }
      }),
    [nodes, movingIds, moveDelta.dx, moveDelta.dy, resizingId, resizeDelta.dw, resizeDelta.dh],
  )

  const effectiveById = useMemo(() => new Map(effectiveNodes.map((n) => [n.id, n])), [effectiveNodes])
  const groupNodes = useMemo(() => effectiveNodes.filter((n) => n.type === 'group'), [effectiveNodes])
  const cardNodes = useMemo(() => effectiveNodes.filter((n) => n.type !== 'group'), [effectiveNodes])

  return (
    <div
      data-canvas-surface-id={surface.id}
      tabIndex={0}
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
      {/* Top spatial workbench bar */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/35 px-3 text-[11px] text-foreground-secondary">
        <div className="flex min-w-0 items-center gap-2">
          <span className="rounded bg-[var(--bg-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase">BOARD</span>
          <span className="tabular-nums opacity-80">
            {cardNodes.length} 项{edges.length > 0 ? ` · ${edges.length} 连线` : ''}
          </span>
          {liveSpatial.overlaps.length > 0 ? (
            <button
              type="button"
              onClick={() => updateSurface(surface.id, { autoLayout: 'grid' })}
              title="检测到卡片重叠，点击一键整理"
              className="inline-flex h-5 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300"
            >
              <AlertTriangle className="h-3 w-3" />
              <span>{liveSpatial.overlaps.length} 处重叠 · 一键整理</span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => void pickMediaFiles()}
            title="按路径挂载本地语音/视频/图片（不复制原文件）"
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Plus className="h-3 w-3" />
            <span>媒体</span>
          </button>
          <button
            type="button"
            onClick={addNoteCard}
            title="添加文字便签卡"
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <FileText className="h-3 w-3" />
            <span>便签</span>
          </button>
          <button
            type="button"
            onClick={() => updateSurface(surface.id, { autoLayout: groupNodes.length > 0 ? 'storyboard' : 'grid' })}
            title="自动整理排版"
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Columns2 className="h-3 w-3" />
          </button>
          <div className="mx-0.5 h-3.5 w-px bg-border/50" />
          <button
            type="button"
            onClick={() => {
              userAdjustedViewportRef.current = true
              setZoom((z) => clampZoom(z - ZOOM_STEP))
            }}
            title="缩小"
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Minus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => {
              userAdjustedViewportRef.current = false
              fitBounds(nodes)
            }}
            title="适应全览"
            className="h-6 rounded-md px-1.5 font-mono text-[10.5px] tabular-nums hover:bg-foreground/[0.05] hover:text-foreground"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => {
              userAdjustedViewportRef.current = true
              setZoom((z) => clampZoom(z + ZOOM_STEP))
            }}
            title="放大"
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => {
              userAdjustedViewportRef.current = true
              setZoom(1)
              setPan({ x: 32, y: 32 })
            }}
            title="重置 100%"
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => quoteBoardContext()}
            title="引用选中节点或整板空间位置与媒体路径到对话"
            className="ml-1 inline-flex h-6 items-center gap-1 rounded-md border border-border/55 bg-background px-2 text-[11px] font-medium text-foreground-secondary hover:border-border hover:text-foreground"
          >
            <MessageSquarePlus className="h-3 w-3" />
            <span>{selectedIds.length > 0 ? `引用 (${selectedIds.length})` : '引用画板'}</span>
          </button>
        </div>
      </div>

      {/* Infinite dot-grid pan/zoom world */}
      <div
        ref={stageRef}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onWheel={(e) => {
          if (!stageRef.current) return
          e.preventDefault()
          userAdjustedViewportRef.current = true
          const rect = stageRef.current.getBoundingClientRect()
          const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
          const nextZoom = clampZoom(zoom * factor)
          const mx = e.clientX - rect.left
          const my = e.clientY - rect.top
          const wx = (mx - pan.x) / zoom
          const wy = (my - pan.y) / zoom
          setZoom(nextZoom)
          setPan({ x: Math.round(mx - wx * nextZoom), y: Math.round(my - wy * nextZoom) })
        }}
        style={{
          backgroundImage:
            'radial-gradient(circle, color-mix(in srgb, var(--text-secondary) 24%, transparent) 1px, transparent 1px)',
          backgroundSize: `${Math.max(12, 24 * zoom)}px ${Math.max(12, 24 * zoom)}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
        className={cn(
          'relative min-h-0 flex-1 select-none overflow-hidden bg-[var(--bg-1)]/40',
          panning ? 'cursor-grabbing' : 'cursor-grab',
        )}
      >
        {/* World plane */}
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
          className="absolute left-0 top-0"
        >
          {/* 1. Group frame containers (behind edges & content cards) */}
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
                    onClick={() => updateSurface(surface.id, { removeNodeIds: [grp.id] })}
                    title="移除分组框"
                    className="flex h-5 w-5 items-center justify-center rounded opacity-45 hover:bg-destructive/10 hover:text-destructive hover:opacity-100"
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

          {/* 2. Directed SVG edge curves (behind cards) */}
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
              const stroke = TONE_EDGE_STROKE[tone]
              const arrow = edge.arrow ?? 'end'
              return (
                <path
                  key={edge.id}
                  d={geom.path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.8}
                  strokeDasharray={edge.style === 'dashed' ? '6 4' : undefined}
                  markerEnd={arrow === 'end' || arrow === 'both' ? `url(#${markerPrefix}-${tone})` : undefined}
                  markerStart={arrow === 'both' ? `url(#${markerPrefix}-${tone})` : undefined}
                />
              )
            })}
          </svg>

          {/* 2b. Edge midpoint label pills rendered above cards so labels are never clipped in tight gaps */}
          <div className="pointer-events-none absolute left-0 top-0 z-[25]">
            {edges.map((edge) => {
              if (!edge.label) return null
              const fromNode = effectiveById.get(edge.from)
              const toNode = effectiveById.get(edge.to)
              if (!fromNode || !toNode) return null
              const geom = computeEdgeGeometry(fromNode, toNode, edge.fromSide ?? 'auto', edge.toSide ?? 'auto')
              return (
                <span
                  key={`lbl-${edge.id}`}
                  style={{ left: geom.labelX, top: geom.labelY }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md border border-[color:var(--composer-shell-border)] bg-[var(--bg-base)]/95 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground shadow-sm"
                >
                  {edge.label}
                </span>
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
                  e.stopPropagation()
                  if (!selectedIds.includes(node.id)) {
                    setSelectedIds(e.shiftKey ? [...selectedIds, node.id] : [node.id])
                  }
                }}
                className={cn(
                  'absolute flex flex-col overflow-hidden rounded-xl border bg-[var(--bg-base)] shadow-[var(--composer-shell-shadow)] transition-shadow',
                  selected ? 'z-20 border-foreground/45 ring-2 ring-foreground/15' : cn('z-10', TONE_CARD_ACCENT[tone]),
                )}
              >
                {/* Draggable node title bar */}
                <div
                  onPointerDown={(e) => startNodeMove(node, e)}
                  className="flex h-7 shrink-0 cursor-move items-center justify-between gap-1.5 border-b border-border/40 bg-[var(--bg-1)]/75 px-2.5 text-[11px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                    <NodeTypeGlyph type={node.type} />
                    <span className="truncate">{node.title || node.filePath?.split(/[\\/]/).pop() || node.id}</span>
                  </span>
                  <div
                    className="flex shrink-0 items-center gap-0.5"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {node.filePath ? (
                      <button
                        type="button"
                        onClick={() => void ipcClient.invoke('shell.showItemInFolder', { path: node.filePath })}
                        title="在文件夹中定位"
                        className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/75 hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <FolderOpen className="h-3 w-3" />
                      </button>
                    ) : null}
                    {node.type === 'image' && (node.filePath || node.src) ? (
                      <button
                        type="button"
                        onClick={() =>
                          presentSurface({
                            id: `image-${node.id}`,
                            title: node.title || node.id,
                            kind: 'image',
                            source: 'user',
                            sessionFile: surface.sessionFile ?? null,
                            payload: {
                              mode: 'single',
                              filePath: node.filePath,
                              src: node.src,
                              caption: node.caption,
                            },
                            focus: true,
                          })
                        }
                        title="单独展开可缩放图片视图"
                        className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/75 hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <Maximize2 className="h-2.5 w-2.5" />
                      </button>
                    ) : null}
                    {(node.type === 'audio' || node.type === 'video') && node.filePath ? (
                      <button
                        type="button"
                        onClick={() => {
                          const mediaKind = node.type === 'video' ? 'video' : 'audio'
                          presentSurface({
                            id: `media-${node.id}`,
                            title: node.title || node.id,
                            kind: 'media',
                            source: 'user',
                            sessionFile: surface.sessionFile ?? null,
                            payload: {
                              mode: 'single',
                              mediaKind,
                              filePath: node.filePath,
                              src: node.src,
                              title: node.title,
                              caption: node.caption,
                              markers: node.markers,
                              trustScope: node.trustScope ?? defaultTrustScope,
                            },
                            focus: true,
                          })
                        }}
                        title="单独展开精研播放视图"
                        className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/75 hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <Maximize2 className="h-2.5 w-2.5" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => quoteBoardContext([node.id])}
                      title="引用此节点到对话"
                      className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/75 hover:bg-foreground/[0.06] hover:text-foreground"
                    >
                      <MessageSquarePlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSurface(surface.id, { removeNodeIds: [node.id] })}
                      title="移出画板（不删除原文件）"
                      className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/65 hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Node body by type */}
                <div className="min-h-0 flex-1 overflow-auto">
                  {node.type === 'audio' ? (
                    <CanvasAudioPlayer
                      compact
                      filePath={node.filePath}
                      src={node.src}
                      trustScope={node.trustScope ?? defaultTrustScope}
                      title={node.title}
                      caption={node.caption}
                      markers={node.markers}
                      onAddMarker={(m) => patchNodeMarkers(node.id, (prev) => [...prev, m])}
                      onRemoveMarker={(mid) =>
                        patchNodeMarkers(node.id, (prev) => prev.filter((x) => x.id !== mid))
                      }
                      onRuntimeChange={(meta) => handleNodeRuntime(node.id, meta)}
                    />
                  ) : node.type === 'video' ? (
                    <CanvasVideoPlayer
                      compact
                      filePath={node.filePath}
                      src={node.src}
                      poster={node.poster}
                      trustScope={node.trustScope ?? defaultTrustScope}
                      title={node.title}
                      caption={node.caption}
                      markers={node.markers}
                      muted={node.muted}
                      loop={node.loop}
                      onAddMarker={(m) => patchNodeMarkers(node.id, (prev) => [...prev, m])}
                      onRemoveMarker={(mid) =>
                        patchNodeMarkers(node.id, (prev) => prev.filter((x) => x.id !== mid))
                      }
                      onCaptureFrame={(frameDataUrl, sec) => {
                        updateSurface(surface.id, {
                          upsertNodes: [
                            {
                              id: `frame-${node.id}-${Math.round(sec * 10)}`,
                              type: 'image',
                              title: `${node.title || node.id} @ ${formatMediaTime(sec)}`,
                              src: frameDataUrl,
                              caption: `截取自 ${node.title || node.id} (${formatMediaTime(sec)})`,
                              place: { relativeTo: node.id, side: 'right', gap: 28 },
                            },
                          ],
                          upsertEdges: [
                            {
                              id: `edge-${node.id}-frame-${Math.round(sec * 10)}`,
                              from: node.id,
                              to: `frame-${node.id}-${Math.round(sec * 10)}`,
                              label: `截帧 ${formatMediaTime(sec)}`,
                              style: 'dashed',
                            },
                          ],
                        })
                      }}
                      onRuntimeChange={(meta) => handleNodeRuntime(node.id, meta)}
                    />
                  ) : node.type === 'image' ? (
                    <ImageNodeBody
                      node={node}
                      trustScope={defaultTrustScope}
                      onRuntimeChange={(meta) => handleNodeRuntime(node.id, meta)}
                      onZoom={(src, title, filePath) => setLightboxImage({ src, title, filePath })}
                    />
                  ) : (
                    <div
                      className="studio-thin-scroll h-full overflow-y-auto px-3 py-2 text-[12px]"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <MarkdownView>{node.markdown || node.caption || ''}</MarkdownView>
                    </div>
                  )}
                </div>

                {/* Corner resize grip */}
                {!node.locked ? (
                  <div
                    onPointerDown={(e) => startNodeResize(node, e)}
                    title="拖动调整卡片尺寸"
                    className="absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize"
                  >
                    <svg viewBox="0 0 12 12" className="h-3 w-3 text-foreground-secondary/40">
                      <path d="M10 3 L3 10 M10 7 L7 10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>

        {/* Empty board guidance */}
        {nodes.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center">
            <div className="text-[13px] font-medium text-foreground">空间多模态画板就绪</div>
            <p className="max-w-[300px] text-[11.5px] leading-relaxed text-foreground-secondary">
              拖入本地语音、视频或图片（按路径挂载、不复制原文件），或让 AI 通过 canvas_present 在此按空间关系排布产出。
            </p>
          </div>
        ) : null}

        {/* Drag-and-drop overlay */}
        {dragFileOver ? (
          <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-foreground/35 bg-[var(--bg-base)]/85 backdrop-blur-sm">
            <Upload className="h-6 w-6 text-foreground/75" />
            <div className="text-[12.5px] font-medium text-foreground">松开以路径挂载到画板当前位置</div>
            <div className="text-[11px] text-foreground-secondary">支持音频 / 视频 / 图片 · 原生流式播放，不复制原文件</div>
          </div>
        ) : null}
      </div>

      <BoardImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  )
}
