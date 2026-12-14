import { LoadingManager, Mesh, TextureLoader } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { SceneModel } from './review-scene-format'

/** Use the exporter's node index, not Three's sanitized name or the shared mesh index. */
export async function loadScene(model: SceneModel): Promise<Mesh[]> {
  const manager = new LoadingManager()
  const pending = new Set<string>()
  let failed = false
  manager.onError = () => { failed = true }
  manager.setURLModifier(url => {
    if (!url.startsWith('blob:')) throw new Error('external_scene_resource')
    pending.add(url)
    return url
  })
  const loader = new GLTFLoader(manager)
  // HTML images use the app's existing img-src blob: permission. Do not open connect-src
  // for ImageBitmapLoader.fetch, including when a scene is viewed from a packaged build.
  loader.register(parser => {
    parser.textureLoader = new TextureLoader(manager)
    return { name: 'PiEmbeddedImages' }
  })
  try {
    const { scene, parser } = await loader.parseAsync(model.binary, '')
    if (failed) throw new Error('invalid_material')
    // glTF uses Y-up. Bake parent *transforms* into each primitive's matrix (not vertex
    // buffers); isolating a parent must not hide children or duplicate a shared mesh.
    scene.rotation.x = Math.PI / 2
    scene.updateMatrixWorld(true)
    const meshes: Mesh[] = []
    const expected = new Set(model.parts.map(part => part.key))
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return
      let node = parser.associations.get(object)?.nodes
      for (let p = object.parent; node === undefined && p; p = p.parent) node = parser.associations.get(p)?.nodes
      const key = 'node:' + node
      if (node === undefined || !object.matrixWorld.elements.every(Number.isFinite)) throw new Error('invalid_node')
      const mesh = new Mesh(object.geometry, object.material)
      mesh.matrixAutoUpdate = false
      mesh.matrix.copy(object.matrixWorld)
      // Box3.expandByObject runs before the first render. With auto-update off the
      // identity world matrix would otherwise put every part's focus at the origin.
      mesh.matrixWorldNeedsUpdate = true
      mesh.name = key
      meshes.push(mesh)
      expected.delete(key)
    })
    if (expected.size) throw new Error('missing_node')
    return meshes
  } finally {
    for (const url of pending) URL.revokeObjectURL(url)
  }
}
