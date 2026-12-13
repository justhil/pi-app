import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { resolveAdapterText, type AdapterJson } from '@extension-compat/adapter-schema'
import type { ExtensionInfo } from '@shared/ipc-contract'
import { invalidateRightPanelCatalog, loadNormalizedRightPanelPrefs } from '@renderer/lib/right-panel-runtime'
import { loadAdapterCatalog, useAdapterCatalog } from '@renderer/lib/adapter-catalog'
import { openSettingsToPage } from '@renderer/lib/agent-purge-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { hasConfigPage } from './plugin-catalog'
import { describeTransport } from '@renderer/features/settings/mcp-form'

export type PluginCategory = 'mcp' | 'skills' | 'extensions' | 'npm' | 'github' | 'diagnostics'

export interface UnifiedPluginRow {
  uid: string
  extension?: RawExt
  category: 'extensions' | 'mcp' | 'skills'
  iconKind: 'mcp' | 'skill' | 'extension'
  skillIcon?: string
  title: string
  badge: string
  subtitle: string
  enabled: boolean
  canToggle: boolean
  busy: boolean
  statusDot?: 'ok' | 'warn' | 'err'
  onToggle?: (next: boolean) => void
  onConfigure: () => void
}

interface RawSkill {
  key: string
  name: string
  description?: string
  enabled: boolean
  command?: string
  alias?: string
  icon?: string
}

type RawExt = ExtensionInfo

interface RawMcpRow {
  name: string
  scope: 'global' | 'project'
  config: Record<string, unknown>
  override?: Record<string, unknown>
}

interface RawMcpStatus {
  name: string
  state: string
}



function mapMcpDot(state?: string): 'ok' | 'warn' | 'err' | undefined {
  if (state === 'connected') return 'ok'
  if (state === 'needs-auth' || state === 'connecting') return 'warn'
  if (state === 'failed' || state === 'disconnected') return 'err'
  return undefined
}

function mapMcpRows(
  rows: RawMcpRow[],
  statusMap: Record<string, RawMcpStatus>,
  busyIds: Set<string>,
  t: (k: string) => string,
  onToggle: (row: RawMcpRow, next: boolean) => void,
): UnifiedPluginRow[] {
  return rows.map((row) => {
    const uid = `mcp:${row.name}`
    const enabled = row.config.enabled !== false
    const isRemote = typeof row.config.url === 'string'
    const kindDesc = isRemote ? t('common:pluginsHub.remoteMcpServer') : t('common:pluginsHub.localMcpServer')
    const detail = describeTransport(row.config)
    return {
      uid,
      category: 'mcp',
      iconKind: 'mcp',
      title: row.name,
      badge: t('common:pluginsHub.badgeMcp'),
      subtitle: detail ? `${kindDesc} · ${detail}` : kindDesc,
      enabled,
      canToggle: true,
      busy: busyIds.has(uid),
      statusDot: enabled ? mapMcpDot(statusMap[row.name]?.state) : undefined,
      onToggle: (next) => onToggle(row, next),
      onConfigure: () => openSettingsToPage('mcp'),
    }
  })
}

function mapExtensionRows(
  extensions: RawExt[],
  adapterMap: Map<string, AdapterJson>,
  lang: string,
  busyIds: Set<string>,
  t: (k: string) => string,
  onToggle: (ext: RawExt, next: boolean) => void,
  onConfigAdapter: (id: string) => void,
): UnifiedPluginRow[] {
  return extensions.map((ext) => {
    const uid = extensionKey(ext)
    const adapter = ext.adapterId ? adapterMap.get(ext.adapterId) : undefined
    const localized = adapter ? resolveAdapterText(adapter, lang) : null
    return {
      uid, extension: ext,
      category: 'extensions',
      iconKind: 'extension',
      title: localized?.displayName || ext.name || ext.id,
      badge: t('common:pluginsHub.badgeExtension'),
      subtitle: localized?.description || ext.description || ext.packageName || ext.id,
      enabled: Boolean(ext.piEnabled ?? ext.enabled ?? true),
      canToggle: Boolean(ext.piSync),
      busy: busyIds.has(uid),
      onToggle: ext.piSync ? (next) => onToggle(ext, next) : undefined,
      onConfigure: () => {
        if (adapter && hasConfigPage(adapter)) onConfigAdapter(adapter.id)
        else openSettingsToPage('extensions')
      },
    }
  })
}

function mapSkillRows(
  skills: RawSkill[],
  pres: Record<string, { alias?: string; icon?: string }>,
  busyIds: Set<string>,
  t: (k: string) => string,
  onToggle: (sk: RawSkill, next: boolean) => void,
): UnifiedPluginRow[] {
  return skills.map((sk) => {
    const uid = `skill:${sk.key}`
    const meta = pres[sk.key]
    return {
      uid,
      category: 'skills',
      iconKind: 'skill',
      skillIcon: meta?.icon || sk.icon,
      title: meta?.alias?.trim() || sk.alias?.trim() || sk.name,
      badge: t('common:pluginsHub.badgeSkill'),
      subtitle: sk.description || sk.command || sk.name,
      enabled: sk.enabled,
      canToggle: true,
      busy: busyIds.has(uid),
      onToggle: (next) => onToggle(sk, next),
      onConfigure: () => openSettingsToPage('skills'),
    }
  })
}

const extensionKey = (ext: RawExt) => ['ext', ext.source, ext.id].join(':')

export function usePluginsHubData(category: PluginCategory, scope: 'global' | 'project') {
  const { t, i18n } = useTranslation()
  const workspaceId = useUIStore((s) => s.currentWorkspace) || ''
  const requestExtensionConfig = useUIStore((s) => s.requestExtensionConfig)
  const catalog = useAdapterCatalog(workspaceId)
  const [skills, setSkills] = useState<RawSkill[]>([])
  const [skillPres, setSkillPres] = useState<Record<string, { alias?: string; icon?: string }>>({})
  const [extensions, setExtensions] = useState<RawExt[]>([])
  const [mcpRows, setMcpRows] = useState<RawMcpRow[]>([])
  const [mcpStatus, setMcpStatus] = useState<Record<string, RawMcpStatus>>({})
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())
  const [installingId, setInstallingId] = useState<string | null>(null)
  const generation = useRef(0)
  const [probeState, setProbeState] = useState<'loading' | 'error' | 'ready'>('loading')

  const setBusy = useCallback((id: string, on: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const reloadAll = useCallback(async () => {
    if ((useUIStore.getState().currentWorkspace || '') !== workspaceId) return
    const request = ++generation.current
    try {
      if (category === 'skills') {
        const [pres, result] = await Promise.all([
          ipcClient.invoke('settings.get', { key: 'skillPresentation' }),
          ipcClient.invoke('skills.list'),
        ])
        if (request !== generation.current) return
        setSkillPres(pres?.settings?.skillPresentation || {})
        setSkills(result?.skills ?? result?.candidates ?? [])
      } else if (category === 'mcp') {
        const result = await ipcClient.invoke('mcp.config.get')
        if (request !== generation.current) return
        if (!result?.ok) throw new Error(result?.error)
        const servers: RawMcpRow[] = result.servers || []
        setMcpRows(servers)
        const st = servers.length ? await ipcClient.invoke('mcp.status').catch(() => null) : null
        if (request !== generation.current) return
        setMcpStatus(Object.fromEntries(((st?.servers ?? []) as RawMcpStatus[]).map(s => [s.name, s])))
      } else if (category === 'extensions' || category === 'diagnostics') {
        await loadAdapterCatalog(workspaceId)
        if (request !== generation.current) return
        const result = await ipcClient.invoke('extensions.list', { workspaceId })
        if (request !== generation.current) return
        if (!Array.isArray(result?.extensions)) throw new Error('extensions.list')
        setExtensions(result.extensions)
      }
      setProbeState('ready')
    } catch {
      if (request === generation.current) setProbeState('error')
    }
  }, [workspaceId, category])

  const revision = category === 'extensions' || category === 'diagnostics' ? catalog?.revision : undefined
  useEffect(() => {
    setProbeState('loading')
    void reloadAll()
    return () => { generation.current++ }
  }, [reloadAll, revision])

  const refreshPanels = useCallback(async () => {
    if ((useUIStore.getState().currentWorkspace || '') !== workspaceId) return
    invalidateRightPanelCatalog()
    const { catalog, prefs, order } = await loadNormalizedRightPanelPrefs()
    const ui = useUIStore.getState()
    if ((ui.currentWorkspace || '') === workspaceId) ui.applyRightPanelRuntime(catalog, prefs, order)
  }, [workspaceId])

  const runMutation = useCallback(async (uid: string, work: () => Promise<{ ok?: boolean; error?: string } | null>) => {
    setBusy(uid, true)
    try {
      const res = await work()
      if (res && res.ok === false) toast.error(String(res.error || t('common:saveFailed')))
      await reloadAll()
      if (uid.startsWith('ext:')) await refreshPanels()
    } catch {
      toast.error(t('common:saveFailed'))
    } finally {
      setBusy(uid, false)
    }
  }, [reloadAll, refreshPanels, setBusy, t])

  const installCurated = useCallback(async (adapter: AdapterJson, displayName: string) => {
    if (installingId) return
    setInstallingId(adapter.id)
    try {
      const res = await ipcClient.invoke('extensions.install', { adapterId: adapter.id, scope, ...(workspaceId ? { workspaceId } : {}) })
      if (!res?.ok) { toast.error(`${displayName}: ${res?.error || t('common:operationFailed')}`); return }
      toast.success(displayName + ' · ' + t('common:pluginsHub.installed'))
      await loadAdapterCatalog(workspaceId, true)
      await Promise.all([reloadAll(), refreshPanels()])
    } catch {
      toast.error(t('settings:extensions.installFailed'))
    } finally {
      setInstallingId(null)
    }
  }, [installingId, scope, refreshPanels, reloadAll, t, workspaceId])

  const adapterMap = useMemo(() => new Map((catalog?.adapters ?? []).map((a) => [a.id, a])), [catalog?.adapters])

  const installedRows = useMemo(() => [
    ...mapMcpRows(mcpRows, mcpStatus, busyIds, t, (r, v) => void runMutation(`mcp:${r.name}`, () => ipcClient.invoke('mcp.server.patch', { name: r.name, target: r.override ? 'override' : r.scope, enabled: v }))),
    ...mapExtensionRows(extensions, adapterMap, i18n.language, busyIds, t, (e, v) => void runMutation(extensionKey(e), () => ipcClient.invoke('extensions.setEnabled', { extensionId: e.id, source: e.source, workspaceId, enabled: v })), requestExtensionConfig),
    ...mapSkillRows(skills, skillPres, busyIds, t, (s, v) => void runMutation(`skill:${s.key}`, () => ipcClient.invoke('skills.applyOverrides', { changes: [{ key: s.key, enabled: v }] }))),
  ], [workspaceId, adapterMap, busyIds, extensions, i18n.language, mcpRows, mcpStatus, requestExtensionConfig, runMutation, skillPres, skills, t])

  const refresh = useCallback(async () => {
    setProbeState('loading')
    try {
      await loadAdapterCatalog(workspaceId, true)
      await Promise.all([reloadAll(), refreshPanels()])
    } catch { setProbeState('error') }
  }, [workspaceId, refreshPanels, reloadAll])

  return { installedRows, installCurated, refresh, catalog, probeState, installingId }

}
