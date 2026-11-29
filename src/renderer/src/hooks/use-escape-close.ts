import { useEffect, useRef } from 'react'

/**
 * Esc closes a click-away popover (menus drawn over a `fixed inset-0` catcher), the way dialogs
 * already close. Only the most recently opened popover reacts.
 */
const stack: Array<{ current: () => void }> = []

export function useEscapeClose(open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open) return
    stack.push(closeRef)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (stack[stack.length - 1] !== closeRef) return
      e.preventDefault()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      const i = stack.lastIndexOf(closeRef)
      if (i >= 0) stack.splice(i, 1)
    }
  }, [open])
}
