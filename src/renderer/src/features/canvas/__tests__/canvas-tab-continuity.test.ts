// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { CanvasSurface } from '@shared/canvas-types'
import { deliveryNavigation, remainingNavigation, rememberBoard, type CanvasNavigation } from '../canvas-tab-selection'
import { attachBoardInput, finishBoardTransition, prepareBoardTransition, registerBoardFlush } from '../board-transitions'
import { forgetBoard, reconcileBoard, trackEdit, waitForBoardEdits } from '../board-confirmations'

const board = (id: string, file = 'session'): CanvasSurface => ({
  id, sessionFile: file, source: 'ai', title: id, createdAt: 1, updatedAt: 1, kind: 'board', payload: { nodes: [] },
  hub: { epoch: 'test', instance: 1, seq: 1, state: 'saved' },
})
const base: CanvasNavigation = {
  activeSurfaceId: null, activeSurfaceIdBySession: {}, recentSurfaceIds: [], unreadSurfaceIds: [],
  heldSurfaceId: null, showAllSessions: false,
}
const ready = { focus: true, foreground: true, visible: true, browsing: false, hidden: false }

describe('physical canvas tab selection', () => {
  it('closes back through actually visited boards without crossing sessions', () => {
    let state = { ...base }
    for (const id of ['b', 'a', 'c']) state = { ...state, ...rememberBoard(state, id, 'session', true) }
    const surfaces = [board('a'), board('b'), board('x', 'other')]
    expect(remainingNavigation(state, surfaces, 'session', 'x').activeSurfaceId).toBe('a')
    expect(remainingNavigation(state, [surfaces[2]], 'session', 'x').activeSurfaceId).toBeNull()
    expect(remainingNavigation(state, [...surfaces, board('c')], 'session', 'a').activeSurfaceId).toBe('c')
  })

  it('respects manual choices, background delivery, expanded views and explicit follow', () => {
    const a = board('a')
    const v2 = { ...board('a2'), library: { version: 2, itemId: 'one', previousBoardId: 'a' } }
    const held = { ...base, ...rememberBoard(base, a.id, 'session', true) }
    expect(deliveryNavigation(held, a, v2, ready)).toEqual({ replace: true, preserve: true, follow: false })
    expect(deliveryNavigation(held, a, board('new'), ready).follow).toBe(false)
    const following = { ...held, ...rememberBoard(held, a.id, 'session', false) }
    expect(deliveryNavigation(following, a, v2, ready).follow).toBe(true)
    for (const options of [{ visible: false }, { hidden: true }, { browsing: true }, { foreground: false }, { focus: false }]) {
      expect(deliveryNavigation(following, a, v2, { ...ready, ...options }).follow).toBe(false)
    }
    expect(deliveryNavigation(following, { ...a, payload: { nodes: [], expandedNodeId: 'model' } }, v2, ready).follow).toBe(false)
  })
})

describe('desktop input handoff', () => {
  afterEach(() => {
    finishBoardTransition('handoff')
    forgetBoard('a')
    document.body.replaceChildren()
  })

  it('waits for an outside pen release, flushes poses and waits for the final broadcast', async () => {
    const root = document.createElement('div')
    const host = document.createElement('div')
    host.append(root)
    document.body.append(host)
    // React delegates the stage's pen capture to an ancestor of the board.
    host.addEventListener('pointerdown', event => event.stopPropagation(), true)
    const release = attachBoardInput('a', root, () => {})
    const a = board('a')
    let flushed = false, accepted = false
    const remove = registerBoardFlush('a', () => {
      flushed = true
      trackEdit(a, { opId: 'last', title: 'committed' }, () => {})?.accepted(2)
    })
    try {
      root.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 7, pointerType: 'pen' }))
      const pending = prepareBoardTransition('handoff', ['a']).then(value => { accepted = value; return value })
      window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 6 }))
      await Promise.resolve()
      expect(flushed).toBe(false)
      window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 7 }))
      await new Promise(resolve => setTimeout(resolve, 12))
      expect(flushed).toBe(true)
      expect(accepted).toBe(false)
      expect(root.inert).toBe(true)
      reconcileBoard({ ...a, title: 'committed', hub: { ...a.hub!, seq: 2 } }, a)
      expect(await pending).toBe(true)
      finishBoardTransition('handoff')
      expect(root.inert).toBe(false)
    } finally { remove(); release() }
  })

  it('sends one idle notification after an expired pan without locking the next interaction', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const ids: string[] = []
    const release = attachBoardInput('a', root, () => {})
    try {
      root.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 5 }))
      const pending = prepareBoardTransition('long', ['a'], id => ids.push(id))
      finishBoardTransition('long')
      expect(await pending).toBe(false)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(ids).toEqual([])
      window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 5 }))
      window.dispatchEvent(new Event('blur'))
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(ids).toEqual(['a'])
      expect(root.inert).toBe(false)
    } finally { release() }
  })

  it('never seals an IME draft or a board that lost the last pending edit', async () => {
    const root = document.createElement('div')
    const editor = document.createElement('textarea')
    root.append(editor)
    document.body.append(root)
    const release = attachBoardInput('a', root, () => {})
    try {
      editor.focus()
      const pending = prepareBoardTransition('handoff', ['a'])
      finishBoardTransition('handoff')
      expect(await pending).toBe(false)
      expect(root.inert).toBe(false)
      const edit = trackEdit(board('a'), { opId: 'one' }, () => {})
      const result = waitForBoardEdits('a')
      edit?.expire()
      expect(await result).toBe(false)
    } finally { release() }
  })
})
