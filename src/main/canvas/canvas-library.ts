import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { z } from 'zod'
import type {
  CanvasLibraryItem, CanvasLibraryList, CanvasLibraryListResult, CanvasLibraryScope,
  CanvasLibraryTarget, CanvasLibraryVersion,
} from '@shared/canvas-library'
import { isLocalReviewSurface, type CanvasBoardPayload, type CanvasSurface } from '@shared/canvas-types'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import { collectReferencedBoardAssetPaths, isCanvasAssetUri } from './canvas-assets'

// Only a small index is loaded at startup. Bodies, ink and review bytes never
// enter this file or the catalog IPC. A version number is independent of hub.seq.
const id = z.string().min(1)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const version = z.object({
  boardId: id,
  version: z.number().int().positive(),
  title: z.string(),
  subtitle: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  annotated: z.boolean(),
  filePath: id.optional(),
  originPath: id.optional(),
  linkedPath: id.optional(),
  linkedHash: digest.optional(),
  hash: digest.optional(),
  assets: z.array(id),
  links: z.array(z.object({
    nodeId: id, field: z.enum(['filePath', 'compareFilePath', 'poster', 'backgroundFilePath']), path: id, digest: id.optional(),
  })).optional(),
  deletedAt: z.number().optional(),
  unavailable: z.boolean().optional(),
  // Failed or interrupted permanent cleanup can only be retried, never restored.
  purging: z.boolean().optional(),
  delivery: digest.optional(),
})
const item = z.object({
  itemId: id,
  alias: id.optional(),
  kind: id.optional(),
  selectorOnly: z.boolean().optional(),
  source: z.enum(['ai', 'user']),
  localReview: z.boolean(),
  pinned: z.boolean(),
  sessionFile: z.string().nullable(),
  workspaceRoot: z.string().nullable(),
  status: z.enum(['open', 'closed', 'trash']),
  deletedAt: z.number().optional(),
  hasUpdate: z.boolean().optional(),
  versions: z.array(version).min(1),
})
const index = z.object({
  version: z.literal(2),
  generation: z.number().int().nonnegative(),
  activeSurfaceId: id.nullable(),
  items: z.array(item),
  rendererImported: z.boolean().optional(),
  // Retired physical IDs block stale renderer caches, mobile creates and old quotes.
  retiredIds: z.array(id),
})

export type StoredVersion = z.infer<typeof version>
export type StoredItem = z.infer<typeof item>
export type LibraryIndex = z.infer<typeof index>
export type LibrarySize = (versions: readonly StoredVersion[]) => number

export function parseLibrary(raw: string): LibraryIndex {
  const state = index.parse(JSON.parse(raw))
  const ids = new Set(state.retiredIds)
  const items = new Set<string>()
  const aliases = new Set<string>()
  for (const record of state.items) {
    if (items.has(record.itemId) || latest(record).deletedAt !== undefined) throw new Error('invalid_catalog')
    items.add(record.itemId)
    if (record.alias) {
      const key = JSON.stringify([normalizeSessionFileKey(record.sessionFile), workspaceKey(record.workspaceRoot), record.alias])
      if (record.source !== 'ai' || aliases.has(key)) throw new Error('invalid_alias')
      aliases.add(key)
    }
    let previous = 0
    for (const v of record.versions) {
      if (ids.has(v.boardId) || v.version <= previous ||
        (v.purging && record.status !== 'trash' && v.deletedAt === undefined)) throw new Error('invalid_catalog')
      previous = v.version
      ids.add(v.boardId)
    }
  }
  return state
}

export function emptyLibrary(): LibraryIndex {
  return { version: 2, generation: 0, activeSurfaceId: null, items: [], retiredIds: [] }
}

export function latest(record: StoredItem): StoredVersion {
  return record.versions[record.versions.length - 1]
}

export function versionOf(record: StoredItem, boardId?: string): StoredVersion | undefined {
  return boardId === undefined ? latest(record) : record.versions.find(v => v.boardId === boardId)
}

function workspaceKey(root: string | null | undefined): string {
  if (!root) return ''
  const absolute = resolve(root)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export function sameScope(a: Partial<CanvasLibraryScope>, b: Partial<CanvasLibraryScope>): boolean {
  return normalizeSessionFileKey(a.sessionFile) === normalizeSessionFileKey(b.sessionFile) &&
    workspaceKey(a.workspaceRoot) === workspaceKey(b.workspaceRoot)
}

export function newItem(surface: CanvasSurface, workspaceRoot: string | null, alias?: string): StoredItem {
  return {
    itemId: randomUUID(), alias, sessionFile: surface.sessionFile ?? null, workspaceRoot,
    source: surface.source, pinned: !!surface.pinned, localReview: isLocalReviewSurface(surface),
    status: 'open', versions: [describeVersion(surface, 1)],
  }
}

export function describeVersion(surface: CanvasSurface, number: number): StoredVersion {
  const board = surface.payload as CanvasBoardPayload
  return {
    boardId: surface.id, version: number,
    title: surface.title, subtitle: surface.subtitle, createdAt: surface.createdAt, updatedAt: surface.updatedAt,
    annotated: !!(board.strokes?.length || board.nodes.some(n => n.strokes?.length)),
    assets: [...collectReferencedBoardAssetPaths(board)].filter(isCanvasAssetUri),
  }
}

/** Device frames and connection settings belong to a live view. An archived
 * card must neither expose the last frame nor initiate another connection. */
export function retainedBoard(payload: CanvasBoardPayload): CanvasBoardPayload {
  if (!payload.nodes.some(n => n.devicePayload || n.linkedState) && !payload.pages?.some(p => p.linkedState)) return payload
  return {
    ...payload,
    nodes: payload.nodes.map(node => {
      const device = node.devicePayload
      if (!device) return node.linkedState ? { ...node, linkedState: undefined } : node
      return {
        ...node, linkedState: undefined,
        devicePayload: {
          deviceName: device.deviceName, serial: device.serial, platform: device.platform, resolution: device.resolution,
          orientation: device.orientation, streamMode: device.streamMode, markers: device.markers,
          autoStream: false, interactive: false, status: 'disconnected' as const,
        },
      }
    }),
    pages: payload.pages?.map(p => p.linkedState ? { ...p, linkedState: undefined } : p),
  }
}

export function replaceItem(state: LibraryIndex, replacement: StoredItem): LibraryIndex {
  const items = state.items.slice()
  const i = items.findIndex(r => r.itemId === replacement.itemId)
  if (i >= 0) items[i] = replacement
  else items.push(replacement)
  return { ...state, items }
}

export function replaceVersion(record: StoredItem, replacement: StoredVersion): StoredItem {
  const versions = record.versions.slice()
  const i = versions.findIndex(v => v.boardId === replacement.boardId)
  if (i >= 0) versions[i] = replacement
  else versions.push(replacement)
  return { ...record, versions }
}

export function validTargets(targets: readonly CanvasLibraryTarget[]): boolean {
  const whole = new Set<string>()
  const singles = new Set<string>()
  for (const t of targets) {
    if (!t.boardId) {
      if (whole.has(t.itemId)) return false
      whole.add(t.itemId)
    } else {
      if (singles.has(t.boardId)) return false
      singles.add(t.boardId)
    }
  }
  return !targets.some(t => t.boardId && whole.has(t.itemId))
}

function publicVersion(v: StoredVersion, size: LibrarySize | undefined): CanvasLibraryVersion {
  const { boardId, version, title, createdAt, updatedAt, annotated, deletedAt } = v
  return { boardId, version, title, createdAt, updatedAt, annotated, bytes: size?.([v]),
    ...(deletedAt !== undefined && { deletedAt }),
    ...((v.unavailable || v.purging) && { unavailable: true }) }
}

export function publicItem(record: StoredItem, size: LibrarySize | undefined, single?: StoredVersion): CanvasLibraryItem {
  const { itemId, status, source, pinned, localReview } = record
  const versions = single ? [single] : record.versions.filter(v => status === 'trash' || v.deletedAt === undefined)
  const current = single ?? latest(record)
  const deletedAt = single?.deletedAt ?? record.deletedAt
  return {
    itemId, title: current.title, status: single ? 'trash' : status, source, pinned, localReview,
    latest: publicVersion(current, size), versionCount: versions.length, bytes: size?.(versions),
    ...(record.hasUpdate && { hasUpdate: true }),
    ...(deletedAt !== undefined && { deletedAt }),
    ...(single && { trashedBoardId: single.boardId }),
  }
}

export function listLibrary(
  req: CanvasLibraryList, generation: number, records: readonly StoredItem[], size?: LibrarySize,
): CanvasLibraryListResult {
  const offset = req.offset ?? 0
  const end = offset + (req.limit ?? 100)
  const trash: { item: StoredItem; removed?: StoredVersion; deletedAt: number }[] = []
  const live: StoredItem[] = []
  for (const record of records) {
    if (record.status === 'trash') {
      trash.push({ item: record, deletedAt: record.deletedAt ?? 0 })
    } else {
      live.push(record)
      for (const v of record.versions) if (v.deletedAt !== undefined) {
        trash.push({ item: record, removed: v, deletedAt: v.deletedAt })
      }
    }
  }
  const base = { ok: true as const, generation, bytes: size?.(records.flatMap(r => r.versions)), trashCount: trash.length }
  if (req.itemId) {
    const record = records.find(r => r.itemId === req.itemId)
    if (!record || (record.status === 'trash' && !req.trash)) return { ok: false, error: 'not_found' }
    const versions = record.versions.filter(v => (record.status === 'trash' || v.deletedAt !== undefined) === !!req.trash).reverse()
    return { ...base, items: [publicItem(record, size)], total: versions.length,
      versions: versions.slice(offset, end).map(v => publicVersion(v, size)) }
  }
  const items = req.trash
    ? trash.sort((a, b) => b.deletedAt - a.deletedAt).slice(offset, end).map(r => publicItem(r.item, size, r.removed))
    : live.reverse().sort((a, b) => latest(b).updatedAt - latest(a).updatedAt).slice(offset, end).map(r => publicItem(r, size))
  return { ...base, items, total: req.trash ? trash.length : live.length, versions: [] }
}
