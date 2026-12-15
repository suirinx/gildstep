import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney as formatLedgerMoney } from '@shared/engine/money'
import { formatMoney as formatAmount, getAppLocale, resources, type AppLocale } from '@shared/i18n'
import { useAppStore } from '../stores/useAppStore'

export { rendererI18n, setRendererLocale } from './instance'

// Preserve the ledger's compact yuan notation in Chinese and explicit signs in both languages.
export const formatMoney: typeof formatLedgerMoney = (minor, currency, options) => {
  const locale = getAppLocale()
  if (options?.showSymbol === false || (locale === 'zh-CN' && currency === 'CNY')) {
    return formatLedgerMoney(minor, currency, options)
  }
  const sign = options?.showSign && minor > 0 ? '+' : ''
  return sign + formatAmount(locale, minor, currency)
}

// Cache resource strings only. Personal names, notes and report text always pass through
// verbatim. An older demo ledger can contain the seed values in the other language.
function indexLabels(locale: AppLocale, demo: boolean) {
  const source = resources[locale === 'en' ? 'zh-CN' : 'en']
  const target = resources[locale]
  const labels = new Map<string, string>()
  function add(from: Record<string, string>, to: Record<string, string>) {
    for (const [key, value] of Object.entries(from)) {
      if (to[key] && !value.includes('{{')) labels.set(value, to[key])
    }
  }
  if (demo) {
    add(source.demo, target.demo)
  } else {
    add(source.taxonomy, target.taxonomy)
    add(source.backend, target.backend)
    add(source.ledger, target.ledger)
    add(source.dialogs, target.dialogs)
    add(source.market, target.market)
    add(source.services, target.services)
    add(source.agent, target.agent)
  }
  return labels
}

const seedLabels = { en: indexLabels('en', true), 'zh-CN': indexLabels('zh-CN', true) }
const messages = { en: indexLabels('en', false), 'zh-CN': indexLabels('zh-CN', false) }

export function ledgerTextFor(locale: AppLocale, demo: boolean): (text: string) => string {
  if (!demo) return (text) => text
  const labels = seedLabels[locale]
  return (text) => {
    const exact = labels.get(text)
    if (exact !== undefined) return exact
    const match = /^(.+?)\s*[（(]([A-Za-z0-9.-]+)[)）]$/.exec(text)
    if (match && labels.has(match[1])) return labels.get(match[1]) + ' (' + match[2] + ')'
    return text
  }
}

export function useLedgerText(): (text: string) => string {
  const demo = useAppStore((s) => s.activeProfile === 'demo')
  const { i18n } = useTranslation()
  const locale = i18n.language === 'en' ? 'en' : 'zh-CN'
  return useMemo(() => ledgerTextFor(locale, demo), [locale, demo])
}

// Cached IPC labels can outlive the language in which they were produced.
export function useSystemText(): (text: string) => string {
  const { i18n } = useTranslation()
  const seedText = useLedgerText()
  const locale = i18n.language === 'en' ? 'en' : 'zh-CN'
  return useMemo(() => (text: string) => messages[locale].get(text) ?? seedText(text), [locale, seedText])
}
