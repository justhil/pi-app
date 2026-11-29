import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

/** `pi install <path>` / `pi remove` from the extensions page, written to the same settings.json terminal pi reads. */
test.describe('pi packages', () => {
  test('installs a local package, lists it, and removes it again', async () => {
    test.setTimeout(150_000)
    const model = startScriptedModel(() => ({ text: 'ok' }), [])
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    const pkgDir = path.join(agent.home, 'local-pi-pkg')
    fs.mkdirSync(path.join(pkgDir, 'extensions'), { recursive: true })
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'local-pi-pkg', version: '1.0.0', pi: { extensions: ['./extensions'] } }))
    fs.writeFileSync(path.join(pkgDir, 'extensions', 'hello.ts'), 'export default function () {}\n')
    const settingsFile = path.join(agent.home, '.pi', 'agent', 'settings.json')
    const configured = () => {
      try {
        return JSON.stringify(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).packages ?? [])
      } catch {
        return ''
      }
    }
    try {
      await agent.newSession()
      await win.getByTestId('rail-settings').click()
      await win.getByText('Extensions', { exact: true }).first().click()

      const section = win.locator('[data-pi-slot="pi-packages"]')
      await expect(section).toBeVisible()
      await expect(section).toContainText('No packages installed yet.', { timeout: 30_000 })

      await section.locator('[data-pi-slot="pi-packages-source"]').fill(pkgDir)
      await section.locator('[data-pi-slot="pi-packages-install"]').click()
      const row = section.locator('[data-pi-slot="pi-package-row"]')
      await expect(row).toHaveCount(1, { timeout: 60_000 })
      await expect(row).toContainText('All projects')
      await expect.poll(configured, { timeout: 10_000 }).toContain('local-pi-pkg')
      if (process.env.SHOT) await section.screenshot({ path: process.env.SHOT })

      // Remove asks once more on the same button before it acts.
      const remove = row.locator('[data-pi-slot="pi-package-remove"]')
      await remove.click()
      await expect(remove).toHaveText('Confirm remove')
      await remove.click()
      await expect(row).toHaveCount(0, { timeout: 60_000 })
      await expect.poll(configured, { timeout: 10_000 }).not.toContain('local-pi-pkg')
    } finally {
      await agent.close()
      model.close()
    }
  })
})
