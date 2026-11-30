import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GitBranch, Loader2, RefreshCw } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'

type Account = { host: string; login: string; active: boolean; ok: boolean; tokenSource?: string; scopes: string[] }
type Status = {
  gh: { installed: boolean; version?: string; accounts: Account[]; error?: string }
  git: { installed: boolean; userName?: string; userEmail?: string; credentialHelper?: string }
}

/** Shows the GitHub sign-in that the agent's own `git` / `gh` commands use on this computer. */
export function PluginsGitHubAccount() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<Status | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    setFailed(false)
    ipcClient
      .invoke('github.accountStatus')
      .then((res: (Status & { ok?: boolean }) | null) => {
        if (res?.ok && res.gh && res.git) setStatus({ gh: res.gh, git: res.git })
        else setFailed(true)
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => load(), [load])

  const accounts = status?.gh.accounts ?? []
  const active = accounts.find((a) => a.active) ?? accounts[0]
  const signedIn = !!active?.ok
  const dot = !status ? null : signedIn ? 'bg-emerald-500' : status.gh.installed ? 'bg-amber-500' : 'bg-foreground/25'

  const tokenText = (source?: string) => {
    if (!source) return ''
    if (source === 'keyring') return t('common:pluginsHub.github.tokenKeyring')
    if (source === 'oauth_token') return t('common:pluginsHub.github.tokenFile')
    return t('common:pluginsHub.github.tokenEnv', { name: source })
  }
  const helperText = (helper?: string) => {
    if (!helper) return t('common:pluginsHub.github.helperNone')
    if (/^manager(-core)?$/.test(helper) || /git-credential-manager/i.test(helper)) return t('common:pluginsHub.github.helperManager')
    if (helper === 'store') return t('common:pluginsHub.github.helperStore')
    if (helper.startsWith('cache')) return t('common:pluginsHub.github.helperCache')
    if (helper === 'osxkeychain') return t('common:pluginsHub.github.helperKeychain')
    return helper
  }

  return (
    <section className="mt-9" data-pi-slot="plugins-github-account">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[13px] font-semibold text-foreground">{t('common:pluginsHub.github.section')}</h2>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          title={t('common:pluginsHub.github.refresh')}
          aria-label={t('common:pluginsHub.github.refresh')}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-foreground-secondary hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>
      <div className="-mx-3 flex items-start gap-3.5 rounded-xl px-3 py-2.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border/60 bg-foreground/[0.04] text-foreground/85">
          <GitBranch className="h-4 w-4" strokeWidth={1.7} />
        </div>
        <div className="min-w-0 flex-1 text-[12px] leading-5 text-foreground-secondary">
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-medium text-foreground">GitHub</span>
            {dot ? <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dot)} /> : null}
          </div>
          {loading && !status ? (
            <div>{t('common:pluginsHub.github.checking')}</div>
          ) : failed || !status ? (
            <div>{t('common:pluginsHub.github.failed')}</div>
          ) : (
            <>
              <div data-pi-slot="github-gh-status" className={cn(signedIn && 'text-foreground')}>
                {!status.gh.installed
                  ? t('common:pluginsHub.github.ghMissing')
                  : signedIn
                    ? t('common:pluginsHub.github.signedIn', { login: active.login, host: active.host })
                    : active
                      ? t('common:pluginsHub.github.tokenInvalid', { login: active.login })
                      : t('common:pluginsHub.github.signedOut')}
                {signedIn && active.tokenSource ? ` · ${tokenText(active.tokenSource)}` : ''}
              </div>
              {signedIn && active.scopes.length > 0 ? (
                <div>{t('common:pluginsHub.github.scopes', { scopes: active.scopes.join(', ') })}</div>
              ) : null}
              {status.git.installed ? (
                <>
                  <div data-pi-slot="github-git-author">
                    {status.git.userName
                      ? t('common:pluginsHub.github.author', {
                          name: status.git.userName,
                          email: status.git.userEmail ? ` <${status.git.userEmail}>` : '',
                        })
                      : t('common:pluginsHub.github.authorMissing')}
                  </div>
                  <div>{t('common:pluginsHub.github.push', { helper: helperText(status.git.credentialHelper) })}</div>
                </>
              ) : (
                <div>{t('common:pluginsHub.github.gitMissing')}</div>
              )}
              {status.gh.error ? <div className="text-destructive">{status.gh.error}</div> : null}
              <div className="mt-1 text-[11.5px] text-foreground-secondary/75">{t('common:pluginsHub.github.note')}</div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
