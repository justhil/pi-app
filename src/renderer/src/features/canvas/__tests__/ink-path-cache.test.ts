import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanvasInkStroke } from '@shared/canvas-types'
import {
  buildFreehandPath2D,
  buildFreehandPathData,
  drawInkStrokeToContext,
  normalizeInkStroke,
  transformInkStrokes,
  type InkPathCache,
} from '../ink-engine'

const r1 = (v: number) => Math.round(v * 10) / 10

/** Records path commands in the same text form `getSvgPathFromOutline` writes. */
class FakePath2D {
  private parts: string[] = []
  get d(): string {
    return this.parts.join(' ')
  }
  moveTo(x: number, y: number) {
    this.parts.push(`M ${r1(x)} ${r1(y)}`)
  }
  lineTo(x: number, y: number) {
    this.parts.push(`L ${r1(x)} ${r1(y)}`)
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
    this.parts.push(`Q ${r1(cx)} ${r1(cy)} ${r1(x)} ${r1(y)}`)
  }
  closePath() {
    this.parts.push('Z')
  }
}

function fakeContext() {
  const filled: string[] = []
  const ctx = {
    save: () => {},
    restore: () => {},
    fill: (p: FakePath2D) => filled.push(p.d),
  } as unknown as CanvasRenderingContext2D
  return { ctx, filled }
}

describe('ink outline cache', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('draws a lasso-moved stroke at its new position, not from the cached outline', () => {
    vi.stubGlobal('Path2D', FakePath2D)
    const stroke = normalizeInkStroke({
      id: 's1',
      tool: 'pen',
      color: 'ink',
      size: 4,
      points: [[10, 10, 0.5], [60, 20, 0.5], [120, 40, 0.5]],
    } as CanvasInkStroke)
    const cache: InkPathCache = new WeakMap()
    const { ctx, filled } = fakeContext()

    drawInkStrokeToContext(ctx, stroke, '#000', cache)
    drawInkStrokeToContext(ctx, stroke, '#000', cache)
    expect(filled[0]).toBe(filled[1])

    // Same id, same point count, same size: only the position changed.
    const [moved] = transformInkStrokes([stroke], new Set(['s1']), { dx: 200, dy: 150 })
    expect(moved.id).toBe(stroke.id)
    expect(moved.points.length).toBe(stroke.points.length)
    drawInkStrokeToContext(ctx, moved, '#000', cache)
    expect(filled[2]).not.toBe(filled[0])
    expect(filled[2]).toMatch(/^M 2\d\d/)
  })

  it('builds the same outline as the SVG path text, without going through a string', () => {
    vi.stubGlobal('Path2D', FakePath2D)
    const stroke = normalizeInkStroke({
      id: 's2',
      tool: 'pen',
      color: 'ink',
      size: 3.5,
      points: Array.from({ length: 80 }, (_, i) => [i * 3, 50 + Math.sin(i / 5) * 20, 0.4 + (i % 7) / 20]),
    } as CanvasInkStroke)
    const direct = buildFreehandPath2D(stroke) as unknown as FakePath2D
    expect(direct.d).toBe(buildFreehandPathData(stroke))
  })
})
