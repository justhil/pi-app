import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowLeft, History, List, Search, Trash2, X } from '@renderer/components/icons'
import { EmptyState } from '@renderer/components/ui/empty-state'
import { cn } from '@renderer/lib/utils'
import { useCanvasStore } from './canvas-store'
import { CANVAS_LIBRARY_BATCH_LIMIT, type CanvasLibrary, useCanvasListing } from './canvas-library'
import { canvasLibraryError, formatCanvasBytes } from './canvas-library-actions'
import { useLibraryOperations } from './canvas-library-operations'
import { CanvasLibraryRow, libraryRow } from './canvas-library-rows'
import { closeCanvasDirectory, type CanvasLibraryRoute } from './canvas-library-store'

type Filter = 'all' | 'open' | 'closed' | 'updated' | 'trash'
interface Selection {
  generation?: number
  keys: Set<string>
}
interface CanvasLibraryDialogProps {
  route: CanvasLibraryRoute
  library: CanvasLibrary
}

export function CanvasLibraryDialog({ route, library }: CanvasLibraryDialogProps) {
  const { t, i18n } = useTranslation()
  const heading = useId()
  const impact = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const inspect = useRef<HTMLButtonElement>(null)
  const selectAll = useRef<HTMLInputElement>(null)
  const previousScroll = useRef(0)
  const previousItem = useRef<string>()
  const previousPreview = useRef(false)
  const activeId = useCanvasStore(s => s.activeSurfaceId)
  const { history, updated, scope, revision, catalog } = library
  const [filter, setFilter] = useState<Filter>(route.trash ? 'trash' : 'all')
  const [query, setQuery] = useState('')
  const [itemId, setItemId] = useState(route.itemId)
  const [selection, setSelection] = useState<Selection>()
  const trash = !itemId && filter === 'trash'
  const detail = useCanvasListing(scope, revision, Boolean(itemId || trash), itemId, trash)
  const listing = itemId || trash ? detail : catalog
  const { data, pending, error } = listing
  const item = itemId ? data?.items[0] : undefined
  const operations = useLibraryOperations(library, route, data?.generation, () => setSelection(undefined))
  const { preview, busy, notice, stale } = operations
  const disabled = busy || pending
  const date = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'short', timeStyle: 'short',
  }), [i18n.language])
  const rows = useMemo(() => {
    if (!data) return []
    if (item) return data.versions.map(version => libraryRow(item, version))
    const needle = query.trim().toLocaleLowerCase()
    return data.items
      .filter(entry => filter === 'updated' ? updated.has(entry.itemId) : filter === 'all' || entry.status === filter)
      .filter(entry => !needle || entry.title.toLocaleLowerCase().includes(needle))
      .map(entry => libraryRow(entry))
  }, [data, item, filter, updated, query])
  const eligible = rows.filter(row => !row.latest)
  const chosen = selection && selection.generation === data?.generation ? selection.keys : new Set<string>()
  const selected = eligible.filter(row => chosen.has(row.key))
  const closable = selected.filter(row => row.item.status === 'open' && !row.item.pinned && !row.detail)
  const limited = eligible.length > CANVAS_LIBRARY_BATCH_LIMIT
  const group = eligible.slice(0, CANVAS_LIBRARY_BATCH_LIMIT)
  const checked = group.length > 0 && group.every(row => chosen.has(row.key))
  const compareFrom = history?.itemId === item?.itemId && history
    ? [history.surface, history.compareWith].find(board => board && board.id === history.returnTo) ?? history.surface
    : undefined
  const compareBase = compareFrom ? { boardId: compareFrom.id, version: compareFrom.library?.version } : item?.latest
  const choose = (keys: Set<string>) => setSelection({ keys, generation: data?.generation })
  const title = preview ? t('canvas:library.confirmTitle') :
    item ? t('canvas:library.versionsOf', { title: item.title }) : t('canvas:library.title')
  const moveLabel = t(itemId ? 'canvas:library.moveVersions' : 'canvas:library.moveItems', { count: selected.length })

  useLayoutEffect(() => {
    const modal = dialog.current!
    const trigger = document.activeElement
    modal.showModal()
    return () => {
      modal.close()
      if (trigger instanceof HTMLElement && trigger.isConnected &&
        (document.activeElement === document.body || modal.contains(document.activeElement))) {
        trigger.focus({ preventScroll: true })
      }
    }
  }, [])
  useLayoutEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected.length > 0 && !checked
  }, [selected.length, checked, preview])
  useLayoutEffect(() => {
    if (preview) cancel.current?.focus()
    else if (previousPreview.current && !busy) (inspect.current ?? search.current)?.focus()
    if (!busy) previousPreview.current = Boolean(preview)
  }, [preview, busy])

  const navigate = (next: Filter) => {
    operations.reset()
    setQuery('')
    setFilter(next)
    setSelection(undefined)
    if (list.current) list.current.scrollTop = 0
  }
  const versions = (next?: string) => {
    operations.reset()
    setSelection(undefined)
    if (next) {
      previousScroll.current = list.current?.scrollTop ?? 0
      previousItem.current = next
    }
    setItemId(next)
    if (list.current) list.current.scrollTop = 0
  }
  useLayoutEffect(() => {
    if (itemId) back.current?.focus()
    else if (list.current && previousItem.current) {
      list.current.scrollTop = previousScroll.current
      const row = Array.from(list.current.querySelectorAll('li')).find(li => li.dataset.itemId === previousItem.current)
      const button = row?.querySelector<HTMLButtonElement>('[data-testid="canvas-library-versions"]') ?? search.current
      button?.focus({ preventScroll: true })
      previousItem.current = undefined
    } else search.current?.focus()
  }, [itemId])
  const dismiss = () => {
    if (operations.committing) return
    if (preview) operations.cancel()
    else closeCanvasDirectory()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!preview && itemId && previousItem.current && !busy) versions()
      else dismiss()
      return
    }
    if (!list.current || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    if (event.target instanceof HTMLInputElement && event.target.type === 'search'
      && (event.key === 'Home' || event.key === 'End')) return
    const buttons = Array.from(list.current.querySelectorAll<HTMLButtonElement>('[data-canvas-library-primary]:enabled'))
    if (!buttons.length) return
    event.preventDefault()
    const index = buttons.findIndex(button => button.closest('li')?.contains(event.target as Node))
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
      event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : index < 0 ? buttons.length - 1 : Math.max(index - 1, 0)
    buttons[next].focus()
  }

  return createPortal(
    <dialog ref={dialog} aria-labelledby={heading} aria-describedby={preview ? impact : undefined}
      aria-modal="true" role={preview ? 'alertdialog' : 'dialog'}
      data-browser-overlay="" data-testid="canvas-library-dialog"
      onCancel={event => { event.preventDefault(); dismiss() }} onKeyDown={onKeyDown}
      onClick={event => { if (event.target === event.currentTarget) dismiss() }}
      className="canvas-library-dialog electron-no-drag m-auto w-[min(580px,94vw)] max-w-full overflow-hidden rounded-lg border border-border bg-popover p-0 text-[12px] text-popover-foreground shadow-xl backdrop:bg-black/20">
      <div className="canvas-library-content flex max-h-[min(620px,90vh)] min-h-0 flex-col" aria-busy={disabled}>
        <header className="flex min-h-11 shrink-0 items-center gap-2 px-3">
          {preview ? <AlertTriangle className="size-4 shrink-0 text-destructive" /> : itemId ? (
            <button ref={back} type="button" data-canvas-library-back="" aria-label={t('canvas:library.title')}
              disabled={busy} onClick={() => versions()} className="canvas-library-action"><ArrowLeft className="size-4" /></button>
          ) : <List className="size-4 shrink-0 text-foreground-secondary" />}
          <h2 id={heading} title={title} className="min-w-0 flex-1 truncate text-[14px] font-medium">{title}</h2>
          {data?.bytes !== undefined && !preview && <span className="canvas-library-storage shrink-0 tabular-nums text-foreground-secondary">
            {t('canvas:library.storage', { size: formatCanvasBytes(data.bytes) })}
          </span>}
          <button type="button" aria-label={t(preview ? 'canvas:library.closePreview' : 'common:close')} onClick={dismiss}
            disabled={operations.committing} className="canvas-library-action"><X className="size-4" /></button>
        </header>
        {preview ? (
          <>
            <div id={impact} className="min-h-0 overflow-auto overscroll-contain px-4 pb-3">
              <p className="text-[13px] leading-relaxed">{t('canvas:library.cleanupImpact', {
                count: preview.rows.length, versions: preview.versionCount, size: formatCanvasBytes(preview.bytes),
              })}</p>
              <ul className="my-3 max-h-44 overflow-auto rounded-md bg-foreground/[0.04] px-3 py-1.5">
                {preview.rows.map(row => <li key={row.key} className="flex items-center justify-between gap-2 py-0.5">
                  <span className="min-w-0 break-words">{row.label}</span>
                  <span className="shrink-0 text-foreground-secondary">
                    {row.item.trashedBoardId ? t('canvas:library.oneVersion') : t('canvas:library.wholeItem', { count: row.item.versionCount })}
                  </span>
                </li>)}
              </ul>
              <p className="leading-relaxed text-foreground-secondary">{t('canvas:library.cleanupWarning')}</p>
              {(stale || operations.error) && <p role="alert" className="mt-2 text-destructive">
                {stale ? canvasLibraryError('stale') : operations.error}
              </p>}
            </div>
            <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border/60 p-3">
              <button type="button" ref={cancel} disabled={busy} onClick={operations.cancel} className="canvas-library-action">{t('canvas:cancel')}</button>
              <button type="button" data-testid="canvas-library-confirm" disabled={disabled || stale}
                onClick={() => void operations.confirm()}
                className="rounded-md bg-destructive px-3 py-1.5 font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50">
                {t(busy ? 'canvas:library.working' : 'canvas:library.confirm')}
              </button>
            </footer>
          </>
        ) : (
          <>
            {!itemId && <div className="flex shrink-0 flex-wrap items-center gap-0.5 px-3 pb-2">
              {(['all', 'open', 'closed', 'updated', 'trash'] as const).map(key => (
                <button type="button" key={key} aria-pressed={filter === key} data-testid={'canvas-library-' + key}
                  disabled={busy} onClick={() => navigate(key)}
                  className={cn('canvas-library-action', key === 'trash' && 'ml-auto', filter === key && 'bg-foreground/[0.08] font-medium')}>
                  {key === 'trash' && <Trash2 className="size-3.5" />}
                  {t('canvas:library.' + key)}
                  {key === 'trash' && Boolean(data?.trashCount) && <span className="tabular-nums">{data?.trashCount}</span>}
                  {key === 'updated' && updated.size > 0 && <span className="tabular-nums">{updated.size}</span>}
                </button>
              ))}
            </div>}
            <div className="canvas-library-filters flex min-h-10 shrink-0 items-center gap-2 border-y border-border/60 bg-[var(--bg-1)] px-2.5 py-1">
              <label className="flex min-h-6 shrink-0 items-center gap-1.5 px-1.5 text-foreground-secondary">
                <input type="checkbox" ref={selectAll} checked={checked} disabled={disabled || !eligible.length}
                  className="size-3.5 cursor-pointer accent-[var(--brand)] disabled:opacity-40"
                  onChange={() => choose(new Set(checked || selected.length >= CANVAS_LIBRARY_BATCH_LIMIT ? [] :
                    group.map(row => row.key)))} />
                {limited ? t('canvas:library.selectFirst', { count: CANVAS_LIBRARY_BATCH_LIMIT })
                  : listing.hasMore ? t('canvas:library.selectLoaded')
                  : t(itemId ? 'canvas:library.selectOld' : 'canvas:library.selectAll')}
              </label>
              {itemId ? <span className="ml-auto flex min-w-0 items-center gap-1 text-foreground-secondary">
                <History className="size-3.5 shrink-0" />
                {item && t('canvas:library.versionCount', { count: item.versionCount })}
              </span> : <label className="ml-auto flex h-7 min-w-0 max-w-[224px] flex-1 items-center gap-1.5 rounded-md border border-border/80 bg-background px-2">
                <Search className="size-3 shrink-0 text-foreground-secondary" />
                <input type="search" ref={search} value={query} disabled={busy} onChange={event => {
                  setQuery(event.target.value)
                  setSelection(undefined)
                  if (list.current) list.current.scrollTop = 0
                }} placeholder={t('canvas:library.search')} aria-label={t('canvas:library.search')}
                  className="h-full min-w-0 flex-1 bg-transparent placeholder:text-foreground-secondary" />
              </label>}
            </div>
            <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1">
              {error ? <EmptyState compact title={canvasLibraryError(error)}>
                <button type="button" className="canvas-library-action" onClick={listing.retry}>{t('canvas:library.retry')}</button>
              </EmptyState> : pending && !data ? (
                <div role="status" aria-label={t('common:loading')} className="flex flex-col gap-4 p-3">
                  {[0, 1, 2].map(i => <div key={i} className="h-7 rounded bg-foreground/[0.05]" />)}
                </div>
              ) : rows.length ? (
                <ul>
                  {rows.map(row => (
                    <CanvasLibraryRow key={row.key} row={row} date={date}
                      active={history ? [history.surface.id, history.compareWith?.id].includes(row.version.boardId)
                        || (!row.detail && history.itemId === row.item.itemId) : row.version.boardId === activeId}
                      updated={updated.has(row.item.itemId) && (!row.detail || row.latest)}
                      checked={chosen.has(row.key)} selectable={chosen.has(row.key) || selected.length < CANVAS_LIBRARY_BATCH_LIMIT}
                      busy={disabled} compareBase={compareBase}
                      toggle={() => {
                        const keys = new Set(chosen)
                        if (keys.has(row.key)) keys.delete(row.key)
                        else keys.add(row.key)
                        choose(keys)
                      }}
                      open={() => void operations.view(row)} compare={() => void operations.view(row, compareBase?.boardId)}
                      versions={() => versions(row.item.itemId)}
                      close={() => void operations.change('close', [row.target])}
                      restore={() => void operations.change('restore', [row.target])} />
                  ))}
                </ul>
              ) : <EmptyState compact title={t(listing.hasMore ? 'canvas:library.noLoadedMatches' :
                query ? 'canvas:library.noMatches' : 'canvas:library.empty.' + filter)}
                description={!query && filter === 'all' ? t('canvas:library.emptyHint') : undefined} />}
              {listing.hasMore && <button type="button" disabled={disabled} className="canvas-library-action w-full"
                onClick={listing.more}>{t('canvas:library.loadMore', { shown: listing.loaded, total: data?.total })}</button>}
            </div>
            {operations.error && <div role="alert" className="shrink-0 px-4 py-2 text-destructive">{operations.error}</div>}
            <footer className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/60 px-3 py-1.5">
              {busy ? <span role="status">{t('canvas:library.working')}</span> : selected.length > 0 ? (
                <>
                  <span role="status" className="mr-auto tabular-nums text-foreground-secondary">
                    {t('canvas:library.selected', { count: selected.length })}
                    {limited && selected.length >= CANVAS_LIBRARY_BATCH_LIMIT && (
                      <> · {t('canvas:library.selectedLimit', { count: CANVAS_LIBRARY_BATCH_LIMIT })}</>
                    )}
                  </span>
                  {trash ? <>
                    <button type="button" data-testid="canvas-library-restore-selected" disabled={disabled}
                      onClick={() => void operations.change('restore', selected.map(row => row.target))}
                      className="canvas-library-action">{t('canvas:library.restore')}</button>
                    <button ref={inspect} type="button" data-testid="canvas-library-cleanup" disabled={disabled}
                      onClick={() => void operations.inspect(selected)} className="canvas-library-action" data-danger="">
                      {t('canvas:library.cleanup')}
                    </button>
                  </> : <>
                    {closable.length > 0 && <button type="button" data-testid="canvas-library-close-selected" disabled={disabled}
                      onClick={() => void operations.change('close', closable.map(row => row.target))}
                      className="canvas-library-action">{t('canvas:library.closeSelected', { count: closable.length })}</button>}
                    <button type="button" data-testid="canvas-library-move" disabled={disabled} title={moveLabel}
                      onClick={() => void operations.change('trash', selected.map(row => row.target))} className="canvas-library-action" data-danger="">
                      <Trash2 className="size-3.5 shrink-0" />{moveLabel}
                    </button>
                  </>}
                </>
              ) : notice ? <>
                <span role="status" className="mr-auto">{notice.text}</span>
                {notice.undo ? <button type="button" disabled={disabled} onClick={operations.undo}
                  className="canvas-library-action">{t('canvas:board.undo')}</button>
                  : trash && <button type="button" className="canvas-library-action" onClick={() => navigate('all')}>{t('canvas:library.title')}</button>}
              </> : <span className="text-foreground-secondary">{t(trash ? 'canvas:library.trashHint' : 'canvas:library.retention')}</span>}
            </footer>
          </>
        )}
      </div>
    </dialog>, document.body,
  )
}
