import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, symlink, truncate, unlink, utimes, writeFile } from 'node:fs/promises'
import fc from 'fast-check'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REVIEW_LIMIT, reviewLive, reviewViews } from '@shared/canvas-review'
import type { CanvasBoardPayload, CanvasInkStroke } from '@shared/canvas-types'
import { CanvasHub } from '../canvas-hub'
import { ReviewSources } from '../review-source'
import { ReviewVault } from '../review-vault'
import { WindowTasks } from '../window-task'

const document = JSON.stringify({ format: 'pi-review/1', views: ['index'] }) + '\n' + JSON.stringify([
  { id: 'index', title: 'Units', kind: 'table', columns: ['Unit'], rows: [{ key: 'volt', values: ['V'] }] },
])
const revisionOf = (text: string) => createHash('sha256').update(text).digest('hex')
const stroke: CanvasInkStroke = { id: 'annotation', tool: 'pen', color: 'ink', size: 2, points: [[1, 1, 1], [4, 5, 1]] }

describe('local review sources', () => {
  let dir: string, root: string, path: string, hub: CanvasHub
  const scope = () => ({ boardId: 'test', workspaceRoot: root, sessionFile: 'draft:1' })
  const vault = () => join(dir, 'review-sources')
  const show = (payload: CanvasBoardPayload, id = 'test') => hub.presentSurface({
    id, workspaceRoot: root, sessionFile: scope().sessionFile, title: 'Units', kind: 'board', payload,
  })
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'pi-review-test-')))
    root = join(dir, 'workspace')
    await mkdir(root)
    path = join(root, 'units.pi-review')
    await writeFile(path, document)
    hub = new CanvasHub({ indexPath: join(dir, 'index'), sessionsRoot: join(dir, 'sessions'), persistToDisk: false, broadcastToElectron: () => {} })
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('retains the received bytes before the first atomic export replaces them, independent of the live status', async () => {
    const payload = await hub.reviews.register('units.pi-review', scope())
    const { source, revision } = payload.nodes[0].review!
    const next = document.replace('volt', 'watt')
    await writeFile(path + '.tmp', next)
    await rename(path + '.tmp', path)
    hub.presentSurface({ id: 'test', workspaceRoot: root, sessionFile: scope().sessionFile, title: 'Units', kind: 'board', payload })
    const q = { ...scope(), source, mode: 'snapshot' } as const
    const saved = await hub.reviews.query(hub, q)
    expect(saved.ok && saved.revision).toBe(revision)
    expect(saved.ok && new TextDecoder().decode(saved.bytes)).toBe(document)
    const verify = await hub.reviews.query(hub, { ...q, mode: 'snapshot-verify' })
    expect(verify.ok && verify.revision).toBe(revision)
    expect(verify.ok && verify.bytes).toBeUndefined()
    const live = await hub.reviews.query(hub, { ...q, mode: 'read' })
    expect(live.ok && new TextDecoder().decode(live.bytes)).toBe(next)
    expect(live.ok && live.revision).not.toBe(revision)
    expect(await hub.reviews.query(hub, { ...q, mode: 'stat' })).toMatchObject({ ok: true, revision: '' })
    await unlink(path)
    expect(await hub.reviews.query(hub, { ...q, mode: 'verify' })).toEqual({ ok: false })
    const retained = await hub.reviews.query(hub, q)
    expect(retained.ok && new TextDecoder().decode(retained.bytes)).toBe(document)
    for (const extra of [{ sessionFile: 'other' }, { workspaceRoot: dir }, { source: '../x' }]) {
      expect(await hub.reviews.query(hub, { ...q, ...extra })).toEqual({ ok: false })
    }
  })

  it('rebinds each source on a manual revision, keeping independent layout, untouched snapshots and annotations', async () => {
    const other = join(root, 'other.pi-review')
    const sibling = document.replace('volt', 'time')
    await writeFile(other, sibling)
    const original = await hub.reviews.register({ reviewWindow: 'app', reviewFiles: ['units.pi-review', 'other.pi-review'] }, scope())
    original.filePath = join(dir, 'first.canvas.json')
    original.nodes[1].x = 441
    original.nodes[1].reviewPose = { filter: 'old' }
    original.nodes[2].strokes = [stroke]
    const before = structuredClone(original)
    const change = { source: original.nodes[1].review!.source, revision: revisionOf(document.replace('volt', 'watt')),
      poses: { [original.nodes[1].id]: { filter: 'new', isolate: 'stale', frame: [100, 100] as [number, number] } } }
    await writeFile(path, document.replace('volt', 'watt'))
    await unlink(other)
    const updated = await hub.reviews.prepareRevision(scope(), original, change, 'v2')
    expect(original).toEqual(before)
    expect(updated.filePath).toBeUndefined()
    expect(updated.nodes[1]).toMatchObject({ id: original.nodes[1].id, x: 441, review: { revision: change.revision } })
    expect(updated.nodes[1].reviewPose).toEqual({ filter: 'new' })
    expect(updated.nodes[2].strokes).toEqual([stroke])
    for (const [i, node] of updated.nodes.entries()) {
      expect(node.review!.source).not.toBe(original.nodes[i].review!.source)
      if (i !== 1) expect(node.review!.revision).toBe(original.nodes[i].review!.revision)
    }
    show(original)
    show(updated, 'v2')
    await unlink(path)
    const fresh = new ReviewSources(vault())
    for (const [boardId, payload, content] of [['test', original, document], ['v2', updated, document.replace('volt', 'watt')]] as const) {
      for (const [i, expected] of [[1, content], [2, sibling]] as const) {
        const query = { ...scope(), boardId, source: payload.nodes[i].review!.source, mode: 'snapshot' } as const
        const result = await fresh.query(hub, query)
        expect(result.ok && new TextDecoder().decode(result.bytes)).toBe(expected)
        expect(await fresh.query(hub, { ...query, boardId: boardId === 'test' ? 'v2' : 'test' })).toEqual({ ok: false })
      }
    }
    // A disconnected selector is a descriptor only. It never contributes a content object.
    expect((await readdir(join(vault(), 'objects'))).sort()).toEqual([
      revisionOf(document), revisionOf(sibling), change.revision,
    ].sort())
  })

  it('moves to a clean revision only on explicit request, leaving original strokes and sibling annotations intact', async () => {
    await writeFile(join(root, 'other.pi-review'), document.replace('volt', 'time'))
    const original = await hub.reviews.register(['units.pi-review', 'other.pi-review'], scope())
    original.strokes = [stroke]
    for (const node of original.nodes) node.strokes = [stroke]
    const before = structuredClone(original)
    const replacement = document.replace('volt', 'watt')
    await writeFile(path, replacement)
    const fresh = await hub.reviews.prepareRevision(scope(), original, {
      source: original.nodes[0].review!.source, revision: revisionOf(replacement), annotations: 'keep-previous',
    }, 'new-board')
    expect(fresh.strokes).toEqual([])
    expect(fresh.nodes[0].strokes).toEqual([])
    expect(fresh.nodes[1].strokes).toEqual([stroke])
    expect(fresh.nodes[0].review?.revision).toBe(revisionOf(replacement))
    expect(original).toEqual(before)
  })

  it('rejects stale, annotated and incompatible refreshes without publishing orphan bindings', async () => {
    const payload = await hub.reviews.register('units.pi-review', scope())
    const { source, revision } = payload.nodes[0].review!
    const original = await hub.reviews.storage(['test'])
    const annotated = { ...payload, strokes: [stroke] }
    expect(await hub.reviews.prepareRevision(scope(), annotated, { source, revision }, 'v2')).toBe(annotated)
    const next = document.replace('volt', 'watt')
    const change = { source, revision: revisionOf(next) }
    await writeFile(path, next)
    await expect(hub.reviews.prepareRevision(scope(), annotated, change, 'v2')).rejects.toThrow('review_annotated')
    const card = { ...payload, nodes: [{ ...payload.nodes[0], strokes: [stroke] }] }
    await expect(hub.reviews.prepareRevision(scope(), card, change, 'v2')).rejects.toThrow('review_annotated')
    for (const extra of [{ sessionFile: 'foreign' }, { boardId: 'other' }, { workspaceRoot: dir }]) {
      await expect(hub.reviews.prepareRevision({ ...scope(), ...extra }, payload, change, 'v2')).rejects.toThrow('review_source')
    }
    const differentView = next.replaceAll('index', 'different')
    await writeFile(path, differentView)
    await expect(hub.reviews.prepareRevision(scope(), payload, change, 'v2')).rejects.toThrow('review_changed')
    await expect(hub.reviews.prepareRevision(scope(), payload, { source, revision: revisionOf(differentView) }, 'v2'))
      .rejects.toThrow('review_view')
    expect(await hub.reviews.storage(['test'])).toEqual(original)
    expect((await hub.reviews.storage(['v2'])).entries).toEqual([])
    expect(await readdir(join(vault(), 'objects'))).toEqual([revision])
  })

  it('publishes an accepted refresh once and keeps both exact versions readable after removing the export', async () => {
    const options = { indexPath: join(dir, 'index'), sessionsRoot: join(dir, 'sessions'), broadcastToElectron: () => {} }
    const writer = new CanvasHub(options)
    const { surface } = await writer.createReviewSurface({
      ...scope(), id: 'test', title: 'Units', files: [path], wide: false,
    })
    const node = (surface.payload as CanvasBoardPayload).nodes[0]
    const { source, revision } = node.review!
    const unchanged = await writer.refreshReview({ ...scope(), source, revision })
    expect(unchanged).toMatchObject({ ok: true, surface: { id: 'test' }, item: { versionCount: 1 } })
    const next = document.replace('volt', 'watt')
    await writeFile(path, next)
    const change = { ...scope(), source, revision: revisionOf(next), poses: { [node.id]: { filter: 'W' } } }
    const accepted = await writer.refreshReview(change)
    if (!accepted.ok) throw new Error(accepted.error)
    expect(accepted.item.versionCount).toBe(2)
    const boardId = accepted.surface.id
    expect(boardId).not.toBe('test')
    const updated = (accepted.surface.payload as CanvasBoardPayload).nodes[0]
    expect(updated.reviewPose).toEqual({ filter: 'W' })
    expect(updated.review!.source).not.toBe(source)
    expect(await writer.refreshReview(change)).toMatchObject({ ok: false })
    expect(await writer.reviews.query(writer, { ...scope(), source, mode: 'read' })).toEqual({ ok: false })
    await writer.flushAll()
    await unlink(path)
    const cold = new CanvasHub(options)
    await cold.ensureHydrated()
    const original = { ...scope(), source, mode: 'snapshot' } as const
    for (const [query, expected] of [
      [original, document], [{ ...original, source: updated.review!.source, boardId }, next],
    ] as const) {
      const saved = await cold.reviews.query(cold, query)
      expect(saved.ok && new TextDecoder().decode(saved.bytes)).toBe(expected)
    }
    expect(await cold.reviews.query(cold, { ...original, boardId })).toEqual({ ok: false })
    expect(await cold.reviews.query(cold, { ...original, source: updated.review!.source })).toEqual({ ok: false })
    await cold.flushAll()
  })

  it('migrates only the exact legacy bytes, even when an unrelated grant owns the desired digest', async () => {
    await mkdir(vault())
    const source = randomBytes(32).toString('hex')
    const grant = join(vault(), source)
    const previous = JSON.stringify({ ...scope(), path })
    await writeFile(grant, previous)
    const payload: CanvasBoardPayload = { nodes: [
      { id: 'legacy', type: 'review-view', review: { source, view: 'index', revision: revisionOf(document) } },
    ] }
    await hub.reviews.register('units.pi-review', { ...scope(), boardId: 'unrelated', sessionFile: 'other' })
    await writeFile(path, document.replace('volt', 'watt'))
    show(payload)
    const q = { ...scope(), source, mode: 'snapshot' } as const
    await hub.reviews.migrate(scope(), payload)
    expect(await readFile(grant, 'utf8')).toBe(previous)
    expect(await hub.reviews.query(hub, q)).toEqual({ ok: false })
    await writeFile(path, document)
    await hub.reviews.migrate({ ...scope(), sessionFile: 'other' }, payload)
    expect(await readFile(grant, 'utf8')).toBe(previous)
    await hub.reviews.migrate(scope(), payload)
    await unlink(path)
    await hub.reviews.migrate(scope(), payload)
    await hub.reviews.discard('unrelated')
    const fresh = new ReviewSources(vault())
    expect(await fresh.query(hub, q)).toMatchObject({ ok: true, revision: revisionOf(document) })
    await hub.rebindSession('draft:1', 'session.jsonl', root)
    expect(await fresh.query(hub, q)).toEqual({ ok: false })
    const moved = await fresh.query(hub, { ...q, sessionFile: 'session.jsonl' })
    expect(moved.ok && new TextDecoder().decode(moved.bytes)).toBe(document)
  })

  it('rolls a failed draft promotion back to an unbound session without rewriting the source or selector', async () => {
    const draft = { ...scope(), sessionFile: null }
    const payload = await hub.reviews.register({ reviewWindow: 'app', reviewFiles: ['units.pi-review'] }, draft)
    hub.presentSurface({ id: draft.boardId, title: 'Draft', kind: 'board', sessionFile: null, workspaceRoot: root, payload })
    const before = await hub.reviews.storage(['test'])
    await unlink(path)
    await hub.reviews.rebind('test', payload, null, 'promoted')
    for (const node of payload.nodes) {
      const query = { ...draft, source: node.review!.source, mode: 'snapshot' } as const
      expect(await hub.reviews.query(hub, query)).toEqual({ ok: false })
    }
    await hub.reviews.rebind('test', payload, 'promoted', null)
    expect(await hub.reviews.storage(['test'])).toEqual(before)
    for (const node of payload.nodes) {
      const query = { ...draft, source: node.review!.source, mode: 'snapshot' } as const
      expect(await hub.reviews.query(hub, query)).toMatchObject({ ok: true, revision: node.review!.revision })
    }
  })

  it('binds a picked snapshot to the first workspace when an unbound draft becomes a session', async () => {
    const draft = { sessionFile: null, workspaceRoot: null }
    const { surface } = await hub.createReviewSurface({
      ...draft, id: 'picked', title: 'Units', files: [path], wide: false,
    })
    const ref = (surface.payload as CanvasBoardPayload).nodes[0].review!
    const query = { ...draft, boardId: surface.id, source: ref.source, mode: 'snapshot' } as const
    expect(await hub.reviews.query(hub, query)).toMatchObject({ ok: true, revision: ref.revision })
    await unlink(path)
    const target = { sessionFile: 'saved.jsonl', workspaceRoot: root }
    expect(await hub.rebindSession(null, target.sessionFile, root)).toBe(1)
    expect(await hub.reviews.query(hub, query)).toEqual({ ok: false })
    const saved = await hub.reviews.query(hub, { ...query, ...target })
    expect(saved.ok && new TextDecoder().decode(saved.bytes)).toBe(document)
    expect(await hub.reviews.query(hub, { ...query, sessionFile: target.sessionFile })).toEqual({ ok: false })
  })

  it.each([1, 2])('rejects a snapshot if its grant moves at membership check %i before the catalog commits', async check => {
    class PromotingHub extends CanvasHub {
      private reads = 0
      override async getReviewSurface(id: string) {
        const surface = await super.getReviewSurface(id)
        if (surface && ++this.reads === check) {
          await this.reviews.rebind(id, surface.payload as CanvasBoardPayload, scope().sessionFile, 'saved')
        }
        return surface
      }
    }
    const writer = new PromotingHub({
      indexPath: join(dir, 'index'), persistToDisk: false, broadcastToElectron: () => {},
    })
    const payload = await writer.reviews.register('units.pi-review', scope())
    writer.presentSurface({ ...scope(), id: 'test', title: 'Units', kind: 'board', payload })
    const query = { ...scope(), source: payload.nodes[0].review!.source, mode: 'snapshot' } as const
    expect(await writer.reviews.query(writer, query)).toEqual({ ok: false })
  })

  it('can finish or roll back a partial promotion after restart without moving other boards or sessions', async () => {
    const original = { sessionFile: null, workspaceRoot: null }
    const promoted = { sessionFile: 'saved', workspaceRoot: root }
    const draft = { ...original, boardId: 'draft' }
    const register = (owner: { sessionFile: string | null; workspaceRoot: null; boardId: string }) =>
      hub.reviews.register(path, owner, { wide: true })
    const a = await register(draft)
    const b = await register(draft)
    const foreign = await register({ ...draft, sessionFile: 'foreign' })
    const untouched = await register({ ...draft, boardId: 'untouched' })
    const vaultStore = new ReviewVault(vault())
    const grant = (payload: CanvasBoardPayload) => vaultStore.grant(payload.nodes[0].review!.source)
    const snapshot = await hub.reviews.storage(['draft', 'untouched'])
    // A crash after one rename leaves the board in two scopes. The duplicate
    // delivery is no longer in the board's nodes but still owns the shared bytes.
    const source = a.nodes[0].review!.source
    const previous = await grant(a)
    await vaultStore.publish([{ source, previous, grant: { ...previous, ...promoted } }])
    await unlink(path)
    const cold = new ReviewSources(vault())
    for (let i = 0; i < 2; ++i) await cold.recoverRebind(['draft'], original, promoted)
    for (const payload of [a, b]) expect(await grant(payload)).toMatchObject(promoted)
    expect(await grant(foreign)).toMatchObject({ ...original, sessionFile: 'foreign' })
    expect(await grant(untouched)).toMatchObject(original)
    await expect(cold.recoverRebind(['draft'], promoted, { ...promoted, workspaceRoot: dir }))
      .rejects.toThrow('review_workspace')
    for (let i = 0; i < 2; ++i) await cold.recoverRebind(['draft'], promoted, original)
    expect(await cold.storage(['draft', 'untouched'])).toEqual(snapshot)
    expect(await readdir(join(vault(), 'objects'))).toEqual([revisionOf(document)])
  })

  it('can undo an interrupted promotion if its workspace disappeared without granting a missing root', async () => {
    const draft = { workspaceRoot: null, sessionFile: null }
    const promoted = { sessionFile: 'saved', workspaceRoot: root }
    const payload = await hub.reviews.register(path, { ...draft, boardId: 'draft' }, { wide: false })
    const source = payload.nodes[0].review!.source
    const vaultStore = new ReviewVault(vault())
    const original = await vaultStore.grant(source)
    await hub.reviews.recoverRebind(['draft'], draft, promoted)
    await rename(root, join(dir, 'moved-away'))
    const cold = new ReviewSources(vault())
    await cold.recoverRebind(['draft'], promoted, draft)
    expect(await vaultStore.grant(source)).toEqual(original)
    await expect(cold.recoverRebind(['draft'], draft, promoted)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await vaultStore.grant(source)).toEqual(original)
  })

  it('never retargets an existing grant or publishes bytes under another digest', async () => {
    const payload = await hub.reviews.register('units.pi-review', scope())
    const { source, revision } = payload.nodes[0].review!
    const storage = new ReviewVault(vault())
    const previous = await storage.grant(source)
    const other = document.replace('volt', 'watt')
    const mismatch = { ...previous, revision: revisionOf(other) }
    await expect(storage.publish([{
      source: randomBytes(32).toString('hex'), grant: { ...previous, revision: undefined },
    }])).rejects.toThrow('review_missing_snapshot')
    await expect(storage.publish([{ source: randomBytes(32).toString('hex'), grant: mismatch, bytes: Buffer.from(document) }]))
      .rejects.toThrow('review_digest')
    await expect(storage.publish([{ source, previous, grant: mismatch, bytes: Buffer.from(other) }]))
      .rejects.toThrow('review_grant_changed')
    await expect(storage.publish([{ source, previous, grant: { ...previous, boardId: 'another' } }]))
      .rejects.toThrow('review_grant_changed')
    expect(await storage.grant(source)).toEqual(previous)
    await hub.reviews.rebind('test', payload, scope().sessionFile, 'promoted')
    await expect(storage.publish([{
      source: randomBytes(32).toString('hex'), grant: { ...mismatch, boardId: 'v2' }, bytes: Buffer.from(other),
    }], new Map([[source, previous]]))).rejects.toThrow('review_grant_changed')
    expect((await storage.storage(['v2'])).entries).toEqual([])
    expect(await readdir(join(vault(), 'objects'))).toEqual([revision])
  })

  it('rolls back only newly written objects if a later file in a group cannot be saved', async () => {
    const first = await hub.reviews.register('units.pi-review', scope())
    const { source, revision } = first.nodes[0].review!
    const fresh = document.replace('volt', 'watt')
    const blocked = document.replace('volt', 'time')
    await writeFile(join(root, 'new.pi-review'), fresh)
    await writeFile(join(root, 'blocked.pi-review'), blocked)
    const objects = join(vault(), 'objects')
    await mkdir(join(objects, revisionOf(blocked)))
    await expect(hub.reviews.register(['units.pi-review', 'new.pi-review', 'blocked.pi-review'],
      { ...scope(), boardId: 'v2' })).rejects.toThrow('review_private_file')
    expect((await readdir(objects)).sort()).toEqual([revision, revisionOf(blocked)].sort())
    expect((await readdir(vault())).sort()).toEqual([source, 'objects'].sort())
    expect(await readFile(join(objects, revision), 'utf8')).toBe(document)
    expect(await readFile(join(root, 'new.pi-review'), 'utf8')).toBe(fresh)
  })

  it('counts actual files once, rejects a stale cleanup and keeps a shared copy until the final explicit cleanup', async () => {
    const external = join(dir, 'picked.pi-review')
    await writeFile(external, document)
    const first = await hub.reviews.register(external, scope(), { wide: true })
    const { source, revision } = first.nodes[0].review!
    const metadata = (await readFile(join(vault(), source))).length
    const initial = await hub.reviews.storage(['test'])
    expect(initial.bytes).toBe(metadata + Buffer.byteLength(document))
    expect(initial.reclaimableBytes).toBe(initial.bytes)
    expect(JSON.stringify(initial)).not.toContain(external)
    expect(await hub.reviews.storage(['test'])).toEqual(initial)
    const second = await hub.reviews.register('units.pi-review', { ...scope(), boardId: 'second' })
    const other = second.nodes[0].review!
    expect(other.source).not.toBe(source)
    expect(other.revision).toBe(revision)
    expect(await readdir(join(vault(), 'objects'))).toEqual([revision])
    await expect(hub.reviews.cleanup(['test'], initial.signature)).rejects.toThrow('review_grant_changed')
    const preview = await hub.reviews.storage(['test'])
    expect(preview.bytes).toBe(initial.bytes)
    expect(preview.reclaimableBytes).toBe(metadata)
    const total = await hub.reviews.storage(['second', 'test'])
    expect(total.bytes).toBe(initial.bytes + (await readFile(join(vault(), other.source))).length)
    expect(total.reclaimableBytes).toBe(total.bytes)
    expect(await hub.reviews.storage(['test', 'second', 'second'])).toEqual(total)
    expect(await hub.reviews.cleanup(['test'], preview.signature)).toEqual({ bytes: metadata, failed: new Set() })
    expect((await hub.reviews.storage(['test'])).bytes).toBe(0)
    expect(await readFile(external, 'utf8')).toBe(document)
    show(second, 'second')
    const query = { ...scope(), boardId: 'second', mode: 'snapshot', source: other.source } as const
    const retained = await hub.reviews.query(hub, query)
    expect(retained.ok && new TextDecoder().decode(retained.bytes)).toBe(document)
    const last = await hub.reviews.storage(['second'])
    expect(last.bytes).toBe(total.bytes - preview.reclaimableBytes)
    expect(last.reclaimableBytes).toBe(last.bytes)
    expect(await hub.reviews.cleanup(['second'], last.signature)).toEqual({ bytes: last.bytes, failed: new Set() })
    expect(await hub.reviews.cleanup(['second'])).toEqual({ bytes: 0, failed: new Set() })
    expect(await hub.reviews.query(hub, query)).toEqual({ ok: false })
    expect(await readdir(join(vault(), 'objects'))).toEqual([])
    expect(await readFile(path, 'utf8')).toBe(document)
    expect(await readFile(external, 'utf8')).toBe(document)
  })

  it('keeps old snapshots beyond 24 deliveries across restart and does not copy a live descriptor', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => 'delivery-' + i)
    const deliveries = await Promise.all(ids.map(boardId => hub.reviews.register('units.pi-review', { ...scope(), boardId })))
    const first = deliveries[0].nodes[0].review!
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
    await utimes(join(vault(), first.source), old, old)
    await utimes(join(vault(), 'objects', first.revision), old, old)
    const live = await hub.reviews.register({ reviewWindow: 'blender' }, scope())
    const descriptor = live.nodes[0].review!
    expect(JSON.parse(await readFile(join(vault(), descriptor.source), 'utf8'))).toEqual({
      ...scope(), path: null, selector: 'blender',
    })
    const fresh = new ReviewSources(vault())
    const preview = await fresh.storage(ids)
    expect(preview.entries).toHaveLength(31)
    expect(preview.entries.filter(entry => entry.boardIds.length === ids.length)).toHaveLength(1)
    expect(await readdir(join(vault(), 'objects'))).toEqual([first.revision])
    expect((await fresh.storage(['test'])).entries).toHaveLength(1)
    await fresh.cleanup(ids.slice(1))
    show(deliveries[0], ids[0])
    await unlink(path)
    const query = { ...scope(), boardId: ids[0], source: first.source, mode: 'snapshot' } as const
    const result = await fresh.query(hub, query)
    expect(result.ok && new TextDecoder().decode(result.bytes)).toBe(document)
    await fresh.cleanup([ids[0]])
    expect(await readdir(join(vault(), 'objects'))).toEqual([])
    expect(await readdir(vault())).toEqual(expect.arrayContaining([descriptor.source]))
  })

  it('fails closed for a corrupted object or redirected vault and never deletes the foreign file', async () => {
    const payload = await hub.reviews.register('units.pi-review', scope())
    show(payload)
    const { revision, source } = payload.nodes[0].review!
    const query = { ...scope(), source, mode: 'snapshot' } as const
    const objects = join(vault(), 'objects')
    const preview = await hub.reviews.storage(['test'])
    await writeFile(join(objects, revision), document.replace('volt', 'watt'))
    expect(await hub.reviews.query(hub, query)).toEqual({ ok: false })
    expect(await hub.reviews.query(hub, { ...query, mode: 'snapshot-verify' })).toEqual({ ok: false })
    expect(await hub.reviews.query(hub, { ...query, mode: 'verify' })).toMatchObject({ ok: true, revision })
    await hub.reviews.register('units.pi-review', { ...scope(), boardId: 'repair' })
    await hub.reviews.discard('repair')
    const repaired = await hub.reviews.query(hub, query)
    expect(repaired.ok && new TextDecoder().decode(repaired.bytes)).toBe(document)
    await rename(objects, join(vault(), 'saved'))
    const other = join(dir, 'foreign')
    await mkdir(other)
    await writeFile(join(other, revision), document)
    await symlink(other, objects, 'junction')
    expect(await hub.reviews.query(hub, query)).toEqual({ ok: false })
    await expect(hub.reviews.cleanup(['test'], preview.signature)).rejects.toThrow()
    await expect(hub.reviews.register('units.pi-review', { ...scope(), boardId: 'new' })).rejects.toThrow()
    expect(await readFile(join(other, revision), 'utf8')).toBe(document)
    expect(await readFile(path, 'utf8')).toBe(document)
    expect((await readdir(vault())).filter(name => /^[0-9a-f]{64}$/.test(name))).toEqual([source])
  })

  it('carries the camera and placement but no selection, isolation or ink into another delivery', async () => {
    const ctx = { sessionFile: scope().sessionFile, cwd: root }
    const args = { id: 'assembly', kind: 'board', title: 'Assembly', payload: { reviewFile: 'units.pi-review' } }
    const deliver = async () => {
      expect((await hub.executeToolCall('canvas_present', args, ctx)).isError).toBeUndefined()
      return (hub.listForSession(ctx.sessionFile)[0].payload as CanvasBoardPayload).nodes[0]
    }
    const card = await deliver()
    const camera: [number, number, number, number, number, number] = [0, 1, 3, 0, 0, 0]
    hub.applyPatch('assembly', { actor: 'desktop', upsertNodes: [{
      ...card, x: 124, y: 217, strokes: [stroke], reviewPose: { camera, isolate: 'part', frame: [400, 300] },
    }] })
    await writeFile(path, document.replace('volt', 'watt'))
    const another = await deliver()
    expect(another).toMatchObject({ x: 124, y: 217 })
    expect(another.reviewPose).toEqual({ camera })
    expect(another.review?.source).not.toBe(card.review?.source)
    expect(another.strokes ?? []).toEqual([])
  })

  it('keeps an annotated first delivery addressable only by its own grant after promotion, trash and cold restore', async () => {
    const options = { indexPath: join(dir, 'index'), sessionsRoot: join(dir, 'sessions'), broadcastToElectron: () => {} }
    const writer = new CanvasHub(options)
    await writer.ensureHydrated()
    const ctx = { sessionFile: scope().sessionFile, cwd: root }
    const args = { id: 'test', kind: 'board', title: 'Units', payload: { reviewFile: 'units.pi-review' } }
    const presented = await writer.executeToolCall('canvas_present', args, ctx)
    expect(presented, JSON.stringify(presented.content)).not.toHaveProperty('isError')
    const first = (writer.getSurface('test')!.payload as CanvasBoardPayload).nodes[0]
    const pose = { filter: 'V', frame: [500, 240] as [number, number] }
    writer.applyPatch('test', { upsertNodes: [{ ...first, strokes: [stroke], reviewPose: pose }] })
    const changed = document.replace('volt', 'watt')
    await writeFile(path, changed)
    const revised = await writer.executeToolCall('canvas_present', args, ctx)
    expect(revised, JSON.stringify(revised.content)).not.toHaveProperty('isError')
    await writer.flushAll()
    const session = { workspaceRoot: root, sessionFile: 'saved.jsonl' }
    await writer.rebindSession(ctx.sessionFile, session.sessionFile, root)
    await writer.flushAll()
    const list = await writer.libraryList(session)
    if (!list.ok) throw new Error('missing review catalog')
    expect(list.items).toHaveLength(1)
    const item = list.items[0]
    expect(item.versionCount).toBe(2)
    expect(item.latest.boardId).not.toBe('test')
    const previous = { ...scope(), source: first.review!.source, mode: 'snapshot' } as const
    const query = { ...previous, ...session }
    expect(await writer.reviews.query(writer, previous)).toEqual({ ok: false })
    expect(await writer.reviews.query(writer, { ...query, mode: 'read' })).toEqual({ ok: false })
    expect(await writer.reviews.query(writer, { ...query, boardId: item.latest.boardId })).toEqual({ ok: false })
    expect(await writer.reviews.query(writer, query)).toMatchObject({ ok: true, revision: first.review!.revision })
    const targets = [{ itemId: item.itemId }]
    expect(await writer.libraryChange({ ...session, generation: list.generation, targets, action: 'trash' }))
      .toMatchObject({ ok: true, failed: [] })
    await writer.flushAll()
    await unlink(path)
    const cold = new CanvasHub(options)
    await cold.ensureHydrated()
    expect(await cold.reviews.query(cold, query)).toEqual({ ok: false })
    const trash = await cold.libraryList({ ...session, trash: true })
    if (!trash.ok) throw new Error('missing review trash')
    expect(trash.items).toHaveLength(1)
    expect(await cold.libraryChange({ ...session, generation: trash.generation, targets, action: 'restore' }))
      .toMatchObject({ ok: true, failed: [] })
    const old = await cold.libraryOpen({ ...session, mode: 'view', boardId: 'test' })
    expect(old).toMatchObject({ ok: true, readonly: true, surface: { payload: {
      nodes: [{ review: first.review, reviewPose: pose, strokes: [stroke] }],
    } } })
    const saved = await cold.reviews.query(cold, query)
    expect(saved.ok && new TextDecoder().decode(saved.bytes)).toBe(document)
    const latest = await cold.libraryOpen({ ...session, mode: 'view', boardId: item.latest.boardId })
    if (!latest.ok) throw new Error('missing latest review')
    const current = (latest.surface.payload as CanvasBoardPayload).nodes[0].review!
    expect(current.source).not.toBe(first.review!.source)
    const bytes = await cold.reviews.query(cold, { ...query, source: current.source, boardId: latest.surface.id })
    expect(bytes.ok && new TextDecoder().decode(bytes.bytes)).toBe(changed)
    await cold.flushAll()
  })

  it('keeps grants outside the board and verifies exact session, workspace, membership, and bytes', async () => {
    const ctx = { sessionFile: scope().sessionFile, cwd: root }
    const args = { id: 'test', kind: 'board', title: 'Units', payload: { reviewFile: 'units.pi-review' } }
    expect((await hub.executeToolCall('canvas_present', args, ctx)).isError).toBeUndefined()
    const payload = hub.getSurface('test')!.payload as CanvasBoardPayload
    expect(JSON.stringify(payload)).not.toContain('volt')
    expect(JSON.stringify(payload)).not.toContain('units.pi-review')
    const { source, revision } = payload.nodes[0].review!
    const q = { ...scope(), source, mode: 'read' } as const
    expect(await hub.reviews.query(hub, q)).toMatchObject({ ok: true, revision })
    for (const extra of [{ sessionFile: 's2' }, { workspaceRoot: dir }, { boardId: 'unknown' }, { source: '../x' }]) {
      expect(await hub.reviews.query(hub, { ...q, ...extra })).toEqual({ ok: false })
    }
    expect((await hub.executeToolCall('canvas_update', { id: 'test', removeNodeIds: ['review-index'] }, ctx)).isError).toBe(true)
    const result = await hub.executeToolCall('canvas_read', { id: 'test', includeScreenshot: true }, ctx)
    expect(result.content).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain(source)
    expect(result.content[0].type).toBe('text')
    expect(JSON.parse(result.content[0].type === 'text' ? result.content[0].text : '{}')).toMatchObject({ activeSurfaceId: null, surfaces: [] })
    const all = await hub.executeToolCall('canvas_read', { allSessions: true, includeScreenshot: true }, ctx)
    expect(all.content).toEqual([{ type: 'text', text: expect.stringMatching(/"surfaces":\s*\[\]/) }])
    await hub.executeToolCall('canvas_close', { all: true }, ctx)
    expect(hub.isLocalReview('test')).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(document)
    await writeFile(path, document.replace('volt', 'watt'))
    const changed = await hub.reviews.query(hub, { ...q, mode: 'verify' })
    expect(changed.ok && changed.revision !== revision && !changed.bytes).toBe(true)
    await hub.rebindSession(q.sessionFile, 's2', root)
    expect((await hub.reviews.query(hub, q)).ok).toBe(false)
    expect((await hub.reviews.query(hub, { ...q, sessionFile: 's2' })).ok).toBe(true)
    await hub.removeSurface('test')
    expect((await hub.reviews.query(hub, { ...q, sessionFile: 's2' })).ok).toBe(false)
  })

  it('lets an agent place a disconnected Blender selector, never a window or an automatic capture', async () => {
    const ctx = { sessionFile: scope().sessionFile, cwd: root }
    const present = (payload: Record<string, unknown>) => hub.executeToolCall('canvas_present', {
      id: 'test', title: 'Blender', kind: 'board', payload,
    }, ctx)
    for (const option of [{ reviewWindow: 'desktop' }, { window: 4 }, { pid: 1 }, { reviewFile: 'units.pi-review' }]) {
      expect((await present({ reviewWindow: 'blender', ...option })).isError).toBe(true)
      expect(hub.getSurface('test')).toBeNull()
    }
    expect((await present({ reviewWindow: 'blender' })).isError).toBeUndefined()
    const { nodes } = hub.getSurface('test')!.payload as CanvasBoardPayload
    expect(nodes).toHaveLength(1)
    const ref = nodes[0].review!
    const read = await hub.reviews.query(hub, { ...scope(), source: ref.source, mode: 'read' })
    if (!read.ok || !read.bytes) throw new Error('missing selector')
    expect(read.revision).toBe(ref.revision)
    expect(reviewViews.parse(JSON.parse(new TextDecoder().decode(read.bytes).split('\n')[1]))).toEqual([
      { id: 'Blender', title: 'Blender', kind: 'window', application: 'blender' },
    ])
    const choose = { action: 'choose', ...scope(), ...ref, nodeId: nodes[0].id, id: crypto.randomUUID() }
    expect(reviewLive.safeParse(choose).success).toBe(true)
    for (const extra of [{ window: 1 }, { view: 'Scene' }, { action: 'start' }]) {
      expect(reviewLive.safeParse({ ...choose, ...extra }).success).toBe(false)
    }
    const result = await hub.executeToolCall('canvas_read', { id: 'test', includeScreenshot: true }, ctx)
    expect(result.content).toEqual([{ type: 'text', text: expect.stringMatching(/"surfaces":\s*\[\]/) }])
    await hub.rebindSession(ctx.sessionFile, 's2', root)
    expect((await hub.reviews.query(hub, { ...scope(), source: ref.source, mode: 'verify' })).ok).toBe(false)
    expect(await hub.reviews.query(hub, { ...scope(), source: ref.source, sessionFile: 's2', mode: 'verify' }))
      .toMatchObject({ ok: true, revision: ref.revision })
  })

  it('keeps task hints out of selector grants, files and board snapshots', async () => {
    const present = (payload: Record<string, unknown>) => hub.executeToolCall('canvas_present', {
      id: 'test', title: 'Local', kind: 'board', payload,
    }, { sessionFile: scope().sessionFile, cwd: root })
    const target = { reviewWindow: 'app', taskApp: 'preview.exe', reviewFiles: ['units.pi-review'] }
    for (const extra of [{ pid: 17 }, { window: 2 }, { title: 'any' }, { taskApp: '../preview.exe' },
      { reviewWindow: 'blender' }, { taskApp: 'viewer' }, { reviewFiles: ['missing.pi-review'] }]) {
      expect((await present({ ...target, ...extra })).isError).toBe(true)
      expect(hub.getSurface('test')).toBeNull()
    }
    const result = await present(target)
    expect(result.isError).toBeUndefined()
    const board = hub.getSurface('test')!
    const { nodes } = board.payload as CanvasBoardPayload
    expect(nodes.map(n => n.review?.view)).toEqual(['Window', 'index'])
    expect(JSON.stringify([hub.getSnapshot(), result])).not.toMatch(/preview\.exe|taskApp/)
    const selector = await hub.reviews.query(hub, { ...scope(), source: nodes[0].review!.source, mode: 'read' })
    if (!selector.ok || !selector.bytes) throw new Error('missing app selector')
    expect(new TextDecoder().decode(selector.bytes)).not.toMatch(/preview\.exe|taskApp/)
  })

  it('a single desktop turn owns the claim, not an executable hint, a reusable worker or a board name', async () => {
    const policy = new WindowTasks()
    const { boardId, sessionFile, workspaceRoot } = scope()
    const worker = { kind: 'utilityProcess' as const, pid: process.pid }
    const slot = { sessionFile, worker, agentTurnActive: false, stopping: false }
    const payload = await hub.reviews.register({ reviewWindow: 'app' }, scope())
    const { surface } = hub.presentSurface({ id: boardId, workspaceRoot, sessionFile, kind: 'board', title: 'Local', payload })
    policy.allow(sessionFile, 1)
    expect(policy.permit(sessionFile)).toBeUndefined()
    expect(policy.permit(sessionFile, 2)).toBeUndefined()
    expect(policy.permit('other', 1)).toBeUndefined()
    const start = () => {
      slot.agentTurnActive = false
      policy.begin(slot, policy.permit(sessionFile, 1))
      slot.agentTurnActive = true
      return policy.current(slot)!
    }
    const old = start()
    policy.end(slot)
    const turn = start()
    expect(policy.offer(old, surface, 'Window', 'preview.exe', true)).toBeUndefined()
    const offer = policy.offer(turn, surface, 'Window', 'preview.exe', true)!
    const node = payload.nodes[0]
    const req = { ...scope(), ...node.review!, view: 'Window', action: 'claim', nodeId: node.id, id: offer.id } as const
    expect(policy.owns(turn, surface, 'Blender')).toBe(false)
    let stops = 0
    const stop = () => { stops++ }
    expect(policy.claim({ ...req, sessionFile: 'other' }, surface, stop)).toBeUndefined()
    expect(policy.claim({ ...req, source: '0'.repeat(64) }, surface, stop)).toBeUndefined()
    expect(policy.claim({ ...req, action: 'choose' }, surface, stop)).toBeUndefined()
    const lease = policy.claim(req, surface, stop)!
    expect(lease.valid()).toBe(true)
    expect(policy.claim(req, surface, stop)).toBeUndefined()
    expect(policy.offer(turn, surface, 'Window', 'preview.exe', false)).toBeUndefined()
    policy.end({ ...slot })
    expect(stops).toBe(0)
    slot.worker = { ...worker }
    expect(lease.valid()).toBe(false)
    policy.end(slot)
    expect(stops).toBe(1)
    const next = start()
    const retarget = policy.offer(next, surface, 'Window', 'other.exe', false)!
    const second = policy.claim({ ...req, id: retarget.id }, surface, stop)!
    lease.release(true) // a delayed old release must not terminate the next viewer
    expect(second.valid()).toBe(true)
    second.release(true)
    expect(second.valid()).toBe(false)
    expect(policy.offer(next, surface, 'Window', 'other.exe', true)).toBeUndefined()
    const last = start()
    await hub.removeSurface(boardId)
    const replacement = await hub.libraryOpen({ boardId, workspaceRoot, sessionFile, mode: 'reopen' })
    if (!replacement.ok) throw new Error('missing reopened selector')
    expect(replacement.surface.hub?.instance).not.toBe(surface.hub?.instance)
    expect(policy.owns(last, replacement.surface, 'Window')).toBe(false)
    policy.allow(null, 1)
    expect(policy.current(slot)).toBeUndefined()
  })

  it('verifies the bytes of identically dated, equal-length revisions even after reverting a file', async () => {
    const payload = await hub.reviews.register('units.pi-review', scope())
    hub.presentSurface({ id: 'test', workspaceRoot: root, sessionFile: scope().sessionFile, title: 'Units', kind: 'board', payload })
    const { source, revision } = payload.nodes[0].review!
    const query = { ...scope(), source, mode: 'verify' } as const
    const versions = new Map([['volt', revision]])
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 9999 }), async n => {
      for (const key of [String(n).padStart(4, '0'), 'volt']) {
        await writeFile(path, document.replace('volt', key))
        await utimes(path, 1_700_000_000, 1_700_000_000)
        const result = await hub.reviews.query(hub, query)
        if (!result.ok) throw new Error('valid snapshot was not readable')
        expect(result.bytes).toBeUndefined()
        if (versions.has(key)) expect(result.revision).toBe(versions.get(key))
        else expect([...versions.values()]).not.toContain(result.revision)
        versions.set(key, result.revision)
      }
    }), { seed: 0x5702, numRuns: 16 })
  })

  it('presents separate sources together without merging identical view or object ids', async () => {
    const ctx = { sessionFile: scope().sessionFile, cwd: root }
    const present = (reviewFiles: unknown) => hub.executeToolCall('canvas_present', {
      id: 'test', title: 'Measurements', kind: 'board', payload: { reviewFiles },
    }, ctx)
    await writeFile(join(root, 'other.pi-review'), document)
    for (const files of [[], ['units.pi-review', null], ['units.pi-review', '../units.pi-review'],
      ['units.pi-review', 'missing.pi-review'], ['units.pi-review', './units.pi-review']]) {
      expect((await present(files)).isError).toBe(true)
      expect(hub.getSurface('test')).toBeNull()
    }
    expect((await present(['units.pi-review', 'other.pi-review'])).isError).toBeUndefined()
    const { nodes } = hub.getSurface('test')!.payload as CanvasBoardPayload
    expect(nodes).toHaveLength(2)
    expect(nodes[0].id).not.toBe(nodes[1].id)
    expect(nodes[0].review!.source).not.toBe(nodes[1].review!.source)
    expect(nodes[0].review!.revision).toBe(nodes[1].review!.revision)
    expect(nodes[1].y! >= nodes[0].y! + nodes[0].h! || nodes[1].x! >= nodes[0].x! + nodes[0].w!).toBe(true)
    await hub.rebindSession(scope().sessionFile, 'moved', root)
    await writeFile(path, document.replace('volt', 'watt'))
    for (const [i, node] of nodes.entries()) {
      const { source, revision } = node.review!
      const query = { ...scope(), source, mode: 'verify' } as const
      expect((await hub.reviews.query(hub, query)).ok).toBe(false)
      const result = await hub.reviews.query(hub, { ...query, sessionFile: 'moved' })
      expect(result.ok).toBe(true)
      expect(result.ok && result.revision === revision).toBe(i === 1)
    }
  })

  it('applies the byte and view budgets across the complete selection before writing grants', async () => {
    const other = join(root, 'other.pi-review')
    const header = JSON.stringify({ format: 'pi-review/1', views: Array.from({ length: 12 }, (_, i) => 'v' + i) })
    await writeFile(other, header + '\n[]')
    const register = () => hub.reviews.register([path, other], scope(), { wide: true })
    await expect(register()).rejects.toThrow('review_invalid')
    await writeFile(other, document)
    await truncate(other, REVIEW_LIMIT)
    await expect(register()).rejects.toThrow('review_size')
    await expect(readdir(join(dir, 'review-sources'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('chooses a layout only for a newly opened board and keeps even a pinned review in its session', async () => {
    const header = JSON.stringify({ format: 'pi-review/1', views: ['plot', 'index'] })
    await writeFile(path, header + '\n' + JSON.stringify(['plot', 'index'].map(id => ({
      id, title: id, kind: 'table', columns: ['X'], rows: [{ key: 'x', values: ['1'] }],
    }))))
    const narrow = await hub.reviews.register(path, scope(), { wide: false })
    const wide = await hub.reviews.register(path, scope(), { wide: true })
    expect(narrow.nodes[1].x).toBe(narrow.nodes[0].x)
    expect(narrow.nodes[1].y).toBeGreaterThan(narrow.nodes[0].y! + narrow.nodes[0].h!)
    expect(wide.nodes[1].y).toBe(wide.nodes[0].y)
    expect(wide.nodes[1].x).toBeGreaterThan(wide.nodes[0].x! + wide.nodes[0].w!)
    hub.presentSurface({ id: 'test', sessionFile: scope().sessionFile, workspaceRoot: root, kind: 'board',
      title: 'Review', payload: narrow, pinned: true })
    expect(hub.isBoardAccessibleBySession('test', 'other')).toBe(false)
    expect(hub.listForSession('other', true)).toHaveLength(0)
    expect(hub.listForSession(scope().sessionFile)).toHaveLength(1)
  })

  it('preserves hidden reviews on a desktop show-all clear, including following a layout patch', async () => {
    for (const sessionFile of ['a', 'b']) {
      hub.presentSurface({ id: sessionFile, title: sessionFile, kind: 'board', sessionFile, payload: { nodes: [] } })
      hub.presentSurface({ id: sessionFile + '-review', title: sessionFile, kind: 'board', sessionFile,
        payload: { nodes: [{ id: 'n', type: 'review-view', x: 0, y: 0, w: 400, h: 300 }] } })
    }
    hub.applyPatch('b-review', { payloadPatch: { layout: 'free', nodes: [], localReview: false } })
    expect(await hub.clearNonPinned('a', 'visible')).toEqual(['a', 'a-review', 'b'])
    expect(hub.listForSession('b').map(s => s.id)).toEqual(['b-review'])
  })

  it('requires explicit selection outside the workspace and rejects oversized or partial files', async () => {
    const other = join(dir, 'other')
    await mkdir(other)
    const external = join(other, 'file.pi-review')
    await writeFile(external, document)
    await symlink(other, join(root, 'alias'), 'junction')
    for (const name of [external, '../other/file.pi-review', 'alias/file.pi-review', 'file.json']) {
      await expect(hub.reviews.register(name, scope())).rejects.toThrow()
    }
    const picker = { wide: false }
    expect((await hub.reviews.register(external, scope(), picker)).nodes).toHaveLength(1)
    await truncate(path, REVIEW_LIMIT + 1)
    await expect(hub.reviews.register(path, scope(), picker)).rejects.toThrow()
    await writeFile(path, document.slice(0, 33))
    await expect(hub.reviews.register(path, scope(), picker)).rejects.toThrow()
  })
})
