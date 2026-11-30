import { describe, expect, it, vi } from 'vitest'
import { listProviderAuth, nextLoginStep, respondLogin, startLogin } from './provider-auth-flow'

describe('provider login flow', () => {
  it('lists only providers that can sign in, configured ones first', () => {
    const rows = listProviderAuth({
      getProviders: () => [
        { id: 'ambient', name: 'Ambient', auth: { apiKey: { name: 'env only' } } },
        { id: 'b', name: 'B', auth: { apiKey: { name: 'B key', login: () => undefined } } },
        { id: 'a', name: 'A', auth: { oauth: { name: 'A account', loginLabel: 'Sign in with A' } } },
      ],
      getProviderAuthStatus: (id: string) => ({ configured: id === 'b', source: id === 'b' ? 'stored' : undefined }),
      login: vi.fn(),
      logout: vi.fn(),
    })
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
    expect(rows[1]).toMatchObject({ oauth: 'Sign in with A', apiKey: null, configured: false })
  })

  it('relays events and prompts, then reports success', async () => {
    const onSuccess = vi.fn()
    const runtime = {
      getProviders: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      logout: vi.fn(),
      login: async (_id: string, _type: string, interaction: unknown) => {
        const i = interaction as { notify: (e: unknown) => void; prompt: (p: unknown) => Promise<string> }
        i.notify({ type: 'auth_url', url: 'https://example.com/auth' })
        const code = await i.prompt({ type: 'manual_code', message: 'Paste the code' })
        if (code !== 'abc') throw new Error('bad code')
        return {}
      },
    }
    const id = startLogin(runtime, 'p', 'oauth', onSuccess)
    expect(await nextLoginStep(id, 1000)).toEqual({ kind: 'event', event: { type: 'auth_url', url: 'https://example.com/auth' } })
    const prompt = await nextLoginStep(id, 1000)
    expect(prompt).toMatchObject({ kind: 'prompt', prompt: { type: 'manual_code', message: 'Paste the code' } })
    expect(respondLogin(id, (prompt as { promptId: string }).promptId, 'abc')).toBe(true)
    expect(await nextLoginStep(id, 1000)).toEqual({ kind: 'done', ok: true })
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it('reports a cancelled prompt as a failed login', async () => {
    const runtime = {
      getProviders: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      logout: vi.fn(),
      login: async (_id: string, _type: string, interaction: unknown) =>
        (interaction as { prompt: (p: unknown) => Promise<string> }).prompt({ type: 'secret', message: 'Key' }),
    }
    const id = startLogin(runtime, 'p', 'api_key', vi.fn())
    const prompt = (await nextLoginStep(id, 1000)) as { promptId: string }
    respondLogin(id, prompt.promptId, null)
    expect(await nextLoginStep(id, 1000)).toMatchObject({ kind: 'done', ok: false })
  })
})
