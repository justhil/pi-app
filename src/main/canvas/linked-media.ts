import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import type { CanvasBoardNode, CanvasBoardPayload } from '@shared/canvas-types'
import { isCanvasAssetUri } from './canvas-assets'

interface Link {
  nodeId: string
  field: 'filePath' | 'compareFilePath' | 'poster' | 'backgroundFilePath'
  path: string
  digest?: string
}

export type LinkedMedia = Link[]
type Check = NonNullable<CanvasBoardNode['linkedState']>
type Result = { digest: string } | { error: Check }

// An arbitrarily large linked movie must not block delivery. Never treat size,
// mtime, or a sampled hash as proof that an old link still has the same bytes.
const MAX_LINK_BYTES = 256 * 1024 * 1024
const MAX_TOTAL_BYTES = 512 * 1024 * 1024

function linksOf(payload: CanvasBoardPayload) {
  const links: LinkedMedia = []
  const add = (nodeId: string, field: Link['field'], raw?: string) => {
    const path = typeof raw === 'string' ? raw.trim() : ''
    if (!path || isCanvasAssetUri(path) || /^data:/i.test(path)) return
    links.push({ nodeId, field, path })
  }
  for (const node of payload.nodes) {
    add(node.id, 'filePath', node.filePath)
    add(node.id, 'compareFilePath', node.compareFilePath)
    add(node.id, 'poster', node.poster)
  }
  for (const page of payload.pages ?? []) add(page.id, 'backgroundFilePath', page.backgroundFilePath)
  return links
}

function checker(workspace: string | null) {
  let remaining = MAX_TOTAL_BYTES
  const checks = new Map<string, Promise<Result>>()
  async function read(path: string): Promise<Result> {
    if (/^(?:https?:|blob:|file:)/i.test(path)) return { error: 'unverified' }
    const { detectCanvasMediaFormat, resolveExternalMediaPath } = await import('./media-protocol')
    const target = detectCanvasMediaFormat(path)
      ? await resolveExternalMediaPath(path, workspace)
      : await (await import('./canvas-file-service')).resolveCanvasFilePath(path, workspace)
    if (!target.ok) return { error: target.error === 'file_not_found' ? 'missing' : 'unverified' }
    const file = await open(target.abs, 'r')
    try {
      const before = await file.stat()
      if (!before.isFile() || before.size > Math.min(remaining, MAX_LINK_BYTES)) return { error: 'unverified' }
      remaining -= before.size
      const hash = createHash('sha256')
      const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, before.size))
      for (let offset = 0; offset < before.size;) {
        const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, before.size - offset), offset)
        if (!bytesRead) return { error: 'changed' }
        hash.update(chunk.subarray(0, bytesRead))
        offset += bytesRead
      }
      const after = await file.stat()
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
        return { error: 'changed' }
      }
      return { digest: hash.digest('hex') }
    } finally {
      await file.close()
    }
  }
  return (path: string) => {
    let result = checks.get(path)
    if (!result) {
      result = read(path).catch((): Result => ({ error: 'missing' }))
      checks.set(path, result)
    }
    return result
  }
}

const key = (link: Link) => JSON.stringify([link.nodeId, link.field, link.path])

export async function stampLinkedMedia(
  payload: CanvasBoardPayload, workspaceRoot: string | null, previous: LinkedMedia = [],
): Promise<LinkedMedia> {
  const old = new Map(previous.map(link => [key(link), link]))
  const links = linksOf(payload)
  const check = checker(workspaceRoot)
  for (const link of links) {
    const existing = old.get(key(link))
    if (existing) link.digest = existing.digest
    else {
      const result = await check(link.path)
      if ('digest' in result) link.digest = result.digest
    }
  }
  return links
}

/** Return a projection. A failed read must never mutate the stored paths or historic fingerprints. */
export async function verifyLinkedMedia(
  payload: CanvasBoardPayload, workspaceRoot: string | null, links: LinkedMedia = [],
): Promise<CanvasBoardPayload> {
  const old = new Map(links.map(link => [key(link), link.digest]))
  const check = checker(workspaceRoot)
  const nodes = new Map<string, Check>()
  const pages = new Map<string, Check>()
  for (const link of linksOf(payload)) {
    const expected = old.get(key(link))
    const result = expected ? await check(link.path) : { error: 'unverified' as const }
    const error = 'error' in result ? result.error : result.digest !== expected ? 'changed' : undefined
    if (error) (link.field === 'backgroundFilePath' ? pages : nodes).set(link.nodeId, error)
  }
  return {
    ...payload,
    nodes: payload.nodes.map(node => {
      const linkedState = nodes.get(node.id)
      return node.linkedState === linkedState ? node : { ...node, linkedState }
    }),
    pages: payload.pages?.map(page => {
      const linkedState = pages.get(page.id)
      return page.linkedState === linkedState ? page : { ...page, linkedState }
    }),
  }
}
