import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { tShared, type AppLocale } from '../../shared/i18n/core'
import type { RuleQuoteInput } from '../../shared/engine/autoExecution'
import {
  areSameInstrument,
  normalizeInstrumentIdentity
} from '../../shared/engine/instrumentIdentity'
import { getLatestClosedTradeDate } from '../../shared/engine/marketCalendar'
import { PRICE_SCALE, fromMinorUnits, fromScaledPrice, fromScaledQty } from '../../shared/engine/money'
import { resolveInstrumentQueryPure } from '../../shared/engine/nameToCodeResolver'
import { buildCrossAssetContextPure } from '../../shared/engine/crossAssetContext'
import {
  IPC_CHANNELS,
  type FetchBrokerSyncPreviewInput,
  type GetCrossAssetContextResult,
  type PickBrokerDropFolderResult
} from '../../shared/types/ipc'
import type {
  AgentPrivacyMode,
  CapitalFlowStatus,
  InstrumentDataQualityCard,
  InstrumentStrategiesAndPatternsResult,
  Market,
  MarketDataQualityStatus,
  MarketNewsflashItem,
  MarketRegimeSnapshot,
  OcrWatchlistBatchImportResult,
  ProfileId,
  StrategyCalibrationAndReassessmentResult
} from '../../shared/types/domain'
import {
  askSymbolFollowUpSchema,
  bindProviderCliSchema,
  buildSchwabAuthUrlSchema,
  cancelExecutionOrderSchema,
  commitBrokerSyncPreviewSchema,
  confirmExecutionOrderSchema,
  deleteByIdSchema,
  deleteCustomStrategySchema,
  deleteResearchSessionSchema,
  etfRotationSchema,
  evaluateAutoRulesSchema,
  evaluateInstrumentStrategiesSchema,
  exportCustomStrategiesSchema,
  fetchBrokerSyncPreviewSchema,
  getAnnualAttributionSchema,
  getCapitalFlowSchema,
  getChipDistributionSchema,
  getCrossAssetContextSchema,
  getFundamentalsSchema,
  getGlobalMarketTrendsSchema,
  getInstrumentDossierSchema,
  getMacroRiskSchema,
  getMarketBreadthSectorsSchema,
  getMarketDataQualitySchema,
  getOhlcvIndicatorsSchema,
  getResearchSessionSchema,
  getSymbolCatalystsSchema,
  getTradingBehaviorReviewSchema,
  importCustomStrategiesSchema,
  importOcrWatchlistTextSchema,
  listResearchMemorySchema,
  listResearchSessionsSchema,
  placeExecutionOrderSchema,
  prewarmFunnelUniverseSchema,
  refreshShortTermSentimentSchema,
  resetPaperAccountSchema,
  resolveInstrumentQuerySchema,
  runAgentTrajectoryEvalSchema,
  runCustomStrategyBacktestSchema,
  runQuantBacktestSchema,
  runScreeningFunnelSchema,
  runSystemDoctorSchema,
  screenQuantUniverseSchema,
  setFirstradeWatcherSchema,
  simulatePreTradeSchema,
  startSchwabListenerSchema,
  syncBatchOhlcvSchema,
  syncSymbolOhlcvSchema,
  toggleExecutionKillSwitchSchema,
  updateBrokerSyncConfigSchema,
  updateExecutionConfigSchema,
  upsertAutoOrderRuleSchema
} from '../../shared/schemas/ipc'
import { DbEngineError, type SqliteEngine } from '../db/engine'
import type { DomainRepositories } from '../db/repositories'
import { GuardIpcError, type GuardedIpcContext, type SecurityGuard } from '../security/guard'
import type { LocalAgentService } from '../services/agent/localAgentService'
import type { DecisionWorkbenchService } from '../services/decision/decisionWorkbenchService'
import type { DiagnosticsService } from '../services/diagnostics/diagnosticsService'
import type { AutoExecutionService } from '../services/execution/autoExecutionService'
import {
  FUNDAMENTALS_MACRO_TTL_MS,
  type FundamentalsMacroService,
  type MacroRiskIndicatorsWithCrossAssetSnapshot
} from '../services/fundamentals/fundamentalsMacroService'
import {
  MARKET_BREADTH_TTL_MS,
  type MarketBreadthService
} from '../services/market/marketBreadthService'
import type {
  SymbolCatalystService
} from '../services/intel/symbolCatalystService'
import type { RealtimeTranslationService } from '../services/intel/realtimeTranslationService'
import type { CustomStrategyStore } from '../services/quant/customStrategyStore'
import type { QuantService } from '../services/quant/quantService'
import { canonicalizeSymbol } from '../services/quotes/adapters'
import type { OhlcvService } from '../services/quotes/ohlcvService'
import type { ShortTermDataService } from '../services/shortTerm/shortTermDataService'
import type { BrokerSyncService } from '../services/broker/brokerSyncService'
import type { DesktopDialogsLike, RendererEventBroadcaster } from './registerIpc'

const MAX_BROKER_IMPORT_BYTES = 10 * 1024 * 1024
const EXCHANGE_CATALYST_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'US',
  'CN_A',
  'CN_ETF',
  'HK'
])
function isExchangeCatalystMarket(market: Market): boolean {
  return EXCHANGE_CATALYST_MARKETS.has(market)
}

export interface ResearchIpcRegisterFn {
  <T>(
    channel: string,
    opts: {
      allowWhileLocked?: boolean
      mutatesDb?: boolean
      allowWhenDbUnhealthy?: boolean
      sensitive?: boolean
      allowLedgerGenerationChange?: boolean
      isLifecycleOp?: boolean
      allowStaleContext?: boolean
    },
    handler: (payload: unknown, ctx: GuardedIpcContext) => Promise<T> | T
  ): void
}

export interface RegisterResearchAndExecutionIpcDeps {
  register: ResearchIpcRegisterFn
  guard: SecurityGuard
  getRepositories: () => DomainRepositories | null
  requireRepos: () => DomainRepositories
  requireHealthyEngine: () => SqliteEngine
  getProfile: () => ProfileId
  getLedgerMutationRevision: () => number
  onInvalidatePreviews?: (cb: () => void) => void
  nowProvider?: () => Date
  locale: () => AppLocale
  dialogText: (key: string) => string
  assertProxyHealthyForOutbound: (contextLabel: string) => void
  markLedgerMutated: () => void
  diagnosticsService: DiagnosticsService
  ohlcvService: OhlcvService
  decisionWorkbenchService: DecisionWorkbenchService
  quantService: QuantService
  shortTermDataService: ShortTermDataService
  getAutoExecutionService: () => AutoExecutionService
  fundamentalsMacroService: FundamentalsMacroService
  marketBreadthService: MarketBreadthService
  symbolCatalystService?: SymbolCatalystService
  getSymbolCatalystService?: () => Promise<SymbolCatalystService>
  realtimeTranslationService?: RealtimeTranslationService
  isTranslationNetworkAllowed?: () => boolean
  customStrategyStore?: CustomStrategyStore
  getCustomStrategyStore?: () => Promise<CustomStrategyStore>
  brokerSyncService?: BrokerSyncService
  getBrokerSyncService?: () => Promise<BrokerSyncService>
  isDemoSandboxActive?: () => boolean
  broadcaster?: Pick<
    RendererEventBroadcaster,
    'sendBrokerDropFolderEvent' | 'sendSchwabCallbackEvent'
  >
  dialogs: DesktopDialogsLike
  localAgentService: LocalAgentService
  onBrokerSyncConfigUpdated?: (provider: string) => void
  onSafeLog?: (event: string, code?: string) => void
}

const OCR_WATCHLIST_PREVIEW_TTL_MS = 10 * 60_000 // 10 minutes
const MAX_OCR_WATCHLIST_PREVIEW_TOKENS = 32
const CAPITAL_FLOW_SUPPORTED_MARKETS: ReadonlySet<Market> = new Set<Market>([
  'CN_A',
  'CN_ETF',
  'HK'
])

function diffCalendarDaysIso(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

function extractExcludedProvisionalBarCount(
  provisionalBarExcluded: boolean | undefined,
  warnings: readonly string[] | undefined
): number {
  if (!provisionalBarExcluded) return 0
  for (const w of warnings ?? []) {
    const match = /Excluded\s+(\d+)\s+intraday provisional bar/i.exec(w)
    if (match) {
      const parsed = Number(match[1])
      if (Number.isInteger(parsed) && parsed > 0) return parsed
    }
  }
  return 1
}

interface BoundOcrWatchlistPreviewToken {
  token: string
  rawTextHash: string
  profile: ProfileId
  sessionEpoch: number
  ledgerGeneration: number
  ledgerMutationRevision: number
  expiresAtMs: number
}

class OcrWatchlistBatchRollbackSignal extends Error {
  constructor() {
    super('OCR watchlist batch rolled back due to unexpected item failure')
    this.name = 'OcrWatchlistBatchRollbackSignal'
  }
}

function buildLockedSymbolFollowUpPrompt(args: {
  symbol: string
  market: string
  question: string
  privacyRatioOnly: boolean
  locale: AppLocale
  repos: DomainRepositories
  ohlcvService: OhlcvService
  shortTermDataService: ShortTermDataService
  fundamentalsMacroService: FundamentalsMacroService
  assetId?: string | null
  historyDigest?: string | null
}): string {
  const { symbol, market, question, privacyRatioOnly, locale } = args
  // P1-24: Validate assetId strictly matches requested (symbol, market); ignore mismatched assetId
  let validatedAssetId: string | undefined
  if (args.assetId) {
    const byId = args.repos.portfolio.getAssetById(args.assetId)
    if (
      byId &&
      byId.market === market &&
      canonicalizeSymbol(byId.symbol, byId.market) === canonicalizeSymbol(symbol, market as Market)
    ) {
      validatedAssetId = byId.id
    }
  }
  const dossier = args.repos.dossier.getInstrumentDossier(
    {
      symbol,
      market: market as Parameters<typeof args.repos.dossier.getInstrumentDossier>[0]['market'],
      assetId: validatedAssetId
    },
    locale
  )
  const indicators = (() => {
    try {
      return args.ohlcvService.getOhlcvWithIndicators({
        symbol,
        market: market as Parameters<typeof args.ohlcvService.getOhlcvWithIndicators>[0]['market']
      })
    } catch {
      return null
    }
  })()
  const chip = (() => {
    try {
      return args.shortTermDataService.getChipDistribution({
        symbol,
        market: market as Parameters<typeof args.shortTermDataService.getChipDistribution>[0]['market']
      })
    } catch {
      return null
    }
  })()
  const fundamentals = args.fundamentalsMacroService.getCachedFundamentals(
    symbol,
    market as Parameters<typeof args.fundamentalsMacroService.getCachedFundamentals>[1]
  )

  const lines: string[] = [
    `[Gildstep Locked-Symbol Follow-Up Q&A]`,
    `STRICT SCOPE LOCK: Answer ONLY for symbol ${symbol} (${market}). Do NOT reference or speculate about other instruments, hidden accounts, or unprovided balances.`,
    `Privacy Mode: ${privacyRatioOnly ? 'ratio_only (monetary amounts, share counts, and account identifiers redacted)' : 'with_amounts'}`,
    privacyRatioOnly
      ? `Security: ${symbol} (${market})`
      : `Security: ${dossier.name || symbol} (${symbol} / ${market})`
  ]

  const baseCurrency = args.repos.portfolio.getSettings().baseCurrency
  if (dossier.positionSummary) {
    const pos = dossier.positionSummary
    const priceStr =
      pos.marketPriceScaled !== null ? fromScaledPrice(pos.marketPriceScaled) : 'N/A'
    const retStr =
      pos.returnRatio !== null ? `${(pos.returnRatio * 100).toFixed(2)}%` : 'N/A'
    if (privacyRatioOnly) {
      lines.push(`Position (Ratio-Only): latestPrice=${priceStr}, returnPct=${retStr}`)
    } else {
      const qtyStr = fromScaledQty(pos.quantityScaled)
      const mvStr =
        pos.marketValueBaseMinor !== null
          ? `${fromMinorUnits(pos.marketValueBaseMinor, baseCurrency)} ${baseCurrency}`
          : 'N/A'
      const pnlStr = `${fromMinorUnits(pos.totalNetPnlBaseMinor, baseCurrency)} ${baseCurrency}`
      lines.push(
        `Position: qty=${qtyStr}, latestPrice=${priceStr}, marketValueBase=${mvStr}, netPnlBase=${pnlStr}, returnPct=${retStr}`
      )
    }
  } else {
    lines.push('Position: Not currently held (watchlist / research dossier only).')
  }

  if (fundamentals && !fundamentals.offlineFallback) {
    const parts = [
      `band=${fundamentals.valuationBand}`,
      `PE(TTM)=${fundamentals.peTtm !== null ? fundamentals.peTtm.toFixed(2) : 'N/A'}`,
      `PB=${fundamentals.pbRatio !== null ? fundamentals.pbRatio.toFixed(2) : 'N/A'}`,
      `DivYield=${fundamentals.dividendYieldPct !== null ? `${fundamentals.dividendYieldPct.toFixed(2)}%` : 'N/A'}`,
      `ROE=${fundamentals.roePct !== null ? `${fundamentals.roePct.toFixed(2)}%` : 'N/A'}`
    ]
    lines.push(`Fundamentals: ${parts.join(', ')}`)
  }

  if (indicators?.snapshot && indicators.snapshot.barCount > 0) {
    const ind = indicators.snapshot
    lines.push(
      `Technicals (as of ${ind.asOfDate ?? 'N/A'}): close=${ind.latestClose?.toFixed(4) ?? 'N/A'}, maAlign=${ind.maAlignment}, buyZone=${ind.buyZoneSignal}, MA5=${ind.ma5?.toFixed(3) ?? 'N/A'}, MA20=${ind.ma20?.toFixed(3) ?? 'N/A'}, MA60=${ind.ma60?.toFixed(3) ?? 'N/A'}, RSI14=${ind.rsi14?.toFixed(1) ?? 'N/A'}, BIAS20=${ind.biasMa20Pct !== null ? `${ind.biasMa20Pct.toFixed(2)}%` : 'N/A'}`
    )
  }

  if (chip && chip.barCount > 0) {
    lines.push(
      `Chip Distribution (CYQ): state=${chip.chipState}, winnerRatio=${chip.winnerRatioPct !== null ? `${chip.winnerRatioPct.toFixed(1)}%` : 'N/A'}, avgCost=${chip.avgCostPrice?.toFixed(3) ?? 'N/A'}, conc90=${chip.concentration90Pct !== null ? `${chip.concentration90Pct.toFixed(1)}%` : 'N/A'}, support=${chip.supportPeakPrice?.toFixed(3) ?? 'N/A'}, resistance=${chip.resistancePeakPrice?.toFixed(3) ?? 'N/A'}`
    )
  }

  if (dossier.reports.length > 0) {
    const latestRep = dossier.reports[0]
    if (privacyRatioOnly) {
      // P1-24: Strictly omit free-text thesis/summary under ratio-only mode to prevent leaking past full-amount text or account labels
      lines.push(
        `Latest Research Report (${latestRep.asOfDate}, ${latestRep.strategyLens}): action=${latestRep.signalAction ?? 'N/A'}, score=${latestRep.signalScore ?? 'N/A'}`
      )
    } else {
      lines.push(
        `Latest Research Report (${latestRep.asOfDate}, ${latestRep.strategyLens}): action=${latestRep.signalAction ?? 'N/A'}, score=${latestRep.signalScore ?? 'N/A'}, thesis=${latestRep.thesis ?? latestRep.summary.slice(0, 200)}`
      )
    }
  }

  if (args.historyDigest && args.historyDigest.trim().length > 0) {
    lines.push('', args.historyDigest.trim())
  }

  lines.push('', `User Follow-Up Question: ${question}`)
  lines.push(
    'Provide a concise, objective, structured answer (plain text or markdown bullets) grounded strictly in the provided facts above. State clearly if data is insufficient.'
  )

  return lines.join('\n')
}

/**
 * Modular registration for v0.10–v1.0.0 Research, Diagnostics, Market OHLCV Cache,
 * Pre-Trade/Quant/Behavior Workbench, Short-Term Sentiment/CYQ, Isolated Paper/Loopback
 * Auto-Execution, Fundamentals, Macro Risk, Locked-Symbol Q&A, Claude CLI Bind & OCR Watchlist.
 */
export function registerResearchAndExecutionIpcHandlers(
  deps: RegisterResearchAndExecutionIpcDeps
): void {
  const {
    register,
    guard,
    getRepositories,
    requireRepos,
    requireHealthyEngine,
    getProfile,
    getLedgerMutationRevision,
    onInvalidatePreviews,
    locale,
    dialogText,
    assertProxyHealthyForOutbound,
    markLedgerMutated,
    diagnosticsService,
    ohlcvService,
    decisionWorkbenchService,
    quantService,
    shortTermDataService,
    getAutoExecutionService,
    fundamentalsMacroService,
    marketBreadthService,
    symbolCatalystService: providedSymbolCatalystService,
    getSymbolCatalystService: providedGetSymbolCatalystService,
    customStrategyStore: providedCustomStrategyStore,
    getCustomStrategyStore: providedGetCustomStrategyStore,
    brokerSyncService: providedBrokerSyncService,
    getBrokerSyncService: providedGetBrokerSyncService,
    isDemoSandboxActive,
    broadcaster,
    dialogs,
    localAgentService,
    onSafeLog
  } = deps
  const getCustomStrategyStore = async (): Promise<CustomStrategyStore> => {
    if (providedCustomStrategyStore) return providedCustomStrategyStore
    if (providedGetCustomStrategyStore) return providedGetCustomStrategyStore()
    throw new GuardIpcError('INTERNAL_ERROR', 'Custom strategy store is not configured')
  }
  const getBrokerSyncService = async (): Promise<BrokerSyncService> => {
    if (providedBrokerSyncService) return providedBrokerSyncService
    if (providedGetBrokerSyncService) return providedGetBrokerSyncService()
    throw new GuardIpcError('INTERNAL_ERROR', 'Broker sync service is not configured')
  }
  const getSymbolCatalystService = async (): Promise<SymbolCatalystService> => {
    if (providedSymbolCatalystService) return providedSymbolCatalystService
    if (providedGetSymbolCatalystService) return providedGetSymbolCatalystService()
    throw new GuardIpcError('INTERNAL_ERROR', 'Symbol catalyst service is not configured')
  }
  const assertNotDemoBrokerBlocked = (): void => {
    if (isDemoSandboxActive?.()) {
      throw new DbEngineError(
        'DEMO_MODE_BROKER_BLOCKED',
        'Broker connections and sync writes are disabled while in Demo Sandbox Mode.'
      )
    }
  }
  const nowProvider = deps.nowProvider ?? (() => new Date())

  // P1-28: Short-TTL bounded preview token registry for OCR Watchlist batch import
  const ocrWatchlistPreviewTokens = new Map<string, BoundOcrWatchlistPreviewToken>()
  onInvalidatePreviews?.(() => {
    ocrWatchlistPreviewTokens.clear()
  })
  const pruneExpiredOcrPreviewTokens = (nowMs: number): void => {
    for (const [token, entry] of ocrWatchlistPreviewTokens.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        ocrWatchlistPreviewTokens.delete(token)
      }
    }
  }

  // -------------------------------------------------------------------------
  // 11b. v0.10 Global Index Pulse, Single-Instrument Dossier & System Doctor
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.BENCHMARKS_PULSE, {}, () =>
    requireRepos().portfolio.getBenchmarkPulse(locale())
  )

  register(IPC_CHANNELS.DOSSIER_GET, {}, (payload) => {
    const parsed = getInstrumentDossierSchema.parse(payload)
    return requireRepos().dossier.getInstrumentDossier(parsed, locale())
  })

  register(IPC_CHANNELS.DIAGNOSTICS_CAPABILITY, { allowWhenDbUnhealthy: true }, () =>
    diagnosticsService.getDataCapabilityOverview(locale())
  )

  register(IPC_CHANNELS.DIAGNOSTICS_RUN_DOCTOR, { allowWhenDbUnhealthy: true }, async (payload) => {
    const parsed = runSystemDoctorSchema.parse(payload)
    return diagnosticsService.runSystemDoctor({
      includeNetworkProbes: parsed?.includeNetworkProbes ?? false,
      locale: locale()
    })
  })

  // -------------------------------------------------------------------------
  // 11c. v0.11 Independent Market OHLCV Cache, Technical Indicators, Macro Regime & Research Memory
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.MARKET_CACHE_STATUS, { allowWhenDbUnhealthy: true }, () =>
    ohlcvService.getStatus()
  )

  register(IPC_CHANNELS.MARKET_CACHE_SYNC_SYMBOL, {}, async (payload) => {
    const parsed = syncSymbolOhlcvSchema.parse(payload)
    assertProxyHealthyForOutbound(dialogText('quotes'))
    return ohlcvService.syncSymbolOhlcv(parsed)
  })

  register(IPC_CHANNELS.MARKET_CACHE_GET_INDICATORS, {}, (payload) => {
    const parsed = getOhlcvIndicatorsSchema.parse(payload)
    return ohlcvService.getOhlcvWithIndicators(parsed)
  })

  register(IPC_CHANNELS.MARKET_CACHE_REBUILD, { allowWhenDbUnhealthy: true }, () => {
    const status = ohlcvService.rebuildCache()
    onSafeLog?.('market_cache_rebuilt', 'ok')
    return status
  })

  register(IPC_CHANNELS.MARKET_REGIME_GET, {}, () => {
    const fallbackPts = getRepositories()?.portfolio.getBenchmarkPointsMapForRegime()
    return ohlcvService.getMarketRegimeSnapshot(locale(), fallbackPts)
  })

  register(IPC_CHANNELS.RESEARCH_MEMORY_LIST, {}, (payload) => {
    const parsed = listResearchMemorySchema.parse(payload)
    return requireRepos().portfolio.agentResearch.listResearchMemory(parsed)
  })

  // -------------------------------------------------------------------------
  // 11d. v0.12 Pre-Trade Impact Simulator, Zero-LLM Quant Trio, Trading Behavior & Batch OHLCV Sync
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.PRETRADE_SIMULATE, {}, (payload) => {
    const parsed = simulatePreTradeSchema.parse(payload)
    return decisionWorkbenchService.simulatePreTradeImpact(requireRepos(), parsed, locale())
  })

  register(IPC_CHANNELS.QUANT_SCREEN_UNIVERSE, {}, (payload) => {
    const parsed = screenQuantUniverseSchema.parse(payload)
    return quantService.screenUniverse(requireRepos(), parsed, locale())
  })

  register(IPC_CHANNELS.QUANT_ETF_ROTATION, {}, (payload) => {
    const parsed = etfRotationSchema.parse(payload)
    return quantService.computeEtfRotation(requireRepos(), parsed, locale())
  })

  register(IPC_CHANNELS.QUANT_RUN_BACKTEST, {}, async (payload) => {
    const parsed = runQuantBacktestSchema.parse(payload)
    return quantService.runBacktestAsync(requireRepos(), parsed, locale())
  })

  register(IPC_CHANNELS.BEHAVIOR_GET_REVIEW, {}, (payload) => {
    const parsed = getTradingBehaviorReviewSchema.parse(payload)
    return decisionWorkbenchService.getTradingBehaviorReview(requireRepos(), parsed, locale())
  })

  register(IPC_CHANNELS.MARKET_CACHE_SYNC_BATCH, {}, async (payload) => {
    const parsed = syncBatchOhlcvSchema.parse(payload)
    assertProxyHealthyForOutbound(dialogText('quotes'))
    return quantService.syncBatchOhlcv(requireRepos(), parsed)
  })

  // -------------------------------------------------------------------------
  // 11e. v0.13 CYQ Chip Distribution, Short-Term Sentiment/Ladder/LHB & Isolated Paper/Loopback Auto-Execution
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.SHORTTERM_GET_CHIP, {}, (payload) => {
    const parsed = getChipDistributionSchema.parse(payload)
    return shortTermDataService.getChipDistribution(parsed)
  })

  register(IPC_CHANNELS.SHORTTERM_REFRESH_SENTIMENT, {}, async (payload) => {
    const parsed = refreshShortTermSentimentSchema.parse(payload)
    assertProxyHealthyForOutbound(dialogText('quotes'))
    return shortTermDataService.refreshSentiment(parsed, locale())
  })

  register(IPC_CHANNELS.SHORTTERM_GET_SENTIMENT, {}, () =>
    shortTermDataService.getCachedSentiment()
  )

  register(IPC_CHANNELS.EXECUTION_GET_STATE, {}, () =>
    getAutoExecutionService().getState(locale())
  )

  register(IPC_CHANNELS.EXECUTION_UPDATE_CONFIG, {}, (payload) => {
    const parsed = updateExecutionConfigSchema.parse(payload)
    const next = getAutoExecutionService().updateConfig(parsed, locale())
    onSafeLog?.('execution_config_updated', next.config.liveBridgeEnabled ? 'live_armed' : 'paper_only')
    return next
  })

  register(IPC_CHANNELS.EXECUTION_TOGGLE_KILL_SWITCH, {}, (payload) => {
    const parsed = toggleExecutionKillSwitchSchema.parse(payload)
    const next = getAutoExecutionService().toggleKillSwitch(parsed, locale())
    onSafeLog?.('execution_kill_switch', parsed.active ? 'active' : 'released')
    return next
  })

  register(IPC_CHANNELS.EXECUTION_UPSERT_RULE, {}, (payload) => {
    const parsed = upsertAutoOrderRuleSchema.parse(payload)
    return getAutoExecutionService().upsertRule(parsed)
  })

  register(IPC_CHANNELS.EXECUTION_DELETE_RULE, {}, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return getAutoExecutionService().deleteRule(parsed.id)
  })

  register(IPC_CHANNELS.EXECUTION_EVALUATE_RULES, {}, async (payload) => {
    const parsed = evaluateAutoRulesSchema.parse(payload)
    const quotesBySymbol: Record<string, RuleQuoteInput> = {
      ...(parsed?.quotesBySymbol ?? {})
    }
    const repositories = getRepositories()
    if (repositories) {
      const assets = repositories.portfolio.listAssets({ includeArchived: false })
      const quoteByAssetId = new Map(repositories.portfolio.getQuotesCache().map((q) => [q.assetId, q]))
      for (const a of assets) {
        const key = a.symbol.trim().toUpperCase()
        if (quotesBySymbol[key]) continue
        const q = quoteByAssetId.get(a.id)
        const price = q?.manualOverridePriceScaled ?? q?.officialPriceScaled ?? null
        if (price && price > 0) {
          quotesBySymbol[key] = {
            priceScaled: price,
            ...(typeof q?.changeBps === 'number' ? { changePctBps: q.changeBps } : {})
          }
        }
      }
      for (const wl of repositories.portfolio.listWatchlist()) {
        const key = wl.symbol.trim().toUpperCase()
        if (quotesBySymbol[key]) continue
        if (wl.latestPriceScaled && wl.latestPriceScaled > 0) {
          quotesBySymbol[key] = { priceScaled: wl.latestPriceScaled }
        }
      }
    }
    const cachedSentiment = shortTermDataService.getCachedSentiment()
    if (cachedSentiment) {
      for (const tier of cachedSentiment.boardLadder) {
        for (const item of tier.stocks) {
          const key = item.symbol.trim().toUpperCase()
          if (parsed?.quotesBySymbol?.[key]) continue
          if (item.latestPrice && item.latestPrice > 0) {
            quotesBySymbol[key] = {
              priceScaled: Math.round(item.latestPrice * 1_000_000),
              changePctBps: Math.round(item.changePct * 100),
              isLimitUp: !item.isBrokenBoard,
              isOffline: cachedSentiment.offlineFallback === true,
              ...(cachedSentiment.tradeDate ? { quoteDate: cachedSentiment.tradeDate } : {})
            }
          }
        }
      }
    }
    return getAutoExecutionService().evaluateRules(
      { quotesBySymbol, tradeDate: parsed?.tradeDate },
      locale()
    )
  })

  register(IPC_CHANNELS.EXECUTION_PLACE_ORDER, {}, async (payload) => {
    const parsed = placeExecutionOrderSchema.parse(payload)
    return getAutoExecutionService().placeOrder(parsed)
  })

  register(IPC_CHANNELS.EXECUTION_CONFIRM_ORDER, {}, async (payload) => {
    const parsed = confirmExecutionOrderSchema.parse(payload)
    return getAutoExecutionService().confirmOrder(parsed)
  })

  register(IPC_CHANNELS.EXECUTION_CANCEL_ORDER, {}, (payload) => {
    const parsed = cancelExecutionOrderSchema.parse(payload)
    return getAutoExecutionService().cancelOrder(parsed.orderId)
  })

  register(IPC_CHANNELS.EXECUTION_RESET_PAPER, {}, (payload) => {
    const parsed = resetPaperAccountSchema.parse(payload)
    return getAutoExecutionService().resetPaperAccount(parsed, locale())
  })

  // -------------------------------------------------------------------------
  // 11f. v1.0.0–v1.0.1 Fundamentals, Macro Risk, Locked-Symbol Q&A, 3-CLI Bind & OCR Watchlist Batch
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.FUNDAMENTALS_GET, {}, async (payload) => {
    const parsed = getFundamentalsSchema.parse(payload)
    const cached =
      parsed.forceRefresh !== true
        ? fundamentalsMacroService.getCachedFundamentals(parsed.symbol, parsed.market)
        : null
    const cachedAtMs = cached ? Date.parse(cached.fetchedAt) : Number.NaN
    const hasFreshCache =
      Boolean(cached) &&
      !cached!.offlineFallback &&
      Number.isFinite(cachedAtMs) &&
      nowProvider().getTime() - cachedAtMs < FUNDAMENTALS_MACRO_TTL_MS
    if (!hasFreshCache) {
      assertProxyHealthyForOutbound(dialogText('quotes'))
    }
    return fundamentalsMacroService.getFundamentalsSnapshot(parsed)
  })

  register(IPC_CHANNELS.MACRO_RISK_GET, {}, async (payload) => {
    const parsed = getMacroRiskSchema.parse(payload)
    assertProxyHealthyForOutbound(dialogText('quotes'))
    return fundamentalsMacroService.getMacroRiskIndicators(parsed, locale())
  })

  register(IPC_CHANNELS.AGENT_ASK_SYMBOL_FOLLOWUP, {}, async (payload, ctx) => {
    const parsed = askSymbolFollowUpSchema.parse(payload)
    const repos = requireRepos()
    const privacyRatioOnly = parsed.privacyRatioOnly ?? true
    const privacyMode: AgentPrivacyMode = privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts'
    const historyDigest = parsed.sessionId
      ? repos.researchSessions.buildRedactedHistoryDigest(parsed.sessionId, 4, privacyRatioOnly)
      : ''
    const promptText = buildLockedSymbolFollowUpPrompt({
      symbol: parsed.symbol,
      market: parsed.market,
      question: parsed.question,
      privacyRatioOnly,
      locale: locale(),
      repos,
      ohlcvService,
      shortTermDataService,
      fundamentalsMacroService,
      assetId: parsed.assetId,
      historyDigest
    })
    const result = await localAgentService.runLockedSymbolFollowUp({
      symbol: parsed.symbol,
      market: parsed.market,
      question: parsed.question,
      promptText,
      privacyMode,
      provider: parsed.provider,
      modelOverride: parsed.modelOverride ?? undefined,
      copyOnly: parsed.copyOnly
    })
    if (parsed.persistSession !== false) {
      ctx.assertStillAuthorized()
      if (guard.getWriteGate() === 'open') {
        const promptHash = crypto.createHash('sha256').update(result.promptText, 'utf8').digest('hex')
        const saved = await guard.runWrite(() =>
          requireRepos().researchSessions.appendTurn({
            sessionId: parsed.sessionId ?? null,
            symbol: parsed.symbol,
            market: parsed.market,
            privacyMode,
            question: parsed.question,
            answerText: result.answerText,
            promptHash,
            provider: result.provider,
            warnings: result.warnings
          })
        )
        return {
          ...result,
          sessionId: saved.session.id
        }
      }
    }
    return {
      ...result,
      sessionId: parsed.sessionId ?? null
    }
  })

  register(IPC_CHANNELS.AGENT_BIND_CLAUDE_CLI, {}, async () => {
    const res = await localAgentService.bindDetectedClaudeCli()
    onSafeLog?.('agent_bind_claude_cli', res.bound ? 'bound' : 'not_found')
    return res
  })

  register(IPC_CHANNELS.AGENT_BIND_PROVIDER_CLI, {}, async (payload) => {
    const parsed = bindProviderCliSchema.parse(payload)
    const res = await localAgentService.bindProviderCli(parsed)
    onSafeLog?.('agent_bind_provider_cli', `${parsed.provider}_${res.bound ? 'bound' : 'not_found'}`)
    return res
  })

  register(IPC_CHANNELS.OCR_IMPORT_WATCHLIST_TEXT, {}, async (payload): Promise<OcrWatchlistBatchImportResult> => {
    const parsed = importOcrWatchlistTextSchema.parse(payload)
    const repos = requireRepos()
    const nowMs = nowProvider().getTime()
    pruneExpiredOcrPreviewTokens(nowMs)

    const activeProfile = getProfile()
    const sessionEpoch = guard.getEpoch()
    const ledgerGeneration = guard.getLedgerGeneration()
    const ledgerMutationRevision = getLedgerMutationRevision()
    const rawTextHash = crypto.createHash('sha256').update(parsed.rawText, 'utf-8').digest('hex')

    const { parseOcrWatchlistCandidates } = await import('../../shared/engine/ocrParser')
    const candidates = parseOcrWatchlistCandidates(parsed.rawText)
    const existing = repos.portfolio.listWatchlist()
    const existingKeys = new Set<string>(
      existing.map((item) => `${item.market}:${canonicalizeSymbol(item.symbol, item.market)}`)
    )

    let skippedDuplicatesCount = 0
    const addedSymbols: string[] = []
    let failedCount = 0
    const errorMessages: string[] = []
    const toInsert = candidates.filter((cand) => {
      const key = `${cand.market}:${canonicalizeSymbol(cand.symbol, cand.market)}`
      if (existingKeys.has(key)) {
        skippedDuplicatesCount += 1
        return false
      }
      return true
    })

    if (parsed.commit !== true) {
      const previewToken = `ocrwl-${crypto.randomBytes(16).toString('hex')}`
      while (ocrWatchlistPreviewTokens.size >= MAX_OCR_WATCHLIST_PREVIEW_TOKENS) {
        const oldest = ocrWatchlistPreviewTokens.keys().next().value
        if (oldest !== undefined) {
          ocrWatchlistPreviewTokens.delete(oldest)
        } else {
          break
        }
      }
      ocrWatchlistPreviewTokens.set(previewToken, {
        token: previewToken,
        rawTextHash,
        profile: activeProfile,
        sessionEpoch,
        ledgerGeneration,
        ledgerMutationRevision,
        expiresAtMs: nowMs + OCR_WATCHLIST_PREVIEW_TTL_MS
      })
      return {
        extractedCount: candidates.length,
        addedCount: 0,
        skippedDuplicatesCount,
        failedCount: 0,
        errorMessages: [],
        previewToken,
        candidates,
        addedSymbols: []
      }
    }

    // P1-28: Verify bound previewToken when provided (reject edited text, expired token, or stale ledger/profile state)
    const submittedToken =
      typeof parsed.previewToken === 'string' && parsed.previewToken.trim().length > 0
        ? parsed.previewToken.trim()
        : null
    if (submittedToken) {
      const bound = ocrWatchlistPreviewTokens.get(submittedToken)
      if (
        !bound ||
        bound.expiresAtMs <= nowMs ||
        bound.rawTextHash !== rawTextHash ||
        bound.profile !== activeProfile ||
        bound.sessionEpoch !== sessionEpoch ||
        bound.ledgerGeneration !== ledgerGeneration ||
        bound.ledgerMutationRevision !== ledgerMutationRevision
      ) {
        throw new GuardIpcError(
          'INVALID_PREVIEW_TOKEN',
          'Watchlist OCR preview token is expired, invalid, or no longer matches the edited text or ledger state; generate a new preview before importing'
        )
      }
    }

    if (toInsert.length > 0) {
      const engine = requireHealthyEngine()
      let stagedSkippedDuplicates = 0
      const stagedAddedSymbols: string[] = []
      let rolledBack = false

      await guard.runWrite(() => {
        try {
          engine.transaction(() => {
            for (const cand of toInsert) {
              try {
                repos.portfolio.addWatchlistItem({
                  symbol: cand.symbol,
                  market: cand.market,
                  name: cand.name,
                  currency: cand.currency,
                  priceUnit: cand.priceUnit,
                  assetClass: cand.assetClass,
                  targetBuyPriceScaled: cand.targetBuyPriceScaled ?? undefined,
                  thesisNote: 'Imported via Watchlist OCR/Text Batch'
                })
                stagedAddedSymbols.push(cand.symbol)
              } catch (err) {
                const isConflict =
                  (err instanceof DbEngineError && err.code === 'CONFLICT') ||
                  (err instanceof GuardIpcError && err.code === 'CONFLICT')
                if (isConflict) {
                  stagedSkippedDuplicates += 1
                } else {
                  failedCount += 1
                  const msg = err instanceof Error ? err.message : String(err)
                  errorMessages.push(`${cand.symbol}: ${msg}`)
                }
              }
            }
            if (failedCount > 0) {
              throw new OcrWatchlistBatchRollbackSignal()
            }
          }, 'IMMEDIATE')
        } catch (err) {
          if (err instanceof OcrWatchlistBatchRollbackSignal) {
            rolledBack = true
          } else {
            throw err
          }
        }
      })

      if (!rolledBack) {
        skippedDuplicatesCount += stagedSkippedDuplicates
        addedSymbols.push(...stagedAddedSymbols)
        if (submittedToken) {
          ocrWatchlistPreviewTokens.delete(submittedToken)
        }
        if (addedSymbols.length > 0) {
          markLedgerMutated()
        }
      }
    } else if (submittedToken) {
      ocrWatchlistPreviewTokens.delete(submittedToken)
    }

    return {
      extractedCount: candidates.length,
      addedCount: addedSymbols.length,
      skippedDuplicatesCount,
      failedCount,
      errorMessages,
      previewToken: null,
      candidates,
      addedSymbols
    }
  })

  // -------------------------------------------------------------------------
  // 11g. v1.1.0 Trusted Market Data Quality, Capital Flow & Bilingual Name-to-Code Resolution
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.CAPITAL_FLOW_GET, {}, async (payload) => {
    const parsed = getCapitalFlowSchema.parse(payload)
    if (CAPITAL_FLOW_SUPPORTED_MARKETS.has(parsed.market)) {
      const cached =
        parsed.forceRefresh !== true
          ? fundamentalsMacroService.getCachedCapitalFlow(parsed.symbol, parsed.market)
          : null
      const hasFreshCache = Boolean(cached) && cached!.status !== 'fetch_failed'
      if (!hasFreshCache) {
        assertProxyHealthyForOutbound(dialogText('quotes'))
      }
    }
    return fundamentalsMacroService.getCapitalFlowSnapshot(parsed)
  })

  register(IPC_CHANNELS.INSTRUMENTS_RESOLVE_QUERY, {}, (payload) => {
    const parsed = resolveInstrumentQuerySchema.parse(payload)
    const portfolioRepo = getRepositories()?.portfolio
    const localAssets = portfolioRepo
      ? portfolioRepo.listAssets({ includeArchived: false }).map((asset) => ({
          symbol: asset.symbol,
          market: asset.market,
          name: asset.name,
          currency: asset.currency,
          priceUnit: asset.priceUnit,
          assetClass: asset.assetClass
        }))
      : []
    const localWatchlist = portfolioRepo
      ? portfolioRepo.listWatchlist().map((item) => ({
          symbol: item.symbol,
          market: item.market,
          name: item.name,
          currency: item.currency,
          priceUnit: item.priceUnit,
          assetClass: item.assetClass
        }))
      : []
    return resolveInstrumentQueryPure({
      query: parsed.query,
      market: parsed.market,
      limit: parsed.limit,
      localAssets,
      localWatchlist
    })
  })

  register(IPC_CHANNELS.MARKET_DATA_QUALITY_GET, {}, (payload): InstrumentDataQualityCard => {
    const parsed = getMarketDataQualitySchema.parse(payload)
    const now = nowProvider()
    const generatedAt = now.toISOString()
    const identity = normalizeInstrumentIdentity({
      symbol: parsed.symbol,
      market: parsed.market,
      instrumentType: parsed.instrumentType
    })

    const warnings: string[] = []
    const pushWarning = (msg: string | null | undefined): void => {
      if (typeof msg === 'string' && msg.trim().length > 0 && !warnings.includes(msg)) {
        warnings.push(msg)
      }
    }

    // 1. Cached Quote Freshness (assets' quotes_cache -> watchlist quote fallback)
    let quoteStatus: MarketDataQualityStatus = 'unavailable'
    let quoteAsOf: string | null = null
    const portfolioRepo = getRepositories()?.portfolio
    if (portfolioRepo) {
      const assets = portfolioRepo.listAssets({ includeArchived: false })
      const matchingAssetIds = new Set(
        assets
          .filter((a) =>
            areSameInstrument(
              { symbol: a.symbol, market: a.market },
              {
                symbol: parsed.symbol,
                market: parsed.market,
                instrumentType: parsed.instrumentType
              }
            )
          )
          .map((a) => a.id)
      )

      let bestQuoteTsMs = -Infinity
      let bestQuoteAsOf: string | null = null
      if (matchingAssetIds.size > 0) {
        for (const q of portfolioRepo.getQuotesCache()) {
          if (!matchingAssetIds.has(q.assetId)) continue
          const effectivePrice = q.manualOverridePriceScaled ?? q.officialPriceScaled
          if (!effectivePrice || effectivePrice <= 0) continue
          const tsStr = q.quoteAt || q.fetchedAt
          const tsMs = Date.parse(tsStr)
          const normalizedTsMs = Number.isFinite(tsMs) ? tsMs : 0
          if (normalizedTsMs >= bestQuoteTsMs) {
            bestQuoteTsMs = normalizedTsMs
            bestQuoteAsOf = q.navDate ?? (tsStr ? tsStr.slice(0, 10) : null)
          }
        }
      }

      if (bestQuoteAsOf === null) {
        for (const wl of portfolioRepo.listWatchlist()) {
          if (
            !areSameInstrument(
              { symbol: wl.symbol, market: wl.market },
              {
                symbol: parsed.symbol,
                market: parsed.market,
                instrumentType: parsed.instrumentType
              }
            )
          ) {
            continue
          }
          if (!wl.latestPriceScaled || wl.latestPriceScaled <= 0) continue
          const tsStr = wl.latestQuoteAt ?? ''
          const tsMs = Date.parse(tsStr)
          const normalizedTsMs = Number.isFinite(tsMs) ? tsMs : 0
          if (normalizedTsMs >= bestQuoteTsMs) {
            bestQuoteTsMs = normalizedTsMs
            bestQuoteAsOf = tsStr.length >= 10 ? tsStr.slice(0, 10) : null
          }
        }
      }

      if (bestQuoteAsOf !== null) {
        quoteAsOf = bestQuoteAsOf
        const latestClosedDate = getLatestClosedTradeDate(parsed.market, now)
        const lagDays = diffCalendarDaysIso(bestQuoteAsOf, latestClosedDate)
        quoteStatus = lagDays <= 5 ? 'fresh' : 'stale'
        if (quoteStatus === 'stale') {
          pushWarning(`Cached quote for ${identity.displaySymbol} is stale (as of ${bestQuoteAsOf})`)
        }
      }
    }

    // 2. Cached OHLCV & Technical Indicators Quality
    const ohlcv = (() => {
      try {
        return ohlcvService.getOhlcvWithIndicators({
          symbol: parsed.symbol,
          market: parsed.market,
          instrumentType: parsed.instrumentType
        })
      } catch {
        return null
      }
    })()

    const ohlcvConfirmedCount = ohlcv?.snapshot.barCount ?? ohlcv?.bars.length ?? 0
    const ohlcvProvisionalExcluded = extractExcludedProvisionalBarCount(
      ohlcv?.provisionalBarExcluded,
      ohlcv?.dataQuality?.warnings
    )
    const ohlcvAdjMode = ohlcv?.adjMode ?? 'qfq'
    const ohlcvSplitJumpClean = (ohlcv?.splitJumpWarnings?.length ?? 0) === 0
    const ohlcvStatus: MarketDataQualityStatus = ohlcv?.dataQuality?.status ?? 'unavailable'
    for (const w of ohlcv?.dataQuality?.warnings ?? []) {
      pushWarning(w)
    }

    // 3. Cached Fundamentals Coverage
    const fundamentals = fundamentalsMacroService.getCachedFundamentals(
      parsed.symbol,
      parsed.market
    )
    const presentFundMetrics = fundamentals
      ? [
          fundamentals.peTtm,
          fundamentals.pbRatio,
          fundamentals.dividendYieldPct,
          fundamentals.roePct,
          fundamentals.totalMarketCap
        ].filter((v) => typeof v === 'number' && Number.isFinite(v)).length
      : 0
    const fundamentalsCoverage = `${presentFundMetrics}/5`
    const fundamentalsStatus: MarketDataQualityStatus = fundamentals
      ? (fundamentals.dataQuality?.status ??
        (fundamentals.offlineFallback
          ? 'stale'
          : presentFundMetrics === 5
            ? 'fresh'
            : presentFundMetrics > 0
              ? 'partial'
              : 'unavailable'))
      : 'unavailable'
    for (const w of fundamentals?.dataQuality?.warnings ?? []) {
      pushWarning(w)
    }

    // 4. Cached Capital Flow Status
    const capitalFlow = fundamentalsMacroService.getCachedCapitalFlow(parsed.symbol, parsed.market)
    const capitalFlowStatus: CapitalFlowStatus = capitalFlow
      ? capitalFlow.status
      : CAPITAL_FLOW_SUPPORTED_MARKETS.has(parsed.market)
        ? 'empty'
        : 'unsupported'
    if (capitalFlow?.status === 'fetch_failed' && capitalFlow.reason) {
      pushWarning(capitalFlow.reason)
    }

    // 5. Overall Confidence Tier
    const hasHealthyOhlcv =
      ohlcvSplitJumpClean &&
      ohlcvConfirmedCount >= 20 &&
      (ohlcvStatus === 'fresh' || ohlcvStatus === 'intraday')
    const hasFreshQuoteOrFund =
      quoteStatus === 'fresh' ||
      fundamentalsStatus === 'fresh' ||
      fundamentalsStatus === 'partial'
    const hasAnyUsableSignal =
      ohlcvConfirmedCount > 0 ||
      quoteStatus === 'fresh' ||
      quoteStatus === 'stale' ||
      fundamentalsStatus === 'fresh' ||
      fundamentalsStatus === 'partial' ||
      fundamentalsStatus === 'stale'

    let overallConfidence: InstrumentDataQualityCard['overallConfidence']
    if (
      !ohlcvSplitJumpClean ||
      ohlcvStatus === 'invalid' ||
      ohlcvStatus === 'unsupported' ||
      !hasAnyUsableSignal
    ) {
      overallConfidence = 'low'
    } else if (hasHealthyOhlcv && hasFreshQuoteOrFund) {
      overallConfidence = 'high'
    } else {
      overallConfidence = 'medium'
    }

    return {
      symbol: identity.canonicalSymbol || canonicalizeSymbol(parsed.symbol, parsed.market),
      market: parsed.market,
      identityKey: identity.identityKey,
      quoteStatus,
      quoteAsOf,
      ohlcvConfirmedCount,
      ohlcvProvisionalExcluded,
      ohlcvAdjMode,
      ohlcvSplitJumpClean,
      fundamentalsCoverage,
      fundamentalsStatus,
      capitalFlowStatus,
      overallConfidence,
      warnings,
      generatedAt
    }
  })

  // -------------------------------------------------------------------------
  // 11h. v1.2.0 Persistent Multi-Turn Research Sessions, Declarative Strategies,
  //      Candlestick Patterns & Bayesian Calibration / Active Signal Reassessment
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.RESEARCH_SESSIONS_LIST, {}, (payload) => {
    const parsed = listResearchSessionsSchema.parse(payload)
    return requireRepos().researchSessions.listSessions(parsed)
  })

  register(IPC_CHANNELS.RESEARCH_SESSIONS_GET, {}, (payload) => {
    const parsed = getResearchSessionSchema.parse(payload)
    return requireRepos().researchSessions.getSession(parsed.sessionId)
  })

  register(IPC_CHANNELS.RESEARCH_SESSIONS_DELETE, { mutatesDb: true }, (payload) => {
    const parsed = deleteResearchSessionSchema.parse(payload)
    return requireRepos().researchSessions.deleteSession(parsed.sessionId)
  })

  register(
    IPC_CHANNELS.STRATEGIES_EVALUATE_INSTRUMENT,
    {},
    async (payload): Promise<InstrumentStrategiesAndPatternsResult> => {
      const parsed = evaluateInstrumentStrategiesSchema.parse(payload)
      const ohlcv = (() => {
        try {
          return ohlcvService.getOhlcvWithIndicators({
            symbol: parsed.symbol,
            market: parsed.market
          })
        } catch {
          return null
        }
      })()
      const fundamentals = fundamentalsMacroService.getCachedFundamentals(
        parsed.symbol,
        parsed.market
      )

      let currentWeightBps: number | null = null
      let targetWeightBps: number | null = null
      const portfolioRepo = getRepositories()?.portfolio
      if (portfolioRepo) {
        const positions = portfolioRepo.listPositions({ scope: 'investment', groupScopeKey: 'ALL' })
        let totalPositiveMv = 0
        let matchedMv = 0
        let matchedAssetId: string | null = null
        for (const pos of positions) {
          const mv = pos.marketValueBaseMinor ?? 0
          if (mv > 0) {
            totalPositiveMv += mv
          }
          const isMatch =
            (parsed.assetId && pos.assetId === parsed.assetId) ||
            areSameInstrument(
              { symbol: pos.asset.symbol, market: pos.asset.market },
              { symbol: parsed.symbol, market: parsed.market }
            )
          if (isMatch) {
            if (mv > 0) matchedMv += mv
            if (!matchedAssetId) {
              matchedAssetId = pos.assetId
            }
          }
        }
        if (totalPositiveMv > 0 && matchedAssetId !== null) {
          currentWeightBps = Math.round((matchedMv / totalPositiveMv) * 10_000)
        }
        const holdingTarget = portfolioRepo.getRebalanceTarget('ALL', 'holding')
        if (holdingTarget) {
          try {
            const weights = JSON.parse(holdingTarget.targetWeightsJson) as Record<string, unknown>
            const readBps = (key: string): number | null => {
              const val = weights[key]
              return typeof val === 'number' && Number.isFinite(val) ? val : null
            }
            const canonicalSym = canonicalizeSymbol(parsed.symbol, parsed.market)
            const rawSym = parsed.symbol.trim().toUpperCase()
            targetWeightBps =
              (matchedAssetId ? readBps(matchedAssetId) : null) ??
              readBps(canonicalSym) ??
              readBps(rawSym)
          } catch {
            // Ignore malformed targetWeightsJson
          }
        }
        if (targetWeightBps !== null && currentWeightBps === null && totalPositiveMv > 0) {
          currentWeightBps = 0
        }
      }

      const evalInput = {
        symbol: parsed.symbol,
        market: parsed.market,
        bars: ohlcv?.bars ?? [],
        fundamentals,
        currentWeightBps,
        targetWeightBps,
        locale: locale(),
        nowIso: nowProvider().toISOString()
      }
      const { evaluateCustomStrategiesPure, evaluateDeclarativeStrategiesPure } = await import(
        '../../shared/engine/strategyRegistry'
      )
      const baseResult = evaluateDeclarativeStrategiesPure(evalInput)
      const customDefs = (await getCustomStrategyStore()).getCustomStrategies()
      if (customDefs.length === 0) {
        return baseResult
      }
      const customStrategies = evaluateCustomStrategiesPure(customDefs, evalInput)
      return {
        ...baseResult,
        customStrategies
      }
    }
  )

  register(
    IPC_CHANNELS.STRATEGIES_GET_CALIBRATION_AND_REASSESS,
    {},
    async (): Promise<StrategyCalibrationAndReassessmentResult> => {
      const repos = requireRepos()
      const nowIso = nowProvider().toISOString()
      const stats = repos.portfolio.agentResearch.getSignalStats()
      const activeSignals = repos.portfolio.agentResearch.listSignals({ status: 'active' })

      const latestPriceByKey = new Map<string, number>()
      const assets = repos.portfolio.listAssets({ includeArchived: false })
      const quoteByAssetId = new Map(repos.portfolio.getQuotesCache().map((q) => [q.assetId, q]))

      const setPriceKeys = (
        symbol: string,
        market: Market,
        priceFloat: number,
        assetId?: string | null,
        overwrite = true
      ): void => {
        if (!Number.isFinite(priceFloat) || priceFloat <= 0) return
        const identity = normalizeInstrumentIdentity({ symbol, market })
        const upperSym = symbol.trim().toUpperCase()
        const keys = [
          identity.identityKey,
          `${market}:${identity.canonicalSymbol}`,
          `${market}:${upperSym}`,
          ...(assetId ? [assetId] : []),
          identity.canonicalSymbol,
          upperSym
        ]
        for (const k of keys) {
          if (overwrite || !latestPriceByKey.has(k)) {
            latestPriceByKey.set(k, priceFloat)
          }
        }
      }

      for (const asset of assets) {
        const q = quoteByAssetId.get(asset.id)
        const priceScaled = q?.manualOverridePriceScaled ?? q?.officialPriceScaled ?? null
        if (priceScaled && priceScaled > 0) {
          setPriceKeys(asset.symbol, asset.market, priceScaled / PRICE_SCALE, asset.id, true)
        }
      }

      for (const wl of repos.portfolio.listWatchlist()) {
        if (wl.latestPriceScaled && wl.latestPriceScaled > 0) {
          setPriceKeys(wl.symbol, wl.market, wl.latestPriceScaled / PRICE_SCALE, null, false)
        }
      }

      const { computeBayesianStrategyCredibilityPure, reassessActiveSignalsPure } = await import(
        '../../shared/engine/strategyCalibration'
      )
      return {
        credibility: computeBayesianStrategyCredibilityPure(stats, {
          locale: locale(),
          nowIso
        }),
        reassessments: reassessActiveSignalsPure({
          signals: activeSignals,
          latestPriceByKey,
          nowIso,
          locale: locale()
        })
      }
    }
  )

  // -------------------------------------------------------------------------
  // 11i. v1.3.0 Market Breadth & Sector Board Rankings, 5-Tier Controlled Screening Funnel
  // -------------------------------------------------------------------------

  let lastMarketBreadthCachedAtMs: number | null = null

  register(IPC_CHANNELS.MARKET_BREADTH_SECTORS_GET, {}, async (payload) => {
    const parsed = getMarketBreadthSectorsSchema.parse(payload)
    const nowMs = nowProvider().getTime()
    const hasFreshCache =
      parsed?.forceRefresh !== true &&
      lastMarketBreadthCachedAtMs !== null &&
      nowMs - lastMarketBreadthCachedAtMs < MARKET_BREADTH_TTL_MS
    if (!hasFreshCache) {
      assertProxyHealthyForOutbound(dialogText('quotes'))
    }
    const snapshot = await marketBreadthService.getBreadthAndSectors(
      requireRepos(),
      parsed,
      locale()
    )
    if (!snapshot.offlineFallback) {
      const parsedTs = Date.parse(snapshot.fetchedAt)
      lastMarketBreadthCachedAtMs = Number.isFinite(parsedTs) ? parsedTs : nowMs
    }
    return snapshot
  })

  register(IPC_CHANNELS.MARKET_GET_GLOBAL_TRENDS, {}, async (payload) => {
    const parsed = getGlobalMarketTrendsSchema.parse(payload)
    const rangeDays = parsed?.rangeDays ?? 90
    if (parsed?.forceRefresh === true) {
      try {
        assertProxyHealthyForOutbound(dialogText('quotes'))
        await ohlcvService.syncGlobalMarketTrendIndices({
          rangeDays: Math.max(rangeDays + 90, 200)
        })
      } catch {
        // Offline or proxy unavailable: degrade gracefully to cached OHLCV / benchmark_points
      }
    }
    const repos = getRepositories()
    const fallbackBenchmarkPoints = repos
      ? repos.portfolio.getBenchmarkPointsMapForRegime({
          limitPerBenchmark: Math.max(rangeDays + 90, 400)
        })
      : undefined
    return ohlcvService.getGlobalMarketTrendsSnapshot({
      rangeDays,
      locale: locale(),
      fallbackBenchmarkPoints
    })
  })

  register(IPC_CHANNELS.QUANT_RUN_SCREENING_FUNNEL, {}, (payload) => {
    const parsed = runScreeningFunnelSchema.parse(payload)
    return quantService.runScreeningFunnel(requireRepos(), parsed ?? {}, locale())
  })

  // -------------------------------------------------------------------------
  // 11j. v1.4.0 Compliant Multi-Broker Read-Only Sync & Reconciliation
  //      (IBKR Flex / Charles Schwab OAuth2 / Firstrade CSV/OFX & Drop Folder)
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.BROKER_SYNC_GET_STATUS, { allowWhenDbUnhealthy: true }, async () =>
    (await getBrokerSyncService()).getStatus()
  )

  register(IPC_CHANNELS.BROKER_SYNC_UPDATE_CONFIG, { allowWhenDbUnhealthy: true }, async (payload) => {
    assertNotDemoBrokerBlocked()
    const parsed = updateBrokerSyncConfigSchema.parse(payload)
    const status = (await getBrokerSyncService()).updateConfig(parsed)
    deps.onBrokerSyncConfigUpdated?.(parsed.provider)
    onSafeLog?.('broker_sync_config_updated', parsed.provider)
    return status
  })

  register(
    IPC_CHANNELS.BROKER_SYNC_PICK_DROP_FOLDER,
    { allowWhenDbUnhealthy: true },
    async (_payload, ctx): Promise<PickBrokerDropFolderResult> => {
      if (!dialogs.showOpenDirectoryDialog) {
        throw new GuardIpcError('INTERNAL_ERROR', 'Directory picker dialog is unavailable')
      }
      const picked = await dialogs.showOpenDirectoryDialog({
        title: tShared(locale(), 'dialogs:brokerPickFolder')
      })
      ctx.assertStillAuthorized()
      if (picked.canceled || !picked.filePaths[0]) {
        return { canceled: true, folderPath: null }
      }
      return { canceled: false, folderPath: picked.filePaths[0] }
    }
  )

  register(IPC_CHANNELS.BROKER_SYNC_FETCH_PREVIEW, {}, async (payload, ctx) => {
    assertNotDemoBrokerBlocked()
    const parsed = fetchBrokerSyncPreviewSchema.parse(payload)
    let effectiveInput: FetchBrokerSyncPreviewInput = parsed

    if (parsed.pickFile === true) {
      const picked = await dialogs.showOpenDialog({
        title: tShared(locale(), 'dialogs:brokerImportFile'),
        filters: [
          {
            name: 'Broker Exports (.csv, .xml, .json, .ofx, .qfx)',
            extensions: ['csv', 'xml', 'json', 'ofx', 'qfx']
          }
        ]
      })
      if (picked.canceled || !picked.filePaths[0]) {
        throw new GuardIpcError('CANCELLED', 'Broker export file selection cancelled by user')
      }
      ctx.assertStillAuthorized()

      const resolvedPath = path.resolve(picked.filePaths[0])
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(resolvedPath)
      } catch {
        throw new GuardIpcError('NOT_FOUND', `Broker export file does not exist: ${resolvedPath}`)
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          'Broker export file must be a regular local file (symlinks are rejected)'
        )
      }
      if (stat.size <= 0 || stat.size > MAX_BROKER_IMPORT_BYTES) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          `Broker export file size must be between 1 byte and ${MAX_BROKER_IMPORT_BYTES} bytes`
        )
      }
      const rawBytes = fs.readFileSync(resolvedPath)
      if (rawBytes.byteLength > MAX_BROKER_IMPORT_BYTES) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          `Broker export file exceeds maximum size (${MAX_BROKER_IMPORT_BYTES} bytes)`
        )
      }

      effectiveInput = {
        provider: parsed.provider,
        targetAccountId: parsed.targetAccountId,
        rawContent: rawBytes.toString('utf-8').replace(/^\uFEFF/, ''),
        fileName: path.basename(resolvedPath)
      }
    } else if (!parsed.rawContent && !parsed.pickFile && !parsed.scanDropFolder) {
      assertProxyHealthyForOutbound(dialogText('quotes'))
    }

    const sessionCtx = {
      profile: getProfile(),
      ledgerGeneration: guard.getLedgerGeneration(),
      ledgerMutationRevision: getLedgerMutationRevision()
    }
    return (await getBrokerSyncService()).fetchPreview(
      requireRepos(),
      requireHealthyEngine(),
      effectiveInput,
      sessionCtx
    )
  })

  register(IPC_CHANNELS.BROKER_SYNC_COMMIT_PREVIEW, { mutatesDb: true }, async (payload) => {
    assertNotDemoBrokerBlocked()
    const parsed = commitBrokerSyncPreviewSchema.parse(payload)
    const sessionCtx = {
      profile: getProfile(),
      ledgerGeneration: guard.getLedgerGeneration(),
      ledgerMutationRevision: getLedgerMutationRevision()
    }
    const svc = await getBrokerSyncService()
    const result = await guard.runWrite(() =>
      svc.commitPreview(requireRepos(), requireHealthyEngine(), parsed, sessionCtx)
    )
    if (result.importedTxCount > 0 || result.calibratedCurrencies.length > 0) {
      markLedgerMutated()
    }
    onSafeLog?.('broker_sync_committed', result.provider)
    return result
  })

  register(IPC_CHANNELS.BROKER_SYNC_BUILD_SCHWAB_AUTH_URL, { allowWhenDbUnhealthy: true }, async (payload) => {
    assertNotDemoBrokerBlocked()
    const parsed = buildSchwabAuthUrlSchema.parse(payload)
    return (await getBrokerSyncService()).buildSchwabAuthUrl(parsed)
  })

  // -------------------------------------------------------------------------
  // 11k. v1.5.0 Agent Trajectory Eval, Funnel Prewarm, Custom Declarative Strategies,
  //      Zero-API-Key Symbol Catalysts & Broker OAuth Listener / Drop-Folder Watcher
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.AGENT_RUN_TRAJECTORY_EVAL,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (payload) => {
      const parsed = runAgentTrajectoryEvalSchema.parse(payload)
      const { GOLDEN_AGENT_EVAL_SCENARIOS, runAgentTrajectoryEvalSuite } = await import(
        '../../shared/engine/agentTrajectoryEvalSuite'
      )
      if (parsed?.scenarioIds && parsed.scenarioIds.length > 0) {
        const wanted = new Set(parsed.scenarioIds)
        const selected = GOLDEN_AGENT_EVAL_SCENARIOS.filter((s) => wanted.has(s.id))
        if (selected.length !== wanted.size) {
          const found = new Set(selected.map((s) => s.id))
          const unknown = [...wanted].filter((id) => !found.has(id))
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            `Unknown trajectory eval scenarioId(s): ${unknown.join(', ')}`
          )
        }
        return runAgentTrajectoryEvalSuite(selected)
      }
      return runAgentTrajectoryEvalSuite()
    }
  )

  register(IPC_CHANNELS.QUANT_PREWARM_FUNNEL_UNIVERSE, {}, async (payload) => {
    const parsed = prewarmFunnelUniverseSchema.parse(payload)
    assertProxyHealthyForOutbound(dialogText('quotes'))
    const result = await quantService.prewarmFunnelUniverse(
      requireRepos(),
      parsed ?? {},
      locale()
    )
    onSafeLog?.('quant_funnel_prewarm_done', `synced_${result.syncedCount}_cached_${result.alreadyCachedCount}`)
    return result
  })

  register(IPC_CHANNELS.QUANT_LIST_CUSTOM_STRATEGIES, { allowWhenDbUnhealthy: true }, async () =>
    (await getCustomStrategyStore()).list()
  )

  register(
    IPC_CHANNELS.QUANT_IMPORT_CUSTOM_STRATEGIES,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      const parsed = importCustomStrategiesSchema.parse(payload)
      const res = (await getCustomStrategyStore()).import(parsed.rawText, {
        replaceExisting: parsed.replaceExisting
      })
      onSafeLog?.(
        'custom_strategies_imported',
        `added_${res.importedCount}_updated_${res.updatedCount}`
      )
      return res
    }
  )

  register(
    IPC_CHANNELS.QUANT_DELETE_CUSTOM_STRATEGY,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      const parsed = deleteCustomStrategySchema.parse(payload)
      const res = (await getCustomStrategyStore()).delete(parsed.strategyId)
      onSafeLog?.('custom_strategy_deleted', res.deleted ? 'deleted' : 'noop')
      return res
    }
  )

  register(
    IPC_CHANNELS.QUANT_EXPORT_CUSTOM_STRATEGIES,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      const parsed = exportCustomStrategiesSchema.parse(payload)
      return (await getCustomStrategyStore()).export(parsed?.format ?? 'json', parsed?.strategyIds)
    }
  )

  register(IPC_CHANNELS.INTEL_GET_SYMBOL_CATALYSTS, {}, async (payload) => {
    const parsed = getSymbolCatalystsSchema.parse(payload)
    const catalystSvc = await getSymbolCatalystService()
    let result: Awaited<ReturnType<SymbolCatalystService['getSymbolCatalysts']>>
    if (!isExchangeCatalystMarket(parsed.market) && parsed.includeMarketNewsflash !== true) {
      result = await catalystSvc.getSymbolCatalysts(parsed)
    } else if (parsed.forceRefresh !== true && parsed.includeMarketNewsflash !== true) {
      const cached = catalystSvc.getCachedCatalysts(parsed.symbol, parsed.market)
      if (cached && cached.status !== 'source_failed') {
        const limit = parsed.limit ?? 20
        result = {
          ...cached,
          items: cached.items.slice(0, limit)
        }
      } else {
        assertProxyHealthyForOutbound(dialogText('quotes'))
        result = await catalystSvc.getSymbolCatalysts(parsed)
      }
    } else {
      assertProxyHealthyForOutbound(dialogText('quotes'))
      result = await catalystSvc.getSymbolCatalysts(parsed)
    }

    const translator = deps.realtimeTranslationService
    if (!translator) return result
    const targetLocale = locale()
    const enabled = getRepositories()?.portfolio.getSettings().realtimeTranslationEnabled ?? true
    const allowNetwork = deps.isTranslationNetworkAllowed ? deps.isTranslationNetworkAllowed() : true

    if (result.items.length > 0) {
      const translatedItems = await translator.translateItems(
        result.items.map((item) => ({
          id: item.id,
          title: item.title,
          summary: item.summary
        })),
        targetLocale,
        { enabled, allowNetwork }
      )
      const byId = new Map(translatedItems.map((row) => [row.id, row]))
      result = {
        ...result,
        items: result.items.map((item) => {
          const tr = byId.get(item.id)
          if (!tr) return item
          return {
            ...item,
            originalTitle: tr.originalTitle,
            originalSummary: tr.originalSummary,
            translatedTitle: tr.translatedTitle,
            translatedSummary: tr.translatedSummary,
            translationLocale: tr.translationLocale,
            translationStatus: tr.translationStatus
          }
        })
      }
    }

    if (result.marketNewsflash && result.marketNewsflash.length > 0) {
      const translatedNews = await translator.translateItems(
        result.marketNewsflash.map((item) => ({
          id: item.id,
          title: item.title,
          summary: item.summary
        })),
        targetLocale,
        { enabled, allowNetwork }
      )
      const byId = new Map(translatedNews.map((row) => [row.id, row]))
      result = {
        ...result,
        marketNewsflash: result.marketNewsflash.map((item) => {
          const tr = byId.get(item.id)
          if (!tr) return item
          return {
            ...item,
            originalTitle: tr.originalTitle,
            originalSummary: tr.originalSummary,
            translatedTitle: tr.translatedTitle,
            translatedSummary: tr.translatedSummary,
            translationLocale: tr.translationLocale,
            translationStatus: tr.translationStatus
          }
        })
      }
    }

    return result
  })

  register(
    IPC_CHANNELS.BROKER_SYNC_START_SCHWAB_LISTENER,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      assertNotDemoBrokerBlocked()
      const parsed = startSchwabListenerSchema.parse(payload)
      const started = await (await getBrokerSyncService()).startSchwabOAuthCallbackListener(parsed ?? {})
      // Prevent unhandled rejection when listener times out or is manually stopped before callback
      void started.waitForCode.catch(() => undefined)
      const { waitForCode: _waitForCode, ...serializable } = started
      onSafeLog?.('broker_schwab_listener_started', serializable.listenerMode)
      return serializable
    }
  )

  register(IPC_CHANNELS.BROKER_SYNC_STOP_SCHWAB_LISTENER, { allowWhenDbUnhealthy: true }, async () => {
    const svc = await getBrokerSyncService()
    svc.stopSchwabOAuthCallbackListener()
    onSafeLog?.('broker_schwab_listener_stopped', 'ok')
    return svc.getSchwabOAuthCallbackListenerStatus()
  })

  register(
    IPC_CHANNELS.BROKER_SYNC_SET_FIRSTRADE_WATCHER,
    { allowWhenDbUnhealthy: true },
    async (payload) => {
      assertNotDemoBrokerBlocked()
      const parsed = setFirstradeWatcherSchema.parse(payload)
      const svc = await getBrokerSyncService()
      if (parsed.enabled) {
        const status = svc.startFirstradeDropFolderWatcher(
          (ev) => {
            if (!guard.isLocked()) {
              broadcaster?.sendBrokerDropFolderEvent?.(ev)
            }
          },
          {
            folderPath: parsed.folderPath,
            debounceMs: parsed.debounceMs
          }
        )
        onSafeLog?.('broker_firstrade_watcher_started', 'watching')
        return status
      }
      svc.stopFirstradeDropFolderWatcher()
      onSafeLog?.('broker_firstrade_watcher_stopped', 'stopped')
      return svc.getFirstradeWatcherStatus()
    }
  )

  register(IPC_CHANNELS.BROKER_SYNC_GET_WATCHER_STATUS, { allowWhenDbUnhealthy: true }, async () => {
    const svc = await getBrokerSyncService()
    return {
      schwabListener: svc.getSchwabOAuthCallbackListenerStatus(),
      firstradeWatcher: svc.getFirstradeWatcherStatus()
    }
  })

  // -------------------------------------------------------------------------
  // 11l. v1.6.0 Annual Portfolio Attribution, Realized Tax P&L,
  //      US 30-Day Wash Sale Flags & Rebalance Execution Progress
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.ANALYTICS_GET_ANNUAL_ATTRIBUTION, {}, (payload) => {
    const parsed = getAnnualAttributionSchema.parse(payload)
    return requireRepos().portfolio.getAnnualAttribution(parsed ?? {}, locale())
  })

  // -------------------------------------------------------------------------
  // 11m. v1.7.0 Custom Declarative Strategy Backtesting & Cross-Asset Macro Context
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.QUANT_RUN_CUSTOM_STRATEGY_BACKTEST, {}, async (payload) => {
    const parsed = runCustomStrategyBacktestSchema.parse(payload)
    return quantService.runCustomStrategyBacktest(
      requireRepos(),
      parsed,
      locale(),
      (await getCustomStrategyStore()).getCustomStrategies()
    )
  })

  register(
    IPC_CHANNELS.INTEL_GET_CROSS_ASSET_CONTEXT,
    { allowWhenDbUnhealthy: true },
    async (payload): Promise<GetCrossAssetContextResult> => {
      const parsed = getCrossAssetContextSchema.parse(payload)
      const currentLocale = locale()
      const forceRefresh = parsed?.forceRefresh === true

      let macroSnapshot: MacroRiskIndicatorsWithCrossAssetSnapshot | null = null
      if (forceRefresh) {
        assertProxyHealthyForOutbound(dialogText('quotes'))
        try {
          macroSnapshot = await fundamentalsMacroService.getMacroRiskIndicators(
            { forceRefresh: true, includeCrossAssetCommodities: true },
            currentLocale
          )
        } catch {
          macroSnapshot = fundamentalsMacroService.getCachedMacroRiskIndicators(currentLocale, {
            allowStale: true,
            includeCrossAssetCommodities: true
          })
        }
      } else {
        macroSnapshot = fundamentalsMacroService.getCachedMacroRiskIndicators(currentLocale, {
          includeCrossAssetCommodities: true
        })
        const needsFetch = !macroSnapshot || !macroSnapshot.crossAssetCommodities
        if (needsFetch) {
          let proxyAllowed = true
          try {
            assertProxyHealthyForOutbound(dialogText('quotes'))
          } catch {
            proxyAllowed = false
          }
          if (proxyAllowed) {
            try {
              macroSnapshot = await fundamentalsMacroService.getMacroRiskIndicators(
                { forceRefresh: false, includeCrossAssetCommodities: true },
                currentLocale
              )
            } catch {
              macroSnapshot = fundamentalsMacroService.getCachedMacroRiskIndicators(currentLocale, {
                allowStale: true,
                includeCrossAssetCommodities: true
              })
            }
          } else {
            macroSnapshot = fundamentalsMacroService.getCachedMacroRiskIndicators(currentLocale, {
              allowStale: true,
              includeCrossAssetCommodities: true
            })
          }
        }
      }

      let marketRegimeSnapshot: MarketRegimeSnapshot | null = null
      try {
        const fallbackPts = getRepositories()?.portfolio.getBenchmarkPointsMapForRegime()
        marketRegimeSnapshot = ohlcvService.getMarketRegimeSnapshot(currentLocale, fallbackPts)
      } catch {
        marketRegimeSnapshot = null
      }

      const commodities =
        macroSnapshot?.crossAssetCommodities ??
        fundamentalsMacroService.getCachedCrossAssetCommodities(currentLocale, {
          allowStale: true
        })
      const goldMetric =
        commodities && commodities.gold.value !== null
          ? { value: commodities.gold.value, changePct: commodities.gold.changePct }
          : undefined
      const oilMetric =
        commodities && commodities.oil.value !== null
          ? { value: commodities.oil.value, changePct: commodities.oil.changePct }
          : undefined

      const context = buildCrossAssetContextPure({
        asOfDate: nowProvider().toISOString().slice(0, 10),
        macroSnapshot,
        marketRegimeSnapshot,
        gold: goldMetric,
        oil: oilMetric,
        market: parsed?.market ?? null,
        sector: parsed?.sector ?? null,
        assetClass: parsed?.assetClass ?? null
      })

      let marketNewsflash: MarketNewsflashItem[] | undefined
      if (parsed?.includeNewsflash === true) {
        const scope = parsed.newsflashScope ?? 'all'
        const limit = parsed.newsflashLimit ?? 80
        try {
          const catalystSvc = await getSymbolCatalystService()
          const cachedNews =
            !forceRefresh ? catalystSvc.getCachedMarketNewsflash(scope, 48) : null
          if (cachedNews && cachedNews.status !== 'source_failed') {
            marketNewsflash = cachedNews.items.slice(0, limit)
          } else {
            let proxyAllowed = true
            try {
              assertProxyHealthyForOutbound(dialogText('quotes'))
            } catch {
              proxyAllowed = false
            }
            if (proxyAllowed) {
              const liveNews = await catalystSvc.getMarketNewsflash({
                scope,
                limit,
                windowHours: 48,
                forceRefresh
              })
              marketNewsflash = liveNews.items.slice(0, limit)
            } else {
              marketNewsflash = []
            }
          }
        } catch {
          marketNewsflash = []
        }
      }

      return marketNewsflash !== undefined ? { ...context, marketNewsflash } : context
    }
  )
}
