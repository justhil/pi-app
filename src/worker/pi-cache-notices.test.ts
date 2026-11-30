import { describe, expect, it } from 'vitest'
import { getCacheNotices, setCacheNotices } from './pi-cache-notices'

describe('cache notices across pi versions', () => {
  it('uses the per-notice settings of pi 1.6.1+', () => {
    const notices: Record<string, boolean> = { cacheMisses: false, cacheWarming: false, compactionCosts: false, reasoningDrops: false }
    const sm = {
      getNotices: () => ({ ...notices }),
      setNotice: (k: string, v: boolean) => {
        notices[k] = v
      },
    }
    expect(getCacheNotices(sm)).toBe(false)
    setCacheNotices(sm, true)
    expect(notices).toEqual({ cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: true })
    expect(getCacheNotices(sm)).toBe(true)
    notices.cacheMisses = false
    notices.cacheWarming = false
    notices.compactionCosts = false
    expect(getCacheNotices(sm)).toBe(true) // one notice still shown
  })

  it('falls back to the single flag of older runtimes', () => {
    let flag = false
    const sm = { getShowCacheMissNotices: () => flag, setShowCacheMissNotices: (v: boolean) => { flag = v } }
    setCacheNotices(sm, true)
    expect(flag).toBe(true)
    expect(getCacheNotices(sm)).toBe(true)
  })

  it('reads as off when neither API exists', () => {
    expect(getCacheNotices({})).toBe(false)
    expect(() => setCacheNotices({}, true)).not.toThrow()
  })
})
