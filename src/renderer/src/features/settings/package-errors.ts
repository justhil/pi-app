import type { TFunction } from 'i18next'

const CODES = new Set(['PACKAGE_NO_PROJECT', 'PACKAGE_NOT_FOUND', 'PACKAGE_SOURCE_REQUIRED', 'MODELS_REFRESH_TIMEOUT', 'SDK_UNSUPPORTED', 'NPM_SEARCH_TIMEOUT'])

/** Readable text for a pi package / npm search error; codes never reach the user as-is. */
export function packageErrorText(t: TFunction, error: unknown): string {
  const text = String(error ?? '').trim()
  if (CODES.has(text)) return t(`settings:packages.error.${text}`)
  const http = /^NPM_SEARCH_FAILED:\s*HTTP (\d+)/.exec(text)
  if (http) return t('settings:packages.error.NPM_SEARCH_HTTP', { status: http[1] })
  // `CODE: detail` from Main: keep the detail, drop the code.
  return text.replace(/^[A-Z][A-Z_]{3,}:\s*/, '') || t('common:operationFailed')
}
