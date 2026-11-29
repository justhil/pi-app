import { describe, expect, it, vi } from 'vitest'
import { runPackageOp } from '../preview/package-ops'

type Call = { method: string; args: unknown[] }

function fakeSdk(opts: { trusted?: boolean; removeResult?: boolean; drainErrors?: Array<{ scope: string; error: unknown }> } = {}) {
  const calls: Call[] = []
  const created: Array<{ cwd: string; agentDir: string; options: unknown }> = []
  let progress: ((e: { type: string; action: string; source: string; message?: string }) => void) | undefined
  const pmOptions: Array<Record<string, unknown>> = []
  const sdk = {
    getAgentDir: () => '/agent',
    ProjectTrustStore: class {
      constructor(public dir: string) {}
      get() {
        return opts.trusted === true
      }
    },
    SettingsManager: {
      create(cwd: string, agentDir: string, options?: unknown) {
        created.push({ cwd, agentDir, options })
        return { flush: async () => undefined, drainErrors: () => opts.drainErrors ?? [] }
      },
    },
    DefaultPackageManager: class {
      constructor(o: Record<string, unknown>) {
        pmOptions.push(o)
      }
      setProgressCallback(cb: typeof progress) {
        progress = cb
      }
      listConfiguredPackages() {
        return [
          { source: 'npm:a', scope: 'user', filtered: false, installedPath: '/x/a' },
          { source: 'git:b', scope: 'project', filtered: true },
        ]
      }
      async installAndPersist(...args: unknown[]) {
        calls.push({ method: 'install', args })
        progress?.({ type: 'start', action: 'install', source: 'npm:a', message: 'Installing npm:a' })
      }
      async removeAndPersist(...args: unknown[]) {
        calls.push({ method: 'remove', args })
        return opts.removeResult ?? true
      }
      async update(...args: unknown[]) {
        calls.push({ method: 'update', args })
        progress?.({ type: 'result', action: 'update', source: 'npm:a', message: 'npm:a 1.0.0 -> 1.1.0' })
      }
      async checkForAvailableUpdates() {
        return [{ source: 'npm:a', displayName: 'a', type: 'npm', scope: 'user' }]
      }
    },
    ModelRuntime: {
      create: vi.fn(async () => ({
        refresh: async () => ({
          errors: new Map<string, Error & { code?: string }>([['anthropic', Object.assign(new Error('expired'), { code: 'oauth' })]]),
        }),
      })),
    },
  }
  return { sdk, calls, created, pmOptions }
}

describe('runPackageOp', () => {
  it('lists configured packages with saved project trust and no terminal output', async () => {
    const { sdk, created, pmOptions } = fakeSdk({ trusted: false })
    const res = await runPackageOp(sdk, { op: 'list', cwd: '/proj', agentDir: '/agent' })
    expect(res.projectTrusted).toBe(false)
    expect(res.packages).toEqual([
      { source: 'npm:a', scope: 'user', filtered: false, installedPath: '/x/a' },
      { source: 'git:b', scope: 'project', filtered: true, installedPath: null },
    ])
    expect(created[0].options).toEqual({ projectTrusted: false })
    expect(pmOptions[0].commandOutput).toBe('capture')
  })

  it('installs for this project only after the user chose it, and returns the progress log', async () => {
    const { sdk, calls, created } = fakeSdk({ trusted: false })
    const res = await runPackageOp(sdk, { op: 'install', cwd: '/proj', agentDir: '/agent', source: ' npm:a ', local: true })
    expect(calls).toEqual([{ method: 'install', args: ['npm:a', { local: true }] }])
    expect(created[0].options).toEqual({ projectTrusted: true })
    expect(res.log).toEqual(['Installing npm:a'])
  })

  it('surfaces a settings write error for the target scope', async () => {
    const { sdk } = fakeSdk({ drainErrors: [{ scope: 'global', error: new Error('EACCES') }] })
    await expect(runPackageOp(sdk, { op: 'install', cwd: '/p', agentDir: '/agent', source: 'npm:a' })).rejects.toThrow('EACCES')
  })

  it('reports a removal that matched nothing', async () => {
    const { sdk } = fakeSdk({ removeResult: false })
    await expect(runPackageOp(sdk, { op: 'remove', cwd: '/p', agentDir: '/agent', source: 'npm:zzz' })).rejects.toThrow('PACKAGE_NOT_FOUND')
  })

  it('requires a source for install and remove', async () => {
    const { sdk } = fakeSdk()
    await expect(runPackageOp(sdk, { op: 'install', cwd: '/p', agentDir: '/agent', source: '  ' })).rejects.toThrow('PACKAGE_SOURCE_REQUIRED')
  })

  it('updates all packages and returns what changed', async () => {
    const { sdk, calls } = fakeSdk({ trusted: true })
    const res = await runPackageOp(sdk, { op: 'update', cwd: '/p', agentDir: '/agent' })
    expect(calls).toEqual([{ method: 'update', args: [undefined] }])
    expect(res.updated).toEqual(['npm:a 1.0.0 -> 1.1.0'])
  })

  it('lists available updates', async () => {
    const { sdk } = fakeSdk()
    const res = await runPackageOp(sdk, { op: 'checkUpdates', cwd: '/p', agentDir: '/agent' })
    expect(res.updates).toEqual([{ source: 'npm:a', displayName: 'a', type: 'npm', scope: 'user' }])
  })

  it('refreshes model catalogs and only warns about expired logins', async () => {
    const { sdk } = fakeSdk()
    const res = await runPackageOp(sdk, { op: 'refreshModels', cwd: '/p', agentDir: '/agent' })
    expect(res.warnings).toEqual(['anthropic: expired'])
    expect(sdk.ModelRuntime.create).toHaveBeenCalledWith(expect.objectContaining({ allowModelNetwork: false }))
  })
})
