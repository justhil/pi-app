import i18n from 'i18next'
import type { CanvasBoardNode } from '@shared/canvas-types'

/** Do not display opaque tool keys or asset hashes as a user-facing title. */
export function boardCardTitle(node: CanvasBoardNode): string {
  const given = node.title?.trim()
  if (given) return given
  if (node.filePath && !node.filePath.startsWith('canvas-asset://')) {
    const name = node.filePath.split(/[\\/]/).at(-1)
    if (name) return name
  }
  if (node.type === 'note') {
    const heading = node.markdown?.slice(0, 160).match(/^\s*#{1,6}\s+([^\r\n]+)/)?.[1]?.trim()
    if (heading) return heading
  }
  return node.alt?.trim() || node.caption?.trim() || i18n.t('canvas:cardNames.' + node.type)
}
