import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { AppEvent, CompletionEvent } from '@shared/app-events'
import { sanitizeCompletionPreview, COMPLETION_BODY_MAX, COMPLETION_TITLE_MAX } from '@shared/completion-preview'
import { assistantStreamDeltaFromMessageUpdate } from '@shared/pi-message-update'
import { takeStreamUpdate } from '@shared/stream-merge'
import {
  customMessageDisplayText,
  extractTextFromPiMessage,
  normalizeUserMessageDisplayText,
  piUsageTotals,
  type PiCompactionEndResult,
  type PiSessionMessage,
} from '@shared/worker-message'
import { resolveInteractByTool } from '../extension-compat/adapter-loader.js'
import { backgroundExitMessageTypes } from '../extension-compat/status-bar-adapters.js'
import { extractJsonPath, extractStatusFromOutput } from '../extension-compat/json-path.js'
import {
  computeMutateCallDiffStats,
  extractCodemodeArgField,
  parseCodemodeCalls,
} from '@shared/tool-call-detail'
import { enrichToolChildSessionFiles } from '../extension-compat/tool-child-session.js'
import type { DesktopUIBridge } from './desktop-ui-bridge.js'
import { lastAssistantFromMessages } from './session-event-helpers.js'
import { sendToMain } from './worker-transport.js'

export type SessionEventDeps = {
  baseEvent: () => Record<string, unknown>
  emit: (event: AppEvent) => void
  getSession: () => AgentSession | null
  getSessionModelKey: () => string | undefined
  getUiBridge: () => DesktopUIBridge | null
  captureAdapterTool?: (toolName: string, payload: unknown) => void
  captureAdapterCustomMessage?: (msg: unknown) => void
  isAgentTurnActive: () => boolean
  setAgentTurnActive: (v: boolean) => void
  setPromptPreflightActive: (value: boolean) => void
  setCurrentRunId: (id: string) => void
  setCurrentTurnId: (id: string) => void
  nextSeq: () => number
}

type PendingTerminalError = {
  text: string
  kind: 'error' | 'aborted' | 'retry'
  stopReason: string
}

let assistantTextSnapshot = ''
let assistantThinkingSnapshot = ''
let pendingTerminalError: PendingTerminalError | null = null
let lastUserPreview = ''
let lastAssistantPreview = ''
let runStartedAt = 0
let queuedSteering = 0
let queuedFollowUp = 0
const toolArgsByCallId = new Map<string, unknown>()
const nestedMutateStatsByParent = new Map<
  string,
  Map<string, { path?: string; additions: number; deletions: number }>
>()

export function resetSessionEventTracking(): void {
  assistantTextSnapshot = ''
  assistantThinkingSnapshot = ''
  pendingTerminalError = null
  toolArgsByCallId.clear()
  nestedMutateStatsByParent.clear()
}

export function resetCompletionTurnTracking(): void {
  lastUserPreview = ''
  lastAssistantPreview = ''
  runStartedAt = 0
  queuedSteering = 0
  queuedFollowUp = 0
}

function terminalErrorFromAssistant(
  message: PiSessionMessage | null | undefined,
): PendingTerminalError | null {
  if (!message || (message.stopReason !== 'error' && message.stopReason !== 'aborted')) return null
  const aborted = message.stopReason === 'aborted'
  return {
    text: String(message.errorMessage || (aborted ? 'Request was aborted.' : 'Agent request failed.')),
    kind: aborted ? 'aborted' : 'error',
    stopReason: message.stopReason,
  }
}

function emitSettledRun(deps: SessionEventDeps): void {
  const terminalError = pendingTerminalError
  const base = deps.baseEvent()
  const promptPreview = sanitizeCompletionPreview(lastUserPreview, COMPLETION_TITLE_MAX)
  const responsePreview = sanitizeCompletionPreview(
    terminalError?.text || lastAssistantPreview || assistantTextSnapshot,
    COMPLETION_BODY_MAX,
  )
  const durationMs = runStartedAt > 0 ? Math.max(0, Date.now() - runStartedAt) : undefined
  const queueBusy = queuedSteering > 0 || queuedFollowUp > 0
  deps.setAgentTurnActive(false)
  deps.setPromptPreflightActive(false)
  pendingTerminalError = null
  assistantTextSnapshot = ''
  assistantThinkingSnapshot = ''

  queueMicrotask(() => {
    if (terminalError) {
      deps.emit({
        ...base,
        type: 'agent_error',
        text: terminalError.text,
        kind: terminalError.kind,
        stopReason: terminalError.stopReason,
      } as AppEvent)
    }
    const phase = terminalError
      ? terminalError.kind === 'aborted'
        ? 'cancelled'
        : 'failed'
      : 'idle'
    deps.emit({ ...base, type: 'run', phase, settled: true } as AppEvent)
    if (queueBusy) return
    const outcome = phase === 'idle' ? 'success' : phase === 'cancelled' ? 'cancelled' : 'failed'
    deps.emit({
      ...base,
      type: 'completion',
      outcome,
      settled: true,
      promptPreview,
      responsePreview,
      durationMs,
    } as CompletionEvent)
  })
}

function availableLevelsOf(session: unknown): string[] | undefined {
  try {
    const levels = (session as { getAvailableThinkingLevels?: () => unknown[] } | null)?.getAvailableThinkingLevels?.()
    return Array.isArray(levels) && levels.length > 0 ? levels.map(String) : undefined
  } catch {
    return undefined
  }
}

export function handleSessionEvent(event: AgentSessionEvent, deps: SessionEventDeps): void {
  const base = deps.baseEvent()
  const session = deps.getSession()
  const uiBridge = deps.getUiBridge()

  switch (event.type) {
    case 'agent_start': {
      const hadProvisionalRun = deps.isAgentTurnActive()
      deps.setAgentTurnActive(true)
      deps.setPromptPreflightActive(false)
      if (!hadProvisionalRun) {
        deps.setCurrentRunId(`run-${deps.nextSeq()}`)
        deps.setCurrentTurnId(`turn-${deps.nextSeq()}`)
      }
      resetSessionEventTracking()
      lastAssistantPreview = ''
      runStartedAt = Date.now()
      const activeModel = deps.getSessionModelKey()
      const activeThinking = session?.thinkingLevel
      const availThinking = availableLevelsOf(session)
      deps.emit({
        ...deps.baseEvent(),
        type: 'run',
        phase: 'running',
        ...(activeModel ? { model: activeModel } : {}),
        ...(activeThinking ? { thinkingLevel: activeThinking } : {}),
        ...(availThinking ? { availableThinkingLevels: availThinking } : {}),
      } as AppEvent)
      break
    }
    case 'agent_end': {
      const willRetry = event.willRetry
      const lastAssistant = lastAssistantFromMessages(event.messages || [])
      if (willRetry) {
        pendingTerminalError = null
        break
      }
      pendingTerminalError = terminalErrorFromAssistant(lastAssistant)
      break
    }
    case 'agent_settled': {
      emitSettledRun(deps)
      break
    }
    case 'turn_start': {
      deps.setCurrentTurnId(`turn-${deps.nextSeq()}`)
      break
    }
    case 'turn_end': {
      const msg = event.message as PiSessionMessage
      const totals = piUsageTotals(msg?.usage)
      if (totals) {
        deps.emit({ ...base, type: 'run', phase: 'running', usage: totals } as AppEvent)
      }
      break
    }
    case 'message_start': {
      const msg = event.message as PiSessionMessage
      if (msg?.role === 'assistant') {
        assistantTextSnapshot = ''
        assistantThinkingSnapshot = ''
        deps.emit({ ...base, type: 'message', role: 'assistant', phase: 'start' } as AppEvent)
      } else if (msg?.role === 'user') {
        deps.emit({
          ...base,
          type: 'message',
          role: 'user',
          phase: 'start',
          text: normalizeUserMessageDisplayText(extractTextFromPiMessage(msg)),
        } as AppEvent)
        lastUserPreview = normalizeUserMessageDisplayText(extractTextFromPiMessage(msg))
      }
      break
    }
    case 'message_update': {
      const msg = event.message as PiSessionMessage
      const ame = event.assistantMessageEvent as
        | { type?: string; delta?: string; content?: string; text?: string }
        | undefined
      const stream = assistantStreamDeltaFromMessageUpdate(msg, ame)
      if (stream.text && stream.textSource) {
        const nextText = takeStreamUpdate(assistantTextSnapshot, stream.text, stream.textSource)
        assistantTextSnapshot = nextText.cumulative
        if (nextText.chunk) {
          deps.emit({
            ...base,
            type: 'message',
            role: 'assistant',
            phase: 'delta',
            text: nextText.chunk,
            contentKind: 'text',
          } as AppEvent)
        }
      }
      if (stream.thinking && stream.thinkingSource) {
        const nextThinking = takeStreamUpdate(
          assistantThinkingSnapshot,
          stream.thinking,
          stream.thinkingSource,
        )
        assistantThinkingSnapshot = nextThinking.cumulative
        if (nextThinking.chunk) {
          deps.emit({
            ...base,
            type: 'message',
            role: 'assistant',
            phase: 'delta',
            text: nextThinking.chunk,
            contentKind: 'thinking',
          } as AppEvent)
        }
      }
      break
    }
    case 'message_end': {
      const msg = event.message as PiSessionMessage
      let customText = ''
      if (msg?.role === 'custom') {
        // Pi emits both start and end for one custom message. Route the finalized details once.
        deps.captureAdapterCustomMessage?.(msg)
        const projectDir = typeof base.workspaceId === 'string' ? base.workspaceId : undefined
        customText = customMessageDisplayText(msg, backgroundExitMessageTypes(projectDir))
        if (!customText) break
      }
      if (msg?.role === 'assistant') {
        pendingTerminalError = terminalErrorFromAssistant(msg)
        lastAssistantPreview = extractTextFromPiMessage(msg)
      } else if (customText) {
        lastAssistantPreview = customText
      } else if (msg?.role === 'user') {
        lastUserPreview = normalizeUserMessageDisplayText(extractTextFromPiMessage(msg))
      }
      const text =
        msg?.role === 'assistant'
          ? extractTextFromPiMessage(msg)
          : customText
            ? customText
            : undefined
      const toolResultCallId =
        msg?.role === 'toolResult' ? String((msg as { toolCallId?: unknown }).toolCallId || '') : ''
      const toolResultName =
        msg?.role === 'toolResult' ? String((msg as { toolName?: unknown }).toolName || '') : ''
      queueMicrotask(() => {
        const entryId = session?.sessionManager?.getLeafId?.() ?? undefined
        if (msg?.role === 'assistant' || customText) {
          deps.emit({
            ...base,
            type: 'message',
            role: 'assistant',
            phase: 'end',
            text,
            sessionEntryId: entryId,
          } as AppEvent)
        } else if (msg?.role === 'user') {
          deps.emit({
            ...base,
            type: 'message',
            role: 'user',
            phase: 'end',
            sessionEntryId: entryId,
          } as AppEvent)
        } else if (msg?.role === 'toolResult' && toolResultCallId && entryId) {
          deps.emit({
            ...base,
            type: 'tool',
            toolCallId: toolResultCallId,
            toolName: toolResultName || 'tool',
            phase: 'entry',
            sessionEntryId: entryId,
          } as AppEvent)
        }
      })
      assistantTextSnapshot = ''
      assistantThinkingSnapshot = ''
      break
    }
    case 'tool_execution_start': {
      const parentToolCallId = (event as { parentToolCallId?: string }).parentToolCallId
      if (event.toolCallId && event.args !== undefined) {
        toolArgsByCallId.set(event.toolCallId, event.args)
      }
      if (parentToolCallId) {
        break
      }
      if (event.args) deps.captureAdapterTool?.(event.toolName, event.args)
      if (uiBridge && event.args) {
        const interact = resolveInteractByTool(event.toolName)
        if (interact && interact.schema !== 'questions') {
          const extracted: Record<string, unknown> = {}
          for (const [field, path] of Object.entries(interact.fields || {})) {
            extracted[field] = extractJsonPath(event.args, path)
          }
          uiBridge.setInteractArgs(interact.schema, extracted, interact.defaults)
        }
      }
      deps.emit({
        ...base,
        type: 'tool',
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        phase: 'start',
        input: event.args,
      } as AppEvent)
      break
    }
    case 'tool_execution_update': {
      if ((event as { parentToolCallId?: string }).parentToolCallId) {
        break
      }
      const statusLine = extractStatusFromOutput(event.partialResult)
      const partialResult = event.partialResult as { details?: unknown } | null | undefined
      const parentSessionFile = typeof base.sessionFile === 'string' ? base.sessionFile : undefined
      const details = enrichToolChildSessionFiles(
        event.toolName,
        parentSessionFile,
        partialResult?.details,
      )
      if (details !== undefined) deps.captureAdapterTool?.(event.toolName, details)
      if (statusLine || details !== undefined) {
        deps.emit({
          ...base,
          type: 'tool',
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          phase: 'update',
          output: statusLine ?? undefined,
          details,
        } as AppEvent)
      }
      break
    }
    case 'tool_execution_end': {
      const parentToolCallId = (event as { parentToolCallId?: string }).parentToolCallId
      const savedArgs = event.toolCallId ? toolArgsByCallId.get(event.toolCallId) : undefined
      if (event.toolCallId) toolArgsByCallId.delete(event.toolCallId)
      const endResult = event.result as { details?: unknown } | undefined

      if (parentToolCallId) {
        if (!event.isError) {
          const lower = event.toolName.toLowerCase()
          if (lower === 'edit' || lower === 'write' || lower === 'insert') {
            const stats = computeMutateCallDiffStats(lower, savedArgs, endResult?.details)
            let byCall = nestedMutateStatsByParent.get(parentToolCallId)
            if (!byCall) {
              byCall = new Map()
              nestedMutateStatsByParent.set(parentToolCallId, byCall)
            }
            byCall.set(event.toolCallId, stats)
          }
        }
        break
      }

      const parentSessionFile = typeof base.sessionFile === 'string' ? base.sessionFile : undefined
      let details = enrichToolChildSessionFiles(
        event.toolName,
        parentSessionFile,
        endResult?.details,
      )
      if (event.toolName === 'codemode' && event.toolCallId) {
        const nestedStats = nestedMutateStatsByParent.get(event.toolCallId)
        nestedMutateStatsByParent.delete(event.toolCallId)
        if (nestedStats && nestedStats.size > 0 && details && typeof details === 'object') {
          const detRec = details as { calls?: unknown[] }
          if (Array.isArray(detRec.calls)) {
            details = {
              ...detRec,
              calls: detRec.calls.map((raw) => {
                if (!raw || typeof raw !== 'object') return raw
                const c = raw as Record<string, unknown>
                const hit = typeof c.id === 'string' ? nestedStats.get(c.id) : undefined
                if (!hit) return raw
                return {
                  ...c,
                  ...(c.path === undefined && hit.path ? { path: hit.path } : {}),
                  ...(c.additions === undefined ? { additions: hit.additions } : {}),
                  ...(c.deletions === undefined ? { deletions: hit.deletions } : {}),
                }
              }),
            }
          }
        }
      }
      deps.captureAdapterTool?.(event.toolName, details ?? endResult)
      deps.emit({
        ...base,
        type: 'tool',
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        phase: 'end',
        output: endResult,
        details,
        isError: event.isError,
      } as AppEvent)
      if (!event.isError && (event.toolName === 'edit' || event.toolName === 'write' || event.toolName === 'insert')) {
        const rawArgs = ((event as { args?: Record<string, unknown> }).args ?? savedArgs) as
          | { path?: unknown; file_path?: unknown }
          | undefined
        const filePath =
          typeof rawArgs?.path === 'string'
            ? rawArgs.path
            : typeof rawArgs?.file_path === 'string'
              ? rawArgs.file_path
              : undefined
        if (filePath) {
          deps.emit({
            ...base,
            type: 'file',
            source: event.toolName === 'insert' ? 'edit' : event.toolName,
            path: filePath,
            changeType: event.toolName === 'write' ? 'added' : 'modified',
          } as AppEvent)
        }
      } else if (event.toolName === 'codemode') {
        const code =
          savedArgs && typeof savedArgs === 'object' && typeof (savedArgs as { code?: unknown }).code === 'string'
            ? ((savedArgs as { code: string }).code)
            : undefined
        for (const call of parseCodemodeCalls(details, code)) {
          if (call.status !== 'ok') continue
          if (call.name !== 'edit' && call.name !== 'write' && call.name !== 'insert') continue
          const filePath =
            call.path ??
            extractCodemodeArgField(call.args, 'path') ??
            extractCodemodeArgField(call.args, 'file_path')
          if (filePath) {
            deps.emit({
              ...base,
              type: 'file',
              source: call.name === 'insert' ? 'edit' : call.name,
              path: filePath,
              changeType: call.name === 'write' ? 'added' : 'modified',
            } as AppEvent)
          }
        }
      }
      break
    }
    case 'compaction_start': {
      deps.emit({ ...base, type: 'compaction', phase: 'start' } as AppEvent)
      sendToMain({ type: 'extension-ui-dismiss-all', reason: 'compaction' })
      break
    }
    case 'session_info_changed':
    case 'thinking_level_changed': {
      if (session) {
        deps.emit({
          ...base,
          type: 'run',
          phase: 'state',
          model: deps.getSessionModelKey(),
          thinkingLevel: session.thinkingLevel,
          availableThinkingLevels: availableLevelsOf(session),
        } as AppEvent)
      }
      break
    }
    case 'queue_update': {
      deps.emit({
        ...base,
        type: 'queue',
        steering: (event.steering || []).map(normalizeUserMessageDisplayText),
        followUp: (event.followUp || []).map(normalizeUserMessageDisplayText),
      } as AppEvent)
      queuedSteering = event.steering?.length ?? 0
      queuedFollowUp = event.followUp?.length ?? 0
      break
    }
    case 'auto_retry_start': {
      const e = event as { attempt?: number; maxAttempts?: number; delayMs?: number; errorMessage?: string }
      deps.emit({
        ...base,
        type: 'retry',
        phase: 'start',
        attempt: e.attempt,
        maxAttempts: e.maxAttempts,
        delayMs: e.delayMs,
        errorMessage: e.errorMessage,
      } as AppEvent)
      break
    }
    case 'auto_retry_end': {
      const e = event as { success?: boolean; finalError?: string; attempt?: number }
      deps.emit({ ...base, type: 'retry', phase: 'end', attempt: e.attempt } as AppEvent)
      if (!e.success && e.finalError) {
        pendingTerminalError = {
          text: e.attempt
            ? `Aborted after ${e.attempt} retry attempt\n${e.finalError}`
            : String(e.finalError),
          kind: 'retry',
          stopReason: 'error',
        }
      }
      break
    }
    case 'compaction_end': {
      const e = event as { errorMessage?: string; aborted?: boolean }
      if (e.errorMessage && !e.aborted) {
        deps.emit({
          ...base,
          type: 'agent_error',
          text: String(e.errorMessage),
          kind: 'error',
          stopReason: 'error',
        } as AppEvent)
      }
      {
        const cr = (event as { result?: PiCompactionEndResult }).result
        deps.emit({
          ...base,
          type: 'compaction',
          phase: 'end',
          tokensSaved: cr?.tokensBefore,
          summary: cr?.summary,
        } as AppEvent)
      }
      break
    }
  }
}
