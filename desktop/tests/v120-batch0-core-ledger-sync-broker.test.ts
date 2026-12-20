import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../src/main/db/engine'
import { initializeFreshDatabase } from '../src/main/db/migrations'
import { verifyCandidateDatabase } from '../src/main/db/backup'
import { PortfolioRepository } from '../src/main/db/repositories/portfolioRepo'
import { computeAssetPositions } from '../src/shared/engine/accounting'
import { normalizeInstrumentIdentity } from '../src/shared/engine/instrumentIdentity'
import {
  computeRecursiveLookthrough,
  computeSingleLayerLookthrough,
  normalizeUnderlyingKey
} from '../src/shared/engine/lookthrough'
import {
  FX_SCALE,
  QTY_SCALE,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '../src/shared/engine/money'
import { resolveCnExchange, OhlcvService } from '../src/main/services/quotes/ohlcvService'
import { MarketCacheDb } from '../src/main/db/marketCacheDb'
import { QuoteService } from '../src/main/services/quotes/quoteService'
import type { FxAdapter, QuoteAdapter } from '../src/main/services/quotes/adapters'
import {
  QuoteSessionClient,
  type ElectronSessionLike
} from '../src/main/services/quotes/sessionClient'
import { isAnyTrackedMarketOpen } from '../src/main/services/scheduler'
import {
  FolderTransport,
  SyncHttpServer,
  SyncTransportError,
  WebDavTransport,
  createEphemeralSecretProtector,
  createGildstepSyncEngine,
  signHandshakeTranscript,
  type PolicyFetchFn
} from '../src/main/services/sync'
import { BrokerSyncService, type BrokerFetchResponseLike } from '../src/main/services/broker/brokerSyncService'
import { BrokerLiveHubService } from '../src/main/services/broker/brokerLiveHubService'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'
import type {
  AssetClass,
  AssetRecord,
  BrokerPendingTradeApproval,
  ComputedPosition,
  FundDisclosureRecord,
  LedgerEventRecord,
  Market,
  PositionEntryRecord
} from '../src/shared/types/domain'

const tempDirs: string[] = []
const enginesToClose: SqliteEngine[] = []
const activeHttpServers: SyncHttpServer[] = []

function makeTempDir(prefix = 'gildstep-v120-b0-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createLedgerTestContext(nowIso = '2026-06-15T06:00:00.000Z') {
  const dir = makeTempDir()
  const dbPath = path.join(dir, 'gildstep.db')
  const engine = new SqliteEngine(dbPath)
  enginesToClose.push(engine)
  initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY', nowIso })
  const repo = new PortfolioRepository(engine, {
    nowProvider: () => new Date(nowIso)
  })
  const defaultGroup = repo.listGroups().find((g) => g.scope === 'investment') ?? repo.listGroups()[0]
  const account = repo.upsertAccount({
    name: 'Primary Broker',
    institution: 'BrokerX',
    accountType: 'broker',
    defaultCurrency: 'CNY',
    defaultTrackingMode: 'transactions_full',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: defaultGroup.id
  })
  const asset = repo.upsertAsset({
    symbol: '600519',
    market: 'CN_A',
    assetClass: 'equity_cn',
    name: 'Kweichow Moutai',
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    accountId: account.id,
    includeInInvestment: true
  })
  return { dir, dbPath, engine, repo, account, asset, defaultGroup }
}

function makeMockSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`dpapi:${plain}`, 'utf-8'),
    decryptString: (enc: Buffer) => {
      const text = enc.toString('utf-8')
      if (!text.startsWith('dpapi:')) throw new Error('Invalid cipher')
      return text.slice('dpapi:'.length)
    }
  }
}

function makeBrokerResponse(
  body: string,
  status = 200,
  headers: Record<string, string> = {}
): BrokerFetchResponseLike {
  const map = new Map<string, string>()
  for (const [k, v] of Object.entries(headers)) map.set(k.toLowerCase(), v)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
    text: async () => body
  }
}

function makeComputedPosition(
  id: string,
  symbol: string,
  name: string,
  market: Market,
  assetClass: AssetClass,
  marketValueBaseMinor: number,
  instrumentId: string | null = null
): ComputedPosition {
  const asset: AssetRecord = {
    id,
    symbol,
    market,
    assetClass,
    name,
    currency: market === 'US' ? 'USD' : 'CNY',
    priceUnit: market === 'CN_OTC_FUND' ? 'unit_nav' : 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: toScaledQty(100),
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: 5,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: 'grp-1',
    instrumentId,
    metadataJson: null,
    archived: false
  }
  return {
    assetId: id,
    asset,
    accountId: 'acc-1',
    effectiveGroupId: 'grp-1',
    includeInInvestment: true,
    quantityScaled: toScaledQty(100),
    pendingBuyAmountMinor: 0,
    avgCostUnitPriceScaled: toScaledPrice(10),
    costBasisMinor: marketValueBaseMinor,
    costBasisBaseMinor: marketValueBaseMinor,
    marketPriceScaled: toScaledPrice(10),
    priceSource: 'test',
    priceUnit: asset.priceUnit,
    quoteAt: '2026-06-15T15:00:00Z',
    navDate: null,
    isManualOverride: false,
    marketValueMinor: marketValueBaseMinor,
    marketValueBaseMinor,
    fxRateToBaseMicros: toFxMicros(1),
    missingPrice: false,
    missingFx: false,
    pricePnlBaseMinor: 0,
    fxPnlBaseMinor: 0,
    dividendBaseMinor: 0,
    interestBaseMinor: 0,
    uncapitalizedFeeBaseMinor: 0,
    realizedPnlBaseMinor: 0,
    unrealizedPnlBaseMinor: 0,
    totalNetPnlBaseMinor: 0,
    returnRatio: 0
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  while (activeHttpServers.length > 0) {
    try {
      await activeHttpServers.pop()!.stop()
    } catch {
      // ignore cleanup error
    }
  }
  while (enginesToClose.length > 0) {
    try {
      enginesToClose.pop()!.close()
    } catch {
      // ignore cleanup error
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore Windows cleanup race
    }
  }
})

// ---------------------------------------------------------------------------
// [P0-1] verifyCandidateDatabase excludes reversed/edited SELL via reverses_event_id
// ---------------------------------------------------------------------------
describe('[P0-1] verifyCandidateDatabase reversal exclusion', () => {
  it('passes Buy 100 -> Sell 100 -> Reverse Sell -> Sell 100 with zero false oversell corruption', () => {
    const { dbPath, repo, account, asset } = createLedgerTestContext()

    repo.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-06-01',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    const firstSell = repo.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-06-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(12),
      grossAmountMinor: toMinorUnits(1200, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    repo.reverseEvent(firstSell.event.id, 'Entered wrong price')

    repo.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-06-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(12.5),
      grossAmountMinor: toMinorUnits(1250, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    const verdict = verifyCandidateDatabase(dbPath, { expectedProfile: 'real' })
    expect(verdict.ok, verdict.errors.join('; ')).toBe(true)
    expect(verdict.errors).toEqual([])
  })

  it('passes Buy 100 -> Sell 100 -> Edit Sell with zero false oversell corruption', () => {
    const { dbPath, repo, account, asset } = createLedgerTestContext()

    repo.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-06-01',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    const sell = repo.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-06-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(11),
      grossAmountMinor: toMinorUnits(1100, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    repo.editTradeEvent(sell.event.id, {
      eventType: 'SELL',
      eventDate: '2026-06-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(11.5),
      grossAmountMinor: toMinorUnits(1150, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    const verdict = verifyCandidateDatabase(dbPath, { expectedProfile: 'real' })
    expect(verdict.ok, verdict.errors.join('; ')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// [P0-2] Monotonic nextSeqInDay + deterministic opPriorityRank tie-breaker
// ---------------------------------------------------------------------------
describe('[P0-2] nextSeqInDay & deterministic opPriorityRank tie-breaker', () => {
  it('orders same-day BUY->SELL, same-day BUY->SPLIT, second same-day Track B calibration, and same-day cash checkpoint + deposit cleanly', () => {
    const { repo, account, asset } = createLedgerTestContext()

    // 1. Same-day BUY -> SELL
    const buy1 = repo.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-06-10',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    const sell1 = repo.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-06-10',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(40),
      unitPriceScaled: toScaledPrice(12),
      grossAmountMinor: toMinorUnits(480, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    expect(buy1.event.seqInDay).toBe(0)
    expect(sell1.event.seqInDay).toBe(1)

    // 2. Same-day BUY -> SPLIT (60 remaining + 40 new = 100 -> 2:1 split => 200)
    const buy2 = repo.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-06-11',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(40),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(400, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    const splitRes = repo.applyStockSplit({
      assetId: asset.id,
      eventDate: '2026-06-11',
      ratioNumerator: 2,
      ratioDenominator: 1
    })
    expect(buy2.event.seqInDay).toBe(0)
    expect(splitRes.event.event.seqInDay).toBe(1)

    const posAfterSplit = repo.listPositions().find((p) => p.assetId === asset.id)!
    expect(posAfterSplit.quantityScaled).toBe(toScaledQty(200))

    // 3. Second same-day Track B calibration overrides first chronologically
    const trackBAsset = repo.upsertAsset({
      symbol: 'WEALTH-01',
      market: 'NON_STANDARD',
      assetClass: 'bank_wealth',
      name: 'Bank Wealth Product',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      accountId: account.id,
      includeInInvestment: true
    })
    const cal1 = repo.recordCalibration({
      assetId: trackBAsset.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-06-12',
      observedBalanceMinor: toMinorUnits(50000, 'CNY'),
      principalCostMinor: toMinorUnits(50000, 'CNY'),
      flowAmountMinor: toMinorUnits(50000, 'CNY')
    })
    const cal2 = repo.recordCalibration({
      assetId: trackBAsset.id,
      entryKind: 'VALUATION',
      observedDate: '2026-06-12',
      observedBalanceMinor: toMinorUnits(52500, 'CNY'),
      principalCostMinor: toMinorUnits(50000, 'CNY')
    })
    expect(cal2.event.seqInDay).toBeGreaterThan(cal1.event.seqInDay)
    const posCal = repo.listPositions().find((p) => p.assetId === trackBAsset.id)!
    expect(posCal.marketValueMinor).toBe(toMinorUnits(52500, 'CNY'))

    // 4. Same-day cash checkpoint + subsequent deposit
    const cashAcc = repo.upsertAccount({
      name: 'Savings Bank',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      defaultTrackingMode: 'balance_only',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: account.groupId
    })
    const cp = repo.recordCashCheckpoint({
      accountId: cashAcc.id,
      observedDate: '2026-06-13',
      observedTotalBalanceMinor: toMinorUnits(10000, 'CNY'),
      frozenBalanceMinor: 0,
      currency: 'CNY'
    })
    const dep = repo.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-06-13',
      accountId: cashAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(2500, 'CNY'),
      currency: 'CNY'
    })
    expect(dep.event.seqInDay).toBeGreaterThan(cp.event.seqInDay)
    const bal = repo
      .listCashBalances()
      .find((b) => b.accountId === cashAcc.id && b.currency === 'CNY')!
    expect(bal.totalMinor).toBe(toMinorUnits(12500, 'CNY'))
  })

  it('replays same-day imported BUY + SELL with SELL UUID < BUY UUID deterministically in both accounting.ts and backup.ts', () => {
    const { dbPath, engine, account, asset } = createLedgerTestContext()

    const sellId = '00000000-0000-4000-8000-000000000001'
    const buyId = 'ffffffff-ffff-4000-8000-ffffffffffff'

    // Pure accounting.ts check
    const events: LedgerEventRecord[] = [
      {
        id: sellId,
        eventType: 'SELL',
        eventDate: '2026-06-10',
        seqInDay: 0,
        reversesEventId: null,
        transferPairId: null,
        relatedEventId: null,
        isSpecialDistribution: false,
        taxUnknown: false,
        source: 'csv',
        institutionCode: null,
        externalAccountRef: null,
        externalTxId: null,
        contentFingerprint: 'fp-sell',
        note: null,
        createdAt: '2026-06-10T10:00:00Z'
      },
      {
        id: buyId,
        eventType: 'BUY',
        eventDate: '2026-06-10',
        seqInDay: 0,
        reversesEventId: null,
        transferPairId: null,
        relatedEventId: null,
        isSpecialDistribution: false,
        taxUnknown: false,
        source: 'csv',
        institutionCode: null,
        externalAccountRef: null,
        externalTxId: null,
        contentFingerprint: 'fp-buy',
        note: null,
        createdAt: '2026-06-10T09:00:00Z'
      }
    ]
    const posEntries: PositionEntryRecord[] = [
      {
        id: 'pe-sell',
        eventId: sellId,
        assetId: asset.id,
        accountId: account.id,
        groupIdSnapshot: account.groupId,
        includeInInvestmentSnapshot: true,
        quantityDeltaScaled: -toScaledQty(50),
        unitPriceScaled: toScaledPrice(12),
        grossAmountMinor: toMinorUnits(600, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        currency: 'CNY',
        txFxRateMicros: FX_SCALE,
        baseAmountMinor: toMinorUnits(600, 'CNY'),
        costBasisOverrideMinor: null,
        pendingStatus: 'settled',
        splitRatioMicros: null
      },
      {
        id: 'pe-buy',
        eventId: buyId,
        assetId: asset.id,
        accountId: account.id,
        groupIdSnapshot: account.groupId,
        includeInInvestmentSnapshot: true,
        quantityDeltaScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(1000, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        currency: 'CNY',
        txFxRateMicros: FX_SCALE,
        baseAmountMinor: toMinorUnits(1000, 'CNY'),
        costBasisOverrideMinor: null,
        pendingStatus: 'settled',
        splitRatioMicros: null
      }
    ]

    const computed = computeAssetPositions([asset], events, posEntries, [], [], {}, 'CNY', {
      accounts: [account]
    })
    expect(computed[0].quantityScaled).toBe(toScaledQty(50))

    // Persist identical equal-seqInDay rows into SQLite and confirm verifyCandidateDatabase passes
    for (const ev of events) {
      engine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, source, content_fingerprint, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ev.id,
        ev.eventType,
        ev.eventDate,
        ev.seqInDay,
        ev.source,
        ev.contentFingerprint,
        ev.createdAt
      )
    }
    for (const pe of posEntries) {
      engine.run(
        `INSERT INTO position_entries (
          id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot,
          quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor,
          currency, tx_fx_rate_micros, base_amount_minor, pending_status
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 0, 0, 'CNY', ?, ?, 'settled')`,
        pe.id,
        pe.eventId,
        pe.assetId,
        pe.accountId,
        pe.groupIdSnapshot,
        pe.quantityDeltaScaled,
        pe.unitPriceScaled,
        pe.grossAmountMinor,
        pe.txFxRateMicros,
        pe.baseAmountMinor
      )
    }

    const verdict = verifyCandidateDatabase(dbPath, { expectedProfile: 'real' })
    expect(verdict.ok, verdict.errors.join('; ')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// [P1-1] editTradeEventHelper validates against post-edit combined state
// ---------------------------------------------------------------------------
describe('[P1-1] editTradeEventHelper with downstream SELL events', () => {
  it('succeeds when editing Day-1 BUY price/fee/qty with downstream Day-2 SELL and rejects genuine oversell with full rollback', () => {
    const { repo, account, asset } = createLedgerTestContext()

    const buyDay1 = repo.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-06-01',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      feeMinor: toMinorUnits(5, 'CNY'),
      taxMinor: 0,
      currency: 'CNY',
      note: 'Original Day-1 buy'
    })

    repo.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-06-02',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(60),
      unitPriceScaled: toScaledPrice(12),
      grossAmountMinor: toMinorUnits(720, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })

    // Valid edit: change Day-1 BUY qty to 80 and price to 10.50 (80 >= 60 downstream SELL)
    const edited = repo.editTradeEvent(buyDay1.event.id, {
      eventType: 'BUY',
      eventDate: '2026-06-01',
      accountId: account.id,
      assetId: asset.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(80),
      unitPriceScaled: toScaledPrice(10.5),
      grossAmountMinor: toMinorUnits(840, 'CNY'),
      feeMinor: toMinorUnits(4, 'CNY'),
      taxMinor: 0,
      currency: 'CNY',
      note: 'Corrected Day-1 buy'
    })
    expect(edited.replacement.event.note).toBe('Corrected Day-1 buy')

    const posAfterValid = repo.listPositions().find((p) => p.assetId === asset.id)!
    expect(posAfterValid.quantityScaled).toBe(toScaledQty(20))

    // Oversell-inducing edit: try reducing replacement BUY qty to 40 (< 60 downstream SELL)
    expect(() =>
      repo.editTradeEvent(edited.replacement.event.id, {
        eventType: 'BUY',
        eventDate: '2026-06-01',
        accountId: account.id,
        assetId: asset.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(40),
        unitPriceScaled: toScaledPrice(10.5),
        grossAmountMinor: toMinorUnits(420, 'CNY'),
        feeMinor: 0,
        taxMinor: 0,
        currency: 'CNY'
      })
    ).toThrow(/OVERSELL_ERROR/i)

    // Rollback check: prior valid replacement BUY (80 shares -> 20 remaining) is completely intact!
    const posAfterRollback = repo.listPositions().find((p) => p.assetId === asset.id)!
    expect(posAfterRollback.quantityScaled).toBe(toScaledQty(20))

    // Also verify editing an OPENING_POSITION when a downstream SELL exists succeeds atomically
    const asset2 = repo.upsertAsset({
      symbol: '000858',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Wuliangye',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      accountId: account.id,
      includeInInvestment: true
    })
    const openEv = repo.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-06-01',
      accountId: account.id,
      assetId: asset2.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    repo.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-06-02',
      accountId: account.id,
      assetId: asset2.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(50),
      unitPriceScaled: toScaledPrice(110),
      grossAmountMinor: toMinorUnits(5500, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY'
    })
    const editedOpen = repo.editTradeEvent(openEv.event.id, {
      eventType: 'OPENING_POSITION',
      eventDate: '2026-06-01',
      accountId: account.id,
      assetId: asset2.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(90),
      unitPriceScaled: toScaledPrice(95),
      grossAmountMinor: toMinorUnits(8550, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY',
      note: 'Updated opening cost basis'
    })
    expect(editedOpen.replacement.event.note).toBe('Updated opening cost basis')
    expect(repo.listPositions().find((p) => p.assetId === asset2.id)!.quantityScaled).toBe(
      toScaledQty(40)
    )
  })
})

// ---------------------------------------------------------------------------
// [P1-7 + P2-4] Instrument identity, BSE 920xxx OHLCV routing, and Look-Through scoping
// ---------------------------------------------------------------------------
describe('[P1-7 + P2-4] instrumentIdentity, ohlcvService BSE routing, and lookthrough scoping', () => {
  it('normalizes space-delimited US class shares, preserves BAC-PL, splits crypto pairs, and never corrupts stablecoins', () => {
    const brkSpace = normalizeInstrumentIdentity({ symbol: 'BRK B', market: 'US' })
    const brkDot = normalizeInstrumentIdentity({ symbol: 'BRK.B', market: 'US' })
    const brkHyphen = normalizeInstrumentIdentity({ symbol: 'BRK-B', market: 'US' })
    expect(brkSpace.canonicalSymbol).toBe('BRK.B')
    expect(brkSpace.providerSymbolMap.yahoo).toBe('BRK-B')
    expect(brkSpace.identityKey).toBe(brkDot.identityKey)
    expect(brkSpace.identityKey).toBe(brkHyphen.identityKey)

    const bacPref = normalizeInstrumentIdentity({ symbol: 'BAC-PL', market: 'US' })
    expect(bacPref.canonicalSymbol).toBe('BAC-PL')
    expect(bacPref.providerSymbolMap.yahoo).toBe('BAC-PL')

    const btcPair = normalizeInstrumentIdentity({ symbol: 'BTCUSDT', market: 'CRYPTO' })
    expect(btcPair.canonicalSymbol).toBe('BTC')
    expect(btcPair.providerSymbolMap.binance).toBe('BTCUSDT')
    expect(btcPair.providerSymbolMap.okx).toBe('BTC-USDT')
    expect(btcPair.providerSymbolMap.coingecko).toBe('bitcoin')

    const ethPair = normalizeInstrumentIdentity({ symbol: 'ETHUSDT', market: 'CRYPTO' })
    expect(ethPair.canonicalSymbol).toBe('ETH')
    expect(ethPair.providerSymbolMap.binance).toBe('ETHUSDT')
    expect(ethPair.providerSymbolMap.coingecko).toBe('ethereum')

    for (const stable of ['BUSD', 'TUSD', 'FDUSD', 'PYUSD', 'USDD', 'USDP', 'GUSD', 'EURC']) {
      const id = normalizeInstrumentIdentity({ symbol: stable, market: 'CRYPTO' })
      expect(id.canonicalSymbol, `Stablecoin ${stable} must not be corrupted`).toBe(stable)
    }
  })

  it('routes BSE prefixes (920/921/40/42/43/83/87/88) to bj before Shanghai /^[569]/ in ohlcvService', async () => {
    for (const bseCode of ['920001', '920999', '921001', '400001', '420001', '430047', '830799', '870001', '880001']) {
      expect(resolveCnExchange(bseCode), `Expected BSE for ${bseCode}`).toBe('bj')
    }
    expect(resolveCnExchange('600519')).toBe('sh')
    expect(resolveCnExchange('510300')).toBe('sh')
    expect(resolveCnExchange('900901')).toBe('sh')
    expect(resolveCnExchange('000001')).toBe('sz')
    expect(resolveCnExchange('300750')).toBe('sz')

    const requestedUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        requestedUrls.push(url)
        return new Response(
          JSON.stringify({
            data: {
              code: '920001',
              market: 0,
              klines: ['2026-06-15,10.0,10.5,10.8,9.9,10000,105000,0,5.0,0.5,1.2']
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }
    const cacheDir = makeTempDir('gildstep-ohlcv-bse-')
    const cacheDb = new MarketCacheDb(path.join(cacheDir, 'market-cache.db'))
    try {
      const ohlcv = new OhlcvService({
        cacheDb,
        sessionClient: new QuoteSessionClient({ session: mockSession }),
        nowProvider: () => new Date('2026-06-15T08:00:00Z')
      })
      const res = await ohlcv.syncSymbolOhlcv({
        market: 'CN_A',
        symbol: '920001',
        rangeDays: 30
      })
      expect(res.totalBars).toBeGreaterThan(0)
      expect(requestedUrls.some((u) => u.includes('secid=0.920001'))).toBe(true)
      expect(requestedUrls.some((u) => u.includes('secid=1.920001'))).toBe(false)
    } finally {
      cacheDb.close()
    }
  })

  it('namespaces look-through keys so CN_A 000001 Ping An Bank never collides with CN_OTC_FUND 000001 Huaxia Growth and unifies BRK-B/BRK.B/BRK B', () => {
    expect(normalizeUnderlyingKey('BRK-B', 'US')).toBe('BRK.B')
    expect(normalizeUnderlyingKey('BRK.B', 'US')).toBe('BRK.B')
    expect(normalizeUnderlyingKey('BRK B', 'US')).toBe('BRK.B')
    expect(normalizeUnderlyingKey('000001', 'CN_A')).toBe('000001')
    expect(normalizeUnderlyingKey('000001', 'CN_OTC_FUND')).toBe('CN_OTC_FUND:000001')

    // Single-layer look-through with BOTH CN_A 000001 + CN_OTC_FUND 000001 + BRK alias merging
    const pingAnStock = makeComputedPosition(
      'p-stock',
      '000001',
      'Ping An Bank',
      'CN_A',
      'equity_cn',
      toMinorUnits(40000, 'CNY'),
      'CN_A:SZ:stock:000001'
    )
    const huaxiaFund = makeComputedPosition(
      'p-fund',
      '000001',
      'Huaxia Growth',
      'CN_OTC_FUND',
      'mutual_fund',
      toMinorUnits(50000, 'CNY'),
      'CN_OTC_FUND:CN_OTC:fund:000001'
    )
    const brkDirect = makeComputedPosition(
      'p-brk',
      'BRK B',
      'Berkshire Hathaway B',
      'US',
      'equity_us',
      toMinorUnits(10000, 'CNY'),
      'US:US:stock:BRK.B'
    )
    const huaxiaDisclosure: FundDisclosureRecord = {
      id: 'disc-hx',
      instrumentId: 'CN_OTC_FUND:CN_OTC:fund:000001',
      fundSymbol: '000001',
      fundName: 'Huaxia Growth',
      reportPeriod: '2026Q1',
      disclosedAt: '2026-04-20',
      templateVersion: 'CSRC-2026-05',
      weightDenominator: 'nav',
      coverageBps: 2000,
      sourceUrl: null,
      sourceName: 'Quarterly',
      holdings: [
        { rank: 1, underlyingSymbol: '600519', underlyingName: 'Moutai', market: 'CN_A', weightBps: 1000 },
        { rank: 2, underlyingSymbol: 'BRK-B', underlyingName: 'Berkshire B', market: 'US', weightBps: 1000 }
      ],
      createdAt: '2026-04-21T00:00:00Z'
    }

    const single = computeSingleLayerLookthrough({
      asOfDate: '2026-06-15',
      positions: [pingAnStock, huaxiaFund, brkDirect],
      disclosures: [huaxiaDisclosure]
    })
    const pingAnItem = single.items.find((i) => i.underlyingKey === '000001')!
    expect(pingAnItem).toBeDefined()
    expect(pingAnItem.directValueBaseMinor).toBe(toMinorUnits(40000, 'CNY'))
    expect(pingAnItem.indirectValueBaseMinor).toBe(0)

    const brkItem = single.items.find((i) => i.underlyingKey === 'BRK.B')!
    expect(brkItem).toBeDefined()
    expect(brkItem.directValueBaseMinor).toBe(toMinorUnits(10000, 'CNY'))
    expect(brkItem.indirectValueBaseMinor).toBe(toMinorUnits(5000, 'CNY'))

    // Recursive look-through: CN_A 000001 Ping An Bank MUST NOT expand as CN_OTC_FUND 000001!
    const recursive = computeRecursiveLookthrough({
      directHoldings: [
        { symbol: '000001', name: 'Ping An Bank', market: 'CN_A', valueBaseMinor: 40000 },
        { symbol: '000001', name: 'Huaxia Growth', market: 'CN_OTC_FUND', valueBaseMinor: 60000 }
      ],
      fundDisclosures: [
        {
          fundSymbol: '000001',
          fundName: 'Huaxia Growth',
          market: 'CN_OTC_FUND',
          holdings: [
            { underlyingSymbol: '600519', underlyingName: 'Moutai', market: 'CN_A', weightBps: 2000 }
          ]
        }
      ]
    })
    const recPingAn = recursive.items.find((i) => i.underlyingKey === '000001')!
    expect(recPingAn.directValueBaseMinor).toBe(40000)
    const recMoutai = recursive.items.find((i) => i.underlyingKey === '600519')!
    expect(recMoutai.indirectValueBaseMinor).toBe(12000)
  })
})

// ---------------------------------------------------------------------------
// [P1-11 + P1-12 + P2-6] SyncCoordinator persistence/chunking, WebDavTransport, SyncHttpServer
// ---------------------------------------------------------------------------
describe('[P1-11 + P1-12 + P2-6] Sync persistence, chunking, WebDAV & SyncHttpServer pruning', () => {
  it('persists seenRemoteObjectsByTransport across restart and downloads unseen op_batches in bounded chunks of <= 20', async () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, 'sync-peer.db')
    const syncFolderDir = path.join(dir, 'folder-vault')
    const sharedMasterKey = crypto.randomBytes(32)

    // Peer A uploads 25 separate op_batch files to shared folder
    const peerAEngine = new SqliteEngine(':memory:')
    enginesToClose.push(peerAEngine)
    initializeFreshDatabase(peerAEngine, { profile: 'real' })
    const peerA = createGildstepSyncEngine({
      engine: peerAEngine,
      displayName: 'PeerA',
      initialMasterKey: sharedMasterKey
    })
    const ledgerId = peerA.identity.ledgerId
    const folderA = new FolderTransport({ rootDir: syncFolderDir, ledgerId })
    await folderA.connect()

    for (let i = 0; i < 25; i += 1) {
      const op = peerA.outboxWriter.emitOperation({
        businessDate: '2026-06-15',
        opType: 'DEPOSIT',
        entityType: 'ledger_event',
        entityId: `dep-${i}`,
        payload: { accountId: 'acc-1', grossAmount: '10.00', currency: 'CNY' }
      })
      const bytes = peerA.keyManager.encodePacket({
        kind: 'op_batch',
        keyEpoch: 1,
        plaintext: Buffer.from(JSON.stringify({ operations: [op] }), 'utf8'),
        compression: 'gzip'
      })
      await folderA.upload([
        {
          kind: 'op_batch',
          objectName: `batch-${String(i).padStart(3, '0')}.bin`,
          keyEpoch: 1,
          packetSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
          bytes
        }
      ])
    }

    // Peer B opens persistent SQLite DB with same ledgerId + shared master key + persistent protector
    const peerBProtector = createEphemeralSecretProtector()
    const peerBEngine1 = new SqliteEngine(dbPath)
    initializeFreshDatabase(peerBEngine1, { profile: 'real' })
    peerBEngine1.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('ledger_id', ?, '2026-06-15T00:00:00Z')
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      JSON.stringify(ledgerId)
    )
    const peerB1 = createGildstepSyncEngine({
      engine: peerBEngine1,
      displayName: 'PeerB',
      protector: peerBProtector,
      initialMasterKey: sharedMasterKey
    })
    peerB1.deviceRegistry.registerTrustedDevice({
      deviceId: peerA.identity.deviceId,
      ledgerId,
      displayName: 'PeerA',
      platform: 'windows',
      ed25519PublicKeyB64: peerA.identity.keys.ed25519PublicKeyRaw.toString('base64'),
      x25519PublicKeyB64: peerA.identity.keys.x25519PublicKeyRaw.toString('base64'),
      currentActorEpoch: 1,
      minKeyEpoch: 1,
      maxKeyEpoch: 1,
      status: 'active',
      pairedAt: '2026-06-15T00:00:00Z',
      lastSeenAt: '2026-06-15T00:00:00Z',
      revokedAt: null,
      revocationOpId: null,
      revocationSignatureB64: null
    })
    const folderB1 = new FolderTransport({ rootDir: syncFolderDir, ledgerId })
    const downloadSpy1 = vi.spyOn(folderB1, 'download')
    peerB1.coordinator.registerTransport(folderB1)

    const [sum1] = await peerB1.coordinator.syncNow()
    expect(sum1.downloadedOps).toBe(25)
    // Must have chunked 25 op_batches into <= 20 per download call (20 + 5)
    const opBatchDownloadSizes = downloadSpy1.mock.calls
      .map(([refs]) => refs.filter((r) => r.kind === 'op_batch').length)
      .filter((n) => n > 0)
    expect(opBatchDownloadSizes).toEqual([20, 5])

    // Verify persisted in app_meta
    const persistedRow = peerBEngine1.get<{ value_json: string }>(
      "SELECT value_json FROM app_meta WHERE key = 'sync_seen_remote_objects_v1'"
    )
    expect(persistedRow).toBeTruthy()
    peerBEngine1.close()

    // Simulate full Desktop restart on the SAME SQLite DB -> 0 historical op_batches re-downloaded!
    const peerBEngine2 = new SqliteEngine(dbPath)
    enginesToClose.push(peerBEngine2)
    const peerB2 = createGildstepSyncEngine({
      engine: peerBEngine2,
      displayName: 'PeerB',
      protector: peerBProtector,
      initialMasterKey: sharedMasterKey
    })
    const folderB2 = new FolderTransport({ rootDir: syncFolderDir, ledgerId })
    const downloadSpy2 = vi.spyOn(folderB2, 'download')
    peerB2.coordinator.registerTransport(folderB2)

    const [sum2] = await peerB2.coordinator.syncNow()
    expect(sum2.downloadedOps).toBe(0)
    const redownloadedOpBatches = downloadSpy2.mock.calls
      .flatMap(([refs]) => refs)
      .filter((r) => r.kind === 'op_batch')
    expect(redownloadedOpBatches).toHaveLength(0)
  })

  it('WebDavTransport never fabricates fake ETags, creates missing parents on MKCOL 409, and retries 423/503 with bounded backoff', async () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const createdCollections = new Set<string>(['/dav'])
    const putHeadersSeen: Array<string | null> = []
    let transientFailuresLeft = 2
    const sleepDelays: number[] = []

    const mockFetch: PolicyFetchFn = async (urlStr, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const pathname = new URL(urlStr).pathname.replace(/\/+$/, '')

      if (method === 'MKCOL') {
        const parent = pathname.slice(0, pathname.lastIndexOf('/')) || '/'
        if (!createdCollections.has(parent)) {
          return new Response('Conflict - missing parent', { status: 409 })
        }
        createdCollections.add(pathname)
        return new Response(null, { status: 201 })
      }

      if (method === 'PUT') {
        if (transientFailuresLeft > 0) {
          const status = transientFailuresLeft === 2 ? 423 : 503
          transientFailuresLeft -= 1
          return new Response('Busy', { status })
        }
        const headers = new Headers(init?.headers)
        putHeadersSeen.push(headers.get('if-match'))
        // Server intentionally omits ETag header on PUT response
        return new Response(null, { status: 201 })
      }

      return new Response(null, { status: 204 })
    }

    const dav = new WebDavTransport({
      baseUrl: 'https://dav.example.com/dav/nested/gildstep',
      username: 'alice',
      password: 'secret',
      ledgerId,
      fetchFn: mockFetch,
      sleepFn: async (ms) => {
        sleepDelays.push(ms)
      },
      baseRetryDelayMs: 50
    })

    // 1. MKCOL 409 creates /dav/nested -> /dav/nested/gildstep -> vault -> subfolders!
    await dav.connect()
    expect(createdCollections.has('/dav/nested')).toBe(true)
    expect(createdCollections.has('/dav/nested/gildstep')).toBe(true)

    // 2. Transient 423 + 503 retry with bounded exponential backoff, and missing ETag omits If-Match on subsequent PUT!
    await dav.publishProgress({
      deviceIdHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      kind: 'head',
      bytes: Buffer.from('v1')
    })
    await dav.publishProgress({
      deviceIdHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      kind: 'head',
      bytes: Buffer.from('v2')
    })
    expect(sleepDelays).toEqual([50, 100])
    expect(putHeadersSeen).toEqual([null, null])

    // 3. Exhausted HTTP 423 is classified as retryable: true
    const lockedDav = new WebDavTransport({
      baseUrl: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'secret',
      ledgerId,
      fetchFn: async () => new Response('Locked', { status: 423 }),
      sleepFn: async () => undefined,
      maxRetries: 1,
      baseRetryDelayMs: 10
    })
    await expect(
      lockedDav.publishProgress({
        deviceIdHash: 'cccccccccccccccccccccccccccccccc',
        kind: 'head',
        bytes: Buffer.from('v3')
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SyncTransportError && err.httpStatus === 423 && err.retryable === true
    )
  })

  it('SyncHttpServer prunes expired handshake nonces, enforces nonce cap, and prunes expired sessions & pairing sessions', async () => {
    let nowMs = Date.parse('2026-06-15T10:00:00.000Z')
    const engineA = new SqliteEngine(':memory:')
    const engineB = new SqliteEngine(':memory:')
    enginesToClose.push(engineA, engineB)
    initializeFreshDatabase(engineA, { profile: 'real' })
    initializeFreshDatabase(engineB, { profile: 'real' })
    const peerA = createGildstepSyncEngine({ engine: engineA, displayName: 'Server' })
    const peerB = createGildstepSyncEngine({ engine: engineB, displayName: 'Client' })
    peerA.deviceRegistry.registerTrustedDevice({
      deviceId: peerB.identity.deviceId,
      ledgerId: peerA.identity.ledgerId,
      displayName: 'Client',
      platform: 'android',
      ed25519PublicKeyB64: peerB.identity.keys.ed25519PublicKeyRaw.toString('base64'),
      x25519PublicKeyB64: peerB.identity.keys.x25519PublicKeyRaw.toString('base64'),
      currentActorEpoch: 1,
      minKeyEpoch: 1,
      maxKeyEpoch: 1,
      status: 'active',
      pairedAt: new Date(nowMs).toISOString(),
      lastSeenAt: new Date(nowMs).toISOString(),
      revokedAt: null,
      revocationOpId: null,
      revocationSignatureB64: null
    })

    const server = new SyncHttpServer({
      policy: 'TailscalePolicy',
      transportId: 'tailscale',
      getLocalIdentity: () => peerA.identity,
      deviceRegistry: peerA.deviceRegistry,
      operationStore: peerA.operationStore,
      mergeEngine: peerA.mergeEngine,
      checkpointService: peerA.checkpointService,
      keyManager: peerA.keyManager,
      nowProvider: () => new Date(nowMs),
      maxSeenHandshakeNonces: 2
    })
    activeHttpServers.push(server)
    const addr = await server.start({
      bindHost: '127.0.0.1',
      port: 0,
      bindValidation: { mode: 'serve_loopback' }
    })

    // Create pairing session (TTL 60s)
    server.createPairingSession({ candidateAddresses: ['127.0.0.1'], ttlMs: 60_000 })
    expect(server.getStateCounts().pendingPairingSessions).toBe(1)

    // Perform 3 valid session handshakes -> maxSeenHandshakeNonces cap of 2 keeps nonces bounded!
    const sendSessionHandshake = async (nonce: string) => {
      const kp = crypto.generateKeyPairSync('x25519')
      const pubDer = kp.publicKey.export({ format: 'der', type: 'spki' })
      const ephPubB64 = Buffer.from(pubDer.subarray(pubDer.length - 32)).toString('base64')
      const timestampUtc = new Date(nowMs).toISOString()
      const payload = {
        protocolVersion: 1,
        mode: 'session',
        ledgerId: peerA.identity.ledgerId,
        deviceId: peerB.identity.deviceId,
        ephemeralX25519PubB64: ephPubB64,
        clientNonceB64: nonce,
        timestampUtc
      }
      const sig = signHandshakeTranscript(
        'gildstep-handshake-session-v1:',
        payload,
        peerB.identity.keys.ed25519PrivateKeyRaw
      )
      const resp = await fetch(`http://${addr.host}:${addr.port}/v1/handshake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, signatureB64: sig })
      })
      expect(resp.status).toBe(200)
    }

    await sendSessionHandshake('nonce-0000000000000001')
    await sendSessionHandshake('nonce-0000000000000002')
    await sendSessionHandshake('nonce-0000000000000003')
    expect(server.getStateCounts().seenHandshakeNonces).toBe(2)
    expect(server.getStateCounts().activeSessions).toBe(3)

    // Advance clock past pairing TTL (5m), skew window (5m), and session TTL (10m)
    nowMs += 15 * 60 * 1000
    const pruned = server.pruneExpiredState()
    expect(pruned.prunedNonces).toBe(2)
    expect(pruned.prunedSessions).toBe(3)
    expect(pruned.prunedPairingSessions).toBe(1)
    expect(server.getStateCounts()).toEqual({
      activeSessions: 0,
      pendingPairingSessions: 0,
      seenHandshakeNonces: 0
    })
  })
})

// ---------------------------------------------------------------------------
// [P1-15 + P1-16] Schwab single-flight token refresh + stable session fingerprint
// ---------------------------------------------------------------------------
describe('[P1-15 + P1-16] Schwab single-flight refresh and stable session fingerprint', () => {
  it('deduplicates concurrent Schwab access-token refreshes into a single OAuth POST request', async () => {
    const secDir = makeTempDir('gildstep-schwab-sf-')
    let tokenPostCalls = 0
    let resolveTokenFetch!: (resp: BrokerFetchResponseLike) => void
    let notifyFetchStarted!: () => void
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetchStarted = resolve
    })

    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage(),
      nowProvider: () => new Date('2026-06-15T10:00:00.000Z'),
      fetchImpl: async (url) => {
        if (url.includes('/v1/oauth/token')) {
          tokenPostCalls += 1
          notifyFetchStarted()
          return new Promise<BrokerFetchResponseLike>((resolve) => {
            resolveTokenFetch = resolve
          })
        }
        return makeBrokerResponse('{}', 200)
      }
    })

    syncSvc.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid-1',
      schwabClientSecret: 'csec-1',
      schwabRefreshToken: 'rt-initial',
      schwabAccessToken: 'at-old',
      schwabAccountHash: 'ACCTHASH1234'
    })

    const p1 = syncSvc.getValidSchwabAccessToken({ forceRefresh: true })
    const p2 = syncSvc.getValidSchwabAccessToken({ forceRefresh: true })
    const p3 = syncSvc.getValidSchwabAccessToken({ forceRefresh: true })

    await fetchStarted
    expect(tokenPostCalls).toBe(1)

    resolveTokenFetch(
      makeBrokerResponse(
        JSON.stringify({
          access_token: 'at-rotated-single-flight',
          refresh_token: 'rt-rotated-next',
          expires_in: 1800
        }),
        200
      )
    )

    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(tokenPostCalls).toBe(1)
    expect(r1.accessToken).toBe('at-rotated-single-flight')
    expect(r2.accessToken).toBe('at-rotated-single-flight')
    expect(r3.accessToken).toBe('at-rotated-single-flight')
  })

  it('does NOT falsely trigger schwab_session_changed or revoke pending approvals on routine 30-min access-token auto-refresh', async () => {
    const secDir = makeTempDir('gildstep-schwab-fp-')
    let nowMs = Date.parse('2026-06-15T10:00:00.000Z')

    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage(),
      nowProvider: () => new Date(nowMs),
      fetchImpl: async (url) => {
        if (url.includes('/v1/oauth/token')) {
          return makeBrokerResponse(
            JSON.stringify({
              access_token: `at-${nowMs}`,
              refresh_token: 'rt-1',
              expires_in: 1800
            }),
            200
          )
        }
        return makeBrokerResponse('{}', 200)
      }
    })

    syncSvc.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid-1',
      schwabClientSecret: 'csec-1',
      schwabRefreshToken: 'rt-1',
      schwabAccessToken: 'at-initial',
      schwabAccountHash: 'ACCTHASH1234'
    })

    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      nowProvider: () => new Date(nowMs),
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/portfolio/accounts')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ accountId: 'U1', id: 'U1' }])
          }
        }
        if (req.url.includes('/iserver/auth/status')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ authenticated: true, competing: false, connected: true })
          }
        }
        if (req.url.includes('/portfolio/U1/positions')) {
          return { status: 200, ok: true, text: '[]' }
        }
        if (req.url.includes('/portfolio/U1/summary')) {
          return { status: 200, ok: true, text: '{}' }
        }
        if (req.url.includes('/iserver/account/orders')) {
          return { status: 200, ok: true, text: JSON.stringify({ orders: [] }) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 265598,
                symbol: 'AAPL',
                secType: 'STK',
                listingExchange: 'NASDAQ',
                currency: 'USD'
              }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '1000', commission: '1.00', total: '1001' },
              initial: { change: '250' }
            })
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })

    const requested: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => requested.push(a))

    await hub.requestLiveTradeApproval(
      {
        provider: 'ibkr',
        accountId: 'U1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200,
        tif: 'DAY'
      },
      'mcp'
    )
    expect(requested).toHaveLength(1)
    expect(hub.listPendingTradeApprovals()).toHaveLength(1)

    // Routine Schwab token auto-refresh rotates schwabTokenExpiresAt WITHOUT changing account/credentials
    nowMs += 30 * 1000
    await syncSvc.getValidSchwabAccessToken({ forceRefresh: true })

    // Pending approval MUST survive routine token auto-refresh!
    expect(hub.listPendingTradeApprovals()).toHaveLength(1)

    // Genuine credential change (new account hash / credentials) STILL revokes pending approvals!
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccountHash: 'DIFFERENTHASH99'
    })
    expect(hub.listPendingTradeApprovals()).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// [P1-21 + P2-2 + P2-3] WAL checkpoint on close, main.ts shutdown/error guards,
// quoteService partial persist & abort cleanup, and scheduler market hours
// ---------------------------------------------------------------------------
describe('[P1-21 + P2-2 + P2-3] WAL close, shutdown guards, partial quote persist & scheduler hours', () => {
  it('runs best-effort WAL TRUNCATE on SqliteEngine.close() leaving committed rows in main db', () => {
    const dir = makeTempDir('gildstep-wal-close-')
    const dbPath = path.join(dir, 'wal-test.db')
    const engine = new SqliteEngine(dbPath)
    initializeFreshDatabase(engine, { profile: 'real' })
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES ('wal_probe', '"ok"', '2026-06-15T00:00:00Z')`
    )
    engine.close()

    const walPath = `${dbPath}-wal`
    if (fs.existsSync(walPath)) {
      expect(fs.statSync(walPath).size).toBe(0)
    }

    const reopened = new SqliteEngine(dbPath, { readOnly: true })
    enginesToClose.push(reopened)
    const row = reopened.get<{ value_json: string }>(
      "SELECT value_json FROM app_meta WHERE key = 'wal_probe'"
    )
    expect(row?.value_json).toBe('"ok"')
  })

  it('guards before-quit single execution, awaits mcpService.stop & syncRuntime.dispose before profileManager.close, and registers privacy-safe process error handlers in main/index.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/main/index.ts'), 'utf-8')
    expect(src).toContain('let cleanShutdownStarted = false')
    expect(src).toContain("process.on('uncaughtException'")
    expect(src).toContain("process.on('unhandledRejection'")
    expect(src).toContain('classifySafeProcessErrorCode')

    const stopIdx = src.indexOf('Promise.resolve(mcpService?.stop())')
    const disposeIdx = src.indexOf('Promise.resolve(syncRuntime?.dispose())')
    const closeIdx = src.indexOf('profileManager?.close()')
    expect(stopIdx).toBeGreaterThan(-1)
    expect(disposeIdx).toBeGreaterThan(-1)
    expect(closeIdx).toBeGreaterThan(stopIdx)
    expect(closeIdx).toBeGreaterThan(disposeIdx)
  })

  it('persists already-fetched partial quotes & FX on batch timeout and cleans up per-request abort listeners', async () => {
    let addedListeners = 0
    let removedListeners = 0
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.signal?.aborted) {
          throw new Error('aborted')
        }
        if (url.includes('MSFT')) {
          return new Promise<Response>((_resolve, reject) => {
            const onAbort = () => reject(new Error('aborted'))
            init?.signal?.addEventListener('abort', onAbort, { once: true })
          })
        }
        return new Response('{}', { status: 200 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const fastAsset: AssetRecord = {
      id: 'asset-fast',
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: QTY_SCALE,
      allowFractional: true,
      minTradeMinor: 0,
      defaultFeeBps: 0,
      includeInInvestment: true,
      accountId: 'acc-1',
      groupId: 'grp-1',
      instrumentId: 'US:US:stock:AAPL',
      metadataJson: null,
      archived: false
    }
    const hungAsset: AssetRecord = {
      ...fastAsset,
      id: 'asset-hung',
      symbol: 'MSFT',
      name: 'Microsoft',
      instrumentId: 'US:US:stock:MSFT'
    }

    const adapter: QuoteAdapter = {
      id: 'test_us',
      supportedMarkets: ['US'],
      async fetchAssetQuote(asset, scopedClient) {
        if (asset.id === 'asset-fast') {
          const perReqCtrl = new AbortController()
          const origAdd = perReqCtrl.signal.addEventListener.bind(perReqCtrl.signal)
          const origRemove = perReqCtrl.signal.removeEventListener.bind(perReqCtrl.signal)
          perReqCtrl.signal.addEventListener = ((...args: Parameters<typeof origAdd>) => {
            addedListeners += 1
            return origAdd(...args)
          }) as typeof origAdd
          perReqCtrl.signal.removeEventListener = ((...args: Parameters<typeof origRemove>) => {
            removedListeners += 1
            return origRemove(...args)
          }) as typeof origRemove

          await scopedClient.fetch('https://query1.finance.yahoo.com/v8/finance/chart/AAPL', {
            signal: perReqCtrl.signal
          })
          return {
            market: 'US',
            canonicalSymbol: 'AAPL',
            officialPriceScaled: toScaledPrice(200),
            prevCloseScaled: toScaledPrice(198),
            changeBps: 101,
            currency: 'USD',
            priceUnit: 'share',
            priceType: 'spot',
            quoteAt: '2026-06-15T14:00:00Z',
            fetchedAt: '2026-06-15T14:00:00Z',
            navDate: null,
            source: 'test_us'
          }
        }
        // Hung asset waits until batch abort
        await scopedClient.fetch('https://query1.finance.yahoo.com/v8/finance/chart/MSFT')
        return null
      }
    }

    const fxAdapter: FxAdapter = {
      id: 'test_fx',
      async fetchFxRate() {
        return {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.2),
          quoteAt: '2026-06-15T14:00:00Z',
          fetchedAt: '2026-06-15T14:00:00Z',
          source: 'test_fx'
        }
      }
    }

    const recordedPrices: string[] = []
    const savedFxBatches: number[] = []
    const repoHook = {
      ensureInstrumentForAsset: () => ({ id: 'inst-1' }),
      recordPriceObservation: (obs: { instrumentId: string }) => {
        recordedPrices.push(obs.instrumentId)
      },
      saveFxBatch: (rates: readonly unknown[]) => {
        savedFxBatches.push(rates.length)
      }
    }

    const service = new QuoteService({
      sessionClient: new QuoteSessionClient({ session: mockSession }),
      adapters: [adapter],
      fxAdapters: [fxAdapter],
      batchTimeoutMs: 80,
      maxConcurrency: 2
    })

    const out = await service.refreshQuotes([fastAsset, hungAsset], ['USD/CNY'], {
      repository: repoHook as never
    })
    expect(out.timedOut).toBe(true)
    expect(out.cancelled).toBe(false)
    expect(out.quotes).toHaveLength(1)
    expect(out.quotes[0].assetId).toBe('asset-fast')
    // Partial quote was persisted instead of discarded on batch timeout!
    expect(recordedPrices).toEqual(['US:US:stock:AAPL'])
    // Per-request abort relay listener was cleaned up on finally!
    expect(addedListeners).toBe(1)
    expect(removedListeners).toBe(1)
    expect(savedFxBatches).toEqual([]) // FX lane didn't run because timeout fired during quotes; verify FX partial persist below!

    // Also verify partial FX persistence when FX lane partially completes before timeout
    let fxCalls = 0
    const partialFxAdapter: FxAdapter = {
      id: 'partial_fx',
      async fetchFxRate(from, to, scopedClient) {
        fxCalls += 1
        if (from === 'USD' && to === 'CNY') {
          return {
            pair: 'USD/CNY',
            rateMicros: toFxMicros(7.25),
            quoteAt: '2026-06-15T14:00:00Z',
            fetchedAt: '2026-06-15T14:00:00Z',
            source: 'partial_fx'
          }
        }
        await scopedClient.fetch('https://query1.finance.yahoo.com/v8/finance/chart/MSFT')
        return null
      }
    }
    const fxService = new QuoteService({
      sessionClient: new QuoteSessionClient({ session: mockSession }),
      adapters: [],
      fxAdapters: [partialFxAdapter],
      batchTimeoutMs: 80,
      maxConcurrency: 2
    })
    const fxOut = await fxService.refreshQuotes([], ['USD/CNY', 'EUR/CNY'], {
      repository: repoHook as never
    })
    expect(fxCalls).toBe(2)
    expect(fxOut.timedOut).toBe(true)
    expect(fxOut.fxRates).toHaveLength(1)
    expect(savedFxBatches).toEqual([1])
  })

  it('recognizes 24/7 CRYPTO, GOLD_INTL, and evening CN_OTC_FUND NAV window (20:00-23:30 Asia/Shanghai) in isAnyTrackedMarketOpen()', () => {
    // Saturday noon UTC (equities closed)
    const satNoon = new Date('2026-12-19T12:00:00Z')
    expect(isAnyTrackedMarketOpen(satNoon)).toBe(false)
    expect(isAnyTrackedMarketOpen(satNoon, ['CRYPTO'])).toBe(true)
    expect(isAnyTrackedMarketOpen(satNoon, ['GOLD_INTL'])).toBe(true)
    expect(isAnyTrackedMarketOpen(satNoon, ['CN_OTC_FUND'])).toBe(false)

    // Wednesday 21:00 Asia/Shanghai (13:00 UTC) -> CN_OTC_FUND evening NAV window open!
    const wedEveningNav = new Date('2026-12-16T13:00:00Z')
    expect(isAnyTrackedMarketOpen(wedEveningNav, ['CN_OTC_FUND'])).toBe(true)
    expect(isAnyTrackedMarketOpen(wedEveningNav, ['CN_A'])).toBe(false)

    // Wednesday 14:00 Asia/Shanghai (06:00 UTC) -> CN_OTC_FUND evening NAV window closed, CN_A open
    const wedAfternoon = new Date('2026-12-16T06:00:00Z')
    expect(isAnyTrackedMarketOpen(wedAfternoon, ['CN_OTC_FUND'])).toBe(false)
    expect(isAnyTrackedMarketOpen(wedAfternoon, ['CN_A'])).toBe(true)

    // Wednesday 23:45 Asia/Shanghai (15:45 UTC) -> past 23:30 NAV window -> CN_OTC_FUND closed
    const wedLateNight = new Date('2026-12-16T15:45:00Z')
    expect(isAnyTrackedMarketOpen(wedLateNight, ['CN_OTC_FUND'])).toBe(false)
  })
})
