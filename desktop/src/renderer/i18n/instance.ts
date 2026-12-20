import { createInstance, type i18n as I18nInstance } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { getAppLocale, setAppLocale, tShared as tCore, type AppLocale } from '@shared/i18n/core'

export type LocaleResourceBundle = Record<string, Record<string, unknown>>

export const ALL_RENDERER_NAMESPACES = [
  'common',
  'errors',
  'agent',
  'alerts',
  'dialogs',
  'v1',
  'backend',
  'services',
  'planning',
  'ledger',
  'market',
  'taxonomy',
  'shell',
  'overview',
  'holdings',
  'intel',
  'settings',
  'obligations',
  'rebalance',
  'alertRules',
  'journal',
  'income',
  'csvImport',
  'entryDialogs',
  'checkin',
  'obligationDialogs',
  'shareCard',
  'shortTerm',
  'v14'
] as const

export interface LazyRendererI18nController {
  i18n: I18nInstance
  isLocaleLoaded: (locale: AppLocale) => boolean
  registerLocaleBundle: (locale: AppLocale, bundle: LocaleResourceBundle) => void
  ensureLocaleLoaded: (locale: AppLocale) => Promise<void>
  setLocale: (locale: AppLocale) => Promise<void>
  t: (locale: AppLocale, key: string, params?: Record<string, unknown>) => string
}

async function importLocaleBundle(locale: AppLocale): Promise<LocaleResourceBundle> {
  if (locale === 'en') {
    const mod = await import('@shared/i18n/locales/en')
    return mod.default as unknown as LocaleResourceBundle
  }
  const mod = await import('@shared/i18n/locales/zh-CN')
  return mod.default as unknown as LocaleResourceBundle
}

export function createLazyRendererI18n(
  options: {
    initialLocale?: AppLocale
    bindReact?: boolean
    updateGlobals?: boolean
    loader?: (locale: AppLocale) => Promise<LocaleResourceBundle>
  } = {}
): LazyRendererI18nController {
  const initialLocale = options.initialLocale ?? getAppLocale()
  const loader = options.loader ?? importLocaleBundle
  const updateGlobals = options.updateGlobals ?? false
  const instance = createInstance()
  if (options.bindReact !== false) {
    instance.use(initReactI18next)
  }
  void instance.init({
    resources: {},
    lng: initialLocale,
    supportedLngs: ['en', 'zh-CN'],
    load: 'currentOnly',
    fallbackLng: 'en',
    ns: [...ALL_RENDERER_NAMESPACES],
    defaultNS: 'common',
    initAsync: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false, skipOnVariables: true },
    react: { useSuspense: false }
  })

  const loadedLocales = new Set<AppLocale>()
  const inFlightLoads = new Map<AppLocale, Promise<void>>()

  const registerLocaleBundle = (locale: AppLocale, bundle: LocaleResourceBundle): void => {
    for (const [ns, data] of Object.entries(bundle)) {
      instance.addResourceBundle(locale, ns, data, true, true)
    }
    loadedLocales.add(locale)
  }

  const ensureLocaleLoaded = async (locale: AppLocale): Promise<void> => {
    if (loadedLocales.has(locale)) return
    let pending = inFlightLoads.get(locale)
    if (!pending) {
      pending = loader(locale)
        .then((bundle) => {
          registerLocaleBundle(locale, bundle)
        })
        .finally(() => {
          inFlightLoads.delete(locale)
        })
      inFlightLoads.set(locale, pending)
    }
    await pending
  }

  const applyLocaleSync = (locale: AppLocale): void => {
    if (updateGlobals) {
      setAppLocale(locale)
      if (typeof document !== 'undefined') {
        document.documentElement.lang = locale
        document.title = tCore(locale, 'common:appName')
      }
    }
    if (instance.language !== locale) {
      void instance.changeLanguage(locale)
    }
  }

  const setLocale = (locale: AppLocale): Promise<void> => {
    if (updateGlobals) {
      setAppLocale(locale)
    }
    if (loadedLocales.has(locale)) {
      applyLocaleSync(locale)
      return Promise.resolve()
    }
    return ensureLocaleLoaded(locale).then(() => {
      applyLocaleSync(locale)
    })
  }

  const t = (locale: AppLocale, key: string, params: Record<string, unknown> = {}): string => {
    if (loadedLocales.has(locale)) {
      return instance.t(key, { lng: locale, replace: params })
    }
    return tCore(locale, key, params)
  }

  return {
    i18n: instance,
    isLocaleLoaded: (locale) => loadedLocales.has(locale),
    registerLocaleBundle,
    ensureLocaleLoaded,
    setLocale,
    t
  }
}

const defaultController = createLazyRendererI18n({
  bindReact: true,
  updateGlobals: true
})

export const rendererI18n = defaultController.i18n
export const isRendererLocaleLoaded = defaultController.isLocaleLoaded
export const registerRendererLocaleBundle = defaultController.registerLocaleBundle
export const ensureRendererLocaleLoaded = defaultController.ensureLocaleLoaded
export const setRendererLocale = defaultController.setLocale
export const tRenderer = defaultController.t
