/** Project whitelist for the phone, grouped by parent folder so the list reads as names, not paths. */

export type ProjectGroup = {
  key: string
  label: string
  temporary?: boolean
  /** Holds the folders that were alone in their parent; each carries that parent as `hint`. */
  other?: boolean
  projects: Array<{ path: string; name: string; hint?: string }>
}

export const TEMPORARY_GROUP = 'temporary'
export const OTHER_GROUP = 'other'

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
const isDrive = (p: string) => /^[A-Za-z]:$/.test(p)

/** `/home/me/x` → `~/x`, `C:\Users\me\x` → `~\x`, WSL UNC stays as is. */
export function shortenHome(path: string): string {
  return path.replace(/^\/home\/[^/]+(?=\/|$)/, '~').replace(/^\/Users\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')
}

/**
 * Folders grouped by parent; desktop temporary chats (sandbox dirs named by a random id) form one
 * group of their own, shown by chat title and listed last. With `otherLabel`, folders that are
 * alone in their parent share one group (before the temporary one) instead of a group each.
 */
export function projectGroups(
  paths: string[],
  info: Record<string, { label?: string; temporary?: boolean }> = {},
  temporaryLabel = 'Temporary chats',
  otherLabel?: string,
): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>()
  const temporary: ProjectGroup = { key: TEMPORARY_GROUP, label: temporaryLabel, temporary: true, projects: [] }
  for (const path of paths) {
    const meta = info[path]
    if (meta?.temporary) {
      temporary.projects.push({ path, name: meta.label || norm(path).split('/').pop() || path })
      continue
    }
    const n = norm(path)
    const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/'
    // A drive root (`E:\`) has no parent folder: it forms its own group, named with its backslash.
    const drive = isDrive(n)
    const cut = drive ? -1 : n.lastIndexOf('/')
    const parentNorm = drive ? n : cut > 0 ? n.slice(0, cut) : '/'
    const parentRaw = sep === '\\' ? parentNorm.replace(/\//g, '\\') : parentNorm
    const parent = isDrive(parentNorm) ? `${parentRaw}\\` : parentRaw
    const key = parentNorm.toLowerCase()
    const name = drive ? `${n}\\` : n.slice(cut + 1) || path
    let g = groups.get(key)
    if (!g) {
      g = { key, label: shortenHome(parent), projects: [] }
      groups.set(key, g)
    }
    g.projects.push({ path, name })
  }
  let out = [...groups.values()]
  let other: ProjectGroup | null = null
  const singles = out.filter((g) => g.projects.length === 1)
  if (otherLabel && singles.length > 1) {
    other = {
      key: OTHER_GROUP,
      label: otherLabel,
      other: true,
      projects: singles.map((g) => ({ ...g.projects[0], hint: g.label === g.projects[0].name ? undefined : g.label })),
    }
    out = out.filter((g) => g.projects.length > 1)
  }
  for (const g of out) g.projects.sort((a, b) => a.name.localeCompare(b.name))
  // Bigger folders first (usually the workspace root), then alphabetical.
  out.sort((a, b) => b.projects.length - a.projects.length || a.label.localeCompare(b.label))
  if (other) {
    other.projects.sort((a, b) => a.name.localeCompare(b.name))
    out.push(other)
  }
  if (temporary.projects.length) out.push(temporary)
  return out
}
