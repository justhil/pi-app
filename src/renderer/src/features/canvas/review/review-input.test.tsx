import { act, fireEvent, render, within } from '@testing-library/react'
import { PerspectiveCamera } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { beforeAll, describe, expect, it } from 'vitest'
import i18n from '@renderer/lib/i18n'
import type { CanvasSurface } from '@shared/canvas-types'
import type { ReviewDrawing, ReviewTable } from '@shared/canvas-review'
import { reviewInputRegion, reviewWheelOwner } from '../canvas-navigation'
import { anchoredDrawingPose, modelNeedsFit } from './review-geometry'
import { bindReviewZoom, captureReviewWheel, ReviewGesture } from './review-input'
import { ReviewSession } from './review-session'
import { ReviewViewport } from './review-view'

beforeAll(async () => { await i18n.changeLanguage('zh') })

function contact(pointerId: number, clientX: number, clientY: number, button = 0) {
  return { pointerId, clientX, clientY, button, pointerType: 'touch' as const }
}

function pointer(target: Element, type: string, x: number, y: number, id = 1, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
  fireEvent(target, Object.assign(event, { pointerId: id, pointerType }))
}

function mount(view: ReviewDrawing | ReviewTable, expanded = false, boardId = view.id) {
  const reference = { view: view.id, source: 'a'.repeat(64), revision: 'b'.repeat(64) }
  const node = { id: 'card', type: 'review-view' as const, review: reference }
  const surface: CanvasSurface = {
    id: boardId, title: view.title, kind: 'board', payload: { nodes: [node] }, source: 'user', createdAt: 1, updatedAt: 1,
  }
  const session = new ReviewSession({ boardId, workspaceRoot: null, sessionFile: null }, reference, true)
  session.store.setState({ status: 'ready', views: [view] })
  const boardEvents: string[] = []
  const root = render(<div data-board-stage="" tabIndex={-1} onWheel={() => boardEvents.push('wheel')}
    onKeyDown={e => boardEvents.push(e.key)}>
    <ReviewViewport history expanded={expanded} reference={reference} session={session} surface={surface} node={node} />
    <button type="button">Outside</button>
  </div>)
  const body = within(root.container).getByRole('region', { name: view.title })
  return { ...root, body, session, boardEvents }
}

describe('review input ownership', () => {
  it('routes SVGs and controls by their ancestors while leaving live pixels with the board', () => {
    const host = document.createElement('div')
    host.innerHTML = '<div data-review-view="scene" data-review-active="false"><div data-review-tools><button><svg/></button></div><svg><path/></svg></div><div data-review-live><canvas/></div>'
    const plot = host.querySelector('path')!
    const icon = host.querySelector('button svg')!
    expect(reviewInputRegion(icon)).toBe('tools')
    expect(reviewInputRegion(plot)).toBe('viewport')
    expect(reviewWheelOwner(plot)).toBe('board')
    host.querySelector<HTMLElement>('[data-review-view]')!.dataset.reviewActive = 'true'
    expect(reviewWheelOwner(plot)).toBe('viewport')
    expect(reviewWheelOwner(icon)).toBe('tools')
    expect(reviewInputRegion(host.querySelector('canvas'))).toBeNull()
    expect(reviewWheelOwner(host.querySelector('canvas'))).toBe('board')
  })

  it('gates the real native OrbitControls wheel listener before the target phase', () => {
    const body = document.createElement('div')
    body.dataset.reviewView = 'model'
    body.addEventListener('wheel', captureReviewWheel, { capture: true, passive: false })
    const canvas = document.createElement('canvas')
    body.append(canvas)
    const camera = new PerspectiveCamera(35, 1, .001, 100)
    camera.position.set(0, 0, 5)
    const controls = new OrbitControls(camera, canvas)
    const unbind = bindReviewZoom(canvas, controls)
    const wheel = () => fireEvent.wheel(canvas, { deltaY: -120, cancelable: true })
    try {
      body.dataset.reviewActive = 'false'
      const before = camera.position.clone()
      wheel()
      expect(camera.position.equals(before)).toBe(true)
      body.dataset.reviewActive = 'true'
      wheel()
      const after = camera.position.clone()
      expect(after.length()).toBeLessThan(before.length())
      controls.enabled = false
      wheel()
      expect(camera.position.equals(after)).toBe(true)
      controls.enabled = true
      body.dataset.reviewActive = 'false'
      wheel()
      expect(camera.position.equals(after)).toBe(true)
    } finally {
      unbind()
      controls.dispose()
      body.removeEventListener('wheel', captureReviewWheel, true)
    }
  })

  it('selects on the first press, cancels a drag on blur and keeps a locked drawing still', () => {
    const { body, session, boardEvents, getByRole } = mount({
      kind: 'drawing', id: 'drawing-first', title: 'Fixture', bounds: [0, 0, 100, 50], layers: [],
      targets: [{ key: 'part', x: 50, y: 25, r: 2 }],
    })
    const plot = body.querySelector<SVGSVGElement>('[data-review-plot]')!
    Object.defineProperty(plot, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 400, 200) })
    const initial = plot.getAttribute('viewBox')
    fireEvent.wheel(plot, { deltaY: -80, clientX: 200, clientY: 100 })
    expect(plot.getAttribute('viewBox')).toBe(initial)
    expect(boardEvents).toEqual(['wheel'])
    pointer(plot, 'pointerdown', 200, 100)
    pointer(plot, 'pointerup', 200, 100)
    expect(session.store.getState().selected).toBe('part')
    expect(body).toHaveFocus()
    fireEvent.wheel(plot, { deltaY: -80, clientX: 200, clientY: 100 })
    const zoomed = plot.getAttribute('viewBox')
    expect(zoomed).not.toBe(initial)
    pointer(plot, 'pointerdown', 10, 10)
    pointer(plot, 'pointermove', 90, 10)
    const moved = plot.getAttribute('viewBox')
    expect(moved).not.toBe(zoomed)
    fireEvent.blur(window)
    pointer(plot, 'pointermove', 60, 10)
    pointer(plot, 'pointerup', 10, 10)
    expect(plot.getAttribute('viewBox')).toBe(moved)
    expect(session.store.getState().selected).toBe('part')
    pointer(plot, 'pointerdown', 20, 20)
    pointer(plot, 'pointercancel', 20, 20)
    pointer(plot, 'pointerup', 20, 20)
    expect(session.store.getState().selected).toBe('part')
    fireEvent.click(getByRole('button', { name: '固定视角' }))
    fireEvent.wheel(plot, { deltaY: 300, clientX: 200, clientY: 100 })
    fireEvent.keyDown(body, { key: '0' })
    expect(plot.getAttribute('viewBox')).toBe(moved)
    expect(boardEvents).toEqual(['wheel'])
  })

  it('routes a two-finger gesture to one drawing without selecting on either lift', () => {
    const { body, session, boardEvents } = mount({
      kind: 'drawing', id: 'drawing-pinch', title: 'Sheet', bounds: [0, 0, 100, 50], layers: [], targets: [],
    })
    const plot = body.querySelector<SVGSVGElement>('[data-review-plot]')!
    Object.defineProperty(plot, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 400, 200) })
    act(() => session.select('prior'))
    pointer(plot, 'pointerdown', 100, 100, 1, 'touch')
    pointer(plot, 'pointerdown', 300, 100, 2, 'touch')
    pointer(plot, 'pointermove', 400, 100, 2, 'touch')
    expect(session.pendingPose('card')?.zoom).toEqual(1.5)
    expect(session.pendingPose('card')?.center?.[0]).toBeCloseTo(50 - 50 / 6)
    pointer(plot, 'pointerup', 400, 100, 2, 'touch')
    pointer(plot, 'pointerup', 100, 100, 1, 'touch')
    expect(session.store.getState().selected).toBe('prior')
    expect(boardEvents).toEqual([])
  })

  it('pages through a long virtual part list, searches from the keyboard and leaves composition alone', () => {
    const rows = Array.from({ length: 380 }, (_, i) => ({ key: 'r' + i, values: ['Part ' + i] }))
    const { body, session, boardEvents, getByRole } = mount({
      kind: 'table', title: 'Assembly', id: 'table-keyboard', columns: ['Name'], rows,
    })
    const scroll = body.querySelector<HTMLElement>('[data-review-scroll]')!
    Object.defineProperty(scroll, 'clientHeight', { value: 270 })
    Object.defineProperty(scroll, 'scrollTo', { value: (x: number, y: number) => {
      scroll.scrollLeft = x
      scroll.scrollTop = y
    } })
    const row = body.querySelector<HTMLElement>('[data-review-row]')!
    act(() => row.focus())
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key })
    press('End')
    expect(document.activeElement).toHaveTextContent('Part 379')
    press('PageUp')
    expect(document.activeElement).toHaveTextContent('Part 370')
    press('Home')
    expect(document.activeElement).toHaveTextContent('Part 0')
    press('/')
    const search = getByRole('searchbox')
    expect(search).toHaveFocus()
    fireEvent.change(search, { target: { value: 'Part 273' } })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(session.store.getState().selected).toBeUndefined()
    press('Enter')
    expect(document.activeElement).toHaveTextContent('Part 273')
    expect(session.store.getState().selected).toBe('r273')
    expect(boardEvents).toEqual([])
  })

  it('keeps wheel ownership on an active virtual table even when the focused row is recycled', () => {
    const rows = Array.from({ length: 240 }, (_, i) => ({ key: 'r' + i, values: [String(i)] }))
    const { body, session, boardEvents, getByRole, getByText } = mount({
      kind: 'table', title: 'Parts', id: 'table-scroll', columns: ['Part'], rows,
    })
    const scroll = body.querySelector<HTMLElement>('[data-review-scroll]')!
    expect(fireEvent.wheel(scroll, { deltaY: 80, cancelable: true })).toBe(false)
    expect(boardEvents).toEqual(['wheel'])
    const row = body.querySelector<HTMLElement>('[data-review-row]')!
    pointer(row, 'pointerdown', 5, 5)
    pointer(row, 'pointermove', 50, 5)
    pointer(row, 'pointerup', 5, 5)
    fireEvent.click(row, { detail: 1 })
    expect(session.store.getState().selected).toBeUndefined()
    act(() => row.focus())
    fireEvent.keyDown(row, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(session.store.getState().selected).toBe('r1')
    fireEvent.scroll(scroll, { target: { scrollTop: 4500, scrollLeft: 40 } })
    expect(scroll).toHaveFocus()
    expect(session.pendingPose('card')?.scroll).toEqual([40, 4500])
    expect(fireEvent.wheel(scroll, { deltaY: 80, cancelable: true })).toBe(true)
    expect(fireEvent.wheel(scroll, { deltaY: -80, ctrlKey: true, cancelable: true })).toBe(false)
    expect(boardEvents).toEqual(['wheel'])
    fireEvent.keyDown(scroll, { key: 'Escape' })
    expect(session.store.getState().selected).toBeUndefined()
    expect(body).toHaveFocus()
    fireEvent.keyDown(body, { key: 'Delete' })
    const search = getByRole('searchbox')
    act(() => search.focus())
    fireEvent.keyDown(search, { key: 'Backspace' })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(body).toHaveFocus()
    expect(boardEvents).toEqual(['wheel'])
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(body).toHaveAttribute('data-review-active', 'false')
    expect(body.parentElement).toHaveFocus()
    act(() => body.focus())
    pointer(getByText('Outside'), 'pointerdown', 20, 20, 2, 'touch')
    expect(body).toHaveAttribute('data-review-active', 'true')
    pointer(getByText('Outside'), 'pointerdown', 20, 20)
    expect(body).toHaveAttribute('data-review-active', 'false')
    fireEvent.wheel(scroll, { deltaY: -80 })
    expect(boardEvents).toEqual(['wheel', 'wheel'])
  })

  it('uses an expanded drawing immediately and lets only the last Esc collapse the stage', () => {
    const { body, session, boardEvents, getByRole } = mount({
      kind: 'drawing', id: 'drawing-exp', title: 'Board', bounds: [0, 0, 100, 50],
      layers: [], targets: [], mmPerUnit: 1,
    }, true)
    const plot = body.querySelector<SVGSVGElement>('[data-review-plot]')!
    Object.defineProperty(plot, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 400, 200) })
    expect(body).toHaveAttribute('data-review-active', 'true')
    fireEvent.wheel(plot, { deltaY: -80, clientX: 200, clientY: 100 })
    expect(session.pendingPose('card')?.zoom).toBeGreaterThan(1)
    act(() => session.select('part'))
    const measure = getByRole('button', { name: '两点测距' })
    fireEvent.click(measure)
    fireEvent.keyDown(measure, { key: 'Escape' })
    expect(measure).toHaveAttribute('aria-pressed', 'false')
    expect(session.store.getState().selected).toBe('part')
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(session.store.getState().selected).toBeUndefined()
    fireEvent.keyDown(body, { key: 'Escape', repeat: true })
    expect(boardEvents).toEqual([])
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(boardEvents).toEqual(['Escape'])
  })

  it('keeps local history views independent across physical versions and restores them on remount', () => {
    const sheet: ReviewDrawing = {
      kind: 'drawing', id: 'same-view', title: 'Two revisions', bounds: [0, 0, 100, 50], layers: [], targets: [],
    }
    const left = mount(sheet, false, 'old-version')
    const right = mount(sheet, false, 'new-version')
    act(() => left.body.focus())
    fireEvent.keyDown(left.body, { key: '+' })
    act(() => left.session.select('left-only'))
    expect(left.session.pendingPose('card')?.zoom).toBeCloseTo(1.2)
    act(() => right.body.focus())
    expect(left.body).toHaveAttribute('data-review-active', 'false')
    expect(left.body).toHaveAttribute('data-review-selection', 'left-only')
    expect(right.body).toHaveAttribute('data-review-selection', '')
    expect(right.session.pendingPose('card')).toBeUndefined()
    expect(within(right.body).queryByRole('button', { name: '校验并加载新版' })).toBeNull()
    expect(within(right.body).queryByRole('button', { name: '复制为独立视图' })).toBeNull()
    left.unmount()
    const restored = mount(sheet, true, 'old-version')
    expect(restored.body).toHaveAttribute('data-review-selection', 'left-only')
    expect(restored.body.dataset.reviewPose).toContain('"zoom":1.2')
    expect(right.session.pendingPose('card')).toBeUndefined()
  })

  it('never mounts a live canvas, selection tools or quote controls in a history window', () => {
    const reference = { view: 'Window', source: 'a'.repeat(64), revision: 'b'.repeat(64) }
    const node = { id: 'live', type: 'review-view' as const, review: reference }
    const surface: CanvasSurface = {
      id: 'archived', title: 'Archived', kind: 'board', payload: { nodes: [node] }, source: 'user', createdAt: 1, updatedAt: 1,
    }
    const session = new ReviewSession({ boardId: surface.id, workspaceRoot: null, sessionFile: null }, reference, true)
    session.store.setState({ status: 'ready', views: [{ kind: 'window', application: 'app', id: 'Window', title: 'Window' }] })
    const { container } = render(<ReviewViewport history expanded reference={reference}
      session={session} surface={surface} node={node} />)
    expect(container).toHaveTextContent(i18n.t('canvas:library.liveUnavailable'))
    expect(container.querySelector('canvas, button, [data-review-pose], [data-review-tools]')).toBeNull()
  })
})

describe('review pointer and camera geometry', () => {
  it('does not select after returning to the starting pixel, losing capture, right drag or multi-touch', () => {
    const gesture = new ReviewGesture()
    const start = contact(1, 10, 20)
    gesture.begin(start)
    expect(gesture.move(contact(1, 14, 20))).toBe(true)
    expect(gesture.end(start)).toBe(false)
    gesture.begin(start)
    expect(gesture.end(contact(4, 0, 0))).toBe(false)
    expect(gesture.end(contact(1, 11, 22))).toBe(true)
    gesture.begin(start)
    expect(gesture.cancel(null)).toBe(true)
    expect(gesture.end(start)).toBe(false)
    const right = { ...contact(1, 20, 20, 2), pointerType: 'mouse' as const }
    gesture.begin(right)
    expect(gesture.end(right)).toBe(false)
    gesture.begin(start)
    gesture.begin(contact(2, 30, 20))
    expect(gesture.metrics()).toEqual({ clientX: 20, clientY: 20, distance: 20 })
    expect(gesture.begin(contact(3, 0, 0))).toBe(false)
    expect(gesture.end(contact(2, 30, 20))).toBe(false)
    expect(gesture.end(start)).toBe(false)
  })

  it('pins the world point under the moving centroid even after zoom is clamped', () => {
    const anchor = { point: [60, 40] as [number, number], scale: 2, zoom: 1, distance: 10 }
    expect(anchoredDrawingPose(anchor, 40, -20, 2)).toEqual({ center: [50, 45], zoom: 2 })
    expect(anchoredDrawingPose(anchor, 40, -20, .1)).toEqual({ center: [-20, 80], zoom: .25 })
    expect(anchoredDrawingPose(anchor, 0, 0, 250)).toEqual({ center: [60, 40], zoom: 192 })
  })

  it('suggests refitting for a lost subject, a drastic scale change or a narrower view', () => {
    const camera: [number, number, number, number, number, number] = [0, -20, 0, 0, 0, 0]
    expect(modelNeedsFit(camera, [0, 0, 0], 5, 1, 35)).toBe(false)
    expect(modelNeedsFit(camera, [0, -50, 0], 5, 1, 35)).toBe(true)
    expect(modelNeedsFit(camera, [0, 0, 0], .001, 1, 35)).toBe(true)
    expect(modelNeedsFit(camera, [0, 0, 0], 50_000, 1, 35)).toBe(true)
    expect(modelNeedsFit(camera, [8, 0, 0], 5, 1, 35)).toBe(false)
    expect(modelNeedsFit(camera, [8, 0, 0], 5, .5, 35)).toBe(true)
  })
})
