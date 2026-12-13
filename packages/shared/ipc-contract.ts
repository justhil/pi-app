// IPC Contract - Complete typed method signatures for Renderer/Main/Worker

import type { AppEvent } from './app-events'
import type { CompatibilityLevel } from './extension-types'
import type { ModelAuthProjection } from './model-auth-projection'
import type { AdapterCatalog } from '../../src/extension-compat/adapter-schema'
import type { SessionContextPreview } from './session-context-preview'
import type {
  UsageLogPage,
  UsageLogQuery,
  UsageRequestDetail,
  UsageSummary,
} from './usage-summary'
import type { CustomTheme, ThemeWindowMaterial } from './custom-theme'
import type { CssSnippetItem, CssSnippetValues, SavedThemePack } from './theme-pack'
import type { UpstreamCatalogSnapshot } from './models-dev-catalog'

// ── Workspace ──
export interface WorkspaceOpenRequest { path?: string; awaitWorker?: boolean }
export interface WorkspaceEnsureWorkerRequest { path: string }
export interface WorkspaceEnsureWorkerResponse { ok: boolean; workspaceId: string; sessionId?: string; model?: string; error?: string }
export interface WorkspaceOpenResponse { workspaceId: string; path: string; name: string }
export interface WorkspaceSwitchRequest { workspaceId: string }
export interface WorkspaceSwitchResponse { workspaceId: string; path: string; name: string }
export interface WorkspaceFsSearchRequest {
  workspaceRoot: string
  query: string
  maxResults?: number
}
export interface WorkspaceFsSearchEntry {
  path: string
  name: string
  isDirectory: boolean
}
export interface WorkspaceFsSearchResponse {
  ok: boolean
  entries: WorkspaceFsSearchEntry[]
  error?: 'missing_root' | 'outside_workspace' | 'fd_unavailable' | 'search_failed'
}

// ── Session ──
export interface SessionInfo {
  sessionId: string
  parentSessionFile?: string
  /** Source session this one was forked/cloned from (listed flat, not nested). */
  forkedFromSessionFile?: string
  workspaceId: string
  title: string
  createdAt: number
  updatedAt: number
  modelId: string
  status: 'idle' | 'busy' | 'error'
}
export interface SessionListRequest { workspaceId?: string }
export interface SessionListResponse { sessions: SessionInfo[] }
export interface SessionOpenRequest { sessionId: string; sessionFile?: string }
export interface SessionOpenResponse { session: SessionInfo }
export interface SessionNewRequest { workspaceId: string; title?: string; modelId?: string }
export interface SessionNewResponse { session: SessionInfo }
export interface SessionForkRequest {
  sessionId?: string
  sessionFile: string
  entryId?: string
  /** @deprecated use entryId */
  fromMessageId?: string
  title?: string
  position?: 'before' | 'at'
  workspaceId?: string
}
export interface SessionForkResponse {
  cancelled?: boolean
  error?: string
  editorText?: string
  sessionId?: string
  sessionFile?: string
  workspaceId?: string
  session: SessionInfo & { sessionFile?: string; error?: string }
}
export interface SessionCloneRequest {
  sessionId?: string
  sessionFile: string
  title?: string
  workspaceId?: string
}
export interface SessionCloneResponse {
  cancelled?: boolean
  error?: string
  sessionId?: string
  sessionFile?: string
  workspaceId?: string
  session: SessionInfo & { sessionFile?: string; error?: string }
}
export interface SessionForkCandidatesRequest { sessionFile: string }
export interface SessionForkCandidatesResponse {
  messages: Array<{ entryId: string; text: string }>
  error?: string
}
export interface SessionRenameRequest { sessionId: string; title: string }
export interface SessionRenameResponse { session: SessionInfo }
export interface SessionCompactRequest {
  sessionId: string
  sessionFile: string
  workspaceId?: string
  customInstructions?: string
}
export interface SessionCompactResponse { sessionId: string; compacted: boolean; tokensSaved: number; error?: string }
export interface SessionExportRequest { sessionId: string; format: 'json' | 'markdown' | 'html' }
export interface SessionExportResponse { content: string; format: string; filename: string }
export interface ContextPreviewRequest { sessionFile: string; workspaceId: string }
export interface ContextPreviewResponse { preview: SessionContextPreview | null }

// ── Prompt ──
export interface PromptSendRequest { sessionId: string; text: string }
export interface PromptSendResponse { messageId: string }
export interface PromptSteerRequest { sessionId: string; text: string }
export interface PromptSteerResponse { steered: boolean }
export interface PromptFollowUpRequest { sessionId: string; text: string }
export interface PromptFollowUpResponse { messageId: string }
export interface PromptAbortRequest { sessionId: string; sessionFile: string }
export interface PromptAbortResponse { aborted: boolean; ignored?: boolean; reason?: string; noWorker?: boolean }

// ── Model ──
export interface ModelInfo {
  id: string
  name: string
  provider: string
  providerName?: string
  api?: string
  contextWindow: number
  maxOutput: number
  available: boolean
  managedBy?: 'active-sdk'
  auth?: ModelAuthProjection
}
export interface ModelListRequest {
  workspaceId?: string
  /** catalog=active Pi SDK 完整目录（默认模型等）；available=已配置鉴权（Composer）；settings=无网络完整目录及脱敏鉴权状态 */
  scope?: 'catalog' | 'available' | 'settings'
}
export interface ModelListResponse { models: ModelInfo[] }
export interface ModelSetRequest {
  sessionId: string
  sessionFile?: string
  provider?: string
  modelId: string
}
export interface ModelSetResponse { modelId: string }
export interface ModelCycleRequest { sessionId: string; direction?: 'next' | 'prev' }
export interface ModelCycleResponse { modelId: string; thinkingLevel: string }

export type PiModelsApiType = string

export interface PiModelsModelConfig {
  id: string
  name?: string
  api?: string
  reasoning?: boolean
  input?: ('text' | 'image')[]
  contextWindow?: number
  maxTokens?: number
  thinkingLevelMap?: Record<string, string | null>
  baseUrl?: string
  headers?: Record<string, unknown>
  cost?: Record<string, unknown>
  compat?: Record<string, unknown>
  [key: string]: unknown
}

export interface PiModelsProviderConfig {
  name?: string
  baseUrl?: string
  api?: PiModelsApiType
  apiKey?: string
  authHeader?: boolean
  headers?: Record<string, unknown>
  compat?: Record<string, unknown>
  oauth?: string
  models?: PiModelsModelConfig[]
  modelOverrides?: Record<string, unknown>
  [key: string]: unknown
}

export interface PiModelsConfigPayload {
  providers: Record<string, PiModelsProviderConfig>
  [key: string]: unknown
}

export interface PiModelsGetRequest {}
export interface PiModelsGetResponse {
  path: string
  config: PiModelsConfigPayload
  parseError?: string
  schemaError?: string
  warnings?: string[]
}

export interface PiModelsSetRequest { config: PiModelsConfigPayload }
export interface PiModelsSetResponse { ok: boolean; path: string; error?: string }

export interface PiModelsFetchRequest {
  baseUrl: string
  apiKey?: string
  authHeader?: boolean
}
export interface PiModelsFetchResponse {
  ok: boolean
  ids?: string[]
  error?: string
}

// ── ThinkingLevel ──
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export interface ThinkingLevelSetRequest {
  sessionId: string
  sessionFile?: string
  level: ThinkingLevel
}
export interface ThinkingLevelSetResponse { level: string }

// ── Commands ──
export interface CommandInfo {
  id: string
  name: string
  description: string
  category: 'skill' | 'prompt' | 'extension' | 'builtin'
}
export interface CommandsListRequest { sessionId?: string }
export interface CommandsListResponse { commands: CommandInfo[] }

// ── Review ──
export interface ReviewGetDiffRequest {
  sessionId: string
  scope: 'turn' | 'session' | 'git'
  turnId?: string
  cwd?: string
}
export interface ReviewGitDiffPayload {
  raw: string
  stagedRaw?: string
  status: string
  scope: string
  branch?: string
  log?: string
  isRepo?: boolean
  message?: string
}
export interface ReviewGetDiffResponse { diff: ReviewGitDiffPayload }

export interface ReviewStageHunksRequest {
  cwd: string
  files: { path: string; hunkPatches: string[] }[]
}
export interface ReviewStageHunksResponse { ok: boolean; error?: string }


// ── Extensions ──
export interface ExtensionInfo {
  id: string
  name: string
  version?: string
  description?: string
  enabled: boolean
  compatibility: CompatibilityLevel
  source: 'global' | 'project' | 'package'
  packageName?: string
  piScope?: 'user' | 'project'
  adapterId?: string
  tuiOnly?: boolean
  registeredTools: string[]
  registeredCommands: string[]
  loadError?: string
  capabilitySource?: 'static' | 'runtime'
  runtimeLoaded?: boolean
  piSync?: boolean
  piEnabled?: boolean
  inSettingsPackages?: boolean
  workerLoadHint?: string
}
export interface ExtensionsListRequest { workspaceId?: string }
export interface ExtensionsListResponse { extensions: ExtensionInfo[] }
export interface ExtensionsSetEnabledRequest {
  extensionId: string
  enabled: boolean
  workspaceId?: string
  source?: ExtensionInfo['source']
}
export interface ExtensionsSetEnabledResponse { ok: boolean; extensionId: string; enabled: boolean; error?: string; needsWorkerReload?: boolean }

// ── Registry ──
export interface RegistryRefreshRequest { force?: boolean }
export interface RegistryRefreshResponse { refreshed: boolean; count: number; version?: string }

// ── Settings ──
export interface SettingsGetRequest { key?: string }
export interface SettingsGetResponse { settings: Record<string, unknown> }
export interface SettingsSetRequest { key: string; value: unknown }
export interface SettingsSetResponse { key: string; value: unknown }

// ── App update (GitHub Releases) ──
export interface AppCheckUpdateRequest {}
export type AppCheckUpdateResponse = import('./app-update').AppUpdateCheckResult
export interface AppOpenReleaseRequest { url?: string }
export interface AppOpenReleaseResponse { ok: boolean }
export interface AppGetPendingUpdateRequest {}
export interface AppGetPendingUpdateResponse {
  update: import('./app-update').AppUpdateAvailableInfo | null
}
export interface AppDismissUpdatePromptRequest {}
export interface AppDismissUpdatePromptResponse { ok: boolean }
export interface AppIgnoreUpdateVersionRequest { version: string }
export interface AppIgnoreUpdateVersionResponse { ok: boolean }
export interface AppDownloadUpdateRequest {
  url: string
  fileName?: string
}
export interface AppDownloadUpdateResponse {
  ok: boolean
  path?: string
  error?: string
}

// ── Google AI Ultra plan (upstream PR #12614 on-demand extension) ──
export type GoogleAiPlanLoginPhase =
  | 'idle'
  | 'awaiting_callback'
  | 'exchanging'
  | 'succeeded'
  | 'failed'

export interface GoogleAiPlanLoginSnapshot {
  active: boolean
  phase: GoogleAiPlanLoginPhase
  authUrl?: string
  redirectUri?: string
  error?: string
  startedAt?: number
}

export interface GoogleAiPlanStatus {
  prNumber: number
  prUrl: string
  wslUnsupported: boolean
  builtinInSdk: boolean
  autoRemovedForBuiltinSdk: boolean
  installed: boolean
  managedByApp: boolean
  extensionDir: string
  installedSha: string | null
  fetchedAt: number | null
  signedIn: boolean
  expiresAt: number | null
  models: Array<{ id: string; name: string }>
  login: GoogleAiPlanLoginSnapshot
}

export interface GoogleAiPlanActionResponse {
  ok: boolean
  status: GoogleAiPlanStatus
  error?: string
}

/** What a sync would install: the PR head commit, shown to the user before any code is downloaded. */
export interface GoogleAiPlanUpstreamPreview {
  repo: string
  /** Full commit id; null when it cannot be pinned (then nothing can be installed). */
  sha: string | null
  prState?: string
  prMerged?: boolean
}

export interface GoogleAiPlanSyncPreviewResponse extends GoogleAiPlanActionResponse {
  upstream: GoogleAiPlanUpstreamPreview | null
}

// ── Events ──
export interface EventsSubscribeRequest { channels?: string[] }
export interface EventsSubscribeResponse { subscriptionId: string }

// ── IPC Method Map ──
export interface IpcMethodMap {
  'adapters.json.catalog': {
    request: { workspaceId?: string; refresh?: boolean; knownRevision?: string }
    response: AdapterCatalog | { unchanged: true; revision: string }
  }
  'adapters.catalog': { request: { workspaceId?: string; refresh?: boolean }; response: { adapters: Array<{ id: string; pluginId: string; displayName: string; adapterJson?: AdapterCatalog['adapters'][number] }>; errors?: AdapterCatalog['errors'] } }
  'adapter.config.get': { request: { adapterId: string; workspaceId?: string }; response: { view: Record<string, unknown> } }
  'adapter.config.set': { request: { adapterId: string; workspaceId?: string; patch: Record<string, unknown> }; response: { view: Record<string, unknown> } }
  'adapter.action.run': { request: { adapterId: string; actionId: string; workspaceId?: string }; response: { ok: boolean; lines?: string[]; error?: string } }
  'adapter.field.options': { request: { adapterId: string; fieldKey: string; workspaceId?: string }; response: { options: string[]; error?: string } }
  'adapter.sidePanel.getState': { request: { adapterId: string; workspaceId: string }; response: { ok: boolean; state?: unknown; error?: string } }
  'workspace.open': { request: WorkspaceOpenRequest; response: WorkspaceOpenResponse }
  'workspace.ensureWorker': { request: WorkspaceEnsureWorkerRequest; response: WorkspaceEnsureWorkerResponse }
  'workspace.switch': { request: WorkspaceSwitchRequest; response: WorkspaceSwitchResponse }
  'workspace.fs.search': { request: WorkspaceFsSearchRequest; response: WorkspaceFsSearchResponse }
  'session.list': { request: SessionListRequest; response: SessionListResponse }
  'session.open': { request: SessionOpenRequest; response: SessionOpenResponse }
  'session.new': { request: SessionNewRequest; response: SessionNewResponse }
  'session.fork': { request: SessionForkRequest; response: SessionForkResponse }
  'session.forkCandidates': { request: SessionForkCandidatesRequest; response: SessionForkCandidatesResponse }
  'session.clone': { request: SessionCloneRequest; response: SessionCloneResponse }
  'session.rename': { request: SessionRenameRequest; response: SessionRenameResponse }
  'session.compact': { request: SessionCompactRequest; response: SessionCompactResponse }
  'session.export': { request: SessionExportRequest; response: SessionExportResponse }
  'context.preview': { request: ContextPreviewRequest; response: ContextPreviewResponse }
  'prompt.send': { request: PromptSendRequest; response: PromptSendResponse }
  'prompt.steer': { request: PromptSteerRequest; response: PromptSteerResponse }
  'prompt.followUp': { request: PromptFollowUpRequest; response: PromptFollowUpResponse }
  'prompt.abort': { request: PromptAbortRequest; response: PromptAbortResponse }
  'model.list': { request: ModelListRequest; response: ModelListResponse }
  'model.set': { request: ModelSetRequest; response: ModelSetResponse }
  'model.cycle': { request: ModelCycleRequest; response: ModelCycleResponse }
  'pi.models.get': { request: PiModelsGetRequest; response: PiModelsGetResponse }
  'pi.models.set': { request: PiModelsSetRequest; response: PiModelsSetResponse }
  'pi.models.fetch': { request: PiModelsFetchRequest; response: PiModelsFetchResponse }
  'pi.models.catalog': { request: { force?: boolean }; response: UpstreamCatalogSnapshot }
  'googleAiPlan.status': { request: Record<string, never>; response: GoogleAiPlanStatus }
  'googleAiPlan.previewSync': { request: Record<string, never>; response: GoogleAiPlanSyncPreviewResponse }
  'googleAiPlan.syncExtension': { request: { sha: string }; response: GoogleAiPlanActionResponse }
  'googleAiPlan.removeExtension': { request: Record<string, never>; response: GoogleAiPlanActionResponse }
  'googleAiPlan.loginStart': { request: Record<string, never>; response: GoogleAiPlanActionResponse }
  'googleAiPlan.loginSubmitUrl': { request: { callbackUrl: string }; response: GoogleAiPlanActionResponse }
  'googleAiPlan.loginCancel': { request: Record<string, never>; response: GoogleAiPlanActionResponse }
  'googleAiPlan.logout': { request: Record<string, never>; response: GoogleAiPlanActionResponse }
  'thinkingLevel.set': { request: ThinkingLevelSetRequest; response: ThinkingLevelSetResponse }
  'commands.list': { request: CommandsListRequest; response: CommandsListResponse }
  'review.getDiff': { request: ReviewGetDiffRequest; response: ReviewGetDiffResponse }
  'review.stageHunks': { request: ReviewStageHunksRequest; response: ReviewStageHunksResponse }
  'review.unstageHunks': { request: ReviewStageHunksRequest; response: ReviewStageHunksResponse }
  'extensions.list': { request: ExtensionsListRequest; response: ExtensionsListResponse }
  'extensions.setEnabled': { request: ExtensionsSetEnabledRequest; response: ExtensionsSetEnabledResponse }
  'extensions.install': {
    request: { adapterId: string; scope?: 'global' | 'project'; workspaceId?: string }
    response: { ok: boolean; source?: string; error?: string }
  }
  'registry.refresh': { request: RegistryRefreshRequest; response: RegistryRefreshResponse }
  'settings.get': { request: SettingsGetRequest; response: SettingsGetResponse }
  'settings.set': { request: SettingsSetRequest; response: SettingsSetResponse }
  'app.checkUpdate': { request: AppCheckUpdateRequest; response: AppCheckUpdateResponse }
  'app.getPendingUpdate': {
    request: AppGetPendingUpdateRequest
    response: AppGetPendingUpdateResponse
  }
  'app.dismissUpdatePrompt': {
    request: AppDismissUpdatePromptRequest
    response: AppDismissUpdatePromptResponse
  }
  'app.openRelease': { request: AppOpenReleaseRequest; response: AppOpenReleaseResponse }
  'app.ignoreUpdateVersion': {
    request: AppIgnoreUpdateVersionRequest
    response: AppIgnoreUpdateVersionResponse
  }
  'app.downloadUpdate': {
    request: AppDownloadUpdateRequest
    response: AppDownloadUpdateResponse
  }
  'usage.summary': {
    request: { days?: number }
    response: UsageSummary
  }
  'usage.logs': {
    request: UsageLogQuery
    response: UsageLogPage
  }
  'usage.requestDetail': {
    request: { sessionFile: string; entryId: string }
    response: UsageRequestDetail
  }
  'themeLibrary.list': {
    request: Record<string, never>
    response: { items: SavedThemePack[] }
  }
  'themeLibrary.save': {
    request: { id?: string; name: string; theme: CustomTheme; customCss?: string }
    response: { item: SavedThemePack }
  }
  'themeLibrary.delete': {
    request: { id: string }
    response: { ok: boolean }
  }
  'themeLibrary.importFile': {
    request: Record<string, never>
    response: { ok: boolean; item?: SavedThemePack; error?: string }
  }
  'themeLibrary.exportFile': {
    request: { name: string; theme: CustomTheme; customCss?: string }
    response: { ok: boolean; error?: string }
  }
  'snippets.list': {
    request: Record<string, never>
    response: { items: CssSnippetItem[] }
  }
  'snippets.save': {
    request: { id?: string; name: string; css: string; enabled?: boolean }
    response: { item: CssSnippetItem }
  }
  'snippets.patch': {
    request: { id: string; enabled?: boolean; values?: CssSnippetValues; css?: string; name?: string }
    response: { item: CssSnippetItem | null }
  }
  'snippets.delete': {
    request: { id: string }
    response: { ok: boolean }
  }
  'window.setMaterial': {
    request: { material: ThemeWindowMaterial }
    response: { ok: boolean; applied: boolean; effective: ThemeWindowMaterial }
  }
  'events.subscribe': { request: EventsSubscribeRequest; response: EventsSubscribeResponse; stream: AppEvent }
}

// ── Type helpers ──
export type IpcMethodName = keyof IpcMethodMap
export type IpcRequest<M extends IpcMethodName> = IpcMethodMap[M]['request']
export type IpcResponse<M extends IpcMethodName> = IpcMethodMap[M]['response']

export function ipcChannel<M extends IpcMethodName>(method: M): string {
  return `ipc:${method}`
}

export interface IpcInvoker {
  invoke<M extends IpcMethodName>(method: M, request: IpcRequest<M>): Promise<IpcResponse<M>>
}

export interface IpcHandler<M extends IpcMethodName> {
  (request: IpcRequest<M>): Promise<IpcResponse<M>>
}

export const EVENTS_CHANNEL = 'ipc:events'
