import type { IpcMainInvokeEvent } from 'electron'
import { workerManager } from '../../worker-manager'
import { workbenchReferences } from '../../workbench-reference-index'
import { ensureWorkerSessionBound } from '../../session-bind-state'
import { normalizeSessionKey } from '../../worker-session-key'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { readRemoteAttachment, writeClipboardTempImage } from '../../clipboard-temp-images'
import { capabilityCatalog, capabilitySectionMap, capabilityToolFamilies } from '../../capabilities/catalog'
import { clipboardReadTempImageSchema, clipboardWriteTempImageSchema, promptTextSchema } from '../schemas'
import type { AgentPurgeMode } from '@shared/agent-purge'
import {
  getActivePurgeForSession,
  maybeLockPurgedSessionOnSend,
  removePurgedSession,
  sessionFileHasPriorTurns,
} from '../../agent-purge-service'
import { bumpPromptAbortEpoch, getPromptAbortEpoch } from '../../prompt-abort-epoch'
import { noteBrowserTarget } from '../../browser/targets'
import { windowTasks } from '../../canvas/window-task'
import { canvasResource } from '../../canvas/canvas-resources'
import { remoteTap } from '../../remote/tap'

/** Matches the composer's paste limit, so a re-read can never return more than was written. */
const CLIPBOARD_READ_IMAGE_MAX_BYTES = 64 * 1024 * 1024

export function registerPromptHandlers(): void {
  const bindBeforePrompt = async (sessionFile?: string) => {
    return ensureWorkerSessionBound(
      (f, o) =>
        workerManager.loadSession(f, {
          force: o?.force,
        }),
      { sessionFile },
    )
  }

  /** Path-normalize before compare — UI keys and worker state often differ by slash/case. */
  const workerMatchesSession = async (sessionFile?: string) => {
    if (!sessionFile) return true
    const want = normalizeSessionKey(sessionFile)
    if (!want) return true
    const st = await workerManager.getState(sessionFile).catch(() => null)
    const got = normalizeSessionKey(String((st as { sessionFile?: string } | null)?.sessionFile || ''))
    // getState(sessionFile) returns the requested key with isStreaming:false when no slot —
    // treat "same key, idle" as match so abort still runs (no-op on empty pool).
    if (got && got === want) return true
    // No sessionFile in state but slot exists under want (partial state)
    if (!got) return true
    return got === want
  }

  // Enabled capabilities and locked per-session Agent Purge travel with each message so drafts and
  // restarted workers stay in sync without ever leaking across sessions.
  const applyCapabilities = async (
    req: {
      capabilities?: string[]
      sessionFile?: string
      agentPurge?: {
        enabled: boolean
        personaId?: string
        mode?: AgentPurgeMode
        strategy?: Partial<import('@shared/agent-purge').PurgeStrategyOptions>
      }
    },
    allowNewPurgeLock = false,
    event?: IpcMainInvokeEvent,
  ) => {
    if (allowNewPurgeLock && req.agentPurge?.enabled && req.sessionFile) {
      maybeLockPurgedSessionOnSend(req.sessionFile, req.agentPurge)
    }
    const activePurge = getActivePurgeForSession(req.sessionFile)
    if (req.capabilities === undefined && !activePurge) return
    // Tabs are browsing state, not consent. Keep an explicit [] authoritative on every dispatch.
    const caps = req.capabilities ?? []
    noteBrowserTarget(req.sessionFile, caps)
    const permit = caps.includes('canvas') && event && event.senderFrame === event.sender.mainFrame
      ? windowTasks.permit(req.sessionFile, event.sender.id) : undefined
    const scriptsDir = caps.includes('canvas') ? canvasResource('scripts') : undefined
    await workerManager.setCapabilities(
      capabilitySectionMap(caps, permit ? scriptsDir : undefined, { staticScripts: scriptsDir }),
      capabilityToolFamilies(caps),
      req.sessionFile,
      activePurge,
    )
    return permit
  }

  registerHandler('ipc:capabilities.catalog', async () => ({ capabilities: capabilityCatalog(canvasResource('scripts')) }))

  registerHandlerWithSchema('ipc:prompt.send', promptTextSchema, async (req, event) => {
    const abortEpochAtEntry = getPromptAbortEpoch(req.sessionFile)
    const purgeExisted = !!(req.sessionFile && getActivePurgeForSession(req.sessionFile))
    // Check and lock Agent Purge BEFORE bindBeforePrompt creates/touches the session transcript
    if (req.agentPurge?.enabled && req.sessionFile) {
      maybeLockPurgedSessionOnSend(req.sessionFile, req.agentPurge)
    }
    const isCancelledBeforeDispatch = () =>
      !!req.sessionFile && getPromptAbortEpoch(req.sessionFile) !== abortEpochAtEntry
    const bind = await bindBeforePrompt(req.sessionFile)
    if (isCancelledBeforeDispatch()) {
      if (!purgeExisted && req.agentPurge?.enabled && req.sessionFile && !sessionFileHasPriorTurns(req.sessionFile)) {
        removePurgedSession(req.sessionFile)
      }
      return {
        messageId: '',
        cancelledBeforeSend: true,
        model: bind?.model,
        thinkingLevel: bind?.thinkingLevel,
        modelFallbackMessage: bind?.modelFallbackMessage,
      }
    }
    const permit = await applyCapabilities(req, true, event)
    if (isCancelledBeforeDispatch()) {
      if (!purgeExisted && req.agentPurge?.enabled && req.sessionFile && !sessionFileHasPriorTurns(req.sessionFile)) {
        removePurgedSession(req.sessionFile)
      }
      return {
        messageId: '',
        cancelledBeforeSend: true,
        model: bind?.model,
        thinkingLevel: bind?.thinkingLevel,
        modelFallbackMessage: bind?.modelFallbackMessage,
      }
    }
    await workbenchReferences.dispatch(req, () => permit
      ? workerManager.sendPrompt(req.text, req.sessionFile, permit)
      : workerManager.sendPrompt(req.text, req.sessionFile))
    const activePurge = getActivePurgeForSession(req.sessionFile)
    if (!purgeExisted && activePurge && req.sessionFile) {
      remoteTap.settingsChanged('purge', req.sessionFile)
    }
    // Keep clipboard images on disk for the agent turn (tools like `read` use the path).
    // Cleanup is TTL/startup prune + optional quit, not immediate delete-on-send.
    return {
      messageId: `msg-${Date.now()}`,
      model: bind?.model,
      thinkingLevel: bind?.thinkingLevel,
      modelFallbackMessage: bind?.modelFallbackMessage,
      ...(activePurge
        ? {
            purgedSession: {
              personaId: activePurge.personaId,
              personaName: activePurge.personaName,
              mode: activePurge.mode,
              strategy: activePurge.strategy,
            },
          }
        : {}),
    }
  })

  registerHandlerWithSchema('ipc:clipboard.writeTempImage', clipboardWriteTempImageSchema, async (req) => {
    const ext =
      req.mimeType === 'image/jpeg'
        ? 'jpg'
        : req.mimeType === 'image/webp'
          ? 'webp'
          : req.mimeType === 'image/gif'
            ? 'gif'
            : req.mimeType === 'image/bmp'
              ? 'bmp'
              : 'png'
    const filePath = writeClipboardTempImage(Buffer.from(req.data, 'base64'), ext)
    return { path: filePath }
  })

  /** Thumbnail for images already sent, so the timeline can show the picture instead of its file name. */
  registerHandlerWithSchema('ipc:clipboard.readTempImage', clipboardReadTempImageSchema, async (req) => {
    const file = readRemoteAttachment(req.path)
    if (!file) return { ok: false as const, error: 'not_found' }
    if (!file.mime.startsWith('image/')) return { ok: false as const, error: 'not_image' }
    if (file.bytes.length > CLIPBOARD_READ_IMAGE_MAX_BYTES) return { ok: false as const, error: 'too_large' }
    return { ok: true as const, dataUrl: `data:${file.mime};base64,${file.bytes.toString('base64')}` }
  })

  registerHandlerWithSchema('ipc:clipboard.readTempText', clipboardReadTempImageSchema, async (req) => {
    const file = readRemoteAttachment(req.path)
    if (!file || !file.mime.startsWith('text/')) return { ok: false as const }
    return { ok: true as const, text: file.bytes.toString('utf8') }
  })

  registerHandlerWithSchema('ipc:prompt.steer', promptTextSchema, async (req, event) => {
    const abortEpochAtEntry = getPromptAbortEpoch(req.sessionFile)
    const bind = await bindBeforePrompt(req.sessionFile)
    if (req.sessionFile && getPromptAbortEpoch(req.sessionFile) !== abortEpochAtEntry) {
      return {
        steered: false,
        cancelledBeforeSend: true,
        model: bind?.model,
        thinkingLevel: bind?.thinkingLevel,
        modelFallbackMessage: bind?.modelFallbackMessage,
      }
    }
    await applyCapabilities(req, false, event)
    await workbenchReferences.dispatch(req, () => workerManager.steer(req.text, req.sessionFile))
    return {
      steered: true,
      model: bind?.model,
      thinkingLevel: bind?.thinkingLevel,
      modelFallbackMessage: bind?.modelFallbackMessage,
    }
  })

  registerHandlerWithSchema('ipc:prompt.followUp', promptTextSchema, async (req, event) => {
    const abortEpochAtEntry = getPromptAbortEpoch(req.sessionFile)
    const bind = await bindBeforePrompt(req.sessionFile)
    if (req.sessionFile && getPromptAbortEpoch(req.sessionFile) !== abortEpochAtEntry) {
      return {
        messageId: '',
        cancelledBeforeSend: true,
        model: bind?.model,
        thinkingLevel: bind?.thinkingLevel,
        modelFallbackMessage: bind?.modelFallbackMessage,
      }
    }
    await applyCapabilities(req, false, event)
    await workbenchReferences.dispatch(req, () => workerManager.followUp(req.text, req.sessionFile))
    return {
      messageId: `msg-${Date.now()}`,
      model: bind?.model,
      thinkingLevel: bind?.thinkingLevel,
      modelFallbackMessage: bind?.modelFallbackMessage,
    }
  })

  registerHandler('ipc:prompt.abort', async (req) => {
    const sessionFile = req?.sessionFile as string | undefined
    if (!sessionFile) {
      return { aborted: false, ignored: true, reason: 'session_required' }
    }
    // Always attempt abort for the requested session. Path-normalize match only
    // blocks when getState clearly points at a *different* live session.
    const want = normalizeSessionKey(sessionFile)
    const st = await workerManager.getState(sessionFile).catch(() => null)
    const got = normalizeSessionKey(String((st as { sessionFile?: string } | null)?.sessionFile || ''))
    const streaming = !!(st as { isStreaming?: boolean } | null)?.isStreaming
    // Foreign running session — refuse (safety). Idle/missing slot — still abort by key.
    if (got && want && got !== want && streaming) {
      return { aborted: false, ignored: true, reason: 'session_mismatch' }
    }
    bumpPromptAbortEpoch(sessionFile)
    workbenchReferences.clearPending(sessionFile)
    try {
      await workerManager.abort(sessionFile)
    } catch (e) {
      // No worker for session: still succeed from UI perspective (already idle).
      console.warn('[IPC] prompt.abort:', e)
      return { aborted: true, noWorker: true }
    }
    // Do not delete clipboard images on abort either — user may re-send the same chip.
    return { aborted: true }
  })

  registerHandler('ipc:prompt.dequeueClearQueue', async (req) => {
    const abort = !!req?.abort
    const currentText = typeof req?.currentText === 'string' ? req.currentText : ''
    const sessionFile = req?.sessionFile as string | undefined
    if (!(await workerMatchesSession(sessionFile))) {
      return { restoredCount: 0, combinedText: currentText, ignored: true }
    }
    const cleared = await workerManager.clearPromptQueue(sessionFile)
    if (sessionFile) workbenchReferences.clearPending(sessionFile)
    const all = [...(cleared.steering || []), ...(cleared.followUp || [])]
    const queuedText = all.join('\n')
    const combined = [queuedText, currentText.trim()].filter(Boolean).join('\n')
    if (abort && sessionFile) await workerManager.abort(sessionFile)
    return { restoredCount: all.length, combinedText: combined }
  })
}
