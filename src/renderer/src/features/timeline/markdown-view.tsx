// Markdown renderer for assistant messages (参考桌面客户端-inspired).
// react-markdown + remark-gfm + remark-math/rehype-katex + 自定义 code/img/table 组件。
import { createContext, memo, useContext, useMemo, useRef, useEffect, useState, type ComponentPropsWithoutRef } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkMath from 'remark-math'
import type { Pluggable } from 'unified'
import { cn } from '@renderer/lib/utils'
import { sanitizeHtml } from '@renderer/lib/sanitize'
import { highlightCodeToHtml } from '@renderer/lib/shiki-highlighter'
import { useCodeHighlightRevision } from '@renderer/lib/theme/use-code-highlight-revision'
import { preprocessMarkdownMath } from '@renderer/features/timeline/markdown-math-preprocess'
import { splitOpenUIFence } from '@renderer/features/timeline/markdown-stream-split'
import {
  advanceMarkdownBlocks,
  EMPTY_MARKDOWN_BLOCK_CACHE,
  type MarkdownBlockCache,
} from '@renderer/features/timeline/markdown-blocks'
import { MarkdownPathText } from '@renderer/features/timeline/markdown-inline-paths'
import { MarkdownLink } from '@renderer/features/timeline/markdown-link'
import { TimelineImage } from './timeline-image'
import { FilePathLink } from '@renderer/features/timeline/markdown-file-path'
import { detectLocalFilePath } from '@renderer/features/timeline/file-kind'
import { mayContainMath, useKatexRuntime } from '@renderer/features/timeline/markdown-katex-runtime'
import { MermaidBlock } from '@renderer/features/timeline/mermaid-block'
import { Check, ChevronDown, Copy } from '@renderer/components/icons'
import { uiBlockLanguageFromClassName } from '@renderer/features/ui-blocks/protocol'
import { UIBlockHost } from '@renderer/features/ui-blocks/host'
import { localFilePathFromHref } from '@renderer/lib/open-workspace-path'
import { anchorViewportBeforeCollapse } from './collapse-scroll-anchor'

export const CODE_FOLD_THRESHOLD_LINES = 24
export const CODE_PREVIEW_LINES = 14

const markdownUrlTransform: UrlTransform = (url, key) =>
  (key === 'href' || key === 'src') && localFilePathFromHref(url) ? url : defaultUrlTransform(url)

/** `<pre>` whose code child renders its own block chrome (CodeBlock, pi-ui, mermaid, math). */
function isSelfRenderingPre(node: ExtraProps['node']): boolean {
  const code = node?.children?.find((child) => child.type === 'element')
  return !!code && code.type === 'element' && code.tagName === 'code'
}

/**
 * Shared IntersectionObserver so prepending dozens of historical code blocks offscreen does not
 * fire 20+ concurrent Shiki highlighting tasks on the same frame. Highlights lazily within 450px
 * of the viewport (falls back to immediate in environments without IntersectionObserver).
 */
let sharedCodeObserver: IntersectionObserver | null = null
const codeObserverCallbacks = new WeakMap<Element, () => void>()

function observeCodeBlockNearViewport(el: Element, onNear: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onNear()
    return () => {}
  }
  if (!sharedCodeObserver) {
    sharedCodeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const cb = codeObserverCallbacks.get(entry.target)
          codeObserverCallbacks.delete(entry.target)
          sharedCodeObserver?.unobserve(entry.target)
          cb?.()
        }
      },
      { rootMargin: '450px 0px' },
    )
  }
  codeObserverCallbacks.set(el, onNear)
  sharedCodeObserver.observe(el)
  return () => {
    codeObserverCallbacks.delete(el)
    sharedCodeObserver?.unobserve(el)
  }
}

function CodeBlock({
  className,
  children,
  streaming,
}: {
  className?: string
  children?: React.ReactNode
  streaming?: boolean
}) {
  const { t } = useTranslation()
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null)
  const [copied, setCopied] = useState(false)
  const [html, setHtml] = useState<string | null>(null)
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined')
  const lang = /language-([\w-]+)/.exec(className || '')?.[1] || ''
  const code = String(children ?? '').replace(/\n$/, '')
  const lines = useMemo(() => code.split('\n'), [code])
  const lineCount = lines.length
  const needsFold = !streaming && lineCount > CODE_FOLD_THRESHOLD_LINES
  const expanded = userExpanded ?? !needsFold
  const isCollapsed = needsFold && !expanded
  const isExpandedFoldable = needsFold && expanded
  const visibleCode = isCollapsed
    ? lines.slice(0, CODE_FOLD_THRESHOLD_LINES).join('\n')
    : code
  const themeRev = useCodeHighlightRevision()

  useEffect(() => {
    if (nearViewport || streaming || !lang || !code) return
    const node = surfaceRef.current
    if (!node) return
    return observeCodeBlockNearViewport(node, () => setNearViewport(true))
  }, [nearViewport, streaming, lang, code])

  useEffect(() => {
    if (streaming || !lang || !visibleCode || !nearViewport) {
      setHtml(null)
      return
    }
    let cancelled = false
    void highlightCodeToHtml(visibleCode, lang).then((res) => {
      if (!cancelled) setHtml(res ? sanitizeHtml(res) : null)
    })
    return () => {
      cancelled = true
    }
  }, [visibleCode, lang, streaming, themeRev, nearViewport])

  const copy = () => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  const handleCollapse = () => {
    anchorViewportBeforeCollapse(surfaceRef.current)
    setUserExpanded(false)
  }

  return (
    <div
      ref={surfaceRef}
      data-pi-slot="timeline-code-block"
      className={cn(
        'code-surface group relative my-2.5 rounded-lg border border-border/55 transition-colors',
        !isExpandedFoldable && 'overflow-hidden',
      )}
    >
      <div
        className={cn(
          'code-surface-bar flex items-center justify-between gap-2 border-b border-border/35 px-3 py-1',
          isExpandedFoldable && 'code-surface-bar--sticky sticky top-0 z-10 rounded-t-[7px] backdrop-blur-sm',
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] tracking-wide text-foreground-secondary/65">
          <span className="uppercase">{lang || t('timeline:code')}</span>
          {lineCount > 1 && (
            <span className="text-foreground-secondary/45">
              · {t('timeline:previews.lines', { count: lineCount })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {isExpandedFoldable && (
            <button
              type="button"
              onClick={handleCollapse}
              className="flex h-5 items-center gap-1 rounded px-1.5 text-[11px] text-foreground-secondary/75 transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
            >
              <ChevronDown className="h-3 w-3 rotate-180" />
              <span>{t('timeline:collapse')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={copy}
            aria-label={copied ? t('timeline:copied') : t('timeline:copy')}
            title={copied ? t('timeline:copied') : t('timeline:copy')}
            className={cn(
              'flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/60 transition-opacity hover:bg-[var(--bg-hover)] hover:text-foreground focus-visible:opacity-100',
              isExpandedFoldable ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
            )}
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          </button>
        </div>
      </div>
      <div className={cn('relative', isExpandedFoldable && 'overflow-hidden rounded-b-[7px]')}>
        {html != null && !streaming ? (
          <div
            className={cn(
              'native-code-shiki px-3 py-2.5 text-[12.5px] leading-[1.55] font-mono [&_pre]:m-0 [&_pre]:bg-transparent [&_pre]:overflow-x-auto [&_code]:text-[12.5px]',
              isCollapsed ? 'code-surface-fade-mask max-h-[19.25rem] overflow-hidden' : 'overflow-x-auto overflow-y-visible',
            )}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <pre
            className={cn(
              'px-3 py-2.5 text-[12.5px] leading-[1.55] font-mono',
              isCollapsed ? 'code-surface-fade-mask max-h-[19.25rem] overflow-hidden' : 'overflow-x-auto overflow-y-visible',
            )}
            style={{ margin: 0, color: 'var(--text-primary)' }}
          >
            <code>{code}</code>
          </pre>
        )}
      </div>
      {needsFold && (
        <button
          type="button"
          onClick={() => (expanded ? handleCollapse() : setUserExpanded(true))}
          aria-expanded={expanded}
          aria-label={expanded ? t('timeline:collapse') : t('timeline:expand', { count: lineCount })}
          className={cn(
            'code-surface-fold-btn flex w-full items-center justify-center gap-1.5 border-t border-border/35 py-1.5 text-[11.5px] font-medium text-foreground-secondary/80 transition-colors hover:text-foreground',
            isExpandedFoldable && 'rounded-b-[7px]',
          )}
        >
          <ChevronDown className={cn('h-3 w-3 transition-transform', expanded && 'rotate-180')} />
          <span>{expanded ? t('timeline:collapse') : t('timeline:expand', { count: lineCount })}</span>
        </button>
      )}
    </div>
  )
}

/** Math syntax is only parsed once KaTeX is loaded (see markdown-katex-runtime.ts). */
const NO_MATH_REMARK_PLUGINS: Pluggable[] = [remarkGfm, remarkBreaks]
const MATH_REMARK_PLUGINS: Pluggable[] = [...NO_MATH_REMARK_PLUGINS, [remarkMath, { singleDollarTextMath: true }]]
const NO_REHYPE_PLUGINS: Pluggable[] = []

/** KaTeX loads on demand; until then math stays as source and no math plugins run. */
function useMarkdownPlugins(source: string): { remarkPlugins: Pluggable[]; rehypePlugins: Pluggable[] } {
  const katex = useKatexRuntime(mayContainMath(source))
  return katex
    ? { remarkPlugins: MATH_REMARK_PLUGINS, rehypePlugins: katex.rehypePlugins }
    : { remarkPlugins: NO_MATH_REMARK_PLUGINS, rehypePlugins: NO_REHYPE_PLUGINS }
}

type MarkdownRenderEnv = {
  streaming: boolean
  baseDirectory?: string
}

const MarkdownRenderContext = createContext<MarkdownRenderEnv>({ streaming: false })
/** True inside a Markdown link's text, where a file link would nest one link in another. */
const InsideLinkContext = createContext(false)

function MarkdownCode({ className: cn2, children: ch, ...rest }: ComponentPropsWithoutRef<'code'>) {
  const { streaming, baseDirectory } = useContext(MarkdownRenderContext)
  const insideLink = useContext(InsideLinkContext)
  const lang = /language-([\w-]+)/.exec(cn2 || '')?.[1]?.toLowerCase() || ''
  const rawText = String(ch ?? '')
  const raw = rawText.replace(/\n$/, '')
  const isInline = !cn2 && !rawText.includes('\n')
  // Subscribes only: the block that holds this fence already asked for KaTeX (its source contains the fence).
  const katex = useKatexRuntime(false)
  // Before KaTeX has loaded a math fence shows as a plain code block.
  if (katex && (lang === 'math' || lang === 'latex' || lang === 'tex')) {
    return <katex.FencedMathBlock code={raw} />
  }
  if (uiBlockLanguageFromClassName(cn2)) {
    return <UIBlockHost raw={raw} streaming={streaming} />
  }
  if (lang === 'mermaid') {
    return <MermaidBlock code={raw} streaming={streaming} />
  }
  if (isInline) {
    // `D:\作业\报告.docx` in backticks is a file reference: show it as a file link, not code.
    const localPath = insideLink ? null : detectLocalFilePath(raw)
    if (localPath) return <FilePathLink path={localPath} baseDirectory={baseDirectory} />
    return <code {...rest}>{ch}</code>
  }
  return (
    <CodeBlock className={cn2} streaming={streaming}>
      {ch}
    </CodeBlock>
  )
}

function MarkdownAnchor({ children: ch, node: _node, ...rest }: ComponentPropsWithoutRef<'a'> & ExtraProps) {
  const { baseDirectory } = useContext(MarkdownRenderContext)
  return (
    <MarkdownLink {...rest} baseDirectory={baseDirectory} target="_blank" rel="noreferrer" className="text-primary hover:underline">
      <InsideLinkContext.Provider value>{ch}</InsideLinkContext.Provider>
    </MarkdownLink>
  )
}

function MarkdownImage({ src, alt }: ComponentPropsWithoutRef<'img'>) {
  const { baseDirectory } = useContext(MarkdownRenderContext)
  const insideLink = useContext(InsideLinkContext)
  return <TimelineImage src={src} alt={alt} baseDirectory={baseDirectory} insideLink={insideLink} />
}

function MarkdownParagraph({ children }: ComponentPropsWithoutRef<'p'>) {
  const { baseDirectory } = useContext(MarkdownRenderContext)
  return <p>{typeof children === 'string' ? <MarkdownPathText text={children} baseDirectory={baseDirectory} /> : children}</p>
}

/** Module-level stable component map: prevents unmount/remount flash when `streaming` toggles false. */
const MARKDOWN_COMPONENTS: Components = {
  code: MarkdownCode,
  // pi-ui and mermaid blocks render their own chrome; don't wrap them in <pre> (monospace, white-space: pre).
  pre: ({ node, children: ch, ...rest }: ComponentPropsWithoutRef<'pre'> & ExtraProps) =>
    isSelfRenderingPre(node) ? <>{ch}</> : <pre {...rest}>{ch}</pre>,
  a: MarkdownAnchor,
  table: ({ children: ch }: ComponentPropsWithoutRef<'table'>) => (
    // The frame hugs the table (never wider than it), so the header band spans the whole frame.
    <div data-pi-slot="timeline-table" className="my-3 w-fit min-w-[50%] max-w-full overflow-x-auto rounded-lg border border-border/55">
      <table className="w-full border-collapse text-[13px]">{ch}</table>
    </div>
  ),
  th: ({ children: ch }: ComponentPropsWithoutRef<'th'>) => <th>{ch}</th>,
  td: ({ children: ch }: ComponentPropsWithoutRef<'td'>) => <td>{ch}</td>,
  img: MarkdownImage,
  blockquote: ({ children: ch }: ComponentPropsWithoutRef<'blockquote'>) => (
    <blockquote>{ch}</blockquote>
  ),
  ul: ({ children: ch }: ComponentPropsWithoutRef<'ul'>) => <ul className="list-disc">{ch}</ul>,
  ol: ({ children: ch }: ComponentPropsWithoutRef<'ol'>) => <ol className="list-decimal">{ch}</ol>,
  p: MarkdownParagraph,
  hr: () => <hr />,
}

/** One top-level block of a streaming answer; unchanged blocks skip Markdown/KaTeX re-parsing. */
const MarkdownBlock = memo(function MarkdownBlock({
  source,
  streaming = false,
}: {
  source: string
  streaming?: boolean
}) {
  const markdown = useMemo(() => preprocessMarkdownMath(source, { streaming }), [source, streaming])
  const { remarkPlugins, rehypePlugins } = useMarkdownPlugins(source)
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={MARKDOWN_COMPONENTS} urlTransform={markdownUrlTransform}>
      {markdown}
    </ReactMarkdown>
  )
})

/**
 * Incremental top-level Markdown blocks: uses the exact micromark/remark-gfm/remark-math grammar
 * so paragraphs, inline styles, lists, tables, and display math never split mid-structure.
 */
function StreamingMarkdownBlocks({ source, streaming }: { source: string; streaming: boolean }) {
  const cacheRef = useRef<MarkdownBlockCache>(EMPTY_MARKDOWN_BLOCK_CACHE)
  if (cacheRef.current.source !== source) {
    cacheRef.current = advanceMarkdownBlocks(cacheRef.current, source)
  }
  const { blocks } = cacheRef.current
  const lastIndex = blocks.length - 1
  return (
    <>
      {blocks.map((block, index) => (
        <MarkdownBlock
          key={index}
          source={block}
          streaming={streaming && index === lastIndex}
        />
      ))}
    </>
  )
}

const MarkdownView = memo(function MarkdownView({
  children,
  className,
  streaming,
  baseDirectory,
}: {
  children: string
  className?: string
  /** 流式：增量顶层块缓存，不跨句/跨表硬切，结束后原地保持同一棵块树避免卸载闪烁 */
  streaming?: boolean
  /** Relative links in a file preview resolve from that file's directory. */
  baseDirectory?: string
}) {
  const wasStreamingRef = useRef(!!streaming)
  if (streaming) wasStreamingRef.current = true
  const useBlockStreamTree = !!streaming || wasStreamingRef.current

  const renderEnv = useMemo<MarkdownRenderEnv>(
    () => ({ streaming: !!streaming, baseDirectory }),
    [streaming, baseDirectory],
  )

  const markdown = useMemo(
    () => (useBlockStreamTree ? '' : preprocessMarkdownMath(children, { streaming: false })),
    [children, useBlockStreamTree],
  )
  // In the block tree each block asks for KaTeX on its own; only the single-tree path needs it here.
  const { remarkPlugins, rehypePlugins } = useMarkdownPlugins(useBlockStreamTree ? '' : children)

  if (useBlockStreamTree) {
    // An unclosed pi-ui fence bypasses Markdown: its body feeds the block host directly.
    const openUIFence = streaming ? splitOpenUIFence(children) : null
    const markdownSource = openUIFence ? openUIFence.before : children
    return (
      <MarkdownRenderContext.Provider value={renderEnv}>
        <div className={cn('prose-chat', streaming && 'prose-chat-streaming', className)}>
          {markdownSource ? (
            <StreamingMarkdownBlocks source={markdownSource} streaming={!!streaming} />
          ) : null}
          {openUIFence ? <UIBlockHost raw={openUIFence.raw} streaming /> : null}
        </div>
      </MarkdownRenderContext.Provider>
    )
  }

  return (
    <MarkdownRenderContext.Provider value={renderEnv}>
      <div className={cn('prose-chat', className)}>
        <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={MARKDOWN_COMPONENTS} urlTransform={markdownUrlTransform}>
          {markdown}
        </ReactMarkdown>
      </div>
    </MarkdownRenderContext.Provider>
  )
})

export default MarkdownView
