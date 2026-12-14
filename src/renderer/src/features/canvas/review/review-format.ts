import { SaxesParser } from 'saxes'
import { decodeScene, type SceneModel } from './review-scene-format'
import { REVIEW_LIMIT, reviewHeader, reviewViews, type ReviewAssembly, type ReviewDrawing, type ReviewTable, type ReviewWindow } from '@shared/canvas-review'

export type Part = Omit<ReviewAssembly['parts'][number], 'stl'> & { binary: ArrayBuffer }
export type Assembly = Omit<ReviewAssembly, 'parts'> & { parts: Part[] }
export type View = ReviewTable | ReviewDrawing | Assembly | ReviewWindow | SceneModel

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('invalid_review')
}

const shapes = new Set('g rect circle ellipse path polygon polyline line text desc title'.split(' '))
const attrs = new Set(('version height width viewBox x y x1 x2 y1 y2 cx cy r rx ry d transform class points ' +
  'font-size text-anchor textLength lengthAdjust opacity fill stroke stroke-width stroke-linejoin stroke-linecap ' +
  'fill-rule stroke-opacity fill-opacity style').split(' '))

// Static SVG subset only. Even accepted layers are displayed as images, never inline in the document.
function inspect(svg: string, view: ReviewDrawing) {
  let depth = 0
  let count = 0
  const reject = () => { throw new Error('invalid_layer') }
  const parser = new SaxesParser()
  parser.on('doctype', reject)
  parser.on('processinginstruction', reject)
  parser.on('xmldecl', reject)
  parser.on('opentag', tag => {
    if (++count > 600_000) throw new Error('review_size')
    check(++depth <= 100)
    if (depth === 1) {
      check(tag.name === 'svg' && tag.attributes.xmlns === 'http://www.w3.org/2000/svg')
      const box = tag.attributes.viewBox.trim().split(/[ ,\s]+/).map(Number)
      check(box.length === 4 && view.bounds.every((v, i) => v === box[i]))
      if (view.mmPerUnit !== undefined) {
        for (const [i, dim] of [tag.attributes.width, tag.attributes.height].entries()) {
          check(dim.endsWith('mm') && Math.abs(Number(dim.slice(0, -2)) - box[i + 2] * view.mmPerUnit) < 0.001)
        }
      }
    } else check(shapes.has(tag.name))
    for (const [name, value] of Object.entries(tag.attributes)) {
      if (name === 'xmlns' && depth === 1) continue
      check(attrs.has(name) && !/url\s*\(|[\\@/]/i.test(value))
      if (name === 'style') {
        for (const rule of value.split(';')) {
          check(!rule.trim() || /^\s*(?:opacity|(?:fill|stroke)(?:-opacity|-rule|-width|-linecap|-linejoin)?)\s*:\s*[\w#,().%\s-]+$/i.test(rule))
        }
      }
    }
  })
  parser.on('closetag', () => { depth-- })
  parser.write(svg).close()
}

function decodePart({ key, stl, bounds }: ReviewAssembly['parts'][number]): Part {
  const raw = atob(stl)
  const binary = new ArrayBuffer(raw.length)
  const bytes = new Uint8Array(binary)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const data = new DataView(binary)
  check(raw.length >= 134 && raw.length === 84 + data.getUint32(80, true) * 50)
  const actual = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (let offset = 84; offset < bytes.length; offset += 50) {
    for (let i = 0; i < 12; i++) {
      const x = data.getFloat32(offset + i * 4, true)
      check(Number.isFinite(x) && Math.abs(x) < 1e7)
      if (i < 3) continue
      const a = i % 3
      actual[a] = Math.min(actual[a], x)
      actual[a + 3] = Math.max(actual[a + 3], x)
    }
  }
  check(actual.every((d, i) => Math.abs(d - bounds[i]) <= 0.05))
  return { key, binary, bounds }
}

export function decodeReview(bytes: Uint8Array): View[] {
  if (bytes.length > REVIEW_LIMIT) throw new Error('review_size')
  const end = bytes.subarray(0, 2048).indexOf(10)
  check(end > 0)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const header = reviewHeader.parse(JSON.parse(decoder.decode(bytes.subarray(0, end))))
  const views = reviewViews.parse(JSON.parse(decoder.decode(bytes.subarray(end + 1))))
  check(header.views.length === views.length)
  check(views.every((v, i) => v.id === header.views[i]))
  // The object index is derived from the embedded scene, not a second, potentially stale table.
  const first = views[0]
  if (first.kind === 'window' || first.kind === 'scene') {
    const live = first.kind === 'window' ? [first] : []
    if (first.kind === 'window') {
      check(first.id === (first.application === 'blender' ? 'Blender' : 'Window'))
      if (views.length === 1) return live
      check(first.application === 'blender')
    }
    const [scene, objects] = views.slice(live.length)
    check(views.length === live.length + 2 && scene.kind === 'scene' && objects.kind === 'objects')
    const model = decodeScene(scene)
    return [...live, model, { ...objects, kind: 'table', columns: ['object', 'type', 'data', 'parent', 'materials', 'node'],
      rows: model.parts.map(({ key, name, type, data, parent, materials }) => ({
        key, values: [name, type, data, parent, materials.join(', '), key],
      })) }]
  }
  const keys = new Set(views.flatMap(v => v.kind === 'table' ? v.rows.map(row => row.key) : []))
  return views.map(view => {
    check(view.kind === 'drawing' || view.kind === 'assembly' || view.kind === 'table')
    if (view.kind === 'drawing') {
      const names = new Set(view.layers.map(l => l.name))
      check(names.size === view.layers.length && view.targets.every(t => !t.layer || names.has(t.layer)))
      for (const layer of view.layers) inspect(layer.svg, view)
    } else if (view.kind === 'assembly') {
      check(new Set(view.parts.map(p => p.key)).size === view.parts.length)
      return { ...view, parts: view.parts.map(decodePart) }
    } else {
      check(new Set(view.rows.map(r => r.key)).size === view.rows.length)
      check(view.rows.every(r => r.values.length === view.columns.length && r.links?.every(l => !l.key || keys.has(l.key)) !== false))
    }
    return view
  })
}
