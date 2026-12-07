import { BrowserWindow } from 'electron'
import { registerHandler } from '../registry'
import { getMainWindow } from '../../window'
import { handleCloseDecision, handleCloseDecisionShown } from '../../window-close-guard'

function targetWindowFromEvent(sender?: Electron.WebContents): BrowserWindow | null {
  if (sender) {
    const win = BrowserWindow.fromWebContents(sender)
    if (win && !win.isDestroyed()) return win
  }
  return getMainWindow()
}

export function registerWindowControlHandlers(): void {
  registerHandler('ipc:window:close-decision', async (req) => {
    const action = (req as { action?: string } | null)?.action
    if (action !== 'wait' && action !== 'now' && action !== 'cancel') {
      return { ok: false, reason: 'invalid_action' }
    }
    return handleCloseDecision(action)
  })
  registerHandler('ipc:window:close-decision-shown', async () => {
    // Renderer confirms the dialog is visible: the no-answer fallback is cleared.
    handleCloseDecisionShown()
    return { ok: true }
  })

  registerHandler('ipc:window:minimize', async (_req, event) => {
    targetWindowFromEvent(event?.sender)?.minimize()
    return { ok: true }
  })

  registerHandler('ipc:window:maximize', async (_req, event) => {
    const win = targetWindowFromEvent(event?.sender)
    if (!win) return { maximized: false }
    if (win.isMaximized()) {
      win.unmaximize()
      return { maximized: false }
    }
    win.maximize()
    return { maximized: true }
  })

  registerHandler('ipc:window:close', async (_req, event) => {
    targetWindowFromEvent(event?.sender)?.close()
    return { ok: true }
  })

  registerHandler('ipc:window:isMaximized', async (_req, event) => {
    return { maximized: targetWindowFromEvent(event?.sender)?.isMaximized() ?? false }
  })
}