import { useCallback } from 'react'
import { executeSlashCommand, isExecutableBuiltin } from './slash-exec'
import { restoreQueuedToComposer } from '@renderer/lib/composer-queue-restore'
import type { WorkspaceFsSearchEntry } from '@shared/ipc-contract'
import type { SlashCommand } from './composer-constants'
import { applyThinkingLevel, nextThinkingLevel } from './thinking-level-actions'
import { useUIStore } from '@renderer/stores/ui-store'
import { matchShortcut, readShortcutBindings } from '@renderer/lib/shortcut-bindings'
import type { EditorCursorAdapter, useComposerInputHistory } from './use-composer-input-history'

export function useComposerKeyDown(opts: {
  editorRef: React.RefObject<HTMLDivElement | null>
  text: string
  attachments: unknown[]
  fileCompletion: {
    show: boolean
    entries: WorkspaceFsSearchEntry[]
    selectedIdx: number
    setSelectedIdx: (fn: (index: number) => number) => void
    acceptSelected: () => void
    dismiss: () => void
  }
  showPopover: boolean
  filteredCommands: SlashCommand[]
  selectedIdx: number
  setSelectedIdx: (fn: (i: number) => number) => void
  showComposerStop: boolean
  isRunning: boolean
  makeAdapter: (el: HTMLElement) => EditorCursorAdapter
  inputHistory: ReturnType<typeof useComposerInputHistory>
  setContent: (plain: string) => void
  clearEditor: () => void
  refreshCommands: () => Promise<void>
  acceptCommand: (cmd: SlashCommand) => void
  dismissSlashToken: () => void
  sendCurrent: (o?: { queue?: 'steer' | 'followUp' }) => Promise<void>
  handleSend: () => Promise<void>
  runComposerAbort: (text: string) => Promise<void>
  promptPolish?: {
    isOverlayOpen: boolean
    isBusy: boolean
    status: string
    trigger: () => Promise<void>
    cancel: () => void
    dismiss: () => void
    accept: () => void
    tryInterceptUndoRedo: (e: React.KeyboardEvent) => boolean
  }
}) {
  return useCallback(
    (e: React.KeyboardEvent) => {
      const {
        editorRef,
        text,
        attachments,
        fileCompletion,
        showPopover,
        filteredCommands,
        selectedIdx,
        setSelectedIdx,
        showComposerStop,
        isRunning,
        makeAdapter,
        inputHistory,
        setContent,
        clearEditor,
        refreshCommands,
        acceptCommand,
        dismissSlashToken,
        sendCurrent,
        handleSend,
        runComposerAbort,
        promptPolish,
      } = opts
      // 输入法正在组词时（含按 Enter 选词的瞬间），交给 IME 处理，不触发补全或发送
      if (e.nativeEvent.isComposing || e.keyCode === 229) return

      // Intercept first Ctrl/⌘+Z immediately after accepting polish to restore exact original segments + chips.
      if (promptPolish?.tryInterceptUndoRedo(e)) {
        return
      }

      // Configurable prompt polish shortcut (default Alt+P).
      if (promptPolish && matchShortcut(e.nativeEvent, readShortcutBindings().promptPolish)) {
        e.preventDefault()
        if (promptPolish.isBusy) promptPolish.cancel()
        else void promptPolish.trigger()
        return
      }

      // Prompt polish overlay keys take priority over aborting the running agent so Esc cancels polish first.
      if (promptPolish?.isOverlayOpen && !fileCompletion.show && !showPopover) {
        if (e.key === 'Escape') {
          e.preventDefault()
          if (promptPolish.isBusy) promptPolish.cancel()
          else promptPolish.dismiss()
          return
        }
        if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && promptPolish.status === 'review_ready') {
          e.preventDefault()
          promptPolish.accept()
          return
        }
      }

      const alt = e.altKey
      // Shift+Tab cycles the thinking level (pi TUI parity) when no completion list is open.
      if (e.key === 'Tab' && e.shiftKey && !alt && !e.ctrlKey && !e.metaKey && !fileCompletion.show && !showPopover) {
        e.preventDefault()
        const { runState } = useUIStore.getState()
        void applyThinkingLevel(nextThinkingLevel(runState.thinkingLevel, runState.availableThinkingLevels))
        return
      }
      if (fileCompletion.show) {
        if (e.key === 'Escape') {
          e.preventDefault()
          fileCompletion.dismiss()
          return
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (fileCompletion.entries.length > 0) {
            const direction = e.key === 'ArrowDown' ? 1 : -1
            fileCompletion.setSelectedIdx(
              (i) =>
                (i + direction + fileCompletion.entries.length) % fileCompletion.entries.length,
            )
          }
          return
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault()
          if (fileCompletion.entries.length > 0) fileCompletion.acceptSelected()
          return
        }
      }
      const completionOpen = fileCompletion.show || showPopover
      if (
        !completionOpen &&
        !alt &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        editorRef.current &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        const adapter = makeAdapter(editorRef.current)
        const handled =
          e.key === 'ArrowUp' ? inputHistory.tryArrowUp(adapter) : inputHistory.tryArrowDown(adapter)
        if (handled) {
          e.preventDefault()
          return
        }
      }
      if (alt && e.key === 'ArrowUp' && !completionOpen) {
        e.preventDefault()
        void restoreQueuedToComposer({ currentText: text, setText: setContent })
        return
      }
      if (e.key === 'Escape' && showComposerStop && !completionOpen) {
        e.preventDefault()
        void runComposerAbort(text)
        return
      }
      if (alt && e.key === 'Enter') {
        e.preventDefault()
        if (text.trim() || attachments.length > 0) {
          if (showComposerStop || isRunning) void sendCurrent({ queue: 'followUp' })
          else void handleSend()
        }
        return
      }
      if (showPopover) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setSelectedIdx((i) => (i + 1) % filteredCommands.length)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setSelectedIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length)
          return
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault()
          const cmd = filteredCommands[selectedIdx]
          if (cmd.category === 'builtin' && isExecutableBuiltin(cmd.name)) {
            clearEditor()
            executeSlashCommand(cmd.name, { refreshCommands })
          } else {
            acceptCommand(cmd)
          }
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          dismissSlashToken()
          return
        }
      }
      // Shift+Enter：不再 preventDefault + 手动插 <br>——手动 DOM 插入会污染 contenteditable 的
      // 原生撤销栈（此后 Ctrl+Z 会整段清空）。让浏览器原生插入 <br>，撤销/重做保持可用。
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (text.trim() || attachments.length > 0) void handleSend()
      }
    },
    [opts],
  )
}