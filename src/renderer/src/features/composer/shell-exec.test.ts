import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { parseShellInput, runShellCommand } from './shell-exec'

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

const invoke = vi.mocked(ipcClient.invoke)

describe('parseShellInput', () => {
  it('reads ! and !! like terminal pi', () => {
    expect(parseShellInput('!git status')).toEqual({ command: 'git status', excludeFromContext: false })
    expect(parseShellInput('  !! ls -la ')).toEqual({ command: 'ls -la', excludeFromContext: true })
    expect(parseShellInput('!')).toBeNull()
    expect(parseShellInput('!!  ')).toBeNull()
    expect(parseShellInput('hello !x')).toBeNull()
  })
})

describe('runShellCommand', () => {
  beforeEach(() => {
    invoke.mockReset()
    useUIStore.setState({ historySessionFile: 'C:/s/a.jsonl', currentWorkspace: 'C:/w', timelineItems: [] })
  })

  it('adds a running row, then fills in the output', async () => {
    let finish: (v: unknown) => void = () => {}
    invoke.mockReturnValueOnce(new Promise((r) => (finish = r)))
    const done = runShellCommand({ command: 'echo hi', excludeFromContext: true })
    expect(useUIStore.getState().timelineItems.at(-1)).toMatchObject({ type: 'shell', text: 'echo hi', toolPhase: 'start', shellExcluded: true })
    expect(invoke).toHaveBeenCalledWith('session.bash', { sessionFile: 'C:/s/a.jsonl', workspaceId: 'C:/w', command: 'echo hi', excludeFromContext: true })
    finish({ ok: true, output: 'hi\n', exitCode: 0, cancelled: false, truncated: false })
    await expect(done).resolves.toBe(true)
    expect(useUIStore.getState().timelineItems.at(-1)).toMatchObject({ toolPhase: 'end', toolOutput: 'hi\n', shellExitCode: 0, isError: false })
  })

  it('keeps the text when no conversation exists yet', async () => {
    useUIStore.setState({ historySessionFile: null })
    await expect(runShellCommand({ command: 'ls', excludeFromContext: false })).resolves.toBe(false)
    expect(invoke).not.toHaveBeenCalled()
    expect(useUIStore.getState().timelineItems).toEqual([])
  })
})
