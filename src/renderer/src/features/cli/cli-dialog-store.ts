import { create } from 'zustand'

export type SessionInfo = {
  sessionFile?: string
  sessionId: string
  name?: string | null
  cwd?: string | null
  model?: string | null
  thinkingLevel?: string | null
  userMessages: number
  assistantMessages: number
  toolCalls: number
  totalMessages: number
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
  cost: number
}

export type CliDialog =
  | { kind: 'session-info'; info: SessionInfo }
  | { kind: 'changelog'; version: string; markdown: string }
  | { kind: 'auth'; mode: 'login' | 'logout'; providerId?: string }
  | { kind: 'share'; url: string; gistUrl?: string | null }
  | { kind: 'bug' }

/** The one terminal-pi command dialog shown at a time (/session, /changelog, /login, /share, /bug). */
export const useCliDialogStore = create<{ dialog: CliDialog | null; show: (d: CliDialog) => void; close: () => void }>((set) => ({
  dialog: null,
  show: (dialog) => set({ dialog }),
  close: () => set({ dialog: null }),
}))
