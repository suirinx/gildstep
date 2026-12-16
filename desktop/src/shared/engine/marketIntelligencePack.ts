// Pure deterministic Round 4 Market Intelligence Pack (G1-G8) for Gildstep v1.0.0.
// Covers:
// - G1: US Equity Index Futures Reference Specs (strictly isolated from spot holding valuation)
// - G2: QDII Portfolio 3-State Summary & Historical Bias Calibration (strictly reference-only)
// - G3: 94-Instrument US Stock & ETF Sector Heatmap Catalog (authentic official English names)
// - G4: 10 Hot US Concept Themes & Pure Monthly Returns Matrix (Year x 1-12M + Annual + Avg + WinRate)
// - G5: Market Fear & Greed Sentiment Index (0-100) + Deterministic Market-Data Fallback
// - G6: Unified 13F Institutions, US Congress & Corporate Insider (Form 4) Disclosures + Relevance Matcher
// - G7: Expanded 52-Fund QDII Quota & Multi-Session Estimate Catalog (all 5 categories, A/C/E/F/I/USD shares)
// - G8: Custom Multi-Fund Overlap Selector & Manual Quarterly Disclosure Calibration Merge
//
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode, Market } from '../types/domain'
import {
  BPS_SCALE,
  BPS_SCALE_BIGINT,
  FX_SCALE_BIGINT,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import {
  aggregateLookthroughBySectorAndRegion,
  computeMultiFundOverlapMatrix,
  normalizeUnderlyingKey,
  type DisclosedStockHoldingInput,
  type ExposureBreakdownBucket,
  type MultiFundOverlapMatrixResult
} from './lookthrough'
import type { QdiiEstimateSession } from './qdiiEstimator'
import { resolveCanonicalDisplayName } from './usStockNamePolicy'
import type { DataQualityLevel } from './dataCredibility'

// ============================================================================
// G1: US Equity Index Futures Reference Specs (Reference-Only Isolation)
// ============================================================================

export interface UsIndexFuturesSpec {
  readonly symbol: 'ES=F' | 'NQ=F' | 'YM=F'
  readonly spotBenchmarkSymbol: '^GSPC' | '^NDX' | '^DJI'
  readonly nameZh: string
  readonly nameEn: string
  readonly shortLabelZh: string
  readonly shortLabelEn: string
  readonly exchange: 'CME' | 'CBOT'
  readonly currency: 'USD'
  readonly isReferenceFuturesOnly: true
}

export const US_INDEX_FUTURES_SPECS: readonly UsIndexFuturesSpec[] = [
  {
    symbol: 'ES=F',
    spotBenchmarkSymbol: '^GSPC',
    nameZh: '标普500期货',
    nameEn: 'S&P 500 Futures',
    shortLabelZh: '标普期货',
    shortLabelEn: 'S&P 500 Fut',
    exchange: 'CME',
    currency: 'USD',
    isReferenceFuturesOnly: true
  },
  {
    symbol: 'NQ=F',
    spotBenchmarkSymbol: '^NDX',
    nameZh: '纳指100期货',
    nameEn: 'Nasdaq-100 Futures',
    shortLabelZh: '纳指期货',
    shortLabelEn: 'Nasdaq Fut',
    exchange: 'CME',
    currency: 'USD',
    isReferenceFuturesOnly: true
  },
  {
    symbol: 'YM=F',
    spotBenchmarkSymbol: '^DJI',
    nameZh: '道指期货',
    nameEn: 'Dow Futures',
    shortLabelZh: '道指期货',
    shortLabelEn: 'Dow Fut',
    exchange: 'CBOT',
    currency: 'USD',
    isReferenceFuturesOnly: true
  }
] as const

export const US_INDEX_FUTURES_SYMBOL_SET: ReadonlySet<string> = new Set(
  US_INDEX_FUTURES_SPECS.map((spec) => spec.symbol)
)

export function isReferenceFuturesSymbol(symbol: string): boolean {
  return US_INDEX_FUTURES_SYMBOL_SET.has(symbol.trim().toUpperCase())
}

// ============================================================================
// G2: QDII Portfolio 3-State Summary & Historical Bias Calibration
// ============================================================================

export const MAX_QDII_BIAS_CALIBRATION_BPS = 150 as const

export interface QdiiPortfolioEstimateInput {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  currency?: CurrencyCode
  session?: QdiiEstimateSession
  estimatedChangeBps: number
  estimatedPnlMinor?: number | null
  estimatedHoldingPnlMinor?: number | null
  extendedOvernightChangeBps?: number | null
  extendedOvernightPnlMinor?: number | null
  officialNavStatus?: 'pending' | 'updated'
  officialChangeBps?: number | null
  isOfficialNav?: false
}

export interface QdiiHoldingMetaInput {
  fundCode: string
  /** Current holding market value in portfolio base currency minor units. */
  holdingValueBaseMinor?: number
  /** Optional holding market value in fund native currency minor units. */
  holdingValueNativeMinor?: number
  /** Optional FX rate (native -> base) scaled by FX_SCALE (1e6) when converting native value. */
  fxToBaseMicros?: number
  fundCurrency?: CurrencyCode
  isUsdShare?: boolean
  /** Signed historical bias in bps (estimated - official); subtracted when calibration enabled. */
  deviationBiasBps?: number | null
}

export interface QdiiPortfolioSummaryOptions {
  applyBiasCalibration?: boolean
  globalDeviationBiasBps?: number | null
  maxBiasAdjustmentBps?: number
}

export interface QdiiFundThreeStateCard {
  readonly isOfficialNav: false
  readonly quoteKind: 'reference_estimate'
  readonly isCalibratedReference: boolean
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  currency: CurrencyCode
  isUsdShare: boolean
  holdingValueBaseMinor: number
  rawCloseOrIntradayChangeBps: number
  biasAdjustmentBps: number
  closeOrIntradayChangeBps: number
  closeOrIntradayPnlMinor: number
  extendedOvernightChangeBps: number | null
  extendedOvernightPnlMinor: number | null
  officialNavStatus: 'pending' | 'updated'
  officialChangeBps: number | null
}

export interface QdiiPortfolioEstimateSummary {
  readonly isOfficialNav: false
  readonly quoteKind: 'reference_estimate'
  readonly isCalibratedReference: boolean
  totalEstimatedValueMinor: number
  totalEstimatedPnlMinor: number
  totalEstimatedChangeBps: number
  overnightEstimatedPnlMinor: number
  overnightChangeBps: number
  usdShareFundCount: number
  fundCount: number
  appliedBiasCapBps: number
  cards: QdiiFundThreeStateCard[]
}

function clampBiasShiftBps(rawBiasBps: number | null | undefined, capBps: number): number {
  if (rawBiasBps === null || rawBiasBps === undefined || !Number.isFinite(rawBiasBps)) return 0
  const shift = -Math.trunc(rawBiasBps)
  return Math.max(-capBps, Math.min(capBps, shift))
}

function resolveHoldingValueBaseMinor(meta: QdiiHoldingMetaInput | undefined): number {
  if (!meta) return 0
  if (typeof meta.holdingValueBaseMinor === 'number' && Number.isFinite(meta.holdingValueBaseMinor)) {
    return Math.max(0, Math.round(meta.holdingValueBaseMinor))
  }
  if (
    typeof meta.holdingValueNativeMinor === 'number' &&
    Number.isFinite(meta.holdingValueNativeMinor) &&
    meta.holdingValueNativeMinor > 0
  ) {
    const nativeBig = BigInt(Math.round(meta.holdingValueNativeMinor))
    if (typeof meta.fxToBaseMicros === 'number' && Number.isFinite(meta.fxToBaseMicros) && meta.fxToBaseMicros > 0) {
      return toSafeNumber(
        mulDivHalfEven(nativeBig, BigInt(Math.round(meta.fxToBaseMicros)), FX_SCALE_BIGINT),
        'qdiiSummary.holdingValueBaseMinor'
      )
    }
    return Math.round(meta.holdingValueNativeMinor)
  }
  return 0
}

/**
 * Pure deterministic QDII portfolio 3-state summary with optional historical bias calibration.
 * Strictly tagged `isOfficialNav: false` — never alters official ledger valuations, TWR, or XIRR.
 */
export function computeQdiiPortfolioEstimateSummary(
  estimates: readonly QdiiPortfolioEstimateInput[],
  holdingsMeta: readonly QdiiHoldingMetaInput[] = [],
  options: QdiiPortfolioSummaryOptions = {}
): QdiiPortfolioEstimateSummary {
  const applyBiasCalibration = options.applyBiasCalibration === true
  const appliedBiasCapBps = Math.min(
    MAX_QDII_BIAS_CALIBRATION_BPS,
    Math.max(0, Math.trunc(options.maxBiasAdjustmentBps ?? MAX_QDII_BIAS_CALIBRATION_BPS))
  )

  const metaByCode = new Map<string, QdiiHoldingMetaInput>()
  for (const m of holdingsMeta) {
    const key = m.fundCode.trim().toUpperCase()
    if (key) metaByCode.set(key, m)
  }

  let totalBaseValueBig = 0n
  let totalEstPnlBig = 0n
  let totalOvernightPnlBig = 0n
  let overnightCoveredBaseBig = 0n
  let usdShareFundCount = 0

  const cards: QdiiFundThreeStateCard[] = []

  for (const est of estimates) {
    const code = est.fundCode.trim()
    if (!code) continue
    const meta = metaByCode.get(code.toUpperCase())
    const currency: CurrencyCode = meta?.fundCurrency ?? est.currency ?? 'CNY'
    const isUsdShare = meta?.isUsdShare === true || currency === 'USD'
    if (isUsdShare) usdShareFundCount += 1

    const holdingValueBaseMinor = resolveHoldingValueBaseMinor(meta)
    const holdingValBig = BigInt(holdingValueBaseMinor)

    const rawChangeBps = Number.isFinite(est.estimatedChangeBps) ? Math.trunc(est.estimatedChangeBps) : 0
    const sourceBias = meta?.deviationBiasBps ?? options.globalDeviationBiasBps ?? null
    const biasAdjustmentBps = applyBiasCalibration ? clampBiasShiftBps(sourceBias, appliedBiasCapBps) : 0
    const closeOrIntradayChangeBps = rawChangeBps + biasAdjustmentBps

    let closeOrIntradayPnlMinor: number
    if (holdingValBig > 0n) {
      closeOrIntradayPnlMinor = toSafeNumber(
        mulDivHalfEven(holdingValBig, BigInt(closeOrIntradayChangeBps), BPS_SCALE_BIGINT),
        'qdiiSummary.closeOrIntradayPnlMinor'
      )
    } else {
      const providedPnl = est.estimatedPnlMinor ?? est.estimatedHoldingPnlMinor ?? 0
      closeOrIntradayPnlMinor = Number.isFinite(providedPnl) ? Math.round(providedPnl) : 0
    }

    const rawOvernightBps =
      est.extendedOvernightChangeBps !== undefined &&
      est.extendedOvernightChangeBps !== null &&
      Number.isFinite(est.extendedOvernightChangeBps)
        ? Math.trunc(est.extendedOvernightChangeBps)
        : est.session === 'pre_market' || est.session === 'after_hours' || est.session === 'overnight'
          ? closeOrIntradayChangeBps
          : null

    let extendedOvernightPnlMinor: number | null = null
    if (rawOvernightBps !== null) {
      if (holdingValBig > 0n) {
        extendedOvernightPnlMinor = toSafeNumber(
          mulDivHalfEven(holdingValBig, BigInt(rawOvernightBps), BPS_SCALE_BIGINT),
          'qdiiSummary.extendedOvernightPnlMinor'
        )
        overnightCoveredBaseBig += holdingValBig
      } else if (
        est.extendedOvernightPnlMinor !== undefined &&
        est.extendedOvernightPnlMinor !== null &&
        Number.isFinite(est.extendedOvernightPnlMinor)
      ) {
        extendedOvernightPnlMinor = Math.round(est.extendedOvernightPnlMinor)
      } else {
        extendedOvernightPnlMinor = closeOrIntradayPnlMinor
      }
      totalOvernightPnlBig += BigInt(extendedOvernightPnlMinor)
    }

    totalBaseValueBig += holdingValBig
    totalEstPnlBig += BigInt(closeOrIntradayPnlMinor)

    cards.push({
      isOfficialNav: false,
      quoteKind: 'reference_estimate',
      isCalibratedReference: applyBiasCalibration,
      fundCode: code,
      fundName: est.fundName.trim(),
      ...(est.fundNameZh ? { fundNameZh: est.fundNameZh } : {}),
      ...(est.fundNameEn ? { fundNameEn: est.fundNameEn } : {}),
      currency,
      isUsdShare,
      holdingValueBaseMinor,
      rawCloseOrIntradayChangeBps: rawChangeBps,
      biasAdjustmentBps,
      closeOrIntradayChangeBps,
      closeOrIntradayPnlMinor,
      extendedOvernightChangeBps: rawOvernightBps,
      extendedOvernightPnlMinor,
      officialNavStatus: est.officialNavStatus ?? 'pending',
      officialChangeBps:
        est.officialChangeBps !== undefined && est.officialChangeBps !== null && Number.isFinite(est.officialChangeBps)
          ? Math.trunc(est.officialChangeBps)
          : null
    })
  }

  const totalEstimatedValueMinor = toSafeNumber(totalBaseValueBig + totalEstPnlBig, 'qdiiSummary.totalValue')
  const totalEstimatedPnlMinor = toSafeNumber(totalEstPnlBig, 'qdiiSummary.totalPnl')
  const totalEstimatedChangeBps =
    totalBaseValueBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(totalEstPnlBig, BPS_SCALE_BIGINT, totalBaseValueBig),
          'qdiiSummary.totalChangeBps'
        )
      : cards.length > 0
        ? Math.round(cards.reduce((acc, c) => acc + c.closeOrIntradayChangeBps, 0) / cards.length)
        : 0

  const overnightEstimatedPnlMinor = toSafeNumber(totalOvernightPnlBig, 'qdiiSummary.overnightPnl')
  const overnightDenomBig = overnightCoveredBaseBig > 0n ? overnightCoveredBaseBig : totalBaseValueBig
  const overnightCards = cards.filter((c) => c.extendedOvernightChangeBps !== null)
  const overnightChangeBps =
    overnightDenomBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(totalOvernightPnlBig, BPS_SCALE_BIGINT, overnightDenomBig),
          'qdiiSummary.overnightChangeBps'
        )
      : overnightCards.length > 0
        ? Math.round(
            overnightCards.reduce((acc, c) => acc + (c.extendedOvernightChangeBps ?? 0), 0) /
              overnightCards.length
          )
        : 0

  return {
    isOfficialNav: false,
    quoteKind: 'reference_estimate',
    isCalibratedReference: applyBiasCalibration,
    totalEstimatedValueMinor,
    totalEstimatedPnlMinor,
    totalEstimatedChangeBps,
    overnightEstimatedPnlMinor,
    overnightChangeBps,
    usdShareFundCount,
    fundCount: cards.length,
    appliedBiasCapBps,
    cards
  }
}

// ============================================================================
// G3: 94-Instrument US Stock & ETF Sector Heatmap Catalog
// (Rule #2: EVERY US stock/ETF uses its authentic official English name!)
// ============================================================================

export type UsHeatmapCategory =
  | 'popular'
  | 'etf'
  | 'tech'
  | 'comms'
  | 'consumer'
  | 'finance'
  | 'healthcare'
  | 'industrial_energy'
  | 'china_adr'

export const US_HEATMAP_CATEGORY_ORDER: readonly UsHeatmapCategory[] = [
  'popular',
  'etf',
  'tech',
  'comms',
  'consumer',
  'finance',
  'healthcare',
  'industrial_energy',
  'china_adr'
] as const

export const US_HEATMAP_CATEGORY_LABELS: Readonly<
  Record<UsHeatmapCategory, { zh: string; en: string }>
> = {
  popular: { zh: '热门领涨', en: 'Popular' },
  etf: { zh: '核心 ETF', en: 'Core ETFs' },
  tech: { zh: '科技与半导体', en: 'Tech & Semis' },
  comms: { zh: '通信与传媒', en: 'Communications' },
  consumer: { zh: '消费与零售', en: 'Consumer' },
  finance: { zh: '金融与资管', en: 'Financials' },
  healthcare: { zh: '医药与健康', en: 'Healthcare' },
  industrial_energy: { zh: '工业与能源电力', en: 'Industrials & Energy' },
  china_adr: { zh: '中概美股', en: 'China ADRs' }
}

export interface UsHeatmapCatalogItem {
  readonly symbol: string
  readonly name: string
  readonly category: UsHeatmapCategory
  readonly monogram: string
  readonly accentColor: string
  readonly market: 'US'
  readonly currency: 'USD'
  readonly isEtf?: boolean
}

function hm(
  symbol: string,
  name: string,
  category: UsHeatmapCategory,
  monogram: string,
  accentColor: string,
  isEtf = false
): UsHeatmapCatalogItem {
  return {
    symbol,
    name,
    category,
    monogram,
    accentColor,
    market: 'US',
    currency: 'USD',
    ...(isEtf ? { isEtf: true } : {})
  }
}

export const US_HEATMAP_CATALOG: readonly UsHeatmapCatalogItem[] = [
  // 1. Popular (15)
  hm('NVDA', 'NVIDIA Corp.', 'popular', 'NV', '#76B900'),
  hm('AAPL', 'Apple Inc.', 'popular', 'AA', '#334155'),
  hm('MSFT', 'Microsoft Corp.', 'popular', 'MS', '#0078D4'),
  hm('AMZN', 'Amazon.com Inc.', 'popular', 'AM', '#FF9900'),
  hm('GOOGL', 'Alphabet Inc.', 'popular', 'GO', '#2563EB'),
  hm('META', 'Meta Platforms', 'popular', 'MT', '#0668E1'),
  hm('TSLA', 'Tesla Inc.', 'popular', 'TS', '#DC2626'),
  hm('AVGO', 'Broadcom Inc.', 'popular', 'AV', '#B91C1C'),
  hm('TSM', 'Taiwan Semiconductor', 'popular', 'TSM', '#991B1B'),
  hm('AMD', 'Advanced Micro Devices', 'popular', 'AMD', '#0F766E'),
  hm('PLTR', 'Palantir Technologies', 'popular', 'PL', '#1E293B'),
  hm('NFLX', 'Netflix Inc.', 'popular', 'NF', '#E50914'),
  hm('ORCL', 'Oracle Corp.', 'popular', 'OR', '#C2410C'),
  hm('BRK.B', 'Berkshire Hathaway B', 'popular', 'BK', '#1D4ED8'),
  hm('COST', 'Costco Wholesale', 'popular', 'CS', '#0284C7'),

  // 2. Core ETFs (10)
  hm('QQQ', 'Invesco QQQ Trust', 'etf', 'QQQ', '#2563EB', true),
  hm('SPY', 'SPDR S&P 500 ETF', 'etf', 'SPY', '#0F766E', true),
  hm('VOO', 'Vanguard S&P 500 ETF', 'etf', 'VOO', '#991B1B', true),
  hm('SOXL', 'Direxion Daily Semis Bull 3X', 'etf', 'SXL', '#7C3AED', true),
  hm('TQQQ', 'ProShares UltraPro QQQ', 'etf', 'TQQ', '#4F46E5', true),
  hm('SMH', 'VanEck Semiconductor ETF', 'etf', 'SMH', '#0EA5E9', true),
  hm('XLK', 'Technology Select Sector SPDR', 'etf', 'XLK', '#0284C7', true),
  hm('GLD', 'SPDR Gold Shares', 'etf', 'GLD', '#D97706', true),
  hm('TLT', 'iShares 20+ Year Treasury ETF', 'etf', 'TLT', '#475569', true),
  hm('IBIT', 'iShares Bitcoin Trust ETF', 'etf', 'IBT', '#EA580C', true),

  // 3. Tech & Semis (22)
  hm('ASML', 'ASML Holding', 'tech', 'AS', '#1D4ED8'),
  hm('MU', 'Micron Technology', 'tech', 'MU', '#0369A1'),
  hm('INTC', 'Intel Corp.', 'tech', 'IN', '#0071C5'),
  hm('QCOM', 'Qualcomm Inc.', 'tech', 'QC', '#3253DC'),
  hm('TXN', 'Texas Instruments', 'tech', 'TX', '#B91C1C'),
  hm('AMAT', 'Applied Materials', 'tech', 'AM', '#0284C7'),
  hm('LRCX', 'Lam Research Corp.', 'tech', 'LR', '#0D9488'),
  hm('KLAC', 'KLA Corp.', 'tech', 'KL', '#2563EB'),
  hm('ARM', 'Arm Holdings', 'tech', 'ARM', '#0891B2'),
  hm('MRVL', 'Marvell Technology', 'tech', 'MV', '#9F1239'),
  hm('SMCI', 'Super Micro Computer', 'tech', 'SM', '#15803D'),
  hm('DELL', 'Dell Technologies', 'tech', 'DL', '#0369A1'),
  hm('CRM', 'Salesforce Inc.', 'tech', 'CR', '#00A1E0'),
  hm('ADBE', 'Adobe Inc.', 'tech', 'AD', '#DC2626'),
  hm('NOW', 'ServiceNow Inc.', 'tech', 'NW', '#16A34A'),
  hm('PANW', 'Palo Alto Networks', 'tech', 'PA', '#EA580C'),
  hm('CRWD', 'CrowdStrike Holdings', 'tech', 'CW', '#E11D48'),
  hm('SNOW', 'Snowflake Inc.', 'tech', 'SN', '#0EA5E9'),
  hm('DDOG', 'Datadog Inc.', 'tech', 'DD', '#7C3AED'),
  hm('NET', 'Cloudflare Inc.', 'tech', 'CF', '#F97316'),
  hm('ANET', 'Arista Networks', 'tech', 'AN', '#1D4ED8'),
  hm('APP', 'AppLovin Corp.', 'tech', 'AP', '#2563EB'),

  // 4. Communications (6)
  hm('TMUS', 'T-Mobile US Inc.', 'comms', 'TM', '#DB2777'),
  hm('VZ', 'Verizon Communications', 'comms', 'VZ', '#DC2626'),
  hm('T', 'AT&T Inc.', 'comms', 'AT', '#0284C7'),
  hm('DIS', 'Walt Disney Co.', 'comms', 'DS', '#1D4ED8'),
  hm('SPOT', 'Spotify Technology', 'comms', 'SP', '#16A34A'),
  hm('RBLX', 'Roblox Corp.', 'comms', 'RB', '#334155'),

  // 5. Consumer (10)
  hm('WMT', 'Walmart Inc.', 'consumer', 'WM', '#0284C7'),
  hm('HD', 'Home Depot Inc.', 'consumer', 'HD', '#EA580C'),
  hm('MCD', "McDonald's Corp.", 'consumer', 'MC', '#D97706'),
  hm('KO', 'Coca-Cola Co.', 'consumer', 'KO', '#DC2626'),
  hm('PEP', 'PepsiCo Inc.', 'consumer', 'PP', '#1D4ED8'),
  hm('PG', 'Procter & Gamble', 'consumer', 'PG', '#2563EB'),
  hm('NKE', 'Nike Inc.', 'consumer', 'NK', '#1E293B'),
  hm('SBUX', 'Starbucks Corp.', 'consumer', 'SB', '#15803D'),
  hm('UBER', 'Uber Technologies', 'consumer', 'UB', '#0F172A'),
  hm('ABNB', 'Airbnb Inc.', 'consumer', 'AB', '#E11D48'),

  // 6. Financials (7)
  hm('JPM', 'JPMorgan Chase', 'finance', 'JP', '#1E3A8A'),
  hm('V', 'Visa Inc.', 'finance', 'VI', '#1D4ED8'),
  hm('MA', 'Mastercard Inc.', 'finance', 'MA', '#EA580C'),
  hm('GS', 'Goldman Sachs Group', 'finance', 'GS', '#0369A1'),
  hm('MS', 'Morgan Stanley', 'finance', 'MS', '#0F172A'),
  hm('BLK', 'BlackRock Inc.', 'finance', 'BL', '#334155'),
  hm('COIN', 'Coinbase Global', 'finance', 'CB', '#2563EB'),

  // 7. Healthcare (6)
  hm('LLY', 'Eli Lilly', 'healthcare', 'LL', '#DC2626'),
  hm('UNH', 'UnitedHealth Group', 'healthcare', 'UN', '#1D4ED8'),
  hm('JNJ', 'Johnson & Johnson', 'healthcare', 'JJ', '#B91C1C'),
  hm('ABBV', 'AbbVie Inc.', 'healthcare', 'AB', '#1E3A8A'),
  hm('NVO', 'Novo Nordisk ADR', 'healthcare', 'NV', '#0369A1'),
  hm('ISRG', 'Intuitive Surgical', 'healthcare', 'IS', '#0F766E'),

  // 8. Industrials & Energy (8)
  hm('GE', 'GE Aerospace', 'industrial_energy', 'GE', '#1D4ED8'),
  hm('CAT', 'Caterpillar Inc.', 'industrial_energy', 'CA', '#CA8A04'),
  hm('RTX', 'RTX Corp.', 'industrial_energy', 'RT', '#334155'),
  hm('LMT', 'Lockheed Martin', 'industrial_energy', 'LM', '#0369A1'),
  hm('XOM', 'Exxon Mobil Corp.', 'industrial_energy', 'XM', '#DC2626'),
  hm('CVX', 'Chevron Corp.', 'industrial_energy', 'CV', '#0284C7'),
  hm('VST', 'Vistra Corp.', 'industrial_energy', 'VS', '#7C3AED'),
  hm('CEG', 'Constellation Energy', 'industrial_energy', 'CE', '#0D9488'),

  // 9. China ADRs (10)
  hm('BABA', 'Alibaba Group ADR', 'china_adr', 'BA', '#EA580C'),
  hm('PDD', 'PDD Holdings', 'china_adr', 'PD', '#DC2626'),
  hm('JD', 'JD.com ADR', 'china_adr', 'JD', '#B91C1C'),
  hm('BIDU', 'Baidu Inc. ADR', 'china_adr', 'BD', '#2563EB'),
  hm('NIO', 'NIO Inc. ADR', 'china_adr', 'NI', '#0284C7'),
  hm('XPEV', 'XPeng Inc. ADR', 'china_adr', 'XP', '#0F766E'),
  hm('LI', 'Li Auto Inc. ADR', 'china_adr', 'LI', '#15803D'),
  hm('NTES', 'NetEase Inc. ADR', 'china_adr', 'NT', '#DC2626'),
  hm('TCOM', 'Trip.com Group ADR', 'china_adr', 'TC', '#1D4ED8'),
  hm('BILI', 'Bilibili Inc. ADR', 'china_adr', 'BL', '#EC4899')
] as const

export const US_HEATMAP_BY_SYMBOL: ReadonlyMap<string, UsHeatmapCatalogItem> = new Map(
  US_HEATMAP_CATALOG.map((item) => [item.symbol, item])
)

// ============================================================================
// G4: 10 Hot US Concept Themes & Pure Monthly Returns Matrix
// ============================================================================

export type UsConceptThemeId =
  | 'ai_compute'
  | 'semiconductors'
  | 'optical_network'
  | 'cloud_saas'
  | 'nuclear_power'
  | 'robotics_ev'
  | 'biotech_glp1'
  | 'cybersecurity'
  | 'fintech_crypto'
  | 'space_defense'

export interface UsConceptThemeSpec {
  readonly id: UsConceptThemeId
  readonly nameZh: string
  readonly nameEn: string
  readonly descriptionZh: string
  readonly descriptionEn: string
  readonly accentColor: string
  readonly symbols: readonly string[]
}

export const US_HOT_CONCEPT_THEMES: readonly UsConceptThemeSpec[] = [
  {
    id: 'ai_compute',
    nameZh: 'AI 算力集群',
    nameEn: 'AI Compute & Servers',
    descriptionZh: 'GPU 算力芯片、定制加速芯片与液冷服务器龙头',
    descriptionEn: 'GPU accelerators, custom silicon, and AI server infrastructure leaders',
    accentColor: '#76B900',
    symbols: ['NVDA', 'AVGO', 'AMD', 'SMCI', 'DELL', 'ARM']
  },
  {
    id: 'semiconductors',
    nameZh: '半导体设备与存储',
    nameEn: 'Semiconductors & Memory',
    descriptionZh: '晶圆代工、光刻设备、晶圆制造与高带宽存储链',
    descriptionEn: 'Foundry, lithography equipment, wafer fabrication, and HBM memory leaders',
    accentColor: '#0284C7',
    symbols: ['TSM', 'ASML', 'MU', 'AMAT', 'LRCX', 'KLAC']
  },
  {
    id: 'optical_network',
    nameZh: '光模块与高速网络',
    nameEn: 'Optical & High-Speed Networking',
    descriptionZh: '数据中心交换机、高速互联与光通信核心标的',
    descriptionEn: 'Data center switching, high-speed interconnects, and optical networking',
    accentColor: '#4F46E5',
    symbols: ['ANET', 'AVGO', 'MRVL', 'COHR', 'LITE', 'FN']
  },
  {
    id: 'cloud_saas',
    nameZh: '云基础设施与企业软件',
    nameEn: 'Cloud & Enterprise SaaS',
    descriptionZh: '超大规模云厂商、数据平台与企业级软件核心资产',
    descriptionEn: 'Hyperscale cloud platforms, data warehouses, and enterprise workflow software',
    accentColor: '#2563EB',
    symbols: ['MSFT', 'AMZN', 'GOOGL', 'ORCL', 'CRM', 'NOW', 'SNOW', 'DDOG']
  },
  {
    id: 'nuclear_power',
    nameZh: '核电与数据中心电力',
    nameEn: 'Nuclear & Grid Power',
    descriptionZh: '数据中心基荷核电、独立发电商与电网设备核心标的',
    descriptionEn: 'Baseload nuclear power, independent utilities, and data center grid supply',
    accentColor: '#0D9488',
    symbols: ['CEG', 'VST', 'GEV', 'CCJ', 'OKLO', 'SMR']
  },
  {
    id: 'robotics_ev',
    nameZh: '自动驾驶与智能出行',
    nameEn: 'Autonomy, Robotics & EV',
    descriptionZh: '人形机器人、自动驾驶平台、手术机器人与智能电动出行',
    descriptionEn: 'Autonomous driving, humanoid robotics, surgical robotics, and electric mobility',
    accentColor: '#DC2626',
    symbols: ['TSLA', 'ISRG', 'UBER', 'NIO', 'XPEV', 'LI']
  },
  {
    id: 'biotech_glp1',
    nameZh: '减重代谢与创新医药',
    nameEn: 'Biotech & GLP-1 Therapies',
    descriptionZh: 'GLP-1 代谢龙头、精准医疗与大型制药防御资产',
    descriptionEn: 'Metabolic GLP-1 leaders, biopharma innovation, and defensive healthcare',
    accentColor: '#E11D48',
    symbols: ['LLY', 'NVO', 'ABBV', 'UNH', 'JNJ', 'ISRG']
  },
  {
    id: 'cybersecurity',
    nameZh: '网络安全与零信任',
    nameEn: 'Cybersecurity & Zero Trust',
    descriptionZh: '终端安全、云原生防护与边缘零信任安全平台',
    descriptionEn: 'Endpoint protection, cloud-native security, and edge zero-trust platforms',
    accentColor: '#EA580C',
    symbols: ['PANW', 'CRWD', 'NET', 'ZS', 'FTNT', 'OKTA']
  },
  {
    id: 'fintech_crypto',
    nameZh: '数字资产与金融科技',
    nameEn: 'Fintech & Digital Assets',
    descriptionZh: '比特币现货 ETF、合规交易所与全球支付网络',
    descriptionEn: 'Spot Bitcoin ETFs, regulated exchanges, and global payment rails',
    accentColor: '#D97706',
    symbols: ['IBIT', 'COIN', 'V', 'MA', 'BLK', 'JPM']
  },
  {
    id: 'space_defense',
    nameZh: '商业航天与防务科技',
    nameEn: 'Space & Defense Tech',
    descriptionZh: '防务数据分析、航天发射服务与航空发动机龙头',
    descriptionEn: 'Defense analytics, orbital launch providers, and aerospace leaders',
    accentColor: '#334155',
    symbols: ['PLTR', 'GE', 'LMT', 'RTX', 'RKLB', 'ASTS']
  }
] as const

const EXTRA_CONCEPT_US_NAMES: Readonly<Record<string, string>> = {
  COHR: 'Coherent Corp.',
  LITE: 'Lumentum Holdings',
  FN: 'Fabrinet',
  GEV: 'GE Vernova Inc.',
  CCJ: 'Cameco Corp.',
  OKLO: 'Oklo Inc.',
  SMR: 'NuScale Power Corp.',
  ZS: 'Zscaler Inc.',
  FTNT: 'Fortinet Inc.',
  OKTA: 'Okta Inc.',
  RKLB: 'Rocket Lab USA',
  ASTS: 'AST SpaceMobile'
}

export interface ConceptQuoteSnapshot {
  symbol?: string
  name?: string
  price?: number | null
  changeBps?: number | null
  changePct?: number | null
}

export interface ConceptConstituentPerformance {
  symbol: string
  name: string
  price: number | null
  changeBps: number | null
  changePct: number | null
}

export interface ConceptThemePerformanceItem {
  id: UsConceptThemeId
  nameZh: string
  nameEn: string
  descriptionZh: string
  descriptionEn: string
  accentColor: string
  avgChangeBps: number | null
  avgChangePct: number | null
  coveredCount: number
  totalCount: number
  advancingCount: number
  decliningCount: number
  leaderSymbol: string | null
  leaderChangeBps: number | null
  constituents: ConceptConstituentPerformance[]
}

function resolveConceptStockEnglishName(symbol: string, rawName?: string): string {
  const upper = symbol.trim().toUpperCase()
  const hmHit = US_HEATMAP_BY_SYMBOL.get(upper)
  if (hmHit) return hmHit.name
  const extra = EXTRA_CONCEPT_US_NAMES[upper]
  if (extra) return extra
  return resolveCanonicalDisplayName({
    symbol: upper,
    market: 'US',
    rawName,
    locale: 'en'
  })
}

export function computeConceptThemePerformance(
  themes: readonly UsConceptThemeSpec[],
  quotesBySymbol:
    | Readonly<Record<string, ConceptQuoteSnapshot>>
    | ReadonlyMap<string, ConceptQuoteSnapshot>
): ConceptThemePerformanceItem[] {
  const getQuote = (sym: string): ConceptQuoteSnapshot | undefined => {
    const upper = sym.trim().toUpperCase()
    if (quotesBySymbol instanceof Map) {
      return quotesBySymbol.get(upper) ?? quotesBySymbol.get(sym)
    }
    const rec = quotesBySymbol as Readonly<Record<string, ConceptQuoteSnapshot>>
    return rec[upper] ?? rec[sym]
  }

  const results: ConceptThemePerformanceItem[] = themes.map((theme) => {
    let sumBps = 0
    let coveredCount = 0
    let advancingCount = 0
    let decliningCount = 0
    let leaderSymbol: string | null = null
    let leaderChangeBps: number | null = null

    const constituents: ConceptConstituentPerformance[] = theme.symbols.map((sym) => {
      const upper = sym.trim().toUpperCase()
      const q = getQuote(upper)
      let changeBps: number | null = null
      if (q && typeof q.changeBps === 'number' && Number.isFinite(q.changeBps)) {
        changeBps = Math.round(q.changeBps)
      } else if (q && typeof q.changePct === 'number' && Number.isFinite(q.changePct)) {
        changeBps = Math.round(q.changePct * 100)
      }

      if (changeBps !== null) {
        sumBps += changeBps
        coveredCount += 1
        if (changeBps > 0) advancingCount += 1
        else if (changeBps < 0) decliningCount += 1
        if (leaderChangeBps === null || changeBps > leaderChangeBps) {
          leaderChangeBps = changeBps
          leaderSymbol = upper
        }
      }

      return {
        symbol: upper,
        name: resolveConceptStockEnglishName(upper, q?.name),
        price: q && typeof q.price === 'number' && Number.isFinite(q.price) ? q.price : null,
        changeBps,
        changePct: changeBps !== null ? Math.round(changeBps) / 100 : null
      }
    })

    const avgChangeBps = coveredCount > 0 ? Math.round(sumBps / coveredCount) : null
    return {
      id: theme.id,
      nameZh: theme.nameZh,
      nameEn: theme.nameEn,
      descriptionZh: theme.descriptionZh,
      descriptionEn: theme.descriptionEn,
      accentColor: theme.accentColor,
      avgChangeBps,
      avgChangePct: avgChangeBps !== null ? avgChangeBps / 100 : null,
      coveredCount,
      totalCount: theme.symbols.length,
      advancingCount,
      decliningCount,
      leaderSymbol,
      leaderChangeBps,
      constituents
    }
  })

  return results.sort((a, b) => {
    const aVal = a.avgChangeBps ?? Number.NEGATIVE_INFINITY
    const bVal = b.avgChangeBps ?? Number.NEGATIVE_INFINITY
    if (bVal !== aVal) return bVal - aVal
    return a.id.localeCompare(b.id)
  })
}

// ----------------------------------------------------------------------------
// G4: Pure Deterministic Monthly Returns Matrix (Year x 1-12M + Annual)
// ----------------------------------------------------------------------------

export type MonthlyMatrixBenchmarkSymbol = '^NDX' | '^XNDX' | '^GSPC'

export interface MonthlyMatrixBenchmarkSpec {
  readonly symbol: MonthlyMatrixBenchmarkSymbol
  readonly shortCode: 'NDX' | 'XNDX' | 'SPX'
  readonly nameZh: string
  readonly nameEn: string
  readonly isTotalReturn: boolean
}

export const MONTHLY_MATRIX_BENCHMARK_SPECS: readonly MonthlyMatrixBenchmarkSpec[] = [
  {
    symbol: '^NDX',
    shortCode: 'NDX',
    nameZh: '纳斯达克100（价格指数）',
    nameEn: 'Nasdaq-100 (Price Index)',
    isTotalReturn: false
  },
  {
    symbol: '^XNDX',
    shortCode: 'XNDX',
    nameZh: '纳斯达克100（全收益含分红）',
    nameEn: 'Nasdaq-100 Total Return (XNDX)',
    isTotalReturn: true
  },
  {
    symbol: '^GSPC',
    shortCode: 'SPX',
    nameZh: '标普500（价格指数）',
    nameEn: 'S&P 500 (Price Index)',
    isTotalReturn: false
  }
] as const

export interface MonthlyReturnBarInput {
  /** ISO date YYYY-MM-DD or YYYY-MM */
  barDate: string
  /** Close price as floating-point number (optional if closeScaled supplied). */
  close?: number
  /** Close price scaled by PRICE_SCALE (1e6) (optional if close supplied). */
  closeScaled?: number
}

export interface ComputeMonthlyReturnsMatrixOptions {
  /** Optional reference date (`YYYY-MM-DD`) used to mark an in-progress calendar month / YTD year. */
  asOfDate?: string
  /** Optional explicit `YYYY-MM` currently in progress (defaults to `asOfDate.slice(0, 7)` when supplied). */
  currentYearMonth?: string
}

export interface MonthlyReturnsYearRow {
  year: number
  /** 12 elements for Jan (index 0) through Dec (index 11), in basis points (null when unavailable). */
  months: Array<number | null>
  /** Compounded return in basis points across all valid consecutive monthly bars in this year (YTD if in-progress). */
  annualReturnBps: number | null
  /** True when this year is incomplete / YTD in progress (either fewer than 12 months or matches `currentYearMonth`). */
  isYtdInProgress: boolean
  /** Number of completed (non-null, non-in-progress) months in this year. */
  completedMonthsCount: number
  bestMonthIdx: number | null
  bestMonthBps: number | null
  worstMonthIdx: number | null
  worstMonthBps: number | null
}

export interface MonthlyReturnsExtremeYear {
  year: number
  returnBps: number
  isYtdInProgress: boolean
}

export interface MonthlyReturnsMatrixResult {
  years: MonthlyReturnsYearRow[]
  /** 12 elements (Jan..Dec): arithmetic mean return in bps across completed calendar months. */
  avgByMonthBps: Array<number | null>
  /** 12 elements (Jan..Dec): median return in bps across completed calendar months. */
  medianByMonthBps: Array<number | null>
  /** 12 elements (Jan..Dec): best historical monthly return in bps across completed calendar months. */
  bestByMonthBps: Array<number | null>
  /** 12 elements (Jan..Dec): worst historical monthly return in bps across completed calendar months. */
  worstByMonthBps: Array<number | null>
  /** 12 elements (Jan..Dec): percentage (0..100, 1 decimal) of years with strictly positive return (> 0 bps). */
  winRateByMonthPct: Array<number | null>
  /** Best & worst completed full calendar years (falls back to all years only if zero completed years exist). */
  bestYear: MonthlyReturnsExtremeYear | null
  worstYear: MonthlyReturnsExtremeYear | null
  /** Median annual return in bps across completed full calendar years (`null` when 0 completed years). */
  medianAnnualReturnBps: number | null
  completedYearsCount: number
  inProgressYearMonth: string | null
  dataQuality: DataQualityLevel
  totalMonthsWithData: number
}

function extractMonthlyBarClose(bar: MonthlyReturnBarInput): number | null {
  if (typeof bar.closeScaled === 'number' && Number.isFinite(bar.closeScaled) && bar.closeScaled > 0) {
    return bar.closeScaled / 1_000_000
  }
  if (typeof bar.close === 'number' && Number.isFinite(bar.close) && bar.close > 0) {
    return bar.close
  }
  return null
}

function computeMedianBps(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

/**
 * Pure deterministic monthly returns calculator.
 * Deduplicates bars to one close per YYYY-MM (latest barDate wins), strictly preserves blank gaps
 * across non-consecutive months, separates in-progress current month/YTD from completed years,
 * and computes 12-month avg / median / best / worst / win-rate + completed-year stats.
 */
export function computeMonthlyReturnsMatrix(
  monthlyBars: readonly MonthlyReturnBarInput[],
  options: ComputeMonthlyReturnsMatrixOptions = {}
): MonthlyReturnsMatrixResult {
  const byYearMonth = new Map<string, { year: number; month: number; barDate: string; close: number }>()

  for (const raw of monthlyBars) {
    if (!raw || typeof raw.barDate !== 'string') continue
    const match = /^(\d{4})-(\d{2})/.exec(raw.barDate.trim())
    if (!match) continue
    const year = Number.parseInt(match[1], 10)
    const month = Number.parseInt(match[2], 10)
    if (month < 1 || month > 12) continue
    const close = extractMonthlyBarClose(raw)
    if (close === null) continue
    const ymKey = `${match[1]}-${match[2]}`
    const prev = byYearMonth.get(ymKey)
    if (!prev || raw.barDate >= prev.barDate) {
      byYearMonth.set(ymKey, { year, month, barDate: raw.barDate, close })
    }
  }

  const ordered = Array.from(byYearMonth.values()).sort((a, b) =>
    a.year !== b.year ? a.year - b.year : a.month - b.month
  )

  const rawCurrentYm =
    options.currentYearMonth?.trim().slice(0, 7) ||
    (options.asOfDate && /^\d{4}-\d{2}/.test(options.asOfDate.trim())
      ? options.asOfDate.trim().slice(0, 7)
      : null)
  const inProgressYearMonth =
    rawCurrentYm && /^\d{4}-\d{2}$/.test(rawCurrentYm) ? rawCurrentYm : null
  const inProgressYear = inProgressYearMonth
    ? Number.parseInt(inProgressYearMonth.slice(0, 4), 10)
    : null

  const yearMap = new Map<
    number,
    { months: Array<number | null>; factors: number[]; completedMonthsCount: number; hasInProgressMonth: boolean }
  >()
  const monthValues: number[][] = Array.from({ length: 12 }, () => [])
  const monthWins = new Array<number>(12).fill(0)
  let totalMonthsWithData = 0

  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1]
    const curr = ordered[i]
    // Strictly enforce consecutive calendar month (preserve blank gaps, never bridge missing months!)
    const expectedPrevYear = curr.month === 1 ? curr.year - 1 : curr.year
    const expectedPrevMonth = curr.month === 1 ? 12 : curr.month - 1
    if (prev.year !== expectedPrevYear || prev.month !== expectedPrevMonth) continue
    if (prev.close <= 0) continue

    const ratio = curr.close / prev.close
    const returnBps = Math.round((ratio - 1) * BPS_SCALE)
    const monthIdx = curr.month - 1
    const currYm = `${String(curr.year).padStart(4, '0')}-${String(curr.month).padStart(2, '0')}`
    const isCurrentMonthInProgress = inProgressYearMonth !== null && currYm === inProgressYearMonth

    let row = yearMap.get(curr.year)
    if (!row) {
      row = {
        months: new Array<number | null>(12).fill(null),
        factors: [],
        completedMonthsCount: 0,
        hasInProgressMonth: false
      }
      yearMap.set(curr.year, row)
    }
    row.months[monthIdx] = returnBps
    row.factors.push(ratio)
    if (isCurrentMonthInProgress) {
      row.hasInProgressMonth = true
    } else {
      row.completedMonthsCount += 1
      // Historical seasonal stats exclude the unfinished in-progress month when `asOfDate`/`currentYearMonth` is provided
      monthValues[monthIdx].push(returnBps)
      if (returnBps > 0) monthWins[monthIdx] += 1
    }
    totalMonthsWithData += 1
  }

  const years: MonthlyReturnsYearRow[] = Array.from(yearMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([year, data]) => {
      let annualReturnBps: number | null = null
      if (data.factors.length > 0) {
        let compound = 1
        for (const f of data.factors) compound *= f
        annualReturnBps = Math.round((compound - 1) * BPS_SCALE)
      }
      let bestMonthIdx: number | null = null
      let bestMonthBps: number | null = null
      let worstMonthIdx: number | null = null
      let worstMonthBps: number | null = null
      for (let m = 0; m < 12; m += 1) {
        const val = data.months[m]
        if (val === null) continue
        if (bestMonthBps === null || val > bestMonthBps) {
          bestMonthBps = val
          bestMonthIdx = m
        }
        if (worstMonthBps === null || val < worstMonthBps) {
          worstMonthBps = val
          worstMonthIdx = m
        }
      }
      const isYtdInProgress =
        data.hasInProgressMonth ||
        (inProgressYear !== null && year === inProgressYear && data.completedMonthsCount < 12)
      return {
        year,
        months: data.months,
        annualReturnBps,
        isYtdInProgress,
        completedMonthsCount: data.completedMonthsCount,
        bestMonthIdx,
        bestMonthBps,
        worstMonthIdx,
        worstMonthBps
      }
    })

  const avgByMonthBps: Array<number | null> = monthValues.map((vals) =>
    vals.length > 0 ? Math.round(vals.reduce((acc, v) => acc + v, 0) / vals.length) : null
  )
  const medianByMonthBps: Array<number | null> = monthValues.map((vals) => computeMedianBps(vals))
  const bestByMonthBps: Array<number | null> = monthValues.map((vals) =>
    vals.length > 0 ? Math.max(...vals) : null
  )
  const worstByMonthBps: Array<number | null> = monthValues.map((vals) =>
    vals.length > 0 ? Math.min(...vals) : null
  )
  const winRateByMonthPct: Array<number | null> = monthValues.map((vals, idx) =>
    vals.length > 0 ? Math.round((monthWins[idx] / vals.length) * 1000) / 10 : null
  )

  const completedYearRows = years.filter(
    (y) => !y.isYtdInProgress && y.completedMonthsCount === 12 && y.annualReturnBps !== null
  )
  const statsPool =
    completedYearRows.length > 0
      ? completedYearRows
      : years.filter((y) => !y.isYtdInProgress && y.annualReturnBps !== null)

  let bestYear: MonthlyReturnsExtremeYear | null = null
  let worstYear: MonthlyReturnsExtremeYear | null = null
  for (const row of statsPool) {
    const ret = row.annualReturnBps!
    if (bestYear === null || ret > bestYear.returnBps) {
      bestYear = { year: row.year, returnBps: ret, isYtdInProgress: row.isYtdInProgress }
    }
    if (worstYear === null || ret < worstYear.returnBps) {
      worstYear = { year: row.year, returnBps: ret, isYtdInProgress: row.isYtdInProgress }
    }
  }

  const medianAnnualReturnBps = computeMedianBps(
    completedYearRows.map((y) => y.annualReturnBps!)
  )

  return {
    years,
    avgByMonthBps,
    medianByMonthBps,
    bestByMonthBps,
    worstByMonthBps,
    winRateByMonthPct,
    bestYear,
    worstYear,
    medianAnnualReturnBps,
    completedYearsCount: completedYearRows.length,
    inProgressYearMonth,
    dataQuality: totalMonthsWithData > 0 ? 'CONFIRMED' : 'UNAVAILABLE',
    totalMonthsWithData
  }
}

// ============================================================================
// G5: Market Fear & Greed Sentiment Index (0-100) + Deterministic Fallback
// ============================================================================

export type FearGreedZone = 'extreme_fear' | 'fear' | 'neutral' | 'greed' | 'extreme_greed'

export const FEAR_GREED_ZONE_META: Readonly<
  Record<FearGreedZone, { zh: string; en: string; min: number; max: number; color: string }>
> = {
  extreme_fear: { zh: '极度恐惧', en: 'Extreme Fear', min: 0, max: 24, color: '#DC2626' },
  fear: { zh: '恐惧', en: 'Fear', min: 25, max: 44, color: '#EA580C' },
  neutral: { zh: '中性', en: 'Neutral', min: 45, max: 55, color: '#64748B' },
  greed: { zh: '贪婪', en: 'Greed', min: 56, max: 74, color: '#16A34A' },
  extreme_greed: { zh: '极度贪婪', en: 'Extreme Greed', min: 75, max: 100, color: '#059669' }
}

export function classifyFearGreedZone(score: number): FearGreedZone {
  const clamped = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 50
  if (clamped <= 24) return 'extreme_fear'
  if (clamped <= 44) return 'fear'
  if (clamped <= 55) return 'neutral'
  if (clamped <= 74) return 'greed'
  return 'extreme_greed'
}

export interface FearGreedFactorItem {
  id: string
  nameZh: string
  nameEn: string
  score: number
  zone: FearGreedZone
  signalValueLabel: string
}

export interface FearGreedSnapshot {
  /** Numeric score 0-100 when available; -1 sentinel when `dataQuality === 'UNAVAILABLE'` (NEVER fake 50!). */
  score: number
  /** Nullable authoritative score (`null` whenever `dataQuality === 'UNAVAILABLE'`). */
  validScore?: number | null
  zone: FearGreedZone
  labelZh: string
  labelEn: string
  previousClose: number | null
  oneWeekAgo: number | null
  oneMonthAgo: number | null
  oneYearAgo: number | null
  factors: FearGreedFactorItem[]
  source: 'cnn_fear_greed' | 'market_data_fallback' | 'unavailable'
  isFallback: boolean
  isAvailable?: boolean
  dataQuality?: DataQualityLevel
  unavailableReasonZh?: string | null
  unavailableReasonEn?: string | null
  asOfIso: string
}

export interface FallbackFearGreedInput {
  vixLevel?: number | null
  spyPriceVsMa125Pct?: number | null
  qqqPriceVsMa125Pct?: number | null
  stock52wHighRatioPct?: number | null
  safeHavenSpreadPct?: number | null
  previousClose?: number | null
  oneWeekAgo?: number | null
  oneMonthAgo?: number | null
  oneYearAgo?: number | null
  asOfIso?: string
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 50
  return Math.max(0, Math.min(100, Math.round(value)))
}

/**
 * Computes a deterministic 0-100 Fear & Greed sentiment score from public market indicators
 * (VIX, SPY/QQQ vs 125D MA, 52-week high breadth, equity-vs-bond safe-haven spread) when
 * external sentiment APIs are unreachable or rate-limited.
 */
export function computeFallbackFearGreedFromMarketData(
  input: FallbackFearGreedInput
): FearGreedSnapshot {
  const factors: FearGreedFactorItem[] = []

  if (typeof input.vixLevel === 'number' && Number.isFinite(input.vixLevel) && input.vixLevel > 0) {
    // VIX 10 -> 100, VIX 20 -> ~68, VIX 30 -> ~37, VIX 42+ -> 0
    const score = clampScore(100 - ((input.vixLevel - 10) / 30) * 95)
    factors.push({
      id: 'market_volatility_vix',
      nameZh: '市场波动率 (VIX)',
      nameEn: 'Market Volatility (VIX)',
      score,
      zone: classifyFearGreedZone(score),
      signalValueLabel: `VIX ${input.vixLevel.toFixed(2)}`
    })
  }

  if (typeof input.spyPriceVsMa125Pct === 'number' && Number.isFinite(input.spyPriceVsMa125Pct)) {
    const score = clampScore(50 + input.spyPriceVsMa125Pct * 3.5)
    const sign = input.spyPriceVsMa125Pct >= 0 ? '+' : ''
    factors.push({
      id: 'spy_momentum_ma125',
      nameZh: '标普500 125日均线动量',
      nameEn: 'S&P 500 Momentum (vs 125D MA)',
      score,
      zone: classifyFearGreedZone(score),
      signalValueLabel: `${sign}${input.spyPriceVsMa125Pct.toFixed(2)}%`
    })
  }

  if (typeof input.qqqPriceVsMa125Pct === 'number' && Number.isFinite(input.qqqPriceVsMa125Pct)) {
    const score = clampScore(50 + input.qqqPriceVsMa125Pct * 2.8)
    const sign = input.qqqPriceVsMa125Pct >= 0 ? '+' : ''
    factors.push({
      id: 'qqq_momentum_ma125',
      nameZh: '纳指100 125日均线动量',
      nameEn: 'Nasdaq-100 Momentum (vs 125D MA)',
      score,
      zone: classifyFearGreedZone(score),
      signalValueLabel: `${sign}${input.qqqPriceVsMa125Pct.toFixed(2)}%`
    })
  }

  if (typeof input.stock52wHighRatioPct === 'number' && Number.isFinite(input.stock52wHighRatioPct)) {
    const score = clampScore(input.stock52wHighRatioPct)
    factors.push({
      id: 'stock_price_strength_52w',
      nameZh: '52周新高广度比例',
      nameEn: '52-Week High Breadth',
      score,
      zone: classifyFearGreedZone(score),
      signalValueLabel: `${input.stock52wHighRatioPct.toFixed(1)}%`
    })
  }

  if (typeof input.safeHavenSpreadPct === 'number' && Number.isFinite(input.safeHavenSpreadPct)) {
    const score = clampScore(50 + input.safeHavenSpreadPct * 5)
    const sign = input.safeHavenSpreadPct >= 0 ? '+' : ''
    factors.push({
      id: 'safe_haven_demand',
      nameZh: '股债避险偏好差值',
      nameEn: 'Safe-Haven Equity vs Bond Spread',
      score,
      zone: classifyFearGreedZone(score),
      signalValueLabel: `${sign}${input.safeHavenSpreadPct.toFixed(2)}%`
    })
  }

  const asOfIso = input.asOfIso ?? new Date().toISOString()

  // Strict truthfulness guard: when 0 valid market factors exist, NEVER fabricate a fake 50 score!
  if (factors.length === 0) {
    return {
      score: -1,
      validScore: null,
      zone: 'neutral',
      labelZh: '暂不可用',
      labelEn: 'Unavailable',
      previousClose: null,
      oneWeekAgo: null,
      oneMonthAgo: null,
      oneYearAgo: null,
      factors: [],
      source: 'unavailable',
      isFallback: true,
      isAvailable: false,
      dataQuality: 'UNAVAILABLE',
      unavailableReasonZh: '缺少实时波动率与市场动量因子，暂无法计算情绪指数，请稍后重试。',
      unavailableReasonEn: 'Insufficient live volatility and momentum factors to compute sentiment index; retry later.',
      asOfIso
    }
  }

  const score = clampScore(factors.reduce((acc, f) => acc + f.score, 0) / factors.length)
  const zone = classifyFearGreedZone(score)
  const meta = FEAR_GREED_ZONE_META[zone]

  const normHist = (val: number | null | undefined): number | null =>
    typeof val === 'number' && Number.isFinite(val) ? clampScore(val) : null

  return {
    score,
    validScore: score,
    zone,
    labelZh: meta.zh,
    labelEn: meta.en,
    previousClose: normHist(input.previousClose),
    oneWeekAgo: normHist(input.oneWeekAgo),
    oneMonthAgo: normHist(input.oneMonthAgo),
    oneYearAgo: normHist(input.oneYearAgo),
    factors,
    source: 'market_data_fallback',
    isFallback: true,
    isAvailable: true,
    dataQuality: factors.length >= 4 ? 'REALTIME_ESTIMATE' : 'PARTIAL',
    unavailableReasonZh: null,
    unavailableReasonEn: null,
    asOfIso
  }
}

// ============================================================================
// G6: Unified 13F Institutions, US Congress & Corporate Insider (Form 4)
//     Disclosure Models, Baseline Public Filings & Portfolio Relevance Matcher
// ============================================================================

export type Institutional13FAction = 'new' | 'increased' | 'decreased' | 'unchanged' | 'exited'

export interface Institutional13FPosition {
  symbol: string
  companyName: string
  weightBps: number
  qoqWeightDeltaBps: number
  action: Institutional13FAction
  shares?: number
  valueUsd?: number
}

export interface Institutional13FInstitution {
  id: string
  cik: string
  nameZh: string
  nameEn: string
  managerZh: string
  managerEn: string
  reportQuarter: string
  filedDate: string
  totalValueUsdBillions: number
  topPositions: readonly Institutional13FPosition[]
}

export interface CongressTradeDisclosure {
  id: string
  representativeNameZh: string
  representativeNameEn: string
  chamberPartyZh: string
  chamberPartyEn: string
  symbol: string
  companyName: string
  tradeType: 'buy' | 'sell'
  tradeDate: string
  disclosedDate: string
  amountRangeLabel: string
  ownerTag: 'self' | 'spouse' | 'joint'
  isDerivative: boolean
  filingSource: string
}

export interface InsiderForm4Disclosure {
  id: string
  insiderName: string
  roleZh: string
  roleEn: string
  symbol: string
  companyName: string
  tradeType: 'buy' | 'sell'
  tradeDate: string
  shares: number
  valueUsd: number
  filingSource: string
}

export const BASELINE_13F_INSTITUTIONS: readonly Institutional13FInstitution[] = [
  {
    id: 'inst-berkshire',
    cik: '0001067983',
    nameZh: '伯克希尔·哈撒韦',
    nameEn: 'Berkshire Hathaway',
    managerZh: '沃伦·巴菲特',
    managerEn: 'Warren Buffett',
    reportQuarter: '2026Q3',
    filedDate: '2026-11-14',
    totalValueUsdBillions: 286.4,
    topPositions: [
      { symbol: 'AAPL', companyName: 'Apple Inc.', weightBps: 2420, qoqWeightDeltaBps: -115, action: 'decreased' },
      { symbol: 'AXP', companyName: 'American Express', weightBps: 1580, qoqWeightDeltaBps: 42, action: 'unchanged' },
      { symbol: 'BAC', companyName: 'Bank of America', weightBps: 1120, qoqWeightDeltaBps: -88, action: 'decreased' },
      { symbol: 'KO', companyName: 'Coca-Cola Co.', weightBps: 980, qoqWeightDeltaBps: 15, action: 'unchanged' },
      { symbol: 'CVX', companyName: 'Chevron Corp.', weightBps: 640, qoqWeightDeltaBps: -22, action: 'unchanged' },
      { symbol: 'MCO', companyName: "Moody's Corp.", weightBps: 420, qoqWeightDeltaBps: 18, action: 'unchanged' }
    ]
  },
  {
    id: 'inst-temasek',
    cik: '0001021944',
    nameZh: '淡马锡控股',
    nameEn: 'Temasek Holdings',
    managerZh: '淡马锡国际投资团队',
    managerEn: 'Temasek Investment Team',
    reportQuarter: '2026Q3',
    filedDate: '2026-11-14',
    totalValueUsdBillions: 24.8,
    topPositions: [
      { symbol: 'BLK', companyName: 'BlackRock Inc.', weightBps: 1460, qoqWeightDeltaBps: 35, action: 'unchanged' },
      { symbol: 'MSFT', companyName: 'Microsoft Corp.', weightBps: 1080, qoqWeightDeltaBps: 90, action: 'increased' },
      { symbol: 'AAPL', companyName: 'Apple Inc.', weightBps: 890, qoqWeightDeltaBps: 45, action: 'increased' },
      { symbol: 'NVDA', companyName: 'NVIDIA Corp.', weightBps: 820, qoqWeightDeltaBps: 140, action: 'increased' },
      { symbol: 'AMZN', companyName: 'Amazon.com Inc.', weightBps: 650, qoqWeightDeltaBps: 62, action: 'increased' },
      { symbol: 'V', companyName: 'Visa Inc.', weightBps: 590, qoqWeightDeltaBps: -18, action: 'unchanged' }
    ]
  },
  {
    id: 'inst-bridgewater',
    cik: '0001350694',
    nameZh: '桥水基金',
    nameEn: 'Bridgewater Associates',
    managerZh: '桥水宏观研究团队',
    managerEn: 'Bridgewater Research',
    reportQuarter: '2026Q3',
    filedDate: '2026-11-14',
    totalValueUsdBillions: 19.6,
    topPositions: [
      { symbol: 'IVV', companyName: 'iShares Core S&P 500 ETF', weightBps: 680, qoqWeightDeltaBps: 55, action: 'increased' },
      { symbol: 'GOOGL', companyName: 'Alphabet Inc.', weightBps: 540, qoqWeightDeltaBps: 84, action: 'increased' },
      { symbol: 'NVDA', companyName: 'NVIDIA Corp.', weightBps: 490, qoqWeightDeltaBps: 120, action: 'increased' },
      { symbol: 'META', companyName: 'Meta Platforms', weightBps: 410, qoqWeightDeltaBps: 48, action: 'increased' },
      { symbol: 'MSFT', companyName: 'Microsoft Corp.', weightBps: 380, qoqWeightDeltaBps: 32, action: 'increased' },
      { symbol: 'PG', companyName: 'Procter & Gamble', weightBps: 340, qoqWeightDeltaBps: -40, action: 'decreased' }
    ]
  },
  {
    id: 'inst-hillhouse',
    cik: '0001759760',
    nameZh: '高瓴 HHLR Advisors',
    nameEn: 'HHLR Advisors (Hillhouse)',
    managerZh: '张磊 / HHLR 团队',
    managerEn: 'HHLR Investment Team',
    reportQuarter: '2026Q3',
    filedDate: '2026-11-14',
    totalValueUsdBillions: 5.1,
    topPositions: [
      { symbol: 'PDD', companyName: 'PDD Holdings', weightBps: 2150, qoqWeightDeltaBps: 185, action: 'increased' },
      { symbol: 'BABA', companyName: 'Alibaba Group ADR', weightBps: 1640, qoqWeightDeltaBps: 220, action: 'increased' },
      { symbol: 'BGNE', companyName: 'BeiGene Ltd. ADR', weightBps: 1180, qoqWeightDeltaBps: -45, action: 'decreased' },
      { symbol: 'NTES', companyName: 'NetEase Inc. ADR', weightBps: 840, qoqWeightDeltaBps: 110, action: 'new' },
      { symbol: 'TCOM', companyName: 'Trip.com Group ADR', weightBps: 690, qoqWeightDeltaBps: 65, action: 'increased' },
      { symbol: 'JD', companyName: 'JD.com ADR', weightBps: 520, qoqWeightDeltaBps: -30, action: 'decreased' }
    ]
  },
  {
    id: 'inst-himalaya',
    cik: '0001709323',
    nameZh: '喜马拉雅资本',
    nameEn: 'Himalaya Capital',
    managerZh: '李录',
    managerEn: 'Li Lu',
    reportQuarter: '2026Q3',
    filedDate: '2026-11-14',
    totalValueUsdBillions: 2.9,
    topPositions: [
      { symbol: 'BAC', companyName: 'Bank of America', weightBps: 3120, qoqWeightDeltaBps: 20, action: 'unchanged' },
      { symbol: 'GOOGL', companyName: 'Alphabet Inc.', weightBps: 2680, qoqWeightDeltaBps: 65, action: 'increased' },
      { symbol: 'BRK.B', companyName: 'Berkshire Hathaway B', weightBps: 1850, qoqWeightDeltaBps: 10, action: 'unchanged' },
      { symbol: 'EWBC', companyName: 'East West Bancorp', weightBps: 1210, qoqWeightDeltaBps: -15, action: 'unchanged' },
      { symbol: 'AAPL', companyName: 'Apple Inc.', weightBps: 740, qoqWeightDeltaBps: 0, action: 'unchanged' }
    ]
  },
  {
    id: 'inst-greenwoods',
    cik: '0001599822',
    nameZh: '景林资产',
    nameEn: 'Greenwoods Asset Management',
    managerZh: '蒋锦志 / 景林团队',
    managerEn: 'Greenwoods Research',
    reportQuarter: '2026Q3',
    filedDate: '2026-11-14',
    totalValueUsdBillions: 3.6,
    topPositions: [
      { symbol: 'META', companyName: 'Meta Platforms', weightBps: 1890, qoqWeightDeltaBps: 112, action: 'increased' },
      { symbol: 'PDD', companyName: 'PDD Holdings', weightBps: 1620, qoqWeightDeltaBps: 94, action: 'increased' },
      { symbol: 'TSM', companyName: 'Taiwan Semiconductor', weightBps: 1310, qoqWeightDeltaBps: 158, action: 'increased' },
      { symbol: 'MSFT', companyName: 'Microsoft Corp.', weightBps: 1140, qoqWeightDeltaBps: 45, action: 'increased' },
      { symbol: 'NVDA', companyName: 'NVIDIA Corp.', weightBps: 960, qoqWeightDeltaBps: 240, action: 'new' },
      { symbol: 'NTES', companyName: 'NetEase Inc. ADR', weightBps: 780, qoqWeightDeltaBps: -52, action: 'decreased' }
    ]
  }
] as const

export const BASELINE_CONGRESS_DISCLOSURES: readonly CongressTradeDisclosure[] = [
  {
    id: 'cong-01',
    representativeNameZh: '南希·佩洛西',
    representativeNameEn: 'Nancy Pelosi',
    chamberPartyZh: '众议院 · 民主党 (CA)',
    chamberPartyEn: 'House · Democrat (CA)',
    symbol: 'NVDA',
    companyName: 'NVIDIA Corp.',
    tradeType: 'buy',
    tradeDate: '2026-11-20',
    disclosedDate: '2026-12-04',
    amountRangeLabel: '$250,001 - $500,000',
    ownerTag: 'spouse',
    isDerivative: true,
    filingSource: 'US House PTR (STOCK Act)'
  },
  {
    id: 'cong-02',
    representativeNameZh: '南希·佩洛西',
    representativeNameEn: 'Nancy Pelosi',
    chamberPartyZh: '众议院 · 民主党 (CA)',
    chamberPartyEn: 'House · Democrat (CA)',
    symbol: 'AVGO',
    companyName: 'Broadcom Inc.',
    tradeType: 'buy',
    tradeDate: '2026-11-18',
    disclosedDate: '2026-12-03',
    amountRangeLabel: '$1,000,001 - $5,000,000',
    ownerTag: 'spouse',
    isDerivative: true,
    filingSource: 'US House PTR (STOCK Act)'
  },
  {
    id: 'cong-03',
    representativeNameZh: '乔希·戈特海默',
    representativeNameEn: 'Josh Gottheimer',
    chamberPartyZh: '众议院 · 民主党 (NJ)',
    chamberPartyEn: 'House · Democrat (NJ)',
    symbol: 'MSFT',
    companyName: 'Microsoft Corp.',
    tradeType: 'buy',
    tradeDate: '2026-11-24',
    disclosedDate: '2026-12-08',
    amountRangeLabel: '$15,001 - $50,000',
    ownerTag: 'self',
    isDerivative: false,
    filingSource: 'US House PTR (STOCK Act)'
  },
  {
    id: 'cong-04',
    representativeNameZh: '汤米·图伯维尔',
    representativeNameEn: 'Tommy Tuberville',
    chamberPartyZh: '参议院 · 共和党 (AL)',
    chamberPartyEn: 'Senate · Republican (AL)',
    symbol: 'AMZN',
    companyName: 'Amazon.com Inc.',
    tradeType: 'buy',
    tradeDate: '2026-11-12',
    disclosedDate: '2026-12-01',
    amountRangeLabel: '$50,001 - $100,000',
    ownerTag: 'joint',
    isDerivative: false,
    filingSource: 'US Senate eFD (STOCK Act)'
  },
  {
    id: 'cong-05',
    representativeNameZh: '迈克尔·麦考尔',
    representativeNameEn: 'Michael McCaul',
    chamberPartyZh: '众议院 · 共和党 (TX)',
    chamberPartyEn: 'House · Republican (TX)',
    symbol: 'AAPL',
    companyName: 'Apple Inc.',
    tradeType: 'sell',
    tradeDate: '2026-11-15',
    disclosedDate: '2026-12-05',
    amountRangeLabel: '$100,001 - $250,000',
    ownerTag: 'spouse',
    isDerivative: false,
    filingSource: 'US House PTR (STOCK Act)'
  },
  {
    id: 'cong-06',
    representativeNameZh: '罗·卡纳',
    representativeNameEn: 'Ro Khanna',
    chamberPartyZh: '众议院 · 民主党 (CA)',
    chamberPartyEn: 'House · Democrat (CA)',
    symbol: 'GOOGL',
    companyName: 'Alphabet Inc.',
    tradeType: 'buy',
    tradeDate: '2026-11-26',
    disclosedDate: '2026-12-09',
    amountRangeLabel: '$15,001 - $50,000',
    ownerTag: 'spouse',
    isDerivative: false,
    filingSource: 'US House PTR (STOCK Act)'
  },
  {
    id: 'cong-07',
    representativeNameZh: '马克韦恩·穆林',
    representativeNameEn: 'Markwayne Mullin',
    chamberPartyZh: '参议院 · 共和党 (OK)',
    chamberPartyEn: 'Senate · Republican (OK)',
    symbol: 'VST',
    companyName: 'Vistra Corp.',
    tradeType: 'buy',
    tradeDate: '2026-11-21',
    disclosedDate: '2026-12-06',
    amountRangeLabel: '$50,001 - $100,000',
    ownerTag: 'self',
    isDerivative: false,
    filingSource: 'US Senate eFD (STOCK Act)'
  },
  {
    id: 'cong-08',
    representativeNameZh: '丹·克伦肖',
    representativeNameEn: 'Dan Crenshaw',
    chamberPartyZh: '众议院 · 共和党 (TX)',
    chamberPartyEn: 'House · Republican (TX)',
    symbol: 'PANW',
    companyName: 'Palo Alto Networks',
    tradeType: 'buy',
    tradeDate: '2026-11-29',
    disclosedDate: '2026-12-10',
    amountRangeLabel: '$15,001 - $50,000',
    ownerTag: 'self',
    isDerivative: false,
    filingSource: 'US House PTR (STOCK Act)'
  }
] as const

export const BASELINE_INSIDER_FORM4_DISCLOSURES: readonly InsiderForm4Disclosure[] = [
  {
    id: 'ins-01',
    insiderName: 'Jensen Huang',
    roleZh: '首席执行官兼创始人',
    roleEn: 'President & CEO',
    symbol: 'NVDA',
    companyName: 'NVIDIA Corp.',
    tradeType: 'sell',
    tradeDate: '2026-12-02',
    shares: 120_000,
    valueUsd: 16_800_000,
    filingSource: 'SEC EDGAR Form 4 (10b5-1)'
  },
  {
    id: 'ins-02',
    insiderName: 'Satya Nadella',
    roleZh: '董事长兼首席执行官',
    roleEn: 'Chairman & CEO',
    symbol: 'MSFT',
    companyName: 'Microsoft Corp.',
    tradeType: 'sell',
    tradeDate: '2026-11-28',
    shares: 25_000,
    valueUsd: 11_125_000,
    filingSource: 'SEC EDGAR Form 4 (10b5-1)'
  },
  {
    id: 'ins-03',
    insiderName: 'Tim Cook',
    roleZh: '首席执行官',
    roleEn: 'Chief Executive Officer',
    symbol: 'AAPL',
    companyName: 'Apple Inc.',
    tradeType: 'sell',
    tradeDate: '2026-11-25',
    shares: 40_000,
    valueUsd: 9_440_000,
    filingSource: 'SEC EDGAR Form 4 (10b5-1)'
  },
  {
    id: 'ins-04',
    insiderName: 'Jamie Dimon',
    roleZh: '董事长兼首席执行官',
    roleEn: 'Chairman & CEO',
    symbol: 'JPM',
    companyName: 'JPMorgan Chase',
    tradeType: 'sell',
    tradeDate: '2026-11-19',
    shares: 65_000,
    valueUsd: 15_795_000,
    filingSource: 'SEC EDGAR Form 4 (10b5-1)'
  },
  {
    id: 'ins-05',
    insiderName: 'Lip-Bu Tan',
    roleZh: '董事 / 首席执行官',
    roleEn: 'Director & CEO',
    symbol: 'INTC',
    companyName: 'Intel Corp.',
    tradeType: 'buy',
    tradeDate: '2026-12-04',
    shares: 250_000,
    valueUsd: 6_250_000,
    filingSource: 'SEC EDGAR Form 4'
  },
  {
    id: 'ins-06',
    insiderName: 'George Kurtz',
    roleZh: '首席执行官兼联合创始人',
    roleEn: 'CEO & Co-Founder',
    symbol: 'CRWD',
    companyName: 'CrowdStrike Holdings',
    tradeType: 'sell',
    tradeDate: '2026-12-01',
    shares: 18_500,
    valueUsd: 6_660_000,
    filingSource: 'SEC EDGAR Form 4 (10b5-1)'
  },
  {
    id: 'ins-07',
    insiderName: 'David Ricks',
    roleZh: '董事长兼首席执行官',
    roleEn: 'Chair & CEO',
    symbol: 'LLY',
    companyName: 'Eli Lilly',
    tradeType: 'buy',
    tradeDate: '2026-12-05',
    shares: 2_500,
    valueUsd: 2_125_000,
    filingSource: 'SEC EDGAR Form 4'
  },
  {
    id: 'ins-08',
    insiderName: 'Alexander Karp',
    roleZh: '首席执行官兼联合创始人',
    roleEn: 'CEO & Co-Founder',
    symbol: 'PLTR',
    companyName: 'Palantir Technologies',
    tradeType: 'sell',
    tradeDate: '2026-12-06',
    shares: 150_000,
    valueUsd: 10_500_000,
    filingSource: 'SEC EDGAR Form 4 (10b5-1)'
  }
] as const

export interface DisclosureRelevanceFundInput {
  fundCode?: string
  fundName: string
  holdings: ReadonlyArray<{ underlyingSymbol?: string; symbol?: string; market?: Market | null }>
}

export type PortfolioRelevantDisclosure<T extends { symbol: string }> = T & {
  matchedDirectly: boolean
  matchedViaFunds: string[]
  relevanceMatchCount: number
}

/**
 * Filters any list of symbol-tagged disclosures (13F positions, US Congress trades,
 * Insider Form 4 filings) by direct holdings AND indirect look-through fund holdings.
 */
export function filterDisclosuresByPortfolioRelevance<T extends { symbol: string }>(
  items: readonly T[],
  directSymbols: readonly string[],
  fundDisclosures: readonly DisclosureRelevanceFundInput[] = []
): PortfolioRelevantDisclosure<T>[] {
  const directSet = new Set<string>()
  for (const sym of directSymbols) {
    const key = normalizeUnderlyingKey(sym)
    if (key) directSet.add(key)
  }

  const fundsByUnderlyingKey = new Map<string, Set<string>>()
  for (const fund of fundDisclosures) {
    const label = fund.fundName?.trim() || fund.fundCode?.trim() || ''
    if (!label) continue
    for (const h of fund.holdings ?? []) {
      const rawSym = h.underlyingSymbol ?? h.symbol ?? ''
      const key = normalizeUnderlyingKey(rawSym, h.market ?? null)
      if (!key) continue
      let set = fundsByUnderlyingKey.get(key)
      if (!set) {
        set = new Set<string>()
        fundsByUnderlyingKey.set(key, set)
      }
      set.add(label)
    }
  }

  const matched: PortfolioRelevantDisclosure<T>[] = []
  for (const item of items) {
    const key = normalizeUnderlyingKey(item.symbol)
    if (!key) continue
    const matchedDirectly = directSet.has(key)
    const matchedViaFunds = Array.from(fundsByUnderlyingKey.get(key) ?? []).sort()
    const relevanceMatchCount = (matchedDirectly ? 1 : 0) + matchedViaFunds.length
    if (relevanceMatchCount === 0) continue
    matched.push({
      ...item,
      matchedDirectly,
      matchedViaFunds,
      relevanceMatchCount
    })
  }

  return matched.sort((a, b) => {
    if (a.matchedDirectly !== b.matchedDirectly) return a.matchedDirectly ? -1 : 1
    if (b.relevanceMatchCount !== a.relevanceMatchCount) {
      return b.relevanceMatchCount - a.relevanceMatchCount
    }
    return a.symbol.localeCompare(b.symbol)
  })
}

// ============================================================================
// G7: Expanded 52-Fund QDII Quota & Multi-Session Estimate Catalog
// (5 categories: nasdaq100 20, sp500 8, tech 14, global 8, gold 2 = 52 funds)
// ============================================================================

export type QdiiCatalogCategory = 'nasdaq100' | 'sp500' | 'tech' | 'global' | 'gold'
export type QdiiCatalogStatus = 'open' | 'limited' | 'suspended'
export type QdiiShareClass = 'A' | 'C' | 'E' | 'F' | 'I' | 'LOF' | 'USD'

export interface QdiiCatalogConstituentWeight {
  readonly symbol: string
  readonly name: string
  readonly weightBps: number
  readonly market: Market
}

export interface ExpandedQdiiFundCatalogItem {
  readonly fundCode: string
  readonly shareClass: QdiiShareClass
  readonly fundNameZh: string
  readonly fundNameEn: string
  readonly fundCompanyZh: string
  readonly fundCompanyEn: string
  readonly category: QdiiCatalogCategory
  readonly currency: 'CNY' | 'USD'
  readonly proxySymbol: string
  readonly defaultStatus: QdiiCatalogStatus
  readonly defaultDailyLimitMinor: number | null
  readonly defaultYtdReturnBps: number
  readonly defaultOneYearReturnBps: number
  readonly limitChangedNoticeKey: string | null
  readonly limitChangeNoticeZh: string | null
  readonly limitChangeNoticeEn: string | null
  readonly isHotEstimateFund: boolean
  readonly topHoldings: readonly QdiiCatalogConstituentWeight[]
}

const NDX_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 890, market: 'US' },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 860, market: 'US' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 810, market: 'US' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 520, market: 'US' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 510, market: 'US' },
  { symbol: 'META', name: 'Meta Platforms', weightBps: 490, market: 'US' },
  { symbol: 'TSLA', name: 'Tesla Inc.', weightBps: 380, market: 'US' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', weightBps: 310, market: 'US' },
  { symbol: 'COST', name: 'Costco Wholesale', weightBps: 260, market: 'US' },
  { symbol: 'NFLX', name: 'Netflix Inc.', weightBps: 240, market: 'US' }
]

const SP500_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 710, market: 'US' },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 680, market: 'US' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 640, market: 'US' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 390, market: 'US' },
  { symbol: 'META', name: 'Meta Platforms', weightBps: 260, market: 'US' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', weightBps: 215, market: 'US' },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway B', weightBps: 185, market: 'US' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 175, market: 'US' },
  { symbol: 'TSLA', name: 'Tesla Inc.', weightBps: 165, market: 'US' },
  { symbol: 'JPM', name: 'JPMorgan Chase', weightBps: 145, market: 'US' }
]

const US_TECH_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 1380, market: 'US' },
  { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 1290, market: 'US' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 1240, market: 'US' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 620, market: 'US' },
  { symbol: 'ORCL', name: 'Oracle Corp.', weightBps: 340, market: 'US' },
  { symbol: 'CRM', name: 'Salesforce Inc.', weightBps: 310, market: 'US' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', weightBps: 290, market: 'US' },
  { symbol: 'ADBE', name: 'Adobe Inc.', weightBps: 250, market: 'US' },
  { symbol: 'NOW', name: 'ServiceNow Inc.', weightBps: 220, market: 'US' },
  { symbol: 'ANET', name: 'Arista Networks', weightBps: 205, market: 'US' }
]

const SEMI_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 1850, market: 'US' },
  { symbol: 'TSM', name: 'Taiwan Semiconductor', weightBps: 1260, market: 'US' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', weightBps: 980, market: 'US' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', weightBps: 640, market: 'US' },
  { symbol: 'ASML', name: 'ASML Holding', weightBps: 610, market: 'US' },
  { symbol: 'QCOM', name: 'Qualcomm Inc.', weightBps: 520, market: 'US' },
  { symbol: 'TXN', name: 'Texas Instruments', weightBps: 490, market: 'US' },
  { symbol: 'AMAT', name: 'Applied Materials', weightBps: 460, market: 'US' },
  { symbol: 'MU', name: 'Micron Technology', weightBps: 430, market: 'US' },
  { symbol: 'KLAC', name: 'KLA Corp.', weightBps: 410, market: 'US' }
]

const CHINA_INTERNET_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: '00700', name: 'Tencent Holdings', weightBps: 2650, market: 'HK' },
  { symbol: '09988', name: 'Alibaba Group', weightBps: 1740, market: 'HK' },
  { symbol: '03690', name: 'Meituan', weightBps: 1120, market: 'HK' },
  { symbol: 'PDD', name: 'PDD Holdings', weightBps: 980, market: 'US' },
  { symbol: '01810', name: 'Xiaomi Corp', weightBps: 640, market: 'HK' },
  { symbol: '09618', name: 'JD.com', weightBps: 480, market: 'HK' },
  { symbol: 'TCOM', name: 'Trip.com Group ADR', weightBps: 410, market: 'US' },
  { symbol: '09999', name: 'NetEase', weightBps: 380, market: 'HK' },
  { symbol: '09888', name: 'Baidu', weightBps: 290, market: 'HK' },
  { symbol: '01024', name: 'Kuaishou Technology', weightBps: 260, market: 'HK' }
]

const GLOBAL_DEVELOPED_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 480, market: 'US' },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', weightBps: 460, market: 'US' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', weightBps: 440, market: 'US' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', weightBps: 280, market: 'US' },
  { symbol: 'TSM', name: 'Taiwan Semiconductor', weightBps: 240, market: 'US' },
  { symbol: 'ASML', name: 'ASML Holding', weightBps: 210, market: 'US' },
  { symbol: 'NVO', name: 'Novo Nordisk ADR', weightBps: 195, market: 'US' },
  { symbol: '7203', name: 'Toyota Motor', weightBps: 180, market: 'JP' },
  { symbol: '6758', name: 'Sony Group', weightBps: 165, market: 'JP' },
  { symbol: '005930', name: 'Samsung Electronics', weightBps: 155, market: 'KR' }
]

const GOLD_TOP_HOLDINGS: readonly QdiiCatalogConstituentWeight[] = [
  { symbol: 'GLD', name: 'SPDR Gold Shares', weightBps: 4200, market: 'US' },
  { symbol: 'IAU', name: 'iShares Gold Trust', weightBps: 3100, market: 'US' },
  { symbol: 'SGOL', name: 'abrdn Physical Gold Shares ETF', weightBps: 1600, market: 'US' }
]

interface RawQdiiCatalogRow {
  code: string
  share: QdiiShareClass
  zh: string
  en: string
  coZh: string
  coEn: string
  cat: QdiiCatalogCategory
  ccy?: 'CNY' | 'USD'
  proxy: string
  status: QdiiCatalogStatus
  limit: number | null
  ytd: number
  y1: number
  noticeKey?: string | null
  noticeZh?: string | null
  noticeEn?: string | null
  hot?: boolean
  holdings: readonly QdiiCatalogConstituentWeight[]
}

const RAW_QDII_CATALOG_52: readonly RawQdiiCatalogRow[] = [
  // ---- 1. Nasdaq-100 (20 funds) ----
  { code: '270042', share: 'A', zh: '广发纳斯达克100ETF联接(QDII)A', en: 'GF Nasdaq-100 ETF Feeder (QDII) A', coZh: '广发基金', coEn: 'GF Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 100_00, ytd: 2480, y1: 2940, noticeKey: 'quotaTightened', noticeZh: '单日限额已收紧至 100 元', noticeEn: 'Daily cap tightened to 100 CNY', hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '006479', share: 'C', zh: '广发纳斯达克100ETF联接(QDII)C', en: 'GF Nasdaq-100 ETF Feeder (QDII) C', coZh: '广发基金', coEn: 'GF Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 100_00, ytd: 2450, y1: 2905, noticeKey: 'quotaTightened', noticeZh: '单日限额已收紧至 100 元', noticeEn: 'Daily cap tightened to 100 CNY', hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '006478', share: 'USD', zh: '广发纳斯达克100ETF联接(QDII)美元C', en: 'GF Nasdaq-100 ETF Feeder (QDII) USD C', coZh: '广发基金', coEn: 'GF Fund', cat: 'nasdaq100', ccy: 'USD', proxy: 'QQQ', status: 'limited', limit: 20_00, ytd: 2360, y1: 2810, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '016532', share: 'A', zh: '华夏纳斯达克100ETF联接(QDII)A', en: 'ChinaAMC Nasdaq-100 ETF Feeder (QDII) A', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2410, y1: 2860, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '016533', share: 'C', zh: '华夏纳斯达克100ETF联接(QDII)C', en: 'ChinaAMC Nasdaq-100 ETF Feeder (QDII) C', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2380, y1: 2825, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '161130', share: 'LOF', zh: '易方达纳斯达克100指数(QDII-LOF)A', en: 'E Fund Nasdaq-100 Index (QDII-LOF) A', coZh: '易方达基金', coEn: 'E Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'suspended', limit: 0, ytd: 2390, y1: 2820, noticeKey: 'quotaSuspended', noticeZh: '当前暂停场外申购，关注额度恢复通知', noticeEn: 'OTC subscriptions suspended pending quota', hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '012870', share: 'C', zh: '易方达纳斯达克100ETF联接(QDII-LOF)C', en: 'E Fund Nasdaq-100 ETF Feeder (QDII-LOF) C', coZh: '易方达基金', coEn: 'E Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'suspended', limit: 0, ytd: 2355, y1: 2785, noticeKey: 'quotaSuspended', noticeZh: '当前暂停申购', noticeEn: 'Subscriptions currently suspended', holdings: NDX_TOP_HOLDINGS },
  { code: '016055', share: 'A', zh: '博时纳斯达克100ETF联接(QDII)A', en: 'Bosera Nasdaq-100 ETF Feeder (QDII) A', coZh: '博时基金', coEn: 'Bosera Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 1_000_00, ytd: 2430, y1: 2890, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '016056', share: 'C', zh: '博时纳斯达克100ETF联接(QDII)C', en: 'Bosera Nasdaq-100 ETF Feeder (QDII) C', coZh: '博时基金', coEn: 'Bosera Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 1_000_00, ytd: 2405, y1: 2855, holdings: NDX_TOP_HOLDINGS },
  { code: '000055', share: 'A', zh: '国泰纳斯达克100指数(QDII)A', en: 'Guotai Nasdaq-100 Index (QDII) A', coZh: '国泰基金', coEn: 'Guotai AMC', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 300_00, ytd: 2420, y1: 2875, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '015299', share: 'C', zh: '国泰纳斯达克100指数(QDII)C', en: 'Guotai Nasdaq-100 Index (QDII) C', coZh: '国泰基金', coEn: 'Guotai AMC', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 300_00, ytd: 2395, y1: 2840, holdings: NDX_TOP_HOLDINGS },
  { code: '017436', share: 'A', zh: '华宝纳斯达克精选股票(QDII)A', en: 'Hwabao Nasdaq Select Equity (QDII) A', coZh: '华宝基金', coEn: 'Hwabao WP', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2790, y1: 3340, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '017437', share: 'C', zh: '华宝纳斯达克精选股票(QDII)C', en: 'Hwabao Nasdaq Select Equity (QDII) C', coZh: '华宝基金', coEn: 'Hwabao WP', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2750, y1: 3295, hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '019172', share: 'A', zh: '摩根纳斯达克100指数(QDII)A', en: 'JPM China Nasdaq-100 Index (QDII) A', coZh: '摩根资产管理', coEn: 'JPM AMC China', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 2_000_00, ytd: 2400, y1: 2845, noticeKey: 'quotaRelaxed', noticeZh: '近期限额放宽至 2,000 元', noticeEn: 'Daily cap relaxed to 2,000 CNY', hot: true, holdings: NDX_TOP_HOLDINGS },
  { code: '019173', share: 'C', zh: '摩根纳斯达克100指数(QDII)C', en: 'JPM China Nasdaq-100 Index (QDII) C', coZh: '摩根资产管理', coEn: 'JPM AMC China', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 2_000_00, ytd: 2375, y1: 2815, holdings: NDX_TOP_HOLDINGS },
  { code: '016453', share: 'C', zh: '南方纳斯达克100指数(QDII)C', en: 'Southern Nasdaq-100 Index (QDII) C', coZh: '南方基金', coEn: 'China Southern', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 1_000_00, ytd: 2385, y1: 2830, holdings: NDX_TOP_HOLDINGS },
  { code: '018043', share: 'A', zh: '天弘纳斯达克100指数(QDII)A', en: 'Tianhong Nasdaq-100 Index (QDII) A', coZh: '天弘基金', coEn: 'Tianhong AMC', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2415, y1: 2870, holdings: NDX_TOP_HOLDINGS },
  { code: '018044', share: 'C', zh: '天弘纳斯达克100指数(QDII)C', en: 'Tianhong Nasdaq-100 Index (QDII) C', coZh: '天弘基金', coEn: 'Tianhong AMC', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2390, y1: 2835, holdings: NDX_TOP_HOLDINGS },
  { code: '017091', share: 'E', zh: '招商纳斯达克100ETF联接(QDII)E', en: 'CMS Nasdaq-100 ETF Feeder (QDII) E', coZh: '招商基金', coEn: 'China Merchants Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 1_000_00, ytd: 2405, y1: 2850, holdings: NDX_TOP_HOLDINGS },
  { code: '019525', share: 'I', zh: '大成纳斯达克100ETF联接(QDII)I', en: 'Dacheng Nasdaq-100 ETF Feeder (QDII) I', coZh: '大成基金', coEn: 'Dacheng Fund', cat: 'nasdaq100', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2395, y1: 2840, holdings: NDX_TOP_HOLDINGS },

  // ---- 2. S&P 500 (8 funds) ----
  { code: '050025', share: 'A', zh: '博时标普500ETF联接(QDII)A', en: 'Bosera S&P 500 ETF Feeder (QDII) A', coZh: '博时基金', coEn: 'Bosera Fund', cat: 'sp500', proxy: 'SPY', status: 'limited', limit: 1_000_00, ytd: 2150, y1: 2510, noticeKey: 'quotaRelaxed', noticeZh: '限额放宽至 1,000 元', noticeEn: 'Daily cap relaxed to 1,000 CNY', hot: true, holdings: SP500_TOP_HOLDINGS },
  { code: '006075', share: 'C', zh: '博时标普500ETF联接(QDII)C', en: 'Bosera S&P 500 ETF Feeder (QDII) C', coZh: '博时基金', coEn: 'Bosera Fund', cat: 'sp500', proxy: 'SPY', status: 'limited', limit: 1_000_00, ytd: 2125, y1: 2480, hot: true, holdings: SP500_TOP_HOLDINGS },
  { code: '050026', share: 'USD', zh: '博时标普500ETF联接(QDII)美元现汇', en: 'Bosera S&P 500 ETF Feeder (QDII) USD', coZh: '博时基金', coEn: 'Bosera Fund', cat: 'sp500', ccy: 'USD', proxy: 'SPY', status: 'limited', limit: 150_00, ytd: 2040, y1: 2390, holdings: SP500_TOP_HOLDINGS },
  { code: '161125', share: 'LOF', zh: '易方达标普500指数(QDII-LOF)A', en: 'E Fund S&P 500 Index (QDII-LOF) A', coZh: '易方达基金', coEn: 'E Fund', cat: 'sp500', proxy: 'SPY', status: 'limited', limit: 100_00, ytd: 2110, y1: 2475, hot: true, holdings: SP500_TOP_HOLDINGS },
  { code: '019304', share: 'A', zh: '摩根标普500指数(QDII)A', en: 'JPM China S&P 500 Index (QDII) A', coZh: '摩根资产管理', coEn: 'JPM AMC China', cat: 'sp500', proxy: 'SPY', status: 'open', limit: null, ytd: 2090, y1: 2430, noticeKey: 'quotaRestored', noticeZh: '已恢复开放申购', noticeEn: 'Open subscriptions restored', hot: true, holdings: SP500_TOP_HOLDINGS },
  { code: '019305', share: 'C', zh: '摩根标普500指数(QDII)C', en: 'JPM China S&P 500 Index (QDII) C', coZh: '摩根资产管理', coEn: 'JPM AMC China', cat: 'sp500', proxy: 'SPY', status: 'open', limit: null, ytd: 2065, y1: 2400, holdings: SP500_TOP_HOLDINGS },
  { code: '018064', share: 'A', zh: '华夏标普500ETF联接(QDII)A', en: 'ChinaAMC S&P 500 ETF Feeder (QDII) A', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'sp500', proxy: 'SPY', status: 'limited', limit: 500_00, ytd: 2130, y1: 2495, hot: true, holdings: SP500_TOP_HOLDINGS },
  { code: '018065', share: 'F', zh: '华夏标普500ETF联接(QDII)C/F', en: 'ChinaAMC S&P 500 ETF Feeder (QDII) C/F', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'sp500', proxy: 'SPY', status: 'limited', limit: 500_00, ytd: 2105, y1: 2465, holdings: SP500_TOP_HOLDINGS },

  // ---- 3. Tech, Semis & Overseas China Internet (14 funds) ----
  { code: '161128', share: 'LOF', zh: '易方达标普信息科技指数(QDII-LOF)A', en: 'E Fund S&P Info Tech Index (QDII-LOF) A', coZh: '易方达基金', coEn: 'E Fund', cat: 'tech', proxy: 'XLK', status: 'suspended', limit: 0, ytd: 3120, y1: 3680, noticeKey: 'quotaSuspended', noticeZh: '当前暂停场外申购', noticeEn: 'OTC subscriptions suspended', hot: true, holdings: US_TECH_TOP_HOLDINGS },
  { code: '012868', share: 'C', zh: '易方达标普信息科技指数(QDII-LOF)C', en: 'E Fund S&P Info Tech Index (QDII-LOF) C', coZh: '易方达基金', coEn: 'E Fund', cat: 'tech', proxy: 'XLK', status: 'suspended', limit: 0, ytd: 3085, y1: 3640, noticeKey: 'quotaSuspended', noticeZh: '当前暂停申购', noticeEn: 'Subscriptions suspended', holdings: US_TECH_TOP_HOLDINGS },
  { code: '016452', share: 'A', zh: '南方全球精选配置科技(QDII)A', en: 'Southern Global Tech Select (QDII) A', coZh: '南方基金', coEn: 'China Southern', cat: 'tech', proxy: 'XLK', status: 'limited', limit: 2_000_00, ytd: 2640, y1: 3180, hot: true, holdings: US_TECH_TOP_HOLDINGS },
  { code: '006327', share: 'A', zh: '易方达中证海外中国互联网50ETF联接(QDII)A', en: 'E Fund China Internet 50 ETF Feeder (QDII) A', coZh: '易方达基金', coEn: 'E Fund', cat: 'tech', proxy: 'KWEB', status: 'open', limit: null, ytd: 1580, y1: 1940, hot: true, holdings: CHINA_INTERNET_TOP_HOLDINGS },
  { code: '006328', share: 'C', zh: '易方达中证海外中国互联网50ETF联接(QDII)C', en: 'E Fund China Internet 50 ETF Feeder (QDII) C', coZh: '易方达基金', coEn: 'E Fund', cat: 'tech', proxy: 'KWEB', status: 'open', limit: null, ytd: 1550, y1: 1905, holdings: CHINA_INTERNET_TOP_HOLDINGS },
  { code: '164906', share: 'LOF', zh: '交银中证海外中国互联网指数(QDII-LOF)', en: 'BoCom China Internet Index (QDII-LOF)', coZh: '交银施罗德基金', coEn: 'BoCom Schroders', cat: 'tech', proxy: 'KWEB', status: 'open', limit: null, ytd: 1510, y1: 1860, hot: true, holdings: CHINA_INTERNET_TOP_HOLDINGS },
  { code: '017028', share: 'A', zh: '景顺长城纳斯达克科技ETF联接(QDII)A', en: 'Invesco Great Wall Nasdaq Tech Feeder (QDII) A', coZh: '景顺长城基金', coEn: 'Invesco Great Wall', cat: 'tech', proxy: 'XLK', status: 'suspended', limit: 0, ytd: 3420, y1: 4120, noticeKey: 'quotaSuspended', noticeZh: '额度紧张暂停申购', noticeEn: 'Suspended due to tight QDII quota', hot: true, holdings: US_TECH_TOP_HOLDINGS },
  { code: '017029', share: 'C', zh: '景顺长城纳斯达克科技ETF联接(QDII)C', en: 'Invesco Great Wall Nasdaq Tech Feeder (QDII) C', coZh: '景顺长城基金', coEn: 'Invesco Great Wall', cat: 'tech', proxy: 'XLK', status: 'suspended', limit: 0, ytd: 3380, y1: 4070, holdings: US_TECH_TOP_HOLDINGS },
  { code: '017093', share: 'A', zh: '景顺长城全球半导体芯片股票(QDII)A', en: 'Invesco Great Wall Global Semis (QDII) A', coZh: '景顺长城基金', coEn: 'Invesco Great Wall', cat: 'tech', proxy: 'SMH', status: 'limited', limit: 100_00, ytd: 3650, y1: 4480, noticeKey: 'quotaTightened', noticeZh: '半导体赛道热度较高，单日限额 100 元', noticeEn: 'Daily cap tightened to 100 CNY', hot: true, holdings: SEMI_TOP_HOLDINGS },
  { code: '017094', share: 'C', zh: '景顺长城全球半导体芯片股票(QDII)C', en: 'Invesco Great Wall Global Semis (QDII) C', coZh: '景顺长城基金', coEn: 'Invesco Great Wall', cat: 'tech', proxy: 'SMH', status: 'limited', limit: 100_00, ytd: 3610, y1: 4430, holdings: SEMI_TOP_HOLDINGS },
  { code: '019547', share: 'A', zh: '华夏全球科技先锋混合(QDII)A', en: 'ChinaAMC Global Tech Pioneers (QDII) A', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'tech', proxy: 'XLK', status: 'limited', limit: 1_000_00, ytd: 2940, y1: 3520, hot: true, holdings: US_TECH_TOP_HOLDINGS },
  { code: '000044', share: 'USD', zh: '华夏全球科技先锋混合(QDII)美元', en: 'ChinaAMC Global Tech Pioneers (QDII) USD', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'tech', ccy: 'USD', proxy: 'XLK', status: 'limited', limit: 200_00, ytd: 2820, y1: 3390, holdings: US_TECH_TOP_HOLDINGS },
  { code: '006113', share: 'A', zh: '汇添富全球互联混合(QDII)A', en: 'China Universal Global Internet (QDII) A', coZh: '汇添富基金', coEn: 'China Universal', cat: 'tech', proxy: 'QQQ', status: 'limited', limit: 500_00, ytd: 2710, y1: 3250, holdings: US_TECH_TOP_HOLDINGS },
  { code: '013402', share: 'A', zh: '华夏恒生科技ETF联接(QDII)A', en: 'ChinaAMC Hang Seng Tech Feeder (QDII) A', coZh: '华夏基金', coEn: 'ChinaAMC', cat: 'tech', proxy: 'KWEB', status: 'open', limit: null, ytd: 1820, y1: 2210, hot: true, holdings: CHINA_INTERNET_TOP_HOLDINGS },

  // ---- 4. Global & Regional Developed/Emerging (8 funds) ----
  { code: '008763', share: 'A', zh: '天弘越南市场股票(QDII)A', en: 'Tianhong Vietnam Market Equity (QDII) A', coZh: '天弘基金', coEn: 'Tianhong AMC', cat: 'global', proxy: 'VNM', status: 'open', limit: null, ytd: 1240, y1: 1620, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '000614', share: 'A', zh: '华安德国DAX30ETF联接(QDII)A', en: 'HuaAn DAX30 ETF Feeder (QDII) A', coZh: '华安基金', coEn: 'HuaAn Fund', cat: 'global', proxy: 'EWG', status: 'limited', limit: 5_000_00, ytd: 1490, y1: 1850, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '019449', share: 'A', zh: '摩根日本精选股票(QDII)A', en: 'JPM China Japan Nikkei 225 Select (QDII) A', coZh: '摩根资产管理', coEn: 'JPM AMC China', cat: 'global', proxy: 'EWJ', status: 'open', limit: null, ytd: 1730, y1: 2120, noticeKey: 'quotaRestored', noticeZh: '日本精选已恢复开放申购', noticeEn: 'Japan Select open subscriptions restored', hot: true, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '007280', share: 'A', zh: '摩根日本精选股票(QDII)A(旧份额)', en: 'JPM China Japan Select Equity (QDII) A', coZh: '摩根资产管理', coEn: 'JPM AMC China', cat: 'global', proxy: 'EWJ', status: 'limited', limit: 1_000_00, ytd: 1715, y1: 2095, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '017811', share: 'A', zh: '工银瑞信印度市场基金(QDII-LOF)A', en: 'ICBC Credit Suisse India Market (QDII-LOF) A', coZh: '工银瑞信基金', coEn: 'ICBC Credit Suisse', cat: 'global', proxy: 'INDA', status: 'limited', limit: 500_00, ytd: 1420, y1: 1890, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '000056', share: 'USD', zh: '广发全球精选股票(QDII)美元现汇', en: 'GF Global Select Equity (QDII) USD', coZh: '广发基金', coEn: 'GF Fund', cat: 'global', ccy: 'USD', proxy: 'VT', status: 'limited', limit: 300_00, ytd: 1960, y1: 2380, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '270023', share: 'A', zh: '广发全球精选股票(QDII)人民币', en: 'GF Global Select Equity (QDII) CNY', coZh: '广发基金', coEn: 'GF Fund', cat: 'global', proxy: 'VT', status: 'limited', limit: 1_000_00, ytd: 2040, y1: 2470, hot: true, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },
  { code: '015016', share: 'A', zh: '华安法国CAC40ETF联接(QDII)A', en: 'HuaAn France CAC40 ETF Feeder (QDII) A', coZh: '华安基金', coEn: 'HuaAn Fund', cat: 'global', proxy: 'EWQ', status: 'open', limit: null, ytd: 1120, y1: 1490, holdings: GLOBAL_DEVELOPED_TOP_HOLDINGS },

  // ---- 5. Gold & Precious Metals (2 funds) ----
  { code: '164701', share: 'LOF', zh: '汇添富黄金及贵金属(QDII-LOF)A', en: 'China Universal Gold & Precious Metals (QDII-LOF) A', coZh: '汇添富基金', coEn: 'China Universal', cat: 'gold', proxy: 'GLD', status: 'limited', limit: 500_00, ytd: 2740, y1: 3190, noticeKey: 'quotaTightened', noticeZh: '贵金属配置需求升温，单日限额 500 元', noticeEn: 'Daily cap tightened to 500 CNY', hot: true, holdings: GOLD_TOP_HOLDINGS },
  { code: '000307', share: 'A', zh: '易方达黄金主题(QDII-LOF)A', en: 'E Fund Gold Theme (QDII-LOF) A', coZh: '易方达基金', coEn: 'E Fund', cat: 'gold', proxy: 'GLD', status: 'open', limit: null, ytd: 2680, y1: 3070, hot: true, holdings: GOLD_TOP_HOLDINGS }
]

export const EXPANDED_QDII_FUND_CATALOG: readonly ExpandedQdiiFundCatalogItem[] =
  RAW_QDII_CATALOG_52.map((row) => ({
    fundCode: row.code,
    shareClass: row.share,
    fundNameZh: row.zh,
    fundNameEn: row.en,
    fundCompanyZh: row.coZh,
    fundCompanyEn: row.coEn,
    category: row.cat,
    currency: row.ccy ?? 'CNY',
    proxySymbol: row.proxy,
    defaultStatus: row.status,
    defaultDailyLimitMinor: row.limit,
    defaultYtdReturnBps: row.ytd,
    defaultOneYearReturnBps: row.y1,
    limitChangedNoticeKey: row.noticeKey ?? null,
    limitChangeNoticeZh: row.noticeZh ?? null,
    limitChangeNoticeEn: row.noticeEn ?? null,
    isHotEstimateFund: row.hot === true,
    topHoldings: row.holdings
  }))

export const EXPANDED_QDII_FUND_BY_CODE: ReadonlyMap<string, ExpandedQdiiFundCatalogItem> = new Map(
  EXPANDED_QDII_FUND_CATALOG.map((item) => [item.fundCode, item])
)

export const HOT_QDII_ESTIMATE_FUNDS: readonly ExpandedQdiiFundCatalogItem[] =
  EXPANDED_QDII_FUND_CATALOG.filter((item) => item.isHotEstimateFund)

// ============================================================================
// G8: Custom Multi-Fund Overlap Selector & Manual Disclosure Override Merge
// ============================================================================

export type FundDisclosureSourceTag = 'public_filing' | 'cached_baseline' | 'user_calibrated'

export interface CustomFundDisclosureRecord {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  disclosureDate?: string | null
  source?: FundDisclosureSourceTag | string
  isUserCalibrated?: boolean
  updatedAtIso?: string
  holdings: readonly DisclosedStockHoldingInput[]
}

export interface MultiFundSharedHoldingItem {
  underlyingKey: string
  symbol: string
  name: string
  market: Market | null
  sector: string
  region: string
  fundCount: number
  inAllSelectedFunds: boolean
  weightsByFundBps: Record<string, number>
  minWeightBps: number
  avgWeightBps: number
}

export interface CustomFundsOverlapResult {
  selectedFunds: Array<{
    fundCode: string
    fundName: string
    disclosureDate: string | null
    coverageBps: number
    source: string
  }>
  pairwise: MultiFundOverlapMatrixResult
  multiFundSharedHoldings: MultiFundSharedHoldingItem[]
  /** Average pairwise overlap bps across all selected fund pairs (0 when < 2 funds). */
  combinedPortfolioOverlapBps: number
  /** Exact multi-fund intersection overlap: sum_s min_{f in selected} w_f(s) in bps. */
  allFundsIntersectionBps: number
  sectorBreakdown: ExposureBreakdownBucket[]
  regionBreakdown: ExposureBreakdownBucket[]
}

function defaultRegionForMarket(market?: Market | null): string {
  switch (market) {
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

/**
 * Computes custom pairwise & multi-fund shared holdings intersection, combined portfolio overlap bps,
 * and equal-weighted sector & region exposure breakdowns for a user-selected list of fund codes.
 */
export function computeCustomFundsOverlap(
  selectedFundCodes: readonly string[],
  allDisclosures: readonly CustomFundDisclosureRecord[]
): CustomFundsOverlapResult {
  const byCode = new Map<string, CustomFundDisclosureRecord>()
  for (const d of allDisclosures) {
    const code = d.fundCode.trim().toUpperCase()
    if (code) byCode.set(code, d)
  }

  const seen = new Set<string>()
  const picked: CustomFundDisclosureRecord[] = []
  for (const rawCode of selectedFundCodes) {
    const code = rawCode.trim().toUpperCase()
    if (!code || seen.has(code)) continue
    const hit = byCode.get(code)
    if (!hit) continue
    seen.add(code)
    picked.push(hit)
  }

  const pairwise = computeMultiFundOverlapMatrix(
    picked.map((f) => ({
      fundCode: f.fundCode.trim(),
      fundName: f.fundName.trim(),
      disclosureDate: f.disclosureDate ?? null,
      holdings: f.holdings
    }))
  )

  const selectedFunds = picked.map((f) => {
    let cov = 0
    for (const h of f.holdings) {
      if (h.weightBps > 0) cov += Math.trunc(h.weightBps)
    }
    return {
      fundCode: f.fundCode.trim(),
      fundName: f.fundName.trim(),
      disclosureDate: f.disclosureDate ?? null,
      coverageBps: Math.min(BPS_SCALE, cov),
      source: f.source ?? (f.isUserCalibrated ? 'user_calibrated' : 'public_filing')
    }
  })

  // Aggregate per-stock weights across all selected funds
  interface StockAgg {
    underlyingKey: string
    symbol: string
    name: string
    market: Market | null
    sector: string
    region: string
    weightsByFundBps: Record<string, number>
  }

  const stockMap = new Map<string, StockAgg>()
  const flatExposureItems: Array<{ totalValueBaseMinor: number; sector: string; region: string }> = []
  const fundCount = picked.length

  for (const fund of picked) {
    const fCode = fund.fundCode.trim()
    for (const h of fund.holdings) {
      const w = Math.max(0, Math.trunc(h.weightBps))
      if (w <= 0) continue
      const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market ?? null)
      if (!key) continue
      const sector = h.sector?.trim() || 'Broad Equity'
      const region = h.region?.trim() || defaultRegionForMarket(h.market ?? null)
      const displayName =
        h.market === 'US'
          ? resolveCanonicalDisplayName({
              symbol: h.underlyingSymbol,
              market: 'US',
              rawName: h.underlyingName,
              locale: 'en'
            })
          : h.underlyingName.trim() || h.underlyingSymbol.trim()

      let agg = stockMap.get(key)
      if (!agg) {
        agg = {
          underlyingKey: key,
          symbol: h.underlyingSymbol.trim(),
          name: displayName,
          market: h.market ?? null,
          sector,
          region,
          weightsByFundBps: {}
        }
        stockMap.set(key, agg)
      }
      agg.weightsByFundBps[fCode] = (agg.weightsByFundBps[fCode] ?? 0) + w
      flatExposureItems.push({ totalValueBaseMinor: w, sector, region })
    }
  }

  const multiFundSharedHoldings: MultiFundSharedHoldingItem[] = []
  let allFundsIntersectionBps = 0

  for (const agg of stockMap.values()) {
    const entries = Object.entries(agg.weightsByFundBps)
    if (entries.length < 2) continue
    const weights = entries.map(([, w]) => w)
    const inAllSelectedFunds = fundCount >= 2 && entries.length === fundCount
    const minWeightBps = Math.min(...weights)
    const sumW = weights.reduce((acc, w) => acc + w, 0)
    const avgWeightBps = Math.round(sumW / fundCount)
    if (inAllSelectedFunds) {
      allFundsIntersectionBps += minWeightBps
    }
    multiFundSharedHoldings.push({
      underlyingKey: agg.underlyingKey,
      symbol: agg.symbol,
      name: agg.name,
      market: agg.market,
      sector: agg.sector,
      region: agg.region,
      fundCount: entries.length,
      inAllSelectedFunds,
      weightsByFundBps: agg.weightsByFundBps,
      minWeightBps,
      avgWeightBps
    })
  }

  multiFundSharedHoldings.sort((a, b) => {
    if (b.fundCount !== a.fundCount) return b.fundCount - a.fundCount
    if (b.avgWeightBps !== a.avgWeightBps) return b.avgWeightBps - a.avgWeightBps
    return a.underlyingKey.localeCompare(b.underlyingKey)
  })

  const combinedPortfolioOverlapBps =
    pairwise.pairs.length > 0
      ? Math.round(
          pairwise.pairs.reduce((acc, p) => acc + p.overlapBps, 0) / pairwise.pairs.length
        )
      : 0

  const { sectors: sectorBreakdown, regions: regionBreakdown } =
    aggregateLookthroughBySectorAndRegion(flatExposureItems)

  return {
    selectedFunds,
    pairwise,
    multiFundSharedHoldings,
    combinedPortfolioOverlapBps: Math.min(BPS_SCALE, combinedPortfolioOverlapBps),
    allFundsIntersectionBps: Math.min(BPS_SCALE, allFundsIntersectionBps),
    sectorBreakdown,
    regionBreakdown
  }
}

export interface ManualFundDisclosureOverrideInput {
  fundCode: string
  fundName?: string
  disclosureDate: string
  updatedAtIso?: string
  holdings: readonly DisclosedStockHoldingInput[]
}

/**
 * Cleanly merges user-calibrated latest quarterly disclosures over cached/public base disclosures,
 * enforcing authentic US company names and tagging every overridden record with
 * `source: 'user_calibrated'` and `isUserCalibrated: true`.
 */
export function mergeManualFundDisclosures(
  baseDisclosures: readonly CustomFundDisclosureRecord[],
  manualOverrides: readonly ManualFundDisclosureOverrideInput[]
): CustomFundDisclosureRecord[] {
  const byCode = new Map<string, CustomFundDisclosureRecord>()
  const order: string[] = []

  for (const base of baseDisclosures) {
    const code = base.fundCode.trim().toUpperCase()
    if (!code) continue
    if (!byCode.has(code)) order.push(code)
    byCode.set(code, {
      ...base,
      fundCode: base.fundCode.trim(),
      source: base.source ?? 'public_filing',
      isUserCalibrated: base.isUserCalibrated === true
    })
  }

  for (const ov of manualOverrides) {
    const code = ov.fundCode.trim().toUpperCase()
    if (!code) continue
    const cleanHoldings: DisclosedStockHoldingInput[] = ov.holdings
      .filter((h) => h && h.underlyingSymbol.trim().length > 0 && Number.isFinite(h.weightBps) && h.weightBps > 0)
      .map((h) => ({
        ...h,
        underlyingSymbol: h.underlyingSymbol.trim().toUpperCase(),
        underlyingName:
          h.market === 'US'
            ? resolveCanonicalDisplayName({
                symbol: h.underlyingSymbol,
                market: 'US',
                rawName: h.underlyingName,
                locale: 'en'
              })
            : h.underlyingName.trim() || h.underlyingSymbol.trim().toUpperCase(),
        weightBps: Math.min(BPS_SCALE, Math.max(0, Math.round(h.weightBps)))
      }))

    const existing = byCode.get(code)
    if (!existing) order.push(code)
    byCode.set(code, {
      ...(existing ?? {}),
      fundCode: existing?.fundCode ?? ov.fundCode.trim(),
      fundName: ov.fundName?.trim() || existing?.fundName || ov.fundCode.trim(),
      disclosureDate: ov.disclosureDate.trim(),
      updatedAtIso: ov.updatedAtIso ?? new Date().toISOString(),
      source: 'user_calibrated',
      isUserCalibrated: true,
      holdings: cleanHoldings
    })
  }

  return order.map((code) => byCode.get(code)!)
}
