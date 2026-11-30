import { lazy, Suspense, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useCliDialogStore, type SessionInfo } from './cli-dialog-store'
import { exportSession } from './cli-actions'
import { ProviderAuthDialog } from './provider-auth-dialog'
import { CliDialogShell } from './cli-dialog-shell'

const MarkdownView = lazy(() => import('@renderer/features/timeline/markdown-view'))

const PI_ISSUES_URL = 'https://github.com/earendil-works/pi/issues'

function Row({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex gap-3 border-b border-border/40 py-1.5 text-[12.5px] last:border-b-0">
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <span className={`min-w-0 flex-1 break-all text-foreground ${mono ? 'font-mono text-[12px]' : ''}`}>{value}</span>
    </div>
  )
}

function SessionInfoBody({ info }: { info: SessionInfo }) {
  const { t } = useTranslation()
  const n = (v: number) => v.toLocaleString()
  return (
    <div>
      {info.name ? <Row label={t('composer:cli.info.name')} value={info.name} /> : null}
      <Row label={t('composer:cli.info.file')} value={info.sessionFile ?? '—'} mono />
      <Row label={t('composer:cli.info.id')} value={info.sessionId} mono />
      {info.cwd ? <Row label={t('composer:cli.info.cwd')} value={info.cwd} mono /> : null}
      {info.model ? <Row label={t('composer:cli.info.model')} value={`${info.model}${info.thinkingLevel ? ` · ${info.thinkingLevel}` : ''}`} mono /> : null}
      <Row
        label={t('composer:cli.info.messages')}
        value={t('composer:cli.info.messagesValue', {
          total: n(info.totalMessages),
          user: n(info.userMessages),
          assistant: n(info.assistantMessages),
          tools: n(info.toolCalls),
        })}
      />
      <Row
        label={t('composer:cli.info.tokens')}
        value={t('composer:cli.info.tokensValue', {
          total: n(info.tokens.total),
          input: n(info.tokens.input),
          output: n(info.tokens.output),
          cacheRead: n(info.tokens.cacheRead),
          cacheWrite: n(info.tokens.cacheWrite),
        })}
      />
      <Row label={t('composer:cli.info.cost')} value={`$${info.cost.toFixed(4)}`} mono />
    </div>
  )
}

function LinkLine({ url }: { url: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-2 rounded-md border border-border/60 bg-[var(--bg-2)]/40 px-2.5 py-1.5">
      <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={url}>
        {url}
      </span>
      <button
        type="button"
        className="shrink-0 rounded px-2 py-0.5 text-[12px] hover:bg-[var(--bg-hover)]"
        onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success(t('composer:cli.copied')))}
      >
        {t('composer:cli.copy')}
      </button>
      <button
        type="button"
        className="shrink-0 rounded px-2 py-0.5 text-[12px] hover:bg-[var(--bg-hover)]"
        onClick={() => void ipcClient.invoke('shell.openExternal', { url })}
      >
        {t('composer:cli.open')}
      </button>
    </div>
  )
}

export function CliDialogs() {
  const { t } = useTranslation()
  const dialog = useCliDialogStore((s) => s.dialog)
  const close = useCliDialogStore((s) => s.close)
  if (!dialog) return null

  switch (dialog.kind) {
    case 'session-info':
      return (
        <CliDialogShell title={t('composer:cli.info.title')} onClose={close}>
          <SessionInfoBody info={dialog.info} />
        </CliDialogShell>
      )
    case 'changelog':
      return (
        <CliDialogShell title={t('composer:cli.changelogTitle', { version: dialog.version })} onClose={close} wide>
          <Suspense fallback={null}>
            <MarkdownView className="text-[13px]">{dialog.markdown}</MarkdownView>
          </Suspense>
        </CliDialogShell>
      )
    case 'share':
      return (
        <CliDialogShell title={t('composer:cli.sharedTitle')} onClose={close}>
          <p className="mb-2 text-[12.5px] text-muted-foreground">{t('composer:cli.sharedHint')}</p>
          <LinkLine url={dialog.url} />
          {dialog.gistUrl ? (
            <div className="mt-2">
              <p className="mb-1 text-[12px] text-muted-foreground">{t('composer:cli.gist')}</p>
              <LinkLine url={dialog.gistUrl} />
            </div>
          ) : null}
        </CliDialogShell>
      )
    case 'bug':
      return (
        <CliDialogShell title={t('composer:cli.bugTitle')} onClose={close}>
          <p className="mb-3 text-[12.5px] leading-relaxed text-muted-foreground">{t('composer:cli.bugHint')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded-md border border-border px-3 py-1.5 text-[12.5px] hover:bg-[var(--bg-hover)]" onClick={() => void exportSession('jsonl')}>
              {t('composer:cli.bugExport')}
            </button>
            <button type="button" className="rounded-md border border-border px-3 py-1.5 text-[12.5px] hover:bg-[var(--bg-hover)]" onClick={() => void ipcClient.invoke('shell.openExternal', { url: PI_ISSUES_URL })}>
              {t('composer:cli.bugOpenIssues')}
            </button>
          </div>
        </CliDialogShell>
      )
    case 'auth':
      return <ProviderAuthDialog providerId={dialog.providerId} onClose={close} />
  }
}
