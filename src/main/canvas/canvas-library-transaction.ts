import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { getCanvasSessionsRoot, serializeBoardFile, sessionScopeSlug } from './canvas-assets'
import type { ReviewSources } from './review-source'

const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const scope = z.object({ sessionFile: z.string().nullable(), workspaceRoot: z.string().nullable() })
const journal = z.object({
  id: z.string().uuid(),
  base: hash.nullable(),
  catalog: hash,
  files: z.array(z.object({
    path: z.string(), owner: z.string().nullable(), previous: hash.optional(), next: hash,
  })),
  grants: z.array(z.object({ ids: z.array(z.string()), from: scope, to: scope })),
})
type Transaction = z.infer<typeof journal>
type FileChange = Transaction['files'][number]

export function isManagedBoard(filePath: string, sessionsRoot?: string, owner?: string | null): boolean {
  if (!isAbsolute(filePath)) return false
  const parts = relative(getCanvasSessionsRoot(sessionsRoot), filePath).split(sep)
  return parts.length === 3 && /^(unscoped|s-[0-9a-f]{16})$/.test(parts[0]) &&
    (owner === undefined || parts[0] === sessionScopeSlug(owner)) &&
    parts[1] === 'boards' && /^[^/\\:]+\.canvas\.json$/i.test(parts[2])
}

async function remove(path: string) {
  await unlink(path).catch(error => { if (!missing(error)) throw error })
}

async function fileHash(path: string): Promise<string | undefined> {
  const stat = await lstat(path).catch(error => {
    if (!missing(error)) throw error
    return null
  })
  if (!stat) return undefined
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new Error('invalid_catalog_file')
  return digest(await readFile(path))
}

export async function readIndex(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/**
 * Keep the v1 document's stable filename while committing it with the catalog.
 * A sibling backup and a small journal survive interruption between the two
 * renames. The published catalog digest alone decides which side to keep.
 */
export class LibraryTransaction {
  private readonly marker: string
  private catalogHash?: string
  private pending?: Transaction

  constructor(private readonly path: string, private readonly sessionsRoot: string | undefined,
    private readonly reviews: ReviewSources) {
    this.marker = path + '.pending'
  }

  private begin() {
    return this.pending ??= { id: randomUUID(), base: this.catalogHash ?? null, catalog: '', files: [], grants: [] }
  }

  get id() { return this.begin().id }

  stage(file: FileChange) {
    this.begin().files.push(file)
  }

  moveGrants(change: Transaction['grants'][number]) {
    const grants = this.begin().grants
    const group = grants.find(g => g.from.sessionFile === change.from.sessionFile && g.to.sessionFile === change.to.sessionFile &&
      g.from.workspaceRoot === change.from.workspaceRoot && g.to.workspaceRoot === change.to.workspaceRoot)
    if (group) group.ids.push(...change.ids)
    else grants.push(change)
  }

  private async check(file: FileChange) {
    if (!isManagedBoard(file.path, this.sessionsRoot, file.owner)) throw new Error('invalid_managed_board')
    const root = getCanvasSessionsRoot(this.sessionsRoot)
    const expected = join(await realpath(root), relative(root, dirname(file.path)))
    if (relative(expected, await realpath(dirname(file.path))) !== '') throw new Error('invalid_managed_board')
  }

  private async finish(tx: Transaction, committed: boolean) {
    if (!committed) {
      for (const { ids, from, to } of tx.grants) await this.reviews.recoverRebind(ids, to, from)
    }
    for (const file of tx.files) {
      await serializeBoardFile(file.path, async () => {
        await this.check(file)
        const sibling = file.path + '.' + tx.id
        const backup = sibling + '.previous'
        if (!committed && file.next !== file.previous) {
          const actual = await fileHash(file.path)
          const previous = await fileHash(backup)
          if (file.previous && (actual === file.next || (!actual && previous))) {
            if (previous !== file.previous) throw new Error('invalid_catalog_backup')
            await rename(backup, file.path)
          } else if (!file.previous && actual === file.next) await remove(file.path)
          else if (previous && actual !== file.previous) throw new Error('board_changed')
        }
        await remove(backup)
        await remove(sibling + '.tmp')
      })
    }
    await remove(this.path + '.' + tx.id + '.tmp')
    await remove(this.marker)
  }

  async load(): Promise<string | null> {
    return serializeBoardFile(this.path, async () => {
      const raw = await readIndex(this.path)
      this.catalogHash = raw === null ? undefined : digest(raw)
      await this.recover()
      return raw
    })
  }

  private async recover() {
    const recovery = await readIndex(this.marker)
    if (recovery === null) return
    const tx = journal.parse(JSON.parse(recovery))
    const committed = tx.catalog === this.catalogHash
    if (!committed && tx.base !== (this.catalogHash ?? null)) throw new Error('unknown_catalog_revision')
    await this.finish(tx, committed)
  }

  async discardStaged() {
    const tx = this.pending
    this.pending = undefined
    if (!tx) return
    for (const { path } of tx.files) await remove(path + '.' + tx.id + '.tmp')
  }

  async commit(raw: string) {
    await serializeBoardFile(this.path, async () => {
      const previous = await readIndex(this.path)
      if ((previous === null ? undefined : digest(previous)) !== this.catalogHash) throw new Error('catalog_changed')
      await this.recover()
      const tx = this.begin()
      tx.catalog = digest(raw)
      const tmp = this.path + '.' + tx.id + '.tmp'
      const markerTmp = this.marker + '.' + tx.id + '.tmp'
      const changes = tx.files.length || tx.grants.length
      let prepared = false
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      try {
        await writeFile(tmp, raw, { flag: 'wx', mode: 0o600 })
        if (changes) {
          await writeFile(markerTmp, JSON.stringify(tx), { flag: 'wx', mode: 0o600 })
          await rename(markerTmp, this.marker)
          prepared = true
          for (const file of tx.files) {
            await serializeBoardFile(file.path, async () => {
              await this.check(file)
              const sibling = file.path + '.' + tx.id
              // Never overwrite a document that another writer replaced.
              if (await fileHash(file.path) !== file.previous) throw new Error('board_changed')
              if (file.previous) await copyFile(file.path, sibling + '.previous')
              await rename(sibling + '.tmp', file.path)
            })
          }
          for (const { ids, from, to } of tx.grants) await this.reviews.recoverRebind(ids, from, to)
        }
        await rename(tmp, this.path)
        this.catalogHash = tx.catalog
        this.pending = undefined
      } catch (error) {
        if (prepared) {
          this.pending = undefined
          await this.finish(tx, false)
        } else {
          await Promise.allSettled([remove(markerTmp), remove(tmp), this.discardStaged()])
        }
        throw error
      }
      if (prepared) {
        // A cleanup error after the commit point leaves the journal for the next
        // load or write. It cannot turn a committed version into a failed one.
        await this.finish(tx, true).catch(() => {})
        const { rememberCanvasBoardWrite } = await import('./canvas-board-files')
        for (const file of tx.files) rememberCanvasBoardWrite(file.path, file.next)
      }
    })
  }
}
