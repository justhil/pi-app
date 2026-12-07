import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

test.describe('Canvas v3 Ink, Lasso, Background, Stay-on-Canvas AI Loop & Pop-out Window E2E', () => {
  test.setTimeout(150_000)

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
      const canvasTab = win.getByRole('button', { name: /AI 画布|Canvas/i }).first()
      await expect(canvasTab).toBeVisible({ timeout: 15_000 })
      await canvasTab.click()
      const canvasPanel = win.locator('[data-pi-slot="ai-canvas-panel"]')
      await expect(canvasPanel).toBeVisible({ timeout: 10_000 })
      await canvasPanel.getByRole('button', { name: '新建空间画板' }).click()

      const stage = win.locator('[data-board-stage]').first()
      await expect(stage).toBeVisible({ timeout: 10_000 })
      // Default background pattern stays `dots` and tone stays `default`
      await expect(stage).toHaveAttribute('data-board-pattern', 'dots')
      await expect(stage).toHaveAttribute('data-board-tone', 'default')

      // 1) Add an exam-style Note card
      await win.getByRole('button', { name: '便签', exact: true }).click()
      const noteCard = win.locator('[data-board-node-id]').first()
      await expect(noteCard).toBeVisible({ timeout: 5_000 })

      // 2) Switch background pattern manually to engineering grid & paper tone
      await win.getByRole('button', { name: '背景与导出' }).click()
      await win.getByRole('button', { name: '工程方格' }).click()
      await win.getByRole('button', { name: '暖白稿纸' }).click()
      await expect(stage).toHaveAttribute('data-board-pattern', 'grid')
      await expect(stage).toHaveAttribute('data-board-tone', 'paper')
      await win.keyboard.press('Escape')

      // 3) Activate Pen tool (P) and draw two strokes directly across the canvas & over the card
      await win.getByRole('button', { name: '钢笔书写 (P)' }).click()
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

      // Wait for auto-save debounce (800ms) -> visible `.canvas.json` file must exist inside <workspace>/.pi-canvas/
      await win.waitForTimeout(1300)
      const piCanvasDir = path.join(workspaceDir, '.pi-canvas')
      expect(fs.existsSync(piCanvasDir)).toBe(true)
      const savedFiles = fs.readdirSync(piCanvasDir).filter((f) => f.endsWith('.canvas.json'))
      expect(savedFiles.length).toBeGreaterThanOrEqual(1)
      const docJson = JSON.parse(fs.readFileSync(path.join(piCanvasDir, savedFiles[0]), 'utf8'))
      expect(docJson.version).toBe(1)
      expect(docJson.payload.strokes.length).toBe(2)
      expect(docJson.payload.background).toEqual({ pattern: 'grid', tone: 'paper' })

      // 4) Lasso tool (L): circle around the first stroke and drag it to a new position
      await win.getByRole('button', { name: '套索圈选 (L)' }).click()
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
      await win.getByRole('button', { name: '橡皮擦 (E)' }).click()
      await win.getByRole('button', { name: /清空我的笔迹/ }).click()
      await win.waitForTimeout(1000)
      const clearedDoc = JSON.parse(fs.readFileSync(path.join(piCanvasDir, savedFiles[0]), 'utf8'))
      expect(clearedDoc.payload.strokes.length).toBe(0)

      // Undo restores the 2 strokes!
      await win.getByRole('button', { name: '撤销 (Ctrl+Z)' }).click()
      await win.waitForTimeout(1000)
      const restoredDoc = JSON.parse(fs.readFileSync(path.join(piCanvasDir, savedFiles[0]), 'utf8'))
      expect(restoredDoc.payload.strokes.length).toBe(2)

      // 6) Stay on Canvas: one-click "当前页发给 AI" sends real captured screenshot + board context to main session
      await win.getByRole('button', { name: '当前页发给 AI' }).click()
      const aiBar = win.locator('[data-canvas-ai-bar="true"]')
      await expect(aiBar).toBeVisible({ timeout: 5_000 })
      await aiBar.getByRole('button', { name: '批改并回写画布' }).click()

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

      // Draw a stroke directly on the expanded card -> stored on `node.strokes` (0..1000 normalized)
      await win.getByRole('button', { name: '钢笔书写 (P)' }).click()
      const expBox = (await expandedStage.boundingBox())!
      await win.mouse.move(expBox.x + 90, expBox.y + 90)
      await win.mouse.down()
      await win.mouse.move(expBox.x + 210, expBox.y + 130, { steps: 6 })
      await win.mouse.up()
      await expect(expandedStage).toContainText('卡片批注 1 笔', { timeout: 5_000 })

      // Collapse back to free spatial board -> card-attached stroke persists in `.canvas.json`!
      await win.getByRole('button', { name: '缩回空间画板' }).click()
      await expect(expandedStage).toBeHidden({ timeout: 5_000 })
      await win.waitForTimeout(1000)
      const withCardInk = JSON.parse(fs.readFileSync(path.join(piCanvasDir, savedFiles[0]), 'utf8'))
      expect(withCardInk.payload.nodes[0].strokes.length).toBe(1)

      // 6c) Click `+` in tab header to open a 2nd independent Canvas board tab
      await win.getByRole('button', { name: '新建空间画板' }).first().click()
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
