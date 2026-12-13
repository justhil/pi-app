import { describe, expect, it } from 'vitest'
import { BUILTIN_ADAPTERS } from './builtin-adapters'
import { parseAdapterDeclaration } from './adapter-validation'
import {
  findAdapterById,
  findAdapterByTool,
  loadAdapterCatalog,
  resolveV2ByPluginName,
  v2DisplayInfo,
  v2ToolMap,
  isStickySlashContinuation,
  resolveV2Slash,
  resolveV2SlashPrefix,
} from './adapter-loader'

describe('builtin adapter contracts', () => {
  const tools = v2ToolMap()
  it('compiles every bundled declaration exactly once', () => {
    const catalog = loadAdapterCatalog()
    expect(catalog.errors).toEqual([])
    expect(catalog.adapters.map((a) => a.id)).toEqual(BUILTIN_ADAPTERS.map((a) => a.id))
    expect(new Set(catalog.adapters.map((a) => a.id)).size).toBe(BUILTIN_ADAPTERS.length)
  })

  it.each(BUILTIN_ADAPTERS)('$id routes its package, tools, commands and writable fields', (adapter) => {
    const { id, match, install, config, slash } = adapter
    expect(findAdapterById(id)?.tier).toBe(adapter.tier)
    for (const name of [...(match.names ?? []), ...(install ? [install.source] : [])]) {
      expect(resolveV2ByPluginName(name)?.id, name).toBe(id)
    }
    for (const tool of match.tools ?? []) {
      expect(findAdapterByTool(tool)?.id, tool).toBe(id)
      expect(tools[tool]).toBe(id)
    }
    const commands = new Set([...(match.commands ?? []), ...Object.keys(slash ?? {})])
    expect(v2DisplayInfo(id)?.registeredCommands.sort()).toEqual([...commands].sort())
    for (const command of commands) {
      // pi-goal owns the shared /goal; pi-goal-x also advertises it.
      const owner = id === 'pi-goal-x' && command === '/goal' ? 'pi-goal' : id
      expect(resolveV2Slash(command), command).toMatchObject({ adapterId: owner, behavior: slash?.[command] ?? 'notify' })
    }
    for (const field of config?.sections?.flatMap((section) => section.fields ?? []) ?? []) {
      if (field.type === 'select' && field.options?.length && field.default != null) {
        expect(field.options, field.key).toContain(field.default)
      }
      if (!field.readOnly && (config?.configFile || config?.piSettingsKey)) {
        expect(config.localKeys?.includes(field.key) || config.piSettingsKey === field.key || !!config.fileKeyMap?.[field.key], field.key).toBe(true)
      }
    }
  })
})

it('accepts questionnaire timeout defaults only within the desktop timer range', () => {
  const parse = (timeoutSeconds: unknown) => parseAdapterDeclaration({
    id: 'local.questions', tier: 'partial', match: { names: ['local.questions'] },
    interact: { schema: 'questions', trigger: { tool: 'form' }, defaults: { timeoutSeconds } },
  })
  expect(parse(2.5)).toMatchObject({ adapter: { interact: { defaults: { timeoutSeconds: 2.5 } } } })
  for (const value of [-1, 0.0001, 2_147_484, Infinity, NaN, '30']) expect(parse(value)).toHaveProperty('error')
})

describe('isStickySlashContinuation', () => {
  it('allows TUI glued alphanumeric continuation', () => {
    expect(isStickySlashContinuation('goalfoo', 'goal')).toBe(true)
    expect(isStickySlashContinuation('goal_status', 'goal')).toBe(true)
  })

  it('rejects colon-namespaced skill invocations as sticky /skill', () => {
    expect(isStickySlashContinuation('skill:my-skill', 'skill')).toBe(false)
    expect(isStickySlashContinuation('skill:enable', 'skill')).toBe(false)
  })

  it('allows exact invocation match', () => {
    expect(isStickySlashContinuation('skill', 'skill')).toBe(true)
    expect(isStickySlashContinuation('skill:enable', 'skill:enable')).toBe(true)
  })
})

describe('resolveV2SlashPrefix skill routing', () => {
  it('opens skills-manager config only for bare /skill', () => {
    const resolved = resolveV2SlashPrefix('/skill')
    expect(resolved?.adapterId).toBe('@vanillagreen/pi-skills-manager')
    expect(resolved?.behavior).toBe('config-page')
  })

  it('does not route /skill:name into skills-manager config-page', () => {
    const resolved = resolveV2SlashPrefix('/skill:my-awesome-skill')
    expect(resolved).toBeNull()
  })

  it('still resolves exact /skill:enable catalog entry', () => {
    const resolved = resolveV2SlashPrefix('/skill:enable')
    expect(resolved?.adapterId).toBe('@vanillagreen/pi-skills-manager')
    expect(resolved?.behavior).toBe('notify')
  })

  it('opens a core panel for slashPanels commands', () => {
    const resolved = resolveV2Slash('/context')
    expect(resolved?.behavior).toBe('open-panel')
    expect(resolved?.panelId).toBe('context')
  })

  it('keeps TUI sticky prefix for /goalfoo', () => {
    const resolved = resolveV2SlashPrefix('/goalfoo')
    expect(resolved?.adapterId).toBe('pi-goal')
    expect(resolved?.behavior).toBe('notify')
  })

  it('exact resolve matches bare /skill', () => {
    expect(resolveV2Slash('/skill')?.behavior).toBe('config-page')
  })
})
