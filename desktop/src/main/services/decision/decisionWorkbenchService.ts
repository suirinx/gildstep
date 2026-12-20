// Read-only Main-Process Decision Workbench orchestrator for Gildstep v0.12.0:
// - simulatePreTradeImpact: strictly read-only portfolio impact simulator
// - getTradingBehaviorReview: strictly read-only personal trading behavior analytics
// Never writes to user SQLite databases or market-cache.db.

import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import { resolveFxRateMicros } from '../../../shared/engine/accounting'
import { normalizeInstrumentSymbol } from '../../../shared/engine/checkin'
import {
  FX_SCALE,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import {
  inferAssetClassForMarket,
  inferCurrencyForMarket,
  simulatePreTradeImpactPure,
  type PreTradeCashRowInput,
  type PreTradeTargetAssetMeta
} from '../../../shared/engine/preTradeSimulator'
import { computeTechnicalIndicators } from '../../../shared/engine/technicalIndicators'
import {
  computeTradingBehaviorReviewPure,
  makeBehaviorSeriesKey,
  type BehaviorPriorTradeEventInput,
  type BehaviorTradeInput
} from '../../../shared/engine/tradingBehavior'
import type {
  AccountRecord,
  AssetRecord,
  CashAccountBalance,
  CurrencyCode,
  FxRateRecord,
  LedgerEventWithEntries,
  Market,
  OhlcvAdjustmentMode,
  OhlcvBarRecord,
  OhlcvWithIndicatorsResult,
  PreTradeImpactRequest,
  PreTradeImpactResult,
  PriceObservationRecord,
  TechnicalIndicatorSnapshot,
  TradingBehaviorReviewRequest,
  TradingBehaviorReviewResult,
  ViewScope
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../../../shared/types/domain'
import type { MarketCacheDb } from '../../db/marketCacheDb'
import type { DomainRepositories } from '../../db/repositories'
import { FX_STALE_DAYS, OTC_NAV_STALE_DAYS, QUOTE_STALE_DAYS } from '../../db/repositories/portfolioInsights'
import { canonicalizeSymbol } from '../quotes/adapters'

export interface OhlcvReaderLike {
  getOhlcvWithIndicators(input: {
    symbol: string
    market: Market
    adjMode?: OhlcvAdjustmentMode
    limitBars?: number
  }): OhlcvWithIndicatorsResult
  getBars?(input: {
    market: Market
    symbol: string
    adjMode?: OhlcvAdjustmentMode
    limit?: number
    fromDate?: string
    toDate?: string
  }): OhlcvBarRecord[]
}

export interface DecisionWorkbenchServiceOptions {
  ohlcvService?: OhlcvReaderLike | null
  cacheDb?: MarketCacheDb | null
  nowProvider?: () => Date
}

function diffCalendarDays(earlierIsoDate: string, laterIsoDate: string): number {
  const a = Date.parse(`${earlierIsoDate.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIsoDate.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

function filterCashByScope(
  balances: readonly CashAccountBalance[],
  scope: ViewScope,
  groupScopeKey: string
): CashAccountBalance[] {
  return balances.filter((b) => {
    if (scope === 'investment' && !b.includeInInvestment) return false
    if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && b.groupId !== groupScopeKey) return false
    return true
  })
}

function resolveFxLegsForCurrency(
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  fxMap: Map<string, FxRateRecord>
): FxRateRecord[] | null {
  if (fromCurrency === toCurrency) return []
  const direct =
    fxMap.get(`${fromCurrency}/${toCurrency}`) ?? fxMap.get(`${toCurrency}/${fromCurrency}`)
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
  return diffCalendarDays(marketDate, asOfDate) > FX_STALE_DAYS
}

function computeCurrentDrawdownRatio(points: ReadonlyArray<{ navUnit: number | null }>): number | null {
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

function deriveUnitPriceFromGross(
  grossMinor: number,
  qtyScaled: number,
  currency: CurrencyCode
): number {
  const absQty = Math.abs(Math.trunc(qtyScaled))
  if (grossMinor <= 0 || absQty <= 0) return 0
  const minorFactorBig = BigInt(currencyMinorFactor(currency))
  const price = mulDivHalfEven(
    BigInt(Math.trunc(grossMinor)) * QTY_SCALE_BIGINT,
    PRICE_SCALE_BIGINT,
    BigInt(absQty) * minorFactorBig
  )
  return toSafeNumber(price, 'decision.derivedUnitPrice')
}

function sameMarketSymbol(
  marketA: Market,
  symbolA: string,
  marketB: Market,
  symbolB: string
): boolean {
  if (marketA !== marketB) return false
  const normA = normalizeInstrumentSymbol(marketA, symbolA) || symbolA.trim().toUpperCase()
  const normB = normalizeInstrumentSymbol(marketB, symbolB) || symbolB.trim().toUpperCase()
  return normA === normB
}

function listAllLedgerEventsPaginated(
  repos: DomainRepositories,
  filter: {
    eventTypes: Array<'BUY' | 'SELL' | 'REVERSAL'>
    toDate?: string
  }
): LedgerEventWithEntries[] {
  const pageSize = 500
  const all: LedgerEventWithEntries[] = []
  let offset = 0

  for (;;) {
    const batch = repos.portfolio.listEvents({
      eventTypes: filter.eventTypes,
      toDate: filter.toDate,
      limit: pageSize,
      offset
    })
    all.push(...batch)
    if (batch.length < pageSize) break
    offset += pageSize
  }

  return all
}

export class DecisionWorkbenchService {
  private readonly ohlcvService: OhlcvReaderLike | null
  private readonly cacheDb: MarketCacheDb | null
  private readonly nowProvider: () => Date

  constructor(options: DecisionWorkbenchServiceOptions = {}) {
    this.ohlcvService = options.ohlcvService ?? null
    this.cacheDb = options.cacheDb ?? null
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  private todayIso(): string {
    return getTodayIsoInTimezone(this.nowProvider(), 'Asia/Shanghai')
  }

  private readCachedBars(
    market: Market,
    symbol: string,
    options?: { toDate?: string; limit?: number }
  ): OhlcvBarRecord[] {
    const canonical = canonicalizeSymbol(symbol, market)
    const rawUpper = symbol.trim().toUpperCase()
    const candidates = canonical === rawUpper ? [canonical] : [canonical, rawUpper]

    if (this.cacheDb) {
      for (const sym of candidates) {
        try {
          const bars = this.cacheDb
            .getBars({
              market,
              symbol: sym,
              toDate: options?.toDate,
              limit: options?.limit
            })
            .filter((b) => b.barStatus !== 'provisional')
          if (bars.length > 0) return bars
        } catch {
          // Ignore cache read error and continue fallback
        }
      }
    }

    if (this.ohlcvService?.getBars) {
      for (const sym of candidates) {
        try {
          const bars = this.ohlcvService
            .getBars({
              market,
              symbol: sym,
              toDate: options?.toDate,
              limit: options?.limit
            })
            .filter((b) => b.barStatus !== 'provisional')
          if (bars.length > 0) return bars
        } catch {
          // Ignore and continue fallback
        }
      }
    }

    if (this.ohlcvService) {
      try {
        const res = this.ohlcvService.getOhlcvWithIndicators({
          symbol: canonical,
          market,
          limitBars: options?.limit
        })
        if (res.bars.length > 0) {
          return options?.toDate
            ? res.bars.filter((b) => b.barDate <= options.toDate!)
            : res.bars
        }
      } catch {
        // Ignore missing/uninitialized OHLCV cache
      }
    }

    return []
  }

  private readTechnicalSnapshot(
    market: Market,
    symbol: string,
    asOfDate: string,
    isHistorical: boolean
  ): TechnicalIndicatorSnapshot | null {
    const canonical = canonicalizeSymbol(symbol, market)

    // Historical simulations must filter bars <= asOfDate to prevent lookahead bias
    if (isHistorical) {
      const bars = this.readCachedBars(market, canonical, { toDate: asOfDate, limit: 300 })
      if (bars.length === 0) return null
      return computeTechnicalIndicators({ symbol: canonical, market, bars }).snapshot
    }

    if (this.ohlcvService) {
      try {
        const res = this.ohlcvService.getOhlcvWithIndicators({
          symbol: canonical,
          market,
          limitBars: 240
        })
        if (res.snapshot.barCount > 0) {
          return res.snapshot
        }
      } catch {
        // Fallback to cacheDb directly
      }
    }

    const bars = this.readCachedBars(market, canonical, { toDate: asOfDate, limit: 300 })
    if (bars.length === 0) return null
    return computeTechnicalIndicators({ symbol: canonical, market, bars }).snapshot
  }

  /**
   * STRICTLY READ-ONLY Pre-Trade Portfolio Impact Simulation.
   * Reads overview, positions, cash metrics, obligations, rebalance targets, risk context,
   * fund disclosures, quotes/FX, watchlist, and cached OHLCV snapshot — zero DB writes.
   */
  public simulatePreTradeImpact(
    repos: DomainRepositories,
    input: PreTradeImpactRequest,
    locale: AppLocale = getAppLocale()
  ): PreTradeImpactResult {
    const scope: ViewScope = input.scope ?? 'net_worth'
    const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const todayIso = this.todayIso()
    const asOfDate = input.asOfDate ?? todayIso
    const isHistorical = asOfDate < todayIso

    const settings = repos.portfolio.getSettings()
    const baseCurrency = settings.baseCurrency
    const reserveWindowDays = Math.max(1, Math.trunc(settings.obligationReserveWindowDays ?? 30))

    const summary = repos.portfolio.getOverview({ scope, groupScopeKey, asOfDate })
    const positions = repos.portfolio.listPositions({ scope, groupScopeKey, asOfDate })
    const allAccounts = repos.portfolio.listAccounts({ includeArchived: true })
    const allAssets = repos.portfolio.listAssets({ includeArchived: true })
    const fxMap = repos.portfolio.getValuationFxMapForDate(asOfDate)
    const cashMetrics = repos.obligations.getCashMetrics(asOfDate, reserveWindowDays)
    const fundDisclosures = repos.portfolio.listFundDisclosures()
    const quotes = repos.portfolio.getQuotesCache()
    const watchlist = repos.portfolio.listWatchlist()
    const rebalanceTarget =
      repos.portfolio.getRebalanceTarget(groupScopeKey, 'asset_class') ??
      repos.portfolio.getRebalanceTarget(groupScopeKey, 'holding')

    // Read-only active signals & journal guard prices for 6-flag risk accuracy
    const activeSignals = repos.portfolio.agentResearch.listActiveSignals(asOfDate)
    const journals = isHistorical ? [] : repos.settingsAlerts.listJournals()
    const guardPricesByAssetId = new Map<string, { stopLoss: number | null; target: number | null }>()
    for (const j of journals) {
      const assetId = j.eventSummary?.assetId
      if (!assetId || guardPricesByAssetId.has(assetId)) continue
      if (j.stopLossPriceScaled != null || j.targetPriceScaled != null) {
        guardPricesByAssetId.set(assetId, {
          stopLoss: j.stopLossPriceScaled ?? null,
          target: j.targetPriceScaled ?? null
        })
      }
    }

    // Scoped cash aggregation by currency in baseCurrency
    const scopedCashBalances = filterCashByScope(
      repos.portfolio.listCashBalances({ asOfDate }),
      scope,
      groupScopeKey
    )

    const cashByCurrencyMap = new Map<
      CurrencyCode,
      {
        availableBig: bigint
        frozenBig: bigint
        totalBig: bigint
        missingFx: boolean
        staleFx: boolean
      }
    >()
    let liquidAvailableCashBaseBig = 0n
    const liquidCashMissingFxCurrencies = new Set<CurrencyCode>()
    const missingFxCurrencies = new Set<CurrencyCode>(summary.missingFxCurrencies ?? [])
    const staleFxCurrencies = new Set<CurrencyCode>()

    const checkCurrencyFxQuality = (ccy: CurrencyCode): { rate: number | null; stale: boolean } => {
      if (ccy === baseCurrency) return { rate: FX_SCALE, stale: false }
      const rate = resolveFxRateMicros(ccy, baseCurrency, fxMap)
      const legs = resolveFxLegsForCurrency(ccy, baseCurrency, fxMap)
      if (rate === null || !legs) {
        missingFxCurrencies.add(ccy)
        return { rate: null, stale: false }
      }
      const stale = legs.some((leg) => isFxLegStale(leg, asOfDate))
      if (stale) staleFxCurrencies.add(ccy)
      return { rate, stale }
    }

    for (const bal of scopedCashBalances) {
      const { rate, stale } = checkCurrencyFxQuality(bal.currency)
      const entry = cashByCurrencyMap.get(bal.currency) ?? {
        availableBig: 0n,
        frozenBig: 0n,
        totalBig: 0n,
        missingFx: false,
        staleFx: false
      }
      if (rate === null) {
        if (bal.totalMinor !== 0 || bal.frozenMinor !== 0) {
          entry.missingFx = true
        }
        if (bal.isLiquidCash && (bal.availableMinor !== 0 || bal.totalMinor !== 0)) {
          liquidCashMissingFxCurrencies.add(bal.currency)
        }
      } else {
        const totalBase = convertMinorCurrency(bal.totalMinor, bal.currency, baseCurrency, rate)
        const frozenBase = convertMinorCurrency(
          Math.max(0, bal.frozenMinor),
          bal.currency,
          baseCurrency,
          rate
        )
        const availBase = convertMinorCurrency(bal.availableMinor, bal.currency, baseCurrency, rate)
        entry.totalBig += BigInt(totalBase)
        entry.frozenBig += BigInt(bal.totalMinor < 0 ? 0 : frozenBase)
        entry.availableBig += BigInt(availBase)
        if (stale) entry.staleFx = true
        if (bal.isLiquidCash) {
          liquidAvailableCashBaseBig += BigInt(availBase)
        }
      }
      cashByCurrencyMap.set(bal.currency, entry)
    }

    // Scoped obligation reserve (unified with Overview via obligationsRepo.getCashMetrics)
    const scopedAccountIds = new Set(
      allAccounts
        .filter((a: AccountRecord) => {
          if (scope === 'investment' && !a.includeInInvestment) return false
          if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && a.groupId !== groupScopeKey) return false
          return true
        })
        .map((a) => a.id)
    )

    const missingObligationFxCurrencies = new Set<CurrencyCode>()
    const staleObligationFxCurrencies = new Set<CurrencyCode>()
    let scopedReserveBig = 0n
    for (const [key, reservedNative] of Object.entries(cashMetrics.reservedByAccountCurrency)) {
      if (reservedNative <= 0) continue
      const sepIdx = key.lastIndexOf(':')
      if (sepIdx <= 0) continue
      const accId = key.slice(0, sepIdx)
      const ccy = key.slice(sepIdx + 1) as CurrencyCode
      if (!scopedAccountIds.has(accId)) continue
      const { rate, stale } = checkCurrencyFxQuality(ccy)
      if (rate === null) {
        missingObligationFxCurrencies.add(ccy)
      } else {
        if (stale) staleObligationFxCurrencies.add(ccy)
        scopedReserveBig += BigInt(convertMinorCurrency(reservedNative, ccy, baseCurrency, rate))
      }
    }

    const isGlobalScope = scope === 'net_worth' && groupScopeKey === ALL_GROUP_SCOPE_KEY
    if (isGlobalScope) {
      scopedReserveBig = BigInt(Math.max(0, Math.trunc(cashMetrics.totalMandatoryReservedBaseMinor)))
      for (const ccy of cashMetrics.missingObligationFxCurrencies ?? []) {
        if (ccy !== baseCurrency) {
          missingObligationFxCurrencies.add(ccy)
          missingFxCurrencies.add(ccy)
        }
      }
      for (const ccy of cashMetrics.staleObligationFxCurrencies ?? []) {
        if (ccy !== baseCurrency) {
          staleObligationFxCurrencies.add(ccy)
          staleFxCurrencies.add(ccy)
        }
      }
      for (const ccy of cashMetrics.missingFxCurrencies ?? []) {
        if (ccy !== baseCurrency) {
          missingFxCurrencies.add(ccy)
        }
      }
    }

    const globalObligationFxIncomplete =
      isGlobalScope &&
      (cashMetrics.obligationFxComplete === false ||
        cashMetrics.personalRealInvestableBaseMinor === null)
    const obligationFxComplete =
      !globalObligationFxIncomplete &&
      missingObligationFxCurrencies.size === 0 &&
      staleObligationFxCurrencies.size === 0 &&
      liquidCashMissingFxCurrencies.size === 0
    const allIncompleteReserveFxCurrencies = Array.from(
      new Set<CurrencyCode>([
        ...missingObligationFxCurrencies,
        ...staleObligationFxCurrencies,
        ...liquidCashMissingFxCurrencies
      ])
    ).sort()

    // Check stale quotes and FX quality on existing positions
    const staleAssetIds = new Set<string>()
    for (const p of positions) {
      checkCurrencyFxQuality(p.asset.currency)
      if (p.missingPrice || p.isManualOverride) continue
      if (p.asset.quoteMode && p.asset.quoteMode !== 'auto') continue
      const marketDate = (p.navDate ?? p.quoteAt ?? '').slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(marketDate)) {
        staleAssetIds.add(p.assetId)
        continue
      }
      const limit = p.asset.market === 'CN_OTC_FUND' ? OTC_NAV_STALE_DAYS : QUOTE_STALE_DAYS
      if (diffCalendarDays(marketDate, asOfDate) > limit) {
        staleAssetIds.add(p.assetId)
      }
    }

    // Resolve target asset metadata, quote/watchlist/OHLCV price, and FX
    const matchedAsset: AssetRecord | undefined =
      (input.assetId ? allAssets.find((a) => a.id === input.assetId) : undefined) ??
      allAssets.find(
        (a) =>
          !a.archived &&
          sameMarketSymbol(a.market, a.symbol, input.market, input.symbol) &&
          (!input.accountId || a.accountId === input.accountId)
      ) ??
      allAssets.find((a) => sameMarketSymbol(a.market, a.symbol, input.market, input.symbol))

    const matchedWatch = watchlist.find((w) =>
      sameMarketSymbol(w.market, w.symbol, input.market, input.symbol)
    )
    const matchedPos =
      (matchedAsset ? positions.find((p) => p.assetId === matchedAsset.id) : undefined) ??
      positions.find((p) =>
        sameMarketSymbol(p.asset.market, p.asset.symbol, input.market, input.symbol)
      )

    const targetCurrency: CurrencyCode =
      input.currency ??
      matchedAsset?.currency ??
      matchedWatch?.currency ??
      matchedPos?.asset.currency ??
      inferCurrencyForMarket(input.market)

    const targetMeta: PreTradeTargetAssetMeta = {
      assetId: input.assetId ?? matchedAsset?.id ?? matchedPos?.assetId ?? null,
      symbol: canonicalizeSymbol(input.symbol, input.market),
      name:
        matchedAsset?.name ??
        matchedWatch?.name ??
        matchedPos?.asset.name ??
        input.symbol.trim(),
      market: input.market,
      assetClass:
        matchedAsset?.assetClass ??
        matchedWatch?.assetClass ??
        matchedPos?.asset.assetClass ??
        inferAssetClassForMarket(input.market),
      currency: targetCurrency,
      priceUnit: matchedAsset?.priceUnit ?? matchedWatch?.priceUnit ?? 'share',
      defaultFeeBps: matchedAsset?.defaultFeeBps ?? matchedPos?.asset.defaultFeeBps ?? 10,
      instrumentId: matchedAsset?.instrumentId ?? matchedWatch?.instrumentId ?? null
    }

    const technicalSnapshot = this.readTechnicalSnapshot(
      input.market,
      input.symbol,
      asOfDate,
      isHistorical
    )

    const quoteForAsset = matchedAsset
      ? quotes.find((q) => q.assetId === matchedAsset.id)
      : undefined
    const cachedQuotePrice =
      quoteForAsset && !isHistorical
        ? (quoteForAsset.manualOverridePriceScaled ?? quoteForAsset.officialPriceScaled)
        : null

    const resolvedUnitPriceScaled: number | null =
      input.unitPriceScaled != null && input.unitPriceScaled > 0
        ? input.unitPriceScaled
        : matchedPos?.marketPriceScaled != null && matchedPos.marketPriceScaled > 0
          ? matchedPos.marketPriceScaled
          : cachedQuotePrice != null && cachedQuotePrice > 0
            ? cachedQuotePrice
            : !isHistorical &&
                matchedWatch?.latestPriceScaled != null &&
                matchedWatch.latestPriceScaled > 0
              ? matchedWatch.latestPriceScaled
              : null

    const fxRateToBaseMicros =
      targetCurrency === baseCurrency
        ? FX_SCALE
        : resolveFxRateMicros(targetCurrency, baseCurrency, fxMap)

    const cashByCurrencyBaseMinor: PreTradeCashRowInput[] = Array.from(
      cashByCurrencyMap.entries()
    ).map(([ccy, row]) => ({
      currency: ccy,
      availableBaseMinor: toSafeNumber(row.availableBig, `pretrade.cashAvail.${ccy}`),
      frozenBaseMinor: toSafeNumber(row.frozenBig, `pretrade.cashFrozen.${ccy}`),
      totalBaseMinor: toSafeNumber(row.totalBig, `pretrade.cashTotal.${ccy}`),
      missingFx: row.missingFx,
      staleFx: row.staleFx
    }))

    // P1-09: Never fall back to non-liquid cash accounts when liquid cash is 0
    const availableCashBaseMinor = toSafeNumber(
      liquidAvailableCashBaseBig,
      'pretrade.liquidAvailCash'
    )

    return simulatePreTradeImpactPure(
      {
        request: input,
        asOfDate,
        computedAt: this.nowProvider().toISOString(),
        scope,
        groupScopeKey,
        baseCurrency,
        summary,
        positions,
        cashByCurrencyBaseMinor,
        availableCashBaseMinor,
        reserve30dBaseMinor: toSafeNumber(scopedReserveBig, 'pretrade.scopedReserve'),
        reserveWindowDays,
        obligationFxComplete,
        missingObligationFxCurrencies: allIncompleteReserveFxCurrencies,
        targetAsset: targetMeta,
        unitPriceScaled: resolvedUnitPriceScaled,
        fxRateToBaseMicros,
        rebalanceTarget,
        fundDisclosures,
        technicalSnapshot,
        activeSignals,
        guardPricesByAssetId,
        staleAssetIds,
        missingFxCount: missingFxCurrencies.size,
        staleFxCount: staleFxCurrencies.size,
        currentDrawdownRatio: computeCurrentDrawdownRatio(summary.twr.points),
        maxDrawdownRatio: summary.twr.maxDrawdown
      },
      locale
    )
  }

  /**
   * STRICTLY READ-ONLY Personal Trading Behavior Analytics.
   * Reads real BUY/SELL ledger events (excluding reversed events), trade journals,
   * cached daily OHLCV bars (falling back to price_observations), and FX — zero DB writes.
   */
  public getTradingBehaviorReview(
    repos: DomainRepositories,
    input?: TradingBehaviorReviewRequest,
    locale: AppLocale = getAppLocale()
  ): TradingBehaviorReviewResult {
    const scope: ViewScope = input?.scope ?? 'net_worth'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const todayIso = this.todayIso()
    const asOfDate = input?.asOfDate ?? todayIso
    const fromDate = input?.fromDate
    const effectiveToDate =
      input?.toDate && input.toDate < asOfDate ? input.toDate : asOfDate
    const baseCurrency = repos.portfolio.getBaseCurrency()

    const assets = repos.portfolio.listAssets({ includeArchived: true })
    const accounts = repos.portfolio.listAccounts({ includeArchived: true })
    const assetById = new Map(assets.map((a) => [a.id, a] as const))
    const accountById = new Map(accounts.map((a) => [a.id, a] as const))
    const journals = repos.settingsAlerts.listJournals()
    const journalByEventId = new Map(journals.map((j) => [j.eventId, j] as const))
    const fxMap = repos.portfolio.getValuationFxMapForDate(asOfDate)

    const allEvents = listAllLedgerEventsPaginated(repos, {
      eventTypes: ['BUY', 'SELL', 'REVERSAL'],
      toDate: asOfDate
    })

    const reversedEventIds = new Set<string>()
    for (const item of allEvents) {
      if (item.event.eventType === 'REVERSAL' && item.event.reversesEventId) {
        reversedEventIds.add(item.event.reversesEventId)
      }
    }

    const trades: BehaviorTradeInput[] = []
    const priorTradeHistory: BehaviorPriorTradeEventInput[] = []

    const tradedSeriesTargets = new Map<string, { market: Market; symbol: string }>()
    const tradedInstrumentIds = new Set<string>()

    for (const item of allEvents) {
      const ev = item.event
      if (ev.eventType !== 'BUY' && ev.eventType !== 'SELL') continue
      if (reversedEventIds.has(ev.id)) continue

      const linkedJournal = item.journal ?? journalByEventId.get(ev.id) ?? null

      for (const pe of item.positionEntries) {
        if (pe.pendingStatus === 'cancelled') continue
        const asset = assetById.get(pe.assetId)
        if (!asset) continue

        const account = accountById.get(pe.accountId)
        const effectiveGroup = pe.groupIdSnapshot || asset.groupId || account?.groupId || ''
        if (
          scope === 'investment' &&
          (!pe.includeInInvestmentSnapshot || isNonInvestmentAssetClass(asset.assetClass))
        ) {
          continue
        }
        if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && effectiveGroup !== groupScopeKey) {
          continue
        }

        const absQty = Math.abs(Math.trunc(pe.quantityDeltaScaled))

        if (fromDate && ev.eventDate < fromDate) {
          // P1-13: Pass BOTH pre-window BUY and SELL events so FIFO holding-period tracking
          // accurately closes lots sold prior to `fromDate` instead of inflating holding days.
          if ((ev.eventType === 'BUY' || ev.eventType === 'SELL') && absQty > 0) {
            priorTradeHistory.push({
              assetId: pe.assetId,
              eventDate: ev.eventDate,
              seqInDay: ev.seqInDay,
              quantityScaled: absQty,
              eventType: ev.eventType
            })
          }
          continue
        }

        if (ev.eventDate > effectiveToDate) continue

        const unitPriceScaled =
          pe.unitPriceScaled > 0
            ? Math.trunc(pe.unitPriceScaled)
            : deriveUnitPriceFromGross(pe.grossAmountMinor, absQty, pe.currency)

        const txFxMicros =
          pe.currency === baseCurrency
            ? FX_SCALE
            : pe.txFxRateMicros > 0
              ? pe.txFxRateMicros
              : (resolveFxRateMicros(pe.currency, baseCurrency, fxMap) ?? FX_SCALE)

        const grossAmountMinor = Math.max(0, Math.trunc(pe.grossAmountMinor))
        const grossAmountBaseMinor =
          pe.currency === baseCurrency
            ? grossAmountMinor
            : convertMinorCurrency(grossAmountMinor, pe.currency, baseCurrency, txFxMicros)

        const feeMinor = Math.max(0, Math.trunc(pe.feeMinor))
        const taxMinor = Math.max(0, Math.trunc(pe.taxMinor))
        const feeAndTaxNative = feeMinor + taxMinor
        const feeAndTaxBaseMinor =
          pe.currency === baseCurrency
            ? feeAndTaxNative
            : convertMinorCurrency(feeAndTaxNative, pe.currency, baseCurrency, txFxMicros)

        trades.push({
          eventId: ev.id,
          eventType: ev.eventType,
          eventDate: ev.eventDate,
          seqInDay: ev.seqInDay,
          assetId: pe.assetId,
          instrumentId: asset.instrumentId ?? null,
          symbol: asset.symbol,
          market: asset.market,
          currency: pe.currency,
          quantityScaled: absQty,
          unitPriceScaled,
          grossAmountMinor,
          grossAmountBaseMinor,
          feeMinor,
          taxMinor,
          feeAndTaxBaseMinor,
          hasJournal: linkedJournal !== null,
          emotionTag: linkedJournal?.emotionTag ?? null,
          strategyTag: linkedJournal?.strategyTag ?? null
        })

        const seriesKey = makeBehaviorSeriesKey(asset.market, asset.symbol)
        if (!tradedSeriesTargets.has(seriesKey)) {
          tradedSeriesTargets.set(seriesKey, { market: asset.market, symbol: asset.symbol })
        }
        if (asset.instrumentId) {
          tradedInstrumentIds.add(asset.instrumentId)
        }
      }
    }

    // Load cached OHLCV bars (preferred) and price_observations (fallback) strictly read-only
    const ohlcvBarsByKey = new Map<string, OhlcvBarRecord[]>()
    for (const [seriesKey, target] of tradedSeriesTargets.entries()) {
      const bars = this.readCachedBars(target.market, target.symbol, { toDate: asOfDate })
      if (bars.length > 0) {
        ohlcvBarsByKey.set(seriesKey, bars)
      }
    }

    const priceObservationsByInstrumentId = new Map<string, PriceObservationRecord[]>()
    for (const instrumentId of tradedInstrumentIds) {
      const obs = repos.portfolio.listPriceObservations({
        instrumentId,
        toDate: asOfDate,
        limit: 5000
      })
      if (obs.length > 0) {
        priceObservationsByInstrumentId.set(instrumentId, obs)
      }
    }

    return computeTradingBehaviorReviewPure(
      {
        asOfDate,
        computedAt: this.nowProvider().toISOString(),
        scope,
        baseCurrency,
        trades,
        priorTradeHistory,
        ohlcvBarsByKey,
        priceObservationsByInstrumentId
      },
      locale
    )
  }
}
