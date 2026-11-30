/**
 * Finds pi packages on npm: packages tagged `pi-package` are the ones the official gallery
 * (pi.dev/packages) lists. Only the query text leaves the machine.
 */

export type PiPackageHit = {
  name: string
  version: string
  description: string
  weeklyDownloads: number | null
  homepage: string | null
  publisher: string | null
  updated: string | null
}

const REGISTRY_SEARCH = 'https://registry.npmjs.org/-/v1/search'

/** e2e runs point search at a local stub; real runs always use the public registry. */
function searchEndpoint(): string {
  const override = process.env.PI_E2E === '1' ? process.env.PI_DESKTOP_NPM_SEARCH_URL : undefined
  return override && /^http:\/\/127\.0\.0\.1:\d+\//.test(override) ? override : REGISTRY_SEARCH
}

export function buildSearchUrl(query: string, size = 30): string {
  const text = ['keywords:pi-package', query.trim()].filter(Boolean).join(' ')
  const url = new URL(searchEndpoint())
  url.searchParams.set('text', text)
  url.searchParams.set('size', String(size))
  return url.toString()
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/^git\+/, '').replace(/\.git$/, '')
  return /^https?:\/\//i.test(trimmed) ? trimmed : null
}

/** Keeps only plain fields; anything malformed is dropped rather than shown. */
export function parseSearchResponse(body: unknown): PiPackageHit[] {
  const objects = (body as { objects?: unknown })?.objects
  if (!Array.isArray(objects)) return []
  const hits: PiPackageHit[] = []
  for (const entry of objects) {
    const pkg = (entry as { package?: Record<string, unknown> })?.package
    if (!pkg || typeof pkg.name !== 'string' || !pkg.name) continue
    const links = (pkg.links ?? {}) as Record<string, unknown>
    const weekly = (entry as { downloads?: { weekly?: unknown } }).downloads?.weekly
    const publisher = (pkg.publisher as { username?: unknown } | undefined)?.username
    hits.push({
      name: pkg.name,
      version: typeof pkg.version === 'string' ? pkg.version : '',
      description: typeof pkg.description === 'string' ? pkg.description : '',
      weeklyDownloads: typeof weekly === 'number' && Number.isFinite(weekly) ? weekly : null,
      homepage: httpUrl(links.homepage) ?? httpUrl(links.repository) ?? httpUrl(links.npm),
      publisher: typeof publisher === 'string' ? publisher : null,
      updated: typeof pkg.date === 'string' ? pkg.date : null,
    })
  }
  return hits
}

export async function searchPiPackages(
  query: string,
  fetchImpl: (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>,
): Promise<PiPackageHit[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const res = await fetchImpl(buildSearchUrl(query), { signal: controller.signal, headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`NPM_SEARCH_FAILED: HTTP ${res.status}`)
    return parseSearchResponse(await res.json())
  } catch (e: unknown) {
    if (controller.signal.aborted) throw new Error('NPM_SEARCH_TIMEOUT')
    throw e
  } finally {
    clearTimeout(timer)
  }
}
