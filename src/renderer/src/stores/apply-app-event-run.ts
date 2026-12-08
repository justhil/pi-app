import {
  clearAbortQueueIgnore,
  clearAbortUiHold,
  isAbortQueueIgnoreActive,
  isAbortUiHoldActive,
} from '@renderer/lib/abort-ui-hold'
import { isViewingWorkerBoundSession } from '@renderer/lib/session-worker-sync'
import { alertTrace } from '@renderer/lib/alert-trace'
import type { RunEvent, StoreApi } from '@renderer/stores/apply-app-event-types'
import { flushStreamPendingSync } from '@renderer/stores/ui-store-stream'
import { eventSessionFile } from '@renderer/stores/apply-app-event-background'

/**
 * Whether a run.idle should be ignored as "too early" (race before agent_start).
 *
 * pi-tui treats AgentSession completion as authoritative (`agent_end` without willRetry /
 * `!isStreaming`). Renderer must not block idle forever on empty optimistic assistant
 * placeholders (tool-only turns leave empty `opt-asst-*` rows).
 *
 * Only suppress idle while we still have *local* outbound bootstrap and the worker has
 * never attached a real run id for this turn.
 */
export function shouldSuppressPrematureRunIdle(state: {
  optimisticPendingUserText: string | null
  agentTurnBootstrapping: boolean
  runState: { activeRunId?: string; status: string }
}): boolean {
  const waitingOnLocalSend =
    state.optimisticPendingUserText != null || state.agentTurnBootstrapping === true
  if (!waitingOnLocalSend) return false
  // Worker already started a real agent turn → idle is completion, not a race.
  if (state.runState.activeRunId) return false
  return true
}

function settleDanglingToolRows(api: StoreApi): void {
  const items = api.get().timelineItems
  if (
    !Array.isArray(items) ||
    !items.some((row) => row.type === 'tool-call' && (row.toolPhase === 'start' || row.toolPhase === 'update'))
  ) {
    return
  }
  api.set({
    timelineItems: items.map((row) =>
      row.type === 'tool-call' && (row.toolPhase === 'start' || row.toolPhase === 'update')
        ? { ...row, toolPhase: 'end', toolStatusLine: undefined }
        : row,
    ),
  })
}

function markViewIdle(state: ReturnType<StoreApi['get']>): void {
  const viewFile = state.historySessionFile
  const liveSnap = state.workerLiveSnapshot
  if (!liveSnap.sessionFile || !viewFile || liveSnap.sessionFile === viewFile) {
    state.setWorkerLiveSnapshot({
      sessionId: state.currentSessionId ?? liveSnap.sessionId,
      sessionFile: viewFile ?? liveSnap.sessionFile,
      status: 'idle',
    })
  }
}

export function handleRun(event: RunEvent, api: StoreApi): boolean {
  const state = api.get()
  if (event.phase === 'started' || event.phase === 'running') {
    // Visible-route handler: still refuse to apply if event names a different session
    // (route bugs / unscoped events must not re-light the viewed session).
    const viewFile = state.historySessionFile
    const evFile = (event as { sessionFile?: string }).sessionFile
    const eventSessionFile = evFile || viewFile
    if (isAbortUiHoldActive(eventSessionFile)) return false
    if (
      event.phase === 'running' &&
      isAbortQueueIgnoreActive(eventSessionFile)
    ) {
      return false
    }
    if (viewFile && evFile && !isViewingWorkerBoundSession(viewFile, evFile)) {
      return false
    }

    const runPatch: Record<string, unknown> = {
      status: 'running',
      activeRunId: event.runId,
      startTime: event.timestamp,
    }
    const metaPatch: { model?: string; thinkingLevel?: string } = {}
    if (event.model != null && String(event.model).trim()) {
      runPatch.model = event.model
      metaPatch.model = String(event.model)
    }
    if (event.thinkingLevel != null && String(event.thinkingLevel).trim()) {
      runPatch.thinkingLevel = event.thinkingLevel
      metaPatch.thinkingLevel = String(event.thinkingLevel)
    }
    if (Array.isArray(event.availableThinkingLevels)) {
      runPatch.availableThinkingLevels = event.availableThinkingLevels
    }
    state.setRunState(runPatch)
    if (Object.keys(metaPatch).length > 0) {
      void import('@renderer/lib/session-display-meta').then((m) => {
        m.commitSessionDisplayMeta(viewFile ?? evFile, metaPatch)
      })
    }
    const snap = state.workerLiveSnapshot
    if (viewFile) {
      // Always pin worker snap to the *viewed* session when we accept a visible run.
      state.setWorkerLiveSnapshot({
        sessionId: state.currentSessionId ?? snap.sessionId,
        sessionFile: viewFile,
        status: 'running',
      })
    }
    return true
  }
  if (event.phase === 'idle' || event.phase === 'cancelled') {
    flushStreamPendingSync(api.get, api.set)
    alertTrace(`run event ${event.phase}`, {
      runId: event.runId,
      statusBefore: state.runState.status,
      startTime: state.runState.startTime,
    })
    const s = api.get()
    if (event.phase !== 'cancelled' && shouldSuppressPrematureRunIdle(s)) {
      alertTrace('run idle suppressed (local outbound not yet bound to worker run)', {
        optimistic: !!s.optimisticPendingUserText,
        bootstrapping: s.agentTurnBootstrapping,
      })
      return true
    }
    // Authoritative completion (pi agent_end / !isStreaming): clear all local turn markers.
    const settledFile = eventSessionFile(event)
    if (settledFile) {
      clearAbortUiHold(settledFile)
      clearAbortQueueIgnore(settledFile)
    }
    api.set({
      optimisticPendingUserText: null,
      agentTurnBootstrapping: false,
      pendingTurnStage: null,
      streamingAssistantId: null,
    })
    // Compaction always finishes before the run settles; a lost compaction_end
    // event (worker crash) must not leave the badge stuck. 只清本会话的压缩标志
    api.get().setCompactingSession(settledFile ?? null, false)
    const rs = api.get().runState
    const wasActive = rs.status === 'running' || rs.status === 'failed'
    const prevRun = rs.activeRunId
    const durationMs = rs.startTime ? Math.max(0, Date.now() - rs.startTime) : rs.lastRunDurationMs
    state.setRunState({
      status: 'idle',
      lastRunId: prevRun ?? rs.lastRunId,
      lastRunDurationMs: durationMs,
      activeRunId: undefined,
      activeTool: undefined,
      activeToolStatus: undefined,
      activeToolStartedAt: undefined,
    })
    settleDanglingToolRows(api)
    markViewIdle(state)
    state.clearPendingQueue()
    state.pruneEmptyAssistantBubbles()
    void import('@renderer/lib/extension-ui-tool-sync').then((m) => m.reconcileAllStaleInteractiveToolRows())
    if (event.phase === 'idle' && wasActive && rs.startTime && durationMs != null && durationMs >= 800) {
      alertTrace('run_idle visible settle', { durationMs })
    }
    return true
  }
  if (event.phase === 'failed') {
    flushStreamPendingSync(api.get, api.set)
    const failedFile = eventSessionFile(event)
    if (failedFile) {
      clearAbortUiHold(failedFile)
      clearAbortQueueIgnore(failedFile)
    }
    api.set({
      optimisticPendingUserText: null,
      agentTurnBootstrapping: false,
      pendingTurnStage: null,
      streamingAssistantId: null,
    })
    settleDanglingToolRows(api)
    state.setRunState({
      status: 'failed',
      activeRunId: undefined,
      activeTool: undefined,
      activeToolStatus: undefined,
      activeToolStartedAt: undefined,
    })
    const viewFile = state.historySessionFile
    const liveSnap = state.workerLiveSnapshot
    if (!liveSnap.sessionFile || !viewFile || liveSnap.sessionFile === viewFile) {
      state.setWorkerLiveSnapshot({
        sessionId: state.currentSessionId ?? liveSnap.sessionId,
        sessionFile: viewFile ?? liveSnap.sessionFile,
        status: 'failed',
      })
    }
  } else if (event.phase === 'state') {
    const viewFile = state.historySessionFile
    const evFile = (event as { sessionFile?: string }).sessionFile
    // Only apply model/thinking from the viewed session (or unscoped events).
    if (viewFile && evFile && !isViewingWorkerBoundSession(viewFile, evFile)) {
      return false
    }
    const patch: Record<string, string | undefined> = {}
    if (event.model !== undefined) {
      // Empty model from bound runtime clears stale JSONL/display model.
      patch.model = event.model ? String(event.model) : undefined
    }
    if (event.thinkingLevel !== undefined) patch.thinkingLevel = event.thinkingLevel
    if (Object.keys(patch).length > 0) state.setRunState(patch)
    if (Array.isArray(event.availableThinkingLevels)) {
      state.setRunState({ availableThinkingLevels: event.availableThinkingLevels })
    }
    const fallback = (event as { modelFallbackMessage?: string }).modelFallbackMessage
    void import('@renderer/lib/session-display-meta').then((m) => {
      // Live runtime state is the freshest source: remember it and supersede slower refreshes.
      if (Object.keys(patch).length > 0) m.commitSessionDisplayMeta(viewFile ?? evFile, patch)
      if (fallback) m.notifyModelFallback(fallback)
    })
  }
  if (event.usage) state.setRunState({ usage: event.usage })
  if (event.toolStats) {
    state.setRunState({ toolCount: event.toolStats.total, errorCount: event.toolStats.failed })
  }
  return true
}
