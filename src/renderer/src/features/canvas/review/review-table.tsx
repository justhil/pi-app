import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import type { ReviewTable } from '@shared/canvas-review'
import { ReviewGesture } from './review-input'
import type { ViewProps } from './review-session'

const height = 27
export function Table({ view, session, pose, fixed, commit, blender }: ViewProps & { view: ReviewTable; blender?: boolean }) {
  const { t } = useTranslation()
  const host = useRef<HTMLDivElement>(null)
  const [gesture] = useState(() => new ReviewGesture())
  const dragged = useRef(false)
  const query = pose.filter ?? ''
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? view.rows.filter(row => row.values.some(v => v.toLowerCase().includes(q))) : view.rows
  }, [view, query])
  const { selected, hover, focus } = useStore(session.store)
  const [count, setCount] = useState(40)
  const [cursor, setCursor] = useState(0)
  const requestedRow = useRef<number>()
  const first = (scroll: number) => Math.max(0, Math.min(rows.length - count, Math.floor(scroll / height) - 5))
  const start = first(pose.scroll?.[1] ?? 0)
  const firstVisible = Math.max(start, Math.ceil((pose.scroll?.[1] ?? 0) / height))
  const tabStop = Math.min(rows.length - 1, start + count - 1, Math.max(firstVisible, cursor))
  useLayoutEffect(() => {
    const el = host.current!
    const observer = new ResizeObserver(() => setCount(Math.ceil(el.clientHeight / height) + 12))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const [x,y] = pose.scroll ?? [0,0]
    const el = host.current!
    if (Math.abs(el.scrollTop-y) > 1 || Math.abs(el.scrollLeft-x) > 1) el.scrollTo(x,y)
  }, [pose.scroll])
  // Home/End and page navigation may target a row that is not mounted.
  // Keep keyboard focus inside this viewport until its new slice is ready.
  useLayoutEffect(() => {
    const requested = requestedRow.current
    if (requested === undefined) return
    const el = host.current
    const target = el?.querySelector<HTMLElement>('[data-review-row="' + requested + '"]')
    if (!el || !target) return
    requestedRow.current = undefined
    if (el === document.activeElement) target.focus({ preventScroll: true })
  }, [start, count, cursor, rows])
  const focusRow = (position: number) => {
    const el = host.current
    if (!el || !rows.length) return
    const next = Math.max(0, Math.min(rows.length - 1, position))
    const top = next * height, bottom = top + 2 * height
    if (fixed && (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight)) return
    const target = el.querySelector<HTMLElement>('[data-review-row="' + next + '"]')
    requestedRow.current = target ? undefined : next
    ;(target ?? el).focus({ preventScroll: true })
    if (top < el.scrollTop) el.scrollTop = top
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight
    setCursor(next)
    if (!target) commit({ ...pose, scroll: [el.scrollLeft, el.scrollTop] })
  }
  const seen = useRef(focus)
  useEffect(() => {
    if (!focus || focus === seen.current) return
    seen.current = focus
    const i = view.rows.findIndex(row => row.key === focus.key)
    if (fixed || i < 0) return
    commit({ ...pose, filter: undefined, scroll: [0, Math.max(0, i * height - (host.current?.clientHeight ?? 0) / 2 + height)] })
  }, [focus, view, commit, pose, fixed])
  return <>
    <div className="rv-tools" data-review-tools="">
      <input type="search" className="min-w-0 flex-1 select-text bg-transparent focus-visible:outline-offset-1" disabled={fixed}
        aria-label={t('canvas:review.search')} placeholder={t('canvas:review.search')} value={query}
        maxLength={256} onChange={e => {
          setCursor(0)
          requestedRow.current = undefined
          commit({ ...pose, filter: e.target.value, scroll: [0, 0] })
        }} onKeyDown={e => {
          if (!rows.length || e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key !== 'ArrowDown' && e.key !== 'Enter') return
          e.preventDefault()
          focusRow(0)
          if (e.key === 'Enter') session.select(rows[0].key)
        }} />
      <span className="tabular-nums">{rows.length} / {view.rows.length}</span>
    </div>
    <div ref={host} data-review-scroll={!fixed || undefined} tabIndex={-1}
      className="studio-thin-scroll min-h-0 flex-1 overscroll-contain" style={{ overflow: fixed ? 'hidden' : 'auto' }}
      onPointerDown={e => {
        if (e.pointerType !== 'touch' || e.isPrimary) gesture.cancel(null)
        dragged.current = !gesture.begin(e)
      }}
      onPointerMove={e => { if (gesture.move(e)) dragged.current = true }}
      onPointerUp={e => { dragged.current = !gesture.end(e) }}
      onPointerCancel={() => { gesture.cancel(null); dragged.current = true }}
      onPointerLeave={e => {
        if (gesture.has(e.pointerId)) { gesture.cancel(null); dragged.current = true }
      }}
      onClickCapture={e => {
        if (e.detail && dragged.current) { e.preventDefault(); e.stopPropagation() }
      }}
      onScroll={e => {
        const el = e.currentTarget
        if (fixed) {
          const [x, y] = pose.scroll ?? [0, 0]
          if (el.scrollLeft !== x || el.scrollTop !== y) el.scrollTo(x, y)
          return
        }
        // A recycled row must not take focus (and the rest of the wheel gesture) out of the table.
        const focused = document.activeElement?.closest<HTMLElement>('[data-review-row]')
        const next = first(el.scrollTop)
        if (focused && el.contains(focused)) {
          const index = Number(focused.dataset.reviewRow)
          if (index < next || index >= next + count) el.focus({ preventScroll: true })
        }
        commit({ ...pose, scroll: [el.scrollLeft, el.scrollTop] })
      }}>
      <table className="rv-table" aria-label={view.title} aria-rowcount={rows.length + 1}>
        <thead><tr>{view.columns.map((label,i) => <th key={i}>{blender ? t('canvas:review.live.columns.' + label) : label}</th>)}</tr></thead>
        <tbody>
          <tr aria-hidden style={{ height: start * height }} />
          {rows.slice(start, start+count).map((row, index) => <tr key={row.key} data-review-row={start + index}
            aria-rowindex={start + index + 2} aria-selected={row.key === selected}
            data-hover={hover === row.key || undefined} tabIndex={start + index === tabStop ? 0 : -1}
            onFocus={() => setCursor(start + index)} onPointerEnter={() => session.hover(row.key)}
            onPointerLeave={() => session.hover()} onClick={() => session.select(row.key)} onKeyDown={e => {
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); session.select(row.key) }
              const at = start + index
              const page = Math.max(1, Math.floor((host.current?.clientHeight ?? 0) / height) - 1)
              const destination = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 :
                e.key === 'PageDown' ? at + page : e.key === 'PageUp' ? at - page :
                  e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : undefined
              if (destination !== undefined) {
                e.preventDefault()
                focusRow(destination)
              }
            }}>
            {row.values.map((v,i) => <td key={i} title={v}>
              {i === row.values.length-1 && row.links?.length ? row.links.map((link,j) => link.key ? (
                <button type="button" key={j} tabIndex={start + index === tabStop ? 0 : -1} aria-pressed={link.key === selected}
                  onClick={e => { e.stopPropagation(); session.select(link.key) }}
                  onPointerEnter={() => session.hover(link.key)} onPointerLeave={() => session.hover(row.key)}>{link.label}</button>
              ) : <span className="px-1 text-foreground-secondary" title={t('canvas:review.unlinked')} key={j}>{link.label}</span>) : v}
            </td>)}
          </tr>)}
          <tr aria-hidden style={{ height: Math.max(0, rows.length-start-count) * height }} />
        </tbody>
      </table>
      {!rows.length && <p className="p-3 text-foreground-secondary">{t('canvas:review.input.empty')}</p>}
    </div>
  </>
}
