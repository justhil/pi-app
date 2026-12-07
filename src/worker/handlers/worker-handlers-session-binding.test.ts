import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionManager, type AgentSession } from '@earendil-works/pi-coding-agent'
import { handleLoadsession, handleSetmodel } from './worker-handlers-session'
import { st, type WorkerModelRuntime } from '../worker-runtime'

const originalState = { ...st }

afterEach(() => { Object.assign(st, originalState) })

describe('handleLoadsession', () => {
  function installSession() {
    const sessionManager = SessionManager.inMemory('/workspace')
    const previousLeaf = sessionManager.appendMessage({
      role: 'user', content: 'previous task', timestamp: 1,
    })
    const promptLeaf = sessionManager.appendMessage({
      role: 'user', content: 'new task', timestamp: 2,
    })
    const refreshContext = vi.fn()
    st.session = {
      sessionFile: '/sessions/active.jsonl',
      sessionManager,
      refreshContext,
      isStreaming: false,
      thinkingLevel: 'medium',
    } as unknown as AgentSession
    return { sessionManager, previousLeaf, promptLeaf, refreshContext }
  }

  it.each([
    { active: true, streaming: false, force: false },
    { active: false, streaming: true, force: false },
    { active: true, streaming: false, force: true },
  ])('preserves the running branch during a same-session rebind (%j)', async ({ active, streaming, force }) => {
    const { sessionManager, previousLeaf, promptLeaf, refreshContext } = installSession()
    st.agentTurnActive = active
    Object.assign(st.session!, { isStreaming: streaming })
    const reply = vi.fn()

    await handleLoadsession({ sessionFile: '/sessions/active.jsonl', leafId: previousLeaf, force }, reply)

    expect(sessionManager.getLeafId()).toBe(promptLeaf)
    expect(sessionManager.buildSessionContext().messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: 'new task' }),
    ]))
    expect(refreshContext).not.toHaveBeenCalled()
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ type: 'loadSession-done', leafId: promptLeaf }))
  })

  it('preserves a running branch when the cached rewind points to an empty context', async () => {
    const { sessionManager, promptLeaf, refreshContext } = installSession()
    st.agentTurnActive = true

    await handleLoadsession({ sessionFile: '/sessions/active.jsonl', leafId: null }, vi.fn())

    expect(sessionManager.getLeafId()).toBe(promptLeaf)
    expect(refreshContext).not.toHaveBeenCalled()
  })

  it('still applies an explicit rewind to an idle session', async () => {
    const { sessionManager, previousLeaf, refreshContext } = installSession()
    st.agentTurnActive = false

    await handleLoadsession({ sessionFile: '/sessions/active.jsonl', leafId: previousLeaf }, vi.fn())

    expect(sessionManager.getLeafId()).toBe(previousLeaf)
    expect(refreshContext).toHaveBeenCalledOnce()
  })

  it('returns updated leafId from setModel and never rolls back over model_change on a stale pre-switch leafId', async () => {
    const sessionManager = SessionManager.inMemory('/workspace')
    const rewoundLeaf = sessionManager.appendMessage({
      role: 'user',
      content: 'rewound prompt',
      timestamp: 1,
    })
    const current = { provider: 'CloseAI', id: 'old-model' }
    const nextModel = { provider: 'CloseAI', id: 'new-model' }
    const refreshContext = vi.fn()
    st.modelRuntime = {
      getModel: vi.fn(() => nextModel),
      getModels: vi.fn(() => [nextModel]),
      getAvailable: vi.fn(async () => [nextModel]),
      refresh: vi.fn(async () => ({ providers: [] })),
    } as unknown as WorkerModelRuntime
    st.session = {
      sessionFile: '/sessions/active.jsonl',
      sessionManager,
      refreshContext,
      isStreaming: false,
      thinkingLevel: 'medium',
      get model() {
        return current
      },
      setModel: async (m: { provider: string; id: string }) => {
        Object.assign(current, m)
        sessionManager.appendModelChange(m.provider, m.id)
      },
    } as unknown as AgentSession
    st.agentTurnActive = false

    const setModelReply = vi.fn()
    await handleSetmodel({ provider: 'CloseAI', modelId: 'new-model' }, setModelReply)

    const modelChangeLeaf = sessionManager.getLeafId()
    expect(modelChangeLeaf).not.toBe(rewoundLeaf)
    expect(setModelReply).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'setModel-done',
        modelId: 'CloseAI/new-model',
        leafId: modelChangeLeaf,
      }),
    )

    // Even if a stale pre-setModel leaf override arrives on prompt send, do not orphan model_change!
    const loadReply = vi.fn()
    await handleLoadsession({ sessionFile: '/sessions/active.jsonl', leafId: rewoundLeaf }, loadReply)

    expect(sessionManager.getLeafId()).toBe(modelChangeLeaf)
    expect(refreshContext).not.toHaveBeenCalled()
    expect(loadReply).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'loadSession-done',
        model: 'CloseAI/new-model',
        leafId: modelChangeLeaf,
      }),
    )
  })
})
