export type AppLocale = 'en' | 'zh-CN'
export type LocalePreference = 'system' | AppLocale

export interface LocaleState {
  preference: LocalePreference
  resolvedLocale: AppLocale
  systemLocale: AppLocale
}
