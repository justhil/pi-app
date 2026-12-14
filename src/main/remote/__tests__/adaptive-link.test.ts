import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { base64UrlDecode, decodePairLink, makePing, type PairOffer } from '@shared/remote'
import { generateKeyPair } from '@shared/remote/crypto'
import { CanvasHub } from '../../canvas/canvas-hub'
import { RemoteGateway } from '../gateway'
import { FakeHost } from '../testing/fake-host'
import { NodeRemoteClient } from '../testing/node-client'

describe('Adaptive Link Engine: resumable chunked transfers, priority interleave & Tier 3 survival shedding', () => {
  let tempWorkspace = ''
  let host: FakeHost
  let gw: RemoteGateway
  let hub: CanvasHub
  let sessionKey = ''
  const clients: NodeRemoteClient[] = []

  async function offer(): Promise<PairOffer> {
    const link = gw.regeneratePairing()!.link
    return decodePairLink(link)!
  }

  async function pairPhone(name: string): Promise<NodeRemoteClient> {
    const o = await offer()
    const c = new NodeRemoteClient(generateKeyPair(), name)
    await c.connect(o.endpoints[0], base64UrlDecode(o.hostPub), o.pairToken)
    clients.push(c)
    return c
  }

  async function reconnectPhone(prev: NodeRemoteClient): Promise<NodeRemoteClient> {
    const o = await offer()
    const next = new NodeRemoteClient(prev.identity, prev.name)
    await next.connect(o.endpoints[0], base64UrlDecode(o.hostPub))
    clients.push(next)
    return next
  }

  const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms))

  beforeEach(async () => {
    tempWorkspace = await mkdtemp(join(tmpdir(), 'pi-adaptive-link-'))
    host = new FakeHost({ projects: [tempWorkspace] })
    host.store.set('remote', {
      enabled: true,
      port: 47900,
      hostId: 'h_adapt',
      devices: [],
      projects: [tempWorkspace],
    })
    hub = new CanvasHub({ sessionsRoot: join(tempWorkspace, 'sessions'), persistToDisk: false, broadcastToElectron: () => {} })
    host.canvasHub = hub
    sessionKey = host.addSession(tempWorkspace, '弱网不断连测试', [{ user: '测试', answer: '就绪' }])
    gw = new RemoteGateway(host)
    gw.endpointHosts = () => [{ host: '127.0.0.1', kind: 'lan' }]
    await gw.start({ port: 0, host: '127.0.0.1' })
    host.sink = gw.sink
  })

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()))
    await gw.stop()
    host.dispose()
    if (tempWorkspace) {
      await rm(tempWorkspace, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('resumes a multi-chunk binary upload seamlessly after a mid-transfer TCP socket drop while interleaving heartbeats', async () => {
    const phone1 = await pairPhone('Tablet-Roam')
    const hello = await phone1.call('host.hello', {
      app: { name: 'pi-remote', version: '0.2.0', platform: 'android-35' },
      caps: { templates: [], piUi: [], uiKinds: [] },
    })
    expect(hello.features).toContain('adaptiveLink')
    expect(hello.features).toContain('chunkedTransfer')

    // 320 KB high-entropy binary payload split into 5 x 64 KB chunks
    const payload = randomBytes(320 * 1024)
    const expectedSha = createHash('sha256').update(payload).digest('hex')
    const chunkSize = 64 * 1024
    const transferId = 'tx_roam_resume_001'

    // Upload chunks 0, 1, 2 (192 KB) while interleaving P0 pings
    for (let idx = 0; idx < 3; idx++) {
      const start = idx * chunkSize
      const slice = payload.subarray(start, start + chunkSize)
      const [chunkRes] = await Promise.all([
        phone1.call('transfer.uploadChunk', {
          transferId,
          target: 'canvasAsset',
          sessionKey,
          name: 'lecture-sheet.webp',
          mime: 'image/webp',
          totalBytes: payload.byteLength,
          offset: start,
          data: slice.toString('base64'),
          final: false,
        }),
        phone1.ping(),
      ])
      expect(chunkRes.done).toBe(false)
      expect(chunkRes.receivedBytes).toBe(start + chunkSize)
    }

    // Simulate sudden TCP drop in elevator at 60% progress!
    await phone1.close()

    // Reconnect with same device identity
    const phone2 = await reconnectPhone(phone1)

    // Re-sending chunk 2 (duplicate offset 128 KB) is idempotently absorbed and reports authoritative offset 192 KB!
    const dupProbe = await phone2.call('transfer.uploadChunk', {
      transferId,
      target: 'canvasAsset',
      sessionKey,
      name: 'lecture-sheet.webp',
      mime: 'image/webp',
      totalBytes: payload.byteLength,
      offset: 2 * chunkSize,
      data: payload.subarray(2 * chunkSize, 3 * chunkSize).toString('base64'),
      final: false,
    })
    expect(dupProbe.done).toBe(false)
    expect(dupProbe.receivedBytes).toBe(3 * chunkSize)

    // Resume remaining chunks 3 and 4 from 192 KB -> commits atomically and verifies SHA-256!
    let savedPath = ''
    for (let idx = 3; idx < 5; idx++) {
      const start = idx * chunkSize
      const isLast = idx === 4
      const res = await phone2.call('transfer.uploadChunk', {
        transferId,
        target: 'canvasAsset',
        sessionKey,
        name: 'lecture-sheet.webp',
        mime: 'image/webp',
        totalBytes: payload.byteLength,
        offset: start,
        data: payload.subarray(start, start + chunkSize).toString('base64'),
        final: isLast,
        ...(isLast ? { sha256: expectedSha } : {}),
      })
      if (isLast) {
        expect(res.done).toBe(true)
        expect(res.sha256).toBe(expectedSha)
        savedPath = res.path!
      }
    }
    expect(savedPath).toMatch(/^canvas-asset:\/\/s-[0-9a-f]{16}\//)

    // Reference asset on a board and download it back in 48 KB chunks -> byte-for-byte identical!
    await phone2.call('canvas.create', {
      sessionKey,
      boardId: 'roam-board',
      title: '断点续传画板',
      pages: [{ id: 'p1', index: 0, x: 48, y: 48, w: 840, h: 1188, backgroundFilePath: savedPath }],
    })

    const downloadedParts: Buffer[] = []
    let dlOffset = 0
    while (true) {
      const dl = await phone2.call('transfer.downloadChunk', {
        target: 'canvasAsset',
        sessionKey,
        path: savedPath,
        offset: dlOffset,
        maxBytes: 48 * 1024,
      })
      const buf = Buffer.from(dl.data, 'base64')
      downloadedParts.push(buf)
      dlOffset += buf.byteLength
      if (dl.eof) break
    }
    expect(Buffer.concat(downloadedParts).equals(payload)).toBe(true)
    const partial = { target: 'canvasAsset' as const, sessionKey, path: savedPath, maxBytes: 48 * 1024 }
    expect((await phone2.call('transfer.downloadChunk', { ...partial, offset: 0 })).eof).toBe(false)
    await phone2.call('canvas.close', { sessionKey, boardId: 'roam-board' })
    await expect(phone2.call('transfer.downloadChunk', { ...partial, offset: partial.maxBytes })).rejects.toThrow()
    await expect(phone2.call('canvas.asset.get', { sessionKey, path: savedPath })).rejects.toThrow()
  })

  it('dynamically adjusts link tier via link.configure / ping telemetry and sheds ephemeral nib frames in Tier 3 Survival while preserving committed strokes', async () => {
    const writer = await pairPhone('Desk-Stylus')
    const survivalPhone = await pairPhone('Weak-4G-Phone')

    await writer.call('canvas.create', {
      sessionKey,
      boardId: 'live-board',
      title: '弱网降级画板',
    })
    await survivalPhone.call('canvas.open', { sessionKey, boardId: 'live-board' })

    // 1. In Tier 0 (Turbo LAN, 16ms), live ephemeral nib frames flow immediately
    const tier0 = await survivalPhone.call('link.configure', { tier: 0, rttMs: 4 })
    expect(tier0).toEqual({ tier: 0, patchFlushMs: 16 })

    await writer.call('canvas.ephemeral', {
      boardId: 'live-board',
      actorId: 'writer',
      strokeId: 'eph-turbo',
      tool: 'pen',
      color: 'ink',
      size: 3.5,
      points: [[10.5, 20.5, 0.5], [30.5, 40.5, 0.6]],
      at: Date.now(),
    })
    await settle(40)
    expect(survivalPhone.events.filter((e) => e.m === 'canvas.ephemeral')).toHaveLength(1)

    // 2. Survival Phone enters Tier 3 Survival (e.g. 380ms cellular tunnel) via link.configure
    const tier3 = await survivalPhone.call('link.configure', { tier: 3, rttMs: 380 })
    expect(tier3).toEqual({ tier: 3, patchFlushMs: 260 })

    // Ephemeral nib frames are shed on the server for survivalPhone (0 wasted bandwidth!)
    await writer.call('canvas.ephemeral', {
      boardId: 'live-board',
      actorId: 'writer',
      strokeId: 'eph-dropped',
      tool: 'pen',
      color: 'ink',
      size: 3.5,
      points: [[50.5, 60.5, 0.5], [70.5, 80.5, 0.6]],
      at: Date.now(),
    })
    // Committed stroke patches STILL arrive reliably!
    await writer.call('canvas.patch', {
      sessionKey,
      boardId: 'live-board',
      patch: {
        opId: 'commit-1',
        actor: 'desktop',
        upsertStrokes: [
          {
            id: 'committed-s1',
            tool: 'pen',
            color: 'ink',
            size: 3.5,
            points: [[50.5, 60.5, 0.5], [90.5, 100.5, 0.7]],
          },
        ],
      },
    })
    await settle(50)

    // Still only the 1 earlier ephemeral event, while the committed canvas.patch arrived intact!
    expect(survivalPhone.events.filter((e) => e.m === 'canvas.ephemeral')).toHaveLength(1)
    expect(survivalPhone.events.some((e) => e.m === 'canvas.patch')).toBe(true)

    // Also verify PingFrame with piggybacked PingTelemetry is accepted cleanly
    survivalPhone.sendEncryptedFrame(makePing('p_telem', { tier: 1, rttMs: 42 }))
    await settle(30)
    expect(survivalPhone.closeCode).toBeNull()
  })
})
