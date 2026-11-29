import { describe, expect, it } from 'vitest'
import { buildSearchUrl, parseSearchResponse, searchPiPackages } from './pi-package-search'

describe('pi package search', () => {
  it('searches only packages tagged pi-package', () => {
    const url = new URL(buildSearchUrl('  gmail  '))
    expect(url.origin + url.pathname).toBe('https://registry.npmjs.org/-/v1/search')
    expect(url.searchParams.get('text')).toBe('keywords:pi-package gmail')
    expect(new URL(buildSearchUrl('')).searchParams.get('text')).toBe('keywords:pi-package')
  })

  it('keeps plain fields and drops malformed entries', () => {
    const hits = parseSearchResponse({
      objects: [
        {
          package: {
            name: '@e9n/pi-gmail',
            version: '0.3.1',
            description: 'Gmail extension',
            date: '2026-10-01T00:00:00.000Z',
            publisher: { username: 'e9n' },
            links: { repository: 'git+https://github.com/espennilsen/pi.git', npm: 'https://www.npmjs.com/package/@e9n/pi-gmail' },
          },
          downloads: { weekly: 37 },
        },
        { package: { name: 'no-links', links: { homepage: 'javascript:alert(1)' } } },
        { package: {} },
        null,
      ],
    })
    expect(hits).toEqual([
      {
        name: '@e9n/pi-gmail',
        version: '0.3.1',
        description: 'Gmail extension',
        weeklyDownloads: 37,
        homepage: 'https://github.com/espennilsen/pi',
        publisher: 'e9n',
        updated: '2026-10-01T00:00:00.000Z',
      },
      { name: 'no-links', version: '', description: '', weeklyDownloads: null, homepage: null, publisher: null, updated: null },
    ])
    expect(parseSearchResponse({})).toEqual([])
  })

  it('reports HTTP failures', async () => {
    await expect(searchPiPackages('x', async () => ({ ok: false, status: 503, json: async () => ({}) }))).rejects.toThrow('HTTP 503')
  })
})
