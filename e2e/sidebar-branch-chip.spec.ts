import { test, expect, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

function gitProject(dir: string, branch: string): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'README.md'), '# x\n')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir })
  git('init', '-q', '-b', branch)
  git('add', '.')
  git('commit', '-qm', 'init')
}

async function measure(row: Locator) {
  return row.evaluate((el) => {
    const header = el.firstElementChild as HTMLElement
    const name = header.querySelector('.sidebar-project-hit span') as HTMLElement
    const chip = header.querySelector('[data-testid="sidebar-branch-trigger"]') as HTMLElement
    const label = chip.querySelector('span') as HTMLElement
    const headerBox = header.getBoundingClientRect()
    const chipBox = chip.getBoundingClientRect()
    return {
      nameTruncated: name.scrollWidth > name.clientWidth,
      // A chip that did not fit wraps below the 34px row and is clipped away.
      chipShown: chipBox.top >= headerBox.top && chipBox.bottom <= headerBox.bottom && chipBox.width > 0,
      labelEllipsis: getComputedStyle(label).textOverflow === 'ellipsis' && label.clientWidth <= chipBox.width,
    }
  })
}

/** The project name keeps its width; the branch chip shrinks with an ellipsis, or hides whole. */
test('sidebar branch chip gives way to the project name', async () => {
  test.setTimeout(120_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-agent-'))
  const short = path.join(home, 'code', 'pi-app')
  const long = path.join(home, 'code', 'a-really-long-project-folder-name-here')
  gitProject(short, 'perf/bound-async-git-snapshots')
  gitProject(long, 'feature/other')
  const plain = path.join(home, 'code', 'hw')
  fs.mkdirSync(plain, { recursive: true })
  const model = startScriptedModel(() => ({ text: 'ok' }), [])
  const agent = await launchAgentApp(await listen(model), { home, config: { currentProject: short, recentProjects: [short, long, plain] } })
  const { win } = agent
  try {
    for (const width of [200, 320]) {
      await win.evaluate((w) => {
        const raw = JSON.parse(localStorage.getItem('pi-desktop-ui') || '{"state":{},"version":0}')
        raw.state.sidebarWidth = w
        localStorage.setItem('pi-desktop-ui', JSON.stringify(raw))
      }, width)
      await win.reload()
      const rowNamed = (name: string) => win.locator('.sidebar-project-row').filter({ has: win.getByText(name, { exact: true }) })
      const shortRow = rowNamed('pi-app')
      const longRow = rowNamed(path.basename(long))
      await expect(shortRow.getByTestId('sidebar-branch-trigger')).toBeAttached({ timeout: 30_000 })
      await expect(longRow.getByTestId('sidebar-branch-trigger')).toBeAttached({ timeout: 30_000 })

      await win.mouse.move(900, 500)
      expect(await measure(shortRow), `idle at ${width}px`).toEqual({ nameTruncated: false, chipShown: true, labelEllipsis: true })
      await shortRow.hover()
      expect(await measure(shortRow), `hover at ${width}px`).toEqual({ nameTruncated: false, chipShown: true, labelEllipsis: true })

      if (width === 200) {
        await win.mouse.move(900, 500)
        const m = await measure(longRow)
        expect(m.nameTruncated).toBe(true)
        expect(m.chipShown).toBe(false)
      }
    }

    // A short name leaves most of the row empty; a click there still opens the project.
    const plainRow = win.locator('.sidebar-project-row').filter({ has: win.getByText('hw', { exact: true }) })
    const plainName = plainRow.locator('.sidebar-project-hit')
    await expect(plainName).toHaveAttribute('aria-expanded', 'false')
    const header = plainRow.locator('> div').first()
    const box = (await header.boundingBox())!
    const nameBox = (await plainName.boundingBox())!
    expect(box.x + box.width - 48).toBeGreaterThan(nameBox.x + nameBox.width)
    await win.mouse.click(box.x + box.width - 48, box.y + box.height / 2)
    await expect(plainName).toHaveAttribute('aria-expanded', 'true')
  } finally {
    await agent.close()
    model.close()
  }
})
