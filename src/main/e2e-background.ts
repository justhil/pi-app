import { screen, type App, type BrowserWindow } from 'electron'

/**
 * Local e2e runs with `PI_E2E_BACKGROUND=1` (on top of `PI_E2E=1`): every window stays
 * off-screen and never takes focus, so a test run does not interrupt whoever is using the
 * machine. Off by default; nothing changes outside tests.
 */
export function isE2eBackground(): boolean {
  const e2e = process.env.PI_E2E
  return (e2e === '1' || e2e === 'true' || e2e === 'yes') && process.env.PI_E2E_BACKGROUND === '1'
}

/**
 * Just past the right edge of every display. Not (-32000, -32000): Windows parks minimized windows
 * there, and a window placed at that spot is treated as minimized (resizes and zoom are ignored).
 */
function offscreenPoint(): { x: number; y: number } {
  try {
    const right = Math.max(...screen.getAllDisplays().map((d) => d.bounds.x + d.bounds.width))
    return { x: right + 200, y: 0 }
  } catch {
    return { x: 20000, y: 0 }
  }
}

/** Keep rendering at full speed although the window is never on screen. */
export function applyE2eBackgroundSwitches(app: App): void {
  if (!isE2eBackground()) return
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

/** Park the window off-screen (call after positioning it). */
export function parkOffscreen(win: BrowserWindow): void {
  if (!isE2eBackground() || win.isDestroyed()) return
  const { x, y } = offscreenPoint()
  win.setPosition(x, y)
}

/**
 * Off-screen, out of the taskbar, and every show / focus / restore stays inactive. The app still
 * sees a shown, unminimized window as focused, so foreground logic behaves as in a normal run.
 */
export function keepInBackground(win: BrowserWindow): void {
  if (!isE2eBackground()) return
  win.setSkipTaskbar(true)
  parkOffscreen(win)
  const seemsFocused = () => !win.isDestroyed() && win.isVisible() && !win.isMinimized()
  win.isFocused = seemsFocused
  win.show = () => win.showInactive()
  win.restore = () => win.showInactive()
  win.focus = () => {
    if (seemsFocused()) win.emit('focus')
  }
  win.moveTop = () => {}
}
