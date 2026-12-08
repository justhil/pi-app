import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  commitAllSettingsSlices,
  getDirtySettingsSlices,
} from './settings-dirty-registry'
import { ModelsSettingsPanel } from './models-settings-panel'
import { useCliDialogStore } from '@renderer/features/cli/cli-dialog-store'
import { notifyProviderAuthChanged } from '@renderer/features/cli/cli-actions'

const appEventListeners = new Set<(event: { type: string }) => void>()

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn() },
  onAppEvent: (listener: (event: { type: string }) => void) => {
    appEventListeners.add(listener)
    return () => appEventListeners.delete(listener)
  },
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}))

// Defaults & thinking bindings have their own slice and test (model-defaults-section.test).
vi.mock('./model-defaults-section', () => ({ ModelDefaultsSection: () => null }))
vi.mock('./google-ai-plan-section', () => ({ GoogleAiPlanSection: () => null }))

vi.mock('./models-provider-card', () => ({
  ModelsProviderCard: ({
    onUpdateProvider,
    remoteIds = [],
    config,
    pid = '',
  }: {
    onUpdateProvider: (patch: { name: string }) => void
    remoteIds?: string[]
    config?: { providers?: Record<string, { name?: string; models?: Array<{ id: string }> }> }
    pid?: string
  }) => (
    <div data-testid={`editable-provider-${pid}`}>
      <span>{config?.providers?.[pid]?.name || pid}</span>
      <button type="button" onClick={() => onUpdateProvider({ name: 'Changed provider' })}>
        edit provider
      </button>
      <div>{remoteIds.map((id) => <span key={`remote:${id}`}>{id}</span>)}</div>
      <div>{(config?.providers?.[pid]?.models || []).map(({ id }) => <span key={`configured:${id}`}>{id}</span>)}</div>
    </div>
  ),
}))

const initialConfig = {
  providers: {
    custom: {
      name: 'Original provider',
      baseUrl: 'https://example.invalid/v1',
      models: [{ id: 'model-a' }],
    },
  },
}

const normalizedConfig = {
  providers: {
    custom: {
      name: 'Changed provider',
      baseUrl: 'https://example.invalid/v1',
      models: [{ id: 'model-a' }],
    },
  },
}

const availableModels = [
  {
    id: 'store-only',
    name: 'Store only',
    provider: 'custom',
    contextWindow: 128000,
    maxOutput: 4096,
    available: true,
  },
]

function getRequest(method: string) {
  return vi.mocked(ipcClient.invoke).mock.calls.filter(([name]) => name === method)
}

beforeEach(() => {
  vi.mocked(ipcClient.invoke).mockReset()
  appEventListeners.clear()
  useCliDialogStore.getState().close()
})

afterEach(() => {
  cleanup()
})

describe('ModelsSettingsPanel save', () => {
  it('separates editable user providers from the active Pi SDK catalog', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({
        models: [{
          ...availableModels[0],
          managedBy: 'active-sdk',
          auth: { supported: true, configured: true, source: 'stored', type: 'oauth' },
        }],
      })

    render(<ModelsSettingsPanel />)

    const userSection = await screen.findByTestId('user-provider-section')
    const sdkSection = screen.getByTestId('sdk-provider-section')
    expect(userSection).toHaveTextContent(/User-configured providers/i)
    expect(userSection).toHaveTextContent(/Original provider/i)
    expect(userSection).toContainElement(screen.getByRole('button', { name: /Add Provider/i }))
    expect(sdkSection).toHaveTextContent(/Active Pi SDK providers/i)
    expect(sdkSection).toHaveTextContent('store-only')
    expect(sdkSection).not.toContainElement(screen.getByRole('button', { name: /Add Provider/i }))
  })

  it('keeps overlapping provider ids in separate ownership sections', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: availableModels })

    render(<ModelsSettingsPanel />)

    const userSection = await screen.findByTestId('user-provider-section')
    const sdkSection = screen.getByTestId('sdk-provider-section')
    expect(userSection).toHaveTextContent('Original provider')
    expect(sdkSection).toHaveTextContent('custom')
    expect(userSection).toHaveTextContent('model-a')
    expect(sdkSection).toHaveTextContent('store-only')
  })

  it('writes the edited provider, reloads the normalized config, and clears dirty state', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: availableModels })
      .mockResolvedValueOnce({ ok: true, path: 'models.json' })
      .mockResolvedValueOnce({ path: 'models.json', config: normalizedConfig })
      .mockResolvedValueOnce({ models: availableModels })

    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'edit provider' }))
    await waitFor(() => expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['pi-models']))

    await act(async () => {
      await commitAllSettingsSlices()
    })

    expect(getRequest('pi.models.set')).toEqual([
      ['pi.models.set', { config: normalizedConfig }],
    ])
    expect(getRequest('pi.models.get')).toHaveLength(2)
    expect(getRequest('model.list')).toEqual([
      ['model.list', { scope: 'settings' }],
      ['model.list', { scope: 'settings' }],
      ['model.list', { scope: 'available' }],
    ])
    await waitFor(() => expect(getDirtySettingsSlices()).toEqual([]))
  })

  it('keeps the edited provider dirty and displays the write error', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: [] })
      .mockResolvedValueOnce({ ok: false, path: 'models.json', error: 'invalid provider config' })

    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'edit provider' }))

    await act(async () => {
      await expect(commitAllSettingsSlices()).rejects.toThrow('invalid provider config')
    })

    expect(getRequest('pi.models.get')).toHaveLength(1)
    expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['pi-models'])
    expect(screen.getByText('invalid provider config')).toBeTruthy()
  })

  it('keeps the edited provider dirty when post-save reload fails', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: [] })
      .mockResolvedValueOnce({ ok: true, path: 'models.json' })
      .mockRejectedValueOnce(new Error('reload failed'))

    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'edit provider' }))

    await act(async () => {
      await expect(commitAllSettingsSlices()).rejects.toThrow('reload failed')
    })

    expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['pi-models'])
    expect(screen.getByText('reload failed')).toBeTruthy()
  })

  it('shows configured models plus the non-network SDK settings snapshot', async () => {
    const providerSettingsModels = [
      ...availableModels,
      {
        id: 'model-a',
        name: 'Configured duplicate',
        provider: 'custom',
        contextWindow: 128000,
        maxOutput: 4096,
        available: true,
      },
      {
        id: 'logged-in',
        name: 'Logged in',
        provider: 'anthropic',
        contextWindow: 200000,
        maxOutput: 8192,
        available: true,
      },
    ]
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: providerSettingsModels })

    render(<ModelsSettingsPanel />)

    expect(await screen.findByText('store-only')).toBeTruthy()
    expect(screen.getByText('logged-in')).toBeTruthy()
    expect(screen.getAllByText('model-a')).toHaveLength(2)
    expect(getRequest('model.list')).toEqual([
      ['model.list', { scope: 'settings' }],
    ])
    expect(providerSettingsModels[0].available).toBe(true)
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('keeps SDK runtime rows read-only when the provider also exists in models.json', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({
        models: [{
          ...availableModels[0],
          managedBy: 'active-sdk',
          auth: { supported: true, configured: true, source: 'environment', type: 'api_key' },
        }],
      })
      .mockResolvedValueOnce({ ok: true, path: 'models.json' })
      .mockResolvedValueOnce({ path: 'models.json', config: normalizedConfig })
      .mockResolvedValueOnce({ models: availableModels })

    render(<ModelsSettingsPanel />)

    expect(await screen.findByText('store-only')).toBeTruthy()
    expect(screen.getByTestId('sdk-provider-section')).toHaveTextContent(/read-only/i)
    expect(screen.getByText(/API key.*environment/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'edit provider' }))
    await waitFor(() => expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['pi-models']))
    await act(async () => {
      await commitAllSettingsSlices()
    })

    expect(getRequest('pi.models.set')).toEqual([
      ['pi.models.set', { config: normalizedConfig }],
    ])
  })

  it('reloads the active-SDK projection after a runtime change event', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: { providers: {} } })
      .mockResolvedValueOnce({ models: availableModels })
      .mockResolvedValueOnce({ path: 'models.json', config: { providers: {} } })
      .mockResolvedValueOnce({ models: [{ ...availableModels[0], id: 'after-switch' }] })

    render(<ModelsSettingsPanel />)
    expect(await screen.findByText('store-only')).toBeTruthy()

    act(() => {
      for (const listener of appEventListeners) listener({ type: 'sdk-runtime-changed' })
    })

    expect(await screen.findByText('after-switch')).toBeTruthy()
    expect(getRequest('model.list')).toEqual([
      ['model.list', { scope: 'settings' }],
      ['model.list', { scope: 'settings' }],
    ])
  })

  it('shows SDK catalog providers as active-SDK managed read-only with redacted auth status', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: { providers: {} } })
      .mockResolvedValueOnce({
        models: [{
          ...availableModels[0],
          managedBy: 'active-sdk',
          auth: { supported: true, configured: true, source: 'stored', type: 'oauth' },
        }],
      })

    render(<ModelsSettingsPanel />)

    expect(await screen.findByText('custom')).toBeTruthy()
    expect(screen.getByText('store-only')).toBeTruthy()
    expect(screen.getByTestId('sdk-provider-section')).toHaveTextContent(/read-only/i)
    expect(screen.getByText(/OAuth.*stored/i)).toBeTruthy()
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('shows missing and unknown auth states without guessing from editable fields', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: { providers: {} } })
      .mockResolvedValueOnce({
        models: [
          {
            ...availableModels[0],
            available: false,
            managedBy: 'active-sdk',
            auth: { supported: true, configured: false },
          },
          {
            ...availableModels[0],
            id: 'unknown-auth',
            provider: 'legacy',
            managedBy: 'active-sdk',
            auth: { supported: false },
          },
        ],
      })

    render(<ModelsSettingsPanel />)

    expect(await screen.findByText(/auth not configured/i)).toBeTruthy()
    expect(screen.getByText(/auth status unavailable/i)).toBeTruthy()
  })

  it('displays SDK catalog models when models.json only has overrides and saves only the config draft', async () => {
    const overrideOnlyConfig = {
      providers: {
        custom: {
          name: 'Custom provider',
          models: [{ id: 'override-only' }],
          modelOverrides: { 'store-only': { contextWindow: 64000 } },
        },
      },
    }
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: overrideOnlyConfig })
      .mockResolvedValueOnce({ models: availableModels })
      .mockResolvedValueOnce({ ok: true, path: 'models.json' })
      .mockResolvedValueOnce({ path: 'models.json', config: overrideOnlyConfig })
      .mockResolvedValueOnce({ models: availableModels })

    render(<ModelsSettingsPanel />)

    expect(await screen.findByText('store-only')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'edit provider' }))
    await waitFor(() => expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['pi-models']))
    await act(async () => {
      await commitAllSettingsSlices()
    })

    expect(getRequest('pi.models.set')).toEqual([
      ['pi.models.set', { config: expect.objectContaining({
        providers: expect.objectContaining({
          custom: expect.objectContaining({
            models: [{ id: 'override-only' }],
            modelOverrides: { 'store-only': { contextWindow: 64000 } },
          }),
        }),
      }) }],
    ])
    expect(getRequest('model.list')).toEqual([
      ['model.list', { scope: 'settings' }],
      ['model.list', { scope: 'settings' }],
      ['model.list', { scope: 'available' }],
    ])
  })

  it('reloads straight away on an SDK runtime change when nothing is unsaved', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: [] })
      .mockResolvedValueOnce({ path: 'models.json', config: normalizedConfig })
      .mockResolvedValueOnce({ models: [] })

    render(<ModelsSettingsPanel />)
    await screen.findByText('Original provider')

    await act(async () => {
      for (const listener of appEventListeners) listener({ type: 'sdk-runtime-changed' })
    })

    await screen.findByText('Changed provider')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks before an SDK runtime change throws away unsaved edits', async () => {
    const changedOnDisk = { providers: { custom: { ...initialConfig.providers.custom, name: 'Disk provider' } } }
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: initialConfig })
      .mockResolvedValueOnce({ models: [] })
      .mockResolvedValueOnce({ path: 'models.json', config: changedOnDisk })
      .mockResolvedValueOnce({ models: [] })

    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'edit provider' }))
    await screen.findByText('Changed provider')

    await act(async () => {
      for (const listener of appEventListeners) listener({ type: 'sdk-runtime-changed' })
    })

    // The edit survives until the user agrees to discard it.
    expect(await screen.findByRole('dialog')).toHaveTextContent('Model config changed elsewhere')
    expect(screen.getByText('Changed provider')).toBeTruthy()
    expect(getRequest('pi.models.get')).toHaveLength(1)

    const dialogButtons = within(screen.getByRole('dialog')).getAllByRole('button')
    fireEvent.click(dialogButtons[dialogButtons.length - 1])
    await screen.findByText('Disk provider')
    expect(getRequest('pi.models.get')).toHaveLength(2)
  })

  it('opens provider sign-in dialog from Models header and built-in SDK provider rows without toggling details (#162)', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: { providers: {} } })
      .mockResolvedValueOnce({
        models: [
          {
            ...availableModels[0],
            provider: 'anthropic',
            id: 'claude-sonnet-4',
            managedBy: 'active-sdk',
            auth: { supported: true, configured: false },
          },
          {
            ...availableModels[0],
            provider: 'openai',
            id: 'gpt-5',
            managedBy: 'active-sdk',
            auth: { supported: true, configured: true, source: 'stored', type: 'oauth' },
          },
          {
            ...availableModels[0],
            provider: 'legacy',
            id: 'legacy-1',
            managedBy: 'active-sdk',
            auth: { supported: false },
          },
        ],
      })

    render(<ModelsSettingsPanel />)

    // Header CTA opens the general provider auth dialog
    fireEvent.click(await screen.findByTestId('models-provider-auth-btn'))
    expect(useCliDialogStore.getState().dialog).toEqual({
      kind: 'auth',
      mode: 'login',
      providerId: undefined,
    })

    // Built-in SDK section button opens the same dialog
    useCliDialogStore.getState().close()
    fireEvent.click(screen.getByTestId('sdk-provider-manage-auth-btn'))
    expect(useCliDialogStore.getState().dialog).toEqual({
      kind: 'auth',
      mode: 'login',
      providerId: undefined,
    })

    // Show all providers to verify unconfigured + unsupported rows
    fireEvent.click(screen.getByRole('button', { name: /All 3/i }))
    fireEvent.click(screen.getByTestId('sdk-provider-auth-btn-anthropic'))
    expect(useCliDialogStore.getState().dialog).toEqual({
      kind: 'auth',
      mode: 'login',
      providerId: 'anthropic',
    })
    // Clicking the sign-in button inside <summary> must not expand the <details> row
    const anthropicDetails = screen.getByTestId('sdk-provider-auth-btn-anthropic').closest('details')
    expect(anthropicDetails?.open).toBe(false)

    // Providers with auth.supported === false do not show a broken sign-in button
    expect(screen.queryByTestId('sdk-provider-auth-btn-legacy')).toBeNull()
  })

  it('refreshes SDK provider auth status in Models page after provider auth changes (#162)', async () => {
    vi.mocked(ipcClient.invoke)
      .mockResolvedValueOnce({ path: 'models.json', config: { providers: {} } })
      .mockResolvedValueOnce({
        models: [{
          ...availableModels[0],
          provider: 'anthropic',
          managedBy: 'active-sdk',
          auth: { supported: true, configured: false },
        }],
      })
      // prefetchAvailableModels() + refreshModelsOnly()
      .mockImplementation(async (method) => {
        if (method === 'model.list') {
          return {
            models: [{
              ...availableModels[0],
              provider: 'anthropic',
              managedBy: 'active-sdk',
              auth: { supported: true, configured: true, source: 'stored', type: 'api_key' },
            }],
          }
        }
        return {}
      })

    render(<ModelsSettingsPanel />)
    expect(await screen.findByText(/auth not configured/i)).toBeTruthy()

    await act(async () => {
      notifyProviderAuthChanged()
    })

    expect(await screen.findByText(/API key.*stored/i)).toBeTruthy()
  })
})
