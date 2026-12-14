import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { reviewInputRegion, reviewWheelOwner } from '../canvas-navigation'
import type { ReviewSession } from './review-session'

export interface ReviewActions {
  cancelDrag: () => boolean
  cancelMeasure: () => boolean
  reset: () => void
  zoomBy: (factor: number) => void
}

export interface ReviewInteraction {
  actions: RefObject<ReviewActions>
}

/** Cancel the browser's own scrolling without swallowing an inactive card's wheel from the board. */
export function captureReviewWheel(event: WheelEvent) {
  const target = event.target
  if (!(target instanceof Element)) return
  const owner = reviewWheelOwner(target)
  if (owner === 'viewport' && target.closest('[data-review-scroll]') && !event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  if (owner !== 'tools') return
  const tools = target.closest<HTMLElement>('[data-review-tools]')
  if (tools && tools.scrollWidth > tools.clientWidth) {
    tools.scrollLeft += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  }
}

/** OrbitControls handles native target events before React's bubbling wheel handler. */
export function bindReviewZoom(canvas: HTMLCanvasElement, controls: { enableZoom: boolean }) {
  const allow = (event: Event) => {
    controls.enableZoom = event.type === 'pointerdown' || reviewWheelOwner(event.target) === 'viewport'
  }
  canvas.addEventListener('wheel', allow, { capture: true, passive: true })
  canvas.addEventListener('pointerdown', allow, true)
  return () => {
    canvas.removeEventListener('wheel', allow, true)
    canvas.removeEventListener('pointerdown', allow, true)
  }
}

/** Keyboard focus and pointer activation share one owner. Hover alone never transfers it. */
export function useReviewInput(body: RefObject<HTMLDivElement>, expanded: boolean, session: ReviewSession) {
  const actions = useRef<ReviewActions>(null)
  const [focused, setFocused] = useState(false)
  const active = expanded || focused
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    if (expanded && (document.activeElement === document.body ||
      element.closest('[data-board-stage]')?.contains(document.activeElement))) {
      element.focus({ preventScroll: true })
    }
    element.addEventListener('wheel', captureReviewWheel, { capture: true, passive: false })
    return () => element.removeEventListener('wheel', captureReviewWheel, true)
  }, [body, expanded])
  useLayoutEffect(() => {
    if (!active) return
    const blur = () => {
      actions.current?.cancelDrag()
      session.hover()
      setFocused(false)
    }
    // The board captures drags and prevents normal browser focus changes. Exit on the
    // initiating outside press, but never on a rejected second finger or a pointer move.
    const outside = (event: globalThis.PointerEvent) => {
      const el = body.current
      if (!el || !(event.target instanceof Node) || el.contains(event.target) ||
        (event.pointerType === 'touch' && !event.isPrimary)) return
      if (document.activeElement instanceof HTMLElement && el.contains(document.activeElement)) document.activeElement.blur()
      blur()
    }
    window.addEventListener('blur', blur)
    if (!expanded) window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('pointerdown', outside, true)
    }
  }, [body, session, active, expanded])

  function onPointerDownCapture(e: PointerEvent<HTMLDivElement>) {
    if (reviewInputRegion(e.target) === 'tools') return
    if (e.button !== 0 && !active) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    // This runs before the model's native pointerdown, so the first drag is already usable.
    e.currentTarget.focus({ preventScroll: true })
    setFocused(true)
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab') return
    const control = e.target !== e.currentTarget
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing &&
        !(e.target instanceof HTMLInputElement)) {
      const search = e.currentTarget.querySelector<HTMLInputElement>('input[type="search"]:enabled')
      if (search) {
        e.preventDefault()
        e.stopPropagation()
        search.focus({ preventScroll: true })
        search.select()
        return
      }
    }
    if (e.key === 'Escape') {
      if (e.repeat || e.nativeEvent.isComposing) {
        if (e.repeat && !e.nativeEvent.isComposing) e.preventDefault()
        e.stopPropagation()
        return
      }
      if (e.target instanceof HTMLInputElement) {
        if (e.target.type === 'search' && e.target.value) {
          e.stopPropagation() // Native search cancellation clears the field first.
          return
        }
        e.currentTarget.focus({ preventScroll: true })
      } else if (actions.current?.cancelDrag() || actions.current?.cancelMeasure()) {
        e.currentTarget.focus({ preventScroll: true })
      } else if (session.store.getState().selected) {
        session.select()
        e.currentTarget.focus({ preventScroll: true })
      } else if (expanded) {
        session.hover()
        return // The outer stage handles collapse, then comparison on a later press.
      } else {
        e.currentTarget.closest<HTMLElement>('[data-board-stage][tabindex], [data-canvas-surface-id][tabindex]')?.focus({ preventScroll: true })
        if (document.activeElement instanceof HTMLElement && e.currentTarget.contains(document.activeElement)) {
          document.activeElement.blur()
        }
        setFocused(false)
        session.hover()
      }
      e.preventDefault()
    } else if (!control && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.code === 'Space') {
        e.preventDefault()
        return // useSpacePanKey listens on window.
      }
      if (e.key === '0') actions.current?.reset()
      if (e.key === '+' || e.key === '=') actions.current?.zoomBy(1.2)
      if (e.key === '-') actions.current?.zoomBy(1 / 1.2)
    }
    e.stopPropagation()
  }

  return {
    actions, active,
    handlers: {
      onPointerDownCapture, onKeyDown,
      onWheel: (event: React.WheelEvent<HTMLDivElement>) => {
        if (reviewWheelOwner(event.target) !== 'board') event.stopPropagation()
      },
      onFocus: () => setFocused(true),
      onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        actions.current?.cancelDrag()
        setFocused(false)
      },
    },
  }
}

type Contact = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'clientX' | 'clientY' | 'button'>

/** A tap stays disqualified after a drag returns to its origin or the second finger lifts. */
export class ReviewGesture {
  private readonly pointers = new Map<number, Contact>()
  private start?: Contact
  private moved = false

  get active() { return this.pointers.size > 0 }
  has(pointerId: number) { return this.pointers.has(pointerId) }

  begin(e: Contact) {
    if (this.has(e.pointerId) || this.pointers.size >= 2 ||
      (this.active && (e.pointerType !== 'touch' || this.start?.pointerType !== 'touch'))) return false
    this.moved = this.active || e.button !== 0
    this.start = e
    this.pointers.set(e.pointerId, e)
    return true
  }

  move(e: Contact) {
    if (!this.start || !this.has(e.pointerId)) return false
    this.pointers.set(e.pointerId, e)
    if (Math.hypot(e.clientX - this.start.clientX, e.clientY - this.start.clientY) > 3) this.moved = true
    return this.moved
  }

  end(e: Contact) {
    if (!this.has(e.pointerId)) return false
    const tap = !this.move(e) && e.button === 0
    this.pointers.delete(e.pointerId)
    if (!this.active) this.start = undefined
    return tap
  }

  cancel(element: Element | null) {
    if (!this.active) return false
    const captured = Array.from(this.pointers.keys())
    this.start = undefined
    this.pointers.clear()
    for (const id of captured) {
      if (element?.hasPointerCapture?.(id)) element.releasePointerCapture(id)
    }
    return true
  }

  metrics() {
    const [a, b] = this.pointers.values()
    if (!b) return { clientX: a.clientX, clientY: a.clientY, distance: 0 }
    return {
      clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2,
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    }
  }
}
