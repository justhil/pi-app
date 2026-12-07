import { memo, useMemo, useRef, type MouseEvent as ReactMouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@renderer/stores/ui-store'
import { ChevronDown, ChevronRight, Undo2 } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { navigateSessionToEntry } from '@renderer/lib/session-rewind'
import { isCurrentSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import {
  openTimelineContextMenu,
  shouldBypassTimelineContextMenu,
  type TimelineContextMenuItem,
} from './timeline-context-menu'
import { ToolCallRow } from './tool-call-row'
import { ThinkingChainBlock } from './thinking-chain-block'
import type { ToolTimelineItem } from '@renderer/stores/ui-store-types'
import type { TimelineClusterChild } from './timeline-display-items'
import {
  buildToolListActivitySummary,
  formatCollapsedToolActivityLine,
} from './timeline-turn-activity'
import { DiffStatBadge } from './diff-stat-badge'
import { displayToolName } from './mcp-tool'
import { anchorViewportBeforeCollapse } from './collapse-scroll-anchor'

const toolKey = (tool: ToolTimelineItem) => tool.toolCallId || tool.id

/**
 * Whether a sealed group is open. The user's choice for the group wins; otherwise it opens
 * when the user had expanded one of its tools before the group formed (sealing must not
 * close what the user opened).
 */
export function groupExpanded(sessionMap: Record<string, boolean> | undefined, groupId: string, tools: ToolTimelineItem[]): boolean {
  const own = sessionMap?.[groupId]
  if (own !== undefined) return own
  return tools.some((tool) => sessionMap?.[toolKey(tool)] === true)
}

/**
 * Tools that stay visible under a collapsed summary: only open questions, which need the
 * user's answer. Failures are counted on the summary line instead of listed.
 */
export function attentionTools(tools: ToolTimelineItem[]): ToolTimelineItem[] {
  return tools.filter((tool) => tool.extensionUiSuspended)
}

/**
 * Sealed activity summary (after following prose has closed the segment).
 * Default: one summary line; click expands tool details.
 * Expand uses conditional render (not grid 0fr) so nested tool rows always mount correctly.
 */
function ToolGroupSummaryImpl({
  groupId,
  tools,
  clusterChildren,
  autoExpandedToolIds,
  thinkingText,
  foldedAssistantTexts,
}: {
  groupId: string
  tools: ToolTimelineItem[]
  clusterChildren?: TimelineClusterChild[]
  autoExpandedToolIds?: Set<string>
  thinkingText?: string
  foldedAssistantTexts?: string[]
}) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const userExpanded = useUIStore((s) => {
    const sessionKey = normalizeSessionFileKey(s.historySessionFile || '') || s.historySessionFile || '__none__'
    return groupExpanded(s.toolExpandBySession[sessionKey], groupId, tools)
  })
  const setToolCallExpanded = useUIStore((s) => s.setToolCallExpanded)
  const attention = useMemo(() => attentionTools(tools), [tools])
  const fileChanges = useUIStore((s) => s.fileChanges)
  const workspace = useUIStore((s) => s.currentWorkspace)

  const failedCount = tools.filter((tool) => tool.isError).length
  const hasError = failedCount > 0

  const summary = useMemo(
    () => buildToolListActivitySummary(tools, fileChanges, workspace),
    [tools, fileChanges, workspace],
  )

  const activityLabel = useMemo(() => {
    const line = formatCollapsedToolActivityLine(summary, t)
    if (line) return line
    const names = [...new Set(tools.map((tool) => displayToolName(tool.toolName)))]
    return t('timeline:activity.usedTools', {
      count: tools.length,
      names: names.slice(0, 4).join(', '),
    })
  }, [summary, t, tools])

  const orderedChildren = useMemo((): TimelineClusterChild[] => {
    if (clusterChildren && clusterChildren.length > 0) return clusterChildren
    const legacy: TimelineClusterChild[] = []
    const think = thinkingText?.trim()
    if (think) {
      legacy.push({ kind: 'thinking', id: 'legacy-think', text: think })
    }
    for (const tool of tools) {
      legacy.push({
        kind: 'tool',
        item: {
          id: tool.id,
          type: 'tool-call',
          toolName: tool.toolName,
          toolPhase: tool.toolPhase,
          toolArgs: tool.toolArgs,
          toolDetails: tool.toolDetails,
          toolDetail: tool.toolDetail,
          toolOutput: tool.toolOutput,
          toolCallId: tool.toolCallId,
          runId: tool.runId,
          isError: tool.isError,
          toolStatusLine: tool.toolStatusLine,
          extensionUiSuspended: tool.extensionUiSuspended,
          sessionEntryId: tool.sessionEntryId,
          toolResultEntryId: tool.toolResultEntryId,
        },
      })
    }
    for (const [proseIndex, prose] of (foldedAssistantTexts || []).entries()) {
      const trimmed = prose.trim()
      if (trimmed) legacy.push({ kind: 'prose', id: `legacy-prose-${proseIndex}`, text: trimmed })
    }
    return legacy
  }, [clusterChildren, thinkingText, foldedAssistantTexts, tools])

  const lastGroupRewindEntryId = useMemo(() => {
    for (let i = tools.length - 1; i >= 0; i--) {
      const id = tools[i]?.toolResultEntryId || tools[i]?.sessionEntryId
      if (id) return id
    }
    return undefined
  }, [tools])

  const groupRunning = tools.some((tool) => tool.toolPhase === 'start' || tool.toolPhase === 'update')

  const handleGroupContextMenu = (e: ReactMouseEvent) => {
    if (shouldBypassTimelineContextMenu(e.target)) return
    const menuItems: TimelineContextMenuItem[] = [
      {
        id: 'toggle-group',
        label: userExpanded
          ? t('timeline:contextMenu.collapseToolGroup')
          : t('timeline:contextMenu.expandToolGroup'),
        icon: userExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />,
        onSelect: () => setToolCallExpanded(groupId, !userExpanded),
      },
    ]
    if (lastGroupRewindEntryId) {
      menuItems.push({ type: 'separator', id: 'sep-group-rewind' })
      menuItems.push({
        id: 'rewind-tool-group',
        label: t('timeline:contextMenu.rewindToToolGroup'),
        icon: <Undo2 className="h-3.5 w-3.5" />,
        disabled: groupRunning || isCurrentSubagentSessionPreview(),
        onSelect: () => void navigateSessionToEntry(lastGroupRewindEntryId),
      })
    }
    e.preventDefault()
    e.stopPropagation()
    openTimelineContextMenu({
      x: e.clientX,
      y: e.clientY,
      header: activityLabel,
      items: menuItems,
    })
  }

  const handleCollapseGroup = () => {
    anchorViewportBeforeCollapse(rootRef.current)
    setToolCallExpanded(groupId, false)
  }

  return (
    <div ref={rootRef} data-pi-slot="timeline-tool-group" className="py-0">
      <button
        type="button"
        aria-expanded={userExpanded}
        onClick={() => (userExpanded ? handleCollapseGroup() : setToolCallExpanded(groupId, true))}
        onContextMenu={handleGroupContextMenu}
        className={cn(
          'group timeline-activity-row tool-group-hit w-full',
          hasError && 'tool-group-hit--error',
        )}
      >
        <ChevronRight
          className="chevron-expand h-3 w-3 shrink-0 timeline-text-placeholder"
          data-open={userExpanded ? 'true' : 'false'}
        />
        <span className="timeline-activity-label timeline-text-quiet min-w-0 truncate group-hover:opacity-70">
          {activityLabel}
        </span>
        {hasError ? (
          <span className="shrink-0 pl-1.5 text-[11px] text-destructive/70">
            {t('timeline:activity.failedTools', { count: failedCount })}
          </span>
        ) : null}
        <DiffStatBadge
          additions={summary.additions}
          deletions={summary.deletions}
          className="ml-auto pl-2"
        />
      </button>
      {!userExpanded && attention.length > 0 ? (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-border/12 pl-1.5">
          {attention.map((tool) => (
            <ToolCallRow key={toolKey(tool)} item={tool} compact />
          ))}
        </div>
      ) : null}
      {userExpanded ? (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-border/12 pl-1.5">
          {orderedChildren.map((child) => {
            if (child.kind === 'thinking') {
              return (
                <ThinkingChainBlock
                  key={child.id}
                  text={child.text}
                  streaming={!!child.streaming}
                  startedAt={child.startedAt}
                  duration={child.duration}
                  labelSeed={child.id}
                  nested
                />
              )
            }
            if (child.kind === 'prose') {
              return (
                <div
                  key={child.id}
                  className="timeline-mid-prose py-0.5 whitespace-pre-wrap break-words"
                >
                  {child.text}
                </div>
              )
            }
            const toolItem = child.item as unknown as ToolTimelineItem
            return (
              <div key={toolItem.id || toolItem.toolCallId}>
                <ToolCallRow
                  item={toolItem}
                  compact
                  autoExpandedInBudget={!!autoExpandedToolIds?.has(toolItem.id)}
                />
              </div>
            )
          })}
          {orderedChildren.length >= 4 && (
            <button
              type="button"
              onClick={handleCollapseGroup}
              className="mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-foreground-secondary/70 transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
            >
              <ChevronDown className="h-3 w-3 rotate-180" />
              <span>{t('timeline:collapse')}</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

function sameClusterChildren(
  a?: TimelineClusterChild[],
  b?: TimelineClusterChild[],
): boolean {
  if (a === b) return true
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const lc = left[i]
    const rc = right[i]
    if (lc === rc) continue
    if (lc.kind !== rc.kind) return false
    if (lc.kind === 'tool' && rc.kind === 'tool') {
      if (lc.item !== rc.item) return false
    } else if (lc.kind === 'thinking' && rc.kind === 'thinking') {
      if (
        lc.id !== rc.id ||
        lc.text !== rc.text ||
        !!lc.streaming !== !!rc.streaming ||
        lc.startedAt !== rc.startedAt ||
        lc.duration !== rc.duration
      ) {
        return false
      }
    } else if (lc.kind === 'prose' && rc.kind === 'prose') {
      if (lc.id !== rc.id || lc.text !== rc.text) return false
    }
  }
  return true
}

function sameStringList(a?: string[], b?: string[]): boolean {
  if (a === b) return true
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((item, i) => item === right[i])
}

export const ToolGroupSummary = memo(ToolGroupSummaryImpl, (prev, next) => {
  if (prev.groupId !== next.groupId || prev.thinkingText !== next.thinkingText) return false
  if (prev.tools.length !== next.tools.length) return false
  for (let i = 0; i < prev.tools.length; i++) {
    const pt = prev.tools[i]
    const nt = next.tools[i]
    if (pt !== nt) return false
    if (!!prev.autoExpandedToolIds?.has(pt.id) !== !!next.autoExpandedToolIds?.has(nt.id)) {
      return false
    }
  }
  return (
    sameClusterChildren(prev.clusterChildren, next.clusterChildren) &&
    sameStringList(prev.foldedAssistantTexts, next.foldedAssistantTexts)
  )
})
