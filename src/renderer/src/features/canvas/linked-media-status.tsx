import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { X } from '@renderer/components/icons'
import type { CanvasBoardNode } from '@shared/canvas-types'
import { useCanvasMediaUrl } from './media-playback'

const message = {
  missing: 'linkMissing', changed: 'linkChanged', unverified: 'linkUnverified',
}

interface LinkProps {
  state: NonNullable<CanvasBoardNode['linkedState']>
  filePath?: string
  compareFilePath?: string
  trustScope?: CanvasBoardNode['trustScope']
}

function externalFile(path?: string): path is string {
  return Boolean(path && !/^(?:[a-z][a-z\d+.-]+:|[/\\]{2})/i.test(path.trim()))
}

/** The current bytes are only read by request, with the original access scope.
 * Never use them as the background for archived annotations or a quotation. */
function CurrentMedia({ filePath, trustScope, close }: Pick<LinkProps, 'trustScope'> & { filePath: string; close(): void }) {
  const { t } = useTranslation()
  const heading = useId()
  const hint = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const [actual, setActual] = useState(false)
  const [versionTag] = useState(Date.now)
  const media = useCanvasMediaUrl({ filePath, trustScope, versionTag })
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const onError = () => setFailed(true)
  return createPortal(
    <dialog ref={ref} aria-labelledby={heading} aria-describedby={hint} data-canvas-current-media=""
      data-browser-overlay="" data-no-pan="true" data-canvas-status-overlay="true"
      onCancel={event => { event.preventDefault(); close() }}
      onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
      className="electron-no-drag m-auto w-[min(820px,94vw)] overflow-hidden rounded-lg border border-border bg-popover p-0 text-popover-foreground shadow-xl backdrop:bg-black/40">
      <div className="flex max-h-[90vh] flex-col">
        <header className="flex items-center gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id={heading} className="truncate text-sm font-medium">{media.fileName || t('canvas:library.currentFile')}</h2>
            <p id={hint} className="mt-1 text-xs text-foreground-secondary">{t('canvas:library.detachedPreview')}</p>
          </div>
          <button type="button" onClick={close} className="canvas-library-action shrink-0"
            aria-label={t('canvas:board.closePreview')}><X className="size-4" /></button>
        </header>
        <div className="min-h-24 overflow-auto overscroll-contain bg-background text-center text-xs">
          {media.loading ? <div role="status" className="p-8">{t('canvas:media.loading')}</div>
            : failed || !media.url || media.error ? <div role="alert" className="p-8">
              {t('canvas:library.linkMissing')}
              <button type="button" className="canvas-library-action ml-2" onClick={() => {
                setFailed(false)
                media.reload()
              }}>{t('canvas:media.retry')}</button>
            </div>
              : media.mediaKind === 'audio' ? <audio className="mx-auto my-8 w-4/5" controls src={media.url} onError={onError} />
                : media.mediaKind === 'video' ? <video className="mx-auto max-h-[68vh] max-w-full" controls src={media.url} onError={onError} />
                  : <button type="button" className="mx-auto block" aria-pressed={actual} onClick={() => setActual(!actual)}
                    aria-label={actual ? t('canvas:viewport.fit') : t('canvas:viewport.reset100')}>
                    <img draggable={false} alt={media.fileName} src={media.url} onError={onError}
                      className={actual ? 'max-w-none cursor-zoom-out' : 'max-h-[68vh] max-w-full cursor-zoom-in object-contain'} />
                  </button>}
        </div>
      </div>
    </dialog>, document.body,
  )
}

export function LinkedMediaStatus({ state, filePath, compareFilePath, trustScope }: LinkProps) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<string>()
  const paths = state === 'missing' ? [] : [filePath, compareFilePath].filter(externalFile)
  return <div className="grid h-full place-items-center overflow-auto px-3 text-center text-xs text-foreground-secondary"
    data-canvas-link-status={state}>
    <div>
      <p role="status">{t('canvas:library.' + message[state])}</p>
      {paths.map((path, index) => <button key={index} type="button" data-no-pan="true" data-canvas-status-overlay="true"
        onPointerDown={event => event.stopPropagation()} onClick={() => setPreview(path)}
        className="mt-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-foreground hover:bg-[var(--bg-hover)]">
        {t('canvas:library.currentFile')}{paths.length > 1 && ' ' + (index + 1)}
      </button>)}
      {preview && paths.includes(preview) &&
        <CurrentMedia filePath={preview} trustScope={trustScope} close={() => setPreview(undefined)} />}
    </div>
  </div>
}
