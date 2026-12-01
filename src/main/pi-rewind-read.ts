/**
 * Read pi-rewind git checkpoints asynchronously in a single `git for-each-ref` call
 * (avoids blocking the Electron main thread with N synchronous `git cat-file` processes).
 */
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runGitReadOnly } from './git-workspace'

const REF_PREFIX = 'refs/pi-checkpoints/'
const MAX_CHECKPOINTS = 24
const RECORD_SEP = '\x1e'

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function resolveGitDirFast(cwd: string): Promise<string | null> {
  try {
    const dotGit = join(cwd, '.git')
    const st = await stat(dotGit)
    if (st.isDirectory()) return dotGit
    if (st.isFile()) {
      const line = (await readFile(dotGit, 'utf8')).trim()
      const m = line.match(/^gitdir:\s*(.+)$/i)
      if (m?.[1]) return resolve(cwd, m[1].trim())
    }
  } catch {
    /* ignore */
  }
  return null
}

/** Avoid spawning git on repositories that have never recorded any pi-rewind checkpoint ref. */
async function hasRewindCheckpointRefs(cwd: string): Promise<boolean> {
  const gitDir = await resolveGitDirFast(cwd)
  if (!gitDir) return false
  try {
    if (await pathExists(join(gitDir, 'refs', 'pi-checkpoints'))) return true
    const packedPath = join(gitDir, 'packed-refs')
    if (await pathExists(packedPath)) {
      const content = await readFile(packedPath, 'utf8')
      if (content.includes(REF_PREFIX)) return true
    }
    // Worktrees share common refs under `commondir`.
    const commonFile = join(gitDir, 'commondir')
    if (await pathExists(commonFile)) {
      const commonDir = resolve(gitDir, (await readFile(commonFile, 'utf8')).trim())
      if (await pathExists(join(commonDir, 'refs', 'pi-checkpoints'))) return true
      const commonPacked = join(commonDir, 'packed-refs')
      if ((await pathExists(commonPacked)) && (await readFile(commonPacked, 'utf8')).includes(REF_PREFIX)) {
        return true
      }
    }
  } catch {
    /* fall through to git when uncertain */
    return true
  }
  return false
}

export type RewindCheckpointRow = {
  id: string
  sessionId: string
  trigger: string
  turnIndex: number
  toolName?: string
  description?: string
  branch: string
  timestamp: number
  worktreeTreeSha: string
}

export function parseCheckpointCommitMessage(msg: string, refName: string): RewindCheckpointRow | null {
  const get = (key: string) => msg.match(new RegExp(`^${key} (.+)$`, 'm'))?.[1]?.trim()
  const sid = get('sessionId')
  const turn = get('turn')
  const wt = get('worktree-tree')
  if (!sid || !turn || !wt) return null
  const created = get('created')
  return {
    id: refName,
    sessionId: sid,
    trigger: get('trigger') || 'turn',
    turnIndex: parseInt(turn, 10),
    toolName: get('toolName'),
    description: get('description'),
    branch: get('branch') || 'unknown',
    timestamp: created ? new Date(created).getTime() : 0,
    worktreeTreeSha: wt,
  }
}

/** List recent checkpoints via a single non-blocking `git for-each-ref` call. */
export async function listRewindCheckpoints(cwd: string, sessionId?: string): Promise<RewindCheckpointRow[]> {
  if (!(await hasRewindCheckpointRefs(cwd))) return []
  const listR = await runGitReadOnly(
    cwd,
    [
      'for-each-ref',
      `--count=${MAX_CHECKPOINTS}`,
      '--sort=-committerdate',
      '--format=%(refname)%00%(contents)%1e',
      'refs/pi-checkpoints',
    ],
    { timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
  )
  if (!listR.ok || !listR.stdout) return []

  const out: RewindCheckpointRow[] = []
  for (const rawRecord of listR.stdout.split(RECORD_SEP)) {
    const record = rawRecord.replace(/^\r?\n/, '')
    if (!record) continue
    const nul = record.indexOf('\0')
    if (nul <= 0) continue
    const fullRef = record.slice(0, nul).trim()
    if (!fullRef.startsWith(REF_PREFIX)) continue
    const refShort = fullRef.slice(REF_PREFIX.length)
    const body = record.slice(nul + 1)
    const row = parseCheckpointCommitMessage(body, refShort)
    if (!row) continue
    if (sessionId && row.sessionId !== sessionId) continue
    out.push(row)
  }
  out.sort((a, b) => b.timestamp - a.timestamp)
  return out
}
