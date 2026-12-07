import { app, utilityProcess, type UtilityProcess } from 'electron'
import { join } from 'node:path'
import { resolveUtilityEntry } from './utility-entry-path'
import { resolveActiveSdk } from './sdk-loader'
import { isWslRuntimeActive } from './wsl/runtime-config'
import type { ExtensionProbeResult } from '../extension-compat/extension-probe'
import type { ModelEntry } from './active-sdk-models-core'
import type { SessionContextPreview } from '@shared/session-context-preview'
import { emitOperationEvent } from './operation-events'
import type { FlatTreeNode } from './session-tree-from-file'
import type {
  UsageLogPage,
  UsageLogQuery,
  UsageRequestDetail,
  UsageSummary,
} from '@shared/usage-summary'
import type { SessionOnDiskRow } from './ipc/sdk-session'
import type { DiskSessionMessages } from './session-messages-from-disk'
import { dispatchPromptPolishChunk } from './prompt-polish-bus'

type PreviewResponse = {
  requestId?: string
  ok?: boolean
  result?: unknown
  error?: string
  streamType?: string
  polishId?: string
  phase?: 'start' | 'delta' | 'done' | 'error' | 'cancelled'
  delta?: string
  text?: string
  resolvedModel?: string
  code?: string
  message?: string
}
type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** Process the request was written to; its termination ends the request. */
  owner: UtilityProcess
}

export class SessionPreviewProcess {
  private process: UtilityProcess | null = null
  private wslRunner: import('./wsl/session-preview-runner').WslSessionPreviewRunner | null = null
  private pending = new Map<string, Pending>()
  private sequence = 0
  private lifecycleGeneration = 0
  private rejectStop!: (error: Error) => void
  private stopping: Promise<never>

  constructor() {
    this.stopping = this.createStoppingPromise()
  }

  private createStoppingPromise(): Promise<never> {
    const stopping = new Promise<never>((_resolve, reject) => {
      this.rejectStop = reject
    })
    void stopping.catch(() => {})
    return stopping
  }

  private assertLifecycle(generation: number): void {
    if (generation !== this.lifecycleGeneration) throw new Error('Preview process stopped')
  }

  private async awaitLifecycle<T>(value: T | Promise<T>, generation: number): Promise<T> {
    const result = await Promise.race([
      Promise.resolve(value),
      this.stopping,
    ])
    this.assertLifecycle(generation)
    return result
  }

  private ensureProcess(generation: number): UtilityProcess {
    this.assertLifecycle(generation)
    if (this.process) return this.process
    const started = Date.now()
    const proc = utilityProcess.fork(resolveUtilityEntry('preview.mjs'), [], { stdio: 'pipe' })
    if (generation !== this.lifecycleGeneration) {
      proc.kill()
      this.assertLifecycle(generation)
    }
    proc.on('message', (raw) => this.onMessage(raw as PreviewResponse))
    proc.on('spawn', () => {
      emitOperationEvent({ operation: 'session-preview.start', status: 'ok', durationMs: Date.now() - started })
    })
    proc.stdout?.on('data', (chunk: Buffer) => this.logProcessOutput('stdout', chunk))
    proc.stderr?.on('data', (chunk: Buffer) => this.logProcessOutput('stderr', chunk))
    proc.on('exit', (code) => {
      const error = new Error(`Preview process exited with code ${code}`)
      if (this.process !== proc) {
        this.rejectOwnedBy(proc, error)
        return
      }
      this.process = null
      emitOperationEvent({ operation: 'session-preview.exit', status: code === 0 ? 'ok' : 'error', detail: String(code) })
      this.rejectOwnedBy(proc, error)
    })
    this.process = proc
    return proc
  }

  private logProcessOutput(stream: 'stdout' | 'stderr', chunk: Buffer): void {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim()) process.stderr.write(`[Preview:${stream}] ${line}\n`)
    }
  }

  private onMessage(response: PreviewResponse): void {
    if (response.streamType === 'prompt-polish' && typeof response.polishId === 'string') {
      dispatchPromptPolishChunk({
        polishId: response.polishId,
        runner: 'preview',
        phase: response.phase || 'error',
        delta: response.delta,
        text: response.text,
        resolvedModel: response.resolvedModel,
        code: response.code,
        message: response.message,
      })
      return
    }
    if (!response.requestId) return
    const pending = this.pending.get(response.requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(response.requestId)
    if (response.ok) pending.resolve(response.result)
    else pending.reject(new Error(response.error || 'Preview request failed'))
  }

  private rejectOwnedBy(proc: UtilityProcess, error: Error): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.owner !== proc) continue
      clearTimeout(pending.timer)
      this.pending.delete(requestId)
      pending.reject(error)
    }
  }

  /** Detach, fail every request owned by `proc`, then kill it; a newer process is untouched. */
  private terminateProcess(proc: UtilityProcess, error: Error): void {
    if (this.process === proc) this.process = null
    this.rejectOwnedBy(proc, error)
    proc.kill()
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private async request<T>(
    type:
      | 'session.list'
      | 'session.getMessages'
      | 'session.tree'
      | 'session.invalidateList'
      | 'pi.settings.get'
      | 'pi.settings.set'
      | 'extensions.probe'
      | 'extensions.install'
      | 'packages.op'
      | 'model.list'
      | 'context.preview'
      | 'warm'
      | 'system.prompt'
      | 'usage.summary'
      | 'fs.listDir'
      | 'fs.readText'
      | 'fs.create'
      | 'fs.rename'
      | 'fs.search'
      | 'usage.logs'
      | 'usage.requestDetail'
      | 'prompt.polish.start'
      | 'prompt.polish.cancel',
    payload: Record<string, unknown>,
    /** Host-side work (e.g. extension probing over UNC paths) that must not go to the WSL runner. */
    opts?: { local?: boolean; timeoutMs?: number },
  ): Promise<T> {
    const generation = this.lifecycleGeneration
    const userDataDir = app.getPath('userData')
    if (isWslRuntimeActive() && !opts?.local) {
      const { WslSessionPreviewRunner } = await this.awaitLifecycle(
        import('./wsl/session-preview-runner'),
        generation,
      )
      if (!this.wslRunner) this.wslRunner = new WslSessionPreviewRunner()
      this.assertLifecycle(generation)
      return this.wslRunner.request<T>({ type, payload, userDataDir, timeoutMs: opts?.timeoutMs })
    }

    const requestId = `preview-${++this.sequence}`
    let proc: UtilityProcess
    try {
      proc = this.ensureProcess(generation)
      this.assertLifecycle(generation)
    } catch (error) {
      return Promise.reject(error)
    }
    const activeSdk = await this.awaitLifecycle(resolveActiveSdk(userDataDir), generation)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error(`Preview request ${type} timed out`))
        this.terminateProcess(proc, new Error(`Preview process terminated after ${type} timed out`))
      }, opts?.timeoutMs ?? 120_000)
      this.pending.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        owner: proc,
      })
      const activeSdkPath = activeSdk.kind === 'builtin' ? null : activeSdk.entryPath
      try {
        proc.postMessage({
          requestId,
          type,
          payload,
          userDataDir,
          activeSdkPath,
        })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(requestId)
        reject(error)
      }
    })
  }

  async listSessions(workspaceId: string): Promise<SessionOnDiskRow[]> {
    const rows = await this.request<SessionOnDiskRow[]>('session.list', { workspaceId, cwd: workspaceId })
    // The WSL runner speaks JSON over stdio, turning Dates into strings; restore them for callers.
    return rows.map((row) => ({ ...row, created: asDate(row.created), modified: asDate(row.modified) }))
  }

  async invalidateListSessions(workspaceId?: string): Promise<void> {
    const cwd = workspaceId || process.cwd()
    await this.request('session.invalidateList', { workspaceId, cwd })
  }

  getMessages(payload: {
    sessionFile: string
    cwd: string
    offset: number
    limit?: number
    leafId?: string | null
  }): Promise<DiskSessionMessages> {
    return this.request('session.getMessages', { ...payload, cwd: payload.cwd })
  }

  private usageCacheDir(): string | undefined {
    try {
      return join(app.getPath('userData'), 'usage-cache')
    } catch {
      return undefined
    }
  }

  /** Usage across every session under `agentDir` (routes to WSL preview when WSL runtime is active). */
  usageSummary(payload: { agentDir: string; from: number; to: number; offsetMin: number }): Promise<UsageSummary> {
    const cacheDir = isWslRuntimeActive() ? undefined : this.usageCacheDir()
    return this.request('usage.summary', { ...payload, ...(cacheDir ? { cacheDir } : {}) })
  }

  usageLogs(
    payload: Omit<UsageLogQuery, 'days'> & { agentDir: string; from: number; to: number },
  ): Promise<UsageLogPage> {
    const cacheDir = isWslRuntimeActive() ? undefined : this.usageCacheDir()
    return this.request('usage.logs', { ...payload, ...(cacheDir ? { cacheDir } : {}) })
  }

  usageRequestDetail(payload: { sessionFile: string; entryId: string }): Promise<UsageRequestDetail> {
    return this.request('usage.requestDetail', payload)
  }

  getTree(payload: {
    sessionFile: string
    cwd: string
    leafId?: string | null
  }): Promise<{ nodes: FlatTreeNode[]; leafId: string | null }> {
    return this.request('session.tree', payload)
  }

  getSystemPrompt(payload: {
    cwd: string
    globalSettings?: Record<string, unknown>
    projectSettings?: Record<string, unknown>
  }): Promise<string> {
    return this.request('system.prompt', payload)
  }

  probeExtensions(payload: {
    cwd: string
    agentDir: string
    desktopDir: string
    homeDir: string
  }): Promise<ExtensionProbeResult[]> {
    return this.request('extensions.probe', payload)
  }

  installExtensionPackage(payload: {
    cwd: string
    agentDir: string
    source: string
    local?: boolean
  }): Promise<{ ok: boolean }> {
    return this.request('extensions.install', payload)
  }

  /** `pi install|remove|update|list`, `pi update --models`; npm and git can take minutes. */
  packageOp<T>(payload: {
    op: 'list' | 'install' | 'remove' | 'update' | 'checkUpdates' | 'refreshModels'
    cwd: string
    agentDir: string
    source?: string
    local?: boolean
  }): Promise<T> {
    const slow = payload.op === 'install' || payload.op === 'update' || payload.op === 'remove'
    return this.request<T>('packages.op', payload, { timeoutMs: slow ? 15 * 60_000 : 120_000 })
  }

  warm(): Promise<void> {
    return this.request('warm', {})
  }

  listModels(scope: 'available' | 'catalog', agentDir: string): Promise<ModelEntry[]> {
    return this.request('model.list', { scope, agentDir })
  }

  getContextPreview(sessionFile: string, leafId: string | null | undefined): Promise<SessionContextPreview> {
    return this.request('context.preview', { sessionFile, leafId })
  }

  getPiSettings(cwd: string): Promise<Record<string, unknown>> {
    return this.request('pi.settings.get', { cwd })
  }

  remoteFs<T>(
    type: 'fs.listDir' | 'fs.readText' | 'fs.create' | 'fs.rename' | 'fs.search',
    payload: Record<string, unknown>,
  ): Promise<T> {
    return this.request<T>(type, payload)
  }

  setPiSettings(patch: Record<string, unknown>, cwd: string): Promise<void> {
    return this.request('pi.settings.set', { patch, cwd })
  }

  startPromptPolish(payload: Record<string, unknown>): Promise<{ ok: boolean }> {
    return this.request('prompt.polish.start', payload)
  }

  cancelPromptPolish(polishId: string): Promise<{ ok: boolean }> {
    return this.request('prompt.polish.cancel', { polishId }, { timeoutMs: 5_000 })
  }

  inspectLifecycleForTest(): { process: boolean; pending: number } {
    return { process: this.process !== null, pending: this.pending.size }
  }

  stop(): void {
    const error = new Error('Preview process stopped')
    this.lifecycleGeneration++
    this.rejectStop(error)
    this.stopping = this.createStoppingPromise()
    const proc = this.process
    this.process = null
    this.rejectAll(error)
    this.wslRunner?.stop()
    this.wslRunner = null
    proc?.kill()
  }
}

function asDate(value: unknown): Date | undefined {
  if (value instanceof Date) return value
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? undefined : date
  }
  return undefined
}

export const sessionPreviewProcess = new SessionPreviewProcess()
