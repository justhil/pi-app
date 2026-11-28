import { NumberInput } from '@renderer/components/ui/number-input'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Seg } from './appearance-sections'
import { useSettingsDraft } from './settings-draft-context'
import { numberInputCls } from './settings-controls'
import { SettingRow, SettingsSection } from './settings-page-shared'

const WORKER_PRESETS = [4, 8, 12, 16] as const

export function SessionWorkersSection() {
  const { t } = useTranslation()
  const {
    draft,
    setMaxSessionWorkers,
    setSessionWorkerIdleTimeoutMinutes,
  } = useSettingsDraft()
  const [customPicked, setCustomPicked] = useState(false)

  if (!draft) return null
  // One control: the presets, or "Custom" which reveals the number field.
  const custom = customPicked || !(WORKER_PRESETS as readonly number[]).includes(draft.maxSessionWorkers)

  return (
    <SettingsSection
      title={t('settings:general.workersAdvanced')}
      description={t('settings:general.workersAdvancedDesc')}
    >
      <SettingRow
        label={t('settings:general.maxSessionWorkers')}
        description={t('settings:general.maxSessionWorkersDesc')}
        settingKey="maxSessionWorkers"
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Seg
            label={t('settings:general.maxSessionWorkers')}
            value={custom ? 'custom' : String(draft.maxSessionWorkers)}
            onChange={(v) => {
              if (v === 'custom') {
                setCustomPicked(true)
                return
              }
              setCustomPicked(false)
              setMaxSessionWorkers(Number(v))
            }}
            options={[
              ...WORKER_PRESETS.map((n) => ({ id: String(n), label: <span className="tabular-nums">{n}</span> })),
              { id: 'custom', label: t('settings:pi.concurrencyCustom') },
            ]}
          />
          {custom ? (
            <NumberInput
              min={1}
              max={64}
              step={1}
              aria-label={t('settings:general.maxSessionWorkers')}
              value={draft.maxSessionWorkers}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (!Number.isFinite(n)) return
                setMaxSessionWorkers(n)
              }}
              className={numberInputCls}
            />
          ) : null}
        </div>
      </SettingRow>
      <SettingRow
        label={t('settings:general.sessionWorkerIdleTimeout')}
        description={t('settings:general.sessionWorkerIdleTimeoutDesc')}
        settingKey="sessionWorkerIdleTimeoutMinutes"
      >
        <NumberInput
          min={0}
          step={1}
          aria-label={t('settings:general.sessionWorkerIdleTimeout')}
          value={draft.sessionWorkerIdleTimeoutMinutes}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (!Number.isFinite(n)) return
            setSessionWorkerIdleTimeoutMinutes(n)
          }}
          className={numberInputCls}
        />
      </SettingRow>
    </SettingsSection>
  )
}
