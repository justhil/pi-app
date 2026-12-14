import { z } from 'zod'
import {
  CANVAS_ASSET_MAX_BYTES,
  CanvasBoardBgSchema,
  CanvasBoardSnapshotSchema,
  CanvasEphemeralFrameSchema,
  CanvasNodeWireSchema,
  CanvasOpenParamsSchema,
  CanvasOpenResultSchema,
  CanvasPageFrameSchema,
  CanvasPatchBodySchema,
  CanvasStrokeSchema,
  CanvasSummarySchema,
} from './canvas'
import {
  CursorSchema,
  ProjectInfoSchema,
  RenderNodeSchema,
  SessionStateSchema,
  SessionSummarySchema,
  TurnPatchSchema,
  TurnSchema,
} from './timeline'
import { UiRequestSchema, UiResponseSchema } from './ui'

/** RPC table: method name → params / result schema and the minimum device role. */

export const RoleSchema = z.enum(['viewer', 'operator'])
export type Role = z.infer<typeof RoleSchema>

export const CACHE_WARMING_MODES = ['off', 'streaming', 'idle'] as const
export const CacheWarmingSchema = z.enum(CACHE_WARMING_MODES)
export type CacheWarming = z.infer<typeof CacheWarmingSchema>

export const SEND_MODES = ['prompt', 'steer', 'followUp'] as const
export const PURGE_MODES = ['replace', 'append', 'strict'] as const
export const PurgeModeSchema = z.enum(PURGE_MODES)
export type PurgeMode = z.infer<typeof PurgeModeSchema>

/** Raw attachment bytes per upload (phones downscale photos well below this). */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024

/** Raw chunk bytes per `transfer.uploadChunk` / `transfer.downloadChunk` frame (up to 512 KB). */
export const TRANSFER_CHUNK_MAX_BYTES = 512 * 1024

const empty = z.object({}).strict()
const sessionKey = z.string().min(1)

export const AssetInfoSchema = z.object({ name: z.string(), sha256: z.string(), size: z.number().int().nonnegative() }).strict()

export const HelloParamsSchema = z
  .object({
    app: z.object({ name: z.string(), version: z.string(), platform: z.string() }).strict(),
    caps: z
      .object({
        templates: z.array(z.string()),
        piUi: z.array(z.string()),
        uiKinds: z.array(z.string()),
      })
      .strict(),
  })
  .strict()

export const HelloResultSchema = z
  .object({
    hostId: z.string(),
    hostName: z.string(),
    version: z.string(),
    epoch: z.string(),
    deviceId: z.string(),
    role: RoleSchema,
    features: z.array(z.string()),
    assets: z.array(AssetInfoSchema),
    /** Current LAN endpoints, so a paired phone follows DHCP changes without scanning again. */
    endpoints: z.array(z.string()).max(16).optional(),
  })
  .strict()

export const OpenResultSchema = z
  .object({
    sessionKey,
    title: z.string(),
    epoch: z.string(),
    seq: z.number().int().nonnegative(),
    kind: z.enum(['snapshot', 'replay']),
    resync: z.enum(['epoch_changed', 'gap', 'evicted']).optional(),
    turns: z.array(TurnSchema).optional(),
    hasOlder: z.boolean().optional(),
    patches: z.array(TurnPatchSchema).optional(),
    state: SessionStateSchema,
    pendingUi: z.array(UiRequestSchema),
  })
  .strict()
export type OpenResult = z.infer<typeof OpenResultSchema>

/** `group`: custom = models.json, apiKey = other key-based auth, login = OAuth sign-in; the phone lists them in that order. */
export const MODEL_GROUPS = ['custom', 'apiKey', 'login'] as const
export const ModelInfoSchema = z
  .object({ id: z.string(), name: z.string().optional(), provider: z.string().optional(), group: z.enum(MODEL_GROUPS).optional() })
  .strict()

export const CapabilityRowSchema = z
  .object({
    id: z.string(),
    available: z.boolean(),
    reason: z.string().optional(),
    promptTokens: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    coreTools: z.number().int().nonnegative().optional(),
    enabled: z.boolean(),
  })
  .strict()

export const PurgePersonaSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
  })
  .strict()
export type PurgePersona = z.infer<typeof PurgePersonaSchema>

export const PurgeSendSchema = z
  .object({
    enabled: z.boolean(),
    personaId: z.string().optional(),
    mode: PurgeModeSchema.optional(),
  })
  .strict()
export type PurgeSend = z.infer<typeof PurgeSendSchema>

export const PurgeSessionStateSchema = z
  .object({
    locked: z.enum(['draft', 'on', 'off']),
    personaId: z.string().optional(),
    personaName: z.string().optional(),
    mode: PurgeModeSchema.optional(),
  })
  .strict()
export type PurgeSessionState = z.infer<typeof PurgeSessionStateSchema>

export const PurgeStateResultSchema = z
  .object({
    defaultPersonaId: z.string(),
    defaultMode: PurgeModeSchema,
    personas: z.array(PurgePersonaSchema),
    session: PurgeSessionStateSchema.optional(),
  })
  .strict()
export type PurgeStateResult = z.infer<typeof PurgeStateResultSchema>

export const PurgeSetParamsSchema = z
  .object({
    sessionKey,
    enabled: z.boolean(),
    personaId: z.string().optional(),
    mode: PurgeModeSchema.optional(),
  })
  .strict()
export type PurgeSetParams = z.infer<typeof PurgeSetParamsSchema>

export const HostDirEntrySchema = z
  .object({
    name: z.string(),
    path: z.string(),
    git: z.boolean().optional(),
  })
  .strict()
export type HostDirEntry = z.infer<typeof HostDirEntrySchema>

export const HostBrowseResultSchema = z
  .object({
    path: z.string(),
    parent: z.string().nullable(),
    roots: z.array(z.string()),
    entries: z.array(HostDirEntrySchema),
    truncated: z.boolean(),
  })
  .strict()
export type HostBrowseResult = z.infer<typeof HostBrowseResultSchema>

export const COMMAND_CATEGORIES = ['prompt', 'skill', 'extension'] as const
/** A slash command pi expands when it is sent as prompt text (`/name args`). */
export const CommandInfoSchema = z
  .object({ name: z.string(), description: z.string().max(400).optional(), category: z.enum(COMMAND_CATEGORIES) })
  .strict()
export type CommandInfo = z.infer<typeof CommandInfoSchema>

/** A file or folder in the session's project; `path` is relative to the project root, `/`-separated. */
export const FileEntrySchema = z
  .object({ name: z.string(), path: z.string(), dir: z.boolean(), size: z.number().int().nonnegative().optional(), mtime: z.number().int().optional() })
  .strict()
export type FileEntry = z.infer<typeof FileEntrySchema>

export const FileReadResultSchema = z
  .object({
    path: z.string(),
    content: z.string(),
    size: z.number().int().nonnegative(),
    truncated: z.boolean(),
    binary: z.boolean().optional(),
  })
  .strict()
export type FileReadResult = z.infer<typeof FileReadResultSchema>

export const UsageModelRowSchema = z
  .object({
    model: z.string(),
    calls: z.number().int().nonnegative(),
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    cacheRead: z.number().int().nonnegative(),
    cost: z.number().nonnegative(),
  })
  .strict()
export type UsageModelRow = z.infer<typeof UsageModelRowSchema>

export const UsageDayRowSchema = z
  .object({
    day: z.string(),
    calls: z.number().int().nonnegative(),
    tokens: z.number().int().nonnegative(),
    cost: z.number().nonnegative(),
  })
  .strict()
export type UsageDayRow = z.infer<typeof UsageDayRowSchema>

export const UsageSummaryResultSchema = z
  .object({
    days: z.number().int().nonnegative(),
    calls: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    cacheRead: z.number().int().nonnegative(),
    cacheWrite: z.number().int().nonnegative(),
    cost: z.number().nonnegative(),
    cacheHitRate: z.number().nullable(),
    avgTtftMs: z.number().int().nonnegative().nullable(),
    genTps: z.number().nullable(),
    byModel: z.array(UsageModelRowSchema),
    byDay: z.array(UsageDayRowSchema),
  })
  .strict()
export type UsageSummaryResult = z.infer<typeof UsageSummaryResultSchema>

/** One branch of a session's tree (a tip holding user messages). */
export const BranchInfoSchema = z
  .object({
    leafId: z.string(),
    /** The branch's last user message (preview). */
    title: z.string(),
    turns: z.number().int().nonnegative(),
    current: z.boolean(),
    updatedAt: z.number().int().optional(),
    /** Its first user message after it split from the current branch. */
    divergedAt: z.string().optional(),
    /** The branch's last assistant reply (preview), to tell apart branches with the same prompt. */
    reply: z.string().optional(),
  })
  .strict()
export type BranchInfo = z.infer<typeof BranchInfoSchema>

const nn = z.number().int().nonnegative()

/** Tokens and cost of every reply in the session file (cost in USD from the model entries' prices). */
export const SessionUsageSchema = z
  .object({ input: nn, output: nn, cacheRead: nn, cacheWrite: nn, cost: z.number().nonnegative(), calls: nn })
  .strict()
export type SessionUsage = z.infer<typeof SessionUsageSchema>

/** One rendered diff line: context, added, removed, or a gap between hunks. `o`/`n` are old/new line numbers. */
export const DiffLineSchema = z
  .object({ k: z.enum(['ctx', 'add', 'del', 'gap']), o: z.number().int().positive().optional(), n: z.number().int().positive().optional(), s: z.string() })
  .strict()
export type DiffLine = z.infer<typeof DiffLineSchema>

export const DiffFileSchema = z
  .object({ path: z.string(), add: z.number().int().nonnegative(), del: z.number().int().nonnegative(), status: z.enum(['modified', 'added', 'deleted', 'renamed', 'binary']) })
  .strict()
export type DiffFile = z.infer<typeof DiffFileSchema>

/** What the session's context holds right now (desktop composer metrics): chars / 4 like the desktop. */
export const ContextStatsSchema = z
  .object({
    tokens: z.number().int().nonnegative(),
    /** The model's context window; absent when the model is unknown. */
    window: z.number().int().positive().optional(),
    messages: z.number().int().nonnegative(),
    breakdown: z.array(z.object({ role: z.string(), tokens: z.number().int().nonnegative() }).strict()).max(12),
  })
  .strict()
export type ContextStats = z.infer<typeof ContextStatsSchema>

function method<P extends z.ZodTypeAny, R extends z.ZodTypeAny>(params: P, result: R, role: Role) {
  return { params, result, role }
}

export const REMOTE_METHODS = {
  'host.hello': method(HelloParamsSchema, HelloResultSchema, 'viewer'),
  'project.list': method(
    empty,
    z.object({ projects: z.array(ProjectInfoSchema), allowAllProjects: z.boolean().optional() }).strict(),
    'viewer',
  ),
  'host.browseDir': method(
    z.object({ path: z.string().max(4096).optional(), dotfiles: z.boolean().optional() }).strict(),
    HostBrowseResultSchema,
    'operator',
  ),
  'session.watchList': method(
    z.object({ projectId: z.string().optional() }).strict(),
    z.object({ sessions: z.array(SessionSummarySchema) }).strict(),
    'viewer',
  ),
  'session.unwatchList': method(empty, empty, 'viewer'),
  'session.open': method(z.object({ sessionKey, cursor: CursorSchema.optional() }).strict(), OpenResultSchema, 'viewer'),
  'session.close': method(z.object({ sessionKey }).strict(), empty, 'viewer'),
  'turn.page': method(
    z.object({ sessionKey, before: z.string(), limit: z.number().int().min(1).max(50) }).strict(),
    z.object({ turns: z.array(TurnSchema), hasOlder: z.boolean() }).strict(),
    'viewer',
  ),
  'turn.toolDetail': method(
    z.object({ sessionKey, toolCallId: z.string() }).strict(),
    z.object({ node: RenderNodeSchema, output: z.string().optional() }).strict(),
    'viewer',
  ),
  'turn.send': method(
    z
      .object({
        sessionKey,
        text: z.string().min(1).max(100_000),
        mode: z.enum(SEND_MODES),
        clientMessageId: z.string().min(8).max(80),
        canvasBoardId: z.string().min(1).max(256).optional(),
        agentPurge: PurgeSendSchema.optional(),
      })
      .strict(),
    z.object({ accepted: z.literal(true), duplicate: z.boolean().optional() }).strict(),
    'operator',
  ),
  /** Stop the run. Queued steer/follow-up texts are pulled back (`restored`) so the phone can put them in its composer. */
  'turn.abort': method(
    z.object({ sessionKey }).strict(),
    z.object({ aborted: z.boolean(), restored: z.array(z.string()).optional() }).strict(),
    'operator',
  ),
  /**
   * Rewind to just before a user message (pi `navigateTree` on its entry): later turns leave the
   * active branch and the message text comes back as `editorText` for editing. Refused while running.
   */
  'turn.rewind': method(
    z.object({ sessionKey, anchor: z.string().min(1) }).strict(),
    z.object({ editorText: z.string().optional() }).strict(),
    'operator',
  ),
  /** The session's branches (rewinds and edits leave the old turns on another branch). */
  'session.branches': method(z.object({ sessionKey }).strict(), z.object({ branches: z.array(BranchInfoSchema) }).strict(), 'viewer'),
  /** Make another branch the active one (pi `navigateTree` to its last entry). Refused while running. */
  'session.switchBranch': method(z.object({ sessionKey, leafId: z.string().min(1) }).strict(), z.object({}).strict(), 'operator'),
  /**
   * New session with the history before the user message `anchor` (desktop fork); the message
   * text comes back as `editorText`. Refused while running.
   */
  'session.fork': method(
    z.object({ sessionKey, anchor: z.string().min(1) }).strict(),
    z.object({ sessionKey, editorText: z.string().optional() }).strict(),
    'operator',
  ),
  /** Pull queued steer/follow-up texts back without stopping the run. */
  'turn.dequeue': method(
    z.object({ sessionKey, index: z.number().int().nonnegative().optional() }).strict(),
    z.object({ restored: z.array(z.string()) }).strict(),
    'operator',
  ),
  'session.create': method(
    z.object({ projectId: z.string(), capabilities: z.array(z.string()).optional() }).strict(),
    z.object({ sessionKey }).strict(),
    'operator',
  ),
  'session.rename': method(
    z.object({ sessionKey, title: z.string().min(1).max(200) }).strict(),
    z.object({ title: z.string() }).strict(),
    'operator',
  ),
  'session.delete': method(
    z.object({ sessionKey }).strict(),
    z.object({ deleted: z.boolean() }).strict(),
    'operator',
  ),
  'model.list': method(
    z.object({ sessionKey }).strict(),
    z
      .object({
        models: z.array(ModelInfoSchema),
        current: z.string().optional(),
        thinking: z.string().optional(),
        availableThinking: z.array(z.string()),
      })
      .strict(),
    'viewer',
  ),
  'model.set': method(z.object({ sessionKey, modelId: z.string() }).strict(), z.object({ model: z.string() }).strict(), 'operator'),
  'attachment.upload': method(
    z
      .object({
        name: z.string().min(1).max(200),
        mime: z.string().max(100),
        /** base64 of the file bytes */
        data: z.string().min(1).max(Math.ceil(ATTACHMENT_MAX_BYTES / 3) * 4),
      })
      .strict(),
    /** `path` is a host file the prompt text references, exactly like a desktop clipboard image. */
    z.object({ path: z.string(), name: z.string(), size: z.number().int().nonnegative() }).strict(),
    'operator',
  ),
  /** Read back an attachment (phone uploads or desktop pastes) — only `pi-clipboard-*` files in the attachment dir. */
  'attachment.get': method(
    z.object({ path: z.string().min(1).max(4096) }).strict(),
    z.object({ mime: z.string(), data: z.string() }).strict(),
    'viewer',
  ),
  'thinking.set': method(z.object({ sessionKey, level: z.string() }).strict(), z.object({ level: z.string() }).strict(), 'operator'),
  /** Slash commands available in the session's project (prompts, skills the desktop has enabled, extension commands). */
  /** Context usage for the session panel; null when the host cannot read it. */
  'session.stats': method(
    z.object({ sessionKey }).strict(),
    z.object({ context: ContextStatsSchema.nullable(), usage: SessionUsageSchema.nullable().optional() }).strict(),
    'viewer',
  ),
  'command.list': method(z.object({ sessionKey }).strict(), z.object({ commands: z.array(CommandInfoSchema) }).strict(), 'viewer'),
  /**
   * Changes to review: `git` = the project's working tree against HEAD (incl. untracked text files),
   * `turn` = what one turn's edit / write calls changed. Without `path` only the file list comes
   * back; with it, that file's lines (capped, `truncated` when cut).
   */
  'review.diff': method(
    z.object({ sessionKey, scope: z.enum(['git', 'turn']), turnId: z.string().optional(), path: z.string().max(4096).optional() }).strict(),
    z
      .object({
        isRepo: z.boolean(),
        branch: z.string().optional(),
        files: z.array(DiffFileSchema),
        file: z.object({ path: z.string(), lines: z.array(DiffLineSchema), truncated: z.boolean() }).strict().optional(),
        message: z.string().optional(),
      })
      .strict(),
    'viewer',
  ),
  /** One folder of the session's project (folders first). Paths outside the project are refused. */
  'file.list': method(
    z.object({ sessionKey, path: z.string().max(4096), dotfiles: z.boolean().optional() }).strict(),
    z.object({ entries: z.array(FileEntrySchema), truncated: z.boolean() }).strict(),
    'viewer',
  ),
  /** Fuzzy path search across the project (desktop `@` search). */
  'file.search': method(
    z.object({ sessionKey, query: z.string().max(512) }).strict(),
    z.object({ entries: z.array(FileEntrySchema) }).strict(),
    'viewer',
  ),
  /** Read UTF-8 text of a file under the session's workspace (280 KB cap, binary-safe). */
  'file.read': method(
    z.object({ sessionKey, path: z.string().min(1).max(4096) }).strict(),
    FileReadResultSchema,
    'viewer',
  ),
  /** Aggregated token, cost, cache-hit and latency summary across the host's sessions. */
  'usage.summary': method(
    z.object({ days: z.number().int().min(0).max(365).optional() }).strict(),
    UsageSummaryResultSchema,
    'viewer',
  ),
  'capability.list': method(z.object({ sessionKey }).strict(), z.object({ capabilities: z.array(CapabilityRowSchema) }).strict(), 'viewer'),
  'capability.set': method(
    z.object({ sessionKey, id: z.string(), on: z.boolean() }).strict(),
    z.object({ enabled: z.array(z.string()) }).strict(),
    'operator',
  ),
  'purge.get': method(
    z.object({ sessionKey: z.string().optional() }).strict(),
    PurgeStateResultSchema,
    'viewer',
  ),
  'purge.set': method(
    PurgeSetParamsSchema,
    PurgeStateResultSchema,
    'operator',
  ),
  'settings.cacheWarming.get': method(empty, z.object({ mode: CacheWarmingSchema }).strict(), 'viewer'),
  'settings.cacheWarming.set': method(z.object({ mode: CacheWarmingSchema }).strict(), z.object({ mode: CacheWarmingSchema }).strict(), 'operator'),
  'ui.respond': method(UiResponseSchema, z.object({ accepted: z.boolean() }).strict(), 'operator'),
  'ui.cancel': method(z.object({ id: z.string() }).strict(), z.object({ accepted: z.boolean() }).strict(), 'operator'),
  'canvas.list': method(
    z.object({ sessionKey, allSessions: z.boolean().optional() }).strict(),
    z
      .object({
        epoch: z.string(),
        seq: z.number().int().nonnegative(),
        activeBoardId: z.string().optional(),
        boards: z.array(CanvasSummarySchema),
      })
      .strict(),
    'viewer',
  ),
  'canvas.open': method(CanvasOpenParamsSchema, CanvasOpenResultSchema, 'viewer'),
  'canvas.unwatch': method(z.object({ boardId: z.string().max(256).optional() }).strict(), empty, 'viewer'),
  'canvas.create': method(
    z
      .object({
        sessionKey,
        boardId: z.string().min(1).max(256).optional(),
        title: z.string().min(1).max(256),
        subtitle: z.string().max(512).optional(),
        pinned: z.boolean().optional(),
        background: CanvasBoardBgSchema.optional(),
        // Outbox replay is independent of the board currently being viewed.
        watch: z.boolean().optional(),
        nodes: z.array(CanvasNodeWireSchema).max(256).optional(),
        pages: z.array(CanvasPageFrameSchema).max(256).optional(),
        strokes: z.array(CanvasStrokeSchema).max(4096).optional(),
      })
      .strict(),
    z
      .object({
        epoch: z.string(),
        seq: z.number().int().nonnegative(),
        board: CanvasBoardSnapshotSchema,
      })
      .strict(),
    'operator',
  ),
  'canvas.patch': method(
    z
      .object({
        sessionKey,
        boardId: z.string().min(1).max(256),
        patch: CanvasPatchBodySchema,
      })
      .strict(),
    z
      .object({
        epoch: z.string(),
        seq: z.number().int().nonnegative(),
        updatedAt: z.number().int().nonnegative(),
        duplicate: z.boolean().optional(),
      })
      .strict(),
    'operator',
  ),
  'canvas.close': method(
    z
      .object({
        sessionKey,
        boardId: z.string().max(256).optional(),
        clearNonPinned: z.boolean().optional(),
      })
      .strict(),
    z.object({ removed: z.array(z.string()) }).strict(),
    'operator',
  ),
  'canvas.asset.upload': method(
    z
      .object({
        sessionKey,
        name: z.string().min(1).max(256),
        mime: z.string().min(1).max(128),
        data: z.string().min(1).max(Math.ceil(CANVAS_ASSET_MAX_BYTES / 3) * 4),
      })
      .strict(),
    z
      .object({
        assetPath: z.string(),
        sha256: z.string(),
        size: z.number().int().nonnegative(),
        mime: z.string(),
      })
      .strict(),
    'operator',
  ),
  'canvas.asset.get': method(
    z.object({ sessionKey, path: z.string().min(1).max(4096) }).strict(),
    z.object({ mime: z.string(), data: z.string() }).strict(),
    'viewer',
  ),
  'canvas.ephemeral': method(
    CanvasEphemeralFrameSchema,
    z.object({ accepted: z.boolean() }).strict(),
    'operator',
  ),
  'canvas.capture.respond': method(
    z
      .object({
        requestId: z.string().min(1).max(128),
        mime: z.string().max(128).optional(),
        data: z.string().max(Math.ceil(CANVAS_ASSET_MAX_BYTES / 3) * 4).optional(),
      })
      .strict(),
    z.object({ accepted: z.boolean() }).strict(),
    'viewer',
  ),
  'link.configure': method(
    z
      .object({
        tier: z.number().int().min(0).max(3),
        rttMs: z.number().int().nonnegative().optional(),
        patchFlushMs: z.number().int().min(10).max(1000).optional(),
      })
      .strict(),
    z
      .object({
        tier: z.number().int().min(0).max(3),
        patchFlushMs: z.number().int().min(10).max(1000),
      })
      .strict(),
    'viewer',
  ),
  'transfer.uploadChunk': method(
    z
      .object({
        transferId: z.string().min(6).max(128),
        target: z.enum(['attachment', 'canvasAsset']),
        sessionKey: z.string().min(1).optional(),
        name: z.string().min(1).max(256),
        mime: z.string().min(1).max(128),
        totalBytes: z.number().int().positive().max(CANVAS_ASSET_MAX_BYTES),
        offset: z.number().int().nonnegative().max(CANVAS_ASSET_MAX_BYTES),
        data: z.string().max(Math.ceil(TRANSFER_CHUNK_MAX_BYTES / 3) * 4),
        final: z.boolean(),
        sha256: z.string().max(128).optional(),
      })
      .strict(),
    z
      .object({
        receivedBytes: z.number().int().nonnegative(),
        done: z.boolean(),
        path: z.string().optional(),
        sha256: z.string().optional(),
        mime: z.string().optional(),
      })
      .strict(),
    'operator',
  ),
  'transfer.downloadChunk': method(
    z
      .object({
        target: z.enum(['attachment', 'canvasAsset']),
        sessionKey: z.string().min(1).optional(),
        path: z.string().min(1).max(4096),
        offset: z.number().int().nonnegative(),
        maxBytes: z.number().int().positive().max(TRANSFER_CHUNK_MAX_BYTES),
      })
      .strict(),
    z
      .object({
        totalBytes: z.number().int().nonnegative(),
        offset: z.number().int().nonnegative(),
        data: z.string(),
        mime: z.string(),
        eof: z.boolean(),
      })
      .strict(),
    'viewer',
  ),
} as const

export type RemoteMethod = keyof typeof REMOTE_METHODS
export type MethodParams<M extends RemoteMethod> = z.infer<(typeof REMOTE_METHODS)[M]['params']>
export type MethodResult<M extends RemoteMethod> = z.infer<(typeof REMOTE_METHODS)[M]['result']>

export const isRemoteMethod = (m: string): m is RemoteMethod => Object.prototype.hasOwnProperty.call(REMOTE_METHODS, m)

/** Viewer < operator. */
export const roleAllows = (have: Role, need: Role): boolean => have === 'operator' || need === 'viewer'
