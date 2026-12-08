import { unquoteGitPath } from '../../packages/shared/git-path'
import { execFile, execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'path'
import { isWslWindowsPath, windowsPathToWsl } from '@shared/wsl-path'
import { isSshWindowsPath } from './ssh/ssh-exec'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'
import { getAgentRuntimeConfig } from './wsl/runtime-config'
import { runGitInWsl, runGitInWslAsync } from './wsl/git-delegate'

/**
 * Distro whose git should serve `cwd`, or null for the host git. Only workspaces that live on the
 * WSL filesystem (\wsl.localhost\… / \wsl$\…) need Linux git. A Windows-drive workspace is the
 * same repository either way, and host git reads it natively — WSL git would go through the
 * /mnt 9p bridge (a `git status` on a large repo took ~10s) and every call spawns wsl.exe.
 */
function activeWslDistro(cwd: string): string | null {
  const { mode, distro } = getAgentRuntimeConfig()
  return mode === 'wsl' && distro && isWslWindowsPath(cwd) ? distro : null
}

/**
 * Convert a host-side path argument (`\\wsl.localhost\<distro>\...` / `\\wsl$\...`) to the
 * path format expected by the git binary serving `cwd`. When git runs inside WSL, Linux git
 * rejects Windows UNC paths and requires `/home/...` instead.
 */
export function resolveGitPathArg(cwd: string, targetPath: string): string {
  const distro = activeWslDistro(cwd)
  if (!distro) return targetPath
  return windowsPathToWsl(distro, targetPath) || targetPath
}

function gitExecSync(
  cwd: string,
  args: string[],
  opts: { timeout?: number; maxBuffer?: number; input?: string } = {},
): { status: number; stdout: string; stderr: string } {
  const distro = activeWslDistro(cwd)
  if (distro) {
    const r = runGitInWsl(distro, cwd, args, { timeout: opts.timeout, input: opts.input })
    return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
  }
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      timeout: opts.timeout ?? 8000,
      maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
      input: opts.input,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return { status: 0, stdout: stdout ?? '', stderr: '' }
  } catch (e: unknown) {
    const err = e as { status?: number; stdout?: { toString(): string }; stderr?: { toString(): string } }
    return {
      status: typeof err.status === 'number' ? err.status : -1,
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
    }
  }
}

function isNotGitRepo(stderr: string, message: string): boolean {
  const s = `${message}\n${stderr}`.toLowerCase()
  return (
    s.includes('not a git repository') ||
    s.includes('not a git repo') ||
    s.includes('fatal: not a git')
  )
}

/** 工作区是否为 git 仓库（含 .git 目录或文件） */
export function isGitRepository(cwd: string): boolean {
  if (!cwd) return false
  if (isSshWindowsPath(cwd)) return true
  return existsSync(join(cwd, '.git'))
}

export function runGit(
  cwd: string,
  args: string[],
  options?: { timeout?: number; maxBuffer?: number; input?: string },
): { ok: true; stdout: string } | { ok: false; notRepo: boolean; message: string } {
  if (!isGitRepository(cwd)) {
    return { ok: false, notRepo: true, message: mainLabel(getMainUiLanguage(), 'git.notRepo') }
  }
  const r = gitExecSync(cwd, args, options)
  if (r.status !== 0) {
    const message = (r.stderr || r.stdout || '').trim() || mainLabel(getMainUiLanguage(), 'git.commandFailed')
    if (isNotGitRepo(r.stderr, message)) {
      return { ok: false, notRepo: true, message: mainLabel(getMainUiLanguage(), 'git.notRepo') }
    }
    const short = r.stderr.split('\n').find((l: string) => l.trim()) || message.split('\n')[0] || mainLabel(getMainUiLanguage(), 'git.commandFailed')
    return { ok: false, notRepo: false, message: short.slice(0, 500) }
  }
  return { ok: true, stdout: r.stdout ?? '' }
}

/** Raw git run (WSL-aware) with full stdout / stderr; callers interpret the status. */
export async function gitExec(
  cwd: string,
  args: string[],
  opts: { timeout?: number; maxBuffer?: number; input?: string } = {},
): Promise<{ status: number; stdout: string; stderr: string }> {
  const distro = activeWslDistro(cwd)
  if (distro) {
    const r = await runGitInWslAsync(distro, cwd, args, {
      timeout: opts.timeout,
      maxBuffer: opts.maxBuffer,
      input: opts.input,
    })
    return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
  }
  return new Promise((resolve) => {
    const child = execFile('git', args, {
      cwd,
      encoding: 'utf-8',
      timeout: opts.timeout ?? 8000,
      maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const e = error as NodeJS.ErrnoException & { code?: string | number } | null
      resolve({
        status: error ? typeof e?.code === 'number' ? e.code : -1 : 0,
        stdout: stdout ?? '',
        stderr: stderr ?? error?.message ?? '',
      })
    })
    if (opts.input != null) child.stdin?.end(opts.input)
  })
}

export type GitMetadataPaths = { gitDir: string; commonDir: string; indexPath: string }

/** Real git-dir / common-dir / index locations (a worktree's `.git` is only a pointer file). */
export async function resolveGitMetadataPaths(cwd: string): Promise<GitMetadataPaths | null> {
  const r = await gitExec(
    cwd,
    ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--git-path', 'index'],
    { timeout: 5000 },
  )
  if (r.status !== 0) return null
  const [gitDir, commonDir, indexPath] = r.stdout.split(/\r?\n/).map((line) => line.trim())
  if (!gitDir || !commonDir || !indexPath) return null
  return { gitDir, commonDir, indexPath }
}

/** Writes to one git index run one at a time; different indexes (worktrees) stay independent. */
const indexWriteChains = new Map<string, Promise<unknown>>()

async function withIndexWriteLock<T>(cwd: string, task: () => Promise<T>): Promise<T> {
  const paths = await resolveGitMetadataPaths(cwd)
  const raw = paths?.indexPath ?? cwd
  const key = /^[a-zA-Z]:[\\/]|^\\\\/.test(raw) ? raw.replace(/\//g, '\\').toLowerCase() : raw
  const previous = indexWriteChains.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  indexWriteChains.set(key, tail)
  void tail.then(() => {
    if (indexWriteChains.get(key) === tail) indexWriteChains.delete(key)
  })
  return run
}

export async function runGitReadOnly(
  cwd: string,
  args: string[],
  options?: { timeout?: number; maxBuffer?: number },
): Promise<{ ok: true; stdout: string } | { ok: false; notRepo: boolean; message: string }> {
  if (!isGitRepository(cwd)) {
    return { ok: false, notRepo: true, message: mainLabel(getMainUiLanguage(), 'git.notRepo') }
  }
  const r = await gitExec(cwd, ['--no-optional-locks', ...args], options)
  if (r.status !== 0) {
    const message = (r.stderr || r.stdout || '').trim() || mainLabel(getMainUiLanguage(), 'git.commandFailed')
    if (isNotGitRepo(r.stderr, message)) {
      return { ok: false, notRepo: true, message: mainLabel(getMainUiLanguage(), 'git.notRepo') }
    }
    const short = r.stderr.split('\n').find((line) => line.trim()) || message.split('\n')[0] || mainLabel(getMainUiLanguage(), 'git.commandFailed')
    return { ok: false, notRepo: false, message: short.slice(0, 500) }
  }
  return { ok: true, stdout: r.stdout ?? '' }
}

export type GitWorkspaceSnapshot = {
  isRepo: boolean
  branch: string
  raw: string
  stagedRaw: string
  status: string
  log: string
  message?: string
}

const UNTRACKED_DIFF_MAX_BYTES = 256 * 1024
const UNTRACKED_DIFF_MAX_FILES = 64
const UNTRACKED_DIFF_MAX_TOTAL_BYTES = 2 * 1024 * 1024

async function untrackedPatch(
  cwd: string,
  relPath: string,
  remainingBytes: number,
): Promise<{ patch: string; bytes: number }> {
  if (isSshWindowsPath(cwd) || remainingBytes <= 0) return { patch: '', bytes: 0 }
  const abs = join(cwd, relPath)
  try {
    const fileStat = await stat(abs)
    const cap = Math.min(UNTRACKED_DIFF_MAX_BYTES, remainingBytes)
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > cap) return { patch: '', bytes: 0 }
    const buf = await readFile(abs)
    if (buf.includes(0)) return { patch: '', bytes: 0 }
    const text = buf.toString('utf8').replace(/\r\n/g, '\n')
    if (text.length === 0) return { patch: '', bytes: 0 }
    const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text
    const lines = trimmed.split('\n')
    const patch = [
      `diff --git a/${relPath} b/${relPath}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${relPath}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
      '',
    ].join('\n')
    return { patch, bytes: buf.byteLength }
  } catch {
    return { patch: '', bytes: 0 }
  }
}

function untrackedPathsFromStatus(status: string): string[] {
  const out: string[] = []
  for (const line of status.split('\n')) {
    if (!line.startsWith('?? ')) continue
    const path = unquoteGitPath(line.slice(3))
    if (path && !path.endsWith('/')) out.push(path)
  }
  return out
}

async function collectUntrackedPatches(cwd: string, status: string): Promise<string[]> {
  const paths = untrackedPathsFromStatus(status).slice(0, UNTRACKED_DIFF_MAX_FILES)
  if (paths.length === 0) return []
  const extras: string[] = []
  let remaining = UNTRACKED_DIFF_MAX_TOTAL_BYTES
  for (const relPath of paths) {
    if (remaining <= 0) break
    const { patch, bytes } = await untrackedPatch(cwd, relPath, remaining)
    if (patch) {
      extras.push(patch)
      remaining -= bytes
    }
  }
  return extras
}

function parseBranchFromPorcelainStatus(status: string): string | null {
  const firstLine = status.split(/\r?\n/, 1)[0] || ''
  if (!firstLine.startsWith('## ')) return null
  const head = firstLine.slice(3).trim()
  if (!head) return null
  if (/^(?:No commits yet|Initial commit) on /i.test(head)) return ''
  if (/^HEAD(?:\s|$)/.test(head)) return 'HEAD'
  const branch = head.split('...')[0]?.replace(/\s+\[[^\]]*\]$/, '').trim()
  return branch || null
}

export async function readGitWorkspaceSnapshot(cwd: string): Promise<GitWorkspaceSnapshot> {
  if (!isGitRepository(cwd)) {
    return {
      isRepo: false,
      branch: '',
      raw: '',
      stagedRaw: '',
      status: '',
      log: '',
      message: mainLabel(getMainUiLanguage(), 'git.notRepo'),
    }
  }

  const [diffR, stagedR, statusR, logR] = await Promise.all([
    runGitReadOnly(cwd, ['diff'], { timeout: 10000 }),
    runGitReadOnly(cwd, ['diff', '--cached'], { timeout: 10000 }),
    runGitReadOnly(cwd, ['status', '--porcelain', '-b', '-uall'], { timeout: 5000 }),
    runGitReadOnly(cwd, ['log', '--oneline', '-12'], { timeout: 5000 }),
  ])
  const stagedRaw = stagedR.ok ? stagedR.stdout : ''
  const status = statusR.ok ? statusR.stdout : ''
  const log = logR.ok ? logR.stdout.trim() : ''
  let raw = diffR.ok ? diffR.stdout : ''

  if (!diffR.ok && diffR.notRepo) {
    return { isRepo: false, branch: '', raw: '', stagedRaw: '', status: '', log: '', message: diffR.message }
  }

  const parsedBranch = parseBranchFromPorcelainStatus(status)
  let branch = parsedBranch ?? ''
  if (parsedBranch === null) {
    const branchR = await runGitReadOnly(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 3000 })
    branch = branchR.ok ? branchR.stdout.trim() : ''
  }

  const extras = await collectUntrackedPatches(cwd, status)
  if (extras.length) raw = [raw.trimEnd(), ...extras].filter(Boolean).join('\n')

  return { isRepo: true, branch, raw, stagedRaw, status, log }
}

/** Working tree (staged + unstaged + untracked text files) against HEAD, for the phone's review view. */
export async function readGitDiffVsHead(cwd: string): Promise<{ isRepo: boolean; branch: string; raw: string; message?: string }> {
  if (!isGitRepository(cwd)) return { isRepo: false, branch: '', raw: '', message: mainLabel(getMainUiLanguage(), 'git.notRepo') }
  const [headR, statusR] = await Promise.all([
    runGitReadOnly(cwd, ['diff', 'HEAD', '--no-color', '--no-ext-diff'], { timeout: 10000, maxBuffer: 32 * 1024 * 1024 }),
    runGitReadOnly(cwd, ['status', '--porcelain', '-b', '-uall'], { timeout: 5000 }),
  ])
  const statusText = statusR.ok ? statusR.stdout : ''
  const parsedBranch = parseBranchFromPorcelainStatus(statusText)
  let branch = parsedBranch ?? ''
  if (parsedBranch === null) {
    const branchR = await runGitReadOnly(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 3000 })
    branch = branchR.ok ? branchR.stdout.trim() : ''
  }
  let raw = headR.ok ? headR.stdout : ''
  // A repository without commits has no HEAD: show what is staged plus the working tree.
  if (!headR.ok) {
    const [staged, unstaged] = await Promise.all([
      runGitReadOnly(cwd, ['diff', '--cached', '--no-color', '--no-ext-diff'], { timeout: 10000 }),
      runGitReadOnly(cwd, ['diff', '--no-color', '--no-ext-diff'], { timeout: 10000 }),
    ])
    raw = [staged.ok ? staged.stdout : '', unstaged.ok ? unstaged.stdout : ''].filter(Boolean).join('\n')
  }
  const extras = await collectUntrackedPatches(cwd, statusText)
  if (extras.length) raw = [raw.trimEnd(), ...extras].filter(Boolean).join('\n')
  return { isRepo: true, branch, raw }
}

/** 选择性暂存 hunk：patch 来自已读真实 git diff，git apply --cached --recount */
export function stageHunks(
  cwd: string,
  files: { path: string; hunkPatches: string[] }[],
): Promise<{ ok: boolean; error?: string }> {
  return withIndexWriteLock(cwd, async () => {
    for (const f of files) {
      for (const patch of f.hunkPatches) {
        if (!patch || (!patch.startsWith('diff --git') && !patch.startsWith('@@'))) continue
        const r = await gitExec(cwd, ['apply', '--cached', '--recount'], { timeout: 10000, input: patch })
        if (r.status !== 0) {
          return { ok: false, error: (r.stderr || mainLabel(getMainUiLanguage(), 'git.applyFailed')).trim().slice(0, 500) }
        }
      }
    }
    return { ok: true }
  })
}

/** 反向应用 patch 撤销暂存 */
export function unstageHunks(
  cwd: string,
  files: { path: string; hunkPatches: string[] }[],
): Promise<{ ok: boolean; error?: string }> {
  return withIndexWriteLock(cwd, async () => {
    for (const f of files) {
      for (const patch of f.hunkPatches) {
        if (!patch) continue
        const r = await gitExec(cwd, ['apply', '-R', '--cached'], { timeout: 10000, input: patch })
        if (r.status !== 0) {
          return { ok: false, error: (r.stderr || mainLabel(getMainUiLanguage(), 'git.applyReverseFailed')).trim().slice(0, 500) }
        }
      }
    }
    return { ok: true }
  })
}
