import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { decodeReview } from './review-format'

function drawing(content: string, bounds = [0, 0, 10, 10]) {
  const header = { format: 'pi-review/1', views: ['sample'] }
  const layer = { name: 'outline', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' + content + '</svg>' }
  return new TextEncoder().encode(JSON.stringify(header) + '\n' + JSON.stringify([
    { id: 'sample', kind: 'drawing', title: 'outline', bounds, layers: [layer], targets: [] },
  ]))
}

describe('static review decoder', () => {
  it('rejects active content, external loads, mismatched view boxes and incomplete writes', () => {
    const data = drawing('<path d="M0 0L10 10"/>')
    expect(decodeReview(data)).toHaveLength(1)
    for (const content of ['<script/>', '<foreignObject/>', '<image href="file:///tmp/x"/>', '<g onload=""/>',
      '<rect fill="url(https://example.org)"/>', '<circle style="fill:u&#114;l(#a)"/>', '<?xml-stylesheet href="x"?>']) {
      expect(() => decodeReview(drawing(content))).toThrow()
    }
    expect(() => decodeReview(drawing('', [0, 1, 2, 3]))).toThrow()
    expect(() => decodeReview(data.slice(0, -3))).toThrow()
  })
  it('derives the object index from embedded GLB nodes, rejects external resources and mismatched identities', async () => {
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial())
    mesh.userData.piObject = { name: 'A', data: 'Shared', type: 'MESH', materials: [], parent: '' }
    const copy = mesh.clone()
    copy.userData.piObject.name = 'B'
    const result = await new GLTFExporter().parseAsync([mesh, copy], { binary: true })
    if (!(result instanceof ArrayBuffer)) throw new Error('GLB export expected')
    const binary = Buffer.from(result)
    const end = 20 + binary.readUInt32LE(12)
    const doc: Record<string, unknown> = JSON.parse(binary.toString('utf8', 20, end))
    function decode(changes: Record<string, unknown>, target = 'Blender') {
      const json = Buffer.from(JSON.stringify({ ...doc, ...changes }))
      const glb = Buffer.concat([binary.subarray(0, 20), json, Buffer.alloc((4 - json.length % 4) % 4, 32), binary.subarray(end)])
      glb.writeUInt32LE(glb.length, 8)
      glb.writeUInt32LE(glb.length - binary.length + end - 20, 12)
      const live = target ? [{ id: target, title: 'Blender', kind: 'window', application: 'blender' }] : []
      const header = { format: 'pi-review/1', views: [...live.map(v => v.id), 'Scene', 'Objects'] }
      return decodeReview(new TextEncoder().encode(JSON.stringify(header) + '\n' + JSON.stringify([
        ...live,
        { id: 'Scene', title: 'Scene', kind: 'scene', glb: glb.toString('base64') },
        { id: 'Objects', title: 'Objects', kind: 'objects' },
      ])))
    }
    const [, scene, table] = decode({})
    if (scene.kind !== 'scene' || table.kind !== 'table') throw new Error('missing scene and table')
    expect(scene.parts.map(p => p.key)).toEqual(['node:0', 'node:1'])
    expect(table.rows.map(row => [row.key, row.values[0]])).toEqual([['node:0', 'A'], ['node:1', 'B']])
    expect(decode({}, '')).toEqual([scene, table])
    expect(() => decode({}, 'Desktop')).toThrow()
    for (const changes of [
      { images: [{ uri: 'file:///tmp/map.png', bufferView: 0, mimeType: 'image/png' }] },
      { buffers: [{ uri: 'https://example.org/mesh.bin', byteLength: binary.readUInt32LE(end) }] },
      { scenes: [{ nodes: [0, 0] }] }, { nodes: [{ mesh: 0 }, { mesh: 0 }] },
      { scenes: [{ nodes: [0] }] }, { bufferViews: [{ buffer: 0, byteLength: binary.length }] },
    ]) expect(() => decode(changes)).toThrow()
  })

  const dir = process.env.PI_TEST_REVIEW_DIR
  it.runIf(dir)('parses all real local exports without logging private data', () => {
    for (const kind of ['kicad', 'lceda', 'cad']) {
      const views = decodeReview(readFileSync(join(dir!, kind + '.pi-review')))
      expect(views.some(v => v.kind === 'table' && v.rows.length > 0)).toBe(true)
      expect(views.some(v => v.kind === 'drawing' ? v.targets.length > 0 : v.kind === 'assembly')).toBe(true)
    }
  })
})
