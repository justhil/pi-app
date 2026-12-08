import { describe, expect, it } from 'vitest'
import { buildTimelineDisplayItems } from './timeline-display-items'
import {
  buildToolListActivitySummary,
  buildTurnActivitySummary,
  collectRunIdsFromBlocks,
  formatCollapsedToolActivityLine,
} from './timeline-turn-activity'
import type { FileChange } from '@renderer/stores/ui-store-types'

describe('buildTurnActivitySummary', () => {
  it('aggregates tools and file changes for a turn', () => {
    const raw = [
      { id: 'u1', type: 'user-message', text: 'go', timestamp: 1 },
      {
        id: 't1',
        type: 'tool-call',
        toolName: 'write',
        toolPhase: 'end',
        runId: 'r1',
        toolArgs: { path: 'src/a.ts', content: 'line1\nline2\n' },
        timestamp: 2,
      },
      {
        id: 't2',
        type: 'tool-call',
        toolName: 'read',
        toolPhase: 'end',
        runId: 'r1',
        toolArgs: { path: 'src/a.ts' },
        timestamp: 3,
      },
      {
        id: 't3',
        type: 'tool-call',
        toolName: 'bash',
        toolPhase: 'end',
        runId: 'r1',
        toolArgs: { command: 'echo hi' },
        timestamp: 4,
      },
    ]
    const blocks = buildTimelineDisplayItems(raw)
    // drop user message for activity (turn blocks only)
    const turnBlocks = blocks.filter((b) => !(b.kind === 'single' && b.item.type === 'user-message'))
    const fileChanges: FileChange[] = [
      { path: 'src/a.ts', source: 'write', changeType: 'created', runId: 'r1' },
    ]
    const summary = buildTurnActivitySummary(turnBlocks, fileChanges, {
      runIds: collectRunIdsFromBlocks(turnBlocks),
      workspaceRoot: 'D:/workspace/pi-app',
    })
    expect(summary.toolCount).toBe(3)
    expect(summary.commandCount).toBe(1)
    expect(summary.exploreCount).toBe(1)
    expect(summary.files).toHaveLength(1)
    expect(summary.files[0].displayName).toContain('a.ts')
    expect(summary.additions).toBeGreaterThan(0)
  })

  it('should_not_leak_session_level_unscoped_fileChanges_into_single_turn_or_tool_group_summary', () => {
    const summary = buildToolListActivitySummary(
      [
        {
          id: 't-cm',
          type: 'tool-call',
          toolName: 'codemode',
          toolPhase: 'end',
          toolDetails: {
            calls: [{ id: '1', name: 'edit', args: '{"path":"src/cm-mod.ts"}', status: 'ok', additions: 3, deletions: 1 }],
          },
        },
      ],
      [
        // Session-wide hydrated file from an earlier turn (no runId)
        { path: 'src/new-dir/early-created.ts', source: 'write', changeType: 'created' },
      ],
      '/workspace',
    )
    expect(summary.files.map((f) => f.path)).toEqual(['src/cm-mod.ts'])
    expect(summary.additions).toBe(3)
    expect(summary.deletions).toBe(1)
  })
})

describe('formatCollapsedToolActivityLine', () => {
  const summary = {
    files: [],
    exploreCount: 1,
    searchCount: 0,
    commandCount: 2,
    toolCount: 3,
    toolNames: ['read', 'bash'],
  } as unknown as Parameters<typeof formatCollapsedToolActivityLine>[0]

  it('joins parts with the separator of the UI language', async () => {
    const { default: i18n, ensureLanguageLoaded } = await import('@renderer/lib/i18n')
    await ensureLanguageLoaded('zh')
    await i18n.changeLanguage('zh')
    try {
      expect(formatCollapsedToolActivityLine(summary, i18n.t.bind(i18n) as never)).toBe('浏览了 1 个文件，运行了 2 条命令')
    } finally {
      await i18n.changeLanguage('en')
    }
    expect(formatCollapsedToolActivityLine(summary, i18n.t.bind(i18n) as never)).toMatch(/, /)
  })
})
