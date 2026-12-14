import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type Seen, type Step } from './helpers/scripted-agent'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })

async function toggle(win: Page) {
  await win.locator('[data-composer-tools]').click()
  await win.getByRole('switch', { name: 'AI 画布投射' }).click()
  await win.keyboard.press('Escape')
}

const node = (id: string, markdown: string) => ({ id, type: 'note', markdown })
const present = (id: string, nodes: ReturnType<typeof node>[]) => ({
  name: 'canvas_present', args: { id, title: id, kind: 'board', payload: { nodes } },
})

for (const compatible of [false, true]) {
  test('capability off, on, then off prevents further delivery (prefix reuse ' + compatible + ')', async () => {
    test.setTimeout(90_000)
    const seen: Seen[] = []
    const model = startScriptedModel((_first, results, last) => {
      if (last === 'enabled' && !results.length) return { tool: present('demo', [node('a', 'Reading list')]) }
      if (last === 'disabled' && results.length === 1) return { tool: present('forbidden', [node('a', 'Rejected card')]) }
      return { text: 'finished ' + last }
    }, seen)
    const agent = await launchAgentApp(await listen(model), { language: 'zh' })
    const { win } = agent
    try {
      const file = path.join(agent.home, '.pi', 'agent', 'models.json')
      const config = JSON.parse(fs.readFileSync(file, 'utf8'))
      Object.assign(config.providers.mock.compat, {
        supportsMidConvoSystemMessages: compatible, supportsMidConvoToolAdditions: compatible,
      })
      fs.writeFileSync(file, JSON.stringify(config))
      await agent.newSession()
      const run = async (message: string) => {
        await agent.send(message)
        await expect(win.getByText('finished ' + message, { exact: true }).last()).toBeVisible({ timeout: 15_000 })
      }
      await run('initial')
      expect(seen[0].canvasToolChars).toBe(0)
      expect(seen[0].system).not.toContain('# AI Canvas')
      await toggle(win)
      await run('enabled')
      expect(seen[1].canvasTools).toHaveLength(4)
      expect(seen[1].canvasToolChars).toBeLessThan(4200)
      expect(seen[1].system).toContain('# AI Canvas')
      expect(seen[1].system).not.toContain('Canvas workspace — autonomous presentation')
      expect(seen[2].toolTexts[0]).toMatch(/"nodeCount":1/)
      expect(seen[2].toolTexts[0]).not.toMatch(/Reading list|\[image\]|history|viewport/)
      await toggle(win)
      await run('disabled')
      expect(seen[3].canvasToolChars).toBe(compatible ? seen[1].canvasToolChars : 0)
      if (compatible) {
        expect(seen[3].messages[0]).toEqual(seen[0].messages[0])
        expect(seen[3].toolTexts).toEqual(seen[2].toolTexts)
        expect(seen[4].toolTexts.at(-1)).toContain('canvas_off')
      }
      await expect(win.locator('[data-canvas-tab]').filter({ hasText: 'forbidden' })).toHaveCount(0)
      expect(seen[4].toolTexts.at(-1)).not.toContain('"ok":true')
    } finally { await agent.close(); model.close() }
  })
}

// Optional apples-to-apples transport probe. An archived pre-change out/ directory is
// supplied separately. No provider, token counter, examples or completion text leave the machine.
type Run = 'initial' | 'current' | 'off'
const before = process.env.PI_CANVAS_COST_BASELINE

const cases = [
  { task: 'generate', file: 'index.md', content: 'Generate the parts list.' },
  { task: 'existing', file: 'front.md', content: 'Front face • 24 mm', tools: [present('housing', [node('front', 'Front face • 24 mm')])] },
  { task: 'iterate', file: 'front.md', content: 'Front face • 25 mm', tools: [present('housing', [node('front', 'Front face • 25 mm')])] },
  { task: 'compare', file: 'pair.md', content: 'Left elevation\n\nRight elevation', tools: [present('pair', [node('left', 'Left elevation'), node('right', 'Right elevation')])] },
  { task: 'annotate', file: 'mark.json', content: '[[35,60],[50,67],[85,43]]', tools: [
    { name: 'canvas_read', args: { id: 'pair' } },
    { name: 'canvas_update', args: { id: 'pair', upsertStrokes: [
      { id: 'check', tool: 'pen', author: 'ai', layer: 'grading', color: '#da4545', size: 3, points: [[35,60],[50,67],[85,43]] },
    ] } },
  ] },
]

async function runProbe(run: Run, round: number) {
  const seen: Seen[] = []
  let queue: Step[] = []
  const server = startScriptedModel(() => queue.shift() ?? { text: 'Unexpected request' }, seen)
  const agent = await launchAgentApp(await listen(server), {
    language: 'zh', comparisonBuild: run === 'initial' ? before : undefined,
  })
  const { win } = agent
  try {
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    if (run !== 'off') await toggle(win)
    // Identical input artifact across the three runs.
    fs.writeFileSync(path.join(agent.project, 'front.md'), cases[1].content)
    for (const { task, content, file, tools } of cases) {
      const write = task === 'existing' ? [] : [{ name: 'write', args: { path: file, content } }]
      const actions = [...write, ...(run === 'off' ? [] : tools ?? [])]
      const text = 'Completed ' + task
      queue = [...actions.map(tool => ({ tool })), { text }]
      const offset = seen.length
      const editor = win.locator('[contenteditable="true"]').last()
      await editor.click()
      await win.keyboard.type('Complete case ' + task)
      const watch = run !== 'off' && tools && task !== 'annotate'
      // First readable animation frame, measured independently of tool acknowledgements.
      const start = await win.evaluate(needles => {
        const root = document.documentElement
        delete root.dataset.costFrame
        if (needles.length) {
          const stop = Date.now() + 15_000
          function frame() {
            const items = [...document.querySelectorAll<HTMLElement>('[data-board-node-id]')]
            if (needles.every(needle => items.some(card => {
              if (!card.textContent?.includes(needle)) return false
              const rect = card.getBoundingClientRect()
              const parent = card.closest('[data-board-stage]')?.getBoundingClientRect()
              return parent && rect.width > 30 && rect.height > 12 && rect.right > parent.left &&
                rect.left < parent.right && rect.bottom > parent.top && rect.top < parent.bottom
            }))) root.dataset.costFrame = String(Date.now())
            else if (Date.now() < stop) requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        }
        return Date.now()
      }, watch ? content.split('\n\n') : [])
      await win.keyboard.press('Enter')
      await expect(win.getByText(text, { exact: true }).last()).toBeVisible({ timeout: 20_000 })
      const done = Date.now() - start
      let visible: number | undefined
      if (watch) {
        await win.waitForFunction(() => document.documentElement.dataset.costFrame, null, { timeout: 15_000 })
        visible = Number(await win.evaluate(() => document.documentElement.dataset.costFrame)) - start
      }
      expect(fs.readFileSync(path.join(agent.project, file), 'utf8')).toBe(content)
      const requests = seen.slice(offset)
      expect(requests.length).toBe(actions.length + 1)
      const last = requests.at(-1)!
      const receipts = last.toolTexts.slice(requests[0].toolResults)
      expect(receipts).toHaveLength(actions.length)
      expect(receipts.join(' ')).not.toContain('[image]')
      for (const [index, action] of actions.entries()) {
        if (action.name === 'canvas_present') expect(receipts[index]).toMatch(/"nodeCount"\s*:\s*[12]/)
        if (action.name === 'canvas_read') expect(receipts[index]).toContain('"spatial"')
        if (action.name === 'canvas_update') expect(receipts[index]).toMatch(/"strokeCount"\s*:\s*1/)
      }
      console.info('CANVAS_METRIC ' + JSON.stringify({
        run, round, task, visible, done, requests: requests.length,
        toolChars: requests[0].canvasToolChars, messageChars: requests[0].messageChars,
        totalChars: requests.reduce((sum, req) => sum + req.messageChars + req.toolChars, 0),
        answerChars: actions.reduce((sum, action) => sum + JSON.stringify(action.args).length, text.length),
        receiptChars: receipts.slice(write.length).map(r => r.length),
      }))
    }
  } finally { await agent.close(); server.close() }
}

test('measure fixed worker scripts with canvas off, before and after', async () => {
  test.skip(!before, 'Set PI_CANVAS_COST_BASELINE to the preserved pre-change checkout')
  test.setTimeout(360_000)
  const order: Run[] = ['off', 'initial', 'current']
  for (let round = 0; round < order.length; round++) {
    for (let i = 0; i < order.length; i++) await runProbe(order[(i + round) % order.length], round)
  }
})
