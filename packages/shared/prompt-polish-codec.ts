/**
 * Pure, deterministic codec and guardrails for Context-Aware Prompt Polish:
 * 1. Input precheck gate (empty / slash / !shell / trivial acknowledgments).
 * 2. Lossless anchor encoding/decoding for attachment chips (@file, @file:L1-L2, clipboard images),
 *    fenced code blocks, and stack traces with guaranteed 100% recovery invariant.
 * 3. Language detection aligned with user draft (zh / en / ru / ja).
 * 4. Post-rewrite symbol-hallucination detector and compact word-level diff helper.
 */
import type {
  PolishAttachmentMeta,
  PolishSegment,
  PolishStagedImageSummary,
  PromptPolishSkipReason,
} from './prompt-polish-types'

export type PolishLanguage = 'zh' | 'en' | 'ru' | 'ja'

export interface EncodedAnchorEntry {
  token: string
  kind: 'attachment' | 'code' | 'trace'
  /** Original attachment segment for 'attachment' anchors. */
  segment?: Extract<PolishSegment, { type: 'file' | 'clipboard-image' }>
  /** Exact raw text for 'code' / 'trace' anchors. */
  rawText?: string
  /** Whether the anchor originally appeared at the start of the draft (helps placement during recovery). */
  leading: boolean
  /** Read-only legend shown in reference metadata for LLM comprehension. */
  legend: string
}

export interface EncodedPolishDraft {
  /** Safe unique anchor prefix (collision-free against draft content). */
  prefix: string
  /** Draft text with all structured items substituted by [[<prefix>_<KIND>_<N>]]. */
  encodedText: string
  /** Ordered anchor table. */
  anchors: EncodedAnchorEntry[]
  /** Read-only legend lines for the model prompt. */
  anchorLegend: string[]
  /** Original inline code identifiers & path-like tokens extracted from user text. */
  originalSymbols: string[]
  /** Original plain user prose length (excluding protected code/trace blocks). */
  proseChars: number
}

export interface DecodedPolishResult {
  segments: PolishSegment[]
  /** Plain prose string with chips formatted as @name (for diff preview / analytics). */
  previewText: string
  /** Anchors that were dropped by the model and deterministically recovered. */
  recoveredAnchors: string[]
  /** Anchors duplicated by the model and deduplicated. */
  deduplicatedAnchors: string[]
  /** Unknown/hallucinated anchor tokens stripped from output. */
  strippedUnknownAnchors: string[]
}

const TRIVIAL_ACKS = new Set([
  // Chinese
  '好', '好的', '好哒', '行', '可以', '嗯', '嗯嗯', '是的', '对', '对的', '继续', '开始', '开始吧', '做吧', '来吧', '收到', '明白', '了解', '谢谢', '感谢', '没问题', '确认', '同意',
  // English
  'ok', 'okay', 'k', 'kk', 'yes', 'yep', 'yeah', 'yup', 'no', 'nope', 'go', 'continue', 'proceed', 'lgtm', 'thx', 'thanks', 'sure', 'fine', 'done', 'agreed', 'confirm', 'start',
  // Russian
  'ок', 'окей', 'да', 'нет', 'хорошо', 'ладно', 'продолжай', 'дальше', 'поехали', 'спасибо', 'согласен',
  // Japanese
  'はい', 'いいよ', '了解', 'オッケー', 'okです', '続けて', '進めて', 'ありがとう', '確認', '承知',
])

const SLASH_COMMAND_LINE = /^\/[A-Za-z0-9:_-]+(?:\s+[^\n]*)?$/

/**
 * Determine whether the current composer draft should be polished or skipped.
 * Mirrors slash-exec / shell-exec parsing rules so commands and trivial acks never waste tokens.
 */
export function classifyPolishInput(
  segments: readonly PolishSegment[],
  stagedImages: readonly PolishStagedImageSummary[] = [],
): { ok: true } | { ok: false; reason: PromptPolishSkipReason } {
  const hasAttachments = segments.some((s) => s.type !== 'text') || stagedImages.length > 0
  const plainText = segments
    .filter((s): s is Extract<PolishSegment, { type: 'text' }> => s.type === 'text')
    .map((s) => s.text)
    .join('')
  const trimmed = plainText.trim()

  if (!trimmed && !hasAttachments) {
    return { ok: false, reason: 'empty' }
  }

  // `!cmd` / `!!cmd` shell commands (matches `parseShellInput` in shell-exec.ts)
  if (!hasAttachments && /^!!?\s*\S/.test(trimmed)) {
    return { ok: false, reason: 'shell' }
  }

  // Pure `/slash` command (no attachments, single line starting with /command, excluding filesystem paths like `/usr/bin/foo` or `/home/a/b`)
  if (!hasAttachments && !trimmed.includes('\n') && SLASH_COMMAND_LINE.test(trimmed)) {
    const firstToken = trimmed.split(/\s+/)[0] || ''
    // A path has a second slash (e.g. `/src/app.ts`); slash commands have only the leading `/` (e.g. `/compact`, `/skill:foo`).
    const isFilePath = firstToken.slice(1).includes('/')
    const rest = trimmed.slice(firstToken.length).trim()
    // Short slash command invocation (e.g. `/compact`, `/export html`, `/name my-chat`) — never rewrite.
    // Long free-form prompt after a command (e.g. `/skill:review please check...` > 40 chars) may still be rewritten?
    // Keep conservative: any pure slash command without multi-sentence prose skips polish.
    if (!isFilePath && rest.length <= 40) {
      return { ok: false, reason: 'slash' }
    }
  }

  if (!hasAttachments) {
    const normalized = trimmed
      .toLowerCase()
      .replace(/[.,!?;:~。，！？；：～、…\s]+$/g, '')
      .replace(/^[.,!?;:~。，！？；：～、…\s]+/g, '')
    if (!normalized) return { ok: false, reason: 'empty' }
    if (TRIVIAL_ACKS.has(normalized)) {
      return { ok: false, reason: 'too_short' }
    }
    if (normalized.length <= 2) {
      return { ok: false, reason: 'too_short' }
    }
  }

  // Only attachments/images without any user text: require at least a brief cue so model does not hallucinate intent.
  if (!trimmed && hasAttachments) {
    return { ok: false, reason: 'too_short' }
  }

  return { ok: true }
}

/** Choose a collision-free anchor prefix not present anywhere in the draft. */
function chooseAnchorPrefix(allText: string): string {
  const base = 'PI'
  if (!allText.includes(`[[${base}_`)) return base
  for (let n = 1; n < 100; n++) {
    const candidate = `PIX${n}`
    if (!allText.includes(`[[${candidate}_`)) return candidate
  }
  return `PIX${Date.now().toString(36).toUpperCase()}`
}

function describeAttachment(seg: Extract<PolishSegment, { type: 'file' | 'clipboard-image' }>): string {
  if (seg.type === 'clipboard-image') {
    return `clipboard-image: ${seg.name || seg.path}`
  }
  const att: PolishAttachmentMeta = seg.attachment
  const loc =
    att.kind === 'line-ref' && att.line != null
      ? att.endLine != null && att.endLine !== att.line
        ? `${att.path}:L${att.line}-L${att.endLine}`
        : `${att.path}:L${att.line}`
      : att.path
  const snippet = att.snippet ? ` | snippet: ${att.snippet.replace(/\s+/g, ' ').trim().slice(0, 220)}` : ''
  return `${att.kind || 'file'}: ${loc}${snippet}`
}

const TRACE_LINE_PATTERNS: RegExp[] = [
  /^\s+at\s+\S+/, // JS / Java / C# stack frame
  /^\s*File\s+"[^"]+",\s+line\s+\d+/, // Python traceback frame
  /^\s*Traceback\s*\(most recent call last\):/, // Python traceback header
  /^\s*(?:Caused by|Error|TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|AggregateError|UnhandledPromiseRejection|Exception|panic:|[A-Z][A-Za-z0-9_]*Error|[A-Z][A-Za-z0-9_]*Exception)\b.*[:(]/,
  /^\s*ERR_[A-Z0-9_]+/,
  /^\s*\d+\s*\|\s+/, // Rust / TS / Vitest code frame line
  /^\s*(?:-->|note:|error\[E\d+\]:)/, // Rust compiler diagnostic
]

function isStackTraceLine(line: string): boolean {
  return TRACE_LINE_PATTERNS.some((re) => re.test(line))
}

function protectCodeAndTracesInText(
  text: string,
  prefix: string,
  counters: { code: number; trace: number },
  anchors: EncodedAnchorEntry[],
  isLeadingChunk: boolean,
): string {
  // Phase 1: protect fenced code blocks with >= 3 lines (or >= 120 chars).
  // Short single-line fences are also protected when fenced with triple backticks to preserve exact code.
  const fencedRegex = /```([A-Za-z0-9_+.#-]*)[ \t]*\r?\n([\s\S]*?)```/g
  let afterFences = ''
  let lastIdx = 0
  let match: RegExpExecArray | null
  while ((match = fencedRegex.exec(text)) !== null) {
    const full = match[0]
    const lang = (match[1] || 'code').trim()
    const body = match[2] || ''
    const lineCount = body.split(/\r?\n/).length
    if (lineCount >= 2 || body.length >= 80) {
      afterFences += text.slice(lastIdx, match.index)
      const id = ++counters.code
      const token = `[[${prefix}_CODE_${id}]]`
      const firstNonEmpty =
        body
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean)
          ?.slice(0, 90) || ''
      anchors.push({
        token,
        kind: 'code',
        rawText: full,
        leading: isLeadingChunk && match.index === 0 && afterFences.trim().length === 0,
        legend: `${token} => ${lang} code block (${lineCount} lines${firstNonEmpty ? `, starts with "${firstNonEmpty}"` : ''})`,
      })
      afterFences += token
      lastIdx = match.index + full.length
    }
  }
  afterFences += text.slice(lastIdx)

  // Phase 2: protect contiguous multi-line stack trace blocks (>= 3 matching lines).
  const lines = afterFences.split(/\r?\n/)
  const outLines: string[] = []
  let i = 0
  while (i < lines.length) {
    if (isStackTraceLine(lines[i])) {
      let j = i + 1
      let matchedCount = 1
      while (j < lines.length) {
        const line = lines[j]
        if (isStackTraceLine(line)) {
          matchedCount += 1
          j += 1
        } else if (line.trim() === '' && j + 1 < lines.length && isStackTraceLine(lines[j + 1])) {
          j += 1
        } else {
          break
        }
      }
      if (matchedCount >= 3) {
        const rawBlock = lines.slice(i, j).join('\n')
        const id = ++counters.trace
        const token = `[[${prefix}_TRACE_${id}]]`
        const head = lines[i].trim().slice(0, 100)
        anchors.push({
          token,
          kind: 'trace',
          rawText: rawBlock,
          leading: isLeadingChunk && i === 0 && outLines.length === 0,
          legend: `${token} => stack trace (${j - i} lines, header: "${head}")`,
        })
        outLines.push(token)
        i = j
        continue
      }
    }
    outLines.push(lines[i])
    i += 1
  }
  return outLines.join('\n')
}

/** Extract inline code tokens (`foo`, paths like `src/a/b.ts`, flags `--foo`) for fidelity checks. */
export function extractProtectedSymbols(text: string): string[] {
  const found = new Set<string>()
  // Backtick inline code
  for (const m of text.matchAll(/`([^`\r\n]{1,120})`/g)) {
    const val = m[1].trim()
    if (val) found.add(val)
  }
  // File paths with extension or multi-segment slash path (exclude plain English word pairs like "save/restore" or "read/write")
  for (const m of text.matchAll(/(?:^|[\s([{'",])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?::L?\d+(?:-L?\d+)?)?)/g)) {
    const val = m[1].replace(/[.,;:!?)'"]+$/, '')
    if (!val || val.startsWith('http://') || val.startsWith('https://')) continue
    const slashCount = (val.match(/\//g) || []).length
    const hasPathSignal =
      slashCount >= 2 ||
      /\.[A-Za-z0-9]{1,8}(?::L?\d+(?:-L?\d+)?)?$/.test(val) ||
      /^\.?\.?\//.test(val) ||
      /^(?:src|packages|scripts|e2e|docs|apps|tests?|lib|dist|out|node_modules)\//i.test(val) ||
      /[_-]/.test(val)
    if (hasPathSignal) {
      found.add(val)
    }
  }
  return [...found]
}

/**
 * Encode Composer segments into an LLM-safe prompt string with lossless anchors.
 */
export function encodePolishDraft(segments: readonly PolishSegment[]): EncodedPolishDraft {
  const combinedRaw = segments.map((s) => (s.type === 'text' ? s.text : '')).join('\n')
  const prefix = chooseAnchorPrefix(combinedRaw)
  const anchors: EncodedAnchorEntry[] = []
  const counters = { att: 0, code: 0, trace: 0 }
  let encoded = ''
  let proseChars = 0

  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx]
    if (seg.type === 'text') {
      const protectedText = protectCodeAndTracesInText(
        seg.text,
        prefix,
        counters,
        anchors,
        encoded.trim().length === 0,
      )
      // Count prose chars excluding newly introduced anchor placeholders.
      const proseOnly = protectedText.replace(new RegExp(`\\[\\[${prefix}_(?:CODE|TRACE)_\\d+\\]\\]`, 'g'), '')
      proseChars += proseOnly.trim().length
      encoded += protectedText
    } else {
      const id = ++counters.att
      const token = `[[${prefix}_ATT_${id}]]`
      const leading = encoded.trim().length === 0
      anchors.push({
        token,
        kind: 'attachment',
        segment: seg,
        leading,
        legend: `${token} => ${describeAttachment(seg)}`,
      })
      if (encoded && !/[\s\n]$/.test(encoded)) encoded += ' '
      encoded += token
      const next = segments[idx + 1]
      if (next?.type === 'text' && next.text && !/^[\s\n.,!?;:，。！？；：]/.test(next.text)) {
        encoded += ' '
      }
    }
  }

  return {
    prefix,
    encodedText: encoded.trim(),
    anchors,
    anchorLegend: anchors.map((a) => a.legend),
    originalSymbols: extractProtectedSymbols(combinedRaw),
    proseChars,
  }
}

/**
 * Extract optional `<analysis>...</analysis>` pre-rewrite reasoning produced by Deep mode.
 * Never written into the composer editor; shown only in the collapsible preview panel.
 */
export function extractPolishAnalysis(raw: string, streaming = false): string {
  const text = raw.replace(/\r\n/g, '\n')
  const openIdx = text.indexOf('<analysis>')
  if (openIdx < 0) return ''
  let body = text.slice(openIdx + '<analysis>'.length)
  const closeIdx = body.indexOf('</analysis>')
  if (closeIdx >= 0) {
    body = body.slice(0, closeIdx)
  } else if (streaming) {
    // Hide a partially streamed closing tag fragment like `</anal` at the tail.
    body = body.replace(/<\/(?:a(?:n(?:a(?:l(?:y(?:s(?:i(?:s)?)?)?)?)?)?)?)?$/, '')
  }
  return streaming ? body.replace(/^\n+/, '') : body.trim()
}

/**
 * Strip `<polished>...</polished>` wrapper (and any preceding `<analysis>...</analysis>` block)
 * or accidental outer code fences. Works both for streaming partial text and completed output.
 */
export function extractPolishedBody(raw: string, streaming = false): string {
  let text = raw.replace(/\r\n/g, '\n')
  const openIdx = text.indexOf('<polished>')
  if (openIdx >= 0) {
    text = text.slice(openIdx + '<polished>'.length)
    const closeIdx = text.indexOf('</polished>')
    if (closeIdx >= 0) {
      text = text.slice(0, closeIdx)
    } else if (streaming) {
      // Hide a partially streamed closing tag prefix like `</pol` at the very end.
      text = text.replace(/<\/(?:p(?:o(?:l(?:i(?:s(?:h(?:e(?:d)?)?)?)?)?)?)?)?$/, '')
    }
  } else {
    // Deep mode streams `<analysis>...</analysis>` before `<polished>`: never leak analysis into the polished body!
    const analysisOpen = text.indexOf('<analysis>')
    if (analysisOpen >= 0) {
      const analysisClose = text.indexOf('</analysis>', analysisOpen)
      if (analysisClose < 0) {
        return ''
      }
      const afterAnalysis = text.slice(analysisClose + '</analysis>'.length)
      if (streaming) {
        const trimmedAfter = afterAnalysis.trimStart()
        if (!trimmedAfter || /^<(?:p(?:o(?:l(?:i(?:s(?:h(?:e(?:d)?)?)?)?)?)?)?)?$/.test(trimmedAfter)) {
          return ''
        }
      }
      text = afterAnalysis
    } else if (streaming) {
      // Suppress partial opening tag prefix `<a`, `<anal`, `<p`, `<pol`, etc.
      const trimmedStart = text.trimStart()
      if (
        /^<(?:p(?:o(?:l(?:i(?:s(?:h(?:e(?:d)?)?)?)?)?)?)?|a(?:n(?:a(?:l(?:y(?:s(?:i(?:s)?)?)?)?)?)?)?)?$/.test(
          trimmedStart,
        )
      ) {
        return ''
      }
    }
  }

  if (!streaming) {
    // Strip accidental outer markdown fence wrapping the entire output (only when not a protected code block).
    const trimmed = text.trim()
    const fenceMatch = /^```(?:markdown|md|text|txt)?[ \t]*\n([\s\S]*?)\n```$/i.exec(trimmed)
    if (fenceMatch) {
      text = fenceMatch[1]
    }
  }

  return streaming ? text.replace(/^\n+/, '') : text.trim()
}

function segmentPreviewLabel(seg: Extract<PolishSegment, { type: 'file' | 'clipboard-image' }>): string {
  if (seg.type === 'clipboard-image') return `@${seg.name || 'image'}`
  const att = seg.attachment
  if (att.kind === 'line-ref' && att.line != null) {
    const range = att.endLine != null && att.endLine !== att.line ? `${att.line}-${att.endLine}` : `${att.line}`
    return `@${att.name || att.path}:${range}`
  }
  return `@${att.name || att.path}`
}

/**
 * Decode model output back into Composer `Segment[]` with guaranteed 100% lossless recovery
 * of every attachment chip, fenced code block, and stack trace.
 */
export function decodePolishedSegments(rawOutput: string, plan: EncodedPolishDraft): DecodedPolishResult {
  const body = extractPolishedBody(rawOutput, false)
  const anchorMap = new Map<string, EncodedAnchorEntry>()
  for (const entry of plan.anchors) {
    anchorMap.set(entry.token, entry)
  }

  const seenTokens = new Set<string>()
  const deduplicatedAnchors: string[] = []
  const strippedUnknownAnchors: string[] = []

  // Match any anchor-shaped token matching our prefix (including hallucinated indices).
  const tokenPattern = new RegExp(`\\[\\[${plan.prefix}_(?:ATT|CODE|TRACE)_[A-Za-z0-9_]+\\]\\]`, 'g')
  const segments: PolishSegment[] = []

  const pushText = (chunk: string) => {
    if (!chunk) return
    const last = segments.at(-1)
    if (last && last.type === 'text') {
      last.text += chunk
    } else {
      segments.push({ type: 'text', text: chunk })
    }
  }

  let cursor = 0
  let m: RegExpExecArray | null
  while ((m = tokenPattern.exec(body)) !== null) {
    const token = m[0]
    pushText(body.slice(cursor, m.index))
    cursor = m.index + token.length

    const entry = anchorMap.get(token)
    if (!entry) {
      strippedUnknownAnchors.push(token)
      continue
    }
    if (seenTokens.has(token)) {
      deduplicatedAnchors.push(token)
      continue
    }
    seenTokens.add(token)

    if (entry.kind === 'attachment' && entry.segment) {
      segments.push(entry.segment)
    } else if (entry.rawText != null) {
      pushText(entry.rawText)
    }
  }
  pushText(body.slice(cursor))

  // Recover any anchor dropped by the model (hard zero-loss invariant).
  const recoveredAnchors: string[] = []
  const missingLeadingAtts: EncodedAnchorEntry[] = []
  const missingTrailingAtts: EncodedAnchorEntry[] = []
  const missingBlocks: EncodedAnchorEntry[] = []

  for (const entry of plan.anchors) {
    if (seenTokens.has(entry.token)) continue
    recoveredAnchors.push(entry.token)
    if (entry.kind === 'attachment') {
      if (entry.leading) missingLeadingAtts.push(entry)
      else missingTrailingAtts.push(entry)
    } else {
      missingBlocks.push(entry)
    }
  }

  // Prepend missing leading attachments in original order.
  if (missingLeadingAtts.length > 0) {
    const prefixSegs: PolishSegment[] = []
    for (const entry of missingLeadingAtts) {
      if (entry.segment) {
        prefixSegs.push(entry.segment)
        prefixSegs.push({ type: 'text', text: ' ' })
      }
    }
    segments.unshift(...prefixSegs)
  }

  // Append missing non-leading attachments in original order.
  for (const entry of missingTrailingAtts) {
    if (!entry.segment) continue
    const last = segments.at(-1)
    if (last && (last.type !== 'text' || (last.text.length > 0 && !/[\s\n]$/.test(last.text)))) {
      pushText(' ')
    }
    segments.push(entry.segment)
  }

  // Append missing fenced code blocks / stack traces separated by blank line.
  for (const entry of missingBlocks) {
    if (entry.rawText == null) continue
    const last = segments.at(-1)
    if (last && (last.type !== 'text' || last.text.trim().length > 0)) {
      pushText(last.type === 'text' && last.text.endsWith('\n') ? '\n' : '\n\n')
    }
    pushText(entry.rawText)
  }

  // Normalize adjacent text segments and trim outer whitespace on boundary text segments.
  const merged: PolishSegment[] = []
  for (const seg of segments) {
    if (seg.type === 'text') {
      if (!seg.text) continue
      const prev = merged.at(-1)
      if (prev && prev.type === 'text') {
        prev.text += seg.text
      } else {
        merged.push({ type: 'text', text: seg.text })
      }
    } else {
      merged.push(seg)
    }
  }
  if (merged[0]?.type === 'text') {
    merged[0].text = merged[0].text.replace(/^\s+/, '')
    if (!merged[0].text) merged.shift()
  }
  const lastMerged = merged.at(-1)
  if (lastMerged?.type === 'text') {
    lastMerged.text = lastMerged.text.replace(/\s+$/, '')
    if (!lastMerged.text) merged.pop()
  }

  const previewText = merged
    .map((seg) => (seg.type === 'text' ? seg.text : segmentPreviewLabel(seg)))
    .join('')

  return {
    segments: merged,
    previewText,
    recoveredAnchors,
    deduplicatedAnchors,
    strippedUnknownAnchors,
  }
}

/** Render human-readable analysis preview (replacing anchors with @name / [code]). */
export function renderPolishAnalysisText(rawStream: string, plan: EncodedPolishDraft, streaming = false): string {
  const body = extractPolishAnalysis(rawStream, streaming)
  if (!body) return ''
  const map = new Map<string, string>()
  for (const entry of plan.anchors) {
    if (entry.kind === 'attachment' && entry.segment) {
      map.set(entry.token, segmentPreviewLabel(entry.segment))
    } else if (entry.kind === 'code') {
      map.set(entry.token, '[code block]')
    } else {
      map.set(entry.token, '[stack trace]')
    }
  }
  const tokenPattern = new RegExp(`\\[\\[${plan.prefix}_(?:ATT|CODE|TRACE)_\\d+\\]\\]`, 'g')
  const replaced = body.replace(tokenPattern, (tok) => map.get(tok) ?? '')
  return streaming
    ? replaced.replace(
        new RegExp(`\\[\\[(?:${plan.prefix}(?:_(?:A(?:T(?:T)?)?|C(?:O(?:D(?:E)?)?)?|T(?:R(?:A(?:C(?:E)?)?)?)?)(?:_\\d*)?)?)?\\]?$`),
        '',
      )
    : replaced
}

/** Render streaming text into human-readable preview (replacing anchors with @name / [code]). */
export function renderStreamingPreviewText(rawStream: string, plan: EncodedPolishDraft): string {
  const body = extractPolishedBody(rawStream, true)
  const map = new Map<string, string>()
  for (const entry of plan.anchors) {
    if (entry.kind === 'attachment' && entry.segment) {
      map.set(entry.token, segmentPreviewLabel(entry.segment))
    } else if (entry.kind === 'code') {
      map.set(entry.token, '[code block]')
    } else {
      map.set(entry.token, '[stack trace]')
    }
  }
  const tokenPattern = new RegExp(`\\[\\[${plan.prefix}_(?:ATT|CODE|TRACE)_\\d+\\]\\]`, 'g')
  // Also trim incomplete anchor fragment at stream tail (e.g. `[[PI_ATT_`) to avoid visual flicker.
  return body
    .replace(tokenPattern, (tok) => map.get(tok) ?? '')
    .replace(new RegExp(`\\[\\[(?:${plan.prefix}(?:_(?:A(?:T(?:T)?)?|C(?:O(?:D(?:E)?)?)?|T(?:R(?:A(?:C(?:E)?)?)?)?)(?:_\\d*)?)?)?\\]?$`), '')
}

/** Detect dominant language of user draft prose, falling back to UI language. */
export function detectDraftLanguage(text: string, fallbackUiLang: string): PolishLanguage {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\[\[[A-Z0-9_]+\]\]/g, ' ')

  const kana = (cleaned.match(/[\u3040-\u30ff\uff66-\uff9f]/g) || []).length
  const cjk = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length
  const cyrillic = (cleaned.match(/[\u0400-\u04ff]/g) || []).length
  const latin = (cleaned.match(/[A-Za-z]/g) || []).length

  if (kana >= 2 || (kana >= 1 && cjk > 0)) return 'ja'
  if (cyrillic >= 3 && cyrillic >= latin * 0.35) return 'ru'
  if (cjk >= 2) return 'zh'
  if (latin >= 3) return 'en'

  const norm = (fallbackUiLang || '').toLowerCase()
  if (norm.startsWith('zh')) return 'zh'
  if (norm.startsWith('ja')) return 'ja'
  if (norm.startsWith('ru')) return 'ru'
  return 'en'
}

/**
 * Post-rewrite anti-hallucination check: find backtick/path-like symbols introduced by the model
 * that did not appear in the original draft, attachments, or provided reference context.
 */
export function detectInventedSymbols(
  polishedText: string,
  allowedCorpus: string,
): string[] {
  const candidateSymbols = extractProtectedSymbols(polishedText)
  if (candidateSymbols.length === 0) return []
  const lowerCorpus = allowedCorpus.toLowerCase()
  const invented: string[] = []
  for (const sym of candidateSymbols) {
    // Ignore purely generic keywords or very short tokens (<= 2 chars).
    if (sym.length <= 2) continue
    // Path or dotted/snake/camel identifier heuristic: check case-insensitive substring presence in corpus.
    const looksSpecific = /[/.:\\_-]/.test(sym) || /[a-z][A-Z]/.test(sym)
    if (!looksSpecific) continue
    if (!lowerCorpus.includes(sym.toLowerCase())) {
      invented.push(sym)
    }
  }
  return invented
}

export interface DiffToken {
  type: 'equal' | 'add' | 'del'
  text: string
}

/** Lightweight token-level LCS diff (handles CJK char-by-char and Latin word-by-word) for inline review. */
export function computeCompactDiff(before: string, after: string): DiffToken[] {
  if (before === after) return before ? [{ type: 'equal', text: before }] : []
  const tokenize = (s: string): string[] =>
    s.match(/[\u4e00-\u9fff\u3040-\u30ff]|[A-Za-z0-9_./:@-]+|\s+|[^\sA-Za-z0-9_./:@\u4e00-\u9fff\u3040-\u30ff]+/g) || []

  const a = tokenize(before)
  const b = tokenize(after)

  // Guard O(N*M) memory for very long texts: fall back to line-level or whole-block diff.
  if (a.length * b.length > 160_000) {
    return [
      ...(before ? [{ type: 'del' as const, text: before }] : []),
      ...(after ? [{ type: 'add' as const, text: after }] : []),
    ]
  }

  const n = a.length
  const m = b.length
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const raw: DiffToken[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ type: 'equal', text: a[i++] })
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ type: 'del', text: a[i++] })
    } else {
      raw.push({ type: 'add', text: b[j++] })
    }
  }
  while (i < n) raw.push({ type: 'del', text: a[i++] })
  while (j < m) raw.push({ type: 'add', text: b[j++] })

  // Coalesce adjacent tokens of the same type.
  const merged: DiffToken[] = []
  for (const tok of raw) {
    const prev = merged.at(-1)
    if (prev && prev.type === tok.type) prev.text += tok.text
    else merged.push({ ...tok })
  }
  return merged
}
