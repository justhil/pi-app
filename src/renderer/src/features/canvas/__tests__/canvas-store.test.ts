// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { ReviewSession, currentBoard } from '../review/review-session'
import { normalizeIncomingSurfaceToBoard as normalizeShared } from '@shared/canvas-board-engine'
import { useUIStore } from '@renderer/stores/ui-store'
import { useRightDockStore } from '@renderer/stores/right-dock-store'
import {
  canvasPersistStorage,
  handleCanvasToolCallEvent,
  normalizeIncomingSurfaceToBoard,
  promoteCanvasDraft,
  selectCanvasSession,
  selectHiddenSessionCount,
  selectVisibleSurfaces,
  useCanvasStore,
} from '../canvas-store'

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true }))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: (...args: unknown[]) => invokeMock(...args) },
}))

describe('AI Canvas store & tool call protocol', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue({ ok: true })
    useCanvasStore.setState({
      surfaces: [],
      activeSurfaceId: null,
      layoutMode: 'single',
      showAllSessions: false,
      protocolDrawerOpen: false,
    })
    useUIStore.setState({
      rightPanelCollapsed: true,
      activePanel: 'run',
      historySessionFile: '/sessions/s1.jsonl',
      browserChatExpand: false,
      canvasChatExpand: false,
    })
    useRightDockStore.setState({ bottomTabIds: [], topActive: 'run', bottomActive: null })
  })

  it('A: flushes linked views once, using the last pose and excluding changed or annotated siblings', () => {
    const source = 'a'.repeat(64), revision = 'b'.repeat(64), other = 'c'.repeat(64)
    const gestures = fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 1, max: 128 })), { maxLength: 20 })
    fc.assert(fc.property(gestures, edits => {
      const ref = { source, revision, view: 'pcb' }
      const scope = { boardId: 'review', sessionFile: 'local', workspaceRoot: null }
      const session = new ReviewSession(scope, ref)
      const ids = ['left', 'right', 'ink', 'revision', 'source', 'discarded']
      const nodes = ids.map(id => ({ id, type: 'review-view' as const, review: ref, reviewPose: { zoom: 1 } }))
      const store = useCanvasStore.getState()
      store.presentSurface({ id: scope.boardId, title: 'Sheet', kind: 'board', payload: { nodes } })
      const expected = ids.map(() => 1)
      for (const [i, zoom] of [...ids.map((_, i) => [i, i + 2]), ...edits]) {
        session.queuePose(ids[i], { zoom })
        if (i < 2) expected[i] = zoom
      }
      session.discardPose('discarded')
      store.updateSurface(scope.boardId, { upsertNodes: [
        { ...nodes[2], strokes: [{ id: 'ink', tool: 'pen', size: 2, color: 'ink', points: [[0, 0, 0.5]] }] },
        { ...nodes[3], review: { ...ref, revision: other } }, { ...nodes[4], review: { ...ref, source: other } },
      ] })
      const poses = () => currentBoard(scope.boardId)!.nodes.map(n => n.reviewPose?.zoom)
      const seen: (number | undefined)[][] = []
      const unsubscribe = useCanvasStore.subscribe(() => seen.push(poses()))
      try {
        session.flushPoses()
        session.flushPoses()
        expect(poses()).toEqual(expected)
        expect(seen).toEqual(expected.some(z => z !== 1) ? [expected] : [])
        expect(ids.every(id => !session.pendingPose(id))).toBe(true)
      } finally { unsubscribe() }
    }), { seed: 0x5702, numRuns: 80, examples: [[[]], [[[0, 1], [1, 1]]]] })
  })

  it('does not erase the next pen or rebuild old paths when a delayed confirmation arrives', () => {
    const store = useCanvasStore.getState()
    const first = store.presentSurface({ id: 'ink', title: 'ink', kind: 'board', payload: { nodes: [] } })
    const stroke = (id: string) => ({ id, tool: 'pen' as const, color: 'ink', size: 2, points: [[3, 4, 0.5], [20, 21, 0.5]] as [number, number, number][] })
    const stamp = (seq: number) => ({ epoch: 'one', instance: 1, seq, state: 'saving' as const })
    const base = { ...first, hub: stamp(1), payload: { nodes: [], strokes: [stroke('a')] } }
    store.applyHubState({ ...stamp(1), surfaces: [base], activeSurfaceId: 'ink' })
    const strokes = () => (useCanvasStore.getState().surfaces[0].payload as typeof base.payload).strokes
    const receive = (seq: number, ids: string[], opId: string) => store.applyHubPatch({
      type: 'canvas-hub-patch', epoch: 'one', seq, boardId: 'ink', activePeerCount: 2,
      patch: { opId, upsertStrokes: [stroke(ids.at(-1)!)] }, appendBase: seq === 4 ? 2 : 1,
      surface: { ...base, hub: stamp(seq), payload: { nodes: [], strokes: ids.map(stroke) } },
    })
    vi.stubGlobal('piDesktop', {})
    try {
      store.updateSurface('ink', { opId: 'b', upsertStrokes: [stroke('b')] })
      store.updateSurface('ink', { opId: 'c', upsertStrokes: [stroke('c')] })
      receive(2, ['a', 'b'], 'b')
      expect(strokes().map(s => s.id)).toEqual(['a', 'b', 'c'])
      expect(strokes()[0]).toBe(base.payload.strokes[0])
      receive(4, ['a', 'b', 'c'], 'c')
      receive(2, ['a', 'b'], 'b')
      expect(strokes().map(s => s.id)).toEqual(['a', 'b', 'c'])
      expect(strokes()[0]).toBe(base.payload.strokes[0])
      store.applyHubSave({ type: 'canvas-hub-save', ...stamp(2), boardId: 'ink', state: 'saved', filePath: 'stale' })
      expect(useCanvasStore.getState().surfaces[0].payload).not.toHaveProperty('filePath')
      store.applyHubSave({ type: 'canvas-hub-save', ...stamp(4), boardId: 'ink', state: 'saved', filePath: 'new' })
      expect(useCanvasStore.getState().surfaces[0].payload).toMatchObject({ filePath: 'new' })
    } finally { vi.unstubAllGlobals() }
  })

  it('resyncs missing bases without reimport and ignores stale changes after replacement', async () => {
    const store = useCanvasStore.getState()
    const board = store.presentSurface({ id: 'gap', kind: 'board', title: 'Gap', payload: { nodes: [] } })
    const revision = { epoch: 'one', instance: 1, seq: 1, state: 'saving' as const }
    const stroke = { id: 'peer', tool: 'pen' as const, color: 'ink', points: [[4, 8, 0.5] as [number, number, number]], size: 2 }
    const event = { ...revision, type: 'canvas-hub-ink' as const, boardId: board.id, baseSeq: 3, seq: 6,
      opId: 'remote', stroke, updatedAt: 10, activePeerCount: 2 }
    store.applyHubState({ ...revision, surfaces: [{ ...board, hub: revision }], activeSurfaceId: board.id })
    const current = { ...board, hub: { ...revision, seq: 6 }, payload: { nodes: [], strokes: [stroke] } }
    invokeMock.mockResolvedValueOnce({ ok: true, surfaces: [current] })
    store.applyHubInk(event)
    expect(invokeMock).toHaveBeenCalledWith('canvas.hub.hydrate', {})
    await vi.waitFor(() => expect(useCanvasStore.getState().surfaces[0].payload).toEqual(current.payload))
    store.applyHubInk(event)
    expect(invokeMock).toHaveBeenCalledTimes(1)
    const next = { ...board, hub: { ...revision, instance: 8, seq: 8 } }
    store.applyHubState({ ...next.hub, surfaces: [next], activeSurfaceId: board.id })
    store.applyHubInk(event)
    store.applyHubRemoved({ type: 'canvas-hub-removed', epoch: 'one', seq: 7, removedIds: [board.id], activeSurfaceId: null })
    expect(useCanvasStore.getState().surfaces).toEqual([next])
  })

  it('wet ink belongs to one live board instance and never outlives removal, replacement or the last peer', () => {
    const store = useCanvasStore.getState()
    const read = useCanvasStore.getState
    const transitions = ['close', 'clear', 'removed', 'absent', 'present', 'patch', 'inventory', 'popout', 'alone', 'presence', 'committed']
    fc.assert(fc.property(fc.uuid(), fc.integer({ min: 1, max: 10000 }), (strokeId, instance) => {
      for (const step of transitions) {
        useCanvasStore.setState({ surfaces: [], ephemeralStrokesByBoard: {}, activePeersByBoard: {} })
        const epoch = strokeId + step, seq = instance + 1
        const board = (id: string, n: number) => ({ id, kind: 'board' as const, title: id, source: 'user' as const,
          createdAt: 1, updatedAt: n, pinned: id === 'other', payload: { nodes: [] },
          hub: { epoch, seq: n, instance: n, state: 'saved' as const } })
        const first = board('drawing', instance), other = board('other', instance), next = board('drawing', seq)
        const activePeersByBoard = { drawing: 2, other: 2 }
        const inventory = { epoch, seq, activeSurfaceId: first.id, surfaces: [first, other], activePeersByBoard }
        const frame = { boardId: first.id, actorId: 'phone', strokeId, tool: 'pen' as const, at: 1,
          color: 'ink', size: 2, points: [[10, 8, 0.5] as [number, number, number]] }
        store.applyHubState({ ...inventory, seq: instance })
        store.applyHubEphemeral(frame)
        store.applyHubEphemeral({ ...frame, boardId: other.id })
        store.applyHubState({ ...inventory, seq: instance })
        expect(read().ephemeralStrokesByBoard.drawing[strokeId]).toEqual(frame)
        if (step === 'close') store.removeSurface(first.id)
        if (step === 'clear') store.clearNonPinned(null, 'visible')
        if (step === 'removed') store.applyHubRemoved({ type: 'canvas-hub-removed', epoch, seq, removedIds: [first.id], activeSurfaceId: other.id })
        if (step === 'absent') store.applyHubState({ ...inventory, surfaces: [other], activeSurfaceId: other.id, activePeersByBoard: { other: 2 } })
        if (step === 'present') store.presentSurface(next)
        if (step === 'patch') store.applyHubPatch({ type: 'canvas-hub-patch', epoch, seq, boardId: first.id, surface: next,
          patch: {}, activePeerCount: 2 })
        if (step === 'inventory') store.applyHubState({ ...inventory, surfaces: [next, other] })
        if (step === 'popout') store.applyPopoutSync({ type: 'canvas-popout-sync', source: 'main', activeSurfaceId: next.id,
          showAllSessions: false, surfaces: [next, other] })
        if (step === 'presence') {
          store.selectSurface(other.id)
          const surfaces = read().surfaces
          store.applyHubPresence({ drawing: 1, other: 2 })
          expect(read().activeSurfaceId).toBe(other.id)
          expect(read().surfaces).toBe(surfaces)
        }
        if (step === 'alone') store.applyHubState({ ...inventory, activePeersByBoard: { drawing: 1, other: 2 } })
        if (step === 'committed') store.applyHubState({ ...inventory, surfaces: [{ ...first,
          hub: { ...first.hub, seq }, payload: { nodes: [], strokes: [{ ...frame, id: strokeId }] } }, other] })
        if (!read().surfaces.some(item => item.id === first.id)) {
          expect(read().ephemeralStrokesByBoard.drawing, step).toBeUndefined()
          expect(read().activePeersByBoard.drawing, step).toBeUndefined()
          store.applyHubEphemeral(frame) // a delayed preview must not recreate a closed board's cache
          expect(read().ephemeralStrokesByBoard.drawing, step).toBeUndefined()
          store.presentSurface(next)
        }
        expect(read().ephemeralStrokesByBoard.drawing, step).toBeUndefined()
        expect(read().ephemeralStrokesByBoard.other[strokeId].boardId, step).toBe(other.id)
        store.applyHubEphemeral({ ...frame, boardId: other.id, ended: true })
        expect(read().ephemeralStrokesByBoard).toEqual({})
      }
    }), { seed: 0x5702, numRuns: 20 })
  })

  it('a late hydrate or confirmation cannot resurrect removed boards or hide later additions', () => {
    const store = useCanvasStore.getState()
    const first = store.presentSurface({ id: 'gone', title: 'gone', kind: 'board', payload: { nodes: [] } })
    const revision = { epoch: 'ordering', seq: 4, instance: 4, state: 'saved' as const }
    const old = { ...first, hub: revision }
    const delayed = { epoch: revision.epoch, seq: 4, surfaces: [old], activeSurfaceId: old.id }
    store.applyHubState(delayed)
    store.applyHubRemoved({ type: 'canvas-hub-removed', epoch: revision.epoch, seq: 6, removedIds: [old.id], activeSurfaceId: null })
    const patch = { type: 'canvas-hub-patch' as const, epoch: revision.epoch, seq: 4, surface: old,
      boardId: old.id, patch: {}, activePeerCount: 1 }
    store.applyHubPatch(patch)
    expect(useCanvasStore.getState().surfaces).toEqual([])
    const other = { ...old, id: 'new', hub: { ...revision, seq: 8, instance: 8 } }
    store.applyHubPatch({ ...patch, boardId: other.id, surface: other, seq: 8 })
    store.applyHubState(delayed)
    expect(useCanvasStore.getState().surfaces).toEqual([other])
    expect(useCanvasStore.getState().activeSurfaceId).toBe(other.id)
    store.applyHubState({ ...delayed, seq: 8, surfaces: [other], activeSurfaceId: other.id })
    store.applyHubPatch(patch)
    expect(useCanvasStore.getState().surfaces).toEqual([other])
  })

  it('shares legacy conversion without changing either media policy or explicit types', () => {
    for (const [filePath, desktop, shared] of [
      ['x.OGV?x=1', 'video', 'audio'], ['x.ico', 'image', 'audio'], ['x.oga', 'audio', 'audio'],
      ['x.weba', 'audio', 'audio'], ['x.mp4#t=1', 'audio', 'video'], ['x.PNG?a=1#b', 'image', 'image'],
    ]) {
      const item = { filePath }
      for (const [convert, inferred] of [[normalizeIncomingSurfaceToBoard, desktop], [normalizeShared, shared]] as const) {
        const [single] = convert('media', 'm', item, 'user').nodes
        const grid = convert('media', 'm', { items: [{ id: 'auto', filePath }, { id: 'fixed', filePath, mediaKind: 'video' }] }, 'user').nodes
        expect(single.type).toBe(inferred)
        expect(grid.map(n => n.type)).toEqual([inferred, 'video'])
        expect(grid.every(n => n.trustScope === 'user')).toBe(true)
      }
    }
  })

  it('dd1fde202: arbitrary pan and selection bursts never rewrite persisted content', () => {
    const store = useCanvasStore.getState()
    const id = 'viewport-only'
    const key = useCanvasStore.persist.getOptions().name
    const storage = canvasPersistStorage
    if (!key || !storage) throw new Error('Canvas persistence is unavailable')
    store.presentSurface({ id, kind: 'board', title: 'Sheet', payload: { nodes: [{ id: 'n', type: 'note' }] } })
    storage.flush()
    const original = localStorage.getItem(key)
    expect(original).toContain(id)
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    try {
      const pan = fc.integer({ min: -4096, max: 4096 })
      fc.assert(fc.property(fc.array(fc.tuple(pan, pan, fc.boolean()), { minLength: 1, maxLength: 32 }), actions => {
        for (const [panX, panY, select] of actions) {
          store.recordInteraction(id, { viewport: { panX, panY }, selectedNodeIds: select ? ['n'] : [] })
        }
        storage.flush()
        expect(localStorage.getItem(key)).toBe(original)
        expect(writes.mock.calls.filter(([name]) => name === key)).toHaveLength(0)
      }), { seed: 0x5702, numRuns: 40 })
      store.updateSurface(id, { title: 'Changed' })
      storage.flush()
      expect(writes.mock.calls.filter(([name]) => name === key)).toHaveLength(1)
      expect(localStorage.getItem(key)).toContain('Changed')
    } finally { writes.mockRestore() }
  })

  it('starts empty without placeholder demo surfaces', () => {
    const state = useCanvasStore.getState()
    expect(state.surfaces).toEqual([])
    expect(state.activeSurfaceId).toBeNull()
  })

  it('isolates workspace drafts and promotes only the board of a newly created session', () => {
    const store = useCanvasStore.getState()
    const draft = (workspace: string) => {
      useUIStore.setState({ currentWorkspace: workspace, historySessionFile: null, pendingNewSessionPlaceholder: true })
      const sessionFile = selectCanvasSession(useUIStore.getState())
      store.presentSurface({ id: workspace, title: workspace, kind: 'board', payload: { nodes: [] }, sessionFile })
      return sessionFile
    }
    const a = draft('/work/a')
    const b = draft('/work/b')
    expect(a).toMatch(/^draft:/)
    expect(b).not.toBe(a)
    const visible = (file: string | null) => selectVisibleSurfaces(useCanvasStore.getState().surfaces, file).map(s => s.id)
    store.restoreSessionActiveSurface('/old.jsonl')
    expect(visible('/old.jsonl')).toEqual([])
    expect(visible(a)).toEqual(['/work/a'])
    promoteCanvasDraft(b, '/new.jsonl', '/work/b')
    expect(visible('/new.jsonl')).toEqual(['/work/b'])
    expect(visible(b)).toEqual([])
    expect(visible(a)).toEqual(['/work/a'])
    expect(invokeMock).toHaveBeenCalledWith('canvas.hub.rebindSession', {
      fromSessionFile: b, toSessionFile: '/new.jsonl', workspaceRoot: '/work/b',
    })
  })

  it('keeps pinned local review boards out of other sessions, including show-all and legacy tool events', () => {
    const store = useCanvasStore.getState()
    const sessionFile = '/sessions/s1.jsonl'
    store.presentSurface({ id: 'private', kind: 'board', title: 'Local', sessionFile, pinned: true,
      payload: { nodes: [{ id: 'v', type: 'review-view', x: 0, y: 0, w: 500, h: 350 }] } })
    const { surfaces } = useCanvasStore.getState()
    expect(selectVisibleSurfaces(surfaces, sessionFile, true)).toHaveLength(1)
    expect(selectVisibleSurfaces(surfaces, '/other.jsonl', true)).toHaveLength(0)
    expect(selectHiddenSessionCount(surfaces, '/other.jsonl')).toBe(0)
    handleCanvasToolCallEvent({ type: 'canvas-tool-call', callId: 'read', sessionFile, tool: 'canvas_read', args: { allSessions: true } })
    expect(JSON.stringify(invokeMock.mock.calls.at(-1))).not.toContain('private')
    handleCanvasToolCallEvent({ type: 'canvas-tool-call', callId: 'close', sessionFile, tool: 'canvas_close', args: { id: 'private' } })
    expect(useCanvasStore.getState().surfaces).toHaveLength(1)
  })

  it('only clears visible boards when viewing all sessions; hidden reviews remain bound', () => {
    const store = useCanvasStore.getState()
    for (const sessionFile of ['a', 'b']) {
      store.presentSurface({ id: sessionFile, title: sessionFile, kind: 'board', sessionFile, payload: { nodes: [] } })
      store.presentSurface({ id: sessionFile + '-review', title: sessionFile, kind: 'board', sessionFile,
        payload: { nodes: [{ id: 'v', type: 'review-view', x: 0, y: 0, w: 500, h: 350 }] } })
    }
    expect(store.clearNonPinned('a', 'visible')).toBe(3)
    expect(useCanvasStore.getState().surfaces.map(s => s.id)).toEqual(['b-review'])
  })

  it('projects a new surface via canvas_present, focuses it, reveals Canvas stage, and replies via IPC', () => {
    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'cv-1',
      tool: 'canvas_present',
      sessionFile: '/sessions/s1.jsonl',
      args: {
        id: 'live-adb',
        title: 'Mi 15 ADB',
        kind: 'device-stream',
        pin: true,
        payload: {
          deviceName: 'Mi 15',
          serial: 'adb-01',
          platform: 'android',
          resolution: { width: 1200, height: 2670 },
          streamMode: 'adb-screencap',
          status: 'connected',
        },
      },
    })

    const state = useCanvasStore.getState()
    expect(state.activeSurfaceId).toBe('live-adb')
    const created = state.surfaces.find((s) => s.id === 'live-adb')
    expect(created).toMatchObject({
      title: 'Mi 15 ADB',
      kind: 'board',
      pinned: true,
      source: 'ai',
    })
    expect((created?.payload as { nodes: Array<{ type: string }> }).nodes[0]?.type).toBe('device-stream')
    expect(useUIStore.getState().rightPanelCollapsed).toBe(false)
    expect(invokeMock).toHaveBeenCalledWith(
      'canvas.toolResponse',
      expect.objectContaining({ callId: 'cv-1', isError: false }),
    )
  })

  it('prevents background sessions from stealing foreground Canvas focus and isolates surfaces per session', () => {
    useCanvasStore.getState().presentSurface({
      id: 'fg-doc',
      title: 'Foreground Doc',
      kind: 'markdown',
      sessionFile: '/sessions/s1.jsonl',
      payload: { markdown: '# Active' },
    })
    useUIStore.setState({ rightPanelCollapsed: true, historySessionFile: '/sessions/s1.jsonl' })

    // Background session s2 projects a surface with focus: true -> must NOT hijack foreground right dock or activeSurfaceId!
    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'cv-bg',
      tool: 'canvas_present',
      sessionFile: '/sessions/s2.jsonl',
      args: {
        id: 'bg-chart',
        title: 'Background Chart',
        kind: 'markdown',
        focus: true,
        payload: { markdown: '# Background' },
      },
    })

    const state = useCanvasStore.getState()
    expect(state.activeSurfaceId).toBe('fg-doc')
    expect(useUIStore.getState().rightPanelCollapsed).toBe(true)

    const visibleS1 = selectVisibleSurfaces(state.surfaces, '/sessions/s1.jsonl', false)
    expect(visibleS1.map((s) => s.id)).toEqual(['fg-doc'])
    expect(selectHiddenSessionCount(state.surfaces, '/sessions/s1.jsonl')).toBe(1)

    // Pinned surfaces stay visible across sessions.
    useCanvasStore.getState().togglePinSurface('bg-chart')
    expect(selectVisibleSurfaces(useCanvasStore.getState().surfaces, '/sessions/s1.jsonl', false).map((s) => s.id)).toEqual([
      'fg-doc',
      'bg-chart',
    ])
  })

  it('supports deep payloadPatch, marker upsert/clear, and ADB live frame updates', () => {
    useCanvasStore.getState().presentSurface({
      id: 'stats-1',
      title: 'Stats',
      kind: 'ui-block',
      sessionFile: '/sessions/s1.jsonl',
      payload: {
        component: 'stat-grid',
        props: { title: 'Metrics', items: [{ label: 'QPS', value: '120' }] },
      },
    })

    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'cv-deep',
      tool: 'canvas_update',
      sessionFile: '/sessions/s1.jsonl',
      args: {
        id: 'stats-1',
        mergeMode: 'deep',
        payloadPatch: { props: { title: 'Updated Metrics' } },
      },
    })

    const statsBoard = useCanvasStore.getState().surfaces.find((s) => s.id === 'stats-1')?.payload as {
      nodes: Array<{ uiBlockPayload?: { props: { title: string; items: unknown[] } } }>
    }
    expect(statsBoard.nodes[0]?.uiBlockPayload?.props.title).toBe('Updated Metrics')
    expect(statsBoard.nodes[0]?.uiBlockPayload?.props.items).toHaveLength(1)

    useCanvasStore.getState().presentSurface({
      id: 'dev-1',
      title: 'Pixel',
      kind: 'device-stream',
      pinned: true,
      payload: {
        deviceName: 'Pixel',
        serial: 'pixel-9',
        platform: 'android',
        resolution: { width: 1080, height: 2400 },
        streamMode: 'adb-screencap',
        status: 'connecting',
        markers: [{ id: 'm1', kind: 'tap', x: 0.2, y: 0.3 }],
      },
    })

    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'cv-markers',
      tool: 'canvas_update',
      sessionFile: '/sessions/s1.jsonl',
      args: {
        id: 'dev-1',
        appendMarkers: [
          { id: 'm1', kind: 'tap', x: 0.5, y: 0.6, label: 'Moved' },
          { id: 'm2', kind: 'box', x: 0.1, y: 0.1, w: 0.4, h: 0.2 },
        ],
      },
    })

    const devBoardAfterMarkers = useCanvasStore.getState().surfaces.find((s) => s.id === 'dev-1')?.payload as {
      nodes: Array<{
        devicePayload?: {
          markers?: { id: string; x: number; label?: string }[]
          frameDataUrl?: string
          fps?: number
          status?: string
        }
      }>
    }
    const devAfterMarkers = devBoardAfterMarkers.nodes[0]?.devicePayload
    expect(devAfterMarkers?.markers).toHaveLength(2)
    expect(devAfterMarkers?.markers?.find((m) => m.id === 'm1')).toMatchObject({ x: 0.5, label: 'Moved' })

    useCanvasStore.getState().applyAdbFrame({
      type: 'canvas-adb-frame',
      serial: 'pixel-9',
      frameDataUrl: 'data:image/png;base64,AAAA',
      width: 1080,
      height: 2400,
      fps: 3.2,
      at: Date.now(),
    })

    const devBoardAfterFrame = useCanvasStore.getState().surfaces.find((s) => s.id === 'dev-1')?.payload as {
      nodes: Array<{
        devicePayload?: {
          frameDataUrl?: string
          fps?: number
          status?: string
        }
      }>
    }
    const devAfterFrame = devBoardAfterFrame.nodes[0]?.devicePayload
    expect(devAfterFrame?.frameDataUrl).toBe('data:image/png;base64,AAAA')
    expect(devAfterFrame?.fps).toBe(3.2)
    expect(devAfterFrame?.status).toBe('connected')
  })

  it('captures a compressed screenshot when canvas_read specifies includeScreenshot:true', async () => {
    useCanvasStore.getState().presentSurface({
      id: 'proto-1',
      title: 'Proto',
      kind: 'html',
      sessionFile: '/sessions/s1.jsonl',
      payload: { html: '<p>Hi</p>' },
    })

    const host = document.createElement('div')
    host.setAttribute('data-canvas-surface-id', 'proto-1')
    host.getBoundingClientRect = () =>
      ({ left: 100, top: 50, width: 420, height: 600, right: 520, bottom: 650, x: 100, y: 50, toJSON: () => ({}) }) as DOMRect
    document.body.appendChild(host)

    invokeMock.mockImplementation(async (channel: unknown) => {
      if (channel === 'canvas.captureSurface') {
        return { ok: true, data: 'ZmFrZS1qcGVn', mimeType: 'image/jpeg' }
      }
      return { ok: true }
    })

    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'cv-shot',
      tool: 'canvas_read',
      sessionFile: '/sessions/s1.jsonl',
      args: { id: 'proto-1', includeScreenshot: true },
    })

    await vi.waitFor(() => {
      const reply = invokeMock.mock.calls.find(
        (c) => c[0] === 'canvas.toolResponse' && (c[1] as { callId: string }).callId === 'cv-shot',
      )
      expect(reply).toBeDefined()
      const content = (reply?.[1] as { content: { type: string; data?: string }[] }).content
      expect(content).toHaveLength(2)
      expect(content[1]).toEqual({ type: 'image', data: 'ZmFrZS1qcGVn', mimeType: 'image/jpeg' })
    })

    host.remove()
  })

  it('removes only current-session non-pinned surfaces on canvas_close(all:true)', () => {
    useCanvasStore.getState().presentSurface({
      id: 'pinned-1',
      title: 'Pinned View',
      kind: 'markdown',
      pinned: true,
      sessionFile: '/sessions/s1.jsonl',
      payload: { markdown: 'keep' },
    })
    useCanvasStore.getState().presentSurface({
      id: 'temp-s1',
      title: 'Temp S1',
      kind: 'markdown',
      pinned: false,
      sessionFile: '/sessions/s1.jsonl',
      payload: { markdown: 'drop' },
    })
    useCanvasStore.getState().presentSurface({
      id: 'temp-s2',
      title: 'Temp S2',
      kind: 'markdown',
      pinned: false,
      sessionFile: '/sessions/s2.jsonl',
      payload: { markdown: 'keep other session' },
    })

    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'cv-4',
      tool: 'canvas_close',
      sessionFile: '/sessions/s1.jsonl',
      args: { all: true },
    })
    const remainingIds = useCanvasStore.getState().surfaces.map((s) => s.id)
    expect(remainingIds).toEqual(['pinned-1', 'temp-s2'])
  })
})
