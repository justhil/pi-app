import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Minus, Monitor, Moon, Plus, RotateCcw, Sparkles, Sun, ThemedIcon, type AppIconComponent } from '@renderer/components/icons'
import { highlightPiSlot } from '@renderer/lib/theme/apply-ui-customization'
import {
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  applyUiZoom,
  onUiZoomChange,
  readUiZoom,
  stepUiZoom,
} from '@renderer/lib/ui-zoom'
import { btnCompact } from './settings-controls'
import { ICON_THEMES, type IconTheme } from '@shared/icon-theme'
import { useSettingsDraft } from './settings-draft-context'
import { SettingRow, SettingsSearchContext, SettingsSection } from './settings-page-shared'
import { SettingsPageHeader } from './settings-shell'
import { AppearanceBackground } from './appearance-background'
import { AppearanceAdvancedSettings, AppearanceThemePresets } from './appearance-theme-editor'
import { AppearanceComposerSections, AppearanceLayoutSections, AppearanceTimelineSection, Seg } from './appearance-sections'

const TABS = ['theme', 'layout', 'composer', 'timeline', 'advanced'] as const
type AppearanceTab = (typeof TABS)[number]

// Survives leaving and re-entering the page within one window.
let lastTab: AppearanceTab = 'theme'

function ThemeBasics() {
  const { t } = useTranslation()
  const { draft, setTheme, setIconTheme } = useSettingsDraft()
  const [zoom, setZoom] = useState(readUiZoom)
  useEffect(() => onUiZoomChange(setZoom), [])
  const modes: { key: 'light' | 'dark' | 'system'; icon: AppIconComponent }[] = [
    { key: 'light', icon: Sun },
    { key: 'dark', icon: Moon },
    { key: 'system', icon: Monitor },
  ]
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  return (
    <SettingsSection title={t('settings:appearance.themeTitle')}>
      <SettingRow label={t('settings:appearance.themeLabel')} description={t('settings:appearance.themeDesc')}>
        <Seg
          label={t('settings:appearance.themeLabel')}
          value={draft.theme}
          onChange={setTheme}
          options={modes.map(({ key, icon: Icon }) => ({
            id: key,
            label: (
              <>
                <Icon className="h-3.5 w-3.5" strokeWidth={1.6} />
                {t(`settings:appearance.theme${cap(key)}`)}
              </>
            ),
          }))}
        />
      </SettingRow>
      <SettingRow label={t('settings:appearance.iconThemeLabel')} description={t('settings:appearance.iconThemeDesc')}>
        <Seg
          label={t('settings:appearance.iconThemeLabel')}
          value={draft.iconTheme}
          onChange={(theme: IconTheme) => setIconTheme(theme)}
          options={ICON_THEMES.map((theme) => ({
            id: theme,
            label: (
              <>
                <ThemedIcon theme={theme} name="settings" className="h-3.5 w-3.5" aria-hidden />
                {t(`settings:appearance.iconTheme${cap(theme)}`)}
              </>
            ),
          }))}
        />
      </SettingRow>
      <SettingRow label={t('settings:appearance.zoom')} description={t('settings:appearance.zoomDesc')}>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="ui-zoom-out-btn"
            className={btnCompact}
            disabled={zoom <= UI_ZOOM_MIN}
            aria-label={t('settings:appearance.zoomOut')}
            title={t('settings:appearance.zoomOut')}
            onClick={() => setZoom(stepUiZoom(-1))}
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            data-testid="ui-zoom-reset-btn"
            className={btnCompact}
            aria-label={t('settings:appearance.zoomReset')}
            title={t('settings:appearance.zoomReset')}
            onClick={() => setZoom(applyUiZoom(UI_ZOOM_DEFAULT))}
          >
            <span className="min-w-[3.2rem] text-center font-mono tabular-nums">{Math.round(zoom * 100)}%</span>
          </button>
          <button
            type="button"
            data-testid="ui-zoom-in-btn"
            className={btnCompact}
            disabled={zoom >= UI_ZOOM_MAX}
            aria-label={t('settings:appearance.zoomIn')}
            title={t('settings:appearance.zoomIn')}
            onClick={() => setZoom(stepUiZoom(1))}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
          {zoom !== UI_ZOOM_DEFAULT ? (
            <button
              type="button"
              className={btnCompact}
              aria-label={t('settings:appearance.zoomReset')}
              title={t('settings:appearance.zoomReset')}
              onClick={() => setZoom(applyUiZoom(UI_ZOOM_DEFAULT))}
            >
              <RotateCcw className="h-3 w-3" strokeWidth={1.8} />
            </button>
          ) : null}
        </div>
      </SettingRow>
    </SettingsSection>
  )
}

export function AppearanceSettings() {
  const { t } = useTranslation()
  const {
    draft,
    setTimelineMaxAutoExpandedTools,
    setTimelineVisibleTurns,
    setTimelineUserMessageStyle,
    setUiCustomization,
  } = useSettingsDraft()
  const searching = useContext(SettingsSearchContext).trim().length > 0
  const [tab, setTabState] = useState<AppearanceTab>(lastTab)
  const setTab = (next: AppearanceTab) => {
    lastTab = next
    setTabState(next)
  }
  const hovered = useRef<string | null>(null)
  useEffect(() => () => highlightPiSlot(null), [])

  // While searching, every group shows so matching rows can be found.
  const show = (key: AppearanceTab) => searching || tab === key
  const ui = draft.uiCustomization

  return (
    <div
      className="flex flex-col gap-7"
      // Rows name the UI part they change (data-hover-slot); light it up while hovered.
      onMouseOver={(e) => {
        const slot = (e.target as HTMLElement).closest<HTMLElement>('[data-hover-slot]')?.dataset.hoverSlot ?? null
        if (slot === hovered.current) return
        hovered.current = slot
        highlightPiSlot(slot)
      }}
      onMouseLeave={() => {
        hovered.current = null
        highlightPiSlot(null)
      }}
    >
      <div>
        <SettingsPageHeader
          title={t('settings:appearance.title')}
          description={t('settings:appearance.description')}
          action={
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('pi-desktop:open-live-theme-studio', { detail: { theme: draft.customTheme } }))
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--brand)]/40 bg-[var(--brand)]/10 px-3 text-[12.5px] font-medium text-foreground transition-colors hover:bg-[var(--brand)]/16"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--brand)]" />
              <span>{t('settings:appearance.workbench.openLiveStudio')}</span>
            </button>
          }
        />
        {!searching ? (
          <div role="tablist" aria-label={t('settings:appearance.title')} className="settings-tabs">
            {TABS.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`appearance-tab-${key}`}
                aria-selected={tab === key}
                aria-controls={`appearance-panel-${key}`}
                onClick={() => setTab(key)}
              >
                {t(`settings:appearance.tabs.${key}`)}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {show('theme') ? (
        <div role="tabpanel" id="appearance-panel-theme" aria-labelledby="appearance-tab-theme" className="flex flex-col gap-7">
          <ThemeBasics />
          <AppearanceThemePresets />
          <AppearanceBackground />
        </div>
      ) : null}

      {show('layout') ? (
        <div role="tabpanel" id="appearance-panel-layout" aria-labelledby="appearance-tab-layout" className="flex flex-col gap-7">
          <AppearanceLayoutSections ui={ui} onUiChange={setUiCustomization} />
        </div>
      ) : null}

      {show('composer') ? (
        <div role="tabpanel" id="appearance-panel-composer" aria-labelledby="appearance-tab-composer" className="flex flex-col gap-7">
          <AppearanceComposerSections ui={ui} onUiChange={setUiCustomization} />
        </div>
      ) : null}

      {show('timeline') ? (
        <div role="tabpanel" id="appearance-panel-timeline" aria-labelledby="appearance-tab-timeline" className="flex flex-col gap-7">
          <AppearanceTimelineSection
            ui={ui}
            onUiChange={setUiCustomization}
            userMessageStyle={draft.timelineUserMessageStyle}
            onUserMessageStyleChange={setTimelineUserMessageStyle}
            visibleTurns={draft.timelineVisibleTurns}
            onVisibleTurnsChange={setTimelineVisibleTurns}
            maxAutoExpandedTools={draft.timelineMaxAutoExpandedTools}
            onMaxAutoExpandedToolsChange={setTimelineMaxAutoExpandedTools}
          />
        </div>
      ) : null}

      {show('advanced') ? (
        <div role="tabpanel" id="appearance-panel-advanced" aria-labelledby="appearance-tab-advanced" className="flex flex-col gap-7">
          <AppearanceAdvancedSettings />
        </div>
      ) : null}
    </div>
  )
}
