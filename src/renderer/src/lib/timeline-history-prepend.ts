import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { projectTimelineItems } from '@shared/timeline-projection'
import { mergePrependedHistoryItems } from '@renderer/lib/timeline-dedupe'
import { fetchTimelineHistoryPage } from '@renderer/lib/session-timeline-sync'
import { useUIStore } from '@renderer/stores/ui-store'
import { SESSION_HISTORY_PAGE } from '@renderer/lib/session-history'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { getSessionNavigationToken, isSessionNavigationCurrent } from '@renderer/lib/session-navigation'
import {
  getSessionHydrateEpoch,
  isSessionHydrating,
  waitForSessionHydrate,
} from '@renderer/lib/session-shell'

/** Older JSONL page → ui-store (offset = historyLoadedCount). */
export async function prependOlderTimelinePage(
  sessionFile: string,
  offset: number,
  limit = SESSION_HISTORY_PAGE,
  opts?: {
    /**
     * Called synchronously right before `useUIStore.setState` commits prepended rows so the
     * viewport can capture its DOM anchor at the exact commit instant and batch window growth
     * into the same React render (eliminating two-commit anchor loss and stale scroll snapshots).
     */
    onBeforeCommit?: (info: { items: TimelineItem[]; nextTimelineItems: TimelineItem[] }) => void
  },
): Promise<{ items: TimelineItem[]; sourceCount: number; totalCount: number; error?: string; cancelled?: boolean }> {
  const navToken = getSessionNavigationToken()
  let effectiveOffset = offset
  if (isSessionHydrating(sessionFile)) {
    await waitForSessionHydrate(sessionFile)
    const afterHydrate = useUIStore.getState()
    if (!isSessionNavigationCurrent(navToken) || !sessionFilesEqual(afterHydrate.historySessionFile, sessionFile)) {
      return { items: [], sourceCount: 0, totalCount: afterHydrate.historyTotalCount, cancelled: true }
    }
    if (afterHydrate.historyLoadedCount >= afterHydrate.historyTotalCount) {
      return { items: [], sourceCount: 0, totalCount: afterHydrate.historyTotalCount }
    }
    effectiveOffset = afterHydrate.historyLoadedCount
  }

  const hydrateEpoch = getSessionHydrateEpoch(sessionFile)
  const page = await fetchTimelineHistoryPage(sessionFile, effectiveOffset, limit)
  const store = useUIStore.getState()
  if (
    !isSessionNavigationCurrent(navToken) ||
    !sessionFilesEqual(store.historySessionFile, sessionFile) ||
    store.historyLoadedCount !== effectiveOffset ||
    getSessionHydrateEpoch(sessionFile) !== hydrateEpoch
  ) {
    return { ...page, cancelled: true }
  }
  if (page.error) {
    return {
      items: [],
      sourceCount: 0,
      totalCount: page.totalCount,
      error: page.error,
    }
  }

  let timelineItems = store.timelineItems
  let addedSource = page.sourceCount
  if (page.items.length > 0) {
    const merged = mergePrependedHistoryItems(page.items, store.timelineItems)
    if (merged.addedCount === 0) {
      // A cached live prefix can already contain this entire page. Advance only when
      // its persisted rows match the exact positions immediately before the cursor.
      const start = store.timelineItems.length - effectiveOffset - page.sourceCount
      const covered = start >= 0 && page.sourceCount === page.items.length && page.items.every((row, i) => {
        const current = store.timelineItems[start + i]
        return !!row.sessionEntryId && row.sessionEntryId === current?.sessionEntryId &&
          row.type === current.type && row.toolCallId === current.toolCallId
      })
      if (covered) useUIStore.setState({ historyLoadedCount: effectiveOffset + page.sourceCount })
      return { ...page, cancelled: true }
    }
    timelineItems = projectTimelineItems(merged.items) as TimelineItem[]
    if (merged.addedCount < page.items.length) {
      addedSource = Math.max(merged.addedCount, page.sourceCount - (page.items.length - merged.addedCount))
    }
  }

  const nextTotal = Math.max(store.historyTotalCount, page.totalCount)
  if (page.items.length > 0) {
    opts?.onBeforeCommit?.({ items: page.items, nextTimelineItems: timelineItems })
  }
  useUIStore.setState({
    timelineItems,
    historyLoadedCount: Math.min(nextTotal, store.historyLoadedCount + addedSource),
    historyTotalCount: nextTotal,
  })

  return {
    items: page.items,
    sourceCount: page.sourceCount,
    totalCount: page.totalCount,
  }
}
