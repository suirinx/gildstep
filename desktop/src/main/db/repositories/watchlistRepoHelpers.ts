// Pure deterministic Watchlist Repository Helpers for Gildstep v1.4.0 (P2-05 Modularization).
// Extracted so `portfolioRepo.ts` and `portfolioInsights.ts` can delegate SQLite row mapping,
// BigInt trigger status evaluation, and 3-segment watchlist next-action computation without
// duplicating domain logic or coupling pure computations to SQLite I/O.

import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import { BPS_SCALE } from '../../../shared/engine/money'
import {
  computeWatchlistNextActions,
  getWatchlistChangeLabel,
  type ComputeWatchlistNextActionsInput
} from '../../../shared/engine/riskExposure'
import type {
  AssetClass,
  CurrencyCode,
  DecisionSignalRecord,
  Market,
  PriceUnit,
  WatchlistItemRecord,
  WatchlistNextActionItem,
  WatchlistTriggerStatus
} from '../../../shared/types/domain'

export { getWatchlistChangeLabel }
export type { ComputeWatchlistNextActionsInput }

export interface WatchlistItemRow {
  id: string
  instrument_id: string | null
  market: Market
  symbol: string
  name: string
  currency: CurrencyCode
  price_unit: PriceUnit
  asset_class: AssetClass
  target_buy_price_scaled: number | null
  drawdown_from_high_bps: number | null
  high_52w_price_scaled: number | null
  thesis_note: string | null
  strategy_tag: string | null
  latest_price_scaled: number | null
  latest_quote_at: string | null
  latest_quote_fetched_at?: string | null
  latest_quote_source?: string | null
  alert_rule_id: string | null
  created_at: string
  updated_at: string
}

/**
 * Pure exact-BigInt trigger evaluator for a watchlist item row.
 * Evaluates `target_hit` before `drawdown_hit`, falling back to `watching`.
 */
export function computeWatchlistTriggerStatus(r: {
  latest_price_scaled: number | null
  target_buy_price_scaled: number | null
  drawdown_from_high_bps: number | null
  high_52w_price_scaled: number | null
}): WatchlistTriggerStatus {
  if (r.latest_price_scaled === null || r.latest_price_scaled <= 0) {
    return 'watching'
  }
  if (
    r.target_buy_price_scaled !== null &&
    r.target_buy_price_scaled > 0 &&
    r.latest_price_scaled <= r.target_buy_price_scaled
  ) {
    return 'target_hit'
  }
  if (
    r.drawdown_from_high_bps !== null &&
    r.drawdown_from_high_bps > 0 &&
    r.high_52w_price_scaled !== null &&
    r.high_52w_price_scaled > 0
  ) {
    const lhs = BigInt(r.latest_price_scaled) * BigInt(BPS_SCALE)
    const rhs = BigInt(r.high_52w_price_scaled) * BigInt(BPS_SCALE - r.drawdown_from_high_bps)
    if (lhs <= rhs) {
      return 'drawdown_hit'
    }
  }
  return 'watching'
}

/**
 * Maps a raw SQLite `watchlist_items` row into the canonical `WatchlistItemRecord`.
 */
export function mapWatchlistItemRow(r: WatchlistItemRow): WatchlistItemRecord {
  return {
    id: r.id,
    instrumentId: r.instrument_id,
    market: r.market,
    symbol: r.symbol,
    name: r.name,
    currency: r.currency,
    priceUnit: r.price_unit,
    assetClass: r.asset_class,
    targetBuyPriceScaled: r.target_buy_price_scaled,
    drawdownFromHighBps: r.drawdown_from_high_bps,
    high52wPriceScaled: r.high_52w_price_scaled,
    thesisNote: r.thesis_note,
    strategyTag: r.strategy_tag,
    latestPriceScaled: r.latest_price_scaled,
    latestQuoteAt: r.latest_quote_at,
    latestQuoteSource: r.latest_quote_source ?? null,
    alertRuleId: r.alert_rule_id,
    triggerStatus: computeWatchlistTriggerStatus(r),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export interface ComputeWatchlistNextActionsPureInput {
  watchlist?: ReadonlyArray<WatchlistItemRecord>
  rows?: ReadonlyArray<WatchlistItemRow>
  activeSignals?: ReadonlyArray<DecisionSignalRecord>
  latestReportIdByInstrumentKey?: Record<string, string>
  latestReportIdBySymbol?: Record<string, string>
}

/**
 * Pure deterministic watchlist next-action computation helper for `portfolioRepo.ts`
 * and `portfolioInsights.ts`. Accepts either pre-mapped `WatchlistItemRecord[]` or raw
 * SQLite `WatchlistItemRow[]` and delegates to the canonical shared next-action engine.
 */
export function computeWatchlistNextActionsPure(
  input: ComputeWatchlistNextActionsPureInput,
  locale: AppLocale = getAppLocale()
): WatchlistNextActionItem[] {
  const watchlistItems: WatchlistItemRecord[] =
    input.watchlist !== undefined
      ? [...input.watchlist]
      : (input.rows ?? []).map(mapWatchlistItemRow)

  return computeWatchlistNextActions(
    {
      watchlist: watchlistItems,
      activeSignals: input.activeSignals ? [...input.activeSignals] : undefined,
      latestReportIdByInstrumentKey: input.latestReportIdByInstrumentKey,
      latestReportIdBySymbol: input.latestReportIdBySymbol
    },
    locale
  )
}
