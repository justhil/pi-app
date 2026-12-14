import { createHash } from 'node:crypto'
import {
  ATTACHMENT_MAX_BYTES,
  CANVAS_ASSET_MAX_BYTES,
  TRANSFER_CHUNK_MAX_BYTES,
  type MethodParams,
  type MethodResult,
} from '@shared/remote'
import { canShareCanvasAsset, readCanvasBoardAsset, saveCanvasBoardAsset } from '../canvas/canvas-assets'
import type { RemoteCanvasRouter } from './canvas-router'
import { RpcFail } from './errors'
import type { RemoteHostPort } from './host-port'
import type { SessionHub } from './session-hub'

const MAX_INFLIGHT_UPLOADS = 16
const UPLOAD_TTL_MS = 120_000
const DOWNLOAD_CACHE_MAX = 4
const DOWNLOAD_CACHE_TTL_MS = 30_000

type UploadEntry = {
  deviceId: string
  target: 'attachment' | 'canvasAsset'
  sessionKey?: string
  name: string
  mime: string
  totalBytes: number
  receivedBytes: number
  buf: Uint8Array
  updatedAt: number
}

type DownloadCacheEntry = {
  bytes: Uint8Array
  mime: string
  expiresAt: number
}

/**
 * Resumable chunked binary transfer coordinator (`transfer.uploadChunk` / `transfer.downloadChunk`).
 * Allows 32 KB..256 KB slices to interleave cleanly with P0 heartbeats and P1 prompts/canvas patches,
 * and survives transient TCP reconnects by resuming from `receivedBytes`.
 */
export class RemoteTransferStore {
  private readonly uploads = new Map<string, UploadEntry>()
  private readonly downloadCache = new Map<string, DownloadCacheEntry>()

  constructor(
    private readonly port: RemoteHostPort,
    private readonly hub: SessionHub,
    private readonly canvas: RemoteCanvasRouter,
    private readonly now: () => number = Date.now,
  ) {}

  dispose(): void {
    this.uploads.clear()
    this.downloadCache.clear()
  }

  private prune(): void {
    const t = this.now()
    for (const [k, v] of this.uploads) {
      if (t - v.updatedAt > UPLOAD_TTL_MS) this.uploads.delete(k)
    }
    while (this.uploads.size > MAX_INFLIGHT_UPLOADS) {
      const oldest = this.uploads.keys().next().value
      if (!oldest) break
      this.uploads.delete(oldest)
    }
    for (const [k, v] of this.downloadCache) {
      if (t > v.expiresAt) this.downloadCache.delete(k)
    }
    while (this.downloadCache.size > DOWNLOAD_CACHE_MAX) {
      const oldest = this.downloadCache.keys().next().value
      if (!oldest) break
      this.downloadCache.delete(oldest)
    }
  }

  async uploadChunk(
    deviceId: string,
    p: MethodParams<'transfer.uploadChunk'>,
  ): Promise<MethodResult<'transfer.uploadChunk'>> {
    this.prune()
    const maxTotal = p.target === 'attachment' ? ATTACHMENT_MAX_BYTES : CANVAS_ASSET_MAX_BYTES
    if (p.totalBytes > maxTotal) throw new RpcFail('bad_request', 'transfer exceeds size limit')
    if (p.target === 'canvasAsset' && !p.sessionKey) {
      throw new RpcFail('bad_request', 'sessionKey is required for canvasAsset upload')
    }

    const key = `${deviceId}:${p.transferId}`
    let entry = this.uploads.get(key)
    if (!entry) {
      // First chunk (or stale expired entry): if client tried resuming at offset > 0 after TTL expiry,
      // instruct client to rewind to 0 cleanly instead of failing.
      if (p.offset > 0) {
        return { receivedBytes: 0, done: false }
      }
      entry = {
        deviceId,
        target: p.target,
        sessionKey: p.sessionKey,
        name: p.name,
        mime: p.mime,
        totalBytes: p.totalBytes,
        receivedBytes: 0,
        buf: new Uint8Array(p.totalBytes),
        updatedAt: this.now(),
      }
      this.uploads.set(key, entry)
    } else if (entry.totalBytes !== p.totalBytes || entry.target !== p.target || entry.sessionKey !== p.sessionKey) {
      this.uploads.delete(key)
      throw new RpcFail('conflict', 'transfer metadata mismatch')
    }

    const chunk = p.data ? Buffer.from(p.data, 'base64') : Buffer.alloc(0)
    if (chunk.byteLength > TRANSFER_CHUNK_MAX_BYTES) {
      throw new RpcFail('bad_request', 'chunk exceeds 512 KB limit')
    }

    // Gap or resume probe: tell client exact authoritative receivedBytes so it rewinds/advances
    if (p.offset > entry.receivedBytes) {
      entry.updatedAt = this.now()
      return { receivedBytes: entry.receivedBytes, done: false }
    }

    // Duplicate or partially overlapping retry chunk after reconnect
    const endOffset = p.offset + chunk.byteLength
    if (endOffset > entry.totalBytes) {
      this.uploads.delete(key)
      throw new RpcFail('bad_request', 'chunk overflows totalBytes')
    }

    if (endOffset > entry.receivedBytes) {
      const skip = entry.receivedBytes - p.offset
      entry.buf.set(chunk.subarray(skip), entry.receivedBytes)
      entry.receivedBytes = endOffset
    }
    entry.updatedAt = this.now()

    if (!p.final || entry.receivedBytes < entry.totalBytes) {
      return { receivedBytes: entry.receivedBytes, done: false }
    }

    // Transfer complete -> verify optional SHA-256 and commit atomically
    this.uploads.delete(key)
    const sha256 = createHash('sha256').update(entry.buf).digest('hex')
    if (p.sha256 && p.sha256.toLowerCase() !== sha256) {
      throw new RpcFail('bad_request', 'sha256 checksum mismatch', true)
    }

    if (entry.target === 'attachment') {
      const savedPath = await this.port.saveAttachment(entry.buf, entry.name, entry.mime)
      return {
        receivedBytes: entry.totalBytes,
        done: true,
        path: savedPath,
        sha256,
        mime: entry.mime,
      }
    }

    const { entry: sessEntry, projectId } = await this.hub.authorize(entry.sessionKey!)
    const saved = await saveCanvasBoardAsset({
      bytes: entry.buf,
      mime: entry.mime,
      name: entry.name,
      sessionFile: sessEntry.sessionFile,
      workspaceRoot: projectId,
      sessionsRoot: this.canvas.hub.sessionsRoot,
      sharedUpload: true,
    })
    return {
      receivedBytes: entry.totalBytes,
      done: true,
      path: saved.assetPath,
      sha256: saved.sha256,
      mime: saved.mime,
    }
  }

  async downloadChunk(
    deviceId: string,
    p: MethodParams<'transfer.downloadChunk'>,
  ): Promise<MethodResult<'transfer.downloadChunk'>> {
    this.prune()
    const cacheKey = JSON.stringify([deviceId, p.target, p.sessionKey, p.path])
    if (p.target === 'canvasAsset' && !p.sessionKey) throw new RpcFail('bad_request', 'sessionKey is required for canvasAsset download')
    const session = p.target === 'canvasAsset' ? await this.hub.authorize(p.sessionKey!) : null
    const canRead = () => !session || canShareCanvasAsset(p.path, session.entry.sessionFile,
      this.canvas.hub.referencedAssetPathsForSession(session.entry.sessionFile), this.canvas.hub.sessionsRoot)
    // A cached first chunk is not an access grant for the rest of a closed board.
    if (!canRead()) {
      this.downloadCache.delete(cacheKey)
      throw new RpcFail('not_found', 'canvas asset not found or unauthorized')
    }
    let cached = this.downloadCache.get(cacheKey)
    if (!cached) {
      if (!session) {
        const file = await this.port.readAttachment(p.path)
        if (!file) throw new RpcFail('not_found', 'attachment not found')
        if (file.bytes.byteLength > ATTACHMENT_MAX_BYTES) throw new RpcFail('bad_request', 'attachment too large')
        cached = { bytes: file.bytes, mime: file.mime, expiresAt: this.now() + DOWNLOAD_CACHE_TTL_MS }
      } else {
        const { entry: sessEntry, projectId } = session
        const referenced = this.canvas.hub.referencedAssetPathsForSession(sessEntry.sessionFile)
        const loaded = await readCanvasBoardAsset({
          filePath: p.path,
          sessionFile: sessEntry.sessionFile,
          workspaceRoot: projectId,
          referencedPaths: referenced,
          sessionsRoot: this.canvas.hub.sessionsRoot,
          sharedOnly: true,
        })
        if (!loaded || !canRead()) throw new RpcFail('not_found', 'canvas asset not found or unauthorized')
        const { prepareSharedCanvasAssetBytes } = await import('../canvas/canvas-assets')
        const prepared = await prepareSharedCanvasAssetBytes(loaded, CANVAS_ASSET_MAX_BYTES).catch(() => null)
        if (!prepared) throw new RpcFail('bad_request', 'transfer exceeds size limit')
        cached = { bytes: prepared.bytes, mime: prepared.mime, expiresAt: this.now() + DOWNLOAD_CACHE_TTL_MS }
      }
      this.downloadCache.set(cacheKey, cached)
    } else {
      cached.expiresAt = this.now() + DOWNLOAD_CACHE_TTL_MS
    }

    const total = cached.bytes.byteLength
    const start = Math.min(p.offset, total)
    const end = Math.min(start + p.maxBytes, total)
    const slice = cached.bytes.subarray(start, end)
    const eof = end >= total
    if (eof) this.downloadCache.delete(cacheKey)

    return {
      totalBytes: total,
      offset: start,
      data: Buffer.from(slice).toString('base64'),
      mime: cached.mime,
      eof,
    }
  }
}
