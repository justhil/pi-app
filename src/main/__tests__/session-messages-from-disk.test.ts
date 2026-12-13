import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { clearParsedTimelineBranchCache } from '@shared/session-jsonl-timeline'
import { getActiveDesktopDir, setActiveDirResolvers } from '../../extension-compat/active-dirs'
import { invalidateAdapterCatalog } from '../../extension-compat/adapter-loader'
import { getSessionMessagesFromDisk } from '../session-messages-from-disk'

it('indexes only prompts before the tail on the selected branch, including on a cache hit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-scrubber-'))
  const file = join(dir, 'session.jsonl')
  try {
    const question = (id: string, parentId: string | null, content: string) => ({
      type: 'message', id, parentId, message: { role: 'user', content },
    })
    const rows = [
      { type: 'session', version: 3, id: 'session', cwd: dir },
      question('first', null, '  first\nquestion  '),
      question('abandoned', 'first', 'other branch'),
      { type: 'compaction', id: 'compacted', parentId: 'first', summary: 'summary', firstKeptEntryId: 'first', tokensBefore: 300 },
      question('second', 'compacted', 'x'.repeat(400)),
      question('last', 'second', 'latest'),
    ]
    await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    const page = (offset = 0, leaf?: string) => getSessionMessagesFromDisk(file, offset, 1, leaf, null, dir)
    for (const tail of [await page(), await page()]) {
      expect(tail.items.map((row) => row.sessionEntryId)).toEqual(['last'])
      expect(tail.totalCount).toBe(4)
      expect(tail.olderUserAnchors).toEqual([
        { entryId: 'first', sourceIndex: 0, preview: 'first question' },
        { entryId: 'second', sourceIndex: 2, preview: 'x'.repeat(79) + '…' },
      ])
    }
    expect((await page(1)).olderUserAnchors).toBeUndefined()
    expect((await page(0, 'abandoned')).olderUserAnchors?.map((a) => a.entryId)).toEqual(['first'])
  } finally {
    clearParsedTimelineBranchCache(file)
    await rm(dir, { recursive: true, force: true })
  }
})

it('projects project-declared receipts before paging and invalidates cached rows when the declaration changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-job-history-'))
  const file = join(dir, 'session.jsonl')
  const adapters = join(dir, '.pi', 'desktop', 'adapters')
  const desktop = getActiveDesktopDir()
  setActiveDirResolvers({ desktopDir: () => join(dir, 'desktop') })
  try {
    const entries = [
      { type: 'session', version: 3, id: 'session', cwd: dir },
      { type: 'message', id: 'u', parentId: null, message: { role: 'user', content: 'test' } },
      {
        type: 'custom_message', id: 'job', parentId: 'u', customType: 'build-complete', display: true,
        content: 'build results', details: { id: 'job-1', command: 'npm test', status: 'exited', exitCode: 0 },
      },
      { type: 'message', id: 'a', parentId: 'job', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } },
    ]
    const jsonl = entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n'
    await writeFile(file, jsonl)
    const page = (offset = 0) => getSessionMessagesFromDisk(file, offset, 1, undefined, null, dir)
    expect((await page()).items.map((row) => row.sessionEntryId)).toEqual(['u', 'job', 'a'])
    await mkdir(adapters, { recursive: true })
    await writeFile(join(adapters, 'jobs.json'), JSON.stringify({
      id: 'build-jobs', tier: 'native', match: { names: ['build-jobs'], tools: ['build_run'] },
      statusBar: { protocol: 'background-jobs-v1', tools: ['build_run'], exitMessageTypes: ['build-complete'] },
    }))
    invalidateAdapterCatalog()
    const restored = await page()
    expect(restored.totalCount).toBe(2)
    expect(restored.items.map((row) => row.sessionEntryId)).toEqual(['u', 'a'])
    expect((await page(1)).items.map((row) => row.sessionEntryId)).toEqual(['u'])
    expect(await readFile(file, 'utf8')).toBe(jsonl)
  } finally {
    setActiveDirResolvers({ desktopDir: () => desktop })
    invalidateAdapterCatalog()
    clearParsedTimelineBranchCache(file)
    await rm(dir, { recursive: true, force: true })
  }
})
