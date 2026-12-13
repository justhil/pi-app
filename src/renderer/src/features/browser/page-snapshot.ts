import type { CanvasBoardPayload, CanvasBoardNode } from '@shared/canvas-types'
import { workspacePathKey } from '@shared/workspace-path'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { showRightPanelTab } from '@renderer/stores/right-dock-store'
import { quoteOrigin } from '../composer/workbench-reference'
import { isSurfaceVisibleInSession, selectCanvasSession, useCanvasStore } from '../canvas/canvas-store'

// Both autosave and an explicitly opened document set filePath. Only append to the former.
export function canAppendSnapshot(filePath: string | undefined, managedBoardDir: string | undefined): boolean {
  if (!filePath) return true
  const path = workspacePathKey(filePath)
  const dir = workspacePathKey(managedBoardDir)
  return !!dir && path.slice(0, path.lastIndexOf('/')) === dir && path.endsWith('.canvas.json')
}

/** Static, session-scoped media. Never embed a second live browser or replace a different board. */
export async function importPageSnapshot(png: string, title: string, url: string, caption: string, width: number, height: number) {
  const current = quoteOrigin()
  const ui = useUIStore.getState()
  const sessionFile = selectCanvasSession(ui)
  const workspaceRoot = ui.currentWorkspace
  const targetId = useCanvasStore.getState().activeSurfaceId
  const saved = await ipcClient.invoke('canvas.asset.put', {
    dataBase64: png.slice(png.indexOf(',') + 1), mime: 'image/png', name: 'annotation.png', sessionFile, workspaceRoot,
  })
  if (!saved?.ok || !saved.assetPath) throw new Error('canvas_asset_unavailable')
  if (!current() || useUIStore.getState().rightPanelPrefs.canvas === false) return false
  const store = useCanvasStore.getState()
  if (store.activeSurfaceId !== targetId) return false
  const board = store.surfaces.find(s => s.id === targetId && s.kind === 'board' &&
    s.source === 'user' && !s.pinned && isSurfaceVisibleInSession(s, sessionFile) &&
    canAppendSnapshot((s.payload as CanvasBoardPayload).filePath, saved.managedBoardDir))
  const nodes = board ? (board.payload as CanvasBoardPayload).nodes : []
  const right = nodes.reduce((x, n) => Math.max(x, (n.x ?? 0) + (n.w ?? 0)), 0)
  const scale = Math.min(1, 580 / width, 760 / height)
  const node: CanvasBoardNode = {
    id: crypto.randomUUID(), type: 'image', trustScope: 'user', title: title + ' · ' + url,
    filePath: saved.assetPath, caption, x: right + 36, y: 36,
    w: Math.max(140, Math.round(width * scale)), h: Math.max(100, Math.round(height * scale)),
  }
  if (board) {
    store.updateSurface(board.id, { upsertNodes: [node], expandedNodeId: null, focusNodeId: 'fit' })
    store.selectSurface(board.id)
  } else {
    store.presentSurface({ id: crypto.randomUUID(), title: title.slice(0, 256), subtitle: url.slice(0, 512), kind: 'board', source: 'user',
      sessionFile, focus: true, payload: { nodes: [node] } })
  }
  showRightPanelTab('canvas')
  return true
}
