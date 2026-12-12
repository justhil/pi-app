import { useEffect, useState } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'
import { outsideWorkspaceShare } from '@renderer/lib/open-workspace-path'

const cache = new Map<string, { dataUrl: string; expires: number }>()
const pending = new Map<string, Promise<string | null>>()
const MAX_CHARS = 16 * 1024 * 1024
let cacheSize = 0

function forget(key: string) {
  cacheSize -= cache.get(key)?.dataUrl.length ?? 0
  cache.delete(key)
}

function remember(key: string, dataUrl: string, ttl: number) {
  if (!dataUrl || dataUrl.length > MAX_CHARS) return
  forget(key)
  for (const oldest of cache.keys()) {
    if (cache.size < 48 && cacheSize + dataUrl.length <= MAX_CHARS) break
    forget(oldest)
  }
  cache.set(key, { dataUrl, expires: Date.now() + ttl })
  cacheSize += dataUrl.length
}

function clipboardPath(path: string) {
  return /(?:^|[\\/])pi-clipboard-[^\\/]+$/i.test(path)
}

export function rememberImagePreviewDataUrl(path: string, dataUrl: string): void {
  if (clipboardPath(path)) remember(path, dataUrl, 300_000)
}

async function load(workspaceRoot: string | null, path: string) {
  if (outsideWorkspaceShare(path, workspaceRoot)) return null
  if (clipboardPath(path) && /^(?:[a-z]:)?[/\\](?![/\\])/i.test(path)) {
    const res = await ipcClient.invoke('clipboard.readTempImage', { path })
    if (res?.ok && res.dataUrl) return res.dataUrl as string
  }
  if (!workspaceRoot) return null
  const res = await ipcClient.invoke('shell.readImagePreview', { workspaceRoot, path })
  return res?.ok && res.dataUrl ? res.dataUrl as string : null
}

// undefined = loading, null = unavailable. Never display an old request under a new key.
export function useImagePreview(workspaceRoot: string | null, path: string | null) {
  const key = path ? JSON.stringify([workspaceRoot, path]) : ''
  const [result, setResult] = useState<{ key: string; url: string | null }>()
  useEffect(() => {
    if (!path) return
    // Only the composer's own pre-seeded images may be reused across workspaces.
    const hit = cache.get(key) ?? (clipboardPath(path) ? cache.get(path) : undefined)
    if (hit && hit.expires > Date.now()) {
      setResult({ key, url: hit.dataUrl })
      return
    }
    forget(key)
    let request = pending.get(key)
    if (!request) {
      request = load(workspaceRoot, path).then(url => {
        if (url) remember(key, url, clipboardPath(path) ? 300_000 : 5_000)
        return url
      }).catch(() => null).finally(() => pending.delete(key))
      pending.set(key, request)
    }
    let active = true
    void request.then(url => { if (active) setResult({ key, url }) })
    return () => { active = false }
  }, [key, path, workspaceRoot])
  return !path ? null : result?.key === key ? result.url : undefined
}
