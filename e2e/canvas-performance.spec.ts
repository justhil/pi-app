import { expect, test, type Page } from '@playwright/test'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type { CanvasBoardPayload, CanvasEvent } from '../packages/shared/canvas-types'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

// Opt in on a quiet desktop. No trace, screenshots, or drawing instrumentation in a timed run.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.setTimeout(180_000)
const mode = process.env.PI_CANVAS_PERF
test.skip(!mode, 'Run with PI_CANVAS_PERF=1 (timing) or profile (path identities)')

type BenchWindow = typeof window & {
  piDesktop: {
    onCanvasEvent(cb: (event: CanvasEvent) => void): () => void
    invoke(channel: string, request: unknown): Promise<{ ok: boolean; surface: { payload: CanvasBoardPayload } }>
  }
  sample: () => { longest: number; longTasks: number; paths: number; up: number; ack: number; save: number }
  panSamples?: number[]
}

async function observe(win: Page, profile: boolean) {
  await win.evaluate(profile => {
    const host = window as BenchWindow
    let last = performance.now(), up = 0, longest = 0, paths = 0, ack = 0, save = 0
    const tasks: number[] = []
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) tasks.push(entry.startTime)
    }).observe({ type: 'longtask' })
    const frame = () => {
      const now = performance.now()
      host.panSamples?.push(now - last)
      longest = Math.max(longest, now - last)
      last = now
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    window.addEventListener('pointerup', e => {
      if (e.button !== 0 || !(e.target instanceof Element && e.target.closest('[data-board-stage]'))) return
      up = performance.now()
      longest = paths = ack = save = 0
    }, true)
    host.sample = () => ({ longest, longTasks: tasks.filter(t => t >= up - 2).length, up, paths, ack, save })
    if (!profile) return
    const known = new WeakSet<Path2D>()
    const proto = CanvasRenderingContext2D.prototype
    const fill = proto.fill
    proto.fill = function (this: CanvasRenderingContext2D, first?: Path2D | CanvasFillRule, rule?: CanvasFillRule) {
      if (first instanceof Path2D && this.canvas.hasAttribute('data-board-ink-dry') && !known.has(first)) {
        paths++
        known.add(first)
      }
      return first instanceof Path2D ? fill.call(this, first, rule) : Reflect.apply(fill, this, [first])
    }
    host.piDesktop.onCanvasEvent(event => {
      if ((event.type === 'canvas-hub-patch' && event.patch.upsertStrokes?.length) || event.type === 'canvas-hub-ink') ack = performance.now() - up
      if (event.type === 'canvas-hub-save' && event.state === 'saved') save = performance.now() - up
    })
  }, profile)
}

function stats(ms: number[]) {
  const sorted = [...ms].sort((a, b) => a - b)
  return [0.5, 0.95, 1].map(p => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3)))
}

test('pen-up frame gaps and path reuse on a real board', async () => {
  const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.waitForTimeout(720)
    await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
    const created = win.evaluate(() => new Promise<string>(resolve => {
      const off = (window as BenchWindow).piDesktop.onCanvasEvent(event => {
        if (event.type !== 'canvas-hub-patch') return
        off()
        resolve(event.boardId)
      })
    }))
    await win.locator('[data-pi-slot="ai-canvas-panel"]').getByRole('button', { name: '新建画板' }).click()
    const boardId = await created
    const stage = win.locator('[data-board-stage]').first()
    const pen = win.locator('[data-canvas-hud="true"]').getByRole('button', { name: '画笔 (P)' })
    await stage.waitFor()
    const profile = mode === 'profile'
    await observe(win, profile)
    const idle = await win.evaluate(async () => {
      const ticks: number[] = []
      const start = performance.now()
      let last = start
      while (last - start < 650) {
        await new Promise(requestAnimationFrame)
        const t = performance.now()
        ticks.push(t - last)
        last = t
      }
      return ticks.slice(1)
    })
    console.log('canvas-idle', stats(idle))
    for (const n of mode === 'controls' ? [2000] : [100, 1000, 2000, -2000]) {
      const count = await win.evaluate(async ({ n, boardId, project }) => {
        const replaceStrokes = Array.from({ length: Math.abs(n) }, (_, i) => ({
          id: 'ink-' + i, tool: 'pen', brush: 'gel', size: 2, color: 'ink', author: 'user',
          points: Array.from({ length: 32 }, (_, j) => [20 + i % 8 * 37 + j * 0.96 + (n < 0 && i > 70 ? 1200 : 0),
            30 + i * 83 % 312 + Math.round(Math.sin(j * 0.21 + i * 0.117) * 6), 0.5]),
        }))
        const r = await (window as BenchWindow).piDesktop.invoke('ipc:canvas.hub.patch', {
          boardId, workspaceRoot: project, patch: { replaceStrokes },
        })
        return r.ok && r.surface.payload.strokes?.length
      }, { n, boardId, project })
      expect(count).toBe(Math.abs(n))
      await win.waitForTimeout(1500)
      if (await pen.getAttribute('aria-pressed') !== 'true') { await pen.click(); await pen.click() }
      await win.waitForTimeout(240)
      const box = (await stage.boundingBox())!
      if (mode === 'controls') {
        const x = box.x + 180, y = box.y + 180
        const transform = () => win.locator('[data-board-world]').first().evaluate(el => getComputedStyle(el).transform)
        const pixels = () => win.locator('canvas[data-board-ink-dry]').first().evaluate(el => (el as HTMLCanvasElement).toDataURL())
        const initialView = await transform(), before = await pixels()
        await win.mouse.move(x, y)
        await win.mouse.down({ button: 'middle' })
        await win.evaluate(() => { (window as BenchWindow).panSamples = [] })
        await win.mouse.move(x + 54, y + 35, { steps: 60 })
        const mid = await transform()
        await win.mouse.move(x, y, { steps: 60 })
        await win.mouse.up({ button: 'middle' })
        const values = await win.evaluate(() => {
          const host = window as BenchWindow, samples = host.panSamples!
          delete host.panSamples
          return samples
        })
        await win.waitForTimeout(120)
        expect(mid).not.toBe(initialView)
        expect(await transform()).toBe(initialView)
        expect(await pixels() === before).toBe(true)
        console.log('canvas-pan', JSON.stringify({ frames: values.length, ms: stats(values), initialView, mid }))
      }
      const samples = []
      let previous = 0
      for (let k = 0; k < (profile ? 12 : 26); k++) {
        const x = box.x + 130, y = box.y + 180 + k % 24 * 5
        await win.mouse.move(x, y)
        await win.mouse.down()
        await win.mouse.move(x + 65, y + 14, { steps: 5 })
        await win.mouse.move(x + 91, y - 6, { steps: 3 })
        await win.mouse.up()
        if (mode === 'controls') continue
        await win.waitForTimeout(214)
        const entry = await win.evaluate(() => (window as BenchWindow).sample())
        expect(entry.up).toBeGreaterThan(previous)
        expect(entry.longest).toBeGreaterThan(0)
        previous = entry.up
        if (k >= 2) samples.push(entry)
      }
      if (samples.length) {
        const gaps = samples.map(s => Number(s.longest.toFixed(1)))
        console.log('canvas-frame', JSON.stringify({ n, profile, width: box.width, height: box.height,
          dpr: await win.evaluate(() => devicePixelRatio), gaps, ms: stats(gaps), long: samples.filter(s => s.longTasks).length,
          ...(profile ? { paths: samples.map(s => s.paths), ack: stats(samples.map(s => s.ack)) } : {}) }))
        if (profile) {
          expect(samples.every(s => s.ack > 0)).toBe(true)
          expect.soft(samples.map(s => s.paths)).toEqual(samples.map(() => 1))
        }
      }
      await win.waitForTimeout(1050)
      await win.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
      const tail = await win.evaluate(() => (window as BenchWindow).sample())
      const persisted = await win.evaluate(async id => {
        const r = await (window as BenchWindow).piDesktop.invoke('ipc:canvas.hub.hydrate', {}) as unknown as {
          surfaces: { id: string; payload: CanvasBoardPayload }[]
        }
        const board = r.surfaces.find(b => b.id === id)!.payload
        return { ids: board.strokes!.map(s => s.id), path: board.filePath! }
      }, boardId)
      expect(new Set(persisted.ids).size).toBe(Math.abs(n) + (profile ? 12 : 26))
      expect(resolve(persisted.path).startsWith(agent.home + sep)).toBe(true)
      const doc = JSON.parse(await readFile(persisted.path, 'utf8')) as { payload: CanvasBoardPayload }
      expect(doc.payload.strokes?.map(s => s.id)).toEqual(persisted.ids)
      console.log('canvas-tail', JSON.stringify({ n, total: persisted.ids.length, longest: tail.longest, longTasks: tail.longTasks, save: tail.save }))
      if (mode === 'controls') {
        // Measure after all timing samples. A cleared test stack alone says nothing
        // about retained React, event or cache references in a closed document.
        const cdp = await win.context().newCDPSession(win)
        const retained = async () => {
          await cdp.send('HeapProfiler.collectGarbage')
          return (await cdp.send('Runtime.getHeapUsage')).usedSize
        }
        const open = await retained()
        await win.getByRole('button', { name: '画布选项', exact: true }).click()
        await win.getByRole('menuitem', { name: /^关闭 / }).click()
        await expect(stage).toHaveCount(0)
        await win.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
        const closed = await retained()
        console.log('canvas-close', JSON.stringify({ open, closed }))
        expect(closed).toBeLessThan(open)
      }
    }
  } finally { await agent.close(); server.close() }
})

// Load the real stack from this checkout into the same V8 as the renderer, without shipping a benchmark hook.
test('history push including capture, steady-state eviction, undo and redo', async () => {
  const { outputFiles } = await build({ entryPoints: ['src/renderer/src/features/canvas/board-input-state.ts'],
    bundle: true, format: 'iife', globalName: 'HistoryModule', write: false })
  const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
  const agent = await launchAgentApp(await listen(server))
  try {
    const { win } = agent
    const cdp = await win.context().newCDPSession(win)
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      return (await cdp.send('Runtime.getHeapUsage')).usedSize
    }
    await win.evaluate(outputFiles[0].text + '\nwindow.stack = new HistoryModule.BoardHistoryStack(60); window.captureBoard = HistoryModule.boardSnapshot')
    const initial = await heap()
    const times = await win.evaluate(() => {
      type History = typeof import('../src/renderer/src/features/canvas/board-input-state')
      const { stack, captureBoard } = window as typeof window & {
        stack: InstanceType<History['BoardHistoryStack']>
        captureBoard?: History['boardSnapshot']
      }
      const ink = (i: number) => ({ id: String(i), tool: 'pen' as const, color: 'ink', size: 2,
        points: Array.from({ length: 32 }, (_, j): [number, number, number] => [i + j * 0.96, i % 312, 0.5]) })
      const base = Array.from({ length: 2000 }, (_, i) => ink(i))
      const states = Array.from({ length: 181 }, (_, i) => ({ nodes: [], edges: [], strokes: [...base.slice(1), ink(2000 + i)] }))
      // Earlier builds captured only nodes/edges/strokes inline. Include the real capture and
      // post-edit seal when present; the store lookup and the reducer are outside both timings.
      const capture = (i: number) => captureBoard ? captureBoard(states[i]) : { ...states[i] }
      const push = (i: number) => {
        stack.push(capture(i))
        stack.commit?.(capture(i + 1))
      }
      for (let i = 0; i < 10; i++) push(i)
      stack.clear()
      const batches: number[] = [], counts: number[] = []
      const fill = performance.now()
      for (let i = 0; i < 60; i++) push(i)
      const filling = performance.now() - fill
      // A 0.1 ms clock cannot resolve one push. Extend each steady-state block by
      // whole 120-edit cycles, preserving the terminal 60 distinct states.
      for (let block = 0; block < 12; block++) {
        const start = performance.now()
        const end = 70 + block * 10
        for (let i = end - 10; i < end; i++) push(i)
        let n = 10
        while (performance.now() - start < 3) {
          for (let j = 0; j < 120; j++) push(60 + (end - 60 + j) % 120)
          n += 120
        }
        batches.push((performance.now() - start) / n)
        counts.push(n)
      }
      let current: import('../src/renderer/src/features/canvas/board-input-state').BoardSnapshot = capture(180)
      const start = performance.now()
      for (let i = 0; i < 60; i++) current = stack.undo(current)!
      const mid = performance.now()
      if (current?.strokes.at(-1)?.id !== '2120' || stack.canUndo()) throw new Error('History capacity mismatch')
      for (let i = 0; i < 60; i++) current = stack.redo(current)!
      if (current?.strokes.at(-1)?.id !== '2180') throw new Error('Redo mismatch')
      return { batches, counts, filling, undo: (mid - start) / 60, redo: (performance.now() - mid) / 60 }
    })
    const peakSample = (await cdp.send('Runtime.getHeapUsage')).usedSize
    const retained = await heap()
    await win.evaluate('window.stack.clear()')
    const cleared = await heap()
    console.log('canvas-history', JSON.stringify({ ...times, pushUs: stats(times.batches.map(t => t * 1000)), initial, peakSample, retained, cleared }))
  } finally { await agent.close(); server.close() }
})
