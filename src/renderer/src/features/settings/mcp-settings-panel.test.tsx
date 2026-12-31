import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import i18n from '@renderer/lib/i18n'
import { McpSettingsPanel } from './mcp-settings-panel'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke } }))

it('edits the global definition without promoting project overrides on save', async () => {
  const definition = {
    command: 'node',
    enabled: false,
    exposure: 'hidden',
    toolExposure: { search: 'deferred' },
    description: 'Before',
  }
  const override = { enabled: true, exposure: 'direct', toolExposure: { search: 'direct' } }
  const row = { name: 'docs', scope: 'global', config: { ...definition, ...override }, definition, override }
  invoke.mockImplementation(async (channel: string) => channel === 'mcp.config.get'
    ? { ok: true, projectTrusted: true, errors: [], servers: [row] }
    : { ok: true, servers: [] })

  render(<McpSettingsPanel />)
  fireEvent.click(await screen.findByRole('button', { name: i18n.t('settings:mcp.edit') }))
  fireEvent.change(screen.getByDisplayValue('Before'), { target: { value: 'After' } })
  fireEvent.click(screen.getByRole('button', { name: i18n.t('common:save') }))

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('mcp.server.save', {
    name: 'docs',
    previousName: 'docs',
    scope: 'global',
    config: { ...definition, description: 'After' },
  }))
})
