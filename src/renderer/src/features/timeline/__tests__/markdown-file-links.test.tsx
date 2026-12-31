import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MarkdownView from '../markdown-view'
import { UserMessageBubble } from '../user-message-content'
import { WorkspaceFilesPanel } from '@renderer/features/workspace-files/workspace-files-panel'
import { FilePreviewRouter } from '@renderer/features/workspace-files/file-preview-router'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import i18n from '@renderer/lib/i18n'
import { localFileLineFromHref, localFilePathFromHref } from '@renderer/lib/open-workspace-path'
import { toast } from 'sonner'

vi.mock('@renderer/features/workspace-files/file-tree', () => ({ FileTree: () => null }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn().mockResolvedValue({ ok: true }) } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const root = '\\\\wsl.localhost\\Ubuntu\\home\\user\\project'
const path = '/home/user/project/output/pdf/实验 报告.md'
const markdown = `[下载实验报告](<${path}>)`

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.clearAllMocks()
  vi.mocked(ipcClient.invoke).mockReset().mockResolvedValue({ ok: true })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } })
  useUIStore.setState({ currentWorkspace: root, workspaceFileToOpen: null, activePanel: 'review', rightPanelCollapsed: true })
})
const originalScrollIntoView = Element.prototype.scrollIntoView
afterEach(() => {
  cleanup()
  Element.prototype.scrollIntoView = originalScrollIntoView
  vi.useRealTimers()
})

describe('Markdown file links', () => {
  it('opens a Chinese-named file on the first click before the Files panel mounts', () => {
    const view = render(<MarkdownView>{markdown}</MarkdownView>)
    const link = screen.getByRole('link', { name: '下载实验报告' })
    expect(link).not.toHaveAttribute('title')
    expect(fireEvent.click(link)).toBe(false)
    expect(useUIStore.getState()).toMatchObject({ activePanel: 'files', rightPanelCollapsed: false })
    view.rerender(<><MarkdownView>{markdown}</MarkdownView><WorkspaceFilesPanel /></>)
    expect(screen.getByRole('tab')).toHaveTextContent('实验 报告.md')
    expect(screen.getByRole('tab')).toHaveAttribute('title', 'output/pdf/实验 报告.md')
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: '下载实验报告' }))
    expect(screen.getAllByRole('tab')).toHaveLength(1)
  })

  it.each(['report.pdf', '实验报告.docx', 'slides.pptx', 'grades.xlsx'])('opens %s with the default app in one click, even inside the workspace', (name) => {
    render(<MarkdownView>{`[file](/home/user/project/output/${name})`}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'file' }))
    expect(ipcClient.invoke).toHaveBeenCalledExactlyOnceWith('shell.openPath', { path: `/home/user/project/output/${name}` })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
  })

  it('turns a path in backticks into a file link that reveals the file in its folder', async () => {
    render(<MarkdownView>{'报告已就绪：`D:\\作业\\outputs\\实验5 报告.docx`（4.8 MB）'}</MarkdownView>)
    const link = screen.getByRole('link', { name: 'File: 实验5 报告.docx' })
    expect(link).toHaveTextContent('实验5 报告.docx')
    expect(link).not.toHaveTextContent('outputs')
    expect(link.querySelector('[data-pi-slot="file-link-icon"]')).toBeTruthy()
    expect(document.querySelector('code')).toBeNull()
    fireEvent.contextMenu(link)
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Open file', 'Reveal in folder', 'Copy path'])
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in folder' })) })
    expect(ipcClient.invoke).toHaveBeenCalledExactlyOnceWith('shell.showItemInFolder', { path: 'D:\\作业\\outputs\\实验5 报告.docx' })
  })

  it('links an absolute Windows path written in the prose and leaves the text around it', () => {
    render(<MarkdownView>{'已保存到 D:\\作业\\outputs\\报告.docx（4.8 MB），请检查。'}</MarkdownView>)
    expect(screen.getByRole('link', { name: 'File: 报告.docx' })).toBeInTheDocument()
    expect(document.body).toHaveTextContent('已保存到 报告.docx（4.8 MB），请检查。')
  })

  it.each([
    'sp.integrate(f, (x, 0, 1))', 'a / b', 'npm run dev', 'https://example.com/a.pdf', 'x.y', '--flag=a.txt', '../',
    'console.log', 'mutex.lock', 'Node.js', 'vue.js', '/api/users.json', '3/2.5', 'v1.2.3', 'example.com/a.pdf',
    '~/.pi/agent/settings.json',
  ])('keeps inline code that is not a file path as code: %s', (code) => {
    render(<MarkdownView>{`see \`${code}\` here`}</MarkdownView>)
    expect(document.querySelector('code')).toHaveTextContent(code)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it.each([
    'file:///home/user/project/output/pdf/%E5%AE%9E%E9%AA%8C%20%E6%8A%A5%E5%91%8A.md',
    'file://wsl.localhost/Ubuntu/home/user/project/output/pdf/%E5%AE%9E%E9%AA%8C%20%E6%8A%A5%E5%91%8A.md',
    'output/pdf/%E5%AE%9E%E9%AA%8C%20%E6%8A%A5%E5%91%8A.md#page=1',
  ])('keeps and decodes a local link: %s', (href) => {
    render(<MarkdownView>{`[report](${href})`}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'report' }))
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('output/pdf/实验 报告.md')
  })

  it('handles file links in committed streaming blocks', () => {
    render(<MarkdownView streaming>{`${markdown}\n\n${'More details are being generated. '.repeat(4)}`}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: '下载实验报告' }))
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('output/pdf/实验 报告.md')
  })

  it('opens a Windows drive link in its workspace instead of losing its href', () => {
    useUIStore.setState({ currentWorkspace: 'C:\\work' })
    render(<MarkdownView>{'[report](C:/work/report.md)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'report' }))
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('report.md')
  })

  it('opens files outside the workspace using the system viewer', () => {
    render(<MarkdownView>{'[report](/home/user/other/report.md)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'report' }))
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.openPath', { path: '/home/user/other/report.md' })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
  })

  it.each([
    ['/home/user/project', '../reports/result.md', '/home/user/reports/result.md'],
    ['/home/user/项目 #1/project', '../../reports/result.txt', '/home/user/reports/result.txt'],
    [root, '../reports/result.md', '//wsl.localhost/Ubuntu/home/user/reports/result.md'],
  ])('opens a parent-relative document in prose only on click from %s', async (workspace, path, expected) => {
    useUIStore.setState({ currentWorkspace: workspace })
    render(<MarkdownView>{`Saved to ${path}`}</MarkdownView>)
    expect(ipcClient.invoke).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: path })))
    expect(ipcClient.invoke).toHaveBeenCalledExactlyOnceWith('shell.openPath', { path: expected })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('resolves prose links from the previewed Markdown directory and keeps in-workspace files in Files', () => {
    useUIStore.setState({ currentWorkspace: '/home/user/project' })
    render(<MarkdownView baseDirectory="/home/user/project/docs">{'See ../report.md:28'}</MarkdownView>)
    fireEvent.click(screen.getByRole('button', { name: '../report.md:28' }))
    expect(useUIStore.getState().workspaceFileToOpen).toEqual({ workspaceRoot: '/home/user/project', rel: 'report.md', line: 28 })
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it.each([
    [null, '../report.md'],
    ['/home/user/project', '../run.sh'],
    ['/home/user/project', '../run.js'],
    ['/home/user/project', '//other/share/report.md'],
  ] as const)('does not launch unsafe or unresolvable prose paths from %s: %s', async (workspace, path) => {
    useUIStore.setState({ currentWorkspace: workspace })
    render(<MarkdownView>{`See ${path}`}</MarkdownView>)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: path })))
    expect(ipcClient.invoke).not.toHaveBeenCalled()
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('keeps parent-relative raw attachments out of the prose link resolver', async () => {
    useUIStore.setState({ currentWorkspace: '/home/user/project' })
    render(<UserMessageBubble rawText="" segments={[
      { type: 'file', attachment: { kind: 'doc', path: '../report.md', name: 'report.md' } },
    ]} />)
    await act(async () => fireEvent.click(screen.getByText('report.md')))
    expect(ipcClient.invoke).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('previews and reveals a source citation on the first and repeated clicks without rereading', async () => {
    const sourcePath = '/home/user/project/plugins/schedule_service.py'
    const content = Array.from({ length: 150 }, (_, index) => `schedule_link_regression_${index + 1} = True`).join('\n')
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    vi.mocked(ipcClient.invoke).mockImplementation(async (method, req) => {
      if (method === 'workspace.fs.readText') {
        return req.path === 'plugins/schedule_service.py'
          ? { ok: true, content }
          : { ok: false, error: 'not_found' }
      }
      return { ok: true }
    })
    const view = render(<MarkdownView>{`[schedule_service.py](${sourcePath}:128)`}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'schedule_service.py' }))
    expect(useUIStore.getState().workspaceFileToOpen).toEqual({ workspaceRoot: root, rel: 'plugins/schedule_service.py', line: 128 })
    view.rerender(<><MarkdownView>{`[schedule_service.py](${sourcePath}:128)`}</MarkdownView><WorkspaceFilesPanel /></>)
    await waitFor(() => expect(view.container.querySelector('[data-source-line="128"]')).toHaveTextContent('schedule_link_regression_128 = True'))
    expect(screen.getByRole('tab')).toHaveTextContent('schedule_service.py')
    expect(ipcClient.invoke).toHaveBeenCalledWith('workspace.fs.readText', expect.objectContaining({ path: 'plugins/schedule_service.py' }))
    await waitFor(() => expect(view.container.querySelector('.native-code-shiki [data-source-line="128"]')).toHaveClass('bg-accent/15'))
    scrollIntoView.mockClear()
    const readCount = vi.mocked(ipcClient.invoke).mock.calls.filter(([method]) => method === 'workspace.fs.readText').length
    fireEvent.click(screen.getByRole('link', { name: 'schedule_service.py' }))
    expect(scrollIntoView).toHaveBeenCalledOnce()
    expect(vi.mocked(ipcClient.invoke).mock.calls.filter(([method]) => method === 'workspace.fs.readText')).toHaveLength(readCount)
  })

  it.each([
    ['/home/user/other/storage/optimize-job-store.ts:2647', '/home/user/other/storage/optimize-job-store.ts'],
    ['/home/user/other/solvers/schedule-result.ts:71', '/home/user/other/solvers/schedule-result.ts'],
  ])('opens a cross-project source citation without its line number: %s', (href, expected) => {
    render(<MarkdownView>{`[source](${href})`}</MarkdownView>)
    fireEvent.click(screen.getByRole('link'))
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.openPath', { path: expected })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
  })

  it.each([
    ['script.ts:12:3', 'script.ts'],
    ['./script.py:12', './script.py'],
    ['C:/work/script.ts:12:3', 'C:/work/script.ts'],
    ['file:///home/user/script.py:12#section', '/home/user/script.py'],
    ['file://wsl.localhost/Ubuntu/home/user/script.ts:12', '//wsl.localhost/Ubuntu/home/user/script.ts'],
    ['report.ts%3A12', 'report.ts:12'],
  ])('decodes source locations while preserving encoded filename colons: %s', (href, expected) => {
    expect(localFilePathFromHref(href)).toBe(expected)
  })

  it.each([
    ['script.ts:12:3', 12],
    ['file:///home/user/script.py:128#section', 128],
    ['script.ts:0', undefined],
    ['script.ts:99999999999999999999', undefined],
    ['script.ts%3A12', undefined],
  ])('extracts valid source line numbers: %s', (href, expected) => {
    expect(localFileLineFromHref(href)).toBe(expected)
  })

  it('does not preview the current distro when a file URL names another distro', () => {
    render(<MarkdownView>{'[report](file://wsl.localhost/Debian/home/user/project/report.md)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'report' }))
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.openPath', { path: '//wsl.localhost/Debian/home/user/project/report.md' })
  })

  it('handles middle clicks instead of navigating to a file URL', () => {
    render(<MarkdownView>{markdown}</MarkdownView>)
    expect(fireEvent(screen.getByRole('link'), new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))).toBe(false)
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('output/pdf/实验 报告.md')
  })

  it('resolves sibling and parent links from a previewed Markdown file', async () => {
    const readText = vi.fn().mockResolvedValue({ ok: true, content: '[sibling](./report.md) [parent](../output/report.md)' })
    render(<FilePreviewRouter workspaceRoot={root} relativePath="docs/readme.md" readText={readText} />)
    fireEvent.click(await screen.findByRole('link', { name: 'sibling' }))
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('docs/report.md')
    fireEvent.click(screen.getByRole('link', { name: 'parent' }))
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('output/report.md')
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it('updates relative links when the workspace changes', () => {
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    act(() => useUIStore.getState().setWorkspace('/another-project'))
    fireEvent.click(screen.getByRole('link'))
    expect(useUIStore.getState().workspaceFileToOpen).toEqual({ workspaceRoot: '/another-project', rel: 'report.md' })
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it('does not open relative links against the application directory without a workspace', () => {
    useUIStore.setState({ currentWorkspace: null })
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    expect(fireEvent.click(screen.getByRole('link'))).toBe(false)
    expect(ipcClient.invoke).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it.each([
    ['\\\\WSL.LOCALHOST\\ubuntu\\home\\user\\project', 'file://wsl.localhost/Ubuntu/home/user/project/report.md'],
    ['C:\\work', 'file:///c:/WORK/report.md'],
    ['C:\\', 'file:///mnt/c/report.md'],
    ['C:\\work', 'file:///mnt/c/work/report.md'],
    ['\\\\server\\share\\work', 'file://SERVER/share/WORK/report.md'],
    ['/', './report.md'],
  ])('recognizes workspace paths for %s', (workspaceRoot, href) => {
    useUIStore.setState({ currentWorkspace: workspaceRoot })
    render(<MarkdownView>{`[report](${href})`}</MarkdownView>)
    fireEvent.click(screen.getByRole('link'))
    expect(useUIStore.getState().workspaceFileToOpen).toEqual({ workspaceRoot, rel: 'report.md' })
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it.each(['javascript:alert(1)', 'javascript:123', 'data:text/html,example', 'https://example.com/file', '//example.com/file', 'report%ZZ.md', 'report%00.md', 'report\t.md', '#section'])('rejects non-file or malformed destinations: %s', (href) => {
    expect(localFilePathFromHref(href, root)).toBeNull()
  })

  it('preserves encoded spaces and URL delimiters in the base directory and filename', () => {
    expect(localFilePathFromHref('report%23%3F%25.md#section', '/work/目录 #?%')).toBe('/work/目录 #?%/report#?%.md')
  })

  it.each([
    [root, '//wsl.localhost/Ubuntu/report.md'],
    ['\\\\server\\share\\work', '//server/share/report.md'],
  ])('keeps the share or WSL distro when parent links reach the filesystem root: %s', (base, expected) => {
    expect(localFilePathFromHref('../../../../../../report.md', base)).toBe(expected)
  })

  it('preserves case-sensitive Linux workspace boundaries', () => {
    render(<MarkdownView>{'[report](/home/user/Project/report.md)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link'))
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.openPath', { path: '/home/user/Project/report.md' })
  })

  it.each([false, true])('shows failed system opens (rejected: %s)', async (rejected) => {
    if (rejected) vi.mocked(ipcClient.invoke).mockRejectedValue(new Error('Open failed'))
    else vi.mocked(ipcClient.invoke).mockResolvedValue({ ok: false, error: 'File not found' })
    render(<MarkdownView>{'[report](/other/report.md)'}</MarkdownView>)
    await act(async () => fireEvent.click(screen.getByRole('link')))
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('leaves web links external and continues blocking executable URLs', () => {
    render(<MarkdownView>{'[website](https://example.com/report.md) [unsafe](javascript:alert%281%29)'}</MarkdownView>)
    expect(screen.getByRole('link', { name: 'website' })).toHaveAttribute('target', '_blank')
    expect(screen.getByText('unsafe')).toHaveAttribute('href', '')
    expect(fireEvent.click(screen.getByRole('link', { name: 'website' }))).toBe(false)
    expect(fireEvent.click(screen.getByText('unsafe'))).toBe(false)
    expect(ipcClient.invoke).toHaveBeenCalledExactlyOnceWith('shell.openExternal', { url: 'https://example.com/report.md' })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
  })

  it('keeps adjacent prose locations clickable and reports missing workspaces', () => {
    useUIStore.setState({ currentWorkspace: 'D:/work' })
    render(<MarkdownView>{'[three](src/three.ts#L28-L32)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'three' }))
    expect(useUIStore.getState().workspaceFileToOpen).toMatchObject({ rel: 'src/three.ts', line: 28 })
    render(<MarkdownView>{'see src/one.ts:37 src/two.ts'}</MarkdownView>)
    fireEvent.click(screen.getByRole('button', { name: 'src/one.ts:37' }))
    expect(useUIStore.getState().workspaceFileToOpen).toMatchObject({ rel: 'src/one.ts', line: 37 })
    act(() => useUIStore.setState({ currentWorkspace: null }))
    fireEvent.click(screen.getByRole('button', { name: 'src/two.ts' }))
    expect(toast.error).toHaveBeenCalledOnce()
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it('offers copying a web URL when the system cannot open it', async () => {
    const text = '说明：https://example.com/docs?id=2。'
    render(<UserMessageBubble rawText={text} segments={[{ type: 'text', text }]} />)
    vi.mocked(ipcClient.invoke).mockRejectedValueOnce(new Error('unavailable'))
    await act(async () => fireEvent.click(screen.getByRole('link')))
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://example.com/docs?id=2' })
    const action = vi.mocked(toast.error).mock.calls[0]?.[1]?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) throw new Error('missing copy action')
    await act(async () => { Reflect.apply(action.onClick, action, []) })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://example.com/docs?id=2')
  })

  it('does not send a foreign file share to the OS from a local conversation', () => {
    useUIStore.setState({ currentWorkspace: 'D:/work' })
    render(<MarkdownView>{'[report](file://server/share/report.pdf)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link'))
    expect(ipcClient.invoke).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('recovers quoted attachments, pasted pictures and web links from a text-only history entry', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })
    const text = '请看 @"D:/导出/产品 报告.pdf" C:/temp/pi-clipboard-3f2a.png https://example.com/doc。'
    render(<UserMessageBubble rawText={text} segments={[{ type: 'text', text }]} />)
    expect(await screen.findByRole('img')).toHaveAttribute('alt', 'pi-clipboard-3f2a.png')
    expect(screen.getByRole('button', { name: '产品 报告.pdf' })).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/doc')
  })

  it('keeps attachment line numbers and offers reveal when a document has no file association', async () => {
    useUIStore.setState({ currentWorkspace: 'D:/work' })
    render(<UserMessageBubble rawText="" segments={[
      { type: 'file', attachment: { kind: 'line-ref', path: 'src/main.ts', name: 'main.ts:37', line: 37 } },
      { type: 'file', attachment: { kind: 'doc', path: '图 纸.docx', name: '图 纸.docx' } },
    ]} />)
    await act(async () => fireEvent.click(screen.getByText('main.ts:37')))
    expect(useUIStore.getState().workspaceFileToOpen).toMatchObject({ rel: 'src/main.ts', line: 37 })
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ ok: false, error: 'no association' })
    await act(async () => fireEvent.click(screen.getByText('图 纸.docx')))
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.openPath', { path: 'D:/work/图 纸.docx' })
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ action: expect.objectContaining({ onClick: expect.any(Function) }) }))
    const action = vi.mocked(toast.error).mock.calls[0]?.[1]?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) throw new Error('missing reveal action')
    await act(async () => { Reflect.apply(action.onClick, action, []) })
    expect(ipcClient.invoke).toHaveBeenLastCalledWith('shell.showItemInFolder', { path: 'D:/work/图 纸.docx' })
  })

  it('offers opening, opening with the default app, revealing, and copying from a keyboard accessible menu', async () => {
    render(<MarkdownView>{'[source](src/main.ts:12:3)'}</MarkdownView>)
    const link = screen.getByRole('link')
    fireEvent.keyDown(link, { key: 'F10', shiftKey: true })
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Open file', 'Open with default app', 'Reveal in folder', 'Copy path'])
    const open = screen.getByRole('menuitem', { name: 'Open file' })
    expect(open).toHaveFocus()
    fireEvent.keyDown(open, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitem', { name: 'Open with default app' })).toHaveFocus()
    await act(async () => { fireEvent.click(open) })
    expect(useUIStore.getState().workspaceFileToOpen).toEqual({ workspaceRoot: root, rel: 'src/main.ts', line: 12 })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(link).toHaveFocus()
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it.each([
    ['output/pdf/%E5%AE%9E%E9%AA%8C%20%E6%8A%A5%E5%91%8A.md#page=1', '//wsl.localhost/Ubuntu/home/user/project/output/pdf/实验 报告.md'],
    ['file:///home/user/project/src/main.ts:12:3', '/home/user/project/src/main.ts'],
    ['file://wsl.localhost/Ubuntu/home/user/project/src/main.ts', '//wsl.localhost/Ubuntu/home/user/project/src/main.ts'],
    ['file:///C:/work/%E6%8A%A5%E5%91%8A.md', 'C:/work/报告.md'],
    ['/home/user/other/report.md', '/home/user/other/report.md'],
  ])('copies and reveals the decoded file path: %s', async (href, expectedPath) => {
    render(<MarkdownView>{`[file](${href})`}</MarkdownView>)
    fireEvent.contextMenu(screen.getByRole('link'))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' })) })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expectedPath)
    expect(toast.success).toHaveBeenCalledWith('Copied')
    fireEvent.contextMenu(screen.getByRole('link'))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in folder' })) })
    expect(ipcClient.invoke).toHaveBeenCalledExactlyOnceWith('shell.showItemInFolder', { path: expectedPath })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it.each(['deploy.sh', 'logs/app.log', 'package.json', 'src/main.ts:12', 'C:\\Windows\\System32\\drivers\\etc\\hosts.txt'])('links real file paths in backticks: %s', (code) => {
    render(<MarkdownView>{`see \`${code}\` here`}</MarkdownView>)
    expect(screen.getByRole('link')).toHaveAttribute('data-file-link')
    expect(document.querySelector('code')).toBeNull()
  })

  it('keeps a path inside a Markdown link as code instead of nesting a second link', () => {
    render(<MarkdownView>{'[`src/main.ts`](https://example.com/main)'}</MarkdownView>)
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(document.querySelector('a code')).toHaveTextContent('src/main.ts')
  })

  it('does not hand focus back to a link whose menu was opened with the mouse', async () => {
    render(<MarkdownView>{'[file](/home/user/other/report.md)'}</MarkdownView>)
    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('data-file-link')
    fireEvent.contextMenu(link)
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' })) })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(link).not.toHaveFocus()
  })

  it('shows nothing on hover or focus; the actions live in the right-click menu', async () => {
    vi.useFakeTimers()
    render(<MarkdownView>{'[source](src/main.ts:12)'}</MarkdownView>)
    const link = screen.getByRole('link')
    fireEvent.mouseEnter(link)
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.focus(link)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(link).not.toHaveAttribute('title')
    fireEvent.contextMenu(link)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it('opens files outside the workspace from the menu with the system viewer', async () => {
    render(<MarkdownView>{'[report](../other/report.md)'}</MarkdownView>)
    fireEvent.contextMenu(screen.getByRole('link'))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Open file' })) })
    expect(ipcClient.invoke).toHaveBeenCalledExactlyOnceWith('shell.openPath', { path: '//wsl.localhost/Ubuntu/home/user/other/report.md' })
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
  })

  it('resolves menu paths from the previewed Markdown file directory', async () => {
    const readText = vi.fn().mockResolvedValue({ ok: true, content: '[sibling](./report.md) [parent](../output/report.md)' })
    render(<FilePreviewRouter workspaceRoot={root} relativePath="docs/readme.md" readText={readText} />)
    fireEvent.contextMenu(await screen.findByRole('link', { name: 'sibling' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' })) })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('//wsl.localhost/Ubuntu/home/user/project/docs/report.md')
    fireEvent.contextMenu(screen.getByRole('link', { name: 'parent' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Open file' })) })
    expect(useUIStore.getState().workspaceFileToOpen?.rel).toBe('output/report.md')
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it('does not reveal relative paths against the application directory without a workspace', async () => {
    useUIStore.setState({ currentWorkspace: null })
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    fireEvent.contextMenu(screen.getByRole('link'))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in folder' })) })
    expect(ipcClient.invoke).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it.each(['Open file', 'Reveal in folder'])('reports failures for %s', async (action) => {
    render(<MarkdownView>{'[report](/home/user/other/report.md)'}</MarkdownView>)
    for (const rejected of [false, true]) {
      if (rejected) vi.mocked(ipcClient.invoke).mockRejectedValueOnce(new Error('unavailable'))
      else vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ ok: false })
      fireEvent.contextMenu(screen.getByRole('link'))
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: action })) })
      if (action === 'Open file') {
        expect(toast.error).toHaveBeenLastCalledWith('Could not open path', expect.objectContaining({ description: '/home/user/other/report.md' }))
      } else expect(toast.error).toHaveBeenLastCalledWith('Could not open path')
    }
    expect(toast.error).toHaveBeenCalledTimes(2)
  })

  it('reports clipboard errors without opening the file', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'))
    render(<MarkdownView>{markdown}</MarkdownView>)
    fireEvent.contextMenu(screen.getByRole('link'))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' })) })
    expect(toast.error).toHaveBeenCalledWith("Couldn't copy the path. Try again.")
    expect(ipcClient.invoke).not.toHaveBeenCalled()
  })

  it('discards a pending preview when the workspace changes before mounting', () => {
    render(<MarkdownView>{markdown}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: '下载实验报告' }))
    act(() => useUIStore.getState().setWorkspace('/another-project'))
    expect(useUIStore.getState().workspaceFileToOpen).toBeNull()
  })
})
