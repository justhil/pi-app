import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, join, relative, sep } from 'path'
import { promisify } from 'util'
import type {
  WorkspaceFsSearchEntry,
  WorkspaceFsSearchRequest,
  WorkspaceFsSearchResponse,
} from '@shared/ipc-contract'
import { resolvePathUnderWorkspace } from './workspace-fs'
import { getActiveAgentDir } from '../extension-compat/active-dirs'

const execFileAsync = promisify(execFile)
const FD_ENUMERATION_LIMIT = 1000
const SEARCH_RESULT_LIMIT = 20
const SEARCH_TIMEOUT_MS = 2500

let cachedFdExecutable: string | null | undefined
let warnedSearchFailure = false

export function clearWorkspaceFileSearchCaches(): void {
  cachedFdExecutable = undefined
  warnedSearchFailure = false
}

export interface WorkspaceFileSearchQuery {
  ok: true
  scopeAbs: string
  scopePrefix: string
  query: string
}

export async function buildWorkspaceFileSearchQuery(
  workspaceRoot: string,
  inputQuery: string,
): Promise<WorkspaceFileSearchQuery | { ok: false; error: 'missing_root' | 'outside_workspace' | 'search_failed' }> {
  if (!workspaceRoot.trim()) return { ok: false, error: 'missing_root' }
  const normalized = inputQuery.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    return { ok: false, error: 'outside_workspace' }
  }
  const slash = normalized.lastIndexOf('/')
  const scope = slash >= 0 ? normalized.slice(0, slash) : ''
  const query = slash >= 0 ? normalized.slice(slash + 1) : normalized
  if (scope.split('/').some((part) => part === '..')) {
    return { ok: false, error: 'outside_workspace' }
  }
  const resolved = await resolvePathUnderWorkspace(workspaceRoot, scope || '.')
  if (!resolved.ok) {
    return {
      ok: false,
      error: resolved.error === 'missing_root' ? 'missing_root' : 'outside_workspace',
    }
  }
  try {
    if (!(await stat(resolved.abs)).isDirectory()) return { ok: false, error: 'search_failed' }
  } catch {
    return { ok: false, error: 'search_failed' }
  }
  const scopePrefix = scope ? `${scope.replace(/^\.\//, '').replace(/\/+$/, '')}/` : ''
  return { ok: true, scopeAbs: resolved.abs, scopePrefix, query }
}

export function scoreWorkspaceFileSearchEntry(entry: WorkspaceFsSearchEntry, query: string): number {
  if (!query) return entry.isDirectory ? 10 : 0
  const normalizedQuery = query.toLocaleLowerCase()
  const name = entry.name.toLocaleLowerCase()
  const path = entry.path.toLocaleLowerCase()
  let score = 0
  if (name === normalizedQuery) score = 100
  else if (name.startsWith(normalizedQuery)) score = 80
  else if (name.includes(normalizedQuery)) score = 50
  else if (path.includes(normalizedQuery)) score = 30
  return score > 0 && entry.isDirectory ? score + 10 : score
}

export function rankWorkspaceFileSearchEntries(
  entries: WorkspaceFsSearchEntry[],
  query: string,
  maxResults = SEARCH_RESULT_LIMIT,
): WorkspaceFsSearchEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, score: scoreWorkspaceFileSearchEntry(entry, query) }))
    .filter((item) => !query || item.score > 0)
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      const pathOrder = a.entry.path.localeCompare(b.entry.path, undefined, { sensitivity: 'base' })
      return pathOrder || a.index - b.index
    })
    .slice(0, Math.min(Math.max(1, maxResults), SEARCH_RESULT_LIMIT))
    .map((item) => item.entry)
}

async function verifyFdExecutable(candidate: string): Promise<boolean> {
  try {
    await execFileAsync(candidate, ['--version'], {
      windowsHide: true,
      timeout: 1500,
    })
    return true
  } catch {
    return false
  }
}

export async function resolveFdExecutable(): Promise<string | null> {
  if (cachedFdExecutable !== undefined) return cachedFdExecutable
  const agentDir = process.env.PI_CODING_AGENT_DIR || getActiveAgentDir()
  const managed = join(agentDir, 'bin', process.platform === 'win32' ? 'fd.exe' : 'fd')
  if (existsSync(managed)) {
    cachedFdExecutable = managed
    return managed
  }
  for (const candidate of ['fd', 'fdfind']) {
    if (await verifyFdExecutable(candidate)) {
      cachedFdExecutable = candidate
      return candidate
    }
  }
  cachedFdExecutable = null
  return null
}

function collectParentDirectoryEntries(
  rel: string,
  scopePrefix: string,
  needle: string,
  seenDirs: Set<string>,
  out: WorkspaceFsSearchEntry[],
): void {
  if (!rel.includes('/')) return
  let dir = ''
  for (const part of rel.split('/').slice(0, -1)) {
    dir = dir ? `${dir}/${part}` : part
    if (seenDirs.has(dir)) continue
    seenDirs.add(dir)
    const fullDir = `${scopePrefix}${dir}`
    if (!needle || fullDir.toLocaleLowerCase().includes(needle)) {
      out.push({ path: fullDir, name: basename(fullDir), isDirectory: true })
    }
  }
}

async function searchViaGitLsFiles(
  scoped: WorkspaceFileSearchQuery,
  req: WorkspaceFsSearchRequest,
): Promise<WorkspaceFsSearchResponse | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', scoped.scopeAbs, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { encoding: 'utf8', windowsHide: true, timeout: SEARCH_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
    )
    const needle = scoped.query.toLocaleLowerCase()
    const seenDirs = new Set<string>()
    const entries: WorkspaceFsSearchEntry[] = []
    for (const raw of stdout.split('\0')) {
      const rel = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      if (!rel || rel === '.git' || rel.startsWith('.git/')) continue
      collectParentDirectoryEntries(rel, scoped.scopePrefix, needle, seenDirs, entries)
      const fullPath = `${scoped.scopePrefix}${rel}`
      if (!needle || fullPath.toLocaleLowerCase().includes(needle)) {
        entries.push({ path: fullPath, name: basename(fullPath), isDirectory: false })
      }
      if (entries.length >= FD_ENUMERATION_LIMIT) break
    }
    return { ok: true, entries: rankWorkspaceFileSearchEntries(entries, scoped.query, req.maxResults) }
  } catch {
    return null
  }
}

/** Folders a plain directory walk never enters: VCS data and the usual heavy dependency/build trees. */
const WALK_SKIP_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.turbo', '.cache'])
const WALK_VISIT_LIMIT = 20_000

/**
 * Last resort when neither fd nor git can list the folder (fd missing, not a repo): a bounded
 * breadth-first walk in Node, so `@` completion still works in any folder. Symlinks are not followed.
 */
export async function searchViaDirectoryWalk(
  scoped: WorkspaceFileSearchQuery,
  req: WorkspaceFsSearchRequest,
): Promise<WorkspaceFsSearchResponse> {
  const needle = scoped.query.toLocaleLowerCase()
  const deadline = Date.now() + SEARCH_TIMEOUT_MS
  const entries: WorkspaceFsSearchEntry[] = []
  const queue: string[] = ['']
  let visited = 0
  while (queue.length > 0 && entries.length < FD_ENUMERATION_LIMIT && visited < WALK_VISIT_LIMIT && Date.now() < deadline) {
    const rel = queue.shift() as string
    let dirents
    try {
      dirents = await readdir(rel ? join(scoped.scopeAbs, ...rel.split('/')) : scoped.scopeAbs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      visited += 1
      if (dirent.isSymbolicLink()) continue
      const isDirectory = dirent.isDirectory()
      if (!isDirectory && !dirent.isFile()) continue
      if (isDirectory && WALK_SKIP_DIRS.has(dirent.name)) continue
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name
      if (isDirectory) queue.push(childRel)
      const fullPath = `${scoped.scopePrefix}${childRel}`
      if (!needle || fullPath.toLocaleLowerCase().includes(needle)) {
        entries.push({ path: fullPath, name: dirent.name, isDirectory })
        if (entries.length >= FD_ENUMERATION_LIMIT) break
      }
    }
  }
  return { ok: true, entries: rankWorkspaceFileSearchEntries(entries, scoped.query, req.maxResults) }
}

export async function workspaceFsSearch(
  req: WorkspaceFsSearchRequest,
): Promise<WorkspaceFsSearchResponse> {
  const scoped = await buildWorkspaceFileSearchQuery(String(req.workspaceRoot || ''), String(req.query || ''))
  if (!scoped.ok) return { ok: false, entries: [], error: scoped.error }
  const fd = await resolveFdExecutable()
  if (!fd) {
    // Without fd: git's file list (fast, honours .gitignore), else a bounded directory walk.
    return (await searchViaGitLsFiles(scoped, req)) ?? (await searchViaDirectoryWalk(scoped, req))
  }

  const args = [
    '--base-directory',
    scoped.scopeAbs,
    '--max-results',
    String(FD_ENUMERATION_LIMIT),
    '--type',
    'file',
    '--type',
    'directory',
    '--follow',
    '--hidden',
    '--exclude',
    '.git',
    '--path-separator',
    '/',
  ]
  if (scoped.query) args.push('--fixed-strings', '--ignore-case', '--full-path', scoped.query)
  else args.push('.')

  try {
    const { stdout } = await execFileAsync(fd, args, {
      cwd: scoped.scopeAbs,
      encoding: 'utf8',
      windowsHide: true,
      timeout: SEARCH_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    })
    const rootResolved = await resolvePathUnderWorkspace(req.workspaceRoot, '.')
    if (!rootResolved.ok) {
      return {
        ok: false,
        entries: [],
        error: rootResolved.error === 'missing_root' ? 'missing_root' : 'outside_workspace',
      }
    }
    const entries: WorkspaceFsSearchEntry[] = []
    for (const raw of stdout.split(/\r?\n/)) {
      const relativeFromScope = raw.replace(/^\.\//, '').replace(/\\/g, '/').replace(/\/$/, '')
      if (!relativeFromScope) continue
      const relativePath = `${scoped.scopePrefix}${relativeFromScope}`.replace(/^\.\//, '')
      if (relativePath === '.git' || relativePath.startsWith('.git/')) continue
      const resolved = await resolvePathUnderWorkspace(req.workspaceRoot, relativePath)
      if (!resolved.ok) continue
      try {
        const pathFromRoot = relative(rootResolved.abs, resolved.abs).split(sep).join('/')
        if (!pathFromRoot || pathFromRoot.startsWith('../')) continue
        const isDirectory = (await stat(resolved.abs)).isDirectory()
        entries.push({
          path: relativePath,
          name: basename(relativePath),
          isDirectory,
        })
      } catch {
        continue
      }
    }
    return {
      ok: true,
      entries: rankWorkspaceFileSearchEntries(entries, scoped.query, req.maxResults),
    }
  } catch (error) {
    if (!warnedSearchFailure) {
      warnedSearchFailure = true
      console.warn('[workspace.fs.search] fd search failed:', error)
    }
    // A broken or blocked fd must not take `@` completion down with it.
    return (await searchViaGitLsFiles(scoped, req)) ?? (await searchViaDirectoryWalk(scoped, req))
  }
}
