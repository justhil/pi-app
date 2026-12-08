import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { markAbortQueueIgnore, markAbortUiHold } from '@renderer/lib/abort-ui-hold'
import { markSessionTurnEnded } from '@renderer/stores/session-scope'
import { markStreamingAssistantIncomplete } from '@renderer/lib/mark-streaming-incomplete'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { useUIStore } from '@renderer/stores/ui-store'
import { flushStreamPendingSync } from '@renderer/stores/ui-store-stream'

/** 对齐 TUI：abort 后立刻让 Composer 可交互（不等 run idle 事件） */
export function applyComposerAbortUi(sessionFile: string): void {
  const store = useUIStore.getState()
  markAbortUiHold(sessionFile, 900)
  markAbortQueueIgnore(sessionFile, 2500)
  store.setSessionRuntimeRunning(sessionFile, false)
  markSessionTurnEnded(sessionFile, 'idle')
  if (!sessionFilesEqual(store.historySessionFile, sessionFile)) return

  // Always clear focus-session turn UI on explicit abort click.
  // Do not gate on composerTurnActive — that can disagree with the Stop button
  // (e.g. sessionRuntimeRunning set but this helper omitted that field).
  flushStreamPendingSync(useUIStore.getState, useUIStore.setState)
  markStreamingAssistantIncomplete(() => useUIStore.getState(), 'aborted')
  store.setRunState({
    status: 'idle',
    activeRunId: undefined,
    activeTool: undefined,
    activeToolStatus: undefined,
    activeToolStartedAt: undefined,
  })
  useUIStore.setState({
    streamingAssistantId: null,
    agentTurnBootstrapping: false,
    pendingTurnStage: null,
    optimisticPendingUserText: null,
  })
  store.clearPendingQueue()
  // Keep incomplete assistants; only drop empty non-incomplete bubbles.
  store.pruneEmptyAssistantBubbles()
  const viewFile = store.historySessionFile
  store.setWorkerLiveSnapshot({
    sessionId: store.currentSessionId,
    sessionFile: viewFile,
    status: 'idle',
  })
  void import('@renderer/lib/extension-ui-tool-sync').then((m) => m.reconcileAllStaleInteractiveToolRows())
}

/** 对齐 TUI restoreQueuedMessagesToEditor：清空 Worker 队列，合并进输入框 */
export async function restoreQueuedToComposer(options?: {
  abort?: boolean
  /** 停止任务后自动拉回，不弹 toast */
  quiet?: boolean
  currentText?: string
  setText?: (v: string) => void
}): Promise<number> {
  const currentText = options?.currentText ?? ''
  const sessionFile = useUIStore.getState().historySessionFile
  try {
    const res = await ipcClient.invoke('prompt.dequeueClearQueue', {
      abort: !!options?.abort,
      currentText,
      sessionFile: sessionFile ?? undefined,
    })
    const n = res?.restoredCount ?? 0
    const combined = res?.combinedText ?? ''
    if (!options?.abort) useUIStore.getState().clearPendingQueue()
    if (combined && options?.setText) options.setText(combined)
    if (!options?.quiet) {
      if (n > 0 && !options?.abort) toast.info(i18n.t('composer:queueRestored', { count: n }))
      else if (!options?.abort) toast.message(i18n.t('composer:queueNothingToRestore'))
    }
    return n
  } catch (e) {
    console.error('dequeueClearQueue failed', e)
    toast.error(i18n.t('composer:queueRestoreFailed'))
    return 0
  }
}
