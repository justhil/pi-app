/**
 * Compact, engineering-grade inline review panel docked at the top of `composer-shell`.
 * - Non-destructive: RichInput keeps the original text & native undo stack until explicit Accept.
 * - Default collapsed Diff view; 1-click toggle for compact token-level diff.
 * - Top-right compact style switcher (Concise / Structured / Clarify) that re-runs against the original draft.
 * - Marked `data-polish-overlay` so Esc dismissal never triggers Double-Esc Session Tree.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  FileDiff,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { PROMPT_POLISH_STYLES, type PromptPolishStyle } from '@shared/prompt-polish-types'
import type { DiffToken } from '@shared/prompt-polish-codec'
import type { PromptPolishStatus } from './use-prompt-polish'

interface ComposerPolishPreviewProps {
  status: PromptPolishStatus
  style: PromptPolishStyle
  resolvedModel: string
  previewText: string
  analysisText: string
  diffTokens: readonly DiffToken[]
  showDiff: boolean
  recoveredCount: number
  errorMessage: string | null
  onToggleDiff: () => void
  onSelectStyle: (style: PromptPolishStyle) => void
  onAccept: () => void
  onCancel: () => void
  onDismiss: () => void
  onRetry: () => void
}

function shortModelLabel(modelKey: string): string {
  if (!modelKey) return ''
  const idx = modelKey.indexOf('/')
  return idx >= 0 ? modelKey.slice(idx + 1) : modelKey
}

export function ComposerPolishPreview({
  status,
  style,
  resolvedModel,
  previewText,
  analysisText,
  diffTokens,
  showDiff,
  recoveredCount,
  errorMessage,
  onToggleDiff,
  onSelectStyle,
  onAccept,
  onCancel,
  onDismiss,
  onRetry,
}: ComposerPolishPreviewProps) {
  const { t } = useTranslation()
  const [showAnalysis, setShowAnalysis] = useState(false)

  useEffect(() => {
    if (status === 'idle' || status === 'gathering_context') {
      setShowAnalysis(false)
    }
  }, [status])

  if (status === 'idle' || status === 'cancelled') return null

  const isBusy = status === 'gathering_context' || status === 'streaming'
  const isReady = status === 'review_ready'
  const isError = status === 'error'
  const isAnalyzingStage = isBusy && !previewText && !!analysisText

  return (
    <div
      data-polish-overlay=""
      data-polish-status={status}
      role="region"
      aria-label={t('composer:polish.panelLabel')}
      className="composer-polish-panel flex flex-col border-b border-border/60 bg-background/85 px-3 py-2 text-[12.5px]"
    >
      {/* Header row: status + model badge on left, style switcher & close on right */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {isBusy ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-foreground-secondary" />
          ) : isError ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
          )}
          <span className="truncate text-[11.5px] font-medium text-foreground">
            {status === 'gathering_context'
              ? t('composer:polish.gathering')
              : isAnalyzingStage
                ? t('composer:polish.analyzing')
                : status === 'streaming'
                  ? t('composer:polish.streaming')
                  : isError
                    ? t('composer:polish.errorTitle')
                    : t('composer:polish.readyTitle')}
          </span>
          {resolvedModel ? (
            <span
              className="hidden max-w-[160px] truncate rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground-tertiary sm:inline-block"
              title={resolvedModel}
            >
              {shortModelLabel(resolvedModel)}
            </span>
          ) : null}
        </div>

        {/* Style segmented switch: Concise / Structured / Clarify */}
        <div
          className="inline-flex shrink-0 items-center rounded-md border border-border/60 bg-muted/35 p-0.5"
          role="group"
          aria-label={t('composer:polish.styleGroup')}
        >
          {PROMPT_POLISH_STYLES.map((opt) => {
            const active = style === opt
            return (
              <button
                key={opt}
                type="button"
                data-polish-style={opt}
                aria-pressed={active}
                onClick={() => {
                  if (!active || isError) onSelectStyle(opt)
                }}
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10.5px] leading-tight transition-colors',
                  active
                    ? 'bg-background font-medium text-foreground shadow-2xs'
                    : 'text-foreground-secondary hover:text-foreground',
                )}
              >
                {t(`composer:polish.styles.${opt}`)}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          data-polish-dismiss=""
          onClick={isBusy ? onCancel : onDismiss}
          title={isBusy ? t('composer:polish.cancel') : t('composer:polish.discard')}
          aria-label={isBusy ? t('composer:polish.cancel') : t('composer:polish.discard')}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Optional collapsible 4-question deep analysis (never applied into composer editor) */}
      {analysisText && (previewText || isReady) ? (
        <div className="mt-1.5">
          <button
            type="button"
            data-polish-analysis-toggle=""
            aria-expanded={showAnalysis}
            onClick={() => setShowAnalysis((v) => !v)}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
          >
            {showAnalysis ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
            <span>{t('composer:polish.analysisToggle')}</span>
          </button>
          {showAnalysis ? (
            <div
              data-polish-analysis-body=""
              aria-label={t('composer:polish.analysisLabel')}
              className="mt-1 max-h-[140px] overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/40 bg-muted/25 px-2.5 py-1.5 text-[11.5px] leading-[1.5] text-foreground-secondary"
            >
              {analysisText}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Body: live streamed preview / compact diff / error message */}
      <div className="mt-1.5 max-h-[210px] overflow-y-auto rounded-md border border-border/45 bg-[var(--bg-surface,var(--background))] px-2.5 py-2 text-[13px] leading-[1.55] text-foreground">
        {isError ? (
          <p className="text-[12px] text-destructive">{errorMessage}</p>
        ) : showDiff && isReady ? (
          <div data-polish-diff="" className="whitespace-pre-wrap break-words font-normal">
            {diffTokens.map((tok, i) =>
              tok.type === 'equal' ? (
                <span key={i}>{tok.text}</span>
              ) : tok.type === 'del' ? (
                <del
                  key={i}
                  className="rounded-xs bg-destructive/15 px-0.5 text-destructive/90 line-through decoration-destructive/60"
                >
                  {tok.text}
                </del>
              ) : (
                <ins
                  key={i}
                  className="rounded-xs bg-emerald-500/15 px-0.5 text-emerald-700 no-underline dark:text-emerald-300"
                >
                  {tok.text}
                </ins>
              ),
            )}
          </div>
        ) : previewText ? (
          <div data-polish-preview-text="" className="whitespace-pre-wrap break-words">
            {previewText}
            {isBusy ? (
              <span
                aria-hidden
                className="ml-0.5 inline-block h-[13px] w-[2px] animate-pulse bg-foreground/70 align-middle"
              />
            ) : null}
          </div>
        ) : isAnalyzingStage ? (
          <div data-polish-analysis-live="" className="whitespace-pre-wrap break-words text-[12px] leading-[1.5] text-foreground-secondary">
            {analysisText}
            <span
              aria-hidden
              className="ml-0.5 inline-block h-[12px] w-[2px] animate-pulse bg-foreground/50 align-middle"
            />
          </div>
        ) : (
          <div className="flex items-center gap-2 text-[12px] text-foreground-tertiary">
            <span>{status === 'gathering_context' ? t('composer:polish.gatheringHint') : t('composer:polish.waitingFirstToken')}</span>
          </div>
        )}
      </div>

      {/* Footer action bar */}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-foreground-tertiary">
          {isReady && recoveredCount > 0 ? (
            <span className="truncate text-amber-700 dark:text-amber-300">
              {t('composer:polish.anchorsRecovered', { count: recoveredCount })}
            </span>
          ) : isReady ? (
            <span className="hidden truncate sm:inline">{t('composer:polish.readyHint')}</span>
          ) : isBusy ? (
            <span className="truncate">{t('composer:polish.streamingHint')}</span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isReady ? (
            <>
              <button
                type="button"
                data-polish-diff-toggle=""
                aria-pressed={showDiff}
                onClick={onToggleDiff}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11.5px] transition-colors',
                  showDiff
                    ? 'border-foreground/30 bg-accent text-foreground'
                    : 'border-border/60 text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground',
                )}
              >
                <FileDiff className="h-3 w-3 shrink-0" />
                <span>{t('composer:polish.diff')}</span>
              </button>
              <button
                type="button"
                data-polish-retry=""
                onClick={onRetry}
                title={t('composer:polish.retry')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-border/60 px-2 text-[11.5px] text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
              >
                <RefreshCw className="h-3 w-3 shrink-0" />
                <span className="hidden sm:inline">{t('composer:polish.retry')}</span>
              </button>
              <button
                type="button"
                data-polish-accept=""
                onClick={onAccept}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-foreground px-2.5 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90"
              >
                <Check className="h-3 w-3 shrink-0" />
                <span>{t('composer:polish.accept')}</span>
              </button>
            </>
          ) : isError ? (
            <button
              type="button"
              data-polish-retry=""
              onClick={onRetry}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border/60 px-2 text-[11.5px] text-foreground hover:bg-[var(--bg-hover)]"
            >
              <RefreshCw className="h-3 w-3 shrink-0" />
              <span>{t('composer:polish.retry')}</span>
            </button>
          ) : (
            <button
              type="button"
              data-polish-cancel=""
              onClick={onCancel}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border/60 px-2 text-[11.5px] text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
            >
              <span>{t('composer:polish.cancel')}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export function ComposerPolishUndoBanner({
  visible,
  onUndo,
}: {
  visible: boolean
  onUndo: () => void
}) {
  const { t } = useTranslation()
  if (!visible) return null
  return (
    <div
      data-polish-undo-bar=""
      className="flex items-center justify-between gap-2 border-b border-border/40 bg-muted/25 px-3 py-1 text-[11px] text-foreground-secondary"
    >
      <span className="truncate">{t('composer:polish.appliedNotice')}</span>
      <button
        type="button"
        data-polish-undo-btn=""
        onClick={onUndo}
        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-[var(--bg-hover)]"
      >
        <RotateCcw className="h-3 w-3" />
        <span>{t('composer:polish.restoreOriginal')}</span>
      </button>
    </div>
  )
}
