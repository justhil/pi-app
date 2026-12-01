import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./wsl/runtime-config', () => ({
  getAgentRuntimeConfig: () => ({ mode: 'host', distro: null }),
}))

import { listRewindCheckpoints } from './pi-rewind-read'

const tempDirs: string[] = []

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-rewind-read-'))
  tempDirs.push(dir)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  writeFileSync(join(dir, 'index.ts'), 'export const v = 1\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  return dir
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('listRewindCheckpoints', () => {
  it('returns empty array without spawning git when no checkpoint refs exist', async () => {
    const dir = makeRepo()
    await expect(listRewindCheckpoints(dir)).resolves.toEqual([])
  })

  it('reads checkpoint metadata in a single async for-each-ref pass and filters by sessionId', async () => {
    const dir = makeRepo()
    const treeSha = execFileSync('git', ['write-tree'], { cwd: dir, encoding: 'utf8' }).trim()
    const msg1 = [
      'pi-checkpoint',
      '',
      'sessionId sess-1',
      'turn 2',
      `worktree-tree ${treeSha}`,
      'trigger tool',
      'toolName edit',
      'description Edited index.ts',
      'branch main',
      'created 2026-08-01T10:00:00.000Z',
    ].join('\n')
    const sha1 = execFileSync('git', ['commit-tree', treeSha], {
      cwd: dir,
      input: msg1,
      encoding: 'utf8',
    }).trim()
    execFileSync('git', ['update-ref', 'refs/pi-checkpoints/cp-1', sha1], { cwd: dir })

    const msg2 = [
      'pi-checkpoint',
      '',
      'sessionId sess-2',
      'turn 1',
      `worktree-tree ${treeSha}`,
      'branch main',
      'created 2026-08-01T11:00:00.000Z',
    ].join('\n')
    const sha2 = execFileSync('git', ['commit-tree', treeSha], {
      cwd: dir,
      input: msg2,
      encoding: 'utf8',
    }).trim()
    execFileSync('git', ['update-ref', 'refs/pi-checkpoints/cp-2', sha2], { cwd: dir })

    const all = await listRewindCheckpoints(dir)
    expect(all).toHaveLength(2)
    expect(all.map((r) => r.id)).toEqual(['cp-2', 'cp-1'])

    const filtered = await listRewindCheckpoints(dir, 'sess-1')
    expect(filtered).toEqual([
      {
        id: 'cp-1',
        sessionId: 'sess-1',
        trigger: 'tool',
        turnIndex: 2,
        toolName: 'edit',
        description: 'Edited index.ts',
        branch: 'main',
        timestamp: Date.parse('2026-08-01T10:00:00.000Z'),
        worktreeTreeSha: treeSha,
      },
    ])
  })
})
