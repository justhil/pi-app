import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applySkillOverridesBatch,
  getDesktopSkillOverrides,
  migrateElectronSkillOverrides,
  setSkillEnabledInGlobal,
} from './pi-skill-overrides'

let dir: string
let file: string
vi.mock('./agent-dir', () => ({
  resolveActiveAgentDir: () => dir,
  resolveActiveAgentSettingsFile: () => file,
}))

describe('desktop skill overrides', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pi-skill-settings-'))
    file = join(dir, 'settings.json')
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it.each(['{"theme":', 'null', '["keep me"]'])('refuses to migrate over invalid settings %s', (raw) => {
    writeFileSync(file, raw)
    expect(() => migrateElectronSkillOverrides({ 'name:old': false })).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(raw)
    expect(getDesktopSkillOverrides()).toEqual({})
  })

  it('does not replace unreadable JSON when applying single or batch changes', () => {
    const raw = '{"theme":'
    writeFileSync(file, raw)
    expect(() => setSkillEnabledInGlobal('one', undefined, false)).toThrow()
    expect(() => applySkillOverridesBatch([{ name: 'two', enabled: false }])).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(raw)
  })

  it('creates missing settings and preserves unrelated fields when retrying migration', () => {
    setSkillEnabledInGlobal('one', undefined, false)
    const settings = JSON.parse(readFileSync(file, 'utf8'))
    expect(settings.desktopSkillOverrides).toEqual({ 'name:one': false })
    writeFileSync(file, JSON.stringify({ ...settings, theme: 'dark' }))
    migrateElectronSkillOverrides({ 'name:old': false })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      theme: 'dark',
      desktopSkillOverrides: { 'name:one': false, 'name:old': false },
    })
  })
})
