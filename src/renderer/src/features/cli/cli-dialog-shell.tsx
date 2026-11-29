import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Modal frame for the terminal-pi command dialogs (Esc or a backdrop click closes it). */
export function CliDialogShell({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement | null>(null)
  // Focus moves into the dialog, so keys pressed here are not taken as composer shortcuts.
  useEffect(() => {
    if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus()
  }, [])
  useEffect(() => {
    // Capture phase: the Escape that closes the dialog must not also reach the composer, where a
    // second Escape opens the session tree.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      onClose()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return createPortal(
    <div
      className="overlay-backdrop electron-no-drag fixed inset-0 z-[600] flex items-center justify-center bg-black/40 p-4"
      role="presentation"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={panelRef}
        tabIndex={-1}
        className={`overlay-panel flex outline-none max-h-[85vh] w-full flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-xl ${wide ? 'max-w-2xl' : 'max-w-md'}`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="shrink-0 px-4 pb-2 pt-4 text-[15px] font-semibold text-foreground">
          {title}
        </h2>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
