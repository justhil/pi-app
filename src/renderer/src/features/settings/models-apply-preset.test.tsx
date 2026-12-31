// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { PiModelsConfigPayload } from '@shared/ipc-contract'
import { ipcClient } from '@renderer/lib/ipc-client'
import { PROVIDER_PRESETS, guessPresetForProvider, type ProviderPreset } from './model-provider-presets'
import { ModelsSettingsPanel } from './models-settings-panel'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn() },
  onAppEvent: () => () => {},
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }))
vi.mock('./model-defaults-section', () => ({ ModelDefaultsSection: () => null }))
vi.mock('./google-ai-plan-section', () => ({ GoogleAiPlanSection: () => null }))
vi.mock('./models-provider-card', () => ({
  ModelsProviderCard: ({
    pid,
    config,
    onApplyPreset,
  }: {
    pid: string
    config: PiModelsConfigPayload
    onApplyPreset: (preset: ProviderPreset) => void
  }) => (
    <div>
      <output data-testid={`config-${pid}`}>{JSON.stringify(config.providers[pid])}</output>
      {PROVIDER_PRESETS.map((preset) => (
        <button key={preset.id} type="button" onClick={() => onApplyPreset(preset)}>
          {`${pid}:${preset.id}`}
        </button>
      ))}
    </div>
  ),
}))

const saved = {
  baseUrl: 'https://relay.example/v1',
  api: 'openai-responses',
  apiKey: 'relay-key',
  headers: { 'X-Relay-Token': 'relay-token' },
  models: [{ id: 'model-a' }],
}

async function applyTemplate(pid: string, presetId: string, config: object = saved) {
  vi.mocked(ipcClient.invoke).mockImplementation(async (method) =>
    method === 'model.list' ? { models: [] } : { path: 'models.json', config: { providers: { [pid]: config } } },
  )
  render(<ModelsSettingsPanel />)
  fireEvent.click(await screen.findByText(`${pid}:${presetId}`))
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  return JSON.parse(screen.getByTestId(`config-${pid}`).textContent!)
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('applying a template to an existing channel', () => {
  it('recognizes an AI API (aiapi.network) address', () => {
    expect(guessPresetForProvider('mine', { baseUrl: 'https://api.aiapi.network/v1' })?.id).toBe('aiapi-network')
  })

  it('never carries the key or headers of another service over to AI API', async () => {
    expect(await applyTemplate('my-relay', 'aiapi-network')).toEqual({
      baseUrl: 'https://api.aiapi.network/v1',
      api: 'openai-completions',
      models: [{ id: 'model-a' }],
    })
  })

  it('keeps the key when the channel already points at AI API', async () => {
    const config = { ...saved, baseUrl: 'https://api.aiapi.network/v1' }
    expect(await applyTemplate('my-relay', 'aiapi-network', config)).toMatchObject({ apiKey: 'relay-key' })
  })

  it('does not point a built-in provider ID, whose login pi stores itself, at AI API', async () => {
    expect(await applyTemplate('openai', 'aiapi-network')).toEqual(saved)
    expect(toast.error).toHaveBeenCalled()
  })

  it('keeps the key and headers for the other templates', async () => {
    expect(await applyTemplate('my-relay', 'atlascloud')).toMatchObject({
      baseUrl: 'https://api.atlascloud.ai/v1',
      apiKey: 'relay-key',
      headers: saved.headers,
    })
  })
})
