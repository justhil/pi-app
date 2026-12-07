/**
 * State machine hook for Context-Aware Prompt Polish in the Composer.
 *
 * State machine:
 *   idle → gathering_context → streaming → review_ready / error / cancelled
 *                                          └─(accept)→ applied_undo (exact original Segment[] snapshot for 1st Ctrl+Z / Undo btn)
 *
 * Isolation guarantees:
 * - Every request carries a monotonic `polishId` bound to `draftContextKey`.
 * - Switching session/workspace cancels the active backend stream immediately and discards late events.
 * - Editing the draft while gathering/streaming cancels the active polish so user typing always wins.
 * - Never writes to RichInput DOM during streaming (native Chromium undo stack stays intact).
 * - Never auto-sends on accept.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient, onPromptPolishEvent } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import {
  DEFAULT_PROMPT_POLISH_CONFIG,
  normalizePromptPolishConfig,
  type PolishContextMessage,
  type PolishSegment,
  type PromptPolishConfig,
  type PromptPolishErrorCode,
  type PromptPolishStreamEvent,
  type PromptPolishStyle,
} from '@shared/prompt-polish-types'
import {
  classifyPolishInput,
  computeCompactDiff,
  decodePolishedSegments,
  detectDraftLanguage,
  encodePolishDraft,
  renderPolishAnalysisText,
  renderStreamingPreviewText,
  type DecodedPolishResult,
  type DiffToken,
  type EncodedPolishDraft,
} from '@shared/prompt-polish-codec'
import {
  POLISH_MAX_ASSISTANT_MSG_CHARS,
  POLISH_MAX_TURNS,
  POLISH_MAX_USER_MSG_CHARS,
} from '@shared/prompt-polish-prompt'
import type { Segment, StagedImage } from './attachments'

export type PromptPolishStatus =
  | 'idle'
  | 'gathering_context'
  | 'streaming'
  | 'review_ready'
  | 'error'
  | 'cancelled'

export interface PromptPolishUndoSnapshot {
  draftContextKey: string
  beforeSegments: Segment[]
  afterSegments: Segment[]
  /** Editor revision captured right after apply; first Ctrl+Z while revision matches restores exact original segments. */
  appliedRevision: number
}

export interface UsePromptPolishOptions {
  draftContextKey: string
  editorRevision: number
  canSendMessages: boolean
  sessionModel: string | null
  sessionFile: string | null
  workspaceId: string | null
  stagedImages: readonly StagedImage[]
  getCurrentSegments: () => Segment[]
  applySegments: (segments: Segment[]) => void
  focusEditor: () => void
}

export interface UsePromptPolishReturn {
  status: PromptPolishStatus
  style: PromptPolishStyle
  resolvedModel: string
  runner: 'worker' | 'preview' | null
  previewText: string
  analysisText: string
  originalPreviewText: string
  diffTokens: DiffToken[]
  showDiff: boolean
  setShowDiff: React.Dispatch<React.SetStateAction<boolean>>
  recoveredAnchors: string[]
  errorCode: PromptPolishErrorCode | null
  errorMessage: string | null
  canUndoApplied: boolean
  hasRedoApplied: boolean
  isOverlayOpen: boolean
  isBusy: boolean
  triggerPolish: (styleOverride?: PromptPolishStyle) => Promise<void>
  retryWithStyle: (nextStyle: PromptPolishStyle) => Promise<void>
  cancelPolish: () => void
  dismissPreview: () => void
  acceptPolished: () => void
  undoApplied: () => boolean
  redoApplied: () => boolean
  handleUserTypedInEditor: () => void
  handleSentOrCleared: () => void
  tryInterceptUndoRedo: (e: React.KeyboardEvent) => boolean
}

let polishSeq = 0

function cloneSegments(segments: readonly Segment[]): Segment[] {
  return segments.map((seg) =>
    seg.type === 'text'
      ? { type: 'text', text: seg.text }
      : seg.type === 'file'
        ? { type: 'file', attachment: { ...seg.attachment } }
        : { type: 'clipboard-image', path: seg.path, name: seg.name },
  )
}

function segmentsToPreviewText(segments: readonly Segment[]): string {
  return segments
    .map((seg) => {
      if (seg.type === 'text') return seg.text
      if (seg.type === 'clipboard-image') return `@${seg.name || 'image'}`
      const att = seg.attachment
      if (att.kind === 'line-ref' && att.line != null) {
        const range = att.endLine != null && att.endLine !== att.line ? `${att.line}-${att.endLine}` : `${att.line}`
        return `@${att.name || att.path}:${range}`
      }
      return `@${att.name || att.path}`
    })
    .join('')
}

/** Extract recent active-branch messages directly from Renderer timeline items (zero disk I/O). */
export function buildRecentMessagesFromTimeline(items: readonly TimelineItem[]): PolishContextMessage[] {
  const out: PolishContextMessage[] = []
  let pendingTools: string[] = []

  const attachToolsToLastAssistant = () => {
    if (pendingTools.length === 0) return
    const last = out.at(-1)
    if (last && last.role === 'assistant') {
      last.tools = [...(last.tools || []), ...pendingTools].slice(0, 8)
    } else {
      out.push({ role: 'assistant', text: '', tools: pendingTools.slice(0, 8) })
    }
    pendingTools = []
  }

  for (const item of items) {
    if (item.type === 'compaction' && item.text?.trim()) {
      out.push({ role: 'summary', text: item.text.trim().slice(0, 400) })
      continue
    }
    if (item.type === 'user-message') {
      attachToolsToLastAssistant()
      const text = (item.payloadText || item.text || '').trim()
      if (text) out.push({ role: 'user', text: text.slice(0, POLISH_MAX_USER_MSG_CHARS) })
      continue
    }
    if (item.type === 'tool-call') {
      const name = item.toolName || 'tool'
      const args = (item.toolArgs && typeof item.toolArgs === 'object' ? item.toolArgs : null) as
        | Record<string, unknown>
        | null
      const target =
        typeof args?.path === 'string'
          ? args.path
          : typeof args?.file_path === 'string'
            ? args.file_path
            : ''
      const suffix = item.isError ? ':failed' : ''
      pendingTools.push(target ? `${name}(${target})${suffix}` : `${name}${suffix}`)
      continue
    }
    if (item.type === 'assistant-message') {
      const text = (item.text || '').trim()
      const tools = pendingTools.length > 0 ? pendingTools.slice(0, 8) : undefined
      pendingTools = []
      if (text || tools) {
        out.push({
          role: 'assistant',
          text: text.slice(0, POLISH_MAX_ASSISTANT_MSG_CHARS),
          ...(tools ? { tools } : {}),
        })
      }
    }
  }
  attachToolsToLastAssistant()

  const latestSummary = [...out].reverse().find((m) => m.role === 'summary')
  const convo = out.filter((m) => m.role !== 'summary').slice(-(POLISH_MAX_TURNS * 2))
  return latestSummary ? [latestSummary, ...convo] : convo
}

function errorMessageForCode(code: PromptPolishErrorCode, fallback: string): string {
  switch (code) {
    case 'POLISH_NO_AVAILABLE_MODEL':
      return i18n.t('composer:polish.errors.noModel')
    case 'POLISH_MODEL_NOT_FOUND':
      return i18n.t('composer:polish.errors.modelNotFound')
    case 'POLISH_EMPTY_OUTPUT':
      return i18n.t('composer:polish.errors.emptyOutput')
    case 'POLISH_TIMEOUT':
      return i18n.t('composer:polish.errors.timeout')
    case 'POLISH_CANCELLED':
      return i18n.t('composer:polish.errors.cancelled')
    default:
      return fallback || i18n.t('composer:polish.errors.failed')
  }
}

export function usePromptPolish(opts: UsePromptPolishOptions): UsePromptPolishReturn {
  const {
    draftContextKey,
    editorRevision,
    canSendMessages,
    sessionModel,
    sessionFile,
    workspaceId,
    stagedImages,
    getCurrentSegments,
    applySegments,
    focusEditor,
  } = opts

  const [config, setConfig] = useState<PromptPolishConfig>(DEFAULT_PROMPT_POLISH_CONFIG)
  const [status, setStatus] = useState<PromptPolishStatus>('idle')
  const [style, setStyle] = useState<PromptPolishStyle>(DEFAULT_PROMPT_POLISH_CONFIG.defaultStyle)
  const [resolvedModel, setResolvedModel] = useState('')
  const [runner, setRunner] = useState<'worker' | 'preview' | null>(null)
  const [previewText, setPreviewText] = useState('')
  const [analysisText, setAnalysisText] = useState('')
  const [originalPreviewText, setOriginalPreviewText] = useState('')
  const [showDiff, setShowDiff] = useState(false)
  const [decodedResult, setDecodedResult] = useState<DecodedPolishResult | null>(null)
  const [errorCode, setErrorCode] = useState<PromptPolishErrorCode | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [undoSnapshot, setUndoSnapshot] = useState<PromptPolishUndoSnapshot | null>(null)
  const [redoSnapshot, setRedoSnapshot] = useState<PromptPolishUndoSnapshot | null>(null)

  const activePolishIdRef = useRef<string | null>(null)
  const draftContextKeyRef = useRef(draftContextKey)
  draftContextKeyRef.current = draftContextKey
  const editorRevisionRef = useRef(editorRevision)
  editorRevisionRef.current = editorRevision
  const statusRef = useRef<PromptPolishStatus>(status)
  statusRef.current = status

  const planRef = useRef<EncodedPolishDraft | null>(null)
  const originalSegmentsRef = useRef<Segment[]>([])
  const rawStreamRef = useRef('')
  const applyingFromPolishRef = useRef(false)
  const pendingAppliedSnapshotRef = useRef<{
    draftContextKey: string
    beforeSegments: Segment[]
    afterSegments: Segment[]
    kind: 'undo' | 'redo'
  } | null>(null)

  // Load persisted prompt polish config on mount (each trigger also re-reads latest settings).
  useEffect(() => {
    let alive = true
    ipcClient
      .invoke('settings.get', { key: 'promptPolish' })
      .then((res) => {
        if (!alive) return
        const next = normalizePromptPolishConfig(res?.settings?.promptPolish)
        setConfig(next)
        setStyle((cur) => (statusRef.current === 'idle' ? next.defaultStyle : cur))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  // Record exact editorRevision once React flushes after applySegments().
  useLayoutEffect(() => {
    const pending = pendingAppliedSnapshotRef.current
    if (!pending) return
    pendingAppliedSnapshotRef.current = null
    if (pending.draftContextKey !== draftContextKey) return
    const snap: PromptPolishUndoSnapshot = {
      draftContextKey: pending.draftContextKey,
      beforeSegments: pending.beforeSegments,
      afterSegments: pending.afterSegments,
      appliedRevision: editorRevision,
    }
    if (pending.kind === 'undo') {
      setUndoSnapshot(snap)
      setRedoSnapshot(null)
    } else {
      setRedoSnapshot(snap)
      setUndoSnapshot(null)
    }
  }, [draftContextKey, editorRevision])

  const resetOverlayState = useCallback(() => {
    activePolishIdRef.current = null
    planRef.current = null
    rawStreamRef.current = ''
    setStatus('idle')
    setPreviewText('')
    setAnalysisText('')
    setDecodedResult(null)
    setErrorCode(null)
    setErrorMessage(null)
    setShowDiff(false)
  }, [])

  const sendCancelIfActive = useCallback(() => {
    const activeId = activePolishIdRef.current
    activePolishIdRef.current = null
    if (activeId) {
      void ipcClient.invoke('prompt.polish.cancel', { polishId: activeId }).catch(() => undefined)
    }
  }, [])

  // Cross-session & cross-workspace race isolation: switching draftContextKey cancels any in-flight request
  // and clears stale preview / undo snapshots before paint.
  useLayoutEffect(() => {
    sendCancelIfActive()
    resetOverlayState()
    setUndoSnapshot(null)
    setRedoSnapshot(null)
    pendingAppliedSnapshotRef.current = null
  }, [draftContextKey, resetOverlayState, sendCancelIfActive])

  // Cancel in-flight request on unmount.
  useEffect(() => {
    return () => {
      const activeId = activePolishIdRef.current
      if (activeId) {
        void ipcClient.invoke('prompt.polish.cancel', { polishId: activeId }).catch(() => undefined)
      }
    }
  }, [])

  // Window-level Escape capture while the polish overlay is visible so pressing Esc works even when
  // focus sits on the toolbar trigger button or inside the preview panel (and never aborts the main agent).
  useEffect(() => {
    const open = status !== 'idle' && status !== 'cancelled'
    if (!open) return
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      // Let file/slash completion popovers handle Esc first if one happens to be open.
      if (document.querySelector('[data-file-popover], [data-slash-popover]')) return
      e.preventDefault()
      e.stopPropagation()
      sendCancelIfActive()
      resetOverlayState()
      focusEditor()
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [focusEditor, resetOverlayState, sendCancelIfActive, status])

  // Subscribe to Main streaming events with strict (polishId, draftContextKey) token validation.
  useEffect(() => {
    return onPromptPolishEvent((event: PromptPolishStreamEvent) => {
      if (
        !activePolishIdRef.current ||
        event.polishId !== activePolishIdRef.current ||
        event.draftContextKey !== draftContextKeyRef.current
      ) {
        return
      }
      const plan = planRef.current
      if (!plan) return

      if (event.type === 'start') {
        setResolvedModel(event.resolvedModel)
        setRunner(event.runner)
        setStatus('streaming')
        return
      }
      if (event.type === 'delta') {
        rawStreamRef.current += event.delta
        setStatus('streaming')
        setAnalysisText(renderPolishAnalysisText(rawStreamRef.current, plan, true))
        setPreviewText(renderStreamingPreviewText(rawStreamRef.current, plan))
        return
      }
      if (event.type === 'done') {
        activePolishIdRef.current = null
        const fullRaw = event.text || rawStreamRef.current
        const decoded = decodePolishedSegments(fullRaw, plan)
        setResolvedModel(event.resolvedModel)
        setRunner(event.runner)
        setAnalysisText(renderPolishAnalysisText(fullRaw, plan, false))
        if (!decoded.previewText.trim()) {
          setDecodedResult(null)
          setPreviewText('')
          setErrorCode('POLISH_EMPTY_OUTPUT')
          setErrorMessage(errorMessageForCode('POLISH_EMPTY_OUTPUT', ''))
          setStatus('error')
          return
        }
        setDecodedResult(decoded)
        setPreviewText(decoded.previewText)
        setStatus('review_ready')
        return
      }
      if (event.type === 'cancelled') {
        activePolishIdRef.current = null
        resetOverlayState()
        return
      }
      if (event.type === 'error') {
        activePolishIdRef.current = null
        setErrorCode(event.code)
        setErrorMessage(errorMessageForCode(event.code, event.message))
        setStatus('error')
      }
    })
  }, [resetOverlayState])

  const startPolishInternal = useCallback(
    async (segmentsInput: Segment[], styleOverride?: PromptPolishStyle) => {
      if (!canSendMessages) return

      const stagedSummaries = stagedImages.map((img) => ({ name: img.name, path: img.path }))
      const gate = classifyPolishInput(segmentsInput as PolishSegment[], stagedSummaries)
      if (!gate.ok) {
        if (gate.reason === 'slash') toast.info(i18n.t('composer:polish.skipSlash'))
        else if (gate.reason === 'shell') toast.info(i18n.t('composer:polish.skipShell'))
        else if (gate.reason === 'too_short') toast.info(i18n.t('composer:polish.skipTooShort'))
        return
      }

      // Cancel any prior polish stream before allocating a fresh token.
      sendCancelIfActive()

      const polishId = `polish-${Date.now()}-${++polishSeq}`
      const contextKeyAtStart = draftContextKeyRef.current
      const clonedOriginals = cloneSegments(segmentsInput)
      const plan = encodePolishDraft(clonedOriginals as PolishSegment[])
      const language = detectDraftLanguage(plan.encodedText, i18n.language || 'zh')

      activePolishIdRef.current = polishId
      planRef.current = plan
      originalSegmentsRef.current = clonedOriginals
      rawStreamRef.current = ''

      setStyle(styleOverride ?? config.defaultStyle)
      setOriginalPreviewText(segmentsToPreviewText(clonedOriginals))
      setPreviewText('')
      setAnalysisText('')
      setDecodedResult(null)
      setErrorCode(null)
      setErrorMessage(null)
      setShowDiff(false)
      setStatus('gathering_context')

      // Read latest config in case settings changed via Settings page or IPC.
      let effectiveConfig = config
      try {
        const res = await ipcClient.invoke('settings.get', { key: 'promptPolish' })
        effectiveConfig = normalizePromptPolishConfig(res?.settings?.promptPolish)
        setConfig(effectiveConfig)
      } catch {
        /* use cached config */
      }

      if (activePolishIdRef.current !== polishId || draftContextKeyRef.current !== contextKeyAtStart) {
        return
      }

      const resolvedStyle = styleOverride ?? effectiveConfig.defaultStyle
      setStyle(resolvedStyle)

      const timelineItems = useUIStore.getState().timelineItems
      const recentMessages = effectiveConfig.includeContext
        ? buildRecentMessagesFromTimeline(timelineItems)
        : []

      try {
        const startRes = await ipcClient.invoke('prompt.polish.start', {
          polishId,
          draftContextKey: contextKeyAtStart,
          encodedDraft: plan.encodedText,
          anchorLegend: plan.anchorLegend,
          stagedImageNames: stagedImages.map((img) => img.name || img.path),
          language,
          style: resolvedStyle,
          modelOverride: effectiveConfig.model,
          sessionModel: sessionModel || null,
          sessionFile: sessionFile || null,
          workspaceId: workspaceId || null,
          recentMessages,
          includeContext: effectiveConfig.includeContext,
          proseChars: plan.proseChars,
        })
        if (activePolishIdRef.current !== polishId || draftContextKeyRef.current !== contextKeyAtStart) {
          return
        }
        if (startRes && startRes.ok === false) {
          activePolishIdRef.current = null
          const code = (startRes.code as PromptPolishErrorCode) || 'POLISH_FAILED'
          setErrorCode(code)
          setErrorMessage(errorMessageForCode(code, String(startRes.error || '')))
          setStatus('error')
        }
      } catch (error) {
        if (activePolishIdRef.current !== polishId || draftContextKeyRef.current !== contextKeyAtStart) {
          return
        }
        activePolishIdRef.current = null
        setErrorCode('POLISH_FAILED')
        setErrorMessage(error instanceof Error ? error.message : i18n.t('composer:polish.errors.failed'))
        setStatus('error')
      }
    },
    [canSendMessages, config, sendCancelIfActive, sessionFile, sessionModel, stagedImages, workspaceId],
  )

  const triggerPolish = useCallback(
    async (styleOverride?: PromptPolishStyle) => {
      const segments = getCurrentSegments()
      await startPolishInternal(segments, styleOverride)
    },
    [getCurrentSegments, startPolishInternal],
  )

  const retryWithStyle = useCallback(
    async (nextStyle: PromptPolishStyle) => {
      // Retry against the captured original draft (or current editor if idle) so switching styles never compounds drift.
      const baseSegments =
        originalSegmentsRef.current.length > 0 && statusRef.current !== 'idle'
          ? originalSegmentsRef.current
          : getCurrentSegments()
      await startPolishInternal(baseSegments, nextStyle)
    },
    [getCurrentSegments, startPolishInternal],
  )

  const cancelPolish = useCallback(() => {
    sendCancelIfActive()
    resetOverlayState()
    focusEditor()
  }, [focusEditor, resetOverlayState, sendCancelIfActive])

  const dismissPreview = useCallback(() => {
    sendCancelIfActive()
    resetOverlayState()
    focusEditor()
  }, [focusEditor, resetOverlayState, sendCancelIfActive])

  const acceptPolished = useCallback(() => {
    if (statusRef.current !== 'review_ready' || !decodedResult) return
    const before = cloneSegments(originalSegmentsRef.current)
    const after = cloneSegments(decodedResult.segments as Segment[])
    const key = draftContextKeyRef.current

    pendingAppliedSnapshotRef.current = {
      draftContextKey: key,
      beforeSegments: before,
      afterSegments: after,
      kind: 'undo',
    }
    applyingFromPolishRef.current = true
    try {
      applySegments(after)
    } finally {
      applyingFromPolishRef.current = false
    }
    resetOverlayState()
  }, [applySegments, decodedResult, resetOverlayState])

  const undoApplied = useCallback((): boolean => {
    if (!undoSnapshot || undoSnapshot.draftContextKey !== draftContextKeyRef.current) return false
    const before = cloneSegments(undoSnapshot.beforeSegments)
    const after = cloneSegments(undoSnapshot.afterSegments)
    pendingAppliedSnapshotRef.current = {
      draftContextKey: draftContextKeyRef.current,
      beforeSegments: before,
      afterSegments: after,
      kind: 'redo',
    }
    applyingFromPolishRef.current = true
    try {
      applySegments(before)
    } finally {
      applyingFromPolishRef.current = false
    }
    return true
  }, [applySegments, undoSnapshot])

  const redoApplied = useCallback((): boolean => {
    if (!redoSnapshot || redoSnapshot.draftContextKey !== draftContextKeyRef.current) return false
    const before = cloneSegments(redoSnapshot.beforeSegments)
    const after = cloneSegments(redoSnapshot.afterSegments)
    pendingAppliedSnapshotRef.current = {
      draftContextKey: draftContextKeyRef.current,
      beforeSegments: before,
      afterSegments: after,
      kind: 'undo',
    }
    applyingFromPolishRef.current = true
    try {
      applySegments(after)
    } finally {
      applyingFromPolishRef.current = false
    }
    return true
  }, [applySegments, redoSnapshot])

  const handleUserTypedInEditor = useCallback(() => {
    if (applyingFromPolishRef.current) return
    // User typing directly in the editor always wins: cancel active polish so stale deltas never conflict.
    if (statusRef.current === 'gathering_context' || statusRef.current === 'streaming') {
      sendCancelIfActive()
      resetOverlayState()
    } else if (statusRef.current === 'review_ready' || statusRef.current === 'error') {
      resetOverlayState()
    }
    // Typing invalidates redo; keep undoSnapshot available via explicit "Restore original" button until sent/cleared.
    setRedoSnapshot(null)
  }, [resetOverlayState, sendCancelIfActive])

  const handleSentOrCleared = useCallback(() => {
    sendCancelIfActive()
    resetOverlayState()
    setUndoSnapshot(null)
    setRedoSnapshot(null)
    pendingAppliedSnapshotRef.current = null
  }, [resetOverlayState, sendCancelIfActive])

  /**
   * Intercept first Ctrl/⌘+Z immediately after accepting polish (before any manual edits) to restore exact
   * original Segment[] & chips; subsequent edits hand control cleanly back to Chromium's native undo stack.
   */
  const tryInterceptUndoRedo = useCallback(
    (e: React.KeyboardEvent): boolean => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod || e.altKey) return false
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        if (
          undoSnapshot &&
          undoSnapshot.draftContextKey === draftContextKeyRef.current &&
          editorRevisionRef.current === undoSnapshot.appliedRevision
        ) {
          e.preventDefault()
          return undoApplied()
        }
        return false
      }
      if ((key === 'y' && !e.shiftKey) || (key === 'z' && e.shiftKey)) {
        if (
          redoSnapshot &&
          redoSnapshot.draftContextKey === draftContextKeyRef.current &&
          editorRevisionRef.current === redoSnapshot.appliedRevision
        ) {
          e.preventDefault()
          return redoApplied()
        }
      }
      return false
    },
    [redoApplied, redoSnapshot, undoApplied, undoSnapshot],
  )

  const diffTokens: DiffToken[] =
    showDiff && status === 'review_ready'
      ? computeCompactDiff(originalPreviewText, previewText)
      : []

  const isOverlayOpen = status !== 'idle' && status !== 'cancelled'
  const isBusy = status === 'gathering_context' || status === 'streaming'
  const canUndoApplied = !!undoSnapshot && undoSnapshot.draftContextKey === draftContextKey
  const hasRedoApplied = !!redoSnapshot && redoSnapshot.draftContextKey === draftContextKey

  return {
    status,
    style,
    resolvedModel,
    runner,
    previewText,
    analysisText,
    originalPreviewText,
    diffTokens,
    showDiff,
    setShowDiff,
    recoveredAnchors: decodedResult?.recoveredAnchors ?? [],
    errorCode,
    errorMessage,
    canUndoApplied,
    hasRedoApplied,
    isOverlayOpen,
    isBusy,
    triggerPolish,
    retryWithStyle,
    cancelPolish,
    dismissPreview,
    acceptPolished,
    undoApplied,
    redoApplied,
    handleUserTypedInEditor,
    handleSentOrCleared,
    tryInterceptUndoRedo,
  }
}
