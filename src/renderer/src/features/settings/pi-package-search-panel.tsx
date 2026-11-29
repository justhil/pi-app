import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Loader2, Plus, Search } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { btnOutline, inputCls } from './settings-controls'

export type PackageHit = {
  name: string
  version: string
  description: string
  weeklyDownloads: number | null
  homepage: string | null
  publisher: string | null
  updated: string | null
}

/** `npm:@scope/name@1.2.3` → `@scope/name`, so a search hit matches what is already configured. */
export function npmPackageName(source: string): string | null {
  const s = source.trim()
  if (!s.startsWith('npm:')) return null
  const body = s.slice(4)
  const at = body.indexOf('@', body.startsWith('@') ? 1 : 0)
  return (at > 0 ? body.slice(0, at) : body).toLowerCase()
}

function formatCount(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

/** Search npm for `pi-package` packages (what pi.dev/packages lists) and install one with a click. */
export function PiPackageSearchPanel({
  installedNames,
  disabled,
  installingName,
  onInstall,
}: {
  installedNames: Set<string>
  disabled: boolean
  installingName: string | null
  onInstall: (name: string) => void
}) {
  const { t, i18n } = useTranslation()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<PackageHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const search = async () => {
    setSearching(true)
    setError(null)
    try {
      const res = await ipcClient.invoke('packages.search', { query: query.trim() })
      if (!res?.ok) {
        const text = String(res?.error || '')
        setError(text === 'NPM_SEARCH_TIMEOUT' ? t('settings:packages.search.timeout') : t('settings:packages.search.failed', { error: text }))
        setHits([])
        return
      }
      setHits(Array.isArray(res.packages) ? res.packages : [])
    } catch (e: unknown) {
      setError(t('settings:packages.search.failed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setSearching(false)
    }
  }

  return (
    <div className="mt-2.5" data-pi-slot="pi-packages-search">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
      >
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            className={cn(inputCls, 'pl-8 font-sans')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('settings:packages.search.placeholder')}
            aria-label={t('settings:packages.search.label')}
            data-pi-slot="pi-packages-search-input"
          />
        </div>
        <button type="submit" className={btnOutline} disabled={searching} data-pi-slot="pi-packages-search-submit">
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          {query.trim() ? t('settings:packages.search.submit') : t('settings:packages.search.popular')}
        </button>
      </form>

      {error ? <div className="mt-1.5 text-xs text-destructive">{error}</div> : null}

      {hits ? (
        <div className="mt-2 max-h-[26rem] space-y-1.5 overflow-y-auto pr-0.5" data-pi-slot="pi-packages-search-results">
          {hits.length > 0 ? (
            <div className="text-2xs font-medium uppercase tracking-wider text-muted-foreground/75">{t('settings:packages.search.results', { count: hits.length })}</div>
          ) : null}
          {hits.length === 0 && !error ? (
            <div className="rounded-md border border-dashed border-border/60 px-3 py-2 text-xs text-muted-foreground">{t('settings:packages.search.none')}</div>
          ) : null}
          {hits.map((hit) => {
            const installed = installedNames.has(hit.name.toLowerCase())
            const installing = installingName === hit.name
            return (
              <div key={hit.name} className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-md border border-border/50 bg-background/60 px-2.5 py-2" data-pi-slot="pi-package-hit">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                    <span className="break-all font-mono text-[12.5px] font-medium">{hit.name}</span>
                    {hit.version ? <span className="font-mono text-2xs text-muted-foreground">{hit.version}</span> : null}
                    {hit.weeklyDownloads != null ? (
                      <span className="text-2xs text-muted-foreground">{t('settings:packages.search.weekly', { count: hit.weeklyDownloads, n: formatCount(hit.weeklyDownloads, i18n.language) })}</span>
                    ) : null}
                    {hit.publisher ? <span className="text-2xs text-muted-foreground/80">· {hit.publisher}</span> : null}
                  </div>
                  {hit.description ? <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground [text-wrap:pretty]">{hit.description}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {hit.homepage ? (
                    <button
                      type="button"
                      className="rounded-md p-1.5 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                      title={hit.homepage}
                      aria-label={t('settings:packages.search.homepage')}
                      onClick={() => void ipcClient.invoke('shell.openExternal', { url: hit.homepage! })}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                  {installed ? (
                    <span className="rounded bg-green-500/12 px-2 py-1 text-2xs font-medium text-green-700 dark:text-green-400">{t('settings:packages.search.installed')}</span>
                  ) : (
                    <button type="button" className={btnOutline} disabled={disabled} onClick={() => onInstall(hit.name)} data-pi-slot="pi-package-hit-install">
                      {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                      {installing ? t('settings:packages.installing') : t('settings:packages.install')}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
