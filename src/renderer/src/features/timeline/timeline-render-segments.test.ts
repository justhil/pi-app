import { describe, expect, it } from 'vitest'
import { budgetedTailRows, buildTimelineRenderWindow, rowsForTurns, splitTimelineRenderSegments, sliceHistoryForViewport, STEADY_TIMELINE_BLOCKS, turnsForRows } from './timeline-render-segments'
import type { TimelineItem } from '@renderer/stores/ui-store-types'

describe('splitTimelineRenderSegments', () => {
  it('bounds long live turns and dense Markdown without truncating any row', () => {
    const rows: TimelineItem[] = Array.from({ length: 96 }, (_, n) => ({
      id: String(n), type: n ? 'assistant-message' : 'user-message', text: 'x'.repeat(6000), timestamp: n,
    }))
    const { history, liveHead } = splitTimelineRenderSegments(rows, { streamingAssistantId: '95' })
    expect(liveHead).toHaveLength(32)
    expect([...history, ...liveHead]).toEqual(rows)
    expect(budgetedTailRows(history, history.length, 18, 8000)).toBe(1)
    expect(budgetedTailRows(history, history.length, 18, 100)).toBe(1)
  })

  it('keeps live head from last user when streaming', () => {
    const items: TimelineItem[] = [
      { id: '1', type: 'assistant-message', text: 'old', timestamp: 1 },
      { id: '2', type: 'user-message', text: 'q', timestamp: 2 },
      { id: '3', type: 'assistant-message', text: '...', timestamp: 3 },
    ]
    const { history, liveHead } = splitTimelineRenderSegments(items, { streamingAssistantId: '3' })
    expect(history.map((i) => i.id)).toEqual(['1'])
    expect(liveHead.map((i) => i.id)).toEqual(['2', '3'])
  })
})

describe('default display window', () => {
  const tools = (count: number): TimelineItem[] => Array.from({ length: count }, (_, i) => ({
    id: 't' + i, type: 'tool-call', toolPhase: 'end', timestamp: i,
  }))
  const prompt: TimelineItem = { id: 'q', type: 'user-message', text: 'question', timestamp: 0 }
  const windowFor = (items: TimelineItem[], running = false) => {
    const segments = splitTimelineRenderSegments(items, { streamingAssistantId: null, agentRunning: running })
    return buildTimelineRenderWindow(segments, segments.history.length, STEADY_TIMELINE_BLOCKS, !running)
  }

  it('counts an open tool sequence as flat rows until prose seals it across the live split', () => {
    const items = [prompt, ...tools(90)]
    const open = windowFor(items, true)
    expect(open.displayItems).toHaveLength(STEADY_TIMELINE_BLOCKS)
    expect(open.visibleItems).toEqual(items.slice(-STEADY_TIMELINE_BLOCKS))
    expect(open.renderCount).toBe(STEADY_TIMELINE_BLOCKS - 32)
    const reply: TimelineItem = { id: 'a', type: 'assistant-message', text: 'result', timestamp: 91 }
    const sealed = windowFor([...items, reply], true)
    expect(sealed.displayItems.map(b => b.kind)).toEqual(['single', 'tool-group', 'single'])
    expect(sealed.visibleItems).toEqual([...items, reply])
  })

  it('keeps whole recent turns within the text budget and bounds a single huge group', () => {
    const reply: TimelineItem = { id: 'a', type: 'assistant-message', text: 'x'.repeat(9000), timestamp: 12 }
    const dense = windowFor([prompt, reply, { ...prompt, id: 'q2' }, ...tools(80), { ...reply, id: 'a2' }])
    expect(dense.visibleItems[0].id).toBe('q2')
    expect(dense.renderCount).toBe(82)
    expect(dense.displayItems).toHaveLength(3)
    expect(windowFor([prompt, ...tools(2000)]).renderCount).toBe(384)
    expect(windowFor([prompt, { ...reply, text: 'x'.repeat(20000) }]).renderCount).toBe(1)
  })
})

describe('sliceHistoryForViewport', () => {
  it('takes tail window of history only', () => {
    const h = [1, 2, 3, 4, 5].map((n) => ({ id: String(n), type: 'assistant-message' as const, text: '', timestamp: n }))
    expect(sliceHistoryForViewport(h, 2).map((i) => i.id)).toEqual(['4', '5'])
  })
})
describe('turn-based window', () => {
  const u = { type: 'user-message' }
  const a = { type: 'assistant-message' }
  const t = { type: 'tool-call' }
  // preamble, then 3 turns: [u a] [u t t t a] [u a]
  const history = [a, u, a, u, t, t, t, a, u, a]

  it('counts rows covering the last N user turns, whole turns only', () => {
    expect(rowsForTurns(history, 1)).toBe(2)
    expect(rowsForTurns(history, 2)).toBe(7)
    expect(rowsForTurns(history, 3)).toBe(9)
    expect(rowsForTurns(history, 10)).toBe(10)
    expect(rowsForTurns(history, 0)).toBe(0)
  })

  it('finds how many turns include a row', () => {
    expect(turnsForRows(history, 1)).toBe(1)
    expect(turnsForRows(history, 4)).toBe(2) // a tool call inside turn 2
    expect(turnsForRows(history, 10)).toBe(4) // preamble → all turns + 1
    expect(rowsForTurns(history, turnsForRows(history, 4))).toBeGreaterThanOrEqual(4)
  })
})
