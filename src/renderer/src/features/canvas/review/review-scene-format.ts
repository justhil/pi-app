import { z } from 'zod'
import { REVIEW_SCENE_GLB_LIMIT, type ReviewScene } from '@shared/canvas-review'

const id = z.number().int().nonnegative().max(65535)
const name = z.string().max(512)
const label = z.object({
  name: name.min(1), type: name.min(1), data: name, parent: name, materials: z.array(name).max(128),
}).strict()
const length = z.number().int().positive().max(REVIEW_SCENE_GLB_LIMIT)
const scalar = z.number().finite().min(-1e7).max(1e7)
const document = z.object({
  asset: z.object({ version: z.literal('2.0') }), scene: z.literal(0),
  scenes: z.array(z.object({ nodes: z.array(id).nonempty() })).length(1),
  nodes: z.array(z.object({
    mesh: id.optional(), children: z.array(id).optional(), extras: z.object({ piObject: label }).strict().optional(),
    matrix: z.array(scalar).length(16).optional(), rotation: z.array(scalar).length(4).optional(),
    translation: z.array(scalar).length(3).optional(), scale: z.array(scalar).length(3).optional(),
  })).min(1).max(16384),
  buffers: z.array(z.object({ byteLength: length, uri: z.never().optional() })).length(1),
  bufferViews: z.array(z.object({
    buffer: z.literal(0), byteLength: length, byteOffset: length.or(z.literal(0)).default(0),
    byteStride: z.number().int().min(4).max(252).optional(), extensions: z.never().optional(),
  })).max(65536),
  accessors: z.array(z.object({
    bufferView: id, count: length, componentType: id, type: z.enum(['SCALAR', 'VEC2', 'VEC3', 'VEC4']),
    byteOffset: length.or(z.literal(0)).default(0), sparse: z.never().optional(),
  })).max(65536),
  meshes: z.array(z.object({ primitives: z.array(z.object({
    attributes: z.object({ POSITION: id }), indices: id.optional(), mode: z.literal(4).optional(),
    targets: z.never().optional(), extensions: z.never().optional(),
  })).min(1).max(256) })).max(16384),
  images: z.array(z.object({ bufferView: id, uri: z.never().optional(), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']) })).max(256).default([]),
  textures: z.array(z.object({ source: id, extensions: z.never().optional() })).max(512).default([]),
  skins: z.never().optional(), animations: z.never().optional(),
})

export type SceneModel = Omit<ReviewScene, 'glb'> & {
  binary: ArrayBuffer
  parts: (z.infer<typeof label> & { key: string })[]
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('invalid_scene')
}

function checkSize(ok: unknown): asserts ok {
  if (!ok) throw new Error('review_size')
}

// Bound decoded texture size before handing a compressed image to the browser.
function pixels(data: DataView, mime: string) {
  if (mime === 'image/png') {
    check(data.byteLength >= 24 && data.getUint32(0) === 0x89504e47 && data.getUint32(12) === 0x49484452)
    return data.getUint32(16) * data.getUint32(20)
  }
  if (mime === 'image/webp') {
    check(data.byteLength >= 30 && data.getUint32(0) === 0x52494646 && data.getUint32(8) === 0x57454250)
    const kind = data.getUint32(12)
    if (kind === 0x56503820) {
      check(data.getUint8(23) === 0x9d && data.getUint8(24) === 0x01 && data.getUint8(25) === 0x2a)
      return (data.getUint16(26, true) & 0x3fff) * (data.getUint16(28, true) & 0x3fff)
    }
    if (kind === 0x5650384c) {
      check(data.getUint8(20) === 0x2f)
      const bits = data.getUint32(21, true)
      return ((bits & 0x3fff) + 1) * (((bits >>> 14) & 0x3fff) + 1)
    }
    if (kind === 0x56503858) {
      const w = 1 + (data.getUint8(24) | (data.getUint8(25) << 8) | (data.getUint8(26) << 16))
      const h = 1 + (data.getUint8(27) | (data.getUint8(28) << 8) | (data.getUint8(29) << 16))
      return w * h
    }
    throw new Error('invalid_image')
  }
  check(data.byteLength >= 11 && data.getUint16(0) === 0xffd8)
  for (let i = 2; i + 9 < data.byteLength;) {
    check(data.getUint8(i) === 0xff)
    const marker = data.getUint8(i + 1)
    if (marker >= 0xc0 && marker <= 0xc3) return data.getUint16(i + 5) * data.getUint16(i + 7)
    const size = data.getUint16(i + 2)
    check(size >= 2)
    i += 2 + size
  }
  throw new Error('invalid_image')
}

/** Worker-only. Accept static, self-contained triangle GLBs; never resolve a URI from a file. */
export function decodeScene({ glb, ...view }: ReviewScene): SceneModel {
  const raw = atob(glb)
  const binary = new ArrayBuffer(raw.length)
  const bytes = new Uint8Array(binary)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const header = new DataView(binary)
  const word = (offset: number) => header.getUint32(offset, true)
  check(word(0) === 0x46546c67 && word(4) === 2 && word(8) === bytes.length && word(16) === 0x4e4f534a)
  checkSize(bytes.length <= REVIEW_SCENE_GLB_LIMIT)
  const end = 20 + word(12)
  check(end % 4 === 0 && word(end + 4) === 0x004e4942 && end + 8 + word(end) === bytes.length)
  checkSize(end <= 16 * 1024 * 1024)
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, end))
  const doc = document.parse(JSON.parse(source))
  const size = doc.buffers[0].byteLength
  check(size <= word(end) && word(end) - size < 4)
  for (const v of doc.bufferViews) check(v.byteOffset + v.byteLength <= size)
  const components = new Map([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4]])
  let decoded = 0
  for (const a of doc.accessors) {
    const v = doc.bufferViews[a.bufferView]
    const width = (components.get(a.componentType) ?? 0) * ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 })[a.type]
    const stride = v.byteStride ?? width
    check(width > 0 && stride >= width && a.byteOffset + (a.count - 1) * stride + width <= v.byteLength)
    checkSize((decoded += a.count * stride) <= 512 * 1024 * 1024)
  }
  let texels = 0
  for (const image of doc.images) {
    const v = doc.bufferViews[image.bufferView]
    const count = pixels(new DataView(binary, end + 8 + v.byteOffset, v.byteLength), image.mimeType)
    check(count > 0)
    checkSize((texels += count) <= 128 * 1024 * 1024)
  }
  check(doc.textures.every(t => t.source < doc.images.length))
  const parts: SceneModel['parts'] = []
  const seen = new Set<number>()
  let triangles = 0, draws = 0
  function visit(i: number, depth: number) {
    const node = doc.nodes[i]
    check(node && !seen.has(i) && depth < 96)
    seen.add(i)
    if (node.mesh !== undefined) {
      check(node.extras?.piObject)
      for (const p of doc.meshes[node.mesh].primitives) {
        const positions = doc.accessors[p.attributes.POSITION]
        check(positions.type === 'VEC3' && positions.componentType === 5126)
        const n = p.indices === undefined ? positions.count : doc.accessors[p.indices].count
        check(n % 3 === 0)
        checkSize((triangles += n / 3) <= 10_000_000 && ++draws <= 16384)
      }
      parts.push({ key: 'node:' + i, ...node.extras.piObject })
    }
    node.children?.forEach(child => visit(child, depth + 1))
  }
  doc.scenes[0].nodes.forEach(root => visit(root, 0))
  check(parts.length && seen.size === doc.nodes.length)
  return { ...view, binary, parts }
}
