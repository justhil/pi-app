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
        if (!fs.existsSync(vault)) return undefined
        const file = fs.readdirSync(vault, { recursive: true, encoding: 'utf8' }).find(
          (entry) => entry.endsWith('.canvas.json') && (!bound || entry.startsWith('s-')),
        )
        return file ? JSON.parse(fs.readFileSync(path.join(vault, file), 'utf8')) : undefined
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
