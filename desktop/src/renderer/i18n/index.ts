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
  if (!demo) {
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

const seedLabelsCache: Partial<Record<AppLocale, Map<string, string>>> = {}
const messagesCache: Partial<Record<AppLocale, Map<string, string>>> = {}

function getSeedLabels(locale: AppLocale): Map<string, string> {
  const existing = seedLabelsCache[locale]
  if (existing) return existing
  const built = indexLabels(locale, true)
  seedLabelsCache[locale] = built
  return built
}

function getMessageLabels(locale: AppLocale): Map<string, string> {
  const existing = messagesCache[locale]
  if (existing) return existing
  const built = indexLabels(locale, false)
  messagesCache[locale] = built
  return built
}

const BUILTIN_GROUP_MAP = {
  en: new Map<string, string>([
    [(resources['zh-CN'].taxonomy as Record<string, string>).defaultGroup, 'Default Investment Portfolio'],
    [(resources.en.taxonomy as Record<string, string>).defaultGroup, 'Default Investment Portfolio'],
    [(resources['zh-CN'].taxonomy as Record<string, string>).otherAssets, 'Personal Non-Investment'],
    [(resources.en.taxonomy as Record<string, string>).otherAssets, 'Personal Non-Investment']
  ]),
  'zh-CN': new Map<string, string>([
    ['Default Investment Portfolio', (resources['zh-CN'].taxonomy as Record<string, string>).defaultGroup],
    [(resources.en.taxonomy as Record<string, string>).defaultGroup, (resources['zh-CN'].taxonomy as Record<string, string>).defaultGroup],
    ['Personal Non-Investment', (resources['zh-CN'].taxonomy as Record<string, string>).otherAssets],
    [(resources.en.taxonomy as Record<string, string>).otherAssets, (resources['zh-CN'].taxonomy as Record<string, string>).otherAssets]
  ])
}

export function ledgerTextFor(locale: AppLocale, demo: boolean): (text: string) => string {
  const builtinGroups = BUILTIN_GROUP_MAP[locale]
  if (!demo) {
    return (text) => builtinGroups.get(text) ?? text
  }
  const labels = getSeedLabels(locale)
  return (text) => {
    const builtIn = builtinGroups.get(text)
    if (builtIn !== undefined) return builtIn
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
  return useMemo(() => {
    const map = getMessageLabels(locale)
    return (text: string) => map.get(text) ?? seedText(text)
  }, [locale, seedText])
}

/**
 * Localizes built-in default DB portfolio group names (`grp-default-invest`, `grp-default-noninvest`,
 * `grp-family-assets`) dynamically for the active UI locale while preserving user-renamed custom groups.
 */
export function localizeDefaultGroupName(
  group: { id: string; name: string },
  locale: AppLocale = getAppLocale()
): string {
  const trimmed = group.name.trim()
  const zhTax = resources['zh-CN'].taxonomy as Record<string, string>
  const enTax = resources.en.taxonomy as Record<string, string>
  if (group.id === 'grp-default-invest') {
    const zhDefault = zhTax.defaultGroup
    const enDefault = enTax.defaultGroup
    if (!trimmed || trimmed === zhDefault || trimmed === enDefault) {
      return locale === 'en' ? enDefault : zhDefault
    }
  }
  if (group.id === 'grp-default-noninvest' || group.id === 'grp-family-assets') {
    const zhDefault = zhTax.otherAssets
    const enDefault = enTax.otherAssets
    if (!trimmed || trimmed === zhDefault || trimmed === enDefault) {
      return locale === 'en' ? 'Personal Non-Investment' : zhDefault
    }
  }
  return group.name
}

export function useGroupDisplayName(): (group: { id: string; name: string }) => string {
  const { i18n } = useTranslation()
  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'zh-CN'
  return useMemo(() => (group: { id: string; name: string }) => localizeDefaultGroupName(group, locale), [locale])
}
