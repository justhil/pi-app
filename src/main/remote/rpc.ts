import { ATTACHMENT_MAX_BYTES, REMOTE_METHODS, isRemoteMethod, roleAllows, type MethodParams, type MethodResult, type RemoteMethod, type Role } from '@shared/remote'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import type { AssetInfo } from './assets'
import type { RemoteCanvasRouter } from './canvas-router'
import { RpcFail } from './errors'
import type { RemoteHostPort } from './host-port'
import type { HubClient, SessionHub } from './session-hub'
import type { RemoteTransferStore } from './transfer-store'
import type { UiRouter } from './ui-router'

/** Folder listings beyond this are cut (the phone shows a search hint instead). */
const FILE_LIST_MAX = 1000

/** Per-connection identity established by the handshake. */
export type RpcCaller = HubClient & {
  deviceId: string
  role: () => Role
  configureLink?: (tier: number, rttMs?: number, patchFlushMs?: number) => { tier: number; patchFlushMs: number }
}

export type RpcContext = {
  port: RemoteHostPort
  hub: SessionHub
  ui: UiRouter
  canvas: RemoteCanvasRouter
  transfers: RemoteTransferStore
  hostId: () => string
  assets: () => AssetInfo[]
  features: string[]
  endpoints?: () => string[]
  allowAllProjects?: () => boolean
}

type Handler<M extends RemoteMethod> = (caller: RpcCaller, params: MethodParams<M>) => Promise<MethodResult<M>>
type HandlerTable = { [M in RemoteMethod]: Handler<M> }

const SEND_DEDUPE_MAX = 500

/**
 * Method dispatch: schema validation → role check → handler. Handlers only talk to the hub,
 * UI router and host port. `turn.send` is idempotent per clientMessageId for the process lifetime.
 */
export class RemoteRpc {
  private readonly sent = new Map<string, Promise<MethodResult<'turn.send'>>>()
  private readonly handlers: HandlerTable

  constructor(private readonly ctx: RpcContext) {
    const { port, hub, ui, canvas, transfers } = ctx
    this.handlers = {
      'host.hello': async (caller) => ({
        hostId: ctx.hostId(),
        hostName: port.hostName(),
        version: port.appVersion(),
        epoch: hub.epoch,
        deviceId: caller.deviceId,
        role: caller.role(),
        features: ctx.features,
        assets: ctx.assets(),
        ...(ctx.endpoints ? { endpoints: ctx.endpoints() } : {}),
      }),
      'project.list': async () => {
        await port.refreshProjects?.()
        const allowAll = ctx.allowAllProjects?.() ?? false
        return {
          projects: port
            .trustedProjects()
            .filter((p) => allowAll || hub.isAllowedProject(p))
            .map((id) => {
              const info = port.projectInfo?.(id) ?? {}
              const folder = id.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || id
              return {
                id,
                name: info.label || folder,
                ...(info.temporary ? { temporary: true } : {}),
                ...(info.branch ? { branch: info.branch } : {}),
                ...(info.repo ? { repo: info.repo } : {}),
              }
            })
            // Temporary chats after real projects.
            .sort((a, b) => Number(!!a.temporary) - Number(!!b.temporary)),
          allowAllProjects: allowAll,
        }
      },
      'host.browseDir': async (_c, p) => {
        if (!ctx.allowAllProjects?.()) throw new RpcFail('forbidden', 'host directory browsing is disabled')
        if (!port.browseHostDir) throw new RpcFail('not_supported', 'host directory browsing unavailable')
        return port.browseHostDir(p.path, p.dotfiles === true)
      },
      'session.watchList': async (caller, p) => {
        await port.refreshProjects?.()
        return { sessions: await hub.watchList(caller, p.projectId) }
      },
      'session.unwatchList': async (caller) => {
        hub.unwatchList(caller)
        return {}
      },
      'session.open': async (caller, p) => hub.open(caller, p.sessionKey, p.cursor),
      'session.close': async (caller, p) => {
        hub.close(caller, p.sessionKey)
        return {}
      },
      'turn.page': async (_c, p) => hub.page(p.sessionKey, p.before, p.limit),
      'turn.toolDetail': async (_c, p) => hub.toolDetail(p.sessionKey, p.toolCallId),
      'turn.send': async (_c, p) => {
        const prior = this.sent.get(p.clientMessageId)
        if (prior) return prior.then((r) => ({ ...r, duplicate: true }))
        const run = (async () => {
          const { entry, projectId } = await hub.authorize(p.sessionKey)
          if (p.canvasBoardId) {
            await canvas.hub.ensureHydrated()
            if (!canvas.hub.canReferenceLiveBoard(p.canvasBoardId, { sessionFile: entry.sessionFile, cwd: projectId })) {
              throw new RpcFail('conflict', 'canvas_reference_changed')
            }
          }
          await port.send(entry.sessionFile, p.text, p.mode, port.sessionCapabilities(entry.sessionFile), projectId, p.agentPurge)
          return { accepted: true as const }
        })()
        this.sent.set(p.clientMessageId, run)
        if (this.sent.size > SEND_DEDUPE_MAX) this.sent.delete(this.sent.keys().next().value as string)
        // A failed send may be retried with the same id.
        run.catch(() => this.sent.delete(p.clientMessageId))
        return run
      },
      'turn.abort': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        // The worker's abort drops its queue: take the texts first so they are not lost.
        const restored = await port.clearQueue(entry.sessionFile).catch(() => [])
        await port.abort(entry.sessionFile)
        return { aborted: true, restored }
      },
      'turn.rewind': async (_c, p) => hub.rewind(p.sessionKey, p.anchor),
      'session.branches': async (_c, p) => hub.branches(p.sessionKey),
      'session.switchBranch': async (_c, p) => hub.switchBranch(p.sessionKey, p.leafId),
      'session.fork': async (_c, p) => hub.fork(p.sessionKey, p.anchor),
      'turn.dequeue': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        return { restored: await port.clearQueue(entry.sessionFile, p.index) }
      },
      'session.create': async (_c, p) => {
        let project: string | undefined
        if (hub.isAllowedProject(p.projectId)) {
          project = port.trustedProjects().find((t) => normalizeSessionFileKey(t) === normalizeSessionFileKey(p.projectId)) ?? p.projectId
        } else if (ctx.allowAllProjects?.()) {
          project = (await port.admitProject?.(p.projectId)) ?? undefined
          if (!project) throw new RpcFail('not_found', 'folder not found')
        } else {
          throw new RpcFail('forbidden', 'project is not allowed')
        }
        const sessionFile = await port.createSession(project)
        if (p.capabilities?.length) {
          const known = new Set(port.capabilityCatalog().map((c) => c.id as string))
          port.setSessionCapabilities(sessionFile, p.capabilities.filter((c) => known.has(c)))
        }
        hub.announceSession(sessionFile, project)
        return { sessionKey: sessionFile }
      },
      'session.rename': async (_c, p) => hub.rename(p.sessionKey, p.title),
      'session.delete': async (_c, p) => hub.deleteSession(p.sessionKey),
      'model.list': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        return port.listModels(entry.sessionFile)
      },
      'model.set': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        return { model: await port.setModel(entry.sessionFile, p.modelId) }
      },
      'attachment.upload': async (_c, p) => {
        const bytes = Buffer.from(p.data, 'base64')
        if (!bytes.length) throw new RpcFail('bad_request', 'empty attachment')
        if (bytes.length > ATTACHMENT_MAX_BYTES) throw new RpcFail('bad_request', 'attachment too large')
        const path = await port.saveAttachment(bytes, p.name, p.mime)
        return { path, name: p.name, size: bytes.length }
      },
      'attachment.get': async (_c, p) => {
        const file = await port.readAttachment(p.path)
        if (!file) throw new RpcFail('not_found', 'attachment not found')
        if (file.bytes.length > ATTACHMENT_MAX_BYTES) throw new RpcFail('bad_request', 'attachment too large')
        return { mime: file.mime, data: Buffer.from(file.bytes).toString('base64') }
      },
      'thinking.set': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        await port.setThinking(entry.sessionFile, p.level)
        return { level: p.level }
      },
      'session.stats': async (_c, p) => {
        const { entry, projectId } = await hub.authorize(p.sessionKey)
        const [context, usage] = await Promise.all([port.contextStats(entry.sessionFile, projectId).catch(() => null), port.sessionUsage(entry.sessionFile).catch(() => null)])
        return { context, usage }
      },
      'command.list': async (_c, p) => {
        const { projectId } = await hub.authorize(p.sessionKey)
        const commands = await port.listCommands(projectId)
        return { commands: commands.map((c) => ({ ...c, description: c.description?.slice(0, 400) })) }
      },
      'review.diff': async (_c, p) => hub.reviewDiff(p.sessionKey, p.scope, p.turnId, p.path),
      'file.list': async (_c, p) => {
        const { projectId } = await hub.authorize(p.sessionKey)
        const r = await port.listDir(projectId, p.path || '.', p.dotfiles === true)
        if (!r) throw new RpcFail('not_found', 'folder not found in the project')
        return { entries: r.entries.slice(0, FILE_LIST_MAX), truncated: r.truncated || r.entries.length > FILE_LIST_MAX }
      },
      'file.search': async (_c, p) => {
        const { projectId } = await hub.authorize(p.sessionKey)
        return { entries: (await port.searchFiles(projectId, p.query)).slice(0, 60) }
      },
      'file.read': async (_c, p) => {
        const { projectId } = await hub.authorize(p.sessionKey)
        if (!port.readFile) throw new RpcFail('not_supported', 'file preview unavailable')
        const r = await port.readFile(projectId, p.path)
        if (!r.ok) throw new RpcFail(r.code, r.message)
        return r.value
      },
      'usage.summary': async (_c, p) => {
        if (!port.usageSummary) throw new RpcFail('not_supported', 'usage summary unavailable')
        return port.usageSummary(p.days ?? 30)
      },
      'capability.list': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        const on = new Set(port.sessionCapabilities(entry.sessionFile))
        return {
          capabilities: port.capabilityCatalog().map((c) => ({
            id: c.id,
            available: c.available,
            ...(c.reason ? { reason: c.reason } : {}),
            promptTokens: c.promptTokens,
            tools: c.tools,
            ...(c.coreTools !== undefined ? { coreTools: c.coreTools } : {}),
            enabled: on.has(c.id),
          })),
        }
      },
      'capability.set': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        if (!port.capabilityCatalog().some((c) => c.id === p.id)) throw new RpcFail('bad_request', 'unknown capability')
        const current = port.sessionCapabilities(entry.sessionFile)
        // Both modes provide the same browser tools. Switching providers must not leave
        // both active or require a separate disable request that can race a reconnect.
        const otherMode = p.id === 'chrome' ? 'browser' : p.id === 'browser' ? 'chrome' : null
        const next = p.on
          ? [...new Set([...current.filter((c) => c !== otherMode), p.id])]
          : current.filter((c) => c !== p.id)
        port.setSessionCapabilities(entry.sessionFile, next)
        port.notifySettingsChanged('capabilities', entry.sessionFile)
        return { enabled: next }
      },
      'purge.get': async (_c, p) => {
        let sessionFile: string | undefined
        if (p.sessionKey) {
          const { entry } = await hub.authorize(p.sessionKey)
          sessionFile = entry.sessionFile
        }
        if (!port.getPurgeState) {
          return { defaultPersonaId: '', defaultMode: 'replace' as const, personas: [] }
        }
        return port.getPurgeState(sessionFile)
      },
      'purge.set': async (_c, p) => {
        const { entry } = await hub.authorize(p.sessionKey)
        if (!port.setPurgeState) throw new RpcFail('not_supported', 'persona switching unavailable')
        return port.setPurgeState(entry.sessionFile, {
          enabled: p.enabled,
          ...(p.personaId ? { personaId: p.personaId } : {}),
          ...(p.mode ? { mode: p.mode } : {}),
        })
      },
      'settings.cacheWarming.get': async () => ({ mode: await port.getCacheWarming() }),
      'settings.cacheWarming.set': async (_c, p) => {
        const mode = await port.setCacheWarming(p.mode)
        port.notifySettingsChanged('cacheWarming')
        return { mode }
      },
      'ui.respond': async (_c, p) => ({ accepted: ui.respond(p) }),
      'ui.cancel': async (_c, p) => ({ accepted: ui.cancel(p.id) }),
      'canvas.list': async (caller, p) => canvas.list(caller, p.sessionKey, p.allSessions === true),
      'canvas.open': async (caller, p) => canvas.open(caller, p.sessionKey, p.boardId, p.cursor),
      'canvas.unwatch': async (caller, p) => {
        canvas.unwatch(caller, p.boardId)
        return {}
      },
      'canvas.create': async (caller, p) => canvas.create(caller, p),
      'canvas.patch': async (caller, p) => canvas.patch(caller, p.sessionKey, p.boardId, p.patch),
      'canvas.close': async (_c, p) => canvas.close(p.sessionKey, p.boardId, p.clearNonPinned),
      'canvas.asset.upload': async (_c, p) => canvas.uploadAsset(p.sessionKey, p.name, p.mime, p.data),
      'canvas.asset.get': async (_c, p) => canvas.getAsset(p.sessionKey, p.path),
      'canvas.ephemeral': async (caller, p) => ({ accepted: canvas.publishEphemeral(caller, p) }),
      'canvas.capture.respond': async (_c, p) => ({ accepted: canvas.respondCapture(p.requestId, p.mime, p.data) }),
      'link.configure': async (caller, p) =>
        caller.configureLink?.(p.tier, p.rttMs, p.patchFlushMs) ?? {
          tier: p.tier,
          patchFlushMs: p.patchFlushMs ?? 60,
        },
      'transfer.uploadChunk': async (caller, p) => transfers.uploadChunk(caller.deviceId, p),
      'transfer.downloadChunk': async (caller, p) => transfers.downloadChunk(caller.deviceId, p),
    }
  }

  async dispatch(caller: RpcCaller, method: string, rawParams: unknown): Promise<unknown> {
    if (!isRemoteMethod(method)) throw new RpcFail('not_supported', `unknown method ${method}`)
    const def = REMOTE_METHODS[method]
    if (!roleAllows(caller.role(), def.role)) throw new RpcFail('forbidden', 'this device is read-only')
    const parsed = def.params.safeParse(rawParams ?? {})
    if (!parsed.success) throw new RpcFail('bad_request', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
    const handler = this.handlers[method] as Handler<typeof method>
    return handler(caller, parsed.data as never)
  }
}
