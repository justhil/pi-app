import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveAdapterText, type AdapterJson } from '@extension-compat/adapter-schema'
import { AdapterConfigPanel } from '@renderer/features/extension-ui/adapter-config-panel'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { renderToolCard } from './tool-card-templates'

const original = useUIStore.getState().currentWorkspace

afterEach(() => {
  cleanup()
  useUIStore.setState({ currentWorkspace: original })
  vi.restoreAllMocks()
})

it('waits for the scoped preference and ignores late replies, even when file paths match', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
  let finish!: (result: { view: { showInlinePreview: boolean } }) => void
  const first = new Promise<{ view: { showInlinePreview: boolean } }>(resolve => { finish = resolve })
  invoke.mockReturnValueOnce(first).mockResolvedValue({ view: { showInlinePreview: false } })
  useUIStore.setState({ currentWorkspace: '/project-a' })
  const item = { toolName: 'analyze_image', toolDetails: { file: 'art.png' } }
  const { container } = render(renderToolCard(item, 'media', 'pi-multimodal-proxy'))
  expect(invoke).toHaveBeenCalledExactlyOnceWith('adapter.config.get', { workspaceId: '/project-a', adapterId: 'pi-multimodal-proxy' })
  await act(async () => { useUIStore.setState({ currentWorkspace: '/project-b' }) })
  expect(invoke).toHaveBeenLastCalledWith('adapter.config.get', { workspaceId: '/project-b', adapterId: 'pi-multimodal-proxy' })
  await act(async () => { finish({ view: { showInlinePreview: true } }); await first })
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelectorAll('button')).toHaveLength(2)
})

it('applies a saved switch immediately and does not let a pending read revert it', async () => {
  const [adapter] = Object.values(import.meta.glob<AdapterJson>(
    '/src/extension-compat/builtin/pi-multimodal-proxy.adapter.json', { eager: true, import: 'default' },
  ))
  const label = resolveAdapterText(adapter, i18n.language).sections
    .flatMap(section => section.fields ?? []).find(field => field.key === 'showInlinePreview')!.label
  let finish!: (result: { view: { showInlinePreview: boolean } }) => void
  const first = new Promise<{ view: { showInlinePreview: boolean } }>(resolve => { finish = resolve })
  const invoke = vi.spyOn(ipcClient, 'invoke').mockReturnValueOnce(first)
    .mockResolvedValueOnce({ view: { showInlinePreview: true } })
    .mockResolvedValueOnce({ view: { showInlinePreview: false } })
  useUIStore.setState({ currentWorkspace: '/project' })
  const { findByRole, getByRole } = render(<>
    {renderToolCard({ toolName: 'analyze_image', toolDetails: { file: 'art.png' } }, 'media', adapter.id)}
    <AdapterConfigPanel adapter={adapter} />
  </>)
  fireEvent.click(await findByRole('switch', { name: label }))
  await act(async () => { fireEvent.click(getByRole('button', { name: i18n.t('extension:save') })) })
  expect(invoke).toHaveBeenLastCalledWith('adapter.config.set', {
    adapterId: adapter.id, workspaceId: '/project', patch: { showInlinePreview: false },
  })
  await act(async () => { finish({ view: { showInlinePreview: true } }); await first })
  expect(invoke).toHaveBeenCalledTimes(3)
})

it('does no config or image I/O for text-only output or malformed media entries', () => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
  const item = { toolName: 'image_gen', toolOutput: 'No assets', toolDetails: { images: [null, { path: 1 }], paths: [null] } }
  const { container } = render(renderToolCard(item, 'media', 'pi-image-gen'))
  expect(container).toHaveTextContent('No assets')
  expect(invoke).not.toHaveBeenCalled()
})

it('keeps valid output text and deduplicates assets among malformed entries', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke').mockResolvedValue({ view: { showInlinePreview: false } })
  const toolOutput = JSON.stringify({
    content: [{ type: 'text', text: 'First' }, { type: 'text', text: 'Second' }],
    result: { images: [null, { path: 'render.png' }, { path: 'render.png' }] },
  })
  const { container } = render(renderToolCard({ toolOutput }, 'media', 'project.images'))
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
  expect(container.querySelector('pre')?.textContent).toBe('First\nSecond')
  expect(container.querySelectorAll('button')).toHaveLength(2)
})

it.each(['unavailable', 'invalid_json'])('keeps manual actions without reading the file when settings are %s', async (failure) => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
  if (failure === 'unavailable') invoke.mockRejectedValueOnce(new Error('settings unavailable'))
  else invoke.mockResolvedValueOnce({ view: { __configFileError: failure } })
  useUIStore.setState({ currentWorkspace: '/workspace' })
  const item = { toolDetails: { file: 'private.png' } }
  const { container } = render(renderToolCard(item, 'media', 'project.images'))
  await act(async () => { await Promise.allSettled([invoke.mock.results[0].value]) })
  expect(invoke).toHaveBeenCalledExactlyOnceWith('adapter.config.get', { workspaceId: '/workspace', adapterId: 'project.images' })
  expect(container.querySelectorAll('button')).toHaveLength(2)
})

it('uses the default on a missing preference and stops loading when switching adapters', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
    .mockResolvedValueOnce({ view: {} })
    .mockResolvedValueOnce({ ok: false, error: 'not_found' })
    .mockResolvedValue({ view: { showInlinePreview: false } })
  useUIStore.setState({ currentWorkspace: '/workspace' })
  const item = { toolName: 'image_gen', toolDetails: { file: 'first.png' } }
  const { rerender } = render(renderToolCard(item, 'media', 'pi-image-gen'))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.readImagePreview', { workspaceRoot: '/workspace', path: 'first.png' }))
  await act(async () => {
    rerender(renderToolCard({ ...item, toolDetails: { file: 'second.png' } }, 'media', 'project.images'))
  })
  expect(invoke).toHaveBeenLastCalledWith('adapter.config.get', { adapterId: 'project.images', workspaceId: '/workspace' })
  expect(invoke).toHaveBeenCalledTimes(3)
})
