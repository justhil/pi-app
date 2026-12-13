import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('allows public media images in the packaged renderer without opening script or network access', () => {
  const source = readFileSync('src/main/index.ts', 'utf8')
  const images = source.match(/img-src ([^;]+)/)?.[1].split(' ')
  expect(images).toContain('https://pbs.twimg.com')
  expect(images).not.toContain('http:')
  expect(images).not.toContain('*')
  expect(source).toContain("script-src 'self';")
  expect(source).not.toMatch(/connect-src [^;]*twimg/)
})
