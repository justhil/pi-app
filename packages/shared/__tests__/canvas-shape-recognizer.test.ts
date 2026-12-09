import { describe, expect, it } from 'vitest'
import type { CanvasInkPoint } from '../canvas-types'
import { recognizeFreehandShape, shapeToInkStroke } from '../canvas-shape-recognizer'

function sampleLine(x0: number, y0: number, x1: number, y1: number, n = 20, jitter = 1.2): CanvasInkPoint[] {
  const pts: CanvasInkPoint[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const wave = Math.sin(t * Math.PI * 3) * jitter
    pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + wave, 0.5])
  }
  return pts
}

describe('recognizeFreehandShape (xnotes MIT hold-to-snap port)', () => {
  it('recognizes a slightly tilted horizontal stroke and snaps it axis-aligned to a clean line', () => {
    // ~3.5 degrees tilt -> within 8-degree snap threshold
    const pts = sampleLine(100, 200, 340, 214, 24, 1.5)
    const res = recognizeFreehandShape(pts)
    expect(res).not.toBeNull()
    expect(res?.kind).toBe('line')
    expect(res?.tool).toBe('line')
    expect(res?.start.y).toBeCloseTo(200, 0)
    expect(res?.end.y).toBeCloseTo(200, 0)
  })

  it('recognizes a single-stroke hand-drawn arrow with terminal V-hook', () => {
    const shaft = sampleLine(60, 120, 280, 122, 24, 0.8)
    const hook = sampleLine(280, 122, 246, 146, 8, 0.4)
    const res = recognizeFreehandShape([...shaft, ...hook.slice(1)])
    expect(res).not.toBeNull()
    expect(res?.kind).toBe('arrow')
    expect(res?.tool).toBe('arrow')
  })

  it('recognizes a closed hand-drawn rectangle including a narrow pill-box rectangle', () => {
    const box: CanvasInkPoint[] = [
      ...sampleLine(100, 100, 320, 102, 14, 1.0),
      ...sampleLine(320, 102, 318, 240, 12, 1.0),
      ...sampleLine(318, 240, 102, 238, 14, 1.0),
      ...sampleLine(102, 238, 101, 103, 12, 1.0),
    ]
    const res = recognizeFreehandShape(box)
    expect(res?.kind).toBe('rect')
    expect(res?.tool).toBe('rect')

    // Narrow 300x36 header rectangle (short sides require fine-window corner pass)
    const thinBox: CanvasInkPoint[] = [
      ...sampleLine(50, 50, 350, 51, 20, 0.5),
      ...sampleLine(350, 51, 349, 86, 6, 0.3),
      ...sampleLine(349, 86, 51, 85, 20, 0.5),
      ...sampleLine(51, 85, 50, 51, 6, 0.3),
    ]
    const thinRes = recognizeFreehandShape(thinBox)
    expect(thinRes?.kind).toBe('rect')
  })

  it('recognizes a closed round loop and snaps near-round ovals to an exact circle', () => {
    const loop: CanvasInkPoint[] = []
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 2
      loop.push([200 + Math.cos(a) * 82, 200 + Math.sin(a) * 76, 0.5])
    }
    const res = recognizeFreehandShape(loop)
    expect(res?.kind).toBe('ellipse')
    const w = (res?.end.x ?? 0) - (res?.start.x ?? 0)
    const h = (res?.end.y ?? 0) - (res?.start.y ?? 0)
    expect(Math.abs(w - h)).toBeLessThanOrEqual(0.5)

    const stroke = shapeToInkStroke({ id: 's1', color: 'ink', size: 3.5 }, res!)
    expect(stroke.tool).toBe('ellipse')
    expect(stroke.points).toHaveLength(2)
  })

  it('leaves organic handwriting waves as null (never false-snaps prose/math)', () => {
    const cursive: CanvasInkPoint[] = []
    for (let i = 0; i <= 60; i++) {
      const x = 40 + i * 4
      const y = 120 + Math.sin(i * 0.65) * 28 + Math.cos(i * 0.23) * 14
      cursive.push([x, y, 0.4 + (i % 5) * 0.08])
    }
    expect(recognizeFreehandShape(cursive)).toBeNull()
  })
})
