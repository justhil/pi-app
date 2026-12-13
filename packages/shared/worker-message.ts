import { stripAnsi } from './ansi.ts'

/** Narrow shapes for Pi SDK session messages at the Worker → AppEvent boundary. */

export type PiTextBlock = { type: 'text'; text?: string }
export type PiThinkingBlock = { type: 'thinking'; thinking?: string }
export type PiToolResultBlock = {
  type: 'toolResult'
  content?: string | Array<{ text?: string }>
}
export type PiContentBlock = PiTextBlock | PiToolResultBlock | { type: string; text?: string }

export type PiSessionMessage = {
  role?: string
  customType?: string
  display?: boolean
  content?: string | PiContentBlock[]
  sections?: Record<string, string | null | undefined>
  summary?: string
  usage?: {
    input?: number
    output?: number
    cacheRead?: number
    cacheWrite?: number
    cost?: { total?: number }
  }
  stopReason?: string
  errorMessage?: string
  timestamp?: string | number
  toolName?: string
  toolCallId?: string
  details?: unknown
  isError?: boolean
}

export type PiCompactionEndResult = {
  tokensBefore?: number
  summary?: string
}

export function piMessageTimestamp(m: PiSessionMessage | undefined, fallbackMs: number): number {
  if (!m?.timestamp) return fallbackMs
  const t = new Date(m.timestamp).getTime()
  return Number.isFinite(t) ? t : fallbackMs
}

export function normalizeUserMessageDisplayText(text: string): string {
  const match = text.match(
    /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/,
  )
  if (!match) return text

  const args = match[2]?.trim()
  return `/skill:${match[1]}${args ? ` ${args}` : ''}`
}

/** A custom status receipt belongs to its panel, not to the assistant's chat or completion preview. */
export function customMessageDisplayText(message: PiSessionMessage, statusMessageTypes: readonly string[]): string {
  if (message.display !== true || (message.customType && statusMessageTypes.includes(message.customType.trim()))) return ''
  return extractTextFromPiMessage(message).trim()
}

export function extractTextFromPiMessage(message: PiSessionMessage | string | null | undefined): string {
  if (!message) return ''
  if (typeof message === 'string') return message
  if (typeof message.content === 'string' && message.content.length > 0) return message.content
  if (Array.isArray(message.content)) {
    const joined = message.content
      .filter((c): c is PiTextBlock => c.type === 'text')
      .map((c) => c.text || '')
      .join('')
    if (joined.length > 0) return joined
  }
  // Pi 1.0 SystemMessage keeps empty content and stores section text in sections (matching getSystemMessageText).
  if (message.sections && typeof message.sections === 'object') {
    const parts = Object.values(message.sections).filter((v): v is string => typeof v === 'string' && v.length > 0)
    if (parts.length > 0) return parts.join('\n\n')
  }
  // Pi CompactionSummaryMessage and BranchSummaryMessage store their text in summary.
  if (typeof message.summary === 'string' && message.summary.length > 0) {
    return message.summary
  }
  return ''
}

/** 对齐 pi-tui AssistantMessageComponent：按 content 顺序拼接 thinking 块 */
export function extractThinkingFromPiMessage(message: PiSessionMessage | string | null | undefined): string {
  if (!message || typeof message === 'string') return ''
  if (!message.content || typeof message.content === 'string') return ''
  return message.content
    .filter((c): c is PiThinkingBlock => c.type === 'thinking')
    .map((c) => c.thinking || '')
    .join('')
}

export function extractToolResultFromPiMessage(message: PiSessionMessage | null | undefined): string {
  if (!message?.content || typeof message.content === 'string') return ''
  const parts = message.content
    .filter((c): c is PiToolResultBlock => c.type === 'toolResult')
    .map((c) => {
      if (typeof c.content === 'string') return c.content
      if (Array.isArray(c.content)) return c.content.map((x) => x.text || '').join('')
      return ''
    })
  return parts.join('\n')
}

export function piUsageTotals(usage: PiSessionMessage['usage']): {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
} | null {
  if (!usage) return null
  return {
    input: usage.input || 0,
    output: usage.output || 0,
    cacheRead: usage.cacheRead || 0,
    cacheWrite: usage.cacheWrite || 0,
    cost: usage.cost?.total || 0,
  }
}

/** One-line, escape-free preview of a message for session tree rows. */
export function sessionTreePreview(message: PiSessionMessage, maxLength: number): string {
  return stripAnsi(extractTextFromPiMessage(message)).trim().slice(0, maxLength)
}
