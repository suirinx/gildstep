import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import {
  buildAgentContextPackFromRepos,
  buildAgentContextPackWithScopeMeta
} from '../../src/main/db/repositories/agentContextBuilder'
import { IntelService } from '../../src/main/services/intel/intelService'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { QuoteSessionClient, type ElectronSessionLike } from '../../src/main/services/quotes/sessionClient'
import { computeScopeMaxDriftBps, evaluateAlertRules } from '../../src/shared/engine/alerts'
import {
  buildAnalysisContextPack,
  chunkWatchlistSymbols,
  DEFAULT_LOCAL_AGENT_CONFIG,
  RESEARCH_ARTIFACT_JSON_SCHEMA,
  resolveAgentPrivacyFlags,
  WATCHLIST_AUTO_BATCH_SIZE
} from '../../src/shared/engine/agentContext'
import { getBuiltinBenchmarkDefinitions } from '../../src/shared/engine/analytics'
import { canTransitionSignalStatus } from '../../src/shared/engine/decisionSignals'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import {
  buildAgentContextPackSchema,
  listIntelItemsSchema,
  runLocalAgentAnalysisSchema
} from '../../src/shared/schemas/ipc'
import {
  eastmoneyCnAdapter,
  tencentCnAdapter,
  tencentHkUsAdapter,
  yahooHkUsAdapter
} from '../../src/main/services/quotes/adapters'
import type {
  AlertRuleRecord,
  ComputedPosition,
  RebalanceTargetRecord
} from '../../src/shared/types/domain'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(() => {
  while (openEngines.length > 0) {
    const e = openEngines.pop()!
    try {
      e.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeComputedPosition(overrides: {
  assetId: string
  symbol: string
  assetClass: ComputedPosition['asset']['assetClass']
  marketValueBaseMinor: number | null
  quantityScaled?: number
  pendingBuyAmountMinor?: number
  missingFx?: boolean
}): ComputedPosition {
  return {
    assetId: overrides.assetId,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    asset: {
      id: overrides.assetId,
      symbol: overrides.symbol,
      market: 'CN_ETF',
      assetClass: overrides.assetClass,
      name: overrides.symbol,
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'acc-1',
      groupId: 'grp-1',
      metadataJson: null,
      archived: false
    },
    quantityScaled: overrides.quantityScaled ?? toScaledQty(100),
    pendingBuyAmountMinor: overrides.pendingBuyAmountMinor ?? 0,
    avgCostUnitPriceScaled: toScaledPrice(500),
    costBasisMinor: 50_000_00,
    costBasisBaseMinor: 50_000_00,
    marketPriceScaled: overrides.marketValueBaseMinor === null ? null : toScaledPrice(500),
    priceSource: overrides.marketValueBaseMinor === null ? null : 'eastmoney',
    priceUnit: 'share',
    quoteAt: overrides.marketValueBaseMinor === null ? null : '2026-12-13T07:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: overrides.marketValueBaseMinor,
    marketValueBaseMinor: overrides.marketValueBaseMinor,
    fxRateToBaseMicros: overrides.missingFx ? null : 1_000_000,
    missingPrice: overrides.marketValueBaseMinor === null && !overrides.missingFx,
    missingFx: overrides.missingFx ?? false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: overrides.marketValueBaseMinor === null ? null : 0
  }
}

describe('v0.9.2 P0 correctness, privacy-default, index fallback & watchlist batching hardening', () => {
  it('[P0-01] suppresses false drift_bps alerts on missing quote/FX while keeping independent shortfall alerts firing', () => {
    const target: RebalanceTargetRecord = {
      id: 'tgt-1',
      groupScopeKey: 'ALL',
      templateName: 'Equal ETFs',
      targetLevel: 'holding',
      targetWeightsJson: JSON.stringify({ 'etf-a': 5000, 'etf-b': 5000 }),
      driftThresholdBps: 500,
      minTradeMinor: 100_00,
      updatedAt: '2026-12-13T00:00:00Z'
    }

    // ETF A has valid value (50,000), ETF B is missing a quote (null) -> MUST NOT fabricate +50%/-50% drift!
    const incompletePositions: ComputedPosition[] = [
      makeComputedPosition({ assetId: 'etf-a', symbol: '510300', assetClass: 'etf', marketValueBaseMinor: 50_000_00 }),
      makeComputedPosition({ assetId: 'etf-b', symbol: '510500', assetClass: 'etf', marketValueBaseMinor: null })
    ]

    const driftRes = computeScopeMaxDriftBps('ALL', incompletePositions, target)
    expect(driftRes.incompleteValuation).toBe(true)
    expect(driftRes.maxAbsDriftBps).toBe(0)

    // Pending USD fund subscription with quantityScaled === 0 & missing USD/CNY FX MUST also suppress false 5000 bps drift!
    const pendingMissingFxPositions: ComputedPosition[] = [
      makeComputedPosition({ assetId: 'etf-a', symbol: '510300', assetClass: 'etf', marketValueBaseMinor: 720_00 }),
      makeComputedPosition({
        assetId: 'etf-b',
        symbol: 'USD_FUND',
        assetClass: 'mutual_fund',
        marketValueBaseMinor: null,
        quantityScaled: 0,
        pendingBuyAmountMinor: 100_00,
        missingFx: true
      })
    ]
    const pendingDriftRes = computeScopeMaxDriftBps('ALL', pendingMissingFxPositions, target)
    expect(pendingDriftRes.incompleteValuation).toBe(true)
    expect(pendingDriftRes.maxAbsDriftBps).toBe(0)

    const rules: AlertRuleRecord[] = [
      {
        id: 'rule-drift',
        name: 'Portfolio Drift',
        kind: 'drift_bps',
        assetId: null,
        accountId: null,
        groupScopeKey: 'ALL',
        thresholdValue: 500,
        thresholdCurrency: null,
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-shortfall',
        name: 'Cash Shortfall',
        kind: 'shortfall',
        assetId: null,
        accountId: 'acc-1',
        groupScopeKey: null,
        thresholdValue: 1,
        thresholdCurrency: 'CNY',
        cooldownMinutes: 60,
        enabled: true,
        createdAt: '2026-12-01T00:00:00Z'
      }
    ]

    const triggered = evaluateAlertRules({
      rules,
      quotes: [],
      positions: incompletePositions,
      rebalanceTargets: [target],
      cashBalances: [],
      shortfalls: [
        {
          accountId: 'acc-1',
          currency: 'CNY',
          availableCashMinor: 100_00,
          frozenCashMinor: 0,
          totalDueMinor: 500_00,
          shortfallMinor: 400_00,
          items: []
        }
      ],
      lastFiredMap: {},
      nowIso: '2026-12-13T08:00:00Z'
    })

    expect(triggered.map((t) => t.kind)).toEqual(['shortfall'])

    // Once both valuations are present and genuinely drifted (80% vs 20%), drift_bps fires normally
    const completeDrifted: ComputedPosition[] = [
      makeComputedPosition({ assetId: 'etf-a', symbol: '510300', assetClass: 'etf', marketValueBaseMinor: 80_000_00 }),
      makeComputedPosition({ assetId: 'etf-b', symbol: '510500', assetClass: 'etf', marketValueBaseMinor: 20_000_00 })
    ]
    const triggeredComplete = evaluateAlertRules({
      rules,
      quotes: [],
      positions: completeDrifted,
      rebalanceTargets: [target],
      cashBalances: [],
      shortfalls: [],
      lastFiredMap: {},
      nowIso: '2026-12-13T08:00:00Z'
    })
    expect(triggeredComplete.map((t) => t.kind)).toEqual(['drift_bps'])
  })

  it('[P0-02] prevents historical look-ahead: filters future intel headlines by asOfDate and does not leak today live FX into past snapshots', () => {
    const dir = makeTempDir('hf-v092-lookahead-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(engine)

    // Seed one intel feed & two headlines: one on 2026-12-10, one in the future on 2026-12-12
    const feed = repos.portfolio.listIntelFeeds()[0]!
    expect(feed).toBeDefined()
    repos.portfolio.saveIntelItemsBatch(feed.id, [
      {
        id: 'item-past',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'Past Headline Dec 10',
        summaryText: 'Summary past',
        linkUrl: 'https://example.com/past',
        publishedAt: '2026-12-10T09:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-10T09:05:00Z'
      },
      {
        id: 'item-future',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'Future Headline Dec 12',
        summaryText: 'Summary future',
        linkUrl: 'https://example.com/future',
        publishedAt: '2026-12-12T09:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-12T09:05:00Z'
      }
    ])

    const pastPack = buildAgentContextPackFromRepos(
      repos as never,
      { asOfDate: '2026-12-10', strategyLens: 'rebalance_value' },
      { locale: 'en', now: () => new Date('2026-12-13T08:00:00Z') }
    )
    const titles = pastPack.pack.recentIntelHeadlines.map((h) => h.title)
    expect(titles).toContain('Past Headline Dec 10')
    expect(titles).not.toContain('Future Headline Dec 12')

    // Verify historical holding contributions & buy-and-hold do NOT change when today's live FX changes while past snapshots lack historical FX
    const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const accUsd = repos.portfolio.upsertAccount({
      name: 'USD Broker',
      accountType: 'broker',
      institution: 'Broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const aapl = repos.portfolio.upsertAsset({
      accountId: accUsd.id,
      groupId: investGroup.id,
      symbol: 'AAPL',
      name: 'Apple',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      assetId: aapl.id,
      accountId: accUsd.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(200),
      grossAmountMinor: toMinorUnits(2000, 'USD'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: toFxMicros(7.2),
      currency: 'USD'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: aapl.instrumentId!,
      tradeDate: '2026-12-01',
      observedAt: '2026-12-01T21:00:00Z',
      firstAvailableAt: '2026-12-01T21:00:00Z',
      priceScaled: toScaledPrice(200),
      currency: 'USD',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'manual'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: aapl.instrumentId!,
      tradeDate: '2026-12-02',
      observedAt: '2026-12-02T21:00:00Z',
      firstAvailableAt: '2026-12-02T21:00:00Z',
      priceScaled: toScaledPrice(210),
      currency: 'USD',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'manual'
    })
    engine.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('s1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T22:00:00Z', 1440000, 0, 1440000, 0, 1000000, 0, '{}'),
        ('s2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T22:00:00Z', 1512000, 0, 1512000, 0, 1050000, 0, '{}')`
    )

    // Mutate today's live fx_rates (2026-12-13) drastically from 7.2 to 9.5 and assert past 2026-12-01..2026-12-02 results are invariant!
    engine.run(
      `INSERT OR REPLACE INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
       VALUES ('USD/CNY', ?, '2026-12-13T08:00:00Z', '2026-12-13T08:00:00Z', 'live', NULL)`,
      toFxMicros(7.2)
    )
    const contribA = repos.portfolio.getHoldingContributions({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    const bnhA = repos.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })

    engine.run(
      `INSERT OR REPLACE INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
       VALUES ('USD/CNY', ?, '2026-12-13T09:00:00Z', '2026-12-13T09:00:00Z', 'live', NULL)`,
      toFxMicros(9.5)
    )
    const contribB = repos.portfolio.getHoldingContributions({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    const bnhB = repos.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })

    expect(contribB).toEqual(contribA)
    expect(bnhB).toEqual(bnhA)
    // Missing historical USD/CNY FX MUST return insufficient_data (NEVER falsely attribute stock return to cash_fx!)
    expect(contribA.status).toBe('insufficient_data')
    expect(contribA.items).toEqual([])
    expect(contribB.status).toBe('insufficient_data')
  })

  it('[R2 P0-02 / P1-04 / P1-08 / P1-09] blocks UTC cross-day & edited headlines, future prices/journals/watchlist, and scopes watchlist_batch strictly', () => {
    const dir = makeTempDir('hf-v092-r2-pit-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(engine)

    // 1. IPC listIntelItemsSchema preserves asOfDate
    expect(listIntelItemsSchema.parse({ asOfDate: '2026-12-10' })?.asOfDate).toBe('2026-12-10')

    // 2. UTC 17:00Z on Dec 10 is Dec 11 01:00 Asia/Shanghai -> MUST be excluded for asOfDate 2026-12-10;
    //    Edited title next day gets new fetched_at -> excluded; unchanged re-fetch preserves original fetched_at -> kept.
    const feed = repos.portfolio.listIntelFeeds()[0]!
    repos.portfolio.saveIntelItemsBatch(feed.id, [
      {
        id: 'item-stable',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'Stable Dec 10 Headline',
        summaryText: 'Unchanged body',
        linkUrl: 'https://example.com/stable',
        publishedAt: '2026-12-10T09:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-10T09:05:00Z'
      },
      {
        id: 'item-utc-nextday',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'UTC 17:00Z Shanghai Dec 11 Headline',
        summaryText: 'Cross-day',
        linkUrl: 'https://example.com/cross',
        publishedAt: '2026-12-10T17:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-10T17:01:00Z'
      },
      {
        id: 'item-edited',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'Original Dec 10 Title',
        summaryText: 'Original body',
        linkUrl: 'https://example.com/edited',
        publishedAt: '2026-12-10T08:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-10T08:05:00Z'
      }
    ])
    // Next day re-fetch: item-stable is unchanged; item-edited has its title rewritten with old publishedAt
    repos.portfolio.saveIntelItemsBatch(feed.id, [
      {
        id: 'item-stable',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'Stable Dec 10 Headline',
        summaryText: 'Unchanged body',
        linkUrl: 'https://example.com/stable',
        publishedAt: '2026-12-10T09:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-11T09:05:00Z'
      },
      {
        id: 'item-edited',
        feedId: feed.id,
        feedName: feed.name,
        region: feed.region,
        title: 'Rewritten Dec 11 Breaking Title',
        summaryText: 'Edited body',
        linkUrl: 'https://example.com/edited',
        publishedAt: '2026-12-10T08:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-12-11T09:05:00Z'
      }
    ])

    const dec10Intel = repos.portfolio.listIntelItems({ asOfDate: '2026-12-10' }).map((x) => x.title)
    expect(dec10Intel).toContain('Stable Dec 10 Headline')
    expect(dec10Intel).not.toContain('UTC 17:00Z Shanghai Dec 11 Headline')
    expect(dec10Intel).not.toContain('Rewritten Dec 11 Breaking Title')

    // 3. Future stop-loss journal (Dec 5) MUST NOT affect Dec 2 risk exposure;
    //    Future watchlist items (created Dec 13) MUST NOT enter Dec 10 pack;
    //    watchlist_batch with focusSymbols includes ONLY that batch's symbols & thesisNotes!
    const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const accCny = repos.portfolio.upsertAccount({
      name: 'CN Broker',
      accountType: 'broker',
      institution: 'Broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cnyAsset = repos.portfolio.upsertAsset({
      accountId: accCny.id,
      groupId: investGroup.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const trade1 = repos.portfolio.recordTrade({
      assetId: cnyAsset.id,
      accountId: accCny.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(400, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    const trade2 = repos.portfolio.recordTrade({
      assetId: cnyAsset.id,
      accountId: accCny.id,
      eventType: 'TRANSFER_EXTERNAL',
      eventDate: '2026-12-05',
      linkCashAccount: false,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(40, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    expect(trade1.event.id).toBeTruthy()
    engine.run(
      `INSERT INTO trade_journals (
        id, event_id, thesis, stop_loss_price_scaled, target_price_scaled
      ) VALUES ('tj-dec5', ?, 'Stop loss set on Dec 5', ?, NULL)`,
      trade2.event.id,
      toScaledPrice(5.0)
    )
    repos.portfolio.setManualQuoteOverride(cnyAsset.id, toScaledPrice(3.9))

    const dec2Risk = repos.portfolio.getRiskExposure({ scope: 'investment', asOfDate: '2026-12-02' }, 'en')
    const dec2StopFlag = dec2Risk.flags.find((f) => f.id === 'stop_loss_or_target')!
    expect(dec2StopFlag.status).not.toBe('alert')

    // Historical price revision on Dec 3 (first_available_at = Dec 3) MUST NOT alter Dec 2 Buy-and-Hold return
    repos.portfolio.recordPriceObservation({
      instrumentId: cnyAsset.instrumentId!,
      tradeDate: '2026-12-01',
      observedAt: '2026-12-01T07:00:00Z',
      firstAvailableAt: '2026-12-01T07:00:00Z',
      priceScaled: toScaledPrice(200),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'manual'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: cnyAsset.instrumentId!,
      tradeDate: '2026-12-02',
      observedAt: '2026-12-02T07:00:00Z',
      firstAvailableAt: '2026-12-02T07:00:00Z',
      priceScaled: toScaledPrice(210),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'manual'
    })
    engine.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('bh1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T15:00:00Z', 2000000, 0, 2000000, 0, 1000000, 0, ?),
        ('bh2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T15:00:00Z', 2100000, 0, 2100000, 0, 1050000, 0, ?)`,
      JSON.stringify({ assetPricesScaled: { [cnyAsset.id]: toScaledPrice(200) } }),
      JSON.stringify({ assetPricesScaled: { [cnyAsset.id]: toScaledPrice(210) } })
    )
    const bnhBeforeRevision = repos.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    // Revise Dec 2 observation on Dec 3 to 230
    repos.portfolio.recordPriceObservation({
      instrumentId: cnyAsset.instrumentId!,
      tradeDate: '2026-12-02',
      observedAt: '2026-12-03T07:00:00Z',
      firstAvailableAt: '2026-12-03T07:00:00Z',
      priceScaled: toScaledPrice(230),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'manual'
    })
    const bnhAfterRevision = repos.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    expect(bnhAfterRevision).toEqual(bnhBeforeRevision)

    // Watchlist created on Dec 13 excluded from Dec 10 pack; watchlist_batch scopes payload strictly to focusSymbols
    for (let i = 1; i <= 12; i += 1) {
      const sym = `WL${String(i).padStart(2, '0')}`
      repos.portfolio.addWatchlistItem({
        symbol: sym,
        name: `Watch ${sym}`,
        market: 'US',
        currency: 'USD',
        priceUnit: 'share',
        assetClass: 'equity_us',
        thesisNote: `Secret Thesis ${sym}`
      })
    }
    engine.run(`UPDATE watchlist_items SET created_at = '2026-12-09T08:00:00Z' WHERE symbol != 'WL12'`)
    engine.run(`UPDATE watchlist_items SET created_at = '2026-12-13T08:00:00Z' WHERE symbol = 'WL12'`)

    const dec10Pack = buildAgentContextPackFromRepos(
      repos as never,
      { asOfDate: '2026-12-10', strategyLens: 'rebalance_value' },
      { locale: 'en', now: () => new Date('2026-12-13T08:00:00Z') }
    )
    expect(dec10Pack.pack.watchlist.map((w) => w.symbol)).not.toContain('WL12')

    const batchPack = buildAgentContextPackFromRepos(
      repos as never,
      {
        asOfDate: '2026-12-13',
        strategyLens: 'rebalance_value',
        targetMode: 'watchlist_batch',
        focusSymbols: ['WL01', 'WL02'],
        includeAmounts: true
      },
      { locale: 'en', now: () => new Date('2026-12-13T08:00:00Z') }
    )
    expect(batchPack.pack.watchlist.map((w) => w.symbol)).toEqual(['WL01', 'WL02'])
    expect(batchPack.combinedPrompt).toContain('Secret Thesis WL01')
    expect(batchPack.combinedPrompt).not.toContain('Secret Thesis WL12')
    expect(batchPack.combinedPrompt).not.toContain('WL03')

    // R2 P1-05: fx_history with first_available_at > targetDate MUST be ignored; foreign calibration
    // principal flow without historical FX MUST fail closed (insufficient_data, invariant to live FX)
    const usdCalAcc = repos.portfolio.upsertAccount({
      name: 'USD Wealth Acct',
      accountType: 'bank',
      institution: 'USBank',
      defaultCurrency: 'USD',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const usdCalAsset = repos.portfolio.upsertAsset({
      accountId: usdCalAcc.id,
      groupId: investGroup.id,
      symbol: 'USD-CD',
      name: 'USD Fixed Note',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      currency: 'USD',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    engine.run(
      `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES ('USD/CNY', '2026-12-01', 7200000, 'test', '2026-12-01T08:00:00Z', '2026-12-01T08:00:00Z', 0)`
    )
    repos.portfolio.recordCalibration({
      assetId: usdCalAsset.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-12-01',
      observedBalanceMinor: toMinorUnits(1000, 'USD'),
      principalCostMinor: toMinorUnits(1000, 'USD')
    })
    repos.portfolio.recordCalibration({
      assetId: usdCalAsset.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-12-02',
      observedBalanceMinor: toMinorUnits(1500, 'USD'),
      principalCostMinor: toMinorUnits(1500, 'USD')
    })
    // Remove valid Dec 1 FX and leave ONLY a Dec 2 row whose first_available_at is Dec 5 (retroactive revision!)
    engine.run(`DELETE FROM fx_history WHERE pair = 'USD/CNY'`)
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_200_000,
          quoteAt: '2026-12-02T08:00:00Z',
          fetchedAt: '2026-12-02T08:00:00Z',
          source: 'test_hist',
          manualOverrideMicros: null
        }
      ],
      '2026-12-02'
    )
    // Revise Dec 2 FX rate on Dec 5 -> first_available_at must advance to Dec 5, hiding it from Dec 2!
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_350_000,
          quoteAt: '2026-12-05T08:00:00Z',
          fetchedAt: '2026-12-05T08:00:00Z',
          source: 'test_hist_revised',
          manualOverrideMicros: null
        }
      ],
      '2026-12-02'
    )
    const fxRowDec2 = engine.get<{ first_available_at: string }>(
      `SELECT first_available_at FROM fx_history WHERE pair = 'USD/CNY' AND rate_date = '2026-12-02'`
    )
    expect(fxRowDec2?.first_available_at).toBe('2026-12-05T08:00:00Z')
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_500_000,
          quoteAt: '2026-12-13T08:00:00Z',
          fetchedAt: '2026-12-13T08:00:00Z',
          source: 'test_live',
          manualOverrideMicros: null
        }
      ],
      '2026-12-13'
    )
    const contribMissingFxA = repos.portfolio.getHoldingContributions({
      fromDate: '2026-12-01',
      toDate: '2026-12-02'
    })
    expect(contribMissingFxA.status).toBe('insufficient_data')
    expect(contribMissingFxA.items).toEqual([])
    // Mutating live FX MUST NOT change historical contribution status or output
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 9_900_000,
          quoteAt: '2026-12-13T09:00:00Z',
          fetchedAt: '2026-12-13T09:00:00Z',
          source: 'test_live',
          manualOverrideMicros: null
        }
      ],
      '2026-12-13'
    )
    const contribMissingFxB = repos.portfolio.getHoldingContributions({
      fromDate: '2026-12-01',
      toDate: '2026-12-02'
    })
    expect(contribMissingFxB).toEqual(contribMissingFxA)
  })

  it('[P0-03] maps CN index 000922 to sh000922 (NEVER sz000922) on Tencent fallback and fails closed for unmapped index', async () => {
    const requestedUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      setProxy: async () => undefined,
      closeAllConnections: async () => undefined,
      fetch: async (url) => {
        requestedUrls.push(url)
        // Force EastMoney failure so fallback to Tencent runs
        if (url.includes('push2.eastmoney.com')) {
          return new Response('', { status: 503 })
        }
        if (url.includes('qt.gtimg.cn/q=sh000922')) {
          const fields = new Array(35).fill('0')
          fields[0] = '1'
          fields[1] = '中证红利'
          fields[2] = '000922'
          fields[3] = '5210.45'
          fields[4] = '5180.10'
          fields[30] = '20261213150000'
          return new Response(`v_sh000922="${fields.join('~')}";`, { status: 200 })
        }
        return new Response('', { status: 404 })
      }
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const svc = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-13T08:00:00Z')
    })

    const csiDiv = getBuiltinBenchmarkDefinitions('en').find((b) => b.code === 'CSIDIV')!
    const res = await svc.refreshBenchmarks([csiDiv])
    expect(res.points).toHaveLength(1)
    expect(res.points[0].source).toBe('tencent_qt')
    expect(requestedUrls.some((u) => u.includes('q=sh000922'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('sz000922'))).toBe(false)

    // Unmapped custom CN index MUST fail closed instead of falling back to stock exchange guessing
    const unmappedIndex = {
      ...csiDiv,
      id: 'bm-custom-idx',
      code: 'CUSTOM_IDX',
      symbol: '000999'
    }
    const unmappedUrlsBefore = requestedUrls.length
    const unmappedRes = await svc.refreshBenchmarks([unmappedIndex])
    expect(unmappedRes.points).toHaveLength(0)
    expect(requestedUrls.slice(unmappedUrlsBefore)).toEqual([])

    // R2 P1-06 & P1-07: Yahoo ^HSI requests ^HSI (NOT ^HSI.HK) and requires instrumentType === INDEX;
    // unmapped HK/US index rejects EQUITY; regular stock SZ000922 ignores untrusted tencentCode;
    // EastMoney SZ000922 for 1.000922 and Tencent wrong body prefix are rejected!
    const yahooUrls: string[] = []
    const yahooSession: ElectronSessionLike = {
      setProxy: async () => undefined,
      closeAllConnections: async () => undefined,
      fetch: async (url) => {
        yahooUrls.push(url)
        if (url.includes('finance/chart/%5EHSI')) {
          return new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '^HSI',
                      currency: 'HKD',
                      instrumentType: 'INDEX',
                      regularMarketPrice: 20150.5,
                      previousClose: 20000.0,
                      regularMarketTime: 1765612800
                    }
                  }
                ]
              }
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: '0700.HK',
                    currency: 'HKD',
                    instrumentType: 'EQUITY',
                    regularMarketPrice: 410.0,
                    previousClose: 405.0,
                    regularMarketTime: 1765612800
                  }
                }
              ]
            }
          }),
          { status: 200 }
        )
      }
    }
    const yClient = new QuoteSessionClient({ session: yahooSession })
    const hsiSynth = {
      id: 'bm-synth-hsi',
      symbol: '^HSI',
      market: 'HK' as const,
      assetClass: 'equity_hk' as const,
      name: 'Hang Seng',
      currency: 'HKD' as const,
      priceUnit: 'share' as const,
      quoteMode: 'auto' as const,
      trackingMode: 'ledger' as const,
      lotSizeScaled: 100_000_000,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'bm-synth-account',
      groupId: null,
      metadataJson: JSON.stringify({ instrumentType: 'index', yahooSymbol: '^HSI' }),
      archived: false
    }
    const hsiQuote = await yahooHkUsAdapter.fetchAssetQuote(
      hsiSynth,
      yClient,
      Date.parse('2026-12-13T08:00:00Z'),
      { instrumentType: 'index', yahooSymbol: '^HSI' }
    )
    expect(hsiQuote?.canonicalSymbol).toBe('^HSI')
    expect(yahooUrls.some((u) => u.includes('%5EHSI.HK'))).toBe(false)

    // Unmapped HK index 00700 and unmapped US:^CUSTOM MUST fail closed (never accept EQUITY or call Yahoo)
    const fakeHkIdx = {
      ...hsiSynth,
      id: 'bm-synth-fake-hk',
      symbol: '00700',
      metadataJson: null
    }
    expect(
      await yahooHkUsAdapter.fetchAssetQuote(
        fakeHkIdx,
        yClient,
        Date.parse('2026-12-13T08:00:00Z'),
        { instrumentType: 'index' }
      )
    ).toBeNull()
    const customUsIdx = {
      ...hsiSynth,
      id: 'bm-synth-custom-us',
      symbol: '^CUSTOM',
      market: 'US' as const,
      currency: 'USD' as const,
      metadataJson: null
    }
    const urlsBeforeCustomUs = yahooUrls.length
    expect(
      await yahooHkUsAdapter.fetchAssetQuote(
        customUsIdx,
        yClient,
        Date.parse('2026-12-13T08:00:00Z'),
        { instrumentType: 'index' }
      )
    ).toBeNull()
    expect(yahooUrls.slice(urlsBeforeCustomUs)).toEqual([])

    // Yahoo returning ^HSI.HK (even with instrumentType: INDEX) for mapped ^HSI MUST be rejected
    const badYahooClient = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async () =>
          new Response(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '^HSI.HK',
                      currency: 'HKD',
                      instrumentType: 'INDEX',
                      regularMarketPrice: 20450,
                      previousClose: 20200,
                      regularMarketTime: 1765612800
                    }
                  }
                ]
              }
            }),
            { status: 200 }
          )
      }
    })
    expect(
      await yahooHkUsAdapter.fetchAssetQuote(
        hsiSynth,
        badYahooClient,
        Date.parse('2026-12-13T08:00:00Z'),
        { instrumentType: 'index', yahooSymbol: '^HSI' }
      )
    ).toBeNull()

    // Regular stock SZ000922 — EVEN IF forged with id='bm-synth-user' and metadataJson.tencentCode='sh000922' —
    // MUST ignore metadataJson and query sz000922 / 0.000922!
    const untrustedUrls: string[] = []
    const badPrefixClient = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async (url) => {
          untrustedUrls.push(url)
          if (url.includes('push2.eastmoney.com')) {
            return new Response(
              JSON.stringify({
                data: {
                  f43: 5200,
                  f57: url.includes('secid=0.') ? 'BJ000922' : 'SZ000922',
                  f60: 5180,
                  f86: 1765612800
                }
              }),
              { status: 200 }
            )
          }
          const fields = new Array(35).fill('0')
          fields[0] = '51' // Shenzhen market code contradicting sh000922!
          fields[2] = '000922'
          fields[3] = '5200'
          fields[4] = '5180'
          fields[30] = '20261213150000'
          return new Response(`v_sh000922="${fields.join('~')}";`, { status: 200 })
        }
      }
    })
    const forgedIdStock = {
      ...hsiSynth,
      id: 'bm-synth-user',
      symbol: 'SZ000922',
      market: 'CN_A' as const,
      assetClass: 'equity_cn' as const,
      currency: 'CNY' as const,
      metadataJson: JSON.stringify({ tencentCode: 'sh000922', eastmoneySecid: '1.000922', instrumentType: 'index' })
    }
    await tencentCnAdapter.fetchAssetQuote(forgedIdStock, badPrefixClient, Date.parse('2026-12-13T08:00:00Z'))
    expect(untrustedUrls.some((u) => u.includes('q=sz000922'))).toBe(true)
    expect(untrustedUrls.some((u) => u.includes('q=sh000922'))).toBe(false)

    // EastMoney returning BJ000922 for bare 000922 (resolved SZ) MUST be rejected!
    const bareSzStock = { ...forgedIdStock, id: 'asset-bare-sz', symbol: '000922', metadataJson: null }
    expect(await eastmoneyCnAdapter.fetchAssetQuote(bareSzStock, badPrefixClient, Date.parse('2026-12-13T08:00:00Z'))).toBeNull()

    // EastMoney returning SZ000922 for Shanghai index secid 1.000922 MUST be rejected
    const shIdxSynth = {
      ...forgedIdStock,
      id: 'bm-synth-bm-csidiv',
      symbol: '000922',
      metadataJson: null
    }
    const shHint = { instrumentType: 'index' as const, eastmoneySecid: '1.000922', tencentCode: 'sh000922' }
    expect(
      await eastmoneyCnAdapter.fetchAssetQuote(shIdxSynth, badPrefixClient, Date.parse('2026-12-13T08:00:00Z'), shHint)
    ).toBeNull()
    // Tencent returning market code 51 (SZ) inside v_sh000922 MUST be rejected
    expect(
      await tencentCnAdapter.fetchAssetQuote(shIdxSynth, badPrefixClient, Date.parse('2026-12-13T08:00:00Z'), shHint)
    ).toBeNull()

    // R2-B: US stock HKD.N with Tencent market code 200 MUST NOT be misclassified as HK!
    const usHkdClient = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async () => {
          const fields = new Array(35).fill('0')
          fields[0] = '200'
          fields[1] = 'AMTD Digital'
          fields[2] = 'HKD.N'
          fields[3] = '3.50'
          fields[4] = '3.40'
          fields[30] = '20261213150000'
          return new Response(`v_usHKD="${fields.join('~')}";`, { status: 200 })
        }
      }
    })
    const usHkdAsset = {
      ...hsiSynth,
      id: 'asset-us-hkd',
      symbol: 'HKD',
      market: 'US' as const,
      assetClass: 'equity_us' as const,
      currency: 'USD' as const,
      metadataJson: null
    }
    const usHkdQuote = await tencentHkUsAdapter.fetchAssetQuote(usHkdAsset, usHkdClient, Date.parse('2026-12-13T08:00:00Z'))
    expect(usHkdQuote).not.toBeNull()
    expect(usHkdQuote?.canonicalSymbol).toBe('HKD')
  })

  it('[R3 Closure] blocks backfill future NAV/FX, midnight RSS, mutable historical watchlist/journals, multi-account shadow collision, out-of-batch signals, and migrates legacy demo.db', async () => {
    const dir = makeTempDir('hf-v92-r3-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(engine, {
      nowProvider: () => new Date('2026-12-13T08:00:00Z')
    })

    const investGroup = repos.portfolio.listGroups().find((g) => g.name.length > 0)!
    const acc1 = repos.portfolio.upsertAccount({
      name: 'Broker A',
      accountType: 'broker',
      institution: 'BrokerA',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const acc2 = repos.portfolio.upsertAccount({
      name: 'Broker B',
      accountType: 'broker',
      institution: 'BrokerB',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    // #2 Backfill snapshot MUST NOT freeze Dec 2 NAV that only became available on Dec 3 01:00 CST (Dec 2 17:00Z)
    const fundAsset = repos.portfolio.upsertAsset({
      accountId: acc1.id,
      groupId: investGroup.id,
      symbol: '110011',
      name: 'Test Fund',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      assetId: fundAsset.id,
      accountId: acc1.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    repos.portfolio.saveQuotesBatch([
      {
        assetId: fundAsset.id,
        officialPriceScaled: toScaledPrice(3),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 5000,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteAt: '2026-12-02T17:00:00Z',
        fetchedAt: '2026-12-02T17:00:00Z', // 2026-12-03 01:00 Asia/Shanghai!
        navDate: '2026-12-02',
        source: 'eastmoney_otc_nav',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const snaps = repos.portfolio.recordDailySnapshot('2026-12-02')
    const invSnap = snaps.find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!
    const parsedAudit = invSnap.valuationAuditJson ? JSON.parse(invSnap.valuationAuditJson) : {}
    expect(parsedAudit.assetPricesScaled?.[fundAsset.id]).toBeUndefined()

    // #4 Midnight-spanning RSS fetch stamps receipt time (next day), and unchanged dateless re-fetch preserves original published_at
    let clockStep = 0
    const intelSvc = new IntelService({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async () => {
          clockStep = 1 // Advance clock across Shanghai midnight DURING fetch!
          return new Response(
            `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Dateless Macro Brief</title><link>https://example.com/dateless-1</link><description>Same summary</description></item></channel></rss>`,
            { status: 200, headers: { 'content-type': 'application/rss+xml' } }
          )
        }
      },
      nowProvider: () =>
        clockStep === 0
          ? new Date('2026-12-10T15:59:59Z') // 2026-12-10 23:59:59+08:00
          : new Date('2026-12-10T16:00:02Z'), // 2026-12-11 00:00:02+08:00
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    })
    const feed = repos.portfolio.addCustomIntelFeed({
      name: 'Midnight Feed',
      url: 'https://example.com/rss.xml',
      region: 'cn',
      licenseNote: 'public'
    })
    const outcome = await intelSvc.refreshFeeds([feed], { force: true })
    const fetchedItems = outcome.feedUpdates[0].items ?? []
    expect(fetchedItems).toHaveLength(1)
    expect(fetchedItems[0].fetchedAt).toBe('2026-12-10T16:00:02.000Z')
    repos.portfolio.saveIntelItemsBatch(feed.id, fetchedItems)
    expect(repos.portfolio.listIntelItems({ asOfDate: '2026-12-10' }).map((i) => i.title)).not.toContain(
      'Dateless Macro Brief'
    )
    expect(repos.portfolio.listIntelItems({ asOfDate: '2026-12-11' }).map((i) => i.title)).toContain(
      'Dateless Macro Brief'
    )
    // Re-fetch identical dateless item on Dec 12 -> must STILL remain visible on Dec 11!
    repos.portfolio.saveIntelItemsBatch(feed.id, [
      {
        ...fetchedItems[0],
        publishedAt: '2026-12-12T08:00:00.000Z',
        fetchedAt: '2026-12-12T08:00:00.000Z'
      }
    ])
    expect(repos.portfolio.listIntelItems({ asOfDate: '2026-12-11' }).map((i) => i.title)).toContain(
      'Dateless Macro Brief'
    )

    // #5 lookupHistoricalFxRate ignores direct/inverse rows with first_available_at > eventDate
    engine.run(
      `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES ('EUR/CNY', '2026-12-02', 7800000, 'test', '2026-12-02T08:00:00Z', '2026-12-03T08:00:00Z', 0)`
    )
    expect(repos.portfolio.lookupHistoricalFxRate('EUR', '2026-12-02', 'CNY')).toBeNull()

    // #8 Watchlist created Dec 9, updated Dec 11 -> Dec 10 historical pack omits future thesis/target/latestPrice
    const wl = repos.portfolio.addWatchlistItem({
      symbol: 'WLHIST',
      name: 'Hist Watch',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      targetBuyPriceScaled: toScaledPrice(100),
      thesisNote: 'Future Dec 11 Thesis'
    })
    engine.run(
      `UPDATE watchlist_items
       SET created_at = '2026-12-09T08:00:00Z',
           updated_at = '2026-12-11T08:00:00Z',
           latest_price_scaled = ?,
           latest_quote_at = '2026-12-11T08:00:00Z',
           latest_quote_fetched_at = '2026-12-11T08:00:00Z'
       WHERE id = ?`,
      toScaledPrice(85),
      wl.id
    )
    const dec10HistPack = buildAgentContextPackFromRepos(
      repos as never,
      { asOfDate: '2026-12-10', strategyLens: 'rebalance_value', includeAmounts: true },
      { locale: 'en', now: () => new Date('2026-12-13T08:00:00Z') }
    )
    const wlHistEntry = dec10HistPack.pack.watchlist.find((w) => w.symbol === 'WLHIST')!
    expect(wlHistEntry).toBeTruthy()
    expect(wlHistEntry.thesisNote ?? null).toBeNull()
    expect(wlHistEntry.distanceToTargetPct).toBeNull()
    expect(dec10HistPack.combinedPrompt).not.toContain('Future Dec 11 Thesis')

    // #8 Stop-loss added to an old Dec 1 trade MUST NOT alert on historical Dec 2 risk exposure
    engine.run(
      `INSERT INTO trade_journals (id, event_id, thesis, stop_loss_price_scaled, target_price_scaled)
       SELECT 'tj-old-edit', id, 'Added later', ?, NULL FROM ledger_events WHERE event_date = '2026-12-01' LIMIT 1`,
      toScaledPrice(10)
    )
    const dec2RiskHist = repos.portfolio.getRiskExposure({ scope: 'investment', asOfDate: '2026-12-02' }, 'en')
    expect(dec2RiskHist.flags.find((f) => f.id === 'stop_loss_or_target')?.status).toBe('unavailable')

    // #9 & R2-C: IPC schema rejects watchlist_batch + empty focusSymbols; portfolio + focusSymbols preserves all watchlist;
    // watchlist_batch trims matchedSymbols & saveAnalysisResult enforces allowlist + deduplication
    expect(buildAgentContextPackSchema.safeParse({ targetMode: 'watchlist_batch', focusSymbols: [] }).success).toBe(false)
    expect(runLocalAgentAnalysisSchema.safeParse({ targetMode: 'watchlist_batch', focusSymbols: [] }).success).toBe(false)

    repos.portfolio.addWatchlistItem({
      symbol: 'WLKEEP',
      name: 'Keep Watch',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })
    const portfolioFocusPack = buildAgentContextPackFromRepos(
      repos as never,
      { asOfDate: '2026-12-13', strategyLens: 'rebalance_value', targetMode: 'portfolio', focusSymbols: ['WLHIST'] },
      { locale: 'en', now: () => new Date('2026-12-13T08:00:00Z') }
    )
    expect(portfolioFocusPack.pack.watchlist.map((w) => w.symbol)).toContain('WLKEEP')

    const savedBatch = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Batch 1',
        summary: 'Summary',
        marketRegime: 'neutral',
        portfolioDiagnosis: ['ok'],
        actionPlan: ['ok'],
        riskWarnings: [],
        disclaimer: 'For reference only',
        signals: [
          {
            symbol: 'WLHIST',
            name: 'Hist Watch',
            market: 'US',
            rawScore: 70,
            adjustedScore: 70,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'First',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          },
          {
            symbol: 'WLHIST',
            name: 'Hist Watch Dup',
            market: 'US',
            rawScore: 65,
            adjustedScore: 65,
            rawAction: 'watch',
            finalAction: 'watch',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'low',
            thesis: 'Duplicate',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          },
          {
            symbol: 'WLOUTSIDE',
            name: 'Out of Batch',
            market: 'US',
            rawScore: 80,
            adjustedScore: 80,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            thesis: 'Hallucinated out-of-batch',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          }
        ]
      },
      warnings: [],
      provider: 'codex',
      modelLabel: 'test',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-13',
      rawResponseText: '{}',
      promptHash: 'hash-1',
      contextPackSummary: {},
      allowedFocusSymbols: ['WLHIST']
    })
    expect(savedBatch.signals.map((s) => s.symbol)).toEqual(['WLHIST'])
    expect(savedBatch.warnings.length).toBeGreaterThanOrEqual(2)

    // R2-A: Two accounts holding the same ETF with different Day 2 frozen audit prices -> 0 bp timing alpha!
    const etf1 = repos.portfolio.upsertAsset({
      accountId: acc1.id,
      groupId: investGroup.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const etf2 = repos.portfolio.upsertAsset({
      accountId: acc2.id,
      groupId: investGroup.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    // Use isolated DB for clean 2-account shadow verification
    const dir2 = makeTempDir('hf-v92-r2a-')
    const paths2 = resolveStoragePaths(dir2)
    ensureStorageDirectories(paths2)
    const eng2 = trackEngine(new SqliteEngine(paths2.realDbPath))
    initializeFreshDatabase(eng2, { profile: 'real', baseCurrency: 'CNY' })
    const repos2 = createRepositories(eng2, { nowProvider: () => new Date('2026-12-13T08:00:00Z') })
    const g2 = repos2.portfolio.listGroups()[0]!
    const a1 = repos2.portfolio.upsertAccount({
      name: 'A1',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: g2.id
    })
    const a2 = repos2.portfolio.upsertAccount({
      name: 'A2',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: g2.id
    })
    const s1 = repos2.portfolio.upsertAsset({
      accountId: a1.id,
      groupId: g2.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const s2 = repos2.portfolio.upsertAsset({
      accountId: a2.id,
      groupId: g2.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    expect(etf1.instrumentId).toBe(etf2.instrumentId)
    for (const [asset, acc] of [
      [s1, a1],
      [s2, a2]
    ] as const) {
      repos2.portfolio.recordTrade({
        assetId: asset.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    eng2.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('ma1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 40000, 0, 40000, 0, 1000000, 0, ?),
        ('ma2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T08:00:00Z', 50000, 0, 50000, 0, 1250000, 0, ?)`,
      JSON.stringify({ assetPricesScaled: { [s1.id]: toScaledPrice(2), [s2.id]: toScaledPrice(2) } }),
      JSON.stringify({ assetPricesScaled: { [s1.id]: toScaledPrice(2), [s2.id]: toScaledPrice(3) } })
    )
    const maBh = repos2.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    expect(maBh.status).toBe('ok')
    expect(maBh.timingAlpha).toBe(0)

    // R2-D: Legacy pre-0.9.2 demo.db (with T16:00:00.000Z seed timestamps) auto-normalizes on openProfile('demo')
    const demoDir = makeTempDir('hf-v92-legacy-demo-')
    const demoPaths = resolveStoragePaths(demoDir)
    ensureStorageDirectories(demoPaths)
    const pm = new ProfileManager(demoPaths)
    const firstOpen = pm.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    expect(firstOpen.health.state).toBe('healthy')
    // Simulate legacy pre-0.9.2 T16:00:00.000Z timestamps in demo.db (without one-time normalization marker)
    firstOpen.engine!.run(`DELETE FROM app_meta WHERE key = 'demo_legacy_ts_normalized_v1'`)
    firstOpen.engine!.run(
      `UPDATE price_observations SET observed_at = trade_date || 'T16:00:00.000Z', first_available_at = trade_date || 'T16:00:00.000Z' WHERE id LIKE 'demo-obs-%'`
    )
    firstOpen.engine!.run(
      `UPDATE fx_history SET observed_at = rate_date || 'T16:00:00.000Z', first_available_at = rate_date || 'T16:00:00.000Z' WHERE source = 'eastmoney_fx'`
    )
    pm.close()
    const reopened = pm.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    try {
      const demoRepos = createRepositories(reopened.engine!, {
        nowProvider: () => new Date('2026-12-11T10:00:00Z')
      })
      const demoBh = demoRepos.portfolio.getBuyAndHoldComparison({ scope: 'investment', groupScopeKey: 'ALL' })
      expect(demoBh.status).toBe('ok')
      expect(demoBh.points).toHaveLength(30)
    } finally {
      pm.close()
    }
  })

  it('[R3 Final Verification] proves all 11 pre-release audit counterexamples are closed (midnight quotes, D3 re-fetch backfill, manual FX override, non-Yahoo ^HSI.HK, historical name/intel, R3-B ratio-only unmasking, market allowlist, staggered dividends, R3-C post-anchor demo)', async () => {
    // 1. #2 Midnight-spanning quote & FX fetch stamps POST-response receipt time (next Shanghai day)
    let quoteClockStep = 0
    const midnightSession: ElectronSessionLike = {
      setProxy: async () => undefined,
      closeAllConnections: async () => undefined,
      fetch: async (url) => {
        quoteClockStep = 1 // Advance across 00:00:00+08:00 during network fetch!
        if (url.includes('api.fund.eastmoney.com')) {
          return new Response(
            JSON.stringify({
              ErrCode: 0,
              Data: { LSJZList: [{ FSRQ: '2026-12-02', DWJZ: '3.0000', JZZZL: '50.00' }] }
            }),
            { status: 200 }
          )
        }
        if (url.includes('frankfurter.app')) {
          return new Response(
            JSON.stringify({ base: 'USD', date: '2026-12-02', rates: { CNY: 7.25 } }),
            { status: 200 }
          )
        }
        return new Response('', { status: 404 })
      }
    }
    const qClient = new QuoteSessionClient({ session: midnightSession })
    const qSvc = new QuoteService({
      sessionClient: qClient,
      nowProvider: () =>
        quoteClockStep === 0
          ? Date.parse('2026-12-02T15:59:59Z') // 2026-12-02 23:59:59+08:00
          : Date.parse('2026-12-02T16:00:02Z') // 2026-12-03 00:00:02+08:00
    })
    const otcAsset = {
      id: 'ast-midnight-fund',
      symbol: '110011',
      market: 'CN_OTC_FUND' as const,
      assetClass: 'mutual_fund' as const,
      name: 'Midnight Fund',
      currency: 'CNY' as const,
      priceUnit: 'unit_nav' as const,
      quoteMode: 'auto' as const,
      trackingMode: 'ledger' as const,
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'acc-1',
      groupId: null,
      metadataJson: null,
      archived: false
    }
    const refreshOut = await qSvc.refreshQuotes([otcAsset], ['USD/CNY'])
    expect(refreshOut.quotes).toHaveLength(1)
    expect(refreshOut.quotes[0].fetchedAt).toBe('2026-12-02T16:00:02.000Z')
    expect(refreshOut.fxRates).toHaveLength(1)
    expect(refreshOut.fxRates[0].fetchedAt).toBe('2026-12-02T16:00:02.000Z')

    // 2. #6 Non-Yahoo (EastMoney / Tencent) returning ^HSI.HK for ^HSI MUST be rejected before .HK stripping!
    const hsiBm = getBuiltinBenchmarkDefinitions('en').find((b) => b.code === 'HSI')!
    const badHsiSvc = new QuoteService({
      sessionClient: new QuoteSessionClient({
        session: {
          setProxy: async () => undefined,
          closeAllConnections: async () => undefined,
          fetch: async (url) => {
            if (url.includes('push2.eastmoney.com')) {
              return new Response(
                JSON.stringify({ data: { f43: 20450, f57: '^HSI.HK', f60: 20200, f86: 1765612800 } }),
                { status: 200 }
              )
            }
            if (url.includes('qt.gtimg.cn')) {
              const fields = new Array(35).fill('0')
              fields[0] = '100'
              fields[2] = '^HSI.HK'
              fields[3] = '20450'
              fields[4] = '20200'
              fields[30] = '20261213150000'
              return new Response(`v_hkHSI="${fields.join('~')}";`, { status: 200 })
            }
            return new Response('', { status: 404 })
          }
        }
      }),
      nowProvider: () => Date.parse('2026-12-13T08:00:00Z')
    })
    const badHsiRes = await badHsiSvc.refreshBenchmarks([hsiBm])
    expect(badHsiRes.points).toHaveLength(0)

    // 3. #5 & R3-A: Backfill snapshot ignores D3 manual FX override (9.50 -> keeps 7.20) AND recovers
    //    legitimate D2 official observation after D3 same-price re-fetch!
    const dir = makeTempDir('hf-v92-r3-final-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const eng = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(eng, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(eng, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const grp = repos.portfolio.listGroups()[0]!
    const usdBroker = repos.portfolio.upsertAccount({
      name: 'USD Broker',
      accountType: 'broker',
      institution: 'IB',
      defaultCurrency: 'USD',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grp.id
    })
    const cnBroker = repos.portfolio.upsertAccount({
      name: 'CN Broker',
      accountType: 'broker',
      institution: 'HT',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grp.id
    })
    const fund = repos.portfolio.upsertAsset({
      accountId: cnBroker.id,
      groupId: grp.id,
      symbol: '110011',
      name: 'Fund R3A',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    repos.portfolio.recordTrade({
      assetId: fund.id,
      accountId: cnBroker.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    // D2 18:00 CST (10:00Z) official NAV = 3.0 -> saved to price_observations with first_available_at = D2
    repos.portfolio.saveQuotesBatch([
      {
        assetId: fund.id,
        officialPriceScaled: toScaledPrice(3),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 5000,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteAt: '2026-12-02T10:00:00Z',
        fetchedAt: '2026-12-02T10:00:00Z',
        navDate: '2026-12-02',
        source: 'eastmoney_otc_nav',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // D3 01:00 CST (Dec 2 17:00Z) re-fetches IDENTICAL NAV = 3.0 -> quotes_cache.fetched_at advances to D3!
    repos.portfolio.saveQuotesBatch([
      {
        assetId: fund.id,
        officialPriceScaled: toScaledPrice(3),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 5000,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteAt: '2026-12-02T10:00:00Z',
        fetchedAt: '2026-12-02T17:00:00Z',
        navDate: '2026-12-02',
        source: 'eastmoney_otc_nav',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // #5 Seed D2 FX = 7.20 in fx_rates (WITHOUT fx_history on D2) and set D3 manual FX override = 9.50!
    eng.run(
      `INSERT OR REPLACE INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
       VALUES ('USD/CNY', ?, '2026-12-02T08:00:00Z', '2026-12-02T08:00:00Z', 'eastmoney_fx', ?)`,
      toFxMicros(7.2),
      toFxMicros(9.5)
    )
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-02',
      accountId: usdBroker.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'USD'),
      txFxRateMicros: toFxMicros(7.2),
      currency: 'USD'
    })
    const d2Snaps = repos.portfolio.recordDailySnapshot('2026-12-02')
    const d2Inv = d2Snaps.find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!
    const d2Audit = JSON.parse(d2Inv.valuationAuditJson!)
    // R3-A: Fund valued at 3.00 (¥300) NOT missingPrice!
    expect(d2Audit.assetPricesScaled[fund.id]).toBe(toScaledPrice(3))
    // #5: USD/CNY frozen at 7.20 NOT 9.50!
    expect(d2Audit.fxRatesMicros['USD/CNY']).toBe(toFxMicros(7.2))
    expect(d2Inv.totalAssetsMinor).toBe(toMinorUnits(300 + 720, 'CNY'))

    // 4. #8 Historical watchlist name & historical intel keyword matching
    const renamedWl = repos.portfolio.addWatchlistItem({
      symbol: 'RNM1',
      name: 'Old Name Dec 9',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })
    eng.run(
      `UPDATE watchlist_items SET name = 'Future Name Dec 11', created_at = '2026-12-01T08:00:00Z', updated_at = '2026-12-03T08:00:00Z' WHERE id = ?`,
      renamedWl.id
    )
    const dec2Pack = buildAgentContextPackFromRepos(
      repos as never,
      { asOfDate: '2026-12-02', strategyLens: 'rebalance_value', includeAmounts: true },
      { locale: 'en', now: () => new Date('2026-12-03T08:00:00Z') }
    )
    expect(dec2Pack.combinedPrompt).not.toContain('Future Name Dec 11')

    const bbbWl = repos.portfolio.addWatchlistItem({
      symbol: 'BBB',
      name: 'Beta Corp',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })
    eng.run(`UPDATE watchlist_items SET created_at = '2026-12-03T08:00:00Z', updated_at = '2026-12-03T08:00:00Z' WHERE id = ?`, bbbWl.id)
    const feed = repos.portfolio.addCustomIntelFeed({
      name: 'Hist Intel',
      url: 'https://example.com/hist-intel.xml',
      region: 'global',
      licenseNote: 'public'
    })
    repos.portfolio.saveIntelItemsBatch(feed.id, [
      {
        id: 'intel-bbb-dec2',
        feedId: feed.id,
        feedName: feed.name,
        region: 'global',
        title: 'BBB announces new dividend',
        summaryText: 'Beta Corp update',
        linkUrl: 'https://example.com/bbb-news',
        publishedAt: '2026-12-02T08:00:00Z',
        fetchedAt: '2026-12-02T08:00:00Z',
        matchedSymbols: []
      }
    ])
    const dec2Intel = repos.portfolio.listIntelItems({ asOfDate: '2026-12-02' })
    expect(dec2Intel[0].matchedSymbols).not.toContain('BBB')
    const dec3Intel = repos.portfolio.listIntelItems({ asOfDate: '2026-12-03' })
    expect(dec3Intel[0].matchedSymbols).toContain('BBB')

    // 5. #9 & R3-B: >30 focus cap in shared builder, market-aware allowlist (US:AAA vs HK:AAA),
    //    and ratio-only ITEM-1 (^HSI) / FOCUS-1 (MYCUSTOM) unmasking!
    const thirtyOne = Array.from({ length: 31 }, (_, i) => `SYM${i + 1}`)
    expect(() =>
      buildAgentContextPackFromRepos(
        repos as never,
        { asOfDate: '2026-12-03', strategyLens: 'rebalance_value', targetMode: 'watchlist_batch', focusSymbols: thirtyOne },
        { locale: 'en', now: () => new Date('2026-12-03T08:00:00Z') }
      )
    ).toThrow()

    repos.portfolio.addWatchlistItem({
      symbol: 'AAA',
      name: 'US Triple A',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us'
    })
    repos.portfolio.addWatchlistItem({
      symbol: '^HSI',
      name: 'Hang Seng Index',
      market: 'HK',
      currency: 'HKD',
      priceUnit: 'share',
      assetClass: 'equity_hk'
    })
    const { scopeBinding: marketBinding } = buildAgentContextPackWithScopeMeta(
      repos as never,
      {
        asOfDate: '2026-12-03',
        strategyLens: 'rebalance_value',
        targetMode: 'watchlist_batch',
        focusSymbols: ['AAA', '^HSI'],
        privacyRatioOnly: true
      },
      { locale: 'en', now: () => new Date('2026-12-03T08:00:00Z') }
    )
    // ^HSI was projected to an opaque ITEM-* token in ratio-only mode
    const hsiProjectedToken = Object.entries(marketBinding.reverseSymbolMap).find(
      ([, target]) => target.symbol === '^HSI'
    )?.[0]
    expect(hsiProjectedToken).toMatch(/^ITEM-\d+$/)

    const savedScoped = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Scoped Batch',
        summary: 'Summary',
        marketRegime: 'neutral',
        portfolioDiagnosis: ['ok'],
        actionPlan: ['ok'],
        riskWarnings: [],
        disclaimer: 'Ref only',
        signals: [
          {
            symbol: 'AAA',
            name: 'US AAA',
            market: 'US',
            rawScore: 70,
            adjustedScore: 70,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'Valid US AAA',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          },
          {
            symbol: 'AAA',
            name: 'Wrong Market HK AAA',
            market: 'HK',
            rawScore: 75,
            adjustedScore: 75,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'Cross-market leak',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          },
          {
            symbol: hsiProjectedToken!,
            name: 'Projected HSI',
            rawScore: 65,
            adjustedScore: 65,
            rawAction: 'watch',
            finalAction: 'watch',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'Ratio-only unmasked HSI',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          }
        ]
      },
      warnings: [],
      provider: 'codex',
      modelLabel: 'test',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-03',
      rawResponseText: '{}',
      promptHash: 'hash-r3b',
      contextPackSummary: {},
      scopeBinding: marketBinding
    })
    // US:AAA saved, HK:AAA dropped, ITEM-* unmasked back to ^HSI (HK) and saved!
    expect(savedScoped.signals.map((s) => `${s.market}:${s.symbol}`)).toEqual(['US:AAA', 'HK:^HSI'])

    // Untracked custom single symbol MYCUSTOM -> FOCUS-1 unmasked back to MYCUSTOM and saved!
    const { scopeBinding: customBinding } = buildAgentContextPackWithScopeMeta(
      repos as never,
      {
        asOfDate: '2026-12-03',
        strategyLens: 'rebalance_value',
        targetMode: 'single_symbol',
        focusSymbols: ['MYCUSTOM'],
        privacyRatioOnly: true
      },
      { locale: 'en', now: () => new Date('2026-12-03T08:00:00Z') }
    )
    expect(customBinding.reverseSymbolMap['FOCUS-1']).toEqual({ symbol: 'MYCUSTOM', market: null })
    const savedCustom = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Custom Single',
        summary: 'Summary',
        marketRegime: 'neutral',
        portfolioDiagnosis: ['ok'],
        actionPlan: ['ok'],
        riskWarnings: [],
        disclaimer: 'Ref only',
        signals: [
          {
            symbol: 'FOCUS-1',
            name: 'Custom',
            rawScore: 60,
            adjustedScore: 60,
            rawAction: 'watch',
            finalAction: 'watch',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'low',
            thesis: 'Custom unmasked',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          }
        ]
      },
      warnings: [],
      provider: 'codex',
      modelLabel: 'test',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-03',
      rawResponseText: '{}',
      promptHash: 'hash-focus-1',
      contextPackSummary: {},
      scopeBinding: customBinding
    })
    expect(savedCustom.signals.map((s) => s.symbol)).toEqual(['MYCUSTOM'])

    // 6. R2-A: Multi-account staggered dividends (Account A Day 2 ¥10, Account B Day 3 ¥10) -> 0 bp timing alpha!
    const divDir = makeTempDir('hf-v92-r2a-div-')
    const divPaths = resolveStoragePaths(divDir)
    ensureStorageDirectories(divPaths)
    const divEng = trackEngine(new SqliteEngine(divPaths.realDbPath))
    initializeFreshDatabase(divEng, { profile: 'real', baseCurrency: 'CNY' })
    const divRepos = createRepositories(divEng, { nowProvider: () => new Date('2026-12-10T08:00:00Z') })
    const dg = divRepos.portfolio.listGroups()[0]!
    const da1 = divRepos.portfolio.upsertAccount({
      name: 'DivA',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: dg.id
    })
    const da2 = divRepos.portfolio.upsertAccount({
      name: 'DivB',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: dg.id
    })
    const de1 = divRepos.portfolio.upsertAsset({
      accountId: da1.id,
      groupId: dg.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const de2 = divRepos.portfolio.upsertAsset({
      accountId: da2.id,
      groupId: dg.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    for (const [ast, acc] of [
      [de1, da1],
      [de2, da2]
    ] as const) {
      divRepos.portfolio.recordTrade({
        assetId: ast.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    // Account A receives ¥10 dividend on Dec 2; Account B receives ¥10 dividend on Dec 3 (zero trades!)
    divRepos.portfolio.recordTrade({
      assetId: de1.id,
      accountId: da1.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    divRepos.portfolio.recordTrade({
      assetId: de2.id,
      accountId: da2.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-03',
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    const pricesJson = JSON.stringify({
      assetPricesScaled: { [de1.id]: toScaledPrice(2), [de2.id]: toScaledPrice(2) }
    })
    divEng.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('dv1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 40000, 0, 40000, 0, 1000000, 0, ?),
        ('dv2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T08:00:00Z', 41000, 0, 41000, 0, 1025000, 0, ?),
        ('dv3', 'investment', 'ALL', '2026-12-03', 'CNY', 1, '2026-12-03T08:00:00Z', 42000, 0, 42000, 0, 1050000, 0, ?)`,
      pricesJson,
      pricesJson,
      pricesJson
    )
    const divBh = divRepos.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-03' })
    expect(divBh.status).toBe('ok')
    expect(divBh.timingAlpha).toBe(0)

    // 7. R3-C: Post-anchor live benchmark point in demo.db MUST NOT be rewritten by legacy demo normalizer
    const demoDir2 = makeTempDir('hf-v92-r3c-demo-')
    const demoPaths2 = resolveStoragePaths(demoDir2)
    ensureStorageDirectories(demoPaths2)
    const pm2 = new ProfileManager(demoPaths2)
    const opened2 = pm2.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    opened2.engine!.run(
      `INSERT INTO benchmark_points (benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at)
       VALUES ('bm-csi300', '2026-12-17', ?, 'CNY', 'eastmoney_index', 0, '2026-12-17T16:00:00.000Z')`,
      toScaledPrice(4100)
    )
    pm2.close()
    const reopened2 = pm2.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    try {
      const postAnchor = reopened2.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM benchmark_points WHERE benchmark_id = 'bm-csi300' AND point_date = '2026-12-17'`
      )
      expect(postAnchor?.first_available_at).toBe('2026-12-17T16:00:00.000Z')
    } finally {
      pm2.close()
    }
  })

  it('[P0-04 / P1-06 / P1-10] enforces conservative privacy default, >30 watchlist auto-batching, signal transitions, and 0.9.2 manifest sync', () => {
    // P0-04 / P2-11 default privacy & consistent flag precedence
    expect(DEFAULT_LOCAL_AGENT_CONFIG.includeAmounts).toBe(false)
    expect(DEFAULT_LOCAL_AGENT_CONFIG.privacyMode).toBe('privacy_ratio_only')
    expect(resolveAgentPrivacyFlags(undefined, false)).toEqual({
      includeAmounts: false,
      privacyRatioOnly: true,
      privacyMode: 'privacy_ratio_only'
    })
    expect(resolveAgentPrivacyFlags({ privacyRatioOnly: false }, false)).toEqual({
      includeAmounts: true,
      privacyRatioOnly: false,
      privacyMode: 'full_amounts'
    })
    expect(resolveAgentPrivacyFlags({ privacyRatioOnly: true, includeAmounts: true }, true)).toEqual({
      includeAmounts: false,
      privacyRatioOnly: true,
      privacyMode: 'privacy_ratio_only'
    })
    expect(typeof buildAnalysisContextPack).toBe('function')

    // P1-06 watchlist chunking for 35 symbols -> 5 chunks <= 8 each
    const many = Array.from({ length: 35 }, (_, i) => `sym${i + 1}`)
    const chunks = chunkWatchlistSymbols([...many, 'SYM1', '  '])
    expect(chunks.length).toBe(Math.ceil(35 / WATCHLIST_AUTO_BATCH_SIZE))
    expect(chunks.every((c: string[]) => c.length <= WATCHLIST_AUTO_BATCH_SIZE)).toBe(true)
    expect(chunks.flat()).toHaveLength(35)

    // P1-06 signal state machine never allows re-activating non-active statuses
    for (const status of ['expired', 'invalidated', 'closed', 'archived'] as const) {
      expect(canTransitionSignalStatus(status, 'active')).toBe(false)
    }
    expect(canTransitionSignalStatus('archived', 'closed')).toBe(false)
    expect(canTransitionSignalStatus('archived', 'active')).toBe(false)
    expect(canTransitionSignalStatus('closed', 'archived')).toBe(true)

    // P1-10 manifest versions all match desktop/package.json (2.0.0)
    const repoRoot = path.resolve(__dirname, '..', '..', '..')
    const desktopPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop', 'package.json'), 'utf8'))
    const marketplace = JSON.parse(
      fs.readFileSync(path.join(repoRoot, '.agents', 'plugins', 'marketplace.json'), 'utf8')
    )
    const codexPlugin = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'plugin', '.codex-plugin', 'plugin.json'), 'utf8')
    )
    const claudePlugin = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')
    )
    expect(desktopPkg.version).toBe('2.0.0')
    expect(marketplace.version).toBe('2.0.0')
    expect(marketplace.plugins[0].version).toBe('2.0.0')
    expect(codexPlugin.version).toBe('2.0.0')
    expect(claudePlugin.version).toBe('2.0.0')
  })

  it('[R4 Final Closure] closes shared manual-override bleed, US overnight spot backfill, opaque ticker collision, same-day dividend+sell-all, historical asset rename/symbol lock, ambiguous market allowlist, and one-time demo normalizer', () => {
    // 1. R4-A: Two accounts sharing one ETF — Account A sets manual override 3 on Day 2,
    //    Account B re-fetches official price 2 on Day 3 -> Day 2 backfill values A=300, B=200, total=500 (NEVER 600!)
    const dirA = makeTempDir('hf-v92-r4a-')
    const pathsA = resolveStoragePaths(dirA)
    ensureStorageDirectories(pathsA)
    const engA = trackEngine(new SqliteEngine(pathsA.realDbPath))
    initializeFreshDatabase(engA, { profile: 'real', baseCurrency: 'CNY' })
    const reposA = createRepositories(engA, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const grpA = reposA.portfolio.listGroups()[0]!
    const accA = reposA.portfolio.upsertAccount({
      name: 'Broker A',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grpA.id
    })
    const accB = reposA.portfolio.upsertAccount({
      name: 'Broker B',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grpA.id
    })
    const etfA = reposA.portfolio.upsertAsset({
      accountId: accA.id,
      groupId: grpA.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const etfB = reposA.portfolio.upsertAsset({
      accountId: accB.id,
      groupId: grpA.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    expect(etfA.instrumentId).toBe(etfB.instrumentId)
    for (const [ast, acc] of [
      [etfA, accA],
      [etfB, accB]
    ] as const) {
      reposA.portfolio.recordTrade({
        assetId: ast.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    // Day 2 official price 2.00 for both accounts
    reposA.portfolio.saveQuotesBatch([
      {
        assetId: etfA.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etfB.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // Only Account A sets manual override = 3.00 on Day 2 (writes manual observation on shared instrumentId)
    const reposADay2 = createRepositories(engA, { nowProvider: () => new Date('2026-12-02T09:00:00Z') })
    reposADay2.portfolio.setManualQuoteOverride(etfA.id, toScaledPrice(3))
    // Day 3 re-fetches official price = 2.00 for Account B (and Account A), advancing quotes_cache.fetched_at to Day 3!
    reposA.portfolio.saveQuotesBatch([
      {
        assetId: etfA.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-03T01:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etfB.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-03T01:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const r4aSnaps = reposA.portfolio.recordDailySnapshot('2026-12-02')
    const r4aInv = r4aSnaps.find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!
    const r4aAudit = JSON.parse(r4aInv.valuationAuditJson!)
    expect(r4aAudit.assetPricesScaled[etfA.id]).toBe(toScaledPrice(3))
    expect(r4aAudit.assetPricesScaled[etfB.id]).toBe(toScaledPrice(2))
    expect(r4aInv.totalAssetsMinor).toBe(toMinorUnits(500, 'CNY'))

    // 2. R3-A: US overnight spot quote (2026-12-01T21:00:00Z = Dec 2 05:00 Shanghai) re-fetched on Dec 3 01:00 Shanghai
    //    recovers 720 CNY on Dec 2 backfill (both new Shanghai-dated AND legacy UTC-dated observation rows!)
    const dirUs = makeTempDir('hf-v92-r3a-us-')
    const pathsUs = resolveStoragePaths(dirUs)
    ensureStorageDirectories(pathsUs)
    const engUs = trackEngine(new SqliteEngine(pathsUs.realDbPath))
    initializeFreshDatabase(engUs, { profile: 'real', baseCurrency: 'CNY' })
    const reposUs = createRepositories(engUs, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const grpUs = reposUs.portfolio.listGroups()[0]!
    const usdAcc = reposUs.portfolio.upsertAccount({
      name: 'US Broker',
      accountType: 'broker',
      institution: 'IBKR',
      defaultCurrency: 'USD',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grpUs.id
    })
    const aapl = reposUs.portfolio.upsertAsset({
      accountId: usdAcc.id,
      groupId: grpUs.id,
      symbol: 'AAPL',
      name: 'Apple Inc',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    reposUs.portfolio.recordTrade({
      assetId: aapl.id,
      accountId: usdAcc.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(1),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(100, 'USD'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: toFxMicros(7.2),
      currency: 'USD'
    })
    reposUs.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.2),
          quoteAt: '2026-12-02T08:00:00Z',
          fetchedAt: '2026-12-02T08:00:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-12-02'
    )
    // First fetch: 2026-12-01T21:00:00Z (2026-12-02 05:00 Asia/Shanghai)
    reposUs.portfolio.saveQuotesBatch([
      {
        assetId: aapl.id,
        officialPriceScaled: toScaledPrice(100),
        prevCloseScaled: toScaledPrice(99),
        changeBps: 101,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-12-01T21:00:00Z',
        fetchedAt: '2026-12-01T21:00:00Z',
        navDate: null,
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // Same-price re-fetch at 2026-12-02T17:00:00Z (2026-12-03 01:00 Asia/Shanghai)
    reposUs.portfolio.saveQuotesBatch([
      {
        assetId: aapl.id,
        officialPriceScaled: toScaledPrice(100),
        prevCloseScaled: toScaledPrice(99),
        changeBps: 101,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-12-01T21:00:00Z',
        fetchedAt: '2026-12-02T17:00:00Z',
        navDate: null,
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const usSnap1 = reposUs.portfolio.recordDailySnapshot('2026-12-02').find(
      (s) => s.scope === 'investment' && s.groupScopeKey === 'ALL'
    )!
    expect(usSnap1.totalAssetsMinor).toBe(toMinorUnits(720, 'CNY'))

    // Also verify legacy UTC-dated observation row (trade_date = '2026-12-01' with observed_at = '2026-12-01T21:00:00Z')
    engUs.run(`DELETE FROM portfolio_snapshots WHERE snapshot_date = '2026-12-02'`)
    engUs.run(`UPDATE price_observations SET trade_date = '2026-12-01' WHERE instrument_id = ?`, aapl.instrumentId!)
    const usSnapLegacy = reposUs.portfolio.recordDailySnapshot('2026-12-02').find(
      (s) => s.scope === 'investment' && s.groupScopeKey === 'ALL'
    )!
    expect(usSnapLegacy.totalAssetsMinor).toBe(toMinorUnits(720, 'CNY'))

    // 3. R3-B: ^HSI + literal ITEM-1 in same market -> NO collision (^HSI -> ITEM-2, ITEM-1 -> ITEM-1), both signals saved!
    reposUs.portfolio.addWatchlistItem({
      symbol: '^HSI',
      name: 'Hang Seng Index',
      market: 'HK',
      currency: 'HKD',
      priceUnit: 'share',
      assetClass: 'equity_hk'
    })
    reposUs.portfolio.addWatchlistItem({
      symbol: 'ITEM-1',
      name: 'Literal Item One',
      market: 'HK',
      currency: 'HKD',
      priceUnit: 'share',
      assetClass: 'equity_hk'
    })
    const { result: r3bPackRes, scopeBinding: r3bBinding } = buildAgentContextPackWithScopeMeta(
      reposUs as never,
      {
        asOfDate: '2026-12-03',
        strategyLens: 'rebalance_value',
        targetMode: 'watchlist_batch',
        focusSymbols: ['^HSI', 'ITEM-1'],
        privacyRatioOnly: true
      },
      { locale: 'en', now: () => new Date('2026-12-03T08:00:00Z') }
    )
    expect(r3bPackRes.pack.watchlist.map((w) => w.symbol)).toEqual(['ITEM-2', 'ITEM-1'])
    expect(r3bPackRes.pack.focusSymbols.slice().sort()).toEqual(['ITEM-1', 'ITEM-2'])
    expect(r3bBinding.reverseSymbolMap['ITEM-2']).toEqual({ symbol: '^HSI', market: 'HK' })
    expect(r3bBinding.reverseSymbolMap['ITEM-1']).toBeUndefined()
    const r3bSaved = reposUs.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'Collision-Free Batch',
        summary: 'Both symbols distinct',
        marketRegime: 'neutral',
        portfolioDiagnosis: ['ok'],
        actionPlan: ['ok'],
        riskWarnings: [],
        disclaimer: 'Ref only',
        signals: [
          {
            symbol: 'ITEM-2',
            name: 'Index',
            rawScore: 68,
            adjustedScore: 68,
            rawAction: 'watch',
            finalAction: 'watch',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'HSI signal',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          },
          {
            symbol: 'ITEM-1',
            name: 'Literal ITEM-1',
            rawScore: 72,
            adjustedScore: 72,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            thesis: 'Literal ITEM-1 signal',
            catalysts: [],
            risks: [],
            invalidationCondition: 'Break',
            horizonDays: 30
          }
        ]
      },
      warnings: [],
      provider: 'codex',
      modelLabel: 'test',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-03',
      rawResponseText: '{}',
      promptHash: 'hash-r3b-collision',
      contextPackSummary: {},
      scopeBinding: r3bBinding
    })
    expect(r3bSaved.signals.map((s) => `${s.market}:${s.symbol}`)).toEqual(['HK:^HSI', 'HK:ITEM-1'])

    // 4. R4-C: Same-day dividend + sell-all yields 0 bp timing alpha (both DIV->SELL and SELL->DIV entry orders!)
    const dirDiv = makeTempDir('hf-v92-r4c-')
    const pathsDiv = resolveStoragePaths(dirDiv)
    ensureStorageDirectories(pathsDiv)
    const engDiv = trackEngine(new SqliteEngine(pathsDiv.realDbPath))
    initializeFreshDatabase(engDiv, { profile: 'real', baseCurrency: 'CNY' })
    const reposDiv = createRepositories(engDiv, { nowProvider: () => new Date('2026-12-10T08:00:00Z') })
    const grpDiv = reposDiv.portfolio.listGroups()[0]!
    const dAccA = reposDiv.portfolio.upsertAccount({
      name: 'DivSellA',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpDiv.id
    })
    const dAccB = reposDiv.portfolio.upsertAccount({
      name: 'DivHoldB',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpDiv.id
    })
    const dEtfA = reposDiv.portfolio.upsertAsset({
      accountId: dAccA.id,
      groupId: grpDiv.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const dEtfB = reposDiv.portfolio.upsertAsset({
      accountId: dAccB.id,
      groupId: grpDiv.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    for (const [ast, acc] of [
      [dEtfA, dAccA],
      [dEtfB, dAccB]
    ] as const) {
      reposDiv.portfolio.recordTrade({
        assetId: ast.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    // Day 2: Account A receives ¥10 dividend (seq 1) and sells all 100 shares at ¥2 (seq 2)
    reposDiv.portfolio.recordTrade({
      assetId: dEtfA.id,
      accountId: dAccA.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    reposDiv.portfolio.recordTrade({
      assetId: dEtfA.id,
      accountId: dAccA.id,
      eventType: 'SELL',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    const divSellPrices = JSON.stringify({
      assetPricesScaled: { [dEtfA.id]: toScaledPrice(2), [dEtfB.id]: toScaledPrice(2) }
    })
    engDiv.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('ds1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 40000, 0, 40000, 0, 1000000, 0, ?),
        ('ds2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T08:00:00Z', 41000, 0, 41000, 0, 1025000, 0, ?)`,
      divSellPrices,
      divSellPrices
    )
    const divSellBh = reposDiv.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    expect(divSellBh.status).toBe('ok')
    expect(divSellBh.timingAlpha).toBe(0)

    // 5. #8: Renaming an asset on Dec 11 does NOT leak into Dec 10 intel matches or Dec 10 full-amounts pack / risk exposure;
    //    modifying symbol or market on an asset with existing ledger entries throws CONFLICT!
    const reposDec11 = createRepositories(engUs, { nowProvider: () => new Date('2026-12-11T08:00:00Z') })
    const feed8 = reposDec11.portfolio.addCustomIntelFeed({
      name: 'Rename Intel',
      url: 'https://example.com/rename-intel.xml',
      region: 'global',
      licenseNote: 'public'
    })
    reposDec11.portfolio.saveIntelItemsBatch(feed8.id, [
      {
        id: 'intel-rename-dec10',
        feedId: feed8.id,
        feedName: feed8.name,
        region: 'global',
        title: 'ZetaQuantum Holdings launches next-gen wafer',
        summaryText: 'ZetaQuantum Holdings supply chain update',
        linkUrl: 'https://example.com/zq',
        publishedAt: '2026-12-10T08:00:00Z',
        fetchedAt: '2026-12-10T08:00:00Z',
        matchedSymbols: []
      }
    ])
    // Rename AAPL's mutable display name to 'ZetaQuantum Holdings' on Dec 11
    reposDec11.portfolio.upsertAsset({
      id: aapl.id,
      accountId: usdAcc.id,
      groupId: grpUs.id,
      symbol: 'AAPL',
      name: 'ZetaQuantum Holdings',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const dec10IntelAfterRename = reposDec11.portfolio.listIntelItems({ asOfDate: '2026-12-10', matchedOnly: true })
    expect(dec10IntelAfterRename).toHaveLength(0)
    const dec11IntelAfterRename = reposDec11.portfolio.listIntelItems({ asOfDate: '2026-12-11', matchedOnly: true })
    expect(dec11IntelAfterRename).toHaveLength(1)
    const dec10RiskAfterRename = reposDec11.portfolio.getRiskExposure({ asOfDate: '2026-12-10' }, 'en')
    expect(JSON.stringify(dec10RiskAfterRename)).not.toContain('ZetaQuantum Holdings')
    const dec10FullPack = buildAgentContextPackFromRepos(
      reposDec11 as never,
      { asOfDate: '2026-12-10', strategyLens: 'rebalance_value', includeAmounts: true, privacyRatioOnly: false },
      { locale: 'en', now: () => new Date('2026-12-11T08:00:00Z') }
    )
    expect(JSON.stringify(dec10FullPack.pack.holdings)).not.toContain('ZetaQuantum Holdings')
    expect(JSON.stringify(dec10FullPack.pack.riskExposure)).not.toContain('ZetaQuantum Holdings')
    // Changing symbol or market on an asset with existing ledger entries MUST throw CONFLICT
    expect(() =>
      reposUs.portfolio.upsertAsset({
        id: aapl.id,
        accountId: usdAcc.id,
        groupId: grpUs.id,
        symbol: 'MSFT',
        name: 'Apple Inc',
        market: 'US',
        assetClass: 'equity_us',
        currency: 'USD',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(1),
        allowFractional: true,
        includeInInvestment: true
      })
    ).toThrow(/Cannot modify symbol, market/)
    expect(() =>
      reposUs.portfolio.upsertAsset({
        id: aapl.id,
        accountId: usdAcc.id,
        groupId: grpUs.id,
        symbol: 'AAPL',
        name: 'Apple Inc',
        market: 'HK',
        assetClass: 'equity_us',
        currency: 'USD',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: toScaledQty(1),
        allowFractional: true,
        includeInInvestment: true
      })
    ).toThrow(/Cannot modify symbol, market/)

    // 6. #9 Market ambiguity: with BOTH US:DUAL and HK:DUAL in assets, omitted signal market binds uniquely
    //    when allowlist has ONLY US:DUAL, and FAILS CLOSED (drops) when allowlist has BOTH US:DUAL and HK:DUAL!
    reposUs.portfolio.upsertAsset({
      accountId: usdAcc.id,
      groupId: grpUs.id,
      symbol: 'DUAL',
      name: 'Dual US',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    reposUs.portfolio.upsertAsset({
      accountId: usdAcc.id,
      groupId: grpUs.id,
      symbol: 'DUAL',
      name: 'Dual HK',
      market: 'HK',
      assetClass: 'equity_hk',
      currency: 'HKD',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const makeDualPayload = () => ({
      schemaVersion: 1 as const,
      title: 'Dual Check',
      summary: 'Summary',
      marketRegime: 'neutral',
      portfolioDiagnosis: ['ok'],
      actionPlan: ['ok'],
      riskWarnings: [],
      disclaimer: 'Ref',
      signals: [
        {
          symbol: 'DUAL',
          name: 'Dual Co',
          rawScore: 70,
          adjustedScore: 70,
          rawAction: 'buy' as const,
          finalAction: 'buy' as const,
          guardrailApplied: false,
          guardrailReason: null,
          confidence: 'medium' as const,
          thesis: 'Omitted market test',
          catalysts: [],
          risks: [],
          invalidationCondition: 'Break',
          horizonDays: 30
        }
      ]
    })
    const uniqueSaved = reposUs.portfolio.agentResearch.saveAnalysisResult({
      payload: makeDualPayload(),
      warnings: [],
      provider: 'codex',
      modelLabel: 'test',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-03',
      rawResponseText: '{}',
      promptHash: 'hash-dual-unique',
      contextPackSummary: {},
      scopeBinding: { allowedTargets: [{ symbol: 'DUAL', market: 'US' }], reverseSymbolMap: {} }
    })
    expect(uniqueSaved.signals.map((s) => `${s.market}:${s.symbol}`)).toEqual(['US:DUAL'])

    const ambigSaved = reposUs.portfolio.agentResearch.saveAnalysisResult({
      payload: makeDualPayload(),
      warnings: [],
      provider: 'codex',
      modelLabel: 'test',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-03',
      rawResponseText: '{}',
      promptHash: 'hash-dual-ambig',
      contextPackSummary: {},
      scopeBinding: {
        allowedTargets: [
          { symbol: 'DUAL', market: 'US' },
          { symbol: 'DUAL', market: 'HK' }
        ],
        reverseSymbolMap: {}
      }
    })
    expect(ambigSaved.signals).toHaveLength(0)

    // 7. R3-C: Fresh v0.9.2 demo.db carries demo_legacy_ts_normalized_v1 = true, so reopening NEVER rewrites
    //    anchor-date T16:00:00.000Z benchmark rows OR updated demo-obs-otcfund rows!
    const demoDirR4 = makeTempDir('hf-v92-r3c-onetime-')
    const demoPathsR4 = resolveStoragePaths(demoDirR4)
    ensureStorageDirectories(demoPathsR4)
    const pmR4 = new ProfileManager(demoPathsR4)
    const openR4 = pmR4.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    openR4.engine!.run(
      `INSERT OR REPLACE INTO benchmark_points (benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at)
       VALUES ('bm-csi300', '2026-12-11', ?, 'CNY', 'eastmoney_index', 0, '2026-12-11T16:00:00.000Z')`,
      toScaledPrice(4123)
    )
    openR4.engine!.run(
      `UPDATE price_observations SET first_available_at = '2026-12-13T08:00:00.000Z', observed_at = '2026-12-13T08:00:00.000Z'
       WHERE id = 'demo-obs-otcfund'`
    )
    pmR4.close()
    const reopenR4 = pmR4.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    try {
      const bmRow = reopenR4.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM benchmark_points WHERE benchmark_id = 'bm-csi300' AND point_date = '2026-12-11'`
      )
      const fundRow = reopenR4.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM price_observations WHERE id = 'demo-obs-otcfund'`
      )
      expect(bmRow?.first_available_at).toBe('2026-12-11T16:00:00.000Z')
      expect(fundRow?.first_available_at).toBe('2026-12-13T08:00:00.000Z')
    } finally {
      pmR4.close()
    }
  })

  it('[R5 Final Closure] closes historical listPositions/getOverview/review-drawer manual bleed + post-clear backfill, US review-drawer dedupe & future manual guard, same-day dividend+split order, micro-dividend rational precision, and unmarked legacy demo revisions', () => {
    // 1. P1-01 (R4-A): Double-account shared ETF (100 shares each @ ¥2; only Account A sets manual override ¥3 on D2)
    const dirA = makeTempDir('hf-v92-r5-p101-')
    const pathsA = resolveStoragePaths(dirA)
    ensureStorageDirectories(pathsA)
    const engA = trackEngine(new SqliteEngine(pathsA.realDbPath))
    initializeFreshDatabase(engA, { profile: 'real', baseCurrency: 'CNY' })
    const reposDay3 = createRepositories(engA, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const grpA = reposDay3.portfolio.listGroups()[0]!
    const accA = reposDay3.portfolio.upsertAccount({
      name: 'Broker A',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grpA.id
    })
    const accB = reposDay3.portfolio.upsertAccount({
      name: 'Broker B',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grpA.id
    })
    const etfA = reposDay3.portfolio.upsertAsset({
      accountId: accA.id,
      groupId: grpA.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const etfB = reposDay3.portfolio.upsertAsset({
      accountId: accB.id,
      groupId: grpA.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    for (const [ast, acc] of [
      [etfA, accA],
      [etfB, accB]
    ] as const) {
      reposDay3.portfolio.recordTrade({
        assetId: ast.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    reposDay3.portfolio.saveQuotesBatch([
      {
        assetId: etfA.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etfB.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const reposDay2 = createRepositories(engA, { nowProvider: () => new Date('2026-12-02T09:00:00Z') })
    reposDay2.portfolio.setManualQuoteOverride(etfA.id, toScaledPrice(3))

    // Historical listPositions, getOverview, and Account B review drawer MUST NOT bleed Account A's ¥3 into Account B!
    const d2Positions = reposDay3.portfolio.listPositions({ scope: 'investment', asOfDate: '2026-12-02' })
    const posA = d2Positions.find((p) => p.assetId === etfA.id)!
    const posB = d2Positions.find((p) => p.assetId === etfB.id)!
    expect(posA.marketValueBaseMinor).toBe(toMinorUnits(300, 'CNY'))
    expect(posB.marketValueBaseMinor).toBe(toMinorUnits(200, 'CNY'))

    const d2Overview = reposDay3.portfolio.getOverview({ scope: 'investment', asOfDate: '2026-12-02' })
    expect(d2Overview.totalAssetsBaseMinor).toBe(toMinorUnits(500, 'CNY'))

    const drawerB = reposDay3.portfolio.getAssetReviewDrawer({ assetId: etfB.id })
    expect(drawerB.priceSeries.find((p) => p.date === '2026-12-02')?.priceScaled).toBe(toScaledPrice(2))
    expect(drawerB.priceSeries.find((p) => p.date === '2026-12-02')?.isManual).toBe(false)

    // Clear Account A's manual override on Day 3 -> FIRST-TIME backfill of Day 2 snapshot MUST still value A=¥300, B=¥200 (¥500)!
    reposDay3.portfolio.clearManualQuoteOverride(etfA.id)
    const d2SnapAfterClear = reposDay3.portfolio
      .recordDailySnapshot('2026-12-02')
      .find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!
    expect(d2SnapAfterClear.totalAssetsMinor).toBe(toMinorUnits(500, 'CNY'))

    // 2. P1-02 (R3-A): US stock review drawer deduplicates Shanghai calendar date & blocks future manual override bleed
    const dirUs = makeTempDir('hf-v92-r5-p102-')
    const pathsUs = resolveStoragePaths(dirUs)
    ensureStorageDirectories(pathsUs)
    const engUs = trackEngine(new SqliteEngine(pathsUs.realDbPath))
    initializeFreshDatabase(engUs, { profile: 'real', baseCurrency: 'CNY' })
    const reposUsD3 = createRepositories(engUs, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const grpUs = reposUsD3.portfolio.listGroups()[0]!
    const usdAcc = reposUsD3.portfolio.upsertAccount({
      name: 'US Broker',
      accountType: 'broker',
      institution: 'IBKR',
      defaultCurrency: 'USD',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grpUs.id
    })
    const aapl = reposUsD3.portfolio.upsertAsset({
      accountId: usdAcc.id,
      groupId: grpUs.id,
      symbol: 'AAPL',
      name: 'Apple Inc',
      market: 'US',
      assetClass: 'equity_us',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    reposUsD3.portfolio.saveQuotesBatch([
      {
        assetId: aapl.id,
        officialPriceScaled: toScaledPrice(100),
        prevCloseScaled: toScaledPrice(99),
        changeBps: 101,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-12-01T21:00:00Z', // 2026-12-02 05:00 Asia/Shanghai
        fetchedAt: '2026-12-01T21:00:00Z',
        navDate: null,
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const drawerUs1 = reposUsD3.portfolio.getAssetReviewDrawer({ assetId: aapl.id })
    expect(drawerUs1.priceSeries.map((p) => p.date)).toEqual(['2026-12-02'])
    expect(drawerUs1.priceSeries[0].priceScaled).toBe(toScaledPrice(100))

    // Set manual override $110 on Dec 3 -> Dec 1 cutoff MUST NOT receive $110; full drawer places $110 on Dec 3!
    reposUsD3.portfolio.setManualQuoteOverride(aapl.id, toScaledPrice(110))
    const drawerUsDec1 = reposUsD3.portfolio.getAssetReviewDrawer({ assetId: aapl.id, toDate: '2026-12-01' })
    expect(drawerUsDec1.priceSeries).toEqual([])
    const drawerUsFull = reposUsD3.portfolio.getAssetReviewDrawer({ assetId: aapl.id })
    expect(drawerUsFull.priceSeries.map((p) => `${p.date}:${p.priceScaled}:${p.isManual}`)).toEqual([
      `2026-12-02:${toScaledPrice(100)}:false`,
      `2026-12-03:${toScaledPrice(110)}:true`
    ])

    // 3. P1-03 (R4-C): Same-day DIVIDEND (seq 1) followed by 2:1 SPLIT (seq 2) -> 0 bp timing alpha (NOT -500 bp!)
    const dirSp = makeTempDir('hf-v92-r5-p103-')
    const pathsSp = resolveStoragePaths(dirSp)
    ensureStorageDirectories(pathsSp)
    const engSp = trackEngine(new SqliteEngine(pathsSp.realDbPath))
    initializeFreshDatabase(engSp, { profile: 'real', baseCurrency: 'CNY' })
    const reposSp = createRepositories(engSp, { nowProvider: () => new Date('2026-12-05T08:00:00Z') })
    const grpSp = reposSp.portfolio.listGroups()[0]!
    const spAcc = reposSp.portfolio.upsertAccount({
      name: 'SplitBroker',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpSp.id
    })
    const spAsset = reposSp.portfolio.upsertAsset({
      accountId: spAcc.id,
      groupId: grpSp.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    reposSp.portfolio.recordTrade({
      assetId: spAsset.id,
      accountId: spAcc.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    // Day 2: seq 1 DIVIDEND ¥10, seq 2 SPLIT 2:1, end-of-day price ¥1
    reposSp.portfolio.recordTrade({
      assetId: spAsset.id,
      accountId: spAcc.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    reposSp.portfolio.recordTrade({
      assetId: spAsset.id,
      accountId: spAcc.id,
      eventType: 'SPLIT',
      eventDate: '2026-12-02',
      linkCashAccount: false,
      grossAmountMinor: 0,
      splitRatioNumerator: 2,
      splitRatioDenominator: 1,
      currency: 'CNY'
    })
    engSp.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('sp1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 20000, 0, 20000, 0, 1000000, 0, ?),
        ('sp2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T08:00:00Z', 21000, 0, 21000, 0, 1050000, 0, ?)`,
      JSON.stringify({ assetPricesScaled: { [spAsset.id]: toScaledPrice(2) } }),
      JSON.stringify({ assetPricesScaled: { [spAsset.id]: toScaledPrice(1) } })
    )
    const spBh = reposSp.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    expect(spBh.status).toBe('ok')
    expect(spBh.timingAlpha).toBe(0)

    // 4. P2-01 (R4-C): Micro per-share dividends (100,000 shares @ ¥0.01; dividends ¥0.05 + ¥0.15 -> exact ¥0.20, 0 bp!)
    const dirMic = makeTempDir('hf-v92-r5-p201-')
    const pathsMic = resolveStoragePaths(dirMic)
    ensureStorageDirectories(pathsMic)
    const engMic = trackEngine(new SqliteEngine(pathsMic.realDbPath))
    initializeFreshDatabase(engMic, { profile: 'real', baseCurrency: 'CNY' })
    const reposMic = createRepositories(engMic, { nowProvider: () => new Date('2026-12-05T08:00:00Z') })
    const grpMic = reposMic.portfolio.listGroups()[0]!
    const micAcc = reposMic.portfolio.upsertAccount({
      name: 'MicroBroker',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpMic.id
    })
    const micAsset = reposMic.portfolio.upsertAsset({
      accountId: micAcc.id,
      groupId: grpMic.id,
      symbol: '511990',
      name: 'Money ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    reposMic.portfolio.recordTrade({
      assetId: micAsset.id,
      accountId: micAcc.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(100_000),
      unitPriceScaled: toScaledPrice(0.01),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    reposMic.portfolio.recordTrade({
      assetId: micAsset.id,
      accountId: micAcc.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      grossAmountMinor: 5, // ¥0.05
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    reposMic.portfolio.recordTrade({
      assetId: micAsset.id,
      accountId: micAcc.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      grossAmountMinor: 15, // ¥0.15
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    const micPriceJson = JSON.stringify({ assetPricesScaled: { [micAsset.id]: toScaledPrice(0.01) } })
    engMic.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('mc1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 100000, 0, 100000, 0, 1000000, 0, ?),
        ('mc2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T08:00:00Z', 100020, 0, 100020, 0, 1000200, 0, ?)`,
      micPriceJson,
      micPriceJson
    )
    const micBh = reposMic.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    expect(micBh.status).toBe('ok')
    expect(micBh.timingAlpha).toBe(0)

    // 5. P2-02 (R4-B): Core RESEARCH_ARTIFACT_JSON_SCHEMA for Codex/AGY CLI remains untouched (no promptRef)
    expect('promptRef' in RESEARCH_ARTIFACT_JSON_SCHEMA.properties).toBe(false)
    expect((RESEARCH_ARTIFACT_JSON_SCHEMA.required as readonly string[]).includes('promptRef')).toBe(false)

    // 6. P2-03 (R3-C): Unmarked legacy pre-0.9.2 demo DB with real revisions before first upgrade MUST normalize
    //    unmodified synthetic seed rows while leaving revised OTC fund & S&P 500 timestamps completely untouched!
    const demoDirR5 = makeTempDir('hf-v92-r5-p203-')
    const demoPathsR5 = resolveStoragePaths(demoDirR5)
    ensureStorageDirectories(demoPathsR5)
    const pmR5 = new ProfileManager(demoPathsR5)
    const openR5 = pmR5.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    // Simulate unmarked pre-0.9.2 demo DB timestamps
    openR5.engine!.run(`DELETE FROM app_meta WHERE key = 'demo_legacy_ts_normalized_v1'`)
    openR5.engine!.run(
      `UPDATE price_observations SET observed_at = trade_date || 'T16:00:00.000Z', first_available_at = trade_date || 'T16:00:00.000Z' WHERE id LIKE 'demo-obs-%-%'`
    )
    openR5.engine!.run(
      `UPDATE fx_history SET observed_at = rate_date || 'T16:00:00.000Z', first_available_at = rate_date || 'T16:00:00.000Z' WHERE source = 'eastmoney_fx'`
    )
    openR5.engine!.run(
      `UPDATE benchmark_points SET first_available_at = point_date || 'T16:00:00.000Z' WHERE benchmark_id != 'bm-cpi-cn'`
    )
    // Apply two authentic revisions BEFORE first upgrade: OTC fund revised to 5.99 on Dec 13, S&P 500 revised to 4123 on Dec 11
    openR5.engine!.run(
      `UPDATE price_observations
       SET price_scaled = ?, observed_at = trade_date || 'T20:00:00Z', first_available_at = '2026-12-13T08:00:00.000Z'
       WHERE id = 'demo-obs-otcfund'`,
      toScaledPrice(5.99)
    )
    openR5.engine!.run(
      `UPDATE benchmark_points
       SET value_scaled = ?, first_available_at = '2026-12-11T16:00:00.000Z'
       WHERE benchmark_id = 'bm-sp500' AND point_date = '2026-12-11'`,
      toScaledPrice(4123)
    )
    pmR5.close()

    const reopenR5 = pmR5.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    try {
      const otcRow = reopenR5.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM price_observations WHERE id = 'demo-obs-otcfund'`
      )
      const spRow = reopenR5.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM benchmark_points WHERE benchmark_id = 'bm-sp500' AND point_date = '2026-12-11'`
      )
      const csiRow = reopenR5.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM benchmark_points WHERE benchmark_id = 'bm-csi300' AND point_date = '2026-12-11'`
      )
      const markerRow = reopenR5.engine!.get<{ value_json: string }>(
        `SELECT value_json FROM app_meta WHERE key = 'demo_legacy_ts_normalized_v1'`
      )
      expect(otcRow?.first_available_at).toBe('2026-12-13T08:00:00.000Z')
      expect(spRow?.first_available_at).toBe('2026-12-11T16:00:00.000Z')
      // Unmodified legacy synthetic seed row WAS normalized cleanly and one-time marker stamped!
      expect(csiRow?.first_available_at).toBe('2026-12-11T08:00:00.000Z')
      expect(markerRow?.value_json).toBe('true')
      const demoReposR5 = createRepositories(reopenR5.engine!, {
        nowProvider: () => new Date('2026-12-11T10:00:00Z')
      })
      // All unmodified days up to 2026-12-09 (before the Dec 13 revised OTC fund on 2026-12-10) pass cleanly
      const bhR5 = demoReposR5.portfolio.getBuyAndHoldComparison({
        scope: 'investment',
        groupScopeKey: 'ALL',
        toDate: '2026-12-09'
      })
      expect(bhR5.status).toBe('ok')
      expect(bhR5.points).toHaveLength(28)
    } finally {
      pmR5.close()
    }
  })

  it('[R6 Final Closure] closes holding-contribution & agentResearch manual bleed, cross-account transfer override isolation, pre-upgrade clear & >128 history retention, unified manualQuote precedence, snapshot-gap dividend+split replay, and exact cf2068d OTC timestamp signature', () => {
    // 1. P1-01 A/B/C/D: Double-account shared ETF (A=100, B=100, official=¥2, only A overrides to ¥3 on D2)
    const dir = makeTempDir('hf-v92-r6-p101-')
    const paths = resolveStoragePaths(dir)
    ensureStorageDirectories(paths)
    const eng = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(eng, { profile: 'real', baseCurrency: 'CNY' })
    const reposD2 = createRepositories(eng, { nowProvider: () => new Date('2026-12-02T09:00:00Z') })
    const reposD3 = createRepositories(eng, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const grp = reposD2.portfolio.listGroups()[0]!
    const accA = reposD2.portfolio.upsertAccount({
      name: 'Broker A',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grp.id
    })
    const accB = reposD2.portfolio.upsertAccount({
      name: 'Broker B',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grp.id
    })
    const accC = reposD2.portfolio.upsertAccount({
      name: 'Broker C',
      accountType: 'broker',
      institution: 'B3',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: grp.id
    })
    const etfA = reposD2.portfolio.upsertAsset({
      accountId: accA.id,
      groupId: grp.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const etfB = reposD2.portfolio.upsertAsset({
      accountId: accB.id,
      groupId: grp.id,
      symbol: '510300',
      name: 'CSI 300 ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    for (const [ast, acc] of [
      [etfA, accA],
      [etfB, accB]
    ] as const) {
      reposD2.portfolio.recordTrade({
        assetId: ast.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    reposD2.portfolio.recordPriceObservation({
      instrumentId: etfA.instrumentId!,
      tradeDate: '2026-12-01',
      observedAt: '2026-12-01T07:00:00Z',
      firstAvailableAt: '2026-12-01T07:00:00Z',
      priceScaled: toScaledPrice(2),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'eastmoney'
    })
    reposD2.portfolio.saveQuotesBatch([
      {
        assetId: etfA.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: etfB.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    reposD2.portfolio.setManualQuoteOverride(etfA.id, toScaledPrice(3))

    // 1a. Holding contributions on legacy snapshots without valuation_audit_json: A=+2500bp, B=0bp, cash_fx=0bp!
    eng.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('hc1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 40000, 0, 40000, 0, 1000000, 0, NULL),
        ('hc2', 'investment', 'ALL', '2026-12-02', 'CNY', 1, '2026-12-02T08:00:00Z', 50000, 0, 50000, 0, 1250000, 0, NULL)`
    )
    const hc = reposD3.portfolio.getHoldingContributions({ fromDate: '2026-12-01', toDate: '2026-12-02' })
    expect(hc.status).toBe('ok')
    const itemA = hc.items.find((x) => x.assetId === etfA.id)!
    const itemB = hc.items.find((x) => x.assetId === etfB.id)
    expect(itemA.contributionBps).toBe(2500)
    expect(itemB?.contributionBps ?? 0).toBe(0)
    const cashFxItem = hc.items.find((x) => x.kind === 'cash_fx')
    expect(cashFxItem?.contributionBps ?? 0).toBe(0)

    // 1a(ii). AgentResearch lookupPriceOnOrBefore for etfB.id returns ¥2 (NOT Account A's ¥3!)
    const priceForB = reposD3.portfolio.agentResearch.lookupPriceOnOrBefore(
      { assetId: etfB.id, symbol: '510300', market: 'CN_ETF', currency: 'CNY', priceUnit: 'share' },
      '2026-12-02',
      '2026-12-02'
    )
    expect(priceForB?.priceScaled).toBe(toScaledPrice(2))
    const priceForA = reposD3.portfolio.agentResearch.lookupPriceOnOrBefore(
      { assetId: etfA.id, symbol: '510300', market: 'CN_ETF', currency: 'CNY', priceUnit: 'share' },
      '2026-12-02',
      '2026-12-02'
    )
    expect(priceForA?.priceScaled).toBe(toScaledPrice(3))

    // 1b. Cross-account transfer from A to empty C on D3 MUST NOT copy A's manual override to C!
    reposD3.portfolio.recordTrade({
      assetId: etfA.id,
      accountId: accA.id,
      targetAccountId: accC.id,
      eventType: 'TRANSFER_INTERNAL',
      eventDate: '2026-12-03',
      linkCashAccount: false,
      quantityScaled: toScaledQty(50),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    const etfC = reposD3.portfolio.listAssets().find((a) => a.accountId === accC.id)!
    expect(etfC).toBeDefined()
    const quoteC = reposD3.portfolio.getQuotesCache().find((q) => q.assetId === etfC.id)!
    expect(quoteC.manualOverridePriceScaled).toBeNull()
    expect(quoteC.manualOverrideAt).toBeNull()
    const drawerC = reposD3.portfolio.getAssetReviewDrawer({ assetId: etfC.id })
    expect(drawerC.priceSeries.find((p) => p.date === '2026-12-02')?.priceScaled).toBe(toScaledPrice(2))
    expect(drawerC.priceSeries.find((p) => p.date === '2026-12-02')?.isManual).toBe(false)

    // 1c. Pre-upgrade legacy DB (no asset_manual_override_history_v1 yet) clears A's override on D3 -> D2 STILL ¥500!
    //     AND 130+ subsequent distinct-day overrides NEVER evict D2's history entry!
    eng.run(`DELETE FROM portfolio_snapshots WHERE snapshot_date = '2026-12-02'`)
    eng.run(`DELETE FROM app_meta WHERE key = 'asset_manual_override_history_v1'`)
    reposD3.portfolio.clearManualQuoteOverride(etfA.id)
    const snapPreUpgradeClear = reposD3.portfolio
      .recordDailySnapshot('2026-12-02')
      .find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!
    expect(snapPreUpgradeClear.totalAssetsMinor).toBe(toMinorUnits(500, 'CNY'))

    // Append 135 distinct future-day overrides (2026-12-04 .. 2027-04-17) and verify D2 is STILL retained!
    for (let dayOff = 4; dayOff <= 138; dayOff += 1) {
      const dt = new Date(Date.parse('2026-12-01T08:00:00Z') + dayOff * 86_400_000)
      const rDay = createRepositories(eng, { nowProvider: () => dt })
      rDay.portfolio.setManualQuoteOverride(etfA.id, toScaledPrice(2.5))
    }
    eng.run(`DELETE FROM portfolio_snapshots WHERE snapshot_date = '2026-12-02'`)
    const snapAfter135 = reposD3.portfolio
      .recordDailySnapshot('2026-12-02')
      .find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!
    expect(snapAfter135.totalAssetsMinor).toBe(toMinorUnits(500, 'CNY'))

    // 1d. Unified manualQuote precedence (saveQuotesBatch source='manual' ¥3 vs official ¥2 on D2, followed by D3 official)
    const dirD = makeTempDir('hf-v92-r6-p101d-')
    const pathsD = resolveStoragePaths(dirD)
    ensureStorageDirectories(pathsD)
    const engD = trackEngine(new SqliteEngine(pathsD.realDbPath))
    initializeFreshDatabase(engD, { profile: 'real', baseCurrency: 'CNY' })
    const rD = createRepositories(engD, { nowProvider: () => new Date('2026-12-03T08:00:00Z') })
    const gD = rD.portfolio.listGroups()[0]!
    const aD1 = rD.portfolio.upsertAccount({
      name: 'MD1',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: gD.id
    })
    const aD2 = rD.portfolio.upsertAccount({
      name: 'MD2',
      accountType: 'broker',
      institution: 'B2',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: gD.id
    })
    const sD1 = rD.portfolio.upsertAsset({
      accountId: aD1.id,
      groupId: gD.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    const sD2 = rD.portfolio.upsertAsset({
      accountId: aD2.id,
      groupId: gD.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    for (const [ast, acc] of [
      [sD1, aD1],
      [sD2, aD2]
    ] as const) {
      rD.portfolio.recordTrade({
        assetId: ast.id,
        accountId: acc.id,
        eventType: 'OPENING_POSITION',
        eventDate: '2026-12-01',
        linkCashAccount: false,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(2),
        grossAmountMinor: toMinorUnits(200, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        txFxRateMicros: 1_000_000,
        currency: 'CNY'
      })
    }
    rD.portfolio.saveQuotesBatch([
      {
        assetId: sD1.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: sD2.id,
        officialPriceScaled: toScaledPrice(2),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T07:00:00Z',
        fetchedAt: '2026-12-02T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // sD1 gets a source='manual' quote of ¥3 on D2; then D3 fetches official ¥2.50
    rD.portfolio.saveQuotesBatch([
      {
        assetId: sD1.id,
        officialPriceScaled: toScaledPrice(3),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 5000,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-02T09:00:00Z',
        fetchedAt: '2026-12-02T09:00:00Z',
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    rD.portfolio.saveQuotesBatch([
      {
        assetId: sD1.id,
        officialPriceScaled: toScaledPrice(2.5),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 2500,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-03T07:00:00Z',
        fetchedAt: '2026-12-03T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: sD2.id,
        officialPriceScaled: toScaledPrice(2.5),
        prevCloseScaled: toScaledPrice(2),
        changeBps: 2500,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-03T07:00:00Z',
        fetchedAt: '2026-12-03T07:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    expect(rD.portfolio.getOverview({ scope: 'investment', asOfDate: '2026-12-02' }).totalAssetsBaseMinor).toBe(
      toMinorUnits(500, 'CNY')
    )
    expect(
      rD.portfolio
        .recordDailySnapshot('2026-12-02')
        .find((s) => s.scope === 'investment' && s.groupScopeKey === 'ALL')!.totalAssetsMinor
    ).toBe(toMinorUnits(500, 'CNY'))

    // 2. P1-03: Snapshot gap across corporate actions (Dec 1 snap -> Dec 2 DIV ¥10 + 2:1 SPLIT with NO snap -> Dec 3 snap @ ¥1) -> 0 bp!
    const dirGap = makeTempDir('hf-v92-r6-p103-gap-')
    const pathsGap = resolveStoragePaths(dirGap)
    ensureStorageDirectories(pathsGap)
    const engGap = trackEngine(new SqliteEngine(pathsGap.realDbPath))
    initializeFreshDatabase(engGap, { profile: 'real', baseCurrency: 'CNY' })
    const rGap = createRepositories(engGap, { nowProvider: () => new Date('2026-12-05T08:00:00Z') })
    const gGap = rGap.portfolio.listGroups()[0]!
    const accGap = rGap.portfolio.upsertAccount({
      name: 'GapBroker',
      accountType: 'broker',
      institution: 'B1',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: gGap.id
    })
    const astGap = rGap.portfolio.upsertAsset({
      accountId: accGap.id,
      groupId: gGap.id,
      symbol: '510300',
      name: 'ETF',
      market: 'CN_ETF',
      assetClass: 'etf',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true
    })
    rGap.portfolio.recordTrade({
      assetId: astGap.id,
      accountId: accGap.id,
      eventType: 'OPENING_POSITION',
      eventDate: '2026-12-01',
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    rGap.portfolio.recordTrade({
      assetId: astGap.id,
      accountId: accGap.id,
      eventType: 'DIVIDEND',
      eventDate: '2026-12-02',
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      txFxRateMicros: 1_000_000,
      currency: 'CNY'
    })
    rGap.portfolio.recordTrade({
      assetId: astGap.id,
      accountId: accGap.id,
      eventType: 'SPLIT',
      eventDate: '2026-12-02',
      linkCashAccount: false,
      grossAmountMinor: 0,
      splitRatioNumerator: 2,
      splitRatioDenominator: 1,
      currency: 'CNY'
    })
    // Snapshots ONLY on Dec 1 and Dec 3 (NO Dec 2 snapshot!)
    engGap.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('gp1', 'investment', 'ALL', '2026-12-01', 'CNY', 1, '2026-12-01T08:00:00Z', 20000, 0, 20000, 0, 1000000, 0, ?),
        ('gp3', 'investment', 'ALL', '2026-12-03', 'CNY', 1, '2026-12-03T08:00:00Z', 21000, 0, 21000, 0, 1050000, 0, ?)`,
      JSON.stringify({ assetPricesScaled: { [astGap.id]: toScaledPrice(2) } }),
      JSON.stringify({ assetPricesScaled: { [astGap.id]: toScaledPrice(1) } })
    )
    const gapBh = rGap.portfolio.getBuyAndHoldComparison({ fromDate: '2026-12-01', toDate: '2026-12-03' })
    expect(gapBh.status).toBe('ok')
    expect(gapBh.timingAlpha).toBe(0)

    // 3. P2-03: Same-day anchor re-fetch of demo-obs-otcfund (08:00:00.000Z != cf2068d 09:30:00.000Z) MUST NOT be rewritten!
    const demoDirR6 = makeTempDir('hf-v92-r6-p203-')
    const demoPathsR6 = resolveStoragePaths(demoDirR6)
    ensureStorageDirectories(demoPathsR6)
    const pmR6 = new ProfileManager(demoPathsR6)
    const openR6 = pmR6.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    openR6.engine!.run(`DELETE FROM app_meta WHERE key = 'demo_legacy_ts_normalized_v1'`)
    openR6.engine!.run(
      `UPDATE price_observations
       SET observed_at = trade_date || 'T20:00:00Z', first_available_at = '2026-12-11T08:00:00.000Z'
       WHERE id = 'demo-obs-otcfund'`
    )
    pmR6.close()
    const reopenR6 = pmR6.openProfile('demo', { demoAnchorDate: '2026-12-11', locale: 'en' })
    try {
      const otcSameDay = reopenR6.engine!.get<{ first_available_at: string }>(
        `SELECT first_available_at FROM price_observations WHERE id = 'demo-obs-otcfund'`
      )
      expect(otcSameDay?.first_available_at).toBe('2026-12-11T08:00:00.000Z')
    } finally {
      pmR6.close()
    }
  })
})
