import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Where a top-level extension from the settings list lives on disk, recomputed from its id
 * (`global:<name>` / `project:<name>`) the way the probe scanned it. Only a direct child of the
 * global or project extensions folder is returned; package extensions are removed with their package.
 */
export async function resolveExtensionDeleteTarget(
  extensionId: string,
  roots: { agentDir: string; cwd: string | null },
): Promise<string | null> {
  const match = /^(project|global):(.+)$/.exec(extensionId)
  if (!match) return null
  const [, source, name] = match
  if (name === '.' || name === '..' || /[\\/]/.test(name)) return null
  if (source === 'project' && !roots.cwd) return null
  const root = source === 'project' ? join(roots.cwd!, '.pi', 'extensions') : join(roots.agentDir, 'extensions')
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return null
  }
  for (const entry of entries) {
    const full = join(root, entry)
    let isDir = false
    try {
      isDir = (await stat(full)).isDirectory()
    } catch {
      continue
    }
    if (isDir ? entry === name : /\.(ts|js|mjs)$/.test(entry) && !/\.d\.ts$/.test(entry) && entry.replace(/\.(ts|js|mjs)$/, '') === name) {
      return full
    }
  }
  return null
}
