// Modular IPC Registrar for Gildstep v1.4.0 Features:
// - Deep Investment Analytics (TWRR/MWRR Benchmark Overlay, 3-Factor Attribution,
//   24M Dividend Calendar + YoC, What-If Stress Test, Lump-Sum vs N-Month DCA)
// - AI Smart Steward (Direct API Key, Scheduled Weekly Patrol Brief, Hybrid NL Quick Entry)
// - Physically Isolated Demo Sandbox Mode (`gildstep-demo.sqlite`)
// - CSV Import Sample Templates & Custom Strategy Tags / Goal Buckets
// - S3-Compatible Encrypted Sync & Local Cloud Drive Auto-Detect

import crypto from 'node:crypto'
import type { CurrencyCode, Market } from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import type {
  ConfirmNlQuickEntryDraftIpcResult,
  DemoSandboxStatusIpc,
  DemoSandboxTransitionIpcResult,
  DesktopS3ConfigIpcRecord,
  DetectedCloudFolderIpcItem,
  DirectApiKeyTestIpcResult,
  GetImportSampleCsvIpcResult,
  LocalAgentConfigRecord,
  ParseNlQuickEntryIpcResult,
  RunWeeklyPatrolNowIpcResult,
  SetAssetStrategyTagsIpcResult,
  StrategyTagDefinition,
  StrategyTagsOverviewResult,
  SyncOverwriteExecutionIpcResult,
  SyncOverwritePolicySummaryIpc,
  SyncOverwritePreviewIpcResult,
  ThreeFactorAttributionResult,
  TwrrBenchmarkOverlayResponse,
  V14DividendCalendarResult,
  V14StressTestResult,
  LumpSumVsDcaResult,
  WeeklyPatrolScheduleIpcConfig
} from '../../shared/types/v14Contracts'
import type { AiWeeklyBriefV1 } from '../../shared/engine/weeklyBrief'
import type { TestSyncConnectionResult } from '../../shared/types/ipc'
import {
  confirmNlQuickEntryDraftSchema,
  deleteCustomStrategyTagSchema,
  enterDemoSandboxSchema,
  executeOverwriteSyncSchema,
  getDividendCalendarV14Schema,
  getImportSampleCsvSchema,
  getThreeFactorAttributionSchema,
  getTwrrBenchmarkOverlaySchema,
  listStrategyTagsSchema,
  parseNlQuickEntrySchema,
  previewOverwriteSyncSchema,
  runWeeklyPatrolNowSchema,
  runWhatIfStressSchema,
  saveDesktopS3ConfigSchema,
  saveDirectApiKeyConfigSchema,
  setAssetStrategyTagsSchema,
  simulateLumpSumVsDcaSchema,
  updateWeeklyPatrolScheduleSchema,
  upsertCustomStrategyTagSchema
} from '../../shared/schemas/v14Contracts'
import { resolveFxRateMicros } from '../../shared/engine/accounting'
import {
  FX_SCALE,
  PRICE_SCALE,
  QTY_DECIMALS,
  QTY_SCALE,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  parseDecimalToScaledBigIntStrict,
  parseStrictMinorUnits,
  parseStrictScaledPrice
} from '../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../shared/engine/obligations'
import type { SqliteEngine, FolioStoragePaths } from '../db/engine'
import type { ProfileManager } from '../db/profiles'
import type { DomainRepositories } from '../db/repositories'
import { GuardIpcError, type SecurityGuard } from '../security/guard'
import type { LocalAgentService } from '../services/agent/localAgentService'
import type { DesktopSyncRuntime } from './syncRuntimeBridge'
import type { IpcRegisterFn, RendererEventBroadcaster } from './registerIpc'
import type { UpcomingEarningsCatalystHint, WeeklyBriefService } from '../services/agent/weeklyBriefService'
import type { QuoteSessionClient } from '../services/quotes/sessionClient'

export interface RegisterV14IpcDeps {
  register: IpcRegisterFn
  storagePaths: FolioStoragePaths
  guard: SecurityGuard
  profileManager: ProfileManager
  requireRepos: () => DomainRepositories
  getRepositories: () => DomainRepositories | null
  rebuildRepositories: () => DomainRepositories | null
  getLocalAgentService: () => LocalAgentService
  getSyncRuntime: () => Promise<DesktopSyncRuntime>
  getSyncRuntimeIfLoaded: () => DesktopSyncRuntime | null
  quoteSessionClient: QuoteSessionClient
  getUpcomingEarnings?: () => UpcomingEarningsCatalystHint[]
  getLocale: () => 'zh-CN' | 'en'
  markLedgerMutated: () => void
  revokeAllCsvSessions: () => void
  abortActiveTasks: () => void
  runExclusiveDbLifecycle: <T>(fn: () => Promise<T>) => Promise<T>
  getDbHealthStatus: () => import('../../shared/types/domain').DbHealthStatus
  broadcaster: RendererEventBroadcaster
  assertProxyHealthyForOutbound: (contextLabel: string) => void
  isNetworkAllowed: () => boolean
  nowProvider: () => Date
  onSafeLog?: (event: string, code?: string) => void
}

const TAX_PRESET_BPS: Record<string, number> = {
  us_nra_30: 3000,
  us_treaty_10: 1000,
  hk_h_share_10: 1000,
  cn_a_exempt_0: 0
}

function defaultMarketTaxBps(market: Market, preset?: string, customBps?: number): number {
  if (preset === 'custom' && typeof customBps === 'number') {
    return Math.max(0, Math.min(5000, Math.trunc(customBps)))
  }
  if (preset && preset in TAX_PRESET_BPS) {
    return TAX_PRESET_BPS[preset]
  }
  if (market === 'US') return 1000
  if (market === 'HK') return 1000
  return 0
}

function readCustomStrategyTags(engine: SqliteEngine | null): StrategyTagDefinition[] {
  if (!engine || !engine.isOpen()) return []
  const row = engine.get<{ value_json: string }>(
    'SELECT value_json FROM app_meta WHERE key = ?',
    'custom_strategy_tags_v1'
  )
  if (!row?.value_json) return []
  try {
    const parsed = JSON.parse(row.value_json) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is StrategyTagDefinition =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StrategyTagDefinition).id === 'string' &&
        typeof (item as StrategyTagDefinition).nameZh === 'string' &&
        typeof (item as StrategyTagDefinition).nameEn === 'string'
    )
  } catch {
    return []
  }
}

function writeCustomStrategyTags(
  engine: SqliteEngine,
  tags: readonly StrategyTagDefinition[],
  nowIso: string
): void {
  engine.run(
    `INSERT INTO app_meta (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    'custom_strategy_tags_v1',
    JSON.stringify(tags),
    nowIso
  )
}

export function registerV14IpcHandlers(deps: RegisterV14IpcDeps): {
  getWeeklyBriefService: () => Promise<WeeklyBriefService>
} {
  const {
    register,
    storagePaths,
    guard,
    profileManager,
    requireRepos,
    getRepositories,
    rebuildRepositories,
    getLocalAgentService,
    getSyncRuntime,
    getSyncRuntimeIfLoaded,
    quoteSessionClient,
    getUpcomingEarnings,
    getLocale,
    markLedgerMutated,
    revokeAllCsvSessions,
    abortActiveTasks,
    runExclusiveDbLifecycle,
    getDbHealthStatus,
    broadcaster,
    assertProxyHealthyForOutbound,
    isNetworkAllowed,
    nowProvider,
    onSafeLog
  } = deps

  let weeklyBriefServicePromise: Promise<WeeklyBriefService> | null = null
  const getWeeklyBriefService = async (): Promise<WeeklyBriefService> => {
    if (!weeklyBriefServicePromise) {
      weeklyBriefServicePromise = import('../services/agent/weeklyBriefService').then(
        ({ WeeklyBriefService }) =>
          new WeeklyBriefService({
            securityDir: storagePaths.securityDir,
            getEngine: () => profileManager.getCurrentEngine(),
            getRepositories,
            getActiveProfile: () => profileManager.getActiveProfile(),
            getSyncOutboxWriter: () => {
              if (profileManager.isDemoSandboxActive()) return null
              const rt = getSyncRuntimeIfLoaded()
              return rt?.getBundle()?.outboxWriter ?? null
            },
            getUpcomingEarnings,
            getLocale,
            nowProvider
          })
      )
    }
    return weeklyBriefServicePromise
  }

  // -------------------------------------------------------------------------
  // 1. Deep Investment Analytics (Section A)
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.ANALYTICS_GET_TWRR_BENCHMARK_OVERLAY,
    {},
    async (payload): Promise<TwrrBenchmarkOverlayResponse> => {
      const parsed = getTwrrBenchmarkOverlaySchema.parse(payload ?? {}) ?? {}
      const repos = requireRepos()
      const engine = profileManager.getCurrentEngine()
      const settings = repos.portfolio.getSettings()
      const scope = parsed.scope ?? 'net_worth'
      const groupScopeKey = parsed.groupScopeKey ?? 'ALL'
      const benchmarkSymbol = parsed.benchmarkSymbol ?? '^GSPC'
      const fxAdjusted = parsed.fxAdjusted === true

      const v14 = await import('../../shared/engine/v14Analytics')
      const bmMeta =
        v14.CANONICAL_OVERLAY_BENCHMARKS.find((b) => b.symbol === benchmarkSymbol) ??
        v14.CANONICAL_OVERLAY_BENCHMARKS[0]

      const rawSnaps = engine
        ? engine.all<{
            snapshot_date: string
            net_worth_minor: number
            bod_external_cashflow_minor: number
            version: number
          }>(
            `SELECT snapshot_date, net_worth_minor, bod_external_cashflow_minor, version
             FROM portfolio_snapshots
             WHERE scope = ? AND group_scope_key = ?
             ORDER BY snapshot_date ASC, version ASC`,
            scope,
            groupScopeKey
          )
        : []

      const filteredSnaps = rawSnaps
        .filter((s) => (!parsed.startDate || s.snapshot_date >= parsed.startDate))
        .filter((s) => (!parsed.endDate || s.snapshot_date <= parsed.endDate))
        .map((s) => ({
          date: s.snapshot_date,
          closingNetWorthMinor: s.net_worth_minor,
          bodExternalCashflowMinor: s.bod_external_cashflow_minor,
          version: s.version
        }))

      const fxRates = repos.portfolio.getFxRates()
      const fxMap = new Map(fxRates.map((r) => [r.pair, r]))
      const bmFxMicros =
        bmMeta.currency === settings.baseCurrency
          ? FX_SCALE
          : (resolveFxRateMicros(bmMeta.currency, settings.baseCurrency, fxMap) ?? FX_SCALE)

      let benchmarkPoints: Array<{ date: string; closeScaled: number; fxToBaseMicros?: number | null }> = []
      let benchmarkSource: 'live_fetched' | 'cached_local' | 'degraded_offline' = 'cached_local'
      let degradedReason: string | null = null

      if (engine) {
        const bmRow = engine.get<{ id: string }>(
          'SELECT id FROM benchmark_definitions WHERE symbol = ? OR id = ? LIMIT 1',
          benchmarkSymbol,
          bmMeta.builtinId
        )
        if (bmRow) {
          const pts = engine.all<{ point_date: string; value_scaled: number }>(
            `SELECT point_date, value_scaled FROM benchmark_points
             WHERE benchmark_id = ?
             ORDER BY point_date ASC`,
            bmRow.id
          )
          benchmarkPoints = pts.map((p) => ({
            date: p.point_date,
            closeScaled: p.value_scaled,
            fxToBaseMicros: bmFxMicros
          }))
        }
      }

      const wantsOnline = parsed.refreshOnline === true || (parsed.refreshOnline !== false && benchmarkPoints.length < 5)
      if (wantsOnline && isNetworkAllowed() && process.env.VITEST !== 'true') {
        try {
          const { fetchPublicKline } = await import('../services/quotes/publicKlineService')
          const klineMarket: Market = benchmarkSymbol === '000300.SH' ? 'CN_A' : 'US'
          const klineRes = await fetchPublicKline(
            {
              symbol: benchmarkSymbol,
              market: klineMarket,
              interval: '1d',
              limit: 365
            },
            {
              sessionClient: quoteSessionClient,
              nowProvider
            }
          )
          if (klineRes.bars.length > 0) {
            benchmarkPoints = klineRes.bars.map((bar) => ({
              date: bar.timestamp.slice(0, 10),
              closeScaled: Math.round(bar.close * PRICE_SCALE),
              fxToBaseMicros: bmFxMicros
            }))
            benchmarkSource = 'live_fetched'
          }
        } catch {
          if (benchmarkPoints.length === 0) {
            benchmarkSource = 'degraded_offline'
            degradedReason = 'benchmark_feed_offline'
          }
        }
      } else if (benchmarkPoints.length === 0) {
        benchmarkSource = 'degraded_offline'
        degradedReason = 'no_cached_benchmark_points'
      }

      const overlay = v14.computeTwrrBenchmarkOverlay({
        baseCurrency: settings.baseCurrency,
        benchmarkSymbol,
        fxAdjusted,
        snapshots: filteredSnaps,
        benchmarkSeries: benchmarkPoints
      })

      // Compute MWRR (XIRR) vs TWRR Timing Gap from portfolio cashflows + opening/ending net worth
      const events = repos.portfolio.listEvents({ limit: 5000 })
      const startDate = filteredSnaps[0]?.date ?? null
      const endDate =
        filteredSnaps[filteredSnaps.length - 1]?.date ??
        getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
      const investorCashflows: Array<{ date: string; amountMinor: number }> = []
      if (startDate && filteredSnaps.length > 0 && filteredSnaps[0].closingNetWorthMinor > 0) {
        investorCashflows.push({
          date: startDate,
          amountMinor: -filteredSnaps[0].closingNetWorthMinor
        })
      }
      for (const item of events) {
        const ev = item.event
        if (ev.eventType !== 'DEPOSIT' && ev.eventType !== 'WITHDRAW') continue
        if (startDate && ev.eventDate <= startDate) continue
        if (endDate && ev.eventDate > endDate) continue
        for (const ce of item.cashEntries) {
          const amt = ce.amountDeltaMinor
          if (amt === 0) continue
          const fxMicros =
            ce.currency === settings.baseCurrency
              ? FX_SCALE
              : (ce.txFxRateMicros ??
                resolveFxRateMicros(ce.currency, settings.baseCurrency, fxMap) ??
                FX_SCALE)
          const baseAmt = convertMinorCurrency(
            Math.abs(amt),
            ce.currency,
            settings.baseCurrency,
            fxMicros
          )
          investorCashflows.push({
            date: ev.eventDate,
            amountMinor: ev.eventType === 'DEPOSIT' ? -baseAmt : baseAmt
          })
        }
      }
      const endingValueMinor =
        filteredSnaps.length > 0
          ? filteredSnaps[filteredSnaps.length - 1].closingNetWorthMinor
          : null

      const mwrr = v14.computeMwrrVsTwrrTimingGap({
        asOfDate: endDate,
        endingValueMinor,
        investorCashflows,
        twrSnapshots: filteredSnaps,
        trackingMode: 'transactions_full',
        hasCompleteExternalCashflowHistory: true
      })

      return {
        overlay,
        mwrr,
        benchmarkSource,
        degradedReason: degradedReason ?? overlay.degradedReason,
        benchmarkPointsCount: benchmarkPoints.length
      }
    }
  )

  register(
    IPC_CHANNELS.ANALYTICS_GET_THREE_FACTOR_ATTRIBUTION,
    {},
    async (payload): Promise<ThreeFactorAttributionResult> => {
      const parsed = getThreeFactorAttributionSchema.parse(payload ?? {}) ?? {}
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()
      const positions = repos.portfolio.listPositions({
        scope: parsed.scope ?? 'investment',
        groupScopeKey: parsed.groupScopeKey ?? 'ALL'
      })
      const fxRates = repos.portfolio.getFxRates()
      const fxMap = new Map(fxRates.map((r) => [r.pair, r]))
      const events = repos.portfolio.listEvents({ limit: 5000 })

      const divByAsset = new Map<string, { gross: number; tax: number; fxMicros: number }>()
      const feeByAsset = new Map<string, { fee: number; fxMicros: number }>()
      const buyFxByAsset = new Map<string, number>()

      for (const item of events) {
        const ev = item.event
        if (parsed.startDate && ev.eventDate < parsed.startDate) continue
        if (parsed.endDate && ev.eventDate > parsed.endDate) continue
        for (const pe of item.positionEntries) {
          const evFx =
            pe.currency === settings.baseCurrency
              ? FX_SCALE
              : (pe.txFxRateMicros ??
                resolveFxRateMicros(pe.currency, settings.baseCurrency, fxMap) ??
                FX_SCALE)
          if (
            (ev.eventType === 'BUY' || ev.eventType === 'OPENING_POSITION') &&
            !buyFxByAsset.has(pe.assetId)
          ) {
            buyFxByAsset.set(pe.assetId, evFx)
          }
          if (ev.eventType === 'DIVIDEND') {
            const prev = divByAsset.get(pe.assetId) ?? { gross: 0, tax: 0, fxMicros: evFx }
            prev.gross += Math.max(0, pe.grossAmountMinor)
            prev.tax += Math.max(0, pe.taxMinor)
            prev.fxMicros = evFx
            divByAsset.set(pe.assetId, prev)
          }
          if (pe.feeMinor > 0) {
            const prev = feeByAsset.get(pe.assetId) ?? { fee: 0, fxMicros: evFx }
            prev.fee += Math.max(0, pe.feeMinor)
            prev.fxMicros = evFx
            feeByAsset.set(pe.assetId, prev)
          }
        }
      }

      const v14 = await import('../../shared/engine/v14Analytics')
      const holdings = positions
        .filter((p) => p.quantityScaled > 0 && p.asset.assetClass !== 'liability')
        .map((pos) => {
          const endFx =
            pos.asset.currency === settings.baseCurrency
              ? FX_SCALE
              : (resolveFxRateMicros(pos.asset.currency, settings.baseCurrency, fxMap) ?? FX_SCALE)
          const startFx =
            pos.asset.currency === settings.baseCurrency
              ? FX_SCALE
              : (buyFxByAsset.get(pos.asset.id) ?? endFx)
          const startPriceScaled = pos.avgCostUnitPriceScaled ?? pos.marketPriceScaled ?? 0
          const endPriceScaled = pos.marketPriceScaled ?? startPriceScaled
          const div = divByAsset.get(pos.asset.id)
          const fee = feeByAsset.get(pos.asset.id)
          return {
            symbol: pos.asset.symbol,
            currency: pos.asset.currency,
            qtyScaled: pos.quantityScaled,
            startPriceScaled,
            endPriceScaled,
            startFxMicros: startFx,
            endFxMicros: endFx,
            dividendGrossNativeMinor: div?.gross ?? 0,
            dividendTaxNativeMinor: div?.tax ?? 0,
            dividendFxMicros: div?.fxMicros ?? endFx,
            feeNativeMinor: fee?.fee ?? 0,
            feeFxMicros: fee?.fxMicros ?? endFx
          }
        })

      return v14.computeThreeFactorAttribution({
        baseCurrency: settings.baseCurrency,
        holdings
      })
    }
  )

  register(
    IPC_CHANNELS.ANALYTICS_GET_DIVIDEND_CALENDAR_V14,
    {},
    async (payload): Promise<V14DividendCalendarResult> => {
      const parsed = getDividendCalendarV14Schema.parse(payload ?? {}) ?? {}
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()
      const asOfDate = parsed.asOfDate ?? getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
      const positions = repos.portfolio.listPositions({ scope: 'investment' })
      const events = repos.portfolio.listEvents({ limit: 5000 })
      const fxRates = repos.portfolio.getFxRates()
      const fxMap = new Map(fxRates.map((r) => [r.pair, r]))

      const fxRatesMicros: Record<string, number> = {
        [`${settings.baseCurrency}/${settings.baseCurrency}`]: FX_SCALE
      }
      for (const cur of ['USD', 'CNY', 'HKD', 'EUR', 'GBP', 'JPY', 'SGD', 'KRW'] as CurrencyCode[]) {
        if (cur === settings.baseCurrency) {
          fxRatesMicros[`${cur}/${settings.baseCurrency}`] = FX_SCALE
        } else {
          const rate = resolveFxRateMicros(cur, settings.baseCurrency, fxMap)
          if (rate !== null && rate > 0) {
            fxRatesMicros[`${cur}/${settings.baseCurrency}`] = rate
          }
        }
      }

      // Collect corporate action split factors per asset (preferring structured splitRatioMicros)
      const splitsByAsset = new Map<string, Array<{ date: string; ratioMicros: number }>>()
      for (const item of events) {
        if (item.event.eventType !== 'SPLIT') continue
        for (const pe of item.positionEntries) {
          let ratioMicros =
            typeof pe.splitRatioMicros === 'number' && pe.splitRatioMicros > 0
              ? pe.splitRatioMicros
              : 1_000_000
          if (ratioMicros === 1_000_000 && item.event.note) {
            const m = /(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)/.exec(item.event.note)
            if (m) {
              const num = Number(m[1])
              const den = Number(m[2])
              if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
                ratioMicros = Math.round((num / den) * 1_000_000)
              }
            }
          }
          const list = splitsByAsset.get(pe.assetId) ?? []
          list.push({ date: item.event.eventDate, ratioMicros })
          splitsByAsset.set(pe.assetId, list)
        }
      }

      // Query SQLite income_announcements table so seeded & user-entered dividend announcements are honored
      const engine = profileManager.getCurrentEngine()
      const dbAnnouncementsByAsset = new Map<
        string,
        Array<{
          id: string
          payDate: string
          perUnitGrossScaled: number | null
          estimatedTotalGrossMinor: number
          currency: CurrencyCode
          isSpecial: boolean
        }>
      >()
      if (engine && engine.isOpen()) {
        try {
          const rows = engine.all<{
            id: string
            asset_id: string
            pay_date: string
            per_unit_gross_scaled: number | null
            estimated_total_gross_minor: number
            currency: CurrencyCode
            is_special: number
          }>(
            `SELECT id, asset_id, pay_date, per_unit_gross_scaled, estimated_total_gross_minor, currency, is_special
             FROM income_announcements
             WHERE kind = 'dividend'
             ORDER BY pay_date ASC`
          )
          for (const row of rows) {
            const list = dbAnnouncementsByAsset.get(row.asset_id) ?? []
            list.push({
              id: row.id,
              payDate: row.pay_date,
              perUnitGrossScaled: row.per_unit_gross_scaled,
              estimatedTotalGrossMinor: row.estimated_total_gross_minor,
              currency: row.currency,
              isSpecial: row.is_special === 1
            })
            dbAnnouncementsByAsset.set(row.asset_id, list)
          }
        } catch {
          // Table absent in synthetic test DB -> non-fatal
        }
      }

      // Pre-sort events chronologically to reconstruct true pre-split holding qty at each dividend date
      const chronoEvents = [...events].sort((a, b) => {
        if (a.event.eventDate !== b.event.eventDate) {
          return a.event.eventDate.localeCompare(b.event.eventDate)
        }
        return (a.event.seqInDay ?? 0) - (b.event.seqInDay ?? 0)
      })
      const qtyDeltaEventsByAsset = new Map<string, Array<{ date: string; deltaScaled: bigint }>>()
      for (const item of chronoEvents) {
        for (const pe of item.positionEntries) {
          if (pe.quantityDeltaScaled === 0) continue
          const list = qtyDeltaEventsByAsset.get(pe.assetId) ?? []
          list.push({ date: item.event.eventDate, deltaScaled: BigInt(pe.quantityDeltaScaled) })
          qtyDeltaEventsByAsset.set(pe.assetId, list)
        }
      }

      const v14 = await import('../../shared/engine/v14Analytics')
      const holdings = positions
        .filter((p) => p.asset.assetClass !== 'liability')
        .map((pos) => {
          const assetDivs = events.filter(
            (item) =>
              item.event.eventType === 'DIVIDEND' &&
              item.positionEntries.some((pe) => pe.assetId === pos.asset.id)
          )
          const assetSplits = splitsByAsset.get(pos.asset.id) ?? []
          const assetQtyDeltas = qtyDeltaEventsByAsset.get(pos.asset.id) ?? []
          const trailingPayouts = assetDivs.map((item) => {
            const pe = item.positionEntries.find((x) => x.assetId === pos.asset.id)!
            let splitFactor = 1_000_000n
            for (const sp of assetSplits) {
              if (sp.date > item.event.eventDate) {
                splitFactor = mulDivHalfEven(splitFactor, BigInt(sp.ratioMicros), 1_000_000n)
              }
            }
            // Reconstruct historical pre-split share quantity at dividend eventDate
            let qtyAtDate = 0n
            for (const d of assetQtyDeltas) {
              if (d.date <= item.event.eventDate) {
                qtyAtDate += d.deltaScaled
              }
            }
            if (qtyAtDate <= 0n) {
              // Fallback: un-scale current post-split quantity by subsequent split factor so we NEVER double-adjust
              qtyAtDate =
                pos.quantityScaled > 0
                  ? mulDivHalfEven(BigInt(pos.quantityScaled), 1_000_000n, splitFactor > 0n ? splitFactor : 1_000_000n)
                  : BigInt(QTY_SCALE)
            }
            const noteStr = (item.event.note ?? '').toLowerCase()
            const isSpecial =
              item.event.isSpecialDistribution === true ||
              noteStr.includes('special') ||
              noteStr.includes('特别分红')
            return {
              id: item.event.id,
              eventDate: item.event.eventDate,
              grossMinor: Math.max(0, pe.grossAmountMinor),
              taxMinor: Math.max(0, pe.taxMinor),
              qtyAtEventScaled: Number(qtyAtDate > 0n ? qtyAtDate : BigInt(QTY_SCALE)),
              subsequentSplitFactorMicros: Number(splitFactor > 0n ? splitFactor : 1_000_000n),
              isSpecial
            }
          })

          // Merge SQLite `income_announcements` + optional `metadata_json.announcedDividends`
          const announcements: Array<{
            id: string
            payDate: string
            perUnitGrossScaled: number
            currency: CurrencyCode
            isSpecial: boolean
          }> = []
          const seenAnnIds = new Set<string>()
          for (const row of dbAnnouncementsByAsset.get(pos.asset.id) ?? []) {
            let perUnit = row.perUnitGrossScaled ?? 0
            if (perUnit <= 0 && row.estimatedTotalGrossMinor > 0 && pos.quantityScaled > 0) {
              // Convert estimatedTotalGrossMinor / currentQty into PRICE_SCALE (1e6) per-unit gross
              const minorFactor = BigInt(currencyMinorFactor(row.currency))
              perUnit = Number(
                mulDivHalfEven(
                  BigInt(row.estimatedTotalGrossMinor) * BigInt(PRICE_SCALE),
                  BigInt(QTY_SCALE),
                  BigInt(pos.quantityScaled) * minorFactor
                )
              )
            }
            if (perUnit > 0) {
              seenAnnIds.add(row.id)
              announcements.push({
                id: row.id,
                payDate: row.payDate,
                perUnitGrossScaled: perUnit,
                currency: row.currency,
                isSpecial: row.isSpecial
              })
            }
          }
          if (pos.asset.metadataJson) {
            try {
              const meta = JSON.parse(pos.asset.metadataJson) as {
                announcedDividends?: Array<{
                  id?: string
                  payDate?: string
                  perUnitGrossScaled?: number
                  currency?: CurrencyCode
                  isSpecial?: boolean
                }>
              }
              if (Array.isArray(meta.announcedDividends)) {
                for (let idx = 0; idx < meta.announcedDividends.length; idx += 1) {
                  const a = meta.announcedDividends[idx]
                  if (typeof a.payDate !== 'string' || typeof a.perUnitGrossScaled !== 'number') {
                    continue
                  }
                  const annId = a.id ?? `${pos.asset.id}-ann-${idx}`
                  if (seenAnnIds.has(annId)) continue
                  seenAnnIds.add(annId)
                  announcements.push({
                    id: annId,
                    payDate: a.payDate,
                    perUnitGrossScaled: a.perUnitGrossScaled,
                    currency: a.currency ?? pos.asset.currency,
                    isSpecial: a.isSpecial === true
                  })
                }
              }
            } catch {
              // ignore invalid metadata
            }
          }

          return {
            assetId: pos.asset.id,
            symbol: pos.asset.symbol,
            currency: pos.asset.currency,
            currentQtyScaled: pos.quantityScaled,
            costBasisMinor: pos.costBasisMinor,
            taxWithholdingBps: defaultMarketTaxBps(
              pos.asset.market,
              parsed.defaultTaxPreset,
              parsed.customTaxRateBps
            ),
            trailingPayouts,
            announcements
          }
        })

      return v14.computeDividendCalendarAndYocV14({
        asOfDate,
        baseCurrency: settings.baseCurrency,
        fxRatesMicros,
        holdings
      })
    }
  )

  register(
    IPC_CHANNELS.ANALYTICS_RUN_WHAT_IF_STRESS,
    {},
    async (payload): Promise<V14StressTestResult> => {
      const parsed = runWhatIfStressSchema.parse(payload)
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()
      const todayIso = getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
      const scope = parsed.scope ?? 'net_worth'
      const groupScopeKey = parsed.groupScopeKey ?? 'ALL'

      const summary = repos.portfolio.getOverview({ scope, groupScopeKey })
      const positions = repos.portfolio.listPositions({ scope, groupScopeKey })
      const cashBalances = repos.portfolio.listCashBalances()
      const fxRates = repos.portfolio.getFxRates()
      const fxMap = new Map(fxRates.map((r) => [r.pair, r]))
      const cashMetrics = repos.obligations.getCashMetrics(
        todayIso,
        settings.obligationReserveWindowDays
      )

      const holdings = positions
        .filter((p) => p.quantityScaled > 0 && p.asset.assetClass !== 'liability')
        .map((p) => ({
          symbol: p.asset.symbol,
          market: p.asset.market,
          assetClass: p.asset.assetClass,
          currency: p.asset.currency,
          currentValueBaseMinor: Math.max(0, p.marketValueBaseMinor ?? p.costBasisBaseMinor)
        }))

      const cashBuckets = cashBalances.map((cb) => {
        const fx =
          cb.currency === settings.baseCurrency
            ? FX_SCALE
            : (resolveFxRateMicros(cb.currency, settings.baseCurrency, fxMap) ?? FX_SCALE)
        return {
          currency: cb.currency,
          availableBaseMinor: Math.max(
            0,
            convertMinorCurrency(cb.availableMinor, cb.currency, settings.baseCurrency, fx)
          ),
          frozenBaseMinor: Math.max(
            0,
            convertMinorCurrency(cb.frozenMinor, cb.currency, settings.baseCurrency, fx)
          )
        }
      })

      const v14 = await import('../../shared/engine/v14Analytics')
      return v14.runMultiFactorStressTestV14({
        baseCurrency: settings.baseCurrency,
        liabilitiesBaseMinor: Math.max(0, summary.totalLiabilitiesBaseMinor),
        mandatoryReservedBaseMinor: Math.max(0, cashMetrics.totalMandatoryReservedBaseMinor),
        holdings,
        cashBuckets,
        scenario: parsed.scenario
      })
    }
  )

  register(
    IPC_CHANNELS.ANALYTICS_SIMULATE_LUMP_SUM_VS_DCA,
    {},
    async (payload): Promise<LumpSumVsDcaResult> => {
      const parsed = simulateLumpSumVsDcaSchema.parse(payload)
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()

      let buckets = parsed.buckets
      if (!buckets || buckets.length === 0) {
        const positions = repos.portfolio.listPositions({
          scope: parsed.scope ?? 'investment',
          groupScopeKey: parsed.groupScopeKey ?? 'ALL'
        })
        const byClass = new Map<string, number>()
        for (const p of positions) {
          if (p.quantityScaled <= 0 || p.asset.assetClass === 'liability') continue
          const mv = Math.max(0, p.marketValueBaseMinor ?? p.costBasisBaseMinor)
          byClass.set(p.asset.assetClass, (byClass.get(p.asset.assetClass) ?? 0) + mv)
        }
        const keys = Array.from(byClass.keys())
        if (keys.length === 0) {
          buckets = [{ bucketId: 'core_equity', currentValueBaseMinor: 0, targetWeightBps: 10_000 }]
        } else {
          const perWeight = Math.floor(10_000 / keys.length)
          let rem = 10_000 - perWeight * keys.length
          buckets = keys.map((k) => {
            const extra = rem > 0 ? 1 : 0
            if (rem > 0) rem -= 1
            return {
              bucketId: k,
              currentValueBaseMinor: byClass.get(k) ?? 0,
              targetWeightBps: perWeight + extra
            }
          })
        }
      }

      const v14 = await import('../../shared/engine/v14Analytics')
      return v14.simulateLumpSumVsDcaConvergence({
        baseCurrency: settings.baseCurrency,
        deployAmountBaseMinor: parsed.deployAmountBaseMinor,
        monthsN: parsed.monthsN,
        feeBps: parsed.feeBps ?? 0,
        cashMonthlyReturnBps: parsed.cashMonthlyReturnBps ?? 0,
        buckets,
        monthlyReturnBpsByBucket: parsed.monthlyReturnBpsByBucket
      })
    }
  )

  // -------------------------------------------------------------------------
  // 2. AI Smart Steward (Direct API Key, Patrol Brief, NL Quick Entry)
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.AGENT_SAVE_DIRECT_API_KEY_CONFIG,
    { allowWhenDbUnhealthy: true },
    (payload): LocalAgentConfigRecord => {
      const parsed = saveDirectApiKeyConfigSchema.parse(payload)
      const res = getLocalAgentService().saveDirectApiKeyConfig(parsed)
      onSafeLog?.('agent_direct_api_key_saved', res.apiKeyProtocol ?? 'openai_compatible')
      return res
    }
  )

  register(
    IPC_CHANNELS.AGENT_CLEAR_DIRECT_API_KEY,
    { allowWhenDbUnhealthy: true },
    (): LocalAgentConfigRecord => {
      const res = getLocalAgentService().clearDirectApiKey()
      onSafeLog?.('agent_direct_api_key_cleared', 'ok')
      return res
    }
  )

  register(
    IPC_CHANNELS.AGENT_TEST_DIRECT_API_KEY,
    { allowWhenDbUnhealthy: true },
    async (): Promise<DirectApiKeyTestIpcResult> => {
      assertProxyHealthyForOutbound('Direct API Key Test')
      const res = await getLocalAgentService().testDirectApiKeyConnection()
      onSafeLog?.('agent_direct_api_key_test', res.ok ? 'ok' : (res.errorCode ?? 'failed'))
      return res
    }
  )

  register(
    IPC_CHANNELS.AGENT_GET_PATROL_SCHEDULE,
    { allowWhenDbUnhealthy: true },
    async (): Promise<WeeklyPatrolScheduleIpcConfig> => {
      const svc = await getWeeklyBriefService()
      return svc.getSchedule()
    }
  )

  register(
    IPC_CHANNELS.AGENT_UPDATE_PATROL_SCHEDULE,
    { allowWhenDbUnhealthy: true },
    async (payload): Promise<WeeklyPatrolScheduleIpcConfig> => {
      const parsed = updateWeeklyPatrolScheduleSchema.parse(payload)
      const svc = await getWeeklyBriefService()
      return svc.updateSchedule(parsed)
    }
  )

  register(
    IPC_CHANNELS.AGENT_RUN_WEEKLY_PATROL_NOW,
    { mutatesDb: true },
    async (payload): Promise<RunWeeklyPatrolNowIpcResult> => {
      const parsed = runWeeklyPatrolNowSchema.parse(payload ?? {}) ?? {}
      const svc = await getWeeklyBriefService()
      const res = svc.runPatrolNow({
        locale: parsed.locale ?? getLocale(),
        emitToSync: parsed.emitToSync !== false && !profileManager.isDemoSandboxActive()
      })
      if (res.syncedOpId) {
        markLedgerMutated()
      }
      onSafeLog?.('agent_weekly_patrol_run', res.syncedOpId ? 'synced' : 'local')
      return res
    }
  )

  register(
    IPC_CHANNELS.AGENT_LIST_WEEKLY_BRIEFS,
    { allowWhenDbUnhealthy: true },
    async (): Promise<AiWeeklyBriefV1[]> => {
      const svc = await getWeeklyBriefService()
      return svc.listBriefs()
    }
  )

  register(
    IPC_CHANNELS.AGENT_PARSE_NL_QUICK_ENTRY,
    {},
    async (payload): Promise<ParseNlQuickEntryIpcResult> => {
      const parsed = parseNlQuickEntrySchema.parse(payload)
      const repos = getRepositories()
      const settings = repos?.portfolio.getSettings()
      const defaultCurrency = parsed.defaultCurrency ?? settings?.baseCurrency ?? 'CNY'
      const referenceDate =
        parsed.referenceDate ?? getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')

      const [{ parseNaturalLanguageActions }, nlQuick] = await Promise.all([
        import('../../shared/engine/nlActionParser'),
        import('../../shared/engine/nlQuickEntry')
      ])

      const ruleParsed = parseNaturalLanguageActions(parsed.rawText, {
        referenceDate,
        defaultCurrency
      })
      const ruleDrafts = ruleParsed.drafts
        .map((d) => nlQuick.convertRuleDraftToNlQuickEntryV1(d, referenceDate, defaultCurrency))
        .filter((d): d is NonNullable<typeof d> => d !== null)
      const warnings = [...ruleParsed.warnings]

      if (parsed.useAiAssist && (ruleDrafts.length === 0 || ruleDrafts.some((d) => d.validationErrors.length > 0))) {
        const agentSvc = getLocalAgentService()
        if (typeof agentSvc.runAuxiliaryPrompt === 'function' && isNetworkAllowed()) {
          try {
            const aux = await agentSvc.runAuxiliaryPrompt({
              systemPrompt:
                'Parse the bookkeeping sentence strictly into JSON matching nl_quick_entry_draft_v1 (array or single object with eventType, eventDate YYYY-MM-DD, symbol, market, currency, quantityStr, unitPriceStr, grossAmountStr, feeStr, taxStr, note, confidence). Return JSON ONLY.',
              userPrompt: `Reference date: ${referenceDate}, default currency: ${defaultCurrency}\nInput: ${parsed.rawText}`,
              jsonMode: true,
              maxTokens: 768
            })
            const aiParsed = nlQuick.parseAiNlQuickEntryResponse(aux.text)
            if (aiParsed.drafts.length > 0) {
              return {
                drafts: aiParsed.drafts,
                source: 'ai_assisted',
                warnings: aiParsed.parseError ? [...warnings, aiParsed.parseError] : warnings,
                requiresConfirmation: true
              }
            }
            if (aiParsed.parseError) warnings.push(aiParsed.parseError)
          } catch {
            warnings.push('AI_ASSIST_UNAVAILABLE_FALLBACK_TO_OFFLINE_RULES')
          }
        }
      }

      return {
        drafts: ruleDrafts,
        source: 'rule_parser',
        warnings,
        requiresConfirmation: true
      }
    }
  )

  register(
    IPC_CHANNELS.AGENT_CONFIRM_NL_QUICK_ENTRY,
    { mutatesDb: true },
    async (payload, ctx): Promise<ConfirmNlQuickEntryDraftIpcResult> => {
      const parsed = confirmNlQuickEntryDraftSchema.parse(payload)
      ctx.assertStillAuthorized()
      const repos = requireRepos()
      const { validateNlQuickEntryDraftV1 } = await import('../../shared/engine/nlQuickEntry')
      const validated = validateNlQuickEntryDraftV1(parsed.draft, parsed.draft.draftId, parsed.draft.source)
      if (validated.validationErrors.length > 0) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          `NL quick entry draft failed MoneyMath validation: ${validated.validationErrors.join(', ')}`
        )
      }

      if (validated.eventType === 'BUY' || validated.eventType === 'SELL') {
        if (!validated.symbol) {
          throw new GuardIpcError('VALIDATION_ERROR', 'Symbol is required for trade confirmation')
        }
        const qtyBig = validated.quantityStr
          ? parseDecimalToScaledBigIntStrict(validated.quantityStr, QTY_DECIMALS, 'quantity')
          : 0n
        const priceScaled = validated.unitPriceStr ? parseStrictScaledPrice(validated.unitPriceStr) : 0
        if (qtyBig <= 0n || priceScaled <= 0) {
          throw new GuardIpcError('VALIDATION_ERROR', 'Positive quantity and unit price are required')
        }
        const feeMinor = validated.feeStr ? parseStrictMinorUnits(validated.feeStr, validated.currency) : 0
        const taxMinor = validated.taxStr ? parseStrictMinorUnits(validated.taxStr, validated.currency) : 0
        const grossAmountMinor = validated.grossAmountStr
          ? parseStrictMinorUnits(validated.grossAmountStr, validated.currency)
          : calcGrossMinor(Number(qtyBig), priceScaled, validated.currency)

        const market: Market =
          parsed.market ??
          validated.market ??
          (validated.currency === 'USD' ? 'US' : validated.currency === 'HKD' ? 'HK' : 'CN_A')

        // Find or create asset under the chosen account
        const existingAsset = repos.portfolio
          .listAssets({ includeArchived: false })
          .find(
            (a) =>
              a.accountId === parsed.accountId &&
              a.symbol.toUpperCase() === validated.symbol!.toUpperCase() &&
              a.market === market
          )
        const account = repos.portfolio
          .listAccounts({ includeArchived: true })
          .find((a) => a.id === parsed.accountId)
        if (!account) {
          throw new GuardIpcError('NOT_FOUND', 'Target account not found')
        }
        const asset =
          existingAsset ??
          repos.portfolio.upsertAsset({
            symbol: validated.symbol,
            market,
            assetClass: market === 'US' ? 'equity_us' : market === 'HK' ? 'equity_hk' : 'equity_cn',
            name: parsed.name ?? validated.symbol,
            currency: validated.currency,
            priceUnit: 'share',
            quoteMode: 'auto',
            trackingMode: 'ledger',
            includeInInvestment: true,
            accountId: account.id,
            groupId: account.groupId
          })

        const created = repos.portfolio.recordTrade({
          eventType: validated.eventType,
          accountId: account.id,
          assetId: asset.id,
          eventDate: validated.eventDate,
          quantityScaled: Number(qtyBig),
          unitPriceScaled: priceScaled,
          grossAmountMinor,
          feeMinor,
          taxMinor,
          currency: validated.currency,
          note: validated.note ?? undefined,
          linkCashAccount: parsed.linkCashAccount ?? false,
          cashAccountId: parsed.cashAccountId ?? undefined
        })
        markLedgerMutated()
        return { committed: true, eventId: created.event.id, eventType: validated.eventType }
      }

      const amountMinor = validated.grossAmountStr
        ? parseStrictMinorUnits(validated.grossAmountStr, validated.currency)
        : 0
      if (amountMinor <= 0) {
        throw new GuardIpcError('VALIDATION_ERROR', 'Positive amount is required')
      }
      const taxMinor = validated.taxStr ? parseStrictMinorUnits(validated.taxStr, validated.currency) : 0
      const feeMinor = validated.feeStr ? parseStrictMinorUnits(validated.feeStr, validated.currency) : 0

      if (validated.eventType === 'DIVIDEND') {
        const asset = validated.symbol
          ? repos.portfolio
              .listAssets({ includeArchived: false })
              .find((a) => a.symbol.toUpperCase() === validated.symbol!.toUpperCase())
          : undefined
        if (!asset) {
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            'DIVIDEND requires a matching existing asset symbol; refusing to misclassify as DEPOSIT'
          )
        }
        const ev = repos.portfolio.recordTrade({
          eventType: 'DIVIDEND',
          accountId: parsed.accountId,
          assetId: asset.id,
          eventDate: validated.eventDate,
          grossAmountMinor: amountMinor,
          taxMinor,
          feeMinor,
          currency: validated.currency,
          linkCashAccount: parsed.linkCashAccount ?? true,
          cashAccountId: parsed.cashAccountId ?? parsed.accountId,
          note: validated.note ?? undefined
        })
        markLedgerMutated()
        return { committed: true, eventId: ev.event.id, eventType: 'DIVIDEND' }
      }

      if (validated.eventType === 'TRANSFER_INTERNAL') {
        const targetAccId = parsed.targetAccountId ?? parsed.cashAccountId
        if (!targetAccId || targetAccId === parsed.accountId) {
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            'TRANSFER_INTERNAL requires a distinct target account (targetAccountId != accountId)'
          )
        }
        const ev = repos.portfolio.recordTrade({
          eventType: 'TRANSFER_INTERNAL',
          accountId: parsed.accountId,
          targetAccountId: targetAccId,
          eventDate: validated.eventDate,
          grossAmountMinor: amountMinor,
          feeMinor,
          taxMinor,
          currency: validated.currency,
          linkCashAccount: true,
          note: validated.note ?? undefined
        })
        markLedgerMutated()
        return { committed: true, eventId: ev.event.id, eventType: 'TRANSFER_INTERNAL' }
      }

      if (
        validated.eventType !== 'DEPOSIT' &&
        validated.eventType !== 'WITHDRAW' &&
        validated.eventType !== 'FEE' &&
        validated.eventType !== 'INTEREST'
      ) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          `Unsupported NL quick-entry cash event type: ${validated.eventType}`
        )
      }
      const ev = repos.portfolio.recordTrade({
        eventType: validated.eventType,
        accountId: parsed.accountId,
        eventDate: validated.eventDate,
        grossAmountMinor: amountMinor,
        feeMinor,
        taxMinor,
        currency: validated.currency,
        linkCashAccount: true,
        cashAccountId: parsed.cashAccountId ?? parsed.accountId,
        note: validated.note ?? undefined
      })
      markLedgerMutated()
      return { committed: true, eventId: ev.event.id, eventType: validated.eventType }
    }
  )

  // -------------------------------------------------------------------------
  // 3. Physically Isolated Demo Sandbox Mode (Section C)
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.DEMO_GET_STATUS,
    { allowWhenDbUnhealthy: true, allowWhileLocked: true, allowStaleContext: true },
    (): DemoSandboxStatusIpc => profileManager.getDemoSandboxStatus()
  )

  register(
    IPC_CHANNELS.DEMO_ENTER,
    { isLifecycleOp: true, allowWhenDbUnhealthy: true, allowLedgerGenerationChange: true },
    async (payload): Promise<DemoSandboxTransitionIpcResult> => {
      const parsed = enterDemoSandboxSchema.parse(payload ?? {}) ?? {}
      return runExclusiveDbLifecycle(async () => {
        abortActiveTasks()
        revokeAllCsvSessions()
        const openRes = profileManager.enterDemoSandbox({
          locale: parsed.locale ?? getLocale(),
          demoAnchorDate: parsed.demoAnchorDate ?? getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
        })
        guard.setDbHealth(openRes.health.state)
        if (openRes.health.state === 'healthy') {
          guard.releaseWriteGate()
        } else {
          guard.freezeReadOnly()
        }
        getSyncRuntimeIfLoaded()?.onDatabaseContextChanged()
        rebuildRepositories()
        const nextGen = guard.bumpLedgerGeneration()
        broadcaster.sendDbHealthChanged(getDbHealthStatus())
        onSafeLog?.('demo_sandbox_entered', openRes.health.state)
        return {
          status: profileManager.getDemoSandboxStatus(),
          ledgerGeneration: nextGen
        }
      })
    }
  )

  register(
    IPC_CHANNELS.DEMO_EXIT,
    { isLifecycleOp: true, allowWhenDbUnhealthy: true, allowLedgerGenerationChange: true },
    async (): Promise<DemoSandboxTransitionIpcResult> => {
      return runExclusiveDbLifecycle(async () => {
        abortActiveTasks()
        revokeAllCsvSessions()
        const exitRes = profileManager.exitDemoSandbox({
          locale: getLocale()
        })
        guard.setDbHealth(exitRes.openResult.health.state)
        if (exitRes.openResult.health.state === 'healthy') {
          guard.releaseWriteGate()
        } else {
          guard.freezeReadOnly()
        }
        getSyncRuntimeIfLoaded()?.onDatabaseContextChanged()
        rebuildRepositories()
        const nextGen = guard.bumpLedgerGeneration()
        broadcaster.sendDbHealthChanged(getDbHealthStatus())
        onSafeLog?.('demo_sandbox_exited', exitRes.openResult.health.state)
        return {
          status: profileManager.getDemoSandboxStatus(),
          ledgerGeneration: nextGen
        }
      })
    }
  )

  register(
    IPC_CHANNELS.DEMO_RESET,
    { isLifecycleOp: true, allowWhenDbUnhealthy: true, allowLedgerGenerationChange: true },
    async (payload): Promise<DemoSandboxTransitionIpcResult> => {
      const parsed = enterDemoSandboxSchema.parse(payload ?? {}) ?? {}
      return runExclusiveDbLifecycle(async () => {
        abortActiveTasks()
        revokeAllCsvSessions()
        const openRes = profileManager.resetDemoSandbox({
          locale: parsed.locale ?? getLocale(),
          demoAnchorDate: parsed.demoAnchorDate ?? getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
        })
        guard.setDbHealth(openRes.health.state)
        if (openRes.health.state === 'healthy') {
          guard.releaseWriteGate()
        } else {
          guard.freezeReadOnly()
        }
        getSyncRuntimeIfLoaded()?.onDatabaseContextChanged()
        rebuildRepositories()
        const nextGen = guard.bumpLedgerGeneration()
        broadcaster.sendDbHealthChanged(getDbHealthStatus())
        onSafeLog?.('demo_sandbox_reset', openRes.health.state)
        return {
          status: profileManager.getDemoSandboxStatus(),
          ledgerGeneration: nextGen
        }
      })
    }
  )

  // -------------------------------------------------------------------------
  // 4. CSV Sample Templates & Custom Strategy Tags / Goal Buckets (Section D)
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.IMPORT_GET_SAMPLE_CSV,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    async (payload): Promise<GetImportSampleCsvIpcResult> => {
      const parsed = getImportSampleCsvSchema.parse(payload)
      const { generateImportSampleCsv } = await import('../../shared/engine/importPresets')
      const res = generateImportSampleCsv(parsed.presetId)
      return {
        presetId: parsed.presetId,
        fileName: res.fileName,
        csvContent: res.csvText,
        description: res.notes
      }
    }
  )

  register(
    IPC_CHANNELS.PORTFOLIO_LIST_STRATEGY_TAGS,
    {},
    async (payload): Promise<StrategyTagsOverviewResult> => {
      const parsed = listStrategyTagsSchema.parse(payload ?? {}) ?? {}
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()
      const positions = repos.portfolio.listPositions({
        scope: parsed.scope ?? 'investment',
        groupScopeKey: parsed.groupScopeKey ?? 'ALL'
      })
      const customTags = readCustomStrategyTags(profileManager.getCurrentEngine())
      const { computeStrategyTagsSummary } = await import('../../shared/engine/strategyTags')
      return computeStrategyTagsSummary({
        baseCurrency: settings.baseCurrency,
        positions,
        customTags,
        locale: getLocale()
      })
    }
  )

  register(
    IPC_CHANNELS.PORTFOLIO_SET_ASSET_STRATEGY_TAGS,
    { mutatesDb: true },
    async (payload, ctx): Promise<SetAssetStrategyTagsIpcResult> => {
      const parsed = setAssetStrategyTagsSchema.parse(payload)
      ctx.assertStillAuthorized()
      const engine = profileManager.getCurrentEngine()
      if (!engine || !engine.isOpen()) {
        throw new GuardIpcError('DB_ENGINE_UNAVAILABLE', 'Database is not open')
      }
      const existing = engine.get<{ id: string; metadata_json: string | null }>(
        'SELECT id, metadata_json FROM assets WHERE id = ?',
        parsed.assetId
      )
      if (!existing) {
        throw new GuardIpcError('NOT_FOUND', 'Asset not found')
      }
      const { extractAssetStrategyTags, mergeAssetStrategyTagsIntoMetadata } = await import(
        '../../shared/engine/strategyTags'
      )
      const nextJson = mergeAssetStrategyTagsIntoMetadata(existing.metadata_json, {
        strategyTags: parsed.strategyTags,
        goalBucket: parsed.goalBucket
      })
      engine.run(
        'UPDATE assets SET metadata_json = ? WHERE id = ?',
        nextJson,
        parsed.assetId
      )
      getRepositories()?.portfolio.invalidateReadCache()
      markLedgerMutated()
      const normalized = extractAssetStrategyTags(nextJson)
      return {
        assetId: parsed.assetId,
        strategyTags: normalized.strategyTags,
        goalBucket: normalized.goalBucket
      }
    }
  )

  register(
    IPC_CHANNELS.PORTFOLIO_UPSERT_CUSTOM_STRATEGY_TAG,
    { mutatesDb: true },
    async (payload, ctx): Promise<StrategyTagDefinition[]> => {
      const parsed = upsertCustomStrategyTagSchema.parse(payload)
      ctx.assertStillAuthorized()
      const engine = profileManager.getCurrentEngine()
      if (!engine || !engine.isOpen()) {
        throw new GuardIpcError('DB_ENGINE_UNAVAILABLE', 'Database is not open')
      }
      const existing = readCustomStrategyTags(engine)
      const id =
        parsed.id?.trim() ||
        `custom_${crypto.randomBytes(4).toString('hex')}`
      const nextTag: StrategyTagDefinition = {
        id,
        nameZh: parsed.nameZh,
        nameEn: parsed.nameEn,
        kind: parsed.kind ?? 'strategy',
        color: parsed.color ?? '#0F766E',
        isBuiltin: false
      }
      const filtered = existing.filter((t) => t.id !== id)
      const nextList = [...filtered, nextTag].slice(0, 40)
      writeCustomStrategyTags(engine, nextList, nowProvider().toISOString())
      const { BUILTIN_STRATEGY_TAGS } = await import('../../shared/engine/strategyTags')
      return [...BUILTIN_STRATEGY_TAGS, ...nextList]
    }
  )

  register(
    IPC_CHANNELS.PORTFOLIO_DELETE_CUSTOM_STRATEGY_TAG,
    { mutatesDb: true },
    async (payload, ctx): Promise<StrategyTagDefinition[]> => {
      const parsed = deleteCustomStrategyTagSchema.parse(payload)
      ctx.assertStillAuthorized()
      const engine = profileManager.getCurrentEngine()
      if (!engine || !engine.isOpen()) {
        throw new GuardIpcError('DB_ENGINE_UNAVAILABLE', 'Database is not open')
      }
      const existing = readCustomStrategyTags(engine)
      const nextList = existing.filter((t) => t.id !== parsed.tagId)
      writeCustomStrategyTags(engine, nextList, nowProvider().toISOString())
      const { BUILTIN_STRATEGY_TAGS } = await import('../../shared/engine/strategyTags')
      return [...BUILTIN_STRATEGY_TAGS, ...nextList]
    }
  )

  // -------------------------------------------------------------------------
  // 5. Lower-Friction Encrypted Sync (S3-Compatible + Cloud Drive Auto-Detect)
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.SYNC_V1_GET_S3_CONFIG,
    { allowWhenDbUnhealthy: true, sensitive: false },
    async (): Promise<DesktopS3ConfigIpcRecord> => (await getSyncRuntime()).getS3Config()
  )

  register(
    IPC_CHANNELS.SYNC_V1_SAVE_S3_CONFIG,
    { allowWhenDbUnhealthy: true },
    async (payload): Promise<DesktopS3ConfigIpcRecord> => {
      const parsed = saveDesktopS3ConfigSchema.parse(payload)
      const rt = await getSyncRuntime()
      const res = rt.saveS3Config(parsed)
      onSafeLog?.('sync_s3_config_saved', res.enabled ? 'enabled' : 'disabled')
      return res
    }
  )

  register(
    IPC_CHANNELS.SYNC_V1_CLEAR_S3_CONFIG,
    { allowWhenDbUnhealthy: true },
    async (): Promise<DesktopS3ConfigIpcRecord> => {
      const rt = await getSyncRuntime()
      const res = rt.clearS3Config()
      onSafeLog?.('sync_s3_config_cleared', 'ok')
      return res
    }
  )

  register(
    IPC_CHANNELS.SYNC_V1_TEST_S3_CONNECTION,
    { allowWhenDbUnhealthy: true },
    async (): Promise<TestSyncConnectionResult> => {
      assertProxyHealthyForOutbound('S3 Sync Test')
      const rt = await getSyncRuntime()
      return rt.testS3Connection()
    }
  )

  register(
    IPC_CHANNELS.SYNC_DETECT_CLOUD_FOLDERS,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    async (): Promise<DetectedCloudFolderIpcItem[]> => {
      const { detectLocalCloudFolders } = await import('../services/sync/cloudDriveDetector')
      return detectLocalCloudFolders()
    }
  )

  let snapshotOverwriteServicePromise: Promise<
    import('../services/sync/snapshotOverwriteService').SnapshotOverwriteService
  > | null = null
  const getSnapshotOverwriteService = async () => {
    if (!snapshotOverwriteServicePromise) {
      snapshotOverwriteServicePromise = import('../services/sync/snapshotOverwriteService').then(
        ({ SnapshotOverwriteService, readBoundBrokerApiAccountIdsFromSecurityDir }) =>
          new SnapshotOverwriteService({
            getEngine: () => profileManager.getCurrentEngine(),
            isDemoMode: () => profileManager.isDemoSandboxActive(),
            backupsDir: storagePaths.backupsDir,
            getExtraBrokerAccountIds: () =>
              readBoundBrokerApiAccountIdsFromSecurityDir(storagePaths.securityDir),
            nowProvider,
            onAfterLocalOverwrite: () => {
              rebuildRepositories()
              markLedgerMutated()
            }
          })
      )
    }
    return snapshotOverwriteServicePromise
  }

  const mapSnapshotOverwriteError = (err: unknown): never => {
    const code = (err as { code?: string })?.code
    const msg = err instanceof Error ? err.message : String(err)
    if (code === 'DEMO_MODE_SYNC_BLOCKED') {
      throw new GuardIpcError('DEMO_MODE_SYNC_BLOCKED', msg)
    }
    if (code === 'OVERWRITE_CONFIRMATION_REQUIRED') {
      throw new GuardIpcError('OVERWRITE_CONFIRMATION_REQUIRED', msg)
    }
    if (code === 'INVALID_PREVIEW_TOKEN') {
      throw new GuardIpcError('INVALID_PREVIEW_TOKEN', msg)
    }
    if (code === 'NOT_FOUND') {
      throw new GuardIpcError('NOT_FOUND', msg)
    }
    if (code === 'DECRYPT_FAILED' || code === 'CORRUPTED_SNAPSHOT') {
      throw new GuardIpcError('CORRUPTED_BACKUP', msg)
    }
    if (code === 'VALIDATION_ERROR') {
      throw new GuardIpcError('VALIDATION_ERROR', msg)
    }
    throw err
  }

  register(
    IPC_CHANNELS.SYNC_V1_GET_OVERWRITE_POLICY,
    { allowWhenDbUnhealthy: true, allowStaleContext: true },
    async (): Promise<SyncOverwritePolicySummaryIpc> => {
      const svc = await getSnapshotOverwriteService()
      return svc.getPolicySummary()
    }
  )

  register(
    IPC_CHANNELS.SYNC_V1_PREVIEW_OVERWRITE_SYNC,
    { allowWhenDbUnhealthy: false },
    async (payload, ctx): Promise<SyncOverwritePreviewIpcResult> => {
      const parsed = previewOverwriteSyncSchema.parse(payload)
      ctx.assertStillAuthorized()
      const svc = await getSnapshotOverwriteService()
      try {
        return svc.previewOverwriteSync({
          ...parsed,
          locale: parsed.locale ?? getLocale()
        })
      } catch (err) {
        return mapSnapshotOverwriteError(err)
      }
    }
  )

  register(
    IPC_CHANNELS.SYNC_V1_EXECUTE_OVERWRITE_SYNC,
    { mutatesDb: true },
    async (payload, ctx): Promise<SyncOverwriteExecutionIpcResult> => {
      const parsed = executeOverwriteSyncSchema.parse(payload)
      ctx.assertStillAuthorized()
      const svc = await getSnapshotOverwriteService()
      try {
        const res = svc.executeOverwriteSync({
          ...parsed,
          locale: parsed.locale ?? getLocale()
        })
        onSafeLog?.('sync_overwrite_executed', `${res.direction}:broker_preserved=${res.preservedBrokerApiAccountCount}`)
        return res
      } catch (err) {
        return mapSnapshotOverwriteError(err)
      }
    }
  )

  return {
    getWeeklyBriefService
  }
}
