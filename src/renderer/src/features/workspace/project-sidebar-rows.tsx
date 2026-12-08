import i18n from '@renderer/lib/i18n'
import { requestOpenInPane, startSessionDrag } from '@renderer/features/split/split-dnd'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Folder, FolderOpen, GitBranch, GitFork, Plus } from '@renderer/components/icons'
import { BranchPickerPopover } from '@renderer/features/git/branch-picker-popover'
import { cn } from '@renderer/lib/utils'
import { activateWorkspace, switchSessionInPlace } from '@renderer/lib/activate-workspace'
import { guardSessionSwitch } from '@renderer/lib/session-switch-guard'
import { showChatPage } from '@renderer/lib/show-chat-page'
import { SidebarAnimatedCollapse } from '@renderer/components/ui/sidebar-animated-collapse'
import { OverlayScrollbarRail } from '@renderer/components/ui/overlay-scrollbar'
import { useUIStore } from '@renderer/stores/ui-store'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import { buildSessionTree, filterSessionTree, type SessionNode, type SessionChildGroup } from './project-session-tree'
import { openSubagentSessionPreview } from '@renderer/lib/subagent-session-navigation'
import { selectActiveSubagentSessionChildren } from '@renderer/lib/subagent-session-activity'
import type { SubagentSessionChild } from '@renderer/lib/subagent-session-types'
import { useToolCardCatalogReady } from '@renderer/features/timeline/tool-card-registry'
import { SessionAttentionDot } from './session-attention-dot'
import { SessionPinGlyph, isSessionPinned, toggleSessionPinned } from '@renderer/lib/pinned-sessions'

export function formatCompactSessionAge(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return i18n.t('common:sidebar.activeDrawer.justNow')
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
import { selectSessionAttention } from '@renderer/lib/session-attention'
import type { SandboxEntry, SessionItem } from './project-sidebar-types'
import type { SessionMenuFork, SessionMenuTarget } from './session-context-menu-types'
import {
  dropEdgeAt,
  getSidebarDrag,
  moveRanked,
  orderByRank,
  readSessionRanks,
  setSidebarDrag,
  writeSessionRanks,
  type DropEdge,
  type SessionRanks,
} from './sidebar-manual-order'

const NO_CHILDREN: SubagentSessionChild[] = []
const VISIBLE_SESSION_LIMIT = 5

export type SidebarDragProps = Pick<React.HTMLAttributes<HTMLElement>, 'onDragStart' | 'onDragEnd' | 'onDragOver' | 'onDragLeave' | 'onDrop'> & {
  draggable?: boolean
  'data-drop-edge'?: DropEdge
}

export function ProjectSessionTree({
  workspacePath,
  projectSessions,
  searchQuery = '',
  loading,
  error,
  onRetry,
  currentWorkspace,
  currentSessionId,
  onSessionContextMenu,
}: {
  workspacePath: string
  projectSessions: SessionItem[]
  searchQuery?: string
  loading: boolean
  error?: string
  onRetry?: () => void
  currentWorkspace: string | null
  currentSessionId: string | null
  onSessionContextMenu: (e: React.MouseEvent, payload: SessionMenuTarget) => void
}) {
  const { t } = useTranslation()
  const sessionAttention = useUIStore((st) => st.sessionAttention)
  const historySessionFile = useUIStore((st) => st.historySessionFile)
  const subagentSessionGroup = useUIStore((st) => st.subagentSessionGroup)
  const catalogReady = useToolCardCatalogReady()
  const [expandedSessionFiles, setExpandedSessionFiles] = useState<Set<string>>(() => new Set())
  // Dragged order of this project's conversations (top level only), remembered in this window.
  const projectKey = workspacePathKey(workspacePath)
  const [ranks, setRanks] = useState<SessionRanks>(() => readSessionRanks(projectKey))
  const [sessionDrop, setSessionDrop] = useState<{ key: string; edge: DropEdge } | null>(null)
  const canReorder = !searchQuery.trim()
  const [showAllSessions, setShowAllSessions] = useState(false)
  const [listHover, setListHover] = useState(false)
  const listScrollRef = useRef<HTMLDivElement>(null)
  const isCurrentProject = workspacePathsEqual(currentWorkspace, workspacePath)
  // Only the viewed project has live subagents; the memoized selector keeps the same array
  // across streaming tokens so this tree does not re-render on every delta.
  const liveChildren = useUIStore((st) =>
    isCurrentProject ? selectActiveSubagentSessionChildren(st.timelineItems, catalogReady ? 1 : 0) : NO_CHILDREN,
  )

  const tree = useMemo(() => {
    const groups: SessionChildGroup[] = []
    if (workspacePathsEqual(currentWorkspace, workspacePath) && historySessionFile) {
      groups.push({ parentSessionFile: historySessionFile, children: liveChildren })
    }
    if (subagentSessionGroup && workspacePathsEqual(subagentSessionGroup.workspacePath, workspacePath)
      && workspacePathKey(subagentSessionGroup.parentSessionFile) !== workspacePathKey(historySessionFile)) {
      groups.push(subagentSessionGroup)
    }
    const built = buildSessionTree(projectSessions, groups)
    return { ...built, roots: orderByRank(built.roots, (node) => node.key, (node) => node.session.updatedAt, ranks) }
  }, [currentWorkspace, historySessionFile, liveChildren, projectSessions, subagentSessionGroup, workspacePath, ranks])
  const pinnedSessions = useUIStore((st) => st.pinnedSessions)
  // Keep pinned sessions visible inside their project folder so pinning never removes them from context.
  const visibleRoots = useMemo(() => filterSessionTree(tree.roots, searchQuery), [tree, searchQuery])
  const { sessionsByFile, forksBySource } = useMemo(() => {
    const byFile = new Map<string, SessionItem>()
    const forks = new Map<string, SessionMenuFork[]>()
    for (const session of projectSessions) {
      const key = workspacePathKey(session.sessionFile)
      if (key) byFile.set(key, session)
      const sourceKey = workspacePathKey(session.forkedFromSessionFile)
      if (!sourceKey || !session.sessionFile) continue
      const list = forks.get(sourceKey) ?? []
      list.push({ sessionId: session.sessionId, sessionFile: session.sessionFile, title: session.title || session.sessionId.slice(0, 8) })
      forks.set(sourceKey, list)
    }
    return { sessionsByFile: byFile, forksBySource: forks }
  }, [projectSessions])
  const revealedSelection = useRef('')
  const selectedKey = workspacePathsEqual(currentWorkspace, workspacePath) ? workspacePathKey(historySessionFile) : ''
  let selectedRoot = selectedKey ? tree.byKey.get(selectedKey) || [...tree.byKey.values()].find(
    (node) => node.liveChildren.some((child) => workspacePathKey(child.sessionFile) === selectedKey),
  ) : undefined
  while (selectedRoot?.parentKey) selectedRoot = tree.byKey.get(selectedRoot.parentKey)
  const shownRoots = showAllSessions || searchQuery.trim()
    ? visibleRoots
    : visibleRoots.filter((node, index) => index < VISIBLE_SESSION_LIMIT || node.key === selectedRoot?.key)
  const hiddenCount = visibleRoots.length - shownRoots.length
  const sessionsId = `project-sessions-${encodeURIComponent(workspacePathKey(workspacePath))}`

  useEffect(() => {
    if (revealedSelection.current === selectedKey) return
    revealedSelection.current = ''
    if (!selectedKey) return
    const selected = tree.byKey.get(selectedKey)
    let parentKey = selected?.parentKey
    if (!selected) {
      parentKey = [...tree.byKey.values()].find((node) => node.liveChildren.some(
        (child) => workspacePathKey(child.sessionFile) === selectedKey,
      ))?.key
      if (!parentKey) return
    }
    revealedSelection.current = selectedKey
    const ancestors: string[] = []
    while (parentKey) {
      ancestors.push(parentKey)
      parentKey = tree.byKey.get(parentKey)?.parentKey
    }
    if (ancestors.length) setExpandedSessionFiles((previous) => new Set([...previous, ...ancestors]))
  }, [selectedKey, tree])

  useEffect(() => {
    setExpandedSessionFiles((previous) => {
      const next = new Set([...previous].filter((key) => {
        const node = tree.byKey.get(key)
        return node && (node.children.length > 0 || node.liveChildren.length > 0)
      }))
      return next.size === previous.size ? previous : next
    })
  }, [tree])

  const openParentSession = (session: SessionItem) => {
    showChatPage()
    guardSessionSwitch(() => {
      if (workspacePathsEqual(workspacePath, currentWorkspace)) {
        void switchSessionInPlace(session.sessionId, session.sessionFile)
      } else {
        void activateWorkspace(workspacePath, {
          sessionId: session.sessionId,
          sessionFile: session.sessionFile,
        })
      }
    })
  }

  const renderSession = (node: SessionNode, depth = 0): ReactNode => {
    const s = node.session
    // Child sessions (subagents) render one step down: compact single line, quieter text.
    const isChild = depth > 0
    const sessionFile = s.sessionFile
    const { children, liveChildren: transientChildren } = node
    const childCount = children.length + transientChildren.length
    const childrenId = `session-children-${encodeURIComponent(node.key)}`
    const expanded = !!searchQuery.trim() || expandedSessionFiles.has(node.key)
    const ownAttention = selectSessionAttention(sessionFile, sessionAttention)
    const attention = node.liveChild?.state === 'running' && ownAttention === 'idle' ? 'working' : ownAttention
    const forkSource = s.forkedFromSessionFile ? sessionsByFile.get(workspacePathKey(s.forkedFromSessionFile)) : undefined
    const forkSourceTitle = s.forkedFromSessionFile
      ? forkSource?.title || forkSource?.sessionId.slice(0, 8) || t('common:sidebar.forkSourceMissing')
      : ''
    const pinned = isSessionPinned(pinnedSessions, sessionFile)
    const parentActive = currentSessionId === s.sessionId
      && workspacePathsEqual(workspacePath, currentWorkspace)
      && workspacePathKey(historySessionFile) === node.key
    // A top-level row also takes drops from its own project's rows to change their order.
    const acceptsDrop = (e: React.DragEvent) => {
      const drag = getSidebarDrag()
      return depth === 0 && canReorder && drag?.kind === 'session' && drag.projectKey === projectKey && drag.key !== node.key ? drag : null
    }
    return (
      <div
        key={node.key}
        className="mb-0.5"
        data-session-file={sessionFile}
        data-drop-edge={sessionDrop?.key === node.key ? sessionDrop.edge : undefined}
        draggable={!!sessionFile && !node.liveChild}
        onDragStart={(e) => {
          if (!sessionFile) return
          // Without this a child row's drag would bubble up and carry its parent instead.
          e.stopPropagation()
          startSessionDrag(e, { sessionId: s.sessionId, sessionFile, workspace: workspacePath, title: s.title || s.firstMessage || '' })
          setSidebarDrag(depth === 0 ? { kind: 'session', projectKey, key: node.key } : null)
        }}
        onDragEnd={(e) => {
          e.stopPropagation()
          setSidebarDrag(null)
          setSessionDrop(null)
        }}
        onDragOver={(e) => {
          if (!acceptsDrop(e)) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          const edge = dropEdgeAt(e)
          setSessionDrop((previous) => previous?.key === node.key && previous.edge === edge ? previous : { key: node.key, edge })
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          setSessionDrop((previous) => previous?.key === node.key ? null : previous)
        }}
        onDrop={(e) => {
          const drag = acceptsDrop(e)
          if (!drag) return
          e.preventDefault()
          e.stopPropagation()
          const next = moveRanked(visibleRoots, drag.key, node.key, dropEdgeAt(e), (row) => row.key, (row) => row.session.updatedAt, ranks)
          setRanks(next)
          writeSessionRanks(projectKey, next)
          setSessionDrop(null)
          setSidebarDrag(null)
        }}
      >
        <div
          onContextMenu={(event) =>
            onSessionContextMenu(event, {
              sessionId: s.sessionId,
              sessionFile,
              title: s.title || s.sessionId.slice(0, 8),
              workspacePath,
              forks: forksBySource.get(node.key),
            })
          }
          className={cn(
            'group/sess nav-row sidebar-session-row flex items-center gap-1 rounded-lg pr-1',
            isChild ? 'sidebar-child-row min-h-[28px] pl-3' : 'h-[34px] pl-8',
            parentActive
              ? 'nav-row-active text-foreground'
              : 'text-foreground/85 hover:text-foreground',
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              if (node.liveChild && sessionFile) { showChatPage(); guardSessionSwitch(() => { void openSubagentSessionPreview(sessionFile) }) }
              // Ctrl/⌘+click opens beside the current conversation in a new pane.
              else if ((e.ctrlKey || e.metaKey) && sessionFile) requestOpenInPane({ sessionId: s.sessionId, sessionFile, workspace: workspacePath, title: s.title || s.firstMessage || '' })
              else openParentSession(s)
            }}
            aria-current={parentActive ? 'page' : undefined}
            title={
              s.forkedFromSessionFile
                ? `${s.title || s.sessionId.slice(0, 8)} · ${t('common:sidebar.forkedFrom', { title: forkSourceTitle })}`
                : s.title || s.sessionId.slice(0, 8)
            }
            className={cn(
              'sidebar-session-hit flex min-w-0 flex-1 items-center gap-1.5 rounded-lg pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45',
              isChild ? 'min-h-[28px] py-0.5' : 'h-[34px]',
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                {s.forkedFromSessionFile ? (
                  <GitFork
                    className="h-3 w-3 shrink-0 text-foreground-secondary/70"
                    strokeWidth={1.7}
                    aria-label={t('common:sidebar.forkedSession')}
                  />
                ) : null}
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    isChild
                      ? cn('text-[12px] leading-4', parentActive ? 'text-foreground' : 'text-foreground-secondary')
                      : cn('text-[13px] leading-[19px]', parentActive ? 'font-medium text-foreground' : 'text-foreground/85'),
                    attention === 'done' && 'font-semibold text-foreground',
                  )}
                >
                  {s.title || s.sessionId.slice(0, 8)}
                </span>
              </div>
              {!isChild && s.forkedFromSessionFile ? (
                <div
                  className="truncate text-[10.5px] leading-[14px] text-foreground-secondary/60"
                  title={`${t('common:sidebar.forkedFrom', { title: forkSourceTitle })}\n${s.forkedFromSessionFile}`}
                >
                  {t('common:sidebar.forkedFrom', { title: forkSourceTitle })}
                </div>
              ) : null}
            </div>
            {!isChild && attention === 'idle' && s.updatedAt ? (
              <span className="shrink-0 text-[10.5px] tabular-nums text-foreground-secondary/45 group-hover/sess:hidden">
                {formatCompactSessionAge(s.updatedAt)}
              </span>
            ) : null}
            <SessionAttentionDot
              attention={attention}
              className="ml-0.5"
              title={
                attention === 'needs-you'
                  ? t('common:attention.needsYou')
                  : attention === 'done'
                    ? t('common:attention.done')
                    : attention === 'working'
                      ? t('common:app.status.running')
                      : undefined
              }
            />
          </button>
          {!isChild && sessionFile ? (
            <button
              type="button"
              title={pinned ? t('common:sidebar.unpinSession') : t('common:sidebar.pinSession')}
              aria-label={pinned ? t('common:sidebar.unpinSession') : t('common:sidebar.pinSession')}
              onClick={(ev) => {
                ev.stopPropagation()
                toggleSessionPinned({
                  sessionFile,
                  sessionId: s.sessionId,
                  workspacePath,
                  title: s.title || s.sessionId.slice(0, 8),
                  kind: 'project',
                })
              }}
              className={cn(
                'mr-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded transition-opacity hover:bg-foreground/[0.08]',
                pinned
                  ? 'text-foreground-secondary/75 opacity-80 hover:opacity-100'
                  : 'hidden text-foreground-secondary/65 hover:text-foreground group-hover/sess:inline-flex',
              )}
            >
              <SessionPinGlyph className="h-3 w-3" filled={pinned} />
            </button>
          ) : null}
          {childCount > 0 && sessionFile && (
            <button
              type="button"
              aria-label={t('common:sidebar.toggleSubagents', {
                title: s.title || s.sessionId.slice(0, 8),
              })}
              aria-expanded={expanded}
              aria-controls={childrenId}
              title={t('common:sidebar.childSessionCount', { count: childCount })}
              onClick={() => {
                setExpandedSessionFiles((previous) => {
                  const next = new Set(previous)
                  if (next.has(node.key)) next.delete(node.key)
                  else next.add(node.key)
                  return next
                })
              }}
              className={cn(
                'chrome-icon-btn flex shrink-0 items-center justify-center gap-1 rounded-md px-1.5',
                isChild ? 'h-5 min-w-5' : 'h-6 min-w-6',
              )}
            >
              <span className="sidebar-child-count">{childCount}</span>
              <ChevronRight
                className="chevron-expand h-3 w-3 text-foreground-secondary/75"
                data-open={expanded ? 'true' : 'false'}
              />
            </button>
          )}
        </div>
        {childCount > 0 && (
          <div
            id={childrenId}
            className="sidebar-children-collapse"
            data-open={expanded ? 'true' : 'false'}
            aria-hidden={!expanded}
            ref={(element) => {
              // Collapsed children stay mounted for the height transition but must not take focus.
              if (!element) return
              if (expanded) element.removeAttribute('inert')
              else element.setAttribute('inert', '')
            }}
          >
          <div className="sidebar-children-collapse-inner">
          <div className="sidebar-children-guide">
            {children.map((child) => renderSession(child, depth + 1))}
            {transientChildren.map((child) => {
              const childActive = !!child.sessionFile
                        && workspacePathsEqual(workspacePath, currentWorkspace)
                        && sessionFilesEqual(child.sessionFile, historySessionFile)
              const canOpen = !!child.sessionFile
              return (
                <button
                  key={child.key}
                  type="button"
                  disabled={!canOpen}
                  aria-label={canOpen
                    ? t('common:sidebar.openSubagentSession', { agent: child.agent })
                    : t('common:sidebar.subagentSessionUnavailable', { agent: child.agent })}
                  onClick={() => {
                    const file = child.sessionFile
                    if (file) { showChatPage(); guardSessionSwitch(() => { void openSubagentSessionPreview(file) }) }
                  }}
                  className={cn(
                    'nav-row sidebar-subagent-row sidebar-child-row flex min-h-[30px] w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left',
                    childActive
                      ? 'nav-row-active'
                      : 'text-foreground-secondary hover:text-foreground',
                    !canOpen && 'cursor-default opacity-60',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-medium leading-4 text-foreground">
                      {child.agent}
                    </div>
                    {child.task ? (
                      <div className="truncate text-[11px] leading-4 text-foreground-secondary">{child.task}</div>
                    ) : null}
                  </div>
                  <span
                    className="sidebar-child-state"
                    data-state={child.state}
                    title={t(`timeline:tree.state.${child.state}`)}
                    aria-label={t(`timeline:tree.state.${child.state}`)}
                  />
                </button>
              )
            })}
          </div>
          </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="sidebar-session-tree pt-0.5">
      {error && <div role="status" className="pl-8 pr-2 py-1.5 text-xs text-foreground-secondary" title={error}>
        <p>{t('common:sidebar.sessionReadFailed')}</p>
        <button type="button" className="workbench-button mt-1" disabled={loading} onClick={onRetry}>{t('common:retry')}</button>
      </div>}
      <div
        className="relative"
        onMouseEnter={() => setListHover(true)}
        onMouseLeave={() => setListHover(false)}
      >
        <div
          ref={listScrollRef}
          id={sessionsId}
          className={cn(
            'sidebar-session-list',
            showAllSessions && !searchQuery.trim() && 'overlay-scroll-pane max-h-80 overflow-y-auto overflow-x-hidden overscroll-contain',
          )}
        >
          {loading ? (
            <p className="pl-8 pr-2 py-1.5 text-[12px] text-foreground-secondary/60">{t('common:loading')}</p>
          ) : visibleRoots.length === 0 ? (
            !error && projectSessions.length === 0 && (
              <p className="pl-8 pr-2 py-1.5 text-[12px] text-foreground-secondary/50">{t('common:sidebar.noSessions')}</p>
            )
          ) : shownRoots.map((node) => renderSession(node))}
        </div>
        {showAllSessions && !searchQuery.trim() ? (
          <OverlayScrollbarRail targetRef={listScrollRef} hostHover={listHover} />
        ) : null}
      </div>
      {!loading && !searchQuery.trim() && (hiddenCount > 0 || (showAllSessions && visibleRoots.length > VISIBLE_SESSION_LIMIT)) && (
        <button
          type="button"
          aria-expanded={showAllSessions}
          aria-controls={sessionsId}
          onClick={() => setShowAllSessions((previous) => !previous)}
          className="nav-row sidebar-session-hit flex min-h-[32px] w-full items-center gap-1.5 rounded-lg pl-8 pr-2 py-1 text-left text-[12px] text-foreground-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
        >
          <ChevronRight className="chevron-expand h-3 w-3 shrink-0" data-open={showAllSessions ? 'true' : 'false'} aria-hidden />
          {t(showAllSessions ? 'common:sidebar.showFewerSessions' : 'common:sidebar.showMoreSessions', { count: hiddenCount })}
        </button>
      )}
    </div>
  )
}

export function ProjectDiskRow({
  path,
  name,
  branch,
  worktree = false,
  active,
  open,
  onToggleOpen,
  onOpenProject,
  onNewSession,
  onProjectContextMenu,
  onBranchSwitched,
  sessionTree,
  headerDragProps,
}: {
  path: string
  name: string
  branch?: string
  worktree?: boolean
  active: boolean
  open: boolean
  onToggleOpen: () => void
  onOpenProject?: () => void
  onNewSession: () => void
  onProjectContextMenu: (e: React.MouseEvent) => void
  onBranchSwitched?: () => void
  sessionTree: React.ReactNode
  /** Drag-to-reorder handlers for a top-level project; worktrees inside a group get none. */
  headerDragProps?: SidebarDragProps
}) {
  const { t } = useTranslation()
  const [branchOpen, setBranchOpen] = useState(false)
  const [branchBusy, setBranchBusy] = useState(false)
  const branchAnchorRef = useRef<HTMLButtonElement>(null)
  const closeBranch = useCallback(() => setBranchOpen(false), [])

  const shortBranch = branch && branch !== name ? branch.replace(/^refs\/heads\//, '') : ''
  const isDefaultBranch = shortBranch === 'main' || shortBranch === 'master'

  return (
    <div key={path} className="sidebar-project-row" data-workspace={path} onContextMenu={onProjectContextMenu}>
      <div
        // The name wins the width: the "+" only takes room while the row is hovered or focused
        // (absolute, with padding reserved then). The branch chip takes what is left, from a
        // 3rem minimum up to its text; below that minimum it wraps onto a second line that the
        // fixed height clips away, so it disappears whole instead of showing a cut-off fragment.
        className={cn(
          'group/proj nav-row relative flex h-[34px] flex-wrap content-start items-center gap-x-2 overflow-clip rounded-lg pl-2 pr-2 focus-within:pr-8 hover:pr-8',
          branchOpen && 'bg-[var(--sidebar-row-hover)] pr-8',
        )}
        {...headerDragProps}
        // The name button is only as wide as the name (so the branch chip gets the rest); a click on
        // the row's empty space still opens the project, as it did when the button filled the row.
        // Keyboard users reach the same action through the name button.
        onClick={(e) => {
          if (e.target === e.currentTarget) guardSessionSwitch(onOpenProject || onToggleOpen)
        }}
      >
        <button
          type="button"
          onClick={() => guardSessionSwitch(onOpenProject || onToggleOpen)}
          className="sidebar-project-hit flex h-[34px] min-w-0 flex-initial items-center gap-2 text-left focus-visible:outline-none"
          title={shortBranch ? `${path} (${shortBranch})` : path}
          aria-expanded={open}
          aria-current={active ? 'location' : undefined}
        >
          {worktree ? (
            <ChevronRight
              className="chevron-expand h-3 w-3 shrink-0 text-foreground-secondary/75"
              data-open={open ? 'true' : 'false'}
            />
          ) : open ? (
            <FolderOpen className="h-[15px] w-[15px] shrink-0 text-foreground-secondary/75" strokeWidth={1.6} />
          ) : (
            <Folder className="h-[15px] w-[15px] shrink-0 text-foreground-secondary/75" strokeWidth={1.6} />
          )}
          <span
            className={cn(
              'min-w-0 truncate text-[13px] leading-5',
              active ? 'font-medium text-foreground' : 'font-normal text-foreground/85',
            )}
          >
            {name}
          </span>
        </button>
        {shortBranch ? (
          <button
            ref={branchAnchorRef}
            type="button"
            data-testid="sidebar-branch-trigger"
            aria-haspopup="dialog"
            aria-expanded={branchOpen}
            aria-label={t('common:branches.trigger', { branch: shortBranch })}
            title={t('common:branches.trigger', { branch: shortBranch })}
            disabled={branchBusy}
            onClick={(e) => {
              e.stopPropagation()
              setBranchOpen((v) => !v)
            }}
            className={cn(
              // Grows from 3rem into the free space, never wider than its own text (capped at 9rem).
              'group/br inline-flex h-[20px] min-w-0 max-w-max flex-[1_1_3rem] items-center gap-0.5 overflow-hidden rounded px-1 font-mono text-[10px] transition-colors hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-50',
              branchOpen
                ? 'bg-foreground/[0.09] text-foreground'
                : isDefaultBranch
                  ? // main / master: no room taken until the row is hovered or focused.
                    'sr-only text-foreground-secondary/50 focus-visible:not-sr-only group-hover/proj:not-sr-only group-hover/proj:opacity-80'
                  : 'text-foreground-secondary/75 opacity-80 group-hover/proj:opacity-100',
            )}
          >
            <GitBranch className={cn('h-2.5 w-2.5 shrink-0 opacity-70', branchBusy && 'animate-pulse')} />
            <span className="min-w-0 max-w-[9rem] truncate">{shortBranch}</span>
            <ChevronDown
              className={cn(
                'h-2.5 w-2.5 shrink-0 transition-opacity',
                branchOpen ? 'opacity-80' : 'opacity-0 group-hover/br:opacity-75',
              )}
            />
          </button>
        ) : null}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onNewSession()
          }}
          aria-label={t('common:newSession')}
          title={t('common:newSession')}
          className="sidebar-section-action absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/proj:opacity-100"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>
      {shortBranch && branchOpen ? (
        <BranchPickerPopover
          cwd={path}
          open={branchOpen}
          anchorRef={branchAnchorRef}
          onClose={closeBranch}
          currentBranchHint={shortBranch}
          onBusyChange={setBranchBusy}
          onSwitched={() => onBranchSwitched?.()}
        />
      ) : null}
      <SidebarAnimatedCollapse open={open}>{sessionTree}</SidebarAnimatedCollapse>
    </div>
  )
}

export function SandboxDialogRow({
  box,
  active,
  onOpen,
  onContextMenu,
}: {
  box: SandboxEntry
  active: boolean
  onOpen: () => void
  onContextMenu: (e: React.MouseEvent) => void
}) {
  const { t } = useTranslation()
  const attention = useUIStore((state) => selectSessionAttention(box.sessionFile, state.sessionAttention))
  const displayLabel = box.label?.trim() || t('common:sidebar.tempChat')
  return (
    <div
      key={box.path}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      onContextMenu={onContextMenu}
      title={displayLabel}
      className={cn(
        'nav-row sidebar-session-row flex h-[34px] items-center gap-2 rounded-lg px-2',
        active ? 'nav-row-active text-foreground' : 'text-foreground/85 hover:text-foreground',
      )}
    >
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-[13px] leading-[19px]',
          active && 'font-medium text-foreground',
          attention === 'done' && 'font-semibold text-foreground',
        )}
      >
        {displayLabel}
      </span>
      {attention === 'idle' && box.createdAt ? (
        <span className="shrink-0 text-[10.5px] tabular-nums text-foreground-secondary/45">
          {formatCompactSessionAge(box.createdAt)}
        </span>
      ) : null}
      <SessionAttentionDot
        attention={attention}
        className="ml-0.5"
        title={
          attention === 'needs-you'
            ? t('common:attention.needsYou')
            : attention === 'done'
              ? t('common:attention.done')
              : attention === 'working'
                ? t('common:app.status.running')
                : undefined
        }
      />
    </div>
  )
}
