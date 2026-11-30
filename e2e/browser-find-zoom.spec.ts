import { test, expect } from '@playwright/test'
import http from 'node:http'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

test('find in page and page zoom', async () => {
  const site = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(`<!doctype html><title>find</title><body style="font:16px sans-serif">${Array.from({ length: 30 }, (_, i) => `<p>row ${i} ${i % 10 === 0 ? 'needle' : 'hay'}</p>`).join('')}</body>`)
  })
  const base = `http://127.0.0.1:${await listen(site)}`
  const seen: Seen[] = []
  const model = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(model))
  const { win, app } = agent
  // Pick the view showing the test site: the window can hold other web views too, and reading
  // the wrong one leaves the zoom stuck at 1.
  const pageZoom = () =>
    app.evaluate(({ BrowserWindow }, site) => {
      const w = BrowserWindow.getAllWindows()[0]
      const views = w.contentView.children.filter((c) => 'webContents' in c && (c as Electron.WebContentsView).webContents.id !== w.webContents.id) as Electron.WebContentsView[]
      const v = views.find((c) => c.webContents.getURL().startsWith(site)) ?? views[0]
      return v.webContents.getZoomFactor()
    }, base)
  try {
    // The app opens on the home page, which has no right panel: start a conversation first.
    await agent.newSession()
    // The browser panel is off in the default panel prefs; the persisted prefs load after start-up,
    // so re-apply until the address bar shows.
    const address = win.getByRole('combobox', { name: /Address bar/ })
    await expect
      .poll(async () => {
        await win.evaluate(() => {
          const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => Record<string, unknown>; setState: (s: object) => void } } }).__piE2E
          const prefs = { ...(useUIStore.getState().rightPanelPrefs as object), browser: true }
          useUIStore.setState({ rightPanelPrefs: prefs, activePanel: 'browser', rightPanelCollapsed: false, rightPanelExpandedOnNarrow: true, rightPanelWidth: 560 })
        })
        await win.waitForTimeout(300)
        return address.count()
      }, { timeout: 30_000 })
      .toBe(1)
    await address.fill(`${base}/`)
    await address.press('Enter')
    await win.waitForTimeout(1200)

    // Ctrl/⌘+F from the panel chrome opens the find bar; matches are counted.
    await address.focus()
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
    const find = win.getByRole('textbox', { name: 'Find in page' })
    await expect(find).toBeFocused()
    await find.fill('needle')
    await expect(win.getByRole('search')).toContainText('1/3')
    await find.press('Enter')
    await expect(win.getByRole('search')).toContainText('2/3')
    await find.press('Shift+Enter')
    await expect(win.getByRole('search')).toContainText('1/3')
    await find.fill('missing')
    await expect(win.getByRole('search')).toContainText('No results')
    await find.press('Escape')
    await expect(win.getByRole('search')).toHaveCount(0)

    // Zoom steps and reset.
    // The shortcut right after focusing can be lost; retry until the page zoom moves.
    await expect(async () => {
      if ((await pageZoom()) < 1.05) {
        await address.press(process.platform === 'darwin' ? 'Meta+=' : 'Control+=')
      }
      await expect.poll(pageZoom, { timeout: 2_000 }).toBeCloseTo(1.1, 2)
    }).toPass({ timeout: 20_000 })
    // Reset lives in the toolbar's More menu once the zoom is off 100%.
    await win.getByRole('button', { name: /^(More|更多)$/ }).click()
    const reset = win.getByRole('menuitem', { name: /Reset to 100%/ })
    await expect(reset).toContainText('110%')
    await reset.click()
    await expect.poll(pageZoom).toBeCloseTo(1, 2)
  } finally {
    await agent.close()
    model.close()
    site.close()
  }
})
