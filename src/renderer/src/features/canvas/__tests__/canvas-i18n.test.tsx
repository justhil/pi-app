// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@renderer/lib/i18n'
import { useUIStore } from '@renderer/stores/ui-store'
import { useCanvasStore } from '../canvas-store'
import { CanvasPanel } from '../canvas-panel'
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
    ['en', 'The canvas is empty', 'New spatial board'],
    ['ru', 'Холст пуст', 'Новая пространственная доска'],
    ['zh', '画布为空', '新建空间画板'],
    ['ja', 'キャンバスは空です', '新しい空間ボード'],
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
    ['en', 'Pen (P)', 'Spatial board ready'],
    ['ru', 'Перо (P)', 'Пространственная доска готова'],
    ['zh', '钢笔书写 (P)', '空间画板就绪'],
    ['ja', 'ペン (P)', '空間ボードの準備ができました'],
  ] as const)('renders the spatial board toolbar and empty hint in %s', async (lng, penButton, emptyTitle) => {
    await i18n.changeLanguage(lng)
    const surface = {
      id: 'board-i18n',
      title: 'Board',
      kind: 'board',
      payload: { nodes: [], edges: [] },
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    } as never
    useCanvasStore.setState({ surfaces: [surface], activeSurfaceId: 'board-i18n' })
    render(<SpatialBoardSurface surface={surface} />)
    expect(screen.getByRole('button', { name: penButton })).toBeInTheDocument()
    expect(screen.getByText(emptyTitle)).toBeInTheDocument()
  })
})
