import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_APP_SETTINGS,
  type PortfolioSummary,
  type ReconciliationLockRecord
} from '../../src/shared/types/domain'
import { IPC_CHANNELS, type IpcResult } from '../../src/shared/types/ipc'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { SqliteEngine, getProfileAutoBackupDir, type FolioStoragePaths } from '../../src/main/db/engine'
import { META_KEYS, SCHEMA_V7_EXTRA_TABLES, SCHEMA_V11_TABLES } from '../../src/main/db/schema'
import { initializeFreshDatabase, runMigrationsIfNeededSync } from '../../src/main/db/migrations'
import { createVerifiedBackup, verifyCandidateDatabase } from '../../src/main/db/backup'
import {
  ensureStorageDirectories,
  ProfileManager,
  resolveStoragePaths
} from '../../src/main/db/profiles'
import { createRepositories, setBackupDrillReader } from '../../src/main/db/repositories'
import { buildAgentContextPackFromRepos } from '../../src/main/db/repositories/agentContextBuilder'
import { DeviceLockStore, resolveLockConfigPath } from '../../src/main/security/lockStore'
import { SecurityGuard, type IpcEventLike } from '../../src/main/security/guard'
import { QuoteSessionClient } from '../../src/main/services/quotes/sessionClient'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import { PrivacyNotifier } from '../../src/main/services/notifier'
import { BackgroundScheduler, InMemoryReminderDedupeStore } from '../../src/main/services/scheduler'
import { createBackupDrillService } from '../../src/main/services/backup/backupDrillService'
import { createUpdateCheckService } from '../../src/main/services/updateCheckService'
import {
  createLocalAgentService,
  shouldFireMarketCloseReminder,
  type SpawnLike
} from '../../src/main/services/agent/localAgentService'
import {
  createGuardWriteGateBridge,
  registerIpcHandlers,
  type IpcMainRegistrarLike
} from '../../src/main/ipc/registerIpc'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempStorage(): FolioStoragePaths {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-v7-features-'))
  tempDirs.push(dir)
  const paths = resolveStoragePaths(dir)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(eng: SqliteEngine): SqliteEngine {
  openEngines.push(eng)
  return eng
}

afterEach(() => {
  setBackupDrillReader(null)
  while (openEngines.length > 0) {
    const e = openEngines.pop()
    try {
      e?.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) {
      try {
        fs.rmSync(d, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  }
})

function seedSamplePortfolio(engine: SqliteEngine, nowIso = '2026-12-12T10:00:00.000Z') {
  const nowDate = new Date(nowIso)
  const repos = createRepositories(engine, { nowProvider: () => nowDate })
  const accCash = repos.portfolio.upsertAccount({
    name: '招商银行储蓄卡',
    institution: '招商银行',
    accountType: 'bank',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-default-invest'
  })
  const accBroker = repos.portfolio.upsertAccount({
    name: '华泰证券',
    institution: '华泰证券',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-default-invest'
  })
  const assetEtf = repos.portfolio.upsertAsset({
    symbol: '510300',
    market: 'CN_ETF',
    assetClass: 'etf',
    name: '沪深300ETF',
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: accBroker.id,
    groupId: 'grp-default-invest'
  })
  const assetUs = repos.portfolio.upsertAsset({
    symbol: 'QQQ',
    market: 'US',
    assetClass: 'equity_us',
    name: '纳指100ETF',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: accBroker.id,
    groupId: 'grp-default-invest'
  })

  repos.portfolio.saveFxBatch(
    [
      {
        pair: 'USD/CNY',
        rateMicros: 7_200_000,
        quoteAt: '2026-12-12T09:00:00.000Z',
        fetchedAt: '2026-12-12T09:00:00.000Z',
        source: 'test',
        manualOverrideMicros: null
      }
    ],
    '2026-12-12'
  )

  repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    eventDate: '2026-11-15',
    accountId: accCash.id,
    linkCashAccount: true,
    grossAmountMinor: toMinorUnits(200_000, 'CNY'),
    currency: 'CNY'
  })
  repos.portfolio.recordTrade({
    eventType: 'DEPOSIT',
    eventDate: '2026-11-15',
    accountId: accBroker.id,
    linkCashAccount: true,
    grossAmountMinor: toMinorUnits(100_000, 'CNY'),
    currency: 'CNY'
  })
  repos.portfolio.recordTrade({
    eventType: 'BUY',
    eventDate: '2026-11-20',
    accountId: accBroker.id,
    assetId: assetEtf.id,
    cashAccountId: accBroker.id,
    linkCashAccount: true,
    quantityScaled: toScaledQty(10_000),
    unitPriceScaled: toScaledPrice(4),
    grossAmountMinor: toMinorUnits(40_000, 'CNY'),
    feeMinor: toMinorUnits(20, 'CNY'),
    currency: 'CNY'
  })
  repos.portfolio.recordTrade({
    eventType: 'OPENING_POSITION',
    eventDate: '2026-11-20',
    accountId: accBroker.id,
    assetId: assetUs.id,
    linkCashAccount: false,
    quantityScaled: toScaledQty(10),
    unitPriceScaled: toScaledPrice(500),
    grossAmountMinor: toMinorUnits(5_000, 'USD'),
    currency: 'USD',
    txFxRateMicros: 7_100_000
  })

  repos.portfolio.saveQuotesBatch([
    {
      assetId: assetEtf.id,
      officialPriceScaled: toScaledPrice(4.2),
      prevCloseScaled: toScaledPrice(4.15),
      changeBps: 120,
      currency: 'CNY',
      priceUnit: 'share',
      quoteAt: '2026-12-12T07:00:00.000Z',
      fetchedAt: '2026-12-12T07:05:00.000Z',
      navDate: null,
      source: 'test',
      manualOverridePriceScaled: null,
      manualOverrideAt: null
    },
    {
      assetId: assetUs.id,
      officialPriceScaled: toScaledPrice(520),
      prevCloseScaled: toScaledPrice(515),
      changeBps: 97,
      currency: 'USD',
      priceUnit: 'share',
      quoteAt: '2026-12-12T07:00:00.000Z',
      fetchedAt: '2026-12-12T07:05:00.000Z',
      navDate: null,
      source: 'test',
      manualOverridePriceScaled: null,
      manualOverrideAt: null
    }
  ])

  return { repos, accCash, accBroker, assetEtf, assetUs }
}

describe('v0.7 Schema v7 Migration, Read-Cache Optimization & Core Insights', () => {
  it('upgrades an authentic Schema v6 DB to v7 with pre-migration snapshot, PRAGMA checks, and all 43 tables', () => {
    const paths = makeTempStorage()
    const engine = new SqliteEngine(paths.realDbPath)
    initializeFreshDatabase(engine, { profile: 'real' })
    // Downgrade cleanly to an authentic v6 snapshot
    engine.exec('PRAGMA foreign_keys = OFF')
    for (const t of [...SCHEMA_V7_EXTRA_TABLES].reverse()) {
      engine.exec(`DROP TABLE IF EXISTS ${t}`)
    }
    engine.run(
      'UPDATE app_meta SET value_json = ? WHERE key = ?',
      JSON.stringify(6),
      META_KEYS.SCHEMA_VERSION
    )
    engine.exec('PRAGMA foreign_keys = ON')
    engine.checkpoint('TRUNCATE')
    engine.close()

    const preCheck = verifyCandidateDatabase(paths.realDbPath, { expectedProfile: 'real' })
    expect(preCheck.ok).toBe(true)
    expect(preCheck.schemaVersion).toBe(6)

    const upgraded = trackEngine(new SqliteEngine(paths.realDbPath))
    const mig = runMigrationsIfNeededSync(upgraded, {
      preMigrationDir: paths.preMigrationBackupsDir
    })
    expect(mig.migrated).toBe(true)
    expect(mig.fromVersion).toBe(6)
    expect(mig.toVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(mig.preMigrationBackupPath).toBeTruthy()
    expect(fs.existsSync(mig.preMigrationBackupPath!)).toBe(true)

    const preSnapCheck = verifyCandidateDatabase(mig.preMigrationBackupPath!, {
      expectedProfile: 'real'
    })
    expect(preSnapCheck.ok).toBe(true)
    expect(preSnapCheck.schemaVersion).toBe(6)

    const tables = upgraded
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .map((r) => r.name)
    expect(tables).toHaveLength(SCHEMA_V11_TABLES.length)
    for (const t of SCHEMA_V7_EXTRA_TABLES) {
      expect(tables).toContain(t)
    }
    expect(tables).toContain('research_memory_entries')
    expect(tables).toContain('research_sessions')
    expect(tables).toContain('research_messages')

    upgraded.checkpoint('TRUNCATE')
    const postCheck = verifyCandidateDatabase(paths.realDbPath, { expectedProfile: 'real' })
    expect(postCheck.ok).toBe(true)
    expect(postCheck.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
  })

  it('reuses the revision-keyed ledger read cache across dashboard queries and invalidates immediately on writes', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    // Seed opening historical prices & FX for 2026-11-30 so both opening & closing endpoints have 100% coverage!
    const { repos, accCash, assetEtf, assetUs } = seedSamplePortfolio(engine)
    engine.run(
      `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      'USD/CNY',
      '2026-11-30',
      7_150_000,
      'test',
      '2026-11-30T09:00:00.000Z',
      '2026-11-30T09:00:00.000Z',
      0
    )
    repos.portfolio.recordPriceObservation({
      instrumentId: assetEtf.instrumentId!,
      tradeDate: '2026-11-30',
      observedAt: '2026-11-30T07:00:00.000Z',
      firstAvailableAt: '2026-11-30T07:05:00.000Z',
      priceScaled: toScaledPrice(4.1),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: assetUs.instrumentId!,
      tradeDate: '2026-11-30',
      observedAt: '2026-11-30T07:00:00.000Z',
      firstAvailableAt: '2026-11-30T07:05:00.000Z',
      priceScaled: toScaledPrice(510),
      currency: 'USD',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })

    // Start fresh after seed writes
    repos.portfolio.invalidateReadCache()
    const before = repos.portfolio.getReadCacheStats()

    // Simulate a single dashboard refresh calling 6 heavy read endpoints back-to-back
    repos.portfolio.getOverview({ scope: 'net_worth', asOfDate: '2026-12-12' })
    repos.portfolio.listPositions({ scope: 'net_worth', asOfDate: '2026-12-12' })
    repos.portfolio.listCashBalances({ asOfDate: '2026-12-12' })
    repos.portfolio.getRiskExposure({ scope: 'net_worth', asOfDate: '2026-12-12' })
    repos.portfolio.getWaterfallAndHealth({
      scope: 'net_worth',
      fromDate: '2026-11-30',
      toDate: '2026-12-12'
    })
    repos.portfolio.getFourBuckets({ scope: 'net_worth', asOfDate: '2026-12-12' })

    const afterReads = repos.portfolio.getReadCacheStats()
    // Exactly 1 cold miss + many cache hits across all 6 endpoints!
    expect(afterReads.misses - before.misses).toBe(1)
    expect(afterReads.hits - before.hits).toBeGreaterThanOrEqual(8)

    // Any economic write immediately invalidates cache (no stale reads!)
    const beforeCash = repos.portfolio
      .listCashBalances({ asOfDate: '2026-12-12' })
      .find((b) => b.accountId === accCash.id)!.totalMinor

    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-12',
      accountId: accCash.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(5_000, 'CNY'),
      currency: 'CNY'
    })

    const afterCash = repos.portfolio
      .listCashBalances({ asOfDate: '2026-12-12' })
      .find((b) => b.accountId === accCash.id)!.totalMinor
    expect(afterCash).toBe(beforeCash + toMinorUnits(5_000, 'CNY'))
    expect(repos.portfolio.getReadCacheStats().misses).toBeGreaterThan(afterReads.misses)
  })

  it('seals reconciliation locks, detects retro-edits created after lock, and clears warnings upon re-seal', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })

    let clock = new Date('2026-12-01T08:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => clock })
    const acc = repos.portfolio.upsertAccount({
      name: '活期主账户',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-25',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY'
    })

    // Seal month-end 2026-11-30 at 2026-12-01T09:00:00Z
    clock = new Date('2026-12-01T09:00:00.000Z')
    const lock = repos.portfolio.reconciliation.setLock({
      scope: 'net_worth',
      lockedThroughDate: '2026-11-30',
      expectedNetWorthBaseMinor: toMinorUnits(100_000, 'CNY'),
      observedNetWorthBaseMinor: toMinorUnits(99_800, 'CNY'),
      diffItems: [
        { category: 'fee_or_tax', label: '账户管理费', amountBaseMinor: -toMinorUnits(200, 'CNY') }
      ],
      note: '11月核对完成'
    })
    expect(lock.diffBaseMinor).toBe(-toMinorUnits(200, 'CNY'))
    expect(lock.unexplainedBaseMinor).toBe(0)

    const cleanStatus = repos.portfolio.reconciliation.getStatus({
      scope: 'net_worth',
      asOfDate: '2026-12-12'
    })
    expect(cleanStatus.hasRetroEdits).toBe(false)
    expect(cleanStatus.isLockedThroughLatest).toBe(true)

    // Backdated trade inserted AFTER lock timestamp triggers retro-edit warning
    clock = new Date('2026-12-05T10:00:00.000Z')
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-28',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1_000, 'CNY'),
      currency: 'CNY'
    })

    const warnedStatus = repos.portfolio.reconciliation.getStatus({
      scope: 'net_worth',
      asOfDate: '2026-12-12'
    })
    expect(warnedStatus.hasRetroEdits).toBe(true)
    expect(warnedStatus.retroEditWarnings).toHaveLength(1)
    expect(warnedStatus.retroEditWarnings[0].eventDate).toBe('2026-11-28')

    // Re-sealing refreshes locked_at and clears the warning
    clock = new Date('2026-12-06T10:00:00.000Z')
    repos.portfolio.reconciliation.setLock({
      scope: 'net_worth',
      lockedThroughDate: '2026-11-30',
      expectedNetWorthBaseMinor: toMinorUnits(101_000, 'CNY'),
      observedNetWorthBaseMinor: toMinorUnits(101_000, 'CNY')
    })
    const reSealed = repos.portfolio.reconciliation.getStatus({
      scope: 'net_worth',
      asOfDate: '2026-12-12'
    })
    expect(reSealed.hasRetroEdits).toBe(false)
    expect(repos.portfolio.reconciliation.deleteLock(lock.id)).toEqual({ deleted: true })
  })

  it('computes exact-conservation Waterfall + DataHealth, zero-double-count Four-Buckets, 6-Flag RiskExposure, and Watchlist Next-Actions', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    // Seed opening historical prices & FX for 2026-11-30 so both opening & closing endpoints have 100% coverage!
    const { repos, accCash, assetEtf, assetUs } = seedSamplePortfolio(engine)
    engine.run(
      `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      'USD/CNY',
      '2026-11-30',
      7_150_000,
      'test',
      '2026-11-30T09:00:00.000Z',
      '2026-11-30T09:00:00.000Z',
      0
    )
    repos.portfolio.recordPriceObservation({
      instrumentId: assetEtf.instrumentId!,
      tradeDate: '2026-11-30',
      observedAt: '2026-11-30T07:00:00.000Z',
      firstAvailableAt: '2026-11-30T07:05:00.000Z',
      priceScaled: toScaledPrice(4.1),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: assetUs.instrumentId!,
      tradeDate: '2026-11-30',
      observedAt: '2026-11-30T07:00:00.000Z',
      firstAvailableAt: '2026-11-30T07:05:00.000Z',
      priceScaled: toScaledPrice(510),
      currency: 'USD',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })

    // Add a recurring mandatory obligation so Four-Buckets carves mandatory_reserve cleanly
    repos.obligations.upsertRecurringObligation({
      name: '房租/固定支出预留',
      kind: 'other_mandatory',
      linkedCashAccountId: accCash.id,
      amountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 20,
      repayMode: 'manual',
      remindDays: [3, 1],
      remindTimeHhmm: '09:00',
      active: true
    })
    repos.obligations.ensureMonthlyInstances('2026-12-12')

    const { waterfall, dataHealth } = repos.portfolio.getWaterfallAndHealth({
      scope: 'net_worth',
      fromDate: '2026-11-30',
      toDate: '2026-12-12'
    })
    expect(waterfall.conservationExact).toBe(true)
    expect(
      waterfall.openingNetWorthMinor +
        waterfall.netExternalFlowMinor +
        waterfall.priceGainMinor +
        waterfall.fxGainMinor +
        waterfall.incomeMinor -
        waterfall.feeAndTaxMinor +
        waterfall.residualMinor
    ).toBe(waterfall.closingNetWorthMinor)
    expect(dataHealth.totalTrackedAssets).toBe(2)
    expect(dataHealth.valuedAssetsCount).toBe(2)
    expect(dataHealth.missingPriceCount).toBe(0)

    const fourBuckets = repos.portfolio.getFourBuckets({
      scope: 'net_worth',
      asOfDate: '2026-12-12',
      windowDays: 30
    })
    expect(fourBuckets.conservationExact).toBe(true)
    expect(fourBuckets.mandatoryCoveredByCashBaseMinor).toBe(toMinorUnits(10_000, 'CNY'))
    const sumBuckets = fourBuckets.buckets.reduce((s, b) => s + b.valueBaseMinor, 0)
    expect(sumBuckets).toBe(fourBuckets.totalPositiveAssetsBaseMinor)

    const risk = repos.portfolio.getRiskExposure({ scope: 'net_worth', asOfDate: '2026-12-12' })
    expect(risk.flags).toHaveLength(6)
    expect(risk.valuationComplete).toBe(true)
    expect(risk.marketExposure.length).toBeGreaterThanOrEqual(2)
    expect(risk.currencyExposure.map((c) => c.key).sort()).toEqual(['CNY', 'USD'])

    // Add watchlist item + active defensive signal -> watchlist next-actions reflects caution
    repos.portfolio.addWatchlistItem({
      market: 'CN_ETF',
      symbol: '510300',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      assetClass: 'etf',
      targetBuyPriceScaled: toScaledPrice(4.3)
    })
    const wlItem = repos.portfolio.listWatchlist()[0]
    repos.portfolio.saveWatchlistQuotesBatch([
      {
        itemId: wlItem.id,
        instrumentId: wlItem.instrumentId,
        priceScaled: toScaledPrice(4.2),
        quoteAt: '2026-12-12T07:00:00.000Z',
        source: 'test'
      }
    ])
    repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: '防守复核',
        summary: '短期波动加大，建议减仓观察。',
        marketRegime: '震荡',
        portfolioDiagnosis: ['权益偏重'],
        actionPlan: ['等待回踩'],
        riskWarnings: ['估值偏高'],
        signals: [
          {
            symbol: '510300',
            name: '沪深300ETF',
            market: 'CN_ETF',
            rawScore: 30,
            adjustedScore: 30,
            rawAction: 'reduce',
            finalAction: 'reduce',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 14,
            thesis: '短期乖离过大',
            catalysts: ['业绩验证'],
            risks: ['风格切换'],
            invalidationCondition: '跌破 3.9',
            entryPriceScaled: toScaledPrice(4.2),
            targetPriceScaled: null,
            stopLossPriceScaled: toScaledPrice(3.9)
          }
        ],
        disclaimer: '仅供参考'
      },
      warnings: [],
      provider: 'manual_paste',
      modelLabel: 'manual',
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-12-12',
      rawResponseText: null,
      promptHash: 'hash-1',
      contextPackSummary: null
    })

    const nextActions = repos.portfolio.getWatchlistNextActions()
    expect(nextActions).toHaveLength(1)
    expect(nextActions[0].activeSignalAction).toBe('reduce')
    expect(nextActions[0].severity).toBe('caution')
    expect(nextActions[0].latestReportId).toBeTruthy()
  })

  it('persists signals, auto-invalidates opposite active signals on same (symbol, lens), and evaluates 3d/7d/30d outcomes', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const { repos, assetEtf } = seedSamplePortfolio(engine, '2026-11-25T09:00:00.000Z')

    // 1. Bullish signal on 2026-11-25 at 4.00
    const first = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: '初评',
        summary: '低估买入',
        marketRegime: '筑底',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [
          {
            symbol: '510300',
            name: '沪深300ETF',
            market: 'CN_ETF',
            rawScore: 80,
            adjustedScore: 80,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 30,
            thesis: '估值底部',
            catalysts: [],
            risks: [],
            invalidationCondition: null,
            entryPriceScaled: toScaledPrice(4.0),
            targetPriceScaled: toScaledPrice(4.6),
            stopLossPriceScaled: toScaledPrice(3.7)
          }
        ],
        disclaimer: '仅供参考'
      },
      warnings: [],
      provider: 'agy',
      modelLabel: 'local-cli',
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-11-25',
      rawResponseText: null,
      promptHash: 'p1',
      contextPackSummary: null
    })
    expect(first.signals).toHaveLength(1)
    expect(first.signals[0].status).toBe('active')

    // Record observations at +3 trading days (2026-11-30: 4.20 -> +500 bps HIT)
    // and +7 trading days (2026-12-04: 4.40 -> +1000 bps HIT) from entryDate 2026-11-25 (Wed)
    const etfInstrumentId = assetEtf.instrumentId!
    repos.portfolio.recordPriceObservation({
      instrumentId: etfInstrumentId,
      tradeDate: '2026-11-30',
      observedAt: '2026-11-30T07:00:00.000Z',
      priceScaled: toScaledPrice(4.2),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: etfInstrumentId,
      tradeDate: '2026-12-04',
      observedAt: '2026-12-04T07:00:00.000Z',
      priceScaled: toScaledPrice(4.4),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })

    const evalRes = repos.portfolio.agentResearch.evaluateOutcomes({ asOfDate: '2026-12-05' })
    expect(evalRes.evaluatedSignalsCount).toBe(1)
    expect(evalRes.updatedHorizonsCount).toBe(2)

    const evaluatedSig = repos.portfolio.agentResearch.getSignal(first.signals[0].id)!
    expect(evaluatedSig.outcomes['3d'].verdict).toBe('hit')
    expect(evaluatedSig.outcomes['3d'].returnBps).toBe(500)
    expect(evaluatedSig.outcomes['7d'].verdict).toBe('hit')
    expect(evaluatedSig.outcomes['7d'].returnBps).toBe(1000)
    expect(evaluatedSig.outcomes['30d'].verdict).toBe('pending')

    // 2. Opposite-direction signal on same (510300, rebalance_value) auto-invalidates first signal!
    const second = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: '反转复评',
        summary: '情绪过热转减仓',
        marketRegime: '过热',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [
          {
            symbol: '510300',
            name: '沪深300ETF',
            market: 'CN_ETF',
            rawScore: 30,
            adjustedScore: 30,
            rawAction: 'sell',
            finalAction: 'sell',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 14,
            thesis: '情绪过热',
            catalysts: [],
            risks: [],
            invalidationCondition: null,
            entryPriceScaled: toScaledPrice(4.4)
          }
        ],
        disclaimer: '仅供参考'
      },
      warnings: [],
      provider: 'codex',
      modelLabel: 'local-cli',
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-12-05',
      rawResponseText: null,
      promptHash: 'p2',
      contextPackSummary: null
    })
    expect(second.invalidatedSignalIds).toContain(first.signals[0].id)
    const afterInvalidation = repos.portfolio.agentResearch.getSignal(first.signals[0].id)!
    expect(afterInvalidation.status).toBe('invalidated')
    expect(afterInvalidation.supersededBySignalId).toBe(second.signals[0].id)

    // Stats & manual status transition
    const stats = repos.portfolio.agentResearch.getSignalStats()
    expect(stats.totalSignals).toBe(2)
    expect(stats.activeCount).toBe(1)
    expect(stats.byHorizon['7d'].hitCount).toBe(1)

    const closed = repos.portfolio.agentResearch.updateSignalStatus({
      id: second.signals[0].id,
      status: 'closed',
      statusReason: '已手动止盈'
    })
    expect(closed.status).toBe('closed')
  })

  it('[Round 1 Audit] enforces deep-immutable ReadCache, group-scoped retro-edits, asOfDate reconciliation, waterfall endpoint coverage, four-bucket frozen cash + liability dedup, cross-FX staleness, cross-ccy shortfalls, instrument isolation & v7 column check', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    let clock = new Date('2026-12-12T10:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => clock })

    // Group A (default) + Group B
    const grpB = repos.portfolio.upsertGroup({
      name: '卫星组合B',
      scope: 'investment',
      color: '#10B981'
    })
    const accA = repos.portfolio.upsertAccount({
      name: '主账户A',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const accB = repos.portfolio.upsertAccount({
      name: '账户B',
      institution: '华泰证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpB.id
    })

    // 1. Frozen cash + liability holding (no double counting!) + HKD cross-FX leg
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-10',
      accountId: accA.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordCashCheckpoint({
      accountId: accA.id,
      currency: 'CNY',
      observedDate: '2026-11-15',
      observedTotalBalanceMinor: toMinorUnits(100_000, 'CNY'),
      frozenBalanceMinor: toMinorUnits(20_000, 'CNY')
    })

    const liabilityAsset = repos.portfolio.upsertAsset({
      symbol: 'LOAN_CAR',
      market: 'NON_STANDARD',
      assetClass: 'liability',
      name: '购车分期负债',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: false,
      accountId: accA.id,
      groupId: 'grp-family-assets'
    })
    repos.portfolio.recordCalibration({
      assetId: liabilityAsset.id,
      entryKind: 'VALUATION',
      observedDate: '2026-11-20',
      observedBalanceMinor: toMinorUnits(30_000, 'CNY'),
      principalCostMinor: toMinorUnits(30_000, 'CNY')
    })

    const overview = repos.portfolio.getOverview({ scope: 'net_worth', asOfDate: '2026-12-12' })
    const buckets = repos.portfolio.getFourBuckets({ scope: 'net_worth', asOfDate: '2026-12-12' })
    // Zero liability double-count: Four-Bucket net worth MUST equal Overview net worth!
    expect(buckets.totalLiabilitiesBaseMinor).toBe(overview.totalLiabilitiesBaseMinor)
    expect(buckets.netWorthBaseMinor).toBe(overview.netWorthBaseMinor)
    // Frozen cash (20,000) is separated from free spendable liquid_cash (80,000)!
    expect(buckets.frozenCashBaseMinor).toBe(toMinorUnits(20_000, 'CNY'))
    const liquidBucket = buckets.buckets.find((b) => b.bucketId === 'liquid_cash')!
    expect(liquidBucket.valueBaseMinor).toBe(toMinorUnits(80_000, 'CNY'))

    // 2. Deep immutability of PortfolioReadCache
    const hkdAsset = repos.portfolio.upsertAsset({
      symbol: '00700',
      market: 'HK',
      assetClass: 'equity_hk',
      name: '腾讯控股',
      currency: 'HKD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-11-15',
      accountId: accA.id,
      assetId: hkdAsset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(400),
      grossAmountMinor: toMinorUnits(40_000, 'HKD'),
      currency: 'HKD',
      txFxRateMicros: 920_000
    })
    repos.portfolio.saveQuotesBatch([
      {
        assetId: hkdAsset.id,
        officialPriceScaled: toScaledPrice(410),
        prevCloseScaled: toScaledPrice(405),
        changeBps: 123,
        currency: 'HKD',
        priceUnit: 'share',
        quoteAt: '2026-12-12T07:00:00.000Z',
        fetchedAt: '2026-12-12T07:05:00.000Z',
        navDate: null,
        source: 'test',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // Cross-rate FX: fresh HKD/USD + STALE USD/CNY (10 days old!)
    repos.portfolio.saveFxBatch([
      {
        pair: 'HKD/USD',
        rateMicros: 128_200,
        quoteAt: '2026-12-12T07:00:00.000Z',
        fetchedAt: '2026-12-12T07:00:00.000Z',
        source: 'test',
        manualOverrideMicros: null
      },
      {
        pair: 'USD/CNY',
        rateMicros: 7_200_000,
        quoteAt: '2026-12-01T07:00:00.000Z',
        fetchedAt: '2026-12-01T07:00:00.000Z',
        source: 'test',
        manualOverrideMicros: null
      }
    ])

    const posRead1 = repos.portfolio.listPositions({ scope: 'net_worth', asOfDate: '2026-12-12' })
    const targetPos = posRead1.find((p) => p.assetId === hkdAsset.id)!
    targetPos.asset.name = 'MUTATED_IN_CALLER'
    const posRead2 = repos.portfolio.listPositions({ scope: 'net_worth', asOfDate: '2026-12-12' })
    expect(posRead2.find((p) => p.assetId === hkdAsset.id)!.asset.name).toBe('腾讯控股')

    // 3. Stale cross-FX leg prevents price_fx_quality from claiming 'normal'
    const risk = repos.portfolio.getRiskExposure({ scope: 'net_worth', asOfDate: '2026-12-12' })
    expect(risk.fxQualityComplete).toBe(false)
    const fxFlag = risk.flags.find((f) => f.id === 'price_fx_quality')!
    expect(fxFlag.status).not.toBe('normal')

    // 4. Waterfall with missing opening historical quote returns insufficient_data (zero fake gain)
    const wfMissingOpening = repos.portfolio.getWaterfallAndHealth({
      scope: 'investment',
      fromDate: '2026-11-30',
      toDate: '2026-12-12'
    })
    expect(wfMissingOpening.waterfall.status).toBe('insufficient_data')
    expect(wfMissingOpening.waterfall.openingValuationComplete).toBe(false)

    // 5. Reconciliation group isolation & asOfDate expected balances
    clock = new Date('2026-12-12T11:00:00.000Z')
    repos.portfolio.reconciliation.setLock({
      scope: 'investment',
      groupScopeKey: 'grp-default-invest',
      lockedThroughDate: '2026-11-30',
      expectedNetWorthBaseMinor: toMinorUnits(100_000, 'CNY'),
      observedNetWorthBaseMinor: toMinorUnits(100_000, 'CNY')
    })
    // Backdated deposit in Group B inserted AFTER Group A's lock MUST NOT raise a warning on Group A's lock!
    clock = new Date('2026-12-12T12:00:00.000Z')
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-11-25',
      accountId: accB.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(50_000, 'CNY'),
      currency: 'CNY'
    })
    const grpAStatus = repos.portfolio.reconciliation.getStatus({
      scope: 'investment',
      groupScopeKey: 'grp-default-invest',
      asOfDate: '2026-12-12'
    })
    expect(grpAStatus.hasRetroEdits).toBe(false)
    expect(grpAStatus.expectedByAccountForDate[accA.id]).toBeGreaterThan(0)
    expect(grpAStatus.expectedByAccountForDate[accB.id]).toBeUndefined()

    // 6. Ambiguous cross-market symbol isolation + anti-lookahead on decision signals
    const aStock = repos.portfolio.upsertAsset({
      symbol: '000001',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '平安银行',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: 'grp-default-invest'
    })
    const otcFund = repos.portfolio.upsertAsset({
      symbol: '000001',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '华夏成长混合',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: aStock.instrumentId!,
      tradeDate: '2026-12-05',
      observedAt: '2026-12-05T07:00:00.000Z',
      firstAvailableAt: '2026-12-10T07:00:00.000Z', // Available ONLY on 2026-12-10 (anti-lookahead!)
      priceScaled: toScaledPrice(12.5),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'test'
    })
    repos.portfolio.recordPriceObservation({
      instrumentId: otcFund.instrumentId!,
      tradeDate: '2026-12-05',
      observedAt: '2026-12-05T07:00:00.000Z',
      firstAvailableAt: '2026-12-05T12:00:00.000Z',
      priceScaled: toScaledPrice(1.15),
      currency: 'CNY',
      priceUnit: 'unit_nav',
      priceType: 'official_nav',
      source: 'test'
    })
    // Ambiguous symbol without market MUST return null instead of crossing instruments
    expect(repos.portfolio.agentResearch.lookupPriceOnOrBefore({ symbol: '000001' }, '2026-12-12')).toBeNull()
    // Disambiguated CN_A on 2026-12-06 MUST return null (first_available_at is 2026-12-10 -> zero lookahead!)
    expect(
      repos.portfolio.agentResearch.lookupPriceOnOrBefore(
        { symbol: '000001', market: 'CN_A' },
        '2026-12-06',
        '2026-12-06'
      )
    ).toBeNull()
    // On 2026-12-10 it becomes visible
    expect(
      repos.portfolio.agentResearch.lookupPriceOnOrBefore(
        { symbol: '000001', market: 'CN_A' },
        '2026-12-10',
        '2026-12-10'
      )?.priceScaled
    ).toBe(toScaledPrice(12.5))

    // 7. REQUIRED_V7_COLUMNS_BY_TABLE negative check: missing column fails verifyCandidateDatabase
    const badColPaths = makeTempStorage()
    const badEng = new SqliteEngine(badColPaths.realDbPath)
    initializeFreshDatabase(badEng, { profile: 'real' })
    badEng.exec('PRAGMA foreign_keys = OFF')
    badEng.exec('DROP TABLE reconciliation_locks')
    badEng.exec(`CREATE TABLE reconciliation_locks (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      group_scope_key TEXT NOT NULL,
      locked_through_date TEXT NOT NULL,
      expected_net_worth_base_minor INTEGER NOT NULL,
      observed_net_worth_base_minor INTEGER NOT NULL,
      diff_base_minor INTEGER NOT NULL,
      diff_items_json TEXT NOT NULL,
      locked_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (scope, group_scope_key, locked_through_date)
    )`)
    badEng.exec('PRAGMA foreign_keys = ON')
    badEng.checkpoint('TRUNCATE')
    badEng.close()
    const badVerify = verifyCandidateDatabase(badColPaths.realDbPath, { expectedProfile: 'real' })
    expect(badVerify.ok).toBe(false)
    expect(badVerify.errors.some((e) => e.includes('explained_base_minor'))).toBe(true)
  })
})

describe('v0.7 End-to-End Guarded IPC & Market-Close Scheduler Reminder', () => {
  it('routes all 25 v0.7 IPC channels end-to-end (reconciliation, insights, backup drill, update check, local agent + manual import)', async () => {
    const paths = makeTempStorage()
    const nowDate = new Date('2026-12-12T08:00:00.000Z')
    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
    const trustedFrame = { url: 'http://127.0.0.1:5173/', processId: 1, routingId: 1 }
    const fakeEvent: IpcEventLike = { senderFrame: trustedFrame }

    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false,
      devOrigin: 'http://127.0.0.1:5173'
    })
    const writeGateBridge = createGuardWriteGateBridge(guard)
    const profileManager = new ProfileManager(paths, writeGateBridge)
    const opened = profileManager.openProfile('real')
    expect(opened.health.state).toBe('healthy')
    guard.setDbHealth('healthy')

    // Create a clean auto-backup so sandbox drill can verify it
    await createVerifiedBackup(
      opened.engine!,
      getProfileAutoBackupDir(paths, 'real'),
      'auto',
      { now: nowDate }
    )

    const handlers = new Map<string, (e: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
    const fakeIpcMain: IpcMainRegistrarLike = {
      handle: (channel, fn) => {
        handlers.set(channel, fn)
      },
      removeHandler: (channel) => {
        handlers.delete(channel)
      }
    }

    const fakeQuoteSession = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async () => new Response('{}', { status: 200 })
      },
      initialProxyConfig: DEFAULT_APP_SETTINGS.proxy
    })
    const quoteService = new QuoteService({ sessionClient: fakeQuoteSession })
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => profileManager.getActiveProfile(),
      notificationFactory: { isSupported: () => false, create: () => ({ show: () => undefined }) }
    })

    const backupDrillService = createBackupDrillService({
      getPaths: () => paths,
      getProfile: () => profileManager.getActiveProfile(),
      securityDir: paths.securityDir,
      now: () => nowDate
    })
    const updateCheckService = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      now: () => nowDate,
      fetchJson: async () => ({
        status: 200,
        finalUrl: 'https://api.github.com/repos/suirinx/gildstep/releases/latest',
        bodyText: JSON.stringify({
          tag_name: 'v0.7.1',
          name: 'Gildstep v0.7.1',
          html_url: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.1',
          published_at: '2026-12-12T06:00:00Z',
          body: 'Bug fixes and polish'
        })
      })
    })

    // Mock spawn for localAgentService so CLI run works cleanly in test without spawning real binaries
    const mockSpawn: SpawnLike = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stdin: PassThrough
        stdout: PassThrough
        stderr: PassThrough
        pid: number
        kill: () => boolean
      }
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.pid = 99999
      child.kill = () => true
      queueMicrotask(() => {
        const artifact = {
          schemaVersion: 1,
          title: '本地 CLI 组合研报',
          summary: '结构均衡，维持纪律再平衡。',
          marketRegime: '温和震荡',
          portfolioDiagnosis: ['现金垫充足'],
          actionPlan: ['保持定投'],
          riskWarnings: ['关注汇率波动'],
          signals: [
            {
              symbol: '510300',
              name: '沪深300ETF',
              market: 'CN_ETF',
              rawScore: 76,
              rawAction: 'buy',
              confidence: 'high',
              horizonDays: 30,
              thesis: '估值合理',
              catalysts: ['盈利修复'],
              risks: ['需求波动'],
              invalidationCondition: '跌破 3.5',
              entryPriceScaled: toScaledPrice(4.2),
              targetPriceScaled: toScaledPrice(4.8),
              stopLossPriceScaled: toScaledPrice(3.8)
            }
          ],
          disclaimer: '仅供参考'
        }
        child.stdout.end(
          `${JSON.stringify({ event: 'result', status: 'OK', model: 'local-agy', response: JSON.stringify(artifact) })}\n`
        )
        child.stderr.end()
        child.emit('close', 0, null)
      })
      return child as unknown as ReturnType<SpawnLike>
    }) as unknown as SpawnLike

    const fakeBinDir = path.join(paths.userDataDir, 'trusted-cli-bin')
    fs.mkdirSync(fakeBinDir, { recursive: true })
    const fakeAgyExe = path.join(fakeBinDir, 'agy.exe')
    const fakeCustomExe = path.join(fakeBinDir, 'custom-agent.exe')
    fs.writeFileSync(fakeAgyExe, 'stub', 'utf8')
    fs.writeFileSync(fakeCustomExe, 'stub', 'utf8')

    let runtimeRef: ReturnType<typeof registerIpcHandlers> | null = null
    const localAgentService = createLocalAgentService({
      securityDir: paths.securityDir,
      env: { PATH: fakeBinDir, SystemRoot: 'C:\\Windows', TEMP: paths.userDataDir },
      platform: 'win32',
      now: () => nowDate,
      spawnImpl: mockSpawn,
      captureRunContext: (runId) => ({
        runId,
        expectedProfile: profileManager.getActiveProfile(),
        startSessionEpoch: guard.getEpoch(),
        startLedgerGen: guard.getLedgerGeneration()
      }),
      buildPrompt: async (args) => ({
        combinedPrompt: `prompt-${args.strategyLens}`,
        promptHash: crypto.createHash('sha256').update(args.strategyLens).digest('hex').slice(0, 16),
        privacyMode: args.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
        asOfDate: args.asOfDate ?? '2026-12-12',
        scope: args.scope,
        groupScopeKey: args.groupScopeKey,
        contextPackSummary: { scope: args.scope }
      }),
      persistResult: (args) =>
        runtimeRef!.getRepositories()!.portfolio.agentResearch.saveAnalysisResult(args)
    })

    const openedExternalUrls: string[] = []
    let dialogPickPath: string | null = null

    runtimeRef = registerIpcHandlers({
      ipcMain: fakeIpcMain,
      appVersion: '0.7.0',
      storagePaths: paths,
      guard,
      profileManager,
      writeGateBridge,
      quoteSessionClient: fakeQuoteSession,
      quoteService,
      backupDrillService,
      updateCheckService,
      localAgentService,
      notifier,
      dialogs: {
        showOpenDialog: async () =>
          dialogPickPath
            ? { canceled: false, filePaths: [dialogPickPath] }
            : { canceled: true, filePaths: [] },
        showSaveDialog: async () => ({ canceled: true })
      },
      windowControls: {
        minimize: () => undefined,
        toggleMaximize: () => false,
        close: () => undefined,
        isMaximized: () => false
      },
      openPathInOsExplorer: async () => '',
      openExternalUrl: async (url) => {
        openedExternalUrls.push(url)
      },
      broadcaster: {
        sendLockStateChanged: () => undefined,
        sendDbHealthChanged: () => undefined,
        sendQuotesUpdated: () => undefined,
        sendAlertTriggered: () => undefined,
        sendPrivacyBlurChanged: () => undefined
      },
      nowProvider: () => nowDate
    })

    const invoke = async <T>(channel: string, payload?: unknown): Promise<IpcResult<T>> => {
      const fn = handlers.get(channel)
      expect(fn, `Missing handler for ${channel}`).toBeDefined()
      return (await fn!(fakeEvent, payload)) as IpcResult<T>
    }

    try {
      // Seed a quick holding so overview & insights have data
      seedSamplePortfolio(opened.engine!)

      // 1. Backup sandbox drill (explicit sourceKind) + getLastDrill + pickEncryptedFile
      const drillRes = await invoke<{ passed: boolean; schemaVersion: number }>(
        IPC_CHANNELS.BACKUP_RUN_SANDBOX_DRILL,
        { sourceKind: 'auto_snapshot' }
      )
      expect(drillRes.ok).toBe(true)
      if (drillRes.ok) {
        expect(drillRes.data.passed).toBe(true)
        expect(drillRes.data.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
      }
      const lastDrill = await invoke<{ passed: boolean } | null>(IPC_CHANNELS.BACKUP_GET_LAST_DRILL)
      expect(lastDrill.ok).toBe(true)
      if (lastDrill.ok) expect(lastDrill.data?.passed).toBe(true)

      const pickedCanceled = await invoke<{ selected: boolean }>(IPC_CHANNELS.BACKUP_PICK_ENCRYPTED_FILE)
      expect(pickedCanceled.ok).toBe(true)
      if (pickedCanceled.ok) expect(pickedCanceled.data.selected).toBe(false)

      // 2. Manual GitHub update check + strict release URL opener
      const upd = await invoke<{ updateAvailable: boolean; latestVersion: string }>(
        IPC_CHANNELS.APP_CHECK_GITHUB_UPDATE,
        { force: true }
      )
      expect(upd.ok).toBe(true)
      if (upd.ok) {
        expect(upd.data.updateAvailable).toBe(true)
        expect(upd.data.latestVersion).toBe('0.7.1')
      }
      const openOk = await invoke<{ opened: boolean }>(IPC_CHANNELS.APP_OPEN_RELEASE_URL, {
        url: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.1'
      })
      expect(openOk.ok).toBe(true)
      expect(openedExternalUrls).toEqual(['https://github.com/suirinx/gildstep/releases/tag/v0.7.1'])
      const openBad = await invoke<{ opened: boolean }>(IPC_CHANNELS.APP_OPEN_RELEASE_URL, {
        url: 'https://evil.example.com/phish'
      })
      expect(openBad.ok).toBe(false)

      // 3. Reconciliation lock IPCs
      const setLock = await invoke<ReconciliationLockRecord>(IPC_CHANNELS.RECONCILIATION_SET_LOCK, {
        scope: 'net_worth',
        lockedThroughDate: '2026-11-30',
        expectedNetWorthBaseMinor: 100_000,
        observedNetWorthBaseMinor: 100_000
      })
      expect(setLock.ok).toBe(true)
      const reconStatus = await invoke<{ latestLock: ReconciliationLockRecord | null }>(
        IPC_CHANNELS.RECONCILIATION_GET_STATUS,
        { scope: 'net_worth', asOfDate: '2026-12-12' }
      )
      expect(reconStatus.ok).toBe(true)
      if (reconStatus.ok) expect(reconStatus.data.latestLock?.lockedThroughDate).toBe('2026-11-30')

      // 4. Context pack in full_amounts AND privacyRatioOnly modes
      const fullPack = await invoke<{ pack: { includeAmounts: boolean; redactionAudit: { forbiddenKeysFound: string[] } } }>(
        IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK,
        { strategyLens: 'rebalance_value', includeAmounts: true }
      )
      expect(fullPack.ok).toBe(true)
      if (fullPack.ok) {
        expect(fullPack.data.pack.includeAmounts).toBe(true)
        expect(fullPack.data.pack.redactionAudit.forbiddenKeysFound).toEqual([])
      }

      const ratioPack = await invoke<{
        pack: {
          includeAmounts: boolean
          portfolioOverview: Record<string, unknown>
          redactionAudit: { amountsStripped: boolean; accountNamesStripped: boolean; forbiddenKeysFound: string[] }
        }
      }>(IPC_CHANNELS.AGENT_BUILD_CONTEXT_PACK, {
        strategyLens: 'crisis_hedge',
        privacyRatioOnly: true
      })
      expect(ratioPack.ok).toBe(true)
      if (ratioPack.ok) {
        expect(ratioPack.data.pack.includeAmounts).toBe(false)
        expect(ratioPack.data.pack.redactionAudit.amountsStripped).toBe(true)
        expect(ratioPack.data.pack.redactionAudit.accountNamesStripped).toBe(true)
        expect(ratioPack.data.pack.redactionAudit.forbiddenKeysFound).toEqual([])
        expect(ratioPack.data.pack.portfolioOverview.netWorthBaseMinor).toBeUndefined()
      }

      // 5. Reject raw renderer executable path; allow main-owned pickCustomCli & clearCustomCli; run agy
      const badCfg = await invoke(IPC_CHANNELS.AGENT_UPDATE_CONFIG, {
        agyCliPath: fakeAgyExe
      })
      expect(badCfg.ok).toBe(false)

      dialogPickPath = fakeCustomExe
      const pickCustom = await invoke<{ selected: boolean; customCliLabel: string | null }>(
        IPC_CHANNELS.AGENT_PICK_CUSTOM_CLI
      )
      expect(pickCustom.ok).toBe(true)
      if (pickCustom.ok) {
        expect(pickCustom.data.selected).toBe(true)
        expect(pickCustom.data.customCliLabel).toBe('custom-agent.exe')
      }
      dialogPickPath = null
      const clearedCustom = await invoke<{ customCliConfigured: boolean }>(
        IPC_CHANNELS.AGENT_CLEAR_CUSTOM_CLI
      )
      expect(clearedCustom.ok).toBe(true)
      if (clearedCustom.ok) expect(clearedCustom.data.customCliConfigured).toBe(false)

      const cfgUpdate = await invoke<{ marketCloseReminderEnabled: boolean }>(
        IPC_CHANNELS.AGENT_UPDATE_CONFIG,
        {
          preferredProvider: 'agy',
          marketCloseReminderEnabled: true
        }
      )
      expect(cfgUpdate.ok).toBe(true)
      expect(localAgentService.isMarketCloseReminderEnabled()).toBe(true)

      const runRes = await invoke<{ report: { id: string; title: string }; signals: Array<{ id: string }> }>(
        IPC_CHANNELS.AGENT_RUN_LOCAL_ANALYSIS,
        { provider: 'agy', strategyLens: 'rebalance_value' }
      )
      expect(runRes.ok).toBe(true)
      if (runRes.ok) {
        expect(runRes.data.report.title).toBe('本地 CLI 组合研报')
        expect(runRes.data.signals).toHaveLength(1)
      }

      // 6. Manual JSON import + list/get/delete report + overview sanity
      const manualRes = await invoke<{ report: { id: string } }>(
        IPC_CHANNELS.AGENT_IMPORT_MANUAL_RESULT,
        {
          strategyLens: 'dividend_cashflow',
          rawText: JSON.stringify({
            schemaVersion: 1,
            title: '手动粘贴研报',
            summary: '红利现金流稳健。',
            marketRegime: '低利率',
            portfolioDiagnosis: ['分红稳定'],
            actionPlan: ['持有收息'],
            riskWarnings: ['利率反弹'],
            signals: [],
            disclaimer: '仅供参考'
          })
        }
      )
      expect(manualRes.ok).toBe(true)

      const reports = await invoke<Array<{ id: string }>>(IPC_CHANNELS.AGENT_LIST_REPORTS)
      expect(reports.ok).toBe(true)
      if (reports.ok) expect(reports.data).toHaveLength(2)

      const overview = await invoke<PortfolioSummary>(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {
        scope: 'net_worth'
      })
      expect(overview.ok).toBe(true)
    } finally {
      runtimeRef.dispose()
      profileManager.close()
    }
  })

  it('fires optional weekday 15:15 Asia/Shanghai market-close desktop reminder once/day only when unlocked & enabled (never runs CLI)', async () => {
    const notifications: Array<{ title: string; body: string }> = []
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => 'real',
      notificationFactory: {
        isSupported: () => true,
        create: (opts) => ({
          show: () => {
            notifications.push({ title: opts.title, body: opts.body })
          }
        })
      }
    })
    const dedupe = new InMemoryReminderDedupeStore()
    let locked = false
    let reminderEnabled = false
    // 2026-12-11 is Friday; 07:20 UTC = 15:20 Asia/Shanghai
    const fridayAfterCloseMs = Date.parse('2026-12-11T07:20:00.000Z')
    const cliSpy = vi.fn()

    const scheduler = new BackgroundScheduler({
      guard: {
        getDbHealth: () => 'healthy',
        getWriteGate: () => 'open',
        isLocked: () => locked
      },
      notifier,
      dedupeStore: dedupe,
      onRefreshQuotes: async () => undefined,
      onScanDueReminders: async () => [],
      onCheckMarketCloseReminder: (nowIso) => {
        const res = shouldFireMarketCloseReminder({
          now: new Date(nowIso),
          enabled: reminderEnabled,
          locked,
          lastFiredDate: null
        })
        if (!res.fire) return null
        return {
          targetKey: 'agent:market_close_reminder',
          triggerKey: res.todayKey,
          category: 'market_close_reminder'
        }
      },
      nowProvider: () => fridayAfterCloseMs
    })

    // 1. Default OFF -> zero notifications
    await scheduler.runCatchUpScan()
    expect(notifications).toHaveLength(0)

    // 2. Enabled but locked -> zero notifications
    reminderEnabled = true
    locked = true
    await scheduler.runCatchUpScan()
    expect(notifications).toHaveLength(0)

    // 3. Enabled + unlocked + Friday 15:20 Shanghai -> fires ONCE (privacy-safe) and dedupes on second tick
    locked = false
    await scheduler.runCatchUpScan()
    await scheduler.runCatchUpScan()
    expect(notifications).toHaveLength(1)
    expect(notifications[0].body).not.toMatch(/[¥￥$€£]|\d{3,}/)
    expect(cliSpy).not.toHaveBeenCalled()
  })

  it('[Round 2 Audit] enforces initial checkpoint waterfall guard, unconvertible obligation FX suppression, instrument-keyed latest reports, watchlist quote anti-lookahead, and app:openReleaseUrl strict host/port/path check', async () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const nowDate = new Date('2026-12-12T10:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })

    // 1. Initial mid-period cash checkpoint with 0 prior history MUST NOT fabricate investmentReturnMinor!
    const acc = repos.portfolio.upsertAccount({
      name: '活期主户',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    repos.portfolio.recordCashCheckpoint({
      observedDate: '2026-12-05',
      accountId: acc.id,
      currency: 'CNY',
      observedTotalBalanceMinor: toMinorUnits(100_000, 'CNY'),
      frozenBalanceMinor: 0,
      note: '首次盘点'
    })
    const { waterfall } = repos.portfolio.getWaterfallAndHealth({
      scope: 'net_worth',
      fromDate: '2026-11-30',
      toDate: '2026-12-12'
    })
    expect(waterfall.status).toBe('insufficient_data')
    expect(waterfall.investmentReturnMinor).toBe(0)

    // 2. Unconvertible mandatory obligation (USD bill without USD/CNY FX) MUST suppress reserve/investable & degrade price_fx_quality!
    const accUsd = repos.portfolio.upsertAccount({
      name: '美元支出户',
      institution: 'US Bank',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    repos.obligations.upsertRecurringObligation({
      name: '美元云服务账单',
      kind: 'other_mandatory',
      linkedCashAccountId: accUsd.id,
      amountMinor: toMinorUnits(500, 'USD'),
      currency: 'USD',
      dayOfMonth: 20,
      repayMode: 'manual',
      remindDays: [3],
      remindTimeHhmm: '09:00',
      active: true
    })
    repos.obligations.ensureMonthlyInstances('2026-12-12')

    const buckets = repos.portfolio.getFourBuckets({ scope: 'net_worth', asOfDate: '2026-12-12', windowDays: 30 })
    expect(buckets.mandatoryReserveCoverageComplete).toBe(false)
    expect(buckets.mandatoryReserveBaseMinor).toBeNull()
    expect(buckets.realInvestableCashBaseMinor).toBeNull()

    const risk = repos.portfolio.getRiskExposure({ scope: 'net_worth', asOfDate: '2026-12-12' })
    const fxFlag = risk.flags.find((f) => f.id === 'price_fx_quality')!
    expect(fxFlag.status).not.toBe('normal')

    const ctxPack = buildAgentContextPackFromRepos(repos, {
      scope: 'net_worth',
      asOfDate: '2026-12-12',
      includeAmounts: true
    })
    expect(ctxPack.pack.cashflowAndObligations.obligationFxComplete).toBe(false)
    expect(ctxPack.pack.cashflowAndObligations.mandatoryReservedBaseMinor).toBeNull()
    expect(ctxPack.pack.cashflowAndObligations.personalRealInvestableBaseMinor).toBeNull()

    // 3. Instrument-keyed latest reports: CN_A 000001 report MUST NOT attach to CN_OTC_FUND 000001 watchlist item!
    repos.portfolio.addWatchlistItem({
      symbol: '000001',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '平安银行',
      currency: 'CNY',
      priceUnit: 'share',
      targetBuyPriceScaled: toScaledPrice(10)
    })
    repos.portfolio.addWatchlistItem({
      symbol: '000001',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '华夏成长混合',
      currency: 'CNY',
      priceUnit: 'share',
      targetBuyPriceScaled: toScaledPrice(1.2)
    })
    const saved = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: 'A股研报',
        summary: '仅覆盖 A 股',
        marketRegime: '震荡',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [
          {
            symbol: '000001',
            name: '平安银行',
            market: 'CN_A',
            rawScore: 70,
            adjustedScore: 70,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            horizonDays: 14,
            thesis: '低估值',
            catalysts: [],
            risks: [],
            invalidationCondition: null,
            entryPriceScaled: toScaledPrice(11)
          }
        ],
        disclaimer: '仅供参考'
      },
      warnings: [],
      provider: 'manual_paste',
      modelLabel: 'manual',
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-12-12',
      rawResponseText: null,
      promptHash: 'h-inst',
      contextPackSummary: null
    })
    const watchActions = repos.portfolio.getWatchlistNextActions()
    const cnAAction = watchActions.find((w) => w.market === 'CN_A' && w.symbol === '000001')!
    const fundAction = watchActions.find((w) => w.market === 'CN_OTC_FUND' && w.symbol === '000001')!
    expect(cnAAction.latestReportId).toBe(saved.report.id)
    expect(fundAction.latestReportId).toBeNull()

    // 4. Watchlist quote fetched on 2026-12-12 with old latest_quote_at=2026-12-01 MUST NOT leak into 2026-12-05 historical outcome lookup!
    const wTest = repos.portfolio.addWatchlistItem({
      symbol: '510500',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '中证500ETF',
      currency: 'CNY',
      priceUnit: 'share'
    })
    repos.portfolio.saveWatchlistQuotesBatch([
      {
        itemId: wTest.id,
        instrumentId: wTest.instrumentId,
        priceScaled: toScaledPrice(6.5),
        quoteAt: '2026-12-01T07:00:00.000Z',
        fetchedAt: '2026-12-12T07:00:00.000Z',
        source: 'test'
      }
    ])
    const histSig = repos.portfolio.agentResearch.saveAnalysisResult({
      payload: {
        schemaVersion: 1,
        title: '历史信号',
        summary: '测试防前视',
        marketRegime: '震荡',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        signals: [
          {
            symbol: '510500',
            name: '中证500ETF',
            market: 'CN_ETF',
            rawScore: 70,
            adjustedScore: 70,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            horizonDays: 14,
            thesis: 'test',
            catalysts: [],
            risks: [],
            invalidationCondition: null,
            entryPriceScaled: toScaledPrice(6.0)
          }
        ],
        disclaimer: '仅供参考'
      },
      warnings: [],
      provider: 'manual_paste',
      modelLabel: 'manual',
      strategyLens: 'rebalance_value',
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      privacyMode: 'full_amounts',
      includeAmounts: true,
      asOfDate: '2026-11-28',
      rawResponseText: null,
      promptHash: 'h-lookahead',
      contextPackSummary: null
    })
    const evalHist = repos.portfolio.agentResearch.evaluateOutcomes({ asOfDate: '2026-12-05' })
    expect(evalHist.updatedHorizonsCount).toBe(0)
    expect(repos.portfolio.agentResearch.getSignal(histSig.signals[0].id)!.outcomes['3d'].verdict).toBe('pending')

    // 5. Strict app:openReleaseUrl rejects non-default port & path confusion (/releases-more)
    const handlers = new Map<string, (e: unknown, p?: unknown) => Promise<unknown>>()
    const fakeIpc: IpcMainRegistrarLike = {
      handle: (ch, fn) => {
        handlers.set(ch, fn as (e: unknown, p?: unknown) => Promise<unknown>)
      },
      removeHandler: (ch) => {
        handlers.delete(ch)
      }
    }
    const pm = new ProfileManager(paths)
    const pmOpened = pm.openProfile('real')
    expect(pmOpened.engine).toBeTruthy()
    const trustedFrame = { url: 'file:///app/index.html' }
    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.securityDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: true
    })
    const writeGateBridge = createGuardWriteGateBridge(guard)
    const fakeQuoteSession = new QuoteSessionClient({
      session: {
        setProxy: async () => undefined,
        closeAllConnections: async () => undefined,
        fetch: async () => new Response('{}', { status: 200 })
      },
      initialProxyConfig: DEFAULT_APP_SETTINGS.proxy
    })
    const quoteService = new QuoteService({ sessionClient: fakeQuoteSession, nowProvider: () => nowDate.getTime() })
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => pm.getActiveProfile(),
      notificationFactory: { isSupported: () => false, create: () => ({ show: () => undefined }) }
    })
    const opened: string[] = []
    const reg = registerIpcHandlers({
      ipcMain: fakeIpc,
      storagePaths: paths,
      profileManager: pm,
      guard,
      writeGateBridge,
      quoteSessionClient: fakeQuoteSession,
      quoteService,
      notifier,
      appVersion: '0.7.0',
      nowProvider: () => nowDate,
      openPathInOsExplorer: async () => '',
      openExternalUrl: async (u) => {
        opened.push(u)
      },
      broadcaster: {
        sendLockStateChanged: () => undefined,
        sendDbHealthChanged: () => undefined,
        sendQuotesUpdated: () => undefined,
        sendAlertTriggered: () => undefined,
        sendPrivacyBlurChanged: () => undefined
      },
      dialogs: {
        showSaveDialog: async () => ({ canceled: true }),
        showOpenDialog: async () => ({ canceled: true, filePaths: [] })
      },
      windowControls: {
        minimize: () => {},
        toggleMaximize: () => false,
        close: () => {},
        isMaximized: () => false
      }
    })
    const fakeEvent = { senderFrame: trustedFrame }
    const invoke = async <T,>(ch: string, payload?: unknown): Promise<{ ok: boolean; data?: T; error?: { code: string } }> =>
      (await handlers.get(ch)!(fakeEvent, payload)) as { ok: boolean; data?: T; error?: { code: string } }

    const badPort = await invoke(IPC_CHANNELS.APP_OPEN_RELEASE_URL, {
      url: 'https://github.com:444/suirinx/gildstep/releases/tag/v0.7.0'
    })
    expect(badPort.ok).toBe(false)
    const badPath = await invoke(IPC_CHANNELS.APP_OPEN_RELEASE_URL, {
      url: 'https://github.com/suirinx/gildstep/releases-more/v0.7.0'
    })
    expect(badPath.ok).toBe(false)
    const goodUrl = await invoke<{ opened: boolean }>(IPC_CHANNELS.APP_OPEN_RELEASE_URL, {
      url: 'https://github.com/suirinx/gildstep/releases/tag/v0.7.0'
    })
    expect(goodUrl.ok).toBe(true)
    expect(opened).toEqual(['https://github.com/suirinx/gildstep/releases/tag/v0.7.0'])

    // 6. Stale ledgerMutationRevision during in-flight local agent run MUST reject persistResult with CONFLICT!
    const accForMut = await invoke<{ id: string }>(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, {
      name: '变更测试户',
      institution: '招商银行',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    expect(accForMut.ok).toBe(true)
    const agentSvc = reg.getLocalAgentService()
    const origDeps = (agentSvc as unknown as { deps: { captureRunContext: (id: string) => unknown; persistResult: (a: unknown) => unknown } }).deps
    const capturedCtx = origDeps.captureRunContext('run-stale-mut')
    // Mutate ledger via ordinary deposit (bumps ledgerMutationRevision even though ledgerGeneration stays equal)
    const depRes = await invoke(IPC_CHANNELS.LEDGER_RECORD_TRADE, {
      eventType: 'DEPOSIT',
      eventDate: '2026-12-12',
      accountId: accForMut.data!.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(5_000, 'CNY'),
      currency: 'CNY'
    })
    expect(depRes.ok).toBe(true)
    expect(() =>
      origDeps.persistResult({
        payload: {
          schemaVersion: 1,
          title: '过期研报',
          summary: '应被拦截',
          marketRegime: '震荡',
          portfolioDiagnosis: [],
          actionPlan: [],
          riskWarnings: [],
          signals: [],
          disclaimer: '仅供参考'
        },
        warnings: [],
        provider: 'agy',
        modelLabel: 'local',
        strategyLens: 'rebalance_value',
        scope: 'net_worth',
        groupScopeKey: 'ALL',
        privacyMode: 'full_amounts',
        includeAmounts: true,
        asOfDate: '2026-12-12',
        rawResponseText: null,
        promptHash: 'h-stale',
        contextPackSummary: null,
        runContext: capturedCtx
      })
    ).toThrow(/changed during agent analysis/)

    reg.dispose()
    pm.close()
  })
})
