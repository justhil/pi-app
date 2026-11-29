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

/** Each transcript notice on its own (pi 1.6.1+), or null on runtimes with only the single flag. */
export function getNoticeFlags(sm: unknown): Record<NoticeKey, boolean> | null {
  const s = sm as CacheNoticeSettings
  if (typeof s.getNotices !== 'function') return null
  const notices = s.getNotices()
  return Object.fromEntries(NOTICE_KEYS.map((k) => [k, notices[k] === true])) as Record<NoticeKey, boolean>
}

/** Writes only the notices in `flags` that differ from the current values. */
export function setNoticeFlags(sm: unknown, flags: Record<string, unknown>): void {
  const s = sm as CacheNoticeSettings
  if (typeof s.setNotice !== 'function') return
  const current = s.getNotices?.() ?? {}
  for (const k of NOTICE_KEYS) {
    if (typeof flags[k] === 'boolean' && current[k] !== flags[k]) s.setNotice(k, flags[k] as boolean)
  }
}
