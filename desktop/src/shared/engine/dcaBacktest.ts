// Pure deterministic Fixed-Scale DCA Historical Backtest Simulator for Gildstep v1.0.0.
// Supports optional initial lump sum + DAILY_TRADING_DAY / weekly / biweekly / monthly installments
// across 1/2/3/5/10Y windows, strict historical cross-currency FX conversion (ZERO silent FX fallback),
// exact BigInt share accumulation, XIRR annualized return, and maximum drawdown calculation.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode } from '../types/domain'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE,
  PRICE_SCALE,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import { addDaysIso } from './obligations'
import { computeXirr, type XirrCashflow } from './returns'
import type { DataQualityLevel } from './dataCredibility'

export type DcaBacktestFrequency =
  | 'daily_trading_day'
  | 'DAILY_TRADING_DAY'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
export type DcaBacktestWindowYears = 1 | 2 | 3 | 5 | 10
export type DcaBenchmarkPresetId = 'nasdaq100' | 'sp500' | 'csi300' | 'hstech' | 'gold'

export type DcaBacktestStatus =
  | 'ok'
  | 'missing_price_series'
  | 'insufficient_price_points'
  | 'missing_historical_fx'

export interface DcaHistoricalPricePoint {
  /** ISO date YYYY-MM-DD */
  date: string
  /** Price per unit scaled by PRICE_SCALE (1e6). */
  priceScaled: number
  /** Required when `currency !== baseCurrency`: historical FX rate (baseCurrency per 1 asset currency) scaled by FX_SCALE (1e6). */
  fxToBaseMicros?: number | null
}

export interface DcaBacktestInput {
  /** Optional initial lump-sum investment in asset currency minor units (>= 0, defaults to 0). */
  initialLumpSumMinor?: number
  /** Recurring installment amount in asset currency minor units (>= 0). */
  periodicAmountMinor: number
  frequency: DcaBacktestFrequency
  windowYears: DcaBacktestWindowYears
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  /** Real historical chronological price points. NEVER fabricated automatically when omitted/empty! */
  priceSeries?: readonly DcaHistoricalPricePoint[]
  /** Optional preset label metadata (never triggers synthetic waveform generation). */
  presetId?: DcaBenchmarkPresetId
  /** Optional anchor end date YYYY-MM-DD for empty-result metadata. */
  asOfDate?: string
}

export interface DcaCurvePoint {
  date: string
  investedBaseMinor: number
  valueBaseMinor: number
  sharesScaled: number
  /** Drawdown from running peak valuation in basis points (0 or negative). */
  drawdownBps: number
}

export interface DcaBacktestResult {
  status: DcaBacktestStatus
  dataQuality: DataQualityLevel
  errorCode: string | null
  errorMessageZh: string | null
  errorMessageEn: string | null
  missingFxDates: string[]
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  frequency: DcaBacktestFrequency
  windowYears: DcaBacktestWindowYears
  startDate: string
  endDate: string
  installmentCount: number
  totalInvestedBaseMinor: number
  endingValueBaseMinor: number
  totalProfitBaseMinor: number
  simpleReturnBps: number
  /** Percentage value (e.g. 24.5 means +24.50%). */
  simpleReturnPct: number
  xirrAnnualizedBps: number | null
  xirrAnnualizedPct: number | null
  /** Maximum drawdown magnitude in positive basis points (e.g. 1850 = 18.50% peak-to-trough drop). */
  maxDrawdownBps: number
  maxDrawdownPct: number
  isHistoricalSample: boolean
  curve: DcaCurvePoint[]
}

const PRESET_PARAMS: Readonly<
  Record<
    DcaBenchmarkPresetId,
    { basePrice: number; driftAnnual: number; waveAmp: number; cycleMonths: number; fxMicros: number }
  >
> = {
  nasdaq100: { basePrice: 120, driftAnnual: 0.145, waveAmp: 0.18, cycleMonths: 28, fxMicros: 7_200_000 },
  sp500: { basePrice: 400, driftAnnual: 0.105, waveAmp: 0.12, cycleMonths: 32, fxMicros: 7_200_000 },
  csi300: { basePrice: 38, driftAnnual: 0.045, waveAmp: 0.21, cycleMonths: 26, fxMicros: FX_SCALE },
  hstech: { basePrice: 45, driftAnnual: 0.065, waveAmp: 0.27, cycleMonths: 22, fxMicros: 920_000 },
  gold: { basePrice: 195, driftAnnual: 0.085, waveAmp: 0.09, cycleMonths: 36, fxMicros: 7_200_000 }
}

/**
 * @deprecated Test-fixture helper only. NEVER called by `runDcaBacktest` — production DCA backtests
 * must strictly supply real historical bars + real historical FX rates.
 */
export function buildRepresentativeDcaSeries(
  presetId: DcaBenchmarkPresetId,
  years: DcaBacktestWindowYears,
  endDate = '2026-03-15',
  useIdentityFx = true
): DcaHistoricalPricePoint[] {
  const cfg = PRESET_PARAMS[presetId] ?? PRESET_PARAMS.sp500
  const totalWeeks = years * 52
  const startIso = addDaysIso(endDate, -totalWeeks * 7)
  const points: DcaHistoricalPricePoint[] = []

  for (let w = 0; w <= totalWeeks; w += 1) {
    const date = addDaysIso(startIso, w * 7)
    const tYears = w / 52
    const trend = Math.pow(1 + cfg.driftAnnual, tYears)
    const phase1 = (2 * Math.PI * (w / 4.33)) / cfg.cycleMonths
    const phase2 = (2 * Math.PI * (w / 4.33)) / (cfg.cycleMonths * 0.43)
    const cycle = 1 + cfg.waveAmp * Math.sin(phase1) + cfg.waveAmp * 0.35 * Math.cos(phase2)
    const rawPrice = Math.max(cfg.basePrice * 0.35, cfg.basePrice * trend * cycle)
    const priceScaled = Math.max(1, Math.round(rawPrice * PRICE_SCALE))
    points.push({
      date,
      priceScaled,
      fxToBaseMicros: useIdentityFx ? FX_SCALE : cfg.fxMicros
    })
  }
  return points
}

function isDailyTradingFrequency(frequency: DcaBacktestFrequency): boolean {
  return frequency === 'daily_trading_day' || frequency === 'DAILY_TRADING_DAY'
}

function advanceInstallmentDate(isoDate: string, frequency: DcaBacktestFrequency): string {
  if (isDailyTradingFrequency(frequency)) return addDaysIso(isoDate, 1)
  if (frequency === 'weekly') return addDaysIso(isoDate, 7)
  if (frequency === 'biweekly') return addDaysIso(isoDate, 14)
  // Monthly: advance calendar month cleanly, clamping day to last day of target month
  const [yStr, mStr, dStr] = isoDate.split('-')
  const year = Number.parseInt(yStr, 10)
  const month = Number.parseInt(mStr, 10)
  const day = Number.parseInt(dStr, 10)
  const nextMonthZero = month
  const nextYear = year + Math.floor(nextMonthZero / 12)
  const targetMonth1Based = (nextMonthZero % 12) + 1
  const maxDayInMonth = new Date(Date.UTC(nextYear, targetMonth1Based, 0)).getUTCDate()
  const clampedDay = Math.min(day, maxDayInMonth)
  return `${String(nextYear).padStart(4, '0')}-${String(targetMonth1Based).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
}

function computeShareDeltaScaled(
  amountMinor: number,
  priceScaled: number,
  currency: CurrencyCode
): bigint {
  if (amountMinor <= 0 || priceScaled <= 0) return 0n
  const minorFactor = BigInt(currencyMinorFactor(currency))
  return mulDivHalfEven(
    BigInt(amountMinor) * QTY_SCALE_BIGINT,
    PRICE_SCALE_BIGINT,
    BigInt(priceScaled) * minorFactor
  )
}

function computePositionValueNativeMinor(
  sharesScaled: bigint,
  priceScaled: number,
  currency: CurrencyCode
): number {
  if (sharesScaled <= 0n || priceScaled <= 0) return 0
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const valBig = mulDivHalfEven(
    sharesScaled * BigInt(priceScaled),
    minorFactor,
    QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
  )
  return toSafeNumber(valBig, 'dca.positionValueNativeMinor')
}

function buildFailureResult(
  input: DcaBacktestInput,
  status: Exclude<DcaBacktestStatus, 'ok'>,
  errorCode: string,
  errorMessageZh: string,
  errorMessageEn: string,
  missingFxDates: string[] = []
): DcaBacktestResult {
  const emptyDate = input.asOfDate ?? ''
  return {
    status,
    dataQuality: 'UNAVAILABLE',
    errorCode,
    errorMessageZh,
    errorMessageEn,
    missingFxDates,
    currency: input.currency,
    baseCurrency: input.baseCurrency,
    frequency: input.frequency,
    windowYears: input.windowYears,
    startDate: emptyDate,
    endDate: emptyDate,
    installmentCount: 0,
    totalInvestedBaseMinor: 0,
    endingValueBaseMinor: 0,
    totalProfitBaseMinor: 0,
    simpleReturnBps: 0,
    simpleReturnPct: 0,
    xirrAnnualizedBps: null,
    xirrAnnualizedPct: null,
    maxDrawdownBps: 0,
    maxDrawdownPct: 0,
    isHistoricalSample: false,
    curve: []
  }
}

/**
 * Runs a pure fixed-scale Dollar-Cost Averaging (DCA) historical backtest strictly from real prices.
 *
 * Truthfulness guarantees:
 * - NEVER synthesizes fake sin/cos waveforms when `priceSeries` is missing or empty.
 * - NEVER silently falls back to `FX_SCALE` (1.0) on cross-currency (`currency !== baseCurrency`) points
 *   lacking a real positive `fxToBaseMicros`; returns explicit `status: 'missing_historical_fx'` instead.
 * - Supports optional `initialLumpSumMinor` (defaults to `0`) and `DAILY_TRADING_DAY` cadence
 *   (executes on every real trading day bar present in `priceSeries`).
 */
export function runDcaBacktest(input: DcaBacktestInput): DcaBacktestResult {
  const initialLumpSumMinor = Math.max(0, Math.trunc(input.initialLumpSumMinor ?? 0))
  const periodicAmountMinor = Math.max(0, Math.trunc(input.periodicAmountMinor))
  const isCrossCurrency = input.currency !== input.baseCurrency

  if (!input.priceSeries || input.priceSeries.length === 0) {
    return buildFailureResult(
      input,
      'missing_price_series',
      'MISSING_HISTORICAL_PRICES',
      '缺少真实历史行情序列，已拒绝生成合成价格曲线，请先拉取历史行情后重试。',
      'Real historical price series is unavailable; refusing synthetic waveform fallback. Fetch historical bars and retry.'
    )
  }

  // Filter valid positive points and sort chronologically (deduplicating same date)
  const dedup = new Map<string, { date: string; priceScaled: number; fxToBaseMicros: number | null }>()
  for (const pt of input.priceSeries) {
    if (!pt || typeof pt.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(pt.date)) continue
    if (!Number.isSafeInteger(pt.priceScaled) || pt.priceScaled <= 0) continue
    const validFx =
      typeof pt.fxToBaseMicros === 'number' &&
      Number.isSafeInteger(pt.fxToBaseMicros) &&
      pt.fxToBaseMicros > 0
        ? pt.fxToBaseMicros
        : null
    dedup.set(pt.date, {
      date: pt.date,
      priceScaled: pt.priceScaled,
      fxToBaseMicros: isCrossCurrency ? validFx : FX_SCALE
    })
  }

  const allSorted = Array.from(dedup.values()).sort((a, b) => a.date.localeCompare(b.date))
  if (allSorted.length < 2) {
    return buildFailureResult(
      input,
      'insufficient_price_points',
      'INSUFFICIENT_HISTORICAL_PRICES',
      '有效历史行情点不足（至少需要 2 个交易日收盘价）才能计算定投回测。',
      'Insufficient historical price points (at least 2 valid trading days required for DCA backtest).'
    )
  }

  // Restrict to requested windowYears ending at latest available point
  const latestDate = allSorted[allSorted.length - 1].date
  const windowCutoff = addDaysIso(latestDate, -Math.round(input.windowYears * 365.25))
  const inWindow = allSorted.filter((pt) => pt.date >= windowCutoff)
  const series = inWindow.length >= 2 ? inWindow : allSorted

  // Strict cross-currency FX gate: NEVER silently substitute 1.0 (FX_SCALE) when FX is missing!
  if (isCrossCurrency) {
    const missingFxDates = series
      .filter((pt) => pt.fxToBaseMicros === null)
      .map((pt) => pt.date)
    if (missingFxDates.length > 0) {
      return buildFailureResult(
        input,
        'missing_historical_fx',
        'MISSING_HISTORICAL_FX',
        `缺少 ${missingFxDates.length} 个交易日的 ${input.currency}/${input.baseCurrency} 历史汇率（如 ${missingFxDates[0]}），已拒绝静默使用 1:1 汇率兜底。`,
        `Missing ${input.currency}/${input.baseCurrency} historical FX rates on ${missingFxDates.length} trading date(s) (e.g. ${missingFxDates[0]}); refusing silent 1:1 FX fallback.`,
        missingFxDates
      )
    }
  }

  const startDate = series[0].date
  const endDate = series[series.length - 1].date

  let sharesScaled = 0n
  let totalInvestedBaseBig = 0n
  let installmentCount = 0
  let nextInstallmentDate = startDate
  const isDailyCadence = isDailyTradingFrequency(input.frequency)
  const xirrCashflows: XirrCashflow[] = []
  const curve: DcaCurvePoint[] = []

  // Track pure NAV wealth index (price * FX) to compute true investment drawdown unaffected by inflows
  let peakUnitBaseScaled = 0n
  let maxDrawdownBps = 0

  for (let i = 0; i < series.length; i += 1) {
    const pt = series[i]
    const fxMicros = isCrossCurrency ? pt.fxToBaseMicros! : FX_SCALE

    let contributedNativeMinor = 0
    if (i === 0 && initialLumpSumMinor > 0) {
      contributedNativeMinor += initialLumpSumMinor
    }
    if (periodicAmountMinor > 0) {
      if (isDailyCadence) {
        contributedNativeMinor += periodicAmountMinor
        installmentCount += 1
      } else if (pt.date >= nextInstallmentDate) {
        contributedNativeMinor += periodicAmountMinor
        installmentCount += 1
        while (nextInstallmentDate <= pt.date) {
          nextInstallmentDate = advanceInstallmentDate(nextInstallmentDate, input.frequency)
        }
      }
    }

    if (contributedNativeMinor > 0) {
      const addedShares = computeShareDeltaScaled(contributedNativeMinor, pt.priceScaled, input.currency)
      sharesScaled += addedShares
      const contributedBaseMinor = isCrossCurrency
        ? convertMinorCurrency(contributedNativeMinor, input.currency, input.baseCurrency, fxMicros)
        : contributedNativeMinor
      totalInvestedBaseBig += BigInt(contributedBaseMinor)
      xirrCashflows.push({
        date: pt.date,
        amountMinor: -contributedBaseMinor
      })
    }

    const valNative = computePositionValueNativeMinor(sharesScaled, pt.priceScaled, input.currency)
    const valBase = isCrossCurrency
      ? convertMinorCurrency(valNative, input.currency, input.baseCurrency, fxMicros)
      : valNative

    const unitBaseScaled = BigInt(pt.priceScaled) * BigInt(fxMicros)
    if (unitBaseScaled > peakUnitBaseScaled) {
      peakUnitBaseScaled = unitBaseScaled
    }
    let drawdownBps = 0
    if (peakUnitBaseScaled > 0n && unitBaseScaled < peakUnitBaseScaled) {
      const dropBpsBig = mulDivHalfEven(
        peakUnitBaseScaled - unitBaseScaled,
        BPS_SCALE_BIGINT,
        peakUnitBaseScaled
      )
      const dropBps = toSafeNumber(dropBpsBig, 'dca.drawdownBps')
      drawdownBps = -dropBps
      if (dropBps > maxDrawdownBps) {
        maxDrawdownBps = dropBps
      }
    }

    curve.push({
      date: pt.date,
      investedBaseMinor: toSafeNumber(totalInvestedBaseBig, 'dca.curveInvested'),
      valueBaseMinor: valBase,
      sharesScaled: toSafeNumber(sharesScaled, 'dca.curveShares'),
      drawdownBps
    })
  }

  const totalInvestedBaseMinor = toSafeNumber(totalInvestedBaseBig, 'dca.totalInvestedBaseMinor')
  const endingValueBaseMinor = curve[curve.length - 1]?.valueBaseMinor ?? 0
  const totalProfitBaseMinor = toSafeNumber(
    BigInt(endingValueBaseMinor) - totalInvestedBaseBig,
    'dca.totalProfitBaseMinor'
  )

  const simpleReturnBps =
    totalInvestedBaseBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(
            BigInt(endingValueBaseMinor) - totalInvestedBaseBig,
            BPS_SCALE_BIGINT,
            totalInvestedBaseBig
          ),
          'dca.simpleReturnBps'
        )
      : 0

  const xirrResult =
    xirrCashflows.length > 0 && endingValueBaseMinor >= 0
      ? computeXirr(xirrCashflows, endDate, endingValueBaseMinor)
      : { rate: null, status: 'insufficient_cashflows' as const }

  const xirrAnnualizedBps =
    xirrResult.rate !== null && Number.isFinite(xirrResult.rate)
      ? Math.round(xirrResult.rate * 10_000)
      : null

  return {
    status: 'ok',
    dataQuality: 'CONFIRMED',
    errorCode: null,
    errorMessageZh: null,
    errorMessageEn: null,
    missingFxDates: [],
    currency: input.currency,
    baseCurrency: input.baseCurrency,
    frequency: input.frequency,
    windowYears: input.windowYears,
    startDate,
    endDate,
    installmentCount,
    totalInvestedBaseMinor,
    endingValueBaseMinor,
    totalProfitBaseMinor,
    simpleReturnBps,
    simpleReturnPct: Math.round(simpleReturnBps) / 100,
    xirrAnnualizedBps,
    xirrAnnualizedPct: xirrAnnualizedBps !== null ? Math.round(xirrAnnualizedBps) / 100 : null,
    maxDrawdownBps,
    maxDrawdownPct: Math.round(maxDrawdownBps) / 100,
    isHistoricalSample: false,
    curve
  }
}
