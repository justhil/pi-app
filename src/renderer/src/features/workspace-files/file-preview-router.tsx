import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { WORKSPACE_TEXT_MAX_BYTES } from '@shared/workspace-preview'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import { guessLangFromPath } from '@renderer/lib/shiki-highlighter'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { OverlayScrollHost2D } from '@renderer/components/ui/overlay-scrollbar'
import { joinWorkspacePath } from './path-utils'
import { resolveFilePreviewMode } from './file-preview-mode'
import { PREVIEW_MD_MAX_CHARS, PREVIEW_MD_MAX_LINES, PREVIEW_READ_MAX_BYTES } from './file-preview-limits'
import { FileSourcePreview } from './file-source-preview'
import { ImageLightbox } from '@renderer/components/ui/image-lightbox'
import { toast } from 'sonner'

function ZoomableFileImage({ src, alt }: { src: string; alt: string }) {
  const [scale, setScale] = useState(1)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => { setScale(1) }, [src])
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      setScale((prev) => Math.min(6, Math.max(0.25, Math.round(prev * factor * 1000) / 1000)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [src])
  return (
    <div ref={boxRef} className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[var(--bg-1)] p-2">
      <img
        src={src}
        alt={alt}
        onClick={() => setLightboxOpen(true)}
        onDoubleClick={() => setScale(1)}
        style={{ transform: `scale(${scale})` }}
        className="max-h-full max-w-full cursor-zoom-in object-contain transition-transform duration-100 select-none"
        draggable={false}
      />
      <ImageLightbox src={lightboxOpen ? src : null} alt={alt} onClose={() => setLightboxOpen(false)} />
    </div>
  )
}

type ReadTextFn = (
  p: string,
  opts?: { maxBytes?: number },
) => Promise<{ ok: boolean; content?: string; error?: string; size?: number; truncated?: boolean }>

function FilePreviewScroll({ children, scrollClassName }: { children: ReactNode; scrollClassName?: string }) {
  return (
    <OverlayScrollHost2D
      className="files-preview-scroll-host min-h-0 min-w-0 flex-1"
      scrollClassName={cn('min-h-full', scrollClassName)}
      showRailOnHostHover
    >
      {children}
    </OverlayScrollHost2D>
  )
}

function PlainTextFill({ content }: { content: string }) {
  return (
    <FilePreviewScroll scrollClassName="px-4 py-3">
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground">
        {content}
      </pre>
    </FilePreviewScroll>
  )
}

// Opaque-origin sandbox: scripts cannot access host APIs; HTTPS preview assets remain available.
const htmlPolicy = "default-src 'none'; script-src 'unsafe-inline' https: data: blob:; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
const escapeScript = "window.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();parent.postMessage('pi-desktop:exit-file-preview','*')}},true)"

export function FilePreviewRouter({
  workspaceRoot,
  relativePath,
  readText,
  fill = false,
  refreshKey = 0,
  sourceLocation,
  onExitExpandedPreview,
}: {
  workspaceRoot: string
  relativePath: string | null
  readText: ReadTextFn
  fill?: boolean
  refreshKey?: number
  sourceLocation?: { line: number } | null
  onExitExpandedPreview?: () => void
}) {
  const { t } = useTranslation('files')
  const [content, setContent] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [fullReadPath, setFullReadPath] = useState<string | null>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const mode = relativePath ? resolveFilePreviewMode(relativePath) : null
  const absPath = relativePath ? joinWorkspacePath(workspaceRoot, relativePath) : ''
  const maxBytes = mode === 'html' || sourceLocation || fullReadPath === absPath ? WORKSPACE_TEXT_MAX_BYTES : PREVIEW_READ_MAX_BYTES
  const htmlDocument = useMemo(() => content == null ? '' :
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${htmlPolicy}"><script>${escapeScript}</script>${content}`, [content])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (frameRef.current && event.source === frameRef.current.contentWindow && event.data === 'pi-desktop:exit-file-preview') {
        onExitExpandedPreview?.()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onExitExpandedPreview])

  useEffect(() => {
    let cancelled = false
    setContent(null)
    setLoadError(null)
    setTruncated(false)
    setImageUrl(null)
    if (!relativePath || !mode || mode === 'pdf' || mode === 'binary' || mode === 'sheet') {
      setLoading(false)
      return
    }
    setLoading(true)
    const load = async () => {
      try {
        if (mode === 'image') {
          const result = await ipcClient.invoke('shell.readImagePreview', { workspaceRoot, path: relativePath })
          if (cancelled) return
          if (result?.ok && result.dataUrl) setImageUrl(result.dataUrl)
          else setLoadError(result?.error || 'preview_failed')
        } else {
          const result = await readText(relativePath, { maxBytes })
          if (cancelled) return
          if (!result.ok) setLoadError(result.error || 'read_failed')
          else {
            setContent(result.content ?? '')
            setTruncated(result.truncated ?? (result.size != null && result.size > maxBytes))
          }
        }
      } catch {
        if (!cancelled) setLoadError('read_failed')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [absPath, workspaceRoot, relativePath, mode, readText, maxBytes, refreshKey])

  const openExternal = () => void ipcClient.invoke('shell.openPath', { path: absPath }).then((result) => {
    if (!result?.ok) toast.error(t('common:sidebar.revealFailed'))
  }).catch(() => toast.error(t('common:sidebar.revealFailed')))
  const isCanvasBoardFile = Boolean(relativePath && relativePath.toLowerCase().endsWith('.canvas.json'))
  const wrap = (node: ReactNode) => (
    <div className={cn('flex min-h-0 min-w-0 flex-col', fill && 'flex-1')}>
      {isCanvasBoardFile ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/45 bg-[var(--bg-1)]/75 px-3 py-1.5 text-[11.5px]">
          <span className="truncate text-foreground-secondary">空间画板文档 (.canvas.json)</span>
          <button
            type="button"
            onClick={() =>
              void import('@renderer/features/canvas/canvas-bridge')
                .then((m) => m.openCanvasBoardFileByPath(absPath, workspaceRoot))
                .then((res) => {
                  if (!res.ok) toast.error(res.error || '打开画板失败')
                })
            }
            className="inline-flex h-6 shrink-0 items-center rounded-md bg-foreground px-2.5 text-[11px] font-medium text-background hover:opacity-90"
          >
            在画布中打开
          </button>
        </div>
      ) : null}
      {truncated && !loading && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 px-3 py-2 text-[11px] text-foreground-secondary">
          <span>{t(maxBytes < WORKSPACE_TEXT_MAX_BYTES ? 'preview.truncated' : 'preview.previewLimit')}</span>
          {maxBytes < WORKSPACE_TEXT_MAX_BYTES && (
            <button type="button" className="text-accent hover:underline" onClick={() => setFullReadPath(absPath)}>{t('preview.tryExpandRead')}</button>
          )}
          <button type="button" className="text-accent hover:underline" onClick={openExternal}>{t('preview.openInSystem')}</button>
        </div>
      )}
      {node}
    </div>
  )

  if (!relativePath) return wrap(<p className="px-3 py-8 text-center text-[12px] text-foreground-secondary/80">{t('preview.pickFile')}</p>)
  if (loading) return wrap(<p className="px-3 py-6 text-[12px] text-foreground-secondary/80">{t('preview.loading')}</p>)
  if (loadError) {
    const key = loadError === 'too_large' ? 'tooLarge' : loadError === 'binary' ? 'binary' : loadError === 'not_found' ? 'deleted' : 'error'
    return wrap(<div className="space-y-2 px-3 py-6 text-[12px] text-foreground-secondary"><p>{t(`preview.${key}`)}</p><button type="button" className="text-accent hover:underline" onClick={openExternal}>{t('preview.openInSystem')}</button></div>)
  }
  if (mode === 'image') return wrap(imageUrl ? <ZoomableFileImage src={imageUrl} alt={relativePath} /> : null)
  if (mode === 'pdf' || mode === 'binary' || mode === 'sheet') return wrap(<div className="space-y-2 px-3 py-6 text-[12px] text-foreground-secondary"><p>{t(mode === 'pdf' ? 'preview.pdf' : 'preview.binary')}</p><button type="button" className="text-accent hover:underline" onClick={openExternal}>{t('preview.openInSystem')}</button></div>)
  if (content == null) return wrap(null)
  if (sourceLocation) return wrap(<FileSourcePreview code={content} lang={guessLangFromPath(relativePath)} path={relativePath} fill={fill} sourceLocation={sourceLocation} />)
  if (mode === 'html' && !truncated) return wrap(<iframe ref={frameRef} title="html-preview" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={htmlDocument} className="min-h-0 w-full flex-1 border-0 bg-[var(--bg-base)]" />)
  if (mode === 'markdown' && !truncated && content.length <= PREVIEW_MD_MAX_CHARS && content.split('\n').length <= PREVIEW_MD_MAX_LINES) return wrap(<FilePreviewScroll scrollClassName="px-4 py-3"><MarkdownView baseDirectory={joinWorkspacePath(workspaceRoot, relativePath.split('/').slice(0, -1).join('/'))}>{content}</MarkdownView></FilePreviewScroll>)
  if (mode === 'code') return wrap(<FileSourcePreview code={content} lang={guessLangFromPath(relativePath)} path={relativePath} fill={fill} />)
  return wrap(<PlainTextFill content={content} />)
}
