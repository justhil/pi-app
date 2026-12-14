import { CANVAS_TOOL_NAMES } from '@shared/canvas-tools'
import type { CanvasSurface } from '@shared/canvas-types'
import type { WorkerSlot } from '../worker-manager-types'
import { canvasHub } from './canvas-hub'
import { taskWindowInput } from './review-source'
import { windowTasks } from './window-task'

export interface CanvasToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
  isError?: boolean
}

const fail = (text: string): CanvasToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
})

/** Kept for backward compatibility if an old renderer handler replies. */
export function resolveCanvasToolFromRenderer(_callId: string, _result: CanvasToolResult): void {
  /* authoritative execution moved to Main CanvasHub */
}

export function cancelCanvasToolRequest(_callId: string): void {
  /* authoritative execution moved to Main CanvasHub */
}

export async function handleCanvasToolRequest(
  data: Record<string, unknown>,
  slot: WorkerSlot,
  post: (message: Record<string, unknown>) => void,
): Promise<void> {
  const callId = String(data.callId ?? '')
  if (!callId) return
  const tool = String(data.tool ?? '')
  if (!CANVAS_TOOL_NAMES.includes(tool)) {
    post({ type: 'canvas-tool-response', callId, result: fail(`canvas_unknown_tool: ${tool}`) })
    return
  }

  const args =
    data.args && typeof data.args === 'object' && !Array.isArray(data.args)
      ? (data.args as Record<string, unknown>)
      : {}

  const task = tool === 'canvas_present' && args.kind === 'board' && args.focus !== false &&
    typeof args.id === 'string' && typeof args.title === 'string' && args.title.trim()
    ? taskWindowInput.safeParse(args.payload).data : undefined
  const id = task ? String(args.id).trim() : ''
  const turn = task && windowTasks.current(slot)
  const view = task?.reviewWindow === 'app' ? 'Window' : 'Blender'
  const ctx = {
    sessionFile: slot.sessionFile, cwd: slot.cwd || null,
    toolCallId: typeof data.toolCallId === 'string' && data.toolCallId ? data.toolCallId : callId,
  }
  const previous = task && !task.reviewFiles ? canvasHub.getTaskSurface(id, ctx) : null
  // Repeated requests may switch the live target, not replace a human's board or poses.
  const reuse = previous && turn && windowTasks.owns(turn, previous, view)
  const onPresented = (surface: CanvasSurface) => {
    if (!task || !turn) return
    const offer = windowTasks.offer(turn, surface, view, task.taskApp, !reuse)
    if (offer) canvasHub.offerTaskWindow(offer)
  }
  if (reuse && previous) onPresented(previous)
  const result: CanvasToolResult = reuse
    ? { content: [{ type: 'text', text: JSON.stringify({ ok: true, id, reused: true }) }] }
    : await canvasHub.executeToolCall(tool, args, { ...ctx, onPresented })
  post({ type: 'canvas-tool-response', callId, result })
}
