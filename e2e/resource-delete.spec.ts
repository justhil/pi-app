import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

/** Deleting a global extension or a user skill from settings, and leaving the Plugins page from the sidebar. */
test.describe('resource delete and plugins navigation', () => {
  test('deletes a global extension and a user skill after a second click', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-agent-'))
    const agentDir = path.join(home, '.pi', 'agent')
    const extFile = path.join(agentDir, 'extensions', 'tidy-ext.ts')
    const skillDir = path.join(agentDir, 'skills', 'tidy-skill')
    fs.mkdirSync(path.dirname(extFile), { recursive: true })
    fs.writeFileSync(extFile, 'export default function () {}\n')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: tidy-skill\ndescription: A skill the test deletes\n---\n\nDo nothing.\n')
    const model = startScriptedModel(() => ({ text: 'ok' }), [])
    const agent = await launchAgentApp(await listen(model), { home })
    const { win } = agent
    try {
      await agent.newSession()
      await win.getByTestId('rail-settings').click()
      await win.getByText('Extensions', { exact: true }).first().click()

      const row = win.locator('[data-pi-slot="extension-row"]', { has: win.getByText('tidy-ext', { exact: true }) })
      await expect(row).toBeVisible({ timeout: 30_000 })
      const del = row.locator('[data-pi-slot="extension-delete"]')
      await del.click()
      await expect(del).toHaveText('Confirm delete')
      expect(fs.existsSync(extFile)).toBe(true)
      await del.click()
      await expect.poll(() => fs.existsSync(extFile), { timeout: 15_000 }).toBe(false)
      await expect(win.getByText('tidy-ext', { exact: true })).toHaveCount(0, { timeout: 15_000 })

      await win.getByText('Skills', { exact: true }).first().click()
      await win.getByText('tidy-skill', { exact: true }).first().click({ timeout: 30_000 })
      const skillDelete = win.locator('[data-pi-slot="skill-delete"]')
      await expect(skillDelete).toBeVisible()
      await skillDelete.click()
      await expect(skillDelete).toHaveText('Confirm delete')
      await skillDelete.click()
      await expect.poll(() => fs.existsSync(skillDir), { timeout: 15_000 }).toBe(false)
      await expect(win.getByText('tidy-skill', { exact: true })).toHaveCount(0, { timeout: 15_000 })
    } finally {
      await agent.close()
      model.close()
    }
  })

  test('clicking the open conversation in the sidebar leaves the Plugins page', async () => {
    test.setTimeout(150_000)
    const model = startScriptedModel(() => ({ text: 'hello back' }), [])
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    try {
      await agent.newSession()
      await agent.send('hello there')
      await expect(win.getByText('hello back').first()).toBeVisible({ timeout: 30_000 })
      const current = win.locator('.sidebar-session-hit[aria-current="page"]').first()
      await expect(current).toBeVisible({ timeout: 30_000 })

      await win.locator('[data-pi-slot="sidebar-plugins"]').click()
      await expect(win.getByTestId('plugins-hub-page')).toBeVisible()
      await current.click()
      await expect(win.getByTestId('plugins-hub-page')).toHaveCount(0)
      await expect(win.getByText('hello back').first()).toBeVisible()
    } finally {
      await agent.close()
      model.close()
    }
  })
})
