import { memo, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@renderer/stores/ui-store'
import { ChevronRight, BookOpen, Copy, Undo2, ChevronDown, Loader2 } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { navigateSessionToEntry } from '@renderer/lib/session-rewind'
import { isCurrentSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import {
  getActiveTextSelection,
  openTimelineContextMenu,
  shouldBypassTimelineContextMenu,
  type TimelineContextMenuItem,
} from './timeline-context-menu'
import { ToolIcon } from './tool-icon'
import { renderToolCard } from './tool-card-templates'
import { useAdapterCatalog } from '@renderer/lib/adapter-catalog'
import { resolveAdapterForTool, resolveAdapterToolCardTemplate } from './tool-card-registry'
import { tryRenderAdapterToolCard } from '@extension-compat/renderer/render-adapter-tool-card'
import { parseCodemodeCalls, stripCodemodeOutputHeader, summarizeCodemodeCalls } from '@shared/tool-call-detail'
import { extractToolText } from '@extension-compat/renderer/tool-output'
import { McpToolPreview, renderNativeToolPreview, buildToolSummary } from './tool-previews'
import { mcpArgSummary, mcpToolLabel, resolveMcpTool } from './mcp-tool'
import { useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import type { ToolTimelineItem } from '@renderer/stores/ui-store-types'
import { countToolDiffStats } from './timeline-turn-activity'
import { DiffStatBadge } from './diff-stat-badge'
import { resolveSkillContextActivity } from './skill-context-activity'

const NATIVE_TOOLS = new Set(['read', 'edit', 'insert', 'write', 'grep', 'ffgrep', 'fffind', 'find', 'bash', 'ls', 'codemode'])

function ToolOutputExpanded({ item }: { item: ToolTimelineItem }) {
  const name = item.toolName || ''
  const workspace = useUIStore((s) => s.currentWorkspace)
  const catalog = useAdapterCatalog(workspace ?? '')
  const adapter = resolveAdapterForTool(name, catalog?.adapters ?? [])
  const adapterTpl = adapter?.toolCard?.template
  const adapterPreview = tryRenderAdapterToolCard(item, adapterTpl)
  if (adapterPreview) return <>{adapterPreview}</>
  if (!adapterTpl && resolveMcpTool(name, item.toolDetails, item.toolArgs)) return <McpToolPreview item={item} />
  if (name.startsWith('browser_') || NATIVE_TOOLS.has(name)) {
    const native = renderNativeToolPreview(item, { flat: true })
    if (native) return <>{native}</>
  }
  return <>{renderToolCard(item, adapterTpl, adapter?.id)}</>
}

function toolArgSummary(item: ToolTimelineItem): string {
  if (item.toolName === 'codemode') {
    const calls = parseCodemodeCalls(item.toolDetails)
    const isRunning = item.toolPhase === 'start' || item.toolPhase === 'update'
    if (calls.length > 0) {
      const stripped = stripCodemodeOutputHeader(extractToolText(item.toolOutput || ''))
      return summarizeCodemodeCalls(calls, {
        isRunning,
        wallTimeSeconds: stripped.wallTimeSeconds ?? (item.toolDetail?.type === 'codemode' ? item.toolDetail.wallTimeSeconds : undefined),
      })
    }
    return buildToolSummary('codemode', item.toolArgs, item.toolDetail, item.toolDetails)
  }
  const argSummary = buildToolSummary(item.toolName || '', item.toolArgs, item.toolDetail, item.toolDetails)
  if (argSummary) return argSummary
  if (item.toolStatusLine) return String(item.toolStatusLine)
  const output = (item.toolOutput || '').trim()
  if (!output) return ''
  const firstLine = output.split('\n').find((line) => line.trim()) || ''
  return firstLine.length > 72 ? firstLine.slice(0, 72) + '…' : firstLine
}

function humanToolVerbKey(toolName: string): string {
  const name = (toolName || '').toLowerCase()
  if (name === 'read' || name === 'ls') return 'timeline:activity.verbRead'
  if (name === 'edit' || name === 'write' || name === 'insert') return 'timeline:activity.verbEdit'
  if (name === 'bash') return 'timeline:activity.verbRun'
  if (name === 'codemode') return 'timeline:activity.verbCodemode'
  if (name === 'grep' || name === 'ffgrep' || name === 'find' || name === 'fffind') {
    return 'timeline:activity.verbSearch'
  }
  return 'timeline:activity.verbUsed'
}

/** Present-tense twin of `humanToolVerbKey` for a tool that is still running. */
function runningToolVerbKey(toolName: string): string {
  const name = (toolName || '').toLowerCase()
  if (name === 'read' || name === 'ls') return 'timeline:activity.verbReading'
  if (name === 'edit' || name === 'write' || name === 'insert') return 'timeline:activity.verbEditing'
  if (name === 'bash') return 'timeline:activity.verbRunning'
  if (name === 'grep' || name === 'ffgrep' || name === 'find' || name === 'fffind') {
    return 'timeline:activity.verbSearching'
  }
  return 'timeline:activity.verbUsing'
}

/** Whole seconds since `startedAt` while `active`, ticking once a second; 0 otherwise. */
function useRunningSeconds(active: boolean, startedAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  if (!active || !startedAt) return 0
  return Math.max(0, Math.floor((now - startedAt) / 1000))
}

/**
 * Paper Agent tool row: natural-language summary as primary text.
 * Mutate tools show +N -M on the right; auto-expand respects budget.
 * Expand always works via local state; session store is optional persistence.
 */
function ToolCallRowImpl({
  item,
  compact,
  autoExpandedInBudget = false,
}: {
  item: ToolTimelineItem
  compact?: boolean
  autoExpandedInBudget?: boolean
}) {
  const { t } = useTranslation()
  const agentRunning = useUIStore((s) => s.runState.status === 'running')
  const activeRunId = useUIStore((s) => s.runState.activeRunId)
  const expandKey = item.toolCallId || item.id
  const rememberedExpanded = useUIStore((s) => {
    if (!expandKey) return undefined
    const sessionKey =
      normalizeSessionFileKey(s.historySessionFile || '') || s.historySessionFile || '__none__'
    return s.toolExpandBySession[sessionKey]?.[expandKey]
  })
  const setToolCallExpanded = useUIStore((s) => s.setToolCallExpanded)
  // Local fallback when store key missing or store write fails — click must always toggle.
  const [localExpanded, setLocalExpanded] = useState<boolean | null>(null)
  const isCurrentRun = !!item.runId && item.runId === activeRunId
  const isRunning = item.toolPhase === 'start' || item.toolPhase === 'update'
  const hasToolBody = !!(item.toolOutput || item.toolDetails || item.toolArgs || item.toolDetail)
  const autoExpanded = autoExpandedInBudget && agentRunning && isCurrentRun && hasToolBody
  const expanded =
    localExpanded ?? rememberedExpanded ?? autoExpanded
  const mcpTool = useMemo(
    () => (resolveAdapterToolCardTemplate(item.toolName) ? null : resolveMcpTool(item.toolName, item.toolDetails, item.toolArgs)),
    [item.toolName, item.toolDetails, item.toolArgs],
  )
  const argSummary = mcpTool ? mcpArgSummary(item.toolArgs) : toolArgSummary(item)
  const skillContext = resolveSkillContextActivity(item.toolName || '', item.toolArgs, item.toolDetail)
  const liveStatus = isRunning && item.toolStatusLine ? String(item.toolStatusLine) : null
  const diffStats = useMemo(() => countToolDiffStats(item), [item])
  const runningSeconds = useRunningSeconds(isRunning, item.timestamp)

  const primaryLabel = useMemo(() => {
    if (skillContext) {
      return t('timeline:activity.skillContext', {
        name: skillContext.name,
      })
    }
    if (mcpTool) {
      const label = mcpToolLabel(mcpTool)
      return argSummary ? `${label} · ${argSummary}` : label
    }
    if (isRunning && item.toolName === 'codemode' && argSummary) {
      return t('timeline:activity.workingCodemode', {
        detail: argSummary,
        defaultValue: `Running script · ${argSummary}`,
      })
    }
    if (argSummary) {
      // While running: "Running <command>", so the row says what is happening, not what happened.
      return t(isRunning ? runningToolVerbKey(item.toolName || '') : humanToolVerbKey(item.toolName || ''), {
        detail: argSummary,
        name: item.toolName || 'tool',
        defaultValue: argSummary,
      })
    }
    // A tool with no argument summary reports progress through its status line.
    if (liveStatus) return liveStatus
    if (isRunning) return t('timeline:activity.workingTool', { name: item.toolName || 'tool' })
    return item.toolName || t('timeline:activity.usedTools', { count: 1, names: 'tool' })
  }, [skillContext, liveStatus, mcpTool, argSummary, isRunning, item.toolName, t])
  // The latest output / status line trails the label while the tool runs (unless it is the label).
  const liveTail = liveStatus && liveStatus !== primaryLabel ? liveStatus : null

  const toggleExpanded = () => {
    if (!hasToolBody) return
    const next = !expanded
    setLocalExpanded(next)
    if (expandKey) setToolCallExpanded(expandKey, next)
  }

  // Prefer the persisted toolResult entry id so /tree rewind lands right after this tool completed
  // without leaving a dangling toolCall without a matching toolResult.
  const rewindEntryId = item.toolResultEntryId || item.sessionEntryId

  const handleContextMenu = (e: ReactMouseEvent) => {
    if (shouldBypassTimelineContextMenu(e.target)) return
    const selection = getActiveTextSelection()
    const menuItems: TimelineContextMenuItem[] = []
    if (selection) {
      menuItems.push({
        id: 'copy-selection',
        label: t('timeline:contextMenu.copySelection'),
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => void navigator.clipboard.writeText(selection),
      })
    }
    if (hasToolBody) {
      menuItems.push({
        id: 'toggle-tool-detail',
        label: expanded
          ? t('timeline:contextMenu.collapseTool')
          : t('timeline:contextMenu.expandTool'),
        icon: expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />,
        onSelect: toggleExpanded,
      })
    }
    const outputText = typeof item.toolOutput === 'string' ? item.toolOutput.trim() : ''
    if (outputText) {
      menuItems.push({
        id: 'copy-tool-output',
        label: t('timeline:contextMenu.copyToolOutput'),
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => void navigator.clipboard.writeText(outputText),
      })
    } else if (item.toolArgs !== undefined) {
      menuItems.push({
        id: 'copy-tool-args',
        label: t('timeline:contextMenu.copyToolArgs'),
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => {
          const serialized =
            typeof item.toolArgs === 'string' ? item.toolArgs : JSON.stringify(item.toolArgs, null, 2)
          void navigator.clipboard.writeText(serialized)
        },
      })
    }
    if (rewindEntryId) {
      if (menuItems.length > 0) menuItems.push({ type: 'separator', id: 'sep-rewind' })
      menuItems.push({
        id: 'rewind-tool-step',
        label: t('timeline:contextMenu.rewindToToolStep'),
        icon: <Undo2 className="h-3.5 w-3.5" />,
        disabled: isRunning || isCurrentSubagentSessionPreview(),
        onSelect: () => void navigateSessionToEntry(rewindEntryId),
      })
    }
    if (menuItems.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    openTimelineContextMenu({
      x: e.clientX,
      y: e.clientY,
      header: item.toolName || undefined,
      items: menuItems,
    })
  }

  return (
    <div className={cn('tool-call-row', compact ? 'py-0' : 'py-0')} onContextMenu={handleContextMenu}>
      <button
        type="button"
        title={skillContext ? primaryLabel : item.toolName || undefined}
        aria-expanded={!!expanded && hasToolBody}
        onClick={toggleExpanded}
        className={cn(
          'group timeline-activity-row tool-call-row-hit px-0.5 py-0 w-full',
          hasToolBody && 'cursor-pointer',
          !hasToolBody && 'cursor-default',
          isRunning && 'tool-call-row-hit--live',
          item.isError && !isRunning && 'tool-call-row-hit--error',
        )}
      >
        {hasToolBody ? (
          <ChevronRight
            className="chevron-expand h-3 w-3 shrink-0 timeline-text-placeholder"
            data-open={expanded ? 'true' : 'false'}
          />
        ) : (
          <span className="w-3 shrink-0" aria-hidden />
        )}
        {skillContext ? (
          <BookOpen className="h-3 w-3 shrink-0 text-primary/75" strokeWidth={1.8} />
        ) : isRunning && !item.extensionUiSuspended ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin timeline-text-secondary" aria-hidden />
        ) : (
          <ToolIcon name={item.toolName || ''} className="h-3 w-3 shrink-0 timeline-text-quiet" />
        )}
        {item.extensionUiSuspended ? (
          <button
            type="button"
            className="ml-1 shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] timeline-text-secondary hover:bg-[var(--bg-hover)]"
            onClick={(event) => {
              event.stopPropagation()
              useExtensionUIStore.getState().resumeSuspended()
            }}
          >
            {t('timeline:continueAnswering')}
          </button>
        ) : (
          <span
            className={cn(
              'timeline-activity-label min-w-0 truncate',
              // Running rows read one step louder than finished ones; the label hugs its text so
              // the elapsed time and live output follow it.
              isRunning ? 'timeline-activity-label--hug timeline-text-secondary' : skillContext ? 'timeline-text-secondary' : 'timeline-text-quiet',
              isRunning && 'timeline-activity-label--live',
              !isRunning && 'group-hover:opacity-70',
            )}
          >
            {primaryLabel}
          </span>
        )}
        {isRunning && runningSeconds >= 2 ? (
          <span className="shrink-0 pl-1 text-[11.5px] tabular-nums timeline-text-quiet" data-pi-slot="tool-running-time">
            {t('timeline:activity.runningFor', { seconds: runningSeconds })}
          </span>
        ) : null}
        {isRunning && liveTail ? (
          <span className="min-w-0 flex-1 truncate pl-1.5 font-mono text-[11px] timeline-text-placeholder" data-pi-slot="tool-live-tail">
            {liveTail}
          </span>
        ) : null}
        <DiffStatBadge
          additions={diffStats.additions}
          deletions={diffStats.deletions}
          className="ml-auto pl-2"
        />
      </button>
      {expanded && hasToolBody ? (
        <div className="tool-call-body ml-3.5 border-l border-border/12 pl-1.5 pb-0.5 pt-0.5">
          <ToolOutputExpanded item={item} />
        </div>
      ) : null}
    </div>
  )
}

export const ToolCallRow = memo(ToolCallRowImpl)
