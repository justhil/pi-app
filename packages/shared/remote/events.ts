import { z } from 'zod'
import {
  CanvasBoardSnapshotSchema,
  CanvasEphemeralFrameSchema,
  CanvasPatchBodySchema,
} from './canvas'
import { SessionSummarySchema, TurnPatchSchema } from './timeline'
import { UiDismissSchema, UiRequestSchema } from './ui'

/** Server → client events (`k: "evt"`). */
export const REMOTE_EVENTS = {
  'sessions.update': z.object({ sessions: z.array(SessionSummarySchema), removed: z.array(z.string()).optional() }).strict(),
  'turn.patch': z.object({ sessionKey: z.string(), patches: z.array(TurnPatchSchema).min(1) }).strict(),
  'ui.request': UiRequestSchema,
  'ui.dismiss': UiDismissSchema,
  'settings.changed': z
    .object({ key: z.enum(['cacheWarming', 'capabilities', 'purge', 'projects', 'models', 'rewound']), sessionKey: z.string().optional() })
    .strict(),
  'host.notice': z.object({ level: z.enum(['info', 'warning', 'error']), text: z.string() }).strict(),
  'canvas.listChanged': z
    .object({
      epoch: z.string(),
      seq: z.number().int().nonnegative(),
      sessionKey: z.string().optional(),
      removedIds: z.array(z.string()).optional(),
    })
    .strict(),
  'canvas.patch': z
    .object({
      epoch: z.string(),
      seq: z.number().int().nonnegative(),
      boardId: z.string().min(1).max(256),
      updatedAt: z.number().int().nonnegative(),
      activePeerCount: z.number().int().nonnegative(),
      patch: CanvasPatchBodySchema,
      board: CanvasBoardSnapshotSchema.optional(),
    })
    .strict(),
  'canvas.ephemeral': CanvasEphemeralFrameSchema,
  'canvas.captureRequest': z
    .object({
      requestId: z.string().min(1).max(128),
      boardId: z.string().min(1).max(256),
    })
    .strict(),
} as const

export type RemoteEvent = keyof typeof REMOTE_EVENTS
export type EventPayload<E extends RemoteEvent> = z.infer<(typeof REMOTE_EVENTS)[E]>
