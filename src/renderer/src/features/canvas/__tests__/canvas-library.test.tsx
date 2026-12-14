// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canvasLibraryChange, canvasLibraryCleanup, canvasLibraryList, canvasLibraryOpen,
  type CanvasLibraryItem, type CanvasLibraryListResult, type CanvasLibraryOpenResult, type CanvasLibraryVersion,
} from '@shared/canvas-library'
import type { CanvasEvent, CanvasSurface } from '@shared/canvas-types'
import i18n, { ensureLanguageLoaded } from '@renderer/lib/i18n'
import { canvasLibraryClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { useCanvasListing } from '../canvas-library'
import { formatCanvasBytes, reopenClosedCanvases } from '../canvas-library-actions'
import { showCanvasHistory, showCanvasPrevious, useCanvasLibraryStore } from '../canvas-library-store'
import { CanvasPanel } from '../canvas-panel'
import { useCanvasStore } from '../canvas-store'

const scope = { sessionFile: '/sessions/design.jsonl', workspaceRoot: '/work' }
const initialUI = useUIStore.getState()
const version = (n: number, title = 'Housing'): CanvasLibraryVersion => ({
  boardId: title + '-' + n, title, version: n, createdAt: n, updatedAt: n, bytes: 1024, annotated: n === 1,
})
const versions = [version(3), version(2), version(1)]
const housing: CanvasLibraryItem = {
  itemId: 'item-a', title: 'Housing', status: 'open', source: 'ai', pinned: false, localReview: false,
  versionCount: versions.length, latest: versions[0], bytes: 3072,
}
const assembly: CanvasLibraryItem = {
  ...housing, itemId: 'item-b', title: 'Assembly', latest: version(1, 'Assembly'), versionCount: 1, bytes: 1024,
}
function board(item: CanvasLibraryItem, v = item.latest): CanvasSurface {
  return {
    id: v.boardId, title: v.title, kind: 'board', source: 'ai', sessionFile: scope.sessionFile,
    createdAt: v.createdAt, updatedAt: v.updatedAt, pinned: item.pinned,
    library: { itemId: item.itemId, version: v.version, workspaceRoot: scope.workspaceRoot },
    payload: { nodes: [{ id: 'note', type: 'note', title: v.title, x: 0, y: 0, w: 220, h: 100,
      markdown: 'Drawing ' + v.boardId }], edges: [] },
  }
}
function listing(items: CanvasLibraryItem[], detail: CanvasLibraryVersion[] = [], generation = 7) {
  return {
    ok: true, items, generation, versions: detail, total: detail.length || items.length, bytes: 4096,
    trashCount: items.filter(item => item.status === 'trash').length,
  } satisfies CanvasLibraryListResult
}
function bindDirectory() {
  const list = vi.spyOn(canvasLibraryClient, 'list').mockImplementation(async request => {
    const { itemId } = canvasLibraryList.parse(request)
    return itemId ? listing([housing], versions) : listing([housing, assembly])
  })
  const open = vi.spyOn(canvasLibraryClient, 'open').mockImplementation(async request => {
    const { boardId, itemId, mode } = canvasLibraryOpen.parse(request)
    const found = versions.find(v => v.boardId === boardId)
    if (!found || itemId !== housing.itemId) return { ok: false, error: 'not_found' }
    return { ok: true, generation: 7, item: housing, readonly: mode === 'view', surface: board(housing, found) }
  })
  return { list, open }
}
function openDirectory() {
  const trigger = screen.getByTestId('canvas-library-trigger')
  trigger.focus()
  fireEvent.click(trigger)
  return within(screen.getByRole('dialog'))
}

// jsdom lacks the native top-layer methods. Keep the actual dialog content,
// focus handling, keyboard events, and renderer store mounted in every test.
const supportsModal = typeof HTMLDialogElement.prototype.showModal === 'function'
beforeAll(async () => {
  await i18n.changeLanguage('en')
  if (!supportsModal) Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
afterAll(() => {
  if (!supportsModal) {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  }
  useUIStore.setState(initialUI)
})
beforeEach(() => {
  useCanvasLibraryStore.setState({ history: null, directory: null, transferring: false })
  useCanvasStore.setState({
    surfaces: [board(housing), board(assembly)], activeSurfaceId: assembly.latest.boardId,
    activeSurfaceIdBySession: {}, recentSurfaceIds: [assembly.latest.boardId, housing.latest.boardId],
    unreadSurfaceIds: [housing.latest.boardId], heldSurfaceId: null, showAllSessions: false,
    protocolDrawerOpen: false, popoutOpen: false, mirroredSessionFile: null, mirroredWorkspaceRoot: null,
  })
  useUIStore.setState({ historySessionFile: scope.sessionFile, currentWorkspace: scope.workspaceRoot,
    uiCustomization: { ...initialUI.uiCustomization, shellCanvasHeaderMode: 'always' } })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Canvas tabs and the session directory', () => {
  it('wraps keyboard selection, guards repeated Delete and keeps the directory accessible after middle-clicking the last tab', () => {
    render(<CanvasPanel />)
    const second = screen.getByRole('tab', { name: 'Assembly' })
    const first = screen.getByRole('tab', { name: 'Housing' })
    expect(first).toHaveAccessibleDescription('New')
    fireEvent.keyDown(second, { key: 'ArrowRight' })
    expect(first).toHaveFocus()
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(useCanvasStore.getState().unreadSurfaceIds).toEqual([])
    fireEvent.keyDown(first, { key: 'Delete', repeat: true })
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    fireEvent.keyDown(first, { key: 'Delete' })
    expect(screen.getByRole('tab', { name: 'Assembly' })).toHaveFocus()
    fireEvent(second, new MouseEvent('auxclick', { bubbles: true, button: 1, cancelable: true }))
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByTestId('canvas-library-trigger')).toHaveFocus()
    expect(screen.getByText('The canvas is empty')).toBeInTheDocument()
  })

  it('opens the menu from a hidden header and batch closes only visible unpinned boards', () => {
    useUIStore.setState({ uiCustomization: { ...initialUI.uiCustomization, shellCanvasHeaderMode: 'hidden' } })
    const other = { ...board(assembly), sessionFile: '/sessions/other.jsonl' }
    const secret = { ...other, id: 'local-review', title: 'Private', pinned: true,
      payload: { nodes: [], edges: [], localReview: true } }
    useCanvasStore.setState({ surfaces: [{ ...board(housing), pinned: true }, other, secret], showAllSessions: true })
    render(<CanvasPanel />)
    expect(screen.queryByRole('tablist')).toBeNull()
    const options = screen.getByRole('button', { name: 'Canvas options' })
    fireEvent.keyDown(options, { key: 'ArrowDown' })
    const menu = within(screen.getByRole('menu'))
    expect(menu.getAllByRole('menuitem')[0]).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(menu.getByRole('menuitem', { name: 'Assembly' })).toHaveFocus()
    expect(menu.queryByText('Private')).toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(options).toHaveFocus()
    fireEvent.click(options)
    fireEvent.click(screen.getByTestId('canvas-close-unpinned'))
    expect(useCanvasStore.getState().surfaces.map(s => s.id)).toEqual([housing.latest.boardId, secret.id])
    expect(screen.getByTestId('canvas-library-trigger')).toBeInTheDocument()
  })

  it('filters unread entries, restores focus from versions, and routes the floating window to its own session', async () => {
    const { list } = bindDirectory()
    useCanvasStore.setState({ mirroredSessionFile: '/sessions/popout.jsonl', mirroredWorkspaceRoot: '/mirror', surfaces: [] })
    render(<CanvasPanel isPopoutHost />)
    const dialog = openDirectory()
    await dialog.findAllByTestId('canvas-library-item')
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ sessionFile: '/sessions/popout.jsonl', workspaceRoot: '/mirror' }))
    expect(dialog.getByRole('searchbox')).toHaveFocus()
    fireEvent.click(dialog.getByTestId('canvas-library-updated'))
    expect(dialog.getAllByTestId('canvas-library-item')).toHaveLength(1)
    fireEvent.keyDown(dialog.getByRole('searchbox'), { key: 'ArrowDown' })
    expect(dialog.getByRole('button', { name: 'View Housing' })).toHaveFocus()
    fireEvent.click(dialog.getByRole('button', { name: 'Versions of Housing' }))
    await dialog.findAllByTestId('canvas-library-version')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(dialog.getByRole('button', { name: 'Versions of Housing' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('canvas-library-trigger')).toHaveFocus()
  })

  it('shows the actual selected version, compares two immutable copies and leaves unread updates untouched until following', async () => {
    const { open } = bindDirectory()
    render(<CanvasPanel />)
    const dialog = openDirectory()
    fireEvent.click(await dialog.findByRole('button', { name: 'Versions of Housing' }))
    fireEvent.click(await dialog.findByRole('button', { name: 'View Housing · v1' }))
    const history = await screen.findByTestId('canvas-history')
    expect(await within(history).findByText('Drawing Housing-1')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Housing' })).toHaveAttribute('aria-selected', 'true')
    expect(useCanvasStore.getState()).toMatchObject({
      activeSurfaceId: housing.latest.boardId, heldSurfaceId: housing.latest.boardId,
      unreadSurfaceIds: [housing.latest.boardId],
    })
    fireEvent.click(screen.getByTestId('canvas-history-versions'))
    fireEvent.click(await screen.findByRole('button', { name: 'Compare v1 and v3' }))
    const comparison = await screen.findByTestId('canvas-compare')
    expect(await within(comparison).findByText('Drawing Housing-1')).toBeInTheDocument()
    expect(await within(comparison).findByText('Drawing Housing-3')).toBeInTheDocument()
    expect(open.mock.calls.map(([r]) => [r.mode, r.boardId])).toEqual([
      ['view', 'Housing-1'], ['view', 'Housing-3'], ['view', 'Housing-1'],
    ])
    expect(useCanvasStore.getState().surfaces.map(b => b.id)).toEqual([housing.latest.boardId, assembly.latest.boardId])
    fireEvent.click(screen.getByTestId('canvas-history-exit'))
    expect(screen.getByTestId('canvas-history')).toContainElement(screen.getByText('Drawing Housing-1'))
    fireEvent.click(await screen.findByTestId('canvas-history-latest'))
    await waitFor(() => expect(screen.queryByTestId('canvas-history')).toBeNull())
    expect(useCanvasStore.getState()).toMatchObject({ activeSurfaceId: housing.latest.boardId, heldSurfaceId: null, unreadSurfaceIds: [] })
    expect(screen.getByRole('tab', { name: 'Housing' })).toHaveFocus()
  })

  it('does not steal focus when a new delivery preserves the current drawing', async () => {
    bindDirectory()
    render(<><input aria-label="Composer" /><CanvasPanel /></>)
    const composer = screen.getByRole('textbox', { name: 'Composer' })
    composer.focus()
    act(() => showCanvasPrevious(scope, board(housing, versions[2])))
    await screen.findByTestId('canvas-history-latest')
    expect(composer).toHaveFocus()
  })

  it('waits for an exact read-only projection before opening linked media on a retained board', async () => {
    const { open } = bindDirectory()
    const node = { id: 'image', type: 'image' as const, filePath: '/work/outline.png', x: 0, y: 0, w: 120, h: 100 }
    const original = { ...board(housing, versions[2]), payload: { nodes: [node], edges: [] } }
    let complete!: (result: CanvasLibraryOpenResult) => void
    open.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    showCanvasPrevious(scope, original)
    render(<CanvasPanel />)
    const history = within(screen.getByTestId('canvas-history'))
    expect(history.getByText('The external file for this version could not be verified')).toBeInTheDocument()
    expect(open).toHaveBeenCalledWith({ ...scope, mode: 'view', itemId: housing.itemId, boardId: original.id })
    await act(async () => complete({ ok: true, generation: 7, item: housing, readonly: true,
      surface: { ...original, payload: { nodes: [{ ...node, linkedState: 'changed' }], edges: [] } } }))
    expect(history.getByText('The external file has changed')).toBeInTheDocument()
    expect(history.queryByRole('img')).toBeNull()
    expect(original.payload.nodes[0]).not.toHaveProperty('linkedState')
  })

  it('revokes history deleted elsewhere, while ignoring other sessions and stale inventory events', async () => {
    let notify!: (event: CanvasEvent) => void
    vi.stubGlobal('piDesktop', { onCanvasEvent(callback: (event: CanvasEvent) => void) {
      notify = callback
      return () => {}
    } })
    const { list } = bindDirectory()
    useCanvasStore.setState({ surfaces: [], activeSurfaceId: null })
    showCanvasHistory(scope, housing, board(housing, versions[2]))
    render(<CanvasPanel />)
    await screen.findByTestId('canvas-history-latest')
    act(() => notify({ type: 'canvas-library-changed', generation: 18, sessionFile: '/other' }))
    expect(list).toHaveBeenCalledTimes(2)
    list.mockImplementation(async req => req.itemId ? listing([housing], versions.slice(0, 2), 8) : listing([housing], [], 8))
    act(() => notify({ type: 'canvas-library-changed', generation: 8, sessionFile: scope.sessionFile }))
    await waitFor(() => expect(screen.queryByTestId('canvas-history')).toBeNull())
    expect(screen.getByText('The canvas is empty')).toBeInTheDocument()
    const calls = list.mock.calls.length
    act(() => notify({ type: 'canvas-library-changed', generation: 7, sessionFile: scope.sessionFile }))
    expect(list).toHaveBeenCalledTimes(calls)
  })

  it('ignores a late historical read after switching sessions', async () => {
    const { open } = bindDirectory()
    let complete!: (result: CanvasLibraryOpenResult) => void
    open.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    render(<CanvasPanel />)
    const dialog = openDirectory()
    fireEvent.click(await dialog.findByRole('button', { name: 'Versions of Housing' }))
    fireEvent.click(await dialog.findByRole('button', { name: 'View Housing · v1' }))
    act(() => useUIStore.setState({ historySessionFile: '/sessions/new.jsonl' }))
    await act(async () => complete({ ok: true, generation: 7, item: housing, readonly: true, surface: board(housing, versions[2]) }))
    expect(useCanvasLibraryStore.getState()).toEqual({ history: null, directory: null, transferring: false })
    expect(screen.getByText('The canvas is empty')).toBeInTheDocument()
  })
})

describe('Archive, recovery and manual cleanup', () => {
  it('opens a closed and updated item only after Main publishes the matching physical board', async () => {
    const { list, open } = bindDirectory()
    list.mockResolvedValue(listing([{ ...housing, status: 'closed', hasUpdate: true }]))
    useCanvasStore.setState({ surfaces: [], activeSurfaceId: null, unreadSurfaceIds: [] })
    open.mockImplementationOnce(async request => {
      const target = canvasLibraryOpen.parse(request)
      const surface = board(housing)
      if (target.boardId !== surface.id || target.itemId !== housing.itemId) return { ok: false, error: 'not_found' }
      useCanvasStore.getState().applyHubPatch({ type: 'canvas-hub-patch', epoch: 'new-session', seq: 21,
        boardId: surface.id, patch: { focus: true }, surface, activePeerCount: 0 })
      return { ok: true, generation: 8, item: housing, readonly: false, surface }
    })
    render(<CanvasPanel />)
    const dialog = openDirectory()
    const updated = dialog.getByTestId('canvas-library-updated')
    await waitFor(() => expect(updated).toHaveTextContent('Updates1'))
    fireEvent.click(updated)
    expect(screen.queryByRole('tab')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: 'Reopen Housing' }))
    expect(await screen.findByRole('tab', { name: 'Housing' })).toHaveAttribute('aria-selected', 'true')
    expect(open).toHaveBeenCalledWith({ ...scope, mode: 'reopen', itemId: housing.itemId, boardId: housing.latest.boardId })
    expect(useCanvasStore.getState()).toMatchObject({ heldSurfaceId: housing.latest.boardId, unreadSurfaceIds: [] })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('never trashes the latest version from the history list and undoes only successfully moved versions', async () => {
    const { list } = bindDirectory()
    const targets = [{ itemId: housing.itemId, boardId: 'Housing-2' }, { itemId: housing.itemId, boardId: 'Housing-1' }]
    const change = vi.spyOn(canvasLibraryClient, 'change').mockImplementation(async request => {
      const { action } = canvasLibraryChange.parse(request)
      const moving = action === 'trash'
      const generation = moving ? 8 : 9
      list.mockImplementation(async req => req.itemId
        ? listing([housing], moving ? [versions[0], versions[2]] : versions, generation)
        : listing([housing, assembly], [], generation))
      return { ok: true, generation, changed: [targets[0]], failed: moving ? [{ ...targets[1], error: 'busy' }] : [] }
    })
    render(<CanvasPanel />)
    const dialog = openDirectory()
    fireEvent.click(await dialog.findByRole('button', { name: 'Versions of Housing' }))
    await dialog.findAllByTestId('canvas-library-version')
    expect(dialog.queryByRole('checkbox', { name: 'Select Housing · v3' })).toBeNull()
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Select older versions' }))
    fireEvent.click(dialog.getByTestId('canvas-library-move'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('being edited or saved')
    expect(change).toHaveBeenCalledWith({ ...scope, generation: 7, action: 'trash', targets })
    const undo = await dialog.findByRole('button', { name: 'Undo' })
    await waitFor(() => expect(undo).toBeEnabled())
    fireEvent.click(undo)
    await dialog.findByText('Restored 1 item to Session canvases')
    expect(change).toHaveBeenLastCalledWith({ ...scope, generation: 8, action: 'restore', targets: [targets[0]] })
    expect(dialog.getAllByTestId('canvas-library-version')).toHaveLength(3)
  })

  it('keeps pinned canvases out of batch close and reports a failed save without offering a false undo', async () => {
    const { list } = bindDirectory()
    list.mockResolvedValue(listing([housing, { ...assembly, pinned: true }]))
    const change = vi.spyOn(canvasLibraryClient, 'change').mockResolvedValue({
      ok: true, generation: 7, changed: [], failed: [{ itemId: housing.itemId, error: 'save_failed' }],
    })
    render(<CanvasPanel />)
    const dialog = openDirectory()
    await dialog.findAllByTestId('canvas-library-item')
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Select all' }))
    fireEvent.click(dialog.getByTestId('canvas-library-close-selected'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Check free space')
    expect(change).toHaveBeenCalledWith({ ...scope, generation: 7, action: 'close', targets: [{ itemId: housing.itemId }] })
    expect(dialog.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('previews exact item and version targets, cancels safely, and never counts a partially failed cleanup as complete', async () => {
    const { list } = bindDirectory()
    const discarded: CanvasLibraryItem = { ...housing, status: 'trash', deletedAt: 5,
      versionCount: 1, trashedBoardId: 'Housing-1', latest: versions[2], bytes: 1024 }
    const whole: CanvasLibraryItem = { ...assembly, status: 'trash', deletedAt: 6 }
    list.mockImplementation(async req => req.trash ? listing([discarded, whole]) : listing([housing]))
    const targets = [{ itemId: housing.itemId, boardId: 'Housing-1' }, { itemId: assembly.itemId }]
    let previews = 0
    const purge = vi.spyOn(canvasLibraryClient, 'cleanup').mockImplementation(async request => {
      const operation = canvasLibraryCleanup.parse(request)
      if (operation.action === 'preview') {
        return { ok: true, generation: 7, versionCount: 2, failed: [], bytes: 1536, token: 'ticket-' + ++previews }
      }
      list.mockImplementation(async req => req.trash ? listing([whole], [], 8) : listing([housing], [], 8))
      return { ok: true, generation: 8, versionCount: 2, bytes: 512, failed: [{ ...targets[1], error: 'cleanup_failed' }] }
    })
    render(<CanvasPanel />)
    const dialog = openDirectory()
    fireEvent.click(dialog.getByTestId('canvas-library-trash'))
    await dialog.findAllByTestId('canvas-library-item')
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Select all' }))
    fireEvent.click(dialog.getByTestId('canvas-library-cleanup'))
    const preview = await screen.findByRole('alertdialog')
    expect(preview).toHaveAccessibleDescription(/2 versions in total.+1.5 KiB/)
    expect(within(preview).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(within(preview).getByText('Housing · v1')).toBeInTheDocument()
    expect(purge).toHaveBeenCalledWith({ ...scope, generation: 7, action: 'preview', targets })
    fireEvent.keyDown(preview, { key: 'Escape' })
    expect(purge).toHaveBeenCalledTimes(1)
    expect(dialog.getByTestId('canvas-library-cleanup')).toHaveFocus()
    fireEvent.click(dialog.getByTestId('canvas-library-cleanup'))
    fireEvent.click(await screen.findByTestId('canvas-library-confirm'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Some files could not be removed')
    expect(purge).toHaveBeenLastCalledWith({ ...scope, generation: 7, action: 'confirm', token: 'ticket-2', targets })
    expect(dialog.getByRole('status')).toHaveTextContent('Freed 512 B')
    expect(dialog.queryByText(/Removed 2 versions/)).toBeNull()
    expect(dialog.getAllByTestId('canvas-library-item')).toHaveLength(1)
  })

  it('requires a fresh preview when the main process invalidates the inventory', async () => {
    const { list } = bindDirectory()
    list.mockImplementation(async req => req.trash ? listing([{ ...housing, status: 'trash' }]) : listing([]))
    const purge = vi.spyOn(canvasLibraryClient, 'cleanup')
      .mockResolvedValueOnce({ ok: true, generation: 7, versionCount: 3, failed: [], token: 'expired', bytes: 3072 })
      .mockResolvedValueOnce({ ok: false, error: 'stale' })
    render(<CanvasPanel />)
    const dialog = openDirectory()
    fireEvent.click(dialog.getByTestId('canvas-library-trash'))
    await dialog.findByTestId('canvas-library-item')
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Select all' }))
    fireEvent.click(dialog.getByTestId('canvas-library-cleanup'))
    fireEvent.click(await screen.findByTestId('canvas-library-confirm'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('canvas list changed')
    expect(dialog.queryByTestId('canvas-library-confirm')).toBeNull()
    expect(dialog.getByRole('checkbox', { name: 'Select Housing' })).not.toBeChecked()
    expect(purge).toHaveBeenCalledTimes(2)
  })

  it('reopens by stable item identity when another delivery arrived after closing', async () => {
    const next = { ...housing, latest: version(4), versionCount: 4 }
    const { open } = bindDirectory()
    open.mockResolvedValue({ ok: true, generation: 10, item: next, surface: board(next), readonly: false })
    useCanvasStore.setState({ surfaces: [board(next), board(assembly)] })
    expect(await reopenClosedCanvases([{ ...scope, itemId: housing.itemId, mode: 'reopen' }])).toBe(0)
    expect(useCanvasStore.getState().activeSurfaceId).toBe('Housing-4')
    open.mockResolvedValueOnce({ ok: false, error: 'unavailable' })
    expect(await reopenClosedCanvases([{ ...scope, itemId: housing.itemId, mode: 'reopen' }])).toBe(1)
  })

  it('rejects mixed-generation pages before exposing a batch selection', async () => {
    const list = vi.spyOn(canvasLibraryClient, 'list')
      .mockResolvedValueOnce({ ...listing([housing]), total: 2 })
      .mockResolvedValueOnce({ ...listing([assembly], [], 8), total: 2 })
    const { result } = renderHook(() => useCanvasListing(scope, 0, true))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    act(() => result.current.more())
    await waitFor(() => expect(result.current.error).toBe('stale'))
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 1 }))
    expect(result.current.data).toBeUndefined()
  })

  it.each(['zh', 'en', 'ja', 'ru'] as const)('provides the complete directory and read-only media vocabulary in %s', async lang => {
    await Promise.all([ensureLanguageLoaded('zh'), ensureLanguageLoaded(lang)])
    const getLibrary = (locale: string) => i18n.getResource(locale, 'canvas', 'library')
    const keys = (object: Record<string, unknown>, prefix = ''): string[] => Object.entries(object).flatMap(([key, value]) =>
      typeof value === 'string' ? [prefix + key] : keys(value as Record<string, unknown>, prefix + key + '.'))
    for (const key of keys(getLibrary('zh'))) {
      expect(i18n.getResource(lang, 'canvas', 'library.' + key), lang + ' ' + key).toMatch(/\S/)
    }
    expect(formatCanvasBytes(0)).toBe('0 B')
  })
})
