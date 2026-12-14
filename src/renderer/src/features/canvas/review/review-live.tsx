import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Monitor, RefreshCw, Square } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useCanvasProjection } from '@renderer/lib/canvas-projection'
import type { LiveEnd, ReviewLive, ReviewRef } from '@shared/canvas-review'
import type { ReviewSession } from './review-session'

const live = (req: ReviewLive): Promise<LiveEnd> => ipcClient.invoke('canvas.review.live', req)

// No generic view toolbar, ready/pose or quote attributes: this is not a frozen review frame.
export function LiveWindow({ session, nodeId, reference, status, compact, full }: {
  full?: boolean
  compact?: boolean
  session: ReviewSession; nodeId: string; reference: ReviewRef; status: string
}) {
  const { t } = useTranslation()
  const [connection, connect] = useState<{ id: string; action: 'choose' | 'claim' }>()
  const id = connection?.id
  const [state, setState] = useState<LiveEnd | 'choosing' | 'connecting' | 'live'>('stopped')
  const [hover, setHover] = useState(false)
  const [offscreen, setOffscreen] = useState(false)
  const offer = useCanvasProjection(s => s.offer)
  // Move the portal host, not the React subtree. Even a static source with no next frame
  // keeps its exact canvas and one lease. The expanded stage is in this board only.
  const home = useRef<HTMLDivElement>(null)
  const [host] = useState(() => document.createElement('div'))
  useLayoutEffect(() => {
    const card = home.current!
    const stage = full ? card.closest('[data-board-stage]')?.querySelector<HTMLElement>('[data-expanded-card-body]') : null
    host.className = 'absolute inset-0'
    const target = stage?.dataset.expandedCardBody === nodeId ? stage : card
    target.append(host)
    return () => host.remove()
  }, [host, full, nodeId])
  const canvas = useRef<HTMLCanvasElement>(null)
  const { view, source, revision } = reference
  const available = window.piDesktop?.platform === 'win32' && !!window.piDesktop.bindWindowReview
  const ready = status === 'ready'
  useLayoutEffect(() => {
    if (!ready || !available || !offer || offer.source !== source || offer.boardId !== session.scope.boardId ||
      offer.nodeId !== nodeId || useCanvasProjection.getState().offer !== offer) return
    useCanvasProjection.setState({ offer: undefined })
    if (document.hidden || connection?.action === 'choose') return
    setState('connecting')
    connect({ action: 'claim', id: offer.id })
  }, [ready, available, offer, session, source, nodeId, connection])
  useLayoutEffect(() => {
    if (!connection || !ready || (view !== 'Blender' && view !== 'Window')) return
    const { id, action } = connection
    const el = canvas.current!
    let listening = true
    const finish = (reason: LiveEnd) => {
      if (!listening) return
      connect(undefined)
      setState(reason)
    }
    const hide = () => { if (document.hidden) finish('stopped') }
    document.addEventListener('visibilitychange', hide)
    let detach: (() => void) | undefined
    try {
      detach = window.piDesktop!.bindWindowReview!(id, (ok, preview) => {
        if (!ok) finish('failed')
        else if (listening) { setOffscreen(!!preview); setState('live') }
      })
      void live({ action, id, nodeId, ...session.scope, view, source, revision })
        .then(finish, () => finish('failed'))
    } catch { finish('unavailable') }
    return () => {
      listening = false
      detach?.()
      document.removeEventListener('visibilitychange', hide)
      el.width = el.height = 0
      delete el.dataset.liveReady
      void live({ action: 'stop', id }).catch(() => {})
    }
  }, [connection, ready, session, nodeId, view, source, revision])
  // A stale file or refresh must never resume capture without a new selection.
  useLayoutEffect(() => {
    if (!ready) { connect(undefined); setState('stopped') }
  }, [ready])
  const started = state === 'live'
  const small = !full && !!compact && !hover
  useLayoutEffect(() => {
    if (id && started) void live({ action: 'resize', id, compact: small }).catch(() => {})
  }, [id, started, small])
  return <div ref={home} className="size-full">{createPortal(
    <div className="rv-body size-full" data-review-live={state}
    data-review-feed={started ? (offscreen ? 'offscreen' : 'window') : undefined}
    data-review-compact={started && small ? '' : undefined}
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
    <div className="rv-tools" data-review-tools="">
      <Monitor className="size-3.5" />
      <strong className="truncate font-medium">{view === 'Window' ? t('canvas:review.live.app') : 'Blender'}</strong>
      <span className="min-w-0 flex-1 truncate text-foreground-secondary">
        {t(!started ? 'canvas:review.live.local' : offscreen ? 'canvas:review.live.offscreen' : 'canvas:review.live.active')}
      </span>
      {id ? <button data-review-stop="" onClick={() => { connect(undefined); setState('stopped') }}>
        <Square className="mr-1" />{t('canvas:review.live.stop')}
      </button> : <button disabled={status === 'loading'} title={t('canvas:review.refresh')}
        aria-label={t('canvas:review.refresh')} onClick={() => void session.load(true)}><RefreshCw /></button>}
    </div>
    <div className="relative flex min-h-0 flex-1 items-center justify-center">
      <canvas className="canvas-hide-on-capture absolute inset-0 size-full object-contain" ref={canvas}
        id={id ? 'review-live-' + id : undefined} aria-label={t('canvas:review.live.active')} />
      {!started && <div data-review-tools="" className="relative flex flex-col items-center gap-2 px-4 text-center">
        {ready && available && !id && <button className="border border-border font-medium" data-review-choose=""
          onClick={() => { setState('choosing'); connect({ id: crypto.randomUUID(), action: 'choose' }) }}>
            {t(view === 'Window' ? 'canvas:review.live.pick' : 'canvas:review.live.choose')}
          </button>}
        <span aria-live="polite" className="text-foreground-secondary">
          {ready ? t('canvas:review.live.' + (!available ? 'unavailable' : state === 'closed' && offscreen ? 'ended' : state)) : t('canvas:review.' + status)}
        </span>
      </div>}
    </div>
  </div>, host)}</div>
}
