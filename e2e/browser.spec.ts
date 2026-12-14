import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchCleanApp } from './helpers/clean-launch'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const shotDir = path.join(root, 'test-results', 'browser')

type Seen = { path: string; secChUa?: string; acceptLanguage?: string }

function startServer(seen: Seen[]): Promise<http.Server> {
  const page = (title: string, body: string) => `<!doctype html><title>${title}</title><body style="font:16px sans-serif;margin:24px">${body}</body>`
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url ?? '', secChUa: req.headers['sec-ch-ua'] as string, acceptLanguage: req.headers['accept-language'] as string })
    res.setHeader('content-type', 'text/html; charset=utf-8')
    if (req.url === '/b') res.end(page('Page B', '<h1>Page B</h1>'))
    else if (req.url === '/missing') {
      res.statusCode = 404
      res.end('nope')
    } else if (req.url === '/form')
      res.end(
        page(
          'Form',
          `<main><h1>Settings</h1><p id="intro">Pick a plan below.</p>
           <button class="btn btn-primary" style="margin-top:40px;padding:12px 24px">Save</button>
           <div style="height:1600px"></div></main>
           <script>
             function LoginForm() {}
             document.querySelector('button').__reactFiber$e2e = { type: 'button', return: { type: LoginForm, _debugSource: { fileName: '/home/dev/app/src/components/LoginForm.tsx', lineNumber: 46 }, return: null } }
             console.error('boom from page')
             fetch('/missing')
           </script>`,
        ),
      )
    else res.end(page('Page A', '<h1 style="color:#2563eb">Page A</h1><a href="/b">to B</a>'))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

/** Main-side view state: only WebContentsViews other than the app renderer are browser tabs. */
async function viewState(app: ElectronApplication) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.contentView.children.length > 1) ?? BrowserWindow.getAllWindows()[0]
    const views = win.contentView.children.filter((v) => 'webContents' in v && (v as { webContents: Electron.WebContents }).webContents.id !== win.webContents.id) as Electron.WebContentsView[]
    return Promise.all(
      views.map(async (v) => ({
        url: v.webContents.getURL(),
        bounds: v.getBounds(),
        visible: v.getVisible(),
        page: v.webContents.getURL().startsWith('http')
          ? await v.webContents.executeJavaScript('({ua:navigator.userAgent,langs:navigator.languages,req:typeof require})')
          : null,
      })),
    )
  })
}

async function placeholderRect(window: Page) {
  return window.locator('[data-browser-viewport]').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  })
}


async function launchBrowser(configHome: string) {
  const project = path.join(configHome, 'browser-project')
  fs.mkdirSync(project)
  return launchCleanApp({
    env: { XDG_CONFIG_HOME: configHome, HOME: configHome, USERPROFILE: configHome, PI_CODING_AGENT_DIR: path.join(configHome, '.pi', 'agent') },
    config: { recentProjects: [project], currentProject: project, rightPanelPrefs: { browser: true } },
  })
}

async function enablePanel(window: Page) {
  await window.getByRole('button', { name: 'browser-project', exact: true }).first().click()
  await window.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'Browser', exact: true }).click()
}

/** Evaluate in the browser tab's main world (test-only inspection of the page). */
async function inPage<T>(app: ElectronApplication, code: string): Promise<T> {
  return app.evaluate(async ({ BrowserWindow }, src) => {
    const win = BrowserWindow.getAllWindows()[0]
    const v = win.contentView.children.find((c) => 'webContents' in c && (c as Electron.WebContentsView).webContents.id !== win.webContents.id) as Electron.WebContentsView
    return v.webContents.executeJavaScript(src)
  }, code) as Promise<T>
}

async function previewReference(window: Page, count: number, title: string) {
  const chips = window.locator('[data-pi-slot="reference-chip"]')
  await expect(chips).toHaveCount(count)
  await expect(window.locator('[data-pi-slot="composer-attachments"]')).toHaveCount(0)
  await expect(window.locator('[data-pi-slot="browser-control"]')).toHaveText('Control · Off')
  const button = chips.filter({ hasText: title }).getByRole('button').first()
  await button.click()
  const dialog = window.locator('dialog[open]')
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('built-in browser panel', () => {
  test('browses, tracks layout and hides under overlays', async () => {
    const seen: Seen[] = []
    const server = await startServer(seen)
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-browser-'))
    fs.mkdirSync(shotDir, { recursive: true })
    const app = await launchBrowser(configHome)
    try {
      const window = await app.firstWindow({ timeout: 45_000 })
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.unmaximize()
        win.setContentSize(1500, 950)
      })
      await window.waitForFunction(() => !!(window as unknown as { __piE2E?: unknown }).__piE2E, null, { timeout: 45_000 })
      await enablePanel(window)
      const address = window.getByRole('combobox', { name: /Address bar|地址栏/ })
      await expect(address).toBeVisible()
      expect(await viewState(app)).toEqual([]) // nothing created until the user navigates

      await address.fill(`127.0.0.1:${(server.address() as AddressInfo).port}/a`)
      await address.press('Enter')
      await expect.poll(async () => (await viewState(app))[0]?.url).toBe(`${base}/a`)
      await expect.poll(async () => (await viewState(app))[0]?.visible).toBe(true)

      // The page view follows the panel a frame or two after it appears; wait for the layout to settle.
      await expect
        .poll(async () => {
          const [view] = await viewState(app)
          const box = await placeholderRect(window)
          return Math.max(Math.abs(view.bounds.x - box.x), Math.abs(view.bounds.y - box.y), Math.abs(view.bounds.width - box.width))
        })
        .toBeLessThanOrEqual(2)
      const [tab] = await viewState(app)
      expect(tab.page.ua).not.toMatch(/Electron|pi-desktop|pi Desktop/i)
      // navigator.languages repeats the base language in Electron (known, not patched); headers are Chrome-shaped.
      expect(seen.find((s) => s.path === '/a')?.acceptLanguage ?? '').not.toMatch(/(^|,)([a-z]+)(;[^,]*)?,\2(;|,|$)/)
      expect(tab.page.req).toBe('undefined')
      // Client hints are only sent to https origins; opt-in network check (PI_E2E_NETWORK=1).
      if (process.env.PI_E2E_NETWORK === '1') {
        await address.fill('https://httpbin.org/headers')
        await address.press('Enter')
        await expect.poll(async () => (await viewState(app))[0]?.url, { timeout: 30_000 }).toBe('https://httpbin.org/headers')
        const echoed = await app.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          const v = win.contentView.children.find((c) => 'webContents' in c && (c as Electron.WebContentsView).webContents.id !== win.webContents.id) as Electron.WebContentsView
          for (let i = 0; i < 50 && v.webContents.isLoading(); i++) await new Promise((r) => setTimeout(r, 200))
          return v.webContents.executeJavaScript('document.body.innerText')
        })
        expect(echoed).toContain('Google Chrome')
        // The address bar swaps in the full URL on focus; focus first so fill's select-all sticks.
        await address.focus()
        await address.fill(`${base}/a`)
        await address.press('Enter')
        await expect.poll(async () => (await viewState(app))[0]?.url).toBe(`${base}/a`)
      }
      await window.screenshot({ path: path.join(shotDir, 'panel-renderer.png') })
      const pagePng = await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const v = win.contentView.children.find((c) => 'webContents' in c && (c as Electron.WebContentsView).webContents.id !== win.webContents.id) as Electron.WebContentsView
        return (await v.webContents.capturePage()).toPNG().toString('base64')
      })
      fs.writeFileSync(path.join(shotDir, 'panel-page.png'), Buffer.from(pagePng, 'base64'))

      // UI scale (CSS zoom on <html>): the view must still sit exactly over the placeholder.
      for (const zoom of ['1', '1.1', '0.9']) {
        await window.evaluate((z) => {
          document.documentElement.style.zoom = z
          document.documentElement.style.setProperty('--ui-zoom', z)
          window.dispatchEvent(new Event('resize'))
        }, zoom)
        await expect
          .poll(async () => {
            const [view] = await viewState(app)
            if (!view) return [false, false, false]
            const { x, y, width: w, height: h } = view.bounds
            return window.evaluate(({ x, y, w, h }) => {
              const inside = (px: number, py: number) => !!document.elementFromPoint(px, py)?.closest('[data-browser-viewport]')
              // 8px inset: the panel resize handle overlaps the panel's left edge by a few px.
              return [inside(x + 8, y + 8), inside(x + w - 8, y + h - 8), !inside(x - 8, y + 8) || !inside(x + 8, y - 8)]
            }, { x, y, w, h })
          }, { message: `zoom ${zoom}`, timeout: 5_000 })
          .toEqual([true, true, true])
      }
      await window.evaluate(() => {
        document.documentElement.style.zoom = '1'
        document.documentElement.style.setProperty('--ui-zoom', '1')
        window.dispatchEvent(new Event('resize'))
      })

      // Navigate, then go back with the toolbar button.
      await address.focus()
      await address.fill(`${base}/b`)
      await address.press('Enter')
      await expect.poll(async () => (await viewState(app))[0]?.url).toBe(`${base}/b`)
      await window.getByRole('button', { name: /^(Back|后退)$/ }).click()
      await expect.poll(async () => (await viewState(app))[0]?.url).toBe(`${base}/a`)

      // Expand into the chat column: the view grows with its placeholder.
      const before = (await viewState(app))[0].bounds.width
      await window.getByRole('button', { name: /^Expand full width$/ }).click()
      await expect.poll(async () => (await viewState(app))[0].bounds.width).toBeGreaterThan(before + 100)
      await window.keyboard.press('Escape')
      await expect.poll(async () => (await viewState(app))[0].bounds.width).toBeLessThan(before + 5)

      // A dialog over the panel hides the native view; closing it shows the view again.
      await window.evaluate(() => {
        const d = document.createElement('div')
        d.id = 'e2e-overlay'
        d.setAttribute('role', 'dialog')
        d.style.cssText = 'position:fixed;inset:0;z-index:9999'
        document.body.appendChild(d)
      })
      await expect.poll(async () => (await viewState(app))[0].visible).toBe(false)
      await window.evaluate(() => document.getElementById('e2e-overlay')?.remove())
      await expect.poll(async () => (await viewState(app))[0].visible).toBe(true)

      // Collapsing the right panel unmounts the panel and hides the view.
      await window.evaluate(() => {
        ;(window as unknown as { __piE2E: { useUIStore: { setState: (s: object) => void } } }).__piE2E.useUIStore.setState({ rightPanelCollapsed: true })
      })
      await expect.poll(async () => (await viewState(app))[0].visible).toBe(false)

      // Disabling the panel releases all tabs in Main.
      await window.evaluate(() => {
        const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => Record<string, unknown>; setState: (s: object) => void } } }).__piE2E
        useUIStore.setState({ rightPanelCollapsed: false, rightPanelPrefs: { ...(useUIStore.getState().rightPanelPrefs as object), browser: false } })
      })
      await expect.poll(async () => (await viewState(app)).length).toBe(0)
    } finally {
      await app.close()
      server.close()
      fs.rmSync(configHome, { recursive: true, force: true })
    }
  })

  test('annotations and page context reach the composer without touching the page', async () => {
    const seen: Seen[] = []
    const server = await startServer(seen)
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-browser-'))
    fs.mkdirSync(shotDir, { recursive: true })
    const app = await launchBrowser(configHome)
    try {
      const window = await app.firstWindow({ timeout: 45_000 })
      await window.waitForFunction(() => !!(window as unknown as { __piE2E?: unknown }).__piE2E, null, { timeout: 45_000 })
      await enablePanel(window)
      const address = window.getByRole('combobox', { name: /Address bar|地址栏/ })
      await address.fill(`${base}/form`)
      await address.press('Enter')
      await expect.poll(async () => (await viewState(app))[0]?.visible).toBe(true)
      await expect.poll(() => seen.some((s) => s.path === '/missing')).toBe(true)

      const domFingerprint = `(() => [...document.querySelectorAll('*')].map((e) => e.tagName + [...e.attributes].map((a) => a.name + '=' + a.value).join(',')).join('|'))()`
      const before = await inPage<string>(app, domFingerprint)

      // Annotation mode freezes the page into a screenshot; the native view hides.
      await window.getByRole('button', { name: /Annotate|批注/ }).click()
      const layer = window.locator('[data-annotation-layer]')
      await expect(layer).toBeVisible()
      await expect.poll(async () => (await viewState(app))[0].visible).toBe(false)
      const box = (await layer.boundingBox())!

      // 1) click the Save button (position read from the page) and comment.
      const btn = await inPage<{ x: number; y: number; width: number; height: number }>(app, `(() => { const r = document.querySelector('button').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)
      await window.mouse.move(box.x + btn.x + btn.width / 2, box.y + btn.y + btn.height / 2)
      await window.mouse.down()
      await window.mouse.up()
      const editor = layer.getByRole('textbox')
      await expect(editor).toBeVisible()
      await window.mouse.move(box.x + 5, box.y + box.height - 60)
      await editor.fill('Save button is too light')
      await window.screenshot({ path: path.join(shotDir, 'annotate-editor.png') })
      await editor.press('Enter')
      await expect(layer.getByText(/1 annotations|1 条批注/)).toBeVisible()

      // 2) drag an area.
      await window.mouse.move(box.x + 20, box.y + 10)
      await window.mouse.down()
      await window.mouse.move(box.x + 140, box.y + 60, { steps: 5 })
      await window.mouse.up()
      await expect(editor).toBeVisible()
      await editor.fill('Too much space here')
      await editor.press('Enter')
      await expect(layer.getByText(/2 annotations|2 条批注/)).toBeVisible()
      await window.screenshot({ path: path.join(shotDir, 'annotate.png') })

      // Opening the chooser must not unmount the annotated page or discard its draft.
      await window.getByTestId('right-dock-open-tab-btn').click()
      await expect(window.locator('[data-pi-slot="right-dock-launchpad"]')).toBeVisible()
      await window.keyboard.press('Escape')
      await expect(layer.getByText(/2 annotations|2 条批注/)).toBeVisible()
      await layer.getByRole('button', { name: 'Quote in chat' }).click()
      await expect(layer).toHaveCount(0)
      await expect.poll(async () => (await viewState(app))[0].visible).toBe(true)

      const preview = await previewReference(window, 1, 'Browser annotations')
      await expect(preview).toContainText(`${base}/form`)
      await expect(preview).toContainText('1. <button.btn.btn-primary> "Save" (LoginForm · src/components/LoginForm.tsx:46)')
      await expect(preview).toContainText('Save button is too light')
      await expect(preview).toContainText('2. ')
      await expect(preview).toContainText('Too much space here')
      await expect.poll(() => preview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
      await window.keyboard.press('Escape')
      await expect(preview).not.toBeVisible()

      // The page DOM never changed.
      expect(await inPage<string>(app, domFingerprint)).toBe(before)

      // Send menu: logs, selection, page content.
      const sendMenu = window.getByRole('button', { name: /Send to chat|发送到对话/ })
      await sendMenu.click()
      await window.getByRole('menuitem', { name: /Console|控制台/ }).click()
      const logs = await previewReference(window, 2, 'Console')
      await expect(logs).toContainText('boom from page')
      await expect(logs).toContainText(/network: GET 404 .*\/missing/)
      await window.keyboard.press('Escape')

      await inPage(app, `(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('intro')); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
      await sendMenu.click()
      await window.getByRole('menuitem', { name: /Selected text|选中文本/ }).click()
      const selected = await previewReference(window, 3, 'Selected text')
      await expect(selected).toContainText('> Pick a plan below.')
      await window.keyboard.press('Escape')

      await sendMenu.click()
      await window.getByRole('menuitem', { name: /Page content|页面内容/ }).click()
      const page = await previewReference(window, 4, 'Page content')
      await expect(page.locator('pre')).toContainText('Pick a plan below.')
      await page.getByRole('button', { name: 'Go to source' }).click()
      await expect.poll(async () => (await viewState(app))[0]?.visible).toBe(true)
      await expect(window.locator('[data-pi-slot="browser-control"]')).toHaveText('Control · Off')
      await window.screenshot({ path: path.join(shotDir, 'composer.png') })

      // Compare two captures on one board even after the first has been autosaved.
      const images = window.locator('[data-node-type="image"] img')
      const vault = path.join(configHome, '.pi', 'desktop', 'canvas-sessions')
      const savedNodes = () => fs.readdirSync(vault, { recursive: true, encoding: 'utf8' })
        .filter(file => file.endsWith('.canvas.json'))
        .map(file => JSON.parse(fs.readFileSync(path.join(vault, file), 'utf8')).payload.nodes.length)
      for (let i = 1; i <= 2; i++) {
        await window.getByRole('button', { name: /^Annotate/ }).click()
        await layer.getByRole('button', { name: 'Arrow' }).click()
        const rect = (await layer.boundingBox())!
        await window.mouse.move(rect.x + 20, rect.y + 24)
        await window.mouse.down()
        await window.mouse.move(rect.x + 180, rect.y + 60 * i, { steps: 5 })
        await window.mouse.up()
        await layer.getByRole('button', { name: 'Add to canvas' }).click()
        await expect(images.first()).toBeVisible({ timeout: 6000 })
        await expect.poll(savedNodes, { timeout: 6000 }).toEqual([i])
        await expect(images).toHaveCount(i, { timeout: 6000 })
        await expect.poll(() => images.evaluateAll(nodes => nodes.every(n => n instanceof HTMLImageElement && n.naturalWidth > 0))).toBe(true)
        if (i === 1) {
          await expect.poll(() => window.evaluate(async () => {
            const res = await window.piDesktop.invoke<{ surfaces?: Array<{ payload?: { filePath?: string } }> }>('ipc:canvas.hub.hydrate', {})
            return res?.surfaces?.[0]?.payload?.filePath
          })).toMatch(/\.canvas\.json$/)
          await window.locator('[data-panel-tab="browser"] [role="tab"]').click()
          await expect.poll(async () => (await viewState(app))[0].visible).toBe(true)
        }
      }
      await expect(window.locator('[data-pi-slot="canvas-document"]')).toBeVisible()
      await expect(window.locator('[data-pi-slot="composer-input"] [data-pi-slot="reference-chip"]')).toHaveCount(4)
    } finally {
      await app.close()
      server.close()
      fs.rmSync(configHome, { recursive: true, force: true })
    }
  })
})
