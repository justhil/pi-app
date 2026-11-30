import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ArrowRight, Check, ExternalLink, Loader2, Plus, Puzzle } from '@renderer/components/icons'
import { useAdapterCatalog } from '@renderer/lib/adapter-catalog'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { npmPackageName, type PackageHit } from '@renderer/features/settings/pi-package-search-panel'
import { packageErrorText } from '@renderer/features/settings/package-errors'

const DEBOUNCE_MS = 450
const COLLAPSED = 6

function compact(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

/**
 * While the plugins page has a search term, also look on npm for `pi-package` packages
 * (what pi.dev/packages lists) and install one with a click. Featured ones are not repeated.
 */
export function PluginsNpmSection({ query, onInstalled }: { query: string; onInstalled: () => void }) {
  const { t, i18n } = useTranslation()
  const workspaceId = useUIStore((s) => s.currentWorkspace) || ''
  const catalog = useAdapterCatalog(workspaceId)
  const [hits, setHits] = useState<PackageHit[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [configured, setConfigured] = useState<Set<string>>(() => new Set())
  const [installing, setInstalling] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const request = useRef(0)
  const term = query.trim()

  const featured = useMemo(() => {
    const names = new Set<string>()
    for (const adapter of catalog?.adapters ?? []) {
      const name = adapter.install?.source ? npmPackageName(adapter.install.source) : null
      if (name) names.add(name)
    }
    return names
  }, [catalog?.adapters])

  const loadConfigured = useCallback(() => {
    void ipcClient.invoke('packages.list', workspaceId ? { workspaceId } : {}).then((res) => {
      const names = (Array.isArray(res?.packages) ? res.packages : [])
        .map((pkg: { source?: string }) => npmPackageName(String(pkg.source ?? '')))
        .filter((name: string | null): name is string => Boolean(name))
      setConfigured(new Set(names))
    }).catch(() => undefined)
  }, [workspaceId])

  useEffect(() => { loadConfigured() }, [loadConfigured])

  useEffect(() => {
    setShowAll(false)
    if (term.length < 2) {
      setHits(null)
      setError(null)
      setLoading(false)
      return
    }
    const id = ++request.current
    setLoading(true)
    const timer = setTimeout(() => {
      void ipcClient.invoke('packages.search', { query: term }).then((res) => {
        if (id !== request.current) return
        if (!res?.ok) {
          setError(t('settings:packages.search.failed', { error: packageErrorText(t, res?.error) }))
          setHits([])
          return
        }
        setError(null)
        setHits(Array.isArray(res.packages) ? res.packages : [])
      }).catch((e: unknown) => {
        if (id !== request.current) return
        setError(t('settings:packages.search.failed', { error: packageErrorText(t, e instanceof Error ? e.message : e) }))
        setHits([])
      }).finally(() => {
        if (id === request.current) setLoading(false)
      })
    }, DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [term, t])

  const install = async (name: string) => {
    if (installing) return
    setInstalling(name)
    try {
      const res = await ipcClient.invoke('packages.install', { source: `npm:${name}`, scope: 'global', ...(workspaceId ? { workspaceId } : {}) })
      if (!res?.ok) {
        toast.error(t('settings:packages.installFailed', { error: packageErrorText(t, res?.error) }))
        return
      }
      toast.success(t('settings:packages.installed', { source: name }))
      loadConfigured()
      onInstalled()
    } finally {
      setInstalling(null)
    }
  }

  if (term.length < 2) return null
  const list = (hits ?? []).filter((hit) => !featured.has(hit.name.toLowerCase()))
  const visible = showAll ? list : list.slice(0, COLLAPSED)

  return (
    <section className="mt-9" data-pi-slot="plugins-npm-section">
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-[13px] font-semibold text-foreground">{t('common:pluginsHub.npmSection')}</h2>
          <span className="truncate text-[11.5px] text-foreground-secondary/60">{t('common:pluginsHub.npmSectionHint')}</span>
        </div>
        {list.length > COLLAPSED ? (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1 text-[12px] text-foreground-secondary hover:text-foreground"
          >
            <span>{showAll ? t('common:pluginsHub.showLess') : t('common:pluginsHub.showAllCount', { count: list.length })}</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        ) : null}
      </div>

      {loading && !hits ? (
        <p className="flex items-center gap-2 px-1 py-3 text-[12.5px] text-foreground-secondary/70">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('common:pluginsHub.npmSearching')}
        </p>
      ) : error ? (
        <p className="rounded-xl border border-dashed border-destructive/40 px-4 py-4 text-center text-[12.5px] text-destructive">{error}</p>
      ) : list.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/50 px-4 py-6 text-center text-[12.5px] text-foreground-secondary/70">
          {loading ? t('common:pluginsHub.npmSearching') : t('common:pluginsHub.npmEmpty')}
        </p>
      ) : (
        <div className={`-mx-3.5 grid grid-cols-1 gap-x-4 gap-y-1 md:grid-cols-2 ${loading ? 'opacity-60' : ''}`} data-pi-slot="plugins-npm-results">
          {visible.map((hit) => {
            const isInstalled = configured.has(hit.name.toLowerCase())
            const meta = [
              hit.weeklyDownloads != null ? t('settings:packages.search.weekly', { n: compact(hit.weeklyDownloads, i18n.language) }) : null,
              hit.publisher,
              hit.version ? `v${hit.version}` : null,
            ].filter(Boolean).join(' · ')
            return (
              <div
                key={hit.name}
                className="group flex items-start gap-3.5 rounded-2xl border border-transparent px-3.5 py-3.5 transition-colors hover:border-border/50 hover:bg-foreground/[0.04]"
                data-pi-slot="plugins-npm-hit"
              >
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border/60 bg-foreground/[0.05] text-foreground-secondary">
                  <Puzzle className="h-4 w-4" strokeWidth={1.7} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="line-clamp-2 min-w-0 break-all text-[13.5px] font-semibold leading-snug text-foreground" title={hit.name}>{hit.name}</span>
                    {hit.homepage ? (
                      <button
                        type="button"
                        title={hit.homepage}
                        aria-label={t('settings:packages.search.homepage')}
                        onClick={() => void ipcClient.invoke('shell.openExternal', { url: hit.homepage! })}
                        className="shrink-0 text-foreground-secondary/55 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                  {hit.description ? (
                    <p className="mt-0.5 line-clamp-2 text-[12px] leading-[1.45] text-foreground-secondary/80">{hit.description}</p>
                  ) : null}
                  {meta ? <div className="mt-1 truncate text-[11px] text-foreground-secondary/55">{meta}</div> : null}
                </div>
                <div className="shrink-0 pt-0.5">
                  {isInstalled ? (
                    <span
                      title={t('common:pluginsHub.installed')}
                      className="flex h-7 w-7 items-center justify-center rounded-lg bg-foreground/[0.07]"
                    >
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={installing !== null}
                      onClick={() => void install(hit.name)}
                      title={t('common:pluginsHub.install')}
                      aria-label={`${t('common:pluginsHub.install')} ${hit.name}`}
                      className="flex h-7 w-7 items-center justify-center rounded-lg bg-foreground/[0.08] text-foreground transition-colors hover:bg-foreground/[0.16] disabled:opacity-50"
                    >
                      {installing === hit.name ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
