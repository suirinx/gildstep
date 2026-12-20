// Pure financial analytics, benchmark comparison, buy-and-hold counterfactual,
// monthly heatmap, underwater drawdown, monthly risk ratios, Carino holding attribution,
// single-snapshot Sankey conservation, and Static X-Ray / Fee Drag engine.
// Zero Electron / DOM / SQLite dependencies.

import { tShared } from '../i18n/core'
import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  AccountRecord,
  AssetClass,
  BenchmarkBlendComponent,
  BenchmarkComparisonPoint,
  BenchmarkComparisonResult,
  BenchmarkDefinitionRecord,
  BenchmarkPointRecord,
  BenchmarkRebalanceFreq,
  BuyAndHoldComparisonResult,
  BuyAndHoldPoint,
  CashAccountBalance,
  ComputedPosition,
  CurrencyCode,
  FeeDragSummary,
  HoldingContributionItem,
  HoldingContributionKind,
  HoldingContributionResult,
  LedgerEventRecord,
  LedgerEventType,
  LedgerEventWithEntries,
  Market,
  MonthlyHeatmapResult,
  MonthlyReturnCell,
  PositionEntryRecord,
  PriceUnit,
  RiskMetricsResult,
  SankeyFlowResult,
  SankeyLink,
  SankeyNode,
  StaticXrayCheckItem,
  TwrPoint,
  UnderwaterPoint,
  UnderwaterResult,
  XraySeverity
} from '../types/domain'
import { type FxRateMapInput, resolveFxRateMicros } from './accounting'
import {
  BPS_SCALE,
  FX_SCALE,
  PRICE_SCALE,
  QTY_SCALE,
  convertMinorCurrency,
  currencyMinorFactor
} from './money'
import { parseIsoDateToUtcDay } from './returns'

// ---------------------------------------------------------------------------
// Built-in Benchmark Definitions (Schema v4/v8 — 10 Canonical Built-ins)
// ---------------------------------------------------------------------------

const BUILTIN_TIMESTAMP = '2026-01-01T00:00:00.000Z'

export function getBuiltinBenchmarkDefinitions(locale: AppLocale = getAppLocale()): readonly BenchmarkDefinitionRecord[] {
  return [
    {
      id: 'bm-csi300',
      code: 'CSI300',
      name: tShared(locale, 'backend:indexCsi300'),
      kind: 'index_price',
      currency: 'CNY',
      priceUnit: 'share',
      symbol: '000300',
      market: 'CN_A',
      providerSource: 'eastmoney_index',
      licenseNote: tShared(locale, 'backend:indexCsi300Note'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-csidiv',
      code: 'CSIDIV',
      name: tShared(locale, 'backend:indexDividend'),
      kind: 'index_price',
      currency: 'CNY',
      priceUnit: 'share',
      symbol: '000922',
      market: 'CN_A',
      providerSource: 'eastmoney_index',
      licenseNote: tShared(locale, 'backend:indexDividendNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-sp500',
      code: 'SP500',
      name: tShared(locale, 'backend:indexSp500'),
      kind: 'index_price',
      currency: 'USD',
      priceUnit: 'share',
      symbol: '^GSPC',
      market: 'US',
      providerSource: 'stooq_or_yahoo',
      licenseNote: tShared(locale, 'backend:indexSp500Note'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-ndx100',
      code: 'NDX100',
      name: tShared(locale, 'backend:indexNasdaq'),
      kind: 'index_price',
      currency: 'USD',
      priceUnit: 'share',
      symbol: '^NDX',
      market: 'US',
      providerSource: 'stooq_or_yahoo',
      licenseNote: tShared(locale, 'backend:indexNasdaqNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-hsi',
      code: 'HSI',
      name: tShared(locale, 'backend:indexHangSeng'),
      kind: 'index_price',
      currency: 'HKD',
      priceUnit: 'share',
      symbol: '^HSI',
      market: 'HK',
      providerSource: 'eastmoney_or_yahoo',
      licenseNote: tShared(locale, 'backend:indexHangSengNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-n225',
      code: 'N225',
      name: tShared(locale, 'backend:indexNikkei225'),
      kind: 'index_price',
      currency: 'JPY',
      priceUnit: 'share',
      symbol: '^N225',
      market: 'JP',
      providerSource: 'yahoo_v8',
      licenseNote: tShared(locale, 'backend:indexNikkei225Note'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-kospi',
      code: 'KOSPI',
      name: tShared(locale, 'backend:indexKospi'),
      kind: 'index_price',
      currency: 'KRW',
      priceUnit: 'share',
      symbol: '^KS11',
      market: 'KR',
      providerSource: 'yahoo_v8',
      licenseNote: tShared(locale, 'backend:indexKospiNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-gold-cn',
      code: 'GOLD_CN',
      name: tShared(locale, 'backend:indexChinaGold'),
      kind: 'gold_cn',
      currency: 'CNY',
      priceUnit: 'gram',
      symbol: 'AU9999',
      market: 'GOLD_CN',
      providerSource: 'sge_or_eastmoney',
      licenseNote: tShared(locale, 'backend:indexChinaGoldNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-gold-intl',
      code: 'GOLD_INTL',
      name: tShared(locale, 'backend:indexWorldGold'),
      kind: 'gold_intl',
      currency: 'USD',
      priceUnit: 'oz',
      symbol: 'XAUUSD',
      market: 'GOLD_INTL',
      providerSource: 'stooq_or_spot',
      licenseNote: tShared(locale, 'backend:indexWorldGoldNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    },
    {
      id: 'bm-cpi-cn',
      code: 'CPI_CN',
      name: tShared(locale, 'backend:indexCpi'),
      kind: 'cpi_monthly',
      currency: 'CNY',
      priceUnit: 'fiat',
      symbol: 'CN_CPI_INDEX',
      market: 'CASH_FI',
      providerSource: 'nbs_manual_import',
      licenseNote:
        tShared(locale, 'backend:indexCpiNote'),
      blendComponentsJson: null,
      rebalanceFreq: 'none',
      isBuiltin: true,
      active: true,
      createdAt: BUILTIN_TIMESTAMP,
      updatedAt: BUILTIN_TIMESTAMP
    }
  ]
}

// Keep the historical migration seed stable. Only presentation and the isolated demo are localized.
export const BUILTIN_BENCHMARK_DEFINITIONS = getBuiltinBenchmarkDefinitions('zh-CN')
const englishBenchmarks = getBuiltinBenchmarkDefinitions('en')

export function localizeBenchmark(
  benchmark: BenchmarkDefinitionRecord,
  locale: AppLocale = getAppLocale()
): BenchmarkDefinitionRecord {
  if (!benchmark.isBuiltin) {
    // Preserve custom names and notes, including data imported from an external source.
    return benchmark.kind === 'custom_blend' && benchmark.licenseNote === tShared('zh-CN', 'backend:userBenchmark')
      ? { ...benchmark, licenseNote: tShared(locale, 'backend:userBenchmark') }
      : benchmark
  }
  const original = BUILTIN_BENCHMARK_DEFINITIONS.find((item) => item.id === benchmark.id)
  const translated = englishBenchmarks.find((item) => item.id === benchmark.id)
  if (!original || !translated) return benchmark
  const label = locale === 'en' ? translated : original
  return {
    ...benchmark,
    name: benchmark.name === original.name || benchmark.name === translated.name ? label.name : benchmark.name,
    licenseNote: benchmark.licenseNote === original.licenseNote || benchmark.licenseNote === translated.licenseNote
      ? label.licenseNote
      : benchmark.licenseNote
  }
}

// ---------------------------------------------------------------------------
// Internal Date & Formatting Helpers
// ---------------------------------------------------------------------------

function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!match) return null
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  if (month < 1 || month > 12) return null
  const maxDay = daysInCalendarMonth(year, month)
  if (day < 1 || day > maxDay) return null
  return { year, month, day }
}

function getRebalanceBucket(dateStr: string, freq: BenchmarkRebalanceFreq): string {
  if (freq === 'none') return 'NONE'
  const parts = parseIsoDateParts(dateStr)
  if (!parts) return dateStr.slice(0, 7)
  if (freq === 'monthly') {
    return `${parts.year}-${String(parts.month).padStart(2, '0')}`
  }
  if (freq === 'quarterly') {
    const quarter = Math.floor((parts.month - 1) / 3) + 1
    return `${parts.year}-Q${quarter}`
  }
  return `${parts.year}`
}

function extractIsoDatePrefix(timestampOrDate: string | null | undefined): string | null {
  if (!timestampOrDate) return null
  const prefix = timestampOrDate.slice(0, 10)
  return parseIsoDateToUtcDay(prefix) !== null ? prefix : null
}

function formatPercent(ratio: number, decimals = 1): string {
  return `${(ratio * 100).toFixed(decimals)}%`
}

// ---------------------------------------------------------------------------
// 1. Benchmark Comparison (Standard, CPI Purchasing Power & Custom Blends)
// ---------------------------------------------------------------------------

export interface ComputeBenchmarkComparisonInput {
  benchmark: BenchmarkDefinitionRecord
  twrPoints: readonly TwrPoint[]
  /** Direct point series for non-blend benchmarks */
  benchmarkPoints?: readonly BenchmarkPointRecord[]
  /** Component point series for custom_blend benchmarks keyed by component benchmarkId */
  componentPointsByBenchmarkId?: Record<string, readonly BenchmarkPointRecord[]>
  /** Optional component definitions so custom blends respect cpi_monthly components */
  componentDefinitionsById?: Record<string, BenchmarkDefinitionRecord>
  /** Optional FX multiplier map (pointDate -> rateMicros from benchmark currency to base currency) */
  fxRateToBaseByDate?: Record<string, number>
  fromDate?: string
  toDate?: string
}

function buildDirectLevelResolver(
  kind: BenchmarkDefinitionRecord['kind'],
  points: readonly BenchmarkPointRecord[],
  fxRateToBaseByDate?: Record<string, number>
): { hasAnyData: boolean; resolve: (date: string) => number | null } {
  const applyFx = fxRateToBaseByDate !== undefined

  if (kind === 'cpi_monthly') {
    // Strictly index by YYYY-MM using the stored purchasing-power index level (e.g., 100.000000).
    // Never interpret YoY % as a monthly return; step monthly cleanly and return null if month missing.
    const byMonth = new Map<string, { pointDate: string; valueScaled: number }>()
    for (const pt of points) {
      if (!Number.isFinite(pt.valueScaled) || pt.valueScaled <= 0) continue
      const ym = pt.pointDate.slice(0, 7)
      const prev = byMonth.get(ym)
      if (!prev || pt.pointDate >= prev.pointDate) {
        byMonth.set(ym, { pointDate: pt.pointDate, valueScaled: pt.valueScaled })
      }
    }
    return {
      hasAnyData: byMonth.size > 0,
      resolve: (date: string): number | null => {
        const ym = date.slice(0, 7)
        const rec = byMonth.get(ym)
        if (!rec) return null
        if (applyFx) {
          const fx = fxRateToBaseByDate[date] ?? fxRateToBaseByDate[rec.pointDate]
          if (!fx || !Number.isFinite(fx) || fx <= 0) return null
          return (rec.valueScaled / PRICE_SCALE) * (fx / FX_SCALE)
        }
        return rec.valueScaled / PRICE_SCALE
      }
    }
  }

  const byDate = new Map<string, number>()
  for (const pt of points) {
    if (!Number.isFinite(pt.valueScaled) || pt.valueScaled <= 0) continue
    byDate.set(pt.pointDate, pt.valueScaled)
  }

  return {
    hasAnyData: byDate.size > 0,
    resolve: (date: string): number | null => {
      const scaled = byDate.get(date)
      if (scaled === undefined || scaled <= 0) return null
      if (applyFx) {
        const fx = fxRateToBaseByDate[date]
        if (!fx || !Number.isFinite(fx) || fx <= 0) return null
        return (scaled / PRICE_SCALE) * (fx / FX_SCALE)
      }
      return scaled / PRICE_SCALE
    }
  }
}

function parseBlendComponents(json: string | null): BenchmarkBlendComponent[] | null {
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const components: BenchmarkBlendComponent[] = []
    let sum = 0
    for (const item of parsed) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof (item as BenchmarkBlendComponent).benchmarkId !== 'string' ||
        typeof (item as BenchmarkBlendComponent).weightBps !== 'number' ||
        !Number.isInteger((item as BenchmarkBlendComponent).weightBps) ||
        (item as BenchmarkBlendComponent).weightBps <= 0
      ) {
        return null
      }
      const comp = item as BenchmarkBlendComponent
      components.push({ benchmarkId: comp.benchmarkId, weightBps: comp.weightBps })
      sum += comp.weightBps
    }
    if (sum !== BPS_SCALE) return null
    return components
  } catch {
    return null
  }
}

export function computeBenchmarkComparison(
  input: ComputeBenchmarkComparisonInput,
  locale: AppLocale = getAppLocale()
): BenchmarkComparisonResult {
  const { fromDate, toDate } = input
  const benchmark = localizeBenchmark(input.benchmark, locale)

  const orderedTwr = [...input.twrPoints]
    .filter((pt) => {
      if (fromDate && pt.snapshotDate < fromDate) return false
      if (toDate && pt.snapshotDate > toDate) return false
      return true
    })
    .sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate))

  const baseEmpty = (
    status: BenchmarkComparisonResult['status'],
    statusReason: string
  ): BenchmarkComparisonResult => ({
    benchmarkId: benchmark.id,
    benchmarkName: benchmark.name,
    kind: benchmark.kind,
    currency: benchmark.currency,
    licenseNote: benchmark.licenseNote,
    commonStartDate: null,
    missingDates: [],
    points: [],
    portfolioTotalReturn: null,
    benchmarkTotalReturn: null,
    alpha: null,
    status,
    statusReason
  })

  if (orderedTwr.length === 0) {
    return baseEmpty('insufficient_overlap', tShared(locale, 'backend:compareNoSnapshots'))
  }

  // Case A: Custom weighted blend benchmark with configurable rebalancing
  if (benchmark.kind === 'custom_blend') {
    const components = parseBlendComponents(benchmark.blendComponentsJson)
    if (!components) {
      return baseEmpty('missing_data', tShared(locale, 'backend:compareInvalidBlend'))
    }

    const resolvers = components.map((comp) => {
      const compPts = input.componentPointsByBenchmarkId?.[comp.benchmarkId] ?? []
      const compDef = input.componentDefinitionsById?.[comp.benchmarkId]
      const compKind = compDef?.kind ?? 'index_price'
      return {
        comp,
        weight: comp.weightBps / BPS_SCALE,
        resolver: buildDirectLevelResolver(compKind, compPts)
      }
    })

    if (resolvers.some((r) => !r.resolver.hasAnyData)) {
      return baseEmpty('missing_data', tShared(locale, 'backend:compareMissingComponents'))
    }

    // Find first common date where portfolio NAV and ALL blend components have valid values
    let startIndex = -1
    let startLevels: number[] = []
    for (let i = 0; i < orderedTwr.length; i += 1) {
      const pt = orderedTwr[i]
      if (pt.navUnit === null || pt.navUnit <= 0 || pt.breakReason !== null) continue
      const levels: number[] = []
      let allPresent = true
      for (const r of resolvers) {
        const lvl = r.resolver.resolve(pt.snapshotDate)
        if (lvl === null || lvl <= 0) {
          allPresent = false
          break
        }
        levels.push(lvl)
      }
      if (allPresent) {
        startIndex = i
        startLevels = levels
        break
      }
    }

    if (startIndex < 0) {
      return baseEmpty('insufficient_overlap', tShared(locale, 'backend:compareBlendNoOverlap'))
    }

    const commonStartDate = orderedTwr[startIndex].snapshotDate
    const basePortfolioNav = orderedTwr[startIndex].navUnit!

    // Virtual blend holdings initialized at commonStartDate to target weights (total NAV = 1.0)
    const units = resolvers.map((r, idx) => r.weight / startLevels[idx])
    let lastRebalanceBucket = getRebalanceBucket(commonStartDate, benchmark.rebalanceFreq)

    const points: BenchmarkComparisonPoint[] = []
    const missingDates: string[] = []
    let validOverlapCount = 0
    let lastValidPoint: BenchmarkComparisonPoint | null = null

    for (let i = startIndex; i < orderedTwr.length; i += 1) {
      const pt = orderedTwr[i]
      const pNav =
        pt.navUnit !== null && pt.navUnit > 0 && pt.breakReason === null
          ? pt.navUnit / basePortfolioNav
          : null

      const levels: number[] = []
      let allPresent = true
      for (const r of resolvers) {
        const lvl = r.resolver.resolve(pt.snapshotDate)
        if (lvl === null || lvl <= 0) {
          allPresent = false
          break
        }
        levels.push(lvl)
      }

      if (!allPresent) {
        missingDates.push(pt.snapshotDate)
        points.push({
          date: pt.snapshotDate,
          portfolioNav: pNav,
          benchmarkNav: null,
          excessBps: null,
          gapReason: pt.breakReason ?? 'missing_blend_component'
        })
        continue
      }

      // Mark-to-market blend value BEFORE periodic rebalancing at current date
      let bNav = 0
      for (let c = 0; c < units.length; c += 1) {
        bNav += units[c] * levels[c]
      }

      // Rebalance to target weights when entering a new rebalance bucket
      if (benchmark.rebalanceFreq !== 'none') {
        const bucket = getRebalanceBucket(pt.snapshotDate, benchmark.rebalanceFreq)
        if (bucket !== lastRebalanceBucket) {
          for (let c = 0; c < units.length; c += 1) {
            units[c] = (resolvers[c].weight * bNav) / levels[c]
          }
          lastRebalanceBucket = bucket
        }
      }

      const excessBps = pNav !== null ? Math.round((pNav - bNav) * BPS_SCALE) : null
      const compPoint: BenchmarkComparisonPoint = {
        date: pt.snapshotDate,
        portfolioNav: pNav,
        benchmarkNav: bNav,
        excessBps,
        gapReason: pt.breakReason ?? null
      }
      points.push(compPoint)
      if (pNav !== null) {
        validOverlapCount += 1
        lastValidPoint = compPoint
      }
    }

    if (validOverlapCount < 2 || !lastValidPoint || lastValidPoint.portfolioNav === null || lastValidPoint.benchmarkNav === null) {
      return {
        benchmarkId: benchmark.id,
        benchmarkName: benchmark.name,
        kind: benchmark.kind,
        currency: benchmark.currency,
        licenseNote: benchmark.licenseNote,
        commonStartDate,
        missingDates,
        points,
        portfolioTotalReturn: null,
        benchmarkTotalReturn: null,
        alpha: null,
        status: 'insufficient_overlap',
        statusReason: tShared(locale, 'backend:compareShortPeriod')
      }
    }

    const portfolioTotalReturn = lastValidPoint.portfolioNav - 1
    const benchmarkTotalReturn = lastValidPoint.benchmarkNav - 1
    return {
      benchmarkId: benchmark.id,
      benchmarkName: benchmark.name,
      kind: benchmark.kind,
      currency: benchmark.currency,
      licenseNote: benchmark.licenseNote,
      commonStartDate,
      missingDates,
      points,
      portfolioTotalReturn,
      benchmarkTotalReturn,
      alpha: portfolioTotalReturn - benchmarkTotalReturn,
      status: 'ok',
      statusReason:
        missingDates.length > 0
          ? tShared(locale, 'backend:compareBlendGaps', { total: missingDates.length })
          : null
    }
  }

  // Case B: Single-series benchmark (index_price, index_total_return, gold_cn, gold_intl, cpi_monthly)
  const resolver = buildDirectLevelResolver(
    benchmark.kind,
    input.benchmarkPoints ?? [],
    input.fxRateToBaseByDate
  )
  if (!resolver.hasAnyData) {
    return baseEmpty('missing_data', tShared(locale, 'backend:compareMissingData'))
  }

  let startIndex = -1
  let baseBenchmarkLevel = 0
  for (let i = 0; i < orderedTwr.length; i += 1) {
    const pt = orderedTwr[i]
    if (pt.navUnit === null || pt.navUnit <= 0 || pt.breakReason !== null) continue
    const lvl = resolver.resolve(pt.snapshotDate)
    if (lvl !== null && lvl > 0) {
      startIndex = i
      baseBenchmarkLevel = lvl
      break
    }
  }

  if (startIndex < 0) {
    return baseEmpty('insufficient_overlap', tShared(locale, 'backend:compareNoOverlap'))
  }

  const commonStartDate = orderedTwr[startIndex].snapshotDate
  const basePortfolioNav = orderedTwr[startIndex].navUnit!
  const missingGapReason =
    benchmark.kind === 'cpi_monthly' ? 'missing_cpi_month' : 'missing_benchmark_data'

  const points: BenchmarkComparisonPoint[] = []
  const missingDates: string[] = []
  let validOverlapCount = 0
  let lastValidPoint: BenchmarkComparisonPoint | null = null

  for (let i = startIndex; i < orderedTwr.length; i += 1) {
    const pt = orderedTwr[i]
    const pNav =
      pt.navUnit !== null && pt.navUnit > 0 && pt.breakReason === null
        ? pt.navUnit / basePortfolioNav
        : null
    const lvl = resolver.resolve(pt.snapshotDate)
    const bNav = lvl !== null && lvl > 0 ? lvl / baseBenchmarkLevel : null

    if (bNav === null) {
      missingDates.push(pt.snapshotDate)
    }

    const excessBps =
      pNav !== null && bNav !== null ? Math.round((pNav - bNav) * BPS_SCALE) : null
    const gapReason = pt.breakReason ?? (bNav === null ? missingGapReason : null)

    const compPoint: BenchmarkComparisonPoint = {
      date: pt.snapshotDate,
      portfolioNav: pNav,
      benchmarkNav: bNav,
      excessBps,
      gapReason
    }
    points.push(compPoint)

    if (pNav !== null && bNav !== null) {
      validOverlapCount += 1
      lastValidPoint = compPoint
    }
  }

  if (
    validOverlapCount < 2 ||
    !lastValidPoint ||
    lastValidPoint.portfolioNav === null ||
    lastValidPoint.benchmarkNav === null
  ) {
    return {
      benchmarkId: benchmark.id,
      benchmarkName: benchmark.name,
      kind: benchmark.kind,
      currency: benchmark.currency,
      licenseNote: benchmark.licenseNote,
      commonStartDate,
      missingDates,
      points,
      portfolioTotalReturn: null,
      benchmarkTotalReturn: null,
      alpha: null,
      status: 'insufficient_overlap',
      statusReason: tShared(locale, 'backend:compareShortPeriod')
    }
  }

  const portfolioTotalReturn = lastValidPoint.portfolioNav - 1
  const benchmarkTotalReturn = lastValidPoint.benchmarkNav - 1

  return {
    benchmarkId: benchmark.id,
    benchmarkName: benchmark.name,
    kind: benchmark.kind,
    currency: benchmark.currency,
    licenseNote: benchmark.licenseNote,
    commonStartDate,
    missingDates,
    points,
    portfolioTotalReturn,
    benchmarkTotalReturn,
    alpha: portfolioTotalReturn - benchmarkTotalReturn,
    status: 'ok',
    statusReason:
      missingDates.length > 0
        ? tShared(locale, 'backend:compareGaps', { total: missingDates.length })
        : null
  }
}

// ---------------------------------------------------------------------------
// 2. Buy-and-Hold Counterfactual Shadow Engine
// ---------------------------------------------------------------------------

export interface ShadowInitialHolding {
  instrumentId: string
  symbol: string
  currency: CurrencyCode
  quantityScaled: number // 1e8 scale
  priceUnit?: PriceUnit
}

export interface ShadowInitialCash {
  currency: CurrencyCode
  amountMinor: number
}

export interface ShadowCorporateAction {
  date: string // YYYY-MM-DD
  instrumentId: string
  type: 'SPLIT' | 'DIVIDEND'
  /** For SPLIT: split ratio scaled by 1e6 (e.g. 2:1 -> 2_000_000) */
  splitRatioMicros?: number
  /** For DIVIDEND: cash dividend per 1.0 unit in instrument's currency scaled by 1e6 */
  dividendPerUnitScaled?: number
  /** Optional exact total dividend cashflow in minor units (paired with dividendBasisQtyScaled to avoid per-share rounding drift). */
  dividendGrossMinor?: number
  /** Optional exact held quantity (scaled by QTY_SCALE) on which dividendGrossMinor was paid. */
  dividendBasisQtyScaled?: number
  currency?: CurrencyCode
}

export interface ShadowDayInput {
  date: string // YYYY-MM-DD
  actualNav: number | null
  actualBreakReason?: string | null
  bodExternalCashflowBaseMinor: number
  pricesByInstrumentId: Record<string, number | null | undefined>
  fxToBaseByCurrency: Record<string, number | null | undefined>
}

export interface ComputeBuyAndHoldInput {
  baseCurrency: CurrencyCode
  initialHoldings: readonly ShadowInitialHolding[]
  initialCash: readonly ShadowInitialCash[]
  days: readonly ShadowDayInput[]
  corporateActions?: readonly ShadowCorporateAction[]
}

function resolveDayFxRatio(
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxMap: Record<string, number | null | undefined>
): number | null {
  if (currency === baseCurrency) return 1.0
  const direct = fxMap[currency] ?? fxMap[`${currency}/${baseCurrency}`]
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
    return direct / FX_SCALE
  }
  return null
}

export function computeBuyAndHoldShadow(
  input: ComputeBuyAndHoldInput,
  locale: AppLocale = getAppLocale()
): BuyAndHoldComparisonResult {
  const ruleSummary = tShared(locale, 'backend:shadowRules')
  const orderedDays = [...input.days].sort((a, b) => a.date.localeCompare(b.date))
  const activeInitialHoldings = input.initialHoldings.filter(
    (h) => Number.isFinite(h.quantityScaled) && h.quantityScaled > 0
  )
  const frozenHoldingsCount = activeInitialHoldings.length

  if (orderedDays.length < 2) {
    return {
      startDate: orderedDays[0]?.date ?? null,
      frozenHoldingsCount,
      ruleSummary,
      points: [],
      actualTotalReturn: null,
      shadowTotalReturn: null,
      timingAlpha: null,
      status: 'insufficient_data',
      statusReason: tShared(locale, 'backend:shadowTooShort')
    }
  }

  // Chronologically ordered corporate actions (preserving input order for same-date seqInDay)
  // so multi-day snapshot gaps consume every action strictly in (prevSnapshotDate, day.date] (P1-03).
  const orderedActions: ShadowCorporateAction[] = (input.corporateActions ?? [])
    .map((act, idx) => ({ act, idx }))
    .sort((a, b) => a.act.date.localeCompare(b.act.date) || a.idx - b.idx)
    .map((x) => x.act)
  let actionCursor = 0
  const startSnapDate = orderedDays[0].date
  while (actionCursor < orderedActions.length && orderedActions[actionCursor].date <= startSnapDate) {
    actionCursor += 1
  }

  // Shadow state: real (unscaled) unit quantities per instrumentId, and minor cash per currency
  const holdingMeta = new Map<string, ShadowInitialHolding>()
  const shadowQty = new Map<string, number>()
  for (const h of activeInitialHoldings) {
    holdingMeta.set(h.instrumentId, h)
    shadowQty.set(h.instrumentId, (shadowQty.get(h.instrumentId) ?? 0) + h.quantityScaled / QTY_SCALE)
  }

  const shadowCash = new Map<CurrencyCode, number>()
  for (const c of input.initialCash) {
    if (!Number.isFinite(c.amountMinor) || c.amountMinor === 0) continue
    shadowCash.set(c.currency, (shadowCash.get(c.currency) ?? 0) + c.amountMinor)
  }

  const baseMinorFactor = currencyMinorFactor(input.baseCurrency)

  const valueShadowPortfolio = (
    day: ShadowDayInput
  ): { ok: true; totalBaseMinor: number } | { ok: false; reason: string } => {
    let total = 0

    for (const [instrumentId, qty] of shadowQty.entries()) {
      if (qty <= 1e-12) continue
      const meta = holdingMeta.get(instrumentId)!
      const priceScaled = day.pricesByInstrumentId[instrumentId]
      if (typeof priceScaled !== 'number' || !Number.isFinite(priceScaled) || priceScaled <= 0) {
        return { ok: false, reason: `missing_shadow_price:${meta.symbol}` }
      }
      const fx = resolveDayFxRatio(meta.currency, input.baseCurrency, day.fxToBaseByCurrency)
      if (fx === null) {
        return { ok: false, reason: `missing_shadow_fx:${meta.currency}` }
      }
      total += qty * (priceScaled / PRICE_SCALE) * fx * baseMinorFactor
    }

    for (const [currency, cashMinor] of shadowCash.entries()) {
      if (Math.abs(cashMinor) <= 1e-9) continue
      const fx = resolveDayFxRatio(currency, input.baseCurrency, day.fxToBaseByCurrency)
      if (fx === null) {
        return { ok: false, reason: `missing_shadow_fx:${currency}` }
      }
      const cashMinorFactor = currencyMinorFactor(currency)
      total += cashMinor * (baseMinorFactor / cashMinorFactor) * fx
    }

    return { ok: true, totalBaseMinor: total }
  }

  const startDate = orderedDays[0].date
  const day0 = orderedDays[0]
  const day0Val = valueShadowPortfolio(day0)

  if (!day0Val.ok) {
    return {
      startDate,
      frozenHoldingsCount,
      ruleSummary,
      points: [
        {
          date: startDate,
          actualNav: day0.actualNav !== null && day0.actualNav > 0 ? 1.0 : null,
          shadowNav: null,
          alphaBps: null,
          gapReason: day0Val.reason
        }
      ],
      actualTotalReturn: null,
      shadowTotalReturn: null,
      timingAlpha: null,
      status: 'broken_chain',
      statusReason: tShared(locale, 'backend:shadowMissingStart', { startDate, reason: day0Val.reason })
    }
  }

  if (day0Val.totalBaseMinor <= 0) {
    return {
      startDate,
      frozenHoldingsCount,
      ruleSummary,
      points: [],
      actualTotalReturn: null,
      shadowTotalReturn: null,
      timingAlpha: null,
      status: 'insufficient_data',
      statusReason: tShared(locale, 'backend:shadowZero')
    }
  }

  const actualBaseNav =
    day0.actualNav !== null && day0.actualNav > 0 && !day0.actualBreakReason ? day0.actualNav : null

  const points: BuyAndHoldPoint[] = [
    {
      date: startDate,
      actualNav: actualBaseNav !== null ? 1.0 : null,
      shadowNav: 1.0,
      alphaBps: actualBaseNav !== null ? 0 : null,
      gapReason: day0.actualBreakReason ?? null
    }
  ]

  let prevShadowValueBase = day0Val.totalBaseMinor
  let currentShadowNav = 1.0
  let broken = false
  let breakReasonSummary: string | null = null

  for (let i = 1; i < orderedDays.length; i += 1) {
    const day = orderedDays[i]
    const normActualNav =
      actualBaseNav !== null &&
      day.actualNav !== null &&
      day.actualNav > 0 &&
      !day.actualBreakReason
        ? day.actualNav / actualBaseNav
        : null

    if (broken) {
      points.push({
        date: day.date,
        actualNav: normActualNav,
        shadowNav: null,
        alphaBps: null,
        gapReason: 'prior_shadow_break'
      })
      continue
    }

    // Step A: Apply identical BOD external cashflow proportionally across current shadow weights
    const cf = Number.isFinite(day.bodExternalCashflowBaseMinor)
      ? day.bodExternalCashflowBaseMinor
      : 0
    const denom = prevShadowValueBase + cf
    if (denom <= 0) {
      broken = true
      breakReasonSummary = tShared(locale, 'backend:shadowRedemption', { date: day.date })
      points.push({
        date: day.date,
        actualNav: normActualNav,
        shadowNav: null,
        alphaBps: null,
        gapReason: 'shadow_over_redemption'
      })
      continue
    }

    // Collect ALL corporate actions strictly in (prevSnapshotDate, day.date] in chronological order (P1-03)
    const intervalActions: ShadowCorporateAction[] = []
    while (actionCursor < orderedActions.length && orderedActions[actionCursor].date <= day.date) {
      intervalActions.push(orderedActions[actionCursor])
      actionCursor += 1
    }
    const hasStrictIntermediateAction = intervalActions.some((act) => act.date < day.date)
    if (cf !== 0 && hasStrictIntermediateAction) {
      broken = true
      breakReasonSummary = tShared(locale, 'backend:shadowRedemption', { date: day.date })
      points.push({
        date: day.date,
        actualNav: normActualNav,
        shadowNav: null,
        alphaBps: null,
        gapReason: 'shadow_gap_cashflow_with_corp_action'
      })
      continue
    }

    if (cf !== 0) {
      const scaleFactor = denom / prevShadowValueBase
      for (const [instrumentId, qty] of shadowQty.entries()) {
        shadowQty.set(instrumentId, qty * scaleFactor)
      }
      for (const [currency, cashMinor] of shadowCash.entries()) {
        shadowCash.set(currency, cashMinor * scaleFactor)
      }
    }

    // Step B: Process ALL corporate actions (SPLIT & DIVIDEND) across (prevSnapshotDate, day.date]
    if (intervalActions.length > 0) {
      for (const act of intervalActions) {
        const currentQty = shadowQty.get(act.instrumentId)
        if (currentQty === undefined || currentQty <= 1e-12) continue

        if (act.type === 'SPLIT') {
          const ratioMicros = act.splitRatioMicros
          if (typeof ratioMicros === 'number' && Number.isFinite(ratioMicros) && ratioMicros > 0) {
            shadowQty.set(act.instrumentId, currentQty * (ratioMicros / 1_000_000))
          }
        } else if (act.type === 'DIVIDEND') {
          const meta = holdingMeta.get(act.instrumentId)!
          const divCurrency = act.currency ?? meta.currency
          let divMinor = 0
          if (
            typeof act.dividendGrossMinor === 'number' &&
            Number.isFinite(act.dividendGrossMinor) &&
            act.dividendGrossMinor > 0 &&
            typeof act.dividendBasisQtyScaled === 'number' &&
            Number.isFinite(act.dividendBasisQtyScaled) &&
            act.dividendBasisQtyScaled > 0
          ) {
            const basisUnits = act.dividendBasisQtyScaled / QTY_SCALE
            divMinor = act.dividendGrossMinor * (currentQty / basisUnits)
          } else {
            const divScaled = act.dividendPerUnitScaled
            if (typeof divScaled === 'number' && Number.isFinite(divScaled) && divScaled > 0) {
              divMinor =
                currentQty * (divScaled / PRICE_SCALE) * currencyMinorFactor(divCurrency)
            }
          }
          if (divMinor > 0) {
            shadowCash.set(divCurrency, (shadowCash.get(divCurrency) ?? 0) + divMinor)
          }
        }
      }
    }

    // Step C: Value shadow portfolio at end-of-day prices & FX (never fabricate missing prices)
    const valRes = valueShadowPortfolio(day)
    if (!valRes.ok) {
      broken = true
      breakReasonSummary = tShared(locale, 'backend:shadowMissing', { date: day.date, reason: valRes.reason })
      points.push({
        date: day.date,
        actualNav: normActualNav,
        shadowNav: null,
        alphaBps: null,
        gapReason: valRes.reason
      })
      continue
    }

    if (valRes.totalBaseMinor < 0) {
      broken = true
      breakReasonSummary = tShared(locale, 'backend:shadowNegative', { date: day.date })
      points.push({
        date: day.date,
        actualNav: normActualNav,
        shadowNav: null,
        alphaBps: null,
        gapReason: 'shadow_negative_valuation'
      })
      continue
    }

    const dailyShadowReturn = valRes.totalBaseMinor / denom - 1
    currentShadowNav = currentShadowNav * (1 + dailyShadowReturn)
    prevShadowValueBase = valRes.totalBaseMinor

    const alphaBps =
      normActualNav !== null ? Math.round((normActualNav - currentShadowNav) * BPS_SCALE) : null

    points.push({
      date: day.date,
      actualNav: normActualNav,
      shadowNav: currentShadowNav,
      alphaBps,
      gapReason: day.actualBreakReason ?? null
    })
  }

  if (broken) {
    return {
      startDate,
      frozenHoldingsCount,
      ruleSummary,
      points,
      actualTotalReturn: null,
      shadowTotalReturn: null,
      timingAlpha: null,
      status: 'broken_chain',
      statusReason: breakReasonSummary
    }
  }

  const last = points[points.length - 1]
  const shadowTotalReturn = last.shadowNav !== null ? last.shadowNav - 1 : null
  const actualTotalReturn = last.actualNav !== null ? last.actualNav - 1 : null
  const timingAlpha =
    actualTotalReturn !== null && shadowTotalReturn !== null
      ? actualTotalReturn - shadowTotalReturn
      : null

  return {
    startDate,
    frozenHoldingsCount,
    ruleSummary,
    points,
    actualTotalReturn,
    shadowTotalReturn,
    timingAlpha,
    status: 'ok',
    statusReason: null
  }
}

// ---------------------------------------------------------------------------
// 3. Monthly Return Heatmap
// ---------------------------------------------------------------------------

export function computeMonthlyHeatmap(
  twrPoints: readonly TwrPoint[],
  todayIso: string
): MonthlyHeatmapResult {
  if (twrPoints.length === 0) {
    return { years: [], cells: [], yearlyTotals: {} }
  }

  const ordered = [...twrPoints].sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate))
  const todayParts = parseIsoDateParts(todayIso)
  const todayYm = todayParts
    ? `${todayParts.year}-${String(todayParts.month).padStart(2, '0')}`
    : todayIso.slice(0, 7)
  const todayMonthEnded = todayParts
    ? todayParts.day >= daysInCalendarMonth(todayParts.year, todayParts.month)
    : false

  interface MonthBucket {
    year: number
    month: number
    snapshotCount: number
    validReturnCount: number
    hasBreak: boolean
    compoundedFactor: number
  }

  const buckets = new Map<string, MonthBucket>()
  const yearSet = new Set<number>()

  for (const pt of ordered) {
    const parts = parseIsoDateParts(pt.snapshotDate)
    if (!parts) continue
    const ym = `${parts.year}-${String(parts.month).padStart(2, '0')}`
    yearSet.add(parts.year)

    let bucket = buckets.get(ym)
    if (!bucket) {
      bucket = {
        year: parts.year,
        month: parts.month,
        snapshotCount: 0,
        validReturnCount: 0,
        hasBreak: false,
        compoundedFactor: 1.0
      }
      buckets.set(ym, bucket)
    }

    bucket.snapshotCount += 1
    if (pt.breakReason !== null) {
      bucket.hasBreak = true
    } else if (pt.dailyReturn !== null && Number.isFinite(pt.dailyReturn)) {
      bucket.validReturnCount += 1
      bucket.compoundedFactor *= 1 + pt.dailyReturn
    }
  }

  const years = Array.from(yearSet).sort((a, b) => a - b)
  const cells: MonthlyReturnCell[] = []
  const yearlyTotals: MonthlyHeatmapResult['yearlyTotals'] = {}

  for (const year of years) {
    const yearCells: MonthlyReturnCell[] = []

    for (let month = 1; month <= 12; month += 1) {
      const ym = `${year}-${String(month).padStart(2, '0')}`
      const bucket = buckets.get(ym)

      if (!bucket || bucket.hasBreak || bucket.validReturnCount === 0) {
        const cell: MonthlyReturnCell = {
          year,
          month,
          returnRatio: null,
          status: 'missing',
          snapshotCount: bucket?.snapshotCount ?? 0
        }
        cells.push(cell)
        yearCells.push(cell)
        continue
      }

      const isCurrentPartial = (ym === todayYm && !todayMonthEnded) || ym > todayYm
      const cell: MonthlyReturnCell = {
        year,
        month,
        returnRatio: bucket.compoundedFactor - 1,
        status: isCurrentPartial ? 'partial_current_month' : 'complete',
        snapshotCount: bucket.snapshotCount
      }
      cells.push(cell)
      yearCells.push(cell)
    }

    const completeMonths = yearCells.filter(
      (c) => c.status === 'complete' && c.returnRatio !== null
    ).length
    const isCompleteYear = completeMonths === 12

    // Compound contiguous valid months in this year; if an interior missing gap splits valid months, returnRatio = null
    const validIndices: number[] = []
    for (let i = 0; i < yearCells.length; i += 1) {
      if (yearCells[i].returnRatio !== null) {
        validIndices.push(i)
      }
    }

    let yearlyReturnRatio: number | null = null
    if (validIndices.length > 0) {
      const firstIdx = validIndices[0]
      const lastIdx = validIndices[validIndices.length - 1]
      const contiguous = validIndices.length === lastIdx - firstIdx + 1
      if (contiguous) {
        let factor = 1.0
        for (const idx of validIndices) {
          factor *= 1 + yearCells[idx].returnRatio!
        }
        yearlyReturnRatio = factor - 1
      }
    }

    yearlyTotals[year] = {
      returnRatio: yearlyReturnRatio,
      completeMonths,
      isCompleteYear
    }
  }

  return { years, cells, yearlyTotals }
}

// ---------------------------------------------------------------------------
// 4. Underwater Drawdown & Recovery Tracking
// ---------------------------------------------------------------------------

export function computeUnderwaterDrawdown(twrPoints: readonly TwrPoint[]): UnderwaterResult {
  const ordered = [...twrPoints].sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate))

  const points: UnderwaterPoint[] = []
  let peakNav: number | null = null
  let peakDate: string | null = null
  let peakUtcDay: number | null = null
  let episodeWasUnderwater = false

  let maxDrawdownRatio: number | null = null
  let maxDrawdownPeakDate: string | null = null
  let maxDrawdownTroughDate: string | null = null
  let maxRecoveryDays: number | null = null
  let hadAnyDrawdown = false

  for (const pt of ordered) {
    if (pt.navUnit === null || !Number.isFinite(pt.navUnit) || pt.navUnit <= 0 || pt.breakReason !== null) {
      // Do not bridge peak/recovery across broken TWR segments
      peakNav = null
      peakDate = null
      peakUtcDay = null
      episodeWasUnderwater = false
      continue
    }

    const utcDay = parseIsoDateToUtcDay(pt.snapshotDate)
    if (utcDay === null) continue

    if (peakNav === null || pt.navUnit >= peakNav) {
      if (episodeWasUnderwater && peakUtcDay !== null) {
        const recoveryDays = Math.max(0, utcDay - peakUtcDay)
        if (maxRecoveryDays === null || recoveryDays > maxRecoveryDays) {
          maxRecoveryDays = recoveryDays
        }
      }
      peakNav = pt.navUnit
      peakDate = pt.snapshotDate
      peakUtcDay = utcDay
      episodeWasUnderwater = false

      if (maxDrawdownRatio === null) {
        maxDrawdownRatio = 0
      }

      points.push({
        date: pt.snapshotDate,
        drawdownRatio: 0,
        peakDate,
        peakNav,
        daysUnderWater: 0
      })
    } else {
      const dd = pt.navUnit / peakNav - 1 // strictly negative in [-1, 0)
      const daysUnderWater = Math.max(0, utcDay - (peakUtcDay ?? utcDay))
      episodeWasUnderwater = true
      hadAnyDrawdown = true

      if (maxDrawdownRatio === null || dd < maxDrawdownRatio) {
        maxDrawdownRatio = dd
        maxDrawdownPeakDate = peakDate
        maxDrawdownTroughDate = pt.snapshotDate
      }

      points.push({
        date: pt.snapshotDate,
        drawdownRatio: dd,
        peakDate: peakDate!,
        peakNav,
        daysUnderWater
      })
    }
  }

  if (points.length === 0) {
    return {
      points: [],
      maxDrawdownRatio: null,
      maxDrawdownPeakDate: null,
      maxDrawdownTroughDate: null,
      maxRecoveryDays: null,
      currentDrawdownRatio: null,
      currentDaysUnderWater: 0,
      isRecovered: true
    }
  }

  const last = points[points.length - 1]
  const isRecovered = last.drawdownRatio >= 0
  const resolvedMaxRecoveryDays = hadAnyDrawdown ? maxRecoveryDays : 0

  return {
    points,
    maxDrawdownRatio,
    maxDrawdownPeakDate,
    maxDrawdownTroughDate,
    maxRecoveryDays: resolvedMaxRecoveryDays,
    currentDrawdownRatio: last.drawdownRatio,
    currentDaysUnderWater: last.daysUnderWater,
    isRecovered
  }
}

// ---------------------------------------------------------------------------
// 5. Monthly-Frequency Risk Ratios (Strict Sample Gates, Zero √252 Extrapolation)
// ---------------------------------------------------------------------------

export interface ComputeRiskMetricsOptions {
  /** Annual risk-free rate in bps (default: 200 = 2.00%) */
  riskFreeRateAnnualBps?: number
  /** Annual target return in bps for Sortino ratio (default: 0 = 0.00%) */
  targetReturnAnnualBps?: number
}

export function computeRiskMetrics(
  heatmap: MonthlyHeatmapResult,
  underwater: UnderwaterResult,
  opts?: ComputeRiskMetricsOptions,
  locale: AppLocale = getAppLocale()
): RiskMetricsResult {
  const riskFreeRateAnnualBps = opts?.riskFreeRateAnnualBps ?? 200
  const targetReturnAnnualBps = opts?.targetReturnAnnualBps ?? 0

  // Strictly use ONLY complete natural months (never partial_current_month, missing, or irregular daily √252)
  const completeReturns: number[] = []
  for (const cell of heatmap.cells) {
    if (cell.status === 'complete' && cell.returnRatio !== null && Number.isFinite(cell.returnRatio)) {
      completeReturns.push(cell.returnRatio)
    }
  }

  const n = completeReturns.length
  const monthlyWinRateEligible = n >= 12
  const riskMetricsEligible = n >= 24
  const nonComputableReasons: Record<string, string> = {}

  let eligibilityNote: string
  if (n < 12) {
    eligibilityNote = tShared(locale, 'backend:riskSampleShort', { n, winLeft: 12 - n, ratiosLeft: 24 - n })
  } else if (n < 24) {
    eligibilityNote = tShared(locale, 'backend:riskSamplePartial', { n, ratiosLeft: 24 - n })
  } else {
    eligibilityNote = tShared(locale, 'backend:riskSampleFull', { n })
  }

  const monthlyWinRate = monthlyWinRateEligible
    ? completeReturns.filter((r) => r > 0).length / n
    : null

  if (!riskMetricsEligible) {
    return {
      completeMonthCount: n,
      riskFreeRateAnnualBps,
      targetReturnAnnualBps,
      monthlyWinRate,
      monthlyWinRateEligible,
      annualizedVolatility: null,
      sharpeRatio: null,
      sortinoRatio: null,
      calmarRatio: null,
      riskMetricsEligible: false,
      eligibilityNote,
      nonComputableReasons
    }
  }

  const meanMonthly = completeReturns.reduce((acc, r) => acc + r, 0) / n

  // Sample monthly standard deviation (unbiased N - 1 denominator)
  let sumSqDiff = 0
  for (const r of completeReturns) {
    const diff = r - meanMonthly
    sumSqDiff += diff * diff
  }
  const monthlyStdDev = Math.sqrt(sumSqDiff / (n - 1))
  const annualizedVolatility = monthlyStdDev * Math.sqrt(12)

  // Sharpe ratio (annualized from monthly excess returns)
  const rfAnnual = riskFreeRateAnnualBps / BPS_SCALE
  const rfMonthly = Math.pow(1 + rfAnnual, 1 / 12) - 1
  let sharpeRatio: number | null = null
  if (monthlyStdDev <= 1e-12) {
    nonComputableReasons.sharpeRatio = tShared(locale, 'backend:riskSharpe')
  } else {
    sharpeRatio = ((meanMonthly - rfMonthly) / monthlyStdDev) * Math.sqrt(12)
  }

  // Sortino ratio (annualized using downside semi-deviation vs monthly target return)
  const targetAnnual = targetReturnAnnualBps / BPS_SCALE
  const targetMonthly = Math.pow(1 + targetAnnual, 1 / 12) - 1
  let sumDownsideSq = 0
  for (const r of completeReturns) {
    const shortfall = Math.min(0, r - targetMonthly)
    sumDownsideSq += shortfall * shortfall
  }
  const downsideDevMonthly = Math.sqrt(sumDownsideSq / n)
  let sortinoRatio: number | null = null
  if (downsideDevMonthly <= 1e-12) {
    nonComputableReasons.sortinoRatio =
      tShared(locale, 'backend:riskSortino')
  } else {
    sortinoRatio = ((meanMonthly - targetMonthly) / downsideDevMonthly) * Math.sqrt(12)
  }

  // Calmar ratio (compounded annualized return / abs(maxDrawdown))
  let compoundedFactor = 1.0
  for (const r of completeReturns) {
    compoundedFactor *= 1 + r
  }
  let calmarRatio: number | null = null
  const absMaxDrawdown =
    underwater.maxDrawdownRatio !== null ? Math.abs(underwater.maxDrawdownRatio) : 0
  if (compoundedFactor <= 0) {
    nonComputableReasons.calmarRatio = tShared(locale, 'backend:riskZeroValue')
  } else if (underwater.maxDrawdownRatio === null || absMaxDrawdown <= 1e-12) {
    nonComputableReasons.calmarRatio = tShared(locale, 'backend:riskCalmar')
  } else {
    const annualizedReturn = Math.pow(compoundedFactor, 12 / n) - 1
    calmarRatio = annualizedReturn / absMaxDrawdown
  }

  return {
    completeMonthCount: n,
    riskFreeRateAnnualBps,
    targetReturnAnnualBps,
    monthlyWinRate,
    monthlyWinRateEligible,
    annualizedVolatility,
    sharpeRatio,
    sortinoRatio,
    calmarRatio,
    riskMetricsEligible: true,
    eligibilityNote,
    nonComputableReasons
  }
}

// ---------------------------------------------------------------------------
// 6. Holding Contributions (Carino Logarithmic Multi-Period Linking)
// ---------------------------------------------------------------------------

export interface HoldingContributionSliceComponent {
  key: string
  label: string
  kind: Exclude<HoldingContributionKind, 'rounding_residual'>
  assetId?: string | null
  instrumentId?: string | null
  symbol?: string | null
  isClosed: boolean
  pnlBaseMinor: number
}

export interface HoldingContributionDailySlice {
  date: string // YYYY-MM-DD
  prevTotalBaseMinor: number
  bodExternalFlowBaseMinor: number
  periodReturnRatio: number
  components: readonly HoldingContributionSliceComponent[]
}

/**
 * Smooth Carino logarithmic factor L(x) = ln(1 + x) / x with L(0) = 1.
 * Avoids 0/0 singularities when periodReturnRatio === 0 or totalTwr === 0 so offsetting
 * +X / -X contributors retain their exact non-zero linked contributions summing to 0.
 */
function carinoLogFactor(x: number): number {
  if (Math.abs(x) <= 1e-10) {
    return 1 - x / 2 + (x * x) / 3
  }
  return Math.log1p(x) / x
}

export function computeHoldingContributions(
  dailySlices: readonly HoldingContributionDailySlice[],
  locale: AppLocale = getAppLocale()
): HoldingContributionResult {
  if (dailySlices.length === 0) {
    return {
      startDate: null,
      endDate: null,
      totalTwrBps: null,
      sumContributionBps: 0,
      reconciliationDeltaBps: 0,
      items: [],
      status: 'insufficient_data',
      statusReason: tShared(locale, 'backend:contributionEmpty')
    }
  }

  const ordered = [...dailySlices].sort((a, b) => a.date.localeCompare(b.date))

  // Validate all slices and compute multi-period geometric TWR
  let compoundedFactor = 1.0
  for (const slice of ordered) {
    const denom = slice.prevTotalBaseMinor + slice.bodExternalFlowBaseMinor
    if (
      !Number.isFinite(denom) ||
      denom <= 0 ||
      !Number.isFinite(slice.periodReturnRatio) ||
      1 + slice.periodReturnRatio <= 0
    ) {
      return {
        startDate: ordered[0].date,
        endDate: ordered[ordered.length - 1].date,
        totalTwrBps: null,
        sumContributionBps: 0,
        reconciliationDeltaBps: 0,
        items: [],
        status: 'insufficient_data',
        statusReason: tShared(locale, 'backend:contributionInvalid', { date: slice.date })
      }
    }
    compoundedFactor *= 1 + slice.periodReturnRatio
  }

  const totalTwr = compoundedFactor - 1
  const totalTwrBps = Math.round(totalTwr * BPS_SCALE)
  // K = L(R); when totalTwr === 0, K === 1 (safe fallback preserving offsetting contributors!)
  const totalCarinoK = carinoLogFactor(totalTwr)

  interface Accumulator {
    key: string
    label: string
    kind: Exclude<HoldingContributionKind, 'rounding_residual'>
    assetId: string | null
    instrumentId: string | null
    symbol: string | null
    isClosed: boolean
    linkedRatio: number
    pnlBaseMinor: number
  }

  const accByKey = new Map<string, Accumulator>()

  for (const slice of ordered) {
    const denom = slice.prevTotalBaseMinor + slice.bodExternalFlowBaseMinor
    const kt = carinoLogFactor(slice.periodReturnRatio) / totalCarinoK

    for (const comp of slice.components) {
      const rawDailyContrib = comp.pnlBaseMinor / denom
      const linkedContrib = kt * rawDailyContrib

      const existing = accByKey.get(comp.key)
      if (!existing) {
        accByKey.set(comp.key, {
          key: comp.key,
          label: comp.label,
          kind: comp.kind,
          assetId: comp.assetId ?? null,
          instrumentId: comp.instrumentId ?? null,
          symbol: comp.symbol ?? null,
          isClosed: comp.isClosed,
          linkedRatio: linkedContrib,
          pnlBaseMinor: comp.pnlBaseMinor
        })
      } else {
        existing.label = comp.label
        existing.isClosed = comp.isClosed
        existing.linkedRatio += linkedContrib
        existing.pnlBaseMinor += comp.pnlBaseMinor
      }
    }
  }

  const items: HoldingContributionItem[] = Array.from(accByKey.values())
    .map((entry) => ({
      key: entry.key,
      label: entry.label,
      kind: entry.kind,
      assetId: entry.assetId,
      instrumentId: entry.instrumentId,
      symbol: entry.symbol,
      isClosed: entry.isClosed,
      contributionBps: Math.round(entry.linkedRatio * BPS_SCALE),
      pnlBaseMinor: Math.round(entry.pnlBaseMinor)
    }))
    .sort((a, b) => {
      const absDiff = Math.abs(b.contributionBps) - Math.abs(a.contributionBps)
      if (absDiff !== 0) return absDiff
      return a.key.localeCompare(b.key)
    })

  const sumBeforeResidual = items.reduce((acc, it) => acc + it.contributionBps, 0)
  const residualBps = totalTwrBps - sumBeforeResidual

  if (residualBps !== 0) {
    items.push({
      key: 'rounding_residual',
      label: tShared(locale, 'backend:contributionRound'),
      kind: 'rounding_residual',
      assetId: null,
      instrumentId: null,
      symbol: null,
      isClosed: false,
      contributionBps: residualBps,
      pnlBaseMinor: 0
    })
  }

  const sumContributionBps = items.reduce((acc, it) => acc + it.contributionBps, 0)

  return {
    startDate: ordered[0].date,
    endDate: ordered[ordered.length - 1].date,
    totalTwrBps,
    sumContributionBps,
    reconciliationDeltaBps: totalTwrBps - sumContributionBps,
    items,
    status: 'ok',
    statusReason: null
  }
}

// ---------------------------------------------------------------------------
// 7. Single-Snapshot Account -> AssetClass Sankey Flow Conservation
// ---------------------------------------------------------------------------

export type SankeyCashBalanceInput = CashAccountBalance & {
  totalBaseMinor?: number
}

export interface ComputeSankeyOptions {
  baseCurrency?: CurrencyCode
  fxRates?: FxRateMapInput
}

function getAssetClassLabels(locale: AppLocale): Record<AssetClass, string> {
  return {
    equity_cn: tShared(locale, 'backend:classChinaA'),
    equity_hk: tShared(locale, 'backend:classHk'),
    equity_us: tShared(locale, 'backend:classUs'),
    equity_global: tShared(locale, 'backend:classGlobal'),
    etf: tShared(locale, 'backend:classListedEtf'),
    mutual_fund: tShared(locale, 'backend:classMutualFund'),
    cash: tShared(locale, 'backend:classLiquid'),
    fixed_income: tShared(locale, 'backend:classFixedIncome'),
    gold: tShared(locale, 'backend:classGold'),
    crypto: tShared(locale, 'backend:marketCrypto'),
    bank_wealth: tShared(locale, 'backend:classBank'),
    real_estate: tShared(locale, 'backend:classRealEstate'),
    liability: tShared(locale, 'backend:classDebt'),
    other: tShared(locale, 'backend:classOther')
  }
}

const ASSET_CLASS_COLORS: Record<AssetClass, string> = {
  equity_cn: '#2563EB',
  equity_hk: '#4F46E5',
  equity_us: '#0EA5E9',
  equity_global: '#6366F1',
  etf: '#14B8A6',
  mutual_fund: '#10B981',
  cash: '#64748B',
  fixed_income: '#0D9488',
  gold: '#D97706',
  crypto: '#8B5CF6',
  bank_wealth: '#0284C7',
  real_estate: '#B45309',
  liability: '#DC2626',
  other: '#94A3B8'
}

function resolveCashBalanceBaseMinor(
  cb: SankeyCashBalanceInput,
  baseCurrency: CurrencyCode,
  fxRates?: FxRateMapInput
): number {
  if (typeof cb.totalBaseMinor === 'number' && Number.isFinite(cb.totalBaseMinor)) {
    return Math.round(cb.totalBaseMinor)
  }
  if (cb.currency === baseCurrency) {
    return cb.totalMinor
  }
  if (!fxRates) {
    return 0
  }
  const fxMicros = resolveFxRateMicros(cb.currency, baseCurrency, fxRates)
  if (fxMicros === null) return 0
  return convertMinorCurrency(cb.totalMinor, cb.currency, baseCurrency, fxMicros)
}

export function computeAccountToClassSankey(
  positions: readonly ComputedPosition[],
  cashBalances: readonly SankeyCashBalanceInput[],
  accounts: readonly AccountRecord[],
  totalLiabilitiesBaseMinor: number,
  asOfDate: string,
  options?: ComputeSankeyOptions,
  locale: AppLocale = getAppLocale()
): SankeyFlowResult {
  const assetClassLabels = getAssetClassLabels(locale)
  const baseCurrency = options?.baseCurrency ?? 'CNY'
  const accountById = new Map<string, AccountRecord>()
  for (const acc of accounts) {
    accountById.set(acc.id, acc)
  }

  const linkAmounts = new Map<string, { sourceId: string; targetId: string; valueBaseMinor: number }>()
  const accountTotals = new Map<string, number>()
  const classTotals = new Map<AssetClass, number>()

  const addFlow = (accountId: string, assetClass: AssetClass, amountBaseMinor: number): void => {
    if (!Number.isFinite(amountBaseMinor) || amountBaseMinor <= 0) return
    const rounded = Math.round(amountBaseMinor)
    if (rounded <= 0) return
    const sourceId = `account:${accountId}`
    const targetId = `class:${assetClass}`
    const key = `${sourceId}->${targetId}`
    const existing = linkAmounts.get(key)
    if (existing) {
      existing.valueBaseMinor += rounded
    } else {
      linkAmounts.set(key, { sourceId, targetId, valueBaseMinor: rounded })
    }
    accountTotals.set(accountId, (accountTotals.get(accountId) ?? 0) + rounded)
    classTotals.set(assetClass, (classTotals.get(assetClass) ?? 0) + rounded)
  }

  for (const pos of positions) {
    // Liabilities are strictly isolated from asset flow conservation
    if (pos.asset.assetClass === 'liability') continue
    if (pos.marketValueBaseMinor === null || pos.marketValueBaseMinor <= 0) continue
    addFlow(pos.accountId, pos.asset.assetClass, pos.marketValueBaseMinor)
  }

  for (const cb of cashBalances) {
    const acc = accountById.get(cb.accountId)
    if (acc?.accountType === 'credit_card') continue
    if (cb.totalMinor <= 0) continue
    const cashBaseMinor = resolveCashBalanceBaseMinor(cb, baseCurrency, options?.fxRates)
    if (cashBaseMinor > 0) {
      addFlow(cb.accountId, 'cash', cashBaseMinor)
    }
  }

  const col0Nodes: SankeyNode[] = Array.from(accountTotals.entries())
    .map(([accountId, valueBaseMinor]) => ({
      id: `account:${accountId}`,
      label: accountById.get(accountId)?.name ?? accountId,
      column: 0 as const,
      valueBaseMinor
    }))
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor || a.id.localeCompare(b.id))

  const col1Nodes: SankeyNode[] = Array.from(classTotals.entries())
    .map(([assetClass, valueBaseMinor]) => ({
      id: `class:${assetClass}`,
      label: assetClassLabels[assetClass] ?? assetClass,
      column: 1 as const,
      valueBaseMinor,
      color: ASSET_CLASS_COLORS[assetClass]
    }))
    .sort((a, b) => b.valueBaseMinor - a.valueBaseMinor || a.id.localeCompare(b.id))

  const links: SankeyLink[] = Array.from(linkAmounts.values()).sort(
    (a, b) =>
      b.valueBaseMinor - a.valueBaseMinor ||
      a.sourceId.localeCompare(b.sourceId) ||
      a.targetId.localeCompare(b.targetId)
  )

  const totalAssetsBaseMinor = links.reduce((acc, l) => acc + l.valueBaseMinor, 0)

  return {
    asOfDate,
    totalAssetsBaseMinor,
    totalLiabilitiesBaseMinor: Math.max(0, Math.round(totalLiabilitiesBaseMinor)),
    nodes: [...col0Nodes, ...col1Nodes],
    links
  }
}

// ---------------------------------------------------------------------------
// 8. Static X-Ray Diagnostics & Zero-Double-Count Fee Drag Summary
// ---------------------------------------------------------------------------

export interface FeeDragManualEntry {
  eventType: LedgerEventType
  commissionBaseMinor?: number
  taxBaseMinor?: number
  standaloneFeeBaseMinor?: number
  capitalizedFeeBaseMinor?: number
}

export interface ComputeStaticXrayAndFeeDragInput {
  positions: readonly ComputedPosition[]
  cashBalances: readonly SankeyCashBalanceInput[]
  accounts: readonly AccountRecord[]
  asOfDate: string
  baseCurrency?: CurrencyCode
  fxRates?: FxRateMapInput
  /** Optional monthly living expense in base currency minor units for cash buffer days calculation */
  monthlyExpenseBaseMinor?: number
  /** Optional available liquid cash override in base currency minor units */
  availableLiquidCashBaseMinor?: number
  /** Current portfolio NAV / net assets in base currency minor units (for frictionToNavBps) */
  navBaseMinor?: number
  /** Ledger events with entries for exact non-double-counted fee drag extraction */
  ledgerEvents?: readonly LedgerEventWithEntries[]
  /** Alternative pre-normalized fee entries (useful for unit tests or pre-aggregated queries) */
  feeEntries?: readonly FeeDragManualEntry[]
}

function getMarketLabels(locale: AppLocale): Record<Market, string> {
  return {
    CN_A: tShared(locale, 'backend:marketChinaA'),
    CN_ETF: tShared(locale, 'backend:marketChinaEtf'),
    CN_OTC_FUND: tShared(locale, 'backend:marketChinaOtc'),
    HK: tShared(locale, 'backend:marketHongKong'),
    US: tShared(locale, 'backend:marketUnitedStates'),
    JP: tShared(locale, 'backend:marketJapan'),
    KR: tShared(locale, 'backend:marketKorea'),
    CASH_FI: tShared(locale, 'backend:marketCashAndFixed'),
    GOLD_CN: tShared(locale, 'backend:marketShanghaiGold'),
    GOLD_INTL: tShared(locale, 'backend:marketGlobalSpot'),
    CRYPTO: tShared(locale, 'backend:marketCryptoAssets'),
    NON_STANDARD: tShared(locale, 'backend:marketUnlisted')
  }
}

const CAPITALIZED_BUY_TYPES = new Set<LedgerEventType>([
  'BUY',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL',
  'DRIP'
])

function collectCancelledIds(events: readonly LedgerEventRecord[], asOfDate?: string): Set<string> {
  const cancelled = new Set<string>()
  for (const ev of events) {
    if (asOfDate && ev.eventDate > asOfDate) continue
    if (ev.eventType === 'REVERSAL') {
      cancelled.add(ev.id)
      if (ev.reversesEventId) {
        cancelled.add(ev.reversesEventId)
      }
    }
  }
  return cancelled
}

function convertEntryAmountToBase(
  amountMinor: number,
  entry: PositionEntryRecord,
  baseCurrency: CurrencyCode
): number {
  if (amountMinor === 0) return 0
  if (entry.currency === baseCurrency) return amountMinor
  if (entry.txFxRateMicros > 0) {
    return convertMinorCurrency(amountMinor, entry.currency, baseCurrency, entry.txFxRateMicros)
  }
  return amountMinor
}

export function computeStaticXrayAndFeeDrag(input: ComputeStaticXrayAndFeeDragInput, locale: AppLocale = getAppLocale()): {
  xrayChecks: StaticXrayCheckItem[]
  feeDrag: FeeDragSummary
} {
  const marketLabels = getMarketLabels(locale)
  const baseCurrency = input.baseCurrency ?? 'CNY'
  const accountById = new Map<string, AccountRecord>()
  for (const acc of input.accounts) {
    accountById.set(acc.id, acc)
  }

  // Positive non-liability asset totals
  let totalAssetsBaseMinor = 0
  const holdingBuckets = new Map<string, { label: string; valueBaseMinor: number }>()
  const currencyBuckets = new Map<CurrencyCode, number>()
  const marketBuckets = new Map<Market, number>()
  const institutionBuckets = new Map<string, number>()

  const asOfUtcDay = parseIsoDateToUtcDay(input.asOfDate)
  const staleHoldings: Array<{ label: string; ageDays: number | null; missingPrice: boolean }> = []

  for (const pos of input.positions) {
    if (pos.asset.assetClass === 'liability') continue

    // Track stale valuation (>7 days) or missing price on active holdings
    const hasHoldingQty = pos.quantityScaled > 0 || pos.pendingBuyAmountMinor > 0
    if (hasHoldingQty) {
      if (pos.missingPrice) {
        staleHoldings.push({ label: pos.asset.name || pos.asset.symbol, ageDays: null, missingPrice: true })
      } else if (asOfUtcDay !== null) {
        const quoteDate =
          extractIsoDatePrefix(pos.quoteAt) ?? extractIsoDatePrefix(pos.navDate)
        const quoteUtcDay = quoteDate ? parseIsoDateToUtcDay(quoteDate) : null
        if (quoteUtcDay === null) {
          staleHoldings.push({
            label: pos.asset.name || pos.asset.symbol,
            ageDays: null,
            missingPrice: false
          })
        } else {
          const ageDays = asOfUtcDay - quoteUtcDay
          if (ageDays > 7) {
            staleHoldings.push({
              label: pos.asset.name || pos.asset.symbol,
              ageDays,
              missingPrice: false
            })
          }
        }
      }
    }

    const val = pos.marketValueBaseMinor
    if (val === null || val <= 0) continue

    totalAssetsBaseMinor += val

    // Aggregate cross-account exposure by canonical instrumentId when available
    const holdingKey = pos.asset.instrumentId ?? pos.assetId
    const prevHolding = holdingBuckets.get(holdingKey)
    if (prevHolding) {
      prevHolding.valueBaseMinor += val
    } else {
      holdingBuckets.set(holdingKey, {
        label: pos.asset.name || pos.asset.symbol,
        valueBaseMinor: val
      })
    }

    currencyBuckets.set(pos.asset.currency, (currencyBuckets.get(pos.asset.currency) ?? 0) + val)
    marketBuckets.set(pos.asset.market, (marketBuckets.get(pos.asset.market) ?? 0) + val)

    const inst = accountById.get(pos.accountId)?.institution || tShared(locale, 'backend:institutionUnknown')
    institutionBuckets.set(inst, (institutionBuckets.get(inst) ?? 0) + val)
  }

  let computedLiquidAvailableBaseMinor = 0
  for (const cb of input.cashBalances) {
    const acc = accountById.get(cb.accountId)
    if (acc?.accountType === 'credit_card') continue
    if (cb.totalMinor <= 0) continue

    const cashBaseMinor = resolveCashBalanceBaseMinor(cb, baseCurrency, input.fxRates)
    if (cashBaseMinor <= 0) continue

    totalAssetsBaseMinor += cashBaseMinor
    currencyBuckets.set(cb.currency, (currencyBuckets.get(cb.currency) ?? 0) + cashBaseMinor)
    marketBuckets.set('CASH_FI', (marketBuckets.get('CASH_FI') ?? 0) + cashBaseMinor)

    const inst = acc?.institution || tShared(locale, 'backend:institutionUnknown')
    institutionBuckets.set(inst, (institutionBuckets.get(inst) ?? 0) + cashBaseMinor)

    if (cb.isLiquidCash && cb.availableMinor > 0) {
      const availBase =
        cb.currency === baseCurrency
          ? cb.availableMinor
          : cb.totalBaseMinor !== undefined && cb.totalMinor > 0
            ? Math.round((cb.totalBaseMinor * cb.availableMinor) / cb.totalMinor)
            : (() => {
                const fx = input.fxRates
                  ? resolveFxRateMicros(cb.currency, baseCurrency, input.fxRates)
                  : null
                return fx !== null
                  ? convertMinorCurrency(cb.availableMinor, cb.currency, baseCurrency, fx)
                  : 0
              })()
      computedLiquidAvailableBaseMinor += Math.max(0, availBase)
    }
  }

  const availableLiquidCashBase =
    input.availableLiquidCashBaseMinor !== undefined
      ? Math.max(0, input.availableLiquidCashBaseMinor)
      : computedLiquidAvailableBaseMinor

  const xrayChecks: StaticXrayCheckItem[] = []

  // 1. Single Holding Concentration (>15% warn, >25% danger)
  let topHolding: { label: string; valueBaseMinor: number } | null = null
  for (const item of holdingBuckets.values()) {
    if (!topHolding || item.valueBaseMinor > topHolding.valueBaseMinor) {
      topHolding = item
    }
  }
  const topHoldingRatio =
    topHolding && totalAssetsBaseMinor > 0 ? topHolding.valueBaseMinor / totalAssetsBaseMinor : 0
  const singleHoldingSeverity: XraySeverity =
    topHoldingRatio > 0.25 ? 'danger' : topHoldingRatio > 0.15 ? 'warn' : 'ok'
  xrayChecks.push({
    id: 'xray-single-holding',
    severity: singleHoldingSeverity,
    category: 'single_holding',
    title: tShared(locale, 'backend:riskSingle'),
    detail: topHolding
      ? singleHoldingSeverity === 'danger'
        ? tShared(locale, 'backend:xraySingleHigh', { label: topHolding.label })
        : singleHoldingSeverity === 'warn'
          ? tShared(locale, 'backend:xraySingleWarn', { label: topHolding.label })
          : tShared(locale, 'backend:xraySingleOk', { label: topHolding.label })
      : tShared(locale, 'backend:xrayEmpty'),
    metricText: topHolding ? `${topHolding.label} ${formatPercent(topHoldingRatio)}` : '0.0%'
  })

  // 2. Single Currency Exposure (>75% warn)
  let topCurrency: { currency: CurrencyCode; valueBaseMinor: number } | null = null
  for (const [currency, valueBaseMinor] of currencyBuckets.entries()) {
    if (!topCurrency || valueBaseMinor > topCurrency.valueBaseMinor) {
      topCurrency = { currency, valueBaseMinor }
    }
  }
  const topCurrencyRatio =
    topCurrency && totalAssetsBaseMinor > 0 ? topCurrency.valueBaseMinor / totalAssetsBaseMinor : 0
  const currencySeverity: XraySeverity = topCurrencyRatio > 0.75 ? 'warn' : 'ok'
  xrayChecks.push({
    id: 'xray-currency',
    severity: currencySeverity,
    category: 'currency',
    title: tShared(locale, 'backend:xrayCurrency'),
    detail: topCurrency
      ? currencySeverity === 'warn'
        ? tShared(locale, 'backend:xrayCurrencyHigh', { currency: topCurrency.currency })
        : tShared(locale, 'backend:xrayCurrencyOk', { currency: topCurrency.currency })
      : tShared(locale, 'backend:xrayCurrencyEmpty'),
    metricText: topCurrency ? `${topCurrency.currency} ${formatPercent(topCurrencyRatio)}` : '0.0%'
  })

  // 3. Single Market Exposure (>70% warn)
  let topMarket: { market: Market; valueBaseMinor: number } | null = null
  for (const [market, valueBaseMinor] of marketBuckets.entries()) {
    if (!topMarket || valueBaseMinor > topMarket.valueBaseMinor) {
      topMarket = { market, valueBaseMinor }
    }
  }
  const topMarketRatio =
    topMarket && totalAssetsBaseMinor > 0 ? topMarket.valueBaseMinor / totalAssetsBaseMinor : 0
  const marketSeverity: XraySeverity = topMarketRatio > 0.7 ? 'warn' : 'ok'
  xrayChecks.push({
    id: 'xray-market',
    severity: marketSeverity,
    category: 'market',
    title: tShared(locale, 'backend:xrayMarket'),
    detail: topMarket
      ? marketSeverity === 'warn'
        ? tShared(locale, 'backend:xrayMarketHigh', { market: marketLabels[topMarket.market] })
        : tShared(locale, 'backend:xrayMarketOk', { market: marketLabels[topMarket.market] })
      : tShared(locale, 'backend:xrayMarketEmpty'),
    metricText: topMarket
      ? `${marketLabels[topMarket.market]} ${formatPercent(topMarketRatio)}`
      : '0.0%'
  })

  // 4. Single Institution Custody Concentration (>60% warn)
  let topInst: { institution: string; valueBaseMinor: number } | null = null
  for (const [institution, valueBaseMinor] of institutionBuckets.entries()) {
    if (!topInst || valueBaseMinor > topInst.valueBaseMinor) {
      topInst = { institution, valueBaseMinor }
    }
  }
  const topInstRatio =
    topInst && totalAssetsBaseMinor > 0 ? topInst.valueBaseMinor / totalAssetsBaseMinor : 0
  const instSeverity: XraySeverity = topInstRatio > 0.6 ? 'warn' : 'ok'
  xrayChecks.push({
    id: 'xray-institution',
    severity: instSeverity,
    category: 'institution',
    title: tShared(locale, 'backend:xrayCustodian'),
    detail: topInst
      ? instSeverity === 'warn'
        ? tShared(locale, 'backend:xrayCustodianHigh', { institution: topInst.institution })
        : tShared(locale, 'backend:xrayCustodianOk', { institution: topInst.institution })
      : tShared(locale, 'backend:xrayCustodianEmpty'),
    metricText: topInst ? `${topInst.institution} ${formatPercent(topInstRatio)}` : '0.0%'
  })

  // 5. Stale Valuations (>7 days old or missing price)
  const missingPriceCount = staleHoldings.filter((s) => s.missingPrice).length
  const staleCount = staleHoldings.length
  const maxStaleAge = staleHoldings.reduce(
    (max, item) => (item.ageDays !== null && item.ageDays > max ? item.ageDays : max),
    0
  )
  const staleSeverity: XraySeverity =
    missingPriceCount > 0 ? 'danger' : staleCount > 0 ? 'warn' : 'ok'
  xrayChecks.push({
    id: 'xray-stale-valuation',
    severity: staleSeverity,
    category: 'stale_valuation',
    title: tShared(locale, 'backend:xrayAge'),
    detail:
      staleCount > 0
        ? tShared(locale, 'backend:xrayAgeStale', {
            staleCount,
            symbols: staleHoldings.slice(0, 3).map((s) => s.label).join(locale === 'en' ? ', ' : '、') +
              (staleCount > 3 ? tShared(locale, 'backend:listMore') : '')
          })
        : tShared(locale, 'backend:xrayAgeOk'),
    metricText:
      staleCount > 0
        ? maxStaleAge > 0
          ? tShared(locale, 'backend:xrayStale', { staleCount, maxStaleAge })
          : tShared(locale, 'backend:xrayMissing', { staleCount })
        : tShared(locale, 'backend:xrayCurrent')
  })

  // 6. Cash Buffer Days
  if (input.monthlyExpenseBaseMinor !== undefined && input.monthlyExpenseBaseMinor > 0) {
    const dailyExpense = input.monthlyExpenseBaseMinor / 30
    const bufferDays = Math.floor(availableLiquidCashBase / dailyExpense)
    const bufferSeverity: XraySeverity =
      bufferDays < 90 ? 'danger' : bufferDays < 180 ? 'warn' : 'ok'
    xrayChecks.push({
      id: 'xray-cash-buffer',
      severity: bufferSeverity,
      category: 'cash_buffer',
      title: tShared(locale, 'backend:xrayCashDays'),
      detail:
        bufferSeverity === 'danger'
          ? tShared(locale, 'backend:xrayCashLow', { bufferDays })
          : bufferSeverity === 'warn'
            ? tShared(locale, 'backend:xrayCashMedium', { bufferDays })
            : tShared(locale, 'backend:xrayCashHigh', { bufferDays }),
      metricText: tShared(locale, 'backend:xrayDays', { bufferDays })
    })
  } else {
    const cashShare = totalAssetsBaseMinor > 0 ? availableLiquidCashBase / totalAssetsBaseMinor : 0
    const bufferSeverity: XraySeverity =
      totalAssetsBaseMinor > 0 && availableLiquidCashBase <= 0
        ? 'danger'
        : totalAssetsBaseMinor > 0 && cashShare < 0.05
          ? 'warn'
          : 'ok'
    xrayChecks.push({
      id: 'xray-cash-buffer',
      severity: bufferSeverity,
      category: 'cash_buffer',
      title: tShared(locale, 'backend:xrayCash'),
      detail:
        bufferSeverity === 'danger'
          ? tShared(locale, 'backend:xrayCashZero')
          : bufferSeverity === 'warn'
            ? tShared(locale, 'backend:xrayCashSmall')
            : tShared(locale, 'backend:xrayCashEnough'),
      metricText: tShared(locale, 'backend:xrayCashShare', { ratio: formatPercent(cashShare) })
    })
  }

  // -------------------------------------------------------------------------
  // Fee Drag Summary (Zero Double-Counting of Capitalized Buy Fees)
  // -------------------------------------------------------------------------
  let totalCommissionMinor = 0
  let totalTaxMinor = 0
  let totalStandaloneFeeMinor = 0
  let totalCapitalizedFeeMinor = 0

  if (input.ledgerEvents && input.ledgerEvents.length > 0) {
    const allEventHeaders = input.ledgerEvents.map((e) => e.event)
    const cancelledIds = collectCancelledIds(allEventHeaders, input.asOfDate)

    for (const bundle of input.ledgerEvents) {
      const ev = bundle.event
      if (input.asOfDate && ev.eventDate > input.asOfDate) continue
      if (cancelledIds.has(ev.id)) continue

      if (ev.eventType === 'FEE') {
        if (bundle.positionEntries.length > 0) {
          for (const pe of bundle.positionEntries) {
            const rawFee = pe.feeMinor + pe.taxMinor + pe.grossAmountMinor
            totalStandaloneFeeMinor += Math.abs(
              convertEntryAmountToBase(rawFee, pe, baseCurrency)
            )
          }
        } else {
          for (const ce of bundle.cashEntries) {
            totalStandaloneFeeMinor += Math.abs(ce.baseAmountMinor)
          }
        }
        continue
      }

      for (const pe of bundle.positionEntries) {
        if (pe.pendingStatus === 'cancelled') continue
        const feeBase = convertEntryAmountToBase(pe.feeMinor, pe, baseCurrency)
        const taxBase = convertEntryAmountToBase(pe.taxMinor, pe, baseCurrency)

        totalCommissionMinor += feeBase
        totalTaxMinor += taxBase

        // Capitalized fees are already inside cost basis — track separately without double-counting!
        if (pe.costBasisOverrideMinor == null) {
          if (CAPITALIZED_BUY_TYPES.has(ev.eventType)) {
            totalCapitalizedFeeMinor += feeBase + taxBase
          } else if (ev.eventType === 'FUND_SUBSCRIBE_CONFIRM') {
            totalCapitalizedFeeMinor += feeBase
          }
        }
      }
    }
  }

  if (input.feeEntries && input.feeEntries.length > 0) {
    for (const entry of input.feeEntries) {
      const comm = Math.max(0, Math.round(entry.commissionBaseMinor ?? 0))
      const tax = Math.max(0, Math.round(entry.taxBaseMinor ?? 0))
      const standalone = Math.max(0, Math.round(entry.standaloneFeeBaseMinor ?? 0))
      totalCommissionMinor += comm
      totalTaxMinor += tax
      totalStandaloneFeeMinor += standalone

      if (entry.capitalizedFeeBaseMinor !== undefined) {
        totalCapitalizedFeeMinor += Math.max(0, Math.round(entry.capitalizedFeeBaseMinor))
      } else if (CAPITALIZED_BUY_TYPES.has(entry.eventType)) {
        totalCapitalizedFeeMinor += comm + tax
      } else if (entry.eventType === 'FUND_SUBSCRIBE_CONFIRM') {
        totalCapitalizedFeeMinor += comm
      }
    }
  }

  // Total explicit cash friction paid = Commission + Tax + Standalone Fee.
  // totalCapitalizedFeeMinor is a disclosed subset already embedded in cost basis — NEVER added a second time!
  const totalExplicitFrictionMinor =
    totalCommissionMinor + totalTaxMinor + totalStandaloneFeeMinor

  const navDenominator =
    input.navBaseMinor !== undefined ? input.navBaseMinor : totalAssetsBaseMinor
  const frictionToNavBps =
    navDenominator > 0
      ? Math.round((totalExplicitFrictionMinor / navDenominator) * BPS_SCALE)
      : null

  const feeDrag: FeeDragSummary = {
    totalCommissionMinor,
    totalTaxMinor,
    totalStandaloneFeeMinor,
    totalCapitalizedFeeMinor,
    totalExplicitFrictionMinor,
    frictionToNavBps,
    note:
      tShared(locale, 'backend:feeDragNote')
  }

  return { xrayChecks, feeDrag }
}
