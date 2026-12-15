// Pure deterministic Portfolio X-Ray 8-Check Health Engine, Core Holdings Correlation Matrix
// (strictly >= 10 real overlapping days, NEVER fabricated), and Fees/Tax Drag Summary Engine
// (Gildstep v1.9.0, Schema v11). Zero Electron / DOM / SQLite / Node-FS dependencies.

import type {
  AccountRecord,
  AssetRecord,
  CashEntryRecord,
  ComputedPosition,
  CurrencyCode,
  FeesDragBreakdownItem,
  FeesDragSummaryResult,
  LedgerEventRecord,
  PortfolioSummary,
  PortfolioXrayCheck,
  PortfolioXrayCheckStatus,
  PortfolioXrayResult,
  PositionEntryRecord,
  PriceObservationRecord,
  ViewScope,
  WealthCorrelationCell,
  WealthCorrelationHolding,
  WealthCorrelationMatrixResult
} from '../types/domain'
import { ALL_GROUP_SCOPE_KEY } from '../types/domain'
import { collectCancelledEventIds, compareChronological } from './ledger'
import { convertMinorCurrency } from './money'
import { getTodayIsoInTimezone } from './obligations'

export const WEALTH_CORRELATION_MIN_OVERLAP_DAYS = 10 as const
export const WEALTH_CORRELATION_MAX_HOLDINGS = 8 as const
export const WEALTH_CORRELATION_HIGH_THRESHOLD = 0.75 as const
const XRAY_QUOTE_STALE_DAYS = 4 as const
const XRAY_OTC_NAV_STALE_DAYS = 6 as const
const US_WASH_SALE_WINDOW_DAYS = 30 as const

function diffCalendarDays(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

function toMarketCalendarDate(isoTimestamp: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoTimestamp)) return isoTimestamp
  const ms = Date.parse(isoTimestamp)
  if (!Number.isFinite(ms)) return isoTimestamp.slice(0, 10)
  return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai')
}

function pearsonCorrelation(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return null
  let sumX = 0
  let sumY = 0
  for (let i = 0; i < n; i += 1) {
    sumX += xs[i]
    sumY += ys[i]
  }
  const meanX = sumX / n
  const meanY = sumY / n
  let cov = 0
  let varX = 0
  let varY = 0
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    cov += dx * dy
    varX += dx * dx
    varY += dy * dy
  }
  const denom = Math.sqrt(varX * varY)
  if (!Number.isFinite(denom) || denom <= 1e-12) return null
  return Math.max(-1, Math.min(1, cov / denom))
}

// ---------------------------------------------------------------------------
// 1. Fees & Tax Drag Summary Engine
// ---------------------------------------------------------------------------

export interface ComputeFeesDragInput {
  asOfDate: string
  baseCurrency: CurrencyCode
  accounts: readonly AccountRecord[]
  assets: readonly AssetRecord[]
  positions: readonly ComputedPosition[]
  events: readonly LedgerEventRecord[]
  positionEntries: readonly PositionEntryRecord[]
  cashEntries: readonly CashEntryRecord[]
  totalPortfolioValueBaseMinor: number
  fromDate?: string | null
  toDate?: string | null
}

/**
 * Aggregates real recorded brokerage fees & withholding/transaction taxes across active
 * (non-reversed) ledger events, comparing cumulative friction against gross/net PnL and
 * breaking down by account and by asset.
 */
export function computeFeesDragSummary(input: ComputeFeesDragInput): FeesDragSummaryResult {
  const {
    asOfDate,
    baseCurrency,
    accounts,
    assets,
    positions,
    events,
    positionEntries,
    cashEntries,
    totalPortfolioValueBaseMinor,
    fromDate = null,
    toDate = null
  } = input

  const cleanAsOf = asOfDate.slice(0, 10)
  const effectiveTo = toDate ? toDate.slice(0, 10) : cleanAsOf
  const effectiveFrom = fromDate ? fromDate.slice(0, 10) : null

  const accountById = new Map(accounts.map((a) => [a.id, a]))
  const assetById = new Map(assets.map((a) => [a.id, a]))

  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, effectiveTo)
  const activeEventMap = new Map<string, LedgerEventRecord>()
  for (const ev of events) {
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue
    if (ev.eventDate > effectiveTo) continue
    if (effectiveFrom && ev.eventDate < effectiveFrom) continue
    activeEventMap.set(ev.id, ev)
  }

  const accAgg = new Map<
    string,
    { fees: number; taxes: number; eventIds: Set<string> }
  >()
  const assetAgg = new Map<
    string,
    { fees: number; taxes: number; eventIds: Set<string> }
  >()

  const addAccountFriction = (
    accountId: string,
    eventId: string,
    feeBase: number,
    taxBase: number
  ): void => {
    if (feeBase === 0 && taxBase === 0) return
    const cur = accAgg.get(accountId) ?? { fees: 0, taxes: 0, eventIds: new Set<string>() }
    cur.fees += feeBase
    cur.taxes += taxBase
    cur.eventIds.add(eventId)
    accAgg.set(accountId, cur)
  }

  const addAssetFriction = (
    assetId: string,
    eventId: string,
    feeBase: number,
    taxBase: number
  ): void => {
    if (feeBase === 0 && taxBase === 0) return
    const cur = assetAgg.get(assetId) ?? { fees: 0, taxes: 0, eventIds: new Set<string>() }
    cur.fees += feeBase
    cur.taxes += taxBase
    cur.eventIds.add(eventId)
    assetAgg.set(assetId, cur)
  }

  let totalFeesBaseMinor = 0
  let totalTaxesBaseMinor = 0
  const eventsWithPositionFriction = new Set<string>()

  for (const pe of positionEntries) {
    const ev = activeEventMap.get(pe.eventId)
    if (!ev) continue
    const feeBase =
      pe.feeMinor > 0
        ? convertMinorCurrency(pe.feeMinor, pe.currency, baseCurrency, pe.txFxRateMicros)
        : 0
    const taxBase =
      pe.taxMinor > 0
        ? convertMinorCurrency(pe.taxMinor, pe.currency, baseCurrency, pe.txFxRateMicros)
        : 0
    if (feeBase > 0 || taxBase > 0) {
      eventsWithPositionFriction.add(ev.id)
      totalFeesBaseMinor += feeBase
      totalTaxesBaseMinor += taxBase
      addAccountFriction(pe.accountId, ev.id, feeBase, taxBase)
      addAssetFriction(pe.assetId, ev.id, feeBase, taxBase)
    }
  }

  // Standalone cash-only FEE or DIVIDEND_TAX_ADJUSTMENT entries (avoid double-counting position-linked legs)
  for (const ce of cashEntries) {
    const ev = activeEventMap.get(ce.eventId)
    if (!ev) continue
    if (eventsWithPositionFriction.has(ev.id)) continue
    if (ev.eventType === 'FEE' && ce.amountDeltaMinor < 0) {
      const feeBase = Math.abs(ce.baseAmountMinor)
      totalFeesBaseMinor += feeBase
      addAccountFriction(ce.accountId, ev.id, feeBase, 0)
    } else if (ev.eventType === 'DIVIDEND_TAX_ADJUSTMENT' && ce.amountDeltaMinor !== 0) {
      // Negative cash delta = extra tax withheld; positive cash delta = tax refund
      const taxBase = -ce.baseAmountMinor
      totalTaxesBaseMinor += taxBase
      addAccountFriction(ce.accountId, ev.id, 0, taxBase)
    }
  }

  totalFeesBaseMinor = Math.max(0, totalFeesBaseMinor)
  totalTaxesBaseMinor = Math.max(0, totalTaxesBaseMinor)
  const totalFrictionBaseMinor = totalFeesBaseMinor + totalTaxesBaseMinor

  let netGainBaseMinor = 0
  for (const pos of positions) {
    netGainBaseMinor += pos.totalNetPnlBaseMinor
  }
  const grossGainBaseMinor = netGainBaseMinor + totalFrictionBaseMinor

  const dragPctOfGrossGain =
    grossGainBaseMinor > 0
      ? Number(((totalFrictionBaseMinor / grossGainBaseMinor) * 100).toFixed(2))
      : null
  const dragBpsOfPortfolioValue =
    totalPortfolioValueBaseMinor > 0
      ? Math.round((totalFrictionBaseMinor / totalPortfolioValueBaseMinor) * 10_000)
      : null

  const byAccount: FeesDragBreakdownItem[] = [...accAgg.entries()]
    .map(([accountId, agg]) => {
      const acc = accountById.get(accountId)
      const fees = Math.max(0, agg.fees)
      const taxes = Math.max(0, agg.taxes)
      return {
        key: accountId,
        label: acc?.name ?? accountId,
        secondaryLabel: acc?.institution ?? null,
        feesBaseMinor: fees,
        taxesBaseMinor: taxes,
        totalFrictionBaseMinor: fees + taxes,
        eventCount: agg.eventIds.size
      }
    })
    .filter((item) => item.totalFrictionBaseMinor > 0)
    .sort((a, b) => b.totalFrictionBaseMinor - a.totalFrictionBaseMinor)

  const byAsset: FeesDragBreakdownItem[] = [...assetAgg.entries()]
    .map(([assetId, agg]) => {
      const asset = assetById.get(assetId)
      const fees = Math.max(0, agg.fees)
      const taxes = Math.max(0, agg.taxes)
      return {
        key: assetId,
        label: asset?.symbol ?? assetId,
        secondaryLabel: asset?.name ?? null,
        feesBaseMinor: fees,
        taxesBaseMinor: taxes,
        totalFrictionBaseMinor: fees + taxes,
        eventCount: agg.eventIds.size
      }
    })
    .filter((item) => item.totalFrictionBaseMinor > 0)
    .sort((a, b) => b.totalFrictionBaseMinor - a.totalFrictionBaseMinor)

  return {
    asOfDate: cleanAsOf,
    baseCurrency,
    fromDate: effectiveFrom,
    toDate: effectiveTo,
    totalFeesBaseMinor,
    totalTaxesBaseMinor,
    totalFrictionBaseMinor,
    grossGainBaseMinor,
    netGainBaseMinor,
    dragPctOfGrossGain,
    dragBpsOfPortfolioValue,
    byAccount,
    byAsset
  }
}

// ---------------------------------------------------------------------------
// 2. Core Holdings Correlation Matrix (Top 8 Liquid, >= 10 Real Overlap Days)
// ---------------------------------------------------------------------------

export interface ComputeWealthCorrelationInput {
  asOfDate: string
  positions: readonly ComputedPosition[]
  observationsByInstrumentId: ReadonlyMap<string, readonly PriceObservationRecord[]>
  minOverlapDays?: number
  maxHoldings?: number
}

/**
 * Computes pairwise Pearson correlation `[-1, 1]` across up to top 8 liquid holdings strictly
 * from real `price_observations`. Any pair with fewer than `minOverlapDays` (default 10)
 * overlapping observation days returns `null` (NEVER fabricated!).
 */
export function computeCorrelationMatrix(
  input: ComputeWealthCorrelationInput
): WealthCorrelationMatrixResult {
  const cleanAsOf = input.asOfDate.slice(0, 10)
  const minOverlapDays = Math.max(2, input.minOverlapDays ?? WEALTH_CORRELATION_MIN_OVERLAP_DAYS)
  const maxHoldings = Math.max(2, Math.min(12, input.maxHoldings ?? WEALTH_CORRELATION_MAX_HOLDINGS))

  const liquidPositions = [...input.positions]
    .filter(
      (p) =>
        (p.marketValueBaseMinor ?? 0) > 0 &&
        p.asset.assetClass !== 'cash' &&
        p.asset.assetClass !== 'liability' &&
        p.asset.assetClass !== 'real_estate' &&
        p.asset.trackingMode === 'ledger'
    )
    .sort((a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0))
    .slice(0, maxHoldings)

  const totalSelectedValue = liquidPositions.reduce(
    (sum, p) => sum + Math.max(0, p.marketValueBaseMinor ?? 0),
    0
  )

  const priceMapByAssetId = new Map<string, Map<string, number>>()
  const holdings: WealthCorrelationHolding[] = []

  for (const pos of liquidPositions) {
    const instId = pos.asset.instrumentId ?? null
    const rawObs = instId ? (input.observationsByInstrumentId.get(instId) ?? []) : []
    const datePrices = new Map<string, number>()

    const filteredObs = [...rawObs]
      .filter(
        (obs) =>
          obs.tradeDate <= cleanAsOf &&
          (!obs.firstAvailableAt || toMarketCalendarDate(obs.firstAvailableAt) <= cleanAsOf) &&
          obs.priceScaled > 0
      )
      .sort(
        (a, b) =>
          a.tradeDate.localeCompare(b.tradeDate) || a.observedAt.localeCompare(b.observedAt)
      )

    for (const obs of filteredObs) {
      datePrices.set(obs.tradeDate, obs.priceScaled)
    }

    priceMapByAssetId.set(pos.assetId, datePrices)
    const mv = Math.max(0, pos.marketValueBaseMinor ?? 0)
    holdings.push({
      assetId: pos.assetId,
      instrumentId: instId,
      symbol: pos.asset.symbol,
      name: pos.asset.name,
      market: pos.asset.market,
      weightBps: totalSelectedValue > 0 ? Math.round((mv / totalSelectedValue) * 10_000) : 0,
      observationCount: datePrices.size
    })
  }

  const n = holdings.length
  const cells: WealthCorrelationCell[] = []
  const matrix: Array<Array<number | null>> = Array.from({ length: n }, () =>
    new Array<number | null>(n).fill(null)
  )
  const highCorrelationPairs: WealthCorrelationMatrixResult['highCorrelationPairs'] = []
  const offDiagonalValues: number[] = []

  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const a = holdings[i]
      const b = holdings[j]

      if (i === j) {
        const sufficient = a.observationCount >= minOverlapDays
        const corr = sufficient ? 1 : null
        matrix[i][j] = corr
        cells.push({
          rowAssetId: a.assetId,
          colAssetId: b.assetId,
          correlation: corr,
          overlapDays: a.observationCount,
          sufficientData: sufficient
        })
        continue
      }

      const mapA = priceMapByAssetId.get(a.assetId)!
      const mapB = priceMapByAssetId.get(b.assetId)!
      const commonDates: string[] = []
      for (const dt of mapA.keys()) {
        if (mapB.has(dt)) commonDates.push(dt)
      }
      commonDates.sort()
      const overlapDays = commonDates.length

      if (overlapDays < minOverlapDays) {
        matrix[i][j] = null
        cells.push({
          rowAssetId: a.assetId,
          colAssetId: b.assetId,
          correlation: null,
          overlapDays,
          sufficientData: false
        })
        continue
      }

      const retA: number[] = []
      const retB: number[] = []
      for (let k = 1; k < commonDates.length; k += 1) {
        const prev = commonDates[k - 1]
        const cur = commonDates[k]
        const pA0 = mapA.get(prev)!
        const pA1 = mapA.get(cur)!
        const pB0 = mapB.get(prev)!
        const pB1 = mapB.get(cur)!
        if (pA0 > 0 && pB0 > 0) {
          retA.push((pA1 - pA0) / pA0)
          retB.push((pB1 - pB0) / pB0)
        }
      }

      const rawCorr = pearsonCorrelation(retA, retB)
      const corr = rawCorr === null ? null : Number(rawCorr.toFixed(4))
      matrix[i][j] = corr
      cells.push({
        rowAssetId: a.assetId,
        colAssetId: b.assetId,
        correlation: corr,
        overlapDays,
        sufficientData: corr !== null
      })

      if (i < j && corr !== null) {
        offDiagonalValues.push(corr)
        if (corr >= WEALTH_CORRELATION_HIGH_THRESHOLD) {
          highCorrelationPairs.push({
            symbolA: a.symbol,
            symbolB: b.symbol,
            correlation: corr,
            overlapDays
          })
        }
      }
    }
  }

  highCorrelationPairs.sort((a, b) => b.correlation - a.correlation)
  const averageOffDiagonalCorrelation =
    offDiagonalValues.length > 0
      ? Number(
          (
            offDiagonalValues.reduce((sum, v) => sum + v, 0) / offDiagonalValues.length
          ).toFixed(4)
        )
      : null

  return {
    asOfDate: cleanAsOf,
    minOverlapDays,
    holdings,
    cells,
    matrix,
    highCorrelationPairs,
    averageOffDiagonalCorrelation
  }
}

// ---------------------------------------------------------------------------
// 3. Portfolio X-Ray 8-Check Health Checklist
// ---------------------------------------------------------------------------

export interface ComputePortfolioXrayInput {
  asOfDate: string
  scope?: ViewScope
  groupScopeKey?: string
  summary: PortfolioSummary
  positions: readonly ComputedPosition[]
  assets: readonly AssetRecord[]
  events: readonly LedgerEventRecord[]
  positionEntries: readonly PositionEntryRecord[]
  feesDrag: FeesDragSummaryResult
  upcomingObligations30dBaseMinor: number
  overdueObligationsCount: number
}

function detectUsWashSaleRiskSymbols(
  assets: readonly AssetRecord[],
  events: readonly LedgerEventRecord[],
  positionEntries: readonly PositionEntryRecord[],
  asOfDate: string
): string[] {
  const assetById = new Map(assets.map((a) => [a.id, a]))
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, asOfDate)
  const activeEvents = events
    .filter(
      (ev) =>
        ev.eventDate <= asOfDate && !reversedEventIds.has(ev.id) && !reversalEventIds.has(ev.id)
    )
    .sort((a, b) => compareChronological(a.eventDate, a.seqInDay, a.id, b.eventDate, b.seqInDay, b.id))

  const entriesByEvent = new Map<string, PositionEntryRecord[]>()
  for (const pe of positionEntries) {
    const list = entriesByEvent.get(pe.eventId)
    if (list) list.push(pe)
    else entriesByEvent.set(pe.eventId, [pe])
  }

  // Track running FIFO-like average unit cost per US symbol & detect loss-SELLs with a BUY/DRIP within ±30 days
  const buyDatesBySymbol = new Map<string, string[]>()
  const runningBySymbol = new Map<string, { qty: number; costMinor: number }>()
  const lossSells: Array<{ symbol: string; date: string }> = []

  for (const ev of activeEvents) {
    const entries = entriesByEvent.get(ev.id) ?? []
    for (const pe of entries) {
      const asset = assetById.get(pe.assetId)
      if (!asset || asset.market !== 'US') continue
      const sym = asset.symbol.trim().toUpperCase()
      const state = runningBySymbol.get(sym) ?? { qty: 0, costMinor: 0 }

      if (
        ev.eventType === 'BUY' ||
        ev.eventType === 'DRIP' ||
        ev.eventType === 'OPENING_POSITION' ||
        ev.eventType === 'TRANSFER_EXTERNAL'
      ) {
        if (pe.quantityDeltaScaled > 0) {
          state.qty += pe.quantityDeltaScaled
          state.costMinor += pe.costBasisOverrideMinor ?? pe.grossAmountMinor + pe.feeMinor
          runningBySymbol.set(sym, state)
          if (ev.eventType === 'BUY' || ev.eventType === 'DRIP') {
            const dates = buyDatesBySymbol.get(sym) ?? []
            dates.push(ev.eventDate)
            buyDatesBySymbol.set(sym, dates)
          }
        }
      } else if (ev.eventType === 'SELL' && pe.quantityDeltaScaled < 0) {
        const soldQty = Math.abs(pe.quantityDeltaScaled)
        const avgCostSold =
          state.qty > 0 ? Math.round((state.costMinor * soldQty) / state.qty) : 0
        const netProceeds = pe.grossAmountMinor - pe.feeMinor - pe.taxMinor
        if (avgCostSold > 0 && netProceeds < avgCostSold) {
          lossSells.push({ symbol: sym, date: ev.eventDate })
        }
        state.qty = Math.max(0, state.qty - soldQty)
        state.costMinor = Math.max(0, state.costMinor - avgCostSold)
        runningBySymbol.set(sym, state)
      }
    }
  }

  const flaggedSymbols = new Set<string>()
  for (const sell of lossSells) {
    const buys = buyDatesBySymbol.get(sell.symbol) ?? []
    const hasReplacement = buys.some(
      (buyDate) => Math.abs(diffCalendarDays(buyDate, sell.date)) <= US_WASH_SALE_WINDOW_DAYS
    )
    if (hasReplacement) {
      flaggedSymbols.add(sell.symbol)
    }
  }

  return Array.from(flaggedSymbols).sort()
}

/**
 * Evaluates 8 deterministic Portfolio X-Ray health checks with deep-link targets (`actionView`,
 * `actionTab`) and computes a transparent 0..100 portfolio health score.
 */
export function computePortfolioXray(input: ComputePortfolioXrayInput): PortfolioXrayResult {
  const {
    asOfDate,
    scope = input.summary.scope,
    groupScopeKey = input.summary.groupScopeKey ?? ALL_GROUP_SCOPE_KEY,
    summary,
    positions,
    assets,
    events,
    positionEntries,
    feesDrag,
    upcomingObligations30dBaseMinor,
    overdueObligationsCount
  } = input

  const cleanAsOf = asOfDate.slice(0, 10)
  const totalAssets = Math.max(0, summary.totalAssetsBaseMinor)
  const activePositions = positions.filter(
    (p) =>
      p.asset.assetClass !== 'liability' &&
      (p.quantityScaled > 0 || (p.marketValueBaseMinor ?? 0) > 0)
  )

  const checks: PortfolioXrayCheck[] = []

  // 1. Single Holding Concentration (exclude cash & self-occupied illiquid real_estate)
  let maxHoldingWeightPct = 0
  let topHoldingSymbol: string | null = null
  const concentratedSymbols: string[] = []
  if (totalAssets > 0) {
    for (const pos of activePositions) {
      if (pos.asset.assetClass === 'cash' || pos.asset.assetClass === 'real_estate') continue
      const mv = Math.max(0, pos.marketValueBaseMinor ?? 0)
      const pct = (mv / totalAssets) * 100
      if (pct > maxHoldingWeightPct) {
        maxHoldingWeightPct = pct
        topHoldingSymbol = pos.asset.symbol
      }
      if (pct >= 20) {
        concentratedSymbols.push(pos.asset.symbol)
      }
    }
  }
  const roundedHoldingPct = Number(maxHoldingWeightPct.toFixed(1))
  const singleHoldingStatus: PortfolioXrayCheckStatus =
    roundedHoldingPct > 35 ? 'fail' : roundedHoldingPct >= 20 ? 'warn' : 'pass'
  checks.push({
    id: 'single_holding_concentration',
    status: singleHoldingStatus,
    metricValue: roundedHoldingPct,
    metricUnit: 'pct',
    metricDisplay: `${roundedHoldingPct.toFixed(1)}%`,
    affectedSymbols:
      concentratedSymbols.length > 0
        ? concentratedSymbols
        : topHoldingSymbol
          ? [topHoldingSymbol]
          : [],
    detailParams: {
      topSymbol: topHoldingSymbol ?? '--',
      weightPct: roundedHoldingPct
    },
    actionView: 'rebalance',
    actionTab: 'targets'
  })

  // 2. Single Currency Concentration
  let maxCurrencyPct = 0
  let topCurrency: string = summary.baseCurrency
  for (const row of summary.currencyExposure) {
    const pct = row.weightBps / 100
    if (pct > maxCurrencyPct) {
      maxCurrencyPct = pct
      topCurrency = row.currency
    }
  }
  const roundedCurrencyPct = Number(maxCurrencyPct.toFixed(1))
  const singleCurrencyStatus: PortfolioXrayCheckStatus =
    totalAssets === 0
      ? 'pass'
      : roundedCurrencyPct > 90
        ? 'fail'
        : roundedCurrencyPct > 75
          ? 'warn'
          : 'pass'
  checks.push({
    id: 'single_currency_concentration',
    status: singleCurrencyStatus,
    metricValue: roundedCurrencyPct,
    metricUnit: 'pct',
    metricDisplay: `${topCurrency} ${roundedCurrencyPct.toFixed(1)}%`,
    affectedSymbols: [topCurrency],
    detailParams: {
      currency: topCurrency,
      weightPct: roundedCurrencyPct
    },
    actionView: 'rebalance',
    actionTab: 'risk'
  })

  // 3. 30-Day Cash Buffer
  const availCash = Math.max(0, summary.cashAvailableBaseMinor)
  const oblig30 = Math.max(0, upcomingObligations30dBaseMinor)
  let cashBufferStatus: PortfolioXrayCheckStatus
  let cashBufferMetricValue: number
  let cashBufferMetricUnit: PortfolioXrayCheck['metricUnit']
  let cashBufferMetricDisplay: string
  if (oblig30 > 0) {
    const coverage = Number((availCash / oblig30).toFixed(2))
    cashBufferMetricValue = coverage
    cashBufferMetricUnit = 'ratio'
    cashBufferMetricDisplay = `${coverage.toFixed(2)}x`
    cashBufferStatus = coverage < 1 ? 'fail' : coverage < 1.5 ? 'warn' : 'pass'
  } else {
    const cashPct = totalAssets > 0 ? Number(((availCash / totalAssets) * 100).toFixed(1)) : 100
    cashBufferMetricValue = cashPct
    cashBufferMetricUnit = 'pct'
    cashBufferMetricDisplay = `${cashPct.toFixed(1)}%`
    cashBufferStatus = totalAssets === 0 || cashPct >= 5 ? 'pass' : cashPct >= 1 ? 'warn' : 'fail'
  }
  checks.push({
    id: 'cash_buffer_30d',
    status: cashBufferStatus,
    metricValue: cashBufferMetricValue,
    metricUnit: cashBufferMetricUnit,
    metricDisplay: cashBufferMetricDisplay,
    affectedSymbols: [],
    detailParams: {
      coverage: cashBufferMetricValue,
      hasObligations: oblig30 > 0 ? 1 : 0
    },
    actionView: 'obligations',
    actionTab: 'overview'
  })

  // 4. Missing FX Rates
  const missingFxSet = new Set<string>(summary.missingFxCurrencies ?? [])
  for (const pos of activePositions) {
    if (pos.missingFx) missingFxSet.add(pos.asset.currency)
  }
  const missingFxList = Array.from(missingFxSet).sort()
  checks.push({
    id: 'missing_fx_rates',
    status: missingFxList.length > 0 ? 'fail' : 'pass',
    metricValue: missingFxList.length,
    metricUnit: 'count',
    metricDisplay: String(missingFxList.length),
    affectedSymbols: missingFxList,
    detailParams: {
      count: missingFxList.length,
      currencies: missingFxList.join(', ') || '--'
    },
    actionView: 'holdings',
    actionTab: 'quotes'
  })

  // 5. Stale or Missing Quotes
  const staleQuoteSymbols: string[] = []
  let missingPriceCount = 0
  for (const pos of activePositions) {
    if (pos.asset.quoteMode !== 'auto') continue
    if (pos.missingPrice) {
      missingPriceCount += 1
      staleQuoteSymbols.push(pos.asset.symbol)
      continue
    }
    if (pos.isManualOverride) continue
    const marketDate = (pos.navDate ?? pos.quoteAt ?? '').slice(0, 10)
    const maxAge =
      pos.asset.market === 'CN_OTC_FUND' ? XRAY_OTC_NAV_STALE_DAYS : XRAY_QUOTE_STALE_DAYS
    if (!/^\d{4}-\d{2}-\d{2}$/.test(marketDate) || diffCalendarDays(marketDate, cleanAsOf) > maxAge) {
      staleQuoteSymbols.push(pos.asset.symbol)
    }
  }
  const staleStatus: PortfolioXrayCheckStatus =
    missingPriceCount >= 2 || staleQuoteSymbols.length >= 3
      ? 'fail'
      : staleQuoteSymbols.length > 0
        ? 'warn'
        : 'pass'
  checks.push({
    id: 'stale_quotes',
    status: staleStatus,
    metricValue: staleQuoteSymbols.length,
    metricUnit: 'count',
    metricDisplay: String(staleQuoteSymbols.length),
    affectedSymbols: staleQuoteSymbols,
    detailParams: {
      count: staleQuoteSymbols.length,
      missingCount: missingPriceCount
    },
    actionView: 'holdings',
    actionTab: 'overview'
  })

  // 6. High Fee & Tax Drag
  let feeDragStatus: PortfolioXrayCheckStatus = 'pass'
  let feeMetricValue: number = 0
  let feeMetricUnit: PortfolioXrayCheck['metricUnit'] = 'pct'
  let feeMetricDisplay = '0.0%'
  if (feesDrag.dragPctOfGrossGain !== null) {
    feeMetricValue = feesDrag.dragPctOfGrossGain
    feeMetricUnit = 'pct'
    feeMetricDisplay = `${feesDrag.dragPctOfGrossGain.toFixed(1)}%`
    feeDragStatus =
      feesDrag.dragPctOfGrossGain >= 15
        ? 'fail'
        : feesDrag.dragPctOfGrossGain >= 5
          ? 'warn'
          : 'pass'
  } else if (feesDrag.dragBpsOfPortfolioValue !== null) {
    feeMetricValue = feesDrag.dragBpsOfPortfolioValue
    feeMetricUnit = 'bps'
    feeMetricDisplay = `${feesDrag.dragBpsOfPortfolioValue} bps`
    feeDragStatus =
      feesDrag.dragBpsOfPortfolioValue >= 150
        ? 'fail'
        : feesDrag.dragBpsOfPortfolioValue >= 50
          ? 'warn'
          : 'pass'
  }
  checks.push({
    id: 'high_fee_drag',
    status: feeDragStatus,
    metricValue: feeMetricValue,
    metricUnit: feeMetricUnit,
    metricDisplay: feeMetricDisplay,
    affectedSymbols: feesDrag.byAsset.slice(0, 3).map((a) => a.label),
    detailParams: {
      value: feeMetricValue,
      unit: feeMetricUnit
    },
    actionView: 'holdings',
    actionTab: 'activities'
  })

  // 7. US 30-Day Wash Sale Risk
  const washSaleSymbols = detectUsWashSaleRiskSymbols(assets, events, positionEntries, cleanAsOf)
  const washSaleStatus: PortfolioXrayCheckStatus =
    washSaleSymbols.length >= 3 ? 'fail' : washSaleSymbols.length > 0 ? 'warn' : 'pass'
  checks.push({
    id: 'wash_sale_risk',
    status: washSaleStatus,
    metricValue: washSaleSymbols.length,
    metricUnit: 'count',
    metricDisplay: String(washSaleSymbols.length),
    affectedSymbols: washSaleSymbols,
    detailParams: {
      count: washSaleSymbols.length
    },
    actionView: 'holdings',
    actionTab: 'activities'
  })

  // 8. Upcoming Obligations Pressure
  const pressurePct =
    availCash > 0
      ? Number(((oblig30 / availCash) * 100).toFixed(1))
      : oblig30 > 0
        ? 999
        : 0
  const obligationsStatus: PortfolioXrayCheckStatus =
    overdueObligationsCount > 0 || (oblig30 > 0 && oblig30 > availCash)
      ? 'fail'
      : oblig30 > 0 && oblig30 >= availCash * 0.5
        ? 'warn'
        : 'pass'
  checks.push({
    id: 'upcoming_obligations_pressure',
    status: obligationsStatus,
    metricValue: pressurePct,
    metricUnit: 'pct',
    metricDisplay: overdueObligationsCount > 0 ? `${overdueObligationsCount} overdue` : `${pressurePct.toFixed(1)}%`,
    affectedSymbols: [],
    detailParams: {
      pressurePct,
      overdueCount: overdueObligationsCount
    },
    actionView: 'obligations',
    actionTab: 'overview'
  })

  const passCount = checks.filter((c) => c.status === 'pass').length
  const warnCount = checks.filter((c) => c.status === 'warn').length
  const failCount = checks.filter((c) => c.status === 'fail').length
  const score = Math.max(
    0,
    Math.min(100, Math.round(((passCount + warnCount * 0.5) / checks.length) * 100))
  )

  return {
    asOfDate: cleanAsOf,
    scope,
    groupScopeKey,
    score,
    passCount,
    warnCount,
    failCount,
    checks
  }
}
