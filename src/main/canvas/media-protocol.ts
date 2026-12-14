import { createReadStream } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { dialog, protocol } from 'electron'
import type { CanvasMediaKind } from '@shared/canvas-types'
import { wslPathToWindows } from '@shared/wsl-path'
import { getAgentRuntimeConfig } from '../wsl/runtime-config'
import { resolvePathUnderWorkspace } from '../workspace-fs'
import {
  getCanvasSessionsRoot,
  parseCanvasAssetUri,
  sessionScopeSlug,
} from './canvas-assets'
import { getMainWindow } from '../window'

export const CANVAS_MEDIA_SCHEME = 'pi-canvas-media'
const CANVAS_MEDIA_HOST = 'asset'
const MAX_GRANTS = 512

interface MediaFormatInfo {
  kind: CanvasMediaKind
  mimeType: string
}

const MEDIA_FORMATS: Record<string, MediaFormatInfo> = {
  // Audio
  '.mp3': { kind: 'audio', mimeType: 'audio/mpeg' },
  '.wav': { kind: 'audio', mimeType: 'audio/wav' },
  '.m4a': { kind: 'audio', mimeType: 'audio/mp4' },
  '.aac': { kind: 'audio', mimeType: 'audio/aac' },
  '.ogg': { kind: 'audio', mimeType: 'audio/ogg' },
  '.oga': { kind: 'audio', mimeType: 'audio/ogg' },
  '.opus': { kind: 'audio', mimeType: 'audio/opus' },
  '.flac': { kind: 'audio', mimeType: 'audio/flac' },
  '.weba': { kind: 'audio', mimeType: 'audio/webm' },
  // Video
  '.mp4': { kind: 'video', mimeType: 'video/mp4' },
  '.m4v': { kind: 'video', mimeType: 'video/mp4' },
  '.mov': { kind: 'video', mimeType: 'video/quicktime' },
  '.webm': { kind: 'video', mimeType: 'video/webm' },
  '.mkv': { kind: 'video', mimeType: 'video/x-matroska' },
  '.ogv': { kind: 'video', mimeType: 'video/ogg' },
  // Image
  '.png': { kind: 'image', mimeType: 'image/png' },
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.webp': { kind: 'image', mimeType: 'image/webp' },
  '.gif': { kind: 'image', mimeType: 'image/gif' },
  '.bmp': { kind: 'image', mimeType: 'image/bmp' },
  '.avif': { kind: 'image', mimeType: 'image/avif' },
  '.svg': { kind: 'image', mimeType: 'image/svg+xml' },
  '.ico': { kind: 'image', mimeType: 'image/x-icon' },
}

export function detectCanvasMediaFormat(filePath: string): MediaFormatInfo | null {
  const ext = extname(filePath).toLowerCase()
  return MEDIA_FORMATS[ext] ?? null
}

/**
 * Verify binary header signatures for binary media formats so renamed secret text files
 * (e.g. `.env` renamed to `.mp3`) cannot be served over `pi-canvas-media://`.
 */
export async function verifyMediaMagicBytes(absPath: string, ext: string): Promise<boolean> {
  const lower = ext.toLowerCase()
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(absPath, 'r')
    const buf = Buffer.alloc(64)
    const { bytesRead } = await handle.read(buf, 0, 64, 0)
    if (bytesRead === 0) return false
    const head = buf.subarray(0, bytesRead)

    if (lower === '.svg') {
      const txt = head.toString('utf8').trimStart()
      return txt.startsWith('<svg') || txt.startsWith('<?xml') || txt.startsWith('<!--')
    }
    if (lower === '.png') {
      return bytesRead >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
    }
    if (lower === '.jpg' || lower === '.jpeg') {
      return bytesRead >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
    }
    if (lower === '.gif') {
      const sig = head.subarray(0, 6).toString('ascii')
      return sig === 'GIF87a' || sig === 'GIF89a'
    }
    if (lower === '.bmp') {
      return bytesRead >= 2 && head[0] === 0x42 && head[1] === 0x4d
    }
    if (lower === '.ico') {
      return bytesRead >= 4 && head[0] === 0x00 && head[1] === 0x00 && head[2] === 0x01 && head[3] === 0x00
    }
    if (lower === '.webp') {
      return (
        bytesRead >= 12 &&
        head.subarray(0, 4).toString('ascii') === 'RIFF' &&
        head.subarray(8, 12).toString('ascii') === 'WEBP'
      )
    }
    if (lower === '.wav') {
      return (
        bytesRead >= 12 &&
        (head.subarray(0, 4).toString('ascii') === 'RIFF' || head.subarray(0, 4).toString('ascii') === 'RF64') &&
        head.subarray(8, 12).toString('ascii') === 'WAVE'
      )
    }
    if (lower === '.ogg' || lower === '.oga' || lower === '.ogv' || lower === '.opus') {
      return bytesRead >= 4 && head.subarray(0, 4).toString('ascii') === 'OggS'
    }
    if (lower === '.flac') {
      return bytesRead >= 4 && head.subarray(0, 4).toString('ascii') === 'fLaC'
    }
    if (lower === '.mp3') {
      if (bytesRead >= 3 && head.subarray(0, 3).toString('ascii') === 'ID3') return true
      // MPEG frame sync (11 set bits) or leading null padding before sync
      return bytesRead >= 2 && ((head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || head[0] === 0x00)
    }
    if (lower === '.aac') {
      return (
        (bytesRead >= 2 && head[0] === 0xff && (head[1] & 0xf0) === 0xf0) ||
        (bytesRead >= 4 && head.subarray(0, 4).toString('ascii') === 'ADIF')
      )
    }
    if (lower === '.mp4' || lower === '.m4a' || lower === '.m4v' || lower === '.mov' || lower === '.avif') {
      if (bytesRead >= 8) {
        const box = head.subarray(4, 8).toString('ascii')
        if (box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'wide' || box === 'free') return true
      }
      return false
    }
    if (lower === '.webm' || lower === '.weba' || lower === '.mkv') {
      return bytesRead >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
    }
    return false
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

interface MediaGrant {
  token: string
  absPath: string
  mimeType: string
  mediaKind: CanvasMediaKind
  trustScope: 'user' | 'ai'
  grantedAt: number
}

const grantsByToken = new Map<string, MediaGrant>()
const userApprovedRealPaths = new Set<string>()

function tokenForPath(absPath: string): string {
  return createHash('sha256').update(absPath).digest('hex').slice(0, 24)
}

function normalizeMediaInputPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, '')
  if (!trimmed) return ''
  if (process.platform !== 'win32' || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return trimmed
  }
  const runtime = getAgentRuntimeConfig()
  return runtime.mode === 'wsl' ? wslPathToWindows(runtime.distro, trimmed) : trimmed
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  if (!rel) return true
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/** Reuse the media protocol's roots for retained links without minting a playback grant. */
export async function resolveExternalMediaPath(
  rawInput: string, workspaceRoot?: string | null, trustScope: 'user' | 'ai' = 'ai',
): Promise<{ ok: true; abs: string } | { ok: false; error: string }> {
  let realTarget: string
  const normalized = normalizeMediaInputPath(rawInput)
  if (!normalized) return { ok: false, error: 'empty_path' }

  const root = String(workspaceRoot ?? '').trim()
  if (!isAbsolute(normalized)) {
    if (!root) return { ok: false, error: 'missing_workspace_root' }
    const resolved = await resolvePathUnderWorkspace(root, normalized)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    realTarget = resolved.abs
  } else {
    try {
      realTarget = await realpath(resolve(normalized))
    } catch {
      return { ok: false, error: 'file_not_found' }
    }
  }

  if (trustScope === 'ai' && !userApprovedRealPaths.has(realTarget)) {
    const allowedCandidates = [
      root,
      tmpdir(),
      resolve(homedir(), '.pi'),
      resolve(homedir(), 'Downloads'),
      resolve(homedir(), 'Desktop'),
      resolve(homedir(), 'Pictures'),
      resolve(homedir(), 'Music'),
      resolve(homedir(), 'Videos'),
    ].filter(Boolean)

    const allowedRoots: string[] = []
    for (const candidateRoot of allowedCandidates) {
      try {
        allowedRoots.push(await realpath(candidateRoot))
      } catch {
        /* ignore missing OS folder */
      }
    }
    const allowed = allowedRoots.some((allowedRoot) => isInsideRoot(allowedRoot, realTarget))
    if (!allowed) return { ok: false, error: 'outside_allowed_roots' }
  }
  return { ok: true, abs: realTarget }
}

export interface RegisterCanvasMediaResult {
  ok: boolean
  token?: string
  url?: string
  absPath?: string
  fileName?: string
  mediaKind?: CanvasMediaKind
  mimeType?: string
  size?: number
  mtimeMs?: number
  error?: string
}

export async function registerCanvasMediaPath(req: {
  filePath: string
  workspaceRoot?: string | null
  sessionFile?: string | null
  referencedPaths?: ReadonlySet<string>
  allowAnySession?: boolean
  sessionsRoot?: string
  trustScope?: 'user' | 'ai'
}): Promise<RegisterCanvasMediaResult> {
  const trustScope = req.trustScope ?? 'ai'
  const rawInput = String(req.filePath || '').trim()
  if (!rawInput) return { ok: false, error: 'empty_path' }

  let realTarget: string
  const parsedAssetUri = parseCanvasAssetUri(rawInput)
  if (parsedAssetUri) {
    const callerScope = sessionScopeSlug(req.sessionFile)
    const scopeMatches = parsedAssetUri.scope === callerScope
    const explicitlyReferenced = Boolean(req.referencedPaths?.has(rawInput))
    if (!scopeMatches && !explicitlyReferenced && !req.allowAnySession) {
      return { ok: false, error: 'outside_allowed_roots' }
    }
    const scopeDir = join(getCanvasSessionsRoot(req.sessionsRoot), parsedAssetUri.scope, 'assets')
    const [scopeDirReal, targetReal] = await Promise.all([
      realpath(scopeDir).catch(() => null),
      realpath(join(scopeDir, parsedAssetUri.fileName)).catch(() => null),
    ])
    if (!scopeDirReal || !targetReal || !isInsideRoot(scopeDirReal, targetReal)) {
      return { ok: false, error: 'file_not_found' }
    }
    realTarget = targetReal
  } else {
    const resolved = await resolveExternalMediaPath(rawInput, req.workspaceRoot, trustScope)
    if (!resolved.ok) return resolved
    realTarget = resolved.abs
  }

  const format = detectCanvasMediaFormat(realTarget)
  if (!format) return { ok: false, error: 'unsupported_media_type' }

  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(realTarget)
  } catch {
    return { ok: false, error: 'file_not_found' }
  }
  if (!info.isFile()) return { ok: false, error: 'not_a_file' }

  const validHeader = await verifyMediaMagicBytes(realTarget, extname(realTarget))
  if (!validHeader) return { ok: false, error: 'invalid_media_signature' }

  if (trustScope === 'user') {
    userApprovedRealPaths.add(realTarget)
  }

  const token = tokenForPath(realTarget)
  if (grantsByToken.size >= MAX_GRANTS && !grantsByToken.has(token)) {
    const oldest = grantsByToken.keys().next().value
    if (oldest) grantsByToken.delete(oldest)
  }
  grantsByToken.set(token, {
    token,
    absPath: realTarget,
    mimeType: format.mimeType,
    mediaKind: format.kind,
    trustScope,
    grantedAt: Date.now(),
  })

  return {
    ok: true,
    token,
    url: `${CANVAS_MEDIA_SCHEME}://${CANVAS_MEDIA_HOST}/${token}?v=${Math.trunc(info.mtimeMs)}`,
    absPath: realTarget,
    fileName: basename(realTarget),
    mediaKind: format.kind,
    mimeType: format.mimeType,
    size: info.size,
    mtimeMs: info.mtimeMs,
  }
}

export function revokeCanvasMediaToken(token: string): boolean {
  return grantsByToken.delete(token)
}

export function clearAllCanvasMediaGrants(): void {
  grantsByToken.clear()
  userApprovedRealPaths.clear()
}

export interface ParsedByteRange {
  start: number
  end: number
}

export function parseHttpByteRange(rangeHeader: string, totalSize: number): ParsedByteRange | 'unsatisfiable' | null {
  if (!rangeHeader || !rangeHeader.toLowerCase().startsWith('bytes=')) return null
  if (totalSize <= 0) return 'unsatisfiable'
  const spec = rangeHeader.slice(6).split(',')[0]?.trim() ?? ''
  if (!spec) return null
  const dash = spec.indexOf('-')
  if (dash < 0) return 'unsatisfiable'

  const startStr = spec.slice(0, dash).trim()
  const endStr = spec.slice(dash + 1).trim()

  if (!startStr && !endStr) return 'unsatisfiable'

  if (!startStr) {
    // Suffix byte range: bytes=-500
    const suffixLen = Number.parseInt(endStr, 10)
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return 'unsatisfiable'
    const start = Math.max(0, totalSize - suffixLen)
    return { start, end: totalSize - 1 }
  }

  const start = Number.parseInt(startStr, 10)
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) return 'unsatisfiable'

  if (!endStr) {
    return { start, end: totalSize - 1 }
  }

  const end = Number.parseInt(endStr, 10)
  if (!Number.isFinite(end) || end < start) return 'unsatisfiable'
  return { start, end: Math.min(end, totalSize - 1) }
}

/**
 * Build a standard Web `Response` (supporting HTTP 206 Partial Content byte-range streaming
 * and immediate Node ReadStream teardown on cancel) for a `pi-canvas-media://asset/<token>` request.
 */
export async function handleCanvasMediaRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(request.url)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }

  if (parsedUrl.hostname !== CANVAS_MEDIA_HOST) {
    return new Response('Not Found', { status: 404 })
  }
  const token = parsedUrl.pathname.replace(/^\/+/, '').split('/')[0] ?? ''
  const grant = grantsByToken.get(token)
  if (!grant) {
    return new Response('Media token not found', { status: 404 })
  }

  let fileStat: Awaited<ReturnType<typeof stat>>
  try {
    fileStat = await stat(grant.absPath)
    if (!fileStat.isFile()) return new Response('Not Found', { status: 404 })
  } catch {
    return new Response('Source media file missing', { status: 404 })
  }

  const totalSize = fileStat.size
  const rangeHeader = request.headers.get('range')
  const baseHeaders: Record<string, string> = {
    'Content-Type': grant.mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  }

  if (rangeHeader) {
    const parsedRange = parseHttpByteRange(rangeHeader, totalSize)
    if (parsedRange === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes */${totalSize}`,
        },
      })
    }
    if (parsedRange) {
      const chunkLen = parsedRange.end - parsedRange.start + 1
      const headers = {
        ...baseHeaders,
        'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`,
        'Content-Length': String(chunkLen),
      }
      if (method === 'HEAD') {
        return new Response(null, { status: 206, headers })
      }
      const nodeStream = createReadStream(grant.absPath, {
        start: parsedRange.start,
        end: parsedRange.end,
      })
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>
      const guardedStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const reader = webStream.getReader()
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) {
                controller.close()
                return
              }
              controller.enqueue(value)
            }
          } catch (err) {
            nodeStream.destroy()
            controller.error(err)
          } finally {
            reader.releaseLock()
          }
        },
        cancel() {
          nodeStream.destroy()
        },
      })
      return new Response(guardedStream, { status: 206, headers })
    }
  }

  const headers = {
    ...baseHeaders,
    'Content-Length': String(totalSize),
  }
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers })
  }
  const nodeStream = createReadStream(grant.absPath)
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>
  const guardedStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const reader = webStream.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            controller.close()
            return
          }
          controller.enqueue(value)
        }
      } catch (err) {
        nodeStream.destroy()
        controller.error(err)
      } finally {
        reader.releaseLock()
      }
    },
    cancel() {
      nodeStream.destroy()
    },
  })
  return new Response(guardedStream, { status: 200, headers })
}

let schemeRegistered = false
let protocolInstalled = false

/** Must be invoked synchronously BEFORE `app.whenReady()`. */
export function registerCanvasMediaScheme(): void {
  if (schemeRegistered) return
  schemeRegistered = true
  protocol.registerSchemesAsPrivileged([
    {
      scheme: CANVAS_MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
      },
    },
  ])
}

/** Must be invoked once after `app.whenReady()`. */
export function installCanvasMediaProtocol(): void {
  if (protocolInstalled) return
  protocolInstalled = true
  protocol.handle(CANVAS_MEDIA_SCHEME, (request) => handleCanvasMediaRequest(request))
}

export function isCanvasMediaProtocolInstalled(): boolean {
  return protocolInstalled
}

export async function pickCanvasMediaFiles(): Promise<{
  ok: boolean
  items: RegisterCanvasMediaResult[]
  canceled?: boolean
}> {
  const win = getMainWindow()
  const opts: Electron.OpenDialogOptions = {
    title: '选择本地媒体文件（按路径挂载，不复制原文件）',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: '音频 / 视频 / 图片',
        extensions: [
          'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'weba',
          'mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv',
          'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg',
        ],
      },
      { name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'weba'] },
      { name: '视频', extensions: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv'] },
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'] },
    ],
  }
  const picked = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: true, items: [], canceled: true }
  }
  const items: RegisterCanvasMediaResult[] = []
  for (const filePath of picked.filePaths) {
    const registered = await registerCanvasMediaPath({ filePath, trustScope: 'user' })
    if (registered.ok) items.push(registered)
  }
  return { ok: true, items }
}
