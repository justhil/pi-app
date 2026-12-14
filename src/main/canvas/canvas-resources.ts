import { join } from 'node:path'
import { app } from 'electron'

/** In tests Electron starts out/main/index.js directly rather than the package. */
export function canvasResource(file: 'scripts' | 'canvas-window.node') {
  if (app.isPackaged) return join(process.resourcesPath, file)
  const root = app.getAppPath()
  return join(root, root.endsWith(join('out', 'main')) ? '../..' : '.', file === 'scripts' ? '.' : 'native/canvas-window', file)
}
