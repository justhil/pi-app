import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { CloudDownload, Loader2, Plus, RefreshCw, Trash2 } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { Seg } from './settings-page-shared'
import { btnCompact, btnPrimary, inputCls } from './settings-controls'
import { npmPackageName, PiPackageSearchPanel } from './pi-package-search-panel'
import { packageErrorText } from './package-errors'

type Scope = 'global' | 'project'

export type ConfiguredPackage = {
  source: string
  scope: 'user' | 'project'
  filtered: boolean
  installedPath: string | null
}

type PackageUpdate = { source: string; displayName: string; type: string; scope: string }

/** Same matching the SDK uses for "is this the package I asked about": the source string itself. */
function updateFor(pkg: ConfiguredPackage, updates: PackageUpdate[]): PackageUpdate | undefined {
  const scope = pkg.scope === 'project' ? 'project' : 'user'
  return updates.find((u) => u.source === pkg.source && u.scope === scope)
}

/**
 * `pi install | remove | update | list` and `pi update --models` on the extensions page:
 * any npm / git / URL / local source, into all projects or just this one.
 */
export function PiPackagesSection({ workspaceId, onChanged }: { workspaceId: string | null; onChanged: () => void }) {
  const { t } = useTranslation()
  const [packages, setPackages] = useState<ConfiguredPackage[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [hasProject, setHasProject] = useState(false)
  const [source, setSource] = useState('')
  const [scope, setScope] = useState<Scope>('global')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [updates, setUpdates] = useState<PackageUpdate[] | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [installingName, setInstallingName] = useState<string | null>(null)
  const generation = useRef(0)
  const scopeArg = workspaceId ? { workspaceId } : {}

  const errorText = (error: unknown): string => packageErrorText(t, error)

  const reload = useCallback(() => {
    const request = ++generation.current
    void ipcClient.invoke('packages.list', workspaceId ? { workspaceId } : {}).then((res) => {
      if (request !== generation.current) return
      setLoaded(true)
      setHasProject(Boolean(res?.project))
      setLoadError(res?.ok ? null : String(res?.error || ''))
      setPackages(Array.isArray(res?.packages) ? res.packages : [])
    }).catch((e: unknown) => {
      if (request !== generation.current) return
      setLoaded(true)
      setLoadError(e instanceof Error ? e.message : String(e))
    })
  }, [workspaceId])

  useEffect(() => {
    reload()
    return () => { generation.current++ }
  }, [reload])

  const runBusy = async (key: string, task: () => Promise<void>) => {
    setBusy(key)
    try {
      await task()
    } catch (e: unknown) {
      toast.error(errorText(e instanceof Error ? e.message : e))
    } finally {
      setBusy(null)
      setInstallingName(null)
    }
  }

  const installedNames = useMemo(
    () => new Set(packages.map((pkg) => npmPackageName(pkg.source)).filter((name): name is string => Boolean(name))),
    [packages],
  )

  /** From the address box, or a search hit by npm name (always into the scope picked below). */
  const install = (fromSearch?: string) => {
    const value = fromSearch ? `npm:${fromSearch}` : source.trim()
    if (!value) return
    setInstallingName(fromSearch ?? null)
    void runBusy('install', async () => {
      const res = await ipcClient.invoke('packages.install', { source: value, scope, ...scopeArg })
      setLog(Array.isArray(res?.log) ? res.log : [])
      if (!res?.ok) {
        toast.error(t('settings:packages.installFailed', { error: errorText(res?.error) }))
        return
      }
      toast.success(t('settings:packages.installed', { source: value }))
      if (!fromSearch) setSource('')
      reload()
      onChanged()
    })
  }

  const remove = (pkg: ConfiguredPackage) => {
    const key = `${pkg.scope}:${pkg.source}`
    if (confirmRemove !== key) {
      setConfirmRemove(key)
      return
    }
    setConfirmRemove(null)
    void runBusy(`remove:${key}`, async () => {
      const res = await ipcClient.invoke('packages.remove', {
        source: pkg.source,
        scope: pkg.scope === 'project' ? 'project' : 'global',
        ...scopeArg,
      })
      if (!res?.ok) {
        toast.error(t('settings:packages.removeFailed', { error: errorText(res?.error) }))
        return
      }
      toast.success(t('settings:packages.removed', { source: pkg.source }))
      reload()
      onChanged()
    })
  }

  const update = (pkg?: ConfiguredPackage) => {
    const key = pkg ? `update:${pkg.scope}:${pkg.source}` : 'updateAll'
    void runBusy(key, async () => {
      const res = await ipcClient.invoke('packages.update', { ...(pkg ? { source: pkg.source } : {}), ...scopeArg })
      setLog(Array.isArray(res?.log) ? res.log : [])
      if (!res?.ok) {
        toast.error(t('settings:packages.updateFailed', { error: errorText(res?.error) }))
        return
      }
      const changed: string[] = Array.isArray(res.updated) ? res.updated : []
      if (changed.length > 0) toast.success(t('settings:packages.updatedList', { list: changed.join(', ') }))
      else toast.info(t('settings:packages.upToDate'))
      setUpdates((prev) => (prev && pkg ? prev.filter((u) => u.source !== pkg.source) : prev && !pkg ? [] : prev))
      reload()
      if (changed.length > 0) onChanged()
    })
  }

  const checkUpdates = () =>
    void runBusy('check', async () => {
      const res = await ipcClient.invoke('packages.checkUpdates', scopeArg)
      if (!res?.ok) {
        toast.error(t('settings:packages.checkFailed', { error: errorText(res?.error) }))
        return
      }
      const list: PackageUpdate[] = Array.isArray(res.updates) ? res.updates : []
      setUpdates(list)
      if (list.length === 0) toast.info(t('settings:packages.upToDate'))
      else toast.info(t('settings:packages.updatesFound', { count: list.length }))
    })

  const refreshModels = () =>
    void runBusy('models', async () => {
      const res = await ipcClient.invoke('models.refreshCatalog', scopeArg)
      if (!res?.ok) {
        toast.error(t('settings:packages.modelsFailed', { error: errorText(res?.error) }))
        return
      }
      const warnings: string[] = Array.isArray(res.warnings) ? res.warnings : []
      toast.success(t('settings:packages.modelsRefreshed'))
      if (warnings.length > 0) toast.warning(t('settings:packages.modelsSkipped', { list: warnings.join('; ') }))
    })

  const anyBusy = busy !== null

  return (
    <section data-pi-slot="pi-packages" className="mb-3 rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-[16rem] flex-1">
          <div className="text-[13.5px] font-medium">{t('settings:packages.title')}</div>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground [text-wrap:pretty]">{t('settings:packages.description')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={btnCompact} disabled={anyBusy || packages.length === 0} onClick={checkUpdates} data-pi-slot="pi-packages-check">
            {busy === 'check' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {t('settings:packages.checkUpdates')}
          </button>
          <button type="button" className={btnCompact} disabled={anyBusy || packages.length === 0} onClick={() => update()} data-pi-slot="pi-packages-update-all">
            {busy === 'updateAll' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
            {t('settings:packages.updateAll')}
          </button>
          <button type="button" className={btnCompact} disabled={anyBusy} onClick={refreshModels} data-pi-slot="pi-packages-models">
            {busy === 'models' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {t('settings:packages.refreshModels')}
          </button>
        </div>
      </div>

      <form
        className="mt-2.5 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          install()
        }}
      >
        <input
          className={cn(inputCls, 'min-w-[12rem] flex-1')}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="npm:@scope/pkg · git:github.com/user/repo · ./local/path"
          aria-label={t('settings:packages.sourceLabel')}
          spellCheck={false}
          disabled={anyBusy}
          data-pi-slot="pi-packages-source"
        />
        <Seg
          value={scope}
          label={t('settings:packages.scopeLabel')}
          disabled={anyBusy}
          options={[
            { id: 'global', label: t('settings:packages.scopeGlobal') },
            { id: 'project', label: t('settings:packages.scopeProject'), title: hasProject ? undefined : t('settings:packages.error.PACKAGE_NO_PROJECT') },
          ]}
          onChange={(v) => setScope(v === 'project' && !hasProject ? 'global' : v)}
        />
        <button type="submit" className={btnPrimary} disabled={anyBusy || !source.trim()} data-pi-slot="pi-packages-install">
          {busy === 'install' && !installingName ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          {busy === 'install' && !installingName ? t('settings:packages.installing') : t('settings:packages.install')}
        </button>
      </form>
      <p className="mt-1 text-[12px] leading-[1.55] text-muted-foreground">{t('settings:packages.sourceHint')}</p>

      <PiPackageSearchPanel installedNames={installedNames} disabled={anyBusy} installingName={installingName} onInstall={(name) => install(name)} />

      {loadError ? <div className="mt-2 text-xs text-destructive">{errorText(loadError)}</div> : null}

      <div className="mt-3 space-y-1.5" data-pi-slot="pi-packages-list">
        {packages.length > 0 ? (
          <div className="text-[12px] font-medium text-foreground-secondary">{t('settings:packages.installedHeading', { count: packages.length })}</div>
        ) : null}
        {loaded && packages.length === 0 && !loadError ? (
          <div className="rounded-md border border-dashed border-border/60 px-3 py-2 text-xs text-muted-foreground">{t('settings:packages.empty')}</div>
        ) : null}
        {packages.map((pkg) => {
          const key = `${pkg.scope}:${pkg.source}`
          const available = updates ? updateFor(pkg, updates) : undefined
          const confirming = confirmRemove === key
          return (
            <div key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5" data-pi-slot="pi-package-row">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="break-all font-mono text-[12.5px]">{pkg.source}</span>
                  <span className={cn('rounded-md px-1.5 py-px text-[11px] font-medium leading-4', pkg.scope === 'project' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
                    {pkg.scope === 'project' ? t('settings:packages.scopeProject') : t('settings:packages.scopeGlobal')}
                  </span>
                  {pkg.filtered ? <span className="rounded-md bg-muted px-1.5 py-px text-[11px] leading-4 text-muted-foreground">{t('settings:packages.filtered')}</span> : null}
                  {available ? <span className="rounded-md bg-amber-500/12 px-1.5 py-px text-[11px] font-medium leading-4 text-amber-700 dark:text-amber-300">{t('settings:packages.updateAvailable')}</span> : null}
                  {!pkg.installedPath ? <span className="rounded-md bg-destructive/10 px-1.5 py-px text-[11px] leading-4 text-destructive">{t('settings:packages.notInstalled')}</span> : null}
                </div>
                {pkg.installedPath ? <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/75" title={pkg.installedPath}>{pkg.installedPath}</div> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" className={btnCompact} disabled={anyBusy} onClick={() => update(pkg)}>
                  {busy === `update:${key}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
                  {t('settings:packages.update')}
                </button>
                <button
                  type="button"
                  // Quiet until hovered; red once it is asking to confirm.
                  className={cn(btnCompact, confirming ? 'bg-destructive/10 text-destructive ring-1 ring-destructive/40' : 'hover:bg-destructive/10 hover:text-destructive')}
                  disabled={anyBusy}
                  onClick={() => remove(pkg)}
                  onBlur={() => setConfirmRemove((cur) => (cur === key ? null : cur))}
                  data-pi-slot="pi-package-remove"
                >
                  {busy === `remove:${key}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  {confirming ? t('settings:packages.confirmRemove') : t('settings:packages.remove')}
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {log.length > 0 ? (
        <details className="mt-2 text-2xs text-muted-foreground">
          <summary className="cursor-pointer select-none">{t('settings:packages.log', { count: log.length })}</summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono">{log.join('\n')}</pre>
        </details>
      ) : null}
    </section>
  )
}
