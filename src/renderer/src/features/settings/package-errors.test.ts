import { describe, expect, it } from 'vitest'
import i18n from '@renderer/lib/i18n'
import { packageErrorText } from './package-errors'

describe('packageErrorText', () => {
  const t = i18n.getFixedT('en')

  it('translates known codes', () => {
    expect(packageErrorText(t, 'PACKAGE_NOT_FOUND')).toBe('No matching package found')
    expect(packageErrorText(t, 'NPM_SEARCH_TIMEOUT')).toBe('timed out; check your network')
    expect(packageErrorText(t, 'NPM_SEARCH_FAILED: HTTP 503')).toBe('npm returned an error (HTTP 503); try again later')
  })

  it('drops a code prefix and keeps the detail', () => {
    expect(packageErrorText(t, 'GIST_FAILED: gh: not logged in')).toBe('gh: not logged in')
    expect(packageErrorText(t, 'npm ERR! 404 Not Found')).toBe('npm ERR! 404 Not Found')
    expect(packageErrorText(t, '')).toBe('Operation failed')
  })
})
