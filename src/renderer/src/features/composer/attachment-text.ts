import type { ReferenceSpan, WorkbenchReference } from '@shared/workbench-reference'

type TextSegment = { type: 'text'; text: string }
type FileSegment = {
  type: 'file'
  attachment: {
    path: string
    kind?: string
    reference?: WorkbenchReference
    line?: number
    endLine?: number
    name?: string
  }
}
type ClipboardImageSegment = { type: 'clipboard-image'; path: string; name: string }
type Segment = TextSegment | FileSegment | ClipboardImageSegment

export const CLIPBOARD_IMAGE_PAYLOAD = '[image file]'

function isClipboardTempPath(path: string): boolean {
  const base = path.split(/[\\/]/).pop() || ''
  return base.startsWith('pi-clipboard-')
}

function fileReference(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (!/\s/.test(normalized)) return `@${normalized}`
  return `@"${normalized.replace(/(["\\])/g, '\\$1')}"`
}

export function segmentsToPromptPayload(segments: Segment[], references?: ReferenceSpan[]): string {
  let out = ''
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg.type === 'text') {
      out += seg.text
      continue
    }
    if (out && !/\s$/.test(out)) out += ' '
    if (seg.type === 'file') {
      const att = seg.attachment
      if (att.reference) {
        const { text, format, source } = att.reference
        const start = out.length
        out += text
        if (format !== 'text') out += (text ? '\n' : '') + att.path
        references?.push({ start, end: out.length, name: att.name || '', format, source })
        out += '\n'
      } else if (att.kind === 'line-ref' && att.line != null) {
        const linePart =
          att.endLine != null && att.endLine !== att.line
            ? `${att.line}-${att.endLine}`
            : String(att.line)
        out += `@${att.path}:${linePart}`
      } else {
        out += isClipboardTempPath(att.path) ? att.path : fileReference(att.path)
      }
    } else {
      out += seg.path
    }
    const next = segments[i + 1]
    if (next?.type === 'text' && next.text && !out.endsWith('\n') && !/^\s/.test(next.text)) out += ' '
  }
  const payload = out.trim()
  if (references?.length) {
    const leading = out.length - out.trimStart().length
    for (const span of references) {
      span.start = Math.max(0, span.start - leading)
      span.end = Math.min(payload.length, span.end - leading)
    }
  }
  return payload
}
