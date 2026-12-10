import { describe, expect, it } from 'vitest'
import {
  KalmanPointerPredictor,
  KinematicPredictor,
  LazyStringFilter,
  OneEuroStabilizer,
  buildStrokeRibbon,
  densifyCentripetalCatmullRom,
  detectScribbleErasedStrokeIds,
  fitSingleCubicSampled,
  simplifyInkStrokePoints,
} from '../canvas-stroke-engine'
import { recognizeFreehandShape, shapeToInkStroke } from '../canvas-shape-recognizer'
import type { CanvasInkPoint, CanvasInkStroke } from '../canvas-types'

describe('canvas-stroke-engine (1-Euro stabilizer, kinematic prediction, multi-brush ribbons, 4D RDP, CubicFit & Scribble)', () => {
  it('damps slow hand tremor heavily while tracking fast strokes closely via 1-Euro stabilizer', () => {
    const stab = OneEuroStabilizer.forLevel(2, 1.0)!
    expect(stab).not.toBeNull()
    stab.start(100, 100, 0)

    // Slow micro-tremor (+-1.5px every 16ms at near-zero net speed)
    let maxTremorOffset = 0
    for (let i = 1; i <= 10; i++) {
      const jitterY = 100 + (i % 2 === 0 ? 1.5 : -1.5)
      const r = stab.step(100 + i * 0.2, jitterY, i * 16)
      maxTremorOffset = Math.max(maxTremorOffset, Math.abs(r.y - 100))
      expect(r.lagMs).toBeGreaterThan(20)
    }
    expect(maxTremorOffset).toBeLessThan(0.55)

    // Fast sweep (400 px in 64 ms) opens cutoff so lag drops sharply
    let lastLag = 999
    for (let i = 1; i <= 8; i++) {
      const r = stab.step(102 + i * 50, 100, 160 + i * 8)
      lastLag = r.lagMs
    }
    expect(lastLag).toBeLessThan(20)
  })

  it('extrapolates smooth lookahead on straight velocity and damps prediction on sharp turns', () => {
    const pred = new KinematicPredictor()
    pred.reset(0, 0, 0)
    for (let i = 1; i <= 6; i++) {
      pred.record(i * 18, 0, i * 8)
    }
    const straightBridge = pred.predictBridge({
      steadyX: 96,
      steadyY: 0,
      nibX: 108,
      nibY: 0,
      pressure: 0.6,
      tipTimeMs: 56,
      horizonMs: 12,
    })
    expect(straightBridge.length).toBeGreaterThanOrEqual(2)
    expect(straightBridge[straightBridge.length - 1].x).toBeGreaterThan(108)

    // Abrupt 90-degree turn damps overshoot lookahead
    pred.record(108, 36, 56)
    const turnBridge = pred.predictBridge({
      steadyX: 106,
      steadyY: 20,
      nibX: 108,
      nibY: 36,
      pressure: 0.6,
      tipTimeMs: 64,
      horizonMs: 12,
    })
    const finalPt = turnBridge[turnBridge.length - 1]
    expect(Math.hypot(finalPt.x - 108, finalPt.y - 36)).toBeLessThan(12)
  })

  it('produces distinct calligraphic, velocity-thinning, tapered, and uniform brush ribbons', () => {
    // 35° downstroke (broad face of fountain nib) vs perpendicular cross-stroke (thin edge)
    const broadPts: CanvasInkPoint[] = []
    const thinPts: CanvasInkPoint[] = []
    const dxBroad = Math.sin((35 * Math.PI) / 180)
    const dyBroad = Math.cos((35 * Math.PI) / 180)
    for (let i = 0; i <= 24; i++) {
      broadPts.push([i * 4 * dxBroad, i * 4 * dyBroad, 0.65])
      thinPts.push([i * 4 * dyBroad, -i * 4 * dxBroad, 0.65])
    }
    const broadRib = buildStrokeRibbon({ tool: 'pen', brush: 'fountain', size: 6, points: broadPts, hasRealPressure: true })
    const thinRib = buildStrokeRibbon({ tool: 'pen', brush: 'fountain', size: 6, points: thinPts, hasRealPressure: true })
    expect(broadRib.halfWidths[18]).toBeGreaterThan(thinRib.halfWidths[18] * 1.6)

    // Taper brush tapers smoothly from thick head to thin tip
    const taperRib = buildStrokeRibbon({ tool: 'pen', brush: 'taper', size: 8, points: broadPts, hasRealPressure: true })
    expect(taperRib.halfWidths[2]).toBeGreaterThan(taperRib.halfWidths[taperRib.pointCount - 3] * 2.2)

    // Fineliner holds exact uniform half-width regardless of pressure swings
    const variedPressurePts: CanvasInkPoint[] = Array.from({ length: 16 }, (_, i) => [i * 6, 20, (i % 3) * 0.4 + 0.1])
    const fineRib = buildStrokeRibbon({ tool: 'pen', brush: 'fineliner', size: 4, points: variedPressurePts, hasRealPressure: true })
    expect(fineRib.halfWidths[1]).toBeCloseTo(2.0, 2)
    expect(fineRib.halfWidths[10]).toBeCloseTo(2.0, 2)
  })

  it('simplifies dense 240Hz strokes by >50% while preserving sharp corners and end caps', () => {
    const dense: CanvasInkPoint[] = []
    for (let i = 0; i <= 80; i++) dense.push([i * 1.2, 50, 0.55])
    for (let i = 1; i <= 80; i++) dense.push([96, 50 + i * 1.2, 0.55])

    const slim = simplifyInkStrokePoints(dense, { brush: 'gel', size: 3.5, scale: 1.0 })
    expect(slim.length).toBeLessThan(dense.length * 0.55)
    // Corner at (96, 50) is preserved accurately
    const nearCorner = slim.some((p) => Math.hypot(p[0] - 96, p[1] - 50) < 1.5)
    expect(nearCorner).toBe(true)
  })

  it('snaps smooth open arcs to single cubic Bézier curves and traces highlighter rectangles cleanly', () => {
    const parabolaPts: CanvasInkPoint[] = []
    for (let i = -20; i <= 20; i++) {
      const x = 200 + i * 6
      const y = 120 + 0.22 * i * i
      parabolaPts.push([x, y, 0.5])
    }
    const fitted = fitSingleCubicSampled(
      parabolaPts.map((p) => ({ x: p[0], y: p[1] })),
      4.0,
      28,
    )
    expect(fitted).not.toBeNull()
    expect(fitted!.length).toBe(29)

    const rec = recognizeFreehandShape(parabolaPts)
    expect(rec?.kind).toBe('curve')

    // Highlighter hold-to-snap rectangle
    const rectPts: CanvasInkPoint[] = [
      ...Array.from({ length: 12 }, (_, i): CanvasInkPoint => [10 + i * 10, 10, 0.6]),
      ...Array.from({ length: 10 }, (_, i): CanvasInkPoint => [130, 10 + i * 8, 0.6]),
      ...Array.from({ length: 12 }, (_, i): CanvasInkPoint => [130 - i * 10, 90, 0.6]),
      ...Array.from({ length: 10 }, (_, i): CanvasInkPoint => [10, 90 - i * 8, 0.6]),
    ]
    const rectRec = recognizeFreehandShape(rectPts)
    expect(rectRec?.kind).toBe('rect')
    const hlSnapped = shapeToInkStroke(
      { id: 'hl-1', tool: 'highlighter', color: '#D97706', size: 18 },
      rectRec!,
    )
    expect(hlSnapped.tool).toBe('highlighter')
    expect(hlSnapped.straight).toBe(true)
    expect(hlSnapped.points.length).toBe(5)
  })

  it('detects 6-pass scribble-to-erase over target ink while sparing a 4-pass letter W', () => {
    const target: CanvasInkStroke = {
      id: 'word-1',
      tool: 'pen',
      color: 'ink',
      size: 3.5,
      points: [
        [100, 200, 0.5],
        [220, 200, 0.6],
      ],
      bbox: { minX: 98, minY: 198, maxX: 222, maxY: 202 },
    }

    // 6 back-and-forth sharp zig-zag passes across target stroke
    const scribble: CanvasInkPoint[] = []
    const anchors = [
      [110, 182],
      [130, 218],
      [145, 182],
      [165, 218],
      [180, 182],
      [200, 218],
      [215, 182],
    ]
    for (let s = 0; s < anchors.length - 1; s++) {
      const [ax, ay] = anchors[s]
      const [bx, by] = anchors[s + 1]
      for (let k = 0; k < 10; k++) {
        const t = k / 10
        scribble.push([ax + (bx - ax) * t, ay + (by - ay) * t, 0.5])
      }
    }
    scribble.push([215, 182, 0.5])

    const hit = detectScribbleErasedStrokeIds(scribble, 3.5, [target], 1.0)
    expect(hit).toEqual(['word-1'])

    // 4-pass capital letter 'W' only has 4 passes (< MIN_PASSES 5) -> MUST NOT erase!
    const letterW = scribble.slice(0, 42)
    expect(detectScribbleErasedStrokeIds(letterW, 3.5, [target], 1.0)).toEqual([])
  })

  it('runs Chromium 3-state KalmanPointerPredictor, LazyStringFilter, Centripetal Catmull-Rom, and pure raw bypass', () => {
    const kalman = new KalmanPointerPredictor()
    kalman.reset(0, 0, 0)
    for (let i = 1; i <= 6; i++) {
      kalman.record(i * 16 + 0.3 * i * i, i * 4, i * 8)
    }
    const bridge = kalman.predictBridge({
      steadyX: 98,
      steadyY: 22,
      nibX: 106.8,
      nibY: 24,
      pressure: 0.65,
      tipTimeMs: 54,
      horizonMs: 14,
    })
    expect(bridge.length).toBeGreaterThanOrEqual(2)
    expect(bridge[bridge.length - 1].x).toBeGreaterThan(106.8)

    // LazyStringFilter suppresses small mouse pixel stair-steps inside radius
    const lazy = new LazyStringFilter(4.0)
    lazy.start(50, 50)
    expect(lazy.step(52, 51).moved).toBe(false)
    const pulled = lazy.step(60, 50)
    expect(pulled.moved).toBe(true)
    expect(pulled.x).toBeCloseTo(56, 1)

    // Centripetal Catmull-Rom densifies sparse 60Hz chords smoothly without cusps
    const sparse: CanvasInkPoint[] = [
      [0, 0, 0.4],
      [25, 10, 0.5],
      [50, 35, 0.7],
      [80, 40, 0.6],
    ]
    const dense = densifyCentripetalCatmullRom(sparse, 6.0, 4)
    expect(dense.length).toBeGreaterThan(sparse.length + 3)

    // Raw mode preserves exact input coordinates 1:1 with zero Catmull-Rom or emaByArc alteration
    const rawRibbon = buildStrokeRibbon(
      { tool: 'pen', brush: 'gel', size: 4, points: sparse, hasRealPressure: true },
      { finished: true, raw: true },
    )
    expect(rawRibbon.pointCount).toBe(sparse.length)
    expect(rawRibbon.centerline[2]).toBeCloseTo(25, 4)
    expect(rawRibbon.centerline[3]).toBeCloseTo(10, 4)
  })
})
