import { useTranslation } from 'react-i18next'
import { ChevronRight, Columns2, History, RotateCcw, X } from '@renderer/components/icons'
import { SessionPinGlyph } from '@renderer/lib/pinned-sessions'
import { cn } from '@renderer/lib/utils'
import type { CanvasLibraryItem, CanvasLibraryTarget, CanvasLibraryVersion } from '@shared/canvas-library'
import { formatCanvasBytes } from './canvas-library-actions'

export interface LibraryRow {
  key: string
  target: CanvasLibraryTarget
  item: CanvasLibraryItem
  version: CanvasLibraryVersion
  label: string
  detail: boolean
  latest: boolean
}

export function targetKey(target: CanvasLibraryTarget): string {
  return JSON.stringify([target.itemId, target.boardId])
}

export function libraryRow(item: CanvasLibraryItem, version?: CanvasLibraryVersion): LibraryRow {
  const boardId = version?.boardId ?? item.trashedBoardId
  const target = boardId ? { itemId: item.itemId, boardId } : { itemId: item.itemId }
  return {
    target,
    key: targetKey(target),
    item,
    version: version ?? item.latest,
    label: boardId ? (version ?? item.latest).title + ' · v' + (version ?? item.latest).version : item.title,
    detail: Boolean(version),
    latest: Boolean(version && version.boardId === item.latest.boardId),
  }
}

interface CanvasLibraryRowProps {
  row: LibraryRow
  active: boolean
  updated: boolean
  checked: boolean
  selectable: boolean
  busy: boolean
  date: Intl.DateTimeFormat
  compareBase?: { boardId: string; version?: number }
  toggle: () => void
  open: () => void
  compare: () => void
  versions: () => void
  close: () => void
  restore: () => void
}

export function CanvasLibraryRow({
  row, active, updated, checked, selectable, busy, date, compareBase, toggle, open, compare, versions, close, restore,
}: CanvasLibraryRowProps) {
  const { t } = useTranslation()
  const { item, version, label, detail, latest } = row
  const trash = item.status === 'trash'
  const unavailable = Boolean(!trash && version.unavailable)
  const stamp = trash ? item.deletedAt ?? version.deletedAt ?? version.updatedAt : version.updatedAt
  const bytes = detail ? version.bytes : item.bytes
  const primary = (
    <>
      <div className="canvas-library-row-title flex min-w-0 items-center gap-1.5">
        {item.pinned && !detail && !trash && <SessionPinGlyph className="size-3 shrink-0" filled />}
        {detail && <span className="shrink-0 font-medium tabular-nums">{t('canvas:library.version', { version: version.version })}</span>}
        <span className="truncate font-medium" title={label}>{detail ? version.title : label}</span>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-foreground-secondary">
        {active && !trash && <span>{t('canvas:library.viewing')}</span>}
        {updated && !trash && <span className="canvas-library-accent font-medium">{t('canvas:library.updated')}</span>}
        {trash ? <span>{item.trashedBoardId ? t('canvas:library.oneVersion') : t('canvas:library.wholeItem', { count: item.versionCount })}</span>
          : !detail ? <span>{t(item.status === 'open' ? 'canvas:library.open' : 'canvas:library.closed')}</span>
          : latest ? <span>{t('canvas:library.latest')}</span> : null}
        {version.annotated && <span>{t('canvas:library.annotated')}</span>}
        {item.localReview && !detail && <span>{t('canvas:review.title')}</span>}
        <time dateTime={new Date(stamp).toISOString()}>{date.format(stamp)}</time>
        {bytes !== undefined && <span className="tabular-nums">{formatCanvasBytes(bytes)}</span>}
        {unavailable && <span className="text-destructive">{t('canvas:library.unavailable')}</span>}
      </div>
    </>
  )
  const openText = t((!detail || latest) && item.status === 'closed' ? 'canvas:library.reopen' : 'canvas:library.view', { title: label })
  const restoreText = t('canvas:library.restoreNamed', { title: label })
  const compareText = compareBase?.version
    ? t('canvas:library.comparePair', { left: Math.min(compareBase.version, version.version), right: Math.max(compareBase.version, version.version) })
    : t('canvas:library.compareNamed', { version: version.version })
  const versionsText = t('canvas:library.versionsOf', { title: item.title })
  const closeText = t('canvas:panel.closeNamed', { title: item.title })
  return (
    <li data-testid={detail ? 'canvas-library-version' : 'canvas-library-item'} data-item-id={item.itemId}
      data-board-id={version.boardId} data-version={version.version} data-status={item.status}
      className={cn('canvas-library-row flex min-w-0 items-center gap-0.5 rounded-md pr-1 text-[13px] hover:bg-[var(--bg-hover)] focus-within:bg-[var(--bg-hover)]',
        checked && 'bg-foreground/[0.05]')}>
      {!latest ? <label className="canvas-library-checkbox grid min-h-10 w-8 shrink-0 place-items-center">
        <input type="checkbox" aria-label={t('canvas:library.selectNamed', { title: label })}
          checked={checked} disabled={busy || !selectable} onChange={toggle}
          className="size-3.5 cursor-pointer accent-[var(--brand)] disabled:cursor-default disabled:opacity-40" />
      </label> : <span aria-hidden="true" className="canvas-library-checkbox w-8 shrink-0" />}
      {trash ? <div className="min-w-0 flex-1 py-2 pr-2">{primary}</div> : (
        <button type="button" data-canvas-library-primary="" className="min-w-0 flex-1 rounded py-2 pr-2 text-left disabled:opacity-70"
          onClick={open} disabled={busy || unavailable} aria-label={openText} aria-current={active ? 'true' : undefined}>{primary}</button>
      )}
      {trash ? (
        <button type="button" data-canvas-library-primary="" data-testid="canvas-library-restore"
          title={restoreText} aria-label={restoreText} onClick={restore} disabled={busy} className="canvas-library-action">
          <RotateCcw className="size-3.5" /><span>{t('canvas:library.restore')}</span>
        </button>
      ) : detail ? (
        compareBase && compareBase.boardId !== version.boardId && (
          <button type="button" data-testid="canvas-library-compare" aria-label={compareText} title={compareText}
            onClick={compare} disabled={busy || unavailable} className="canvas-library-action">
            <Columns2 className="size-3.5" /><span>{compareBase.version
              ? t('canvas:library.compareNamed', { version: compareBase.version })
              : t('canvas:library.compare')}</span>
          </button>
        )
      ) : (
        <>
          <button type="button" data-testid="canvas-library-versions" title={versionsText} aria-label={versionsText}
            disabled={busy} onClick={versions} className="canvas-library-action tabular-nums">
            <History className="size-3.5" />
            <span>{t('canvas:library.versionCount', { count: item.versionCount })}</span>
            <ChevronRight className="size-3" />
          </button>
          {item.status === 'open' && (
            <button type="button" data-testid="canvas-library-close" aria-label={closeText} title={closeText}
              disabled={busy} onClick={close} className="canvas-library-action">
              <X className="size-3.5" />
            </button>
          )}
        </>
      )}
    </li>
  )
}
