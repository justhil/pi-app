import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { useContextMenuPosition } from '@renderer/features/workspace/context-menu-shared'
import { sendToComposer } from '@renderer/features/browser/browser-composer'
import { getTerminalInstance } from './terminal-instances'

const isMac = () => window.piDesktop?.platform === 'darwin'

/** Right-click menu for one terminal pane: copy, paste, select all, find, clear. */
export function TerminalContextMenu({
  ptyId,
  at,
  readOnly,
  onClose,
}: {
  ptyId: string
  at: { x: number; y: number }
  readOnly: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const panelRef = useRef<HTMLDivElement>(null)
  const pos = useContextMenuPosition(at, panelRef)
  const term = getTerminalInstance(ptyId)?.term
  const selection = term?.hasSelection() ? term.getSelection() : ''
  const mod = isMac() ? '⌘' : 'Ctrl+'

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!panelRef.current?.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  if (!term) return null

  const items: Array<{ id: string; label: string; hint?: string; disabled?: boolean; run: () => void } | 'sep'> = [
    {
      id: 'copy',
      label: t('common:terminal.copy'),
      hint: isMac() ? '⌘C' : 'Ctrl+C',
      disabled: !selection,
      run: () => void navigator.clipboard.writeText(selection),
    },
    {
      id: 'paste',
      label: t('common:terminal.paste'),
      hint: `${mod}V`,
      disabled: readOnly,
      run: () => void navigator.clipboard.readText().then((text) => text && term.paste(text)),
    },
    { id: 'selectAll', label: t('common:terminal.selectAll'), run: () => term.selectAll() },
    'sep',
    {
      id: 'send',
      label: t('common:terminal.sendSelection'),
      disabled: !selection,
      run: () => sendToComposer({ text: `\`\`\`\n${selection.trimEnd()}\n\`\`\`` }),
    },
    {
      id: 'find',
      label: t('common:terminal.find'),
      hint: isMac() ? '⌘F' : 'Ctrl+Shift+F',
      run: () => window.dispatchEvent(new CustomEvent('pi-desktop:terminal-search', { detail: ptyId })),
    },
    { id: 'clear', label: t('common:terminal.clear'), run: () => term.clear() },
  ]

  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      data-testid="terminal-context-menu"
      className="electron-no-drag fixed z-[140] min-w-[200px] rounded-lg border border-border/80 bg-[var(--bg-1,var(--background))] p-1 shadow-lg backdrop-blur-md"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) =>
        item === 'sep' ? (
          <div key={`sep-${i}`} role="separator" className="my-1 h-px bg-border/55" />
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            data-testid={`terminal-ctx-${item.id}`}
            onClick={() => {
              onClose()
              item.run()
              if (item.id !== 'find' && item.id !== 'send') term.focus()
            }}
            className={cn(
              'flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-[12px] leading-4 text-foreground outline-none transition-colors',
              'hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)]',
              item.disabled && 'pointer-events-none opacity-40',
            )}
          >
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.hint ? <span className="shrink-0 text-[11px] text-foreground-tertiary">{item.hint}</span> : null}
          </button>
        ),
      )}
    </div>,
    document.body,
  )
}
