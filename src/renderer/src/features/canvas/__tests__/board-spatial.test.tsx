// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
