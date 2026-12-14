import { test, expect } from '@playwright/test'
import type { CanvasEvent } from '../packages/shared/canvas-types'
import { spawn } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type AgentApp, type Seen } from './helpers/scripted-agent'

type WorkspaceWindow = typeof window & {
  piDesktop: {
    onCanvasEvent(callback: (event: CanvasEvent) => void): () => void
    onCloseRequested(callback: () => void): () => void
    invoke(channel: 'ipc:window:close-decision', input: { action: 'now' }): Promise<unknown>
  }
}

const player = process.env.PI_TEST_MPV
const extension = process.env.PI_TEST_BACKGROUND
const args = ['--no-config', '--no-terminal', '--no-audio', '--vo=gpu', '--gpu-api=d3d11', '--no-input-default-bindings', '--geometry=480x320+960+80', 'av://lavfi:testsrc=size=480x320:rate=30']
const present = { name: 'canvas_present', args: { id: 'work', title: 'Preview', kind: 'board', payload: { reviewWindow: 'app', taskApp: 'mpv.exe' } } }
const skill = 'Canvas workspace — autonomous presentation'
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

function setupJob() {
  const home = mkdtempSync(join(tmpdir(), 'pi-app-window-'))
  const extensions = join(home, '.pi', 'agent', 'extensions')
  mkdirSync(extensions, { recursive: true })
  cpSync(join(extension!, 'src'), join(extensions, 'pi-background-terminal'), { recursive: true })
  const work = join(home, 'code', 'demo')
  mkdirSync(work, { recursive: true })
  return { home, work }
}

function gate() {
  let open!: () => void
  const waitFor = new Promise<void>(resolve => { open = resolve })
  return { waitFor, open }
}

async function finishJob(agent: AgentApp) {
  writeFileSync(join(agent.project, 'stop-test'), '')
  await agent.close()
  await expect.poll(async () => {
    try { await rm(agent.home, { recursive: true, force: true }); return true } catch { return false }
  }, { timeout: 17000 }).toBe(true)
}

async function enable(agent: AgentApp, auto: boolean) {
  const { win } = agent
  // A failed assertion can leave a turn waiting on a gate. Still close our isolated app.
  if (auto) await win.evaluate(() => {
    const { piDesktop } = window as WorkspaceWindow
    piDesktop.onCloseRequested(() => { void piDesktop.invoke('ipc:window:close-decision', { action: 'now' }) })
  })
  await win.getByRole('button', { name: 'demo', exact: true }).click()
  await win.locator('[data-composer-tools]').click()
  await win.getByRole('switch', { name: 'AI 画布投射' }).click()
  const mode = win.getByRole('switch', { name: '自主投射任务窗口' })
  if (process.platform === 'win32') await expect(mode).toHaveAttribute('aria-checked', 'false')
  if (auto) await mode.click()
  await win.keyboard.press('Escape')
}

test('a task hint alone gives no permission, no automatic skill and no window inventory', async () => {
  const seen: Seen[] = []
  const server = startScriptedModel((_first, tools) => !tools.length ? { tool: present } : tools.length === 1 ?
    { tool: { name: 'canvas_read', args: { id: 'work', includeScreenshot: true } } } : { text: 'Placed' }, seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  try {
    await enable(agent, false)
    await agent.send('Prepare a local view')
    await expect.poll(() => seen.at(-1)?.toolResults).toBe(2)
    expect(JSON.stringify(seen)).not.toContain(skill)
    expect(seen.at(-1)?.toolTexts[0]).toContain('"nodeCount":1')
    expect(seen.at(-1)?.toolTexts[1]).toMatch(/"surfaces":\s*\[\]/)
    expect(seen.at(-1)?.toolTexts.join(' ')).not.toMatch(/\[image\]|taskApp|mpv\.exe|ntHandle|review-Window/)
    const live = agent.win.locator('[data-review-live]')
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    await expect(live.locator('canvas[id], [data-review-stop]')).toHaveCount(0)
  } finally { await agent.close(); server.close() }
})

test('Native EDA: a verified export opens without a projection or a selection prompt', async () => {
  const dir = process.env.PI_TEST_REVIEW_DIR
  test.skip(!dir, 'Needs isolated KiCad and LCEDA exports')
  const seen: Seen[] = []
  const server = startScriptedModel((_first, tools) => {
    if (tools.length === 2) return { text: 'Reviewed' }
    const id = tools.length ? 'lceda' : 'kicad'
    return { tool: { name: 'canvas_present', args: { id, title: id, kind: 'board', payload: { reviewFile: id + '.pi-review' } } } }
  }, seen)
  const agent = await launchAgentApp(await listen(server), { language: 'zh' })
  const { win } = agent
  try {
    for (const name of ['kicad.pi-review', 'lceda.pi-review']) copyFileSync(join(dir!, name), join(agent.project, name))
    await enable(agent, process.platform === 'win32')
    await agent.send('Review both boards')
    await expect.poll(() => seen.at(-1)?.toolResults).toBe(2)
    expect(seen[2].toolTexts[0]).toContain('"nodeCount":3')
    expect(seen[2].toolTexts[1]).toContain('"nodeCount":2')
    for (const id of ['lceda', 'kicad']) {
      const tab = win.getByRole('tab', { name: id, exact: true })
      if (id === 'kicad') await tab.click({ timeout: 4000 })
      await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 4000 })
      await expect(win.locator('[data-review-status="ready"]')).toHaveCount(id === 'kicad' ? 3 : 2, { timeout: 5000 })
      await expect(win.locator('[data-review-live], [data-review-choose]')).toHaveCount(0)
      await win.locator('[data-review-row]').first().click()
      await expect(win.locator('[data-review-view="board"]')).not.toHaveAttribute('data-review-selection', '')
    }
  } finally { await agent.close(); server.close() }
})

function startPlayer(work: string, label: string) {
  const script = label + '.lua'
  writeFileSync(join(work, script),
    'mp.register_event("playback-restart", function() local f=io.open("' + label + '.ready", "w"); f:close() end)\n' +
    'mp.add_periodic_timer(0.2, function() local f=io.open("stop-test", "r"); if f then f:close(); mp.command("quit") end end)')
  return [player!, '--title=' + label + '-' + basename(join(work, '../..')), '--frames=900', '--script=' + script, ...args]
    .map(s => "'" + s.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'").join(' ')
}

test('Windows: two eligible task windows fall back to a local choice without importing a frame', async () => {
  test.skip(process.platform !== 'win32' || !player || !extension, 'Needs interactive Windows, mpv and pi-background-terminal')
  const { home, work } = setupJob()
  const seen: Seen[] = []
  const ready = gate(), finish = gate()
  const command = [startPlayer(work, 'first'), startPlayer(work, 'second'), 'wait'].join(' & ')
  const server = startScriptedModel((_first, tools) => {
    if (!tools.length) return { tool: { name: 'background_run', args: { command, timeout: 40 } } }
    if (tools.length === 1) return { tool: present, waitFor: ready.waitFor }
    return { text: 'Done', waitFor: finish.waitFor }
  }, seen)
  const agent = await launchAgentApp(await listen(server), { home, language: 'zh', keepHome: true })
  const { win, app } = agent
  try {
    const stats = await app.evaluateHandle(({ sharedTexture, Menu }) => {
      const r = { frames: 0, menu: 0 }
      const receive = sharedTexture.importSharedTexture.bind(sharedTexture)
      sharedTexture.importSharedTexture = options => { r.frames++; return receive(options) }
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function(options) { r.menu++; popup.call(this, options) }
      return r
    })
    await enable(agent, true)
    await agent.send('Show the task output')
    await expect.poll(() => ['first', 'second'].every(k => existsSync(join(work, k + '.ready'))), { timeout: 9000 }).toBe(true)
    ready.open()
    const live = win.locator('[data-review-live]')
    await expect(live).toHaveAttribute('data-review-live', 'manual', { timeout: 7000 })
    await expect(live.locator('[data-review-choose]')).toBeVisible()
    expect(await stats.jsonValue()).toEqual({ frames: 0, menu: 0 })
    finish.open()
    await expect(win.getByText('Done', { exact: true })).toBeVisible()
  } finally {
    ready.open(); finish.open(); server.close()
    await finishJob(agent)
  }
})

test('Windows: task-owned window, same app outside the task, reuse and manual takeover', async () => {
  test.skip(process.platform !== 'win32' || !player || !extension, 'Needs interactive Windows, mpv and pi-background-terminal')
  const { home, work } = setupJob()
  const title = basename(home)
  const seen: Seen[] = []
  const reuse = gate(), retry = gate()
  const command = startPlayer(work, 'task')
  const ready = gate()
  const server = startScriptedModel((_first, tools) => {
    if (!tools.length) return { tool: { name: 'background_run', args: { command, timeout: 40 } } }
    if (tools.length === 1) return { tool: present, waitFor: ready.waitFor }
    if (tools.length === 2) return { tool: present, waitFor: reuse.waitFor }
    if (tools.length === 3) return { tool: present, waitFor: retry.waitFor }
    return { text: 'Done' }
  }, seen)
  const agent = await launchAgentApp(await listen(server), { home, language: 'zh', keepHome: true })
  const { app, win } = agent
  const child = spawn(player!, ['--title=manual-' + title, ...args, '--geometry=480x320+60+100'], { cwd: agent.project, stdio: 'ignore' })
  try {
    const stats = await app.evaluateHandle(({ Menu, sharedTexture }, name) => {
      const r = { frames: 0, released: 0, menu: 0 }
      const capture = sharedTexture.importSharedTexture.bind(sharedTexture)
      sharedTexture.importSharedTexture = options => {
        const result = capture({ ...options, allReferencesReleased: () => { r.released++; options.allReferencesReleased?.() } })
        r.frames++
        return result
      }
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function(options) {
        const target = this.items.find(item => item.label.endsWith(name))
        if (target) this.once('menu-will-show', () => {
          r.menu++
          target.click()
          setImmediate(() => this.closePopup(options?.window))
        })
        popup.call(this, options)
      }
      return r
    }, 'manual-' + title)
    const trace = await win.evaluateHandle(() => {
      const rows: string[] = []
      const { piDesktop } = window as WorkspaceWindow
      piDesktop.onCanvasEvent(e => { if (e.type === 'canvas-window-offer') rows.push('offer') })
      new MutationObserver(entries => { for (const entry of entries) if (entry.target instanceof HTMLElement) rows.push(entry.target.dataset.reviewLive ?? '') }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-review-live'] })
      return rows
    })
    await enable(agent, true)
    await agent.send('Show the work in this task')
    await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2)
    expect(seen[0].tools).toContain('background_run')
    expect(seen[1].toolTexts[0]).toContain('Started in background')
    expect(seen[0].system).toContain(skill)
    await expect.poll(() => existsSync(join(work, 'task.ready')), { timeout: 9000 }).toBe(true)
    ready.open()
    const live = win.locator('[data-review-live]')
    await expect(live).toHaveAttribute('data-review-feed', 'window', { timeout: 8000 })
    const first = await live.locator('canvas').getAttribute('id')
    expect(first).toBeTruthy()
    await expect.poll(() => stats.evaluate(r => r.frames)).toBeGreaterThan(5)
    // Loading a sibling document is not a navigation away from the desktop conversation.
    await win.evaluate(() => new Promise<void>(resolve => {
      const frame = document.createElement('iframe')
      frame.hidden = true
      frame.onload = () => { frame.remove(); resolve() }
      frame.srcdoc = '<p>Local document</p>'
      document.body.append(frame)
    }))
    reuse.open()
    await expect.poll(() => seen.length).toBeGreaterThanOrEqual(4)
    expect(await trace.jsonValue()).toEqual(['offer', 'connecting', 'live'])
    expect(seen[3].toolTexts[2]).toContain('"reused":true')
    expect(await live.locator('canvas').getAttribute('id')).toBe(first)
    expect(await stats.evaluate(r => r.menu)).toBe(0)
    const beforeExpand = await stats.evaluate(r => r.frames)
    const expanded = win.locator('[data-expanded-card-body] [data-review-live]')
    await win.getByRole('button', { name: '展开 Window', exact: true }).click({ timeout: 4000 })
    await expect(expanded).toHaveAttribute('data-review-feed', 'window', { timeout: 3000 })
    await expect(expanded.locator('canvas')).toHaveAttribute('id', first!)
    await expect.poll(() => stats.evaluate(r => r.frames)).toBeGreaterThan(beforeExpand)
    await win.getByRole('button', { name: '返回画板' }).click()
    await expect(expanded).toHaveCount(0)
    await expect(live.locator('canvas')).toHaveAttribute('id', first!, { timeout: 3000 })
    expect(await stats.evaluate(r => r.menu)).toBe(0)
    await live.locator('[data-review-stop]').click()
    await expect(live).toHaveAttribute('data-review-live', 'stopped')
    await expect.poll(() => stats.evaluate(r => r.frames - r.released)).toBe(0)
    const last = await stats.evaluate(r => r.frames)
    retry.open()
    await expect.poll(() => seen.length).toBeGreaterThanOrEqual(5)
    expect(seen[4].toolTexts[3]).toContain('review_readonly')
    expect(await stats.evaluate(r => r.frames)).toBe(last)
    expect(JSON.stringify(seen)).not.toContain('manual-' + title)
    await live.locator('[data-review-choose]').click()
    await expect(live).toHaveAttribute('data-review-live', 'live')
    expect(await stats.evaluate(r => r.menu)).toBe(1)
    child.kill()
    await expect(live).toHaveAttribute('data-review-live', 'closed')
    await expect.poll(() => stats.evaluate(r => r.frames - r.released)).toBe(0)
    console.log('Application view', await stats.jsonValue(), { automatic: last })
  } finally {
    ready.open(); reuse.open(); retry.open()
    child.kill()
    server.close()
    await finishJob(agent)
  }
})

test('Windows: background Blender renders real modeling changes on demand beside the native scene', async () => {
  const blender = process.env.PI_TEST_BLENDER
  test.skip(process.platform !== 'win32' || !blender || !extension, 'Needs Windows, Blender 5.2 and pi-background-terminal')
  const { home, work } = setupJob()
  const seen: Seen[] = []
  const ready = gate(), settled = gate()
  const exported = 'native.pi-review'
  const payload = { reviewWindow: 'blender', taskApp: 'blender.exe', reviewFiles: [exported] }
  writeFileSync(join(work, 'model.py'), `import bpy, runpy, sys, time
from pathlib import Path
adapter = runpy.run_path(sys.argv[-1])
adapter['present']('${exported}', native=True)
bpy.data.objects['Output.A'].name = 'Revised shaft'
adapter['present']('revision.pi-review', native=True)
with adapter['Viewport']() as viewport:
    Path('ready').touch()
    start = time.monotonic()
    while time.monotonic() - start < 28 and not Path('stop-test').exists():
        bpy.data.objects['Drive Housing'].rotation_euler.x = (time.monotonic() - start) * 1.5
        viewport.draw(30)
`)
  const server = startScriptedModel((_first, tools) => {
    if (!tools.length) {
      const scripts = JSON.parse(seen[0].system.match(/Desktop scripts: ("[^"\n]+")/)![1]) as string
      const command = ['env', 'BLENDER_USER_RESOURCES=' + join(home, 'usr'), 'BLENDER_USER_CONFIG=' + join(home, 'config'),
        blender!, '--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
        '--python', resolve('e2e/helpers/blender-scene.py'), '--python', 'model.py', '--', join(scripts, 'blender-review.py')]
        .map(s => "'" + s.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'").join(' ')
      return { tool: { name: 'background_run', args: { command, timeout: 45 } } }
    }
    if (tools.length === 1) return { tool: { ...present, args: { ...present.args, payload } }, waitFor: ready.waitFor }
    if (tools.length === 2) return { tool: { name: 'canvas_read', args: { id: 'work', includeScreenshot: true } } }
    return { text: 'Preview complete', waitFor: settled.waitFor }
  }, seen)
  const agent = await launchAgentApp(await listen(server), { home, language: 'zh', keepHome: true })
  const { win, app } = agent
  try {
    const stats = await app.evaluateHandle(({ sharedTexture, Menu }) => {
      const r = { frames: 0, released: 0, peak: 0, menu: 0 }
      const receive = sharedTexture.importSharedTexture.bind(sharedTexture)
      sharedTexture.importSharedTexture = options => {
        const value = receive({ ...options, allReferencesReleased: () => { r.released++; options.allReferencesReleased?.() } })
        r.peak = Math.max(r.peak, ++r.frames - r.released)
        return value
      }
      const popup = Menu.prototype.popup
      Menu.prototype.popup = function(options) { r.menu++; popup.call(this, options) }
      return r
    })
    await enable(agent, true)
    await agent.send('Preview the active modeling process')
    await expect.poll(() => existsSync(join(work, 'ready')), { timeout: 15000 }).toBe(true)
    expect(JSON.parse(readFileSync(join(work, exported), 'utf8').split('\n')[0]).views).toEqual(['Scene', 'Objects'])
    expect(await stats.evaluate(r => r.frames)).toBe(0)
    ready.open()
    const live = win.locator('[data-review-live]')
    await expect(live).toHaveAttribute('data-review-feed', 'offscreen', { timeout: 10000 })
    await expect(win.locator('[data-review-view="Scene"]')).toHaveAttribute('data-review-status', 'ready')
    await expect(win.locator('[data-review-row]')).toHaveCount(3, { timeout: 6000 })
    await expect(live.locator('[data-review-choose], [data-review-quote]')).toHaveCount(0)
    await expect.poll(() => seen.length).toBeGreaterThanOrEqual(4)
    expect(seen[3].toolTexts[2]).toMatch(/"surfaces":\s*\[\]/)
    expect(seen[3].toolTexts.join(' ')).not.toMatch(/\[image\]|ntHandle|pi-canvas-blender-v1/)
    const canvas = live.locator('canvas')
    await canvas.hover({ timeout: 4000 })
    const start = await stats.evaluate(r => r.frames)
    const pixels = await canvas.evaluate(async source => {
      if (!(source instanceof HTMLCanvasElement)) throw new Error('Missing live canvas')
      const c = document.createElement('canvas')
      c.width = 120; c.height = 68
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      const hashes = new Set<number>()
      for (let i = 0; i < 10; i++) {
        await new Promise(resolve => setTimeout(resolve, 120))
        ctx.drawImage(source, 0, 0, c.width, c.height)
        hashes.add(ctx.getImageData(0, 0, c.width, c.height).data.reduce((a, b) => (a * 31 + b) >>> 0, 0))
      }
      return hashes.size
    })
    expect(pixels).toBeGreaterThan(5)
    const full = await stats.evaluate(r => r.frames) - start
    await win.mouse.move(4, 4)
    if (await live.getAttribute('data-review-compact') === null) {
      await win.getByRole('button', { name: '插入与工具' }).click()
      const zoomOut = win.getByRole('button', { name: '缩小', exact: true })
      for (let i = 0; i < 5 && await live.getAttribute('data-review-compact') === null; i++) await zoomOut.click({ timeout: 3000 })
    }
    await expect(live).toHaveAttribute('data-review-compact', '', { timeout: 4000 })
    const mini = await stats.evaluate(async r => {
      const first = r.frames
      await new Promise(resolve => setTimeout(resolve, 1200))
      return r.frames - first
    })
    expect(mini).toBeGreaterThan(3)
    expect(mini).toBeLessThanOrEqual(18)
    expect(full).toBeGreaterThan(mini)
    settled.open()
    await expect(live).toHaveAttribute('data-review-live', 'stopped', { timeout: 6000 })
    await expect(canvas).toHaveAttribute('width', '0')
    await expect.poll(() => stats.evaluate(r => r.frames - r.released)).toBe(0)
    const record = await stats.jsonValue()
    expect(record.menu).toBe(0)
    expect(record.peak).toBeLessThanOrEqual(3)
    console.log('Blender background', { ...record, pixels, full, mini })
    await expect(win.locator('[data-review-view="Scene"]')).toHaveAttribute('data-review-status', 'ready')
    // Explicit refresh, not task progress, replaces a scene. Keep the camera, never reuse object IDs.
    const scene = win.locator('[data-review-view="Scene"]')
    const row = win.locator('[data-review-row]').filter({ has: win.getByText('Output.A', { exact: true }) })
    await row.click()
    await scene.getByRole('button', { name: '隔离选中零件' }).click()
    await scene.getByRole('button', { name: '在未锁定的视图中定位' }).click()
    const pose = async () => JSON.parse((await scene.getAttribute('data-review-pose'))!) as { camera?: number[]; isolate?: string }
    await expect.poll(async () => (await pose()).camera).toHaveLength(6)
    const previous = await pose()
    expect(previous.isolate).toMatch(/^node:/)
    copyFileSync(join(work, 'revision.pi-review'), join(work, exported))
    await expect(scene).toHaveAttribute('data-review-status', 'changed', { timeout: 6000 })
    expect(await pose()).toEqual(previous)
    await scene.getByRole('button', { name: '校验并加载新版' }).click()
    await expect(win.getByText('Revised shaft', { exact: true })).toBeVisible()
    await expect(scene).toHaveAttribute('data-review-status', 'ready')
    await expect(scene).toHaveAttribute('data-review-selection', '')
    expect((await pose()).camera).toEqual(previous.camera)
    expect((await pose()).isolate).toBeUndefined()
    expect(await stats.evaluate(r => r.frames)).toBe(record.frames)
  } finally {
    ready.open(); settled.open()
    server.close()
    await finishJob(agent)
  }
})
