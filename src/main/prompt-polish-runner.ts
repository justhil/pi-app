/**
 * Stateless streaming runner for Context-Aware Prompt Polish.
 * Shared by live Worker slots (full extension provider coverage) and Preview processes
 * (Host UtilityProcess + WSL/SSH runner, zero Worker cold-start side effects).
 *
 * Never touches AgentSession, SessionManager, or session JSONL files.
 */
import { splitModelKey } from '@shared/model-routers'
import { buildPolishPrompt } from '@shared/prompt-polish-prompt'
import type { PolishLanguage } from '@shared/prompt-polish-codec'
import type {
  PolishContextMessage,
  PolishWorkspaceFacts,
  PromptPolishErrorCode,
  PromptPolishStyle,
} from '@shared/prompt-polish-types'

export interface PolishModelLike {
  provider: string
  id: string
  name?: string
  reasoning?: boolean
  maxTokens?: number
}

export interface PolishStreamEventLike {
  type: string
  delta?: string
  content?: string
  reason?: string
  error?: { errorMessage?: string }
  message?: {
    stopReason?: string
    errorMessage?: string
    content?: Array<{ type?: string; text?: string }>
  }
}

export interface PolishModelRuntimeLike {
  getModel?: (providerId: string, modelId: string) => PolishModelLike | undefined
  getModels?: (providerId?: string) => readonly PolishModelLike[]
  getAvailable?: (providerId?: string) => Promise<readonly PolishModelLike[]>
  getAvailableSnapshot?: () => readonly PolishModelLike[]
  hasConfiguredAuth?: (providerId: string) => boolean
  streamSimple: (
    model: unknown,
    context: {
      systemPrompt?: string
      messages: Array<{ role: 'user'; content: string; timestamp: number }>
    },
    options?: {
      signal?: AbortSignal
      maxTokens?: number
      temperature?: number
      reasoning?: undefined
    },
  ) => AsyncIterable<PolishStreamEventLike>
}

export interface RunPromptPolishInput {
  encodedDraft: string
  anchorLegend: readonly string[]
  stagedImageNames: readonly string[]
  language: PolishLanguage
  style: PromptPolishStyle
  /** Explicit 'provider/modelId' from settings, or 'auto'. */
  modelOverride?: string
  /** Current session model 'provider/modelId' if active. */
  sessionModel?: string | null
  /** Default provider/model from Pi settings.json if known. */
  defaultModelKey?: string | null
  recentMessages?: readonly PolishContextMessage[]
  workspaceFacts?: PolishWorkspaceFacts | null
  includeContext?: boolean
  proseChars?: number
}

export interface RunPromptPolishCallbacks {
  onStart?: (resolvedModel: string) => void
  onDelta: (delta: string) => void
}

export interface RunPromptPolishResult {
  text: string
  resolvedModel: string
}

export class PromptPolishRunError extends Error {
  readonly code: PromptPolishErrorCode
  constructor(code: PromptPolishErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

const FAST_MODEL_HINT = /(?:mini|flash|haiku|fast|lite|small|nano|spark|turbo|instant)/i

function modelKeyOf(model: PolishModelLike): string {
  return `${model.provider}/${model.id}`
}

async function resolveAvailableModels(runtime: PolishModelRuntimeLike): Promise<readonly PolishModelLike[]> {
  const snap = runtime.getAvailableSnapshot?.() ?? []
  if (snap.length > 0) return snap
  if (runtime.getAvailable) {
    try {
      const avail = await runtime.getAvailable()
      if (avail.length > 0) return avail
    } catch {
      /* fall back to static models */
    }
  }
  return runtime.getModels?.() ?? []
}

function findPhysicalOrNamedModel(
  runtime: PolishModelRuntimeLike,
  available: readonly PolishModelLike[],
  key: string | null | undefined,
): PolishModelLike | null {
  const trimmed = (key || '').trim()
  if (!trimmed || trimmed === 'auto') return null
  const { provider, id } = splitModelKey(trimmed)
  if (!provider || !id) return null
  const exact = available.find((m) => m.provider === provider && m.id === id)
  if (exact) return exact
  const fromCatalog = runtime.getModel?.(provider, id)
  if (fromCatalog) {
    if (!runtime.hasConfiguredAuth || runtime.hasConfiguredAuth(provider) || provider === 'router') {
      return fromCatalog
    }
  }
  return null
}

/**
 * Deterministic model resolution order:
 *   P1 explicit settings model override (if configured & available)
 *   P2 active session model (with thinking disabled for fast TTFT)
 *   P3 lightweight fast model heuristic from available catalog, then Pi default model, then first available
 */
export async function resolvePolishModel(
  runtime: PolishModelRuntimeLike,
  opts: {
    modelOverride?: string
    sessionModel?: string | null
    defaultModelKey?: string | null
  },
): Promise<PolishModelLike> {
  const available = await resolveAvailableModels(runtime)
  const explicitKey = (opts.modelOverride || '').trim()

  // P1: explicit override
  if (explicitKey && explicitKey !== 'auto') {
    const explicit = findPhysicalOrNamedModel(runtime, available, explicitKey)
    if (explicit) return explicit
    throw new PromptPolishRunError(
      'POLISH_MODEL_NOT_FOUND',
      `Configured polish model "${explicitKey}" is unavailable or missing credentials`,
    )
  }

  // P2: active session model
  const active = findPhysicalOrNamedModel(runtime, available, opts.sessionModel)
  if (active) return active

  // P3a: Pi default model
  const piDefault = findPhysicalOrNamedModel(runtime, available, opts.defaultModelKey)
  if (piDefault) return piDefault

  // P3b: lightweight fast heuristic among available chat models
  const nonRouter = available.filter((m) => m.provider !== 'router')
  const fast = nonRouter.find((m) => FAST_MODEL_HINT.test(m.id) || FAST_MODEL_HINT.test(m.name || ''))
  if (fast) return fast

  const fallback = nonRouter[0] ?? available[0]
  if (fallback) return fallback

  throw new PromptPolishRunError(
    'POLISH_NO_AVAILABLE_MODEL',
    'No model with configured credentials is available for prompt polish',
  )
}

/**
 * Execute one stateless streaming polish completion against a Pi SDK `ModelRuntime`.
 */
export async function runPromptPolish(
  runtime: PolishModelRuntimeLike,
  input: RunPromptPolishInput,
  callbacks: RunPromptPolishCallbacks,
  signal?: AbortSignal,
): Promise<RunPromptPolishResult> {
  if (signal?.aborted) {
    throw new PromptPolishRunError('POLISH_CANCELLED', 'Prompt polish cancelled')
  }

  const model = await resolvePolishModel(runtime, {
    modelOverride: input.modelOverride,
    sessionModel: input.sessionModel,
    defaultModelKey: input.defaultModelKey,
  })
  const resolvedModel = modelKeyOf(model)
  const assembled = buildPolishPrompt({
    encodedDraft: input.encodedDraft,
    anchorLegend: input.anchorLegend,
    stagedImageNames: input.stagedImageNames,
    language: input.language,
    style: input.style,
    recentMessages: input.recentMessages,
    workspaceFacts: input.workspaceFacts,
    includeContext: input.includeContext,
    proseChars: input.proseChars,
  })

  if (signal?.aborted) {
    throw new PromptPolishRunError('POLISH_CANCELLED', 'Prompt polish cancelled')
  }

  callbacks.onStart?.(resolvedModel)

  // Reasoning models share `maxTokens` between hidden/visible thinking tokens and final text output.
  // A tight prose cap (256..768) lets internal thinking exhaust the whole budget and yield 0 text chars (`stopReason: 'length'`).
  const isReasoningModel = model.reasoning === true
  const effectiveTargetTokens = isReasoningModel
    ? Math.max(assembled.maxTokens, input.style === 'deep' ? 6144 : 4096)
    : assembled.maxTokens
  const maxTokens =
    typeof model.maxTokens === 'number' && model.maxTokens > 0
      ? Math.min(effectiveTargetTokens, model.maxTokens)
      : effectiveTargetTokens

  const stream = runtime.streamSimple(
    model,
    {
      systemPrompt: assembled.systemPrompt,
      messages: [
        {
          role: 'user',
          content: assembled.userMessage,
          timestamp: Date.now(),
        },
      ],
    },
    {
      signal,
      maxTokens,
      temperature: 0.2,
      // Explicitly omit reasoning so providers honoring `thinkingLevelMap.off` disable thinking;
      // providers that still emit reasoning tokens now have headroom above so text output is never starved.
      reasoning: undefined,
    },
  )

  let accumulated = ''
  let finalTextFromDone = ''
  let stopReason = ''

  try {
    for await (const event of stream) {
      if (signal?.aborted) {
        throw new PromptPolishRunError('POLISH_CANCELLED', 'Prompt polish cancelled')
      }
      if (event.type === 'text_delta' && typeof event.delta === 'string' && event.delta.length > 0) {
        accumulated += event.delta
        callbacks.onDelta(event.delta)
      } else if (event.type === 'done') {
        stopReason = event.message?.stopReason || event.reason || ''
        const blocks = event.message?.content
        if (Array.isArray(blocks)) {
          finalTextFromDone = blocks
            .filter((b) => b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text!)
            .join('')
        }
      } else if (event.type === 'error') {
        if (event.reason === 'aborted' || signal?.aborted) {
          throw new PromptPolishRunError('POLISH_CANCELLED', 'Prompt polish cancelled')
        }
        const msg = event.error?.errorMessage || event.message?.errorMessage || 'Prompt polish stream failed'
        throw new PromptPolishRunError('POLISH_FAILED', msg)
      }
    }
  } catch (err) {
    if (err instanceof PromptPolishRunError) throw err
    if (signal?.aborted) {
      throw new PromptPolishRunError('POLISH_CANCELLED', 'Prompt polish cancelled')
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new PromptPolishRunError('POLISH_FAILED', msg)
  }

  const finalText = (accumulated || finalTextFromDone).trim()
  if (!finalText) {
    const detail =
      stopReason === 'length'
        ? 'Model exhausted output token limit during internal reasoning before emitting text'
        : 'Model returned empty polish output'
    throw new PromptPolishRunError('POLISH_EMPTY_OUTPUT', detail)
  }
  return { text: finalText, resolvedModel }
}
