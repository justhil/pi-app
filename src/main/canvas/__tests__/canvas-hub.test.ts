import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasBoardPayload, CanvasEvent } from '@shared/canvas-types'

vi.mock('../../window', () => ({ getMainWindow: () => null }))
vi.mock('../../wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'native', distro: '' }) }))

import { readCanvasBoardAsset, saveCanvasBoardAsset } from '../canvas-assets'
import { CanvasHub } from '../canvas-hub'

describe('CanvasHub authoritative multi-peer engine & board assets', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'pi-canvas-hub-test-'))
  })

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('executes canvas_present / canvas_update / canvas_read (with headless screenshot) when desktop window is closed', async () => {
    const electronEvents: CanvasEvent[] = []
    const rasterSpy = vi.fn(async (svg: string) => {
      expect(svg).toContain('<svg')
      expect(svg).toContain('微积分练习题 1')
      return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', mimeType: 'image/png' as const }
    })

    const hub = new CanvasHub({
      indexPath: join(tempDir, 'hub-index.json'),
      persistToDisk: true,
      broadcastToElectron: (ev) => electronEvents.push(ev),
      headlessRasterizer: rasterSpy,
    })

    const sessionFile = '/home/u/.pi/agent/sessions/s1.jsonl'
    const presentRes = await hub.executeToolCall(
      'canvas_present',
      {
        id: 'calc-sheet',
        title: '微积分演算板',
        kind: 'board',
        payload: {
          nodes: [{ id: 'q1', type: 'note', x: 40, y: 40, w: 360, h: 200, title: '微积分练习题 1', markdown: '求 $\\int_0^1 x^2 dx$' }],
        },
      },
      { sessionFile, cwd: tempDir },
    )
    expect(presentRes.isError).toBeUndefined()

    // Concurrent edits: mobile user writes ink on problem 1 while AI writes grading checkmark & feedback note beside q1
    const mobilePatch = hub.applyPatch(
      'calc-sheet',
      {
        opId: 'mob-op-1',
        actor: 'mobile',
        upsertStrokes: [
          {
            id: 'user-step-1',
            tool: 'pen',
            color: 'ink',
            size: 3.5,
            author: 'user',
            layer: 'ink',
            points: [
              [60, 280, 0.4],
              [140, 284, 0.7],
              [220, 282, 0.5],
            ],
          },
        ],
      },
      tempDir,
    )
    expect(mobilePatch).not.toBeNull()

    // Duplicate retry with same opId is idempotently ignored without advancing seq
    const dupPatch = hub.applyPatch('calc-sheet', { opId: 'mob-op-1', actor: 'mobile', removeStrokeIds: ['user-step-1'] })
    expect(dupPatch?.duplicate).toBe(true)
    expect((dupPatch?.surface.payload as CanvasBoardPayload).strokes).toHaveLength(1)

    // AI grades concurrently via canvas_update
    const aiUpdateRes = await hub.executeToolCall(
      'canvas_update',
      {
        id: 'calc-sheet',
        upsertNodes: [
          {
            id: 'fb-1',
            type: 'note',
            place: { relativeTo: 'q1', side: 'right', gap: 32 },
            tone: 'emerald',
            title: '批改通过',
            markdown: '原函数 $\\frac{1}{3}x^3$ 推导正确！',
          },
        ],
        upsertStrokes: [
          {
            id: 'ai-check-1',
            tool: 'pen',
            color: '#e11d48',
            size: 4,
            points: [
              [240, 280, 0.6],
              [254, 294, 0.8],
              [284, 260, 0.5],
            ],
          },
        ],
      },
      { sessionFile, cwd: tempDir },
    )
    expect(aiUpdateRes.isError).toBeUndefined()

    // Both user handwriting AND AI grading coexist cleanly
    const readRes = await hub.executeToolCall(
      'canvas_read',
      { id: 'calc-sheet', includeScreenshot: true },
      { sessionFile, cwd: tempDir },
    )
    expect(readRes.isError).toBeUndefined()
    expect(readRes.content).toHaveLength(2)
    expect(readRes.content[1].type).toBe('image')
    expect(rasterSpy).toHaveBeenCalledTimes(1)

    const reportJson = JSON.parse((readRes.content[0] as { type: 'text'; text: string }).text)
    expect(reportJson.surfaces[0].spatial.nodeCount).toBe(2)
    expect(reportJson.surfaces[0].spatial.userStrokeCount).toBe(1)
    expect(reportJson.surfaces[0].spatial.aiStrokeCount).toBe(1)

    await hub.flushAll()
  })

  it('supports cursor-based replay vs snapshot resync and gates ephemeral nib stream by activePeerCount', () => {
    const ephemEvents: string[] = []
    const hub = new CanvasHub({
      persistToDisk: false,
      broadcastToElectron: (ev) => {
        if (ev.type === 'canvas-hub-ephemeral') ephemEvents.push(ev.frame.strokeId)
      },
    })

    const { seq: s1 } = hub.presentSurface({
      id: 'sketch-1',
      title: '架构草图',
      kind: 'board',
      payload: { nodes: [] },
      source: 'user',
    })

    // Only 1 viewer watching -> ephemeral nib stream is suppressed (zero wasted packets)
    expect(hub.watchBoard('mobile-1', 'sketch-1')).toBe(1)
    hub.publishEphemeralStroke({
      boardId: 'sketch-1',
      actorId: 'mobile-1',
      strokeId: 'live-1',
      tool: 'pen',
      color: 'ink',
      size: 3,
      points: [[10, 10, 0.5], [20, 20, 0.6]],
      at: Date.now(),
    })
    expect(ephemEvents).toHaveLength(0)

    // Desktop joins same board -> activePeerCount === 2 -> ephemeral nib stream flows live!
    expect(hub.watchBoard('desktop-main', 'sketch-1')).toBe(2)
    hub.publishEphemeralStroke({
      boardId: 'sketch-1',
      actorId: 'mobile-1',
      strokeId: 'live-2',
      tool: 'pen',
      color: 'ink',
      size: 3,
      points: [[10, 10, 0.5], [30, 30, 0.6]],
      at: Date.now(),
    })
    expect(ephemEvents).toEqual(['live-2'])

    // Apply 2 incremental patches, then reconnect with cursor s1 -> receives exact replay of 2 patches
    hub.applyPatch('sketch-1', { opId: 'p1', upsertPages: [{ id: 'pg-1', index: 0, x: 48, y: 48, w: 840, h: 1188 }] })
    const p2 = hub.applyPatch('sketch-1', { opId: 'p2', hideGradingLayer: true })!

    const replay = hub.openBoard('sketch-1', { epoch: hub.epoch, seq: s1 })
    expect(replay?.kind).toBe('replay')
    expect(replay?.patches).toHaveLength(2)
    expect(replay?.seq).toBe(p2.seq)

    const staleEpoch = hub.openBoard('sketch-1', { epoch: 'cv_old', seq: s1 })
    expect(staleEpoch?.kind).toBe('snapshot')
    expect(staleEpoch?.resync).toBe('epoch_changed')
  })

  it('enforces strict per-session asset & board isolation, migrates draft sessions on rebind, and blocks cross-session reads', async () => {
    const sessionsRoot = join(tempDir, 'sessions-vault')
    const sessionA = '/home/u/.pi/agent/sessions/session-a.jsonl'
    const sessionB = '/home/u/.pi/agent/sessions/session-b.jsonl'
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

    const savedA = await saveCanvasBoardAsset({
      bytes: pngBytes,
      mime: 'image/png',
      name: 'Exam Page 1.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      sessionsRoot,
    })
    expect(savedA.assetPath).toMatch(/^canvas-asset:\/\/s-[0-9a-f]{16}\/[0-9a-f]{16}-exam-page-1\.png$/)

    // Owner Session A can read its own asset
    const loadedByA = await readCanvasBoardAsset({
      filePath: savedA.assetPath,
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      sessionsRoot,
    })
    expect(loadedByA).not.toBeNull()
    expect(loadedByA?.mime).toBe('image/png')
    expect(Buffer.from(loadedByA!.bytes)).toEqual(Buffer.from(pngBytes))

    // Another Session B in the EXACT SAME workspace CANNOT read Session A's asset!
    const blockedByB = await readCanvasBoardAsset({
      filePath: savedA.assetPath,
      sessionFile: sessionB,
      workspaceRoot: tempDir,
      referencedPaths: new Set(),
      sessionsRoot,
    })
    expect(blockedByB).toBeNull()

    // Unreferenced workspace secret file & path traversal are always blocked
    const secretFile = join(tempDir, 'secret.png')
    await writeFile(secretFile, pngBytes)
    const blockedUnref = await readCanvasBoardAsset({
      filePath: 'secret.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      referencedPaths: new Set(),
      sessionsRoot,
    })
    expect(blockedUnref).toBeNull()

    const allowedRef = await readCanvasBoardAsset({
      filePath: 'secret.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      referencedPaths: new Set(['secret.png']),
      sessionsRoot,
    })
    expect(allowedRef).not.toBeNull()

    const traversal = await readCanvasBoardAsset({
      filePath: '../outside.png',
      sessionFile: sessionA,
      workspaceRoot: tempDir,
      referencedPaths: new Set(['../outside.png']),
      sessionsRoot,
    })
    expect(traversal).toBeNull()

    // Strict hub visibility: draft (null) board NEVER leaks into Session B, and rebinds cleanly to Session A!
    const hub = new CanvasHub({
      indexPath: join(tempDir, 'iso-index.json'),
      sessionsRoot,
      persistToDisk: true,
      broadcastToElectron: () => {},
    })
    const draftAsset = await saveCanvasBoardAsset({
      bytes: pngBytes,
      mime: 'image/png',
      name: 'draft-paste.png',
      sessionFile: null,
      sessionsRoot,
    })
    hub.presentSurface({
      id: 'draft-board',
      title: '草稿画板',
      kind: 'board',
      source: 'user',
      sessionFile: null,
      workspaceRoot: tempDir,
      payload: {
        layout: 'free',
        nodes: [{ id: 'img-1', type: 'image', x: 20, y: 20, w: 300, h: 200, filePath: draftAsset.assetPath }],
        edges: [],
      },
    })
    expect(hub.listForSession(sessionB)).toHaveLength(0)
    expect(hub.isBoardAccessibleBySession('draft-board', sessionB)).toBe(false)

    // Materialize draft -> sessionA: board & asset URI migrate seamlessly into sessionA's vault!
    const rebound = await hub.rebindSession(null, sessionA, tempDir)
    expect(rebound).toBe(1)
    expect(hub.listForSession(sessionA).map((s) => s.id)).toEqual(['draft-board'])
    expect(hub.listForSession(sessionB)).toHaveLength(0)
    const migratedUri = (hub.getSurface('draft-board')!.payload as CanvasBoardPayload).nodes[0].filePath!
    expect(migratedUri).toMatch(/^canvas-asset:\/\/s-[0-9a-f]{16}\//)
    const loadedMigrated = await readCanvasBoardAsset({
      filePath: migratedUri,
      sessionFile: sessionA,
      sessionsRoot,
    })
    expect(loadedMigrated).not.toBeNull()
  })
})
