import { test, expect } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

test.describe('Composer model sync after rewind & redesigned Canvas navigation E2E', () => {
  test.setTimeout(120_000)

  test('keeps model display accurate after rewind -> model switch -> high-TTFT send, and pans Canvas via Ctrl+Left and middle-click over elements', async () => {
    const seen: Seen[] = []
    const server = startScriptedModel((_firstUser, _tools, lastUser) => {
      if (lastUser.includes('TURN_TWO_SLOW_MODEL_B')) {
        return { delayMs: 2200, text: 'REPLY_FROM_MODEL_B_OK' }
      }
      return { text: 'REPLY_FROM_MODEL_A_OK' }
    }, seen)
    const modelPort = await listen(server)
    const agent = await launchAgentApp(modelPort, { language: 'zh' })

    try {
      const { win } = agent
      await win.getByRole('button', { name: 'demo', exact: true }).click()
      await win.waitForTimeout(700)

      const editor = win.locator('[data-pi-slot="composer-input"]').last()
      const modelChip = win.locator('[data-pi-slot="composer-model-chip"]').last()
      await expect(editor).toBeVisible({ timeout: 20_000 })
      await expect(modelChip).toContainText('scripted', { timeout: 10_000 })

      // 1) Send Turn 1 on `mock/scripted`
      await editor.click()
      await win.keyboard.type('TURN_ONE_ON_MODEL_A')
      await win.keyboard.press('Enter')
      await expect(win.getByText('REPLY_FROM_MODEL_A_OK')).toBeVisible({ timeout: 20_000 })
      await expect(modelChip).toContainText('scripted')

      // 2) Rewind to Turn 1 via session tree overlay (double Esc on empty editor, >= 40ms apart)
      await editor.click()
      await win.keyboard.press('Escape')
      await win.waitForTimeout(120)
      await win.keyboard.press('Escape')
      const treeOverlay = win.locator('[data-tree-overlay]')
      await expect(treeOverlay).toBeVisible({ timeout: 10_000 })
      const userTreeBtn = treeOverlay.getByText('TURN_ONE_ON_MODEL_A').first()
      await expect(userTreeBtn).toBeVisible({ timeout: 5_000 })
      await userTreeBtn.click()
      await expect(treeOverlay).toBeHidden({ timeout: 10_000 })
      // Decision 1A: live model stays visible & accurate after rewind (never wiped by runtime.getState bug!)
      await expect(modelChip).toContainText('scripted', { timeout: 5_000 })

      // 3) Switch Composer model to `mock/fast-polish`
      await modelChip.click()
      const searchInput = win.locator('input[aria-label]').last()
      await expect(searchInput).toBeVisible({ timeout: 5_000 })
      await searchInput.fill('fast-polish')
      await win.waitForTimeout(200)
      await win.keyboard.press('Enter')
      await expect(modelChip).toContainText('fast-polish', { timeout: 10_000 })

      // 4) Send Turn 2 with 2.2s high TTFT -> verify fast-polish stays locked DURING wait, ON SERVER, and AFTER settle
      await editor.click()
      await win.keyboard.press('Control+A')
      await win.keyboard.type('TURN_TWO_SLOW_MODEL_B')
      await win.keyboard.press('Enter')

      // Mid-flight during high TTFT wait: model chip must still show fast-polish
      await win.waitForTimeout(900)
      await expect(modelChip).toContainText('fast-polish')

      await expect(win.getByText('REPLY_FROM_MODEL_B_OK')).toBeVisible({ timeout: 20_000 })
      await expect(modelChip).toContainText('fast-polish')

      // Verify upstream HTTP request actually used `fast-polish` (not reverted to `scripted`!)
      const turnTwoReq = [...seen]
        .reverse()
        .find((r) => r.messages.some((m) => m.text.includes('TURN_TWO_SLOW_MODEL_B')))
      expect(turnTwoReq?.model).toBe('fast-polish')

      // Verify runtime.getState returns the real model (not undefined) by querying via preload IPC
      const runtimeState = await win.evaluate(async () => {
        const api = (window as unknown as { piDesktop?: { invoke?: (ch: string, arg?: unknown) => Promise<unknown> } }).piDesktop
        return await api?.invoke?.('ipc:runtime.getState', {})
      })
      expect((runtimeState as { state?: { model?: string } })?.state?.model).toBe('mock/fast-polish')

      // 5) Canvas redesign & real Chromium capture-phase pan over elements (Ctrl+Left & Middle-click)
      const canvasTab = win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布', exact: true })
      await expect(canvasTab).toBeVisible({ timeout: 10_000 })
      await canvasTab.click()

      const canvasPanel = win.locator('[data-pi-slot="ai-canvas-panel"]')
      await expect(canvasPanel).toBeVisible({ timeout: 10_000 })

      // Streamlined empty state: only 2 primary buttons (no clutter buttons like ADB/Protocol directly in main empty CTA row)
      await expect(canvasPanel.getByRole('button', { name: '新建画板' })).toBeVisible()
      await expect(canvasPanel.getByRole('button', { name: '挂载本地媒体' })).toBeVisible()
      await expect(canvasPanel.getByRole('button', { name: '连接 ADB 手机' })).toHaveCount(0)

      // Create board and add a note card via floating bottom HUD
      await canvasPanel.getByRole('button', { name: '新建画板' }).click()
      const hud = canvasPanel.locator('[data-canvas-hud="true"]')
      await expect(hud).toBeVisible({ timeout: 5_000 })
      await hud.getByRole('button', { name: '插入与工具' }).click()
      await hud.getByRole('button', { name: '便签' }).click()

      const noteCard = canvasPanel.locator('[data-board-node-id]').first()
      const world = canvasPanel.locator('[data-board-world]')
      await expect(noteCard).toBeVisible({ timeout: 5_000 })

      const readWorldPan = async () =>
        world.evaluate((el) => {
          const m = /translate3d\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px/.exec((el as HTMLElement).style.transform)
          return m ? { x: Number(m[1]), y: Number(m[2]) } : null
        })
      const readCardPos = async () =>
        noteCard.evaluate((el) => ({
          left: (el as HTMLElement).style.left,
          top: (el as HTMLElement).style.top,
        }))

      const beforePan = (await readWorldPan())!
      const beforeCard = await readCardPos()
      const box = (await noteCard.boundingBox())!
      expect(box).not.toBeNull()
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2

      // Test A: Ctrl + Left-click drag DIRECTLY on top of the note card pans the board without moving the card
      await win.mouse.move(cx, cy)
      await win.keyboard.down('Control')
      await win.mouse.down({ button: 'left' })
      await win.mouse.move(cx + 90, cy + 60, { steps: 6 })
      await win.mouse.up({ button: 'left' })
      await win.keyboard.up('Control')

      const afterCtrlPan = (await readWorldPan())!
      expect(afterCtrlPan.x - beforePan.x).toBeGreaterThanOrEqual(75)
      expect(afterCtrlPan.y - beforePan.y).toBeGreaterThanOrEqual(45)
      expect(await readCardPos()).toEqual(beforeCard)

      // Test B: Middle-click drag DIRECTLY on top of the note card pans the board cleanly
      const box2 = (await noteCard.boundingBox())!
      const cx2 = box2.x + box2.width / 2
      const cy2 = box2.y + box2.height / 2
      await win.mouse.move(cx2, cy2)
      await win.mouse.down({ button: 'middle' })
      await win.mouse.move(cx2 - 60, cy2 + 45, { steps: 6 })
      await win.mouse.up({ button: 'middle' })

      const afterMiddlePan = (await readWorldPan())!
      expect(afterMiddlePan.x - afterCtrlPan.x).toBeLessThanOrEqual(-45)
      expect(afterMiddlePan.y - afterCtrlPan.y).toBeGreaterThanOrEqual(30)
      expect(await readCardPos()).toEqual(beforeCard)

      // Test C: Double-click note body -> inline edit & save with Ctrl+Enter
      const noteBody = noteCard.locator('[data-board-note-body]').first()
      await noteBody.dblclick()
      const noteTextarea = noteCard.locator('[data-board-note-editor]').first()
      await expect(noteTextarea).toBeVisible({ timeout: 5_000 })
      await noteTextarea.fill('实机双击编辑便签成功')
      await noteTextarea.press('Control+Enter')
      await expect(noteCard).toContainText('实机双击编辑便签成功', { timeout: 5_000 })
    } finally {
      await agent.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
