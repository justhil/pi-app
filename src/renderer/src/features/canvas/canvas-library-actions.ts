import i18n from 'i18next'
import { toast } from 'sonner'
import type { CanvasLibraryError, CanvasLibraryOpen, CanvasLibraryScope } from '@shared/canvas-library'
import type { CanvasSurface } from '@shared/canvas-types'
import { canvasLibraryClient } from '@renderer/lib/ipc-client'
import { userActionToast } from '@renderer/lib/startup-toast-guard'
import { closeCanvasHistory, sameLibraryScope, useCanvasLibraryStore } from './canvas-library-store'

export function canvasLibraryError(error: CanvasLibraryError): string {
  return i18n.t('canvas:library.error.' + error)
}

export function formatCanvasBytes(bytes: number): string {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  const value = (bytes / 1024 ** unit).toLocaleString(i18n.language, { maximumFractionDigits: 1 })
  return value + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
}

/** Reopen through Main. A toast retains identifiers, never a stale board or its attachment bytes. */
export async function reopenClosedCanvases(requests: CanvasLibraryOpen[], current = () => true): Promise<number> {
  let failed = 0
  const history = useCanvasLibraryStore.getState().history
  for (const request of requests) {
    try {
      const result = await canvasLibraryClient.open(request)
      if (!result.ok || result.readonly || (request.itemId && result.item.itemId !== request.itemId)
        || (request.boardId && result.surface.id !== request.boardId)) {
        failed++
        continue
      }
      const { useCanvasStore } = await import('./canvas-store')
      const visible = () => useCanvasStore.getState().surfaces.some(board => board.id === result.surface.id)
      if (!visible()) await useCanvasStore.getState().refreshBoard(result.surface.id)
      if (!visible()) {
        failed++
        continue
      }
      if (requests.length !== 1) continue
      const { getActiveCanvasSessionFile, getActiveCanvasWorkspaceRoot } = await import('./canvas-bridge')
      const scope: CanvasLibraryScope = {
        sessionFile: getActiveCanvasSessionFile(), workspaceRoot: getActiveCanvasWorkspaceRoot(),
      }
      if (current() && history === useCanvasLibraryStore.getState().history && !history && sameLibraryScope(scope, request)) {
        useCanvasStore.getState().selectSurface(result.surface.id)
      }
    } catch {
      failed++
    }
  }
  return failed
}

export function notifyCanvasClosed(closed: CanvasSurface[], failed: number): void {
  if (failed) toast.error(i18n.t('canvas:library.closeFailed', { count: failed }))
  if (!closed.length) return
  const history = useCanvasLibraryStore.getState().history
  if (history && closed.some(board => board.library?.itemId === history.itemId)) closeCanvasHistory()
  const requests: CanvasLibraryOpen[] = closed.map(board => ({
    mode: 'reopen',
    ...(board.library ? { itemId: board.library.itemId } : { boardId: board.id }),
    sessionFile: board.sessionFile ?? null,
    workspaceRoot: board.library?.workspaceRoot ?? null,
  }))
  userActionToast.success(i18n.t('canvas:library.closedNotice', { count: requests.length }), {
    duration: 6500,
    action: {
      label: i18n.t('canvas:board.undo'),
      onClick: async () => {
        const count = await reopenClosedCanvases(requests)
        if (count) toast.error(i18n.t('canvas:library.reopenFailed', { count }))
      },
    },
  })
}
