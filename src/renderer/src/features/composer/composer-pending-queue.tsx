import { useTranslation } from 'react-i18next'
import { ListOrdered, Square, Undo2 } from '@renderer/components/icons'
import { useUIStore } from '@renderer/stores/ui-store'

function truncateLine(text: string, max = 120): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, max)}…`
}

export interface ComposerPendingQueueProps {
  /** Pull queued items back into the composer input without stopping the current turn. */
  onRetrieve?: () => void
  /** Stop the current run and move queued items into the composer input. */
  onStopAndEdit?: () => void
  /** True when the visible turn can be stopped. */
  canStop?: boolean
}

/** Pending steer / follow-up queue shown above input */
export function ComposerPendingQueue({ onRetrieve, onStopAndEdit, canStop = false }: ComposerPendingQueueProps = {}) {
  const { t } = useTranslation()
  const steering = useUIStore((s) => s.pendingSteering)
  const followUp = useUIStore((s) => s.pendingFollowUp)
  const activeTool = useUIStore((s) => {
    if (s.runState.status !== 'running') return undefined
    if (s.runState.activeTool) return s.runState.activeTool
    for (let i = s.timelineItems.length - 1; i >= 0; i--) {
      const it = s.timelineItems[i]
      if (it.type === 'tool-call' && (it.toolPhase === 'start' || it.toolPhase === 'update')) {
        return it.toolName
      }
    }
    return undefined
  })
  if (steering.length === 0 && followUp.length === 0) return null

  const total = steering.length + followUp.length
  const hasSteering = steering.length > 0

  return (
    <div
      className="composer-pending-queue mb-1.5 rounded-md border border-border/35 bg-[var(--bg-2)]/40 px-2.5 py-1.5 text-[12px] leading-snug text-foreground-secondary/75"
      aria-live="polite"
      aria-label={t('composer:queueAria', { count: total })}
    >
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-foreground-secondary/70">
        <ListOrdered className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
        <span>{t('composer:queueTitle', { count: total })}</span>
        <div className="ml-auto flex items-center gap-1">
          {onRetrieve ? (
            <button
              type="button"
              data-testid="composer-queue-retrieve-btn"
              className="inline-flex items-center gap-1 rounded border border-border/55 bg-background/70 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
              title={t('composer:queueRetrieveTooltip')}
              onClick={onRetrieve}
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" aria-hidden />
              <span>{t('composer:queueRetrieveBtn')}</span>
            </button>
          ) : null}
          {canStop && onStopAndEdit ? (
            <button
              type="button"
              data-testid="composer-queue-stop-btn"
              className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/[0.06] px-1.5 py-0.5 text-[10.5px] font-medium text-destructive transition-colors hover:bg-destructive/15"
              title={t('composer:queueStopAndEditTooltip')}
              onClick={onStopAndEdit}
            >
              <Square className="h-2.5 w-2.5 shrink-0 fill-current" aria-hidden />
              <span>{t('composer:queueStopAndEditBtn')}</span>
            </button>
          ) : null}
        </div>
      </div>
      <ul className="space-y-0.5">
        {steering.map((msg, index) => (
          <li key={`steer-${index}`} className="flex items-center gap-1.5 truncate font-mono text-[11px]">
            <span
              className="shrink-0 rounded bg-[color:var(--status-live)]/12 px-1 py-px text-[10px] font-medium text-[color:var(--status-live)]"
              title={t('composer:steeringBoundaryHint')}
            >
              {t('composer:steeringBadge')}
            </span>
            <span className="min-w-0 truncate text-foreground/85">{truncateLine(msg)}</span>
          </li>
        ))}
        {followUp.map((msg, index) => (
          <li key={`fu-${index}`} className="flex items-center gap-1.5 truncate font-mono text-[11px]">
            <span className="shrink-0 rounded bg-foreground/[0.07] px-1 py-px text-[10px] font-medium text-foreground-secondary/75">
              {t('composer:queuedBadge')}
            </span>
            <span className="min-w-0 truncate text-foreground-secondary/80">{truncateLine(msg)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-1.5 border-t border-border/25 pt-1 text-[10.5px] text-foreground-secondary/65">
        {hasSteering ? (
          <div className="mb-0.5 text-foreground-secondary/80">
            {activeTool
              ? t('composer:steeringWaitingToolHint', { tool: activeTool })
              : t('composer:steeringBoundaryHint')}
          </div>
        ) : null}
        <div className="text-[10px] text-foreground-secondary/50">{t('composer:queueHint')}</div>
      </div>
    </div>
  )
}
