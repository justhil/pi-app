import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, AlertCircle, Loader2, Copy, FolderOpen } from '@renderer/components/icons'
import { showAuth } from '@renderer/features/cli/cli-actions'
import { ipcClient } from '@renderer/lib/ipc-client'
import { btnCompact } from './settings-controls'
import { SettingRow } from './settings-page-shared'
import { type PiInfo, type PiSettingsSnapshot } from './pi-settings-shared'

/** One-line path: full value on hover, icon actions to copy it and show it in the file manager. */
function PathValue({ path, status }: { path: string; status?: ReactNode }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex min-w-0 max-w-[420px] items-center gap-1.5">
      {status}
      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground-secondary" title={path}>
        {path}
      </span>
      {path ? (
        <>
          <button
            type="button"
            className="workbench-icon shrink-0"
            title={copied ? t('settings:copied') : t('settings:pi.pathCopy')}
            aria-label={t('settings:pi.pathCopy')}
            onClick={() => void navigator.clipboard.writeText(path).then(() => setCopied(true)).catch(() => {})}
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[var(--success-semantic)]" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            className="workbench-icon shrink-0"
            title={t('settings:pi.reveal')}
            aria-label={t('settings:pi.reveal')}
            onClick={() => void ipcClient.invoke('shell.showItemInFolder', { path })}
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        </>
      ) : null}
    </div>
  )
}

function PiPathRow() {
  const { t } = useTranslation()
  const [path, setPath] = useState('')
  const [ok, setOk] = useState<boolean | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    void ipcClient.invoke('desktop.whichPi', {}).then((res) => {
      setOk(res?.ok === true)
      setPath(String(res?.path || ''))
    }).catch(() => setError(true))
  }, [])
  const status = ok === null && !error
    ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-foreground-secondary" />
    : ok
      ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success-semantic)]" />
      : <AlertCircle className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
  return (
    <SettingRow label={t('settings:pi.pathTitle')} description={t('settings:pi.pathDesc')}>
      {ok && path ? (
        <PathValue path={path} status={status} />
      ) : (
        <span className="flex items-center gap-1.5 text-[12px] text-foreground-secondary" role="status">
          {status}
          {error ? t('common:operationFailed') : ok === null ? t('common:loading') : t('settings:pi.pathMissing')}
        </span>
      )}
    </SettingRow>
  )
}

export function PiSettingsEnvAuthRows({ info, ui }: { info: PiInfo | null; ui: PiSettingsSnapshot }) {
  const { t } = useTranslation()
  return (
    <>
      <PiPathRow />
      <SettingRow label={t('settings:pi.agentDir')} description={t('settings:pi.agentDirDesc')}>
        <PathValue path={info?.agentDir || '~/.pi/agent'} />
      </SettingRow>
      <SettingRow label={t('settings:pi.auth')} description={t('settings:pi.providerDesc')}>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {(info?.authProviders?.length ?? 0) > 0 || info?.authStatus === 'configured' ? (
            <div className="flex max-w-xs flex-wrap items-center gap-1.5 sm:justify-end">
              <Check className="h-3.5 w-3.5 text-[var(--success-semantic)]" strokeWidth={2} />
              {(info?.authProviders ?? []).map((p) => (
                <span key={p.provider} className="rounded-md border border-border/60 bg-[var(--bg-base)] px-1.5 py-0.5 font-mono text-[11px]">
                  {p.provider}
                </span>
              ))}
              {(info?.authProviders?.length ?? 0) === 0 ? (
                <span className="text-[12.5px] text-[var(--success-semantic)]">{t('settings:pi.authConfigured')}</span>
              ) : null}
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 text-muted-foreground/60" strokeWidth={2} />
              <span className="text-[12.5px] text-muted-foreground">{t('settings:pi.authNotConfigured')}</span>
            </div>
          )}
          <button
            type="button"
            className={btnCompact}
            onClick={() => showAuth('login')}
          >
            {t('settings:pi.accountsManage')}
          </button>
        </div>
      </SettingRow>
      <SettingRow label={t('settings:pi.sessionDir')} description={t('settings:pi.sessionDirDesc')}>
        {ui?.sessionDir ? (
          <PathValue path={String(ui.sessionDir)} />
        ) : (
          <span className="text-[12px] text-foreground-secondary">{t('settings:pi.sessionDirDefault')}</span>
        )}
      </SettingRow>
    </>
  )
}
