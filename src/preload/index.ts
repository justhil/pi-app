import { contextBridge, ipcRenderer, sharedTexture, webUtils } from 'electron'
import type { AppEvent } from '@shared/app-events'
import { CUSTOM_THEME_DISABLED_RENDERER_ARGUMENT } from '@shared/custom-theme'
import { isAllowedIpcChannel } from '@shared/ipc-channels'
import { BROWSER_EVENT_CHANNEL, type BrowserEvent } from '@shared/browser-types'
import { CANVAS_EVENT_CHANNEL, type CanvasEvent } from '@shared/canvas-types'
import type { PromptPolishStreamEvent } from '@shared/prompt-polish-types'

const EVENTS_CHANNEL = 'ipc:events'
const WORKER_EXIT_CHANNEL = 'ipc:worker-exit'
const EXT_UI_CHANNEL = 'ipc:extension-ui-request'
const EXT_UI_DISMISS_CHANNEL = 'ipc:extension-ui-dismiss'
const APP_UPDATE_CHANNEL = 'ipc:app-update-available'
const APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL = 'ipc:app-update-download-progress'
const PROMPT_POLISH_EVENT_CHANNEL = 'ipc:prompt-polish-event'

// The sandbox consumes GPU frames directly. No handles, pixel buffers or Electron
// objects cross the context bridge; an unmounted target simply drops late frames.
let receiverInstalled = false
const viewers = new Map<string, (ok: boolean, offscreen?: boolean) => void>()
function bindWindowReview(id: string, ready: (ok: boolean, offscreen?: boolean) => void) {
  if (!receiverInstalled) {
    sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture: texture }, key: string, offscreen: boolean) => {
      let frame: VideoFrame | undefined
      try {
        const first = viewers.get(key)
        if (!first || document.hidden) return
        const canvas = document.getElementById('review-live-' + key)
        if (!(canvas instanceof HTMLCanvasElement)) return
        frame = texture.getVideoFrame()
        if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth
        if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight
        const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
        if (!ctx) throw new Error('window_context')
        ctx.drawImage(frame, 0, 0)
        if (canvas.dataset.liveReady !== key) {
          canvas.dataset.liveReady = key
          first(true, offscreen)
        }
      } catch {
        viewers.get(key)?.(false)
      } finally {
        frame?.close()
        texture.release()
      }
    })
    receiverInstalled = true
  }
  viewers.set(id, ready)
  return () => { if (viewers.get(id) === ready) viewers.delete(id) }
}

const api = {
  bindWindowReview,
  customThemeDisabled: process.argv.includes(CUSTOM_THEME_DISABLED_RENDERER_ARGUMENT),
  /** Playwright smoke runs only (PI_E2E): lets tests reach renderer state for visual checks. */
  e2e: process.argv.includes('--pi-e2e'),
  platform: process.platform,

  invoke(channel: string, request?: unknown): Promise<unknown> {
    if (!isAllowedIpcChannel(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`))
    }
    return ipcRenderer.invoke(channel, request)
  },

  getPathForFile(file: File): string {
    try {
      const p = webUtils.getPathForFile(file)
      if (p) return p
    } catch (e) {
      /* fall through */
    }
    const legacy = (file as { path?: string }).path
    if (legacy) return legacy
    throw new Error('Could not resolve file path for attachment')
  },

  onEvent(callback: (event: AppEvent) => void): () => void {
    const handler = (_event: unknown, data: AppEvent): void => callback(data)
    ipcRenderer.on(EVENTS_CHANNEL, handler)
    return () => ipcRenderer.off(EVENTS_CHANNEL, handler)
  },

  onWorkerExit(
    callback: (info: { code: number; cwd: string; sessionFile?: string | null; poolKey?: string | null }) => void,
  ): () => void {
    const handler = (
      _event: unknown,
      data: { code: number; cwd: string; sessionFile?: string | null; poolKey?: string | null },
    ): void => callback(data)
    ipcRenderer.on(WORKER_EXIT_CHANNEL, handler)
    return () => ipcRenderer.off(WORKER_EXIT_CHANNEL, handler)
  },

  onAutoOpened(callback: (info: { workspaceId: string }) => void): () => void {
    const handler = (_event: unknown, data: { workspaceId: string }): void => callback(data)
    ipcRenderer.on('ipc:auto-opened', handler)
    return () => ipcRenderer.off('ipc:auto-opened', handler)
  },

  onExtensionUIRequest(callback: (request: unknown) => void): () => void {
    const handler = (_event: unknown, data: unknown): void => callback(data)
    ipcRenderer.on(EXT_UI_CHANNEL, handler)
    return () => ipcRenderer.off(EXT_UI_CHANNEL, handler)
  },

  onExtensionUIDismiss(callback: (payload: { type: string; id?: string; reason?: string }) => void): () => void {
    const handler = (_event: unknown, data: { type: string; id?: string; reason?: string }): void =>
      callback(data)
    ipcRenderer.on(EXT_UI_DISMISS_CHANNEL, handler)
    return () => ipcRenderer.off(EXT_UI_DISMISS_CHANNEL, handler)
  },

  onAppUpdateAvailable(callback: (info: unknown) => void): () => void {
    const handler = (_event: unknown, data: unknown): void => callback(data)
    ipcRenderer.on(APP_UPDATE_CHANNEL, handler)
    return () => ipcRenderer.off(APP_UPDATE_CHANNEL, handler)
  },

  onAppUpdateDownloadProgress(callback: (info: unknown) => void): () => void {
    const handler = (_event: unknown, data: unknown): void => callback(data)
    ipcRenderer.on(APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL, handler)
    return () => ipcRenderer.off(APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL, handler)
  },

  onBrowserEvent(callback: (event: BrowserEvent) => void): () => void {
    const handler = (_event: unknown, data: BrowserEvent): void => callback(data)
    ipcRenderer.on(BROWSER_EVENT_CHANNEL, handler)
    return () => ipcRenderer.off(BROWSER_EVENT_CHANNEL, handler)
  },

  onCanvasEvent(callback: (event: CanvasEvent) => void): () => void {
    const handler = (_event: unknown, data: CanvasEvent): void => callback(data)
    ipcRenderer.on(CANVAS_EVENT_CHANNEL, handler)
    return () => ipcRenderer.off(CANVAS_EVENT_CHANNEL, handler)
  },

  onPromptPolishEvent(callback: (event: PromptPolishStreamEvent) => void): () => void {
    const handler = (_event: unknown, data: PromptPolishStreamEvent): void => callback(data)
    ipcRenderer.on(PROMPT_POLISH_EVENT_CHANNEL, handler)
    return () => ipcRenderer.off(PROMPT_POLISH_EVENT_CHANNEL, handler)
  },

  onGitWorkspaceChanged(callback: (payload: { cwd: string }) => void): () => void {
    const handler = (_event: unknown, data: { cwd: string }): void => callback(data)
    ipcRenderer.on('ipc:git-workspace-changed', handler)
    return () => ipcRenderer.off('ipc:git-workspace-changed', handler)
  },

  onCloseRequested(callback: (info: { isStreaming: boolean; terminals?: number }) => void): () => void {
    const handler = (_event: unknown, data: { isStreaming: boolean; terminals?: number }): void => callback(data)
    ipcRenderer.on('ipc:close-requested', handler)
    return () => ipcRenderer.off('ipc:close-requested', handler)
  },
  onNotificationOpenSession(
    callback: (payload: {
      ok: boolean
      reason?: string
      workspaceId?: string
      sessionId?: string
      sessionFile?: string
    }) => void,
  ): () => void {
    const handler = (
      _event: unknown,
      data: {
        ok: boolean
        reason?: string
        workspaceId?: string
        sessionId?: string
        sessionFile?: string
      },
    ): void => callback(data)
    ipcRenderer.on('ipc:notification-open-session', handler)
    return () => ipcRenderer.off('ipc:notification-open-session', handler)
  },
  /** Terminal keystrokes: fire-and-forget (no invoke round trip per key). */
  terminalWrite(id: string, data: string): void {
    ipcRenderer.send('ipc:terminal-write', { id, data })
  },
  onTerminalData(callback: (payload: { id: string; data: string }) => void): () => void {
    const handler = (_event: unknown, data: { id: string; data: string }): void => callback(data)
    ipcRenderer.on('ipc:terminal-data', handler)
    return () => ipcRenderer.off('ipc:terminal-data', handler)
  },
  onTerminalExit(callback: (payload: { id: string; code: number }) => void): () => void {
    const handler = (_event: unknown, data: { id: string; code: number }): void => callback(data)
    ipcRenderer.on('ipc:terminal-exit', handler)
    return () => ipcRenderer.off('ipc:terminal-exit', handler)
  },
  ping: (): string => 'pong',
}

export type PiDesktopAPI = typeof api

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('piDesktop', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-expect-error non-isolated preload fallback when contextBridge unavailable
  window.piDesktop = api
}
