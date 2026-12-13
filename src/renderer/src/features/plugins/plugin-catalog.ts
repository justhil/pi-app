import { resolveAdapterText, type AdapterJson } from '@extension-compat/adapter-schema'
import type { UnifiedPluginRow } from './use-plugins-hub-data'

export interface InstalledExtensionItem {
  id: string
  name?: string
  packageName?: string
  adapterId?: string
  registeredTools?: string[]
}

function extractSourcePackageName(source: string): string {
  const s = source.trim()
  if (s.startsWith('npm:')) {
    const body = s.slice(4)
    if (body.startsWith('@')) {
      const secondAt = body.indexOf('@', 1)
      return secondAt > 0 ? body.slice(0, secondAt) : body
    }
    const at = body.indexOf('@')
    return at > 0 ? body.slice(0, at) : body
  }
  if (s.startsWith('git:')) {
    const clean = s.slice(4).replace(/\.git$/i, '').replace(/#.*$/, '')
    const segs = clean.split('/').filter(Boolean)
    return segs[segs.length - 1] || clean
  }
  return s
}

function normalizePluginKey(raw: string): string {
  // A scoped npm package is not interchangeable with another owner's package.
  return raw.trim().toLowerCase()
}

export function isAdaptedPluginInstalled(
  adapter: AdapterJson,
  extensions: readonly InstalledExtensionItem[],
): boolean {
  const sourcePkg = adapter.install?.source ? extractSourcePackageName(adapter.install.source) : ''
  const candidateIdentities = new Set(
    [adapter.id, ...(adapter.match?.names ?? []), sourcePkg]
      .filter(Boolean)
      .map((name) => normalizePluginKey(name)),
  )

  for (const ext of extensions) {
    if (ext.adapterId) {
      if (ext.adapterId === adapter.id) return true
      continue
    }
    const identity = ext.packageName || ext.name
    if (identity && candidateIdentities.has(normalizePluginKey(identity))) return true
  }
  return false
}

export function hasConfigPage(adapter: AdapterJson): boolean {
  const c = adapter.config
  if (!c) return false
  return Boolean(c.customRenderer || (c.sections && c.sections.length > 0) || c.configFile || c.piSettingsKey)
}

export function deriveCapabilities(adapter: AdapterJson, t: (key: string) => string): string[] {
  const caps: string[] = []
  if (adapter.interact) caps.push(t('settings:extensions.capInteract'))
  if (adapter.statusBar) caps.push(t('settings:extensions.capStatusBar'))
  if (adapter.widget) caps.push(t('settings:extensions.capWidget'))
  if (adapter.sidePanel) caps.push(t('settings:extensions.capSidePanel'))
  if (hasConfigPage(adapter)) caps.push(t('settings:extensions.capConfig'))
  if (adapter.toolCard) caps.push(t('settings:extensions.capToolCard'))
  return caps
}

export type PluginGroup = 'standalone' | 'installed' | 'available'
export interface PluginEntry {
  key: string
  title: string
  description: string
  group: PluginGroup
  adapter?: AdapterJson
  row?: UnifiedPluginRow
  searchText: string
}

export function buildPluginEntries(adapters: readonly AdapterJson[], rows: UnifiedPluginRow[], lang: string): PluginEntry[] {
  const entries: PluginEntry[] = []
  const byId = new Map(adapters.map(adapter => [adapter.id, adapter]))
  const extensions = rows.flatMap(row => row.extension ? [row.extension] : [])
  function add(group: PluginGroup, key: string, adapter?: AdapterJson, row?: UnifiedPluginRow) {
    const info = adapter && resolveAdapterText(adapter, lang)
    const ext = row?.extension
    const title = row?.title || info?.displayName || adapter?.id || key
    const description = row?.subtitle || info?.description || ''
    const searchText = [title, description, adapter?.id, info?.sidePanel.label, adapter?.install?.source,
      ...(adapter?.match.names ?? []), ...(adapter?.match.tools ?? []), ...(adapter?.match.commands ?? []),
      ...Object.keys(adapter?.slash ?? {}), ext?.name, ext?.packageName, ...(ext?.registeredTools ?? []),
      ...(ext?.registeredCommands ?? [])].join(' ').toLowerCase()
    entries.push({ key, group, title, description, adapter, row, searchText })
  }
  for (const adapter of adapters) {
    if (adapter.tier === 'none') continue
    if (adapter.sidePanel && (adapter.kind === 'desktop' || adapter.alwaysVisible)) {
      add('standalone', 'panel:' + adapter.id, adapter)
    } else if (adapter.install?.source?.trim() && !isAdaptedPluginInstalled(adapter, extensions)) {
      add('available', 'install:' + adapter.id, adapter)
    }
  }
  for (const row of rows) {
    if (!row.extension) continue
    // Only the probe's exact binding can grant access to an extension's config.
    const adapter = row.extension.adapterId ? byId.get(row.extension.adapterId) : undefined
    add('installed', row.uid, adapter, row)
  }
  const order = { standalone: 0, installed: 1, available: 2 }
  return entries.sort((a, b) => order[a.group] - order[b.group] || a.title.localeCompare(b.title, lang))
}
