import type { AppLocale, LocalePreference } from './types'

export function normalizeLocale(raw?: string | null): AppLocale {
  return raw?.trim().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

export function resolveLocalePreference(pref: LocalePreference, systemLocale: AppLocale): AppLocale {
  return pref === 'system' ? systemLocale : pref
}

// Each Electron process has its own default. Explicit locale arguments always win.
// Domain tests and clients without an initialized shell retain the original language.
let current: AppLocale = 'zh-CN'

export function getAppLocale(): AppLocale {
  return current
}

export function setAppLocale(locale: AppLocale): void {
  current = locale
}
