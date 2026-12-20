import { createInstance, type InitOptions } from 'i18next'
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
import enV1 from './locales/en/v1.json'
import zhV1 from './locales/zh-CN/v1.json'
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
import enShell from './locales/en/shell.json'
import zhShell from './locales/zh-CN/shell.json'
import enOverview from './locales/en/overview.json'
import zhOverview from './locales/zh-CN/overview.json'
import enHoldings from './locales/en/holdings.json'
import zhHoldings from './locales/zh-CN/holdings.json'
import enIntel from './locales/en/intel.json'
import zhIntel from './locales/zh-CN/intel.json'
import enSettings from './locales/en/settings.json'
import zhSettings from './locales/zh-CN/settings.json'
import enObligations from './locales/en/obligations.json'
import zhObligations from './locales/zh-CN/obligations.json'
import enRebalance from './locales/en/rebalance.json'
import zhRebalance from './locales/zh-CN/rebalance.json'
import enAlertRules from './locales/en/alertRules.json'
import zhAlertRules from './locales/zh-CN/alertRules.json'
import enJournal from './locales/en/journal.json'
import zhJournal from './locales/zh-CN/journal.json'
import enIncome from './locales/en/income.json'
import zhIncome from './locales/zh-CN/income.json'
import enCsvImport from './locales/en/csvImport.json'
import zhCsvImport from './locales/zh-CN/csvImport.json'
import enEntryDialogs from './locales/en/entryDialogs.json'
import zhEntryDialogs from './locales/zh-CN/entryDialogs.json'
import enCheckin from './locales/en/checkin.json'
import zhCheckin from './locales/zh-CN/checkin.json'
import enObligationDialogs from './locales/en/obligationDialogs.json'
import zhObligationDialogs from './locales/zh-CN/obligationDialogs.json'
import enShareCard from './locales/en/shareCard.json'
import zhShareCard from './locales/zh-CN/shareCard.json'
import enShortTerm from './locales/en/shortTerm.json'
import zhShortTerm from './locales/zh-CN/shortTerm.json'
import enV14 from './locales/en/v14.json'
import zhV14 from './locales/zh-CN/v14.json'

export * from './types'
export * from './locale'
export * from './formatters'

export const resources = {
  en: {
    common: enCommon,
    errors: enErrors,
    agent: enAgent,
    alerts: enAlerts,
    dialogs: enDialogs,
    v1: enV1,
    backend: enBackend,
    services: enServices,
    planning: enPlanning,
    ledger: enLedger,
    market: enMarket,
    taxonomy: enTaxonomy,
    shell: enShell,
    overview: enOverview,
    holdings: enHoldings,
    intel: enIntel,
    settings: enSettings,
    obligations: enObligations,
    rebalance: enRebalance,
    alertRules: enAlertRules,
    journal: enJournal,
    income: enIncome,
    csvImport: enCsvImport,
    entryDialogs: enEntryDialogs,
    checkin: enCheckin,
    obligationDialogs: enObligationDialogs,
    shareCard: enShareCard,
    shortTerm: enShortTerm,
    v14: enV14
  },
  'zh-CN': {
    common: zhCommon,
    errors: zhErrors,
    agent: zhAgent,
    alerts: zhAlerts,
    dialogs: zhDialogs,
    v1: zhV1,
    backend: zhBackend,
    services: zhServices,
    planning: zhPlanning,
    ledger: zhLedger,
    market: zhMarket,
    taxonomy: zhTaxonomy,
    shell: zhShell,
    overview: zhOverview,
    holdings: zhHoldings,
    intel: zhIntel,
    settings: zhSettings,
    obligations: zhObligations,
    rebalance: zhRebalance,
    alertRules: zhAlertRules,
    journal: zhJournal,
    income: zhIncome,
    csvImport: zhCsvImport,
    entryDialogs: zhEntryDialogs,
    checkin: zhCheckin,
    obligationDialogs: zhObligationDialogs,
    shareCard: zhShareCard,
    shortTerm: zhShortTerm,
    v14: zhV14
  }
}

export function localOptions(locale: AppLocale): InitOptions {
  return {
    resources,
    lng: locale,
    supportedLngs: ['en', 'zh-CN'],
    load: 'currentOnly',
    fallbackLng: 'en',
    ns: Object.keys(resources.en),
    defaultNS: 'common',
    initAsync: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false, skipOnVariables: true }
  }
}

// No network backend or language detector. Pass lng per call so parallel exports cannot race.
let shared: ReturnType<typeof createInstance> | null = null

function getSharedInstance(): ReturnType<typeof createInstance> {
  if (!shared) {
    shared = createInstance()
    void shared.init(localOptions('zh-CN'))
  }
  return shared
}

export function tShared(locale: AppLocale, key: string, params: Record<string, unknown> = {}): string {
  return getSharedInstance().t(key, { lng: locale, replace: params })
}
