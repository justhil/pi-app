import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveExtensionDeleteTarget } from './extension-delete-target'

const dirs: string[] = []
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ext-del-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveExtensionDeleteTarget', () => {
  it('finds global file and folder extensions under the agent extensions folder', async () => {
    const agentDir = scratch()
    mkdirSync(join(agentDir, 'extensions', 'folder-ext'), { recursive: true })
    writeFileSync(join(agentDir, 'extensions', 'single.ts'), '')
    await expect(resolveExtensionDeleteTarget('global:single', { agentDir, cwd: null })).resolves.toBe(join(agentDir, 'extensions', 'single.ts'))
    await expect(resolveExtensionDeleteTarget('global:folder-ext', { agentDir, cwd: null })).resolves.toBe(join(agentDir, 'extensions', 'folder-ext'))
  })

  it('finds project extensions only when a project is open', async () => {
    const cwd = scratch()
    mkdirSync(join(cwd, '.pi', 'extensions'), { recursive: true })
    writeFileSync(join(cwd, '.pi', 'extensions', 'proj.mjs'), '')
    await expect(resolveExtensionDeleteTarget('project:proj', { agentDir: scratch(), cwd })).resolves.toBe(join(cwd, '.pi', 'extensions', 'proj.mjs'))
    await expect(resolveExtensionDeleteTarget('project:proj', { agentDir: scratch(), cwd: null })).resolves.toBeNull()
  })

  it('refuses package ids, path escapes and unknown names', async () => {
    const agentDir = scratch()
    mkdirSync(join(agentDir, 'extensions'), { recursive: true })
    writeFileSync(join(agentDir, 'extensions', 'types.d.ts'), '')
    writeFileSync(join(agentDir, 'extensions', 'notes.md'), '')
    for (const id of ['npm:foo', 'global:..', 'global:../x', 'global:a\\b', 'global:missing', 'global:types.d', 'global:notes', 'global:']) {
      await expect(resolveExtensionDeleteTarget(id, { agentDir, cwd: null })).resolves.toBeNull()
    }
  })
})
