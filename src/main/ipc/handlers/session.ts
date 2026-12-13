import { configStore } from '../../config-store'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'
import { workerManager } from '../../worker-manager'
import { workbenchReferences } from '../../workbench-reference-index'
import { listRewindCheckpoints } from '../../pi-rewind-read'
import { listMessageAnchorsFromSessionFile } from '../../session-branch-anchors'
import { readSessionIdFromFile } from '../../session-file-meta'
import { resolvePreparedSessionFile } from '../../session-prepare'
import { clearSessionDisplayName, resolveSessionListTitle } from '../../session-display-names'
import { editPiSessionMessageOnDisk } from '../../session-edit-message'
import { renamePiSessionOnDisk } from '../../rename-pi-session'
import {
  bindSandboxSession,
  isSandboxWorkspacePath,
  renameSandboxWorkspace,
} from '../../sandbox-workspaces'
import {
  ensureWorkerSessionBound,
  getPendingWorkerSessionFile,
  setPendingEphemeralSandboxDraft,
  setPendingWorkerSessionFile,
} from '../../session-bind-state'
import { setVisibleSessionFile } from '../../completion-notification-events'
import { sessionPreviewProcess } from '../../session-preview-process'
import { inheritPurgedSession, removePurgedSession } from '../../agent-purge-service'
import { invalidateKnownRemoteProjects } from '../../remote-project-registry'
import { remoteTap } from '../../remote/tap'
import { listForkCandidatesFromSessionFile } from '../../session-fork-candidates'
import { getSessionLeafOverride, setSessionLeafOverride } from '../../session-leaf-override'
import { bumpPromptAbortEpoch } from '../../prompt-abort-epoch'
import type { SessionOnDiskRow } from '../sdk-session'
import { sessionPreviewText } from '@shared/session-preview-text'
import type { PiSessionMessage } from '@shared/worker-message'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import {
  sessionCompactSchema,
  sessionDeleteSchema,
  sessionEditMessageSchema,
  sessionExportSchema,
  sessionGetMessagesSchema,
  sessionNavigateTreeSchema,
  sessionNewSchema,
  sessionPrepareSchema,
  sessionTreeSchema,
} from '../schemas'
import { authorizeTrustedSessionFile } from '../../trusted-workspace'
import { errorMessage } from '@shared/error-message'
import { uniqueWorkspacePaths, workspacePathsEqual } from '@shared/workspace-path'
import { replaceRecentProjectInPlace, workspaceRealPathsEqual } from '../../recent-projects'
import { wslPathToWindows } from '@shared/wsl-path'
import { getAgentRuntimeConfig } from '../../wsl/runtime-config'

/** Rows from the WSL preview arrive over JSON stdio, so dates may be ISO strings (or numbers). */
function timeMs(value: unknown): number {
  if (value instanceof Date) return value.getTime() || 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Date.parse(value) || 0
  return 0
}

export function registerSessionHandlers(): void {
  registerHandler('ipc:session.list', async (req) => {
    const workspaceId = req.workspaceId || workerManager.cwd || configStore.get('currentProject') || ''
    if (workspaceId && req.refresh === true) {
      await sessionPreviewProcess.invalidateListSessions(workspaceId)
    }
    const sessions = workspaceId ? await sessionPreviewProcess.listSessions(workspaceId) : []
    const runtime = getAgentRuntimeConfig()
    const ownedSessions = sessions.filter((s) => {
      if (!s.cwd || workspacePathsEqual(s.cwd, workspaceId)) return true
      return runtime.mode === 'wsl' && !!runtime.distro
        && workspacePathsEqual(wslPathToWindows(runtime.distro, s.cwd), workspaceId)
    })
    const formatted = ownedSessions.map((s: SessionOnDiskRow) => {
      const preview = sessionPreviewText(s.firstMessage || '')
      return {
        sessionId: s.id,
        sessionFile: s.path,
        // Forks list flat with a "forked from" note; only subagent children nest under a parent.
        parentSessionFile: s.forked ? undefined : s.parentSessionPath,
        forkedFromSessionFile: s.forked ? s.parentSessionPath : undefined,
        workspaceId,
        title: resolveSessionListTitle(
          s.path,
          preview.slice(0, 60) || s.id.slice(0, 8),
          s.name,
        ),
        firstMessage: preview.slice(0, 120),
        createdAt: timeMs(s.created),
        updatedAt: timeMs(s.modified),
        messageCount: s.messageCount || 0,
        modelId: '',
        status: 'idle' as const,
      }
    })
    return { sessions: formatted }
  })

  registerHandler('ipc:session.open', async (req) => {
    const sessionId = req.sessionId
    if (req.sessionFile) {
      setPendingWorkerSessionFile(req.sessionFile)
      workerManager.focusExistingSession(req.sessionFile)
    }
    return {
      session: {
        sessionId,
        workspaceId: workerManager.cwd || '',
        title: '',
        createdAt: 0,
        updatedAt: 0,
        modelId: '',
        status: 'idle' as const,
      },
    }
  })

  registerHandler('ipc:session.setPendingBind', async (req) => {
    const sessionFile = req.sessionFile ?? null
    setPendingWorkerSessionFile(sessionFile)
    if (sessionFile) {
      const hasLiveSlot = workerManager.focusExistingSession(sessionFile)
      // Eagerly load only when the session already has a live worker slot so the
      // composer model/context refresh from the correct runtime state after switching.
      // Otherwise defer to first-prompt lazy load — never block UI switching on a
      // WSL worker fork (which takes seconds).
      if (hasLiveSlot && workerManager.isRunning && workerManager.cwd) {
        try {
          await workerManager.loadSession(sessionFile)
        } catch (e) {
          console.warn('[session.setPendingBind] loadSession failed:', e)
        }
      }
    }
    return { ok: true }
  })

  registerHandler('ipc:session.setVisible', async (req) => {
    setVisibleSessionFile(typeof req.sessionFile === 'string' ? req.sessionFile : null)
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:session.prepare', sessionPrepareSchema, async (req) => {
    const sessionFile = req.sessionFile
    if (!sessionFile) {
      if (req.bind !== false) setPendingWorkerSessionFile(null)
      return { bound: false, sessionId: null as string | null }
    }
    if (req.bind !== false) setPendingWorkerSessionFile(sessionFile)
    const prepared = await resolvePreparedSessionFile(sessionFile, (workspaceId) =>
      sessionPreviewProcess.listSessions(workspaceId),
    )
    if (req.bind !== false && prepared?.sessionFile && prepared.sessionFile !== sessionFile) {
      setPendingWorkerSessionFile(prepared.sessionFile)
    }
    const runtime = getAgentRuntimeConfig()
    return {
      bound: false,
      sessionId: prepared?.sessionId ?? null,
      sessionFile: prepared?.sessionFile ?? sessionFile,
      workspaceId: prepared?.cwd
        ? (runtime.mode === 'wsl'
          ? wslPathToWindows(runtime.distro, prepared.cwd)
          : prepared.cwd)
        : null,
    }
  })

  registerHandler('ipc:session.setEphemeralDraft', async (req) => {
    setPendingEphemeralSandboxDraft(!!req.active)
    if (req.active) setPendingWorkerSessionFile(null)
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:session.tree', sessionTreeSchema, async (req) => {
    const requestedSessionFile = req.sessionFile
    const authorized = requestedSessionFile
      ? await authorizeTrustedSessionFile(req.workspaceId, requestedSessionFile)
      : null
    if (authorized && !authorized.ok) {
      return { nodes: [], leafId: null, error: authorized.error }
    }
    const cwd = authorized?.cwd || workerManager.cwd || configStore.get('currentProject') || process.cwd()
    let sessionFile = authorized?.sessionFile
    let workerSessionFile: string | undefined
    let leafOverride: string | null | undefined
    if (sessionFile) leafOverride = getSessionLeafOverride(sessionFile)
    if (workerManager.isRunning) {
      try {
        const st = sessionFile
          ? await workerManager.getState(sessionFile).catch(() => null)
          : await workerManager.getState().catch(() => null)
        workerSessionFile = (st as { sessionFile?: string } | null)?.sessionFile
        if (!sessionFile) sessionFile = workerSessionFile
        if (leafOverride === undefined && st && 'leafId' in (st || {})) {
          leafOverride = ((st as { leafId?: string | null }).leafId) ?? null
        }
      } catch {
        /* disk tree still works */
      }
    }
    if (sessionFile) {
      try {
        const r = await sessionPreviewProcess.getTree({
          sessionFile,
          cwd,
          leafId: leafOverride,
        })
        if (r.nodes.length === 0 && workerManager.hasLiveSessionWorker(sessionFile)) {
          const liveTree = await workerManager.getSessionTree(sessionFile).catch(() => null)
          if (liveTree && !liveTree.error && liveTree.nodes.length > 0) {
            return {
              nodes: liveTree.nodes,
              leafId: liveTree.leafId,
              workerBound: true,
            }
          }
        }
        return { nodes: r.nodes, leafId: r.leafId, workerBound: workerSessionFile === sessionFile }
      } catch (e: unknown) {
        return { nodes: [], leafId: null, error: errorMessage(e) }
      }
    }
    try {
      const p = workerManager.getSessionTree()
      const timeout = new Promise<{ nodes: []; leafId: null; error: string }>((resolve) =>
        setTimeout(() => resolve({ nodes: [], leafId: null, error: 'timeout' }), 15000),
      )
      return await Promise.race([p, timeout])
    } catch (e: unknown) {
      return { nodes: [], leafId: null, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.navigateTree', sessionNavigateTreeSchema, async (req) => {
    try {
      if (req.abortIfBusy !== false && req.sessionFile) {
        bumpPromptAbortEpoch(req.sessionFile)
      }
      // Bind the *requested* session worker, then navigate on that same slot.
      // Passing sessionFile through avoids foreground-fallback / wrong-worker races.
      // Pass explicit cwd so rewind works after cold open without a pre-started Worker.
      await ensureWorkerSessionBound(
        (f, o) =>
          workerManager.loadSession(f, {
            force: o?.force,
            cwd: workerManager.resolveWorkspaceCwd() || undefined,
          }),
        { sessionFile: req.sessionFile },
      )
      if (req.sessionFile) {
        workerManager.focusExistingSession(req.sessionFile)
      }
      const result = await workerManager.navigateTree(req.targetId, {
        summarize: req.summarize === true,
        label: req.label,
        sessionFile: req.sessionFile,
        abortIfBusy: req.abortIfBusy === true,
      })
      // Persist leaf tip for disk getMessages / next loadSession (pi does not write leaf to JSONL).
      if (!result.cancelled && !result.noOp && req.sessionFile) {
        const leaf = result.leafId !== undefined ? result.leafId : req.targetId
        setSessionLeafOverride(req.sessionFile, leaf)
        remoteTap.branchMoved(req.sessionFile)
      }
      return result
    } catch (e: unknown) {
      return { cancelled: true, error: errorMessage(e) }
    }
  })

  registerHandler('ipc:session.branchAnchors', async (req) => {
    const file =
      req.sessionFile ||
      ((await workerManager.getState().catch(() => null)) as { sessionFile?: string } | null)?.sessionFile
    if (!file) return { anchors: [] }
    return { anchors: listMessageAnchorsFromSessionFile(file) }
  })

  registerHandler('ipc:rewind.checkpoints', async (req) => {
    const cwd = workerManager.cwd || configStore.get('currentProject') || ''
    if (!cwd) return { checkpoints: [] }
    let sessionId = req.sessionId as string | undefined
    if (!sessionId) {
      const state = await workerManager.getState().catch(() => null)
      sessionId = (state as { sessionId?: string } | null)?.sessionId
    }
    if (!sessionId && req.sessionFile) sessionId = (await readSessionIdFromFile(req.sessionFile)) || undefined
    return { checkpoints: (await listRewindCheckpoints(cwd, sessionId || undefined)) ?? [] }
  })

  registerHandler('ipc:rewind.runCommand', async (req) => {
    await workerManager.runExtensionCommand(String(req.text || '/rewind').trim())
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:session.getMessages', sessionGetMessagesSchema, async (req) => {
    const authorized = await authorizeTrustedSessionFile(req.workspaceId, req.sessionFile)
    if (!authorized.ok) return { items: [], totalCount: 0, error: authorized.error }
    const offset = req.offset ?? 0
    const limit = req.limit ?? 0
    // Disk-first timeline preview. NEVER spawn/ensure a worker just to read history —
    // that was the main cause of slow session switches (loadSession + dispose thrash).
    try {
      let leafId: string | null | undefined =
        typeof req.leafId === 'string'
          ? req.leafId
          : req.leafId === null
            ? null
            : getSessionLeafOverride(authorized.sessionFile)

      // If a live worker already has this session, prefer its leaf when no override.
      if (leafId === undefined) {
        try {
          const st = await workerManager.getState(authorized.sessionFile)
          if (st && 'leafId' in st && (st as { leafId?: string | null }).leafId != null) {
            leafId = (st as { leafId?: string | null }).leafId ?? null
          }
        } catch {
          /* ignore — disk path below */
        }
      }

      const disk = await sessionPreviewProcess.getMessages({
        sessionFile: authorized.sessionFile,
        cwd: authorized.cwd,
        offset,
        limit: limit || undefined,
        leafId,
      })
      return {
        items: workbenchReferences.restore(authorized.sessionFile, disk.items),
        sourceCount: disk.items.length,
        totalCount: disk.totalCount,
        sessionMeta: disk.sessionMeta,
        ...(disk.olderUserAnchors ? { olderUserAnchors: disk.olderUserAnchors } : {}),
        ...(disk.touchedFiles ? { touchedFiles: disk.touchedFiles } : {}),
      }
    } catch (e: unknown) {
      console.error('[IPC] session.getMessages failed:', e)
      return { items: [], totalCount: 0, error: errorMessage(e) || 'get_messages_failed' }
    }
  })

  registerHandlerWithSchema('ipc:session.new', sessionNewSchema, async (req) => {
    const workspaceId = req.workspaceId
    if (!workerManager.isRunning || workerManager.cwd !== workspaceId) {
      await workerManager.start(workspaceId)
    }
    setPendingWorkerSessionFile(null)
    const result = await workerManager.newSession(workspaceId)
    await sessionPreviewProcess.invalidateListSessions(workspaceId)
    const state = await workerManager.getState().catch(() => ({}))
    const sessionFile =
      result.sessionFile || (state as { sessionFile?: string })?.sessionFile
    if (isSandboxWorkspacePath(workspaceId)) {
      bindSandboxSession(workspaceId, result.sessionId, sessionFile)
    }
    remoteTap.sessionsChanged(workspaceId)
    return {
      session: {
        sessionId: result.sessionId,
        sessionFile,
        workspaceId,
        title: mainLabel(getMainUiLanguage(), 'session.newTitle'),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        modelId: '',
        status: 'idle' as const,
      },
    }
  })

  registerHandler('ipc:session.fork', async (req) => {
    const title = String(req?.title || '')
    const entryId = String(req?.entryId || req?.fromMessageId || '').trim()
    const sessionFile = String(req?.sessionFile || '').trim()
    const workspaceId = String(req?.workspaceId || workerManager.cwd || configStore.get('currentProject') || '')
    try {
      if (!entryId) {
        return {
          cancelled: false,
          error: 'missing entryId',
          session: {
            sessionId: '',
            workspaceId,
            title: title || 'Fork',
            createdAt: 0,
            updatedAt: 0,
            modelId: '',
            status: 'idle' as const,
            error: 'missing entryId',
          },
        }
      }
      if (!sessionFile) {
        return {
          cancelled: false,
          error: 'missing sessionFile',
          session: {
            sessionId: '',
            workspaceId,
            title: title || 'Fork',
            createdAt: 0,
            updatedAt: 0,
            modelId: '',
            status: 'idle' as const,
            error: 'missing sessionFile',
          },
        }
      }
      const result = await workerManager.forkSession({
        sessionFile,
        entryId,
        position: req?.position === 'at' ? 'at' : 'before',
      })
      if (result.error) {
        return {
          cancelled: false,
          error: result.error,
          session: {
            sessionId: '',
            workspaceId,
            title: title || 'Fork',
            createdAt: 0,
            updatedAt: 0,
            modelId: '',
            status: 'idle' as const,
            error: result.error,
          },
        }
      }
      if (result.cancelled) {
        return {
          cancelled: true,
          session: {
            sessionId: result.sessionId || '',
            sessionFile: result.sessionFile,
            workspaceId,
            title: title || 'Fork',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            modelId: '',
            status: 'idle' as const,
          },
        }
      }
      inheritPurgedSession(sessionFile, result.sessionFile)
      setPendingWorkerSessionFile(null)
      await sessionPreviewProcess.invalidateListSessions(workspaceId)
      remoteTap.sessionsChanged(workspaceId)
      return {
        cancelled: false,
        editorText: result.editorText,
        sessionId: result.sessionId,
        sessionFile: result.sessionFile,
        workspaceId,
        session: {
          sessionId: result.sessionId || '',
          sessionFile: result.sessionFile,
          workspaceId,
          title: title || 'Fork',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          modelId: result.model || '',
          status: 'idle' as const,
        },
      }
    } catch (e: unknown) {
      return {
        cancelled: false,
        error: errorMessage(e),
        session: {
          sessionId: '',
          workspaceId,
          title: title || 'Fork',
          createdAt: 0,
          updatedAt: 0,
          modelId: '',
          status: 'idle' as const,
          error: errorMessage(e),
        },
      }
    }
  })

  registerHandler('ipc:session.clone', async (req) => {
    const title = String(req?.title || '')
    const sessionFile = String(req?.sessionFile || '').trim()
    const workspaceId = String(req?.workspaceId || workerManager.cwd || configStore.get('currentProject') || '')
    try {
      if (!sessionFile) {
        return {
          cancelled: false,
          error: 'missing sessionFile',
          session: {
            sessionId: '',
            workspaceId,
            title: title || 'Clone',
            createdAt: 0,
            updatedAt: 0,
            modelId: '',
            status: 'idle' as const,
            error: 'missing sessionFile',
          },
        }
      }
      const result = await workerManager.cloneSession({ sessionFile })
      if (result.error) {
        return {
          cancelled: false,
          error: result.error,
          session: {
            sessionId: '',
            workspaceId,
            title: title || 'Clone',
            createdAt: 0,
            updatedAt: 0,
            modelId: '',
            status: 'idle' as const,
            error: result.error,
          },
        }
      }
      if (result.cancelled) {
        return {
          cancelled: true,
          session: {
            sessionId: result.sessionId || '',
            sessionFile: result.sessionFile,
            workspaceId,
            title: title || 'Clone',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            modelId: '',
            status: 'idle' as const,
          },
        }
      }
      inheritPurgedSession(sessionFile, result.sessionFile)
      setPendingWorkerSessionFile(null)
      await sessionPreviewProcess.invalidateListSessions(workspaceId)
      remoteTap.sessionsChanged(workspaceId)
      return {
        cancelled: false,
        sessionId: result.sessionId,
        sessionFile: result.sessionFile,
        workspaceId,
        session: {
          sessionId: result.sessionId || '',
          sessionFile: result.sessionFile,
          workspaceId,
          title: title || 'Clone',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          modelId: result.model || '',
          status: 'idle' as const,
        },
      }
    } catch (e: unknown) {
      return {
        cancelled: false,
        error: errorMessage(e),
        session: {
          sessionId: '',
          workspaceId,
          title: title || 'Clone',
          createdAt: 0,
          updatedAt: 0,
          modelId: '',
          status: 'idle' as const,
          error: errorMessage(e),
        },
      }
    }
  })

  registerHandler('ipc:session.forkCandidates', async (req) => {
    const sessionFile = String(req?.sessionFile || '').trim()
    try {
      if (!sessionFile) return { messages: [] }
      const leafId = getSessionLeafOverride(sessionFile)
      return { messages: listForkCandidatesFromSessionFile(sessionFile, leafId) }
    } catch (e: unknown) {
      return { messages: [], error: errorMessage(e) }
    }
  })

  registerHandler('ipc:session.rename', async (req) => {
    const title = (req.title || '').trim()
    if (!title) return { ok: false, title: req.title }
    const cwd = workerManager.cwd || configStore.get('currentProject') || ''
    if (req.sandboxPath && isSandboxWorkspacePath(req.sandboxPath)) {
      renameSandboxWorkspace(req.sandboxPath, title)
      invalidateKnownRemoteProjects()
      remoteTap.settingsChanged('projects')
      return { ok: true, title }
    }
    if (isSandboxWorkspacePath(cwd) && !req.sessionFile) {
      renameSandboxWorkspace(cwd, title)
      invalidateKnownRemoteProjects()
      remoteTap.settingsChanged('projects')
      return { ok: true, title }
    }
    const file = req.sessionFile as string | undefined
    if (!file) return { ok: false, title, error: 'missing sessionFile' }
    const workspaceCwd =
      (req.workspaceId as string | undefined) ||
      workerManager.cwd ||
      configStore.get('currentProject') ||
      undefined
    const r = await renamePiSessionOnDisk(file, title, workspaceCwd)
    if (!r.ok) return { ok: false, title, error: r.error || 'rename failed' }
    clearSessionDisplayName(file)
    await sessionPreviewProcess.invalidateListSessions(workspaceCwd)
    remoteTap.sessionsChanged(workspaceCwd)
    return { ok: true, title }
  })

  registerHandlerWithSchema('ipc:session.delete', sessionDeleteSchema, async (req) => {
    const authorized = await authorizeTrustedSessionFile(req.workspaceId, req.sessionFile)
    if (!authorized.ok) return { ok: false, error: authorized.error }
    const r = await workerManager.deleteSessionFile(authorized.sessionFile)
    if (r.ok) {
      clearSessionDisplayName(authorized.sessionFile)
      workbenchReferences.forget(authorized.sessionFile)
      removePurgedSession(authorized.sessionFile)
      await sessionPreviewProcess.invalidateListSessions(authorized.cwd)
      remoteTap.sessionsChanged(authorized.cwd, authorized.sessionFile)
    }
    return { ok: !!r.ok, error: r.error }
  })

  registerHandlerWithSchema('ipc:session.editMessage', sessionEditMessageSchema, async (req) => {
    const workspaceId =
      req.workspaceId || workerManager.cwd || (configStore.get('currentProject') as string | undefined) || ''
    const authorized = await authorizeTrustedSessionFile(workspaceId, req.sessionFile)
    if (!authorized.ok) return { ok: false, error: authorized.error }
    const r = await editPiSessionMessageOnDisk({
      sessionFile: authorized.sessionFile,
      entryId: req.entryId,
      text: req.text,
    })
    if (r.ok) {
      workbenchReferences.forget(authorized.sessionFile, req.entryId)
      await sessionPreviewProcess.invalidateListSessions(authorized.cwd)
      remoteTap.sessionsChanged(authorized.cwd, authorized.sessionFile)
    }
    return r
  })

  registerHandler('ipc:session.reloadFromDisk', async (req) => {
    const sessionFile =
      (req.sessionFile as string | undefined) || getPendingWorkerSessionFile() || undefined
    if (!sessionFile) return { ok: false, error: 'no session file' }
    try {
      const st = await workerManager.getState().catch(() => null)
      if (workerManager.isRunning && (st as { sessionFile?: string } | null)?.sessionFile === sessionFile) {
        await workerManager.loadSession(sessionFile)
      }
      return { ok: true, sessionFile }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) || 'reload failed' }
    }
  })

  registerHandler('ipc:project.removeRecent', async (req) => {
    const path = (req.path as string | undefined)?.trim()
    if (!path) return { ok: false, error: 'missing path' }
    const isRepositoryGroup = req.isRepositoryGroup === true
    const isSecondaryWorktree = req.isSecondaryWorktree === true
    const groupPaths = Array.isArray(req.groupPaths)
      ? (req.groupPaths as unknown[]).filter((p): p is string => typeof p === 'string' && !!p.trim())
      : []
    const siblingPaths = Array.isArray(req.siblingPaths)
      ? (req.siblingPaths as unknown[]).filter((p): p is string => typeof p === 'string' && !!p.trim())
      : []
    const removedPaths = isRepositoryGroup ? uniqueWorkspacePaths([path, ...groupPaths]) : [path]
    const beforeRecent = (configStore.get('recentProjects') || []).filter(
      (p) => typeof p === 'string' && !!p.trim() && !isSandboxWorkspacePath(p),
    )
    if (!isRepositoryGroup && (siblingPaths.length > 0 || isSecondaryWorktree) && typeof configStore.hideWorktree === 'function') {
      for (const target of removedPaths) {
        configStore.hideWorktree(target)
      }
    }
    const isRemoved = (candidate: string) => removedPaths.some((rem) => workspaceRealPathsEqual(candidate, rem))
    let nextRecent: string[]
    if (!isRepositoryGroup && siblingPaths.length > 0) {
      const hasRemainingSibling = siblingPaths.some((sib) =>
        beforeRecent.some((r) => !isRemoved(r) && workspaceRealPathsEqual(r, sib)),
      )
      if (hasRemainingSibling) {
        nextRecent = beforeRecent.filter((r) => !isRemoved(r))
      } else {
        nextRecent = replaceRecentProjectInPlace(beforeRecent, removedPaths, siblingPaths[0], workspaceRealPathsEqual)
      }
    } else {
      nextRecent = beforeRecent.filter((r) => !isRemoved(r))
    }
    configStore.set('recentProjects', nextRecent)
    const cur = configStore.get('currentProject')
    if (cur && isRemoved(cur)) {
      const next =
        (!isRepositoryGroup ? siblingPaths[0] : undefined) ||
        nextRecent.find((p) => p && !isSandboxWorkspacePath(p) && !isRemoved(p)) ||
        null
      configStore.set('currentProject', next)
    }
    invalidateKnownRemoteProjects()
    remoteTap.settingsChanged('projects')
    return {
      ok: true,
      currentProject: configStore.get('currentProject'),
      recentProjects: nextRecent,
    }
  })

  registerHandler('ipc:project.rename', async (req) => {
    const path = (req.path as string | undefined)?.trim()
    if (!path) return { ok: false, error: 'missing path' }
    const name = typeof req.name === 'string' ? req.name.trim() : ''
    const isRepositoryGroup = req.isRepositoryGroup === true
    if (typeof configStore.setProjectDisplayName === 'function') {
      configStore.setProjectDisplayName(path, name, isRepositoryGroup)
    }
    invalidateKnownRemoteProjects()
    remoteTap.settingsChanged('projects')
    return {
      ok: true,
      projectDisplayNames: configStore.get('projectDisplayNames') || {},
    }
  })

  registerHandlerWithSchema('ipc:session.compact', sessionCompactSchema, async (req) => {
    try {
      const authorized = await authorizeTrustedSessionFile(req.workspaceId, req.sessionFile)
      if (!authorized.ok) {
        return { sessionId: '', compacted: false, tokensSaved: 0, error: authorized.error }
      }
      const result = await workerManager.compactSession(authorized.sessionFile, req.customInstructions)
      return { ...result, compacted: true }
    } catch (e: unknown) {
      return { sessionId: '', compacted: false, tokensSaved: 0, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.export', sessionExportSchema, async (req) => {
    const format = String(req.format || 'json')
    const sessionFile = String(req.sessionFile || '')
    try {
      if (!sessionFile) return { content: '', format, filename: 'export', error: 'missing sessionFile' }
      if (!workerManager.isRunning) {
        return { content: '', format, filename: 'export', error: 'worker_not_ready' }
      }
      const messages = await workerManager.getMessages(sessionFile, 0, 10000)
      const items = messages.items || []
      const filename = `session-${Date.now()}.${format === 'json' ? 'json' : format === 'html' ? 'html' : 'md'}`
      if (format === 'json') {
        return { content: JSON.stringify(items, null, 2), format, filename }
      }
      if (format === 'markdown') {
        const lines = items.map((m: PiSessionMessage) => {
          const role = m.role || 'unknown'
          const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')
          return `### ${role}\n\n${content}\n`
        })
        return { content: lines.join('\n---\n\n'), format, filename }
      }
      if (format === 'html') {
        const body = items
          .map((m: PiSessionMessage) => {
            const role = m.role || 'unknown'
            const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')
            return `<div><strong>${role}</strong><p>${String(content).replace(/</g, '&lt;')}</p></div>`
          })
          .join('\n')
        return { content: `<!DOCTYPE html><html><body>${body}</body></html>`, format, filename }
      }
      return { content: '', format, filename, error: 'unsupported format' }
    } catch (e: unknown) {
      return { content: '', format, filename: 'export', error: errorMessage(e) }
    }
  })
}
