import { z } from 'zod'
import { reviewLocation } from './canvas-review.ts'
import type { CanvasQuoteLocation } from './canvas-types'

const id = z.string().max(2048)
const canvasSource = z.object({
  review: reviewLocation.optional(),
  type: z.literal('canvas'), surfaceId: id, title: z.string(), updatedAt: z.number(),
  region: z.object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() }).optional(),
  nodeIds: z.array(id).optional(), strokeIds: z.array(id).optional(), expandedNodeId: id.optional(),
}) satisfies z.ZodType<CanvasQuoteLocation & { type: 'canvas' }>

/** UTF-16 offsets into the exact Pi message. No second copy of user text, file contents or image data. */
export const referenceSpansSchema = z.array(z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  name: z.string(),
  format: z.enum(['text', 'image', 'document']),
  source: z.discriminatedUnion('type', [
    z.object({ type: z.literal('files'), rel: z.string() }),
    z.object({ type: z.literal('timeline'), entryId: id }),
    z.object({
      type: z.literal('browser'), tabId: id, url: z.string(),
      capture: z.enum(['screenshot', 'page', 'selection', 'logs', 'annotation']),
    }),
    canvasSource,
  ]),
}))

export type ReferenceSpan = z.infer<typeof referenceSpansSchema>[number]
export type WorkbenchReference = Pick<ReferenceSpan, 'source' | 'format'> & { text: string }
