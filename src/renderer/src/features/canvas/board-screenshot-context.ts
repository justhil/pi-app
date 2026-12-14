import { nodeRect, type InkBBox } from '@shared/canvas-board-engine'
import type { CanvasBoardNode } from '@shared/canvas-types'

interface ScreenshotContext {
  board: { id: string; title: string }
  nodes: CanvasBoardNode[]
  area: InkBBox
  expandedId?: string
  selected?: readonly string[]
  strokeCount?: number
}

const short = (value: string, length: number) => value.replace(/\s+/g, ' ').trim().slice(0, length)
const rect = (x: number, y: number, w: number, h: number) => [x, y, w, h].map(Math.round).join(',')

/** A view quote only describes the pixels being sent. It does not need the
 * quadratic relationship graph, offscreen Markdown, media paths or raw ink. */
export function boardScreenshotContext({ board, nodes, area, expandedId, selected, strokeCount }: ScreenshotContext) {
  const { minX, minY, maxX, maxY } = area
  const lines = [
    '[空间画板 · ' + short(board.title, 80) + ' (id=' + board.id + ')]',
    (expandedId ? 'card=' + expandedId + ' ' : '') + 'view(x,y,w,h)=' + rect(minX, minY, maxX - minX, maxY - minY)
      + (strokeCount ? ' strokes=' + strokeCount : ''),
  ]
  if (expandedId) return lines.join('\n')
  const focus = selected && new Set(selected)
  let included = 0
  let visible = 0
  let remaining = 920
  for (const node of nodes) {
    if (node.type === 'group' || (focus && !focus.has(node.id))) continue
    const { x, y, w, h } = nodeRect(node)
    if (x >= maxX || y >= maxY || x + w <= minX || y + h <= minY) continue
    visible++
    if (included >= 12) continue
    const line = node.type + ' ' + node.id + ' ' + rect(x, y, w, h) + (node.title ? ' ' + short(node.title, 36) : '')
    if (line.length > remaining) continue
    lines.push(line)
    included++
    remaining -= line.length + 1
  }
  if (visible > included) lines.push('+' + (visible - included))
  return lines.join('\n')
}
