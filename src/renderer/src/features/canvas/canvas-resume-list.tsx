import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ArrowRight, Boxes, History, PencilLine, Trash2 } from '@renderer/components/icons'
import type { CanvasLibraryItem } from '@shared/canvas-library'
import { activateLatestVersion, type CanvasLibrary } from './canvas-library'
import { canvasLibraryError } from './canvas-library-actions'
import { showCanvasDirectory } from './canvas-library-store'

interface ResumeProps {
  library: CanvasLibrary
  recent: CanvasLibraryItem[]
  current: () => boolean
}

/** The hub already lists the most recently edited items first. Never request
 * bodies or thumbnails just to render a closed document. */
export function CanvasResumeList({ library, recent, current }: ResumeProps) {
  const { t } = useTranslation()
  const { catalog, scope } = library
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const trash = catalog.data?.trashCount ?? 0
  const reopen = async (item: CanvasLibraryItem) => {
    if (busy) return
    setBusy(item.itemId)
    setError(undefined)
    try {
      const problem = await activateLatestVersion(scope, item, current)
      if (problem && current()) {
        setError(canvasLibraryError(problem))
        catalog.retry()
      }
    } catch {
      if (current()) setError(canvasLibraryError('unavailable'))
    } finally {
      setBusy(undefined)
    }
  }
  if (!recent.length && !trash && !catalog.error && !error) return null
  return <div className="canvas-resume w-full max-w-[360px] text-left">
    {recent.length > 0 && <>
      <div className="mb-1 flex items-center gap-1.5 px-2 text-xs text-foreground-secondary">
        <History className="size-3.5" />{t('canvas:library.resumeRecent')}
      </div>
      <ul>
        {recent.map(item => {
          const Icon = item.localReview ? Boxes : item.latest.annotated ? PencilLine : Archive
          const label = t('canvas:library.reopen', { title: item.title })
          return <li key={item.itemId}>
            <button type="button" title={label} aria-label={label} data-canvas-resume=""
              disabled={!!busy} onClick={() => void reopen(item)}
              className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-[var(--bg-hover)]">
              <Icon className="size-3.5 shrink-0 text-foreground-secondary" />
              <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
              {item.hasUpdate && <span className="canvas-library-accent text-xs">{t('canvas:library.new')}</span>}
              {item.latest.version > 1 && <span className="text-xs tabular-nums text-foreground-secondary">
                {t('canvas:library.version', { version: item.latest.version })}
              </span>}
              {busy === item.itemId ? <span>{t('canvas:library.working')}</span> :
                <ArrowRight className="size-3.5 shrink-0 text-foreground-secondary" />}
            </button>
          </li>
        })}
      </ul>
    </>}
    {trash > 0 && <button type="button" onClick={() => showCanvasDirectory(scope, undefined, true)}
      className="canvas-library-action mt-1">
      <Trash2 className="size-3.5" />{t('canvas:library.trashCount', { count: trash })}
    </button>}
    {(catalog.error || error) && <div role="alert" className="flex items-center gap-1 p-1 text-xs text-destructive">
      {catalog.error ? canvasLibraryError(catalog.error) : error}
      <button type="button" className="canvas-library-action" onClick={() => { setError(undefined); catalog.retry() }}>
        {t('canvas:library.retry')}
      </button>
    </div>}
  </div>
}
