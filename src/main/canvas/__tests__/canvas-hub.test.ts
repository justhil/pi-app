import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import fc from 'fast-check'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasBoardPayload, CanvasEvent } from '@shared/canvas-types'

vi.mock('../../window', () => ({ getMainWindow: () => null }))
vi.mock('../../wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'native', distro: '' }) }))

import { readCanvasBoardAsset, saveCanvasBoardAsset } from '../canvas-assets'
import { CanvasHub } from '../canvas-hub'

describe('CanvasHub authoritative multi-peer engine & board assets', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'pi-canvas-hub-test-'))
  })

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('restores stripped legacy ink before saving and rejects stale re-import over the live board', async () => {
    const path = join(tempDir, 'legacy.canvas.json')
    const strokes = Array.from({ length: 181 }, (_, i) => ({ id: String(i), tool: 'pen', points: [[i, 4, 0.4]] }))
    await writeFile(path, JSON.stringify({ nodes: [], strokes }))
    const opts = { indexPath: join(tempDir, 'index'), broadcastToElectron: () => {} }
    const hub = new CanvasHub(opts)
    const legacy = { id: 'legacy', title: 'Legacy', kind: 'board', source: 'user', createdAt: 1, updatedAt: 1,
      payload: { nodes: [], filePath: path, strokes: [] } } as const
    await hub.importLegacyBoards({ surfaces: [{ ...legacy, payload: { ...legacy.payload, nodes: [], strokes: [] } }] })
    await hub.flushAll()
    expect((hub.getSurface(legacy.id)!.payload as CanvasBoardPayload).strokes).toHaveLength(181)
    hub.applyPatch(legacy.id, { removeStrokeIds: ['3'] })
    await hub.importLegacyBoards({ surfaces: [{ ...legacy, updatedAt: Number.MAX_SAFE_INTEGER, payload: { nodes: [] } }] })
    await hub.flushAll()
    const cold = new CanvasHub(opts)
    await cold.ensureHydrated()
    expect((cold.getSurface(legacy.id)!.payload as CanvasBoardPayload).strokes).toHaveLength(180)
    // A legacy source is no longer an autosave target. Only the private copy changes.
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ nodes: [], strokes })
  })

  it('sends only canonical new ink, never compacting edits or changing the default event contract', () => {
    const events: CanvasEvent[] = []
    const hub = new CanvasHub({ persistToDisk: false, broadcastToElectron: event => events.push(event) })
    const start = hub.presentSurface({ id: 'compact', title: 'Ink', kind: 'board', payload: { nodes: [] } })
    hub.presentSurface({ id: 'elsewhere', title: 'Other', kind: 'board', payload: { nodes: [] } })
    const stroke = { id: 'point', tool: 'pen' as const, size: 0.05, color: 'ink', points: [[1, 2, 0.5] as [number, number, number]] }
    const accepted = hub.applyPatch('compact', { opId: 'draw', upsertStrokes: [stroke] }, null, true)!
    expect(events.at(-1)).toMatchObject({ type: 'canvas-hub-ink', baseSeq: start.seq, seq: accepted.seq,
      stroke: { size: 1 }, opId: 'draw' })
    expect(events.at(-1)).not.toHaveProperty('surface')
    for (const change of [{ color: 'red' }, { size: 8 }, { points: [[31, 2, 0.6] as [number, number, number]] }]) {
      hub.applyPatch('compact', { opId: JSON.stringify(change), upsertStrokes: [{ ...stroke, ...change }] }, null, true)
      expect(events.at(-1)).toMatchObject({ type: 'canvas-hub-patch', appendBase: undefined })
    }
    hub.applyPatch('compact', { opId: 'other', upsertStrokes: [{ ...stroke, id: 'second' }] })
    expect(events.at(-1)).toMatchObject({ type: 'canvas-hub-patch', surface: { id: 'compact' } })
  })

  it('flush waits for in-flight writes, reports only the current outcome and preserves explicit destinations', async () => {
    const events: CanvasEvent[] = []
    const options = { indexPath: join(tempDir, 'index.json'), sessionsRoot: join(tempDir, 'sessions'),
      broadcastToElectron: (event: CanvasEvent) => events.push(event) }
    const hub = new CanvasHub(options)
    const input = { id: 'file', title: 'Draft', kind: 'board' as const, payload: { nodes: [] } }
    const first = hub.presentSurface(input)
    const pending = hub.flushAll()
    const explicit = join(tempDir, 'external.canvas.json')
    const last = hub.applyPatch(input.id, { filePath: explicit, title: 'Latest', upsertPages: [
      { id: 'p', index: 0, x: 1, y: 2, w: 300, h: 400 },
    ] })!
    await Promise.all([pending, hub.flushAll()])
    expect(first.surface.payload).not.toHaveProperty('filePath')
    const completions = events.filter(e => e.type === 'canvas-hub-save')
    expect(completions).toHaveLength(1)
    expect(completions[0]).toMatchObject({ boardId: input.id, seq: last.seq, state: 'saved', filePath: explicit })
    expect(JSON.parse(await readFile(explicit, 'utf8'))).toMatchObject({ title: 'Latest', payload: { pages: [{ id: 'p' }] } })
    const reader = new CanvasHub(options)
    await reader.ensureHydrated()
    expect(reader.getSurface(input.id)?.title).toBe('Latest')
    const bad = hub.applyPatch(input.id, { filePath: join(explicit, 'invalid.canvas.json') })!
    await hub.flushAll()
    expect(events.at(-1)).toMatchObject({ type: 'canvas-hub-save', seq: bad.seq, state: 'error' })
    const retry = hub.applyPatch(input.id, { filePath: explicit })!
    await hub.flushAll()
    expect(events.at(-1)).toMatchObject({ type: 'canvas-hub-save', seq: retry.seq, state: 'saved' })
  })

  it('keeps the last readable document across failed saves and recovers every edit on retry', async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { maxLength: 5 }), async failures => {
      const dir = await mkdtemp(join(tempDir, 'retry-'))
      const file = join(dir, 'saved.canvas.json')
      const opts = { indexPath: join(dir, 'index.json'), sessionsRoot: dir, broadcastToElectron: () => {} }
      const hub = new CanvasHub(opts)
      hub.presentSurface({ id: 'save', kind: 'board', title: 'start', payload: { nodes: [], filePath: file } })
      await hub.flushAll()
      // A file cannot be a directory. No fake I/O: the failed destination must never enter the index.
      const edits = [true, ...failures, false]
      const ids: string[] = []
      let saved = 0
      for (const [i, fail] of edits.entries()) {
        const id = String(i)
        ids.push(id)
        hub.applyPatch('save', { title: id, filePath: fail ? join(file, 'blocked.canvas.json') : file,
          upsertStrokes: [{ id, tool: 'pen', size: 2, color: 'ink', points: [[i, 1, 0.5]] }] })
        await hub.flushAll()
        expect(hub.getSurface('save')?.hub?.state).toBe(fail ? 'error' : 'saved')
        if (!fail) saved = ids.length
        const cold = new CanvasHub(opts)
        await cold.ensureHydrated()
        const board = cold.getSurface('save')!
        expect(board.title).toBe(saved ? ids[saved - 1] : 'start')
        const doc = board.payload as CanvasBoardPayload
        expect(doc.filePath).toBe(file)
        expect((doc.strokes ?? []).map(s => s.id)).toEqual(ids.slice(0, saved))
      }
    }), { seed: 0x5702, numRuns: 12, examples: [[[]], [[true, false, true]]] })
  })

  it('reopens the same local revision and its pose after a draft is pinned, promoted and persisted', async () => {
    const dir = tempDir
    const root = join(dir, 'workspace')
    await mkdir(root)
    const scope = { sessionFile: 'draft:1', workspaceRoot: root, boardId: 'test' }
    await writeFile(join(root, 'units.pi-review'), JSON.stringify({ format: 'pi-review/1', views: ['index'] }) + '\n' + JSON.stringify([
      { id: 'index', title: 'Units', kind: 'table', columns: ['Unit'], rows: [{ key: 'volt', values: ['V'] }] },
    ]))
    const opts = { indexPath: join(dir, 'boards.json'), sessionsRoot: join(dir, 'sessions'), broadcastToElectron: () => {} }
    const writer = new CanvasHub(opts)
    const payload = await writer.reviews.register('units.pi-review', scope)
    const [node] = payload.nodes
    const pose = { filter: 'V', scroll: [0, 0] as [number, number], locked: true }
    writer.presentSurface({ id: 'test', kind: 'board', title: 'Units', payload, workspaceRoot: root, sessionFile: scope.sessionFile, pinned: true })
    writer.applyPatch('test', { upsertNodes: [{ ...node, reviewPose: pose, x: 182 }], expandedNodeId: node.id })
    await writer.rebindSession(scope.sessionFile, 'saved', root)
    await writer.flushAll()
    const reader = new CanvasHub(opts)
    await reader.ensureHydrated()
    expect(reader.getSurface('test')).toMatchObject({ sessionFile: 'saved', payload: {
      expandedNodeId: node.id, nodes: [{ review: node.review, reviewPose: pose, x: 182 }],
    } })
    const q = { ...scope, source: node.review!.source, mode: 'verify' } as const
    expect(await reader.reviews.query(reader, q)).toEqual({ ok: false })
    expect(await reader.reviews.query(reader, { ...q, sessionFile: 'saved' })).toMatchObject({ ok: true, revision: node.review!.revision })
  })

  it('executes canvas_present / canvas_update / canvas_read (with headless screenshot) when desktop window is closed', async () => {
    const electronEvents: CanvasEvent[] = []
    const rasterSpy = vi.fn(async (svg: string) => {
      expect(svg).toContain('<svg')
      expect(svg).toContain('微积分练习题 1')
      return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', mimeType: 'image/png' as const }
    })

    const hub = new CanvasHub({
      indexPath: join(tempDir, 'hub-index.json'),
      persistToDisk: true,
      broadcastToElectron: (ev) => electronEvents.push(ev),
      headlessRasterizer: rasterSpy,
    })

    const sessionFile = '/home/u/.pi/agent/sessions/s1.jsonl'
    const presentRes = await hub.executeToolCall(
      'canvas_present',
      {
        id: 'calc-sheet',
        title: '微积分演算板',
        kind: 'board',
        payload: {
          nodes: [{ id: 'q1', type: 'note', x: 40, y: 40, w: 360, h: 200, title: '微积分练习题 1', markdown: '求 $\\int_0^1 x^2 dx$' }],
        },
      },
      { sessionFile, cwd: tempDir },
    )
    expect(presentRes.isError).toBeUndefined()

    // Concurrent edits: mobile user writes ink on problem 1 while AI writes grading checkmark & feedback note beside q1
    const mobilePatch = hub.applyPatch(
      'calc-sheet',
      {
        opId: 'mob-op-1',
        actor: 'mobile',
        upsertStrokes: [
          {
            id: 'user-step-1',
            tool: 'pen',
            color: 'ink',
            size: 3.5,
            author: 'user',
            layer: 'ink',
            points: [
              [60, 280, 0.4],
              [140, 284, 0.7],
              [220, 282, 0.5],
            ],
          },
        ],
      },
      tempDir,
    )
    expect(mobilePatch).not.toBeNull()

    // Duplicate retry with same opId is idempotently ignored without advancing seq
    const dupPatch = hub.applyPatch('calc-sheet', { opId: 'mob-op-1', actor: 'mobile', removeStrokeIds: ['user-step-1'] })
    expect(dupPatch?.duplicate).toBe(true)
    expect((dupPatch?.surface.payload as CanvasBoardPayload).strokes).toHaveLength(1)

    // AI grades concurrently via canvas_update
    const aiUpdateRes = await hub.executeToolCall(
      'canvas_update',
      {
        id: 'calc-sheet',
        upsertNodes: [
          {
            id: 'fb-1',
            type: 'note',
            place: { relativeTo: 'q1', side: 'right', gap: 32 },
            tone: 'emerald',
            title: '批改通过',
            markdown: '原函数 $\\frac{1}{3}x^3$ 推导正确！',
          },
        ],
        upsertStrokes: [
          {
            id: 'ai-check-1',
            tool: 'pen',
            color: '#e11d48',
            size: 4,
            points: [
              [240, 280, 0.6],
              [254, 294, 0.8],
              [284, 260, 0.5],
            ],
          },
        ],
      },
      { sessionFile, cwd: tempDir },
    )
    expect(aiUpdateRes.isError).toBeUndefined()

    // Both user handwriting AND AI grading coexist cleanly
    const readRes = await hub.executeToolCall(
      'canvas_read',
      { id: 'calc-sheet', includeScreenshot: true },
      { sessionFile, cwd: tempDir },
    )
    expect(readRes.isError).toBeUndefined()
    expect(readRes.content).toHaveLength(2)
    expect(readRes.content[1].type).toBe('image')
    expect(rasterSpy).toHaveBeenCalledTimes(1)

    const reportJson = JSON.parse((readRes.content[0] as { type: 'text'; text: string }).text)
    expect(reportJson.surfaces[0].spatial.nodeCount).toBe(2)
    expect(reportJson.surfaces[0].spatial.userStrokeCount).toBe(1)
    expect(reportJson.surfaces[0].spatial.aiStrokeCount).toBe(1)

    await hub.flushAll()
  })

  it('X2/X3: exactly the cursors crossing an undo or a delivery require a fresh board', async () => {
    const operations = fc.array(fc.constantFrom('ink', 'other', 'undo', 'replace', 'recreate'), { maxLength: 24 })
    await fc.assert(fc.asyncProperty(operations, async commands => {
      const hub = new CanvasHub({ persistToDisk: false, broadcastToElectron: () => {} })
      const scope = { workspaceRoot: null, sessionFile: null }
      const present = async (id: string, key: string) => {
        const result = await hub.executeToolCall('canvas_present', { id, kind: 'board', title: id,
          payload: { nodes: [{ type: 'note', id: key }], strokes: [] } }, {})
        expect(result.isError).toBeUndefined()
      }
      await present('other', 'n')
      await present('b', 'n')
      let card = 'n', boardId = 'b', floor = hub.openBoard(boardId)!.seq
      const itemId = hub.getSurface(boardId)!.library!.itemId
      const ink: string[] = [], cursors = [floor]
      for (const [i, command] of commands.entries()) {
        const id = String(i)
        if (command === 'other') hub.applyPatch('other', { title: id })
        else if (command === 'ink') {
          ink.push(id)
          hub.applyPatch(boardId, { upsertStrokes: [{ id, tool: 'pen', color: 'ink', size: 2, points: [[i, 0, 0.5]] }] })
        } else {
          ink.length = 0
          if (command === 'undo') floor = hub.applyPatch(boardId, { payloadPatch: { strokes: [] } })!.seq
          else {
            if (command === 'recreate') expect(await hub.removeSurface(boardId)).toBe(true)
            card = id
            await present('b', id)
            expect(hub.openBoard(boardId)).toBeNull()
            expect(hub.applyPatch(boardId, { title: 'late' })).toBeNull()
            if (command === 'recreate') await hub.libraryOpen({ ...scope, mode: 'reopen', itemId })
            boardId = hub.getSnapshot().surfaces.find(s => s.library?.itemId === itemId)!.id
            floor = hub.getSurface(boardId)!.hub!.seq
          }
        }
        cursors.push(hub.openBoard(boardId)!.seq)
      }
      for (const seq of cursors) {
        const result = hub.openBoard(boardId, { epoch: hub.epoch, seq })!
        expect(result.kind).toBe(seq < floor ? 'snapshot' : 'replay')
        if (seq < floor) {
          const board = result.surface!.payload as CanvasBoardPayload
          expect(board.nodes.map(n => n.id)).toEqual([card])
          expect((board.strokes ?? []).map(s => s.id)).toEqual(ink)
        } else {
          const expected = commands.flatMap((op, i) => op === 'ink' && cursors[i + 1] > seq ? [String(i)] : [])
          expect(result.patches!.flatMap(p => p.patch.upsertStrokes?.map(s => s.id) ?? [])).toEqual(expected)
        }
      }
    }), { seed: 0x5702, numRuns: 120, examples: [[['ink', 'undo']], [['replace']], [['other', 'recreate', 'ink']]] })
  })

  it('eviction respects board-specific floors, interleaved operations, and invalid cursors', () => {
    const hub = new CanvasHub({ persistToDisk: false, broadcastToElectron: () => {} })
    const cursor = (seq: number) => ({ seq, epoch: hub.epoch })
    for (const id of ['A', 'B']) hub.presentSurface({ id, kind: 'board', title: id, payload: { nodes: [] } })
    const base = hub.openBoard('A')!.seq
    const first = hub.applyPatch('A', { title: 'first' })!.seq
    for (let i = 0; i < 1999; i++) hub.applyPatch('B', { title: String(i) })
    expect(hub.openBoard('A', cursor(base))?.patches?.map(p => p.seq)).toEqual([first])
    const last = hub.applyPatch('B', { title: 'last' })!.seq
    expect(hub.openBoard('A', cursor(base))?.kind).toBe('snapshot')
    expect(hub.openBoard('A', cursor(first))?.patches).toEqual([])
    expect(hub.openBoard('B', cursor(base))?.patches).toHaveLength(2000)
    expect(hub.openBoard('B', cursor(last + 1))?.resync).toBe('gap')
  })

  it('wet tips never advance content, enter replay or survive a board snapshot', () => {
    const peers = fc.integer({ min: 0, max: 3 })
    fc.assert(fc.property(fc.array(fc.tuple(peers, fc.boolean(), fc.boolean()), { minLength: 1, maxLength: 32 }), steps => {
      const sent: string[] = []
      const hub = new CanvasHub({ persistToDisk: false, broadcastToElectron: ev => {
        if (ev.type === 'canvas-hub-ephemeral') sent.push(ev.frame.strokeId)
        if (ev.type === 'canvas-hub-state') throw new Error('watch must not restore a stale focus or snapshot')
        if (ev.type === 'canvas-hub-presence') {
          expect(ev.activePeersByBoard.wet ?? 0).toBe(viewers.size)
        }
      } })
      const { surface, seq } = hub.presentSurface({ id: 'wet', kind: 'board', title: 'Ink', payload: { nodes: [] } })
      const original = structuredClone(surface)
      const viewers = new Set<number>()
      const expected: string[] = []
      for (const [at, [peer, watch, ended]] of steps.entries()) {
        const actorId = String(peer), strokeId = 'tip-' + at
        if (watch) { viewers.add(peer); hub.watchBoard(actorId, 'wet') }
        else { viewers.delete(peer); hub.unwatchBoard(actorId, 'wet') }
        hub.publishEphemeralStroke({ boardId: 'wet', actorId, strokeId, tool: 'pen', color: 'ink', size: 2,
          points: ended ? [] : [[at, peer, 0.5]], at, ended })
        if (viewers.size >= 2) expected.push(strokeId)
      }
      expect(sent).toEqual(expected)
      expect(hub.getSurface('wet')).toEqual(original)
      expect(hub.openBoard('wet', { epoch: hub.epoch, seq })).toMatchObject({ kind: 'replay', seq, patches: [] })
    }), { seed: 0x5702, numRuns: 80 })
  })

  it('supports cursor-based replay vs snapshot resync and gates ephemeral nib stream by activePeerCount', () => {
    const ephemEvents: string[] = []
    const hub = new CanvasHub({
      persistToDisk: false,
      broadcastToElectron: (ev) => {
        if (ev.type === 'canvas-hub-ephemeral') ephemEvents.push(ev.frame.strokeId)
      },
    })

    const { seq: s1 } = hub.presentSurface({
      id: 'sketch-1',
      title: '架构草图',
      kind: 'board',
      payload: { nodes: [] },
      source: 'user',
    })

    // Only 1 viewer watching -> ephemeral nib stream is suppressed (zero wasted packets)
    expect(hub.watchBoard('mobile-1', 'sketch-1')).toBe(1)
    hub.publishEphemeralStroke({
      boardId: 'sketch-1',
      actorId: 'mobile-1',
      strokeId: 'live-1',
      tool: 'pen',
      color: 'ink',
      size: 3,
      points: [[10, 10, 0.5], [20, 20, 0.6]],
      at: Date.now(),
    })
    expect(ephemEvents).toHaveLength(0)

    // Desktop joins same board -> activePeerCount === 2 -> ephemeral nib stream flows live!
    expect(hub.watchBoard('desktop-main', 'sketch-1')).toBe(2)
    hub.publishEphemeralStroke({
      boardId: 'sketch-1',
      actorId: 'mobile-1',
      strokeId: 'live-2',
      tool: 'pen',
      color: 'ink',
      size: 3,
      points: [[10, 10, 0.5], [30, 30, 0.6]],
      at: Date.now(),
    })
    expect(ephemEvents).toEqual(['live-2'])

    // Apply 2 incremental patches, then reconnect with cursor s1 -> receives exact replay of 2 patches
    hub.applyPatch('sketch-1', { opId: 'p1', upsertPages: [{ id: 'pg-1', index: 0, x: 48, y: 48, w: 840, h: 1188 }] })
    const p2 = hub.applyPatch('sketch-1', { opId: 'p2', hideGradingLayer: true })!

    const replay = hub.openBoard('sketch-1', { epoch: hub.epoch, seq: s1 })
    expect(replay?.kind).toBe('replay')
    expect(replay?.patches).toHaveLength(2)
    expect(replay?.seq).toBe(p2.seq)

    const staleEpoch = hub.openBoard('sketch-1', { epoch: 'cv_old', seq: s1 })
    expect(staleEpoch?.kind).toBe('snapshot')
    expect(staleEpoch?.resync).toBe('epoch_changed')
  })

  it('enforces strict per-session asset & board isolation, migrates draft sessions on rebind, and blocks cross-session reads', async () => {
    const sessionsRoot = join(tempDir, 'sessions-vault')
    const sessionA = '/home/u/.pi/agent/sessions/session-a.jsonl'
    const sessionB = '/home/u/.pi/agent/sessions/session-b.jsonl'
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

    const savedA = await saveCanvasBoardAsset({
      bytes: pngBytes,
      mime: 'image/png',
      name: 'Exam Page 1.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      sessionsRoot,
    })
    expect(savedA.assetPath).toMatch(/^canvas-asset:\/\/s-[0-9a-f]{16}\/[0-9a-f]{16}-exam-page-1\.png$/)

    // Owner Session A can read its own asset
    const loadedByA = await readCanvasBoardAsset({
      filePath: savedA.assetPath,
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      sessionsRoot,
    })
    expect(loadedByA).not.toBeNull()
    expect(loadedByA?.mime).toBe('image/png')
    expect(Buffer.from(loadedByA!.bytes)).toEqual(Buffer.from(pngBytes))

    // Another Session B in the EXACT SAME workspace CANNOT read Session A's asset!
    const blockedByB = await readCanvasBoardAsset({
      filePath: savedA.assetPath,
      sessionFile: sessionB,
      workspaceRoot: tempDir,
      referencedPaths: new Set(),
      sessionsRoot,
    })
    expect(blockedByB).toBeNull()

    // Unreferenced workspace secret file & path traversal are always blocked
    const secretFile = join(tempDir, 'secret.png')
    await writeFile(secretFile, pngBytes)
    const blockedUnref = await readCanvasBoardAsset({
      filePath: 'secret.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      referencedPaths: new Set(),
      sessionsRoot,
    })
    expect(blockedUnref).toBeNull()

    const allowedRef = await readCanvasBoardAsset({
      filePath: 'secret.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      referencedPaths: new Set(['secret.png']),
      sessionsRoot,
    })
    expect(allowedRef).not.toBeNull()

    const traversal = await readCanvasBoardAsset({
      filePath: '../outside.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      referencedPaths: new Set(['../outside.png']),
      sessionsRoot,
    })
    expect(traversal).toBeNull()

    // Strict hub visibility: draft (null) board NEVER leaks into Session B, and rebinds cleanly to Session A!
    const hub = new CanvasHub({
      indexPath: join(tempDir, 'iso-index.json'),
      sessionsRoot,
      persistToDisk: true,
      broadcastToElectron: () => {},
    })
    const draftAsset = await saveCanvasBoardAsset({
      bytes: pngBytes,
      mime: 'image/png',
      name: 'draft-paste.png',
      sessionFile: null,
      sessionsRoot,
    })
    hub.presentSurface({
      id: 'draft-board',
      title: '草稿画板',
      kind: 'board',
      source: 'user',
      sessionFile: null,
      workspaceRoot: tempDir,
      payload: {
        layout: 'free',
        nodes: [{ id: 'img-1', type: 'image', x: 20, y: 20, w: 300, h: 200, filePath: draftAsset.assetPath }],
        edges: [],
      },
    })
    expect(hub.listForSession(sessionB)).toHaveLength(0)
    expect(hub.isBoardAccessibleBySession('draft-board', sessionB)).toBe(false)

    // Materialize draft -> sessionA: board & asset URI migrate seamlessly into sessionA's vault!
    const rebound = await hub.rebindSession(null, sessionA, tempDir)
    expect(rebound).toBe(1)
    expect(hub.listForSession(sessionA).map((s) => s.id)).toEqual(['draft-board'])
    expect(hub.listForSession(sessionB)).toHaveLength(0)
    const migratedUri = (hub.getSurface('draft-board')!.payload as CanvasBoardPayload).nodes[0].filePath!
    expect(migratedUri).toMatch(/^canvas-asset:\/\/s-[0-9a-f]{16}\//)
    const loadedMigrated = await readCanvasBoardAsset({
      filePath: migratedUri,
      sessionFile: sessionA,
      sessionsRoot,
    })
    expect(loadedMigrated).not.toBeNull()
  })
})
