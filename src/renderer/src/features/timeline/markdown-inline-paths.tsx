import { memo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { localFilePathFromHref, openReviewGitForPath } from '@renderer/lib/open-workspace-path'
import { useUIStore } from '@renderer/stores/ui-store'
import { ABSOLUTE_FILE_RE, openTimelineFile } from './open-timeline-file'
import { PROSE_ABSOLUTE_PATH_RE } from './file-kind'
import { FilePathLink } from './markdown-file-path'

const PATH_RE =
  /(?:^|[\s(])(@?)([\w@./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|css|scss|html|vue|py|go|rs|java|kt|swift|yml|yaml|toml|xml|sql|sh|ps1|txt|lock))(:\d+(?::\d+)?)?(?=[):,;.\s，。；]|$)/gi

function looksLikePath(segment: string): boolean {
  if (!segment || segment.length < 3) return false
  if (/^https?:\/\//i.test(segment)) return false
  if (segment.includes('@') && !segment.startsWith('@renderer') && !segment.startsWith('@shared')) return false
  return segment.includes('/') || /\.[a-z0-9]{1,6}$/i.test(segment)
}

// Text documents in prose follow the same base directory as explicit Markdown links.
// Keep raw attachments and script paths subject to the existing parent-segment check.
function proseFilePath(path: string, baseDirectory?: string): string {
  if (path.startsWith('/') || !/\.(?:mdx?|txt)$/i.test(path)) return path
  const root = useUIStore.getState().currentWorkspace
  if (!root || !ABSOLUTE_FILE_RE.test(baseDirectory ?? root)) return path
  return localFilePathFromHref(path, baseDirectory ?? root) ?? path
}

type PathTextProps = { text: string; baseDirectory?: string }

/** Absolute Windows paths in prose become file links; the text between them goes through the relative-path pass. */
export const MarkdownPathText = memo(function MarkdownPathText({ text, baseDirectory }: PathTextProps) {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(new RegExp(PROSE_ABSOLUTE_PATH_RE.source, PROSE_ABSOLUTE_PATH_RE.flags))) {
    const start = match.index ?? 0
    if (start > last) parts.push(<RelativePathText key={`t${last}`} baseDirectory={baseDirectory} text={text.slice(last, start)} />)
    parts.push(<FilePathLink key={`p${start}`} path={match[0]} />)
    last = start + match[0].length
  }
  if (last === 0) return <RelativePathText baseDirectory={baseDirectory} text={text} />
  if (last < text.length) parts.push(<RelativePathText key={`t${last}`} baseDirectory={baseDirectory} text={text.slice(last)} />)
  return <>{parts}</>
})

const RelativePathText = memo(function RelativePathText({ text, baseDirectory }: PathTextProps) {
  const { t } = useTranslation()
  const parts: ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  const re = new RegExp(PATH_RE.source, PATH_RE.flags)
  while ((m = re.exec(text)) !== null) {
    const [, at, path, suffix = ''] = m
    const start = re.lastIndex - at.length - path.length - suffix.length
    if (start > last) parts.push(text.slice(last, start))
    const full = `${at}${path}${suffix}`
    if (looksLikePath(path)) {
      parts.push(
        <button
          key={`${start}-${path}`}
          type="button"
          className="mx-0.5 inline rounded px-0.5 font-mono text-[12px] text-primary hover:underline"
          onClick={(e) => {
            e.preventDefault()
            if (e.shiftKey) openReviewGitForPath(path)
            else void openTimelineFile(proseFilePath(path, baseDirectory), suffix ? Number(suffix.split(':')[1]) : undefined)
          }}
          title={t('timeline:openPathHint')}
        >
          {full}
        </button>,
      )
    } else {
      parts.push(full)
    }
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
})

export function enrichPlainTextWithPaths(text: string): ReactNode {
  const probe = new RegExp(PATH_RE.source, PATH_RE.flags)
  if (!probe.test(text) && !new RegExp(PROSE_ABSOLUTE_PATH_RE.source).test(text)) return text
  return <MarkdownPathText text={text} />
}