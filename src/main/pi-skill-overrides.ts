import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { isSkillPathEnabled } from '@shared/skill-catalog'
import { skillStorageKey } from './pi-resources-editor'
import { resolveActiveAgentDir, resolveActiveAgentSettingsFile } from './agent-dir'

function globalSettingsFile(): string {
  return resolveActiveAgentSettingsFile()
}

export type DesktopSkillOverrides = Record<string, boolean>

// Only a missing file is safe to initialize. A failed migration must leave both
// the settings file and the legacy electron-store entries available for retry.
function readSettingsForUpdate(): Record<string, unknown> {
  let text: string
  try {
    text = readFileSync(globalSettingsFile(), 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  const settings: unknown = JSON.parse(text)
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('PI_SETTINGS_INVALID_JSON: expected a settings object')
  }
  return settings as Record<string, unknown>
}

export function readGlobalSettingsJson(): Record<string, unknown> {
  try {
    return readSettingsForUpdate()
  } catch {
    return {}
  }
}

export function getDesktopSkillOverrides(): DesktopSkillOverrides {
  return skillOverridesFrom(readGlobalSettingsJson())
}

function skillOverridesFrom(settings: Record<string, unknown>): DesktopSkillOverrides {
  const raw = settings.desktopSkillOverrides
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: DesktopSkillOverrides = {}
  for (const [k, v] of Object.entries(raw)) {
    if (v === false) out[k] = false
    if (v === true) out[k] = true
  }
  return out
}

/** 未写入或 true → 启用；仅 false 为禁用 */
export function isSkillEnabled(name: string, path: string | undefined, overrides: DesktopSkillOverrides): boolean {
  if (path && !isSkillPathEnabled(path, overrides)) return false
  if (!path && overrides[skillStorageKey(name)] === false) return false
  return true
}

export function setSkillEnabledInGlobal(name: string, path: string | undefined, enabled: boolean): DesktopSkillOverrides {
  const key = skillStorageKey(name, path || undefined)
  const settings = readSettingsForUpdate()
  const overrides = skillOverridesFrom(settings)
  if (enabled) {
    delete overrides[key]
    delete overrides[skillStorageKey(name)]
  } else {
    overrides[key] = false
  }
  settings.desktopSkillOverrides = overrides
  const dir = resolveActiveAgentDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(globalSettingsFile(), JSON.stringify(settings, null, 2), 'utf-8')
  return overrides
}

/** 批量写入 desktopSkillOverrides，只落盘一次 */
export function applySkillOverridesBatch(
  changes: Array<{ name: string; path?: string; enabled: boolean }>,
): DesktopSkillOverrides {
  if (changes.length === 0) return getDesktopSkillOverrides()
  const settings = readSettingsForUpdate()
  const overrides = skillOverridesFrom(settings)
  for (const { name, path, enabled } of changes) {
    const key = skillStorageKey(name, path || undefined)
    if (enabled) {
      delete overrides[key]
      delete overrides[skillStorageKey(name)]
    } else {
      overrides[key] = false
    }
  }
  settings.desktopSkillOverrides = overrides
  const dir = resolveActiveAgentDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(globalSettingsFile(), JSON.stringify(settings, null, 2), 'utf-8')
  return overrides
}

/** 一次性：把旧版 electron-store skillOverrides 迁到全局 settings */
export function migrateElectronSkillOverrides(
  legacy: Record<string, boolean> | undefined,
): DesktopSkillOverrides {
  if (!legacy || Object.keys(legacy).length === 0) return getDesktopSkillOverrides()
  const settings = readSettingsForUpdate()
  const merged = skillOverridesFrom(settings)
  for (const [k, v] of Object.entries(legacy)) {
    if (v === false) merged[k] = false
  }
  settings.desktopSkillOverrides = merged
  const dir = resolveActiveAgentDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(globalSettingsFile(), JSON.stringify(settings, null, 2), 'utf-8')
  return merged
}