import type { ReviewDrawing, ReviewPose } from '@shared/canvas-review'

import type { View } from './review-format'

// A camera is a user choice; a node index or selection is meaningful only in its own revision.
export function revisionPose(before: View | undefined, next: View, pose?: ReviewPose): ReviewPose {
  if (!pose || !before || before.kind !== next.kind || before.id !== next.id) return {}
  const { locked, center, zoom, camera, explode, scroll, filter } = pose
  if (before.kind === 'drawing' && next.kind === 'drawing' && before.mmPerUnit === next.mmPerUnit &&
    before.bounds.every((n, i) => n === next.bounds[i])) {
    const hidden = pose.hidden?.filter(name => next.layers.some(l => l.name === name))
    return { locked, center, zoom, hidden: hidden?.length === next.layers.length ? [] : hidden }
  }
  if (next.kind === 'scene' || next.kind === 'assembly') return { locked, camera, explode }
  if (before.kind === 'table' && next.kind === 'table' && JSON.stringify(before.columns) === JSON.stringify(next.columns)) {
    return { locked, scroll, filter }
  }
  return {}
}

export type Point = [number, number]
type Target = ReviewDrawing['targets'][number]

export interface DrawingAnchor {
  point: Point
  scale: number
  zoom: number
  distance: number
}

/** Keep the original source point under the moving pinch centre, even at the zoom limit. */
export function anchoredDrawingPose(anchor: DrawingAnchor, dx: number, dy: number, factor: number): ReviewPose {
  const zoom = Math.min(192, Math.max(0.25, anchor.zoom * factor))
  const scale = anchor.scale * zoom / anchor.zoom
  return { zoom, center: [anchor.point[0] - dx / scale, anchor.point[1] - dy / scale] }
}

/** Check the current scene's bounding sphere after decoding. Scene metadata has no world bounds. */
export function modelNeedsFit(
  [x, y, z, tx, ty, tz]: NonNullable<ReviewPose['camera']>,
  [cx, cy, cz]: [number, number, number], span: number, aspect: number, fov: number,
) {
  const length = Math.hypot(tx - x, ty - y, tz - z)
  if (length < span * .005 || length > span * 40) return true
  const dx = (tx - x) / length, dy = (ty - y) / length, dz = (tz - z) / length
  const u = cx - x, v = cy - y, w = cz - z
  const depth = dx * u + dy * v + dz * w
  const radius = span / 2
  if (depth + radius <= 0) return true
  // The camera's up axis is Z. Test the horizontal and vertical frustum planes separately.
  const horizontal = Math.hypot(dx, dy)
  const side = horizontal ? (dy * u - dx * v) / horizontal : u
  const up = horizontal ? horizontal * w - dz * (dx * u + dy * v) / horizontal : v
  const slope = Math.tan(fov * Math.PI / 360)
  const outside = (offset: number, tangent: number) =>
    Math.abs(offset) > depth * tangent + radius * Math.hypot(1, tangent)
  return outside(side, slope * aspect) || outside(up, slope)
}

export function fit(view: ReviewDrawing, selected?: string): ReviewPose {
  const [x, y, w, h] = view.bounds
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const t of view.targets) {
    if (selected && t.key !== selected) continue
    const [u, v] = t.end ?? [t.x, t.y]
    x0 = Math.min(x0, t.x - t.r, u - t.r)
    x1 = Math.max(x1, t.x + t.r, u + t.r)
    y0 = Math.min(y0, t.y - t.r, v - t.r)
    y1 = Math.max(y1, t.y + t.r, v + t.r)
  }
  const zoom = Math.min(128, w / (x1 - x0), h / (y1 - y0)) * (selected ? 0.32 : 0.82)
  return zoom > 1 ? { center: [(x0 + x1) / 2, (y0 + y1) / 2], zoom } : { center: [x + w/2, y + h/2], zoom: 1 }
}

/** Hit projected segments, not just their midpoints. Ties are ambiguous, never pick by array order. */
export function hitTarget(targets: Target[], [x, y]: Point, tolerance: number): string | undefined {
  let best = Infinity, runnerUp = Infinity, key: string | undefined
  for (const t of targets) {
    const dx = t.end ? t.end[0] - t.x : 0, dy = t.end ? t.end[1] - t.y : 0
    const u = dx || dy ? Math.min(1, Math.max(0, ((x - t.x) * dx + (y - t.y) * dy) / (dx * dx + dy * dy))) : 0
    const d = Math.hypot(x - t.x - u * dx, y - t.y - u * dy)
    if (d > Math.max(t.r, tolerance)) continue
    const score = d / (t.end ? 1 : 1.6)
    if (score < best) {
      if (key !== t.key) runnerUp = best
      best = score
      key = t.key
    } else if (t.key !== key) runnerUp = Math.min(runnerUp, score)
  }
  return runnerUp - best <= 1e-7 ? undefined : key
}

export function drawingDistance(a: Point, b: Point, unit?: number) {
  return unit ? Math.hypot(a[0] - b[0], a[1] - b[1]) * unit : null
}
