import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { refreshSessionTree } from '@renderer/lib/rewind-metadata'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { captureFocusFromUiStore } from '@renderer/lib/session-shell'
import { getSessionMessagesFromDiskViaIpc } from '@renderer/lib/session-history'
import { isCurrentSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { getSessionNavigationToken, isSessionNavigationCurrent } from '@renderer/lib/session-navigation'
import { sanitizeHistoryTimeline } from '@renderer/lib/timeline-dedupe'
import { useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import { bumpSessionHydrateEpoch } from '@renderer/lib/session-shell'

const rewindInFlight = new Set<string>()

/**
 * Rewind / jump to a session tree entry (pi navigateTree semantics).
 * After success, timeline is rebuilt from disk with the new leaf tip — never waits on
 * a full worker restart for the UI update.
 */
export async function navigateSessionToEntry(targetId: string): Promise<boolean> {
  let stillCurrent = () => true
  console.log('[rewind] navigateSessionToEntry start, targetId=', targetId)
  try {
    if (isCurrentSubagentSessionPreview()) {
      toast.warning(i18n.t('composer:toast.subagentPreviewReadOnly'))
      return false
    }
    const st = useUIStore.getState()
    const fromHistory = st.historySessionFile
    const fromSessions = st.sessions.find((s) => s.sessionId === st.currentSessionId)?.sessionFile
    const file = fromHistory ?? fromSessions
    const navToken = getSessionNavigationToken()
    stillCurrent = () => {
      const latest = useUIStore.getState()
      return isSessionNavigationCurrent(navToken) && latest.currentSessionId === st.currentSessionId &&
        (!latest.historySessionFile || sessionFilesEqual(latest.historySessionFile, file))
    }
    console.log('[rewind] file resolution:', {
      fromHistory,
      fromSessions,
      file,
      currentSessionId: st.currentSessionId,
      targetId,
    })

    if (!file) {
      toast.warning(i18n.t('timeline:rewind.needFile'))
      return false
    }
    if (!targetId || !String(targetId).trim()) {
      toast.warning(i18n.t('timeline:rewind.needEntryId'))
      return false
    }

    const { clearAbortQueueIgnore, clearAbortUiHold } = await import('@renderer/lib/abort-ui-hold')
    clearAbortUiHold(file)
    clearAbortQueueIgnore(file)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pi-desktop:cancel-pending-send', { detail: { sessionFile: file } }))
    }
    const needAbort =
      st.runState.status === 'running' ||
      st.sessionRuntimeRunning[file] === true ||
      st.workerLiveSnapshot.status === 'running' ||
      st.agentTurnBootstrapping ||
      !!st.streamingAssistantId ||
      st.optimisticPendingUserText != null

    const lockKey = file.toLowerCase()
    if (rewindInFlight.has(lockKey)) return false
    rewindInFlight.add(lockKey)

    let loadingToastId: string | number | null = null
    const dismissLoadingToast = () => {
      if (loadingToastId != null) {
        toast.dismiss(loadingToastId)
        loadingToastId = null
      }
    }
    const loadingTimer = setTimeout(() => {
      if (!useExtensionUIStore.getState().activePending) {
        loadingToastId = toast.loading(i18n.t('timeline:rewind.preparing'))
      }
    }, 220)
    const unsubExtUi = useExtensionUIStore.subscribe((state) => {
      if (state.activePending) {
        clearTimeout(loadingTimer)
        dismissLoadingToast()
      }
    })

    let r: {
      cancelled?: boolean
      noOp?: boolean
      error?: string
      editorText?: string
      leafId?: string | null
      sessionMeta?: { model?: string; thinkingLevel?: string }
    }
    try {
      // Bind + navigate on the session's worker (required for pi tree pointer).
      r = (await ipcClient.invoke('session.navigateTree', {
        targetId,
        sessionFile: file,
        summarize: false,
        ...(needAbort ? { abortIfBusy: true } : {}),
      })) as typeof r
    } finally {
      clearTimeout(loadingTimer)
      dismissLoadingToast()
      unsubExtUi()
      rewindInFlight.delete(lockKey)
    }

    console.log('[rewind] navigateTree response:', {
      cancelled: r?.cancelled,
      noOp: r?.noOp,
      error: r?.error,
      leafId: r?.leafId,
      hasEditorText: !!(r?.editorText && r.editorText.length),
    })
    if (!stillCurrent()) return false
    if (r?.error) {
      toast.error(r.error)
      return false
    }
    if (r?.cancelled) {
      return false
    }
    if (r?.noOp) {
      toast.info(i18n.t('timeline:rewind.alreadyAtNode'))
      return false
    }

    const leafId = r?.leafId !== undefined ? r.leafId : targetId
    // Invalidate any stale cold-start hydrateSessionView so it cannot overwrite the rewound timeline.
    bumpSessionHydrateEpoch(file)

    const editorText = typeof r?.editorText === 'string' ? r.editorText : ''
    if (editorText) st.setComposerPrefill(editorText)
    else st.setComposerPrefill(null)

    const { clearSessionHistoryCache, fetchSessionHistoryTail } = await import(
      '@renderer/lib/session-history'
    )
    clearSessionHistoryCache(file)

    if (!stillCurrent()) return false
    // Soft loading: keep current items visible while disk tail loads (no full skeleton flash).
    st.clearFileChanges()
    st.setRunState({
      status: 'idle',
      activeTool: undefined,
      activeToolStatus: undefined,
      activeRunId: undefined,
    })
    st.setWorkerLiveSnapshot({
      sessionId: st.currentSessionId,
      sessionFile: file,
      status: 'idle',
    })
    if (file) st.setSessionRuntimeRunning(file, false)
    useUIStore.setState({
      streamingAssistantId: null,
      agentTurnBootstrapping: false,
      optimisticPendingUserText: null,
    })

    try {
      // Disk path with explicit leaf — independent of worker survival after navigate.
      const hist = await fetchSessionHistoryTail(file, undefined, {
        bypassCache: true,
        leafId,
      })
      console.log('[rewind] history fetched:', {
        count: hist.items?.length,
        totalCount: hist.totalCount,
        error: hist.error,
        leafId,
      })
      if (!stillCurrent()) return false
      // Rewind to first user message may yield empty branch (leaf = parent of first = null).
      // That is a valid empty chat state — never leave historyLoading true or Timeline skeleton.
      if (hist.error) {
        const disk = await getSessionMessagesFromDiskViaIpc(file, leafId)
        if (!stillCurrent()) return false
        if (disk.error) {
          toast.error(hist.error || i18n.t('timeline:rewind.historyRefreshFailed'))
          return false
        }
        const items = sanitizeHistoryTimeline((disk.items || []) as TimelineItem[])
        st.loadHistoryItems(items)
        st.setHistoryMeta(disk.totalCount ?? disk.sourceCount, disk.sourceCount, file, disk.olderUserAnchors)
      } else {
        const items = sanitizeHistoryTimeline((hist.items || []) as TimelineItem[])
        st.loadHistoryItems(items)
        st.setHistoryMeta(hist.totalCount ?? hist.sourceCount, hist.sourceCount, file, hist.olderUserAnchors)
      }

      st.setHistoryLoading(false)
      captureFocusFromUiStore()
      // Decision 1A: live worker model stays authoritative across rewind (pi CLI semantics);
      // commit it before refreshing display meta so older branch JSONL cannot overwrite it.
      const authoritativeMeta = r?.sessionMeta?.model ? r.sessionMeta : (r?.sessionMeta ?? hist.sessionMeta)
      if (authoritativeMeta?.model) st.setRunState({ model: authoritativeMeta.model })
      if (authoritativeMeta?.thinkingLevel) {
        st.setRunState({ thinkingLevel: authoritativeMeta.thinkingLevel })
      }
      void refreshSessionTree(file)
      const { applyComposerDisplayMeta, commitSessionDisplayMeta } = await import('@renderer/lib/session-display-meta')
      if (!stillCurrent()) return false
      if (r?.sessionMeta?.model || r?.sessionMeta?.thinkingLevel) {
        commitSessionDisplayMeta?.(file, r.sessionMeta)
      }
      await applyComposerDisplayMeta(authoritativeMeta)
    } finally {
      if (stillCurrent()) st.setHistoryLoading(false)
    }

    if (!stillCurrent()) return false
    toast.success(
      editorText
        ? i18n.t('timeline:rewind.doneWithText')
        : i18n.t('timeline:rewind.doneAtNode'),
    )
    return true
  } catch (e: unknown) {
    if (!stillCurrent()) return false
    console.error('[rewind] navigateSessionToEntry error:', e)
    toast.error((e instanceof Error ? e.message : String(e)) || i18n.t('timeline:rewind.failed'))
    return false
  }
}
