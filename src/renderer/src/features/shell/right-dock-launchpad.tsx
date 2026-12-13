import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Folder, Globe, Search, Terminal } from '@renderer/components/icons'
import { normalizeAddressInput } from '@shared/browser-types'
import type { WorkspaceFsSearchEntry } from '@shared/ipc-contract'
import { browserActions } from '@renderer/features/browser/browser-store'
import { terminalActions } from '@renderer/features/terminal/terminal-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import { openWorkspaceRelativePath } from '@renderer/lib/open-workspace-path'
import { useUIStore } from '@renderer/stores/ui-store'
import { cn } from '@renderer/lib/utils'
import { recentDockFiles } from './recent-dock-files'
import type { RightDockTabItem } from './right-dock'

type Choice = RightDockTabItem & { run: () => void; detail?: string }

export function RightDockLaunchpad({ allAvailableTabs, onOpenPanel, onDismiss, overlay }: {
  allAvailableTabs: RightDockTabItem[]
  onOpenPanel: (id: string) => void
  onDismiss: () => void
  overlay: boolean
}) {
  const { t } = useTranslation()
  const workspace = useUIStore(s => s.currentWorkspace)
  const showSearch = useUIStore(s => s.uiCustomization.shellLaunchpadShowSearch)
  const compact = useUIStore(s => s.uiCustomization.shellLaunchpadCompact)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [retry, setRetry] = useState(0)
  const [submitted, setSubmitted] = useState('')
  const [result, setResult] = useState<{ key: string; files: string[]; error?: boolean }>()
  const root = useRef<HTMLDivElement>(null)
  const value = query.trim()
  const explicit = /^(?:https?:\/\/|localhost(?:[:/]|$)|127\.0\.0\.1(?:[:/]|$)|about:blank$)/i.test(value)
  const domain = /^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/.*)?$/i.test(value)
  const can = (id: string) => allAvailableTabs.some(item => item.key === id)
  const search = !!workspace && can('files') && !!value && !explicit
  const key = JSON.stringify([workspace, value, retry])
  const pending = search && result?.key !== key
  const failed = search && result?.key === key && result.error
  useEffect(() => {
    if (!search || !workspace) return
    let active = true
    const timer = window.setTimeout(async () => {
      const response = await ipcClient.invoke('workspace.fs.search', {
        workspaceRoot: workspace, query: value.replace(/\\/g, '/').replace(/^\.\//, ''), maxResults: 18,
      }).catch(() => null)
      if (!active) return
      const entries: WorkspaceFsSearchEntry[] = response?.entries ?? []
      const files = entries.filter(entry => !entry.isDirectory).map(entry => entry.path)
      setResult({ key, files, error: !response?.ok })
    }, 90)
    return () => { active = false; window.clearTimeout(timer) }
  }, [search, workspace, value, key])

  useEffect(() => {
    if (!overlay) return
    const previous = document.activeElement
    root.current?.querySelector<HTMLElement>('input, button')?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && document.activeElement === document.body) previous.focus({ preventScroll: true })
    }
  }, [overlay])
  useEffect(() => { root.current?.querySelector('[data-selected=true]')?.scrollIntoView?.({ block: 'nearest' }) }, [cursor])

  const items: Choice[] = []
  const paths = !value && can('files') ? recentDockFiles(workspace) : search && !pending ? result?.files ?? [] : []
  for (const path of paths) items.push({ key: 'file:' + path, label: path, icon: Folder,
    detail: !value ? t('common:workbench.recent') : undefined, run: () => { if (openWorkspaceRelativePath(path)) onOpenPanel('files') } })
  for (const item of allAvailableTabs) {
    if (!value || (item.label + ' ' + item.key).toLowerCase().includes(value.toLowerCase())) {
      items.push({ ...item, run: () => onOpenPanel(item.key) })
    }
  }
  const terminal = t('common:topbar.terminal')
  if (!value || (terminal + ' terminal').toLowerCase().includes(value.toLowerCase())) {
    items.push({ key: 'terminal', label: terminal, icon: Terminal, run: () => { onDismiss(); terminalActions.setOpen(true) } })
  }
  if ((explicit || domain) && can('browser')) items.push({ key: 'url', icon: Globe,
    label: t('common:panel.launchpadOpenUrl', { url: value }), run: () => {
      onOpenPanel('browser')
      void browserActions.openTab(normalizeAddressInput(value, '')).catch(() => {})
    } })
  const selected = Math.min(cursor, items.length - 1)
  const selectedItem = items[selected]
  useEffect(() => {
    if (submitted !== key || pending) return
    setSubmitted('')
    if (!failed && selectedItem?.key !== 'url') selectedItem?.run()
  }, [key, submitted, pending, failed, selectedItem])
  return <div className="absolute inset-0 z-40 flex flex-col items-center p-2" data-browser-overlay=""
    onPointerDown={e => { if (e.target === e.currentTarget && overlay) onDismiss() }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDismiss() }
      if (!(e.target instanceof HTMLInputElement)) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setCursor(items.length ? (selected + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length : 0)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        if (failed) setRetry(n => n + 1)
        else if (pending) setSubmitted(key)
        else if (selectedItem?.key !== 'url' || explicit) selectedItem?.run()
      }
    }}>
    <div ref={root} data-pi-slot="right-dock-launchpad" role="dialog" aria-label={t('common:panel.newTab')}
      className={cn('flex max-h-full w-full max-w-[520px] flex-col overflow-hidden bg-popover text-popover-foreground', overlay && 'rounded-xl border border-border/70 shadow-lg')}>
      {showSearch && <label className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" value={query}
          onChange={e => { setQuery(e.target.value); setSubmitted(''); setCursor(0) }}
          aria-label={t('common:panel.launchpadSearchPlaceholder')} placeholder={t('common:panel.launchpadSearchPlaceholder')} />
      </label>}
      <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
        {(pending || failed || !items.length) && <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
          {t(pending ? 'common:loading' : failed ? 'common:workbench.failed' : 'common:workbench.empty')}
        </p>}
        {items.map(({ key, label, icon: Icon, run, detail }, i) => <button type="button" key={key} aria-label={label}
          onClick={run} data-selected={selected === i && !pending} className={cn('flex w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] hover:bg-[var(--bg-hover)] focus-visible:ring-1 focus-visible:ring-inset', compact ? 'h-8' : 'h-9', selected === i && !pending && 'bg-[var(--bg-active)]')}>
          {Icon && <Icon className="size-4 shrink-0 text-foreground-secondary" />}<span className="truncate">{label}</span>
          {detail && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{detail}</span>}
        </button>)}
      </div>
    </div>
  </div>
}
