import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  CanvasLibraryChange, CanvasLibraryError, CanvasLibraryTarget,
} from '@shared/canvas-library'
import { canvasLibraryClient } from '@renderer/lib/ipc-client'
import { activateLatestVersion, type CanvasLibrary } from './canvas-library'
import { canvasLibraryError, formatCanvasBytes, reopenClosedCanvases } from './canvas-library-actions'
import type { LibraryRow } from './canvas-library-rows'
import {
  closeCanvasHistory, showCanvasHistory, useCanvasLibraryStore, type CanvasLibraryRoute,
} from './canvas-library-store'

interface CleanupPreview {
  rows: LibraryRow[]
  generation: number
  revision: number
  token: string
  bytes: number
  versionCount: number
}

interface Notice {
  text: string
  undo?: { action: 'close' | 'trash'; targets: CanvasLibraryTarget[] }
}

export function useLibraryOperations(
  library: CanvasLibrary, route: CanvasLibraryRoute, generation: number | undefined, clearSelection: () => void,
) {
  const { t } = useTranslation()
  const { scope, refresh, revision, history } = library
  const [preview, setPreview] = useState<CleanupPreview | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [error, setError] = useState<string>()
  const [operation, setOperation] = useState<'read' | 'commit'>()
  const pending = useRef(false)
  const current = () => useCanvasLibraryStore.getState().directory === route
  const stale = Boolean(preview && (preview.revision !== revision || preview.generation !== generation))

  const fail = (reason: CanvasLibraryError) => {
    setError(canvasLibraryError(reason))
    if (reason === 'stale' || reason === 'not_found') {
      clearSelection()
      refresh()
    }
  }
  const run = async (perform: () => Promise<void>, kind: 'read' | 'commit' = 'read') => {
    if (pending.current || !current()) return
    pending.current = true
    setOperation(kind)
    setError(undefined)
    try {
      await perform()
    } catch {
      if (current()) fail('unavailable')
    } finally {
      pending.current = false
      if (current()) setOperation(undefined)
    }
  }

  const view = (row: LibraryRow, compareBase?: string) => run(async () => {
    if (!compareBase && (!row.detail || row.latest)) {
      const error = await activateLatestVersion(scope, row.item, current)
      if (current() && error) fail(error)
      return
    }
    const ids = [row.version.boardId]
    if (compareBase && compareBase !== row.version.boardId) ids.push(compareBase)
    const results = await Promise.all(ids.map(boardId =>
      canvasLibraryClient.open({ ...scope, itemId: row.item.itemId, boardId, mode: 'view' })))
    if (!current()) return
    const boards = []
    for (const [index, result] of results.entries()) {
      if (!result.ok) return fail(result.error)
      if (!result.readonly || result.item.itemId !== row.item.itemId || result.surface.id !== ids[index]) return fail('stale')
      boards.push(result.surface)
    }
    boards.sort((a, b) => (a.library?.version ?? 0) - (b.library?.version ?? 0))
    showCanvasHistory(scope, row.item, boards[0], boards[1])
  })

  const reportFailures = (failed: Array<CanvasLibraryTarget & { error: CanvasLibraryError }>) => {
    if (!failed.length) return
    const reason = canvasLibraryError(failed[0].error)
    setError(t('canvas:library.partialFailure', { count: failed.length, reason }))
  }

  const change = (action: CanvasLibraryChange['action'], targets: CanvasLibraryTarget[]) => run(async () => {
    if (!targets.length || generation === undefined) return
    const result = await canvasLibraryClient.change({ ...scope, generation, action, targets })
    if (!current()) return
    if (!result.ok) return fail(result.error)
    reportFailures(result.failed)
    const count = result.changed.length
    if (count) {
      if (action !== 'restore' && history && result.changed.some(target =>
        target.itemId === history.itemId && (!target.boardId || target.boardId === history.surface.id
          || target.boardId === history.compareWith?.id))) closeCanvasHistory()
      const text = t(action === 'close' ? 'canvas:library.closedNotice' :
        action === 'trash' ? 'canvas:library.trashNotice' : 'canvas:library.restoreNotice', { count })
      setNotice({ text, undo: action === 'restore' ? undefined : { action, targets: result.changed } })
      clearSelection()
    }
    refresh()
  }, 'commit')

  const undo = () => {
    const job = notice?.undo
    if (!job) return
    if (job.action === 'trash') return change('restore', job.targets)
    return run(async () => {
      const count = await reopenClosedCanvases(job.targets.map(target => ({ ...scope, ...target, mode: 'reopen' })), current)
      if (!current()) return
      if (count) setError(t('canvas:library.reopenFailed', { count }))
      setNotice(null)
      refresh()
    }, 'commit')
  }

  const inspect = (rows: LibraryRow[]) => run(async () => {
    if (generation === undefined || !rows.length || rows.some(row => row.item.status !== 'trash')) return
    const targets = rows.map(row => row.target)
    const result = await canvasLibraryClient.cleanup({ ...scope, action: 'preview', generation, targets })
    if (!current()) return
    if (!result.ok) return fail(result.error)
    if (result.failed.length) return reportFailures(result.failed)
    if (!result.token || result.generation !== generation) return fail('stale')
    setPreview({ rows, generation, revision, token: result.token, bytes: result.bytes, versionCount: result.versionCount })
  })

  const confirm = () => run(async () => {
    if (!preview || stale) return
    const { token, generation, rows } = preview
    // Submit exactly the set Main priced. Never rebuild this from a refreshed list or current checkboxes.
    const targets = rows.map(row => row.target)
    const result = await canvasLibraryClient.cleanup({ ...scope, action: 'confirm', generation, targets, token })
    if (!current()) return
    setPreview(null)
    if (!result.ok) return fail(result.error)
    reportFailures(result.failed)
    const size = formatCanvasBytes(result.bytes)
    setNotice({ text: result.failed.length
      ? t('canvas:library.cleanupPartial', { size })
      : t('canvas:library.cleanupNotice', { count: result.versionCount, size }) })
    clearSelection()
    refresh()
  }, 'commit')

  return {
    view, change, undo, inspect, confirm, notice, error, busy: Boolean(operation), committing: operation === 'commit', preview, stale,
    cancel: () => { setPreview(null); setError(undefined) },
    reset: () => { setError(undefined); setNotice(null) },
  }
}
