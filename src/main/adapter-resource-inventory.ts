import type { ResolvedPaths } from '@earendil-works/pi-coding-agent'
import { probeProjectPackage, type ExtensionProbeResult } from '../extension-compat/extension-probe'
import { adapterIdentity } from '../extension-compat/adapter-validation'

export interface RuntimeExtensionCapabilities {
  extensions: Array<{ path: string; source?: string; tools: string[]; commands: string[] }>
  errors: Array<{ path: string; error: string }>
}

function pathKey(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\/\/(?:wsl\.localhost|wsl\$)\/[^/]+\//i, '/')
}

export function applyRuntimeCapabilities(probes: ExtensionProbeResult[], runtime: RuntimeExtensionCapabilities): void {
  for (const probe of probes) {
    const paths = new Set((probe.mainFilePath ? [probe.mainFilePath] : probe.packageResourcePaths ?? []).map(pathKey))
    // The same package can be present in both scopes. A name alone cannot attribute a live tool.
    const root = probe.packageRoot && pathKey(probe.packageRoot) + '/'
    const owns = (path: string) => paths.has(pathKey(path)) || Boolean(root && pathKey(path).startsWith(root))
    const loaded = runtime.extensions.filter((extension) => owns(extension.path) ||
      (!root && !paths.size && !!probe.packageSource && extension.source === probe.packageSource))
    const errors = runtime.errors.filter((error) => owns(error.path))
    probe.registeredTools = [...new Set(loaded.flatMap((extension) => extension.tools))]
    probe.registeredCommands = [...new Set(loaded.flatMap((extension) => extension.commands))]
    probe.capabilitySource = 'runtime'
    probe.runtimeLoaded = loaded.length > 0
    probe.loadError = errors.length ? errors.map((error) => error.error).join('; ') : undefined
  }
}

export async function annotateExtensionInventory(
  sdk: typeof import('@earendil-works/pi-coding-agent'),
  cwd: string,
  agentDir: string,
  probes: ExtensionProbeResult[],
): Promise<ExtensionProbeResult[]> {
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir)
  const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager })
  // Resolves existing resources without executing extensions or installing missing packages.
  const paths: ResolvedPaths = await manager.resolve(async () => 'skip')
  const inventory = [...probes]
  const projectPackages = new Set<string>()
  for (const { metadata } of paths.extensions) {
    if (metadata.scope !== 'project' || metadata.origin !== 'package' || projectPackages.has(metadata.source)) continue
    projectPackages.add(metadata.source)
    const root = metadata.packageRoot ?? manager.getInstalledPath(metadata.source, 'project')
    const probe = root && probeProjectPackage(root, metadata.source, cwd)
    if (probe) inventory.push(probe)
  }
  return inventory.map((probe) => {
    const resources = paths.extensions.filter(({ path, metadata }) => {
      if (probe.mainFilePath) return path === probe.mainFilePath
      if (probe.piScope && metadata.scope !== probe.piScope) return false
      if (probe.packageSource) return metadata.source === probe.packageSource
      return adapterIdentity(metadata.source) === adapterIdentity(probe.packageName || probe.name)
    })
    return {
      ...probe,
      capabilitySource: 'static' as const,
      // Pi deduplicates packages by identity, with the project taking precedence. A global
      // install may still have a settings switch, but cannot contribute a panel in that project.
      ...(resources.length || probe.inSettingsPackages ? {
        enabled: resources.some((resource) => resource.enabled),
        packageResourcePaths: resources.map((resource) => resource.path),
      } : {}),
    }
  })
}
