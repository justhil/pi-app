import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Send, Square, Upload, Plus, Sparkles, Loader2 } from '@renderer/components/icons'
import { COMPOSER_TOOLBAR_ITEMS } from '@shared/ui-customization'
import { formatShortcut, readShortcutBindings } from '@renderer/lib/shortcut-bindings'
import { useUIStore } from '@renderer/stores/ui-store'
import { cn } from '@renderer/lib/utils'
import {
  AttachmentMeta,
  serializeRichInput,
  renderRichTextFromPlain,
  renderRichFromSegments,
  placeCaretAtEnd,
  attachmentChipKey,
  type Segment,
} from './attachments'
import { AttachmentChip } from './attachment-chip'
import { InlineReferenceChip } from './reference-chip'
import { ImageLightbox } from '@renderer/components/ui/image-lightbox'
import { rememberImagePreviewDataUrl } from '@renderer/features/timeline/clipboard-image-chip'
import type { StagedImage } from './attachments'
import { ComposerModelStrip } from './composer-model-strip'
import { ComposerPurgeToggle } from './composer-purge-toggle'
import { ComposerPolishPreview, ComposerPolishUndoBanner } from './composer-polish-preview'
import { usePromptPolish } from './use-prompt-polish'
import { ComposerToolsMenu } from './composer-tools-menu'
import { ComposerMetricsInline } from './composer-metrics-inline'
import { ComposerPendingQueue } from './composer-pending-queue'
import { restoreQueuedToComposer } from '@renderer/lib/composer-queue-restore'
import { ComposerAdapterWidgetHost } from './composer-adapter-widget-host'
import { SuspendedExtensionDialogPill } from '@renderer/features/extension-ui/suspended-dialog-pill'
import { ComposerInlineQuestionnaire } from '@renderer/features/extension-ui/composer-inline-questionnaire'
import { ComposerContextStrip } from './composer-context-strip'
import { useComposerMetrics } from './use-composer-metrics'
import { refreshComposerRunDisplay } from '@renderer/lib/composer-run-display'
import { useComposerInputHistory } from './use-composer-input-history'
import { RichInput, syncRichInputEmpty } from './rich-input'
import { hideAllDelayedTooltips } from './delayed-tooltip'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  applyLiveSnapshotToView,
  fetchWorkerLiveSnapshot,
  isSessionPreviewComposeLocked,
  isViewingWorkerBoundSession,
  composerTurnActive,
} from '@renderer/lib/session-worker-sync'
import { useSessionChrome } from '@renderer/lib/session-chrome'
import { useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import { makeComposerEditorAdapter } from './composer-editor-adapter'
import { useComposerSlash } from './use-composer-slash'
import { ComposerSlashPopover } from './composer-slash-popover'
import { useComposerSend } from './use-composer-send'
import { ComposerCompactionBanner } from './composer-compaction-banner'
import { ComposerRetryBanner, useViewRetryInfo } from './composer-retry-banner'
import { useComposerAttachments } from './use-composer-attachments'
import { useComposerKeyDown } from './use-composer-keydown'
import { useComposerFileSearch } from './use-composer-file-search'
import { ComposerFilePopover } from './composer-file-popover'
import { ComposerAgentActivity } from './composer-agent-activity'
import { isSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import {
  composerDraftContextKey,
  readTransientComposerDraft,
  rememberTransientComposerDraft,
  readTransientComposerImages,
  rememberTransientComposerImages,
} from './composer-transient-draft'

const prewarmedWorkspaces = new Set<string>()

/** Fire-and-forget worker start for a new chat; at most once per workspace per app run. */
function prewarmWorkspaceWorker(workspace: string): void {
  if (prewarmedWorkspaces.has(workspace)) return
  prewarmedWorkspaces.add(workspace)
  void ipcClient.invoke('workspace.ensureWorker', { path: workspace }).catch(() => {
    prewarmedWorkspaces.delete(workspace)
  })
}

export function Composer() {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachmentMeta[]>([])
  // 暂存图片不进入 contenteditable：粘贴图片不产生编辑器 DOM 变更，原生撤销栈保持干净。
  const [stagedImages, setStagedImages] = useState<StagedImage[]>([])
  const stagedImagesRef = useRef<StagedImage[]>([])
  const [previewImage, setPreviewImage] = useState<StagedImage | null>(null)
  const [isDragActive, setIsDragActive] = useState(false)
  const dragDepth = useRef(0)
  const editorRef = useRef<HTMLDivElement>(null)
  const slashPopoverAnchorRef = useRef<HTMLDivElement>(null)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const currentSessionId = useUIStore((s) => s.currentSessionId)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const subagentSessionGroup = useUIStore((s) => s.subagentSessionGroup)
  const workerLiveSnapshot = useUIStore((s) => s.workerLiveSnapshot)
  const ephemeralSandboxDraft = useUIStore((s) => s.ephemeralSandboxDraft)
  const pendingNew = useUIStore((s) => s.pendingNewSessionPlaceholder)
  const draftContextKey = composerDraftContextKey({
    currentWorkspace,
    currentSessionId,
    historySessionFile,
    ephemeralSandboxDraft,
    pendingNewSessionPlaceholder: pendingNew,
  })
  const canCompose = !!currentWorkspace || ephemeralSandboxDraft
  const readOnlySubagentPreview = useMemo(
    () => isSubagentSessionPreview(subagentSessionGroup, historySessionFile),
    [historySessionFile, subagentSessionGroup],
  )
  const sessionPreview = useMemo(
    () =>
      !ephemeralSandboxDraft &&
      !pendingNew &&
      !!historySessionFile &&
      isSessionPreviewComposeLocked(
        historySessionFile,
        workerLiveSnapshot.sessionFile,
        workerLiveSnapshot.status,
        readOnlySubagentPreview,
      ),
    [
      ephemeralSandboxDraft,
      pendingNew,
      historySessionFile,
      workerLiveSnapshot.sessionFile,
      workerLiveSnapshot.status,
      readOnlySubagentPreview,
    ],
  )
  const canSendMessages = canCompose && !sessionPreview
  const extensionDialogOpen = useExtensionUIStore((s) => s.activePending != null)
  const retrying = useViewRetryInfo() != null
  const sessionChrome = useSessionChrome({ extensionDialogOpen, retrying })
  const isRunning = sessionChrome.canStop || sessionChrome.showSpinner
  const showComposerStop = sessionChrome.canStop
  const model = useUIStore((s) => s.runState.model)
  const thinkingLevel = useUIStore((s) => s.runState.thinkingLevel)
  const modelPickerOpen = useUIStore((s) => s.modelPickerOpen)
  const setModelPickerOpen = useUIStore((s) => s.setModelPickerOpen)
  const thinkingPickerOpen = useUIStore((s) => s.thinkingPickerOpen)
  const setThinkingPickerOpen = useUIStore((s) => s.setThinkingPickerOpen)
  const [composerFocused, setComposerFocused] = useState(false)
  const [editorRevision, setEditorRevision] = useState(0)
  const composerPrefill = useUIStore((s) => s.composerPrefill)
  const composerPrefillMode = useUIStore((s) => s.composerPrefillMode)
  const setComposerPrefill = useUIStore((s) => s.setComposerPrefill)
  const metrics = useComposerMetrics()

  useEffect(() => {
    if (!sessionPreview) return
    setModelPickerOpen(false)
    setThinkingPickerOpen(false)
  }, [sessionPreview, setModelPickerOpen, setThinkingPickerOpen])

  const updateFromEditor = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    const { displayText, attachments: atts, segments } = serializeRichInput(el)
    rememberTransientComposerDraft(draftContextKey, segments)
    setText(displayText)
    setAttachments(atts)
    setEditorRevision((revision) => revision + 1)
  }, [draftContextKey])

  useEffect(() => {
    stagedImagesRef.current = stagedImages
  }, [stagedImages])

  /** 同一 path 重复暂存时按 path 合并（缩略图稍后到达则补上 dataUrl）。 */
  const stageImage = useCallback((image: StagedImage) => {
    if (image.dataUrl) rememberImagePreviewDataUrl(image.path, image.dataUrl)
    setStagedImages((prev) => {
      const index = prev.findIndex((item) => item.path === image.path)
      if (index === -1) return [...prev, image]
      const next = [...prev]
      next[index] = { ...prev[index], ...image }
      return next
    })
  }, [])

  const removeStagedImage = useCallback((path: string) => {
    setStagedImages((prev) => prev.filter((item) => item.path !== path))
  }, [])

  useLayoutEffect(() => {
    const el = editorRef.current
    if (!el) return
    const draft = readTransientComposerDraft(draftContextKey)
    renderRichFromSegments(el, draft ?? [])
    syncRichInputEmpty(el)
    const restored = serializeRichInput(el)
    setText(restored.displayText)
    setAttachments(restored.attachments)
    setStagedImages(readTransientComposerImages(draftContextKey) ?? [])
    setPreviewImage(null)
    setEditorRevision((revision) => revision + 1)
    return () => {
      rememberTransientComposerDraft(draftContextKey, serializeRichInput(el).segments)
      rememberTransientComposerImages(draftContextKey, stagedImagesRef.current)
    }
  }, [draftContextKey])

  const setContent = useCallback(
    (plain: string) => {
      const el = editorRef.current
      if (!el) return
      renderRichTextFromPlain(el, plain)
      // Programmatic fill does not fire `input`; force placeholder hide/show.
      syncRichInputEmpty(el)
      updateFromEditor()
      placeCaretAtEnd(el)
    },
    [updateFromEditor],
  )

  const clearEditor = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    renderRichTextFromPlain(el, '')
    syncRichInputEmpty(el)
    hideAllDelayedTooltips()
    setStagedImages([])
    rememberTransientComposerImages(draftContextKey, [])
    polishOnSentOrClearedRef.current?.()
    updateFromEditor()
  }, [draftContextKey, updateFromEditor])

  const polishOnSentOrClearedRef = useRef<(() => void) | null>(null)

  const inputHistory = useComposerInputHistory(currentWorkspace, currentSessionId, setContent)

  const applySegmentsChange = useCallback(
    (next: Segment[]) => {
      const el = editorRef.current
      if (!el) return
      renderRichFromSegments(el, next)
      syncRichInputEmpty(el)
      updateFromEditor()
      placeCaretAtEnd(el)
      el.focus()
    },
    [updateFromEditor],
  )

  const currentSegments = useCallback(
    (): Segment[] => (editorRef.current ? serializeRichInput(editorRef.current).segments : []),
    [],
  )

  const focusEditor = useCallback(() => {
    editorRef.current?.focus()
  }, [])

  const promptPolish = usePromptPolish({
    draftContextKey,
    editorRevision,
    canSendMessages,
    sessionModel: model || null,
    sessionFile: historySessionFile || null,
    workspaceId: currentWorkspace || null,
    stagedImages,
    getCurrentSegments: currentSegments,
    applySegments: applySegmentsChange,
    focusEditor,
  })
  polishOnSentOrClearedRef.current = promptPolish.handleSentOrCleared

  const slash = useComposerSlash(
    text,
    canSendMessages,
    currentSessionId,
    currentWorkspace,
    applySegmentsChange,
    currentSegments,
  )

  const fileSearch = useComposerFileSearch({
    editorRef,
    revision: editorRevision,
    workspaceRoot: currentWorkspace,
    enabled: canSendMessages,
    onAccepted: updateFromEditor,
  })

  const { sendCurrent, handleSend, runComposerAbort, handleAbort } = useComposerSend({
    editorRef,
    text,
    attachments,
    stagedImages,
    setStagedImages,
    updateFromEditor,
    clearEditor,
    setContent,
    inputHistory,
    refreshCommands: slash.refreshCommands,
    showComposerStop,
    isRunning,
  })

  const attachmentHandlers = useComposerAttachments({
    editorRef,
    updateFromEditor,
    canCompose,
    canSendMessages,
    currentWorkspace,
    ephemeralSandboxDraft,
    setIsDragActive,
    dragDepth,
    stageImage,
  })

  useEffect(() => {
    if (composerPrefill == null) return
    const el = editorRef.current
    if (!el) return
    if (composerPrefillMode === 'append') {
      const next = [...serializeRichInput(el).segments]
      const last = next.at(-1)
      if (!last) {
        next.push({ type: 'text', text: composerPrefill })
      } else if (last.type === 'text') {
        next[next.length - 1] = {
          type: 'text',
          text: `${last.text.replace(/\s+$/, '')}\n${composerPrefill}`,
        }
      } else {
        next.push({ type: 'text', text: `\n${composerPrefill}` })
      }
      renderRichFromSegments(el, next)
      syncRichInputEmpty(el)
      updateFromEditor()
      placeCaretAtEnd(el)
    } else {
      setContent(composerPrefill)
    }
    setComposerPrefill(null)
    // Focus after line-ref insert so user can keep typing
    requestAnimationFrame(() => {
      el.focus()
      placeCaretAtEnd(el)
    })
  }, [composerPrefill, composerPrefillMode, setComposerPrefill, setContent])

  useEffect(() => {
    if (!historySessionFile) return
    let cancelled = false
    let tick: number | null = null
    const pull = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      const s = useUIStore.getState()
      // Drop stale polls after user switched sessions
      if (s.historySessionFile !== historySessionFile) return
      void fetchWorkerLiveSnapshot(s.currentWorkspace, historySessionFile)
        .then((snap) => {
          if (cancelled) return
          const now = useUIStore.getState()
          if (now.historySessionFile !== historySessionFile) return
          applyLiveSnapshotToView(historySessionFile, snap, now)
        })
        .catch(() => {})
    }
    const shouldPoll = () => {
      if (typeof document !== 'undefined' && document.hidden) return false
      const s = useUIStore.getState()
      if (s.historySessionFile !== historySessionFile) return false
      return composerTurnActive({
        historySessionFile: s.historySessionFile,
        workerLiveSnapshot: s.workerLiveSnapshot,
        sessionRuntimeRunning: s.sessionRuntimeRunning,
      })
    }
    // Initial pull only when this view might already be running (avoid racing open-session idle reset)
    if (shouldPoll()) pull()
    tick = window.setInterval(() => {
      if (!shouldPoll()) return
      pull()
    }, 2000)
    const onVisibility = () => {
      if (!document.hidden && shouldPoll()) pull()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      if (tick != null) window.clearInterval(tick)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [currentSessionId, historySessionFile])

  useEffect(() => {
    if (!canCompose) return
    if (!currentSessionId || pendingNew || ephemeralSandboxDraft) return
    void refreshComposerRunDisplay()
  }, [canCompose, currentWorkspace, currentSessionId, ephemeralSandboxDraft, pendingNew])

  // First message of a new chat in a project: start the workspace worker while the user types, so
  // sending does not also wait for the worker process + SDK boot (the slowest part of that path).
  const hasDraftText = text.trim().length > 0
  useEffect(() => {
    if (!hasDraftText || !pendingNew || ephemeralSandboxDraft || !currentWorkspace) return
    prewarmWorkspaceWorker(currentWorkspace)
  }, [hasDraftText, pendingNew, ephemeralSandboxDraft, currentWorkspace])

  const handleKeyDown = useComposerKeyDown({
    editorRef,
    text,
    attachments,
    fileCompletion: {
      show: fileSearch.show,
      entries: fileSearch.entries,
      selectedIdx: fileSearch.selectedIdx,
      setSelectedIdx: fileSearch.setSelectedIdx,
      acceptSelected: fileSearch.acceptSelected,
      dismiss: fileSearch.dismiss,
    },
    showPopover: slash.showPopover && !fileSearch.show,
    filteredCommands: slash.filteredCommands,
    selectedIdx: slash.selectedIdx,
    setSelectedIdx: slash.setSelectedIdx,
    showComposerStop,
    isRunning,
    makeAdapter: makeComposerEditorAdapter,
    inputHistory,
    setContent,
    clearEditor,
    refreshCommands: slash.refreshCommands,
    acceptCommand: slash.acceptCommand,
    dismissSlashToken: slash.dismissSlashToken,
    sendCurrent,
    handleSend,
    runComposerAbort,
    promptPolish: {
      isOverlayOpen: promptPolish.isOverlayOpen,
      isBusy: promptPolish.isBusy,
      status: promptPolish.status,
      trigger: () => promptPolish.triggerPolish(),
      cancel: promptPolish.cancelPolish,
      dismiss: promptPolish.dismissPreview,
      accept: promptPolish.acceptPolished,
      tryInterceptUndoRedo: promptPolish.tryInterceptUndoRedo,
    },
  })

  const toolbarOrder = useUIStore((s) => s.uiCustomization?.composerToolbarOrder ?? COMPOSER_TOOLBAR_ITEMS)
  const hasAttachments = attachments.length > 0

  return (
    <div
      data-composer-root
      className="relative min-w-0"
      onDragEnter={attachmentHandlers.handleDragEnter}
      onDragLeave={attachmentHandlers.handleDragLeave}
      onDragOver={attachmentHandlers.handleDragOver}
      onDrop={attachmentHandlers.handleDrop}
    >
      <ComposerFilePopover
        show={fileSearch.show}
        loading={fileSearch.loading}
        anchorRef={slashPopoverAnchorRef}
        entries={fileSearch.entries}
        selectedIdx={fileSearch.selectedIdx}
        setSelectedIdx={fileSearch.setSelectedIdx}
        onAccept={fileSearch.acceptEntry}
      />
      <ComposerSlashPopover
        show={slash.showPopover && !fileSearch.show}
        anchorRef={slashPopoverAnchorRef}
        text={text}
        filteredCommands={slash.filteredCommands}
        argCompletions={slash.argCompletions}
        selectedIdx={slash.selectedIdx}
        setSelectedIdx={slash.setSelectedIdx}
        argIdx={slash.argIdx}
        setArgIdx={slash.setArgIdx}
        commandsSource={slash.commandsSource}
        onAcceptCommand={slash.acceptCommand}
        onAcceptArg={slash.acceptArg}
      />
      <ComposerCompactionBanner />
      <ComposerRetryBanner />
      <ComposerPendingQueue
        canStop={showComposerStop}
        onRetrieve={() => {
          const el = editorRef.current
          const currentText = el ? serializeRichInput(el).displayText : text
          void restoreQueuedToComposer({ currentText, setText: setContent })
          el?.focus()
        }}
        onStopAndEdit={handleAbort}
      />
      {sessionPreview && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200/90">
          <span className="min-w-0 flex-1">{t('composer:subagentPreviewBanner')}</span>
          {workerLiveSnapshot.status === 'running' && (
            <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 font-medium">
              {t('composer:previewBackgroundRunning')}
            </span>
          )}
        </div>
      )}
      <ComposerInlineQuestionnaire />
      <div data-pi-slot="composer-accessory" className="composer-accessory-row flex min-w-0 gap-2">
        <SuspendedExtensionDialogPill />
        <ComposerAdapterWidgetHost />
        <ComposerAgentActivity
          composerAnchorRef={slashPopoverAnchorRef}
          completionPopoverOpen={fileSearch.show || slash.showPopover}
        />
      </div>
      <ComposerContextStrip placement="above" />
      <div
        ref={slashPopoverAnchorRef}
        data-pi-slot="composer-shell"
        data-composer-shell=""
        className={cn(
          'composer-shell relative flex flex-col border',
          sessionPreview && 'opacity-90',
          composerFocused && 'composer-shell-focused',
          isDragActive && 'border-dashed !border-primary/50',
        )}
      >
        <div
          className={cn(
            'composer-drop-overlay pointer-events-none absolute inset-0 z-20 flex items-center justify-center border border-dashed border-brand/35 bg-brand/[0.06] backdrop-blur-[2px]',
            isDragActive && 'is-active',
          )}
          aria-hidden
        >
          <div className="flex flex-col items-center gap-1.5 text-primary/75">
            <Upload className="h-5 w-5 transition-transform duration-[var(--motion-normal)] ease-[var(--motion-ease)]" />
            <span className="text-[12px] font-medium">{t('composer:dropOverlay')}</span>
          </div>
        </div>
        <ComposerPolishPreview
          status={promptPolish.status}
          style={promptPolish.style}
          resolvedModel={promptPolish.resolvedModel}
          previewText={promptPolish.previewText}
          analysisText={promptPolish.analysisText}
          diffTokens={promptPolish.diffTokens}
          showDiff={promptPolish.showDiff}
          recoveredCount={promptPolish.recoveredAnchors.length}
          errorMessage={promptPolish.errorMessage}
          onToggleDiff={() => promptPolish.setShowDiff((v) => !v)}
          onSelectStyle={(nextStyle) => void promptPolish.retryWithStyle(nextStyle)}
          onAccept={promptPolish.acceptPolished}
          onCancel={promptPolish.cancelPolish}
          onDismiss={promptPolish.dismissPreview}
          onRetry={() => void promptPolish.retryWithStyle(promptPolish.style)}
        />
        <ComposerPolishUndoBanner
          visible={promptPolish.canUndoApplied && !promptPolish.isOverlayOpen}
          onUndo={() => {
            promptPolish.undoApplied()
          }}
        />
        {attachments.map((a, index) => a.reference && (
          <InlineReferenceChip key={attachmentChipKey(a, index)} item={{ ...a, reference: a.reference }}
            editor={editorRef} remove={() => attachmentHandlers.removeAttachment(a)} onChange={updateFromEditor} />
        ))}
        {attachments.some(a => !a.reference) && (
          <div data-pi-slot="composer-attachments" className="composer-attachments-strip flex flex-wrap gap-1.5 border-b border-border/25 px-3.5 pb-2.5 pt-2.5">
            {attachments.map((a, index) => {
              if (a.reference) return null
              const staged = a.kind === 'image' ? stagedImages.find((img) => img.path === a.path) : undefined
              return (
                <AttachmentChip
                  key={attachmentChipKey(a, index)}
                  attachment={a}
                  previewSrc={staged?.dataUrl}
                  onPreview={staged?.dataUrl ? () => setPreviewImage(staged) : undefined}
                  onRemove={
                    previewImage?.path === a.path
                      ? undefined
                      : () => {
                          attachmentHandlers.removeAttachment(a)
                          if (staged && !attachments.some((other, idx) => idx !== index && other.path === a.path)) {
                            removeStagedImage(a.path)
                          }
                        }
                  }
                />
              )
            })}
          </div>
        )}
        <div className="relative flex flex-col gap-1 px-2.5 pb-2 pt-2">
          <RichInput
            ref={editorRef}
            onKeyDown={handleKeyDown}
            onPaste={attachmentHandlers.handlePaste}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => {
              inputHistory.onComposerBlur(text)
              fileSearch.dismiss()
              setComposerFocused(false)
            }}
            onInput={() => {
              inputHistory.onUserEdit()
              promptPolish.handleUserTypedInEditor()
              updateFromEditor()
            }}
            placeholder={
              sessionPreview
                ? t('composer:subagentPreviewReadOnly')
                : ephemeralSandboxDraft && !currentWorkspace
                  ? t('composer:firstMsgIsTitle')
                  : canCompose
                    ? t('composer:placeholder')
                    : t('composer:selectProjectFirst')
            }
            disabled={!canSendMessages}
          />
          <div data-pi-slot="composer-toolbar" className="composer-toolbar flex min-h-[30px] items-center gap-1.5">
            {toolbarOrder.map((slotId) => {
              switch (slotId) {
                case 'attach':
                  return (
                    <button
                      key="attach"
                      type="button"
                      data-pi-slot="composer-attach-btn"
                      onClick={attachmentHandlers.pickAttachments}
                      disabled={!canSendMessages}
                      title={t('composer:addFile')}
                      className="composer-toolbar-btn flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-foreground-secondary/70 disabled:opacity-30"
                    >
                      <Plus className="h-[15px] w-[15px]" strokeWidth={2} />
                    </button>
                  )
                case 'tools':
                  return canSendMessages ? <ComposerToolsMenu key="tools" running={isRunning} /> : null
                case 'purge':
                  return canCompose && !readOnlySubagentPreview ? (
                    <ComposerPurgeToggle key="purge" draftContextKey={draftContextKey} running={isRunning} />
                  ) : null
                case 'polish': {
                  const polishShortcut = formatShortcut(readShortcutBindings().promptPolish)
                  const polishDisabled = !canSendMessages || (!text.trim() && !hasAttachments && !promptPolish.isBusy)
                  return canSendMessages ? (
                    <span key="polish" data-pi-slot="composer-polish-wrap" className="inline-flex shrink-0 items-center">
                      <button
                        type="button"
                        data-pi-slot="composer-polish-btn"
                        data-polish-trigger=""
                        aria-busy={promptPolish.isBusy}
                        aria-pressed={promptPolish.isOverlayOpen}
                        disabled={polishDisabled}
                        onClick={() => {
                          if (promptPolish.isBusy) promptPolish.cancelPolish()
                          else void promptPolish.triggerPolish()
                        }}
                        title={`${t('composer:polish.buttonTitle')} (${polishShortcut})`}
                        aria-label={t('composer:polish.buttonTitle')}
                        className={cn(
                          'composer-toolbar-btn flex h-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11.5px] text-foreground-secondary/75 disabled:opacity-30',
                          promptPolish.isOverlayOpen && 'bg-[var(--bg-hover)] text-foreground',
                        )}
                      >
                        {promptPolish.isBusy ? (
                          <Loader2 className="h-[14px] w-[14px] shrink-0 animate-spin" />
                        ) : (
                          <Sparkles className="h-[14px] w-[14px] shrink-0" strokeWidth={1.9} />
                        )}
                        <span data-pi-slot="composer-polish-label" className="whitespace-nowrap">
                          {t('composer:polish.buttonShort')}
                        </span>
                      </button>
                    </span>
                  ) : null
                }
                case 'spacer':
                  return <div key="spacer" data-pi-slot="composer-spacer" className="min-w-1 flex-1" />
                case 'model':
                  return canSendMessages ? (
                    <ComposerModelStrip
                      key="model"
                      model={model}
                      thinkingLevel={thinkingLevel}
                      modelPickerOpen={modelPickerOpen}
                      thinkingPickerOpen={thinkingPickerOpen}
                      onModelClick={() => {
                        setThinkingPickerOpen(false)
                        setModelPickerOpen(!modelPickerOpen)
                      }}
                      onThinkingClick={() => {
                        setModelPickerOpen(false)
                        setThinkingPickerOpen(!thinkingPickerOpen)
                      }}
                    />
                  ) : null
                case 'metrics':
                  return canCompose ? (
                    <ComposerMetricsInline
                      key="metrics"
                      metrics={metrics}
                      isRunning={showComposerStop || isRunning}
                    />
                  ) : null
                default:
                  return null
              }
            })}
            <div data-pi-slot="composer-send-group" className="flex shrink-0 items-center gap-1.5">
              {(() => {
                const hasContent = !!text.trim() || hasAttachments
                if (!showComposerStop) return null
                return (
                  <button
                    type="button"
                    data-pi-slot="composer-stop-btn"
                    onClick={handleAbort}
                    title={t('composer:stop')}
                    aria-label={t('composer:stop')}
                    className={cn(
                      'composer-toolbar-send flex h-8 w-8 items-center justify-center rounded-md',
                      hasContent
                        ? 'text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground'
                        : 'bg-foreground text-background hover:bg-foreground/85',
                    )}
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                )
              })()}
              {(() => {
                const hasContent = !!text.trim() || hasAttachments
                if (showComposerStop && !hasContent) return null
                return (
                  <button
                    type="button"
                    data-pi-slot="composer-send-btn"
                    onClick={handleSend}
                    disabled={(!text.trim() && !hasAttachments) || !canSendMessages}
                    title={showComposerStop ? t('composer:joinQueue') : t('composer:send')}
                    className="composer-toolbar-send composer-send flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-25 disabled:pointer-events-none"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )
              })()}
            </div>
          </div>
        </div>
      </div>
      <ComposerContextStrip placement="below" />
      <ImageLightbox
        src={previewImage?.dataUrl ?? null}
        alt={previewImage?.name}
        onClose={() => setPreviewImage(null)}
      />
    </div>
  )
}
