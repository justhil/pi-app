import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { useUIStore } from '@renderer/stores/ui-store'
import { __resetRefreshWorkspaceSessionListsForTests } from '@renderer/lib/refresh-workspace-session-lists'
import { ProjectSidebar } from './project-sidebar'
import type { GitWorktreeList } from '@shared/git-worktree'

/** Collapsed subagent children stay mounted for the height transition but are hidden from AT and focus. */
function expectCollapsedChild(text: string): void {
  const element = screen.queryByText(text)
  if (element) expect(element.closest('[aria-hidden="true"][inert]')).not.toBeNull()
}


const mocks = vi.hoisted(() => ({ invoke: vi.fn(), activate: vi.fn() }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/lib/activate-workspace', () => ({ activateWorkspace: mocks.activate, switchSessionInPlace: vi.fn(), previewSessionInPlace: vi.fn() }))
vi.mock('@renderer/features/timeline/tool-card-registry', () => ({ useToolCardCatalogReady: () => true }))

const repo: GitWorktreeList = { ok: true, repositoryPath: '/repo', trees: [
  { path: '/repo', branch: 'main', isMain: true, detached: false },
  { path: '/copies/feature', branch: 'feature/sidebar', isMain: false, detached: false },
] }
let failSessions = false

beforeEach(() => {
  __resetRefreshWorkspaceSessionListsForTests()
  mocks.invoke.mockReset()
  mocks.activate.mockReset()
  failSessions = false
  useUIStore.setState({ currentWorkspace: '/copies/feature', recentProjects: [], projectDisplayNames: {}, sessions: [], sessionsWorkspace: null,
    currentSessionId: null, historySessionFile: null, timelineItems: [], subagentSessionGroup: null,
    sessionAttention: {}, sidebarCollapsed: false, ephemeralSandboxDraft: false,
  })
  mocks.invoke.mockImplementation(async (method: string, req?: { workspaceId?: string; key?: string }) => {
    if (method === 'settings.get') return { settings: { recentProjects: ['/repo', '/copies/feature', '/notes'], recentProjectsFixedOrder: true } }
    if (method === 'desktop.gitWorktrees') return req?.workspaceId === '/notes' ? { ok: true, trees: [], repositoryPath: null } : repo
    if (method === 'workspace.sandbox.list') return { sandboxes: [] }
    if (method === 'session.list') {
      if (failSessions) throw new Error('preview unavailable')
      const path = req?.workspaceId || ''
      return { sessions: [{ sessionId: path, sessionFile: `${path}/session.jsonl`, workspaceId: path, title: `${path} question`, firstMessage: 'lookup this prompt', updatedAt: 1, modelId: '' }] }
    }
    return { ok: true }
  })
})

function sidebar() {
  return render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
}

describe('repository / checkout / session sidebar', () => {
  it('nests valid checkouts once and reads only the active checkout on startup', async () => {
    const { container } = sidebar()
    const repository = await screen.findByRole('group', { name: 'repo' })
    await screen.findByText('/copies/feature question')
    expect(repository.querySelectorAll('.sidebar-project-row')).toHaveLength(2)
    expect(container.querySelectorAll('.sidebar-project-row')).toHaveLength(3)
    expect(within(repository).getByText('Main checkout')).toBeTruthy()
    const feature = container.querySelector('[data-workspace="/copies/feature"]')!
    expect(feature.textContent).toContain('/copies/feature question')
    expect(feature.textContent).not.toContain('/repo question')
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.list')).toEqual([
      ['session.list', { workspaceId: '/copies/feature', refresh: true }],
    ])
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'desktop.gitWorktrees').every(([, req]) => !!req.workspaceId)).toBe(true)
  })

  it('keeps the git listener across search renders and still refreshes on a branch switch', async () => {
    const subscribe = vi.spyOn(window, 'addEventListener')
    try {
      sidebar()
      await screen.findByText('/copies/feature question')
      const reads = () => mocks.invoke.mock.calls.filter(([method]) => method === 'desktop.gitWorktrees').length
      const before = reads()
      fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lookup' } })
      expect(reads()).toBe(before)
      fireEvent(window, new Event('pi-desktop:git-branch-switched'))
      await waitFor(() => expect(reads()).toBeGreaterThan(before))
      expect(subscribe.mock.calls.filter(([event]) => event === 'pi-desktop:git-branch-switched')).toHaveLength(1)
    } finally {
      subscribe.mockRestore()
    }
  })

  it('keeps focus inside empty search on Tab, restores it on Escape, and respects outside focus', async () => {
    const user = userEvent.setup()
    sidebar()
    await screen.findByText('/copies/feature question')
    const trigger = screen.getByRole('button', { name: 'Search' })
    await user.click(trigger)
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
    await user.tab()
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('switch')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(trigger).toHaveFocus()
    await user.click(trigger)
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
    const outside = screen.getByRole('button', { name: 'Open folder' })
    act(() => outside.focus())
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(outside).toHaveFocus()
  })

  it('returns focus to the project header after leaving a search with no matches', async () => {
    const uiCustomization = useUIStore.getState().uiCustomization
    useUIStore.setState({ uiCustomization: { ...uiCustomization, shellSidebarShowBrand: false, shellSidebarShowNewChat: false } })
    try {
      sidebar()
      await screen.findByText('/copies/feature question')
      const trigger = screen.getByRole('button', { name: 'Search' })
      fireEvent.click(trigger)
      const input = screen.getByRole('searchbox')
      input.focus()
      fireEvent.change(input, { target: { value: 'no matching session' } })
      expect(trigger.closest('[hidden]')).not.toBeNull()
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(trigger.closest('[hidden]')).toBeNull()
      expect(trigger).toHaveFocus()
    } finally {
      act(() => useUIStore.setState({ uiCustomization }))
    }
  })

  it('keeps one scope switch inside the search frame and returns focus after clearing', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    const input = screen.getByRole('searchbox')
    fireEvent.focus(input)
    const scope = screen.getByRole('switch', { name: 'All projects' })
    const frame = input.closest('.workbench-search')!
    expect(frame).toContainElement(scope)
    expect(scope).toHaveAttribute('aria-checked', 'false')
    expect(container.querySelector('[role="group"][aria-label="Search scope"]')).toBeNull()
    fireEvent.change(input, { target: { value: 'lookup' } })
    fireEvent.click(scope)
    expect(input).toHaveValue('lookup')
    expect(scope).toHaveAttribute('aria-checked', 'true')
    await screen.findByText('/repo question')
    const clear = within(frame as HTMLElement).getByRole('button', { name: 'Clear search' })
    clear.focus()
    fireEvent.click(clear)
    expect(input).toHaveFocus()
    expect(input).toHaveValue('')
    expect(scope).toHaveAttribute('aria-checked', 'true')
  })

  it('searches other known checkouts only in all-project search and opens the right directory', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.focus(screen.getByRole('searchbox'))
    fireEvent.click(screen.getByRole('switch', { name: 'All projects' }))
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.list')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lookup' } })
    await screen.findByText('/repo question')
    await screen.findByText('/notes question')
    fireEvent.click(container.querySelector('[data-workspace="/repo"] .sidebar-project-hit')!)
    expect(mocks.activate).toHaveBeenCalledWith('/repo')
    fireEvent.click(screen.getByRole('switch', { name: 'All projects' }))
    expect(screen.queryByText('/repo question')).toBeNull()
    expect(screen.queryByText('/notes question')).toBeNull()
    expect(screen.getByText('/copies/feature question')).toBeTruthy()
  })

  it('searches a child without stripping its parent from the project tree', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'session.list') return { sessions: [
        { sessionId: 'root', sessionFile: '/sessions/root.jsonl', title: 'Build sidebar', updatedAt: 1, modelId: '' },
        { sessionId: 'child', sessionFile: '/sessions/child.jsonl', parentSessionFile: '/sessions/root.jsonl', title: 'Review findings', firstMessage: 'needle', updatedAt: 2, modelId: '' },
      ] }
      return invoke(method, req)
    })
    const { container } = sidebar()
    await screen.findByText('Build sidebar')
    expectCollapsedChild('Review findings')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'needle' } })
    expect(screen.getByText('Build sidebar')).toBeInTheDocument()
    expect(screen.getByText('Review findings')).toBeInTheDocument()
    expect(container.querySelectorAll('.sidebar-session-list > [data-session-file]')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    expectCollapsedChild('Review findings')
  })

  it('shows a retryable read error instead of claiming an unread directory has no sessions', async () => {
    failSessions = true
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    sidebar()
    await screen.findByText('Sessions could not be loaded. Please try again.')
    failSessions = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText('/copies/feature question')
    expect(screen.queryByText('Sessions could not be loaded. Please try again.')).toBeNull()
    log.mockRestore()
  })

  it('hides removed recent worktrees instead of restoring them as ordinary projects', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'settings.get') return { settings: { recentProjects: ['/repo', '/copies/feature', '/gone'], recentProjectsFixedOrder: true } }
      if (method === 'desktop.gitWorktrees' && req.workspaceId === '/gone') return { ok: true, trees: [], repositoryPath: null, missing: true }
      return invoke(method, req)
    })
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    await waitFor(() => expect(container.querySelector('[data-workspace="/gone"]')).toBeNull())
    expect(container.querySelectorAll('.sidebar-project-row')).toHaveLength(2)
  })

  it('does not resurrect a deleted last session after a workspace switch', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    await act(async () => { useUIStore.getState().setSessions([]) })
    expect(screen.queryByText('/copies/feature question')).toBeNull()
    mocks.invoke.mockImplementation(async (method: string, req?: { key?: string; workspaceId?: string }) => {
      if (method === 'session.list') return { sessions: [] }
      if (method === 'desktop.gitWorktrees') return repo
      if (method === 'settings.get') return { settings: { recentProjects: ['/repo', '/copies/feature'], recentProjectsFixedOrder: true } }
      return { sandboxes: [] }
    })
    await act(async () => { useUIStore.getState().setWorkspace('/repo') })
    await waitFor(() => expect(container.querySelector('[data-workspace="/repo"] [aria-current="location"]')).toBeTruthy())
    expect(screen.queryByText('/copies/feature question')).toBeNull()
  })

  it('renames a checkout or repository group from the project context menu', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const mainRow = container.querySelector('[data-workspace="/repo"]')!
    fireEvent.contextMenu(mainRow)
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByRole('textbox')
    expect(input).toHaveValue('Main checkout')
    fireEvent.change(input, { target: { value: 'Primary Workspace' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(within(mainRow as HTMLElement).getByText('Primary Workspace')).toBeTruthy())
    expect(mocks.invoke).toHaveBeenCalledWith('project.rename', {
      path: '/repo',
      name: 'Primary Workspace',
      isRepositoryGroup: undefined,
    })
  })

  it('creates a new worktree and deletes a secondary worktree from the context menu', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'desktop.createGitWorktree') {
        return { ok: true, path: '/repo.worktrees/feat-x', branch: 'feat/x' }
      }
      if (method === 'desktop.removeGitWorktree') {
        return { ok: true, repositoryPath: '/repo', currentProject: '/repo', recentProjects: ['/repo'] }
      }
      return invoke(method, req)
    })
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const mainRow = container.querySelector('[data-workspace="/repo"]')!
    fireEvent.contextMenu(mainRow)
    expect(screen.queryByRole('button', { name: 'Delete worktree' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'New worktree…' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'feat/x' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('desktop.createGitWorktree', {
        workspaceId: '/repo',
        branch: 'feat/x',
      }),
    )
    expect(mocks.activate).toHaveBeenCalledWith('/repo.worktrees/feat-x', { preferHome: true })

    const secondaryRow = container.querySelector('[data-workspace="/copies/feature"]')!
    fireEvent.contextMenu(secondaryRow)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete worktree' }))
    const confirmDialog = await screen.findByRole('dialog')
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'OK' }))
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('desktop.removeGitWorktree', {
        workspaceId: '/repo',
        worktreePath: '/copies/feature',
      }),
    )
  })

  it('should_collapse_expanded_project_when_clicking_project_name', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')

    const featureCollapse = () => container.querySelector('[data-workspace="/copies/feature"] .sidebar-collapse')
    const featureHit = container.querySelector('[data-workspace="/copies/feature"] .sidebar-project-hit')!
    expect(featureCollapse()).toHaveAttribute('data-open', 'true')

    fireEvent.click(featureHit)
    expect(featureCollapse()).toHaveAttribute('data-open', 'false')

    fireEvent.click(featureHit)
    expect(featureCollapse()).toHaveAttribute('data-open', 'true')

    const notesCollapse = () => container.querySelector('[data-workspace="/notes"] .sidebar-collapse')
    const notesHit = container.querySelector('[data-workspace="/notes"] .sidebar-project-hit')!
    expect(notesCollapse()).toHaveAttribute('data-open', 'false')

    fireEvent.click(notesHit)
    expect(notesCollapse()).toHaveAttribute('data-open', 'true')
    expect(mocks.activate).toHaveBeenCalledWith('/notes')

    mocks.activate.mockClear()
    fireEvent.click(notesHit)
    expect(notesCollapse()).toHaveAttribute('data-open', 'false')
    expect(mocks.activate).not.toHaveBeenCalled()
  })

  it('should_render_pinned_section_above_projects_when_pinned_sessions_exist', async () => {
    useUIStore.setState({
      pinnedSessions: ['/copies/feature/session.jsonl'],
      pinnedSessionMeta: {
        '/copies/feature/session.jsonl': {
          sessionFile: '/copies/feature/session.jsonl',
          sessionId: '/copies/feature',
          workspacePath: '/copies/feature',
          title: 'Pinned task',
          kind: 'project',
          pinnedAt: 1,
        },
      },
    })

    const { container } = sidebar()
    await screen.findAllByText('/copies/feature question')

    const pinnedSection = container.querySelector('[data-pi-slot="sidebar-pinned-section"]')!
    const projectsHeading = screen.getByText('Projects')
    expect(pinnedSection).not.toBeNull()
    expect(pinnedSection.compareDocumentPosition(projectsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('should_toggle_sidebar_collapsed_without_react_hook_order_error', async () => {
    useUIStore.setState({ pinnedSessions: [], pinnedSessionMeta: {}, sidebarCollapsed: false })
    sidebar()
    await screen.findAllByText('/copies/feature question')
    expect(screen.getByText('Projects')).toBeInTheDocument()

    // Collapse then expand: hooks must remain unconditionally ordered (no React Error #300 / #310).
    expect(() => {
      act(() => {
        useUIStore.setState({ sidebarCollapsed: true })
      })
    }).not.toThrow()

    expect(() => {
      act(() => {
        useUIStore.setState({ sidebarCollapsed: false })
      })
    }).not.toThrow()

    expect(screen.getByText('Projects')).toBeInTheDocument()
  })
})
