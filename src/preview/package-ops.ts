/**
 * `pi install` / `pi remove` / `pi update` / `pi list` / `pi update --models`, run in the preview
 * process (native or WSL) against the SDK's own package manager so the desktop and the CLI share
 * one settings.json and one install folder.
 */
import { join } from 'node:path'

export type PackageOp = 'list' | 'install' | 'remove' | 'update' | 'checkUpdates' | 'refreshModels'

export type PackageOpRequest = {
  op: PackageOp
  cwd: string
  agentDir: string
  source?: string
  local?: boolean
}

export type ConfiguredPackageRow = {
  source: string
  scope: 'user' | 'project'
  filtered: boolean
  installedPath: string | null
}

export type PackageUpdateRow = { source: string; displayName: string; type: string; scope: string }

export type PackageOpResult = {
  ok: true
  packages?: ConfiguredPackageRow[]
  projectTrusted?: boolean
  removed?: boolean
  updated?: string[]
  updates?: PackageUpdateRow[]
  log?: string[]
  warnings?: string[]
}

type ProgressEvent = { type: string; action: string; source: string; message?: string }

type PackageManagerLike = {
  setProgressCallback(cb: ((event: ProgressEvent) => void) | undefined): void
  listConfiguredPackages(): Array<{ source: string; scope: 'user' | 'project'; filtered: boolean; installedPath?: string }>
  installAndPersist(source: string, options?: { local?: boolean }): Promise<void>
  removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean>
  update(source?: string): Promise<void>
  checkForAvailableUpdates?(): Promise<Array<{ source: string; displayName: string; type: string; scope: string }>>
}

type SettingsManagerLike = {
  flush(): Promise<void>
  drainErrors(): Array<{ scope: string; error: unknown }>
}

type SdkLike = {
  getAgentDir?: () => string
  SettingsManager: { create(cwd: string, agentDir: string, options?: { projectTrusted?: boolean }): SettingsManagerLike }
  DefaultPackageManager: new (options: Record<string, unknown>) => PackageManagerLike
  ProjectTrustStore?: new (dir: string) => { get(cwd: string): boolean | null | undefined }
  ModelRuntime?: {
    create(options: Record<string, unknown>): Promise<{
      refresh(options: Record<string, unknown>): Promise<{ aborted?: boolean; errors: Map<string, Error & { code?: string }> }>
    }>
  }
}

/** Saved trust only, as `pi update` does: reading or updating never trusts a project by itself. */
function savedProjectTrust(sdk: SdkLike, agentDir: string, cwd: string): boolean {
  try {
    return sdk.ProjectTrustStore ? new sdk.ProjectTrustStore(agentDir).get(cwd) === true : false
  } catch {
    return false
  }
}

function throwSettingsErrors(settings: SettingsManagerLike, scope: 'global' | 'project'): void {
  const errors = settings.drainErrors().filter((entry) => entry.scope === scope)
  if (errors.length > 0) throw errors[0].error instanceof Error ? errors[0].error : new Error(String(errors[0].error))
}

async function refreshModelCatalogs(sdk: SdkLike, agentDir: string): Promise<PackageOpResult> {
  if (!sdk.ModelRuntime?.create) throw new Error('SDK_UNSUPPORTED')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  try {
    const runtime = await sdk.ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'),
      modelsPath: join(agentDir, 'models.json'),
      allowModelNetwork: false,
      signal: controller.signal,
    })
    const result = await runtime.refresh({ allowNetwork: true, force: true, signal: controller.signal })
    if (result.aborted) throw new Error('MODELS_REFRESH_TIMEOUT')
    const warnings: string[] = []
    const failures: string[] = []
    for (const [provider, error] of result.errors) {
      // A stale login only affects that provider's catalog, the same as `pi update --models`.
      if (error?.code === 'oauth') warnings.push(`${provider}: ${error.message}`)
      else failures.push(`${provider}: ${error?.message ?? String(error)}`)
    }
    if (failures.length > 0) throw new Error(failures.join('; '))
    return { ok: true, warnings }
  } finally {
    clearTimeout(timeout)
  }
}

/** `sdkModule` is the active SDK's module namespace; only the members typed in `SdkLike` are used. */
export async function runPackageOp(sdkModule: unknown, req: PackageOpRequest): Promise<PackageOpResult> {
  const sdk = sdkModule as SdkLike
  const agentDir = req.agentDir || sdk.getAgentDir?.() || ''
  const cwd = req.cwd || process.cwd()
  if (req.op === 'refreshModels') return refreshModelCatalogs(sdk, agentDir)

  const source = String(req.source ?? '').trim()
  const local = req.local === true
  const trusted = savedProjectTrust(sdk, agentDir, cwd)
  // Choosing "this project" for an install or removal is the explicit approval `pi install -l --approve` asks for.
  const writesProject = (req.op === 'install' || req.op === 'remove') && local
  const settings = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: writesProject || trusted })
  // `capture`: git and npm never prompt or write to a terminal the desktop does not have.
  const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager: settings, commandOutput: 'capture' })
  const log: string[] = []
  const updated: string[] = []
  manager.setProgressCallback((event) => {
    if (event.type === 'result' && event.action === 'update' && event.message) updated.push(event.message)
    else if ((event.type === 'start' || event.type === 'progress' || event.type === 'error') && event.message) log.push(event.message)
  })

  switch (req.op) {
    case 'list':
      return {
        ok: true,
        projectTrusted: trusted,
        packages: manager.listConfiguredPackages().map((pkg) => ({
          source: pkg.source,
          scope: pkg.scope,
          filtered: pkg.filtered === true,
          installedPath: pkg.installedPath ?? null,
        })),
      }
    case 'install':
      if (!source) throw new Error('PACKAGE_SOURCE_REQUIRED')
      await manager.installAndPersist(source, { local })
      await settings.flush()
      throwSettingsErrors(settings, local ? 'project' : 'global')
      return { ok: true, log }
    case 'remove': {
      if (!source) throw new Error('PACKAGE_SOURCE_REQUIRED')
      const removed = await manager.removeAndPersist(source, { local })
      await settings.flush()
      throwSettingsErrors(settings, local ? 'project' : 'global')
      if (!removed) throw new Error('PACKAGE_NOT_FOUND')
      return { ok: true, removed, log }
    }
    case 'update':
      await manager.update(source || undefined)
      await settings.flush()
      return { ok: true, updated, log }
    case 'checkUpdates': {
      const updates = (await manager.checkForAvailableUpdates?.()) ?? []
      return {
        ok: true,
        updates: updates.map((u) => ({ source: u.source, displayName: u.displayName, type: u.type, scope: u.scope })),
      }
    }
    default:
      throw new Error(`Unknown package op: ${String(req.op)}`)
  }
}
