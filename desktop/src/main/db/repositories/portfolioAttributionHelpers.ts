// Annual Portfolio Attribution, Multi-Currency FX, FIFO Realized Tax P&L,
// US 30-Day Wash Sale Flags & Rebalance Execution Progress DB helper (Gildstep v1.6.0).
//
// Assembles point-in-time SQLite daily snapshots, multi-currency holdings/cash,
// historical/spot FX rates, full-history ledger transactions, and saved rebalance
// targets via PortfolioRepository, then delegates all math to pure shared engine
// `computeAnnualAttributionPure` / `computeRebalanceExecutionProgressPure`.

import type { AppLocale } from '../../../shared/i18n/types'
import { getAppLocale } from '../../../shared/i18n/locale'
import {
  ALL_GROUP_SCOPE_KEY,
  CURRENCIES,
  isNonInvestmentAssetClass,
  type AnnualAttributionHoldingInput,
  type AnnualAttributionPeriod,
  type AnnualAttributionReport,
  type AnnualAttributionSnapshotInput,
  type AnnualAttributionTransactionInput,
  type AssetRecord,
  type CalibrationEntryRecord,
  type CashAccountBalance,
  type CashEntryRecord,
  type ComputeAnnualAttributionInput,
  type ComputeRebalanceExecutionProgressInput,
  type ComputedPosition,
  type CurrencyCode,
  type FxRateRecord,
  type PositionEntryRecord,
  type RebalanceRecentTradeInput,
  type RebalanceTargetRecord,
  type ViewScope
} from '../../../shared/types/domain'
import type { GetAnnualAttributionInput } from '../../../shared/types/ipc'
import {
  DEFAULT_US_DIVIDEND_WITHHOLDING_RATE_BPS,
  computeAnnualAttributionPure,
  type AnnualAttributionExternalCashflowInput
} from '../../../shared/engine/annualAttribution'
import {
  FX_SCALE,
  PRICE_SCALE,
  QTY_SCALE,
  calcGrossMinor,
  convertMinorCurrency
} from '../../../shared/engine/money'
import {
  collectCancelledEventIds,
  effectiveAssetGroupId,
  effectiveAssetIncludeInInvestment,
  extractExternalCashflows,
  isInScope,
  type ScopeFilter
} from '../../../shared/engine/ledger'
import { resolveFxRateMicros } from '../../../shared/engine/accounting'
import {
  parseIsoDateToUtcDay,
  parseSnapshotValuationAudit,
  type SnapshotValuationAudit
} from '../../../shared/engine/returns'
import type { SqliteEngine } from '../engine'
import type { PortfolioRepository } from './portfolioRepo'
import {
  mapSnapshotRow,
  type LedgerDataSnapshot,
  type SnapshotRow
} from './portfolioRowMappers'

export interface PortfolioAttributionDeps {
  engine: SqliteEngine
  portfolio: PortfolioRepository
  getTodayIso: () => string
  loadAllLedgerData: () => LedgerDataSnapshot
}

const REBALANCE_NOTE_RE = /(?:rebalance|rebal(?:_|-)?plan|plan[:#_-]?rebal|再平衡|调仓)/i

function formatUtcDayIso(utcDay: number): string {
  const dt = new Date(utcDay * 86_400_000)
  const y = String(dt.getUTCFullYear()).padStart(4, '0')
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function shiftIsoDateDays(isoDate: string, deltaDays: number): string {
  const day = parseIsoDateToUtcDay(isoDate)
  if (day === null) return isoDate
  return formatUtcDayIso(day + deltaDays)
}

function computeTrailing12mStartIso(endIso: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endIso)
  if (!parts) return endIso
  const year = Number.parseInt(parts[1], 10)
  const month = Number.parseInt(parts[2], 10)
  const day = Number.parseInt(parts[3], 10)
  const prevYear = year - 1
  const maxDayInPrevMonth = new Date(Date.UTC(prevYear, month, 0)).getUTCDate()
  const clampedDay = Math.min(day, maxDayInPrevMonth)
  const prevAnchorDay = Math.floor(Date.UTC(prevYear, month - 1, clampedDay) / 86_400_000)
  return formatUtcDayIso(prevAnchorDay + 1)
}

function extractMajorFxMap(
  baseCurrency: CurrencyCode,
  fxSource: Map<string, FxRateRecord> | Readonly<Record<string, number>>
): Partial<Record<CurrencyCode, number>> {
  const out: Partial<Record<CurrencyCode, number>> = { [baseCurrency]: 1 }
  for (const ccy of CURRENCIES) {
    if (ccy === baseCurrency) continue
    const micros = resolveFxRateMicros(ccy, baseCurrency, fxSource)
    if (micros !== null && Number.isFinite(micros) && micros > 0) {
      out[ccy] = micros / FX_SCALE
    }
  }
  return out
}

function buildHoldingsForDate(args: {
  portfolio: PortfolioRepository
  asOfDate: string
  scope: ViewScope
  groupScopeKey: string
  baseCurrency: CurrencyCode
  fxMap: Map<string, FxRateRecord>
  snapshotAudit?: SnapshotValuationAudit | null
}): {
  holdings: AnnualAttributionHoldingInput[]
  positions: ComputedPosition[]
  cashBalances: CashAccountBalance[]
  missingFxCurrencies: string[]
  missingPriceSymbols: string[]
} {
  const { portfolio, asOfDate, scope, groupScopeKey, baseCurrency, fxMap, snapshotAudit } = args
  const positions = portfolio.listPositions({ scope, groupScopeKey, asOfDate })
  const cashBalances = portfolio.listCashBalances({ asOfDate })
  const holdings: AnnualAttributionHoldingInput[] = []
  const missingFxSet = new Set<string>()
  const missingPriceSet = new Set<string>()

  const auditPrices = snapshotAudit?.assetPricesScaled
  const auditMissingAssets = new Set(snapshotAudit?.missingAssets ?? [])

  for (const p of positions) {
    if (scope === 'investment' && (!p.includeInInvestment || isNonInvestmentAssetClass(p.asset.assetClass))) {
      continue
    }
    const hasNonZeroBalance =
      p.quantityScaled > 0 ||
      (p.marketValueBaseMinor !== null && p.marketValueBaseMinor !== 0) ||
      (p.marketValueMinor !== null && p.marketValueMinor !== 0)
    if (!hasNonZeroBalance && !p.missingPrice && !p.missingFx) {
      continue
    }

    const isLiability = p.asset.assetClass === 'liability'
    const fxMicros =
      p.asset.currency === baseCurrency
        ? FX_SCALE
        : resolveFxRateMicros(p.asset.currency, baseCurrency, fxMap)
    const missingFx =
      p.asset.currency !== baseCurrency && (p.missingFx || fxMicros === null || fxMicros <= 0)
    const fxRate =
      p.asset.currency === baseCurrency
        ? 1
        : !missingFx && fxMicros !== null && fxMicros > 0
          ? fxMicros / FX_SCALE
          : undefined

    const qty = p.quantityScaled / QTY_SCALE
    let effectivePriceScaled = p.marketPriceScaled
    let missingPrice = p.missingPrice

    // Reuse frozen historical price archived in the date's clean snapshot audit when available
    if (
      missingPrice &&
      p.quantityScaled > 0 &&
      !snapshotAudit?.missingPrice &&
      !auditMissingAssets.has(p.assetId) &&
      auditPrices &&
      typeof auditPrices[p.assetId] === 'number' &&
      auditPrices[p.assetId] > 0
    ) {
      effectivePriceScaled = auditPrices[p.assetId]
      missingPrice = false
    }

    const localPrice =
      effectivePriceScaled !== null && effectivePriceScaled > 0
        ? effectivePriceScaled / PRICE_SCALE
        : undefined

    let rawLocalMinor: number | undefined
    if (p.marketValueMinor !== null) {
      rawLocalMinor = p.marketValueMinor
    } else if (!missingPrice && p.quantityScaled > 0 && effectivePriceScaled !== null && effectivePriceScaled > 0) {
      rawLocalMinor = calcGrossMinor(p.quantityScaled, effectivePriceScaled, p.asset.currency)
    }

    const marketValueLocalMinor =
      rawLocalMinor !== undefined
        ? isLiability
          ? -Math.abs(rawLocalMinor)
          : rawLocalMinor
        : undefined

    let marketValueBaseMinor: number | undefined
    if (!missingPrice && !missingFx) {
      if (p.marketValueBaseMinor !== null) {
        marketValueBaseMinor = isLiability
          ? -Math.abs(p.marketValueBaseMinor)
          : p.marketValueBaseMinor
      } else if (marketValueLocalMinor !== undefined && fxMicros !== null && fxMicros > 0) {
        marketValueBaseMinor = convertMinorCurrency(
          marketValueLocalMinor,
          p.asset.currency,
          baseCurrency,
          fxMicros
        )
      }
    }

    if (missingFx) {
      missingFxSet.add(p.asset.currency)
    }
    if (missingPrice) {
      missingPriceSet.add(p.asset.symbol || p.assetId)
    }

    holdings.push({
      assetId: p.assetId,
      symbol: p.asset.symbol,
      name: p.asset.name,
      market: p.asset.market,
      assetClass: p.asset.assetClass,
      currency: p.asset.currency,
      isCash: false,
      quantity: qty,
      localPrice,
      marketValueLocalMinor,
      fxRate,
      marketValueBaseMinor,
      missingPrice,
      missingFx
    })
  }

  // Aggregate cash by currency across in-scope accounts (NEVER silently fall back to 1:1 FX!)
  const cashByCurrency = new Map<CurrencyCode, number>()
  for (const c of cashBalances) {
    if (scope === 'investment' && !c.includeInInvestment) continue
    if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && c.groupId !== groupScopeKey) continue
    if (c.totalMinor === 0) continue
    cashByCurrency.set(c.currency, (cashByCurrency.get(c.currency) ?? 0) + c.totalMinor)
  }

  for (const [currency, localMinor] of cashByCurrency.entries()) {
    if (localMinor === 0) continue
    const fxMicros =
      currency === baseCurrency ? FX_SCALE : resolveFxRateMicros(currency, baseCurrency, fxMap)
    const missingFx = currency !== baseCurrency && (fxMicros === null || fxMicros <= 0)
    const fxRate =
      currency === baseCurrency
        ? 1
        : !missingFx && fxMicros !== null && fxMicros > 0
          ? fxMicros / FX_SCALE
          : undefined
    const baseMinor =
      currency === baseCurrency
        ? localMinor
        : !missingFx && fxMicros !== null && fxMicros > 0
          ? convertMinorCurrency(localMinor, currency, baseCurrency, fxMicros)
          : undefined

    if (missingFx) {
      missingFxSet.add(currency)
    }

    holdings.push({
      symbol: currency,
      name: `${currency} Cash`,
      assetClass: 'cash',
      currency,
      isCash: true,
      marketValueLocalMinor: localMinor,
      fxRate,
      marketValueBaseMinor: baseMinor,
      missingFx
    })
  }

  return {
    holdings,
    positions,
    cashBalances,
    missingFxCurrencies: Array.from(missingFxSet).sort(),
    missingPriceSymbols: Array.from(missingPriceSet).sort()
  }
}

function buildRebalanceInput(args: {
  portfolio: PortfolioRepository
  groupScopeKey: string
  baseCurrency: CurrencyCode
  endPositions: readonly ComputedPosition[]
  endCashBalances: readonly CashAccountBalance[]
  endFxMap: Map<string, FxRateRecord>
  endHoldingsDate: string
  lookbackDays: number
  recentTxCandidates: ReadonlyArray<{
    id: string
    date: string
    side: 'BUY' | 'SELL'
    assetId?: string
    assetClass?: string
    amountBaseMinor: number
    isRebalanceTrade: boolean
  }>
  locale: AppLocale
}): ComputeRebalanceExecutionProgressInput | undefined {
  const {
    portfolio,
    groupScopeKey,
    baseCurrency,
    endPositions,
    endCashBalances,
    endFxMap,
    endHoldingsDate,
    lookbackDays,
    recentTxCandidates,
    locale
  } = args

  // Prefer asset_class target for the requested group, falling back to ALL or holding-level target
  const target: RebalanceTargetRecord | null =
    portfolio.getRebalanceTarget(groupScopeKey, 'asset_class') ??
    (groupScopeKey !== ALL_GROUP_SCOPE_KEY
      ? portfolio.getRebalanceTarget(ALL_GROUP_SCOPE_KEY, 'asset_class')
      : null) ??
    portfolio.getRebalanceTarget(groupScopeKey, 'holding') ??
    (groupScopeKey !== ALL_GROUP_SCOPE_KEY
      ? portfolio.getRebalanceTarget(ALL_GROUP_SCOPE_KEY, 'holding')
      : null)

  if (!target) return undefined

  let targetWeightsBps: Record<string, number>
  try {
    const parsed = JSON.parse(target.targetWeightsJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    targetWeightsBps = parsed as Record<string, number>
  } catch {
    return undefined
  }

  const targetKeys = Object.keys(targetWeightsBps)
  if (targetKeys.length === 0) return undefined

  const currentBuckets: Record<string, number> = {}
  const bucketLabels: Record<string, string> = {}

  const addBucketValue = (key: string, valueMinor: number): void => {
    if (!Number.isFinite(valueMinor) || valueMinor <= 0) return
    currentBuckets[key] = (currentBuckets[key] ?? 0) + Math.round(valueMinor)
  }

  // Rebalance always evaluates pure financial investment holdings + investable cash
  const targetGroupKey = target.groupScopeKey
  for (const p of endPositions) {
    if (!p.includeInInvestment || isNonInvestmentAssetClass(p.asset.assetClass)) continue
    if (targetGroupKey !== ALL_GROUP_SCOPE_KEY && p.effectiveGroupId !== targetGroupKey) continue
    const val = p.marketValueBaseMinor ?? 0
    if (val <= 0) continue

    if (target.targetLevel === 'asset_class') {
      addBucketValue(p.asset.assetClass, val)
    } else {
      addBucketValue(p.assetId, val)
      bucketLabels[p.assetId] = `${p.asset.symbol} · ${p.asset.name}`
    }
  }

  // Add investable cash
  let investableCashBaseMinor = 0
  for (const c of endCashBalances) {
    if (!c.includeInInvestment) continue
    if (targetGroupKey !== ALL_GROUP_SCOPE_KEY && c.groupId !== targetGroupKey) continue
    if (c.totalMinor <= 0) continue
    if (c.currency === baseCurrency) {
      investableCashBaseMinor += c.totalMinor
    } else {
      const fxMicros = resolveFxRateMicros(c.currency, baseCurrency, endFxMap)
      if (fxMicros !== null && fxMicros > 0) {
        investableCashBaseMinor += convertMinorCurrency(c.totalMinor, c.currency, baseCurrency, fxMicros)
      }
    }
  }
  if (
    investableCashBaseMinor > 0 &&
    (target.targetLevel === 'asset_class' || Object.prototype.hasOwnProperty.call(targetWeightsBps, 'cash'))
  ) {
    addBucketValue('cash', investableCashBaseMinor)
  }

  // Ensure every targeted holding bucket has a readable label even if currently at 0
  if (target.targetLevel === 'holding') {
    for (const key of targetKeys) {
      if (key === 'cash' || bucketLabels[key]) continue
      const asset = portfolio.getAssetById(key)
      if (asset) {
        bucketLabels[key] = `${asset.symbol} · ${asset.name}`
      }
    }
  }

  const recentTrades: RebalanceRecentTradeInput[] = []
  for (const cand of recentTxCandidates) {
    const bucketKey = target.targetLevel === 'asset_class' ? cand.assetClass : cand.assetId
    if (!bucketKey) continue
    recentTrades.push({
      id: cand.id,
      date: cand.date,
      bucketKey,
      side: cand.side,
      amountBaseMinor: cand.amountBaseMinor,
      isRebalanceTrade: cand.isRebalanceTrade
    })
  }

  return {
    baseCurrency,
    targets: targetWeightsBps,
    currentBuckets,
    recentTrades,
    driftToleranceBps: target.driftThresholdBps,
    asOfDate: endHoldingsDate,
    lookbackDays,
    bucketLabels: Object.keys(bucketLabels).length > 0 ? bucketLabels : undefined,
    locale
  }
}

/**
 * Builds the full `ComputeAnnualAttributionInput` (including optional
 * `ComputeRebalanceExecutionProgressInput`) from SQLite state via `PortfolioRepository`
 * and computes the deterministic `AnnualAttributionReport`.
 */
export function getAnnualAttributionHelper(
  deps: PortfolioAttributionDeps,
  input?: GetAnnualAttributionInput,
  locale: AppLocale = getAppLocale()
): AnnualAttributionReport {
  const { engine, portfolio } = deps
  const todayIso = deps.getTodayIso()
  const asOfDate = input?.asOfDate ?? todayIso
  const scope: ViewScope = input?.scope ?? 'investment'
  const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const baseCurrency = portfolio.getBaseCurrency()
  const scopeFilter: ScopeFilter = { scope, groupScopeKey }

  const fallbackYear = Number.parseInt(asOfDate.slice(0, 4), 10)
  const period: AnnualAttributionPeriod =
    input?.period ?? (Number.isInteger(fallbackYear) ? fallbackYear : 2026)
  const usDividendWithholdingRateBps =
    input?.usDividendWithholdingRateBps ?? DEFAULT_US_DIVIDEND_WITHHOLDING_RATE_BPS
  const rebalanceLookbackDays = input?.rebalanceLookbackDays ?? 30

  // 1. Load full-history ledger data (cache-backed) and journal tags first so snapshot audits resolve symbols
  const data = deps.loadAllLedgerData()
  const assetsById = new Map<string, AssetRecord>(data.assets.map((a) => [a.id, a]))
  const accountsById = new Map(data.accounts.map((a) => [a.id, a]))

  // 2. Load daily snapshots for this scope/group/baseCurrency and propagate full valuation audits
  const snapshotRows = engine.all<SnapshotRow>(
    `SELECT * FROM portfolio_snapshots
     WHERE scope = ? AND group_scope_key = ? AND base_currency = ?
       AND snapshot_date <= ?
     ORDER BY snapshot_date ASC, version ASC`,
    scope,
    groupScopeKey,
    baseCurrency,
    asOfDate
  )

  const auditByDate = new Map<string, SnapshotValuationAudit>()
  const snapshots: AnnualAttributionSnapshotInput[] = snapshotRows.map((row) => {
    const snap = mapSnapshotRow(row)
    const audit = parseSnapshotValuationAudit(snap.valuationAuditJson)
    if (audit) {
      auditByDate.set(snap.snapshotDate, audit)
    }
    const fxRates = audit?.fxRatesMicros
      ? extractMajorFxMap(baseCurrency, audit.fxRatesMicros)
      : undefined
    const missingPrice = Boolean(
      audit?.missingPrice || (audit?.missingAssets && audit.missingAssets.length > 0)
    )
    const missingFx = Boolean(
      audit?.missingFx || (audit?.missingFxPairs && audit.missingFxPairs.length > 0)
    )
    const missingAssets = audit?.missingAssets?.map((assetId) => assetsById.get(assetId)?.symbol ?? assetId)
    const missingFxPairs = audit?.missingFxPairs
    // Match returns.ts getAuditBreakReason priority strictly
    const valuationBreakReason = missingPrice
      ? 'missing_price'
      : missingFx
        ? 'missing_fx'
        : (audit?.breakReason ?? null)

    return {
      date: snap.snapshotDate,
      netWorthMinor: snap.netWorthMinor,
      totalAssetsMinor: snap.totalAssetsMinor,
      bodExternalCashflowMinor: snap.bodExternalCashflowMinor,
      valuationBreakReason,
      missingPrice: missingPrice || undefined,
      missingFx: missingFx || undefined,
      missingAssets,
      missingFxPairs,
      version: snap.version,
      fxRates
    }
  })

  const journalTagByEventId = new Map<string, string>()
  try {
    const jRows = engine.all<{ event_id: string; strategy_tag: string | null }>(
      'SELECT event_id, strategy_tag FROM trade_journals WHERE strategy_tag IS NOT NULL'
    )
    for (const r of jRows) {
      if (r.strategy_tag) journalTagByEventId.set(r.event_id, r.strategy_tag)
    }
  } catch {
    // trade_journals optional in synthetic test schemas
  }

  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(data.events, asOfDate)

  const posByEvent = new Map<string, PositionEntryRecord[]>()
  for (const pe of data.positionEntries) {
    const list = posByEvent.get(pe.eventId) ?? []
    list.push(pe)
    posByEvent.set(pe.eventId, list)
  }

  const cashByEvent = new Map<string, CashEntryRecord[]>()
  for (const ce of data.cashEntries) {
    const list = cashByEvent.get(ce.eventId) ?? []
    list.push(ce)
    cashByEvent.set(ce.eventId, list)
  }

  const calByEvent = new Map<string, CalibrationEntryRecord[]>()
  for (const cal of data.calibrationEntries) {
    const list = calByEvent.get(cal.eventId) ?? []
    list.push(cal)
    calByEvent.set(cal.eventId, list)
  }

  const fxMapCache = new Map<string, Map<string, FxRateRecord>>()
  const getCachedFxMap = (dateIso: string): Map<string, FxRateRecord> => {
    let cached = fxMapCache.get(dateIso)
    if (!cached) {
      cached = portfolio.getValuationFxMapForDate(dateIso)
      fxMapCache.set(dateIso, cached)
    }
    return cached
  }

  const mergeAuditFxIntoMap = (
    baseMap: Map<string, FxRateRecord>,
    auditFx: Record<string, number> | undefined,
    dateIso: string
  ): Map<string, FxRateRecord> => {
    if (!auditFx || Object.keys(auditFx).length === 0) return baseMap
    const merged = new Map(baseMap)
    for (const [pair, rateMicros] of Object.entries(auditFx)) {
      if (!Number.isSafeInteger(rateMicros) || rateMicros <= 0) continue
      if (!merged.has(pair)) {
        merged.set(pair, {
          pair,
          rateMicros,
          quoteAt: `${dateIso}T16:00:00Z`,
          fetchedAt: `${dateIso}T16:00:00Z`,
          source: 'snapshot_audit',
          manualOverrideMicros: null
        })
      }
    }
    return merged
  }

  // Strictly point-in-time historical FX resolution: NEVER fall back to live current FX or 1:1 FX_SCALE!
  const resolveTxRateMicros = (
    currency: CurrencyCode,
    storedMicros: number | null | undefined,
    eventDate: string
  ): number | null => {
    if (currency === baseCurrency) return FX_SCALE
    if (typeof storedMicros === 'number' && Number.isFinite(storedMicros) && storedMicros > 0) {
      return storedMicros
    }
    const histMap = getCachedFxMap(eventDate)
    const resolved = resolveFxRateMicros(currency, baseCurrency, histMap)
    if (resolved !== null && resolved > 0) return resolved
    return null
  }

  const convertLocalOrUndefined = (
    localMinor: number,
    currency: CurrencyCode,
    rateMicros: number | null
  ): number | undefined => {
    if (currency === baseCurrency) return localMinor
    if (rateMicros !== null && rateMicros > 0) {
      return convertMinorCurrency(localMinor, currency, baseCurrency, rateMicros)
    }
    return undefined
  }

  const transactions: AnnualAttributionTransactionInput[] = []
  const prevCalibrationPrincipalByAsset = new Map<string, number>()
  const recentTxCandidates: Array<{
    id: string
    date: string
    side: 'BUY' | 'SELL'
    assetId?: string
    assetClass?: string
    amountBaseMinor: number
    isRebalanceTrade: boolean
  }> = []

  for (const ev of data.events) {
    if (ev.eventDate > asOfDate) continue
    if (reversedEventIds.has(ev.id) || reversalEventIds.has(ev.id)) continue

    const posEntries = posByEvent.get(ev.id) ?? []
    const cashEntries = cashByEvent.get(ev.id) ?? []
    const calEntries = calByEvent.get(ev.id) ?? []

    const journalTag = journalTagByEventId.get(ev.id) ?? ''
    const isRebalanceFlag =
      REBALANCE_NOTE_RE.test(journalTag) || REBALANCE_NOTE_RE.test(ev.note ?? '')

    switch (ev.eventType) {
      case 'BUY':
      case 'SELL':
      case 'DRIP':
      case 'OPENING_POSITION':
      case 'TRANSFER_EXTERNAL':
      case 'FUND_SUBSCRIBE_CONFIRM':
      case 'SPLIT': {
        for (const pe of posEntries) {
          if (pe.pendingStatus === 'pending_confirm' || pe.pendingStatus === 'cancelled') continue
          if (!isInScope(pe.includeInInvestmentSnapshot, pe.groupIdSnapshot, scopeFilter)) continue
          const asset = assetsById.get(pe.assetId)
          if (!asset) continue
          if (scope === 'investment' && isNonInvestmentAssetClass(asset.assetClass)) continue

          const rateMicros = resolveTxRateMicros(pe.currency, pe.txFxRateMicros, ev.eventDate)
          const fxRate =
            pe.currency === baseCurrency
              ? 1
              : rateMicros !== null && rateMicros > 0
                ? rateMicros / FX_SCALE
                : undefined

          if (ev.eventType === 'SPLIT') {
            const splitMultiplier =
              pe.splitRatioMicros && pe.splitRatioMicros > 0 ? pe.splitRatioMicros / FX_SCALE : 0
            if (splitMultiplier <= 0) continue
            transactions.push({
              id: pe.id,
              date: ev.eventDate,
              seqInDay: ev.seqInDay,
              type: 'SPLIT',
              market: asset.market,
              symbol: asset.symbol,
              assetId: asset.id,
              assetClass: asset.assetClass,
              currency: pe.currency,
              quantity: splitMultiplier,
              fxRate
            })
            continue
          }

          const qty = Math.abs(pe.quantityDeltaScaled) / QTY_SCALE
          if (qty <= 0) continue

          const txType =
            ev.eventType === 'FUND_SUBSCRIBE_CONFIRM' ? 'BUY' : ev.eventType

          // Use gross local minor (or costBasisOverrideMinor on opening/transfer when gross is 0)
          const rawGrossLocal =
            Math.abs(pe.grossAmountMinor) > 0
              ? Math.abs(pe.grossAmountMinor)
              : pe.costBasisOverrideMinor !== null && pe.costBasisOverrideMinor > 0
                ? pe.costBasisOverrideMinor
                : 0
          const grossBaseMinor =
            pe.currency === baseCurrency
              ? rawGrossLocal
              : rateMicros !== null
                ? convertMinorCurrency(rawGrossLocal, pe.currency, baseCurrency, rateMicros)
                : pe.baseAmountMinor !== 0
                  ? Math.abs(pe.baseAmountMinor)
                  : undefined
          const feeLocalMinor = Math.abs(pe.feeMinor)
          const feeBaseMinor = convertLocalOrUndefined(feeLocalMinor, pe.currency, rateMicros)
          const taxLocalMinor = Math.abs(pe.taxMinor)
          const taxBaseMinor = convertLocalOrUndefined(taxLocalMinor, pe.currency, rateMicros)
          const fxMissing =
            pe.currency !== baseCurrency &&
            rateMicros === null &&
            (grossBaseMinor === undefined ||
              (feeLocalMinor > 0 && feeBaseMinor === undefined) ||
              (taxLocalMinor > 0 && taxBaseMinor === undefined))

          transactions.push({
            id: pe.id,
            date: ev.eventDate,
            seqInDay: ev.seqInDay,
            type: txType,
            market: asset.market,
            symbol: asset.symbol,
            assetId: asset.id,
            assetClass: asset.assetClass,
            currency: pe.currency,
            quantity: qty,
            unitPriceLocal: pe.unitPriceScaled > 0 ? pe.unitPriceScaled / PRICE_SCALE : undefined,
            amountLocalMinor: rawGrossLocal,
            amountBaseMinor: grossBaseMinor,
            feeLocalMinor,
            feeBaseMinor,
            taxLocalMinor,
            taxBaseMinor,
            fxRate,
            fxMissing: fxMissing || undefined,
            note: ev.note ?? undefined,
            isRebalanceTrade: isRebalanceFlag
          })

          if (txType === 'BUY' || txType === 'SELL') {
            recentTxCandidates.push({
              id: pe.id,
              date: ev.eventDate,
              side: txType,
              assetId: asset.id,
              assetClass: asset.assetClass,
              amountBaseMinor: grossBaseMinor ?? 0,
              isRebalanceTrade: isRebalanceFlag
            })
          }
        }
        break
      }

      case 'DIVIDEND':
      case 'INTEREST':
      case 'FEE':
      case 'DIVIDEND_TAX_ADJUSTMENT': {
        if (posEntries.length > 0) {
          for (const pe of posEntries) {
            if (!isInScope(pe.includeInInvestmentSnapshot, pe.groupIdSnapshot, scopeFilter)) continue
            const asset = assetsById.get(pe.assetId)
            if (!asset) continue
            if (scope === 'investment' && isNonInvestmentAssetClass(asset.assetClass)) continue

            const rateMicros = resolveTxRateMicros(pe.currency, pe.txFxRateMicros, ev.eventDate)
            const fxRate =
              pe.currency === baseCurrency
                ? 1
                : rateMicros !== null && rateMicros > 0
                  ? rateMicros / FX_SCALE
                  : undefined

            if (ev.eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
              const signedTaxLocal = pe.taxMinor
              const signedTaxBase = convertLocalOrUndefined(signedTaxLocal, pe.currency, rateMicros)
              const fxMissing =
                pe.currency !== baseCurrency && rateMicros === null && signedTaxLocal !== 0
              transactions.push({
                id: pe.id,
                date: ev.eventDate,
                seqInDay: ev.seqInDay,
                type: 'DIVIDEND_TAX_ADJUSTMENT',
                market: asset.market,
                symbol: asset.symbol,
                assetId: asset.id,
                assetClass: asset.assetClass,
                currency: pe.currency,
                amountLocalMinor: 0,
                amountBaseMinor: 0,
                taxLocalMinor: signedTaxLocal,
                taxBaseMinor: signedTaxBase,
                fxRate,
                fxMissing: fxMissing || undefined,
                note: ev.note ?? undefined
              })
            } else {
              const grossLocalMinor = Math.abs(pe.grossAmountMinor)
              const grossBaseMinor = convertLocalOrUndefined(grossLocalMinor, pe.currency, rateMicros)
              const feeLocalMinor = Math.abs(pe.feeMinor)
              const feeBaseMinor = convertLocalOrUndefined(feeLocalMinor, pe.currency, rateMicros)
              const taxLocalMinor = Math.abs(pe.taxMinor)
              const taxBaseMinor = convertLocalOrUndefined(taxLocalMinor, pe.currency, rateMicros)
              const fxMissing =
                pe.currency !== baseCurrency &&
                rateMicros === null &&
                (grossLocalMinor > 0 || feeLocalMinor > 0 || taxLocalMinor > 0)
              transactions.push({
                id: pe.id,
                date: ev.eventDate,
                seqInDay: ev.seqInDay,
                type: ev.eventType,
                market: asset.market,
                symbol: asset.symbol,
                assetId: asset.id,
                assetClass: asset.assetClass,
                currency: pe.currency,
                amountLocalMinor: grossLocalMinor,
                amountBaseMinor: grossBaseMinor,
                feeLocalMinor,
                feeBaseMinor,
                taxLocalMinor,
                taxBaseMinor,
                fxRate,
                fxMissing: fxMissing || undefined,
                note: ev.note ?? undefined
              })
            }
          }
        } else if (cashEntries.length > 0) {
          for (const ce of cashEntries) {
            if (!isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, scopeFilter)) continue
            const rateMicros = resolveTxRateMicros(ce.currency, ce.txFxRateMicros, ev.eventDate)
            const fxRate =
              ce.currency === baseCurrency
                ? 1
                : rateMicros !== null && rateMicros > 0
                  ? rateMicros / FX_SCALE
                  : undefined

            if (ev.eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
              // Refund adds cash (negative tax), extra withhold deducts cash (positive tax)
              const signedTaxLocal = -ce.amountDeltaMinor
              const signedTaxBase =
                ce.baseAmountMinor !== 0
                  ? -ce.baseAmountMinor
                  : convertLocalOrUndefined(signedTaxLocal, ce.currency, rateMicros)
              const fxMissing =
                ce.currency !== baseCurrency &&
                rateMicros === null &&
                signedTaxBase === undefined &&
                signedTaxLocal !== 0
              transactions.push({
                id: ce.id,
                date: ev.eventDate,
                seqInDay: ev.seqInDay,
                type: 'DIVIDEND_TAX_ADJUSTMENT',
                currency: ce.currency,
                amountLocalMinor: 0,
                amountBaseMinor: 0,
                taxLocalMinor: signedTaxLocal,
                taxBaseMinor: signedTaxBase,
                fxRate,
                fxMissing: fxMissing || undefined,
                note: ev.note ?? undefined
              })
            } else {
              const grossLocalMinor = Math.abs(ce.amountDeltaMinor)
              const grossBaseMinor =
                ce.baseAmountMinor !== 0
                  ? Math.abs(ce.baseAmountMinor)
                  : convertLocalOrUndefined(grossLocalMinor, ce.currency, rateMicros)
              const fxMissing =
                ce.currency !== baseCurrency &&
                rateMicros === null &&
                grossBaseMinor === undefined &&
                grossLocalMinor > 0
              transactions.push({
                id: ce.id,
                date: ev.eventDate,
                seqInDay: ev.seqInDay,
                type: ev.eventType,
                currency: ce.currency,
                amountLocalMinor: grossLocalMinor,
                amountBaseMinor: grossBaseMinor,
                fxRate,
                fxMissing: fxMissing || undefined,
                note: ev.note ?? undefined
              })
            }
          }
        }
        break
      }

      case 'DEPOSIT':
      case 'WITHDRAW': {
        for (const ce of cashEntries) {
          if (!isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, scopeFilter)) continue
          const rateMicros = resolveTxRateMicros(ce.currency, ce.txFxRateMicros, ev.eventDate)
          const fxRate =
            ce.currency === baseCurrency
              ? 1
              : rateMicros !== null && rateMicros > 0
                ? rateMicros / FX_SCALE
                : undefined
          const grossLocalMinor = Math.abs(ce.amountDeltaMinor)
          const grossBaseMinor =
            ce.baseAmountMinor !== 0
              ? Math.abs(ce.baseAmountMinor)
              : convertLocalOrUndefined(grossLocalMinor, ce.currency, rateMicros)
          const fxMissing =
            ce.currency !== baseCurrency &&
            rateMicros === null &&
            grossBaseMinor === undefined &&
            grossLocalMinor > 0
          transactions.push({
            id: ce.id,
            date: ev.eventDate,
            seqInDay: ev.seqInDay,
            type: ev.eventType,
            currency: ce.currency,
            amountLocalMinor: grossLocalMinor,
            amountBaseMinor: grossBaseMinor,
            fxRate,
            fxMissing: fxMissing || undefined,
            note: ev.note ?? undefined
          })
        }
        break
      }

      case 'REPAYMENT': {
        // Match ledger.ts classifyExternalCashflow (§4.2):
        // In full net_worth view (ALL), paying a credit card reduces cash & debt equally (CF = 0).
        // In investment view or a specific group, cash leaving an in-scope account is an outflow!
        if (scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY) {
          break
        }
        for (const ce of cashEntries) {
          if (!isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, scopeFilter)) continue
          const rateMicros = resolveTxRateMicros(ce.currency, ce.txFxRateMicros, ev.eventDate)
          const fxRate =
            ce.currency === baseCurrency
              ? 1
              : rateMicros !== null && rateMicros > 0
                ? rateMicros / FX_SCALE
                : undefined
          const grossLocalMinor = Math.abs(ce.amountDeltaMinor)
          const grossBaseMinor =
            ce.baseAmountMinor !== 0
              ? Math.abs(ce.baseAmountMinor)
              : convertLocalOrUndefined(grossLocalMinor, ce.currency, rateMicros)
          const fxMissing =
            ce.currency !== baseCurrency &&
            rateMicros === null &&
            grossBaseMinor === undefined &&
            grossLocalMinor > 0
          transactions.push({
            id: ce.id,
            date: ev.eventDate,
            seqInDay: ev.seqInDay,
            type: 'REPAYMENT',
            currency: ce.currency,
            amountLocalMinor: grossLocalMinor,
            amountBaseMinor: grossBaseMinor,
            fxRate,
            fxMissing: fxMissing || undefined,
            note: ev.note ?? undefined
          })
        }
        break
      }

      case 'VALUATION':
      case 'CALIBRATION': {
        for (const cal of calEntries) {
          prevCalibrationPrincipalByAsset.set(cal.assetId, cal.principalCostMinor)
        }
        break
      }

      case 'CONTRIBUTION':
      case 'REDEMPTION': {
        const hasInScopeCash = cashEntries.some((ce) =>
          isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, scopeFilter)
        )
        for (const cal of calEntries) {
          const prevPrincipal = prevCalibrationPrincipalByAsset.get(cal.assetId) ?? 0
          prevCalibrationPrincipalByAsset.set(cal.assetId, cal.principalCostMinor)
          if (hasInScopeCash) continue
          const asset = assetsById.get(cal.assetId)
          if (!asset) continue
          const acc = accountsById.get(asset.accountId)
          const includeInInv = effectiveAssetIncludeInInvestment(asset)
          const effGroup = effectiveAssetGroupId(asset, acc)
          if (!isInScope(includeInInv, effGroup, scopeFilter)) continue
          if (scope === 'investment' && isNonInvestmentAssetClass(asset.assetClass)) continue

          const flowLocal = Math.abs(cal.principalCostMinor - prevPrincipal)
          if (flowLocal <= 0) continue
          const rateMicros = resolveTxRateMicros(asset.currency, null, ev.eventDate)
          const fxRate =
            asset.currency === baseCurrency
              ? 1
              : rateMicros !== null && rateMicros > 0
                ? rateMicros / FX_SCALE
                : undefined
          const flowBase = convertLocalOrUndefined(flowLocal, asset.currency, rateMicros)
          const fxMissing = asset.currency !== baseCurrency && rateMicros === null
          transactions.push({
            id: cal.id,
            date: ev.eventDate,
            seqInDay: ev.seqInDay,
            type: ev.eventType === 'CONTRIBUTION' ? 'DEPOSIT' : 'WITHDRAW',
            market: asset.market,
            symbol: asset.symbol,
            assetId: asset.id,
            assetClass: asset.assetClass,
            currency: asset.currency,
            amountLocalMinor: flowLocal,
            amountBaseMinor: flowBase,
            fxRate,
            fxMissing: fxMissing || undefined,
            note: ev.note ?? undefined
          })
        }
        break
      }

      default:
        break
    }
  }

  // 3. Resolve period start / end dates for point-in-time startHoldings & endHoldings
  let periodStartDate: string
  let periodEndDate: string
  if (typeof period === 'number') {
    const yearInt = Math.trunc(period)
    const start = `${String(yearInt).padStart(4, '0')}-01-01`
    const yearEnd = `${String(yearInt).padStart(4, '0')}-12-31`
    periodStartDate = start
    periodEndDate = asOfDate >= start && asOfDate <= yearEnd ? asOfDate : yearEnd
  } else if (period === 'trailing_12m') {
    periodEndDate = asOfDate
    periodStartDate = computeTrailing12mStartIso(asOfDate)
  } else {
    // 'all_time'
    const allDates = [
      ...snapshots.map((s) => s.date),
      ...transactions.map((t) => t.date)
    ].sort()
    periodEndDate = asOfDate
    periodStartDate = allDates.length > 0 ? allDates[0] : asOfDate
  }

  // Align startHoldingsDate with the opening baseline used by computeAnnualAttributionPure
  const priorSnaps = snapshots.filter((s) => s.date < periodStartDate)
  const latestPriorSnap = priorSnaps.length > 0 ? priorSnaps[priorSnaps.length - 1] : null
  const inPeriodSnaps = snapshots.filter(
    (s) => s.date >= periodStartDate && s.date <= periodEndDate
  )
  const periodStartDay = parseIsoDateToUtcDay(periodStartDate) ?? 0
  const latestPriorDay = latestPriorSnap ? parseIsoDateToUtcDay(latestPriorSnap.date) : null
  const hasExactStartSnap = inPeriodSnaps.length > 0 && inPeriodSnaps[0].date === periodStartDate
  const usePriorBaseline =
    period !== 'all_time' &&
    latestPriorSnap !== null &&
    latestPriorDay !== null &&
    (!hasExactStartSnap || periodStartDay - latestPriorDay <= 10)

  const startHoldingsDate = usePriorBaseline
    ? latestPriorSnap.date
    : inPeriodSnaps.length > 0 && inPeriodSnaps[0].netWorthMinor !== 0
      ? inPeriodSnaps[0].date
      : shiftIsoDateDays(periodStartDate, -1)
  const endHoldingsDate =
    inPeriodSnaps.length > 0 ? inPeriodSnaps[inPeriodSnaps.length - 1].date : periodEndDate

  const startSnapshotAudit = auditByDate.get(startHoldingsDate) ?? null
  const endSnapshotAudit = auditByDate.get(endHoldingsDate) ?? null

  const startFxMap = mergeAuditFxIntoMap(
    getCachedFxMap(startHoldingsDate),
    startSnapshotAudit?.fxRatesMicros,
    startHoldingsDate
  )
  const endFxMap = mergeAuditFxIntoMap(
    getCachedFxMap(endHoldingsDate),
    endSnapshotAudit?.fxRatesMicros,
    endHoldingsDate
  )

  const startFxRates = extractMajorFxMap(baseCurrency, startFxMap)
  const endFxRates = extractMajorFxMap(baseCurrency, endFxMap)

  // Reuse unified scope-aware `extractExternalCashflows` (ledger.ts) so DEPOSIT, WITHDRAW,
  // REPAYMENT, TRANSFER_INTERNAL boundary crossings, etc. are identical across netExternalFlow, TWR & XIRR!
  const endFxRecordMap: Record<string, number> = {}
  for (const [pair, rec] of endFxMap.entries()) {
    const eff = rec.manualOverrideMicros ?? rec.rateMicros
    if (Number.isSafeInteger(eff) && eff > 0) endFxRecordMap[pair] = eff
  }
  const extractedFlows = extractExternalCashflows(
    data.events,
    data.positionEntries,
    data.cashEntries,
    scopeFilter,
    {
      calibrationEntries: data.calibrationEntries,
      assetsById,
      accountsById,
      baseCurrency,
      fxRatesByPair: endFxRecordMap,
      toDate: periodEndDate
    }
  )
  const externalCashflows: AnnualAttributionExternalCashflowInput[] = extractedFlows.map((cf) => ({
    eventId: cf.eventId,
    date: cf.eventDate,
    amountBaseMinor: cf.amountBaseMinor,
    reason: cf.reason
  }))

  const {
    holdings: startHoldings,
    missingFxCurrencies: startMissingFx,
    missingPriceSymbols: startMissingPrice
  } = buildHoldingsForDate({
    portfolio,
    asOfDate: startHoldingsDate,
    scope,
    groupScopeKey,
    baseCurrency,
    fxMap: startFxMap,
    snapshotAudit: startSnapshotAudit
  })

  const {
    holdings: endHoldings,
    positions: endPositions,
    cashBalances: endCashBalances,
    missingFxCurrencies: endMissingFx,
    missingPriceSymbols: endMissingPrice
  } = buildHoldingsForDate({
    portfolio,
    asOfDate: endHoldingsDate,
    scope,
    groupScopeKey,
    baseCurrency,
    fxMap: endFxMap,
    snapshotAudit: endSnapshotAudit
  })

  const missingFxCurrencies = Array.from(new Set([...startMissingFx, ...endMissingFx])).sort()
  const missingPriceSymbols = Array.from(new Set([...startMissingPrice, ...endMissingPrice])).sort()

  // 4. Build optional Rebalance Execution Progress input (as of latest period/current date)
  const rebalanceAsOfDate =
    period === 'trailing_12m' || period === 'all_time' || period === fallbackYear
      ? asOfDate
      : endHoldingsDate
  const rebalanceState =
    rebalanceAsOfDate === endHoldingsDate
      ? { positions: endPositions, cashBalances: endCashBalances, fxMap: endFxMap }
      : {
          positions: portfolio.listPositions({
            scope: 'investment',
            groupScopeKey,
            asOfDate: rebalanceAsOfDate
          }),
          cashBalances: portfolio.listCashBalances({ asOfDate: rebalanceAsOfDate }),
          fxMap: getCachedFxMap(rebalanceAsOfDate)
        }

  const rebalanceInput = buildRebalanceInput({
    portfolio,
    groupScopeKey,
    baseCurrency,
    endPositions: rebalanceState.positions,
    endCashBalances: rebalanceState.cashBalances,
    endFxMap: rebalanceState.fxMap,
    endHoldingsDate: rebalanceAsOfDate,
    lookbackDays: rebalanceLookbackDays,
    recentTxCandidates,
    locale
  })

  const computeInput: ComputeAnnualAttributionInput = {
    year: period,
    baseCurrency,
    scope,
    asOfDate,
    snapshots,
    startHoldings,
    endHoldings,
    startFxRates,
    endFxRates,
    transactions,
    externalCashflows,
    missingFxCurrencies,
    missingPriceSymbols,
    usDividendWithholdingRateBps,
    rebalanceInput
  }

  return computeAnnualAttributionPure(computeInput)
}
