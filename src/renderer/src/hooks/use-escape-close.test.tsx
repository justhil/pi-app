import { fireEvent, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useEscapeClose } from './use-escape-close'

describe('useEscapeClose', () => {
  it('closes an open popover on Escape and ignores other keys', () => {
    const close = vi.fn()
    renderHook(() => useEscapeClose(true, close))
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('does nothing while closed', () => {
    const close = vi.fn()
    renderHook(() => useEscapeClose(false, close))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
  })

  it('closes only the most recently opened popover', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    renderHook(() => useEscapeClose(true, outer))
    const top = renderHook(() => useEscapeClose(true, inner))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
    top.unmount()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(outer).toHaveBeenCalledTimes(1)
  })
})
