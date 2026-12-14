import { expect, test, type Locator } from '@playwright/test'
import fc from 'fast-check'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CanvasEvent } from '../packages/shared/canvas-types'
import { launchAgentApp, listen, startScriptedModel, type AgentApp, type Seen } from './helpers/scripted-agent'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.setTimeout(100_000)

// A reproducible two-point metric scale, independent of local hardware tools or project data.
function scale(length: number) {
  const views = ['scale', 'index']
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60"><path stroke="#222" d="M10 30H${length+10}M10 25V35M${length+10} 25V35"/></svg>`
  return JSON.stringify({ format: 'pi-review/1', views }) + '\n' + JSON.stringify([
    { id: 'scale', title: 'Scale', kind: 'drawing', bounds: [0,0,120,60], mmPerUnit: 1, layers: [{ name: 'XY', svg }],
      targets: [{ key: 'start', x: 10, y: 30, r: 2 }, { key: 'end', x: length+10, y: 30, r: 2 }] },
    { id: 'index', title: 'Points', kind: 'table', columns: ['X', 'Y'], rows: [
      { key: 'start', values: ['10','30'] }, { key: 'end', values: [String(length+10),'30'] },
    ] },
  ])
}

async function openReview(agent: AgentApp, file: string | string[]) {
  const { win, app } = agent
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = (async (_win, options) => {
      const files = Array.isArray(selected) ? selected : [selected]
      return { canceled: false, filePaths: options?.properties?.includes('multiSelections') ? files : files.slice(0, 1) }
    }) as typeof dialog.showOpenDialog
  }, file)
  await win.locator('[data-open-review-file]').click()
}

async function clickPlot(agent: AgentApp, plot: Locator, x: number, y: number) {
  const point = await plot.evaluate((el, loc) => {
    const svg = el as SVGSVGElement
    const r = svg.getBoundingClientRect(), box = svg.viewBox.baseVal
    const k = Math.min(r.width/box.width, r.height/box.height)
    return [r.left + r.width/2 + (loc.x-box.x-box.width/2)*k, r.top+r.height/2+(loc.y-box.y-box.height/2)*k]
  }, { x, y })
  await agent.win.mouse.click(point[0], point[1])
}

test('manual snapshot: probe both ways, measure, replace, expand, annotate and detach', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, app, project } = agent
    const file = join(project, 'scale.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    const drawing = win.locator('[data-review-view="scale"]')
    const table = win.locator('[data-review-view="index"]')
    await expect(drawing).toHaveAttribute('data-review-status', 'ready', { timeout: 12000 })
    await expect(table).toBeVisible()
    const plot = drawing.locator('[data-review-plot]')
    const region = await plot.getAttribute('viewBox')
    await table.locator('[data-review-row]').last().click()
    await expect(drawing).toHaveAttribute('data-review-selection', 'end')
    expect(await plot.getAttribute('viewBox')).toBe(region)
    await clickPlot(agent, plot, 10, 30)
    await expect(table.locator('tr[aria-selected=true]')).toHaveText('1030')
    const lock = drawing.getByRole('button', { name: '固定视角' })
    await lock.click()
    await table.getByRole('button', { name: '在未锁定的视图中定位' }).click()
    await expect(lock).toHaveAttribute('aria-pressed', 'true')
    expect(await plot.getAttribute('viewBox')).toBe(region)
    await lock.click()
    const card = win.locator('[data-board-node-id="review-scale"]')
    const layout = await card.getAttribute('style')
    writeFileSync(file, scale(90).slice(0, -3))
    const refresh = drawing.getByRole('button', { name: '校验并加载新版' })
    await refresh.click()
    await expect(drawing).toHaveAttribute('data-review-status', 'invalid')
    await expect(plot).toHaveAttribute('viewBox', region!)
    await expect(table.locator('[data-review-row]').last()).toHaveText('11030')
    await expect(drawing.locator('[data-review-quote]')).toBeDisabled()
    writeFileSync(file, scale(90))
    await expect(drawing).toHaveAttribute('data-review-status', 'changed', { timeout: 7000 })
    await drawing.getByRole('button', { name: '校验并加载新版' }).click()
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    await expect(table.locator('[data-review-row]').last()).toHaveText('10030')
    expect(await card.getAttribute('style')).toBe(layout)
    await card.getByRole('button', { name: '展开 scale' }).click()
    await expect(win.locator('[data-expanded-card-stage]')).toBeVisible()
    await drawing.getByRole('button', { name: '两点测距' }).click()
    await clickPlot(agent, plot, 10, 30)
    await clickPlot(agent, plot, 100, 30)
    await expect(drawing.locator('output')).toBeVisible()
    expect(Math.abs(parseFloat(await drawing.locator('output').innerText()) - 90)).toBeLessThan(1)
    await drawing.getByRole('button', { name: '两点测距' }).click()
    await plot.hover()
    await win.mouse.wheel(0, -140)
    await expect.poll(() => plot.getAttribute('viewBox')).not.toBe(region)
    const pen = win.getByRole('button', { name: '画笔 (P)', exact: true })
    await pen.click()
    await pen.click()
    const r = (await plot.boundingBox())!
    await win.mouse.move(r.x+80, r.y+100)
    await win.mouse.down()
    await win.mouse.move(r.x+140, r.y+120, { steps: 8 })
    await win.mouse.up()
    await expect(drawing.getByRole('button', { name: '批注已固定视角' })).toBeDisabled()
    const pinnedPose = JSON.parse((await drawing.getAttribute('data-review-pose'))!)
    expect(pinnedPose.frame).toHaveLength(2)
    await drawing.locator('[data-review-quote]').click()
    const chip = win.locator('[data-pi-slot="reference-chip"]')
    await expect(chip).toHaveCount(1)
    await win.getByRole('button', { name: '返回画板' }).click()
    await expect.poll(async () => JSON.parse((await drawing.getAttribute('data-review-pose'))!)).toEqual(pinnedPose)
    const collapsed = await drawing.boundingBox()
    expect(Math.abs(collapsed!.width / collapsed!.height - pinnedPose.frame[0] / pinnedPose.frame[1])).toBeLessThan(0.015)
    await chip.getByRole('button').first().click()
    await win.getByRole('button', { name: '回到来源' }).click()
    await expect(win.locator('[data-expanded-card-stage]')).toBeVisible()
    await expect(drawing.getByRole('button', { name: '批注已固定视角' })).toBeDisabled()
    await win.getByRole('button', { name: '弹出独立窗口' }).click()
    await expect.poll(() => app.windows().length).toBeGreaterThanOrEqual(2)
    const popout = app.windows().find(w => w !== win)!
    await expect(popout.locator('[data-review-view="scale"]')).toHaveAttribute('data-review-status', 'ready', { timeout: 15000 })
    await popout.getByRole('button', { name: '召回主窗口' }).click()
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    writeFileSync(file, scale(80))
    await drawing.getByRole('button', { name: '校验并加载新版' }).click()
    await expect(drawing).toHaveAttribute('data-review-status', 'annotated')
    await win.getByRole('button', { name: '返回画板' }).click()
    await chip.getByRole('button').first().click()
    await expect(win.getByText('原件已变化，仍显示引用时的快照')).toBeVisible()
    await expect(win.getByRole('dialog').getByRole('status').filter({ hasText: '原审查位置已失效' })).toBeVisible()
    await expect(win.getByRole('button', { name: '回到来源' })).toBeDisabled()
    await win.keyboard.press('Escape')
    await expect(win.getByRole('dialog')).toHaveCount(0)
    await expect(win.locator('[data-expanded-card-stage]')).toHaveCount(0)
    await win.getByRole('button', { name: '画布选项', exact: true }).first().click()
    await win.locator('[data-open-review]').click()
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('an annotated snapshot can open a clean next version while preserving the quoted original', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const file = join(project, 'units.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    const drawing = win.locator('[data-review-view="scale"]')
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    await win.getByRole('button', { name: '展开 scale' }).click()
    const pen = win.locator('[data-canvas-hud]').getByRole('button', { name: '画笔 (P)', exact: true })
    await pen.click()
    await pen.click()
    const box = (await drawing.locator('[data-review-plot]').boundingBox())!
    await win.mouse.move(box.x + 75, box.y + 90)
    await win.mouse.down()
    await win.mouse.move(box.x + 191, box.y + 72, { steps: 8 })
    await win.mouse.up()
    await expect(drawing.getByRole('button', { name: '批注已固定视角' })).toBeDisabled()
    await drawing.locator('[data-review-quote]').click()
    const chip = win.locator('[data-pi-slot="reference-chip"]')
    await expect(chip).toHaveCount(1)
    writeFileSync(file, scale(90))
    await drawing.getByRole('button', { name: '校验并加载新版' }).click()
    await expect(drawing).toHaveAttribute('data-review-status', 'annotated')
    await drawing.locator('[data-review-new-version]').click()
    await expect(win.getByTestId('canvas-library-versions')).toContainText('v2')
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    await expect(drawing.getByRole('button', { name: '固定视角' })).toBeEnabled()
    await chip.getByRole('button').first().click()
    await win.getByRole('button', { name: '回到来源' }).click()
    const history = win.getByTestId('canvas-history')
    await expect(history).toBeVisible()
    await expect(history.getByRole('button', { name: '批注已固定视角' })).toBeDisabled()
    await history.getByTestId('canvas-history-latest').click()
    await expect(drawing.getByRole('button', { name: '固定视角' })).toBeEnabled()
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('review scale stays metric across zoom; ink and erasure appear before pointer-up', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const file = join(project, 'scale.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    await win.getByRole('button', { name: '展开 scale' }).click()
    const body = win.locator('[data-expanded-card-body="review-scale"]')
    const plot = body.locator('[data-review-plot]')
    const measure = body.getByRole('button', { name: '两点测距' })
    for (const delta of [0, -160, -240]) {
      if (delta) {
        const previous = await plot.getAttribute('viewBox')
        await plot.hover()
        await win.mouse.wheel(0, delta)
        await expect.poll(() => plot.getAttribute('viewBox')).not.toBe(previous)
      }
      await measure.click()
      await clickPlot(agent, plot, 45, 30)
      await clickPlot(agent, plot, 75, 30)
      await expect(body.locator('output')).toHaveText(/mm$/)
      expect(parseFloat(await body.locator('output').innerText())).toBeCloseTo(30, 0)
      await measure.click()
    }

    const hasInk = (layer: 'wet' | 'dry') => body.locator('[data-board-ink-' + layer + ']').evaluate(el => {
      const canvas = el as HTMLCanvasElement
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
      for (let i = 3; i < data.length; i += 4) if (data[i]) return true
      return false
    })
    const lock = body.getByRole('button', { name: '批注已固定视角' })
    const pen = win.getByRole('button', { name: '画笔 (P)', exact: true })
    await pen.click()
    await pen.click()
    const r = (await plot.boundingBox())!
    const frame = await plot.getAttribute('viewBox')
    await win.mouse.move(r.x + 80, r.y + 80)
    await win.mouse.down()
    await win.mouse.move(r.x + 165, r.y + 112, { steps: 7 })
    await expect.poll(() => hasInk('wet')).toBe(true)
    // A mouse wheel can reach the underlying view even when the stage owns pointer capture.
    const wheel = fc.integer({ min: -360, max: 360 }).filter(delta => delta !== 0)
    await fc.assert(fc.asyncProperty(wheel, async delta => {
      const before = await plot.getAttribute('viewBox')
      await Promise.all([
        win.evaluate(() => new Promise<void>(resolve => {
          window.addEventListener('wheel', () => requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            { capture: true, once: true })
        })),
        win.mouse.wheel(0, delta),
      ])
      expect(await plot.getAttribute('viewBox')).toBe(before)
    }), { seed: 0x5702, numRuns: 12, examples: [[-220], [95], [-18], [210]] })
    await win.mouse.up()
    await expect(lock).toBeDisabled()
    expect(await plot.getAttribute('viewBox')).toBe(frame)
    await expect.poll(() => hasInk('dry')).toBe(true)
    await win.getByRole('button', { name: '橡皮 (E)', exact: true }).click()
    await win.mouse.move(r.x + 123, r.y + 55)
    await win.mouse.down()
    expect(await hasInk('dry')).toBe(true)
    await win.mouse.move(r.x + 123, r.y + 138, { steps: 9 })
    // Pixel changes are local immediately. The locked frame must survive until the stroke commits.
    expect(await hasInk('dry')).toBe(false)
    await expect(lock).toBeDisabled()
    await win.mouse.up()
    await expect(lock).toHaveCount(0)
    expect(await hasInk('dry')).toBe(false)
    await plot.hover()
    await win.mouse.wheel(0, 160)
    await expect.poll(() => plot.getAttribute('viewBox')).not.toBe(frame)
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('locating one object commits linked views together without rolling back a sibling mid-click', async () => {
  const server = startScriptedModel(() => ({ text: 'ok' }), [])
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const file = join(project, 'scale.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    const plots = win.locator('[data-review-plot]')
    const table = win.locator('[data-review-view="index"]')
    await win.locator('[data-review-view="scale"]').getByRole('button', { name: '复制为独立视图' }).click()
    await win.locator('[data-canvas-surface-id]').first().press('0')
    await expect(plots).toHaveCount(2)
    await table.locator('[data-review-row]').first().click()
    // A final-state assertion misses the single frame between two full-board echoes.
    const probe = await win.evaluateHandle(() => {
      const api = (window as Window & { piDesktop?: { onCanvasEvent(cb: (event: CanvasEvent) => void): () => void } }).piDesktop
      if (!api) throw new Error('Canvas event bridge unavailable')
      const commits: number[] = []
      const off = api.onCanvasEvent(event => {
        if (event.type !== 'canvas-hub-patch') return
        const drawings = event.patch.upsertNodes?.filter(n => n.review?.view === 'scale' && n.reviewPose?.zoom)
        if (drawings?.length) commits.push(drawings.length)
      })
      const changes = [0, 0]
      const observers = Array.from(document.querySelectorAll('[data-review-plot]'), (plot, i) => {
        const observer = new MutationObserver(records => { changes[i] += records.length })
        observer.observe(plot, { attributeFilter: ['viewBox'] })
        return observer
      })
      return { commits, changes, stop() { off(); observers.forEach(o => o.disconnect()) } }
    })
    try {
      await table.getByRole('button', { name: '在未锁定的视图中定位' }).click()
      await expect.poll(() => probe.evaluate(p => p.commits.reduce((a, b) => a + b, 0))).toBe(2)
      for (const plot of await plots.all()) {
        await table.getByRole('button', { name: '取消选中' }).click()
        await plot.click()
        await expect(table).toHaveAttribute('data-review-selection', 'start')
      }
      expect(await probe.evaluate(p => [p.commits, p.changes])).toEqual([[2], [1, 1]])
    } finally {
      await probe.evaluate(p => p.stop())
      await probe.dispose()
    }
  } finally { await agent.close(); server.close() }
})

test('duplicate views share selections, not zoom, and lasso evidence returns to the same view', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const file = join(project, 'scale.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    const original = win.locator('[data-board-node-id="review-scale"]')
    const copy = win.locator('[data-board-node-id]:not([data-board-node-id="review-scale"]) [data-review-view="scale"]')
    const plot = original.locator('[data-review-plot]')
    await expect(plot).toBeVisible()
    const initial = await plot.getAttribute('viewBox')
    await original.getByRole('button', { name: '固定视角' }).click()
    await original.getByRole('button', { name: '复制为独立视图' }).click()
    const other = copy.locator('[data-review-plot]')
    await expect(other).toHaveAttribute('viewBox', initial!)
    await other.click()
    await win.mouse.wheel(0, -160)
    await expect.poll(() => other.getAttribute('viewBox')).not.toBe(initial)
    const zoomed = await other.getAttribute('viewBox')
    await win.locator('[data-canvas-surface-id]').first().press('0')
    const table = win.locator('[data-review-view="index"]')
    await table.locator('[data-review-row]').first().click()
    await expect(copy).toHaveAttribute('data-review-selection', 'start')
    await expect(original.locator('[data-review-view]')).toHaveAttribute('data-review-selection', 'start')
    await expect(other).toHaveAttribute('viewBox', zoomed!)
    await table.getByRole('button', { name: '在未锁定的视图中定位' }).click()
    await expect.poll(() => other.getAttribute('viewBox')).not.toBe(zoomed)
    await expect(plot).toHaveAttribute('viewBox', initial!)
    await original.getByRole('button', { name: '展开 scale' }).click()
    const body = win.locator('[data-expanded-card-body="review-scale"]')
    const r = (await body.locator('[data-review-plot]').boundingBox())!
    await win.getByRole('button', { name: '套索 (L)' }).click()
    await win.mouse.move(r.x + r.width * .25, r.y + r.height * .3)
    await win.mouse.down()
    for (const [x,y] of [[.62,.3],[.62,.67],[.25,.67],[.25,.3]]) {
      await win.mouse.move(r.x + r.width * x, r.y + r.height * y, { steps: 5 })
    }
    await win.mouse.up()
    const box = body.locator('[data-lasso-box]')
    await expect(box).toBeVisible()
    const bounds = await box.boundingBox()
    await box.getByRole('button', { name: '引用到对话' }).click()
    const chip = win.locator('[data-pi-slot="reference-chip"]')
    await expect(chip).toHaveCount(1)
    await win.getByRole('button', { name: '返回画板' }).click()
    await expect(win.locator('[data-lasso-box]')).toHaveCount(0)
    await chip.getByRole('button').first().click()
    await win.getByRole('button', { name: '回到来源' }).click()
    await expect.poll(() => box.boundingBox()).toEqual(bounds)
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('hover, first click, forced pan, escape, Delete and tab restoration have one owner', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const file = join(project, 'scale.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    const panel = win.locator('[data-pi-slot="ai-canvas-panel"]')
    const drawing = win.locator('[data-review-view="scale"]')
    const plot = drawing.locator('[data-review-plot]')
    const world = () => panel.locator('[data-board-world]').evaluate(el => (el as HTMLElement).style.transform)
    const local = () => plot.getAttribute('viewBox')
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    await expect(drawing).toHaveAttribute('data-review-active', 'false')
    const firstOuter = await world(), firstInner = await local()
    await plot.hover()
    await win.mouse.wheel(0, -120)
    await expect.poll(world).not.toBe(firstOuter)
    expect(await local()).toBe(firstInner)
    const zoomedBoard = await world()
    await clickPlot(agent, plot, 10, 30)
    await expect(drawing).toHaveAttribute('data-review-selection', 'start')
    await expect(drawing).toHaveAttribute('data-review-active', 'true')
    await plot.hover()
    await win.mouse.wheel(0, -120)
    await expect.poll(local).not.toBe(firstInner)
    expect(await world()).toBe(zoomedBoard)
    const zoomedDrawing = await local()
    await win.keyboard.press('Escape')
    await expect(drawing).toHaveAttribute('data-review-selection', '')
    await expect(drawing).toHaveAttribute('data-review-active', 'true')
    await win.keyboard.press('Escape')
    await expect(drawing).toHaveAttribute('data-review-active', 'false')
    await win.keyboard.press('Delete')
    await expect(panel.locator('[data-board-node-id]')).toHaveCount(2)
    for (const key of ['Control', 'Space', 'middle']) {
      const before = await world()
      const box = (await plot.boundingBox())!
      const button = key === 'middle' ? 'middle' as const : 'left' as const
      await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      if (key !== 'middle') await win.keyboard.down(key)
      try {
        await win.mouse.down({ button })
        await win.mouse.move(box.x + box.width / 2 - 10, box.y + box.height / 2 + 16, { steps: 3 })
        await win.mouse.up({ button })
      } finally {
        if (key !== 'middle') await win.keyboard.up(key)
      }
      await expect.poll(world).not.toBe(before)
      expect(await local()).toBe(zoomedDrawing)
      await expect(drawing).toHaveAttribute('data-review-active', 'false')
    }
    const centred = () => panel.locator('[data-board-world]').evaluate(el => {
      const m = new DOMMatrixReadOnly((el as HTMLElement).style.transform)
      const { width, height } = el.closest('[data-board-stage]')!.getBoundingClientRect()
      return { x: (width / 2 - m.e) / m.a, y: (height / 2 - m.f) / m.d, zoom: m.a }
    })
    const saved = await centred()
    const manual = await world()
    await panel.getByRole('button', { name: '新建画板', exact: true }).click()
    await expect(drawing).toHaveCount(0)
    await expect.poll(world).not.toBe(manual)
    await panel.locator('[data-canvas-tab]').first().click()
    await expect(drawing).toHaveAttribute('data-review-status', 'ready')
    await expect.poll(local).toBe(zoomedDrawing)
    // Single- and multi-tab strips may differ in height. Check the centre in
    // world coordinates with <= 1 CSS pixel of rounding after re-centring.
    await expect.poll(async () => {
      const current = await centred()
      return Math.max(Math.abs(current.x - saved.x), Math.abs(current.y - saved.y)) * saved.zoom
    }).toBeLessThan(1)
    expect((await centred()).zoom).toBeCloseTo(saved.zoom, 4)
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('multi-select keeps overlapping names, selection and revision independent on one board', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const files = ['one', 'two'].map(name => join(project, name + '.pi-review'))
    for (const file of files) writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, files)
    await expect(win.locator('[data-review-status="ready"]')).toHaveCount(4)
    const plots = win.locator('[data-review-view="scale"]')
    const tables = win.locator('[data-review-view="index"]')
    await tables.first().locator('[data-review-row]').first().click()
    await tables.last().locator('[data-review-row]').last().click()
    await expect(plots.first()).toHaveAttribute('data-review-selection', 'start')
    await expect(plots.last()).toHaveAttribute('data-review-selection', 'end')
    writeFileSync(files[0], scale(80))
    await plots.first().getByRole('button', { name: '校验并加载新版' }).click()
    await expect(tables.first().locator('[data-review-row]').last()).toHaveText('9030')
    await expect(tables.last().locator('[data-review-row]').last()).toHaveText('11030')
    await expect(plots.last()).toHaveAttribute('data-review-selection', 'end')
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('a quote still locates v1 after two refreshes, independent comparison and source removal', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const file = join(project, 'scale.pi-review')
    writeFileSync(file, scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, file)
    const plot = '[data-review-view="scale"]'
    const table = '[data-review-view="index"]'
    const panel = win.locator('[data-pi-slot="ai-canvas-panel"]')
    const chip = win.locator('[data-pi-slot="reference-chip"]')
    const dialog = win.getByTestId('canvas-library-dialog')
    const history = panel.getByTestId('canvas-history')
    const compare = panel.getByTestId('canvas-compare')
    const version = (number: number) => dialog.locator('[data-testid="canvas-library-version"][data-version="' + number + '"]')
    const capture = async (name: string, target = panel) => {
      if (process.env.PI_CANVAS_VISUAL_TAKE === '1') {
        await target.screenshot({ path: test.info().outputPath(name + '.png'), scale: 'css' })
      }
    }
    await win.locator(table).locator('[data-review-row]').last().click()
    await win.getByRole('button', { name: '展开 scale' }).click()
    await expect(win.locator(plot)).toHaveAttribute('data-review-selection', 'end')
    await win.locator(plot + ' [data-review-quote]').click()
    await expect(chip).toHaveCount(1)
    await win.getByRole('button', { name: '返回画板' }).click()
    for (const length of [90, 80]) {
      writeFileSync(file, scale(length))
      await win.locator(plot).getByRole('button', { name: '校验并加载新版' }).click()
      await expect(win.locator(table + ' [data-review-row]').last()).toHaveText(String(length + 10) + '30')
      await expect(win.locator(plot)).toHaveAttribute('data-review-selection', '')
    }
    await expect(panel.locator('[data-canvas-tab]')).toHaveCount(1)
    await capture('live')
    await rm(file)
    await chip.getByRole('button').first().click()
    await win.getByRole('button', { name: '回到来源' }).click()
    await expect(history.locator(plot)).toHaveAttribute('data-review-selection', 'end')
    await expect(history.locator('[data-canvas-history-pane]')).toHaveAttribute('data-version', '1')
    await expect(history.getByRole('button', { name: '校验并加载新版' })).toHaveCount(0)
    await capture('snapshot')
    await history.getByRole('button', { name: '返回画板' }).click()
    await expect(history.locator(table + ' [data-review-row]').last()).toHaveText('11030')
    await history.getByTestId('canvas-history-versions').click()
    await expect(dialog.getByTestId('canvas-library-version')).toHaveCount(3)
    await capture('versions', dialog)
    await version(3).getByTestId('canvas-library-compare').click()
    await expect(compare).toBeVisible()
    const pane = (index: number) => compare.locator('[data-canvas-history-pane][data-version="' + index + '"]')
    const switcher = compare.locator('.canvas-compare-switch button')
    await expect(pane(1).locator(table + ' [data-review-row]').last()).toHaveText('11030')
    await pane(1).locator(table + ' [data-review-row]').first().click()
    await expect(pane(1).locator(plot)).toHaveAttribute('data-review-selection', 'start')
    await capture('compare')
    const widen = compare.getByTestId('canvas-compare-resize')
    if (await widen.isVisible()) {
      await widen.click()
      await expect(pane(1)).toBeVisible()
      await expect(pane(3)).toBeVisible()
      await expect(pane(3).locator(plot)).toHaveAttribute('data-review-status', 'ready')
      const zoom = (n: number) => pane(n).locator('[data-canvas-viewport]').getAttribute('data-viewport-scale')
      await expect.poll(async () => Math.abs(Number(await zoom(1)) - Number(await zoom(3)))).toBeLessThan(.003)
      await capture('wide')
    }
    if (await switcher.last().isVisible()) await switcher.last().click()
    await expect(pane(3).locator(table + ' [data-review-row]').last()).toHaveText('9030')
    await expect(pane(3).locator(plot)).toHaveAttribute('data-review-selection', '')
    await pane(3).locator(table + ' [data-review-row]').last().click()
    await expect(pane(3).locator(plot)).toHaveAttribute('data-review-selection', 'end')
    await win.getByRole('button', { name: '弹出独立窗口' }).click()
    await expect.poll(() => agent.app.windows().length).toBeGreaterThanOrEqual(2)
    const pop = agent.app.windows().find(w => w !== win)!
    const detached = pop.getByTestId('canvas-compare')
    await expect(detached).toBeVisible({ timeout: 15000 })
    const third = detached.locator('[data-canvas-history-pane][data-version="3"]')
    const popSwitcher = detached.locator('.canvas-compare-switch button')
    if (await popSwitcher.last().isVisible()) await popSwitcher.last().click()
    await expect(third.locator(plot)).toHaveAttribute('data-review-selection', 'end')
    await third.locator(table + ' [data-review-row]').first().click()
    await expect(third.locator(plot)).toHaveAttribute('data-review-selection', 'start')
    await pop.getByRole('button', { name: '召回主窗口' }).click()
    await expect(compare).toBeVisible({ timeout: 15000 })
    if (await switcher.last().isVisible()) await switcher.last().click()
    await expect(pane(3).locator(plot)).toHaveAttribute('data-review-selection', 'start')
    if (await switcher.first().isVisible()) await switcher.first().click()
    await expect(pane(1).locator(plot)).toHaveAttribute('data-review-selection', 'start')
    await compare.getByTestId('canvas-history-exit').click()
    await expect(history.locator(table + ' [data-review-row]').last()).toHaveText('11030')
    await history.getByTestId('canvas-history-latest').click()
    await expect(win.locator(table + ' [data-review-row]').last()).toHaveText('9030')
    await expect(win.locator(plot)).toHaveAttribute('data-review-selection', '')
    await expect(win.locator(plot)).toHaveAttribute('data-review-status', 'unavailable')
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

test('canvas_present loads a workspace review; canvas_read cannot capture it', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel((_first, tools) => {
    if (!tools.length) return { tool: { name: 'canvas_present', args: { kind: 'board', id: 'scale', title: 'Scale', payload: { reviewFile: 'scale.pi-review' } } } }
    if (tools.length === 1) return { tool: { name: 'canvas_read', args: { id: 'scale', includeScreenshot: true } } }
    return { text: 'Done' }
  }, seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    writeFileSync(join(project, 'scale.pi-review'), scale(100))
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-composer-tools]').click()
    await win.getByRole('switch', { name: 'AI 画布投射' }).click()
    await win.keyboard.press('Escape')
    await agent.send('review scale')
    await expect.poll(() => seen.at(-1)?.toolResults, { timeout: 20000 }).toBe(2)
    expect(seen.at(-1)?.toolTexts[0]).toContain('"nodeCount":2')
    expect(seen.at(-1)?.toolTexts[1]).not.toMatch(/\[image\]|Points|review-index/)
    await expect(win.locator('[data-review-view="scale"]')).toHaveAttribute('data-review-status', 'ready')
  } finally { await agent.close(); server.close() }
})

test('filtered object evidence survives draft promotion and a cold history load', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-review-history-'))
  const seen: Seen[] = []
  const model = startScriptedModel(() => ({ text: 'Reviewed scale' }), seen)
  const port = await listen(model)
  const opts = { home, keepHome: true, language: 'zh' } as const
  const history = '[data-pi-slot="timeline-user-row"] [data-pi-slot="reference-chip"]'
  try {
    const agent = await launchAgentApp(port, opts)
    try {
      const { win, project } = agent
      const file = join(project, 'scale.pi-review')
      writeFileSync(file, scale(100))
      await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
      await openReview(agent, file)
      const table = win.locator('[data-review-view="index"]')
      await expect(table).toHaveAttribute('data-review-status', 'ready')
      await win.getByRole('button', { name: '展开 index' }).click()
      const search = table.getByRole('searchbox')
      await search.fill('110')
      await expect(table.locator('[data-review-row]')).toHaveCount(1)
      await table.locator('[data-review-row]').press('Enter')
      await expect(table).toHaveAttribute('data-review-selection', 'end')
      const input = win.locator('[data-pi-slot="composer-input"]')
      await input.pressSequentially('Inspect scale endpoint ')
      await table.locator('[data-review-quote]').click()
      await expect(input.locator('[data-pi-slot="reference-chip"]')).toHaveCount(1)
      await search.fill('')
      await win.getByRole('button', { name: '返回画板' }).click()
      await input.press('Enter')
      await expect(win.getByText('Reviewed scale', { exact: true })).toBeVisible()
      await expect(win.locator(history)).toHaveCount(1)
      await expect(table).toHaveAttribute('data-review-status', 'ready')
      expect(seen[0].firstUser).not.toMatch(/pi-review|reviewPose|reviewLocation|"source"/)
    } finally { await agent.close() }
    const cold = await launchAgentApp(port, opts)
    try {
      const { win } = cold
      const first = win.locator('[data-session-file]').filter({ hasText: 'Inspect scale endpoint' }).locator('button').first()
      if (!await first.isVisible()) await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await first.click()
      await win.locator(history).getByRole('button').first().click()
      const dialog = win.locator('dialog[open]')
      await expect(dialog.locator('img')).toBeVisible()
      await dialog.getByRole('button', { name: '回到来源' }).click()
      const table = win.locator('[data-expanded-card-body] [data-review-view="index"]')
      await expect(table).toHaveAttribute('data-review-selection', 'end', { timeout: 10000 })
      await expect(table.getByRole('searchbox')).toHaveValue('110')
      await expect(table.locator('[data-review-row]')).toHaveCount(1)
    } finally { await cold.close() }
  } finally { model.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }) }
})

test('cold trash recovery keeps both real snapshot bodies and the first quote after its file is gone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-canvas-retain-'))
  const seen: Seen[] = []
  const tool = { name: 'canvas_present', args: {
    id: 'units', title: '量规检查', kind: 'board', payload: { reviewFile: 'units.pi-review' },
  } }
  const server = startScriptedModel((_first, results, last) => {
    if (!results.length || (results.length === 1 && last.includes('Revise gauge'))) return { tool }
    return { text: results.length === 1 ? 'Gauge saved' : 'Gauge revised' }
  }, seen)
  const port = await listen(server)
  const options = { home, keepHome: true, language: 'zh' } as const
  const history = '[data-pi-slot="timeline-user-row"] [data-pi-slot="reference-chip"]'
  const panel = '[data-pi-slot="ai-canvas-panel"]'
  const table = '[data-review-view="index"]'
  try {
    const first = await launchAgentApp(port, options)
    const file = join(first.project, 'units.pi-review')
    try {
      const { win } = first
      writeFileSync(file, scale(100))
      await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await win.locator('[data-composer-tools]').click()
      await win.getByRole('switch', { name: 'AI 画布投射' }).click()
      await win.keyboard.press('Escape')
      await first.send('Check retained gauge')
      await expect(win.getByText('Gauge saved', { exact: true })).toBeVisible()
      const end = win.locator(table + ' [data-review-row]').last()
      await expect(end).toHaveText('11030')
      await end.click()
      const input = win.locator('[data-pi-slot="composer-input"]')
      await input.pressSequentially('Revise gauge ')
      await win.locator(table + ' [data-review-quote]').click()
      await expect(input.locator('[data-pi-slot="reference-chip"]')).toHaveCount(1)
      writeFileSync(file, scale(75))
      await input.press('Enter')
      await expect(win.getByText('Gauge revised', { exact: true })).toBeVisible()
      const workspace = win.locator(panel)
      await expect(workspace.getByTestId('canvas-library-versions')).toContainText('v1 / 2')
      await workspace.getByTestId('canvas-history-latest').click()
      await expect(workspace.getByTestId('canvas-library-versions')).toContainText('v2')
      await expect(end).toHaveText('8530')
      await expect(workspace.locator('[data-canvas-tab]')).toHaveCount(1)
      await workspace.locator('[data-canvas-tab]').click({ button: 'middle' })
      await expect(workspace.locator('[data-canvas-tab]')).toHaveCount(0)
      await workspace.getByTestId('canvas-library-trigger').click()
      const dialog = win.getByTestId('canvas-library-dialog')
      await dialog.getByTestId('canvas-library-item').getByRole('checkbox').check()
      await dialog.getByTestId('canvas-library-move').click()
      await expect(dialog.getByTestId('canvas-library-item')).toHaveCount(0)
    } finally { await first.close() }
    await rm(file)
    const before = seen.length
    const second = await launchAgentApp(port, options)
    try {
      const { win } = second
      const row = win.locator('[data-session-file]').filter({ hasText: 'Check retained gauge' }).locator('button').first()
      if (!await row.isVisible()) await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await row.click()
      await expect(win.locator(history)).toHaveCount(1)
      const workspace = win.locator(panel)
      if (!await workspace.isVisible()) await win.locator('[data-pi-slot="left-activity-rail"]')
        .getByRole('button', { name: 'AI 画布', exact: true }).click()
      await expect(workspace.locator('[data-canvas-tab]')).toHaveCount(0)
      await workspace.getByRole('button', { name: /最近删除/ }).click()
      const library = win.getByTestId('canvas-library-dialog')
      await expect(library.getByTestId('canvas-library-item')).toContainText('2 个版本')
      await library.getByTestId('canvas-library-restore').click()
      await expect(library.getByTestId('canvas-library-item')).toHaveCount(0)
      await win.keyboard.press('Escape')
      await workspace.locator('[data-canvas-resume]').click()
      await expect(workspace.locator(table + ' [data-review-row]').last()).toHaveText('8530')
      await win.locator(history).getByRole('button').first().click()
      await win.locator('dialog[open]').getByRole('button', { name: '回到来源' }).click()
      const retained = workspace.getByTestId('canvas-history')
      await expect(retained.locator(table)).toHaveAttribute('data-review-selection', 'end')
      await expect(retained.locator(table + ' [data-review-row]').last()).toHaveText('11030')
      await retained.getByTestId('canvas-history-latest').click()
      await expect(workspace.locator(table + ' [data-review-row]').last()).toHaveText('8530')
      expect(seen).toHaveLength(before)
    } finally { await second.close() }
  } finally { server.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }) }
})

const dir = process.env.PI_TEST_REVIEW_DIR

test('local isolated schematic and assembly can be inspected side by side', async () => {
  test.skip(!dir, 'Requires private local exports; never bundled or uploaded')
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'ok' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const files = ['kicad', 'cad'].map(name => {
      const file = join(project, name + '.pi-review')
      copyFileSync(join(dir!, name + '.pi-review'), file)
      return file
    })
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    await openReview(agent, files)
    await expect(win.locator('[data-review-status="ready"]')).toHaveCount(5, { timeout: 15000 })
    const sch = win.locator('[data-review-view="schematic"]')
    const cad = win.locator('[data-review-view="model"]')
    await expect(sch.locator('[data-review-plot]')).toBeVisible()
    await expect(cad.locator('[data-review-model]')).toBeVisible()
    const tables = win.locator('[data-review-view="index"]')
    await tables.first().locator('[data-review-row]').first().click()
    await expect(sch).not.toHaveAttribute('data-review-selection', '')
    await expect(cad).toHaveAttribute('data-review-selection', '')
    await tables.last().locator('[data-review-row]').first().click()
    await expect(cad).not.toHaveAttribute('data-review-selection', '')
    await expect(sch).not.toHaveAttribute('data-review-selection', '')
    expect(seen).toHaveLength(0)
  } finally { await agent.close(); server.close() }
})

for (const kind of ['kicad', 'lceda', 'cad']) {
  test(`local isolated ${kind} export`, async () => {
    test.skip(!dir, 'Requires private local exports; never bundled or uploaded')
    const seen: Seen[] = []
    const server = startScriptedModel(() => ({ text: 'ok' }), seen)
    const agent = await launchAgentApp(await listen(server), { language: 'zh' })
    try {
      const { win } = agent
      const file = join(agent.project, 'export.pi-review')
      copyFileSync(join(dir!, kind + '.pi-review'), file)
      const bytes = readFileSync(file)
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
      await openReview(agent, file)
      const views = win.locator('[data-review-status="ready"]')
      await expect(views).toHaveCount(kind === 'kicad' ? 3 : 2, { timeout: 15000 })
      const rows = win.locator('[data-review-row]')
      await rows.first().click()
      await expect.poll(() => views.evaluateAll(els => {
        const keys = els.map(el => el.getAttribute('data-review-selection'))
        return Boolean(keys[0] && new Set(keys).size === 1)
      })).toBe(true)
      if (kind === 'cad') {
        const model = win.locator('[data-review-model]')
        const pose = () => win.locator('[data-review-view="model"]').getAttribute('data-review-pose')
        const view = win.locator('[data-review-view="model"]')
        await win.getByRole('button', { name: '展开 model' }).click()
        await expect(win.locator('[data-expanded-card-body] [data-review-model]')).toBeVisible()
        await expect(view).toHaveAttribute('data-review-status', 'ready')
        // Compare only in memory: no snapshots or private model images in assertion messages.
        const initial = await model.screenshot()
        await view.locator('[data-review-quote]').click()
        const chip = win.locator('[data-pi-slot="reference-chip"]')
        await expect(chip).toHaveCount(1)
        const offset = fc.integer({ min: 30, max: 70 }).filter(n => Math.abs(n - 50) >= 8)
        const wheel = fc.constantFrom(-160, -80, 80, 120)
        await fc.assert(fc.asyncProperty(offset, offset, wheel, async (x, y, delta) => {
          const rect = (await model.boundingBox())!
          const previous = await pose()
          await win.mouse.move(rect.x + rect.width/2, rect.y + rect.height/2)
          await win.mouse.down()
          await win.mouse.move(rect.x + rect.width * x / 100, rect.y + rect.height * y / 100, { steps: 9 })
          await win.mouse.up()
          await expect.poll(pose).not.toBe(previous)
          const rotated = await pose()
          await win.mouse.wheel(0, delta)
          await expect.poll(pose).not.toBe(rotated)
          await expect.poll(async () => !(await model.screenshot()).equals(initial)).toBe(true)
          await chip.getByRole('button').first().click()
          await win.getByRole('button', { name: '回到来源' }).click()
          await expect.poll(async () => (await model.screenshot()).equals(initial), { timeout: 8000 }).toBe(true)
          await view.getByRole('button', { name: '校验并加载新版' }).click()
          await expect(view).toHaveAttribute('data-review-status', 'ready')
          await expect(model).toBeVisible()
          expect((await model.screenshot()).equals(initial)).toBe(true)
        }), { seed: 0x5702, numRuns: 6, examples: [[70, 70, -80], [34, 64, 120], [60, 37, -160]] })
        const isolate = win.getByRole('button', { name: '隔离选中零件' })
        await isolate.click()
        await expect(isolate).toHaveAttribute('aria-pressed', 'true')
        await isolate.click()
        await win.locator('[data-review-view="model"] input[type=range]').press('End')
        await expect(win.getByRole('button', { name: '两点测距' })).toBeDisabled()
      } else {
        const table = win.locator('[data-review-view="index"]')
        if (kind === 'lceda') await rows.locator('button').first().click()
        await table.getByRole('button', { name: '在未锁定的视图中定位' }).click()
        const board = win.locator('[data-review-view="board"]')
        await expect.poll(() => board.locator('[data-match]').count()).toBeGreaterThan(0)
        if (kind === 'kicad') {
          const symbol = win.locator('[data-review-view="schematic"] [data-match]').first()
          await expect(symbol).toBeVisible()
          const key = await table.getAttribute('data-review-selection')
          for (const mark of [symbol, board.locator('[data-match]').first()]) {
            // The marker exists before Locate. Wait for its centered projection, not just the highlight.
            await expect.poll(() => mark.evaluate(el => {
              const plot = el.closest('svg')!.getBoundingClientRect(), m = el.getBoundingClientRect()
              return Math.hypot(m.left + m.width / 2 - plot.left - plot.width / 2,
                m.top + m.height / 2 - plot.top - plot.height / 2)
            })).toBeLessThan(1)
            const rect = (await mark.boundingBox())!
            await table.getByRole('button', { name: '取消选中' }).click()
            await win.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
            await expect.poll(async () => (await table.getAttribute('data-review-selection')) === key).toBe(true)
          }
        }
        await board.locator('[data-layer]').first().click()
        await expect(board.locator('[data-layer]').first()).toHaveAttribute('aria-pressed', 'false')
      }
      expect(seen).toHaveLength(0)
      expect(readFileSync(file).equals(bytes)).toBe(true)
    } finally { await agent.close(); server.close() }
  })
}
