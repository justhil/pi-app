import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { REVIEW_LIMIT, reviewRef, windowSelector } from '@shared/canvas-review'
import { serializeBoardFile } from './canvas-assets'

const digest = reviewRef.shape.revision
const grantSchema = z.object({
  boardId: z.string(), workspaceRoot: z.string().nullable(), sessionFile: z.string().nullable(),
  path: z.string().nullable(), selector: windowSelector.optional(),
  // A pre-history grant has a path but no revision. Never look up an object by a board-supplied digest.
  revision: digest.optional(),
}).refine(g => g.path === null ? !g.revision : !g.selector)
export type ReviewGrant = z.infer<typeof grantSchema>
export interface GrantWrite {
  source: string
  grant: ReviewGrant
  bytes?: Buffer
  previous?: ReviewGrant
}
interface StorageEntry { key: string; bytes: number; boardIds: string[] }
interface Measured extends StorageEntry { path: string; stamp: string; object: boolean }
export interface ReviewStorage {
  bytes: number
  reclaimableBytes: number
  signature: string
  entries: StorageEntry[]
}

const grantPrefix = 'review-grant:'
const contentPrefix = 'review-content:'
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
export const reviewStamp = (info: Stats) => [info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs].join(':')

// A draft can acquire its first workspace and legacy files can acquire their
// original digest. A different board, file or bound digest needs a fresh grant.
function retainsIdentity(previous: ReviewGrant, next: ReviewGrant) {
  return previous.boardId === next.boardId && previous.path === next.path && previous.selector === next.selector &&
    (previous.revision === undefined || previous.revision === next.revision) &&
    (previous.workspaceRoot === null || next.workspaceRoot === null || previous.workspaceRoot === next.workspaceRoot)
}

export async function readExact(file: FileHandle, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size)
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
    if (!bytesRead) throw new Error('review_changed')
    offset += bytesRead
  }
  return bytes
}

async function directory(path: string, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 })
  // Do not follow a junction substituted for either private directory.
  if (!(await lstat(path)).isDirectory()) throw new Error('review_directory')
}

async function privateFile(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1) throw new Error('review_private_file')
  return info
}

async function readPrivate(path: string, limit: number) {
  const info = await privateFile(path)
  if (!info.size || info.size > limit) throw new Error('review_size')
  const file = await open(path, 'r')
  try {
    const bytes = await readExact(file, info.size)
    if (reviewStamp(info) !== reviewStamp(await file.stat())) throw new Error('review_changed')
    return { bytes, stamp: reviewStamp(info) }
  } finally {
    await file.close()
  }
}

async function stage(path: string, data: Buffer | string) {
  const tmp = path + '.' + randomBytes(12).toString('hex') + '.tmp'
  try {
    await writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
    return tmp
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function atomicWrite(path: string, data: Buffer | string) {
  const tmp = await stage(path, data)
  try {
    await rename(tmp, path)
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

/** Private to one local profile. Grants are independent even when their immutable bytes are shared.
 * Serialize publication, rebinding and deletion together so a pending delivery also retains its bytes. */
export class ReviewVault {
  private readonly objects: string

  constructor(private readonly dir: string) {
    this.objects = join(dir, 'objects')
  }

  private async readGrant(source: string) {
    const { bytes, stamp } = await readPrivate(join(this.dir, digest.parse(source)), 128 * 1024)
    return { grant: grantSchema.parse(JSON.parse(bytes.toString('utf8'))), bytes, stamp }
  }

  async grant(source: string) {
    await directory(this.dir)
    return (await this.readGrant(source)).grant
  }

  private async matches(source: string, expected: ReviewGrant | undefined) {
    const actual = await this.readGrant(source).catch(error => {
      if (!missing(error)) throw error
      return undefined
    })
    return isDeepStrictEqual(actual?.grant, expected)
  }

  /** Order the last permission check after any promotion or deletion already in progress. */
  current(source: string, expected: ReviewGrant) {
    return serializeBoardFile(this.dir, async () => {
      await directory(this.dir)
      return this.matches(source, expected)
    })
  }

  async snapshot(revision: string, limit = REVIEW_LIMIT) {
    await directory(this.dir)
    await directory(this.objects)
    const { bytes } = await readPrivate(join(this.objects, digest.parse(revision)), limit)
    if (hash(bytes) !== revision) throw new Error('review_digest')
    return bytes
  }

  async publish(records: readonly GrantWrite[], parents?: ReadonlyMap<string, ReviewGrant>): Promise<void> {
    if (!records.length) return
    await serializeBoardFile(this.dir, async () => {
      await directory(this.dir, true)
      // A refresh reads several immutable objects outside the write queue. Do not
      // issue fresh grants if an original was removed or moved during that read.
      if (parents) for (const [source, grant] of parents) {
        if (!await this.matches(source, grant)) throw new Error('review_grant_changed')
      }
      await this.write(records)
    })
  }

  private async write(input: readonly GrantWrite[]) {
    const records = input.map(record => ({ ...record, grant: grantSchema.parse(record.grant) }))
    const created: string[] = []
    const written: GrantWrite[] = []
    const staged = new Map<GrantWrite, string>()
    const snapshots = new Map<string, Buffer>()
    const unique = new Set<string>()
    for (const { source, grant, bytes, previous } of records) {
      if (unique.has(source) || !await this.matches(source, previous) || (previous && !retainsIdentity(previous, grant))) {
        throw new Error('review_grant_changed')
      }
      unique.add(source)
      if (bytes) {
        if (!bytes.length || bytes.length > REVIEW_LIMIT) throw new Error('review_size')
        if (!grant.revision || hash(bytes) !== grant.revision) throw new Error('review_digest')
        snapshots.set(grant.revision, bytes)
      } else if (grant.revision !== previous?.revision || (!previous && grant.path !== null)) {
        throw new Error('review_missing_snapshot')
      }
    }
    if (snapshots.size) await directory(this.objects, true)
    try {
      for (const [revision, bytes] of snapshots) {
        try {
          await this.snapshot(revision)
        } catch (error) {
          const absent = missing(error)
          // A newly authorized copy can repair exactly its own damaged object. Never replace links.
          if (!absent && (!(error instanceof Error) || !['review_digest', 'review_size'].includes(error.message))) throw error
          const path = join(this.objects, revision)
          await atomicWrite(path, bytes)
          if (absent) created.push(path)
        }
      }
      // Stage all metadata first so a full disk cannot leave half a group promoted.
      for (const record of records) {
        staged.set(record, await stage(join(this.dir, record.source), JSON.stringify(record.grant)))
      }
      for (const [record, tmp] of staged) {
        await rename(tmp, join(this.dir, record.source))
        staged.delete(record)
        written.push(record)
      }
    } catch (error) {
      // Roll back only this publication, never a reused object or an external source.
      await Promise.allSettled([...staged.values()].map(tmp => unlink(tmp)))
      for (const { source, previous } of written) {
        const path = join(this.dir, source)
        if (previous) await atomicWrite(path, JSON.stringify(previous))
        else await unlink(path)
      }
      for (const path of created) await unlink(path)
      throw error
    }
  }

  private async *allGrants() {
    const names = await directory(this.dir).then(() => readdir(this.dir)).catch(error => {
      if (!missing(error)) throw error
      return []
    })
    const sources = names.filter(name => digest.safeParse(name).success).sort()
    for (let i = 0; i < sources.length; i += 32) {
      const group = sources.slice(i, i + 32)
      const grants = await Promise.all(group.map(source => this.readGrant(source)))
      for (const [index, record] of grants.entries()) yield { source: group[index], ...record }
    }
  }

  async rebind(boardIds: readonly string[], move: (previous: ReviewGrant) => ReviewGrant | null) {
    if (!boardIds.length) return
    const targets = new Set(boardIds)
    await serializeBoardFile(this.dir, async () => {
      const updates: GrantWrite[] = []
      for await (const { source, grant: previous } of this.allGrants()) {
        if (!targets.has(previous.boardId)) continue
        const grant = move(previous)
        if (grant) updates.push({ source, previous, grant })
      }
      if (updates.length) await this.write(updates)
    })
  }

  private async measure(boardIds: readonly string[]) {
    const targets = new Set(boardIds)
    const files: Measured[] = []
    const versions: string[] = []
    const contents = new Map<string, Set<string>>()
    // Never infer retention from the open boards alone. Include detached, deleted and staged grants.
    if (targets.size) for await (const { source, grant, bytes, stamp } of this.allGrants()) {
      if (targets.has(grant.boardId)) {
        files.push({ key: grantPrefix + source, boardIds: [grant.boardId], bytes: bytes.length,
          path: join(this.dir, source), stamp, object: false })
        versions.push(hash(bytes))
      }
      if (!grant.revision) continue
      const owners = contents.get(grant.revision) ?? new Set<string>()
      owners.add(grant.boardId)
      contents.set(grant.revision, owners)
    }
    const objects = [...contents].filter(([, owners]) => [...owners].some(id => targets.has(id)))
    for (let i = 0; i < objects.length; i += 32) {
      const measured = await Promise.all(objects.slice(i, i + 32).map(async ([revision, owners]) => {
        try {
          await directory(this.objects)
          const path = join(this.objects, revision)
          const info = await privateFile(path)
          return { key: contentPrefix + revision, boardIds: [...owners].sort(), bytes: info.size,
            path, stamp: reviewStamp(info), object: true }
        } catch (error) {
          // A previously removed file contributes no bytes on retry.
          if (!missing(error)) throw error
          return null
        }
      }))
      for (const file of measured) if (file) {
        files.push(file)
        versions.push(file.stamp)
      }
    }
    let bytes = 0, reclaimableBytes = 0
    const entries = files.map(({ key, boardIds, bytes }) => ({ key, boardIds, bytes }))
    for (const entry of entries) {
      bytes += entry.bytes
      if (entry.boardIds.every(id => targets.has(id))) reclaimableBytes += entry.bytes
    }
    const signature = hash(JSON.stringify([[...targets].sort(), versions, entries]))
    return { files, summary: { entries, bytes, reclaimableBytes, signature } }
  }

  storage(boardIds: readonly string[]): Promise<ReviewStorage> {
    return serializeBoardFile(this.dir, async () => (await this.measure(boardIds)).summary)
  }

  cleanup(boardIds: readonly string[], expectedSignature?: string) {
    return serializeBoardFile(this.dir, async () => {
      const { files, summary } = await this.measure(boardIds)
      if (expectedSignature !== undefined && expectedSignature !== summary.signature) throw new Error('review_grant_changed')
      const targets = new Set(boardIds)
      const failed = new Set<string>()
      let bytes = 0
      // Objects first. If a deletion fails, the grants still identify the files needed for retry.
      for (const file of files.reverse()) {
        if (!file.boardIds.every(id => targets.has(id) && !failed.has(id))) continue
        try {
          await directory(this.dir)
          if (file.object) await directory(this.objects)
          if (reviewStamp(await privateFile(file.path)) !== file.stamp) throw new Error('review_changed')
          await unlink(file.path)
          bytes += file.bytes
        } catch {
          for (const id of file.boardIds) failed.add(id)
        }
      }
      return { bytes, failed }
    })
  }
}
