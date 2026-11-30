/**
 * `/login` and `/logout` for model providers, run in Main against the agent dir's auth.json.
 * The renderer drives a login with long-poll steps (`next`) and answers prompts (`respond`),
 * so no new push channel is needed. URLs are only opened when the user clicks them.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export type LoginPrompt = {
  type: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: Array<{ id: string; label: string; description?: string }>
}

export type LoginEvent =
  | { type: 'info'; message: string; links?: Array<{ url: string; label?: string }> }
  | { type: 'auth_url'; url: string; instructions?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string }
  | { type: 'progress'; message: string }

export type LoginStep =
  | { kind: 'prompt'; promptId: string; prompt: LoginPrompt }
  | { kind: 'event'; event: LoginEvent }
  | { kind: 'done'; ok: boolean; error?: string }
  | { kind: 'idle' }

type Runtime = {
  getProviders(): ReadonlyArray<{
    id: string
    name: string
    auth?: { apiKey?: { name?: string; login?: unknown }; oauth?: { name?: string; loginLabel?: string } }
  }>
  getProviderAuthStatus(id: string): { configured: boolean; source?: string; label?: string }
  login(providerId: string, type: 'api_key' | 'oauth', interaction: unknown): Promise<unknown>
  logout(providerId: string): Promise<void>
}

type RuntimeModule = { ModelRuntime?: { create?: (opts: Record<string, unknown>) => Promise<Runtime> } }

export type ProviderAuthRow = {
  id: string
  name: string
  apiKey: string | null
  oauth: string | null
  configured: boolean
  source: string | null
}

export async function createAuthRuntime(sdk: unknown, agentDir: string): Promise<Runtime> {
  const create = (sdk as RuntimeModule).ModelRuntime?.create
  if (!create) throw new Error('SDK_UNSUPPORTED')
  return create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
}

export function listProviderAuth(runtime: Runtime): ProviderAuthRow[] {
  const rows: ProviderAuthRow[] = []
  for (const p of runtime.getProviders()) {
    const apiKey = p.auth?.apiKey?.login ? p.auth.apiKey.name || 'API key' : null
    const oauth = p.auth?.oauth ? p.auth.oauth.loginLabel || p.auth.oauth.name || 'OAuth' : null
    if (!apiKey && !oauth) continue
    let status: { configured: boolean; source?: string } = { configured: false }
    try {
      status = runtime.getProviderAuthStatus(p.id)
    } catch {
      /* unknown status reads as not configured */
    }
    rows.push({ id: p.id, name: p.name || p.id, apiKey, oauth, configured: status.configured, source: status.source ?? null })
  }
  return rows.sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name))
}

class LoginFlow {
  readonly id = randomUUID()
  readonly abort = new AbortController()
  private queue: LoginStep[] = []
  private waiter: ((step: LoginStep) => void) | null = null
  private prompts = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>()
  finished = false

  push(step: LoginStep): void {
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w(step)
    } else {
      this.queue.push(step)
    }
  }

  next(timeoutMs: number): Promise<LoginStep> {
    const queued = this.queue.shift()
    if (queued) return Promise.resolve(queued)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiter === done) this.waiter = null
        resolve({ kind: 'idle' })
      }, timeoutMs)
      const done = (step: LoginStep) => {
        clearTimeout(timer)
        resolve(step)
      }
      this.waiter = done
    })
  }

  interaction() {
    return {
      signal: this.abort.signal,
      prompt: (prompt: LoginPrompt & { signal?: AbortSignal }): Promise<string> =>
        new Promise((resolve, reject) => {
          const promptId = randomUUID()
          this.prompts.set(promptId, { resolve, reject })
          prompt.signal?.addEventListener('abort', () => {
            if (this.prompts.delete(promptId)) reject(new Error('prompt cancelled'))
          })
          const { signal: _signal, ...rest } = prompt
          void _signal
          this.push({
            kind: 'prompt',
            promptId,
            prompt: {
              type: rest.type,
              message: rest.message,
              placeholder: rest.placeholder,
              options: rest.options?.map((o) => ({ id: o.id, label: o.label, description: o.description })),
            },
          })
        }),
      notify: (event: LoginEvent) => this.push({ kind: 'event', event }),
    }
  }

  respond(promptId: string, value: string | null): boolean {
    const p = this.prompts.get(promptId)
    if (!p) return false
    this.prompts.delete(promptId)
    if (value === null) p.reject(new Error('cancelled'))
    else p.resolve(value)
    return true
  }

  cancel(): void {
    this.abort.abort()
    for (const p of this.prompts.values()) p.reject(new Error('cancelled'))
    this.prompts.clear()
  }
}

const flows = new Map<string, LoginFlow>()

export function startLogin(
  runtime: Runtime,
  providerId: string,
  type: 'api_key' | 'oauth',
  onSuccess: () => void,
): string {
  const flow = new LoginFlow()
  flows.set(flow.id, flow)
  void runtime
    .login(providerId, type, flow.interaction())
    .then(() => {
      onSuccess()
      flow.push({ kind: 'done', ok: true })
    })
    .catch((e: unknown) => {
      const cancelled = flow.abort.signal.aborted
      flow.push({ kind: 'done', ok: false, error: cancelled ? 'cancelled' : e instanceof Error ? e.message : String(e) })
    })
    .finally(() => {
      flow.finished = true
    })
  return flow.id
}

export async function nextLoginStep(loginId: string, timeoutMs = 25_000): Promise<LoginStep> {
  const flow = flows.get(loginId)
  if (!flow) return { kind: 'done', ok: false, error: 'unknown login' }
  const step = await flow.next(timeoutMs)
  if (step.kind === 'done') flows.delete(loginId)
  return step
}

export function respondLogin(loginId: string, promptId: string, value: string | null): boolean {
  return flows.get(loginId)?.respond(promptId, value) ?? false
}

export function cancelLogin(loginId: string): void {
  flows.get(loginId)?.cancel()
}
