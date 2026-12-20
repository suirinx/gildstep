import { getAppLocale, type AppLocale } from '../../../shared/i18n/core'
import { getBuiltinBenchmarkDefinitions } from '../../../shared/engine/analytics'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import {
  BUILTIN_QUANT_ETF_UNIVERSE,
  getLocalizedBuiltinQuantEtfName
} from '../../../shared/engine/quantLabShared'
import {
  computeEtfDualMomentumRotationPure,
  runMultiFactorScreenerPure,
  type EtfRotationEntryInput,
  type QuantScreenerEntryInput,
  type QuantScreenerFundamentalsInput
} from '../../../shared/engine/quantLabScreener'
import {
  runCostAwareBacktestPure,
  type RunCostAwareBacktestInput
} from '../../../shared/engine/quantLabBacktest'
import type { CustomStrategyBacktestInput } from '../../../shared/engine/quantLabCustomBacktest'
import type {
  CustomStrategySimulationMode,
  PointInTimeFundamentalRecord
} from '../../../shared/engine/strategyRegistry'
import { areSameInstrument } from '../../../shared/engine/instrumentIdentity'
import type {
  ScreeningFunnelEntryInput,
  ScreeningUniversePrewarmTarget
} from '../../../shared/engine/screeningFunnel'
import type { RunCustomStrategyBacktestWorkerOptions } from './quantBacktestWorker'
import {
  isNonInvestmentAssetClass,
  SCREENING_FUNNEL_TIERS,
  type BatchOhlcvSyncInput,
  type BatchOhlcvSyncResult,
  type CurrencyCode,
  type CustomStrategyBacktestResult,
  type CustomStrategyDefinition,
  type EtfRotationRequest,
  type EtfRotationResult,
  type FundamentalsSnapshotRecord,
  type InstrumentType,
  type LookthroughResult,
  type Market,
  type OhlcvBarRecord,
  type PrewarmFunnelUniverseInput,
  type PrewarmFunnelUniverseResult,
  type QuantBacktestRequest,
  type QuantBacktestResult,
  type QuantScreenerRequest,
  type QuantScreenerResult,
  type RunCustomStrategyBacktestInput,
  type ScreeningFunnelRequest,
  type ScreeningFunnelResult,
  type ScreeningFunnelTier
} from '../../../shared/types/domain'
import { DbEngineError } from '../../db/engine'
import type { MarketCacheDb } from '../../db/marketCacheDb'
import type { DomainRepositories } from '../../db/repositories'
import type { FundamentalsMacroService } from '../fundamentals/fundamentalsMacroService'
import { canonicalizeSymbol } from '../quotes/adapters'
import type { OhlcvService } from '../quotes/ohlcvService'
import type { CustomStrategyStore } from './customStrategyStore'

export interface QuantServiceOptions {
  cacheDb: MarketCacheDb
  ohlcvService: Pick<OhlcvService, 'syncBatchOhlcv'> &
    Partial<Pick<OhlcvService, 'syncSymbolOhlcv'>>
  fundamentalsMacroService?: Pick<FundamentalsMacroService, 'getCachedFundamentals'> | null
  customStrategyStore?: Pick<CustomStrategyStore, 'getCustomStrategies'> | null
  getCustomStrategyStore?: () => Promise<Pick<CustomStrategyStore, 'getCustomStrategies'>>
  nowProvider?: () => Date
  /** Optional compiled worker script path override (primarily for integration / testing). */
  workerScriptPath?: string
}

export interface QuantServiceRunCustomStrategyBacktestInput extends RunCustomStrategyBacktestInput {
  pointInTimeFundamentals?: readonly PointInTimeFundamentalRecord[] | null
  simulationMode?: CustomStrategySimulationMode
}

export type QuantReposReadAccess = Pick<DomainRepositories, 'portfolio'>
export type QuantFunnelReposReadAccess = Pick<DomainRepositories, 'portfolio' | 'obligations'>

const PREWARM_MAX_CONCURRENCY = 3
const DEFAULT_PREWARM_MIN_CACHED_BARS = 20

const SYNCABLE_OHLCV_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'CN_A',
  'CN_ETF',
  'GOLD_CN',
  'HK',
  'US',
  'JP',
  'KR',
  'GOLD_INTL'
])

/**
 * Strictly read-only Zero-LLM Quant orchestration service backed by `MarketCacheDb`
 * and `OhlcvService`. Never mutates user ledger tables.
 */
export class QuantService {
  private readonly cacheDb: MarketCacheDb
  private readonly ohlcvService: QuantServiceOptions['ohlcvService']
  private readonly fundamentalsMacroService: QuantServiceOptions['fundamentalsMacroService']
  private readonly customStrategyStore: QuantServiceOptions['customStrategyStore']
  private readonly getCustomStrategyStore?: QuantServiceOptions['getCustomStrategyStore']
  private readonly nowProvider: () => Date
  private readonly workerScriptPath?: string

  constructor(options: QuantServiceOptions) {
    this.cacheDb = options.cacheDb
    this.ohlcvService = options.ohlcvService
    this.fundamentalsMacroService = options.fundamentalsMacroService ?? null
    this.customStrategyStore = options.customStrategyStore ?? null
    this.getCustomStrategyStore = options.getCustomStrategyStore
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.workerScriptPath = options.workerScriptPath
  }

  private loadCachedFundamentalsRecord(
    symbol: string,
    market: Market
  ): FundamentalsSnapshotRecord | null {
    if (!this.fundamentalsMacroService) return null
    try {
      return this.fundamentalsMacroService.getCachedFundamentals(symbol, market)
    } catch {
      return null
    }
  }

  private loadCachedFundamentalsForScreener(
    symbol: string,
    market: Market
  ): QuantScreenerFundamentalsInput | null {
    const snap = this.loadCachedFundamentalsRecord(symbol, market)
    if (!snap) return null
    const status = snap.dataQuality?.status
    const confidence: 'high' | 'medium' | 'low' = snap.offlineFallback
      ? 'low'
      : status === 'fresh' || status === 'intraday'
        ? 'high'
        : 'medium'
    return {
      peTtm: snap.peTtm,
      pb: snap.pbRatio,
      pbRatio: snap.pbRatio,
      roePct: snap.roePct,
      dividendYieldPct: snap.dividendYieldPct,
      marketCapMinor:
        typeof snap.totalMarketCap === 'number' && Number.isFinite(snap.totalMarketCap)
          ? Math.round(snap.totalMarketCap * 100)
          : null,
      confidence
    }
  }

  private loadCachedBars(market: Market, symbol: string): OhlcvBarRecord[] {
    const canonical = canonicalizeSymbol(symbol, market)
    const rawUpper = symbol.trim().toUpperCase()

    let bars = this.cacheDb.getBars({ market, symbol: canonical, adjMode: 'qfq' })
    if (bars.length === 0) {
      bars = this.cacheDb.getBars({ market, symbol: canonical })
    }
    if (bars.length === 0 && rawUpper !== canonical) {
      bars = this.cacheDb.getBars({ market, symbol: rawUpper, adjMode: 'qfq' })
      if (bars.length === 0) {
        bars = this.cacheDb.getBars({ market, symbol: rawUpper })
      }
    }
    return bars
  }

  private inferBenchmarkBars(targetMarket: Market | null, targetCanonical: string | null): OhlcvBarRecord[] | null {
    const candidates: Array<{ market: Market; symbol: string }> = []
    if (targetMarket === 'CN_A' || targetMarket === 'CN_ETF') {
      candidates.push({ market: 'CN_A', symbol: '000300' })
    } else if (targetMarket === 'US') {
      candidates.push({ market: 'US', symbol: '^GSPC' }, { market: 'US', symbol: 'SPY' })
    } else if (targetMarket === 'HK') {
      candidates.push({ market: 'HK', symbol: '^HSI' }, { market: 'HK', symbol: '02800' })
    } else if (targetMarket === 'JP') {
      candidates.push({ market: 'JP', symbol: '^N225' })
    } else if (targetMarket === 'KR') {
      candidates.push({ market: 'KR', symbol: '^KS11' })
    } else if (targetMarket === 'GOLD_CN') {
      candidates.push({ market: 'GOLD_CN', symbol: 'AU99.99' })
    } else if (targetMarket === 'GOLD_INTL') {
      candidates.push({ market: 'GOLD_INTL', symbol: 'XAU' })
    } else {
      candidates.push({ market: 'CN_A', symbol: '000300' }, { market: 'US', symbol: '^GSPC' })
    }

    for (const c of candidates) {
      const candCanonical = canonicalizeSymbol(c.symbol, c.market)
      if (targetMarket === c.market && targetCanonical === candCanonical) {
        continue
      }
      const bars = this.loadCachedBars(c.market, c.symbol)
      if (bars.length >= 2) return bars
    }
    return null
  }

  public screenUniverse(
    repos: QuantReposReadAccess,
    input: QuantScreenerRequest = {},
    locale: AppLocale = getAppLocale()
  ): QuantScreenerResult {
    const strategyId = input.strategyId ?? 'quality_value'
    const includeHoldings = input.includeHoldings ?? true
    const includeWatchlist = input.includeWatchlist ?? true
    const includeBuiltinEtfs = input.includeBuiltinEtfs ?? true

    const seen = new Set<string>()
    const entries: QuantScreenerEntryInput[] = []

    if (includeHoldings) {
      const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
      for (const pos of positions) {
        if (pos.asset.archived) continue
        if (pos.quantityScaled <= 0 && (pos.marketValueBaseMinor ?? 0) <= 0) continue
        const canonical = canonicalizeSymbol(pos.asset.symbol, pos.asset.market)
        const key = `${pos.asset.market}:${canonical}`
        if (seen.has(key)) continue
        seen.add(key)
        entries.push({
          symbol: pos.asset.symbol,
          market: pos.asset.market,
          name: pos.asset.name,
          sourceBucket: 'holding',
          assetClass: pos.asset.assetClass,
          bars: this.loadCachedBars(pos.asset.market, pos.asset.symbol),
          fundamentals: this.loadCachedFundamentalsForScreener(pos.asset.symbol, pos.asset.market)
        })
      }
    }

    if (includeWatchlist) {
      const watchlist = repos.portfolio.listWatchlist()
      for (const item of watchlist) {
        const canonical = canonicalizeSymbol(item.symbol, item.market)
        const key = `${item.market}:${canonical}`
        if (seen.has(key)) continue
        seen.add(key)
        entries.push({
          symbol: item.symbol,
          market: item.market,
          name: item.name,
          sourceBucket: 'watchlist',
          assetClass: item.assetClass,
          bars: this.loadCachedBars(item.market, item.symbol),
          fundamentals: this.loadCachedFundamentalsForScreener(item.symbol, item.market)
        })
      }
    }

    if (includeBuiltinEtfs) {
      for (const def of BUILTIN_QUANT_ETF_UNIVERSE) {
        const canonical = canonicalizeSymbol(def.symbol, def.market)
        const key = `${def.market}:${canonical}`
        if (seen.has(key)) continue
        seen.add(key)
        entries.push({
          symbol: def.symbol,
          market: def.market,
          name: getLocalizedBuiltinQuantEtfName(def, locale),
          sourceBucket: 'builtin_etf',
          assetClass: def.category === 'gold' ? 'gold' : def.category === 'bond' ? 'fixed_income' : 'etf',
          isDividendOrBondHint: def.isIncomeYield,
          bars: this.loadCachedBars(def.market, def.symbol),
          fundamentals: this.loadCachedFundamentalsForScreener(def.symbol, def.market)
        })
      }
    }

    return runMultiFactorScreenerPure({
      strategyId,
      entries,
      limit: input.limit,
      locale,
      nowIso: this.nowProvider().toISOString()
    })
  }

  public async runScreeningFunnel(
    repos: QuantFunnelReposReadAccess,
    input: ScreeningFunnelRequest = {},
    locale: AppLocale = getAppLocale()
  ): Promise<ScreeningFunnelResult> {
    const {
      BUILTIN_L4_SECTOR_UNIVERSE,
      getLocalizedL4SectorName,
      runControlledScreeningFunnelPure
    } = await import('../../../shared/engine/screeningFunnel')
    const now = this.nowProvider()
    const nowIso = now.toISOString()
    const todayIso = getTodayIsoInTimezone(now, 'Asia/Shanghai')

    const settings = repos.portfolio.getSettings()
    const reserveWindowDays = settings.obligationReserveWindowDays ?? 30

    let personalRealInvestableBaseMinor: number | null = null
    try {
      const cashMetrics = repos.obligations.getCashMetrics(todayIso, reserveWindowDays)
      personalRealInvestableBaseMinor =
        cashMetrics.personalRealInvestableBaseMinor === undefined
          ? cashMetrics.obligationFxComplete === false
            ? null
            : cashMetrics.familyRealInvestableBaseMinor
          : cashMetrics.personalRealInvestableBaseMinor
    } catch {
      personalRealInvestableBaseMinor = null
    }

    const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
    const activePositions = positions.filter(
      (pos) =>
        !pos.asset.archived &&
        pos.includeInInvestment &&
        !isNonInvestmentAssetClass(pos.asset.assetClass) &&
        (pos.quantityScaled > 0 || (pos.marketValueBaseMinor ?? 0) > 0)
    )

    const mvByKey = new Map<string, number>()
    const firstPosByKey = new Map<string, (typeof activePositions)[number]>()
    const heldKeys = new Set<string>()
    let totalHeldMv = 0

    for (const pos of activePositions) {
      const canonical = canonicalizeSymbol(pos.asset.symbol, pos.asset.market)
      if (!canonical) continue
      const key = `${pos.asset.market}:${canonical}`
      const mv =
        pos.marketValueBaseMinor ?? (pos.costBasisBaseMinor > 0 ? pos.costBasisBaseMinor : 0)
      heldKeys.add(key)
      heldKeys.add(canonical)
      if (!firstPosByKey.has(key)) {
        firstPosByKey.set(key, pos)
      }
      if (mv > 0) {
        mvByKey.set(key, (mvByKey.get(key) ?? 0) + mv)
        totalHeldMv += mv
      }
    }

    const directWeightBpsByKey = new Map<string, number>()
    if (totalHeldMv > 0) {
      for (const [key, mv] of mvByKey.entries()) {
        directWeightBpsByKey.set(key, Math.round((mv / totalHeldMv) * 10_000))
      }
    }

    const targetWeightsByKey = new Map<string, number>()
    try {
      const holdingTarget = repos.portfolio.getRebalanceTarget('ALL', 'holding')
      if (holdingTarget) {
        const parsedWeights = JSON.parse(holdingTarget.targetWeightsJson) as Record<string, unknown>
        for (const [k, v] of Object.entries(parsedWeights)) {
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
            targetWeightsByKey.set(k, v)
          }
        }
      }
    } catch {
      // Ignore malformed targetWeightsJson
    }

    let lookthrough: LookthroughResult | null = null
    try {
      if (typeof repos.portfolio.computeLookthrough === 'function') {
        lookthrough = repos.portfolio.computeLookthrough({
          scope: 'investment',
          groupScopeKey: 'ALL'
        })
      }
    } catch {
      lookthrough = null
    }

    const requestedTiers: readonly ScreeningFunnelTier[] =
      input.tiers && input.tiers.length > 0 ? input.tiers : SCREENING_FUNNEL_TIERS
    const requestedTierSet = new Set<ScreeningFunnelTier>(requestedTiers)
    const entries: ScreeningFunnelEntryInput[] = []

    if (requestedTierSet.has('L1_holdings')) {
      for (const [key, pos] of firstPosByKey.entries()) {
        const canonical = canonicalizeSymbol(pos.asset.symbol, pos.asset.market)
        const rawUpper = pos.asset.symbol.trim().toUpperCase()
        const targetWeightBps =
          targetWeightsByKey.get(pos.assetId) ??
          targetWeightsByKey.get(canonical) ??
          targetWeightsByKey.get(rawUpper) ??
          null
        entries.push({
          symbol: pos.asset.symbol,
          market: pos.asset.market,
          name: pos.asset.name,
          tier: 'L1_holdings',
          bars: this.loadCachedBars(pos.asset.market, pos.asset.symbol),
          fundamentals: this.loadCachedFundamentalsRecord(pos.asset.symbol, pos.asset.market),
          currentWeightBps: directWeightBpsByKey.get(key) ?? 0,
          targetWeightBps
        })
      }
    }

    if (requestedTierSet.has('L2_watchlist')) {
      const watchlist = repos.portfolio.listWatchlist()
      for (const item of watchlist) {
        entries.push({
          symbol: item.symbol,
          market: item.market,
          name: item.name,
          tier: 'L2_watchlist',
          bars: this.loadCachedBars(item.market, item.symbol),
          fundamentals: this.loadCachedFundamentalsRecord(item.symbol, item.market)
        })
      }
    }

    if (requestedTierSet.has('L3_core_etfs')) {
      for (const def of BUILTIN_QUANT_ETF_UNIVERSE) {
        entries.push({
          symbol: def.symbol,
          market: def.market,
          name: getLocalizedBuiltinQuantEtfName(def, locale),
          tier: 'L3_core_etfs',
          bars: this.loadCachedBars(def.market, def.symbol),
          fundamentals: this.loadCachedFundamentalsRecord(def.symbol, def.market)
        })
      }
    }

    if (requestedTierSet.has('L4_cn_us_sectors')) {
      for (const def of BUILTIN_L4_SECTOR_UNIVERSE) {
        entries.push({
          symbol: def.symbol,
          market: def.market,
          name: getLocalizedL4SectorName(def, locale),
          tier: 'L4_cn_us_sectors',
          sectorTag: def.sectorTag,
          usSector: def.usSector,
          bars: this.loadCachedBars(def.market, def.symbol),
          fundamentals: this.loadCachedFundamentalsRecord(def.symbol, def.market)
        })
      }
    }

    return runControlledScreeningFunnelPure({
      request: input,
      entries,
      personalOverlay: {
        directWeightBpsByKey,
        heldKeys
      },
      lookthrough,
      personalRealInvestableBaseMinor,
      reserveWindowDays,
      locale,
      nowIso
    })
  }

  public computeEtfRotation(
    repos: QuantReposReadAccess,
    input: EtfRotationRequest = {},
    locale: AppLocale = getAppLocale()
  ): EtfRotationResult {
    const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
    const heldValueByKey = new Map<string, number>()
    const heldFlagByKey = new Set<string>()

    for (const pos of positions) {
      if (pos.asset.archived) continue
      const mv = pos.marketValueBaseMinor ?? (pos.costBasisBaseMinor > 0 ? pos.costBasisBaseMinor : 0)
      if (pos.quantityScaled <= 0 && mv <= 0) continue
      const canonical = canonicalizeSymbol(pos.asset.symbol, pos.asset.market)
      const key = `${pos.asset.market}:${canonical}`
      heldFlagByKey.add(key)
      if (mv > 0) {
        heldValueByKey.set(key, (heldValueByKey.get(key) ?? 0) + mv)
      }
    }

    const rawCandidates: Array<{ symbol: string; market: Market; name: string }> =
      input.universeSymbols && input.universeSymbols.length > 0
        ? input.universeSymbols.map((item) => ({
            symbol: item.symbol,
            market: item.market,
            name: item.name?.trim() || item.symbol
          }))
        : BUILTIN_QUANT_ETF_UNIVERSE.map((def) => ({
            symbol: def.symbol,
            market: def.market,
            name: getLocalizedBuiltinQuantEtfName(def, locale)
          }))

    const seen = new Set<string>()
    const deduped: Array<{ key: string; symbol: string; market: Market; name: string }> = []
    for (const item of rawCandidates) {
      const canonical = canonicalizeSymbol(item.symbol, item.market)
      if (canonical.length === 0) continue
      const key = `${item.market}:${canonical}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push({ key, symbol: item.symbol, market: item.market, name: item.name })
    }

    let universeHeldTotal = 0
    for (const item of deduped) {
      universeHeldTotal += heldValueByKey.get(item.key) ?? 0
    }

    // Allocate current weights across held candidates cleanly using largest remainder (sum = 10000 bps)
    const weightByKey = new Map<string, number>()
    if (universeHeldTotal > 0) {
      const exactItems = deduped
        .filter((d) => (heldValueByKey.get(d.key) ?? 0) > 0)
        .map((d) => {
          const raw = ((heldValueByKey.get(d.key) ?? 0) / universeHeldTotal) * 10_000
          const floor = Math.floor(raw)
          return { key: d.key, floor, frac: raw - floor }
        })
      let remainder = 10_000 - exactItems.reduce((acc, item) => acc + item.floor, 0)
      exactItems.sort((a, b) => b.frac - a.frac || a.key.localeCompare(b.key))
      for (const item of exactItems) {
        const extra = remainder > 0 ? 1 : 0
        if (remainder > 0) remainder -= 1
        weightByKey.set(item.key, item.floor + extra)
      }
    }

    const entries: EtfRotationEntryInput[] = deduped.map((item) => ({
      symbol: item.symbol,
      market: item.market,
      name: item.name,
      isHeld: heldFlagByKey.has(item.key),
      currentWeightBps: weightByKey.get(item.key) ?? 0,
      bars: this.loadCachedBars(item.market, item.symbol)
    }))

    return computeEtfDualMomentumRotationPure({
      config: input,
      entries,
      locale,
      nowIso: this.nowProvider().toISOString()
    })
  }

  private prepareBacktestInput(
    repos: QuantReposReadAccess,
    input: QuantBacktestRequest,
    locale: AppLocale = getAppLocale()
  ): RunCostAwareBacktestInput {
    const seriesByKey = new Map<string, OhlcvBarRecord[]>()
    let resolvedRequest: QuantBacktestRequest = { ...input }
    let primaryMarket: Market | null = input.market ?? null
    let primaryCanonical: string | null =
      input.symbol && input.market ? canonicalizeSymbol(input.symbol, input.market) : null

    if (input.strategyId === 'etf_dual_momentum') {
      const universeList: Array<{ symbol: string; market: Market; name?: string }> =
        input.universe && input.universe.length > 0
          ? input.universe
          : BUILTIN_QUANT_ETF_UNIVERSE.map((d) => ({
              symbol: d.symbol,
              market: d.market,
              name: getLocalizedBuiltinQuantEtfName(d, locale)
            }))

      for (const item of universeList) {
        const canonical = canonicalizeSymbol(item.symbol, item.market)
        const key = `${item.market}:${canonical}`
        if (seriesByKey.has(key)) continue
        const bars = this.loadCachedBars(item.market, item.symbol)
        if (bars.length > 0) {
          seriesByKey.set(key, bars)
          if (!primaryMarket) {
            primaryMarket = item.market
            primaryCanonical = canonical
          }
        }
      }

      // If no built-in ETFs had cached bars and caller didn't restrict universe, fall back to cached holdings
      if (seriesByKey.size === 0 && (!input.universe || input.universe.length === 0)) {
        const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
        for (const pos of positions) {
          if (pos.asset.archived) continue
          const canonical = canonicalizeSymbol(pos.asset.symbol, pos.asset.market)
          const key = `${pos.asset.market}:${canonical}`
          if (seriesByKey.has(key)) continue
          const bars = this.loadCachedBars(pos.asset.market, pos.asset.symbol)
          if (bars.length > 0) {
            seriesByKey.set(key, bars)
            if (!primaryMarket) {
              primaryMarket = pos.asset.market
              primaryCanonical = canonical
            }
          }
        }
      }
    } else {
      // Single-symbol strategies (`ma_trend_filter` | `dca_periodic`)
      let targetMarket: Market | null = input.market ?? null
      let targetSymbol: string | null = input.symbol?.trim() || null

      if (targetSymbol && !targetMarket) {
        const upperSym = targetSymbol.toUpperCase()
        const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
        const matchedPos = positions.find(
          (p) =>
            !p.asset.archived &&
            (p.asset.symbol.trim().toUpperCase() === upperSym ||
              canonicalizeSymbol(p.asset.symbol, p.asset.market) === canonicalizeSymbol(upperSym, p.asset.market))
        )
        if (matchedPos) {
          targetMarket = matchedPos.asset.market
        } else {
          const matchedWatch = repos.portfolio
            .listWatchlist()
            .find((w) => w.symbol.trim().toUpperCase() === upperSym)
          if (matchedWatch) {
            targetMarket = matchedWatch.market
          } else {
            const matchedBuiltin = BUILTIN_QUANT_ETF_UNIVERSE.find(
              (d) =>
                d.symbol.toUpperCase() === upperSym ||
                canonicalizeSymbol(d.symbol, d.market) === canonicalizeSymbol(upperSym, d.market)
            )
            if (matchedBuiltin) {
              targetMarket = matchedBuiltin.market
            } else {
              const cachedMeta = this.cacheDb
                .getStatus()
                .symbols.find((s) => s.symbol.toUpperCase() === upperSym)
              if (cachedMeta) {
                targetMarket = cachedMeta.market
              }
            }
          }
        }
      }

      if (!targetSymbol || !targetMarket) {
        // Default to first held asset with cached bars, else first built-in ETF with cached bars
        const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
        for (const pos of positions) {
          if (pos.asset.archived) continue
          const bars = this.loadCachedBars(pos.asset.market, pos.asset.symbol)
          if (bars.length > 0) {
            targetMarket = pos.asset.market
            targetSymbol = pos.asset.symbol
            break
          }
        }
      }

      if (!targetSymbol || !targetMarket) {
        for (const def of BUILTIN_QUANT_ETF_UNIVERSE) {
          const bars = this.loadCachedBars(def.market, def.symbol)
          if (bars.length > 0) {
            targetMarket = def.market
            targetSymbol = def.symbol
            break
          }
        }
      }

      if (targetSymbol && targetMarket) {
        const canonical = canonicalizeSymbol(targetSymbol, targetMarket)
        const bars = this.loadCachedBars(targetMarket, targetSymbol)
        if (bars.length > 0) {
          seriesByKey.set(`${targetMarket}:${canonical}`, bars)
        }
        primaryMarket = targetMarket
        primaryCanonical = canonical
        resolvedRequest = {
          ...input,
          symbol: canonical,
          market: targetMarket
        }
      }
    }

    let benchmarkBars: OhlcvBarRecord[] | null = null
    if (input.benchmarkSymbol && input.benchmarkMarket) {
      const loaded = this.loadCachedBars(input.benchmarkMarket, input.benchmarkSymbol)
      if (loaded.length >= 2) {
        benchmarkBars = loaded
      }
    } else {
      benchmarkBars = this.inferBenchmarkBars(primaryMarket, primaryCanonical)
    }

    return {
      request: resolvedRequest,
      seriesByKey,
      benchmarkBars,
      locale,
      nowIso: this.nowProvider().toISOString()
    }
  }

  public runBacktest(
    repos: QuantReposReadAccess,
    input: QuantBacktestRequest,
    locale: AppLocale = getAppLocale()
  ): QuantBacktestResult {
    return runCostAwareBacktestPure(this.prepareBacktestInput(repos, input, locale))
  }

  public async runBacktestAsync(
    repos: QuantReposReadAccess,
    input: QuantBacktestRequest,
    locale: AppLocale = getAppLocale()
  ): Promise<QuantBacktestResult> {
    const { runCostAwareBacktestWithWorker } = await import('./quantBacktestWorker')
    return runCostAwareBacktestWithWorker(this.prepareBacktestInput(repos, input, locale))
  }

  private async prepareCustomStrategyBacktestInput(
    repos: QuantReposReadAccess,
    input: QuantServiceRunCustomStrategyBacktestInput,
    locale: AppLocale = getAppLocale(),
    customStrategiesOverride?: readonly CustomStrategyDefinition[]
  ): Promise<CustomStrategyBacktestInput> {
    const customStrategies =
      customStrategiesOverride ??
      this.customStrategyStore?.getCustomStrategies() ??
      (this.getCustomStrategyStore ? (await this.getCustomStrategyStore()).getCustomStrategies() : [])
    const { resolveBacktestableDeclarativeStrategy } = await import(
      '../../../shared/engine/strategyRegistry'
    )
    const strategy = resolveBacktestableDeclarativeStrategy(input.strategyId, customStrategies)
    if (!strategy) {
      throw new DbEngineError(
        'NOT_FOUND',
        `Unknown declarative strategy "${input.strategyId}" (not found in built-in 10 or custom strategies)`
      )
    }

    const canonical = canonicalizeSymbol(input.symbol, input.market) || input.symbol.trim()
    const bars = this.loadCachedBars(input.market, input.symbol)
    const benchmarkBars =
      input.benchmarkSymbol && input.benchmarkMarket
        ? this.loadCachedBars(input.benchmarkMarket, input.benchmarkSymbol)
        : this.inferBenchmarkBars(input.market, canonical)

    const simulationMode: CustomStrategySimulationMode =
      input.simulationMode === 'static_fundamental_scenario'
        ? 'static_fundamental_scenario'
        : 'historical_strict'

    // P0-03 Temporal Integrity:
    // Under default 'historical_strict', NEVER inject current cached fundamentals or current
    // live portfolio weights/targets into historical bars. Only load static snapshot context
    // when the caller explicitly opts into 'static_fundamental_scenario'.
    let fundamentals: FundamentalsSnapshotRecord | null = null
    let currentWeightBps: number | null = null
    let targetWeightBps: number | null = null

    if (simulationMode === 'static_fundamental_scenario') {
      fundamentals = this.loadCachedFundamentalsRecord(input.symbol, input.market)
      try {
        const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
        let totalPositiveMv = 0
        let matchedMv = 0
        let matchedAssetId: string | null = null
        for (const pos of positions) {
          if (pos.asset.archived) continue
          const mv = pos.marketValueBaseMinor ?? 0
          if (mv > 0) totalPositiveMv += mv
          if (
            areSameInstrument(
              { symbol: pos.asset.symbol, market: pos.asset.market },
              { symbol: input.symbol, market: input.market }
            )
          ) {
            if (mv > 0) matchedMv += mv
            if (!matchedAssetId) matchedAssetId = pos.assetId
          }
        }
        if (totalPositiveMv > 0 && matchedAssetId !== null) {
          currentWeightBps = Math.round((matchedMv / totalPositiveMv) * 10_000)
        }
        const holdingTarget = repos.portfolio.getRebalanceTarget('ALL', 'holding')
        if (holdingTarget) {
          const weights = JSON.parse(holdingTarget.targetWeightsJson) as Record<string, unknown>
          const readBps = (key: string): number | null => {
            const val = weights[key]
            return typeof val === 'number' && Number.isFinite(val) ? val : null
          }
          const rawSym = input.symbol.trim().toUpperCase()
          targetWeightBps =
            (matchedAssetId ? readBps(matchedAssetId) : null) ??
            readBps(canonical) ??
            readBps(rawSym)
        }
        if (targetWeightBps !== null && currentWeightBps === null && totalPositiveMv > 0) {
          currentWeightBps = 0
        }
      } catch {
        // Keep portfolio weights null when unavailable; never block backtest execution
      }
    }

    return {
      strategy,
      symbol: canonical,
      market: input.market,
      bars,
      benchmarkBars,
      fundamentals,
      pointInTimeFundamentals: input.pointInTimeFundamentals ?? null,
      simulationMode,
      currentWeightBps,
      targetWeightBps,
      initialCapitalMinor: input.initialCapitalMinor,
      commissionBps: input.commissionBps,
      slippageBps: input.slippageBps,
      stopLossPct: input.stopLossPct,
      takeProfitPct: input.takeProfitPct,
      positionSizePct: input.positionSizePct,
      executionMode: input.executionMode,
      locale,
      nowIso: this.nowProvider().toISOString()
    }
  }

  /**
   * Resolves any built-in (10) or user-imported custom declarative strategy via
   * `resolveBacktestableDeclarativeStrategy`, loads cached OHLCV bars for `(market, symbol)`,
   * and executes strictly causal historical + 70/30 + rolling walk-forward backtesting.
   * Automatically offloads to `quant-backtest-worker.js` when `bars.length > 400`.
   */
  public async runCustomStrategyBacktestAsync(
    repos: QuantReposReadAccess,
    input: QuantServiceRunCustomStrategyBacktestInput,
    locale: AppLocale = getAppLocale(),
    customStrategiesOverride?: readonly CustomStrategyDefinition[],
    workerOptions?: RunCustomStrategyBacktestWorkerOptions
  ): Promise<CustomStrategyBacktestResult> {
    const prepared = await this.prepareCustomStrategyBacktestInput(
      repos,
      input,
      locale,
      customStrategiesOverride
    )
    const mergedOptions: RunCustomStrategyBacktestWorkerOptions = {
      ...(this.workerScriptPath ? { workerScriptPath: this.workerScriptPath } : {}),
      ...workerOptions
    }
    const { runCustomStrategyBacktestWithWorker } = await import('./quantBacktestWorker')
    return runCustomStrategyBacktestWithWorker(prepared, mergedOptions)
  }

  /**
   * Primary entrypoint used by IPC and services. Offloads to `quant-backtest-worker.js`
   * when `bars.length > 400` and executes inline otherwise, recording `workerExecution.executionMode`.
   */
  public async runCustomStrategyBacktest(
    repos: QuantReposReadAccess,
    input: QuantServiceRunCustomStrategyBacktestInput,
    locale: AppLocale = getAppLocale(),
    customStrategiesOverride?: readonly CustomStrategyDefinition[],
    workerOptions?: RunCustomStrategyBacktestWorkerOptions
  ): Promise<CustomStrategyBacktestResult> {
    return this.runCustomStrategyBacktestAsync(
      repos,
      input,
      locale,
      customStrategiesOverride,
      workerOptions
    )
  }

  public async syncBatchOhlcv(
    repos: QuantReposReadAccess,
    input: BatchOhlcvSyncInput = {}
  ): Promise<BatchOhlcvSyncResult> {
    const includeHoldings = input.includeHoldings ?? true
    const includeWatchlist = input.includeWatchlist ?? true
    const includeBuiltinBenchmarks = input.includeBuiltinBenchmarks ?? true
    const rangeDays = input.rangeDays ?? 365
    const adjMode = input.adjMode ?? 'qfq'
    const maxSymbols = input.maxSymbols ?? 40

    const seenTargets = new Set<string>()
    const targets: Array<{
      symbol: string
      market: Market
      currency?: CurrencyCode
      isIndex?: boolean
      instrumentType?: InstrumentType
    }> = []

    const pushTarget = (target: {
      symbol: string
      market: Market
      currency?: CurrencyCode
      isIndex?: boolean
    }): void => {
      if (!SYNCABLE_OHLCV_MARKETS.has(target.market)) return
      const canonical = canonicalizeSymbol(target.symbol, target.market)
      if (canonical.length === 0) return
      // P1-14: Include `index` vs `stock` in dedupe key so CN_A index `000922` is never skipped when stock `000922` is held
      const dedupeKey = `${target.market}:${target.isIndex ? 'index' : 'stock'}:${canonical}`
      if (seenTargets.has(dedupeKey)) return
      seenTargets.add(dedupeKey)
      targets.push({
        symbol: target.symbol,
        market: target.market,
        currency: target.currency,
        isIndex: target.isIndex,
        instrumentType: target.isIndex ? 'index' : undefined
      })
    }

    if (includeHoldings) {
      const positions = repos.portfolio.listPositions({ scope: 'net_worth', groupScopeKey: 'ALL' })
      for (const pos of positions) {
        if (pos.asset.archived) continue
        if (pos.quantityScaled <= 0 && (pos.marketValueBaseMinor ?? 0) <= 0) continue
        pushTarget({
          symbol: pos.asset.symbol,
          market: pos.asset.market,
          currency: pos.asset.currency,
          isIndex: false
        })
      }
    }

    if (includeWatchlist) {
      const watchlist = repos.portfolio.listWatchlist()
      for (const item of watchlist) {
        pushTarget({
          symbol: item.symbol,
          market: item.market,
          currency: item.currency,
          isIndex: false
        })
      }
    }

    if (includeBuiltinBenchmarks) {
      const builtins = getBuiltinBenchmarkDefinitions()
      for (const def of builtins) {
        if (!def.market || !def.symbol) continue
        if (def.kind === 'cpi_monthly' || def.kind === 'custom_blend') continue
        pushTarget({
          symbol: def.symbol,
          market: def.market,
          currency: def.currency,
          isIndex: def.kind === 'index_price' || def.kind === 'index_total_return'
        })
      }
    }

    return this.ohlcvService.syncBatchOhlcv(targets, {
      rangeDays,
      adjMode,
      maxSymbols
    })
  }

  /**
   * One-click incremental OHLCV prewarm across the controlled screening funnel universe
   * (holdings, watchlist, L3 Core ETFs, and 84-instrument L4 sector leaders) with bounded
   * concurrency (max 3). Skips symbols already having sufficient confirmed bars in `market-cache.db`.
   */
  public async prewarmFunnelUniverse(
    repos: QuantReposReadAccess,
    input: PrewarmFunnelUniverseInput = {},
    locale: AppLocale = getAppLocale()
  ): Promise<PrewarmFunnelUniverseResult> {
    const startedAtMs = Date.now()
    const tierSet =
      input.tiers && input.tiers.length > 0 ? new Set<ScreeningFunnelTier>(input.tiers) : null
    const includeHoldings =
      input.includeHoldings ?? (tierSet ? tierSet.has('L1_holdings') : true)
    const includeWatchlist =
      input.includeWatchlist ?? (tierSet ? tierSet.has('L2_watchlist') : true)
    const rangeDays = Math.max(30, Math.min(3650, Math.trunc(input.rangeDays ?? 365)))
    const adjMode = input.adjMode ?? 'qfq'
    const minCachedBars = Math.max(
      1,
      Math.min(500, Math.trunc(input.minCachedBars ?? DEFAULT_PREWARM_MIN_CACHED_BARS))
    )
    const forceRefresh = input.forceRefresh === true

    const extraTargets: Array<{
      market: Market
      symbol: string
      name: string
      currency?: CurrencyCode
      tier?: ScreeningFunnelTier
    }> = []

    if (includeHoldings) {
      const positions = repos.portfolio.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
      for (const pos of positions) {
        if (pos.asset.archived) continue
        if (pos.quantityScaled <= 0 && (pos.marketValueBaseMinor ?? 0) <= 0) continue
        extraTargets.push({
          market: pos.asset.market,
          symbol: pos.asset.symbol,
          name: pos.asset.name,
          currency: pos.asset.currency,
          tier: 'L1_holdings'
        })
      }
    }

    if (includeWatchlist) {
      const watchlist = repos.portfolio.listWatchlist()
      for (const item of watchlist) {
        extraTargets.push({
          market: item.market,
          symbol: item.symbol,
          name: item.name,
          currency: item.currency,
          tier: 'L2_watchlist'
        })
      }
    }

    const { getScreeningUniversePrewarmTargets } = await import(
      '../../../shared/engine/screeningFunnel'
    )
    const targets = getScreeningUniversePrewarmTargets({
      tiers: input.tiers,
      markets: input.markets,
      usSector: input.usSector,
      includeBuiltinEtfs: input.includeBuiltinEtfs,
      includeL4Universe: input.includeL4Universe,
      extraTargets,
      locale,
      limit: input.limit
    })

    const totalTargets = targets.length
    let alreadyCachedCount = 0
    let syncedCount = 0
    let failedCount = 0
    let skippedCount = 0
    let offlineAborted = false

    const toSync: ScreeningUniversePrewarmTarget[] = []

    for (const target of targets) {
      if (!SYNCABLE_OHLCV_MARKETS.has(target.market)) {
        skippedCount += 1
        continue
      }
      if (!forceRefresh) {
        const cachedBars = this.loadCachedBars(target.market, target.symbol)
        const confirmedCount = cachedBars.reduce(
          (acc, bar) => acc + (bar.barStatus !== 'provisional' && bar.closeScaled > 0 ? 1 : 0),
          0
        )
        if (confirmedCount >= minCachedBars) {
          alreadyCachedCount += 1
          continue
        }
      }
      toSync.push(target)
    }

    const syncSymbolFn = this.ohlcvService.syncSymbolOhlcv
      ? this.ohlcvService.syncSymbolOhlcv.bind(this.ohlcvService)
      : null

    if (toSync.length > 0 && !syncSymbolFn) {
      skippedCount += toSync.length
      return {
        totalTargets,
        alreadyCachedCount,
        syncedCount,
        failedCount,
        skippedCount,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        offlineAborted: false
      }
    }

    let nextIndex = 0
    const workerCount = Math.min(PREWARM_MAX_CONCURRENCY, toSync.length)

    const worker = async (): Promise<void> => {
      while (true) {
        if (offlineAborted) return
        const idx = nextIndex
        if (idx >= toSync.length) return
        nextIndex += 1
        const target = toSync[idx]

        try {
          const res = await syncSymbolFn!({
            symbol: target.symbol,
            market: target.market,
            currency: target.currency,
            rangeDays,
            adjMode
          })
          if (res.offlineMode) {
            failedCount += 1
            offlineAborted = true
            return
          }
          if (res.insertedOrUpdatedBars > 0 || res.totalBars > 0) {
            syncedCount += 1
          } else {
            failedCount += 1
          }
        } catch (err) {
          failedCount += 1
          const code =
            err && typeof err === 'object' && 'code' in err
              ? String((err as { code?: unknown }).code ?? '')
              : ''
          if (code === 'PROXY_UNREACHABLE') {
            offlineAborted = true
            return
          }
        }
      }
    }

    if (workerCount > 0) {
      await Promise.all(Array.from({ length: workerCount }, () => worker()))
    }

    if (offlineAborted && nextIndex < toSync.length) {
      skippedCount += toSync.length - nextIndex
    }

    return {
      totalTargets,
      alreadyCachedCount,
      syncedCount,
      failedCount,
      skippedCount,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      offlineAborted
    }
  }
}
