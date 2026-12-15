import { createInstance } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { getAppLocale, localOptions, setAppLocale, tShared, type AppLocale } from '@shared/i18n'

export const rendererI18n = createInstance()
void rendererI18n.use(initReactI18next).init({
  ...localOptions(getAppLocale()),
  react: { useSuspense: false }
})

export function setRendererLocale(locale: AppLocale): void {
  setAppLocale(locale)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale
    document.title = tShared(locale, 'common:appName')
  }
  // Resources are local and loaded synchronously before the first render.
  if (rendererI18n.language !== locale) void rendererI18n.changeLanguage(locale)
}
