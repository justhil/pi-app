import { CANVAS_TOOL_NAMES } from '@shared/canvas-tools'
import { canvasHub } from './canvas-hub'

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
  slot: { cwd: string; sessionFile?: string | null; poolKey: string },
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

  const result = await canvasHub.executeToolCall(tool, args, {
    sessionFile: slot.sessionFile ?? null,
    cwd: slot.cwd || null,
  })

  post({ type: 'canvas-tool-response', callId, result })
}
