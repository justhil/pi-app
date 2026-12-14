import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import type {
  CanvasLibraryError, CanvasLibraryItem, CanvasLibraryListResult, CanvasLibraryScope,
} from '@shared/canvas-library'
import { canvasLibraryClient, onCanvasEvent } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { useUIStore } from '@renderer/stores/ui-store'
import { useCanvasStore } from './canvas-store'
import {
  closeCanvasDirectory, closeCanvasHistory, sameLibraryScope, useCanvasLibraryStore,
} from './canvas-library-store'

export const CANVAS_LIBRARY_BATCH_LIMIT = 256
type Catalog = Extract<CanvasLibraryListResult, { ok: true }>
interface Listing {
  key: string
  data?: Catalog
  pending: boolean
  error?: CanvasLibraryError
}

/** A cursor only makes sense within one generation. Never append pages from different inventories. */
export function useCanvasListing(
  scope: CanvasLibraryScope, revision: number, enabled: boolean, itemId?: string, trash = false, includeStorage = true,
) {
  const key = JSON.stringify([scope.sessionFile, scope.workspaceRoot, itemId, trash])
  const serial = useRef(0)
  const [listing, setListing] = useState<Listing>()
  const load = useCallback(async (previous?: Catalog) => {
    const ticket = ++serial.current
    const offset = previous ? (itemId ? previous.versions : previous.items).length : 0
    setListing(old => ({ key, pending: true, data: old?.key === key ? old.data : undefined }))
    const request = { ...scope, itemId, trash, offset, limit: CANVAS_LIBRARY_BATCH_LIMIT, includeStorage }
    try {
      const next = await canvasLibraryClient.list(request)
      if (ticket !== serial.current) return
      if (!next.ok) {
        setListing({ key, error: next.error, pending: false })
        return
      }
      if (previous && previous.generation !== next.generation) {
        setListing({ key, error: 'stale', pending: false })
        return
      }
      const data = !previous ? next : {
        ...next,
        items: itemId ? next.items : previous.items.concat(next.items),
        versions: previous.versions.concat(next.versions),
      }
      setListing({ key, data, pending: false })
    } catch {
      if (ticket === serial.current) setListing({ key, error: 'unavailable', pending: false })
    }
  }, [scope, itemId, trash, key, includeStorage])

  useEffect(() => {
    if (enabled) void load()
    return () => { serial.current++ }
  }, [enabled, load, revision])

  const page = listing?.key === key && enabled ? listing : undefined
  const data = page?.data
  const loaded = data ? (itemId ? data.versions : data.items).length : 0
  return {
    data, pending: page?.pending ?? enabled, error: page?.error, loaded,
    hasMore: Boolean(data && loaded < data.total),
    more: () => { if (data && !page?.pending && loaded < data.total) void load(data) },
    retry: () => void load(),
  }
}

export function activateCanvasBoard(boardId: string, manual = true): void {
  // Select the visible target before resuming subscriptions. Otherwise closing history
  // briefly watches a different board, which can consume its window projection offer.
  useCanvasStore.getState().selectSurface(boardId, manual)
  closeCanvasHistory()
  closeCanvasDirectory()
}

/** Closing or restoring an item is committed by Main. Never inject a historical copy as a writable board. */
export async function activateLatestVersion(
  scope: CanvasLibraryScope, item: CanvasLibraryItem, current: () => boolean, follow = false,
): Promise<CanvasLibraryError | undefined> {
  const id = item.latest.boardId
  const visible = () => useCanvasStore.getState().surfaces.some(board => board.id === id && board.library?.itemId === item.itemId)
  if (item.status === 'closed' || !visible()) {
    const opened = await canvasLibraryClient.open({ ...scope, mode: 'reopen', itemId: item.itemId, boardId: id })
    if (!opened.ok) return opened.error
    if (!current()) return
    if (opened.readonly || opened.item.itemId !== item.itemId || opened.surface.id !== id) return 'stale'
    if (!visible()) await useCanvasStore.getState().refreshBoard(id)
  }
  if (!current()) return
  if (!visible()) return 'unavailable'
  activateCanvasBoard(id, !follow)
}

export function useCanvasLibrary(sessionFile: string | null, popout: boolean, enabled: boolean) {
  const workspace = useUIStore(s => s.currentWorkspace)
  const mirrored = useCanvasStore(s => s.mirroredWorkspaceRoot)
  const workspaceRoot = popout ? mirrored : workspace || null
  const scope = useMemo(() => ({ sessionFile, workspaceRoot }), [sessionFile, workspaceRoot])
  const state = useCanvasLibraryStore()
  const history = state.history && sameLibraryScope(scope, state.history.scope) ? state.history : null
  const directory = state.directory && sameLibraryScope(scope, state.directory.scope) ? state.directory : null
  const unread = useCanvasStore(s => s.unreadSurfaceIds)
  const [revision, refresh] = useReducer((v: number) => v + 1, 0)

  useLayoutEffect(() => {
    if (state.history && !history) closeCanvasHistory()
    if (state.directory && (!directory || !enabled)) closeCanvasDirectory()
  }, [state.history, state.directory, history, directory, enabled])

  useEffect(() => {
    if (!enabled || !window.piDesktop) return
    let seen = -1
    return onCanvasEvent(event => {
      if (event.type !== 'canvas-library-changed' || event.generation <= seen) return
      if (event.sessionFile !== undefined &&
        normalizeSessionFileKey(event.sessionFile) !== normalizeSessionFileKey(sessionFile)) return
      seen = event.generation
      refresh()
    })
  }, [enabled, sessionFile, workspaceRoot])

  const catalog = useCanvasListing(scope, revision, enabled && Boolean(window.piDesktop || directory || history),
    undefined, false, Boolean(directory))
  const updated = useMemo(() => {
    const ids = new Set(unread)
    const result = new Set<string>()
    for (const item of catalog.data?.items ?? []) {
      if (item.hasUpdate || ids.has(item.latest.boardId)) result.add(item.itemId)
    }
    return result
  }, [unread, catalog.data])

  return { scope, history, directory, unread, updated, catalog, revision, refresh }
}

export type CanvasLibrary = ReturnType<typeof useCanvasLibrary>
