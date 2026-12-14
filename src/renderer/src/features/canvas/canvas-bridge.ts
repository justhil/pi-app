import { ipcClient } from '@renderer/lib/ipc-client'
import { sendComposerPrompt } from '@renderer/lib/send-composer-prompt'
import { useUIStore } from '@renderer/stores/ui-store'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import type { CanvasBoardDocumentV1, CanvasQuoteLocation } from '@shared/canvas-types'
import { attachReference, quoteOrigin } from '@renderer/features/composer/workbench-reference'
import { quoteCanvasToComposer, selectCanvasSession, useCanvasStore } from './canvas-store'

export function isCanvasPopoutWindowMode(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URLSearchParams(window.location.search).get('window') === 'canvas-popout'
  } catch {
    return false
  }
}

export function getActiveCanvasWorkspaceRoot(): string | null {
  if (isCanvasPopoutWindowMode()) {
    return useCanvasStore.getState().mirroredWorkspaceRoot
  }
  return useUIStore.getState().currentWorkspace || null
}

export function getActiveCanvasSessionFile(): string | null {
  if (isCanvasPopoutWindowMode()) {
    return useCanvasStore.getState().mirroredSessionFile
  }
  return selectCanvasSession(useUIStore.getState())
}

export interface SubmitCanvasToAiInput {
  location?: CanvasQuoteLocation
  text: string
  imageBase64?: string
  imageMimeType?: 'image/png' | 'image/jpeg' | 'image/webp'
  imageName?: string
  sendImmediately: boolean
}

/**
 * Unified "stay on Canvas & submit to AI" bridge:
 * - In detached Pop-out window: forwards through main process to the main window so worker/session/config barriers remain authoritative.
 * - In main window: writes captured PNG/JPEG via `clipboard.writeTempImage`, stages attachment or sends directly through `sendComposerPrompt`.
 */
export async function submitCanvasPromptToAi(input: SubmitCanvasToAiInput): Promise<{ ok: boolean; error?: string }> {
  const current = quoteOrigin()
  if (isCanvasPopoutWindowMode()) {
    try {
      const res = await ipcClient.invoke('canvas.popout.submitPrompt', {
        text: input.text,
        imageBase64: input.imageBase64,
        imageMimeType: input.imageMimeType,
        imageName: input.imageName,
        sendImmediately: input.sendImmediately,
        location: input.location,
        sessionFile: getActiveCanvasSessionFile(), workspaceRoot: getActiveCanvasWorkspaceRoot(),
      })
      return res?.ok ? { ok: true } : { ok: false, error: 'main_window_unavailable' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  let imagePath = ''
  if (input.imageBase64) {
    const mimeType = input.imageMimeType ?? 'image/png'
    try {
      const res = await ipcClient.invoke('clipboard.writeTempImage', {
        data: input.imageBase64,
        mimeType,
      })
      if (res?.path) {
        imagePath = String(res.path)
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  if (!current()) return { ok: false, error: 'session_changed' }
  if (input.imageBase64 && !imagePath) return { ok: false, error: 'image_unavailable' }
  if (input.location && !input.sendImmediately) {
    attachReference({ path: imagePath || input.location.surfaceId, name: input.location.title,
      kind: imagePath ? 'image' : 'file', reference: { source: { type: 'canvas', ...input.location },
        format: imagePath ? 'image' : 'text', text: input.text } })
    return { ok: true }
  }
  const finalText = imagePath ? `${imagePath}\n${input.text}` : input.text

  if (!input.sendImmediately) {
    quoteCanvasToComposer(
      input.text,
      imagePath
        ? [
            {
              path: imagePath,
              name: input.imageName || `canvas-${Date.now()}.png`,
              kind: 'image',
            },
          ]
        : [],
    )
    return { ok: true }
  }

  const ui = useUIStore.getState()
  if (!ui.currentWorkspace && !ui.ephemeralSandboxDraft) {
    quoteCanvasToComposer(
      input.text,
      imagePath
        ? [
            {
              path: imagePath,
              name: input.imageName || `canvas-${Date.now()}.png`,
              kind: 'image',
            },
          ]
        : [],
    )
    return { ok: false, error: 'no_workspace' }
  }

  try {
    const sent = await sendComposerPrompt(finalText)
    return sent ? { ok: true } : { ok: false, error: 'empty_prompt' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function abortActiveAiRunFromCanvas(): Promise<void> {
  if (isCanvasPopoutWindowMode()) {
    await ipcClient.invoke('canvas.popout.abortRun').catch(() => {})
    return
  }
  const ui = useUIStore.getState()
  await ipcClient
    .invoke('prompt.abort', { sessionFile: ui.historySessionFile ?? undefined })
    .catch(() => {})
}

export function openBoardDocumentInCanvas(
  doc: CanvasBoardDocumentV1,
  opts?: { reveal?: boolean },
): void {
  const store = useCanvasStore.getState()
  store.presentSurface({
    // Imported IDs identify the source document, not permission to overwrite an existing delivery.
    id: crypto.randomUUID(),
    title: doc.title,
    subtitle: doc.subtitle,
    kind: 'board',
    payload: doc.payload,
    source: 'user',
    sessionFile: getActiveCanvasSessionFile(),
    focus: true,
  })
  if (opts?.reveal !== false && !isCanvasPopoutWindowMode()) {
    useRightDockStore.getState().activatePanelSmart('canvas')
    useUIStore.getState().revealRightPanel()
  }
}

export async function openCanvasBoardFileByPath(
  filePath: string,
  workspaceRoot?: string | null,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await ipcClient.invoke('canvas.board.open', {
      filePath,
      workspaceRoot: workspaceRoot ?? getActiveCanvasWorkspaceRoot(),
    })
    if (!res?.ok || !res.document) {
      return { ok: false, error: String(res?.error || 'open_failed') }
    }
    openBoardDocumentInCanvas(res.document as CanvasBoardDocumentV1, { reveal: true })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
