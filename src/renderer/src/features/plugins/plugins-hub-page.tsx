import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, PanelRight, Plus, Puzzle, RefreshCw, Search, Settings, X } from '@renderer/components/icons'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import { openSettingsToPage } from '@renderer/lib/agent-purge-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { InstalledPluginItem } from './plugins-hub-items'
import { PluginsNpmSection } from './plugins-hub-npm-section'
import { PluginsGitHubAccount } from './plugins-github-account'
import { usePluginsHubData, type PluginCategory } from './use-plugins-hub-data'
import { buildPluginEntries, deriveCapabilities, type PluginGroup } from './plugin-catalog'
import { extensionScope, PluginDetail } from './plugin-detail'
import './plugins-hub.css'

const groups: PluginGroup[] = ['standalone', 'installed', 'available']
const filters = ['all', 'installed', 'available', 'standalone'] as const
const extras = ['skills', 'mcp', 'npm', 'github', 'diagnostics'] as const

export function PluginsHubPage() {
  const workspace = useUIStore(s => s.currentWorkspace) || ''
  return <PluginDirectory key={workspace} workspace={workspace} />
}

function PluginDirectory({ workspace }: { workspace: string }) {
  const { t, i18n } = useTranslation()
  const [category, setCategory] = useState<PluginCategory>('extensions')
  const [filter, setFilter] = useState<PluginGroup | 'all'>('all')
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const { installedRows, installCurated, refresh, catalog, probeState, installingId } = usePluginsHubData(category, scope)
  const entries = useMemo(() => buildPluginEntries(catalog?.adapters ?? [], installedRows, i18n.language), [catalog, installedRows, i18n.language])
  const term = query.trim().toLowerCase()
  const matches = entries.filter(item => !term || item.searchText.includes(term))
  const filtered = matches.filter(item => filter === 'all' || item.group === filter)
  const current = filtered.find(item => item.key === selected) ?? filtered[0]
  const secondaryRows = installedRows.filter(row => row.category === category && [row.title, row.subtitle].join(' ').toLowerCase().includes(term))
  const labels = {
    all: t('common:pluginsHub.filterAll'), installed: t('common:pluginsHub.installed'),
    available: t('common:workbench.available'), standalone: t('common:workbench.standalone'),
    skills: t('common:pluginsHub.filterSkills'), mcp: t('common:pluginsHub.filterMcp'),
    npm: 'npm', github: 'GitHub', diagnostics: t('common:workbench.diagnostics'),
  }
  function switchTo(next: PluginCategory, group: PluginGroup | 'all' = 'all') {
    // The npm view sends its query to a registry. Never forward a local search into it.
    if (category !== next) setQuery('')
    setCategory(next)
    setFilter(group)
    setSelected('')
  }
  const search = <div className="workbench-search">
    <Search className="size-3.5 shrink-0" />
    <input type="search" aria-label={t('common:pluginsHub.searchPlaceholder')} value={query}
      placeholder={category === 'extensions' ? t('settings:extensions.curatedSearchPlaceholder') : category === 'npm' ? t('common:pluginsHub.npmSection') : t('common:pluginsHub.searchPlaceholder')}
      onChange={e => { setQuery(e.target.value); setSelected('') }} />
    {query && <button type="button" className="workbench-icon" aria-label={t('common:sidebar.clearSearch')} onClick={() => setQuery('')}><X className="size-3.5" /></button>}
  </div>
  const empty = <p className="workbench-empty">{t('common:pluginsHub.emptyMatch')}</p>
  return <div className="plugin-hub" data-testid="plugins-hub-page">
    <header className="flex items-center gap-1.5">
      <h1 className="mr-auto text-[22px] font-semibold tracking-tight">{t('common:pluginsHub.title')}</h1>
      <span className="max-w-[45%] truncate text-xs text-muted-foreground" title={workspace}>{workspace.split(/[\\/]/).pop()}</span>
      {category !== 'github' && category !== 'npm' && <button type="button" className="workbench-icon" disabled={probeState === 'loading'} onClick={() => void refresh()} title={t('common:refresh')} aria-label={t('common:refresh')}><RefreshCw className="size-3.5" /></button>}
      <button type="button" className="workbench-icon" onClick={() => openSettingsToPage('extensions')} aria-label={t('common:pluginsHub.manageExtensions')} title={t('common:pluginsHub.manageExtensions')}><Settings className="size-4" /></button>
    </header>
    <nav className="plugin-filters" aria-label={t('common:pluginsHub.title')}>
      {filters.map(group => <button type="button" key={group} aria-pressed={category === 'extensions' && group === filter} onClick={() => switchTo('extensions', group)}>
        {labels[group]}{group !== 'all' && <span>{matches.filter(entry => entry.group === group).length}</span>}
      </button>)}
      {extras.map(key => <button type="button" key={key} aria-pressed={category === key} onClick={() => switchTo(key)}>
        {labels[key]}{key === 'diagnostics' && !!catalog?.errors.length && <span className="text-destructive">{catalog.errors.length}</span>}
      </button>)}
    </nav>
    {probeState === 'loading' ? <p role="status" className="workbench-empty">{t('common:loading')}</p>
      : probeState === 'error' ? <div role="alert" className="workbench-error">{t('common:operationFailed')} <button type="button" className="workbench-button" onClick={() => void refresh()}>{t('common:reload')}</button></div>
      : category === 'extensions' ? <div className="plugin-columns" data-detail={!!selected && current?.key === selected}>
        <section className="plugin-list">
          {search}
          <OverlayScrollHost className="mt-2 flex-1">
            {!filtered.length && empty}
            {groups.map(group => {
              const items = filtered.filter(entry => entry.group === group)
              if (!items.length) return null
              return <section key={group}>
                <h2>{labels[group]}</h2>
                {items.map(entry => {
                  const ext = entry.row?.extension
                  const Icon = group === 'standalone' ? PanelRight : Puzzle
                  const caps = entry.adapter ? deriveCapabilities(entry.adapter, t) : []
                  const summary = [ext && t(extensionScope(ext)), ext && !entry.row?.enabled && t('settings:extensions.piDisabled'),
                    ext?.loadError && t('common:app.status.failed'), ...caps].filter(Boolean).join(' · ') || entry.description
                  return <button type="button" className="plugin-row" key={entry.key} aria-current={entry === current} onClick={() => setSelected(entry.key)}>
                    <Icon className="size-4 shrink-0" strokeWidth={1.6} />
                    <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium text-foreground">{entry.title}</span>
                      {summary && <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={summary}>{summary}</span>}</span>
                    {group === 'available' ? <Plus className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                  </button>
                })}
              </section>
            })}
          </OverlayScrollHost>
        </section>
        {current && catalog && <OverlayScrollHost className="plugin-detail-scroll" key={current.key}>
          <PluginDetail entry={current} catalog={catalog} scope={scope} onScopeChange={setScope} installingId={installingId} onInstall={installCurated} onBack={() => setSelected('')} />
        </OverlayScrollHost>}
      </div> : <OverlayScrollHost className="flex-1" scrollClassName="py-5" key={category}>
        <div className="mx-auto max-w-[820px] px-1">
          {category !== 'github' && <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="min-w-40 flex-1">{search}</div>
            {(category === 'mcp' || category === 'skills') && <button type="button" className="workbench-button" onClick={() => openSettingsToPage(category)}>
              {category === 'mcp' ? t('common:pluginsHub.addMcp') : t('common:pluginsHub.manageSkills')}
            </button>}
          </div>}
          {category === 'github' ? <PluginsGitHubAccount />
            : category === 'npm' ? <>{term.length < 2 && <p className="text-xs text-muted-foreground">{t('common:pluginsHub.npmSectionHint')}</p>}<PluginsNpmSection query={query} onInstalled={() => void refresh()} /></>
            : category === 'diagnostics' ? <>
              {catalog?.errors.map((err, index) => <p role="alert" key={index} className="workbench-error break-words">{err.adapterId} ({err.source}): {err.message}</p>)}
              {catalog?.adapters.filter(a => [a.id, a.displayName, ...a.match.names ?? []].join(' ').toLowerCase().includes(term)).map(a => {
                const bound = installedRows.filter(row => row.extension?.adapterId === a.id)
                return <div className="plugin-attribute" key={a.id}>
                  <code>{a.id}</code><span>{catalog.sources[a.id]} · {a.tier}</span>
                  <span className="text-muted-foreground">{bound.map(row => row.extension?.id).join(', ') || (a.alwaysVisible || a.kind === 'desktop' ? labels.standalone : t('common:workbench.unmatched'))}</span>
                </div>
              })}
            </> : secondaryRows.length ? secondaryRows.map(row => <InstalledPluginItem key={row.uid} row={row} />) : empty}
        </div>
      </OverlayScrollHost>}
  </div>
}
