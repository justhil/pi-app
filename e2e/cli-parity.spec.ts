import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

/** Git Bash next to the git on PATH (pi needs a bash for `!`; the e2e env may not find one itself). */
function findGitBash(): string | null {
  const r = spawnSync('git', ['--exec-path'], { encoding: 'utf8' })
  if (r.status !== 0) return null
  const bash = path.join(r.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe')
  return process.platform === 'win32' && fs.existsSync(bash) ? path.resolve(bash) : null
}

/** Terminal-pi commands in the desktop: `!`/`!!`, /session, /changelog, /copy, /login and their settings. */
test.describe('terminal pi commands', () => {
  test('`!` runs a shell command, `!!` keeps it out of the model, and slash commands open their dialogs', async () => {
    test.setTimeout(180_000)
    const bash = findGitBash()
    test.skip(!bash, 'needs Git Bash for `!` commands')
    const seen: Seen[] = []
    const model = startScriptedModel(() => ({ text: 'first reply' }), seen)
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    if (bash) {
      const file = path.join(agent.home, '.pi', 'agent', 'settings.json')
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), shellPath: bash }))
    }
    try {
      await agent.newSession()
      await agent.send('hello')
      await expect(win.getByText('first reply').first()).toBeVisible({ timeout: 60_000 })

      // `!` adds a shell row with the command output.
      await agent.send('!echo pi-shell-ok')
      const row = win.locator('[data-pi-slot="timeline-shell-row"]').last()
      await expect(row).toContainText('!echo pi-shell-ok', { timeout: 30_000 })
      await expect(row).toContainText('Done', { timeout: 30_000 })
      await expect(row.locator('pre')).toContainText('pi-shell-ok')

      // `!!` is marked as not sent to the model.
      await agent.send('!!echo hidden-from-model')
      const hidden = win.locator('[data-pi-slot="timeline-shell-row"]').last()
      await expect(hidden).toContainText('Not sent to the model', { timeout: 30_000 })
      await expect(hidden).toContainText('Done', { timeout: 30_000 })
      // The editor empties as soon as a command starts.
      await expect(win.locator('[contenteditable="true"]').last()).toHaveText('')

      // The next prompt carries the `!` output but not the `!!` output.
      await agent.send('next')
      await expect.poll(() => seen.length, { timeout: 60_000 }).toBeGreaterThan(1)
      const lastRequest = JSON.stringify(seen.at(-1))
      expect(lastRequest).toContain('pi-shell-ok')
      expect(lastRequest).not.toContain('hidden-from-model')

      // /session shows the session details dialog.
      await agent.send('/session')
      const dialog = win.getByRole('dialog', { name: 'Session details' })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('.jsonl')
      await win.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)

      // /changelog shows the active SDK's changelog.
      await agent.send('/changelog')
      const log = win.getByRole('dialog', { name: /changelog/ })
      await expect(log).toBeVisible()
      await expect(log).toContainText(/\d+\.\d+\.\d+/)
      await win.keyboard.press('Escape')

      // /copy copies the last reply.
      await agent.send('/copy')
      await expect.poll(() => win.evaluate(() => navigator.clipboard.readText()), { timeout: 10_000 }).toBe('first reply')

      // /login lists providers that can sign in.
      await agent.send('/login')
      const auth = win.getByRole('dialog', { name: 'Model provider accounts' })
      await expect(auth).toBeVisible()
      await expect(auth.getByText('anthropic', { exact: true })).toBeVisible({ timeout: 20_000 })
      await win.keyboard.press('Escape')

      // The session menu offers export, share and import.
      await win.locator('button[aria-label="More actions"]').first().click()
      await expect(win.locator('[data-pi-slot="session-menu-html"]')).toBeVisible()
      await expect(win.locator('[data-pi-slot="session-menu-share"]')).toBeVisible()
      await win.keyboard.press('Escape')
    } finally {
      await agent.close()
      model.close()
    }
  })
})
