import { create } from 'zustand'
import type { CanvasLibraryItem, CanvasLibraryScope } from '@shared/canvas-library'
import type { CanvasSurface } from '@shared/canvas-types'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'

export interface CanvasHistoryView {
  scope: CanvasLibraryScope
  itemId: string
  surface: CanvasSurface
  compareWith?: CanvasSurface
  /** When comparing from history, Back resumes that version instead of switching to the live board. */
  returnTo?: string
  /** The board was replaced while in use. Do not grab focus from another part of the app. */
  retained?: boolean
  showRight?: boolean
}

export interface CanvasLibraryRoute {
  scope: CanvasLibraryScope
  trash?: boolean
  itemId?: string
}

interface CanvasLibraryState {
  transferring: boolean
  history: CanvasHistoryView | null
  directory: CanvasLibraryRoute | null
}

// Window-local and intentionally outside the persisted/editable surface inventory.
export const useCanvasLibraryStore = create<CanvasLibraryState>(() => ({ history: null, directory: null, transferring: false }))

export function sameLibraryScope(a: CanvasLibraryScope, b: CanvasLibraryScope): boolean {
  return normalizeSessionFileKey(a.sessionFile) === normalizeSessionFileKey(b.sessionFile)
    && normalizeSessionFileKey(a.workspaceRoot) === normalizeSessionFileKey(b.workspaceRoot)
}

export function isCanvasLibraryBusy(): boolean {
  const { history, directory, transferring } = useCanvasLibraryStore.getState()
  return Boolean(history || directory || transferring)
}

export function showCanvasDirectory(scope: CanvasLibraryScope, itemId?: string, trash = false): void {
  useCanvasLibraryStore.setState({ directory: { scope, itemId, ...(trash && { trash }) }, transferring: false })
}

export function closeCanvasDirectory(): void {
  if (useCanvasLibraryStore.getState().directory) useCanvasLibraryStore.setState({ directory: null })
}

export function showCanvasHistory(
  scope: CanvasLibraryScope,
  item: CanvasLibraryItem,
  surface: CanvasSurface,
  compareWith?: CanvasSurface,
): void {
  const current = useCanvasLibraryStore.getState().history
  const returnTo = compareWith && current?.itemId === item.itemId && sameLibraryScope(current.scope, scope)
    ? current.returnTo ?? current.surface.id
    : undefined
  useCanvasLibraryStore.setState({
    history: { scope, itemId: item.itemId, surface, compareWith, returnTo }, transferring: false,
    directory: null,
  })
}

/** A new delivery must not replace the version already being inspected. */
export function showCanvasPrevious(scope: CanvasLibraryScope, surface: CanvasSurface): void {
  const history = useCanvasLibraryStore.getState().history
  if (!surface.library || (history && sameLibraryScope(history.scope, scope))) return
  useCanvasLibraryStore.setState({ history: { scope, itemId: surface.library.itemId, surface, retained: true } })
}

export function closeCanvasHistory(): void {
  const { history, transferring } = useCanvasLibraryStore.getState()
  if (history || transferring) useCanvasLibraryStore.setState({ history: null, transferring: false })
}

export function exitCanvasComparison(): void {
  const history = useCanvasLibraryStore.getState().history
  if (!history?.compareWith) return
  const { scope, itemId, surface, compareWith, returnTo } = history
  const previous = [surface, compareWith].find(board => board.id === returnTo)
  useCanvasLibraryStore.setState({ history: previous ? { scope, itemId, surface: previous } : null })
}
