import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasBoardPayload, CanvasEvent, CanvasInkStroke, CanvasSurface } from '@shared/canvas-types'
import type { CanvasLibraryTarget } from '@shared/canvas-library'
import { CanvasHub } from '../canvas-hub'
import { openCanvasBoardDocument, saveCanvasBoardDocument } from '../canvas-board-files'
import { readCanvasBoardAsset, saveCanvasBoardAsset, serializeBoardFile } from '../canvas-assets'
import { parseLibrary } from '../canvas-library'

const ink = (id: string): CanvasInkStroke => ({
  id, tool: 'pen', author: 'user', size: 3, color: 'ink', points: [[0, 1, 0.2], [45, 25, 0.7]],
})
const board = (id: string) => ({
  id, title: 'Drawing', source: 'user' as const, kind: 'board' as const,
  payload: { nodes: [{ id: 'label', type: 'note' as const, markdown: id }] },
})
const cached = (id: string): CanvasSurface => ({ ...board(id), createdAt: 1, updatedAt: 2 })
const hash = (raw: string) => createHash('sha256').update(raw).digest('hex')
const gate = () => {
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  return { release, waiting }
}

function success<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Error(JSON.stringify(result))
  return result as Extract<T, { ok: true }>
}

describe('CanvasHub durable catalog', () => {
  let dir: string, indexPath: string, library: string, sessionsRoot: string
  let hub: CanvasHub
  const open = () => new CanvasHub({ indexPath, sessionsRoot, broadcastToElectron: () => {} })
  const scope = () => ({ workspaceRoot: dir, sessionFile: 'draft:a' })
  const ctx = () => ({ cwd: dir, sessionFile: scope().sessionFile })
  const list = async (trash = false) => success(await hub.libraryList({ ...scope(), trash }))
  const change = async (targets: CanvasLibraryTarget[], action: 'trash' | 'restore' | 'close') =>
    success(await hub.libraryChange({ ...scope(), generation: (await list()).generation, targets, action }))
  const preview = async (targets: CanvasLibraryTarget[]) =>
    success(await hub.libraryCleanup({ ...scope(), generation: (await list()).generation, targets, action: 'preview' }))
  const asset = (name: string, data: string) => saveCanvasBoardAsset({
    name, bytes: Buffer.from(data), mime: 'image/png', sessionFile: scope().sessionFile, sessionsRoot, sharedUpload: true,
  })
  const present = async (id: string, toolCallId: string, text = toolCallId) => {
    const payload = { nodes: [{ id: 'label', type: 'note', markdown: text }] }
    const result = await hub.executeToolCall('canvas_present', { id, kind: 'board', title: 'Drawing', payload },
      { ...ctx(), toolCallId })
    expect(result.isError, JSON.stringify(result)).toBeUndefined()
  }
  const cold = async () => {
    hub = open()
    await hub.ensureHydrated()
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pi-canvas-library-'))
    indexPath = join(dir, 'hub-index-v1.json')
    library = indexPath + '.library-v2.json'
    sessionsRoot = join(dir, 'vault')
    hub = open()
  })
  afterEach(async () => {
    await hub.flushAll()
    await rm(dir, { recursive: true, force: true })
  })

  it('treats an explicitly empty legacy cache as a completed import, across restarts', async () => {
    await hub.ensureHydrated()
    expect(await readdir(dir)).toEqual([])
    await hub.importLegacyBoards({ surfaces: [] })
    await cold()
    await hub.importLegacyBoards({ surfaces: [cached('late')], activeSurfaceId: 'late' })
    expect(hub.getSnapshot()).toMatchObject({ surfaces: [], activeSurfaceId: null })
  })

  it('merges a readable v1 index and the first cache once, preserving physical IDs and data', async () => {
    const input = { ...board('first'), ...scope() }
    const file = await saveCanvasBoardDocument({ ...input, sessionsRoot, payload: { ...input.payload, strokes: [ink('kept')] } })
    const original = JSON.stringify({ version: 1, activeSurfaceId: 'first', entries: [
      { ...scope(), id: input.id, title: input.title, source: input.source, createdAt: 1, updatedAt: 2, filePath: file.filePath },
      { ...scope(), id: 'missing', title: 'Missing', source: 'ai', createdAt: 2, updatedAt: 3, filePath: join(dir, 'gone.canvas.json') },
    ] })
    await writeFile(indexPath, original)
    await hub.importLegacyBoards({
      surfaces: ['first', 'second', 'missing'].map(id => ({ ...cached(id), sessionFile: scope().sessionFile })),
      workspaceRoot: dir,
    })
    await cold()
    expect(await readFile(indexPath, 'utf8')).toBe(original)
    expect((await list()).total).toBe(3)
    expect((await list()).items.find(i => i.title === 'Missing')).toMatchObject({ status: 'closed', latest: { unavailable: true } })
    expect(hub.getSurface('first')!.payload).toMatchObject({ strokes: [ink('kept')] })
    expect(hub.getSurface('second')!.payload).toMatchObject({ nodes: [{ markdown: 'second' }] })
    expect(hub.getSurface('missing')).toBeNull()
    expect(await hub.removeSurface('second')).toBe(true)
    await cold()
    await hub.importLegacyBoards({ surfaces: [cached('second'), cached('third')] })
    expect(hub.getSnapshot().surfaces.map(s => s.id)).toEqual(['first'])
  })

  it('blocks all writes when the current catalog is damaged instead of loading an older empty index', async () => {
    await writeFile(library, '{')
    await writeFile(indexPath, JSON.stringify({ version: 1, entries: [] }))
    await hub.importLegacyBoards({ surfaces: [cached('stale')] })
    expect(await hub.libraryList(scope())).toEqual({ ok: false, error: 'unavailable' })
    await expect(hub.createSurface(board('new'))).rejects.toThrow('unavailable')
    expect(await readFile(library, 'utf8')).toBe('{')
  })

  it('keeps the previous index and document readable if the catalog rename fails, then retries on close', async () => {
    await hub.createSurface({ ...scope(), ...board('file') })
    const saved = (hub.getSurface('file')!.payload as CanvasBoardPayload).filePath!
    const raw = await readFile(saved, 'utf8')
    const prior = await readFile(library, 'utf8')
    await rename(library, library + '.blocked')
    await mkdir(library)
    try {
      hub.applyPatch('file', { upsertStrokes: [ink('last')] })
      expect(await hub.removeSurface('file')).toBe(false)
      expect(hub.getSurface('file')?.hub?.state).toBe('error')
      expect(await readFile(saved, 'utf8')).toBe(raw)
    } finally {
      await rmdir(library)
      await rename(library + '.blocked', library)
    }
    expect(await readFile(library, 'utf8')).toBe(prior)
    const reader = open()
    await reader.ensureHydrated()
    expect(reader.getSurface('file')?.id).toEqual('file')
    expect(await hub.removeSurface('file')).toBe(true)
    await cold()
    expect(hub.getSurface('file')).toBeNull()
    const reopened = success(await hub.libraryOpen({ ...scope(), boardId: 'file', mode: 'reopen' }))
    expect(reopened.surface.payload).toMatchObject({ strokes: [ink('last')] })
    expect((await openCanvasBoardDocument({ filePath: saved, allowAnyPath: true })).document?.payload.strokes)
      .toMatchObject([ink('last')])
  })

  it('keeps a completed delivery separate from the previous pen gesture when the desktop initially declines to switch', async () => {
    await present('part', 'one')
    let ready = false
    hub.setPrepareTransition(async () => ready)
    await present('part', 'two')
    expect(hub.getSurface('part')?.library?.version).toBe(1)
    hub.applyPatch('part', { upsertStrokes: [ink('last')] })
    expect((await hub.executeToolCall('canvas_update', { id: 'part', title: 'Latest' }, ctx())).isError).toBeUndefined()
    const item = (await list()).items[0]
    ready = true
    const reopened = success(await hub.libraryOpen({ ...scope(), itemId: item.itemId, mode: 'reopen' }))
    expect(reopened.surface).toMatchObject({ id: item.latest.boardId, title: 'Latest', library: { version: 2 } })
    expect(hub.applyPatch('part', { title: 'late' })).toBeNull()
    const previous = success(await hub.libraryOpen({ ...scope(), boardId: 'part', mode: 'view' }))
    expect(previous.surface.payload).toMatchObject({ strokes: [ink('last')], nodes: [{ markdown: 'one' }] })
  })

  it('recovers the catalog side of an interrupted document replacement and respects a later commit', async () => {
    await hub.createSurface({ ...scope(), ...board('version') })
    const path = (hub.getSurface('version')!.payload as CanvasBoardPayload).filePath!
    const original = await readFile(path, 'utf8')
    const catalog = await readFile(library, 'utf8')
    // Simulate termination at both sides of the final index rename.
    for (const committed of [false, true]) {
      const id = randomUUID()
      const backup = path + '.' + id + '.previous'
      const next = original.replace('Drawing', 'Replaced')
      const after = catalog.replace(hash(original), hash(next)).replace('Drawing', 'Replaced')
      await writeFile(backup, original)
      await writeFile(path, next)
      await writeFile(library + '.pending', JSON.stringify({
        id, base: hash(catalog), catalog: hash(after), grants: [],
        files: [{ path, owner: scope().sessionFile, previous: hash(original), next: hash(next) }],
      }))
      if (committed) await writeFile(library, after)
      await cold()
      expect(hub.getSurface('version')?.title).toBe(committed ? 'Replaced' : 'Drawing')
      expect(await readFile(path, 'utf8')).toBe(committed ? next : original)
      await expect(stat(backup)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(library + '.pending')).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('does not stamp a later stroke as saved while an earlier document rename is still in flight', async () => {
    const events: CanvasEvent[] = []
    hub = new CanvasHub({ indexPath, sessionsRoot, broadcastToElectron: e => events.push(e) })
    await hub.createSurface({ ...scope(), ...board('write') })
    const path = (hub.getSurface('write')!.payload as CanvasBoardPayload).filePath!
    const hold = gate()
    const locked = serializeBoardFile(library, () => hold.waiting)
    hub.applyPatch('write', { upsertStrokes: [ink('one')] })
    const saving = hub.flushAll()
    try {
      await vi.waitFor(async () => expect((await readdir(dirname(path))).some(file => file.endsWith('.tmp'))).toBe(true))
      const latest = hub.applyPatch('write', { upsertStrokes: [ink('two')] })
      hold.release()
      await Promise.all([saving, locked])
      expect(events.filter(e => e.type === 'canvas-hub-save')).toMatchObject([{ seq: latest?.seq, state: 'saved' }])
      await cold()
      expect(hub.getSurface('write')?.payload).toMatchObject({ strokes: [ink('one'), ink('two')] })
    } finally {
      hold.release()
    }
  })

  it('promotes in-flight ink and only the assets owned by the transferred boards', async () => {
    const file = await asset('photo.png', 'transferred')
    const pinned = await asset('shared.png', 'used in both')
    const unused = await asset('unrelated.png', 'other')
    const picture = (filePath: string) => ({ type: 'image' as const, id: filePath, filePath })
    const old = await hub.createSurface({ ...scope(), ...board('draft'), payload: {
      nodes: [picture(file.assetPath), picture(pinned.assetPath)],
    } })
    await hub.createSurface({ ...scope(), ...board('pinned'), pinned: true, payload: { nodes: [picture(pinned.assetPath)] } })
    const before = (old.surface.payload as CanvasBoardPayload).filePath!
    const draining = gate(), ready = gate()
    hub.setPrepareTransition(async ids => {
      expect(ids).toEqual(['draft'])
      draining.release()
      await ready.waiting
      return true
    })
    const promote = hub.rebindSession(scope().sessionFile, 'final', dir)
    await draining.waiting
    hub.applyPatch('draft', { upsertStrokes: [ink('released')] })
    ready.release()
    expect(await promote).toBe(1)
    const current = hub.getSurface('draft')!
    expect(current.hub?.instance).not.toBe(old.surface.hub?.instance)
    expect(current.sessionFile).toBe('final')
    const payload = current.payload as CanvasBoardPayload
    expect(payload.filePath).not.toBe(before)
    expect(payload.strokes).toMatchObject([ink('released')])
    await expect(stat(before)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(file.absPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(pinned.absPath, 'utf8')).toBe('used in both')
    expect(await readFile(unused.absPath, 'utf8')).toBe('other')
    await cold()
    const real = await readCanvasBoardAsset({ sessionFile: 'final', sessionsRoot, filePath: payload.nodes[0].filePath! })
    expect(real && Buffer.from(real.bytes).toString()).toBe('transferred')
    expect(hub.getSurface('draft')?.payload).toMatchObject({ strokes: [ink('released')] })
    expect(hub.getSurface('pinned')?.sessionFile).toBe(scope().sessionFile)
  })

  it('retains 30 physical versions and a long-deleted item, deduplicates tool delivery and pages only metadata', async () => {
    await Promise.all([present('shell', 'first', 'body-a'), present('shell', 'first', 'body-a')])
    hub.applyPatch('shell', { upsertStrokes: [ink('annotation')] })
    for (let i = 2; i <= 30; i++) await present('shell', 'call-' + i, 'body-' + i)
    const catalog = await list()
    expect(catalog.total).toBe(1)
    const overview = () => hub.libraryList({ ...scope(), includeStorage: false }).then(success)
    const navigation = await overview()
    expect(navigation.generation).toBe(catalog.generation)
    expect(navigation.items.map(i => [i.itemId, i.status, i.latest.boardId, i.versionCount]))
      .toEqual(catalog.items.map(i => [i.itemId, i.status, i.latest.boardId, i.versionCount]))
    expect([navigation.bytes, navigation.items[0].bytes, navigation.items[0].latest.bytes]).toEqual([undefined, undefined, undefined])
    expect(catalog.items[0].bytes).toBeGreaterThan(0)
    expect(catalog.items[0]).toMatchObject({ versionCount: 30, latest: { version: 30 } })
    expect(hub.getSnapshot().surfaces).toHaveLength(1)
    expect(JSON.stringify(catalog)).not.toContain('body-')
    expect(JSON.stringify(hub.getSnapshot())).not.toContain('body-a')
    const itemId = catalog.items[0].itemId
    const page = success(await hub.libraryList({ ...scope(), itemId, offset: 27, limit: 3 }))
    expect(page.versions.map(v => v.version)).toEqual([3, 2, 1])
    expect(page.versions[2]).toMatchObject({ annotated: true, boardId: 'shell' })
    const targets = [{ itemId }]
    const removed = success(await hub.libraryChange({ ...scope(), generation: page.generation, targets, action: 'trash' }))
    expect(removed.changed).toEqual(targets)
    const old = parseLibrary(await readFile(library, 'utf8'))
    old.items[0].deletedAt = Date.now() - 210 * 24 * 60 * 60 * 1000
    await writeFile(library, JSON.stringify(old))
    await cold()
    expect((await list()).items).toEqual([])
    expect((await list(true)).items[0]).toMatchObject({ versionCount: 30, deletedAt: old.items[0].deletedAt })
    expect(await hub.libraryOpen({ ...scope(), boardId: 'shell', mode: 'view' })).toMatchObject({ ok: false, error: 'forbidden' })
    const restored = success(await hub.libraryChange({ ...scope(), generation: removed.generation, targets, action: 'restore' }))
    expect(restored.changed).toEqual(targets)
    await present('shell', 'first', 'body-a')
    expect((await list()).items[0]).toMatchObject({ status: 'closed', versionCount: 30 })
    const original = success(await hub.libraryOpen({ ...scope(), boardId: 'shell', mode: 'view' }))
    expect(original.surface.payload).toMatchObject({ strokes: [ink('annotation')], nodes: [{ markdown: 'body-a' }] })
    expect(hub.getSnapshot().surfaces).toEqual([])
    const latest = success(await hub.libraryOpen({ ...scope(), mode: 'reopen', itemId }))
    expect(latest.surface.payload).toMatchObject({ strokes: [], nodes: [{ markdown: 'body-30' }] })
    if (process.env.PI_CANVAS_LIBRARY_PERF === '1') {
      // Main only, in-process, warm filesystem. No renderer, gestures, model or
      // network. Keep the resulting numbers separate from end-to-end latency.
      const samples = { hydrateMs: [] as number[], navigationMs: [] as number[], listMs: [] as number[], flushMs: [] as number[] }
      for (let i = 0; i < 12; i++) {
        const start = performance.now()
        await cold()
        const loaded = performance.now()
        await overview()
        const navigated = performance.now()
        const current = await list()
        const listed = performance.now()
        const id = current.items[0].latest.boardId
        hub.applyPatch(id, { upsertStrokes: [ink('sample')] })
        await hub.flushAll()
        samples.hydrateMs.push(loaded - start)
        samples.navigationMs.push(navigated - loaded)
        samples.listMs.push(listed - navigated)
        samples.flushMs.push(performance.now() - listed)
        expect(hub.getSurface(id)?.hub?.state).toBe('saved')
      }
      const metrics = Object.fromEntries(Object.entries(samples).map(([key, array]) => {
        const sorted = array.sort((a, b) => a - b)
        return [key, { median: (sorted[5] + sorted[6]) / 2, max: sorted[11] }]
      }))
      console.info('[canvas-library] synthetic 30 versions', JSON.stringify({
        ...metrics, samples: samples.listMs.length, catalogBytes: (await stat(library)).size,
        listBytes: Buffer.byteLength(JSON.stringify(await list())), activeBytes: Buffer.byteLength(JSON.stringify(hub.getSnapshot())),
      }))
    }
  })

  it('keeps a shared asset through preview, restore and partial removal, then frees it only with its final owner', async () => {
    const file = await asset('image.png', 'original pixels')
    const again = await asset('other.png', 'original pixels')
    expect(file.absPath).toBe(again.absPath)
    const other = await asset('new.png', 'new pixels')
    const payload = (filePath: string) => ({ nodes: [{ type: 'image' as const, id: 'photo', filePath }] })
    for (const [i, image] of [file, again, other].entries()) {
      const result = await hub.executeToolCall('canvas_present', {
        id: 'photo', title: 'Photo', kind: 'board', payload: payload(image.assetPath),
      }, { ...ctx(), toolCallId: String(i) })
      expect(result.isError, JSON.stringify(result)).toBeUndefined()
    }
    const shared = { ...scope(), filePath: file.assetPath, sessionsRoot, sharedOnly: true }
    const read = () => readCanvasBoardAsset({ ...shared, referencedPaths: hub.referencedAssetPathsForSession(scope().sessionFile) })
    expect(await read()).toBeNull()
    const added = await hub.createSurface({ ...scope(), ...board('shared'), payload: payload(file.assetPath) })
    expect(await read()).toBeTruthy()
    const partial = parseLibrary(await readFile(library, 'utf8'))
    const [one, two, three] = partial.items[0].versions
    const itemId = partial.items[0].itemId
    const targets = [{ itemId, boardId: one.boardId }, { itemId, boardId: two.boardId }]
    const all = [one, two, three, ...partial.items[1].versions]
    const sizes = await Promise.all(all.map(async v => (await stat(v.filePath!)).size))
    expect((await list()).bytes).toBe(sizes.reduce((a, b) => a + b) + file.size + other.size)
    expect((await change([{ itemId, boardId: three.boardId }], 'trash')).failed).toMatchObject([{ error: 'invalid' }])
    expect((await change(targets, 'trash')).changed).toEqual(targets)
    expect((await list(true)).items).toHaveLength(2)
    const cancelled = await preview(targets)
    expect(cancelled).toMatchObject({ versionCount: 2, bytes: sizes[0] + sizes[1] })
    expect(await readFile(file.absPath, 'utf8')).toEqual('original pixels')
    expect((await change(targets, 'restore')).changed).toEqual(targets)
    expect(success(await hub.libraryOpen({ ...scope(), boardId: two.boardId, mode: 'view' })).surface.payload)
      .toMatchObject(payload(file.assetPath))
    await change(targets, 'trash')
    const confirm = (generation: number, token: string) => hub.libraryCleanup({ ...scope(), targets, generation, token, action: 'confirm' })
    expect(await confirm(cancelled.generation, cancelled.token!)).toMatchObject({ ok: false, error: 'stale' })
    const now = await preview(targets)
    expect(await confirm(now.generation, now.token!)).toMatchObject({ ok: true, bytes: now.bytes, failed: [] })
    expect((await list()).items.find(i => i.itemId === itemId)).toMatchObject({ versionCount: 1, latest: { version: 3 } })
    expect(await hub.libraryOpen({ ...scope(), mode: 'view', boardId: one.boardId })).toMatchObject({ ok: false, error: 'not_found' })
    expect(await readFile(file.absPath, 'utf8')).toEqual('original pixels')
    const final = [{ itemId: added.surface.library!.itemId }]
    await change(final, 'trash')
    expect(await read()).toBeNull()
    const last = await preview(final)
    expect(last.bytes).toBe(sizes[3] + file.size)
    const released = success(await hub.libraryCleanup({ ...scope(), action: 'confirm', targets: final,
      generation: last.generation, token: last.token! }))
    expect(released.bytes).toEqual(last.bytes)
    await expect(stat(file.absPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(other.absPath, 'utf8')).toBe('new pixels')
    await cold()
    await hub.importLegacyBoards({ surfaces: [cached(one.boardId), cached(two.boardId), cached(added.surface.id)] })
    expect(hub.getSnapshot().surfaces.map(s => s.id)).toEqual([three.boardId])
    await expect(hub.createSurface({ ...scope(), ...board(one.boardId) })).rejects.toThrow('canvas_id_in_use')
  })

  it('invalidates a cleanup preview if an unsaved edit starts using a selected attachment', async () => {
    const file = await asset('one.png', 'pixels')
    const node = { id: 'image', type: 'image' as const, filePath: file.assetPath }
    const original = await hub.createSurface({ ...scope(), ...board('first'), payload: { nodes: [node] } })
    await hub.createSurface({ ...scope(), ...board('other') })
    const targets = [{ itemId: original.surface.library!.itemId }]
    await change(targets, 'trash')
    const pending = await preview(targets)
    expect(hub.applyPatch('other', { upsertNodes: [node] })).toBeTruthy()
    expect(await hub.libraryCleanup({ ...scope(), action: 'confirm', targets, generation: pending.generation, token: pending.token! }))
      .toMatchObject({ ok: false, error: 'stale' })
    expect(await readFile(file.absPath, 'utf8')).toBe('pixels')
    expect((await preview(targets)).bytes).toBe(pending.bytes - file.size)
    expect((await change(targets, 'restore')).changed).toEqual(targets)
  })

  it('marks only failed cleanup targets for retry, including across a restart', async () => {
    const first = await hub.createSurface({ ...scope(), ...board('fail') })
    const second = await hub.createSurface({ ...scope(), ...board('done') })
    const path = (first.surface.payload as CanvasBoardPayload).filePath!
    const size = (await stat((second.surface.payload as CanvasBoardPayload).filePath!)).size
    const targets = [first, second].map(o => ({ itemId: o.surface.library!.itemId }))
    await change(targets, 'trash')
    const plan = await preview(targets)
    const hold = gate()
    const locked = serializeBoardFile(path, () => hold.waiting)
    const outcome = hub.libraryCleanup({ ...scope(), action: 'confirm', targets, generation: plan.generation, token: plan.token! })
    try {
      await vi.waitFor(async () => {
        const index = parseLibrary(await readFile(library, 'utf8'))
        expect(index.items[0].versions[0].purging).toBe(true)
      })
      // A changed inode after the last preview must not be unlinked on this attempt.
      const bytes = await readFile(path)
      await writeFile(path + '.replacement', bytes)
      await rename(path + '.replacement', path)
    } finally {
      hold.release()
      await locked
    }
    expect(await outcome).toMatchObject({ ok: true, bytes: size, failed: [{ ...targets[0], error: 'cleanup_failed' }] })
    await cold()
    expect((await list(true)).items).toMatchObject([{ ...targets[0], latest: { unavailable: true } }])
    expect((await change([targets[0]], 'restore')).failed).toMatchObject([{ ...targets[0], error: 'invalid' }])
    const retry = await preview([targets[0]])
    expect(retry.bytes).toBe((await stat(path)).size)
    expect(await hub.libraryCleanup({ ...scope(), action: 'confirm', targets: [targets[0]],
      generation: retry.generation, token: retry.token! })).toMatchObject({ ok: true, bytes: retry.bytes, failed: [] })
    expect((await list(true)).items).toEqual([])
  })

  it('keeps tool aliases within a session and workspace, rejects opaque replacements, and batch closes only visible shared work', async () => {
    await present('shell', 'initial')
    const other = { ...scope(), sessionFile: 'other' }
    const otherCtx = { cwd: dir, sessionFile: other.sessionFile }
    const revision = { id: 'shell', title: 'Drawing', kind: 'board', payload: board('unrelated').payload }
    expect((await hub.executeToolCall('canvas_present', revision, otherCtx)).isError).toBeUndefined()
    const first = (await list()).items[0]
    const second = success(await hub.libraryList(other)).items[0]
    expect(second.itemId).not.toBe(first.itemId)
    expect(second.latest.boardId).not.toBe('shell')
    expect((await hub.executeToolCall('canvas_update', { id: 'shell', title: 'Other project' }, otherCtx)).isError).toBeUndefined()
    expect(hub.getSurface('shell')?.title).toBe('Drawing')
    expect(hub.getSurface(second.latest.boardId)?.title).toBe('Other project')
    for (const invalid of [other, { ...scope(), workspaceRoot: join(dir, 'wrong') }]) {
      expect(await hub.libraryOpen({ ...invalid, mode: 'view', boardId: 'shell' })).toEqual({ ok: false, error: 'not_found' })
      expect(success(await hub.libraryChange({
        ...invalid, targets: [{ itemId: first.itemId }], generation: (await list()).generation, action: 'trash',
      })).failed).toMatchObject([{ error: 'not_found' }])
    }
    const patch = { id: 'shell', payloadPatch: { nodes: [], strokes: [] } }
    expect((await hub.executeToolCall('canvas_update', patch, ctx())).isError).toBe(true)
    await hub.createSurface({ ...scope(), ...board('mine'), pinned: true })
    expect((await hub.executeToolCall('canvas_present', { ...revision, id: 'mine' }, ctx())).isError).toBe(true)
    hub.applyPatch('shell', { upsertStrokes: [ink('retain')] })
    expect((await hub.executeToolCall('canvas_close', { all: true }, ctx())).isError).toBeUndefined()
    expect(hub.getSurface('shell')).toBeNull()
    expect(hub.getSurface('mine')?.pinned).toBe(true)
    expect(hub.getSurface(second.latest.boardId)).toBeTruthy()
    expect(JSON.stringify(await hub.executeToolCall('canvas_read', { includeScreenshot: true }, ctx()))).not.toContain('retain')
    await cold()
    const original = success(await hub.libraryOpen({ ...scope(), mode: 'reopen', itemId: first.itemId }))
    expect(original.surface.payload).toMatchObject({ strokes: [ink('retain')], nodes: [{ markdown: 'initial' }] })
  })

  it('prevents a chosen export path from redirecting autosave into another catalog record or overwriting external edits', async () => {
    const input = { ...scope(), ...board('external') }
    const original = await hub.createSurface(input)
    const managed = (original.surface.payload as CanvasBoardPayload).filePath!
    expect(await saveCanvasBoardDocument({ ...input, id: 'different', sessionsRoot, filePath: managed }))
      .toMatchObject({ ok: false, error: 'reserved_path' })
    const path = join(dir, 'chosen.canvas.json')
    hub.applyPatch(input.id, { filePath: path, title: 'First' })
    await hub.flushAll()
    const before = await readFile(path, 'utf8')
    const edited = before.replace('First', 'Changed elsewhere')
    await writeFile(path, edited)
    hub.applyPatch(input.id, { title: 'Unsaved' })
    expect(await hub.removeSurface(input.id)).toBe(false)
    expect(hub.getSurface(input.id)?.hub?.state).toBe('error')
    expect(await readFile(path, 'utf8')).toBe(edited)
    await writeFile(path, before)
    await rename(library, library + '.saved')
    await mkdir(library)
    try {
      expect(await hub.removeSurface(input.id)).toBe(false)
    } finally {
      await rmdir(library)
      await rename(library + '.saved', library)
    }
    expect(await hub.removeSurface(input.id)).toBe(true)
    const exported = await readFile(path, 'utf8')
    expect(JSON.parse(exported).title).toBe('Unsaved')
    const targets = [{ itemId: original.surface.library!.itemId }]
    await change(targets, 'trash')
    const plan = await preview(targets)
    expect(plan.bytes).toEqual((await stat(managed)).size)
    expect(await hub.libraryCleanup({ ...scope(), action: 'confirm', targets, generation: plan.generation, token: plan.token! }))
      .toMatchObject({ ok: true, failed: [] })
    expect(await readFile(path, 'utf8')).toBe(exported)
  })

  it('rejects a changed managed board at preview even if its name and byte length stayed the same', async () => {
    const record = await hub.createSurface({ ...scope(), ...board('original') })
    const targets = [{ itemId: record.surface.library!.itemId }]
    const path = (record.surface.payload as CanvasBoardPayload).filePath!
    await change(targets, 'trash')
    const prior = await readFile(path, 'utf8')
    const changed = prior.replace('Drawing', 'Changed')
    await writeFile(path, changed)
    expect(await hub.libraryCleanup({ ...scope(), action: 'preview', targets, generation: (await list()).generation }))
      .toMatchObject({ ok: false, error: 'cleanup_failed' })
    expect(await readFile(path, 'utf8')).toBe(changed)
    await writeFile(path, prior)
    expect((await change(targets, 'restore')).failed).toEqual([])
    expect(success(await hub.libraryOpen({ ...scope(), mode: 'view', boardId: 'original' })).surface.title).toBe('Drawing')
  })

  it('keeps the live device frame out of documents, previews and cold restores', async () => {
    const payload = {
      deviceName: 'Test', platform: 'android' as const, serial: 'local', streamMode: 'manual' as const,
      status: 'connected' as const, autoStream: true, interactive: true, resolution: { width: 320, height: 240 },
      frameDataUrl: 'data:image/png;base64,unretained', streamUrl: 'ws://local-view',
    }
    const record = await hub.createSurface({ ...scope(), id: 'preview', title: 'Device', kind: 'device-stream', payload })
    const path = (record.surface.payload as CanvasBoardPayload).filePath!
    const stored = await readFile(path, 'utf8')
    expect(stored).not.toContain('unretained')
    expect(stored).not.toContain('local-view')
    const preview = success(await hub.libraryOpen({ ...scope(), mode: 'view', boardId: 'preview' }))
    expect(JSON.stringify(preview)).not.toContain('unretained')
    expect(JSON.stringify(hub.getSurface('preview'))).toContain('unretained')
    await cold()
    expect(hub.getSurface('preview')?.payload).toMatchObject({
      nodes: [{ type: 'device-stream', devicePayload: { status: 'disconnected', autoStream: false, interactive: false } }],
    })
  })

  it('exports a current ordinary board to a separate v1 profile without altering the archive', async () => {
    await present('export', 'earlier')
    await present('export', 'current')
    const item = (await list()).items[0]
    hub.applyPatch(item.latest.boardId, { upsertStrokes: [ink('retained')] })
    await hub.flushAll()
    const untouched = await readFile(library, 'utf8')
    const source = hub.getSurface(item.latest.boardId)!
    const rollback = join(dir, 'rollback')
    const result = await saveCanvasBoardDocument({
      ...scope(), ...source, filePath: join(rollback, 'board.canvas.json'), payload: source.payload as CanvasBoardPayload,
    })
    const old = await openCanvasBoardDocument({ filePath: result.filePath!, allowAnyPath: true })
    expect(old.document).toMatchObject({
      version: 1, id: source.id, payload: { nodes: [{ markdown: 'current' }], strokes: [ink('retained')] },
    })
    const legacy = join(rollback, 'hub-index-v1.json')
    await writeFile(legacy, JSON.stringify({ version: 1, activeSurfaceId: source.id, entries: [{
      ...scope(), id: source.id, filePath: result.filePath, title: source.title, source: source.source,
      createdAt: source.createdAt, updatedAt: source.updatedAt,
    }] }))
    const reader = new CanvasHub({ indexPath: legacy, broadcastToElectron: () => {} })
    await reader.ensureHydrated()
    expect(reader.getSurface(source.id)?.payload).toMatchObject({ strokes: [ink('retained')] })
    expect(await readFile(library, 'utf8')).toBe(untouched)
    const prior = success(await hub.libraryOpen({ ...scope(), boardId: 'export', mode: 'view' }))
    expect(prior.surface.payload).toMatchObject({ nodes: [{ markdown: 'earlier' }], strokes: [] })
  })
})
