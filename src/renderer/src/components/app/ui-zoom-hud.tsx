import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Minus, Plus, RotateCcw } from '@renderer/components/icons'
import {
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  applyUiZoom,
  onUiZoomChange,
  readUiZoom,
  stepUiZoom,
} from '@renderer/lib/ui-zoom'
import { cn } from '@renderer/lib/utils'

const AUTO_HIDE_MS = 1800
const LEAVE_HIDE_MS = 900
const UNMOUNT_AFTER_FADE_MS = 220
const HUD_WHEEL_THRESHOLD_PX = 40
const HUD_WHEEL_COOLDOWN_MS = 90
const HUD_WHEEL_RESET_GAP_MS = 240

/**
 * Floating zoom HUD that fades in on Ctrl/Cmd + (=/-/0) or Ctrl + wheel.
 * Hovering or focusing pauses dismissal (even mid-fade) and allows direct mouse clicks or wheel steps.
 * Outer anchor tracks fixed screen pixels while inner pill counter-scales `1 / --ui-zoom`, so buttons
 * never shift under the pointer while clicking + / - across 70%–150%.
 */
export function UiZoomHud() {
  const { t } = useTranslation()
  const [zoom, setZoom] = useState(readUiZoom)
  const [mounted, setMounted] = useState(false)
  const [visible, setVisible] = useState(false)
  const [hovered, setHovered] = useState(false)

  const pillRef = useRef<HTMLDivElement>(null)
  const hideTimerRef = useRef<number | null>(null)
  const unmountTimerRef = useRef<number | null>(null)
  const enterFrameRef = useRef<number | null>(null)
  const hoveredRef = useRef(false)
  const focusedRef = useRef(false)

  const clearTimers = useCallback(() => {
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
    if (unmountTimerRef.current != null) {
      window.clearTimeout(unmountTimerRef.current)
      unmountTimerRef.current = null
    }
    if (enterFrameRef.current != null) {
      window.cancelAnimationFrame(enterFrameRef.current)
      enterFrameRef.current = null
    }
  }, [])

  const scheduleHide = useCallback((delayMs: number) => {
    if (hideTimerRef.current != null) window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      if (hoveredRef.current || focusedRef.current) return
      setVisible(false)
      if (unmountTimerRef.current != null) window.clearTimeout(unmountTimerRef.current)
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null
        if (hoveredRef.current || focusedRef.current) return
        setMounted(false)
      }, UNMOUNT_AFTER_FADE_MS)
    }, delayMs)
  }, [])

  const reveal = useCallback(
    (nextZoom: number) => {
      setZoom(nextZoom)
      if (unmountTimerRef.current != null) {
        window.clearTimeout(unmountTimerRef.current)
        unmountTimerRef.current = null
      }
      setMounted((wasMounted) => {
        if (wasMounted) {
          setVisible(true)
        } else {
          if (enterFrameRef.current != null) window.cancelAnimationFrame(enterFrameRef.current)
          enterFrameRef.current = window.requestAnimationFrame(() => {
            enterFrameRef.current = null
            setVisible(true)
          })
        }
        return true
      })
      if (!hoveredRef.current && !focusedRef.current) {
        scheduleHide(AUTO_HIDE_MS)
      }
    },
    [scheduleHide],
  )

  useEffect(() => {
    const unsub = onUiZoomChange((nextZoom, source) => {
      setZoom(nextZoom)
      if (source === 'init' || source === 'settings') return
      reveal(nextZoom)
    })
    return () => {
      unsub()
      clearTimers()
    }
  }, [clearTimers, reveal])

  // Non-passive native wheel listener on the HUD so scrolling over the pill adjusts zoom smoothly
  // without scrolling the document behind it or triggering passive-listener warnings.
  useEffect(() => {
    const el = pillRef.current
    if (!mounted || !el) return
    let accum = 0
    let lastEventAt = 0
    let lastStepAt = -Infinity
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return
      event.preventDefault()
      event.stopPropagation()
      const now = Date.now()
      const dy =
        event.deltaMode === 1
          ? event.deltaY * 33
          : event.deltaMode === 2
            ? event.deltaY * 400
            : event.deltaY
      if (now - lastEventAt > HUD_WHEEL_RESET_GAP_MS || (accum !== 0 && Math.sign(accum) !== Math.sign(dy))) {
        accum = 0
      }
      lastEventAt = now
      if (now - lastStepAt < HUD_WHEEL_COOLDOWN_MS) return
      accum += dy
      if (Math.abs(accum) < HUD_WHEEL_THRESHOLD_PX) return
      const dir: -1 | 1 = accum < 0 ? 1 : -1
      accum = 0
      lastStepAt = now
      stepUiZoom(dir, 'hud')
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [mounted])

  if (!mounted) return null

  const pct = Math.round(zoom * 100)
  const atMin = zoom <= UI_ZOOM_MIN
  const atMax = zoom >= UI_ZOOM_MAX
  const atDefault = zoom === UI_ZOOM_DEFAULT
  const interactive = hovered || focusedRef.current

  return (
    <div
      className="pointer-events-none fixed z-[550]"
      style={{
        top: 'calc(46px / var(--ui-zoom, 1))',
        right: 'calc(16px / var(--ui-zoom, 1))',
      }}
    >
      <div
        ref={pillRef}
        data-ui-zoom-hud=""
        data-testid="ui-zoom-hud"
        data-visible={visible ? 'true' : 'false'}
        role="status"
        aria-live="polite"
        aria-label={t('settings:appearance.zoom')}
        onMouseEnter={() => {
          hoveredRef.current = true
          setHovered(true)
          clearTimers()
          setVisible(true)
        }}
        onMouseLeave={() => {
          hoveredRef.current = false
          setHovered(false)
          if (!focusedRef.current) scheduleHide(LEAVE_HIDE_MS)
        }}
        onFocusCapture={() => {
          focusedRef.current = true
          clearTimers()
          setVisible(true)
        }}
        onBlurCapture={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          focusedRef.current = false
          if (!hoveredRef.current) scheduleHide(LEAVE_HIDE_MS)
        }}
        className={cn(
          'ui-zoom-hud electron-no-drag pointer-events-auto flex items-center gap-0.5 rounded-full border border-border/75 bg-[var(--surface-elevated,var(--bg-base))]/95 p-1 text-foreground shadow-lg backdrop-blur-md transition-[opacity,transform] duration-200 ease-out',
          visible ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0',
        )}
        style={{
          zoom: 'calc(1 / var(--ui-zoom, 1))',
        }}
      >
        <button
          type="button"
          data-testid="ui-zoom-hud-out"
          disabled={atMin}
          aria-label={t('settings:appearance.zoomOut')}
          title={t('settings:appearance.zoomOut')}
          onClick={() => stepUiZoom(-1, 'hud')}
          className={cn(
            'flex h-6 w-6 items-center justify-center rounded-full text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-30',
            !interactive && 'opacity-75',
          )}
        >
          <Minus className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>

        <button
          type="button"
          data-testid="ui-zoom-hud-value"
          aria-label={t('settings:appearance.zoomReset')}
          title={atDefault ? `${pct}%` : t('settings:appearance.zoomReset')}
          onClick={() => applyUiZoom(UI_ZOOM_DEFAULT, 'hud')}
          className="flex h-6 w-[46px] items-center justify-center rounded-full font-mono text-[12px] font-medium tabular-nums text-foreground transition-colors hover:bg-[var(--bg-hover)]"
        >
          {pct}%
        </button>

        <button
          type="button"
          data-testid="ui-zoom-hud-in"
          disabled={atMax}
          aria-label={t('settings:appearance.zoomIn')}
          title={t('settings:appearance.zoomIn')}
          onClick={() => stepUiZoom(1, 'hud')}
          className={cn(
            'flex h-6 w-6 items-center justify-center rounded-full text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-30',
            !interactive && 'opacity-75',
          )}
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>

        <button
          type="button"
          data-testid="ui-zoom-hud-reset"
          disabled={atDefault}
          aria-label={t('settings:appearance.zoomReset')}
          title={t('settings:appearance.zoomReset')}
          onClick={() => applyUiZoom(UI_ZOOM_DEFAULT, 'hud')}
          className="flex h-6 w-6 items-center justify-center rounded-full text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
        >
          <RotateCcw className="h-3 w-3" strokeWidth={1.8} />
        </button>
      </div>
    </div>
  )
}
