import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ALL_GROUP_SCOPE_KEY,
  CURRENCIES,
  MARKETS,
  type BrokerPriceHistoryInterval,
  type BrokerPriceHistoryResponse,
  type CurrencyCode,
  type FundDisclosureRecord,
  type KolPortfolioRecord,
  type Market,
  type OcrParseResult,
  type OcrSettingsRecord,
  type QuoteRefreshResult,
  type ShareCardWhitelistPayload,
  type StressAndCorrelationBundle
} from '../../shared/types/domain'
import {
  IPC_CHANNELS,
  type BenchmarkRefreshResult,
  type FundDisclosureRefreshResult,
  type Refresh13fResult,
  type RefreshIntelFeedsResult,
  type WatchlistRefreshResult
} from '../../shared/types/ipc'
import {
  addCustomIntelFeedSchema,
  clearManualQuoteOverrideSchema,
  computeLookthroughSchema,
  createBlendBenchmarkSchema,
  createWatchlistItemSchema,
  deleteBenchmarkSchema,
  deleteIntelFeedSchema,
  deleteKolPortfolioSchema,
  getAssetReviewSchema,
  getBenchmarkComparisonSchema,
  getBuyAndHoldSchema,
  getFourBucketsSchema,
  getHeatmapAndRiskSchema,
  getHoldingContributionsSchema,
  getMarketRadarSnapshotSchema,
  getRiskExposureSchema,
  getSankeyAndXraySchema,
  getShareCardPayloadSchema,
  getStressAndCorrelationSchema,
  getWaterfallAndHealthSchema,
  importBenchmarkPointsSchema,
  importCustomKolSchema,
  importFundDisclosureSchema,
  listBenchmarksSchema,
  listFundDisclosuresSchema,
  listIntelItemsSchema,
  pickAndParseOcrImageSchema,
  proxyConfigSchema,
  refresh13fSchema,
  refreshBenchmarksSchema,
  refreshFundDisclosureSchema,
  refreshIntelFeedsSchema,
  refreshWatchlistQuotesSchema,
  removeWatchlistItemSchema,
  saveManualFundDisclosureSchema,
  setManualFxOverrideSchema,
  setManualQuoteOverrideSchema,
  simulateKolSchema,
  toggleIntelFeedSchema,
  updateOcrSettingsSchema,
  updateWatchlistItemSchema
} from '../../shared/schemas/ipc'
import { resolveFxRateMicros } from '../../shared/engine/accounting'
import { convertMinorCurrency } from '../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../shared/engine/obligations'
import type { ProfileManager } from '../db/profiles'
import { seedBuiltinIntelFeeds } from '../db/migrations'
import type { DomainRepositories } from '../db/repositories'
import { GuardIpcError, type SecurityGuard } from '../security/guard'
import type { QuoteSessionClient } from '../services/quotes/sessionClient'
import type { QuoteService } from '../services/quotes/quoteService'
import type { PublicKlineInterval } from '../services/quotes/publicKlineService'
import type { MarketRadarPublicService } from '../services/quotes/marketRadarPublicService'
import type {
  RealDcaFrequency,
  RealDcaPresetId,
  RealDcaWindowYears
} from '../services/quotes/dcaHistoricalSeriesService'
import type { IntelService } from '../services/intel/intelService'
import type { RealtimeTranslationService } from '../services/intel/realtimeTranslationService'
import type { OcrService } from '../services/ocr/ocrService'
import type { AppLocale } from '../../shared/i18n/core'
import { GILDSTEP_MARKET_CHANNELS, type DesktopDialogsLike, type IpcRegisterFn } from './registerIpc'

export interface RegisterQuotesMarketIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  profileManager: ProfileManager
  getRepositories: () => DomainRepositories | null
  requireRepos: () => DomainRepositories
  quoteSessionClient: QuoteSessionClient
  quoteService: QuoteService
  refreshQuotesAndEvaluateAlerts: () => Promise<QuoteRefreshResult>
  requireIntelService: () => IntelService | Promise<IntelService>
  requireOcrService: () => OcrService | Promise<OcrService>
  activeQuoteBatchControllers: Set<AbortController>
  assertProxyHealthyForOutbound: (contextLabel: string) => void
  invalidateExtraPreviews: () => void
  dialogText: (key: string) => string
  nowProvider: () => Date
  dialogs: DesktopDialogsLike
  realtimeTranslationService?: RealtimeTranslationService
  locale?: () => AppLocale
  isTranslationNetworkAllowed?: () => boolean
  isProxyOutageBlocked?: () => boolean
  brokerPriceHistoryFetcher?: (input: {
    provider: 'schwab' | 'ibkr'
    symbol: string
    interval: BrokerPriceHistoryInterval
  }) => Promise<BrokerPriceHistoryResponse>
  cacheDir?: string
  getMarketDataSourcePreference?: () => import('../../shared/types/domain').MarketDataSourcePreference
}

/**
 * Registers Quotes & FX, Benchmarks, Analytics Workbench, Watchlist, Fund Look-Through,
 * Market Intel, KOL Sandbox, Share Card, OCR, and Stress/Correlation/Risk Exposure IPC handlers.
 */
export function registerQuotesMarketIpcHandlers(deps: RegisterQuotesMarketIpcDeps): void {
  const {
    register,
    guard,
    profileManager,
    getRepositories,
    requireRepos,
    quoteSessionClient,
    quoteService,
    refreshQuotesAndEvaluateAlerts,
    requireIntelService,
    requireOcrService,
    activeQuoteBatchControllers,
    assertProxyHealthyForOutbound,
    invalidateExtraPreviews,
    dialogText,
    nowProvider,
    dialogs,
    realtimeTranslationService,
    locale,
    isTranslationNetworkAllowed,
    isProxyOutageBlocked,
    brokerPriceHistoryFetcher,
    cacheDir,
    getMarketDataSourcePreference
  } = deps

  const marketIntelClient =
    typeof quoteSessionClient.createIntelPolicyClient === 'function'
      ? quoteSessionClient.createIntelPolicyClient()
      : quoteSessionClient

  let marketRadarService: MarketRadarPublicService | null = null
  const getMarketRadarService = async (): Promise<MarketRadarPublicService> => {
    if (!marketRadarService) {
      const { MarketRadarPublicService } = await import(
        '../services/quotes/marketRadarPublicService'
      )
      marketRadarService = new MarketRadarPublicService({
        sessionClient: quoteSessionClient,
        intelSessionClient: marketIntelClient,
        nowProvider
      })
    }
    return marketRadarService
  }

  // -------------------------------------------------------------------------
  // Quotes & FX
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.QUOTES_REFRESH_NOW, {}, async () => refreshQuotesAndEvaluateAlerts())

  register(IPC_CHANNELS.QUOTES_LIST, {}, () => requireRepos().portfolio.getQuotesCache())

  register(IPC_CHANNELS.QUOTES_SET_MANUAL_OVERRIDE, { mutatesDb: true }, (payload) => {
    const parsed = setManualQuoteOverrideSchema.parse(payload)
    return requireRepos().portfolio.setManualQuoteOverride(parsed.assetId, parsed.priceScaled)
  })

  register(IPC_CHANNELS.QUOTES_CLEAR_MANUAL_OVERRIDE, { mutatesDb: true }, (payload) => {
    const parsed = clearManualQuoteOverrideSchema.parse(payload)
    return requireRepos().portfolio.clearManualQuoteOverride(parsed.assetId)
  })

  register(IPC_CHANNELS.QUOTES_LIST_FX, {}, () => requireRepos().portfolio.getFxRates())

  register(IPC_CHANNELS.QUOTES_SET_MANUAL_FX_OVERRIDE, { mutatesDb: true }, (payload) => {
    const parsed = setManualFxOverrideSchema.parse(payload)
    return requireRepos().portfolio.setManualFxOverride(parsed.pair, parsed.rateMicros)
  })

  register(IPC_CHANNELS.QUOTES_TEST_PROXY, { allowWhenDbUnhealthy: true }, async (payload) => {
    const parsed = proxyConfigSchema.parse(payload)
    return quoteSessionClient.testProxy(parsed)
  })

  // -------------------------------------------------------------------------
  // Benchmarks & v0.3 Analytics Workbench
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.BENCHMARKS_LIST, {}, (payload) => {
    const parsed = listBenchmarksSchema.parse(payload)
    return requireRepos().portfolio.listBenchmarks(parsed)
  })

  register(IPC_CHANNELS.BENCHMARKS_CREATE_BLEND, { mutatesDb: true }, (payload) => {
    const parsed = createBlendBenchmarkSchema.parse(payload)
    return requireRepos().portfolio.createBlendBenchmark(parsed)
  })

  register(IPC_CHANNELS.BENCHMARKS_DELETE, { mutatesDb: true }, (payload) => {
    const parsed = deleteBenchmarkSchema.parse(payload)
    return requireRepos().portfolio.deleteBenchmark(parsed.id)
  })

  register(IPC_CHANNELS.BENCHMARKS_IMPORT_POINTS, { mutatesDb: true }, (payload) => {
    const parsed = importBenchmarkPointsSchema.parse(payload)
    return requireRepos().portfolio.importBenchmarkPoints(parsed)
  })

  register(
    IPC_CHANNELS.BENCHMARKS_REFRESH,
    {},
    async (payload, ctx): Promise<BenchmarkRefreshResult> => {
      const parsed = refreshBenchmarksSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('benchmark'))

      // Pre-flight write-gate check before issuing network requests (without holding activeWriteCount
      // across async I/O so lifecycle drain + AbortController cancellation cannot deadlock).
      const writeGate = guard.getWriteGate()
      if (writeGate === 'draining') {
        throw new GuardIpcError(
          'WRITE_GATE_DRAINING',
          'Database write gate is draining for backup/restore'
        )
      }
      if (writeGate === 'frozen_readonly') {
        throw new GuardIpcError(
          'DB_READONLY_CORRUPTED',
          'Database write gate is frozen read-only'
        )
      }

      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration
      const repos = requireRepos()

      const activeBenchmarks = repos.portfolio.listBenchmarks({ includeInactive: false })
      const targetBenchmarks =
        parsed?.benchmarkIds !== undefined
          ? activeBenchmarks.filter((b) => parsed.benchmarkIds!.includes(b.id))
          : activeBenchmarks

      const batchController = new AbortController()
      activeQuoteBatchControllers.add(batchController)

      const isBatchInvalid = (): boolean =>
        batchController.signal.aborted ||
        guard.isLocked() ||
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        profileManager.getCurrentEngine() !== startEngine ||
        guard.getLedgerGeneration() !== startLedgerGen

      try {
        const out = await quoteService.refreshBenchmarks(targetBenchmarks, {
          signal: batchController.signal,
          isCancelled: isBatchInvalid,
          fromDate: parsed?.fromDate,
          toDate: parsed?.toDate
        })

        // Abort persistence cleanly if lock / profile switch / restore / generation change happened mid-flight
        if (out.cancelled || isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while benchmark refresh was in flight'
          )
        }

        if (out.points.length > 0) {
          await guard.runWrite(() => {
            if (isBatchInvalid()) {
              return
            }
            const currentRepos = getRepositories()
            const currentEngine = profileManager.getCurrentEngine()
            if (!currentRepos || !currentEngine || !currentEngine.isOpen()) return
            currentRepos.portfolio.saveBenchmarkPointsBatch(out.points)
          })
        }

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while benchmark refresh was in flight'
          )
        }
        ctx.assertStillAuthorized()
        return out.result
      } finally {
        activeQuoteBatchControllers.delete(batchController)
      }
    }
  )

  register(IPC_CHANNELS.ANALYTICS_GET_BENCHMARK_COMPARISON, {}, (payload) => {
    const parsed = getBenchmarkComparisonSchema.parse(payload)
    return requireRepos().portfolio.getBenchmarkComparison(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_BUY_AND_HOLD, {}, (payload) => {
    const parsed = getBuyAndHoldSchema.parse(payload)
    return requireRepos().portfolio.getBuyAndHoldComparison(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_HEATMAP_AND_RISK, {}, (payload) => {
    const parsed = getHeatmapAndRiskSchema.parse(payload)
    return requireRepos().portfolio.getHeatmapAndRisk(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_CONTRIBUTIONS, {}, (payload) => {
    const parsed = getHoldingContributionsSchema.parse(payload)
    return requireRepos().portfolio.getHoldingContributions(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_SANKEY_AND_XRAY, {}, (payload) => {
    const parsed = getSankeyAndXraySchema.parse(payload)
    return requireRepos().portfolio.getSankeyAndXray(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_ASSET_REVIEW, {}, (payload) => {
    const parsed = getAssetReviewSchema.parse(payload)
    return requireRepos().portfolio.getAssetReviewDrawer(parsed)
  })

  // -------------------------------------------------------------------------
  // Watchlist & Look-Through
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.WATCHLIST_LIST, {}, () => requireRepos().portfolio.listWatchlist())

  register(IPC_CHANNELS.WATCHLIST_ADD, { mutatesDb: true }, (payload) => {
    const parsed = createWatchlistItemSchema.parse(payload)
    const added = requireRepos().portfolio.addWatchlistItem(parsed)
    invalidateExtraPreviews()
    return added
  })

  register(IPC_CHANNELS.WATCHLIST_UPDATE, { mutatesDb: true }, (payload) => {
    const parsed = updateWatchlistItemSchema.parse(payload)
    const updated = requireRepos().portfolio.updateWatchlistItem(parsed)
    invalidateExtraPreviews()
    return updated
  })

  register(IPC_CHANNELS.WATCHLIST_REMOVE, { mutatesDb: true }, (payload) => {
    const parsed = removeWatchlistItemSchema.parse(payload)
    const removed = requireRepos().portfolio.removeWatchlistItem(parsed.id)
    invalidateExtraPreviews()
    return removed
  })

  register(
    IPC_CHANNELS.WATCHLIST_REFRESH_QUOTES,
    {},
    async (payload, ctx): Promise<WatchlistRefreshResult> => {
      const parsed = refreshWatchlistQuotesSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('watchlist'))

      // Pre-flight write-gate check before issuing network requests (without holding activeWriteCount
      // across async I/O so lifecycle drain + AbortController cancellation cannot deadlock).
      const writeGate = guard.getWriteGate()
      if (writeGate === 'draining') {
        throw new GuardIpcError(
          'WRITE_GATE_DRAINING',
          'Database write gate is draining for backup/restore'
        )
      }
      if (writeGate === 'frozen_readonly') {
        throw new GuardIpcError(
          'DB_READONLY_CORRUPTED',
          'Database write gate is frozen read-only'
        )
      }

      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration
      const repos = requireRepos()

      const allItems = repos.portfolio.listWatchlist()
      const targetItems =
        parsed?.ids !== undefined
          ? allItems.filter((item) => parsed.ids!.includes(item.id))
          : allItems

      const batchController = new AbortController()
      activeQuoteBatchControllers.add(batchController)

      const isBatchInvalid = (): boolean =>
        batchController.signal.aborted ||
        guard.isLocked() ||
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        profileManager.getCurrentEngine() !== startEngine ||
        guard.getLedgerGeneration() !== startLedgerGen

      try {
        const out = await quoteService.refreshWatchlistQuotes(targetItems, {
          signal: batchController.signal,
          isCancelled: isBatchInvalid
        })

        // Abort persistence cleanly if lock / profile switch / restore / generation change happened mid-flight
        if (out.cancelled || isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while watchlist quote refresh was in flight'
          )
        }

        let updatedCount = 0
        let triggeredCount = targetItems.filter((i) => i.triggerStatus !== 'watching').length

        if (out.updates.length > 0) {
          await guard.runWrite(() => {
            if (isBatchInvalid()) {
              return
            }
            const currentRepos = getRepositories()
            const currentEngine = profileManager.getCurrentEngine()
            if (!currentRepos || !currentEngine || !currentEngine.isOpen()) return
            const saved = currentRepos.portfolio.saveWatchlistQuotesBatch(out.updates)
            updatedCount = saved.updatedCount
            triggeredCount = saved.triggeredCount
          })
        }

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while watchlist quote refresh was in flight'
          )
        }
        ctx.assertStillAuthorized()

        return {
          updatedCount,
          failedCount: out.failedIds.length,
          triggeredCount,
          offlineMode: out.offlineMode,
          errors: out.errors,
          refreshedAt: out.refreshedAt
        }
      } finally {
        activeQuoteBatchControllers.delete(batchController)
      }
    }
  )

  register(IPC_CHANNELS.WATCHLIST_GET_NEXT_ACTIONS, {}, () =>
    requireRepos().portfolio.getWatchlistNextActions()
  )

  register(IPC_CHANNELS.LOOKTHROUGH_LIST_DISCLOSURES, {}, (payload) => {
    const parsed = listFundDisclosuresSchema.parse(payload)
    return requireRepos().portfolio.listFundDisclosures(parsed)
  })

  register(IPC_CHANNELS.LOOKTHROUGH_IMPORT_DISCLOSURE, { mutatesDb: true }, (payload) => {
    const parsed = importFundDisclosureSchema.parse(payload)
    return requireRepos().portfolio.importFundDisclosure(parsed)
  })

  register(
    IPC_CHANNELS.LOOKTHROUGH_REFRESH_FUND,
    {},
    async (payload, ctx): Promise<FundDisclosureRefreshResult> => {
      const parsed = refreshFundDisclosureSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('fund'))

      // Pre-flight write-gate check before issuing network requests (no activeWriteCount held across async I/O)
      const writeGate = guard.getWriteGate()
      if (writeGate === 'draining') {
        throw new GuardIpcError(
          'WRITE_GATE_DRAINING',
          'Database write gate is draining for backup/restore'
        )
      }
      if (writeGate === 'frozen_readonly') {
        throw new GuardIpcError(
          'DB_READONLY_CORRUPTED',
          'Database write gate is frozen read-only'
        )
      }

      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration
      const repos = requireRepos()

      let resolvedSymbol = parsed.fundSymbol
      let resolvedName: string | undefined
      let resolvedInstrumentId = parsed.instrumentId

      if (parsed.assetId) {
        const asset = repos.portfolio
          .listAssets({ includeArchived: true })
          .find((a) => a.id === parsed.assetId)
        if (!asset && !resolvedSymbol && !resolvedInstrumentId) {
          throw new GuardIpcError('NOT_FOUND', `Asset not found: ${parsed.assetId}`)
        }
        if (asset) {
          resolvedSymbol = resolvedSymbol ?? asset.symbol
          resolvedName = resolvedName ?? asset.name
          resolvedInstrumentId = resolvedInstrumentId ?? asset.instrumentId ?? undefined
        }
      }

      if (resolvedInstrumentId) {
        const inst = repos.portfolio.listInstruments().find((i) => i.id === resolvedInstrumentId)
        if (!inst && !resolvedSymbol) {
          throw new GuardIpcError('NOT_FOUND', `Instrument not found: ${resolvedInstrumentId}`)
        }
        if (inst) {
          resolvedSymbol = resolvedSymbol ?? inst.symbol
          resolvedName = resolvedName ?? inst.name
        }
      }

      if (!resolvedSymbol) {
        throw new GuardIpcError(
          'NOT_FOUND',
          'Could not resolve a fund symbol from the provided request'
        )
      }

      if (!resolvedName) {
        const matchedAsset = repos.portfolio
          .listAssets({ includeArchived: true })
          .find((a) => a.symbol.toUpperCase() === resolvedSymbol!.toUpperCase())
        if (matchedAsset) {
          resolvedName = matchedAsset.name
          resolvedInstrumentId = resolvedInstrumentId ?? matchedAsset.instrumentId ?? undefined
        } else {
          const matchedInst = repos.portfolio
            .listInstruments()
            .find((i) => i.symbol.toUpperCase() === resolvedSymbol!.toUpperCase())
          if (matchedInst) {
            resolvedName = matchedInst.name
            resolvedInstrumentId = resolvedInstrumentId ?? matchedInst.id
          }
        }
      }

      const batchController = new AbortController()
      activeQuoteBatchControllers.add(batchController)

      const isBatchInvalid = (): boolean =>
        batchController.signal.aborted ||
        guard.isLocked() ||
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        profileManager.getCurrentEngine() !== startEngine ||
        guard.getLedgerGeneration() !== startLedgerGen

      try {
        const out = await quoteService.fetchFundQuarterlyDisclosure(
          {
            fundSymbol: resolvedSymbol,
            fundName: resolvedName,
            instrumentId: resolvedInstrumentId
          },
          {
            signal: batchController.signal,
            isCancelled: isBatchInvalid
          }
        )

        // Abort persistence cleanly if lock / profile switch / restore / generation change happened mid-flight
        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while fund disclosure refresh was in flight'
          )
        }

        let savedDisclosure: FundDisclosureRecord | null = null
        if (out.disclosure) {
          const disclosurePayload = out.disclosure
          await guard.runWrite(() => {
            if (isBatchInvalid()) {
              return
            }
            const currentRepos = getRepositories()
            const currentEngine = profileManager.getCurrentEngine()
            if (!currentRepos || !currentEngine || !currentEngine.isOpen()) return
            savedDisclosure = currentRepos.portfolio.importFundDisclosure(disclosurePayload)
          })
        }

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while fund disclosure refresh was in flight'
          )
        }
        ctx.assertStillAuthorized()

        return {
          updated: savedDisclosure !== null,
          disclosure: savedDisclosure,
          offlineMode: out.offlineMode,
          message: out.message
        }
      } finally {
        activeQuoteBatchControllers.delete(batchController)
      }
    }
  )

  register(IPC_CHANNELS.LOOKTHROUGH_COMPUTE, {}, (payload) => {
    const parsed = computeLookthroughSchema.parse(payload)
    return requireRepos().portfolio.computeLookthrough(parsed)
  })

  // -------------------------------------------------------------------------
  // Market Intel, KOL Sandbox, Share Card & OCR
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.INTEL_LIST_FEEDS, {}, () => requireRepos().portfolio.listIntelFeeds())

  register(IPC_CHANNELS.INTEL_ADD_CUSTOM_FEED, {}, async (payload, ctx) => {
    const parsed = addCustomIntelFeedSchema.parse(payload)
    const writeGate = guard.getWriteGate()
    if (writeGate === 'draining') {
      throw new GuardIpcError('WRITE_GATE_DRAINING', 'Database write gate is draining for backup/restore')
    }
    if (writeGate === 'frozen_readonly') {
      throw new GuardIpcError('DB_READONLY_CORRUPTED', 'Database write gate is frozen read-only')
    }

    const startProfile = profileManager.getActiveProfile()
    const startEngine = profileManager.getCurrentEngine()
    const startLedgerGen = ctx.startLedgerGeneration

    // SSRF / HTTPS / DNS validation MUST run BEFORE persisting custom feed
    await (await requireIntelService()).validateSafeCustomFeedUrl(parsed.url)

    ctx.assertStillAuthorized()
    if (
      profileManager.getActiveProfile() !== startProfile ||
      profileManager.getCurrentEngine() !== startEngine ||
      guard.getLedgerGeneration() !== startLedgerGen
    ) {
      throw new GuardIpcError(
        'CONFLICT',
        'Active profile or database changed while validating custom intel feed URL'
      )
    }

    return guard.runWrite(() => requireRepos().portfolio.addCustomIntelFeed(parsed))
  })

  register(IPC_CHANNELS.INTEL_TOGGLE_FEED, { mutatesDb: true }, (payload) => {
    const parsed = toggleIntelFeedSchema.parse(payload)
    return requireRepos().portfolio.toggleIntelFeed(parsed)
  })

  register(IPC_CHANNELS.INTEL_DELETE_FEED, { mutatesDb: true }, (payload) => {
    const parsed = deleteIntelFeedSchema.parse(payload)
    return requireRepos().portfolio.deleteIntelFeed(parsed.id)
  })

  register(
    IPC_CHANNELS.INTEL_REFRESH_FEEDS,
    {},
    async (payload, ctx): Promise<RefreshIntelFeedsResult> => {
      const parsed = refreshIntelFeedsSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('intel'))
      const writeGate = guard.getWriteGate()
      if (writeGate === 'draining') {
        throw new GuardIpcError(
          'WRITE_GATE_DRAINING',
          'Database write gate is draining for backup/restore'
        )
      }
      if (writeGate === 'frozen_readonly') {
        throw new GuardIpcError(
          'DB_READONLY_CORRUPTED',
          'Database write gate is frozen read-only'
        )
      }

      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration
      const repos = requireRepos()

      let allFeeds = repos.portfolio.listIntelFeeds()
      if (allFeeds.length === 0 && parsed?.feedIds === undefined && startEngine && startEngine.isOpen()) {
        await guard.runWrite(() => {
          const currentEngine = profileManager.getCurrentEngine()
          if (currentEngine && currentEngine.isOpen() && currentEngine === startEngine) {
            seedBuiltinIntelFeeds(currentEngine, new Date().toISOString())
          }
        })
        allFeeds = requireRepos().portfolio.listIntelFeeds()
      }
      const targetFeeds =
        parsed?.feedIds !== undefined
          ? allFeeds.filter((f) => parsed.feedIds!.includes(f.id))
          : allFeeds.filter((f) => f.enabled)

      const batchController = new AbortController()
      activeQuoteBatchControllers.add(batchController)

      const isBatchInvalid = (): boolean =>
        batchController.signal.aborted ||
        guard.isLocked() ||
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        profileManager.getCurrentEngine() !== startEngine ||
        guard.getLedgerGeneration() !== startLedgerGen

      try {
        const out = await (await requireIntelService()).refreshFeeds(targetFeeds, {
          force: parsed?.force,
          signal: batchController.signal
        })

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while market intel refresh was in flight'
          )
        }

        let persistedNewCount = 0
        if (out.feedUpdates.length > 0) {
          await guard.runWrite(() => {
            if (isBatchInvalid()) return
            const currentRepos = getRepositories()
            const currentEngine = profileManager.getCurrentEngine()
            if (!currentRepos || !currentEngine || !currentEngine.isOpen()) return
            for (const u of out.feedUpdates) {
              currentRepos.portfolio.updateIntelFeedFetchState(u.feedId, {
                etag: u.etag,
                lastModified: u.lastModified,
                lastSuccessAt: u.lastSuccessAt,
                pausedUntil: u.pausedUntil,
                lastError: u.lastError
              })
              if (u.items && u.items.length > 0) {
                const saved = currentRepos.portfolio.saveIntelItemsBatch(u.feedId, u.items)
                persistedNewCount += saved.savedCount
              }
            }
          })
        }

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while market intel refresh was in flight'
          )
        }
        ctx.assertStillAuthorized()

        return {
          refreshedCount: out.refreshedCount,
          newItemCount: persistedNewCount,
          failedCount: out.failedCount,
          offlineMode: out.offlineMode,
          errors: out.errors,
          refreshedAt: out.refreshedAt
        }
      } finally {
        activeQuoteBatchControllers.delete(batchController)
      }
    }
  )

  register(IPC_CHANNELS.INTEL_LIST_ITEMS, {}, async (payload) => {
    const parsed = listIntelItemsSchema.parse(payload)
    const repos = requireRepos()
    const items = repos.portfolio.listIntelItems(parsed)
    if (!realtimeTranslationService || items.length === 0) {
      return items
    }
    const targetLocale = locale ? locale() : 'zh-CN'
    const enabled = repos.portfolio.getSettings().realtimeTranslationEnabled ?? true
    const translated = await realtimeTranslationService.translateItems(
      items.map((item) => ({
        id: item.id,
        title: item.title,
        summary: item.summaryText
      })),
      targetLocale,
      {
        enabled,
        allowNetwork: isTranslationNetworkAllowed ? isTranslationNetworkAllowed() : true
      }
    )
    const byId = new Map(translated.map((row) => [row.id, row]))
    return items.map((item) => {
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
  })

  register(IPC_CHANNELS.KOL_LIST_PORTFOLIOS, {}, () =>
    requireRepos().portfolio.listKolPortfolios()
  )

  register(IPC_CHANNELS.KOL_IMPORT_CUSTOM, { mutatesDb: true }, (payload) => {
    const parsed = importCustomKolSchema.parse(payload)
    return requireRepos().portfolio.importCustomKolPortfolio(parsed)
  })

  register(IPC_CHANNELS.KOL_DELETE_PORTFOLIO, { mutatesDb: true }, (payload) => {
    const parsed = deleteKolPortfolioSchema.parse(payload)
    return requireRepos().portfolio.deleteKolPortfolio(parsed.id)
  })

  register(
    IPC_CHANNELS.KOL_REFRESH_13F,
    {},
    async (payload, ctx): Promise<Refresh13fResult> => {
      const parsed = refresh13fSchema.parse(payload)
      assertProxyHealthyForOutbound(dialogText('sec'))
      const writeGate = guard.getWriteGate()
      if (writeGate === 'draining') {
        throw new GuardIpcError(
          'WRITE_GATE_DRAINING',
          'Database write gate is draining for backup/restore'
        )
      }
      if (writeGate === 'frozen_readonly') {
        throw new GuardIpcError(
          'DB_READONLY_CORRUPTED',
          'Database write gate is frozen read-only'
        )
      }

      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration

      const batchController = new AbortController()
      activeQuoteBatchControllers.add(batchController)

      const isBatchInvalid = (): boolean =>
        batchController.signal.aborted ||
        guard.isLocked() ||
        guard.getEpoch() !== startEpoch ||
        profileManager.getActiveProfile() !== startProfile ||
        profileManager.getCurrentEngine() !== startEngine ||
        guard.getLedgerGeneration() !== startLedgerGen

      try {
        const out = await (await requireIntelService()).refreshSec13f({
          ciks: parsed?.ciks,
          signal: batchController.signal
        })

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while SEC 13F refresh was in flight'
          )
        }

        const savedPortfolios: KolPortfolioRecord[] = []
        if (out.fetchedPortfolios.length > 0) {
          await guard.runWrite(() => {
            if (isBatchInvalid()) return
            const currentRepos = getRepositories()
            const currentEngine = profileManager.getCurrentEngine()
            if (!currentRepos || !currentEngine || !currentEngine.isOpen()) return
            for (const p of out.fetchedPortfolios) {
              savedPortfolios.push(currentRepos.portfolio.upsertSec13fPortfolio(p))
            }
          })
        }

        if (isBatchInvalid()) {
          ctx.assertStillAuthorized()
          throw new GuardIpcError(
            'CONFLICT',
            'Active profile or database changed while SEC 13F refresh was in flight'
          )
        }
        ctx.assertStillAuthorized()

        return {
          updatedCount: savedPortfolios.length,
          failedCount: out.failedCount,
          offlineMode: out.offlineMode,
          portfolios: savedPortfolios,
          errors: out.errors,
          refreshedAt: out.refreshedAt
        }
      } finally {
        activeQuoteBatchControllers.delete(batchController)
      }
    }
  )

  register(IPC_CHANNELS.KOL_SIMULATE, {}, (payload) => {
    const parsed = simulateKolSchema.parse(payload)
    return requireRepos().portfolio.simulateKolPortfolio(parsed)
  })

  register(
    IPC_CHANNELS.SHARE_GET_CARD_PAYLOAD,
    {},
    (payload, ctx): ShareCardWhitelistPayload => {
      const parsed = getShareCardPayloadSchema.parse(payload)
      const cardPayload = requireRepos().portfolio.getShareCardPayload(parsed)
      // Re-verify lock & epoch strictly before returning privacy-safe card payload
      ctx.assertStillAuthorized()
      return cardPayload
    }
  )

  register(IPC_CHANNELS.OCR_GET_SETTINGS, {}, async (): Promise<OcrSettingsRecord> =>
    (await requireOcrService()).getSettings()
  )

  register(IPC_CHANNELS.OCR_UPDATE_SETTINGS, {}, async (payload): Promise<OcrSettingsRecord> => {
    const parsed = updateOcrSettingsSchema.parse(payload)
    return (await requireOcrService()).updateSettings(parsed)
  })

  register(
    IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE,
    {},
    async (payload, ctx): Promise<OcrParseResult> => {
      const parsed = pickAndParseOcrImageSchema.parse(payload)
      const startEpoch = ctx.startEpoch
      const startProfile = profileManager.getActiveProfile()
      const startEngine = profileManager.getCurrentEngine()
      const startLedgerGen = ctx.startLedgerGeneration

      let targetFilePath = parsed?.filePath
      let tempImagePath: string | null = null

      try {
        if (!targetFilePath && parsed?.imageDataUrl) {
          const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(
            parsed.imageDataUrl.trim()
          )
          if (!match) {
            throw new GuardIpcError(
              'VALIDATION_ERROR',
              'imageDataUrl must be a valid base64 PNG, JPEG, or WebP data URL'
            )
          }
          const mimeSubtype = match[1].toLowerCase()
          const ext = mimeSubtype === 'jpeg' ? 'jpg' : mimeSubtype
          const cleanBase64 = match[2].replace(/\s+/g, '')
          const decoded = Buffer.from(cleanBase64, 'base64')
          const MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024 // 10 MiB
          if (decoded.length === 0 || decoded.length > MAX_OCR_IMAGE_BYTES) {
            throw new GuardIpcError(
              'VALIDATION_ERROR',
              'Pasted image must be non-empty and at most 10 MiB'
            )
          }
          tempImagePath = path.join(os.tmpdir(), `gildstep-ocr-${crypto.randomUUID()}.${ext}`)
          fs.writeFileSync(tempImagePath, decoded, { mode: 0o600 })
          targetFilePath = tempImagePath
        }

        if (!targetFilePath) {
          const picked = await dialogs.showOpenDialog({
            title: dialogText('ocr'),
            filters: [{ name: dialogText('images'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
          })
          if (picked.canceled || !picked.filePaths[0]) {
            throw new GuardIpcError('CANCELLED', 'OCR image selection cancelled by user')
          }
          targetFilePath = picked.filePaths[0]
        }

        const checkContextStillValid = (): void => {
          ctx.assertStillAuthorized()
          if (
            guard.getEpoch() !== startEpoch ||
            profileManager.getActiveProfile() !== startProfile ||
            profileManager.getCurrentEngine() !== startEngine ||
            guard.getLedgerGeneration() !== startLedgerGen
          ) {
            throw new GuardIpcError(
              'CONFLICT',
              'Active profile or database changed during OCR image parsing'
            )
          }
        }

        checkContextStillValid()

        const batchController = new AbortController()
        activeQuoteBatchControllers.add(batchController)
        try {
          const ocrSvc = await requireOcrService()
          const effectiveOcrMode = parsed?.engineMode ?? ocrSvc.getSettings().engineMode
          if (effectiveOcrMode === 'byok_multimodal') {
            assertProxyHealthyForOutbound(dialogText('byok'))
          }
          const result = await ocrSvc.parseImageFile({
            filePath: targetFilePath,
            engineModeOverride: parsed?.engineMode,
            userConfirmedExternalSend: parsed?.confirmExternalUpload,
            signal: batchController.signal
          })
          // Re-check lock & epoch AFTER OCR before returning parsed draft (NEVER auto-commits to ledger!)
          checkContextStillValid()
          return result
        } finally {
          activeQuoteBatchControllers.delete(batchController)
        }
      } finally {
        if (tempImagePath) {
          try {
            fs.rmSync(tempImagePath, { force: true })
          } catch {
            // ignore best-effort temp cleanup error
          }
        }
      }
    }
  )

  // -------------------------------------------------------------------------
  // Stress Testing, Asset Correlation, Waterfall/Health, Four-Buckets & Risk Exposure
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.ANALYTICS_GET_STRESS_AND_CORRELATION,
    {},
    async (payload): Promise<StressAndCorrelationBundle> => {
      const parsed = getStressAndCorrelationSchema.parse(payload ?? {}) ?? {}
      const repos = requireRepos()
      const scope = parsed.scope ?? 'net_worth'
      const groupScopeKey = parsed.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
      const asOfDate = parsed.asOfDate ?? getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')

      const settings = repos.portfolio.getSettings()
      const summary = repos.portfolio.getOverview({ scope, groupScopeKey, asOfDate })
      const positions = repos.portfolio.listPositions({ scope, groupScopeKey, asOfDate })
      const cashBalances = repos.portfolio.listCashBalances({ asOfDate })
      const cashMetrics = repos.obligations.getCashMetrics(
        asOfDate,
        settings.obligationReserveWindowDays
      )
      const fxRateMap = repos.portfolio.getValuationFxMapForDate(asOfDate)

      const cashByCurrencyMap = new Map<
        CurrencyCode,
        { availableBaseMinor: number; frozenBaseMinor: number; totalBaseMinor: number }
      >()
      for (const cb of cashBalances) {
        if (scope === 'investment' && !cb.includeInInvestment) continue
        if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && cb.groupId !== groupScopeKey) continue
        let availBase: number
        let frozenBase: number
        let totalBase: number
        if (cb.currency === summary.baseCurrency) {
          availBase = cb.availableMinor
          frozenBase = cb.frozenMinor
          totalBase = cb.totalMinor
        } else {
          const rateMicros = resolveFxRateMicros(cb.currency, summary.baseCurrency, fxRateMap)
          if (rateMicros === null) {
            // Never silently fall back to 1:1 FX when direct/inverse/cross FX is missing
            continue
          }
          availBase = convertMinorCurrency(cb.availableMinor, cb.currency, summary.baseCurrency, rateMicros)
          frozenBase = convertMinorCurrency(cb.frozenMinor, cb.currency, summary.baseCurrency, rateMicros)
          totalBase = convertMinorCurrency(cb.totalMinor, cb.currency, summary.baseCurrency, rateMicros)
        }
        const prev = cashByCurrencyMap.get(cb.currency) ?? {
          availableBaseMinor: 0,
          frozenBaseMinor: 0,
          totalBaseMinor: 0
        }
        prev.availableBaseMinor += availBase
        prev.frozenBaseMinor += frozenBase
        // Keep signed totalBase matching accounting.ts:1495 & 1523 (e.g. +100 and -80 cash sum to +20)
        prev.totalBaseMinor += totalBase
        cashByCurrencyMap.set(cb.currency, prev)
      }

      const cashByCurrencyBaseMinor = Array.from(cashByCurrencyMap.entries()).map(
        ([currency, vals]) => ({
          currency,
          availableBaseMinor: vals.availableBaseMinor,
          frozenBaseMinor: vals.frozenBaseMinor,
          totalBaseMinor: vals.totalBaseMinor
        })
      )

      // Compute scope-consistent mandatory bill reserves matching (scope, groupScopeKey)
      let scopedMandatoryReservedBaseMinor = cashMetrics.totalMandatoryReservedBaseMinor
      if (scope !== 'net_worth' || groupScopeKey !== ALL_GROUP_SCOPE_KEY) {
        const accountsById = new Map(
          repos.portfolio.listAccounts({ includeArchived: true }).map((a) => [a.id, a])
        )
        let reservedSum = 0
        for (const [key, dueMinor] of Object.entries(cashMetrics.reservedByAccountCurrency)) {
          if (dueMinor <= 0) continue
          const sepIdx = key.lastIndexOf(':')
          if (sepIdx <= 0) continue
          const accountId = key.slice(0, sepIdx)
          const currency = key.slice(sepIdx + 1) as CurrencyCode
          const acct = accountsById.get(accountId)
          if (!acct) continue
          if (scope === 'investment' && !acct.includeInInvestment) continue
          if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && acct.groupId !== groupScopeKey) continue
          if (currency === summary.baseCurrency) {
            reservedSum += dueMinor
          } else {
            const rateMicros = resolveFxRateMicros(currency, summary.baseCurrency, fxRateMap)
            if (rateMicros !== null) {
              reservedSum += convertMinorCurrency(dueMinor, currency, summary.baseCurrency, rateMicros)
            }
          }
        }
        scopedMandatoryReservedBaseMinor = reservedSum
      }

      const {
        computeAssetCorrelationMatrix,
        getBuiltinStressScenarios,
        getStressScenarioById,
        runPortfolioStressTest
      } = await import('../../shared/engine/stressTest')

      const scenario =
        parsed.customScenario ?? getStressScenarioById(parsed.scenarioId ?? 'cn_hk_selloff')

      const stressResult = runPortfolioStressTest({
        summary,
        positions,
        cashByCurrencyBaseMinor,
        mandatoryReservedBaseMinor: scopedMandatoryReservedBaseMinor,
        scenario
      })

      const observationsByInstrumentId = new Map<
        string,
        ReturnType<typeof repos.portfolio.listPriceObservations>
      >()
      const seenInstIds = new Set<string>()
      for (const pos of positions) {
        const instId = pos.asset.instrumentId
        if (!instId || seenInstIds.has(instId)) continue
        seenInstIds.add(instId)
        observationsByInstrumentId.set(
          instId,
          repos.portfolio.listPriceObservations({
            instrumentId: instId,
            toDate: asOfDate,
            limit: 365
          })
        )
      }

      const correlation = computeAssetCorrelationMatrix({
        asOfDate,
        positions,
        observationsByInstrumentId
      })

      return {
        stressScenarios: [...getBuiltinStressScenarios()],
        stressResult,
        correlation
      }
    }
  )

  register(IPC_CHANNELS.ANALYTICS_GET_WATERFALL_AND_HEALTH, {}, (payload) => {
    const parsed = getWaterfallAndHealthSchema.parse(payload)
    return requireRepos().portfolio.getWaterfallAndHealth(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_FOUR_BUCKETS, {}, (payload) => {
    const parsed = getFourBucketsSchema.parse(payload)
    return requireRepos().portfolio.getFourBuckets(parsed)
  })

  register(IPC_CHANNELS.ANALYTICS_GET_RISK_EXPOSURE, {}, (payload) => {
    const parsed = getRiskExposureSchema.parse(payload)
    return requireRepos().portfolio.getRiskExposure(parsed)
  })

  // -------------------------------------------------------------------------
  // Round 3: Free Public-Source Single Live Quote (+ Live FX) & Multi-Timeframe K-Line
  // -------------------------------------------------------------------------

  register(GILDSTEP_MARKET_CHANNELS.MARKET_FETCH_SINGLE_QUOTE, { allowStaleContext: true }, async (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      symbol?: unknown
      market?: unknown
      currency?: unknown
      instrumentType?: unknown
      exchange?: unknown
      instrumentIdentityKey?: unknown
    }
    const rawSymbol = typeof body.symbol === 'string' ? body.symbol.trim().slice(0, 48) : ''
    const rawMarket = typeof body.market === 'string' ? body.market.trim() : ''
    const market: Market = (MARKETS as readonly string[]).includes(rawMarket)
      ? (rawMarket as Market)
      : 'US'
    const { lookupCachedFxToBaseMicros, resolveDefaultMarketCurrency } = await import(
      '../services/quotes/publicKlineService'
    )
    const rawCurrency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : ''
    const currency: CurrencyCode = (CURRENCIES as readonly string[]).includes(rawCurrency)
      ? (rawCurrency as CurrencyCode)
      : resolveDefaultMarketCurrency(market)
    const instrumentType =
      typeof body.instrumentType === 'string' && body.instrumentType.trim()
        ? body.instrumentType.trim().slice(0, 24)
        : undefined
    const exchange =
      typeof body.exchange === 'string' && body.exchange.trim()
        ? body.exchange.trim().slice(0, 24)
        : undefined
    const instrumentIdentityKey =
      typeof body.instrumentIdentityKey === 'string' && body.instrumentIdentityKey.trim()
        ? body.instrumentIdentityKey.trim().slice(0, 128)
        : undefined
    const repos = getRepositories()
    const settings = repos ? repos.portfolio.getSettings() : null
    const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'CNY'
    const existingFxRates = repos ? repos.portfolio.getFxRates() : []

    if (!rawSymbol) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Symbol is required for fetchSingleQuote')
    }

    if (isProxyOutageBlocked?.()) {
      return {
        symbol: rawSymbol.toUpperCase(),
        market,
        currency,
        priceScaled: null,
        prevCloseScaled: null,
        changePct: null,
        openScaled: null,
        highScaled: null,
        lowScaled: null,
        volume: null,
        week52HighScaled: null,
        week52LowScaled: null,
        source: 'offline_unavailable',
        isOfficialBroker: false,
        observedAt: null,
        fxToBaseMicros: lookupCachedFxToBaseMicros(currency, baseCurrency, existingFxRates)
      }
    }

    if (typeof quoteService.fetchSingleQuote === 'function') {
      return quoteService.fetchSingleQuote({
        symbol: rawSymbol,
        market,
        currency,
        instrumentType,
        exchange,
        instrumentIdentityKey,
        baseCurrency,
        existingFxRates,
        usMarketDataSource: settings?.usMarketDataSource ?? 'public'
      })
    }

    return {
      symbol: rawSymbol.toUpperCase(),
      market,
      currency,
      priceScaled: null,
      prevCloseScaled: null,
      changePct: null,
      openScaled: null,
      highScaled: null,
      lowScaled: null,
      volume: null,
      week52HighScaled: null,
      week52LowScaled: null,
      source: 'offline_unavailable',
      isOfficialBroker: false,
      observedAt: null,
      fxToBaseMicros: lookupCachedFxToBaseMicros(currency, baseCurrency, existingFxRates)
    }
  })

  register(GILDSTEP_MARKET_CHANNELS.MARKET_FETCH_PUBLIC_KLINE, { allowStaleContext: true }, async (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      symbol?: unknown
      market?: unknown
      interval?: unknown
      limit?: unknown
      currency?: unknown
      instrumentType?: unknown
      exchange?: unknown
      instrumentIdentityKey?: unknown
    }
    const rawSymbol = typeof body.symbol === 'string' ? body.symbol.trim().slice(0, 48) : ''
    const rawMarket = typeof body.market === 'string' ? body.market.trim() : ''
    const market: Market = (MARKETS as readonly string[]).includes(rawMarket)
      ? (rawMarket as Market)
      : 'US'
    const { fetchPublicKline, PUBLIC_KLINE_INTERVALS, resolveDefaultMarketCurrency } = await import(
      '../services/quotes/publicKlineService'
    )
    const rawInterval = typeof body.interval === 'string' ? body.interval.trim() : '1d'
    const interval: PublicKlineInterval = (PUBLIC_KLINE_INTERVALS as readonly string[]).includes(rawInterval)
      ? (rawInterval as PublicKlineInterval)
      : '1d'
    const limit =
      typeof body.limit === 'number' && Number.isFinite(body.limit)
        ? Math.max(15, Math.min(500, Math.trunc(body.limit)))
        : interval === '5m' || interval === '15m' || interval === '30m'
          ? 120
          : 360
    const rawCurrency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : ''
    const currency: CurrencyCode | undefined = (CURRENCIES as readonly string[]).includes(rawCurrency)
      ? (rawCurrency as CurrencyCode)
      : undefined
    const instrumentType =
      typeof body.instrumentType === 'string' && body.instrumentType.trim()
        ? body.instrumentType.trim().slice(0, 24)
        : undefined
    const exchange =
      typeof body.exchange === 'string' && body.exchange.trim()
        ? body.exchange.trim().slice(0, 24)
        : undefined
    const instrumentIdentityKey =
      typeof body.instrumentIdentityKey === 'string' && body.instrumentIdentityKey.trim()
        ? body.instrumentIdentityKey.trim().slice(0, 128)
        : undefined

    if (!rawSymbol) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Symbol is required for fetchPublicKline')
    }

    if (isProxyOutageBlocked?.()) {
      return {
        symbol: rawSymbol.toUpperCase(),
        market,
        interval,
        currency: currency ?? resolveDefaultMarketCurrency(market),
        source: 'offline_unavailable',
        isOfficialBroker: false,
        quoteSummary: {
          lastPriceScaled: null,
          prevCloseScaled: null,
          changePct: null,
          openScaled: null,
          highScaled: null,
          lowScaled: null,
          volume: null,
          week52HighScaled: null,
          week52LowScaled: null,
          observedAt: null
        },
        bars: [],
        fetchedAt: nowProvider().toISOString()
      }
    }

    const repos = getRepositories()
    const usMarketDataSource = repos?.portfolio.getSettings().usMarketDataSource ?? 'public'

    return fetchPublicKline(
      {
        symbol: rawSymbol,
        market,
        interval,
        limit,
        currency,
        instrumentType,
        exchange,
        instrumentIdentityKey
      },
      {
        sessionClient: quoteSessionClient,
        usMarketDataSource,
        marketDataSourcePreference: getMarketDataSourcePreference?.() ?? 'auto',
        brokerPriceHistoryFetcher,
        nowProvider
      }
    )
  })

  // -------------------------------------------------------------------------
  // Round 4: Public Market Radar Snapshot (G1–G7) & Manual Fund Disclosure Calibration (G8)
  // -------------------------------------------------------------------------

  register(GILDSTEP_MARKET_CHANNELS.MARKET_GET_RADAR_SNAPSHOT, { allowStaleContext: true }, async (payload) => {
    const parsed = getMarketRadarSnapshotSchema.parse(payload) ?? {}
    const reqLocale = parsed.locale ?? locale?.() ?? 'zh-CN'
    if (isProxyOutageBlocked?.()) {
      const { MarketRadarPublicService } = await import(
        '../services/quotes/marketRadarPublicService'
      )
      const offlineService = new MarketRadarPublicService({
        sessionClient: {
          fetch: async () => {
            throw new Error('OFFLINE_PROXY_BLOCKED')
          }
        } as unknown as QuoteSessionClient,
        nowProvider
      })
      return offlineService.getSnapshot({
        sessionMode: parsed.sessionMode,
        monthlyMatrixSymbol: parsed.monthlyMatrixSymbol,
        forceRefresh: true,
        locale: reqLocale
      })
    }
    return (await getMarketRadarService()).getSnapshot({
      sessionMode: parsed.sessionMode,
      monthlyMatrixSymbol: parsed.monthlyMatrixSymbol,
      forceRefresh: parsed.forceRefresh,
      locale: reqLocale
    })
  })

  register(GILDSTEP_MARKET_CHANNELS.MARKET_SAVE_MANUAL_FUND_DISCLOSURE, {}, async (payload) => {
    const parsed = saveManualFundDisclosureSchema.parse(payload)
    const targetCacheDir = cacheDir ?? path.join(os.tmpdir(), 'gildstep-cache')
    const { saveManualFundDisclosureToCache } = await import(
      '../services/quotes/marketRadarPublicService'
    )
    return saveManualFundDisclosureToCache(targetCacheDir, parsed, nowProvider().toISOString())
  })

  // -------------------------------------------------------------------------
  // Round 5 Batch 1 (P0-03 & P0-04): Honest Public Calendar & Real Historical DCA Series
  // -------------------------------------------------------------------------

  register(GILDSTEP_MARKET_CHANNELS.MARKET_FETCH_PUBLIC_CALENDAR, { allowStaleContext: true }, async (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      daysAhead?: unknown
    }
    const daysAhead =
      typeof body.daysAhead === 'number' && Number.isFinite(body.daysAhead)
        ? Math.max(1, Math.min(30, Math.floor(body.daysAhead)))
        : 10
    if (isProxyOutageBlocked?.()) {
      return {
        events: [],
        dataQuality: 'UNAVAILABLE' as const,
        sourcesTried: [],
        unavailableReason: 'OFFLINE_PROXY_BLOCKED',
        fetchedAt: nowProvider().toISOString()
      }
    }
    const { fetchPublicMarketCalendar } = await import(
      '../services/quotes/marketCalendarPublicService'
    )
    return fetchPublicMarketCalendar({
      intelSessionClient: marketIntelClient,
      nowProvider,
      daysAhead
    })
  })

  register(GILDSTEP_MARKET_CHANNELS.MARKET_FETCH_REAL_DCA_SERIES, { allowStaleContext: true }, async (payload) => {
    const body = (payload && typeof payload === 'object' ? payload : {}) as {
      presetId?: unknown
      years?: unknown
      frequency?: unknown
      baseCurrency?: unknown
    }
    const validPresets = new Set<RealDcaPresetId>(['nasdaq100', 'sp500', 'csi300', 'gold', 'hstech'])
    const validYears = new Set<RealDcaWindowYears>([1, 2, 3, 5, 10])
    const validFreqs = new Set<RealDcaFrequency>([
      'daily_trading_day',
      'weekly',
      'biweekly',
      'monthly'
    ])
    const presetId: RealDcaPresetId =
      typeof body.presetId === 'string' && validPresets.has(body.presetId as RealDcaPresetId)
        ? (body.presetId as RealDcaPresetId)
        : 'nasdaq100'
    const years: RealDcaWindowYears =
      typeof body.years === 'number' && validYears.has(body.years as RealDcaWindowYears)
        ? (body.years as RealDcaWindowYears)
        : 5
    const frequency: RealDcaFrequency =
      typeof body.frequency === 'string' && validFreqs.has(body.frequency as RealDcaFrequency)
        ? (body.frequency as RealDcaFrequency)
        : 'monthly'
    const baseCurrency =
      typeof body.baseCurrency === 'string' &&
      (CURRENCIES as readonly string[]).includes(body.baseCurrency)
        ? (body.baseCurrency as CurrencyCode)
        : 'CNY'

    if (isProxyOutageBlocked?.()) {
      return {
        ok: false,
        presetId,
        symbol: '',
        benchmarkCurrency: baseCurrency,
        baseCurrency,
        interval: '1d' as const,
        source: 'yahoo_v8',
        dataQuality: 'UNAVAILABLE' as const,
        bars: [],
        fxBars: [],
        fxPair: null,
        unavailableReason: 'OFFLINE_PROXY_BLOCKED',
        fetchedAt: nowProvider().toISOString()
      }
    }

    const { fetchRealDcaHistoricalSeries } = await import(
      '../services/quotes/dcaHistoricalSeriesService'
    )
    return fetchRealDcaHistoricalSeries({
      sessionClient: quoteSessionClient,
      presetId,
      years,
      frequency,
      baseCurrency,
      nowProvider
    })
  })
}
