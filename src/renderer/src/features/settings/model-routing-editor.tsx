import { useTranslation } from 'react-i18next'
import { Network, Trash2 } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { ROUTER_PROVIDER, type ModelRouter } from '@shared/model-routers'
import { SettingRow, SettingsSection, Toggle } from './settings-page-shared'
import { btnDanger, inputCls } from './settings-controls'
import {
  ClassifierBranchesEditor,
  ClassifierSelect,
  OptionalRuleRow,
  TargetFields,
} from './model-routing-fields'
import { formatRouterSummary } from './model-routing-presets'

function RouterSummaryBanner({ router }: { router: ModelRouter }) {
  const { t } = useTranslation()
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border/65 bg-foreground/[0.025] px-4 py-3">
      <Network className="mt-0.5 h-4 w-4 shrink-0 text-foreground-secondary" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-medium text-foreground-secondary">
          <span>{t('settings:routing.summaryBadge')}</span>
          <span className="rounded bg-foreground/[0.07] px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {ROUTER_PROVIDER}/{router.id}
          </span>
        </div>
        <p className="text-[12.5px] leading-[1.65] text-foreground" data-router-summary="">
          {formatRouterSummary(router, t)}
        </p>
      </div>
    </div>
  )
}

function RouterIdentitySection({
  router,
  onPatch,
  onRemove,
}: {
  router: ModelRouter
  onPatch: (patch: Partial<ModelRouter>) => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  return (
    <SettingsSection
      title={t('settings:routing.basicSection')}
      description={t('settings:routing.basicSectionDesc')}
      action={
        <button type="button" className={cn(btnDanger, 'h-7 px-2.5 py-0 text-[12px]')} onClick={onRemove}>
          <Trash2 className="h-3.5 w-3.5" />
          {t('settings:routing.remove')}
        </button>
      }
    >
      <SettingRow label={t('settings:routing.name')}>
        <input
          aria-label={t('settings:routing.name')}
          className={cn(inputCls, 'settings-field w-full font-sans sm:w-[16rem]')}
          value={router.name}
          onChange={(e) => onPatch({ name: e.target.value })}
        />
      </SettingRow>
      <SettingRow label={t('settings:routing.id')} description={t('settings:routing.idHint')}>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[12.5px] text-foreground-secondary">{ROUTER_PROVIDER}/</span>
          <input
            aria-label={t('settings:routing.id')}
            className={cn(inputCls, 'settings-field w-full font-mono sm:w-[12.5rem]')}
            value={router.id}
            onChange={(e) => onPatch({ id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })}
          />
        </div>
      </SettingRow>
      <SettingRow label={t('settings:routing.enabled')} description={t('settings:routing.enabledHint')}>
        <Toggle on={router.enabled} onChange={(enabled) => onPatch({ enabled })} />
      </SettingRow>
    </SettingsSection>
  )
}

function RouterDispatchSection({
  router,
  onPatch,
}: {
  router: ModelRouter
  onPatch: (patch: Partial<ModelRouter>) => void
}) {
  const { t } = useTranslation()
  const classified = !!router.classifier
  return (
    <SettingsSection
      title={t('settings:routing.routingSection')}
      description={t('settings:routing.routingSectionDesc')}
    >
      <div
        data-route-node="fallback"
        className={cn('settings-row flex flex-col gap-3', !router.fallback.model && 'route-node-invalid')}
      >
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium leading-5 text-foreground">{t('settings:routing.fallback')}</div>
          <div className="mt-0.5 max-w-xl text-[12px] leading-[1.55] text-foreground-secondary">
            {t(classified ? 'settings:routing.fallbackHint' : 'settings:routing.fallbackOnly')}
          </div>
        </div>
        <div className="space-y-1.5">
          <TargetFields label="fallback" target={router.fallback} onChange={(fallback) => onPatch({ fallback })} />
          {!router.fallback.model ? (
            <div className="text-[11.5px] text-red-600/90 dark:text-red-400/90">{t('settings:routing.needModel')}</div>
          ) : null}
        </div>
      </div>

      <div className="settings-row flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium leading-5 text-foreground">{t('settings:routing.classifier')}</div>
          <div className="mt-0.5 max-w-xl text-[12px] leading-[1.55] text-foreground-secondary">
            {t('settings:routing.classifierHint')}
          </div>
        </div>
        <div className="settings-row-control min-w-0 shrink-0 sm:ml-6">
          <ClassifierSelect value={router.classifier} onChange={(classifier) => onPatch({ classifier })} />
        </div>
      </div>

      {classified ? (
        <>
          <SettingRow label={t('settings:routing.eachMessage')} description={t('settings:routing.eachMessageHint')}>
            <Toggle on={router.classifyEachMessage} onChange={(classifyEachMessage) => onPatch({ classifyEachMessage })} />
          </SettingRow>
          <ClassifierBranchesEditor router={router} onChange={onPatch} />
        </>
      ) : null}
    </SettingsSection>
  )
}

export function RouterEditor({
  router,
  onChange,
  onRemove,
}: {
  router: ModelRouter
  onChange: (next: ModelRouter) => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const patch = (next: Partial<ModelRouter>) => onChange({ ...router, ...next })
  return (
    <div className="space-y-6" data-router={router.id} data-routing-canvas="">
      <RouterSummaryBanner router={router} />
      <RouterIdentitySection router={router} onPatch={patch} onRemove={onRemove} />
      <RouterDispatchSection router={router} onPatch={patch} />
      <SettingsSection
        title={t('settings:routing.automationSection')}
        description={t('settings:routing.automationSectionDesc')}
      >
        <OptionalRuleRow
          dataNode="after-edit"
          title={t('settings:routing.afterEdit')}
          hint={t('settings:routing.afterEditHint')}
          target={router.afterEdit}
          onChange={(afterEdit) => patch({ afterEdit })}
        />
        <OptionalRuleRow
          dataNode="retry"
          title={t('settings:routing.retryOn')}
          hint={t('settings:routing.retryOnHint')}
          target={router.retryOn}
          onChange={(retryOn) => patch({ retryOn })}
        />
      </SettingsSection>
    </div>
  )
}
