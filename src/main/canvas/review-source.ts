import { createHash, randomBytes } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import {
  REVIEW_LIMIT, REVIEW_MAX_VIEWS, reviewHeader, reviewPose, reviewQuery, reviewRef, windowSelector, windowView,
  type ReviewRef, type ReviewResult,
} from '@shared/canvas-review'
import type { CanvasLibraryRefreshReview, CanvasLibraryScope } from '@shared/canvas-library'
import type { CanvasBoardPayload } from '@shared/canvas-types'
import { sessionFilesEqual } from '@shared/session-file-key'
import type { CanvasHub } from './canvas-hub'
import { missing, readExact, reviewStamp, ReviewVault, type GrantWrite, type ReviewGrant } from './review-vault'

type Scope = Pick<CanvasLibraryRefreshReview, 'boardId' | 'workspaceRoot' | 'sessionFile'>
type RevisionChange = Pick<CanvasLibraryRefreshReview, 'source' | 'revision' | 'poses' | 'annotations'>
const revisionPose = reviewPose.omit({ frame: true, isolate: true })
const sameSession = (a?: string | null, b?: string | null) => (!a && !b) || (!!a && !!b && sessionFilesEqual(a, b))
const canonicalRoot = async (root: string | null) => root ? realpath(root) : null
const inScope = (grant: ReviewGrant, scope: Scope) => grant.boardId === scope.boardId &&
  sameSession(grant.sessionFile, scope.sessionFile) && grant.workspaceRoot === scope.workspaceRoot

function references(payload: CanvasBoardPayload): Map<string, ReviewRef[]> {
  const groups = new Map<string, ReviewRef[]>()
  for (const node of payload.nodes) {
    if (node.type !== 'review-view') continue
    const ref = reviewRef.safeParse(node.review)
    if (!ref.success) continue
    const group = groups.get(ref.data.source) ?? []
    group.push(ref.data)
    groups.set(ref.data.source, group)
  }
  return groups
}

function parseHeader(bytes: Buffer) {
  const end = bytes.subarray(0, 2048).indexOf(10)
  if (end < 1) throw new Error('review_header')
  return reviewHeader.parse(JSON.parse(bytes.toString('utf8', 0, end)))
}

const files = z.array(z.string()).min(1).max(REVIEW_MAX_VIEWS)
// A task hint is consumed only in the trusted Worker bridge, never written to a grant.
export const taskWindowInput = z.object({
  reviewWindow: windowSelector,
  taskApp: z.string().max(128).regex(/^[\p{L}\p{N}_-][\p{L}\p{N} ._()-]*\.exe$/iu),
  reviewFiles: files.optional(),
}).strict().refine(r => r.reviewWindow !== 'blender' || r.taskApp.toLowerCase() === 'blender.exe')
export const reviewInput = z.union([
  z.object({ reviewWindow: windowSelector, reviewFiles: files.optional() }).strict(),
  taskWindowInput.transform(({ reviewWindow, reviewFiles }) => ({ reviewWindow, reviewFiles })),
  z.object({ reviewFile: z.string() }).strict().transform(r => r.reviewFile),
  z.object({ reviewFiles: files }).strict().transform(r => r.reviewFiles),
])

// A stand-alone window has no source file. Bind the immutable selector descriptor,
// not an HWND or a permission, so restoring a board always starts disconnected.
async function load(path: string | null, metadataOnly = false, limit = REVIEW_LIMIT, selector: z.infer<typeof windowSelector> = 'blender') {
  if (path === null) {
    const id = selector === 'app' ? 'Window' : 'Blender'
    const view = windowView.parse({ id, title: id, kind: 'window', application: selector })
    const header = reviewHeader.parse({ format: 'pi-review/1', views: [view.id] })
    const bytes = Buffer.from(JSON.stringify(header) + '\n' + JSON.stringify([view]))
    const revision = createHash('sha256').update(bytes).digest('hex')
    return metadataOnly ? { stamp: revision, revision: '' } : { bytes, header, revision, stamp: revision }
  }
  if (await realpath(path) !== path || !path.endsWith('.pi-review')) throw new Error('review_path')
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size < 32 || info.size > limit) throw new Error('review_size')
    const stamp = reviewStamp(info)
    if (metadataOnly) return { stamp, revision: '' }
    const bytes = await readExact(file, info.size)
    const latest = await stat(path)
    if (await realpath(path) !== path || stamp !== reviewStamp(latest)) {
      throw new Error('review_changed')
    }
    return { stamp, bytes, header: parseHeader(bytes), revision: createHash('sha256').update(bytes).digest('hex') }
  } finally {
    await file.close()
  }
}

/** Opaque local bindings, not part of the canvas document or remote patch stream. */
export class ReviewSources {
  private readonly vault: ReviewVault

  constructor(dir = join(homedir(), '.pi', 'desktop', 'review-sources')) {
    this.vault = new ReviewVault(dir)
  }

  async register(input: z.output<typeof reviewInput>, scope: Scope, picked?: { wide: boolean }): Promise<CanvasBoardPayload> {
    const selector = typeof input === 'string' || Array.isArray(input) ? undefined : input.reviewWindow
    const paths = typeof input === 'string' ? [input] : Array.isArray(input) ? input : [null, ...(input.reviewFiles ?? [])]
    if (!paths.length || paths.length > REVIEW_MAX_VIEWS) throw new Error('review_count')
    const root = await canonicalRoot(scope.workspaceRoot)
    const records = new Map<string | null, GrantWrite>()
    const cards: { id: string; title: string; review: ReviewRef }[] = []
    let remaining = REVIEW_LIMIT
    // Validate the full selection before publishing. The exporter may replace the path immediately.
    for (const path of paths) {
      if (path !== null && !path.endsWith('.pi-review')) throw new Error('review_extension')
      if (path !== null && !picked && (!root || isAbsolute(path) || path.includes(':') || path.split(/[/\\]/).includes('..'))) {
        throw new Error('review_workspace_only')
      }
      const canonical = path === null ? null : await realpath(picked ? path : resolve(root!, path))
      if (canonical && !picked && root) {
        const rel = relative(root, canonical)
        if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('review_workspace_only')
      }
      if (records.has(canonical)) throw new Error('review_duplicate')
      const { bytes, header, revision } = await load(canonical, false, remaining, selector)
      if (!header || !bytes || cards.length + header.views.length > REVIEW_MAX_VIEWS) throw new Error('review_invalid')
      remaining -= bytes.length
      const source = randomBytes(32).toString('hex')
      const grant = { boardId: scope.boardId, workspaceRoot: root, sessionFile: scope.sessionFile, path: canonical }
      records.set(canonical, canonical === null
        ? { source, grant: { ...grant, selector } }
        : { source, grant: { ...grant, revision }, bytes })
      const multiple = paths.length > 1
      for (const view of header.views) {
        cards.push({
          id: 'review-' + (multiple ? records.size + '-' : '') + view,
          title: multiple && path ? basename(path, '.pi-review') + ' · ' + view : view,
          review: { source, revision, view },
        })
      }
    }
    await this.vault.publish([...records.values()])
    // Set initial positions once. A later resize, revision or pop-out never reflows a user's board.
    const count = cards.length
    const dual = count === 3 && cards.every((card, i) => card.review.view === ['Blender', 'Scene', 'Objects'][i])
    const columns = count > 3 ? (picked?.wide ? Math.ceil(Math.sqrt(count)) : 2) : picked?.wide ? 2 : 1
    const w = columns === 1 ? 552 : 636
    const h = count === 1 ? 456 : columns > 1 ? 394 : count === 2 ? 326 : 268
    return {
      layout: 'free', edges: [], strokes: [],
      nodes: cards.map((card, i) => ({
        ...card, type: 'review-view', x: 36 + (i % columns) * (w + 18), y: 36 + Math.floor(i / columns) * (h + 18),
        w: dual && i === 2 && columns === 2 ? 2 * w + 18 : w, h: dual && i === 2 ? 194 : h,
      })),
    }
  }

  async rebind(boardId: string, payload: CanvasBoardPayload, from: string | null, to: string | null): Promise<void> {
    const updates: GrantWrite[] = []
    for (const source of references(payload).keys()) {
      // Missing legacy grants must not prevent the promotion of unrelated cards.
      const previous = await this.vault.grant(source).catch(error => {
        if (!missing(error)) throw error
        return null
      })
      if (previous?.boardId !== boardId || !sameSession(previous.sessionFile, from)) continue
      updates.push({ source, previous, grant: { ...previous, sessionFile: to } })
    }
    await this.vault.publish(updates)
  }

  /** Recover either side of an interrupted draft promotion using the committed
   * catalog. Include local grants whose cards are no longer in the latest body. */
  async recoverRebind(boardIds: readonly string[], from: CanvasLibraryScope, to: CanvasLibraryScope): Promise<void> {
    if (!boardIds.length) return
    const sameRoot = from.workspaceRoot === to.workspaceRoot
    const before = await canonicalRoot(from.workspaceRoot).catch(error => {
      // An offline workspace must not prevent rollback of the catalog. Only
      // match an already recorded absolute root, never invent a new one.
      const root = from.workspaceRoot
      if (missing(error) && root && isAbsolute(root) && (sameRoot || !to.workspaceRoot)) return resolve(root)
      throw error
    })
    const after = sameRoot ? before : await canonicalRoot(to.workspaceRoot)
    if (before && after && before !== after) throw new Error('review_workspace')
    await this.vault.rebind(boardIds, grant => {
      if (grant.workspaceRoot !== before || !sameSession(grant.sessionFile, from.sessionFile)) return null
      return { ...grant, workspaceRoot: after, sessionFile: to.sessionFile }
    })
  }

  /** A legacy board may name a file already replaced by the exporter. Only the exact original
   * can establish a binding. A matching digest elsewhere in the vault is not a grant. */
  async migrate(scope: Scope, payload: CanvasBoardPayload): Promise<void> {
    const groups = references(payload)
    if (!groups.size) return
    const root = await canonicalRoot(scope.workspaceRoot).catch(() => undefined)
    if (root === undefined) return
    let remaining = REVIEW_LIMIT
    const updates: GrantWrite[] = []
    for (const [source, refs] of groups) {
      const previous = await this.vault.grant(source).catch(() => null)
      if (!previous?.path || previous.revision || !inScope(previous, { ...scope, workspaceRoot: root })) continue
      const original = await this.preserved(previous, refs, remaining).catch(() => null)
      if (!original) continue
      remaining -= original.bytes.length
      updates.push({ source, previous, grant: { ...previous, revision: original.revision }, bytes: original.bytes })
    }
    await this.vault.publish(updates)
  }

  private async preserved(grant: ReviewGrant, refs: ReviewRef[], limit = REVIEW_LIMIT) {
    const saved = grant.revision
      ? { revision: grant.revision, bytes: await this.vault.snapshot(grant.revision, limit) }
      : await load(grant.path, false, limit, grant.selector)
    const { revision, bytes } = saved
    if (!bytes || !refs.length || refs.some(ref => ref.revision !== revision)) throw new Error('review_revision')
    const header = parseHeader(bytes)
    if (refs.some(ref => !header.views.includes(ref.view))) throw new Error('review_view')
    return { revision, bytes, header, stamp: revision }
  }

  /** Called after the desktop decoder accepted the new body. Recheck its digest on the Main side.
   * Each other source is cloned from this version, even if its original was removed in the meantime. */
  async prepareRevision(scope: Scope, payload: CanvasBoardPayload, change: RevisionChange, newBoardId: string): Promise<CanvasBoardPayload> {
    const groups = references(payload)
    const targets = groups.get(change.source)
    if (!targets?.length || !newBoardId || newBoardId === scope.boardId) throw new Error('review_source')
    const canonical = { ...scope, workspaceRoot: await canonicalRoot(scope.workspaceRoot) }
    const target = await this.vault.grant(change.source)
    if (!target.path || !inScope(target, canonical) || targets.some(ref => target.revision && ref.revision !== target.revision)) {
      throw new Error('review_source')
    }
    const current = await load(target.path)
    if (!current.bytes || !current.header || current.revision !== change.revision) throw new Error('review_changed')
    if (targets.every(ref => ref.revision === current.revision)) return payload
    const annotated = payload.strokes?.length ||
      payload.nodes.some(node => node.review?.source === change.source && node.strokes?.length)
    if (annotated && change.annotations !== 'keep-previous') throw new Error('review_annotated')
    if (targets.some(ref => !current.header.views.includes(ref.view))) throw new Error('review_view')
    await this.preserved(target, targets)
    const parents = new Map([[change.source, target]])
    const records = new Map<string, GrantWrite>()
    let remaining = REVIEW_LIMIT - current.bytes.length
    let views = current.header.views.length
    for (const [source, refs] of groups) {
      const binding = randomBytes(32).toString('hex')
      if (source === change.source) {
        records.set(source, { source: binding, grant: { ...target, boardId: newBoardId, revision: current.revision }, bytes: current.bytes })
        continue
      }
      const grant = await this.vault.grant(source)
      if (!inScope(grant, canonical)) throw new Error('review_source')
      parents.set(source, grant)
      const item = await this.preserved(grant, refs, remaining)
      remaining -= item.bytes.length
      views += item.header.views.length
      if (remaining < 0 || views > REVIEW_MAX_VIEWS) throw new Error('review_size')
      const next = { ...grant, boardId: newBoardId }
      records.set(source, next.path === null
        ? { source: binding, grant: next }
        : { source: binding, grant: { ...next, revision: item.revision }, bytes: item.bytes })
    }
    const nodes = payload.nodes.map(node => {
      if (node.type !== 'review-view') return node
      const ref = reviewRef.parse(node.review)
      const next = records.get(ref.source)!
      const changed = ref.source === change.source
      const review = { ...ref, source: next.source, revision: changed ? change.revision : ref.revision }
      if (!changed) return { ...node, review }
      const pose = revisionPose.parse(change.poses?.[node.id] ?? {})
      // Never project old ink onto changed geometry. Unchanged siblings keep
      // their exact bytes, poses and card-level annotations.
      return { ...node, review, reviewPose: pose, ...(node.strokes?.length && { strokes: [] }) }
    })
    await this.vault.publish([...records.values()], parents)
    return { ...payload, filePath: undefined, nodes, ...(payload.strokes?.length && { strokes: [] }) }
  }

  storage(boardIds: readonly string[]) {
    return this.vault.storage(boardIds)
  }

  cleanup(boardIds: readonly string[], expectedSignature?: string) {
    return this.vault.cleanup(boardIds, expectedSignature)
  }

  /** Only for a newly allocated physical board whose publication failed. */
  async discard(boardId: string): Promise<void> {
    const result = await this.vault.cleanup([boardId])
    if (result.failed.size) throw new Error('review_discard_failed')
  }

  async query(hub: CanvasHub, input: z.infer<typeof reviewQuery>): Promise<ReviewResult> {
    try {
      const q = reviewQuery.parse(input)
      const saved = q.mode === 'snapshot' || q.mode === 'snapshot-verify'
      const active = saved ? undefined : hub.getSurface(q.boardId)?.hub
      if (!saved && !active) return { ok: false }
      const grant = await this.vault.grant(q.source)
      const membership = async () => {
        const board = saved ? await hub.getReviewSurface(q.boardId) : hub.getSurface(q.boardId)
        if (board?.kind !== 'board' || grant.boardId !== board.id || !sameSession(q.sessionFile, board.sessionFile) ||
          !sameSession(grant.sessionFile, board.sessionFile)) return null
        const refs = references(board.payload as CanvasBoardPayload).get(q.source)
        return refs && refs.every(ref => !grant.revision || ref.revision === grant.revision) ? refs : null
      }
      const refs = await membership()
      if (!refs) return { ok: false }
      const workspace = hub.getBoardWorkspace(q.boardId)
      for (const root of new Set([workspace, q.workspaceRoot])) {
        if (await canonicalRoot(root) !== grant.workspaceRoot) return { ok: false }
      }
      const { bytes, revision, stamp } = saved
        ? await this.preserved(grant, refs)
        : await load(grant.path, q.mode === 'stat', REVIEW_LIMIT, grant.selector)
      const latest = await membership()
      if (!latest || latest.some(ref => ref.revision !== refs[0].revision) || !await this.vault.current(q.source, grant) ||
        workspace !== hub.getBoardWorkspace(q.boardId)) {
        return { ok: false }
      }
      if (active) {
        const now = hub.getSurface(q.boardId)?.hub
        if (!now || active.epoch !== now.epoch || active.instance !== now.instance) return { ok: false }
      }
      return { ok: true, stamp, revision, ...(q.mode === 'read' || q.mode === 'snapshot' ? { bytes } : {}) }
    } catch {
      return { ok: false }
    }
  }
}
