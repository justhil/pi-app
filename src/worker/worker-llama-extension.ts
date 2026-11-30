import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { preferUnpackedAsarPath, resolveBuiltinSdkEntry } from './worker-cli-entry.js'

let cached: { file: string; ext: Promise<object | null> } | null = null

/**
 * The SDK's built-in llama.cpp extension (`/llama`, the `llama.cpp` provider). Terminal pi loads it
 * with its other built-ins; the package root does not export it, so it is imported from `dist/`.
 */
export function loadLlamaBuiltinExtension(activeSdkPath: string | null): Promise<object | null> {
  const entry = activeSdkPath ? preferUnpackedAsarPath(activeSdkPath) : resolveBuiltinSdkEntry()
  const file = join(dirname(entry), 'extensions', 'llama', 'index.js')
  if (cached?.file === file) return cached.ext
  const ext = existsSync(file)
    ? import(pathToFileURL(file).href)
        .then((m: { default?: unknown }) =>
          typeof m.default === 'function' ? { name: 'llama.cpp', builtin: true, hidden: true, factory: m.default } : null,
        )
        .catch(() => null)
    : Promise.resolve(null)
  cached = { file, ext }
  return ext
}
