import { useUIStore } from '@renderer/stores/ui-store'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatThinkingChip } from '@renderer/lib/format-run-display'
import {
  Wrench,
  AlertTriangle,
  Clock,
} from '@renderer/components/icons'
import { useComposerMetrics } from '@renderer/features/composer/use-composer-metrics'
import {
  ContextDonutChart,
  ContextRoleLegend,
  buildContextRoleSlices,
} from '@renderer/features/run/context-donut'

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rs = s % 60
  return `${m}m ${rs}s`
}

type RunVisualStatus = 'idle' | 'running' | 'failed' | 'tool' | 'thinking'

function resolveVisualStatus(params: {
  status: string
  activeTool?: string | null
  thinkingLevel?: string | null
}): RunVisualStatus {
  if (params.status === 'failed') return 'failed'
  if (params.status === 'running' && params.activeTool) return 'tool'
  if (params.status === 'running') {
    if (params.thinkingLevel && params.thinkingLevel !== 'off') return 'thinking'
    return 'running'
  }
  return 'idle'
}

export function RunPanel() {
  const { t } = useTranslation()
  const runState = useUIStore((s) => s.runState)
  const timelineItems = useUIStore((s) => s.timelineItems)
  const model = runState.model
  const thinkingLevel = runState.thinkingLevel
  const [tick, setTick] = useState(0)
  const metrics = useComposerMetrics()

  const activeTimelineTools = useMemo(() => {
    if (runState.status !== 'running') return []
    return timelineItems.filter(
      (item) => item.type === 'tool-call' && (item.toolPhase === 'start' || item.toolPhase === 'update'),
    )
  }, [runState.status, timelineItems])

  const latestActiveTimelineTool = activeTimelineTools[activeTimelineTools.length - 1]
  const effectiveActiveTool = runState.activeTool || latestActiveTimelineTool?.toolName || undefined
  const effectiveActiveToolStatus = runState.activeToolStatus || latestActiveTimelineTool?.toolStatusLine || undefined
  const effectiveActiveToolStartedAt = runState.activeToolStartedAt || latestActiveTimelineTool?.timestamp

  useEffect(() => {
    if (runState.status !== 'running' || (!runState.startTime && !effectiveActiveToolStartedAt)) return
    const timer = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [runState.status, runState.startTime, effectiveActiveToolStartedAt])

  void tick
  const now = Date.now()
  const elapsedLabel = (() => {
    if (runState.status === 'running' && runState.startTime) {
      return formatDuration(Math.max(0, now - runState.startTime))
    }
    if (runState.lastRunDurationMs != null && runState.lastRunDurationMs > 0) {
      return `${formatDuration(runState.lastRunDurationMs)} · ${t('run:metrics.turn')}`
    }
    return '—'
  })()

  const activeToolElapsedMs =
    runState.status === 'running' && effectiveActiveTool && effectiveActiveToolStartedAt
      ? Math.max(0, now - effectiveActiveToolStartedAt)
      : null
  const activeToolElapsedLabel = activeToolElapsedMs != null ? formatDuration(activeToolElapsedMs) : null
  const activeToolLongRunning = activeToolElapsedMs != null && activeToolElapsedMs >= 30_000
  const activeToolMeta = useMemo(() => {
    const args = latestActiveTimelineTool?.toolArgs
    if (!args || typeof args !== 'object') {
      return { command: undefined as string | undefined, timeoutSec: undefined as number | undefined }
    }
    const rec = args as Record<string, unknown>
    const command =
      typeof rec.command === 'string' && rec.command.trim()
        ? rec.command.trim().replace(/\s+/g, ' ')
        : undefined
    const rawTimeout = rec.timeout
    const timeoutSec =
      typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.round(rawTimeout)
        : undefined
    return { command, timeoutSec }
  }, [latestActiveTimelineTool])

  const isRunning = runState.status === 'running'
  const visualStatus = resolveVisualStatus({
    status: runState.status,
    activeTool: effectiveActiveTool,
    thinkingLevel,
  })
  const tokPerSec =
    metrics.tps != null && metrics.tps > 0 ? Math.round(metrics.tps / 4) : null

  const roleSlices = useMemo(
    () =>
      buildContextRoleSlices(
        metrics.contextPreview?.roleBreakdown,
        metrics.contextPreview?.estimatedChars ?? 0,
        metrics.contextPreview?.contextUsage?.tokens,
      ),
    [metrics.contextPreview],
  )

  const freeTokens =
    metrics.contextWindow != null && metrics.estContextTokens != null
      ? Math.max(0, metrics.contextWindow - metrics.estContextTokens)
      : null

  const roleLabels: Record<string, string> = {
    system: t('run:role.system'),
    user: t('run:role.user'),
    assistant: t('run:role.assistant'),
    tool: t('run:role.tool'),
    summary: t('run:role.summary'),
    other: t('run:role.other'),
  }

  const statusTitle: Record<RunVisualStatus, string> = {
    idle: t('run:status.idle'),
    running: t('run:status.running'),
    tool: effectiveActiveTool
      ? t('run:status.runningToolNamed', { tool: effectiveActiveTool })
      : t('run:status.toolRunning'),
    thinking: t('run:status.thinking'),
    failed: t('run:status.failed'),
  }
  const modelSlash = model ? model.indexOf('/') : -1
  const modelProvider = model && modelSlash > 0 ? model.slice(0, modelSlash) : ''
  const modelName = model && modelSlash > 0 ? model.slice(modelSlash + 1) : model
  const hasContext = !!metrics.contextPreview && (metrics.contextPreview.estimatedChars > 0 || (metrics.estContextTokens ?? 0) > 0)

  return (
    <div className="scrollbar-overlay flex h-full flex-col overflow-y-auto">
      {/* Status: dot + label, elapsed as quiet text, model on its own line in the UI font. */}
      <section className="panel-section">
        <div className="flex items-center gap-2">
          <span className="panel-status-dot" data-status={visualStatus} aria-hidden />
          <span className="text-[13px] font-medium text-foreground">{statusTitle[visualStatus]}</span>
          {elapsedLabel !== '—' ? (
            <span className="text-[11px] tabular-nums text-foreground-secondary">{elapsedLabel}</span>
          ) : null}
        </div>
        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[12px]">
          {model ? (
            <span className="min-w-0 truncate" title={model}>
              {modelProvider ? <span className="text-foreground-secondary">{modelProvider}/</span> : null}
              <span className="text-foreground">{modelName}</span>
            </span>
          ) : (
            <span className="text-foreground-secondary">{t('run:noModel')}</span>
          )}
          {thinkingLevel && thinkingLevel !== 'off' ? (
            <span className="panel-tag">{t('run:thinking', { level: formatThinkingChip(thinkingLevel) })}</span>
          ) : null}
        </div>
        {isRunning && effectiveActiveTool && (
          <div
            data-testid="run-panel-active-tool"
            className="mt-2.5 overflow-hidden rounded-lg border border-border/55 bg-[var(--bg-1)]/85"
          >
            <div className="flex items-center gap-1.5 px-2.5 py-1.5">
              <Wrench className="h-3 w-3 shrink-0 text-foreground-secondary/75" strokeWidth={1.8} />
              <span className="min-w-0 truncate font-mono text-[11.5px] font-medium text-foreground">
                {effectiveActiveTool}
              </span>
              {activeTimelineTools.length > 1 ? (
                <span className="shrink-0 rounded bg-foreground/[0.07] px-1 py-px text-[10px] tabular-nums text-foreground-secondary">
                  +{activeTimelineTools.length - 1}
                </span>
              ) : null}
              {activeToolElapsedLabel ? (
                <span
                  data-testid="run-panel-active-tool-elapsed"
                  className="ml-auto shrink-0 rounded bg-foreground/[0.05] px-1.5 py-px font-mono text-[10.5px] tabular-nums text-foreground-secondary"
                >
                  {activeToolElapsedLabel}
                </span>
              ) : null}
            </div>
            <div className="border-t border-border/35 px-2.5 py-1.5">
              {effectiveActiveToolStatus ? (
                <p
                  className="truncate font-mono text-[11px] leading-[1.45] text-foreground-secondary"
                  title={effectiveActiveToolStatus}
                >
                  {effectiveActiveToolStatus}
                </p>
              ) : activeToolMeta.command ? (
                <p
                  className="truncate font-mono text-[11px] leading-[1.45] text-foreground-secondary"
                  title={activeToolMeta.command}
                >
                  {activeToolMeta.command}
                </p>
              ) : (
                <p className="text-[11px] leading-[1.45] text-foreground-secondary/75">
                  {t('run:status.waitingForToolResult')}
                </p>
              )}
            </div>
            {activeToolLongRunning ? (
              <div
                data-testid="run-panel-long-tool-hint"
                className="flex items-center gap-1.5 border-t border-amber-500/20 bg-amber-500/[0.06] px-2.5 py-1.5 text-[10.5px] leading-snug text-amber-800/90 dark:text-amber-200/85"
              >
                <Clock className="h-3 w-3 shrink-0 opacity-75" strokeWidth={1.8} aria-hidden />
                <span className="min-w-0 truncate">
                  {activeToolMeta.timeoutSec != null
                    ? t('run:status.longRunningToolWithTimeoutHint', { seconds: activeToolMeta.timeoutSec })
                    : t('run:status.longRunningToolHint')}
                </span>
              </div>
            ) : activeToolMeta.timeoutSec != null ? (
              <div className="flex items-center gap-1.5 border-t border-border/30 px-2.5 py-1 text-[10.5px] text-foreground-secondary/70">
                <Clock className="h-2.5 w-2.5 shrink-0 opacity-65" strokeWidth={1.8} aria-hidden />
                <span>{t('run:status.toolTimeoutLabel', { seconds: activeToolMeta.timeoutSec })}</span>
              </div>
            ) : null}
          </div>
        )}
        {/* Soft tool-error chip — muted amber, not destructive red banner */}
        {runState.errorCount > 0 && (
          <div className="mt-2 flex items-center gap-1.5 rounded-md bg-amber-500/[0.08] px-2 py-1 text-[11px] text-amber-800/90 dark:text-amber-200/85">
            <AlertTriangle className="h-3 w-3 shrink-0 opacity-70" />
            <span className="leading-snug">{t('run:tokenError', { count: runState.errorCount })}</span>
          </div>
        )}
      </section>

      <section className="panel-section">
        <h3 className="panel-section-title">{t('run:contextBreakdown')}</h3>
        {hasContext ? (
          <div className="flex items-center gap-4">
            <ContextDonutChart
              slices={roleSlices}
              contextWindow={metrics.contextWindow}
              estimatedChars={metrics.contextPreview!.estimatedChars}
              contextTokens={metrics.estContextTokens}
              centerSub={metrics.ctxPct != null ? `${metrics.ctxPct.toFixed(0)}%` : t('run:metrics.budget')}
            />
            <ContextRoleLegend
              slices={roleSlices}
              labels={roleLabels}
              freeLabel={t('run:role.free')}
              freeTokens={freeTokens}
            />
          </div>
        ) : (
          <p className="text-[12px] leading-relaxed text-foreground-secondary">{t('run:contextEmpty')}</p>
        )}
        {tokPerSec != null || isRunning || runState.toolCount > 0 ? (
          <dl className="mt-2">
            {tokPerSec != null || isRunning ? (
              <div className="panel-kv">
                <dt>{t('run:genSpeed')}</dt>
                <dd>{tokPerSec != null ? `${tokPerSec} tok/s` : t('run:waitingOutput')}</dd>
              </div>
            ) : null}
            {runState.toolCount > 0 ? (
              <div className="panel-kv">
                <dt>{t('run:toolLabel')}</dt>
                <dd>{runState.toolCount}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </section>

      {runState.usage ? (
        <section className="panel-section">
          <h3 className="panel-section-title">{t('run:usage')}</h3>
          <dl>
            <div className="panel-kv"><dt>{t('run:input')}</dt><dd>{runState.usage.input.toLocaleString()}</dd></div>
            <div className="panel-kv"><dt>{t('run:output')}</dt><dd>{runState.usage.output.toLocaleString()}</dd></div>
            <div className="panel-kv">
              <dt>{t('run:cacheReadLabel')}</dt>
              <dd>
                {runState.usage.cacheRead.toLocaleString()}
                {metrics.cacheHitPct != null ? ` (${metrics.cacheHitPct.toFixed(1)}%)` : ''}
              </dd>
            </div>
            <div className="panel-kv"><dt>{t('run:cacheWriteLabel')}</dt><dd>{runState.usage.cacheWrite.toLocaleString()}</dd></div>
            <div className="panel-kv"><dt>{t('run:cost')}</dt><dd>${runState.usage.cost.toFixed(4)}</dd></div>
          </dl>
        </section>
      ) : !isRunning && !metrics.contextPreview ? (
        <section className="panel-section">
          <p className="text-[12px] leading-relaxed text-foreground-secondary">{t('run:emptyHint')}</p>
        </section>
      ) : null}
    </div>
  )
}
