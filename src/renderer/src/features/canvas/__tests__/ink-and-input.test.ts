import { describe, expect, it } from 'vitest'
import type { CanvasBoardNode, CanvasInkStroke } from '@shared/canvas-types'
import {
  buildBoardBackgroundStyle,
  buildBoardExportSvg,
  buildFreehandPathData,
  compactInkPoints,
  detectRealPressure,
  eraseStrokesAlongPath,
  hitTestLassoSelection,
  normalizeInkStroke,
  summarizeInkRegions,
  transformInkStrokes,
} from '../ink-engine'
import {
  BoardHistoryStack,
  computeAlignmentSnap,
  StylusTouchArbiter,
} from '../board-input-state'
import { applyBoardPatch, computeBoardSpatialReport, nodeRect, normalizeBoardPayload } from '../board-layout'

describe('Canvas Ink Engine, Eraser, Lasso, History & Palm Rejection', () => {
  it('detects real stylus pressure vs constant 0.5 WinTab/mouse fallback and generates smooth SVG paths via perfect-freehand', () => {
    expect(
      detectRealPressure(
        [
          [0, 0, 0.22],
          [10, 5, 0.68],
          [20, 8, 0.85],
        ],
        'pen',
      ),
    ).toBe(true)

    // Constant 0.5 pressure (e.g. Windows Ink disabled) gracefully degrades to simulated pressure
    expect(
      detectRealPressure(
        [
          [0, 0, 0.5],
          [10, 5, 0.5],
          [20, 8, 0.5],
        ],
        'pen',
      ),
    ).toBe(false)

    // Mouse input never claims real hardware pressure
    expect(detectRealPressure([[0, 0, 0.8], [10, 5, 0.2]], 'mouse')).toBe(false)

    const stroke = normalizeInkStroke({
      id: 's1',
      tool: 'pen',
      color: 'ink',
      size: 4,
      hasRealPressure: true,
      points: [
        [0, 0, 0.2],
        [0.1, 0.1, 0.2], // decimated (<0.6px)
        [15, 6, 0.6],
        [30, 12, 0.85],
      ],
    })
    expect(stroke.points.length).toBe(3)
    const pathD = buildFreehandPathData(stroke)
    expect(pathD.startsWith('M ')).toBe(true)
    expect(pathD.endsWith('Z')).toBe(true)
  })

  it('supports both whole-stroke eraser and vector partial brush eraser while protecting AI grading layer by default', () => {
    const userLine = normalizeInkStroke({
      id: 'u1',
      tool: 'pen',
      color: 'ink',
      size: 4,
      author: 'user',
      points: [
        [0, 50, 0.5],
        [40, 50, 0.5],
        [80, 50, 0.5],
        [120, 50, 0.5],
        [160, 50, 0.5],
        [200, 50, 0.5],
      ],
    })
    const aiMark = normalizeInkStroke({
      id: 'ai1',
      tool: 'pen',
      color: '#e11d48',
      size: 4,
      author: 'ai',
      layer: 'grading',
      points: [
        [90, 40, 0.5],
        [100, 55, 0.5],
        [120, 30, 0.5],
      ],
    })

    // Partial brush erase in the middle of userLine splits it into 2 remaining vector segments and keeps aiMark intact
    const partial = eraseStrokesAlongPath([userLine, aiMark], [{ x: 100, y: 50 }], 16, 'brush', false)
    expect(partial.changed).toBe(true)
    const remainingUser = partial.strokes.filter((s) => s.author !== 'ai')
    const remainingAi = partial.strokes.filter((s) => s.author === 'ai')
    expect(remainingUser.length).toBe(2)
    expect(remainingAi.length).toBe(1)

    // Whole-stroke erase with allowEraseAi=true deletes both hit strokes completely
    const whole = eraseStrokesAlongPath([userLine, aiMark], [{ x: 100, y: 50 }], 16, 'stroke', true)
    expect(whole.changed).toBe(true)
    expect(whole.strokes).toHaveLength(0)
  })

  it('hit-tests freehand lasso across both cards and strokes, translates/scales them together, and summarizes AI inkRegions', () => {
    const nodes: CanvasBoardNode[] = [
      { id: 'q1', type: 'note', x: 50, y: 50, w: 200, h: 120, title: '第1题', markdown: '解方程 x^2=4' },
      { id: 'q2', type: 'note', x: 500, y: 50, w: 200, h: 120, title: '第2题', markdown: '求导' },
    ]
    const strokes: CanvasInkStroke[] = [
      normalizeInkStroke({
        id: 'ans-1',
        tool: 'pen',
        color: '#2563eb',
        size: 3.5,
        author: 'user',
        points: [
          [90, 190, 0.6],
          [140, 200, 0.7],
          [180, 195, 0.5],
        ],
      }),
      normalizeInkStroke({
        id: 'ans-2',
        tool: 'pen',
        color: '#2563eb',
        size: 3.5,
        author: 'user',
        points: [
          [550, 210, 0.6],
          [620, 210, 0.6],
        ],
      }),
    ]

    // Lasso polygon circling q1 + ans-1 only
    const hit = hitTestLassoSelection({
      polygon: [
        { x: 20, y: 20 },
        { x: 300, y: 20 },
        { x: 300, y: 250 },
        { x: 20, y: 250 },
      ],
      nodes,
      strokes,
      nodeRectFn: nodeRect,
    })
    expect(hit.nodeIds).toEqual(['q1'])
    expect(hit.strokeIds).toEqual(['ans-1'])
    expect(hit.bounds).not.toBeNull()

    // Move selected stroke by (+40, +30)
    const moved = transformInkStrokes(strokes, new Set(hit.strokeIds), { dx: 40, dy: 30 })
    expect(moved[0].points[0][0]).toBe(130)
    expect(moved[0].points[0][1]).toBe(220)
    // Unselected stroke untouched
    expect(moved[1].points[0][0]).toBe(550)

    // AI spatial report exposes inkRegions near q1 and q2 so grading avoids overwriting student answers
    const regions = summarizeInkRegions(strokes, nodes, nodeRect)
    expect(regions).toHaveLength(2)
    expect(regions[0].nearNodeIds).toContain('q1')
    expect(regions[1].nearNodeIds).toContain('q2')

    const report = computeBoardSpatialReport(normalizeBoardPayload({ layout: 'free', nodes, strokes }))
    expect(report.strokeCount).toBe(2)
    expect(report.userStrokeCount).toBe(2)
    expect(report.inkRegions?.length).toBe(2)
  })

  it('enforces StylusTouchArbiter palm rejection, 350ms pen cooldown, 120ms pinch rollback, and 2/3-finger tap undo/redo', () => {
    const arbiter = new StylusTouchArbiter({
      penCooldownMs: 350,
      palmSizeThresholdPx: 30,
      pinchRollbackWindowMs: 120,
    })

    // 1. Stylus tail eraser detection
    expect(StylusTouchArbiter.isPenEraserEvent({ pointerType: 'pen', buttons: 32 })).toBe(true)
    expect(StylusTouchArbiter.isPenEraserEvent({ pointerType: 'pen', button: 5 })).toBe(true)
    expect(StylusTouchArbiter.isPenEraserEvent({ pointerType: 'mouse', buttons: 32 })).toBe(false)

    // 2. Active pen blocks palm touch + 350ms post-lift cooldown
    arbiter.onPenDown(10)
    expect(arbiter.isPalmTouch({ pointerType: 'touch', width: 10, height: 10 }, 1000)).toBe(true)
    arbiter.onPenUp(10, 1000)
    expect(arbiter.isPalmTouch({ pointerType: 'touch', width: 10, height: 10 }, 1200)).toBe(true)
    expect(arbiter.isPalmTouch({ pointerType: 'touch', width: 10, height: 10 }, 1400)).toBe(false)

    // 3. Large palm area rejected even without pen
    expect(arbiter.isPalmTouch({ pointerType: 'touch', width: 42, height: 14 }, 2000)).toBe(true)

    // 4. 2nd finger landing within 120ms triggers stroke rollback + pinch start
    arbiter.markTouchStrokeStarted(3000)
    const d1 = arbiter.onTouchDown({ pointerId: 1, clientX: 100, clientY: 100, width: 10, height: 10 }, 3000)
    expect(d1.shouldStartPinch).toBe(false)
    const d2 = arbiter.onTouchDown({ pointerId: 2, clientX: 180, clientY: 100, width: 10, height: 10 }, 3060)
    expect(d2.shouldStartPinch).toBe(true)
    expect(d2.shouldRollbackRecentTouchStroke).toBe(true)

    // Release both quickly without moving -> two-finger tap undo
    expect(arbiter.onTouchUp(1, 3120).tapGesture).toBeNull()
    expect(arbiter.onTouchUp(2, 3140).tapGesture).toBe('two-finger-undo')

    // Three-finger quick tap -> redo
    arbiter.onTouchDown({ pointerId: 11, clientX: 100, clientY: 100 }, 4000)
    arbiter.onTouchDown({ pointerId: 12, clientX: 130, clientY: 100 }, 4010)
    arbiter.onTouchDown({ pointerId: 13, clientX: 160, clientY: 100 }, 4020)
    arbiter.onTouchUp(11, 4080)
    arbiter.onTouchUp(12, 4090)
    expect(arbiter.onTouchUp(13, 4100).tapGesture).toBe('three-finger-redo')
  })

  it('tracks isolated 60-step board Undo/Redo, 6px alignment snap guides, manual background presets, and SVG export', () => {
    const stack = new BoardHistoryStack(3)
    const s0 = { nodes: [], edges: [], strokes: [] }
    const s1 = { nodes: [{ id: 'a', type: 'note' as const, x: 10, y: 10 }], edges: [], strokes: [] }
    const s2 = { nodes: [{ id: 'a', type: 'note' as const, x: 90, y: 10 }], edges: [], strokes: [] }
    stack.push(s0)
    stack.push(s1)
    expect(stack.canUndo()).toBe(true)
    const undone = stack.undo(s2)
    expect(undone?.nodes[0].x).toBe(10)
    expect(stack.canRedo()).toBe(true)
    const redone = stack.redo(undone!)
    expect(redone?.nodes[0].x).toBe(90)

    // 6px magnetic alignment snap
    const snap = computeAlignmentSnap({ x: 103, y: 200, w: 200, h: 100 }, [{ x: 100, y: 40, w: 200, h: 100 }], 6)
    expect(snap.dx).toBe(-3)
    expect(snap.guides.some((g) => g.orientation === 'v' && g.pos === 100)).toBe(true)

    // Default background preserves dot pattern; manual switches update CSS cleanly
    expect(buildBoardBackgroundStyle(undefined, { x: 0, y: 0 }, 1).pattern).toBe('dots')
    expect(buildBoardBackgroundStyle({ pattern: 'grid', tone: 'blueprint' }, { x: 0, y: 0 }, 1).surfaceClass).toContain('#0f2440')
    expect(buildBoardBackgroundStyle({ pattern: 'isometric' }, { x: 0, y: 0 }, 1).style.backgroundImage).toContain('30deg')
    expect(buildBoardBackgroundStyle({ pattern: 'blank' }, { x: 0, y: 0 }, 1).style.backgroundImage).toBeUndefined()
    const pan = { x: -3.125, y: 33.625 }
    const iso = buildBoardBackgroundStyle({ pattern: 'isometric' }, pan, 1).style
    expect(iso.backgroundSize).toMatch(/^68px 39\.25\d+px, 68px 39\.25\d+px, 34px /)
    expect(iso.backgroundImage).toContain('50% - 0.5px')
    expect(iso.backgroundPosition).toBe('-3.125px 33.625px')
    // A rule under existing ink stays there as the visible grid coarsens.
    expect(buildBoardBackgroundStyle({ pattern: 'ruled' }, pan, .375).style.backgroundSize).toBe('100% 24px')
    expect(buildBoardBackgroundStyle({ pattern: 'grid' }, pan, .375).style.backgroundSize).toContain('18px 18px')

    // applyBoardPatch supports upsertStrokes & clearAuthorStrokes independently
    const patched = applyBoardPatch(normalizeBoardPayload({ layout: 'free', nodes: [] }), {
      upsertStrokes: [
        { id: 'u', tool: 'pen', color: 'ink', size: 3, author: 'user', points: [[0, 0, 0.5], [20, 20, 0.6]] },
        { id: 'a', tool: 'arrow', color: '#e11d48', size: 3, author: 'ai', layer: 'grading', points: [[0, 0, 0.5], [40, 0, 0.5]] },
      ],
    })
    expect(patched.strokes).toHaveLength(2)
    const clearedUser = applyBoardPatch(patched, { clearAuthorStrokes: 'user' })
    expect(clearedUser.strokes?.map((s) => s.id)).toEqual(['a'])

    // Standalone SVG export includes vector paths
    const svg = buildBoardExportSvg({
      title: '测试草图',
      nodes: s1.nodes,
      strokes: patched.strokes ?? [],
      nodeRectFn: nodeRect,
    })
    expect(svg).toContain('<svg ')
    expect(svg).toContain('<path ')
    expect(svg).toContain('<line ')
    expect(compactInkPoints([[0, 0, 0.5], [0.1, 0.1, 0.5], [20, 0, 0.5]])).toHaveLength(2)
  })
})
