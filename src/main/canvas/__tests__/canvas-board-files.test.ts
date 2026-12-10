import { describe, expect, it, afterEach, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../../window', () => ({ getMainWindow: () => null }))
vi.mock('../../wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'native', distro: '' }) }))

import {
  defaultCanvasBoardFilePath,
  openCanvasBoardDocument,
  saveCanvasBoardDocument,
  wasJustWrittenByCanvas,
} from '../canvas-board-files'

describe('Canvas visible .canvas.json atomic persistence', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    for (const d of createdDirs.splice(0)) {
      await rm(d, { recursive: true, force: true })
    }
  })

  it('atomically saves and reloads a session-isolated .canvas.json file under managed canvas-sessions vault and tracks write hash', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'pi-canvas-doc-test-'))
    const sessionsRoot = join(ws, 'sessions-vault')
    createdDirs.push(ws)

    const defaultPath = defaultCanvasBoardFilePath({
      id: 'board-math-01',
      title: '微积分刷题',
      sessionFile: '/home/u/.pi/agent/sessions/math-1.jsonl',
      workspaceRoot: ws,
      sessionsRoot,
    })
    expect(defaultPath.endsWith('.canvas.json')).toBe(true)
    expect(defaultPath).toContain('boards')
    expect(defaultPath).not.toContain('.pi-canvas')

    const saveRes = await saveCanvasBoardDocument({
      id: 'board-math-01',
      title: '微积分刷题',
      sessionFile: '/home/u/.pi/agent/sessions/math-1.jsonl',
      workspaceRoot: ws,
      sessionsRoot,
      payload: {
        layout: 'free',
        background: { pattern: 'grid', tone: 'paper' },
        nodes: [
          { id: 'q1', type: 'note', x: 40, y: 40, w: 300, h: 160, title: '题目 1', markdown: '求 $\\int x^2 dx$' },
        ],
        edges: [],
        strokes: [
          {
            id: 's1',
            tool: 'pen',
            color: '#2563eb',
            size: 3.5,
            author: 'user',
            layer: 'ink',
            points: [
              [80, 220, 0.4],
              [140, 230, 0.72],
            ],
          },
        ],
      },
    })

    expect(saveRes.ok).toBe(true)
    expect(saveRes.filePath).toBeTruthy()
    expect(saveRes.filePath!.endsWith('.canvas.json')).toBe(true)

    const rawDisk = await readFile(saveRes.filePath!, 'utf8')
    expect(wasJustWrittenByCanvas(saveRes.filePath!, rawDisk)).toBe(true)
    expect(wasJustWrittenByCanvas(saveRes.filePath!, `${rawDisk} // external edit`)).toBe(false)

    const openRes = await openCanvasBoardDocument({
      filePath: saveRes.filePath!,
      workspaceRoot: ws,
      allowAnyPath: true,
    })
    expect(openRes.ok).toBe(true)
    expect(openRes.document?.version).toBe(1)
    expect(openRes.document?.id).toBe('board-math-01')
    expect(openRes.document?.payload.background).toEqual({ pattern: 'grid', tone: 'paper' })
    expect(openRes.document?.payload.strokes).toHaveLength(1)
    expect(openRes.document?.payload.nodes[0].id).toBe('q1')
  })
})
