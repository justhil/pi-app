import { realpath } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { z } from 'zod'
import { normalizeBoardPayload } from '@shared/canvas-board-engine'
import { isLocalReviewSurface, type CanvasBoardPayload, type CanvasSurface } from '@shared/canvas-types'
import { getCanvasSessionsRoot } from './canvas-assets'
import { isManagedBoard, LibraryTransaction, readIndex } from './canvas-library-transaction'
import {
  describeVersion, emptyLibrary, latest, newItem, parseLibrary, retainedBoard,
  type LibraryIndex, type StoredItem, type StoredVersion,
} from './canvas-library'
import type { ReviewSources } from './review-source'
import { stampLinkedMedia, verifyLinkedMedia } from './linked-media'

const legacyIndex = z.object({
  version: z.literal(1),
  activeSurfaceId: z.string().nullable().optional(),
  entries: z.array(z.object({
    id: z.string().min(1),
    title: z.string(),
    subtitle: z.string().optional(),
    filePath: z.string().optional(),
    source: z.enum(['ai', 'user']),
    pinned: z.boolean().optional(),
    sessionFile: z.string().nullable().optional(),
    workspaceRoot: z.string().nullable().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })),
})

export { isManagedBoard }

/** A single store for both open and retired versions. The on-disk index is
 * metadata only. The memory backing is used by headless, non-persistent hubs. */
export class CanvasLibraryFiles {
  readonly path: string
  private readonly transaction: LibraryTransaction
  private readonly memory = new Map<string, CanvasBoardPayload>()
  private readonly staged = new Map<string, CanvasBoardPayload>()

  constructor(
    private readonly legacyPath: string,
    private readonly sessionsRoot: string | undefined,
    private readonly enabled: boolean,
    private readonly reviews: ReviewSources,
    defaultLocation: boolean,
  ) {
    this.path = defaultLocation ? join(dirname(legacyPath), 'library-v2.json') : legacyPath + '.library-v2.json'
    this.transaction = new LibraryTransaction(this.path, sessionsRoot, reviews)
  }

  async load(): Promise<LibraryIndex> {
    if (!this.enabled) return emptyLibrary()
    const raw = await this.transaction.load()
    if (raw !== null) return parseLibrary(raw)
    const legacy = await readIndex(this.legacyPath)
    if (legacy === null) return emptyLibrary()
    const state = emptyLibrary()
    const parsed = legacyIndex.parse(JSON.parse(legacy))
    state.activeSurfaceId = parsed.activeSurfaceId ?? null
    state.generation = 1
    const ids = new Set<string>()
    const { openCanvasBoardDocument } = await import('./canvas-board-files')
    for (const entry of parsed.entries) {
      if (ids.has(entry.id)) throw new Error('duplicate_legacy_id')
      ids.add(entry.id)
      const { filePath, workspaceRoot, ...metadata } = entry
      const loaded = filePath ? await openCanvasBoardDocument({ filePath, allowAnyPath: true }) : null
      const doc = loaded?.document
      // A renamed or overwritten file cannot stand in for another physical board.
      const valid = doc?.id === entry.id
      const surface: CanvasSurface = {
        ...metadata, kind: 'board', payload: valid ? normalizeBoardPayload(doc.payload) : { nodes: [] },
      }
      const item = newItem(surface, workspaceRoot ?? null, entry.source === 'ai' ? entry.id : undefined)
      const first = latest(item)
      if (!valid || !filePath) {
        first.unavailable = true
        item.status = 'closed'
      } else {
        if (item.localReview) await this.reviews.migrate({
          boardId: entry.id, workspaceRoot: item.workspaceRoot, sessionFile: item.sessionFile,
        }, surface.payload as CanvasBoardPayload)
        if (isManagedBoard(filePath, this.sessionsRoot, item.sessionFile)) {
          first.filePath = filePath
          first.hash = loaded?.hash
          first.links = await stampLinkedMedia(surface.payload as CanvasBoardPayload, item.workspaceRoot)
        } else {
          // Preserve a private recovery copy without rewriting the user's original.
          const copy = await this.save(surface, item, first, true)
          item.versions = [{ ...copy.version, originPath: filePath }]
        }
      }
      state.items.push(item)
    }
    await this.commit(state)
    return state
  }

  async discardStaged(): Promise<void> {
    this.staged.clear()
    await this.transaction.discardStaged()
  }

  async moveGrants(change: Parameters<LibraryTransaction['moveGrants']>[0]) {
    if (this.enabled) this.transaction.moveGrants(change)
    else await this.reviews.recoverRebind(change.ids, change.from, change.to)
  }

  async commit(state: LibraryIndex): Promise<void> {
    if (this.enabled) {
      // Reject unpersistable input before replacing the last readable catalog.
      const raw = JSON.stringify(state) + '\n'
      parseLibrary(raw)
      await this.transaction.commit(raw)
    } else {
      for (const [id, board] of this.staged) this.memory.set(id, board)
      this.staged.clear()
    }
  }

  async save(surface: CanvasSurface, item: StoredItem, v: StoredVersion, detached = false) {
    const payload = surface.payload as CanvasBoardPayload
    const version: StoredVersion = {
      ...v, ...describeVersion(surface, v.version), unavailable: undefined,
      linkedPath: undefined, linkedHash: undefined,
      links: await stampLinkedMedia(payload, item.workspaceRoot, v.links),
    }
    if (!this.enabled) {
      this.staged.set(surface.id, retainedBoard(payload))
      return { version, surface, bytes: 0 }
    }
    const { saveCanvasBoardDocument, defaultCanvasBoardFilePath } = await import('./canvas-board-files')
    const args = {
      id: surface.id, title: surface.title, subtitle: surface.subtitle, payload,
      sessionFile: item.sessionFile, workspaceRoot: item.workspaceRoot, sessionsRoot: this.sessionsRoot,
    }
    const destination = v.filePath ?? defaultCanvasBoardFilePath(args)
    const explicit = !detached && payload.filePath?.trim()
    if (explicit && explicit !== v.originPath && relative(explicit, destination) !== '') {
      // A Save As may create a link to an external board. That path is never a
      // cleanup candidate or another version's writable destination.
      if (isManagedBoard(explicit, this.sessionsRoot)) throw new Error('canvas_path_in_use')
      const link = await saveCanvasBoardDocument({
        ...args, filePath: explicit, expectedLinkHash: v.linkedPath === explicit ? v.linkedHash ?? null : null,
      })
      if (!link.ok || !link.filePath) throw new Error('save_failed')
      version.linkedPath = link.filePath
      version.linkedHash = link.hash
      version.originPath = undefined
    }
    const saved = await saveCanvasBoardDocument({
      ...args, managedOnly: true, filePath: destination, stageForCatalog: this.transaction.id,
    })
    if (!saved.ok || !saved.filePath || !saved.hash) throw new Error('save_failed')
    this.transaction.stage({ path: saved.filePath, owner: item.sessionFile,
      previous: v.filePath ? v.hash : undefined, next: saved.hash })
    version.filePath = saved.filePath
    version.hash = saved.hash
    const filePath = version.linkedPath ?? version.originPath ?? version.filePath
    return { version, surface: { ...surface, payload: { ...payload, filePath } }, bytes: saved.bytes ?? 0 }
  }

  async read(item: StoredItem, version: StoredVersion, verify = false): Promise<CanvasSurface | null> {
    const { boardId, title, subtitle, createdAt, updatedAt, filePath } = version
    if ((version.unavailable && !filePath) || version.purging) return null
    let payload = this.memory.get(boardId)
    if (this.enabled) {
      if (!filePath || !isManagedBoard(filePath, this.sessionsRoot, item.sessionFile)) return null
      const root = getCanvasSessionsRoot(this.sessionsRoot)
      const [vault, file] = await Promise.all([realpath(root).catch(() => null), realpath(filePath).catch(() => null)])
      if (!file || !vault || relative(join(vault, relative(root, filePath)), file) !== '') return null
      const { openCanvasBoardDocument } = await import('./canvas-board-files')
      const loaded = await openCanvasBoardDocument({ filePath, allowAnyPath: true })
      if (loaded.document?.id !== boardId || (version.hash && loaded.hash !== version.hash)) return null
      payload = retainedBoard(normalizeBoardPayload({
        ...loaded.document.payload, filePath: version.linkedPath ?? version.originPath ?? filePath,
      }))
    }
    if (!payload) return null
    if (verify) payload = await verifyLinkedMedia(payload, item.workspaceRoot, version.links)
    const surface: CanvasSurface = {
      id: boardId, title, subtitle, createdAt, updatedAt, kind: 'board', payload,
      pinned: item.pinned, sessionFile: item.sessionFile, source: item.source,
      library: { itemId: item.itemId, version: version.version, workspaceRoot: item.workspaceRoot },
    }
    return isLocalReviewSurface(surface) === item.localReview ? surface : null
  }

  release(boardIds: ReadonlySet<string>): void {
    for (const id of boardIds) this.memory.delete(id)
  }
}
