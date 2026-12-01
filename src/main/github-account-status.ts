/**
 * Which GitHub account this computer is signed in to, as the agent's own `git` / `gh` commands
 * see it. Read-only: `gh auth status` and `git config`, never the token itself.
 */
import { execFile } from 'node:child_process'

export type GitHubAccount = {
  host: string
  login: string
  active: boolean
  ok: boolean
  tokenSource?: string
  scopes: string[]
  gitProtocol?: string
}

export type GitHubAccountStatus = {
  gh: { installed: boolean; version?: string; accounts: GitHubAccount[]; error?: string }
  git: { installed: boolean; userName?: string; userEmail?: string; credentialHelper?: string }
}

type RunResult = { code: number; stdout: string; stderr: string; missing?: boolean }
export type Runner = (cmd: string, args: string[]) => Promise<RunResult>

const hostRun: Runner = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      resolve({
        code,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        missing: (error as NodeJS.ErrnoException | null)?.code === 'ENOENT',
      })
    })
  })

async function resolveRuntimeRunner(): Promise<Runner> {
  try {
    const [{ getAgentRuntimeConfig }, { runWslDistroAsync }] = await Promise.all([
      import('./wsl/runtime-config'),
      import('./wsl/wsl-exec'),
    ])
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      const distro = runtime.distro
      return async (cmd, args) => {
        const res = await runWslDistroAsync(distro, [cmd, ...args], {
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
        })
        const code = res.status ?? 1
        const missing =
          code === 127 ||
          /(?:command not found|No such file or directory|not found in \$PATH)/i.test(res.stderr)
        return { code, stdout: res.stdout, stderr: res.stderr, missing }
      }
    }
  } catch {
    /* fall back to host runner when config store is unavailable */
  }
  return hostRun
}

/** `gh auth status --json hosts` (newer gh): `{ hosts: { "github.com": [{ login, state, active, tokenSource, scopes }] } }`. */
export function parseGhAuthStatusJson(text: string): GitHubAccount[] | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  const hosts = (data as { hosts?: unknown })?.hosts
  if (!hosts || typeof hosts !== 'object') return null
  const out: GitHubAccount[] = []
  for (const [host, entries] of Object.entries(hosts as Record<string, unknown>)) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries as Array<Record<string, unknown>>) {
      if (!entry || typeof entry.login !== 'string') continue
      out.push({
        host: typeof entry.host === 'string' ? entry.host : host,
        login: entry.login,
        active: entry.active === true,
        ok: entry.state === 'success',
        tokenSource: typeof entry.tokenSource === 'string' ? entry.tokenSource : undefined,
        scopes: typeof entry.scopes === 'string' ? entry.scopes.split(',').map((s) => s.trim()).filter(Boolean) : [],
        gitProtocol: typeof entry.gitProtocol === 'string' ? entry.gitProtocol : undefined,
      })
    }
  }
  return out
}

/** Older gh prints "Logged in to github.com account NAME (keyring)" or "... as NAME (...)". */
export function parseGhAuthStatusText(text: string): GitHubAccount[] {
  const out: GitHubAccount[] = []
  const re = /Logged in to (\S+) (?:account|as) (\S+?)(?: \(([^)]+)\))?\s*$/gm
  for (const m of text.matchAll(re)) {
    out.push({ host: m[1], login: m[2], active: out.length === 0, ok: true, tokenSource: m[3], scopes: [] })
  }
  return out
}

async function readGh(runner: Runner): Promise<GitHubAccountStatus['gh']> {
  const version = await runner('gh', ['--version'])
  if (version.missing) return { installed: false, accounts: [] }
  const versionText = /gh version (\S+)/.exec(version.stdout)?.[1]
  const json = await runner('gh', ['auth', 'status', '--json', 'hosts'])
  const parsed = parseGhAuthStatusJson(json.stdout)
  if (parsed) return { installed: true, version: versionText, accounts: parsed }
  const text = await runner('gh', ['auth', 'status'])
  const output = `${text.stdout}\n${text.stderr}`
  const accounts = parseGhAuthStatusText(output)
  const failed = accounts.length === 0 && text.code !== 0 && !/not logged in/i.test(output)
  return {
    installed: true,
    version: versionText,
    accounts,
    ...(failed ? { error: output.trim().split('\n')[0]?.slice(0, 300) } : {}),
  }
}

async function readGit(runner: Runner): Promise<GitHubAccountStatus['git']> {
  const get = async (key: string): Promise<string | undefined | null> => {
    const r = await runner('git', ['config', '--get', key])
    if (r.missing) return null
    return r.code === 0 ? r.stdout.trim() || undefined : undefined
  }
  const userName = await get('user.name')
  if (userName === null) return { installed: false }
  const [userEmail, credentialHelper] = await Promise.all([
    get('user.email'),
    get('credential.helper'),
  ])
  return {
    installed: true,
    userName,
    userEmail: userEmail ?? undefined,
    credentialHelper: credentialHelper ?? undefined,
  }
}

export async function readGitHubAccountStatus(runner?: Runner): Promise<GitHubAccountStatus> {
  const activeRunner = runner ?? (await resolveRuntimeRunner())
  const [gh, git] = await Promise.all([readGh(activeRunner), readGit(activeRunner)])
  return { gh, git }
}
