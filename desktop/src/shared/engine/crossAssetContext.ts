// Pure deterministic Cross-Asset Macro-to-Stock Context Engine for Gildstep v1.7.0.
// Translates global rates, FX, volatility, commodities, and broad equity breadth into
// structured macro regimes and market/sector-specific transmission notes.
// Zero Electron, DOM, SQLite, Node-FS, or network dependencies.

import type { AppLocale } from '../i18n/core'
import {
  isPreciousMetalsSeries,
  type MarketRegimeSnapshotWithBreakdown
} from './marketRegime'
import type {
  AssetClass,
  MacroRiskIndicatorCode,
  MacroRiskIndicatorsSnapshot,
  Market,
  MarketRegimeLabel,
  MarketRegimeSnapshot
} from '../types/domain'

// ---------------------------------------------------------------------------
// 1. Public Contracts
// ---------------------------------------------------------------------------

export const CROSS_ASSET_MACRO_REGIMES = [
  'risk_on',
  'neutral',
  'tightening',
  'risk_off',
  'stagflation_watch',
  'unavailable'
] as const
export type CrossAssetMacroRegime = (typeof CROSS_ASSET_MACRO_REGIMES)[number]

export const CROSS_ASSET_FACTOR_IDS = [
  'us10y',
  'dxy',
  'vix',
  'gold',
  'oil',
  'equity_breadth'
] as const
export type CrossAssetFactorId = (typeof CROSS_ASSET_FACTOR_IDS)[number]

export type CrossAssetFactorDirection =
  | 'tailwind'
  | 'headwind'
  | 'neutral'
  | 'unavailable'

export interface CrossAssetFactorSignal {
  id: CrossAssetFactorId
  label: string
  labelZh: string
  /** Numeric level (US10Y in %, DXY/VIX/Gold/Oil level, equity breadth in 0..100%). Null when unavailable. */
  value: number | null
  /** Period change in basis points (e.g. +12 = +12 bps yield or +0.12% price move). Null when unavailable. */
  changeBps: number | null
  direction: CrossAssetFactorDirection
  impactNote: string
  impactNoteZh: string
}

export interface CrossAssetMetricInput {
  value?: number | null
  /** Optional previous period value (e.g. prior US10Y yield 4.00%). For yields, exact bps = (value - previousValue) * 100. */
  previousValue?: number | null
  /** Change in basis points (+100 bps = +1.00% price change, or +100 bps = +1.00 percentage point for yields). */
  changeBps?: number | null
  /** Relative percentage change (e.g. +5.0 = +5.0%). For US10Y yield, derives previousYieldPct = value / (1 + changePct / 100) and computes exact (value - previousYieldPct) * 100 bps. */
  changePct?: number | null
}

export interface CrossAssetCommodityMetricSnapshotLike {
  code?: string
  value?: number | null
  changePct?: number | null
}

export type MacroRiskIndicatorsSnapshotInput = MacroRiskIndicatorsSnapshot & {
  crossAssetCommodities?: {
    gold?: CrossAssetCommodityMetricSnapshotLike | null
    oil?: CrossAssetCommodityMetricSnapshotLike | null
    items?: ReadonlyArray<CrossAssetCommodityMetricSnapshotLike>
  } | null
}

export interface CrossAssetContextInput {
  asOfDate?: string | null
  /** Existing Gildstep MacroRiskIndicatorsSnapshot (auto-extracts US10Y, DXY, VIX, CN index proxies, and attached Gold/Oil commodities). */
  macroSnapshot?: MacroRiskIndicatorsSnapshotInput | null
  /** Existing Gildstep MarketRegimeSnapshot (auto-extracts broad equity breadth & CN/US regime). */
  marketRegimeSnapshot?: MarketRegimeSnapshot | MarketRegimeSnapshotWithBreakdown | null
  /** Direct metric overrides (take precedence over snapshots when finite). */
  us10y?: CrossAssetMetricInput | number | null
  us10yChangeBps?: number | null
  dxy?: CrossAssetMetricInput | number | null
  dxyChangeBps?: number | null
  vix?: CrossAssetMetricInput | number | null
  vixChangeBps?: number | null
  gold?: CrossAssetMetricInput | number | null
  goldChangeBps?: number | null
  oil?: CrossAssetMetricInput | number | null
  oilChangeBps?: number | null
  /** Broad equity breadth percentage (0..100). */
  equityBreadthPct?: number | null
  equityBreadthChangeBps?: number | null
  /** Optional CN_A and US broad index regime hints when breadthPct is not supplied directly. */
  cnRegime?: MarketRegimeLabel | 'uptrend' | 'sideways' | 'downtrend' | null
  usRegime?: MarketRegimeLabel | 'uptrend' | 'sideways' | 'downtrend' | null
  /** Optional target security market, sector tag/name, and asset class for tailored transmission notes. */
  market?: Market | null
  sector?: string | null
  assetClass?: AssetClass | null
}

export interface CrossAssetContextResult {
  asOfDate: string | null
  macroRegime: CrossAssetMacroRegime
  targetMarket: Market | null
  targetSector: string | null
  targetAssetClass: AssetClass | null
  factors: CrossAssetFactorSignal[]
  availableCount: number
  totalFactors: number
  /** `availableCount / totalFactors` in `[0, 1]`. Partial data (< 2 factors) forces `macroRegime = 'unavailable'`. */
  coverageRatio: number
  /** Concise English prompt-ready and UI-ready macro-to-market transmission summary. */
  marketTransmissionSummary: string
  /** Concise Chinese prompt-ready and UI-ready macro-to-market transmission summary. */
  marketTransmissionSummaryZh: string
  transmissionSummaryBilingual: {
    en: string
    zh: string
  }
  unavailableFactorIds: CrossAssetFactorId[]
}

// ---------------------------------------------------------------------------
// 2. Internal Normalization Helpers
// ---------------------------------------------------------------------------

export const MIN_REQUIRED_CROSS_ASSET_FACTORS = 2

type NormalizedSectorBucket =
  | 'tech_growth'
  | 'energy_commodities'
  | 'gold_precious'
  | 'financials'
  | 'dividend_defensive'
  | 'exporters_cyclical'
  | 'fixed_income'
  | 'general'

interface ResolvedMetric {
  value: number | null
  changeBps: number | null
}

const FACTOR_LABELS: Readonly<Record<CrossAssetFactorId, { en: string; zh: string }>> = {
  us10y: { en: 'US 10Y Treasury Yield', zh: '美债10年期收益率' },
  dxy: { en: 'US Dollar Index (DXY)', zh: '美元指数 (DXY)' },
  vix: { en: 'CBOE Volatility Index (VIX)', zh: '恐慌指数 (VIX)' },
  gold: { en: 'Gold Spot', zh: '国际黄金' },
  oil: { en: 'Crude Oil', zh: '国际原油' },
  equity_breadth: { en: 'Broad Equity Breadth', zh: '跨市场宽基广度' }
}

const REGIME_LABELS: Readonly<Record<CrossAssetMacroRegime, { en: string; zh: string }>> = {
  risk_on: { en: 'Risk-On', zh: '风险偏好扩张 (Risk-On)' },
  neutral: { en: 'Neutral / Balanced', zh: '中性均衡' },
  tightening: { en: 'Rate & Dollar Tightening', zh: '利率与美元紧缩' },
  risk_off: { en: 'Risk-Off / Volatility Stress', zh: '避险承压 (Risk-Off)' },
  stagflation_watch: { en: 'Stagflation Watch', zh: '滞胀预警' },
  unavailable: { en: 'Unavailable (Insufficient Macro Coverage)', zh: '宏观覆盖不足（不可判定）' }
}

function finiteOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Object.is(value, -0) ? 0 : value
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function findMacroItem(
  snapshot: MacroRiskIndicatorsSnapshotInput | null | undefined,
  code: MacroRiskIndicatorCode
): { value: number | null; previousValue: number | null; changePct: number | null } | null {
  if (!snapshot || !Array.isArray(snapshot.items)) return null
  const item = snapshot.items.find((entry) => entry.code === code)
  if (!item) return null
  return {
    value: finiteOrNull(item.value),
    previousValue: null,
    changePct: finiteOrNull(item.changePct)
  }
}

function findCrossAssetCommodityFallback(
  snapshot: MacroRiskIndicatorsSnapshotInput | null | undefined,
  code: 'GOLD' | 'OIL'
): { value: number | null; previousValue: number | null; changePct: number | null } | null {
  if (!snapshot) return null
  const commodities = snapshot.crossAssetCommodities
  if (commodities) {
    const direct = code === 'GOLD' ? commodities.gold : commodities.oil
    if (direct && finiteOrNull(direct.value) !== null) {
      return {
        value: finiteOrNull(direct.value),
        previousValue: null,
        changePct: finiteOrNull(direct.changePct)
      }
    }
    if (Array.isArray(commodities.items)) {
      const matched = commodities.items.find(
        (entry) => typeof entry.code === 'string' && entry.code.toUpperCase() === code
      )
      if (matched && finiteOrNull(matched.value) !== null) {
        return {
          value: finiteOrNull(matched.value),
          previousValue: null,
          changePct: finiteOrNull(matched.changePct)
        }
      }
    }
  }
  if (Array.isArray(snapshot.items)) {
    const item = (snapshot.items as ReadonlyArray<{ code?: string; value?: unknown; changePct?: unknown }>).find(
      (entry) => typeof entry.code === 'string' && entry.code.toUpperCase() === code
    )
    if (item && finiteOrNull(item.value) !== null) {
      return {
        value: finiteOrNull(item.value),
        previousValue: null,
        changePct: finiteOrNull(item.changePct)
      }
    }
  }
  return null
}

/**
 * Computes exact basis-point change for a yield quoted in percentage points (e.g. US10Y).
 * Uses `(currentYieldPct - previousYieldPct) * 100`, deriving
 * `previousYieldPct = currentYieldPct / (1 + changePct / 100)` when only relative `changePct`
 * is provided (e.g. 4.00% -> 4.20% = +5.0% rel => 4.20 - 4.00 = +20 bps, NOT 4.20 * 5 = +21 bps).
 */
export function computeYieldChangeBps(params: {
  currentYieldPct: number
  previousYieldPct?: number | null
  changePct?: number | null
}): number | null {
  const current = finiteOrNull(params.currentYieldPct)
  if (current === null) return null

  const explicitPrev = finiteOrNull(params.previousYieldPct)
  if (explicitPrev !== null) {
    const bps = Math.round((current - explicitPrev) * 100)
    return Number.isFinite(bps) ? (Object.is(bps, -0) ? 0 : bps) : null
  }

  const relPct = finiteOrNull(params.changePct)
  if (relPct === null) return null
  const denom = 1 + relPct / 100
  if (!Number.isFinite(denom) || denom <= 0) return null
  const derivedPrev = current / denom
  const bps = Math.round((current - derivedPrev) * 100)
  return Number.isFinite(bps) ? (Object.is(bps, -0) ? 0 : bps) : null
}

function extractMetric(
  direct: CrossAssetMetricInput | number | null | undefined,
  directChangeBps: number | null | undefined,
  fallback: { value: number | null; previousValue?: number | null; changePct: number | null } | null,
  options: { isYieldPct?: boolean; minValue: number; maxValue: number }
): ResolvedMetric {
  let rawValue: number | null = null
  let rawPreviousValue: number | null = null
  let rawChangeBps: number | null = null
  let rawChangePct: number | null = null

  if (typeof direct === 'number') {
    rawValue = finiteOrNull(direct)
  } else if (direct && typeof direct === 'object') {
    rawValue = finiteOrNull(direct.value)
    rawPreviousValue = finiteOrNull(direct.previousValue)
    rawChangeBps = finiteOrNull(direct.changeBps)
    rawChangePct = finiteOrNull(direct.changePct)
  }

  if (rawChangeBps === null && directChangeBps !== undefined) {
    rawChangeBps = finiteOrNull(directChangeBps)
  }

  if (rawValue === null && fallback) {
    rawValue = fallback.value
    if (rawPreviousValue === null && fallback.previousValue !== undefined) {
      rawPreviousValue = finiteOrNull(fallback.previousValue)
    }
    if (rawChangeBps === null && rawChangePct === null) {
      rawChangePct = fallback.changePct
    }
  } else if (rawChangeBps === null && rawChangePct === null && rawPreviousValue === null && fallback) {
    rawPreviousValue = finiteOrNull(fallback.previousValue)
    rawChangePct = fallback.changePct
  }

  if (rawValue === null || rawValue < options.minValue || rawValue > options.maxValue) {
    return { value: null, changeBps: null }
  }

  let resolvedChangeBps: number | null = rawChangeBps !== null ? Math.round(rawChangeBps) : null
  if (resolvedChangeBps === null) {
    if (options.isYieldPct) {
      resolvedChangeBps = computeYieldChangeBps({
        currentYieldPct: rawValue,
        previousYieldPct: rawPreviousValue,
        changePct: rawChangePct
      })
    } else if (rawChangePct !== null) {
      resolvedChangeBps = Math.round(rawChangePct * 100)
    }
  }

  return {
    value: roundTo(rawValue, 2),
    changeBps:
      resolvedChangeBps !== null && Number.isFinite(resolvedChangeBps)
        ? Object.is(resolvedChangeBps, -0)
          ? 0
          : resolvedChangeBps
        : null
  }
}

function regimeLabelToBreadthScore(
  label: MarketRegimeLabel | 'uptrend' | 'sideways' | 'downtrend' | null | undefined
): number | null {
  switch (label) {
    case 'risk_on':
    case 'uptrend':
      return 75
    case 'balanced':
    case 'sideways':
      return 50
    case 'cautious':
      return 35
    case 'risk_off':
    case 'downtrend':
      return 20
    default:
      return null
  }
}

function extractEquityBreadthMetric(input: CrossAssetContextInput): ResolvedMetric {
  const directBreadth = finiteOrNull(input.equityBreadthPct)
  const directChangeBps = finiteOrNull(input.equityBreadthChangeBps)
  if (directBreadth !== null && directBreadth >= 0 && directBreadth <= 100) {
    return {
      value: roundTo(directBreadth, 2),
      changeBps: directChangeBps !== null ? Math.round(directChangeBps) : null
    }
  }

  const regimeSnap = input.marketRegimeSnapshot
  const extendedSnap = regimeSnap as Partial<MarketRegimeSnapshotWithBreakdown> | null | undefined
  if (
    regimeSnap &&
    regimeSnap.regime !== 'insufficient' &&
    extendedSnap?.abstained !== true
  ) {
    const snapBreadth = finiteOrNull(
      extendedSnap?.equityBreadth ? extendedSnap.equityBreadth.breadthPct : regimeSnap.breadthPct
    )
    if (snapBreadth !== null && snapBreadth >= 0 && snapBreadth <= 100) {
      // Average 5d return strictly across equity indices (excluding gold/precious metals)
      const equityIndexSource = extendedSnap?.equityBreadth?.indices
        ? extendedSnap.equityBreadth.indices
        : (regimeSnap.indices ?? []).filter((idx) => !isPreciousMetalsSeries(idx))
      const ret5dList = equityIndexSource
        .map((idx) => finiteOrNull(idx.return5dPct))
        .filter((v): v is number => v !== null)
      const avgRet5dBps =
        ret5dList.length > 0
          ? Math.round((ret5dList.reduce((acc, v) => acc + v, 0) / ret5dList.length) * 100)
          : null
      return {
        value: roundTo(snapBreadth, 2),
        changeBps: directChangeBps !== null ? Math.round(directChangeBps) : avgRet5dBps
      }
    }
  }

  const regimeScores: number[] = []
  const cnScore = regimeLabelToBreadthScore(input.cnRegime)
  const usScore = regimeLabelToBreadthScore(input.usRegime)
  if (cnScore !== null) regimeScores.push(cnScore)
  if (usScore !== null) regimeScores.push(usScore)
  if (regimeScores.length > 0) {
    const avg = regimeScores.reduce((acc, v) => acc + v, 0) / regimeScores.length
    return {
      value: roundTo(avg, 2),
      changeBps: directChangeBps !== null ? Math.round(directChangeBps) : null
    }
  }

  // Fallback: derive CN broad equity breadth proxy if macroSnapshot includes >= 2 CN equity index entries
  if (input.macroSnapshot && Array.isArray(input.macroSnapshot.items)) {
    const cnEquityCodes: ReadonlySet<MacroRiskIndicatorCode> = new Set([
      'CSI500',
      'CHINEXT',
      'STAR50'
    ])
    const validCn = input.macroSnapshot.items.filter(
      (item) => cnEquityCodes.has(item.code) && finiteOrNull(item.changePct) !== null
    )
    if (validCn.length >= 2) {
      let scoreSum = 0
      let pctSum = 0
      for (const item of validCn) {
        const pct = item.changePct as number
        pctSum += pct
        if (pct >= 0.4) scoreSum += 100
        else if (pct <= -0.4) scoreSum += 0
        else scoreSum += 50
      }
      return {
        value: roundTo(scoreSum / validCn.length, 2),
        changeBps:
          directChangeBps !== null
            ? Math.round(directChangeBps)
            : Math.round((pctSum / validCn.length) * 100)
      }
    }
  }

  return { value: null, changeBps: null }
}

function classifySectorBucket(
  sector: string | null | undefined,
  market: Market | null | undefined,
  assetClass: AssetClass | null | undefined
): NormalizedSectorBucket {
  if (assetClass === 'gold' || market === 'GOLD_CN' || market === 'GOLD_INTL') {
    return 'gold_precious'
  }
  if (assetClass === 'fixed_income' || market === 'CASH_FI') {
    return 'fixed_income'
  }
  const s = (sector ?? '').trim().toLowerCase()
  if (!s) return 'general'

  if (/(gold|precious|bullion|黄金|贵金属)/i.test(s)) return 'gold_precious'
  if (/(bond|treasury|fixed[\s_-]?income|rate|债|固收)/i.test(s)) return 'fixed_income'
  if (/(energy|oil|gas|coal|commodit|mining|materials|petroleum|能源|石油|原油|煤炭|有色|资源)/i.test(s)) {
    return 'energy_commodities'
  }
  if (/(tech|semi|chip|software|cloud|internet|ai\b|growth|nasdaq|科技|半导体|芯片|软件|互联网|人工智能|成长)/i.test(s)) {
    return 'tech_growth'
  }
  if (/(financ|bank|insur|broker|credit|金融|银行|保险|券商)/i.test(s)) return 'financials'
  if (/(dividend|defensive|utilit|staple|health|pharma|reit|高股息|红利|公用事业|防御|必选消费|医药)/i.test(s)) {
    return 'dividend_defensive'
  }
  if (/(export|industrial|auto|manufactur|machinery|shipping|cyclical|出口|制造|工业|汽车|航运|周期)/i.test(s)) {
    return 'exporters_cyclical'
  }
  return 'general'
}

function formatSignedBps(changeBps: number | null, unit: 'bps' | 'pct' = 'bps'): string {
  if (changeBps === null) return 'n/a'
  const sign = changeBps > 0 ? '+' : ''
  if (unit === 'pct') {
    return `${sign}${(changeBps / 100).toFixed(2)}%`
  }
  return `${sign}${changeBps} bps`
}

// ---------------------------------------------------------------------------
// 3. Per-Factor Evaluation & Market/Sector Transmission Rules
// ---------------------------------------------------------------------------

function evaluateUs10yFactor(
  metric: ResolvedMetric,
  market: Market | null,
  sectorBucket: NormalizedSectorBucket
): CrossAssetFactorSignal {
  const meta = FACTOR_LABELS.us10y
  if (metric.value === null) {
    return {
      id: 'us10y',
      label: meta.en,
      labelZh: meta.zh,
      value: null,
      changeBps: null,
      direction: 'unavailable',
      impactNote: 'US 10Y yield unavailable; discount-rate pressure cannot be confirmed.',
      impactNoteZh: '美债10年期收益率缺失，暂无法确认无风险利率折现压力。'
    }
  }

  const v = metric.value
  const ch = metric.changeBps ?? 0
  const isTightening = v >= 4.5 || (v >= 4.1 && ch >= 8) || ch >= 12
  const isEasing = v <= 3.6 || ch <= -10
  const deltaStr = metric.changeBps !== null ? ` (${formatSignedBps(metric.changeBps, 'bps')})` : ''

  if (isTightening) {
    if (sectorBucket === 'financials' && v <= 5.2 && ch < 20) {
      return {
        id: 'us10y',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: 'tailwind',
        impactNote: `US 10Y at ${v.toFixed(2)}%${deltaStr} supports bank/insurer net interest margins while avoiding disorderly spike.`,
        impactNoteZh: `美债10Y位于 ${v.toFixed(2)}%${deltaStr}，温和偏高利率对银行/保险净息差形成支撑。`
      }
    }
    const targetTagEn =
      sectorBucket === 'tech_growth'
        ? 'long-duration tech/growth multiples'
        : market === 'HK'
          ? 'HK offshore growth liquidity (USD-pegged rates)'
          : sectorBucket === 'gold_precious'
            ? 'non-yielding gold via higher real-rate opportunity cost'
            : sectorBucket === 'fixed_income'
              ? 'bond duration prices'
              : 'equity valuation multiples'
    const targetTagZh =
      sectorBucket === 'tech_growth'
        ? '长久期科技与成长股估值'
        : market === 'HK'
          ? '联系汇率下的港股离岸流动性与成长估值'
          : sectorBucket === 'gold_precious'
            ? '黄金（无息资产实际利率机会成本上升）'
            : sectorBucket === 'fixed_income'
              ? '长久期债券价格'
              : '权益资产估值倍数'
    return {
      id: 'us10y',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'headwind',
      impactNote: `Elevated/rising US 10Y (${v.toFixed(2)}%${deltaStr}) pressures ${targetTagEn}.`,
      impactNoteZh: `美债10Y走高至 ${v.toFixed(2)}%${deltaStr}，对${targetTagZh}形成折现率压制。`
    }
  }

  if (isEasing) {
    const dir: CrossAssetFactorDirection = sectorBucket === 'financials' ? 'neutral' : 'tailwind'
    return {
      id: 'us10y',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: dir,
      impactNote: `Softening/accommodative US 10Y (${v.toFixed(2)}%${deltaStr}) relieves discount-rate pressure on duration assets.`,
      impactNoteZh: `美债10Y回落至 ${v.toFixed(2)}%${deltaStr}，缓解长久期资产与成长板块的估值折现压力。`
    }
  }

  return {
    id: 'us10y',
    label: meta.en,
    labelZh: meta.zh,
    value: v,
    changeBps: metric.changeBps,
    direction: 'neutral',
    impactNote: `US 10Y steady at ${v.toFixed(2)}%${deltaStr}; rates are not an acute valuation driver.`,
    impactNoteZh: `美债10Y平稳运行于 ${v.toFixed(2)}%${deltaStr}，利率端暂未形成显著单边冲击。`
  }
}

function evaluateDxyFactor(
  metric: ResolvedMetric,
  market: Market | null,
  sectorBucket: NormalizedSectorBucket
): CrossAssetFactorSignal {
  const meta = FACTOR_LABELS.dxy
  if (metric.value === null) {
    return {
      id: 'dxy',
      label: meta.en,
      labelZh: meta.zh,
      value: null,
      changeBps: null,
      direction: 'unavailable',
      impactNote: 'DXY dollar index unavailable; FX liquidity spillover cannot be confirmed.',
      impactNoteZh: '美元指数 DXY 缺失，暂无法评估汇率与离岸流动性外溢。'
    }
  }

  const v = metric.value
  const ch = metric.changeBps ?? 0
  const isStrong = v >= 105.0 || (v >= 103.0 && ch >= 60) || ch >= 80
  const isSoft = v <= 99.5 || ch <= -60
  const deltaStr = metric.changeBps !== null ? ` (${formatSignedBps(metric.changeBps, 'pct')})` : ''

  if (isStrong) {
    if (market === 'JP' && v < 108.5 && sectorBucket !== 'energy_commodities') {
      return {
        id: 'dxy',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: 'tailwind',
        impactNote: `Stronger DXY (${v.toFixed(2)}${deltaStr}) weakens JPY, providing FX earnings translation tailwind for Japanese exporters (watch intervention risk).`,
        impactNoteZh: `美元走强至 ${v.toFixed(2)}${deltaStr} 压低日元，利好日本出口企业海外盈利折算（需关注汇率干预风险）。`
      }
    }
    const targetEn =
      market === 'HK'
        ? 'HK offshore flows and China ADR/HK growth sentiment'
        : market === 'CN_A' || market === 'CN_ETF'
          ? 'CNY FX sentiment and northbound foreign inflows'
          : market === 'KR'
            ? 'KRW FX stability and foreign equity flows'
            : sectorBucket === 'gold_precious'
              ? 'USD-denominated gold prices'
              : 'US multinational overseas earnings and global liquidity'
    const targetZh =
      market === 'HK'
        ? '港股离岸资金面与成长股风险偏好'
        : market === 'CN_A' || market === 'CN_ETF'
          ? '人民币汇率预期与北向资金流向'
          : market === 'KR'
            ? '韩元汇率稳定性与外资流向'
            : sectorBucket === 'gold_precious'
              ? '美元计价黄金价格'
              : '跨国企业海外营收折算与全球流动性'
    return {
      id: 'dxy',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'headwind',
      impactNote: `Firm/rising DXY (${v.toFixed(2)}${deltaStr}) creates FX tightening headwind for ${targetEn}.`,
      impactNoteZh: `美元指数走强至 ${v.toFixed(2)}${deltaStr}，对${targetZh}构成汇率与流动性逆风。`
    }
  }

  if (isSoft) {
    if (market === 'JP') {
      return {
        id: 'dxy',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: 'headwind',
        impactNote: `Softer DXY (${v.toFixed(2)}${deltaStr}) strengthens JPY, creating mild FX headwind for Japanese exporters.`,
        impactNoteZh: `美元走弱至 ${v.toFixed(2)}${deltaStr} 推升日元，对日本出口板块构成一定汇兑逆风。`
      }
    }
    return {
      id: 'dxy',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'tailwind',
      impactNote: `Softer DXY (${v.toFixed(2)}${deltaStr}) eases global FX pressure and supports non-US/HK/EM & gold flows.`,
      impactNoteZh: `美元指数回落至 ${v.toFixed(2)}${deltaStr}，缓和非美汇率压力并利好港股/新兴市场及黄金资金面。`
    }
  }

  return {
    id: 'dxy',
    label: meta.en,
    labelZh: meta.zh,
    value: v,
    changeBps: metric.changeBps,
    direction: 'neutral',
    impactNote: `DXY range-bound at ${v.toFixed(2)}${deltaStr}; FX spillover remains contained.`,
    impactNoteZh: `美元指数震荡于 ${v.toFixed(2)}${deltaStr}，汇率外溢影响相对中性。`
  }
}

function evaluateVixFactor(
  metric: ResolvedMetric,
  sectorBucket: NormalizedSectorBucket
): CrossAssetFactorSignal {
  const meta = FACTOR_LABELS.vix
  if (metric.value === null) {
    return {
      id: 'vix',
      label: meta.en,
      labelZh: meta.zh,
      value: null,
      changeBps: null,
      direction: 'unavailable',
      impactNote: 'VIX unavailable; implied equity volatility stress cannot be confirmed.',
      impactNoteZh: 'VIX 恐慌指数缺失，暂无法确认权益市场波动率压力。'
    }
  }

  const v = metric.value
  const ch = metric.changeBps ?? 0
  const isStress = v >= 25 || (v >= 20 && ch >= 1000)
  const isElevated = v >= 20
  const isCalm = v <= 15 && ch < 800
  const deltaStr = metric.changeBps !== null ? ` (${formatSignedBps(metric.changeBps, 'pct')})` : ''

  if (isStress) {
    if (sectorBucket === 'gold_precious') {
      return {
        id: 'vix',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: 'tailwind',
        impactNote: `Elevated VIX stress (${v.toFixed(2)}${deltaStr}) boosts safe-haven hedging demand for gold.`,
        impactNoteZh: `VIX 飙升至 ${v.toFixed(2)}${deltaStr}，市场避险需求增强利好黄金对冲配置。`
      }
    }
    return {
      id: 'vix',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'headwind',
      impactNote: `VIX volatility stress (${v.toFixed(2)}${deltaStr}) drives cross-asset risk-off drag and tighter position sizing.`,
      impactNoteZh: `VIX 升至 ${v.toFixed(2)}${deltaStr} 处于高压区间，权益波动拖累显著，需严格控制仓位与回撤。`
    }
  }

  if (isElevated) {
    const dir: CrossAssetFactorDirection =
      sectorBucket === 'gold_precious' || sectorBucket === 'dividend_defensive'
        ? 'neutral'
        : 'headwind'
    return {
      id: 'vix',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: dir,
      impactNote: `Elevated VIX (${v.toFixed(2)}${deltaStr}) signals fragile sentiment and higher drawdown risk on high-beta entries.`,
      impactNoteZh: `VIX 偏高至 ${v.toFixed(2)}${deltaStr}，情绪偏谨慎，高弹性标的追高回撤风险上升。`
    }
  }

  if (isCalm) {
    const dir: CrossAssetFactorDirection = sectorBucket === 'gold_precious' ? 'neutral' : 'tailwind'
    return {
      id: 'vix',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: dir,
      impactNote: `Low VIX (${v.toFixed(2)}${deltaStr}) reflects calm implied volatility and supportive risk-taking backdrop.`,
      impactNoteZh: `VIX 处于低位 ${v.toFixed(2)}${deltaStr}，隐含波动率平稳，有利于风险资产延续趋势。`
    }
  }

  return {
    id: 'vix',
    label: meta.en,
    labelZh: meta.zh,
    value: v,
    changeBps: metric.changeBps,
    direction: 'neutral',
    impactNote: `VIX moderate at ${v.toFixed(2)}${deltaStr}; volatility backdrop is balanced.`,
    impactNoteZh: `VIX 温和运行于 ${v.toFixed(2)}${deltaStr}，波动率环境总体可控。`
  }
}

function evaluateGoldFactor(
  metric: ResolvedMetric,
  vixValue: number | null,
  breadthValue: number | null,
  sectorBucket: NormalizedSectorBucket
): CrossAssetFactorSignal {
  const meta = FACTOR_LABELS.gold
  if (metric.value === null) {
    return {
      id: 'gold',
      label: meta.en,
      labelZh: meta.zh,
      value: null,
      changeBps: null,
      direction: 'unavailable',
      impactNote: 'Gold spot unavailable; safe-haven demand signal is missing.',
      impactNoteZh: '国际黄金数据缺失，暂无法观察避险资金动向。'
    }
  }

  const v = metric.value
  const ch = metric.changeBps ?? 0
  const deltaStr = metric.changeBps !== null ? ` (${formatSignedBps(metric.changeBps, 'pct')})` : ''

  if (ch >= 150) {
    if (sectorBucket === 'gold_precious') {
      return {
        id: 'gold',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: 'tailwind',
        impactNote: `Strong gold bid (${v.toFixed(2)}${deltaStr}) confirms active safe-haven and real-asset momentum.`,
        impactNoteZh: `金价强势上行至 ${v.toFixed(2)}${deltaStr}，避险与实物资产动能积极。`
      }
    }
    const defensiveStress = (vixValue !== null && vixValue >= 20) || (breadthValue !== null && breadthValue <= 40)
    return {
      id: 'gold',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: defensiveStress ? 'headwind' : 'neutral',
      impactNote: defensiveStress
        ? `Gold safe-haven surge (${v.toFixed(2)}${deltaStr}) alongside equity stress confirms defensive rotation.`
        : `Gold rally (${v.toFixed(2)}${deltaStr}) signals steady hedging demand without acute equity dislocation.`,
      impactNoteZh: defensiveStress
        ? `黄金急涨至 ${v.toFixed(2)}${deltaStr} 且伴随权益承压，反映资金向防御避险轮动。`
        : `黄金上涨至 ${v.toFixed(2)}${deltaStr}，对冲需求抬升但暂未引发权益流动性踩踏。`
    }
  }

  if (ch <= -150) {
    return {
      id: 'gold',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: sectorBucket === 'gold_precious' ? 'headwind' : 'neutral',
      impactNote: `Gold pullback (${v.toFixed(2)}${deltaStr}) indicates easing safe-haven bid or real-rate repricing.`,
      impactNoteZh: `金价回落至 ${v.toFixed(2)}${deltaStr}，反映避险溢价收敛或实际利率重定价。`
    }
  }

  return {
    id: 'gold',
    label: meta.en,
    labelZh: meta.zh,
    value: v,
    changeBps: metric.changeBps,
    direction: 'neutral',
    impactNote: `Gold steady near ${v.toFixed(2)}${deltaStr}; safe-haven demand is balanced.`,
    impactNoteZh: `金价平稳运行于 ${v.toFixed(2)}${deltaStr}，避险情绪保持中性。`
  }
}

function evaluateOilFactor(
  metric: ResolvedMetric,
  market: Market | null,
  sectorBucket: NormalizedSectorBucket
): CrossAssetFactorSignal {
  const meta = FACTOR_LABELS.oil
  if (metric.value === null) {
    return {
      id: 'oil',
      label: meta.en,
      labelZh: meta.zh,
      value: null,
      changeBps: null,
      direction: 'unavailable',
      impactNote: 'Crude oil unavailable; energy inflation transmission cannot be confirmed.',
      impactNoteZh: '原油价格缺失，暂无法确认能源通胀传导压力。'
    }
  }

  const v = metric.value
  const ch = metric.changeBps ?? 0
  const isSpiking = v >= 90 || (v >= 82 && ch >= 200) || ch >= 300
  const isSoft = v <= 72 && ch <= 150
  const deltaStr = metric.changeBps !== null ? ` (${formatSignedBps(metric.changeBps, 'pct')})` : ''

  if (isSpiking) {
    if (sectorBucket === 'energy_commodities') {
      return {
        id: 'oil',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: 'tailwind',
        impactNote: `Elevated/spiking crude (${v.toFixed(2)}${deltaStr}) directly expands upstream energy cashflows and margins.`,
        impactNoteZh: `原油走高至 ${v.toFixed(2)}${deltaStr}，直接提振上游能源与资源品盈利弹性。`
      }
    }
    const importHeavy = market === 'JP' || market === 'KR'
    return {
      id: 'oil',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'headwind',
      impactNote: importHeavy
        ? `High/rising crude (${v.toFixed(2)}${deltaStr}) raises energy import costs and inflation drag for ${market} equities.`
        : `High/rising crude (${v.toFixed(2)}${deltaStr}) revives headline inflation risk and constrains rate-cut room.`,
      impactNoteZh: importHeavy
        ? `原油高企至 ${v.toFixed(2)}${deltaStr}，抬升 ${market} 能源进口成本与企业利润率压力。`
        : `原油上行至 ${v.toFixed(2)}${deltaStr}，推升再通胀担忧并压缩宽松空间。`
    }
  }

  if (isSoft) {
    if (sectorBucket === 'energy_commodities') {
      const severe = v < 62 || ch <= -250
      return {
        id: 'oil',
        label: meta.en,
        labelZh: meta.zh,
        value: v,
        changeBps: metric.changeBps,
        direction: severe ? 'headwind' : 'neutral',
        impactNote: `Soft crude (${v.toFixed(2)}${deltaStr}) caps upstream energy revenue realizations.`,
        impactNoteZh: `油价偏弱于 ${v.toFixed(2)}${deltaStr}，压制能源上游盈利预期。`
      }
    }
    return {
      id: 'oil',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'tailwind',
      impactNote: `Contained crude (${v.toFixed(2)}${deltaStr}) eases input-cost and headline inflation pressure.`,
      impactNoteZh: `油价维持温和区间 ${v.toFixed(2)}${deltaStr}，缓解成本端与通胀约束。`
    }
  }

  return {
    id: 'oil',
    label: meta.en,
    labelZh: meta.zh,
    value: v,
    changeBps: metric.changeBps,
    direction: 'neutral',
    impactNote: `Crude oil balanced at ${v.toFixed(2)}${deltaStr}; inflation impulse is neutral.`,
    impactNoteZh: `油价温和运行于 ${v.toFixed(2)}${deltaStr}，通胀传导相对平稳。`
  }
}

function evaluateEquityBreadthFactor(
  metric: ResolvedMetric,
  market: Market | null
): CrossAssetFactorSignal {
  const meta = FACTOR_LABELS.equity_breadth
  if (metric.value === null) {
    return {
      id: 'equity_breadth',
      label: meta.en,
      labelZh: meta.zh,
      value: null,
      changeBps: null,
      direction: 'unavailable',
      impactNote: 'Broad equity index regime unavailable; cross-market participation cannot be confirmed.',
      impactNoteZh: '跨市场宽基广度数据缺失，暂无法确认指数参与度。'
    }
  }

  const v = metric.value
  const deltaStr = metric.changeBps !== null ? ` (${formatSignedBps(metric.changeBps, 'pct')})` : ''
  const scopeEn = market ? `${market} and global benchmarks` : 'CN_A / US broad indices'
  const scopeZh = market ? `${market} 及跨市场宽基` : 'A股与美股宽基指数'

  if (v >= 65) {
    return {
      id: 'equity_breadth',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'tailwind',
      impactNote: `Constructive equity breadth (${v.toFixed(1)}%${deltaStr}) confirms broad participation across ${scopeEn}.`,
      impactNoteZh: `宽基广度达 ${v.toFixed(1)}%${deltaStr}，${scopeZh}呈现健康的多头扩散格局。`
    }
  }

  if (v <= 35) {
    return {
      id: 'equity_breadth',
      label: meta.en,
      labelZh: meta.zh,
      value: v,
      changeBps: metric.changeBps,
      direction: 'headwind',
      impactNote: `Weak equity breadth (${v.toFixed(1)}%${deltaStr}) warns of narrow leadership and downside spillover across ${scopeEn}.`,
      impactNoteZh: `宽基广度走弱至 ${v.toFixed(1)}%${deltaStr}，${scopeZh}结构承压，需警惕补跌风险。`
    }
  }

  return {
    id: 'equity_breadth',
    label: meta.en,
    labelZh: meta.zh,
    value: v,
    changeBps: metric.changeBps,
    direction: 'neutral',
    impactNote: `Mixed equity breadth (${v.toFixed(1)}%${deltaStr}) suggests stock-selective rotation rather than uniform beta.`,
    impactNoteZh: `宽基广度处于 ${v.toFixed(1)}%${deltaStr} 中性区间，市场以结构性分化为主。`
  }
}

// ---------------------------------------------------------------------------
// 4. Regime Classification & Bilingual Transmission Summary
// ---------------------------------------------------------------------------

function classifyCrossAssetMacroRegime(params: {
  availableCount: number
  us10y: ResolvedMetric
  dxy: ResolvedMetric
  vix: ResolvedMetric
  gold: ResolvedMetric
  oil: ResolvedMetric
  breadth: ResolvedMetric
  factors: readonly CrossAssetFactorSignal[]
}): CrossAssetMacroRegime {
  const { availableCount, us10y, dxy, vix, gold, oil, breadth, factors } = params
  if (availableCount < MIN_REQUIRED_CROSS_ASSET_FACTORS) {
    return 'unavailable'
  }

  const vixVal = vix.value
  const vixCh = vix.changeBps ?? 0
  const us10yVal = us10y.value
  const us10yCh = us10y.changeBps ?? 0
  const dxyVal = dxy.value
  const dxyCh = dxy.changeBps ?? 0
  const goldCh = gold.changeBps ?? 0
  const oilVal = oil.value
  const oilCh = oil.changeBps ?? 0
  const breadthVal = breadth.value

  // 1. Acute panic always classifies as risk_off
  if (vixVal !== null && vixVal >= 32) {
    return 'risk_off'
  }

  // 2. Stagflation watch: energy inflation shock + elevated/rising yields + non-expanding growth breadth
  const oilHot = (oilVal !== null && oilVal >= 88) || oilCh >= 250
  const ratesHot = (us10yVal !== null && us10yVal >= 4.25) || us10yCh >= 8
  const growthSluggish = breadthVal === null || breadthVal <= 50
  if (
    (oilHot && ratesHot && growthSluggish) ||
    (oilVal !== null && oilVal >= 92 && ((us10yVal !== null && us10yVal >= 4.0) || (vixVal !== null && vixVal >= 20)))
  ) {
    return 'stagflation_watch'
  }

  // 3. Risk-off: elevated volatility, defensive gold surge, or collapsing breadth
  const isRiskOff =
    (vixVal !== null && (vixVal >= 25 || (vixVal >= 20 && vixCh >= 1000))) ||
    (vixVal !== null && vixVal >= 22 && breadthVal !== null && breadthVal <= 40) ||
    (breadthVal !== null && breadthVal <= 30 && (goldCh >= 150 || (vixVal !== null && vixVal >= 20))) ||
    (vixVal !== null && vixVal >= 20 && goldCh >= 150 && (breadthVal === null || breadthVal < 50))
  if (isRiskOff) {
    return 'risk_off'
  }

  // 4. Tightening: elevated/rising rates and firm/rising US dollar
  const us10yTight = (us10yVal !== null && us10yVal >= 4.4) || us10yCh >= 10
  const dxyTight = (dxyVal !== null && dxyVal >= 104.0) || dxyCh >= 60
  if (
    (us10yTight && dxyTight) ||
    (us10yVal !== null && us10yVal >= 4.65 && us10yCh >= 5) ||
    (dxyVal !== null && dxyVal >= 106.0 && (us10yVal === null || us10yVal >= 4.1))
  ) {
    return 'tightening'
  }

  // 5. Risk-on: benign vol, non-tightening rates/FX/oil, and constructive participation
  const tailwindCount = factors.filter((f) => f.direction === 'tailwind').length
  const headwindCount = factors.filter((f) => f.direction === 'headwind').length
  const volBenign = vixVal === null || (vixVal <= 17.5 && vixCh < 800)
  const ratesBenign = us10yVal === null || (us10yVal <= 4.35 && us10yCh < 10)
  const dxyBenign = dxyVal === null || (dxyVal <= 104.5 && dxyCh < 60)
  const oilBenign = oilVal === null || (oilVal <= 85 && oilCh < 250)
  const hasConstructiveAnchor =
    (breadthVal !== null && breadthVal >= 60) ||
    (vixVal !== null && vixVal <= 15 && ((us10yVal !== null && us10yVal <= 4.1) || (dxyVal !== null && dxyVal <= 101.0))) ||
    (tailwindCount >= 2 && headwindCount === 0)

  if (volBenign && ratesBenign && dxyBenign && oilBenign && hasConstructiveAnchor) {
    return 'risk_on'
  }

  return 'neutral'
}

function buildTargetTransmissionClause(
  market: Market | null,
  sector: string | null,
  sectorBucket: NormalizedSectorBucket,
  regime: CrossAssetMacroRegime
): { en: string; zh: string } {
  const sectorSuffixEn = sector ? ` (${sector})` : ''
  const sectorSuffixZh = sector ? `（${sector}）` : ''

  if (sectorBucket === 'tech_growth' && (market === 'US' || market === 'HK')) {
    return {
      en: `For ${market} tech/growth${sectorSuffixEn}, US 10Y duration sensitivity, DXY liquidity, and VIX vol drag are the primary valuation transmission channels.`,
      zh: `针对 ${market} 科技/成长板块${sectorSuffixZh}，美债10Y折现率、美元流动性与 VIX 波动率是核心估值传导通道。`
    }
  }
  if (market === 'HK') {
    return {
      en: `For HK equities${sectorSuffixEn}, USD-pegged liquidity amplifies US 10Y and DXY swings alongside offshore risk appetite.`,
      zh: `针对港股${sectorSuffixZh}，联系汇率机制会放大美债10Y与美元指数变动对离岸流动性及估值的影响。`
    }
  }
  if (market === 'CN_A' || market === 'CN_ETF') {
    return {
      en: `For ${market}${sectorSuffixEn}, DXY/CNY FX spillover and domestic broad equity breadth drive foreign-flow rhythm under global rate constraints.`,
      zh: `针对 ${market}${sectorSuffixZh}，美元/人民币汇率外溢与国内宽基广度共同主导外资节奏与风格切换。`
    }
  }
  if (market === 'JP') {
    return {
      en: `For JP equities${sectorSuffixEn}, USD/JPY (DXY) exporter earnings translation interacts with crude oil import costs and global VIX beta.`,
      zh: `针对日股${sectorSuffixZh}，美元/日元（DXY）对出口盈利的汇兑弹性需与原油进口成本及全球 VIX 联动评估。`
    }
  }
  if (market === 'KR') {
    return {
      en: `For KR equities${sectorSuffixEn}, KRW (DXY) FX spillover, US rate sensitivity in semiconductors, and energy import costs govern cycle risk.`,
      zh: `针对韩股${sectorSuffixZh}，韩元（DXY）汇率外溢、半导体对美债利率敏感度及原油进口成本共同决定周期弹性。`
    }
  }
  if (sectorBucket === 'gold_precious') {
    return {
      en: `For gold${sectorSuffixEn}, real-yield (US 10Y) opportunity cost and inverse DXY moves compete against VIX safe-haven demand.`,
      zh: `针对黄金资产${sectorSuffixZh}，美债实际利率机会成本与美元反向压制正与 VIX 避险买盘博弈。`
    }
  }
  if (sectorBucket === 'energy_commodities') {
    return {
      en: `For energy/commodities${sectorSuffixEn}, crude oil price momentum drives cashflows while global equity breadth and VIX guard demand durability.`,
      zh: `针对能源/资源板块${sectorSuffixZh}，原油动能主导盈利弹性，同时需以宽基广度与 VIX 验证终端需求韧性。`
    }
  }
  if (sectorBucket === 'financials') {
    return {
      en: `For financials${sectorSuffixEn}, moderate yield curves aid net interest margins, whereas acute VIX stress raises credit/valuation risk.`,
      zh: `针对金融板块${sectorSuffixZh}，温和偏高利率有助于净息差，但若 VIX 急升需防信用与波动率冲击。`
    }
  }
  if (market === 'US') {
    return {
      en: `For US equities${sectorSuffixEn}, US 10Y discount rates, DXY multinational FX translation, and VIX volatility govern multiple expansion vs compression.`,
      zh: `针对美股${sectorSuffixZh}，美债10Y折现率、美元对跨国盈利的汇兑影响及 VIX 波动率共同主导估值扩张或收缩。`
    }
  }

  return {
    en:
      regime === 'risk_off' || regime === 'stagflation_watch'
        ? 'Cross-asset signals favor defensive sizing, liquidity discipline, and avoiding high-beta leverage.'
        : 'Monitor rates (US 10Y), FX (DXY), volatility (VIX), and equity breadth alignment before scaling risk.',
    zh:
      regime === 'risk_off' || regime === 'stagflation_watch'
        ? '跨资产信号偏向防御，建议强化仓位与流动性纪律，回避高波动追高。'
        : '加仓前建议同步核对美债利率、美元指数、VIX 波动率与宽基广度的共振方向。'
  }
}

// ---------------------------------------------------------------------------
// 5. Public Pure Entrypoint & Prompt Formatter
// ---------------------------------------------------------------------------

/**
 * Pure deterministic Cross-Asset Macro-to-Stock Context Engine.
 * Consumes US10Y, DXY, VIX, Gold, Crude Oil, and broad equity breadth / CN_A & US regime
 * metrics plus optional target `market` / `sector` / `assetClass`, returning structured
 * factor signals, macro regime, coverage ratio, and bilingual transmission summaries.
 *
 * Partial-data guardrail: if fewer than 2 of 6 factors are available, `macroRegime` is
 * guaranteed to be `'unavailable'` — missing data is NEVER silently treated as calm.
 */
export function buildCrossAssetContextPure(
  input: CrossAssetContextInput = {}
): CrossAssetContextResult {
  const targetMarket = input.market ?? null
  const targetSector = input.sector?.trim() ? input.sector.trim() : null
  const targetAssetClass = input.assetClass ?? null
  const sectorBucket = classifySectorBucket(targetSector, targetMarket, targetAssetClass)

  const us10yMetric = extractMetric(
    input.us10y,
    input.us10yChangeBps,
    findMacroItem(input.macroSnapshot, 'US10Y'),
    { isYieldPct: true, minValue: -2, maxValue: 25 }
  )
  const dxyMetric = extractMetric(
    input.dxy,
    input.dxyChangeBps,
    findMacroItem(input.macroSnapshot, 'DXY'),
    { minValue: 50, maxValue: 180 }
  )
  const vixMetric = extractMetric(
    input.vix,
    input.vixChangeBps,
    findMacroItem(input.macroSnapshot, 'VIX'),
    { minValue: 5, maxValue: 150 }
  )
  const goldMetric = extractMetric(
    input.gold,
    input.goldChangeBps,
    findCrossAssetCommodityFallback(input.macroSnapshot, 'GOLD'),
    {
      minValue: 100,
      maxValue: 25_000
    }
  )
  const oilMetric = extractMetric(
    input.oil,
    input.oilChangeBps,
    findCrossAssetCommodityFallback(input.macroSnapshot, 'OIL'),
    {
      minValue: 5,
      maxValue: 400
    }
  )
  const breadthMetric = extractEquityBreadthMetric(input)

  const factors: CrossAssetFactorSignal[] = [
    evaluateUs10yFactor(us10yMetric, targetMarket, sectorBucket),
    evaluateDxyFactor(dxyMetric, targetMarket, sectorBucket),
    evaluateVixFactor(vixMetric, sectorBucket),
    evaluateGoldFactor(goldMetric, vixMetric.value, breadthMetric.value, sectorBucket),
    evaluateOilFactor(oilMetric, targetMarket, sectorBucket),
    evaluateEquityBreadthFactor(breadthMetric, targetMarket)
  ]

  const totalFactors = factors.length
  const unavailableFactorIds = factors
    .filter((f) => f.direction === 'unavailable')
    .map((f) => f.id)
  const availableCount = totalFactors - unavailableFactorIds.length
  const coverageRatio = roundTo(availableCount / totalFactors, 4)

  const macroRegime = classifyCrossAssetMacroRegime({
    availableCount,
    us10y: us10yMetric,
    dxy: dxyMetric,
    vix: vixMetric,
    gold: goldMetric,
    oil: oilMetric,
    breadth: breadthMetric,
    factors
  })

  const asOfDate =
    input.asOfDate ??
    input.marketRegimeSnapshot?.asOfDate ??
    (input.macroSnapshot?.fetchedAt ? input.macroSnapshot.fetchedAt.slice(0, 10) : null)

  let marketTransmissionSummary: string
  let marketTransmissionSummaryZh: string

  if (macroRegime === 'unavailable') {
    const missingStr = unavailableFactorIds.join(', ')
    marketTransmissionSummary =
      `Macro regime unavailable (${availableCount}/${totalFactors} factors covered; missing: ${missingStr}). ` +
      'Partial macro inputs are NOT assumed calm — treat cross-asset risk conservatively and cap conviction until rates/FX/volatility feeds recover.'
    marketTransmissionSummaryZh =
      `宏观体制不可判定（仅覆盖 ${availableCount}/${totalFactors} 项因子，缺失：${missingStr}）。` +
      '缺失数据严禁默认视为“平静/无风险”，在利率、汇率与波动率指标恢复前应保守控制仓位与置信度。'
  } else {
    const headwinds = factors.filter((f) => f.direction === 'headwind')
    const tailwinds = factors.filter((f) => f.direction === 'tailwind')

    const headwindEn =
      headwinds.length > 0
        ? `Headwinds: ${headwinds.map((f) => `${f.label} (${f.value})`).join(', ')}.`
        : 'No acute cross-asset headwinds detected.'
    const tailwindEn =
      tailwinds.length > 0
        ? `Tailwinds: ${tailwinds.map((f) => `${f.label} (${f.value})`).join(', ')}.`
        : ''
    const missingClauseEn =
      unavailableFactorIds.length > 0
        ? ` Partial coverage (${availableCount}/${totalFactors}; missing: ${unavailableFactorIds.join(', ')}) — do not assume missing factors are calm.`
        : ` Coverage ${availableCount}/${totalFactors}.`

    const headwindZh =
      headwinds.length > 0
        ? `逆风因子：${headwinds.map((f) => `${f.labelZh}(${f.value})`).join('、')}。`
        : '当前未出现显著跨资产逆风。'
    const tailwindZh =
      tailwinds.length > 0
        ? `顺风因子：${tailwinds.map((f) => `${f.labelZh}(${f.value})`).join('、')}。`
        : ''
    const missingClauseZh =
      unavailableFactorIds.length > 0
        ? `（覆盖率 ${availableCount}/${totalFactors}，缺失 ${unavailableFactorIds.join('/')}，勿将缺失项视为平静。）`
        : `（覆盖率 ${availableCount}/${totalFactors}。）`

    const targetClause = buildTargetTransmissionClause(
      targetMarket,
      targetSector,
      sectorBucket,
      macroRegime
    )

    marketTransmissionSummary = [
      `Macro Regime: ${REGIME_LABELS[macroRegime].en}.${missingClauseEn}`,
      headwindEn,
      tailwindEn,
      targetClause.en
    ]
      .filter(Boolean)
      .join(' ')

    marketTransmissionSummaryZh = [
      `宏观体制：${REGIME_LABELS[macroRegime].zh}${missingClauseZh}`,
      headwindZh,
      tailwindZh,
      targetClause.zh
    ]
      .filter(Boolean)
      .join('')
  }

  return {
    asOfDate,
    macroRegime,
    targetMarket,
    targetSector,
    targetAssetClass,
    factors,
    availableCount,
    totalFactors,
    coverageRatio,
    marketTransmissionSummary,
    marketTransmissionSummaryZh,
    transmissionSummaryBilingual: {
      en: marketTransmissionSummary,
      zh: marketTransmissionSummaryZh
    },
    unavailableFactorIds
  }
}

/**
 * Formats a `CrossAssetContextResult` into a concise, strictly zero-PII / zero-amount
 * prompt block suitable for injecting into local agent structured analysis prompts.
 */
export function formatCrossAssetContextForPrompt(
  ctx: CrossAssetContextResult,
  locale: AppLocale = 'en'
): string {
  const isZh = locale === 'zh-CN'
  const header = isZh
    ? '### 跨资产宏观传导上下文（仅公开宏观基准，无个人金额/账户信息）'
    : '### Cross-Asset Macro Transmission Context (Public Benchmarks Only — Zero Portfolio Amounts/PII)'
  const summaryLine = isZh ? ctx.marketTransmissionSummaryZh : ctx.marketTransmissionSummary
  const factorLines = ctx.factors.map((f) => {
    const name = isZh ? f.labelZh : f.label
    const valStr = f.value !== null ? String(f.value) : 'N/A'
    const chStr =
      f.changeBps !== null
        ? f.id === 'us10y'
          ? `, ${formatSignedBps(f.changeBps, 'bps')}`
          : `, ${formatSignedBps(f.changeBps, 'pct')}`
        : ''
    const note = isZh ? f.impactNoteZh : f.impactNote
    return `- ${name}: ${valStr}${chStr} [${f.direction}] — ${note}`
  })

  return [
    header,
    `- macroRegime: ${ctx.macroRegime} | coverageRatio: ${ctx.coverageRatio} (${ctx.availableCount}/${ctx.totalFactors})`,
    `- summary: ${summaryLine}`,
    ...factorLines
  ].join('\n')
}
