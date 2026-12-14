import { isSurfaceVisibleInSession, type CanvasBoardPayload, type CanvasSurface } from '@shared/canvas-types'

export interface CanvasNavigation {
  activeSurfaceId: string | null
  activeSurfaceIdBySession: Record<string, string>
  recentSurfaceIds: string[]
  unreadSurfaceIds: string[]
  heldSurfaceId: string | null
  showAllSessions: boolean
}

/** A small MRU list per window. A reference to a removed board must never outlive its tab. */
export function rememberBoard(state: CanvasNavigation, id: string, session: string | null, manual: boolean) {
  return {
    activeSurfaceId: id,
    activeSurfaceIdBySession: { ...state.activeSurfaceIdBySession, [session || '__draft__']: id },
    recentSurfaceIds: [id, ...state.recentSurfaceIds.filter(other => other !== id)].slice(0, 128),
    unreadSurfaceIds: state.unreadSurfaceIds.filter(other => other !== id),
    heldSurfaceId: manual ? id : null,
  }
}

export function remainingNavigation(
  state: CanvasNavigation, surfaces: CanvasSurface[], session: string | null, fallback?: string | null,
) {
  const ids = new Set(surfaces.map(s => s.id))
  const visible = surfaces.filter(s => isSurfaceVisibleInSession(s, session, state.showAllSessions))
  const visibleIds = new Set(visible.map(s => s.id))
  const current = state.activeSurfaceId && visibleIds.has(state.activeSurfaceId) ? state.activeSurfaceId : null
  const recentSurfaceIds = state.recentSurfaceIds.filter(id => ids.has(id))
  const activeSurfaceIdBySession = Object.fromEntries(
    Object.entries(state.activeSurfaceIdBySession).filter(([, id]) => ids.has(id)))
  const bucket = session || '__draft__'
  const candidates = [current, activeSurfaceIdBySession[bucket], ...recentSurfaceIds, fallback]
  const activeSurfaceId = candidates.find(id => id && visibleIds.has(id)) ?? visible.at(-1)?.id ??
    (state.activeSurfaceId && surfaces.some(s => s.id === state.activeSurfaceId && !s.sessionFile)
      ? state.activeSurfaceId : null)
  if (activeSurfaceId && visibleIds.has(activeSurfaceId)) activeSurfaceIdBySession[bucket] = activeSurfaceId
  return {
    activeSurfaceId, activeSurfaceIdBySession, recentSurfaceIds,
    heldSurfaceId: state.heldSurfaceId === activeSurfaceId ? activeSurfaceId : null,
    unreadSurfaceIds: state.unreadSurfaceIds.filter(id => ids.has(id)),
  }
}

/** The first result can reveal the panel. Once someone has interacted, only a
 * local choice should move their view. Background panels do not summon themselves. */
export function deliveryNavigation(
  state: CanvasNavigation, active: CanvasSurface | undefined, incoming: CanvasSurface,
  options: { focus: boolean; foreground: boolean; visible: boolean; browsing: boolean; hidden: boolean; local?: boolean },
) {
  const replace = !!active && active.id === incoming.library?.previousBoardId
  const requested = Boolean(incoming.library?.refresh || options.local)
  const held = !!active && (state.heldSurfaceId === active.id ||
    !!(active.payload as CanvasBoardPayload).expandedNodeId || active.hub?.state === 'error')
  const suspended = options.browsing || options.hidden || held || (!!active && !options.visible)
  const follow = options.foreground && options.focus && (requested || !suspended)
  const preserve = replace && !follow && options.foreground && !incoming.library?.refresh
  return { replace, follow, preserve }
}
