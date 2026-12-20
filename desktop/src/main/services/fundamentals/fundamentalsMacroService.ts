import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import {
  getLatestClosedTradeDate,
  getMarketLocalDateTime,
  isTradingDay
} from '../../../shared/engine/marketCalendar'
import {
  CURRENCIES,
  type CapitalFlowSnapshot,
  type CurrencyCode,
  type FundamentalsSnapshotRecord,
  type FundamentalsValuationBand,
  type MacroRiskIndicatorCode,
  type MacroRiskIndicatorItem,
  type MacroRiskIndicatorsSnapshot,
  type Market,
  type MarketDataQualityStatus,
  type MarketDataQualitySummary
} from '../../../shared/types/domain'
import { canonicalizeSymbol } from '../quotes/adapters'
import type { QuoteSessionClient } from '../quotes/sessionClient'

export const FUNDAMENTALS_MACRO_TTL_MS = 15 * 60 * 1000 // 15 minutes

const VALID_CURRENCY_SET = new Set<string>(CURRENCIES)
const EASTMONEY_REFERER = 'https://quote.eastmoney.com/'
const KEY_MACRO_RISK_CODES: readonly MacroRiskIndicatorCode[] = ['VIX', 'US10Y', 'DXY']
const CAPITAL_FLOW_SUPPORTED_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'CN_A',
  'CN_ETF',
  'HK'
])
const FUNDAMENTALS_SUPPORTED_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'CN_A',
  'CN_ETF',
  'HK',
  'US',
  'JP',
  'KR'
])

export type FundamentalsProviderId = 'eastmoney_push2' | 'tencent_qt' | 'yahoo_v8'

export interface FundamentalsProvenanceFields {
  fallbackChainTried?: string[]
  fallbackUsed?: boolean
  degradedReason?: string | null
}

export type FundamentalsSnapshotWithProvenance = FundamentalsSnapshotRecord &
  FundamentalsProvenanceFields

export interface FundamentalsMacroServiceOptions {
  sessionClient: Pick<QuoteSessionClient, 'fetch'>
  nowProvider?: () => Date
}

export interface GetFundamentalsSnapshotInput {
  symbol: string
  market: Market
  forceRefresh?: boolean
  /** Optional explicit provider priority override (defaults to market-specific chain). */
  providerOrder?: readonly FundamentalsProviderId[]
}

export interface GetMacroRiskIndicatorsInput {
  forceRefresh?: boolean
  /**
   * When true, also fetches/attaches Gold (`GC=F` with EastMoney/domestic fallback)
   * and Crude Oil (`CL=F`) for full 6/6 cross-asset context while keeping the 6 core
   * `MacroRiskIndicatorsSnapshot.items` entries 100% backwards-compatible.
   */
  includeCrossAssetCommodities?: boolean
}

export type CrossAssetCommodityCode = 'GOLD' | 'OIL'

export interface CrossAssetCommodityIndicatorItem {
  code: CrossAssetCommodityCode
  name: string
  symbol: string
  market: Market
  value: number | null
  changePct: number | null
  unit: 'usd_oz' | 'cny_gram' | 'usd_bbl'
  asOfDate: string | null
  source: string | null
  fallbackUsed: boolean
}

export interface CrossAssetCommoditiesSnapshot {
  fetchedAt: string
  offlineFallback: boolean
  gold: CrossAssetCommodityIndicatorItem
  oil: CrossAssetCommodityIndicatorItem
  items: CrossAssetCommodityIndicatorItem[]
}

export type MacroRiskIndicatorsWithCrossAssetSnapshot = MacroRiskIndicatorsSnapshot & {
  crossAssetCommodities?: CrossAssetCommoditiesSnapshot
}

export const CROSS_ASSET_COMMODITY_SYMBOLS = {
  GOLD_PRIMARY: 'GC=F',
  GOLD_INTL_FALLBACK_SECID: '122.XAU',
  GOLD_CN_FALLBACK_SECID: '118.AU9999',
  OIL_PRIMARY: 'CL=F'
} as const

export interface GetCapitalFlowSnapshotInput {
  symbol: string
  market: Market
  forceRefresh?: boolean
}

interface FundamentalsCacheEntry {
  record: FundamentalsSnapshotWithProvenance
  cachedAtMs: number
}

interface CapitalFlowCacheEntry {
  snapshot: CapitalFlowSnapshot
  cachedAtMs: number
}

const CAPITAL_FLOW_CACHE_MAX_ENTRIES = 128
const FUNDAMENTALS_CACHE_MAX_ENTRIES = 128

interface MacroIndicatorRawItem {
  code: MacroRiskIndicatorCode
  symbol: string
  market: Market
  value: number | null
  changePct: number | null
  unit: 'index' | 'pct'
  stressLevel: 'calm' | 'elevated' | 'stress' | 'unavailable'
  asOfDate: string | null
  source: string | null
}

interface MacroCacheEntry {
  fetchedAt: string
  items: MacroIndicatorRawItem[]
  summaryLevel: MacroRiskIndicatorsSnapshot['summaryLevel']
  coverageCount: number
  totalCount: number
  dataQuality: MarketDataQualitySummary
  cachedAtMs: number
}

interface CrossAssetCommodityRawItem {
  code: CrossAssetCommodityCode
  symbol: string
  market: Market
  value: number | null
  changePct: number | null
  unit: 'usd_oz' | 'cny_gram' | 'usd_bbl'
  asOfDate: string | null
  source: string | null
  fallbackUsed: boolean
}

interface CrossAssetCommoditiesCacheEntry {
  fetchedAt: string
  gold: CrossAssetCommodityRawItem
  oil: CrossAssetCommodityRawItem
  cachedAtMs: number
}

interface MacroIndicatorDefinition {
  code: MacroRiskIndicatorCode
  symbol: string
  market: Market
  unit: 'index' | 'pct'
  provider: 'yahoo' | 'eastmoney'
  yahooTicker?: string
  eastmoneySecid?: string
}

const MACRO_INDICATOR_DEFS: readonly MacroIndicatorDefinition[] = [
  {
    code: 'VIX',
    symbol: '^VIX',
    market: 'US',
    unit: 'index',
    provider: 'yahoo',
    yahooTicker: '^VIX'
  },
  {
    code: 'US10Y',
    symbol: '^TNX',
    market: 'US',
    unit: 'pct',
    provider: 'yahoo',
    yahooTicker: '^TNX'
  },
  {
    code: 'DXY',
    symbol: 'DX-Y.NYB',
    market: 'US',
    unit: 'index',
    provider: 'yahoo',
    yahooTicker: 'DX-Y.NYB'
  },
  {
    code: 'CSI500',
    symbol: '000905',
    market: 'CN_A',
    unit: 'index',
    provider: 'eastmoney',
    eastmoneySecid: '1.000905'
  },
  {
    code: 'CHINEXT',
    symbol: '399006',
    market: 'CN_A',
    unit: 'index',
    provider: 'eastmoney',
    eastmoneySecid: '0.399006'
  },
  {
    code: 'STAR50',
    symbol: '000688',
    market: 'CN_A',
    unit: 'index',
    provider: 'eastmoney',
    eastmoneySecid: '1.000688'
  }
]

const MACRO_NAME_MAP: Readonly<Record<MacroRiskIndicatorCode, { en: string; zh: string }>> = {
  VIX: { en: 'CBOE Volatility Index (VIX)', zh: '恐慌指数 VIX' },
  US10Y: { en: 'US 10Y Treasury Yield', zh: '美债10年收益率' },
  DXY: { en: 'US Dollar Index (DXY)', zh: '美元指数 DXY' },
  CSI500: { en: 'CSI 500 Index', zh: '中证500' },
  CHINEXT: { en: 'ChiNext Index', zh: '创业板指' },
  STAR50: { en: 'STAR 50 Index', zh: '科创50' }
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function parseFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === '-') return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    return Object.is(raw, -0) ? 0 : raw
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed === '-' || trimmed === '--') return null
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return null
    return Object.is(parsed, -0) ? 0 : parsed
  }
  return null
}

function parseNonEmptyString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed === '-') return null
  return trimmed
}

function parseCurrencyCode(raw: unknown, fallback: CurrencyCode | null): CurrencyCode | null {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase()
    if (VALID_CURRENCY_SET.has(upper)) {
      return upper as CurrencyCode
    }
  }
  return fallback
}

function defaultCurrencyForMarket(market: Market): CurrencyCode | null {
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
    case 'CN_OTC_FUND':
    case 'GOLD_CN':
      return 'CNY'
    case 'HK':
      return 'HKD'
    case 'US':
    case 'GOLD_INTL':
    case 'CRYPTO':
      return 'USD'
    case 'JP':
      return 'JPY'
    case 'KR':
      return 'KRW'
    default:
      return null
  }
}

function resolveCnExchangePrefix(rawSymbol: string, canonical: string): 'sh' | 'sz' | 'bj' {
  const upper = rawSymbol.trim().toUpperCase()
  if (/^SH[.:]?\d{6}$/.test(upper) || /\.(SH|SS)$/.test(upper)) {
    return 'sh'
  }
  if (/^SZ[.:]?\d{6}$/.test(upper) || /\.SZ$/.test(upper)) {
    return 'sz'
  }
  if (/^BJ[.:]?\d{6}$/.test(upper) || /\.BJ$/.test(upper)) {
    return 'bj'
  }
  if (/^(?:4|8|92)/.test(canonical)) {
    return 'bj'
  }
  return /^[569]/.test(canonical) ? 'sh' : 'sz'
}

function resolveCnSecid(rawSymbol: string, canonical: string): string {
  const exchange = resolveCnExchangePrefix(rawSymbol, canonical)
  return exchange === 'sh' ? `1.${canonical}` : `0.${canonical}`
}

function resolveTencentQuerySymbol(rawSymbol: string, canonical: string, market: Market): string | null {
  if (market === 'CN_A' || market === 'CN_ETF') {
    if (!/^\d{6}$/.test(canonical)) return null
    return `${resolveCnExchangePrefix(rawSymbol, canonical)}${canonical}`
  }
  if (market === 'HK') {
    if (!/^\d{5}$/.test(canonical)) return null
    return `hk${canonical}`
  }
  return null
}

const TENCENT_MARKET_CODE_TO_PREFIX: Readonly<Record<string, 'sh' | 'sz' | 'bj' | 'hk' | 'us'>> = {
  '1': 'sh',
  '51': 'sz',
  '62': 'bj',
  '100': 'hk',
  '200': 'us'
}

function resolveDefaultFundamentalsProviderChain(market: Market): readonly FundamentalsProviderId[] {
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
    case 'HK':
      return ['eastmoney_push2', 'tencent_qt', 'yahoo_v8']
    case 'US':
      return ['yahoo_v8', 'eastmoney_push2']
    case 'JP':
    case 'KR':
      return ['yahoo_v8']
    default:
      return ['yahoo_v8']
  }
}

function getMissingCoreValuationFields(metrics: {
  peTtm: number | null
  pbRatio: number | null
  totalMarketCap: number | null
}): string[] {
  const missing: string[] = []
  if (metrics.peTtm === null) missing.push('peTtm')
  if (metrics.pbRatio === null) missing.push('pbRatio')
  if (metrics.totalMarketCap === null) missing.push('totalMarketCap')
  return missing
}

function cloneFundamentalsRecord(
  record: FundamentalsSnapshotWithProvenance
): FundamentalsSnapshotWithProvenance {
  return {
    ...record,
    fallbackChainTried: record.fallbackChainTried ? [...record.fallbackChainTried] : undefined,
    dataQuality: record.dataQuality
      ? { ...record.dataQuality, warnings: [...record.dataQuality.warnings] }
      : undefined
  }
}

function mergeFundamentalsSupplement(
  primary: FundamentalsSnapshotRecord,
  supplement: FundamentalsSnapshotRecord
): { merged: FundamentalsSnapshotRecord; filledFields: string[] } {
  const filledFields: string[] = []

  const name = primary.name ?? supplement.name
  const currency = primary.currency ?? supplement.currency

  let peTtm = primary.peTtm
  if (peTtm === null && supplement.peTtm !== null) {
    peTtm = supplement.peTtm
    filledFields.push('peTtm')
  }

  let peDynamic = primary.peDynamic ?? null
  if (peDynamic === null && (supplement.peDynamic ?? null) !== null) {
    peDynamic = supplement.peDynamic ?? null
    filledFields.push('peDynamic')
  }

  let peStatic = primary.peStatic ?? null
  if (peStatic === null && (supplement.peStatic ?? null) !== null) {
    peStatic = supplement.peStatic ?? null
    filledFields.push('peStatic')
  }

  let pbRatio = primary.pbRatio
  if (pbRatio === null && supplement.pbRatio !== null) {
    pbRatio = supplement.pbRatio
    filledFields.push('pbRatio')
  }

  let dividendYieldPct = primary.dividendYieldPct
  if (dividendYieldPct === null && supplement.dividendYieldPct !== null) {
    dividendYieldPct = supplement.dividendYieldPct
    filledFields.push('dividendYieldPct')
  }

  let roePct = primary.roePct
  if (roePct === null && supplement.roePct !== null) {
    roePct = supplement.roePct
    filledFields.push('roePct')
  }

  let totalMarketCap = primary.totalMarketCap
  if (totalMarketCap === null && supplement.totalMarketCap !== null) {
    totalMarketCap = supplement.totalMarketCap
    filledFields.push('totalMarketCap')
  }

  let floatMarketCap = primary.floatMarketCap
  if (floatMarketCap === null && supplement.floatMarketCap !== null) {
    floatMarketCap = supplement.floatMarketCap
    filledFields.push('floatMarketCap')
  }

  if (filledFields.length === 0) {
    return { merged: primary, filledFields }
  }

  const existingSources = (primary.source ?? '').split('+').filter((s) => s.length > 0)
  if (supplement.source && !existingSources.includes(supplement.source)) {
    existingSources.push(supplement.source)
  }
  const combinedSource = existingSources.length > 0 ? existingSources.join('+') : primary.source

  const coveragePct = computeFundamentalsCoveragePct({
    peTtm,
    pbRatio,
    dividendYieldPct,
    roePct,
    totalMarketCap,
    floatMarketCap
  })

  const warnings = [...(primary.dataQuality?.warnings ?? [])]
  if (supplement.source) {
    warnings.push(
      `Supplemented missing fields (${filledFields.join(', ')}) from ${supplement.source}`
    )
  }

  const merged: FundamentalsSnapshotRecord = {
    ...primary,
    name,
    currency,
    peTtm,
    peDynamic,
    peStatic,
    pbRatio,
    dividendYieldPct,
    roePct,
    totalMarketCap,
    floatMarketCap,
    valuationBand: classifyValuationBand(peTtm, pbRatio),
    source: combinedSource,
    dataQuality: primary.dataQuality
      ? {
          ...primary.dataQuality,
          source: combinedSource,
          coveragePct,
          warnings
        }
      : undefined
  }

  return { merged, filledFields }
}

function resolveEastMoneySecids(rawSymbol: string, canonical: string, market: Market): string[] {
  if (market === 'CN_A' || market === 'CN_ETF') {
    if (!/^\d{6}$/.test(canonical)) return []
    return [resolveCnSecid(rawSymbol, canonical)]
  }
  if (market === 'HK') {
    if (!/^\d{5}$/.test(canonical)) return []
    return [`116.${canonical}`]
  }
  if (market === 'US') {
    if (canonical.length === 0 || canonical.startsWith('^')) return []
    return [`105.${canonical}`, `106.${canonical}`, `107.${canonical}`]
  }
  return []
}

function resolveYahooTicker(rawSymbol: string, canonical: string, market: Market): string | null {
  if (canonical.length === 0) return null
  switch (market) {
    case 'CN_A':
    case 'CN_ETF': {
      if (!/^\d{6}$/.test(canonical)) return null
      const secid = resolveCnSecid(rawSymbol, canonical)
      return secid.startsWith('1.') ? `${canonical}.SS` : `${canonical}.SZ`
    }
    case 'HK': {
      if (!/^\d{1,5}$/.test(canonical)) return null
      return `${canonical.replace(/^0+/, '').padStart(4, '0')}.HK`
    }
    case 'US':
      return canonical.replace(/\./g, '-')
    case 'JP':
      return canonical.startsWith('^')
        ? canonical
        : canonical.endsWith('.T')
          ? canonical
          : `${canonical}.T`
    case 'KR':
      return canonical.startsWith('^')
        ? canonical
        : /\.(KS|KQ)$/i.test(canonical)
          ? canonical
          : `${canonical}.KS`
    default:
      return null
  }
}

function epochSecondsToIsoDate(raw: unknown, tzOffsetHours: number, fallbackIso: string): string {
  const secs = parseFiniteNumber(raw)
  if (secs !== null && secs > 1_000_000_000) {
    return new Date((secs + tzOffsetHours * 3600) * 1000).toISOString().slice(0, 10)
  }
  return fallbackIso.slice(0, 10)
}

function classifyMacroStress(
  code: MacroRiskIndicatorCode,
  value: number | null,
  changePct: number | null
): MacroRiskIndicatorItem['stressLevel'] {
  if (value === null || !Number.isFinite(value)) return 'unavailable'
  switch (code) {
    case 'VIX':
      if (value < 18) return 'calm'
      if (value < 28) return 'elevated'
      return 'stress'
    case 'US10Y':
      if (value < 4.0) return 'calm'
      if (value < 4.75) return 'elevated'
      return 'stress'
    case 'DXY':
      if (value < 103) return 'calm'
      if (value < 107) return 'elevated'
      return 'stress'
    case 'CSI500':
    case 'CHINEXT':
    case 'STAR50':
      if (changePct !== null && changePct <= -2.0) return 'stress'
      if (changePct !== null && changePct <= -0.8) return 'elevated'
      return 'calm'
  }
}

function hasAnyFundamentalMetric(metrics: {
  peTtm: number | null
  peDynamic?: number | null
  pbRatio: number | null
  dividendYieldPct: number | null
  roePct: number | null
  totalMarketCap: number | null
  floatMarketCap: number | null
}): boolean {
  return (
    metrics.peTtm !== null ||
    (metrics.peDynamic !== undefined && metrics.peDynamic !== null) ||
    metrics.pbRatio !== null ||
    metrics.dividendYieldPct !== null ||
    metrics.roePct !== null ||
    metrics.totalMarketCap !== null ||
    metrics.floatMarketCap !== null
  )
}

function computeFundamentalsCoveragePct(metrics: {
  peTtm: number | null
  pbRatio: number | null
  dividendYieldPct: number | null
  roePct: number | null
  totalMarketCap: number | null
  floatMarketCap: number | null
}): number {
  let present = 0
  if (metrics.peTtm !== null) present += 1
  if (metrics.pbRatio !== null) present += 1
  if (metrics.dividendYieldPct !== null) present += 1
  if (metrics.roePct !== null) present += 1
  if (metrics.totalMarketCap !== null) present += 1
  if (metrics.floatMarketCap !== null) present += 1
  return Math.round((present / 6) * 100)
}

function computeMacroSummaryLevel(
  items: readonly Pick<MacroRiskIndicatorItem, 'code' | 'value' | 'stressLevel'>[]
): MacroRiskIndicatorsSnapshot['summaryLevel'] {
  if (items.some((i) => i.stressLevel === 'stress')) return 'stress'
  if (items.some((i) => i.stressLevel === 'elevated')) return 'elevated'
  const presentCount = items.filter((i) => i.value !== null).length
  if (presentCount === 0) return 'unavailable'
  // P1-19: Never emit `calm` when coverage < 4 or key global risk indicators (VIX/US10Y/DXY) are missing
  const hasMissingKeyRisk = KEY_MACRO_RISK_CODES.some(
    (code) => items.find((i) => i.code === code)?.value === null
  )
  if (presentCount < 4 || hasMissingKeyRisk) {
    return 'unavailable'
  }
  return 'calm'
}

function buildMacroDataQuality(params: {
  items: readonly MacroIndicatorRawItem[]
  fetchedAt: string
  lastSuccessAt: string | null
  isOfflineFallback: boolean
}): MarketDataQualitySummary {
  const { items, fetchedAt, lastSuccessAt, isOfflineFallback } = params
  const totalCount = items.length
  const presentItems = items.filter((item) => item.value !== null)
  const coverageCount = presentItems.length
  const missingCodes = items.filter((item) => item.value === null).map((item) => item.code)
  const missingKeyCodes = KEY_MACRO_RISK_CODES.filter((code) => missingCodes.includes(code))

  const sources = Array.from(
    new Set(presentItems.map((i) => i.source).filter((s): s is string => Boolean(s)))
  )
  let latestAsOfDate: string | null = null
  for (const item of presentItems) {
    if (item.asOfDate && (latestAsOfDate === null || item.asOfDate > latestAsOfDate)) {
      latestAsOfDate = item.asOfDate
    }
  }

  const warnings: string[] = []
  let status: MarketDataQualityStatus
  let failureReason: string | null = null

  if (coverageCount === 0) {
    status = 'unavailable'
    failureReason = 'All 6 macro risk indicators failed to load'
    warnings.push(failureReason)
  } else if (isOfflineFallback) {
    status = 'stale'
    failureReason = 'Live macro indicator refresh offline'
    warnings.push('Live macro indicator refresh offline; serving cached snapshot')
  } else if (coverageCount < totalCount) {
    status = 'partial'
    warnings.push(
      `Partial macro indicator coverage (${coverageCount}/${totalCount}); missing: ${missingCodes.join(', ')}`
    )
    if (missingKeyCodes.length > 0) {
      warnings.push(
        `Key global risk indicators missing (${missingKeyCodes.join(', ')}); calm summary withheld`
      )
    }
  } else {
    status = 'fresh'
  }

  return {
    source: sources.length > 0 ? sources.join(',') : null,
    identityKey: 'MACRO:GLOBAL:index:RISK_BASKET',
    asOfDate: latestAsOfDate,
    fetchedAt,
    lastSuccessAt: coverageCount > 0 ? lastSuccessAt : null,
    status,
    coveragePct: totalCount > 0 ? Math.round((coverageCount / totalCount) * 100) : 0,
    warnings,
    failureReason
  }
}

function localizeMacroItems(
  items: readonly MacroIndicatorRawItem[],
  locale: AppLocale
): MacroRiskIndicatorItem[] {
  const isEn = locale === 'en'
  return items.map((item) => ({
    code: item.code,
    name: isEn ? MACRO_NAME_MAP[item.code].en : MACRO_NAME_MAP[item.code].zh,
    symbol: item.symbol,
    market: item.market,
    value: item.value,
    changePct: item.changePct,
    unit: item.unit,
    stressLevel: item.stressLevel,
    asOfDate: item.asOfDate,
    source: item.source
  }))
}

function localizeCommodityItem(
  item: CrossAssetCommodityRawItem,
  locale: AppLocale
): CrossAssetCommodityIndicatorItem {
  const isEn = locale === 'en'
  let name: string
  if (item.code === 'GOLD') {
    if (item.market === 'GOLD_CN') {
      name = isEn ? 'Shanghai Gold (AU9999)' : '上海黄金 (AU9999)'
    } else if (item.symbol === 'XAU') {
      name = isEn ? 'Spot Gold (XAU)' : '国际现货黄金 (XAU)'
    } else {
      name = isEn ? 'COMEX Gold (GC=F)' : '国际黄金 (GC=F)'
    }
  } else {
    name = isEn ? 'WTI Crude Oil (CL=F)' : 'WTI 原油 (CL=F)'
  }
  return {
    code: item.code,
    name,
    symbol: item.symbol,
    market: item.market,
    value: item.value,
    changePct: item.changePct,
    unit: item.unit,
    asOfDate: item.asOfDate,
    source: item.source,
    fallbackUsed: item.fallbackUsed
  }
}

function buildLocalizedCommoditiesSnapshot(
  entry: Pick<CrossAssetCommoditiesCacheEntry, 'fetchedAt' | 'gold' | 'oil'>,
  locale: AppLocale,
  offlineFallback: boolean
): CrossAssetCommoditiesSnapshot {
  const gold = localizeCommodityItem(entry.gold, locale)
  const oil = localizeCommodityItem(entry.oil, locale)
  return {
    fetchedAt: entry.fetchedAt,
    offlineFallback,
    gold,
    oil,
    items: [gold, oil]
  }
}

function epochSecondsToOffsetDateKey(epochSeconds: number, gmtOffsetSec: number): string {
  return new Date((epochSeconds + gmtOffsetSec) * 1000).toISOString().slice(0, 10)
}

function resolveYahooPriorSessionClose(params: {
  pairedBars: ReadonlyArray<{ timestamp: number | null; close: number }>
  regularMarketPreviousClose: number | null
  previousClose: number | null
  regularMarketTime: number | null
  gmtOffsetSec: number
}): number | null {
  if (params.regularMarketPreviousClose !== null && params.regularMarketPreviousClose > 0) {
    return params.regularMarketPreviousClose
  }

  const { pairedBars, regularMarketTime, gmtOffsetSec } = params
  if (pairedBars.length > 0) {
    const barsWithTimestamps = pairedBars.filter((bar) => bar.timestamp !== null)
    if (barsWithTimestamps.length > 0) {
      const latestBarTs = barsWithTimestamps[barsWithTimestamps.length - 1].timestamp!
      let latestSessionDate = epochSecondsToOffsetDateKey(latestBarTs, gmtOffsetSec)
      if (regularMarketTime !== null && regularMarketTime > 1_000_000_000) {
        const marketDate = epochSecondsToOffsetDateKey(regularMarketTime, gmtOffsetSec)
        if (marketDate > latestSessionDate) {
          latestSessionDate = marketDate
        }
      }
      for (let i = pairedBars.length - 1; i >= 0; i -= 1) {
        const bar = pairedBars[i]
        if (bar.timestamp === null) continue
        const barDate = epochSecondsToOffsetDateKey(bar.timestamp, gmtOffsetSec)
        if (barDate < latestSessionDate) {
          return bar.close
        }
      }
    } else if (pairedBars.length >= 2) {
      return pairedBars[pairedBars.length - 2].close
    }
  }

  if (params.previousClose !== null && params.previousClose > 0) {
    return params.previousClose
  }

  // Strictly refuse to fall back to multi-day `chartPreviousClose` on a 5d chart!
  return null
}

/**
 * Deterministic valuation band classifier based on PE-TTM and PB multiples.
 */
export function classifyValuationBand(
  peTtm: number | null,
  pbRatio: number | null
): FundamentalsValuationBand {
  const pe = typeof peTtm === 'number' && Number.isFinite(peTtm) ? peTtm : null
  const pb = typeof pbRatio === 'number' && Number.isFinite(pbRatio) ? pbRatio : null

  if (pe !== null && pe < 0) {
    return 'negative_earnings'
  }
  if (pe === null && pb === null) {
    return 'unavailable'
  }
  const peOver35 = pe !== null && pe > 35
  if (
    !peOver35 &&
    ((pe !== null && pe > 0 && pe <= 15) || (pb !== null && pb > 0 && pb <= 1.5))
  ) {
    return 'undervalued'
  }
  if ((pe !== null && pe >= 35) || (pb !== null && pb >= 5)) {
    return 'elevated'
  }
  return 'fair'
}

/**
 * Main-process service for fundamentals valuation snapshots and global/CN macro
 * risk factor telemetry (VIX, US10Y, DXY, CSI500, ChiNext, STAR50).
 * Strictly routes ALL outbound HTTPS requests through the allowlisted `QuoteSessionClient`
 * (`push2.eastmoney.com`, `qt.gtimg.cn`, `query1.finance.yahoo.com`) with 15-minute TTL
 * caching, multi-source redundancy fallback/enrichment, and graceful non-throwing degradation.
 */
export class FundamentalsMacroService {
  private readonly sessionClient: Pick<QuoteSessionClient, 'fetch'>
  private readonly nowProvider: () => Date
  private readonly fundamentalsCache = new Map<string, FundamentalsCacheEntry>()
  private readonly capitalFlowCache = new Map<string, CapitalFlowCacheEntry>()
  private macroCache: MacroCacheEntry | null = null
  private commoditiesCache: CrossAssetCommoditiesCacheEntry | null = null

  constructor(options: FundamentalsMacroServiceOptions) {
    this.sessionClient = options.sessionClient
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public getCachedFundamentals(
    symbol: string,
    market: Market
  ): FundamentalsSnapshotWithProvenance | null {
    const canonical = canonicalizeSymbol(symbol, market)
    const entry = this.fundamentalsCache.get(`${market}:${canonical}`)
    if (!entry) return null
    // P1-18: Enforce 15-minute TTL inside getCachedFundamentals() so expired snapshots are never served as fresh
    if (this.nowProvider().getTime() - entry.cachedAtMs >= FUNDAMENTALS_MACRO_TTL_MS) {
      return null
    }
    return cloneFundamentalsRecord(entry.record)
  }

  public getCachedCapitalFlow(symbol: string, market: Market): CapitalFlowSnapshot | null {
    const canonical = canonicalizeSymbol(symbol, market)
    const entry = this.capitalFlowCache.get(`${market}:${canonical}`)
    if (!entry) return null
    if (this.nowProvider().getTime() - entry.cachedAtMs >= FUNDAMENTALS_MACRO_TTL_MS) {
      return null
    }
    return { ...entry.snapshot }
  }

  private setFundamentalsCache(
    cacheKey: string,
    record: FundamentalsSnapshotRecord,
    nowMs: number
  ): void {
    this.fundamentalsCache.delete(cacheKey)
    this.fundamentalsCache.set(cacheKey, { record, cachedAtMs: nowMs })
    if (this.fundamentalsCache.size <= FUNDAMENTALS_CACHE_MAX_ENTRIES) return
    for (const [key, entry] of this.fundamentalsCache.entries()) {
      if (nowMs - entry.cachedAtMs >= FUNDAMENTALS_MACRO_TTL_MS) {
        this.fundamentalsCache.delete(key)
      }
    }
    while (this.fundamentalsCache.size > FUNDAMENTALS_CACHE_MAX_ENTRIES) {
      const oldestKey = this.fundamentalsCache.keys().next().value
      if (oldestKey === undefined) break
      this.fundamentalsCache.delete(oldestKey)
    }
  }

  private setCapitalFlowCache(
    cacheKey: string,
    snapshot: CapitalFlowSnapshot,
    nowMs: number
  ): void {
    this.capitalFlowCache.delete(cacheKey)
    this.capitalFlowCache.set(cacheKey, { snapshot, cachedAtMs: nowMs })
    if (this.capitalFlowCache.size <= CAPITAL_FLOW_CACHE_MAX_ENTRIES) return
    for (const [key, entry] of this.capitalFlowCache.entries()) {
      if (nowMs - entry.cachedAtMs >= FUNDAMENTALS_MACRO_TTL_MS) {
        this.capitalFlowCache.delete(key)
      }
    }
    while (this.capitalFlowCache.size > CAPITAL_FLOW_CACHE_MAX_ENTRIES) {
      const oldestKey = this.capitalFlowCache.keys().next().value
      if (oldestKey === undefined) break
      this.capitalFlowCache.delete(oldestKey)
    }
  }

  public getCachedMacroRiskIndicators(
    locale: AppLocale = getAppLocale(),
    options?: { allowStale?: boolean; includeCrossAssetCommodities?: boolean }
  ): MacroRiskIndicatorsWithCrossAssetSnapshot | null {
    const cached = this.macroCache
    if (!cached) return null
    const now = this.nowProvider()
    const isFresh = now.getTime() - cached.cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    if (!isFresh && options?.allowStale !== true) {
      return null
    }
    const fetchedAt = now.toISOString()
    const dataQuality = isFresh
      ? {
          ...cached.dataQuality,
          warnings: [...cached.dataQuality.warnings]
        }
      : buildMacroDataQuality({
          items: cached.items,
          fetchedAt,
          lastSuccessAt: cached.fetchedAt,
          isOfflineFallback: true
        })
    const base: MacroRiskIndicatorsWithCrossAssetSnapshot = {
      fetchedAt: cached.fetchedAt,
      offlineFallback: !isFresh,
      items: localizeMacroItems(cached.items, locale),
      summaryLevel: cached.summaryLevel,
      coverageCount: cached.coverageCount,
      totalCount: cached.totalCount,
      dataQuality
    }
    if (options?.includeCrossAssetCommodities) {
      const commodities = this.getCachedCrossAssetCommodities(locale, {
        allowStale: options.allowStale
      })
      if (commodities) {
        base.crossAssetCommodities = commodities
      }
    }
    return base
  }

  public getCachedCrossAssetCommodities(
    locale: AppLocale = getAppLocale(),
    options?: { allowStale?: boolean }
  ): CrossAssetCommoditiesSnapshot | null {
    const cached = this.commoditiesCache
    if (!cached) return null
    const now = this.nowProvider()
    const isFresh = now.getTime() - cached.cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    if (!isFresh && options?.allowStale !== true) {
      return null
    }
    return buildLocalizedCommoditiesSnapshot(cached, locale, !isFresh)
  }

  public async getCrossAssetCommodities(
    input?: { forceRefresh?: boolean },
    locale: AppLocale = getAppLocale()
  ): Promise<CrossAssetCommoditiesSnapshot> {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const fetchedAt = now.toISOString()

    if (
      !input?.forceRefresh &&
      this.commoditiesCache &&
      nowMs - this.commoditiesCache.cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    ) {
      return buildLocalizedCommoditiesSnapshot(this.commoditiesCache, locale, false)
    }

    const [goldOutcome, oilOutcome] = await Promise.allSettled([
      this.fetchCrossAssetGold(fetchedAt),
      this.fetchCrossAssetOil(fetchedAt)
    ])

    const gold: CrossAssetCommodityRawItem =
      goldOutcome.status === 'fulfilled' && goldOutcome.value !== null
        ? goldOutcome.value
        : {
            code: 'GOLD',
            symbol: CROSS_ASSET_COMMODITY_SYMBOLS.GOLD_PRIMARY,
            market: 'GOLD_INTL',
            value: null,
            changePct: null,
            unit: 'usd_oz',
            asOfDate: null,
            source: null,
            fallbackUsed: false
          }

    const oil: CrossAssetCommodityRawItem =
      oilOutcome.status === 'fulfilled' && oilOutcome.value !== null
        ? oilOutcome.value
        : {
            code: 'OIL',
            symbol: CROSS_ASSET_COMMODITY_SYMBOLS.OIL_PRIMARY,
            market: 'US',
            value: null,
            changePct: null,
            unit: 'usd_bbl',
            asOfDate: null,
            source: null,
            fallbackUsed: false
          }

    const hasAnyLive = gold.value !== null || oil.value !== null
    if (!hasAnyLive) {
      if (this.commoditiesCache) {
        return buildLocalizedCommoditiesSnapshot(this.commoditiesCache, locale, true)
      }
      return buildLocalizedCommoditiesSnapshot({ fetchedAt, gold, oil }, locale, true)
    }

    this.commoditiesCache = {
      fetchedAt,
      gold,
      oil,
      cachedAtMs: nowMs
    }
    return buildLocalizedCommoditiesSnapshot(this.commoditiesCache, locale, false)
  }

  public async getFundamentalsSnapshot(
    input: GetFundamentalsSnapshotInput
  ): Promise<FundamentalsSnapshotWithProvenance> {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const fetchedAt = now.toISOString()
    const canonical = canonicalizeSymbol(input.symbol, input.market)
    const identity = normalizeInstrumentIdentity({ symbol: input.symbol, market: input.market })
    const cacheKey = `${input.market}:${canonical}`

    if (!FUNDAMENTALS_SUPPORTED_MARKETS.has(input.market)) {
      return {
        symbol: canonical,
        market: input.market,
        name: null,
        currency: defaultCurrencyForMarket(input.market),
        peTtm: null,
        peDynamic: null,
        peStatic: null,
        pbRatio: null,
        dividendYieldPct: null,
        roePct: null,
        totalMarketCap: null,
        floatMarketCap: null,
        valuationBand: 'unavailable',
        source: null,
        offlineFallback: false,
        fetchedAt,
        fallbackChainTried: [],
        fallbackUsed: false,
        degradedReason: null,
        dataQuality: {
          source: null,
          identityKey: identity.identityKey,
          asOfDate: null,
          fetchedAt,
          lastSuccessAt: null,
          status: 'unavailable',
          coveragePct: 0,
          warnings: [],
          failureReason: null
        }
      }
    }

    const cached = this.fundamentalsCache.get(cacheKey)

    if (
      !input.forceRefresh &&
      cached &&
      nowMs - cached.cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    ) {
      return cloneFundamentalsRecord(cached.record)
    }

    const providerChain =
      input.providerOrder && input.providerOrder.length > 0
        ? input.providerOrder
        : resolveDefaultFundamentalsProviderChain(input.market)

    const fallbackChainTried: string[] = []
    let activeRecord: FundamentalsSnapshotRecord | null = null
    let primaryProviderId: FundamentalsProviderId | null = null
    let primaryFailed = false
    let fallbackUsed = false
    const supplementSources: string[] = []
    const primaryMissingAtStart: string[] = []

    for (let idx = 0; idx < providerChain.length; idx += 1) {
      const providerId = providerChain[idx]
      if (!this.isProviderApplicable(providerId, input.symbol, canonical, input.market)) {
        continue
      }
      if (primaryProviderId === null) {
        primaryProviderId = providerId
      }

      fallbackChainTried.push(providerId)
      const candidate = await this.fetchFundamentalsFromProvider(
        providerId,
        input.symbol,
        canonical,
        input.market,
        identity.identityKey,
        fetchedAt
      )

      if (!activeRecord) {
        if (candidate) {
          activeRecord = candidate
          if (providerId !== primaryProviderId) {
            fallbackUsed = true
          }
          const missingCore = getMissingCoreValuationFields(activeRecord)
          if (missingCore.length === 0) {
            break
          }
          primaryMissingAtStart.push(...missingCore)
        } else if (providerId === primaryProviderId) {
          primaryFailed = true
        }
      } else if (candidate) {
        const { merged, filledFields } = mergeFundamentalsSupplement(activeRecord, candidate)
        activeRecord = merged
        if (filledFields.length > 0) {
          fallbackUsed = true
          supplementSources.push(`${providerId}(${filledFields.join(',')})`)
        }
        if (getMissingCoreValuationFields(activeRecord).length === 0) {
          break
        }
      }
    }

    if (activeRecord) {
      let degradedReason: string | null = null
      if (primaryFailed && primaryProviderId) {
        degradedReason = `Primary ${primaryProviderId} unavailable; served via fallback ${activeRecord.source ?? 'secondary'}`
      } else if (supplementSources.length > 0 && primaryProviderId) {
        degradedReason = `Primary ${primaryProviderId} incomplete (${primaryMissingAtStart.join(', ')}); supplemented via ${supplementSources.join(', ')}`
      } else if (primaryMissingAtStart.length > 0 && primaryProviderId) {
        const stillMissing = getMissingCoreValuationFields(activeRecord)
        if (stillMissing.length > 0) {
          degradedReason = `Incomplete valuation fields from ${primaryProviderId} (missing ${stillMissing.join(', ')})`
        }
      }

      const liveWithProvenance: FundamentalsSnapshotWithProvenance = {
        ...activeRecord,
        fallbackChainTried,
        fallbackUsed,
        degradedReason
      }
      this.setFundamentalsCache(cacheKey, liveWithProvenance, nowMs)
      return cloneFundamentalsRecord(liveWithProvenance)
    }

    if (cached) {
      const priorWarnings = cached.record.dataQuality?.warnings ?? []
      return {
        ...cached.record,
        offlineFallback: true,
        fallbackChainTried,
        fallbackUsed: cached.record.fallbackUsed ?? false,
        degradedReason: 'Live fundamentals refresh unavailable; serving cached snapshot',
        dataQuality: {
          source: cached.record.source,
          identityKey: cached.record.dataQuality?.identityKey ?? identity.identityKey,
          asOfDate: cached.record.dataQuality?.asOfDate ?? cached.record.fetchedAt.slice(0, 10),
          fetchedAt,
          lastSuccessAt: cached.record.fetchedAt,
          status: 'stale',
          coveragePct:
            cached.record.dataQuality?.coveragePct ??
            computeFundamentalsCoveragePct(cached.record),
          warnings: [
            ...priorWarnings,
            'Live fundamentals refresh unavailable; serving cached snapshot'
          ],
          failureReason: 'Live fundamentals refresh unavailable'
        }
      }
    }

    return {
      symbol: canonical,
      market: input.market,
      name: null,
      currency: null,
      peTtm: null,
      peDynamic: null,
      peStatic: null,
      pbRatio: null,
      dividendYieldPct: null,
      roePct: null,
      totalMarketCap: null,
      floatMarketCap: null,
      valuationBand: 'unavailable',
      source: null,
      offlineFallback: true,
      fetchedAt,
      fallbackChainTried,
      fallbackUsed: false,
      degradedReason: 'No valid fundamental metrics returned by upstream providers',
      dataQuality: {
        source: null,
        identityKey: identity.identityKey,
        asOfDate: null,
        fetchedAt,
        lastSuccessAt: null,
        status: 'unavailable',
        coveragePct: 0,
        warnings: ['No valid fundamental metrics returned by upstream providers'],
        failureReason: 'No valid fundamental metrics returned by upstream providers'
      }
    }
  }

  private isProviderApplicable(
    providerId: FundamentalsProviderId,
    rawSymbol: string,
    canonical: string,
    market: Market
  ): boolean {
    switch (providerId) {
      case 'eastmoney_push2':
        return resolveEastMoneySecids(rawSymbol, canonical, market).length > 0
      case 'tencent_qt':
        return resolveTencentQuerySymbol(rawSymbol, canonical, market) !== null
      case 'yahoo_v8':
        return resolveYahooTicker(rawSymbol, canonical, market) !== null
    }
  }

  private async fetchFundamentalsFromProvider(
    providerId: FundamentalsProviderId,
    rawSymbol: string,
    canonical: string,
    market: Market,
    identityKey: string,
    fetchedAt: string
  ): Promise<FundamentalsSnapshotRecord | null> {
    switch (providerId) {
      case 'eastmoney_push2':
        return this.fetchFundamentalsFromEastMoney(
          rawSymbol,
          canonical,
          market,
          identityKey,
          fetchedAt
        )
      case 'tencent_qt':
        return this.fetchFundamentalsFromTencent(
          rawSymbol,
          canonical,
          market,
          identityKey,
          fetchedAt
        )
      case 'yahoo_v8':
        return this.fetchFundamentalsFromYahoo(
          rawSymbol,
          canonical,
          market,
          identityKey,
          fetchedAt
        )
    }
  }

  public async getCapitalFlowSnapshot(
    input: GetCapitalFlowSnapshotInput
  ): Promise<CapitalFlowSnapshot> {
    const now = this.nowProvider()
    const nowMs = now.getTime()
    const fetchedAt = now.toISOString()
    const canonical = canonicalizeSymbol(input.symbol, input.market)

    if (!CAPITAL_FLOW_SUPPORTED_MARKETS.has(input.market)) {
      return {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'unsupported',
        reason: `Main-force capital flow telemetry is unsupported for market ${input.market} (available for CN_A, CN_ETF, and HK only)`,
        source: null,
        fetchedAt
      }
    }

    const cacheKey = `${input.market}:${canonical}`
    const cached = this.capitalFlowCache.get(cacheKey)
    if (
      !input.forceRefresh &&
      cached &&
      nowMs - cached.cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    ) {
      return { ...cached.snapshot }
    }

    const secids = resolveEastMoneySecids(input.symbol, canonical, input.market)
    if (secids.length === 0) {
      return {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'fetch_failed',
        reason: `Cannot derive EastMoney secid for ${input.market}:${canonical}`,
        source: 'eastmoney_push2',
        fetchedAt
      }
    }

    const secid = secids[0]
    const url =
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}` +
      '&fields=f57,f58,f62,f66,f72,f184'

    let res
    try {
      res = await this.sessionClient.fetch(url, {
        headers: { Referer: EASTMONEY_REFERER }
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Capital flow fetch failed'
      return {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'fetch_failed',
        reason,
        source: 'eastmoney_push2',
        fetchedAt
      }
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'fetch_failed',
        reason: `Upstream returned HTTP ${res.status}`,
        source: 'eastmoney_push2',
        fetchedAt
      }
    }

    let body: { rc?: number; data?: Record<string, unknown> | null }
    try {
      body = res.json<{ rc?: number; data?: Record<string, unknown> | null }>()
    } catch {
      return {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'fetch_failed',
        reason: 'Invalid JSON response from EastMoney capital flow endpoint',
        source: 'eastmoney_push2',
        fetchedAt
      }
    }

    if (typeof body?.rc === 'number' && body.rc !== 0 && !body?.data) {
      return {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'fetch_failed',
        reason: `EastMoney capital flow returned error code rc=${body.rc}`,
        source: 'eastmoney_push2',
        fetchedAt
      }
    }

    const data = body?.data
    if (!data || typeof data !== 'object') {
      const emptySnapshot: CapitalFlowSnapshot = {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'empty',
        reason: 'No capital flow metrics available for this instrument',
        source: 'eastmoney_push2',
        fetchedAt
      }
      this.setCapitalFlowCache(cacheKey, emptySnapshot, nowMs)
      return { ...emptySnapshot }
    }

    const rawF62 = parseFiniteNumber(data.f62)
    const rawF66 = parseFiniteNumber(data.f66)
    const rawF72 = parseFiniteNumber(data.f72)
    const rawF184 = parseFiniteNumber(data.f184)

    const mainNetInflow = rawF62 !== null ? roundTo(rawF62, 2) : null
    const superLargeNetInflow = rawF66 !== null ? roundTo(rawF66, 2) : null
    const largeNetInflow = rawF72 !== null ? roundTo(rawF72, 2) : null
    const mainNetInflowPct =
      rawF184 === null
        ? null
        : Number.isInteger(rawF184)
          ? roundTo(rawF184 / 100, 2)
          : roundTo(rawF184, 2)

    if (
      mainNetInflow === null &&
      superLargeNetInflow === null &&
      largeNetInflow === null &&
      mainNetInflowPct === null
    ) {
      const emptySnapshot: CapitalFlowSnapshot = {
        symbol: canonical,
        market: input.market,
        asOfDate: null,
        mainNetInflow: null,
        superLargeNetInflow: null,
        largeNetInflow: null,
        mainNetInflowPct: null,
        status: 'empty',
        reason: 'No capital flow metrics available for this instrument',
        source: 'eastmoney_push2',
        fetchedAt
      }
      this.setCapitalFlowCache(cacheKey, emptySnapshot, nowMs)
      return { ...emptySnapshot }
    }

    const local = getMarketLocalDateTime(input.market, now)
    const asOfDate = isTradingDay(input.market, local.isoDate)
      ? local.isoDate
      : getLatestClosedTradeDate(input.market, now)

    const availableSnapshot: CapitalFlowSnapshot = {
      symbol: canonical,
      market: input.market,
      asOfDate,
      mainNetInflow,
      superLargeNetInflow,
      largeNetInflow,
      mainNetInflowPct,
      status: 'available',
      reason: null,
      source: 'eastmoney_push2',
      fetchedAt
    }
    this.setCapitalFlowCache(cacheKey, availableSnapshot, nowMs)
    return { ...availableSnapshot }
  }

  public async getMacroRiskIndicators(
    input?: GetMacroRiskIndicatorsInput,
    locale: AppLocale = getAppLocale()
  ): Promise<MacroRiskIndicatorsWithCrossAssetSnapshot> {
    const includeCommodities = input?.includeCrossAssetCommodities === true
    const commoditiesPromise = includeCommodities
      ? this.getCrossAssetCommodities({ forceRefresh: input?.forceRefresh }, locale)
      : null

    const now = this.nowProvider()
    const nowMs = now.getTime()
    const fetchedAt = now.toISOString()
    const totalCount = MACRO_INDICATOR_DEFS.length

    if (
      !input?.forceRefresh &&
      this.macroCache &&
      nowMs - this.macroCache.cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    ) {
      const commodities = commoditiesPromise ? await commoditiesPromise : undefined
      return {
        fetchedAt: this.macroCache.fetchedAt,
        offlineFallback: false,
        items: localizeMacroItems(this.macroCache.items, locale),
        summaryLevel: this.macroCache.summaryLevel,
        coverageCount: this.macroCache.coverageCount,
        totalCount: this.macroCache.totalCount,
        dataQuality: {
          ...this.macroCache.dataQuality,
          warnings: [...this.macroCache.dataQuality.warnings]
        },
        ...(commodities ? { crossAssetCommodities: commodities } : {})
      }
    }

    const settled = await Promise.allSettled(
      MACRO_INDICATOR_DEFS.map((def) => this.fetchMacroIndicator(def, fetchedAt))
    )

    const items: MacroIndicatorRawItem[] = MACRO_INDICATOR_DEFS.map((def, idx) => {
      const outcome = settled[idx]
      if (outcome.status === 'fulfilled' && outcome.value !== null) {
        return outcome.value
      }
      return {
        code: def.code,
        symbol: def.symbol,
        market: def.market,
        value: null,
        changePct: null,
        unit: def.unit,
        stressLevel: 'unavailable',
        asOfDate: null,
        source: null
      }
    })

    const coverageCount = items.filter((item) => item.value !== null).length
    if (coverageCount === 0) {
      const commodities = commoditiesPromise ? await commoditiesPromise : undefined
      if (this.macroCache) {
        const staleQuality = buildMacroDataQuality({
          items: this.macroCache.items,
          fetchedAt,
          lastSuccessAt: this.macroCache.fetchedAt,
          isOfflineFallback: true
        })
        return {
          fetchedAt: this.macroCache.fetchedAt,
          offlineFallback: true,
          items: localizeMacroItems(this.macroCache.items, locale),
          summaryLevel: this.macroCache.summaryLevel,
          coverageCount: this.macroCache.coverageCount,
          totalCount: this.macroCache.totalCount,
          dataQuality: staleQuality,
          ...(commodities ? { crossAssetCommodities: commodities } : {})
        }
      }
      const unavailableQuality = buildMacroDataQuality({
        items,
        fetchedAt,
        lastSuccessAt: null,
        isOfflineFallback: true
      })
      return {
        fetchedAt,
        offlineFallback: true,
        items: localizeMacroItems(items, locale),
        summaryLevel: 'unavailable',
        coverageCount: 0,
        totalCount,
        dataQuality: unavailableQuality,
        ...(commodities ? { crossAssetCommodities: commodities } : {})
      }
    }

    const summaryLevel = computeMacroSummaryLevel(items)
    const dataQuality = buildMacroDataQuality({
      items,
      fetchedAt,
      lastSuccessAt: fetchedAt,
      isOfflineFallback: false
    })
    this.macroCache = {
      fetchedAt,
      items,
      summaryLevel,
      coverageCount,
      totalCount,
      dataQuality,
      cachedAtMs: nowMs
    }

    const commodities = commoditiesPromise ? await commoditiesPromise : undefined
    return {
      fetchedAt,
      offlineFallback: false,
      items: localizeMacroItems(items, locale),
      summaryLevel,
      coverageCount,
      totalCount,
      dataQuality: {
        ...dataQuality,
        warnings: [...dataQuality.warnings]
      },
      ...(commodities ? { crossAssetCommodities: commodities } : {})
    }
  }

  private async fetchFundamentalsFromEastMoney(
    rawSymbol: string,
    canonical: string,
    market: Market,
    identityKey: string,
    fetchedAt: string
  ): Promise<FundamentalsSnapshotRecord | null> {
    const secids = resolveEastMoneySecids(rawSymbol, canonical, market)
    if (secids.length === 0) return null

    for (const secid of secids) {
      const url =
        `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}` +
        '&fields=f57,f58,f162,f163,f164,f167,f116,f117,f173,f183,f184'

      let res
      try {
        res = await this.sessionClient.fetch(url, {
          headers: { Referer: EASTMONEY_REFERER }
        })
      } catch {
        // Network/proxy failure — exit EastMoney loop immediately so Yahoo fallback can run.
        return null
      }

      if (res.status < 200 || res.status >= 300) {
        continue
      }

      let body: { data?: Record<string, unknown> | null }
      try {
        body = res.json<{ data?: Record<string, unknown> | null }>()
      } catch {
        continue
      }

      const data = body?.data
      if (!data || typeof data !== 'object') {
        continue
      }

      const name = parseNonEmptyString(data.f58)
      // P1-17: Map EastMoney f164 -> peTtm (true TTM), f162 -> peDynamic, f163 -> peStatic
      const rawPeDynamic = parseFiniteNumber(data.f162)
      const rawPeStatic = parseFiniteNumber(data.f163)
      const rawPeTtm = parseFiniteNumber(data.f164)
      const rawPb = parseFiniteNumber(data.f167)
      const rawTotalCap = parseFiniteNumber(data.f116)
      const rawFloatCap = parseFiniteNumber(data.f117)
      const rawRoe = parseFiniteNumber(data.f173)

      const peDynamic = rawPeDynamic !== null ? roundTo(rawPeDynamic / 100, 2) : null
      const peStatic = rawPeStatic !== null ? roundTo(rawPeStatic / 100, 2) : null
      let peTtm = rawPeTtm !== null ? roundTo(rawPeTtm / 100, 2) : null
      const warnings: string[] = []
      if (peTtm === null && peDynamic !== null) {
        peTtm = peDynamic
        warnings.push('EastMoney f164 (PE-TTM) unavailable; fell back to f162 (PE-Dynamic)')
      }

      const pbRatio = rawPb !== null ? roundTo(rawPb / 100, 2) : null
      const totalMarketCap = rawTotalCap !== null && rawTotalCap > 0 ? Math.round(rawTotalCap) : null
      const floatMarketCap = rawFloatCap !== null && rawFloatCap > 0 ? Math.round(rawFloatCap) : null
      const roePct = rawRoe !== null ? roundTo(rawRoe, 2) : null

      // P1-18: Require at least one actual fundamental metric (name/symbol alone is not valid fundamentals!)
      if (
        !hasAnyFundamentalMetric({
          peTtm,
          peDynamic,
          pbRatio,
          dividendYieldPct: null,
          roePct,
          totalMarketCap,
          floatMarketCap
        })
      ) {
        continue
      }

      const coveragePct = computeFundamentalsCoveragePct({
        peTtm,
        pbRatio,
        dividendYieldPct: null,
        roePct,
        totalMarketCap,
        floatMarketCap
      })

      return {
        symbol: canonical,
        market,
        name,
        currency: defaultCurrencyForMarket(market),
        peTtm,
        peDynamic,
        peStatic,
        pbRatio,
        dividendYieldPct: null,
        roePct,
        totalMarketCap,
        floatMarketCap,
        valuationBand: classifyValuationBand(peTtm, pbRatio),
        source: 'eastmoney_push2',
        offlineFallback: false,
        fetchedAt,
        dataQuality: {
          source: 'eastmoney_push2',
          identityKey,
          asOfDate: fetchedAt.slice(0, 10),
          fetchedAt,
          lastSuccessAt: fetchedAt,
          status: 'fresh',
          coveragePct,
          warnings,
          failureReason: null
        }
      }
    }

    return null
  }

  private async fetchFundamentalsFromTencent(
    rawSymbol: string,
    canonical: string,
    market: Market,
    identityKey: string,
    fetchedAt: string
  ): Promise<FundamentalsSnapshotRecord | null> {
    const querySymbol = resolveTencentQuerySymbol(rawSymbol, canonical, market)
    if (!querySymbol) return null

    const url = `https://qt.gtimg.cn/q=${encodeURIComponent(querySymbol)}`
    let res
    try {
      res = await this.sessionClient.fetch(url)
    } catch {
      return null
    }
    if (res.status < 200 || res.status >= 300) return null

    let raw: string
    try {
      raw = res.text('gb18030')
    } catch {
      try {
        raw = res.text()
      } catch {
        return null
      }
    }

    const match = /v_([A-Za-z0-9_.]+)="([^"]+)"/.exec(raw)
    if (!match) return null
    if (match[1].toLowerCase() !== querySymbol.toLowerCase()) return null

    const fields = match[2].split('~')
    if (fields.length < 40) return null

    const returnedCode = typeof fields[2] === 'string' ? fields[2].trim() : ''
    if (returnedCode.length === 0) return null
    if (canonicalizeSymbol(returnedCode, market) !== canonical) return null

    const expectedPrefix = querySymbol.slice(0, 2).toLowerCase()
    const mappedMarketPrefix = TENCENT_MARKET_CODE_TO_PREFIX[(fields[0] ?? '').trim()]
    if (mappedMarketPrefix && mappedMarketPrefix !== expectedPrefix) {
      return null
    }

    const name = parseNonEmptyString(fields[1])
    const isHk = market === 'HK'

    const rawPeTtm = isHk
      ? (parseFiniteNumber(fields[39]) ?? parseFiniteNumber(fields[57]))
      : parseFiniteNumber(fields[39])
    const rawPeDynamic = isHk ? null : parseFiniteNumber(fields[52])
    const rawPeStatic = isHk ? null : parseFiniteNumber(fields[53])
    // Tencent CN_A uses fields[46] for PB; Tencent HK uses fields[58] for PB (fields[46] is English name).
    const rawPb = isHk
      ? (parseFiniteNumber(fields[58]) ?? parseFiniteNumber(fields[46]))
      : parseFiniteNumber(fields[46])
    const rawFloatCapYi = parseFiniteNumber(fields[44])
    const rawTotalCapYi = parseFiniteNumber(fields[45])
    const rawDivYield = isHk ? null : parseFiniteNumber(fields[64])

    const peTtm = rawPeTtm !== null ? roundTo(rawPeTtm, 2) : null
    const peDynamic = rawPeDynamic !== null ? roundTo(rawPeDynamic, 2) : null
    const peStatic = rawPeStatic !== null ? roundTo(rawPeStatic, 2) : null
    const pbRatio = rawPb !== null ? roundTo(rawPb, 2) : null
    const dividendYieldPct =
      rawDivYield !== null && rawDivYield >= 0 ? roundTo(rawDivYield, 2) : null
    const totalMarketCap =
      rawTotalCapYi !== null && rawTotalCapYi > 0 ? Math.round(rawTotalCapYi * 100_000_000) : null
    const floatMarketCap =
      rawFloatCapYi !== null && rawFloatCapYi > 0 ? Math.round(rawFloatCapYi * 100_000_000) : null

    if (
      !hasAnyFundamentalMetric({
        peTtm,
        peDynamic,
        pbRatio,
        dividendYieldPct,
        roePct: null,
        totalMarketCap,
        floatMarketCap
      })
    ) {
      return null
    }

    const coveragePct = computeFundamentalsCoveragePct({
      peTtm,
      pbRatio,
      dividendYieldPct,
      roePct: null,
      totalMarketCap,
      floatMarketCap
    })

    return {
      symbol: canonical,
      market,
      name,
      currency: defaultCurrencyForMarket(market),
      peTtm,
      peDynamic,
      peStatic,
      pbRatio,
      dividendYieldPct,
      roePct: null,
      totalMarketCap,
      floatMarketCap,
      valuationBand: classifyValuationBand(peTtm, pbRatio),
      source: 'tencent_qt',
      offlineFallback: false,
      fetchedAt,
      dataQuality: {
        source: 'tencent_qt',
        identityKey,
        asOfDate: fetchedAt.slice(0, 10),
        fetchedAt,
        lastSuccessAt: fetchedAt,
        status: 'fresh',
        coveragePct,
        warnings: [],
        failureReason: null
      }
    }
  }

  private async fetchFundamentalsFromYahoo(
    rawSymbol: string,
    canonical: string,
    market: Market,
    identityKey: string,
    fetchedAt: string
  ): Promise<FundamentalsSnapshotRecord | null> {
    const yahooTicker = resolveYahooTicker(rawSymbol, canonical, market)
    if (!yahooTicker) return null

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?range=5d&interval=1d`
    let res
    try {
      res = await this.sessionClient.fetch(url)
    } catch {
      return null
    }
    if (res.status < 200 || res.status >= 300) return null

    let body: {
      chart?: {
        result?: Array<{
          meta?: Record<string, unknown>
        }>
      }
    }
    try {
      body = res.json<{
        chart?: {
          result?: Array<{
            meta?: Record<string, unknown>
          }>
        }
      }>()
    } catch {
      return null
    }

    const meta = body?.chart?.result?.[0]?.meta
    if (!meta || typeof meta !== 'object') return null

    const name = parseNonEmptyString(meta.shortName) ?? parseNonEmptyString(meta.longName)
    const currency = parseCurrencyCode(meta.currency, defaultCurrencyForMarket(market))

    const rawPe = parseFiniteNumber(meta.trailingPE ?? meta.peTtm)
    const rawPb = parseFiniteNumber(meta.priceToBook ?? meta.pbRatio)
    const rawTotalCap = parseFiniteNumber(meta.marketCap ?? meta.totalMarketCap)
    const rawFloatCap = parseFiniteNumber(meta.floatMarketCap)

    let dividendYieldPct: number | null = null
    const explicitDivPct = parseFiniteNumber(meta.dividendYieldPct)
    if (explicitDivPct !== null && explicitDivPct >= 0) {
      dividendYieldPct = roundTo(explicitDivPct, 2)
    } else {
      const rawDiv = parseFiniteNumber(meta.trailingAnnualDividendYield ?? meta.dividendYield)
      if (rawDiv !== null && rawDiv >= 0) {
        dividendYieldPct = roundTo(rawDiv > 0 && rawDiv < 1 ? rawDiv * 100 : rawDiv, 2)
      }
    }

    let roePct: number | null = null
    const explicitRoePct = parseFiniteNumber(meta.roePct)
    if (explicitRoePct !== null) {
      roePct = roundTo(explicitRoePct, 2)
    } else {
      const rawRoe = parseFiniteNumber(meta.returnOnEquity)
      if (rawRoe !== null) {
        roePct = roundTo(Math.abs(rawRoe) <= 2 ? rawRoe * 100 : rawRoe, 2)
      }
    }

    const peTtm = rawPe !== null ? roundTo(rawPe, 2) : null
    const pbRatio = rawPb !== null ? roundTo(rawPb, 2) : null
    const totalMarketCap = rawTotalCap !== null && rawTotalCap > 0 ? Math.round(rawTotalCap) : null
    const floatMarketCap = rawFloatCap !== null && rawFloatCap > 0 ? Math.round(rawFloatCap) : null

    // P1-18: Require at least one actual fundamental metric; quote price/symbol/name alone is NOT valid fundamentals!
    if (
      !hasAnyFundamentalMetric({
        peTtm,
        peDynamic: null,
        pbRatio,
        dividendYieldPct,
        roePct,
        totalMarketCap,
        floatMarketCap
      })
    ) {
      return null
    }

    const coveragePct = computeFundamentalsCoveragePct({
      peTtm,
      pbRatio,
      dividendYieldPct,
      roePct,
      totalMarketCap,
      floatMarketCap
    })

    return {
      symbol: canonical,
      market,
      name,
      currency,
      peTtm,
      peDynamic: null,
      peStatic: null,
      pbRatio,
      dividendYieldPct,
      roePct,
      totalMarketCap,
      floatMarketCap,
      valuationBand: classifyValuationBand(peTtm, pbRatio),
      source: 'yahoo_v8',
      offlineFallback: false,
      fetchedAt,
      dataQuality: {
        source: 'yahoo_v8',
        identityKey,
        asOfDate: fetchedAt.slice(0, 10),
        fetchedAt,
        lastSuccessAt: fetchedAt,
        status: 'fresh',
        coveragePct,
        warnings: [],
        failureReason: null
      }
    }
  }

  private async fetchMacroIndicator(
    def: MacroIndicatorDefinition,
    fetchedAt: string
  ): Promise<MacroIndicatorRawItem | null> {
    if (def.provider === 'yahoo' && def.yahooTicker) {
      return this.fetchYahooMacroIndicator(def, def.yahooTicker, fetchedAt)
    }
    if (def.provider === 'eastmoney' && def.eastmoneySecid) {
      return this.fetchEastMoneyMacroIndicator(def, def.eastmoneySecid, fetchedAt)
    }
    return null
  }

  private async fetchYahooChartPoint(
    yahooTicker: string,
    fetchedAt: string,
    options?: { normalizeScale?: (v: number) => number; minValue?: number; maxValue?: number }
  ): Promise<{ value: number; changePct: number | null; asOfDate: string } | null> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?range=5d&interval=1d`
    let res
    try {
      res = await this.sessionClient.fetch(url)
    } catch {
      return null
    }
    if (res.status < 200 || res.status >= 300) return null

    let body: {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number
            regularMarketPreviousClose?: number
            previousClose?: number
            chartPreviousClose?: number
            regularMarketTime?: number
            gmtoffset?: number
          }
          timestamp?: Array<number | null>
          indicators?: {
            quote?: Array<{
              close?: Array<number | null>
            }>
          }
        }>
      }
    }
    try {
      body = res.json()
    } catch {
      return null
    }

    const result = body?.chart?.result?.[0]
    const meta = result?.meta
    if (!result || !meta) return null

    // P1-19: Pair (timestamps[i], closes[i]) by original array index BEFORE filtering nulls
    const rawTimestamps = Array.isArray(result.timestamp) ? result.timestamp : []
    const rawCloses = Array.isArray(result.indicators?.quote?.[0]?.close)
      ? result.indicators!.quote![0].close!
      : []
    const maxLen = Math.max(rawTimestamps.length, rawCloses.length)
    const pairedBars: Array<{ timestamp: number | null; close: number }> = []
    for (let i = 0; i < maxLen; i += 1) {
      const closeVal = rawCloses[i]
      if (typeof closeVal !== 'number' || !Number.isFinite(closeVal)) continue
      const tsVal = rawTimestamps[i]
      const timestamp = typeof tsVal === 'number' && Number.isFinite(tsVal) ? tsVal : null
      pairedBars.push({ timestamp, close: closeVal })
    }

    const metaMarketPrice = parseFiniteNumber(meta.regularMarketPrice)
    const lastPairedBar = pairedBars.length > 0 ? pairedBars[pairedBars.length - 1] : null
    const rawValue = metaMarketPrice ?? (lastPairedBar ? lastPairedBar.close : null)
    if (rawValue === null) return null

    const gmtOffsetSec =
      typeof meta.gmtoffset === 'number' && Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : 0
    const rawPrevClose = resolveYahooPriorSessionClose({
      pairedBars,
      regularMarketPreviousClose: parseFiniteNumber(meta.regularMarketPreviousClose),
      previousClose: parseFiniteNumber(meta.previousClose),
      regularMarketTime: parseFiniteNumber(meta.regularMarketTime),
      gmtOffsetSec
    })

    const normalizeScale = options?.normalizeScale ?? ((v: number) => v)
    const normalizedValue = roundTo(normalizeScale(rawValue), 2)
    if (
      (options?.minValue !== undefined && normalizedValue < options.minValue) ||
      (options?.maxValue !== undefined && normalizedValue > options.maxValue)
    ) {
      return null
    }

    const normalizedPrev = rawPrevClose !== null ? normalizeScale(rawPrevClose) : null
    const changePct =
      normalizedPrev !== null && normalizedPrev > 0
        ? roundTo(((normalizedValue - normalizedPrev) / normalizedPrev) * 100, 2)
        : null

    const effectiveTs =
      metaMarketPrice === null
        ? (lastPairedBar?.timestamp ?? meta.regularMarketTime)
        : (meta.regularMarketTime ?? lastPairedBar?.timestamp)
    const asOfDate = epochSecondsToIsoDate(effectiveTs, 0, fetchedAt)

    return {
      value: normalizedValue,
      changePct,
      asOfDate
    }
  }

  private async fetchYahooMacroIndicator(
    def: MacroIndicatorDefinition,
    yahooTicker: string,
    fetchedAt: string
  ): Promise<MacroIndicatorRawItem | null> {
    const point = await this.fetchYahooChartPoint(yahooTicker, fetchedAt, {
      normalizeScale: (v) => (def.code === 'US10Y' && v > 20 ? v / 10 : v)
    })
    if (!point) return null

    return {
      code: def.code,
      symbol: def.symbol,
      market: def.market,
      value: point.value,
      changePct: point.changePct,
      unit: def.unit,
      stressLevel: classifyMacroStress(def.code, point.value, point.changePct),
      asOfDate: point.asOfDate,
      source: 'yahoo_v8'
    }
  }

  private async fetchEastMoneyGoldFallback(params: {
    secid: string
    expectedSymbolPattern: RegExp
    symbol: string
    market: 'GOLD_INTL' | 'GOLD_CN'
    unit: 'usd_oz' | 'cny_gram'
    source: string
    minValue: number
    maxValue: number
    tzOffsetHours: number
    fetchedAt: string
  }): Promise<CrossAssetCommodityRawItem | null> {
    const url =
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(params.secid)}` +
      '&fields=f43,f57,f58,f60,f86,f170&fltt=2&invt=2'
    let res
    try {
      res = await this.sessionClient.fetch(url, {
        headers: { Referer: EASTMONEY_REFERER }
      })
    } catch {
      return null
    }
    if (res.status < 200 || res.status >= 300) return null

    let body: { data?: Record<string, unknown> | null }
    try {
      body = res.json<{ data?: Record<string, unknown> | null }>()
    } catch {
      return null
    }
    const data = body?.data
    if (!data || typeof data !== 'object') return null

    const returnedCode = parseNonEmptyString(data.f57)
    if (returnedCode && !params.expectedSymbolPattern.test(returnedCode)) {
      return null
    }

    const rawPrice = parseFiniteNumber(data.f43)
    if (rawPrice === null || rawPrice < params.minValue || rawPrice > params.maxValue) {
      return null
    }
    const value = roundTo(rawPrice, 2)

    const rawPrev = parseFiniteNumber(data.f60)
    const rawF170 = parseFiniteNumber(data.f170)
    let changePct: number | null = null
    if (rawPrev !== null && rawPrev > 0) {
      changePct = roundTo(((rawPrice - rawPrev) / rawPrev) * 100, 2)
    } else if (rawF170 !== null && Math.abs(rawF170) <= 50) {
      changePct = roundTo(rawF170, 2)
    }

    const asOfDate = epochSecondsToIsoDate(data.f86, params.tzOffsetHours, params.fetchedAt)
    return {
      code: 'GOLD',
      symbol: params.symbol,
      market: params.market,
      value,
      changePct,
      unit: params.unit,
      asOfDate,
      source: params.source,
      fallbackUsed: true
    }
  }

  private async fetchCrossAssetGold(fetchedAt: string): Promise<CrossAssetCommodityRawItem | null> {
    const yahooGold = await this.fetchYahooChartPoint(
      CROSS_ASSET_COMMODITY_SYMBOLS.GOLD_PRIMARY,
      fetchedAt,
      { minValue: 100, maxValue: 25_000 }
    )
    if (yahooGold) {
      return {
        code: 'GOLD',
        symbol: CROSS_ASSET_COMMODITY_SYMBOLS.GOLD_PRIMARY,
        market: 'GOLD_INTL',
        value: yahooGold.value,
        changePct: yahooGold.changePct,
        unit: 'usd_oz',
        asOfDate: yahooGold.asOfDate,
        source: 'yahoo_v8',
        fallbackUsed: false
      }
    }

    // China-direct fallback #1: EastMoney international spot gold (USD/oz)
    const eastmoneyIntl = await this.fetchEastMoneyGoldFallback({
      secid: CROSS_ASSET_COMMODITY_SYMBOLS.GOLD_INTL_FALLBACK_SECID,
      expectedSymbolPattern: /^XAU/i,
      symbol: 'XAU',
      market: 'GOLD_INTL',
      unit: 'usd_oz',
      source: 'eastmoney_gold_intl',
      minValue: 1_000,
      maxValue: 25_000,
      tzOffsetHours: 0,
      fetchedAt
    })
    if (eastmoneyIntl) {
      return eastmoneyIntl
    }

    // China-direct fallback #2: Domestic Shanghai Gold Au99.99 (CNY/gram)
    return this.fetchEastMoneyGoldFallback({
      secid: CROSS_ASSET_COMMODITY_SYMBOLS.GOLD_CN_FALLBACK_SECID,
      expectedSymbolPattern: /^AU99\.?99$/i,
      symbol: 'AU9999',
      market: 'GOLD_CN',
      unit: 'cny_gram',
      source: 'eastmoney_gold_cn',
      minValue: 100,
      maxValue: 5_000,
      tzOffsetHours: 8,
      fetchedAt
    })
  }

  private async fetchCrossAssetOil(fetchedAt: string): Promise<CrossAssetCommodityRawItem | null> {
    const yahooOil = await this.fetchYahooChartPoint(
      CROSS_ASSET_COMMODITY_SYMBOLS.OIL_PRIMARY,
      fetchedAt,
      { minValue: 5, maxValue: 400 }
    )
    if (!yahooOil) return null

    return {
      code: 'OIL',
      symbol: CROSS_ASSET_COMMODITY_SYMBOLS.OIL_PRIMARY,
      market: 'US',
      value: yahooOil.value,
      changePct: yahooOil.changePct,
      unit: 'usd_bbl',
      asOfDate: yahooOil.asOfDate,
      source: 'yahoo_v8',
      fallbackUsed: false
    }
  }

  private async fetchEastMoneyMacroIndicator(
    def: MacroIndicatorDefinition,
    secid: string,
    fetchedAt: string
  ): Promise<MacroIndicatorRawItem | null> {
    const url =
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}` +
      '&fields=f43,f57,f58,f60,f86,f170'
    const res = await this.sessionClient.fetch(url, {
      headers: { Referer: EASTMONEY_REFERER }
    })
    if (res.status < 200 || res.status >= 300) return null

    const body = res.json<{ data?: Record<string, unknown> | null }>()
    const data = body?.data
    if (!data || typeof data !== 'object') return null

    const rawF43 = parseFiniteNumber(data.f43)
    if (rawF43 === null || rawF43 <= 0) return null
    const value = roundTo(rawF43 / 100, 2)

    const rawF170 = parseFiniteNumber(data.f170)
    const rawF60 = parseFiniteNumber(data.f60)
    let changePct: number | null = null
    if (rawF170 !== null) {
      changePct = roundTo(rawF170 / 100, 2)
    } else if (rawF60 !== null && rawF60 > 0) {
      changePct = roundTo(((rawF43 - rawF60) / rawF60) * 100, 2)
    }

    const asOfDate = epochSecondsToIsoDate(data.f86, 8, fetchedAt)

    return {
      code: def.code,
      symbol: def.symbol,
      market: def.market,
      value,
      changePct,
      unit: def.unit,
      stressLevel: classifyMacroStress(def.code, value, changePct),
      asOfDate,
      source: 'eastmoney_push2'
    }
  }
}
