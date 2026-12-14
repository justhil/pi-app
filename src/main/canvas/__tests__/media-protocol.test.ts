import { mkdtempSync, rmSync, writeFileSync, utimesSync, statSync, unlinkSync } from 'node:fs'
import type { CanvasBoardPayload } from '@shared/canvas-types'
import { stampLinkedMedia, verifyLinkedMedia } from '../linked-media'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn(),
  },
}))

vi.mock('../../window', () => ({
  getMainWindow: () => null,
}))

vi.mock('../../wsl/runtime-config', () => ({
  getAgentRuntimeConfig: () => ({ mode: 'native', distro: '' }),
}))

import {
  clearAllCanvasMediaGrants,
  handleCanvasMediaRequest,
  parseHttpByteRange,
  registerCanvasMediaPath,
  revokeCanvasMediaToken,
} from '../media-protocol'

function makeFakeWav(payloadLen = 64): Buffer {
  const header = Buffer.alloc(16)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(payloadLen + 8, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  const body = Buffer.alloc(payloadLen)
  for (let i = 0; i < payloadLen; i++) body[i] = i & 0xff
  return Buffer.concat([header, body])
}

function makeFakeMp4(payloadLen = 48): Buffer {
  const head = Buffer.alloc(12)
  head.writeUInt32BE(12, 0)
  head.write('ftyp', 4, 'ascii')
  head.write('isom', 8, 'ascii')
  const body = Buffer.alloc(payloadLen, 0xab)
  return Buffer.concat([head, body])
}

describe('canvas media-protocol (zero-copy HTTP 206 streaming & security)', () => {
  let dir = ''

  it('verifies the received bytes of a link even after a same-size replacement with the old timestamp', async () => {
    const file = join(dir, 'track.wav')
    const original = makeFakeWav()
    writeFileSync(file, original)
    const initial = statSync(file)
    const payload: CanvasBoardPayload = {
      nodes: [{ id: 'clip', type: 'audio', filePath: file }, { id: 'pic', type: 'image', compareFilePath: file }],
      pages: [{ id: 'clip', index: 0, x: 1, y: 1, w: 240, h: 240, backgroundFilePath: file }],
    }
    const receipt = await stampLinkedMedia(payload, dir)
    expect(receipt).toHaveLength(3)
    expect(receipt[0].digest).toHaveLength(64)
    expect((await verifyLinkedMedia(payload, dir, receipt)).nodes[0].linkedState).toBeUndefined()
    const replaced = Buffer.from(original)
    replaced[24] ^= 1
    writeFileSync(file, replaced)
    utimesSync(file, initial.atime, initial.mtime)
    expect(await stampLinkedMedia(payload, dir, receipt)).toEqual(receipt)
    const projection = await verifyLinkedMedia(payload, dir, receipt)
    expect(projection.nodes.map(n => n.linkedState)).toEqual(['changed', 'changed'])
    expect(projection.pages?.[0].linkedState).toBe('changed')
    expect(payload.nodes[0].linkedState).toBeUndefined()
    unlinkSync(file)
    expect((await verifyLinkedMedia(payload, dir, receipt)).nodes[0].linkedState).toBe('missing')
    expect((await verifyLinkedMedia(payload, dir)).nodes[0].linkedState).toBe('unverified')
  })

  beforeEach(() => {
    clearAllCanvasMediaGrants()
    dir = mkdtempSync(join(tmpdir(), 'pi-canvas-media-test-'))
  })

  afterEach(() => {
    clearAllCanvasMediaGrants()
    rmSync(dir, { recursive: true, force: true })
  })

  it('parses RFC 7233 byte ranges accurately', () => {
    expect(parseHttpByteRange('bytes=0-15', 100)).toEqual({ start: 0, end: 15 })
    expect(parseHttpByteRange('bytes=20-', 100)).toEqual({ start: 20, end: 99 })
    expect(parseHttpByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseHttpByteRange('bytes=50-999', 100)).toEqual({ start: 50, end: 99 })
    expect(parseHttpByteRange('bytes=120-150', 100)).toBe('unsatisfiable')
    expect(parseHttpByteRange('bytes=50-20', 100)).toBe('unsatisfiable')
  })

  it('rejects spoofed text files renamed to .mp3 and unsupported extensions', async () => {
    const spoofed = join(dir, 'secret.mp3')
    writeFileSync(spoofed, 'API_KEY=super-secret-token\n', 'utf8')
    const spoofRes = await registerCanvasMediaPath({ filePath: spoofed, trustScope: 'user' })
    expect(spoofRes.ok).toBe(false)
    expect(spoofRes.error).toBe('invalid_media_signature')

    const exe = join(dir, 'script.ts')
    writeFileSync(exe, 'console.log(1)', 'utf8')
    const exeRes = await registerCanvasMediaPath({ filePath: exe, trustScope: 'user' })
    expect(exeRes.ok).toBe(false)
    expect(exeRes.error).toBe('unsupported_media_type')
  })

  it('serves audio & video paths zero-copy with full 200, 206 Partial Content, HEAD, and 416 responses', async () => {
    const wavPath = join(dir, 'voice.wav')
    const wavBuf = makeFakeWav(64)
    writeFileSync(wavPath, wavBuf)

    const reg = await registerCanvasMediaPath({ filePath: wavPath, workspaceRoot: dir, trustScope: 'ai' })
    expect(reg.ok).toBe(true)
    expect(reg.mediaKind).toBe('audio')
    expect(reg.mimeType).toBe('audio/wav')
    expect(reg.url).toMatch(/^pi-canvas-media:\/\/asset\/[a-f0-9]{24}\?v=/)

    // Full GET -> 200
    const fullResp = await handleCanvasMediaRequest(new Request(reg.url!))
    expect(fullResp.status).toBe(200)
    expect(fullResp.headers.get('Accept-Ranges')).toBe('bytes')
    expect(fullResp.headers.get('Content-Length')).toBe(String(wavBuf.length))
    expect(Buffer.from(await fullResp.arrayBuffer()).equals(wavBuf)).toBe(true)

    // Partial Range GET -> 206
    const rangeResp = await handleCanvasMediaRequest(
      new Request(reg.url!, { headers: { Range: 'bytes=16-31' } }),
    )
    expect(rangeResp.status).toBe(206)
    expect(rangeResp.headers.get('Content-Range')).toBe(`bytes 16-31/${wavBuf.length}`)
    expect(rangeResp.headers.get('Content-Length')).toBe('16')
    expect(Buffer.from(await rangeResp.arrayBuffer()).equals(wavBuf.subarray(16, 32))).toBe(true)

    // HEAD request -> 206 with empty body
    const headResp = await handleCanvasMediaRequest(
      new Request(reg.url!, { method: 'HEAD', headers: { Range: 'bytes=0-7' } }),
    )
    expect(headResp.status).toBe(206)
    expect((await headResp.arrayBuffer()).byteLength).toBe(0)

    // Unsatisfiable range -> 416
    const badRange = await handleCanvasMediaRequest(
      new Request(reg.url!, { headers: { Range: 'bytes=9999-10000' } }),
    )
    expect(badRange.status).toBe(416)
    expect(badRange.headers.get('Content-Range')).toBe(`bytes */${wavBuf.length}`)

    // Revoking token returns 404 immediately
    expect(revokeCanvasMediaToken(reg.token!)).toBe(true)
    const afterRevoke = await handleCanvasMediaRequest(new Request(reg.url!))
    expect(afterRevoke.status).toBe(404)

    // MP4 video signature also registers cleanly
    const mp4Path = join(dir, 'clip.mp4')
    writeFileSync(mp4Path, makeFakeMp4(32))
    const mp4Reg = await registerCanvasMediaPath({ filePath: mp4Path, workspaceRoot: dir, trustScope: 'ai' })
    expect(mp4Reg.ok).toBe(true)
    expect(mp4Reg.mediaKind).toBe('video')
    expect(mp4Reg.mimeType).toBe('video/mp4')
  })
})
