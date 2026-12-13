import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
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

  test('searches npm for pi packages and marks what is already configured', async () => {
    test.setTimeout(150_000)
    const queries: string[] = []
    const registry = http.createServer((req, res) => {
      queries.push(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('text') ?? '')
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({
        objects: [
          { package: { name: 'pi-mail-demo', version: '1.2.0', description: 'Mail tools for pi', publisher: { username: 'demo' }, links: { repository: 'https://github.com/demo/pi-mail-demo' } }, downloads: { weekly: 1234 } },
          { package: { name: 'pi-already-here', version: '0.1.0', description: 'Configured already' }, downloads: { weekly: 5 } },
        ],
      }))
    })
    await new Promise<void>((resolve) => registry.listen(0, '127.0.0.1', resolve))
    process.env.PI_DESKTOP_NPM_SEARCH_URL = `http://127.0.0.1:${(registry.address() as AddressInfo).port}/-/v1/search`
    const model = startScriptedModel(() => ({ text: 'ok' }), [])
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    const settingsFile = path.join(agent.home, '.pi', 'agent', 'settings.json')
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), packages: ['npm:pi-already-here'] }))
    try {
      await agent.newSession()
      await win.getByTestId('rail-settings').click()
      await win.getByText('Extensions', { exact: true }).first().click()

      const section = win.locator('[data-pi-slot="pi-packages"]')
      await expect(section.locator('[data-pi-slot="pi-package-row"]')).toHaveCount(1, { timeout: 30_000 })
      await section.locator('[data-pi-slot="pi-packages-search-input"]').fill('mail')
      await section.locator('[data-pi-slot="pi-packages-search-submit"]').click()
      const hits = section.locator('[data-pi-slot="pi-package-hit"]')
      await expect(hits).toHaveCount(2, { timeout: 30_000 })
      await expect(hits.nth(0)).toContainText('pi-mail-demo')
      await expect(hits.nth(0)).toContainText('Mail tools for pi')
      await expect(hits.nth(0)).toContainText('weekly downloads')
      await expect(hits.nth(0).locator('[data-pi-slot="pi-package-hit-install"]')).toBeEnabled()
      await expect(hits.nth(1)).toContainText('Installed')
      expect(queries.at(-1)).toBe('keywords:pi-package mail')
      if (process.env.SHOT) await section.screenshot({ path: process.env.SHOT.replace('.png', '-search.png') })

      // The recommended list now includes Google and GitHub integrations.
      await win.getByRole('button', { name: /Adapted Extensions · Quick Install/ }).click()
      await expect(win.getByText('Gmail', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
      await expect(win.getByText('GitHub PR status', { exact: true }).first()).toBeVisible()
      // Plugins that need a sign-in, key or setup command say so on the card.
      const bot = win.getByText('GitHub bot identity', { exact: true }).first()
      await expect(bot).toBeVisible()
      await expect(win.getByText(/send \/github-app-auth setup/).first()).toBeVisible()
      if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT.replace('.png', '-curated.png') })
    } finally {
      delete process.env.PI_DESKTOP_NPM_SEARCH_URL
      await agent.close()
      model.close()
      registry.close()
    }
  })

  test('the plugins page searches npm only from its dedicated view', async () => {
    test.setTimeout(150_000)
    const queries: string[] = []
    const registry = http.createServer((req, res) => {
      queries.push(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('text') ?? '')
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({
        objects: [
          { package: { name: 'pi-github-demo', version: '2.0.0', description: 'GitHub tools for pi', publisher: { username: 'demo' } }, downloads: { weekly: 4200 } },
          { package: { name: 'pi-web-access', version: '0.48.0', description: 'Already featured' }, downloads: { weekly: 150000 } },
          { package: { name: 'pi-already-here', version: '0.1.0', description: 'Configured already' }, downloads: { weekly: 5 } },
        ],
      }))
    })
    await new Promise<void>((resolve) => registry.listen(0, '127.0.0.1', resolve))
    process.env.PI_DESKTOP_NPM_SEARCH_URL = `http://127.0.0.1:${(registry.address() as AddressInfo).port}/-/v1/search`
    const model = startScriptedModel(() => ({ text: 'ok' }), [])
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    const settingsFile = path.join(agent.home, '.pi', 'agent', 'settings.json')
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), packages: ['npm:pi-already-here'] }))
    try {
      await agent.newSession()
      await win.getByText('Plugins', { exact: true }).first().click()
      const hub = win.getByTestId('plugins-hub-page')
      const search = hub.getByRole('searchbox')
      await search.fill('local-only')
      const section = hub.locator('[data-pi-slot="plugins-npm-section"]')
      await expect(section).toHaveCount(0)
      await hub.getByRole('navigation').getByRole('button', { name: 'npm', exact: true }).click()
      await expect(search).toHaveValue('')
      await search.fill('GitHub')
      await expect(section).toContainText('pi packages on npm')
      const hits = section.locator('[data-pi-slot="plugins-npm-hit"]')
      await expect(hits).toHaveCount(2, { timeout: 30_000 })
      await expect(hits.nth(0)).toContainText('pi-github-demo')
      await expect(hits.nth(0)).toContainText('GitHub tools for pi')
      await expect(hits.nth(0).getByRole('button', { name: 'Install pi-github-demo' })).toBeEnabled()
      await expect(hits.nth(1)).toContainText('pi-already-here')
      await expect(hits.nth(1).getByTitle('Installed')).toBeVisible()
      expect(queries).toEqual(['keywords:pi-package GitHub'])
      // Featured packages are already in the local catalog.
      await expect(section).not.toContainText('Already featured')
      if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT.replace('.png', '-hub.png') })
    } finally {
      delete process.env.PI_DESKTOP_NPM_SEARCH_URL
      await agent.close()
      model.close()
      registry.close()
    }
  })
})
