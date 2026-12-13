// Extension Probe - inspects extension capabilities
// Scans: .pi/extensions (project), ~/.pi/agent/extensions (global), pi packages

import { existsSync, readdirSync, statSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { getActiveAgentDir } from './active-dirs'

export interface ExtensionProbeResult {
  id: string
  name: string
  description?: string
  version?: string
  source: 'project' | 'global' | 'package'
  packageName?: string
  registeredTools: string[]
  registeredCommands: string[]
  hasUI: boolean
  compatibility: 'native' | 'basic' | 'headless' | 'blocked'
  adapterId?: string
  /** All adapters matched by this package's tools */
  adapterIds?: string[]
  /** C-layer TUI-only decoration flag */
  tuiOnly?: boolean
  loadError?: string
  enabled: boolean
  capabilitySource?: 'static' | 'runtime'
  runtimeLoaded?: boolean
  /** 是否已进入 settings.packages，会被 pi Worker 加载 */
  inSettingsPackages?: boolean
  /** 未进 Worker 时的说明 */
  workerLoadHint?: string
  /** 建议写入 settings.packages 的条目 */
  suggestedPackageEntry?: string
  /** 与 ~/.pi/agent/settings.json（或项目 .pi/settings.json）中 pi 启停一致 */
  piSync?: boolean
  piEnabled?: boolean
  piScope?: 'user' | 'project'
  packageSource?: string
  packageRoot?: string
  mainFilePath?: string
  packageResourcePaths?: string[]
  toggleTarget?: import('../main/pi-package-resource-toggle.js').PiExtensionToggleTarget
}

import { v2ToolMap, resolveV2ByPluginName } from './adapter-loader.js'

// Merged known-tools map from v2 adapter.json. Refreshed per probeExtensions() call.
let KNOWN_TOOLS: Record<string, string> = {}
// cwd for the current probe pass (avoids threading cwd through every helper).
let CURRENT_CWD = ''

function tierToCompatibility(tier: string): ExtensionProbeResult['compatibility'] {
  if (tier === 'native') return 'native'
  if (tier === 'partial') return 'basic'
  return 'headless'
}

/** Resolve adapter meta from v2 catalog (single source). tier 'none' => TUI-only decoration. */
function applyPluginAdapterFields(result: ExtensionProbeResult): void {
  const adapter = resolveV2ByPluginName(result.name, result.packageName, CURRENT_CWD)
  if (adapter && adapter.tier !== 'none') {
    result.adapterId = adapter.id
    result.adapterIds = [adapter.id]
    result.compatibility = tierToCompatibility(adapter.tier)
    return
  }
  result.adapterId = undefined
  result.adapterIds = undefined
  if (adapter && adapter.tier === 'none') {
    result.compatibility = 'blocked'
    result.tuiOnly = true
    return
  }
  if (result.registeredTools.length || result.registeredCommands.length) {
    result.compatibility = result.hasUI ? 'basic' : 'headless'
  } else if (result.hasUI) {
    result.compatibility = 'basic'
  } else {
    result.compatibility = 'headless'
  }
}

const UI_PATTERNS = ['ctx.ui', 'pi.ui', 'registerShortcut', 'setWidget', 'customComponent', 'ctx.ui.custom', 'pi.ui.custom']

// Parse a single extension source file -> tools/commands/ui/compat
function parseExtensionSource(src: string, result: ExtensionProbeResult): void {
  const tools = new Set<string>()
  const commands = new Set<string>()

  for (const m of src.matchAll(/registerTool\??\s*\(\s*\{[^}]*?name:\s*['"]([^'"]+)['"]/gs)) tools.add(m[1])
  for (const m of src.matchAll(/registerTool\??\s*\(\s*['"]([^'"]+)['"]/g)) tools.add(m[1])
  for (const m of src.matchAll(/defineTool\s*\(\s*\{[^}]*?name:\s*['"]([^'"]+)['"]/gs)) tools.add(m[1])
  // pick up known tool names from object literals
  for (const m of src.matchAll(/\bname:\s*['"]([a-z_][a-z0-9_]*)['"]/gi)) {
    if (KNOWN_TOOLS[m[1]]) tools.add(m[1])
  }
  const cmdPatterns = [
    /registerCommand\??\s*\(\s*['"]([^'"]+)['"]/g,
    /\bregisterCommand\??\s*\(\s*\{[^}]*?name:\s*['"]([^'"]+)['"]/gs,
    /\bpi\.registerCommand\s*\(\s*['"]([^'"]+)['"]/g,
    /\bctx\.registerCommand\s*\(\s*['"]([^'"]+)['"]/g,
  ]
  for (const re of cmdPatterns) {
    for (const m of src.matchAll(re)) {
      const name = m[1]?.trim()
      if (name && !name.includes(' ')) commands.add(name)
    }
  }

  result.registeredTools = Array.from(tools)
  result.registeredCommands = Array.from(commands)
  result.hasUI = UI_PATTERNS.some((p) => src.includes(p))

  applyPluginAdapterFields(result)
}

function readPackageJson(pkgDir: string): Record<string, unknown> | null {
  const p = join(pkgDir, 'package.json')
  if (!existsSync(p)) return null
  try { return JSON.parse(readFileSync(p, 'utf-8')) } catch (e) { return null }
}

function findGitPackageDirs(agentDir: string): string[] {
  const gitRoot = join(agentDir, 'git')
  if (!existsSync(gitRoot)) return []
  const dirs: string[] = []
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return
    let entries: string[] = []
    try { entries = readdirSync(dir) } catch (e) { return }
    for (const name of entries) {
      if (name === '.git' || name === 'node_modules' || name.startsWith('.')) continue
      const full = join(dir, name)
      let isDir = false
      try { isDir = statSync(full).isDirectory() } catch (e) { continue }
      if (!isDir) continue
      if (existsSync(join(full, 'package.json'))) {
        dirs.push(full)
        continue
      }
      walk(full, depth + 1)
    }
  }
  walk(gitRoot, 0)
  return dirs
}

function resolveGitPackageDir(agentDir: string, repoName: string): string | null {
  for (const dir of findGitPackageDirs(agentDir)) {
    if (dir.endsWith(`/${repoName}`) || dir.endsWith(`\\${repoName}`)) return dir
    const pkg = readPackageJson(dir)
    if (pkg?.name === repoName) return dir
  }
  return null
}

// Find install dir: npm node_modules first, then local-packages/relative path, then ~/.pi/agent/git/<host>/<owner>/<repoName>
function resolvePackageDir(name: string, agentDir?: string): string | null {
  const ad = agentDir || getActiveAgentDir()
  const nm = join(ad, 'npm', 'node_modules')
  const direct = join(nm, name)
  if (existsSync(direct) && statSync(direct).isDirectory()) return direct
  const localDir = resolve(ad, name)
  if (existsSync(localDir) && statSync(localDir).isDirectory()) return localDir
  return resolveGitPackageDir(ad, name)
}

// Parse source string from settings.json package entries
function parsePackageSource(source: unknown): { type: 'npm' | 'git' | 'local'; name: string } | null {
  if (typeof source === 'string') {
    if (source.startsWith('npm:')) return { type: 'npm', name: source.slice(4).replace(/@[^/@]+$/, '') }
    if (source.startsWith('git:') || source.startsWith('http')) {
      // github.com/justhil/pi-image-gen -> pi-image-gen
      const m = source.match(/\/([^/]+?)(?:\.git)?$/)
      if (m) return { type: 'git', name: m[1] }
    }
    return { type: 'local', name: source }
  }
  return null
}

export function probeExtensions(cwd: string): ExtensionProbeResult[] {
  const results: ExtensionProbeResult[] = []
  const agentDir = getActiveAgentDir()
  CURRENT_CWD = cwd

  // Refresh known-tools from v2 adapter.json for this project.
  try { KNOWN_TOOLS = { ...v2ToolMap(cwd) } } catch (e) { KNOWN_TOOLS = {} }

  // 1. Scan project .pi/extensions
  scanExtDir(join(cwd, '.pi', 'extensions'), 'project', results)
  // 2. Scan global ~/.pi/agent/extensions
  scanExtDir(join(agentDir, 'extensions'), 'global', results)
  // 3. Scan pi packages from settings.json
  scanPackages(agentDir, results)

  // 4. Git clones under ~/.pi/agent/git (often not duplicated in settings.packages)
  scanGitClones(agentDir, results)

  return results
}

/** Probe git-installed packages even when missing from settings.packages (desktop visibility only). */
function scanGitClones(agentDir: string, results: ExtensionProbeResult[]) {
  const seen = new Set(results.flatMap((r) => [r.packageName, r.name].filter(Boolean) as string[]))
  for (const pkgDir of findGitPackageDirs(agentDir)) {
    const pkg = readPackageJson(pkgDir)
    if (!pkg) continue
    const repo = pkgDir.split(/[\\/]/).pop() || String(pkg.name ?? '')
    const pkgName = String(pkg.name || repo)
    if (seen.has(pkgName) || seen.has(repo)) continue
    const merged = buildPackageProbeResult(pkgDir, pkg, repo, undefined)
    if (!merged) continue
    merged.id = `git:${pkgDir.slice(join(agentDir, 'git').length + 1).replace(/\\/g, '/')}`
    merged.packageName = repo
    merged.inSettingsPackages = false
    merged.suggestedPackageEntry = suggestPackageEntryFromDir(pkgDir, pkg)
    if (merged.suggestedPackageEntry) merged.packageSource = merged.suggestedPackageEntry
    merged.packageRoot = pkgDir
    merged.workerLoadHint =
      '已在 ~/.pi/agent/git 发现，但未写入 settings.json → packages，Pi Worker 不会加载其扩展。'
    results.push(merged)
    seen.add(pkgName)
    seen.add(repo)
  }
}

function buildPackageProbeResult(
  pkgDir: string,
  pkg: Record<string, unknown>,
  parsedName: string,
  overrides: string[] | undefined,
): ExtensionProbeResult | null {
  let extFiles: string[] = []
  const pi = pkg.pi as { extensions?: string[] } | undefined
  if (pi?.extensions && Array.isArray(pi.extensions)) {
    extFiles = pi.extensions
  } else if (pkg.main) {
    extFiles = [String(pkg.main)]
  } else if (existsSync(join(pkgDir, 'index.ts'))) {
    extFiles = ['./index.ts']
  }

  const merged: ExtensionProbeResult = {
    id: `package:${parsedName}`,
    name: String(pkg.name || parsedName),
    description: pkg.description != null ? String(pkg.description) : undefined,
    version: pkg.version != null ? String(pkg.version) : undefined,
    source: 'package',
    packageName: String(pkg.name || parsedName),
    enabled: true,
    registeredTools: [],
    registeredCommands: [],
    hasUI: false,
    compatibility: 'blocked',
  }

  if (extFiles.length === 0) {
    scanPackageForKnownTools(pkgDir, merged)
    if (merged.registeredTools.length === 0 && merged.registeredCommands.length === 0 && !merged.hasUI) return null
    finalizeCompat(merged)
    return merged
  }

  const disabled = new Set<string>()
  for (const o of overrides || []) {
    if (o.startsWith('-')) disabled.add(o.replace(/\\/g, '/').replace(/^[-+]/, '').replace(/^\.\//, ''))
  }
  merged.enabled = extFiles.some((f) => !disabled.has(f.replace(/^\.\//, '')))

  for (const rel of extFiles) {
    const cleanRel = rel.replace(/\\/g, '/').replace(/^\.\//, '')
    if (disabled.has(cleanRel)) continue
    const fullPath = resolve(pkgDir, cleanRel)
    if (!existsSync(fullPath)) continue
    let candidateFiles = [fullPath]
    try {
      if (statSync(fullPath).isDirectory()) {
        candidateFiles = readdirSync(fullPath)
          .filter((f) => /\.(ts|js|mjs)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.(test|spec)\./.test(f))
          .map((f) => join(fullPath, f))
      }
    } catch (e) { continue }
    for (const file of candidateFiles) {
      try {
        if (!statSync(file).isFile()) continue
        const src = readFileSync(file, 'utf-8')
        const tmp: ExtensionProbeResult = {
          id: '', name: '', source: 'package', enabled: true,
          registeredTools: [], registeredCommands: [], hasUI: false, compatibility: 'blocked',
        }
        parseExtensionSource(src, tmp)
        mergeResult(merged, tmp)
      } catch (e) { /* ignore */ }
    }
  }
  scanPackageForKnownTools(pkgDir, merged)
  finalizeCompat(merged)
  return merged
}

function scanExtDir(dir: string, source: 'project' | 'global', results: ExtensionProbeResult[]) {
  if (!existsSync(dir)) return
  let entries: string[]
  try { entries = readdirSync(dir) } catch (e) { return }

  for (const name of entries) {
    const extPath = join(dir, name)
    let isDir = false
    try { isDir = statSync(extPath).isDirectory() } catch (e) { continue }
    if (!isDir && !/\.(ts|js|mjs)$/.test(name)) continue
    if (!isDir && /\.(json|md|bak|d\.ts)$/.test(name)) continue

    const id = `${source}:${name.replace(/\.(ts|js|mjs)$/, '')}`
    const result: ExtensionProbeResult = {
      id, name: name.replace(/\.(ts|js|mjs)$/, ''), source, enabled: true,
      registeredTools: [], registeredCommands: [], hasUI: false, compatibility: 'blocked',
    }

    const sourceFile = isDir
      ? (existsSync(join(extPath, 'index.ts')) ? join(extPath, 'index.ts')
        : existsSync(join(extPath, 'src', 'index.ts')) ? join(extPath, 'src', 'index.ts')
        : existsSync(join(extPath, 'index.js')) ? join(extPath, 'index.js') : null)
      : extPath
    result.mainFilePath = sourceFile ?? undefined

    if (sourceFile && existsSync(sourceFile)) {
      try {
        if (isDir) {
          const pkg = readPackageJson(extPath)
          if (pkg?.name) result.name = String(pkg.name)
          if (pkg?.description) result.description = String(pkg.description)
          if (pkg?.version) result.version = String(pkg.version)
        }
        parseExtensionSource(readFileSync(sourceFile, 'utf-8'), result)
      } catch (e) { result.loadError = String(e) }
    }
    results.push(result)
  }
}

/** The SDK resolves the concrete project install root (including git and local packages). */
export function probeProjectPackage(pkgDir: string, source: string, cwd: string): ExtensionProbeResult | null {
  const pkg = readPackageJson(pkgDir)
  const parsed = parsePackageSource(source)
  if (!pkg || !parsed) return null
  CURRENT_CWD = cwd
  KNOWN_TOOLS = { ...v2ToolMap(cwd) }
  const probe = buildPackageProbeResult(pkgDir, pkg, parsed.name, undefined)
  if (!probe) return null
  return { ...probe, id: 'project-package:' + source, piScope: 'project', inSettingsPackages: true, packageSource: source, packageRoot: pkgDir }
}

function scanPackages(agentDir: string, results: ExtensionProbeResult[]) {
  const settingsPath = join(agentDir, 'settings.json')
  if (!existsSync(settingsPath)) return
  let settings: Record<string, unknown>
  try { settings = JSON.parse(readFileSync(settingsPath, 'utf-8')) } catch (e) { return }

  const packages = settings.packages || []
  if (!Array.isArray(packages)) return

  for (const entry of packages) {
    // entry can be a string ("npm:foo") or { source: "npm:foo", extensions: ["+index.ts", "-x.ts"], ... }
    let sourceStr: string
    let overrides: string[] | undefined
    if (typeof entry === 'string') {
      sourceStr = entry
    } else if (entry && typeof entry === 'object') {
      sourceStr = entry.source
      overrides = entry.extensions
    } else {
      continue
    }

    const parsed = parsePackageSource(sourceStr)
    if (!parsed) continue

    const pkgDir = resolvePackageDir(parsed.name, agentDir)
    if (!pkgDir) continue

    const pkg = readPackageJson(pkgDir)
    if (!pkg) continue

    const merged = buildPackageProbeResult(pkgDir, pkg, parsed.name, overrides)
    if (merged) {
      merged.piScope = 'user'
      merged.inSettingsPackages = true
      merged.packageSource = sourceStr
      merged.packageRoot = pkgDir
      results.push(merged)
    }
  }
}

function suggestPackageEntryFromDir(pkgDir: string, pkg: Record<string, unknown>): string | undefined {
  const norm = pkgDir.replace(/\\/g, '/')
  const marker = '/.pi/agent/git/'
  const idx = norm.indexOf(marker)
  if (idx >= 0) {
    const suffix = norm.slice(idx + marker.length)
    return `git:${suffix}`
  }
  if (pkg?.name && String(pkg.name).startsWith('npm:') === false) {
    return `npm:${pkg.name}`
  }
  return undefined
}

function mergeResult(merged: ExtensionProbeResult, tmp: ExtensionProbeResult): void {
  tmp.registeredTools.forEach((t) => { if (!merged.registeredTools.includes(t)) merged.registeredTools.push(t) })
  tmp.registeredCommands.forEach((c) => { if (!merged.registeredCommands.includes(c)) merged.registeredCommands.push(c) })
  if (tmp.hasUI) merged.hasUI = true
  applyPluginAdapterFields(merged)
}

function finalizeCompat(merged: ExtensionProbeResult): void {
  applyPluginAdapterFields(merged)
}

// Recursively scan a package dir for known tool/command names and UI patterns
function scanPackageForKnownTools(pkgDir: string, merged: ExtensionProbeResult): void {
  const files: string[] = []
  let visited = 0
  try {
    const walk = (d: string, depth = 0) => {
      if (depth > 6 || files.length >= 60 || visited >= 500) return
      for (const name of readdirSync(d)) {
        if (files.length >= 60 || visited++ >= 500) break;
        if (name === 'node_modules' || name.startsWith('.')) continue
        const full = join(d, name)
        let st
        try { st = statSync(full) } catch (e) { continue }
        if (st.isDirectory()) walk(full, depth + 1)
        else if (/\.(ts|js|mjs)$/.test(name) && !/\.d\.ts$/.test(name) && !/\.test\./.test(name) && !/\.spec\./.test(name)) files.push(full)
      }
    }
    walk(pkgDir)
  } catch (e) { return }

  for (const f of files.slice(0, 60)) { // cap scan
    try {
      const src = readFileSync(f, 'utf-8')
      // match known tool names
      for (const toolName of Object.keys(KNOWN_TOOLS)) {
        const re = new RegExp(`(['\""])${toolName}\\1`, 'g')
        if (re.test(src) && !merged.registeredTools.includes(toolName)) {
          merged.registeredTools.push(toolName)
        }
      }
      if (UI_PATTERNS.some((p) => src.includes(p))) merged.hasUI = true
    } catch (e) { void e }
  }
}

