import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getAppPath: vi.fn(() => process.cwd()) } }))

import { resolvePreloadEntry, resolveRendererEntry, resolveUtilityEntry } from '../utility-entry-path'

function collectTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTsFiles(full, acc)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) acc.push(full)
  }
  return acc
}

describe('built utility, preload, and renderer entries', () => {
  it('should_exist_after_build_and_forbid_chunk_fragile_dirname_preload_renderer_joins', () => {
    expect(existsSync(resolveUtilityEntry('worker.mjs'))).toBe(true)
    expect(existsSync(resolveUtilityEntry('preview.mjs'))).toBe(true)
    expect(existsSync(resolveUtilityEntry('preview-wsl.mjs'))).toBe(true)
    expect(existsSync(resolvePreloadEntry('index.cjs'))).toBe(true)
    expect(existsSync(resolvePreloadEntry('notification.cjs'))).toBe(true)
    expect(existsSync(resolveRendererEntry('index.html'))).toBe(true)

    for (const file of collectTsFiles(join(process.cwd(), 'src', 'main'))) {
      const src = readFileSync(file, 'utf8')
      expect(src, `${file} must use resolvePreloadEntry/resolveRendererEntry instead of __dirname ../preload or ../renderer`).not.toMatch(
        /join\(__dirname,\s*['"]\.\.\/(?:preload|renderer)\//,
      )
    }
  })
})
