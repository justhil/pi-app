import { z } from 'zod'
import { CursorSchema } from './timeline'

/** Raw board asset bytes per upload (high-DPI PDF pages / camera photos up to 16 MB). */
export const CANVAS_ASSET_MAX_BYTES = 16 * 1024 * 1024

export const CanvasInkToolSchema = z.enum(['pen', 'highlighter', 'line', 'arrow', 'rect', 'ellipse'])
export const CanvasInkBrushSchema = z.enum(['gel', 'fountain', 'speed', 'taper', 'fineliner', 'dashed', 'laser'])
export const CanvasInkAuthorSchema = z.enum(['user', 'ai'])
export const CanvasInkLayerSchema = z.enum(['ink', 'grading'])
export const CanvasPatchActorSchema = z.enum(['ai', 'desktop', 'popout', 'mobile'])
export const CanvasBoardToneSchema = z.enum(['neutral', 'blue', 'emerald', 'amber', 'rose', 'violet'])
export const CanvasBoardLayoutSchema = z.enum(['free', 'row', 'column', 'grid', 'storyboard'])
export const CanvasPagePresetSchema = z.enum(['a4-portrait', 'a4-landscape', 'tablet-16x10', 'tablet-4x3', 'free'])

export const CanvasStrokeBBoxSchema = z
  .object({
    minX: z.number(),
    minY: z.number(),
    maxX: z.number(),
    maxY: z.number(),
  })
  .strict()
export type CanvasStrokeBBoxWire = z.infer<typeof CanvasStrokeBBoxSchema>

export const CanvasStrokeSchema = z
  .object({
    id: z.string().min(1).max(256),
    tool: CanvasInkToolSchema,
    brush: CanvasInkBrushSchema.optional(),
    color: z.string().min(1).max(64),
    size: z.number().min(0.5).max(120),
    opacity: z.number().min(0).max(1).optional(),
    author: CanvasInkAuthorSchema.optional(),
    layer: CanvasInkLayerSchema.optional(),
    hasRealPressure: z.boolean().optional(),
    straight: z.boolean().optional(),
    rawInput: z.boolean().optional(),
    points: z.array(z.array(z.number()).min(3).max(5)).max(16_384),
    bbox: CanvasStrokeBBoxSchema.optional(),
    createdAt: z.number().int().nonnegative().optional(),
  })
  .strict()
export type CanvasStrokeWire = z.infer<typeof CanvasStrokeSchema>

export const CanvasPageFrameSchema = z
  .object({
    id: z.string().min(1).max(256),
    index: z.number().int().nonnegative(),
    title: z.string().max(256).optional(),
    preset: CanvasPagePresetSchema.optional(),
    x: z.number().int(),
    y: z.number().int(),
    w: z.number().int().positive(),
    h: z.number().int().positive(),
    backgroundFilePath: z.string().max(4096).optional(),
    invertInDark: z.boolean().optional(),
  })
  .strict()
export type CanvasPageFrameWire = z.infer<typeof CanvasPageFrameSchema>

export const CanvasBoardBgSchema = z
  .object({
    pattern: z.enum(['dots', 'grid', 'ruled', 'isometric', 'blank']).optional(),
    tone: z.enum(['default', 'paper', 'slate', 'blueprint']).optional(),
  })
  .strict()
export type CanvasBoardBgWire = z.infer<typeof CanvasBoardBgSchema>

export const CanvasNodeTypeSchema = z.enum([
  'audio',
  'video',
  'image',
  'note',
  'diagram',
  'html',
  'ui-block',
  'device-stream',
  'delegation-tree',
  'group',
])

export const CanvasNodeWireSchema = z
  .object({
    id: z.string().min(1).max(256),
    type: CanvasNodeTypeSchema,
    x: z.number().int(),
    y: z.number().int(),
    w: z.number().int().positive(),
    h: z.number().int().positive(),
    title: z.string().max(512).optional(),
    caption: z.string().max(2048).optional(),
    tone: CanvasBoardToneSchema.optional(),
    groupId: z.string().max(256).optional(),
    locked: z.boolean().optional(),
    markdown: z.string().max(200_000).optional(),
    noteStyle: z.enum(['card', 'sticky', 'label']).optional(),
    diagramFormat: z.enum(['mermaid', 'svg']).optional(),
    code: z.string().max(200_000).optional(),
    filePath: z.string().max(4096).optional(),
    src: z.string().max(500_000).optional(),
    alt: z.string().max(512).optional(),
    imageMode: z.enum(['single', 'compare']).optional(),
    compareFilePath: z.string().max(4096).optional(),
    compareSrc: z.string().max(500_000).optional(),
    leftLabel: z.string().max(128).optional(),
    rightLabel: z.string().max(128).optional(),
    strokes: z.array(CanvasStrokeSchema).max(4096).optional(),
  })
  .strict()
export type CanvasNodeWire = z.infer<typeof CanvasNodeWireSchema>

export const CanvasEdgeWireSchema = z
  .object({
    id: z.string().min(1).max(256),
    from: z.string().min(1).max(256),
    to: z.string().min(1).max(256),
    label: z.string().max(512).optional(),
    style: z.enum(['solid', 'dashed']).optional(),
    arrow: z.enum(['end', 'both', 'none']).optional(),
    tone: CanvasBoardToneSchema.optional(),
  })
  .strict()
export type CanvasEdgeWire = z.infer<typeof CanvasEdgeWireSchema>

export const CanvasSummarySchema = z
  .object({
    // Only the displayed revision number. Archive identities and history stay local.
    version: z.number().int().positive().optional(),
    id: z.string().min(1).max(256),
    title: z.string(),
    subtitle: z.string().optional(),
    source: z.enum(['ai', 'user']),
    pinned: z.boolean(),
    nodeCount: z.number().int().nonnegative(),
    strokeCount: z.number().int().nonnegative(),
    pageCount: z.number().int().nonnegative(),
    activePeerCount: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    filePath: z.string().optional(),
  })
  .strict()
export type CanvasSummaryWire = z.infer<typeof CanvasSummarySchema>

export const CanvasBoardSnapshotSchema = z
  .object({
    version: z.number().int().positive().optional(),
    id: z.string().min(1).max(256),
    title: z.string(),
    subtitle: z.string().optional(),
    source: z.enum(['ai', 'user']),
    pinned: z.boolean(),
    layout: CanvasBoardLayoutSchema,
    nodes: z.array(CanvasNodeWireSchema),
    edges: z.array(CanvasEdgeWireSchema),
    strokes: z.array(CanvasStrokeSchema),
    pages: z.array(CanvasPageFrameSchema).optional(),
    background: CanvasBoardBgSchema.optional(),
    hideGradingLayer: z.boolean().optional(),
    expandedNodeId: z.string().optional(),
    filePath: z.string().optional(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()
export type CanvasBoardSnapshotWire = z.infer<typeof CanvasBoardSnapshotSchema>

export const CanvasPatchBodySchema = z
  .object({
    opId: z.string().max(256).optional(),
    actor: CanvasPatchActorSchema.optional(),
    title: z.string().max(256).optional(),
    subtitle: z.string().max(512).optional(),
    pinned: z.boolean().optional(),
    upsertNodes: z.array(CanvasNodeWireSchema).max(256).optional(),
    removeNodeIds: z.array(z.string().max(256)).max(256).optional(),
    upsertEdges: z.array(CanvasEdgeWireSchema).max(512).optional(),
    removeEdgeIds: z.array(z.string().max(256)).max(512).optional(),
    upsertStrokes: z.array(CanvasStrokeSchema).max(2048).optional(),
    removeStrokeIds: z.array(z.string().max(256)).max(4096).optional(),
    clearAuthorStrokes: z.enum(['ai', 'user', 'all']).optional(),
    replaceStrokes: z.array(CanvasStrokeSchema).max(8192).optional(),
    upsertPages: z.array(CanvasPageFrameSchema).max(256).optional(),
    removePageIds: z.array(z.string().max(256)).max(256).optional(),
    background: CanvasBoardBgSchema.optional(),
    hideGradingLayer: z.boolean().optional(),
    expandedNodeId: z.string().max(256).optional(),
    focus: z.boolean().optional(),
  })
  .strict()
export type CanvasPatchBodyWire = z.infer<typeof CanvasPatchBodySchema>

export const CanvasSequencedPatchWireSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    patch: CanvasPatchBodySchema,
  })
  .strict()
export type CanvasSequencedPatchWire = z.infer<typeof CanvasSequencedPatchWireSchema>

export const CanvasOpenParamsSchema = z
  .object({
    sessionKey: z.string().min(1),
    boardId: z.string().min(1).max(256),
    cursor: CursorSchema.optional(),
  })
  .strict()

export const CanvasOpenResultSchema = z
  .object({
    boardId: z.string().min(1).max(256),
    epoch: z.string(),
    seq: z.number().int().nonnegative(),
    kind: z.enum(['snapshot', 'replay']),
    resync: z.enum(['epoch_changed', 'gap', 'evicted']).optional(),
    board: CanvasBoardSnapshotSchema.optional(),
    patches: z.array(CanvasSequencedPatchWireSchema).optional(),
    activePeerCount: z.number().int().nonnegative(),
  })
  .strict()
export type CanvasOpenResultWire = z.infer<typeof CanvasOpenResultSchema>

export const CanvasEphemeralFrameSchema = z
  .object({
    boardId: z.string().min(1).max(256),
    actorId: z.string().min(1).max(128),
    strokeId: z.string().min(1).max(256),
    tool: CanvasInkToolSchema,
    brush: CanvasInkBrushSchema.optional(),
    color: z.string().min(1).max(64),
    size: z.number().min(0.5).max(120),
    opacity: z.number().min(0).max(1).optional(),
    author: CanvasInkAuthorSchema.optional(),
    layer: CanvasInkLayerSchema.optional(),
    straight: z.boolean().optional(),
    points: z.array(z.array(z.number()).min(3).max(5)).max(2048),
    ended: z.boolean().optional(),
    at: z.number().int().nonnegative(),
  })
  .strict()
export type CanvasEphemeralFrameWire = z.infer<typeof CanvasEphemeralFrameSchema>
