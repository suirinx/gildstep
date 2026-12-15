import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ALL_GROUP_SCOPE_KEY,
  type FxRateRecord,
  type QuoteCacheRecord
} from '@shared/types/domain'
import { LedgerEngineError } from '@shared/engine/ledger'
import { MoneyMathError, toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '@shared/engine/money'
import { DbEngineError, SqliteEngine, WriteGate } from '@main/db/engine'
import { initializeFreshDatabase } from '@main/db/migrations'
import { resolveStoragePaths } from '@main/db/profiles'
import { createRepositories, PortfolioRepository } from '@main/db/repositories'
import type { ExportedLedgerLegRow, LedgerDataSnapshot } from '@main/db/repositories/portfolioRepo'
import {
  POSITION_PRICED_EVENT_TYPES,
  SHARE_CARD_CLASS_COLORS,
  chunkArray,
  compareIsoTimestamps,
  getShareCardClassLabels,
  mapAccountRow,
  mapAssetRow,
  mapFundDisclosureRow,
  mapGroupRow,
  pickBestObservationForDate,
  resolveAnalyticsScope,
  toMarketCalendarDate,
  translateEngineError,
  type PriceObservationRow
} from '@main/db/repositories/portfolioRowMappers'
import {
  appendAssetManualPriceHistory,
  computeTotalCreditCardDebtBaseMinor,
  getOverviewHelper,
  getTwrSeriesHelper,
  hasUnexplainedCashCalibrationBreak,
  loadAssetManualPriceHistory,
  loadHistoricalFxForDate,
  resolveAssetManualPriceForDate,
  resolveValuationFxForDate,
  resolveValuationQuotesForDate
} from '@main/db/repositories/portfolioValuationHelpers'
import {
  getAssetReviewDrawerHelper,
  getHeatmapAndRiskHelper,
  listBenchmarksHelper,
  loadBenchmarkPointsHelper
} from '@main/db/repositories/portfolioAnalyticsHelpers'
import {
  createImportRuleHelper,
  deleteImportRuleHelper,
  getExistingCsvDedupeSetsHelper,
  listImportRulesHelper,
  updateImportRuleHelper
} from '@main/db/repositories/portfolioImportHelpers'
import { getQuickCheckinDraftHelper } from '@main/db/repositories/portfolioCheckinHelpers'
import {
  getRebalanceTargetHelper,
  getTaxonomyBreakdownHelper,
  listRebalanceTargetsHelper,
  listTaxonomyHelper
} from '@main/db/repositories/portfolioRebalanceTaxonomyHelpers'
import {
  buildEmergencyKitDataHelper,
  listIntelFeedsHelper,
  listIntelItemsHelper,
  listKolPortfoliosHelper
} from '@main/db/repositories/portfolioIntelShareHelpers'
import {
  exportAllLedgerRowsHelper,
  getEventWithEntriesHelper,
  listEventsHelper,
  listPendingFundSubscriptionsHelper
} from '@main/db/repositories/portfolioTxLedgerHelpers'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeEnv(nowIso = '2026-03-10T10:00:00Z'): {
  engine: SqliteEngine
  writeGate: WriteGate
  portfolio: PortfolioRepository
} {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v160-mod-'))
  tempDirs.push(rootDir)
  const paths = resolveStoragePaths(rootDir)
  const writeGate = new WriteGate()
  const engine = new SqliteEngine(paths.realDbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, {
    profile: 'real',
    baseCurrency: 'CNY',
    nowIso: '2026-01-01T00:00:00Z'
  })
  const repos = createRepositories(engine, {
    writeGate,
    nowProvider: () => new Date(nowIso)
  })
  return { engine, writeGate, portfolio: repos.portfolio }
}

afterEach(() => {
  while (openEngines.length > 0) {
    try {
      openEngines.pop()!.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

describe('Gildstep v1.6.0 PortfolioRepository Modularization & Parity', () => {
  it('verifies portfolioRepo.ts de-bloat guardrail and exported types', () => {
    const repoFile = path.resolve(
      __dirname,
      '../src/main/db/repositories/portfolioRepo.ts'
    )
    const lineCount = fs.readFileSync(repoFile, 'utf8').split(/\r?\n/).length
    expect(lineCount).toBeLessThanOrEqual(4000)

    // Verify type re-exports compile and match canonical shape
    const sampleLeg: Partial<ExportedLedgerLegRow> = { legKind: 'position', eventType: 'BUY' }
    const sampleSnap: Partial<LedgerDataSnapshot> = { accounts: [], assets: [] }
    expect(sampleLeg.legKind).toBe('position')
    expect(sampleSnap.accounts).toEqual([])
  })

  it('exercises portfolioRowMappers pure helpers, error translation & row mappers directly', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(compareIsoTimestamps('2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')).toBe(-1)
    expect(compareIsoTimestamps('2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z')).toBe(1)
    expect(compareIsoTimestamps('2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')).toBe(0)

    // Asia/Shanghai calendar date conversion (UTC 17:00 == next day 01:00 CST)
    expect(toMarketCalendarDate('2026-03-01')).toBe('2026-03-01')
    expect(toMarketCalendarDate('2026-03-01T17:30:00Z')).toBe('2026-03-02')

    expect(resolveAnalyticsScope()).toEqual({ scope: 'investment', groupScopeKey: ALL_GROUP_SCOPE_KEY })
    expect(resolveAnalyticsScope({ scope: 'net_worth', groupId: ' grp-1 ' })).toEqual({
      scope: 'net_worth',
      groupScopeKey: 'grp-1'
    })

    const obsBase: Omit<PriceObservationRow, 'id' | 'price_type' | 'first_available_at'> = {
      instrument_id: 'inst-1',
      trade_date: '2026-03-01',
      observed_at: '2026-03-01T15:00:00Z',
      price_scaled: toScaledPrice(100),
      prev_close_scaled: null,
      currency: 'CNY',
      price_unit: 'share',
      source: 'test',
      is_stale: 0,
      is_manual: 0,
      created_at: '2026-03-01T15:00:00Z'
    }
    const picked = pickBestObservationForDate([
      { ...obsBase, id: 'o1', price_type: 'spot', first_available_at: '2026-03-01T10:00:00Z' },
      { ...obsBase, id: 'o2', price_type: 'close', first_available_at: '2026-03-01T15:00:00Z' },
      { ...obsBase, id: 'o3', price_type: 'official_nav', first_available_at: '2026-03-01T12:00:00Z' }
    ])
    expect(picked?.id).toBe('o3')
    expect(pickBestObservationForDate([])).toBeNull()

    expect(() => translateEngineError(new LedgerEngineError('VALIDATION_ERROR', 'invalid'))).toThrowError(
      DbEngineError
    )
    expect(() => translateEngineError(new MoneyMathError('OVERSELL_ERROR', 'oversell'))).toThrowError(
      DbEngineError
    )

    expect(POSITION_PRICED_EVENT_TYPES.has('BUY')).toBe(true)
    expect(POSITION_PRICED_EVENT_TYPES.has('DEPOSIT')).toBe(false)

    const mappedGroup = mapGroupRow({
      id: 'grp-custom',
      name: 'Core',
      scope: 'investment',
      color: '#123456',
      sort_order: 2,
      is_default: 0
    })
    expect(mappedGroup.isDefault).toBe(false)
    expect(mappedGroup.name).toBe('Core')

    const mappedAccount = mapAccountRow({
      id: 'acc-1',
      name: 'Broker A',
      institution: 'CITIC',
      account_type: 'broker',
      default_currency: 'CNY',
      is_liquid_cash: 1,
      include_in_investment: 1,
      group_id: 'grp-default-invest',
      notes: null,
      archived: 0
    })
    expect(mappedAccount.isLiquidCash).toBe(true)
    expect(mappedAccount.archived).toBe(false)

    const mappedAsset = mapAssetRow({
      id: 'ast-1',
      symbol: '510300',
      market: 'CN_ETF',
      asset_class: 'etf',
      name: 'CSI 300 ETF',
      currency: 'CNY',
      price_unit: 'share',
      quote_mode: 'auto',
      tracking_mode: 'ledger',
      lot_size_scaled: toScaledQty(100),
      allow_fractional: 0,
      min_trade_minor: 0,
      default_fee_bps: 3,
      include_in_investment: 1,
      account_id: 'acc-1',
      group_id: null,
      instrument_id: 'inst-1',
      metadata_json: null,
      archived: 0
    })
    expect(mappedAsset.allowFractional).toBe(false)
    expect(mappedAsset.instrumentId).toBe('inst-1')

    const mappedDisc = mapFundDisclosureRow({
      id: 'fd-1',
      instrument_id: null,
      fund_symbol: '110011',
      fund_name: 'Sample Fund',
      report_period: '2025-Q4',
      disclosed_at: '2026-01-20',
      template_version: 'standard-v1',
      weight_denominator: 'nav',
      coverage_bps: 5000,
      source_url: null,
      source_name: 'manual',
      holdings_json: 'not-valid-json',
      created_at: '2026-01-20T00:00:00Z'
    })
    expect(mappedDisc.holdings).toEqual([])

    const labels = getShareCardClassLabels('en')
    expect(labels.equity_us.length).toBeGreaterThan(0)
    expect(SHARE_CARD_CLASS_COLORS.etf).toBe('#3B82F6')
  })

  it('verifies portfolioValuationHelpers & portfolioTxLedgerHelpers parity with PortfolioRepository', () => {
    const { engine, portfolio } = makeEnv('2026-03-10T10:00:00Z')

    const acc = portfolio.upsertAccount({
      name: 'Main Broker',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'HS300 ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      accountId: acc.id,
      includeInInvestment: true
    })

    const dep = portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-03-01',
      accountId: acc.id,
      linkCashAccount: true,
      currency: 'CNY',
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      note: 'Initial deposit'
    })
    const buy = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-03-02',
      accountId: acc.id,
      assetId: asset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(10_000),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(40_000, 'CNY'),
      feeMinor: toMinorUnits(10, 'CNY'),
      taxMinor: 0,
      currency: 'CNY'
    })

    // Quotes + manual price history round-trip
    const liveQuotes: QuoteCacheRecord[] = [
      {
        assetId: asset.id,
        officialPriceScaled: toScaledPrice(4.2),
        prevCloseScaled: toScaledPrice(4.0),
        changeBps: 500,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-03-10T07:00:00Z',
        fetchedAt: '2026-03-10T07:05:00Z',
        navDate: null,
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ]
    portfolio.saveQuotesBatch(liveQuotes)

    appendAssetManualPriceHistory(engine, () => new Date('2026-03-05T08:00:00Z'), asset.id, {
      at: '2026-03-05T08:00:00Z',
      effectiveDate: '2026-03-05',
      priceScaled: toScaledPrice(4.15),
      kind: 'override'
    })
    const history = loadAssetManualPriceHistory(engine)
    const manualRes = resolveAssetManualPriceForDate(asset.id, '2026-03-05', liveQuotes[0], history)
    expect(manualRes.override?.priceScaled).toBe(toScaledPrice(4.15))

    // Historical FX resolution without lookahead (visible on 2026-03-02 vs future-fetched on 2026-03-10)
    const histFxInput: FxRateRecord[] = [
      {
        pair: 'USD/CNY',
        rateMicros: toFxMicros(7.2),
        quoteAt: '2026-03-02T07:00:00Z',
        fetchedAt: '2026-03-02T07:05:00Z',
        source: 'test',
        manualOverrideMicros: null
      },
      {
        pair: 'HKD/CNY',
        rateMicros: toFxMicros(0.92),
        quoteAt: '2026-03-10T07:00:00Z',
        fetchedAt: '2026-03-10T07:05:00Z',
        source: 'test',
        manualOverrideMicros: null
      }
    ]
    portfolio.saveFxBatch(histFxInput, '2026-03-02')
    const histFx = loadHistoricalFxForDate(engine, '2026-03-10', '2026-03-02')
    expect(histFx.fxRecordMap['USD/CNY']).toBe(toFxMicros(7.2))
    // HKD/CNY was first_available_at 2026-03-10, so point-in-time query for 2026-03-02 MUST block it
    expect(histFx.fxRecordMap['HKD/CNY']).toBeUndefined()
    const valFx = resolveValuationFxForDate(engine, '2026-03-10', '2026-03-10', histFxInput)
    expect(valFx.fxRecordMap['USD/CNY']).toBe(toFxMicros(7.2))
    expect(valFx.fxRecordMap['HKD/CNY']).toBe(toFxMicros(0.92))
    const valQuotesToday = resolveValuationQuotesForDate(engine, '2026-03-10', [asset], liveQuotes, '2026-03-10')
    expect(valQuotesToday).toHaveLength(1)

    // Record daily snapshots & verify parity between helpers and PortfolioRepository
    const snaps = portfolio.recordDailySnapshot('2026-03-10')
    expect(snaps.length).toBeGreaterThanOrEqual(2)
    // Clean cache short-circuit returns identical snapshots
    const snapsCached = portfolio.recordDailySnapshot('2026-03-10')
    expect(snapsCached).toEqual(snaps)

    expect(computeTotalCreditCardDebtBaseMinor(engine, 'CNY', valFx.fxRateMap, '2026-03-10')).toEqual({
      debtBaseMinor: 0,
      missingFxCurrencies: []
    })

    expect(
      getTwrSeriesHelper(
        { engine, getBaseCurrency: () => portfolio.getBaseCurrency() },
        { scope: 'investment' }
      )
    ).toEqual(portfolio.getTwrSeries({ scope: 'investment' }))

    expect(getEventWithEntriesHelper(engine, buy.event.id)).toEqual(
      portfolio.getEventWithEntries(buy.event.id)
    )
    expect(listEventsHelper(engine, { accountId: acc.id })).toEqual(
      portfolio.listEvents({ accountId: acc.id })
    )
    expect(exportAllLedgerRowsHelper(engine)).toEqual(portfolio.exportAllLedgerRows())
    expect(listPendingFundSubscriptionsHelper(engine)).toEqual(portfolio.listPendingFundSubscriptions())

    // Cash checkpoint + calibration break detection + reversal
    const cp = portfolio.recordCashCheckpoint({
      accountId: acc.id,
      currency: 'CNY',
      observedDate: '2026-03-05',
      observedTotalBalanceMinor: toMinorUnits(60_000, 'CNY'),
      frozenBalanceMinor: 0,
      note: 'Check'
    })
    const accountsMap = new Map(portfolio.listAccounts().map((a) => [a.id, a]))
    const snapData: LedgerDataSnapshot = {
      accounts: portfolio.listAccounts(),
      assets: portfolio.listAssets(),
      events: portfolio.listEvents().map((e) => e.event),
      positionEntries: portfolio.listEvents().flatMap((e) => e.positionEntries),
      cashEntries: portfolio.listEvents().flatMap((e) => e.cashEntries),
      cashCheckpoints: portfolio.listEvents().flatMap((e) => e.cashCheckpoints),
      calibrationEntries: portfolio.listEvents().flatMap((e) => e.calibrationEntries),
      quotes: portfolio.getQuotesCache(),
      fxRates: portfolio.getFxRates(),
      fxRecordMap: valFx.fxRecordMap,
      fxRateMap: valFx.fxRateMap
    }
    // Deposit 100k - Buy 40,010 = 59,990 != checkpoint 60,000 -> unexplained gap detected
    expect(
      hasUnexplainedCashCalibrationBreak(
        { scope: 'investment', groupScopeKey: ALL_GROUP_SCOPE_KEY },
        '2026-03-02',
        '2026-03-05',
        snapData,
        accountsMap
      )
    ).toBe(true)

    expect(
      getOverviewHelper(
        {
          engine,
          getBaseCurrency: () => portfolio.getBaseCurrency(),
          getSettings: () => portfolio.getSettings(),
          getTodayIso: () => '2026-03-10',
          loadAllLedgerData: () => snapData
        },
        { scope: 'investment', asOfDate: '2026-03-10' }
      ).netWorthBaseMinor
    ).toBe(portfolio.getOverview({ scope: 'investment', asOfDate: '2026-03-10' }).netWorthBaseMinor)

    const rev = portfolio.reverseEvent(cp.event.id, 'undo checkpoint')
    expect(rev.event.eventType).toBe('REVERSAL')
    expect(rev.event.reversesEventId).toBe(cp.event.id)
    expect(dep.event.id).toBeTruthy()
  })

  it('verifies analytics, import rules, check-in, rebalance/taxonomy & intel/share helpers parity', () => {
    const { engine, writeGate, portfolio } = makeEnv('2026-03-10T10:00:00Z')

    const acc = portfolio.upsertAccount({
      name: 'Broker B',
      institution: 'EastMoney',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const asset = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'HS300 ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      accountId: acc.id,
      includeInInvestment: true
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-03-01',
      accountId: acc.id,
      linkCashAccount: true,
      currency: 'CNY',
      grossAmountMinor: toMinorUnits(50_000, 'CNY')
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-03-01',
      accountId: acc.id,
      assetId: asset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(5000),
      unitPriceScaled: toScaledPrice(4.0),
      grossAmountMinor: toMinorUnits(20_000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    portfolio.saveQuotesBatch([
      {
        assetId: asset.id,
        officialPriceScaled: toScaledPrice(4.1),
        prevCloseScaled: toScaledPrice(4.0),
        changeBps: 250,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-03-10T07:00:00Z',
        fetchedAt: '2026-03-10T07:00:00Z',
        navDate: null,
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.recordDailySnapshot('2026-03-10')

    // 1. Analytics helpers parity
    expect(listBenchmarksHelper(engine)).toEqual(portfolio.listBenchmarks())
    const bms = portfolio.listBenchmarks()
    expect(bms.length).toBeGreaterThanOrEqual(2)
    portfolio.importBenchmarkPoints({
      benchmarkId: bms[0].id,
      points: [
        { pointDate: '2026-03-01', valueScaled: toScaledPrice(3500) },
        { pointDate: '2026-03-10', valueScaled: toScaledPrice(3600) }
      ]
    })
    expect(loadBenchmarkPointsHelper(engine, bms[0].id)).toHaveLength(2)
    const blend = portfolio.createBlendBenchmark({
      name: '60/40 Test Blend',
      currency: 'CNY',
      rebalanceFreq: 'monthly',
      components: [
        { benchmarkId: bms[0].id, weightBps: 6000 },
        { benchmarkId: bms[1].id, weightBps: 4000 }
      ]
    })
    expect(blend.kind).toBe('custom_blend')
    expect(portfolio.deleteBenchmark(blend.id)).toEqual({ deleted: true })

    expect(
      getHeatmapAndRiskHelper(
        {
          getTodayIso: () => '2026-03-10',
          getTwrSeries: (inp) => portfolio.getTwrSeries(inp)
        },
        { scope: 'investment', asOfDate: '2026-03-10' }
      )
    ).toEqual(portfolio.getHeatmapAndRisk({ scope: 'investment', asOfDate: '2026-03-10' }))

    expect(
      getAssetReviewDrawerHelper(
        { engine, getAssetById: (id) => portfolio.getAssetById(id) },
        { assetId: asset.id }
      )
    ).toEqual(portfolio.getAssetReviewDrawer({ assetId: asset.id }))

    // 2. Import rules & CSV dedupe helpers parity
    const createdRule = createImportRuleHelper(
      {
        engine,
        writeGate,
        nowProvider: () => new Date('2026-03-10T10:00:00Z'),
        idGenerator: () => 'rule-test-1',
        getAccountById: (id) => portfolio.getAccountById(id)
      },
      {
        name: 'ETF Rule',
        matchField: 'symbol',
        matchOperator: 'equals',
        pattern: '510300',
        actionAccountId: acc.id
      }
    )
    expect(createdRule.version).toBe(1)
    const updatedRule = updateImportRuleHelper(
      {
        engine,
        writeGate,
        nowProvider: () => new Date('2026-03-10T10:01:00Z'),
        getAccountById: (id) => portfolio.getAccountById(id)
      },
      { id: createdRule.id, priority: 10 }
    )
    expect(updatedRule.version).toBe(2)
    expect(listImportRulesHelper(engine)).toEqual(portfolio.listImportRules())
    expect(deleteImportRuleHelper({ engine, writeGate }, createdRule.id)).toEqual({ deleted: true })
    expect(getExistingCsvDedupeSetsHelper(engine)).toEqual(portfolio.getExistingCsvDedupeSets())

    // 3. Quick check-in draft & idempotent commit parity
    const draft = portfolio.getQuickCheckinDraft('2026-03-10')
    expect(
      getQuickCheckinDraftHelper(
        {
          engine,
          getCurrentLedgerGeneration: () => draft.baseGeneration,
          loadAllLedgerData: () => ({
            accounts: portfolio.listAccounts(),
            assets: portfolio.listAssets(),
            events: portfolio.listEvents().map((e) => e.event),
            positionEntries: portfolio.listEvents().flatMap((e) => e.positionEntries),
            cashEntries: portfolio.listEvents().flatMap((e) => e.cashEntries),
            cashCheckpoints: portfolio.listEvents().flatMap((e) => e.cashCheckpoints),
            calibrationEntries: portfolio.listEvents().flatMap((e) => e.calibrationEntries),
            quotes: portfolio.getQuotesCache(),
            fxRates: portfolio.getFxRates(),
            fxRecordMap: {},
            fxRateMap: new Map()
          })
        },
        '2026-03-10'
      )
    ).toEqual(draft)

    const checkinRes1 = portfolio.commitQuickCheckinBatch({
      idempotencyKey: 'checkin-v160-1',
      asOfDate: '2026-03-10',
      expectedGeneration: draft.baseGeneration,
      cashUpdates: draft.cashItems.map((c) => ({
        accountId: c.accountId,
        currency: c.currency,
        observedTotalMinor: c.currentComputedTotalMinor,
        frozenBalanceMinor: c.lastFrozenMinor,
        expectedPriorTotalMinor: c.expectedPriorTotalMinor,
        expectedPriorFrozenMinor: c.expectedPriorFrozenMinor,
        unchanged: false
      })),
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: false
    })
    expect(checkinRes1.idempotentReplay).toBe(false)
    const checkinRes2 = portfolio.commitQuickCheckinBatch({
      idempotencyKey: 'checkin-v160-1',
      asOfDate: '2026-03-10',
      expectedGeneration: draft.baseGeneration,
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: [],
      takeSnapshotAfter: false
    })
    expect(checkinRes2.idempotentReplay).toBe(true)
    expect(checkinRes2.batchId).toBe(checkinRes1.batchId)

    // 4. Rebalance & Taxonomy helpers parity
    portfolio.saveRebalanceTarget({
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      targetLevel: 'asset_class',
      targetWeightsBps: { etf: 10000 },
      driftThresholdBps: 500,
      minTradeMinor: 0
    })
    expect(getRebalanceTargetHelper(engine, ALL_GROUP_SCOPE_KEY, 'asset_class')).toEqual(
      portfolio.getRebalanceTarget(ALL_GROUP_SCOPE_KEY, 'asset_class')
    )
    expect(listRebalanceTargetsHelper(engine)).toEqual(portfolio.listRebalanceTargets())
    const rebalPlan = portfolio.simulateRebalance({
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only'
    })
    expect(rebalPlan.orders.length).toBeGreaterThan(0)

    const dim = portfolio.createTaxonomyDimension({
      code: 'v160-sleeve',
      name: 'Sleeve',
      kind: 'allocation'
    })
    const node = portfolio.createTaxonomyNode({
      dimensionId: dim.id,
      code: 'core',
      name: 'Core',
      color: '#2563EB'
    })
    portfolio.setAssetTaxonomyAssignments({
      assetId: asset.id,
      dimensionId: dim.id,
      assignments: [{ nodeId: node.id, weightBps: 10000 }]
    })
    expect(listTaxonomyHelper(engine)).toEqual(portfolio.listTaxonomy())
    expect(
      getTaxonomyBreakdownHelper(
        { engine, getTodayIso: () => '2026-03-10', listPositions: (o) => portfolio.listPositions(o) },
        { dimensionId: dim.id }
      )
    ).toEqual(portfolio.getTaxonomyBreakdown({ dimensionId: dim.id }))

    // 5. Intel, KOL, Share Card & Emergency Kit helpers parity
    const customFeed = portfolio.addCustomIntelFeed({
      name: 'Test Macro Feed',
      url: 'https://example.com/rss.xml',
      region: 'global'
    })
    expect(listIntelFeedsHelper(engine)).toEqual(portfolio.listIntelFeeds())
    portfolio.saveIntelItemsBatch(customFeed.id, [
      {
        id: 'item-1',
        feedId: customFeed.id,
        feedName: customFeed.name,
        region: 'global',
        title: '510300 ETF hits record volume',
        summaryText: 'HS300 ETF summary',
        linkUrl: 'https://example.com/article-1',
        publishedAt: '2026-03-10T06:00:00Z',
        matchedSymbols: [],
        fetchedAt: '2026-03-10T06:05:00Z'
      }
    ])
    expect(
      listIntelItemsHelper({ engine, getTodayIso: () => '2026-03-10' }, { matchedOnly: true })
    ).toEqual(portfolio.listIntelItems({ matchedOnly: true }))
    expect(portfolio.deleteIntelFeed(customFeed.id)).toEqual({ deleted: true })

    const kol = portfolio.importCustomKolPortfolio({
      name: 'Test KOL',
      holdings: [{ symbol: '510300', name: 'HS300 ETF', market: 'CN_ETF', weightBps: 10000 }]
    })
    expect(listKolPortfoliosHelper(engine)).toEqual(portfolio.listKolPortfolios())
    const kolSim = portfolio.simulateKolPortfolio({
      kolPortfolioId: kol.id,
      budgetBaseMinor: toMinorUnits(100_000, 'CNY')
    })
    expect(kolSim.comparisonRows.length).toBe(1)

    // Extra parity checks on deeper analytics, taxonomy rebalance & CSV commit helpers
    const sankey = portfolio.getSankeyAndXray({ scope: 'investment', asOfDate: '2026-03-10' })
    expect(sankey.sankey.totalAssetsBaseMinor).toBeGreaterThan(0)
    const bmCmp = portfolio.getBenchmarkComparison({
      benchmarkId: bms[0].id,
      scope: 'investment'
    })
    expect(bmCmp.benchmarkId).toBe(bms[0].id)
    const bhCmp = portfolio.getBuyAndHoldComparison({ scope: 'investment' })
    expect(bhCmp.points).toBeDefined()
    const contrib = portfolio.getHoldingContributions({ scope: 'investment' })
    expect(contrib.items).toBeDefined()
    const taxRebal = portfolio.simulateTaxonomyRebalance({
      dimensionId: dim.id,
      targetWeightsBps: { [node.id]: 10000 },
      fundingMode: 'portfolio_cash',
      asOfDate: '2026-03-10'
    })
    expect(taxRebal.diagnostics.length).toBeGreaterThan(0)

    const shareCard = portfolio.getShareCardPayload({ scope: 'investment' })
    expect(shareCard.allocationSlices.length).toBeGreaterThan(0)

    const kitDirect = buildEmergencyKitDataHelper(
      {
        engine,
        nowProvider: () => new Date('2026-03-10T10:00:00Z'),
        listGroups: () => portfolio.listGroups(),
        listAccounts: (o) => portfolio.listAccounts(o),
        listAssets: (o) => portfolio.listAssets(o)
      },
      { ownerDisplayName: 'Owner', handlingInstructions: 'Test notes' }
    )
    expect(kitDirect).toEqual(
      portfolio.buildEmergencyKitData({ ownerDisplayName: 'Owner', handlingInstructions: 'Test notes' })
    )
  })
})
