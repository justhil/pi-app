import { useEffect, useSyncExternalStore } from 'react'
import type { AdapterCatalog, AdapterJson } from '@extension-compat/adapter-schema'
import { ipcClient } from './ipc-client'

const snapshots = new Map<string, AdapterCatalog>()
const pending = new Map<string, Promise<AdapterCatalog>>()
const listeners = new Set<() => void>()
let activeWorkspace = ''
let epoch = 0
let version = 0

function notify(): void {
  version++
  for (const listener of listeners) listener()
}

export function activateAdapterWorkspace(workspaceId: string | null): void {
  activeWorkspace = workspaceId ?? ''
  notify()
  void loadAdapterCatalog(activeWorkspace).catch(() => {})
}

export function invalidateAdapterSnapshots(): void {
  epoch++
  snapshots.clear()
  pending.clear()
  notify()
  void loadAdapterCatalog(activeWorkspace).catch(() => {})
}

export function loadAdapterCatalog(workspaceId = activeWorkspace, refresh = false, revalidate = false): Promise<AdapterCatalog> {
  const existing = snapshots.get(workspaceId)
  if (!refresh && !revalidate && existing) return Promise.resolve(existing)
  if (pending.has(workspaceId)) return pending.get(workspaceId)!
  const started = epoch
  const payload: { workspaceId: string; refresh: boolean; knownRevision?: string } = { workspaceId, refresh }
  if (revalidate && !refresh && existing?.revision) payload.knownRevision = existing.revision
  const job = ipcClient.invoke('adapters.json.catalog', payload).then((result) => {
    if ('unchanged' in result && result.unchanged && existing) return existing
    const raw = result as AdapterCatalog
    const catalog = { ...raw, adapters: raw.adapters ?? [], errors: raw.errors ?? [], sources: raw.sources ?? {} }
    if (started === epoch) {
      const changed = snapshots.get(workspaceId)?.revision !== catalog.revision
      snapshots.set(workspaceId, catalog)
      if (changed) notify()
    }
    return catalog
  }).finally(() => { if (pending.get(workspaceId) === job) pending.delete(workspaceId) })
  pending.set(workspaceId, job)
  return job
}

export function revalidateActiveAdapterCatalog(): Promise<AdapterCatalog> {
  return loadAdapterCatalog(activeWorkspace, false, true)
}

export function currentAdapterCatalog(): readonly AdapterJson[] {
  return snapshots.get(activeWorkspace)?.adapters ?? []
}

export function useAdapterCatalog(workspaceId = activeWorkspace): AdapterCatalog | undefined {
  useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => version)
  useEffect(() => { void loadAdapterCatalog(workspaceId).catch(() => {}) }, [workspaceId])
  return snapshots.get(workspaceId)
}
