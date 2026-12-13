import { expect, test } from '@playwright/test'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchCleanApp } from './helpers/clean-launch'

test('history respects each media adapter preview preference without hiding file actions', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-media-'))
  const project = join(home, 'media-project')
  const agentDir = join(home, '.pi', 'agent')
  const sessions = join(agentDir, 'sessions', `--${project.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)
  try {
    await mkdir(sessions, { recursive: true })
    await mkdir(project)
    const file = join(project, 'art.png')
    await copyFile('resources/chrome-extension/icon128.png', file)
    const now = Date.now()
    const tools = ['image_gen', 'analyze_image']
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'Review the icon' }] },
      { role: 'assistant', content: tools.map(name => ({ type: 'toolCall', name, id: name, arguments: {} })) },
      ...tools.map(name => ({ role: 'toolResult', toolName: name, toolCallId: name, isError: false,
        content: [{ type: 'text', text: 'art.png' }], details: { file } })),
      { role: 'assistant', content: [{ type: 'text', text: 'Icon reviewed' }] },
    ]
    await writeFile(join(sessions, 'media.jsonl'), [
      { type: 'session', version: 3, id: 'media', cwd: project, timestamp: new Date(now).toISOString() },
      ...messages.map((message, i) => ({ type: 'message', id: 'm' + i, parentId: i ? 'm' + (i - 1) : null,
        timestamp: new Date(now + i).toISOString(), message: { ...message, timestamp: now + i } })),
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const app = await launchCleanApp({
      env: { HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agentDir, PI_E2E_BACKGROUND: '1', PI_OFFLINE: '1' },
      config: { currentProject: project, recentProjects: [project] },
    })
    try {
      const win = await app.firstWindow()
      await win.getByRole('button', { name: 'media-project', exact: true }).first().click()
      const setPreview = async (adapterId: string, enabled: boolean) => {
        const view = await win.evaluate(async request => {
          const { piDesktop } = window as unknown as { piDesktop: { invoke(channel: string, req: unknown): Promise<{ view: { showInlinePreview: boolean } }> } }
          return (await piDesktop.invoke('ipc:adapter.config.set', request)).view.showInlinePreview
        }, { workspaceId: project, adapterId, patch: { showInlinePreview: enabled } })
        expect(view).toBe(enabled)
      }
      await setPreview('pi-image-gen', false)
      await win.locator('[data-session-file]').filter({ hasText: 'Review the icon' }).locator('button').first().click()
      await expect(win.getByText('Icon reviewed', { exact: true })).toBeVisible()
      const group = win.locator('.tool-group-hit[aria-expanded="false"]')
      if (await group.isVisible()) await group.click()
      const buttons = tools.map(name => win.getByRole('button', { name: 'Used ' + name + ' · art.png', exact: true }))
      const cards = buttons.map(button => button.locator('..').locator('.tool-call-body'))
      for (const enabled of [false, true]) {
        if (enabled) {
          for (const button of buttons) await button.click()
          await setPreview('pi-multimodal-proxy', false)
          await setPreview('pi-image-gen', true)
        }
        for (const button of buttons) await button.click()
        for (const card of cards) await expect(card.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
        await expect(cards[enabled ? 0 : 1].locator('img')).toHaveJSProperty('naturalWidth', 128)
        await expect(cards[enabled ? 1 : 0].locator('img')).toHaveCount(0)
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
