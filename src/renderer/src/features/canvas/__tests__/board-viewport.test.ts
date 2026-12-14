// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import type { CanvasBoardNode, CanvasSurface } from '@shared/canvas-types'
import { computeBoardSpatialReport } from '../board-layout'
import { TouchOwner } from '../board-gestures'
import { boardVisit, compatibleViewport, countOverlaps, forgetBoardHistory, historyForBoard, recenter } from '../board-viewport'

const viewport = { panX: 40, panY: 80, stageWidth: 600, stageHeight: 740, zoom: 1.7 }
const card: CanvasBoardNode = { id: 'first', type: 'note', x: 100, y: 50, w: 220, h: 110 }
function board(version: number, node = card): CanvasSurface {
  return {
    id: 'v' + version, title: 'test', kind: 'board', payload: { nodes: [node] }, source: 'user',
    hub: { epoch: 'day', instance: 1, seq: 1, state: 'saved' }, createdAt: 1, updatedAt: 2,
    library: { itemId: 'item', version }, interactionState: { manualViewport: true, viewport },
  }
}

describe('board observation and input', () => {
  it('preserves the centred world coordinate across real pane sizes', () => {
    fc.assert(fc.property(fc.integer({ min: 50, max: 8000 }), fc.integer({ min: 50, max: 8000 }), (w, h) => {
      const { x, y } = recenter(viewport, { w, h })
      expect((w / 2 - x) / viewport.zoom).toBeCloseTo((viewport.stageWidth / 2 - viewport.panX) / viewport.zoom)
      expect((h / 2 - y) / viewport.zoom).toBeCloseTo((viewport.stageHeight / 2 - viewport.panY) / viewport.zoom)
    }))
  })

  it('keeps matching manual views, discards incompatible or invalid observations', () => {
    expect(compatibleViewport(board(1), board(2, { ...card, markdown: 'changed' }))).toEqual({ viewport, manualViewport: true })
    for (const n of [{ ...card, x: 4500 }, { ...card, w: 100 }, { ...card, id: 'second' }, { ...card, type: 'image' as const }]) {
      expect(compatibleViewport(board(1), board(2, n))).toBeUndefined()
    }
    const hidden = { ...card, x: 9000 }
    expect(compatibleViewport(board(1, hidden), board(2, hidden))).toBeUndefined()
    const original = board(1)
    original.interactionState = { manualViewport: false, viewport }
    expect(compatibleViewport(original, board(2))).toBeUndefined()
    original.interactionState = { viewport: { ...viewport, panX: Infinity } }
    expect(boardVisit(original).visit).toBeUndefined()
  })

  it('keeps undo only while the original board instance is alive', () => {
    const original = board(1)
    const history = historyForBoard(original)
    history.push({ nodes: [], strokes: [], edges: [] })
    expect(historyForBoard(board(2)).canUndo()).toBe(false)
    expect(historyForBoard(board(1)).canUndo()).toBe(true)
    expect(historyForBoard({ ...original, hub: { ...original.hub!, instance: 2 } }).canUndo()).toBe(false)
    forgetBoardHistory(original.id)
    expect(historyForBoard(original).canUndo()).toBe(false)
  })

  it('the lightweight HUD count matches a full spatial read with overlapping groups, sparse and negative positions', () => {
    const value = fc.integer({ min: -400, max: 400 })
    const node = fc.record({ x: value, y: value, type: fc.constantFrom('group' as const, 'note' as const, 'image' as const) })
    fc.assert(fc.property(fc.array(node, { maxLength: 60 }), batch => {
      const nodes = batch.map((item, i) => ({ ...item, id: String(i), w: 150, h: 150 }))
      expect(countOverlaps(nodes)).toBe(computeBoardSpatialReport({ nodes }).overlaps.length)
    }), { seed: 5107, numRuns: 100 })
  })

  it('never splits a single multi-touch sequence between a board and an adjacent viewport', () => {
    const route = new TouchOwner()
    const a = document.createElement('div'), b = document.createElement('div')
    expect(route.accept(1, a, false)).toBe(true)
    expect(route.accept(2, b, false)).toBe(false)
    expect(route.accept(3, null, false)).toBe(false)
    expect(route.accept(4, a, false)).toBe(true)
    expect(route.accept(5, a, true)).toBe(false)
    expect(route.ignores(2)).toBe(true)
    expect(route.release(1)).toBe(false)
    expect(route.release(2)).toBe(true)
    expect(route.accept(6, null, false)).toBe(false)
    route.release(4)
    expect(route.accept(7, null, false)).toBe(true)
    route.reset()
    expect(route.accept(8, b, false)).toBe(true)
  })
})
