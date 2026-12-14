import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type AgentApp, type Seen } from './helpers/scripted-agent'

const blender = process.env.PI_TEST_BLENDER
const native = process.platform === 'win32' && process.env.PI_TEST_BLENDER_LIVE === '1'
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.setTimeout(100_000)

function projectArgs(agent: AgentApp) {
  const { home, project } = agent
  const file = join(project, 'assembly.pi-review')
  const args = ['--factory-startup', '--disable-autoexec', '-noaudio', '--python-exit-code', '1',
    '--python', resolve('e2e/helpers/blender-scene.py'), '--python', resolve('scripts/blender-review.py'), '--', '-o', file]
  const env = { ...process.env, TEMP: home, TMP: home, BLENDER_USER_RESOURCES: join(home, 'usr'), BLENDER_USER_CONFIG: join(home, 'config') }
  return { args, env, file }
}

async function open(agent: AgentApp, file: string) {
  const { app, win } = agent
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog
  }, file)
  await win.getByRole('button', { name: 'demo', exact: true }).click()
  await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true }).click()
  await win.locator('[data-open-review-file]').click()
  await expect(win.locator('[data-review-live]')).toHaveAttribute('data-review-live', 'stopped', { timeout: 12000 })
  await expect(win.locator('[data-review-view="Scene"]')).toHaveAttribute('data-review-status', 'ready', { timeout: 12000 })
}

test('canvas_present can place a Blender selector but cannot start or read it', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel((_first, tools) => {
    if (!tools.length) return { tool: { name: 'canvas_present', args: {
      id: 'modeling', title: 'Modeling', kind: 'board', payload: { reviewWindow: 'blender' },
    } } }
    if (tools.length === 1) return { tool: { name: 'canvas_read', args: { id: 'modeling', includeScreenshot: true } } }
    return { text: 'Window ready for selection' }
  }, seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win } = agent
    await win.getByRole('button', { name: 'demo', exact: true }).click()
    await win.locator('[data-composer-tools]').click()
    await win.getByRole('switch', { name: 'AI 画布投射' }).click()
    await win.keyboard.press('Escape')
    await agent.send('Prepare a live Blender view')
    await expect.poll(() => seen.at(-1)?.toolResults, { timeout: 20000 }).toBe(2)
    expect(seen.at(-1)?.toolTexts[0]).toContain('"nodeCount":1')
    expect(seen.at(-1)?.toolTexts[1]).toMatch(/"surfaces":\s*\[\]/)
    expect(seen.at(-1)?.toolTexts[1]).not.toMatch(/\[image\]|review-Blender|ntHandle/)
    const live = win.locator('[data-review-live]')
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    await expect(live.locator('canvas[id], [data-review-quote], [data-review-stop]')).toHaveCount(0)
  } finally { await agent.close(); server.close() }
})

test('Blender GLB: two objects sharing one mesh stay distinct through isolate, raycast and explicit quote', async () => {
  test.skip(!blender, 'Set PI_TEST_BLENDER to Blender executable')
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'Reviewed assembly' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    const { win, project } = agent
    const { args, env, file } = projectArgs(agent)
    execFileSync(blender!, ['--background', ...args], { env, cwd: project, timeout: 30000 })
    const data = readFileSync(file, 'utf8').split('\n')[1]
    const views: { glb?: string }[] = JSON.parse(data)
    const glb = Buffer.from(views[1].glb!, 'base64')
    const meta: { images: unknown } = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
    expect(meta.images).toEqual([expect.objectContaining({ mimeType: 'image/png', bufferView: expect.any(Number) })])
    expect(glb.includes('not exported')).toBe(false)
    await open(agent, file)
    const scene = win.locator('[data-review-view="Scene"]')
    const model = scene.locator('[data-review-model]')
    const rows = win.locator('[data-review-row]')
    await expect(rows).toHaveCount(3)
    await expect(win.locator('[data-review-view="Objects"] th')).toHaveText(['对象', '类型', '数据块', '父对象', '材质', '节点'])
    const keys = new Set<string>()
    const initial = await model.screenshot()
    for (const name of ['Output A', 'Output.A']) {
      const row = rows.filter({ has: win.getByText(name, { exact: true }) })
      await row.click()
      await expect(row).toHaveAttribute('aria-selected', 'true')
      const key = (await scene.getAttribute('data-review-selection'))!
      expect(key).toMatch(/^node:\d+$/)
      keys.add(key)
      await expect.poll(async () => !(await model.screenshot()).equals(initial)).toBe(true)
      await scene.getByRole('button', { name: '隔离选中零件' }).click()
      await scene.getByRole('button', { name: '在未锁定的视图中定位' }).click()
      // The parent scales X by 1.2 and Z by .9. Stale identity matrices focus at (0,0,0).
      await expect.poll(async () => {
        const camera: number[] = JSON.parse((await scene.getAttribute('data-review-pose'))!).camera ?? []
        return camera.slice(3).map(v => Math.round(v * 1000) || 0)
      }).toEqual([name === 'Output A' ? 336 : -336, 0, 531])
      await scene.getByRole('button', { name: '取消选中' }).click()
      await expect(row).toHaveAttribute('aria-selected', 'false')
      await model.click()
      await expect(row).toHaveAttribute('aria-selected', 'true')
      await expect(scene).toHaveAttribute('data-review-selection', key)
      await scene.getByRole('button', { name: '完整视图' }).click()
    }
    expect(keys.size).toBe(2)
    expect(seen).toHaveLength(0)
    await win.getByRole('button', { name: '展开 Scene' }).click()
    await expect(scene).toHaveAttribute('data-review-status', 'ready')
    const input = win.locator('[data-pi-slot="composer-input"]')
    const selected = await scene.getAttribute('data-review-selection')
    expect(selected).toMatch(/^node:\d+$/)
    await input.pressSequentially('Check selected sleeve ')
    await scene.locator('[data-review-quote]').click()
    await expect(input.locator('[data-pi-slot="reference-chip"]')).toHaveCount(1)
    expect(seen).toHaveLength(0)
    await input.press('Enter')
    await expect(win.getByText('Reviewed assembly', { exact: true })).toBeVisible()
    expect(seen[0].firstUser).toContain('Output.A')
    expect(seen[0].firstUser).toContain('Sleeve')
    expect(seen[0].firstUser).toContain('Drive Housing')
    expect(seen[0].firstUser).toContain('Steel')
    expect(seen[0].firstUser).toContain(selected)
    expect(seen[0].firstUser).not.toMatch(/Output A|pi-review|not exported|ntHandle/)
  } finally { await agent.close(); server.close() }
})

test('Blender WGC: opt-in menu, moving pixels, bounded leases, stop, restart and source exit', async () => {
  test.skip(!blender || !native, 'Opt-in Windows interactive desktop required')
  const seen: Seen[] = []
  const server = startScriptedModel(() => ({ text: 'Note received' }), seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  const { win, app, project, home } = agent
  const { args, env, file } = projectArgs(agent)
  const child = spawn(blender!, ['-p', '760', '80', '1100', '760', ...args], { cwd: project, env, stdio: 'ignore' })
  const exit = new Promise(resolveExit => child.once('exit', resolveExit))
  const stop = () => writeFileSync(join(project, 'stop'), '')
  try {
    await expect.poll(() => child.exitCode === null ? existsSync(file) : child.exitCode, { timeout: 8500 }).toBe(true)
    await open(agent, file)
    // Drive the real native menu item for this unique project only, never select by index.
    const stats = await app.evaluateHandle(({ Menu, sharedTexture }, title) => {
      const record = { menu: 0, cancel: false, frames: 0, released: 0, leases: 0, first: 0, last: 0, gaps: [] as number[] }
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function(options) {
        const target = this.items.find(item => item.label.includes(title))
        // A real popup can dismiss on focus changes before a delayed synthetic click.
        // Act at the show event and defer only closing the native popup.
        if (target) this.once('menu-will-show', () => {
          record.menu++
          if (!record.cancel) target.click()
          setImmediate(() => this.closePopup(options?.window))
        })
        popup.call(this, options)
      }
      const receive = sharedTexture.importSharedTexture.bind(sharedTexture)
      sharedTexture.importSharedTexture = options => {
        const result = receive({ ...options, allReferencesReleased: () => {
          record.released++
          options.allReferencesReleased?.()
        } })
        record.frames++
        record.leases = Math.max(record.leases, record.frames - record.released)
        const now = performance.now()
        if (record.last) record.gaps.push(now - record.last)
        record.first ||= now
        record.last = now
        return result
      }
      return record
    }, basename(home) + '.blend')
    const live = win.locator('[data-review-live]')
    const start = async () => {
      await live.locator('[data-review-choose]').click()
      await expect(live).toHaveAttribute('data-review-live', 'live', { timeout: 12000 })
      await expect(live.locator('[data-review-quote]')).toHaveCount(0)
    }
    const empty = async () => {
      await expect.poll(() => stats.evaluate(r => r.frames - r.released)).toBe(0)
      // Equal counts alone also hold for an active stream between two frames.
      const frames = await stats.evaluate(r => r.frames)
      await win.evaluate(async () => {
        for (let i = 0; i < 8; i++) await new Promise(resolve => requestAnimationFrame(resolve))
      })
      expect(await stats.evaluate(r => [r.frames, r.released])).toEqual([frames, frames])
    }
    expect(await stats.evaluate(r => r.frames)).toBe(0)
    await start()
    const pixels = await live.locator('canvas').evaluate(async el => {
      if (!(el instanceof HTMLCanvasElement)) throw new Error('missing live canvas')
      const c = document.createElement('canvas')
      c.width = 140; c.height = 96
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      const values = new Set<number>()
      for (let i = 0; i < 12; i++) {
        await new Promise(resolve => setTimeout(resolve, 200))
        if (!el.isConnected || !el.width || !el.height) {
          const state = document.querySelector<HTMLElement>('[data-review-live]')?.dataset.reviewLive
          throw new Error(
            `WGC sample ${i}: ${el.width}x${el.height}, attached=${el.isConnected}, state=${state}, visibility=${document.visibilityState}`
          )
        }
        ctx.drawImage(el, 0, 0, c.width, c.height)
        values.add(ctx.getImageData(0, 0, c.width, c.height).data.reduce((n, v) => (n * 31 + v) >>> 0, 0))
      }
      return values.size
    })
    expect(pixels).toBeGreaterThan(5)
    await live.locator('[data-review-stop]').click()
    await empty()
    const { gaps, ...result } = await stats.jsonValue()
    expect(result.frames).toBeGreaterThan(30)
    expect(result.leases).toBeLessThanOrEqual(3)
    expect(result.menu).toBe(1)
    console.log('Blender WGC', { ...result, pixels, fps: 1000 * (result.frames - 1) / (result.last - result.first),
      p95Ms: gaps.sort((a, b) => a - b)[Math.ceil(gaps.length * .95) - 1] })
    await expect(live.locator('canvas')).toHaveAttribute('width', '0')
    await start()
    await win.getByRole('button', { name: '展开 Scene' }).click()
    await expect(live).toHaveCount(0)
    await empty()
    await win.getByRole('button', { name: '返回画板' }).click()
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    const options = win.getByRole('button', { name: '画布选项', exact: true })
    // The direct entry needs no exported file. Cancel must not implicitly choose the only candidate.
    await options.click()
    await win.locator('[data-open-blender]').click()
    await expect(win.locator('[data-review-view="Scene"]')).toHaveCount(0)
    await expect(live.locator('[data-review-choose]')).toBeVisible()
    const beforeCancel = await stats.evaluate(r => { r.cancel = true; return r.frames })
    await live.locator('[data-review-choose]').click()
    await expect.poll(() => stats.evaluate(r => r.menu)).toBe(3)
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    expect(await stats.evaluate(r => { r.cancel = false; return r.frames })).toBe(beforeCancel)
    await start()
    const rail = win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true })
    await rail.click()
    await expect(live).toBeHidden()
    await empty()
    await rail.click()
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    await start()
    await win.getByRole('button', { name: '关闭 Blender', exact: true }).click()
    await expect(win.locator('[data-review-view="Scene"]')).toHaveAttribute('data-review-status', 'ready')
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    await empty()
    expect(seen).toHaveLength(0)
    // A normal turn must not attach live pixels. Draft promotion preserves the
    // board, not the lease; pins must not keep it streaming into a new session.
    await start()
    await agent.send('Project note without attachments')
    await expect(win.getByText('Note received', { exact: true })).toBeVisible()
    expect(seen[0].firstUser).toContain('Project note without attachments')
    expect(seen[0].firstUser).not.toMatch(/\[image\]|pi-review|ntHandle|review-Blender/)
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    await empty()
    await options.click()
    await win.getByRole('menuitem', { name: '置顶 assembly', exact: true }).click()
    await options.click()
    await expect(win.getByRole('menuitem', { name: '取消置顶 assembly', exact: true })).toBeVisible()
    await options.click()
    await start()
    await agent.newSession()
    await expect(live).toHaveCount(0)
    await empty()
    if (!await options.isVisible()) await rail.click()
    await options.click()
    await win.locator('[data-open-blender]').click()
    await start()
    stop()
    await expect.poll(() => child.exitCode).toBe(0)
    await expect(live).toHaveAttribute('data-review-live', 'closed', { timeout: 9000 })
    await empty()
    expect(seen).toHaveLength(1)
    const total = await stats.evaluate(({ frames, released, leases }) => ({ frames, released, leases }))
    expect(total.leases).toBeLessThanOrEqual(3)
    console.log('Blender WGC lifecycle', total)
  } finally {
    stop()
    if (child.exitCode === null) {
      await Promise.race([exit, new Promise(resolveExit => setTimeout(resolveExit, 3000))])
      if (child.exitCode === null) child.kill()
    }
    await agent.close(); server.close()
  }
})
