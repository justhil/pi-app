import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { X, ExternalLink } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { showRightPanelTab } from '@renderer/stores/right-dock-store'
import { openWorkspaceRelativePath } from '@renderer/lib/open-workspace-path'
import { requestTimelineViewEntry } from '@renderer/features/timeline/timeline-view-jump'
import { useImagePreview } from '@renderer/features/timeline/use-image-preview'
import { freezeWorkspaceFile, quoteOrigin, useCanvasQuoteTarget, type ReferenceAttachment, type ReferenceSource } from './workbench-reference'

async function reveal(source: ReferenceSource, retained = false) {
  const current = quoteOrigin()
  const ui = useUIStore.getState()
  if (source.type === 'timeline') {
    requestTimelineViewEntry(source.entryId)
    return true
  }
  if (ui.rightPanelPrefs[source.type] === false) return false
  if (source.type === 'files') return openWorkspaceRelativePath(source.rel)
  if (source.type === 'browser') {
    const { browserActions, useBrowserStore, visibleTabOrder } = await import('../browser/browser-store')
    const state = useBrowserStore.getState()
    if (!current()) return false
    const tab = state.tabs[source.tabId]
    if (tab?.url === source.url && visibleTabOrder(state, ui.historySessionFile).includes(tab.tabId)) {
      await browserActions.focus(tab.tabId)
    } else if (/^https?:\/\//i.test(source.url)) {
      await browserActions.openTab(source.url)
    } else return false
    if (!current()) return false
    showRightPanelTab('browser')
    return true
  }
  const { navigateCanvasQuote } = await import('../canvas/canvas-quote-resolver')
  if (!current() || !await navigateCanvasQuote(source, retained) || !current()) return false
  showRightPanelTab('canvas')
  return true
}

function Snapshot({ item, close, replace }: {
  item: ReferenceAttachment
  close: () => void
  replace?: (next: ReferenceAttachment) => void
}) {
  const { t } = useTranslation()
  const { source, text, format } = item.reference
  const ref = useRef<HTMLDialogElement>(null)
  const workspace = useUIStore(s => s.currentWorkspace)
  const image = useImagePreview(workspace, format === 'image' ? item.path : null)
  const [documentText, setDocumentText] = useState<string | null>()
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [retained, setRetained] = useState(false)
  const [missing, setMissing] = useState(false)
  const review = source.type === 'canvas' && source.review
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    let active = true
    if (format === 'document') {
      void ipcClient.invoke('clipboard.readTempText', { path: item.path }).then(result => {
        if (active) setDocumentText(result?.text ?? null)
      }).catch(() => { if (active) setDocumentText(null) })
    }
    if (source.type === 'canvas') {
      void import('../canvas/canvas-quote-resolver').then(async ({ resolveCanvasQuote }) => {
        const result = await resolveCanvasQuote(source)
        if (!active) return
        setMissing(!result)
        setRetained(result?.route === 'retained')
        setStale(!result || result.changed || result.route === 'retained')
      }).catch(() => { if (active) { setMissing(true); setStale(true) } })
    }
    return () => { active = false; dialog.close() }
  }, [format, item.path, source])
  const update = async () => {
    if (!replace || source.type !== 'files') return
    setBusy(true)
    const current = quoteOrigin()
    try {
      const next = await freezeWorkspaceFile(source.rel, item.name)
      if (!current() || !ref.current) return
      replace({ ...next, chipId: item.chipId })
      close()
    } catch { toast.error(t('common:workbench.unavailable')) }
    finally { setBusy(false) }
  }
  const unavailable = format === 'document' ? documentText === null : format === 'image' && image === null
  const loading = format === 'document' ? documentText === undefined : format === 'image' && image === undefined
  return createPortal(<dialog ref={ref} aria-label={item.name} data-browser-overlay="" onCancel={close}
    onKeyDown={e => e.stopPropagation()} onClick={e => { if (e.target === e.currentTarget) close() }}
    className="m-auto w-[min(680px,86vw)] max-w-full rounded-xl border border-border bg-popover text-popover-foreground shadow-xl backdrop:bg-black/20">
    <div className="flex max-h-[74vh] flex-col text-[13px]">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-border/60 px-4">
        <strong className="min-w-0 flex-1 truncate font-medium">{item.name}</strong>
        <button type="button" className="grid size-6 place-items-center rounded hover:bg-[var(--bg-hover)]" aria-label={t('common:close')} onClick={close}><X className="size-4" /></button>
      </div>
      <div className="min-h-0 overflow-auto overscroll-contain p-4">
        {stale && <p role="status" className="mb-3 text-xs text-foreground-secondary">
          {missing ? t('canvas:library.error.not_found') : <>{review && <>{t('canvas:review.stale')} · </>}{t('common:workbench.stale')}</>}
        </p>}
        {text && <div className="whitespace-pre-wrap break-words leading-relaxed">{text}</div>}
        {image && <img src={image} alt={item.name} className="mx-auto mt-3 max-w-full" />}
        {documentText != null && <pre className="mt-3 whitespace-pre-wrap break-words text-xs">{documentText}</pre>}
        {(unavailable || loading) && <p role="status">{t(loading ? 'common:loading' : 'common:workbench.unavailable')}</p>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-border/60 p-2 text-xs">
        {replace && source.type === 'files' && <button type="button" disabled={busy} className="rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)]" onClick={update}>{t('common:workbench.update')}</button>}
        {retained && !missing && <button type="button" className="rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)]" disabled={busy}
          onClick={async () => {
            setBusy(true)
            if (await reveal(source, true).catch(() => false)) close()
            else { setMissing(true); setBusy(false) }
          }}>{t('canvas:library.viewRetained')}</button>}
        <button type="button" disabled={missing || (!!review && (stale || busy))} className="flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50" onClick={async () => {
          if (review) {
            setBusy(true)
            if (await reveal(source).catch(() => false)) close()
            else { setStale(true); setBusy(false) }
            return
          }
          close()
          if (!await reveal(source).catch(() => false)) toast.message(t('common:workbench.unavailable'))
        }}><ExternalLink className="size-3.5" />{t('common:workbench.source')}</button>
      </div>
    </div>
  </dialog>, document.body)
}

/** The live node can change for the same chipId after undo or a draft restore. */
export function InlineReferenceChip({ item, editor, remove, onChange }: {
  item: ReferenceAttachment
  editor: RefObject<HTMLDivElement | null>
  remove: () => void
  onChange: () => void
}) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const selector = '[data-attachment-chip-id="' + CSS.escape(item.chipId ?? '') + '"]'
    setHost(editor.current?.querySelector<HTMLElement>(selector) ?? null)
  }, [editor, item])
  if (!host) return null
  return createPortal(<ReferenceChip item={item} remove={remove} replace={next => {
    if (!editor.current?.contains(host) || host.dataset.attachmentPath !== item.path) return
    host.dataset.attachmentPath = next.path
    host.dataset.attachmentReference = JSON.stringify(next.reference)
    onChange()
  }} />, host)
}

export function ReferenceChip({ item, remove, replace }: {
  item: ReferenceAttachment
  remove?: () => void
  replace?: (next: ReferenceAttachment) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const source = item.reference.source
  const label = source.type === 'timeline' ? t('common:workbench.timeline')
    : source.type === 'browser' ? t(source.capture === 'annotation' ? 'browser:composer.annotations' : 'browser:send.' + source.capture)
    : t('common:panel.' + source.type)
  return <span data-pi-slot="reference-chip" className="mx-0.5 inline-flex max-w-full select-none items-center gap-1 rounded-md border border-border/60 bg-[var(--bg-2)] px-2 align-middle text-[12px]">
    <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 min-w-0 items-center gap-1.5 hover:text-primary">
      <span className="shrink-0 text-foreground-secondary">{label} ·</span><span className="max-w-[215px] truncate">{item.name}</span>
    </button>
    {remove && <button type="button" onClick={remove} aria-label={t('composer:removeFile')} className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground"><X className="size-3.5" /></button>}
    {open && <Snapshot item={item} close={() => setOpen(false)} replace={replace} />}
  </span>
}
