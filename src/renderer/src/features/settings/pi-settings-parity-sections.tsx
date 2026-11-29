import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { showAuth } from '@renderer/features/cli/cli-actions'
import { SettingRow, SettingsSection, Toggle, Seg } from './settings-page-shared'
import { inputCls } from './settings-controls'
import type { PiSettingsSnapshot } from './pi-settings-shared'
import { NumberField, type PiSettingsGroup } from './pi-settings-form-sections'

const NOTICE_KEYS = ['cacheMisses', 'cacheWarming', 'compactionCosts', 'reasoningDrops'] as const

/** pi settings that terminal pi offers and the other sections do not: proxy, provider timeouts, notices, /share, accounts. */
export function PiSettingsParitySections({
  ui,
  formEpoch,
  queuePatch,
  show,
}: {
  ui: PiSettingsSnapshot
  formEpoch: number
  queuePatch: (p: Record<string, unknown>) => void
  show: (group: PiSettingsGroup) => boolean
}) {
  const { t } = useTranslation()
  const notices = ui?.notices as Record<string, boolean> | null | undefined
  return (
    <>
      {show('request') ? (
        <SettingsSection title={t('settings:pi.sectionProxy')} description={t('settings:pi.sectionProxyDesc')}>
          <SettingRow label={t('settings:pi.httpProxy')} description={t('settings:pi.httpProxyDesc')} settingKey="httpProxy">
            <input
              key={`proxy-${formEpoch}`}
              className={cn(inputCls, 'w-[16rem] font-mono')}
              defaultValue={String(ui?.httpProxy ?? '')}
              placeholder="http://127.0.0.1:7890"
              disabled={!ui}
              onBlur={(e) => {
                const next = e.target.value.trim()
                if (next !== String(ui?.httpProxy ?? '')) queuePatch({ httpProxy: next })
              }}
            />
          </SettingRow>
          <SettingRow label={t('settings:pi.providerTimeout')} description={t('settings:pi.providerTimeoutDesc')} settingKey="retry.provider.timeoutMs">
            <NumberField
              value={ui?.retryProviderTimeoutMs ?? ui?.httpIdleTimeoutMs}
              fallback={300000}
              epochKey={`providerTimeout-${formEpoch}`}
              unit="seconds"
              step={10}
              disabled={!ui}
              onCommit={(n) => queuePatch({ retryProviderTimeoutMs: n })}
            />
          </SettingRow>
          <SettingRow label={t('settings:pi.providerMaxRetryDelay')} description={t('settings:pi.providerMaxRetryDelayDesc')} settingKey="retry.provider.maxRetryDelayMs">
            <NumberField
              value={ui?.retryProviderMaxRetryDelayMs}
              fallback={60000}
              epochKey={`providerMaxDelay-${formEpoch}`}
              unit="seconds"
              step={5}
              disabled={!ui}
              onCommit={(n) => queuePatch({ retryProviderMaxRetryDelayMs: n })}
            />
          </SettingRow>
          <SettingRow label={t('settings:pi.accounts')} description={t('settings:pi.accountsDesc')} settingKey="auth">
            <button
              type="button"
              className="rounded-md border border-border px-3 py-1 text-[12.5px] hover:bg-[var(--bg-hover)]"
              onClick={() => showAuth('login')}
            >
              {t('settings:pi.accountsManage')}
            </button>
          </SettingRow>
        </SettingsSection>
      ) : null}

      {show('conversation') ? (
        <SettingsSection title={t('settings:pi.sectionNotices')} description={t('settings:pi.sectionNoticesDesc')}>
          {notices
            ? NOTICE_KEYS.map((key) => (
                <SettingRow key={key} label={t(`settings:pi.notice.${key}`)} description={t(`settings:pi.notice.${key}Desc`)} settingKey={`notices.${key}`}>
                  <Toggle on={notices[key] === true} disabled={!ui} onChange={(v) => queuePatch({ notices: { ...notices, [key]: v } })} />
                </SettingRow>
              ))
            : null}
          <SettingRow label={t('settings:pi.anthropicExtraUsage')} description={t('settings:pi.anthropicExtraUsageDesc')} settingKey="warnings.anthropicExtraUsage">
            <Toggle on={ui?.warningsAnthropicExtraUsage !== false} disabled={!ui} onChange={(v) => queuePatch({ warningsAnthropicExtraUsage: v })} />
          </SettingRow>
          <SettingRow label={t('settings:pi.shareDestination')} description={t('settings:pi.shareDestinationDesc')} settingKey="sessionShareDestination">
            <Seg
              value={String(ui?.sessionShareDestination || 'auto')}
              disabled={!ui}
              options={[
                { id: 'auto', label: t('settings:pi.shareAuto') },
                { id: 'gist', label: 'GitHub Gist' },
                { id: 'radius', label: 'Radius' },
              ]}
              onChange={(v) => queuePatch({ sessionShareDestination: v })}
            />
          </SettingRow>
          <SettingRow label={t('settings:pi.analytics')} description={t('settings:pi.analyticsDesc')} settingKey="enableAnalytics">
            <Toggle on={ui?.enableAnalytics === true} disabled={!ui} onChange={(v) => queuePatch({ enableAnalytics: v })} />
          </SettingRow>
        </SettingsSection>
      ) : null}
    </>
  )
}
