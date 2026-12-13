import { expect, test } from '@playwright/test'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchCleanApp } from './helpers/clean-launch'

test('launchpad keeps the document visible when a wide canvas becomes a narrow Files panel', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-picker-'))
  const project = join(home, 'project')
  try {
    await mkdir(project)
    await copyFile('doc/CONTRIBUTING.md', join(project, 'CONTRIBUTING.md'))
    const app = await launchCleanApp({
      language: 'zh',
      env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, PI_CODING_AGENT_DIR: join(home, '.pi', 'agent') },
      config: { currentProject: project, recentProjects: [project] },
    })
    try {
      const win = await app.firstWindow()
      // Windows can clamp the initial bounds to a high-DPI display's work area.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
      await win.getByRole('button', { name: 'project', exact: true }).first().click()
      await win.locator('[data-pi-slot="left-activity-rail"]').getByRole('button', { name: 'AI 画布' }).click()
      const dock = win.locator('[data-pi-slot="right-dock"]')
      await expect.poll(() => dock.evaluate(el => el.clientWidth)).toBeGreaterThan(480)
      await win.getByTestId('right-dock-open-tab-btn').click()
      const search = win.locator('[data-pi-slot="right-dock-launchpad"] input')
      await search.fill('CONTRIBUTING.md')
      await search.press('Enter')

      const files = dock.locator('.workspace-files-panel')
      const preview = files.locator('.files-preview-scroll')
      const tree = files.locator('.files-explorer-rail')
      const tab = files.getByRole('tab', { name: 'CONTRIBUTING.md' })
      await expect(tab).toBeVisible()
      // The preview may be visible for a frame before the outer grid finishes shrinking.
      await expect.poll(() => files.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(480)
      await expect(preview).toBeVisible()
      await expect(preview).toContainText('npm run typecheck')
      await expect(tree).toBeHidden()
      await files.getByRole('button', { name: '展开文件树' }).click()
      await expect(tree).toBeVisible()
      await expect(preview).toBeHidden()
      await tab.click()
      await expect(preview).toBeVisible()
      await files.getByRole('button', { name: '展开预览到聊天区' }).click()
      await expect(tree).toBeVisible()
      await expect(preview).toBeVisible()
      await win.keyboard.press('Escape')
      await expect(tree).toBeHidden()
      await expect(preview).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
