export interface SlashCommand {
  id: string
  name: string
  description?: string
  category: 'builtin' | 'prompt' | 'skill' | 'extension'
}

export const BUILTIN_COMMANDS: SlashCommand[] = [
  { id: 'model', name: '/model', category: 'builtin' },
  { id: 'thinking', name: '/thinking', category: 'builtin' },
  { id: 'clear', name: '/clear', category: 'builtin' },
  { id: 'compact', name: '/compact', category: 'builtin' },
  { id: 'new', name: '/new', category: 'builtin' },
  { id: 'fork', name: '/fork', category: 'builtin' },
  { id: 'clone', name: '/clone', category: 'builtin' },
  { id: 'tree', name: '/tree', category: 'builtin' },
  { id: 'export', name: '/export', category: 'builtin' },
  { id: 'share', name: '/share', category: 'builtin' },
  { id: 'import', name: '/import', category: 'builtin' },
  { id: 'session', name: '/session', category: 'builtin' },
  { id: 'copy', name: '/copy', category: 'builtin' },
  { id: 'name', name: '/name', category: 'builtin' },
  { id: 'login', name: '/login', category: 'builtin' },
  { id: 'logout', name: '/logout', category: 'builtin' },
  { id: 'reload', name: '/reload', category: 'builtin' },
  { id: 'changelog', name: '/changelog', category: 'builtin' },
  { id: 'settings', name: '/settings', category: 'builtin' },
  { id: 'scoped-models', name: '/scoped-models', category: 'builtin' },
  { id: 'resume', name: '/resume', category: 'builtin' },
  { id: 'hotkeys', name: '/hotkeys', category: 'builtin' },
  { id: 'bug', name: '/bug', category: 'builtin' },
]

export const BUILTIN_CMD_I18N: Record<string, string> = {
  model: 'composer:commands.model',
  thinking: 'composer:commands.thinking',
  clear: 'composer:commands.clear',
  compact: 'composer:commands.compact',
  new: 'composer:commands.new',
  fork: 'composer:commands.fork',
  clone: 'composer:commands.clone',
  tree: 'composer:commands.tree',
  export: 'composer:commands.export',
  share: 'composer:commands.share',
  import: 'composer:commands.import',
  session: 'composer:commands.session',
  copy: 'composer:commands.copy',
  name: 'composer:commands.name',
  login: 'composer:commands.login',
  logout: 'composer:commands.logout',
  reload: 'composer:commands.reload',
  changelog: 'composer:commands.changelog',
  settings: 'composer:commands.settings',
  'scoped-models': 'composer:commands.scoped-models',
  resume: 'composer:commands.resume',
  hotkeys: 'composer:commands.hotkeys',
  bug: 'composer:commands.bug',
}

export const CATEGORY_COLORS: Record<string, string> = {
  builtin: 'bg-primary/15 text-primary',
  prompt: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
  skill: 'bg-purple-500/15 text-purple-600 dark:text-purple-400',
  extension: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
}

export const CATEGORY_LABEL_I18N: Record<string, string> = {
  builtin: 'composer:category.builtin',
  prompt: 'composer:category.prompt',
  skill: 'composer:category.skill',
  extension: 'composer:category.extension',
}