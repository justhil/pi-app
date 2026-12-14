import { z } from 'zod'

const key = z.string().min(1).max(256)
const viewId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const num = z.number().finite().min(-1e7).max(1e7)
const size = num.positive()
export const REVIEW_LIMIT = 192 * 1024 * 1024
export const REVIEW_SCENE_GLB_LIMIT = 128 * 1024 * 1024
export const REVIEW_DRAWING_SVG_LIMIT = 48 * 1024 * 1024
export const REVIEW_MAX_VIEWS = 12
export const reviewHeader = z.object({
  format: z.literal('pi-review/1'), inputs: hash.optional(),
  views: z.array(viewId).min(1).max(REVIEW_MAX_VIEWS).refine(ids => new Set(ids).size === ids.length),
}).strict()
export const reviewRef = z.object({ source: hash, revision: hash, view: viewId })
export type ReviewRef = z.infer<typeof reviewRef>
export const reviewPose = z.object({
  center: z.tuple([num, num]).optional(), zoom: size.optional(),
  hidden: z.array(key).max(40).optional(),
  camera: z.tuple([num, num, num, num, num, num]).optional(),
  explode: z.number().min(0).max(1).optional(), isolate: key.optional(),
  scroll: z.tuple([num, num]).optional(), filter: z.string().max(256).optional(), locked: z.boolean().optional(),
  frame: z.tuple([size, size]).optional(),
})
export type ReviewPose = z.infer<typeof reviewPose>
export const reviewLocation = reviewRef.extend({ object: key.optional(), pose: reviewPose })
export type ReviewLocation = z.infer<typeof reviewLocation>
export const reviewQuery = z.object({
  boardId: z.string().min(1).max(2048), source: hash,
  sessionFile: z.string().max(4096).nullable(), workspaceRoot: z.string().max(4096).nullable(),
  mode: z.enum(['stat', 'verify', 'read', 'snapshot', 'snapshot-verify']),
})
export const windowSelector = z.enum(['blender', 'app'])
export const reviewPolicy = z.object({ sessionFile: z.string().min(1).max(4096).nullable() }).strict()
export const reviewPick = reviewQuery.omit({ mode: true, source: true }).extend({
  title: z.string().min(1).max(256), wide: z.boolean(), reviewWindow: windowSelector.optional(),
})
const liveId = z.string().uuid()
export const reviewLive = z.discriminatedUnion('action', [
  z.object({ action: z.literal('stop'), id: liveId }).strict(),
  z.object({ action: z.literal('resize'), id: liveId, compact: z.boolean() }).strict(),
  reviewQuery.omit({ mode: true }).extend({
    action: z.enum(['choose', 'claim']), id: liveId, nodeId: key, revision: hash, view: z.enum(['Blender', 'Window']),
  }).strict(),
])
export type ReviewLive = z.infer<typeof reviewLive>
export type LiveEnd = 'stopped' | 'unavailable' | 'missing' | 'failed' | 'busy' | 'closed' | 'manual'
export type ReviewPick = z.infer<typeof reviewPick>
export type ReviewPickResult = { ok: true } | { ok: false; cancelled?: boolean; error?: string }
export type ReviewResult = { ok: true; revision: string; stamp: string; bytes?: Uint8Array } | { ok: false }

const common = z.object({ id: viewId, title: key, notice: z.string().max(1024).optional() })
const rect = z.tuple([num, num, size, size])
const drawing = common.extend({
  kind: z.literal('drawing'), bounds: rect, mmPerUnit: size.optional(),
  layers: z.array(z.object({ name: key, svg: z.string().max(REVIEW_DRAWING_SVG_LIMIT) })).min(1).max(40),
  targets: z.array(z.object({ key, x: num, y: num, r: size, layer: key.optional(), end: z.tuple([num, num]).optional() })).max(250000),
})
const table = common.extend({
  kind: z.literal('table'), columns: z.array(key).min(1).max(32),
  rows: z.array(z.object({ key, links: z.array(z.object({ label: key, key: key.optional() })).max(4096).optional(), values: z.array(z.string().max(65536)).min(1).max(32) })).max(50000),
})
const assembly = common.extend({
  kind: z.literal('assembly'),
  parts: z.array(z.object({ key, stl: z.string().min(1), bounds: z.tuple([num, num, num, num, num, num]) })).min(1).max(256),
})
export const windowView = common.extend({ id: z.enum(['Blender', 'Window']), kind: z.literal('window'), application: windowSelector }).strict()
const scene = common.extend({ kind: z.literal('scene'), glb: z.string().min(1) }).strict()
const objects = common.extend({ kind: z.literal('objects') }).strict()
export const reviewViews = z.array(z.discriminatedUnion('kind', [drawing, table, assembly, windowView, scene, objects])).min(1).max(REVIEW_MAX_VIEWS)
export type ReviewWindow = z.infer<typeof windowView>
export type ReviewScene = z.infer<typeof scene>
export type ReviewView = z.infer<typeof reviewViews>[number]
export type ReviewDrawing = z.infer<typeof drawing>
export type ReviewAssembly = z.infer<typeof assembly>
export type ReviewTable = z.infer<typeof table>
