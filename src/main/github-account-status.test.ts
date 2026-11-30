import { describe, expect, it } from 'vitest'
import { parseGhAuthStatusJson, parseGhAuthStatusText, readGitHubAccountStatus, type Runner } from './github-account-status'

const JSON_OK = JSON.stringify({
  hosts: {
    'github.com': [
      { state: 'success', active: true, host: 'github.com', login: 'octo', tokenSource: 'keyring', scopes: 'gist, read:org, repo, workflow', gitProtocol: 'https' },
    ],
  },
})

type Row = { code?: number; stdout?: string; stderr?: string; missing?: boolean }
function fake(table: Record<string, Row>): Runner {
  return async (cmd, args) => {
    const hit = table[`${cmd} ${args.join(' ')}`]
    if (!hit) return { code: 1, stdout: '', stderr: '' }
    return { code: hit.code ?? 0, stdout: hit.stdout ?? '', stderr: hit.stderr ?? '', missing: hit.missing }
  }
}

describe('github account status', () => {
  it('parses gh auth status --json', () => {
    expect(parseGhAuthStatusJson(JSON_OK)).toEqual([
      { host: 'github.com', login: 'octo', active: true, ok: true, tokenSource: 'keyring', scopes: ['gist', 'read:org', 'repo', 'workflow'], gitProtocol: 'https' },
    ])
    expect(parseGhAuthStatusJson('unknown flag: --json')).toBeNull()
  })

  it('parses the text output of older gh', () => {
    const text = 'github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n'
    expect(parseGhAuthStatusText(text)).toEqual([
      { host: 'github.com', login: 'octo', active: true, ok: true, tokenSource: 'keyring', scopes: [] },
    ])
  })

  it('reports gh accounts and the git identity', async () => {
    const status = await readGitHubAccountStatus(fake({
      'gh --version': { stdout: 'gh version 2.96.0 (2026-07-02)\n' },
      'gh auth status --json hosts': { stdout: JSON_OK },
      'git config --get user.name': { stdout: 'Octo Cat\n' },
      'git config --get user.email': { stdout: 'octo@example.com\n' },
      'git config --get credential.helper': { stdout: 'manager\n' },
    }))
    expect(status.gh).toMatchObject({ installed: true, version: '2.96.0', accounts: [{ login: 'octo' }] })
    expect(status.git).toEqual({ installed: true, userName: 'Octo Cat', userEmail: 'octo@example.com', credentialHelper: 'manager' })
  })

  it('says when gh is missing or signed out', async () => {
    const missing = await readGitHubAccountStatus(fake({
      'gh --version': { missing: true, code: 1 },
      'git config --get user.name': { missing: true, code: 1 },
    }))
    expect(missing).toEqual({ gh: { installed: false, accounts: [] }, git: { installed: false } })

    const signedOut = await readGitHubAccountStatus(fake({
      'gh --version': { stdout: 'gh version 2.40.0\n' },
      'gh auth status --json hosts': { code: 1, stderr: 'unknown flag: --json' },
      'gh auth status': { code: 1, stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n' },
    }))
    expect(signedOut.gh).toEqual({ installed: true, version: '2.40.0', accounts: [] })
    expect(signedOut.git).toEqual({ installed: true, userName: undefined, userEmail: undefined, credentialHelper: undefined })
  })
})
