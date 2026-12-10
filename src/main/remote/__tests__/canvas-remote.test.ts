import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { base64UrlDecode, decodePairLink, type PairOffer } from '@shared/remote'
import { generateKeyPair } from '@shared/remote/crypto'
import { CanvasHub } from '../../canvas/canvas-hub'
import { RemoteGateway } from '../gateway'
import { FakeHost } from '../testing/fake-host'
import { NodeRemoteClient } from '../testing/node-client'

describe('RemoteGateway encrypted spatial Canvas sync', () => {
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

  const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms))

  beforeEach(async () => {
    tempWorkspace = await mkdtemp(join(tmpdir(), 'pi-remote-canvas-'))
    host = new FakeHost({ projects: [tempWorkspace] })
    host.store.set('remote', {
      enabled: true,
      port: 47900,
      hostId: 'h_canvas',
      devices: [],
      projects: [tempWorkspace],
    })
    hub = new CanvasHub({ persistToDisk: false, broadcastToElectron: () => {} })
    host.canvasHub = hub
    sessionKey = host.addSession(tempWorkspace, '微积分推导', [{ user: '你好', answer: '开始吧' }])
    gw = new RemoteGateway(host)
    gw.endpointHosts = () => [{ host: '127.0.0.1', kind: 'lan' }]
    await gw.start({ port: 0, host: '127.0.0.1' })
  })

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()))
    await gw.stop()
    host.dispose()
    if (tempWorkspace) {
      await rm(tempWorkspace, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('syncs board creation, incremental patches, AI grading, ephemeral nib stream, cursor replay, and persistent assets across peers', async () => {
    const phoneA = await pairPhone('Tablet-Stylus')
    const phoneB = await pairPhone('Phone-Companion')

    // 1. Upload a persistent exam page image asset into the session's managed asset vault (`canvas-asset://<scope>/...`)
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const uploaded = await phoneA.call('canvas.asset.upload', {
      sessionKey,
      name: 'exam-q1.png',
      mime: 'image/png',
      data: pngBase64,
    })
    expect(uploaded.assetPath).toMatch(/^canvas-asset:\/\/s-[0-9a-f]{16}\/[0-9a-f]{16}-exam-q1\.png$/)

    // 2. Create paginated problem board on phoneA
    const created = await phoneA.call('canvas.create', {
      sessionKey,
      boardId: 'exam-sheet-1',
      title: '高数习题演算',
      pages: [
        {
          id: 'page-1',
          index: 0,
          title: '第 1 页',
          preset: 'a4-portrait',
          x: 48,
          y: 48,
          w: 840,
          h: 1188,
          backgroundFilePath: uploaded.assetPath,
          invertInDark: true,
        },
      ],
    })
    expect(created.board.id).toBe('exam-sheet-1')
    expect(created.board.pages).toHaveLength(1)

    // 3. phoneB lists boards, opens exam-sheet-1, and fetches the persistent background asset
    const listRes = await phoneB.call('canvas.list', { sessionKey })
    expect(listRes.boards.map((b) => b.id)).toContain('exam-sheet-1')

    const openedB = await phoneB.call('canvas.open', { sessionKey, boardId: 'exam-sheet-1' })
    expect(openedB.kind).toBe('snapshot')
    expect(openedB.activePeerCount).toBe(2)

    const fetchedAsset = await phoneB.call('canvas.asset.get', {
      sessionKey,
      path: uploaded.assetPath,
    })
    expect(fetchedAsset.mime).toBe('image/png')
    expect(fetchedAsset.data).toBe(pngBase64)

    // 4. With 2 active peers watching, live ephemeral nib frames stream from phoneA -> phoneB
    const ephRes = await phoneA.call('canvas.ephemeral', {
      boardId: 'exam-sheet-1',
      actorId: 'phoneA',
      strokeId: 'wet-1',
      tool: 'pen',
      color: 'ink',
      size: 3.5,
      points: [
        [100.5, 200.4, 0.55],
        [130.2, 204.8, 0.68],
      ],
      at: Date.now(),
    })
    expect(ephRes.accepted).toBe(true)
    await settle()
    expect(phoneB.events.some((e) => e.m === 'canvas.ephemeral')).toBe(true)

    // 5. phoneA commits user handwriting stroke; AI grades concurrently via CanvasHub.executeToolCall
    const patchRes = await phoneA.call('canvas.patch', {
      sessionKey,
      boardId: 'exam-sheet-1',
      patch: {
        opId: 'tab-stroke-1',
        actor: 'mobile',
        upsertStrokes: [
          {
            id: 'user-s1',
            tool: 'pen',
            color: 'ink',
            size: 3.5,
            author: 'user',
            layer: 'ink',
            points: [
              [100.5, 200.4, 0.55],
              [180.6, 205.2, 0.72],
            ],
          },
        ],
      },
    })

    await hub.executeToolCall(
      'canvas_update',
      {
        id: 'exam-sheet-1',
        upsertStrokes: [
          {
            id: 'ai-grade-s1',
            tool: 'pen',
            color: '#e11d48',
            size: 4.2,
            points: [
              [195.2, 202.4, 0.6],
              [210.4, 216.8, 0.8],
              [240.6, 184.2, 0.5],
            ],
          },
        ],
      },
      { sessionFile: sessionKey, cwd: tempWorkspace },
    )
    await settle()

    const patchEventsOnB = phoneB.events.filter((e) => e.m === 'canvas.patch')
    expect(patchEventsOnB.length).toBeGreaterThanOrEqual(2)

    // 6. Reconnect cursor replay: re-opening from `created.seq` replays both user & AI patches without full snapshot download
    const replay = await phoneB.call('canvas.open', {
      sessionKey,
      boardId: 'exam-sheet-1',
      cursor: { epoch: created.epoch, seq: created.seq },
    })
    expect(replay.kind).toBe('replay')
    expect(replay.patches).toHaveLength(2)
    expect(replay.seq).toBeGreaterThan(patchRes.seq)
  })
})
