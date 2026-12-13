import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ImageLightbox } from '@renderer/components/ui/image-lightbox'
import { useUIStore } from '@renderer/stores/ui-store'
import { localFilePathFromHref } from '@renderer/lib/open-workspace-path'
import { MarkdownLink } from './markdown-link'
import { useImagePreview } from './use-image-preview'

export function TimelineImage({ src, alt, baseDirectory, insideLink }: {
  src?: string; alt?: string; baseDirectory?: string; insideLink?: boolean
}) {
  const { t } = useTranslation()
  const workspace = useUIStore(s => s.currentWorkspace)
  const path = src && localFilePathFromHref(src, baseDirectory ?? workspace)
  const local = path && !/^[/\\]{2}/.test(path) && /\.(?:jpe?g|png|gif|bmp|webp|svg|ico|avif)$/i.test(path) ? path : null
  const preview = useImagePreview(workspace, local)
  const url = src && /^https?:\/\//i.test(src) ? src : preview
  const [failed, setFailed] = useState<string>()
  const [expanded, setExpanded] = useState<string>()
  const label = alt || local?.split(/[/\\]/).pop() || t('composer:previewImage')
  if (url && failed === url && /^https?:\/\//i.test(url)) {
    const note = <span className="text-xs text-muted-foreground">{label} · {t('common:workbench.remote')}</span>
    return insideLink ? note : <MarkdownLink href={url}>{note}</MarkdownLink>
  }
  if (!url || failed === url) {
    return <span className="text-xs text-muted-foreground" aria-busy={url === undefined}>
      {label} · {url === undefined ? t('common:loading') : t('timeline:toolPreviewUnavailable')}
    </span>
  }
  const image = <img src={url} alt={label} loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setFailed(url)} className="my-2.5 max-w-full rounded-lg border border-border/45" />
  if (insideLink) return image
  return <>
    <button type="button" aria-label={t('composer:previewImage')} className="block max-w-full cursor-zoom-in" onClick={() => setExpanded(url)}>{image}</button>
    {expanded === url && <ImageLightbox src={url} alt={label} onClose={() => setExpanded(undefined)} />}
  </>
}
