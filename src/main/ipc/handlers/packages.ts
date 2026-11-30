/**
 * pi packages from the settings page: `pi list`, `pi install`, `pi remove`, `pi update`
 * and `pi update --models`. The SDK's package manager does the work in the preview process,
 * so the desktop and terminal pi share one settings.json and one install folder.
 */
import { net } from 'electron'
import { errorMessage } from '@shared/error-message'
import { awaitWslVm } from '../../wsl/wsl-env'
import { workerManager } from '../../worker-manager'
import { configStore } from '../../config-store'
import { resolveActiveAgentDir } from '../../agent-dir'
import { sessionPreviewProcess } from '../../session-preview-process'
import { invalidateExtensionProbeCache } from '../../extension-probe-cache'
import { invalidateAdapterCatalog } from '../../../extension-compat/adapter-loader'
import { registerHandlerWithSchema } from '../registry'
import { packageInstallSchema, packageScopeSchema, packageSearchSchema, packageUpdateSchema } from '../schemas'
import { searchPiPackages } from '../../pi-package-search'
import { runSerializedInstall } from './extensions'

type Op = 'list' | 'install' | 'remove' | 'update' | 'checkUpdates' | 'refreshModels'

function projectDir(workspaceId?: string): string | null {
  const raw = workspaceId?.trim() || workerManager.cwd || configStore.get('currentProject')
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

async function run<T extends Record<string, unknown>>(
  op: Op,
  req: { workspaceId?: string; source?: string; local?: boolean },
): Promise<T> {
  await awaitWslVm()
  const project = projectDir(req.workspaceId)
  if (req.local && !project) throw new Error('PACKAGE_NO_PROJECT')
  return sessionPreviewProcess.packageOp<T>({
    op,
    cwd: project || process.cwd(),
    agentDir: resolveActiveAgentDir(),
    ...(req.source ? { source: req.source } : {}),
    ...(req.local ? { local: true } : {}),
  })
}

/** Installed code changed: the extensions list and running sessions pick it up. */
async function afterPackagesChanged(): Promise<void> {
  invalidateExtensionProbeCache()
  invalidateAdapterCatalog()
  if (workerManager.isRunning) await workerManager.reloadResources().catch(() => undefined)
}

function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: errorMessage(e) }
}

export function registerPackageHandlers(): void {
  registerHandlerWithSchema('ipc:packages.list', packageScopeSchema, async (req) => {
    try {
      const project = projectDir(req.workspaceId)
      const res = await run<{ packages?: unknown[]; projectTrusted?: boolean }>('list', req)
      return { ok: true, project, projectTrusted: res.projectTrusted === true, packages: res.packages ?? [] }
    } catch (e: unknown) {
      return { ...fail(e), packages: [] }
    }
  })

  registerHandlerWithSchema('ipc:packages.install', packageInstallSchema, async (req) =>
    runSerializedInstall(async () => {
      try {
        const res = await run<{ log?: string[] }>('install', { ...req, local: req.scope === 'project' })
        await afterPackagesChanged()
        return { ok: true, log: res.log ?? [] }
      } catch (e: unknown) {
        return fail(e)
      }
    }),
  )

  registerHandlerWithSchema('ipc:packages.remove', packageInstallSchema, async (req) =>
    runSerializedInstall(async () => {
      try {
        await run('remove', { ...req, local: req.scope === 'project' })
        await afterPackagesChanged()
        return { ok: true }
      } catch (e: unknown) {
        return fail(e)
      }
    }),
  )

  registerHandlerWithSchema('ipc:packages.update', packageUpdateSchema, async (req) =>
    runSerializedInstall(async () => {
      try {
        const res = await run<{ updated?: string[]; log?: string[] }>('update', req)
        if ((res.updated?.length ?? 0) > 0) await afterPackagesChanged()
        return { ok: true, updated: res.updated ?? [], log: res.log ?? [] }
      } catch (e: unknown) {
        return fail(e)
      }
    }),
  )

  registerHandlerWithSchema('ipc:packages.checkUpdates', packageScopeSchema, async (req) => {
    try {
      const res = await run<{ updates?: unknown[] }>('checkUpdates', req)
      return { ok: true, updates: res.updates ?? [] }
    } catch (e: unknown) {
      return { ...fail(e), updates: [] }
    }
  })

  registerHandlerWithSchema('ipc:packages.search', packageSearchSchema, async (req) => {
    try {
      // net.fetch follows the system proxy, like the rest of the app's downloads.
      const hits = await searchPiPackages(req.query, (url, init) => net.fetch(url, init))
      return { ok: true, packages: hits }
    } catch (e: unknown) {
      return { ...fail(e), packages: [] }
    }
  })

  registerHandlerWithSchema('ipc:models.refreshCatalog', packageScopeSchema, async (req) => {
    try {
      const res = await run<{ warnings?: string[] }>('refreshModels', req)
      // Live sessions keep their own model runtime: reload it so the new catalog shows up.
      if (workerManager.isRunning) void workerManager.broadcast('reloadModels').catch(() => undefined)
      return { ok: true, warnings: res.warnings ?? [] }
    } catch (e: unknown) {
      return fail(e)
    }
  })
}
