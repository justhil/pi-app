// Desktop versions of terminal-pi commands: /export, /import, /share, /session, /copy, /reload,
// /changelog, /login, /logout, /name, /bug. Each works on the session open in the main view.
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { invalidateAvailableModels, prefetchAvailableModels } from '@renderer/lib/available-models-cache'
import { useUIStore } from '@renderer/stores/ui-store'
import { SIDEBAR_RELOAD_EVENT } from '@renderer/lib/reload-current-session-data'
import { useCliDialogStore, type SessionInfo } from './cli-dialog-store'

export const PROVIDER_AUTH_CHANGED_EVENT = 'pi-desktop:provider-auth-changed'

export function notifyProviderAuthChanged(): void {
  invalidateAvailableModels()
  prefetchAvailableModels()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PROVIDER_AUTH_CHANGED_EVENT))
  }
}

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts)

function currentSession(): { sessionFile: string; workspaceId?: string } | null {
  const s = useUIStore.getState()
  if (!s.historySessionFile) {
    toast.info(t('composer:cli.needSession'))
    return null
  }
  return { sessionFile: s.historySessionFile, workspaceId: s.currentWorkspace ?? undefined }
}

function shareErrorText(error: string | undefined): string {
  switch (error) {
    case 'GH_NOT_INSTALLED':
      return t('composer:cli.shareNoGh')
    case 'GH_NOT_LOGGED_IN':
      return t('composer:cli.shareGhLogin')
    case 'RADIUS_NOT_CONFIGURED':
      return t('composer:cli.shareNoRadius')
    default:
      // `GIST_FAILED: …` / `RADIUS_UPLOAD_FAILED: …`: keep what gh or Radius said, not the code.
      return (error || '').replace(/^[A-Z][A-Z_]{3,}:\s*/, '')
  }
}

export async function exportSession(format: 'html' | 'jsonl'): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.exportFile', { ...target, format }).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (res?.cancelled) return
  if (!res?.ok) {
    toast.error(t('composer:cli.exportFailed'), { description: res?.error })
    return
  }
  toast.success(t('composer:cli.exported'), {
    description: res.path,
    action: { label: t('composer:cli.showInFolder'), onClick: () => void ipcClient.invoke('shell.showItemInFolder', { path: res.path }) },
  })
}

export async function importSession(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.importFile', target).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (res?.cancelled) return
  if (!res?.ok || !res.sessionFile) {
    const reason = res?.error === 'IMPORT_NOT_SESSION' ? t('composer:cli.importNotSession') : res?.error === 'IMPORT_NOT_FOUND' ? t('composer:cli.importNotFound') : res?.error
    toast.error(t('composer:cli.importFailed'), { description: reason })
    return
  }
  window.dispatchEvent(new CustomEvent(SIDEBAR_RELOAD_EVENT))
  window.dispatchEvent(
    new CustomEvent('pi-desktop:open-session', { detail: { sessionFile: res.sessionFile, workspaceId: target.workspaceId } }),
  )
  toast.success(t('composer:cli.imported'))
}

export async function shareSession(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const pending = toast.loading(t('composer:cli.sharing'))
  const res = await ipcClient.invoke('session.share', target).catch((e: unknown) => ({ ok: false, error: String(e) }))
  toast.dismiss(pending)
  if (!res?.ok || !res.url) {
    toast.error(t('composer:cli.shareFailed'), { description: shareErrorText(res?.error) })
    return
  }
  useCliDialogStore.getState().show({ kind: 'share', url: res.url, gistUrl: res.gistUrl })
}

export async function showSessionInfo(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.info', target).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (!res?.ok || !res.info) {
    toast.error(t('composer:cli.sessionInfoFailed'), { description: res?.error })
    return
  }
  useCliDialogStore.getState().show({ kind: 'session-info', info: res.info as SessionInfo })
}

export async function copyLastAssistant(): Promise<void> {
  const target = currentSession()
  if (!target) return
  const res = await ipcClient.invoke('session.lastAssistantText', target).catch(() => null)
  const text = String(res?.text ?? '').trim()
  if (!text) {
    toast.info(t('composer:cli.nothingToCopy'))
    return
  }
  await navigator.clipboard.writeText(text)
  toast.success(t('composer:cli.copied'))
}

export async function reloadResources(): Promise<void> {
  const res = await ipcClient.invoke('pi.reload').catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (!res?.ok) {
    const reason = res?.error === 'SESSION_BUSY' ? t('composer:cli.reloadBusy') : res?.error
    toast.error(t('composer:cli.reloadFailed'), { description: reason })
    return
  }
  toast.success(t('composer:cli.reloaded'))
}

export async function showChangelog(): Promise<void> {
  const res = await ipcClient.invoke('pi.changelog').catch(() => null)
  if (!res?.ok) {
    toast.error(t('composer:cli.changelogFailed'))
    return
  }
  useCliDialogStore.getState().show({ kind: 'changelog', version: res.version, markdown: res.markdown })
}

export function showAuth(mode: 'login' | 'logout', providerId?: string): void {
  useCliDialogStore.getState().show({ kind: 'auth', mode, providerId: providerId || undefined })
}

export function showBugReport(): void {
  useCliDialogStore.getState().show({ kind: 'bug' })
}

export async function renameSession(name: string): Promise<void> {
  const target = currentSession()
  if (!target) return
  if (!name.trim()) {
    toast.info(t('composer:cli.nameHint'))
    return
  }
  try {
    await ipcClient.invoke('session.rename', { sessionFile: target.sessionFile, title: name.trim(), workspaceId: target.workspaceId })
    window.dispatchEvent(new CustomEvent(SIDEBAR_RELOAD_EVENT))
    toast.success(t('common:sidebar.renamed'))
  } catch {
    toast.error(t('common:sidebar.renameFailed'))
  }
}

/** The first event switches to Settings; the page only listens once mounted, so send it again. */
export function openSettingsPage(page: string): void {
  const send = () => window.dispatchEvent(new CustomEvent('pi-desktop:open-settings-page', { detail: { page } }))
  send()
  window.setTimeout(send, 150)
}
