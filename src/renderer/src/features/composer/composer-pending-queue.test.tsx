import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { ComposerPendingQueue } from './composer-pending-queue'

describe('ComposerPendingQueue steering controls & hints (#161)', () => {
  beforeEach(() => {
    useUIStore.setState({
      pendingSteering: [],
      pendingFollowUp: [],
      timelineItems: [],
      runState: { status: 'idle', toolCount: 0, errorCount: 0 },
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('shows waiting-for-tool steering explanation and clickable Edit / Stop & edit buttons', () => {
    const onRetrieve = vi.fn()
    const onStopAndEdit = vi.fn()
    useUIStore.setState({
      pendingSteering: ['Problem?'],
      runState: { status: 'running', activeTool: 'bash', toolCount: 1, errorCount: 0 },
    })

    render(<ComposerPendingQueue canStop onRetrieve={onRetrieve} onStopAndEdit={onStopAndEdit} />)

    expect(screen.getByText('Problem?')).toBeInTheDocument()
    expect(screen.getByText(/Waiting for bash to finish/i)).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('composer-queue-retrieve-btn'))
    expect(onRetrieve).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('composer-queue-stop-btn'))
    expect(onStopAndEdit).toHaveBeenCalledTimes(1)
  })

  it('hides Stop & edit button when the session is not stoppable', () => {
    useUIStore.setState({
      pendingFollowUp: ['Next step'],
    })

    render(<ComposerPendingQueue canStop={false} onRetrieve={vi.fn()} onStopAndEdit={vi.fn()} />)

    expect(screen.getByTestId('composer-queue-retrieve-btn')).toBeInTheDocument()
    expect(screen.queryByTestId('composer-queue-stop-btn')).toBeNull()
  })

  it('compacts long clipboard image paths in queued previews while keeping surrounding text readable', () => {
    useUIStore.setState({
      pendingSteering: ['C:\\Users\\Administrator\\AppData\\Roaming\\pi-desktop\\clipboard-images\\shot.png check this UI'],
    })

    render(<ComposerPendingQueue canStop onRetrieve={vi.fn()} onStopAndEdit={vi.fn()} />)

    expect(screen.getByText('[shot.png] check this UI')).toBeInTheDocument()
  })
})
