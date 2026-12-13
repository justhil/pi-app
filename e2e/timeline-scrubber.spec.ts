import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

const LONG = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a long answer that fills the screen.`).join('\n\n')

test.describe('timeline scrubber', () => {
  test.setTimeout(180_000)

  test('jumps between user messages by click, drag and keyboard', async () => {
    const seen: Seen[] = []
    // The last answer is short: at the bottom its question sits low in the viewport.
    const model = startScriptedModel((first, _t, last) => ({ text: last.includes('QUESTION-8') ? 'Short answer.' : `Answer to ${first.slice(0, 12)}\n\n${LONG}` }), seen)
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    try {
      await agent.newSession()
      for (let i = 1; i <= 8; i++) {
        await agent.send(`QUESTION-${i} about part ${i}`)
        await expect.poll(() => seen.filter((s) => s.firstUser.includes('QUESTION-1')).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(i)
        await win.waitForTimeout(600)
      }
      const rail = win.locator('[data-timeline-scrubber]')
      await expect(rail).toBeVisible()
      await expect(rail.locator('.timeline-scrubber-mark')).toHaveCount(8)
      // At the bottom the reader is at the last question.
      await expect(rail).toHaveAttribute('aria-valuenow', '8')

      const inView = (text: string) =>
        win.evaluate((t) => {
          const el = [...document.querySelectorAll('[data-item-id]')].find((n) => n.textContent?.includes(t))
          if (!el) return false
          const r = el.getBoundingClientRect()
          return r.bottom > 0 && r.top < innerHeight
        }, text)

      // Hover shows a preview of the nearest message.
      const box = (await rail.boundingBox())!
      await win.mouse.move(box.x + box.width / 2, box.y + 7)
      await expect(rail.getByText('QUESTION-1 about part 1')).toBeVisible()

      // Click jumps there.
      await win.mouse.down()
      await win.mouse.up()
      await expect.poll(() => inView('QUESTION-1 about part 1')).toBe(true)
      await expect(rail).toHaveAttribute('aria-valuenow', '1')

      // Drag snaps through the marks; releasing in the middle lands on a middle question.
      const dragBox = (await rail.boundingBox())!
      await win.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + 7)
      await win.mouse.down()
      await win.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2, { steps: 6 })
      await win.mouse.up()
      const mid = Number(await rail.getAttribute('aria-valuenow'))
      expect(mid).toBeGreaterThan(2)
      expect(mid).toBeLessThan(7)
      await expect.poll(() => inView(`QUESTION-${mid} about`)).toBe(true)

      // CSS zoom scales the drawn rail, but pointer coordinates stay in viewport pixels.
      for (const key of ['Minus', 'Equal']) {
        for (let i = 0; i < 3; i++) await win.keyboard.press('Control+' + key)
        await expect.poll(() => win.evaluate(() => document.documentElement.style.zoom)).toBe(key === 'Minus' ? '0.7' : '1.3')
        const mark = rail.locator('.timeline-scrubber-mark').nth(1)
        await mark.hover()
        await expect(rail.getByText('QUESTION-2 about part 2')).toBeVisible()
        await win.keyboard.press('Control+0')
      }

      // Keyboard: focused rail steps with arrows; Alt+arrows work from anywhere.
      await rail.focus()
      await win.keyboard.press('ArrowDown')
      await expect(rail).toHaveAttribute('aria-valuenow', String(mid + 1))
      await expect.poll(() => inView(`QUESTION-${mid + 1} about`)).toBe(true)
      await win.keyboard.press('End')
      await expect.poll(() => inView('QUESTION-8 about')).toBe(true)
      await win.locator('body').click({ position: { x: 5, y: 300 } })
      await win.keyboard.press('Alt+ArrowUp')
      await expect.poll(() => inView('QUESTION-7 about')).toBe(true)

      // Browsing never changed the conversation: sending continues after the last turn.
      const before = seen.length
      await agent.send('QUESTION-9 after browsing')
      await expect.poll(() => seen.length, { timeout: 30_000 }).toBeGreaterThan(before)
      const last = seen.at(-1)!
      expect(last.firstUser).toContain('QUESTION-1')
      await expect(rail.locator('.timeline-scrubber-mark')).toHaveCount(9)

      // Leave and re-open the session from the sidebar: at the bottom the last question is current.
      await agent.newSession()
      await win.locator('[data-session-file]').filter({ hasText: 'QUESTION-1' }).locator('button').first().click()
      await expect(rail.locator('.timeline-scrubber-mark')).toHaveCount(9, { timeout: 15_000 })
      await expect(rail).toHaveAttribute('aria-valuenow', '9', { timeout: 5000 })
    } finally {
      await agent.close()
      model.close()
    }
  })

  test('keeps the full branch scale while a drag crosses unloaded history and after reopening', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-scrubber-'))
    const project = path.join(home, 'code', 'demo')
    const dir = path.join(home, '.pi', 'agent', 'sessions', '--' + project.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--')
    fs.mkdirSync(dir, { recursive: true })
    const count = 56
    const time = Date.now() - count * 2000
    const rows: string[] = [JSON.stringify({ type: 'session', version: 3, id: 'rail', cwd: project, timestamp: new Date(time).toISOString() })]
    for (let i = 1; i <= count; i++) {
      for (const role of ['user', 'assistant']) {
        const user = role === 'user'
        const timestamp = time + i * 2000 - (user ? 1000 : 0)
        const text = user ? 'Prompt number ' + i : LONG
        rows.push(JSON.stringify({
          type: 'message', id: role + i, parentId: user ? (i === 1 ? null : 'assistant' + (i - 1)) : 'user' + i,
          timestamp: new Date(timestamp).toISOString(), message: { role, content: [{ type: 'text', text }], timestamp },
        }))
      }
    }
    fs.writeFileSync(path.join(dir, 'rail.jsonl'), rows.join('\n') + '\n')
    const agent = await launchAgentApp(1, { home })
    const { win } = agent
    try {
      const session = win.locator('[data-session-file]').filter({ hasText: 'Prompt number 1' }).locator('button').first()
      if (!(await session.isVisible())) await win.getByText('demo', { exact: true }).first().click()
      await session.click()
      const rail = win.locator('[data-timeline-scrubber]')
      const marks = rail.locator('.timeline-scrubber-mark')
      await expect(marks).toHaveCount(count)
      await expect(rail).toHaveAttribute('aria-valuenow', String(count))
      const loaded = () => win.evaluate(() => {
        const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => { historyLoadedCount: number } } } }).__piE2E
        return useUIStore.getState().historyLoadedCount
      })
      const scale = () => marks.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
      const positions = await scale()
      const initial = await loaded()
      expect(initial).toBeLessThan(count * 2)
      const target = win.locator('[data-session-entry-id="user8"]')
      await expect(target).toHaveCount(0)
      const box = (await rail.boundingBox())!
      const x = box.x + box.width / 2
      await win.mouse.move(x, positions[0] + 1)
      await win.mouse.down()
      await win.mouse.move(x, positions[7] + 1, { steps: 6 })
      await expect(rail.getByText('Prompt number 8', { exact: true })).toBeVisible()
      expect(await loaded()).toBe(initial)
      await win.mouse.up()
      await expect(target).toBeInViewport()
      await expect(rail).toHaveAttribute('aria-valuenow', '8')
      expect(await scale()).toEqual(positions)
      await rail.press('Home')
      await expect(win.locator('[data-session-entry-id="user1"]')).toBeInViewport()
      await expect(rail).toHaveAttribute('aria-valuenow', '1')
      expect(await scale()).toEqual(positions)
      await agent.newSession()
      await expect(rail).toHaveCount(0)
      await session.click()
      await expect(marks).toHaveCount(count)
      await expect(rail).toHaveAttribute('aria-valuenow', String(count))
    } finally {
      await agent.close()
    }
  })

  test('an older session opened from disk tracks the reading position', async () => {
    const seen: Seen[] = []
    const model = startScriptedModel((_f, _t, last) => ({ text: last.includes('OLD-12') ? 'short' : `Answer\n\n${LONG}` }), seen)
    const port = await listen(model)
    let agent = await launchAgentApp(port, { keepHome: true })
    const home = agent.home
    try {
      await agent.newSession()
      for (let i = 1; i <= 12; i++) {
        await agent.send(`OLD-${i} question`)
        await expect.poll(() => seen.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(i)
        await agent.win.waitForTimeout(400)
      }
    } finally {
      await agent.close()
    }
    // Restart: the session now comes from disk (loading skeleton first, no view cache).
    agent = await launchAgentApp(port, { home })
    const { win } = agent
    try {
      const row = win.locator('[data-session-file]').filter({ hasText: 'OLD-1 question' }).locator('button').first()
      if (!(await row.isVisible().catch(() => false))) await win.getByText('demo', { exact: true }).first().click()
      await row.click()
      const rail = win.locator('[data-timeline-scrubber]')
      await expect(rail.locator('.timeline-scrubber-mark')).toHaveCount(12, { timeout: 20_000 })
      await expect(rail).toHaveAttribute('aria-valuenow', '12', { timeout: 5000 })
      // Only the last 10 turns are mounted by default (setting: turns shown).
      const mounted = await win.evaluate(() => {
        const text = document.querySelector('.timeline-scroll-with-dock-pane')?.textContent ?? ''
        return [...new Set([...text.matchAll(/OLD-(\d+) question/g)].map((m) => m[1]))].sort((a, b) => Number(a) - Number(b))
      })
      expect(mounted).toEqual(['3', '4', '5', '6', '7', '8', '9', '10', '11', '12'])
    } finally {
      await agent.close()
      model.close()
    }
  })
})
