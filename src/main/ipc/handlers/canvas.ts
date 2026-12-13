import { app, BrowserWindow, clipboard } from 'electron'
import { z } from 'zod'
import { registerHandlerWithSchema } from '../registry'
import { resolveCanvasToolFromRenderer } from '../../canvas/canvas-tool-bridge'
import {
  listAdbDevices,
  sendAdbInput,
  startAdbStream,
  stopAdbStream,
  stopAllAdbStreams,
} from '../../canvas/adb-service'
import {
  readCanvasFile,
  registerExtraCanvasWindowGetter,
  unwatchAllCanvasFiles,
  unwatchCanvasFile,
  watchCanvasFile,
} from '../../canvas/canvas-file-service'
import {
  canvasSessionBoardsDir,
  openCanvasBoardDocument,
  pickOpenCanvasBoardFile,
  pickSaveCanvasBoardFile,
  saveCanvasBoardDocument,
} from '../../canvas/canvas-board-files'
import {
  closeCanvasPopoutWindow,
  forwardPopoutAbortToMain,
  forwardPopoutPromptToMain,
  getActiveCanvasHostWindow,
  getCanvasPopoutState,
  getCanvasPopoutWindow,
  openCanvasPopoutWindow,
  setCanvasPopoutAlwaysOnTop,
  syncCanvasPopoutState,
} from '../../canvas/canvas-popout-window'
import { exportSvgToPng } from '../../canvas/svg-png-exporter'
import {
  clearAllCanvasMediaGrants,
  pickCanvasMediaFiles,
  registerCanvasMediaPath,
  revokeCanvasMediaToken,
} from '../../canvas/media-protocol'
import { getMainWindow } from '../../window'
import { canvasHub } from '../../canvas/canvas-hub'
import { ingestLocalFileAsCanvasAsset, saveCanvasBoardAsset } from '../../canvas/canvas-assets'
import type {
  CanvasBoardPayload,
  CanvasEphemeralStrokeFrame,
  CanvasPatchOp,
  CanvasSurface,
  CanvasSurfaceKind,
  CanvasSurfacePayload,
} from '@shared/canvas-types'

const toolResponseSchema = z.object({
  callId: z.string().min(1).max(128),
  isError: z.boolean().optional(),
  content: z
    .array(
      z.union([
        z.object({ type: z.literal('text'), text: z.string() }),
        z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
      ]),
    )
    .min(1),
})

const captureSurfaceSchema = z.object({
  rect: z.object({
    x: z.number().min(0).max(20_000),
    y: z.number().min(0).max(20_000),
    width: z.number().min(16).max(20_000),
    height: z.number().min(16).max(20_000),
  }),
  maxWidth: z.number().min(200).max(2560).optional(),
  format: z.enum(['png', 'jpeg']).optional(),
})

const boardSaveSchema = z.object({
  id: z.string().min(1).max(256),
  title: z.string().min(1).max(256),
  subtitle: z.string().max(512).optional(),
  payload: z.record(z.string(), z.unknown()),
  filePath: z.string().max(2048).nullable().optional(),
  workspaceRoot: z.string().max(2048).nullable().optional(),
})

const boardOpenSchema = z.object({
  filePath: z.string().min(1).max(2048),
  workspaceRoot: z.string().max(2048).nullable().optional(),
  allowAnyPath: z.boolean().optional(),
})

const boardPickOpenSchema = z
  .object({
    workspaceRoot: z.string().max(2048).nullable().optional(),
  })
  .optional()

const popoutSyncPayloadSchema = z.object({
  surfaces: z.array(z.record(z.string(), z.unknown())).max(64),
  activeSurfaceId: z.string().nullable(),
  showAllSessions: z.boolean(),
  workspaceRoot: z.string().max(2048).nullable().optional(),
  sessionFile: z.string().max(2048).nullable().optional(),
  aiRunState: z
    .object({
      running: z.boolean(),
      lastReplyPreview: z.string().max(8000).optional(),
      updatedAt: z.number().optional(),
    })
    .optional(),
})

const popoutOpenSchema = popoutSyncPayloadSchema.optional()

const popoutSyncSchema = popoutSyncPayloadSchema.extend({
  source: z.enum(['main', 'popout']),
})

const popoutAlwaysOnTopSchema = z.object({
  enabled: z.boolean(),
})

const popoutSubmitPromptSchema = z.object({
  workspaceRoot: z.string().nullable().optional(),
  sessionFile: z.string().nullable().optional(),
  location: z.object({
    surfaceId: z.string(), title: z.string(), updatedAt: z.number().finite(),
    nodeIds: z.array(z.string()).optional(), strokeIds: z.array(z.string()).optional(), expandedNodeId: z.string().optional(),
    region: z.object({ minX: z.number().finite(), minY: z.number().finite(), maxX: z.number().finite(), maxY: z.number().finite() }).optional(),
  }).optional(),
  text: z.string().max(64_000),
  imageBase64: z.string().max(16_000_000).optional(),
  imageMimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(),
  imageName: z.string().max(256).optional(),
  sendImmediately: z.boolean(),
})

const prototypeCompileSchema = z.object({
  mode: z.enum(['html', 'react']).optional(),
  code: z.string().max(1_500_000),
  css: z.string().max(500_000).optional(),
  files: z.record(z.string(), z.string().max(500_000)).optional(),
  filePath: z.string().max(2048).optional(),
  tailwind: z.boolean().optional(),
  includeRuntime: z.boolean().optional(),
})

const svgToPngSchema = z.object({
  svg: z.string().min(10).max(4_000_000),
  width: z.number().min(32).max(4096).optional(),
  height: z.number().min(32).max(4096).optional(),
  scale: z.number().min(1).max(3).optional(),
  padding: z.number().min(0).max(96).optional(),
  background: z.string().max(64).optional(),
  fontFamily: z.string().max(256).optional(),
})

const fileReadSchema = z.object({
  filePath: z.string().min(1).max(2048),
  workspaceRoot: z.string().max(2048).nullable().optional(),
  sessionFile: z.string().max(2048).nullable().optional(),
  allowAnySession: z.boolean().optional(),
  mode: z.enum(['auto', 'text', 'image']).optional(),
})

const fileWatchSchema = z.object({
  watchId: z.string().min(1).max(256),
  filePath: z.string().min(1).max(2048),
  workspaceRoot: z.string().max(2048).nullable().optional(),
  mode: z.enum(['auto', 'text', 'image']).optional(),
})

const fileUnwatchSchema = z.object({
  watchId: z.string().min(1).max(256),
})

const mediaRegisterSchema = z.object({
  filePath: z.string().min(1).max(2048),
  workspaceRoot: z.string().max(2048).nullable().optional(),
  sessionFile: z.string().max(2048).nullable().optional(),
  allowAnySession: z.boolean().optional(),
  trustScope: z.enum(['user', 'ai']).optional(),
})

const mediaRevokeSchema = z.object({
  token: z.string().min(1).max(128),
})

const adbEmptySchema = z.object({}).optional()

const adbStartStreamSchema = z.object({
  serial: z.string().min(1).max(128),
  intervalMs: z.number().min(180).max(3000).optional(),
})

const adbStopStreamSchema = z.object({
  serial: z.string().min(1).max(128),
})

const adbInputSchema = z.discriminatedUnion('action', [
  z.object({
    serial: z.string().min(1).max(128),
    action: z.literal('tap'),
    x: z.number().min(0).max(20_000),
    y: z.number().min(0).max(20_000),
  }),
  z.object({
    serial: z.string().min(1).max(128),
    action: z.literal('swipe'),
    x1: z.number().min(0).max(20_000),
    y1: z.number().min(0).max(20_000),
    x2: z.number().min(0).max(20_000),
    y2: z.number().min(0).max(20_000),
    durationMs: z.number().min(50).max(3000).optional(),
  }),
  z.object({
    serial: z.string().min(1).max(128),
    action: z.literal('keyevent'),
    keyCode: z.string().min(1).max(64),
  }),
  z.object({
    serial: z.string().min(1).max(128),
    action: z.literal('text'),
    text: z.string().min(1).max(512),
  }),
  z.object({
    serial: z.string().min(1).max(128),
    action: z.literal('capture'),
  }),
])

let quitHooked = false

export function registerCanvasHandlers(): void {
  registerExtraCanvasWindowGetter(getCanvasPopoutWindow)
  if (!quitHooked) {
    quitHooked = true
    app.once('before-quit', () => {
      stopAllAdbStreams()
      unwatchAllCanvasFiles()
      clearAllCanvasMediaGrants()
      closeCanvasPopoutWindow()
      void canvasHub.flushAll()
    })
  }

  registerHandlerWithSchema('ipc:canvas.toolResponse', toolResponseSchema, async (req) => {
    resolveCanvasToolFromRenderer(req.callId, {
      content: req.content,
      isError: req.isError,
    })
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:canvas.captureSurface', captureSurfaceSchema, async (req, event) => {
    const win =
      (event ? BrowserWindow.fromWebContents(event.sender) : null) ??
      getActiveCanvasHostWindow() ??
      getMainWindow()
    if (!win || win.isDestroyed()) return { ok: false, error: 'window_unavailable' }
    try {
      const zFactor = win.webContents.getZoomFactor() || 1
      const clip = {
        x: Math.max(0, Math.floor(req.rect.x * zFactor)),
        y: Math.max(0, Math.floor(req.rect.y * zFactor)),
        width: Math.max(16, Math.ceil(req.rect.width * zFactor)),
        height: Math.max(16, Math.ceil(req.rect.height * zFactor)),
      }
      let img = await win.webContents.capturePage(clip)
      if (img.isEmpty()) return { ok: false, error: 'empty_capture' }
      const maxWidth = req.maxWidth ?? 1600
      if (img.getSize().width > maxWidth) {
        img = img.resize({ width: maxWidth, quality: 'best' })
      }
      const format = req.format ?? 'png'
      const buf = format === 'jpeg' ? img.toJPEG(84) : img.toPNG()
      const size = img.getSize()
      return {
        ok: true,
        data: buf.toString('base64'),
        mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
        width: size.width,
        height: size.height,
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  registerHandlerWithSchema('ipc:canvas.prototype.compile', prototypeCompileSchema, async (req) => {
    const { compilePrototype } = await import('../../canvas/prototype-compiler')
    return compilePrototype(req)
  })

  registerHandlerWithSchema('ipc:canvas.svgToPng', svgToPngSchema, async (req) => {
    return exportSvgToPng(req)
  })

  registerHandlerWithSchema('ipc:canvas.file.read', fileReadSchema, async (req) => {
    const referencedPaths = canvasHub.referencedAssetPathsForSession(req.sessionFile ?? null)
    return readCanvasFile({
      filePath: req.filePath,
      workspaceRoot: req.workspaceRoot,
      sessionFile: req.sessionFile ?? null,
      referencedPaths,
      allowAnySession: req.allowAnySession,
      mode: req.mode,
    })
  })

  registerHandlerWithSchema('ipc:canvas.file.watch', fileWatchSchema, async (req) => {
    return watchCanvasFile({
      watchId: req.watchId,
      filePath: req.filePath,
      workspaceRoot: req.workspaceRoot,
      mode: req.mode,
    })
  })

  registerHandlerWithSchema('ipc:canvas.file.unwatch', fileUnwatchSchema, async (req) => {
    return { ok: unwatchCanvasFile(req.watchId) }
  })

  registerHandlerWithSchema('ipc:canvas.board.save', boardSaveSchema, async (req) => {
    return saveCanvasBoardDocument({
      id: req.id,
      title: req.title,
      subtitle: req.subtitle,
      payload: req.payload as unknown as CanvasBoardPayload,
      filePath: req.filePath,
      sessionFile: canvasHub.getSurface(req.id)?.sessionFile ?? null,
      workspaceRoot: req.workspaceRoot,
    })
  })

  registerHandlerWithSchema('ipc:canvas.board.open', boardOpenSchema, async (req) => {
    return openCanvasBoardDocument({
      filePath: req.filePath,
      workspaceRoot: req.workspaceRoot,
      allowAnyPath: req.allowAnyPath,
    })
  })

  registerHandlerWithSchema('ipc:canvas.board.pickOpen', boardPickOpenSchema, async (req, event) => {
    const win = (event ? BrowserWindow.fromWebContents(event.sender) : null) ?? getActiveCanvasHostWindow()
    return pickOpenCanvasBoardFile(win, req?.workspaceRoot)
  })

  registerHandlerWithSchema('ipc:canvas.board.pickSave', boardSaveSchema, async (req, event) => {
    const win = (event ? BrowserWindow.fromWebContents(event.sender) : null) ?? getActiveCanvasHostWindow()
    return pickSaveCanvasBoardFile(
      {
        id: req.id,
        title: req.title,
        subtitle: req.subtitle,
        payload: req.payload as unknown as CanvasBoardPayload,
        workspaceRoot: req.workspaceRoot,
      },
      win,
    )
  })

  registerHandlerWithSchema('ipc:canvas.popout.open', popoutOpenSchema, async (req) => {
    return openCanvasPopoutWindow(
      req
        ? {
            surfaces: req.surfaces as unknown as CanvasSurface[],
            activeSurfaceId: req.activeSurfaceId,
            showAllSessions: req.showAllSessions,
            workspaceRoot: req.workspaceRoot,
            sessionFile: req.sessionFile,
            aiRunState: req.aiRunState,
          }
        : undefined,
    )
  })

  registerHandlerWithSchema('ipc:canvas.popout.close', adbEmptySchema, async () => {
    return closeCanvasPopoutWindow()
  })

  registerHandlerWithSchema('ipc:canvas.popout.setAlwaysOnTop', popoutAlwaysOnTopSchema, async (req) => {
    return setCanvasPopoutAlwaysOnTop(req.enabled)
  })

  registerHandlerWithSchema('ipc:canvas.popout.sync', popoutSyncSchema, async (req) => {
    return syncCanvasPopoutState({
      type: 'canvas-popout-sync',
      source: req.source,
      surfaces: req.surfaces as unknown as CanvasSurface[],
      activeSurfaceId: req.activeSurfaceId,
      showAllSessions: req.showAllSessions,
      workspaceRoot: req.workspaceRoot,
      sessionFile: req.sessionFile,
      aiRunState: req.aiRunState,
    })
  })

  registerHandlerWithSchema('ipc:canvas.popout.submitPrompt', popoutSubmitPromptSchema, async (req) => {
    return forwardPopoutPromptToMain(req)
  })

  registerHandlerWithSchema('ipc:canvas.popout.abortRun', adbEmptySchema, async () => {
    return forwardPopoutAbortToMain()
  })

  registerHandlerWithSchema('ipc:canvas.popout.getState', adbEmptySchema, async (_req, event) => {
    return getCanvasPopoutState(event?.sender)
  })

  registerHandlerWithSchema('ipc:canvas.media.register', mediaRegisterSchema, async (req) => {
    const referencedPaths = canvasHub.referencedAssetPathsForSession(req.sessionFile ?? null)
    return registerCanvasMediaPath({
      filePath: req.filePath,
      workspaceRoot: req.workspaceRoot,
      sessionFile: req.sessionFile ?? null,
      referencedPaths,
      allowAnySession: req.allowAnySession,
      trustScope: req.trustScope,
    })
  })

  registerHandlerWithSchema('ipc:canvas.media.pick', adbEmptySchema, async () => {
    return pickCanvasMediaFiles()
  })

  registerHandlerWithSchema('ipc:canvas.media.revoke', mediaRevokeSchema, async (req) => {
    return { ok: revokeCanvasMediaToken(req.token) }
  })

  registerHandlerWithSchema('ipc:canvas.adb.listDevices', adbEmptySchema, async () => {
    return listAdbDevices()
  })

  registerHandlerWithSchema('ipc:canvas.adb.startStream', adbStartStreamSchema, async (req) => {
    return startAdbStream(req.serial, req.intervalMs)
  })

  registerHandlerWithSchema('ipc:canvas.adb.stopStream', adbStopStreamSchema, async (req) => {
    return { ok: stopAdbStream(req.serial) }
  })

  registerHandlerWithSchema('ipc:canvas.adb.input', adbInputSchema, async (req) => {
    return sendAdbInput(req)
  })

  registerHandlerWithSchema(
    'ipc:canvas.asset.put',
    z.object({
      dataBase64: z.string().min(1).max(34_000_000),
      mime: z.string().min(1).max(128),
      name: z.string().max(256).optional(),
      sessionFile: z.string().max(2048).nullable().optional(),
      workspaceRoot: z.string().max(2048).nullable().optional(),
    }),
    async (req) => {
      try {
        const bytes = Buffer.from(req.dataBase64, 'base64')
        const saved = await saveCanvasBoardAsset({
          bytes,
          mime: req.mime,
          name: req.name,
          sessionFile: req.sessionFile ?? null,
          workspaceRoot: req.workspaceRoot ?? null,
        })
        return { ok: true, ...saved, managedBoardDir: canvasSessionBoardsDir(req.sessionFile) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.asset.ingestFile',
    z.object({
      filePath: z.string().min(1).max(2048),
      sessionFile: z.string().max(2048).nullable().optional(),
      workspaceRoot: z.string().max(2048).nullable().optional(),
    }),
    async (req) => {
      try {
        const saved = await ingestLocalFileAsCanvasAsset({
          filePath: req.filePath,
          sessionFile: req.sessionFile ?? null,
          workspaceRoot: req.workspaceRoot ?? null,
        })
        return { ok: true, ...saved }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )

  registerHandlerWithSchema('ipc:canvas.clipboard.readImage', adbEmptySchema, async () => {
    try {
      const img = clipboard.readImage()
      if (!img || img.isEmpty()) return { ok: false, empty: true }
      const size = img.getSize()
      const png = img.toPNG()
      if (!png || png.byteLength === 0) return { ok: false, empty: true }
      return {
        ok: true,
        dataBase64: png.toString('base64'),
        mime: 'image/png',
        width: size.width,
        height: size.height,
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  registerHandlerWithSchema(
    'ipc:canvas.hub.rebindSession',
    z.object({
      fromSessionFile: z.string().max(2048).nullable().optional(),
      toSessionFile: z.string().min(1).max(2048),
      workspaceRoot: z.string().max(2048).nullable().optional(),
    }),
    async (req) => {
      const rebound = await canvasHub.rebindSession(
        req.fromSessionFile ?? null,
        req.toSessionFile,
        req.workspaceRoot ?? null,
      )
      return { ok: true, rebound }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.hydrate',
    z.object({
      surfaces: z.array(z.record(z.string(), z.unknown())).max(64).optional(),
      activeSurfaceId: z.string().max(256).nullable().optional(),
      workspaceRoot: z.string().max(2048).nullable().optional(),
      sessionFile: z.string().max(2048).nullable().optional(),
    }),
    async (req) => {
      await canvasHub.discoverWorkspaceBoards(req.workspaceRoot ?? null, req.sessionFile ?? null)
      if (Array.isArray(req.surfaces) && req.surfaces.length > 0) {
        canvasHub.importFromRenderer({
          surfaces: req.surfaces as unknown as CanvasSurface[],
          activeSurfaceId: req.activeSurfaceId ?? null,
          workspaceRoot: req.workspaceRoot ?? null,
        })
      }
      return { ok: true, ...canvasHub.getSnapshot() }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.present',
    z.object({
      id: z.string().min(1).max(256),
      title: z.string().min(1).max(256),
      subtitle: z.string().max(512).optional(),
      kind: z.string().min(1).max(64),
      payload: z.record(z.string(), z.unknown()),
      source: z.enum(['ai', 'user']).optional(),
      pinned: z.boolean().optional(),
      sessionFile: z.string().max(2048).nullable().optional(),
      workspaceRoot: z.string().max(2048).nullable().optional(),
      badge: z.string().max(64).optional(),
      focus: z.boolean().optional(),
    }),
    async (req) => {
      const res = canvasHub.presentSurface({
        id: req.id,
        title: req.title,
        subtitle: req.subtitle,
        kind: req.kind as CanvasSurfaceKind,
        payload: req.payload as unknown as CanvasSurfacePayload,
        source: req.source,
        pinned: req.pinned,
        sessionFile: req.sessionFile ?? null,
        workspaceRoot: req.workspaceRoot ?? null,
        badge: req.badge,
        focus: req.focus,
      })
      return { ok: true, epoch: canvasHub.epoch, seq: res.seq, surface: res.surface }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.patch',
    z.object({
      boardId: z.string().min(1).max(256),
      patch: z.record(z.string(), z.unknown()),
      workspaceRoot: z.string().max(2048).nullable().optional(),
    }),
    async (req) => {
      const res = canvasHub.applyPatch(
        req.boardId,
        req.patch as unknown as CanvasPatchOp,
        req.workspaceRoot ?? null,
      )
      if (!res) return { ok: false, error: 'not_found' }
      return { ok: true, epoch: canvasHub.epoch, seq: res.seq, surface: res.surface, duplicate: res.duplicate }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.remove',
    z.object({
      boardId: z.string().max(256).optional(),
      clearNonPinned: z.boolean().optional(),
      sessionFile: z.string().max(2048).nullable().optional(),
    }),
    async (req) => {
      if (req.clearNonPinned) {
        const removed = canvasHub.clearNonPinned(req.sessionFile ?? null)
        return { ok: true, removed }
      }
      if (!req.boardId) return { ok: false, error: 'missing_board_id' }
      return { ok: canvasHub.removeSurface(req.boardId), removed: [req.boardId] }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.watch',
    z.object({
      peerId: z.string().min(1).max(128),
      boardId: z.string().max(256).optional(),
      active: z.boolean(),
    }),
    async (req) => {
      if (req.active && req.boardId) {
        const activePeerCount = canvasHub.watchBoard(req.peerId, req.boardId)
        return { ok: true, activePeerCount }
      }
      canvasHub.unwatchBoard(req.peerId, req.boardId)
      return { ok: true, activePeerCount: req.boardId ? canvasHub.activePeerCount(req.boardId) : 0 }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.ephemeral',
    z.object({
      boardId: z.string().min(1).max(256),
      actorId: z.string().min(1).max(128),
      strokeId: z.string().min(1).max(256),
      tool: z.enum(['pen', 'highlighter', 'line', 'arrow', 'rect', 'ellipse']),
      color: z.string().max(64),
      size: z.number().min(0.5).max(120),
      opacity: z.number().min(0).max(1).optional(),
      author: z.enum(['user', 'ai']).optional(),
      layer: z.enum(['ink', 'grading']).optional(),
      points: z.array(z.array(z.number()).min(3).max(5)).max(2048),
      ended: z.boolean().optional(),
      at: z.number(),
    }),
    async (req) => {
      canvasHub.publishEphemeralStroke(req as unknown as CanvasEphemeralStrokeFrame)
      return { ok: true }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.captureResponse',
    z.object({
      requestId: z.string().min(1).max(128),
      image: z
        .object({
          data: z.string().min(1).max(20_000_000),
          mimeType: z.string().min(1).max(64),
        })
        .nullable(),
    }),
    async (req) => {
      canvasHub.resolveCaptureRequest(req.requestId, req.image)
      return { ok: true }
    },
  )

  registerHandlerWithSchema(
    'ipc:canvas.hub.interaction',
    z.object({
      boardId: z.string().min(1).max(256),
      patch: z.record(z.string(), z.unknown()),
    }),
    async (req) => {
      canvasHub.recordInteraction(req.boardId, req.patch)
      return { ok: true }
    },
  )
}
