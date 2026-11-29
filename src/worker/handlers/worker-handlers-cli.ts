/**
 * Terminal-pi commands the desktop exposes outside a prompt: `!`/`!!` shell commands, export,
 * session details, import and share. Each runs against the session bound to this worker.
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { errorMessage } from '@shared/error-message'
import type { WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import { preferUnpackedAsarPath, resolveBuiltinSdkEntry } from '../worker-cli-entry.js'
import { st } from '../worker-runtime.js'

/** Directory of the active SDK's `dist/`, for modules the package root does not export. */
function sdkDistDir(): string {
  const entry = st.activeSdkPath ? preferUnpackedAsarPath(st.activeSdkPath) : resolveBuiltinSdkEntry()
  return dirname(entry)
}

async function importSdkModule<T>(relative: string): Promise<T> {
  return (await import(pathToFileURL(join(sdkDistDir(), relative)).href)) as T
}

export async function handleRunBash(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const command = String(msg.command ?? '').trim()
  if (!command) {
    reply({ type: 'error', error: 'Empty command' })
    return
  }
  if (session.isBashRunning) {
    reply({ type: 'error', error: 'BASH_BUSY' })
    return
  }
  try {
    const result = await session.executeBash(command, undefined, { excludeFromContext: msg.excludeFromContext === true })
    reply({
      type: 'runBash-done',
      output: result.output,
      exitCode: result.exitCode ?? null,
      cancelled: result.cancelled,
      truncated: result.truncated,
      fullOutputPath: result.fullOutputPath ?? null,
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

export async function handleAbortBash(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  st.session?.abortBash()
  reply({ type: 'abortBash-done', ok: true })
}

export async function handleExportSession(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const outputPath = String(msg.outputPath ?? '').trim()
  if (!outputPath) {
    reply({ type: 'error', error: 'Missing output path' })
    return
  }
  try {
    const path = msg.format === 'jsonl' ? session.exportToJsonl(outputPath) : await session.exportToHtml(outputPath)
    reply({ type: 'exportSession-done', path })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

export async function handleSessionInfo(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  try {
    const stats = session.getSessionStats()
    const model = session.model
    reply({
      type: 'sessionInfo-done',
      info: {
        ...stats,
        name: session.sessionManager.getSessionName?.() ?? null,
        cwd: session.sessionManager.getCwd?.() ?? null,
        model: model ? `${model.provider}/${model.id}` : null,
        thinkingLevel: session.thinkingLevel ?? null,
      },
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

export async function handleLastAssistantText(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  reply({ type: 'lastAssistantText-done', text: st.session?.getLastAssistantText() ?? '' })
}

/** True when the first non-empty line is a pi session header. */
function looksLikeSessionFile(file: string): boolean {
  try {
    const first = readFileSync(file, 'utf8').split(/\r?\n/).find((line) => line.trim())
    if (!first) return false
    const header = JSON.parse(first) as { type?: unknown }
    return header.type === 'session'
  } catch {
    return false
  }
}

/** Copy a JSONL session into this project's session folder, the way `/import` stores it. */
export async function handleImportSession(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const inputPath = String(msg.inputPath ?? '').trim()
  if (!inputPath || !existsSync(inputPath)) {
    reply({ type: 'error', error: 'IMPORT_NOT_FOUND' })
    return
  }
  if (!looksLikeSessionFile(inputPath)) {
    reply({ type: 'error', error: 'IMPORT_NOT_SESSION' })
    return
  }
  try {
    const sessionDir = session.sessionManager.getSessionDir()
    mkdirSync(sessionDir, { recursive: true })
    let destination = join(sessionDir, basename(inputPath))
    if (destination.toLowerCase() !== inputPath.toLowerCase()) {
      const { name, ext } = parse(destination)
      let suffix = 1
      while (existsSync(destination)) destination = join(sessionDir, `${name}-${suffix++}${ext}`)
      copyFileSync(inputPath, destination)
    }
    reply({ type: 'importSession-done', sessionFile: destination })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

type ShareModules = {
  share: { exportSessionForShare: (file: string, session: unknown) => void }
  config: { getShareViewerUrl: (gistId: string) => string }
  radius: { getRadiusGatewayUrl: () => string }
  auth: { getAuthCredential: (auth: unknown) => string | undefined }
}

async function loadShareModules(): Promise<ShareModules> {
  const [share, config, radius, auth] = await Promise.all([
    importSdkModule<ShareModules['share']>('modes/interactive/session-share.js'),
    importSdkModule<ShareModules['config']>('config.js'),
    importSdkModule<ShareModules['radius']>('core/radius.js'),
    importSdkModule<ShareModules['auth']>('cli/auth-command.js'),
  ])
  return { share, config, radius, auth }
}

async function shareViaRadius(mods: ShareModules, jsonlFile: string): Promise<{ url: string } | null> {
  const session = st.session!
  const runtime = session.modelRuntime as unknown as {
    getProvider?: (id: string) => unknown
    getAuth?: (id: string, opts?: unknown) => Promise<unknown>
  }
  if (!runtime.getProvider?.('radius') || !runtime.getAuth) return null
  const token = mods.auth.getAuthCredential(await runtime.getAuth('radius', { minOAuthValidityMs: 5 * 60_000 }))
  if (!token) return null
  const body = readFileSync(jsonlFile)
  const url = new URL('/v1/artifacts', mods.radius.getRadiusGatewayUrl())
  url.searchParams.set('visibility', 'organization')
  url.searchParams.set('title', 'Pi session')
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-ndjson', 'Content-Length': String(body.byteLength) },
    body,
  })
  const json = (await response.json().catch(() => null)) as { artifact?: { canonical_url?: string }; error?: string } | null
  if (!response.ok || !json?.artifact?.canonical_url) {
    throw new Error(`RADIUS_UPLOAD_FAILED: ${json?.error || response.statusText || response.status}`)
  }
  return { url: json.artifact.canonical_url }
}

function shareViaGist(mods: ShareModules, htmlFile: string): Promise<{ url: string; gistUrl: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn('gh', ['gist', 'create', '--public=false', htmlFile], { windowsHide: true })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (d) => (stdout += String(d)))
    proc.stderr.on('data', (d) => (stderr += String(d)))
    proc.on('error', (e) => reject(e))
    proc.on('close', (code) => {
      const gistUrl = stdout.trim().split(/\s+/).pop() || ''
      const gistId = gistUrl.split('/').pop()
      if (code !== 0 || !gistId) {
        reject(new Error(`GIST_FAILED: ${stderr.trim() || `exit ${code}`}`))
        return
      }
      resolve({ url: mods.config.getShareViewerUrl(gistId), gistUrl })
    })
  })
}

/** `/share`: Radius when configured (unless `sessionShareDestination` is "gist"), else a private gist. */
export async function handleShareSession(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const session = st.session
  if (!session) {
    reply({ type: 'error', error: 'No session' })
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'pi-share-'))
  try {
    const mods = await loadShareModules()
    const jsonlFile = join(dir, 'session.jsonl')
    mods.share.exportSessionForShare(jsonlFile, session)
    const sm = session.settingsManager as unknown as { getSessionShareDestination?: () => string }
    const destination = sm.getSessionShareDestination?.() ?? 'auto'
    if (destination !== 'gist') {
      const radius = await shareViaRadius(mods, jsonlFile)
      if (radius) {
        reply({ type: 'shareSession-done', url: radius.url, via: 'radius' })
        return
      }
      if (destination === 'radius') {
        reply({ type: 'error', error: 'RADIUS_NOT_CONFIGURED' })
        return
      }
    }
    const auth = spawnSync('gh', ['auth', 'status'], { encoding: 'utf-8', windowsHide: true })
    if (auth.error) {
      reply({ type: 'error', error: 'GH_NOT_INSTALLED' })
      return
    }
    if (auth.status !== 0) {
      reply({ type: 'error', error: 'GH_NOT_LOGGED_IN' })
      return
    }
    const htmlFile = join(dir, 'session.html')
    await session.exportToHtml(htmlFile)
    const gist = await shareViaGist(mods, htmlFile)
    reply({ type: 'shareSession-done', url: gist.url, gistUrl: gist.gistUrl, via: 'gist' })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore cleanup errors */
    }
  }
}
