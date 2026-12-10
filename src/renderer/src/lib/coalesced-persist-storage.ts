import type { PersistStorage, StorageValue } from 'zustand/middleware'

type FlushTarget = Pick<Window, 'addEventListener'>

export type CoalescedPersistStorage<S> = PersistStorage<S> & {
  /** Write anything still pending right now (before another window reads the same key). */
  flush: () => void
}

/**
 * JSON persist storage that coalesces bursts of writes. zustand's `persist` serializes and writes
 * the whole partialized state on every `set`; for large states (canvas strokes) that is a
 * synchronous stringify + localStorage write per pointer-driven update. Here a burst collapses to
 * one write `delayMs` after it settles (at most `maxWaitMs` after it began), identical payloads are
 * not written again, and pending data is written on `pagehide` / `beforeunload`.
 */
export function createCoalescedJSONStorage<S>(
  getStorage: () => Storage,
  opts: { delayMs?: number; maxWaitMs?: number; flushOn?: FlushTarget | null } = {},
): CoalescedPersistStorage<S> | undefined {
  let storage: Storage
  try {
    storage = getStorage()
  } catch {
    return undefined
  }
  const delayMs = opts.delayMs ?? 400
  const maxWaitMs = opts.maxWaitMs ?? 2000
  const pending = new Map<string, StorageValue<S>>()
  const lastWritten = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let burstStartedAt = 0

  const flush = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    burstStartedAt = 0
    for (const [name, value] of pending) {
      const text = JSON.stringify(value)
      if (lastWritten.get(name) === text) continue
      try {
        storage.setItem(name, text)
        lastWritten.set(name, text)
      } catch {
        /* quota exceeded or storage unavailable: the in-memory state stays authoritative */
      }
    }
    pending.clear()
  }

  const target = opts.flushOn === undefined ? (typeof window !== 'undefined' ? window : null) : opts.flushOn
  target?.addEventListener('pagehide', flush)
  target?.addEventListener('beforeunload', flush)

  return {
    flush,
    getItem: (name) => {
      const queued = pending.get(name)
      if (queued) return queued
      const raw = storage.getItem(name)
      if (raw === null) return null
      lastWritten.set(name, raw)
      return JSON.parse(raw) as StorageValue<S>
    },
    setItem: (name, value) => {
      pending.set(name, value)
      const now = Date.now()
      if (!burstStartedAt) burstStartedAt = now
      if (timer !== null) clearTimeout(timer)
      const wait = Math.max(0, Math.min(delayMs, burstStartedAt + maxWaitMs - now))
      timer = setTimeout(flush, wait)
    },
    removeItem: (name) => {
      pending.delete(name)
      lastWritten.delete(name)
      storage.removeItem(name)
    },
  }
}
