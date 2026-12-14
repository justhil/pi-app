import { create } from 'zustand'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import type { CanvasWindowOffer } from '@shared/canvas-types'

/** Not part of settings, serialized boards, remote capabilities or draft timeout heuristics. */
export const useCanvasProjection = create<{ enabled: ReadonlySet<string>; offer?: CanvasWindowOffer }>(() => ({ enabled: new Set() }))

export function setCanvasProjection(scope: string, on: boolean) {
  const key = normalizeSessionFileKey(scope)
  if (!key) return
  const enabled = new Set(useCanvasProjection.getState().enabled)
  if (on) enabled.add(key)
  else enabled.delete(key)
  useCanvasProjection.setState({ enabled })
}

export function promoteCanvasProjection(from: string, sessionFile: string) {
  const key = normalizeSessionFileKey(from)
  const enabled = new Set(useCanvasProjection.getState().enabled)
  if (!enabled.delete(key)) return
  enabled.add(normalizeSessionFileKey(sessionFile))
  useCanvasProjection.setState({ enabled })
}
