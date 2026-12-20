// Pure deterministic Personal Trading Behavior Analytics engine for Gildstep v0.12.0.
// Evaluates real BUY & SELL ledger trades against 5/20/60 trading-day forward prices
// (OHLCV-first with price_observations fallback, weekday offsets skipping Sat/Sun),
// detects MA5 high-bias chase buys, measures post-sell regret (+20d > +5%),
// builds the Emotion x Strategy 20d outcome matrix, audits fee/tax friction & holding period,
// and emits 2-4 crisp bilingual personal insights (strictly "个人", never "家庭", zero Emoji).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import type {
  BehaviorFrictionAudit,
  BehaviorHorizonKey,
  BehaviorTagMatrixCell,
  BehaviorTradeOutcomeSummary,
  CurrencyCode,
  Market,
  OhlcvBarRecord,
  PriceObservationRecord,
  TradingBehaviorReviewResult,
  ViewScope
} from '../types/domain'
import { BEHAVIOR_HORIZONS } from '../types/domain'
import { normalizeInstrumentSymbol } from './checkin'
import { addCalendarDays, addWeekdayTradingDays } from './decisionSignals'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

export const BEHAVIOR_HORIZON_DAYS: Record<BehaviorHorizonKey, number> = {
  '5d': 5,
  '20d': 20,
  '60d': 60
}

/** Strict sold-early threshold at +20 trading days: > +500 bps (+5.00%). */
export const SOLD_EARLY_THRESHOLD_BPS = 500

/** P1-13: Maximum tolerated divergence between raw trade price and OHLCV anchor close before flagging split/adjustment mismatch. */
export const ADJUSTMENT_MISMATCH_MAX_DIFF_PCT = 25
export const ADJUSTMENT_MISMATCH_DATE_WINDOW_DAYS = 3

export interface BehaviorTradeInput {
  eventId: string
  eventType: 'BUY' | 'SELL'
  eventDate: string // YYYY-MM-DD
  seqInDay: number
  assetId: string
  instrumentId?: string | null
  symbol: string
  market: Market
  currency: CurrencyCode
  /** Positive trade quantity magnitude scaled by 1e8 */
  quantityScaled: number
  /** Trade execution unit price scaled by 1e6 */
  unitPriceScaled: number
  grossAmountMinor: number
  grossAmountBaseMinor: number
  feeMinor: number
  taxMinor: number
  feeAndTaxBaseMinor: number
  hasJournal: boolean
  emotionTag: string | null
  strategyTag: string | null
}

export interface BehaviorPriorBuyLotInput {
  assetId: string
  eventDate: string
  seqInDay: number
  quantityScaled: number
  /** Optional trade side for pre-window FIFO lot tracking (defaults to `'BUY'` for legacy callers). */
  eventType?: 'BUY' | 'SELL'
}

export type BehaviorPriorTradeEventInput = BehaviorPriorBuyLotInput

export interface ComputeTradingBehaviorInput {
  asOfDate: string
  computedAt?: string
  /** Optional window start date (`YYYY-MM-DD`): trades strictly before `fromDate` feed FIFO history (both BUY & SELL) without counting toward window metrics. */
  fromDate?: string
  /** Optional window end date (`YYYY-MM-DD`). */
  toDate?: string
  scope: ViewScope
  baseCurrency: CurrencyCode
  trades: readonly BehaviorTradeInput[]
  priorBuyHistory?: readonly BehaviorPriorBuyLotInput[]
  /** Optional pre-window BUY & SELL trade history for accurate FIFO holding-period tracking. */
  priorTradeHistory?: readonly BehaviorPriorTradeEventInput[]
  ohlcvBarsByKey?: ReadonlyMap<string, readonly OhlcvBarRecord[]>
  priceObservationsByInstrumentId?: ReadonlyMap<string, readonly PriceObservationRecord[]>
}

interface CleanBarPoint {
  date: string
  closeScaled: number
}

interface HorizonAccumulator {
  sampleCount: number
  evaluatedCount: number
  returnBpsSum: bigint
  winCount: number
  chaseEvaluatedCount: number
  chaseReturnBpsSum: bigint
}

interface MatrixCellAccumulator {
  emotionTag: string
  strategyTag: string
  tradeCount: number
  buyCount: number
  sellCount: number
  evaluated20dCount: number
  return20dSum: bigint
  win20dCount: number
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function makeBehaviorSeriesKey(market: Market, symbol: string): string {
  const norm = normalizeInstrumentSymbol(market, symbol)
  const effective = norm.length > 0 ? norm : symbol.trim().toUpperCase()
  return `${market}:${effective}`
}

function parseIsoUtc(isoDate: string): Date | null {
  const match = ISO_DATE_RE.exec(isoDate.trim())
  if (!match) return null
  const y = Number.parseInt(match[1], 10)
  const m = Number.parseInt(match[2], 10)
  const d = Number.parseInt(match[3], 10)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return dt
}

function isWeekendIso(isoDate: string): boolean {
  const dt = parseIsoUtc(isoDate)
  if (!dt) return true
  const dow = dt.getUTCDay()
  return dow === 0 || dow === 6
}

function diffCalendarDaysIso(earlierIso: string, laterIso: string): number {
  const a = parseIsoUtc(earlierIso)
  const b = parseIsoUtc(laterIso)
  if (!a || !b) return 0
  return Math.round((b.getTime() - a.getTime()) / 86_400_000)
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function formatSignedBpsPct(bps: number): string {
  const pct = (bps / 100).toFixed(2)
  return bps > 0 ? `+${pct}%` : `${pct}%`
}

function formatBpsPct(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}

function normalizeOhlcvSeries(
  bars: readonly OhlcvBarRecord[] | undefined,
  asOfDate: string
): CleanBarPoint[] {
  if (!bars || bars.length === 0) return []
  const byDate = new Map<string, number>()
  for (const b of bars) {
    if (!b || !ISO_DATE_RE.test(b.barDate)) continue
    if (b.barDate > asOfDate) continue
    if (isWeekendIso(b.barDate)) continue
    if (!Number.isFinite(b.closeScaled) || b.closeScaled <= 0) continue
    byDate.set(b.barDate, Math.trunc(b.closeScaled))
  }
  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, closeScaled]) => ({ date, closeScaled }))
}

function normalizeObservationSeries(
  observations: readonly PriceObservationRecord[] | undefined,
  asOfDate: string
): CleanBarPoint[] {
  if (!observations || observations.length === 0) return []
  const valid = observations
    .filter((obs) => {
      if (!obs || !ISO_DATE_RE.test(obs.tradeDate)) return false
      if (obs.tradeDate > asOfDate) return false
      if (isWeekendIso(obs.tradeDate)) return false
      if (obs.firstAvailableAt && obs.firstAvailableAt.slice(0, 10) > asOfDate) return false
      return Number.isFinite(obs.priceScaled) && obs.priceScaled > 0
    })
    .sort(
      (a, b) =>
        a.tradeDate.localeCompare(b.tradeDate) || a.observedAt.localeCompare(b.observedAt)
    )

  const byDate = new Map<string, number>()
  for (const obs of valid) {
    byDate.set(obs.tradeDate, Math.trunc(obs.priceScaled))
  }
  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, closeScaled]) => ({ date, closeScaled }))
}

function lookupForwardPriceInSeries(
  series: readonly CleanBarPoint[],
  tradeDate: string,
  tradingDays: number,
  asOfDate: string,
  allowIndexStep: boolean
): number | null {
  if (series.length === 0) return null

  const weekdayTarget = addWeekdayTradingDays(tradeDate, tradingDays)
  if (weekdayTarget > asOfDate) {
    return null
  }

  // Primary OHLCV trading-day step when tradeDate is anchored inside a dense trading-day bar series
  if (allowIndexStep) {
    let anchorIdx = -1
    for (let i = 0; i < series.length; i += 1) {
      if (series[i].date <= tradeDate) {
        anchorIdx = i
      } else {
        break
      }
    }
    if (anchorIdx >= 0) {
      const anchorGap = diffCalendarDaysIso(series[anchorIdx].date, tradeDate)
      const targetIdx = anchorIdx + tradingDays
      if (anchorGap >= 0 && anchorGap <= 4 && targetIdx < series.length) {
        const candidate = series[targetIdx]
        const spanDays = diffCalendarDaysIso(tradeDate, candidate.date)
        const maxAllowedSpan = Math.ceil(tradingDays * 1.8) + 14
        if (
          candidate.date > tradeDate &&
          candidate.date <= asOfDate &&
          !isWeekendIso(candidate.date) &&
          spanDays > 0 &&
          spanDays <= maxAllowedSpan
        ) {
          return candidate.closeScaled
        }
      }
    }
  }

  // Fallback: match exact weekdayTarget, else first weekday within [weekdayTarget, weekdayTarget + 7d] <= asOfDate
  const maxAfterTarget = addCalendarDays(weekdayTarget, 7)
  const effectiveUpper = maxAfterTarget < asOfDate ? maxAfterTarget : asOfDate

  for (let i = 0; i < series.length; i += 1) {
    const pt = series[i]
    if (pt.date < weekdayTarget) continue
    if (pt.date <= effectiveUpper) {
      return pt.closeScaled
    }
    break
  }

  // Holiday fallback: last weekday observation within [weekdayTarget - 3d, weekdayTarget) strictly after tradeDate
  const minBeforeTarget = addCalendarDays(weekdayTarget, -3)
  for (let i = series.length - 1; i >= 0; i -= 1) {
    const pt = series[i]
    if (pt.date >= weekdayTarget) continue
    if (pt.date >= minBeforeTarget && pt.date > tradeDate) {
      return pt.closeScaled
    }
    if (pt.date < minBeforeTarget) break
  }

  return null
}

/**
 * P1-13: Locates the closest OHLCV bar on or within `±maxCalendarDays` of `tradeDate`.
 * Exact date match wins; ties break in favor of the bar on/before `tradeDate`.
 */
function findNearestOhlcvBarWithinDays(
  ohlcvSeries: readonly CleanBarPoint[],
  tradeDate: string,
  maxCalendarDays = ADJUSTMENT_MISMATCH_DATE_WINDOW_DAYS
): CleanBarPoint | null {
  if (ohlcvSeries.length === 0) return null
  let best: CleanBarPoint | null = null
  let bestAbsDiff = Number.POSITIVE_INFINITY

  for (let i = 0; i < ohlcvSeries.length; i += 1) {
    const bar = ohlcvSeries[i]
    const signedDiff = diffCalendarDaysIso(tradeDate, bar.date)
    const absDiff = Math.abs(signedDiff)
    if (absDiff > maxCalendarDays) {
      if (signedDiff > maxCalendarDays) break
      continue
    }
    if (
      absDiff < bestAbsDiff ||
      (absDiff === bestAbsDiff && best !== null && signedDiff <= 0 && bar.date > best.date)
    ) {
      best = bar
      bestAbsDiff = absDiff
      if (absDiff === 0) break
    }
  }

  return best
}

/**
 * P1-13: Guards against comparing raw unadjusted execution prices against post-split / `qfq`
 * adjusted OHLCV series. Returns `true` when the nearest OHLCV bar within ±3 calendar days of
 * `tradeDate` differs from `tradePriceScaled` by strictly > 25%.
 */
function hasOhlcvAdjustmentMismatch(
  ohlcvSeries: readonly CleanBarPoint[],
  tradeDate: string,
  tradePriceScaled: number
): boolean {
  if (ohlcvSeries.length === 0 || !Number.isFinite(tradePriceScaled) || tradePriceScaled <= 0) {
    return false
  }
  const anchor = findNearestOhlcvBarWithinDays(
    ohlcvSeries,
    tradeDate,
    ADJUSTMENT_MISMATCH_DATE_WINDOW_DAYS
  )
  if (!anchor || anchor.closeScaled <= 0) return false
  const tradeBig = BigInt(Math.trunc(tradePriceScaled))
  const anchorBig = BigInt(Math.trunc(anchor.closeScaled))
  const absDiff = anchorBig > tradeBig ? anchorBig - tradeBig : tradeBig - anchorBig
  return absDiff * 100n > tradeBig * BigInt(ADJUSTMENT_MISMATCH_MAX_DIFF_PCT)
}

/**
 * Checks whether a BUY trade price is strictly > 5% above the pre-trade 5-bar MA (`MA5`).
 * Uses exact BigInt algebra: `tradePrice / (sum5 / 5) > 1.05` <=> `500 * tradePrice > 105 * sum5`.
 * Returns `null` when fewer than 5 pre-trade OHLCV bars are available.
 */
function detectChaseEntryFromOhlcv(
  ohlcvSeries: readonly CleanBarPoint[],
  tradeDate: string,
  tradePriceScaled: number
): boolean | null {
  if (ohlcvSeries.length < 5 || tradePriceScaled <= 0) return null

  const strictPrior: CleanBarPoint[] = []
  for (let i = 0; i < ohlcvSeries.length; i += 1) {
    if (ohlcvSeries[i].date < tradeDate) {
      strictPrior.push(ohlcvSeries[i])
    } else {
      break
    }
  }

  let windowBars: readonly CleanBarPoint[] | null = null
  if (strictPrior.length >= 5) {
    windowBars = strictPrior.slice(-5)
  } else {
    // Allow 5 bars ending on tradeDate only if strictPrior had 4 bars and tradeDate itself has a bar
    const upToTrade = ohlcvSeries.filter((b) => b.date <= tradeDate)
    if (upToTrade.length >= 5) {
      windowBars = upToTrade.slice(-5)
    }
  }

  if (!windowBars || windowBars.length < 5) return null

  let sum5Big = 0n
  for (const bar of windowBars) {
    sum5Big += BigInt(bar.closeScaled)
  }
  if (sum5Big <= 0n) return null

  return BigInt(Math.trunc(tradePriceScaled)) * 500n > sum5Big * 105n
}

function calcForwardReturnBps(tradePriceScaled: number, futureCloseScaled: number): number {
  const baseBig = BigInt(Math.trunc(tradePriceScaled))
  const futureBig = BigInt(Math.trunc(futureCloseScaled))
  return toSafeNumber(
    mulDivHalfEven(futureBig - baseBig, BPS_SCALE_BIGINT, baseBig),
    'behavior.forwardReturnBps'
  )
}

function createHorizonAcc(): HorizonAccumulator {
  return {
    sampleCount: 0,
    evaluatedCount: 0,
    returnBpsSum: 0n,
    winCount: 0,
    chaseEvaluatedCount: 0,
    chaseReturnBpsSum: 0n
  }
}

function finalizeHorizonOutcome(
  horizon: BehaviorHorizonKey,
  acc: HorizonAccumulator
): BehaviorTradeOutcomeSummary {
  const avgReturnBps =
    acc.evaluatedCount > 0
      ? toSafeNumber(
          mulDivHalfEven(acc.returnBpsSum, 1n, BigInt(acc.evaluatedCount)),
          `behavior.${horizon}.avgReturnBps`
        )
      : null
  const winRateBps =
    acc.evaluatedCount > 0
      ? toSafeNumber(
          mulDivHalfEven(BigInt(acc.winCount), BPS_SCALE_BIGINT, BigInt(acc.evaluatedCount)),
          `behavior.${horizon}.winRateBps`
        )
      : null
  const chaseAvgReturnBps =
    acc.chaseEvaluatedCount > 0
      ? toSafeNumber(
          mulDivHalfEven(acc.chaseReturnBpsSum, 1n, BigInt(acc.chaseEvaluatedCount)),
          `behavior.${horizon}.chaseAvgReturnBps`
        )
      : null

  return {
    horizon,
    sampleCount: acc.sampleCount,
    evaluatedCount: acc.evaluatedCount,
    avgReturnBps,
    winRateBps,
    chaseEntryCount: acc.chaseEvaluatedCount,
    chaseAvgReturnBps
  }
}

function estimateAverageHoldingDays(
  trades: readonly BehaviorTradeInput[],
  priorHistory: readonly BehaviorPriorTradeEventInput[] | undefined,
  asOfDate: string
): number | null {
  if (trades.length === 0) return null

  type TimelineItem = {
    assetId: string
    eventDate: string
    seqInDay: number
    kind: 'BUY' | 'SELL'
    qtyBig: bigint
    inWindow: boolean
  }

  const timeline: TimelineItem[] = []
  for (const prior of priorHistory ?? []) {
    const qty = Math.abs(Math.trunc(prior.quantityScaled))
    if (qty <= 0) continue
    timeline.push({
      assetId: prior.assetId,
      eventDate: prior.eventDate,
      seqInDay: prior.seqInDay,
      kind: prior.eventType === 'SELL' ? 'SELL' : 'BUY',
      qtyBig: BigInt(qty),
      inWindow: false
    })
  }
  for (const t of trades) {
    const qty = Math.abs(Math.trunc(t.quantityScaled))
    if (qty <= 0) continue
    timeline.push({
      assetId: t.assetId,
      eventDate: t.eventDate,
      seqInDay: t.seqInDay,
      kind: t.eventType,
      qtyBig: BigInt(qty),
      inWindow: true
    })
  }

  timeline.sort(
    (a, b) =>
      a.eventDate.localeCompare(b.eventDate) ||
      a.seqInDay - b.seqInDay ||
      (a.kind === b.kind ? 0 : a.kind === 'BUY' ? -1 : 1)
  )

  const openLotsByAsset = new Map<string, Array<{ date: string; qtyBig: bigint }>>()
  const sellHoldingDaysSamples: number[] = []

  for (const item of timeline) {
    if (item.kind === 'BUY') {
      const lots = openLotsByAsset.get(item.assetId) ?? []
      lots.push({ date: item.eventDate, qtyBig: item.qtyBig })
      openLotsByAsset.set(item.assetId, lots)
      continue
    }

    const lots = openLotsByAsset.get(item.assetId) ?? []
    let remainingSell = item.qtyBig
    let weightedDaysBig = 0n
    let matchedQtyBig = 0n

    while (remainingSell > 0n && lots.length > 0) {
      const head = lots[0]
      const matched = head.qtyBig <= remainingSell ? head.qtyBig : remainingSell
      const holdDays = Math.max(0, diffCalendarDaysIso(head.date, item.eventDate))
      weightedDaysBig += BigInt(holdDays) * matched
      matchedQtyBig += matched
      head.qtyBig -= matched
      remainingSell -= matched
      if (head.qtyBig === 0n) {
        lots.shift()
      }
    }

    if (item.inWindow && matchedQtyBig > 0n) {
      const sellAvgDaysScaled = mulDivHalfEven(weightedDaysBig, 10n, matchedQtyBig)
      sellHoldingDaysSamples.push(Number(sellAvgDaysScaled) / 10)
    }
  }

  if (sellHoldingDaysSamples.length > 0) {
    const avg =
      sellHoldingDaysSamples.reduce((acc, v) => acc + v, 0) / sellHoldingDaysSamples.length
    return roundTo(avg, 1)
  }

  // Fallback for buy-only ledgers: average age of in-window BUY trades through asOfDate
  const inWindowBuys = trades.filter((t) => t.eventType === 'BUY')
  if (inWindowBuys.length === 0) return null
  const sumDays = inWindowBuys.reduce(
    (acc, t) => acc + Math.max(0, diffCalendarDaysIso(t.eventDate, asOfDate)),
    0
  )
  return roundTo(sumDays / inWindowBuys.length, 1)
}

function buildTopInsights(params: {
  buyOutcomes: Record<BehaviorHorizonKey, BehaviorTradeOutcomeSummary>
  sellRegretOutcomes: Record<BehaviorHorizonKey, BehaviorTradeOutcomeSummary>
  tagMatrix: readonly BehaviorTagMatrixCell[]
  frictionAudit: BehaviorFrictionAudit
  adjustmentMismatchCount: number
  locale: AppLocale
}): string[] {
  const {
    buyOutcomes,
    sellRegretOutcomes,
    tagMatrix,
    frictionAudit,
    adjustmentMismatchCount,
    locale
  } = params
  const insights: string[] = []

  if (frictionAudit.totalTrades === 0) {
    if (locale === 'en') {
      return [
        'Record real personal BUY and SELL trades to unlock 5/20/60 trading-day forward performance and sell-regret audits.',
        'Sync daily K-lines and tag emotion & strategy in your Trade Journal to measure personal discipline and chase-entry risk.'
      ]
    }
    return [
      '记录真实个人买入与卖出成交后，即可开启成交后 5 / 20 / 60 交易日的后验收益与卖飞审计。',
      '同步历史日 K 线并在交易复盘日记中标注情绪与策略标签，可量化个人追高倾向与不同策略的真实胜率。'
    ]
  }

  // 0. P1-13 split/adjustment mismatch diagnostic warning
  if (adjustmentMismatchCount > 0) {
    insights.push(
      locale === 'en'
        ? `Skipped forward-return and chase-buy scoring for ${adjustmentMismatchCount} personal trade(s) whose raw price diverged >25% from adjusted OHLCV bars (likely post-trade split or qfq mismatch).`
        : `检测到 ${adjustmentMismatchCount} 笔个人成交价与复权日 K 线收盘价偏差超 25%（疑似除权或拆股口径不一致），已跳过失真后验收益与追高判定。`
    )
  }

  // 1. Post-buy 20D performance (or 5D if 20D not yet elapsed)
  const primaryBuy =
    buyOutcomes['20d'].evaluatedCount > 0
      ? buyOutcomes['20d']
      : buyOutcomes['5d'].evaluatedCount > 0
        ? buyOutcomes['5d']
        : null
  if (primaryBuy && primaryBuy.avgReturnBps !== null && primaryBuy.winRateBps !== null) {
    const horizonDays = BEHAVIOR_HORIZON_DAYS[primaryBuy.horizon]
    const retStr = formatSignedBpsPct(primaryBuy.avgReturnBps)
    const winStr = formatBpsPct(primaryBuy.winRateBps)
    insights.push(
      locale === 'en'
        ? `Personal buys averaged ${retStr} over +${horizonDays} trading days with a ${winStr} win rate (${primaryBuy.evaluatedCount}/${primaryBuy.sampleCount} evaluated).`
        : `个人买入后 ${horizonDays} 个交易日平均变动 ${retStr}，胜率 ${winStr}（已评估 ${primaryBuy.evaluatedCount}/${primaryBuy.sampleCount} 笔）。`
    )
  }

  // 2. High-bias chase buy audit
  if (frictionAudit.chaseBuyRatioPct !== null) {
    if (frictionAudit.chaseBuyRatioPct > 0) {
      const chase20d = buyOutcomes['20d'].chaseAvgReturnBps
      const chaseDetailEn =
        chase20d !== null ? ` (20D avg ${formatSignedBpsPct(chase20d)})` : ''
      const chaseDetailZh =
        chase20d !== null ? `（20 交易日均值 ${formatSignedBpsPct(chase20d)}）` : ''
      insights.push(
        locale === 'en'
          ? `${frictionAudit.chaseBuyRatioPct}% of checked personal buys were entered >5% above MA5${chaseDetailEn}; stage pullback tranches to avoid chasing.`
          : `已校验的个人买入中有 ${frictionAudit.chaseBuyRatioPct}% 高于 5 日均线 +5% 追高入场${chaseDetailZh}，建议通过盘前模拟分批回踩介入。`
      )
    } else {
      insights.push(
        locale === 'en'
          ? 'None of your checked personal buys chased >5% above MA5, showing disciplined entry timing.'
          : '已校验的个人买入均未在偏离 5 日均线超 5% 时追高，入场节奏保持克制。'
      )
    }
  }

  // 3. Sold-early / post-sell regret audit
  if (frictionAudit.soldEarlyRatioPct !== null) {
    const sell20d = sellRegretOutcomes['20d']
    const avgAfterSell =
      sell20d.avgReturnBps !== null ? formatSignedBpsPct(sell20d.avgReturnBps) : null
    if (frictionAudit.soldEarlyRatioPct >= 40) {
      insights.push(
        locale === 'en'
          ? `${frictionAudit.soldEarlyRatioPct}% of evaluated personal sells rallied >+5% over the next 20 trading days${avgAfterSell ? ` (avg ${avgAfterSell})` : ''}; consider scaling out in tranches.`
          : `个人卖出后 20 交易日涨超 +5% 的卖飞占比达 ${frictionAudit.soldEarlyRatioPct}%${avgAfterSell ? `（均值 ${avgAfterSell}）` : ''}，可尝试分批止盈而非一次性清仓。`
      )
    } else {
      insights.push(
        locale === 'en'
          ? `Personal sold-early ratio (+20D > +5%) is ${frictionAudit.soldEarlyRatioPct}%${avgAfterSell ? ` with ${avgAfterSell} avg post-sell drift` : ''}, indicating steady exit execution.`
          : `个人卖出后 20 交易日卖飞占比为 ${frictionAudit.soldEarlyRatioPct}%${avgAfterSell ? `（卖出后均值 ${avgAfterSell}）` : ''}，整体减仓节奏较为稳健。`
      )
    }
  }

  // 4. Standout Emotion x Strategy matrix cell (evaluated at 20D)
  const evaluatedCells = tagMatrix.filter(
    (c) => c.evaluated20dCount > 0 && c.avg20dReturnBps !== null
  )
  if (evaluatedCells.length > 0 && insights.length < 4) {
    const sortedByReturn = [...evaluatedCells].sort(
      (a, b) => (b.avg20dReturnBps ?? 0) - (a.avg20dReturnBps ?? 0)
    )
    const best = sortedByReturn[0]
    const worst = sortedByReturn[sortedByReturn.length - 1]
    const pick =
      worst.avg20dReturnBps !== null && worst.avg20dReturnBps < 0 && sortedByReturn.length > 1
        ? worst
        : best
    if (pick.avg20dReturnBps !== null) {
      const avgText = formatSignedBpsPct(pick.avg20dReturnBps)
      insights.push(
        locale === 'en'
          ? `In your personal tag matrix, "${pick.emotionTag} x ${pick.strategyTag}" (${pick.evaluated20dCount} evaluated) delivered ${avgText} avg 20D outcome.`
          : `个人标签矩阵中，「${pick.emotionTag} × ${pick.strategyTag}」（已评估 ${pick.evaluated20dCount} 笔）20 交易日平均表现为 ${avgText}。`
      )
    }
  }

  // 5. Journal coverage & fee drag audit (ensures >= 2 insights whenever trades > 0)
  if (insights.length < 4) {
    const feePartEn =
      frictionAudit.feeDragBps !== null
        ? ` and total fee/tax drag is ${formatBpsPct(frictionAudit.feeDragBps)}`
        : ''
    const feePartZh =
      frictionAudit.feeDragBps !== null
        ? `，累计佣金与税费摩擦约 ${formatBpsPct(frictionAudit.feeDragBps)}`
        : ''
    insights.push(
      locale === 'en'
        ? `Personal trade journal coverage is ${frictionAudit.journalCoveragePct}% across ${frictionAudit.totalTrades} trades${feePartEn}.`
        : `个人交易复盘覆盖率为 ${frictionAudit.journalCoveragePct}%（共 ${frictionAudit.totalTrades} 笔买卖）${feePartZh}。`
    )
  }

  // Guarantee at least 2 crisp insights even if OHLCV/price observations are completely empty
  if (insights.length < 2) {
    insights.push(
      locale === 'en'
        ? 'Sync daily K-lines in Settings or Instrument Dossier to unlock 5/20/60 trading-day forward evaluation for your personal trades.'
        : '同步日 K 线行情缓存后，即可为个人历史买卖自动补齐 5 / 20 / 60 交易日后验与追高诊断。'
    )
  }

  return insights.slice(0, 4)
}

/**
 * Pure deterministic Personal Trading Behavior Review engine.
 * Evaluates real BUY/SELL trades against 5d/20d/60d trading-day forward prices
 * (OHLCV-first, price_observations fallback, weekday offsets), builds the
 * Emotion x Strategy matrix, audits friction costs, and produces 2-4 bilingual insights.
 */
export function computeTradingBehaviorReviewPure(
  input: ComputeTradingBehaviorInput,
  locale: AppLocale = getAppLocale()
): TradingBehaviorReviewResult {
  const { asOfDate, scope, baseCurrency } = input
  const fromDate = input.fromDate
  const effectiveToDate =
    input.toDate && input.toDate < asOfDate ? input.toDate : asOfDate
  const unlabeled = locale === 'en' ? 'Untagged' : '未标注'

  // P1-13: Split pre-window BUY & SELL trades into FIFO prior history when `fromDate` is specified
  // directly on `computeTradingBehaviorReviewPure`, and merge with explicit `priorBuyHistory` /
  // `priorTradeHistory` (preserving both BUY and SELL sides so pre-window exits close old lots!).
  const combinedPriorHistory: BehaviorPriorTradeEventInput[] = [
    ...(input.priorBuyHistory ?? []),
    ...(input.priorTradeHistory ?? [])
  ]
  const trades: BehaviorTradeInput[] = []
  for (const t of input.trades) {
    if (fromDate && t.eventDate < fromDate) {
      combinedPriorHistory.push({
        assetId: t.assetId,
        eventDate: t.eventDate,
        seqInDay: t.seqInDay,
        quantityScaled: t.quantityScaled,
        eventType: t.eventType
      })
      continue
    }
    if (t.eventDate > effectiveToDate) continue
    trades.push(t)
  }

  const ohlcvCache = new Map<string, CleanBarPoint[]>()
  const obsCache = new Map<string, CleanBarPoint[]>()

  const getOhlcvSeries = (market: Market, symbol: string): CleanBarPoint[] => {
    const canonicalKey = makeBehaviorSeriesKey(market, symbol)
    const cached = ohlcvCache.get(canonicalKey)
    if (cached) return cached

    const rawKey = `${market}:${symbol.trim().toUpperCase()}`
    const identity = normalizeInstrumentIdentity({ market, symbol })
    const identityCanonicalKey = `${market}:${identity.canonicalSymbol}`
    const identityDisplayKey = `${market}:${identity.displaySymbol}`
    const rawBars =
      input.ohlcvBarsByKey?.get(canonicalKey) ??
      input.ohlcvBarsByKey?.get(rawKey) ??
      input.ohlcvBarsByKey?.get(identityCanonicalKey) ??
      input.ohlcvBarsByKey?.get(identityDisplayKey) ??
      input.ohlcvBarsByKey?.get(identity.identityKey)
    const normalized = normalizeOhlcvSeries(rawBars, asOfDate)
    ohlcvCache.set(canonicalKey, normalized)
    return normalized
  }

  const getObsSeries = (instrumentId: string | null | undefined): CleanBarPoint[] => {
    if (!instrumentId) return []
    const cached = obsCache.get(instrumentId)
    if (cached) return cached
    const normalized = normalizeObservationSeries(
      input.priceObservationsByInstrumentId?.get(instrumentId),
      asOfDate
    )
    obsCache.set(instrumentId, normalized)
    return normalized
  }

  const buyAcc: Record<BehaviorHorizonKey, HorizonAccumulator> = {
    '5d': createHorizonAcc(),
    '20d': createHorizonAcc(),
    '60d': createHorizonAcc()
  }
  const sellAcc: Record<BehaviorHorizonKey, HorizonAccumulator> = {
    '5d': createHorizonAcc(),
    '20d': createHorizonAcc(),
    '60d': createHorizonAcc()
  }

  const matrixMap = new Map<string, MatrixCellAccumulator>()

  let buyCount = 0
  let sellCount = 0
  let journaledCount = 0
  let totalFeeAndTaxBaseBig = 0n
  let totalGrossBaseBig = 0n
  let chaseCheckableBuyCount = 0
  let chaseBuyTotalCount = 0
  let evaluatedSell20dCount = 0
  let soldEarly20dCount = 0
  let adjustmentMismatchCount = 0

  for (const trade of trades) {
    if (trade.eventType === 'BUY') buyCount += 1
    else sellCount += 1

    if (trade.hasJournal) journaledCount += 1
    totalFeeAndTaxBaseBig += BigInt(Math.max(0, Math.trunc(trade.feeAndTaxBaseMinor)))
    totalGrossBaseBig += BigInt(Math.max(0, Math.trunc(trade.grossAmountBaseMinor)))

    const ohlcvSeries = getOhlcvSeries(trade.market, trade.symbol)
    const obsSeries = getObsSeries(trade.instrumentId)

    // P1-13: Split / qfq basis consistency guard before comparing raw execution price to OHLCV bars
    const ohlcvBasisMismatch = hasOhlcvAdjustmentMismatch(
      ohlcvSeries,
      trade.eventDate,
      trade.unitPriceScaled
    )
    if (ohlcvBasisMismatch) {
      adjustmentMismatchCount += 1
    }

    let isChaseBuy: boolean | null = null
    if (trade.eventType === 'BUY' && !ohlcvBasisMismatch) {
      isChaseBuy = detectChaseEntryFromOhlcv(ohlcvSeries, trade.eventDate, trade.unitPriceScaled)
      if (isChaseBuy !== null) {
        chaseCheckableBuyCount += 1
        if (isChaseBuy) chaseBuyTotalCount += 1
      }
    }

    let return20dBps: number | null = null

    for (const h of BEHAVIOR_HORIZONS) {
      const targetAcc = trade.eventType === 'BUY' ? buyAcc[h] : sellAcc[h]
      targetAcc.sampleCount += 1

      if (trade.unitPriceScaled <= 0 || ohlcvBasisMismatch) continue

      const horizonDays = BEHAVIOR_HORIZON_DAYS[h]
      const futureClose =
        lookupForwardPriceInSeries(ohlcvSeries, trade.eventDate, horizonDays, asOfDate, true) ??
        lookupForwardPriceInSeries(obsSeries, trade.eventDate, horizonDays, asOfDate, false)

      if (futureClose === null || futureClose <= 0) continue

      const retBps = calcForwardReturnBps(trade.unitPriceScaled, futureClose)
      targetAcc.evaluatedCount += 1
      targetAcc.returnBpsSum += BigInt(retBps)

      if (trade.eventType === 'BUY') {
        if (retBps > 0) targetAcc.winCount += 1
        if (isChaseBuy === true) {
          targetAcc.chaseEvaluatedCount += 1
          targetAcc.chaseReturnBpsSum += BigInt(retBps)
        }
      } else {
        if (retBps < 0) targetAcc.winCount += 1
      }

      if (h === '20d') {
        return20dBps = retBps
        if (trade.eventType === 'SELL') {
          evaluatedSell20dCount += 1
          if (retBps > SOLD_EARLY_THRESHOLD_BPS) {
            soldEarly20dCount += 1
          }
        }
      }
    }

    if (trade.hasJournal) {
      const emotion = trade.emotionTag?.trim() || unlabeled
      const strategy = trade.strategyTag?.trim() || unlabeled
      const cellKey = `${emotion}\u0000${strategy}`
      let cell = matrixMap.get(cellKey)
      if (!cell) {
        cell = {
          emotionTag: emotion,
          strategyTag: strategy,
          tradeCount: 0,
          buyCount: 0,
          sellCount: 0,
          evaluated20dCount: 0,
          return20dSum: 0n,
          win20dCount: 0
        }
        matrixMap.set(cellKey, cell)
      }
      cell.tradeCount += 1
      if (trade.eventType === 'BUY') cell.buyCount += 1
      else cell.sellCount += 1

      if (return20dBps !== null) {
        const decisionReturn20d = trade.eventType === 'BUY' ? return20dBps : -return20dBps
        cell.evaluated20dCount += 1
        cell.return20dSum += BigInt(decisionReturn20d)
        if (decisionReturn20d > 0) {
          cell.win20dCount += 1
        }
      }
    }
  }

  const buyOutcomes: Record<BehaviorHorizonKey, BehaviorTradeOutcomeSummary> = {
    '5d': finalizeHorizonOutcome('5d', buyAcc['5d']),
    '20d': finalizeHorizonOutcome('20d', buyAcc['20d']),
    '60d': finalizeHorizonOutcome('60d', buyAcc['60d'])
  }

  const sellRegretOutcomes: Record<BehaviorHorizonKey, BehaviorTradeOutcomeSummary> = {
    '5d': finalizeHorizonOutcome('5d', sellAcc['5d']),
    '20d': finalizeHorizonOutcome('20d', sellAcc['20d']),
    '60d': finalizeHorizonOutcome('60d', sellAcc['60d'])
  }

  const tagMatrix: BehaviorTagMatrixCell[] = Array.from(matrixMap.values())
    .map((cell) => ({
      emotionTag: cell.emotionTag,
      strategyTag: cell.strategyTag,
      tradeCount: cell.tradeCount,
      buyCount: cell.buyCount,
      sellCount: cell.sellCount,
      evaluated20dCount: cell.evaluated20dCount,
      avg20dReturnBps:
        cell.evaluated20dCount > 0
          ? toSafeNumber(
              mulDivHalfEven(cell.return20dSum, 1n, BigInt(cell.evaluated20dCount)),
              'behavior.matrix.avg20dReturnBps'
            )
          : null,
      winRate20dBps:
        cell.evaluated20dCount > 0
          ? toSafeNumber(
              mulDivHalfEven(
                BigInt(cell.win20dCount),
                BPS_SCALE_BIGINT,
                BigInt(cell.evaluated20dCount)
              ),
              'behavior.matrix.winRate20dBps'
            )
          : null
    }))
    .sort((a, b) => {
      if (b.tradeCount !== a.tradeCount) return b.tradeCount - a.tradeCount
      if (b.evaluated20dCount !== a.evaluated20dCount) {
        return b.evaluated20dCount - a.evaluated20dCount
      }
      return (
        a.emotionTag.localeCompare(b.emotionTag) ||
        a.strategyTag.localeCompare(b.strategyTag)
      )
    })

  const totalTrades = trades.length
  const journalCoveragePct =
    totalTrades > 0 ? roundTo((journaledCount / totalTrades) * 100, 1) : 0
  const totalFeeAndTaxBaseMinor = toSafeNumber(
    totalFeeAndTaxBaseBig,
    'behavior.totalFeeAndTaxBaseMinor'
  )
  const feeDragBps =
    totalGrossBaseBig > 0n
      ? toSafeNumber(
          mulDivHalfEven(totalFeeAndTaxBaseBig, BPS_SCALE_BIGINT, totalGrossBaseBig),
          'behavior.feeDragBps'
        )
      : null
  const chaseBuyRatioPct =
    chaseCheckableBuyCount > 0
      ? roundTo((chaseBuyTotalCount / chaseCheckableBuyCount) * 100, 1)
      : null
  const soldEarlyRatioPct =
    evaluatedSell20dCount > 0
      ? roundTo((soldEarly20dCount / evaluatedSell20dCount) * 100, 1)
      : null
  const avgHoldingDaysEstimate = estimateAverageHoldingDays(
    trades,
    combinedPriorHistory,
    asOfDate
  )

  const frictionAudit: BehaviorFrictionAudit = {
    totalTrades,
    buyCount,
    sellCount,
    journalCoveragePct,
    totalFeeAndTaxBaseMinor,
    feeDragBps,
    chaseBuyRatioPct,
    soldEarlyRatioPct,
    avgHoldingDaysEstimate,
    adjustmentMismatchCount
  }

  const topInsights = buildTopInsights({
    buyOutcomes,
    sellRegretOutcomes,
    tagMatrix,
    frictionAudit,
    adjustmentMismatchCount,
    locale
  })

  return {
    asOfDate,
    scope,
    baseCurrency,
    buyOutcomes,
    sellRegretOutcomes,
    tagMatrix,
    frictionAudit,
    topInsights,
    adjustmentMismatchCount,
    computedAt: input.computedAt ?? new Date().toISOString()
  }
}
