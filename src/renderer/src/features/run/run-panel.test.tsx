import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { RunPanel } from './run-panel'

vi.mock('@renderer/features/composer/use-composer-metrics', () => ({
  useComposerMetrics: () => ({
    tps: null,
    contextPreview: null,
    contextWindow: null,
    estContextTokens: null,
    ctxPct: null,
    cacheHitPct: null,
  }),
}))

describe('RunPanel active tool visibility (#161)', () => {
  beforeEach(() => {
    useUIStore.setState({
      timelineItems: [],
      runState: {
        status: 'idle',
        toolCount: 0,
        errorCount: 0,
      },
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('shows Running bash with elapsed time and no-timeout cancellation hint instead of Thinking', () => {
    const now = Date.now()
    useUIStore.setState({
      runState: {
        status: 'running',
        model: 'anthropic/claude-sonnet-4',
        thinkingLevel: 'high',
        startTime: now - 370_000,
        toolCount: 1,
        errorCount: 0,
        activeTool: 'bash',
        activeToolStartedAt: now - 365_000,
      },
      timelineItems: [
        {
          id: 't-bash',
          type: 'tool-call',
          toolCallId: 'call-2',
          toolName: 'bash',
          toolPhase: 'start',
          toolArgs: { command: 'grep -ril foo ~/Documents | head -20' },
          timestamp: now - 365_000,
        },
      ],
    })

    render(<RunPanel />)

    expect(screen.getByText(/Running bash/i)).toBeInTheDocument()
    expect(screen.queryByText(/^Thinking$/)).not.toBeInTheDocument()
    expect(screen.getByTestId('run-panel-active-tool')).toHaveTextContent('grep -ril foo ~/Documents | head -20')
    expect(screen.getByTestId('run-panel-active-tool-elapsed')).toHaveTextContent(/6m \d+s/)
    expect(screen.getByTestId('run-panel-long-tool-hint')).toHaveTextContent(/No timeout set/i)
  })

  it('falls back to a still-running timeline tool row even if runState.activeTool is temporarily missing', () => {
    const now = Date.now()
    useUIStore.setState({
      runState: {
        status: 'running',
        thinkingLevel: 'medium',
        startTime: now - 45_000,
        toolCount: 0,
        errorCount: 0,
      },
      timelineItems: [
        {
          id: 't-bash',
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'bash',
          toolPhase: 'start',
          toolArgs: { command: 'npm test', timeout: 120 },
          timestamp: now - 40_000,
        },
      ],
    })

    render(<RunPanel />)

    expect(screen.getByText(/Running bash/i)).toBeInTheDocument()
    expect(screen.getByTestId('run-panel-long-tool-hint')).toHaveTextContent(/Timeout 120s/i)
  })
})
