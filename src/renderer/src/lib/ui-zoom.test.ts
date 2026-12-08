import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  applyUiZoom,
  createUiZoomWheelHandler,
  isInsideOwnZoomScope,
  matchUiZoomShortcut,
  normalizeUiZoom,
  onUiZoomChange,
  readUiZoom,
  stepUiZoom,
} from './ui-zoom'

describe('UI window zoom (#160)', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.style.zoom = ''
    document.documentElement.style.removeProperty('--ui-zoom')
  })

  afterEach(() => {
    localStorage.clear()
    document.documentElement.style.zoom = '1'
    document.documentElement.style.setProperty('--ui-zoom', '1')
    document.body.innerHTML = ''
  })

  it('normalizes, persists, applies CSS variables, and notifies subscribers across 70%-150%', () => {
    const seen: number[] = []
    const unsub = onUiZoomChange((z) => seen.push(z))

    expect(readUiZoom()).toBe(UI_ZOOM_DEFAULT)
    expect(applyUiZoom(1.3)).toBe(1.3)
    expect(readUiZoom()).toBe(1.3)
    expect(document.documentElement.style.zoom).toBe('1.3')
    expect(document.documentElement.style.getPropertyValue('--ui-zoom')).toBe('1.3')

    // Clamps out-of-range values
    expect(normalizeUiZoom(0.2)).toBe(UI_ZOOM_MIN)
    expect(normalizeUiZoom(3.5)).toBe(UI_ZOOM_MAX)
    expect(normalizeUiZoom(Number.NaN)).toBe(UI_ZOOM_DEFAULT)

    expect(stepUiZoom(1)).toBe(1.4)
    expect(stepUiZoom(1)).toBe(1.5)
    expect(stepUiZoom(1)).toBe(1.5)
    expect(stepUiZoom(0)).toBe(1)
    expect(stepUiZoom(-1)).toBe(0.9)
    expect(seen).toEqual([1.3, 1.4, 1.5, 1.5, 1, 0.9])

    unsub()
  })

  it('matches Ctrl/Cmd + (=, +, -, 0) including numpad keys and ignores plain/Alt chords', () => {
    const base = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '', code: '' }
    expect(matchUiZoomShortcut({ ...base, key: '=', code: 'Equal' })).toBe(1)
    expect(matchUiZoomShortcut({ ...base, shiftKey: true, key: '+', code: 'Equal' })).toBe(1)
    expect(matchUiZoomShortcut({ ...base, key: '+', code: 'NumpadAdd' })).toBe(1)
    expect(matchUiZoomShortcut({ ...base, key: '-', code: 'Minus' })).toBe(-1)
    expect(matchUiZoomShortcut({ ...base, key: '-', code: 'NumpadSubtract' })).toBe(-1)
    expect(matchUiZoomShortcut({ ...base, key: '0', code: 'Digit0' })).toBe(0)
    expect(matchUiZoomShortcut({ ...base, key: '0', code: 'Numpad0' })).toBe(0)
    expect(matchUiZoomShortcut({ ...base, ctrlKey: false, metaKey: true, key: '=', code: 'Equal' })).toBe(1)

    // Non-matching cases
    expect(matchUiZoomShortcut({ ...base, ctrlKey: false, key: '=', code: 'Equal' })).toBeNull()
    expect(matchUiZoomShortcut({ ...base, altKey: true, key: '=', code: 'Equal' })).toBeNull()
    expect(matchUiZoomShortcut({ ...base, shiftKey: true, key: '_', code: 'Minus' })).toBeNull()
    expect(matchUiZoomShortcut({ ...base, shiftKey: true, key: ')', code: 'Digit0' })).toBeNull()
  })

  it('damps continuous Ctrl+wheel streams while stepping immediately on a discrete mouse wheel notch', () => {
    let now = 1000
    const steps: Array<-1 | 1> = []
    const handler = createUiZoomWheelHandler((d) => steps.push(d), { now: () => now })
    const host = document.createElement('div')
    document.body.appendChild(host)

    // Discrete mouse wheel up (-100px): steps once immediately
    const e1 = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, cancelable: true })
    Object.defineProperty(e1, 'target', { value: host })
    handler(e1)
    expect(e1.defaultPrevented).toBe(true)
    expect(steps).toEqual([1])

    // Burst right after inside 90ms cooldown is damped
    now += 30
    const e2 = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, cancelable: true })
    Object.defineProperty(e2, 'target', { value: host })
    handler(e2)
    expect(steps).toEqual([1])

    // Small touchpad pinch deltas accumulate until threshold (40px)
    now += 120
    for (let i = 0; i < 3; i++) {
      const ev = new WheelEvent('wheel', { ctrlKey: true, deltaY: 12, cancelable: true })
      Object.defineProperty(ev, 'target', { value: host })
      handler(ev)
      now += 10
    }
    expect(steps).toEqual([1])

    const eTrigger = new WheelEvent('wheel', { ctrlKey: true, deltaY: 12, cancelable: true })
    Object.defineProperty(eTrigger, 'target', { value: host })
    handler(eTrigger)
    expect(steps).toEqual([1, -1])
  })

  it('skips local zoom surfaces (browser, canvas, lightbox, plot) and already-prevented events', () => {
    const onStep = vi.fn()
    const handler = createUiZoomWheelHandler(onStep)

    for (const html of [
      '<div data-browser-panel=""><span id="t"></span></div>',
      '<div data-board-stage=""><span id="t"></span></div>',
      '<div data-canvas-viewport=""><span id="t"></span></div>',
      '<div data-testid="image-lightbox"><span id="t"></span></div>',
      '<div class="uib-fplot-stage"><span id="t"></span></div>',
    ]) {
      document.body.innerHTML = html
      const target = document.getElementById('t')!
      expect(isInsideOwnZoomScope(target)).toBe(true)

      const ev = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, cancelable: true })
      Object.defineProperty(ev, 'target', { value: target })
      handler(ev)
      expect(ev.defaultPrevented).toBe(false)
    }
    expect(onStep).not.toHaveBeenCalled()
  })
})
