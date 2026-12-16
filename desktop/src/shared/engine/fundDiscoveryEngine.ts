// Pure Fund Discovery Engine, 10-Fund Overlap Comparison & Multi-Quarter Holdings Evolution Diff
// (Round 5 Batches 3-5 Foundation).
//
// Features:
// 1. 3-Step "Find Fund by Direction": direction counts -> market/type/currency/quota filters -> ranked results
// 2. 4-Step "Find Fund by Company": select up to 8 companies -> ALL vs ANY match -> filters -> ranked by matched count + weight + coverage
// 3. Multi-Fund Overlap & Comparison expanded to 10 funds (`MAX_OVERLAP_COMPARE_FUNDS = 10`)
// 4. Multi-Quarter Historical Holdings & Region Evolution Diff:
//    - Strictly distinguishes "Not in Top-10 this quarter" vs "Confirmed exit" (full portfolio only)
//    - Strictly detects "No comparable prior report" (NEVER marks every holding NEW when prior quarter is missing!)
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode, Market } from '../types/domain'
import { BPS_SCALE } from './money'
import {
  normalizeUnderlyingKey,
  type DisclosedStockHoldingInput
} from './lookthrough'
import {
  computeCustomFundsOverlap,
  type CustomFundDisclosureRecord,
  type CustomFundsOverlapResult,
  type ExpandedQdiiFundCatalogItem,
  type QdiiCatalogCategory
} from './marketIntelligencePack'
import { resolveCanonicalDisplayName } from './usStockNamePolicy'

export const MAX_DISCOVERY_COMPANY_SELECTION = 8 as const
export const MAX_OVERLAP_COMPARE_FUNDS = 10 as const

export type FundDiscoveryDirection =
  | 'nasdaq100'
  | 'sp500'
  | 'tech'
  | 'global'
  | 'gold'
  | 'china_internet'
  | 'semiconductor'
  | 'all'

export type FundDiscoveryType = 'qdii_index' | 'qdii_active' | 'etf_feeder' | 'lof' | 'etf' | 'mutual_fund'
export type FundDiscoveryQuotaFilter = 'all' | 'open' | 'limited' | 'suspended' | 'open_or_limited'
export type FundDiscoverySortBy =
  | 'quota_friendly'
  | 'one_year_return'
  | 'ytd_return'
  | 'coverage'
  | 'code'

export interface FundDiscoveryCatalogEntry {
  fundCode: string
  shareClass?: string
  fundNameZh: string
  fundNameEn: string
  fundCompanyZh?: string
  fundCompanyEn?: string
  direction: Exclude<FundDiscoveryDirection, 'all'>
  market: Market
  fundType: FundDiscoveryType
  currency: CurrencyCode
  quotaStatus: 'open' | 'limited' | 'suspended' | 'unknown'
  dailyLimitMinor: number | null
  ytdReturnBps: number | null
  oneYearReturnBps: number | null
  disclosureDate: string | null
  holdings: readonly DisclosedStockHoldingInput[]
}

export interface DirectionFacetCount {
  direction: Exclude<FundDiscoveryDirection, 'all'>
  labelZh: string
  labelEn: string
  count: number
}

const DIRECTION_LABELS: Readonly<
  Record<Exclude<FundDiscoveryDirection, 'all'>, { zh: string; en: string }>
> = {
  nasdaq100: { zh: '纳斯达克100', en: 'Nasdaq-100' },
  sp500: { zh: '标普500', en: 'S&P 500' },
  tech: { zh: '全球科技', en: 'Global Tech' },
  semiconductor: { zh: '全球半导体芯片', en: 'Global Semiconductors' },
  china_internet: { zh: '海外中国互联网', en: 'China Internet' },
  global: { zh: '全球与区域市场', en: 'Global & Regional' },
  gold: { zh: '黄金贵金属', en: 'Gold & Precious Metals' }
}

function inferDirectionFromCatalog(item: ExpandedQdiiFundCatalogItem): Exclude<FundDiscoveryDirection, 'all'> {
  if (item.category === 'tech') {
    if (item.proxySymbol === 'SMH') return 'semiconductor'
    if (item.proxySymbol === 'KWEB') return 'china_internet'
    return 'tech'
  }
  return item.category as Exclude<FundDiscoveryDirection, 'all'>
}

function inferFundTypeFromCatalog(item: ExpandedQdiiFundCatalogItem): FundDiscoveryType {
  if (item.shareClass === 'LOF' || item.fundNameZh.includes('LOF')) return 'lof'
  if (item.fundNameZh.includes('联接') || item.fundNameEn.toLowerCase().includes('feeder')) {
    return 'etf_feeder'
  }
  if (item.fundNameZh.includes('指数') || item.fundNameEn.toLowerCase().includes('index')) {
    return 'qdii_index'
  }
  return 'qdii_active'
}

/**
 * Converts `EXPANDED_QDII_FUND_CATALOG` entries into unified `FundDiscoveryCatalogEntry` records
 * (optionally overriding quota/holdings from live verified probes).
 */
export function buildDiscoveryCatalogFromQdii(
  catalog: readonly ExpandedQdiiFundCatalogItem[],
  overridesByCode?: ReadonlyMap<
    string,
    Partial<Pick<FundDiscoveryCatalogEntry, 'quotaStatus' | 'dailyLimitMinor' | 'ytdReturnBps' | 'oneYearReturnBps' | 'disclosureDate' | 'holdings'>>
  >
): FundDiscoveryCatalogEntry[] {
  return catalog.map((item) => {
    const ov = overridesByCode?.get(item.fundCode)
    const holdings: DisclosedStockHoldingInput[] =
      ov?.holdings ? [...ov.holdings] : item.topHoldings.map((h) => ({
        underlyingSymbol: h.symbol,
        underlyingName: h.name,
        weightBps: h.weightBps,
        market: h.market
      }))
    return {
      fundCode: item.fundCode,
      shareClass: item.shareClass,
      fundNameZh: item.fundNameZh,
      fundNameEn: item.fundNameEn,
      fundCompanyZh: item.fundCompanyZh,
      fundCompanyEn: item.fundCompanyEn,
      direction: inferDirectionFromCatalog(item),
      market: 'CN_OTC_FUND',
      fundType: inferFundTypeFromCatalog(item),
      currency: item.currency,
      quotaStatus: ov?.quotaStatus ?? item.defaultStatus,
      dailyLimitMinor: ov?.dailyLimitMinor !== undefined ? ov.dailyLimitMinor : item.defaultDailyLimitMinor,
      ytdReturnBps: ov?.ytdReturnBps !== undefined ? ov.ytdReturnBps : item.defaultYtdReturnBps,
      oneYearReturnBps:
        ov?.oneYearReturnBps !== undefined ? ov.oneYearReturnBps : item.defaultOneYearReturnBps,
      disclosureDate: ov?.disclosureDate ?? null,
      holdings
    }
  })
}

function computeCoverageBps(holdings: readonly DisclosedStockHoldingInput[]): number {
  let sum = 0
  for (const h of holdings) {
    if (Number.isFinite(h.weightBps) && h.weightBps > 0) {
      sum += Math.trunc(h.weightBps)
    }
  }
  return Math.min(BPS_SCALE, sum)
}

function matchesCommonFilters(
  entry: FundDiscoveryCatalogEntry,
  filters: {
    markets?: readonly Market[]
    fundTypes?: readonly FundDiscoveryType[]
    currencies?: readonly CurrencyCode[]
    quotaFilter?: FundDiscoveryQuotaFilter
    searchText?: string
  }
): boolean {
  if (filters.markets && filters.markets.length > 0 && !filters.markets.includes(entry.market)) {
    return false
  }
  if (filters.fundTypes && filters.fundTypes.length > 0 && !filters.fundTypes.includes(entry.fundType)) {
    return false
  }
  if (filters.currencies && filters.currencies.length > 0 && !filters.currencies.includes(entry.currency)) {
    return false
  }
  const qf = filters.quotaFilter ?? 'all'
  if (qf === 'open' && entry.quotaStatus !== 'open') return false
  if (qf === 'limited' && entry.quotaStatus !== 'limited') return false
  if (qf === 'suspended' && entry.quotaStatus !== 'suspended') return false
  if (qf === 'open_or_limited' && entry.quotaStatus !== 'open' && entry.quotaStatus !== 'limited') {
    return false
  }

  const q = filters.searchText?.trim().toLowerCase()
  if (q) {
    const hay = `${entry.fundCode} ${entry.fundNameZh} ${entry.fundNameEn} ${entry.fundCompanyZh ?? ''} ${entry.fundCompanyEn ?? ''}`.toLowerCase()
    if (!hay.includes(q)) return false
  }
  return true
}

function quotaFriendlinessRank(entry: FundDiscoveryCatalogEntry): number {
  if (entry.quotaStatus === 'open') return 4
  if (entry.quotaStatus === 'limited') return 3
  if (entry.quotaStatus === 'unknown') return 2
  return 1 // suspended
}

// ============================================================================
// 1. 3-Step "Find Fund by Direction" Engine
// ============================================================================

export function computeDirectionFacetCounts(
  catalog: readonly FundDiscoveryCatalogEntry[]
): DirectionFacetCount[] {
  const counts = new Map<Exclude<FundDiscoveryDirection, 'all'>, number>()
  for (const key of Object.keys(DIRECTION_LABELS) as Array<Exclude<FundDiscoveryDirection, 'all'>>) {
    counts.set(key, 0)
  }
  for (const entry of catalog) {
    counts.set(entry.direction, (counts.get(entry.direction) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 0)
    .map(([direction, count]) => ({
      direction,
      labelZh: DIRECTION_LABELS[direction].zh,
      labelEn: DIRECTION_LABELS[direction].en,
      count
    }))
    .sort((a, b) => b.count - a.count || a.direction.localeCompare(b.direction))
}

export interface FindFundsByDirectionQuery {
  direction: FundDiscoveryDirection
  markets?: readonly Market[]
  fundTypes?: readonly FundDiscoveryType[]
  currencies?: readonly CurrencyCode[]
  quotaFilter?: FundDiscoveryQuotaFilter
  searchText?: string
  sortBy?: FundDiscoverySortBy
}

export interface DirectionDiscoveryRankedFund {
  entry: FundDiscoveryCatalogEntry
  coverageBps: number
  rankScore: number
}

export interface FindFundsByDirectionResult {
  directionCounts: DirectionFacetCount[]
  directionMatchedCount: number
  filteredCount: number
  results: DirectionDiscoveryRankedFund[]
}

export function findFundsByDirection(
  catalog: readonly FundDiscoveryCatalogEntry[],
  query: FindFundsByDirectionQuery
): FindFundsByDirectionResult {
  const directionCounts = computeDirectionFacetCounts(catalog)

  // Step 1: Direction slice
  const byDirection =
    query.direction === 'all'
      ? catalog
      : catalog.filter((entry) => entry.direction === query.direction)

  // Step 2: Market / type / currency / quota filters
  const filtered = byDirection.filter((entry) => matchesCommonFilters(entry, query))

  // Step 3: Deterministic ranking
  const sortBy = query.sortBy ?? 'quota_friendly'
  const ranked: DirectionDiscoveryRankedFund[] = filtered.map((entry) => {
    const coverageBps = computeCoverageBps(entry.holdings)
    let rankScore = 0
    if (sortBy === 'quota_friendly') {
      rankScore =
        quotaFriendlinessRank(entry) * 100_000_000 +
        (entry.quotaStatus === 'open' ? 50_000_000 : Math.min(49_999_999, entry.dailyLimitMinor ?? 0))
    } else if (sortBy === 'one_year_return') {
      rankScore = entry.oneYearReturnBps ?? -999_999
    } else if (sortBy === 'ytd_return') {
      rankScore = entry.ytdReturnBps ?? -999_999
    } else if (sortBy === 'coverage') {
      rankScore = coverageBps
    }
    return { entry, coverageBps, rankScore }
  })

  ranked.sort((a, b) => {
    if (sortBy === 'code') return a.entry.fundCode.localeCompare(b.entry.fundCode)
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore
    const b1y = b.entry.oneYearReturnBps ?? -999_999
    const a1y = a.entry.oneYearReturnBps ?? -999_999
    if (b1y !== a1y) return b1y - a1y
    return a.entry.fundCode.localeCompare(b.entry.fundCode)
  })

  return {
    directionCounts,
    directionMatchedCount: byDirection.length,
    filteredCount: ranked.length,
    results: ranked
  }
}

// ============================================================================
// 2. 4-Step "Find Fund by Company" Engine (Up to 8 Companies, ALL vs ANY)
// ============================================================================

export interface DiscoverableCompanyOption {
  canonicalKey: string
  symbol: string
  displayName: string
  market: Market | null
  fundCount: number
  maxWeightBps: number
}

export function extractDiscoverableCompanies(
  catalog: readonly FundDiscoveryCatalogEntry[]
): DiscoverableCompanyOption[] {
  const map = new Map<
    string,
    {
      canonicalKey: string
      symbol: string
      displayName: string
      market: Market | null
      fundCodes: Set<string>
      maxWeightBps: number
    }
  >()

  for (const fund of catalog) {
    for (const h of fund.holdings) {
      const w = Math.max(0, Math.trunc(h.weightBps))
      if (w <= 0) continue
      const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market ?? null)
      if (!key) continue
      const displayName =
        h.market === 'US'
          ? resolveCanonicalDisplayName({
              symbol: h.underlyingSymbol,
              market: 'US',
              rawName: h.underlyingName,
              locale: 'en'
            })
          : h.underlyingName.trim() || h.underlyingSymbol.trim()

      let acc = map.get(key)
      if (!acc) {
        acc = {
          canonicalKey: key,
          symbol: h.underlyingSymbol.trim().toUpperCase(),
          displayName,
          market: h.market ?? null,
          fundCodes: new Set<string>(),
          maxWeightBps: 0
        }
        map.set(key, acc)
      }
      acc.fundCodes.add(fund.fundCode)
      if (w > acc.maxWeightBps) acc.maxWeightBps = w
    }
  }

  return Array.from(map.values())
    .map((v) => ({
      canonicalKey: v.canonicalKey,
      symbol: v.symbol,
      displayName: v.displayName,
      market: v.market,
      fundCount: v.fundCodes.size,
      maxWeightBps: v.maxWeightBps
    }))
    .sort((a, b) => {
      if (b.fundCount !== a.fundCount) return b.fundCount - a.fundCount
      if (b.maxWeightBps !== a.maxWeightBps) return b.maxWeightBps - a.maxWeightBps
      return a.canonicalKey.localeCompare(b.canonicalKey)
    })
}

export type CompanyMatchMode = 'ALL' | 'ANY'

export interface FindFundsByCompaniesQuery {
  /** Selected company symbols (strictly capped at MAX_DISCOVERY_COMPANY_SELECTION = 8). */
  companySymbols: readonly string[]
  matchMode: CompanyMatchMode
  markets?: readonly Market[]
  fundTypes?: readonly FundDiscoveryType[]
  currencies?: readonly CurrencyCode[]
  quotaFilter?: FundDiscoveryQuotaFilter
  searchText?: string
}

export interface CompanyMatchedFundRow {
  entry: FundDiscoveryCatalogEntry
  matchedCompanyCount: number
  selectedCompanyCount: number
  matchedTotalWeightBps: number
  disclosureCoverageBps: number
  matchedCompanies: Array<{
    canonicalKey: string
    symbol: string
    name: string
    weightBps: number
  }>
  missingCompanies: string[]
}

export interface FindFundsByCompaniesResult {
  maxCompaniesAllowed: typeof MAX_DISCOVERY_COMPANY_SELECTION
  appliedCompanyKeys: string[]
  truncatedCompanySymbols: string[]
  matchMode: CompanyMatchMode
  totalMatchedCount: number
  results: CompanyMatchedFundRow[]
}

export function findFundsByCompanies(
  catalog: readonly FundDiscoveryCatalogEntry[],
  query: FindFundsByCompaniesQuery
): FindFundsByCompaniesResult {
  const uniqueKeys: string[] = []
  const seen = new Set<string>()
  const truncatedCompanySymbols: string[] = []

  for (const rawSym of query.companySymbols) {
    const key = normalizeUnderlyingKey(rawSym)
    if (!key || seen.has(key)) continue
    seen.add(key)
    if (uniqueKeys.length < MAX_DISCOVERY_COMPANY_SELECTION) {
      uniqueKeys.push(key)
    } else {
      truncatedCompanySymbols.push(rawSym.trim().toUpperCase())
    }
  }

  if (uniqueKeys.length === 0) {
    return {
      maxCompaniesAllowed: MAX_DISCOVERY_COMPANY_SELECTION,
      appliedCompanyKeys: [],
      truncatedCompanySymbols,
      matchMode: query.matchMode,
      totalMatchedCount: 0,
      results: []
    }
  }

  const results: CompanyMatchedFundRow[] = []

  for (const entry of catalog) {
    if (!matchesCommonFilters(entry, query)) continue

    const holdingsByKey = new Map<string, { symbol: string; name: string; weightBps: number }>()
    for (const h of entry.holdings) {
      const w = Math.max(0, Math.trunc(h.weightBps))
      if (w <= 0) continue
      const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market ?? null)
      if (!key) continue
      const prev = holdingsByKey.get(key)
      holdingsByKey.set(key, {
        symbol: prev?.symbol ?? h.underlyingSymbol.trim().toUpperCase(),
        name: prev?.name ?? h.underlyingName.trim(),
        weightBps: (prev?.weightBps ?? 0) + w
      })
    }

    const matchedCompanies: CompanyMatchedFundRow['matchedCompanies'] = []
    const missingCompanies: string[] = []
    let matchedTotalWeightBps = 0

    for (const targetKey of uniqueKeys) {
      const hit = holdingsByKey.get(targetKey)
      if (hit) {
        matchedCompanies.push({
          canonicalKey: targetKey,
          symbol: hit.symbol,
          name: hit.name,
          weightBps: hit.weightBps
        })
        matchedTotalWeightBps += hit.weightBps
      } else {
        missingCompanies.push(targetKey)
      }
    }

    const passesMatch =
      query.matchMode === 'ALL'
        ? matchedCompanies.length === uniqueKeys.length
        : matchedCompanies.length > 0

    if (!passesMatch) continue

    results.push({
      entry,
      matchedCompanyCount: matchedCompanies.length,
      selectedCompanyCount: uniqueKeys.length,
      matchedTotalWeightBps: Math.min(BPS_SCALE, matchedTotalWeightBps),
      disclosureCoverageBps: computeCoverageBps(entry.holdings),
      matchedCompanies: matchedCompanies.sort((a, b) => b.weightBps - a.weightBps),
      missingCompanies
    })
  }

  results.sort((a, b) => {
    if (b.matchedCompanyCount !== a.matchedCompanyCount) {
      return b.matchedCompanyCount - a.matchedCompanyCount
    }
    if (b.matchedTotalWeightBps !== a.matchedTotalWeightBps) {
      return b.matchedTotalWeightBps - a.matchedTotalWeightBps
    }
    if (b.disclosureCoverageBps !== a.disclosureCoverageBps) {
      return b.disclosureCoverageBps - a.disclosureCoverageBps
    }
    return a.entry.fundCode.localeCompare(b.entry.fundCode)
  })

  return {
    maxCompaniesAllowed: MAX_DISCOVERY_COMPANY_SELECTION,
    appliedCompanyKeys: uniqueKeys,
    truncatedCompanySymbols,
    matchMode: query.matchMode,
    totalMatchedCount: results.length,
    results
  }
}

// ============================================================================
// 3. Expanded 10-Fund Overlap & Comparison Engine
// ============================================================================

export interface TenFundOverlapComparisonResult extends CustomFundsOverlapResult {
  maxFundsAllowed: typeof MAX_OVERLAP_COMPARE_FUNDS
  truncatedFundCodes: string[]
}

/**
 * Computes pairwise & multi-fund intersection overlap for up to **10 funds** (`maxFunds = 10`,
 * expanded from the legacy 5-fund ceiling).
 */
export function computeTenFundOverlapComparison(
  selectedFundCodes: readonly string[],
  allDisclosures: readonly CustomFundDisclosureRecord[],
  options?: { maxFunds?: number }
): TenFundOverlapComparisonResult {
  const cap = Math.max(
    1,
    Math.min(MAX_OVERLAP_COMPARE_FUNDS, Math.trunc(options?.maxFunds ?? MAX_OVERLAP_COMPARE_FUNDS))
  )

  const seen = new Set<string>()
  const applied: string[] = []
  const truncatedFundCodes: string[] = []

  for (const raw of selectedFundCodes) {
    const code = raw.trim().toUpperCase()
    if (!code || seen.has(code)) continue
    seen.add(code)
    if (applied.length < cap) {
      applied.push(code)
    } else {
      truncatedFundCodes.push(code)
    }
  }

  const base = computeCustomFundsOverlap(applied, allDisclosures)
  return {
    ...base,
    maxFundsAllowed: MAX_OVERLAP_COMPARE_FUNDS,
    truncatedFundCodes
  }
}

// ============================================================================
// 4. Multi-Quarter Historical Holdings & Region Evolution Diff
// ============================================================================

export type DisclosureScopeKind = 'top10' | 'full_portfolio'

export interface FundQuarterlyDisclosureSnapshot {
  fundCode: string
  reportDate: string // YYYY-MM-DD (e.g. '2026-09-30')
  quarterLabel: string // e.g. '2026Q3'
  disclosureScope: DisclosureScopeKind
  holdings: readonly DisclosedStockHoldingInput[]
  /** Optional explicit region weights in bps (e.g. { 'United States': 8600, 'Japan': 400 }). */
  regionWeightsBps?: Readonly<Record<string, number>>
}

export type QuarterlyHoldingChangeStatus =
  | 'uncomparable_no_prior'
  | 'entered_top10'
  | 'dropped_from_top10'
  | 'confirmed_new'
  | 'confirmed_exit'
  | 'increased'
  | 'decreased'
  | 'unchanged'

export interface QuarterlyHoldingDiffRow {
  underlyingKey: string
  symbol: string
  name: string
  market: Market | null
  currentRank: number | null
  priorRank: number | null
  rankDelta: number | null
  currentWeightBps: number | null
  priorWeightBps: number | null
  weightDeltaBps: number | null
  changeStatus: QuarterlyHoldingChangeStatus
  statusLabelZh: string
  statusLabelEn: string
}

export interface QuarterlyRegionDeltaRow {
  region: string
  currentWeightBps: number
  priorWeightBps: number | null
  deltaBps: number | null
}

export interface FundQuarterTransitionDiff {
  fundCode: string
  currentQuarterLabel: string
  currentReportDate: string
  currentScope: DisclosureScopeKind
  priorQuarterLabel: string | null
  priorReportDate: string | null
  priorScope: DisclosureScopeKind | null
  comparisonStatus: 'comparable' | 'no_comparable_prior_report'
  comparisonNoteZh: string
  comparisonNoteEn: string
  enteredOrNewCount: number
  droppedFromTop10Count: number
  confirmedExitCount: number
  increasedCount: number
  decreasedCount: number
  unchangedCount: number
  holdingsDiff: QuarterlyHoldingDiffRow[]
  regionEvolution: QuarterlyRegionDeltaRow[]
}

export interface MultiQuarterFundEvolutionResult {
  fundCode: string
  quarterCount: number
  transitions: FundQuarterTransitionDiff[]
  regionHistory: Array<{
    quarterLabel: string
    reportDate: string
    weightsByRegionBps: Record<string, number>
  }>
}

const CHANGE_STATUS_LABELS: Readonly<
  Record<QuarterlyHoldingChangeStatus, { zh: string; en: string }>
> = {
  uncomparable_no_prior: { zh: '无可比上期', en: 'No prior report' },
  entered_top10: { zh: '新进前十', en: 'Entered Top-10' },
  dropped_from_top10: { zh: '本期未进入前十', en: 'Not in Top-10 this quarter' },
  confirmed_new: { zh: '确认新建仓', en: 'Confirmed New Position' },
  confirmed_exit: { zh: '确认清仓退出', en: 'Confirmed Exit' },
  increased: { zh: '增持', en: 'Increased' },
  decreased: { zh: '减持', en: 'Decreased' },
  unchanged: { zh: '持平', en: 'Unchanged' }
}

function inferRegionFromHolding(h: DisclosedStockHoldingInput): string {
  if (h.region?.trim()) return h.region.trim()
  switch (h.market) {
    case 'US':
      return 'United States'
    case 'HK':
      return 'Hong Kong'
    case 'CN_A':
    case 'CN_ETF':
    case 'CN_OTC_FUND':
      return 'Mainland China'
    case 'JP':
      return 'Japan'
    case 'KR':
      return 'South Korea'
    default:
      return 'Global'
  }
}

function extractQuarterRegionWeights(snapshot: FundQuarterlyDisclosureSnapshot): Record<string, number> {
  if (snapshot.regionWeightsBps && Object.keys(snapshot.regionWeightsBps).length > 0) {
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(snapshot.regionWeightsBps)) {
      if (Number.isFinite(v) && v > 0) out[k] = Math.min(BPS_SCALE, Math.round(v))
    }
    return out
  }

  const out: Record<string, number> = {}
  for (const h of snapshot.holdings) {
    const w = Math.max(0, Math.trunc(h.weightBps))
    if (w <= 0) continue
    const region = inferRegionFromHolding(h)
    out[region] = Math.min(BPS_SCALE, (out[region] ?? 0) + w)
  }
  return out
}

function daysBetweenReportDates(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 9999
  return Math.round((b - a) / 86_400_000)
}

function indexSnapshotHoldings(
  holdings: readonly DisclosedStockHoldingInput[]
): Map<string, { symbol: string; name: string; market: Market | null; weightBps: number; rank: number }> {
  const ranked = [...holdings]
    .filter((h) => Number.isFinite(h.weightBps) && h.weightBps > 0)
    .sort((a, b) => b.weightBps - a.weightBps)

  const map = new Map<
    string,
    { symbol: string; name: string; market: Market | null; weightBps: number; rank: number }
  >()
  for (let i = 0; i < ranked.length; i += 1) {
    const h = ranked[i]
    const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market ?? null)
    if (!key) continue
    const prev = map.get(key)
    if (prev) {
      prev.weightBps += Math.trunc(h.weightBps)
    } else {
      map.set(key, {
        symbol: h.underlyingSymbol.trim().toUpperCase(),
        name: h.underlyingName.trim() || h.underlyingSymbol.trim().toUpperCase(),
        market: h.market ?? null,
        weightBps: Math.trunc(h.weightBps),
        rank: i + 1
      })
    }
  }
  return map
}

/**
 * Computes chronological multi-quarter holdings & region evolution diffs.
 *
 * STRICT TRUTHFULNESS INVARIANTS:
 * 1. If there is no prior report (or the prior report is > `maxGapDays` apart, default 200 days),
 *    marks `comparisonStatus: 'no_comparable_prior_report'` and sets EVERY holding's status to
 *    `'uncomparable_no_prior'` — NEVER marking all holdings NEW.
 * 2. When either quarter is `'top10'` (partial disclosure), stocks no longer listed are tagged
 *    `'dropped_from_top10'` ("本期未进入前十" / "Not in Top-10 this quarter") — NEVER `'confirmed_exit'`.
 *    Only `'full_portfolio'` <-> `'full_portfolio'` diffs may emit `'confirmed_new'` / `'confirmed_exit'`.
 */
export function computeFundQuarterlyHoldingsEvolution(
  quarters: readonly FundQuarterlyDisclosureSnapshot[],
  options?: { maxGapDays?: number }
): MultiQuarterFundEvolutionResult {
  if (quarters.length === 0) {
    return {
      fundCode: '',
      quarterCount: 0,
      transitions: [],
      regionHistory: []
    }
  }

  const maxGapDays = Math.max(90, Math.trunc(options?.maxGapDays ?? 200))
  const sorted = [...quarters].sort((a, b) => a.reportDate.localeCompare(b.reportDate))
  const fundCode = sorted[0].fundCode.trim()

  const regionHistory = sorted.map((q) => ({
    quarterLabel: q.quarterLabel,
    reportDate: q.reportDate,
    weightsByRegionBps: extractQuarterRegionWeights(q)
  }))

  const transitions: FundQuarterTransitionDiff[] = []

  for (let i = 0; i < sorted.length; i += 1) {
    const curr = sorted[i]
    const prevCandidate = i > 0 ? sorted[i - 1] : null
    const isComparablePrior =
      prevCandidate !== null &&
      daysBetweenReportDates(prevCandidate.reportDate, curr.reportDate) <= maxGapDays

    const currMap = indexSnapshotHoldings(curr.holdings)
    const currRegions = regionHistory[i].weightsByRegionBps

    if (!isComparablePrior || !prevCandidate) {
      const holdingsDiff: QuarterlyHoldingDiffRow[] = Array.from(currMap.entries()).map(
        ([key, item]) => ({
          underlyingKey: key,
          symbol: item.symbol,
          name: item.name,
          market: item.market,
          currentRank: item.rank,
          priorRank: null,
          rankDelta: null,
          currentWeightBps: item.weightBps,
          priorWeightBps: null,
          weightDeltaBps: null,
          changeStatus: 'uncomparable_no_prior',
          statusLabelZh: CHANGE_STATUS_LABELS.uncomparable_no_prior.zh,
          statusLabelEn: CHANGE_STATUS_LABELS.uncomparable_no_prior.en
        })
      )
      const regionEvolution: QuarterlyRegionDeltaRow[] = Object.entries(currRegions)
        .map(([region, w]) => ({
          region,
          currentWeightBps: w,
          priorWeightBps: null,
          deltaBps: null
        }))
        .sort((a, b) => b.currentWeightBps - a.currentWeightBps)

      transitions.push({
        fundCode: curr.fundCode.trim(),
        currentQuarterLabel: curr.quarterLabel,
        currentReportDate: curr.reportDate,
        currentScope: curr.disclosureScope,
        priorQuarterLabel: null,
        priorReportDate: null,
        priorScope: null,
        comparisonStatus: 'no_comparable_prior_report',
        comparisonNoteZh: '缺少可比上一期持仓报告，无法判定新进或退出',
        comparisonNoteEn: 'No comparable prior report; new/exit status cannot be determined',
        enteredOrNewCount: 0,
        droppedFromTop10Count: 0,
        confirmedExitCount: 0,
        increasedCount: 0,
        decreasedCount: 0,
        unchangedCount: 0,
        holdingsDiff,
        regionEvolution
      })
      continue
    }

    const prevMap = indexSnapshotHoldings(prevCandidate.holdings)
    const bothFullPortfolio =
      curr.disclosureScope === 'full_portfolio' && prevCandidate.disclosureScope === 'full_portfolio'

    const allKeys = new Set<string>([...currMap.keys(), ...prevMap.keys()])
    const holdingsDiff: QuarterlyHoldingDiffRow[] = []

    let enteredOrNewCount = 0
    let droppedFromTop10Count = 0
    let confirmedExitCount = 0
    let increasedCount = 0
    let decreasedCount = 0
    let unchangedCount = 0

    for (const key of allKeys) {
      const c = currMap.get(key)
      const p = prevMap.get(key)

      let status: QuarterlyHoldingChangeStatus
      if (c && !p) {
        status = bothFullPortfolio ? 'confirmed_new' : 'entered_top10'
        enteredOrNewCount += 1
      } else if (!c && p) {
        if (bothFullPortfolio) {
          status = 'confirmed_exit'
          confirmedExitCount += 1
        } else {
          status = 'dropped_from_top10'
          droppedFromTop10Count += 1
        }
      } else if (c && p) {
        if (c.weightBps > p.weightBps) {
          status = 'increased'
          increasedCount += 1
        } else if (c.weightBps < p.weightBps) {
          status = 'decreased'
          decreasedCount += 1
        } else {
          status = 'unchanged'
          unchangedCount += 1
        }
      } else {
        continue
      }

      const weightDeltaBps =
        c && p
          ? c.weightBps - p.weightBps
          : c && !p && bothFullPortfolio
            ? c.weightBps
            : !c && p && bothFullPortfolio
              ? -p.weightBps
              : null

      const rankDelta = c && p ? p.rank - c.rank : null

      holdingsDiff.push({
        underlyingKey: key,
        symbol: (c ?? p)!.symbol,
        name: (c ?? p)!.name,
        market: (c ?? p)!.market,
        currentRank: c?.rank ?? null,
        priorRank: p?.rank ?? null,
        rankDelta,
        currentWeightBps: c?.weightBps ?? null,
        priorWeightBps: p?.weightBps ?? null,
        weightDeltaBps,
        changeStatus: status,
        statusLabelZh: CHANGE_STATUS_LABELS[status].zh,
        statusLabelEn: CHANGE_STATUS_LABELS[status].en
      })
    }

    holdingsDiff.sort((a, b) => {
      const aRank = a.currentRank ?? 9999
      const bRank = b.currentRank ?? 9999
      if (aRank !== bRank) return aRank - bRank
      return (b.priorWeightBps ?? 0) - (a.priorWeightBps ?? 0)
    })

    const prevRegions = regionHistory[i - 1].weightsByRegionBps
    const allRegions = new Set<string>([...Object.keys(currRegions), ...Object.keys(prevRegions)])
    const regionEvolution: QuarterlyRegionDeltaRow[] = Array.from(allRegions)
      .map((region) => {
        const cw = currRegions[region] ?? 0
        const pw = prevRegions[region] ?? 0
        return {
          region,
          currentWeightBps: cw,
          priorWeightBps: pw,
          deltaBps: cw - pw
        }
      })
      .sort((a, b) => b.currentWeightBps - a.currentWeightBps || a.region.localeCompare(b.region))

    transitions.push({
      fundCode: curr.fundCode.trim(),
      currentQuarterLabel: curr.quarterLabel,
      currentReportDate: curr.reportDate,
      currentScope: curr.disclosureScope,
      priorQuarterLabel: prevCandidate.quarterLabel,
      priorReportDate: prevCandidate.reportDate,
      priorScope: prevCandidate.disclosureScope,
      comparisonStatus: 'comparable',
      comparisonNoteZh: bothFullPortfolio
        ? '基于完整持仓报告逐季对比（可确认新建仓与清仓）'
        : '基于前十大重仓季报对比（未出现标的仅表示未进入前十，不代表确认清仓）',
      comparisonNoteEn: bothFullPortfolio
        ? 'Full-portfolio quarterly comparison (confirmed entries & exits)'
        : 'Top-10 quarterly comparison (absent holdings mean "Not in Top-10 this quarter", not confirmed exits)',
      enteredOrNewCount,
      droppedFromTop10Count,
      confirmedExitCount,
      increasedCount,
      decreasedCount,
      unchangedCount,
      holdingsDiff,
      regionEvolution
    })
  }

  return {
    fundCode,
    quarterCount: sorted.length,
    transitions,
    regionHistory
  }
}

export type { QdiiCatalogCategory }
