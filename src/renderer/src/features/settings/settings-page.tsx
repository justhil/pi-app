import { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { ExtensionConfigSubpage } from '@renderer/features/extension-ui/extension-config-subpage'
import { ModelsSettingsPanel } from '@renderer/features/settings/models-settings-panel'
import { SlidersHorizontal, Palette, Cpu, Puzzle, Zap, MessageSquareText,
  Bot, ChevronLeft, LayoutPanelLeft, Boxes, Search, X, Plug, Network, Smartphone, Terminal, type AppIconComponent, Activity } from '@renderer/components/icons'
import { SkillsSettingsPanel } from '@renderer/features/settings/skills-settings-panel'
import { McpSettingsPanel } from '@renderer/features/settings/mcp-settings-panel'
import { ModelRoutingPanel } from '@renderer/features/settings/model-routing-panel'
import { PromptsSettingsPanel } from '@renderer/features/settings/prompts-settings-panel'
import {
  SettingsMain,
  SettingsNav,
  SettingsNavGroup,
  SettingsNavItem,
} from '@renderer/features/settings/settings-shell'
import { RightPanelsSettings } from '@renderer/features/settings/right-panels-settings'
import { MobileSettingsPanel } from '@renderer/features/settings/mobile-settings-panel'
import { UsageSettingsPanel } from '@renderer/features/settings/usage-settings-panel'
import { SshSettingsPage } from '@renderer/features/settings/ssh-settings-page'
import { SettingsDraftProvider } from '@renderer/features/settings/settings-draft-context'
import { SettingsSaveBar } from '@renderer/features/settings/settings-save-bar'
import { invalidateRightPanelCatalog } from '@renderer/lib/right-panel-runtime'
import { GeneralSettings, AppearanceSettings, PiSettings } from '@renderer/features/settings/settings-general-appearance'
import { ExtensionsSettings } from '@renderer/features/settings/settings-extensions-panel'
import { consumePendingSettingsPage } from '@renderer/lib/agent-purge-store'
import { PurgeSettingsPanel } from '@renderer/features/settings/purge-settings-panel'
import { SettingsSearchContext } from './settings-page-shared'
import { AdaptersSettings } from '@renderer/features/settings/settings-adapters-panel'

type SettingsPage = 'general' | 'appearance' | 'rightPanels' | 'pi' | 'purge' | 'models' | 'skills' | 'prompts' | 'extensions' | 'mcp' | 'routing' | 'adapters' | 'mobile' | 'ssh' | 'usage'

type NavGroup = { key: string; labelKey: string; pages: { key: SettingsPage; icon: AppIconComponent }[] }

const NAV_GROUPS: NavGroup[] = [
  {
    key: 'app',
    labelKey: 'settings:nav.groupApp',
    pages: [
      { key: 'general', icon: SlidersHorizontal },
      { key: 'appearance', icon: Palette },
      { key: 'rightPanels', icon: LayoutPanelLeft },
      { key: 'usage', icon: Activity },
    ],
  },
  {
    // Ways to reach this desktop from elsewhere (phone) or to run pi elsewhere (SSH).
    key: 'connect',
    labelKey: 'settings:nav.groupConnect',
    pages: [
      { key: 'mobile', icon: Smartphone },
      { key: 'ssh', icon: Terminal },
    ],
  },
  {
    key: 'agent',
    labelKey: 'settings:nav.groupAgent',
    pages: [
      { key: 'pi', icon: Cpu },
      { key: 'purge', icon: Bot },
      { key: 'models', icon: Boxes },
      { key: 'routing', icon: Network },
    ],
  },
  {
    key: 'resources',
    labelKey: 'settings:nav.groupResources',
    pages: [
      { key: 'skills', icon: Zap },
      { key: 'prompts', icon: MessageSquareText },
      { key: 'extensions', icon: Puzzle },
      { key: 'mcp', icon: Plug },

    ],
  },
]

function AdapterDiagnostics() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return <details className="my-4 border-t border-border/60 py-3" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer text-sm text-muted-foreground">{t('common:workbench.diagnostics')}</summary>
    {open && <AdaptersSettings />}
  </details>
}

const WIDE_PAGES: SettingsPage[] = ['appearance', 'rightPanels', 'pi', 'purge', 'models', 'skills', 'prompts', 'extensions', 'mcp', 'adapters', 'usage']

export function SettingsPage() {
  const { t } = useTranslation()
  const [page, setPage] = useState<SettingsPage>(() => {
    const pending = consumePendingSettingsPage()
    return pending === 'adapters' ? 'extensions' : (pending as SettingsPage) || 'general'
  })
  const [settingsQuery, setSettingsQuery] = useState('')
  const [configExt, setConfigExt] = useState<string | null>(null)
  const pendingExtensionConfig = useUIStore((s) => s.pendingExtensionConfig)
  const requestExtensionConfig = useUIStore((s) => s.requestExtensionConfig)

  // 外置 adapter.json 可能在设置外被修改；进入设置时刷新 Main 缓存与右栏目录
  useEffect(() => {
    invalidateRightPanelCatalog()
    void ipcClient.invoke('adapters.json.catalog', { refresh: true, workspaceId: useUIStore.getState().currentWorkspace || '' }).catch(() => {})
    const onOpenPage = (ev: Event) => {
      const target = (ev as CustomEvent<{ page?: SettingsPage }>).detail?.page
      if (target) {
        setConfigExt(null)
        setPage(target === 'adapters' ? 'extensions' : target)
      }
    }
    window.addEventListener('pi-desktop:open-settings-page', onOpenPage)
    return () => window.removeEventListener('pi-desktop:open-settings-page', onOpenPage)
  }, [])

  // B-layer slash config-page routing -> open embedded config subpage
  useEffect(() => {
    if (pendingExtensionConfig) {
      setConfigExt(pendingExtensionConfig)
      setPage('extensions')
      requestExtensionConfig(null)
    }
  }, [pendingExtensionConfig, requestExtensionConfig])

  const wide = WIDE_PAGES.includes(page)
  const filteredGroups = useMemo(() => {
    const query = settingsQuery.trim().toLocaleLowerCase()
    return NAV_GROUPS.map((group) => ({ ...group, pages: group.pages.filter((item) => {
      if (!query) return true
      const text = `${item.key} ${t(`settings:nav.${item.key}`)} ${JSON.stringify(t(`settings:${item.key}`, { returnObjects: true }))} ${item.key === 'general' ? JSON.stringify(t('common:shortcuts', { returnObjects: true })) : ''} ${item.key === 'ssh' ? `${t('ssh:title')} ${t('ssh:description')}` : ''}`
      return text.toLocaleLowerCase().includes(query)
    }) })).filter((group) => group.pages.length > 0)
  }, [settingsQuery, t])
  const pages = filteredGroups.flatMap((group) => group.pages)
  const selectedVisible = pages.some((item) => item.key === page)
  const firstMatch = pages[0]?.key
  useEffect(() => {
    if (!selectedVisible && firstMatch) setPage(firstMatch)
  }, [selectedVisible, firstMatch])

  return (
    <SettingsDraftProvider>
      <SettingsSearchContext.Provider value={settingsQuery}>
      <div className="settings-layout flex h-full min-h-0 w-full overflow-hidden">
        <SettingsNav title={t('settings:title')}>
          <div className="workbench-search mx-1">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <input type="search" value={settingsQuery} aria-label={t('settings:search')} placeholder={t('settings:search')} onChange={(event) => { setSettingsQuery(event.target.value); setConfigExt(null) }} />
            {settingsQuery && <button type="button" className="workbench-icon" aria-label={t('common:sidebar.clearSearch')} onClick={() => setSettingsQuery('')}><X className="h-3.5 w-3.5" /></button>}
          </div>
          {filteredGroups.map((group) => (
            <SettingsNavGroup key={group.key} label={t(group.labelKey)}>
              {group.pages.map((p) => (
                <SettingsNavItem
                  key={p.key}
                  active={page === p.key}
                  icon={p.icon}
                  label={t(`settings:nav.${p.key}`)}
                  onClick={() => {
                    setConfigExt(null)
                    setPage(p.key)
                  }}
                />
              ))}
            </SettingsNavGroup>
          ))}
        </SettingsNav>

        {configExt ? (
          // 适配器配置子页：仍不进草稿、不挂保存栏，仅在主区替换内容
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-[var(--bg-base)] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setConfigExt(null)}
                className="electron-no-drag chrome-icon-btn flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ChevronLeft className="h-3 w-3" strokeWidth={2} />
                {t('common:pluginsHub.manageExtensions')}
              </button>
              <span className="text-base font-medium">{t('settings:adapters.configTitle', { id: configExt })}</span>
            </div>
            <SettingsMain wide pageKey={`ext:${configExt}`}>
              <ExtensionConfigSubpage extensionId={configExt} />
            </SettingsMain>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {settingsQuery.trim() && <div className="settings-search-summary flex shrink-0 items-center justify-between gap-3 border-b border-border/40 px-5 py-2 text-xs text-foreground-secondary"><span role="status">{t('settings:searchResults', { count: pages.length })}</span><button type="button" className="workbench-button" onClick={() => setSettingsQuery('')}>{t('common:sidebar.clearSearch')}</button></div>}
          <SettingsMain wide={wide} pageKey={page} footer={page === 'usage' ? undefined : <SettingsSaveBar wide={wide} />}>
            {pages.length === 0 ? <div className="workbench-empty"><Search className="h-6 w-6 opacity-50" /><p>{t('settings:noSearchResults')}</p><span>{t('settings:searchHint')}</span></div> : <>
            {page === 'general' && <GeneralSettings />}
            {page === 'appearance' && <AppearanceSettings />}
            {page === 'rightPanels' && <RightPanelsSettings />}
            {page === 'pi' && <PiSettings />}
            {page === 'purge' && <PurgeSettingsPanel />}
            {page === 'models' && <ModelsSettingsPanel />}
            {page === 'skills' && <SkillsSettingsPanel />}
            {page === 'prompts' && <PromptsSettingsPanel />}
            {page === 'extensions' && <>
              <ExtensionsSettings />
              <AdapterDiagnostics />
            </>}
            {page === 'mcp' && <McpSettingsPanel />}
            {page === 'routing' && <ModelRoutingPanel />}

            {page === 'mobile' && <MobileSettingsPanel />}
            {page === 'ssh' && <SshSettingsPage />}
            {page === 'usage' && <UsageSettingsPanel />}
            </>}
          </SettingsMain>
          </div>
        )}
      </div>
      </SettingsSearchContext.Provider>
    </SettingsDraftProvider>
  )
}
