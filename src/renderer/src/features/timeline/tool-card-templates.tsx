// Tool card template renderers (兼容层 v2).
// 通用模板，由 adapter.toolCard.template 声明调用：media/list/tree/kv/default。
// 不含任何插件名分支；所有结构化字段抽取走 adapter.toolCard.fields 或通用 details 扫描。
import { useEffect, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import i18n from '@renderer/lib/i18n'
import { sanitizeHtml } from '@renderer/lib/sanitize'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { syntaxHighlight } from '@renderer/lib/syntax-highlight'
import { FileText } from '@renderer/components/icons'
import { openTimelineFile as open, revealTimelineFile as reveal } from './open-timeline-file'
import { MarkdownLink } from './markdown-link'
import { useImagePreview } from './use-image-preview'
import { renderNativeToolPreview } from './tool-previews'
import { TreeToolCard } from './tree-tool-card'
import { applyToolCardFields } from '@extension-compat/json-path'
import { resolveToolCardDef } from './tool-card-registry'

export interface ToolItem {
  id?: string
  toolCallId?: string
  toolName?: string
  toolOutput?: string
  toolDetails?: unknown
  toolArgs?: unknown
  toolPhase?: string
  toolStatusLine?: string
  isError?: boolean
}

type ToolCardComponent = ComponentType<{ item: ToolItem; adapterId?: string }>

// ── helpers (shared across templates) ──

interface ToolOutput {
  content?: unknown
  text?: unknown
  images?: unknown
  result?: { images?: unknown }
}

function parseOutput(out: string): ToolOutput | null {
  if (!out) return null
  try { return JSON.parse(out) } catch { return null }
}

function extractText(out: string, parsed = parseOutput(out)): string {
  if (Array.isArray(parsed?.content)) {
    return parsed.content.filter(c => c?.type === 'text').map(c => c.text || '').join('\n')
  }
  return typeof parsed?.text === 'string' ? parsed.text : out
}

interface Asset { path?: string; url?: string; name?: string; label?: string }

// Collect image/file assets from toolDetails + output (generic: file/url/paths/images).
function collectAssets(details: Record<string, unknown> | null | undefined, text: string, parsed: ToolOutput | null): Asset[] {
  const assets: Asset[] = []
  const seen = new Set<string>()
  const push = (a: Asset) => {
    const path = typeof a.path === 'string' ? a.path : undefined
    const url = typeof a.url === 'string' ? a.url : undefined
    const key = path || url
    if (!key || seen.has(key)) return
    seen.add(key)
    const name = typeof a.name === 'string' ? a.name : path?.split(/[/\\]/).pop()
    assets.push({ path, url, name, label: a.label })
  }
  const addImages = (images: unknown) => {
    if (!Array.isArray(images)) return
    for (const img of images) {
      if (img && typeof img === 'object') push({ path: img.path, url: img.url, name: img.name })
    }
  }
  if (typeof details?.file === 'string') push({ path: details.file })
  if (typeof details?.url === 'string') push({ url: details.url, name: 'url' })
  if (Array.isArray(details?.paths)) {
    for (const path of details.paths) if (typeof path === 'string') push({ path })
  }
  addImages(details?.images)
  // analyze_image: extract filename from output text
  const m = text.match(/filename="([^"]+)"/)
  if (m?.[1]) {
    const ws = useUIStore.getState().currentWorkspace
    if (ws) push({ path: `${ws.replace(/\\/g, '/')}/${m[1]}`, name: m[1], label: i18n.t('timeline:toolAnalyzedImage') })
    else push({ name: m[1], label: m[1] })
  }
  addImages(parsed?.images || parsed?.result?.images)
  return assets
}

function InlineImage({ path, workspaceRoot, adapterId }: { path: string; workspaceRoot: string | null; adapterId?: string }) {
  const { t } = useTranslation()
  // Never start image I/O on a previous workspace's preference or before the first read.
  const [enabled, setEnabled] = useState(!adapterId)
  useEffect(() => {
    if (!adapterId) return
    const workspaceId = workspaceRoot ?? ''
    let active = true
    void ipcClient.invoke('adapter.config.get', { adapterId, workspaceId }).then((result) => {
      if (active && result?.view) setEnabled(result.view.showInlinePreview !== false && !result.view.__configFileError)
    }).catch(() => { /* Unreadable preferences: keep file actions, don't auto-load the image. */ })
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId: string; adapterId: string; enabled: boolean }>).detail
      if (detail.workspaceId !== workspaceId || detail.adapterId !== adapterId) return
      active = false
      setEnabled(detail.enabled)
    }
    window.addEventListener('pi-desktop:inline-preview-changed', onSaved)
    return () => {
      active = false
      window.removeEventListener('pi-desktop:inline-preview-changed', onSaved)
    }
  }, [adapterId, workspaceRoot])
  const src = useImagePreview(workspaceRoot, enabled ? path : null)
  if (!enabled) return null
  if (src === null) return <div className="text-[10px] text-muted-foreground/50">{t('timeline:toolPreviewUnavailable')}</div>
  if (!src) return <div className="h-24 animate-pulse rounded-md bg-muted/40" />
  return <img src={src} alt="" className="max-h-48 max-w-full rounded-md border border-border/50 object-contain" />
}

// ── media template (image_gen / image_review / analyze_image / multimodal) ──
const MediaTemplate: ToolCardComponent = ({ item, adapterId }) => {
  const { t } = useTranslation()
  const workspace = useUIStore((s) => s.currentWorkspace)
  const details = item.toolDetails as Record<string, unknown> | null | undefined
  const out = item.toolOutput || ''
  const parsed = parseOutput(out)
  const textSummary = extractText(out, parsed)
  const assets = collectAssets(details, textSummary, parsed)
  const previewPath = assets.find((a) => a.path)?.path

  return (
    <div className="mt-1 space-y-2 rounded-md border border-border/35 p-2">
      {previewPath && <InlineImage key={JSON.stringify([workspace, adapterId])} path={previewPath} workspaceRoot={workspace} adapterId={adapterId} />}
      {assets.length === 0 && !textSummary && (
        <div className="text-[11px] text-muted-foreground/50">—</div>
      )}
      {assets.map((a, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2 text-[11px]">
          {a.label && <span className="text-muted-foreground">{a.label}</span>}
          {a.url && <MarkdownLink href={a.url} className="font-mono text-primary hover:underline">{a.url}</MarkdownLink>}
          {a.path && (
            <>
              <span className="font-mono text-muted-foreground truncate max-w-[240px]" title={a.path}>{a.name || a.path}</span>
              <button type="button" onClick={() => open(a.path!)} className="text-[10px] text-primary hover:underline">{t('timeline:toolOpen')}</button>
              <button type="button" onClick={() => reveal(a.path!)} className="text-[10px] text-muted-foreground hover:text-foreground">{t('timeline:toolRevealFolder')}</button>
            </>
          )}
          {!a.path && !a.url && a.name && <span className="font-mono text-muted-foreground">{a.name}</span>}
        </div>
      ))}
      {textSummary && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/30 p-2 text-[10px] text-muted-foreground" style={{ background: 'color-mix(in srgb, var(--bg-2) 45%, transparent)' }}>
          {textSummary}
        </pre>
      )}
    </div>
  )
}

// Generic tree renderer selected exclusively by adapter.toolCard.template.
const TreeTemplate: ToolCardComponent = ({ item }) => <TreeToolCard item={item} className="mt-1" />

// ── list template (search / docs_search / web_fetch etc.) ──
// Generic: render a list of items (sources/results) + metadata; in-progress status from toolStatusLine.
const ListTemplate: ToolCardComponent = ({ item }) => {
  const { t } = useTranslation()
  const details = item.toolDetails as Record<string, unknown> | null | undefined
  const isRunning = item.toolPhase === 'start' || item.toolPhase === 'update'
  const statusLine = item.toolStatusLine
  const meta: { label: string; value: unknown }[] = []
  if (details?.session_id) meta.push({ label: 'session', value: details.session_id })
  if (details?.sources_count != null) meta.push({ label: t('timeline:toolSources'), value: details.sources_count })
  if (details?.returned_sources_count != null) meta.push({ label: t('timeline:toolReturned'), value: details.returned_sources_count })
  if (details?.profile) meta.push({ label: 'profile', value: details.profile })
  if (details?.mode) meta.push({ label: 'mode', value: details.mode })
  if (details?.model) meta.push({ label: 'model', value: details.model })

  return (
    <div className="mt-1 space-y-2 rounded-md border border-border/35 p-2">
      {isRunning && statusLine ? (
        <div className="text-[11px] text-foreground-secondary/70 animate-tool-live-pulse">
          {statusLine}
        </div>
      ) : null}
      {meta.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
          {meta.map((m, i) => (
            <span key={i} className="rounded-sm px-1.5 py-0.5 font-mono" style={{ background: 'color-mix(in srgb, var(--bg-2) 50%, transparent)' }}>
              <span className="text-muted-foreground/55">{m.label}</span>{' '}
              <span className="text-foreground/70">{String(m.value)}</span>
            </span>
          ))}
        </div>
      )}
      <ToolTextOutput item={item} />
    </div>
  )
}

// ── kv template (ask_user_question structured preview) ──
const KvTemplate: ToolCardComponent = ({ item }) => {
  const cardDef = resolveToolCardDef(item.toolName)
  const mapped = applyToolCardFields(
    { args: item.toolArgs, details: item.toolDetails, output: item.toolOutput },
    cardDef?.fields,
  )
  let parsed: { questions?: unknown; input?: { questions?: unknown } } | null = null
  try {
    parsed = typeof item.toolOutput === 'string' ? JSON.parse(item.toolOutput) : (item.toolOutput as unknown as typeof parsed)
  } catch {
    parsed = null
  }
  const args = item.toolArgs as { questions?: unknown } | undefined
  const questions = mapped.questions ?? parsed?.questions ?? parsed?.input?.questions ?? args?.questions
  if (!Array.isArray(questions) || questions.length === 0) {
    return <ToolTextOutput item={item} />
  }
  return (
    <div className="mt-1 space-y-2 rounded-md border border-border/35 p-2">
      {(questions as Array<{ question?: string; options?: Array<{ label?: string }> }>).map((q, i) => (
        <div key={i}>
          <div className="text-[12px] font-medium">{q.question}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {(q.options || []).map((o) => (
              <span key={o.label} className="rounded-sm border border-border/35 px-1.5 py-0.5 text-[10px] text-foreground-secondary">{o.label}</span>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── default template (syntax-highlighted text + artifact paths) ──
const DefaultTemplate: ToolCardComponent = ({ item }) => {
  const { t } = useTranslation()
  const nativePreview = renderNativeToolPreview(item, { flat: true })
  const details = item.toolDetails as { paths?: string[]; format?: string } | null | undefined
  const detailPaths: string[] = Array.isArray(details?.paths) ? details.paths : []
  const isExportTool = detailPaths.length > 0 && (item.toolName === 'preview_export' || item.toolName === 'studio_export_pdf' || item.toolName === 'studio_export_html')
  const out = item.toolOutput || ''
  const textSummary = extractText(out)

  return (
    <div className="mt-1 space-y-1">
      {nativePreview}
      {isExportTool && detailPaths.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1.5">
          {detailPaths.map((p, i) => {
            const name = p.split(/[\\/]/).pop() || p
            const fmt = details?.format ? String(details.format).toUpperCase() : ''
            return (
              <div key={i} className="flex items-center gap-1 rounded-md border border-border/60 bg-background px-1.5 py-0.5">
                <FileText className="h-3 w-3 text-blue-500" />
                <span className="font-mono text-[10px]">{fmt && <span className="text-muted-foreground/50 mr-1">{fmt}</span>}{name}</span>
                <button onClick={() => open(p)} className="rounded px-1 text-[10px] text-primary hover:underline">{t('timeline:toolOpen')}</button>
                <button onClick={() => reveal(p)} className="rounded px-1 text-[10px] text-muted-foreground hover:text-foreground">{t('timeline:toolRevealFolder')}</button>
              </div>
            )
          })}
        </div>
      )}
      {textSummary && !nativePreview && (
        <div className="overflow-hidden rounded-md border border-border/35" style={{ background: 'color-mix(in srgb, var(--bg-2) 45%, transparent)' }}>
          <div className="overflow-auto p-2 text-[11px] font-mono leading-relaxed max-h-56">
            <pre className="whitespace-pre-wrap break-all text-muted-foreground" dangerouslySetInnerHTML={{ __html: sanitizeHtml(syntaxHighlight(textSummary, item.toolName || '')) }} />
          </div>
        </div>
      )}
    </div>
  )
}

// shared text output renderer (used inside list/kv fallbacks) — truncate with expand
const ToolTextOutput: ToolCardComponent = ({ item }) => {
  const { t } = useTranslation()
  const text = extractText(item.toolOutput || '')
  const [expanded, setExpanded] = useState(false)
  if (!text) return null
  const PREVIEW_CHARS = 2400
  const needsFold = text.length > PREVIEW_CHARS
  const shown = expanded || !needsFold ? text : text.slice(0, PREVIEW_CHARS)
  return (
    <div className="overflow-hidden rounded-md border border-border/30" style={{ background: 'color-mix(in srgb, var(--bg-2) 40%, transparent)' }}>
      <div className={cn('overflow-auto p-2 text-[11px] font-mono leading-relaxed', expanded ? 'max-h-96' : 'max-h-40')}>
        <pre className="whitespace-pre-wrap break-all text-muted-foreground" dangerouslySetInnerHTML={{ __html: sanitizeHtml(syntaxHighlight(shown, item.toolName || '')) }} />
      </div>
      {needsFold && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full border-t border-border/30 py-1 text-center text-[10px] text-foreground-secondary hover:text-foreground"
        >
          {expanded
            ? t('timeline:toolOutputCollapse')
            : t('timeline:toolOutputExpand', { count: text.length })}
        </button>
      )}
    </div>
  )
}

// ── template registry ──
export const TEMPLATE_RENDERERS: Record<string, ToolCardComponent> = {
  media: MediaTemplate,
  tree: TreeTemplate,
  list: ListTemplate,
  kv: KvTemplate,
  default: DefaultTemplate,
}

/** Render the appropriate template for a tool item. templateFromAdapter overrides if present. */
export function renderToolCard(item: ToolItem, templateFromAdapter?: string, adapterId?: string): React.ReactNode {
  const template = templateFromAdapter || 'default'
  const Comp = TEMPLATE_RENDERERS[template] || DefaultTemplate
  return <Comp item={item} adapterId={adapterId} />
}
