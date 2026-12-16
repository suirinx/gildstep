// Pure deterministic Wealth Goals / FIRE Projections, After-Tax 12M Income Forecast,
// and SIP/DCA Scheduling Engine (Gildstep v1.9.0, Schema v11).
// Zero Electron / DOM / SQLite / Node-FS dependencies.

import type {
  AfterTaxHoldingIncomeItem,
  AfterTaxIncomeForecastResult,
  AfterTaxMonthlyIncomeBucket,
  AssetRecord,
  CashAccountBalance,
  CashEntryRecord,
  ComputedPosition,
  CurrencyCode,
  DividendTaxRuleRecord,
  GoalProjectionPoint,
  IncomeAnnouncementRecord,
  LedgerEventRecord,
  Market,
  PortfolioSnapshotRecord,
  PositionEntryRecord,
  ReturnCalendarDayItem,
  ReturnCalendarExtremeDay,
  ReturnCalendarMonthItem,
  ReturnCalendarMonthSummary,
  ReturnCalendarResult,
  ReturnCalendarYearSummary,
  SipFrequency,
  ViewScope,
  WealthGoalProgress,
  WealthGoalRecord,
  WealthGoalStatus
} from '../types/domain'
import { resolveFxRateMicros, type FxRateMapInput } from './accounting'
import { computeIncomeCalendar } from './income'
import { computeForwardTwrSeries } from './returns'
import {
  BPS_SCALE_BIGINT,
  calcFeeMinor,
  convertMinorCurrency,
  mulDivHalfEven,
  toSafeNumber
} from './money'

// ---------------------------------------------------------------------------
// Pure Calendar Helpers (UTC-only, Zero Local Timezone Drift)
// ---------------------------------------------------------------------------

function parseIsoDate(isoDate: string): { year: number; month: number; day: number } {
  const clean = isoDate.slice(0, 10)
  const [yStr, mStr, dStr] = clean.split('-')
  return {
    year: Number.parseInt(yStr, 10),
    month: Number.parseInt(mStr, 10),
    day: Number.parseInt(dStr, 10)
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function formatMonthKey(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDate(isoDate)
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays))
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

function addMonthsToYearMonth(
  year: number,
  month: number,
  deltaMonths: number
): { year: number; month: number } {
  const zeroBased = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(zeroBased / 12)
  const nextMonth = ((zeroBased % 12) + 12) % 12 + 1
  return { year: nextYear, month: nextMonth }
}

function addMonthsIso(isoDate: string, deltaMonths: number): string {
  const { year, month, day } = parseIsoDate(isoDate)
  const target = addMonthsToYearMonth(year, month, deltaMonths)
  const clampedDay = Math.min(day, daysInMonth(target.year, target.month))
  return formatIsoDate(target.year, target.month, clampedDay)
}

function monthsRemainingBetween(fromIso: string, targetIso: string): number {
  const fromClean = fromIso.slice(0, 10)
  const targetClean = targetIso.slice(0, 10)
  if (targetClean <= fromClean) return 0
  const a = parseIsoDate(fromClean)
  const b = parseIsoDate(targetClean)
  const raw = (b.year - a.year) * 12 + (b.month - a.month) + (b.day >= a.day ? 0 : -1)
  return Math.max(1, raw)
}

function toSafeRoundedMinor(value: number): number {
  if (!Number.isFinite(value)) return 0
  const clamped = Math.min(Number.MAX_SAFE_INTEGER, Math.max(-Number.MAX_SAFE_INTEGER, value))
  return Math.round(clamped)
}

function convertCurrencyOrZero(
  amountMinor: number,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxMap: FxRateMapInput
): number {
  if (amountMinor === 0) return 0
  if (fromCurrency === toCurrency) return amountMinor
  const fxMicros = resolveFxRateMicros(fromCurrency, toCurrency, fxMap)
  if (fxMicros === null) return 0
  return convertMinorCurrency(amountMinor, fromCurrency, toCurrency, fxMicros)
}

// ---------------------------------------------------------------------------
// 1. SIP / DCA Next Run Date Scheduler
// ---------------------------------------------------------------------------

/**
 * Computes the strictly next SIP/DCA run date after `fromDate` (YYYY-MM-DD).
 * - `weekly`: `dayOfPeriod` in 1..7 (1 = Monday .. 7 = Sunday); returns next occurrence (+1..+7 days).
 * - `biweekly`: `dayOfPeriod` in 1..7; if `fromDate` already matches `dayOfPeriod` advances +14 days,
 *   otherwise finds the next matching weekday and adds 7 days when needed to avoid sub-week repeats.
 * - `monthly`: `dayOfPeriod` in 1..31 (clamped to month end, e.g. 31 -> Feb 28/29).
 */
export function computeNextSipDate(
  frequency: SipFrequency,
  dayOfPeriod: number,
  fromDate: string
): string {
  const cleanFrom = fromDate.slice(0, 10)
  const { year, month, day } = parseIsoDate(cleanFrom)

  if (frequency === 'monthly') {
    const targetDay = Math.max(1, Math.min(31, Math.trunc(dayOfPeriod)))
    const thisMonthClamped = Math.min(targetDay, daysInMonth(year, month))
    if (day < thisMonthClamped) {
      return formatIsoDate(year, month, thisMonthClamped)
    }
    const nextYm = addMonthsToYearMonth(year, month, 1)
    const nextClamped = Math.min(targetDay, daysInMonth(nextYm.year, nextYm.month))
    return formatIsoDate(nextYm.year, nextYm.month, nextClamped)
  }

  // ISO weekday: 1 = Monday .. 7 = Sunday
  const targetIsoDay = Math.max(1, Math.min(7, Math.trunc(dayOfPeriod)))
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const currentIsoDay = utcDay === 0 ? 7 : utcDay
  const deltaToWeekday = (targetIsoDay - currentIsoDay + 7) % 7

  if (frequency === 'weekly') {
    const step = deltaToWeekday === 0 ? 7 : deltaToWeekday
    return addDaysIso(cleanFrom, step)
  }

  // biweekly: if currently on target weekday -> +14d; otherwise jump to that weekday in the following week (+delta + 7)
  const step = deltaToWeekday === 0 ? 14 : deltaToWeekday + 7
  return addDaysIso(cleanFrom, step)
}

// ---------------------------------------------------------------------------
// 2. Wealth Goals Progress & 3-Scenario Compound Projections
// ---------------------------------------------------------------------------

export interface ComputeGoalProgressInput {
  goals: readonly WealthGoalRecord[]
  asOfDate: string // YYYY-MM-DD
  baseCurrency: CurrencyCode
  positions: readonly ComputedPosition[]
  cashBalances: readonly CashAccountBalance[]
  fxMap: FxRateMapInput
}

function computeFundedBaseMinorForGoal(
  goal: WealthGoalRecord,
  positions: readonly ComputedPosition[],
  cashBalances: readonly CashAccountBalance[],
  baseCurrency: CurrencyCode,
  fxMap: FxRateMapInput
): number {
  let totalBase = 0

  if (goal.linkedAccountIds.length > 0) {
    const accountSet = new Set(goal.linkedAccountIds)
    for (const pos of positions) {
      if (pos.asset.assetClass === 'liability') continue
      if (!accountSet.has(pos.accountId)) continue
      if (pos.marketValueBaseMinor != null && pos.marketValueBaseMinor > 0) {
        totalBase += pos.marketValueBaseMinor
      }
    }
    for (const cb of cashBalances) {
      if (!accountSet.has(cb.accountId)) continue
      if (cb.totalMinor > 0) {
        totalBase += convertCurrencyOrZero(cb.totalMinor, cb.currency, baseCurrency, fxMap)
      }
    }
    return Math.max(0, Math.round(totalBase))
  }

  if (goal.linkedGroupId) {
    for (const pos of positions) {
      if (pos.asset.assetClass === 'liability') continue
      if (pos.effectiveGroupId !== goal.linkedGroupId) continue
      if (pos.marketValueBaseMinor != null && pos.marketValueBaseMinor > 0) {
        totalBase += pos.marketValueBaseMinor
      }
    }
    for (const cb of cashBalances) {
      if (cb.groupId !== goal.linkedGroupId) continue
      if (cb.totalMinor > 0) {
        totalBase += convertCurrencyOrZero(cb.totalMinor, cb.currency, baseCurrency, fxMap)
      }
    }
    return Math.max(0, Math.round(totalBase))
  }

  // Default scope: entire investment portfolio (positions + investment cash)
  for (const pos of positions) {
    if (!pos.includeInInvestment || pos.asset.assetClass === 'liability') continue
    if (pos.marketValueBaseMinor != null && pos.marketValueBaseMinor > 0) {
      totalBase += pos.marketValueBaseMinor
    }
  }
  for (const cb of cashBalances) {
    if (!cb.includeInInvestment) continue
    if (cb.totalMinor > 0) {
      totalBase += convertCurrencyOrZero(cb.totalMinor, cb.currency, baseCurrency, fxMap)
    }
  }
  return Math.max(0, Math.round(totalBase))
}

function computeRequiredMonthlyContribution(
  currentFundedMinor: number,
  targetAmountMinor: number,
  monthsRemaining: number,
  annualReturnBps: number
): number {
  if (currentFundedMinor >= targetAmountMinor) return 0
  const shortfallNow = targetAmountMinor - currentFundedMinor
  if (monthsRemaining <= 0) return Math.ceil(shortfallNow)

  const annualRate = annualReturnBps / 10_000
  const monthlyGrowth = Math.pow(Math.max(0.01, 1 + annualRate), 1 / 12)
  const monthlyRate = monthlyGrowth - 1
  const fvCurrent = currentFundedMinor * Math.pow(monthlyGrowth, monthsRemaining)
  const fvShortfall = targetAmountMinor - fvCurrent
  if (fvShortfall <= 0) return 0

  if (Math.abs(monthlyRate) < 1e-9) {
    return Math.ceil(fvShortfall / monthsRemaining)
  }
  const annuityFactor = (Math.pow(monthlyGrowth, monthsRemaining) - 1) / monthlyRate
  if (!Number.isFinite(annuityFactor) || annuityFactor <= 0) {
    return Math.ceil(fvShortfall / monthsRemaining)
  }
  return Math.max(0, Math.ceil(fvShortfall / annuityFactor))
}

/**
 * Evaluates exact current funding, progress %, on-track status, required monthly contribution,
 * and deterministic 3-scenario compound trajectories (`conservative`, `base`, `optimistic`)
 * for each wealth goal.
 */
export function computeGoalProgressAndProjections(
  input: ComputeGoalProgressInput
): WealthGoalProgress[] {
  const { goals, asOfDate, baseCurrency, positions, cashBalances, fxMap } = input
  const cleanAsOf = asOfDate.slice(0, 10)

  return goals.map((goal) => {
    const currentFundedBaseMinor = computeFundedBaseMinorForGoal(
      goal,
      positions,
      cashBalances,
      baseCurrency,
      fxMap
    )
    const currentFundedMinor =
      goal.currency === baseCurrency
        ? currentFundedBaseMinor
        : convertCurrencyOrZero(currentFundedBaseMinor, baseCurrency, goal.currency, fxMap)
    const targetAmountBaseMinor =
      goal.currency === baseCurrency
        ? goal.targetAmountMinor
        : convertCurrencyOrZero(goal.targetAmountMinor, goal.currency, baseCurrency, fxMap)

    const progressPct =
      goal.targetAmountMinor > 0
        ? Number(((currentFundedMinor / goal.targetAmountMinor) * 100).toFixed(2))
        : 100
    const remainingMinor = Math.max(0, goal.targetAmountMinor - currentFundedMinor)
    const monthsRemaining = monthsRemainingBetween(cleanAsOf, goal.targetDate)

    const baseReturnBps = Math.max(-2000, Math.min(5000, Math.trunc(goal.expectedAnnualReturnBps)))
    const conservativeReturnBps =
      baseReturnBps >= 0 ? Math.max(0, baseReturnBps - 200) : Math.max(-2000, baseReturnBps - 200)
    const optimisticReturnBps = Math.min(5000, baseReturnBps + 200)

    const gCons = Math.pow(Math.max(0.01, 1 + conservativeReturnBps / 10_000), 1 / 12)
    const gBase = Math.pow(Math.max(0.01, 1 + baseReturnBps / 10_000), 1 / 12)
    const gOpt = Math.pow(Math.max(0.01, 1 + optimisticReturnBps / 10_000), 1 / 12)

    const monthlyContrib = Math.max(0, goal.monthlyContributionMinor)
    const sampleStep =
      monthsRemaining <= 24 ? 1 : Math.max(1, Math.ceil(monthsRemaining / 36))

    let vCons = currentFundedMinor
    let vBase = currentFundedMinor
    let vOpt = currentFundedMinor

    const trajectory: GoalProjectionPoint[] = [
      {
        monthIndex: 0,
        date: cleanAsOf,
        yearLabel: cleanAsOf.slice(0, 7),
        conservativeMinor: toSafeRoundedMinor(vCons),
        baseMinor: toSafeRoundedMinor(vBase),
        optimisticMinor: toSafeRoundedMinor(vOpt),
        targetAmountMinor: goal.targetAmountMinor
      }
    ]

    for (let m = 1; m <= monthsRemaining; m += 1) {
      vCons = vCons * gCons + monthlyContrib
      vBase = vBase * gBase + monthlyContrib
      vOpt = vOpt * gOpt + monthlyContrib

      if (m === monthsRemaining || m % sampleStep === 0) {
        const ptDate = m === monthsRemaining ? goal.targetDate : addMonthsIso(cleanAsOf, m)
        trajectory.push({
          monthIndex: m,
          date: ptDate,
          yearLabel: monthsRemaining > 36 ? ptDate.slice(0, 4) : ptDate.slice(0, 7),
          conservativeMinor: toSafeRoundedMinor(vCons),
          baseMinor: toSafeRoundedMinor(vBase),
          optimisticMinor: toSafeRoundedMinor(vOpt),
          targetAmountMinor: goal.targetAmountMinor
        })
      }
    }

    const projectedEndConservativeMinor = toSafeRoundedMinor(vCons)
    const projectedEndBaseMinor = toSafeRoundedMinor(vBase)
    const projectedEndOptimisticMinor = toSafeRoundedMinor(vOpt)

    const requiredMonthlyContributionMinor = computeRequiredMonthlyContribution(
      currentFundedMinor,
      goal.targetAmountMinor,
      monthsRemaining,
      baseReturnBps
    )
    const monthlyGapMinor = Math.max(0, requiredMonthlyContributionMinor - monthlyContrib)

    let status: WealthGoalStatus
    if (
      currentFundedMinor >= goal.targetAmountMinor ||
      projectedEndBaseMinor >= goal.targetAmountMinor
    ) {
      status = 'on_track'
    } else if (
      projectedEndBaseMinor >= goal.targetAmountMinor * 0.85 ||
      projectedEndOptimisticMinor >= goal.targetAmountMinor
    ) {
      status = 'at_risk'
    } else {
      status = 'off_track'
    }

    return {
      goal,
      currentFundedMinor,
      currentFundedBaseMinor,
      targetAmountBaseMinor,
      progressPct,
      remainingMinor,
      monthsRemaining,
      status,
      projectedEndConservativeMinor,
      projectedEndBaseMinor,
      projectedEndOptimisticMinor,
      requiredMonthlyContributionMinor,
      monthlyGapMinor,
      conservativeReturnBps,
      baseReturnBps,
      optimisticReturnBps,
      trajectory
    }
  })
}

// ---------------------------------------------------------------------------
// 3. Dividend Withholding Tax Resolution & 12-Month After-Tax Income Forecast
// ---------------------------------------------------------------------------

export function resolveDividendWithholdingBps(
  symbol: string,
  market: Market,
  taxRules: readonly DividendTaxRuleRecord[]
): { withholdingBps: number; source: 'symbol' | 'market' | 'default_zero' } {
  const normSym = symbol.trim().toUpperCase()
  const baseTicker = normSym.includes('.') ? normSym.split('.')[0] : normSym

  // 1. Symbol-level override (exact symbol match first, then stripped-suffix ticker match)
  let fallbackSymbolRule: DividendTaxRuleRecord | undefined
  for (const rule of taxRules) {
    if (rule.scopeKind !== 'symbol') continue
    const key = rule.scopeKey.trim().toUpperCase()
    if (key === normSym) {
      return {
        withholdingBps: Math.max(0, Math.min(10_000, Math.trunc(rule.withholdingBps))),
        source: 'symbol'
      }
    }
    if (!fallbackSymbolRule && key === baseTicker) {
      fallbackSymbolRule = rule
    }
  }
  if (fallbackSymbolRule) {
    return {
      withholdingBps: Math.max(0, Math.min(10_000, Math.trunc(fallbackSymbolRule.withholdingBps))),
      source: 'symbol'
    }
  }

  // 2. Market-level default rule
  const marketRule = taxRules.find(
    (r) => r.scopeKind === 'market' && r.scopeKey.trim().toUpperCase() === market
  )
  if (marketRule) {
    return {
      withholdingBps: Math.max(0, Math.min(10_000, Math.trunc(marketRule.withholdingBps))),
      source: 'market'
    }
  }

  // 3. Zero withholding fallback
  return { withholdingBps: 0, source: 'default_zero' }
}

export interface ComputeAfterTaxIncomeForecastInput {
  asOfDate: string // YYYY-MM-DD
  baseCurrency: CurrencyCode
  assets: readonly AssetRecord[]
  positions: readonly ComputedPosition[]
  events: readonly LedgerEventRecord[]
  positionEntries: readonly PositionEntryRecord[]
  cashEntries: readonly CashEntryRecord[]
  announcements: readonly IncomeAnnouncementRecord[]
  fxMap: FxRateMapInput
  taxRules: readonly DividendTaxRuleRecord[]
}

/**
 * Computes a 12-month forward dividend & interest cashflow forecast in `baseCurrency`,
 * strictly applying `dividend_tax_rules` with precedence: symbol override > market default > 0.
 * Never mutates cash or invents payouts for closed positions.
 */
export function computeAfterTaxIncomeForecast(
  input: ComputeAfterTaxIncomeForecastInput
): AfterTaxIncomeForecastResult {
  const {
    asOfDate,
    baseCurrency,
    assets,
    positions,
    events,
    positionEntries,
    cashEntries,
    announcements,
    fxMap,
    taxRules
  } = input

  const cleanAsOf = asOfDate.slice(0, 10)
  const asOfParts = parseIsoDate(cleanAsOf)

  // Build 12 forward month buckets: asOfMonth + 1 .. asOfMonth + 12
  const monthlyMap = new Map<string, AfterTaxMonthlyIncomeBucket>()
  const forwardMonthKeys: string[] = []
  for (let offset = 1; offset <= 12; offset += 1) {
    const ym = addMonthsToYearMonth(asOfParts.year, asOfParts.month, offset)
    const key = formatMonthKey(ym.year, ym.month)
    forwardMonthKeys.push(key)
    monthlyMap.set(key, { month: key, grossMinor: 0, taxMinor: 0, netMinor: 0 })
  }

  const assetById = new Map<string, AssetRecord>()
  const posByAssetId = new Map<string, ComputedPosition>()
  const resolvedTaxByAssetId = new Map<
    string,
    { withholdingBps: number; source: 'symbol' | 'market' | 'default_zero' }
  >()
  const forecastTaxBpsByAssetId: Record<string, number> = {}

  for (const a of assets) {
    assetById.set(a.id, a)
    const resolved = resolveDividendWithholdingBps(a.symbol, a.market, taxRules)
    resolvedTaxByAssetId.set(a.id, resolved)
    forecastTaxBpsByAssetId[a.id] = resolved.withholdingBps
  }
  for (const p of positions) {
    posByAssetId.set(p.assetId, p)
  }

  // Delegate canonical announcement + trailing-payout projection & split-adjustment to income engine
  const calendar = computeIncomeCalendar({
    asOfDate: cleanAsOf,
    baseCurrency,
    assets,
    positions,
    events,
    positionEntries,
    cashEntries,
    announcements,
    fxMap,
    forecastTaxBpsByAssetId,
    defaultTaxPreset: 'none'
  })

  const trailingGrossBaseByAsset = new Map<string, number>()
  for (const yoc of calendar.yocSummaries) {
    const asset = assetById.get(yoc.assetId)
    if (!asset) continue
    const baseTrailing = convertCurrencyOrZero(
      yoc.ttmRegularGrossMinor,
      asset.currency,
      baseCurrency,
      fxMap
    )
    trailingGrossBaseByAsset.set(yoc.assetId, baseTrailing)
  }

  // Aggregate forward announced + estimated entries into 12-month buckets & per-holding totals
  const holdingAgg = new Map<
    string,
    { projectedGrossBase: number; taxBase: number; netBase: number }
  >()
  let totalGross12m = 0
  let totalTax12m = 0
  let totalNet12m = 0

  for (const entry of calendar.entries) {
    if (entry.status !== 'announced' && entry.status !== 'estimated') continue
    if (entry.grossMinor <= 0) continue

    const asset = entry.assetId ? assetById.get(entry.assetId) : undefined
    const resolved = entry.assetId
      ? (resolvedTaxByAssetId.get(entry.assetId) ?? {
          withholdingBps: 0,
          source: 'default_zero' as const
        })
      : { withholdingBps: 0, source: 'default_zero' as const }

    const grossBase = convertCurrencyOrZero(entry.grossMinor, entry.currency, baseCurrency, fxMap)
    const taxBase = calcFeeMinor(grossBase, resolved.withholdingBps)
    const netBase = grossBase - taxBase

    // Assign to matching forward month bucket (any remaining same-month upcoming payout maps to first bucket)
    const targetBucketKey = monthlyMap.has(entry.monthKey)
      ? entry.monthKey
      : entry.monthKey < forwardMonthKeys[0]
        ? forwardMonthKeys[0]
        : forwardMonthKeys[forwardMonthKeys.length - 1]
    const bucket = monthlyMap.get(targetBucketKey)!
    bucket.grossMinor += grossBase
    bucket.taxMinor += taxBase
    bucket.netMinor += netBase

    totalGross12m += grossBase
    totalTax12m += taxBase
    totalNet12m += netBase

    if (entry.assetId && asset) {
      const prev = holdingAgg.get(entry.assetId) ?? {
        projectedGrossBase: 0,
        taxBase: 0,
        netBase: 0
      }
      prev.projectedGrossBase += grossBase
      prev.taxBase += taxBase
      prev.netBase += netBase
      holdingAgg.set(entry.assetId, prev)
    }
  }

  // Build per-holding after-tax forecast rows for all active holdings that have trailing or forward income
  const holdings: AfterTaxHoldingIncomeItem[] = []
  let totalCostBasisBase = 0

  for (const asset of assets) {
    const pos = posByAssetId.get(asset.id)
    const agg = holdingAgg.get(asset.id)
    const trailingGrossBase = trailingGrossBaseByAsset.get(asset.id) ?? 0
    const isOpen =
      Boolean(pos) &&
      (asset.trackingMode === 'ledger'
        ? (pos?.quantityScaled ?? 0) > 0
        : (pos?.marketValueMinor ?? 0) > 0)

    if (!agg && trailingGrossBase <= 0) continue
    if (!isOpen && !agg) continue

    const resolved = resolvedTaxByAssetId.get(asset.id) ?? {
      withholdingBps: 0,
      source: 'default_zero' as const
    }
    const projectedGrossMinor = agg?.projectedGrossBase ?? 0
    const taxMinor = agg?.taxBase ?? 0
    const netMinor = agg?.netBase ?? 0
    const costBasisBaseMinor = pos?.costBasisBaseMinor ?? 0
    if (isOpen && costBasisBaseMinor > 0) {
      totalCostBasisBase += costBasisBaseMinor
    }

    const netYieldOnCostPct =
      costBasisBaseMinor > 0
        ? Number(((netMinor / costBasisBaseMinor) * 100).toFixed(2))
        : null

    holdings.push({
      assetId: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      market: asset.market,
      currency: asset.currency,
      trailingGrossMinor: trailingGrossBase,
      projectedGrossMinor,
      withholdingBps: resolved.withholdingBps,
      taxRuleSource: resolved.source,
      taxMinor,
      netMinor,
      costBasisBaseMinor,
      netYieldOnCostPct
    })
  }

  holdings.sort((a, b) => b.netMinor - a.netMinor || a.symbol.localeCompare(b.symbol))

  const effectiveWithholdingBps =
    totalGross12m > 0
      ? toSafeNumber(
          mulDivHalfEven(BigInt(totalTax12m), BPS_SCALE_BIGINT, BigInt(totalGross12m)),
          'effectiveWithholdingBps'
        )
      : 0

  const portfolioNetYieldOnCostPct =
    totalCostBasisBase > 0
      ? Number(((totalNet12m / totalCostBasisBase) * 100).toFixed(2))
      : null

  return {
    asOfDate: cleanAsOf,
    baseCurrency,
    totalGross12mBaseMinor: totalGross12m,
    totalTax12mBaseMinor: totalTax12m,
    totalNet12mBaseMinor: totalNet12m,
    effectiveWithholdingBps,
    portfolioNetYieldOnCostPct,
    monthly: forwardMonthKeys.map((k) => monthlyMap.get(k)!),
    holdings,
    appliedRules: [...taxRules]
  }
}

// ---------------------------------------------------------------------------
// 4. Monthly & Yearly Return Calendar Engine (v1.9.4, Strict Truthfulness)
// ---------------------------------------------------------------------------

export interface ComputeReturnCalendarInput {
  snapshots: readonly PortfolioSnapshotRecord[]
  currency: CurrencyCode
  scope: ViewScope
  year?: number
  month?: number
  /** Fallback ISO date (`YYYY-MM-DD`, UTC) used when `snapshots` is empty and `year`/`month` are omitted. */
  fallbackDate?: string
}

interface ComputedCalendarDayPoint {
  date: string
  pnlBaseMinor: number
  rawReturn: number
  returnPct: number
  netWorthBaseMinor: number
  cashFlowBaseMinor: number
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

/**
 * Computes Monthly (daily calendar grid) and Yearly (12-month rollup) investment PnL & TWR
 * strictly from real `portfolio_snapshots` net of beginning-of-day external cashflows:
 *   PnL_k = V_k - V_{k-1} - CF_k
 *   R_k   = PnL_k / (V_{k-1} + CF_k)
 *
 * Strict truthfulness guarantees:
 * - Never fabricates daily PnL for gap days without snapshots, the very first snapshot day
 *   (no predecessor), or any period with a valuation/cashflow integrity break.
 * - External deposits/withdrawals (`bodExternalCashflowMinor`) are always subtracted so
 *   funding movements are never miscounted as investment profit or loss.
 */
export function computeReturnCalendar(input: ComputeReturnCalendarInput): ReturnCalendarResult {
  const { snapshots, currency, scope } = input

  // Keep highest version per snapshotDate and sort chronologically ascending
  const latestByDate = new Map<string, PortfolioSnapshotRecord>()
  for (const snap of snapshots) {
    const existing = latestByDate.get(snap.snapshotDate)
    if (!existing || snap.version >= existing.version) {
      latestByDate.set(snap.snapshotDate, snap)
    }
  }
  const ordered = Array.from(latestByDate.values()).sort((a, b) =>
    a.snapshotDate.localeCompare(b.snapshotDate)
  )

  const twr = computeForwardTwrSeries(ordered)
  const snapshotByDate = new Map<string, PortfolioSnapshotRecord>()
  const computedByDate = new Map<string, ComputedCalendarDayPoint>()
  const yearSet = new Set<number>()

  for (let i = 0; i < ordered.length; i += 1) {
    const snap = ordered[i]
    const pt = twr.points[i]
    snapshotByDate.set(snap.snapshotDate, snap)
    const snapYear = parseIsoDate(snap.snapshotDate).year
    if (Number.isFinite(snapYear)) {
      yearSet.add(snapYear)
    }

    if (i >= 1 && pt && pt.breakReason === null && pt.dailyReturn !== null) {
      const prevSnap = ordered[i - 1]
      const cf = snap.bodExternalCashflowMinor
      const pnlBaseMinor = snap.netWorthMinor - prevSnap.netWorthMinor - cf
      const returnPct = normalizeZero(Number((pt.dailyReturn * 100).toFixed(2)))
      computedByDate.set(snap.snapshotDate, {
        date: snap.snapshotDate,
        pnlBaseMinor,
        rawReturn: pt.dailyReturn,
        returnPct,
        netWorthBaseMinor: snap.netWorthMinor,
        cashFlowBaseMinor: cf
      })
    }
  }

  const availableYears = Array.from(yearSet).sort((a, b) => a - b)
  const latestDate = ordered.length > 0 ? ordered[ordered.length - 1].snapshotDate : null
  const fallbackIso = (input.fallbackDate ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
  const fallbackParts = parseIsoDate(fallbackIso)

  const year =
    typeof input.year === 'number' && Number.isFinite(input.year)
      ? Math.trunc(input.year)
      : latestDate
        ? parseIsoDate(latestDate).year
        : fallbackParts.year

  let month: number
  if (typeof input.month === 'number' && Number.isFinite(input.month)) {
    month = Math.max(1, Math.min(12, Math.trunc(input.month)))
  } else if (input.year === undefined && latestDate) {
    month = parseIsoDate(latestDate).month
  } else {
    const yearPrefix = `${String(year).padStart(4, '0')}-`
    let latestInYear: string | null = null
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      if (ordered[i].snapshotDate.startsWith(yearPrefix)) {
        latestInYear = ordered[i].snapshotDate
        break
      }
    }
    month = latestInYear ? parseIsoDate(latestInYear).month : fallbackParts.month
  }

  // 1. Build full daily grid for the target (year, month)
  const totalDays = daysInMonth(year, month)
  const days: ReturnCalendarDayItem[] = []
  for (let d = 1; d <= totalDays; d += 1) {
    const date = formatIsoDate(year, month, d)
    const utcDay = new Date(Date.UTC(year, month - 1, d)).getUTCDay()
    const weekday = utcDay === 0 ? 7 : utcDay // Mon=1..Sun=7
    const computed = computedByDate.get(date)
    if (computed) {
      days.push({
        date,
        day: d,
        weekday,
        hasData: true,
        pnlBaseMinor: computed.pnlBaseMinor,
        returnPct: computed.returnPct,
        netWorthBaseMinor: computed.netWorthBaseMinor,
        cashFlowBaseMinor: computed.cashFlowBaseMinor
      })
    } else {
      const snap = snapshotByDate.get(date)
      days.push({
        date,
        day: d,
        weekday,
        hasData: false,
        pnlBaseMinor: null,
        returnPct: null,
        netWorthBaseMinor: snap ? snap.netWorthMinor : null,
        cashFlowBaseMinor: snap ? snap.bodExternalCashflowMinor : 0
      })
    }
  }

  // 2. Group all valid computed days in `year` by month (1..12) in chronological order
  const yearPrefix = `${String(year).padStart(4, '0')}-`
  const pointsByMonth = new Map<number, ComputedCalendarDayPoint[]>()
  const yearPoints: ComputedCalendarDayPoint[] = []
  for (const snap of ordered) {
    if (!snap.snapshotDate.startsWith(yearPrefix)) continue
    const computed = computedByDate.get(snap.snapshotDate)
    if (!computed) continue
    const m = parseIsoDate(snap.snapshotDate).month
    const bucket = pointsByMonth.get(m)
    if (bucket) bucket.push(computed)
    else pointsByMonth.set(m, [computed])
    yearPoints.push(computed)
  }

  const compoundReturnPct = (pts: readonly ComputedCalendarDayPoint[]): number | null =>
    computeCanonicalCompoundedReturnPct(pts.map((pt) => pt.rawReturn))

  const months: ReturnCalendarMonthItem[] = []
  for (let m = 1; m <= 12; m += 1) {
    const monthKey = formatMonthKey(year, m)
    const pts = pointsByMonth.get(m) ?? []
    if (pts.length === 0) {
      months.push({
        month: m,
        monthKey,
        hasData: false,
        pnlBaseMinor: null,
        returnPct: null,
        positiveDays: 0,
        negativeDays: 0,
        flatDays: 0
      })
      continue
    }
    let pnlSum = 0
    let posDays = 0
    let negDays = 0
    let flatDays = 0
    for (const pt of pts) {
      pnlSum += pt.pnlBaseMinor
      if (pt.pnlBaseMinor > 0) posDays += 1
      else if (pt.pnlBaseMinor < 0) negDays += 1
      else flatDays += 1
    }
    months.push({
      month: m,
      monthKey,
      hasData: true,
      pnlBaseMinor: pnlSum,
      returnPct: compoundReturnPct(pts),
      positiveDays: posDays,
      negativeDays: negDays,
      flatDays
    })
  }

  // 3. Build monthSummary for selected (year, month)
  const selectedMonthItem = months[month - 1]
  let bestDay: ReturnCalendarExtremeDay | null = null
  let worstDay: ReturnCalendarExtremeDay | null = null
  for (const dayItem of days) {
    if (!dayItem.hasData || dayItem.pnlBaseMinor === null) continue
    if (bestDay === null || dayItem.pnlBaseMinor > bestDay.pnlBaseMinor) {
      bestDay = {
        date: dayItem.date,
        pnlBaseMinor: dayItem.pnlBaseMinor,
        returnPct: dayItem.returnPct
      }
    }
    if (worstDay === null || dayItem.pnlBaseMinor < worstDay.pnlBaseMinor) {
      worstDay = {
        date: dayItem.date,
        pnlBaseMinor: dayItem.pnlBaseMinor,
        returnPct: dayItem.returnPct
      }
    }
  }
  const monthDecidedDays = selectedMonthItem.positiveDays + selectedMonthItem.negativeDays
  const monthSummary: ReturnCalendarMonthSummary = {
    totalPnlBaseMinor: selectedMonthItem.pnlBaseMinor ?? 0,
    returnPct: selectedMonthItem.returnPct,
    positiveDays: selectedMonthItem.positiveDays,
    negativeDays: selectedMonthItem.negativeDays,
    flatDays: selectedMonthItem.flatDays,
    winRatePct:
      monthDecidedDays > 0
        ? normalizeZero(Number(((selectedMonthItem.positiveDays / monthDecidedDays) * 100).toFixed(2)))
        : null,
    bestDay,
    worstDay
  }

  // 4. Build yearSummary for `year`
  let yearTotalPnl = 0
  let yearPosDays = 0
  let yearNegDays = 0
  for (const pt of yearPoints) {
    yearTotalPnl += pt.pnlBaseMinor
    if (pt.pnlBaseMinor > 0) yearPosDays += 1
    else if (pt.pnlBaseMinor < 0) yearNegDays += 1
  }
  const yearDecidedDays = yearPosDays + yearNegDays
  const yearSummary: ReturnCalendarYearSummary = {
    totalPnlBaseMinor: yearTotalPnl,
    returnPct: compoundReturnPct(yearPoints),
    positiveDays: yearPosDays,
    negativeDays: yearNegDays,
    winRatePct:
      yearDecidedDays > 0
        ? normalizeZero(Number(((yearPosDays / yearDecidedDays) * 100).toFixed(2)))
        : null
  }

  return {
    year,
    month,
    currency,
    scope,
    availableYears,
    days,
    months,
    monthSummary,
    yearSummary
  }
}

// ---------------------------------------------------------------------------
// Canonical Cross-Platform (Desktop + Android) Monthly TWR, Historical-FX
// Attribution & Per-Day Fund Contribution Breakdown (Round 5 Batch 1)
// ---------------------------------------------------------------------------

/**
 * Canonical monthly/yearly return formula version shared by Desktop (`wealthPlanner.ts`)
 * and Android (`ReturnsCalculator.kt`):
 *   Daily PnL:  PnL_k = V_k - V_{k-1} - CF_k  (strictly in base currency using date-aligned historical FX)
 *   Daily TWR:  R_k   = PnL_k / (V_{k-1} + CF_k)
 *   Period TWR: R_P   = (Prod_{k in P} (1 + R_k) - 1) * 100   (rounded to 2 decimals, -0 normalized to 0)
 */
export const CANONICAL_MONTHLY_TWR_FORMULA_VERSION = 'twr-daily-compounded-v1' as const

export function computeCanonicalCompoundedReturnPct(
  dailyReturns: readonly number[]
): number | null {
  if (dailyReturns.length === 0) return null
  let factor = 1
  let validCount = 0
  for (const r of dailyReturns) {
    if (!Number.isFinite(r)) continue
    factor *= 1 + r
    validCount += 1
  }
  if (validCount === 0 || !Number.isFinite(factor)) return null
  return normalizeZero(Number(((factor - 1) * 100).toFixed(2)))
}

export interface HistoricalFxAttributionDayInput {
  date: string
  assetCurrency: CurrencyCode
  baseCurrency: CurrencyCode
  prevNativeValueMinor: number
  currNativeValueMinor: number
  bodNativeCashflowMinor: number
  /** Date-aligned historical FX (baseCurrency per 1 assetCurrency, scaled 1e6) for day k-1. */
  prevFxToBaseMicros: number | null | undefined
  /** Date-aligned historical FX (baseCurrency per 1 assetCurrency, scaled 1e6) for day k. */
  currFxToBaseMicros: number | null | undefined
}

export interface HistoricalFxAttributionDayResult {
  date: string
  fxMissing: boolean
  missingReason: string | null
  prevBaseValueMinor: number | null
  currBaseValueMinor: number | null
  bodCashflowBaseMinor: number | null
  /** Total base-currency PnL = currBase - prevBase - cfBase */
  totalPnlBaseMinor: number | null
  /** Local price/asset return translated at end-of-day FX: (currNative - prevNative - cfNative) * fx_curr */
  pricePnlBaseMinor: number | null
  /** FX translation residual: totalPnlBaseMinor - pricePnlBaseMinor (exact additive conservation!) */
  fxPnlBaseMinor: number | null
  dailyReturn: number | null
}

/**
 * Computes exact additive Price vs Historical-FX daily PnL attribution without ever substituting
 * current spot FX for historical dates. If either date lacks a valid positive historical FX rate
 * on a cross-currency holding, returns `fxMissing: true` with null figures.
 */
export function computeHistoricalFxAttributionDay(
  input: HistoricalFxAttributionDayInput
): HistoricalFxAttributionDayResult {
  const sameCcy = input.assetCurrency === input.baseCurrency
  const prevFx = sameCcy ? 1_000_000 : input.prevFxToBaseMicros
  const currFx = sameCcy ? 1_000_000 : input.currFxToBaseMicros

  if (
    !sameCcy &&
    (typeof prevFx !== 'number' ||
      !Number.isSafeInteger(prevFx) ||
      prevFx <= 0 ||
      typeof currFx !== 'number' ||
      !Number.isSafeInteger(currFx) ||
      currFx <= 0)
  ) {
    return {
      date: input.date,
      fxMissing: true,
      missingReason: `Missing date-aligned historical FX rate for ${input.assetCurrency}/${input.baseCurrency} on ${input.date}`,
      prevBaseValueMinor: null,
      currBaseValueMinor: null,
      bodCashflowBaseMinor: null,
      totalPnlBaseMinor: null,
      pricePnlBaseMinor: null,
      fxPnlBaseMinor: null,
      dailyReturn: null
    }
  }

  const prevBaseValueMinor = sameCcy
    ? Math.trunc(input.prevNativeValueMinor)
    : convertMinorCurrency(Math.trunc(input.prevNativeValueMinor), input.assetCurrency, input.baseCurrency, prevFx!)
  const currBaseValueMinor = sameCcy
    ? Math.trunc(input.currNativeValueMinor)
    : convertMinorCurrency(Math.trunc(input.currNativeValueMinor), input.assetCurrency, input.baseCurrency, currFx!)
  // BOD cashflow is valued at day-start (prevFx) so intraday FX movement on invested capital is captured cleanly in fxPnl
  const bodCashflowBaseMinor = sameCcy
    ? Math.trunc(input.bodNativeCashflowMinor)
    : convertMinorCurrency(Math.trunc(input.bodNativeCashflowMinor), input.assetCurrency, input.baseCurrency, prevFx!)

  const totalPnlBaseMinor = currBaseValueMinor - prevBaseValueMinor - bodCashflowBaseMinor
  const nativePricePnl =
    Math.trunc(input.currNativeValueMinor) -
    Math.trunc(input.prevNativeValueMinor) -
    Math.trunc(input.bodNativeCashflowMinor)
  const pricePnlBaseMinor = sameCcy
    ? nativePricePnl
    : convertMinorCurrency(nativePricePnl, input.assetCurrency, input.baseCurrency, currFx!)
  const fxPnlBaseMinor = totalPnlBaseMinor - pricePnlBaseMinor

  const denom = prevBaseValueMinor + bodCashflowBaseMinor
  const dailyReturn = denom > 0 ? totalPnlBaseMinor / denom : null

  return {
    date: input.date,
    fxMissing: false,
    missingReason: null,
    prevBaseValueMinor,
    currBaseValueMinor,
    bodCashflowBaseMinor,
    totalPnlBaseMinor,
    pricePnlBaseMinor,
    fxPnlBaseMinor,
    dailyReturn
  }
}

export interface DailyHoldingContributionInput {
  assetId: string
  symbol: string
  name: string
  assetClass?: string
  prevBaseValueMinor: number
  bodCashflowBaseMinor?: number
  pnlBaseMinor: number
  pricePnlBaseMinor?: number | null
  fxPnlBaseMinor?: number | null
  fxMissing?: boolean
}

export interface DailyHoldingContributionItem {
  assetId: string
  symbol: string
  name: string
  assetClass: string | null
  startBaseValueMinor: number
  weightBps: number
  pnlBaseMinor: number
  pricePnlBaseMinor: number | null
  fxPnlBaseMinor: number | null
  /** Contribution to total portfolio daily return in basis points (pnl_i / totalStartCapital * 10000). */
  contributionBps: number
  fxMissing: boolean
}

export interface DailyFundContributionBreakdownResult {
  date: string
  totalStartBaseMinor: number
  totalPnlBaseMinor: number
  portfolioReturnBps: number | null
  fxMissingCount: number
  items: DailyHoldingContributionItem[]
}

/**
 * Computes exact per-day fund/asset PnL and weighted return contribution breakdown
 * sorted by largest absolute PnL impact first.
 */
export function computeDailyFundContributionBreakdown(
  date: string,
  holdings: readonly DailyHoldingContributionInput[]
): DailyFundContributionBreakdownResult {
  let totalStartBig = 0n
  let totalPnlBig = 0n
  let fxMissingCount = 0

  const normalized = holdings.map((h) => {
    const startBase = Math.max(0, Math.trunc(h.prevBaseValueMinor) + Math.trunc(h.bodCashflowBaseMinor ?? 0))
    const pnl = h.fxMissing ? 0 : Math.trunc(h.pnlBaseMinor)
    if (h.fxMissing) fxMissingCount += 1
    totalStartBig += BigInt(startBase)
    totalPnlBig += BigInt(pnl)
    return { h, startBase, pnl }
  })

  const items: DailyHoldingContributionItem[] = normalized
    .map(({ h, startBase, pnl }) => {
      const weightBps =
        totalStartBig > 0n
          ? toSafeNumber(mulDivHalfEven(BigInt(startBase), BPS_SCALE_BIGINT, totalStartBig), 'contrib.weightBps')
          : 0
      const contributionBps =
        totalStartBig > 0n
          ? toSafeNumber(mulDivHalfEven(BigInt(pnl), BPS_SCALE_BIGINT, totalStartBig), 'contrib.bps')
          : 0
      return {
        assetId: h.assetId,
        symbol: h.symbol.trim(),
        name: h.name.trim(),
        assetClass: h.assetClass ?? null,
        startBaseValueMinor: startBase,
        weightBps,
        pnlBaseMinor: pnl,
        pricePnlBaseMinor: h.pricePnlBaseMinor ?? null,
        fxPnlBaseMinor: h.fxPnlBaseMinor ?? null,
        contributionBps,
        fxMissing: h.fxMissing === true
      }
    })
    .sort((a, b) => {
      const diff = Math.abs(b.pnlBaseMinor) - Math.abs(a.pnlBaseMinor)
      return diff !== 0 ? diff : a.symbol.localeCompare(b.symbol)
    })

  const portfolioReturnBps =
    totalStartBig > 0n
      ? toSafeNumber(mulDivHalfEven(totalPnlBig, BPS_SCALE_BIGINT, totalStartBig), 'contrib.portfolioBps')
      : null

  return {
    date,
    totalStartBaseMinor: toSafeNumber(totalStartBig, 'contrib.totalStart'),
    totalPnlBaseMinor: toSafeNumber(totalPnlBig, 'contrib.totalPnl'),
    portfolioReturnBps,
    fxMissingCount,
    items
  }
}
