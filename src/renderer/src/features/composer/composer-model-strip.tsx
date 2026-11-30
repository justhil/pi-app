import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { formatModelChip, formatThinkingChip } from '@renderer/lib/format-run-display'

/** Bottom-right of the composer: model and thinking level, each opening its own menu upwards. */
function ComposerModelStripImpl({
  model,
  thinkingLevel,
  modelPickerOpen,
  thinkingPickerOpen,
  onModelClick,
  onThinkingClick,
}: {
  model?: string
  thinkingLevel?: string
  modelPickerOpen?: boolean
  thinkingPickerOpen?: boolean
  onModelClick: () => void
  onThinkingClick: () => void
}) {
  const { t } = useTranslation()
  const modelLabel = formatModelChip(model)
  const thinkLabel = formatThinkingChip(thinkingLevel)

  const chip = cn(
    'composer-chip flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] tabular-nums',
    'text-foreground-secondary/80 hover:bg-[var(--bg-hover)] hover:text-foreground transition-colors duration-150',
    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/45',
  )

  return (
    <div data-pi-slot="composer-model-strip" className="flex min-w-0 items-center gap-0.5 overflow-hidden">
      <button
        type="button"
        data-pi-slot="composer-model-chip"
        data-composer-model-chip=""
        onClick={onModelClick}
        aria-haspopup="dialog"
        aria-expanded={!!modelPickerOpen}
        aria-label={modelLabel === t('composer:selectModel') ? t('composer:selectModelHint') : t('composer:modelLabel', { name: model ?? modelLabel })}
        className={cn(chip, 'min-w-[3.5rem] max-w-[min(180px,34vw)]', modelPickerOpen && 'bg-[var(--bg-active)] text-foreground')}
      >
        <span className="truncate">{modelLabel}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
      </button>
      <button
        type="button"
        data-pi-slot="composer-thinking-chip"
        data-composer-thinking-chip=""
        onClick={onThinkingClick}
        aria-haspopup="dialog"
        aria-expanded={!!thinkingPickerOpen}
        aria-label={t('composer:thinkingChip', { level: thinkLabel })}
        className={cn(chip, 'shrink-0', thinkingPickerOpen && 'bg-[var(--bg-active)] text-foreground')}
      >
        {/* Only the prefix may shrink; the level itself (the useful part) always stays readable. */}
        <span data-pi-slot="composer-thinking-prefix" className="min-w-0 max-w-[88px] truncate opacity-60">{t('composer:thinkingPrefix')}</span>
        <span className="shrink-0">{thinkLabel}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
      </button>
    </div>
  )
}

export const ComposerModelStrip = memo(ComposerModelStripImpl)
