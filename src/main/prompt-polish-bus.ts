/**
 * Central pub/sub event bus in Main for prompt-polish streaming frames coming from either
 * a live Worker slot or the Preview process (Host / WSL / SSH).
 * Keeps WorkerManager / SessionPreviewProcess decoupled from IPC handlers.
 */
import type { PromptPolishErrorCode } from '@shared/prompt-polish-types'

export interface PromptPolishBackendChunk {
  polishId: string
  runner: 'worker' | 'preview'
  phase: 'start' | 'delta' | 'done' | 'error' | 'cancelled'
  delta?: string
  text?: string
  resolvedModel?: string
  code?: PromptPolishErrorCode | string
  message?: string
}

type Listener = (chunk: PromptPolishBackendChunk) => void

const listeners = new Map<string, Listener>()

export function registerPromptPolishListener(polishId: string, listener: Listener): () => void {
  listeners.set(polishId, listener)
  return () => {
    if (listeners.get(polishId) === listener) {
      listeners.delete(polishId)
    }
  }
}

export function dispatchPromptPolishChunk(chunk: PromptPolishBackendChunk): void {
  const listener = listeners.get(chunk.polishId)
  if (!listener) return
  listener(chunk)
}
