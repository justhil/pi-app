import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { isAbsoluteLocalPath } from './file-kind'
import { MarkdownLink } from './markdown-link'

/** A detected path rendered as a file link: the file name for an absolute path, the path as written otherwise. */
export function FilePathLink({ path, baseDirectory, className }: { path: string; baseDirectory?: string; className?: string }) {
  const { t } = useTranslation()
  const bare = path.replace(/:\d+(?::\d+)?$/, '')
  const label = isAbsoluteLocalPath(bare) ? bare.split(/[/\\]/).pop() || bare : bare
  return (
    <MarkdownLink
      href={path}
      baseDirectory={baseDirectory}
      data-pi-slot="timeline-file-link"
      aria-label={t('timeline:link.fileLabel', { name: label })}
      className={cn('text-primary hover:underline', className)}
    >
      {label}
    </MarkdownLink>
  )
}
