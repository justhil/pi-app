import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { notifyProviderAuthChanged } from './cli-actions'
import { CliDialogShell } from './cli-dialog-shell'

type ProviderRow = { id: string; name: string; apiKey: string | null; oauth: string | null; configured: boolean; source: string | null }

type Prompt = {
  type: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: Array<{ id: string; label: string; description?: string }>
}

type LoginEvent =
  | { type: 'info'; message: string; links?: Array<{ url: string; label?: string }> }
  | { type: 'auth_url'; url: string; instructions?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string }
  | { type: 'progress'; message: string }

type Step =
  | { kind: 'prompt'; promptId: string; prompt: Prompt }
  | { kind: 'event'; event: LoginEvent }
  | { kind: 'done'; ok: boolean; error?: string }
  | { kind: 'idle' }

function openUrl(url: string): void {
  if (/^https?:\/\//i.test(url)) void ipcClient.invoke('shell.openExternal', { url })
}

function EventLine({ event }: { event: LoginEvent }) {
  const { t } = useTranslation()
  if (event.type === 'auth_url') {
    return (
      <div className="space-y-1 text-[12.5px]">
        {event.instructions ? <p className="text-muted-foreground">{event.instructions}</p> : null}
        <button type="button" className="rounded-md bg-primary px-3 py-1 text-[12.5px] text-primary-foreground" onClick={() => openUrl(event.url)}>
          {t('composer:cli.auth.openBrowser')}
        </button>
        <p className="break-all font-mono text-[11px] text-muted-foreground">{event.url}</p>
      </div>
    )
  }
  if (event.type === 'device_code') {
    return (
      <div className="space-y-1 text-[12.5px]">
        <p>
          {t('composer:cli.auth.deviceCode')} <span className="select-all font-mono text-[14px] font-semibold">{event.userCode}</span>
        </p>
        <button type="button" className="rounded-md bg-primary px-3 py-1 text-[12.5px] text-primary-foreground" onClick={() => openUrl(event.verificationUri)}>
          {t('composer:cli.auth.openBrowser')}
        </button>
      </div>
    )
  }
  return (
    <div className="text-[12.5px] text-muted-foreground">
      {event.message}
      {event.type === 'info' && event.links?.length
        ? event.links.map((l) => (
            <button key={l.url} type="button" className="ml-2 underline" onClick={() => openUrl(l.url)}>
              {l.label || l.url}
            </button>
          ))
        : null}
    </div>
  )
}

function PromptForm({ prompt, onSubmit, onCancel }: { prompt: Prompt; onSubmit: (v: string) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  if (prompt.type === 'select') {
    return (
      <div className="space-y-1.5">
        <p className="text-[12.5px] text-foreground">{prompt.message}</p>
        {prompt.options?.map((o) => (
          <button
            key={o.id}
            type="button"
            className="block w-full rounded-md border border-border px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-hover)]"
            onClick={() => onSubmit(o.id)}
          >
            {o.label}
            {o.description ? <span className="block text-[11.5px] text-muted-foreground">{o.description}</span> : null}
          </button>
        ))}
        <button type="button" className="text-[12px] text-muted-foreground hover:text-foreground" onClick={onCancel}>
          {t('composer:cli.auth.cancel')}
        </button>
      </div>
    )
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (value.trim()) onSubmit(value.trim())
      }}
    >
      <label className="block text-[12.5px] text-foreground">{prompt.message}</label>
      <input
        autoFocus
        type={prompt.type === 'secret' ? 'password' : 'text'}
        value={value}
        placeholder={prompt.placeholder}
        onChange={(e) => setValue(e.target.value)}
        className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-[12.5px] outline-none focus:border-primary/60"
      />
      <div className="flex gap-2">
        <button type="submit" className="rounded-md bg-primary px-3 py-1 text-[12.5px] text-primary-foreground disabled:opacity-50" disabled={!value.trim()}>
          {t('composer:cli.auth.submit')}
        </button>
        <button type="button" className="rounded-md px-3 py-1 text-[12.5px] text-muted-foreground hover:bg-[var(--bg-hover)]" onClick={onCancel}>
          {t('composer:cli.auth.cancel')}
        </button>
      </div>
    </form>
  )
}

/** /login and /logout: provider accounts in auth.json, shared with terminal pi. */
export function ProviderAuthDialog({ providerId, onClose }: { providerId?: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [rows, setRows] = useState<ProviderRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [flow, setFlow] = useState<{ loginId: string; provider: string; events: LoginEvent[]; prompt: Step | null } | null>(null)
  const liveRef = useRef<string | null>(null)

  const load = useCallback(async () => {
    const res = await ipcClient.invoke('auth.providers').catch((e: unknown) => ({ ok: false, error: String(e) }))
    if (!res?.ok) {
      setError(res?.error === 'WSL_UNSUPPORTED' ? t('composer:cli.auth.wsl') : res?.error || '')
      setRows([])
      return
    }
    setRows(res.providers as ProviderRow[])
  }, [t])

  useEffect(() => {
    void load()
    return () => {
      if (liveRef.current) void ipcClient.invoke('auth.cancel', { loginId: liveRef.current })
    }
  }, [load])

  const pump = useCallback(
    async (loginId: string, provider: string) => {
      while (liveRef.current === loginId) {
        const res = await ipcClient.invoke('auth.next', { loginId }).catch(() => null)
        const step = res?.step as Step | undefined
        if (!step || liveRef.current !== loginId) return
        if (step.kind === 'idle') continue
        if (step.kind === 'event') {
          setFlow((f) => (f && f.loginId === loginId ? { ...f, events: [...f.events, step.event] } : f))
        } else if (step.kind === 'prompt') {
          setFlow((f) => (f && f.loginId === loginId ? { ...f, prompt: step } : f))
        } else {
          liveRef.current = null
          setFlow(null)
          if (step.ok) {
            toast.success(t('composer:cli.auth.loggedIn', { provider }))
            notifyProviderAuthChanged()
          } else if (step.error !== 'cancelled') {
            toast.error(t('composer:cli.auth.loginFailed'), { description: step.error })
          }
          void load()
          return
        }
      }
    },
    [load, t],
  )

  const start = async (row: ProviderRow, type: 'api_key' | 'oauth') => {
    const res = await ipcClient.invoke('auth.login', { providerId: row.id, type }).catch((e: unknown) => ({ ok: false, error: String(e) }))
    if (!res?.ok || !res.loginId) {
      toast.error(t('composer:cli.auth.loginFailed'), { description: res?.error })
      return
    }
    liveRef.current = res.loginId
    setFlow({ loginId: res.loginId, provider: row.name, events: [], prompt: null })
    void pump(res.loginId, row.name)
  }

  const respond = (value: string | null) => {
    if (!flow?.prompt || flow.prompt.kind !== 'prompt') return
    void ipcClient.invoke('auth.respond', { loginId: flow.loginId, promptId: flow.prompt.promptId, value })
    setFlow({ ...flow, prompt: null })
  }

  const cancelFlow = () => {
    if (flow) void ipcClient.invoke('auth.cancel', { loginId: flow.loginId })
  }

  const logout = async (row: ProviderRow) => {
    const res = await ipcClient.invoke('auth.logout', { providerId: row.id }).catch((e: unknown) => ({ ok: false, error: String(e) }))
    if (!res?.ok) {
      toast.error(t('composer:cli.auth.logoutFailed'), { description: res?.error })
    } else {
      toast.success(t('composer:cli.auth.loggedOut', { provider: row.name }))
      notifyProviderAuthChanged()
    }
    void load()
  }

  const ordered = rows && providerId ? [...rows].sort((a, b) => Number(b.id === providerId) - Number(a.id === providerId)) : rows

  return (
    <CliDialogShell title={t('composer:cli.auth.title')} onClose={onClose} wide>
      {flow ? (
        <div className="space-y-3">
          <p className="text-[12.5px] font-medium">{t('composer:cli.auth.signingIn', { provider: flow.provider })}</p>
          {flow.events.map((e, i) => (
            <EventLine key={i} event={e} />
          ))}
          {flow.prompt?.kind === 'prompt' ? (
            <PromptForm key={flow.prompt.promptId} prompt={flow.prompt.prompt} onSubmit={(v) => respond(v)} onCancel={() => respond(null)} />
          ) : (
            <button type="button" className="text-[12px] text-muted-foreground hover:text-foreground" onClick={cancelFlow}>
              {t('composer:cli.auth.cancel')}
            </button>
          )}
        </div>
      ) : (
        <div>
          <p className="mb-2 text-[12px] text-muted-foreground">{t('composer:cli.auth.hint')}</p>
          {error ? <p className="mb-2 text-[12.5px] text-destructive">{error}</p> : null}
          {rows === null ? <p className="text-[12.5px] text-muted-foreground">{t('composer:cli.auth.loading')}</p> : null}
          {ordered?.map((row) => (
            <div
              key={row.id}
              className={cn('flex flex-wrap items-center gap-2 border-b border-border/40 py-2 last:border-b-0', row.id === providerId && 'bg-[var(--bg-hover)]/40')}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] text-foreground">{row.name}</div>
                <div className="font-mono text-[11px] text-muted-foreground">{row.id}</div>
              </div>
              <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px]', row.configured ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
                {row.configured ? t('composer:cli.auth.configured') : t('composer:cli.auth.notConfigured')}
              </span>
              {row.oauth ? (
                <button type="button" className="shrink-0 rounded-md border border-border px-2 py-1 text-[12px] hover:bg-[var(--bg-hover)]" title={row.oauth} onClick={() => void start(row, 'oauth')}>
                  {t('composer:cli.auth.oauth')}
                </button>
              ) : null}
              {row.apiKey ? (
                <button type="button" className="shrink-0 rounded-md border border-border px-2 py-1 text-[12px] hover:bg-[var(--bg-hover)]" title={row.apiKey} onClick={() => void start(row, 'api_key')}>
                  {t('composer:cli.auth.apiKey')}
                </button>
              ) : null}
              {row.configured && row.source === 'stored' ? (
                <button type="button" className="shrink-0 rounded-md px-2 py-1 text-[12px] text-destructive hover:bg-destructive/10" onClick={() => void logout(row)}>
                  {t('composer:cli.auth.logout')}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </CliDialogShell>
  )
}
