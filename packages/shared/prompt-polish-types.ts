/**
 * Shared types and defaults for Context-Aware Prompt Polish.
 * Pure, Electron-free module used across Renderer, Main, Worker, and Preview runtimes.
 */

export const PROMPT_POLISH_STYLES = ['concise', 'structured', 'clarify', 'deep'] as const
export type PromptPolishStyle = (typeof PROMPT_POLISH_STYLES)[number]

export interface PromptPolishConfig {
  /** 'auto' reuses the active session model (or a lightweight available fallback); or explicit 'provider/modelId'. */
  model: string
  /** Default polish style preset. */
  defaultStyle: PromptPolishStyle
  /** Include recent active-branch turns and lightweight workspace Git facts. */
  includeContext: boolean
}

export const DEFAULT_PROMPT_POLISH_CONFIG: PromptPolishConfig = {
  model: 'auto',
  defaultStyle: 'concise',
  includeContext: true,
}

export function normalizePromptPolishConfig(raw: unknown): PromptPolishConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PROMPT_POLISH_CONFIG }
  }
  const src = raw as Record<string, unknown>
  const model = typeof src.model === 'string' && src.model.trim() ? src.model.trim().slice(0, 200) : 'auto'
  const defaultStyle =
    typeof src.defaultStyle === 'string' && (PROMPT_POLISH_STYLES as readonly string[]).includes(src.defaultStyle)
      ? (src.defaultStyle as PromptPolishStyle)
      : DEFAULT_PROMPT_POLISH_CONFIG.defaultStyle
  const includeContext =
    typeof src.includeContext === 'boolean' ? src.includeContext : DEFAULT_PROMPT_POLISH_CONFIG.includeContext
  return { model, defaultStyle, includeContext }
}

/** Minimal serializable segment representation shared with Composer (`attachments.tsx`). */
export interface PolishAttachmentMeta {
  path: string
  name: string
  kind: string
  line?: number
  endLine?: number
  snippet?: string
  chipId?: string
}

export type PolishSegment =
  | { type: 'text'; text: string }
  | { type: 'file'; attachment: PolishAttachmentMeta }
  | { type: 'clipboard-image'; path: string; name: string }

export interface PolishStagedImageSummary {
  name: string
  path?: string
}

/** Compact, de-noised recent conversation message sent as read-only reference context. */
export interface PolishContextMessage {
  role: 'user' | 'assistant' | 'summary'
  text: string
  tools?: string[]
}

/** Lightweight workspace facts gathered within a strict latency cap (no full git diffs). */
export interface PolishWorkspaceFacts {
  projectName?: string
  runtimeMode?: 'host' | 'wsl' | 'ssh'
  gitBranch?: string
  changedFiles?: string[]
}

export type PromptPolishSkipReason = 'empty' | 'slash' | 'shell' | 'too_short'

export type PromptPolishErrorCode =
  | 'POLISH_NO_AVAILABLE_MODEL'
  | 'POLISH_MODEL_NOT_FOUND'
  | 'POLISH_EMPTY_OUTPUT'
  | 'POLISH_CANCELLED'
  | 'POLISH_TIMEOUT'
  | 'POLISH_FAILED'

/** Renderer → Main IPC request for starting a stateless polish stream. */
export interface PromptPolishStartRequest {
  polishId: string
  draftContextKey: string
  /** Encoded draft text with [[PI_ATT_k]] / [[PI_CODE_k]] / [[PI_TRACE_k]] anchors already substituted. */
  encodedDraft: string
  /** Read-only metadata describing anchors and staged images so the model can disambiguate without altering them. */
  anchorLegend: string[]
  stagedImageNames: string[]
  /** Detected user draft language ('zh' | 'en' | 'ru' | 'ja'). */
  language: 'zh' | 'en' | 'ru' | 'ja'
  style: PromptPolishStyle
  /** Explicit model override or 'auto'. */
  modelOverride?: string
  /** Active session model (provider/modelId) if known. */
  sessionModel?: string | null
  /** Optional session / workspace identifiers for context enrichment and worker routing. */
  sessionFile?: string | null
  workspaceId?: string | null
  /** Renderer-side recent timeline messages (active branch) for zero-disk-I/O context assembly. */
  recentMessages?: PolishContextMessage[]
  includeContext?: boolean
}

export interface PromptPolishCancelRequest {
  polishId: string
}

/** Main → Renderer streaming event envelope (`ipc:prompt-polish-event`). */
export type PromptPolishStreamEvent =
  | {
      type: 'start'
      polishId: string
      draftContextKey: string
      resolvedModel: string
      runner: 'worker' | 'preview'
    }
  | {
      type: 'delta'
      polishId: string
      draftContextKey: string
      delta: string
    }
  | {
      type: 'done'
      polishId: string
      draftContextKey: string
      text: string
      resolvedModel: string
      runner: 'worker' | 'preview'
    }
  | {
      type: 'error'
      polishId: string
      draftContextKey: string
      code: PromptPolishErrorCode
      message: string
    }
  | {
      type: 'cancelled'
      polishId: string
      draftContextKey: string
    }
