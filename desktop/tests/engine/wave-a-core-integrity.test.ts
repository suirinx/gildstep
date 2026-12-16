import { describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import { computeAnnualAttributionPure } from '../../src/shared/engine/annualAttribution'
import { computeInvestableCashBreakdown } from '../../src/shared/engine/accounting'
import { computeFourBucketLiquidity } from '../../src/shared/engine/attributionWaterfall'
import { PRICE_SCALE, QTY_SCALE } from '../../src/shared/engine/money'
import { DEFAULT_APP_SETTINGS } from '../../src/shared/types/domain'
import { recordTradeSchema, updateSettingsSchema } from '../../src/shared/schemas/ipc'

function createRepo(): { engine: SqliteEngine; repo: PortfolioRepository; groupId: string } {
  const engine = new SqliteEngine(':memory:')
  initializeFreshDatabase(engine, {
    baseCurrency: 'CNY',
    profile: 'real'
  })
  const repo = new PortfolioRepository(engine, {
    nowProvider: () => new Date('2026-03-15T10:00:00.000Z')
  })
  const groups = repo.listGroups()
  const invGroup = groups.find((g) => g.scope === 'investment') ?? groups[0]
  return { engine, repo, groupId: invGroup.id }
}

describe('Wave A Core Financial Integrity (A04/A08/A12/A13/A17/A19/B01/C15)', () => {
  it('A17 / P0-14: missing quotes or FX never fabricate phantom loss in annual attribution or portfolio summary', () => {
    const report = computeAnnualAttributionPure({
      year: 2026,
      asOfDate: '2026-03-15',
      baseCurrency: 'CNY',
      startHoldings: [],
      endHoldings: [
        {
          assetId: 'ast-new',
          symbol: '600519',
          name: 'Kweichow Moutai',
          market: 'CN_A',
          assetClass: 'equity_cn',
          currency: 'CNY',
          quantity: 10,
          missingPrice: true,
          missingFx: false
        }
      ],
      transactions: [
        {
          id: 'tx-1',
          type: 'BUY',
          date: '2026-03-10',
          assetId: 'ast-new',
          symbol: '600519',
          market: 'CN_A',
          assetClass: 'equity_cn',
          currency: 'CNY',
          quantity: 10,
          unitPriceLocal: 1500,
          amountLocalMinor: 1500000,
          amountBaseMinor: 1500000,
          feeLocalMinor: 0,
          taxLocalMinor: 0,
          fxRate: 1
        }
      ],
      externalCashflows: [{ date: '2026-03-10', amountBaseMinor: 1500000 }]
    })

    expect(report.valuationIncomplete).toBe(true)
    expect(report.valuedHoldingCount).toBe(0)
    expect(report.totalHoldingCount).toBe(1)
    expect(report.hasMissingPrices).toBe(true)
    expect(report.hasMissingFx).toBe(false)
    expect(report.marketPriceContributionMinor).toBe(0)
    expect(report.totalGainMinor).toBe(0)
    expect(report.endingMarketValueBase).toBeNull()
    expect(report.totalReturnBase).toBeNull()
    expect(report.returnPct).toBeNull()

    const { engine, repo, groupId } = createRepo()
    try {
      const acc = repo.upsertAccount({
        name: 'CN Broker',
        institution: 'Broker',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId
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
        includeInInvestment: true,
        accountId: acc.id,
        groupId
      })
      repo.recordTrade({
        eventType: 'OPENING_POSITION',
        eventDate: '2026-03-10',
        accountId: acc.id,
        assetId: asset.id,
        linkCashAccount: false,
        quantityScaled: 10 * QTY_SCALE,
        unitPriceScaled: 1500 * PRICE_SCALE,
        grossAmountMinor: 1500000,
        currency: 'CNY'
      })

      const positions = repo.listPositions({ scope: 'investment' })
      expect(positions[0].missingPrice).toBe(true)
      const summary = repo.getOverview({
        scope: 'investment',
        groupScopeKey: 'ALL',
        displayCurrency: 'CNY'
      })

      expect(summary.valuedHoldingCount).toBe(0)
      expect(summary.totalHoldingCount).toBe(1)
      expect(summary.hasMissingPrices).toBe(true)
      expect(summary.endingMarketValueBase).toBeNull()
      expect(summary.totalReturnBase).toBeNull()
      expect(summary.returnPct).toBeNull()
      expect(summary.dailyChangeBaseMinor).toBeNull()
      expect(summary.dailyChangeRatio).toBeNull()
    } finally {
      engine.close()
    }
  })

  it('A08 / A13 / P0-06: OPENING_POSITION zero cash, CALIBRATE_SHARES, pending fund cutoff, oversell guard, atomic overlap calibration, two-leg transfer reversal, and editTradeEvent', () => {
    const { engine, repo, groupId } = createRepo()
    try {
      const accA = repo.upsertAccount({
        name: 'Main Broker',
        institution: 'BrokerA',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId
      })
      const accB = repo.upsertAccount({
        name: 'Savings Bank',
        institution: 'BankB',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId
      })
      const stock = repo.upsertAsset({
        symbol: '000001',
        market: 'CN_A',
        assetClass: 'equity_cn',
        name: 'Ping An Bank',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: accA.id,
        groupId
      })
      const fund = repo.upsertAsset({
        symbol: '110011',
        market: 'CN_OTC_FUND',
        assetClass: 'mutual_fund',
        name: 'CN Quality Fund',
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: accA.id,
        groupId
      })

      // Deposit initial cash
      repo.recordTrade({
        eventType: 'DEPOSIT',
        eventDate: '2026-03-01',
        accountId: accA.id,
        linkCashAccount: true,
        grossAmountMinor: 1000000, // 10,000.00 CNY
        currency: 'CNY'
      })

      // 1. OPENING_POSITION deducts ZERO cash
      repo.recordTrade({
        eventType: 'OPENING_POSITION',
        eventDate: '2026-03-05',
        accountId: accA.id,
        assetId: stock.id,
        linkCashAccount: false,
        quantityScaled: 100 * QTY_SCALE,
        unitPriceScaled: 10 * PRICE_SCALE,
        grossAmountMinor: 100000,
        currency: 'CNY'
      })
      repo.recordOpeningHoldingsSnapshot({
        accountId: accA.id,
        assetId: stock.id,
        asOfDate: '2026-03-05',
        quantityScaled: 100 * QTY_SCALE,
        costBasisMinor: 100000,
        currency: 'CNY'
      })
      expect(repo.listCashBalances().find((c) => c.accountId === accA.id)?.totalMinor).toBe(1000000)

      // 2. P0-06 Atomic Overlap Calibration: backfilling 20 shares on 2026-03-02 with calibrateOpeningSnapshot=true
      // reduces opening balance from 100 -> 80 so total held shares === 100 (NEVER 120!)
      repo.recordTradeWithOverlapCalibration({
        eventType: 'BUY',
        eventDate: '2026-03-02',
        accountId: accA.id,
        assetId: stock.id,
        linkCashAccount: true,
        quantityScaled: 20 * QTY_SCALE,
        unitPriceScaled: 10 * PRICE_SCALE,
        grossAmountMinor: 20000,
        currency: 'CNY'
      })
      const afterBackfill = repo.listPositions().find((p) => p.assetId === stock.id)!
      expect(afterBackfill.quantityScaled).toBe(100 * QTY_SCALE)
      const snapRow = engine.get<{ quantity_scaled: number; overlap_calibrated: number }>(
        'SELECT quantity_scaled, overlap_calibrated FROM holdings_snapshots WHERE asset_id = ? LIMIT 1',
        stock.id
      )
      expect(snapRow?.quantity_scaled).toBe(80 * QTY_SCALE)
      expect(snapRow?.overlap_calibrated).toBe(1)

      // 3. CALIBRATE_SHARES adjusts shares cleanly with ZERO cash impact
      const cashBeforeCal = repo.listCashBalances().find((c) => c.accountId === accA.id)!.totalMinor
      expect(
        recordTradeSchema.safeParse({
          eventType: 'CALIBRATE_SHARES',
          eventDate: '2026-03-06',
          accountId: accA.id,
          assetId: stock.id,
          linkCashAccount: false,
          quantityScaled: 115 * QTY_SCALE,
          grossAmountMinor: 0,
          currency: 'CNY'
        }).success
      ).toBe(true)

      repo.recordTrade({
        eventType: 'CALIBRATE_SHARES',
        eventDate: '2026-03-06',
        accountId: accA.id,
        assetId: stock.id,
        linkCashAccount: false,
        quantityScaled: 115 * QTY_SCALE,
        grossAmountMinor: 0,
        currency: 'CNY'
      })
      expect(repo.listPositions().find((p) => p.assetId === stock.id)!.quantityScaled).toBe(115 * QTY_SCALE)
      expect(repo.listCashBalances().find((c) => c.accountId === accA.id)!.totalMinor).toBe(cashBeforeCal)

      // 4. Oversell guard rejects selling 200 shares when holding 115
      expect(() =>
        repo.recordTrade({
          eventType: 'SELL',
          eventDate: '2026-03-07',
          accountId: accA.id,
          assetId: stock.id,
          linkCashAccount: true,
          quantityScaled: 200 * QTY_SCALE,
          unitPriceScaled: 12 * PRICE_SCALE,
          grossAmountMinor: 240000,
          currency: 'CNY'
        })
      ).toThrow()

      // 5. Pending OTC fund subscription via BUY + pendingConfirmation=true + cutoffWindow
      const pendingBuy = repo.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-03-08',
        accountId: accA.id,
        assetId: fund.id,
        linkCashAccount: true,
        grossAmountMinor: 50000,
        currency: 'CNY',
        pendingConfirmation: true,
        cutoffWindow: 'AFTER_1500'
      })
      expect(pendingBuy.event.eventType).toBe('FUND_SUBSCRIBE_PENDING')
      expect(pendingBuy.positionEntries[0].pendingStatus).toBe('pending_confirm')
      expect(pendingBuy.positionEntries[0].quantityDeltaScaled).toBe(0)
      expect(pendingBuy.event.note).toContain('[cutoff:AFTER_1500]')

      // 6. Atomic editTradeEvent reverses + replaces in ONE tx (and rolls back on failure)
      const buyEv = repo.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-03-09',
        accountId: accA.id,
        assetId: stock.id,
        linkCashAccount: true,
        quantityScaled: 10 * QTY_SCALE,
        unitPriceScaled: 10 * PRICE_SCALE,
        grossAmountMinor: 10000,
        currency: 'CNY'
      })
      expect(repo.listPositions().find((p) => p.assetId === stock.id)!.quantityScaled).toBe(125 * QTY_SCALE)
      const edited = repo.editTradeEvent(buyEv.event.id, {
        eventType: 'BUY',
        eventDate: '2026-03-09',
        accountId: accA.id,
        assetId: stock.id,
        linkCashAccount: true,
        quantityScaled: 25 * QTY_SCALE,
        unitPriceScaled: 10 * PRICE_SCALE,
        grossAmountMinor: 25000,
        currency: 'CNY'
      })
      expect(edited.reversal.event.reversesEventId).toBe(buyEv.event.id)
      expect(repo.listPositions().find((p) => p.assetId === stock.id)!.quantityScaled).toBe(140 * QTY_SCALE)

      // 7. Atomic two-leg TRANSFER_INTERNAL reversal: reversing one leg reverses BOTH legs
      const cashABefore = repo.listCashBalances().find((c) => c.accountId === accA.id)!.totalMinor
      const txBatchId = 'batch-xfer-1'
      const nowIso = '2026-03-10T10:00:00.000Z'
      engine.run(
        `INSERT INTO ledger_events (id, event_type, event_date, seq_in_day, transfer_pair_id, batch_id, source, content_fingerprint, created_at)
         VALUES ('ev-x-out', 'TRANSFER_INTERNAL', '2026-03-10', 0, ?, ?, 'manual', 'fp-out', ?),
                ('ev-x-in',  'TRANSFER_INTERNAL', '2026-03-10', 0, ?, ?, 'manual', 'fp-in', ?)`,
        txBatchId,
        txBatchId,
        nowIso,
        txBatchId,
        txBatchId,
        nowIso
      )
      engine.run(
        `INSERT INTO cash_entries (id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot, currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role)
         VALUES ('ce-x-out', 'ev-x-out', ?, ?, 1, 'CNY', -50000, 1000000, -50000, 'settled', 'internal_transfer'),
                ('ce-x-in',  'ev-x-in',  ?, ?, 1, 'CNY',  50000, 1000000,  50000, 'settled', 'internal_transfer')`,
        accA.id,
        groupId,
        accB.id,
        groupId
      )
      repo.invalidateReadCache()
      expect(repo.listCashBalances().find((c) => c.accountId === accB.id)?.totalMinor).toBe(50000)

      // Reverse ONLY the outgoing leg -> MUST atomically reverse the incoming leg too!
      repo.reverseEvent('ev-x-out', 'Undo two-leg transfer')
      expect(repo.listCashBalances().find((c) => c.accountId === accA.id)?.totalMinor).toBe(cashABefore)
      expect(repo.listCashBalances().find((c) => c.accountId === accB.id)?.totalMinor ?? 0).toBe(0)
    } finally {
      engine.close()
    }
  })

  it('A12 / P0-07: CSV import atomically auto-creates missing account & BSE 920xxx asset when enabled, while preserving legacy strict mode', () => {
    const { engine, repo } = createRepo()
    try {
      const sampleRow = {
        rowIndex: 0,
        eventDate: '2026-03-10',
        eventType: 'OPENING_POSITION' as const,
        symbol: '920001',
        accountId: 'acc-imported-bse',
        accountName: 'Imported Broker',
        assetName: 'BSE Test Equity',
        quantityScaled: 50 * QTY_SCALE,
        unitPriceScaled: 20 * PRICE_SCALE,
        grossAmountMinor: 100000,
        feeMinor: 0,
        taxMinor: 0,
        currency: 'CNY' as const,
        institutionCode: 'BROKER_X',
        externalAccountRef: 'EXT-1',
        externalTxId: 'TX-920001',
        externalKey: 'BROKER_X|EXT-1|TX-920001',
        contentFingerprint: 'fp-bse-920001',
        note: 'Initial BSE holding'
      }

      // Legacy strict mode rejects missing account/asset
      expect(() =>
        repo.commitCsvImport({
          linkCashAccount: false,
          rows: [sampleRow]
        })
      ).toThrow(/account not found/i)

      // Opt-in autoCreateMissingEntities atomically creates account + asset + position
      const res = repo.commitCsvImport({
        linkCashAccount: false,
        autoCreateMissingEntities: true,
        rows: [sampleRow]
      })
      expect(res.importedCount).toBe(1)
      expect(res.createdAccountIds).toEqual(['acc-imported-bse'])
      expect(res.createdAssetIds).toHaveLength(1)

      const createdAsset = repo.listAssets().find((a) => a.accountId === 'acc-imported-bse')!
      expect(createdAsset.symbol).toBe('920001')
      expect(createdAsset.market).toBe('CN_A')
      const pos = repo.listPositions().find((p) => p.assetId === createdAsset.id)!
      expect(pos.quantityScaled).toBe(50 * QTY_SCALE)
    } finally {
      engine.close()
    }
  })

  it('A19: Investable cash breakdown is itemized and never falls back to 1:1 FX when FX rate is missing', () => {
    const okBreakdown = computeInvestableCashBreakdown({
      cashBalances: [
        {
          accountId: 'a1',
          groupId: 'g1',
          includeInInvestment: true,
          isLiquidCash: true,
          currency: 'CNY',
          totalMinor: 100000,
          frozenMinor: 15000,
          availableMinor: 85000,
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: null
        },
        {
          accountId: 'a2',
          groupId: 'g1',
          includeInInvestment: true,
          isLiquidCash: true,
          currency: 'USD',
          totalMinor: 10000,
          frozenMinor: 0,
          availableMinor: 10000,
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: null
        }
      ],
      baseCurrency: 'CNY',
      fxMap: { 'USD/CNY': 7_200_000 },
      unsettledObligationsBaseMinor: 20000
    })
    expect(okBreakdown.totalCashBase).toBe(172000)
    expect(okBreakdown.reservedCashBase).toBe(15000)
    expect(okBreakdown.unsettledObligationsBase).toBe(20000)
    expect(okBreakdown.investableCashBase).toBe(137000)
    expect(okBreakdown.missingFxCurrencies).toEqual([])

    const missingFxBreakdown = computeInvestableCashBreakdown({
      cashBalances: [
        {
          accountId: 'a1',
          groupId: 'g1',
          includeInInvestment: true,
          isLiquidCash: true,
          currency: 'CNY',
          totalMinor: 100000,
          frozenMinor: 0,
          availableMinor: 100000,
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: null
        },
        {
          accountId: 'a2',
          groupId: 'g1',
          includeInInvestment: true,
          isLiquidCash: true,
          currency: 'USD',
          totalMinor: 10000,
          frozenMinor: 0,
          availableMinor: 10000,
          reconciliationDiscrepancyMinor: 0,
          latestCheckpointDate: null
        }
      ],
      baseCurrency: 'CNY',
      fxMap: {},
      unsettledObligationsBaseMinor: 0
    })
    expect(missingFxBreakdown.investableCashBase).toBeNull()
    expect(missingFxBreakdown.missingFxCurrencies).toEqual(['USD'])

    const fourBuckets = computeFourBucketLiquidity({
      scope: 'net_worth',
      groupScopeKey: 'ALL',
      asOfDate: '2026-03-15',
      baseCurrency: 'CNY',
      cashBalances: [
        { accountId: 'a1', label: 'Cash', availableCashBaseMinor: 85000, frozenCashBaseMinor: 15000 }
      ],
      holdings: [],
      mandatoryObligationsBaseMinor: 20000,
      obligationFxComplete: true
    })
    expect(fourBuckets.investableCashBreakdown).toEqual({
      totalCashBase: 100000,
      unsettledObligationsBase: 20000,
      reservedCashBase: 15000,
      investableCashBase: 65000,
      missingFxCurrencies: []
    })
  })

  it('A04 / B01 / C15: Default settings are unmasked, sidebar expanded, and new preferences persist cleanly', () => {
    expect(DEFAULT_APP_SETTINGS.privacyBlurDefault).toBe(false)
    expect(DEFAULT_APP_SETTINGS.privacyBlurOnUnfocus).toBe(false)
    expect(DEFAULT_APP_SETTINGS.sidebarCollapsed).toBe(false)
    expect(DEFAULT_APP_SETTINGS.densityMode).toBe('comfortable')
    expect(DEFAULT_APP_SETTINGS.themePalette).toBe('pine-champagne')
    expect(DEFAULT_APP_SETTINGS.qdiiEstimateEnabled).toBe(true)
    expect(DEFAULT_APP_SETTINGS.allowOnlineSymbolSearch).toBe(true)
    expect(DEFAULT_APP_SETTINGS.quoteRefreshIntervalSec).toBe(30)
    expect(DEFAULT_APP_SETTINGS.valuationTimezone).toBe('Asia/Shanghai')

    const parsed = updateSettingsSchema.parse({
      sidebarCollapsed: true,
      densityMode: 'compact',
      themePalette: 'ivory-daylight',
      qdiiEstimateEnabled: false,
      allowOnlineSymbolSearch: false,
      quoteRefreshIntervalSec: 15,
      overviewModules: ['hero_summary', 'holdings_pulse'],
      valuationTimezone: 'Asia/Shanghai'
    })
    expect(parsed.quoteRefreshIntervalSec).toBe(15)

    const { engine, repo } = createRepo()
    try {
      const updated = repo.updateSettings(parsed)
      expect(updated.sidebarCollapsed).toBe(true)
      expect(updated.densityMode).toBe('compact')
      expect(updated.themePalette).toBe('ivory-daylight')
      expect(updated.qdiiEstimateEnabled).toBe(false)
      expect(updated.allowOnlineSymbolSearch).toBe(false)
      expect(updated.quoteRefreshIntervalSec).toBe(15)
      expect(updated.overviewModules).toEqual(['hero_summary', 'holdings_pulse'])

      const reloaded = repo.getSettings()
      expect(reloaded.themePalette).toBe('ivory-daylight')
      expect(reloaded.quoteRefreshIntervalSec).toBe(15)
    } finally {
      engine.close()
    }
  })
})
