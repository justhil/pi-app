import type { TFunction } from 'i18next'
import { defaultRouter, type ModelRouter, type RouteTarget } from '@shared/model-routers'

export type RoutingPresetId = 'smart' | 'stepdown' | 'failover'

export interface ClassifierOption {
  id: string
  name: string
  provider: string
  available: boolean
}

export interface PhysicalModelOption {
  key: string
  name: string
  provider: string
}

function uniqueRouterId(existing: readonly ModelRouter[], base: string): string {
  if (!existing.some((r) => r.id === base)) return base
  let n = 2
  while (existing.some((r) => r.id === `${base}-${n}`)) n++
  return `${base}-${n}`
}

function pickReadyClassifier(classifiers: readonly ClassifierOption[]): string {
  const ready =
    classifiers.find((c) => c.available && c.id.includes('jev')) ??
    classifiers.find((c) => c.available)
  return ready ? `${ready.provider}/${ready.id}` : ''
}

export function createLocalizedRouter(
  existing: readonly ModelRouter[],
  models: readonly PhysicalModelOption[],
  classifiers: readonly ClassifierOption[],
  t: TFunction,
  preset?: RoutingPresetId,
): ModelRouter {
  const primary = models[0]?.key ?? ''
  const secondary = models[1]?.key ?? primary
  const readyClassifier = pickReadyClassifier(classifiers)

  if (preset === 'stepdown') {
    const id = uniqueRouterId(existing, 'step-down')
    return {
      ...defaultRouter(id),
      name: t('settings:routing.presetStepDownName'),
      classifier: '',
      question: t('settings:routing.defaultQuestion'),
      branches: buildLocalizedBranches(t, primary, secondary),
      fallback: { model: primary, thinking: 'high' },
      afterEdit: { model: secondary, thinking: 'medium' },
      retryOn: null,
    }
  }

  if (preset === 'failover') {
    const id = uniqueRouterId(existing, 'failover')
    return {
      ...defaultRouter(id),
      name: t('settings:routing.presetFailoverName'),
      classifier: '',
      question: t('settings:routing.defaultQuestion'),
      branches: buildLocalizedBranches(t, primary, secondary),
      fallback: { model: primary, thinking: 'inherit' },
      afterEdit: null,
      retryOn: { model: secondary, thinking: 'inherit' },
    }
  }

  const baseId = preset === 'smart' ? 'smart' : 'auto'
  const id = uniqueRouterId(existing, baseId)
  const fallbackClassifier =
    preset === 'smart' && !readyClassifier && classifiers[0]
      ? `${classifiers[0].provider}/${classifiers[0].id}`
      : readyClassifier
  return {
    ...defaultRouter(id),
    name: preset === 'smart' ? t('settings:routing.presetSmartName') : t('settings:routing.defaultName'),
    classifier: fallbackClassifier,
    question: t('settings:routing.defaultQuestion'),
    branches: buildLocalizedBranches(t, primary, secondary),
    fallback: { model: primary, thinking: 'inherit' },
  }
}

function buildLocalizedBranches(t: TFunction, primary: string, secondary: string) {
  return [
    {
      label: 'complex',
      criteria: t('settings:routing.defaultComplexCriteria'),
      model: primary,
      thinking: 'high' as const,
    },
    {
      label: 'standard',
      criteria: t('settings:routing.defaultStandardCriteria'),
      model: secondary,
      thinking: 'medium' as const,
    },
  ]
}

const shortModel = (key: string) => key.slice(key.indexOf('/') + 1) || key
const thinkingLabel = (target: RouteTarget, inherit: string) =>
  target.thinking === 'inherit' ? inherit : target.thinking

export function formatRouterSummary(router: ModelRouter, t: TFunction): string {
  const inherit = t('settings:routing.inheritShort')
  const fmtTarget = (x: RouteTarget) =>
    x.model
      ? t('settings:routing.sumTarget', { model: shortModel(x.model), level: thinkingLabel(x, inherit) })
      : t('settings:routing.unset')
  const parts: string[] = []
  if (router.classifier) {
    const leadKey = router.classifyEachMessage ? 'settings:routing.sumEach' : 'settings:routing.sumFirst'
    const branchText = router.branches.map((b) => `${b.label} → ${fmtTarget(b)}`).join(t('settings:routing.sumSep'))
    parts.push(t(leadKey, { classifier: shortModel(router.classifier) }) + branchText)
    parts.push(t('settings:routing.sumFallback', { target: fmtTarget(router.fallback) }))
  } else {
    parts.push(t('settings:routing.sumAlways', { target: fmtTarget(router.fallback) }))
  }
  if (router.afterEdit) parts.push(t('settings:routing.sumAfterEdit', { target: fmtTarget(router.afterEdit) }))
  if (router.retryOn) parts.push(t('settings:routing.sumRetry', { target: fmtTarget(router.retryOn) }))
  return `${parts.join(t('settings:routing.sumEnd'))}${t('settings:routing.sumEnd').trim()}`
}
