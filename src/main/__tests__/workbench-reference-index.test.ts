import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MessageEvent } from '@shared/app-events'
import type { ReferenceSpan } from '@shared/workbench-reference'
import { WorkbenchReferenceIndex } from '../workbench-reference-index'

let dir: string
let index: WorkbenchReferenceIndex
const file = () => join(dir, 'index.sqlite')
const sessionFile = 'd:\\demo\\a.jsonl'
const name = 'pi-clipboard-frozen.md'
const prefix = '🔎 review this paragraph '
const answer = 'content not in the index'
const page = 'Page: example.org'
const text = `${prefix}${answer}\n${page}\n/tmp/${name}`
const references: ReferenceSpan[] = [
  { start: prefix.length, end: prefix.length + answer.length, name: 'answer', format: 'text',
    source: { type: 'timeline', entryId: 'm1' } },
  { start: text.indexOf(page), end: text.length, name: 'Page', format: 'document',
    source: { type: 'browser', url: 'https://example.org/', capture: 'page', tabId: 'tab1' } },
]
const row = { type: 'user-message', sessionEntryId: 'entry', text }
const event: MessageEvent = { type: 'message', phase: 'start', role: 'user', workspaceId: 'demo', sessionFile, seq: 1, timestamp: 1, text }
function acknowledge(start: MessageEvent = event) {
  index.observe(start)
  index.observe({ ...start, phase: 'end', text: undefined, sessionEntryId: row.sessionEntryId })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pi-reference-'))
  index = new WorkbenchReferenceIndex(file)
})
afterEach(async () => {
  index.close()
  await rm(dir, { recursive: true, force: true })
})

describe('confirmed reference spans', () => {
  it('restores exact positions after restart, but never on a different session, entry or edited payload', async () => {
    await index.dispatch({ sessionFile, text, references }, async () => acknowledge())
    index.close()
    expect((await readFile(file())).includes('content not in the index')).toBe(false)
    index = new WorkbenchReferenceIndex(file)
    const [result] = index.restore('D:/demo/a.jsonl', [row])
    expect(result).toMatchObject({ text: '🔎 review this paragraph', payloadText: text, segments: [
      { type: 'text', text: '🔎 review this paragraph ' },
      { type: 'file', attachment: { reference: { text: 'content not in the index' } } },
      { type: 'file', attachment: { path: `/tmp/${name}`, reference: { text: 'Page: example.org' } } },
    ] })
    expect(index.restore('D:/demo/b.jsonl', [row])).toEqual([row])
    for (const other of [{ ...row, sessionEntryId: 'other' }, { ...row, text: 'edited' }, { ...row, type: 'assistant-message' }]) {
      expect(index.restore(sessionFile, [other])).toEqual([other])
    }
    expect(index.retainedFiles()).toEqual(new Set([name]))
    index.forget(sessionFile, row.sessionEntryId)
    expect(index.retainedFiles().size).toBe(0)
    expect(index.restore(sessionFile, [row])).toEqual([row])
  })

  it('ignores rejected and cancelled dispatches, and waits for matching queued content', async () => {
    const prompt = { sessionFile, text, references }
    await expect(index.dispatch(prompt, async () => { throw Error('rejected') })).rejects.toThrow('rejected')
    acknowledge()
    await index.dispatch(prompt, async () => {})
    index.clearPending(sessionFile)
    acknowledge()
    await index.dispatch(prompt, async () => {})
    acknowledge({ ...event, sessionFile: '/other.jsonl' })
    acknowledge({ ...event, text: 'other question' })
    expect(index.retainedFiles().size).toBe(0)
    acknowledge()
    expect(index.retainedFiles()).toEqual(new Set([name]))
    index.forget(sessionFile)
    expect(index.retainedFiles().size).toBe(0)
  })
})
