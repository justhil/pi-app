import { File, FileArchive, FileCode, FileImage, FileJson, FileSpreadsheet, FileText } from '@renderer/components/icons'

/**
 * Local file references in an answer — `D:\作业\报告.docx` in backticks, or written in the prose —
 * become file links (icon + file name, full path on hover) with the usual open / reveal / copy menu.
 * This module only classifies paths; `markdown-file-path.tsx` renders them.
 */

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'heic'])
const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonl', 'css', 'scss', 'less', 'html', 'vue', 'svelte', 'py', 'go',
  'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sol', 'sh', 'ps1', 'bat', 'cmd', 'sql',
  'yml', 'yaml', 'toml', 'xml', 'ini', 'lock', 'gradle', 'r', 'lua', 'dart', 'ipynb',
])
const TEXT_EXT = new Set(['md', 'mdx', 'txt', 'log', 'csv', 'tsv', 'tex', 'rst'])
/** Opened with the system's default app: the in-app Files panel cannot show these. */
const DOCUMENT_EXT = new Set([
  'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'pdf', 'odt', 'ods', 'odp', 'rtf', 'epub', 'zip', '7z', 'rar', 'tar',
  'gz', 'mp3', 'wav', 'flac', 'm4a', 'mp4', 'mov', 'mkv', 'avi', 'webm', 'exe', 'msi', 'apk', 'psd',
])
const SHEET_EXT = new Set(['xls', 'xlsx', 'ods', 'csv', 'tsv'])
const ARCHIVE_EXT = new Set(['zip', '7z', 'rar', 'tar', 'gz'])
/** A bare file name (no folder) only counts as a path with one of these extensions. */
const BARE_NAME_EXT = new Set([...CODE_EXT, ...TEXT_EXT, ...DOCUMENT_EXT, ...IMAGE_EXT])

export function fileExtension(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Files the in-app Files panel cannot show (Office, PDF, media, archives); clicking one opens the default app. */
export function opensWithDefaultApp(path: string): boolean {
  const ext = fileExtension(path.replace(/:\d+(?::\d+)?$/, ''))
  // Images stay in the Files panel, which previews them.
  return DOCUMENT_EXT.has(ext)
}

// `~/…` is left out: nothing here can expand the home folder, so such a link could not open.
const ABSOLUTE_RE = /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/]|\/(?:Users|home|mnt|tmp|var|opt|Volumes|private|root|srv|data)\/)/
// An extension starts with a letter (`report.docx`), so `3/2.5` or `v1.2` are not file names.
const EXTENSION_RE = /\.[a-zA-Z][a-zA-Z0-9]{0,7}$/
/** Library names and member calls that look like `name.ext`: `Node.js`, `console.log`, `mutex.lock`. */
const NOT_A_FILE_NAME_RE = /^(?:node|vue|react|next|nuxt|three|chart|d3|express|angular|ember|backbone|p5|nest|solid|alpine|moment|day|anime|socket|ext|deno|bun|knockout|handlebars|underscore|lodash)\.js$|\.(?:log|lock)$/i
/** `example.com/a.pdf`: a web address without its scheme, not a folder. */
const HOST_PREFIX_RE = /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|cn|ai|app|co|me|so|sh|gg|xyz|info|edu|gov)[/\\]/i
const LINE_SUFFIX_RE = /:\d+(?::\d+)?$/
// Characters that never appear in a path a model writes out (shell syntax, quotes, URLs).
const NOT_A_PATH_RE = /[\n\r\t<>"|*?`]|:\/\//

export function isAbsoluteLocalPath(path: string): boolean {
  return ABSOLUTE_RE.test(path) || /^\/[^/]/.test(path)
}

/**
 * Whether an inline-code span is a local file path. Absolute paths (`D:\…`, `\\server\…`, `~/…`,
 * `/home/…`) may contain spaces; relative ones need a folder separator or a known file extension,
 * and no spaces, so code like `a / b` or `sp.integrate(f)` is left alone. A trailing `:line[:col]`
 * is kept: the link resolver understands it.
 */
export function detectLocalFilePath(text: string): string | null {
  const value = text.trim()
  if (value.length < 3 || value.length > 400 || NOT_A_PATH_RE.test(value)) return null
  const bare = value.replace(LINE_SUFFIX_RE, '')
  if (ABSOLUTE_RE.test(bare)) return /[\\/]$/.test(bare) ? null : value
  if (/\s|[(){}[\]=;,$%^&!+'#~]/.test(bare) || bare.startsWith('-') || bare.startsWith('@')) return null
  // `/api/users.json` is a URL route, not a file; real absolute paths matched ABSOLUTE_RE above.
  if (bare.startsWith('/') || HOST_PREFIX_RE.test(bare)) return null
  if (!EXTENSION_RE.test(bare)) return null
  // Non-ASCII letters (CJK file names) are fine; only the ASCII punctuation set is restricted.
  const ascii = bare.replace(/[^\x00-\x7f]/g, 'x')
  if (/[/\\]/.test(bare)) return /^[\w./\\-]+$/.test(ascii) && !/(^|[/\\])\.\.?$/.test(bare) ? value : null
  return BARE_NAME_EXT.has(fileExtension(bare)) && /^[\w.-]+$/.test(ascii) && !NOT_A_FILE_NAME_RE.test(bare) ? value : null
}

/**
 * Absolute Windows paths written in plain prose. The path may hold CJK text and spaces between
 * folders, but stops at CJK punctuation and must end in `.ext`, so "保存到 D:\作业\报告.docx（4.8 MB）"
 * yields just the path.
 */
export const PROSE_ABSOLUTE_PATH_RE =
  /[a-zA-Z]:\\(?:[^\\/:*?"<>|\r\n，。；：、（）！？「」『』【】]+\\)*[^\\/:*?"<>|\r\n，。；：、（）！？「」『』【】\s]+\.[a-zA-Z0-9]{1,8}(?![a-zA-Z0-9])/g

/** Leading icon for a file link, by file type. */
export function FileLinkIcon({ path }: { path: string }) {
  const ext = fileExtension(path.replace(LINE_SUFFIX_RE, ''))
  const Icon = IMAGE_EXT.has(ext)
    ? FileImage
    : SHEET_EXT.has(ext)
      ? FileSpreadsheet
      : ARCHIVE_EXT.has(ext)
        ? FileArchive
        : ext === 'json' || ext === 'jsonl'
          ? FileJson
          : CODE_EXT.has(ext)
            ? FileCode
            : TEXT_EXT.has(ext) || DOCUMENT_EXT.has(ext)
              ? FileText
              : File
  return (
    <Icon
      data-pi-slot="file-link-icon"
      aria-hidden
      className="mr-[3px] inline-block h-[1.05em] w-[1.05em] shrink-0 align-[-0.17em] opacity-80"
    />
  )
}
