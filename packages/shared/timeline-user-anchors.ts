/** Current-branch navigation only. Positions count projected source rows before paging. */
export interface TimelineUserAnchor {
  entryId: string
  sourceIndex: number
  preview: string
}

export function userMessagePreview(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

/** Only prompts not already shipped in the tail. Never send earlier transcript rows or tool output. */
export function olderUserAnchors(rows: readonly Record<string, unknown>[], end: number): TimelineUserAnchor[] {
  const anchors: TimelineUserAnchor[] = []
  for (let i = 0; i < end; i++) {
    const row = rows[i]
    if (row.type !== 'user-message' || typeof row.sessionEntryId !== 'string' || !row.sessionEntryId) continue
    const preview = userMessagePreview(typeof row.text === 'string' ? row.text : '')
    if (preview) anchors.push({ entryId: row.sessionEntryId, sourceIndex: i, preview })
  }
  return anchors
}
