import { useEffect } from 'react'
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import type { CanvasFileChangedEvent } from '@shared/canvas-types'
import { ipcClient, onCanvasEvent } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { handleCanvasToolCallEvent, useCanvasStore } from './canvas-store'
import {
  abortActiveAiRunFromCanvas,
  isCanvasPopoutWindowMode,
  submitCanvasPromptToAi,
} from './canvas-bridge'

type FileChangeListener = (event: CanvasFileChangedEvent) => void

const fileChangeListeners = new Set<FileChangeListener>()

export function subscribeCanvasFileChanges(listener: FileChangeListener): () => void {
  fileChangeListeners.add(listener)
  return () => {
    fileChangeListeners.delete(listener)
  }
}

function extractLatestAssistantPreview(): { running: boolean; lastReplyPreview?: string; updatedAt: number } {
  const ui = useUIStore.getState()
  const running = Boolean(ui.streamingAssistantId || ui.runState.status === 'running')
  let preview = ''
  for (let i = ui.timelineItems.length - 1; i >= 0; i--) {
    const item = ui.timelineItems[i] as { role?: string; text?: string; content?: string }
    if (item && item.role === 'assistant') {
      const raw = typeof item.text === 'string' ? item.text : typeof item.content === 'string' ? item.content : ''
      if (raw.trim()) {
        preview = raw.trim().slice(0, 1200)
        break
      }
    }
  }
  return { running, lastReplyPreview: preview || undefined, updatedAt: Date.now() }
}

/**
 * Subscribe to main-process canvas events, keep Pop-out window state synchronized
 * under the Single Active Host protocol, and execute prompt/abort requests forwarded from Pop-out.
 */
export function useCanvasEvents(): void {
  useEffect(() => {
    const isPopout = isCanvasPopoutWindowMode()
    let applyingRemoteSync = false

    // Hydrate current popout open/alwaysOnTop state on mount
    void ipcClient
      .invoke('canvas.popout.getState')
      .then((res) => {
        if (res && typeof res.open === 'boolean') {
          useCanvasStore.getState().setPopoutState(res.open, Boolean(res.alwaysOnTop))
        }
      })
      .catch(() => {})

    const offEvent = onCanvasEvent((event) => {
      if (event.type === 'canvas-tool-call') {
        handleCanvasToolCallEvent(event)
      } else if (event.type === 'canvas-adb-frame') {
        useCanvasStore.getState().applyAdbFrame(event)
      } else if (event.type === 'canvas-adb-status') {
        useCanvasStore.getState().applyAdbStatus(event)
      } else if (event.type === 'canvas-file-changed') {
        for (const listener of fileChangeListeners) {
          listener(event)
        }
      } else if (event.type === 'canvas-popout-state') {
        useCanvasStore.getState().setPopoutState(event.open, event.alwaysOnTop)
      } else if (event.type === 'canvas-popout-sync') {
        if (isPopout && event.source === 'main') {
          applyingRemoteSync = true
          useCanvasStore.getState().applyPopoutSync(event)
          applyingRemoteSync = false
        } else if (!isPopout && event.source === 'popout') {
          applyingRemoteSync = true
          useCanvasStore.getState().applyPopoutSync(event)
          applyingRemoteSync = false
        }
      } else if (event.type === 'canvas-popout-submit-prompt' && !isPopout) {
        void submitCanvasPromptToAi({
          text: event.text,
          imageBase64: event.imageBase64,
          imageMimeType: event.imageMimeType,
          imageName: event.imageName,
          sendImmediately: event.sendImmediately,
        }).then((res) => {
          if (!res.ok && res.error === 'no_workspace') {
            toast.message(i18n.t('canvas:board.pickProjectFirst', '请先选择项目或开启会话后再发送画布内容'))
          }
        })
      } else if (event.type === 'canvas-popout-abort-run' && !isPopout) {
        void abortActiveAiRunFromCanvas()
      }
    })

    // Sync edits from Pop-out back to Main (debounced 120ms) so main always holds latest state on close
    let pushTimer: ReturnType<typeof setTimeout> | null = null
    const pushSync = () => {
      if (applyingRemoteSync) return
      const cs = useCanvasStore.getState()
      if (!isPopout && !cs.popoutOpen) return
      if (pushTimer) clearTimeout(pushTimer)
      pushTimer = setTimeout(() => {
        pushTimer = null
        const latest = useCanvasStore.getState()
        const ui = useUIStore.getState()
        void ipcClient
          .invoke('canvas.popout.sync', {
            source: isPopout ? 'popout' : 'main',
            surfaces: latest.surfaces,
            activeSurfaceId: latest.activeSurfaceId,
            showAllSessions: latest.showAllSessions,
            ...(!isPopout
              ? {
                  workspaceRoot: ui.currentWorkspace || null,
                  sessionFile: ui.historySessionFile || null,
                  aiRunState: extractLatestAssistantPreview(),
                }
              : {}),
          })
          .catch(() => {})
      }, 120)
    }

    const unsubCanvas = useCanvasStore.subscribe((state, prev) => {
      if (
        state.surfaces !== prev.surfaces ||
        state.activeSurfaceId !== prev.activeSurfaceId ||
        state.showAllSessions !== prev.showAllSessions
      ) {
        pushSync()
      }
    })

    // Main window also pushes AI run state / workspace / session changes to Pop-out when open
    const unsubUi = !isPopout
      ? useUIStore.subscribe((state, prev) => {
          if (!useCanvasStore.getState().popoutOpen) return
          if (
            state.streamingAssistantId !== prev.streamingAssistantId ||
            state.runState.status !== prev.runState.status ||
            state.currentWorkspace !== prev.currentWorkspace ||
            state.historySessionFile !== prev.historySessionFile ||
            state.timelineItems !== prev.timelineItems
          ) {
            pushSync()
          }
        })
      : () => {}

    return () => {
      if (pushTimer) clearTimeout(pushTimer)
      offEvent()
      unsubCanvas()
      unsubUi()
    }
  }, [])
}
