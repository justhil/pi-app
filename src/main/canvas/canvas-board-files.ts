import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { BrowserWindow, OpenDialogOptions, SaveDialogOptions } from 'electron'
import type { CanvasBoardDocumentV1, CanvasBoardPayload } from '@shared/canvas-types'
import { getCanvasSessionsRoot, isReservedCanvasPath, serializeBoardFile, sessionScopeSlug } from './canvas-assets'
import { retainedBoard } from './canvas-library'
import { resolvePathUnderWorkspace } from '../workspace-fs'

const MAX_BOARD_DOC_BYTES = 64 * 1024 * 1024
const FALLBACK_DIR = join(homedir(), '.pi', 'desktop', 'canvases')

/** Track recent write hashes per absolute file path to avoid self-triggered file watcher echo loops. */
const lastWrittenHashByPath = new Map<string, string>()

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

export function wasJustWrittenByCanvas(absPath: string, content: string): boolean {
  const prev = lastWrittenHashByPath.get(resolve(absPath))
  if (!prev) return false
  return prev === sha256(content)
}

export function rememberCanvasBoardWrite(absPath: string, hash: string): void {
  lastWrittenHashByPath.set(resolve(absPath), hash)
}

function sanitizeSlug(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42)
  return cleaned || 'board'
}

function shortStableId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(-10)
  return cleaned || createHash('sha1').update(id).digest('hex').slice(0, 8)
}

function ensureCanvasExtension(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.canvas.json')) return filePath
  if (lower.endsWith('.json')) return `${filePath.slice(0, -5)}.canvas.json`
  return `${filePath}.canvas.json`
}

export function canvasSessionBoardsDir(sessionFile?: string | null, sessionsRoot?: string): string {
  return join(getCanvasSessionsRoot(sessionsRoot), sessionScopeSlug(sessionFile), 'boards')
}

export function defaultCanvasBoardFilePath(input: {
  id: string
  title: string
  sessionFile?: string | null
  workspaceRoot?: string | null
  sessionsRoot?: string
}): string {
  // Different model IDs often share a suffix. Never choose a writable path by that suffix.
  const fileName = `${sanitizeSlug(input.title)}-${sha256(input.id).slice(0, 24)}.canvas.json`
  return join(canvasSessionBoardsDir(input.sessionFile, input.sessionsRoot), fileName)
}

async function resolveSavePath(input: {
  filePath?: string | null
  id: string
  title: string
  sessionFile?: string | null
  workspaceRoot?: string | null
  sessionsRoot?: string
}): Promise<{ ok: true; abs: string } | { ok: false; error: string }> {
  const raw = String(input.filePath ?? '').trim()
  if (!raw) {
    return {
      ok: true,
      abs: defaultCanvasBoardFilePath({
        id: input.id,
        title: input.title,
        sessionFile: input.sessionFile,
        workspaceRoot: input.workspaceRoot,
        sessionsRoot: input.sessionsRoot,
      }),
    }
  }
  const normalized = ensureCanvasExtension(raw)
  const ws = String(input.workspaceRoot ?? '').trim()
  if (!isAbsolute(normalized)) {
    if (!ws) return { ok: false, error: 'missing_workspace_root' }
    const resolved = await resolvePathUnderWorkspace(ws, normalized)
    return resolved.ok ? { ok: true, abs: resolved.abs } : { ok: false, error: resolved.error }
  }
  // Allow saving inside workspace, ~/.pi, or an explicit user-chosen absolute path ending with .canvas.json
  return { ok: true, abs: resolve(normalized) }
}

/**
 * Atomically write a human-readable, Git-friendly `.canvas.json` board file
 * (write to sibling `.tmp` then rename) so crashes never corrupt user handwriting.
 */
export async function saveCanvasBoardDocument(req: {
  id: string
  title: string
  subtitle?: string
  payload: CanvasBoardPayload
  filePath?: string | null
  sessionFile?: string | null
  workspaceRoot?: string | null
  sessionsRoot?: string
  /** The catalog's recovery copy must stay in the intended session vault. */
  managedOnly?: boolean
  /** Keep a complete sibling temporary file until the catalog is ready to commit. */
  stageForCatalog?: string
  /** Auto-saving a user-selected export must not overwrite an external edit. */
  expectedLinkHash?: string | null
}): Promise<{ ok: boolean; filePath?: string; bytes?: number; hash?: string; error?: string }> {
  if (!Array.isArray(req.payload?.nodes) || req.payload.nodes.some(n => !n || typeof n !== 'object') ||
      (req.payload.pages !== undefined && !Array.isArray(req.payload.pages))) return { ok: false, error: 'invalid_board_document' }
  const target = await resolveSavePath({
    filePath: req.filePath ?? req.payload.filePath,
    id: req.id,
    title: req.title,
    sessionFile: req.sessionFile,
    workspaceRoot: req.workspaceRoot,
    sessionsRoot: req.sessionsRoot,
  })
  if (!target.ok) return { ok: false, error: target.error }

  const abs = target.abs
  const external = !req.managedOnly && !!(req.filePath ?? req.payload.filePath)?.trim()
  if (external && isReservedCanvasPath(abs, req.sessionsRoot)) return { ok: false, error: 'reserved_path' }
  return serializeBoardFile(abs, async () => {
    const doc: CanvasBoardDocumentV1 & { sessionFile?: string | null; workspaceRoot?: string | null } = {
      version: 1,
      id: req.id,
      title: req.title,
      ...(req.subtitle ? { subtitle: req.subtitle } : {}),
      ...(req.sessionFile !== undefined ? { sessionFile: req.sessionFile } : {}),
      ...(req.workspaceRoot !== undefined ? { workspaceRoot: req.workspaceRoot } : {}),
      updatedAt: Date.now(),
      payload: {
        ...retainedBoard(req.payload),
        filePath: abs,
      },
    }
    const json = `${JSON.stringify(doc, null, 2)}\n`
    const byteLen = Buffer.byteLength(json, 'utf8')
    if (byteLen > MAX_BOARD_DOC_BYTES) {
      return { ok: false, error: 'board_document_too_large' }
    }

    if (req.stageForCatalog && (!req.managedOnly || !/^[a-f0-9-]{36}$/.test(req.stageForCatalog))) {
      return { ok: false, error: 'invalid_catalog_write' }
    }
    const tmpPath = `${abs}.${req.stageForCatalog ?? randomUUID()}.tmp`
    try {
      if (req.managedOnly && relative(canvasSessionBoardsDir(req.sessionFile, req.sessionsRoot), dirname(abs)) !== '') {
        return { ok: false, error: 'not_managed' }
      }
      await mkdir(dirname(abs), { recursive: true })
      if (external && isReservedCanvasPath(join(await realpath(dirname(abs)), basename(abs)), req.sessionsRoot)) {
        return { ok: false, error: 'reserved_path' }
      }
      if (req.expectedLinkHash !== undefined) {
        const exists = await lstat(abs).catch(error => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (exists) {
          const prior = await openCanvasBoardDocument({ filePath: abs, allowAnyPath: true })
          // A successful Save As or an earlier attempt whose catalog failed may
          // have advanced this exact external copy in the same process.
          if (!exists.isFile() || prior.document?.id !== req.id || !prior.hash ||
            (req.expectedLinkHash !== prior.hash && lastWrittenHashByPath.get(abs) !== prior.hash)) {
            return { ok: false, error: 'canvas_external_changed' }
          }
        } else if (req.expectedLinkHash) return { ok: false, error: 'canvas_external_changed' }
      }
      if (req.managedOnly) {
        const root = await realpath(getCanvasSessionsRoot(req.sessionsRoot))
        if (relative(canvasSessionBoardsDir(req.sessionFile, root), await realpath(dirname(abs))) !== '') {
          return { ok: false, error: 'not_managed' }
        }
      }
      await writeFile(tmpPath, json, { flag: 'wx', mode: 0o600 })
      const hash = sha256(json)
      if (!req.stageForCatalog) {
        await rename(tmpPath, abs)
        rememberCanvasBoardWrite(abs, hash)
      }
      return { ok: true, filePath: abs, bytes: byteLen, hash }
    } catch (error) {
      await unlink(tmpPath).catch(() => {})
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })
}

function parseBoardDocumentJson(
  raw: string,
  absPath: string,
): { ok: true; doc: CanvasBoardDocumentV1 } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'invalid_json' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'invalid_board_document' }
  }
  const obj = parsed as Record<string, unknown>

  // Support v1 envelope ({ version: 1, id, title, payload: { nodes, edges, strokes } })
  // and raw CanvasBoardPayload ({ nodes, edges, strokes }) for maximum interoperability.
  if (obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)) {
    const p = obj.payload as CanvasBoardPayload
    const fallbackTitle = basename(absPath).replace(/\.canvas\.json$/i, '') || 'Canvas Board'
    return {
      ok: true,
      doc: {
        version: 1,
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `board-${shortStableId(absPath)}`,
        title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : fallbackTitle,
        ...(typeof obj.subtitle === 'string' ? { subtitle: obj.subtitle } : {}),
        updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
        payload: {
          ...p,
          nodes: Array.isArray(p.nodes) ? p.nodes : [],
          filePath: absPath,
        },
      },
    }
  }

  if (Array.isArray(obj.nodes)) {
    const fallbackTitle = basename(absPath).replace(/\.canvas\.json$/i, '') || 'Canvas Board'
    return {
      ok: true,
      doc: {
        version: 1,
        id: `board-${shortStableId(absPath)}`,
        title: fallbackTitle,
        updatedAt: Date.now(),
        payload: {
          ...(obj as unknown as CanvasBoardPayload),
          filePath: absPath,
        },
      },
    }
  }

  return { ok: false, error: 'invalid_board_document' }
}

export async function openCanvasBoardDocument(req: {
  filePath: string
  workspaceRoot?: string | null
  allowAnyPath?: boolean
}): Promise<{ ok: boolean; filePath?: string; document?: CanvasBoardDocumentV1; hash?: string; error?: string }> {
  const raw = String(req.filePath ?? '').trim()
  if (!raw) return { ok: false, error: 'empty_path' }

  let abs: string
  if (req.allowAnyPath && isAbsolute(raw)) {
    abs = resolve(raw)
  } else {
    const { resolveCanvasFilePath } = await import('./canvas-file-service')
    const resolved = await resolveCanvasFilePath(raw, req.workspaceRoot)
    if (!resolved.ok) {
      if (isAbsolute(raw) && raw.toLowerCase().endsWith('.canvas.json')) {
        abs = resolve(raw)
      } else {
        return { ok: false, error: resolved.error }
      }
    } else {
      abs = resolved.abs
    }
  }

  try {
    const info = await stat(abs)
    if (!info.isFile() || info.size > MAX_BOARD_DOC_BYTES) return { ok: false, error: 'board_document_too_large' }
    const text = await readFile(abs, 'utf8')
    if (Buffer.byteLength(text, 'utf8') > MAX_BOARD_DOC_BYTES) {
      return { ok: false, error: 'board_document_too_large' }
    }
    const parsed = parseBoardDocumentJson(text, abs)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    return { ok: true, filePath: abs, document: parsed.doc, hash: sha256(text) }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function pickOpenCanvasBoardFile(
  ownerWindow?: BrowserWindow | null,
  workspaceRoot?: string | null,
): Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; document?: CanvasBoardDocumentV1; error?: string }> {
  const { dialog } = await import('electron')
  const { getMainWindow } = await import('../window')
  const win = ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow : getMainWindow()
  const defaultPath = workspaceRoot ? join(resolve(workspaceRoot), '.pi-canvas') : FALLBACK_DIR
  const opts: OpenDialogOptions = {
    title: '打开空间画板 (.canvas.json)',
    defaultPath,
    properties: ['openFile'],
    filters: [
      { name: 'Pi Canvas Board', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  }
  const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: true, cancelled: true }
  }
  const chosen = picked.filePaths[0]
  if (extname(chosen).toLowerCase() !== '.json') {
    return { ok: false, error: 'unsupported_extension' }
  }
  return openCanvasBoardDocument({ filePath: chosen, workspaceRoot, allowAnyPath: true })
}

export async function pickSaveCanvasBoardFile(
  req: {
    id: string
    title: string
    subtitle?: string
    payload: CanvasBoardPayload
    workspaceRoot?: string | null
  },
  ownerWindow?: BrowserWindow | null,
): Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; bytes?: number; error?: string }> {
  const { dialog } = await import('electron')
  const { getMainWindow } = await import('../window')
  const win = ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow : getMainWindow()
  const defaultPath = req.payload.filePath && !isReservedCanvasPath(req.payload.filePath)
    ? req.payload.filePath
    : sanitizeSlug(req.title) + '.canvas.json'
  const opts: SaveDialogOptions = {
    title: '另存为空间画板 (.canvas.json)',
    defaultPath,
    filters: [{ name: 'Pi Canvas Board (.canvas.json)', extensions: ['json'] }],
  }
  const picked = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (picked.canceled || !picked.filePath) {
    return { ok: true, cancelled: true }
  }
  return saveCanvasBoardDocument({
    ...req,
    filePath: ensureCanvasExtension(picked.filePath),
  })
}
