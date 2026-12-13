import { test, expect } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

/** The Plugins page shows the GitHub sign-in that the agent's git / gh commands use. */
test.describe('github account status', () => {
  test('shows the signed-in gh account, commit author and push credential helper', async () => {
    test.setTimeout(120_000)
    process.env.PI_DESKTOP_GITHUB_STATUS_FIXTURE = JSON.stringify({
      gh: {
        installed: true,
        version: '2.96.0',
        accounts: [{ host: 'github.com', login: 'octo-dev', active: true, ok: true, tokenSource: 'keyring', scopes: ['repo', 'workflow'] }],
      },
      git: { installed: true, userName: 'Octo Dev', userEmail: 'octo@example.com', credentialHelper: 'manager' },
    })
    const model = startScriptedModel(() => ({ text: 'ok' }), [])
    const agent = await launchAgentApp(await listen(model))
    const { win } = agent
    try {
      await agent.newSession()
      await win.getByText('Plugins', { exact: true }).first().click()
      const hub = win.getByTestId('plugins-hub-page')
      const github = hub.getByRole('navigation').getByRole('button', { name: 'GitHub', exact: true })
      const card = hub.locator('[data-pi-slot="plugins-github-account"]')
      await expect(card).toHaveCount(0)
      await github.click()
      await expect(card).toContainText('Accounts on this computer')
      await expect(card.locator('[data-pi-slot="github-gh-status"]')).toContainText('GitHub CLI is signed in as octo-dev (github.com)', { timeout: 30_000 })
      await expect(card).toContainText('token in the system keyring')
      await expect(card).toContainText('Scopes: repo, workflow')
      await expect(card.locator('[data-pi-slot="github-git-author"]')).toHaveText('Commit author: Octo Dev <octo@example.com>')
      await expect(card).toContainText('Git Credential Manager')
      if (process.env.SHOT) await card.screenshot({ path: process.env.SHOT })

      await hub.getByRole('navigation').getByRole('button', { name: 'All', exact: true }).click()
      await hub.getByRole('searchbox').fill('github')
      await expect(card).toHaveCount(0)
      await github.click()
      await expect(card).toBeVisible()
    } finally {
      delete process.env.PI_DESKTOP_GITHUB_STATUS_FIXTURE
      await agent.close()
      model.close()
    }
  })
})
