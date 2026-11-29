import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Loader2, Square, Terminal } from '@renderer/components/icons'
import type { TimelineRawItem } from './timeline-display-items'
import { cn } from '@renderer/lib/utils'
import { abortShellCommand } from '@renderer/features/composer/shell-exec'

/** A `!`/`!!` command the user ran from the composer, with its output (like terminal pi). */
export const TimelineShellRow = memo(function TimelineShellRow({ item }: { item: TimelineRawItem }) {
  const { t } = useTranslation()
  const running = item.toolPhase === 'start'
  const output = String(item.toolOutput ?? '').replace(/\s+$/, '')
  const [open, setOpen] = useState(() => output.split('\n').length <= 12)
  const status = running
    ? t('timeline:shell.running')
    : item.shellCancelled
      ? t('timeline:shell.stopped')
      : item.shellExitCode != null && item.shellExitCode !== 0
        ? t('timeline:shell.exitCode', { code: item.shellExitCode })
        : item.isError
          ? t('timeline:shell.failed')
          : t('timeline:shell.done')
  return (
    <div className="py-1.5" data-pi-slot="timeline-shell-row">
      <div className="timeline-status-line">
        {running ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin timeline-text-placeholder" />
        ) : (
          <Terminal className={cn('h-3 w-3 shrink-0', item.isError ? 'text-destructive' : 'timeline-text-placeholder')} />
        )}
        <button
          type="button"
          className="flex min-w-0 items-center gap-1 text-left"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          disabled={!output}
        >
          <span className="truncate font-mono text-[12px] timeline-text-secondary">
            {item.shellExcluded ? '!!' : '!'}
            {String(item.text ?? '')}
          </span>
          {output ? <ChevronRight className={cn('h-3 w-3 shrink-0 opacity-50 transition-transform', open && 'rotate-90')} /> : null}
        </button>
        <span className={cn('shrink-0 text-[11px]', item.isError ? 'text-destructive' : 'timeline-text-quiet')}>{status}</span>
        {item.shellExcluded ? (
          <span className="shrink-0 text-[11px] timeline-text-placeholder">{t('timeline:shell.excluded')}</span>
        ) : null}
        {running ? (
          <button
            type="button"
            className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] timeline-text-quiet hover:bg-[var(--bg-hover)]"
            onClick={() => void abortShellCommand()}
          >
            <Square className="h-2.5 w-2.5" />
            {t('timeline:shell.stop')}
          </button>
        ) : null}
      </div>
      {open && output ? (
        <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg-2)]/60 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed timeline-text-secondary">
          {output}
        </pre>
      ) : null}
    </div>
  )
})
