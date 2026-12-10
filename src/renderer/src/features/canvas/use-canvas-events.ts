import { useEffect } from 'react'
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import type { CanvasFileChangedEvent, CanvasSurface } from '@shared/canvas-types'
import { ipcClient, onCanvasEvent } from '@renderer/lib/ipc-client'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  captureSurfaceScreenshot,
  handleCanvasToolCallEvent,
  useCanvasStore,
} from './canvas-store'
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
 * Subscribe to Main-process `CanvasHub` incremental patches, peer ephemeral strokes,
 * live screenshot capture requests, and Pop-out window metadata sync.
 */
export function useCanvasEvents(): void {
  useEffect(() => {
    const isPopout = isCanvasPopoutWindowMode()
    const peerId = isPopout ? 'desktop-popout' : 'desktop-main'
    let watchedBoardId: string | null = null

    // Hydrate popout window state + migrate/hydrate authoritative CanvasHub state on mount
    void ipcClient
      .invoke('canvas.popout.getState')
      .then((res) => {
        if (res && typeof res.open === 'boolean') {
          useCanvasStore.getState().setPopoutState(res.open, Boolean(res.alwaysOnTop))
        }
      })
      .catch(() => {})

    const hydrateHub = (workspaceRoot?: string | null, sessionFile?: string | null) => {
      const cs = useCanvasStore.getState()
      const ui = useUIStore.getState()
      void ipcClient
        .invoke('canvas.hub.hydrate', {
          surfaces: cs.surfaces,
          activeSurfaceId: cs.activeSurfaceId,
          workspaceRoot: workspaceRoot ?? (ui.currentWorkspace || null),
          sessionFile: sessionFile ?? (ui.historySessionFile || null),
        })
        .then((res) => {
          if (res?.ok && Array.isArray(res.surfaces)) {
            useCanvasStore.getState().applyHubState({
              surfaces: res.surfaces as CanvasSurface[],
              activeSurfaceId: (res.activeSurfaceId as string | null) ?? null,
              activePeersByBoard: (res.activePeersByBoard as Record<string, number>) ?? {},
            })
          }
        })
        .catch(() => {})
    }

    hydrateHub()

    const syncWatchedBoard = () => {
      const cs = useCanvasStore.getState()
      const dock = useRightDockStore.getState()
      const ui = useUIStore.getState()
      const isCanvasVisible =
        isPopout ||
        (!cs.popoutOpen &&
          !ui.rightPanelCollapsed &&
          (dock.topActive === 'canvas' || dock.bottomActive === 'canvas'))
      const desiredBoardId = isCanvasVisible ? cs.activeSurfaceId : null
      if (desiredBoardId === watchedBoardId) return
      if (watchedBoardId) {
        void ipcClient
          .invoke('canvas.hub.watch', { peerId, boardId: watchedBoardId, active: false })
          .catch(() => {})
      }
      watchedBoardId = desiredBoardId
      if (watchedBoardId) {
        void ipcClient
          .invoke('canvas.hub.watch', { peerId, boardId: watchedBoardId, active: true })
          .catch(() => {})
      }
    }

    syncWatchedBoard()

    const offEvent = onCanvasEvent((event) => {
      if (event.type === 'canvas-tool-call') {
        handleCanvasToolCallEvent(event)
      } else if (event.type === 'canvas-hub-state') {
        useCanvasStore.getState().applyHubState(event)
      } else if (event.type === 'canvas-hub-patch') {
        useCanvasStore.getState().applyHubPatch(event, !isPopout)
      } else if (event.type === 'canvas-hub-removed') {
        useCanvasStore.getState().applyHubRemoved(event)
      } else if (event.type === 'canvas-hub-ephemeral') {
        useCanvasStore.getState().applyHubEphemeral(event.frame)
      } else if (event.type === 'canvas-hub-capture-request') {
        const cs = useCanvasStore.getState()
        // Only answer if this window actually has that board mounted and visible
        if (watchedBoardId === event.boardId && cs.activeSurfaceId === event.boardId) {
          void captureSurfaceScreenshot(event.boardId).then((shot) => {
            if (shot) {
              void ipcClient
                .invoke('canvas.hub.captureResponse', {
                  requestId: event.requestId,
                  image: shot,
                })
                .catch(() => {})
            }
          })
        }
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
        syncWatchedBoard()
      } else if (event.type === 'canvas-popout-sync') {
        if (isPopout && event.source === 'main') {
          useCanvasStore.getState().applyPopoutSync(event)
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

    // Sync workspace / AI run metadata to Pop-out when open
    let pushTimer: ReturnType<typeof setTimeout> | null = null
    const pushPopoutMeta = () => {
      if (isPopout || !useCanvasStore.getState().popoutOpen) return
      if (pushTimer) clearTimeout(pushTimer)
      pushTimer = setTimeout(() => {
        pushTimer = null
        const latest = useCanvasStore.getState()
        const ui = useUIStore.getState()
        void ipcClient
          .invoke('canvas.popout.sync', {
            source: 'main',
            surfaces: latest.surfaces,
            activeSurfaceId: latest.activeSurfaceId,
            showAllSessions: latest.showAllSessions,
            workspaceRoot: ui.currentWorkspace || null,
            sessionFile: ui.historySessionFile || null,
            aiRunState: extractLatestAssistantPreview(),
          })
          .catch(() => {})
      }, 120)
    }

    const unsubCanvas = useCanvasStore.subscribe((state, prev) => {
      if (state.activeSurfaceId !== prev.activeSurfaceId || state.popoutOpen !== prev.popoutOpen) {
        syncWatchedBoard()
      }
    })

    const unsubDock = useRightDockStore.subscribe(() => {
      syncWatchedBoard()
    })

    const unsubUi = !isPopout
      ? useUIStore.subscribe((state, prev) => {
          if (state.rightPanelCollapsed !== prev.rightPanelCollapsed) {
            syncWatchedBoard()
          }
          if (state.historySessionFile !== prev.historySessionFile) {
            // When a new draft chat materializes into a real `.jsonl` session, seamlessly rebind any draft boards & assets!
            if (!prev.historySessionFile && state.historySessionFile) {
              const hasDraftBoards = useCanvasStore
                .getState()
                .surfaces.some((s) => !s.pinned && !s.sessionFile)
              if (hasDraftBoards) {
                useCanvasStore.getState().rebindSessionSurfaces(null, state.historySessionFile)
                void ipcClient
                  .invoke('canvas.hub.rebindSession', {
                    fromSessionFile: null,
                    toSessionFile: state.historySessionFile,
                    workspaceRoot: state.currentWorkspace || null,
                  })
                  .catch(() => {})
              }
            }
            useCanvasStore.getState().restoreSessionActiveSurface(state.historySessionFile)
            syncWatchedBoard()
          }
          if (state.currentWorkspace !== prev.currentWorkspace && state.currentWorkspace) {
            hydrateHub(state.currentWorkspace, state.historySessionFile)
          }
          if (!useCanvasStore.getState().popoutOpen) return
          if (
            state.streamingAssistantId !== prev.streamingAssistantId ||
            state.runState.status !== prev.runState.status ||
            state.currentWorkspace !== prev.currentWorkspace ||
            state.historySessionFile !== prev.historySessionFile ||
            state.timelineItems !== prev.timelineItems
          ) {
            pushPopoutMeta()
          }
        })
      : () => {}

    return () => {
      if (pushTimer) clearTimeout(pushTimer)
      if (watchedBoardId) {
        void ipcClient
          .invoke('canvas.hub.watch', { peerId, boardId: watchedBoardId, active: false })
          .catch(() => {})
      }
      offEvent()
      unsubCanvas()
      unsubDock()
      unsubUi()
    }
  }, [])
}
