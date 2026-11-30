// `!command` runs a shell command and adds its output to the conversation; `!!command` runs it
// without sending the output to the model. Same semantics as terminal pi.
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'

export type ShellInput = { command: string; excludeFromContext: boolean }

export function parseShellInput(text: string): ShellInput | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('!')) return null
  const excludeFromContext = trimmed.startsWith('!!')
  const command = trimmed.slice(excludeFromContext ? 2 : 1).trim()
  return command ? { command, excludeFromContext } : null
}

let seq = 0

function shellErrorText(error: string | undefined): string {
  if (error === 'BASH_BUSY') return i18n.t('composer:shell.busy')
  return error || i18n.t('composer:shell.failed')
}

/** pi needs a conversation to record the command in; says so when there is none yet. */
export function canRunShellCommand(): boolean {
  if (useUIStore.getState().historySessionFile) return true
  toast.info(i18n.t('composer:shell.needSession'))
  return false
}

/** Runs the command on the open session. Returns false when there is no session yet. */
export async function runShellCommand(input: ShellInput): Promise<boolean> {
  const store = useUIStore.getState()
  const sessionFile = store.historySessionFile
  if (!sessionFile) {
    toast.info(i18n.t('composer:shell.needSession'))
    return false
  }
  const id = `shell-${Date.now()}-${++seq}`
  store.appendTimeline({
    id,
    type: 'shell',
    text: input.command,
    toolPhase: 'start',
    shellExcluded: input.excludeFromContext,
    timestamp: Date.now(),
  })
  try {
    const res = await ipcClient.invoke('session.bash', {
      sessionFile,
      workspaceId: store.currentWorkspace ?? undefined,
      command: input.command,
      excludeFromContext: input.excludeFromContext,
    })
    if (!res?.ok) {
      useUIStore.getState().updateTimelineItem(id, { toolPhase: 'end', isError: true, toolOutput: shellErrorText(res?.error) })
      return true
    }
    const exitCode = typeof res.exitCode === 'number' ? res.exitCode : null
    const truncatedNote = res.truncated && res.fullOutputPath
      ? `\n\n${i18n.t('composer:shell.truncated', { path: res.fullOutputPath })}`
      : ''
    useUIStore.getState().updateTimelineItem(id, {
      toolPhase: 'end',
      toolOutput: String(res.output ?? '') + truncatedNote,
      shellExitCode: exitCode,
      shellCancelled: res.cancelled === true,
      isError: res.cancelled === true || (exitCode != null && exitCode !== 0),
    })
  } catch (e: unknown) {
    useUIStore.getState().updateTimelineItem(id, {
      toolPhase: 'end',
      isError: true,
      toolOutput: shellErrorText(e instanceof Error ? e.message : String(e)),
    })
  }
  return true
}

export async function abortShellCommand(): Promise<void> {
  const store = useUIStore.getState()
  if (!store.historySessionFile) return
  await ipcClient
    .invoke('session.abortBash', { sessionFile: store.historySessionFile, workspaceId: store.currentWorkspace ?? undefined })
    .catch(() => undefined)
}
