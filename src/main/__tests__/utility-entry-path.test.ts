import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'

vi.mock('electron', () => ({
  app: { getAppPath: vi.fn(() => join('D:', 'workspace', 'pi-app')) },
}))

import { resolvePreloadEntry, resolveRendererEntry, resolveUtilityEntry } from '../utility-entry-path'

describe('resolveUtilityEntry', () => {
  it('should_not_duplicate_out_main_when_electron_returns_the_built_main_directory', () => {
    const builtMain = join('D:', 'workspace', 'pi-app', 'out', 'main')

    expect(resolveUtilityEntry('worker.mjs', builtMain)).toBe(join(builtMain, 'worker.mjs'))
    expect(resolveUtilityEntry('worker.mjs', builtMain)).not.toContain(
      join('out', 'main', 'out', 'main'),
    )
    expect(resolvePreloadEntry('index.cjs', builtMain)).toBe(
      join('D:', 'workspace', 'pi-app', 'out', 'preload', 'index.cjs'),
    )
    expect(resolveRendererEntry('index.html', builtMain)).toBe(
      join('D:', 'workspace', 'pi-app', 'out', 'renderer', 'index.html'),
    )
  })

  it('should_resolve_worker_preload_and_renderer_from_the_app_root_when_callers_are_split_into_chunks', () => {
    const appPath = join('D:', 'workspace', 'pi-app')

    expect(resolveUtilityEntry('worker.mjs', appPath)).toBe(
      join(appPath, 'out', 'main', 'worker.mjs'),
    )
    expect(resolveUtilityEntry('preview.mjs', appPath)).toBe(
      join(appPath, 'out', 'main', 'preview.mjs'),
    )
    expect(resolveUtilityEntry('preview-wsl.mjs', appPath)).toBe(
      join(appPath, 'out', 'main', 'preview-wsl.mjs'),
    )
    expect(resolvePreloadEntry('index.cjs', appPath)).toBe(
      join(appPath, 'out', 'preload', 'index.cjs'),
    )
    expect(resolvePreloadEntry('notification.cjs', appPath)).toBe(
      join(appPath, 'out', 'preload', 'notification.cjs'),
    )
    expect(resolveRendererEntry('index.html', appPath)).toBe(
      join(appPath, 'out', 'renderer', 'index.html'),
    )
    expect(resolveUtilityEntry('worker.mjs', appPath)).not.toContain(
      join('out', 'main', 'chunks', 'worker.mjs'),
    )
  })
})
