import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_GROUP_SCOPE_KEY,
  type AssetRecord,
  type ComputedPosition,
  type PortfolioSnapshotRecord,
  type PortfolioSummary
} from '../src/shared/types/domain'
import { IPC_CHANNELS, type IpcResult } from '../src/shared/types/ipc'
import { pickAndParseOcrImageSchema } from '../src/shared/schemas/ipc'
import { computeReturnCalendar } from '../src/shared/engine/wealthPlanner'
import { computePortfolioXray } from '../src/shared/engine/portfolioXray'
import { toScaledPrice, toScaledQty } from '../src/shared/engine/money'
import { DbEngineError, SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import {
  ensureStorageDirectories,
  ProfileManager,
  resolveStoragePaths,
  type FolioStoragePaths
} from '../src/main/db/profiles'
import { createRepositories } from '../src/main/db/repositories'
import { seedIsolatedDemoDatabase } from '../src/main/services/demoSeed'
import { DeviceLockStore, resolveLockConfigPath } from '../src/main/security/lockStore'
import { SecurityGuard, type IpcEventLike } from '../src/main/security/guard'
import {
  createGuardWriteGateBridge,
  createWindowEventBroadcaster,
  registerIpcHandlers
} from '../src/main/ipc/registerIpc'
import type { QuoteService } from '../src/main/services/quotes/quoteService'
import type { QuoteSessionClient } from '../src/main/services/quotes/sessionClient'
import type { OcrService } from '../src/main/services/ocr/ocrService'
import type { PrivacyNotifier } from '../src/main/services/notifier'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempStorage(prefix = 'gildstep-v194-delight-'): FolioStoragePaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(root)
  const paths = resolveStoragePaths(root)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(engine: SqliteEngine): SqliteEngine {
  openEngines.push(engine)
  return engine
}

afterEach(() => {
  while (openEngines.length > 0) {
    const eng = openEngines.pop()
    try {
      eng?.close()
    } catch {
      // ignore already closed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore transient Windows cleanup lag
    }
  }
})

function setupLedgerFixture() {
  const paths = makeTempStorage()
  const engine = trackEngine(new SqliteEngine(paths.realDbPath))
  initializeFreshDatabase(engine, { profile: 'real' })
  const repos = createRepositories(engine, {
    nowProvider: () => new Date('2026-12-15T10:00:00Z')
  })
  const defaultGroup = repos.portfolio.listGroups()[0]
  const account = repos.portfolio.upsertAccount({
    name: 'US Broker',
    institution: 'IBKR',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: defaultGroup.id
  })
  const asset = repos.portfolio.upsertAsset({
    symbol: 'AAPL',
    market: 'US',
    assetClass: 'equity_us',
    name: 'Apple Inc.',
    currency: 'USD',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    includeInInvestment: true,
    accountId: account.id,
    groupId: defaultGroup.id
  })
  repos.portfolio.saveFxBatch([
    {
      pair: 'USD/CNY',
      rateMicros: 7_200_000,
      quoteAt: '2026-12-15T00:00:00Z',
      fetchedAt: '2026-12-15T00:00:00Z',
      source: 'test',
      manualOverrideMicros: null
    }
  ])
  return { engine, repos, account, asset, defaultGroup }
}

describe('Gildstep v1.9.4 — Atomic Inline Edit Ledger Activity (REVERSAL + NEW)', () => {
  it('atomically reverses and replaces a BUY event preserving immutable audit trail, tags, FX rate & recalculated cash outlay', () => {
    const { engine, repos, account, asset } = setupLedgerFixture()

    // Seed USD cash deposit first
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: account.id,
      linkCashAccount: true,
      grossAmountMinor: 50_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000,
      note: 'Initial funding'
    })

    // Buy 100 AAPL @ $200 + $5 fee = $20,005 outlay
    const originalBuy = repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-05',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('200'),
      grossAmountMinor: 20_000_00,
      feeMinor: 5_00,
      taxMinor: 0,
      currency: 'USD',
      txFxRateMicros: 7_250_000,
      note: 'Original buy'
    })

    repos.wealthPlanner.batchTagActivities({
      eventIds: [originalBuy.event.id],
      tags: ['core-tech', 'long-term'],
      mode: 'add'
    })

    // Edit BUY: change quantity 100 -> 120, price $200 -> $210, fee $5 -> $8, date -> 2026-12-06, note -> 'Corrected fill'
    const editRes = repos.wealthPlanner.editLedgerActivity({
      eventId: originalBuy.event.id,
      eventDate: '2026-12-06',
      quantityScaled: toScaledQty('120'),
      unitPriceScaled: toScaledPrice('210'),
      feeMinor: 8_00,
      note: 'Corrected fill',
      reason: 'Fix fill quantity and price'
    })

    expect(editRes.originalEventId).toBe(originalBuy.event.id)
    expect(editRes.reversedEventId).not.toBe(originalBuy.event.id)
    expect(editRes.newEventId).not.toBe(originalBuy.event.id)
    expect(editRes.newEventId).not.toBe(editRes.reversedEventId)

    // Verify immutable double-entry trail: original + REVERSAL + new BUY all exist
    const revEv = repos.portfolio.getEventWithEntries(editRes.reversedEventId)
    expect(revEv?.event.eventType).toBe('REVERSAL')
    expect(revEv?.event.reversesEventId).toBe(originalBuy.event.id)
    expect(revEv?.event.note).toBe('Fix fill quantity and price')

    const newEv = repos.portfolio.getEventWithEntries(editRes.newEventId)
    expect(newEv?.event.eventType).toBe('BUY')
    expect(newEv?.event.eventDate).toBe('2026-12-06')
    expect(newEv?.event.note).toBe('Corrected fill')
    expect(newEv?.event.source).toBe('manual')
    expect(newEv?.positionEntries[0].quantityDeltaScaled).toBe(toScaledQty('120'))
    expect(newEv?.positionEntries[0].unitPriceScaled).toBe(toScaledPrice('210'))
    expect(newEv?.positionEntries[0].grossAmountMinor).toBe(25_200_00)
    expect(newEv?.positionEntries[0].feeMinor).toBe(8_00)
    expect(newEv?.positionEntries[0].txFxRateMicros).toBe(7_250_000)
    expect(newEv?.cashEntries[0].amountDeltaMinor).toBe(-25_208_00)

    // Tags preserved onto replacement event; original marked reversed
    const activities = repos.wealthPlanner.listLedgerActivities({ includeReversed: true })
    const origActivity = activities.items.find((i) => i.eventId === originalBuy.event.id)
    const newActivity = activities.items.find((i) => i.eventId === editRes.newEventId)
    expect(origActivity?.isReversed).toBe(true)
    expect(origActivity?.canReverse).toBe(false)
    expect(newActivity?.isReversed).toBe(false)
    expect(newActivity?.tags).toEqual(['core-tech', 'long-term'])

    // Net position & cash balance reflect ONLY the replacement BUY ($50,000 - $25,208 = $24,792)
    const pos = repos.portfolio.listPositions()[0]
    expect(pos.quantityScaled).toBe(toScaledQty('120'))
    const cash = repos.portfolio.listCashBalances().find((c) => c.accountId === account.id && c.currency === 'USD')
    expect(cash?.totalMinor).toBe(24_792_00)

    // Integrity check passes
    expect(engine.pragmaIntegrityCheck().ok).toBe(true)
    expect(engine.pragmaForeignKeyCheck().ok).toBe(true)
  })

  it('atomically edits a DEPOSIT event and updates cash balance cleanly while preserving tags', () => {
    const { repos, account } = setupLedgerFixture()

    const dep = repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: account.id,
      linkCashAccount: true,
      grossAmountMinor: 10_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000,
      note: 'Wire 1'
    })
    repos.wealthPlanner.batchTagActivities({
      eventIds: [dep.event.id],
      tags: ['funding'],
      mode: 'add'
    })

    const res = repos.wealthPlanner.editLedgerActivity({
      eventId: dep.event.id,
      eventDate: '2026-12-02',
      amountMinor: 15_000_00,
      note: 'Wire 1 adjusted'
    })

    const cash = repos.portfolio.listCashBalances().find((c) => c.accountId === account.id && c.currency === 'USD')
    expect(cash?.totalMinor).toBe(15_000_00)

    const newAct = repos.wealthPlanner
      .listLedgerActivities({ includeReversed: false })
      .items.find((i) => i.eventId === res.newEventId)
    expect(newAct?.eventType).toBe('DEPOSIT')
    expect(newAct?.eventDate).toBe('2026-12-02')
    expect(newAct?.grossAmountMinor).toBe(15_000_00)
    expect(newAct?.tags).toEqual(['funding'])
    expect(newAct?.note).toBe('Wire 1 adjusted')
  })

  it('allows valid BUY shrink before a later SELL, and rolls back 100% atomically on oversell edit', () => {
    const { engine, repos, account, asset } = setupLedgerFixture()

    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: account.id,
      linkCashAccount: true,
      grossAmountMinor: 50_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    const buy = repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('100'),
      grossAmountMinor: 10_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    const sell = repos.portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-12-04',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('50'),
      unitPriceScaled: toScaledPrice('120'),
      grossAmountMinor: 6_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    const eventsBeforeFail = engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')!.cnt

    // 1. Invalid BUY shrink (100 -> 30 while later SELL 50 exists) -> MUST throw OVERSELL_ERROR and roll back!
    let buyErr: unknown = null
    try {
      repos.wealthPlanner.editLedgerActivity({
        eventId: buy.event.id,
        quantityScaled: toScaledQty('30')
      })
    } catch (e) {
      buyErr = e
    }
    expect(buyErr).toBeInstanceOf(DbEngineError)
    expect((buyErr as DbEngineError).code).toBe('OVERSELL_ERROR')

    // Verify ZERO DB mutation occurred (original BUY untouched, no orphan REVERSAL or NEW row)
    expect(engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')!.cnt).toBe(eventsBeforeFail)
    expect(repos.portfolio.listPositions()[0].quantityScaled).toBe(toScaledQty('50'))

    // 2. Invalid SELL expansion (50 -> 120 while BUY is 100) -> MUST throw OVERSELL_ERROR and roll back!
    let sellErr: unknown = null
    try {
      repos.wealthPlanner.editLedgerActivity({
        eventId: sell.event.id,
        quantityScaled: toScaledQty('120')
      })
    } catch (e) {
      sellErr = e
    }
    expect(sellErr).toBeInstanceOf(DbEngineError)
    expect((sellErr as DbEngineError).code).toBe('OVERSELL_ERROR')
    expect(engine.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ledger_events')!.cnt).toBe(eventsBeforeFail)
    expect(repos.portfolio.listPositions()[0].quantityScaled).toBe(toScaledQty('50'))

    // 3. Valid BUY shrink (100 -> 80 while later SELL is 50) -> MUST succeed atomically leaving 30 shares!
    const validRes = repos.wealthPlanner.editLedgerActivity({
      eventId: buy.event.id,
      quantityScaled: toScaledQty('80')
    })
    expect(validRes.originalEventId).toBe(buy.event.id)
    expect(repos.portfolio.listPositions()[0].quantityScaled).toBe(toScaledQty('30'))
  })

  it('rejects editing already-reversed events, REVERSAL events, and SPLIT events with VALIDATION_ERROR', () => {
    const { repos, account, asset } = setupLedgerFixture()

    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: account.id,
      linkCashAccount: true,
      grossAmountMinor: 50_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    const buy = repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty('10'),
      unitPriceScaled: toScaledPrice('100'),
      grossAmountMinor: 1_000_00,
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    const split = repos.portfolio.applyStockSplit({
      assetId: asset.id,
      eventDate: '2026-12-03',
      ratioNumerator: 2,
      ratioDenominator: 1
    })

    // Reject SPLIT
    let splitErr: unknown = null
    try {
      repos.wealthPlanner.editLedgerActivity({ eventId: split.eventId, note: 'nope' })
    } catch (e) {
      splitErr = e
    }
    expect(splitErr).toBeInstanceOf(DbEngineError)
    expect((splitErr as DbEngineError).code).toBe('VALIDATION_ERROR')

    // Reverse split, then reverse buy
    const revSplit = repos.portfolio.reverseEvent(split.eventId, 'undo split')
    const revBuy = repos.portfolio.reverseEvent(buy.event.id, 'undo buy')

    // Reject already-reversed original event
    let alreadyRevErr: unknown = null
    try {
      repos.wealthPlanner.editLedgerActivity({ eventId: buy.event.id, note: 'retry' })
    } catch (e) {
      alreadyRevErr = e
    }
    expect(alreadyRevErr).toBeInstanceOf(DbEngineError)
    expect((alreadyRevErr as DbEngineError).code).toBe('VALIDATION_ERROR')

    // Reject REVERSAL event itself
    let reversalErr: unknown = null
    try {
      repos.wealthPlanner.editLedgerActivity({ eventId: revBuy.event.id, note: 'edit rev' })
    } catch (e) {
      reversalErr = e
    }
    expect(reversalErr).toBeInstanceOf(DbEngineError)
    expect((reversalErr as DbEngineError).code).toBe('VALIDATION_ERROR')
    expect(revSplit.event.eventType).toBe('REVERSAL')
  })
})

describe('Gildstep v1.9.4 — Monthly & Yearly Return Calendar Engine & Repository', () => {
  function makeSnap(
    date: string,
    netWorthMinor: number,
    bodExternalCashflowMinor = 0,
    auditJson: string | null = null
  ): PortfolioSnapshotRecord {
    return {
      id: `snap-${date}`,
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      snapshotDate: date,
      baseCurrency: 'CNY',
      version: 1,
      valuationAsOf: `${date}T16:00:00Z`,
      totalAssetsMinor: netWorthMinor,
      totalLiabilitiesMinor: 0,
      netWorthMinor,
      bodExternalCashflowMinor,
      navUnitMicros: null,
      recalcDirty: false,
      valuationAuditJson: auditJson
    }
  }

  it('computes exact daily PnL net of external deposit cashflows, monthly/yearly rollups, win rate, best/worst day, and hasData: false on gap days', () => {
    const snapshots: PortfolioSnapshotRecord[] = [
      // Nov 30 anchor -> enables Dec 1 daily PnL across month boundary!
      makeSnap('2026-11-30', 100_000_00, 0),
      // Dec 1 (Tue): +2,000 (+2.00%)
      makeSnap('2026-12-01', 102_000_00, 0),
      // Dec 2 (Wed): +10,000 external DEPOSIT, market flat -> PnL MUST be 0 (NOT +10,000!)
      makeSnap('2026-12-02', 112_000_00, 10_000_00),
      // Dec 3 (Thu): +20,000 external DEPOSIT AND +2,640 investment gain -> 112k + 20k = 132k base, +2.00%
      makeSnap('2026-12-03', 134_640_00, 20_000_00),
      // Dec 4 (Fri): -1,346.40 (-1.00%)
      makeSnap('2026-12-04', 133_293_60, 0),
      // Dec 5 (Sat) & Dec 6 (Sun): GAP DAYS (no snapshots!)
      // Dec 7 (Mon): +666.47 (~+0.50%)
      makeSnap('2026-12-07', 133_960_07, 0),
      // Dec 8 (Tue): broken valuation (missingPrice) -> MUST have hasData: false!
      makeSnap('2026-12-08', 133_960_07, 0, JSON.stringify({ missingPrice: true }))
    ]

    const cal = computeReturnCalendar({
      snapshots,
      currency: 'CNY',
      scope: 'net_worth',
      year: 2026,
      month: 12
    })

    expect(cal.year).toBe(2026)
    expect(cal.month).toBe(12)
    expect(cal.currency).toBe('CNY')
    expect(cal.scope).toBe('net_worth')
    expect(cal.availableYears).toEqual([2026])
    expect(cal.days).toHaveLength(31)
    expect(cal.months).toHaveLength(12)

    const byDate = new Map(cal.days.map((d) => [d.date, d]))

    // Dec 1 (Tue = weekday 2): computed against Nov 30
    expect(byDate.get('2026-12-01')).toMatchObject({
      day: 1,
      weekday: 2,
      hasData: true,
      pnlBaseMinor: 2_000_00,
      returnPct: 2,
      netWorthBaseMinor: 102_000_00,
      cashFlowBaseMinor: 0
    })

    // Dec 2: +10,000 deposit MUST be subtracted -> PnL = 0, returnPct = 0 (flat day!)
    expect(byDate.get('2026-12-02')).toMatchObject({
      hasData: true,
      pnlBaseMinor: 0,
      returnPct: 0,
      cashFlowBaseMinor: 10_000_00
    })

    // Dec 3: +20,000 deposit + 2,640 gain -> PnL = 2,640, returnPct = 2.00%
    expect(byDate.get('2026-12-03')).toMatchObject({
      hasData: true,
      pnlBaseMinor: 2_640_00,
      returnPct: 2,
      cashFlowBaseMinor: 20_000_00
    })

    // Dec 4: -1,346.40 (-1.00%)
    expect(byDate.get('2026-12-04')).toMatchObject({
      hasData: true,
      pnlBaseMinor: -1_346_40,
      returnPct: -1
    })

    // Gap days (Dec 5, Dec 6, Dec 9..31): hasData = false, pnlBaseMinor = null
    expect(byDate.get('2026-12-05')).toMatchObject({
      day: 5,
      weekday: 6,
      hasData: false,
      pnlBaseMinor: null,
      returnPct: null,
      netWorthBaseMinor: null,
      cashFlowBaseMinor: 0
    })
    expect(byDate.get('2026-12-06')).toMatchObject({
      day: 6,
      weekday: 7,
      hasData: false,
      pnlBaseMinor: null,
      returnPct: null,
      netWorthBaseMinor: null
    })

    // Dec 7: +666.47
    expect(byDate.get('2026-12-07')).toMatchObject({
      hasData: true,
      pnlBaseMinor: 666_47,
      returnPct: 0.5
    })

    // Dec 8 (missingPrice break): strictly truthful -> hasData = false, pnlBaseMinor = null
    expect(byDate.get('2026-12-08')).toMatchObject({
      hasData: false,
      pnlBaseMinor: null,
      returnPct: null
    })

    // Month summary: 3 positive (Dec 1, 3, 7), 1 negative (Dec 4), 1 flat (Dec 2) -> winRate = 3 / 4 = 75%
    expect(cal.monthSummary.positiveDays).toBe(3)
    expect(cal.monthSummary.negativeDays).toBe(1)
    expect(cal.monthSummary.flatDays).toBe(1)
    expect(cal.monthSummary.winRatePct).toBe(75)
    expect(cal.monthSummary.totalPnlBaseMinor).toBe(2_000_00 + 0 + 2_640_00 - 1_346_40 + 666_47)
    expect(cal.monthSummary.bestDay).toEqual({
      date: '2026-12-03',
      pnlBaseMinor: 2_640_00,
      returnPct: 2
    })
    expect(cal.monthSummary.worstDay).toEqual({
      date: '2026-12-04',
      pnlBaseMinor: -1_346_40,
      returnPct: -1
    })
    // Compounded TWR: (1.02 * 1.00 * 1.02 * 0.99 * 1.005) - 1 = 0.03514598 -> 3.51%
    expect(cal.monthSummary.returnPct).toBe(3.51)

    // Yearly rollup: Nov has no computed days (Nov 30 is first snapshot), Dec has exact summary
    expect(cal.months[10]).toMatchObject({
      month: 11,
      monthKey: '2026-11',
      hasData: false,
      pnlBaseMinor: null,
      returnPct: null
    })
    expect(cal.months[11]).toMatchObject({
      month: 12,
      monthKey: '2026-12',
      hasData: true,
      pnlBaseMinor: cal.monthSummary.totalPnlBaseMinor,
      returnPct: 3.51,
      positiveDays: 3,
      negativeDays: 1,
      flatDays: 1
    })
    expect(cal.yearSummary).toEqual({
      totalPnlBaseMinor: cal.monthSummary.totalPnlBaseMinor,
      returnPct: 3.51,
      positiveDays: 3,
      negativeDays: 1,
      winRatePct: 75
    })
  })

  it('defaults to latest snapshot year/month on seeded Demo DB and strictly respects scope', () => {
    const paths = makeTempStorage()
    seedIsolatedDemoDatabase(paths.demoDbPath, { anchorDate: '2026-12-11', locale: 'zh-CN' })
    const engine = trackEngine(new SqliteEngine(paths.demoDbPath))
    const repos = createRepositories(engine, {
      nowProvider: () => new Date('2026-12-11T10:00:00Z')
    })

    const cal = repos.wealthPlanner.getReturnCalendar({ scope: 'investment' })
    expect(cal.year).toBe(2026)
    expect(cal.month).toBe(12)
    expect(cal.scope).toBe('investment')
    expect(cal.currency).toBe('CNY')
    expect(cal.availableYears).toContain(2026)
    // Demo seeds 30 days ending 2026-12-11 -> Dec 1..11 have data (11 days), Dec 12..31 have hasData: false
    const decDataDays = cal.days.filter((d) => d.hasData)
    expect(decDataDays).toHaveLength(11)
    expect(cal.days.find((d) => d.date === '2026-12-12')?.hasData).toBe(false)
    expect(cal.monthSummary.bestDay).not.toBeNull()
    expect(cal.monthSummary.worstDay).not.toBeNull()
    expect(cal.months[10].hasData).toBe(true) // Nov 13..30
    expect(cal.months[11].hasData).toBe(true) // Dec 1..11
  })
})

describe('Gildstep v1.9.4 — Portfolio X-Ray Self-Occupied Real Estate Exclusion', () => {
  function makeMockAsset(overrides: Partial<AssetRecord>): AssetRecord {
    return {
      id: 'ast-1',
      symbol: 'SYM',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Test Asset',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'manual',
      trackingMode: 'ledger',
      lotSizeScaled: 100_000_000,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'acc-1',
      groupId: 'grp-1',
      instrumentId: null,
      metadataJson: null,
      archived: false,
      ...overrides
    }
  }

  function makeMockPosition(asset: AssetRecord, marketValueBaseMinor: number): ComputedPosition {
    return {
      assetId: asset.id,
      accountId: asset.accountId,
      effectiveGroupId: asset.groupId ?? 'grp-1',
      includeInInvestment: asset.includeInInvestment,
      asset,
      quantityScaled: 100_000_000,
      pendingBuyAmountMinor: 0,
      costBasisMinor: marketValueBaseMinor,
      costBasisBaseMinor: marketValueBaseMinor,
      avgCostUnitPriceScaled: 100_000_000,
      marketPriceScaled: 100_000_000,
      priceSource: 'manual',
      priceUnit: asset.priceUnit,
      quoteAt: '2026-12-15T08:00:00Z',
      navDate: null,
      isManualOverride: true,
      marketValueMinor: marketValueBaseMinor,
      marketValueBaseMinor,
      fxRateToBaseMicros: 1_000_000,
      missingPrice: false,
      missingFx: false,
      pricePnlBaseMinor: 0,
      fxPnlBaseMinor: 0,
      dividendBaseMinor: 0,
      uncapitalizedFeeBaseMinor: 0,
      realizedPnlBaseMinor: 0,
      unrealizedPnlBaseMinor: 0,
      totalNetPnlBaseMinor: 0,
      returnRatio: 0
    }
  }

  function makeMockSummary(totalAssetsBaseMinor: number): PortfolioSummary {
    return {
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOf: '2026-12-15',
      baseCurrency: 'CNY',
      displayCurrency: 'CNY',
      displayFxRateMicros: 1_000_000,
      totalAssetsBaseMinor,
      totalLiabilitiesBaseMinor: 0,
      netWorthBaseMinor: totalAssetsBaseMinor,
      cashTotalBaseMinor: 100_000_00,
      cashFrozenBaseMinor: 0,
      cashAvailableBaseMinor: 100_000_00,
      creditCardDebtBaseMinor: 0,
      otherLiabilitiesBaseMinor: 0,
      dailyChangeBaseMinor: 0,
      dailyChangeRatio: 0,
      attribution: {
        pricePnlBaseMinor: 0,
        fxPnlBaseMinor: 0,
        dividendBaseMinor: 0,
        uncapitalizedFeeBaseMinor: 0,
        totalNetPnlBaseMinor: 0
      },
      xirr: { rate: null, status: 'insufficient_cashflows' },
      twr: { points: [], cumulativeTwr: null, maxDrawdown: null, hasBreaks: false },
      assetClassBreakdown: [],
      currencyExposure: [{ currency: 'CNY', valueBaseMinor: totalAssetsBaseMinor, weightBps: 10_000 }],
      missingFxCurrencies: []
    }
  }

  it('excludes real_estate (HOME-DEMO-01) from single_holding_concentration while still failing concentrated equities (>35%)', () => {
    const home = makeMockAsset({
      id: 'ast-home',
      symbol: 'HOME-DEMO-01',
      market: 'NON_STANDARD',
      assetClass: 'real_estate',
      trackingMode: 'calibration',
      includeInInvestment: false
    })
    const etf = makeMockAsset({
      id: 'ast-etf',
      symbol: '510300.SH',
      market: 'CN_ETF',
      assetClass: 'etf'
    })
    const stock = makeMockAsset({
      id: 'ast-nvda',
      symbol: 'NVDA',
      market: 'US',
      assetClass: 'equity_us'
    })

    const emptyFees = {
      asOfDate: '2026-12-15',
      baseCurrency: 'CNY' as const,
      fromDate: null,
      toDate: '2026-12-15',
      totalFeesBaseMinor: 0,
      totalTaxesBaseMinor: 0,
      totalFrictionBaseMinor: 0,
      grossGainBaseMinor: 0,
      netGainBaseMinor: 0,
      dragPctOfGrossGain: null,
      dragBpsOfPortfolioValue: 0,
      byAccount: [],
      byAsset: []
    }

    // 1. Personal residence is 75% of total assets, diversified ETF is 15% -> MUST NOT trigger concentration alarm!
    const xrayWithHome = computePortfolioXray({
      asOfDate: '2026-12-15',
      scope: 'net_worth',
      summary: makeMockSummary(4_000_000_00),
      positions: [
        makeMockPosition(home, 3_000_000_00),
        makeMockPosition(etf, 600_000_00)
      ],
      assets: [home, etf],
      events: [],
      positionEntries: [],
      feesDrag: emptyFees,
      upcomingObligations30dBaseMinor: 0,
      overdueObligationsCount: 0
    })
    const concWithHome = xrayWithHome.checks.find((c) => c.id === 'single_holding_concentration')!
    expect(concWithHome.status).toBe('pass')
    expect(concWithHome.detailParams.topSymbol).toBe('510300.SH')
    expect(concWithHome.metricValue).toBe(15)
    expect(concWithHome.affectedSymbols).not.toContain('HOME-DEMO-01')

    // 2. Single concentrated equity NVDA is 45% of total assets alongside real estate -> MUST still fail!
    const xrayWithConcentratedEquity = computePortfolioXray({
      asOfDate: '2026-12-15',
      scope: 'net_worth',
      summary: makeMockSummary(1_000_000_00),
      positions: [
        makeMockPosition(home, 450_000_00),
        makeMockPosition(stock, 450_000_00)
      ],
      assets: [home, stock],
      events: [],
      positionEntries: [],
      feesDrag: emptyFees,
      upcomingObligations30dBaseMinor: 0,
      overdueObligationsCount: 0
    })
    const concEquity = xrayWithConcentratedEquity.checks.find(
      (c) => c.id === 'single_holding_concentration'
    )!
    expect(concEquity.status).toBe('fail')
    expect(concEquity.detailParams.topSymbol).toBe('NVDA')
    expect(concEquity.metricValue).toBe(45)
    expect(concEquity.affectedSymbols).toEqual(['NVDA'])
  })
})

describe('Gildstep v1.9.4 — OCR imageDataUrl IPC Validation & Temp Cleanup', () => {
  it('accepts valid base64 imageDataUrl in OCR_PICK_AND_PARSE_IMAGE, writes & unconditionally cleans up temp file', async () => {
    // Schema validation checks
    const validPng1x1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    expect(pickAndParseOcrImageSchema.safeParse({ imageDataUrl: validPng1x1 }).success).toBe(true)
    expect(
      pickAndParseOcrImageSchema.safeParse({ imageDataUrl: 'data:text/plain;base64,SGVsbG8=' })
        .success
    ).toBe(false)
    expect(
      pickAndParseOcrImageSchema.safeParse({ imageDataUrl: 'https://evil.example.com/a.png' })
        .success
    ).toBe(false)

    // Wire real registerIpcHandlers with mock OcrService to verify temp file lifecycle
    const paths = makeTempStorage('gildstep-v194-ocr-')
    const trustedFrame = {
      url: 'http://localhost:5173/index.html',
      processId: 1,
      routingId: 1
    }
    const trustedEvent: IpcEventLike = { senderFrame: trustedFrame }
    const lockStore = new DeviceLockStore(resolveLockConfigPath(paths.userDataDir))
    const guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
    const writeGateBridge = createGuardWriteGateBridge(guard)
    const profileManager = new ProfileManager(paths, writeGateBridge)
    const openRes = profileManager.openProfile('real', { demoAnchorDate: '2026-12-15' })
    guard.setDbHealth(openRes.health.state)

    const observedPaths: string[] = []
    let existedDuringCall = false
    const mockOcrService = {
      getSettings: vi.fn(() => ({
        engineMode: 'local_tesseract' as const,
        tesseractPath: null,
        tesseractLang: 'chi_sim+eng',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        ollamaModel: 'llava',
        byokEnabled: false,
        byokEndpointUrl: '',
        byokModel: '',
        hasByokApiKey: false,
        byokApiKeyMasked: null
      })),
      updateSettings: vi.fn(),
      parseImageFile: vi.fn(async (opts: { filePath: string }) => {
        observedPaths.push(opts.filePath)
        existedDuringCall = fs.existsSync(opts.filePath)
        return {
          engineMode: 'local_tesseract' as const,
          filePath: opts.filePath,
          rawText: 'AAPL 10 200',
          rows: [],
          warnings: [],
          externalUploadUsed: false,
          parsedAt: '2026-12-15T10:00:00Z'
        }
      })
    } as unknown as OcrService

    const handlers = new Map<string, (ev: IpcEventLike, ...args: unknown[]) => Promise<unknown>>()
    const runtime = registerIpcHandlers({
      ipcMain: {
        handle: (channel: string, listener: (ev: IpcEventLike, ...args: unknown[]) => Promise<unknown>) => {
          handlers.set(channel, listener)
        },
        removeHandler: (channel: string) => {
          handlers.delete(channel)
        }
      },
      appVersion: '1.9.4',
      storagePaths: paths,
      profileManager,
      writeGateBridge,
      guard,
      quoteService: {} as QuoteService,
      quoteSessionClient: {
        setProxyConfig: vi.fn(async () => undefined)
      } as unknown as QuoteSessionClient,
      ocrService: mockOcrService,
      notifier: {} as PrivacyNotifier,
      dialogs: {
        showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
        showSaveDialog: vi.fn(async () => ({ canceled: true }))
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(() => false),
        close: vi.fn(),
        isMaximized: vi.fn(() => false)
      },
      openPathInOsExplorer: vi.fn(async () => ''),
      broadcaster: createWindowEventBroadcaster(() => null)
    })

    try {
      expect(handlers.has(IPC_CHANNELS.WEALTH_EDIT_LEDGER_ACTIVITY)).toBe(true)
      expect(handlers.has(IPC_CHANNELS.WEALTH_GET_RETURN_CALENDAR)).toBe(true)

      const handler = handlers.get(IPC_CHANNELS.OCR_PICK_AND_PARSE_IMAGE)!
      const res = (await handler(trustedEvent, { imageDataUrl: validPng1x1 })) as IpcResult<{
        rawText: string
      }>

      expect(res.ok).toBe(true)
      expect(observedPaths).toHaveLength(1)
      expect(observedPaths[0].endsWith('.png')).toBe(true)
      expect(existedDuringCall).toBe(true)
      // Temp file MUST be unconditionally removed in finally!
      expect(fs.existsSync(observedPaths[0])).toBe(false)

      // Verify cleanup ALSO runs when parseImageFile throws
      vi.mocked(mockOcrService.parseImageFile).mockImplementationOnce(async (opts) => {
        observedPaths.push(opts.filePath)
        expect(fs.existsSync(opts.filePath)).toBe(true)
        throw new Error('Tesseract binary missing')
      })
      const errRes = (await handler(trustedEvent, {
        imageDataUrl: validPng1x1
      })) as IpcResult<unknown>
      expect(errRes.ok).toBe(false)
      expect(observedPaths).toHaveLength(2)
      expect(fs.existsSync(observedPaths[1])).toBe(false)
    } finally {
      runtime.dispose()
      profileManager.close()
    }
  })
})
