import { sanitizeHistoryTimeline } from '@renderer/lib/timeline-dedupe'
import { projectTimelineItems } from '@shared/timeline-projection'
import { mergeLiveTimelineWithHistoryTail } from '@renderer/lib/merge-live-history-timeline'
import { resolveMergedStreamingAssistantId } from '@renderer/lib/streaming-timeline-preserve'
import { isViewingWorkerBoundSession } from '@renderer/lib/session-worker-sync'
import { normalizeSessionFileKey, sessionFilesEqual } from '@renderer/lib/session-file-key'
import type { TimelineItem, UIState } from '@renderer/stores/ui-store-types'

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
    : {
        activeTool: undefined,
        activeToolStatus: undefined,
        activeToolStartedAt: undefined,
        activeRunId: undefined,
        toolCount: 0,
        errorCount: 0,
      }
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
