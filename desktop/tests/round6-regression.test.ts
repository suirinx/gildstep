// Round 6 Wave 1 Comprehensive Backend Regression Suite (R6-01 .. R6-29 + Addendums #144 & #145).
// Verifies EVERY truthfulness, sync, SIP, risk backtest, market feed, calendar, disclosure,
// QDII quota, watchlist, privacy canary, IPC parity (396), and passive index-equivalence invariant.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SEC_EDGAR_USER_AGENT } from '../src/main/appVersion'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { createRepositories, type RepositoryWriteGate } from '../src/main/db/repositories'
import { MarketAlertsRepository } from '../src/main/db/repositories/marketAlertsRepo'
import { MarketWatchlistRepository } from '../src/main/db/repositories/marketWatchlistRepo'
import { META_KEYS } from '../src/main/db/schema'
import {
  GILDSTEP_MARKET_CHANNELS,
  type IpcRegisterFn
} from '../src/main/ipc/registerIpc'
import { IPC_CHANNELS } from '../src/shared/types/ipc'
import { SYNC_V1_CHANNELS } from '../src/main/ipc/syncRuntimeBridge'
import {
  LEGACY_PREF_KEY_SOCIAL_KEYS_ENC,
  cleanupLegacySocialProviderKeys,
  registerRound5IpcHandlers,
  validateSafePublicExternalUrl
} from '../src/main/ipc/registerRound5Ipc'
import type { SecurityGuard } from '../src/main/security/guard'
import {
  DisclosureDirectoryService,
  FLAGSHIP_13F_INSTITUTIONS,
  importOfficialPtrDisclosures
} from '../src/main/services/intel/disclosureDirectoryService'
import { PredictionMarketService } from '../src/main/services/intel/predictionMarketService'
import {
  RealCalendarService,
  sortCalendarEventsByPriority
} from '../src/main/services/intel/realCalendarService'
import { Round5MarketFeedService } from '../src/main/services/quotes/round5MarketFeedService'
import { searchSymbolsUnified } from '../src/main/services/quotes/symbolSearchService'
import {
  CURATED_QDII_QUOTA_CATALOG,
  fetchSingleFundQuota,
  parseQuotaFromEastMoneyHtml,
  parseQuotaStatusFromLsjzHtml,
  summarizeQdiiQuotaVerification
} from '../src/main/services/quotes/wavecPublicMarketService'
import { createGildstepSyncEngine } from '../src/main/services/sync'
import { isMarketIntelHostAllowed, isMarketQuoteHostAllowed } from '../src/main/services/sync/NetworkPolicies'
import {
  buildActualTwrSeriesFromSnapshots,
  computePointInTimeTwrFromCashflowSeries,
  runPortfolioRiskBacktest
} from '../src/main/services/wealth/portfolioRiskBacktestService'
import {
  evaluateIndexAndWatchlistDrawdownAlerts,
  generateMorningDailyBrief
} from '../src/main/services/wealth/proAlertsAndBriefService'
import { evaluateAndSettleRecurringSipPlans } from '../src/main/services/wealth/recurringSipSettlementService'
import {
  clampWindowBoundsToWorkArea,
  computeResponsiveWindowBounds
} from '../src/main/window/desktopShell'
import { createGildstepRound5Api } from '../src/preload/index'
import { computeAssetPositions } from '../src/shared/engine/accounting'
import {
  computeSameIndexFullOverlap,
  resolvePassiveIndexEquivalence
} from '../src/shared/engine/indexEquivalence'
import {
  computeMultiFundOverlapMatrix,
  computeSingleLayerLookthrough
} from '../src/shared/engine/lookthrough'
import {
  EXPANDED_QDII_FUND_CATALOG,
  computeMonthlyReturnsMatrix
} from '../src/shared/engine/marketIntelligencePack'
import {
  computeExchangeMarketSession,
  computeSafeChangeMetrics,
  encodeYahooChartSymbolOnce,
  resolveYahooSafePreviousClose
} from '../src/shared/engine/marketQuoteNormalizer'
import { FX_SCALE, PRICE_SCALE, QTY_SCALE } from '../src/shared/engine/money'
import { ROUND5_IPC_CHANNELS } from '../src/shared/schemas/round5PreloadTypes'
import type { ComputedPosition, LedgerEventRecord, PositionEntryRecord } from '../src/shared/types/domain'

const PRIVACY_CANARY = '8362517'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function textResponse(body: string, status = 200, contentType = 'text/html'): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType }
  })
}

function createOpenWriteGate(): RepositoryWriteGate {
  return {
    getState: () => 'open',
    enterDraining: async () => undefined,
    enterFrozenReadOnly: () => undefined,
    releaseToOpen: () => undefined,
    acquireWriteLease: () => () => undefined
  }
}

describe('Round 6 Wave 1 Backend Regression Suite (R6-01 .. R6-29)', () => {
  const engines: SqliteEngine[] = []

  afterEach(() => {
    while (engines.length > 0) {
      try {
        engines.pop()?.close()
      } catch {
        // ignore
      }
    }
  })

  it('R6-01..R6-04: Yahoo safe previousClose, single URI encoding & real exchange session clock', () => {
    // R6-01: 5d chart where chartPreviousClose is 5 days ago (90), real prior close is 100, live price is 103
    const prev5d = resolveYahooSafePreviousClose({
      meta: { regularMarketPrice: 103, chartPreviousClose: 90 },
      closes: [91, 95, 98, 100, 103],
      interval: '1d',
      range: '5d'
    })
    expect(prev5d).toBe(100)
    expect(computeSafeChangeMetrics(103, prev5d).changeBps).toBe(300)

    // R6-02: 1y chart missing previousClose, chartPreviousClose is 1 year ago (15000), real prior close is 21000
    const prev1y = resolveYahooSafePreviousClose({
      meta: { regularMarketPrice: 21210, chartPreviousClose: 15000 },
      closes: [15200, 18000, 21000, 21210],
      interval: '1d',
      range: '1y'
    })
    expect(prev1y).toBe(21000)
    expect(computeSafeChangeMetrics(21210, prev1y).changeBps).toBe(100)

    // R6-03: Multi-day range with ONLY chartPreviousClose and <2 daily bars MUST refuse fabricating 1D change
    const prevUnsafe = resolveYahooSafePreviousClose({
      meta: { regularMarketPrice: 21210, chartPreviousClose: 15000 },
      closes: [21210],
      interval: '1d',
      range: '5d'
    })
    expect(prevUnsafe).toBeNull()
    expect(computeSafeChangeMetrics(21210, prevUnsafe).changeBps).toBeNull()

    // R6-04: Single URI encoding (never double-encodes %5EGSPC -> %255EGSPC)
    expect(encodeYahooChartSymbolOnce('^GSPC')).toBe('%5EGSPC')
    expect(encodeYahooChartSymbolOnce('%5EGSPC')).toBe('%5EGSPC')
    expect(encodeYahooChartSymbolOnce('NQ=F')).toBe('NQ%3DF')

    // Real exchange session clock + network error -> UNKNOWN (never CLOSED!)
    expect(
      computeExchangeMarketSession({
        market: 'US',
        now: new Date('2026-12-16T15:30:00Z'),
        isNetworkError: true
      })
    ).toBe('UNKNOWN')
    expect(computeExchangeMarketSession({ market: 'US', now: new Date('2026-12-16T15:30:00Z') })).toBe('REGULAR') // Wed 10:30 EST
    expect(computeExchangeMarketSession({ market: 'US', now: new Date('2026-12-19T15:30:00Z') })).toBe('CLOSED') // Saturday
  })

  it('R6-05..R6-07: Monthly Returns Matrix (^XNDX no substitution, gap safety, window slicing, QQQ adjclose)', async () => {
    // R6-06: Missing month gap (Jan -> Mar without Feb) MUST NOT bridge Jan close to compute Mar return
    const gapMatrix = computeMonthlyReturnsMatrix([
      { barDate: '2024-01-31', close: 100 },
      { barDate: '2024-03-31', close: 120 },
      { barDate: '2024-04-30', close: 126 }
    ])
    const row2024 = gapMatrix.years.find((y) => y.year === 2024)!
    expect(row2024.months[2]).toBeNull() // March (index 2) has no Feb close -> null!
    expect(row2024.months[3]).toBe(500) // April (126 / 120 - 1 = +5.00%)

    // R6-07: Dynamic 5Y vs ALL window slicing & excluding incomplete partial year from best/worst/median
    const bars12Years: Array<{ barDate: string; close: number }> = []
    let px = 100
    for (let y = 2015; y <= 2026; y += 1) {
      const maxMonth = y === 2026 ? 3 : 12 // 2026 is partial (only 3 months)
      for (let m = 1; m <= maxMonth; m += 1) {
        const step = y === 2016 ? 1.05 : y === 2024 ? 1.015 : 1.005
        px *= step
        bars12Years.push({ barDate: `${y}-${String(m).padStart(2, '0')}-28`, close: px })
      }
    }
    const matAll = computeMonthlyReturnsMatrix(bars12Years, { windowYears: null })
    const mat5y = computeMonthlyReturnsMatrix(bars12Years, { windowYears: 5 })
    expect(matAll.years.length).toBeGreaterThan(mat5y.years.length)
    expect(mat5y.years.length).toBeLessThanOrEqual(5)
    expect(matAll.bestYear?.year).toBe(2016)
    expect(mat5y.bestYear?.year).toBe(2024)
    expect(mat5y.bestYear?.year).not.toBe(2026) // Incomplete year excluded!
    expect(mat5y.worstYear?.year).not.toBe(2026)

    // R6-05: ^XNDX with only 1 bar returns matrix: null (NEVER substitutes ^NDX!) & QQQ uses adjclose
    const feedSvc = new Round5MarketFeedService({
      quoteFetchFn: async (url: string) => {
        if (url.includes('%5EXNDX')) {
          return jsonResponse({
            chart: {
              result: [{ timestamp: [1735689600], indicators: { quote: [{ close: [21000] }] } }]
            }
          })
        }
        if (url.includes('/QQQ?')) {
          return jsonResponse({
            chart: {
              result: [
                {
                  timestamp: [1704067200, 1706745600, 1709251200],
                  indicators: {
                    quote: [{ close: [400, 400, 400] }],
                    adjclose: [{ adjclose: [400, 420, 441] }]
                  }
                }
              ]
            }
          })
        }
        return new Response('down', { status: 503 })
      },
      intelFetchFn: async () => new Response('down', { status: 503 }),
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    const xndxRes = await feedSvc.fetchXndxMatrix({ primarySymbol: '^XNDX', includeComparisons: false })
    expect(xndxRes.primary.symbol).toBe('^XNDX')
    expect(xndxRes.primary.methodology).toBe('TOTAL_RETURN')
    expect(xndxRes.primary.matrix).toBeNull()
    expect(xndxRes.primary.credibility.dataQuality).toBe('UNAVAILABLE')

    const qqqRes = await feedSvc.fetchXndxMatrix({
      primarySymbol: 'QQQ',
      window: '5Y',
      includeComparisons: false
    })
    expect(qqqRes.window).toBe('5Y')
    expect(qqqRes.primary.methodology).toBe('ETF_ADJUSTED_TOTAL_RETURN')
    expect(qqqRes.primary.matrix).not.toBeNull()
    // Adjclose moved +5% per month while raw close stayed flat -> proves adjclose was used!
    expect(qqqRes.primary.matrix!.years[0].months[1]).toBe(500)
  })

  it('R6-08..R6-09: Heatmap decouples Tencent daily % quotes from Yahoo v7 marketCap failures', async () => {
    const feedSvc = new Round5MarketFeedService({
      quoteFetchFn: async (url: string) => {
        if (url.includes('qt.gtimg.cn')) {
          const buildRow = (sym: string, px: number, prev: number, pct: number) => {
            const cols = Array.from({ length: 35 }, () => '')
            cols[1] = sym
            cols[3] = String(px)
            cols[4] = String(prev)
            cols[32] = String(pct)
            return `v_us${sym}="${cols.join('~')}";`
          }
          return textResponse(
            [buildRow('NVDA', 143.0, 140.0, 2.14), buildRow('AAPL', 231.0, 230.0, 0.43)].join('\n'),
            200,
            'text/plain'
          )
        }
        if (url.includes('/v7/finance/quote')) {
          return new Response('Yahoo v7 blocked', { status: 503 })
        }
        return new Response('not found', { status: 404 })
      },
      intelFetchFn: async () => new Response('down', { status: 503 }),
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    const heatmap = await feedSvc.fetchHeatmapWithMarketCap({
      symbols: [
        { symbol: 'NVDA', name: 'NVIDIA', groupId: 'semi', groupLabel: 'Semis', instrumentKind: 'equity' },
        { symbol: 'AAPL', name: 'Apple', groupId: 'mega', groupLabel: 'Mega', instrumentKind: 'equity' }
      ]
    })
    expect(heatmap.quotedCount).toBe(2)
    expect(heatmap.weightedCount).toBe(0)
    expect(heatmap.isEqualWeightFallback).toBe(true)
    expect(heatmap.layout.layoutMode).toBe('equal_weight_fallback')
    expect(heatmap.items.find((i) => i.symbol === 'NVDA')?.changeBps).toBe(214)
    expect(heatmap.items.find((i) => i.symbol === 'AAPL')?.changeBps).toBe(43)
  })

  it('R6-10..R6-11: Polymarket filters closed/sports, maps reversed ["No","Yes"], offline Zh & by-ID bookmarks', async () => {
    const pmService = new PredictionMarketService({
      fetchFn: async (url: string) => {
        if (url.includes('id=bm-special-99')) {
          return jsonResponse([
            {
              id: 'bm-special-99',
              slug: 'fed-rate-cut-2027',
              title: 'Will the Fed cut rates in March 2027?',
              active: true,
              closed: false,
              endDate: '2027-03-19T18:00:00Z',
              volume24hr: 850_000,
              volume: 3_200_000,
              liquidity: 450_000,
              markets: [
                {
                  id: 'm-99',
                  question: 'Will the Fed cut rates in March 2027?',
                  active: true,
                  closed: false,
                  outcomes: '["No","Yes"]',
                  outcomePrices: '["0.27","0.73"]',
                  clobTokenIds: '["tok-no-99","tok-yes-99"]'
                }
              ]
            }
          ])
        }
        return jsonResponse([
          {
            id: 'closed-evt',
            slug: 'closed-event',
            title: 'Already resolved Federal Reserve meeting',
            active: true,
            closed: true,
            markets: [
              {
                id: 'm-closed',
                active: false,
                closed: true,
                outcomes: '["Yes","No"]',
                outcomePrices: '["1","0"]'
              }
            ]
          },
          {
            id: 'sports-evt',
            slug: 'nba-finals-2026',
            title: 'Will Lakers win the NBA Championship playoffs?',
            active: true,
            closed: false,
            markets: [
              {
                id: 'm-nba',
                active: true,
                closed: false,
                outcomes: '["Yes","No"]',
                outcomePrices: '["0.30","0.70"]'
              }
            ]
          },
          {
            id: 'fed-rev-evt',
            slug: 'fed-june-2026',
            title: 'Will the Fed cut interest rates in June 2026?',
            active: true,
            closed: false,
            endDate: '2026-06-18T18:00:00Z',
            volume24hr: 1_200_000,
            volume: 9_000_000,
            liquidity: 700_000,
            markets: [
              {
                id: 'm-rev',
                active: true,
                closed: false,
                outcomes: '["No","Yes"]',
                outcomePrices: '["0.38","0.62"]',
                clobTokenIds: '["tok-no","tok-yes"]'
              }
            ]
          }
        ])
      },
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    const hotFeed = await pmService.fetchEventsByCategory('hot')
    expect(hotFeed.events).toHaveLength(1)
    expect(hotFeed.events[0].id).toBe('fed-rev-evt')
    expect(hotFeed.events[0].questionEn).toBe('Will the Fed cut interest rates in June 2026?')
    expect(hotFeed.events[0].questionZh).toContain('美联储')
    const yesOutcome = hotFeed.events[0].outcomes.find((o) => o.label === 'Yes')!
    expect(yesOutcome.probabilityBps).toBe(6200)
    expect(yesOutcome.tokenId).toBe('tok-yes')

    // Bookmarked event outside hot feed MUST still be fetched independently by ID!
    pmService.toggleBookmark('bm-special-99')
    const bmFeed = await pmService.fetchEventsByCategory('hot', { bookmarkedOnly: true })
    expect(bmFeed.events).toHaveLength(1)
    expect(bmFeed.events[0].id).toBe('bm-special-99')
    expect(bmFeed.events[0].outcomes.find((o) => o.label === 'Yes')?.probabilityBps).toBe(7300)
    expect(bmFeed.events[0].outcomes.find((o) => o.label === 'Yes')?.tokenId).toBe('tok-yes-99')
  })

  it('R6-12..R6-14: Disclosures 22 live CIKs, prior-quarter failure (0 false NEW), empty current (0 false EXITED), share-vs-weight isolation & strict PTR validation', async () => {
    expect(FLAGSHIP_13F_INSTITUTIONS).toHaveLength(22)
    expect(new Set(FLAGSHIP_13F_INSTITUTIONS.map((f) => f.cik)).size).toBe(22)
    expect(FLAGSHIP_13F_INSTITUTIONS.find((f) => f.id === 'inst-oriental-harbor')?.cik).toBe('0002046333')
    expect(FLAGSHIP_13F_INSTITUTIONS.find((f) => f.id === 'inst-greenwoods')?.cik).toBe('0001848138')
    expect(FLAGSHIP_13F_INSTITUTIONS.find((f) => f.id === 'inst-hhlr')?.cik).toBe('0001762304')

    const xmlCur = `<?xml version="1.0"?><informationTable>
      <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>70000</value><shrsOrPrnAmt><sshPrnamt>1000</sshPrnamt></shrsOrPrnAmt></infoTable>
      <infoTable><nameOfIssuer>MICROSOFT CORP</nameOfIssuer><cusip>594918104</cusip><value>30000</value><shrsOrPrnAmt><sshPrnamt>500</sshPrnamt></shrsOrPrnAmt></infoTable>
    </informationTable>`
    const xmlPrior = `<?xml version="1.0"?><informationTable>
      <infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><cusip>037833100</cusip><value>50000</value><shrsOrPrnAmt><sshPrnamt>1000</sshPrnamt></shrsOrPrnAmt></infoTable>
      <infoTable><nameOfIssuer>MICROSOFT CORP</nameOfIssuer><cusip>594918104</cusip><value>50000</value><shrsOrPrnAmt><sshPrnamt>500</sshPrnamt></shrsOrPrnAmt></infoTable>
    </informationTable>`

    const submissionsJson = {
      name: 'Test Capital LP',
      filings: {
        recent: {
          form: ['13F-HR', '13F-HR'],
          accessionNumber: ['0001067983-26-000010', '0001067983-26-000005'],
          filingDate: ['2026-11-14', '2026-08-14'],
          reportDate: ['2026-09-30', '2026-06-30']
        }
      }
    }

    // R6-12: Prior quarter XML fails (503) -> comparisonStatus = 'prior_unavailable', 0 false NEW!
    const priorFailSvc = new DisclosureDirectoryService({
      fetchFn: async (url: string) => {
        if (url.includes('submissions/CIK')) return jsonResponse(submissionsJson)
        if (url.includes('000106798326000010/index.json')) {
          return jsonResponse({ directory: { item: [{ name: 'infotable.xml' }] } })
        }
        if (url.includes('000106798326000010/infotable.xml')) return textResponse(xmlCur, 200, 'application/xml')
        return new Response('prior XML down', { status: 503 })
      }
    })
    const priorFail = await priorFailSvc.fetch13fInstitutionQuarterlyDiff('0001067983')
    expect(priorFail.comparisonStatus).toBe('prior_unavailable')
    expect(priorFail.newCount).toBe(0)
    expect(priorFail.holdings.every((h) => h.changeKind === 'no_prior_quarter')).toBe(true)

    // R6-13: Empty current quarter XML -> comparisonStatus = 'unavailable', 0 false EXITED!
    const emptyCurSvc = new DisclosureDirectoryService({
      fetchFn: async (url: string) => {
        if (url.includes('submissions/CIK')) return jsonResponse(submissionsJson)
        if (url.includes('index.json')) return jsonResponse({ directory: { item: [{ name: 'infotable.xml' }] } })
        if (url.includes('000106798326000010/infotable.xml')) {
          return textResponse('<informationTable></informationTable>', 200, 'application/xml')
        }
        return textResponse(xmlPrior, 200, 'application/xml')
      }
    })
    const emptyCur = await emptyCurSvc.fetch13fInstitutionQuarterlyDiff('0001067983')
    expect(emptyCur.comparisonStatus).toBe('unavailable')
    expect(emptyCur.exitedCount).toBe(0)

    // R6-14: Unchanged shares (1000 -> 1000) while weight rises (+20 ppt) -> strictly 'unchanged'!
    const comparableSvc = new DisclosureDirectoryService({
      fetchFn: async (url: string) => {
        if (url.includes('submissions/CIK')) return jsonResponse(submissionsJson)
        if (url.includes('index.json')) return jsonResponse({ directory: { item: [{ name: 'infotable.xml' }] } })
        if (url.includes('000106798326000010/infotable.xml')) return textResponse(xmlCur, 200, 'application/xml')
        return textResponse(xmlPrior, 200, 'application/xml')
      }
    })
    const diffOk = await comparableSvc.fetch13fInstitutionQuarterlyDiff('0001067983')
    expect(diffOk.comparisonStatus).toBe('comparable')
    const aapl = diffOk.holdings.find((h) => h.cusip === '037833100')!
    expect(aapl.changeKind).toBe('unchanged')
    expect(aapl.shareDelta).toBe(0)
    expect(aapl.weightChangePpt).toBe(20)

    // Strict PTR import validation rejects incomplete rows
    const ptrRes = importOfficialPtrDisclosures(
      JSON.stringify([
        { personName: 'Nancy Pelosi', symbol: 'NVDA', transactionDate: '2026-10-01', amountRangeUsd: '$100,001 - $250,000' },
        { personName: 'Incomplete Row', symbol: 'AAPL', transactionDate: '2026-10-01' },
        { personName: 'Bad Date', symbol: 'MSFT', transactionDate: 'not-a-date', amountRangeUsd: '$15,001 - $50,000' }
      ])
    )
    expect(ptrRes.records).toHaveLength(1)
    expect(ptrRes.errors.length).toBeGreaterThanOrEqual(2)
  })

  it('R6-15..R6-16: Missing quote observations never trigger, fabricate, or reset armed drawdown rules', () => {
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repo = new MarketAlertsRepository(engine, { writeGate: createOpenWriteGate() })
    const rule = repo.upsertAlert({
      symbol: '^NDX',
      market: 'US',
      ruleType: 'drawdown_from_peak_bps',
      triggerThreshold: -1000,
      hysteresisBand: 200,
      armedState: 'triggered_waiting_reset',
      enabled: true
    })

    const evals = evaluateIndexAndWatchlistDrawdownAlerts(
      [rule],
      [
        {
          symbol: '^NDX',
          currentPrice: null,
          peak52wOrAllTimePrice: 22000,
          peakKind: '52w',
          dataQuality: 'UNAVAILABLE'
        }
      ],
      { nowIso: '2026-12-16T10:00:00Z', alertsRepo: repo }
    )
    expect(evals).toHaveLength(1)
    expect(evals[0].evaluation).toBeNull()
    expect(evals[0].unavailableReason).toBe('MISSING_REAL_PEAK_OBSERVATION')
    expect(repo.listAlerts()[0].armedState).toBe('triggered_waiting_reset')
  })

  it('R6-18 & R6-20: Android->Desktop Sync MergeEngine protects pending OTC confirmations & refuses 1:1 missing-FX valuation', () => {
    const sharedMasterKey = crypto.randomBytes(32)
    const ledgerId = crypto.randomBytes(32).toString('hex')

    const makeDevice = (name: string, platform: 'windows' | 'android') => {
      const engine = new SqliteEngine(':memory:')
      engines.push(engine)
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(ledgerId),
        '2026-12-16T00:00:00Z'
      )
      const bundle = createGildstepSyncEngine({
        engine,
        displayName: name,
        platform,
        initialMasterKey: sharedMasterKey
      })
      return { engine, bundle }
    }

    const desktop = makeDevice('Desktop-R6', 'windows')
    const android = makeDevice('Android-R6', 'android')
    desktop.bundle.deviceRegistry.registerTrustedDevice(
      android.bundle.deviceRegistry.getTrustedDevice(android.bundle.identity.deviceId)!
    )

    // Android emits (1) pending OTC QDII BUY & (2) cross-currency USD BUY without FX rate
    const opPendingOtc = android.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: android.bundle.identity.deviceId,
      actorEpoch: android.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: android.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: android.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-android-pending-otc-1',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-sync-otc',
        accountName: 'Ant Fund',
        instrumentId: '270042',
        symbol: '270042',
        market: 'CN_OTC_FUND',
        assetClass: 'mutual_fund',
        quantity: '500',
        unitPrice: '2.00',
        grossAmount: '1000.00',
        currency: 'CNY',
        pendingConfirmation: true,
        pendingStatus: 'pending_confirm'
      }
    })

    const opUsdNoFx = android.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: android.bundle.identity.deviceId,
      actorEpoch: android.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: android.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: android.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-android-usd-nofx-1',
      businessDate: '2026-12-16',
      payload: {
        accountId: 'acc-sync-us',
        accountName: 'US Broker',
        instrumentId: 'QQQ',
        symbol: 'QQQ',
        market: 'US',
        assetClass: 'etf',
        quantity: '10',
        unitPrice: '500.00',
        grossAmount: '5000.00',
        currency: 'USD'
      }
    })

    desktop.bundle.mergeEngine.ingestOperations([opPendingOtc, opUsdNoFx], { transportId: 'lan' })
    const evalState = desktop.bundle.mergeEngine.getLastEvaluatedState()

    // R6-18: Pending OTC BUY MUST NOT increase confirmed position bucket shares!
    const otcBucket = evalState.holdingsByBucket.get('position:acc-sync-otc:270042')
    expect(otcBucket?.quantityScaled ?? 0n).toBe(0n)

    const otcRow = desktop.engine.get<{ quantity_delta_scaled: number; pending_status: string }>(
      "SELECT quantity_delta_scaled, pending_status FROM position_entries WHERE event_id = 'evt-android-pending-otc-1'"
    )!
    expect(otcRow.quantity_delta_scaled).toBe(0)
    expect(otcRow.pending_status).toBe('pending_confirm')

    // R6-20: Cross-currency USD BUY without FX writes base_amount_minor = 0 (NEVER 1:1 500_000!)
    const usdRow = desktop.engine.get<{ base_amount_minor: number; gross_amount_minor: number }>(
      "SELECT base_amount_minor, gross_amount_minor FROM position_entries WHERE event_id = 'evt-android-usd-nofx-1'"
    )!
    expect(usdRow.gross_amount_minor).toBe(500_000)
    expect(usdRow.base_amount_minor).toBe(0)

    // Accounting replay also guards pending_confirm BUY and missing-FX base cost!
    const accReplay = computeAssetPositions(
      [
        {
          id: 'asset-usd',
          symbol: 'QQQ',
          name: 'Invesco QQQ',
          market: 'US',
          assetClass: 'etf',
          currency: 'USD',
          priceUnit: 'share',
          quoteMode: 'auto',
          trackingMode: 'ledger',
          lotSizeScaled: QTY_SCALE,
          allowFractional: true,
          minTradeMinor: 0,
          defaultFeeBps: 0,
          includeInInvestment: true,
          accountId: 'acc-sync-us',
          groupId: 'grp-1',
          instrumentId: 'inst-qqq',
          metadataJson: null,
          archived: false,
          createdAt: '2026-12-16T00:00:00Z',
          updatedAt: '2026-12-16T00:00:00Z'
        } as never
      ],
      [
        {
          id: 'ev-1',
          eventType: 'BUY',
          eventDate: '2026-12-16',
          seqInDay: 1,
          createdAt: '2026-12-16T00:00:00Z',
          source: 'sync',
          reversesEventId: null
        } as unknown as LedgerEventRecord
      ],
      [
        {
          id: 'pe-1',
          eventId: 'ev-1',
          accountId: 'acc-sync-us',
          assetId: 'asset-usd',
          entryType: 'BUY',
          quantityDeltaScaled: 10 * QTY_SCALE,
          unitPriceScaled: 500 * PRICE_SCALE,
          grossAmountMinor: 500_000,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'USD',
          txFxRateMicros: FX_SCALE,
          baseAmountMinor: 0,
          costBasisOverrideMinor: null,
          pendingStatus: 'confirmed'
        } as unknown as PositionEntryRecord
      ],
      [],
      new Map(),
      new Map(),
      'CNY'
    )
    expect(accReplay[0].quantityScaled).toBe(10 * QTY_SCALE)
    expect(accReplay[0].costBasisBaseMinor).toBe(0) // NEVER 1:1!
  })

  it('R6-21..R6-22: Auto-SIP gates official NAV & currency match, posts atomic ledger BUY via IPC with strict idempotency', async () => {
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const writeGate = createOpenWriteGate()
    const repos = createRepositories(engine, { writeGate, nowProvider: () => new Date('2026-12-16T08:00:00Z') })
    const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acct = repos.portfolio.upsertAccount({
      name: 'SIP Broker',
      institution: 'Local',
      accountType: 'fund_platform',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const asset = repos.portfolio.upsertAsset({
      symbol: '270042',
      name: 'GF Nasdaq-100 A',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      allowFractional: true,
      includeInInvestment: true,
      accountId: acct.id,
      groupId: investGroup.id
    })

    const handlers = new Map<string, (payload: unknown) => Promise<unknown>>()
    const register: IpcRegisterFn = (channel, _opts, handler) => {
      handlers.set(channel, async (payload) => {
        try {
          return { ok: true, data: await handler(payload, { profile: 'real', ledgerGeneration: 1 } as never) }
        } catch (err) {
          return { ok: false, error: { code: 'ERROR', message: err instanceof Error ? err.message : String(err) } }
        }
      })
    }
    registerRound5IpcHandlers({
      register,
      getEngine: () => engine,
      getRepositories: () => repos,
      writeGateBridge: writeGate,
      guard: { isPrivacyBlurred: () => false } as unknown as SecurityGuard,
      nowProvider: () => new Date('2026-12-16T08:00:00Z')
    })
    const api = createGildstepRound5Api({
      invoke: async (ch, p) => handlers.get(ch)!(p),
      on: () => undefined,
      removeListener: () => undefined
    })

    const createdPlan = await api.upsertSipPlan({
      assetId: asset.id,
      accountId: acct.id,
      amountMinor: 100_000, // 1,000 CNY
      currency: 'CNY',
      frequency: 'monthly',
      dayOfPeriod: 16,
      nextRunDate: '2026-12-16',
      active: true,
      autoPostOnNav: true
    })
    expect(createdPlan.ok).toBe(true)

    // R6-21a: Reference estimate NAV MUST be blocked
    const estRes = await api.settleDueSipPlans({
      asOfDate: '2026-12-16',
      officialNavs: [
        {
          assetId: asset.id,
          navDate: '2026-12-16',
          navScaled: 2 * PRICE_SCALE,
          currency: 'CNY',
          isOfficialNav: false,
          dataQuality: 'REALTIME_ESTIMATE'
        }
      ]
    })
    expect(estRes.ok).toBe(true)
    if (estRes.ok) {
      expect(estRes.data.settledCount).toBe(0)
      expect(estRes.data.waitingNavCount).toBe(1)
    }

    // R6-21b: Currency mismatch (USD NAV for CNY plan) MUST be skipped
    const curMismatch = await api.settleDueSipPlans({
      asOfDate: '2026-12-16',
      officialNavs: [
        {
          assetId: asset.id,
          navDate: '2026-12-16',
          navScaled: 2 * PRICE_SCALE,
          currency: 'USD',
          isOfficialNav: true,
          dataQuality: 'CONFIRMED'
        }
      ]
    })
    expect(curMismatch.ok && curMismatch.data.items[0].status === 'skipped_currency_mismatch').toBe(true)

    // R6-22: Confirmed official CNY NAV posts real atomic BUY to ledger_events & advances nextRunDate
    const settled1 = await api.settleDueSipPlans({
      asOfDate: '2026-12-16',
      officialNavs: [
        {
          assetId: asset.id,
          navDate: '2026-12-16',
          navScaled: 2 * PRICE_SCALE,
          currency: 'CNY',
          isOfficialNav: true,
          dataQuality: 'CONFIRMED'
        }
      ]
    })
    expect(settled1.ok).toBe(true)
    if (settled1.ok) {
      expect(settled1.data.items[0].reasonEn).toContain('Auto-SIP settled')
      expect(settled1.data.failedCount).toBe(0)
      expect(settled1.data.settledCount).toBe(1)
      expect(settled1.data.items[0].postedLedgerEventId).toBeTruthy()
    }

    const ledgerCountAfter1 = engine.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM ledger_events WHERE event_type = 'BUY'")!.cnt
    expect(ledgerCountAfter1).toBe(1)

    // Re-running with same date & NAV (even if nextRunDate were manually rewound) MUST NOT create duplicate ledger BUY!
    const plans = await api.listSipPlans({ activeOnly: true })
    expect(plans.ok).toBe(true)
    const idempOutcome = await evaluateAndSettleRecurringSipPlans(
      plans.ok ? plans.data.map((p) => ({ ...p, nextRunDate: '2026-12-16', lastSettledNavDate: null })) : [],
      {
        asOfDate: '2026-12-16',
        officialNavLookup: () => ({
          assetId: asset.id,
          navDate: '2026-12-16',
          navScaled: 2 * PRICE_SCALE,
          currency: 'CNY',
          isOfficialNav: true,
          dataQuality: 'CONFIRMED'
        }),
        findExistingLedgerEventByIdempotencyKey: (key) =>
          engine.get<{ id: string }>('SELECT id FROM ledger_events WHERE external_tx_id = ? LIMIT 1', key)?.id ?? null,
        postLedgerBuy: () => {
          throw new Error('Duplicate post MUST NOT happen!')
        }
      }
    )
    expect(idempOutcome[0].status).toBe('already_settled')
    expect(engine.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM ledger_events WHERE event_type = 'BUY'")!.cnt).toBe(1)
  })

  it('R6-23..R6-24: Portfolio Risk Backtest real point-in-time TWR (0% on pure deposits, zero future mutation)', () => {
    const twrDeposits = computePointInTimeTwrFromCashflowSeries([
      { date: '2026-01-02', endValueMinor: 1_000_000, bodExternalCashflowMinor: 1_000_000 },
      { date: '2026-01-03', endValueMinor: 2_000_000, bodExternalCashflowMinor: 1_000_000 },
      { date: '2026-01-06', endValueMinor: 3_500_000, bodExternalCashflowMinor: 1_500_000 }
    ])
    expect(twrDeposits.every((p) => p.value === 100)).toBe(true)
    const backtest = runPortfolioRiskBacktest({
      mode: 'actual_historical_portfolio',
      actualPortfolioSeries: twrDeposits
    })
    expect(backtest.portfolioMetrics?.totalReturnBps).toBe(0)

    const prefix = computePointInTimeTwrFromCashflowSeries([
      { date: '2026-01-02', endValueMinor: 1_000_000, bodExternalCashflowMinor: 1_000_000 },
      { date: '2026-01-03', endValueMinor: 1_050_000, bodExternalCashflowMinor: 0 }
    ])
    const extended = computePointInTimeTwrFromCashflowSeries([
      { date: '2026-01-02', endValueMinor: 1_000_000, bodExternalCashflowMinor: 1_000_000 },
      { date: '2026-01-03', endValueMinor: 1_050_000, bodExternalCashflowMinor: 0 },
      { date: '2026-01-04', endValueMinor: 900_000, bodExternalCashflowMinor: 0 }
    ])
    expect(extended[0]).toEqual(prefix[0])
    expect(extended[1]).toEqual(prefix[1])

    const cleanedSnapshots = buildActualTwrSeriesFromSnapshots([
      { snapshotDate: '2026-01-02', navUnit: 1.0, breakReason: null },
      { snapshotDate: '2026-01-03', navUnit: null, breakReason: 'MISSING_FX' },
      { snapshotDate: '2026-01-04', navUnit: 1.08, breakReason: null }
    ])
    expect(cleanedSnapshots).toHaveLength(2)
    expect(cleanedSnapshots.map((p) => p.date)).toEqual(['2026-01-02', '2026-01-04'])
  })

  it('R6-25 & #144: Watchlist deletion truly removes SQLite rows & empty symbol search returns []', async () => {
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const writeGate = createOpenWriteGate()
    const repo1 = new MarketWatchlistRepository(engine, { writeGate })

    repo1.replaceListItems('watchlist', [
      { symbol: 'NVDA', market: 'US', displayName: 'NVIDIA', currency: 'USD' },
      { symbol: '270042', market: 'CN_OTC_FUND', displayName: '广发纳斯达克100A', currency: 'CNY' }
    ])
    expect(repo1.listItems('watchlist')).toHaveLength(2)

    repo1.replaceListItems('watchlist', [
      { symbol: '270042', market: 'CN_OTC_FUND', displayName: '广发纳斯达克100A', currency: 'CNY' }
    ])
    expect(repo1.listItems('watchlist').map((r) => r.symbol)).toEqual(['270042'])

    repo1.replaceListItems('watchlist', [])
    const repo2 = new MarketWatchlistRepository(engine)
    expect(repo2.listItems('watchlist')).toEqual([])

    // #144 Addendum 1: Empty search query returns empty merged array (ZERO bare catalog dump!)
    const emptySearch = await searchSymbolsUnified({ query: '   ', localAssets: [], allowOnline: false })
    expect(emptySearch.merged).toEqual([])
    expect(emptySearch.localResults).toEqual([])
    const typedSearch = await searchSymbolsUnified({ query: '270042', localAssets: [], allowOnline: false })
    expect(typedSearch.merged.some((item) => item.symbol === '270042')).toBe(true)
  })

  it('R6-26 & #144: QDII quota never fakes Unlimited, parses jjfl + lsjz fallback, single-fund lookup & dual counters', async () => {
    const fallbackCny = CURATED_QDII_QUOTA_CATALOG.find((c) => c.currency === 'CNY')!
    const fallbackUsd = CURATED_QDII_QUOTA_CATALOG.find((c) => c.currency === 'USD')!

    // Open status with no limit text -> open_cap_unknown (limitVerified: false, NEVER Unlimited!)
    const unverified = parseQuotaFromEastMoneyHtml(
      '<div><table><tr><td>申购状态</td><td>开放申购</td><td>赎回状态</td><td>开放赎回</td></tr></table></div>',
      fallbackCny,
      '2026-12-16T08:00:00Z'
    )!
    expect(unverified.status).toBe('open')
    expect(unverified.quotaSubStatus).toBe('open_cap_unknown')
    expect(unverified.limitVerified).toBe(false)
    expect(unverified.dailyLimitMinor).toBeNull()

    // Explicit jjfl cap patterns (单日累计申购上限 / 日累计申购限额)
    const capCny = parseQuotaFromEastMoneyHtml(
      '<div>基金申购规则说明：开放申购，单日累计申购上限500元，赎回状态正常开放。</div>',
      fallbackCny,
      '2026-12-16T08:00:00Z'
    )!
    expect(capCny.dailyLimitMinor).toBe(50_000)
    expect(capCny.limitVerified).toBe(true)

    const capUsd = parseQuotaFromEastMoneyHtml(
      '<div>基金申购规则说明：限制大额申购，日累计申购限额100美元，请以基金管理人公告为准。</div>',
      fallbackUsd,
      '2026-12-16T08:00:00Z'
    )!
    expect(capUsd.status).toBe('limited')
    expect(capUsd.dailyLimitMinor).toBe(10_000)
    expect(capUsd.limitVerified).toBe(true)

    // lsjz fallback when jjfl has no limit
    const lsjzLimited = parseQuotaStatusFromLsjzHtml(
      '<table><tr><td>2026-12-15</td><td>1.8520</td><td>限制大额申购</td><td>开放赎回</td></tr></table>',
      fallbackCny,
      '2026-12-16T08:00:00Z'
    )!
    expect(lsjzLimited.status).toBe('limited')
    expect(lsjzLimited.limitVerified).toBe(false)

    // #144 Addendum 2: On-demand single-fund lookup probes ONLY the requested fund code!
    const fetchedUrls: string[] = []
    const single = await fetchSingleFundQuota('270042', {
      intelSessionClient: {
        fetch: async (url: string) => {
          fetchedUrls.push(url)
          const body = '<div>基金申购规则页面：限制大额申购，日累计申购限额1000元，赎回状态开放。</div>'
          return {
            status: 200,
            headers: {},
            text: () => body,
            json: () => null
          }
        }
      } as never,
      nowProvider: () => new Date('2026-12-16T08:00:00Z')
    })
    expect(single.fundCode).toBe('270042')
    expect(single.status).toBe('limited')
    expect(single.dailyLimitMinor).toBe(100_000)
    expect(single.limitVerified).toBe(true)
    expect(fetchedUrls.every((u) => u.includes('270042'))).toBe(true)

    const summary = summarizeQdiiQuotaVerification([single])
    expect(summary).toEqual({ statusVerifiedCount: 1, capVerifiedCount: 1, totalCount: 1 })
  })

  it('R6-27: Calendar empty response is non-retryable, BMO/AMC never fabricates clocks & sorts by relevance/cap', async () => {
    const emptyCal = new RealCalendarService({
      fetchFn: async () => jsonResponse({ data: { rows: [] } }),
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })
    const emptyEarnings = await emptyCal.fetchPublicEarningsCalendar('2026-12-16')
    expect(emptyEarnings.events).toEqual([])
    expect(emptyEarnings.retryable).toBe(false)

    const cal = new RealCalendarService({
      fetchFn: async () =>
        jsonResponse({
          data: {
            rows: [
              { symbol: 'AACG', name: 'ATA Creativity', time: 'time-pre-market', marketCap: '$30,000,000' },
              { symbol: 'NVDA', name: 'NVIDIA Corp', time: 'time-after-hours', marketCap: '$3,400,000,000,000' },
              { symbol: 'AAPL', name: 'Apple Inc', time: 'time-pre-market', marketCap: '$3,500,000,000,000' }
            ]
          }
        }),
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })
    const res = await cal.fetchPublicEarningsCalendar('2026-12-16', { heldDirectSymbols: ['NVDA'] })
    expect(res.events).toHaveLength(3)
    expect(res.events.map((e) => e.symbol)).toEqual(['NVDA', 'AAPL', 'AACG'])
    for (const ev of res.events) {
      expect(ev.isIcsEligible).toBe(false)
      expect(ev.startUtcIso).toBeNull()
      expect(ev.verificationState).toBe('estimated')
      expect(ev.session === 'BMO' || ev.session === 'AMC').toBe(true)
    }

    const sortedAgain = sortCalendarEventsByPriority([...res.events].reverse())
    expect(sortedAgain.map((e) => e.symbol)).toEqual(['NVDA', 'AAPL', 'AACG'])
  })

  it('R6-28: Privacy Canary 8362517 zero-leak, zero-holding brief, openPublicUrl allowlist, legacy social cleanup & exact 396 IPC channels', () => {
    // 1. Privacy Canary 8362517 zero-leak across ENTIRE Daily Brief response + notifications
    const privBrief = generateMorningDailyBrief({
      briefDate: '2026-12-16',
      locale: 'zh-CN',
      baseCurrency: 'CNY',
      privacyMode: true,
      confirmedTotalPnlBaseMinor: 8_362_517,
      confirmedPortfolioReturnBps: 145,
      confirmedFundsCount: 1,
      totalTrackedFundsCount: 1,
      fundContributions: [
        {
          fundCode: '270042',
          fundNameZh: '广发纳斯达克100A',
          fundNameEn: 'GF Nasdaq-100 A',
          confirmedPnlBaseMinor: 8_362_517,
          confirmedChangeBps: 145
        }
      ],
      indices: [],
      todayRelatedEarnings: [],
      quotaAlerts: [],
      upcomingSipCount: 0,
      settledSipCount: 0,
      generatedAt: '2026-12-16T00:30:00Z'
    })
    const serialized = JSON.stringify(privBrief)
    expect(serialized).not.toContain(PRIVACY_CANARY)
    expect(serialized).not.toContain('83,625')
    expect(privBrief.topContributor?.fundCode).toBe('270042')
    expect(privBrief.topContributor?.confirmedPnlBaseMinor).toBe(0)

    // 2. Zero-holding clean market brief mode
    const zeroBrief = generateMorningDailyBrief({
      briefDate: '2026-12-16',
      locale: 'zh-CN',
      baseCurrency: 'CNY',
      privacyMode: false,
      confirmedTotalPnlBaseMinor: null,
      confirmedPortfolioReturnBps: null,
      confirmedFundsCount: 0,
      totalTrackedFundsCount: 0,
      fundContributions: [],
      indices: [],
      todayRelatedEarnings: [],
      quotaAlerts: [],
      upcomingSipCount: 0,
      settledSipCount: 0,
      generatedAt: '2026-12-16T00:30:00Z'
    })
    expect(zeroBrief.record.headlineZh).toContain('市场早报')
    expect(zeroBrief.record.headlineEn).toContain('Market Brief')

    // 3. Safe allowlisted public URL validator
    expect(validateSafePublicExternalUrl('https://www.sec.gov/edgar/searchedgar/companysearch').hostname).toBe(
      'www.sec.gov'
    )
    expect(validateSafePublicExternalUrl('https://polymarket.com/event/fed-cut').hostname).toBe('polymarket.com')
    expect(() => validateSafePublicExternalUrl('http://www.sec.gov/insecure')).toThrow()
    expect(() => validateSafePublicExternalUrl('javascript:alert(1)')).toThrow()
    expect(() => validateSafePublicExternalUrl('https://www.sec.gov.evil.com/phish')).toThrow()
    expect(() => validateSafePublicExternalUrl('https://user:secret@www.sec.gov/edgar')).toThrow()

    // 4. Legacy social key one-time cleanup
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const writeGate = createOpenWriteGate()
    engine.exec(
      `CREATE TABLE IF NOT EXISTS local_preferences (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);`
    )
    engine.run(
      `INSERT INTO local_preferences (key, value_json, updated_at) VALUES (?, '{}', '2026-12-16T00:00:00Z')`,
      LEGACY_PREF_KEY_SOCIAL_KEYS_ENC
    )
    engine.run(
      `INSERT INTO local_preferences (key, value_json, updated_at) VALUES ('round5:ui_customization', '{"compactDensity":true}', '2026-12-16T00:00:00Z')`
    )
    expect(cleanupLegacySocialProviderKeys(engine, writeGate).removed).toBe(true)
    expect(
      engine.get('SELECT key FROM local_preferences WHERE key = ?', LEGACY_PREF_KEY_SOCIAL_KEYS_ENC)
    ).toBeUndefined()
    expect(engine.get("SELECT key FROM local_preferences WHERE key = 'round5:ui_customization'")).toBeDefined()

    // 5. Exact 418 unique IPC channels (Round 6: 396 + Round 7: +22) + ZERO social channels/hosts + ZERO IpcResult<unknown>
    const allChannels = [
      ...Object.values(IPC_CHANNELS),
      ...Object.values(SYNC_V1_CHANNELS),
      ...Object.values(GILDSTEP_MARKET_CHANNELS),
      ...Object.values(ROUND5_IPC_CHANNELS)
    ]
    expect(Object.values(ROUND5_IPC_CHANNELS)).toHaveLength(54)
    expect(new Set(allChannels).size).toBe(418)
    expect(allChannels.length).toBe(418)
    expect(allChannels.some((ch) => ch.includes(':social:'))).toBe(false)
    expect(isMarketIntelHostAllowed('apewisdom.io')).toBe(false)
    expect(isMarketQuoteHostAllowed('api.x.com')).toBe(false)

    const preloadTypesSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/shared/schemas/round5PreloadTypes.ts'),
      'utf8'
    )
    expect(preloadTypesSrc.replace(/\/\/.*$/gm, '')).not.toContain('IpcResult<unknown>')
  })

  it('R6-29 (#145): Passive index-equivalence full look-through & overlap (513100/QQQ/016532 vs active/equal-weight exclusions)', () => {
    // Same-index exact overlap
    const etfToEtf = computeSameIndexFullOverlap({ symbol: '513100' }, { symbol: 'QQQ' })
    expect(etfToEtf).not.toBeNull()
    expect(etfToEtf!.indexKey).toBe('NASDAQ_100')
    expect(etfToEtf!.overlapBps).toBe(10_000)

    const etfToFeeder = computeSameIndexFullOverlap({ symbol: '513100' }, { symbol: '016532' })
    expect(etfToFeeder).not.toBeNull()
    expect(etfToFeeder!.indexKey).toBe('NASDAQ_100')
    expect(etfToFeeder!.overlapBps).toBe(9_500)

    const spOverlap = computeSameIndexFullOverlap({ symbol: '513500' }, { symbol: 'VOO' })
    expect(spOverlap?.indexKey).toBe('SP_500')
    expect(spOverlap?.overlapBps).toBe(10_000)

    // Strict exclusions: active fund (017436), equal-weight (096001), leveraged/inverse/miner (TQQQ/SQQQ/RSP/GDX)
    expect(resolvePassiveIndexEquivalence({ symbol: '017436', name: '华宝纳斯达克精选股票(QDII)A' })).toBeNull()
    expect(resolvePassiveIndexEquivalence({ symbol: '096001', name: '大成标普500等权重指数(QDII)A' })).toBeNull()
    expect(resolvePassiveIndexEquivalence({ symbol: 'TQQQ', name: 'ProShares UltraPro QQQ 3x' })).toBeNull()
    expect(resolvePassiveIndexEquivalence({ symbol: 'SQQQ', name: 'ProShares UltraPro Short QQQ' })).toBeNull()
    expect(resolvePassiveIndexEquivalence({ symbol: 'RSP', name: 'Invesco S&P 500 Equal Weight ETF' })).toBeNull()
    expect(resolvePassiveIndexEquivalence({ symbol: 'GDX', name: 'VanEck Gold Miners ETF' })).toBeNull()

    // Multi-fund overlap matrix surfaces full index equivalence!
    const matrix = computeMultiFundOverlapMatrix([
      { fundCode: '513100', fundName: '国泰纳斯达克100ETF', holdings: [{ underlyingSymbol: 'AAPL', underlyingName: 'Apple', weightBps: 900 }] },
      { fundCode: 'QQQ', fundName: 'Invesco QQQ', holdings: [{ underlyingSymbol: 'AAPL', underlyingName: 'Apple', weightBps: 900 }] },
      { fundCode: '016532', fundName: '易方达纳斯达克100ETF联接A', holdings: [{ underlyingSymbol: 'AAPL', underlyingName: 'Apple', weightBps: 850 }] }
    ])
    const pair513100Qqq = matrix.pairs.find(
      (p) =>
        (p.fundCodeA === '513100' && p.fundCodeB === 'QQQ') ||
        (p.fundCodeA === 'QQQ' && p.fundCodeB === '513100')
    )!
    expect(pair513100Qqq.overlapBps).toBe(10_000)
    expect(pair513100Qqq.isFullIndexEquivalentMatch).toBe(true)
    expect(pair513100Qqq.matchedIndexKey).toBe('NASDAQ_100')

    const pair513100Feeder = matrix.pairs.find(
      (p) =>
        (p.fundCodeA === '513100' && p.fundCodeB === '016532') ||
        (p.fundCodeA === '016532' && p.fundCodeB === '513100')
    )!
    expect(pair513100Feeder.overlapBps).toBe(9_500)
    expect(pair513100Feeder.isFullIndexEquivalentMatch).toBe(true)

    // Single-layer look-through unifies 513100 (50%) + QQQ (50%) into 100% NASDAQ_100 exposure with 0 undisclosed!
    const positions = [
      {
        includeInInvestment: true,
        asset: {
          id: 'a-513100',
          symbol: '513100',
          name: '国泰纳斯达克100ETF',
          market: 'CN_ETF',
          assetClass: 'etf',
          currency: 'CNY'
        },
        marketValueBaseMinor: 500_000,
        quantityScaled: 100 * QTY_SCALE
      },
      {
        includeInInvestment: true,
        asset: {
          id: 'a-qqq',
          symbol: 'QQQ',
          name: 'Invesco QQQ',
          market: 'US',
          assetClass: 'etf',
          currency: 'USD'
        },
        marketValueBaseMinor: 500_000,
        quantityScaled: 10 * QTY_SCALE
      }
    ] as unknown as ComputedPosition[]

    const lt = computeSingleLayerLookthrough({
      positions,
      disclosures: [
        {
          id: 'd-1',
          instrumentId: null,
          fundSymbol: '513100',
          fundName: '国泰纳斯达克100ETF',
          reportPeriod: '2026Q3',
          disclosedAt: '2026-10-25',
          templateVersion: 'CSRC-2026-05',
          weightDenominator: 'nav',
          coverageBps: 900,
          sourceUrl: null,
          sourceName: 'manual',
          holdings: [
            { rank: 1, underlyingSymbol: 'NVDA', underlyingName: 'NVIDIA', market: 'US', weightBps: 900 }
          ],
          createdAt: '2026-10-26T00:00:00Z'
        }
      ],
      asOfDate: '2026-12-16'
    })
    expect(lt.unknownUndisclosedBps).toBe(0)
    expect(lt.unifiedIndexExposures).toBeDefined()
    expect(lt.unifiedIndexExposures!.find((u) => u.indexKey === 'NASDAQ_100')?.weightBps).toBe(10_000)
    expect(lt.items.some((e) => e.isIndexRemainder && e.matchedIndexKey === 'NASDAQ_100')).toBe(true)
  })

  it('Guardrails: Canonical 52 QDII catalog integrity & portfolioRepo.ts strictly untouched at <= 4000 lines', () => {
    expect(EXPANDED_QDII_FUND_CATALOG).toHaveLength(52)
    expect(new Set(EXPANDED_QDII_FUND_CATALOG.map((f) => f.fundCode)).size).toBe(52)
    const countByCat = (cat: string) => EXPANDED_QDII_FUND_CATALOG.filter((f) => f.category === cat).length
    expect(countByCat('nasdaq100')).toBe(20)
    expect(countByCat('sp500')).toBe(9)
    expect(countByCat('tech')).toBe(11)
    expect(countByCat('global')).toBe(9)
    expect(countByCat('gold')).toBe(3)
    expect(EXPANDED_QDII_FUND_CATALOG.every((f) => f.defaultStatus === 'unknown')).toBe(true)
    expect(EXPANDED_QDII_FUND_CATALOG.every((f) => f.defaultYtdReturnBps === null)).toBe(true)

    const portfolioRepoLines = fs
      .readFileSync(path.resolve(__dirname, '../src/main/db/repositories/portfolioRepo.ts'), 'utf8')
      .split(/\r?\n/).length
    expect(portfolioRepoLines).toBeLessThanOrEqual(4000)
  })

  it('R6-30 (#149): Windows DPI responsive window bounds never clip right/bottom edges across 100%-200% scaling', () => {
    // Null / invalid fallback
    expect(computeResponsiveWindowBounds(null)).toEqual({
      width: 1280,
      height: 800,
      minWidth: 840,
      minHeight: 560,
      x: undefined,
      y: undefined
    })
    expect(computeResponsiveWindowBounds({ x: 0, y: 0, width: 0, height: 600 })).toEqual({
      width: 1280,
      height: 800,
      minWidth: 840,
      minHeight: 560,
      x: undefined,
      y: undefined
    })

    // 100% (1920x1040), 150% (1280x680), 175% (1097x588), 200% (960x500), plus offset secondary display
    const profiles = [
      { label: '100%', workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { label: '150%', workArea: { x: 0, y: 0, width: 1280, height: 680 } },
      { label: '175%', workArea: { x: 0, y: 0, width: 1097, height: 588 } },
      { label: '200%', workArea: { x: 0, y: 0, width: 960, height: 500 } },
      { label: 'secondary-150%', workArea: { x: 1920, y: 40, width: 1280, height: 680 } }
    ]

    for (const { workArea } of profiles) {
      const b = computeResponsiveWindowBounds(workArea)
      expect(b.width).toBeLessThanOrEqual(workArea.width)
      expect(b.height).toBeLessThanOrEqual(workArea.height)
      expect(b.minWidth).toBeLessThanOrEqual(b.width)
      expect(b.minHeight).toBeLessThanOrEqual(b.height)
      expect(b.x).toBeGreaterThanOrEqual(workArea.x)
      expect(b.y).toBeGreaterThanOrEqual(workArea.y)
      expect(b.x! + b.width).toBeLessThanOrEqual(workArea.x + workArea.width)
      expect(b.y! + b.height).toBeLessThanOrEqual(workArea.y + workArea.height)
    }

    // Verify specific expected bounds for 100% and 150% DPI
    expect(computeResponsiveWindowBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toMatchObject({
      width: 1380,
      height: 860,
      minWidth: 840,
      minHeight: 560
    })
    expect(computeResponsiveWindowBounds({ x: 0, y: 0, width: 1280, height: 680 })).toMatchObject({
      width: 1256,
      height: 656,
      minWidth: 840,
      minHeight: 560
    })

    // Dynamic display-metrics-changed clamping brings an overflowing 1380x860 window cleanly inside 150% workArea
    const clamped = clampWindowBoundsToWorkArea(
      { x: 100, y: 50, width: 1380, height: 860 },
      { x: 0, y: 0, width: 1280, height: 680 }
    )
    expect(clamped).toEqual({ x: 0, y: 0, width: 1280, height: 680 })

    // Already-inside window returns null (no redundant setBounds churn)
    expect(
      clampWindowBoundsToWorkArea(
        { x: 20, y: 20, width: 1000, height: 600 },
        { x: 0, y: 0, width: 1280, height: 680 }
      )
    ).toBeNull()
  })

  it('R6-31 (#155): Live-audit fixes — Yahoo monthly period1/range (no range=max), SEC EDGAR contact email UA, HSTECH.HK live ticker & Calendar [-7d, +180d] default window', async () => {
    // 1. Yahoo Monthly Matrix NEVER sends `range=max` (uses period1/period2 on ALL and range=5y/10y/20y)
    const matrixUrls: string[] = []
    const feedSvc = new Round5MarketFeedService({
      quoteFetchFn: async (url: string) => {
        matrixUrls.push(url)
        if (url.includes('HSTECH.HK')) {
          return jsonResponse({
            chart: {
              result: [
                {
                  meta: {
                    currency: 'HKD',
                    regularMarketPrice: 3544.35,
                    regularMarketPreviousClose: 3500.0,
                    fiftyTwoWeekHigh: 3584.49,
                    regularMarketTime: 1797400000
                  }
                }
              ]
            }
          })
        }
        return jsonResponse({
          chart: {
            result: [
              {
                timestamp: [1735689600, 1738368000, 1740787200],
                indicators: { quote: [{ close: [20000, 20400, 20808] }] }
              }
            ]
          }
        })
      },
      intelFetchFn: async () => new Response('down', { status: 503 }),
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })

    await feedSvc.fetchXndxMatrix({ primarySymbol: '^NDX', window: 'ALL', includeComparisons: false })
    await feedSvc.fetchXndxMatrix({ primarySymbol: '^NDX', window: '5Y', includeComparisons: false })
    await feedSvc.fetchXndxMatrix({ primarySymbol: '^NDX', window: '10Y', includeComparisons: false })
    await feedSvc.fetchXndxMatrix({ primarySymbol: '^NDX', window: '20Y', includeComparisons: false })

    expect(matrixUrls.every((u) => !u.includes('range=max'))).toBe(true)
    expect(matrixUrls[0]).toContain('interval=1mo&period1=473385600&period2=')
    expect(matrixUrls[1]).toContain('interval=1mo&range=5y&includeAdjustedClose=true')
    expect(matrixUrls[2]).toContain('interval=1mo&range=10y&includeAdjustedClose=true')
    expect(matrixUrls[3]).toContain('interval=1mo&range=20y&includeAdjustedClose=true')

    // 2. SEC EDGAR User-Agent carries contact email & is sent on SEC requests
    expect(SEC_EDGAR_USER_AGENT).toContain('@gildstep.local')
    let observedSecUa = ''
    const secSvc = new DisclosureDirectoryService({
      fetchFn: async (_url: string, init?: RequestInit) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        observedSecUa = hdrs['User-Agent'] ?? hdrs['user-agent'] ?? ''
        return new Response('forbidden-test', { status: 503 })
      }
    })
    await secSvc.fetch13fInstitutionQuarterlyDiff('0001067983')
    expect(observedSecUa).toBe(SEC_EDGAR_USER_AGENT)

    // 3. ^HSTECH queries HSTECH.HK on Yahoo while preserving canonical ^HSTECH key in DTO & snapshotsBySymbol
    matrixUrls.length = 0
    const idxBundle = await feedSvc.fetchCategorizedIndices()
    expect(matrixUrls.some((u) => u.includes('/HSTECH.HK?'))).toBe(true)
    expect(matrixUrls.some((u) => u.includes('%5EHSTECH'))).toBe(false)
    const hstechRow = idxBundle.categories.global.find((r) => r.symbol === '^HSTECH')!
    expect(hstechRow.price).toBe(3544.35)
    expect(hstechRow.fiftyTwoWeekHigh).toBe(3584.49)
    expect(idxBundle.snapshotsBySymbol['^HSTECH']?.price).toBe(3544.35)

    // 4. CALENDAR_FETCH_WITH_RELEVANCE defaults omitted window to [today - 7d, today + 180d] (excludes ancient 2021-2025 FOMC!)
    const engine = new SqliteEngine(':memory:')
    engines.push(engine)
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const observedMacroRanges: Array<{ fromDateIso?: string; toDateIso?: string }> = []
    const stubCalendar = {
      fetchPublicMacroCalendar: async (opts?: { fromDateIso?: string; toDateIso?: string }) => {
        observedMacroRanges.push(opts ?? {})
        return {
          events: [],
          retryable: false,
          credibility: {
            source: 'federal_reserve_official',
            sourceUrl: null,
            observedAt: '2026-12-16T10:00:00Z',
            publishedAt: null,
            fetchedAt: '2026-12-16T10:00:00Z',
            effectiveDate: '2026-12-16',
            firstAvailableAt: '2026-12-16T10:00:00Z',
            dataQuality: 'CONFIRMED' as const,
            coverageBps: null,
            currency: null,
            methodology: 'test',
            modelVersion: null,
            unavailableReasonCode: null,
            unavailableReasonZh: null,
            unavailableReasonEn: null
          }
        }
      },
      fetchPublicEarningsCalendar: async () => ({
        events: [],
        retryable: false,
        credibility: {
          source: 'nasdaq_earnings_calendar',
          sourceUrl: null,
          observedAt: '2026-12-16T10:00:00Z',
          publishedAt: null,
          fetchedAt: '2026-12-16T10:00:00Z',
          effectiveDate: '2026-12-16',
          firstAvailableAt: '2026-12-16T10:00:00Z',
          dataQuality: 'CONFIRMED' as const,
          coverageBps: null,
          currency: null,
          methodology: 'test',
          modelVersion: null,
          unavailableReasonCode: null,
          unavailableReasonZh: null,
          unavailableReasonEn: null
        }
      })
    } as unknown as RealCalendarService

    const handlers = new Map<string, (payload: unknown) => Promise<unknown>>()
    const register: IpcRegisterFn = (channel, _opts, handler) => {
      handlers.set(channel, async (payload) => ({
        ok: true,
        data: await handler(payload, { profile: 'real', ledgerGeneration: 1 } as never)
      }))
    }
    registerRound5IpcHandlers({
      register,
      getEngine: () => engine,
      getRepositories: () => null,
      writeGateBridge: createOpenWriteGate(),
      guard: { isPrivacyBlurred: () => false } as unknown as SecurityGuard,
      realCalendarService: stubCalendar,
      nowProvider: () => new Date('2026-12-16T10:00:00Z')
    })
    const api = createGildstepRound5Api({
      invoke: async (ch, p) => handlers.get(ch)!(p),
      on: () => undefined,
      removeListener: () => undefined
    })
    await api.fetchCalendarWithRelevance({})
    expect(observedMacroRanges).toHaveLength(1)
    expect(observedMacroRanges[0]).toEqual({
      fromDateIso: '2026-12-09',
      toDateIso: '2027-06-14'
    })
  })
})
