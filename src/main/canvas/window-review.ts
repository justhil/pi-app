import { createRequire } from 'node:module'
import { canvasResource } from './canvas-resources'
import { Menu, sharedTexture, type BrowserWindow, type SharedTextureImported } from 'electron'
import type { LiveEnd, ReviewLive } from '@shared/canvas-review'
import { isLocalReviewSurface, type CanvasBoardPayload } from '@shared/canvas-types'
import type { CanvasHub } from './canvas-hub'
import { windowTasks } from './window-task'

interface Target { pid: number; window: number; title: string; app: string; created: string }
interface Lease { offscreen: boolean; width: number; height: number; handle: Buffer; release(): void }
interface Capture { stop(): void; setCompact(compact: boolean): void }
interface NativeCapture {
  windows(): Target[]
  startTask(request: { worker: number; since: number; app: string }, callback: (error: Error | null, frame?: Lease) => void): Capture
  start(source: Target, callback: (error: Error | null, frame?: Lease) => void): Capture
}

const owners = new WeakMap<BrowserWindow, { id: string; resize: (compact: boolean) => void; finish: (why: LiveEnd, takeOver?: boolean) => void }>()

// A live view is a local lease, never a board patch. The renderer supplies neither
// the window handle nor a title pattern. Automatic claims require a one-use Main offer.
export async function windowReview(win: BrowserWindow, hub: CanvasHub, req: ReviewLive): Promise<LiveEnd> {
  const owner = owners.get(win)
  if (req.action === 'stop') {
    if (owner?.id === req.id) owner.finish('stopped', true)
    return 'stopped'
  }
  if (req.action === 'resize') {
    if (owner?.id === req.id) owner.resize(req.compact)
    return 'stopped'
  }
  if (owner) return 'busy'
  if (process.platform !== 'win32' || win.isDestroyed() || !win.isVisible()) return 'unavailable'
  const sender = win.webContents
  const original = hub.getSurface(req.boardId)
  const matches = () => {
    const surface = hub.getSurface(req.boardId)
    return surface && original?.hub && surface.hub?.epoch === original.hub.epoch &&
      surface.hub.instance === original.hub.instance && surface.sessionFile === original.sessionFile &&
      isLocalReviewSurface(surface) && (surface.payload as CanvasBoardPayload).nodes.some(n =>
        n.type === 'review-view' && n.id === req.nodeId && n.review?.source === req.source &&
        n.review.view === req.view && n.review.revision === req.revision)
  }
  if (!original || !matches()) return 'unavailable'
  return new Promise<LiveEnd>(resolve => {
    let capture: Capture | undefined
    let compact = false
    const resize = (small: boolean) => {
      compact = small
      capture?.setCompact(small)
    }
    let menu: Menu | undefined
    let waiting: ReturnType<typeof setTimeout> | undefined
    let done = false
    let received = false
    const stop = () => finish('stopped')
    const task = req.action === 'claim' ? windowTasks.claim(req, original, stop) : undefined
    if (req.action === 'claim' && !task) return resolve('manual')
    const finish = (why: LiveEnd, takeOver = false) => {
      if (done) return
      done = true
      owners.delete(win)
      task?.release(takeOver)
      clearTimeout(waiting)
      unsubscribe()
      win.off('hide', stop).off('minimize', stop).off('closed', stop)
      sender.off('destroyed', stop).off('render-process-gone', stop).off('will-navigate', stop)
      capture?.stop()
      if (menu && !win.isDestroyed()) menu.closePopup(win)
      resolve(why)
    }
    // Local review changes do not enter the remote event stream. Verify membership
    // on delivery as well, and use the renderer teardown for tabs that just lose focus.
    const unsubscribe = hub.subscribe(() => { if (!matches()) stop() })
    owners.set(win, { id: req.id, finish, resize })
    win.once('hide', stop).once('minimize', stop).once('closed', stop)
    sender.once('destroyed', stop).once('render-process-gone', stop).once('will-navigate', stop)
    const frame = async (error: Error | null, lease?: Lease) => {
      if (!lease) return finish(error ? 'failed' : task && !received ? 'manual' : 'closed')
      received = true
      if (done || (task && !task.valid()) || !matches() || sender.isDestroyed() || !win.isVisible()) {
        lease.release()
        return stop()
      }
      clearTimeout(waiting)
      let texture: SharedTextureImported | undefined
      try {
        const { width, height, handle } = lease
        texture = sharedTexture.importSharedTexture({
          textureInfo: { codedSize: { width, height }, pixelFormat: 'bgra', handle: { ntHandle: handle } },
          allReferencesReleased: () => lease.release(),
        })
        await sharedTexture.sendSharedTexture({ frame: sender.mainFrame, importedSharedTexture: texture }, req.id, lease.offscreen)
      } catch {
        if (!texture) lease.release()
        finish('failed')
      } finally {
        texture?.release()
      }
    }
    const choose = async () => {
      const result = await hub.reviews.query(hub, { ...req, mode: 'verify' })
      if (done) return
      if (!result.ok || result.revision !== req.revision || !matches()) return finish('unavailable')
      const native: NativeCapture = createRequire(import.meta.url)(canvasResource('canvas-window.node'))
      const deliver = (err: Error | null, value?: Lease) => { void frame(err, value) }
      if (task) {
        if (!task.valid()) return stop()
        capture = native.startTask(task.request, deliver)
        capture.setCompact(compact)
        waiting = setTimeout(() => finish('failed'), 8000)
        return
      }
      const targets = native.windows().filter(t => req.view === 'Window' || t.app.toLowerCase() === 'blender.exe')
      if (!targets.length) return finish('missing')
      menu = Menu.buildFromTemplate(targets.map(target => ({
        label: (req.view === 'Window' ? target.app + '  ·  ' + target.title : target.title).replaceAll('&', '&&'),
        click: () => {
          if (done || !matches()) return stop()
          try {
            capture = native.start(target, deliver)
            capture.setCompact(compact)
            waiting = setTimeout(() => finish('failed'), 8000)
          } catch { finish('failed') }
        },
      })))
      menu.popup({ window: win, callback: () => { menu = undefined; if (!capture) stop() } })
    }
    void choose().catch(() => finish('unavailable'))
  })
}
