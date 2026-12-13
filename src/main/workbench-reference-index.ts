import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AppEvent } from '@shared/app-events'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import { referenceSpansSchema, type ReferenceSpan } from '@shared/workbench-reference'

type Pending = { session: string; digest: string; spans: ReferenceSpan[]; files: string[]; started: boolean }
type Prompt = { sessionFile?: string; text: string; references?: ReferenceSpan[] }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** Undo only the framing added by segmentsToPromptPayload. Never resolve paths from the live source. */
function unpack(payload: string, spans: ReferenceSpan[]) {
  const segments = []
  const files: string[] = []
  let cursor = 0
  for (const { start, end, name, format, source } of spans) {
    if (start < cursor || end <= start || end > payload.length) return null
    if (start > cursor) segments.push({ type: 'text', text: payload.slice(cursor, start) })
    const body = payload.slice(start, end)
    const split = format === 'text' ? -1 : body.lastIndexOf('\n')
    const path = format === 'text' ? '' : body.slice(split + 1)
    const text = format === 'text' ? body : split < 0 ? '' : body.slice(0, split)
    if (format !== 'text') {
      if (!basename(path).startsWith('pi-clipboard-')) return null
      files.push(basename(path))
    }
    segments.push({ type: 'file', attachment: {
      path, name, kind: format === 'image' ? 'image' : 'file', reference: { source, text, format },
    } })
    cursor = end + Number(payload[end] === '\n')
  }
  if (cursor < payload.length) segments.push({ type: 'text', text: payload.slice(cursor) })
  return { files, segments }
}

/** A desktop-only index, not a second transcript. The SDK's entry and exact payload remain authoritative. */
export class WorkbenchReferenceIndex {
  private pending: Pending[] = []
  private db?: DatabaseSync
  private absent = false

  constructor(private readonly location: () => string) {}

  private open(create = false) {
    if (this.db) return this.db
    if (!create && this.absent) return
    const path = this.location()
    if (!create && !existsSync(path)) {
      this.absent = true
      return
    }
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(path)
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS reference_index (
        session_key TEXT NOT NULL, entry_id TEXT NOT NULL, digest TEXT NOT NULL,
        spans TEXT NOT NULL, files TEXT NOT NULL, PRIMARY KEY (session_key, entry_id)
      ) WITHOUT ROWID`)
    } catch (error) {
      db.close()
      throw error
    }
    this.db = db
    return db
  }

  // The user echo can precede the IPC response. Follow-ups may arrive much later, in a different order.
  async dispatch(req: Prompt, send: () => Promise<void>) {
    if (!req.sessionFile || !req.references?.length) return send()
    const unpacked = unpack(req.text, req.references)
    if (!unpacked) return send()
    const item = { session: normalizeSessionFileKey(req.sessionFile), digest: digest(req.text),
      spans: req.references, files: unpacked.files, started: false }
    this.pending.push(item)
    if (this.pending.length > 128) this.pending.shift()
    try {
      await send()
    } catch (error) {
      this.pending = this.pending.filter(p => p !== item)
      throw error
    }
  }

  observe(event: AppEvent) {
    if (!this.pending.length || event.type !== 'message' || event.role !== 'user' || !event.sessionFile) return
    const session = normalizeSessionFileKey(event.sessionFile)
    if (event.phase === 'start') {
      const hash = digest(event.text ?? '')
      const item = this.pending.find(p => p.session === session && !p.started && p.digest === hash)
      if (item) item.started = true
      return
    }
    if (event.phase !== 'end') return
    const i = this.pending.findIndex(p => p.session === session && p.started)
    if (i < 0) return
    const [item] = this.pending.splice(i, 1)
    if (!event.sessionEntryId) return
    try {
      this.open(true)?.prepare('INSERT OR REPLACE INTO reference_index VALUES (?, ?, ?, ?, ?)')
        .run(session, event.sessionEntryId, item.digest, JSON.stringify(item.spans), JSON.stringify(item.files))
    } catch {
      // A cache fault must not swallow a worker event or cause a successful prompt to be re-sent.
      console.warn('[references] Could not index the confirmed message')
    }
  }

  restore(sessionFile: string, rows: Record<string, unknown>[]) {
    if (!rows.length) return rows
    try {
      const lookup = this.open()?.prepare('SELECT digest, spans FROM reference_index WHERE session_key=? AND entry_id=?')
      if (!lookup) return rows
      const session = normalizeSessionFileKey(sessionFile)
      return rows.map(row => {
        if (row.type !== 'user-message' || typeof row.sessionEntryId !== 'string' || typeof row.text !== 'string') return row
        const found = lookup.get(session, row.sessionEntryId)
        if (!found || typeof found.spans !== 'string' || found.digest !== digest(row.text)) return row
        const spans = referenceSpansSchema.parse(JSON.parse(found.spans))
        const restored = unpack(row.text, spans)
        if (!restored) return row
        const text = restored.segments.map(s => s.text ?? '').join('').trim()
        return { ...row, segments: restored.segments, text, payloadText: row.text }
      })
    } catch {
      return rows
    }
  }

  clearPending(sessionFile: string) {
    const key = normalizeSessionFileKey(sessionFile)
    this.pending = this.pending.filter(p => p.session !== key)
  }

  forget(sessionFile: string, entryId?: string) {
    const session = normalizeSessionFileKey(sessionFile)
    if (!entryId) this.clearPending(session)
    try {
      if (entryId) this.open()?.prepare('DELETE FROM reference_index WHERE session_key=? AND entry_id=?').run(session, entryId)
      else this.open()?.prepare('DELETE FROM reference_index WHERE session_key=?').run(session)
    } catch {
      console.warn('[references] Could not remove the message index')
    }
  }

  /** Called only at startup, before the normal clipboard TTL sweep. A failed read skips that sweep. */
  retainedFiles() {
    const rows = this.open()?.prepare('SELECT DISTINCT value FROM reference_index, json_each(files)').all() ?? []
    return new Set(rows.map(r => String(r.value)))
  }

  close() {
    this.db?.close()
    this.db = undefined
    this.absent = false
    this.pending = []
  }
}

export const workbenchReferences = new WorkbenchReferenceIndex(() => join(app.getPath('userData'), 'workbench-references.sqlite'))
