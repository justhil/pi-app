import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (request: Record<string, unknown>) => Promise<unknown>>(),
  getSystemPrompt: vi.fn(),
  getContextPrompts: vi.fn(),
  getPromptTemplatesList: vi.fn(),
  reloadResources: vi.fn(),
  getSkillsList: vi.fn(),
  applySkillOverrides: vi.fn(),
  writeSkillDescription: vi.fn(),
  transferSkill: vi.fn(),
  skillDeleteTarget: vi.fn(),
  trashItem: vi.fn(),
  start: vi.fn(),
  listAgentsContextFiles: vi.fn(() => []),
  listPiBuiltinPromptFiles: vi.fn(() => []),
  listPluginInjectedPromptFiles: vi.fn(() => []),
  listPromptsOnDisk: vi.fn(() => []),
  workerManager: {
    isRunning: false,
    cwd: '',
  },
  currentProject: 'C:/repo' as string | null,
  agentDirExists: true,
}))

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  const existsSync = vi.fn((path: string) =>
    path === 'C:/Users/u/.pi/agent' ? mocks.agentDirExists : actual.existsSync(path),
  )
  return { ...actual, default: { ...actual, existsSync }, existsSync }
})
vi.mock('../../agent-dir', () => ({
  resolveActiveAgentDir: vi.fn(() => 'C:/Users/u/.pi/agent'),
}))

vi.mock('../registry', () => ({
  registerHandler: (channel: string, handler: (request: Record<string, unknown>) => Promise<unknown>) => {
    mocks.handlers.set(channel, handler)
  },
}))
vi.mock('../../worker-manager', () => ({
  workerManager: Object.assign(mocks.workerManager, {
    getContextPrompts: mocks.getContextPrompts,
    getPromptTemplatesList: mocks.getPromptTemplatesList,
    reloadResources: mocks.reloadResources,
    getSkillsList: mocks.getSkillsList,
    applySkillOverrides: mocks.applySkillOverrides,
    writeSkillDescription: mocks.writeSkillDescription,
    transferSkill: mocks.transferSkill,
    skillDeleteTarget: mocks.skillDeleteTarget,
    start: mocks.start,
    awaitReady: async () => {},
  }),
}))
vi.mock('electron', () => ({ shell: { trashItem: mocks.trashItem } }))
vi.mock('../../config-store', () => ({
  configStore: {
    get: vi.fn((key: string) => {
      if (key === 'currentProject') return mocks.currentProject
      if (key === 'skillPresentation') return {}
      return undefined
    }),
    getSkillOverrides: vi.fn(() => ({})),
    set: vi.fn(),
  },
}))
vi.mock('../../session-preview-process', () => ({
  sessionPreviewProcess: { getSystemPrompt: mocks.getSystemPrompt },
}))
vi.mock('../../pi-agent-settings-read', () => ({
  readPiAgentGlobalSettingsFromDisk: vi.fn(() => ({ defaultProvider: 'openai' })),
  readPiProjectSettingsFromDisk: vi.fn(() => ({ skills: ['.pi/skills/project-skill'] })),
}))
vi.mock('../../pi-resources-editor', () => ({
  listSkillsOnDisk: vi.fn(() => []),
  listPromptsOnDisk: mocks.listPromptsOnDisk,
  readTextFileSafe: vi.fn(),
  writeTextFileSafe: vi.fn(),
  skillStorageKey: vi.fn(() => 'skill'),
}))
vi.mock('../../pi-skill-overrides', () => ({
  getDesktopSkillOverrides: vi.fn(() => ({})),
  isSkillEnabled: vi.fn(() => true),
  setSkillEnabledInGlobal: vi.fn(() => ({})),
  applySkillOverridesBatch: vi.fn(),
  migrateElectronSkillOverrides: vi.fn(),
}))
vi.mock('../../pi-prompt-catalog', () => ({
  listAgentsContextFiles: mocks.listAgentsContextFiles,
  listPiBuiltinPromptFiles: mocks.listPiBuiltinPromptFiles,
  listPluginInjectedPromptFiles: mocks.listPluginInjectedPromptFiles,
  groupPromptCatalog: vi.fn(() => ({})),
  getGlobalSystemMd: vi.fn(() => 'C:/agent/SYSTEM.md'),
}))
vi.mock('../../resource-revisions', () => ({
  listRevisions: vi.fn(() => []),
  pushRevision: vi.fn(),
  restoreRevision: vi.fn(),
  readRevision: vi.fn(),
}))

import { registerSkillsResourceHandlers } from './skills-resources'

describe('system prompt resource preview', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.getSystemPrompt.mockReset().mockResolvedValue('assembled prompt')
    mocks.getContextPrompts.mockReset()
    mocks.getPromptTemplatesList.mockReset().mockResolvedValue([])
    mocks.reloadResources.mockReset().mockResolvedValue(undefined)
    mocks.getSkillsList.mockReset()
    mocks.applySkillOverrides.mockReset()
    mocks.writeSkillDescription.mockReset()
    mocks.transferSkill.mockReset()
    mocks.skillDeleteTarget.mockReset()
    mocks.trashItem.mockReset().mockResolvedValue(undefined)
    mocks.start.mockReset()
    mocks.listAgentsContextFiles.mockClear()
    mocks.listPiBuiltinPromptFiles.mockClear()
    mocks.listPluginInjectedPromptFiles.mockClear()
    mocks.listPromptsOnDisk.mockClear()
    mocks.workerManager.isRunning = false
    mocks.workerManager.cwd = ''
    mocks.currentProject = 'C:/repo'
    mocks.agentDirExists = true
    registerSkillsResourceHandlers()
  })

  // #96: 0.5.8 returned an empty, incomplete catalog whenever no project was open (home draft),
  // hiding every user-scope skill in ~/.pi/agent/skills.
  it('lists user-scope skills from a neutral agent-dir worker when no project is open', async () => {
    mocks.currentProject = null
    mocks.start.mockImplementation(async (cwd: string) => {
      mocks.workerManager.isRunning = true
      mocks.workerManager.cwd = cwd
      return { sessionId: 'sid' }
    })
    mocks.getSkillsList.mockResolvedValue({
      complete: true,
      projectTrusted: true,
      effectiveSkills: [],
      candidates: [{ key: 'k', name: 'find-skills', filePath: 'C:/Users/u/.pi/agent/skills/find-skills/SKILL.md', scope: 'user' }],
    })
    const handler = mocks.handlers.get('ipc:skills.list')

    const result = await handler?.({}) as { complete?: boolean; skills?: Array<{ name?: string }> }

    expect(mocks.start).toHaveBeenCalledWith('C:/Users/u/.pi/agent')
    expect(result.complete).toBe(true)
    expect(result.skills?.map((skill) => skill.name)).toEqual(['find-skills'])
  })

  it('keeps the empty catalog when no project is open and the agent dir is missing', async () => {
    mocks.currentProject = null
    mocks.agentDirExists = false
    const handler = mocks.handlers.get('ipc:skills.list')

    const result = await handler?.({}) as { complete?: boolean; skills?: unknown[] }

    expect(mocks.start).not.toHaveBeenCalled()
    expect(result.skills).toEqual([])
  })

  it('uses the isolated preview process while the session worker is idle', async () => {
    const handler = mocks.handlers.get('ipc:resource.read')
    await expect(handler?.({ path: 'pi-desktop://system-prompt-preview' })).resolves.toEqual({
      content: 'assembled prompt',
      path: 'pi-desktop://system-prompt-preview',
      revisions: [],
    })

    expect(mocks.getSystemPrompt).toHaveBeenCalledWith({
      cwd: 'C:/repo',
      globalSettings: { defaultProvider: 'openai' },
      projectSettings: { skills: ['.pi/skills/project-skill'] },
    })
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.getContextPrompts).not.toHaveBeenCalled()
  })

  it('does not reuse a live worker from another project', async () => {
    mocks.workerManager.isRunning = true
    mocks.workerManager.cwd = 'C:/project-a'
    const handler = mocks.handlers.get('ipc:resource.read')

    await expect(handler?.({ path: 'pi-desktop://system-prompt-preview' })).resolves.toEqual({
      content: 'assembled prompt',
      path: 'pi-desktop://system-prompt-preview',
      revisions: [],
    })

    expect(mocks.getSystemPrompt).toHaveBeenCalledWith(expect.objectContaining({ cwd: 'C:/repo' }))
    expect(mocks.getContextPrompts).not.toHaveBeenCalled()
  })

  it('does not build the prompt catalog from another project worker', async () => {
    mocks.workerManager.isRunning = true
    mocks.workerManager.cwd = 'C:/project-a'
    const handler = mocks.handlers.get('ipc:prompts.list')

    await handler?.({})

    expect(mocks.listAgentsContextFiles).toHaveBeenCalledWith('C:/repo')
    expect(mocks.listPiBuiltinPromptFiles).toHaveBeenCalledWith('C:/repo', true)
    expect(mocks.listPluginInjectedPromptFiles).toHaveBeenCalledWith('C:/repo')
    expect(mocks.listPromptsOnDisk).toHaveBeenCalledWith('C:/repo')
    expect(mocks.getContextPrompts).not.toHaveBeenCalled()
    expect(mocks.getPromptTemplatesList).not.toHaveBeenCalled()
  })

  it('lazily starts the current project worker before listing skills', async () => {
    mocks.start.mockImplementation(async (cwd: string) => {
      mocks.workerManager.isRunning = true
      mocks.workerManager.cwd = cwd
      return { sessionId: 'sid' }
    })
    mocks.getSkillsList.mockResolvedValue({
      complete: true,
      projectTrusted: true,
      effectiveSkills: [],
      candidates: [{
        key: 'host|C:/repo/.pi/skills/review/SKILL.md|local',
        runtimeId: 'host',
        name: 'review',
        description: 'Review code',
        filePath: 'C:/repo/.pi/skills/review/SKILL.md',
        source: 'local',
        scope: 'project',
        origin: 'top-level',
        enabled: true,
        effective: true,
        shadowed: false,
        command: '/skill:review',
        editable: true,
        movable: true,
        canCopyToUser: true,
        canCopyToProject: false,
      }],
    })
    const handler = mocks.handlers.get('ipc:skills.list')

    const result = await handler?.({}) as { skills?: Array<{ name?: string }> }

    expect(mocks.start).toHaveBeenCalledWith('C:/repo')
    expect(mocks.getSkillsList).toHaveBeenCalled()
    expect(result.skills?.[0]?.name).toBe('review')
  })

  it('authorizes skill mutations by opaque catalog key and reports reload failures', async () => {
    mocks.workerManager.isRunning = true
    mocks.applySkillOverrides.mockResolvedValue(1)
    mocks.reloadResources.mockRejectedValue(new Error('reload failed'))
    const handler = mocks.handlers.get('ipc:skills.applyOverrides')

    await expect(handler?.({
      changes: [{ key: 'host|/skills/review/SKILL.md|local', enabled: false, path: 'C:/forged' }],
    })).resolves.toEqual({ ok: false, error: 'reload failed' })

    expect(mocks.applySkillOverrides).toHaveBeenCalledWith([
      { key: 'host|/skills/review/SKILL.md|local', enabled: false },
    ])
  })

  it('moves the worker-resolved skill path to the trash, never a renderer path', async () => {
    mocks.workerManager.isRunning = true
    mocks.skillDeleteTarget.mockResolvedValue({ path: 'C:/Users/u/.pi/agent/skills/review', name: 'review' })
    const handler = mocks.handlers.get('ipc:skills.delete')

    await expect(handler?.({ key: 'host|/skills/review/SKILL.md|local', path: 'C:/forged' }))
      .resolves.toEqual({ ok: true, name: 'review' })
    expect(mocks.skillDeleteTarget).toHaveBeenCalledWith('host|/skills/review/SKILL.md|local')
    expect(mocks.trashItem).toHaveBeenCalledWith('C:/Users/u/.pi/agent/skills/review')
    expect(mocks.reloadResources).toHaveBeenCalled()

    mocks.skillDeleteTarget.mockRejectedValue(new Error('SKILL_READ_ONLY'))
    await expect(handler?.({ key: 'pkg' })).resolves.toEqual({ ok: false, error: 'SKILL_READ_ONLY' })
    expect(mocks.trashItem).toHaveBeenCalledTimes(1)
  })

  it('does not accept a renderer path for skill description writes', async () => {
    mocks.workerManager.isRunning = true
    mocks.writeSkillDescription.mockResolvedValue('Updated')
    const handler = mocks.handlers.get('ipc:skills.description.write')

    await expect(handler?.({
      key: 'host|/skills/review/SKILL.md|local',
      path: 'C:/forged',
      description: 'Updated',
    })).resolves.toEqual({ ok: true, description: 'Updated' })

    expect(mocks.writeSkillDescription).toHaveBeenCalledWith(
      'host|/skills/review/SKILL.md|local',
      'Updated',
    )
  })
})
