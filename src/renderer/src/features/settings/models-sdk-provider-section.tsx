import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, KeyRound, Search } from '@renderer/components/icons'
import { showAuth } from '@renderer/features/cli/cli-actions'
import type { ModelInfo } from '@shared/ipc-contract'
import { cn } from '@renderer/lib/utils'
import { btnCompact, btnOutline } from './settings-controls'

interface ModelsSdkProviderSectionProps {
  providerIds: string[]
  modelsByProvider: Record<string, ModelInfo[]>
}

/** The active SDK's built-in providers: read-only, one compact row each, signed-in ones first. */
export function ModelsSdkProviderSection({ providerIds, modelsByProvider }: ModelsSdkProviderSectionProps) {
  const { t } = useTranslation('settings')
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const authOf = (id: string) => modelsByProvider[id]?.find((model) => model.auth)?.auth

  const ordered = useMemo(() => {
    const sorted = [...providerIds].sort((a, b) => Number(!!authOf(b)?.configured) - Number(!!authOf(a)?.configured))
    const q = query.trim().toLowerCase()
    if (!q) return sorted
    return sorted.filter(
      (pid) =>
        pid.toLowerCase().includes(q) ||
        (modelsByProvider[pid] || []).some((m) => m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q)),
    )
  }, [modelsByProvider, providerIds, query])
  // Most built-in providers are never signed in to: list the configured ones, keep the rest one click away.
  const configuredCount = providerIds.filter((pid) => !!authOf(pid)?.supported && !!authOf(pid)?.configured).length
  const hiddenCount = providerIds.length - configuredCount
  const canFilter = configuredCount > 0 && hiddenCount > 0
  const collapsed = !query.trim() && !showAll && canFilter
  const visible = collapsed ? ordered.slice(0, configuredCount) : ordered

  return (
    <section className="settings-section" data-testid="sdk-provider-section">
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h3 className="text-[13px] font-semibold leading-5 tracking-[-0.01em] text-foreground">{t('models.sdkProvidersTitle')}</h3>
          <p className="mt-0.5 text-[12px] leading-[1.55] text-foreground-secondary/85">
            {t('models.sdkProvidersDescription', { count: providerIds.length })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="sdk-provider-manage-auth-btn"
          className={cn(btnOutline, 'inline-flex items-center gap-1.5')}
          onClick={() => showAuth('login')}
        >
          <KeyRound className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>{t('models.manageSignIns')}</span>
        </button>
        {canFilter ? (
          <div className="sdk-provider-filter" role="group" aria-label={t('models.sdkProvidersTitle')}>
            <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>
              {t('models.sdkFilterConfigured', { count: configuredCount })}
            </button>
            <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>
              {t('models.sdkFilterAll', { count: providerIds.length })}
            </button>
          </div>
        ) : null}
        {providerIds.length > 5 ? (
          <div className="relative w-48">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground/60" />
            <input
              className="settings-field h-[28px] w-full rounded-md border border-border/65 bg-background pl-7 pr-2 text-[12px] outline-none focus:border-primary/50"
              placeholder={t('models.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        ) : null}
        </div>
      </div>

      {providerIds.length === 0 ? (
        <p className="settings-card px-4 py-3 text-[12.5px] text-foreground-secondary">{t('models.sdkProvidersEmpty')}</p>
      ) : ordered.length === 0 ? (
        <p className="settings-card px-4 py-3 text-[12.5px] text-foreground-secondary">{t('models.noMatchModel')}</p>
      ) : (
        <div className="settings-card">
          {visible.map((providerId) => {
            const models = modelsByProvider[providerId]
            const auth = authOf(providerId)
            const configured = !!auth?.supported && !!auth.configured
            const authDetail = auth?.supported
              ? auth.configured
                ? [auth.type === 'oauth' ? t('models.authTypeOAuth') : auth.type === 'api_key' ? t('models.authTypeApiKey') : null, auth.source || null]
                    .filter(Boolean)
                    .join(' · ')
                : t('models.authNotConfigured')
              : t('models.authUnavailable')

            return (
              <details key={providerId} className="group settings-flush" data-sdk-provider={providerId}>
                <summary className="flex cursor-pointer list-none items-center gap-2.5 px-4 py-2 hover:bg-[var(--bg-hover)]/40">
                  <ChevronRight className="h-3 w-3 shrink-0 text-foreground-secondary transition-transform group-open:rotate-90" strokeWidth={2} />
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', configured ? 'bg-emerald-500/80' : 'bg-foreground/15')} />
                  <span className="min-w-0 truncate font-mono text-[12.5px] text-foreground">{providerId}</span>
                  <span className="shrink-0 text-[12px] tabular-nums text-foreground-secondary">
                    {t('models.sdkAvailableModelCount', { count: models.length })}
                  </span>
                  <span className={cn('ml-auto shrink-0 truncate text-[12px]', configured ? 'text-foreground' : 'text-foreground-secondary')}>
                    {authDetail}
                  </span>
                  {auth?.supported !== false ? (
                    <button
                      type="button"
                      data-testid={`sdk-provider-auth-btn-${providerId}`}
                      className={cn(btnCompact, 'ml-1 shrink-0')}
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        showAuth('login', providerId)
                      }}
                    >
                      {configured ? t('models.sdkManageAuth') : t('models.sdkSignIn')}
                    </button>
                  ) : null}
                </summary>
                <ul className="grid max-h-[min(260px,40vh)] gap-x-4 gap-y-0.5 overflow-y-auto px-4 pb-3 pl-[54px] sm:grid-cols-2">
                  {models.map((model) => (
                    <li key={model.id} className="truncate font-mono text-[11.5px] text-foreground-secondary" title={model.id}>
                      {model.id}
                    </li>
                  ))}
                </ul>
              </details>
            )
          })}
        </div>
      )}
      {/* With the full list open, collapsing is reachable from anywhere in it, not only from the header. */}
      {showAll && canFilter && !query.trim() ? (
        <div className="sdk-provider-float">
          <button type="button" onClick={() => setShowAll(false)}>
            {t('models.sdkCollapse', { count: configuredCount })}
          </button>
        </div>
      ) : null}
    </section>
  )
}
