/**
 * Stateless bypass prompt-polish handler inside a live Worker process.
 * Reuses `st.modelRuntime` (including extension-registered providers like `google-ai-plan`
 * and desktop model routers) and reads active-branch messages from memory without touching
 * `st.session` state, prompt cache, or session JSONL files.
 */
import { summarizePiMessagesForPolish } from '@shared/prompt-polish-prompt'
import type { PolishLanguage } from '@shared/prompt-polish-codec'
import type {
  PolishContextMessage,
  PolishWorkspaceFacts,
  PromptPolishStyle,
} from '@shared/prompt-polish-types'
import {
  PromptPolishRunError,
  runPromptPolish,
  type PolishModelRuntimeLike,
} from '../../main/prompt-polish-runner.js'
import type { WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import { sendToMain } from '../worker-transport.js'
import { st } from '../worker-runtime.js'

const activeControllers = new Map<string, AbortController>()

export async function handlePromptPolishStart(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const polishId = String(msg.polishId || '').trim()
  if (!polishId) {
    reply({ type: 'error', error: 'Missing polishId' })
    return
  }
  const modelRuntime = st.modelRuntime as unknown as PolishModelRuntimeLike | null
  if (!modelRuntime || typeof modelRuntime.streamSimple !== 'function') {
    reply({ type: 'error', error: 'POLISH_NO_AVAILABLE_MODEL' })
    return
  }

  // Cancel any duplicate id just in case.
  activeControllers.get(polishId)?.abort()
  const controller = new AbortController()
  activeControllers.set(polishId, controller)

  // Acknowledge start immediately so the Main RPC does not hold a pending request timeout during streaming.
  reply({ type: 'promptPolishStart-done', ok: true })

  const includeContext = msg.includeContext !== false
  let recentMessages = Array.isArray(msg.recentMessages)
    ? (msg.recentMessages as PolishContextMessage[])
    : []

  // When renderer did not supply timeline messages (or session is live in this worker), enrich from active branch in memory.
  if (includeContext && recentMessages.length === 0 && st.session?.messages?.length) {
    recentMessages = summarizePiMessagesForPolish(st.session.messages)
  }

  const sessionModelFromWorker = st.session?.model
    ? `${st.session.model.provider}/${st.session.model.id}`
    : null
  const sessionModel =
    typeof msg.sessionModel === 'string' && msg.sessionModel.trim()
      ? msg.sessionModel.trim()
      : sessionModelFromWorker

  let defaultModelKey: string | null = null
  try {
    const sm = st.session?.settingsManager as
      | { getDefaultProvider?: () => string | undefined; getDefaultModel?: () => string | undefined }
      | undefined
    const dp = sm?.getDefaultProvider?.()
    const dm = sm?.getDefaultModel?.()
    if (dp && dm) defaultModelKey = `${dp}/${dm}`
  } catch {
    /* ignore */
  }

  void (async () => {
    try {
      const result = await runPromptPolish(
        modelRuntime,
        {
          encodedDraft: String(msg.encodedDraft || ''),
          anchorLegend: Array.isArray(msg.anchorLegend) ? (msg.anchorLegend as string[]) : [],
          stagedImageNames: Array.isArray(msg.stagedImageNames) ? (msg.stagedImageNames as string[]) : [],
          language: (msg.language as PolishLanguage) || 'zh',
          style: (msg.style as PromptPolishStyle) || 'concise',
          modelOverride: typeof msg.modelOverride === 'string' ? msg.modelOverride : 'auto',
          sessionModel,
          defaultModelKey,
          recentMessages,
          workspaceFacts: (msg.workspaceFacts as PolishWorkspaceFacts | null | undefined) ?? null,
          includeContext,
          proseChars: typeof msg.proseChars === 'number' ? msg.proseChars : undefined,
        },
        {
          onStart: (resolvedModel) => {
            sendToMain({
              type: 'prompt-polish-stream',
              polishId,
              phase: 'start',
              resolvedModel,
            })
          },
          onDelta: (delta) => {
            sendToMain({
              type: 'prompt-polish-stream',
              polishId,
              phase: 'delta',
              delta,
            })
          },
        },
        controller.signal,
      )
      sendToMain({
        type: 'prompt-polish-stream',
        polishId,
        phase: 'done',
        text: result.text,
        resolvedModel: result.resolvedModel,
      })
    } catch (error) {
      if (controller.signal.aborted || (error instanceof PromptPolishRunError && error.code === 'POLISH_CANCELLED')) {
        sendToMain({
          type: 'prompt-polish-stream',
          polishId,
          phase: 'cancelled',
        })
      } else {
        const code = error instanceof PromptPolishRunError ? error.code : 'POLISH_FAILED'
        const message = error instanceof Error ? error.message : String(error)
        sendToMain({
          type: 'prompt-polish-stream',
          polishId,
          phase: 'error',
          code,
          message,
        })
      }
    } finally {
      if (activeControllers.get(polishId) === controller) {
        activeControllers.delete(polishId)
      }
    }
  })()
}

export async function handlePromptPolishCancel(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const polishId = String(msg.polishId || '').trim()
  if (polishId) {
    const controller = activeControllers.get(polishId)
    if (controller) {
      activeControllers.delete(polishId)
      controller.abort()
    }
  }
  reply({ type: 'promptPolishCancel-done', ok: true })
}
