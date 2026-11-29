/**
 * The desktop shows one "cache notices" switch. pi 1.6.1 replaced `showCacheMissNotices` with one
 * setting per transcript notice (`notices.*`); older runtimes (the user can still pick one) only
 * have the single flag. Read and write whichever API the active SDK exposes.
 */

const NOTICE_KEYS = ['cacheMisses', 'cacheWarming', 'compactionCosts', 'reasoningDrops'] as const

type NoticeKey = (typeof NOTICE_KEYS)[number]

type CacheNoticeSettings = {
  getNotices?: () => Partial<Record<NoticeKey, boolean>>
  setNotice?: (key: NoticeKey, shown: boolean) => void
  getShowCacheMissNotices?: () => boolean
  setShowCacheMissNotices?: (shown: boolean) => void
}

/** On when any notice is shown, so a subset turned on from terminal pi still reads as on. */
export function getCacheNotices(sm: unknown): boolean {
  const s = sm as CacheNoticeSettings
  if (typeof s.getNotices === 'function') {
    const notices = s.getNotices()
    return NOTICE_KEYS.some((k) => notices[k] === true)
  }
  return s.getShowCacheMissNotices?.() ?? false
}

/** Turns every transcript notice on or off together. */
export function setCacheNotices(sm: unknown, shown: boolean): void {
  const s = sm as CacheNoticeSettings
  if (typeof s.setNotice === 'function') {
    for (const k of NOTICE_KEYS) s.setNotice(k, shown)
    return
  }
  s.setShowCacheMissNotices?.(shown)
}
