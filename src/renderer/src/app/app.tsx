import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { SHOW_CHAT_PAGE_EVENT } from '@renderer/lib/show-chat-page'
import { toast } from 'sonner'
import { hydrateBackgroundFromSettings } from '@renderer/lib/theme/background-layer'
import { ErrorBoundary } from '@renderer/components/app/error-boundary'
import { MainLayoutShell } from '@renderer/components/app/main-layout-shell'
import { Sidebar, RightPanel } from '@renderer/components/ui/sidebar'
import { ProjectSidebar } from '@renderer/features/workspace/project-sidebar'
import { SidebarActiveSessionsDrawer } from '@renderer/features/workspace/sidebar-active-sessions-drawer'
import { MainColumnWithTimelineScroll } from '@renderer/components/app/main-column-with-timeline-scroll'
import { ComposerDock } from '@renderer/components/app/composer-dock'
import { TimelineScrubber } from '@renderer/features/timeline/timeline-scrubber'
import { SplitView } from '@renderer/features/split/split-view'
import { Timeline } from '@renderer/features/timeline/timeline'
import { Composer } from '@renderer/features/composer/composer'

import { TopBar } from '@renderer/components/app/top-bar'
import { ImmersiveChrome } from '@renderer/components/app/immersive-chrome'
import { LeftActivityRail } from '@renderer/components/app/left-activity-rail'
import { MainChatHeader } from '@renderer/components/app/main-chat-header'
import { useUIStore } from '@renderer/stores/ui-store'
import { onAppEvent, onWorkerExit, onNotificationOpenSession, ipcClient } from '@renderer/lib/ipc-client'
import { handleNotificationOpenSession } from '@renderer/lib/notification-open-session'
import { requestTimelineViewEntry } from '@renderer/features/timeline/timeline-view-jump'

import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { resolveProjectDisplayName } from '@shared/workspace-path'
import { ensureWorkspaceWorkerOnBoot } from '@renderer/lib/ensure-workspace-worker'
import { refreshComposerRunDisplay } from '@renderer/lib/composer-run-display'
import { useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import { useTranslation } from 'react-i18next'
import { reloadCurrentSessionData } from '@renderer/lib/reload-current-session-data'
import { toggleBrowserPanelFromShortcut } from '@renderer/stores/panel-intent-store'
import { buildAllRightPanelTabs } from '@renderer/lib/right-panel-catalog'
import { useRightPanelHidden } from '@renderer/lib/use-right-panel-hidden'
import { RightDock } from '@renderer/features/shell/right-dock'
import { useCanvasEvents } from '@renderer/features/canvas/use-canvas-events'
import { loadNormalizedRightPanelPrefs } from '@renderer/lib/right-panel-runtime'
import {
  normalizeTimelineMaxAutoExpandedTools,
  normalizeTimelineUserMessageStyle,
  normalizeTimelineVisibleTurns,
} from '@shared/timeline-settings'
import { normalizeUiCustomization } from '@shared/ui-customization'
import { applyUserMessageStyleToDocument } from '@renderer/features/settings/settings-draft'
import { applyUiCustomizationToDocument } from '@renderer/lib/theme/apply-ui-customization'
import { usePanelNavigationSuppression } from '@renderer/lib/panel-animation-guard'

import { ExtensionUIHost } from '@renderer/features/extension-ui/extension-ui-host'
import { AppToaster } from '@renderer/components/app/app-toaster'
import { CliDialogs } from '@renderer/features/cli/cli-dialogs'
import { markExtensionNotifyAppReady } from '@renderer/lib/extension-notify-policy'
import {
  hydrateCustomCssOverrideFromSettings,
  hydrateCustomThemeFromSettings,
  hydrateThemeFromSettings,
  watchSystemTheme,
} from '@renderer/features/settings/settings-draft'
import { hydrateSnippetsFromDisk } from '@renderer/lib/theme/render-fx-engine'
import { CommandPalette, ShortcutsHelpSheet } from '@renderer/features/shell/command-palette'
import { EmptyState } from '@renderer/components/ui/empty-state'
import { GlobalTooltipHost } from '@renderer/components/ui/global-tooltip-host'
import { UiZoomHud } from '@renderer/components/app/ui-zoom-hud'
import { AppUpdateHost } from '@renderer/lib/app-update-notify'
import { CloseDecisionDialog } from '@renderer/components/ui/close-decision-dialog'
import { StatusBar } from '@renderer/features/shell/status-bar'
import { clearExitedSessionRuntime } from '@renderer/lib/worker-exit-runtime'
import { handleSdkRuntimeChanged } from '@renderer/lib/sdk-runtime-changed'
import { prefetchAvailableModels } from '@renderer/lib/available-models-cache'
import { activateAdapterWorkspace, invalidateAdapterSnapshots, revalidateActiveAdapterCatalog } from '@renderer/lib/adapter-catalog'
import { invalidateRightPanelCatalog } from '@renderer/lib/right-panel-runtime'

import { useDoubleEscapeTree } from '@renderer/hooks/use-double-escape-tree'
import { useReviewGitData } from '@renderer/features/review/use-review-git-data'
import {
  applyUiZoom,
  createUiZoomWheelHandler,
  isInsideOwnZoomScope,
  matchUiZoomShortcut,
  readUiZoom,
  stepUiZoom,
} from '@renderer/lib/ui-zoom'
import { matchShortcut, readShortcutBindings } from '@renderer/lib/shortcut-bindings'
import { TerminalDrawer, useTerminalShortcut } from '@renderer/features/terminal/terminal-drawer'
import { useBrowserHelpAttention } from '@renderer/features/browser/use-help-attention'
import { HelpBar } from '@renderer/features/browser/help-bar'
import { useTerminalStore } from '@renderer/features/terminal/terminal-store'
import type { ForkSource } from '@renderer/lib/session-fork'

function countUnifiedDiffLines(raw?: string, stagedRaw?: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const chunk of [raw, stagedRaw]) {
    if (!chunk) continue
    const lines = chunk.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.startsWith('+') && !line.startsWith('+++')) additions++
      else if (line.startsWith('-') && !line.startsWith('---')) deletions++
    }
  }
  return { additions, deletions }
}

type View = 'main' | 'settings'

const SettingsPage = lazy(() =>
  import('@renderer/features/settings/settings-page').then((m) => ({ default: m.SettingsPage })),
)

const ModelPicker = lazy(() =>
  import('@renderer/features/composer/model-picker').then((m) => ({ default: m.ModelPicker })),
)
const ThinkingPicker = lazy(() =>
  import('@renderer/features/composer/thinking-picker').then((m) => ({ default: m.ThinkingPicker })),
)
const SessionTreeOverlay = lazy(() =>
  import('@renderer/features/rewind/session-tree-overlay').then((m) => ({ default: m.SessionTreeOverlay })),
)
const SessionForkOverlay = lazy(() =>
  import('@renderer/features/rewind/session-fork-overlay').then((m) => ({ default: m.SessionForkOverlay })),
)
const LiveThemeStudio = lazy(() =>
  import('@renderer/features/shell/live-theme-studio').then((m) => ({ default: m.LiveThemeStudio })),
)
const ProjectHomeView = lazy(() =>
  import('@renderer/components/app/project-home-view').then((m) => ({ default: m.ProjectHomeView })),
)
const PluginsHubPage = lazy(() =>
  import('@renderer/features/plugins/plugins-hub-page').then((m) => ({ default: m.PluginsHubPage })),
)

function ShellSuspenseFallback({ label }: { label: string }) {
  return <EmptyState compact title={label} className="min-h-[12rem]" />
}

if ((window as unknown as { piDesktop?: { e2e?: boolean } }).piDesktop?.e2e) {
  ;(window as unknown as { __piE2E?: unknown }).__piE2E = { useUIStore, useExtensionUIStore, ipcClient }
}

/** Best-effort startup work: a failure must not break the shell, but it should leave a trace. */
const logFailure = (what: string) => (error: unknown) => console.warn(`[App] ${what} failed`, error)

performance.mark('pi:app-module')

export default function App() {
  if (!performance.getEntriesByName('pi:app-render').length) performance.mark('pi:app-render')
  const { t } = useTranslation()
  const [view, setView] = useState<View>('main')
  const [mainPage, setMainPage] = useState<'chat' | 'plugins'>('chat')
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [studioSeedTheme, setStudioSeedTheme] = useState<import('@shared/custom-theme').CustomTheme | undefined>(undefined)
  const rightPanelHidden = useRightPanelHidden()
  useCanvasEvents()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = window.piDesktop?.platform === 'darwin' ? e.metaKey : e.ctrlKey
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggleBrowserPanelFromShortcut()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const modelPickerOpen = useUIStore((s) => s.modelPickerOpen)
  const thinkingPickerOpen = useUIStore((s) => s.thinkingPickerOpen)
  const rightPanelPrefs = useUIStore((s) => s.rightPanelPrefs)
  const rightPanelOrder = useUIStore((s) => s.rightPanelOrder)
  const applyRightPanelRuntime = useUIStore((s) => s.applyRightPanelRuntime)
  const browserPanelEnabled = !!rightPanelPrefs.browser
  useBrowserHelpAttention(browserPanelEnabled)
  const browserWasEnabled = useRef(browserPanelEnabled)
  useEffect(() => {
    // Turning the experimental browser panel off releases every tab in Main.
    if (browserWasEnabled.current && !browserPanelEnabled) void ipcClient.invoke('browser.shutdown').catch(logFailure('browser.shutdown'))
    browserWasEnabled.current = browserPanelEnabled
  }, [browserPanelEnabled])
  const rightPanelCatalog = useUIStore((s) => s.rightPanelCatalog)
  const setWorkspace = useUIStore((s) => s.setWorkspace)
  const pendingExtensionConfig = useUIStore((s) => s.pendingExtensionConfig)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const projectDisplayNames = useUIStore((s) => s.projectDisplayNames)
  const terminalOpen = useTerminalStore((s) => s.open)
  const terminalHeight = useTerminalStore((s) => s.height)
  useTerminalShortcut()
  const ephemeralSandboxDraft = useUIStore((s) => s.ephemeralSandboxDraft)
  const [workspaceTitle, setWorkspaceTitle] = useState<string | undefined>()
  const canUseTree = view === 'main' && mainPage === 'chat' && (!!currentWorkspace || ephemeralSandboxDraft)
  const { treeOpen, setTreeOpen, forkOpen, setForkOpen } = useDoubleEscapeTree(canUseTree)
  const [forkSource, setForkSource] = useState<ForkSource | undefined>()

  useEffect(() => {
    setMainPage('chat')
  }, [currentWorkspace, historySessionFile, ephemeralSandboxDraft])

  useEffect(() => {
    const onShowChat = () => setMainPage('chat')
    window.addEventListener(SHOW_CHAT_PAGE_EVENT, onShowChat)
    return () => window.removeEventListener(SHOW_CHAT_PAGE_EVENT, onShowChat)
  }, [])

  useEffect(() => {
    if (ephemeralSandboxDraft) {
      setWorkspaceTitle(t('common:home.newChat'))
      return
    }
    if (!currentWorkspace) {
      setWorkspaceTitle(undefined)
      return
    }
    const norm = currentWorkspace.replace(/\\/g, '/')
    if (!norm.includes('sandbox-workspaces/')) {
      const fallback = currentWorkspace.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || currentWorkspace
      setWorkspaceTitle(resolveProjectDisplayName(projectDisplayNames, currentWorkspace, fallback))
      return
    }
    ipcClient
      .invoke('workspace.sandbox.list')
      .then((r) => {
        const box = (r?.sandboxes || []).find((b: { path: string }) => b.path === currentWorkspace)
        setWorkspaceTitle(box?.label || t('common:sidebar.tempChat'))
      })
      .catch(() => setWorkspaceTitle(t('common:sidebar.tempChat')))
  }, [currentWorkspace, ephemeralSandboxDraft, projectDisplayNames, t])

  const projectName = workspaceTitle

  useEffect(() => {
    const onOpenFork = (event: Event) => {
      setForkSource((event as CustomEvent<{ source?: ForkSource } | undefined>).detail?.source)
      setForkOpen(true)
    }
    window.addEventListener('pi-desktop:open-fork-selector', onOpenFork)
    return () => window.removeEventListener('pi-desktop:open-fork-selector', onOpenFork)
  }, [setForkOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const bindings = readShortcutBindings()
      if (matchShortcut(event, bindings.commandPalette)) {
        event.preventDefault()
        setCommandPaletteOpen(true)
        return
      }
      if (matchShortcut(event, bindings.shortcuts)) {
        event.preventDefault()
        setShortcutsOpen(true)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  useEffect(() => {
    const onZoomKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const dir = matchUiZoomShortcut(event)
      if (dir === null) return
      if (isInsideOwnZoomScope(event.target) || isInsideOwnZoomScope(document.activeElement)) return
      event.preventDefault()
      stepUiZoom(dir, 'shortcut')
    }
    const onZoomWheel = createUiZoomWheelHandler((dir) => stepUiZoom(dir, 'wheel'))
    window.addEventListener('keydown', onZoomKey)
    window.addEventListener('wheel', onZoomWheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', onZoomKey)
      window.removeEventListener('wheel', onZoomWheel)
    }
  }, [])

  useEffect(() => {
    markExtensionNotifyAppReady()
    useExtensionUIStore.getState().resetForSessionContext()
    void ensureWorkspaceWorkerOnBoot()
    void hydrateThemeFromSettings().catch(logFailure('theme hydration'))
    void hydrateCustomThemeFromSettings().catch(logFailure('custom theme hydration'))
    void hydrateCustomCssOverrideFromSettings().catch(logFailure('custom CSS hydration'))
    void hydrateSnippetsFromDisk().catch(logFailure('CSS snippets hydration'))
    void hydrateBackgroundFromSettings().catch(logFailure('background hydration'))
    applyUiZoom(readUiZoom(), 'init')
  }, [])

  useEffect(() => watchSystemTheme(), [])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // Right-panel prefs load in the workspace effect below (it also runs on mount).
      void ipcClient
        .invoke('settings.get', { key: 'timelineMaxAutoExpandedTools' })
        .then((res) => {
          const raw = res?.settings?.timelineMaxAutoExpandedTools
          useUIStore
            .getState()
            .setTimelineMaxAutoExpandedTools(normalizeTimelineMaxAutoExpandedTools(raw))
        })
        .catch(logFailure('timelineMaxAutoExpandedTools load'))
      void ipcClient
        .invoke('settings.get', { key: 'timelineVisibleTurns' })
        .then((res) => {
          useUIStore.getState().setTimelineVisibleTurns(normalizeTimelineVisibleTurns(res?.settings?.timelineVisibleTurns))
        })
        .catch(logFailure('timelineVisibleTurns load'))
      void ipcClient
        .invoke('settings.get', { key: 'timelineUserMessageStyle' })
        .then((res) => {
          const style = normalizeTimelineUserMessageStyle(res?.settings?.timelineUserMessageStyle)
          useUIStore.getState().setTimelineUserMessageStyle(style)
          applyUserMessageStyleToDocument(style)
        })
        .catch(logFailure('timelineUserMessageStyle load'))
      void ipcClient
        .invoke('settings.get', { key: 'uiCustomization' })
        .then((res) => {
          const cfg = normalizeUiCustomization(res?.settings?.uiCustomization)
          useUIStore.getState().setUiCustomization(cfg)
          applyUiCustomizationToDocument(cfg)
        })
        .catch(logFailure('uiCustomization load'))
      prefetchAvailableModels()
      // The composer menus open from a chip click; load their code ahead so the first open is instant.
      window.setTimeout(() => {
        void import('@renderer/features/composer/model-picker')
        void import('@renderer/features/composer/thinking-picker')
      }, 1500)
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  useEffect(() => {
    activateAdapterWorkspace(currentWorkspace)
    invalidateRightPanelCatalog()
    let active = true
    void loadNormalizedRightPanelPrefs().then(({ catalog, prefs, order }) => {
      if (active) applyRightPanelRuntime(catalog, prefs, order)
    }).catch(logFailure('right panel prefs load'))
    return () => { active = false }
  }, [currentWorkspace, applyRightPanelRuntime])

  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') {
        void revalidateActiveAdapterCatalog().catch(() => {})
      }
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    const isWslUnc = /^\\\\wsl(?:\.localhost|\$)[\\/]/i.test(currentWorkspace || '')
    const timer = isWslUnc ? null : window.setInterval(check, 30_000)
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      if (timer !== null) window.clearInterval(timer)
    }
  }, [currentWorkspace])

  useEffect(() => {
    const unsubEvents = onAppEvent((event) => {
      if (event.type === 'sdk-runtime-changed' || event.type === 'adapter-catalog-changed') {
        invalidateAdapterSnapshots()
        invalidateRightPanelCatalog()
        const workspace = useUIStore.getState().currentWorkspace
        void loadNormalizedRightPanelPrefs().then(({ catalog, prefs, order }) => {
          if (useUIStore.getState().currentWorkspace === workspace) useUIStore.getState().applyRightPanelRuntime(catalog, prefs, order)
        }).catch(logFailure('right panel prefs reload'))
        if (event.type === 'sdk-runtime-changed') void handleSdkRuntimeChanged()
        return
      }
      if (event.type === 'remote-settings-changed') {
        if (event.key === 'capabilities') void import('@renderer/lib/session-capabilities').then((m) => m.reloadSessionCapabilities())
        if (event.key === 'purge') void import('@renderer/lib/agent-purge-store').then((m) => m.loadAgentPurgeState(true))
        if (event.key === 'rewound' && event.sessionFile) {
          // A phone rewound a session: if it is on screen, rebuild it from disk on the new branch.
          const rewound = event.sessionFile
          void import('@renderer/lib/session-file-key').then(({ sessionFilesEqual }) => {
            if (!sessionFilesEqual(useUIStore.getState().historySessionFile, rewound)) return
            void import('@renderer/lib/reload-current-session-data').then((m) => m.reloadCurrentSessionData())
          })
        }
        if (event.key === 'sessions' && event.workspaceId) {
          const workspaceIds = [event.workspaceId]
          void import('@renderer/lib/refresh-workspace-session-lists').then((m) => m.refreshWorkspaceSessionLists({ workspaceIds }))
        }
        return
      }
      useUIStore.getState().processEvent(event)
    })
    void import('@renderer/lib/session-worker-sync').then(({ fetchWorkerLiveSnapshot }) => {
      fetchWorkerLiveSnapshot()
        .then((snap) => useUIStore.getState().setWorkerLiveSnapshot(snap))
        .catch(logFailure('worker live snapshot'))
    })
    const unsubExit = onWorkerExit((info) => {
      console.warn('Worker exited:', info)
      const store = useUIStore.getState()
      clearExitedSessionRuntime(
        info,
        store.setSessionRuntimeRunning,
        store.setCompactingSession,
      )
      if (info.sessionFile) store.setRetryingSession(info.sessionFile, null)
    })
    const unsubNotify = onNotificationOpenSession((payload) => {
      void handleNotificationOpenSession(payload)
    })
    // Settings → Usage: a session row or request log opens that session (and optionally scrolls to entryId).
    const onOpenSession = (e: Event) => {
      const d = (e as CustomEvent<{ workspaceId?: string; sessionFile?: string; entryId?: string }>).detail
      setView('main')
      setMainPage('chat')
      void handleNotificationOpenSession({ ok: true, workspaceId: d?.workspaceId, sessionFile: d?.sessionFile }).then(
        () => {
          if (d?.entryId && !d.entryId.startsWith('@line:')) {
            requestTimelineViewEntry(d.entryId)
          }
        },
      )
    }
    const onOpenSettingsPage = () => setView('settings')
    const onOpenLiveStudio = (e: Event) => {
      const d = (e as CustomEvent<{ theme?: import('@shared/custom-theme').CustomTheme }>).detail
      setStudioSeedTheme(d?.theme)
      setView('main')
      setStudioOpen(true)
    }
    window.addEventListener('pi-desktop:open-session', onOpenSession)
    const onOpenShortcuts = () => setShortcutsOpen(true)
    window.addEventListener('pi-desktop:open-shortcuts', onOpenShortcuts)
    window.addEventListener('pi-desktop:open-settings-page', onOpenSettingsPage)
    window.addEventListener('pi-desktop:open-live-theme-studio', onOpenLiveStudio)
    return () => {
      window.removeEventListener('pi-desktop:open-session', onOpenSession)
      window.removeEventListener('pi-desktop:open-shortcuts', onOpenShortcuts)
      window.removeEventListener('pi-desktop:open-settings-page', onOpenSettingsPage)
      window.removeEventListener('pi-desktop:open-live-theme-studio', onOpenLiveStudio)
      unsubEvents()
      unsubExit()
      unsubNotify()
    }
  }, [setWorkspace])

  useEffect(() => {
    if (pendingExtensionConfig) {
      setView('settings')
    }
  }, [pendingExtensionConfig])

  const currentSessionId = useUIStore((s) => s.currentSessionId)
  const sessions = useUIStore((s) => s.sessions)
  const timelineItemCount = useUIStore((s) => s.timelineItems.length)
  const historyLoading = useUIStore((s) => s.historyLoading)
  const [sidebarReloading, setSidebarReloading] = useState(false)

  const handleOpenProject = async () => {
    if (!window.piDesktop) {
      console.error('piDesktop not available')
      return
    }
    try {
      const res = await window.piDesktop.invoke('ipc:dialog:openDirectory')
      if (res?.path) {
        setMainPage('chat')
        await activateWorkspace(res.path, { preferHome: true })
      }
    } catch (e) {
      console.error('[App] Failed to open project:', e)
    }
  }

  const fileChanges = useUIStore((s) => s.fileChanges)
  const { gitData } = useReviewGitData({
    enabled: !!currentWorkspace,
    workspace: currentWorkspace,
    worktreeChangeSignal: fileChanges,
  })
  const navSuppressed = usePanelNavigationSuppression(`${currentWorkspace || ''}::${historySessionFile || ''}`)
  const PANELS = buildAllRightPanelTabs(
    rightPanelCatalog,
    t,
    rightPanelOrder,
    gitData?.isRepo === false ? ['review'] : undefined,
  )

  const isHomeMode =
    !currentSessionId && timelineItemCount === 0 && !ephemeralSandboxDraft && !historyLoading
  const showHome = (isHomeMode || ephemeralSandboxDraft) && view === 'main'

  const activeSessionTitle = useMemo(() => {
    if (showHome || !currentSessionId) return undefined
    const matched = sessions.find((s) => s.sessionId === currentSessionId)
    return matched?.title?.trim() || undefined
  }, [showHome, currentSessionId, sessions])

  const gitDiffStat = useMemo(() => {
    if (!gitData || gitData.isRepo === false) return null
    const { additions, deletions } = countUnifiedDiffLines(gitData.raw, gitData.stagedRaw)
    return {
      files: gitData.files.length,
      additions,
      deletions,
    }
  }, [gitData])

  const handleReloadAll = async () => {
    if (sidebarReloading) return
    setSidebarReloading(true)
    try {
      const r = await reloadCurrentSessionData()
      if (r.ok) toast.success(t('common:sessionReload.success'))
      else toast.error(r.error || t('common:sessionReload.failed'))
    } finally {
      setSidebarReloading(false)
    }
  }

  const paletteAndShortcuts = (
    <>
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onOpenSettings={() => setView('settings')}
        onOpenSessionTree={canUseTree ? () => setTreeOpen(true) : undefined}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />
      <ShortcutsHelpSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </>
  )

  if (view === 'settings') {
    return (
      <ErrorBoundary>
        <div
          className="app-viewport flex flex-col overflow-hidden text-foreground"
          style={{ background: 'var(--surface-frame)' }}
        >
          <TopBar
            onBack={() => {
              useUIStore.getState().requestExtensionConfig(null)
              setView('main')
              void refreshComposerRunDisplay()
            }}
            title={t('settings:title')}
          />
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <ErrorBoundary label="settings">
              <Suspense fallback={<ShellSuspenseFallback label={t('common:loadingSettings')} />}>
                <SettingsPage />
              </Suspense>
            </ErrorBoundary>
          </div>
        </div>
        {paletteAndShortcuts}
        <UiZoomHud />
        <AppToaster />
        <GlobalTooltipHost />
        <AppUpdateHost />
        <CloseDecisionDialog />
        <CliDialogs />
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <div
        className="app-viewport flex flex-col overflow-hidden text-foreground"
        style={{ background: 'var(--surface-frame)' }}
      >
        <ImmersiveChrome
          projectName={projectName}
          onOpenSettings={() => setView('settings')}
          onReloadAll={() => void handleReloadAll()}
          reloading={sidebarReloading}
        />
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <LeftActivityRail
            directoryOpen={mainPage === 'plugins'}
            onOpenSettings={() => setView('settings')}
            onReloadAll={() => void handleReloadAll()}
            reloading={sidebarReloading}
            hasGitRepo={gitData?.isRepo !== false}
            diffCount={gitDiffStat?.files ?? 0}
          />
          <MainLayoutShell
            left={
              <Sidebar>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <ProjectSidebar
                    onOpenProject={handleOpenProject}
                    openProjectLabel={t('sidebar.openProject')}
                    activeMainPage={mainPage}
                    onSelectMainPage={setMainPage}
                  />
                </div>
                <SidebarActiveSessionsDrawer />
              </Sidebar>
            }
            center={
              mainPage === 'plugins' ? (
                <MainColumnWithTimelineScroll className="h-full">
                  <Suspense fallback={<ShellSuspenseFallback label={t('common:loading')} />}>
                    <PluginsHubPage />
                  </Suspense>
                </MainColumnWithTimelineScroll>
              ) : (
                <SplitView>
                  <MainColumnWithTimelineScroll className="h-full">
                    <MainChatHeader
                      projectName={projectName}
                      sessionTitle={activeSessionTitle}
                      gitBranch={gitData?.isRepo !== false ? gitData?.branch : undefined}
                      gitDiffStat={gitDiffStat}
                      isHome={showHome}
                      onForkCurrent={
                        currentSessionId && historySessionFile && currentWorkspace
                          ? () => {
                              setForkSource({
                                sessionFile: historySessionFile,
                                workspacePath: currentWorkspace,
                              })
                              setForkOpen(true)
                            }
                          : undefined
                      }
                    />
                    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                      {showHome ? (
                        <Suspense fallback={<ShellSuspenseFallback label={t('common:loading')} />}>
                          <ProjectHomeView />
                        </Suspense>
                      ) : (
                        <Timeline />
                      )}
                      <ComposerDock heroMode={showHome}>
                        {/* The agent waiting on the user in their Chrome: answerable right above the composer. */}
                        <HelpBar activeTabId={null} where="chrome" className="mb-2 rounded-lg border" />
                        <Composer />
                      </ComposerDock>
                      {!showHome ? <TimelineScrubber /> : null}
                    </div>
                  </MainColumnWithTimelineScroll>
                </SplitView>
              )
            }
            right={mainPage === 'plugins' ? null : (
              <RightPanel>
                <RightDock
                  panels={PANELS}
                  catalog={rightPanelCatalog}
                  rightPanelHidden={rightPanelHidden}
                  navSuppressed={navSuppressed}
                />
              </RightPanel>
            )}
            bottom={<TerminalDrawer />}
            bottomOpen={terminalOpen}
            bottomHeight={terminalHeight}
          />
        </div>
        <StatusBar />
      </div>
      <AppToaster />
      <UiZoomHud />
      <GlobalTooltipHost />
      <ExtensionUIHost />
      <AppUpdateHost />
      <CloseDecisionDialog />
      <CliDialogs />
      {paletteAndShortcuts}
      <Suspense fallback={null}>
        {modelPickerOpen && <ModelPicker />}
        {thinkingPickerOpen && <ThinkingPicker />}
        {treeOpen && <SessionTreeOverlay open={treeOpen} onClose={() => setTreeOpen(false)} />}
        {forkOpen && (
          <SessionForkOverlay
            open={forkOpen}
            source={forkSource}
            onClose={() => {
              setForkOpen(false)
              setForkSource(undefined)
            }}
          />
        )}
        {studioOpen && (
          <LiveThemeStudio
            open={studioOpen}
            initialTheme={studioSeedTheme}
            onClose={() => setStudioOpen(false)}
          />
        )}
      </Suspense>
    </ErrorBoundary>
  )
}
