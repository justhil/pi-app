import { describe, expect, it, vi } from 'vitest'
import { CanvasHub, type CanvasToolExecutionResult } from '../canvas-hub'
import type { CanvasBoardPayload } from '@shared/canvas-types'
import { CANVAS_TOOL_DEFS } from '@shared/canvas-tools'
import { capabilityCatalog, capabilitySectionMap } from '../../capabilities/catalog'

vi.mock('../../window', () => ({ getMainWindow: () => null }))

const scope = { sessionFile: 's.jsonl', cwd: null }
const hub = () => new CanvasHub({ persistToDisk: false, broadcastToElectron: () => {} })
const notes = (count: number, text = 'v1') => Array.from({ length: count }, (_, i) => ({
  id: 'n' + i, type: 'note' as const, title: 'Note ' + i, markdown: text,
}))
const present = (h: CanvasHub, id: string, nodes = notes(1)) =>
  h.executeToolCall('canvas_present', { id, title: id, kind: 'board', payload: { nodes } }, scope)
const read = (h: CanvasHub, args: Record<string, unknown> = {}) => h.executeToolCall('canvas_read', args, scope)

function text(response: CanvasToolExecutionResult) {
  expect(response.isError).toBeFalsy()
  const first = response.content[0]
  if (first.type !== 'text') throw new Error('Expected a text result')
  return first.text
}

describe('canvas tool context', () => {
  it('keeps direct registration, review restrictions and common examples within the ordinary and autonomous budgets', () => {
    const path = 'D:/pi Desktop/resources/scripts'
    const tools = JSON.stringify(CANVAS_TOOL_DEFS.map(d => ({ type: 'function', function: {
      name: d.name, description: d.description, parameters: d.parameters,
    } })))
    const basic = capabilitySectionMap(['canvas']).canvas
    const full = capabilitySectionMap(['canvas'], path).canvas
    const catalog = capabilityCatalog(path).find(c => c.id === 'canvas')!
    expect(catalog.tools).toBe(4)
    for (const name of ['reviewFile', 'reviewWindow', 'filePath', 'upsertNodes', 'upsertStrokes', 'includeScreenshot', 'inkRegions']) {
      expect(tools).toContain(name)
    }
    expect(tools).toContain('excluded from read/update/close')
    expect(basic).not.toContain('taskApp')
    expect(full).toContain('taskApp')
    expect(catalog.promptTokens).toBe(Math.round(tools.length / 4) + Math.round(basic.length / 4) + 10)
    expect(catalog.promptTokens).toBeLessThanOrEqual(1400)
    expect(catalog.promptTokens + catalog.workspaceTokens!).toBeLessThanOrEqual(2050)
    if (process.env.PI_CANVAS_COST) console.info('canvas catalog', JSON.stringify({
      definitions: tools.length, basic: basic.length, extra: full.length - basic.length - 2,
      tokens: catalog.promptTokens, total: catalog.promptTokens + catalog.workspaceTokens!,
    }))
  })

  it('pays for geometry only by id, with short receipts independent of node count', async () => {
    const h = hub()
    const sizes = []
    for (const count of [1, 10, 50]) {
      const id = 'board-' + count
      const ack = text(await present(h, id, notes(count)))
      const full = text(await read(h, { id }))
      const summary = text(await read(h, { id, view: 'summary' }))
      expect(JSON.parse(ack)).toMatchObject({ id, nodeCount: count, focusRequested: true })
      expect(ack.length).toBeLessThan(160)
      expect(ack + summary).not.toMatch(/overlaps|bounds|spatial|inkRegions|nodeRuntimeMeta|Note 0|markdown/)
      expect(JSON.parse(full).surfaces[0].spatial).toMatchObject({ nodeCount: count, overlaps: [] })
      expect(JSON.parse(full).surfaces[0].spatial.nodes).toHaveLength(count)
      sizes.push({ count, ack: ack.length, full: full.length, summary: summary.length })
    }
    const list = text(await read(h))
    expect(JSON.parse(list).surfaces).toHaveLength(3)
    expect(list.length).toBeLessThan(340)
    expect(list).not.toMatch(/spatial|interactionState|nodeCount|markdown|\.jsonl|n49/)
    const spy = vi.spyOn(h, 'listForSession')
    const guide = text(await read(h, { view: 'guide', includeScreenshot: true }))
    expect(guide).toContain('relativeTo')
    expect(spy).not.toHaveBeenCalled()
    if (process.env.PI_CANVAS_COST) console.info('canvas results', JSON.stringify({ sizes, list: list.length, guide: guide.length }))
  })

  it('keeps one alias for 20 deliveries, without exposing history, physical ids, UI interactions or images', async () => {
    const h = hub()
    const sizes = []
    for (let i = 1; i <= 20; i++) {
      const ack = text(await present(h, 'revision', notes(1, 'iteration-' + i)))
      const visible = h.listForSession(scope.sessionFile)
      expect(visible).toHaveLength(1)
      h.recordInteraction(visible[0].id, { selectedNodeIds: ['n0'], cursor: 'sensitive' })
      const list = text(await read(h))
      expect(JSON.parse(list)).toMatchObject({ activeSurfaceId: 'revision', surfaces: [{ id: 'revision', title: 'revision' }] })
      expect(ack + list).not.toMatch(/iteration-|previousBoardId|version|cursor|n0|sensitive/i)
      if (i > 1) expect(ack + list).not.toContain(visible[0].id)
      sizes.push([ack.length, list.length])
    }
    expect(sizes[19]).toEqual(sizes[0])
    if (process.env.PI_CANVAS_COST) console.info('canvas revisions', JSON.stringify([sizes[0], sizes[19]]))
  })

  it('rejects a stale cursor, returns each authorized tab once, and never screenshots a different tab', async () => {
    const h = hub()
    for (let i = 0; i < 14; i++) await present(h, 'a-' + i)
    const page1 = JSON.parse(text(await read(h)))
    const page2 = JSON.parse(text(await read(h, { cursor: page1.nextCursor })))
    expect(page1.surfaces).toHaveLength(12)
    expect(page2.surfaces).toHaveLength(2)
    expect(new Set([...page1.surfaces, ...page2.surfaces].map(s => s.id)).size).toBe(14)
    expect(page2.nextCursor).toBeUndefined()
    await h.executeToolCall('canvas_close', { id: 'a-0' }, scope)
    expect((await read(h, { cursor: page1.nextCursor })).isError).toBe(true)
    expect((await read(h, { view: 'detail' })).isError).toBe(true)
    expect((await read(h, { includeScreenshot: true })).content).toHaveLength(1)
    expect((await read(h, { id: 'missing', includeScreenshot: true })).content).toHaveLength(1)
  })

  it('keeps user positions and dimensions on a revision, without copying old content or forcing layout on a new identity', async () => {
    const h = hub()
    const rect = { x: -76, y: 308, w: 442, h: 306 }
    await present(h, 'same', notes(1))
    h.applyPatch('same', {
      actor: 'desktop', upsertNodes: [{ ...notes(1)[0], ...rect, markdown: 'User correction' }],
      upsertStrokes: [{ id: 'old', tool: 'pen', color: 'ink', size: 2, points: [[0, 0, 0.5], [5, 5, 0.5]] }],
    })
    text(await present(h, 'same', notes(2, 'v2')))
    const current = () => h.listForSession(scope.sessionFile)[0].payload as CanvasBoardPayload
    expect(current().nodes[0]).toMatchObject({ ...rect, markdown: 'v2' })
    expect(current().strokes).toEqual([])
    expect(current().nodes[1].y).toBeGreaterThan(rect.y + rect.h)
    const precise = notes(1).map(n => ({ ...n, x: 10, y: 19, w: 240, h: 250 }))
    text(await present(h, 'same', precise))
    expect(current().nodes[0]).toMatchObject(precise[0])
    text(await present(h, 'same', notes(1).map(n => ({ ...n, id: 'new' }))))
    expect(current().nodes[0]).toMatchObject({ x: 48, y: 48 })
  })

  it('places added cards clear of paper and handwriting while respecting explicit annotations', async () => {
    const h = hub()
    await present(h, 'tasks', [])
    const page = { id: 'sheet', index: 0, x: 40, y: 40, w: 420, h: 590 }
    h.applyPatch('tasks', {
      actor: 'desktop', upsertPages: [page],
      upsertStrokes: [{ id: 'work', tool: 'pen', color: 'ink', size: 8, points: [[490, 60, 0.5], [675, 270, 0.5]] }],
    })
    const add = (upsertNodes: unknown[]) => h.executeToolCall('canvas_update', { id: 'tasks', upsertNodes }, scope)
    text(await add(notes(2)))
    const current = () => h.listForSession(scope.sessionFile)[0].payload as CanvasBoardPayload
    for (const card of current().nodes) {
      expect(card.x! > 460 || card.y! > 630).toBe(true)
      expect(card.x! > 679 || card.y! > 274).toBe(true)
    }
    expect(current().nodes[0].y).toEqual(current().nodes[1].y)
    text(await add([{ id: 'precise', type: 'note', x: 63, y: 100 }]))
    expect(current().nodes.at(-1)).toMatchObject({ x: 63, y: 100 })
  })

  it('reads the accepted revision while the desktop is still finishing an edit on the old one', async () => {
    const h = hub()
    await present(h, 'pending')
    h.setPrepareTransition(async () => false)
    const receipt = JSON.parse(text(await present(h, 'pending', notes(2))))
    expect(receipt.state).toBe('pending')
    expect(JSON.parse(text(await read(h, { id: 'pending' }))).surfaces[0].spatial.nodeCount).toBe(2)
    expect(JSON.parse(text(await read(h))).surfaces).toEqual([{ id: 'pending', title: 'pending', kind: 'board' }])
    expect(h.listForSession(scope.sessionFile)[0].id).toBe('pending')
    expect((h.getSurface('pending')!.payload as CanvasBoardPayload).nodes).toHaveLength(1)
    const rect = { x: -12, y: 132, w: 240, h: 320 }
    h.applyPatch('pending', { actor: 'desktop', upsertNodes: [{ ...notes(1)[0], ...rect }] })
    h.setPrepareTransition(async () => true)
    expect(await h.resumeDelivery('other')).toBe(false)
    expect(await h.resumeDelivery('pending')).toBe(true)
    const current = h.listForSession(scope.sessionFile)[0]
    expect(current.id).not.toBe('pending')
    expect((current.payload as CanvasBoardPayload).nodes[0]).toMatchObject(rect)
    expect(await h.resumeDelivery('pending')).toBe(false)
  })

  it('keeps explicit placement diagnostics bounded and full geometry accessible', async () => {
    const h = hub()
    const nodes = notes(10).map(n => ({ ...n, x: 50, y: 60 }))
    const ack = JSON.parse(text(await present(h, 'dense', nodes)))
    expect(ack.overlapCount).toBe(45)
    expect(ack.overlaps).toHaveLength(6)
    expect(JSON.parse(text(await read(h, { id: 'dense' }))).surfaces[0].spatial.overlaps).toHaveLength(45)
    expect((h.listForSession(scope.sessionFile)[0].payload as CanvasBoardPayload).nodes.map(n => n.x)).toEqual(nodes.map(n => n.x))
  })
})
