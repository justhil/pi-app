import { useEffect } from 'react'
import { useCanvasProjection } from '@renderer/lib/canvas-projection'
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import type { CanvasFileChangedEvent, CanvasSurface } from '@shared/canvas-types'
import { ipcClient, onCanvasEvent } from '@renderer/lib/ipc-client'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  captureSurfaceScreenshot,
  handleCanvasToolCallEvent,
  selectCanvasSession,
  useCanvasStore,
} from './canvas-store'
import {
  abortActiveAiRunFromCanvas,
  isCanvasPopoutWindowMode,
  submitCanvasPromptToAi,
} from './canvas-bridge'

import { describeWindowView, receiveWindowView } from './canvas-window-view'
import { finishBoardTransition, prepareBoardTransition } from './board-transitions'
import { isCanvasLibraryBusy, useCanvasLibraryStore } from './canvas-library-store'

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

    const hydrateHub = (workspaceRoot?: string | null, sessionFile?: string | null) => {
      const cs = useCanvasStore.getState()
      const ui = useUIStore.getState()
      void ipcClient
        .invoke('canvas.hub.hydrate', {
          surfaces: cs.surfaces.filter(surface => !surface.hub && !surface.library),
          activeSurfaceId: cs.activeSurfaceId,
          workspaceRoot: workspaceRoot ?? (ui.currentWorkspace || null),
          sessionFile: sessionFile ?? selectCanvasSession(ui),
        })
        .then((res) => {
          if (res?.error === 'unavailable') toast.error(i18n.t('canvas:library.error.unavailable'))
          if (res?.ok && Array.isArray(res.surfaces)) {
            useCanvasStore.getState().applyHubState({
              epoch: res.epoch, seq: res.seq,
              surfaces: res.surfaces as CanvasSurface[],
              activeSurfaceId: (res.activeSurfaceId as string | null) ?? null,
              activePeersByBoard: (res.activePeersByBoard as Record<string, number>) ?? {},
            })
          }
        })
        .catch(() => {})
    }

    const syncWatchedBoard = () => {
      const cs = useCanvasStore.getState()
      const dock = useRightDockStore.getState()
      const ui = useUIStore.getState()
      const isCanvasVisible =
        isPopout ||
        (!cs.popoutOpen &&
          !ui.rightPanelCollapsed &&
          (dock.topActive === 'canvas' || dock.bottomActive === 'canvas'))
      const desiredBoardId = isCanvasVisible && !isCanvasLibraryBusy() ? cs.activeSurfaceId : null
      if (desiredBoardId === watchedBoardId) return
      if (useCanvasProjection.getState().offer) useCanvasProjection.setState({ offer: undefined })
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

    const scopeNow = () => {
      const state = useCanvasStore.getState()
      const ui = useUIStore.getState()
      return isPopout
        ? { sessionFile: state.mirroredSessionFile, workspaceRoot: state.mirroredWorkspaceRoot }
        : { sessionFile: selectCanvasSession(ui), workspaceRoot: ui.currentWorkspace || null }
    }

    const returnView = async () => {
      const store = useCanvasStore.getState()
      if (useCanvasLibraryStore.getState().transferring) return false
      const reply = await ipcClient.invoke('canvas.popout.sync', {
        source: 'popout', ...scopeNow(), activeSurfaceId: store.activeSurfaceId,
        showAllSessions: store.showAllSessions, view: describeWindowView(),
      })
      return reply.ok === true
    }

    const offEvent = onCanvasEvent((event) => {
      if (event.type === 'canvas-prepare-transition') {
        const { requestId, boardIds } = event
        void prepareBoardTransition(requestId, boardIds, boardId => {
          void ipcClient.invoke('canvas.hub.inputIdle', { boardId }).catch(() => {})
        })
          .then(ok => ok && isPopout && event.recall ? returnView() : ok)
          .catch(() => false)
          .then(ok => ipcClient.invoke('canvas.hub.prepared', { requestId, ok }))
          .catch(() => finishBoardTransition(requestId))
      } else if (event.type === 'canvas-transition-finished') {
        finishBoardTransition(event.requestId)
      } else if (event.type === 'canvas-tool-call') {
        handleCanvasToolCallEvent(event)
      } else if (event.type === 'canvas-window-offer') {
        if (!document.hidden && watchedBoardId === event.boardId) useCanvasProjection.setState({ offer: event })
      } else if (event.type === 'canvas-hub-presence') {
        useCanvasStore.getState().applyHubPresence(event.activePeersByBoard)
      } else if (event.type === 'canvas-hub-state') {
        useCanvasStore.getState().applyHubState(event)
      } else if (event.type === 'canvas-hub-patch') {
        useCanvasStore.getState().applyHubPatch(event, !isPopout)
      } else if (event.type === 'canvas-hub-ink') {
        useCanvasStore.getState().applyHubInk(event)
      } else if (event.type === 'canvas-hub-save') {
        useCanvasStore.getState().applyHubSave(event)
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
        if (isPopout === (event.source === 'main')) {
          void receiveWindowView(event, scopeNow).then(ok => {
            if (!ok) toast.error(i18n.t('canvas:library.error.unavailable'))
          })
        }
      } else if (event.type === 'canvas-popout-submit-prompt' && !isPopout) {
        const ui = useUIStore.getState()
        if ((event.workspaceRoot !== undefined && event.workspaceRoot !== (ui.currentWorkspace || null)) ||
            (event.sessionFile !== undefined && event.sessionFile !== selectCanvasSession(ui))) {
          toast.message(i18n.t('common:workbench.moved'))
          return
        }
        void submitCanvasPromptToAi({
          location: event.location,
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

    if (!isPopout) hydrateHub()

    // Register onCanvasEvent before asking Main to replay the current pop-out snapshot.
    void ipcClient.invoke('canvas.popout.getState').then((res) => {
      if (res && typeof res.open === 'boolean') {
        useCanvasStore.getState().setPopoutState(res.open, Boolean(res.alwaysOnTop))
      }
    }).catch(() => {})

    // Sync workspace / AI run metadata to Pop-out when open
    let pushTimer: ReturnType<typeof setTimeout> | null = null
    let changingScope = false
    const pushPopoutMeta = (resetView = false) => {
      changingScope ||= resetView
      if (isPopout || !useCanvasStore.getState().popoutOpen) return
      if (pushTimer) clearTimeout(pushTimer)
      pushTimer = setTimeout(() => {
        pushTimer = null
        const latest = useCanvasStore.getState()
        const ui = useUIStore.getState()
        void ipcClient
          .invoke('canvas.popout.sync', {
            source: 'main',
            ...(changingScope ? { activeSurfaceId: latest.activeSurfaceId, view: describeWindowView() } : {}),
            showAllSessions: latest.showAllSessions,
            workspaceRoot: ui.currentWorkspace || null,
            sessionFile: selectCanvasSession(ui),
            aiRunState: extractLatestAssistantPreview(),
          })
          .catch(() => {})
        changingScope = false
      }, 120)
    }

    const unsubCanvas = useCanvasStore.subscribe((state, prev) => {
      if (state.activeSurfaceId !== prev.activeSurfaceId || state.popoutOpen !== prev.popoutOpen) {
        syncWatchedBoard()
      }
    })

    const unsubscribeLibrary = useCanvasLibraryStore.subscribe(syncWatchedBoard)
    const unsubDock = useRightDockStore.subscribe(() => {
      syncWatchedBoard()
    })

    const unsubUi = !isPopout
      ? useUIStore.subscribe((state, prev) => {
          if (state.rightPanelCollapsed !== prev.rightPanelCollapsed) {
            syncWatchedBoard()
          }
          const scope = selectCanvasSession(state)
          const scopeChanged = scope !== selectCanvasSession(prev)
          if (scopeChanged) {
            useCanvasStore.getState().restoreSessionActiveSurface(scope)
            syncWatchedBoard()
          }
          if (state.currentWorkspace !== prev.currentWorkspace && state.currentWorkspace) {
            hydrateHub(state.currentWorkspace, scope)
          }
          if (!useCanvasStore.getState().popoutOpen) return
          if (
            state.streamingAssistantId !== prev.streamingAssistantId ||
            state.runState.status !== prev.runState.status ||
            state.currentWorkspace !== prev.currentWorkspace ||
            scopeChanged ||
            state.timelineItems !== prev.timelineItems
          ) {
            pushPopoutMeta(scopeChanged || state.currentWorkspace !== prev.currentWorkspace)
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
      unsubscribeLibrary()
      unsubDock()
      unsubUi()
    }
  }, [])
}
