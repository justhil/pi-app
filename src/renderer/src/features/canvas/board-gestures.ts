import { useEffect, useRef, type PointerEvent as PointerPress } from 'react'

/** A second contact on a different card cannot start a simultaneous gesture.
 * The original target owns the sequence even when a finger leaves its bounds. */
export class TouchOwner {
  private owner?: Element | null
  private readonly active = new Set<number>()
  private readonly blocked = new Set<number>()

  accept(pointer: number, viewport: Element | null, palm: boolean) {
    if (palm || (this.active.size && this.owner !== viewport)) {
      this.blocked.add(pointer)
      return false
    }
    this.active.add(pointer)
    this.owner = viewport
    return true
  }

  ignores(pointer: number) { return this.blocked.has(pointer) }

  release(pointer: number) {
    this.active.delete(pointer)
    if (!this.active.size) this.owner = undefined
    return this.blocked.delete(pointer)
  }

  reset() {
    this.active.clear()
    this.blocked.clear()
    this.owner = undefined
  }
}

export function useTouchOwner() {
  const partition = useRef(new TouchOwner())
  useEffect(() => {
    const touches = partition.current
    const release = (event: PointerEvent) => {
      if (event.pointerType === 'touch' && touches.release(event.pointerId)) event.stopPropagation()
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' && touches.ignores(event.pointerId)) event.stopPropagation()
    }
    const clear = () => touches.reset()
    window.addEventListener('pointermove', move, { capture: true, passive: true })
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('blur', clear)
      clear()
    }
  }, [])

  return (event: PointerPress, inner: boolean, palm = false) => {
    if (event.pointerType !== 'touch') return true
    const view = inner && event.target instanceof Element ? event.target.closest('[data-review-view]') : null
    if (partition.current.accept(event.pointerId, view, palm)) return true
    event.preventDefault()
    event.stopPropagation()
    return false
  }
}
