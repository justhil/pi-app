import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { AppEvent } from '@shared/app-events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handlePrompt } from './handlers/worker-handlers-turn'
import {
  handleSessionEvent,
  resetCompletionTurnTracking,
  resetSessionEventTracking,
} from './worker-session-events'
import type { SessionEventDeps } from './worker-session-events'
import { st } from './worker-runtime'
import { createDesktopStatusBarHost } from './desktop-status-bar-host'

const expandedSkill = `<skill name="demo-skill" location="/skills/demo-skill/SKILL.md">
References are relative to /skills/demo-skill.

# Demo

Secret skill body.
</skill>

explain this`

type SessionEventHarness = {
  dependencies: SessionEventDeps
  emittedEvents: AppEvent[]
  getAgentTurnActive: () => boolean
  getCurrentRunId: () => string
  getCurrentTurnId: () => string
  setLeafId: (leafId: string | null) => void
}

function createSessionEventHarness(): SessionEventHarness {
  const emittedEvents: AppEvent[] = []
  let sequence = 0
  let agentTurnActive = false
  let currentRunId = 'run-old'
  let currentTurnId = 'turn-old'
  let leafId: string | null = 'entry-before-message'

  const dependencies: SessionEventDeps = {
    baseEvent: () => ({
      seq: ++sequence,
      workspaceId: '/workspace',
      sessionId: 'session-1',
      sessionFile: '/workspace/session.jsonl',
      runId: currentRunId,
      turnId: currentTurnId,
      timestamp: sequence,
    }),
    emit: (event) => emittedEvents.push(event),
    getSession: () =>
      ({
        sessionManager: {
          getLeafId: () => leafId,
        },
      }) as never,
    getSessionModelKey: () => 'provider/model',
    getUiBridge: () => null,
    isAgentTurnActive: () => agentTurnActive,
    setAgentTurnActive: (value) => {
      agentTurnActive = value
    },
    setPromptPreflightActive: () => {},
    setCurrentRunId: (runId) => {
      currentRunId = runId
    },
    setCurrentTurnId: (turnId) => {
      currentTurnId = turnId
    },
    nextSeq: () => ++sequence,
  }

  return {
    dependencies,
    emittedEvents,
    getAgentTurnActive: () => agentTurnActive,
    getCurrentRunId: () => currentRunId,
    getCurrentTurnId: () => currentTurnId,
    setLeafId: (nextLeafId) => {
      leafId = nextLeafId
    },
  }
}

describe('worker session event lifecycle', () => {
  beforeEach(() => {
    delete process.env.PI_AUDIO_TRACE
    resetSessionEventTracking()
    resetCompletionTurnTracking()
  })

  it('forwards pi auto-retry start and end as retry events', () => {
    const harness = createSessionEventHarness()

    handleSessionEvent(
      { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: 'Request timed out.' } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent({ type: 'auto_retry_end', success: true, attempt: 1 } as AgentSessionEvent, harness.dependencies)

    const retries = harness.emittedEvents.filter((event) => event.type === 'retry')
    expect(retries).toMatchObject([
      { phase: 'start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: 'Request timed out.', sessionFile: '/workspace/session.jsonl' },
      { phase: 'end', attempt: 1 },
    ])
  })

  it('should_publish_fresh_run_identity_when_agent_starts', () => {
    const harness = createSessionEventHarness()

    handleSessionEvent({ type: 'agent_start' } as AgentSessionEvent, harness.dependencies)

    const runningEvent = harness.emittedEvents.find(
      (event) => event.type === 'run' && event.phase === 'running',
    )
    expect(runningEvent).toMatchObject({
      runId: harness.getCurrentRunId(),
      turnId: harness.getCurrentTurnId(),
    })
    expect(runningEvent).not.toMatchObject({ runId: 'run-old' })
    expect(runningEvent).not.toMatchObject({ turnId: 'turn-old' })
  })

  it('should_preserve_provisional_run_identity_when_agent_starts', () => {
    const harness = createSessionEventHarness()
    harness.dependencies.setCurrentRunId('run-provisional')
    harness.dependencies.setCurrentTurnId('turn-provisional')
    harness.dependencies.setAgentTurnActive(true)

    handleSessionEvent({ type: 'agent_start' } as AgentSessionEvent, harness.dependencies)

    expect(harness.getCurrentRunId()).toBe('run-provisional')
    expect(harness.getCurrentTurnId()).toBe('turn-provisional')
    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'run',
        phase: 'running',
        runId: 'run-provisional',
        turnId: 'turn-provisional',
      }),
    )
  })

  it('should_wait_for_agent_settled_before_emitting_terminal_run_event', async () => {
    const harness = createSessionEventHarness()
    harness.dependencies.setAgentTurnActive(true)

    handleSessionEvent(
      { type: 'agent_end', messages: [], willRetry: false } as AgentSessionEvent,
      harness.dependencies,
    )

    expect(
      harness.emittedEvents.filter(
        (event) =>
          event.type === 'run' &&
          (event.phase === 'idle' || event.phase === 'failed' || event.phase === 'cancelled'),
      ),
    ).toEqual([])
    expect(harness.getAgentTurnActive()).toBe(true)

    handleSessionEvent({ type: 'agent_settled' } as AgentSessionEvent, harness.dependencies)
    await Promise.resolve()

    expect(
      harness.emittedEvents.filter(
        (event) =>
          event.type === 'run' &&
          (event.phase === 'idle' || event.phase === 'failed' || event.phase === 'cancelled'),
      ),
    ).toEqual([expect.objectContaining({ type: 'run', phase: 'idle' })])
    expect(harness.getAgentTurnActive()).toBe(false)
    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({ type: 'completion', outcome: 'success', settled: true }),
    )
  })

  it('does not emit completion while queued follow-up is still draining', async () => {
    const harness = createSessionEventHarness()
    handleSessionEvent(
      { type: 'queue_update', steering: [], followUp: ['next'] } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent({ type: 'agent_start' } as AgentSessionEvent, harness.dependencies)
    handleSessionEvent(
      { type: 'agent_end', messages: [], willRetry: false } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent({ type: 'agent_settled' } as AgentSessionEvent, harness.dependencies)
    await Promise.resolve()
    expect(harness.emittedEvents.filter((event) => event.type === 'completion')).toEqual([])
  })

  it('emits sanitized completion previews from the current turn', async () => {
    const harness = createSessionEventHarness()
    handleSessionEvent({ type: 'agent_start' } as AgentSessionEvent, harness.dependencies)
    handleSessionEvent(
      {
        type: 'message_start',
        message: { role: 'user', content: [{ type: 'text', text: '修 C:\\Users\\admin\\secret.env' }] },
      } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent(
      {
        type: 'message_end',
        message: { role: 'assistant', content: [{ type: 'text', text: '已处理 sk-abcdefghijklmnopqrstuvwxyz' }] },
      } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent(
      { type: 'agent_end', messages: [], willRetry: false } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent({ type: 'agent_settled' } as AgentSessionEvent, harness.dependencies)
    await Promise.resolve()
    const completion = harness.emittedEvents.find((event) => event.type === 'completion')
    expect(completion).toMatchObject({ outcome: 'success', settled: true })
    expect(completion && 'promptPreview' in completion ? completion.promptPreview : '').not.toContain('secret.env')
    expect(completion && 'responsePreview' in completion ? completion.responsePreview : '').not.toContain('sk-')
  })

  it('routes a batch once to background tasks, never to chat or the completion preview', async () => {
    const { dependencies, emittedEvents } = createSessionEventHarness()
    const host = createDesktopStatusBarHost({ ...dependencies, projectDir: '/workspace' })
    dependencies.captureAdapterCustomMessage = host.captureCustomMessage
    const message = {
      role: 'custom' as const, customType: 'background-exit', display: true, timestamp: 1,
      content: '2 background tasks finished: echoed script',
      details: [
        { id: 'bg_1', command: 'echo one', status: 'exited', exitCode: 0 },
        { id: 'bg_2', command: 'echo two', status: 'exited', exitCode: 1 },
      ],
    }
    try {
      handleSessionEvent({ type: 'agent_start' } as AgentSessionEvent, dependencies)
      handleSessionEvent({
        type: 'message_end', message: { ...message, customType: 'other-notice', content: 'real notice' },
      }, dependencies)
      handleSessionEvent({ type: 'message_start', message }, dependencies)
      handleSessionEvent({ type: 'message_end', message }, dependencies)
      handleSessionEvent({ type: 'agent_settled' } as AgentSessionEvent, dependencies)
      await Promise.resolve()
      expect(emittedEvents.filter((e) => e.type === 'message')).toMatchObject([
        { role: 'assistant', phase: 'end', text: 'real notice' },
      ])
      expect(emittedEvents.find((e) => e.type === 'completion')).toMatchObject({ responsePreview: 'real notice' })
      const updates = emittedEvents.filter((e) => e.type === 'background_tasks')
      expect(updates).toHaveLength(1)
      expect(updates[0].tasks).toEqual(expect.arrayContaining(message.details.map((task) => expect.objectContaining(task))))
    } finally {
      host.dispose()
    }
  })

  it('should_display_skill_command_when_sdk_expands_skill_block', () => {
    const harness = createSessionEventHarness()

    handleSessionEvent(
      {
        type: 'message_start',
        message: { role: 'user', content: [{ type: 'text', text: expandedSkill }] },
      } as AgentSessionEvent,
      harness.dependencies,
    )

    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'message',
        role: 'user',
        phase: 'start',
        text: '/skill:demo-skill explain this',
      }),
    )
  })

  it('normalizes expanded skill prompts in queue projections', () => {
    const harness = createSessionEventHarness()

    handleSessionEvent(
      {
        type: 'queue_update',
        steering: [expandedSkill],
        followUp: [expandedSkill],
      } as AgentSessionEvent,
      harness.dependencies,
    )

    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'queue',
        steering: ['/skill:demo-skill explain this'],
        followUp: ['/skill:demo-skill explain this'],
      }),
    )
  })

  it('should_forward_delivered_queued_user_message_start_with_text', () => {
    const harness = createSessionEventHarness()

    handleSessionEvent(
      {
        type: 'message_start',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'queued follow-up' }],
        },
      } as AgentSessionEvent,
      harness.dependencies,
    )

    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'message',
        role: 'user',
        phase: 'start',
        text: 'queued follow-up',
      }),
    )
  })

  it('preserves structured details from tool progress updates', () => {
    const harness = createSessionEventHarness()
    const details = {
      mode: 'parallel',
      progress: [{ agent: 'scout', status: 'running', toolCount: 3 }],
    }

    handleSessionEvent(
      {
        type: 'tool_execution_update',
        toolCallId: 'subagent-call-1',
        toolName: 'subagent',
        partialResult: {
          content: [{ type: 'text', text: '1 agent running' }],
          details,
        },
      } as unknown as AgentSessionEvent,
      harness.dependencies,
    )

    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'tool',
        phase: 'update',
        toolCallId: 'subagent-call-1',
        details,
      }),
    )
  })

  it('should_expose_running_child_session_file_when_subagent_progress_updates', () => {
    const harness = createSessionEventHarness()

    handleSessionEvent(
      {
        type: 'tool_execution_update',
        toolCallId: 'subagent-call-1',
        toolName: 'subagent',
        partialResult: {
          content: [{ type: 'text', text: '1 agent running' }],
          details: {
            mode: 'single',
            runId: 'a87a8307',
            results: [
              {
                agent: 'scout',
                progress: {
                  index: 0,
                  status: 'running',
                },
              },
            ],
          },
        },
      } as unknown as AgentSessionEvent,
      harness.dependencies,
    )

    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'tool',
        phase: 'update',
        details: expect.objectContaining({
          results: [
            expect.objectContaining({
              sessionFile: expect.stringMatching(
                /session[\\/]a87a8307[\\/]run-0[\\/]session\.jsonl$/,
              ),
            }),
          ],
        }),
      }),
    )
  })

  it('should_keep_repeated_deltas_in_cumulative_state_before_snapshot', () => {
    const harness = createSessionEventHarness()
    handleSessionEvent(
      {
        type: 'message_start',
        message: { role: 'assistant', content: [] },
      } as unknown as AgentSessionEvent,
      harness.dependencies,
    )

    for (const delta of ['ha', 'ha']) {
      handleSessionEvent(
        {
          type: 'message_update',
          message: { role: 'assistant', content: [] },
          assistantMessageEvent: { type: 'text_delta', delta },
        } as unknown as AgentSessionEvent,
        harness.dependencies,
      )
    }
    handleSessionEvent(
      {
        type: 'message_update',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'haha' }],
        },
        assistantMessageEvent: { type: 'text_end', content: 'haha' },
      } as AgentSessionEvent,
      harness.dependencies,
    )

    const textChunks = harness.emittedEvents
      .filter(
        (event) =>
          event.type === 'message' &&
          event.phase === 'delta' &&
          event.contentKind === 'text',
      )
      .map((event) => (event.type === 'message' ? event.text : undefined))

    expect(textChunks).toEqual(['ha', 'ha'])
  })

  it('should_emit_only_new_suffix_when_assistant_snapshot_grows', () => {
    const harness = createSessionEventHarness()
    handleSessionEvent(
      {
        type: 'message_start',
        message: { role: 'assistant', content: [] },
      } as unknown as AgentSessionEvent,
      harness.dependencies,
    )

    for (const text of ['Hel', 'Hello', 'Hello!']) {
      handleSessionEvent(
        {
          type: 'message_update',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text }],
          },
          assistantMessageEvent: { type: 'text_delta', delta: text.slice(-1) },
        } as AgentSessionEvent,
        harness.dependencies,
      )
    }

    const textChunks = harness.emittedEvents
      .filter(
        (event) =>
          event.type === 'message' &&
          event.phase === 'delta' &&
          event.contentKind === 'text',
      )
      .map((event) => (event.type === 'message' ? event.text : undefined))

    expect(textChunks).toEqual(['Hel', 'lo', '!'])
  })

  it('should_use_post_persist_leaf_for_completed_message_identity', async () => {
    const harness = createSessionEventHarness()

    handleSessionEvent(
      {
        type: 'message_end',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'hello' }],
        },
      } as AgentSessionEvent,
      harness.dependencies,
    )
    harness.setLeafId('entry-for-user-message')
    await Promise.resolve()

    expect(harness.emittedEvents).toContainEqual(
      expect.objectContaining({
        type: 'message',
        role: 'user',
        phase: 'end',
        sessionEntryId: 'entry-for-user-message',
      }),
    )
  })

  it('should_release_provisional_busy_state_when_prompt_is_consumed_without_agent_start', async () => {
    const originalSession = st.session
    const originalAgentTurnActive = st.agentTurnActive
    const originalPromptPreflightActive = st.promptPreflightActive
    const originalRunId = st.currentRunId
    const originalTurnId = st.currentTurnId
    const replies: Record<string, unknown>[] = []

    try {
      st.session = {
        isStreaming: false,
        sessionFile: '/workspace/session.jsonl',
        prompt: vi.fn().mockResolvedValue(undefined),
      } as never
      st.agentTurnActive = false
      st.promptPreflightActive = false
      st.currentRunId = ''
      st.currentTurnId = ''

      await handlePrompt(
        { type: 'prompt', text: '/extension-command' },
        (payload) => replies.push(payload),
      )

      expect(replies).toContainEqual({ type: 'prompt-done' })
      await vi.waitFor(() => {
        expect(st.agentTurnActive).toBe(false)
        expect(st.promptPreflightActive).toBe(false)
      })
      expect(st.currentRunId).toMatch(/^run-/)
      expect(st.currentTurnId).toMatch(/^turn-/)
    } finally {
      st.session = originalSession
      st.agentTurnActive = originalAgentTurnActive
      st.promptPreflightActive = originalPromptPreflightActive
      st.currentRunId = originalRunId
      st.currentTurnId = originalTurnId
    }
  })

  it('should_emit_file_event_for_direct_edit_using_start_args_and_suppress_nested_codemode_tool_rows', () => {
    const harness = createSessionEventHarness()

    // Direct edit: Pi SDK puts `args` on tool_execution_start, NOT tool_execution_end
    handleSessionEvent(
      {
        type: 'tool_execution_start',
        toolCallId: 'edit-1',
        toolName: 'edit',
        args: { path: 'src/direct.ts', edits: [{ oldText: 'a', newText: 'b' }] },
      } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent(
      {
        type: 'tool_execution_end',
        toolCallId: 'edit-1',
        toolName: 'edit',
        result: { content: [{ type: 'text', text: 'ok' }], details: { patch: '--- a/src/direct.ts\n+++ b/src/direct.ts\n@@ -1 +1 @@\n-a\n+b\n' } },
        isError: false,
      } as AgentSessionEvent,
      harness.dependencies,
    )

    // Codemode with nested edit carrying parentToolCallId
    handleSessionEvent(
      {
        type: 'tool_execution_start',
        toolCallId: 'cm-1',
        toolName: 'codemode',
        args: { code: 'await tools.edit(...)' },
      } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent(
      {
        type: 'tool_execution_start',
        toolCallId: 'cm-1/1',
        toolName: 'edit',
        args: { path: 'src/nested.ts', edits: [{ oldText: 'old', newText: 'n1\nn2' }] },
        parentToolCallId: 'cm-1',
      } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent(
      {
        type: 'tool_execution_end',
        toolCallId: 'cm-1/1',
        toolName: 'edit',
        result: {
          content: [{ type: 'text', text: 'ok' }],
          details: { patch: '--- a/src/nested.ts\n+++ b/src/nested.ts\n@@ -1 +1,2 @@\n-old\n+n1\n+n2\n' },
        },
        isError: false,
        parentToolCallId: 'cm-1',
      } as AgentSessionEvent,
      harness.dependencies,
    )
    handleSessionEvent(
      {
        type: 'tool_execution_end',
        toolCallId: 'cm-1',
        toolName: 'codemode',
        result: {
          content: [{ type: 'text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\nok' }],
          details: {
            calls: [
              { id: 'cm-1/1', name: 'edit', args: '{"path":"src/nested.ts"...', status: 'ok', durationMs: 5 },
            ],
          },
        },
        isError: false,
      } as AgentSessionEvent,
      harness.dependencies,
    )

    const toolEvents = harness.emittedEvents.filter((e) => e.type === 'tool')
    expect(toolEvents.some((e) => e.toolCallId === 'cm-1/1')).toBe(false)

    const cmEnd = toolEvents.find((e) => e.toolCallId === 'cm-1' && e.phase === 'end')
    expect(cmEnd?.details).toMatchObject({
      calls: [
        expect.objectContaining({
          id: 'cm-1/1',
          path: 'src/nested.ts',
          additions: 2,
          deletions: 1,
        }),
      ],
    })

    const fileEvents = harness.emittedEvents.filter((e) => e.type === 'file')
    expect(fileEvents.map((e) => e.path)).toEqual(['src/direct.ts', 'src/nested.ts'])
  })
})
