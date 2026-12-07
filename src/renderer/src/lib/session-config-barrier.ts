import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'

const pendingBySession = new Map<string, Set<Promise<unknown>>>()

/**
 * Track an in-flight model or thinking-level IPC for a session so an immediate
 * `prompt.send` waits for the switch to commit on the worker before dispatching.
 */
export function trackPendingSessionConfig<T>(
  sessionFile: string | null | undefined,
  promise: Promise<T>,
): Promise<T> {
  const key = normalizeSessionFileKey(sessionFile)
  if (!key) return promise
  let bucket = pendingBySession.get(key)
  if (!bucket) {
    bucket = new Set()
    pendingBySession.set(key, bucket)
  }
  const settled = promise.then(
    () => undefined,
    () => undefined,
  )
  bucket.add(settled)
  void settled.finally(() => {
    const cur = pendingBySession.get(key)
    cur?.delete(settled)
    if (cur && cur.size === 0) pendingBySession.delete(key)
  })
  return promise
}

/**
 * Wait until all in-flight model / thinking switches for `sessionFile` settle
 * (capped so a wedged IPC can never deadlock prompt submission).
 */
export async function waitForPendingSessionConfig(
  sessionFile: string | null | undefined,
  timeoutMs = 8_000,
): Promise<void> {
  const key = normalizeSessionFileKey(sessionFile)
  if (!key) return
  const deadline = Date.now() + timeoutMs
  while (true) {
    const bucket = pendingBySession.get(key)
    if (!bucket || bucket.size === 0) return
    const snapshot = [...bucket]
    const remaining = deadline - Date.now()
    if (remaining <= 0) return
    await Promise.race([
      Promise.allSettled(snapshot),
      new Promise<void>((resolve) => setTimeout(resolve, remaining)),
    ])
  }
}

export function clearPendingSessionConfigForTests(): void {
  pendingBySession.clear()
}
