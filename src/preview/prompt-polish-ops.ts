/**
 * Preview-side stateless prompt polish helper (used by both Host `preview.mjs` and WSL/SSH `preview-wsl.mjs`).
 * Lazily caches a single `ModelRuntime` per (sdkPath, agentDir) so cold-start polish requests reuse
 * credentials and avoid spawning a full Worker (no extension session_start side effects).
 */
import { join } from 'node:path'
import { summarizePiMessagesForPolish } from '@shared/prompt-polish-prompt'
import type { PolishLanguage } from '@shared/prompt-polish-codec'
import type {
  PolishContextMessage,
  PolishWorkspaceFacts,
  PromptPolishStyle,
} from '@shared/prompt-polish-types'
import type { PiSessionMessage } from '@shared/worker-message'
import {
  PromptPolishRunError,
  runPromptPolish,
  type PolishModelRuntimeLike,
} from '../main/prompt-polish-runner'

export interface PreviewPolishStreamChunk {
  polishId: string
  phase: 'start' | 'delta' | 'done' | 'error' | 'cancelled'
  delta?: string
  text?: string
  resolvedModel?: string
  code?: string
  message?: string
}

type SdkWithRuntime = {
  getAgentDir?: () => string
  ModelRuntime?: {
    create?: (opts: Record<string, unknown>) => Promise<PolishModelRuntimeLike>
  }
  SettingsManager?: {
    create: (cwd: string, agentDir: string, opts?: Record<string, unknown>) => {
      getDefaultProvider?: () => string | undefined
      getDefaultModel?: () => string | undefined
    }
  }
  SessionManager?: {
    open: (file: string) => {
      resetLeaf: () => void
      branch: (leafId: string) => void
      buildSessionContext: () => { messages?: PiSessionMessage[] }
    }
  }
}

let cachedRuntimeKey = ''
let cachedRuntimePromise: Promise<PolishModelRuntimeLike> | null = null
const activePreviewControllers = new Map<string, AbortController>()

async function getOrCreatePreviewRuntime(
  sdk: SdkWithRuntime,
  cacheKey: string,
  agentDir: string,
): Promise<PolishModelRuntimeLike> {
  if (cachedRuntimePromise && cachedRuntimeKey === cacheKey) {
    return cachedRuntimePromise
  }
  const create = sdk.ModelRuntime?.create
  if (typeof create !== 'function') {
    throw new PromptPolishRunError('POLISH_NO_AVAILABLE_MODEL', 'SDK ModelRuntime.create is unavailable')
  }
  const promise = create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
  cachedRuntimeKey = cacheKey
  cachedRuntimePromise = promise
  promise.catch(() => {
    if (cachedRuntimePromise === promise) {
      cachedRuntimePromise = null
      cachedRuntimeKey = ''
    }
  })
  return promise
}

export function cancelPreviewPolish(polishId: string): void {
  const controller = activePreviewControllers.get(polishId)
  if (!controller) return
  activePreviewControllers.delete(polishId)
  controller.abort()
}

export function startPreviewPolish(
  sdkModule: unknown,
  sdkCacheTag: string,
  payload: Record<string, unknown>,
  emit: (chunk: PreviewPolishStreamChunk) => void,
): void {
  const polishId = String(payload.polishId || '').trim()
  if (!polishId) return

  activePreviewControllers.get(polishId)?.abort()
  const controller = new AbortController()
  activePreviewControllers.set(polishId, controller)

  const sdk = sdkModule as SdkWithRuntime
  const agentDir = String(payload.agentDir || sdk.getAgentDir?.() || '')
  const cwd = String(payload.cwd || process.cwd())

  void (async () => {
    try {
      const runtime = await getOrCreatePreviewRuntime(sdk, `${sdkCacheTag}::${agentDir}`, agentDir)

      let recentMessages = Array.isArray(payload.recentMessages)
        ? (payload.recentMessages as PolishContextMessage[])
        : []
      const includeContext = payload.includeContext !== false
      const sessionFile = typeof payload.sessionFile === 'string' ? payload.sessionFile.trim() : ''
      const leafId = payload.leafId as string | null | undefined
      if (includeContext && recentMessages.length === 0 && sessionFile && sdk.SessionManager?.open) {
        try {
          const session = sdk.SessionManager.open(sessionFile)
          if (leafId === null) session.resetLeaf()
          else if (typeof leafId === 'string' && leafId.length > 0) session.branch(leafId)
          const ctx = session.buildSessionContext()
          recentMessages = summarizePiMessagesForPolish(ctx.messages || [])
        } catch {
          /* disk session unavailable or new draft; proceed without history */
        }
      }

      let defaultModelKey: string | null = null
      if (sdk.SettingsManager?.create) {
        try {
          const sm = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: false })
          const dp = sm.getDefaultProvider?.()
          const dm = sm.getDefaultModel?.()
          if (dp && dm) defaultModelKey = `${dp}/${dm}`
        } catch {
          /* ignore */
        }
      }

      const result = await runPromptPolish(
        runtime,
        {
          encodedDraft: String(payload.encodedDraft || ''),
          anchorLegend: Array.isArray(payload.anchorLegend) ? (payload.anchorLegend as string[]) : [],
          stagedImageNames: Array.isArray(payload.stagedImageNames) ? (payload.stagedImageNames as string[]) : [],
          language: (payload.language as PolishLanguage) || 'zh',
          style: (payload.style as PromptPolishStyle) || 'concise',
          modelOverride: typeof payload.modelOverride === 'string' ? payload.modelOverride : 'auto',
          sessionModel: typeof payload.sessionModel === 'string' ? payload.sessionModel : null,
          defaultModelKey,
          recentMessages,
          workspaceFacts: (payload.workspaceFacts as PolishWorkspaceFacts | null | undefined) ?? null,
          includeContext,
          proseChars: typeof payload.proseChars === 'number' ? payload.proseChars : undefined,
        },
        {
          onStart: (resolvedModel) => {
            emit({ polishId, phase: 'start', resolvedModel })
          },
          onDelta: (delta) => {
            emit({ polishId, phase: 'delta', delta })
          },
        },
        controller.signal,
      )
      emit({ polishId, phase: 'done', text: result.text, resolvedModel: result.resolvedModel })
    } catch (error) {
      if (controller.signal.aborted || (error instanceof PromptPolishRunError && error.code === 'POLISH_CANCELLED')) {
        emit({ polishId, phase: 'cancelled' })
      } else {
        const code = error instanceof PromptPolishRunError ? error.code : 'POLISH_FAILED'
        const message = error instanceof Error ? error.message : String(error)
        emit({ polishId, phase: 'error', code, message })
      }
    } finally {
      if (activePreviewControllers.get(polishId) === controller) {
        activePreviewControllers.delete(polishId)
      }
    }
  })()
}
