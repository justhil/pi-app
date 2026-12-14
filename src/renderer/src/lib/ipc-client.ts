import type { AppEvent } from '@shared/app-events'
import type { AppUpdateAvailableInfo, AppUpdateDownloadProgress } from '@shared/app-update'
import type { WorkerExitInfo } from '@renderer/lib/worker-exit-runtime'
import type { BrowserEvent } from '@shared/browser-types'
import type { CanvasEvent } from '@shared/canvas-types'
import type {
  CanvasLibraryChange, CanvasLibraryChangeResult, CanvasLibraryCleanup, CanvasLibraryCleanupResult,
  CanvasLibraryList, CanvasLibraryListResult, CanvasLibraryOpen, CanvasLibraryOpenResult, CanvasLibraryRefreshReview,
} from '@shared/canvas-library'
import type { PromptPolishStreamEvent } from '@shared/prompt-polish-types'

declare global {
  interface Window {
    piDesktop?: {
      readonly customThemeDisabled?: boolean
      readonly platform?: string
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      invoke: (channel: string, request?: any) => Promise<any>
      getPathForFile: (file: File) => string
      onEvent: (callback: (event: AppEvent) => void) => () => void
      onWorkerExit: (callback: (info: WorkerExitInfo) => void) => () => void
      onAutoOpened: (callback: (info: { workspaceId: string }) => void) => () => void
      onExtensionUIRequest: (callback: (request: unknown) => void) => () => void
      onExtensionUIDismiss: (callback: (payload: { type: string; id?: string; reason?: string }) => void) => () => void
      onAppUpdateAvailable: (callback: (info: AppUpdateAvailableInfo) => void) => () => void
      onAppUpdateDownloadProgress?: (callback: (info: AppUpdateDownloadProgress) => void) => () => void
      onGitWorkspaceChanged: (callback: (payload: { cwd: string }) => void) => () => void
      onBrowserEvent?: (callback: (event: BrowserEvent) => void) => () => void
      bindWindowReview?: (id: string, ready: (ok: boolean, offscreen?: boolean) => void) => () => void
      onCanvasEvent?: (callback: (event: CanvasEvent) => void) => () => void
      onPromptPolishEvent?: (callback: (event: PromptPolishStreamEvent) => void) => () => void
      onCloseRequested?: (callback: (info: { isStreaming: boolean; terminals?: number }) => void) => () => void
      onNotificationOpenSession?: (
        callback: (payload: {
          ok: boolean
          reason?: string
          workspaceId?: string
          sessionId?: string
          sessionFile?: string
        }) => void,
      ) => () => void
      terminalWrite?: (id: string, data: string) => void
      onTerminalData?: (callback: (payload: { id: string; data: string }) => void) => () => void
      onTerminalExit?: (callback: (payload: { id: string; code: number }) => void) => () => void
      ping: () => string
    }
  }
}

class IpcClientImpl {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async invoke<M extends string>(method: M, request?: any): Promise<any> {
    if (!window.piDesktop) {
      console.warn(`[IPC] piDesktop not available, stubbing ${method}`)
      return {}
    }
    return window.piDesktop.invoke(`ipc:${method}`, request)
  }
}

export const ipcClient = new IpcClientImpl()

export const canvasLibraryClient = {
  list: (req: CanvasLibraryList): Promise<CanvasLibraryListResult> => ipcClient.invoke('canvas.library.list', req),
  open: (req: CanvasLibraryOpen): Promise<CanvasLibraryOpenResult> => ipcClient.invoke('canvas.library.open', req),
  change: (req: CanvasLibraryChange): Promise<CanvasLibraryChangeResult> => ipcClient.invoke('canvas.library.change', req),
  cleanup: (req: CanvasLibraryCleanup): Promise<CanvasLibraryCleanupResult> => ipcClient.invoke('canvas.library.cleanup', req),
  refreshReview: (req: CanvasLibraryRefreshReview): Promise<CanvasLibraryOpenResult> => ipcClient.invoke('canvas.library.refreshReview', req),
}

export function onAppEvent(callback: (event: AppEvent) => void): () => void {
  if (!window.piDesktop) {
    console.warn('[IPC] piDesktop not available, event subscription disabled')
    return () => {}
  }
  return window.piDesktop.onEvent(callback)
}

export function onBrowserEvent(callback: (event: BrowserEvent) => void): () => void {
  if (!window.piDesktop?.onBrowserEvent) return () => {}
  return window.piDesktop.onBrowserEvent(callback)
}

export function onCanvasEvent(callback: (event: CanvasEvent) => void): () => void {
  if (!window.piDesktop?.onCanvasEvent) return () => {}
  return window.piDesktop.onCanvasEvent(callback)
}

export function onPromptPolishEvent(callback: (event: PromptPolishStreamEvent) => void): () => void {
  if (!window.piDesktop?.onPromptPolishEvent) return () => {}
  return window.piDesktop.onPromptPolishEvent(callback)
}

export function onWorkerExit(callback: (info: WorkerExitInfo) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onWorkerExit(callback)
}

export function onAutoOpened(callback: (info: { workspaceId: string }) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onAutoOpened(callback)
}

export function onExtensionUIRequest(callback: (request: unknown) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onExtensionUIRequest(callback)
}

export function onExtensionUIDismiss(
  callback: (payload: { type: string; id?: string; reason?: string }) => void,
): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onExtensionUIDismiss(callback)
}

export function onAppUpdateAvailable(callback: (info: AppUpdateAvailableInfo) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onAppUpdateAvailable(callback)
}

export function onAppUpdateDownloadProgress(
  callback: (info: AppUpdateDownloadProgress) => void,
): () => void {
  if (!window.piDesktop?.onAppUpdateDownloadProgress) return () => {}
  return window.piDesktop.onAppUpdateDownloadProgress(callback)
}

export function onGitWorkspaceChanged(callback: (payload: { cwd: string }) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onGitWorkspaceChanged(callback)
}

export function onCloseRequested(
  callback: (info: { isStreaming: boolean; terminals?: number }) => void,
): () => void {
  if (!window.piDesktop?.onCloseRequested) return () => {}
  return window.piDesktop.onCloseRequested(callback)
}

export function onNotificationOpenSession(
  callback: (payload: {
    ok: boolean
    reason?: string
    workspaceId?: string
    sessionId?: string
    sessionFile?: string
  }) => void,
): () => void {
  if (!window.piDesktop?.onNotificationOpenSession) return () => {}
  return window.piDesktop.onNotificationOpenSession(callback)
}
