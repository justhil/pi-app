// Only retain paths selected by the user, partitioned by project. Never persist search terms.
const recent = new Map<string, string[]>()

export function rememberDockFile(workspace: string | null, path: string) {
  if (!workspace) return
  const previous = recent.get(workspace) ?? []
  recent.delete(workspace)
  recent.set(workspace, [path, ...previous.filter(item => item !== path)].slice(0, 4))
  if (recent.size > 20) recent.delete(recent.keys().next().value!)
}

export function recentDockFiles(workspace: string | null) {
  return workspace ? recent.get(workspace) ?? [] : []
}
