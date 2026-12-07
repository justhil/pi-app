/**
 * Settings section for Context-Aware Prompt Polish:
 * - Independent fast model selector ('auto' = active session model / lightweight fallback, or any available provider/model)
 * - Default polish style ('concise' | 'structured' | 'clarify' | 'deep')
 * - Include recent conversation & Git context toggle
 *
 * Persists directly to `settings.set({ key: 'promptPolish', value })` following RuntimeSettingsPanel's
 * self-contained pattern so it works cleanly without touching unrelated SettingsDraft tests.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  peekAvailableModels,
  refreshAvailableModels,
  subscribeAvailableModels,
} from '@renderer/lib/available-models-cache'
import type { ModelInfo } from '@shared/ipc-contract'
import { Switch } from '@renderer/components/ui/switch'
import { cn } from '@renderer/lib/utils'
import {
  DEFAULT_PROMPT_POLISH_CONFIG,
  PROMPT_POLISH_STYLES,
  normalizePromptPolishConfig,
  type PromptPolishConfig,
  type PromptPolishStyle,
} from '@shared/prompt-polish-types'
import { SettingRow, SettingsSection } from './settings-page-shared'
import { selectCls } from './settings-controls'

export function PromptPolishSettingsSection() {
  const { t } = useTranslation()
  const [config, setConfig] = useState<PromptPolishConfig>(DEFAULT_PROMPT_POLISH_CONFIG)
  const [models, setModels] = useState<ModelInfo[]>(() => peekAvailableModels())
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let alive = true
    ipcClient
      .invoke('settings.get', { key: 'promptPolish' })
      .then((res) => {
        if (!alive) return
        setConfig(normalizePromptPolishConfig(res?.settings?.promptPolish))
        setLoaded(true)
      })
      .catch(() => {
        if (alive) setLoaded(true)
      })
    const unsub = subscribeAvailableModels((next) => {
      if (alive) setModels(next)
    })
    void refreshAvailableModels()
      .then((next) => {
        if (alive && Array.isArray(next)) setModels(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
      unsub()
    }
  }, [])

  const updateConfig = (patch: Partial<PromptPolishConfig>) => {
    const next = normalizePromptPolishConfig({ ...config, ...patch })
    setConfig(next)
    void ipcClient.invoke('settings.set', { key: 'promptPolish', value: next }).catch(() => undefined)
  }

  const knownKeys = new Set(models.map((m) => `${m.provider}/${m.id}`))
  const customSelectedMissing = config.model !== 'auto' && !knownKeys.has(config.model)

  return (
    <SettingsSection
      title={t('settings:general.promptPolish.title')}
      description={t('settings:general.promptPolish.desc')}
    >
      <SettingRow
        label={t('settings:general.promptPolish.modelLabel')}
        description={t('settings:general.promptPolish.modelDesc')}
      >
        <select
          aria-label={t('settings:general.promptPolish.modelLabel')}
          data-polish-model-select=""
          disabled={!loaded}
          value={config.model}
          onChange={(e) => updateConfig({ model: e.target.value })}
          className={cn(selectCls, 'max-w-[260px]')}
        >
          <option value="auto">{t('settings:general.promptPolish.modelAuto')}</option>
          {customSelectedMissing ? <option value={config.model}>{config.model}</option> : null}
          {models.map((m) => {
            const key = `${m.provider}/${m.id}`
            return (
              <option key={key} value={key}>
                {m.name ? `${m.name} (${m.provider})` : key}
              </option>
            )
          })}
        </select>
      </SettingRow>

      <SettingRow
        label={t('settings:general.promptPolish.styleLabel')}
        description={t('settings:general.promptPolish.styleDesc')}
      >
        <div className="flex flex-wrap gap-1.5">
          {PROMPT_POLISH_STYLES.map((st: PromptPolishStyle) => {
            const selected = config.defaultStyle === st
            return (
              <button
                key={st}
                type="button"
                aria-pressed={selected}
                onClick={() => updateConfig({ defaultStyle: st })}
                className={cn(
                  'settings-chip rounded-md border px-2.5 py-1.5 text-xs transition-all duration-motion-fast ease-motion-ease',
                  selected
                    ? 'border-primary bg-primary/5 text-foreground'
                    : 'border-border text-muted-foreground hover:bg-accent/50',
                )}
              >
                {t(`composer:polish.styles.${st}`)}
              </button>
            )
          })}
        </div>
      </SettingRow>

      <SettingRow
        label={t('settings:general.promptPolish.includeContextLabel')}
        description={t('settings:general.promptPolish.includeContextDesc')}
      >
        <Switch
          checked={config.includeContext}
          onCheckedChange={(checked) => updateConfig({ includeContext: checked })}
        />
      </SettingRow>
    </SettingsSection>
  )
}
