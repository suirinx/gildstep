// v0.7 Portfolio insight queries: Return Attribution Waterfall + Data Health,
// Four-Bucket Liquidity, 6-Flag Risk Exposure and Watchlist Next-Actions.
//
// All math is delegated to pure engines in `shared/engine/*`; this module gathers
// accurate as-of inputs, verifies every resolved FX leg (including cross-rate pivots),
// enforces endpoint valuation coverage, separates available vs frozen cash, scopes
// mandatory obligations cleanly, and avoids double-counting liability holdings.

import { tShared } from '../../../shared/i18n/core'
import { getAppLocale } from '../../../shared/i18n/locale'
import type { AppLocale } from '../../../shared/i18n/types'
import type {
  BackupSandboxDrillResult,
  CashAccountBalance,
  ComputedPosition,
  CurrencyCode,
  DataHealthSummary,
  FourBucketLiquidityResult,
  FxRateRecord,
  PortfolioRiskExposureResult,
  ViewScope,
  WaterfallAndHealthBundle,
  WatchlistNextActionItem
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY } from '../../../shared/types/domain'
import type {
  GetFourBucketsInput,
  GetRiskExposureInput,
  GetWaterfallAndHealthInput
} from '../../../shared/types/ipc'
import {
  computeDataHealthSummary,
  computeFourBucketLiquidity,
  computeReturnAttributionWaterfall,
  type WaterfallBreakdownInputItem
} from '../../../shared/engine/attributionWaterfall'
import {
  computePortfolioRiskExposure,
  computeWatchlistNextActions,
  type RiskExposurePositionInput
} from '../../../shared/engine/riskExposure'
import { getPreviousMonthEndDate } from '../../../shared/engine/reconciliation'
import { resolveFxRateMicros } from '../../../shared/engine/accounting'
import { convertMinorCurrency, FX_SCALE } from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import type { SqliteEngine } from '../engine'
import type { PortfolioRepository } from './portfolioRepo'
import type { ObligationsRepository } from './obligationsRepo'
import type { ReconciliationRepository } from './reconciliationRepo'
import type { AgentResearchRepository } from './agentResearchRepo'

/** Quote considered stale when its market date lags asOfDate by more than this many days. */
export const QUOTE_STALE_DAYS = 4
/** OTC fund official NAV publishes T+1..T+2; allow a wider window. */
export const OTC_NAV_STALE_DAYS = 6
/** FX quote considered stale when older than this many days. */
export const FX_STALE_DAYS = 4

type BackupDrillReader = () => BackupSandboxDrillResult | null
let backupDrillReader: BackupDrillReader | null = null

/** Registers the process-wide reader for the active profile's last sandbox backup drill result. */
export function setBackupDrillReader(reader: BackupDrillReader | null): void {
  backupDrillReader = reader
}

function readLastBackupDrill(): BackupSandboxDrillResult | null {
  try {
    return backupDrillReader ? backupDrillReader() : null
  } catch {
    return null
  }
}

export interface PortfolioInsightsDeps {
  engine: SqliteEngine
  portfolio: PortfolioRepository
  obligations: ObligationsRepository
  reconciliation: ReconciliationRepository
  agentResearch: AgentResearchRepository
  now: () => Date
}

function diffDays(earlierIsoDate: string, laterIsoDate: string): number {
  const a = Date.parse(`${earlierIsoDate.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIsoDate.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

function isHeldPosition(p: ComputedPosition): boolean {
  return p.quantityScaled > 0 || (p.marketValueBaseMinor != null && p.marketValueBaseMinor !== 0)
}

function filterCashByScope(
  balances: CashAccountBalance[],
  scope: ViewScope,
  groupScopeKey: string
): CashAccountBalance[] {
  return balances.filter((b) => {
    if (scope === 'investment' && !b.includeInInvestment) return false
    if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && b.groupId !== groupScopeKey) return false
    return true
  })
}

/**
 * Resolves the exact FxRateRecord leg(s) used to convert `fromCurrency -> toCurrency`,
 * mirroring `accounting.ts` (direct, inverse, or two-leg pivot via CNY / USD).
 */
function resolveFxLegsForCurrency(
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxMap: Map<string, FxRateRecord>
): FxRateRecord[] | null {
  if (fromCurrency === toCurrency) return []
  const direct = fxMap.get(`${fromCurrency}/${toCurrency}`) ?? fxMap.get(`${toCurrency}/${fromCurrency}`)
  if (direct) return [direct]
  for (const pivot of ['CNY', 'USD'] as const) {
    if (pivot === fromCurrency || pivot === toCurrency) continue
    const leg1 = fxMap.get(`${fromCurrency}/${pivot}`) ?? fxMap.get(`${pivot}/${fromCurrency}`)
    const leg2 = fxMap.get(`${pivot}/${toCurrency}`) ?? fxMap.get(`${toCurrency}/${pivot}`)
    if (leg1 && leg2) return [leg1, leg2]
  }
  return null
}

function isFxLegStale(leg: FxRateRecord, asOfDate: string): boolean {
  if (leg.manualOverrideMicros != null) return false
  const marketDate = (leg.quoteAt ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(marketDate)) return true
  return diffDays(marketDate, asOfDate) > FX_STALE_DAYS
}

export class PortfolioInsights {
  constructor(private readonly deps: PortfolioInsightsDeps) {}

  private todayIso(): string {
    return getTodayIsoInTimezone(this.deps.now(), 'Asia/Shanghai')
  }

  /**
   * Evaluates staleness strictly from each position's as-of valuation timestamp (`navDate`/`quoteAt`)
   * computed for `asOfDate` (never reading live `quotes_cache` for historical dates).
   */
  private isPositionQuoteStale(position: ComputedPosition, asOfDate: string): boolean {
    if (position.missingPrice) return false
    if (position.isManualOverride) return false
    if (position.asset.quoteMode && position.asset.quoteMode !== 'auto') return false
    const marketDate = (position.navDate ?? position.quoteAt ?? '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(marketDate)) return true
    const limit = position.asset.market === 'CN_OTC_FUND' ? OTC_NAV_STALE_DAYS : QUOTE_STALE_DAYS
    return diffDays(marketDate, asOfDate) > limit
  }

  private computeStaleAssetIds(positions: ComputedPosition[], asOfDate: string): Set<string> {
    const stale = new Set<string>()
    for (const p of positions) {
      if (this.isPositionQuoteStale(p, asOfDate)) {
        stale.add(p.assetId)
      }
    }
    return stale
  }

  /**
   * Checks EVERY resolved FX leg (direct, inverse, and cross-rate pivot legs such as
   * `HKD/USD` + `USD/CNY`) using the as-of dated FX map.
   */
  private inspectFxQuality(
    currencies: Iterable<CurrencyCode>,
    baseCurrency: CurrencyCode,
    asOfDate: string
  ): {
    staleFxCount: number
    missingFxCurrencies: Set<CurrencyCode>
    staleCurrencies: Set<CurrencyCode>
  } {
    const fxMap = this.deps.portfolio.getValuationFxMapForDate(asOfDate)
    const staleCurrencies = new Set<CurrencyCode>()
    const missingFxCurrencies = new Set<CurrencyCode>()

    for (const ccy of new Set(currencies)) {
      if (ccy === baseCurrency) continue
      const legs = resolveFxLegsForCurrency(ccy, baseCurrency, fxMap)
      if (!legs) {
        missingFxCurrencies.add(ccy)
        continue
      }
      if (legs.some((leg) => isFxLegStale(leg, asOfDate))) {
        staleCurrencies.add(ccy)
      }
    }

    return {
      staleFxCount: staleCurrencies.size,
      missingFxCurrencies,
      staleCurrencies
    }
  }

  private convertCashToBase(
    balances: CashAccountBalance[],
    baseCurrency: CurrencyCode,
    asOfDate: string
  ): Array<{
    balance: CashAccountBalance
    totalBaseMinor: number
    availableBaseMinor: number
    frozenBaseMinor: number
    missingFx: boolean
  }> {
    const fxMap = this.deps.portfolio.getValuationFxMapForDate(asOfDate)
    return balances.map((b) => {
      if (b.currency === baseCurrency) {
        return {
          balance: b,
          totalBaseMinor: b.totalMinor,
          availableBaseMinor: b.availableMinor,
          frozenBaseMinor: b.frozenMinor,
          missingFx: false
        }
      }
      const fx = resolveFxRateMicros(b.currency, baseCurrency, fxMap)
      if (fx === null) {
        return {
          balance: b,
          totalBaseMinor: 0,
          availableBaseMinor: 0,
          frozenBaseMinor: 0,
          missingFx: b.totalMinor !== 0
        }
      }
      const rate = fx ?? FX_SCALE
      const totalBase = convertMinorCurrency(b.totalMinor, b.currency, baseCurrency, rate)
      const frozenBase = convertMinorCurrency(Math.max(0, b.frozenMinor), b.currency, baseCurrency, rate)
      const availableBase = b.totalMinor < 0 ? totalBase : Math.max(0, totalBase - frozenBase)
      return {
        balance: b,
        totalBaseMinor: totalBase,
        availableBaseMinor: availableBase,
        frozenBaseMinor: b.totalMinor < 0 ? 0 : frozenBase,
        missingFx: false
      }
    })
  }

  private loadGuardPricesByAsset(asOfDate: string): Map<string, { stopLoss: number | null; target: number | null }> {
    // Schema v7 trade_journals has no immutable creation/revision timestamp on stop-loss/target guards;
    // for historical back-dated queries (< today), omit mutable journal guards so later edits never back-contaminate history.
    if (asOfDate < this.todayIso()) {
      return new Map()
    }
    const rows = this.deps.engine.all<{
      asset_id: string
      stop_loss_price_scaled: number | null
      target_price_scaled: number | null
    }>(
      `SELECT pe.asset_id AS asset_id, tj.stop_loss_price_scaled, tj.target_price_scaled
       FROM trade_journals tj
       JOIN ledger_events le ON le.id = tj.event_id
       JOIN position_entries pe ON pe.event_id = tj.event_id
       WHERE le.event_date <= ?
         AND le.reverses_event_id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM ledger_events rev
           WHERE rev.reverses_event_id = le.id AND rev.event_date <= ?
         )
         AND (tj.stop_loss_price_scaled IS NOT NULL OR tj.target_price_scaled IS NOT NULL)
       ORDER BY le.event_date DESC, le.seq_in_day DESC, le.id DESC`,
      asOfDate,
      asOfDate
    )
    const out = new Map<string, { stopLoss: number | null; target: number | null }>()
    for (const r of rows) {
      if (out.has(r.asset_id)) continue
      out.set(r.asset_id, { stopLoss: r.stop_loss_price_scaled, target: r.target_price_scaled })
    }
    return out
  }

  private computeCurrentDrawdownRatio(points: Array<{ navUnit: number | null }>): number | null {
    let peak: number | null = null
    let last: number | null = null
    for (const p of points) {
      if (p.navUnit == null || !Number.isFinite(p.navUnit) || p.navUnit <= 0) continue
      peak = peak === null ? p.navUnit : Math.max(peak, p.navUnit)
      last = p.navUnit
    }
    if (peak === null || last === null || peak <= 0) return null
    return Math.max(0, (peak - last) / peak)
  }

  private hasScopedLedgerHistory(scope: ViewScope, groupScopeKey: string, toDate: string): boolean {
    const activeEventGuard =
      "le.event_type != 'REVERSAL' AND NOT EXISTS (SELECT 1 FROM ledger_events rev WHERE rev.reverses_event_id = le.id AND rev.event_date <= ?)"
    if (scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY) {
      const cnt =
        this.deps.engine.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM ledger_events le WHERE le.event_date <= ? AND ${activeEventGuard}`,
          toDate,
          toDate
        )?.c ?? 0
      return cnt > 0
    }

    const reqInvest = scope === 'investment'
    const reqGroup = groupScopeKey !== ALL_GROUP_SCOPE_KEY

    const posCond = [
      'le.event_date <= ?',
      activeEventGuard,
      ...(reqInvest ? ["pe.include_in_investment_snapshot = 1", "a.asset_class NOT IN ('real_estate', 'liability')"] : []),
      ...(reqGroup ? ['COALESCE(pe.group_id_snapshot, a.group_id, acc.group_id) = ?'] : [])
    ]
    const posCnt =
      this.deps.engine.get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM position_entries pe
         JOIN ledger_events le ON le.id = pe.event_id
         JOIN assets a ON a.id = pe.asset_id
         JOIN accounts acc ON acc.id = pe.account_id
         WHERE ${posCond.join(' AND ')}`,
        ...(reqGroup ? [toDate, toDate, groupScopeKey] : [toDate, toDate])
      )?.c ?? 0
    if (posCnt > 0) return true

    const cashCond = [
      'le.event_date <= ?',
      activeEventGuard,
      ...(reqInvest ? ['ce.include_in_investment_snapshot = 1'] : []),
      ...(reqGroup ? ['COALESCE(ce.group_id_snapshot, acc.group_id) = ?'] : [])
    ]
    const cashCnt =
      this.deps.engine.get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM cash_entries ce
         JOIN ledger_events le ON le.id = ce.event_id
         JOIN accounts acc ON acc.id = ce.account_id
         WHERE ${cashCond.join(' AND ')}`,
        ...(reqGroup ? [toDate, toDate, groupScopeKey] : [toDate, toDate])
      )?.c ?? 0
    if (cashCnt > 0) return true

    const calCond = [
      'le.event_date <= ?',
      activeEventGuard,
      ...(reqInvest ? ["a.include_in_investment = 1", "a.asset_class NOT IN ('real_estate', 'liability')"] : []),
      ...(reqGroup ? ['COALESCE(a.group_id, acc.group_id) = ?'] : [])
    ]
    const calCnt =
      this.deps.engine.get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM calibration_entries cal
         JOIN ledger_events le ON le.id = cal.event_id
         JOIN assets a ON a.id = cal.asset_id
         JOIN accounts acc ON acc.id = a.account_id
         WHERE ${calCond.join(' AND ')}`,
        ...(reqGroup ? [toDate, toDate, groupScopeKey] : [toDate, toDate])
      )?.c ?? 0
    if (calCnt > 0) return true

    const cpCond = [
      'le.event_date <= ?',
      activeEventGuard,
      ...(reqInvest ? ['acc.include_in_investment = 1'] : []),
      ...(reqGroup ? ['acc.group_id = ?'] : [])
    ]
    const cpCnt =
      this.deps.engine.get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM cash_checkpoints cp
         JOIN ledger_events le ON le.id = cp.event_id
         JOIN accounts acc ON acc.id = cp.account_id
         WHERE ${cpCond.join(' AND ')}`,
        ...(reqGroup ? [toDate, toDate, groupScopeKey] : [toDate, toDate])
      )?.c ?? 0
    return cpCnt > 0
  }

  private hasUnestablishedMidPeriodAccountOrAssetBaseline(
    scope: ViewScope,
    groupScopeKey: string,
    fromDate: string,
    toDate: string
  ): boolean {
    const reqInvest = scope === 'investment'
    const reqGroup = groupScopeKey !== ALL_GROUP_SCOPE_KEY
    const activeGuard =
      "le.event_type != 'REVERSAL' AND NOT EXISTS (SELECT 1 FROM ledger_events rev WHERE rev.reverses_event_id = le.id AND rev.event_date <= ?)"

    // 1. Check every scoped (account_id, currency) that received an ACTIVE cash_checkpoint in (fromDate, toDate].
    //    Exclude reversal events and reversed originals when checking prior baseline <= fromDate!
    const cpCond = [
      'le.event_date > ?',
      'le.event_date <= ?',
      activeGuard,
      ...(reqInvest ? ['acc.include_in_investment = 1'] : []),
      ...(reqGroup ? ['acc.group_id = ?'] : [])
    ]
    const cpAccounts = this.deps.engine.all<{ account_id: string; currency: string }>(
      `SELECT DISTINCT cp.account_id, cp.currency
       FROM cash_checkpoints cp
       JOIN ledger_events le ON le.id = cp.event_id
       JOIN accounts acc ON acc.id = cp.account_id
       WHERE ${cpCond.join(' AND ')}`,
      ...(reqGroup ? [fromDate, toDate, toDate, groupScopeKey] : [fromDate, toDate, toDate])
    )
    for (const row of cpAccounts) {
      const priorCp =
        this.deps.engine.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM cash_checkpoints cp
           JOIN ledger_events le ON le.id = cp.event_id
           WHERE cp.account_id = ? AND cp.currency = ? AND le.event_date <= ? AND ${activeGuard}`,
          row.account_id,
          row.currency,
          fromDate,
          fromDate
        )?.c ?? 0
      if (priorCp > 0) continue
      const priorCe =
        this.deps.engine.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM cash_entries ce
           JOIN ledger_events le ON le.id = ce.event_id
           WHERE ce.account_id = ? AND ce.currency = ? AND le.event_date <= ? AND ${activeGuard}`,
          row.account_id,
          row.currency,
          fromDate,
          fromDate
        )?.c ?? 0
      if (priorCe === 0) {
        return true
      }
    }

    // 2. Check every scoped ACTIVE calibrated asset in (fromDate, toDate]: exclude reversed originals!
    const calCond = [
      'le.event_date > ?',
      'le.event_date <= ?',
      activeGuard,
      ...(reqInvest ? ["a.include_in_investment = 1", "a.asset_class NOT IN ('real_estate', 'liability')"] : []),
      ...(reqGroup ? ['COALESCE(a.group_id, acc.group_id) = ?'] : [])
    ]
    const calAssets = this.deps.engine.all<{ asset_id: string }>(
      `SELECT DISTINCT cal.asset_id
       FROM calibration_entries cal
       JOIN ledger_events le ON le.id = cal.event_id
       JOIN assets a ON a.id = cal.asset_id
       JOIN accounts acc ON acc.id = a.account_id
       WHERE ${calCond.join(' AND ')}`,
      ...(reqGroup ? [fromDate, toDate, toDate, groupScopeKey] : [fromDate, toDate, toDate])
    )
    for (const row of calAssets) {
      const priorCal =
        this.deps.engine.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM calibration_entries cal
           JOIN ledger_events le ON le.id = cal.event_id
           WHERE cal.asset_id = ? AND le.event_date <= ? AND ${activeGuard}`,
          row.asset_id,
          fromDate,
          fromDate
        )?.c ?? 0
      if (priorCal > 0) continue
      const priorPos =
        this.deps.engine.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM position_entries pe
           JOIN ledger_events le ON le.id = pe.event_id
           WHERE pe.asset_id = ? AND le.event_date <= ? AND ${activeGuard}`,
          row.asset_id,
          fromDate,
          fromDate
        )?.c ?? 0
      if (priorPos === 0) {
        return true
      }
    }

    return false
  }

  /**
   * Computes scoped mandatory obligations in baseCurrency and checks FX availability/staleness
   * for EVERY active mandatory obligation currency (never silently dropping unconvertible bills).
   */
  private inspectScopedMandatoryObligations(
    scope: ViewScope,
    groupScopeKey: string,
    asOfDate: string,
    windowDays?: number
  ): {
    scopedMandatoryBaseMinor: number
    obligationFxComplete: boolean
    missingObligationFxCurrencies: Set<CurrencyCode>
    staleObligationFxCurrencies: Set<CurrencyCode>
  } {
    const portfolio = this.deps.portfolio
    const baseCurrency = portfolio.getBaseCurrency()
    const allAccounts = portfolio.listAccounts({ includeArchived: true })
    const scopedAccountIds = new Set(
      allAccounts
        .filter((a) => {
          if (scope === 'investment' && !a.includeInInvestment) return false
          if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && a.groupId !== groupScopeKey) return false
          return true
        })
        .map((a) => a.id)
    )
    const cashMetrics = this.deps.obligations.getCashMetrics(asOfDate, windowDays)
    const fxMap = portfolio.getValuationFxMapForDate(asOfDate)
    const missingObligationFxCurrencies = new Set<CurrencyCode>()
    const staleObligationFxCurrencies = new Set<CurrencyCode>()

    let scopedMandatoryBig = 0n
    for (const [key, reservedNative] of Object.entries(cashMetrics.reservedByAccountCurrency)) {
      if (reservedNative <= 0) continue
      const sepIdx = key.lastIndexOf(':')
      if (sepIdx <= 0) continue
      const accId = key.slice(0, sepIdx)
      const ccy = key.slice(sepIdx + 1) as CurrencyCode
      if (!scopedAccountIds.has(accId)) continue
      if (ccy === baseCurrency) {
        scopedMandatoryBig += BigInt(Math.trunc(reservedNative))
      } else {
        const legs = resolveFxLegsForCurrency(ccy, baseCurrency, fxMap)
        const fx = resolveFxRateMicros(ccy, baseCurrency, fxMap)
        if (!legs || fx === null) {
          missingObligationFxCurrencies.add(ccy)
        } else {
          if (legs.some((leg) => isFxLegStale(leg, asOfDate))) {
            staleObligationFxCurrencies.add(ccy)
          }
          scopedMandatoryBig += BigInt(convertMinorCurrency(reservedNative, ccy, baseCurrency, fx))
        }
      }
    }

    // For global net_worth, also honor any unconvertible obligation currency reported by obligationsRepo
    if (scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY) {
      for (const ccy of cashMetrics.missingFxCurrencies ?? []) {
        if (ccy !== baseCurrency) {
          missingObligationFxCurrencies.add(ccy)
        }
      }
      if (missingObligationFxCurrencies.size === 0 && cashMetrics.totalMandatoryReservedBaseMinor > Number(scopedMandatoryBig)) {
        scopedMandatoryBig = BigInt(Math.max(0, Math.trunc(cashMetrics.totalMandatoryReservedBaseMinor)))
      }
    }

    const obligationFxComplete =
      missingObligationFxCurrencies.size === 0 && staleObligationFxCurrencies.size === 0

    return {
      scopedMandatoryBaseMinor: Number(scopedMandatoryBig),
      obligationFxComplete,
      missingObligationFxCurrencies,
      staleObligationFxCurrencies
    }
  }

  // -------------------------------------------------------------------------
  // Risk & Exposure
  // -------------------------------------------------------------------------

  public getRiskExposure(
    input?: GetRiskExposureInput,
    locale: AppLocale = getAppLocale(),
    todayIsoOverride?: string
  ): PortfolioRiskExposureResult {
    const scope: ViewScope = input?.scope ?? 'net_worth'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const effectiveTodayIso = todayIsoOverride ?? this.todayIso()
    const asOfDate = input?.asOfDate ?? effectiveTodayIso
    const isHistorical = asOfDate < effectiveTodayIso
    const portfolio = this.deps.portfolio
    const baseCurrency = portfolio.getBaseCurrency()

    const positions = portfolio
      .listPositions({ scope, groupScopeKey, asOfDate })
      .filter(isHeldPosition)
    const staleAssetIds = this.computeStaleAssetIds(positions, asOfDate)
    const guards = this.loadGuardPricesByAsset(asOfDate)

    const cash = this.convertCashToBase(
      filterCashByScope(portfolio.listCashBalances({ asOfDate }), scope, groupScopeKey),
      baseCurrency,
      asOfDate
    )
    const obligationFx = this.inspectScopedMandatoryObligations(scope, groupScopeKey, asOfDate)
    const activeCurrencies = [
      ...positions.map((p) => p.asset.currency),
      ...cash.filter((c) => c.balance.totalMinor !== 0).map((c) => c.balance.currency),
      ...obligationFx.missingObligationFxCurrencies,
      ...obligationFx.staleObligationFxCurrencies
    ]
    const fxQuality = this.inspectFxQuality(activeCurrencies, baseCurrency, asOfDate)
    const summary = portfolio.getOverview({ scope, groupScopeKey, asOfDate })

    const missingFxTotal = new Set<CurrencyCode>([
      ...fxQuality.missingFxCurrencies,
      ...obligationFx.missingObligationFxCurrencies,
      ...(summary.missingFxCurrencies ?? [])
    ]).size
    const staleFxTotal = new Set<CurrencyCode>([
      ...fxQuality.staleCurrencies,
      ...obligationFx.staleObligationFxCurrencies
    ]).size

    const riskPositions: RiskExposurePositionInput[] = positions.map((p) => ({
      assetId: p.assetId,
      symbol: p.asset.symbol,
      name: isHistorical ? p.asset.symbol : p.asset.name,
      market: p.asset.market,
      assetClass: p.asset.assetClass,
      currency: p.asset.currency,
      marketValueBaseMinor: p.marketValueBaseMinor,
      marketPriceScaled: p.marketPriceScaled,
      missingPrice: p.missingPrice,
      missingFx: p.missingFx || fxQuality.missingFxCurrencies.has(p.asset.currency),
      staleQuote: staleAssetIds.has(p.assetId),
      stopLossPriceScaled: guards.get(p.assetId)?.stopLoss ?? null,
      targetPriceScaled: guards.get(p.assetId)?.target ?? null
    }))

    return computePortfolioRiskExposure({
      scope,
      groupScopeKey,
      asOfDate,
      baseCurrency,
      positions: riskPositions,
      cashBalances: cash
        .filter((c) => c.balance.totalMinor !== 0)
        .map((c) => ({
          currency: c.balance.currency,
          valueBaseMinor: c.totalBaseMinor,
          missingFx: c.missingFx,
          staleFx: fxQuality.staleCurrencies.has(c.balance.currency)
        })),
      missingFxCount: missingFxTotal,
      staleFxCount: staleFxTotal,
      currentDrawdownRatio: this.computeCurrentDrawdownRatio(summary.twr.points),
      maxDrawdownRatio: summary.twr.maxDrawdown,
      activeSignals: this.deps.agentResearch.listActiveSignals(asOfDate)
    }, locale)
  }

  // -------------------------------------------------------------------------
  // Four-Bucket Liquidity (separate available vs frozen cash, zero liability double-count,
  // scoped mandatory obligations using valuation-date FX)
  // -------------------------------------------------------------------------

  public getFourBuckets(input?: GetFourBucketsInput, locale: AppLocale = getAppLocale()): FourBucketLiquidityResult {
    const scope: ViewScope = input?.scope ?? 'net_worth'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const asOfDate = input?.asOfDate ?? this.todayIso()
    const portfolio = this.deps.portfolio
    const baseCurrency = portfolio.getBaseCurrency()

    const allAccounts = portfolio.listAccounts({ includeArchived: true })
    const accountById = new Map(allAccounts.map((a) => [a.id, a] as const))

    const cash = this.convertCashToBase(
      filterCashByScope(portfolio.listCashBalances({ asOfDate }), scope, groupScopeKey),
      baseCurrency,
      asOfDate
    )
    const positions = portfolio
      .listPositions({ scope, groupScopeKey, asOfDate })
      .filter(isHeldPosition)

    const obligationInfo = this.inspectScopedMandatoryObligations(
      scope,
      groupScopeKey,
      asOfDate,
      input?.windowDays
    )

    const summary =
      scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY
        ? portfolio.getOverview({ scope, groupScopeKey, asOfDate })
        : null

    return computeFourBucketLiquidity({
      scope,
      groupScopeKey,
      asOfDate,
      baseCurrency,
      cashBalances: cash.map((c) => ({
        accountId: `${c.balance.accountId}:${c.balance.currency}`,
        label: `${accountById.get(c.balance.accountId)?.name ?? c.balance.accountId} · ${c.balance.currency}`,
        availableCashBaseMinor: c.availableBaseMinor,
        frozenCashBaseMinor: c.frozenBaseMinor,
        isLiquidCash: c.balance.isLiquidCash
      })),
      holdings: positions.map((p) => ({
        assetId: p.assetId,
        symbol: p.asset.symbol,
        name: p.asset.name,
        assetClass: p.asset.assetClass,
        valueBaseMinor: p.marketValueBaseMinor ?? 0
      })),
      mandatoryObligationsBaseMinor: obligationInfo.scopedMandatoryBaseMinor,
      obligationFxComplete: obligationInfo.obligationFxComplete,
      // Pass ONLY credit card debt + non-holding liabilities (never double-count `assetClass === 'liability'` holdings!)
      creditCardDebtBaseMinor: summary ? summary.creditCardDebtBaseMinor : 0,
      otherLiabilitiesBaseMinor: summary ? summary.otherLiabilitiesBaseMinor : 0,
      otherLiabilitiesIncludesLiabilityHoldings: true
    }, locale)
  }

  // -------------------------------------------------------------------------
  // Data Health
  // -------------------------------------------------------------------------

  public getDataHealth(input?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }, locale: AppLocale = getAppLocale()): DataHealthSummary {
    const scope: ViewScope = input?.scope ?? 'net_worth'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const asOfDate = input?.asOfDate ?? this.todayIso()
    const portfolio = this.deps.portfolio
    const baseCurrency = portfolio.getBaseCurrency()

    const positions = portfolio
      .listPositions({ scope, groupScopeKey, asOfDate })
      .filter(isHeldPosition)
      .filter((p) => p.asset.assetClass !== 'liability')
    const staleAssetIds = this.computeStaleAssetIds(positions, asOfDate)
    const cash = filterCashByScope(portfolio.listCashBalances({ asOfDate }), scope, groupScopeKey)
    const obligationFx = this.inspectScopedMandatoryObligations(scope, groupScopeKey, asOfDate)
    const activeCurrencies = [
      ...positions.map((p) => p.asset.currency),
      ...cash.filter((c) => c.totalMinor !== 0).map((c) => c.currency),
      ...obligationFx.missingObligationFxCurrencies,
      ...obligationFx.staleObligationFxCurrencies
    ]
    const fxQuality = this.inspectFxQuality(activeCurrencies, baseCurrency, asOfDate)
    const missingFxCurrencies = new Set<CurrencyCode>([
      ...fxQuality.missingFxCurrencies,
      ...obligationFx.missingObligationFxCurrencies
    ])
    const staleFxCurrencies = new Set<CurrencyCode>([
      ...fxQuality.staleCurrencies,
      ...obligationFx.staleObligationFxCurrencies
    ])
    for (const p of positions) if (p.missingFx) missingFxCurrencies.add(p.asset.currency)

    const snapshotRows = this.deps.engine.all<{ snapshot_date: string; recalc_dirty: number }>(
      `SELECT snapshot_date, recalc_dirty FROM portfolio_snapshots
       WHERE scope = ? AND group_scope_key = ? AND base_currency = ? AND snapshot_date <= ?
       ORDER BY snapshot_date ASC`,
      scope,
      groupScopeKey,
      baseCurrency,
      asOfDate
    )

    let retroEditWarningCount = 0
    try {
      retroEditWarningCount = this.deps.reconciliation.getStatus({ scope, groupScopeKey, asOfDate })
        .retroEditWarnings.length
    } catch {
      retroEditWarningCount = 0
    }

    return computeDataHealthSummary({
      asOfDate,
      totalTrackedAssets: positions.length,
      valuedAssetsCount: positions.filter(
        (p) => !p.missingPrice && !p.missingFx && p.marketValueBaseMinor != null
      ).length,
      staleQuoteCount: staleAssetIds.size,
      missingPriceCount: positions.filter((p) => p.missingPrice).length,
      missingFxCount: missingFxCurrencies.size,
      staleFxCount: staleFxCurrencies.size,
      snapshotDates: snapshotRows.map((r) => r.snapshot_date),
      dirtySnapshotCount: snapshotRows.filter((r) => r.recalc_dirty === 1).length,
      lastBackupDrill: readLastBackupDrill(),
      retroEditWarningCount
    }, locale)
  }

  // -------------------------------------------------------------------------
  // Return Attribution Waterfall + Data Health (strict endpoint coverage!)
  // -------------------------------------------------------------------------

  public getWaterfallAndHealth(input?: GetWaterfallAndHealthInput, locale: AppLocale = getAppLocale()): WaterfallAndHealthBundle {
    const scope: ViewScope = input?.scope ?? 'net_worth'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const today = this.todayIso()
    const toDateRaw = input?.toDate ?? input?.asOfDate ?? today
    const toDate = toDateRaw > today ? today : toDateRaw
    const fromDate = input?.fromDate ?? getPreviousMonthEndDate(toDate) ?? toDate
    const portfolio = this.deps.portfolio
    const baseCurrency = portfolio.getBaseCurrency()

    const validRange = fromDate < toDate
    const opening = portfolio.getOverview({ scope, groupScopeKey, asOfDate: fromDate })
    const closing = portfolio.getOverview({ scope, groupScopeKey, asOfDate: toDate })

    const openingPosList = portfolio.listPositions({ scope, groupScopeKey, asOfDate: fromDate })
    const closingPosList = portfolio.listPositions({ scope, groupScopeKey, asOfDate: toDate })
    const openingHeld = openingPosList.filter(isHeldPosition)
    const closingHeld = closingPosList.filter(isHeldPosition)

    const openingValuationComplete =
      !openingHeld.some((p) => p.missingPrice || p.missingFx || p.marketValueBaseMinor == null) &&
      (opening.missingFxCurrencies?.length ?? 0) === 0
    const closingValuationComplete =
      !closingHeld.some((p) => p.missingPrice || p.missingFx || p.marketValueBaseMinor == null) &&
      (closing.missingFxCurrencies?.length ?? 0) === 0
    const hasScopedHistory = validRange && this.hasScopedLedgerHistory(scope, groupScopeKey, toDate)
    const hasInitialMidPeriodCheckpoint =
      hasScopedHistory &&
      this.hasUnestablishedMidPeriodAccountOrAssetBaseline(scope, groupScopeKey, fromDate, toDate)
    const openingBaselineMode: 'established' | 'initial_checkpoint_only' | 'missing' = !hasScopedHistory
      ? 'missing'
      : hasInitialMidPeriodCheckpoint
        ? 'initial_checkpoint_only'
        : 'established'

    const openingPositions = new Map(openingPosList.map((p) => [p.assetId, p] as const))
    const priceBreakdown: WaterfallBreakdownInputItem[] = []
    const fxBreakdown: WaterfallBreakdownInputItem[] = []
    const incomeBreakdown: WaterfallBreakdownInputItem[] = []
    const feeBreakdown: WaterfallBreakdownInputItem[] = []
    for (const p of closingPosList) {
      const o = openingPositions.get(p.assetId)
      const label = `${p.asset.name} (${p.asset.symbol})`
      const priceDelta = p.pricePnlBaseMinor - (o?.pricePnlBaseMinor ?? 0)
      const fxDelta = p.fxPnlBaseMinor - (o?.fxPnlBaseMinor ?? 0)
      const incomeDelta =
        p.dividendBaseMinor + (p.interestBaseMinor ?? 0) -
        ((o?.dividendBaseMinor ?? 0) + (o?.interestBaseMinor ?? 0))
      const feeDelta = p.uncapitalizedFeeBaseMinor - (o?.uncapitalizedFeeBaseMinor ?? 0)
      const base = { assetId: p.assetId, symbol: p.asset.symbol, label }
      if (priceDelta !== 0) priceBreakdown.push({ ...base, amountBaseMinor: priceDelta })
      if (fxDelta !== 0) fxBreakdown.push({ ...base, amountBaseMinor: fxDelta })
      if (incomeDelta !== 0) incomeBreakdown.push({ ...base, amountBaseMinor: incomeDelta })
      if (feeDelta !== 0) feeBreakdown.push({ ...base, amountBaseMinor: feeDelta })
    }

    const cashflows = validRange
      ? portfolio
          .getExternalCashflowsBetween({ scope, groupScopeKey, fromDate, toDate })
          .filter((c) => c.eventDate > fromDate && c.eventDate <= toDate)
      : []
    const netFlow = cashflows.reduce((acc, c) => acc + c.amountBaseMinor, 0)
    const inflow = cashflows.filter((c) => c.amountBaseMinor > 0).reduce((a, c) => a + c.amountBaseMinor, 0)
    const outflow = cashflows.filter((c) => c.amountBaseMinor < 0).reduce((a, c) => a + c.amountBaseMinor, 0)
    const flowBreakdown: WaterfallBreakdownInputItem[] = []
    if (inflow !== 0) flowBreakdown.push({ label: tShared(locale, 'backend:portfolioDeposits'), amountBaseMinor: inflow })
    if (outflow !== 0) flowBreakdown.push({ label: tShared(locale, 'backend:portfolioWithdrawals'), amountBaseMinor: outflow })

    const oa = opening.attribution
    const ca = closing.attribution
    const priceGain = ca.pricePnlBaseMinor - oa.pricePnlBaseMinor
    const fxGain = ca.fxPnlBaseMinor - oa.fxPnlBaseMinor
    const income =
      ca.dividendBaseMinor + (ca.interestBaseMinor ?? 0) - (oa.dividendBaseMinor + (oa.interestBaseMinor ?? 0))
    const feeAndTax = ca.uncapitalizedFeeBaseMinor - oa.uncapitalizedFeeBaseMinor

    const waterfall = computeReturnAttributionWaterfall({
      scope,
      groupScopeKey,
      fromDate: validRange ? fromDate : null,
      toDate: validRange ? toDate : null,
      baseCurrency,
      openingNetWorthMinor: opening.netWorthBaseMinor,
      closingNetWorthMinor: closing.netWorthBaseMinor,
      netExternalFlowMinor: netFlow,
      priceGainMinor: priceGain,
      fxGainMinor: fxGain,
      incomeMinor: income,
      feeAndTaxMinor: feeAndTax,
      flowBreakdown,
      priceBreakdown,
      fxBreakdown,
      incomeBreakdown,
      feeBreakdown,
      hasSufficientHistory: hasScopedHistory,
      hasScopedHistory,
      openingValuationComplete,
      closingValuationComplete,
      openingBaselineMode,
      hasUnexplainedOpeningCheckpoint: hasInitialMidPeriodCheckpoint,
      insufficientReason: !validRange
        ? tShared(locale, 'backend:portfolioDates')
        : !hasScopedHistory
          ? tShared(locale, 'backend:portfolioHistory')
          : hasInitialMidPeriodCheckpoint
            ? tShared(locale, 'backend:portfolioCheckpoint')
            : !openingValuationComplete
              ? tShared(locale, 'backend:portfolioOpening')
              : !closingValuationComplete
                ? tShared(locale, 'backend:portfolioClosing')
                : null
    }, locale)

    const dataHealth = this.getDataHealth({ scope, groupScopeKey, asOfDate: toDate }, locale)
    return { waterfall, dataHealth }
  }

  // -------------------------------------------------------------------------
  // Watchlist Next-Actions
  // -------------------------------------------------------------------------

  public getWatchlistNextActions(locale: AppLocale = getAppLocale()): WatchlistNextActionItem[] {
    const today = this.todayIso()
    return computeWatchlistNextActions({
      watchlist: this.deps.portfolio.listWatchlist(),
      activeSignals: this.deps.agentResearch.listActiveSignals(today),
      latestReportIdByInstrumentKey: this.deps.agentResearch.getLatestReportIdByInstrumentKey(today)
    }, locale)
  }

  /** Asset ids with stale quotes as of `asOfDate` (used by the agent context pack). */
  public getStaleAssetIds(input?: { scope?: ViewScope; groupScopeKey?: string; asOfDate?: string }): Set<string> {
    const asOfDate = input?.asOfDate ?? this.todayIso()
    const positions = this.deps.portfolio
      .listPositions({
        scope: input?.scope ?? 'net_worth',
        groupScopeKey: input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY,
        asOfDate
      })
      .filter(isHeldPosition)
    return this.computeStaleAssetIds(positions, asOfDate)
  }
}
