import { app } from 'electron'
import { errorMessage } from '@shared/error-message'
import { workerManager } from '../../worker-manager'
import { resolveActiveAgentDir } from '../../agent-dir'
import { isWslRuntimeActive } from '../../wsl/runtime-config'
import { getActiveSdkModule } from '../sdk-session'
import {
  cancelLogin,
  createAuthRuntime,
  listProviderAuth,
  nextLoginStep,
  respondLogin,
  startLogin,
} from '../../provider-auth-flow'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import {
  providerAuthLoginSchema,
  providerAuthLogoutSchema,
  providerAuthRespondSchema,
  providerAuthStepSchema,
} from '../schemas'

async function runtime() {
  // Under WSL the credentials live in the distro; Main would write the Windows auth.json.
  if (isWslRuntimeActive()) throw new Error('WSL_UNSUPPORTED')
  const sdk = await getActiveSdkModule(app.getPath('userData'))
  return createAuthRuntime(sdk, resolveActiveAgentDir())
}

/** Live workers keep their own model runtime: reload it so new credentials apply right away. */
function refreshWorkers(): void {
  if (workerManager.isRunning) void workerManager.broadcast('reloadModels').catch(() => undefined)
}

export function registerProviderAuthHandlers(): void {
  registerHandler('ipc:auth.providers', async () => {
    try {
      return { ok: true, providers: listProviderAuth(await runtime()) }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e), providers: [] }
    }
  })

  registerHandlerWithSchema('ipc:auth.login', providerAuthLoginSchema, async (req) => {
    try {
      const loginId = startLogin(await runtime(), req.providerId, req.type, refreshWorkers)
      return { ok: true, loginId }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:auth.next', providerAuthStepSchema, async (req) => ({
    ok: true,
    step: await nextLoginStep(req.loginId),
  }))

  registerHandlerWithSchema('ipc:auth.respond', providerAuthRespondSchema, async (req) => ({
    ok: respondLogin(req.loginId, req.promptId, req.value),
  }))

  registerHandlerWithSchema('ipc:auth.cancel', providerAuthStepSchema, async (req) => {
    cancelLogin(req.loginId)
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:auth.logout', providerAuthLogoutSchema, async (req) => {
    try {
      await (await runtime()).logout(req.providerId)
      refreshWorkers()
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })
}
