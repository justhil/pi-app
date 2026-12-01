import i18n from 'i18next'
import * as reactI18nextModule from 'react-i18next'
import enCommon from '../locales/en/common.json'
import enTimeline from '../locales/en/timeline.json'
import enReview from '../locales/en/review.json'
import enSettings from '../locales/en/settings.json'
import enComposer from '../locales/en/composer.json'
import enContext from '../locales/en/context.json'
import enAdapters from '../locales/en/adapters.json'
import enRun from '../locales/en/run.json'
import enExtension from '../locales/en/extension.json'
import enFiles from '../locales/en/files.json'
import enUpdate from '../locales/en/update.json'
import enBrowser from '../locales/en/browser.json'
import enSsh from '../locales/en/ssh.json'
import enCanvas from '../locales/en/canvas.json'
import { ipcClient } from './ipc-client'

export type AppLanguage = 'zh' | 'en' | 'ru' | 'ja'

function detectInitialLanguage(): AppLanguage {
  const systemLanguage = (navigator.language || 'en').toLowerCase()
  if (systemLanguage.startsWith('zh')) return 'zh'
  if (systemLanguage.startsWith('ru')) return 'ru'
  if (systemLanguage.startsWith('ja')) return 'ja'
  return 'en'
}

function normalizeAppLanguage(language: unknown, fallbackLanguage: AppLanguage): AppLanguage {
  const normalizedLanguage = String(language ?? '').toLowerCase()
  if (normalizedLanguage.startsWith('zh')) return 'zh'
  if (normalizedLanguage.startsWith('en')) return 'en'
  if (normalizedLanguage.startsWith('ru')) return 'ru'
  if (normalizedLanguage.startsWith('ja')) return 'ja'
  return fallbackLanguage
}

const DOCUMENT_LANG: Record<AppLanguage, string> = { zh: 'zh-CN', en: 'en', ru: 'ru', ja: 'ja' }

function applyDocumentLanguage(language: AppLanguage): void {
  document.documentElement.lang = DOCUMENT_LANG[language]
}

const enResources = {
  common: enCommon,
  timeline: enTimeline,
  review: enReview,
  settings: enSettings,
  composer: enComposer,
  context: enContext,
  adapters: enAdapters,
  run: enRun,
  extension: enExtension,
  files: enFiles,
  update: enUpdate,
  browser: enBrowser,
  ssh: enSsh,
  canvas: enCanvas,
}

type LocaleBundle = Record<string, Record<string, unknown>>

const BUNDLE_LOADERS: Record<Exclude<AppLanguage, 'en'>, () => Promise<LocaleBundle>> = {
  zh: () => import('../locales/bundle-zh').then((m) => m.zhResources),
  ru: () => import('../locales/bundle-ru').then((m) => m.ruResources),
  ja: () => import('../locales/bundle-ja').then((m) => m.jaResources),
}

const loadedLanguages = new Set<AppLanguage>(['en'])
const pendingLoads = new Map<AppLanguage, Promise<void>>()

function registerLanguageBundle(language: AppLanguage, bundle: LocaleBundle): void {
  for (const [namespace, table] of Object.entries(bundle)) {
    i18n.addResourceBundle(language, namespace, table, true, true)
  }
  loadedLanguages.add(language)
}

export function ensureLanguageLoaded(language: AppLanguage): Promise<void> {
  if (loadedLanguages.has(language)) return Promise.resolve()
  const inflight = pendingLoads.get(language)
  if (inflight) return inflight
  const loader = BUNDLE_LOADERS[language as Exclude<AppLanguage, 'en'>]
  const job = loader()
    .then((bundle) => registerLanguageBundle(language, bundle))
    .catch((err: unknown) => {
      pendingLoads.delete(language)
      console.warn(`[i18n] Failed to load ${language} locale bundle`, err)
    })
  pendingLoads.set(language, job)
  return job
}

function attachReactI18next(): typeof i18n {
  try {
    if ('initReactI18next' in reactI18nextModule && reactI18nextModule.initReactI18next) {
      return i18n.use(reactI18nextModule.initReactI18next)
    }
  } catch {
    /* Unit tests with a partial `vi.mock('react-i18next')` may omit `initReactI18next`. */
  }
  return i18n
}

const initialLanguage = detectInitialLanguage()

const baseInit = attachReactI18next().init({
  resources: { en: enResources },
  lng: 'en',
  fallbackLng: 'en',
  defaultNS: 'common',
  interpolation: {
    escapeValue: false,
  },
})

const rawChangeLanguage = i18n.changeLanguage.bind(i18n)
i18n.changeLanguage = (async (lng?: string, callback?: Parameters<typeof rawChangeLanguage>[1]) => {
  if (lng) {
    const normalized = normalizeAppLanguage(lng, 'en')
    await ensureLanguageLoaded(normalized)
  }
  return rawChangeLanguage(lng, callback)
}) as typeof i18n.changeLanguage

const i18nInitialization = baseInit.then(async () => {
  if (initialLanguage !== 'en') {
    await ensureLanguageLoaded(initialLanguage)
    await rawChangeLanguage(initialLanguage)
  }
  applyDocumentLanguage(initialLanguage)
})

i18n.on('languageChanged', (language) => {
  applyDocumentLanguage(normalizeAppLanguage(language, detectInitialLanguage()))
})

export async function hydrateLanguageFromSettings(): Promise<AppLanguage> {
  const settingsResponsePromise = ipcClient
    .invoke('settings.get', { key: 'language' })
    .catch(() => ({ settings: {} }))

  const [, settingsResponse] = await Promise.all([i18nInitialization, settingsResponsePromise])
  const currentLanguage = normalizeAppLanguage(
    i18n.resolvedLanguage || i18n.language,
    detectInitialLanguage(),
  )
  const savedLanguage = normalizeAppLanguage(
    settingsResponse?.settings?.language,
    currentLanguage,
  )

  if (currentLanguage !== savedLanguage) await i18n.changeLanguage(savedLanguage)
  applyDocumentLanguage(savedLanguage)
  return savedLanguage
}

export default i18n
