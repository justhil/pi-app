import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { toast } from 'sonner'
import { Check, Circle, CircleDot, Copy, MessageSquarePlus, RefreshCw, Target, X } from '@renderer/components/icons'
import { quoteOrigin, useCanvasQuoteTarget } from '@renderer/features/composer/workbench-reference'
import { useUIStore } from '@renderer/stores/ui-store'
import { reviewPose, reviewRef, type ReviewPose, type ReviewRef } from '@shared/canvas-review'
import type { CanvasBoardNode, CanvasBoardPayload, CanvasSurface } from '@shared/canvas-types'
import { isCanvasPopoutWindowMode, submitCanvasPromptToAi } from '../canvas-bridge'
import { reviewWheelOwner } from '../canvas-navigation'
import { captureCanvasRectPng, selectCanvasSession, useCanvasStore } from '../canvas-store'
import { Drawing } from './review-drawing'
import { useReviewInput } from './review-input'
import { Table } from './review-table'
import { LiveWindow } from './review-live'
import { currentBoard, ReviewSession } from './review-session'
import './review.css'

const Model = lazy(() => import('./review-assembly'))
const sessions = new Map<string, { session: ReviewSession; users: number }>()

type Props = {
  node: CanvasBoardNode
  surface: CanvasSurface
  expanded?: boolean
  covered?: boolean
  compact?: boolean
  history?: boolean
}

export default function ReviewView(props: Props) {
  const { t } = useTranslation()
  const popout = isCanvasPopoutWindowMode()
  const uiSession = useUIStore(selectCanvasSession)
  const workspace = useUIStore(s => s.currentWorkspace)
  const mirrorSession = useCanvasStore(s => s.mirroredSessionFile)
  const mirrorWorkspace = useCanvasStore(s => s.mirroredWorkspaceRoot)
  const sessionFile = popout ? mirrorSession : uiSession
  const workspaceRoot = popout ? mirrorWorkspace : workspace || null
  const boardId = props.surface.id
  const parsed = reviewRef.safeParse(props.node.review)
  const ref = parsed.data
  const history = props.history === true
  const key = JSON.stringify([workspaceRoot, sessionFile, boardId, ref?.source, ref?.revision, history])
  const [binding, bind] = useState<{ key: string; session: ReviewSession }>()
  const outer = useRef<HTMLDivElement>(null)
  const [visible, show] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(entries => show(entries.some(e => e.isIntersecting)))
    observer.observe(outer.current!)
    return () => observer.disconnect()
  }, [])
  const { source, revision, view } = ref ?? {}
  useLayoutEffect(() => {
    if (!source || !revision || !view) return
    let entry = sessions.get(key)
    if (!entry) {
      const session = new ReviewSession({ boardId, workspaceRoot, sessionFile }, { source, revision, view }, history)
      entry = { session, users: 0 }
      sessions.set(key, entry)
    }
    entry.users++
    const detach = entry.session.attach()
    bind({ key, session: entry.session })
    return () => {
      detach()
      if (!--entry.users) sessions.delete(key)
    }
  }, [key, boardId, sessionFile, workspaceRoot, source, revision, view, history])
  // Keep the single live owner mounted when this very card is expanded. Other covered
  // views must still detach, including a projection behind an expanded static scene.
  const expandingLive = props.covered && (view === 'Blender' || view === 'Window') &&
    (props.surface.payload as CanvasBoardPayload).expandedNodeId === props.node.id
  return <div ref={outer} className="absolute inset-0" data-review-host=""
    onWheel={e => { if (reviewWheelOwner(e.target) === 'tools') e.stopPropagation() }}
    onPointerDown={e => e.stopPropagation()}
    onDoubleClick={e => e.stopPropagation()} onPointerLeave={() => binding?.session.hover()}>
    {!ref ? <span role="alert">{t('canvas:review.invalid')}</span> :
      binding?.key === key && ((visible && !props.covered) || expandingLive) ?
        <ReviewViewport key={JSON.stringify([key, props.node.id, ref.view])} {...props} reference={ref} session={binding.session} /> : null}
  </div>
}

type ViewportProps = Props & { session: ReviewSession; reference: ReviewRef }

/** Live windows retain their portal across expansion and never install static view controls. */
export function ReviewViewport(props: ViewportProps) {
  const { session, reference, node, expanded, covered, compact } = props
  const { t } = useTranslation()
  const view = useStore(session.store, state => state.views.find(v => v.id === reference.view))
  const status = useStore(session.store, state => state.status)
  if (view?.kind === 'window') {
    if (session.history) return <div className="grid h-full place-items-center text-xs text-foreground-secondary">
      {t('canvas:library.liveUnavailable')}
    </div>
    return expanded ? null : <LiveWindow full={covered} compact={compact} session={session}
      reference={reference} nodeId={node.id} status={status} />
  }
  if (covered) return null
  if (!view && status === 'loading') return <div role="status" className="grid h-full place-items-center text-xs text-foreground-secondary">
    {t('canvas:review.loading')}
  </div>
  return <StaticViewport {...props} />
}

function StaticViewport({ node, surface, expanded, session, reference }: ViewportProps) {
  const { t } = useTranslation()
  const { views, selected, hover, status } = useStore(session.store)
  const view = views.find(v => v.id === reference.view)
  const [modelStatus, setModelStatus] = useState<'loading' | 'ready' | 'unsupported'>('loading')
  const state = status !== 'ready' ? status : !view ? 'invalid' : view.kind === 'assembly' || view.kind === 'scene' ? modelStatus : 'ready'
  const [pose, set] = useState<ReviewPose>(() => session.pendingPose(node.id) ?? reviewPose.safeParse(node.reviewPose).data ?? {})
  const persisted = JSON.stringify(node.reviewPose ?? {})
  const latest = useRef(node)
  latest.current = node
  useLayoutEffect(() => session.flushPoses, [session])
  const ink = Boolean(node.strokes?.length)
  useLayoutEffect(() => {
    // A first stroke can land before the wheel debounce. The board now owns the exact frozen frame.
    if (ink) session.discardPose(node.id)
    if (!session.pendingPose(node.id)) set(reviewPose.safeParse(JSON.parse(persisted)).data ?? {})
  }, [persisted, ink, node.id, session])
  const commit = useCallback((next: ReviewPose) => {
    // Canonical field order before painting: flushing a filter must not change the capture identity.
    const normalized = reviewPose.safeParse(next).data
    if (!normalized) return
    set(normalized)
    session.queuePose(node.id, normalized)
  }, [session, node.id])
  const target = useCanvasQuoteTarget(s => s.target)
  useEffect(() => {
    const location = target?.review
    if (!expanded || !location || target.surfaceId !== surface.id || target.expandedNodeId !== node.id || state === 'loading') return
    useCanvasQuoteTarget.setState({ target: null })
    if (state !== 'ready' || location.source !== reference.source || location.revision !== reference.revision || location.view !== reference.view) {
      toast.message(t('canvas:review.stale'))
      return
    }
    const id = location.object
    const exists = !id || views.some(v => {
      if (v.kind === 'drawing') return v.targets.some(target => target.key === id)
      if (v.kind === 'table') return v.rows.some(row => row.key === id)
      if (v.kind === 'assembly' || v.kind === 'scene') return v.parts.some(part => part.key === id)
      return false
    })
    if (!exists) {
      toast.message(t('canvas:review.stale'))
      return
    }
    session.select(id)
    if (!node.strokes?.length) commit(location.pose)
  }, [target, expanded, surface.id, node.id, node.strokes, state, reference, commit, session, t, views])
  const body = useRef<HTMLDivElement>(null)
  const input = useReviewInput(body, !!expanded, session)
  const fixed = ink || !!pose.locked
  const [fw, fh] = (ink && pose.frame) || []
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    if (!fw || !fh) { el.style.transform = ''; return }
    const host = el.parentElement!
    const resize = () => { el.style.transform = 'scale(' + Math.min(host.clientWidth/fw, host.clientHeight/fh) + ')' }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    return () => observer.disconnect()
  }, [fw, fh])
  const table = views.find(v => v.kind === 'table')
  const row = selected ? table?.rows.find(r => r.key === selected) : undefined
  const model = views.find(v => v.kind === 'scene')
  const object = selected ? model?.parts.find(p => p.key === selected) : undefined
  const label = selected ? row?.values[0] ?? object?.name ?? selected :
    hover ? table?.rows.find(r => r.key === hover)?.values[0] ?? hover : undefined
  const title = view?.title || reference.view
  const differentTitle = title.trim().toLowerCase() !== node.title?.trim().toLowerCase()
  const revision = title + ' · ' + reference.revision
  const identity = object && JSON.stringify({ Blender: object.name, node: object.key, type: object.type,
    data: object.data, parent: object.parent, materials: object.materials }).slice(0, 2400)
  const shared = { session, pose, fixed, commit, actions: input.actions }
  const duplicate = () => {
    const board = currentBoard(surface.id)
    if (!board) return
    const id = crypto.randomUUID()
    const x = Math.max(...board.nodes.map(n => (n.x ?? 0) + (n.w ?? 0))) + 24
    useCanvasStore.getState().updateSurface(surface.id, {
      upsertNodes: [{ ...node, id, x, reviewPose: { ...pose, frame: undefined, locked: false }, strokes: [] }],
      focusNodeId: id, expandedNodeId: null,
    })
  }
  const quote = async () => {
    const current = quoteOrigin()
    const el = body.current
    session.flushPoses()
    const frame = el?.dataset.reviewPose
    const inkAtCapture = JSON.stringify(node.strokes ?? [])
    const valid = () => current() && el?.isConnected && el.dataset.reviewPose === frame &&
      el.dataset.reviewStatus === 'ready' && session.store.getState().selected === selected &&
      JSON.stringify(latest.current.strokes ?? []) === inkAtCapture
    if (!el || !await session.verify() || !valid()) return toast.error(t('canvas:review.stale'))
    const rect = el.parentElement!.getBoundingClientRect()
    const stage = el.closest('[data-board-stage]')?.getBoundingClientRect()
    if (!stage || rect.left < stage.left || rect.top < stage.top || rect.right > stage.right || rect.bottom > stage.bottom) {
      return toast.message(t('canvas:review.expandQuote'))
    }
    const overlaps = !expanded && Array.from(document.querySelectorAll('[data-board-node-id]')).some(other => {
      if (other.contains(el) || other.closest('[data-board-stage]') !== el.closest('[data-board-stage]')) return false
      const r = other.getBoundingClientRect()
      return r.right > rect.left && r.bottom > rect.top && r.left < rect.right && r.top < rect.bottom
    })
    if (overlaps) return toast.message(t('canvas:review.expandQuote'))
    const shot = await captureCanvasRectPng(rect, { maxWidth: 1800, format: 'png' })
    if (!shot || !valid() || !await session.verify() || !valid()) return toast.error(t('canvas:review.stale'))
    const excerpt = identity ?? row?.values.join(' · ').slice(0, 1500) ?? selected ?? ''
    const result = await submitCanvasPromptToAi({
      text: [view?.title, reference.revision.slice(0, 12), view?.notice, excerpt].filter(Boolean).join(' · '),
      imageBase64: shot.data, imageMimeType: shot.mimeType, imageName: 'review.png', sendImmediately: false,
      location: { surfaceId: surface.id, title: view?.title ?? surface.title, updatedAt: surface.updatedAt,
        nodeIds: [node.id], expandedNodeId: node.id, strokeIds: node.strokes?.map(s => s.id),
        review: { ...reference, object: selected, pose: reviewPose.parse(pose) } },
    })
    if (result.ok) toast.success(t('canvas:review.quoted'))
    else toast.error(t('common:workbench.unavailable'))
  }
  const hint = !input.active ? t('canvas:review.input.activate') : fixed ? t('canvas:review.input.fixed') :
    view?.kind === 'table' ? t('canvas:review.input.scroll') : t('canvas:review.input.zoom')
  const description = !input.active ? t('canvas:review.input.board') : fixed ? t('canvas:review.input.fixed') :
    view?.kind === 'table' ? t('canvas:review.input.table') : view?.kind === 'drawing' ?
      t('canvas:review.input.drawing') : t('canvas:review.input.model')
  return <div ref={body} data-review-view={reference.view} data-review-status={state} data-review-selection={selected ?? ''}
    role="region" tabIndex={0} aria-label={view?.title ?? reference.view} aria-description={description}
    data-review-active={input.active} {...input.handlers}
    data-review-object={identity}
    data-review-pose={JSON.stringify(pose)} style={{ width: fw ?? '100%', height: fh ?? '100%' }}
    className="rv-body">
    <div className="rv-tools rv-heading" data-review-tools="" role="group" aria-label={title + ' · ' + reference.revision.slice(0, 8)}>
      <span className="rv-input" title={description} aria-label={description}>
        {input.active ? <CircleDot aria-hidden /> : <Circle aria-hidden />}
        <span>{hint}</span>
      </span>
      <div className="rv-context" title={revision}>
        {differentTitle && !label && <span className="truncate">{title}</span>}
        {label && <span className="truncate" title={label}>{label}</span>}
      </div>
      {selected && <>
        <button title={t('canvas:review.focus')} aria-label={t('canvas:review.focus')} onClick={session.focus}><Target /></button>
        <button title={t('canvas:review.clear')} aria-label={t('canvas:review.clear')} onClick={() => {
          body.current?.focus({ preventScroll: true })
          session.select()
        }}><X /></button>
      </>}
      <button aria-pressed={fixed} disabled={ink || !view} className="rv-lock"
        title={fixed ? t('canvas:review.input.fixed') : t('canvas:review.lock')}
        onClick={() => commit({ ...pose, locked: !fixed })}>
        {fixed && <Check aria-hidden />}{t(ink ? 'canvas:review.ink' : 'canvas:review.lock')}
      </button>
      {!session.history && <button title={t('canvas:review.refresh')} aria-label={t('canvas:review.refresh')} disabled={state === 'loading'}
        onClick={() => void session.load(true)}><RefreshCw /></button>}
      {!session.history && <button title={t('canvas:review.copy')} aria-label={t('canvas:review.copy')} disabled={!view} onClick={duplicate}><Copy /></button>}
      <button title={t('canvas:review.quote')} aria-label={t('canvas:review.quote')} data-review-quote="" disabled={state !== 'ready'} onClick={() => void quote()}><MessageSquarePlus /></button>
    </div>
    {state === 'annotated' && !session.history ? <div role="status" data-review-tools="" className="rv-revision">
      <span>{t('canvas:review.keepNote')}</span>
      <button type="button" data-review-new-version="" onClick={() => void session.load(true, 'keep-previous')}>
        {t('canvas:review.newVersion')}
      </button>
    </div> : state !== 'ready' && state !== 'unsupported' && <div role="status">{t('canvas:review.' + state)}</div>}
    {view?.kind === 'drawing' && <Drawing {...shared} view={view} />}
    {view?.kind === 'table' && <Table {...shared} view={view} blender={!!model} />}
    {(view?.kind === 'assembly' || view?.kind === 'scene') && <Suspense fallback={null}>
      <Model {...shared} view={view} onStatus={setModelStatus} />
    </Suspense>}
    {view?.notice && <div className="rv-notice" title={view.notice}>{view.notice}</div>}
    {expanded && !view && state !== 'loading' && <span className="m-auto text-foreground-secondary">{t('canvas:review.stale')}</span>}
  </div>
}
