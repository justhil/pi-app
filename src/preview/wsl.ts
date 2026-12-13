// WSL-native, read-only session preview runner.
// This entry intentionally imports only SDK/session parsing code: no live agent runtime.

import {
  invalidateListSessionsCache,
  listSessionsOnDisk,
} from './wsl-session-list'
import { getSessionMessagesFromDisk } from '../main/session-messages-from-disk'
import { flattenTreeFromSessionFile } from '../main/session-tree-from-file'
import { applyPiSettingsPatch } from '../worker/pi-settings-patch'
import { piSettingsSnapshot } from '../worker/pi-settings-snapshot'
import { annotateExtensionInventory } from '../main/adapter-resource-inventory'
import { probeExtensions } from '../extension-compat/extension-probe'
import { prepareAdapterCatalog } from '../extension-compat/adapter-loader'
import { buildSystemPromptPreview } from '../main/system-prompt-preview'
import { workspaceFsCreate, workspaceFsListDir, workspaceFsReadText, workspaceFsRename } from '../main/workspace-fs'
import { workspaceFsSearch } from '../main/workspace-file-search'
import { encodeWorkerFrame, WORKER_STDIO_ENV, WORKER_WSL_DISTRO_ENV } from '@shared/worker-frame'
import { wslPathToWindows } from '@shared/wsl-path'
import type { WorkerIncomingMessage } from '../worker/worker-port-types'
import { listAvailableModelsWithSdk, listCatalogModelsWithSdk, type ModelEntry } from '../main/active-sdk-models-core'
import { buildSessionContextPreview } from '@shared/session-context-preview'
import type { PiSessionMessage } from '@shared/worker-message'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { queryUsageLogs, refreshUsageAsync, summarizeUsage } from '../main/usage-scan'
import { readUsageRequestDetailFromFile } from '../main/usage-request-detail'
import type { UsageLogSortField, UsageStopStatus } from '@shared/usage-summary'
import { runPackageOp, type PackageOpRequest } from './package-ops'
import { cancelPreviewPolish, startPreviewPolish } from './prompt-polish-ops'

if (process.env[WORKER_STDIO_ENV] !== '1') throw new Error('WSL preview requires stdio mode')
const distro = process.env[WORKER_WSL_DISTRO_ENV]
if (!distro) throw new Error('WSL preview requires a distro')

type WslPreviewRequest = WorkerIncomingMessage & {
  type:
    | 'extensions.probe'
    | 'packages.op'
    | 'session.list'
    | 'session.getMessages'
    | 'session.tree'
    | 'session.invalidateList'
    | 'pi.settings.get'
    | 'pi.settings.set'
    | 'model.list'
    | 'context.preview'
    | 'warm'
    | 'system.prompt'
    | 'fs.listDir'
    | 'fs.readText'
    | 'fs.create'
    | 'fs.rename'
    | 'fs.search'
    | 'usage.summary'
    | 'usage.logs'
    | 'usage.requestDetail'
    | 'prompt.polish.start'
    | 'prompt.polish.cancel'
  userDataDir: string
  sdkPath: string
  workspaceId?: string
}

function reply(requestId: string | undefined, payload: Record<string, unknown>): void {
  process.stdout.write(encodeWorkerFrame({ requestId, ...payload }) + '\n')
}

async function handleRequest(message: WslPreviewRequest): Promise<void> {
  try {
    let result: unknown
    if (message.type === 'extensions.probe') {
      const cwd = String(message.cwd || '/')
      await prepareAdapterCatalog(cwd, { refresh: true })
      const sdk = await import(message.sdkPath)
      result = (await annotateExtensionInventory(sdk, cwd, sdk.getAgentDir(), probeExtensions(cwd))).map((probe) => ({
        ...probe,
        mainFilePath: probe.mainFilePath ? wslPathToWindows(distro, probe.mainFilePath) : undefined,
        packageRoot: probe.packageRoot ? wslPathToWindows(distro, probe.packageRoot) : undefined,
        packageResourcePaths: probe.packageResourcePaths?.map((path) => wslPathToWindows(distro, path)),
      }))
    } else if (message.type === 'session.list') {
      result = (await listSessionsOnDisk(
        String(message.cwd || ''),
        message.sdkPath,
      )).map((row) => ({
        ...row,
        path: wslPathToWindows(distro, row.path),
        parentSessionPath: row.parentSessionPath ? wslPathToWindows(distro, row.parentSessionPath) : undefined,
        cwd: row.cwd ? wslPathToWindows(distro, row.cwd) : row.cwd,
      }))
    } else if (message.type === 'session.invalidateList') {
      invalidateListSessionsCache(
        typeof message.workspaceId === 'string' && message.workspaceId
          ? message.workspaceId
          : undefined,
      )
      result = null
    } else if (message.type === 'session.getMessages') {
      result = await getSessionMessagesFromDisk(
        String(message.sessionFile || ''),
        Number(message.offset || 0),
        message.limit == null ? undefined : Number(message.limit),
        message.leafId as string | null | undefined,
        message.sdkPath,
        String(message.cwd || ''),
      )
    } else if (message.type === 'session.tree') {
      result = await flattenTreeFromSessionFile(
        String(message.sessionFile || ''),
        String(message.cwd || ''),
        message.leafId as string | null | undefined,
        message.sdkPath,
      )
    } else if (message.type === 'warm') {
      // Pay the cold SDK import before the first real request (started after the shell painted).
      await import(message.sdkPath)
      await import('@shared/session-jsonl-timeline')
      result = null
    } else if (message.type === 'model.list') {
      const sdk = await import(message.sdkPath)
      const agentDir = String(message.agentDir || sdk.getAgentDir())
      const models: readonly ModelEntry[] =
        message.scope === 'available'
          ? await listAvailableModelsWithSdk(sdk, agentDir)
          : await listCatalogModelsWithSdk(sdk, agentDir)
      result = models.map((m) => ({
        id: m.id,
        name: m.name,
        provider: m.provider,
        ...(typeof (m as { api?: unknown }).api === 'string' ? { api: String((m as { api?: unknown }).api) } : {}),
        contextWindow: m.contextWindow,
        maxOutput: m.maxOutput,
        maxTokens: m.maxTokens,
        available: m.available,
        managedBy: m.managedBy,
        auth: m.auth ? JSON.parse(JSON.stringify(m.auth)) : undefined,
      }))
    } else if (message.type === 'context.preview') {
      const sdk = await import(message.sdkPath)
      const sessionFile = String(message.sessionFile || '')
      const leafId = message.leafId as string | null | undefined
      const session = sdk.SessionManager.open(sessionFile)
      if (leafId === null) session.resetLeaf()
      else if (typeof leafId === 'string' && leafId.length > 0) session.branch(leafId)
      const context = session.buildSessionContext()
      result = buildSessionContextPreview({
        sessionId: session.getSessionId(),
        sessionFile: wslPathToWindows(distro, sessionFile),
        messages: (context.messages || []) as PiSessionMessage[],
      })
    } else if (message.type === 'pi.settings.get') {
      const sdk = await import(message.sdkPath)
      result = piSettingsSnapshot(sdk.SettingsManager.create(String(message.cwd || '/'), sdk.getAgentDir()))
    } else if (message.type === 'extensions.install') {
      const m = message as unknown as Record<string, unknown>
      const sdk = await import(message.sdkPath)
      const cwd = String(m.cwd || '/')
      const agentDir = String(m.agentDir || sdk.getAgentDir())
      const source = String(m.source || '').trim()
      const local = m.local === true
      const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: local })
      const pkgManager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager })
      await pkgManager.installAndPersist(source, { local })
      await settingsManager.flush()
      const targetScope = local ? 'project' : 'global'
      const errors = settingsManager.drainErrors().filter((entry: { scope: string }) => entry.scope === targetScope)
      if (errors.length > 0) throw errors[0].error
      result = { ok: true }
    } else if (message.type === 'packages.op') {
      const m = message as unknown as Record<string, unknown>
      const sdk = await import(message.sdkPath)
      const out = await runPackageOp(sdk, {
        op: m.op as PackageOpRequest['op'],
        cwd: String(m.cwd || '/'),
        agentDir: String(m.agentDir || sdk.getAgentDir()),
        source: typeof m.source === 'string' ? m.source : undefined,
        local: m.local === true,
      })
      result = {
        ...out,
        packages: out.packages?.map((pkg) => ({ ...pkg, installedPath: pkg.installedPath ? wslPathToWindows(distro, pkg.installedPath) : null })),
      }
    } else if (message.type === 'pi.settings.set') {
      const sdk = await import(message.sdkPath)
      const manager = sdk.SettingsManager.create(
        String(message.cwd || '/'),
        sdk.getAgentDir(),
        { projectTrusted: false },
      )
      await applyPiSettingsPatch(manager, (message.patch as Record<string, unknown>) || {})
      result = null
    } else if (message.type === 'usage.summary') {
      const m = message as unknown as Record<string, unknown>
      const from = Number(m.from) || 0
      const cacheDir = join(homedir(), '.cache', 'pi-desktop', 'usage-cache')
      await refreshUsageAsync(String(m.agentDir || ''), { from, cacheDir })
      result = summarizeUsage(from, Number(m.to), Number(m.offsetMin) || 0)
    } else if (message.type === 'usage.logs') {
      const m = message as unknown as Record<string, unknown>
      const from = Number(m.from) || 0
      const cacheDir = join(homedir(), '.cache', 'pi-desktop', 'usage-cache')
      await refreshUsageAsync(String(m.agentDir || ''), { from, cacheDir })
      result = queryUsageLogs({
        from: Number(m.from) || 0,
        to: Number(m.to) || Date.now(),
        model: typeof m.model === 'string' ? m.model : undefined,
        project: typeof m.project === 'string' ? m.project : undefined,
        api: typeof m.api === 'string' ? m.api : undefined,
        status: typeof m.status === 'string' ? (m.status as 'all' | UsageStopStatus) : undefined,
        search: typeof m.search === 'string' ? m.search : undefined,
        sortBy: typeof m.sortBy === 'string' ? (m.sortBy as UsageLogSortField) : undefined,
        sortDir: m.sortDir === 'asc' ? 'asc' : 'desc',
        offset: typeof m.offset === 'number' ? m.offset : 0,
        limit: typeof m.limit === 'number' ? m.limit : 50,
      })
    } else if (message.type === 'usage.requestDetail') {
      const m = message as unknown as Record<string, unknown>
      result = await readUsageRequestDetailFromFile(
        String(m.sessionFile || ''),
        String(m.entryId || ''),
        message.sdkPath,
      )
    } else if (message.type === 'system.prompt') {
      const sdk = await import(message.sdkPath)
      result = await buildSystemPromptPreview(
        sdk,
        String(message.cwd || '/'),
        (message.globalSettings as Record<string, unknown>) || {},
        (message.projectSettings as Record<string, unknown>) || {},
      )
    } else if (message.type === 'fs.listDir') {
      result = await workspaceFsListDir({
        workspaceRoot: String(message.workspaceRoot || message.cwd || '/'),
        path: message.path != null ? String(message.path) : '.',
        includeDotfiles: message.includeDotfiles === true,
      })
    } else if (message.type === 'fs.readText') {
      result = await workspaceFsReadText({
        workspaceRoot: String(message.workspaceRoot || message.cwd || '/'),
        path: String(message.path || ''),
        maxBytes: typeof message.maxBytes === 'number' ? message.maxBytes : undefined,
      })
    } else if (message.type === 'fs.create') {
      result = await workspaceFsCreate({
        workspaceRoot: String(message.workspaceRoot || message.cwd || '/'),
        relativePath: String(message.relativePath || ''),
        isDirectory: message.isDirectory === true,
      })
    } else if (message.type === 'fs.rename') {
      result = await workspaceFsRename({
        workspaceRoot: String(message.workspaceRoot || message.cwd || '/'),
        relativePath: String(message.relativePath || ''),
        newName: String(message.newName || ''),
      })
    } else if (message.type === 'prompt.polish.start') {
      const sdk = await import(message.sdkPath)
      const m = message as unknown as Record<string, unknown>
      startPreviewPolish(
        sdk,
        message.sdkPath,
        m,
        (chunk) => {
          process.stdout.write(encodeWorkerFrame({ type: 'prompt-polish-stream', ...chunk }) + '\n')
        },
      )
      result = { ok: true }
    } else if (message.type === 'prompt.polish.cancel') {
      const m = message as unknown as Record<string, unknown>
      cancelPreviewPolish(String(m.polishId || ''))
      result = { ok: true }
    } else if (message.type === 'fs.search') {
      result = await workspaceFsSearch({
        workspaceRoot: String(message.workspaceRoot || message.cwd || '/'),
        query: String(message.query || ''),
        maxResults: typeof message.maxResults === 'number' ? message.maxResults : undefined,
      })
    } else {
      throw new Error(`Unknown WSL preview request: ${String((message as { type?: string }).type)}`)
    }
    reply(message.requestId, { type: `${message.type}-done`, result })
  } catch (error) {
    reply(message.requestId, {
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  buffer += chunk
  let newline = buffer.indexOf('\n')
  while (newline >= 0) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    if (line.trim()) {
      try {
        void handleRequest(JSON.parse(line) as WslPreviewRequest)
      } catch (error) {
        console.error('[WSL Preview] malformed request:', error)
      }
    }
    newline = buffer.indexOf('\n')
  }
})
process.stdin.on('end', () => process.exit(0))
