const KEY = 'pi-desktop:ui-zoom'

export const UI_ZOOM_CHANGED_EVENT = 'pi-desktop:ui-zoom-changed'

export const UI_ZOOM_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5] as const
export const UI_ZOOM_MIN = UI_ZOOM_STEPS[0]
export const UI_ZOOM_MAX = UI_ZOOM_STEPS[UI_ZOOM_STEPS.length - 1]
export const UI_ZOOM_DEFAULT = 1

/** Clamp and snap any numeric scale to the nearest supported 10% step (0.7–1.5). */
export function normalizeUiZoom(value: number): number {
  if (!Number.isFinite(value)) return UI_ZOOM_DEFAULT
  const clamped = Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, value))
  const rounded = Math.round(clamped * 10) / 10
  return UI_ZOOM_STEPS.includes(rounded as (typeof UI_ZOOM_STEPS)[number]) ? rounded : UI_ZOOM_DEFAULT
}

export function readUiZoom(): number {
  const raw = localStorage.getItem(KEY)
  if (!raw) return UI_ZOOM_DEFAULT
  return normalizeUiZoom(Number(raw))
}

export type UiZoomChangeSource = 'init' | 'shortcut' | 'wheel' | 'hud' | 'settings'

export interface UiZoomChangeDetail {
  zoom: number
  source: UiZoomChangeSource
}

export function applyUiZoom(n: number, source: UiZoomChangeSource = 'settings'): number {
  const zoom = normalizeUiZoom(n)
  localStorage.setItem(KEY, String(zoom))
  document.documentElement.style.zoom = String(zoom)
  document.documentElement.style.setProperty('--ui-zoom', String(zoom))
  window.dispatchEvent(new CustomEvent<UiZoomChangeDetail>(UI_ZOOM_CHANGED_EVENT, { detail: { zoom, source } }))
  window.dispatchEvent(new Event('resize'))
  return zoom
}

/** Step UI zoom up (+1), down (-1), or reset to 100% (0). Returns the resulting zoom factor. */
export function stepUiZoom(direction: -1 | 0 | 1, source: UiZoomChangeSource = 'settings'): number {
  if (direction === 0) return applyUiZoom(UI_ZOOM_DEFAULT, source)
  const current = readUiZoom()
  const idx = UI_ZOOM_STEPS.indexOf(current as (typeof UI_ZOOM_STEPS)[number])
  const baseIdx = idx >= 0 ? idx : UI_ZOOM_STEPS.indexOf(UI_ZOOM_DEFAULT)
  const nextIdx = Math.min(UI_ZOOM_STEPS.length - 1, Math.max(0, baseIdx + direction))
  return applyUiZoom(UI_ZOOM_STEPS[nextIdx], source)
}

/** Subscribe to UI zoom changes across keyboard shortcuts, wheel, and Settings UI. */
export function onUiZoomChange(listener: (zoom: number, source: UiZoomChangeSource) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<Partial<UiZoomChangeDetail>>).detail
    const zoom = detail?.zoom ?? readUiZoom()
    const source: UiZoomChangeSource = detail?.source ?? 'settings'
    listener(zoom, source)
  }
  window.addEventListener(UI_ZOOM_CHANGED_EVENT, handler)
  return () => window.removeEventListener(UI_ZOOM_CHANGED_EVENT, handler)
}

/** Match Ctrl/Cmd + (= / + / - / 0) including numpad variants; returns direction or null. */
export function matchUiZoomShortcut(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>,
): -1 | 0 | 1 | null {
  const mod = event.ctrlKey || event.metaKey
  if (!mod || event.altKey) return null
  const key = event.key
  const code = event.code
  if (key === '+' || key === '=' || (!event.shiftKey && code === 'Equal') || code === 'NumpadAdd') return 1
  if (!event.shiftKey && (key === '-' || code === 'Minus' || code === 'NumpadSubtract')) return -1
  if (!event.shiftKey && (key === '0' || code === 'Digit0' || code === 'Numpad0')) return 0
  return null
}

/**
 * Create a damped Ctrl/Cmd+wheel zoom handler with deadzone & step cooldown so discrete mouse
 * notches step cleanly while continuous touchpad pinch streams never overshoot to max zoom.
 */
export function createUiZoomWheelHandler(
  onStep: (direction: -1 | 1) => void = (dir) => stepUiZoom(dir, 'wheel'),
  opts?: { thresholdPx?: number; cooldownMs?: number; resetGapMs?: number; now?: () => number },
): (event: WheelEvent) => void {
  const thresholdPx = opts?.thresholdPx ?? 40
  const cooldownMs = opts?.cooldownMs ?? 90
  const resetGapMs = opts?.resetGapMs ?? 240
  const getNow = opts?.now ?? (() => Date.now())
  let accum = 0
  let lastEventAt = 0
  let lastStepAt = -Infinity

  return (event: WheelEvent) => {
    if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey) || event.altKey) return
    if (event.deltaY === 0) return
    if (isInsideOwnZoomScope(event.target)) return
    event.preventDefault()

    const now = getNow()
    const normalizedDy =
      event.deltaMode === 1
        ? event.deltaY * 33
        : event.deltaMode === 2
          ? event.deltaY * 400
          : event.deltaY
    if (now - lastEventAt > resetGapMs || (accum !== 0 && Math.sign(accum) !== Math.sign(normalizedDy))) {
      accum = 0
    }
    lastEventAt = now
    if (now - lastStepAt < cooldownMs) return

    accum += normalizedDy
    if (Math.abs(accum) < thresholdPx) return
    const direction: -1 | 1 = accum < 0 ? 1 : -1
    accum = 0
    lastStepAt = now
    onStep(direction)
  }
}

/** Elements that handle their own zoom shortcuts or Ctrl+wheel gestures and must not trigger window UI zoom. */
const OWN_ZOOM_SELECTOR = [
  '[data-browser-panel]',
  '[data-board-stage]',
  '[data-board-lightbox]',
  '[data-testid="image-lightbox"]',
  '[data-canvas-viewport]',
  '[data-ui-zoom-hud]',
  '.uib-fplot-stage',
].join(', ')

export function isInsideOwnZoomScope(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest(OWN_ZOOM_SELECTOR) !== null
}
