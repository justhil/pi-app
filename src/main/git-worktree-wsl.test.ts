import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runtimeConfig: { mode: 'wsl' as 'host' | 'wsl', distro: 'Ubuntu' as string | null },
  runGitInWslAsync: vi.fn(),
  listGitWorktrees: vi.fn(),
  mkdir: vi.fn(async () => undefined),
  readdir: vi.fn(async () => [] as string[]),
  rmdir: vi.fn(async () => undefined),
}))

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    default: { ...actual, mkdir: mocks.mkdir, readdir: mocks.readdir, rmdir: mocks.rmdir },
    mkdir: mocks.mkdir,
    readdir: mocks.readdir,
    rmdir: mocks.rmdir,
  }
})
vi.mock('./wsl/runtime-config', () => ({
  getAgentRuntimeConfig: () => mocks.runtimeConfig,
}))
vi.mock('./wsl/git-delegate', () => ({
  runGitInWsl: vi.fn(),
  runGitInWslAsync: mocks.runGitInWslAsync,
}))
vi.mock('./git-worktrees', () => ({
  listGitWorktrees: mocks.listGitWorktrees,
}))

import { createGitWorktree, removeGitWorktree } from './git-worktree-ops'
import { resolveGitPathArg } from './git-workspace'

const ok = { status: 0, stdout: '', stderr: '' }

describe('WSL worktree operations (#159)', () => {
  beforeEach(() => {
    mocks.runtimeConfig = { mode: 'wsl', distro: 'Ubuntu' }
    mocks.runGitInWslAsync.mockReset()
    mocks.listGitWorktrees.mockReset()
    mocks.mkdir.mockClear()
    mocks.readdir.mockClear()
    mocks.rmdir.mockClear()
    mocks.runGitInWslAsync.mockResolvedValue(ok)
  })

  it('converts a WSL UNC worktree path to a Linux path when removing a worktree', async () => {
    const repoPath = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'
    const wtPath = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo.worktrees\\feat-a'
    mocks.listGitWorktrees.mockResolvedValue({
      ok: true,
      repositoryPath: repoPath,
      trees: [
        { path: repoPath, branch: 'main', isMain: true, detached: false },
        { path: wtPath, branch: 'feat-a', isMain: false, detached: false },
      ],
    })

    const res = await removeGitWorktree(repoPath, wtPath)

    expect(res).toEqual({ ok: true, repositoryPath: repoPath })
    expect(mocks.runGitInWslAsync).toHaveBeenCalledWith(
      'Ubuntu',
      repoPath,
      ['worktree', 'remove', '--force', '/home/alice/repo.worktrees/feat-a'],
      expect.objectContaining({ timeout: 30000 }),
    )
    expect(mocks.readdir).toHaveBeenCalledWith('\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo.worktrees')
    expect(mocks.rmdir).toHaveBeenCalledWith('\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo.worktrees')
  })

  it('converts legacy \\\\wsl$ paths as well when removing a worktree', async () => {
    const repoPath = '\\\\wsl$\\Ubuntu\\home\\alice\\repo'
    const wtPath = '\\\\wsl$\\Ubuntu\\home\\alice\\repo.worktrees\\fix-1'
    mocks.listGitWorktrees.mockResolvedValue({
      ok: true,
      repositoryPath: repoPath,
      trees: [
        { path: repoPath, branch: 'main', isMain: true, detached: false },
        { path: wtPath, branch: 'fix-1', isMain: false, detached: false },
      ],
    })

    const res = await removeGitWorktree(repoPath, wtPath)

    expect(res.ok).toBe(true)
    expect(mocks.runGitInWslAsync).toHaveBeenCalledWith(
      'Ubuntu',
      repoPath,
      ['worktree', 'remove', '--force', '/home/alice/repo.worktrees/fix-1'],
      expect.any(Object),
    )
  })

  it('converts the target path to a Linux path when creating a WSL worktree while returning the host UNC path', async () => {
    const repoPath = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'
    mocks.listGitWorktrees.mockResolvedValue({
      ok: true,
      repositoryPath: repoPath,
      trees: [{ path: repoPath, branch: 'main', isMain: true, detached: false }],
    })
    mocks.runGitInWslAsync.mockImplementation(async (_distro: string, _cwd: string, args: string[]) => {
      if (args[0] === 'show-ref') return { status: 1, stdout: '', stderr: '' }
      return ok
    })

    const res = await createGitWorktree(repoPath, 'feat/wsl-wt')

    expect(res).toEqual({
      ok: true,
      path: '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo.worktrees\\feat-wsl-wt',
      branch: 'feat/wsl-wt',
    })
    expect(mocks.mkdir).toHaveBeenCalledWith('\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo.worktrees', { recursive: true })
    expect(mocks.runGitInWslAsync).toHaveBeenCalledWith(
      'Ubuntu',
      repoPath,
      ['worktree', 'add', '-b', 'feat/wsl-wt', '/home/alice/repo.worktrees/feat-wsl-wt'],
      expect.objectContaining({ timeout: 30000 }),
    )
  })

  it('keeps paths unchanged for host git and Windows-drive repositories under WSL mode', () => {
    const winRepo = 'D:\\workspace\\pi-app'
    const winWt = 'D:\\workspace\\pi-app.worktrees\\feat'
    expect(resolveGitPathArg(winRepo, winWt)).toBe(winWt)

    mocks.runtimeConfig = { mode: 'host', distro: null }
    const uncRepo = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'
    const uncWt = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo.worktrees\\feat'
    expect(resolveGitPathArg(uncRepo, uncWt)).toBe(uncWt)
  })
})
