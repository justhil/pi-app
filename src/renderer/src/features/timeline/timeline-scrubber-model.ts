import { userMessagePreview as previewText, type TimelineUserAnchor } from '@shared/timeline-user-anchors'

export { previewText }

// Pure model of the timeline scrubber: one mark per real user message, laid out evenly on
// the rail (order matters, pixel offsets of unrendered history are unknown).

export interface ScrubberMark {
  /** DOM row id once this message has entered the in-memory tail. */
  id?: string
  /** Session entry id for view jumps (falls back to the item id). */
  entryId: string
  preview: string
}

type ItemLike = { id: string; type: string; text?: string; sessionEntryId?: string }

export function scrubberMarks(items: readonly ItemLike[], older: readonly TimelineUserAnchor[] = []): ScrubberMark[] {
  // A page arriving should bind its DOM ids to the existing marks, never shift the scale.
  const out: ScrubberMark[] = older.map(({ entryId, preview }) => ({ entryId, preview }))
  const positions = new Map(older.map(({ entryId }, index) => [entryId, index]))
  for (const it of items) {
    if (it.type !== 'user-message') continue
    const preview = previewText(String(it.text ?? ''))
    if (!preview) continue
    const mark = { id: it.id, entryId: it.sessionEntryId || it.id, preview }
    const index = positions.get(mark.entryId)
    if (index === undefined) out.push(mark)
    else out[index] = mark
  }
  return out
}

export function sameScrubberMarks(a: readonly ScrubberMark[], b: readonly ScrubberMark[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].entryId !== b[i].entryId || a[i].preview !== b[i].preview) return false
  }
  return true
}

/** Preferred distance between marks; they sit as a compact group in the middle of the rail. */
export const MARK_GAP = 12

/** Spacing actually used: the preferred gap, squeezed only when the group would not fit. */
function layoutGap(n: number, h: number, pad: number): number {
  if (n <= 1) return 0
  return Math.min(MARK_GAP, (h - pad * 2) / (n - 1))
}

/** Y of mark `i` of `n` on a rail of height `h`: a centred, evenly spaced group. */
export function markY(i: number, n: number, h: number, pad = 6): number {
  const gap = layoutGap(n, h, pad)
  return h / 2 - ((n - 1) * gap) / 2 + i * gap
}

/** Mark nearest to rail position `y` — what hover and drag snap to (clamped to the ends). */
export function nearestMark(y: number, n: number, h: number, pad = 6): number {
  if (n <= 0) return -1
  if (n === 1) return 0
  const gap = layoutGap(n, h, pad)
  if (gap <= 0) return y < h / 2 ? 0 : n - 1
  const top = h / 2 - ((n - 1) * gap) / 2
  return Math.max(0, Math.min(n - 1, Math.round((y - top) / gap)))
}

/** Hover magnification 0..1 for a mark `dy` px from the pointer (dock-like falloff). */
export function magnify(dy: number, radius = 22): number {
  const d = Math.abs(dy)
  return d >= radius ? 0 : Math.cos((d / radius) * (Math.PI / 2)) ** 2
}

/**
 * Which mark the reader is at, located by the user messages themselves:
 * - scrolled to the bottom → the last message (a short final reply must not leave the
 *   highlight on the one before);
 * - scrolled to the top → the first;
 * - otherwise the last message whose top is above the reading line.
 * `tops` holds viewport-relative tops, or null for messages outside the render window
 * (always above everything rendered).
 */
export function activeMark(
  tops: readonly (number | null)[],
  readingLine: number,
  edge: { atTop?: boolean; atBottom?: boolean } = {},
): number {
  if (tops.length === 0) return 0
  if (edge.atBottom) return tops.length - 1
  if (edge.atTop && tops[0] !== null) return 0
  let active = 0
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i]
    if (top === null || top <= readingLine) active = i
    else break
  }
  return active
}
