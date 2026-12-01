/**
 * Pure state transitions on one session's fields, shared by the store's view actions and the
 * per-session facade (`session-scope.ts`) so visible and background sessions behave identically.
 */
import { sanitizeRunStatePatch } from '@renderer/lib/format-run-display'
import { sanitizeHistoryTimeline } from '@renderer/lib/timeline-dedupe'
import { projectTimelineItems } from '@shared/timeline-projection'
import { mergeLiveTimelineWithHistoryTail } from '@renderer/lib/merge-live-history-timeline'
import { resolveMergedStreamingAssistantId } from '@renderer/lib/streaming-timeline-preserve'
import { isViewingWorkerBoundSession } from '@renderer/lib/session-worker-sync'
import { normalizeSessionFileKey, sessionFilesEqual } from '@renderer/lib/session-file-key'
import type { RunState, TimelineItem, UIState } from '@renderer/stores/ui-store-types'

export function insertTimelineItemBefore(
  items: TimelineItem[],
  beforeId: string,
  item: TimelineItem,
): TimelineItem[] {
  const idx = items.findIndex((i) => i.id === beforeId)
  if (idx < 0) return [...items, item]
  const next = [...items]
  next.splice(idx, 0, item)
  return next
}

export function patchTimelineItem(
  items: TimelineItem[],
  id: string,
  patch: Partial<TimelineItem>,
): TimelineItem[] {
  return items.map((i) => (i.id === id ? { ...i, ...patch } : i))
}

/** Drop empty assistant bubbles except the one still streaming; returns `items` when unchanged. */
export function pruneEmptyAssistantItems(
  items: TimelineItem[],
  streamingAssistantId: string | null,
): TimelineItem[] {
  const next = items.filter((i) => {
    if (i.type !== 'assistant-message') return true
    if (i.incomplete) return true
    const hasText = !!(i.text && i.text.trim())
    const hasThink = !!(i.thinkingText && i.thinkingText.trim())
    if (!hasText && !hasThink) return i.id !== streamingAssistantId
    return true
  })
  return next.length === items.length ? items : next
}

/**
 * Apply a run-state patch (empty model / thinking level clears it). Also reports the model and
 * thinking level that were set, so the view can remember them as defaults.
 */
export function applyRunStatePatch(
  runState: RunState,
  patch: Partial<RunState>,
): { runState: RunState; model?: string; thinkingLevel?: string } {
  const clean = sanitizeRunStatePatch(patch as Record<string, unknown>)
  const next = { ...runState } as RunState & Record<string, unknown>
  let model: string | undefined
  let thinkingLevel: string | undefined
  for (const [key, value] of Object.entries(clean)) {
    if (key === 'model') {
      if (value == null || value === '') {
        delete next.model
      } else {
        next.model = value as string
        model = value as string
      }
      continue
    }
    if (key === 'thinkingLevel') {
      if (value == null || value === '') {
        delete next.thinkingLevel
      } else {
        next.thinkingLevel = value as string
        thinkingLevel = value as string
      }
      continue
    }
    next[key] = value
  }
  return { runState: next as RunState, model, thinkingLevel }
}

type LoadedHistoryContext = Pick<
  UIState,
  | 'timelineItems'
  | 'lastModel'
  | 'lastThinking'
  | 'runState'
  | 'streamingAssistantId'
  | 'historySessionFile'
  | 'workerLiveSnapshot'
  | 'sessionRuntimeRunning'
  | 'optimisticPendingUserText'
  | 'agentTurnBootstrapping'
>

function isHistorySessionRunning(state: LoadedHistoryContext): boolean {
  const { historySessionFile, sessionRuntimeRunning, workerLiveSnapshot } = state
  let runtimeHere = false
  if (historySessionFile && sessionRuntimeRunning) {
    const viewKey = normalizeSessionFileKey(historySessionFile)
    runtimeHere =
      sessionRuntimeRunning[historySessionFile] === true ||
      sessionRuntimeRunning[viewKey] === true ||
      Object.entries(sessionRuntimeRunning).some(
        ([runtimeKey, running]) => running && sessionFilesEqual(runtimeKey, historySessionFile),
      )
  }
  const localTurn =
    state.streamingAssistantId != null ||
    state.optimisticPendingUserText != null ||
    state.agentTurnBootstrapping === true
  const viewingWorker = isViewingWorkerBoundSession(historySessionFile, workerLiveSnapshot.sessionFile)
  return runtimeHere || localTurn || (viewingWorker && workerLiveSnapshot.status === 'running')
}

export function buildLoadedHistoryPatch(
  state: LoadedHistoryContext,
  items: TimelineItem[],
): Pick<UIState, 'timelineItems' | 'streamingAssistantId' | 'fileChanges' | 'runState'> {
  const { timelineItems, lastModel, lastThinking, runState, streamingAssistantId } = state
  const keepRunning = isHistorySessionRunning(state)
  const history = sanitizeHistoryTimeline(items)
  const cleaned = projectTimelineItems(
    keepRunning
      ? mergeLiveTimelineWithHistoryTail(history, timelineItems, [], { preserveLivePrefix: false })
      : history,
  )
  const idleReset = keepRunning
    ? {}
    : { activeTool: undefined, activeToolStatus: undefined, activeRunId: undefined, toolCount: 0, errorCount: 0 }
  return {
    timelineItems: cleaned,
    streamingAssistantId: keepRunning
      ? resolveMergedStreamingAssistantId(cleaned, timelineItems, streamingAssistantId)
      : null,
    fileChanges: [],
    runState: {
      ...runState,
      status: keepRunning ? 'running' : 'idle',
      ...idleReset,
      model: runState.model ?? lastModel ?? undefined,
      thinkingLevel: runState.thinkingLevel ?? lastThinking ?? undefined,
    },
  }
}
