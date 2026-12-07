import { afterEach, describe, expect, it } from 'vitest'
import {
  clearPendingSessionConfigForTests,
  trackPendingSessionConfig,
  waitForPendingSessionConfig,
} from './session-config-barrier'

describe('session-config-barrier', () => {
  afterEach(() => {
    clearPendingSessionConfigForTests()
  })

  it('waits for an in-flight model.set on the same session before returning', async () => {
    const order: string[] = []
    let release!: () => void
    const pending = new Promise<string>((resolve) => {
      release = () => {
        order.push('model.set:done')
        resolve('CloseAI/new-model')
      }
    })

    trackPendingSessionConfig('D:/proj/sessions/a.jsonl', pending)
    const waiter = waitForPendingSessionConfig('d:\\proj\\sessions\\a.jsonl').then(() => {
      order.push('prompt.send:ready')
    })

    await Promise.resolve()
    expect(order).toEqual([])

    release()
    await waiter
    expect(order).toEqual(['model.set:done', 'prompt.send:ready'])
  })

  it('does not block a different session', async () => {
    const never = new Promise<void>(() => {})
    trackPendingSessionConfig('/sessions/a.jsonl', never)
    await expect(waitForPendingSessionConfig('/sessions/b.jsonl', 50)).resolves.toBeUndefined()
  })
})
