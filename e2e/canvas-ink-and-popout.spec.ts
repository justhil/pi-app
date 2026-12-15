import { test, expect, type Page } from '@playwright/test'
import type { CanvasBoardPayload } from '../packages/shared/canvas-types'
import { build } from 'esbuild'
import fc from 'fast-check'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

// Apply a second writer's operation through the real Hub while a gesture is still captured.
async function boardInk(win: Page, peer?: { id: string; y: number }) {
  return win.evaluate(async peer => {
    const api = (window as typeof window & { piDesktop: { invoke(channel: string, input: unknown): Promise<{
      activeSurfaceId: string; surfaces: { id: string; payload: CanvasBoardPayload }[]; ok: boolean
    }> } }).piDesktop
    const state = await api.invoke('ipc:canvas.hub.hydrate', {})
    const boardId = state.activeSurfaceId
    if (peer) {
      const reply = await api.invoke('ipc:canvas.hub.patch', { boardId, patch: {
        upsertStrokes: [{ id: peer.id, tool: 'pen', color: 'ink', size: 3, points: [[65, peer.y, 0.5], [305, peer.y, 0.5]] }],
      } })
      if (!reply.ok) throw new Error('Peer edit rejected')
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
    }
    return state.surfaces.find(s => s.id === boardId)!.payload.strokes ?? []
  }, peer)
}

test.describe('Canvas v3 Ink, Lasso, Background, Stay-on-Canvas AI Loop & Pop-out Window E2E', () => {
  test.setTimeout(150_000)

  test('quit before debounce and cold reopen preserve the last acknowledged drawing on disk', async () => {
    const home = fs.mkdtempSync(path.join(tmpdir(), 'pi-ink-quit-'))
    const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
    const port = await listen(server)
    const options = { home, keepHome: true }
    try {
      const first = await launchAgentApp(port, options)
      try {
        const saved = await first.win.evaluate(async () => {
          const host = (window as typeof window & { piDesktop: { invoke: (c: string, a: unknown) => Promise<{ ok: boolean }> } }).piDesktop
          await host.invoke('ipc:canvas.hub.present', { id: 'ink-quit', title: 'Ink', kind: 'board', payload: { nodes: [] } })
          return (await host.invoke('ipc:canvas.hub.patch', { boardId: 'ink-quit', patch: { upsertStrokes: [
            { id: 'before-exit', tool: 'pen', points: [[20, 40], [32, 64]] },
          ] } })).ok
        })
        expect(saved).toBe(true)
      } finally { await first.close() }
      const index = JSON.parse(fs.readFileSync(path.join(home, '.pi', 'desktop', 'canvases', 'library-v2.json'), 'utf8'))
      expect(index.version).toBe(2)
      const file = index.items.flatMap((entry: { versions: { boardId: string; filePath: string }[] }) => entry.versions)
        .find((version: { boardId: string }) => version.boardId === 'ink-quit').filePath
      expect(path.resolve(file).startsWith(home + path.sep)).toBe(true)
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).payload.strokes[0].id).toBe('before-exit')
      const cold = await launchAgentApp(port, options)
      try {
        const state = await cold.win.evaluate(() => (window as typeof window & {
          piDesktop: { invoke: (c: string, a: unknown) => Promise<unknown> }
        }).piDesktop.invoke('ipc:canvas.hub.hydrate', {}))
        expect(state).toMatchObject({ surfaces: [{ id: 'ink-quit', payload: { filePath: file, strokes: [{ id: 'before-exit' }] } }] })
      } finally { await cold.close() }
    } finally { server.close(); fs.rmSync(home, { recursive: true, force: true }) }
  })

  test('X5/X6: cuts and arrow tips agree with actual dry ink pixels at multiple scales', async () => {
    const { outputFiles } = await build({ entryPoints: ['src/renderer/src/features/canvas/ink-engine.ts'],
      alias: { '@shared': path.resolve('packages/shared') }, bundle: true, format: 'iife', globalName: 'Ink', write: false })
    const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
    const agent = await launchAgentApp(await listen(server))
    try {
      await agent.win.evaluate(outputFiles[0].text + '\nwindow.ink = Ink')
      const rows = await agent.win.evaluate(() => {
        const ink = (window as typeof window & { ink: typeof import('../src/renderer/src/features/canvas/ink-engine') }).ink
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 256
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!
        const results = []
        for (const z of [1, 2, 4]) {
          for (const angle of [0, 0.8, Math.PI, -1.5]) {
            const arrow = ink.normalizeInkStroke({ id: 'a', tool: 'arrow', color: 'ink', size: 1.5,
              points: [[-90 * Math.cos(angle), -90 * Math.sin(angle), 0.5], [0, 0, 0.5]] })
            const x = -10 * Math.cos(angle - Math.PI / 6.5), y = -10 * Math.sin(angle - Math.PI / 6.5)
            ctx.reset()
            ctx.setTransform(z, 0, 0, z, 128 - x * z, 128 - y * z)
            ink.drawInkStrokeToContext(ctx, arrow, '#000')
            const inked = ctx.getImageData(127, 127, 2, 2).data.some((v, i) => i % 4 === 3 && v > 50)
            const hit = ink.eraseStrokesAlongPath([arrow], [{ x, y }], 1, 'stroke', false).changed
            results.push({ z, angle, inked, hit })
          }
          const line = ink.normalizeInkStroke({ id: 'b', tool: 'pen', size: 2, color: 'ink', points: [[0, 0, 0.5], [2048, 0, 0.5]] })
          const pieces = ink.eraseStrokesAlongPath([line], [{ x: 1000, y: 0 }], 6, 'brush', false).strokes
          ctx.reset()
          ctx.setTransform(z, 0, 0, z, 128 - 1000 * z, 128)
          for (const piece of pieces) ink.drawInkStrokeToContext(ctx, piece, '#000')
          const centerClear = ctx.getImageData(126, 126, 4, 4).data.every(v => v === 0)
          const intact = [-15, 15].every(dx => ctx.getImageData(128 + dx * z, 126, 1, 4).data.some(v => v > 0))
          results.push({ z, angle: null, inked: intact, hit: centerClear })
        }
        return results
      })
      expect(rows.filter(row => !row.inked || !row.hit)).toEqual([])
      // Same ID, width and sample count. A cache keyed by these values paints at the old position.
      const offset = fc.integer({ min: -32, max: 32 })
      await fc.assert(fc.asyncProperty(offset, offset, fc.integer({ min: 1, max: 9 }), async (dx, dy, size) => {
        fc.pre(dx !== 0 || dy !== 0)
        const result = await agent.win.evaluate(({ dx, dy, size }) => {
          const ink = (window as typeof window & { ink: typeof import('../src/renderer/src/features/canvas/ink-engine') }).ink
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = 160
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!
          const stroke = ink.normalizeInkStroke({ id: 's', tool: 'pen', size, color: 'ink',
            points: [[50, 50, 0.4], [80, 80, 0.65], [105, 110, 0.3]] })
          const cache = new WeakMap<typeof stroke, Path2D>()
          const draw = (s: typeof stroke, cached = true) => {
            ctx.reset()
            ink.drawInkStrokeToContext(ctx, s, '#111', cached ? cache : undefined)
            return canvas.toDataURL()
          }
          const original = draw(stroke)
          const [moved] = ink.transformInkStrokes([stroke], new Set(['s']), { dx, dy })
          const actual = draw(moved)
          return actual !== original && actual === draw(moved, false) && draw(stroke) === original
        }, { dx, dy, size })
        expect(result).toBe(true)
      }), { seed: 0x5702, numRuns: 36 })
    } finally { await agent.close(); server.close() }
  })

  test('3b200b7f7: an existing ink stroke stays legible across theme and paper changes', async () => {
    const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
    const agent = await launchAgentApp(await listen(server), { language: 'zh' })
    try {
      const { win } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
      await win.locator('[data-pi-slot="ai-canvas-panel"]').getByRole('button', { name: '新建画板' }).click()
      const stage = win.locator('[data-board-stage]').first()
      const tool = (name: string) => win.locator('[data-canvas-hud="true"]').getByRole('button', { name, exact: true })
      await stage.waitFor()
      await boardInk(win, { id: 'adaptive', y: 190 })
      await tool('插入与工具').click()
      await tool('背景与导出').click()
      await tool('空白').click()
      await expect(stage).toHaveAttribute('data-board-pattern', 'blank')
      // Composite the actual transparent paper over the surface, then sample the opaque dry-ink core.
      const contrast = () => stage.evaluate(el => {
        const dry = el.querySelector<HTMLCanvasElement>('canvas[data-board-ink-dry]')!
        const x = Math.round(150 * dry.width / el.clientWidth)
        const sample = document.createElement('canvas')
        sample.width = 1
        sample.height = dry.height
        const ctx = sample.getContext('2d')!
        for (const layer of [el.parentElement!, el]) {
          ctx.fillStyle = getComputedStyle(layer).backgroundColor
          ctx.fillRect(0, 0, 1, dry.height)
        }
        const light = (rgb: Uint8ClampedArray) => {
          const [r, g, b] = Array.from(rgb, v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          return 0.05 + 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const bg = light(ctx.getImageData(0, 0, 1, 1).data)
        const band = dry.getContext('2d')!.getImageData(x, 0, 1, dry.height).data
        const i = band.findIndex((v, i) => i % 4 === 3 && v === 255)
        if (i < 0) return 0
        const ink = light(band.subarray(i - 3, i))
        return Math.max(bg, ink) / Math.min(bg, ink)
      })
      const hudContrast = () => win.evaluate(() => {
        const shell = document.querySelector<HTMLElement>('[data-canvas-hud="true"] .canvas-floating-primary')
        const btn = shell?.querySelector<HTMLElement>('button[aria-pressed="false"]')
        if (!shell || !btn) return { alpha: 0, ratio: 0 }
        const parseRgba = (s: string) => {
          const c = document.createElement('canvas')
          c.width = 1; c.height = 1
          const ctx = c.getContext('2d')!
          ctx.fillStyle = s
          ctx.fillRect(0, 0, 1, 1)
          const d = ctx.getImageData(0, 0, 1, 1).data
          return [d[0], d[1], d[2], d[3] / 255] as const
        }
        const lum = (rgb: readonly [number, number, number, number]) => {
          const [r, g, b] = [rgb[0], rgb[1], rgb[2]].map(v => {
            const n = v / 255
            return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
          })
          return 0.05 + 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const bg = parseRgba(getComputedStyle(shell).backgroundColor)
        const fg = parseRgba(getComputedStyle(btn).color)
        const l1 = lum(bg), l2 = lum(fg)
        return { alpha: bg[3], ratio: Math.max(l1, l2) / Math.min(l1, l2) }
      })
      for (const [tone, label] of [['default', '跟随主题'], ['paper', '暖白稿纸'], ['slate', '深灰黑板'], ['blueprint', '工程蓝图']]) {
        await tool(label).click()
        await expect(stage).toHaveAttribute('data-board-tone', tone)
        if (tone !== 'default') {
          await expect.poll(async () => (await hudContrast()).alpha).toBeGreaterThanOrEqual(0.9)
          await expect.poll(async () => (await hudContrast()).ratio).toBeGreaterThanOrEqual(7)
        }
        const change = async (base: string, layer: string, text: string) => {
          await win.evaluate(async ([base, layer, text]) => {
            const { style } = document.documentElement
            style.setProperty('--bg-base', base)
            style.setProperty('--bg-1', layer)
            style.setProperty('--text-primary', text)
            // Never pass on the previous theme's dry layer before the observer runs.
            await new Promise(requestAnimationFrame)
            await new Promise(requestAnimationFrame)
          }, [base, layer, text])
          await expect.poll(contrast, { message: [tone, base, layer, text].join(' '), timeout: 1500 }).toBeGreaterThanOrEqual(4.5)
        }
        for (const bg of ['#121316', '#f4f5f8']) await change(bg, bg, bg)
        if (tone === 'default') {
          const hex = fc.integer({ min: 0, max: 0xffffff }).map(n => '#' + n.toString(16).padStart(6, '0'))
          await fc.assert(fc.asyncProperty(hex, hex, hex, change), {
            seed: 0x5702, numRuns: 24, examples: [
              ['#777777', '#777777', '#777777'], ['#717171', '#787878', '#888888'], ['#ffffff', '#000000', '#666666'],
            ],
          })
        }
      }
      expect((await boardInk(win)).map(s => [s.id, s.color])).toEqual([['adaptive', 'ink']])
    } finally { await agent.close(); server.close() }
  })

  test('HUD stays reachable after edge drags; cancelled gestures and round trips do not edit the board', async () => {
    const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
    const agent = await launchAgentApp(await listen(server), { language: 'zh' })
    try {
      const { win } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
      await win.locator('[data-pi-slot="ai-canvas-panel"]').getByRole('button', { name: '新建画板' }).click()
      const stage = win.locator('[data-board-stage]').first()
      const hud = win.locator('[data-canvas-hud="true"]')
      const tool = (name: string) => hud.getByRole('button', { name, exact: true })
      const grip = tool('拖动工具栏（双击复位）')
      const pen = tool('画笔 (P)')
      await grip.waitFor()
      const box = (await stage.boundingBox())!
      const x = box.x + 160, y = box.y + 180
      await pen.click()
      await win.keyboard.press('Escape')
      await win.mouse.move(x, y)
      await win.mouse.down()
      await win.mouse.move(x + 87, y + 30, { steps: 6 })
      await win.mouse.up()
      const pixels = () => stage.locator('canvas[data-board-ink-dry]').first().evaluate(el => (el as HTMLCanvasElement).toDataURL())
      const sequence = () => win.evaluate(async () => {
        // The global cursor also advances on the first successful path backfill.
        const api = (window as typeof window & { piDesktop: { invoke(c: string, input: unknown): Promise<{
          surfaces: { hub: { seq: number; state: string }; payload: CanvasBoardPayload }[]
        }> } }).piDesktop
        const [board] = (await api.invoke('ipc:canvas.hub.hydrate', {})).surfaces
        return board.hub.state === 'saved' && board.payload.strokes?.length === 1 ? board.hub.seq : 0
      })
      await expect(tool('撤销 (Ctrl+Z)')).toBeEnabled()
      await expect.poll(sequence).toBeGreaterThan(0)
      const seq = await sequence()
      const before = await pixels()
      for (const [dx, dy] of [[1, -1], [-37, 23], [96, -56], [-72, -51]]) {
        await win.mouse.move(x, y)
        await win.mouse.down({ button: 'middle' })
        await win.mouse.move(x + dx, y + dy, { steps: 3 })
        await expect.poll(async () => (await pixels()) !== before).toBe(true)
        await win.mouse.move(x, y, { steps: 2 })
        await win.mouse.up({ button: 'middle' })
        await expect.poll(async () => (await pixels()) === before).toBe(true)
      }
      for (const [rx, ry] of [[1, 0], [0, 1], [1, 1], [0, 0]]) {
        await tool('收起工具栏').click()
        await grip.hover()
        await win.mouse.down()
        await win.mouse.move(box.x + rx * box.width, box.y + ry * box.height, { steps: 5 })
        await win.mouse.up()
        await tool('展开工具栏').click()
        await expect(tool('收起工具栏')).toBeVisible()
        await expect(pen).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(() => grip.evaluate((el, [rx, ry]) => {
          const bar = el.parentElement!
          const stage = bar.parentElement!.parentElement!.getBoundingClientRect()
          const b = bar.getBoundingClientRect()
          return b.left >= stage.left && b.right <= stage.right && b.top >= stage.top && b.bottom <= stage.bottom &&
            (b.left + b.width / 2 - stage.left >= stage.width / 2) === Boolean(rx) &&
            (b.top + b.height / 2 - stage.top >= stage.height / 2) === Boolean(ry) && bar.scrollWidth <= bar.clientWidth + 1
        }, [rx, ry])).toBe(true)
      }
      await fc.assert(fc.asyncProperty(fc.constantFrom('pointercancel', 'lostpointercapture'),
        fc.integer({ min: 0, max: 4 }), fc.integer({ min: 40, max: 200 }), async (end, steps, dy) => {
          await grip.hover()
          const start = await grip.boundingBox()
          await win.mouse.down()
          if (steps) await win.mouse.move(x + 70, y + dy, { steps })
          await grip.dispatchEvent(end, { pointerId: 1, pointerType: 'mouse', bubbles: true })
          await win.mouse.move(x + 160, y + 100, { steps: 4 })
          await win.mouse.up()
          await expect.poll(() => grip.boundingBox(), { timeout: 1000 }).toEqual(start)
        }), { seed: 0x5702, numRuns: 8, examples: [['pointercancel', 0, 100], ['pointercancel', 2, 120], ['lostpointercapture', 3, 60]] })
      expect(await sequence()).toBe(seq)
      await tool('撤销 (Ctrl+Z)').click()
      await expect(tool('撤销 (Ctrl+Z)')).toBeDisabled()
    } finally { await agent.close(); server.close() }
  })

  test('a rejected palm cannot finish a pen; erasing preserves concurrent ink and undoes only the local cut', async () => {
    const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
    const agent = await launchAgentApp(await listen(server), { language: 'zh' })
    try {
      const { win } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
      await win.locator('[data-pi-slot="ai-canvas-panel"]').getByRole('button', { name: '新建画板' }).click()
      const stage = win.locator('[data-board-stage]').first()
      const tool = (name: string) => win.locator('[data-canvas-hud="true"]').getByRole('button', { name, exact: true })
      await tool('画笔 (P)').click()
      await tool('画笔 (P)').click()
      const box = (await stage.boundingBox())!
      const cdp = await win.context().newCDPSession(win)
      const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number) => cdp.send('Input.dispatchMouseEvent', {
        type, pointerType: 'pen', button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
        force: 0.53, x: box.x + x, y: box.y + 115,
      })
      const palm = async (end: 'pointerup' | 'pointercancel', width = 46, pointerId = 981) => {
        const event = { pointerType: 'touch', pointerId, width, height: 44, clientX: box.x + 80, clientY: box.y + 80 }
        await stage.dispatchEvent('pointerdown', event)
        await stage.dispatchEvent(end, event)
      }
      const undo = tool('撤销 (Ctrl+Z)')
      await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom('pointerup' as const, 'pointercancel' as const),
        { minLength: 1, maxLength: 4 }), fc.integer({ min: 31, max: 90 }), async (ends, width) => {
        await pen('mousePressed', 100)
        await pen('mouseMoved', 150)
        for (const [i, end] of ends.entries()) await palm(end, width, 981 + i)
        const early = await boardInk(win)
        await pen('mouseMoved', 235)
        await pen('mouseReleased', 245)
        await expect.poll(async () => (await boardInk(win)).length).toBe(1)
        const [stroke] = await boardInk(win)
        await undo.click()
        await expect.poll(() => boardInk(win)).toEqual([])
        expect(early).toEqual([])
        expect(stroke.points.at(-1)![0] - stroke.points[0][0]).toBeGreaterThan(95)
      }), { seed: 0x5702, numRuns: 10, examples: [[['pointerup'], 46], [['pointercancel'], 46]] })
      await boardInk(win, { id: 'original', y: 150 })
      await tool('橡皮 (E)').click()
      for (const mode of ['整笔擦', '局部擦']) {
        await tool('橡皮 (E)').click()
        await tool(mode).click()
        await tool('橡皮 (E)').click()
        const prior = await boardInk(win)
        await win.mouse.move(box.x + 182, box.y + 154)
        await win.mouse.down()
        await palm(mode === '整笔擦' ? 'pointercancel' : 'pointerup')
        await win.mouse.move(box.x + 182, box.y + 202, { steps: 4 })
        await boardInk(win, { id: mode, y: 310 })
        await win.mouse.up()
        await expect(undo).toBeEnabled({ timeout: 4000 })
        const next = await boardInk(win)
        // Fragment IDs are opaque. Check the original endpoints, open cut and paint order instead.
        const parts = mode === '整笔擦' ? 0 : 2
        expect(next.slice(parts).map(s => s.id)).toEqual([...prior.slice(1).map(s => s.id), mode])
        expect(next.slice(parts, -1)).toEqual(prior.slice(1))
        expect(next.at(-1)!.points).toEqual([[65, 310, 0.5], [305, 310, 0.5]])
        if (parts) {
          const [left, right] = next
          expect(new Set(next.map(s => s.id)).size).toBe(next.length)
          expect(left.points[0]).toEqual(prior[0].points[0])
          expect(right.points.at(-1)).toEqual(prior[0].points.at(-1))
          expect(left.points.at(-1)![0]).toBeLessThan(150)
          expect(right.points[0][0]).toBeGreaterThan(150)
        }
        await undo.click()
        await expect(undo).toBeDisabled()
        expect.soft((await boardInk(win)).map(s => s.id)).toEqual([...prior.map(s => s.id), mode])
      }
      // A toast can fire after the clear has been confirmed and a peer has already drawn again.
      const original = await boardInk(win)
      await tool('橡皮 (E)').click()
      await tool('清除手写 (3)').click()
      await expect.poll(() => boardInk(win)).toEqual([])
      await boardInk(win, { id: 'late', y: 366 })
      const peerOnly = await boardInk(win)
      expect(peerOnly.map(s => s.id)).toEqual(['late'])
      await win.locator('[data-sonner-toast]').getByRole('button', { name: '撤销', exact: true }).click({ timeout: 3500 })
      const redo = tool('重做 (Ctrl+Shift+Z)')
      await expect(redo).toBeEnabled()
      expect.soft((await boardInk(win)).map(s => s.id)).toEqual([...original.map(s => s.id), 'late'])
      await redo.click()
      await expect(redo).toBeDisabled()
      expect(await boardInk(win)).toEqual(peerOnly)
    } finally { await agent.close(); server.close() }
  })

  test('X1: deleting, dragging and undoing pages is one transaction per gesture', async () => {
    const server = startScriptedModel(() => { throw new Error('Unexpected model request') }, [])
    const agent = await launchAgentApp(await listen(server), { language: 'zh' })
    try {
      const { win } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.waitForTimeout(700)
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
      await win.locator('[data-pi-slot="ai-canvas-panel"]').getByRole('button', { name: '新建画板' }).click()
      await win.locator('[data-board-stage]').first().waitFor()
      const pages = (create: boolean) => win.evaluate(async create => {
        const api = (window as typeof window & { piDesktop: { invoke(channel: string, input: unknown): Promise<{
          activeSurfaceId: string; surfaces: { id: string; payload: CanvasBoardPayload }[]
        }> } }).piDesktop
        const state = await api.invoke('ipc:canvas.hub.hydrate', {})
        const boardId = state.activeSurfaceId
        if (create) await api.invoke('ipc:canvas.hub.patch', { boardId, patch: {
          upsertPages: [{ id: 'sheet', index: 0, x: 36, y: 120, w: 300, h: 200 }],
        } })
        return state.surfaces.find(s => s.id === boardId)?.payload.pages ?? []
      }, create)
      await pages(true)
      const sheet = win.locator('[data-board-page-id="sheet"]')
      await sheet.waitFor()
      const original = await pages(false)
      const undo = win.getByRole('button', { name: '撤销 (Ctrl+Z)' })
      const redo = win.getByRole('button', { name: '重做 (Ctrl+Shift+Z)' })
      await win.getByRole('button', { name: '删除 P1' }).click()
      await expect(sheet).toHaveCount(0)
      await expect.poll(() => pages(false)).toEqual([])
      await undo.click()
      await expect(sheet).toHaveCount(1)
      await expect.poll(() => pages(false)).toEqual(original)
      await redo.click()
      await expect(sheet).toHaveCount(0)
      await expect.poll(() => pages(false)).toEqual([])
      await undo.click()
      const header = (await sheet.locator('div').first().boundingBox())!
      await win.mouse.move(header.x + 10, header.y + 9)
      await win.mouse.down()
      await win.mouse.move(header.x + 32, header.y + 22, { steps: 4 })
      await boardInk(win, { id: 'peer', y: 408 })
      await win.mouse.move(header.x + 55, header.y + 35, { steps: 4 })
      await win.mouse.up()
      await expect.poll(() => pages(false)).not.toEqual(original)
      await undo.click()
      await expect.poll(() => pages(false)).toEqual(original)
      expect((await boardInk(win)).map(s => s.id)).toEqual(['peer'])
      await expect(undo).toBeDisabled()
    } finally { await agent.close(); server.close() }
  })

  test('draws pressure strokes, switches backgrounds, erases & clears with undo, lassos & moves strokes, sends current page to AI, saves visible .canvas.json, and pops out / pins / recalls native window', async () => {
    const seen: Seen[] = []
    const server = startScriptedModel((_firstUser, _tools, lastUser) => {
      if (lastUser.includes('批改') || lastUser.includes('空间画板')) {
        return { text: 'CANVAS_AI_GRADING_RECEIVED_OK' }
      }
      return { text: 'OK' }
    }, seen)
    const modelPort = await listen(server)
    const agent = await launchAgentApp(modelPort, { language: 'zh' })

    try {
      const { win, app, project: workspaceDir } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.waitForTimeout(700)

      // Open Canvas right dock tab & create a new Spatial Board
      const canvasTab = win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true })
      await expect(canvasTab).toBeVisible({ timeout: 15_000 })
      await canvasTab.click()
      const canvasPanel = win.locator('[data-pi-slot="ai-canvas-panel"]')
      await expect(canvasPanel).toBeVisible({ timeout: 10_000 })
      await canvasPanel.getByRole('button', { name: '新建画板' }).click()

      const stage = win.locator('[data-board-stage]').first()
      await expect(stage).toBeVisible({ timeout: 10_000 })
      // Default background pattern stays `dots` and tone stays `default`
      await expect(stage).toHaveAttribute('data-board-pattern', 'dots')
      await expect(stage).toHaveAttribute('data-board-tone', 'default')

      // 1) Add an exam-style Note card
      const hud = canvasPanel.locator('[data-canvas-hud="true"]')
      const more = hud.getByRole('button', { name: '插入与工具' })
      await more.click()
      await hud.getByRole('button', { name: '便签', exact: true }).click()
      const noteCard = win.locator('[data-board-node-id]').first()
      await expect(noteCard).toBeVisible({ timeout: 5_000 })

      // 2) Switch background pattern manually to engineering grid & paper tone
      await more.click()
      await hud.getByRole('button', { name: '背景与导出' }).click()
      await hud.getByRole('button', { name: '方格', exact: true }).click()
      await win.getByRole('button', { name: '暖白稿纸' }).click()
      await expect(stage).toHaveAttribute('data-board-pattern', 'grid')
      await expect(stage).toHaveAttribute('data-board-tone', 'paper')
      await win.keyboard.press('Escape')

      // 3) Activate Pen tool (P) and draw two strokes directly across the canvas & over the card
      const pen = hud.getByRole('button', { name: '画笔 (P)' })
      await pen.click()
      await pen.click() // close brush settings, keep the pen active
      await expect(pen).toHaveAttribute('aria-pressed', 'true')
      const stageBox = (await stage.boundingBox())!
      const sx = stageBox.x + 120
      const sy = stageBox.y + 120

      await win.mouse.move(sx, sy)
      await win.mouse.down()
      await win.mouse.move(sx + 80, sy + 20, { steps: 6 })
      await win.mouse.move(sx + 140, sy + 60, { steps: 6 })
      await win.mouse.up()

      await win.mouse.move(sx + 20, sy + 90)
      await win.mouse.down()
      await win.mouse.move(sx + 120, sy + 110, { steps: 6 })
      await win.mouse.up()

      // Autosave is scoped to the session vault, never the user's project. The first
      // send moves the board from the draft scope into the new session's directory.
      const vault = path.join(agent.home, '.pi', 'desktop', 'canvas-sessions')
      const readBoard = (bound = false) => {
        const catalog = path.join(agent.home, '.pi', 'desktop', 'canvases', 'library-v2.json')
        if (!fs.existsSync(catalog)) return undefined
        const index: { items: { sessionFile: string | null; versions: { filePath: string }[] }[] } =
          JSON.parse(fs.readFileSync(catalog, 'utf8'))
        const item = index.items[0]
        if (!item || (bound && (!item.sessionFile || item.sessionFile.startsWith('draft:')))) return undefined
        const file = item.versions.at(-1)?.filePath
        if (!file || !fs.existsSync(file)) return undefined
        expect(path.resolve(file).startsWith(vault + path.sep)).toBe(true)
        return JSON.parse(fs.readFileSync(file, 'utf8'))
      }
      await expect.poll(() => readBoard()?.payload.strokes.length, { timeout: 6000 }).toBe(2)
      expect(fs.existsSync(path.join(workspaceDir, '.pi-canvas'))).toBe(false)
      const docJson = readBoard()
      expect(docJson.version).toBe(1)
      expect(docJson.payload.strokes.length).toBe(2)
      expect(docJson.payload.background).toEqual({ pattern: 'grid', tone: 'paper' })

      // 4) Lasso tool (L): circle around the first stroke and drag it to a new position
      await win.getByRole('button', { name: '套索 (L)' }).click()
      await win.mouse.move(sx - 25, sy - 25)
      await win.mouse.down()
      await win.mouse.move(sx + 170, sy - 25, { steps: 5 })
      await win.mouse.move(sx + 170, sy + 80, { steps: 5 })
      await win.mouse.move(sx - 25, sy + 80, { steps: 5 })
      await win.mouse.move(sx - 25, sy - 25, { steps: 5 })
      await win.mouse.up()

      const lassoBox = win.locator('[data-lasso-box="true"]').first()
      await expect(lassoBox).toBeVisible({ timeout: 5_000 })
      const lassoBefore = (await lassoBox.boundingBox())!
      await win.mouse.move(lassoBefore.x + lassoBefore.width / 2, lassoBefore.y + lassoBefore.height / 2)
      await win.mouse.down()
      await win.mouse.move(lassoBefore.x + lassoBefore.width / 2 + 50, lassoBefore.y + lassoBefore.height / 2 + 35, {
        steps: 6,
      })
      await win.mouse.up()
      const lassoAfter = (await lassoBox.boundingBox())!
      expect(lassoAfter.x - lassoBefore.x).toBeGreaterThanOrEqual(30)

      // 5) Eraser tool (E): Clear user strokes & verify Undo restores them cleanly
      const eraser = hud.getByRole('button', { name: '橡皮 (E)' })
      await eraser.click()
      await eraser.click()
      await hud.getByRole('button', { name: '清除手写 (2)' }).click()
      await expect.poll(() => readBoard()?.payload.strokes.length, { timeout: 6000 }).toBe(0)

      // Undo restores the 2 strokes!
      await win.getByRole('button', { name: '撤销 (Ctrl+Z)' }).click()
      await expect.poll(() => readBoard()?.payload.strokes.length, { timeout: 6000 }).toBe(2)

      // 6) Ask about this view without switching away from the board.
      await more.click()
      await hud.getByRole('button', { name: '提问', exact: true }).click()
      const aiBar = win.locator('[data-canvas-ai-bar="true"]')
      await expect(aiBar).toBeVisible({ timeout: 5_000 })
      const draft = aiBar.getByRole('textbox')
      await draft.fill('保留画板草稿')
      await win.getByTestId('right-dock-open-tab-btn').click()
      const picker = win.locator('[data-pi-slot="right-dock-launchpad"]')
      await expect(picker).toBeVisible()
      await win.keyboard.press('Escape')
      await expect(picker).toBeHidden()
      await expect(draft).toHaveValue('保留画板草稿')
      await aiBar.getByRole('button', { name: '检查推导' }).click()

      // Wait for AI reply without leaving canvas page (status overlay shows AI reply)
      await expect
        .poll(() => seen.some((r) => r.messages.some((m) => m.text.includes('[空间画板'))), {
          timeout: 20_000,
        })
        .toBe(true)

      // 6b) Expand note card `[⤢]` to fill the stage, draw a card-attached stroke, and collapse `[⤡ 缩回画板]`
      await win.getByRole('button', { name: '选择工具 (V)' }).click()
      await noteCard.hover()
      await noteCard.getByRole('button', { name: /展开/ }).click()
      const expandedStage = win.locator('[data-expanded-card-stage]')
      await expect(expandedStage).toBeVisible({ timeout: 5_000 })

      // The card on the board is still mounted. It must not steal focus from the expanded editor.
      const body = expandedStage.locator('[data-board-note-body]')
      await body.dblclick()
      const editor = expandedStage.locator('[data-board-note-editor]')
      await expect(editor).toBeFocused()
      await expect(stage.locator('[data-board-note-editor]')).toHaveCount(1)
      await win.keyboard.insertText('x² + y² = 25')
      await expect(editor).toHaveValue('x² + y² = 25')
      await editor.press('Control+Enter')
      await expect(body).toHaveText('x² + y² = 25')

      // Draw a stroke directly on the expanded card -> stored on `node.strokes` (0..1000 normalized)
      await pen.click()
      await pen.click()
      const expBox = (await expandedStage.boundingBox())!
      await win.mouse.move(expBox.x + 90, expBox.y + 90)
      await win.mouse.down()
      await win.mouse.move(expBox.x + 210, expBox.y + 130, { steps: 6 })
      await win.mouse.up()
      await expect(expandedStage).toContainText('卡片批注 1 笔', { timeout: 5_000 })

      // Collapse back to free spatial board -> card-attached stroke persists in `.canvas.json`!
      await win.getByRole('button', { name: '返回画板' }).click()
      await expect(expandedStage).toBeHidden({ timeout: 5_000 })
      await expect.poll(() => readBoard(true)?.payload.nodes[0]?.strokes?.length, { timeout: 6000 }).toBe(1)
      expect(readBoard(true)?.id).toBe(docJson.id)
      expect(readBoard(true)?.payload.nodes[0]?.markdown).toBe('x² + y² = 25')

      // 6c) Click `+` in tab header to open a 2nd independent Canvas board tab
      await canvasPanel.getByRole('button', { name: '新建画板' }).click()
      await expect(win.locator('[data-pi-slot="ai-canvas-tabs"] [role="tab"]')).toHaveCount(2)

      // 7) Pop out into native independent BrowserWindow (Single Active Host), toggle Always-on-Top, then dock back
      await win.getByRole('button', { name: '弹出独立窗口' }).click()
      await expect(win.locator('[data-canvas-popout-placeholder="true"]')).toBeVisible({ timeout: 10_000 })

      // Wait for the detached native window to mount
      await expect
        .poll(() => app.windows().length, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(2)
      const popoutWin = app.windows().find((w) => w !== win)!
      await expect(popoutWin.locator('[data-canvas-popout-window="true"]')).toBeVisible({ timeout: 15_000 })
      await expect(popoutWin.locator('[data-board-stage]')).toBeVisible({ timeout: 15_000 })

      // Toggle Always-on-Top pin inside detached window
      const pinBtn = popoutWin.getByRole('button', { name: '置顶', exact: true })
      await pinBtn.click()
      await expect(popoutWin.getByRole('button', { name: '已置顶', exact: true })).toBeVisible({ timeout: 5_000 })

      // Recall back to main window -> detached window closes and main canvas resumes seamlessly
      await popoutWin.getByRole('button', { name: '召回主窗口' }).click()
      await expect(win.locator('[data-canvas-popout-placeholder="true"]')).toBeHidden({ timeout: 10_000 })
      await expect(win.locator('[data-board-stage]').first()).toBeVisible({ timeout: 10_000 })
    } finally {
      await agent.close()
      server.close()
    }
  })
})
