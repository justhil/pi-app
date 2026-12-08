import { useTranslation } from 'react-i18next'
import { ListOrdered, Square, Undo2 } from '@renderer/components/icons'
import { useUIStore } from '@renderer/stores/ui-store'

const IMAGE_PATH_RE = /(?:[a-zA-Z]:[\\/]|\/)[^\s"'<>|]+\.(?:png|jpe?g|gif|webp|bmp|svg)/gi

/** Compact queued line for display: collapse noisy temp/clipboard image paths into `[filename]` while keeping prose crisp. */
function formatQueuePreview(text: string, max = 140): string {
  const shortened = text.replace(IMAGE_PATH_RE, (full) => {
    const file = full.split(/[/\\]/).pop() || full
    return `[${file}]`
  })
  const normalized = shortened.replace(/\s+/g, ' ').trim()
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
  const boundaryHint = activeTool
    ? t('composer:steeringWaitingToolHint', { tool: activeTool })
    : t('composer:steeringBoundaryHint')

  return (
    <div
      className="composer-pending-queue mb-2 overflow-hidden rounded-xl border border-border/55 bg-[var(--bg-1)]/90 text-[12px] leading-snug text-foreground-secondary shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
      aria-live="polite"
      aria-label={t('composer:queueAria', { count: total })}
    >
      {/* Header: count + subtle status note + quiet action controls */}
      <div className="flex items-center gap-2 border-b border-border/35 bg-[var(--bg-2)]/45 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <ListOrdered className="h-3 w-3 shrink-0 text-foreground-secondary/70" strokeWidth={1.8} aria-hidden />
          <span className="shrink-0 text-[11px] font-medium text-foreground/85">
            {t('composer:queueTitle', { count: total })}
          </span>
          {hasSteering ? (
            <>
              <span className="text-foreground-secondary/35" aria-hidden>·</span>
              <span
                className="min-w-0 truncate text-[11px] text-foreground-secondary/80"
                title={boundaryHint}
              >
                {boundaryHint}
              </span>
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onRetrieve ? (
            <button
              type="button"
              data-testid="composer-queue-retrieve-btn"
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
              title={t('composer:queueRetrieveTooltip')}
              onClick={onRetrieve}
            >
              <Undo2 className="h-3 w-3 shrink-0 opacity-75" strokeWidth={1.8} aria-hidden />
              <span>{t('composer:queueRetrieveBtn')}</span>
            </button>
          ) : null}
          {canStop && onStopAndEdit ? (
            <button
              type="button"
              data-testid="composer-queue-stop-btn"
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground-secondary transition-colors hover:bg-destructive/10 hover:text-destructive"
              title={t('composer:queueStopAndEditTooltip')}
              onClick={onStopAndEdit}
            >
              <Square className="h-2.5 w-2.5 shrink-0 fill-current opacity-80" aria-hidden />
              <span>{t('composer:queueStopAndEditBtn')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Queued items */}
      <ul className="divide-y divide-border/25 px-3 py-1">
        {steering.map((msg, index) => (
          <li key={`steer-${index}`} className="flex items-center gap-2 py-1 text-[12px]">
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-foreground-secondary"
              title={boundaryHint}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-live)]" aria-hidden />
              {t('composer:steeringBadge')}
            </span>
            <span className="min-w-0 flex-1 truncate text-foreground/90" title={msg}>
              {formatQueuePreview(msg)}
            </span>
          </li>
        ))}
        {followUp.map((msg, index) => (
          <li key={`fu-${index}`} className="flex items-center gap-2 py-1 text-[12px]">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-foreground-secondary/80">
              <span className="h-1.5 w-1.5 rounded-full bg-foreground-secondary/45" aria-hidden />
              {t('composer:queuedBadge')}
            </span>
            <span className="min-w-0 flex-1 truncate text-foreground-secondary" title={msg}>
              {formatQueuePreview(msg)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
