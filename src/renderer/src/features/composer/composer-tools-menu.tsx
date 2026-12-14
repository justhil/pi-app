import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { setCanvasProjection, useCanvasProjection } from '@renderer/lib/canvas-projection'
import { useTranslation } from 'react-i18next'
import type { CapabilityId, CapabilityInfo } from '@shared/capabilities'
import { Clock, Globe, Layers, Monitor, SlidersHorizontal, Sparkles, type AppIconComponent } from '@renderer/components/icons'
import { Switch } from '@renderer/components/ui/switch'
import { ipcClient } from '@renderer/lib/ipc-client'

import {
  capabilityKey,
  loadSessionCapabilities,
  onCapabilityKeyChange,
  setSessionCapability,
  useSessionCapabilitiesStore,
  setBrowserControl,
} from '@renderer/lib/session-capabilities'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import { ComposerPopover } from './composer-popover'

const ICONS: Record<CapabilityId, AppIconComponent> = { 'pi-ui': Sparkles, canvas: Layers, browser: Globe, chrome: Monitor }
const EMPTY: CapabilityId[] = []

let catalogCache: CapabilityInfo[] | null = null

type CacheWarming = 'off' | 'streaming' | 'idle'
const CACHE_MODES: CacheWarming[] = ['off', 'streaming', 'idle']

/**
 * pi's prompt cache warming (`cacheWarming` in settings.json) — the same value as Settings → Runtime,
 * here for quick access. It is global, not per session, and only applies to models that declare a
 * prompt cache lifetime.
 */
function CacheWarmingRow() {
  const { t } = useTranslation()
  const [mode, setMode] = useState<CacheWarming | null>(null)
  useEffect(() => {
    void ipcClient
      .invoke('pi.settings.get')
      .then((res: { settings?: { cacheWarming?: string } | null }) => {
        const v = res?.settings?.cacheWarming
        setMode(CACHE_MODES.includes(v as CacheWarming) ? (v as CacheWarming) : 'streaming')
      })
      .catch(() => setMode('streaming'))
  }, [])
  const choose = (next: CacheWarming) => {
    const prev = mode
    setMode(next)
    void ipcClient
      .invoke('pi.settings.set', { patch: { cacheWarming: next } })
      .then((res: { ok?: boolean }) => {
        if (res?.ok === false) setMode(prev)
      })
      .catch(() => setMode(prev))
  }
  return (
    <div className="border-t border-border/50 pt-1" data-cache-warming={mode ?? ''}>
      <div className="px-3 pb-0.5 text-[10.5px] text-muted-foreground/65">{t('composer:tools.cacheWarming.group')}</div>
      <div className="flex items-start gap-2 px-3 py-1.5">
        <Clock className="mt-[3px] h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] text-foreground">{t('composer:tools.cacheWarming.name')}</div>
          <div className="text-[10.5px] leading-4 text-muted-foreground/70">{t('composer:tools.cacheWarming.desc')}</div>
          <div
            role="radiogroup"
            aria-label={t('composer:tools.cacheWarming.name')}
            className="menu-seg mt-1"
          >
            {CACHE_MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                disabled={mode === null}
                onClick={() => choose(m)}
              >
                {t(`composer:tools.cacheWarming.${m}`)}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

/**
 * Composer "Tools" menu: per-session capability switches (all off for a new session). An enabled
 * capability adds its instructions/tools from the next message on; switching it off removes them.
 */
type BrowserMode = 'off' | 'builtin' | 'chrome'

/** Which browser the agent drives in this conversation: none, the built-in panel, or the user's Chrome. */
export function BrowserModeRow({ builtin, chrome, enabled, sessionFile }: { builtin: CapabilityInfo; chrome?: CapabilityInfo; enabled: CapabilityId[]; sessionFile: string | null }) {
  const { t } = useTranslation()
  const mode: BrowserMode = enabled.includes('chrome') ? 'chrome' : enabled.includes('browser') ? 'builtin' : 'off'
  const pick = (next: BrowserMode) => setBrowserControl(sessionFile, next)
  const options: { id: BrowserMode; info?: CapabilityInfo }[] = [{ id: 'off' }, { id: 'builtin', info: builtin }, { id: 'chrome', info: chrome }]
  const active = mode === 'chrome' ? chrome : mode === 'builtin' ? builtin : undefined
  const unavailable = options.filter((o) => o.info && !o.info.available)
  const cost = active
    ? [active.tools > 0 ? (active.coreTools ? t('composer:tools.toolCountDeferred', { count: active.tools, core: active.coreTools }) : t('composer:tools.toolCount', { count: active.tools })) : '', active.promptTokens > 0 ? t('composer:tools.tokens', { n: formatTokens(active.promptTokens) }) : '']
        .filter(Boolean)
        .join(' · ')
    : ''
  return (
    <div className="px-3 py-1.5">
      <div className="flex items-start gap-2">
        <Globe className="mt-[3px] h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] text-foreground">{t('composer:tools.browserMode.label')}</div>
          <div className="text-[10.5px] leading-4 text-muted-foreground/70">{t(`composer:tools.browserMode.desc.${mode}`)}</div>
          <div role="radiogroup" aria-label={t('composer:tools.browserMode.label')} className="menu-seg mt-1">
            {options.map((o) => {
              const disabled = !!o.info && !o.info.available
              return (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={mode === o.id}
                  disabled={disabled}
                  title={disabled && o.info?.reason ? t(`composer:tools.reasons.${o.info.reason}`) : undefined}
                  onClick={() => pick(o.id)}
                >
                  {t(`composer:tools.browserMode.${o.id}`)}
                </button>
              )
            })}
          </div>
          {cost ? <div className="mt-1 text-[10px] tabular-nums text-muted-foreground/55">{cost}</div> : null}
          {unavailable.map((o) => (o.info?.reason ? <div key={o.id} className="mt-0.5 text-[10px] leading-4 text-muted-foreground/55">{t(`composer:tools.browserMode.${o.id}`)}{t('common:colon')}{t(`composer:tools.reasons.${o.info.reason}`)}</div> : null))}
        </div>
      </div>
    </div>
  )
}

export function ComposerToolsMenu({ disabled, running }: { disabled?: boolean; running?: boolean }) {
  const { t } = useTranslation()
  const sessionFile = useUIStore((s) => s.historySessionFile)
  const key = capabilityKey(sessionFile)
  const enabled = useSessionCapabilitiesStore((s) => s.byKey[key]) ?? EMPTY
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<CapabilityInfo[] | null>(catalogCache)
  const prevKey = useRef(key)
  const draft = useUIStore(s => s.viewSessionKey)
  const scope = sessionFile || draft
  const automatic = useCanvasProjection(s => !!scope && s.enabled.has(capabilityKey(scope)))
  const granted = automatic && enabled.includes('canvas') && sessionFile && window.piDesktop?.platform === 'win32'
  useLayoutEffect(() => {
    if (!granted || !sessionFile) return
    void ipcClient.invoke('canvas.review.policy', { sessionFile }).then(ok => {
      if (!ok) setCanvasProjection(sessionFile, false)
    }).catch(() => setCanvasProjection(sessionFile, false))
    return () => { void ipcClient.invoke('canvas.review.policy', { sessionFile: null }).catch(() => {}) }
  }, [granted, sessionFile])

  useEffect(() => {
    void loadSessionCapabilities()
  }, [])

  useEffect(() => {
    onCapabilityKeyChange(prevKey.current, key)
    prevKey.current = key
  }, [key])

  useEffect(() => {
    // Availability follows settings (e.g. the Browser panel experiment): refresh on every open.
    if (!open) return
    void ipcClient
      .invoke('capabilities.catalog')
      .then((res: { capabilities?: CapabilityInfo[] }) => {
        catalogCache = res?.capabilities ?? []
        setCatalog(catalogCache)
      })
      .catch(() => setCatalog([]))
  }, [open])

  const label = (id: CapabilityId) => t(`composer:tools.items.${id}.name`)
  const names = enabled.map(label).join(t('common:listSeparator'))

  return (
    <div
      data-pi-slot="composer-tools-wrap"
      data-has-active={enabled.length > 0 ? 'true' : 'false'}
      className="flex min-w-0 items-center"
    >
      {/* One icon button. Enabled capabilities show as a small count (names in the tooltip
          and the menu), so turning things on never widens the toolbar. */}
      <button
        type="button"
        data-pi-slot="composer-tools-btn"
        data-composer-tools=""
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={enabled.length ? t('composer:tools.enabledTitle', { names }) : t('composer:tools.button')}
        title={enabled.length ? t('composer:tools.enabledTitle', { names }) : t('composer:tools.button')}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'composer-toolbar-btn flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-foreground-secondary/75 disabled:opacity-30',
          open && 'bg-[var(--bg-active)] text-foreground',
          enabled.length > 0 && 'text-primary',
        )}
      >
        <SlidersHorizontal className="h-[14px] w-[14px]" />
        {enabled.map((id) => (
          <span key={id} className="composer-capability-chip hidden" data-capability={id} />
        ))}
        {enabled.length > 0 ? <span className="text-[11px] tabular-nums">{enabled.length}</span> : null}
      </button>
      {open ? (
        <ComposerPopover
          anchorSelector="[data-composer-tools]"
          align="start"
          width={280}
          label={t('composer:tools.title')}
          onClose={() => setOpen(false)}
        >
          <div className="px-3 pb-0.5 pt-2 text-[10.5px] text-muted-foreground/65">{t('composer:tools.title')}</div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-1">
            {(catalog ?? []).map((cap) => {
              // One browser row: off / built-in / my Chrome (the two capabilities are exclusive).
              if (cap.id === 'chrome') return null
              if (cap.id === 'browser') {
                return <BrowserModeRow key="browser" builtin={cap} chrome={(catalog ?? []).find((c) => c.id === 'chrome')} enabled={enabled} sessionFile={sessionFile} />
              }
              const Icon = ICONS[cap.id]
              const on = enabled.includes(cap.id)
              const tokens = cap.promptTokens + (automatic ? cap.workspaceTokens ?? 0 : 0)
              const cost = !cap.available
                ? t(cap.reason ? `composer:tools.reasons.${cap.reason}` : 'composer:tools.comingSoon')
                : [cap.tools > 0 ? (cap.coreTools ? t('composer:tools.toolCountDeferred', { count: cap.tools, core: cap.coreTools }) : t('composer:tools.toolCount', { count: cap.tools })) : '', tokens > 0 ? t('composer:tools.tokens', { n: formatTokens(tokens) }) : '']
                    .filter(Boolean)
                    .join(' · ')
              return (
                <Fragment key={cap.id}>
                <label
                  className={cn('flex items-start gap-2 px-3 py-1.5', cap.available ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : 'opacity-55')}
                >
                  <Icon className="mt-[3px] h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] text-foreground">{label(cap.id)}</div>
                    <div className="text-[10.5px] leading-4 text-muted-foreground/70">{t(`composer:tools.items.${cap.id}.desc`)}</div>
                    {cost ? <div className="text-[10px] tabular-nums text-muted-foreground/55">{cost}</div> : null}
                  </div>
                  <Switch
                    checked={on}
                    disabled={!cap.available}
                    aria-label={label(cap.id)}
                    onCheckedChange={next => {
                      if (cap.id === 'canvas' && !next && scope) setCanvasProjection(scope, false)
                      setSessionCapability(sessionFile, cap.id, next)
                    }}
                    className="mt-0.5 origin-top-right scale-75"
                  />
                </label>
                {cap.id === 'canvas' && on && scope && window.piDesktop?.platform === 'win32' && (
                  <label className="flex cursor-pointer items-start gap-2 pb-2 pl-[34px] pr-3 hover:bg-[var(--bg-hover)]">
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px]">{t('composer:tools.items.canvas.auto')}</div>
                      <div className="text-[10.5px] leading-4 text-muted-foreground/70">{t('composer:tools.items.canvas.autoHint')}</div>
                    </div>
                    <Switch data-canvas-autonomous="" checked={automatic} aria-label={t('composer:tools.items.canvas.auto')}
                      onCheckedChange={next => setCanvasProjection(scope, next)} className="mt-0.5 origin-top-right scale-75" />
                  </label>
                )}
                </Fragment>
              )
            })}
            <CacheWarmingRow />
          </div>
          <div className="border-t border-border/50 px-3 py-1.5 text-[10px] leading-4 text-muted-foreground/60">
            {running ? t('composer:tools.noteRunning') : t('composer:tools.note')}
          </div>
        </ComposerPopover>
      ) : null}
    </div>
  )
}
