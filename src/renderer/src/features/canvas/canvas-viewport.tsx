import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Minus, Plus, RotateCcw, Target } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { useTouchOwner } from './board-gestures'
import { isForcePanPointerEvent, reviewInputRegion, reviewWheelOwner, useSpacePanKey } from './canvas-navigation'

const MIN_SCALE = 0.25
const MAX_SCALE = 5

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(s.toFixed(3))))
}

/**
 * Lightweight pan/zoom stage for diagrams, SVGs, and images.
 * - Ctrl/Meta + wheel zooms smoothly toward the pointer.
 * - Pointer drag pans smoothly with grab feedback.
 * - Fit / 1:1 / +/- controls sit in a compact floating toolbar.
 */
export function CanvasViewport({
  children,
  className,
  toolbarExtra,
  resetKey,
  board,
}: {
  children: ReactNode
  className?: string
  toolbarExtra?: ReactNode
  /** Reset transform cleanly when the underlying content source changes. */
  resetKey?: string | number
  /** Read-only boards initially fit the pane and use unmodified wheel zoom just like the editing stage. */
  board?: {
    initial?: { x: number; y: number; scale: number }
    onChange?: (frame?: { x: number; y: number; scale: number }) => void
    focus?: { x: number; y: number; w: number; h: number }
  }
}) {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const followSize = useRef(!!board && !board.initial)
  const stage = !!board
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const spacePressed = useSpacePanKey(true)
  const acceptTouch = useTouchOwner()
  const fingers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ x: number; y: number; distance: number; scale: number; ox: number; oy: number } | null>(null)
  const dragOriginRef = useRef<{ x: number; y: number; ox: number; oy: number; pointer: number } | null>(null)

  const resetToOne = useCallback(() => {
    followSize.current = false
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const fitToView = useCallback(() => {
    const container = containerRef.current
    const content = contentRef.current
    if (!container || !content) {
      resetToOne()
      return
    }
    const cw = container.clientWidth - 32
    const ch = container.clientHeight - (stage ? 68 : 32)
    const iw = content.scrollWidth
    const ih = content.scrollHeight
    if (cw <= 0 || ch <= 0 || iw <= 0 || ih <= 0) {
      followSize.current = true
      return
    }
    followSize.current = true
    const next = Math.min(cw / iw, ch / ih, 1.5)
    setScale(stage ? Math.max(0.01, next) : clampScale(next))
    setOffset({ x: 0, y: stage ? -18 : 0 })
  }, [resetToOne, stage])

  const initial = board?.initial
  const onChange = board?.onChange
  const focus = board?.focus
  useLayoutEffect(() => {
    onChange?.(followSize.current ? undefined : { x: offset.x, y: offset.y, scale })
  }, [onChange, offset, scale])

  useLayoutEffect(() => {
    if (!stage || !containerRef.current) {
      resetToOne()
      return
    }
    if (initial) {
      followSize.current = false
      setScale(initial.scale)
      setOffset({ x: initial.x, y: initial.y })
    } else {
      fitToView()
      followSize.current = true
    }
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (followSize.current) fitToView()
    })
    observer.observe(containerRef.current)
    return () => observer.disconnect()
  }, [stage, initial, resetKey, resetToOne, fitToView])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!focus || !container) return
    const width = container.clientWidth, height = container.clientHeight
    if (!width || !height) return
    followSize.current = false
    const next = Math.max(.01, Math.min(1.6, (width - 60) / Math.max(1, focus.w), (height - 100) / Math.max(1, focus.h)))
    setScale(next)
    setOffset({ x: -focus.x * next, y: -focus.y * next })
  }, [focus])

  const zoomBy = useCallback((factor: number) => {
    followSize.current = false
    setScale(prev => stage ? Math.min(MAX_SCALE, Math.max(.01, prev * factor)) : clampScale(prev * factor))
  }, [stage])

  const onWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (reviewWheelOwner(e.target) !== 'board' || dragOriginRef.current || pinch.current) return
    if (!stage && !e.ctrlKey && !e.metaKey) return
    if (stage && e.target instanceof Element && e.target.closest('[data-canvas-scrollable="true"]') && !e.ctrlKey) return
    if (!e.deltaY) return
    if (e.cancelable) e.preventDefault()
    followSize.current = false
    const container = containerRef.current
    const factor = Math.exp(-Math.max(-1, Math.min(1, e.deltaY * (e.ctrlKey ? .008 : .0013))))
    setScale((prev) => {
      const next = stage ? Math.min(MAX_SCALE, Math.max(.01, prev * factor)) : clampScale(prev * factor)
      if (!container || next === prev) return next
      const rect = container.getBoundingClientRect()
      const cx = e.clientX - rect.left - rect.width / 2
      const cy = e.clientY - rect.top - rect.height / 2
      const ratio = next / prev
      setOffset((o) => ({
        x: cx - (cx - o.x) * ratio,
        y: cy - (cy - o.y) * ratio,
      }))
      return next
    })
  }, [stage])

  const startPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragOriginRef.current) return
    followSize.current = false
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragOriginRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, pointer: e.pointerId }
    setDragging(true)
  }

  // Capture-phase interceptor: middle-click, Ctrl+Left, and Space+Left ALWAYS pan the viewport
  // even when the pointer sits directly over child SVGs, images, or interactive elements.
  const onPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (target?.closest('[data-no-pan="true"]') || reviewInputRegion(target) === 'tools') return
    const forced = isForcePanPointerEvent(e, spacePressed)
    const inner = !forced && reviewInputRegion(target) === 'viewport'
    if (!acceptTouch(e, inner, e.width > 30 || e.height > 30)) return
    if (inner) return
    if (e.pointerType === 'touch' && !target?.closest('button, a, input, textarea, [data-canvas-scrollable]')) {
      const box = e.currentTarget.getBoundingClientRect()
      const points = fingers.current
      points.set(e.pointerId, { x: e.clientX, y: e.clientY })
      e.currentTarget.setPointerCapture?.(e.pointerId)
      if (points.size === 2) {
        const [a, b] = [...points.values()]
        pinch.current = { x: (a.x + b.x) / 2 - box.left - box.width / 2, y: (a.y + b.y) / 2 - box.top - box.height / 2,
          distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale, ox: offset.x, oy: offset.y }
        dragOriginRef.current = null
        followSize.current = false
        setDragging(true)
      }
    }
    if (forced) {
      e.preventDefault()
      e.stopPropagation()
      startPan(e)
    }
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || pinch.current) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, a, input, textarea, [data-no-pan="true"], [data-card-body]')) return
    startPan(e)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const points = fingers.current
    if (points.has(e.pointerId)) points.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const origin = pinch.current
    if (origin && points.size === 2) {
      const [a, b] = [...points.values()]
      const box = e.currentTarget.getBoundingClientRect()
      const s = origin.scale * Math.hypot(a.x - b.x, a.y - b.y) / origin.distance
      const next = stage ? Math.max(.01, Math.min(MAX_SCALE, s)) : clampScale(s)
      const ratio = next / origin.scale
      setScale(next)
      setOffset({
        x: (a.x + b.x) / 2 - box.left - box.width / 2 - (origin.x - origin.ox) * ratio,
        y: (a.y + b.y) / 2 - box.top - box.height / 2 - (origin.y - origin.oy) * ratio,
      })
      return
    }
    const start = dragOriginRef.current
    if (!start || e.pointerId !== start.pointer) return
    setOffset({
      x: start.ox + (e.clientX - start.x),
      y: start.oy + (e.clientY - start.y),
    })
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (fingers.current.delete(event.pointerId) && pinch.current && fingers.current.size < 2) {
      pinch.current = null
      setDragging(false)
    }
    if (dragOriginRef.current?.pointer !== event.pointerId) return
    dragOriginRef.current = null
    setDragging(false)
  }

  return (
    <div
      ref={containerRef}
      data-canvas-viewport=""
      data-viewport-scale={scale}
      style={{ touchAction: 'none' }}
      onWheel={onWheel}
      onPointerDownCapture={onPointerDownCapture}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      className={cn(
        'relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden bg-[var(--bg-base)]',
        dragging ? 'cursor-grabbing' : 'cursor-grab',
        className,
      )}
    >
      <div
        ref={contentRef}
        className={cn('flex max-w-none shrink-0 items-center justify-center', !stage && 'p-4')}
        style={{
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          transformOrigin: 'center center',
          transition: dragging || stage ? 'none' : 'transform 110ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {children}
      </div>

      {/* Floating zoom / pan control pill */}
      <div
        data-no-pan="true"
        className="absolute bottom-2.5 right-2.5 z-10 flex items-center gap-0.5 rounded-lg border border-border/55 bg-background/90 px-1 py-0.5 text-[11px] text-foreground-secondary shadow-sm backdrop-blur-sm"
      >
        <button
          type="button"
          onClick={() => zoomBy(1 / 1.2)}
          title={t('canvas:viewport.zoomOutTitle')}
          aria-label={t('canvas:viewport.zoomOut')}
          className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <Minus className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={resetToOne}
          title={t('canvas:viewport.reset100')}
          className="min-w-[42px] rounded px-1 text-center font-mono text-[10.5px] tabular-nums hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={() => zoomBy(1.2)}
          title={t('canvas:viewport.zoomInTitle')}
          aria-label={t('canvas:viewport.zoomIn')}
          className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <Plus className="h-3 w-3" />
        </button>
        <div className="mx-0.5 h-3.5 w-px bg-border/50" />
        <button
          type="button"
          onClick={fitToView}
          title={t('canvas:viewport.fit')}
          aria-label={t('canvas:viewport.fit')}
          className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <Target className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={resetToOne}
          title={t('canvas:viewport.resetView')}
          aria-label={t('canvas:viewport.resetView')}
          className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <RotateCcw className="h-3 w-3" />
        </button>
        {toolbarExtra ? (
          <>
            <div className="mx-0.5 h-3.5 w-px bg-border/50" />
            {toolbarExtra}
          </>
        ) : null}
      </div>
    </div>
  )
}
