import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import type { CanvasBoardPayload, CanvasEvent, CanvasSurface } from '../packages/shared/canvas-types'
import type { CanvasLibraryOpenResult } from '../packages/shared/canvas-library'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.setTimeout(75_000)

function delivery(text: string, id = 'receipt', title = '学习笔记') {
  return { tool: { name: 'canvas_present', args: {
    id, title, kind: 'board', payload: { nodes: [{ id: 'entry', type: 'note', markdown: text }] },
  } } }
}

async function enable(win: Page) {
  await win.getByRole('button', { name: 'demo', exact: true }).click()
  await win.locator('[data-composer-tools]').click()
  await win.getByRole('switch', { name: 'AI 画布投射' }).click()
  await win.keyboard.press('Escape')
}

function gate() {
  let release!: () => void
  const waitFor = new Promise<void>(resolve => { release = resolve })
  return { waitFor, release }
}

const panel = (win: Page) => win.locator('[data-pi-slot="ai-canvas-panel"]')
const tabs = (win: Page) => panel(win).locator('[data-canvas-tab]')
async function capture(win: Page, name: string, target = panel(win)) {
  if (process.env.PI_CANVAS_VISUAL_TAKE === '1') {
    await target.screenshot({ path: test.info().outputPath(name + '.png'), scale: 'css' })
  }
}
const opened = (win: Page) => win.evaluate(async () => {
  const api = (window as typeof window & { piDesktop: { invoke(c: string, input: unknown): Promise<{ surfaces: CanvasSurface[] }> } }).piDesktop
  return (await api.invoke('ipc:canvas.hub.hydrate', {})).surfaces
})
const archived = (win: Page, board: CanvasSurface) => win.evaluate(async board => {
  const api = (window as typeof window & { piDesktop: { invoke(c: string, input: unknown): Promise<CanvasLibraryOpenResult> } }).piDesktop
  return await api.invoke('ipc:canvas.library.open', {
    mode: 'view', sessionFile: board.sessionFile ?? null, workspaceRoot: board.library?.workspaceRoot ?? null,
    boardId: board.id, itemId: board.library?.itemId,
  })
}, board)

test('an AI revision finishes while drawing, keeps the complete last stroke on v1 and never redirects it', async () => {
  const seen: Seen[] = []
  const next = gate()
  const model = startScriptedModel((_prompt, results) => {
    if (!results.length) return delivery('第一份内容')
    if (results.length === 1) return { ...delivery('第二份内容'), waitFor: next.waitFor }
    return { text: '已完成' }
  }, seen)
  const app = await launchAgentApp(await listen(model), { language: 'zh' })
  const { win } = app
  try {
    await enable(win)
    await app.send('show both revisions')
    const stage = panel(win).locator('[data-board-stage]').first()
    await expect(stage).toContainText('第一份内容')
    const [first] = await opened(win)
    const pen = panel(win).locator('[data-canvas-hud="true"]').getByRole('button', { name: '画笔 (P)', exact: true })
    await pen.click()
    await pen.click()
    const box = (await stage.boundingBox())!
    await win.mouse.move(box.x + 70, box.y + 116)
    await win.mouse.down()
    await win.mouse.move(box.x + 160, box.y + 136, { steps: 6 })
    next.release()
    try {
      await expect.poll(() => seen.at(-1)?.toolResults, { timeout: 5000 }).toBe(2)
      await expect(stage).toContainText('第一份内容')
      expect(await panel(win).getByTestId('canvas-history').count()).toBe(0)
      await win.mouse.move(box.x + 268, box.y + 116, { steps: 8 })
    } finally { await win.mouse.up() }
    const history = panel(win).getByTestId('canvas-history')
    await expect(history.locator('[data-history-ink]')).toBeVisible({ timeout: 12000 })
    await expect(history).toContainText('第一份内容')
    await expect(tabs(win)).toHaveCount(1)
    const old = await archived(win, first)
    if (!old.ok || !old.readonly) throw new Error('v1 must be readable and sealed')
    const ink = (old.surface.payload as CanvasBoardPayload).strokes!
    expect(ink).toHaveLength(1)
    expect(ink[0].points.at(-1)![0] - ink[0].points[0][0]).toBeGreaterThan(120)
    await history.getByTestId('canvas-history-latest').click()
    await expect(stage).toContainText('第二份内容')
    const current = await opened(win)
    expect(current).toHaveLength(1)
    expect(current[0].id).not.toBe(first.id)
    expect(current[0].library).toMatchObject({ itemId: first.library!.itemId, version: 2 })
    expect((current[0].payload as CanvasBoardPayload).strokes ?? []).toHaveLength(0)
    expect(seen.at(-1)?.toolTexts.join(' ')).not.toMatch(/第一份内容|第二份内容|\[image\]/)
  } finally { next.release(); await app.close(); model.close() }
})

test('a held pan that outlives the transition timeout hands off after release without forcing a new edit', async () => {
  const seen: Seen[] = []
  const next = gate()
  const model = startScriptedModel((_prompt, results) => {
    if (!results.length) return delivery('阅读中的版本')
    if (results.length === 1) return { ...delivery('等待中的版本'), waitFor: next.waitFor }
    return { text: '已完成' }
  }, seen)
  const app = await launchAgentApp(await listen(model), { language: 'zh' })
  const { win } = app
  try {
    await enable(win)
    await app.send('inspect before next revision')
    const stage = panel(win).locator('[data-board-stage]').first()
    await expect(stage).toContainText('阅读中的版本')
    await win.evaluate(() => {
      const api = (window as typeof window & {
        piDesktop: { onCanvasEvent(listener: (e: CanvasEvent) => void): () => void }
      }).piDesktop
      const unsubscribe = api.onCanvasEvent(event => {
        if (event.type === 'canvas-transition-finished') {
          document.documentElement.dataset.handoffReleased = 'yes'
          unsubscribe()
        }
      })
    })
    const box = (await stage.boundingBox())!
    await win.mouse.move(box.x + 24, box.y + 32)
    await win.mouse.down({ button: 'middle' })
    try {
      await win.mouse.move(box.x + 60, box.y + 78, { steps: 6 })
      next.release()
      await expect.poll(() => seen.at(-1)?.toolResults, { timeout: 4000 }).toBe(2)
      await win.waitForFunction(() => document.documentElement.dataset.handoffReleased, null, { timeout: 10_000 })
      await expect(stage).toContainText('阅读中的版本')
    } finally { await win.mouse.up({ button: 'middle' }) }
    await expect(panel(win).getByTestId('canvas-history')).toContainText('阅读中的版本')
    await panel(win).getByTestId('canvas-history-latest').click()
    await expect(stage).toContainText('等待中的版本')
    expect(seen).toHaveLength(3)
  } finally { next.release(); await app.close(); model.close() }
})

test('a deliberate tab choice survives a separate delivery; the last tab can be closed, restored and reopened', async () => {
  const seen: Seen[] = []
  const next = gate()
  const model = startScriptedModel((_prompt, results) => {
    if (!results.length) return delivery('继续阅读的位置')
    if (results.length === 1) return { ...delivery('稍后再看', 'another', '参考图片'), waitFor: next.waitFor }
    return { text: '已完成' }
  }, seen)
  const app = await launchAgentApp(await listen(model), { language: 'zh' })
  const { win } = app
  try {
    await enable(win)
    await app.send('two results')
    const first = tabs(win).filter({ hasText: '学习笔记' })
    const second = tabs(win).filter({ hasText: '参考图片' })
    await first.click()
    next.release()
    await expect(second).toBeVisible()
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await expect(panel(win).locator('[data-canvas-unread]')).toHaveCount(1)
    await capture(win, 'unread')
    await first.press('ArrowRight')
    await expect(second).toBeFocused()
    await expect(second).toHaveAttribute('aria-selected', 'true')
    await expect(panel(win).locator('[data-canvas-unread]')).toHaveCount(0)
    await second.press('Home')
    await expect(first).toBeFocused()
    await first.press('End')
    await expect(second).toBeFocused()
    await second.click({ button: 'middle' })
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await first.click({ button: 'middle' })
    await expect(tabs(win)).toHaveCount(0)
    const recent = panel(win).locator('[data-canvas-resume]')
    await expect(recent).toHaveCount(2)
    await capture(win, 'closed')
    await panel(win).getByTestId('canvas-library-trigger').click()
    const dialog = win.getByTestId('canvas-library-dialog')
    const items = dialog.getByTestId('canvas-library-item')
    await expect(items).toHaveCount(2)
    await capture(win, 'library', dialog)
    const row = items.filter({ hasText: '学习笔记' })
    await expect(row).toHaveAttribute('data-status', 'closed')
    await row.getByRole('checkbox').check()
    await dialog.getByTestId('canvas-library-move').click()
    await expect(row).toHaveCount(0)
    await win.keyboard.press('Escape')
    await expect(recent).toHaveCount(1)
    await panel(win).getByRole('button', { name: /最近删除/ }).click()
    await expect(dialog.getByTestId('canvas-library-trash')).toHaveAttribute('aria-pressed', 'true')
    await expect(row).toHaveCount(1)
    await row.getByRole('checkbox').check()
    await dialog.getByTestId('canvas-library-cleanup').click()
    await expect(dialog.getByTestId('canvas-library-confirm')).toBeEnabled()
    await capture(win, 'cleanup', dialog)
    await win.keyboard.press('Escape')
    await row.getByTestId('canvas-library-restore').click()
    await expect(row).toHaveCount(0)
    await dialog.getByTestId('canvas-library-all').click()
    await row.locator('[data-canvas-library-primary]').click()
    await expect(dialog).toBeHidden()
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await expect(panel(win).locator('[data-board-stage]').first()).toContainText('继续阅读的位置')
    await expect(win.locator('[data-tree-overlay], [data-fork-overlay]')).toHaveCount(0)
    await capture(win, 'reading')
    await first.press('Delete')
    await expect(recent).toHaveCount(2)
    await recent.filter({ hasText: '参考图片' }).click()
    await expect(second).toHaveAttribute('aria-selected', 'true')
    await expect(panel(win).locator('[data-board-stage]').first()).toContainText('稍后再看')
    expect(seen).toHaveLength(3)
  } finally { next.release(); await app.close(); model.close() }
})

test('a replaced external image is previewed separately without rewriting the old board', async () => {
  const seen: Seen[] = []
  const next = gate()
  const model = startScriptedModel((_prompt, results) => {
    if (!results.length) return { tool: { name: 'canvas_present', args: {
      id: 'receipt', title: '图形校对', kind: 'board', payload: { nodes: [
        { type: 'image', id: 'reference', title: '参考图', filePath: 'reference.png' },
      ] },
    } } }
    if (results.length === 1) return { ...delivery('校对完成', 'receipt', '图形校对'), waitFor: next.waitFor }
    return { text: '完毕' }
  }, seen)
  const app = await launchAgentApp(await listen(model), { language: 'zh' })
  const { win } = app
  const file = join(app.project, 'reference.png')
  const width = (path: string) => readFile(path).then(file => file.readUInt32BE(16))
  try {
    const sharpMod = await import('sharp')
    const sharp = sharpMod.default ?? sharpMod
    await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 24, g: 112, b: 224, alpha: 1 } } }).png().toFile(file)
    await enable(win)
    await app.send('review revisions')
    const rendered = panel(win).locator('[data-board-node-id="reference"] img').first()
    await expect(rendered).toBeVisible()
    const original = await width(file)
    await expect.poll(() => rendered.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(original)
    await copyFile('resources/chrome-extension/icon128.png', file)
    const replacement = await width(file)
    expect(replacement).not.toEqual(original)
    next.release()
    const versions = panel(win).getByTestId('canvas-library-versions')
    await expect(versions).toContainText('v2')
    await versions.click()
    await win.locator('[data-testid="canvas-library-version"][data-version="1"] [data-canvas-library-primary]').click()
    const history = panel(win).getByTestId('canvas-history')
    const changed = history.locator('[data-canvas-link-status="changed"]')
    await expect(changed).toBeVisible()
    await expect(history.locator('[data-history-card="reference"] img')).toHaveCount(0)
    const button = changed.getByRole('button', { name: '查看当前文件' })
    await button.click()
    const preview = win.locator('[data-canvas-current-media]')
    await expect(preview).toBeVisible()
    await expect.poll(() => preview.locator('img').evaluate(img => img.naturalWidth)).toBe(replacement)
    await expect(preview.locator('canvas')).toHaveCount(0)
    await win.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await expect(button).toBeFocused()
    await expect(changed).toBeVisible()
    expect(seen).toHaveLength(3)
  } finally { next.release(); await app.close(); model.close() }
})

test('dark toolbar protects drafts, avoids empty submissions and allows cancelling or undoing a full clear', async () => {
  const seen: Seen[] = []
  const model = startScriptedModel((_prompt, results) => {
    if (seen.length === 1 && !results.length) return delivery('大纲与推导', 'receipt', '随堂推导和课堂讲义 · 第十章 · 第二部分 · 带批注')
    return { text: '已收到' }
  }, seen)
  const app = await launchAgentApp(await listen(model), { language: 'zh', config: { theme: 'dark' } })
  const { win } = app
  try {
    await enable(win)
    await app.send('notes')
    const root = panel(win)
    const hud = root.locator('[data-canvas-hud]')
    const tool = (name: string) => hud.getByRole('button', { name, exact: true })
    const card = root.locator('[data-board-node-id="entry"]')
    await expect(card).toContainText('大纲与推导')
    await expect.poll(() => seen.length).toBe(2)
    const grip = hud.getByRole('button', { name: /拖动工具栏/ })
    const start = (await grip.boundingBox())!
    await grip.press('Shift+ArrowUp')
    await expect.poll(async () => (await grip.boundingBox())!.y).toBeLessThan(start.y - 35)
    await grip.press('Enter')
    await expect.poll(async () => (await grip.boundingBox())!.y).toBeCloseTo(start.y, 0)
    const openAsk = async () => {
      await tool('插入与工具').click()
      await tool('提问').click()
    }
    const draft = hud.getByRole('textbox')
    await openAsk()
    await expect(draft).toBeFocused()
    await expect(tool('发送')).toBeDisabled()
    await draft.press('Enter')
    await expect(draft).toBeVisible()
    await draft.fill('请保留这个草稿')
    await capture(win, 'ask-dark')
    await tool('思路提示').click()
    await expect(draft).toBeHidden()
    await expect.poll(() => seen.length).toBe(3)
    await openAsk()
    await expect(draft).toHaveValue('请保留这个草稿')
    await draft.press('Escape')
    await expect(draft).toBeHidden()
    const erase = tool('橡皮 (E)')
    await erase.click()
    await erase.click()
    await tool('清屏').click()
    await expect(tool('取消')).toBeFocused()
    await capture(win, 'clear-dark')
    await win.keyboard.press('Escape')
    await expect(card).toContainText('大纲与推导')
    await expect(tool('确认清空')).toBeHidden()
    await tool('清屏').click()
    await tool('确认清空').click()
    await expect(card).toHaveCount(0)
    await tool('撤销 (Ctrl+Z)').click()
    await expect(card).toContainText('大纲与推导')
    expect(seen).toHaveLength(3)
  } finally { await app.close(); model.close() }
})
