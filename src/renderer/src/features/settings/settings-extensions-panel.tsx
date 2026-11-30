import { useState, useEffect, useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useAdapterCatalog } from '@renderer/lib/adapter-catalog'
import { useUIStore } from '@renderer/stores/ui-store'
import { SettingsPageHeader } from '@renderer/features/settings/settings-shell'
import { btnDanger } from '@renderer/features/settings/settings-controls'
import { Switch } from '@renderer/components/ui/switch'
import { Check, Dot, Loader2, Puzzle, Trash2 } from '@renderer/components/icons'
import { SettingsEmpty } from '@renderer/features/settings/settings-page-shared'
import { AdaptedExtensionsInstaller } from './adapted-extensions-installer'
import { PiPackagesSection } from './pi-packages-section'

export function ExtensionsSettings() {
  const { t } = useTranslation()
  const workspaceId = useUIStore((state) => state.currentWorkspace) || ''
  const adapterCatalog = useAdapterCatalog(workspaceId)
  const generation = useRef(0)
  interface ExtRow {
    id: string
    name?: string
    source?: string
    description?: string
    compatibility?: string
    piSync?: boolean
    piEnabled?: boolean
    enabled?: boolean
    inSettingsPackages?: boolean
    workerLoadHint?: string
    loadError?: string
    registeredTools?: string[]
    registeredCommands?: string[]
    capabilitySource?: 'static' | 'runtime'
    runtimeLoaded?: boolean
    adapterId?: string
    tuiOnly?: boolean
  }
  type MissingPkg = { entry: string; repoFolder: string }
  const [extensions, setExtensions] = useState<ExtRow[]>([])
  const [runtimeTools, setRuntimeTools] = useState<Array<{ name?: string }>>([])
  const [missingRuntime, setMissingRuntime] = useState<MissingPkg[]>([])
  const [syncing, setSyncing] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const refreshExtensions = useCallback(() => {
    const request = ++generation.current
    ipcClient.invoke('extensions.list', { workspaceId }).then((res) => {
      if (request === generation.current) setExtensions(res?.extensions || [])
    }).catch(() => { if (request === generation.current) setExtensions([]) })
    ipcClient.invoke('extensions.missingRuntimePackages').then((res) => {
      setMissingRuntime(res?.missing || [])
    })
    ipcClient.invoke('runtime.getState', { includeTools: true }).then((res) => {
      setRuntimeTools(Array.isArray(res?.state?.tools) ? res.state.tools : [])
    }).catch(() => setRuntimeTools([]))
  }, [workspaceId])

  useEffect(() => {
    refreshExtensions()
    return () => { generation.current++ }
  }, [refreshExtensions])

  const handleToggle = async (ext: ExtRow) => {
    if (!ext.piSync) {
      toast.error(ext.inSettingsPackages === false ? t('settings:extensions.workerLoadHint') : t('settings:extensions.notSynced'))
      return
    }
    const next = !(ext.piEnabled ?? ext.enabled)
    setTogglingId(ext.id)
    try {
      const res = await ipcClient.invoke('extensions.setEnabled', { extensionId: ext.id, enabled: next })
      if (!res?.ok) {
        toast.error(res?.error || t('common:saveFailed'))
        return
      }
      toast.success(next ? t('settings:extensions.piEnabled') : t('settings:extensions.piDisabled'))
      refreshExtensions()
    } catch (e) {
      toast.error(t('common:operationFailed'))
    } finally {
      setTogglingId(null)
    }
  }

  // Global/project extension files go to the Recycle Bin; the button asks once more first.
  const handleDelete = async (ext: ExtRow) => {
    if (confirmDelete !== ext.id) {
      setConfirmDelete(ext.id)
      return
    }
    setConfirmDelete(null)
    setDeletingId(ext.id)
    try {
      const res = await ipcClient.invoke('extensions.delete', { extensionId: ext.id, ...(workspaceId ? { workspaceId } : {}) })
      if (!res?.ok) {
        const error = String(res?.error || '')
        toast.error(error === 'EXTENSION_DELETE_NOT_ALLOWED'
          ? t('settings:extensions.deleteNotAllowed')
          : t('settings:extensions.deleteFailed', { error: error.replace(/^TRASH_FAILED: /, '') }))
        return
      }
      toast.success(t('settings:extensions.deleted', { name: ext.name || ext.id }))
      refreshExtensions()
    } catch {
      toast.error(t('common:operationFailed'))
    } finally {
      setDeletingId(null)
    }
  }

  const COMPAT_STYLES: Record<string, string> = {
    native: 'bg-green-500/10 text-green-600 dark:text-green-400',
    basic: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
    headless: 'bg-muted text-muted-foreground',
    blocked: 'bg-destructive/10 text-destructive',
  }

  const COMPAT_LABELS: Record<string, string> = {
    native: t('settings:extensions.compatNative'),
    basic: t('settings:extensions.compatBasic'),
    headless: t('settings:extensions.compatHeadless'),
    blocked: t('settings:extensions.compatBlocked'),
  }

  const runtimeNames = new Set(runtimeTools.map((t) => t.name))
  const watchedTools = ['fast_context_search', 'search', 'search_sources', 'ffgrep', 'fffind']

  return (
    <div className="w-full">
      <SettingsPageHeader
        title={t('settings:extensions.title')}
        description={t('settings:extensions.description')}
      />
      {(adapterCatalog?.errors.length ?? 0) > 0 && (
        <div
          role="alert"
          data-testid="adapter-catalog-errors"
          className="mb-3 rounded-lg border border-destructive/35 bg-destructive/8 p-3 text-xs text-destructive"
        >
          <div className="font-medium">{t('settings:adapters.loadErrorsTitle')}</div>
          <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
            {adapterCatalog?.errors.map((err, idx) => (
              <li key={`${err.adapterId}-${idx}`}>
                {err.adapterId} ({err.source}): {err.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {missingRuntime.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-500/35 bg-amber-500/8 p-3">
          <div className="text-sm font-medium text-amber-800 dark:text-amber-200">{t('settings:extensions.missingRuntime')}</div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t('settings:extensions.missingRuntimeDesc')}
          </p>
          <ul className="mt-2 space-y-1 font-mono text-xs text-muted-foreground">
            {missingRuntime.map((m) => (
              <li key={m.entry}>· {m.repoFolder} → {m.entry}</li>
            ))}
          </ul>
          <button
            type="button"
            disabled={syncing}
            className={cn(btnDanger, 'mt-2')}
            onClick={() => {
              setSyncing(true)
              ipcClient.invoke('extensions.syncGitPackages').then((r) => {
                if (r?.added?.length) toast.success(t('settings:extensions.syncSuccess', { list: r.added.join(', ') }))
                else if (r?.error) toast.error(r.error)
                refreshExtensions()
              }).catch(() => toast.error(t('settings:extensions.syncFailed'))).finally(() => setSyncing(false))
            }}
          >
            {syncing ? t('settings:extensions.syncing') : t('settings:extensions.writePackages')}
          </button>
        </div>
      )}
      <div className="mb-3 rounded-lg border border-border/50 bg-muted/20 p-2.5">
        <div className="text-2xs font-medium uppercase tracking-wider text-muted-foreground/75">
          {t('settings:extensions.workerTools')} {runtimeTools.length ? `(${runtimeTools.length})` : t('settings:extensions.workerToolsEmpty')}
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {watchedTools.map((name) => (
            <span
              key={name}
              className={cn(
                'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-2xs',
                runtimeNames.has(name) ? 'bg-green-500/10 text-green-700 dark:text-green-400' : 'bg-muted text-muted-foreground/75',
              )}
            >
              {runtimeNames.has(name)
                ? <Check className="h-3 w-3" strokeWidth={2} />
                : <Dot className="h-3 w-3" strokeWidth={2} />}
              {name}
            </span>
          ))}
        </div>
      </div>
      <PiPackagesSection workspaceId={workspaceId || null} onChanged={refreshExtensions} />
      <AdaptedExtensionsInstaller
        workspaceId={workspaceId || null}
        extensions={extensions}
        onInstalled={refreshExtensions}
      />
      {extensions.length === 0 ? (
        <SettingsEmpty icon={Puzzle} title={t('settings:extensions.empty')} hint={t('settings:extensions.emptyHint')} />
      ) : (
        <div className="space-y-2">
          {extensions.map((ext) => {
            const isOn = ext.piEnabled ?? ext.enabled
            const canToggle = ext.piSync === true
            const canDelete = ext.source === 'global' || ext.source === 'project'
            const confirming = confirmDelete === ext.id
            return (
              <div key={`${ext.source}-${ext.id}`} className="rounded-lg border border-border/60 bg-card/40 p-3">
                <div className="flex items-center justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-base font-medium">{ext.name}</span>
                      <span className={cn('rounded px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider', COMPAT_STYLES[ext.compatibility ?? ''])}>
                        {COMPAT_LABELS[ext.compatibility ?? ''] || ext.compatibility}
                      </span>
                      <span className={cn(
                        'rounded px-1.5 py-0.5 text-2xs font-medium uppercase',
                        ext.source === 'project' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
                      )}>
                        {ext.source === 'package' ? t('settings:extensions.sourcePackage') : ext.source === 'project' ? t('settings:extensions.sourceProject') : t('settings:extensions.sourceGlobal')}
                      </span>
                      {ext.piSync ? (
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 text-2xs font-medium',
                            isOn ? 'bg-green-500/12 text-green-700 dark:text-green-400' : 'bg-muted text-muted-foreground',
                          )}
                        >
                          {isOn ? t('settings:extensions.piEnabled') : t('settings:extensions.piDisabled')}
                        </span>
                      ) : (
                        <span className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground">{t('settings:extensions.notSynced')}</span>
                      )}
                    </div>
                    {ext.description && (
                      <div className="mt-0.5 truncate text-xs text-muted-foreground/70">{ext.description}</div>
                    )}
                    <div className="mt-1 text-2xs text-muted-foreground">
                      {t(`settings:extensions.${ext.capabilitySource === 'runtime' ? ext.runtimeLoaded ? 'runtimeConfirmed' : 'runtimeNotLoaded' : 'staticEstimate'}`)}
                    </div>
                    {(ext.registeredTools?.length ?? 0) > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(ext.registeredTools ?? []).map((t: string) => (
                          <span key={t} className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                    {(ext.registeredCommands?.length ?? 0) > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(ext.registeredCommands ?? []).map((c: string) => (
                          <span key={c} className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                            /{c}
                          </span>
                        ))}
                      </div>
                    )}
                    {ext.adapterId ? (
                      <div className="mt-1 text-2xs text-green-700 dark:text-green-400">
                        {t('settings:extensions.adapterLinked')}<span className="font-medium">{ext.adapterId}</span>
                      </div>
                    ) : ext.tuiOnly ? (
                      <div className="mt-1 text-2xs italic text-muted-foreground/70">
                        {t('settings:extensions.tuiOnly')}
                      </div>
                    ) : (
                      <div className="mt-1 text-2xs italic text-muted-foreground/50">
                        {t('settings:extensions.noAdapter')}
                      </div>
                    )}
                    {ext.inSettingsPackages === false && ext.workerLoadHint && (
                      <div className="mt-1.5 rounded bg-amber-500/10 px-2 py-1 text-2xs text-amber-900 dark:text-amber-200">
                        {ext.workerLoadHint}
                      </div>
                    )}
                    {ext.loadError && (
                      <div className="mt-1 text-2xs text-destructive">{ext.loadError}</div>
                    )}
                    {ext.source === 'package' && (
                      <div className="mt-1 text-2xs text-muted-foreground" data-pi-slot="extension-package-hint">
                        {t('settings:extensions.packageRemoveHint')}
                      </div>
                    )}
                  </div>
                  <div className="ml-3 flex shrink-0 items-center gap-2">
                    {canDelete && (
                      <button
                        type="button"
                        data-pi-slot="extension-delete"
                        className={btnDanger}
                        title={t('settings:extensions.deleteTitle')}
                        disabled={deletingId != null}
                        onClick={() => void handleDelete(ext)}
                        onBlur={() => setConfirmDelete((cur) => (cur === ext.id ? null : cur))}
                      >
                        {deletingId === ext.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        {confirming ? t('settings:extensions.confirmDelete') : t('settings:extensions.delete')}
                      </button>
                    )}
                    <Switch
                      checked={isOn}
                      onCheckedChange={() => void handleToggle(ext)}
                      disabled={!canToggle || togglingId === ext.id}
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

