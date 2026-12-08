import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyUiZoom, readUiZoom, stepUiZoom } from '@renderer/lib/ui-zoom'
import { UiZoomHud } from './ui-zoom-hud'

describe('UiZoomHud floating indicator (#160)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    document.documentElement.style.zoom = '1'
    document.documentElement.style.setProperty('--ui-zoom', '1')
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
    localStorage.clear()
  })

  it('stays hidden on init and settings edits, and fades in/out on shortcut or wheel zoom', () => {
    render(<UiZoomHud />)
    expect(screen.queryByTestId('ui-zoom-hud')).toBeNull()

    act(() => {
      applyUiZoom(1.1, 'init')
    })
    expect(screen.queryByTestId('ui-zoom-hud')).toBeNull()

    act(() => {
      applyUiZoom(1.2, 'settings')
    })
    expect(screen.queryByTestId('ui-zoom-hud')).toBeNull()

    act(() => {
      stepUiZoom(1, 'shortcut')
    })
    const hud = screen.getByTestId('ui-zoom-hud')
    expect(hud).toHaveAttribute('data-visible', 'true')
    expect(screen.getByTestId('ui-zoom-hud-value')).toHaveTextContent('130%')

    // Auto-fades out after delay and unmounts after fade duration
    act(() => {
      vi.advanceTimersByTime(1850)
    })
    expect(screen.getByTestId('ui-zoom-hud')).toHaveAttribute('data-visible', 'false')

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(screen.queryByTestId('ui-zoom-hud')).toBeNull()
  })

  it('pauses auto-hide while hovered, rescues mid-fade, and adjusts zoom via mouse buttons and wheel', () => {
    render(<UiZoomHud />)

    act(() => {
      stepUiZoom(1, 'wheel')
    })
    expect(screen.getByTestId('ui-zoom-hud-value')).toHaveTextContent('110%')

    // Begin fading out, then catch with mouse enter
    act(() => {
      vi.advanceTimersByTime(1850)
    })
    expect(screen.getByTestId('ui-zoom-hud')).toHaveAttribute('data-visible', 'false')

    fireEvent.mouseEnter(screen.getByTestId('ui-zoom-hud'))
    expect(screen.getByTestId('ui-zoom-hud')).toHaveAttribute('data-visible', 'true')

    // Stays visible indefinitely while hovered
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.getByTestId('ui-zoom-hud')).toHaveAttribute('data-visible', 'true')

    // Mouse buttons work directly
    fireEvent.click(screen.getByTestId('ui-zoom-hud-in'))
    expect(readUiZoom()).toBe(1.2)
    expect(screen.getByTestId('ui-zoom-hud-value')).toHaveTextContent('120%')

    fireEvent.click(screen.getByTestId('ui-zoom-hud-out'))
    expect(readUiZoom()).toBe(1.1)

    // Direct wheel scrolling on the HUD steps zoom without Ctrl
    const wheelEv = new WheelEvent('wheel', { deltaY: -100, cancelable: true })
    act(() => {
      screen.getByTestId('ui-zoom-hud').dispatchEvent(wheelEv)
    })
    expect(wheelEv.defaultPrevented).toBe(true)
    expect(readUiZoom()).toBe(1.2)

    fireEvent.click(screen.getByTestId('ui-zoom-hud-reset'))
    expect(readUiZoom()).toBe(1)
    expect(screen.getByTestId('ui-zoom-hud-value')).toHaveTextContent('100%')
    expect(screen.getByTestId('ui-zoom-hud-reset')).toBeDisabled()

    // Leaving fades out cleanly
    fireEvent.mouseLeave(screen.getByTestId('ui-zoom-hud'))
    act(() => {
      vi.advanceTimersByTime(950)
    })
    expect(screen.getByTestId('ui-zoom-hud')).toHaveAttribute('data-visible', 'false')
    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(screen.queryByTestId('ui-zoom-hud')).toBeNull()
  })
})
