import fc from 'fast-check'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CanvasInkStroke, CanvasPatchOp } from '@shared/canvas-types'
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
    hub = new CanvasHub({ sessionsRoot: join(tempWorkspace, 'sessions'), persistToDisk: false, broadcastToElectron: () => {} })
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

  it('X4: board and operation ids are independent even across delimiter collisions and retries', () => {
    fc.assert(fc.property(fc.uuid(), fc.string({ maxLength: 12 }), fc.uuid(), (a, b, c) => {
      const first = a + ':' + b
      for (const id of [a, first]) hub.presentSurface({ id, title: id, kind: 'board', payload: { nodes: [] } })
      const x = hub.applyPatch(first, { opId: c, title: 'first' })!
      const y = hub.applyPatch(a, { opId: b + ':' + c, title: 'second' })!
      expect(y.seq).toBeGreaterThan(x.seq)
      expect(hub.applyPatch(first, { opId: c, title: 'retry' })?.duplicate).toBe(true)
      expect(hub.getSurface(first)?.title).toBe('first')
      expect(hub.getSurface(a)?.title).toBe('second')
    }), { seed: 0x5702, numRuns: 80 })
  })

  it.each(['X2 undo', 'X3 replace', 'recreate', 'collapse', 'metadata'])(
    '%s: live and reconnect cross the same snapshot boundary', async mode => {
      const phone = await pairPhone('Tablet')
      let boardId = 'boundaries'
      const present = async (id: string) => {
        const result = await hub.executeToolCall('canvas_present', { id: 'boundaries', title: id,
          kind: 'board', payload: { nodes: [{ id, type: 'note', x: 0, y: 0 }], expandedNodeId: id,
            strokes: [{ id, tool: 'pen', color: 'ink', size: 2, points: [[0, 0, 0.5]] }] } }, { sessionFile: sessionKey })
        expect(result.isError).toBeUndefined()
      }
      await present('old')
      const old = await phone.call('canvas.open', { sessionKey, boardId })
      const cursor = { epoch: old.epoch, seq: old.seq }
      if (mode === 'X2 undo') hub.applyPatch(boardId, { payloadPatch: { strokes: [] } })
      else if (mode === 'collapse') hub.applyPatch(boardId, { expandedNodeId: null })
      else if (mode === 'metadata') hub.applyPatch(boardId, { filePath: 'board.canvas.json' })
      else {
        if (mode === 'recreate') {
          expect(await hub.removeSurface(boardId)).toBe(true)
          await expect(phone.call('canvas.create', { sessionKey, boardId, title: 'same id' })).rejects.toThrow()
          expect(await hub.libraryOpen({ sessionFile: sessionKey, workspaceRoot: null, mode: 'reopen', boardId }))
            .toMatchObject({ ok: true, surface: { id: boardId } })
        } else {
          const itemId = hub.getSurface(boardId)!.library!.itemId
          await present('new')
          await expect(phone.call('canvas.open', { sessionKey, boardId, cursor })).rejects.toThrow()
          await expect(phone.call('canvas.patch', {
            sessionKey, boardId, patch: { opId: 'late', title: 'must stay on v1' },
          })).rejects.toThrow()
          const next = hub.getSnapshot().surfaces.find(board => board.library?.itemId === itemId)!
          expect(next.id).not.toBe(boardId)
          expect(next.title).toBe('new')
          expect(phone.events.some(e => e.m === 'canvas.listChanged')).toBe(true)
          boardId = next.id
        }
      }
      const after = await phone.call('canvas.open', { sessionKey, boardId, cursor })
      const fresh = await phone.call('canvas.open', { sessionKey, boardId })
      expect(after.kind).toBe('snapshot')
      expect(after.board).toEqual(fresh.board)
      if (mode !== 'recreate' && mode !== 'X3 replace') {
        const live = phone.events.filter(e => e.m === 'canvas.patch').at(-1)
        expect(live?.p).toMatchObject({ board: fresh.board })
      }
      if (mode === 'X2 undo') expect(fresh.board?.strokes).toEqual([])
      if (mode === 'X3 replace') expect(fresh.board?.nodes.map(n => n.id)).toEqual(['new'])
      if (mode === 'recreate') expect(fresh.board?.nodes.map(n => n.id)).toEqual(['old'])
      const caughtUp = await phone.call('canvas.open', { sessionKey, boardId, cursor: { epoch: after.epoch, seq: after.seq } })
      expect(caughtUp.patches).toEqual([])
    })

  it.each(['switch', 'unwatch', 'leave'] as const)('cannot restore a slow canvas subscription after %s', async action => {
    const phone = await pairPhone('Tablet')
    const other = host.addSession(tempWorkspace, 'Other session', [])
    hub.presentSurface({ id: 'a', sessionFile: sessionKey, title: 'A', kind: 'board', payload: { nodes: [] } })
    hub.presentSurface({ id: 'b', sessionFile: other, title: 'B', kind: 'board', payload: { nodes: [] } })
    let signal!: () => void
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { signal = resolve })
    const discover = hub.discoverWorkspaceBoards.bind(hub)
    hub.discoverWorkspaceBoards = async (project, file) => {
      if (file === sessionKey) {
        signal()
        await hold
      }
      return discover(project, file)
    }
    const slow = phone.call('canvas.open', { sessionKey, boardId: 'a' })
    await started
    try {
      if (action === 'switch') await phone.call('canvas.open', { sessionKey: other, boardId: 'b' })
      else await phone.call('canvas.unwatch', action === 'leave' ? {} : { boardId: 'a' })
    } finally {
      release()
    }
    await slow
    expect(hub.activePeerCount('a')).toBe(0)
    if (action === 'switch') {
      hub.applyPatch('b', { title: 'Live B' })
      await settle()
      expect(phone.events.filter(e => e.m === 'canvas.patch').at(-1)?.p).toMatchObject({ boardId: 'b' })
    }
  })

  it('syncs an offline creation without moving the desktop or subscribing over a different session', async () => {
    const phone = await pairPhone('Phone')
    const other = host.addSession(tempWorkspace, 'Other session', [])
    hub.presentSurface({ id: 'focus', sessionFile: sessionKey, title: 'A', kind: 'board', payload: { nodes: [] } })
    await phone.call('canvas.open', { sessionKey, boardId: 'focus' })
    await phone.call('canvas.create', { sessionKey: other, boardId: 'from-offline', title: 'Pending', watch: false })
    expect(hub.getSnapshot().activeSurfaceId).toBe('focus')
    expect(hub.activePeerCount('from-offline')).toBe(0)
    hub.applyPatch('focus', { title: 'Live A' })
    await settle()
    expect(phone.events.filter(e => e.m === 'canvas.patch').at(-1)?.p).toMatchObject({ boardId: 'focus' })
  })

  it('keeps live and replay identical to the Kotlin reducer vectors for every incremental prefix', async () => {
    const phone = await pairPhone('Tablet')
    const boardId = 'vectors'
    const ink: CanvasInkStroke = { id: 's', tool: 'pen', size: 2, color: 'ink', points: [[1, 2, 0.45], [3.46, 5, 0.6, 0.1, 0.2]] }
    hub.presentSurface({ id: boardId, sessionFile: sessionKey, kind: 'board', title: 'Sheet', payload: {
      nodes: [{ id: 'a', type: 'note' }, { id: 'b', type: 'note' }], edges: [{ id: 'e', from: 'a', to: 'b' }],
    } })
    const open = () => phone.call('canvas.open', { sessionKey, boardId })
    const initial = await open()
    const cursor = { epoch: initial.epoch, seq: initial.seq }
    const commands: CanvasPatchOp[] = [
      { upsertStrokes: [ink, { ...ink, id: 'ai', author: 'ai' }], background: { pattern: 'grid' } },
      { removeNodeIds: ['a'], background: { tone: 'paper' }, hideGradingLayer: true },
      { upsertPages: [{ id: 'p', index: 0, x: 21.4, y: 50, w: 180, h: 325 }], title: 'P1' },
      { clearAuthorStrokes: 'ai', upsertStrokes: [{ ...ink, size: 4 }], expandedNodeId: 'b' },
      { removeStrokeIds: ['s'], removePageIds: ['p'], hideGradingLayer: false },
      { replaceStrokes: [{ ...ink, id: 'arrow', tool: 'arrow' }] },
    ]
    const steps = []
    for (const command of commands) {
      hub.applyPatch(boardId, command)
      const replay = await phone.call('canvas.open', { sessionKey, boardId, cursor })
      const fresh = await open()
      expect(replay.kind).toBe('replay')
      expect(replay.patches).toHaveLength(steps.length + 1)
      const delta = replay.patches!.at(-1)!
      expect(phone.events.filter(e => e.m === 'canvas.patch').at(-1)?.p).toEqual({
        ...delta, boardId, epoch: cursor.epoch, activePeerCount: fresh.activePeerCount,
      })
      expect(fresh.board!.updatedAt).toBe(delta.updatedAt)
      // Verify real clocks above, use logical ticks only for the reproducible cross-language fixture.
      steps.push({ delta: { ...delta, updatedAt: delta.seq }, expected: { ...fresh.board!, updatedAt: delta.seq } })
    }
    const vectors = { initial: { ...initial.board!, updatedAt: initial.seq }, steps }
    const file = join(__dirname, '../../../../packages/shared/remote/fixtures/canvas-replay.json')
    if (process.env.UPDATE_FIXTURES === '1') await writeFile(file, JSON.stringify(vectors, null, 2) + '\n')
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(vectors)
  })

  it('an outbox receipt is not a cursor for changes made while the tablet was unwatched', async () => {
    const phone = await pairPhone('Tablet')
    const stroke = (id: string): CanvasInkStroke => ({ id, tool: 'pen', size: 2, color: 'ink', points: [[1, 2, 0.5], [4, 5, 0.6]] })
    let attempt = 0
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 24 }), async count => {
      // Shrinking can reuse the same count, but must never reuse a previous board/op pair.
      const boardId = 'offline-' + ++attempt
      hub.presentSurface({ id: boardId, sessionFile: sessionKey, title: boardId, kind: 'board', payload: { nodes: [] } })
      const initial = await phone.call('canvas.open', { sessionKey, boardId })
      await phone.call('canvas.unwatch', { boardId })
      const peers = Array.from({ length: count }, (_, i) => stroke('peer-' + i))
      for (const line of peers) hub.applyPatch(boardId, { upsertStrokes: [line] })
      const ack = await phone.call('canvas.patch', {
        sessionKey, boardId, patch: { opId: 'sent', actor: 'mobile', upsertStrokes: [stroke('mine')] },
      })
      const read = ({ epoch, seq }: { epoch: string; seq: number }) =>
        phone.call('canvas.open', { sessionKey, boardId, cursor: { epoch, seq } })
      // Negative control: advancing to the outbound receipt hides every peer stroke.
      expect((await read(ack)).patches).toEqual([])
      const replay = await read(initial)
      const fresh = await phone.call('canvas.open', { sessionKey, boardId })
      const ids = [...peers.map(s => s.id), 'mine']
      expect(replay.patches?.flatMap(p => p.patch.upsertStrokes?.map(s => s.id) ?? [])).toEqual(ids)
      expect(fresh.board?.strokes.map(s => s.id)).toEqual(ids)
      await phone.call('canvas.unwatch', { boardId })
    }), { seed: 0x5702, numRuns: 12, examples: [[1], [2], [7]] })
  })

  it('does not replay child removal alone when the enclosing group moves', async () => {
    const phone = await pairPhone('Tablet')
    let attempt = 0
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 900 }), async dx => {
      const boardId = 'groups-' + ++attempt
      hub.presentSurface({ id: boardId, title: 'Groups', sessionFile: sessionKey, kind: 'board', payload: {
        nodes: [{ id: 'g', type: 'group' }, { id: 'first', groupId: 'g', type: 'note', x: 50, y: 60 },
          { id: 'last', groupId: 'g', type: 'note', x: 50 + dx, y: 60 }],
      } })
      const before = await phone.call('canvas.open', { sessionKey, boardId })
      const cursor = { epoch: before.epoch, seq: before.seq }
      hub.applyPatch(boardId, { removeNodeIds: ['first'] })
      const rejoin = await phone.call('canvas.open', { sessionKey, boardId, cursor })
      const fresh = await phone.call('canvas.open', { sessionKey, boardId })
      const groupX = fresh.board!.nodes.find(n => n.id === 'g')!.x
      expect(groupX - before.board!.nodes.find(n => n.id === 'g')!.x).toBe(dx)
      expect(rejoin.board).toEqual(fresh.board)
      expect(phone.events.filter(e => e.m === 'canvas.patch').at(-1)?.p).toMatchObject({ board: fresh.board })
    }), { seed: 0x5702, numRuns: 12 })
  })

  it('reports the current revision without granting access to an earlier one', async () => {
    const phone = await pairPhone('Tablet')
    const publish = (title: string) => hub.executeToolCall('canvas_present', {
      id: 'assembly', title, kind: 'board',
      payload: { nodes: [{ id: 'note', type: 'note', markdown: title, w: 240, h: 140, x: 0, y: 0 }] },
    }, { sessionFile: sessionKey })
    await publish('Initial drawing')
    const first = (await phone.call('canvas.list', { sessionKey })).boards[0]
    expect(first.version).toBeUndefined()
    await publish('Revised drawing')
    const { boards } = await phone.call('canvas.list', { sessionKey })
    expect(boards).toHaveLength(1)
    expect(boards[0]).toMatchObject({ title: 'Revised drawing', version: 2 })
    expect(boards[0].id).not.toBe(first.id)
    const current = await phone.call('canvas.open', { sessionKey, boardId: boards[0].id })
    expect(current.board?.version).toBe(2)
    expect(JSON.stringify(current)).not.toMatch(/Initial drawing|itemId|workspaceRoot|previousBoardId/)
    await expect(phone.call('canvas.open', { sessionKey, boardId: first.id })).rejects.toThrow()
    await expect(phone.call('canvas.patch', {
      sessionKey, boardId: first.id, patch: { opId: 'late', actor: 'mobile', title: 'Late change' },
    })).rejects.toThrow()
    await expect(phone.call('canvas.create', { sessionKey, boardId: first.id, title: 'Collision' })).rejects.toThrow()
  })

  it('checks the physical canvas again at delivery without invalidating an accepted receipt', async () => {
    const phone = await pairPhone('Tablet')
    const publish = (title: string) => hub.executeToolCall('canvas_present', {
      id: 'outline', title, kind: 'board', payload: { nodes: [{ id: 'n', type: 'note', markdown: title }] },
    }, { sessionFile: sessionKey, cwd: tempWorkspace })
    const sent = (canvasBoardId: string, clientMessageId: string, key = sessionKey) =>
      phone.call('turn.send', { sessionKey: key, canvasBoardId, clientMessageId, text: 'Explain the drawing', mode: 'prompt' })
    await publish('Version one')
    const first = (await phone.call('canvas.list', { sessionKey })).boards[0].id
    expect(first).toBe('outline')
    await expect(sent(first, 'earliest')).resolves.toMatchObject({ accepted: true })
    await publish('Version two')
    const current = (await phone.call('canvas.list', { sessionKey })).boards[0].id
    expect(current).not.toBe(first)
    await expect(sent(first, 'earliest')).resolves.toMatchObject({ accepted: true, duplicate: true })
    await expect(sent(first, 'outdated')).rejects.toThrow(/canvas_reference_changed/)
    const other = host.addSession(tempWorkspace, 'Other', [])
    await expect(sent(current, 'different', other)).rejects.toThrow(/canvas_reference_changed/)
    await expect(sent(current, 'received')).resolves.toMatchObject({ accepted: true })
    await phone.call('canvas.close', { sessionKey, boardId: current })
    await expect(sent(current, 'closed-id')).rejects.toThrow(/canvas_reference_changed/)
    expect(host.calls.sent).toHaveLength(2)
  })

  it('excludes local review boards from list, replay, replacement and deletion', async () => {
    const phone = await pairPhone('Tablet')
    const boardId = 'private-review'
    hub.presentSurface({ id: boardId, title: 'Local', kind: 'board', sessionFile: sessionKey, payload: {
      nodes: [{ id: 'local', type: 'review-view', w: 420, h: 400, x: 0, y: 0 }], edges: [],
    } })
    const list = await phone.call('canvas.list', { sessionKey })
    expect(JSON.stringify(list)).not.toContain(boardId)
    await expect(phone.call('canvas.open', { sessionKey, boardId })).rejects.toThrow()
    await expect(phone.call('canvas.close', { sessionKey, boardId })).rejects.toThrow()
    await expect(phone.call('canvas.create', { sessionKey, boardId, title: 'other' })).rejects.toThrow()
    await expect(phone.call('canvas.patch', { sessionKey, boardId, patch: { opId: 'clear', actor: 'mobile', removeNodeIds: ['local'] } })).rejects.toThrow()
    await phone.call('canvas.close', { sessionKey, clearNonPinned: true })
    expect(hub.isLocalReview(boardId)).toBe(true)
    hub.applyPatch(boardId, { removeNodeIds: ['local'] })
    await expect(phone.call('canvas.open', { sessionKey, boardId })).rejects.toThrow()
    expect(hub.isLocalReview(boardId)).toBe(true)
  })

  it.each(['single', 'bulk'])('rejects local review id reuse and keeps its notifications and replay private after %s close', async mode => {
    const phone = await pairPhone('Tablet')
    const cursor = await phone.call('canvas.list', { sessionKey })
    const boardId = 'review-reused'
    hub.presentSurface({ id: boardId, title: 'Private review', kind: 'board', sessionFile: sessionKey,
      payload: { nodes: [{ id: 'local', type: 'review-view', x: 0, y: 0, w: 420, h: 400 }], edges: [] } })
    hub.applyPatch(boardId, { title: 'Private annotation', removeNodeIds: ['local'] })
    if (mode === 'single') await hub.removeSurface(boardId)
    else {
      hub.presentSurface({ id: 'ordinary', title: 'Shared', kind: 'board', sessionFile: sessionKey, payload: { nodes: [], edges: [] } })
      await hub.clearNonPinned(sessionKey)
    }
    await phone.call('canvas.list', { sessionKey })
    const notices = phone.events.filter(e => e.m === 'canvas.listChanged')
    expect.soft(notices).toHaveLength(mode === 'single' ? 0 : 2)
    expect.soft(JSON.stringify(notices)).not.toContain(boardId)
    await expect(phone.call('canvas.create', { sessionKey, boardId, title: 'Shared replacement' })).rejects.toThrow()
    await expect(phone.call('canvas.open', { sessionKey, boardId })).rejects.toThrow()
    await phone.call('canvas.create', { sessionKey, boardId: 'separate', title: 'Shared replacement' })
    const opened = await phone.call('canvas.open', {
      sessionKey, boardId: 'separate', cursor: { epoch: cursor.epoch, seq: cursor.seq },
    })
    expect(JSON.stringify(opened)).not.toContain('Private')
    if (opened.kind === 'replay') expect(opened.patches?.map(item => item.patch.title)).toEqual(['Shared replacement'])
    else expect(opened.board?.title).toBe('Shared replacement')
  })

  it('allows redo only for the peer that removed a page in the same live board instance', async () => {
    const phone = await pairPhone('Phone')
    const tablet = await pairPhone('Tablet')
    const boardId = 'drawings'
    const image = { sessionKey, name: 'sheet.png', mime: 'image/png', data: Buffer.from('sheet').toString('base64') }
    const { assetPath } = await phone.call('canvas.asset.upload', image)
    const page = { id: 'p1', index: 0, x: 0, y: 0, w: 840, h: 1188, backgroundFilePath: assetPath }
    await phone.call('canvas.create', { sessionKey, boardId, title: 'Sheets', pages: [page] })
    await phone.call('canvas.create', { sessionKey, boardId: 'other', title: 'Notes' })
    const undo = { sessionKey, boardId, patch: { opId: 'undo', removePageIds: ['p1'] } }
    const redo = { sessionKey, boardId, patch: { opId: 'redo', upsertPages: [page] } }
    const uploadRequired = 'canvas_upload_required:' + assetPath.split('/').at(-1)!.slice(0, 16)
    await phone.call('canvas.patch', undo)
    await expect(phone.call('canvas.asset.get', { sessionKey, path: assetPath })).rejects.toThrow()
    await expect(tablet.call('canvas.patch', redo)).rejects.toThrow(uploadRequired)
    await expect(phone.call('canvas.patch', { ...redo, boardId: 'other' })).rejects.toThrow(uploadRequired)
    await expect(phone.call('canvas.create', { sessionKey, boardId: 'copy', title: 'Copy', pages: [page] }))
      .rejects.toThrow(uploadRequired)
    await phone.call('canvas.patch', redo)
    expect((await phone.call('canvas.patch', redo)).duplicate).toBe(true)
    expect((await tablet.call('canvas.asset.get', { sessionKey, path: assetPath })).data).toBe(image.data)
    // A subsequent desktop removal cannot be undone with a receipt already used.
    hub.applyPatch(boardId, { removePageIds: ['p1'] })
    const again = { ...redo, patch: { ...redo.patch, opId: 'again' } }
    await expect(phone.call('canvas.patch', again)).rejects.toThrow(uploadRequired)
    // A client retaining the bytes can republish them, without a historical read.
    expect((await phone.call('canvas.asset.upload', image)).assetPath).toBe(assetPath)
    await phone.call('canvas.patch', again)
    await phone.call('canvas.patch', { ...undo, patch: { ...undo.patch, opId: 'remove-again' } })
    await phone.call('canvas.close', { sessionKey, boardId })
    expect(await hub.libraryOpen({ sessionFile: sessionKey, workspaceRoot: tempWorkspace, boardId, mode: 'reopen' })).toMatchObject({ ok: true })
    await expect(phone.call('canvas.patch', { ...redo, patch: { ...redo.patch, opId: 'after-reopen' } }))
      .rejects.toThrow(uploadRequired)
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
