import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from '@renderer/components/icons'
import { versionAtLeast } from './pi-settings-form-sections'
import { cn } from '@renderer/lib/utils'
import { btnOutline, btnPrimary, selectCls } from './settings-controls'
import { type PiInfo, type SdkStatus } from './pi-settings-shared'

type EnvKind = 'builtin' | 'global' | 'user'

/**
 * pi runtime versions: one tile per environment (built-in / global npm / standalone), the active
 * one highlighted. Pick a tile, then switch; upgrading installs into the standalone environment.
 */
export function PiSettingsSdkSection({
  info,
  sdkStatus,
  registry,
  envTarget,
  setEnvTarget,
  selectedVersion,
  setSelectedVersion,
  installing,
  switching,
  installOutput,
  onSwitchEnv,
  onInstall,
  isWslRuntime = false,
}: {
  info: PiInfo | null
  sdkStatus: SdkStatus | null
  registry: { versions: string[]; latest: string | null } | null
  envTarget: EnvKind
  setEnvTarget: (v: EnvKind) => void
  selectedVersion: string
  setSelectedVersion: (v: string) => void
  installing: boolean
  switching: boolean
  installOutput: string[]
  onSwitchEnv: (target: EnvKind) => void
  onInstall: () => void
  isWslRuntime?: boolean
}) {
  const { t } = useTranslation()
  const active = sdkStatus?.active?.kind ?? 'builtin'
  const tiles: Array<{ kind: EnvKind; label: string; version?: string; missing: string; disabled: boolean }> = [
    {
      kind: 'builtin',
      label: t('settings:pi.kindBuiltin'),
      version: sdkStatus?.builtinVersion || info?.sdkVersion,
      missing: '—',
      disabled: isWslRuntime,
    },
    {
      kind: 'global',
      label: t('settings:pi.kindGlobal'),
      version: sdkStatus?.globalVersion,
      missing: t('settings:pi.notDetected'),
      disabled: !sdkStatus?.globalVersion,
    },
    {
      kind: 'user',
      label: t('settings:pi.kindUser'),
      version: sdkStatus?.userVersion,
      missing: t('settings:pi.notInstalled'),
      disabled: !sdkStatus?.userVersion,
    },
  ]
  const canSwitch = !switching && !installing && envTarget !== active && !tiles.find((tile) => tile.kind === envTarget)?.disabled
  const activeTile = tiles.find((tile) => tile.kind === active) ?? tiles[0]
  const latest = registry?.latest
  const outdated = !!latest && !!activeTile.version && !versionAtLeast(activeTile.version, latest)
  const [expanded, setExpanded] = useState(false)
  // Work in progress keeps the details on screen.
  const busy = installing || switching || installOutput.length > 0
  const open = expanded || busy

  return (
    <div className="pi-runtime">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-foreground">{t('settings:pi.runtimeVersions')}</div>
          <p className="mt-0.5 text-[12px] leading-[1.55] text-foreground-secondary">{t('settings:pi.runtimeVersionsDesc')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-foreground-secondary">
            {t('settings:pi.activeSummary', { kind: activeTile.label })}{' '}
            <span className="font-mono text-foreground">{activeTile.version || '—'}</span>
          </span>
          {outdated ? (
            <span className="settings-badge" data-tone="warn">{t('settings:pi.updateAvailable', { version: latest })}</span>
          ) : latest ? (
            <span className="text-[11.5px] text-foreground-tertiary">{t('settings:pi.registryLatestValue', { version: latest })}</span>
          ) : registry ? null : (
            <span className="text-[11.5px] text-foreground-tertiary">{t('settings:pi.loadingShort')}</span>
          )}
          <button
            type="button"
            className={cn(btnOutline, 'inline-flex items-center gap-1')}
            aria-expanded={open}
            disabled={busy}
            onClick={() => setExpanded((v) => !v)}
          >
            <ChevronRight className="chevron-expand h-3 w-3" data-open={open ? 'true' : 'false'} />
            {t('settings:pi.manageVersions')}
          </button>
        </div>
      </div>

      {sdkStatus?.active?.fallbackReason && (
        <div className="mt-2 text-xs text-amber-600 dark:text-amber-400">
          {sdkStatus.active.fallbackReason === 'user-unavailable' ? t('settings:pi.fallbackUser') : t('settings:pi.fallbackGlobal')}
        </div>
      )}
      {sdkStatus?.workerFallback && (
        <div className="mt-2 text-xs text-amber-600 dark:text-amber-400">{t('settings:pi.fallbackWorker')}</div>
      )}

      {open ? (
      <>
      <div className="pi-runtime-tiles mt-3" role="radiogroup" aria-label={t('settings:pi.switchEnv')}>
        {tiles.map((tile) => (
          <button
            key={tile.kind}
            type="button"
            role="radio"
            aria-checked={envTarget === tile.kind}
            disabled={tile.disabled || switching || installing}
            data-active={active === tile.kind || undefined}
            data-selected={envTarget === tile.kind || undefined}
            className="pi-runtime-tile"
            onClick={() => setEnvTarget(tile.kind)}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="text-[12px] text-foreground-secondary">{tile.label}</span>
              {active === tile.kind ? <span className="settings-badge">{t('settings:pi.activeBadge')}</span> : null}
            </span>
            <span className={cn('mt-1 block font-mono text-[15px] tabular-nums', tile.version ? 'text-foreground' : 'text-foreground-secondary/70')}>
              {tile.version || tile.missing}
            </span>
          </button>
        ))}
      </div>

      {isWslRuntime && <div className="mt-2 text-xs text-sky-600 dark:text-sky-400">{t('settings:pi.wslModeHint')}</div>}
      {isWslRuntime && sdkStatus && !sdkStatus.globalVersion && (
        <div className="mt-2 text-xs text-amber-600 dark:text-amber-400">{t('settings:pi.wslGlobalNotDetected')}</div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={btnOutline} disabled={!canSwitch} onClick={() => onSwitchEnv(envTarget)}>
          {switching ? t('settings:pi.switching') : t('settings:pi.switchTo')}
        </button>
        {!isWslRuntime && (
          <>
            <span className="mx-1 h-4 w-px bg-border/70" aria-hidden />
            <select
              className={cn(selectCls, 'min-w-[9rem]')}
              aria-label={t('settings:pi.upgradeEnv')}
              value={selectedVersion}
              disabled={installing || !sdkStatus?.npmAvailable}
              onChange={(e) => setSelectedVersion(e.target.value)}
            >
              <option value="">{t('settings:pi.selectVersion')}</option>
              {(registry?.versions || [])
                .slice()
                .reverse()
                .map((v) => (
                  <option key={v} value={v}>
                    {v}
                    {v === registry?.latest ? ` ${t('settings:pi.latest')}` : ''}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className={btnPrimary}
              disabled={installing || !selectedVersion || !sdkStatus?.npmAvailable}
              onClick={onInstall}
            >
              {installing ? t('settings:pi.installing') : t('settings:pi.upgradeSwitch')}
            </button>
            {!sdkStatus?.npmAvailable && sdkStatus ? (
              <span className="text-[11.5px] text-amber-600 dark:text-amber-400">{t('settings:pi.npmNotDetected')}</span>
            ) : null}
          </>
        )}
      </div>
      {(installing || installOutput.length > 0) && (
        <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-[var(--bg-2)] p-2.5 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
          {installOutput.join('\n')}
          {installing ? '\n…' : ''}
        </pre>
      )}
      </>
      ) : null}
    </div>
  )
}
