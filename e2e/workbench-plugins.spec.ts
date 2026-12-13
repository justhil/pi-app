import { expect, test } from '@playwright/test'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchCleanApp } from './helpers/clean-launch'

test('project toggles change only that install and its effective sidebar contribution', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-plugin-scope-'))
  const project = join(home, 'sample-project')
  const agentDir = join(home, '.pi', 'agent')
  const projectDir = join(project, '.pi')
  const name = 'pi-tool-example'
  const source = 'npm:' + name
  const original = JSON.stringify({ packages: [source] })
  const settings = (dir: string) => join(dir, 'settings.json')
  try {
    for (const dir of [agentDir, projectDir]) {
      const pkg = join(dir, 'npm', 'node_modules', name)
      await mkdir(pkg, { recursive: true })
      await copyFile('node_modules/@earendil-works/pi-coding-agent/examples/extensions/hello.ts', join(pkg, 'index.ts'))
      await writeFile(join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0', pi: { extensions: ['./index.ts'] } }))
      await writeFile(settings(dir), original)
    }
    const adapters = join(projectDir, 'desktop', 'adapters')
    await mkdir(adapters, { recursive: true })
    await writeFile(join(adapters, 'example.json'), JSON.stringify({
      id: 'tool-example', tier: 'partial', match: { names: [name] },
      sidePanel: { source: { type: 'json', path: 'items.json' }, panelComponent: 'list', label: 'Tool Example', defaultEnabled: true },
    }))
    const app = await launchCleanApp({
      env: { HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agentDir, PI_E2E_BACKGROUND: '1', PI_OFFLINE: '1' },
      config: { currentProject: project, recentProjects: [project] },
    })
    try {
      const win = await app.firstWindow()
      await win.getByRole('button', { name: 'sample-project', exact: true }).first().click()
      await win.getByRole('button', { name: 'Plugins', exact: true }).first().click()
      const hub = win.getByTestId('plugins-hub-page')
      const rows = hub.locator('.plugin-row').filter({ hasText: name })
      await expect(rows).toHaveCount(2)
      await rows.filter({ hasText: 'Project' }).click()
      const detail = hub.getByTestId('plugin-detail')
      const toggle = detail.getByRole('switch')
      const open = detail.getByRole('button', { name: 'Open panel' })
      await expect(open).toBeVisible()
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-checked', 'false')
      await expect(open).toHaveCount(0)
      expect(JSON.parse(await readFile(settings(projectDir), 'utf8')).packages).toEqual([{ source, extensions: ['-index.ts'] }])
      expect(await readFile(settings(agentDir), 'utf8')).toBe(original)
      await rows.filter({ hasText: 'Global' }).click()
      await expect(toggle).toHaveAttribute('aria-checked', 'true')
      await rows.filter({ hasText: 'Project' }).click()
      await toggle.click()
      await expect(open).toBeVisible()
      expect(await readFile(settings(agentDir), 'utf8')).toBe(original)
    } finally {
      await app.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
