// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import fc from 'fast-check'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@renderer/lib/i18n'
import { useUIStore } from '@renderer/stores/ui-store'
import type { CanvasBoardPayload, CanvasSurface } from '@shared/canvas-types'
import {
  applyBoardPatch,
  computeBoardSpatialReport,
  computeEdgeGeometry,
  normalizeBoardPayload,
} from '../board-layout'
import { handleCanvasToolCallEvent, useCanvasStore } from '../canvas-store'
import { SpatialBoardSurface } from '../surfaces/spatial-board-surface'
import { MediaSurface } from '../surfaces/media-surface'
import { CanvasPanel } from '../canvas-panel'

const invokeMock = vi.fn()
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: {
    invoke: (...args: unknown[]) => invokeMock(...args),
  },
}))

describe('AI Canvas spatial board & zero-copy media playback', () => {
  // The assertions use the Chinese copy; pin the UI language so the test does not depend on the host locale.
  beforeAll(async () => {
    await i18n.changeLanguage('zh')
  })

  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation(async (channel: string, req?: Record<string, unknown>) => {
      if (channel === 'canvas.media.register') {
        const fp = String(req?.filePath ?? '')
        const ext = fp.toLowerCase()
        const mediaKind = ext.endsWith('.mp4') ? 'video' : ext.endsWith('.png') ? 'image' : 'audio'
        return {
          ok: true,
          token: 'abc123def456abc123def456',
          url: `pi-canvas-media://asset/abc123def456abc123def456?v=1`,
          absPath: fp,
          fileName: fp.split(/[\\/]/).pop() || 'file',
          mediaKind,
          mimeType: mediaKind === 'video' ? 'video/mp4' : mediaKind === 'image' ? 'image/png' : 'audio/mpeg',
          size: 4096,
          mtimeMs: 1,
        }
      }
      return { ok: true }
    })
    useCanvasStore.setState({
      surfaces: [],
      activeSurfaceId: null,
      layoutMode: 'single',
      showAllSessions: false,
      protocolDrawerOpen: false,
    })
  })

  it('auto-layouts storyboard nodes cleanly, expands groups, resolves relative placement, and detects overlaps', () => {
    const normalized = normalizeBoardPayload({
      layout: 'storyboard',
      nodes: [
        { id: 'grp-1', type: 'group', title: '第一幕 · 开场' },
        { id: 'img-1', type: 'image', groupId: 'grp-1', title: '开场分镜', filePath: 'D:/assets/s1.png' },
        { id: 'aud-1', type: 'audio', groupId: 'grp-1', title: '开场旁白', filePath: 'D:/assets/s1.mp3' },
      ],
      edges: [{ id: 'e1', from: 'img-1', to: 'aud-1', label: '配音对应' }],
    })

    const initialReport = computeBoardSpatialReport(normalized)
    expect(initialReport.overlaps).toHaveLength(0)
    // Auto-sized group wraps its children tightly rather than inflating to 420px default height
    const grp = normalized.nodes.find((n) => n.id === 'grp-1')!
    const img1 = normalized.nodes.find((n) => n.id === 'img-1')!
    const aud1 = normalized.nodes.find((n) => n.id === 'aud-1')!
    expect(grp.w).toBeLessThan(500)
    expect(grp.y! + grp.h!).toBe(aud1.y! + aud1.h! + 24)
    expect(img1.x).toBeGreaterThan(grp.x!)
    expect(initialReport.relations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('img-1 inside grp-1'),
        expect.stringContaining('aud-1 inside grp-1'),
        expect.stringContaining('img-1 above aud-1'),
      ]),
    )

    // Relative placement puts a new note directly to the right of `img-1` with zero overlap
    const patched = applyBoardPatch(normalized, {
      upsertNodes: [
        {
          id: 'note-1',
          type: 'note',
          title: '台词文稿',
          markdown: '夜幕降临，城市灯火渐明。',
          place: { relativeTo: 'img-1', side: 'right', gap: 28 },
        },
      ],
      upsertEdges: [{ id: 'e2', from: 'img-1', to: 'note-1', label: '台词' }],
    })
    const afterPlace = computeBoardSpatialReport(patched)
    expect(afterPlace.overlaps).toHaveLength(0)
    expect(afterPlace.relations).toEqual(
      expect.arrayContaining([expect.stringContaining('img-1 left-of note-1 (gap 28px)')]),
    )

    // Edge geometry computes a valid cubic Bezier path
    const imgNode = patched.nodes.find((n) => n.id === 'img-1')!
    const noteNode = patched.nodes.find((n) => n.id === 'note-1')!
    const geom = computeEdgeGeometry(imgNode, noteNode)
    expect(geom.path).toMatch(/^M .+ C .+/)

    // Deliberate overlap is flagged and eliminated by `autoLayout: 'grid'`
    const overlapped = applyBoardPatch(patched, {
      upsertNodes: [{ id: 'note-1', type: 'note', x: imgNode.x, y: imgNode.y }],
    })
    expect(computeBoardSpatialReport(overlapped).overlaps.length).toBeGreaterThan(0)

    const tidied = applyBoardPatch(overlapped, { autoLayout: 'grid' })
    expect(computeBoardSpatialReport(tidied).overlaps).toHaveLength(0)
  })

  it('exposes full spatial coordinates, overlaps, relations & live media meta through canvas_present / canvas_update / canvas_read', () => {
    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'c-present',
      tool: 'canvas_present',
      args: {
        id: 'ai-storyboard',
        title: 'AI 分镜板',
        kind: 'board',
        payload: {
          layout: 'row',
          nodes: [
            { id: 'v1', type: 'video', title: '镜一视频', filePath: 'D:/out/scene1.mp4' },
            { id: 'a1', type: 'audio', title: '镜一配音', filePath: 'D:/out/voice1.mp3' },
          ],
          edges: [{ id: 'e1', from: 'v1', to: 'a1', label: '音画同步' }],
        },
      },
    })

    // Simulate renderer reporting live media playback metadata
    useCanvasStore.getState().recordInteraction('ai-storyboard', {
      nodeRuntimeMeta: {
        a1: { status: 'ready', durationSec: 12.4, currentTimeSec: 4.5, playing: true },
        v1: { status: 'ready', durationSec: 8.0, naturalWidth: 1920, naturalHeight: 1080 },
      },
      selectedNodeIds: ['a1'],
      activePlayingNodeId: 'a1',
    })

    handleCanvasToolCallEvent({
      type: 'canvas-tool-call',
      callId: 'c-read',
      tool: 'canvas_read',
      args: { id: 'ai-storyboard' },
    })

    const readCall = invokeMock.mock.calls.find(
      (call) => call[0] === 'canvas.toolResponse' && (call[1] as { callId?: string }).callId === 'c-read',
    )
    expect(readCall).toBeDefined()
    const parsed = JSON.parse(((readCall?.[1] as { content: Array<{ text: string }> }).content[0]).text)
    const spatial = parsed.surfaces[0].spatial
    expect(spatial.nodeCount).toBe(2)
    expect(spatial.edgeCount).toBe(1)
    expect(spatial.overlaps).toEqual([])
    expect(spatial.activePlayingNodeId).toBe('a1')
    expect(spatial.selectedNodeIds).toEqual(['a1'])
    expect(spatial.relations).toEqual(expect.arrayContaining([expect.stringContaining('v1 left-of a1')]))
    const audioReport = spatial.nodes.find((n: { id: string }) => n.id === 'a1')
    expect(audioReport.runtime.durationSec).toBe(12.4)
    expect(audioReport.filePath).toBe('D:/out/voice1.mp3')
  })

  it('renders SpatialBoardSurface with native audio/video/image/note nodes and quotes spatial context to Composer', async () => {
    const boardPayload: CanvasBoardPayload = normalizeBoardPayload({
      layout: 'row',
      nodes: [
        { id: 'aud-1', type: 'audio', title: '开场语音', filePath: 'D:/audio/intro.mp3' },
        { id: 'vid-1', type: 'video', title: '演示视频', filePath: 'D:/video/demo.mp4' },
        { id: 'note-1', type: 'note', title: '脚本说明', markdown: '**开场白**：欢迎体验空间画板。' },
      ],
      edges: [{ id: 'e-1', from: 'aud-1', to: 'vid-1', label: '配音' }],
    })
    const surface: CanvasSurface = {
      id: 'board-ui-test',
      title: '多模态评审板',
      kind: 'board',
      payload: boardPayload,
      source: 'ai',
      createdAt: 1,
      updatedAt: 1,
    }
    useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: surface.id })

    const quoted: unknown[] = []
    const onQuote = (e: Event) => quoted.push((e as CustomEvent).detail)
    window.addEventListener('pi-desktop:composer-attach-files', onQuote)

    const { container } = render(<SpatialBoardSurface surface={surface} />)
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        'canvas.media.register',
        expect.objectContaining({ filePath: 'D:/audio/intro.mp3' }),
      )
    })

    expect(screen.getByText('开场语音')).toBeInTheDocument()
    expect(screen.getByText('演示视频')).toBeInTheDocument()
    expect(screen.getByText('脚本说明')).toBeInTheDocument()
    expect(container.querySelector('audio')?.getAttribute('src')).toContain('pi-canvas-media://asset/')
    expect(container.querySelector('video')?.getAttribute('src')).toContain('pi-canvas-media://asset/')
    expect(container.querySelector('svg path')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /引用画板/ }))
    expect(quoted).toHaveLength(1)
    const detail = quoted[0] as { text: string; files: Array<{ path: string }> }
    expect(detail.text).toContain('[空间画板 · 多模态评审板')
    expect(detail.text).toContain('aud-1 left-of vid-1')
    expect(detail.files.map((f) => f.path)).toContain('D:/audio/intro.mp3')
    window.removeEventListener('pi-desktop:composer-attach-files', onQuote)
  })

  it('renders dedicated MediaSurface for single audio with cue markers', async () => {
    const surface: CanvasSurface = {
      id: 'media-1',
      title: '会议纪要语音',
      kind: 'media',
      payload: {
        mode: 'single',
        mediaKind: 'audio',
        filePath: 'D:/audio/meeting.mp3',
        markers: [{ id: 'm1', timeSec: 42, label: '核心结论' }],
      },
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    }
    useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: surface.id })

    const { container } = render(<MediaSurface surface={surface} />)
    await waitFor(() => {
      expect(container.querySelector('audio')?.getAttribute('src')).toContain('pi-canvas-media://asset/')
    })
    expect(screen.getByText('0:42')).toBeInTheDocument()
    expect(screen.getByText('核心结论')).toBeInTheDocument()
  })

  it('mounts MediaSurface & SpatialBoardSurface through live CanvasPanel store without React #185 update loops and supports image lightbox zoom', async () => {
    useCanvasStore.getState().presentSurface({
      id: 'live-media-loop-guard',
      title: '音频测试',
      kind: 'media',
      source: 'ai',
      payload: {
        mode: 'single',
        mediaKind: 'audio',
        filePath: 'D:/audio/test.wav',
      },
      focus: true,
    })

    const { rerender } = render(<CanvasPanel />)
    await waitFor(() => {
      expect(screen.getByLabelText('播放音频')).toBeInTheDocument()
    })

    // Switch to a SpatialBoardSurface with an image and click the zoom button -> opens self-contained lightbox dialog
    useCanvasStore.getState().presentSurface({
      id: 'live-board-zoom-guard',
      title: '缩放测试板',
      kind: 'board',
      source: 'ai',
      payload: {
        layout: 'row',
        nodes: [
          { id: 'img-z', type: 'image', title: '测试图', filePath: 'D:/images/demo.png' },
          { id: 'aud-z', type: 'audio', title: '测试音', filePath: 'D:/audio/demo.wav' },
        ],
      },
      focus: true,
    })
    rerender(<CanvasPanel />)
    await waitFor(() => {
      expect(screen.getByLabelText('放大查看图片')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByLabelText('放大查看图片'))
    expect(screen.getByRole('dialog', { name: '测试图' })).toBeInTheDocument()
    // Clicking the dark backdrop around the image closes cleanly
    const backdrop = document.querySelector('[data-board-lightbox-backdrop]') as HTMLElement
    expect(backdrop).not.toBeNull()
    fireEvent.click(backdrop)
    expect(screen.queryByRole('dialog')).toBeNull()

    // Re-open and close via the explicit visible 关闭 button
    fireEvent.click(screen.getByLabelText('放大查看图片'))
    expect(screen.getByRole('dialog', { name: '测试图' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭放大预览' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('supports double-clicking a note card to edit its markdown inline and double-clicking title to rename', () => {
    const boardPayload = normalizeBoardPayload({
      layout: 'free',
      nodes: [
        {
          id: 'note-edit',
          type: 'note',
          x: 40,
          y: 40,
          w: 280,
          h: 160,
          title: '便签',
          markdown: '双击或交给 AI 更新此卡片说明。',
        },
      ],
    })
    const surface: CanvasSurface = {
      id: 'board-note-edit',
      title: '便签编辑板',
      kind: 'board',
      payload: boardPayload,
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    }
    useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: surface.id })
    const { container } = render(<SpatialBoardSurface surface={surface} />)

    // Double-click note body -> textarea appears, Ctrl+Enter saves updated markdown
    const body = container.querySelector('[data-board-note-body="note-edit"]') as HTMLElement
    expect(body).not.toBeNull()
    fireEvent.doubleClick(body)
    const textarea = container.querySelector('[data-board-note-editor="note-edit"]') as HTMLTextAreaElement
    expect(textarea).not.toBeNull()
    fireEvent.change(textarea, { target: { value: '已更新的**便签正文**' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    const updated = (useCanvasStore.getState().surfaces[0].payload as CanvasBoardPayload).nodes[0]
    expect(updated.markdown).toBe('已更新的**便签正文**')

    // Double-click title -> input appears, Enter renames node
    fireEvent.doubleClick(screen.getByTitle('双击重命名'))
    const titleInput = container.querySelector('[data-board-title-input="note-edit"]') as HTMLInputElement
    expect(titleInput).not.toBeNull()
    fireEvent.change(titleInput, { target: { value: '需求备忘' } })
    fireEvent.keyDown(titleInput, { key: 'Enter' })

    const renamed = (useCanvasStore.getState().surfaces[0].payload as CanvasBoardPayload).nodes[0]
    expect(renamed.title).toBe('需求备忘')
  })

  it('pans the board via Ctrl+Left, middle-click, and Space+Left even when starting directly over a card element, while enforcing a 4px drag deadzone', async () => {
    const dispatchPointer = (
      target: Element,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      init: { button?: number; ctrlKey?: boolean; shiftKey?: boolean; clientX?: number; clientY?: number },
    ) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: init.button ?? 0,
        ctrlKey: init.ctrlKey ?? false,
        shiftKey: init.shiftKey ?? false,
        clientX: init.clientX ?? 0,
        clientY: init.clientY ?? 0,
      })
      Object.defineProperty(ev, 'pointerId', { value: 1 })
      fireEvent(target, ev)
    }

    const boardPayload = normalizeBoardPayload({
      layout: 'free',
      nodes: [
        { id: 'n1', type: 'note', x: 60, y: 60, w: 280, h: 160, title: '说明卡', markdown: 'Hello canvas' },
        { id: 'd1', type: 'diagram', x: 380, y: 60, w: 320, h: 200, title: '架构图', diagramFormat: 'svg', code: '<svg><rect width="20" height="20"/></svg>' },
      ],
    })
    const surface: CanvasSurface = {
      id: 'pan-over-elements',
      title: '手势测试板',
      kind: 'board',
      payload: boardPayload,
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    }
    useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: surface.id })
    const { container } = render(<SpatialBoardSurface surface={surface} />)
    const stage = container.querySelector('[data-board-stage]') as HTMLElement
    const world = container.querySelector('[data-board-world]') as HTMLElement
    const noteCard = container.querySelector('[data-board-node-id="n1"]') as HTMLElement
    const diagramCard = container.querySelector('[data-board-node-id="d1"]') as HTMLElement
    expect(stage).not.toBeNull()
    expect(noteCard).not.toBeNull()
    expect(diagramCard.querySelector('svg rect')).not.toBeNull()

    const readPan = () => {
      const m = /translate3d\((-?\d+)px,\s*(-?\d+)px/.exec(world.style.transform)
      return m ? { x: Number(m[1]), y: Number(m[2]) } : null
    }
    const initial = readPan()!
    expect(initial).not.toBeNull()

    // Drop the final movement and release into one frame. React sees the original pan;
    // the last imperative paint must not strand the cards on the intermediate frame.
    await fc.assert(fc.asyncProperty(fc.integer({ min: -110, max: 110 }).filter(n => n !== 0), async dx => {
      dispatchPointer(noteCard, 'pointerdown', { button: 1, clientX: 120, clientY: 100 })
      dispatchPointer(stage, 'pointermove', { clientX: 120 + dx, clientY: 100 - dx })
      await new Promise(requestAnimationFrame)
      const intermediate = readPan()
      dispatchPointer(stage, 'pointermove', { clientX: 120, clientY: 100 })
      dispatchPointer(stage, 'pointerup', { button: 1, clientX: 120, clientY: 100 })
      expect(intermediate).toEqual({ x: initial.x + dx, y: initial.y - dx })
      expect(readPan()).toEqual(initial)
    }), { seed: 0x5702, numRuns: 16, examples: [[-79], [-1], [1], [43]] })

    // 1. Ctrl + Left-click drag directly on top of the note card MUST pan the board, NOT move the card
    dispatchPointer(noteCard, 'pointerdown', { button: 0, ctrlKey: true, clientX: 100, clientY: 100 })
    dispatchPointer(stage, 'pointermove', { clientX: 180, clientY: 150 })
    dispatchPointer(stage, 'pointerup', {})
    const afterCtrlPan = readPan()!
    expect(afterCtrlPan.x).toBe(initial.x + 80)
    expect(afterCtrlPan.y).toBe(initial.y + 50)
    expect((useCanvasStore.getState().surfaces[0].payload as CanvasBoardPayload).nodes[0].x).toBe(60)

    // 2. Middle-click drag directly on top of the note body MUST also pan the board
    const noteBody = noteCard.querySelector('[data-canvas-scrollable="true"]') as HTMLElement
    dispatchPointer(noteBody, 'pointerdown', { button: 1, clientX: 200, clientY: 200 })
    dispatchPointer(stage, 'pointermove', { clientX: 160, clientY: 240 })
    dispatchPointer(stage, 'pointerup', {})
    const afterMidPan = readPan()!
    expect(afterMidPan.x).toBe(afterCtrlPan.x - 40)
    expect(afterMidPan.y).toBe(afterCtrlPan.y + 40)

    // 3. Space + Left-click drag over card pans the board
    fireEvent.keyDown(window, { code: 'Space' })
    dispatchPointer(noteCard, 'pointerdown', { button: 0, clientX: 150, clientY: 150 })
    dispatchPointer(stage, 'pointermove', { clientX: 190, clientY: 120 })
    dispatchPointer(stage, 'pointerup', {})
    fireEvent.keyUp(window, { code: 'Space' })
    const afterSpacePan = readPan()!
    expect(afterSpacePan.x).toBe(afterMidPan.x + 40)
    expect(afterSpacePan.y).toBe(afterMidPan.y - 30)

    // 4. Micro-jitter click (< 4px) on title bar does NOT move the node
    const titleBar = noteCard.querySelector('[data-board-node-titlebar="n1"]') as HTMLElement
    dispatchPointer(titleBar, 'pointerdown', { button: 0, clientX: 100, clientY: 100 })
    dispatchPointer(stage, 'pointermove', { clientX: 102, clientY: 101 })
    dispatchPointer(stage, 'pointerup', {})
    expect((useCanvasStore.getState().surfaces[0].payload as CanvasBoardPayload).nodes[0].x).toBe(60)

    // 5. Real drag (>= 4px) on title bar DOES move the node cleanly
    dispatchPointer(titleBar, 'pointerdown', { button: 0, clientX: 100, clientY: 100 })
    dispatchPointer(stage, 'pointermove', { clientX: 160, clientY: 140 })
    dispatchPointer(stage, 'pointerup', {})
    const movedNode = (useCanvasStore.getState().surfaces[0].payload as CanvasBoardPayload).nodes.find((n) => n.id === 'n1')!
    expect(movedNode.x).toBeGreaterThan(60)
    expect(movedNode.y).toBeGreaterThan(60)
  })

  it('consolidates multi-item media boards and image galleries into unified spatial board surfaces automatically', () => {
    const mediaBoard = useCanvasStore.getState().presentSurface({
      id: 'legacy-media-board',
      title: '多音频素材',
      kind: 'media',
      payload: {
        mode: 'board',
        items: [
          { id: 'a1', mediaKind: 'audio', filePath: 'D:/a.mp3', title: 'A' },
          { id: 'a2', mediaKind: 'video', filePath: 'D:/b.mp4', title: 'B' },
        ],
      },
    })
    expect(mediaBoard.kind).toBe('board')
    expect((mediaBoard.payload as CanvasBoardPayload).nodes).toHaveLength(2)

    const gallery = useCanvasStore.getState().presentSurface({
      id: 'legacy-gallery',
      title: '设计稿对比',
      kind: 'image',
      payload: {
        mode: 'gallery',
        images: [
          { id: 'i1', filePath: 'D:/1.png', label: 'V1' },
          { id: 'i2', filePath: 'D:/2.png', label: 'V2' },
        ],
      },
    })
    expect(gallery.kind).toBe('board')
    expect((gallery.payload as CanvasBoardPayload).nodes).toHaveLength(2)
  })

  it('presents html & device-stream as spacious centered cards on the free board first, and expands/collapses cleanly while preserving card-attached strokes', () => {
    const htmlBoard = useCanvasStore.getState().presentSurface({
      id: 'proto-card',
      title: '登录原型',
      kind: 'html',
      payload: {
        mode: 'html',
        html: '<div id="hello">Hello Prototype</div>',
      },
    })
    expect(htmlBoard.kind).toBe('board')
    const bp = htmlBoard.payload as CanvasBoardPayload
    expect(bp.expandedNodeId).toBeNull()
    expect(bp.nodes).toHaveLength(1)
    expect(bp.nodes[0].type).toBe('html')
    expect(bp.nodes[0].w).toBeGreaterThanOrEqual(800)

    const { container, rerender } = render(<SpatialBoardSurface surface={htmlBoard} />)
    // Starts on free board with interactive shield protecting drag/pan
    expect(container.querySelector('[data-card-interactive-shield="primary"]')).not.toBeNull()
    expect(container.querySelector('[data-expanded-card-stage]')).toBeNull()

    // Click Expand `[⤢]` -> fills stage
    fireEvent.click(screen.getByRole('button', { name: '展开 登录原型' }))
    const afterExpand = useCanvasStore.getState().surfaces.find((s) => s.id === 'proto-card')!
    expect((afterExpand.payload as CanvasBoardPayload).expandedNodeId).toBe('primary')

    rerender(<SpatialBoardSurface surface={afterExpand} />)
    expect(container.querySelector('[data-expanded-card-stage="primary"]')).not.toBeNull()

    // Click `返回画板` -> collapses back to free board
    fireEvent.click(screen.getByRole('button', { name: '返回画板' }))
    const afterCollapse = useCanvasStore.getState().surfaces.find((s) => s.id === 'proto-card')!
    expect((afterCollapse.payload as CanvasBoardPayload).expandedNodeId).toBeNull()
  })

  it('hides top-right status slug in idle & ordinary chat runs, supports HUD collapse/raw-input, and adapts foreground in dark theme', () => {
    document.documentElement.classList.add('dark')
    document.documentElement.style.setProperty('--bg-base', '#121316')
    document.documentElement.style.setProperty('--text-primary', '#f1f5f9')

    try {
      const board = useCanvasStore.getState().presentSurface({
        id: 'hud-theme-check',
        kind: 'board',
        title: '画板',
        payload: {
          filePath: '.pi-canvas/画板-hud-theme-check.canvas.json',
          nodes: [],
        },
      })

      // Simulate an ordinary non-canvas chat run (`activeTool = 'bash'`) -> top-right overlay MUST stay hidden!
      useUIStore.setState((s) => ({
        runState: { ...s.runState, status: 'running', activeTool: 'bash' },
        streamingAssistantId: 'msg-1',
      }))

      const { container, unmount } = render(<SpatialBoardSurface surface={board} />)
      expect(container.querySelector('[data-canvas-status-overlay="true"]')).toBeNull()
      expect(screen.queryByText(/\.canvas\.json/)).toBeNull()

      // Empty board text uses high-contrast dark-theme foreground (`#f1f5f9`), never stuck at `#18181b`
      const emptyHintEl = screen.getByText('空白画板').parentElement as HTMLElement
      expect(emptyHintEl).toHaveStyle({ color: '#f1f5f9' })

      // When an actual `canvas_update` tool runs, the compact status pill appears cleanly
      act(() => {
        useUIStore.setState((s) => ({
          runState: { ...s.runState, status: 'running', activeTool: 'canvas_update' },
        }))
      })
      expect(screen.getByText('更新画板中…')).toBeInTheDocument()

      // Toggle Raw Native Input in Pen brush drawer
      fireEvent.click(screen.getByRole('button', { name: '画笔 (P)' }))
      const rawBtn = screen.getByRole('button', { name: '原生输入' })
      expect(rawBtn).toHaveAttribute('aria-pressed', 'false')
      fireEvent.click(rawBtn)
      expect(rawBtn).toHaveAttribute('aria-pressed', 'true')

      // Eraser: 1st click selects Eraser WITHOUT popping drawer; 2nd click opens Eraser menu (with 整笔擦 / 局部擦 / 清屏)
      const eraserBtn = screen.getByRole('button', { name: '橡皮 (E)' })
      fireEvent.click(eraserBtn)
      expect(eraserBtn).toHaveAttribute('aria-pressed', 'true')
      expect(screen.queryByRole('button', { name: '清屏' })).toBeNull()
      fireEvent.click(eraserBtn)
      expect(screen.getByRole('button', { name: '整笔擦' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '清屏' })).toBeInTheDocument()
      // Whole-stroke mode hides brush size slider; partial brush mode shows adjustable size slider
      expect(screen.queryByRole('slider', { name: '橡皮擦大小' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '局部擦' }))
      expect(screen.getByRole('slider', { name: '橡皮擦大小' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '整笔擦' }))
      expect(screen.queryByRole('slider', { name: '橡皮擦大小' })).toBeNull()

      // Collapse floating HUD to compact drawing bar: keeps core tools (Select/Pen/Highlighter/Eraser/Undo) while hiding secondary/extended studio actions
      fireEvent.click(screen.getByRole('button', { name: '收起工具栏' }))
      expect(screen.getByRole('button', { name: '选择工具 (V)' })).toBeInTheDocument()
      const compactEraserBtn = screen.getByRole('button', { name: '橡皮 (E)' })
      expect(compactEraserBtn).toBeInTheDocument()
      // 2nd click on Eraser while collapsed ALSO opens the Eraser mode & clear menu!
      fireEvent.click(compactEraserBtn)
      expect(screen.getByRole('button', { name: '清屏' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '撤销 (Ctrl+Z)' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '背景与导出' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '展开工具栏' }))
      fireEvent.click(screen.getByRole('button', { name: /Insert and tools|插入与工具|workbench.more/ }))
    expect(screen.getByRole('button', { name: '背景与导出' })).toBeInTheDocument()

      unmount()
    } finally {
      document.documentElement.classList.remove('dark')
      document.documentElement.style.removeProperty('--bg-base')
      document.documentElement.style.removeProperty('--text-primary')
      window.localStorage.removeItem('pi:canvas-hud-collapsed-v1')
      window.localStorage.removeItem('pi:canvas-hud-pos-v1')
      useUIStore.setState((s) => ({
        runState: { ...s.runState, status: 'idle', activeTool: undefined },
        streamingAssistantId: null,
      }))
    }
  })
})
