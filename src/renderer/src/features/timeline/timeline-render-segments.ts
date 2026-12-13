import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { buildTimelineDisplayItems, type TimelineRawItem } from './timeline-display-items'

const DEFAULT_LIVE_TAIL_MAX = 32
export const STEADY_TIMELINE_BLOCKS = 48
const MAX_DEFAULT_HISTORY = STEADY_TIMELINE_BLOCKS * 8

/**
 * Split displayed timeline into stable history vs live tail (Paseo head/tail render model lite).
 * Keep the active tail together, but put the older part of a giant turn in pageable history.
 */
export function splitTimelineRenderSegments(
  items: TimelineItem[],
  opts: { streamingAssistantId: string | null; agentRunning?: boolean },
): { history: TimelineItem[]; liveHead: TimelineItem[] } {
  const streaming = !!opts.streamingAssistantId || opts.agentRunning
  if (!streaming || items.length === 0) {
    return { history: items, liveHead: [] }
  }

  let liveStart = Math.max(0, items.length - DEFAULT_LIVE_TAIL_MAX)
  for (let i = items.length - 1; i >= liveStart; i--) {
    if (items[i].type === 'user-message') {
      liveStart = i
      break
    }
  }
  return {
    history: items.slice(0, liveStart),
    liveHead: items.slice(liveStart),
  }
}

/** A single dense Markdown response can cost more than dozens of collapsed tools.
 * Budget whole rows; never split Markdown, and always keep the newest row. */
export function budgetedTailRows(items: TimelineItem[], requested: number, maxRows: number, maxChars: number): number {
  const limit = Math.min(items.length, requested, maxRows)
  let chars = 0
  let wholeTurn = 0
  for (let n = 0; n < limit; n++) {
    const item = items[items.length - 1 - n]
    if (item.type === 'assistant-message') chars += item.text?.length ?? 0
    if (n > 0 && chars > maxChars) return wholeTurn || n
    if (item.type === 'user-message') wholeTurn = n + 1
  }
  return limit < requested && wholeTurn ? wholeTurn : limit
}

/** Project once, across the history/live boundary. A sealed activity costs one block
 * even when tool calls alternate with thinking. An open tail still costs one per row. */
export function buildTimelineRenderWindow(
  { history, liveHead }: { history: TimelineItem[]; liveHead: TimelineItem[] },
  requestedRows: number,
  rowBudget: number,
  turnSettled: boolean,
) {
  const steady = rowBudget === STEADY_TIMELINE_BLOCKS
  // Keep the switch commit cheap; explicit reveals and jumps use raw row offsets.
  const count = rowBudget < STEADY_TIMELINE_BLOCKS
    ? budgetedTailRows(history, requestedRows, Math.max(0, rowBudget - liveHead.length), 8_000)
    : Math.min(history.length, requestedRows, steady ? MAX_DEFAULT_HISTORY : rowBudget)
  const tail = sliceHistoryForViewport(history, count)
  const visibleItems = liveHead.length ? tail.concat(liveHead) : tail
  const displayItems = buildTimelineDisplayItems(visibleItems as unknown as TimelineRawItem[], { turnSettled })
  const full = { visibleItems, displayItems, renderCount: count }
  if (!steady) return full

  let chars = 0
  let wholeTurn = -1
  let first = 0
  for (let i = displayItems.length - 1; i >= 0; i--) {
    const block = displayItems[i]
    if (block.sourceIndex >= count) continue // Always mount the live tail, never split streamed text.
    const item = block.kind === 'single' ? block.item : null
    if (item?.type === 'assistant-message') chars += String(item.text ?? '').length
    const cost = displayItems.length - i
    if (cost > 1 && (cost > STEADY_TIMELINE_BLOCKS || chars > 14_000)) {
      first = i + 1
      break
    }
    if (item?.type === 'user-message') wholeTurn = i
  }
  if ((first > 0 || count < requestedRows) && wholeTurn >= 0) first = wholeTurn
  if (!first) return full
  const skip = Math.min(count, displayItems[first].sourceIndex)
  return { visibleItems: visibleItems.slice(skip), displayItems: displayItems.slice(first), renderCount: count - skip }
}

export function sliceHistoryForViewport(history: TimelineItem[], renderCount: number): TimelineItem[] {
  if (renderCount <= 0) return []
  return history.slice(Math.max(0, history.length - renderCount))
}
/**
 * Rows of `history` (from the end) that hold its last `turns` user turns: everything from
 * the `turns`-th last user message on. Fewer turns than asked → the whole history.
 */
export function rowsForTurns(history: readonly { type: string }[], turns: number): number {
  if (turns <= 0) return 0
  let seen = 0
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].type === 'user-message' && ++seen === turns) return history.length - i
  }
  return history.length
}

/**
 * Adaptive turn reveal step when scrolling upward into history:
 * - Never splits a user turn in half (always reveals at least 1 full turn).
 * - Advances up to `maxTurnsStep` turns while keeping newly revealed rows within `rowBudget`.
 *   Short chat turns (2 rows each) reveal a full `maxTurnsStep` (e.g. 10 turns = 20 rows),
 *   whereas heavy tool-call turns (25-40 rows each) reveal 2-3 turns per batch so main-thread
 *   layout stays smooth instead of mounting 250+ DOM nodes in a single frame.
 */
export function nextTurnWindowStep(
  history: readonly { type: string }[],
  currentTurns: number,
  maxTurnsStep: number,
  rowBudget = 56,
): number {
  const stepCap = Math.max(1, maxTurnsStep)
  const currentRows = rowsForTurns(history, currentTurns)
  let bestTurns = currentTurns + 1
  for (let add = 1; add <= stepCap; add++) {
    const candidateTurns = currentTurns + add
    const candidateRows = rowsForTurns(history, candidateTurns)
    const addedRows = candidateRows - currentRows
    bestTurns = candidateTurns
    if (candidateRows >= history.length) break
    if (addedRows >= rowBudget) break
  }
  return bestTurns
}

/**
 * Turns needed so the window includes the row `rows` from the end (view jumps): count user
 * messages from the turn that row belongs to through the end. A row before any user
 * message (session preamble) needs every turn plus one.
 */
export function turnsForRows(items: readonly { type: string }[], rows: number): number {
  const target = Math.max(0, items.length - rows)
  let start = -1
  for (let i = target; i >= 0; i--) {
    if (items[i]?.type === 'user-message') {
      start = i
      break
    }
  }
  let turns = 0
  for (let i = Math.max(0, start); i < items.length; i++) if (items[i].type === 'user-message') turns++
  return start < 0 ? turns + 1 : turns
}
