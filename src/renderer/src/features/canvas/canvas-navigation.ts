import { useEffect, useState } from 'react'

/** Pixels the pointer must move before a card click becomes a card drag (prevents accidental jitter). */
export const NODE_DRAG_DEADZONE_PX = 4

export interface PointerLikeEvent {
  button: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/**
 * Unified global pan trigger that works ANYWHERE on a canvas (including directly over cards,
 * images, audio/video players, notes, or diagrams):
 * - Middle mouse button drag (`button === 1`)
 * - `Ctrl + Left-click` drag (multi-select is reserved for `Shift + Left-click`)
 * - `Space + Left-click` drag
 */
export function isForcePanPointerEvent(e: PointerLikeEvent, spacePressed: boolean): boolean {
  if (e.button === 1) return true
  if (e.button === 0 && e.ctrlKey && !e.shiftKey) return true
  if (e.button === 0 && spacePressed) return true
  return false
}

function reviewRegion(target: EventTarget | null) {
  return target instanceof Element ? target.closest('[data-review-tools],[data-review-view]') : null
}

/** Only static review content can take over navigation. Live pixels have no input target. */
export function reviewInputRegion(target: EventTarget | null): 'tools' | 'viewport' | null {
  const region = reviewRegion(target)
  if (!region) return null
  return region.hasAttribute('data-review-tools') ? 'tools' : 'viewport'
}

export function reviewWheelOwner(target: EventTarget | null): 'tools' | 'viewport' | 'board' {
  const region = reviewRegion(target)
  if (region?.hasAttribute('data-review-tools')) return 'tools'
  return region?.getAttribute('data-review-active') === 'true' ? 'viewport' : 'board'
}

/**
 * Decide whether a wheel event inside a board should scroll a scrollable card body
 * (e.g. a long Markdown note) instead of zooming the entire stage.
 * Holding `Ctrl` / `Meta` always overrides scrolling to zoom the canvas.
 */
export function shouldLetTargetScrollOnWheel(
  target: EventTarget | null,
  deltaY: number,
  deltaX: number,
  stopAt: HTMLElement | null,
): boolean {
  if (!(target instanceof HTMLElement)) return false
  let cur: HTMLElement | null = target
  while (cur && cur !== stopAt) {
    if (cur.dataset.canvasScrollable === 'true') {
      const canScrollY =
        Math.abs(deltaY) > 0 &&
        cur.scrollHeight > cur.clientHeight + 2 &&
        ((deltaY < 0 && cur.scrollTop > 0) ||
          (deltaY > 0 && cur.scrollTop + cur.clientHeight < cur.scrollHeight - 1))
      const canScrollX =
        Math.abs(deltaX) > 0 &&
        cur.scrollWidth > cur.clientWidth + 2 &&
        ((deltaX < 0 && cur.scrollLeft > 0) ||
          (deltaX > 0 && cur.scrollLeft + cur.clientWidth < cur.scrollWidth - 1))
      if (canScrollY || canScrollX) return true
    }
    cur = cur.parentElement
  }
  return false
}

/**
 * Compute new `(panX, panY)` when zooming from `zoom` to `nextZoom` so the world point
 * under `(clientX, clientY)` stays pinned under the cursor with zero drift.
 */
export function computePointerAnchoredPan(input: {
  clientX: number
  clientY: number
  rectLeft: number
  rectTop: number
  panX: number
  panY: number
  zoom: number
  nextZoom: number
}): { x: number; y: number } {
  const mx = input.clientX - input.rectLeft
  const my = input.clientY - input.rectTop
  const wx = (mx - input.panX) / input.zoom
  const wy = (my - input.panY) / input.zoom
  return {
    x: Math.round(mx - wx * input.nextZoom),
    y: Math.round(my - wy * input.nextZoom),
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return Boolean(target.closest('[contenteditable="true"]'))
}

/**
 * Tracks Spacebar hold for temporary hand-pan mode without interfering with typing
 * in inputs, textareas, or the Composer `contentEditable` editor.
 */
export function useSpacePanKey(active: boolean): boolean {
  const [spacePressed, setSpacePressed] = useState(false)

  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      setSpacePressed(false)
      return
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      if (isEditableElement(e.target) || (e.target instanceof Element && e.target.closest('button,[role="button"]'))) return
      setSpacePressed(true)
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false)
    }
    const onBlur = () => setSpacePressed(false)

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [active])

  return spacePressed
}
