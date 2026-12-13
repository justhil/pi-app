import type { TimelineUserAnchor } from '@shared/timeline-user-anchors'
import { ipcClient } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { clearTimelineHistoryPageCache } from '@renderer/lib/session-timeline-sync'
import { useUIStore } from '@renderer/stores/ui-store'

export interface GetMessagesResult {
  items: unknown[]
  sourceCount: number
  totalCount: number
  olderUserAnchors?: TimelineUserAnchor[]
  sessionMeta?: { model?: string; thinkingLevel?: string }
  touchedFiles?: Array<{ path: string; source: 'edit' | 'write'; changeType: 'created' | 'modified' }>
  error?: string
}

const sliceCache = new Map<
  string,
  {
    at: number
    page: GetMessagesResult
  }
>()
const SLICE_TTL_MS = 120_000
const INITIAL_TAIL = 80
const PAGE = 80
const inflightOlderPrefetches = new Map<string, Promise<GetMessagesResult>>()

function activeWorkspace(): string | undefined {
  return useUIStore.getState().currentWorkspace || undefined
}

/** Normalized so raw Windows paths and renderer keys hit (and invalidate) the same entries. */
function sessionCacheKey(sessionFile: string): string {
  return normalizeSessionFileKey(sessionFile) || sessionFile
}

function cacheKey(sessionFile: string, offset: number, limit: number) {
  return `${sessionCacheKey(sessionFile)}|${offset}|${limit}`
}

export async function fetchSessionHistoryTail(
  sessionFile: string,
  limit = INITIAL_TAIL,
  opts?: { bypassCache?: boolean; leafId?: string | null },
): Promise<GetMessagesResult> {
  const leafSuffix = opts?.leafId === undefined ? '' : `|leaf:${opts.leafId ?? 'null'}`
  const key = cacheKey(sessionFile, 0, limit) + leafSuffix
  if (!opts?.bypassCache) {
    const hit = sliceCache.get(key)
    if (hit && Date.now() - hit.at < SLICE_TTL_MS) {
      return hit.page
    }
  }
  const res = await ipcClient.invoke('session.getMessages', {
    sessionFile,
    workspaceId: activeWorkspace(),
    offset: 0,
    limit,
    ...(opts?.leafId !== undefined ? { leafId: opts.leafId } : {}),
  })
  const items = res?.items || []
  const sourceCount =
    typeof (res as { sourceCount?: number })?.sourceCount === 'number'
      ? (res as { sourceCount: number }).sourceCount
      : items.length
  const totalCount = typeof res?.totalCount === 'number' ? res.totalCount : sourceCount
  const sessionMeta = res?.sessionMeta
  const touchedFiles = (res as { touchedFiles?: GetMessagesResult['touchedFiles'] })?.touchedFiles
  const err = (res as { error?: string })?.error
  if (err) {
    return { items: [], sourceCount: 0, totalCount: 0, sessionMeta, error: err }
  }
  const page: GetMessagesResult = { items, sourceCount, totalCount, sessionMeta, touchedFiles, olderUserAnchors: res?.olderUserAnchors }
  if (sourceCount > 0 || totalCount > 0) {
    sliceCache.set(key, { page, at: Date.now() })
  }
  return page
}

export async function fetchSessionHistoryOlder(
  sessionFile: string,
  offset: number,
  limit = PAGE,
): Promise<GetMessagesResult> {
  const key = cacheKey(sessionFile, offset, limit)
  const hit = sliceCache.get(key)
  if (hit && Date.now() - hit.at < SLICE_TTL_MS) {
    return hit.page
  }
  const existing = inflightOlderPrefetches.get(key)
  if (existing) return existing
  const req = ipcClient
    .invoke('session.getMessages', {
      sessionFile,
      workspaceId: activeWorkspace(),
      offset,
      limit,
    })
    .then((res) => {
      const items = res?.items || []
      const sourceCount =
        typeof (res as { sourceCount?: number })?.sourceCount === 'number'
          ? (res as { sourceCount: number }).sourceCount
          : items.length
      const totalCount = typeof res?.totalCount === 'number' ? res.totalCount : sourceCount
      const sessionMeta = res?.sessionMeta
      const page = { items, sourceCount, totalCount, sessionMeta }
      sliceCache.set(key, { page, at: Date.now() })
      return page
    })
    .finally(() => {
      if (inflightOlderPrefetches.get(key) === req) inflightOlderPrefetches.delete(key)
    })
  inflightOlderPrefetches.set(key, req)
  return req
}

/** Silently warm the next older disk page into `sliceCache` without mutating UI state or DOM. */
export function prefetchSessionHistoryOlder(
  sessionFile: string,
  offset: number,
  limit = PAGE,
): void {
  const key = cacheKey(sessionFile, offset, limit)
  const hit = sliceCache.get(key)
  if (hit && Date.now() - hit.at < SLICE_TTL_MS) return
  if (inflightOlderPrefetches.has(key)) return
  void fetchSessionHistoryOlder(sessionFile, offset, limit).catch(() => {})
}

export function clearSessionHistoryCache(sessionFile?: string): void {
  clearTimelineHistoryPageCache(sessionFile)
  if (!sessionFile) {
    sliceCache.clear()
    return
  }
  const prefix = sessionCacheKey(sessionFile) + '|'
  for (const k of sliceCache.keys()) {
    if (k.startsWith(prefix)) sliceCache.delete(k)
  }
}

/** Direct getMessages with leaf tip (used after rewind when cache is cleared). */
export async function getSessionMessagesFromDiskViaIpc(
  sessionFile: string,
  leafId?: string | null,
): Promise<GetMessagesResult> {
  const res = await ipcClient.invoke('session.getMessages', {
    sessionFile,
    workspaceId: activeWorkspace(),
    offset: 0,
    limit: 80,
    ...(leafId !== undefined ? { leafId } : {}),
  })
  const items = res?.items || []
  const sourceCount =
    typeof (res as { sourceCount?: number })?.sourceCount === 'number'
      ? (res as { sourceCount: number }).sourceCount
      : items.length
  const totalCount = typeof res?.totalCount === 'number' ? res.totalCount : sourceCount
  const sessionMeta = res?.sessionMeta
  const err = (res as { error?: string })?.error
  if (err) return { items: [], sourceCount: 0, totalCount: 0, sessionMeta, error: err }
  return { items, sourceCount, totalCount, sessionMeta, olderUserAnchors: res?.olderUserAnchors }
}

export const SESSION_HISTORY_PAGE = PAGE