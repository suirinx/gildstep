// Pure deterministic Cross-Market Macro Regime engine for Gildstep v0.11.0.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { computeTechnicalIndicators } from './technicalIndicators'
import type {
  CurrencyCode,
  Market,
  MarketRegimeIndexItem,
  MarketRegimeLabel,
  MarketRegimeSnapshot,
  OhlcvBarRecord
} from '../types/domain'

export const MIN_EQUITY_REGIME_VALID_COUNT = 2
export const MIN_EQUITY_REGIME_COVERAGE_RATIO = 0.4

export type MarketRegimeSeriesAssetBucket = 'equity' | 'precious_metals'

export type PreciousMetalsState =
  | 'uptrend'
  | 'sideways'
  | 'downtrend'
  | 'mixed'
  | 'unavailable'

export type MarketRegimeConfidence = 'high' | 'medium' | 'low'

export interface MarketRegimeIndexSeriesInput {
  code: string
  name: string
  symbol: string
  market: Market
  currency: CurrencyCode
  bars: readonly OhlcvBarRecord[]
}

export interface ComputeMarketRegimeInput {
  asOfDate: string
  seriesByCode: ReadonlyMap<string, MarketRegimeIndexSeriesInput>
  /** Optional denominator override when caller knows the full expected equity benchmark universe size. */
  expectedEquityCount?: number
}

export interface EquityBreadthBreakdown {
  status: 'available' | 'unavailable'
  regime: MarketRegimeLabel
  breadthPct: number | null
  advancingCount: number
  decliningCount: number
  sidewaysCount: number
  validCount: number
  totalCount: number
  coverageRatio: number
  sufficientCoverage: boolean
  confidence: MarketRegimeConfidence
  abstentionReason: string | null
  indices: MarketRegimeIndexItem[]
}

export interface PreciousMetalsTrendSummary {
  state: PreciousMetalsState
  advancingCount: number
  decliningCount: number
  sidewaysCount: number
  validCount: number
  totalCount: number
  breadthPct: number | null
  indices: MarketRegimeIndexItem[]
}

export interface MarketRegimeSnapshotWithBreakdown extends MarketRegimeSnapshot {
  /** Pure equity breadth computed strictly from equity indices (gold/silver excluded). */
  equityBreadth: EquityBreadthBreakdown
  /** Separate precious-metals trend summary (gold/silver), never mixed into equity breadth. */
  preciousMetalsTrend: PreciousMetalsTrendSummary
  /** Non-breaking explicit sample & coverage metadata. */
  equityValidCount: number
  equityTotalCount: number
  equityCoverageRatio: number
  preciousMetalsValidCount: number
  preciousMetalsState: PreciousMetalsState
  confidence: MarketRegimeConfidence
  abstained: boolean
  abstentionReason: string | null
}

const PRECIOUS_METALS_CODE_RE =
  /(?:^|[\s_\-.:/])(?:GOLD|SILVER|BULLION|PRECIOUS|XAU|XAG|AU9999|AU9995|AU99\.99|AU99\.95|AG9999|AG99\.99|GC=F|SI=F)(?:$|[\s_\-.:/])/i
const PRECIOUS_METALS_SYMBOL_RE =
  /^(?:(?:SGE[._:-]?)?(?:AU|AG)\d{2}\.?\d{2}|(?:AU|AG)\(T\+D\)|XAU(?:USD)?(?:=X)?|XAG(?:USD)?(?:=X)?|(?:GC|SI|MGC|SIL)=F|GOLD(?:[_-](?:CN|INTL))?|SILVER)$/i
const PRECIOUS_METALS_NAME_EN_RE =
  /(?:^|[\s_\-.:/()])(?:gold|silver|bullion|precious\s+metals?)(?:$|[\s_\-.:/()])/i
const PRECIOUS_METALS_NAME_ZH_RE = /黄金|白银|贵金属|上海金|伦敦金|现货金|纽约金/

export function isPreciousMetalsSeries(
  entry: Pick<MarketRegimeIndexSeriesInput, 'code' | 'name' | 'symbol' | 'market'>
): boolean {
  if (entry.market === 'GOLD_CN' || entry.market === 'GOLD_INTL') {
    return true
  }
  const code = entry.code.trim()
  const symbol = entry.symbol.trim()
  const name = entry.name.trim()
  if (PRECIOUS_METALS_CODE_RE.test(code)) return true
  if (PRECIOUS_METALS_SYMBOL_RE.test(symbol)) return true
  if (PRECIOUS_METALS_NAME_EN_RE.test(name) || PRECIOUS_METALS_NAME_ZH_RE.test(name)) return true
  return false
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function roundPct(value: number): number {
  return roundTo(value, 4)
}

function computeLookbackReturnPct(closes: readonly number[], lookbackBars: number): number | null {
  const n = closes.length
  if (n <= lookbackBars) return null
  const prev = closes[n - 1 - lookbackBars]
  const latest = closes[n - 1]
  if (!Number.isFinite(prev) || prev <= 0 || !Number.isFinite(latest)) return null
  return roundPct(((latest - prev) / prev) * 100)
}

function classifyIndexTrend(params: {
  barCount: number
  aboveMa20: boolean | null
  aboveMa60: boolean | null
  return20dPct: number | null
}): MarketRegimeIndexItem['trend'] {
  const { barCount, aboveMa20, aboveMa60, return20dPct } = params
  if (barCount < 2) return 'insufficient'
  if ((aboveMa20 === true && aboveMa60 === true) || (return20dPct !== null && return20dPct > 2)) {
    return 'uptrend'
  }
  if ((aboveMa20 === false && aboveMa60 === false) || (return20dPct !== null && return20dPct < -2)) {
    return 'downtrend'
  }
  return 'sideways'
}

const EQUITY_BENCHMARK_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'CN_A',
  'CN_ETF',
  'HK',
  'US',
  'JP',
  'KR'
])

function classifyMacroRegime(breadthPct: number | null): MarketRegimeLabel {
  if (breadthPct === null) return 'insufficient'
  if (breadthPct >= 65) return 'risk_on'
  if (breadthPct >= 45) return 'balanced'
  if (breadthPct >= 25) return 'cautious'
  return 'risk_off'
}

function summarizeTrendBucket(items: readonly MarketRegimeIndexItem[]): {
  validCount: number
  advancingCount: number
  decliningCount: number
  sidewaysCount: number
} {
  let validCount = 0
  let advancingCount = 0
  let decliningCount = 0
  let sidewaysCount = 0
  for (const item of items) {
    if (item.trend === 'insufficient') continue
    validCount += 1
    if (item.trend === 'uptrend') advancingCount += 1
    else if (item.trend === 'downtrend') decliningCount += 1
    else sidewaysCount += 1
  }
  return { validCount, advancingCount, decliningCount, sidewaysCount }
}

function classifyPreciousMetalsSummary(
  items: MarketRegimeIndexItem[]
): PreciousMetalsTrendSummary {
  const counts = summarizeTrendBucket(items)
  if (counts.validCount === 0) {
    return {
      state: 'unavailable',
      advancingCount: 0,
      decliningCount: 0,
      sidewaysCount: 0,
      validCount: 0,
      totalCount: items.length,
      breadthPct: null,
      indices: items
    }
  }

  const rawBreadth =
    ((counts.advancingCount + counts.sidewaysCount * 0.5) / counts.validCount) * 100
  const breadthPct = Math.round(rawBreadth * 100) / 100

  let state: PreciousMetalsState
  if (counts.advancingCount > 0 && counts.decliningCount > 0) {
    state = 'mixed'
  } else if (breadthPct >= 65) {
    state = 'uptrend'
  } else if (breadthPct <= 35) {
    state = 'downtrend'
  } else {
    state = 'sideways'
  }

  return {
    state,
    advancingCount: counts.advancingCount,
    decliningCount: counts.decliningCount,
    sidewaysCount: counts.sidewaysCount,
    validCount: counts.validCount,
    totalCount: items.length,
    breadthPct,
    indices: items
  }
}

function classifyEquityRegimeConfidence(params: {
  sufficientCoverage: boolean
  validCount: number
  coverageRatio: number
}): MarketRegimeConfidence {
  if (!params.sufficientCoverage) return 'low'
  if (params.coverageRatio >= 0.8 && params.validCount >= 4) return 'high'
  if (params.coverageRatio >= 0.5 && params.validCount >= 3) return 'medium'
  return 'low'
}

/**
 * Evaluates cross-market equity index breadth (strictly excluding gold/precious-metals series)
 * alongside a separate precious-metals trend breakdown, and classifies the macro environment into
 * `risk_on | balanced | cautious | risk_off | insufficient`.
 *
 * Guardrail: when valid equity indices are fewer than 2 or cover less than 40% of the expected
 * equity benchmark set, abstains cleanly (`regime: 'insufficient'`, `breadthPct: null`,
 * `confidence: 'low'`) rather than fabricating an aggressive score.
 */
export function computeMarketRegimeSnapshot(
  input: ComputeMarketRegimeInput
): MarketRegimeSnapshotWithBreakdown {
  const indices: MarketRegimeIndexItem[] = []
  const equityIndices: MarketRegimeIndexItem[] = []
  const preciousMetalsIndices: MarketRegimeIndexItem[] = []

  for (const entry of input.seriesByCode.values()) {
    const { series, snapshot } = computeTechnicalIndicators({
      symbol: entry.symbol,
      market: entry.market,
      bars: entry.bars
    })

    const closes = series.map((pt) => pt.close)
    const latestClose = snapshot.latestClose
    const return5dPct = computeLookbackReturnPct(closes, 5)
    const return20dPct = computeLookbackReturnPct(closes, 20)
    const aboveMa20 =
      latestClose !== null && snapshot.ma20 !== null ? latestClose > snapshot.ma20 : null
    const aboveMa60 =
      latestClose !== null && snapshot.ma60 !== null ? latestClose > snapshot.ma60 : null

    const trend = classifyIndexTrend({
      barCount: series.length,
      aboveMa20,
      aboveMa60,
      return20dPct
    })

    const item: MarketRegimeIndexItem = {
      code: entry.code,
      name: entry.name,
      symbol: entry.symbol,
      market: entry.market,
      currency: entry.currency,
      asOfDate: snapshot.asOfDate,
      latestClose,
      return5dPct,
      return20dPct,
      rsi14: snapshot.rsi14,
      aboveMa20,
      aboveMa60,
      trend
    }

    indices.push(item)
    if (isPreciousMetalsSeries(entry)) {
      preciousMetalsIndices.push(item)
    } else if (EQUITY_BENCHMARK_MARKETS.has(entry.market)) {
      equityIndices.push(item)
    }
  }

  const totalIndices = indices.length
  const equityCounts = summarizeTrendBucket(equityIndices)
  const expectedEquityCount =
    typeof input.expectedEquityCount === 'number' &&
    Number.isFinite(input.expectedEquityCount) &&
    input.expectedEquityCount > 0
      ? Math.floor(input.expectedEquityCount)
      : 0
  const equityTotalCount = Math.max(equityIndices.length, expectedEquityCount)
  const equityValidCount = equityCounts.validCount
  const equityCoverageRatio =
    equityTotalCount > 0 ? roundTo(equityValidCount / equityTotalCount, 4) : 0

  const sufficientCoverage =
    equityValidCount >= MIN_EQUITY_REGIME_VALID_COUNT &&
    equityCoverageRatio >= MIN_EQUITY_REGIME_COVERAGE_RATIO

  const preciousMetalsTrend = classifyPreciousMetalsSummary(preciousMetalsIndices)
  const confidence = classifyEquityRegimeConfidence({
    sufficientCoverage,
    validCount: equityValidCount,
    coverageRatio: equityCoverageRatio
  })

  if (!sufficientCoverage) {
    const abstentionReason =
      equityValidCount < MIN_EQUITY_REGIME_VALID_COUNT
        ? 'insufficient_equity_sample'
        : 'insufficient_equity_coverage'

    const equityBreadth: EquityBreadthBreakdown = {
      status: 'unavailable',
      regime: 'insufficient',
      breadthPct: null,
      advancingCount: equityCounts.advancingCount,
      decliningCount: equityCounts.decliningCount,
      sidewaysCount: equityCounts.sidewaysCount,
      validCount: equityValidCount,
      totalCount: equityTotalCount,
      coverageRatio: equityCoverageRatio,
      sufficientCoverage: false,
      confidence: 'low',
      abstentionReason,
      indices: equityIndices
    }

    return {
      asOfDate: input.asOfDate,
      regime: 'insufficient',
      advancingCount: equityCounts.advancingCount,
      decliningCount: equityCounts.decliningCount,
      totalIndices,
      breadthPct: null,
      indices,
      equityBreadth,
      preciousMetalsTrend,
      equityValidCount,
      equityTotalCount,
      equityCoverageRatio,
      preciousMetalsValidCount: preciousMetalsTrend.validCount,
      preciousMetalsState: preciousMetalsTrend.state,
      confidence: 'low',
      abstained: true,
      abstentionReason
    }
  }

  const rawBreadth =
    ((equityCounts.advancingCount + equityCounts.sidewaysCount * 0.5) / equityValidCount) * 100
  const breadthPct = Math.round(rawBreadth * 100) / 100
  const regime = classifyMacroRegime(breadthPct)

  const equityBreadth: EquityBreadthBreakdown = {
    status: 'available',
    regime,
    breadthPct,
    advancingCount: equityCounts.advancingCount,
    decliningCount: equityCounts.decliningCount,
    sidewaysCount: equityCounts.sidewaysCount,
    validCount: equityValidCount,
    totalCount: equityTotalCount,
    coverageRatio: equityCoverageRatio,
    sufficientCoverage: true,
    confidence,
    abstentionReason: null,
    indices: equityIndices
  }

  return {
    asOfDate: input.asOfDate,
    regime,
    advancingCount: equityCounts.advancingCount,
    decliningCount: equityCounts.decliningCount,
    totalIndices,
    breadthPct,
    indices,
    equityBreadth,
    preciousMetalsTrend,
    equityValidCount,
    equityTotalCount,
    equityCoverageRatio,
    preciousMetalsValidCount: preciousMetalsTrend.validCount,
    preciousMetalsState: preciousMetalsTrend.state,
    confidence,
    abstained: false,
    abstentionReason: null
  }
}
