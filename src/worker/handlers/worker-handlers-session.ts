import { refreshAgentContext } from '../session-context-refresh.js'
import { applySessionMessageEditToEntry, type EditableMessageRole } from '@shared/session-message-edit'
import { rewriteSessionMessageFileAtomically } from '@shared/session-message-edit-io'
import { sessionTreePreview, type PiSessionMessage } from '@shared/worker-message'
import { buildTimelinePageFromSessionFile, sessionTimelineError } from '@shared/session-jsonl-timeline'
import { projectTimelineItems } from '@shared/timeline-projection'
import { toolCallDetailFromPi } from '@shared/tool-call-detail'
import { errorMessage } from '@shared/error-message'
import type { SettingsManager } from '@earendil-works/pi-coding-agent'
import { sessionFilePathsEqual } from '@shared/session-file-path'
import { extractBranchTouchedFiles, timelineItemsFromBranchPath } from '../worker-timeline.js'
import { backgroundExitMessageTypes } from '../../extension-compat/status-bar-adapters.js'
import { boundThinkingLevel } from '../worker-model-thinking.js'
import type { WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import {
  st,
  initSession,
  switchOrLoadSession,
  runtimeNewSession,
  runtimeFork,
  isSessionBusy,
  baseEvent,
  emit,
  emitSessionModelState,
  currentSessionModelKey,
  listSessions,
  availableThinkingLevels,
} from '../worker-runtime.js'



function currentModelFallbackMessage(): string | undefined {
  const message = String(st.runtime?.modelFallbackMessage || '').trim()
  return message || undefined
}

export async function handleSetmodel(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const provider = String(msg.provider ?? '')
  const modelId = String(msg.modelId ?? '')
  if (!st.session) {
    reply({ type: 'error', error: 'Worker session not started' })
    return
  }
  // 会话内切模型只影响当前会话：SDK 的 session.setModel 会同时改写全局默认模型
  // （settingsManager.setDefaultModelAndProvider），会话 JSONL 已按会话持久化模型，
  // 全局默认应只由设置页修改——切完立刻还原。
  const settingsManager: SettingsManager | null = st.session.settingsManager ?? null
  const prevDefault =
    settingsManager && typeof settingsManager.getDefaultProvider === 'function'
      ? { provider: settingsManager.getDefaultProvider(), model: settingsManager.getDefaultModel() }
      : null
  const restoreGlobalDefault = () => {
    if (!settingsManager || !prevDefault?.model) return
    const current = { provider: settingsManager.getDefaultProvider(), model: settingsManager.getDefaultModel() }
    if (current.model !== prevDefault.model || current.provider !== prevDefault.provider) {
      settingsManager.setDefaultModelAndProvider(prevDefault.provider ?? '', prevDefault.model)
    }
  }
  try {
    const model = st.modelRuntime?.getModel(provider, modelId)
    if (!model) {
      reply({ type: 'error', error: `MODEL_NOT_FOUND: ${provider}/${modelId}` })
      return
    }
    await st.session.setModel(model as Parameters<typeof st.session.setModel>[0])
    restoreGlobalDefault()
    const actualModel = currentSessionModelKey()
    if (actualModel !== `${provider}/${modelId}`) {
      reply({ type: 'error', error: `MODEL_NOT_CONFIRMED: ${actualModel || 'unknown'}` })
      return
    }
    // Model bound to a thinking level (Settings → Models / picker "remember for this model").
    const bound = boundThinkingLevel(provider, modelId)
    if (bound && bound !== st.session.thinkingLevel) setSessionThinkingPreservingDefault(bound)
    const leafId =
      typeof st.session.sessionManager?.getLeafId === 'function'
        ? (st.session.sessionManager.getLeafId() ?? null)
        : undefined
    emit({ ...baseEvent(), type: 'run', phase: 'state', model: actualModel, thinkingLevel: st.session.thinkingLevel, availableThinkingLevels: availableThinkingLevels() })
    reply({ type: 'setModel-done', modelId: actualModel, ...(leafId !== undefined ? { leafId } : {}) })
  } catch (e: unknown) {
    // setModel 在写默认之后才可能抛错（如 setThinkingLevel 重钳制）：同样还原默认。
    restoreGlobalDefault()
    const message = errorMessage(e)
    console.error('[Worker] setModel failed:', e)
    reply({ type: 'error', error: message })
  }
}


/**
 * 与 handleSetmodel 同理：SDK 的 setThinkingLevel 会同时改写全局默认思考级别
 * （setDefaultThinkingLevel），会话 JSONL 已按会话持久化——只还原全局默认。
 */
function setSessionThinkingPreservingDefault(level: string): void {
  const settingsManager: SettingsManager | null = st.session?.settingsManager ?? null
  const prevLevel =
    settingsManager && typeof settingsManager.getDefaultThinkingLevel === 'function'
      ? settingsManager.getDefaultThinkingLevel()
      : undefined
  st.session?.setThinkingLevel(level as Parameters<NonNullable<typeof st.session>['setThinkingLevel']>[0])
  if (
    settingsManager &&
    prevLevel !== undefined &&
    settingsManager.getDefaultThinkingLevel() !== prevLevel
  ) {
    settingsManager.setDefaultThinkingLevel(prevLevel)
  }
}

export async function handleSetthinkinglevel(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        setSessionThinkingPreservingDefault(String(msg.level ?? ''))
        const leafId =
          typeof st.session?.sessionManager?.getLeafId === 'function'
            ? (st.session.sessionManager.getLeafId() ?? null)
            : undefined
        if (st.session) {
          const modelStr = currentSessionModelKey()
          emit({ ...baseEvent(), type: 'run', phase: 'state', model: modelStr, thinkingLevel: st.session.thinkingLevel, availableThinkingLevels: availableThinkingLevels() })
        }
        reply({ type: 'setThinkingLevel-done', ...(leafId !== undefined ? { leafId } : {}) })
        return
}


export async function handleNewsession(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          if (isSessionBusy()) {
            reply({ type: 'error', error: 'SESSION_BUSY' })
            return
          }
          // initSession already created a blank session; replacing it would trigger switch guards.
          if (st.promptSent) {
            const result = await runtimeNewSession()
            if (result.cancelled) {
              reply({ type: 'error', error: 'SESSION_NEW_CANCELLED' })
              return
            }
          } else if (!st.session) {
            await initSession(st.currentCwd || process.cwd())
          }
          st.promptSent = false
          reply({
            type: 'newSession-done',
            sessionId: st.currentSessionId,
            sessionFile: st.session?.sessionFile,
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: `newSession failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleListsessions(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        const sessions = await listSessions(msg.cwd || st.currentCwd)
        reply({ type: 'listSessions-done', sessions })
        return
}


const METADATA_ONLY_ENTRY_TYPES = new Set([
  'model_change',
  'thinking_level_change',
  'session_info',
  'label',
])

function isOnlyMetadataAheadOfLeaf(
  sm: NonNullable<typeof st.session>['sessionManager'],
  targetLeafId: string | null,
): boolean {
  const currentLeafId = sm.getLeafId?.() ?? null
  if (currentLeafId === targetLeafId) return true
  const branch = typeof sm.getBranch === 'function' ? (sm.getBranch() as Array<{ id?: string; type?: string }>) : null
  if (!Array.isArray(branch) || branch.length === 0) return false
  if (targetLeafId === null) {
    return branch.every((entry) => typeof entry?.type === 'string' && METADATA_ONLY_ENTRY_TYPES.has(entry.type))
  }
  const idx = branch.findIndex((entry) => entry?.id === targetLeafId)
  if (idx < 0) return false
  const tail = branch.slice(idx + 1)
  return tail.length > 0 && tail.every((entry) => typeof entry?.type === 'string' && METADATA_ONLY_ENTRY_TYPES.has(entry.type))
}

function applyLeafOverrideToLiveSession(leafId: string | null | undefined): void {
  // Rebinding a running session must not discard its newly appended prompt or tool results.
  if (leafId === undefined || !st.session || isSessionBusy()) return
  try {
    const sm = st.session.sessionManager
    // Do not roll back over freshly appended model_change / thinking_level_change metadata
    // when a stale pre-setModel leaf override arrives (e.g. rewind -> change model -> send).
    if (isOnlyMetadataAheadOfLeaf(sm, leafId)) return
    if (leafId === null) {
      sm.resetLeaf?.()
    } else if (typeof leafId === 'string' && leafId.length > 0) {
      // branch() only moves the in-memory tip; agent messages must follow.
      sm.branch(leafId)
    }
    const ctx = sm.buildSessionContext?.()
    if (ctx?.messages) refreshAgentContext(st.session as never, ctx.messages)
  } catch (e) {
    console.error('[Worker] applyLeafOverride failed:', e)
  }
}

export async function handleLoadsession(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const targetFile = msg.sessionFile as string
          const force = msg.force === true
          const leafOverride =
            typeof msg.leafId === 'string'
              ? msg.leafId
              : msg.leafId === null
                ? null
                : undefined
          // Path-normalize: UI / pool keys often differ by slash or drive case from pi's sessionFile.
          // Strict === caused dispose+reopen thrash and worker-exit during rewind.
          if (st.session && sessionFilePathsEqual(st.session.sessionFile, targetFile)) {
            applyLeafOverrideToLiveSession(leafOverride)
            const modelStr = currentSessionModelKey()
            reply({
              type: 'loadSession-done',
              sessionId: st.currentSessionId,
              model: modelStr,
              thinkingLevel: st.session.thinkingLevel,
              leafId: st.session.sessionManager.getLeafId?.() ?? null,
              modelFallbackMessage: currentModelFallbackMessage(),
            })
            return
          }
          const busy =
            !force &&
            st.session &&
            isSessionBusy() &&
            st.session.sessionFile &&
            !sessionFilePathsEqual(st.session.sessionFile, targetFile)
          if (busy) {
            reply({
              type: 'error',
              error: 'WORKER_AGENT_BUSY',
              busySessionFile: st.session!.sessionFile,
            })
            return
          }
          st.agentTurnActive = false
          await switchOrLoadSession(String(msg.sessionFile ?? ''), leafOverride)
          st.promptSent = true
          const modelStr = currentSessionModelKey()
          reply({
            type: 'loadSession-done',
            sessionId: st.currentSessionId,
            model: modelStr,
            thinkingLevel: st.session?.thinkingLevel,
            leafId: st.session?.sessionManager.getLeafId?.() ?? null,
            modelFallbackMessage: currentModelFallbackMessage(),
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: `loadSession failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleSessionrenamefile(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const file = msg.sessionFile as string
          const title = String(msg.title || '').trim()
          if (!file || !title) {
            reply({ type: 'sessionRenameFile-done', ok: false, error: 'missing file or title' })
            return
          }
          if (st.session && sessionFilePathsEqual(st.session.sessionFile, file)) {
            st.session.setSessionName(title)
          } else {
            const sm = st.sdk!.SessionManager.open(file, undefined, st.currentCwd)
            sm.appendSessionInfo(title)
          }
          reply({ type: 'sessionRenameFile-done', ok: true, title })
        } catch (e: unknown) {
          reply({ type: 'sessionRenameFile-done', ok: false, error: errorMessage(e) })
        }
        return
}


export async function handleSessioneditmessage(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const file = String(msg.sessionFile ?? '').trim()
          const entryId = String(msg.entryId ?? '').trim()
          const text = typeof msg.text === 'string' ? msg.text : ''
          if (!file || !entryId) {
            reply({ type: 'sessionEditMessage-done', ok: false, error: 'missing_params' })
            return
          }

          const ownsLive = !!st.session && sessionFilePathsEqual(st.session.sessionFile, file)
          if (ownsLive && isSessionBusy()) {
            reply({ type: 'sessionEditMessage-done', ok: false, error: 'SESSION_BUSY' })
            return
          }

          const fs = await import('node:fs')
          if (ownsLive && st.session) {
            const sm = st.session.sessionManager
            const smInternal = sm as unknown as {
              setSessionFile?: (p: string) => void
              fileEntries?: unknown[]
              _rewriteFile?: () => void
              _buildIndex?: () => void
              flushed?: boolean
            }
            const liveFile = st.session.sessionFile || file
            const prevLeafId = sm.getLeafId?.() ?? null
            let role: EditableMessageRole | undefined

            if (fs.existsSync(liveFile)) {
              const res = await rewriteSessionMessageFileAtomically(liveFile, entryId, text)
              if (!res.ok) {
                reply({ type: 'sessionEditMessage-done', ok: false, error: res.error })
                return
              }
              role = res.role
              smInternal.setSessionFile?.(liveFile)
            } else if (Array.isArray(smInternal.fileEntries)) {
              const idx = smInternal.fileEntries.findIndex(
                (e: unknown) => typeof e === 'object' && e !== null && (e as { id?: unknown }).id === entryId,
              )
              if (idx < 0) {
                reply({ type: 'sessionEditMessage-done', ok: false, error: 'entry_not_found' })
                return
              }
              const applied = applySessionMessageEditToEntry(smInternal.fileEntries[idx], text)
              if (!applied.ok) {
                reply({ type: 'sessionEditMessage-done', ok: false, error: applied.error })
                return
              }
              role = applied.role
              smInternal.fileEntries[idx] = applied.entry
              smInternal._rewriteFile?.()
              smInternal.flushed = true
              smInternal._buildIndex?.()
            } else {
              reply({ type: 'sessionEditMessage-done', ok: false, error: 'entry_not_found' })
              return
            }

            if (prevLeafId === null) {
              sm.resetLeaf?.()
            } else if (typeof prevLeafId === 'string' && prevLeafId.length > 0) {
              try {
                sm.branch(prevLeafId)
              } catch {
                /* keep default tip if previous leaf is unavailable */
              }
            }
            const ctx = sm.buildSessionContext?.()
            if (ctx?.messages) refreshAgentContext(st.session as never, ctx.messages)
            reply({ type: 'sessionEditMessage-done', ok: true, role })
            return
          }

          const res = await rewriteSessionMessageFileAtomically(file, entryId, text)
          if (!res.ok) {
            reply({ type: 'sessionEditMessage-done', ok: false, error: res.error })
            return
          }
          reply({ type: 'sessionEditMessage-done', ok: true, role: res.role })
        } catch (e: unknown) {
          reply({ type: 'sessionEditMessage-done', ok: false, error: errorMessage(e) })
        }
}


export async function handleSessiondeletefile(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const file = msg.sessionFile as string
          if (!file) {
            reply({ type: 'sessionDeleteFile-done', ok: false, error: 'missing file' })
            return
          }
          const fs = await import('node:fs')
          // 先删文件：让删除动作立即生效（不阻塞在 runtime 重建上）
          if (fs.existsSync(file)) await fs.promises.unlink(file)
          // 提交点：文件已删除，删除本身已成功。之后 runtime 重建是收尾动作，
          // 失败不得把已成功的删除报告为失败（否则 renderer 误报且标题缓存不清）
          const deletedLive = !!st.session && sessionFilePathsEqual(st.session.sessionFile, file)
          try {
            if (deletedLive) await initSession(st.currentCwd)
          } catch (rebuildError: unknown) {
            console.warn('[Worker] sessionDeleteFile: rebuild after delete failed', errorMessage(rebuildError))
          }
          // Main re-keys its pool slot from the session this worker actually holds now;
          // a rebuild failure (still on the deleted file) or no session means unbound.
          const liveFile = st.session?.sessionFile
          const replacement = deletedLive && liveFile && !sessionFilePathsEqual(liveFile, file) ? liveFile : null
          reply({
            type: 'sessionDeleteFile-done',
            ok: true,
            sessionFile: replacement,
            sessionId: replacement ? st.currentSessionId : undefined,
          })
        } catch (e: unknown) {
          reply({ type: 'sessionDeleteFile-done', ok: false, error: errorMessage(e) })
        }
        return
}


export async function handleGetsessiontree(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        if (!st.session) {
          reply({ type: 'getSessionTree-done', nodes: [], leafId: null })
          return
        }
        try {
          const sm = st.session.sessionManager
          const leafId = sm.getLeafId?.() ?? null
          type FlatNode = {
            id: string
            parentId: string | null
            depth: number
            label?: string
            entryType: string
            timestamp?: string
            isLeaf: boolean
            role?: string
            preview?: string
          }
          const previewFromMsg = (m: PiSessionMessage): string => sessionTreePreview(m, 120)
          const flat: FlatNode[] = []
          const walk = (nodes: unknown[], depth: number, parentId: string | null) => {
            for (const n of nodes) {
              const node = n as { entry?: { id?: string; type?: string; timestamp?: string; message?: PiSessionMessage }; label?: string; children?: unknown[] }
              const e = node.entry
              const id = e?.id as string
              if (!id) continue
              const row: FlatNode = {
                id,
                parentId,
                depth,
                label: node.label || undefined,
                entryType: e?.type || 'unknown',
                timestamp: e?.timestamp,
                isLeaf: id === leafId,
              }
              if (e?.type === 'message' && e.message) {
                row.role = e.message.role
                row.preview = previewFromMsg(e.message)
              }
              flat.push(row)
              if (node.children?.length) walk(node.children, depth + 1, id)
            }
          }
          walk(sm.getTree(), 0, null)
          reply({ type: 'getSessionTree-done', nodes: flat, leafId })
        } catch (e: unknown) {
          reply({ type: 'error', error: `getSessionTree failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleNavigatetree(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        const navSession = st.session
        if (!navSession) { reply({ type: 'error', error: 'No session' }); return }
        if (isSessionBusy()) {
          if (msg.abortIfBusy === true) {
            st.abortingTurn = true
            st.cancelledPromptTicket = st.promptTicket
            try {
              navSession.clearQueue?.()
              if (st.promptPreflightActive) {
                st.abortAfterPreflight = true
                st.abortedTurnSeq = st.turnSeq
              }
              await navSession.abort()
              const { waitForWorkerTurnIdle } = await import('./worker-handlers-turn.js')
              await waitForWorkerTurnIdle(navSession, 8_000)
            } catch (abortErr) {
              console.warn('[Worker] navigateTree abortIfBusy failed:', abortErr)
            } finally {
              if (!isSessionBusy()) st.abortingTurn = false
            }
          }
          if (isSessionBusy()) {
            reply({ type: 'error', error: 'SESSION_BUSY' })
            return
          }
        }
        try {
          type NavigateTreeOpts = Parameters<NonNullable<typeof st.session>['navigateTree']>[1]
          type NavigateTreeFn = (
            targetId: string,
            opts?: NavigateTreeOpts,
          ) => ReturnType<NonNullable<typeof st.session>['navigateTree']>
          const navOpts = {
            summarize: msg.summarize === true,
            customInstructions: typeof msg.customInstructions === 'string' ? msg.customInstructions : undefined,
            replaceInstructions: typeof msg.replaceInstructions === 'string' ? msg.replaceInstructions : undefined,
            label: typeof msg.label === 'string' ? msg.label : undefined,
          } as NavigateTreeOpts
          const sessionNav = navSession as unknown as { navigateTree?: NavigateTreeFn }
          const runtimeNav = st.runtime as unknown as { navigateTree?: NavigateTreeFn } | null
          const navigator =
            typeof sessionNav.navigateTree === 'function'
              ? sessionNav
              : runtimeNav && typeof runtimeNav.navigateTree === 'function'
                ? runtimeNav
                : null
          if (!navigator?.navigateTree) {
            throw new Error('navigateTree unavailable')
          }
          const targetId = String(msg.targetId ?? '')
          const beforeLeafId = navSession.sessionManager.getLeafId?.() ?? null
          const result = await navigator.navigateTree(targetId, navOpts)
          const leafId = navSession.sessionManager.getLeafId?.() ?? null
          const noOp =
            !result.cancelled &&
            !result.editorText &&
            targetId.length > 0 &&
            beforeLeafId === targetId &&
            leafId === beforeLeafId
          if (!result.cancelled) {
            // Rewind preserves the live session's active model (pi CLI semantics); push it
            // authoritatively so the composer cannot flash back to an older branch's disk model.
            emitSessionModelState()
          }
          reply({
            type: 'navigateTree-done',
            cancelled: result.cancelled,
            ...(noOp ? { noOp: true } : {}),
            editorText: result.editorText,
            leafId,
            sessionMeta: navSession.model
              ? {
                  model: currentSessionModelKey(),
                  thinkingLevel: navSession.thinkingLevel,
                }
              : { thinkingLevel: navSession.thinkingLevel },
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: `navigateTree failed: ${errorMessage(e)}` })
        }
        return
}



/** TUI /fork — new session file from user entry (position: before). */
export async function handleFork(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    if (!st.session || !st.runtime) {
      reply({ type: 'error', error: 'No session' })
      return
    }
    if (isSessionBusy()) {
      reply({ type: 'error', error: 'SESSION_BUSY' })
      return
    }
    const entryId = String(msg.entryId || msg.fromMessageId || '').trim()
    if (!entryId) {
      reply({ type: 'error', error: 'missing entryId' })
      return
    }
    const position =
      msg.position === 'at' || msg.position === 'before' ? (msg.position as 'at' | 'before') : 'before'
    const result = await runtimeFork(entryId, { position })
    if (result.cancelled) {
      reply({
        type: 'fork-done',
        cancelled: true,
        sessionId: st.currentSessionId,
        sessionFile: st.session?.sessionFile,
      })
      return
    }
    st.promptSent = true
    reply({
      type: 'fork-done',
      cancelled: false,
      sessionId: st.currentSessionId,
      sessionFile: st.session?.sessionFile,
      editorText: result.selectedText,
      model: currentSessionModelKey(),
      thinkingLevel: st.session?.thinkingLevel,
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: `fork failed: ${errorMessage(e)}` })
  }
}

/** TUI /clone — fork(leafId, { position: 'at' }). */
export async function handleClone(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    if (!st.session || !st.runtime) {
      reply({ type: 'error', error: 'No session' })
      return
    }
    if (isSessionBusy()) {
      reply({ type: 'error', error: 'SESSION_BUSY' })
      return
    }
    const leafId = st.session.sessionManager.getLeafId?.()
    if (!leafId) {
      reply({ type: 'error', error: 'nothing_to_clone' })
      return
    }
    const result = await runtimeFork(leafId, { position: 'at' })
    if (result.cancelled) {
      reply({
        type: 'clone-done',
        cancelled: true,
        sessionId: st.currentSessionId,
        sessionFile: st.session?.sessionFile,
      })
      return
    }
    st.promptSent = true
    reply({
      type: 'clone-done',
      cancelled: false,
      sessionId: st.currentSessionId,
      sessionFile: st.session?.sessionFile,
      model: currentSessionModelKey(),
      thinkingLevel: st.session?.thinkingLevel,
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: `clone failed: ${errorMessage(e)}` })
  }
}

export async function handleGetforkmessages(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    if (!st.session) {
      reply({ type: 'getForkMessages-done', messages: [] })
      return
    }
    const messages = st.session.getUserMessagesForForking?.() ?? []
    reply({ type: 'getForkMessages-done', messages })
  } catch (e: unknown) {
    reply({ type: 'error', error: `getForkMessages failed: ${errorMessage(e)}` })
  }
}


let manualCompactionInFlight = false

export async function handleCompact(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  if (manualCompactionInFlight || session.isCompacting) {
    reply({ type: 'error', error: 'COMPACTION_BUSY' })
    return
  }
  manualCompactionInFlight = true
  try {
    const result = await session.compact(msg.customInstructions)
    reply({
      type: 'compact-done',
      sessionId: session.sessionId,
      tokensSaved: Math.max(0, result.tokensBefore - (result.estimatedTokensAfter ?? result.tokensBefore)),
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  } finally {
    manualCompactionInFlight = false
  }
}

export async function handleRunextensioncommand(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        if (!st.session) { reply({ type: 'error', error: 'No st.session' }); return }
        const text = String(msg.text || '').trim()
        if (!text.startsWith('/')) {
          reply({ type: 'error', error: 'Expected slash command' })
          return
        }
        reply({ type: 'runExtensionCommand-done' })
        void (async () => {
          try {
            const sess = st.session!
            const streaming = sess.isStreaming || st.agentTurnActive
            await sess.prompt(
              text,
              streaming ? { streamingBehavior: 'followUp' } : undefined,
            )
          } catch (e: unknown) {
            console.error('[Worker] runExtensionCommand failed:', e)
          }
        })()
        return
}


export async function handleGetmessages(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const sessionFile = String(msg.sessionFile ?? '')
          // Prefer explicit leaf after navigateTree; else live session leaf when same file.
          let leafId: string | null | undefined =
            typeof msg.leafId === 'string'
              ? msg.leafId
              : msg.leafId === null
                ? null
                : undefined
          if (
            leafId === undefined &&
            st.session &&
            sessionFilePathsEqual(st.session.sessionFile, sessionFile)
          ) {
            leafId = st.session.sessionManager.getLeafId?.() ?? null
          }
          const page = await buildTimelinePageFromSessionFile(
            sessionFile,
            {
              offset: msg.offset,
              limit: msg.limit,
              leafId,
              activeSdkPath: st.activeSdkPath,
              statusMessageTypes: backgroundExitMessageTypes(st.currentCwd),
            },
            timelineItemsFromBranchPath,
            extractBranchTouchedFiles,
          )
          const projected = projectTimelineItems(page.items as Parameters<typeof projectTimelineItems>[0])
          const items = projected.map((row) => {
            if (row.type !== 'tool-call') return row
            const detail = toolCallDetailFromPi(
              String(row.toolName ?? ''),
              row.toolArgs,
              row.toolOutput,
            )
            return { ...row, toolDetail: detail }
          })
          reply({
            type: 'getMessages-done',
            ...page,
            sourceCount: page.items.length,
            items,
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: sessionTimelineError(e) })
        }
        return
}
