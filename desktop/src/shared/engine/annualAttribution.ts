// Pure deterministic Annual Return Attribution, Multi-Currency FX Decomposition,
// FIFO Realized P&L + US 30-Day Wash Sale Flag Detector, Rebalance Execution Progress Tracker,
// and Privacy-Aware CSV/Markdown Report Formatters (Gildstep v1.6.0).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  AssetClass,
  CurrencyCode,
  Market,
  PortfolioSnapshotRecord,
  ViewScope
} from '../types/domain'
import { exportRowsToSafeCsv } from './csvFingerprint'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { currencyMinorFactor, formatMoney, fromMinorUnits } from './money'
import {
  computeForwardTwrSeries,
  computeXirr,
  parseIsoDateToUtcDay,
  type XirrCashflow
} from './returns'

// ---------------------------------------------------------------------------
// Constants & Bilingual Disclaimers
// ---------------------------------------------------------------------------

export const DEFAULT_US_DIVIDEND_WITHHOLDING_RATE_BPS = 1000 as const
export const DEFAULT_REBALANCE_DRIFT_TOLERANCE_BPS = 200 as const
export const US_WASH_SALE_WINDOW_DAYS = 30 as const
export const ANNUAL_ATTRIBUTION_PRIVACY_MASK = '***' as const

export const ANNUAL_REPORT_MARKET_GROUPS = [
  'CN_A',
  'HK',
  'US',
  'JP',
  'KR',
  'OTHER'
] as const
export type AnnualReportMarketGroup = (typeof ANNUAL_REPORT_MARKET_GROUPS)[number]

export const ANNUAL_TAX_DISCLAIMER = {
  zh: '仅供参考，不构成税务、法律或投资建议。美股 30 天洗售（Wash Sale）标记与预估股息预扣税仅基于本地已录入交易按 FIFO 规则测算，未涵盖跨账户/配偶关联交易、期权、实质相同证券及各司法辖区具体税规，实际申报请以券商年度对账单（如 1099-B）及专业税务顾问意见为准。',
  en: 'Informational only — NOT tax, legal, or investment advice. US 30-day wash sale flags and estimated dividend withholding taxes are computed strictly from locally recorded FIFO transactions and do not cover cross-account or spousal trades, options, substantially identical securities, or jurisdiction-specific rules. Always confirm with official broker statements (such as Form 1099-B) and a qualified tax professional.'
} as const

export function getAnnualAttributionTaxDisclaimer(locale: AppLocale = getAppLocale()): string {
  return locale === 'en' ? ANNUAL_TAX_DISCLAIMER.en : ANNUAL_TAX_DISCLAIMER.zh
}

// ---------------------------------------------------------------------------
// Types: Inputs
// ---------------------------------------------------------------------------

export type AnnualAttributionPeriod = number | 'trailing_12m' | 'all_time'

export type AnnualAttributionTxType =
  | 'BUY'
  | 'SELL'
  | 'DIVIDEND'
  | 'INTEREST'
  | 'FEE'
  | 'TAX'
  | 'WITHHOLDING_TAX'
  | 'DIVIDEND_TAX_ADJUSTMENT'
  | 'DEPOSIT'
  | 'WITHDRAW'
  | 'REPAYMENT'
  | 'CONTRIBUTION'
  | 'REDEMPTION'
  | 'OPENING_POSITION'
  | 'TRANSFER_EXTERNAL'
  | 'DRIP'
  | 'SPLIT'
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'interest'
  | 'fee'
  | 'tax'
  | 'withholding_tax'
  | 'deposit'
  | 'withdraw'
  | 'repayment'

export interface AnnualAttributionExternalCashflowInput {
  eventId?: string
  /** ISO date YYYY-MM-DD */
  date: string
  /** Signed external cashflow in baseCurrency minor units (+ = inflow into scope, - = outflow out of scope) */
  amountBaseMinor: number
  reason?: string
}

export interface AnnualAttributionSnapshotInput {
  /** ISO date YYYY-MM-DD */
  date: string
  /** Portfolio net worth in baseCurrency minor units */
  netWorthMinor: number
  /** Optional total positive assets in baseCurrency minor units (defaults to netWorthMinor) */
  totalAssetsMinor?: number
  /** Beginning-of-day net external cashflow (deposits - withdrawals) in baseCurrency minor units */
  bodExternalCashflowMinor?: number
  /** Convenience alias for bodExternalCashflowMinor */
  externalCashflowMinor?: number
  /** Optional FX rates as of this snapshot: major baseCurrency per 1 major unit of currency */
  fxRates?: Readonly<Partial<Record<CurrencyCode, number>>>
  /** Optional valuation break indicator (forces honest null TWR/XIRR and valuationIncomplete when set) */
  valuationBreakReason?: string | null
  /** True when one or more in-scope positions lacked a price on this snapshot date */
  missingPrice?: boolean
  /** True when one or more non-base positions/cash/liabilities lacked historical FX on this snapshot date */
  missingFx?: boolean
  /** Asset symbols or IDs missing prices on this snapshot date */
  missingAssets?: string[]
  /** Currency pairs (e.g. 'USD/CNY') missing FX on this snapshot date */
  missingFxPairs?: string[]
  /** Optional snapshot version for same-date deduplication */
  version?: number
}

export interface AnnualAttributionHoldingInput {
  assetId?: string
  symbol: string
  name?: string
  market?: Market | AnnualReportMarketGroup
  assetClass?: AssetClass
  currency: CurrencyCode
  /** True for cash positions (0 local price gain; contributes to FX impact when currency !== baseCurrency) */
  isCash?: boolean
  /** Share/unit quantity in human units (optional when marketValueLocalMinor is provided) */
  quantity?: number
  /** Local price per unit in major currency units (optional when marketValueLocalMinor is provided) */
  localPrice?: number
  /** Market value in local currency minor units (derived from quantity * localPrice if omitted) */
  marketValueLocalMinor?: number
  /** FX rate: major units of baseCurrency per 1 major unit of `currency` */
  fxRate?: number
  /** Optional precomputed market value in baseCurrency minor units */
  marketValueBaseMinor?: number
  /** True when this holding lacked a point-in-time valuation price */
  missingPrice?: boolean
  /** True when this holding lacked a point-in-time FX rate to baseCurrency */
  missingFx?: boolean
}

export interface AnnualAttributionTransactionInput {
  id?: string
  /** ISO date YYYY-MM-DD */
  date: string
  seqInDay?: number
  type: AnnualAttributionTxType
  market?: Market | AnnualReportMarketGroup
  symbol?: string
  assetId?: string
  assetClass?: AssetClass
  currency: CurrencyCode
  /** Positive share/unit count for BUY/SELL/DRIP/OPENING_POSITION, or split multiplier for SPLIT */
  quantity?: number
  /** Unit price in local major currency units */
  unitPriceLocal?: number
  /** Gross amount in local currency minor units (positive magnitude; signed only for tax refund adjustments) */
  amountLocalMinor?: number
  /** Optional precomputed gross amount in baseCurrency minor units */
  amountBaseMinor?: number
  /** Explicit fee in local currency minor units (positive magnitude) */
  feeLocalMinor?: number
  /** Optional explicit fee in baseCurrency minor units (positive magnitude) */
  feeBaseMinor?: number
  /** Explicit withholding or transaction tax in local currency minor units (positive magnitude) */
  taxLocalMinor?: number
  /** Optional explicit tax in baseCurrency minor units (positive magnitude) */
  taxBaseMinor?: number
  /** FX rate on transaction date: major baseCurrency per 1 major unit of `currency` */
  fxRate?: number
  /** True when historical FX for this transaction's currency was missing on the event date */
  fxMissing?: boolean
  note?: string
  isRebalanceTrade?: boolean
}

export interface ComputeAnnualAttributionInput {
  /** Target calendar year (e.g. 2026), 'trailing_12m', or 'all_time' */
  year: AnnualAttributionPeriod
  baseCurrency: CurrencyCode
  /** Optional portfolio view scope (defaults to 'investment'); affects REPAYMENT external flow semantics */
  scope?: ViewScope
  /** Optional reference end date YYYY-MM-DD (used to cap YTD or anchor trailing_12m) */
  asOfDate?: string
  snapshots?: ReadonlyArray<AnnualAttributionSnapshotInput>
  startHoldings?: ReadonlyArray<AnnualAttributionHoldingInput>
  endHoldings?: ReadonlyArray<AnnualAttributionHoldingInput>
  /** Optional period-start FX map: major baseCurrency per 1 major unit of currency */
  startFxRates?: Readonly<Partial<Record<CurrencyCode, number>>>
  /** Optional period-end FX map: major baseCurrency per 1 major unit of currency */
  endFxRates?: Readonly<Partial<Record<CurrencyCode, number>>>
  /** Full chronological (or unsorted) transaction history for FIFO matching, wash sale detection, and cashflows */
  transactions?: ReadonlyArray<AnnualAttributionTransactionInput>
  /**
   * Optional authoritative scope-aware external cashflow series (e.g. from `extractExternalCashflows`).
   * When supplied, netExternalFlowMinor, TWR, and XIRR all share this single audited series.
   */
  externalCashflows?: ReadonlyArray<AnnualAttributionExternalCashflowInput>
  /** Optional externally detected missing FX currencies affecting the period */
  missingFxCurrencies?: ReadonlyArray<string>
  /** Optional externally detected missing price symbols affecting the period */
  missingPriceSymbols?: ReadonlyArray<string>
  /** Informational US dividend withholding rate in bps when explicit tax isn't recorded (default: 1000 = 10%) */
  usDividendWithholdingRateBps?: number
  /** Optional rebalance execution input to attach directly onto the report */
  rebalanceInput?: ComputeRebalanceExecutionProgressInput
}

// ---------------------------------------------------------------------------
// Types: Outputs
// ---------------------------------------------------------------------------

export interface FxCurrencyAttributionItem {
  currency: CurrencyCode
  /** Average FX exposure in baseCurrency minor units */
  exposureAvgMinor: number
  /** Average FX exposure in local currency minor units */
  exposureAvgLocalMinor: number
  startFxRate: number
  endFxRate: number
  /** FX rate percentage change in bps ((endFxRate / startFxRate - 1) * 10000), null if startFxRate <= 0 */
  fxReturnBps: number | null
  /** FX contribution in baseCurrency minor units */
  fxGainMinor: number
}

export interface MarketRealizedPnlSummary {
  market: AnnualReportMarketGroup
  /** Signed total realized net P&L (shortTermGainMinor + longTermGainMinor) in baseCurrency minor units */
  realizedGainMinor: number
  /** Realized net P&L for closed lots held <= 365 calendar days */
  shortTermGainMinor: number
  /** Realized net P&L for closed lots held > 365 calendar days */
  longTermGainMinor: number
  /** Gross dividend income in baseCurrency minor units (>= 0) */
  grossDividendsMinor: number
  /** Explicit withholding/transaction taxes in baseCurrency minor units (>= 0) */
  withholdingTaxMinor: number
  /** Informational estimated US withholding tax when explicit tax wasn't recorded (>= 0) */
  estimatedWithholdingTaxMinor: number
  /** Explicit fees/commissions in baseCurrency minor units (>= 0) */
  feesMinor: number
  /** Number of FIFO lot matches closed inside the period */
  closedLotsCount: number
}

export interface WashSaleFlag {
  /** Canonical US ticker symbol (e.g. 'AAPL', 'BRK.B') */
  symbol: string
  /** ISO date YYYY-MM-DD of the loss sale */
  saleDate: string
  /** Positive magnitude of the closed lot's realized net loss in baseCurrency minor units */
  realizedLossMinor: number
  /** ISO date YYYY-MM-DD of the replacement US buy within [-30, +30] calendar days */
  replacementBuyDate: string
  /** Signed calendar day offset (replacementBuyDay - saleDay) in [-30, +30] */
  daysApart: number
  windowDirection: 'pre_sale' | 'same_day' | 'post_sale'
  /** Quantity of sold shares matched to this replacement purchase */
  affectedQuantity: number
  /** Positive magnitude of estimated disallowed loss proportional to affectedQuantity */
  estimatedDisallowedLossMinor: number
}

export interface ClosedFifoLotDetail {
  market: AnnualReportMarketGroup
  symbol: string
  buyDate: string
  saleDate: string
  holdingDays: number
  term: 'short_term' | 'long_term'
  quantity: number
  costBasisBaseMinor: number
  netProceedsBaseMinor: number
  gainBaseMinor: number
}

export interface RealizedPnlAndTaxSummary {
  byMarket: MarketRealizedPnlSummary[]
  byMarketMap: Record<AnnualReportMarketGroup, MarketRealizedPnlSummary>
  totals: {
    realizedGainMinor: number
    shortTermGainMinor: number
    longTermGainMinor: number
    grossDividendsMinor: number
    withholdingTaxMinor: number
    estimatedWithholdingTaxMinor: number
    feesMinor: number
    closedLotsCount: number
  }
  closedLots: ClosedFifoLotDetail[]
  washSaleFlags: WashSaleFlag[]
  unmatchedSellLotsCount: number
  taxDisclaimer: {
    zh: string
    en: string
  }
}

export interface AnnualAttributionReport {
  period: AnnualAttributionPeriod
  periodStartDate: string
  periodEndDate: string
  baseCurrency: CurrencyCode
  startNetWorthMinor: number
  endNetWorthMinor: number
  netExternalFlowMinor: number
  /** Total investment gain = endNetWorthMinor - startNetWorthMinor - netExternalFlowMinor */
  totalGainMinor: number
  /** Local-currency asset price contribution converted to baseCurrency minor units */
  marketPriceContributionMinor: number
  /** FX rate impact on non-base holdings & foreign cash in baseCurrency minor units */
  fxCurrencyContributionMinor: number
  /** Per-currency FX attribution breakdown (sum of fxGainMinor === fxCurrencyContributionMinor) */
  fxBreakdown: FxCurrencyAttributionItem[]
  /** Gross dividend and interest income converted to baseCurrency minor units */
  dividendInterestMinor: number
  /** Explicit fees and withholding taxes as negative drag (<= 0) in baseCurrency minor units */
  feesAndWithholdingTaxMinor: number
  /** Exact reconciliation plug so waterfall conservation ALWAYS holds with zero hidden discrepancy */
  reconciliationResidualMinor: number
  /** True ONLY when arithmeticBalanced && economicallyExplained && !valuationIncomplete */
  reconcilesExactly: boolean
  /** True when algebraic waterfall sum matches totalGainMinor */
  arithmeticBalanced?: boolean
  /** True ONLY when !valuationIncomplete, |residual| <= tolerance, and no unexplained external flow mismatch */
  economicallyExplained?: boolean
  /** True when missing FX, missing price, or snapshot valuation breaks affect the period */
  valuationIncomplete?: boolean
  /** Machine-readable reasons why valuation is incomplete (empty when complete) */
  incompleteReasons?: string[]
  /** Non-base currencies missing valid historical/period FX rates */
  missingFxCurrencies?: string[]
  /** Asset symbols or IDs missing valid historical/period prices */
  missingPriceSymbols?: string[]
  /** Explicit valuation completeness metrics (A17 / P0-14: zero phantom loss on missing quotes/FX) */
  valuedHoldingCount: number
  totalHoldingCount: number
  hasMissingPrices: boolean
  hasMissingFx: boolean
  /** Ending valued holdings + cash total in baseCurrency minor units (excludes unvalued holdings) */
  valuedEndingMarketValueBaseMinor: number
  /** Known acquisition cost basis of holdings awaiting quotes/FX in baseCurrency minor units */
  unvaluedCostBasisBaseMinor: number
  /** Deterministic ending market value in baseCurrency minor units, or null when valuation is incomplete */
  endingMarketValueBase: number | null
  /** Deterministic total return in baseCurrency minor units, or null when valuation is incomplete */
  totalReturnBase: number | null
  /** Deterministic period return ratio (e.g. 0.125 for +12.5%), or null when valuation is incomplete */
  returnPct: number | null
  /** Informational US dividend withholding rate in bps used for untaxed US dividend estimation */
  usDividendWithholdingRateBps: number
  /** Informational estimated US withholding tax in baseCurrency minor units (positive magnitude, non-ledger) */
  estimatedUsWithholdingTaxMinor: number
  /** Time-weighted return over the period in basis points, or null when snapshots are insufficient/broken */
  twrBps: number | null
  /** Annualized money-weighted return (XIRR) in basis points, or null when cashflows/span are insufficient */
  xirrBps: number | null
  /** Same-period de-annualized MWR in basis points: (1 + xirr)^(D/365) - 1, or null */
  periodMwrBps?: number | null
  /** Same-period cashflow timing gap = round((periodMwr - twr) * 10000), 0 when zero external flows, or null */
  timingCashflowGapBps: number | null
  /** Realized P&L by market, holding-term split, dividends/fees/taxes, and US 30-day wash sale flags */
  realizedPnl: RealizedPnlAndTaxSummary
  /** Direct alias for realizedPnl.washSaleFlags for ergonomic access */
  washSaleFlags: WashSaleFlag[]
  /** Bilingual informational tax & wash sale disclaimer (NOT tax advice) */
  taxDisclaimer: {
    zh: string
    en: string
  }
  /** Optional rebalance execution progress attached to this annual report */
  rebalanceProgress?: RebalanceExecutionProgressReport
}

// ---------------------------------------------------------------------------
// Types: Rebalance Execution Progress Tracker
// ---------------------------------------------------------------------------

export type RebalanceBucketStatus = 'on_target' | 'needs_buy' | 'needs_trim' | 'in_progress'

export interface RebalanceBucketTargetInput {
  bucketKey: string
  label?: string
  /** Target allocation weight in basis points (0..10000) */
  targetWeightBps: number
}

export interface RebalanceBucketHoldingInput {
  bucketKey: string
  label?: string
  /** Current market value in baseCurrency minor units */
  valueBaseMinor: number
}

export interface RebalanceRecentTradeInput {
  id?: string
  /** ISO date YYYY-MM-DD */
  date: string
  bucketKey: string
  side: 'buy' | 'sell' | 'BUY' | 'SELL'
  amountBaseMinor: number
  /** Defaults to true when supplied in recentTrades; set false to exclude non-rebalance trades */
  isRebalanceTrade?: boolean
}

export interface ComputeRebalanceExecutionProgressInput {
  baseCurrency: CurrencyCode
  /** Optional override for total portfolio value in baseCurrency minor units */
  totalPortfolioValueMinor?: number
  /** Target weights per bucket (array or Record<bucketKey, weightBps>) */
  targets: ReadonlyArray<RebalanceBucketTargetInput> | Readonly<Record<string, number>>
  /** Current bucket values in baseCurrency minor units (array or Record<bucketKey, valueBaseMinor>) */
  currentBuckets: ReadonlyArray<RebalanceBucketHoldingInput> | Readonly<Record<string, number>>
  /** Optional recent rebalance trades */
  recentTrades?: ReadonlyArray<RebalanceRecentTradeInput>
  /** Tolerance threshold in bps for 'on_target' (default: 200 bps = 2.00%) */
  driftToleranceBps?: number
  /** Optional reference date YYYY-MM-DD to filter recentTrades within lookbackDays */
  asOfDate?: string
  /** Lookback calendar days when asOfDate is provided (default: 30) */
  lookbackDays?: number
  /** Optional display labels by bucketKey */
  bucketLabels?: Readonly<Record<string, string>>
  locale?: AppLocale
}

export interface RebalanceBucketProgress {
  bucketKey: string
  label: string
  targetWeightBps: number
  currentWeightBps: number
  /** Signed weight drift = currentWeightBps - targetWeightBps (+ = overweight, - = underweight) */
  driftBps: number
  status: RebalanceBucketStatus
  /** Suggested trade delta in baseCurrency minor units (+ = buy, - = trim/sell, 0 when on_target) */
  suggestedDeltaMinor: number
  /** Current market value of this bucket in baseCurrency minor units */
  currentValueMinor: number
  /** Target market value of this bucket in baseCurrency minor units */
  targetValueMinor: number
  /** Count of recent rebalance trades in this bucket */
  recentRebalanceTradesCount: number
}

export interface RebalanceExecutionProgressReport {
  baseCurrency: CurrencyCode
  totalPortfolioValueMinor: number
  driftToleranceBps: number
  buckets: RebalanceBucketProgress[]
  /** Overall alignment score in [0, 100] (100 = exact target alignment, 0 = 100% misaligned) */
  alignmentScore: number
  /** Maximum absolute weight drift across all buckets in basis points */
  maxAbsDriftBps: number
  onTargetCount: number
  needsActionCount: number
  inProgressCount: number
  totalRecentRebalanceTradesCount: number
}

export interface AnnualAttributionFormatOptions {
  /** When true, redacts ALL monetary amounts as '***' while keeping percentages, bps, ratios, and counts intact */
  privacyMask?: boolean
  /** CSV only: include UTF-8 BOM for Excel compatibility */
  includeUtf8Bom?: boolean
}

// ---------------------------------------------------------------------------
// Internal Utilities
// ---------------------------------------------------------------------------

type CanonicalTxType =
  | 'BUY'
  | 'SELL'
  | 'DIVIDEND'
  | 'INTEREST'
  | 'FEE'
  | 'TAX'
  | 'DIVIDEND_TAX_ADJUSTMENT'
  | 'DEPOSIT'
  | 'WITHDRAW'
  | 'REPAYMENT'
  | 'OPENING_POSITION'
  | 'TRANSFER_EXTERNAL'
  | 'DRIP'
  | 'SPLIT'

function cleanZero(n: number): number {
  return Object.is(n, -0) ? 0 : n
}

function roundMinor(value: number): number {
  if (!Number.isFinite(value)) return 0
  return cleanZero(Math.round(value))
}

function normalizeIsoDate(raw: string): string {
  return raw.trim().slice(0, 10)
}

function isValidIsoDate(raw: string): boolean {
  return parseIsoDateToUtcDay(normalizeIsoDate(raw)) !== null
}

function formatUtcDayToIso(utcDay: number): string {
  const dt = new Date(utcDay * 86_400_000)
  const y = String(dt.getUTCFullYear()).padStart(4, '0')
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function computeTrailing12mStartDate(endIso: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endIso)
  if (!parts) return endIso
  const year = Number.parseInt(parts[1], 10)
  const month = Number.parseInt(parts[2], 10)
  const day = Number.parseInt(parts[3], 10)

  const prevYear = year - 1
  const maxDayInPrevMonth = new Date(Date.UTC(prevYear, month, 0)).getUTCDate()
  const clampedDay = Math.min(day, maxDayInPrevMonth)
  const prevAnchorDay = Math.floor(Date.UTC(prevYear, month - 1, clampedDay) / 86_400_000)
  return formatUtcDayToIso(prevAnchorDay + 1)
}

function convertLocalToBaseMinor(
  localMinor: number,
  fromCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRate: number
): number {
  if (!Number.isFinite(localMinor) || localMinor === 0) return 0
  if (fromCurrency === baseCurrency) return roundMinor(localMinor)
  if (!Number.isFinite(fxRate) || fxRate <= 0) return 0
  const fromFactor = currencyMinorFactor(fromCurrency)
  const toFactor = currencyMinorFactor(baseCurrency)
  return roundMinor(localMinor * fxRate * (toFactor / fromFactor))
}

function normalizeTxType(raw: AnnualAttributionTxType): CanonicalTxType {
  const upper = String(raw).trim().toUpperCase()
  switch (upper) {
    case 'BUY':
      return 'BUY'
    case 'SELL':
      return 'SELL'
    case 'DIVIDEND':
      return 'DIVIDEND'
    case 'INTEREST':
      return 'INTEREST'
    case 'FEE':
      return 'FEE'
    case 'TAX':
    case 'WITHHOLDING_TAX':
      return 'TAX'
    case 'DIVIDEND_TAX_ADJUSTMENT':
      return 'DIVIDEND_TAX_ADJUSTMENT'
    case 'DEPOSIT':
    case 'CONTRIBUTION':
      return 'DEPOSIT'
    case 'WITHDRAW':
    case 'REDEMPTION':
      return 'WITHDRAW'
    case 'REPAYMENT':
      return 'REPAYMENT'
    case 'OPENING_POSITION':
      return 'OPENING_POSITION'
    case 'TRANSFER_EXTERNAL':
      return 'TRANSFER_EXTERNAL'
    case 'DRIP':
      return 'DRIP'
    case 'SPLIT':
      return 'SPLIT'
    default:
      return 'FEE'
  }
}

function txTypeSortPriority(type: CanonicalTxType): number {
  switch (type) {
    case 'OPENING_POSITION':
    case 'TRANSFER_EXTERNAL':
      return 0
    case 'DEPOSIT':
    case 'WITHDRAW':
    case 'REPAYMENT':
      return 1
    case 'SPLIT':
      return 2
    case 'BUY':
    case 'DRIP':
      return 3
    case 'SELL':
      return 4
    case 'DIVIDEND':
    case 'INTEREST':
      return 5
    case 'FEE':
    case 'TAX':
    case 'DIVIDEND_TAX_ADJUSTMENT':
      return 6
  }
}

export function normalizeAnnualReportMarketGroup(
  market?: Market | AnnualReportMarketGroup | null
): AnnualReportMarketGroup {
  if (!market) return 'OTHER'
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
    case 'CN_OTC_FUND':
      return 'CN_A'
    case 'HK':
      return 'HK'
    case 'US':
      return 'US'
    case 'JP':
      return 'JP'
    case 'KR':
      return 'KR'
    default:
      return 'OTHER'
  }
}

function toInstrumentIdentityMarket(
  market?: Market | AnnualReportMarketGroup | null
): Market {
  if (!market || market === 'OTHER') return 'NON_STANDARD'
  return market
}

function canonicalizeSymbolForGroup(
  symbol: string | undefined,
  market?: Market | AnnualReportMarketGroup | null
): string {
  const trimmed = (symbol ?? '').trim()
  if (!trimmed) return ''
  const idMarket = toInstrumentIdentityMarket(market)
  return normalizeInstrumentIdentity({
    symbol: trimmed,
    market: idMarket
  }).canonicalSymbol
}

function buildHoldingMatchKey(
  marketGroup: AnnualReportMarketGroup,
  canonicalSymbol: string,
  currency: CurrencyCode,
  isCash: boolean,
  assetId?: string
): string {
  if (isCash) {
    return `CASH:${currency}:${canonicalSymbol || currency}`
  }
  if (canonicalSymbol) {
    return `SEC:${marketGroup}:${canonicalSymbol}:${currency}`
  }
  return `ASSET:${assetId ?? 'UNKNOWN'}:${currency}`
}

function defaultBucketLabel(bucketKey: string, locale: AppLocale): string {
  const zhLabels: Record<string, string> = {
    equity_cn: 'A股权益',
    equity_hk: '港股权益',
    equity_us: '美股权益',
    equity_global: '全球权益',
    etf: '场内 ETF',
    mutual_fund: '公募基金',
    cash: '现金及货币',
    fixed_income: '固定收益',
    gold: '黄金贵金属',
    crypto: '数字资产',
    bank_wealth: '银行理财',
    real_estate: '不动产',
    liability: '负债',
    other: '其他资产'
  }
  const enLabels: Record<string, string> = {
    equity_cn: 'CN Equities',
    equity_hk: 'HK Equities',
    equity_us: 'US Equities',
    equity_global: 'Global Equities',
    etf: 'Listed ETFs',
    mutual_fund: 'Mutual Funds',
    cash: 'Cash & Liquidity',
    fixed_income: 'Fixed Income',
    gold: 'Gold & Precious Metals',
    crypto: 'Digital Assets',
    bank_wealth: 'Bank Wealth',
    real_estate: 'Real Estate',
    liability: 'Liabilities',
    other: 'Other'
  }
  const table = locale === 'en' ? enLabels : zhLabels
  return table[bucketKey] ?? bucketKey
}

function marketGroupLabel(market: AnnualReportMarketGroup, locale: AppLocale): string {
  if (locale === 'en') {
    switch (market) {
      case 'CN_A':
        return 'CN A-Share / Funds'
      case 'HK':
        return 'Hong Kong (HK)'
      case 'US':
        return 'United States (US)'
      case 'JP':
        return 'Japan (JP)'
      case 'KR':
        return 'South Korea (KR)'
      case 'OTHER':
        return 'Other Markets'
    }
  }
  switch (market) {
    case 'CN_A':
      return 'A股及境内基金 (CN_A)'
    case 'HK':
      return '港股 (HK)'
    case 'US':
      return '美股 (US)'
    case 'JP':
      return '日股 (JP)'
    case 'KR':
      return '韩股 (KR)'
    case 'OTHER':
      return '其他市场 (OTHER)'
  }
}

// ---------------------------------------------------------------------------
// Internal Normalization of Transactions & Holdings
// ---------------------------------------------------------------------------

interface NormalizedTx {
  txId: string
  originalIndex: number
  date: string
  utcDay: number
  seqInDay: number
  type: CanonicalTxType
  marketGroup: AnnualReportMarketGroup
  canonicalSymbol: string
  assetId?: string
  currency: CurrencyCode
  quantity: number
  grossLocalMinor: number
  grossBaseMinor: number
  feeLocalMinor: number
  feeBaseMinor: number
  taxLocalMinor: number
  taxBaseMinor: number
  fxRate: number | null
  isRebalanceTrade: boolean
}

function resolveTxGrossLocalMinor(tx: AnnualAttributionTransactionInput): number {
  if (tx.amountLocalMinor !== undefined && Number.isFinite(tx.amountLocalMinor)) {
    return roundMinor(tx.amountLocalMinor)
  }
  if (
    tx.quantity !== undefined &&
    tx.unitPriceLocal !== undefined &&
    Number.isFinite(tx.quantity) &&
    Number.isFinite(tx.unitPriceLocal)
  ) {
    const factor = currencyMinorFactor(tx.currency)
    return roundMinor(tx.quantity * tx.unitPriceLocal * factor)
  }
  return 0
}

function extractMissingCurrencyFromPair(
  pair: string,
  baseCurrency: CurrencyCode
): string | null {
  const trimmed = pair.trim().toUpperCase()
  if (!trimmed) return null
  if (trimmed.includes('/')) {
    const [left, right] = trimmed.split('/').map((part) => part.trim())
    if (left && left !== baseCurrency) return left
    if (right && right !== baseCurrency) return right
    return null
  }
  return trimmed !== baseCurrency ? trimmed : null
}

function resolveCurrencyFxMap(
  baseCurrency: CurrencyCode,
  startHoldings: readonly AnnualAttributionHoldingInput[],
  endHoldings: readonly AnnualAttributionHoldingInput[],
  snapshots: readonly AnnualAttributionSnapshotInput[],
  transactions: readonly AnnualAttributionTransactionInput[],
  explicitStartFx: Readonly<Partial<Record<CurrencyCode, number>>> | undefined,
  explicitEndFx: Readonly<Partial<Record<CurrencyCode, number>>> | undefined,
  startBaselineDate: string,
  periodStartDate: string,
  periodEndDate: string
): {
  startFx: Map<CurrencyCode, number>
  endFx: Map<CurrencyCode, number>
  txEarliestFx: Map<CurrencyCode, number>
  txLatestFx: Map<CurrencyCode, number>
} {
  const startFx = new Map<CurrencyCode, number>()
  const endFx = new Map<CurrencyCode, number>()
  const txEarliestFx = new Map<CurrencyCode, number>()
  const txLatestFx = new Map<CurrencyCode, number>()
  startFx.set(baseCurrency, 1)
  endFx.set(baseCurrency, 1)

  if (explicitStartFx) {
    for (const [k, v] of Object.entries(explicitStartFx)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        startFx.set(k as CurrencyCode, v)
      }
    }
  }
  if (explicitEndFx) {
    for (const [k, v] of Object.entries(explicitEndFx)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        endFx.set(k as CurrencyCode, v)
      }
    }
  }

  for (const h of startHoldings) {
    if (
      h.currency !== baseCurrency &&
      !h.missingFx &&
      !startFx.has(h.currency) &&
      h.fxRate !== undefined &&
      Number.isFinite(h.fxRate) &&
      h.fxRate > 0
    ) {
      startFx.set(h.currency, h.fxRate)
    }
  }
  for (const h of endHoldings) {
    if (
      h.currency !== baseCurrency &&
      !h.missingFx &&
      !endFx.has(h.currency) &&
      h.fxRate !== undefined &&
      Number.isFinite(h.fxRate) &&
      h.fxRate > 0
    ) {
      endFx.set(h.currency, h.fxRate)
    }
  }

  // Fallback strictly from point-in-time snapshot FX rates (no lookahead across start/end!)
  const sortedSnaps = snapshots
    .filter((s) => isValidIsoDate(s.date))
    .map((s) => ({ ...s, date: normalizeIsoDate(s.date) }))
    .sort((a, b) => a.date.localeCompare(b.date))

  const startCutDate = startBaselineDate > periodStartDate ? startBaselineDate : periodStartDate
  for (const s of sortedSnaps) {
    if (!s.fxRates) continue
    for (const [k, v] of Object.entries(s.fxRates)) {
      const cur = k as CurrencyCode
      if (cur === baseCurrency || typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      if (s.date <= startCutDate && !explicitStartFx?.[cur]) {
        startFx.set(cur, v)
      }
      if (s.date <= periodEndDate && !explicitEndFx?.[cur]) {
        endFx.set(cur, v)
      }
    }
  }

  // Track earliest/latest valid transaction FX rates inside history up to periodEndDate
  // (used for mid-period-only currencies without fabricating missing start/end holding FX)
  const sortedTx = transactions
    .filter((t) => isValidIsoDate(t.date))
    .map((t) => ({ ...t, date: normalizeIsoDate(t.date) }))
    .sort((a, b) => a.date.localeCompare(b.date))

  for (const tx of sortedTx) {
    if (
      tx.currency === baseCurrency ||
      tx.fxMissing ||
      tx.fxRate === undefined ||
      !Number.isFinite(tx.fxRate) ||
      tx.fxRate <= 0
    ) {
      continue
    }
    if (tx.date >= periodStartDate && tx.date <= periodEndDate) {
      if (!txEarliestFx.has(tx.currency)) {
        txEarliestFx.set(tx.currency, tx.fxRate)
      }
      txLatestFx.set(tx.currency, tx.fxRate)
    } else if (tx.date <= startCutDate) {
      if (!txEarliestFx.has(tx.currency)) {
        txEarliestFx.set(tx.currency, tx.fxRate)
      }
    }
  }

  return { startFx, endFx, txEarliestFx, txLatestFx }
}

interface ResolvedHolding {
  key: string
  marketGroup: AnnualReportMarketGroup
  canonicalSymbol: string
  rawSymbol: string
  assetId?: string
  currency: CurrencyCode
  isCash: boolean
  localMinor: number
  baseMinor: number
  fxRate: number | null
  missingPrice: boolean
  missingFx: boolean
}

function resolveHoldingsList(
  holdings: readonly AnnualAttributionHoldingInput[],
  baseCurrency: CurrencyCode,
  fxFallbackMap: ReadonlyMap<CurrencyCode, number>
): ResolvedHolding[] {
  const out: ResolvedHolding[] = []
  for (const h of holdings) {
    const isCash = h.isCash === true || h.assetClass === 'cash'
    const marketGroup = normalizeAnnualReportMarketGroup(h.market)
    const canonicalSymbol = isCash
      ? h.symbol.trim().toUpperCase()
      : canonicalizeSymbolForGroup(h.symbol, h.market)

    const fxRate: number | null =
      h.currency === baseCurrency
        ? 1
        : h.missingFx === true
          ? null
          : h.fxRate !== undefined && Number.isFinite(h.fxRate) && h.fxRate > 0
            ? h.fxRate
            : (fxFallbackMap.get(h.currency) ?? null)

    const missingPrice = !isCash && h.missingPrice === true
    let localMinor: number
    if (h.marketValueLocalMinor !== undefined && Number.isFinite(h.marketValueLocalMinor)) {
      localMinor = roundMinor(h.marketValueLocalMinor)
    } else if (
      h.quantity !== undefined &&
      h.localPrice !== undefined &&
      Number.isFinite(h.quantity) &&
      Number.isFinite(h.localPrice)
    ) {
      localMinor = roundMinor(h.quantity * h.localPrice * currencyMinorFactor(h.currency))
    } else if (h.marketValueBaseMinor !== undefined && Number.isFinite(h.marketValueBaseMinor)) {
      const fromFactor = currencyMinorFactor(h.currency)
      const toFactor = currencyMinorFactor(baseCurrency)
      localMinor =
        h.currency === baseCurrency
          ? roundMinor(h.marketValueBaseMinor)
          : fxRate !== null && fxRate > 0
            ? roundMinor((h.marketValueBaseMinor / fxRate) * (fromFactor / toFactor))
            : 0
    } else {
      localMinor = 0
    }

    const hasNonZeroExposure =
      localMinor !== 0 ||
      (h.quantity !== undefined && Number.isFinite(h.quantity) && h.quantity > 0) ||
      (h.marketValueBaseMinor !== undefined &&
        Number.isFinite(h.marketValueBaseMinor) &&
        h.marketValueBaseMinor !== 0)

    const missingFx =
      h.currency !== baseCurrency &&
      (h.missingFx === true || (fxRate === null && hasNonZeroExposure))

    const baseMinor = missingFx || missingPrice
      ? 0
      : h.marketValueBaseMinor !== undefined && Number.isFinite(h.marketValueBaseMinor)
        ? roundMinor(h.marketValueBaseMinor)
        : fxRate !== null
          ? convertLocalToBaseMinor(localMinor, h.currency, baseCurrency, fxRate)
          : 0

    out.push({
      key: buildHoldingMatchKey(marketGroup, canonicalSymbol, h.currency, isCash, h.assetId),
      marketGroup,
      canonicalSymbol,
      rawSymbol: h.symbol,
      assetId: h.assetId,
      currency: h.currency,
      isCash,
      localMinor,
      baseMinor,
      fxRate,
      missingPrice,
      missingFx
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// 1. Annual Portfolio Return Attribution + FIFO Realized P&L + Wash Sale Engine
// ---------------------------------------------------------------------------

function resolvePeriodBounds(
  period: AnnualAttributionPeriod,
  asOfDate: string | undefined,
  snapshots: readonly AnnualAttributionSnapshotInput[],
  transactions: readonly AnnualAttributionTransactionInput[],
  externalCashflows?: readonly AnnualAttributionExternalCashflowInput[]
): { periodStartDate: string; periodEndDate: string } {
  const allDates: string[] = []
  for (const s of snapshots) {
    if (isValidIsoDate(s.date)) allDates.push(normalizeIsoDate(s.date))
  }
  for (const t of transactions) {
    if (isValidIsoDate(t.date)) allDates.push(normalizeIsoDate(t.date))
  }
  for (const cf of externalCashflows ?? []) {
    if (isValidIsoDate(cf.date)) allDates.push(normalizeIsoDate(cf.date))
  }
  allDates.sort()

  const normalizedAsOf = asOfDate && isValidIsoDate(asOfDate) ? normalizeIsoDate(asOfDate) : null
  const earliestDataDate = allDates.length > 0 ? allDates[0] : null
  const latestDataDate = allDates.length > 0 ? allDates[allDates.length - 1] : null

  if (typeof period === 'number') {
    const yearInt = Math.trunc(period)
    const start = `${String(yearInt).padStart(4, '0')}-01-01`
    const yearEnd = `${String(yearInt).padStart(4, '0')}-12-31`
    const end =
      normalizedAsOf && normalizedAsOf >= start && normalizedAsOf <= yearEnd
        ? normalizedAsOf
        : yearEnd
    return { periodStartDate: start, periodEndDate: end }
  }

  if (period === 'trailing_12m') {
    const end = normalizedAsOf ?? latestDataDate ?? '1970-01-01'
    const start = computeTrailing12mStartDate(end)
    return { periodStartDate: start, periodEndDate: end }
  }

  // 'all_time'
  const end = normalizedAsOf ?? latestDataDate ?? '1970-01-01'
  const start = earliestDataDate ?? end
  return { periodStartDate: start, periodEndDate: end }
}

function createEmptyMarketSummary(market: AnnualReportMarketGroup): MarketRealizedPnlSummary {
  return {
    market,
    realizedGainMinor: 0,
    shortTermGainMinor: 0,
    longTermGainMinor: 0,
    grossDividendsMinor: 0,
    withholdingTaxMinor: 0,
    estimatedWithholdingTaxMinor: 0,
    feesMinor: 0,
    closedLotsCount: 0
  }
}

interface FifoLot {
  buyTxId: string
  buyDate: string
  buyDay: number
  initialQty: number
  remainingQty: number
  remainingCostBaseMinor: number
}

interface UsBuyCandidate {
  txId: string
  symbol: string
  date: string
  utcDay: number
  remainingMatchQty: number
  /** UTC day on which this lot was fully closed via FIFO, or null if still open */
  fullyClosedDay: number | null
}

interface UsLossSaleRecord {
  symbol: string
  saleDate: string
  saleDay: number
  buyTxId: string
  soldQuantity: number
  realizedLossMinor: number // positive magnitude > 0
}

export function computeAnnualAttributionPure(
  input: ComputeAnnualAttributionInput
): AnnualAttributionReport {
  const baseCurrency = input.baseCurrency
  const scope: ViewScope = input.scope ?? 'investment'
  const snapshotsInput = input.snapshots ?? []
  const startHoldingsInput = input.startHoldings ?? []
  const endHoldingsInput = input.endHoldings ?? []
  const transactionsInput = input.transactions ?? []

  const usDividendWithholdingRateBps = Math.max(
    0,
    Math.min(
      10_000,
      roundMinor(input.usDividendWithholdingRateBps ?? DEFAULT_US_DIVIDEND_WITHHOLDING_RATE_BPS)
    )
  )

  const { periodStartDate, periodEndDate } = resolvePeriodBounds(
    input.year,
    input.asOfDate,
    snapshotsInput,
    transactionsInput,
    input.externalCashflows
  )

  // Track valuation completeness strictly (missing FX, missing price, snapshot breaks)
  const missingFxSet = new Set<string>()
  const missingPriceSet = new Set<string>()
  const incompleteReasonSet = new Set<string>()

  const recordMissingFx = (currency: string): void => {
    const ccy = currency.trim().toUpperCase()
    if (!ccy || ccy === baseCurrency) return
    missingFxSet.add(ccy)
    incompleteReasonSet.add(`missing_fx:${ccy}`)
  }

  const recordMissingPrice = (symbolOrId: string): void => {
    const sym = symbolOrId.trim() || 'UNKNOWN'
    missingPriceSet.add(sym)
    incompleteReasonSet.add(`missing_price:${sym}`)
  }

  for (const ccy of input.missingFxCurrencies ?? []) {
    recordMissingFx(ccy)
  }
  for (const sym of input.missingPriceSymbols ?? []) {
    recordMissingPrice(sym)
  }

  // Deduplicate & sort snapshots chronologically FIRST so start/end baselines are exact
  const snapByDate = new Map<string, AnnualAttributionSnapshotInput>()
  for (const s of snapshotsInput) {
    if (!isValidIsoDate(s.date) || !Number.isFinite(s.netWorthMinor)) continue
    const iso = normalizeIsoDate(s.date)
    const existing = snapByDate.get(iso)
    if (!existing || (s.version ?? 0) >= (existing.version ?? 0)) {
      snapByDate.set(iso, { ...s, date: iso })
    }
  }
  const allSnapshots = Array.from(snapByDate.values()).sort((a, b) => a.date.localeCompare(b.date))

  const inPeriodSnapshots = allSnapshots.filter(
    (s) => s.date >= periodStartDate && s.date <= periodEndDate
  )
  const priorSnapshots = allSnapshots.filter((s) => s.date < periodStartDate)
  const latestPriorSnapshot =
    priorSnapshots.length > 0 ? priorSnapshots[priorSnapshots.length - 1] : null

  const periodStartDay = parseIsoDateToUtcDay(periodStartDate) ?? 0
  const latestPriorDay = latestPriorSnapshot ? parseIsoDateToUtcDay(latestPriorSnapshot.date) : null
  const hasExactStartDateSnapshot =
    inPeriodSnapshots.length > 0 && inPeriodSnapshots[0].date === periodStartDate

  const usePriorBaseline =
    input.year !== 'all_time' &&
    latestPriorSnapshot !== null &&
    latestPriorDay !== null &&
    (!hasExactStartDateSnapshot || periodStartDay - latestPriorDay <= 10)

  const activeSnapshots: AnnualAttributionSnapshotInput[] = usePriorBaseline
    ? [latestPriorSnapshot, ...inPeriodSnapshots]
    : [...inPeriodSnapshots]

  const startSnapshot = activeSnapshots.length > 0 ? activeSnapshots[0] : null
  const endSnapshot = activeSnapshots.length > 0 ? activeSnapshots[activeSnapshots.length - 1] : null
  const startBaselineDate = startSnapshot ? startSnapshot.date : periodStartDate

  // Propagate missing FX, missing price, and valuation break flags from EVERY active snapshot
  for (const snap of activeSnapshots) {
    if (snap.missingPrice || (snap.missingAssets && snap.missingAssets.length > 0)) {
      if (snap.missingAssets && snap.missingAssets.length > 0) {
        for (const assetSym of snap.missingAssets) {
          recordMissingPrice(assetSym)
        }
      } else {
        incompleteReasonSet.add('snapshot_break:missing_price')
      }
    }
    if (snap.missingFx || (snap.missingFxPairs && snap.missingFxPairs.length > 0)) {
      if (snap.missingFxPairs && snap.missingFxPairs.length > 0) {
        for (const pair of snap.missingFxPairs) {
          const ccy = extractMissingCurrencyFromPair(pair, baseCurrency)
          if (ccy) recordMissingFx(ccy)
          else incompleteReasonSet.add('snapshot_break:missing_fx')
        }
      } else {
        incompleteReasonSet.add('snapshot_break:missing_fx')
      }
    }
    if (snap.valuationBreakReason) {
      incompleteReasonSet.add(`snapshot_break:${snap.valuationBreakReason}`)
    }
  }

  // Resolve currency start/end FX rates without silent 1:1 or cross-endpoint lookahead fallback
  const { startFx, endFx, txEarliestFx, txLatestFx } = resolveCurrencyFxMap(
    baseCurrency,
    startHoldingsInput,
    endHoldingsInput,
    snapshotsInput,
    transactionsInput,
    input.startFxRates,
    input.endFxRates,
    startBaselineDate,
    periodStartDate,
    periodEndDate
  )

  const midpointFx = (currency: CurrencyCode): number | null => {
    if (currency === baseCurrency) return 1
    const s = startFx.get(currency) ?? txEarliestFx.get(currency)
    const e = endFx.get(currency) ?? txLatestFx.get(currency)
    if (s !== undefined && e !== undefined) return (s + e) / 2
    return s ?? e ?? null
  }

  // Normalize & chronologically sort ALL transactions across full history
  const normalizedTxs: NormalizedTx[] = []
  for (let idx = 0; idx < transactionsInput.length; idx += 1) {
    const raw = transactionsInput[idx]
    if (!isValidIsoDate(raw.date)) continue
    const isoDate = normalizeIsoDate(raw.date)
    const utcDay = parseIsoDateToUtcDay(isoDate)
    if (utcDay === null) continue

    const type = normalizeTxType(raw.type)
    const marketGroup = normalizeAnnualReportMarketGroup(raw.market)
    const canonicalSymbol = canonicalizeSymbolForGroup(raw.symbol, raw.market)
    const fxRate: number | null =
      raw.currency === baseCurrency
        ? 1
        : raw.fxMissing === true
          ? null
          : raw.fxRate !== undefined && Number.isFinite(raw.fxRate) && raw.fxRate > 0
            ? raw.fxRate
            : midpointFx(raw.currency)

    const grossLocalMinor = resolveTxGrossLocalMinor(raw)
    const feeLocalMinor = Math.max(0, roundMinor(raw.feeLocalMinor ?? 0))
    const taxLocalMinor = roundMinor(raw.taxLocalMinor ?? 0)

    const inPeriodForFx = isoDate >= periodStartDate && isoDate <= periodEndDate
    const needsFxConversion =
      raw.currency !== baseCurrency &&
      ((raw.amountBaseMinor === undefined && grossLocalMinor !== 0) ||
        (raw.feeBaseMinor === undefined && feeLocalMinor !== 0) ||
        (raw.taxBaseMinor === undefined && taxLocalMinor !== 0))

    if (
      inPeriodForFx &&
      raw.currency !== baseCurrency &&
      (raw.fxMissing === true || (fxRate === null && needsFxConversion))
    ) {
      recordMissingFx(raw.currency)
    }

    const effectiveRate = fxRate ?? 0
    const grossBaseMinor =
      raw.amountBaseMinor !== undefined && Number.isFinite(raw.amountBaseMinor)
        ? roundMinor(raw.amountBaseMinor)
        : fxRate !== null
          ? convertLocalToBaseMinor(grossLocalMinor, raw.currency, baseCurrency, effectiveRate)
          : 0

    const feeBaseMinor =
      raw.feeBaseMinor !== undefined && Number.isFinite(raw.feeBaseMinor)
        ? Math.max(0, roundMinor(raw.feeBaseMinor))
        : fxRate !== null
          ? convertLocalToBaseMinor(feeLocalMinor, raw.currency, baseCurrency, effectiveRate)
          : 0

    const taxBaseMinor =
      raw.taxBaseMinor !== undefined && Number.isFinite(raw.taxBaseMinor)
        ? roundMinor(raw.taxBaseMinor)
        : fxRate !== null
          ? convertLocalToBaseMinor(taxLocalMinor, raw.currency, baseCurrency, effectiveRate)
          : 0

    normalizedTxs.push({
      txId: raw.id && raw.id.trim().length > 0 ? raw.id.trim() : `tx_${idx}`,
      originalIndex: idx,
      date: isoDate,
      utcDay,
      seqInDay: raw.seqInDay ?? 0,
      type,
      marketGroup,
      canonicalSymbol,
      assetId: raw.assetId,
      currency: raw.currency,
      quantity: raw.quantity !== undefined && Number.isFinite(raw.quantity) ? raw.quantity : 0,
      grossLocalMinor,
      grossBaseMinor,
      feeLocalMinor,
      feeBaseMinor,
      taxLocalMinor,
      taxBaseMinor,
      fxRate,
      isRebalanceTrade: raw.isRebalanceTrade === true
    })
  }

  normalizedTxs.sort((a, b) => {
    if (a.utcDay !== b.utcDay) return a.utcDay - b.utcDay
    if (a.seqInDay !== b.seqInDay) return a.seqInDay - b.seqInDay
    const prioDiff = txTypeSortPriority(a.type) - txTypeSortPriority(b.type)
    if (prioDiff !== 0) return prioDiff
    return a.originalIndex - b.originalIndex
  })

  // Resolve holdings at start & end (NEVER silently fall back to 1:1 FX!)
  const resolvedStartHoldings = resolveHoldingsList(startHoldingsInput, baseCurrency, startFx)
  const resolvedEndHoldings = resolveHoldingsList(endHoldingsInput, baseCurrency, endFx)

  for (const h of resolvedStartHoldings) {
    if (h.missingFx) recordMissingFx(h.currency)
    if (h.missingPrice) recordMissingPrice(h.canonicalSymbol || h.rawSymbol || h.assetId || 'UNKNOWN')
  }
  for (const h of resolvedEndHoldings) {
    if (h.missingFx) recordMissingFx(h.currency)
    if (h.missingPrice) recordMissingPrice(h.canonicalSymbol || h.rawSymbol || h.assetId || 'UNKNOWN')
  }

  const holdingsStartNetWorth = resolvedStartHoldings.reduce((acc, h) => acc + h.baseMinor, 0)
  const holdingsEndNetWorth = resolvedEndHoldings.reduce((acc, h) => acc + h.baseMinor, 0)

  const startNetWorthMinor =
    activeSnapshots.length >= 2 && startSnapshot
      ? roundMinor(startSnapshot.netWorthMinor)
      : resolvedStartHoldings.length > 0
        ? roundMinor(holdingsStartNetWorth)
        : startSnapshot
          ? roundMinor(startSnapshot.netWorthMinor)
          : 0

  const endNetWorthMinor =
    activeSnapshots.length >= 2 && endSnapshot
      ? roundMinor(endSnapshot.netWorthMinor)
      : resolvedEndHoldings.length > 0
        ? roundMinor(holdingsEndNetWorth)
        : endSnapshot
          ? roundMinor(endSnapshot.netWorthMinor)
          : 0

  // -------------------------------------------------------------------------
  // Unified Audited External Cashflow Series (Shared by netExternalFlow, TWR & XIRR)
  // -------------------------------------------------------------------------
  const flowWindowStartDate = startSnapshot ? startSnapshot.date : periodStartDate
  const flowWindowEndDate = endSnapshot ? endSnapshot.date : periodEndDate
  const includeStartDateFlows =
    !startSnapshot ||
    startSnapshot.date < periodStartDate ||
    roundMinor(startSnapshot.netWorthMinor) === 0

  const isDateInFlowWindow = (isoDate: string): boolean => {
    if (isoDate > periodEndDate || isoDate > flowWindowEndDate) return false
    if (includeStartDateFlows) {
      if (startSnapshot && startSnapshot.date >= periodStartDate) {
        return isoDate >= startSnapshot.date
      }
      return isoDate >= periodStartDate
    }
    return isoDate > flowWindowStartDate
  }

  const isExternalFlowTx = (tx: NormalizedTx): boolean => {
    if (tx.type === 'DEPOSIT' || tx.type === 'WITHDRAW') return true
    if (tx.type === 'REPAYMENT') {
      // Credit-card repayment from an investment account is an outflow in 'investment' scope,
      // and an internal cash-vs-debt transfer (0 external flow) in full 'net_worth' scope.
      return scope !== 'net_worth'
    }
    return false
  }

  const signedTxExternalFlow = (tx: NormalizedTx): number =>
    tx.type === 'DEPOSIT' ? Math.abs(tx.grossBaseMinor) : -Math.abs(tx.grossBaseMinor)

  interface AuditedExternalCashflow {
    date: string
    amountBaseMinor: number
  }

  const hasExplicitSnapshotFlows = activeSnapshots.some(
    (s) => s.bodExternalCashflowMinor !== undefined || s.externalCashflowMinor !== undefined
  )

  const txExternalFlows = normalizedTxs.filter(
    (tx) => isExternalFlowTx(tx) && isDateInFlowWindow(tx.date)
  )

  let auditedExternalFlows: AuditedExternalCashflow[] = []
  let hasAuthoritativeLedgerFlows = false

  if (input.externalCashflows !== undefined) {
    hasAuthoritativeLedgerFlows = true
    for (const cf of input.externalCashflows) {
      if (!isValidIsoDate(cf.date) || !Number.isFinite(cf.amountBaseMinor)) continue
      const iso = normalizeIsoDate(cf.date)
      if (!isDateInFlowWindow(iso)) continue
      const amt = roundMinor(cf.amountBaseMinor)
      if (amt !== 0) {
        auditedExternalFlows.push({ date: iso, amountBaseMinor: amt })
      }
    }
    auditedExternalFlows.sort((a, b) => a.date.localeCompare(b.date))
  } else if (txExternalFlows.length > 0) {
    hasAuthoritativeLedgerFlows = true
    for (const tx of txExternalFlows) {
      const amt = signedTxExternalFlow(tx)
      if (amt !== 0) {
        auditedExternalFlows.push({ date: tx.date, amountBaseMinor: amt })
      }
    }
  } else if (hasExplicitSnapshotFlows && activeSnapshots.length >= 2) {
    for (let i = 1; i < activeSnapshots.length; i += 1) {
      const snap = activeSnapshots[i]
      const amt = roundMinor(snap.bodExternalCashflowMinor ?? snap.externalCashflowMinor ?? 0)
      if (amt !== 0) {
        auditedExternalFlows.push({ date: snap.date, amountBaseMinor: amt })
      }
    }
  }

  let netExternalFlowMinor = 0
  for (const cf of auditedExternalFlows) {
    netExternalFlowMinor += cf.amountBaseMinor
  }
  netExternalFlowMinor = cleanZero(netExternalFlowMinor)
  const externalFlowsInPeriodCount = auditedExternalFlows.length

  // Detect unexplained discrepancy between audited ledger external flows and snapshot BOD flows
  let hasUnexplainedFlowMismatch = false
  if (hasAuthoritativeLedgerFlows && hasExplicitSnapshotFlows && activeSnapshots.length >= 2) {
    let snapshotFlowSum = 0
    for (let i = 1; i < activeSnapshots.length; i += 1) {
      snapshotFlowSum += roundMinor(
        activeSnapshots[i].bodExternalCashflowMinor ?? activeSnapshots[i].externalCashflowMinor ?? 0
      )
    }
    if (Math.abs(netExternalFlowMinor - snapshotFlowSum) > 0) {
      hasUnexplainedFlowMismatch = true
    }
  }

  // -------------------------------------------------------------------------
  // Multi-Currency FX Contribution & Per-Currency FX Breakdown
  // -------------------------------------------------------------------------
  interface CurrencyExposureAgg {
    startLocalMinor: number
    endLocalMinor: number
    startBaseMinor: number
    endBaseMinor: number
    startFxWeightedNum: number
    endFxWeightedNum: number
  }
  const exposureByCurrency = new Map<CurrencyCode, CurrencyExposureAgg>()
  const ensureCurrencyAgg = (currency: CurrencyCode): CurrencyExposureAgg => {
    let agg = exposureByCurrency.get(currency)
    if (!agg) {
      agg = {
        startLocalMinor: 0,
        endLocalMinor: 0,
        startBaseMinor: 0,
        endBaseMinor: 0,
        startFxWeightedNum: 0,
        endFxWeightedNum: 0
      }
      exposureByCurrency.set(currency, agg)
    }
    return agg
  }

  for (const h of resolvedStartHoldings) {
    if (h.currency === baseCurrency || h.missingFx || h.missingPrice || h.fxRate === null) continue
    const agg = ensureCurrencyAgg(h.currency)
    agg.startLocalMinor += h.localMinor
    agg.startBaseMinor += h.baseMinor
    agg.startFxWeightedNum += Math.abs(h.localMinor) * h.fxRate
  }

  for (const h of resolvedEndHoldings) {
    if (h.currency === baseCurrency || h.missingFx || h.missingPrice || h.fxRate === null) continue
    const agg = ensureCurrencyAgg(h.currency)
    agg.endLocalMinor += h.localMinor
    agg.endBaseMinor += h.baseMinor
    agg.endFxWeightedNum += Math.abs(h.localMinor) * h.fxRate
  }

  const fxBreakdown: FxCurrencyAttributionItem[] = []
  let fxCurrencyContributionMinor = 0

  for (const [currency, agg] of exposureByCurrency.entries()) {
    const startRate: number | null =
      Math.abs(agg.startLocalMinor) > 0
        ? agg.startFxWeightedNum / Math.abs(agg.startLocalMinor)
        : (startFx.get(currency) ?? txEarliestFx.get(currency) ?? endFx.get(currency) ?? null)
    const endRate: number | null =
      Math.abs(agg.endLocalMinor) > 0
        ? agg.endFxWeightedNum / Math.abs(agg.endLocalMinor)
        : (endFx.get(currency) ?? txLatestFx.get(currency) ?? startFx.get(currency) ?? null)

    if (startRate === null || endRate === null) {
      recordMissingFx(currency)
      continue
    }

    const avgLocal = (agg.startLocalMinor + agg.endLocalMinor) / 2
    const exposureAvgMinor = roundMinor((agg.startBaseMinor + agg.endBaseMinor) / 2)
    const exposureAvgLocalMinor = roundMinor(avgLocal)
    const scaleRatio = currencyMinorFactor(baseCurrency) / currencyMinorFactor(currency)
    const fxGainMinor = roundMinor(avgLocal * (endRate - startRate) * scaleRatio)
    const fxReturnBps =
      startRate > 0 ? cleanZero(Math.round(((endRate - startRate) / startRate) * 10_000)) : null

    fxCurrencyContributionMinor += fxGainMinor
    fxBreakdown.push({
      currency,
      exposureAvgMinor,
      exposureAvgLocalMinor,
      startFxRate: Number(startRate.toFixed(6)),
      endFxRate: Number(endRate.toFixed(6)),
      fxReturnBps,
      fxGainMinor
    })
  }

  fxBreakdown.sort((a, b) => Math.abs(b.fxGainMinor) - Math.abs(a.fxGainMinor))
  fxCurrencyContributionMinor = cleanZero(fxCurrencyContributionMinor)

  // -------------------------------------------------------------------------
  // Market Price Contribution (Local-Currency Price Gains Converted to Base)
  // -------------------------------------------------------------------------
  interface SecurityPriceBucket {
    currency: CurrencyCode
    startLocalMinor: number
    endLocalMinor: number
    netLocalTradeCostMinor: number
    tradeFxWeightedSum: number
    tradeLocalAbsSum: number
    startFxRate?: number
    endFxRate?: number
  }

  const priceBuckets = new Map<string, SecurityPriceBucket>()
  const ensurePriceBucket = (key: string, currency: CurrencyCode): SecurityPriceBucket => {
    let bucket = priceBuckets.get(key)
    if (!bucket) {
      bucket = {
        currency,
        startLocalMinor: 0,
        endLocalMinor: 0,
        netLocalTradeCostMinor: 0,
        tradeFxWeightedSum: 0,
        tradeLocalAbsSum: 0
      }
      priceBuckets.set(key, bucket)
    }
    return bucket
  }

  const unvaluedHoldingKeys = new Set<string>()
  for (const h of resolvedStartHoldings) {
    if (h.isCash) continue
    if (h.missingPrice || h.missingFx) {
      unvaluedHoldingKeys.add(h.key)
      continue
    }
    const b = ensurePriceBucket(h.key, h.currency)
    b.startLocalMinor += h.localMinor
    if (h.fxRate !== null) b.startFxRate = h.fxRate
  }

  let totalHoldingCount = 0
  let valuedHoldingCount = 0
  for (const h of resolvedEndHoldings) {
    if (h.isCash) continue
    totalHoldingCount += 1
    if (h.missingPrice || h.missingFx) {
      unvaluedHoldingKeys.add(h.key)
      continue
    }
    valuedHoldingCount += 1
    const b = ensurePriceBucket(h.key, h.currency)
    b.endLocalMinor += h.localMinor
    if (h.fxRate !== null) b.endFxRate = h.fxRate
  }

  const periodTxs = normalizedTxs.filter(
    (tx) => tx.date >= periodStartDate && tx.date <= periodEndDate
  )
  const useStrictFlowWindowForAttribution =
    activeSnapshots.length >= 2 && startSnapshot !== null && !includeStartDateFlows
  const attributionTxs = useStrictFlowWindowForAttribution
    ? periodTxs.filter((tx) => isDateInFlowWindow(tx.date))
    : periodTxs

  let unvaluedCostBasisBaseMinor = 0
  for (const tx of attributionTxs) {
    if (
      tx.type !== 'BUY' &&
      tx.type !== 'SELL' &&
      tx.type !== 'DRIP' &&
      tx.type !== 'TRANSFER_EXTERNAL'
    ) {
      continue
    }
    if (!tx.canonicalSymbol) continue
    const key = buildHoldingMatchKey(tx.marketGroup, tx.canonicalSymbol, tx.currency, false, tx.assetId)
    const absLocal = Math.abs(tx.grossLocalMinor)
    // A17 / P0-14: NEVER deduct acquisition cost of an unvalued holding against a 0 ending MV
    // (which would otherwise fabricate a -100% phantom loss equal to purchase cost!).
    if (unvaluedHoldingKeys.has(key)) {
      const fxForCost =
        tx.currency === baseCurrency
          ? 1
          : (tx.fxRate && tx.fxRate > 0 ? tx.fxRate : midpointFx(tx.currency))
      if (fxForCost !== null && fxForCost > 0) {
        const costBase = convertLocalToBaseMinor(absLocal, tx.currency, baseCurrency, fxForCost)
        unvaluedCostBasisBaseMinor += tx.type === 'SELL' ? -costBase : costBase
      }
      continue
    }
    const b = ensurePriceBucket(key, tx.currency)
    if (tx.type === 'SELL') {
      b.netLocalTradeCostMinor -= absLocal
    } else {
      b.netLocalTradeCostMinor += absLocal
    }
    if (tx.fxRate && tx.fxRate > 0 && absLocal > 0) {
      b.tradeFxWeightedSum += absLocal * tx.fxRate
      b.tradeLocalAbsSum += absLocal
    }
  }

  let marketPriceContributionMinor = 0
  for (const b of priceBuckets.values()) {
    const localPriceGain = b.endLocalMinor - b.startLocalMinor - b.netLocalTradeCostMinor
    if (localPriceGain === 0) continue

    let effectiveFx: number | null
    if (b.currency === baseCurrency) {
      effectiveFx = 1
    } else if (b.startLocalMinor === 0 && b.endLocalMinor === 0 && b.tradeLocalAbsSum > 0) {
      effectiveFx = b.tradeFxWeightedSum / b.tradeLocalAbsSum
    } else {
      const sFx = b.startFxRate ?? startFx.get(b.currency)
      const eFx = b.endFxRate ?? endFx.get(b.currency)
      effectiveFx =
        sFx !== undefined && eFx !== undefined
          ? (sFx + eFx) / 2
          : (sFx ?? eFx ?? midpointFx(b.currency))
    }

    if (effectiveFx === null || effectiveFx <= 0) {
      recordMissingFx(b.currency)
      continue
    }

    marketPriceContributionMinor += convertLocalToBaseMinor(
      localPriceGain,
      b.currency,
      baseCurrency,
      effectiveFx
    )
  }
  marketPriceContributionMinor = cleanZero(marketPriceContributionMinor)

  // -------------------------------------------------------------------------
  // Dividends/Interest, Explicit Fees/Taxes & Informational US Withholding Estimate
  // -------------------------------------------------------------------------
  const byMarketMap: Record<AnnualReportMarketGroup, MarketRealizedPnlSummary> = {
    CN_A: createEmptyMarketSummary('CN_A'),
    HK: createEmptyMarketSummary('HK'),
    US: createEmptyMarketSummary('US'),
    JP: createEmptyMarketSummary('JP'),
    KR: createEmptyMarketSummary('KR'),
    OTHER: createEmptyMarketSummary('OTHER')
  }

  // Track standalone US tax transactions in period to detect whether explicit US tax was recorded
  const explicitUsTaxTxs = periodTxs.filter(
    (tx) =>
      tx.marketGroup === 'US' &&
      (tx.type === 'TAX' || tx.type === 'DIVIDEND_TAX_ADJUSTMENT') &&
      Math.abs(tx.grossBaseMinor + tx.taxBaseMinor) > 0
  )

  const attributionTxIds = new Set(attributionTxs.map((t) => `${t.txId}:${t.originalIndex}`))
  let dividendInterestMinor = 0
  let totalExplicitFeesBaseMinor = 0
  let totalExplicitTaxBaseMinor = 0
  let estimatedUsWithholdingTaxMinor = 0

  for (const tx of periodTxs) {
    const inWaterfall = attributionTxIds.has(`${tx.txId}:${tx.originalIndex}`)
    const marketRow = byMarketMap[tx.marketGroup]

    // Explicit fees attached to any transaction (BUY, SELL, DIVIDEND, FEE, etc.)
    if (tx.feeBaseMinor > 0) {
      if (inWaterfall) totalExplicitFeesBaseMinor += tx.feeBaseMinor
      marketRow.feesMinor += tx.feeBaseMinor
    }

    // Explicit tax attached to a non-TAX transaction (e.g. taxLocalMinor on DIVIDEND or SELL)
    if (tx.type !== 'TAX' && tx.type !== 'DIVIDEND_TAX_ADJUSTMENT' && tx.taxBaseMinor !== 0) {
      if (inWaterfall) totalExplicitTaxBaseMinor += tx.taxBaseMinor
      marketRow.withholdingTaxMinor += Math.max(0, tx.taxBaseMinor)
    }

    if (tx.type === 'DIVIDEND') {
      const grossDiv = Math.abs(tx.grossBaseMinor)
      if (inWaterfall) dividendInterestMinor += grossDiv
      marketRow.grossDividendsMinor += grossDiv

      if (tx.marketGroup === 'US' && grossDiv > 0) {
        const hasInlineTax = tx.taxBaseMinor > 0 || tx.taxLocalMinor > 0
        const hasMatchingStandaloneUsTax = explicitUsTaxTxs.some((taxTx) => {
          const dayDiff = Math.abs(taxTx.utcDay - tx.utcDay)
          if (dayDiff > 5) return false
          if (tx.canonicalSymbol && taxTx.canonicalSymbol) {
            return tx.canonicalSymbol === taxTx.canonicalSymbol
          }
          return true
        })
        if (!hasInlineTax && !hasMatchingStandaloneUsTax && usDividendWithholdingRateBps > 0) {
          const estTax = roundMinor((grossDiv * usDividendWithholdingRateBps) / 10_000)
          estimatedUsWithholdingTaxMinor += estTax
          marketRow.estimatedWithholdingTaxMinor += estTax
        }
      }
    } else if (tx.type === 'INTEREST') {
      const grossInt = Math.abs(tx.grossBaseMinor)
      if (inWaterfall) dividendInterestMinor += grossInt
    } else if (tx.type === 'FEE') {
      const standaloneFee = Math.abs(tx.grossBaseMinor)
      if (inWaterfall) totalExplicitFeesBaseMinor += standaloneFee
      marketRow.feesMinor += standaloneFee
    } else if (tx.type === 'TAX') {
      const standaloneTax = Math.abs(tx.grossBaseMinor) + Math.max(0, tx.taxBaseMinor)
      if (inWaterfall) totalExplicitTaxBaseMinor += standaloneTax
      marketRow.withholdingTaxMinor += standaloneTax
    } else if (tx.type === 'DIVIDEND_TAX_ADJUSTMENT') {
      // Signed adjustment: positive = extra tax withheld, negative = tax refund
      const adjTax = tx.grossBaseMinor + tx.taxBaseMinor
      if (inWaterfall) totalExplicitTaxBaseMinor += adjTax
      marketRow.withholdingTaxMinor = Math.max(0, marketRow.withholdingTaxMinor + adjTax)
    }
  }

  dividendInterestMinor = cleanZero(dividendInterestMinor)
  // Fees & explicit withholding taxes represented as negative drag (<= 0 unless net tax refund)
  const feesAndWithholdingTaxMinor = cleanZero(
    -(totalExplicitFeesBaseMinor + totalExplicitTaxBaseMinor)
  )

  // -------------------------------------------------------------------------
  // TWR, XIRR, Same-Period MWR & Timing/Cashflow Gap (Shared Audited Flows)
  // -------------------------------------------------------------------------
  let twrRaw: number | null = null
  let twrBps: number | null = null
  let xirrRaw: number | null = null
  let xirrBps: number | null = null
  let periodMwrBps: number | null = null
  let timingCashflowGapBps: number | null = null

  if (activeSnapshots.length >= 2 && startSnapshot && endSnapshot) {
    // Build PortfolioSnapshotRecord[] for Gildstep's hardened BOD TWR engine
    // using the SINGLE unified auditedExternalFlows series and preserving full valuation audits!
    const twrRecords: PortfolioSnapshotRecord[] = activeSnapshots.map((snap, idx) => {
      let bodFlow = 0
      if (idx > 0) {
        const prevDate = activeSnapshots[idx - 1].date
        for (const cf of auditedExternalFlows) {
          if (cf.date > prevDate && cf.date <= snap.date) {
            bodFlow += cf.amountBaseMinor
          }
        }
      }

      const auditObj: Record<string, unknown> = {}
      if (snap.missingPrice) auditObj.missingPrice = true
      if (snap.missingFx) auditObj.missingFx = true
      if (snap.missingAssets && snap.missingAssets.length > 0) {
        auditObj.missingAssets = snap.missingAssets
      }
      if (snap.missingFxPairs && snap.missingFxPairs.length > 0) {
        auditObj.missingFxPairs = snap.missingFxPairs
      }
      if (snap.valuationBreakReason) {
        auditObj.breakReason = snap.valuationBreakReason
      }
      const valuationAuditJson =
        Object.keys(auditObj).length > 0 ? JSON.stringify(auditObj) : null

      return {
        id: `annual_snap_${idx}`,
        scope,
        groupScopeKey: 'ALL',
        snapshotDate: snap.date,
        baseCurrency,
        version: snap.version ?? 1,
        valuationAsOf: `${snap.date}T00:00:00.000Z`,
        totalAssetsMinor: roundMinor(snap.totalAssetsMinor ?? snap.netWorthMinor),
        totalLiabilitiesMinor: 0,
        netWorthMinor: roundMinor(snap.netWorthMinor),
        bodExternalCashflowMinor: cleanZero(bodFlow),
        navUnitMicros: null,
        recalcDirty: false,
        valuationAuditJson
      }
    })

    const twrRes = computeForwardTwrSeries(twrRecords)
    if (twrRes.hasBreaks) {
      for (const pt of twrRes.points) {
        if (
          pt.breakReason &&
          pt.breakReason !== 'negative_valuation' &&
          pt.breakReason !== 'non_positive_denominator'
        ) {
          incompleteReasonSet.add(`snapshot_break:${pt.breakReason}`)
        }
      }
    } else if (twrRes.cumulativeTwr !== null && Number.isFinite(twrRes.cumulativeTwr)) {
      twrRaw = twrRes.cumulativeTwr
      twrBps = cleanZero(Math.round(twrRes.cumulativeTwr * 10_000))
    }

    // Build investor-perspective XIRR cashflows from the EXACT SAME auditedExternalFlows series:
    // Opening portfolio value at startSnapshot.date is an initial investment (-startNetWorthMinor).
    // Subsequent external flows: inflow (+flow) => investor outflow (-flow); outflow (-flow) => investor inflow (+|flow|).
    // Ending portfolio value at endSnapshot.date is passed as endingValueMinor (+endNetWorthMinor).
    const xirrFlows: XirrCashflow[] = []
    if (startNetWorthMinor !== 0) {
      xirrFlows.push({
        date: startSnapshot.date,
        amountMinor: -startNetWorthMinor
      })
    }

    for (const cf of auditedExternalFlows) {
      if (cf.amountBaseMinor !== 0) {
        xirrFlows.push({
          date: cf.date,
          amountMinor: -cf.amountBaseMinor
        })
      }
    }

    const xirrRes = computeXirr(xirrFlows, endSnapshot.date, endNetWorthMinor)
    if (xirrRes.status === 'ok' && xirrRes.rate !== null && Number.isFinite(xirrRes.rate)) {
      xirrRaw = xirrRes.rate
      xirrBps = cleanZero(Math.round(xirrRes.rate * 10_000))
    }
  }

  const missingFxCurrencies = Array.from(missingFxSet).sort()
  const missingPriceSymbols = Array.from(missingPriceSet).sort()
  const incompleteReasons = Array.from(incompleteReasonSet).sort()
  const valuationIncomplete =
    incompleteReasons.length > 0 ||
    missingFxCurrencies.length > 0 ||
    missingPriceSymbols.length > 0

  if (valuationIncomplete) {
    // Enforce Overview TWR break discipline: incomplete valuation NEVER publishes fabricated returns!
    twrBps = null
    xirrBps = null
    periodMwrBps = null
    timingCashflowGapBps = null
  } else if (twrRaw !== null && twrBps !== null && xirrRaw !== null && xirrBps !== null && startSnapshot && endSnapshot) {
    const startDay = parseIsoDateToUtcDay(startSnapshot.date)
    const endDay = parseIsoDateToUtcDay(endSnapshot.date)
    const spanDays = startDay !== null && endDay !== null ? Math.max(0, endDay - startDay) : 0

    if (externalFlowsInPeriodCount === 0) {
      // Zero external cashflows cannot produce timing alpha; period MWR equals TWR identically.
      periodMwrBps = twrBps
      timingCashflowGapBps = 0
    } else if (spanDays > 0 && 1 + xirrRaw > 0) {
      const periodMwr = Math.pow(1 + xirrRaw, spanDays / 365) - 1
      if (Number.isFinite(periodMwr)) {
        periodMwrBps = cleanZero(Math.round(periodMwr * 10_000))
        timingCashflowGapBps = cleanZero(Math.round((periodMwr - twrRaw) * 10_000))
      }
    }
  }

  // -------------------------------------------------------------------------
  // Honest Reconciliation Waterfall Identity (A17 / P0-14 phantom-loss elimination)
  // -------------------------------------------------------------------------
  const hasMissingPrices = missingPriceSymbols.length > 0
  const hasMissingFx = missingFxCurrencies.length > 0
  const attributedSubtotalMinor = cleanZero(
    marketPriceContributionMinor +
      fxCurrencyContributionMinor +
      dividendInterestMinor +
      feesAndWithholdingTaxMinor
  )
  // When unvalued holdings drop out of endNetWorthMinor while their purchase cost was spent,
  // do NOT fabricate a phantom loss equal to `-purchaseCost` on totalGainMinor!
  const totalGainMinor =
    valuationIncomplete && unvaluedHoldingKeys.size > 0
      ? attributedSubtotalMinor
      : cleanZero(endNetWorthMinor - startNetWorthMinor - netExternalFlowMinor)
  const reconciliationResidualMinor = cleanZero(totalGainMinor - attributedSubtotalMinor)
  const endingMarketValueBase = valuationIncomplete ? null : endNetWorthMinor
  const totalReturnBase = valuationIncomplete ? null : totalGainMinor
  const returnPct = valuationIncomplete || twrBps === null ? null : twrBps / 10_000
  const arithmeticBalanced =
    marketPriceContributionMinor +
      fxCurrencyContributionMinor +
      dividendInterestMinor +
      feesAndWithholdingTaxMinor +
      reconciliationResidualMinor ===
    totalGainMinor
  const residualToleranceMinor = Math.max(
    50,
    Math.round(Math.max(Math.abs(startNetWorthMinor), Math.abs(endNetWorthMinor), 1) * 0.002)
  )
  const economicallyExplained =
    !valuationIncomplete &&
    Math.abs(reconciliationResidualMinor) <= residualToleranceMinor &&
    !hasUnexplainedFlowMismatch
  const reconcilesExactly = arithmeticBalanced && economicallyExplained && !valuationIncomplete

  // -------------------------------------------------------------------------
  // 2. Exact FIFO Realized P&L Across Full History + US 30-Day Wash Sale Detector
  // -------------------------------------------------------------------------
  const lotsByKey = new Map<string, FifoLot[]>()
  const closedLots: ClosedFifoLotDetail[] = []
  const usLossSalesInPeriod: UsLossSaleRecord[] = []
  const usBuyCandidates: UsBuyCandidate[] = []
  let unmatchedSellLotsCount = 0

  // Pre-collect all US BUY/DRIP replacement candidates across full history (catching pre-year & post-year buys!)
  const usBuyCandidateByTxId = new Map<string, UsBuyCandidate>()
  for (const tx of normalizedTxs) {
    if (
      tx.marketGroup === 'US' &&
      (tx.type === 'BUY' || tx.type === 'DRIP') &&
      tx.canonicalSymbol &&
      tx.quantity > 0
    ) {
      const candidate: UsBuyCandidate = {
        txId: tx.txId,
        symbol: tx.canonicalSymbol,
        date: tx.date,
        utcDay: tx.utcDay,
        remainingMatchQty: tx.quantity,
        fullyClosedDay: null
      }
      usBuyCandidates.push(candidate)
      usBuyCandidateByTxId.set(tx.txId, candidate)
    }
  }

  for (const tx of normalizedTxs) {
    if (!tx.canonicalSymbol) continue
    const lotKey = `${tx.marketGroup}:${tx.canonicalSymbol}`

    if (
      tx.type === 'BUY' ||
      tx.type === 'DRIP' ||
      tx.type === 'OPENING_POSITION' ||
      tx.type === 'TRANSFER_EXTERNAL'
    ) {
      if (tx.quantity <= 0) continue
      const costBaseMinor = Math.abs(tx.grossBaseMinor) + tx.feeBaseMinor
      const queue = lotsByKey.get(lotKey) ?? []
      queue.push({
        buyTxId: tx.txId,
        buyDate: tx.date,
        buyDay: tx.utcDay,
        initialQty: tx.quantity,
        remainingQty: tx.quantity,
        remainingCostBaseMinor: costBaseMinor
      })
      lotsByKey.set(lotKey, queue)
    } else if (tx.type === 'SPLIT') {
      if (tx.quantity <= 0) continue
      const queue = lotsByKey.get(lotKey)
      if (!queue) continue
      for (const lot of queue) {
        lot.initialQty *= tx.quantity
        lot.remainingQty *= tx.quantity
      }
    } else if (tx.type === 'SELL') {
      if (tx.quantity <= 0) continue
      const queue = lotsByKey.get(lotKey) ?? []
      const inSelectedPeriod = tx.date >= periodStartDate && tx.date <= periodEndDate
      const totalNetProceedsBaseMinor = Math.abs(tx.grossBaseMinor) - tx.feeBaseMinor

      let remainingSellQty = tx.quantity
      let remainingProceedsMinor = totalNetProceedsBaseMinor
      const eps = 1e-10

      while (remainingSellQty > eps && queue.length > 0) {
        const lot = queue[0]
        const takeQty = Math.min(remainingSellQty, lot.remainingQty)
        const consumesWholeLot = takeQty >= lot.remainingQty - eps
        const finishesSell = takeQty >= remainingSellQty - eps

        const allocatedCostBaseMinor = consumesWholeLot
          ? lot.remainingCostBaseMinor
          : roundMinor(lot.remainingCostBaseMinor * (takeQty / lot.remainingQty))

        const allocatedProceedsBaseMinor = finishesSell
          ? remainingProceedsMinor
          : roundMinor(remainingProceedsMinor * (takeQty / remainingSellQty))

        const gainBaseMinor = cleanZero(allocatedProceedsBaseMinor - allocatedCostBaseMinor)
        const holdingDays = Math.max(0, tx.utcDay - lot.buyDay)
        const term: 'short_term' | 'long_term' = holdingDays > 365 ? 'long_term' : 'short_term'

        if (consumesWholeLot) {
          queue.shift()
          const buyCand = usBuyCandidateByTxId.get(lot.buyTxId)
          if (buyCand && buyCand.fullyClosedDay === null) {
            buyCand.fullyClosedDay = tx.utcDay
          }
        } else {
          lot.remainingQty -= takeQty
          lot.remainingCostBaseMinor -= allocatedCostBaseMinor
        }

        remainingSellQty -= takeQty
        remainingProceedsMinor -= allocatedProceedsBaseMinor

        if (inSelectedPeriod) {
          const marketRow = byMarketMap[tx.marketGroup]
          marketRow.realizedGainMinor = cleanZero(marketRow.realizedGainMinor + gainBaseMinor)
          if (term === 'long_term') {
            marketRow.longTermGainMinor = cleanZero(marketRow.longTermGainMinor + gainBaseMinor)
          } else {
            marketRow.shortTermGainMinor = cleanZero(marketRow.shortTermGainMinor + gainBaseMinor)
          }
          marketRow.closedLotsCount += 1

          closedLots.push({
            market: tx.marketGroup,
            symbol: tx.canonicalSymbol,
            buyDate: lot.buyDate,
            saleDate: tx.date,
            holdingDays,
            term,
            quantity: Number(takeQty.toFixed(8)),
            costBasisBaseMinor: allocatedCostBaseMinor,
            netProceedsBaseMinor: allocatedProceedsBaseMinor,
            gainBaseMinor
          })

          if (tx.marketGroup === 'US' && gainBaseMinor < 0) {
            usLossSalesInPeriod.push({
              symbol: tx.canonicalSymbol,
              saleDate: tx.date,
              saleDay: tx.utcDay,
              buyTxId: lot.buyTxId,
              soldQuantity: takeQty,
              realizedLossMinor: Math.abs(gainBaseMinor)
            })
          }
        }
      }

      if (remainingSellQty > eps && inSelectedPeriod) {
        unmatchedSellLotsCount += 1
      }
    }
  }

  // US 30-Day Wash Sale Flag Detector:
  // For every US sell lot realizing a net loss (gainMinor < 0), scan US buys of the same
  // canonical symbol within [-30, +30] calendar days (excluding the original lot's own purchase).
  const washSaleFlags: WashSaleFlag[] = []
  const epsQty = 1e-10

  for (const lossSale of usLossSalesInPeriod) {
    let uncoveredLossQty = lossSale.soldQuantity
    let remainingDisallowedCapMinor = lossSale.realizedLossMinor

    // Collect replacement candidates within [-30, +30] calendar days, excluding original lot's buyTxId
    // and excluding pre-sale buys that were already completely disposed of strictly before saleDay.
    const matchingBuys = usBuyCandidates
      .filter((cand) => {
        if (cand.symbol !== lossSale.symbol) return false
        if (cand.txId === lossSale.buyTxId) return false
        if (cand.remainingMatchQty <= epsQty) return false
        if (
          cand.utcDay < lossSale.saleDay &&
          cand.fullyClosedDay !== null &&
          cand.fullyClosedDay < lossSale.saleDay
        ) {
          return false
        }
        const delta = cand.utcDay - lossSale.saleDay
        return Math.abs(delta) <= US_WASH_SALE_WINDOW_DAYS
      })
      .sort((a, b) => {
        if (a.utcDay !== b.utcDay) return a.utcDay - b.utcDay
        return a.txId.localeCompare(b.txId)
      })

    for (const buy of matchingBuys) {
      if (uncoveredLossQty <= epsQty) break
      if (buy.remainingMatchQty <= epsQty) continue

      const affectedQty = Math.min(uncoveredLossQty, buy.remainingMatchQty)
      const isFullRemaining = affectedQty >= uncoveredLossQty - epsQty
      const rawDisallowed = roundMinor(
        lossSale.realizedLossMinor * (affectedQty / lossSale.soldQuantity)
      )
      const estimatedDisallowedLossMinor = isFullRemaining
        ? remainingDisallowedCapMinor
        : Math.min(remainingDisallowedCapMinor, rawDisallowed)

      const daysApart = cleanZero(buy.utcDay - lossSale.saleDay)
      const windowDirection: WashSaleFlag['windowDirection'] =
        daysApart < 0 ? 'pre_sale' : daysApart > 0 ? 'post_sale' : 'same_day'

      washSaleFlags.push({
        symbol: lossSale.symbol,
        saleDate: lossSale.saleDate,
        realizedLossMinor: lossSale.realizedLossMinor,
        replacementBuyDate: buy.date,
        daysApart,
        windowDirection,
        affectedQuantity: Number(affectedQty.toFixed(8)),
        estimatedDisallowedLossMinor
      })

      buy.remainingMatchQty -= affectedQty
      uncoveredLossQty -= affectedQty
      remainingDisallowedCapMinor = Math.max(
        0,
        remainingDisallowedCapMinor - estimatedDisallowedLossMinor
      )
    }
  }

  const byMarket: MarketRealizedPnlSummary[] = []
  const totals = {
    realizedGainMinor: 0,
    shortTermGainMinor: 0,
    longTermGainMinor: 0,
    grossDividendsMinor: 0,
    withholdingTaxMinor: 0,
    estimatedWithholdingTaxMinor: 0,
    feesMinor: 0,
    closedLotsCount: 0
  }

  for (const m of ANNUAL_REPORT_MARKET_GROUPS) {
    const row = byMarketMap[m]
    totals.realizedGainMinor = cleanZero(totals.realizedGainMinor + row.realizedGainMinor)
    totals.shortTermGainMinor = cleanZero(totals.shortTermGainMinor + row.shortTermGainMinor)
    totals.longTermGainMinor = cleanZero(totals.longTermGainMinor + row.longTermGainMinor)
    totals.grossDividendsMinor += row.grossDividendsMinor
    totals.withholdingTaxMinor += row.withholdingTaxMinor
    totals.estimatedWithholdingTaxMinor += row.estimatedWithholdingTaxMinor
    totals.feesMinor += row.feesMinor
    totals.closedLotsCount += row.closedLotsCount

    if (
      row.closedLotsCount > 0 ||
      row.grossDividendsMinor !== 0 ||
      row.withholdingTaxMinor !== 0 ||
      row.estimatedWithholdingTaxMinor !== 0 ||
      row.feesMinor !== 0
    ) {
      byMarket.push(row)
    }
  }

  const taxDisclaimer = {
    zh: ANNUAL_TAX_DISCLAIMER.zh,
    en: ANNUAL_TAX_DISCLAIMER.en
  }

  const realizedPnl: RealizedPnlAndTaxSummary = {
    byMarket,
    byMarketMap,
    totals,
    closedLots,
    washSaleFlags,
    unmatchedSellLotsCount,
    taxDisclaimer
  }

  const rebalanceProgress = input.rebalanceInput
    ? computeRebalanceExecutionProgressPure(input.rebalanceInput)
    : undefined

  return {
    period: input.year,
    periodStartDate,
    periodEndDate,
    baseCurrency,
    startNetWorthMinor,
    endNetWorthMinor,
    netExternalFlowMinor,
    totalGainMinor,
    marketPriceContributionMinor,
    fxCurrencyContributionMinor,
    fxBreakdown,
    dividendInterestMinor,
    feesAndWithholdingTaxMinor,
    reconciliationResidualMinor,
    reconcilesExactly,
    arithmeticBalanced,
    economicallyExplained,
    valuedHoldingCount,
    totalHoldingCount,
    hasMissingPrices,
    hasMissingFx,
    valuedEndingMarketValueBaseMinor: endNetWorthMinor,
    unvaluedCostBasisBaseMinor: cleanZero(Math.max(0, unvaluedCostBasisBaseMinor)),
    endingMarketValueBase,
    totalReturnBase,
    returnPct,
    valuationIncomplete,
    incompleteReasons,
    missingFxCurrencies,
    missingPriceSymbols,
    usDividendWithholdingRateBps,
    estimatedUsWithholdingTaxMinor,
    twrBps,
    xirrBps,
    periodMwrBps,
    timingCashflowGapBps,
    realizedPnl,
    washSaleFlags,
    taxDisclaimer,
    ...(rebalanceProgress ? { rebalanceProgress } : {})
  }
}

// ---------------------------------------------------------------------------
// 3. Rebalance Execution Progress Tracker
// ---------------------------------------------------------------------------

function normalizeTargetEntries(
  targets: ComputeRebalanceExecutionProgressInput['targets']
): Map<string, { targetWeightBps: number; label?: string }> {
  const map = new Map<string, { targetWeightBps: number; label?: string }>()
  if (Array.isArray(targets)) {
    for (const item of targets) {
      const key = item.bucketKey.trim()
      if (!key) continue
      const existing = map.get(key)
      map.set(key, {
        targetWeightBps: (existing?.targetWeightBps ?? 0) + Math.max(0, roundMinor(item.targetWeightBps)),
        label: item.label ?? existing?.label
      })
    }
  } else {
    for (const [rawKey, weight] of Object.entries(targets)) {
      const key = rawKey.trim()
      if (!key) continue
      map.set(key, { targetWeightBps: Math.max(0, roundMinor(weight)) })
    }
  }
  return map
}

function normalizeCurrentBucketEntries(
  currentBuckets: ComputeRebalanceExecutionProgressInput['currentBuckets']
): Map<string, { valueBaseMinor: number; label?: string }> {
  const map = new Map<string, { valueBaseMinor: number; label?: string }>()
  if (Array.isArray(currentBuckets)) {
    for (const item of currentBuckets) {
      const key = item.bucketKey.trim()
      if (!key) continue
      const existing = map.get(key)
      map.set(key, {
        valueBaseMinor: (existing?.valueBaseMinor ?? 0) + roundMinor(item.valueBaseMinor),
        label: item.label ?? existing?.label
      })
    }
  } else {
    for (const [rawKey, val] of Object.entries(currentBuckets)) {
      const key = rawKey.trim()
      if (!key) continue
      map.set(key, { valueBaseMinor: roundMinor(val) })
    }
  }
  return map
}

function allocateWeightsBpsLargestRemainder(
  entries: ReadonlyArray<{ key: string; valueMinor: number }>,
  totalValueMinor: number
): Map<string, number> {
  const out = new Map<string, number>()
  if (totalValueMinor <= 0) {
    for (const e of entries) out.set(e.key, 0)
    return out
  }

  const allNonNegative = entries.every((e) => e.valueMinor >= 0)
  const sumValues = entries.reduce((acc, e) => acc + e.valueMinor, 0)

  if (!allNonNegative || sumValues !== totalValueMinor) {
    for (const e of entries) {
      out.set(e.key, cleanZero(Math.round((e.valueMinor * 10_000) / totalValueMinor)))
    }
    return out
  }

  const parts = entries.map((e, idx) => {
    const exact = (e.valueMinor * 10_000) / totalValueMinor
    const floor = Math.floor(exact)
    return { key: e.key, floor, frac: exact - floor, idx }
  })

  let assigned = 0
  for (const p of parts) {
    out.set(p.key, p.floor)
    assigned += p.floor
  }

  let leftover = 10_000 - assigned
  const ranked = [...parts].sort((a, b) => {
    if (b.frac !== a.frac) return b.frac - a.frac
    return a.idx - b.idx
  })

  let cursor = 0
  while (leftover > 0 && ranked.length > 0) {
    const item = ranked[cursor % ranked.length]
    out.set(item.key, (out.get(item.key) ?? 0) + 1)
    leftover -= 1
    cursor += 1
  }

  return out
}

export function computeRebalanceExecutionProgressPure(
  input: ComputeRebalanceExecutionProgressInput
): RebalanceExecutionProgressReport {
  const locale = input.locale ?? getAppLocale()
  const driftToleranceBps = Math.max(
    0,
    roundMinor(input.driftToleranceBps ?? DEFAULT_REBALANCE_DRIFT_TOLERANCE_BPS)
  )
  const targetMap = normalizeTargetEntries(input.targets)
  const currentMap = normalizeCurrentBucketEntries(input.currentBuckets)

  const asOfDay =
    input.asOfDate && isValidIsoDate(input.asOfDate)
      ? parseIsoDateToUtcDay(normalizeIsoDate(input.asOfDate))
      : null
  const lookbackDays = Math.max(1, roundMinor(input.lookbackDays ?? 30))

  const tradesByBucket = new Map<
    string,
    { totalCount: number; buyCount: number; sellCount: number }
  >()
  for (const trade of input.recentTrades ?? []) {
    if (trade.isRebalanceTrade === false) continue
    const key = trade.bucketKey.trim()
    if (!key) continue
    if (asOfDay !== null) {
      const tDay = parseIsoDateToUtcDay(normalizeIsoDate(trade.date))
      if (tDay === null) continue
      const diff = asOfDay - tDay
      if (diff < 0 || diff > lookbackDays) continue
    }
    const agg = tradesByBucket.get(key) ?? { totalCount: 0, buyCount: 0, sellCount: 0 }
    agg.totalCount += 1
    if (trade.side.toLowerCase() === 'buy') {
      agg.buyCount += 1
    } else {
      agg.sellCount += 1
    }
    tradesByBucket.set(key, agg)
  }

  const allKeys = new Set<string>([
    ...targetMap.keys(),
    ...currentMap.keys(),
    ...tradesByBucket.keys()
  ])

  const computedTotal = Array.from(currentMap.values()).reduce(
    (acc, entry) => acc + Math.max(0, entry.valueBaseMinor),
    0
  )
  const totalPortfolioValueMinor =
    input.totalPortfolioValueMinor !== undefined && Number.isFinite(input.totalPortfolioValueMinor)
      ? Math.max(0, roundMinor(input.totalPortfolioValueMinor))
      : roundMinor(computedTotal)

  const orderedKeys = Array.from(allKeys)
  const currentWeightMap = allocateWeightsBpsLargestRemainder(
    orderedKeys.map((key) => ({
      key,
      valueMinor: currentMap.get(key)?.valueBaseMinor ?? 0
    })),
    totalPortfolioValueMinor
  )

  const buckets: RebalanceBucketProgress[] = []
  let maxAbsDriftBps = 0
  let totalAbsDriftBps = 0
  let onTargetCount = 0
  let needsActionCount = 0
  let inProgressCount = 0
  let totalRecentRebalanceTradesCount = 0

  for (const bucketKey of orderedKeys) {
    const targetInfo = targetMap.get(bucketKey)
    const currentInfo = currentMap.get(bucketKey)
    const tradeInfo = tradesByBucket.get(bucketKey)

    const targetWeightBps = targetInfo?.targetWeightBps ?? 0
    const currentValueMinor = currentInfo?.valueBaseMinor ?? 0
    const currentWeightBps = currentWeightMap.get(bucketKey) ?? 0
    const driftBps = cleanZero(currentWeightBps - targetWeightBps)
    const absDrift = Math.abs(driftBps)
    const targetValueMinor = roundMinor((totalPortfolioValueMinor * targetWeightBps) / 10_000)
    const rawDeltaMinor = cleanZero(targetValueMinor - currentValueMinor)
    const recentRebalanceTradesCount = tradeInfo?.totalCount ?? 0

    let status: RebalanceBucketStatus
    let suggestedDeltaMinor: number

    if (absDrift <= driftToleranceBps) {
      status = 'on_target'
      suggestedDeltaMinor = 0
      onTargetCount += 1
    } else if (driftBps < 0) {
      const hasCorrectiveBuy = (tradeInfo?.buyCount ?? 0) > 0
      status = hasCorrectiveBuy ? 'in_progress' : 'needs_buy'
      suggestedDeltaMinor = rawDeltaMinor
      if (status === 'in_progress') inProgressCount += 1
      else needsActionCount += 1
    } else {
      const hasCorrectiveSell = (tradeInfo?.sellCount ?? 0) > 0
      status = hasCorrectiveSell ? 'in_progress' : 'needs_trim'
      suggestedDeltaMinor = rawDeltaMinor
      if (status === 'in_progress') inProgressCount += 1
      else needsActionCount += 1
    }

    const label =
      input.bucketLabels?.[bucketKey] ??
      targetInfo?.label ??
      currentInfo?.label ??
      defaultBucketLabel(bucketKey, locale)

    if (absDrift > maxAbsDriftBps) maxAbsDriftBps = absDrift
    totalAbsDriftBps += absDrift
    totalRecentRebalanceTradesCount += recentRebalanceTradesCount

    buckets.push({
      bucketKey,
      label,
      targetWeightBps,
      currentWeightBps,
      driftBps,
      status,
      suggestedDeltaMinor,
      currentValueMinor,
      targetValueMinor,
      recentRebalanceTradesCount
    })
  }

  // Sort buckets by targetWeightBps descending, then absolute drift descending
  buckets.sort((a, b) => {
    if (b.targetWeightBps !== a.targetWeightBps) return b.targetWeightBps - a.targetWeightBps
    if (Math.abs(b.driftBps) !== Math.abs(a.driftBps)) {
      return Math.abs(b.driftBps) - Math.abs(a.driftBps)
    }
    return a.bucketKey.localeCompare(b.bucketKey)
  })

  // One-way turnover drift in bps = totalAbsDriftBps / 2, in [0, 10000]
  // When portfolio has zero value but positive target weights, alignment is 0.
  const hasAnyTargetWeight = buckets.some((b) => b.targetWeightBps > 0)
  const alignmentScore =
    totalPortfolioValueMinor <= 0 && hasAnyTargetWeight
      ? 0
      : Math.max(0, Math.min(100, Math.round(100 - totalAbsDriftBps / 200)))

  return {
    baseCurrency: input.baseCurrency,
    totalPortfolioValueMinor,
    driftToleranceBps,
    buckets,
    alignmentScore,
    maxAbsDriftBps,
    onTargetCount,
    needsActionCount,
    inProgressCount,
    totalRecentRebalanceTradesCount
  }
}

// ---------------------------------------------------------------------------
// 4. Privacy-Aware CSV & Markdown Report Formatters
// ---------------------------------------------------------------------------

function formatPeriodHeading(period: AnnualAttributionPeriod, locale: AppLocale): string {
  if (typeof period === 'number') {
    return locale === 'en' ? `FY ${period}` : `${period} 年度`
  }
  if (period === 'trailing_12m') {
    return locale === 'en' ? 'Trailing 12 Months' : '近 12 个月 (TTM)'
  }
  return locale === 'en' ? 'All Time' : '全周期 (All Time)'
}

function formatBpsPct(bps: number | null, showSign = false, locale: AppLocale = 'en'): string {
  if (bps === null || !Number.isFinite(bps)) {
    return locale === 'en' ? 'N/A' : '暂无'
  }
  const pct = bps / 100
  const sign = showSign && pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(2)}%`
}

function formatMoneyForMarkdown(
  minor: number,
  currency: CurrencyCode,
  privacyMask: boolean,
  showSign = false
): string {
  if (privacyMask) return ANNUAL_ATTRIBUTION_PRIVACY_MASK
  return formatMoney(minor, currency, { showSymbol: true, showSign })
}

function formatMoneyForCsv(
  minor: number,
  currency: CurrencyCode,
  privacyMask: boolean
): string {
  if (privacyMask) return ANNUAL_ATTRIBUTION_PRIVACY_MASK
  return fromMinorUnits(minor, currency)
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function formatRebalanceStatusLabel(status: RebalanceBucketStatus, locale: AppLocale): string {
  if (locale === 'en') {
    switch (status) {
      case 'on_target':
        return 'On Target'
      case 'needs_buy':
        return 'Needs Buy'
      case 'needs_trim':
        return 'Needs Trim'
      case 'in_progress':
        return 'In Progress'
    }
  }
  switch (status) {
    case 'on_target':
      return '已达标'
    case 'needs_buy':
      return '需补仓'
    case 'needs_trim':
      return '需减仓'
    case 'in_progress':
      return '调仓进行中'
  }
}

export function formatAnnualAttributionCsv(
  report: AnnualAttributionReport,
  locale: AppLocale = getAppLocale(),
  options?: AnnualAttributionFormatOptions
): string {
  const privacyMask = options?.privacyMask === true
  const isEn = locale === 'en'
  const ccy = report.baseCurrency

  const headers = isEn
    ? ['section', 'key', 'label', 'currency', 'amount', 'bps', 'rate_or_pct', 'count', 'detail']
    : ['分类', '键名', '指标/项目', '币种', '金额', '基点(bps)', '比率/百分比', '笔数/数量', '说明']

  const rows: Array<Array<string | number | boolean | null | undefined>> = []

  // Metadata
  rows.push([
    'meta',
    'period',
    isEn ? 'Reporting Period' : '报告周期',
    ccy,
    '',
    '',
    formatPeriodHeading(report.period, locale),
    '',
    `${report.periodStartDate} ~ ${report.periodEndDate}`
  ])
  rows.push([
    'meta',
    'privacy_mode',
    isEn ? 'Privacy Redaction' : '隐私脱敏模式',
    ccy,
    '',
    '',
    privacyMask ? (isEn ? 'masked' : '已脱敏') : (isEn ? 'full' : '完整金额'),
    '',
    ''
  ])

  // Attribution Summary
  const attrRows: Array<{
    key: string
    en: string
    zh: string
    minor: number
  }> = [
    { key: 'start_net_worth', en: 'Start Net Worth', zh: '期初净资产', minor: report.startNetWorthMinor },
    { key: 'net_external_flow', en: 'Net External Flow', zh: '期间净外部资金流', minor: report.netExternalFlowMinor },
    {
      key: 'market_price_contribution',
      en: 'Market Price Contribution',
      zh: '市场价格涨跌贡献',
      minor: report.marketPriceContributionMinor
    },
    {
      key: 'fx_currency_contribution',
      en: 'FX Currency Contribution',
      zh: '汇率波动贡献',
      minor: report.fxCurrencyContributionMinor
    },
    {
      key: 'dividend_interest',
      en: 'Gross Dividends & Interest',
      zh: '股息与利息收入（税前）',
      minor: report.dividendInterestMinor
    },
    {
      key: 'fees_and_withholding_tax',
      en: 'Fees & Explicit Withholding Tax',
      zh: '费用与显式预扣税拖累',
      minor: report.feesAndWithholdingTaxMinor
    },
    {
      key: 'reconciliation_residual',
      en: 'Reconciliation Residual',
      zh: '对账残差项',
      minor: report.reconciliationResidualMinor
    },
    { key: 'total_gain', en: 'Total Investment Gain', zh: '总投资收益', minor: report.totalGainMinor },
    { key: 'end_net_worth', en: 'End Net Worth', zh: '期末净资产', minor: report.endNetWorthMinor }
  ]

  for (const r of attrRows) {
    rows.push([
      'attribution',
      r.key,
      isEn ? r.en : r.zh,
      ccy,
      formatMoneyForCsv(r.minor, ccy, privacyMask),
      '',
      '',
      '',
      ''
    ])
  }

  rows.push([
    'attribution',
    'estimated_us_wht',
    isEn ? 'Est. US Dividend WHT (Informational)' : '美股股息预估预扣税（仅供参考）',
    ccy,
    formatMoneyForCsv(report.estimatedUsWithholdingTaxMinor, ccy, privacyMask),
    report.usDividendWithholdingRateBps,
    formatBpsPct(report.usDividendWithholdingRateBps, false, locale),
    '',
    isEn ? 'Estimated only when explicit tax is unrecorded' : '仅对未记录显式扣税的美股股息估算'
  ])

  rows.push([
    'returns',
    'twr',
    isEn ? 'Time-Weighted Return (TWR)' : '时间加权收益率 (TWR)',
    ccy,
    '',
    report.twrBps ?? '',
    formatBpsPct(report.twrBps, true, locale),
    '',
    ''
  ])
  rows.push([
    'returns',
    'xirr',
    isEn ? 'Money-Weighted Return (XIRR)' : '资金加权年化收益率 (XIRR)',
    ccy,
    '',
    report.xirrBps ?? '',
    formatBpsPct(report.xirrBps, true, locale),
    '',
    ''
  ])
  rows.push([
    'returns',
    'timing_cashflow_gap',
    isEn ? 'Timing & Cashflow Gap (Period MWR - TWR)' : '择时与资金流差值 (同口径 MWR - TWR)',
    ccy,
    '',
    report.timingCashflowGapBps ?? '',
    formatBpsPct(report.timingCashflowGapBps, true, locale),
    '',
    ''
  ])

  // FX Breakdown
  for (const fx of report.fxBreakdown) {
    rows.push([
      'fx_breakdown',
      fx.currency,
      isEn ? `FX Exposure (${fx.currency})` : `汇率敞口 (${fx.currency})`,
      ccy,
      formatMoneyForCsv(fx.fxGainMinor, ccy, privacyMask),
      fx.fxReturnBps ?? '',
      formatBpsPct(fx.fxReturnBps, true, locale),
      '',
      `avgExposure=${formatMoneyForCsv(fx.exposureAvgMinor, ccy, privacyMask)}; startFx=${fx.startFxRate}; endFx=${fx.endFxRate}`
    ])
  }

  // Realized P&L by Market
  for (const m of report.realizedPnl.byMarket) {
    const label = marketGroupLabel(m.market, locale)
    rows.push([
      'realized_pnl_market',
      m.market,
      label,
      ccy,
      formatMoneyForCsv(m.realizedGainMinor, ccy, privacyMask),
      '',
      '',
      m.closedLotsCount,
      `shortTerm=${formatMoneyForCsv(m.shortTermGainMinor, ccy, privacyMask)}; longTerm=${formatMoneyForCsv(m.longTermGainMinor, ccy, privacyMask)}; grossDiv=${formatMoneyForCsv(m.grossDividendsMinor, ccy, privacyMask)}; wht=${formatMoneyForCsv(m.withholdingTaxMinor, ccy, privacyMask)}; fees=${formatMoneyForCsv(m.feesMinor, ccy, privacyMask)}`
    ])
  }

  rows.push([
    'realized_pnl_total',
    'ALL',
    isEn ? 'Total Realized P&L' : '已实现盈亏合计',
    ccy,
    formatMoneyForCsv(report.realizedPnl.totals.realizedGainMinor, ccy, privacyMask),
    '',
    '',
    report.realizedPnl.totals.closedLotsCount,
    `shortTerm=${formatMoneyForCsv(report.realizedPnl.totals.shortTermGainMinor, ccy, privacyMask)}; longTerm=${formatMoneyForCsv(report.realizedPnl.totals.longTermGainMinor, ccy, privacyMask)}; grossDiv=${formatMoneyForCsv(report.realizedPnl.totals.grossDividendsMinor, ccy, privacyMask)}; wht=${formatMoneyForCsv(report.realizedPnl.totals.withholdingTaxMinor, ccy, privacyMask)}; fees=${formatMoneyForCsv(report.realizedPnl.totals.feesMinor, ccy, privacyMask)}`
  ])

  // US Wash Sale Flags
  for (const flag of report.washSaleFlags) {
    rows.push([
      'us_wash_sale_flag',
      flag.symbol,
      `${flag.symbol} (${flag.saleDate})`,
      ccy,
      formatMoneyForCsv(flag.estimatedDisallowedLossMinor, ccy, privacyMask),
      '',
      `${flag.daysApart >= 0 ? '+' : ''}${flag.daysApart}d`,
      flag.affectedQuantity,
      `replacementBuyDate=${flag.replacementBuyDate}; realizedLoss=${formatMoneyForCsv(flag.realizedLossMinor, ccy, privacyMask)}; direction=${flag.windowDirection}`
    ])
  }

  // Rebalance Progress (if attached)
  if (report.rebalanceProgress) {
    const rb = report.rebalanceProgress
    rows.push([
      'rebalance_summary',
      'alignment_score',
      isEn ? 'Rebalance Alignment Score' : '再平衡对齐评分',
      rb.baseCurrency,
      formatMoneyForCsv(rb.totalPortfolioValueMinor, rb.baseCurrency, privacyMask),
      rb.maxAbsDriftBps,
      `${rb.alignmentScore}/100`,
      rb.totalRecentRebalanceTradesCount,
      `maxAbsDrift=${formatBpsPct(rb.maxAbsDriftBps, false, locale)}`
    ])
    for (const b of rb.buckets) {
      rows.push([
        'rebalance_bucket',
        b.bucketKey,
        b.label,
        rb.baseCurrency,
        formatMoneyForCsv(b.suggestedDeltaMinor, rb.baseCurrency, privacyMask),
        b.driftBps,
        `${formatBpsPct(b.currentWeightBps, false, locale)} / ${formatBpsPct(b.targetWeightBps, false, locale)}`,
        b.recentRebalanceTradesCount,
        `status=${b.status}`
      ])
    }
  }

  // Disclaimer
  rows.push([
    'disclaimer',
    'tax_notice',
    isEn ? 'Informational Disclaimer' : '免责声明',
    '',
    '',
    '',
    '',
    '',
    getAnnualAttributionTaxDisclaimer(locale)
  ])

  return exportRowsToSafeCsv(headers, rows, {
    includeUtf8Bom: options?.includeUtf8Bom
  })
}

export function formatAnnualAttributionMarkdown(
  report: AnnualAttributionReport,
  locale: AppLocale = getAppLocale(),
  options?: AnnualAttributionFormatOptions
): string {
  const privacyMask = options?.privacyMask === true
  const isEn = locale === 'en'
  const ccy = report.baseCurrency
  const periodTitle = formatPeriodHeading(report.period, locale)

  const lines: string[] = []
  lines.push(
    isEn
      ? `# Gildstep Annual Return Attribution Report — ${escapeMdCell(periodTitle)}`
      : `# 星阶 · Gildstep 年度收益归因与税务摘要报告 — ${escapeMdCell(periodTitle)}`
  )
  lines.push('')
  lines.push(
    isEn
      ? `- **Period**: ${report.periodStartDate} to ${report.periodEndDate}`
      : `- **统计区间**：${report.periodStartDate} 至 ${report.periodEndDate}`
  )
  lines.push(
    isEn
      ? `- **Base Currency**: ${ccy}`
      : `- **基准货币**：${ccy}`
  )
  lines.push(
    isEn
      ? `- **Privacy Mode**: ${privacyMask ? 'Enabled (monetary amounts redacted as `***`)' : 'Standard (full amounts)'}`
      : `- **隐私保护**：${privacyMask ? '已开启（所有金额已脱敏为 `***`，比例与统计计数保持可见）' : '标准模式（展示完整金额）'}`
  )
  lines.push('')

  // Section 1: Attribution Waterfall
  lines.push(isEn ? '## 1. Return Attribution Waterfall' : '## 1. 收益归因瀑布分解')
  lines.push('')
  lines.push(isEn ? '| Component | Amount |' : '| 归因项 | 金额 |')
  lines.push('| :--- | ---: |')
  lines.push(
    `| ${isEn ? 'Start Net Worth' : '期初净资产'} | ${formatMoneyForMarkdown(report.startNetWorthMinor, ccy, privacyMask)} |`
  )
  lines.push(
    `| ${isEn ? 'Net External Flow' : '期间净外部资金流'} | ${formatMoneyForMarkdown(report.netExternalFlowMinor, ccy, privacyMask, true)} |`
  )
  lines.push(
    `| ${isEn ? 'Market Price Contribution' : '市场价格涨跌贡献'} | ${formatMoneyForMarkdown(report.marketPriceContributionMinor, ccy, privacyMask, true)} |`
  )
  lines.push(
    `| ${isEn ? 'FX Currency Contribution' : '汇率波动贡献'} | ${formatMoneyForMarkdown(report.fxCurrencyContributionMinor, ccy, privacyMask, true)} |`
  )
  lines.push(
    `| ${isEn ? 'Gross Dividends & Interest' : '股息与利息收入（税前）'} | ${formatMoneyForMarkdown(report.dividendInterestMinor, ccy, privacyMask, true)} |`
  )
  lines.push(
    `| ${isEn ? 'Fees & Explicit Withholding Tax' : '费用与显式预扣税'} | ${formatMoneyForMarkdown(report.feesAndWithholdingTaxMinor, ccy, privacyMask, true)} |`
  )
  lines.push(
    `| ${isEn ? 'Reconciliation Residual' : '对账残差项'} | ${formatMoneyForMarkdown(report.reconciliationResidualMinor, ccy, privacyMask, true)} |`
  )
  lines.push(
    `| **${isEn ? 'Total Investment Gain' : '总投资收益'}** | **${formatMoneyForMarkdown(report.totalGainMinor, ccy, privacyMask, true)}** |`
  )
  lines.push(
    `| **${isEn ? 'End Net Worth' : '期末净资产'}** | **${formatMoneyForMarkdown(report.endNetWorthMinor, ccy, privacyMask)}** |`
  )
  lines.push('')

  // Return Ratios
  lines.push(isEn ? '### Return & Cashflow Timing Metrics' : '### 收益率与资金择时表现')
  lines.push('')
  lines.push(isEn ? '| Metric | Value | Basis Points |' : '| 指标 | 数值 | 基点 (bps) |')
  lines.push('| :--- | ---: | ---: |')
  lines.push(
    `| ${isEn ? 'Time-Weighted Return (TWR)' : '时间加权收益率 (TWR)'} | ${formatBpsPct(report.twrBps, true, locale)} | ${report.twrBps !== null ? `${report.twrBps} bps` : (isEn ? 'N/A' : '暂无')} |`
  )
  lines.push(
    `| ${isEn ? 'Money-Weighted Return (XIRR)' : '资金加权年化收益率 (XIRR)'} | ${formatBpsPct(report.xirrBps, true, locale)} | ${report.xirrBps !== null ? `${report.xirrBps} bps` : (isEn ? 'N/A' : '暂无')} |`
  )
  lines.push(
    `| ${isEn ? 'Timing / Cashflow Gap (Period MWR - TWR)' : '择时与资金流差值 (同口径 MWR - TWR)'} | ${formatBpsPct(report.timingCashflowGapBps, true, locale)} | ${report.timingCashflowGapBps !== null ? `${report.timingCashflowGapBps} bps` : (isEn ? 'N/A' : '暂无')} |`
  )
  lines.push('')

  // Section 2: Multi-Currency FX Breakdown
  lines.push(isEn ? '## 2. Multi-Currency FX Breakdown' : '## 2. 多币种汇率归因明细')
  lines.push('')
  if (report.fxBreakdown.length === 0) {
    lines.push(
      isEn
        ? 'No non-base currency holdings or foreign cash exposure in this period.'
        : '本周期无非基准货币持仓或外币现金敞口。'
    )
  } else {
    lines.push(
      isEn
        ? '| Currency | Avg Exposure | Start FX | End FX | FX Change | FX Gain |'
        : '| 币种 | 平均敞口 | 期初汇率 | 期末汇率 | 汇率变动 | 汇率收益贡献 |'
    )
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |')
    for (const fx of report.fxBreakdown) {
      lines.push(
        `| ${fx.currency} | ${formatMoneyForMarkdown(fx.exposureAvgMinor, ccy, privacyMask)} | ${fx.startFxRate.toFixed(4)} | ${fx.endFxRate.toFixed(4)} | ${formatBpsPct(fx.fxReturnBps, true, locale)} | ${formatMoneyForMarkdown(fx.fxGainMinor, ccy, privacyMask, true)} |`
      )
    }
  }
  lines.push('')

  // Section 3: Realized P&L & Income by Market
  lines.push(
    isEn
      ? '## 3. Realized P&L (FIFO) & Income Summary by Market'
      : '## 3. 分市场已实现盈亏（FIFO）与股息税费摘要'
  )
  lines.push('')
  if (report.realizedPnl.byMarket.length === 0) {
    lines.push(
      isEn
        ? 'No closed lots, dividends, or market-attributed fees recorded in this period.'
        : '本周期内无已平仓批次、股息或市场相关税费记录。'
    )
  } else {
    lines.push(
      isEn
        ? '| Market | Closed Lots | Short-Term (<=365d) | Long-Term (>365d) | Realized P&L | Gross Dividends | Withholding Tax | Fees |'
        : '| 市场 | 已平仓批次 | 短期盈亏 (<=365天) | 长期盈亏 (>365天) | 已实现总盈亏 | 税前股息 | 显式预扣税 | 费用 |'
    )
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
    for (const m of report.realizedPnl.byMarket) {
      lines.push(
        `| ${escapeMdCell(marketGroupLabel(m.market, locale))} | ${m.closedLotsCount} | ${formatMoneyForMarkdown(m.shortTermGainMinor, ccy, privacyMask, true)} | ${formatMoneyForMarkdown(m.longTermGainMinor, ccy, privacyMask, true)} | ${formatMoneyForMarkdown(m.realizedGainMinor, ccy, privacyMask, true)} | ${formatMoneyForMarkdown(m.grossDividendsMinor, ccy, privacyMask)} | ${formatMoneyForMarkdown(m.withholdingTaxMinor, ccy, privacyMask)} | ${formatMoneyForMarkdown(m.feesMinor, ccy, privacyMask)} |`
      )
    }
    const t = report.realizedPnl.totals
    lines.push(
      `| **${isEn ? 'Total' : '合计'}** | **${t.closedLotsCount}** | **${formatMoneyForMarkdown(t.shortTermGainMinor, ccy, privacyMask, true)}** | **${formatMoneyForMarkdown(t.longTermGainMinor, ccy, privacyMask, true)}** | **${formatMoneyForMarkdown(t.realizedGainMinor, ccy, privacyMask, true)}** | **${formatMoneyForMarkdown(t.grossDividendsMinor, ccy, privacyMask)}** | **${formatMoneyForMarkdown(t.withholdingTaxMinor, ccy, privacyMask)}** | **${formatMoneyForMarkdown(t.feesMinor, ccy, privacyMask)}** |`
    )
  }
  if (report.estimatedUsWithholdingTaxMinor > 0) {
    lines.push('')
    lines.push(
      isEn
        ? `> Informational US dividend withholding estimate (rate ${formatBpsPct(report.usDividendWithholdingRateBps, false, locale)} on untaxed US dividends): ${formatMoneyForMarkdown(report.estimatedUsWithholdingTaxMinor, ccy, privacyMask)}`
        : `> 美股未记录显式扣税股息的参考预扣税估算（税率 ${formatBpsPct(report.usDividendWithholdingRateBps, false, locale)}）：${formatMoneyForMarkdown(report.estimatedUsWithholdingTaxMinor, ccy, privacyMask)}`
    )
  }
  lines.push('')

  // Section 4: US 30-Day Wash Sale Flags
  lines.push(isEn ? '## 4. US 30-Day Wash Sale Flags' : '## 4. 美股 30 天洗售（Wash Sale）提醒')
  lines.push('')
  if (report.washSaleFlags.length === 0) {
    lines.push(
      isEn
        ? 'No US 30-day wash sale flags detected for realized loss lots in this period.'
        : '本周期内未检测到触发美股 30 天洗售窗口的已实现亏损批次。'
    )
  } else {
    lines.push(
      isEn
        ? '| Symbol | Sale Date | Replacement Buy | Days Apart | Affected Qty | Realized Loss | Est. Disallowed Loss |'
        : '| 代码 | 亏损卖出日 | 替代买入日 | 间隔天数 | 涉及股数 | 已实现亏损 | 预估递延亏损 |'
    )
    lines.push('| :--- | :---: | :---: | ---: | ---: | ---: | ---: |')
    for (const flag of report.washSaleFlags) {
      const daysText = `${flag.daysApart >= 0 ? '+' : ''}${flag.daysApart}d`
      lines.push(
        `| ${escapeMdCell(flag.symbol)} | ${flag.saleDate} | ${flag.replacementBuyDate} | ${daysText} | ${flag.affectedQuantity} | ${formatMoneyForMarkdown(flag.realizedLossMinor, ccy, privacyMask)} | ${formatMoneyForMarkdown(flag.estimatedDisallowedLossMinor, ccy, privacyMask)} |`
      )
    }
  }
  lines.push('')

  // Section 5: Optional Rebalance Execution Progress
  if (report.rebalanceProgress) {
    const rb = report.rebalanceProgress
    lines.push(isEn ? '## 5. Rebalance Execution Progress' : '## 5. 再平衡执行进度')
    lines.push('')
    lines.push(
      isEn
        ? `- **Alignment Score**: ${rb.alignmentScore} / 100 | **Max |Drift|**: ${formatBpsPct(rb.maxAbsDriftBps, false, locale)} | **Recent Rebalance Trades**: ${rb.totalRecentRebalanceTradesCount}`
        : `- **配置对齐评分**：${rb.alignmentScore} / 100 | **最大偏离度**：${formatBpsPct(rb.maxAbsDriftBps, false, locale)} | **近期调仓笔数**：${rb.totalRecentRebalanceTradesCount}`
    )
    lines.push('')
    lines.push(
      isEn
        ? '| Bucket | Target | Current | Drift | Status | Suggested Delta | Recent Trades |'
        : '| 资产桶 | 目标权重 | 当前权重 | 偏离 | 状态 | 建议调仓额 | 近期调仓笔数 |'
    )
    lines.push('| :--- | ---: | ---: | ---: | :---: | ---: | ---: |')
    for (const b of rb.buckets) {
      lines.push(
        `| ${escapeMdCell(b.label)} | ${formatBpsPct(b.targetWeightBps, false, locale)} | ${formatBpsPct(b.currentWeightBps, false, locale)} | ${formatBpsPct(b.driftBps, true, locale)} | ${formatRebalanceStatusLabel(b.status, locale)} | ${formatMoneyForMarkdown(b.suggestedDeltaMinor, rb.baseCurrency, privacyMask, true)} | ${b.recentRebalanceTradesCount} |`
      )
    }
    lines.push('')
  }

  // Disclaimer
  lines.push('---')
  lines.push('')
  lines.push(`> **${isEn ? 'Disclaimer' : '免责声明'}**: ${getAnnualAttributionTaxDisclaimer(locale)}`)

  return lines.join('\n')
}
