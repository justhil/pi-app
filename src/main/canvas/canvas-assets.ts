import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CanvasBoardPayload } from '@shared/canvas-types'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import { isWslWindowsPath } from '@shared/wsl-path'

export const MAX_CANVAS_ASSET_BYTES = 128 * 1024 * 1024

/**
 * Downscale/transcode oversized desktop raster assets (> remote wire budget, e.g. 16 MiB 4K/8K PNGs)
 * to WebP on the fly for mobile peers, while keeping the lossless desktop asset untouched on disk.
 */
export async function prepareSharedCanvasAssetBytes(
  loaded: { bytes: Uint8Array; mime: string },
  maxBytes: number,
): Promise<{ bytes: Uint8Array; mime: string }> {
  if (loaded.bytes.byteLength <= maxBytes) return loaded
  if (!/^image\/(?:png|jpe?g|webp|bmp|avif)$/i.test(loaded.mime)) {
    throw new Error('asset_too_large')
  }
  const sharpMod = await import('sharp')
  const sharp = sharpMod.default ?? sharpMod
  const src = Buffer.from(loaded.bytes.buffer, loaded.bytes.byteOffset, loaded.bytes.byteLength)
  for (const [dim, quality] of [[4096, 84], [2560, 76], [1920, 68]] as const) {
    const out = await sharp(src, { limitInputPixels: 268_435_456 })
      .rotate()
      .resize({ width: dim, height: dim, fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer()
    if (out.byteLength <= maxBytes) {
      return { bytes: out, mime: 'image/webp' }
    }
  }
  throw new Error('asset_too_large')
}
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
  if (!fileName || /[\\/:\0]/.test(fileName) || fileName === '.' || fileName.includes('..')) {
    return null
  }
  return { scope, fileName }
}

export function formatCanvasAssetUri(scope: string, fileName: string): string {
  return `${CANVAS_ASSET_URI_PREFIX}${scope}/${fileName}`
}

// Uploaded bytes may briefly precede their first patch. A closed or retired
// board must not leave its assets readable through an old mobile URI.
const pendingUploads = new Map<string, { expires: number; shared: boolean }>()

export function managedAssetFile(uri: string, sessionsRoot?: string): string | null {
  const parsed = parseCanvasAssetUri(uri)
  return parsed ? join(getCanvasSessionsRoot(sessionsRoot), parsed.scope, 'assets', parsed.fileName) : null
}

export function isPendingCanvasUpload(uri: string, sessionsRoot?: string, shared = false): boolean {
  const path = managedAssetFile(uri, sessionsRoot)
  const pending = path && pendingUploads.get(path)
  if (!pending) return false
  if (pending.expires > Date.now()) return !shared || pending.shared
  pendingUploads.delete(path)
  return false
}

export function consumeCanvasUploads(refs: Iterable<string>, sessionsRoot?: string): void {
  for (const uri of refs) {
    const path = managedAssetFile(uri, sessionsRoot)
    if (path) pendingUploads.delete(path)
  }
}

export class CanvasUploadRequired extends Error {
  constructor(missing: ReadonlySet<string>) {
    // Echo only the content-id prefixes in the proposed edit, never local paths.
    super(`canvas_upload_required:${[...missing].join(',')}`)
  }
}

/**
 * An inverse edit may reattach a reference just removed by the same connection.
 * These receipts never permit reads or board creation. The instance changes on
 * close/reopen and version replacement. A new attachment by any editor consumes
 * the receipt, even if a different editor removes the same image again later.
 */
export class CanvasAssetUndo {
  private readonly removed = new Map<string, string>()

  mayRestore(board: string, instance: number, ref: string, clientId: string): boolean {
    return this.removed.get(JSON.stringify([board, instance, ref])) === clientId
  }

  changed(
    board: string, instance: number, before: ReadonlySet<string>, after: ReadonlySet<string>, clientId?: string,
  ): void {
    if (this.removed.size > 0) {
      for (const ref of after) {
        if (isCanvasAssetUri(ref)) this.removed.delete(JSON.stringify([board, instance, ref]))
      }
    }
    if (!clientId) return
    for (const ref of before) {
      if (isCanvasAssetUri(ref) && !after.has(ref)) {
        this.removed.set(JSON.stringify([board, instance, ref]), clientId)
        if (this.removed.size > 1024) this.removed.delete(this.removed.keys().next().value!)
      }
    }
  }

  disconnect(clientId: string): void {
    for (const [key, owner] of this.removed) if (owner === clientId) this.removed.delete(key)
  }
}

export function canShareCanvasAsset(
  filePath: string, sessionFile: string | null | undefined, referenced: ReadonlySet<string>, sessionsRoot?: string,
): boolean {
  const raw = filePath.trim()
  return referenced.has(raw) || (parseCanvasAssetUri(raw)?.scope === sessionScopeSlug(sessionFile) &&
    isPendingCanvasUpload(raw, sessionsRoot, true))
}

function isInsideDir(childReal: string, parentReal: string): boolean {
  const c = process.platform === 'win32' ? childReal.toLowerCase() : childReal
  const p = (process.platform === 'win32' ? parentReal.toLowerCase() : parentReal).replace(/[\\/]+$/, '')
  return c === p || c.startsWith(p + sep) || c.startsWith(p + '/')
}

/** A raw path is never a substitute for a board ID, a review grant or an
 * authorized canvas-asset URI. Check the resolved path as well as user input. */
export function isReservedCanvasPath(candidate: string, sessionsRoot?: string): boolean {
  const root = getCanvasSessionsRoot(sessionsRoot)
  const path = resolve(candidate)
  if (isInsideDir(path, FALLBACK_CANVASES_ROOT) ||
      isInsideDir(path, join(dirname(root), 'review-sources'))) return true
  const [scope, kind] = relative(root, path).split(sep)
  return /^(?:unscoped|s-[0-9a-f]{16})$/i.test(scope) && /^(?:boards|assets)$/i.test(kind)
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
  /** A remote peer can reference its upload before the first board patch. */
  sharedUpload?: boolean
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
  const targetDir = input.fallbackAssetsDir
    ? resolve(input.fallbackAssetsDir)
    : join(getCanvasSessionsRoot(input.sessionsRoot), scope, 'assets')
  const prefix = hash.slice(0, 16) + '-'
  const preferred = prefix + sanitizeAssetStem(input.name) + ext
  const reserve = (path: string) => {
    if (!input.fallbackAssetsDir) {
      const now = Date.now()
      for (const [file, upload] of pendingUploads) if (upload.expires <= now) pendingUploads.delete(file)
      pendingUploads.set(path, { expires: now + 120_000, shared: !!input.sharedUpload || !!pendingUploads.get(path)?.shared })
    }
    return path
  }
  // Keep existing human-readable names and URIs. A second name for identical
  // content reuses the first file, after checking the entire digest.
  const absPath = await serializeBoardFile(join(targetDir, hash), async () => {
    await mkdir(targetDir, { recursive: true })
    if (!input.fallbackAssetsDir) {
      const root = await realpath(getCanvasSessionsRoot(input.sessionsRoot))
      if (relative(join(root, scope, 'assets'), await realpath(targetDir)) !== '') throw new Error('invalid_asset_path')
    }
    const candidates = (await readdir(targetDir)).filter(n => n.startsWith(prefix) && n.endsWith(ext))
    for (const name of candidates) {
      const path = join(targetDir, name)
      const reused = await serializeBoardFile(path, async () => {
        const st = await lstat(path).catch(() => null)
        if (!st?.isFile() || st.nlink !== 1 || st.size !== input.bytes.length) return null
        return createHash('sha256').update(await readFile(path)).digest('hex') === hash ? reserve(path) : null
      })
      if (reused) return reused
    }
    const dest = join(targetDir, candidates.includes(preferred) ? prefix + randomUUID() + ext : preferred)
    const tmp = dest + '.' + randomUUID() + '.tmp'
    return serializeBoardFile(dest, async () => {
      try {
        await writeFile(tmp, input.bytes, { flag: 'wx', mode: 0o600 })
        await rename(tmp, dest)
        return reserve(dest)
      } finally {
        await unlink(tmp).catch(() => {})
      }
    })
  })
  const assetPath = input.fallbackAssetsDir ? absPath : formatCanvasAssetUri(scope, basename(absPath))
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
  /** Remote reads require an open shared reference or a pending peer upload. */
  sharedOnly?: boolean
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
  if (input.sharedOnly && !canShareCanvasAsset(raw, input.sessionFile, input.referencedPaths ?? new Set(), input.sessionsRoot)) {
    return null
  }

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
    const [rootReal, candidateReal] = await Promise.all([
      realpath(sessionsRoot).catch(() => null),
      realpath(candidate).catch(() => null),
    ])
    if (!rootReal || !candidateReal || relative(join(rootReal, parsedUri.scope, 'assets', parsedUri.fileName), candidateReal) !== '') {
      return null
    }
    const info = await lstat(candidateReal).catch(() => null)
    if (!info || !info.isFile() || info.nlink !== 1 || info.size > MAX_CANVAS_ASSET_BYTES) return null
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
  if (input.sharedOnly && (isReservedCanvasPath(candidateReal, input.sessionsRoot) ||
      /\.(?:pi-review|canvas\.json)$/i.test(candidateReal))) return null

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
 * Copy only the assets retained by this draft. A missing attachment aborts the
 * promotion before publishing an unusable URI. The old vault remains readable
 * until the board and catalog commit.
 */
export async function migrateSessionAssetVault(
  fromSessionFile: string | null | undefined,
  toSessionFile: string,
  sessionsRoot: string | undefined,
  referencedUris: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const fromScope = sessionScopeSlug(fromSessionFile)
  const toScope = sessionScopeSlug(toSessionFile)
  const rewrites = new Map<string, string>()
  if (fromScope === toScope) return rewrites

  for (const uri of referencedUris) {
    const parsed = parseCanvasAssetUri(uri)
    if (parsed?.scope !== fromScope) continue
    const original = await readCanvasBoardAsset({ filePath: uri, sessionFile: fromSessionFile, sessionsRoot })
    if (!original) throw new Error('draft_asset_unavailable')
    const saved = await saveCanvasBoardAsset({
      bytes: original.bytes, mime: original.mime, name: parsed.fileName.replace(/^[a-f0-9]{16}-/, ''),
      sessionFile: toSessionFile, sessionsRoot,
    })
    rewrites.set(uri, saved.assetPath)
  }
  return rewrites
}

// Atomic rename alone does not order two saves (or a delete) targeting the same file.
const pendingBoardFiles = new Map<string, Promise<unknown>>()

export async function serializeBoardFile<T>(abs: string, write: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? resolve(abs).toLowerCase() : resolve(abs)
  const previous = pendingBoardFiles.get(key)
  const next = previous ? previous.then(write, write) : write()
  pendingBoardFiles.set(key, next)
  try {
    return await next
  } finally {
    if (pendingBoardFiles.get(key) === next) pendingBoardFiles.delete(key)
  }
}
