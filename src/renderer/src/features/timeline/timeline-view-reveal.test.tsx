import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'
import { requestTimelineViewEntry } from './timeline-view-jump'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { clearSessionHistoryCache } from '@renderer/lib/session-history'
import { bumpSessionHydrateEpoch } from '@renderer/lib/session-shell'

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

let scrollIntoView: ReturnType<typeof vi.fn>

beforeEach(() => {
  clearSessionHistoryCache()
  const items: TimelineItem[] = []
  for (let i = 0; i < TOTAL; i++) items.push(message(i, i % 2 === 0 ? 'user' : 'assistant'))
  useUIStore.setState({
    currentWorkspace: '/tmp/proj',
    historySessionFile: '/tmp/proj/s.jsonl',
    timelineItems: items.slice(TAIL_START),
    historyTotalCount: TOTAL,
    historyLoadedCount: TOTAL - TAIL_START,
    olderUserAnchors: undefined,
    historyLoading: false,
    streamingAssistantId: null,
    optimisticPendingUserText: null,
    agentTurnBootstrapping: false,
    runState: { status: 'idle' } as never,
    sessionRuntimeRunning: {},
    workerLiveSnapshot: { status: 'idle' } as never,
  })
  vi.mocked(ipcClient.invoke).mockClear()
  scrollIntoView = vi.fn()
  const orig = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = scrollIntoView as unknown as (arg?: boolean | ScrollIntoViewOptions) => void
  return () => {
    Element.prototype.scrollIntoView = orig
  }
})

describe('Timeline view-entry reveal', () => {
  it('expands the render window and scrolls to a loaded target outside it', async () => {
    render(<Timeline />)
    act(() => requestTimelineViewEntry('entry-45'))

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    const target = scrollIntoView.mock.contexts[0] as HTMLElement
    expect(target?.dataset?.sessionEntryId).toBe('entry-45')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', container: 'nearest' })
  })

  it('fetches missing history and reveals a target older than the loaded tail', async () => {
    const chunk: TimelineItem[] = [
      message(1, 'user'),
      message(2, 'assistant'),
      message(3, 'user'),
      message(4, 'assistant'),
      message(5, 'user'),
      message(6, 'assistant'),
    ]
    vi.mocked(ipcClient.invoke).mockResolvedValue({
      items: chunk,
      totalCount: TOTAL,
      sourceCount: chunk.length,
    } as never)

    render(<Timeline />)
    act(() => requestTimelineViewEntry('entry-3'))

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect(ipcClient.invoke).toHaveBeenCalledWith(
      'session.getMessages',
      expect.objectContaining({ leafId: 'entry-3' }),
    )
    const storeItems = useUIStore.getState().timelineItems
    expect(storeItems.some((it) => it.sessionEntryId === 'entry-3')).toBe(true)
    const target = scrollIntoView.mock.contexts[0] as HTMLElement
    expect(target?.dataset?.sessionEntryId).toBe('entry-3')
  })

  it('loads only the missing source interval and rebases it on a growing live tail', async () => {
    const target = message(38, 'user')
    const reply = message(39, 'assistant')
    useUIStore.setState({ olderUserAnchors: [{ entryId: 'entry-38', sourceIndex: 38, preview: 'message-38' }] })
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ items: [reply, message(40, 'user')], sourceCount: 2, totalCount: TOTAL + 1 })
      .mockResolvedValueOnce({ items: [target, reply], sourceCount: 2, totalCount: TOTAL + 1 })
    render(<Timeline />)
    act(() => requestTimelineViewEntry('entry-38'))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect(vi.mocked(ipcClient.invoke).mock.calls.map(([, args]) => args)).toEqual([
      { sessionFile: '/tmp/proj/s.jsonl', workspaceId: '/tmp/proj', offset: 20, limit: 2 },
      { sessionFile: '/tmp/proj/s.jsonl', workspaceId: '/tmp/proj', offset: 21, limit: 2 },
    ])
    const state = useUIStore.getState()
    expect(state.timelineItems.slice(0, 3).map((it) => it.sessionEntryId)).toEqual(['entry-38', 'entry-39', 'entry-40'])
    expect(state.historyTotalCount - state.historyLoadedCount).toBe(38)
  })

  it('discards an indexed jump if the branch is refreshed during the fetch', async () => {
    useUIStore.setState({ olderUserAnchors: [{ entryId: 'entry-38', sourceIndex: 38, preview: 'message-38' }] })
    vi.mocked(ipcClient.invoke).mockImplementationOnce(async () => {
      bumpSessionHydrateEpoch('/tmp/proj/s.jsonl')
      return { items: [message(38, 'user'), message(39, 'assistant')], sourceCount: 2, totalCount: TOTAL }
    })
    render(<Timeline />)
    await act(async () => requestTimelineViewEntry('entry-38'))
    expect(ipcClient.invoke).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(useUIStore.getState().historyLoadedCount).toBe(TOTAL - TAIL_START)
  })

  it('a later jump wins even when the first disk request is still in flight', async () => {
    let finishFirst!: (page: { items: TimelineItem[]; totalCount: number }) => void
    vi.mocked(ipcClient.invoke).mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve }))
      .mockResolvedValue({ items: [message(7, 'user')], totalCount: TOTAL })
    render(<Timeline />)
    // Finish the initial two-frame window growth; it must not incidentally retry a lost jump.
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    act(() => requestTimelineViewEntry('entry-3'))
    act(() => requestTimelineViewEntry('entry-7'))
    await act(async () => finishFirst({ items: [message(3, 'user')], totalCount: TOTAL }))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect((scrollIntoView.mock.contexts.at(-1) as HTMLElement).dataset.sessionEntryId).toBe('entry-7')
    expect(useUIStore.getState().timelineItems.some((it) => it.sessionEntryId === 'entry-3')).toBe(false)
  })

  it('allows another history jump after cancelling a pending load with the wheel', async () => {
    let resolveFetch: (v: { items: TimelineItem[]; totalCount: number; sourceCount: number }) => void
    vi.mocked(ipcClient.invoke).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }) as never,
    )

    render(<Timeline />)
    act(() => requestTimelineViewEntry('entry-3'))

    // User wheel interaction arrives while the read-only fetch is still pending.
    act(() => {
      const el = document.querySelector('.overlay-scroll-pane')
      el?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -120 }))
    })

    await act(async () => {
      resolveFetch!({ items: [message(3, 'user')], totalCount: TOTAL, sourceCount: 1 })
    })
    await new Promise((r) => setTimeout(r, 30))

    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(useUIStore.getState().timelineItems.some((it) => it.sessionEntryId === 'entry-3')).toBe(false)

    vi.mocked(ipcClient.invoke).mockResolvedValue({
      items: [message(7, 'user')], totalCount: TOTAL, sourceCount: 1,
    } as never)
    act(() => requestTimelineViewEntry('entry-7'))

    await waitFor(() => expect(ipcClient.invoke).toHaveBeenCalledWith(
      'session.getMessages', expect.objectContaining({ leafId: 'entry-7' }),
    ))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect((scrollIntoView.mock.contexts[0] as HTMLElement).dataset.sessionEntryId).toBe('entry-7')
  })

  it('yields to a newly sent message while the fetch is pending', async () => {
    let resolveFetch: (v: { items: TimelineItem[]; totalCount: number; sourceCount: number }) => void
    vi.mocked(ipcClient.invoke).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }) as never,
    )

    render(<Timeline />)
    act(() => requestTimelineViewEntry('entry-3'))

    // The user sends a new message while the fetch is pending.
    act(() => {
      const next = message(60, 'user')
      next.id = 'live-new'
      next.sessionEntryId = 'entry-60'
      useUIStore.getState().appendTimeline(next)
    })

    await act(async () => {
      resolveFetch!({ items: [message(3, 'user')], totalCount: TOTAL, sourceCount: 1 })
    })
    await new Promise((r) => setTimeout(r, 30))

    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})
