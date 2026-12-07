import { existsSync } from 'node:fs'
import { refreshAgentContext } from './session-context-refresh.js'
import type {
  AgentSession,
  AgentSessionEvent,
  AgentSessionRuntime,
  CreateAgentSessionRuntimeFactory,
  EventBus,
  ExtensionFactory,
  InlineExtension,
  ModelRuntime,
} from '@earendil-works/pi-coding-agent'
import type { AppEvent } from '@shared/app-events'
import { formatSessionModelKey, type SessionModelRef } from '@shared/worker-model'
import { createDesktopUIBridge, type DesktopUIBridge } from './desktop-ui-bridge.js'
import { createDesktopWidgetHost } from './desktop-widget-host.js'
import { createDesktopStatusBarHost } from './desktop-status-bar-host.js'
import { applySkillsOverride } from './skill-override.js'
import { decorateQuestionnaireTools } from './questionnaire-tool-decorator.js'
import {
  handleSessionEvent as dispatchSessionEvent,
  resetCompletionTurnTracking,
  resetSessionEventTracking,
} from './worker-session-events.js'
import { errorMessage } from '@shared/error-message'
import { removeWindowsReservedDeviceFiles } from '@shared/windows-reserved-files'
import { sendToMain } from './worker-transport.js'
import { translateEventPaths } from './worker-path-bridge.js'
import { prepareAdapterCatalog, installAdapterCatalog } from '../extension-compat/adapter-loader.js'
import { capabilitiesExtension } from './worker-capabilities.js'
import { createPurgeStreamWrapper, type PurgeModelLike, type PurgeStreamFn } from './worker-purge-stream.js'
import { modelRoutersExtension } from './worker-model-routers.js'
import { browserToolsExtension } from './worker-browser-tools.js'
import { canvasToolsExtension } from './worker-canvas-tools.js'
import { codemodeStatsExtension } from './worker-codemode-stats.js'
import { usageMetricsExtension } from './worker-usage-metrics.js'
import { loadLlamaBuiltinExtension } from './worker-llama-extension.js'



export type WorkerModelRuntime = Pick<
  ModelRuntime,
  'getModel' | 'getModels' | 'getAvailable' | 'getAvailableSnapshot' | 'hasConfiguredAuth' | 'refresh' | 'getProviderAuthStatus' | 'listCredentials' | 'streamSimple'
>

export type WorkerMutableState = {
  sdk: typeof import('@earendil-works/pi-coding-agent') | null
  activeSdkPath: string | null
  sharedEventBus: EventBus | null
  /** Canonical model/auth runtime owned by the current AgentSessionRuntime services. */
  modelRuntime: WorkerModelRuntime | null
  /** Live AgentSession (always mirrors runtime.session when runtime is set). */
  session: AgentSession | null
  /** Owns session replacement: new / switch / fork / clone. */
  runtime: AgentSessionRuntime | null
  uiBridge: DesktopUIBridge | null
  widgetHost: ReturnType<typeof createDesktopWidgetHost> | null
  statusBarHost: ReturnType<typeof createDesktopStatusBarHost> | null
  pendingAdapterCatalog: import('../extension-compat/adapter-schema').AdapterCatalog | null
  seq: number
  currentCwd: string
  currentSessionId: string
  currentRunId: string
  currentTurnId: string
  unsubscribe: (() => void) | null
  agentTurnActive: boolean
  promptPreflightActive: boolean
  /** Stop arrived while prompt() was still in preflight — there was no agent run to abort yet. */
  abortAfterPreflight: boolean
  /** Monotonic counter per top-level agent turn so deferred aborts never hit a newer turn. */
  turnSeq: number
  /** Turn seq explicitly targeted by an abort during preflight. */
  abortedTurnSeq: number
  /** True while handleAbort / abort-on-rewind is draining an in-flight turn. */
  abortingTurn: boolean
  /** Current top-level prompt promise (preflight + run + settle cleanup). */
  activeTurnPromise: Promise<void> | null
  /** Monotonic ticket for queued fresh prompts waiting on a settling/aborting turn. */
  promptTicket: number
  /** Highest ticket invalidated by abort / rewind before starting. */
  cancelledPromptTicket: number
  /** Count of fresh prompts waiting for previous turn to finish settling. */
  pendingFreshPrompts: number
  /** True while a user-initiated `/...` slash prompt is executing so idle command notifications reach the UI. */
  slashCommandActive: boolean
  promptSent: boolean
}

export const st: WorkerMutableState = {
  sdk: null,
  activeSdkPath: null,
  sharedEventBus: null,
  modelRuntime: null,
  session: null,
  runtime: null,
  uiBridge: null,
  widgetHost: null,
  statusBarHost: null,
  pendingAdapterCatalog: null,
  seq: 0,
  currentCwd: '',
  currentSessionId: '',
  currentRunId: '',
  currentTurnId: '',
  unsubscribe: null,
  agentTurnActive: false,
  promptPreflightActive: false,
  abortAfterPreflight: false,
  turnSeq: 0,
  abortedTurnSeq: 0,
  abortingTurn: false,
  activeTurnPromise: null,
  promptTicket: 0,
  cancelledPromptTicket: 0,
  pendingFreshPrompts: 0,
  slashCommandActive: false,
  promptSent: false,
}

function nextSeq(): number {
  return ++st.seq
}

export function beginRunIdentity(): void {
  st.currentRunId = `run-${nextSeq()}`
  st.currentTurnId = `turn-${nextSeq()}`
}

export function emit(event: AppEvent): void {
  sendToMain({ type: 'app-event', event: translateEventPaths(event) })
}

function now(): number {
  return Date.now()
}

export function currentSessionModelKey(): string | undefined {
  return st.session ? formatSessionModelKey(st.session.model as SessionModelRef) : undefined
}

export function baseEvent() {
  return {
    seq: nextSeq(),
    workspaceId: st.currentCwd,
    sessionId: st.currentSessionId,
    sessionFile: st.session?.sessionFile,
    runId: st.currentRunId,
    turnId: st.currentTurnId,
    timestamp: now(),
  }
}

export function isSessionBusy(): boolean {
  return !!(st.agentTurnActive || st.session?.isStreaming)
}

function detachSessionSubscription(): void {
  if (st.unsubscribe) {
    st.unsubscribe()
    st.unsubscribe = null
  }
}

const wrappedPurgeAgents = new WeakSet<object>()

function installPurgeStreamWrapper(session: AgentSession): void {
  const agent = (session as unknown as { agent?: { streamFunction?: PurgeStreamFn } }).agent
  if (!agent || typeof agent.streamFunction !== 'function' || wrappedPurgeAgents.has(agent)) return
  const baseFn = agent.streamFunction.bind(agent)
  agent.streamFunction = createPurgeStreamWrapper(baseFn, async (spec) => {
    const trimmed = spec.trim()
    if (!trimmed) return null
    const all = st.modelRuntime?.getModels?.() ?? []
    const slash = trimmed.indexOf('/')
    const matched =
      slash > 0
        ? all.find((m) => m.provider === trimmed.slice(0, slash) && m.id === trimmed.slice(slash + 1))
        : all.find((m) => m.id === trimmed)
    if (!matched) return null
    let apiKey: string | undefined
    try {
      const authRes = await (
        session.modelRuntime as unknown as {
          getAuth?: (m: unknown) => Promise<{ auth?: { apiKey?: string } } | null | undefined>
        }
      )?.getAuth?.(matched)
      apiKey = authRes?.auth?.apiKey
    } catch {
      /* fallback to caller auth */
    }
    return { model: matched as unknown as PurgeModelLike, ...(apiKey ? { apiKey } : {}) }
  })
  wrappedPurgeAgents.add(agent)
}

/** After Runtime replaces the AgentSession: resubscribe + rebind desktop extensions. */
export async function rebindAfterRuntimeReplace(session: AgentSession): Promise<void> {
  detachSessionSubscription()
  resetSessionEventTracking()
  resetCompletionTurnTracking()
  st.widgetHost?.dispose()
  st.widgetHost = null
  st.statusBarHost?.dispose()
  st.statusBarHost = null
  st.session = session
  installPurgeStreamWrapper(session)
  st.modelRuntime = st.runtime?.services.modelRuntime ?? session.modelRuntime ?? null
  st.currentSessionId = session.sessionId
  st.currentRunId = ''
  st.currentTurnId = ''
  st.agentTurnActive = false
  st.promptPreflightActive = false
  st.abortAfterPreflight = false
  st.abortedTurnSeq = 0
  st.abortingTurn = false
  st.activeTurnPromise = null
  st.pendingFreshPrompts = 0
  try {
    const cwd = session.sessionManager?.getCwd?.()
    if (typeof cwd === 'string' && cwd.length > 0) st.currentCwd = cwd
  } catch {
    /* ignore */
  }
  await removeWindowsReservedDeviceFiles(st.currentCwd).catch(() => {})
  await prepareAdapterCatalog(st.currentCwd, { refresh: true })
  await bindDesktopExtensions(session)
  st.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    handleSessionEvent(event)
  })
  emitSessionModelState()
}

/** Thinking levels the current model supports (empty when the SDK cannot tell). */
export function availableThinkingLevels(): string[] | undefined {
  try {
    const levels = st.session?.getAvailableThinkingLevels?.()
    return Array.isArray(levels) && levels.length > 0 ? levels.map(String) : undefined
  } catch {
    return undefined
  }
}

/** Push current session model to renderer; optionally include SDK model restore fallback. */
export function emitSessionModelState(opts?: { modelFallbackMessage?: string | null }): void {
  if (!st.session) return
  const modelStr = currentSessionModelKey()
  const fallback = String(opts?.modelFallbackMessage || '').trim()
  emit({
    ...baseEvent(),
    type: 'run',
    phase: 'state',
    model: modelStr,
    thinkingLevel: st.session.thinkingLevel,
    availableThinkingLevels: availableThinkingLevels(),
    ...(fallback ? { modelFallbackMessage: fallback } : {}),
  })
}

function noteModelFallbackFromRuntime(): void {
  const fallback = String(st.runtime?.modelFallbackMessage || '').trim()
  if (!fallback) return
  console.warn('[Worker] Model fallback:', fallback)
  emitSessionModelState({ modelFallbackMessage: fallback })
}

/**
 * The CLI loads codemode, tool_search and MCP as built-in extensions; SDK sessions only get them
 * when the host adds them. They read `defaultTools`, `codemode.*` and `mcp.json` themselves, so the
 * settings pages drive them. Older SDKs without the factories simply run without them.
 */
function piBuiltinExtensions(sdk: unknown): InlineExtension[] {
  const s = sdk as Record<string, (() => ExtensionFactory) | undefined>
  const out: InlineExtension[] = []
  for (const [name, key] of [
    ['codemode', 'createCodemodeExtension'],
    ['tool-search', 'createToolSearchExtension'],
    ['mcp', 'createMcpExtension'],
  ] as const) {
    const create = s[key]
    if (typeof create !== 'function') continue
    try {
      // replaceable: an installed extension that registers the same tool/command (e.g. pi-mcp-adapter
      // registering /mcp) replaces it, exactly like the CLI's built-ins.
      out.push({ name, builtin: true, replaceable: true, hidden: true, factory: create() } as InlineExtension)
    } catch (e) {
      console.warn(`[Worker] ${key} failed:`, errorMessage(e))
    }
  }
  return out
}

const modelSelectSyncExtension: InlineExtension = {
  name: 'pi-desktop-model-select-sync',
  hidden: true,
  factory: (pi) => {
    pi.on('model_select', () => {
      emitSessionModelState()
    })
  },
}

function buildRuntimeFactory(): CreateAgentSessionRuntimeFactory {
  const sdk = st.sdk!
  return async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    await removeWindowsReservedDeviceFiles(cwd).catch(() => {})
    await prepareAdapterCatalog(cwd, { refresh: true })
    const llama = await loadLlamaBuiltinExtension(st.activeSdkPath)
    const llamaExt = llama ? [llama as InlineExtension] : []
    const services = await sdk.createAgentSessionServices({
      cwd,
      agentDir,
      resourceLoaderOptions: {
        eventBus: st.sharedEventBus!,
        extensionFactories: [...piBuiltinExtensions(sdk), ...llamaExt, modelSelectSyncExtension, codemodeStatsExtension, capabilitiesExtension, browserToolsExtension, canvasToolsExtension, modelRoutersExtension(agentDir), usageMetricsExtension],
        extensionsOverride: (result) => decorateQuestionnaireTools(result, cwd, () => st.uiBridge),
        skillsOverride: applySkillsOverride as never,
      },
    })
    const created = await sdk.createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
    })
    return {
      ...created,
      services,
      diagnostics: services.diagnostics ?? [],
    }
  }
}

function wireRuntimeCallbacks(runtime: AgentSessionRuntime): void {
  runtime.setBeforeSessionInvalidate(() => {
    detachSessionSubscription()
    st.session = null
    st.modelRuntime = null
    st.agentTurnActive = false
    st.promptPreflightActive = false
    st.abortAfterPreflight = false
    st.abortedTurnSeq = 0
    st.abortingTurn = false
    st.activeTurnPromise = null
    st.pendingFreshPrompts = 0
  })
  runtime.setRebindSession(async (session) => {
    await rebindAfterRuntimeReplace(session)
  })
}

async function disposeRuntimeOrSession(): Promise<void> {
  detachSessionSubscription()
  st.widgetHost?.dispose()
  st.widgetHost = null
  st.statusBarHost?.dispose()
  st.statusBarHost = null
  st.agentTurnActive = false
  st.promptPreflightActive = false
  st.abortAfterPreflight = false
  st.abortedTurnSeq = 0
  st.abortingTurn = false
  st.activeTurnPromise = null
  st.pendingFreshPrompts = 0
  if (st.runtime) {
    try {
      st.runtime.setRebindSession(undefined)
      st.runtime.setBeforeSessionInvalidate(undefined)
      await st.runtime.dispose()
    } catch (e) {
      console.warn('[Worker] runtime.dispose failed:', errorMessage(e))
      try {
        st.session?.dispose()
      } catch {
        /* ignore */
      }
    }
    st.runtime = null
    st.modelRuntime = null
    st.session = null
    return
  }
  if (st.session) {
    try {
      st.session.dispose()
    } catch {
      /* ignore */
    }
    st.session = null
  }
  st.modelRuntime = null
}

export function applyPendingAdapterCatalog(): void {
  if (!st.pendingAdapterCatalog || isSessionBusy()) return
  installAdapterCatalog(st.currentCwd, st.pendingAdapterCatalog)
  st.pendingAdapterCatalog = null
  st.statusBarHost?.resyncCatalog()
}

export async function initSession(
  cwd: string,
  initialSessionFile?: string | null,
  initialLeafOverride?: string | null,
): Promise<void> {
  st.promptSent = false
  await disposeRuntimeOrSession()

  st.currentCwd = cwd
  const sdk = st.sdk!
  const agentDir = sdk.getAgentDir()
  let sm: ReturnType<typeof sdk.SessionManager.create>
  let openedExisting = false
  if (initialSessionFile && existsSync(initialSessionFile)) {
    sm = sdk.SessionManager.open(initialSessionFile)
    if (initialLeafOverride === null) {
      sm.resetLeaf?.()
    } else if (typeof initialLeafOverride === 'string' && initialLeafOverride.length > 0) {
      try {
        sm.branch(initialLeafOverride)
      } catch (e) {
        console.warn('[Worker] initSession branch override failed:', e)
      }
    }
    openedExisting = true
  } else {
    sm = sdk.SessionManager.create(cwd)
  }
  const createRuntime = buildRuntimeFactory()
  const runtime = await sdk.createAgentSessionRuntime(createRuntime, {
    cwd: (openedExisting ? sm.getCwd?.() : null) || cwd,
    agentDir,
    sessionManager: sm,
  })
  st.runtime = runtime
  wireRuntimeCallbacks(runtime)
  await rebindAfterRuntimeReplace(runtime.session)
  if (openedExisting) st.promptSent = true
  noteModelFallbackFromRuntime()
}

/**
 * Switch live runtime to an existing session file (or apply leaf tip if already bound).
 */
export async function switchOrLoadSession(
  sessionFile: string,
  leafOverride?: string | null,
): Promise<void> {
  const sdk = st.sdk!
  if (!st.runtime || !st.promptSent) {
    // Initial binding opens the file directly; the blank startup session has no switch to guard.
    await disposeRuntimeOrSession()
    const agentDir = sdk.getAgentDir()
    const sm = sdk.SessionManager.open(sessionFile)
    if (leafOverride === null) sm.resetLeaf?.()
    else if (typeof leafOverride === 'string' && leafOverride.length > 0) {
      try {
        sm.branch(leafOverride)
      } catch (e) {
        console.warn('[Worker] loadSession branch override failed:', e)
      }
    }
    const createRuntime = buildRuntimeFactory()
    const runtime = await sdk.createAgentSessionRuntime(createRuntime, {
      cwd: sm.getCwd?.() || st.currentCwd || process.cwd(),
      agentDir,
      sessionManager: sm,
    })
    st.runtime = runtime
    wireRuntimeCallbacks(runtime)
    await rebindAfterRuntimeReplace(runtime.session)
    noteModelFallbackFromRuntime()
    return
  }

  const result = await st.runtime.switchSession(sessionFile)
  if (result.cancelled) {
    throw new Error('SESSION_SWITCH_CANCELLED')
  }
  // rebindSession already ran; apply leaf tip if requested
  if (leafOverride !== undefined && st.session) {
    try {
      const sm = st.session.sessionManager
      if (leafOverride === null) sm.resetLeaf?.()
      else if (leafOverride.length > 0) sm.branch(leafOverride)
      const ctx = sm.buildSessionContext?.()
      if (ctx?.messages) refreshAgentContext(st.session as never, ctx.messages)
    } catch (e) {
      console.warn('[Worker] leaf override after switchSession failed:', e)
    }
  }
  noteModelFallbackFromRuntime()
}

export async function runtimeNewSession(): Promise<{ cancelled: boolean }> {
  if (!st.runtime) {
    await initSession(st.currentCwd || process.cwd())
    return { cancelled: false }
  }
  const result = await st.runtime.newSession()
  return { cancelled: result.cancelled }
}

/**
 * TUI /fork: position defaults to "before" (user message text → selectedText).
 * TUI /clone: fork(leafId, { position: "at" }) with empty editor.
 */
export async function runtimeFork(
  entryId: string,
  options?: { position?: 'before' | 'at' },
): Promise<{ cancelled: boolean; selectedText?: string }> {
  if (!st.runtime) throw new Error('No runtime')
  return st.runtime.fork(entryId, { position: options?.position ?? 'before' })
}

function buildCommandContextActions(sess: AgentSession) {
  return {
    waitForIdle: () => sess.waitForIdle(),
    // Extension session replacement deferred (PRD: extension parity out of scope).
    newSession: async () => ({ cancelled: true }),
    fork: async () => ({ cancelled: true }),
    navigateTree: async (
      targetId: string,
      options?: {
        summarize?: boolean
        customInstructions?: string
        replaceInstructions?: boolean
        label?: string
      },
    ) => {
      const result = await sess.navigateTree(targetId, {
        summarize: options?.summarize ?? false,
        customInstructions: options?.customInstructions,
        replaceInstructions: options?.replaceInstructions,
        label: options?.label,
      })
      return { cancelled: result.cancelled }
    },
    switchSession: async () => ({ cancelled: true }),
    reload: async () => {
      await prepareAdapterCatalog(st.currentCwd, { refresh: true })
      await sess.reload()
    },
  }
}

function workerTraceOn(): boolean {
  return (
    process.env.PI_AUDIO_TRACE === '1' ||
    process.env.PI_AUDIO_TRACE === 'true' ||
    process.env.PI_ALERT_TRACE === '1'
  )
}

function traceWorkerUi(
  req: import('./desktop-ui-bridge.js').ExtensionUIRequest,
  forwarded: boolean,
): void {
  if (!workerTraceOn()) return
  const detail =
    req.method === 'notify'
      ? { method: 'notify', notifyType: req.notifyType, msg: String(req.message || '').slice(0, 100) }
      : { method: req.method, kind: (req as { kind?: string }).kind }
  console.log('[audio-trace] worker.postExtensionUi', {
    forwarded,
    agentTurnActive: st.agentTurnActive,
    ...detail,
  })
}

function postExtensionUiToDesktop(req: import('./desktop-ui-bridge.js').ExtensionUIRequest): void {
  if (req.method === 'notify') {
    if (!st.agentTurnActive && !st.slashCommandActive) {
      if (req.notifyType === 'error') {
        traceWorkerUi(req, true)
        sendToMain({ type: 'extension-ui-request', request: req })
      } else {
        traceWorkerUi(req, false)
      }
      return
    }
    if (st.slashCommandActive && !st.agentTurnActive) {
      const tagged = { ...req, slashDispatched: true }
      traceWorkerUi(tagged, true)
      sendToMain({ type: 'extension-ui-request', request: tagged })
      return
    }
  }
  traceWorkerUi(req, true)
  sendToMain({ type: 'extension-ui-request', request: req })
}

function postExtensionUiDismiss(id: string, reason: 'timeout' | 'abort'): void {
  sendToMain({ type: 'extension-ui-dismiss', id, reason })
}

export async function bindDesktopExtensions(sess: AgentSession): Promise<void> {
  if (!st.uiBridge) {
    st.uiBridge = createDesktopUIBridge(
      st.sharedEventBus!,
      postExtensionUiToDesktop,
      postExtensionUiDismiss,
    )
  }
  // The host must exist before binding: bindExtensions fires session_start, where extensions
  // register their widgets (often once, refreshing them later only via requestRender).
  st.widgetHost?.dispose()
  st.widgetHost = createDesktopWidgetHost({
    emit,
    baseEvent,
    projectDir: st.currentCwd,
    theme: (st.uiBridge.uiContext as { theme?: unknown }).theme ?? {},
  })
  st.statusBarHost?.dispose()
  st.statusBarHost = createDesktopStatusBarHost({
    emit,
    baseEvent,
    getSession: () => st.session,
    projectDir: st.currentCwd,
  })
  st.uiBridge.attachWidgetHost(st.widgetHost)
  st.uiBridge.setStatusListener?.((key, text) => st.statusBarHost?.setStatus(key, text))
  await sess.bindExtensions({
    uiContext: st.uiBridge.uiContext as never,
    mode: 'rpc',
    commandContextActions: buildCommandContextActions(sess),
  })
  try {
    const entries = sess.sessionManager?.getBranch?.() ?? sess.messages ?? []
    const entryList = Array.isArray(entries) ? entries : []
    st.widgetHost.reconstructFromBranch(entryList)
    await st.statusBarHost.reconstructFromBranch(
      entryList,
      sess.sessionManager?.getSessionFile?.() ?? undefined,
    )
  } catch {
    /* history reconstruction is best-effort */
  }
}

function sessionEventDeps() {
  return {
    baseEvent,
    emit,
    getSession: () => st.session,
    getSessionModelKey: currentSessionModelKey,
    getUiBridge: () => st.uiBridge,
    captureAdapterTool: (toolName: string, payload: unknown) => {
      st.widgetHost?.captureTool(toolName, payload)
      st.statusBarHost?.captureTool(toolName, payload)
    },
    captureAdapterCustomMessage: (msg: unknown) => {
      st.statusBarHost?.captureCustomMessage(msg)
    },
    isAgentTurnActive: () => st.agentTurnActive,
    setAgentTurnActive: (v: boolean) => {
      st.agentTurnActive = v
      if (!v) st.abortingTurn = false
    },
    setPromptPreflightActive: (value: boolean) => {
      st.promptPreflightActive = value
    },
    setCurrentRunId: (id: string) => {
      st.currentRunId = id
    },
    setCurrentTurnId: (id: string) => {
      st.currentTurnId = id
    },
    nextSeq,
  }
}

export function handleSessionEvent(event: AgentSessionEvent): void {
  if (
    event.type === 'agent_start' &&
    st.abortAfterPreflight &&
    (!st.abortedTurnSeq || st.abortedTurnSeq === st.turnSeq)
  ) {
    // The run the user already stopped has just begun: abort it now instead of letting it stream.
    st.abortAfterPreflight = false
    st.abortedTurnSeq = 0
    const session = st.session
    if (session) {
      queueMicrotask(() => {
        session.abort().catch((e: unknown) => console.error('[Worker] deferred abort failed:', e))
      })
    }
  }
  dispatchSessionEvent(event, sessionEventDeps())
  applyPendingAdapterCatalog()
}

export async function listSessions(cwd: string): Promise<unknown[]> {
  if (!st.sdk) return []
  try {
    return await st.sdk.SessionManager.list(cwd)
  } catch (e) {
    console.error('[Worker] listSessions failed:', e)
    return []
  }
}
