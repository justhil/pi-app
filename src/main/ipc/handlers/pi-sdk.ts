import { BrowserWindow, app } from 'electron'
import { registerHandler, registerHandlerWithSchema, sendEvent } from '../registry'
import { awaitWslVm } from '../../wsl/wsl-env'
import { piSettingsSetSchema, sdkInstallSchema } from '../schemas'
import { workerManager } from '../../worker-manager'
import { configStore } from '../../config-store'
import { readPiInfo, readResourceList } from '../../pi-info'
import { readModelsConfig, writeModelsConfig, fetchRemoteModelIds } from '../../pi-models-json'
import { getUpstreamModelCatalog } from '../../models-dev-catalog'
import { remoteTap } from '../../remote/tap'
import { clearGlobalSdkPathCache, readSdkSelection } from '../../sdk-loader'
import {
  readSdkStatusCached,
  readWslSdkStatusCached,
  listRegistryVersionsCached,
  listRegistryVersions,
  installVersion,
  finalizeVersionInstall,
  switchTo,
  isAllowedSdkVersion,
  invalidateSdkManagerCaches,
} from '../../sdk-manager'
import { errorMessage } from '@shared/error-message'
import { confirmSdkSelection } from '../../sdk-selection-transaction'
import { probeSelectedSdk } from '../sdk-session'
import { getAgentRuntimeConfig } from '../../wsl/runtime-config'
import { assertWslSdkAvailable } from '../../wsl/sdk-resolve'
import { sessionPreviewProcess } from '../../session-preview-process'
import { flattenRawPiSettings } from '../../../worker/pi-settings-snapshot'
import { cleanupObsoleteGoogleAiPlanExtension } from '../../google-ai-plan/service'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'

function sendSdkRuntimeChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win, { type: 'sdk-runtime-changed' })
  }
}

async function restartWorkers(): Promise<void> {
  const cwd = workerManager.cwd || configStore.get('currentProject')
  if (!cwd) return
  await workerManager.stop()
  await workerManager.start(cwd)
}

function rejectActiveTurns(): string | null {
  return workerManager.hasActiveTurns ? '当前有 Agent 正在运行，无法切换 SDK' : null
}

async function verifySelectedSdk(target: 'builtin' | 'global' | 'user') {
  const runtime = getAgentRuntimeConfig()
  if (runtime.mode === 'wsl' && runtime.distro) {
    // WSL 模式：worker 用发行版内 SDK，切换 global = 确认发行版内可解析后重启 worker
    if (target === 'global') {
      const sdk = await assertWslSdkAvailable(runtime.distro)
      return { kind: 'global' as const, version: sdk.version || '' }
    }
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.wslGlobalOnlySwitch'))
  }
  const active = await probeSelectedSdk(target, app.getPath('userData'))
  if (workerManager.lastSdkFallback) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.workerFellBack'))
  return active
}

export function registerPiSdkHandlers(): void {
  registerHandler('ipc:pi.getInfo', async () => readPiInfo())

  registerHandler('ipc:pi.models.get', async () => {
    const r = await readModelsConfig()
    return {
      path: r.path,
      config: r.config,
      parseError: r.parseError,
      schemaError: r.schemaError,
      warnings: r.warnings,
    }
  })

  registerHandler('ipc:pi.models.set', async (req) => {
    const config = req?.config
    if (!config?.providers || typeof config.providers !== 'object') {
      return { ok: false, path: '', error: mainLabel(getMainUiLanguage(), 'models.invalidConfig') }
    }
    const r = await writeModelsConfig(config)
    if (!r.ok || !workerManager.isRunning) return r
    try {
      await workerManager.reloadModels()
      return r
    } catch (e) {
      return { ...r, ok: false, error: mainLabel(getMainUiLanguage(), 'models.reloadFailed', { reason: errorMessage(e) }) }
    }
  })

  registerHandler('ipc:pi.models.fetch', async (req) =>
    fetchRemoteModelIds({
      baseUrl: String(req?.baseUrl || ''),
      apiKey: req?.apiKey,
      authHeader: req?.authHeader,
    }),
  )

  registerHandler('ipc:pi.models.catalog', async (req) =>
    getUpstreamModelCatalog({ force: req?.force === true }),
  )

  registerHandler('ipc:sdk.status', async (req) => {
    const refresh = req?.refresh === true
    if (refresh) clearGlobalSdkPathCache()
    const cachedStatus = readSdkStatusCached(app.getPath('userData'), { refresh })
    const status = { ...cachedStatus, active: { ...cachedStatus.active } }
    status.workerFallback = workerManager.lastSdkFallback
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      const wsl = await readWslSdkStatusCached(runtime.distro, { refresh })
      status.globalVersion = wsl.globalVersion
      status.active = wsl.active
    }
    return status
  })

  registerHandler('ipc:sdk.listAvailable', async (req) => {
    const refresh = req?.refresh === true
    return listRegistryVersionsCached({ refresh })
  })

  registerHandlerWithSchema('ipc:sdk.install', sdkInstallSchema, async (req) => {
    const version = String(req.version || '').trim()
    const activeTurnError = rejectActiveTurns()
    if (activeTurnError) return { ok: false, error: activeTurnError }
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.wslNoStandaloneInstall') }
    }
    const registry = await listRegistryVersions()
    if (!isAllowedSdkVersion(version, registry)) {
      return { ok: false, error: 'version not in registry list' }
    }
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    const userDataDir = app.getPath('userData')
    const previousSelection = readSdkSelection(userDataDir)
    let installedUserDir: string | undefined
    try {
      sessionPreviewProcess.stop()
      const installed = await installVersion(version, (line) => {
        if (win) sendEvent(win, { type: 'sdk-install-progress', version, line })
      })
      installedUserDir = installed.userDir
      invalidateSdkManagerCaches()
      clearGlobalSdkPathCache()
      const active = await confirmSdkSelection({
        target: 'user',
        rollbackTarget: previousSelection,
        restartWorker: restartWorkers,
        verifySelection: verifySelectedSdk,
        rollbackSelection: switchTo,
      })
      finalizeVersionInstall(installed.userDir, true)
      if (cleanupObsoleteGoogleAiPlanExtension().removed && workerManager.isRunning) {
        await workerManager.reloadResources().catch(() => {})
        await workerManager.reloadModels().catch(() => {})
      }
      if (win) sendEvent(win, { type: 'sdk-install-progress', version, done: true })
      sendSdkRuntimeChanged()
      return { ok: true, active }
    } catch (e: unknown) {
      if (installedUserDir) finalizeVersionInstall(installedUserDir, false)
      const error = errorMessage(e)
      if (win) sendEvent(win, { type: 'sdk-install-progress', version, done: true, error })
      return { ok: false, error }
    }
  })

  registerHandler('ipc:sdk.switch', async (req) => {
    const target: 'builtin' | 'global' | 'user' =
      req?.target === 'global' ? 'global' : req?.target === 'user' ? 'user' : 'builtin'
    const activeTurnError = rejectActiveTurns()
    if (activeTurnError) return { ok: false, error: activeTurnError }
    const userDataDir = app.getPath('userData')
    const previousSelection = readSdkSelection(userDataDir)
    try {
      sessionPreviewProcess.stop()
      await switchTo({ kind: target })
      const active = await confirmSdkSelection({
        target,
        rollbackTarget: previousSelection,
        restartWorker: restartWorkers,
        verifySelection: verifySelectedSdk,
        rollbackSelection: switchTo,
      })
      if (cleanupObsoleteGoogleAiPlanExtension().removed && workerManager.isRunning) {
        await workerManager.reloadResources().catch(() => {})
        await workerManager.reloadModels().catch(() => {})
      }
      sendSdkRuntimeChanged()
      return { ok: true, active }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandler('ipc:pi.settings.get', async () => {
    await awaitWslVm() // startup: let the WSL VM boot off-thread before sync \\wsl.localhost reads
    if (workerManager.isRunning) {
      try {
        return { settings: await workerManager.getPiSettings() }
      } catch (e: unknown) {
        return { settings: null, error: errorMessage(e) }
      }
    }
    // No worker yet (e.g. launched into a temp-chat draft): read settings.json directly — instant,
    // unlike a cold preview process — flattened to the worker's shape (raw nests compaction/retry/
    // images, which would otherwise surface as UI defaults). The preview SDK is the fallback.
    const { readPiAgentGlobalSettingsFromDisk } = await import('../../pi-agent-settings-read')
    const disk = readPiAgentGlobalSettingsFromDisk()
    if (disk) return { settings: flattenRawPiSettings(disk), source: 'agent-settings-json' as const }
    try {
      const cwd = configStore.get('currentProject') || process.cwd()
      return { settings: await sessionPreviewProcess.getPiSettings(cwd), source: 'preview' as const }
    } catch (e: unknown) {
      return { settings: null, error: errorMessage(e) || 'Worker not started' }
    }
  })

  registerHandlerWithSchema('ipc:pi.settings.set', piSettingsSetSchema, async (req) => {
    try {
      if (workerManager.isRunning) {
        await workerManager.setPiSettings(req.patch)
      } else {
        const { writePiAgentGlobalSettings } = await import('../../pi-agent-settings-write')
        await writePiAgentGlobalSettings(req.patch)
      }
      if ((req.patch as { cacheWarming?: unknown }).cacheWarming !== undefined) remoteTap.settingsChanged('cacheWarming')
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandler('ipc:resources.list', async () => {
    const cwd = workerManager.cwd || configStore.get('currentProject') || process.cwd()
    return readResourceList(cwd)
  })
}
