// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import fc from 'fast-check'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@renderer/lib/i18n'
import type { CanvasSurface } from '@shared/canvas-types'
import { useUIStore } from '@renderer/stores/ui-store'
import { useCanvasStore } from '../canvas-store'
import { CanvasPanel } from '../canvas-panel'
import { BoardTopStatusOverlay } from '../board-hud'
import { SpatialBoardSurface } from '../surfaces/spatial-board-surface'
import { buildLiveDelegationNodes } from '../surfaces/delegation-tree-surface'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({ ok: true })) },
  onCanvasEvent: () => () => {},
}))

// The canvas used to hard-code Chinese; every language must now get its own copy.
describe('canvas follows the UI language', () => {
  beforeEach(() => {
    useCanvasStore.setState({ surfaces: [], activeSurfaceId: null, layoutMode: 'single', showAllSessions: false, protocolDrawerOpen: false })
    useUIStore.setState({ historySessionFile: '/sessions/a.jsonl' })
  })
  afterAll(async () => {
    await i18n.changeLanguage('en')
  })

  it.each([
    ['en', 'The canvas is empty', 'New board'],
    ['ru', 'Холст пуст', 'Новая доска'],
    ['zh', '画布为空', '新建画板'],
    ['ja', 'キャンバスは空です', '新しいボード'],
  ] as const)('renders the streamlined empty canvas in %s', async (lng, emptyTitle, primaryButton) => {
    await i18n.changeLanguage(lng)
    render(<CanvasPanel />)
    expect(screen.getByText(emptyTitle)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: primaryButton })).toBeInTheDocument()
  })

  it('labels the live delegation root and its count in English with plural forms', async () => {
    await i18n.changeLanguage('en')
    const nodes = buildLiveDelegationNodes([], [
      { sessionId: 'c1', sessionFile: '/s/c1.jsonl', parentSessionFile: '/s/root.jsonl', title: 'Child' },
    ] as never, '/s/root.jsonl')
    expect(nodes[0]).toMatchObject({ role: 'Current session', task: '1 linked child session' })
  })

  it.each([
    ['en', 'Save failed', 'Updating board…', 'Stop'],
    ['ru', 'Ошибка сохранения', 'Обновление доски…', 'Стоп'],
    ['zh', '保存失败', '更新画板中…', '停止'],
    ['ja', '保存に失敗しました', 'ボードを更新中…', '停止'],
  ] as const)('shows only relevant status and localized actions across run transitions in %s', async (lng, error, update, stop) => {
    await i18n.changeLanguage(lng)
    const { runState, streamingAssistantId } = useUIStore.getState()
    const { container, rerender, unmount } = render(<BoardTopStatusOverlay saveState="idle" />)
    try {
      for (const busy of [false, true]) for (const tool of ['bash', 'canvas_update', undefined]) {
        act(() => useUIStore.setState({ runState: { ...runState, status: busy ? 'running' : 'idle', activeTool: tool },
          streamingAssistantId: null }))
        for (const pending of [false, true]) for (const state of ['idle', 'saving', 'saved', 'error'] as const) {
          rerender(<BoardTopStatusOverlay saveState={state} canvasPromptPending={pending} />)
          const working = busy && (tool === 'canvas_update' || pending)
          expect(container.childElementCount).toBe(Number(working || state === 'error'))
          expect(Boolean(screen.queryByText(error))).toBe(state === 'error')
          expect(Boolean(screen.queryByText(update))).toBe(working && tool === 'canvas_update')
          expect(Boolean(screen.queryByRole('button', { name: stop }))).toBe(working)
        }
      }
    } finally {
      unmount()
      useUIStore.setState({ runState, streamingAssistantId })
    }
  })

  it.each(['en', 'ru', 'zh', 'ja'])('selects only exact default note text in one focused editor in %s', async lng => {
    await i18n.changeLanguage(lng)
    const hint = i18n.t('canvas:board.notePlaceholder')
    const legacy = '双击或交给 AI 更新此卡片说明。'
    fc.assert(fc.property(fc.boolean(), fc.constantFrom(hint, legacy), fc.string({ maxLength: 16 }),
      (expanded, prefix, suffix) => {
        const markdown = prefix + suffix
        const surface: CanvasSurface = {
          id: 'note-focus', kind: 'board', source: 'user', title: 'Notes', createdAt: 1, updatedAt: 1,
          payload: { nodes: [{ id: 'n', type: 'note', x: 0, y: 0, markdown }], edges: [], expandedNodeId: expanded ? 'n' : null },
        }
        useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: surface.id })
        const { container, unmount } = render(<SpatialBoardSurface surface={surface} />)
        try {
          const pane = expanded ? '[data-expanded-card-stage]' : '[data-board-world]'
          fireEvent.doubleClick(container.querySelector(pane + ' [data-board-note-body]')!)
          const editors = container.querySelectorAll<HTMLTextAreaElement>('[data-board-note-editor]')
          expect(editors).toHaveLength(1)
          const [editor] = editors
          expect(editor).toHaveFocus()
          expect(editor.value.slice(editor.selectionStart, editor.selectionEnd)).toBe(
            markdown === hint || markdown === legacy ? markdown : '',
          )
          expect(editor).toHaveAccessibleName(i18n.t('canvas:board.editNote'))
          fireEvent.keyDown(editor, { key: 'Escape' })
          expect(container.querySelector('[data-board-note-editor]')).toBeNull()
          expect(useCanvasStore.getState().surfaces[0].payload).toEqual(surface.payload)
        } finally {
          unmount()
        }
      }), {
      seed: 0x5702, numRuns: 12,
      examples: [[false, hint, ''], [false, legacy, ''], [false, hint, ' 42'],
        [true, hint, ''], [true, legacy, ''], [true, hint, ' 42']],
    })
  })

  it.each([
    ['en', 'Pen (P)', 'Empty board'],
    ['ru', 'Перо (P)', 'Пустая доска'],
    ['zh', '画笔 (P)', '空白画板'],
    ['ja', 'ペン (P)', '空のボード'],
  ] as const)('renders the spatial board toolbar and empty hint in %s', async (lng, penButton, emptyTitle) => {
    await i18n.changeLanguage(lng)
    const surface: CanvasSurface = {
      id: 'board-i18n',
      title: 'Board',
      kind: 'board',
      payload: { nodes: [], edges: [] },
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    }
    useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: 'board-i18n' })
    const { container } = render(<SpatialBoardSurface surface={surface} />)
    const hud = within(container.querySelector<HTMLElement>('[data-canvas-hud]')!)
    expect(hud.getByRole('button', { name: penButton })).toBeInTheDocument()
    expect(screen.getByText(emptyTitle)).toBeInTheDocument()
    const button = (key: string) => {
      const label = i18n.getResource(lng, 'canvas', 'hud.' + key)
      if (typeof label !== 'string' || !label) throw new Error(lng + ': missing hud.' + key)
      return hud.getByRole('button', { name: label })
    }
    for (const tool of ['select', 'pan', 'lasso', 'highlighter', 'eraser']) button('tool.' + tool)
    for (const action of ['undo', 'redo', 'dragToolbar', 'quoteBoard']) button(action)
    fireEvent.click(button('tool.eraser'))
    fireEvent.click(button('collapseToolbar'))
    expect(button('tool.eraser')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(button('expandToolbar'))
    expect(button('tool.eraser')).toHaveAttribute('aria-pressed', 'true')
  })
})
