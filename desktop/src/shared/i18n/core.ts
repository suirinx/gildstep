import { createInstance, type i18n as I18nInstance, type InitOptions } from 'i18next'
import type { AppLocale } from './types'
import enCommon from './locales/en/common.json'
import zhCommon from './locales/zh-CN/common.json'
import enErrors from './locales/en/errors.json'
import zhErrors from './locales/zh-CN/errors.json'
import enAgent from './locales/en/agent.json'
import zhAgent from './locales/zh-CN/agent.json'
import enAlerts from './locales/en/alerts.json'
import zhAlerts from './locales/zh-CN/alerts.json'
import enDialogs from './locales/en/dialogs.json'
import zhDialogs from './locales/zh-CN/dialogs.json'
import enBackend from './locales/en/backend.json'
import zhBackend from './locales/zh-CN/backend.json'
import enServices from './locales/en/services.json'
import zhServices from './locales/zh-CN/services.json'
import enPlanning from './locales/en/planning.json'
import zhPlanning from './locales/zh-CN/planning.json'
import enLedger from './locales/en/ledger.json'
import zhLedger from './locales/zh-CN/ledger.json'
import enMarket from './locales/en/market.json'
import zhMarket from './locales/zh-CN/market.json'
import enTaxonomy from './locales/en/taxonomy.json'
import zhTaxonomy from './locales/zh-CN/taxonomy.json'
import enShareCard from './locales/en/shareCard.json'
import zhShareCard from './locales/zh-CN/shareCard.json'

export * from './types'
export * from './locale'
export * from './formatters'

/**
 * Minimal i18n catalog for Electron main process and shared pure engines.
 * Excludes the 16 large renderer-only UI JSON namespaces (~850 KB) so main boot
 * stays lean and app.asar avoids duplicating UI copy.
 */
export const coreResources = {
  en: {
    common: enCommon,
    errors: enErrors,
    agent: enAgent,
    alerts: enAlerts,
    dialogs: enDialogs,
    backend: enBackend,
    services: enServices,
    planning: enPlanning,
    ledger: enLedger,
    market: enMarket,
    taxonomy: enTaxonomy,
    shareCard: enShareCard
  },
  'zh-CN': {
    common: zhCommon,
    errors: zhErrors,
    agent: zhAgent,
    alerts: zhAlerts,
    dialogs: zhDialogs,
    backend: zhBackend,
    services: zhServices,
    planning: zhPlanning,
    ledger: zhLedger,
    market: zhMarket,
    taxonomy: zhTaxonomy,
    shareCard: zhShareCard
  }
}

export const CORE_NAMESPACES = Object.keys(coreResources.en) as ReadonlyArray<
  keyof typeof coreResources.en
>

export function coreLocalOptions(locale: AppLocale): InitOptions {
  return {
    resources: coreResources,
    lng: locale,
    supportedLngs: ['en', 'zh-CN'],
    load: 'currentOnly',
    fallbackLng: 'en',
    ns: [...CORE_NAMESPACES],
    defaultNS: 'common',
    initAsync: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false, skipOnVariables: true }
  }
}

let coreShared: I18nInstance | null = null

function getCoreSharedInstance(): I18nInstance {
  if (!coreShared) {
    coreShared = createInstance()
    void coreShared.init(coreLocalOptions('zh-CN'))
  }
  return coreShared
}

export function tShared(
  locale: AppLocale,
  key: string,
  params: Record<string, unknown> = {}
): string {
  return getCoreSharedInstance().t(key, { lng: locale, replace: params })
}
