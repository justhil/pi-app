import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import MarkdownView from '../markdown-view'
import { ClipboardImageChip } from '../clipboard-image-chip'

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn() } }))
const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
afterEach(() => { cleanup(); vi.resetAllMocks() })

it.each(['D:/work/图%201.png', 'file:///D:/work/图%201.png', './图%201.png', 'D:\\work\\图%201.png'])('loads local Markdown images once for %s', async (href) => {
  useUIStore.setState({ currentWorkspace: 'D:/work' })
  vi.mocked(ipcClient.invoke).mockResolvedValue({ ok: true, dataUrl })
  const md = '![图](' + href + ')'
  render(<MarkdownView streaming>{md + '\n\n' + md}</MarkdownView>)
  const images = await screen.findAllByRole('img', { name: '图' })
  expect(images).toHaveLength(2)
  expect(images[0]).toHaveAttribute('src', dataUrl)
  expect(vi.mocked(ipcClient.invoke).mock.calls.length).toBeLessThanOrEqual(1)
  fireEvent.click(images[0])
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

it('never reuses a workspace-local file with a clipboard-like basename in another project', async () => {
  useUIStore.setState({ currentWorkspace: 'D:/first' })
  vi.mocked(ipcClient.invoke).mockImplementation(async (method, req) => {
    return method === 'shell.readImagePreview' && req.workspaceRoot === 'D:/first'
      ? { ok: true, dataUrl }
      : { ok: false, error: 'not_found' }
  })
  const view = render(<ClipboardImageChip path="pi-clipboard-local.png" name="pi-clipboard-local.png" />)
  expect(await screen.findByRole('img')).toHaveAttribute('src', dataUrl)
  await act(async () => useUIStore.setState({ currentWorkspace: 'D:/second' }))
  expect(view.container.querySelector('img')).toBeNull()
})

it('does not issue IPC for unsafe targets or render previous workspaces after switching', async () => {
  useUIStore.setState({ currentWorkspace: 'D:/first' })
  let finish!: (v: unknown) => void
  vi.mocked(ipcClient.invoke).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValue({ ok: false, error: 'not_found' })
  const view = render(<MarkdownView>{'![a](a.png) ![bad](javascript:alert%281%29) ![unc](file://server/share/photo.png)'}</MarkdownView>)
  await act(async () => useUIStore.setState({ currentWorkspace: 'D:/second' }))
  await act(async () => finish({ ok: true, dataUrl }))
  expect(view.container.querySelector('img')).toBeNull()
  expect(ipcClient.invoke).toHaveBeenCalledTimes(2)
  expect(ipcClient.invoke).toHaveBeenLastCalledWith('shell.readImagePreview', { path: 'D:/second/a.png', workspaceRoot: 'D:/second' })
})
