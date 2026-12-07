import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowRight,
  GitBranch,
  Network,
  Plus,
  ShieldCheck,
  Zap,
  type AppIconComponent,
} from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  peekAvailableModels,
  refreshAvailableModels,
  subscribeAvailableModels,
} from '@renderer/lib/available-models-cache'
import { cn } from '@renderer/lib/utils'
import { ROUTER_PROVIDER, normalizeRouters, type ModelRouter } from '@shared/model-routers'
import { SettingsPageHeader } from './settings-shell'
import { SettingsEmpty } from './settings-page-shared'
import { useSettingsDirtySlice } from './use-settings-dirty-slice'
import { btnOutline } from './settings-controls'
import { RouterEditor } from './model-routing-editor'
import { RoutingModelsContext } from './model-routing-fields'
import {
  createLocalizedRouter,
  type ClassifierOption,
  type RoutingPresetId,
} from './model-routing-presets'

const PRESET_CARDS: { id: RoutingPresetId; icon: AppIconComponent; titleKey: string; descKey: string; slug: string }[] = [
  {
    id: 'smart',
    icon: GitBranch,
    titleKey: 'settings:routing.presetSmartTitle',
    descKey: 'settings:routing.presetSmartDesc',
    slug: 'smart',
  },
  {
    id: 'stepdown',
    icon: Zap,
    titleKey: 'settings:routing.presetStepDownTitle',
    descKey: 'settings:routing.presetStepDownDesc',
    slug: 'step-down',
  },
  {
    id: 'failover',
    icon: ShieldCheck,
    titleKey: 'settings:routing.presetFailoverTitle',
    descKey: 'settings:routing.presetFailoverDesc',
    slug: 'failover',
  },
]

function ScenarioPresetsGrid({ onPick }: { onPick: (preset: RoutingPresetId) => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2.5">
      <div className="px-0.5 text-[12.5px] font-semibold text-foreground-secondary/85">
        {t('settings:routing.presetsTitle')}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {PRESET_CARDS.map((card) => (
          <button
            key={card.id}
            type="button"
            onClick={() => onPick(card.id)}
            className="group flex flex-col justify-between rounded-xl border border-border/65 bg-foreground/[0.02] p-4 text-left transition-colors hover:border-border hover:bg-foreground/[0.045]"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground">
                  <card.icon className="h-4 w-4" />
                </span>
                <span className="font-mono text-[11px] text-foreground-secondary/65">
                  {ROUTER_PROVIDER}/{card.slug}
                </span>
              </div>
              <div className="text-[13.5px] font-medium text-foreground">{t(card.titleKey)}</div>
              <p className="text-[12px] leading-[1.55] text-foreground-secondary">{t(card.descKey)}</p>
            </div>
            <div className="mt-3.5 inline-flex items-center gap-1 text-[12px] font-medium text-foreground/80 group-hover:text-foreground">
              <span>{t('settings:routing.presetUse')}</span>
              <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

function RouterTabStrip({
  routers,
  selected,
  onSelect,
}: {
  routers: readonly ModelRouter[]
  selected: number
  onSelect: (index: number) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border/55 pb-2.5">
      {routers.map((r, i) => {
        const active = i === selected
        return (
          <button
            key={i}
            type="button"
            onClick={() => onSelect(i)}
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[12.5px] transition-colors',
              active
                ? 'bg-foreground/[0.09] font-medium text-foreground'
                : 'text-foreground-secondary hover:bg-foreground/[0.045] hover:text-foreground',
            )}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', r.enabled ? 'bg-emerald-500' : 'bg-foreground-secondary/35')} />
            <span>{r.name || r.id}</span>
            <span className="font-mono text-[11px] text-foreground-secondary/65">
              {ROUTER_PROVIDER}/{r.id}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function useModelRoutingState() {
  const { t } = useTranslation()
  const [saved, setSaved] = useState<ModelRouter[] | null>(null)
  const [routers, setRouters] = useState<ModelRouter[]>([])
  const [selected, setSelected] = useState(0)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [classifiers, setClassifiers] = useState<ClassifierOption[]>([])
  const models = useSyncExternalStore(subscribeAvailableModels, peekAvailableModels)

  useEffect(() => {
    void refreshAvailableModels().catch(() => {})
    void ipcClient
      .invoke('routers.classifiers')
      .then((res: { models?: ClassifierOption[] }) => setClassifiers(res?.models ?? []))
    void ipcClient
      .invoke('routers.get')
      .then((res: { routers?: ModelRouter[]; problems?: string[]; error?: string }) => {
        setSaved(res.routers ?? [])
        setRouters(res.routers ?? [])
        if (res.error || res.problems?.length) {
          setMessage({ tone: 'error', text: [res.error, ...(res.problems ?? [])].filter(Boolean).join('\n') })
        }
      })
  }, [])

  const dirty = saved !== null && JSON.stringify(saved) !== JSON.stringify(routers)
  const problems = useMemo(() => normalizeRouters({ routers }).problems, [routers])
  const physical = useMemo(
    () =>
      models
        .filter((m) => m.provider !== ROUTER_PROVIDER)
        .map((m) => ({ key: `${m.provider}/${m.id}`, name: m.name, provider: m.provider })),
    [models],
  )

  const commit = async () => {
    if (problems.length) throw new Error(t('settings:routing.fixFirst'))
    setMessage(null)
    const res = (await ipcClient.invoke('routers.set', { routers })) as {
      ok: boolean
      error?: string
      routers?: ModelRouter[]
    }
    if (!res.ok) {
      setMessage({ tone: 'error', text: res.error ?? 'error' })
      throw new Error(res.error ?? 'error')
    }
    setSaved(res.routers ?? routers)
    setRouters(res.routers ?? routers)
    setMessage({ tone: 'ok', text: t('settings:routing.saved') })
    void refreshAvailableModels().catch(() => {})
  }

  useSettingsDirtySlice({
    id: 'model-routing',
    label: t('settings:nav.routing'),
    isDirty: () => dirty,
    commit,
    discard: () => {
      if (saved) setRouters(saved)
    },
  })

  return { routers, setRouters, selected, setSelected, message, classifiers, physical }
}

export function ModelRoutingPanel() {
  const { t } = useTranslation()
  const { routers, setRouters, selected, setSelected, message, classifiers, physical } = useModelRoutingState()
  const router = routers[selected]

  const addRouter = (preset?: RoutingPresetId) => {
    const next = createLocalizedRouter(routers, physical, classifiers, t, preset)
    setRouters([...routers, next])
    setSelected(routers.length)
  }

  return (
    <RoutingModelsContext.Provider value={{ models: physical, classifiers }}>
      <div className="space-y-6" data-model-routing="">
        <SettingsPageHeader
          title={t('settings:routing.title')}
          description={t('settings:routing.description')}
          action={
            routers.length > 0 ? (
              <button type="button" className={btnOutline} onClick={() => addRouter()}>
                <Plus className="h-3.5 w-3.5" />
                {t('settings:routing.add')}
              </button>
            ) : null
          }
        />

        {message ? (
          <p className={cn('-mt-3 whitespace-pre-wrap text-[12.5px]', message.tone === 'error' ? 'text-red-600/90 dark:text-red-400/90' : 'text-foreground-secondary')}>
            {message.text}
          </p>
        ) : null}

        {routers.length === 0 ? (
          <div className="space-y-6">
            <SettingsEmpty
              icon={Network}
              title={t('settings:routing.empty')}
              hint={t('settings:routing.emptyHint')}
              action={
                <button type="button" className={btnOutline} onClick={() => addRouter()}>
                  <Plus className="h-3.5 w-3.5" />
                  {t('settings:routing.add')}
                </button>
              }
            />
            <ScenarioPresetsGrid onPick={(preset) => addRouter(preset)} />
          </div>
        ) : (
          <div className="space-y-5">
            <RouterTabStrip routers={routers} selected={selected} onSelect={setSelected} />
            {router ? (
              <RouterEditor
                router={router}
                onChange={(next) => setRouters(routers.map((r, i) => (i === selected ? next : r)))}
                onRemove={() => {
                  setRouters(routers.filter((_, i) => i !== selected))
                  setSelected(Math.max(0, selected - 1))
                }}
              />
            ) : null}
          </div>
        )}
      </div>
    </RoutingModelsContext.Provider>
  )
}
