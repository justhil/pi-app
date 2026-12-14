import { z } from 'zod'
import { reviewPose, reviewRef } from './canvas-review'
import type { CanvasSurface } from './canvas-types'

/** Desktop-only catalog. An item owns a series of physical boards, one per delivery. */
const id = z.string().min(1).max(2048)
const generation = z.number().int().nonnegative()
const scope = z.object({
  sessionFile: z.string().max(4096).nullable(),
  workspaceRoot: z.string().max(4096).nullable(),
}).strict()
const target = z.object({ itemId: id, boardId: id.optional() }).strict()
const batch = scope.extend({ generation, targets: z.array(target).min(1).max(256) })

// Only navigation, never an editable historical payload or a live window handle.
// The receiving host reads each board with its own scoped library.open(view).
const pane = z.object({
  boardId: id,
  expandedNodeId: id.nullable().optional(),
  frame: z.object({ x: z.number().finite(), y: z.number().finite(), scale: z.number().min(.01).max(5) }).optional(),
  reviews: z.array(z.object({
    nodeId: id, pose: reviewPose.optional(), selected: id.optional(),
  }).strict()).max(64).optional(),
}).strict()
export const canvasWindowView = z.object({
  held: z.boolean(),
  current: pane.optional(),
  history: z.object({
    itemId: id, left: pane, right: pane.optional(), returnTo: id.optional(), showRight: z.boolean().optional(),
  }).strict().nullable(),
}).strict()
export type CanvasWindowView = z.infer<typeof canvasWindowView>
export type CanvasWindowPane = z.infer<typeof pane>

export const canvasLibraryList = scope.extend({
  /** Omit to get the catalog. Supply an item to page through its versions. */
  itemId: id.optional(),
  trash: z.boolean().optional(),
  /** Navigation and update badges use the catalog only. Opening the library requests disk measurement. */
  includeStorage: z.boolean().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(256).optional(),
})
export const canvasLibraryOpen = scope.extend({
  /** 'view' is read-only, including when resolving a quote by board ID alone. */
  mode: z.enum(['view', 'reopen']),
  itemId: id.optional(),
  boardId: id.optional(),
}).refine(r => !!r.itemId || !!r.boardId)
export const canvasLibraryRefreshReview = scope.extend({
  boardId: id,
  source: reviewRef.shape.source,
  revision: reviewRef.shape.revision,
  /** A deliberate new version leaves board ink and changed-view ink on the original. */
  annotations: z.literal('keep-previous').optional(),
  poses: z.record(z.string().min(1).max(256), reviewPose.optional()).optional(),
})
export const canvasLibraryChange = batch.extend({ action: z.enum(['close', 'trash', 'restore']) })
export const canvasLibraryCleanup = z.discriminatedUnion('action', [
  batch.extend({ action: z.literal('preview') }),
  batch.extend({ action: z.literal('confirm'), token: id }),
])

export type CanvasLibraryScope = z.infer<typeof scope>
export type CanvasLibraryTarget = z.infer<typeof target>
export type CanvasLibraryList = z.infer<typeof canvasLibraryList>
export type CanvasLibraryOpen = z.infer<typeof canvasLibraryOpen>
export type CanvasLibraryRefreshReview = z.infer<typeof canvasLibraryRefreshReview>
export type CanvasLibraryChange = z.infer<typeof canvasLibraryChange>
export type CanvasLibraryCleanup = z.infer<typeof canvasLibraryCleanup>

export interface CanvasLibraryVersion {
  boardId: string
  version: number
  title: string
  createdAt: number
  updatedAt: number
  annotated: boolean
  bytes?: number
  deletedAt?: number
  unavailable?: boolean
}

export interface CanvasLibraryItem {
  itemId: string
  title: string
  status: 'open' | 'closed' | 'trash'
  source: 'ai' | 'user'
  pinned: boolean
  localReview: boolean
  hasUpdate?: boolean
  latest: CanvasLibraryVersion
  versionCount: number
  bytes?: number
  deletedAt?: number
  /** A single discarded version, not a discarded series. Only appears in trash. */
  trashedBoardId?: string
}

export type CanvasLibraryError =
  | 'not_found' | 'stale' | 'unavailable' | 'busy' | 'save_failed' | 'forbidden' | 'invalid' | 'cleanup_failed'

type Failure = { ok: false; error: CanvasLibraryError }
export type CanvasLibraryListResult = Failure | {
  ok: true
  generation: number
  items: CanvasLibraryItem[]
  versions: CanvasLibraryVersion[]
  total: number
  /** Total unique managed bytes for this scope. Absent on navigation-only requests. */
  bytes?: number
  trashCount: number
}
export type CanvasLibraryOpenResult = Failure | {
  ok: true
  generation: number
  item: CanvasLibraryItem
  surface: CanvasSurface
  readonly: boolean
}
export type CanvasLibraryChangeResult = Failure | {
  ok: true
  generation: number
  changed: CanvasLibraryTarget[]
  failed: Array<CanvasLibraryTarget & { error: CanvasLibraryError }>
}
export type CanvasLibraryCleanupResult = Failure | {
  ok: true
  generation: number
  /** Unique managed bytes reclaimable on preview or reclaimed after confirmation. */
  bytes: number
  versionCount: number
  token?: string
  failed: Array<CanvasLibraryTarget & { error: CanvasLibraryError }>
}
