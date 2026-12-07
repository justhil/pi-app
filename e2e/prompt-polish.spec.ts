import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

function hashAllSessionFiles(agentDir: string): Record<string, string> {
  const sessionsRoot = path.join(agentDir, 'sessions')
  const hashes: Record<string, string> = {}
  if (!fs.existsSync(sessionsRoot)) return hashes
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.jsonl')) {
        const content = fs.readFileSync(full)
        hashes[path.relative(sessionsRoot, full)] = crypto.createHash('sha256').update(content).digest('hex')
      }
    }
  }
  walk(sessionsRoot)
  return hashes
}

test.describe('Context-aware prompt polish E2E', () => {
  test.setTimeout(120_000)

  test('streams stateless polish concurrently, preserves @file chips & JSONL zero-mutation, supports Diff/Apply/Ctrl+Z, Esc isolation, session-switch isolation, and custom fast model', async () => {
    const seen: Seen[] = []
    let slowPolishMode = false

    const server = startScriptedModel((firstUser, _tools, lastUser) => {
      // Stateless polish requests carry the `<draft_to_rewrite>` XML fence and zero tools.
      if (lastUser.includes('<draft_to_rewrite>')) {
        if (slowPolishMode) {
          return { delayMs: 4000, text: '<polished>LATE_SHOULD_BE_CANCELLED</polished>' }
        }
        if (lastUser.includes('<analysis>...</analysis>')) {
          if (lastUser.includes('[[PI_ATT_1]]')) {
            return {
              delayMs: 120,
              text: '<analysis>\n1. Check 1.0/1.1 non-regression and resize bounds.\n2. Inspect [[PI_ATT_1]] source directly.\n3. Reproduce under zoom 0.9 first.\n4. Assert real bounding coordinates.\n</analysis>\n<polished>Inspect [[PI_ATT_1]] and explain why the viewport offset occurs under UI zoom.</polished>',
            }
          }
          return {
            delayMs: 80,
            text: '<analysis>\n1. Check startup failure modes.\n2. Read README raw commands.\n3. Dry-run startup steps.\n4. Verify exit code 0.\n</analysis>\n<polished>Investigate the README setup steps and verify the startup script works cleanly.</polished>',
          }
        }
        if (lastUser.includes('[[PI_ATT_1]]')) {
          return {
            delayMs: 120,
            text: '<polished>Inspect [[PI_ATT_1]] and explain why the viewport offset occurs under UI zoom.</polished>',
          }
        }
        return {
          delayMs: 80,
          text: '<polished>Investigate the README setup steps and verify the startup script works cleanly.</polished>',
        }
      }
      // Slow main-session turn to prove concurrent polishing while main session streams.
      if (lastUser.includes('SLOW_MAIN_TURN')) {
        return { delayMs: 2800, text: 'MAIN_SLOW_DONE_OK' }
      }
      return { text: 'BASE_TURN_ACK' }
    }, seen)

    const modelPort = await listen(server)
    const agent = await launchAgentApp(modelPort, { language: 'en' })
    const agentDir = path.join(agent.home, '.pi', 'agent')

    try {
      const { win } = agent
      // Make README.md discoverable by the Git fallback on runners without fd.
      execFileSync('git', ['init', '-q'], { cwd: agent.project })
      // Open the prepared `demo` project (contains README.md) from sidebar before starting session.
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.waitForTimeout(800)
      const editor = win.locator('[data-pi-slot="composer-input"]').last()

      // 1. Complete one real main-session turn so a session .jsonl exists on disk.
      await agent.send('Hello baseline context about viewport zoom')
      await expect(win.getByText('BASE_TURN_ACK')).toBeVisible({ timeout: 25_000 })
      const jsonlBefore = hashAllSessionFiles(agentDir)
      expect(Object.keys(jsonlBefore).length).toBeGreaterThanOrEqual(1)

      // 2. Insert an @file chip via file completion + user prose, then polish.
      await editor.click()
      await win.keyboard.type('@README')
      const fileItem = win.locator('[data-file-popover] [data-file-search-idx="0"]').first()
      await expect(fileItem).toBeVisible({ timeout: 8_000 })
      await win.keyboard.press('Tab')
      await win.keyboard.type(' check why zoom breaks')

      const chipBefore = await editor.locator('.rich-attachment-chip').count()
      expect(chipBefore).toBe(1)
      const originalText = await editor.innerText()

      // Trigger polish via shortcut Alt+P (never mutates editor DOM while streaming).
      await win.keyboard.press('Alt+p')
      const overlay = win.locator('[data-polish-overlay]')
      await expect(overlay).toBeVisible({ timeout: 10_000 })
      await expect(overlay).toHaveAttribute('data-polish-status', 'review_ready', { timeout: 15_000 })
      await expect(win.locator('[data-polish-preview-text]')).toContainText('@README.md')
      await expect(win.locator('[data-polish-preview-text]')).toContainText('viewport offset')

      // Verify zero side effects: session JSONL is byte-for-byte unchanged and polish call had 0 tools.
      expect(hashAllSessionFiles(agentDir)).toEqual(jsonlBefore)
      const polishReq = [...seen].reverse().find((r) => r.firstUser.includes('<draft_to_rewrite>'))
      expect(polishReq).toBeTruthy()
      expect(polishReq!.tools).toEqual([])
      expect(polishReq!.model).toBe('scripted')

      // Toggle compact Diff view.
      await win.locator('[data-polish-diff-toggle]').click()
      await expect(win.locator('[data-polish-diff]')).toBeVisible()

      // Switch to Deep mode in the preview header and verify two-stage <analysis> + <polished> behavior.
      await win.locator('[data-polish-style="deep"]').click()
      await expect(overlay).toHaveAttribute('data-polish-status', 'review_ready', { timeout: 15_000 })
      const deepReq = [...seen].reverse().find((r) => r.firstUser.includes('<draft_to_rewrite>'))
      expect(deepReq?.system).toContain('TWO-STAGE PROCESS')
      expect(deepReq?.system).toContain('What would top experts in this field do here')
      // Analysis toggle appears and can expand, while applied text never contains <analysis> content.
      await expect(win.locator('[data-polish-analysis-toggle]')).toBeVisible()
      await win.locator('[data-polish-analysis-toggle]').click()
      await expect(win.locator('[data-polish-analysis-body]')).toContainText('1. Check 1.0/1.1 non-regression')

      // Apply polished text (must NOT auto-send, must preserve .rich-attachment-chip, and must NOT leak <analysis>).
      const mainCallsBeforeApply = seen.filter((r) => !r.firstUser.includes('<draft_to_rewrite>')).length
      await win.locator('[data-polish-accept]').click()
      await expect(overlay).toBeHidden()
      await expect(win.locator('[data-polish-undo-bar]')).toBeVisible()
      expect(await editor.locator('.rich-attachment-chip').count()).toBe(1)
      const appliedText = await editor.innerText()
      expect(appliedText).toContain('viewport offset')
      expect(appliedText).not.toContain('Check 1.0/1.1 non-regression')
      await win.waitForTimeout(300)
      expect(seen.filter((r) => !r.firstUser.includes('<draft_to_rewrite>')).length).toBe(mainCallsBeforeApply)

      // Press Ctrl+Z -> restores exact original text & chip.
      await editor.focus()
      await win.keyboard.press('Control+z')
      expect(await editor.locator('.rich-attachment-chip').count()).toBe(1)
      expect((await editor.innerText()).replace(/\u200B/g, '').trim()).toBe(
        originalText.replace(/\u200B/g, '').trim(),
      )

      // Clear editor for next scenario.
      await editor.click()
      await win.keyboard.press('Control+a')
      await win.keyboard.press('Backspace')

      // 3. Concurrent polish during active main turn + Esc cancels ONLY polish (never aborts main turn).
      await agent.send('SLOW_MAIN_TURN please wait')
      await expect(win.locator('[data-pi-slot="composer-stop-btn"]')).toBeVisible({ timeout: 8_000 })

      slowPolishMode = true
      await editor.click()
      await win.keyboard.type('check startup script details while running')
      await win.locator('[data-polish-trigger]').click()
      await expect(overlay).toBeVisible({ timeout: 8_000 })

      // Press Esc while polish is streaming: cancels polish overlay, main session keeps running & completes!
      await win.keyboard.press('Escape')
      await expect(overlay).toBeHidden({ timeout: 5_000 })
      await expect(win.getByText('MAIN_SLOW_DONE_OK')).toBeVisible({ timeout: 20_000 })

      // 4. Cross-session race isolation: trigger slow polish in session A, switch to new session B immediately.
      await win.locator('[data-polish-trigger]').click()
      await expect(overlay).toBeVisible({ timeout: 8_000 })
      await agent.newSession()
      await expect(overlay).toBeHidden()
      await win.waitForTimeout(400)
      expect((await editor.innerText()).replace(/\u200B/g, '').trim()).toBe('')

      // 5. Configure dedicated fast polish model (`mock/fast-polish`) + default style (`deep`) via settings IPC and verify both take effect immediately.
      slowPolishMode = false
      await win.evaluate(async () => {
        await window.piDesktop!.invoke('ipc:settings.set', {
          key: 'promptPolish',
          value: { model: 'mock/fast-polish', defaultStyle: 'deep', includeContext: true },
        })
      })
      await editor.click()
      await win.keyboard.type('verify readme startup script works cleanly')
      await win.locator('[data-polish-trigger]').click()
      await expect(overlay).toHaveAttribute('data-polish-status', 'review_ready', { timeout: 15_000 })

      const fastReq = [...seen].reverse().find((r) => r.firstUser.includes('<draft_to_rewrite>'))
      expect(fastReq?.model).toBe('fast-polish')
      expect(fastReq?.system).toContain('TWO-STAGE PROCESS')
      await expect(win.locator('[data-polish-style="deep"]')).toHaveAttribute('aria-pressed', 'true')
      await win.locator('[data-polish-dismiss]').click()
      await expect(overlay).toBeHidden()
    } finally {
      await agent.close()
      server.close()
    }
  })
})
