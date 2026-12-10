import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CanvasBoardPayload } from '@shared/canvas-types'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import { isWslWindowsPath } from '@shared/wsl-path'

export const MAX_CANVAS_ASSET_BYTES = 24 * 1024 * 1024
export const CANVAS_ASSET_URI_PREFIX = 'canvas-asset://'

export function getCanvasSessionsRoot(overrideRoot?: string): string {
  return overrideRoot ? resolve(overrideRoot) : join(homedir(), '.pi', 'desktop', 'canvas-sessions')
}

const FALLBACK_CANVASES_ROOT = join(homedir(), '.pi', 'desktop', 'canvases')

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'application/pdf': '.pdf',
}

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
}

function sanitizeAssetStem(name: string | undefined): string {
  const raw = basename(String(name || 'asset'), extname(String(name || '')))
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32)
  return slug || 'asset'
}

export function inferCanvasAssetMime(filePath: string, fallback = 'application/octet-stream'): string {
  const ext = extname(filePath.split('?')[0]).toLowerCase()
  return EXT_TO_MIME[ext] ?? fallback
}

export function isIngestableCanvasAssetExt(filePath: string): boolean {
  const ext = extname(filePath.split('?')[0]).toLowerCase()
  return ext in EXT_TO_MIME
}

/**
 * Deterministic, path-safe session vault folder name derived from a canonical `sessionFile`
 * (real `.jsonl` path or `draft:<id>` key). Empty/null maps to `unscoped`.
 */
export function sessionScopeSlug(sessionFile?: string | null): string {
  const norm = normalizeSessionFileKey(sessionFile)
  if (!norm) return 'unscoped'
  return `s-${createHash('sha256').update(norm).digest('hex').slice(0, 16)}`
}

export function isCanvasAssetUri(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && raw.trim().startsWith(CANVAS_ASSET_URI_PREFIX)
}

export function parseCanvasAssetUri(raw: string): { scope: string; fileName: string } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith(CANVAS_ASSET_URI_PREFIX)) return null
  const rest = trimmed.slice(CANVAS_ASSET_URI_PREFIX.length)
  const slashIdx = rest.indexOf('/')
  if (slashIdx <= 0 || slashIdx === rest.length - 1) return null
  const scope = rest.slice(0, slashIdx)
  const fileName = rest.slice(slashIdx + 1)
  if (!/^[a-z0-9_-]{1,64}$/i.test(scope)) return null
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName === '.' || fileName === '..' || fileName.includes('..')) {
    return null
  }
  return { scope, fileName }
}

export function formatCanvasAssetUri(scope: string, fileName: string): string {
  return `${CANVAS_ASSET_URI_PREFIX}${scope}/${fileName}`
}

function isInsideDir(childReal: string, parentReal: string): boolean {
  const c = process.platform === 'win32' ? childReal.toLowerCase() : childReal
  const p = (process.platform === 'win32' ? parentReal.toLowerCase() : parentReal).replace(/[\\/]+$/, '')
  return c === p || c.startsWith(p + sep) || c.startsWith(p + '/')
}

/** Collect all local file paths / `canvas-asset://` URIs explicitly referenced by a board's nodes and page frames. */
export function collectReferencedBoardAssetPaths(payload: CanvasBoardPayload): Set<string> {
  const out = new Set<string>()
  for (const node of payload.nodes ?? []) {
    if (node.filePath?.trim()) out.add(node.filePath.trim())
    if (node.compareFilePath?.trim()) out.add(node.compareFilePath.trim())
    if (node.poster?.trim() && !node.poster.startsWith('data:') && !/^https?:/i.test(node.poster)) {
      out.add(node.poster.trim())
    }
  }
  for (const page of payload.pages ?? []) {
    if (page.backgroundFilePath?.trim()) out.add(page.backgroundFilePath.trim())
  }
  return out
}

export interface SaveCanvasBoardAssetInput {
  bytes: Uint8Array
  mime: string
  name?: string
  sessionFile?: string | null
  workspaceRoot?: string | null
  sessionsRoot?: string
  /** Legacy test override */
  fallbackAssetsDir?: string
}

export interface SavedCanvasBoardAsset {
  /** Portable session-scoped URI (`canvas-asset://<scope>/<fileName>`) stored in `.canvas.json`. */
  assetPath: string
  absPath: string
  scope: string
  sha256: string
  size: number
  mime: string
}

/**
 * Persist an image or PDF asset into the caller Session's Managed Asset Vault
 * (`~/.pi/desktop/canvas-sessions/<scope>/assets/<sha256-16>-<stem>.<ext>`).
 * Zero pollution of user Git repositories; content-addressed & atomic write via `.tmp` rename.
 */
export async function saveCanvasBoardAsset(input: SaveCanvasBoardAssetInput): Promise<SavedCanvasBoardAsset> {
  if (!input.bytes || input.bytes.byteLength === 0) {
    throw new Error('empty_asset')
  }
  if (input.bytes.byteLength > MAX_CANVAS_ASSET_BYTES) {
    throw new Error('asset_too_large')
  }
  const normalizedMime = input.mime.trim().toLowerCase().split(';')[0]
  const extFromName = extname(String(input.name || '')).toLowerCase()
  const ext = MIME_TO_EXT[normalizedMime] ?? (EXT_TO_MIME[extFromName] ? extFromName : '.bin')
  const mime = EXT_TO_MIME[ext] ?? (normalizedMime || 'application/octet-stream')

  const scope = sessionScopeSlug(input.sessionFile)
  const hash = createHash('sha256').update(input.bytes).digest('hex')
  const fileName = `${hash.slice(0, 16)}-${sanitizeAssetStem(input.name)}${ext}`

  const targetDir = input.fallbackAssetsDir
    ? resolve(input.fallbackAssetsDir)
    : join(getCanvasSessionsRoot(input.sessionsRoot), scope, 'assets')
  const absPath = join(targetDir, fileName)

  await mkdir(dirname(absPath), { recursive: true })
  const existing = await stat(absPath).catch(() => null)
  if (!existing || !existing.isFile()) {
    const tmp = `${absPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, input.bytes)
    await rename(tmp, absPath)
  }

  const assetPath = input.fallbackAssetsDir ? absPath : formatCanvasAssetUri(scope, fileName)
  return {
    assetPath,
    absPath,
    scope,
    sha256: hash,
    size: input.bytes.byteLength,
    mime,
  }
}

/**
 * Ingest any user-selected or dropped local image/PDF file (from Desktop, Downloads, Pictures,
 * another drive, or inside the workspace) into the current Session's Managed Asset Vault so both
 * Desktop and Mobile can display it cleanly without exposing arbitrary host paths.
 */
export async function ingestLocalFileAsCanvasAsset(input: {
  filePath: string
  sessionFile?: string | null
  workspaceRoot?: string | null
  sessionsRoot?: string
}): Promise<SavedCanvasBoardAsset & { fileName: string }> {
  const raw = String(input.filePath || '').trim()
  if (!raw) throw new Error('empty_path')

  if (isCanvasAssetUri(raw)) {
    const existing = await readCanvasBoardAsset({
      filePath: raw,
      sessionFile: input.sessionFile,
      workspaceRoot: input.workspaceRoot,
      sessionsRoot: input.sessionsRoot,
      allowAnySession: true,
    })
    if (!existing) throw new Error('asset_not_found')
    const saved = await saveCanvasBoardAsset({
      bytes: existing.bytes,
      mime: existing.mime,
      name: basename(existing.absPath),
      sessionFile: input.sessionFile,
      sessionsRoot: input.sessionsRoot,
    })
    return { ...saved, fileName: basename(existing.absPath) }
  }

  const ws = String(input.workspaceRoot ?? '').trim()
  if ((ws && isWslWindowsPath(ws)) || isWslWindowsPath(raw)) {
    const { awaitWslVm } = await import('../wsl/wsl-env')
    await awaitWslVm()
  }

  const candidate = isAbsolute(raw) ? resolve(raw) : ws ? resolve(ws, raw) : ''
  if (!candidate) throw new Error('missing_workspace_root')

  const realTarget = await realpath(candidate).catch(() => null)
  if (!realTarget) throw new Error('file_not_found')

  const info = await stat(realTarget).catch(() => null)
  if (!info || !info.isFile()) throw new Error('not_a_file')
  if (info.size === 0) throw new Error('empty_asset')
  if (info.size > MAX_CANVAS_ASSET_BYTES) throw new Error('asset_too_large')
  if (!isIngestableCanvasAssetExt(realTarget)) throw new Error('unsupported_asset_type')

  const bytes = await readFile(realTarget)
  const mime = inferCanvasAssetMime(realTarget)
  const fileName = basename(realTarget)
  const saved = await saveCanvasBoardAsset({
    bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    mime,
    name: fileName,
    sessionFile: input.sessionFile,
    sessionsRoot: input.sessionsRoot,
  })
  return { ...saved, fileName }
}

export interface ReadCanvasBoardAssetInput {
  filePath: string
  sessionFile?: string | null
  workspaceRoot?: string | null
  /** Paths / URIs explicitly referenced on boards visible to the caller's session (including pinned boards). */
  referencedPaths?: ReadonlySet<string>
  /** True only when Desktop explicitly toggled `showAllSessions: true`. */
  allowAnySession?: boolean
  sessionsRoot?: string
  fallbackCanvasesRoot?: string
}

/**
 * Single-authority Canvas asset reader used by Desktop `canvas.file.read`, Remote `canvas.asset.get`,
 * Chunked `transfer.downloadChunk`, and headless Main-process board rasterization.
 *
 * Strict isolation rules:
 * 1. `canvas-asset://<scope>/<file>`: authorized iff `<scope>` matches caller's session scope,
 *    OR `raw` is in `referencedPaths` (e.g. a pinned board visible to caller), OR `allowAnySession`.
 * 2. `pi-clipboard-*` temp images via `readRemoteAttachment`.
 * 3. Legacy `.pi-canvas/` or workspace files explicitly referenced by a visible board in `workspaceRoot`.
 */
export async function readCanvasBoardAsset(
  input: ReadCanvasBoardAssetInput,
): Promise<{ bytes: Uint8Array; mime: string; absPath: string } | null> {
  const raw = String(input.filePath || '').trim()
  if (!raw || raw.startsWith('data:') || /^https?:/i.test(raw)) return null

  // 1. Managed Session Asset Vault (`canvas-asset://<scope>/<fileName>`)
  const parsedUri = parseCanvasAssetUri(raw)
  if (parsedUri) {
    const callerScope = sessionScopeSlug(input.sessionFile)
    const scopeMatches = parsedUri.scope === callerScope
    const explicitlyReferenced = Boolean(input.referencedPaths?.has(raw))
    if (!scopeMatches && !explicitlyReferenced && !input.allowAnySession) {
      return null
    }
    const sessionsRoot = getCanvasSessionsRoot(input.sessionsRoot)
    const scopeDir = join(sessionsRoot, parsedUri.scope, 'assets')
    const candidate = join(scopeDir, parsedUri.fileName)
    const [scopeDirReal, candidateReal] = await Promise.all([
      realpath(scopeDir).catch(() => null),
      realpath(candidate).catch(() => null),
    ])
    if (!scopeDirReal || !candidateReal || !isInsideDir(candidateReal, scopeDirReal)) {
      return null
    }
    const info = await stat(candidateReal).catch(() => null)
    if (!info || !info.isFile() || info.size > MAX_CANVAS_ASSET_BYTES) return null
    const buf = await readFile(candidateReal)
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      mime: inferCanvasAssetMime(candidateReal),
      absPath: candidateReal,
    }
  }

  // 2. Legacy clipboard temp attachment (`pi-clipboard-*`)
  if (basename(raw).startsWith('pi-clipboard-')) {
    const { readRemoteAttachment } = await import('../clipboard-temp-images')
    let clip: { bytes: Uint8Array; mime: string } | null = null
    try {
      clip = readRemoteAttachment(raw)
    } catch {
      clip = null
    }
    if (clip) return { bytes: clip.bytes, mime: clip.mime, absPath: raw }
  }

  // 3. Legacy workspace `.pi-canvas/` or explicitly referenced workspace/canvases files
  const ws = String(input.workspaceRoot ?? '').trim()
  if ((ws && isWslWindowsPath(ws)) || isWslWindowsPath(raw)) {
    const { awaitWslVm } = await import('../wsl/wsl-env')
    await awaitWslVm()
  }

  const candidate = isAbsolute(raw) ? resolve(raw) : ws ? resolve(ws, raw) : ''
  if (!candidate) return null

  const candidateReal = await realpath(candidate).catch(() => null)
  if (!candidateReal) return null

  const info = await stat(candidateReal).catch(() => null)
  if (!info || !info.isFile() || info.size > MAX_CANVAS_ASSET_BYTES) return null

  const fallbackRootReal = await realpath(input.fallbackCanvasesRoot ?? FALLBACK_CANVASES_ROOT).catch(() => null)
  let allowed = Boolean(fallbackRootReal && isInsideDir(candidateReal, fallbackRootReal))

  // Also allow legacy direct path inside caller's own managed session vault
  if (!allowed) {
    const ownScopeDirReal = await realpath(
      join(getCanvasSessionsRoot(input.sessionsRoot), sessionScopeSlug(input.sessionFile), 'assets'),
    ).catch(() => null)
    if (ownScopeDirReal && isInsideDir(candidateReal, ownScopeDirReal)) {
      allowed = true
    }
  }

  if (!allowed && ws) {
    const wsReal = await realpath(resolve(ws)).catch(() => null)
    if (wsReal && isInsideDir(candidateReal, wsReal)) {
      const piCanvasReal = await realpath(join(wsReal, '.pi-canvas')).catch(() => null)
      if (piCanvasReal && isInsideDir(candidateReal, piCanvasReal)) {
        // Legacy `.pi-canvas/` assets only allowed when referenced by caller's visible boards or allowAnySession
        allowed = Boolean(input.allowAnySession || input.referencedPaths?.has(raw) || !input.referencedPaths)
      }
      if (!allowed && input.referencedPaths && input.referencedPaths.size > 0) {
        const relSlash = relative(wsReal, candidateReal).replace(/\\/g, '/')
        for (const ref of input.referencedPaths) {
          const refTrim = ref.trim()
          const refNorm = refTrim.replace(/\\/g, '/').replace(/^\.\//, '')
          if (refTrim === raw || refNorm === relSlash) {
            allowed = true
            break
          }
          if (!isCanvasAssetUri(refTrim)) {
            const refCand = isAbsolute(refTrim) ? resolve(refTrim) : resolve(ws, refTrim)
            const refReal = await realpath(refCand).catch(() => null)
            if (refReal && refReal === candidateReal) {
              allowed = true
              break
            }
          }
        }
      }
    }
  }

  if (!allowed) return null

  const buf = await readFile(candidateReal)
  return {
    bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    mime: inferCanvasAssetMime(candidateReal),
    absPath: candidateReal,
  }
}

/**
 * Migrate all `canvas-asset://<fromScope>/*` files into `<toScope>` when a draft session
 * materializes into a real `.jsonl` session file, returning a URI rewrite map (`oldUri -> newUri`).
 */
export async function migrateSessionAssetVault(
  fromSessionFile: string | null | undefined,
  toSessionFile: string,
  sessionsRoot?: string,
): Promise<Map<string, string>> {
  const fromScope = sessionScopeSlug(fromSessionFile)
  const toScope = sessionScopeSlug(toSessionFile)
  const rewrites = new Map<string, string>()
  if (fromScope === toScope) return rewrites

  const root = getCanvasSessionsRoot(sessionsRoot)
  const srcDir = join(root, fromScope, 'assets')
  const dstDir = join(root, toScope, 'assets')
  const files = await readdir(srcDir).catch(() => [] as string[])
  if (files.length === 0) return rewrites

  await mkdir(dstDir, { recursive: true })
  for (const name of files) {
    const srcPath = join(srcDir, name)
    const dstPath = join(dstDir, name)
    const st = await stat(srcPath).catch(() => null)
    if (!st || !st.isFile()) continue
    const existsDst = await stat(dstPath).catch(() => null)
    if (!existsDst) {
      await copyFile(srcPath, dstPath).catch(() => {})
    }
    rewrites.set(formatCanvasAssetUri(fromScope, name), formatCanvasAssetUri(toScope, name))
  }
  return rewrites
}

/**
 * Mark-and-sweep GC for unreferenced asset files inside a single session's managed vault.
 * Skips files touched within the last 15 seconds to avoid racing in-flight pastes/uploads.
 */
export async function gcUnusedSessionAssets(
  sessionFile: string | null | undefined,
  referencedUris: ReadonlySet<string>,
  sessionsRoot?: string,
): Promise<number> {
  const scope = sessionScopeSlug(sessionFile)
  const dir = join(getCanvasSessionsRoot(sessionsRoot), scope, 'assets')
  const files = await readdir(dir).catch(() => [] as string[])
  if (files.length === 0) return 0

  const keepNames = new Set<string>()
  for (const uri of referencedUris) {
    const parsed = parseCanvasAssetUri(uri)
    if (parsed && parsed.scope === scope) keepNames.add(parsed.fileName)
  }

  const cutoffMs = Date.now() - 15_000
  let deleted = 0
  for (const name of files) {
    if (keepNames.has(name)) continue
    const full = join(dir, name)
    const st = await stat(full).catch(() => null)
    if (!st || !st.isFile() || st.mtimeMs > cutoffMs) continue
    try {
      await unlink(full)
      deleted++
    } catch {
      /* ignore transient lock */
    }
  }
  return deleted
}

/** Delete a board file ONLY if it resides inside the managed `~/.pi/desktop/canvas-sessions/` storage root. */
export async function deleteManagedCanvasBoardFile(
  filePath: string | null | undefined,
  sessionsRoot?: string,
): Promise<boolean> {
  const raw = String(filePath ?? '').trim()
  if (!raw || !isAbsolute(raw)) return false
  const root = getCanvasSessionsRoot(sessionsRoot)
  const [rootReal, targetReal] = await Promise.all([
    realpath(root).catch(() => null),
    realpath(raw).catch(() => null),
  ])
  if (!rootReal || !targetReal || !isInsideDir(targetReal, rootReal)) return false
  try {
    await unlink(targetReal)
    return true
  } catch {
    return false
  }
}
