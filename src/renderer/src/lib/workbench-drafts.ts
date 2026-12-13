import { useCallback } from 'react'
import { create } from 'zustand'

// Deliberately renderer-only. Never serialize screenshots, canvas elements or unsent questions.
const useDrafts = create<{ drafts: Map<string, unknown> }>(() => ({ drafts: new Map() }))

export function useWorkbenchDraft<T>(key: string) {
  const draft = useDrafts(s => s.drafts.get(key)) as T | undefined
  const save = useCallback((value: T | undefined) => {
    const drafts = new Map(useDrafts.getState().drafts)
    drafts.delete(key)
    if (value !== undefined && value !== '') drafts.set(key, value)
    if (drafts.size > 12) drafts.delete(drafts.keys().next().value!)
    useDrafts.setState({ drafts })
  }, [key])
  return [draft, save] as const
}
