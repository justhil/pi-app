import { expect, it } from 'vitest'
import { drawingDistance, fit, hitTarget, revisionPose } from './review-geometry'
import type { ReviewDrawing } from '@shared/canvas-review'

it('carries compatible viewpoints but never isolates a stale object or hides all new layers', () => {
  const sheet: ReviewDrawing = { id: 'd', title: 'Drawing', kind: 'drawing', mmPerUnit: 1,
    bounds: [0, 0, 30, 20], targets: [], layers: ['Copper', 'Mask'].map(name => ({ name, svg: '' })) }
  const pose = { zoom: 3, hidden: ['Mask'], locked: true }
  expect(revisionPose(sheet, sheet, pose)).toEqual(pose)
  expect(revisionPose(sheet, { ...sheet, layers: sheet.layers.slice(1) }, pose).hidden).toEqual([])
  expect(revisionPose(sheet, { ...sheet, mmPerUnit: 2 }, pose)).toEqual({})
  expect(revisionPose(sheet, { ...sheet, bounds: [0, 0, 80, 20] }, pose)).toEqual({})
  const scene = { id: 's', title: 'Scene', kind: 'scene' as const, binary: new ArrayBuffer(0), parts: [] }
  const camera: [number, number, number, number, number, number] = [1, 5, 2, 0, 0, 0]
  expect(revisionPose(scene, scene, { camera, isolate: 'node:1' })).toEqual({ camera })
})

it('measures in source coordinates and resolves segments independent of their direction', () => {
  const a: ReviewDrawing['targets'][number] = { key: 'a', x: 30, y: -2, end: [-30, -2], r: 0.1 }
  expect(hitTarget([a], [-28, -2.05], 0.01)).toBe('a')
  expect(hitTarget([a], [-31, -2], 0.01)).toBeUndefined()
  expect(hitTarget([a, { ...a, key: 'b' }], [5, -2], 0.01)).toBeUndefined()
  expect(hitTarget([a, a], [5, -2], 0.01)).toBe('a')
  expect(drawingDistance([0,0], [3,4], 0.0254)).toBeCloseTo(0.127)
  expect(drawingDistance([0,0], [3,4])).toBeNull()
})

it('includes all physical occurrences of a selected key when centering', () => {
  const view: ReviewDrawing = { id: 'xy', title: 'XY', kind: 'drawing', bounds: [-100,-100,200,200], layers: [],
    targets: [{ key: 'a', x: -10, y: 12, r: 1 }, { key: 'a', x: 10, y: 12, r: 1 }, { key: 'b', x: 60, y: 55, r: 2 }] }
  expect(fit(view, 'a').center).toEqual([0, 12])
})
