import { createContext, useContext, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Trash2 } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import {
  ROUTER_THINKING_LEVELS,
  type ModelRouter,
  type RouteTarget,
  type RouterBranch,
  type RouterThinking,
} from '@shared/model-routers'
import { btnOutline, inputCls, selectCls, textareaCls } from './settings-controls'
import { Toggle } from './settings-page-shared'
import type { ClassifierOption, PhysicalModelOption } from './model-routing-presets'

export const RoutingModelsContext = createContext<{
  models: PhysicalModelOption[]
  classifiers: ClassifierOption[]
}>({ models: [], classifiers: [] })

export function ModelSelect({
  value,
  onChange,
  label,
}: {
  value: string
  onChange: (v: string) => void
  label: string
}) {
  const { t } = useTranslation()
  const { models } = useContext(RoutingModelsContext)
  const groups = useMemo(() => {
    const by = new Map<string, PhysicalModelOption[]>()
    for (const m of models) by.set(m.provider, [...(by.get(m.provider) ?? []), m])
    return [...by.entries()]
  }, [models])
  const known = !value || models.some((m) => m.key === value)
  return (
    <select
      aria-label={label}
      className={cn(selectCls, 'settings-field w-full min-w-[12rem]', !value && 'text-foreground-secondary')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t('settings:routing.pickModel')}</option>
      {!known ? <option value={value}>{t('settings:routing.notInCatalog', { model: value })}</option> : null}
      {groups.map(([provider, list]) => (
        <optgroup key={provider} label={provider}>
          {list.map((m) => {
            const shortId = m.key.slice(provider.length + 1)
            const display = m.name && m.name !== shortId ? `${m.name} · ${shortId}` : shortId
            return (
              <option key={m.key} value={m.key}>
                {display}
              </option>
            )
          })}
        </optgroup>
      ))}
    </select>
  )
}

export function ThinkingSelect({
  value,
  onChange,
  label,
}: {
  value: RouterThinking
  onChange: (v: RouterThinking) => void
  label: string
}) {
  const { t } = useTranslation()
  return (
    <select
      aria-label={label}
      className={cn(selectCls, 'w-full min-w-[9.5rem] sm:w-[10.5rem]')}
      value={value}
      onChange={(e) => onChange(e.target.value as RouterThinking)}
    >
      <option value="inherit">{t('settings:routing.inherit')}</option>
      {ROUTER_THINKING_LEVELS.map((l) => (
        <option key={l} value={l}>
          {l}
        </option>
      ))}
    </select>
  )
}

export function TargetFields({
  target,
  onChange,
  label,
}: {
  target: RouteTarget
  onChange: (t: RouteTarget) => void
  label: string
}) {
  return (
    <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_10.5rem]">
      <ModelSelect
        label={`${label} model`}
        value={target.model}
        onChange={(model) => onChange({ ...target, model })}
      />
      <ThinkingSelect
        label={`${label} thinking`}
        value={target.thinking}
        onChange={(thinking) => onChange({ ...target, thinking })}
      />
    </div>
  )
}

export function ClassifierSelect({
  value,
  onChange,
}: {
  value: string
  onChange: (v: string) => void
}) {
  const { t } = useTranslation()
  const { classifiers } = useContext(RoutingModelsContext)
  const known = !value || classifiers.some((c) => `${c.provider}/${c.id}` === value)
  const current = classifiers.find((c) => `${c.provider}/${c.id}` === value)
  const ordered = [...classifiers].sort((a, b) => Number(b.available) - Number(a.available))
  return (
    <div className="w-full space-y-1.5 sm:w-[19rem]">
      <select
        aria-label={t('settings:routing.classifier')}
        className={cn(selectCls, 'settings-field w-full')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{t('settings:routing.noClassifier')}</option>
        {!known ? <option value={value}>{t('settings:routing.notInCatalog', { model: value })}</option> : null}
        {ordered.map((c) => (
          <option key={`${c.provider}/${c.id}`} value={`${c.provider}/${c.id}`}>
            {`${c.provider} / ${c.name}`}
            {c.available ? '' : ` · ${t('settings:routing.noCredentials')}`}
          </option>
        ))}
      </select>
      {value && current && !current.available ? (
        <div className="text-[11.5px] leading-[1.45] text-amber-700 dark:text-amber-400">
          {t('settings:routing.classifierNoKey', { provider: current.provider })}
        </div>
      ) : null}
      {classifiers.length === 0 ? (
        <div className="text-[11.5px] text-foreground-secondary">{t('settings:routing.noClassifiers')}</div>
      ) : null}
    </div>
  )
}

export function OptionalRuleRow({
  title,
  hint,
  target,
  onChange,
  dataNode,
}: {
  title: string
  hint: string
  target: RouteTarget | null
  onChange: (t: RouteTarget | null) => void
  dataNode: string
}) {
  const { t } = useTranslation()
  const invalid = !!target && !target.model
  return (
    <div data-route-node={dataNode} className={cn('settings-row flex flex-col gap-3', invalid && 'route-node-invalid')}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium leading-5 text-foreground">{title}</div>
          <div className="mt-0.5 max-w-xl text-[12px] leading-[1.55] text-foreground-secondary">{hint}</div>
        </div>
        <Toggle on={!!target} onChange={(on) => onChange(on ? { model: '', thinking: 'inherit' } : null)} />
      </div>
      {target ? (
        <div className="space-y-1.5 pt-0.5">
          <TargetFields label={title} target={target} onChange={onChange} />
          {invalid ? <div className="text-[11.5px] text-red-600/90 dark:text-red-400/90">{t('settings:routing.needModel')}</div> : null}
        </div>
      ) : null}
    </div>
  )
}

function BranchRuleCard({
  index,
  branch,
  canDelete,
  onUpdate,
  onDelete,
}: {
  index: number
  branch: RouterBranch
  canDelete: boolean
  onUpdate: (patch: Partial<RouterBranch>) => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  return (
    <div
      data-route-node="branch"
      className={cn(
        'space-y-2 rounded-xl border border-border/65 bg-foreground/[0.02] p-3',
        !branch.model && 'route-node-invalid',
      )}
    >
      <div className="flex items-center gap-2">
        <input
          aria-label={`branch ${index + 1} label`}
          placeholder={t('settings:routing.branchCodePlaceholder')}
          className={cn(inputCls, 'settings-field w-28 shrink-0 font-mono text-[12.5px]')}
          value={branch.label}
          onChange={(e) => onUpdate({ label: e.target.value.replace(/[^A-Za-z0-9_-]/g, '') })}
        />
        <input
          aria-label={`branch ${index + 1} criteria`}
          placeholder={t('settings:routing.criteria')}
          className={cn(inputCls, 'settings-field min-w-0 flex-1 font-sans text-[12.5px]')}
          value={branch.criteria}
          onChange={(e) => onUpdate({ criteria: e.target.value })}
        />
        <button
          type="button"
          aria-label={t('common:delete')}
          disabled={!canDelete}
          onClick={onDelete}
          className="chrome-icon-btn shrink-0 rounded-md p-1.5 text-foreground-secondary hover:text-destructive disabled:opacity-30"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      <TargetFields label={`branch ${index + 1}`} target={branch} onChange={onUpdate} />
    </div>
  )
}

export function ClassifierBranchesEditor({
  router,
  onChange,
}: {
  router: ModelRouter
  onChange: (patch: Partial<ModelRouter>) => void
}) {
  const { t } = useTranslation()
  const setBranch = (idx: number, patch: Partial<RouterBranch>) =>
    onChange({ branches: router.branches.map((b, j) => (j === idx ? { ...b, ...patch } : b)) })

  const appendBranch = () => {
    const next: RouterBranch = { label: `branch${router.branches.length + 1}`, criteria: '', model: '', thinking: 'inherit' }
    onChange({ branches: [...router.branches, next] })
  }

  return (
    <div className="settings-row flex flex-col gap-3.5">
      <div className="space-y-1.5">
        <div className="text-[13px] font-medium text-foreground">{t('settings:routing.question')}</div>
        <textarea
          aria-label={t('settings:routing.question')}
          className={cn(textareaCls, 'settings-field min-h-[4rem] font-sans text-[12.5px]')}
          rows={2}
          value={router.question}
          onChange={(e) => onChange({ question: e.target.value })}
        />
      </div>
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-foreground">{t('settings:routing.branchesLabel')}</span>
          <button type="button" className={cn(btnOutline, 'h-7 px-2.5 py-0 text-[12px]')} onClick={appendBranch}>
            <Plus className="h-3.5 w-3.5" />
            {t('settings:routing.addBranch')}
          </button>
        </div>
        <div className="space-y-2.5">
          {router.branches.map((b, i) => (
            <BranchRuleCard
              key={i}
              index={i}
              branch={b}
              canDelete={router.branches.length > 2}
              onUpdate={(patch) => setBranch(i, patch)}
              onDelete={() => onChange({ branches: router.branches.filter((_, j) => j !== i) })}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
