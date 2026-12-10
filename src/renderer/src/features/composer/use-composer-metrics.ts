import { useEffect, useRef, useState } from 'react'
import { lookupContextWindow } from '@renderer/lib/model-context-window'
import { useUIStore } from '@renderer/stores/ui-store'
import { formatTokens, estTokensFromChars, estTokensFromText } from '@renderer/lib/format-tokens'
import type { ContextRoleSlice } from '@renderer/features/run/context-donut'
import { useSessionContextPreview } from '@renderer/features/context/use-session-context-preview'

/**
 * Running token estimate of the streaming reply. The selector runs on every store update while
 * streaming, so only the newly appended text is counted each time.
 */
const streamTokenCache = { id: null as string | null, len: 0, tokens: 0 }
function streamTokenEstimate(id: string, text: string): number {
  if (streamTokenCache.id !== id || text.length < streamTokenCache.len) {
    streamTokenCache.id = id
    streamTokenCache.len = 0
    streamTokenCache.tokens = 0
  }
  if (text.length > streamTokenCache.len) {
    streamTokenCache.tokens += estTokensFromText(text.slice(streamTokenCache.len))
    streamTokenCache.len = text.length
  }
  return streamTokenCache.tokens
}

export function useComposerMetrics(options?: { enabled?: boolean }) {
  const metricsEnabled = options?.enabled !== false
  const workspace = useUIStore((s) => s.currentWorkspace)
  const model = useUIStore((s) => s.runState.model)
  const usage = useUIStore((s) => s.runState.usage)
  const isRunning = useUIStore((s) => s.runState.status === 'running')
  const streamingId = useUIStore((s) => s.streamingAssistantId)
  // Estimated tokens streamed so far (CJK-aware), so tps is tokens per second, not characters.
  const streamTokens = useUIStore((s) => {
    if (!s.streamingAssistantId) return 0
    // Runs on every store update while streaming; the streaming row sits at the tail.
    for (let index = s.timelineItems.length - 1; index >= 0; index--) {
      const item = s.timelineItems[index]
      if (item.id === s.streamingAssistantId) return streamTokenEstimate(item.id, item.text ?? '')
    }
    return 0
  })

  const { preview: rawContextPreview } = useSessionContextPreview({ enabled: metricsEnabled })
  const contextPreview = rawContextPreview
    ? {
        messageCount: rawContextPreview.messageCount,
        estimatedChars: rawContextPreview.estimatedChars,
        roleBreakdown: rawContextPreview.roleBreakdown as ContextRoleSlice[],
        contextUsage: rawContextPreview.contextUsage,
      }
    : null
  const [catalogContextWindow, setContextWindow] = useState<number | null>(null)
  const [tps, setTps] = useState<number | null>(null)

  const streamRef = useRef({ id: null as string | null, start: 0, lastLen: 0, lastAt: 0 })

  useEffect(() => {
    if (!metricsEnabled || !workspace || !model) {
      setContextWindow(null)
      return
    }
    // Shared model caches: no full catalog round-trip per model change / per consumer.
    let cancelled = false
    void lookupContextWindow(model)
      .then((window) => {
        if (!cancelled) setContextWindow(window)
      })
      .catch(() => {
        if (!cancelled) setContextWindow(null)
      })
    return () => {
      cancelled = true
    }
  }, [metricsEnabled, workspace, model])

  useEffect(() => {
    if (!metricsEnabled) {
      setTps(null)
      return
    }
    const now = performance.now()
    if (!streamingId) {
      streamRef.current = { id: null, start: 0, lastLen: 0, lastAt: 0 }
      // No text streaming (a tool is running, or the turn ended): a stale rate would mislead.
      setTps(null)
      return
    }
    const streamState = streamRef.current
    if (streamState.id !== streamingId) {
      streamState.id = streamingId
      streamState.start = now
      streamState.lastLen = streamTokens
      streamState.lastAt = now
      setTps(null)
      return
    }
    const elapsedSeconds = (now - streamState.lastAt) / 1000
    const deltaTokens = streamTokens - streamState.lastLen
    if (elapsedSeconds >= 0.25 && deltaTokens > 0) {
      const instantRate = deltaTokens / elapsedSeconds
      setTps((previous) => (previous == null ? instantRate : previous * 0.65 + instantRate * 0.35))
      streamState.lastLen = streamTokens
      streamState.lastAt = now
    }
  }, [metricsEnabled, streamingId, streamTokens, isRunning])

  const contextUsage = contextPreview?.contextUsage
  const contextWindow = contextUsage?.contextWindow ?? catalogContextWindow
  const estimatedContextTokens = contextUsage
    ? contextUsage.tokens
    : contextPreview ? estTokensFromChars(contextPreview.estimatedChars) : null
  const contextPercent = contextUsage
    ? contextUsage.percent
    : estimatedContextTokens != null && contextWindow != null && contextWindow > 0
      ? Math.min(100, (estimatedContextTokens / contextWindow) * 100)
      : null

  const cacheHitPercent = (() => {
    if (!usage) return null
    const denominator = usage.input + usage.cacheRead + usage.cacheWrite
    if (denominator <= 0 || (usage.cacheRead <= 0 && usage.cacheWrite <= 0)) return null
    return (usage.cacheRead / denominator) * 100
  })()

  return {
    contextPreview,
    estContextTokens: estimatedContextTokens,
    contextWindow,
    ctxPct: contextPercent,
    cacheHitPct: cacheHitPercent,
    cacheRead: usage?.cacheRead ?? 0,
    cacheWrite: usage?.cacheWrite ?? 0,
    tps,
    formatTokens,
  }
}
