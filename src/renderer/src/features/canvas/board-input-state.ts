import type { CanvasBoardEdge, CanvasBoardNode, CanvasBoardPageFrame, CanvasBoardPayload, CanvasInkStroke } from '@shared/canvas-types'

export interface BoardSnapshot {
  nodes: CanvasBoardNode[]
  edges: CanvasBoardEdge[]
  strokes: CanvasInkStroke[]
  pages?: CanvasBoardPageFrame[]
}

const DEFAULT_MAX_HISTORY = 60

/** Only published reducer states (never live pointer buffers) cross this boundary. */
export function boardSnapshot(payload: CanvasBoardPayload): BoardSnapshot {
  return { nodes: payload.nodes, edges: payload.edges ?? [], strokes: payload.strokes ?? [], pages: payload.pages ?? [] }
}

interface Entry {
  target: BoardSnapshot
  from?: BoardSnapshot
}

// Restore only the entities our gesture changed. The live version wins if the
// same entity has subsequently been edited elsewhere. IPC may have cloned it.
function restore<T extends { id: string }>(target: T[], from: T[], live: T[]): T[] {
  if (from === live) return target
  if (from === target) return live
  const old = new Map(from.map(item => [item.id, item]))
  const now = new Map(live.map(item => [item.id, item]))
  const equal = (a?: T, b?: T) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b))
  const result: T[] = []
  for (const item of target) {
    const prev = old.get(item.id), current = now.get(item.id)
    if (prev !== item && equal(prev, current)) result.push(item)
    else if (current) result.push(current)
    now.delete(item.id)
  }
  for (const item of now.values()) if (!equal(old.get(item.id), item)) result.push(item)
  return result
}

function transfer(entry: Entry, live: BoardSnapshot, reverse: Entry[]): BoardSnapshot {
  const { target, from } = entry
  const result = from ? {
    nodes: restore(target.nodes, from.nodes, live.nodes),
    edges: restore(target.edges, from.edges, live.edges),
    strokes: restore(target.strokes, from.strokes, live.strokes),
    pages: restore(target.pages ?? [], from.pages ?? [], live.pages ?? []),
  } : target
  reverse.push({ target: live, from: result })
  return result
}

/**
 * Isolated per-board Undo/Redo stack (60 steps) so Ctrl/⌘+Z and two-finger tap undo
 * handwriting, card layout, and edge edits cleanly without touching the Composer undo stack.
 */
export class BoardHistoryStack {
  private past: Entry[] = []
  private future: Entry[] = []
  private readonly maxSteps: number

  constructor(maxSteps = DEFAULT_MAX_HISTORY) {
    this.maxSteps = maxSteps
  }

  push(before: BoardSnapshot): void {
    this.past.push({ target: before })
    if (this.past.length > this.maxSteps) {
      this.past.splice(0, this.past.length - this.maxSteps)
    }
    this.future = []
  }

  /** Seal the transaction at local publication, before any peer can acknowledge it. */
  commit(after: BoardSnapshot, movedPageId?: string): void {
    const entry = this.past.at(-1)
    if (!entry || this.future.length) return
    // A drag spans many publications. Never absorb peer edits between its moves.
    if (movedPageId) {
      const moved = after.pages?.find(page => page.id === movedPageId)
      if (moved) entry.from = { ...entry.target, pages: entry.target.pages?.map(page => page.id === movedPageId ? moved : page) }
    } else {
      entry.from ??= after
    }
  }

  undo(current: BoardSnapshot): BoardSnapshot | null {
    const prev = this.past.pop()
    if (!prev) return null
    return transfer(prev, current, this.future)
  }

  redo(current: BoardSnapshot): BoardSnapshot | null {
    const next = this.future.pop()
    if (!next) return null
    return transfer(next, current, this.past)
  }

  canUndo(): boolean {
    return this.past.length > 0
  }

  canRedo(): boolean {
    return this.future.length > 0
  }

  clear(): void {
    this.past = []
    this.future = []
  }
}

/**
 * Palm Rejection & Multi-Touch Gesture Arbiter for Windows Ink, macOS Sidecar / Wacom tablets, and touchscreens.
 *
 * Enforces:
 * 1. Pen priority lock + 350ms post-lift cooldown blocking accidental palm touches.
 * 2. Large contact-area palm rejection (`width > 30 || height > 30` on `touch` events).
 * 3. "Pen-only draw" mode: stylus draws immediately while single finger pans & two fingers pinch-zoom.
 * 4. 120ms second-finger stroke rollback: when a 2nd touch lands quickly after a 1st finger started drawing,
 *    signals rollback of the stray dot stroke and smoothly promotes into pinch-zoom/pan.
 * 5. Two-finger tap = Undo, three-finger tap = Redo (guarded by movement & duration thresholds).
 */
export interface TouchPointRecord {
  pointerId: number
  startX: number
  startY: number
  x: number
  y: number
  downAt: number
}

export interface PalmArbiterConfig {
  penCooldownMs?: number
  palmSizeThresholdPx?: number
  pinchRollbackWindowMs?: number
  tapMaxDurationMs?: number
  tapMaxMovePx?: number
}

export class StylusTouchArbiter {
  private readonly penCooldownMs: number
  private readonly palmSizeThresholdPx: number
  private readonly pinchRollbackWindowMs: number
  private readonly tapMaxDurationMs: number
  private readonly tapMaxMovePx: number

  private activePenIds = new Set<number>()
  private lastPenLiftAt = 0
  private activeTouches = new Map<number, TouchPointRecord>()
  private peakTouchCount = 0
  private touchGestureStartedAt = 0
  private touchMaxDisplacement = 0
  private lastTouchStrokeStartedAt = 0

  constructor(cfg: PalmArbiterConfig = {}) {
    this.penCooldownMs = cfg.penCooldownMs ?? 350
    this.palmSizeThresholdPx = cfg.palmSizeThresholdPx ?? 30
    this.pinchRollbackWindowMs = cfg.pinchRollbackWindowMs ?? 120
    this.tapMaxDurationMs = cfg.tapMaxDurationMs ?? 260
    this.tapMaxMovePx = cfg.tapMaxMovePx ?? 14
  }

  /** Returns true when a stylus barrel/tail eraser is pressed (`buttons & 32` or `button === 5`). */
  static isPenEraserEvent(e: { pointerType?: string; button?: number; buttons?: number }): boolean {
    if (e.pointerType !== 'pen') return false
    return e.button === 5 || ((e.buttons ?? 0) & 32) !== 0
  }

  isPalmTouch(e: { pointerType?: string; width?: number; height?: number }, now = Date.now()): boolean {
    if (e.pointerType !== 'touch') return false
    if (this.activePenIds.size > 0) return true
    if (now - this.lastPenLiftAt < this.penCooldownMs) return true
    const w = e.width ?? 0
    const h = e.height ?? 0
    if (w > this.palmSizeThresholdPx || h > this.palmSizeThresholdPx) return true
    return false
  }

  notePenHover(now = Date.now()): void {
    this.lastPenLiftAt = now
  }

  onPenDown(pointerId: number): void {
    this.activePenIds.add(pointerId)
  }

  onPenUp(pointerId: number, now = Date.now()): void {
    this.activePenIds.delete(pointerId)
    this.lastPenLiftAt = now
  }

  markTouchStrokeStarted(now = Date.now()): void {
    this.lastTouchStrokeStartedAt = now
  }

  onTouchDown(
    e: { pointerId: number; clientX: number; clientY: number; width?: number; height?: number },
    now = Date.now(),
  ): {
    ignoredAsPalm: boolean
    touchCount: number
    shouldStartPinch: boolean
    shouldRollbackRecentTouchStroke: boolean
  } {
    if (this.isPalmTouch({ pointerType: 'touch', width: e.width, height: e.height }, now)) {
      return {
        ignoredAsPalm: true,
        touchCount: this.activeTouches.size,
        shouldStartPinch: false,
        shouldRollbackRecentTouchStroke: false,
      }
    }

    if (this.activeTouches.size === 0) {
      this.peakTouchCount = 0
      this.touchGestureStartedAt = now
      this.touchMaxDisplacement = 0
    }

    this.activeTouches.set(e.pointerId, {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      downAt: now,
    })

    const count = this.activeTouches.size
    if (count > this.peakTouchCount) this.peakTouchCount = count

    const shouldStartPinch = count >= 2
    const shouldRollbackRecentTouchStroke =
      count === 2 && now - this.lastTouchStrokeStartedAt <= this.pinchRollbackWindowMs

    return {
      ignoredAsPalm: false,
      touchCount: count,
      shouldStartPinch,
      shouldRollbackRecentTouchStroke,
    }
  }

  onTouchMove(e: { pointerId: number; clientX: number; clientY: number }): {
    touchCount: number
    centroid: { x: number; y: number } | null
    distance: number | null
  } {
    const rec = this.activeTouches.get(e.pointerId)
    if (!rec) {
      return { touchCount: this.activeTouches.size, centroid: null, distance: null }
    }
    rec.x = e.clientX
    rec.y = e.clientY
    const disp = Math.hypot(rec.x - rec.startX, rec.y - rec.startY)
    if (disp > this.touchMaxDisplacement) this.touchMaxDisplacement = disp

    if (this.activeTouches.size < 2) {
      return {
        touchCount: this.activeTouches.size,
        centroid: { x: rec.x, y: rec.y },
        distance: null,
      }
    }
    const pts = [...this.activeTouches.values()]
    const a = pts[0]
    const b = pts[1]
    return {
      touchCount: pts.length,
      centroid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.hypot(b.x - a.x, b.y - a.y),
    }
  }

  onTouchUp(pointerId: number, now = Date.now()): {
    touchCount: number
    tapGesture: 'two-finger-undo' | 'three-finger-redo' | null
  } {
    this.activeTouches.delete(pointerId)
    if (this.activeTouches.size > 0) {
      return { touchCount: this.activeTouches.size, tapGesture: null }
    }
    const duration = now - this.touchGestureStartedAt
    const peak = this.peakTouchCount
    const moved = this.touchMaxDisplacement
    this.peakTouchCount = 0
    this.touchMaxDisplacement = 0

    if (duration <= this.tapMaxDurationMs && moved <= this.tapMaxMovePx) {
      if (peak === 2) return { touchCount: 0, tapGesture: 'two-finger-undo' }
      if (peak === 3) return { touchCount: 0, tapGesture: 'three-finger-redo' }
    }
    return { touchCount: 0, tapGesture: null }
  }

  getActivePinchMetrics(): { centroid: { x: number; y: number }; distance: number } | null {
    if (this.activeTouches.size < 2) return null
    const pts = [...this.activeTouches.values()]
    const a = pts[0]
    const b = pts[1]
    return {
      centroid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
    }
  }

  reset(): void {
    this.activePenIds.clear()
    this.activeTouches.clear()
    this.peakTouchCount = 0
    this.touchMaxDisplacement = 0
  }
}

export interface SnapGuide {
  orientation: 'v' | 'h'
  pos: number
  start: number
  end: number
}

/**
 * Compute 6px magnetic alignment snap guides for dragging a box against sibling cards.
 * Holding `Alt` bypasses snapping cleanly.
 */
export function computeAlignmentSnap(
  moving: { x: number; y: number; w: number; h: number },
  others: readonly { x: number; y: number; w: number; h: number }[],
  thresholdPx = 6,
): { dx: number; dy: number; guides: SnapGuide[] } {
  let bestDx: number | null = null
  let bestDy: number | null = null
  let vGuide: SnapGuide | null = null
  let hGuide: SnapGuide | null = null

  const mXs = [moving.x, moving.x + moving.w / 2, moving.x + moving.w]
  const mYs = [moving.y, moving.y + moving.h / 2, moving.y + moving.h]

  for (const o of others) {
    const oXs = [o.x, o.x + o.w / 2, o.x + o.w]
    for (const mx of mXs) {
      for (const ox of oXs) {
        const diff = ox - mx
        if (Math.abs(diff) <= thresholdPx && (bestDx === null || Math.abs(diff) < Math.abs(bestDx))) {
          bestDx = diff
          vGuide = {
            orientation: 'v',
            pos: ox,
            start: Math.min(moving.y, o.y) - 24,
            end: Math.max(moving.y + moving.h, o.y + o.h) + 24,
          }
        }
      }
    }
    const oYs = [o.y, o.y + o.h / 2, o.y + o.h]
    for (const my of mYs) {
      for (const oy of oYs) {
        const diff = oy - my
        if (Math.abs(diff) <= thresholdPx && (bestDy === null || Math.abs(diff) < Math.abs(bestDy))) {
          bestDy = diff
          hGuide = {
            orientation: 'h',
            pos: oy,
            start: Math.min(moving.x, o.x) - 24,
            end: Math.max(moving.x + moving.w, o.x + o.w) + 24,
          }
        }
      }
    }
  }

  const guides: SnapGuide[] = []
  if (vGuide) guides.push(vGuide)
  if (hGuide) guides.push(hGuide)
  return { dx: bestDx ?? 0, dy: bestDy ?? 0, guides }
}
