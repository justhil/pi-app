import { describe, expect, it } from 'vitest'
import type { CanvasBoardNode } from '@shared/canvas-types'
import { boardScreenshotContext } from '../board-screenshot-context'

const board = { id: 'notes', title: '演算' }
const area = { minX: -20, minY: 5, maxX: 180, maxY: 205 }
const nodes: CanvasBoardNode[] = [
  { type: 'note', id: 'left', x: -90, y: 100, w: 100, h: 100, markdown: 'hidden markdown' },
  { type: 'image', id: 'right', x: 120, y: 0, w: 80, h: 70, filePath: '/hidden/image.png' },
  { type: 'note', id: 'outside', x: 180, y: 100, w: 200, h: 300, title: 'hidden' },
]

describe('screenshot context', () => {
  it('maps a partial view without including hidden content or source paths', () => {
    const quote = boardScreenshotContext({ board, nodes, area })
    expect(quote).toContain('view(x,y,w,h)=-20,5,200,200')
    expect(quote).toContain('note left')
    expect(quote).toContain('image right')
    expect(quote).not.toMatch(/hidden|outside/)
  })
  it('describes only the lasso, including ink-only selections and the local space of an expanded card', () => {
    const lasso = boardScreenshotContext({ board, nodes, area, selected: ['left'] })
    expect(lasso).toContain('note left')
    expect(lasso).not.toContain('right')
    expect(boardScreenshotContext({ board, nodes, area, selected: [], strokeCount: 2 })).toMatch(/strokes=2$/)
    const expanded = boardScreenshotContext({ board, nodes, area, expandedId: 'right' })
    expect(expanded).toContain('card=right')
    expect(expanded).not.toContain('left')
  })
  it('bounds even a dense page with long titles and reports omitted cards', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ ...nodes[0], id: 'item-' + i, title: '演算'.repeat(1024) }))
    const quote = boardScreenshotContext({ board, nodes: many, area })
    expect(quote.length).toBeLessThan(1100)
    expect(quote).toMatch(/\+288$/)
  })
})
