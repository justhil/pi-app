import { create } from 'zustand'
import { useUIStore } from '@renderer/stores/ui-store'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import { getSessionNavigationToken, isSessionNavigationCurrent } from '@renderer/lib/session-navigation'
import { ipcClient } from '@renderer/lib/ipc-client'
import { WORKSPACE_TEXT_MAX_BYTES } from '@shared/workspace-preview'
import type { AttachmentMeta } from './attachments'
import type { CanvasQuoteLocation } from '@shared/canvas-types'
import type { WorkbenchReference } from '@shared/workbench-reference'

export type { WorkbenchReference }
export type ReferenceSource = WorkbenchReference['source']

export type ReferenceAttachment = AttachmentMeta & { reference: WorkbenchReference }
export const useCanvasQuoteTarget = create<{ target: CanvasQuoteLocation | null }>(() => ({ target: null }))

/** Capture before the first await, including capturePage, not after the attachment is ready. */
export function quoteOrigin() {
  const { currentWorkspace, historySessionFile, currentSessionId } = useUIStore.getState()
  const token = getSessionNavigationToken()
  return () => {
    const now = useUIStore.getState()
    return isSessionNavigationCurrent(token) && now.currentWorkspace === currentWorkspace &&
      now.historySessionFile === historySessionFile && now.currentSessionId === currentSessionId
  }
}

export function attachReference(attachment: ReferenceAttachment): void {
  const focusOnly = useRightDockStore.getState().focusOnly
  useUIStore.setState({
    filesPreviewChatExpand: false, browserChatExpand: false, canvasChatExpand: false,
    ...(focusOnly ? { rightPanelCollapsed: true, rightPanelExpandedOnNarrow: false } : {}),
  })
  window.dispatchEvent(new CustomEvent('pi-desktop:composer-attach-files', { detail: { files: [attachment] } }))
}

export async function freezeWorkspaceFile(rel: string, name: string): Promise<ReferenceAttachment> {
  const workspaceRoot = useUIStore.getState().currentWorkspace
  if (!workspaceRoot) throw new Error('missing_root')
  if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) {
    const preview = await ipcClient.invoke('shell.readImagePreview', { workspaceRoot, path: rel })
    const image = /^data:(image\/(?:png|jpeg|gif|webp|bmp));base64,(.+)$/.exec(preview?.dataUrl ?? '')
    if (!image) throw new Error('missing_image')
    const saved = await ipcClient.invoke('clipboard.writeTempImage', { mimeType: image[1], data: image[2] })
    if (!saved?.path) throw new Error('missing_image')
    return { path: saved.path, name, kind: 'image', reference: { source: { type: 'files', rel }, text: rel, format: 'image' } }
  }
  const result = await ipcClient.invoke('workspace.fs.readText', { workspaceRoot, path: rel, maxBytes: WORKSPACE_TEXT_MAX_BYTES, snapshot: true })
  if (!result?.snapshotPath) throw new Error('snapshot_unavailable')
  return { path: result.snapshotPath, name, kind: 'file', reference: { source: { type: 'files', rel }, text: rel, format: 'document' } }
}
