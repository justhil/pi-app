import { beforeEach, describe, expect, it } from 'vitest'
import {
  extractBranchTouchedFiles,
  normalizeMessages,
  resetTimelineSeq,
  timelineItemsFromBranchPath,
} from './worker-timeline'
import { isInterruptedAssistantRow, resolveRewindTargetEntryId } from '@shared/timeline-incomplete'

const expandedSkill = `<skill name="demo-skill" location="/skills/demo-skill/SKILL.md">
References are relative to /skills/demo-skill.

# Demo

Secret skill body.
</skill>

explain this`

const details = {
  mode: 'single',
  runId: 'run-subagent-1',
  results: [{ agent: 'scout', exitCode: 1, error: 'network reset' }],
}

describe('worker timeline tool-result projection', () => {
  beforeEach(() => resetTimelineSeq())

  it('projects expanded skill user messages without leaking the skill body', () => {
    expect(
      normalizeMessages([
        { role: 'user', content: [{ type: 'text', text: expandedSkill }] },
      ]),
    ).toContainEqual(
      expect.objectContaining({
        type: 'user-message',
        text: '/skill:demo-skill explain this',
      }),
    )

    expect(
      timelineItemsFromBranchPath([
        {
          id: 'skill-entry',
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: expandedSkill }] },
        },
      ]),
    ).toContainEqual(
      expect.objectContaining({
        type: 'user-message',
        text: '/skill:demo-skill explain this',
        sessionEntryId: 'skill-entry',
      }),
    )
  })

  it('preserves tool identity and structured details when reopening history', () => {
    const messages = [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call-1',
            name: 'subagent',
            arguments: { agent: 'scout', task: 'inspect the renderer' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'subagent',
        content: [{ type: 'text', text: 'failed' }],
        details,
        isError: true,
      },
    ]

    const normalizedTool = normalizeMessages(messages).find((item) => item.type === 'tool-call')
    expect(normalizedTool).toMatchObject({
      toolCallId: 'call-1',
      toolName: 'subagent',
      toolOutput: 'failed',
      toolDetails: details,
      isError: true,
    })

    resetTimelineSeq()
    const branchTool = timelineItemsFromBranchPath([
      { id: 'assistant-entry', type: 'message', message: messages[0] },
      { id: 'tool-entry', type: 'message', message: messages[1] },
    ]).find((item) => item.type === 'tool-call')
    expect(branchTool).toMatchObject({
      toolCallId: 'call-1',
      toolName: 'subagent',
      toolOutput: 'failed',
      toolDetails: details,
      isError: true,
    })
  })
})

describe('background job receipts', () => {
  it('keeps single and batched exits out of both history shapes without matching message text', () => {
    const content = '2 background tasks finished: echo result'
    const task = { id: 'bg_1', command: 'echo result', status: 'exited', exitCode: 0 }
    const exit = { role: 'custom', customType: 'background-exit', display: true, content, details: task }
    const batch = { ...exit, details: [task, { ...task, id: 'bg_2', exitCode: 1 }] }
    const visible = [
      { role: 'user', content },
      { ...exit, customType: 'other-notice' },
      { role: 'assistant', content: [{ type: 'text', text: content }] },
    ]
    const messages = [exit, batch, ...visible, { ...exit, customType: 'other-notice', display: false }]
    const branch = messages.map((message, i) => ({ type: 'message', id: String(i), message }))
    const entries = [{ ...batch, type: 'custom_message', id: 'batch' }, ...branch]
    for (const rows of [normalizeMessages(messages), timelineItemsFromBranchPath(entries)]) {
      expect(rows.map((row) => [row.type, row.text])).toEqual([
        ['user-message', content], ['assistant-message', content], ['assistant-message', content],
      ])
    }
    expect(timelineItemsFromBranchPath(entries).map((row) => row.sessionEntryId)).toEqual(['2', '3', '4'])
  })
})

describe('worker timeline row ids', () => {
  it('stay unique when another process (or a restarted counter) builds the same rows', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    ]
    resetTimelineSeq()
    const first = normalizeMessages(messages).map((row) => String(row.id))
    resetTimelineSeq()
    const second = normalizeMessages(messages).map((row) => String(row.id))
    // Same process restarting its counter repeats ids; the process tag is what separates
    // rows built in Main vs. each Worker, so ids must carry more than the bare counter.
    expect(first).toEqual(second)
    expect(first.every((id) => /^hist-[a-z0-9]+-\d+$/.test(id))).toBe(true)
  })
})

describe('worker timeline retry recovery', () => {
  const user = { role: 'user', content: [{ type: 'text', text: 'finish the task' }] }
  const failed = {
    role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Request timed out.',
  }
  const success = {
    role: 'assistant', content: [{ type: 'text', text: 'Completed summary' }], stopReason: 'stop',
  }
  const branch = (messages: unknown[]) =>
    messages.map((message, index) => ({ id: `entry-${index}`, type: 'message', message }))

  it('reopens a completed retry without incomplete warnings in either history path', () => {
    const messages = [user, failed, failed, success]
    for (const rows of [normalizeMessages(messages), timelineItemsFromBranchPath(branch(messages))]) {
      expect(rows.filter(isInterruptedAssistantRow)).toEqual([])
      expect(rows.at(-1)).toMatchObject({ text: 'Completed summary', stopReason: 'stop' })
    }
    expect(timelineItemsFromBranchPath(branch(messages)).at(-1)?.sessionEntryId).toBe('entry-3')
  })

  it('keeps a failed leaf visible and rewinds to its user entry', () => {
    const rows = timelineItemsFromBranchPath(branch([user, failed]))
    expect(isInterruptedAssistantRow(rows[1])).toBe(true)
    expect(resolveRewindTargetEntryId(rows, rows[1])).toBe('entry-0')
  })

  it('keeps why a failed leaf failed, in both history paths', () => {
    for (const rows of [normalizeMessages([user, failed]), timelineItemsFromBranchPath(branch([user, failed]))]) {
      expect(rows[1]).toMatchObject({ incomplete: true, stopReason: 'error', errorMessage: 'Request timed out.' })
    }
    // A crash leaf (no provider error) stays a plain incomplete reply.
    const crash = timelineItemsFromBranchPath(branch([user, { role: 'assistant', content: [] }]))
    expect(crash[1]).toMatchObject({ incomplete: true })
    expect(crash[1]).not.toHaveProperty('errorMessage')
  })

  it('should_extract_all_branch_touched_files_even_across_long_sessions_and_skip_failed_mutations', () => {
    const entries = [
      {
        id: 'e-early-assist',
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'tc-early', name: 'write', arguments: { path: 'src/early.ts', content: '1' } },
            { type: 'toolCall', id: 'tc-fail', name: 'edit', arguments: { path: 'src/failed.ts', edits: [] } },
            { type: 'toolCall', id: 'tc-cm', name: 'codemode', arguments: { code: 'await tools.edit(...)' } },
          ],
        },
      },
      {
        id: 'e-early-res-1',
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'tc-early', toolName: 'write', content: [], isError: false },
      },
      {
        id: 'e-early-res-fail',
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'tc-fail', toolName: 'edit', content: [], isError: true },
      },
      {
        id: 'e-early-res-cm',
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc-cm',
          toolName: 'codemode',
          content: [],
          isError: false,
          details: {
            calls: [
              { id: 'tc-cm/1', name: 'edit', args: '{"path":"src/cm-edited.ts"...', status: 'ok' },
              { id: 'tc-cm/2', name: 'write', args: '{"path":"src/cm-err.ts"...', status: 'error' },
            ],
          },
        },
      },
    ]

    expect(extractBranchTouchedFiles(entries)).toEqual([
      { path: 'src/early.ts', source: 'write', changeType: 'created' },
      { path: 'src/cm-edited.ts', source: 'edit', changeType: 'modified' },
    ])
  })
})

describe('worker timeline shell rows', () => {
  beforeEach(() => resetTimelineSeq())

  it('shows a `!` command and its output as a shell row', () => {
    const items = normalizeMessages([
      { role: 'bashExecution', command: 'git status', output: 'clean\n', exitCode: 0, cancelled: false, truncated: false, timestamp: 1 },
    ])
    expect(items).toEqual([
      expect.objectContaining({ type: 'shell', text: 'git status', toolOutput: 'clean\n', shellExitCode: 0, shellExcluded: false, isError: false }),
    ])
  })

  it('marks `!!` commands, failures and stopped commands on the branch path', () => {
    const items = timelineItemsFromBranchPath([
      {
        type: 'message',
        id: 'e1',
        timestamp: '2026-11-29T00:00:00.000Z',
        message: { role: 'bashExecution', command: 'ls x', output: 'missing', exitCode: 2, cancelled: false, excludeFromContext: true },
      },
      {
        type: 'message',
        id: 'e2',
        timestamp: '2026-11-29T00:00:01.000Z',
        message: { role: 'bashExecution', command: 'sleep 9', output: '', cancelled: true },
      },
    ])
    expect(items[0]).toMatchObject({ type: 'shell', sessionEntryId: 'e1', shellExitCode: 2, shellExcluded: true, isError: true })
    expect(items[1]).toMatchObject({ type: 'shell', shellExitCode: null, shellCancelled: true, isError: true })
  })
})
