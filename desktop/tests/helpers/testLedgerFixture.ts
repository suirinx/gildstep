// Test-only rich multi-asset REAL-profile ledger fixture helper for desktop test suites.
// Strictly confined to `desktop/tests/helpers/` (never shipped in production `src/`).

import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

export interface SeedTestRealLedgerOptions {
  anchorDate?: string
  locale?: 'zh-CN' | 'en'
}

export interface SeededTestRealLedgerIds {
  hs300AssetId: string
  moutaiAssetId: string
  aaplAssetId: string
  tencentAssetId: string
  homeAssetId: string
  bankAccountId: string
  brokerCnAccountId: string
  brokerUsAccountId: string
}

function addUtcDays(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return dt.toISOString().slice(0, 10)
}

export function seedTestRealLedger(
  dbPath: string,
  options: SeedTestRealLedgerOptions = {}
): SeededTestRealLedgerIds {
  const anchorDate = options.anchorDate ?? '2026-12-11'
  const nowDate = new Date(`${anchorDate}T10:00:00.000Z`)

  const engine = new SqliteEngine(dbPath)
  try {
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
    const repos = createRepositories(engine, { nowProvider: () => nowDate })
    const investGroup = repos.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const netWorthGroup = repos.portfolio.listGroups().find((g) => g.scope === 'net_worth_only') ?? investGroup

    const bankAcc = repos.portfolio.upsertAccount({
      name: 'Primary Savings Bank',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id,
      notes: '日常主结算与信用卡扣款账户'
    })
    const brokerCn = repos.portfolio.upsertAccount({
      name: 'CN Equity Brokerage',
      institution: 'Huatai',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const brokerUs = repos.portfolio.upsertAccount({
      name: 'US & HK Brokerage',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const propAcc = repos.portfolio.upsertAccount({
      name: 'Personal Property Account',
      institution: 'Local Registry',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: netWorthGroup.id
    })

    const hs300 = repos.portfolio.upsertAsset({
      symbol: '510300.SH',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: 'CSI 300 ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerCn.id,
      groupId: investGroup.id
    })
    const moutai = repos.portfolio.upsertAsset({
      symbol: '600519.SH',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerCn.id,
      groupId: investGroup.id
    })
    const aapl = repos.portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerUs.id,
      groupId: investGroup.id
    })
    const tencent = repos.portfolio.upsertAsset({
      symbol: '00700.HK',
      market: 'HK',
      assetClass: 'equity_hk',
      name: 'Tencent Holdings',
      currency: 'HKD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerUs.id,
      groupId: investGroup.id
    })
    const home = repos.portfolio.upsertAsset({
      symbol: 'HOME-01',
      market: 'NON_STANDARD',
      assetClass: 'real_estate',
      name: 'Primary Residence',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: false,
      accountId: propAcc.id,
      groupId: netWorthGroup.id
    })

    // 35 days of FX history + live FX batch
    const fxRates = [
      { pair: 'USD/CNY', rateMicros: 7_200_000 },
      { pair: 'HKD/CNY', rateMicros: 920_000 }
    ]
    repos.portfolio.saveFxBatch(
      fxRates.map((f) => ({
        pair: f.pair,
        rateMicros: f.rateMicros,
        quoteAt: `${anchorDate}T08:00:00.000Z`,
        fetchedAt: `${anchorDate}T08:00:00.000Z`,
        source: 'fixture_fx',
        manualOverrideMicros: null
      })),
      anchorDate
    )
    engine.transaction(() => {
      for (let i = 35; i >= 0; i--) {
        const dt = addUtcDays(anchorDate, -i)
        for (const f of fxRates) {
          engine.run(
            `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
             VALUES (?, ?, ?, 'fixture_fx', ?, ?, 0)`,
            f.pair,
            dt,
            f.rateMicros,
            `${dt}T08:00:00.000Z`,
            `${dt}T08:00:00.000Z`
          )
        }
      }
    })

    const startDate = addUtcDays(anchorDate, -45)
    const buyDate1 = addUtcDays(anchorDate, -40)
    const buyDate2 = addUtcDays(anchorDate, -20)
    const divDate = addUtcDays(anchorDate, -10)

    // Funding deposits
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: bankAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(200_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: brokerCn.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(300_000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: brokerUs.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(30_000, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Trades
    const hs300Buy1 = repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: buyDate1,
      accountId: brokerCn.id,
      assetId: hs300.id,
      cashAccountId: brokerCn.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(20_000),
      unitPriceScaled: toScaledPrice(3.8),
      grossAmountMinor: toMinorUnits(76_000, 'CNY'),
      feeMinor: toMinorUnits(15, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: buyDate2,
      accountId: brokerCn.id,
      assetId: hs300.id,
      cashAccountId: brokerCn.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(5_000),
      unitPriceScaled: toScaledPrice(3.95),
      grossAmountMinor: toMinorUnits(19_750, 'CNY'),
      feeMinor: toMinorUnits(5, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: buyDate1,
      accountId: brokerCn.id,
      assetId: moutai.id,
      cashAccountId: brokerCn.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(1480),
      grossAmountMinor: toMinorUnits(148_000, 'CNY'),
      feeMinor: toMinorUnits(30, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: buyDate1,
      accountId: brokerUs.id,
      assetId: aapl.id,
      cashAccountId: brokerUs.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(50),
      unitPriceScaled: toScaledPrice(210),
      grossAmountMinor: toMinorUnits(10_500, 'USD'),
      feeMinor: toMinorUnits(5, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })
    repos.portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: buyDate1,
      accountId: brokerUs.id,
      assetId: tencent.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(200),
      unitPriceScaled: toScaledPrice(390),
      grossAmountMinor: toMinorUnits(78_000, 'HKD'),
      currency: 'HKD',
      txFxRateMicros: 920_000
    })
    repos.portfolio.recordCalibration({
      assetId: home.id,
      entryKind: 'CONTRIBUTION',
      observedDate: buyDate1,
      observedBalanceMinor: toMinorUnits(2_500_000, 'CNY'),
      principalCostMinor: toMinorUnits(2_500_000, 'CNY')
    })

    // Dividends
    repos.portfolio.recordTrade({
      eventType: 'DIVIDEND',
      eventDate: divDate,
      accountId: brokerCn.id,
      assetId: hs300.id,
      cashAccountId: brokerCn.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(3_200, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'DIVIDEND',
      eventDate: divDate,
      accountId: brokerUs.id,
      assetId: aapl.id,
      cashAccountId: brokerUs.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(125, 'USD'),
      taxMinor: toMinorUnits(12.5, 'USD'),
      currency: 'USD',
      txFxRateMicros: 7_200_000
    })

    // Trade journal on HS300 buy
    repos.settingsAlerts.upsertJournal({
      eventId: hs300Buy1.event.id,
      thesis: 'Core broad-market index position',
      strategyTag: 'core',
      emotionTag: 'calm',
      targetPriceScaled: toScaledPrice(4.6),
      stopLossPriceScaled: toScaledPrice(3.3),
      reviewNotes: 'Rebalance quarterly'
    })

    // 35 days of price_observations for liquid market assets (NOT home!)
    const priceBases = [
      { asset: hs300, base: 3.9, step: 0.008 },
      { asset: moutai, base: 1490, step: 2.5 },
      { asset: aapl, base: 215, step: 0.65 },
      { asset: tencent, base: 395, step: 0.9 }
    ]
    engine.transaction(() => {
      for (let dayOffset = 34; dayOffset >= 0; dayOffset--) {
        const dt = addUtcDays(anchorDate, -dayOffset)
        const idx = 34 - dayOffset
        for (const item of priceBases) {
          const wave = Math.sin(idx / 3) * item.step * 2
          const price = Number((item.base + idx * item.step + wave).toFixed(4))
          repos.portfolio.recordPriceObservation({
            instrumentId: item.asset.instrumentId!,
            tradeDate: dt,
            observedAt: `${dt}T08:00:00.000Z`,
            firstAvailableAt: `${dt}T08:00:00.000Z`,
            priceScaled: toScaledPrice(price),
            currency: item.asset.currency,
            priceUnit: item.asset.priceUnit,
            priceType: 'close',
            source: 'fixture_quote'
          })
        }
      }
    })

    // Latest quotes cache
    repos.portfolio.saveQuotesBatch([
      {
        assetId: hs300.id,
        officialPriceScaled: toScaledPrice(4.18),
        prevCloseScaled: toScaledPrice(4.15),
        changeBps: 72,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: `${anchorDate}T08:00:00.000Z`,
        fetchedAt: `${anchorDate}T08:00:00.000Z`,
        navDate: null,
        source: 'fixture_quote',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: moutai.id,
        officialPriceScaled: toScaledPrice(1575),
        prevCloseScaled: toScaledPrice(1560),
        changeBps: 96,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: `${anchorDate}T08:00:00.000Z`,
        fetchedAt: `${anchorDate}T08:00:00.000Z`,
        navDate: null,
        source: 'fixture_quote',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: aapl.id,
        officialPriceScaled: toScaledPrice(238),
        prevCloseScaled: toScaledPrice(235),
        changeBps: 128,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: `${anchorDate}T08:00:00.000Z`,
        fetchedAt: `${anchorDate}T08:00:00.000Z`,
        navDate: null,
        source: 'fixture_quote',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: tencent.id,
        officialPriceScaled: toScaledPrice(426),
        prevCloseScaled: toScaledPrice(422),
        changeBps: 95,
        currency: 'HKD',
        priceUnit: 'share',
        quoteAt: `${anchorDate}T08:00:00.000Z`,
        fetchedAt: `${anchorDate}T08:00:00.000Z`,
        navDate: null,
        source: 'fixture_quote',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: home.id,
        officialPriceScaled: toScaledPrice(2_500_000),
        prevCloseScaled: toScaledPrice(2_500_000),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'fiat',
        quoteAt: `${anchorDate}T08:00:00.000Z`,
        fetchedAt: `${anchorDate}T08:00:00.000Z`,
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: toScaledPrice(2_500_000),
        manualOverrideAt: `${anchorDate}T08:00:00.000Z`
      }
    ])

    // Ensure the 2 additional global-trend indices (`bm-sse`, `bm-hstech`) exist alongside the 10 built-ins (12 total)
    const extraBenchmarks = [
      {
        id: 'bm-sse',
        code: 'SSE',
        name: 'SSE Composite',
        kind: 'index_price',
        currency: 'CNY',
        priceUnit: 'share',
        symbol: '000001',
        market: 'CN_A',
        providerSource: 'eastmoney_index',
        licenseNote: 'SSE Composite test fixture benchmark'
      },
      {
        id: 'bm-hstech',
        code: 'HSTECH',
        name: 'Hang Seng TECH',
        kind: 'index_price',
        currency: 'HKD',
        priceUnit: 'share',
        symbol: '^HSTECH',
        market: 'HK',
        providerSource: 'eastmoney_or_yahoo',
        licenseNote: 'Hang Seng TECH test fixture benchmark'
      }
    ] as const
    for (const extra of extraBenchmarks) {
      engine.run(
        `INSERT OR IGNORE INTO benchmark_definitions (
          id, code, name, kind, currency, price_unit, symbol, market,
          provider_source, license_note, blend_components_json, rebalance_freq,
          is_builtin, active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', 1, 1, ?, ?)`,
        extra.id,
        extra.code,
        extra.name,
        extra.kind,
        extra.currency,
        extra.priceUnit,
        extra.symbol,
        extra.market,
        extra.providerSource,
        extra.licenseNote,
        `${anchorDate}T08:00:00.000Z`,
        `${anchorDate}T08:00:00.000Z`
      )
    }

    // 90 days of benchmark_points for all built-in + global-trend benchmarks (including CPI monthly)
    const benchmarks = repos.portfolio.listBenchmarks()
    engine.transaction(() => {
      for (const bm of benchmarks) {
        if (bm.id === 'bm-cpi-cn') {
          for (const mOffset of [60, 30, 0]) {
            const dt = addUtcDays(anchorDate, -mOffset)
            engine.run(
              `INSERT OR REPLACE INTO benchmark_points (benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at)
               VALUES (?, ?, ?, ?, 'fixture_bm', 0, ?)`,
              bm.id,
              dt,
              toScaledPrice(100 + (60 - mOffset) * 0.02),
              bm.currency ?? 'CNY',
              `${dt}T08:00:00.000Z`
            )
          }
          continue
        }
        for (let i = 89; i >= 0; i--) {
          const dt = addUtcDays(anchorDate, -i)
          const idx = 89 - i
          const val = 3500 + idx * 4.5 + Math.sin(idx / 5) * 45
          engine.run(
            `INSERT OR REPLACE INTO benchmark_points (benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at)
             VALUES (?, ?, ?, ?, 'fixture_bm', 0, ?)`,
            bm.id,
            dt,
            toScaledPrice(Number(val.toFixed(2))),
            bm.currency ?? 'CNY',
            `${dt}T08:00:00.000Z`
          )
        }
      }
    })

    // 2 credit cards + partial statement (creates realistic liabilities for Sankey/Emergency Kit)
    const cardAcc1 = repos.portfolio.upsertAccount({
      name: 'CMB Platinum Card Account',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: netWorthGroup.id
    })
    const cardAcc2 = repos.portfolio.upsertAccount({
      name: 'ICBC Global Card Account',
      institution: 'ICBC',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: netWorthGroup.id
    })
    const card1 = repos.obligations.upsertCard({
      accountId: cardAcc1.id,
      cardName: 'CMB Platinum Card',
      issuer: 'CMB',
      last4: '8821',
      currency: 'CNY',
      creditLimitMinor: toMinorUnits(80_000, 'CNY'),
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bankAcc.id,
      repayMode: 'manual',
      remindDays: [3, 1],
      remindTimeHhmm: '09:30'
    })
    repos.obligations.upsertCard({
      accountId: cardAcc2.id,
      cardName: 'ICBC Global Card',
      issuer: 'ICBC',
      last4: '4409',
      currency: 'CNY',
      creditLimitMinor: toMinorUnits(50_000, 'CNY'),
      statementDay: 10,
      dueDayType: 'fixed_day',
      dueDayValue: 28,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bankAcc.id,
      repayMode: 'manual',
      remindDays: [3, 1],
      remindTimeHhmm: '09:30'
    })
    repos.obligations.upsertStatement({
      cardId: card1.id,
      cycleKey: anchorDate.slice(0, 7),
      statementDate: `${anchorDate.slice(0, 7)}-05`,
      dueDate: `${anchorDate.slice(0, 7)}-25`,
      currency: 'CNY',
      linkedCashAccountIdSnapshot: bankAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(8_500, 'CNY'),
      adjustmentsMinor: 0
    })

    // 30 days of portfolio snapshots (both investment & net_worth) ending anchorDate
    let invNav = 1_000_000
    let nwNav = 1_000_000
    engine.transaction(() => {
      for (let d = 29; d >= 0; d--) {
        const snapDate = addUtcDays(anchorDate, -d)
        const idx = 29 - d
        const deltaBps = idx === 0 ? 0 : idx % 4 === 0 ? -45 : 35 + (idx % 3) * 15
        invNav = Math.round(invNav * (1 + deltaBps / 10_000))
        nwNav = Math.round(nwNav * (1 + Math.round(deltaBps * 0.4) / 10_000))
        const invTotal = Math.round(700_000_00 * (invNav / 1_000_000))
        const nwAssets = invTotal + 2_500_000_00
        const nwLiab = 8_500_00
        const priceFactor = invNav / 1_000_000
        const auditJson = JSON.stringify({
          assetPricesScaled: {
            [hs300.id]: toScaledPrice(Number((4.0 * priceFactor).toFixed(4))),
            [moutai.id]: toScaledPrice(Number((1520 * priceFactor).toFixed(2))),
            [aapl.id]: toScaledPrice(Number((225 * priceFactor).toFixed(2))),
            [tencent.id]: toScaledPrice(Number((410 * priceFactor).toFixed(2)))
          }
        })
        engine.run(
          `INSERT OR REPLACE INTO portfolio_snapshots (
            id, scope, group_scope_key, snapshot_date, base_currency,
            version, valuation_as_of, total_assets_minor, total_liabilities_minor,
            net_worth_minor, bod_external_cashflow_minor, nav_unit_micros,
            recalc_dirty, valuation_audit_json
          ) VALUES (?, 'investment', 'ALL', ?, 'CNY', 1, ?, ?, 0, ?, 0, ?, 0, ?)`,
          `snap-inv-${snapDate}`,
          snapDate,
          `${snapDate}T09:00:00.000Z`,
          invTotal,
          invTotal,
          invNav,
          auditJson
        )
        engine.run(
          `INSERT OR REPLACE INTO portfolio_snapshots (
            id, scope, group_scope_key, snapshot_date, base_currency,
            version, valuation_as_of, total_assets_minor, total_liabilities_minor,
            net_worth_minor, bod_external_cashflow_minor, nav_unit_micros,
            recalc_dirty, valuation_audit_json
          ) VALUES (?, 'net_worth', 'ALL', ?, 'CNY', 1, ?, ?, ?, ?, 0, ?, 0, ?)`,
          `snap-nw-${snapDate}`,
          snapDate,
          `${snapDate}T09:00:00.000Z`,
          nwAssets,
          nwLiab,
          nwAssets - nwLiab,
          nwNav,
          auditJson
        )
      }
    })

    // Intel cached items matching AAPL, 600519.SH, 510300.SH + 1 SEC 13F KOL portfolio
    const feeds = repos.portfolio.listIntelFeeds()
    if (feeds.length > 0) {
      const feed = feeds[0]
      const sampleItems = [
        {
          id: 'intel-aapl-1',
          title: 'AAPL Apple Inc. announces record services revenue',
          summary: 'Apple AAPL services margin expands in Q4'
        },
        {
          id: 'intel-moutai-1',
          title: '600519.SH Kweichow Moutai quarterly distribution update',
          summary: '600519 dividend payout guidance released'
        },
        {
          id: 'intel-hs300-1',
          title: '510300.SH CSI 300 ETF institutional inflows accelerate',
          summary: '510300 net inflows hit 30-day peak'
        }
      ]
      for (const item of sampleItems) {
        engine.run(
          `INSERT OR REPLACE INTO intel_items_cache (
            id, feed_id, feed_name, region, title, summary_text, link_url, published_at, fetched_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          item.id,
          feed.id,
          feed.name,
          feed.region,
          item.title,
          item.summary,
          `https://example.com/${item.id}`,
          `${anchorDate}T06:00:00.000Z`,
          `${anchorDate}T08:00:00.000Z`
        )
      }
    }
    repos.portfolio.upsertSec13fPortfolio({
      name: 'Berkshire Hathaway 13F',
      sourceKind: 'sec_13f',
      cik: '0001067983',
      reportPeriod: '2026-09-30',
      accessionNo: '0000950123-26-010001',
      amendmentType: '13F-HR',
      disclosedAt: '2026-11-14',
      weightScopeNote: 'Top reported holdings',
      sourceUrl: 'https://www.sec.gov/edgar',
      holdings: [
        { symbol: 'AAPL', name: 'Apple Inc.', weightBps: 3000, market: 'US' },
        { symbol: 'AXP', name: 'American Express', weightBps: 1500, market: 'US' }
      ]
    })

    // Income announcements for AAPL & 510300 so 12M after-tax forecast is non-zero
    engine.run(
      `INSERT OR REPLACE INTO income_announcements (
        id, asset_id, instrument_id, kind, ex_date, pay_date,
        per_unit_gross_scaled, estimated_total_gross_minor, currency, is_special, source, note, created_at
      ) VALUES (?, ?, ?, 'dividend', ?, ?, ?, ?, 'USD', 0, 'fixture', NULL, ?)`,
      'inc-aapl-1',
      aapl.id,
      aapl.instrumentId ?? null,
      addUtcDays(anchorDate, 45),
      addUtcDays(anchorDate, 52),
      toScaledPrice(0.25),
      toMinorUnits(125, 'USD'),
      `${anchorDate}T08:00:00.000Z`
    )
    engine.run(
      `INSERT OR REPLACE INTO income_announcements (
        id, asset_id, instrument_id, kind, ex_date, pay_date,
        per_unit_gross_scaled, estimated_total_gross_minor, currency, is_special, source, note, created_at
      ) VALUES (?, ?, ?, 'dividend', ?, ?, ?, ?, 'CNY', 0, 'fixture', NULL, ?)`,
      'inc-hs300-1',
      hs300.id,
      hs300.instrumentId ?? null,
      addUtcDays(anchorDate, 90),
      addUtcDays(anchorDate, 97),
      toScaledPrice(0.08),
      toMinorUnits(2_000, 'CNY'),
      `${anchorDate}T08:00:00.000Z`
    )

    // Wealth Planner fixtures: 3 goals, 2 contribution limits, 2 active SIPs, 4 dividend tax rules, 1 copilot thread (2 messages)
    repos.wealthPlanner.upsertGoal({
      name: 'Financial Independence Reserve',
      category: 'fire',
      targetAmountMinor: toMinorUnits(5_000_000, 'CNY'),
      currency: 'CNY',
      targetDate: '2035-12-31',
      monthlyContributionMinor: toMinorUnits(15_000, 'CNY'),
      expectedAnnualReturnBps: 700,
      linkedAccountIds: [brokerCn.id, brokerUs.id]
    })
    repos.wealthPlanner.upsertGoal({
      name: 'Education Fund',
      category: 'education',
      targetAmountMinor: toMinorUnits(1_200_000, 'CNY'),
      currency: 'CNY',
      targetDate: '2032-09-01',
      monthlyContributionMinor: toMinorUnits(5_000, 'CNY'),
      expectedAnnualReturnBps: 550,
      linkedAccountIds: [brokerCn.id]
    })
    repos.wealthPlanner.upsertGoal({
      name: 'Emergency Liquid Buffer',
      category: 'emergency',
      targetAmountMinor: toMinorUnits(300_000, 'CNY'),
      currency: 'CNY',
      targetDate: '2027-12-31',
      monthlyContributionMinor: toMinorUnits(3_000, 'CNY'),
      expectedAnnualReturnBps: 250,
      linkedAccountIds: [bankAcc.id]
    })

    repos.wealthPlanner.upsertContributionLimit({
      category: 'cn_pension',
      name: 'Personal Pension Tax Quota',
      taxYear: 2026,
      currency: 'CNY',
      annualLimitMinor: 1_200_000,
      contributedMinor: 600_000
    })
    repos.wealthPlanner.upsertContributionLimit({
      category: 'us_ira',
      name: 'IRA Annual Quota',
      taxYear: 2026,
      currency: 'USD',
      annualLimitMinor: 700_000,
      contributedMinor: 350_000
    })

    repos.wealthPlanner.upsertSipPlan({
      accountId: brokerCn.id,
      assetId: hs300.id,
      amountMinor: toMinorUnits(3_000, 'CNY'),
      currency: 'CNY',
      frequency: 'monthly',
      dayOfPeriod: 11,
      nextRunDate: anchorDate,
      active: true,
      note: 'CSI 300 Monthly DCA'
    })
    repos.wealthPlanner.upsertSipPlan({
      accountId: brokerUs.id,
      assetId: aapl.id,
      amountMinor: toMinorUnits(500, 'USD'),
      currency: 'USD',
      frequency: 'monthly',
      dayOfPeriod: 15,
      nextRunDate: addUtcDays(anchorDate, 4),
      active: true,
      note: 'AAPL Monthly DCA'
    })

    repos.wealthPlanner.upsertDividendTaxRule({ scopeKind: 'market', scopeKey: 'US', withholdingBps: 1000 })
    repos.wealthPlanner.upsertDividendTaxRule({ scopeKind: 'market', scopeKey: 'HK', withholdingBps: 2000 })
    repos.wealthPlanner.upsertDividendTaxRule({ scopeKind: 'market', scopeKey: 'CN_A', withholdingBps: 0 })
    repos.wealthPlanner.upsertDividendTaxRule({ scopeKind: 'market', scopeKey: 'JP', withholdingBps: 1531 })

    const thread = repos.wealthPlanner.createCopilotThread({
      title: 'Portfolio Attribution Review',
      contextScope: 'investment'
    })
    repos.wealthPlanner.appendCopilotMessage({
      threadId: thread.id,
      role: 'user',
      content: 'Summarize my core equity holdings.'
    })
    repos.wealthPlanner.appendCopilotMessage({
      threadId: thread.id,
      role: 'assistant',
      content: 'Core positions include 510300.SH, AAPL, and 00700.HK.',
      citedSymbols: ['510300.SH', 'AAPL', '00700.HK']
    })

    engine.checkpoint('TRUNCATE')
    return {
      hs300AssetId: hs300.id,
      moutaiAssetId: moutai.id,
      aaplAssetId: aapl.id,
      tencentAssetId: tencent.id,
      homeAssetId: home.id,
      bankAccountId: bankAcc.id,
      brokerCnAccountId: brokerCn.id,
      brokerUsAccountId: brokerUs.id
    }
  } finally {
    engine.close()
  }
}
