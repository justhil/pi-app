import { lstat, open, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { shell } from 'electron'
import { workspaceFsCreate, workspaceFsListDir, workspaceFsReadText, workspaceFsRename, resolvePathUnderWorkspace } from '../../workspace-fs'
import { workspaceFsSearch } from '../../workspace-file-search'
import { sessionPreviewProcess } from '../../session-preview-process'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { wslPathToWindows } from '@shared/wsl-path'
import { isSshWindowsPath } from '../../ssh/ssh-exec'
import { getAgentRuntimeConfig } from '../../wsl/runtime-config'
import {
  shellOpenPathSchema,
  shellReadImagePreviewSchema,
  shellShowItemSchema,
  workspaceFsListDirSchema,
  workspaceFsSearchSchema,
  workspaceFsReadTextSchema,
  workspaceFsRenameSchema,
  workspaceFsCreateSchema,
} from '../schemas'

const IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024

function shellPath(input: string): string {
  if (process.platform !== 'win32' || !input.startsWith('/') || input.startsWith('//')) return input
  const runtime = getAgentRuntimeConfig()
  return runtime.mode === 'wsl' ? wslPathToWindows(runtime.distro, input) : input
}

// Agent output may live directly under the OS temp directory. Never trust a second
// renderer-supplied root, or return arbitrary temporary files renamed as pictures.
function rasterMatches(ext: string, bytes: Buffer): boolean {
  if (ext === '.png') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  if (ext === '.jpg' || ext === '.jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (ext === '.gif') return /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))
  if (ext === '.webp') return bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
  if (ext === '.bmp') return bytes.toString('latin1', 0, 2) === 'BM'
  return false
}

async function resolveImagePreviewPath(req: { workspaceRoot: string; path: string }): Promise<
  | { ok: true; abs: string; temporary?: boolean }
  | { ok: false; error: string }
> {
  const pathInput = String(req.path || '')
  const root = String(req.workspaceRoot || '').trim()
  if (!root) return { ok: false, error: 'missing_root' }
  const outside = { ok: false, error: 'outside_workspace' } as const
  if (/^[/\\]{2}/.test(pathInput) && !/^[/\\]{2}/.test(root)) return outside
  const resolved = await resolvePathUnderWorkspace(root, pathInput)
  if (resolved.ok || resolved.error !== 'outside_workspace') return resolved
  if (!isAbsolute(pathInput) || /^[/\\]{2}/.test(pathInput) || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(pathInput) ||
      basename(pathInput).includes(':')) return outside
  // The OS can report an alias (e.g. a Windows short path) while the agent returns the real path.
  const osTemp = tmpdir()
  const temp = await realpath(osTemp).catch(() => null)
  const parent = dirname(resolve(pathInput))
  if (!temp || (relative(osTemp, parent) !== '' && relative(temp, parent) !== '')) return outside
  const info = await lstat(pathInput).catch(() => null)
  if (!info?.isFile() || info.nlink !== 1) return outside
  const canonical = await realpath(pathInput).catch(() => null)
  if (!canonical || dirname(canonical) !== temp) return outside
  return { ok: true, abs: canonical, temporary: true }
}

/** Read at most `maxBytes`; null when the file holds more (e.g. it grew after the size check). */
async function readBoundedFile(path: string, maxBytes: number): Promise<Buffer | null> {
  const handle = await open(path, 'r')
  try {
    const chunks: Buffer[] = []
    let total = 0
    while (total <= maxBytes) {
      const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, maxBytes + 1 - total))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, total)
      if (bytesRead === 0) break
      chunks.push(chunk.subarray(0, bytesRead))
      total += bytesRead
    }
    return total > maxBytes ? null : Buffer.concat(chunks, total)
  } finally {
    await handle.close()
  }
}

export function registerWorkspaceFsHandlers(): void {
  registerHandlerWithSchema('ipc:shell.openPath', shellOpenPathSchema, async (req) => {
    const p = shellPath(String(req.path || ''))
    if (!p) return { ok: false }
    try {
      const error = await shell.openPath(p)
      return error ? { ok: false, error } : { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  registerHandlerWithSchema('ipc:shell.showItemInFolder', shellShowItemSchema, async (req) => {
    const p = shellPath(String(req.path || ''))
    if (!p) return { ok: false }
    shell.showItemInFolder(p)
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:workspace.fs.listDir', workspaceFsListDirSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.listDir', {
        workspaceRoot: req.workspaceRoot,
        path: req.path != null ? req.path : '.',
        includeDotfiles: req.includeDotfiles === true,
      })
    }
    return workspaceFsListDir({
      workspaceRoot: req.workspaceRoot,
      path: req.path != null ? req.path : '.',
      includeDotfiles: req.includeDotfiles === true,
    })
  })

  registerHandlerWithSchema('ipc:workspace.fs.search', workspaceFsSearchSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.search', {
        workspaceRoot: req.workspaceRoot,
        query: req.query,
        maxResults: req.maxResults,
      })
    }
    return workspaceFsSearch(req)
  })

  registerHandlerWithSchema('ipc:workspace.fs.readText', workspaceFsReadTextSchema, async (req) => {
    // An explicit quote must never silently become an attachment to the mutable original.
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.readText', {
        workspaceRoot: req.workspaceRoot,
        path: req.path,
        maxBytes: req.maxBytes,
      })
    }
    const result = await workspaceFsReadText(req)
    if (!req.snapshot || !result.ok || result.truncated) return result
    const { writeClipboardTempText } = await import('../../clipboard-temp-images')
    return { ok: true, snapshotPath: writeClipboardTempText(result.content, 'txt') }
  })

  registerHandlerWithSchema('ipc:workspace.fs.rename', workspaceFsRenameSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.rename', {
        workspaceRoot: req.workspaceRoot,
        relativePath: req.relativePath,
        newName: req.newName,
      })
    }
    return workspaceFsRename({
      workspaceRoot: req.workspaceRoot,
      relativePath: req.relativePath,
      newName: req.newName,
    })
  })

  registerHandlerWithSchema('ipc:workspace.fs.create', workspaceFsCreateSchema, async (req) => {
    if (isSshWindowsPath(req.workspaceRoot)) {
      return sessionPreviewProcess.remoteFs('fs.create', {
        workspaceRoot: req.workspaceRoot,
        relativePath: req.relativePath,
        isDirectory: req.isDirectory === true,
      })
    }
    return workspaceFsCreate({
      workspaceRoot: req.workspaceRoot,
      relativePath: req.relativePath,
      isDirectory: req.isDirectory === true,
    })
  })

  registerHandlerWithSchema('ipc:shell.readImagePreview', shellReadImagePreviewSchema, async (req) => {
    const resolved = await resolveImagePreviewPath(req)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const p = resolved.abs
    const st = await stat(p).catch(() => null)
    if (!st) return { ok: false, error: 'not_found' }
    try {
      if (!st.isFile() || st.size > IMAGE_PREVIEW_MAX_BYTES) return { ok: false, error: 'too_large' }
      const ext = extname(p).toLowerCase()
      const mime = ext === '.bmp' ? 'image/bmp' :
        ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.webp'
                ? 'image/webp'
                : ext === '.svg'
                  ? 'image/svg+xml'
                  : 'application/octet-stream'
      const buf = await readBoundedFile(p, IMAGE_PREVIEW_MAX_BYTES)
      if (!buf) return { ok: false, error: 'too_large' }
      if (resolved.temporary && !rasterMatches(ext, buf)) return { ok: false, error: 'not_image' }
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`
      return { ok: true, dataUrl, mimeType: mime }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })
}