import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { applyBoardPatch, normalizeBoardPayload } from '@shared/canvas-board-engine'
import { canClearSurface, isSurfaceVisibleInSession, type CanvasBoardPayload, type CanvasInkStroke, type CanvasSurface } from '@shared/canvas-types'
import { CanvasStrokeSchema } from '@shared/remote/canvas'
import { BoardHistoryStack, StylusTouchArbiter, type BoardSnapshot } from '../board-input-state'
import { computePointerAnchoredPan } from '../canvas-navigation'
import { confirmedBoard, forgetBoard, reconcileBoard, trackEdit } from '../board-confirmations'
import { normalizeInkStroke, computeStrokeBBox, eraseStrokesAlongPath, EraserDraft, transformInkStrokes } from '../ink-engine'
import { drawingDistance, hitTarget } from '../review/review-geometry'

const config = { seed: 0x5702, numRuns: 160 }
const coord = fc.integer({ min: -4096, max: 4096 })
const zoom = fc.integer({ min: 25, max: 400 }).map(n => n / 100)

function line(id: string, y: number): CanvasInkStroke {
  return { id, tool: 'pen', author: 'user', color: 'ink', size: 2, points: [[0, y, 0.4, 9, 2], [60, y, 0.7, -8, 5]] }
}

describe('Canvas invariants across edit sequences', () => {
  it('retains exactly the bounded undo branch, including after undo + new edit', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 60 }),
      fc.array(fc.constantFrom('draw', 'undo', 'redo', 'clear'), { maxLength: 45 }), (limit, commands) => {
        const history = new BoardHistoryStack(limit)
        const state = (value: number): BoardSnapshot => ({ nodes: [], edges: [], strokes: [line(String(value), value)] })
        const timeline = [0]
        let index = 0, current = state(0), next = 0
        for (const command of [...Array.from({ length: limit + 1 }, () => 'draw'), 'undo', 'redo', ...commands]) {
          if (command === 'draw') {
            history.push(current)
            timeline.splice(index + 1, Infinity, ++next)
            if (timeline.length > limit + 1) timeline.shift()
            index = timeline.length - 1
            current = state(next)
            history.commit(current)
            current = structuredClone(current)
          } else if (command === 'clear') {
            history.clear()
            timeline.splice(0, Infinity, timeline[index])
            index = 0
          } else if (command === 'undo') {
            const prev = history.undo(current)
            if (index) { current = prev!; index-- } else expect(prev).toBeNull()
          } else {
            const future = history.redo(current)
            if (index + 1 < timeline.length) { current = future!; index++ } else expect(future).toBeNull()
          }
          if (current?.strokes[0].id !== String(timeline[index]) || history.canUndo() !== (index > 0) ||
              history.canRedo() !== (index + 1 < timeline.length)) return false
        }
        return true
      }), config)
  })

  it('reuses immutable submitted geometry without ever editing old points, including on erase and redo', () => {
    fc.assert(fc.property(coord, fc.integer({ min: 6, max: 54 }), (h, x) => {
      const before = normalizeBoardPayload({ nodes: [{ id: 'note', type: 'note', x: 0, y: 0, strokes: [line('card', h)] }],
        strokes: [line('old', h)], pages: [{ id: 'p', index: 0, x, y: h, w: 500, h: 400 }] })
      const copied = structuredClone(before)
      const freeze = (value: unknown) => {
        if (value && typeof value === 'object') {
          Object.freeze(value)
          Object.values(value).forEach(freeze)
        }
      }
      freeze(before)
      const snapshot = { nodes: before.nodes, edges: before.edges ?? [], strokes: before.strokes!, pages: before.pages }
      const stack = new BoardHistoryStack()
      stack.push(snapshot)
      const parts = eraseStrokesAlongPath(snapshot.strokes, [{ x, y: h }], 3, 'brush', false)
      const edited = applyBoardPatch(before, { replaceStrokes: parts.strokes, upsertNodes: [{ ...before.nodes[0], x }],
        upsertPages: [{ ...before.pages![0], x: x + 17 }] })
      const previous = stack.undo({ nodes: edited.nodes, edges: [], strokes: edited.strokes!, pages: edited.pages })!
      expect(previous.strokes[0].points).toBe(snapshot.strokes[0].points)
      expect(stack.redo(previous)!.strokes).toEqual(edited.strokes)
      expect(before).toEqual(copied)
    }), config)
  })

  it('a burst of later strokes stays visible through interleaved acknowledgements, peers and repeated old echoes', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 2, maxLength: 12 }), edits => {
      const strokes = [line('base', 0)]
      const surface = (seq: number, ink = strokes): CanvasSurface => ({ id: 'burst', kind: 'board', title: 'test',
        source: 'user', createdAt: 0, updatedAt: seq, payload: { nodes: [], strokes: ink.slice() },
        hub: { epoch: 'test', instance: 1, seq, state: 'saving' } })
      let live = surface(1)
      const pending = edits.map((_, i) => line(String(i), i))
      try {
        for (const s of pending) {
          trackEdit(live, { opId: s.id, upsertStrokes: [s] }, () => { throw new Error('unexpected timeout') })
          live = surface(1, [...(live.payload as CanvasBoardPayload).strokes!, s])
        }
        let seq = 1
        const ack = (stroke: CanvasInkStroke) => {
          const old = surface(seq)
          strokes.push(stroke)
          seq += 3 // The other two global sequence numbers belong to unrelated boards.
          const incoming = structuredClone(surface(seq))
          live = reconcileBoard(incoming, live, { type: 'canvas-hub-patch', boardId: live.id,
            surface: incoming, epoch: 'test', seq, activePeerCount: 2, appendBase: seq - 3,
            patch: { opId: stroke.id, upsertStrokes: [stroke] } })
          expect(reconcileBoard(old, live)).toBe(live)
          const visible = (live.payload as CanvasBoardPayload).strokes!
          expect(visible.map(s => s.id)).toEqual([...strokes, ...pending].map(s => s.id))
          expect(visible[0]).toBe(strokes[0])
        }
        for (const [i, peer] of edits.entries()) {
          if (peer) ack(line('peer-' + i, -i))
          ack(pending.shift()!)
        }
        expect(confirmedBoard(live)).toBe(live)
      } finally { forgetBoard(live.id) }
    }), { seed: 0x5702, numRuns: 64 })
  })

  it('only the current unconfirmed attempt can request recovery; replacements and closes release all timers', () => {
    const surface = (instance: number, seq = instance): CanvasSurface => ({
      id: 'timeout', kind: 'board', title: 'Timer', source: 'user', createdAt: 1, updatedAt: seq, payload: { nodes: [] },
      hub: { instance, seq, epoch: 'test', state: 'saving' },
    })
    vi.useFakeTimers()
    try {
      fc.assert(fc.property(fc.integer({ min: 1, max: 2499 }), fc.uuid(), (elapsed, opId) => {
        // A failing case can leave a timer behind. Isolate the next shrink attempt, too.
        forgetBoard('timeout')
        vi.clearAllTimers()
        for (const end of ['lost', 'failed', 'confirmed', 'replaced', 'closed']) {
          const base = surface(1), recoveries: string[] = []
          const first = trackEdit(base, { opId }, () => recoveries.push('first'))!
          vi.advanceTimersByTime(elapsed)
          const retry = trackEdit(base, { opId }, () => recoveries.push('retry'))!
          expect(vi.getTimerCount()).toBe(1)
          first.expire()
          vi.advanceTimersByTime(2500 - elapsed)
          expect(recoveries).toEqual([])
          if (end === 'failed') retry.expire()
          if (end === 'confirmed') {
            retry.accepted(3)
            reconcileBoard(surface(1, 3), base)
          }
          if (end === 'replaced') reconcileBoard(surface(5), base)
          if (end === 'closed') forgetBoard(base.id)
          // Check before the original deadline: an abandoned timer also disappears after firing.
          expect(vi.getTimerCount()).toBe(end === 'lost' ? 1 : 0)
          const next = surface(7)
          const reused = end === 'closed' || end === 'replaced'
          if (reused) trackEdit(next, { opId }, () => recoveries.push('new'))
          vi.advanceTimersByTime(elapsed - 1)
          expect(recoveries).toEqual(end === 'failed' ? ['retry'] : [])
          vi.advanceTimersByTime(1)
          const expected = end === 'failed' || end === 'lost' ? ['retry'] : []
          expect(recoveries).toEqual(expected)
          retry.expire()
          expect(recoveries).toEqual(expected)
          if (reused) {
            expect(confirmedBoard(surface(7, 8))).toBe(next)
            expect(vi.getTimerCount()).toBe(1)
            vi.advanceTimersByTime(2500 - elapsed)
            expect(recoveries).toEqual(['new'])
          }
          expect(vi.getTimerCount()).toBe(0)
          expect(confirmedBoard(next)).toBe(next)
        }
      }), { seed: 0x5702, numRuns: 40 })
    } finally {
      forgetBoard('timeout')
      vi.useRealTimers()
    }
  })

  it('undo never removes peer additions or supersedes a later edit to the same entity', () => {
    fc.assert(fc.property(coord, coord, (a, b) => {
      const before = { nodes: [], edges: [], strokes: [line('a', a)], pages: [] }
      const local = { ...before, strokes: [line('a', a + 1), line('own', b)] }
      const remote = { ...before, strokes: [line('a', a + 2), line('own', b), line('peer', b)] }
      const stack = new BoardHistoryStack()
      stack.push(before)
      stack.commit(local)
      const undone = stack.undo(remote)!
      expect(undone.strokes).toEqual([remote.strokes[0], remote.strokes[2]])
      expect(stack.redo(undone)!.strokes).toEqual(remote.strokes)
    }), config)
  })

  it('a multi-step page drag never claims interleaved ink or other pages as its own', () => {
    fc.assert(fc.property(coord, fc.integer({ min: 2, max: 12 }), (x, count) => {
      const sheet = { id: 'sheet', index: 0, x, y: 0, w: 200, h: 300 }
      const snapshot = { nodes: [], edges: [], pages: [sheet], strokes: [line('base', x)] }
      const stack = new BoardHistoryStack()
      stack.push(snapshot)
      const peer = { ...sheet, id: 'peer', index: 1 }
      let live = snapshot
      for (let i = 1; i <= count; i++) {
        live = { ...snapshot, pages: [{ ...sheet, x: x + i }, { ...peer, y: i }], strokes: [...live.strokes, line('peer' + i, i)] }
        stack.commit(live, sheet.id)
      }
      const undone = stack.undo(structuredClone(live))!
      expect(undone).toEqual({ ...live, pages: [sheet, live.pages[1]] })
      expect(stack.canUndo()).toBe(false)
      expect(stack.redo(undone)).toEqual(live)
    }), config)
  })

  it('rebases repeated eraser cuts in live paint order, dropping fragments of a peer-edited source', () => {
    fc.assert(fc.property(coord, fc.constantFrom('stroke', 'brush'), fc.constantFrom('same', 'edit', 'delete'), (y, mode, change) => {
      const original = line('a-p0', y), other = line('a', y + 30)
      const draft = new EraserDraft([original, other])
      expect(draft.erase([{ x: 12, y }], 2, mode, false)).toBe(true)
      if (mode === 'brush') expect(draft.erase([{ x: 43, y }], 2, mode, false)).toBe(true)
      const pieces = draft.strokes.slice(0, -1)
      expect(pieces).toHaveLength(mode === 'stroke' ? 0 : 3)
      const peer = line('peer', y + 10)
      const replacement = change === 'delete' ? [] : [line('a-p0', change === 'edit' ? y + 50 : y)]
      const live = structuredClone([peer, ...replacement, other])
      draft.rebase(live)
      expect(draft.strokes).toEqual(change === 'same' ? [peer, ...pieces, other] : live)
      expect(draft.strokes[0]).toBe(live[0])
      expect(draft.strokes.at(-1)).toBe(live.at(-1))
    }), config)
  })

  it('X1: restoring ordered pages, including an explicit empty set, also restores nested ink', () => {
    fc.assert(fc.property(fc.uniqueArray(coord, { maxLength: 10 }), coord, (indexes, x) => {
      const board = normalizeBoardPayload({ nodes: [{ id: 'a', type: 'note', x, y: 0, strokes: [line('card', x)] }],
        strokes: [line('board', x)], pages: indexes.map(index => ({ id: String(index), index: index + 4096, x, y: 10, w: 360, h: 500 })) })
      const stack = new BoardHistoryStack()
      const snapshot = { nodes: board.nodes, edges: board.edges ?? [], strokes: board.strokes ?? [], pages: board.pages ?? [] }
      const empty = { nodes: [], edges: [], strokes: [], pages: [] }
      stack.push(snapshot)
      stack.commit(empty)
      const undone = stack.undo(structuredClone(empty))!
      const restored = applyBoardPatch(empty, { payloadPatch: { ...undone } })
      expect(restored.pages ?? []).toEqual(snapshot.pages)
      expect(restored.nodes[0].strokes).toEqual(snapshot.nodes[0].strokes)
      expect(applyBoardPatch(restored, { payloadPatch: { ...stack.redo(undone)! } }).pages ?? []).toEqual([])
    }), config)
  })

  it('83b468059: pen and hover reject palms, only short stationary two/three finger taps navigate history', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 360 }), fc.integer({ min: 0, max: 36 }),
      fc.integer({ min: 0, max: 16 }), fc.constantFrom(2, 3), (t, size, move, count) => {
        const pen = new StylusTouchArbiter()
        const point = { pointerId: 1, clientX: 0, clientY: 0, width: size, height: 1 }
        pen.onPenDown(0)
        expect(pen.onTouchDown(point, 2000).ignoredAsPalm).toBe(true)
        pen.onPenUp(0, 2000)
        pen.notePenHover(2200)
        expect(pen.onTouchDown(point, 2200 + t).ignoredAsPalm).toBe(size > 30 || t < 350)
        const touch = new StylusTouchArbiter()
        touch.markTouchStrokeStarted(4000)
        for (let i = 0; i < count; i++) {
          const down = touch.onTouchDown({ pointerId: i, clientX: i, clientY: 0 }, i ? 4000 + t : 4000)
          expect(down.shouldRollbackRecentTouchStroke).toBe(i === 1 && t <= 120)
        }
        touch.onTouchMove({ pointerId: 0, clientX: move, clientY: 0 })
        for (let i = 0; i < count; i++) {
          expect(touch.onTouchUp(i, 4000 + t).tapGesture).toBe(i === count - 1 && t <= 260 && move <= 14
            ? count === 2 ? 'two-finger-undo' : 'three-finger-redo' : null)
        }
      }), config)
  })

  it('dd1fde202: moving a cached stroke never mutates the original or reuses its outline identity', () => {
    fc.assert(fc.property(coord, coord, coord, (x, y, h) => {
      fc.pre(x !== 0 || y !== 0)
      const input = [line('move', h), line('still', h + 10)]
      const [moved, still] = transformInkStrokes(input, new Set(['move']), { dx: x, dy: y })
      expect(still).toBe(input[1])
      expect(moved).not.toBe(input[0])
      expect(input[0]).toEqual(line('move', h))
      expect(moved.bbox).toEqual(computeStrokeBBox(moved))
      expect(moved.points).toEqual(input[0].points.map(([a, b, ...rest]) => [a + x, b + y, ...rest]))
    }), config)
  })

  it('swept erase hits without intermediate points, with author and direction independence', () => {
    fc.assert(fc.property(coord, fc.integer({ min: 0, max: 60 }), fc.boolean(), (y, x, reverse) => {
      const path = [{ x, y: y - 20 }, { x, y: y + 20 }]
      const ai = { ...line('correct', y), author: 'ai' as const, layer: 'grading' as const }
      const result = eraseStrokesAlongPath([line('user', y), ai], reverse ? path.reverse() : path, 4, 'stroke', false)
      expect(result.strokes).toEqual([ai])
    }), config)
  })

  it('preserves visible references and never mutates the input under removal', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 15 }), remove => {
      const nodes = remove.map((_, i) => ({ id: `n${i}`, type: 'note' as const, x: i * 300, y: 0 }))
      const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id, id: `e${i}` }))
      const pre = normalizeBoardPayload({ layout: 'free', nodes, edges, expandedNodeId: nodes[0].id })
      const copy = structuredClone(pre)
      const board = applyBoardPatch(pre, { removeNodeIds: nodes.filter((_, i) => remove[i]).map(n => n.id) })
      expect(pre).toEqual(copy)
      expect(board.expandedNodeId).toBe(remove[0] ? null : 'n0')
      expect(board.edges).toEqual(edges.filter((_, i) => !remove[i] && !remove[i + 1]))
    }), config)
  })

  it('A: all sessions and pinning cannot reveal or clear a review belonging to another session', () => {
    fc.assert(fc.property(fc.uuid(), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(),
      (key, same, pinned, flag, showAll) => {
        const viewer = same ? key : key + '-other'
        const board = { id: key, title: 'Review', source: 'user' as const, createdAt: 0, updatedAt: 0,
          kind: 'board' as const, pinned, sessionFile: key, payload: { nodes: flag ? [] : [
          { id: 'n', type: 'review-view' as const, x: 0, y: 0 }], localReview: flag, edges: [] } }
        expect(isSurfaceVisibleInSession(board, viewer, showAll)).toBe(same)
        expect(canClearSurface(board, viewer, 'visible')).toBe(!pinned && same)
        expect(canClearSurface(board, viewer, 'shared')).toBe(false)
      }), config)
  })

  it('X5: an eraser separates a long stroke without a sampling limit and interpolates pressure and tilt', () => {
    fc.assert(fc.property(fc.integer({ min: 2048, max: 200000 }), fc.integer({ min: 10, max: 90 }),
      fc.integer({ min: 2, max: 36 }), fc.boolean(), (length, percent, radius, swept) => {
        const x = length * percent / 100
        const source = line('long', 0)
        source.points[1][0] = length
        const path = swept ? [{ x, y: -75 }, { x, y: 22 }] : [{ x, y: 0 }]
        const { strokes } = eraseStrokesAlongPath([source], path, radius, 'brush', false)
        expect(strokes).toHaveLength(2)
        const left = strokes[0].points.at(-1)!, right = strokes[1].points[0]
        expect(left[0]).toBeLessThanOrEqual(x - radius)
        expect(right[0]).toBeGreaterThanOrEqual(x + radius)
        for (const point of [left, right]) {
          expect(Math.abs(point[0] - x)).toBeLessThan(radius + 1)
          expect(point[2]).toBeCloseTo(0.4 + 0.3 * point[0] / length, 2)
          expect(Math.abs(point[3]! - (9 - 17 * point[0] / length))).toBeLessThanOrEqual(0.51)
        }
      }), { ...config, examples: [[2048, 48.828125, 6, false]] })
  })

  it('X5: cut fragments stay distinct from existing IDs and valid on the wire after another edit', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 256 }), coord, (length, y) => {
      const id = 'a'.repeat(length)
      const other = line(length <= 253 ? id + '-p0' : 'other', y + 40)
      const { strokes } = eraseStrokesAlongPath([line(id, y), other], [{ x: 30, y }], 3, 'brush', false)
      const board = applyBoardPatch({ nodes: [], strokes }, { upsertStrokes: [line('next', y + 80)] })
      expect(board.strokes).toHaveLength(4)
      expect(board.strokes![2]).toBe(other)
      for (const part of strokes.slice(0, 2)) expect(CanvasStrokeSchema.safeParse(part).success).toBe(true)
    }), { ...config, examples: [[1, 0], [256, 0]] })
  })

  it('X6: visible arrow wings are inside bounds and hittable even for swept and rotated brushes', () => {
    fc.assert(fc.property(fc.integer({ min: -180, max: 180 }), fc.constantFrom(1.5, 3, 5, 12), (deg, size) => {
      const angle = deg * Math.PI / 180
      const arrow: CanvasInkStroke = { ...line('arrow', 0), size, tool: 'arrow',
        points: [[0, 0, 0.5], [90 * Math.cos(angle), 90 * Math.sin(angle), 0.5]] }
      const b = computeStrokeBBox(arrow)
      const tip = arrow.points[1]
      for (const sign of [-1, 1]) {
        const theta = angle + sign * Math.PI / 6.5, length = Math.max(10, size * 3.4)
        const x = tip[0] - length * Math.cos(theta), y = tip[1] - length * Math.sin(theta)
        expect(x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY).toBe(true)
        expect(eraseStrokesAlongPath([arrow], [{ x, y }], 1, 'stroke', false).strokes).toEqual([])
        expect(eraseStrokesAlongPath([arrow], [{ x: x - 80, y }, { x: x + 80, y }], 1, 'stroke', false).strokes).toEqual([])
      }
    }), { ...config, examples: [[0, 1.5]] })
  })

  it('X7: ambiguity is relative to the global best score, never the input permutation', () => {
    fc.assert(fc.property(fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4 }), ids => {
      const items = ['a', 'b', 'c', 'a'].map((key, i) => ({ key, r: 1, x: i * 1.2e-7, y: 0 }))
      expect(hitTarget(ids.map(i => items[i]), [0, 0], 0)).toBeUndefined()
      items[1].key = 'a'
      expect(hitTarget(ids.map(i => items[i]), [0, 0], 0)).toBe('a')
    }), config)
  })

  it('X8: rounded tilt has one representation under repeated normalization', () => {
    fc.assert(fc.property(fc.integer({ min: -900, max: 900 }), fc.integer({ min: -900, max: 900 }), (a, b) => {
      const source = line('tilt', 2)
      source.points.push([99, 2, 0.5, a / 10, b / 10])
      const once = normalizeInkStroke(source)
      expect(normalizeInkStroke(once)).toStrictEqual(once)
      expect(Math.abs((once.points.at(-1)![3] ?? 0) - a / 10)).toBeLessThanOrEqual(0.5)
    }), { ...config, examples: [[1, 2]] })
  })

  it('I3: reprojected pointer stays within half a CSS pixel per axis; measurements are scale invariant', () => {
    fc.assert(fc.property(coord, coord, coord, coord, zoom, zoom, (x, y, px, py, z, next) => {
      const p = computePointerAnchoredPan({ clientX: x, clientY: y, rectLeft: 0, rectTop: 0,
        panX: px, panY: py, zoom: z, nextZoom: next })
      expect(Math.abs((x - px) / z * next + p.x - x)).toBeLessThanOrEqual(0.500000001)
      expect(Math.abs((y - py) / z * next + p.y - y)).toBeLessThanOrEqual(0.500000001)
      expect(drawingDistance([x * z, y * z], [px * z, py * z], 1 / z)).toBeCloseTo(Math.hypot(x - px, y - py), 8)
    }), config)
  })
})
