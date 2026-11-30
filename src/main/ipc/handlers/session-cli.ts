import { BrowserWindow, app, dialog } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage } from '@shared/error-message'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'
import { workerManager } from '../../worker-manager'
import { authorizeTrustedSessionFile } from '../../trusted-workspace'
import { resolveActiveSdkRoot } from '../../sdk-loader'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { sessionBashSchema, sessionCliSchema, sessionExportFileSchema } from '../schemas'

/** A `!` command runs until it finishes or the user stops it. */
const BASH_TIMEOUT_MS = 6 * 60 * 60_000
const SHARE_TIMEOUT_MS = 5 * 60_000

function dialogWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
}

async function authorized(req: { workspaceId?: string; sessionFile: string }): Promise<{ ok: true; sessionFile: string } | { ok: false; error: string }> {
  const result = await authorizeTrustedSessionFile(req.workspaceId, req.sessionFile)
  return result.ok ? { ok: true, sessionFile: result.sessionFile } : { ok: false, error: result.error }
}

function stamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

/** Newest changelog sections of the active SDK (the whole file can exceed 1 MB). */
export function readSdkChangelog(maxSections = 6): { version: string; markdown: string } | null {
  const root = resolveActiveSdkRoot(app.getPath('userData'))
  if (!root) return null
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: string }
  const text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  const starts = [...text.matchAll(/^## /gm)].map((m) => m.index ?? 0)
  const end = starts.length > maxSections ? starts[maxSections] : text.length
  return { version: pkg.version ?? '', markdown: text.slice(starts[0] ?? 0, end).trim() }
}

export function registerSessionCliHandlers(): void {
  registerHandlerWithSchema('ipc:session.bash', sessionBashSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand(
        'runBash',
        { sessionFile: auth.sessionFile, command: req.command, excludeFromContext: req.excludeFromContext === true },
        { timeoutMs: BASH_TIMEOUT_MS },
      )
      return {
        ok: true,
        output: String(r.output ?? ''),
        exitCode: typeof r.exitCode === 'number' ? r.exitCode : null,
        cancelled: r.cancelled === true,
        truncated: r.truncated === true,
        fullOutputPath: typeof r.fullOutputPath === 'string' ? r.fullOutputPath : null,
      }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.abortBash', sessionCliSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      await workerManager.runCliCommand('abortBash', { sessionFile: auth.sessionFile })
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.exportFile', sessionExportFileSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    const ext = req.format === 'jsonl' ? 'jsonl' : 'html'
    const win = dialogWindow()
    const opts = {
      title: mainLabel(getMainUiLanguage(), 'dialog.exportSession'),
      defaultPath: join(app.getPath('downloads'), `pi-session-${stamp()}.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    }
    const picked = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true }
    try {
      const r = await workerManager.runCliCommand('exportSession', {
        sessionFile: auth.sessionFile,
        format: req.format,
        outputPath: picked.filePath,
      })
      return { ok: true, path: String(r.path ?? picked.filePath) }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.info', sessionCliSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand('sessionInfo', { sessionFile: auth.sessionFile })
      return { ok: true, info: r.info }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.lastAssistantText', sessionCliSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand('lastAssistantText', { sessionFile: auth.sessionFile })
      return { ok: true, text: String(r.text ?? '') }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.importFile', sessionCliSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    const win = dialogWindow()
    const opts = {
      title: mainLabel(getMainUiLanguage(), 'dialog.importSession'),
      properties: ['openFile' as const],
      filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true }
    try {
      const r = await workerManager.runCliCommand('importSession', {
        sessionFile: auth.sessionFile,
        inputPath: picked.filePaths[0],
      })
      return { ok: true, sessionFile: String(r.sessionFile ?? '') }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:session.share', sessionCliSchema, async (req) => {
    const auth = await authorized(req)
    if (!auth.ok) return { ok: false, error: auth.error }
    try {
      const r = await workerManager.runCliCommand('shareSession', { sessionFile: auth.sessionFile }, { timeoutMs: SHARE_TIMEOUT_MS })
      return {
        ok: true,
        url: String(r.url ?? ''),
        gistUrl: typeof r.gistUrl === 'string' ? r.gistUrl : null,
        via: String(r.via ?? ''),
      }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandler('ipc:pi.reload', async () => {
    try {
      if (workerManager.isRunning) await workerManager.reloadResources()
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandler('ipc:pi.changelog', async () => {
    try {
      const log = readSdkChangelog()
      return log ? { ok: true, ...log } : { ok: false, error: 'not_found' }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })
}
