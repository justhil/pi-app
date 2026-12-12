import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { TimelineItem } from '@renderer/stores/ui-store-types'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({ items: [], totalCount: 0, sourceCount: 0 })) },
}))
vi.mock('@renderer/lib/session-rewind', () => ({ navigateSessionToEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/session-fork', () => ({ forkSessionFromEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/reload-current-session-data', () => ({
  reloadCurrentSessionData: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/session-chrome', () => ({
  useSessionChrome: () => ({ canStop: false, showSpinner: false, sessionKey: '/tmp/proj/s.jsonl' }),
}))

const message = (idx: number, role: 'user' | 'assistant'): TimelineItem =>
  ({
    id: `item-${idx}`,
    type: role === 'user' ? 'user-message' : 'assistant-message',
    text: `message-${idx}`,
    timestamp: idx * 1000,
    sessionEntryId: `entry-${idx}`,
  }) as TimelineItem

const TOTAL = 60
const TAIL_START = 40

function diskChunk(from: number, to: number): TimelineItem[] {
  const out: TimelineItem[] = []
  for (let i = from; i <= to; i++) out.push(message(i, i % 2 === 0 ? 'user' : 'assistant'))
  return out
}

function baseState(overrides: Record<string, unknown> = {}) {
  return {
    currentWorkspace: '/tmp/proj',
    historySessionFile: '/tmp/proj/s.jsonl',
    timelineItems: [] as TimelineItem[],
    historyTotalCount: TOTAL,
    historyLoadedCount: 0,
    historyLoading: false,
    streamingAssistantId: null,
    optimisticPendingUserText: null,
    agentTurnBootstrapping: false,
    runState: { status: 'idle' } as never,
    sessionRuntimeRunning: {},
    workerLiveSnapshot: { status: 'idle' } as never,
    ...overrides,
  }
}

let scrollIntoView: ReturnType<typeof vi.fn>

beforeEach(() => {
  useUIStore.setState(baseState())
  vi.mocked(ipcClient.invoke).mockClear()
  scrollIntoView = vi.fn()
  const origScroll = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = scrollIntoView as unknown as (arg?: boolean | ScrollIntoViewOptions) => void
  const origAnimate = Element.prototype.animate
  Element.prototype.animate = vi.fn(
    () => ({ finished: Promise.resolve(), cancel: vi.fn() }) as unknown as Animation,
  )
  return () => {
    Element.prototype.scrollIntoView = origScroll
    Element.prototype.animate = origAnimate
  }
})

async function flushRaf(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
  }
}

/** Find the scroll pane the timeline pins to, and mock its layout (jsdom has none). */
function mockScrollPane(height = 6000, clientHeight = 800): HTMLElement {
  const pane = document.querySelector('.timeline-scroll-with-dock-pane') as HTMLElement
  if (!pane) throw new Error('timeline scroll pane not rendered')
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => height })
  Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => clientHeight })
  return pane
}

describe('stream end + session switch-back follow behavior', () => {
  it('re-engages follow and pins to the latest when the stream ends while the user is near the bottom', async () => {
    // User watched history earlier (a view jump detached follow) but the viewport
    // is back at the bottom when the turn ends.
    useUIStore.setState(
      baseState({
        timelineItems: diskChunk(TAIL_START, TOTAL),
        historyLoadedCount: TOTAL - TAIL_START + 1,
        streamingAssistantId: 'item-60',
      }),
    )
    render(<Timeline />)
    const pane = mockScrollPane(6000, 800)
    pane.scrollTop = 5860 // 140px from the bottom — inside TIMELINE_NEAR_BOTTOM_PX

    // Detach follow the same way a view jump does.
    const { requestTimelineViewEntry } = await import('./timeline-view-jump')
    act(() => requestTimelineViewEntry('entry-50'))
    await flushRaf(2)

    // Turn finalizes: streaming stops and content grows (scrollHeight +200).
    act(() => {
      useUIStore.setState({ streamingAssistantId: null })
    })
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => 6200 })
    await flushRaf()

    // The viewport must be pinned to the NEW bottom (6200), not left at 5860.
    expect(pane.scrollTop).toBe(6200)
  })

  it('re-anchors to the latest when a switched-back session finishes loading', async () => {
    // Switch away: session file cleared, timeline emptied.
    useUIStore.setState(baseState({ historySessionFile: null, timelineItems: [], historyLoading: false }))
    render(<Timeline />)

    // Switch back over a cold path: skeleton first, then the tail lands.
    act(() => {
      useUIStore.setState({
        historySessionFile: '/tmp/proj/s.jsonl',
        timelineItems: [],
        historyLoading: true,
      })
    })
    act(() => {
      useUIStore.setState({
        timelineItems: diskChunk(TAIL_START, TOTAL),
        historyLoadedCount: TOTAL - TAIL_START + 1,
        historyLoading: false,
      })
    })
    const pane = mockScrollPane(6000, 800)
    pane.scrollTop = 0
    await flushRaf()

    // Entering the session pins to the latest content.
    expect(pane.scrollTop).toBe(6000)
  })

  it('falls back to the item-id anchor when the target row has no sessionEntryId', async () => {
    // Latest user message exists in the store but its sessionEntryId is empty
    // (optimistic placeholder never replaced). The tree node id matches the
    // item id, so the reveal plan says "covered" — but the row renders no
    // data-session-entry-id. The jump must still land via the item-id anchor.
    const items = [...diskChunk(TAIL_START, TOTAL - 1), {
      id: 'entry-60',
      type: 'user-message',
      text: 'latest question',
      timestamp: TOTAL * 1000,
    } as TimelineItem]
    useUIStore.setState(baseState({ timelineItems: items, historyLoadedCount: TOTAL - TAIL_START + 1 }))
    render(<Timeline />)

    const { requestTimelineViewEntry } = await import('./timeline-view-jump')
    act(() => requestTimelineViewEntry('entry-60'))
    await flushRaf(2)

    expect(scrollIntoView).toHaveBeenCalled()
    const target = scrollIntoView.mock.contexts[0] as HTMLElement
    expect(target?.dataset?.itemId).toBe('entry-60')
  })

  it('bounds the initial mount of a long turn, then reveals older rows on demand', async () => {
    const rows = [message(1, 'user'), ...Array.from({ length: 120 }, (_, i) => message(i + 2, 'assistant'))]
    useUIStore.setState(baseState({ timelineItems: rows, historyLoadedCount: rows.length, historyTotalCount: 900 }))
    const view = render(<Timeline />)
    const pane = mockScrollPane(6000, 800)
    await flushRaf()
    await flushRaf()
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('session.getMessages', expect.anything())
    expect(view.container.querySelector('[data-item-id="item-40"]')).toBeNull()
    expect(view.container.querySelector('[data-item-id="item-121"]')).not.toBeNull()
    pane.scrollTop = 50
    fireEvent.scroll(pane)
    await flushRaf()
    expect(view.container.querySelector('[data-item-id="item-40"]')).not.toBeNull()
    expect(useUIStore.getState().timelineItems).toHaveLength(121)
  })

  it('keeps the viewport position when older history finishes loading while the user scrolled', async () => {
    useUIStore.setState(
      baseState({
        timelineItems: diskChunk(TAIL_START, TOTAL),
        historyLoadedCount: TOTAL - TAIL_START + 1,
      }),
    )
    let resolveFetch: (v: unknown) => void = () => {}
    vi.mocked(ipcClient.invoke).mockImplementation(async (channel: string) => {
      if (channel === 'session.getMessages') {
        await new Promise<unknown>((r) => {
          resolveFetch = r
        })
        return { items: diskChunk(20, 39), sourceCount: 20, totalCount: TOTAL }
      }
      return { items: [], totalCount: 0, sourceCount: 0 }
    })

    render(<Timeline />)
    const pane = mockScrollPane(6000, 800)
    // Let the mount-time session-enter anchor settle before we start scrolling.
    await flushRaf()
    // User scrolls near the top: the scroll handler starts loading the older page.
    pane.scrollTop = 100
    fireEvent.scroll(pane)

    // While the fetch is in flight the user keeps scrolling (say into the
    // region that is about to be prepended). The anchor must preserve THIS
    // position, not the one captured when the load started.
    pane.scrollTop = 1500
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => 6600 })

    await act(async () => {
      resolveFetch({ items: diskChunk(20, 39), sourceCount: 20, totalCount: TOTAL })
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushRaf()

    // 1500 + growth(6600 - 6000). The old snapshot formula would land on 700.
    expect(pane.scrollTop).toBe(1500 + 600)
  })

  it('should_preserve_assistant_dom_tree_when_streaming_settles_and_when_text_follows_thinking', async () => {
    await import('./markdown-view')
    const userMsg: TimelineItem = {
      id: 'u-1',
      type: 'user-message',
      text: 'Explain streaming stability',
      timestamp: 1000,
      sessionEntryId: 'eu-1',
    } as TimelineItem
    const thinkingOnlyAssistant: TimelineItem = {
      id: 'a-1',
      type: 'assistant-message',
      text: '',
      thinkingText: 'Checking rendering paths...',
      timestamp: 1100,
    } as TimelineItem

    useUIStore.setState(
      baseState({
        timelineItems: [userMsg, thinkingOnlyAssistant],
        historyTotalCount: 2,
        historyLoadedCount: 2,
        streamingAssistantId: 'a-1',
      }),
    )

    const { container } = render(<Timeline />)
    await flushRaf(2)

    const thinkingNodeDuringThought = container.querySelector('[data-item-id="a-1"] button')
    expect(thinkingNodeDuringThought).not.toBeNull()

    // First prose token arrives after thinking: ThinkingChainBlock must stay mounted (no unmount/remount flash).
    act(() => {
      useUIStore.setState({
        timelineItems: [
          userMsg,
          {
            ...thinkingOnlyAssistant,
            text: 'Here is the stable answer paragraph.',
          } as TimelineItem,
        ],
      })
    })
    await flushRaf(3)

    const thinkingNodeWithProse = container.querySelector('[data-item-id="a-1"] button')
    const proseBodyWhileStreaming = container.querySelector('[data-item-id="a-1"] .timeline-text-body')
    expect(proseBodyWhileStreaming).not.toBeNull()
    expect(thinkingNodeWithProse).toBe(thinkingNodeDuringThought)

    // Stream settles: MessageHoverShell must not wrap/unwrap proseBody and remount the whole assistant DOM subtree.
    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [
          userMsg,
          {
            ...thinkingOnlyAssistant,
            text: 'Here is the stable answer paragraph.',
            sessionEntryId: 'ea-1',
          } as TimelineItem,
        ],
      })
    })
    await flushRaf(2)

    const proseBodyAfterSettle = container.querySelector('[data-item-id="a-1"] .timeline-text-body')
    expect(proseBodyAfterSettle).toBe(proseBodyWhileStreaming)
  })
})