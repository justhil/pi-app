import { BrowserWindow, screen, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import {
  CANVAS_EVENT_CHANNEL,
  type CanvasEvent,
  type CanvasPopoutStateEvent,
  type CanvasPopoutSubmitPromptEvent,
  type CanvasPopoutSyncEvent,
} from '@shared/canvas-types'
import { canvasHub } from './canvas-hub'
import { canvasTransitions } from './canvas-transitions'
import { customThemeRendererArgument } from '../custom-theme-startup'
import { resolvePreloadEntry, resolveRendererEntry } from '../utility-entry-path'
import { getMainWindow, isE2eTestMode, readRendererSandboxEnabled } from '../window'

let popoutWindow: BrowserWindow | null = null
let popoutAlwaysOnTop = false
let lastSavedPopoutBounds: { x: number; y: number; width: number; height: number } | null = null
let latestSnapshotFromMain: CanvasPopoutSyncEvent | null = null
let popoutReady = false
let releasing: BrowserWindow | null = null
let closing: Promise<{ ok: boolean }> | undefined

function sendToWindow(win: BrowserWindow | null, event: CanvasEvent): void {
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(CANVAS_EVENT_CHANNEL, event)
  } catch {
    /* ignore disposed webContents */
  }
}

function broadcastPopoutState(): void {
  const state: CanvasPopoutStateEvent = {
    type: 'canvas-popout-state',
    open: isCanvasPopoutOpen(),
    alwaysOnTop: popoutAlwaysOnTop,
  }
  sendToWindow(getMainWindow(), state)
  sendToWindow(popoutWindow, state)
}

export function isCanvasPopoutOpen(): boolean {
  return Boolean(popoutWindow && !popoutWindow.isDestroyed())
}

export function getCanvasPopoutWindow(): BrowserWindow | null {
  return isCanvasPopoutOpen() ? popoutWindow : null
}

/**
 * Single Active Host routing: when the native Pop-out window is open and ready,
 * AI `canvas_*` tool calls go directly to the Pop-out window so there is only ONE active canvas host.
 */
export function getActiveCanvasHostWindow(): BrowserWindow | null {
  if (popoutWindow && !popoutWindow.isDestroyed() && popoutReady) {
    return popoutWindow
  }
  return getMainWindow()
}

export function getCanvasPopoutState(sender?: Electron.WebContents): { open: boolean; alwaysOnTop: boolean } {
  // The document can finish loading before the lazy React host installs its IPC listener.
  // Only the detached host's own post-subscription handshake makes it a valid target.
  const win = getCanvasPopoutWindow()
  if (win && sender === win.webContents) {
    popoutReady = true
    if (latestSnapshotFromMain) {
      // The host may have been drawing throughout the pop-out's startup.
      sendToWindow(win, { ...latestSnapshotFromMain, surfaces: canvasHub.getSnapshot().surfaces })
    }
  }
  return {
    open: isCanvasPopoutOpen(),
    alwaysOnTop: popoutAlwaysOnTop,
  }
}

export function openCanvasPopoutWindow(initialSync?: Omit<CanvasPopoutSyncEvent, 'type' | 'source'>): {
  ok: boolean
  open: boolean
  alwaysOnTop: boolean
} {
  if (initialSync) {
    latestSnapshotFromMain = {
      type: 'canvas-popout-sync',
      source: 'main',
      ...initialSync,
    }
  }

  if (popoutWindow && !popoutWindow.isDestroyed()) {
    if (popoutWindow.isMinimized()) popoutWindow.restore()
    popoutWindow.focus()
    broadcastPopoutState()
    return { ok: true, open: true, alwaysOnTop: popoutAlwaysOnTop }
  }

  const mainWin = getMainWindow()
  const display = mainWin
    ? screen.getDisplayMatching(mainWin.getBounds())
    : screen.getPrimaryDisplay()
  const wa = display.workArea
  const width = Math.min(1180, Math.max(760, Math.round(wa.width * 0.62)))
  const height = Math.min(860, Math.max(580, Math.round(wa.height * 0.78)))
  const x = lastSavedPopoutBounds?.x ?? Math.round(wa.x + (wa.width - width) / 2)
  const y = lastSavedPopoutBounds?.y ?? Math.round(wa.y + (wa.height - height) / 2)

  popoutReady = false
  const win = new BrowserWindow({
    x,
    y,
    width: lastSavedPopoutBounds?.width ?? width,
    height: lastSavedPopoutBounds?.height ?? height,
    minWidth: 520,
    minHeight: 420,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 10 } }
      : {}),
    title: 'pi Desktop — Canvas',
    webPreferences: {
      preload: resolvePreloadEntry('index.cjs'),
      additionalArguments: [customThemeRendererArgument(), ...(isE2eTestMode() ? ['--pi-e2e'] : [])],
      sandbox: readRendererSandboxEnabled(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  popoutWindow = win

  win.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  win.on('ready-to-show', () => {
    if (popoutAlwaysOnTop) {
      applyAlwaysOnTop(win, true)
    }
    win.show()
  })

  win.webContents.on('did-start-loading', () => {
    if (popoutWindow === win) popoutReady = false
  })

  const captureBounds = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return
    lastSavedPopoutBounds = win.getBounds()
  }
  win.on('moved', captureBounds)
  win.on('resized', captureBounds)

  win.on('close', event => {
    if (win === popoutWindow && popoutReady && releasing !== win) {
      event.preventDefault()
      void closeCanvasPopoutWindow()
    }
  })

  win.on('closed', () => {
    if (popoutWindow === win) {
      if (latestSnapshotFromMain && popoutReady) {
        sendToWindow(getMainWindow(), { ...latestSnapshotFromMain, source: 'popout', surfaces: canvasHub.getSnapshot().surfaces })
      }
      releasing = null
      popoutWindow = null
      popoutReady = false
      latestSnapshotFromMain = null
    }
    broadcastPopoutState()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL']
    const sep = base.includes('?') ? '&' : '?'
    void win.loadURL(`${base}${sep}window=canvas-popout`)
  } else {
    void win.loadFile(resolveRendererEntry('index.html'), {
      query: { window: 'canvas-popout' },
    })
  }

  broadcastPopoutState()
  return { ok: true, open: true, alwaysOnTop: popoutAlwaysOnTop }
}

function applyAlwaysOnTop(win: BrowserWindow, enabled: boolean): void {
  if (win.isDestroyed()) return
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(enabled, 'floating')
    win.setVisibleOnAllWorkspaces(enabled, { visibleOnFullScreen: enabled })
  } else {
    win.setAlwaysOnTop(enabled, 'normal')
  }
}

export function setCanvasPopoutAlwaysOnTop(enabled: boolean): { ok: boolean; alwaysOnTop: boolean } {
  popoutAlwaysOnTop = Boolean(enabled)
  if (popoutWindow && !popoutWindow.isDestroyed()) {
    applyAlwaysOnTop(popoutWindow, popoutAlwaysOnTop)
  }
  broadcastPopoutState()
  return { ok: true, alwaysOnTop: popoutAlwaysOnTop }
}

export async function closeCanvasPopoutWindow(quitting = false): Promise<{ ok: boolean }> {
  const win = getCanvasPopoutWindow()
  if (!win) return { ok: true }
  if (quitting || !popoutReady) {
    releasing = win
    win.close()
    return { ok: true }
  }
  if (closing) return closing
  // The popout's active tab can differ from the original main-window tab. Flush
  // all mounted owners, including a just-finished gesture, before releasing it.
  const ids = canvasHub.getSnapshot().surfaces.map(surface => surface.id)
  closing = (async () => {
    if (!await canvasTransitions.prepare(ids, true)) return { ok: false }
    try {
      if (win === popoutWindow && !win.isDestroyed()) {
        releasing = win
        win.close()
      }
      return { ok: true }
    } finally {
      canvasTransitions.finish(ids, true)
    }
  })().finally(() => { closing = undefined })
  return closing
}

export function syncCanvasPopoutState(event: CanvasPopoutSyncEvent): { ok: boolean } {
  if (!isCanvasPopoutOpen()) return { ok: false }
  const prior = latestSnapshotFromMain
  if (event.source === 'main') {
    const same = prior && event.sessionFile === prior.sessionFile && event.workspaceRoot === prior.workspaceRoot
    latestSnapshotFromMain = {
      ...event,
      ...(same && event.activeSurfaceId === undefined ? { activeSurfaceId: prior.activeSurfaceId, view: prior.view } : {}),
      surfaces: undefined,
    }
    if (popoutReady) sendToWindow(popoutWindow, event)
  } else {
    if (!prior || event.sessionFile !== prior.sessionFile || event.workspaceRoot !== prior.workspaceRoot) return { ok: false }
    latestSnapshotFromMain = {
      ...prior, activeSurfaceId: event.activeSurfaceId, view: event.view, showAllSessions: event.showAllSessions,
    }
  }
  return { ok: true }
}

export function forwardPopoutPromptToMain(event: Omit<CanvasPopoutSubmitPromptEvent, 'type'>): { ok: boolean } {
  const mainWin = getMainWindow()
  if (!mainWin || mainWin.isDestroyed()) return { ok: false }
  sendToWindow(mainWin, {
    type: 'canvas-popout-submit-prompt',
    ...event,
  })
  return { ok: true }
}

export function forwardPopoutAbortToMain(): { ok: boolean } {
  const mainWin = getMainWindow()
  if (!mainWin || mainWin.isDestroyed()) return { ok: false }
  sendToWindow(mainWin, { type: 'canvas-popout-abort-run' })
  return { ok: true }
}
