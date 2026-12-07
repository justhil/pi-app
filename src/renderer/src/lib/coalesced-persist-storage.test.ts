import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCoalescedJSONStorage } from './coalesced-persist-storage'

function memoryStorage() {
  const data = new Map<string, string>()
  const setItem = vi.fn((k: string, v: string) => void data.set(k, v))
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem,
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size
    },
  } as unknown as Storage
  return { storage, setItem, data }
}

describe('createCoalescedJSONStorage', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('collapses a burst of writes into one write of the latest state', () => {
    const { storage, setItem, data } = memoryStorage()
    const s = createCoalescedJSONStorage<{ n: number }>(() => storage, { delayMs: 400, flushOn: null })!
    for (let n = 1; n <= 20; n++) {
      s.setItem('k', { state: { n }, version: 1 })
      vi.advanceTimersByTime(50)
    }
    expect(setItem).not.toHaveBeenCalled()
    // Reads see the pending value before it reaches storage.
    expect(s.getItem('k')).toEqual({ state: { n: 20 }, version: 1 })
    vi.advanceTimersByTime(400)
    expect(setItem).toHaveBeenCalledTimes(1)
    expect(JSON.parse(data.get('k')!)).toEqual({ state: { n: 20 }, version: 1 })
  })

  it('still writes during a long burst once maxWait passes', () => {
    const { storage, setItem } = memoryStorage()
    const s = createCoalescedJSONStorage<{ n: number }>(() => storage, { delayMs: 400, maxWaitMs: 1000, flushOn: null })!
    for (let n = 1; n <= 30; n++) {
      s.setItem('k', { state: { n }, version: 1 })
      vi.advanceTimersByTime(100)
    }
    expect(setItem.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(setItem.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('skips identical payloads and flushes on demand or page hide', () => {
    const { storage, setItem } = memoryStorage()
    const listeners: Record<string, () => void> = {}
    const target = { addEventListener: (type: string, fn: () => void) => void (listeners[type] = fn) } as unknown as Window
    const s = createCoalescedJSONStorage<{ n: number }>(() => storage, { flushOn: target })!
    s.setItem('k', { state: { n: 1 }, version: 1 })
    s.flush()
    expect(setItem).toHaveBeenCalledTimes(1)
    s.setItem('k', { state: { n: 1 }, version: 1 })
    s.flush()
    expect(setItem).toHaveBeenCalledTimes(1)
    s.setItem('k', { state: { n: 2 }, version: 1 })
    listeners.pagehide()
    expect(setItem).toHaveBeenCalledTimes(2)
  })

  it('keeps the in-memory state when the quota is exceeded', () => {
    const { storage } = memoryStorage()
    ;(storage as unknown as { setItem: () => void }).setItem = () => {
      throw new Error('QuotaExceededError')
    }
    const s = createCoalescedJSONStorage<{ n: number }>(() => storage, { flushOn: null })!
    s.setItem('k', { state: { n: 1 }, version: 1 })
    expect(() => s.flush()).not.toThrow()
  })
})
