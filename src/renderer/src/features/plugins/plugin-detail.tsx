import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { resolveAdapterText, type AdapterCatalog, type AdapterJson } from '@extension-compat/adapter-schema'
import type { ExtensionInfo } from '@shared/ipc-contract'
import { ArrowRight, ChevronLeft, PanelRight, Puzzle } from '@renderer/components/icons'
import { Switch } from '@renderer/components/ui/switch'
import { ExtensionConfigSubpage } from '@renderer/features/extension-ui/extension-config-subpage'
import { openSettingsToPage } from '@renderer/lib/agent-purge-store'
import { showChatPage } from '@renderer/lib/show-chat-page'
import { usePanelIntentStore } from '@renderer/stores/panel-intent-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { hasConfigPage, type PluginEntry } from './plugin-catalog'

type InstallScope = 'global' | 'project'
interface DetailProps {
  entry: PluginEntry
  catalog: AdapterCatalog
  scope: InstallScope
  onScopeChange: (next: InstallScope) => void
  installingId: string | null
  onInstall: (adapter: AdapterJson, title: string) => void
  onBack: () => void
}

export function extensionScope(ext: ExtensionInfo): string {
  if (ext.piScope === 'project' || ext.source === 'project') return 'settings:extensions.sourceProject'
  if (ext.piScope === 'user' || ext.source === 'global') return 'settings:extensions.sourceGlobal'
  return 'settings:extensions.sourcePackage'
}

function runtimeLabel(ext: ExtensionInfo): string {
  if (ext.inSettingsPackages === false) return 'settings:extensions.workerLoadHint'
  if (ext.capabilitySource !== 'runtime') return 'settings:extensions.staticEstimate'
  return ext.runtimeLoaded ? 'settings:extensions.runtimeConfirmed' : 'settings:extensions.runtimeNotLoaded'
}

export function PluginDetail({ entry, catalog, scope, onScopeChange, installingId, onInstall, onBack }: DetailProps) {
  const { t, i18n } = useTranslation()
  const { adapter, row, title, group } = entry
  const ext = row?.extension
  const workspace = useUIStore(s => s.currentWorkspace)
  const panel = useUIStore(s => adapter?.sidePanel && s.rightPanelCatalog.find(p => p.adapterId === adapter.id))
  const visible = useUIStore(s => !!panel && s.rightPanelPrefs[panel.id] !== false)
  const [customOpen, setCustomOpen] = useState(false)
  const info = adapter && resolveAdapterText(adapter, i18n.language)
  const available = group === 'available'
  const standalone = group === 'standalone'
  const Icon = standalone ? PanelRight : Puzzle
  const commands = [...new Set((ext ? ext.registeredCommands : [
    ...Object.keys(adapter?.slash ?? {}), ...(adapter?.match.commands ?? []),
  ]).map(name => name.startsWith('/') ? name : '/' + name))]
  const tools = ext ? ext.registeredTools : adapter?.match.tools ?? []
  const contributions = [
    adapter?.sidePanel && [t('settings:nav.rightPanels'), info?.sidePanel.label || title, info?.sidePanel.description],
    adapter?.toolCard && [t('common:workbench.timeline'), t('settings:extensions.capToolCard'), standalone && t('common:workbench.requiresExtension')],
    adapter?.widget && [t('common:workbench.drawer'), t('settings:extensions.capWidget')],
    adapter?.statusBar && [t('common:workbench.toolbar'), t('settings:extensions.capStatusBar')],
    adapter?.interact && [t('common:topbar.session'), t('settings:extensions.capInteract')],
    commands.length > 0 && [t('extension:registeredCommands'), commands.join('   ')],
    tools.length > 0 && [t('extension:registeredTools'), tools.join('   '), standalone && t('common:workbench.requiresExtension')],
  ]
  return (
    <article className="plugin-detail" data-testid="plugin-detail">
      <button type="button" className="workbench-button plugin-back" onClick={onBack}>
        <ChevronLeft className="size-3.5" />{t('common:back')}
      </button>
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-xl font-semibold tracking-tight">
          <Icon className="size-5 shrink-0" strokeWidth={1.6} /> <span className="truncate" title={title}>{title}</span>
        </h2>
        {panel && (visible ? (
          <button type="button" className="plugin-primary" onClick={() => {
            showChatPage()
            usePanelIntentStore.getState().toggleRightPanelTab(panel.id, false)
          }}>
            {t('common:workbench.openPanel')} <ArrowRight className="size-3.5" />
          </button>
        ) : (
          <button type="button" className="workbench-button" onClick={() => openSettingsToPage('rightPanels')}>
            {t('common:workbench.panelHidden')} <ArrowRight className="size-3.5" />
          </button>
        ))}
      </header>
      <p className="text-[13px] leading-relaxed text-foreground-secondary">{entry.description}</p>
      {ext && row && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{t(extensionScope(ext))} · {row.enabled ? t('settings:extensions.piEnabled') : t('settings:extensions.piDisabled')}</span>
        {row.canToggle && <Switch checked={row.enabled} disabled={row.busy} onCheckedChange={row.onToggle} aria-label={title} />}
        <span className={ext.loadError ? 'text-destructive' : ''}>{ext.loadError || t(runtimeLabel(ext))}</span>
      </div>}
      {available && adapter && <div className="space-y-2">
        <code className="block text-xs text-muted-foreground">{adapter.install?.source}</code>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('settings:extensions.installScopeHint')} className="h-8 rounded-md border border-border bg-background px-2 text-xs" value={scope}
            onChange={event => onScopeChange(event.target.value === 'project' ? 'project' : 'global')} disabled={!!installingId}>
            <option value="global">{t('settings:extensions.sourceGlobal')}</option>
            <option value="project" disabled={!workspace}>{t('common:workbench.scope')}</option>
          </select>
          <button type="button" disabled={!!installingId || (scope === 'project' && !workspace)} className="plugin-primary" onClick={() => onInstall(adapter, title)}>
            {installingId === adapter.id ? t('settings:extensions.installingBtn') : t('common:pluginsHub.install')}
          </button>
        </div>
        {info?.setup && <p className="text-xs leading-relaxed text-muted-foreground">{info.setup}</p>}
      </div>}
      {!adapter && <p className="text-xs text-muted-foreground">{ext?.tuiOnly ? t('settings:extensions.tuiOnly') : t('settings:extensions.noAdapter')}</p>}
      {contributions.some(Boolean) && <section>
        <h3>{t('common:workbench.contribution')}</h3>
        <dl>{contributions.map(item => item && <div className="plugin-attribute" key={String(item[0])}>
          <dt>{item[0]}</dt><dd>{item[1]}</dd>{item[2] && <dd className="text-xs text-muted-foreground">{item[2]}</dd>}
        </div>)}</dl>
      </section>}
      {adapter && !available && hasConfigPage(adapter) && <section>
        <h3>{t('common:pluginsHub.configure')}</h3>
        {(adapter.config?.customRenderer || adapter.config?.sections?.some(section => section.fields?.some(field => field.optionsFrom))) && !customOpen ? (
          <button type="button" className="workbench-button" onClick={() => setCustomOpen(true)}>{t('settings:adapters.openConfig')} <ArrowRight className="size-3.5" /></button>
        ) : <ExtensionConfigSubpage extensionId={adapter.id} embedded />}
      </section>}
      <details className="border-t border-border/50 py-3 text-xs">
        <summary className="cursor-pointer py-1 text-foreground-secondary">{t('common:workbench.diagnostics')}</summary>
        <dl className="mt-2">
          {adapter && <>
            <div className="plugin-attribute"><dt>{t('settings:adapters.title')}</dt><dd>{adapter.id} · {catalog.sources[adapter.id]} · {adapter.tier}</dd></div>
            {adapter.kind !== 'desktop' && <div className="plugin-attribute"><dt>{t('common:workbench.match')}</dt><dd>{ext?.id || t('common:workbench.unmatched')}</dd></div>}
            {Object.entries(adapter.match).map(([key, values]) => Array.isArray(values) && values.length > 0 && <div key={key} className="plugin-attribute"><dt>match.{key}</dt><dd>{values.join(', ')}</dd></div>)}
          </>}
          {ext && <div className="plugin-attribute"><dt>{t('settings:extensions.title')}</dt><dd>{ext.packageName || ext.name} {ext.version} · {ext.source}</dd></div>}
          {workspace && <div className="plugin-attribute"><dt>{t('common:workbench.scope')}</dt><dd>{workspace}</dd></div>}
        </dl>
      </details>
    </article>
  )
}
