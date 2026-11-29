import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'

/**
 * Like terminal pi, a `/word` that is no command is still sent as plain text. Say so, so a typo
 * (or a terminal-only command) does not silently become a prompt to the model.
 */
export async function warnIfUnknownSlashCommand(text: string): Promise<void> {
  const token = text.match(/^\/([^\s/]+)/)?.[1]
  if (!token) return
  try {
    const res = await ipcClient.invoke('commands.list')
    if (res?.source && res.source !== 'worker') return
    const names = new Set(((res?.commands || []) as Array<{ name?: string }>).map((c) => String(c.name || '').replace(/^\//, '').toLowerCase()))
    if (names.size === 0 || names.has(token.toLowerCase())) return
    toast.info(i18n.t('composer:toast.unknownCommand', { cmd: `/${token}` }))
  } catch {
    /* the catalog is advisory */
  }
}
