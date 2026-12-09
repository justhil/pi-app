import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CanvasBoardPayload } from '@shared/canvas-types'
import { isWslWindowsPath } from '@shared/wsl-path'

export const MAX_CANVAS_ASSET_BYTES = 16 * 1024 * 1024
const FALLBACK_ASSETS_DIR = join(homedir(), '.pi', 'desktop', 'canvases', 'assets')
const FALLBACK_CANVASES_ROOT = join(homedir(), '.pi', 'desktop', 'canvases')

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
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

function isInsideDir(childReal: string, parentReal: string): boolean {
  const c = process.platform === 'win32' ? childReal.toLowerCase() : childReal
  const p = (process.platform === 'win32' ? parentReal.toLowerCase() : parentReal).replace(/[\\/]+$/, '')
  return c === p || c.startsWith(p + sep) || c.startsWith(p + '/')
}

/** Collect all local file paths explicitly referenced by a board's nodes and page frames. */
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
  workspaceRoot?: string | null
  fallbackAssetsDir?: string
}

export interface SavedCanvasBoardAsset {
  /** Path stored in `.canvas.json` (workspace-relative `.pi-canvas/assets/...` when inside a workspace, else absolute). */
  assetPath: string
  absPath: string
  sha256: string
  size: number
  mime: string
}

/**
 * Persist an image or PDF page asset for a `.canvas.json` board so it never expires with clipboard temp TTL.
 * Content-addressed by SHA-256 prefix and written atomically via `.tmp` rename.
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

  const ws = String(input.workspaceRoot ?? '').trim()
  if (ws && isWslWindowsPath(ws)) {
    const { awaitWslVm } = await import('../wsl/wsl-env')
    await awaitWslVm()
  }

  const hash = createHash('sha256').update(input.bytes).digest('hex')
  const fileName = `${hash.slice(0, 16)}-${sanitizeAssetStem(input.name)}${ext}`
  const targetDir = ws
    ? join(resolve(ws), '.pi-canvas', 'assets')
    : (input.fallbackAssetsDir ?? FALLBACK_ASSETS_DIR)
  const absPath = join(targetDir, fileName)

  await mkdir(dirname(absPath), { recursive: true })
  const existing = await stat(absPath).catch(() => null)
  if (!existing || !existing.isFile()) {
    const tmp = `${absPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, input.bytes)
    await rename(tmp, absPath)
  }

  const assetPath = ws ? `.pi-canvas/assets/${fileName}` : absPath
  return {
    assetPath,
    absPath,
    sha256: hash,
    size: input.bytes.byteLength,
    mime,
  }
}

export interface ReadCanvasBoardAssetInput {
  filePath: string
  workspaceRoot?: string | null
  /** Paths explicitly referenced on open boards for this workspace/session. */
  referencedPaths?: ReadonlySet<string>
  fallbackCanvasesRoot?: string
}

/**
 * Safely read a board image/asset for remote mobile display or Main-process headless board rasterization.
 * Strict confinement:
 * 1. Clipboard temp images (`pi-clipboard-*`) via `readRemoteAttachment`.
 * 2. Dedicated `.pi-canvas/` under the authorized workspace or `~/.pi/desktop/canvases/`.
 * 3. Workspace-internal files that are explicitly referenced by an open board in that workspace.
 */
export async function readCanvasBoardAsset(
  input: ReadCanvasBoardAssetInput,
): Promise<{ bytes: Uint8Array; mime: string; absPath: string } | null> {
  const raw = String(input.filePath || '').trim()
  if (!raw || raw.startsWith('data:') || /^https?:/i.test(raw)) return null

  // 1. Check clipboard temp attachment first if it looks like a clipboard temp image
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

  if (!allowed && ws) {
    const wsReal = await realpath(resolve(ws)).catch(() => null)
    if (wsReal && isInsideDir(candidateReal, wsReal)) {
      const piCanvasReal = await realpath(join(wsReal, '.pi-canvas')).catch(() => null)
      if (piCanvasReal && isInsideDir(candidateReal, piCanvasReal)) {
        allowed = true
      } else if (input.referencedPaths && input.referencedPaths.size > 0) {
        const relSlash = relative(wsReal, candidateReal).replace(/\\/g, '/')
        for (const ref of input.referencedPaths) {
          const refTrim = ref.trim()
          const refNorm = refTrim.replace(/\\/g, '/').replace(/^\.\//, '')
          if (refTrim === raw || refNorm === relSlash) {
            allowed = true
            break
          }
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

  if (!allowed) return null

  const buf = await readFile(candidateReal)
  return {
    bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    mime: inferCanvasAssetMime(candidateReal),
    absPath: candidateReal,
  }
}
