import { expect, test } from '@playwright/test'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

test('references stay frozen across a cold history load, without turning on browser control', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-reference-'))
  const seen: Seen[] = []
  let content = 'Version at capture'
  const site = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(`<!doctype html><title>Notes</title><main>${content}</main>`)
  })
  const model = startScriptedModel(() => ({ text: 'Reference received' }), seen)
  const port = await listen(model)
  const url = `http://127.0.0.1:${await listen(site)}/`
  const options = { home, keepHome: true }
  const historyChip = '[data-pi-slot="timeline-user-row"] [data-pi-slot="reference-chip"]'
  try {
    const agent = await launchAgentApp(port, options)
    let snapshot: string
    try {
      const { win } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'Browser' }).click()
      const address = win.getByRole('combobox', { name: 'Address bar' })
      await address.fill(url)
      await address.press('Enter')
      const control = win.locator('[data-pi-slot="browser-control"]')
      await control.click()
      await win.getByRole('radio', { name: 'Built-in', exact: true }).click()
      await expect(control).toHaveText('Control · Built-in')
      await win.getByRole('radio', { name: 'Off', exact: true }).click()
      await win.keyboard.press('Escape')
      const input = win.locator('[data-pi-slot="composer-input"]')
      await input.pressSequentially('Check captured notes ')
      await win.getByRole('button', { name: 'Send to chat' }).click()
      await win.getByRole('menuitem', { name: /Page content/ }).click()
      const draft = input.locator('[data-pi-slot="reference-chip"]')
      await expect(draft).toHaveCount(1)
      await win.keyboard.press('ControlOrMeta+z')
      await expect(draft).toHaveCount(0)
      await win.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y')
      await expect(draft).toHaveCount(1)
      snapshot = (await input.locator('[data-attachment-reference]').getAttribute('data-attachment-path'))!
      expect(snapshot.startsWith(join(home, '.config', 'Electron', 'clipboard-images', 'pi-clipboard-'))).toBe(true)
      await expect(control).toHaveText('Control · Off')
      await input.press('Enter')
      await expect(win.getByText('Reference received', { exact: true })).toBeVisible()
      const request = seen.find(s => s.firstUser.includes('Check captured notes'))
      expect(request?.firstUser).toContain(url)
      expect(request?.firstUser).not.toContain('tabId')
      expect(request?.tools.filter(name => name.startsWith('browser_'))).toEqual([])
      expect(request?.system).not.toContain('# Built-in browser')
      await expect(win.locator(historyChip)).toHaveCount(1)
    } finally {
      await agent.close()
    }

    // Sent snapshots must survive the normal seven-day clipboard sweep.
    const old = new Date(Date.now() - 10 * 86400_000)
    await utimes(snapshot, old, old)
    content = 'New live version'
    const cold = await launchAgentApp(port, options)
    try {
      const { win } = cold
      const row = win.locator('[data-session-file]').filter({ hasText: 'Check captured notes' }).locator('button').first()
      if (!await row.isVisible()) await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await row.click()
      await expect(win.getByText('Reference received', { exact: true })).toBeVisible()
      await expect(win.locator(historyChip)).toHaveCount(1, { timeout: 5000 })
      await win.locator(historyChip).getByRole('button').click()
      const dialog = win.locator('dialog[open]')
      await expect(dialog.locator('pre')).toContainText('Version at capture')
      await expect(dialog).not.toContainText(content)
      await dialog.getByRole('button', { name: 'Go to source' }).click()
      await expect(win.locator('[data-pi-slot="browser-control"]')).toHaveText('Control · Off')
    } finally {
      await cold.close()
    }
  } finally {
    site.close()
    model.close()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
