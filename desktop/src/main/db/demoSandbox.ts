// Physically Isolated Demo Sandbox Mode (`gildstep-demo.sqlite`, docs/V1_4_CONTRACT.md Section C).
// - Uses strictly separate `<userData>/data/gildstep-demo.sqlite` (NEVER touches `gildstep.db`,
//   `backups/auto/`, sync outbox, or broker credentials).
// - Deterministic rich multi-market seed (`demo_seed_v1`): 5 accounts, US/CN/HK/OTC funds/cash,
//   1 upcoming mandatory reserve obligation, 185 days of continuous daily valuation snapshots +
//   cached benchmark series (`^GSPC`, `^NDX`, `000300.SH`), deterministic spot & historical FX,
//   6 TTM regular dividends + 2 future announced payouts, and 1 localized sample `ai_weekly_brief_v1`.
// - Clean exit closes connection and deletes `gildstep-demo.sqlite` (+ `-wal`/`-shm`/`-journal`).

import fs from 'node:fs'
import path from 'node:path'
import type { AppLocale } from '../../shared/i18n/types'
import { AI_WEEKLY_BRIEFS_META_KEY } from '../services/agent/weeklyBriefService'
import { buildDeterministicWeeklyBrief } from '../../shared/engine/weeklyBrief'
import { mergeAssetStrategyTagsIntoMetadata } from '../../shared/engine/strategyTags'
import { SqliteEngine, getSqliteCompanionPaths, type FolioStoragePaths } from './engine'
import { initializeFreshDatabase } from './migrations'
import { createRepositories } from './repositories'

export const DEMO_SANDBOX_DB_FILENAME = 'gildstep-demo.sqlite' as const

export interface DemoSandboxStatus {
  active: boolean
  profile: 'real' | 'demo'
  demoDbPath: string
  demoDbExists: boolean
  seedVersion: 'demo_seed_v1'
  syncBlocked: boolean
  brokerBlocked: boolean
  autoBackupSuspended: boolean
}

export function getDemoSandboxDbPath(paths: FolioStoragePaths): string {
  return path.join(paths.dataDir, DEMO_SANDBOX_DB_FILENAME)
}

export function deleteDemoSandboxFiles(paths: FolioStoragePaths): { deleted: boolean; remaining: string[] } {
  const dbPath = getDemoSandboxDbPath(paths)
  const companions = getSqliteCompanionPaths(dbPath)
  const targets = [companions.main, companions.wal, companions.shm, companions.journal]
  for (const filePath of targets) {
    try {
      if (fs.existsSync(filePath)) {
        fs.rmSync(filePath, { force: true, maxRetries: 5, retryDelay: 30 })
      }
    } catch {
      // Check remaining below
    }
  }
  const remaining = targets.filter((p) => fs.existsSync(p))
  return { deleted: remaining.length === 0, remaining }
}

function addDaysUtc(anchorIso: string, deltaDays: number): string {
  const [y, m, d] = anchorIso.split('-').map((v) => Number.parseInt(v, 10))
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return dt.toISOString().slice(0, 10)
}

/**
 * Creates a fresh, physically isolated `gildstep-demo.sqlite` seeded deterministically
 * per `docs/V1_4_CONTRACT.md` Section C.2 (`demo_seed_v1`).
 */
export function createAndSeedDemoSandboxEngine(
  paths: FolioStoragePaths,
  options: {
    locale?: AppLocale
    demoAnchorDate?: string
  } = {}
): SqliteEngine {
  const locale: 'zh-CN' | 'en' = options.locale === 'en' ? 'en' : 'zh-CN'
  const isEn = locale === 'en'
  const anchorDate = options.demoAnchorDate ?? new Date().toISOString().slice(0, 10)
  const anchorNowIso = `${anchorDate}T09:00:00.000Z`

  // Always start from a clean ephemeral demo DB
  deleteDemoSandboxFiles(paths)
  const demoDbPath = getDemoSandboxDbPath(paths)
  const engine = new SqliteEngine(demoDbPath)

  try {
    initializeFreshDatabase(engine, {
      profile: 'demo',
      baseCurrency: 'CNY',
      nowIso: anchorNowIso,
      seedDefaultGroups: true
    })

    const repos = createRepositories(engine, {
      nowProvider: () => new Date(anchorNowIso)
    })

    const defaultGroup = repos.portfolio.listGroups()[0]!

    // 1. Deterministic Spot & Historical FX Rates (USD/CNY, HKD/CNY, JPY/CNY)
    repos.portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: 7_240_000,
          source: 'demo_seed_v1',
          quoteAt: anchorNowIso,
          fetchedAt: anchorNowIso,
          manualOverrideMicros: null
        },
        {
          pair: 'HKD/CNY',
          rateMicros: 928_000,
          source: 'demo_seed_v1',
          quoteAt: anchorNowIso,
          fetchedAt: anchorNowIso,
          manualOverrideMicros: null
        },
        {
          pair: 'JPY/CNY',
          rateMicros: 48_200,
          source: 'demo_seed_v1',
          quoteAt: anchorNowIso,
          fetchedAt: anchorNowIso,
          manualOverrideMicros: null
        }
      ],
      anchorDate
    )

    const insertFxHist = engine.prepare(
      `INSERT OR REPLACE INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES (?, ?, ?, 'demo_seed_v1', ?, ?, 0)`
    )
    for (let dayOffset = -210; dayOffset <= 0; dayOffset += 1) {
      const dt = addDaysUtc(anchorDate, dayOffset)
      const wave = Math.sin(dayOffset / 19)
      const usdRate = Math.round(7_180_000 + (dayOffset + 210) * 280 + wave * 25_000)
      const hkdRate = Math.round(920_000 + (dayOffset + 210) * 38 + wave * 3_000)
      const jpyRate = Math.round(47_500 + wave * 900)
      const obs = `${dt}T08:00:00.000Z`
      insertFxHist.run('USD/CNY', dt, usdRate, obs, obs)
      insertFxHist.run('HKD/CNY', dt, hkdRate, obs, obs)
      insertFxHist.run('JPY/CNY', dt, jpyRate, obs, obs)
    }

    // 2. Five Demo Accounts (US, CN A-Share, HK, CN OTC Fund, Cash Reserve)
    const accUs = repos.portfolio.upsertAccount({
      name: isEn ? 'US Equities Broker (Demo)' : '美股券商账户 (演示)',
      institution: 'Demo US Broker',
      accountType: 'broker',
      defaultCurrency: 'USD',
      defaultTrackingMode: 'transactions_full',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const accCn = repos.portfolio.upsertAccount({
      name: isEn ? 'CN A-Share Broker (Demo)' : 'A股证券账户 (演示)',
      institution: 'Demo CN Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      defaultTrackingMode: 'transactions_full',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const accHk = repos.portfolio.upsertAccount({
      name: isEn ? 'HK Broker (Demo)' : '港股证券账户 (演示)',
      institution: 'Demo HK Broker',
      accountType: 'broker',
      defaultCurrency: 'HKD',
      defaultTrackingMode: 'transactions_full',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const accFund = repos.portfolio.upsertAccount({
      name: isEn ? 'CN OTC Fund Platform (Demo)' : '场外基金账户 (演示)',
      institution: 'Demo Fund Platform',
      accountType: 'fund_platform',
      defaultCurrency: 'CNY',
      defaultTrackingMode: 'transactions_full',
      isLiquidCash: false,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const accCash = repos.portfolio.upsertAccount({
      name: isEn ? 'Cash Reserve Wallet (Demo)' : '现金备用金钱包 (演示)',
      institution: 'Demo Bank',
      accountType: 'cash_wallet',
      defaultCurrency: 'CNY',
      defaultTrackingMode: 'transactions_full',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: defaultGroup.id
    })

    // 3. Initial Cash Deposits
    const startDate = addDaysUtc(anchorDate, -190)
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: accUs.id,
      cashAccountId: accUs.id,
      linkCashAccount: true,
      grossAmountMinor: 4_000_000, // $40,000
      currency: 'USD',
      txFxRateMicros: 7_180_000,
      note: isEn ? 'Demo initial USD funding' : '演示初始美元入金'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: accCn.id,
      cashAccountId: accCn.id,
      linkCashAccount: true,
      grossAmountMinor: 32_000_000, // ¥320,000
      currency: 'CNY',
      note: isEn ? 'Demo initial CNY brokerage funding' : '演示初始A股入金'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: accHk.id,
      cashAccountId: accHk.id,
      linkCashAccount: true,
      grossAmountMinor: 12_000_000, // HK$120,000
      currency: 'HKD',
      txFxRateMicros: 920_000,
      note: isEn ? 'Demo initial HKD funding' : '演示初始港股入金'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: accFund.id,
      cashAccountId: accFund.id,
      linkCashAccount: true,
      grossAmountMinor: 6_000_000, // ¥60,000
      currency: 'CNY',
      note: isEn ? 'Demo initial OTC fund funding' : '演示初始基金入金'
    })
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: startDate,
      accountId: accCash.id,
      cashAccountId: accCash.id,
      linkCashAccount: true,
      grossAmountMinor: 5_500_000, // ¥55,000
      currency: 'CNY',
      note: isEn ? 'Demo emergency cash reserve' : '演示流动备用金'
    })

    // 4. Multi-Market Holdings (AAPL, MSFT, VOO, 600519, 510300, 00700, 110011)
    const buyDate = addDaysUtc(anchorDate, -185)
    const assetsToCreate = [
      {
        accountId: accUs.id,
        symbol: 'AAPL',
        name: isEn ? 'Apple Inc.' : '苹果 (AAPL)',
        market: 'US' as const,
        assetClass: 'equity_us' as const,
        currency: 'USD' as const,
        priceUnit: 'share' as const,
        qtyScaled: 50_00000000,
        buyPriceScaled: 205_000000,
        curPriceScaled: 232_500000,
        grossMinor: 1_025_000,
        feeMinor: 199,
        fxBuy: 7_180_000,
        tags: ['core_long_term'],
        goal: 'retirement_fund'
      },
      {
        accountId: accUs.id,
        symbol: 'MSFT',
        name: isEn ? 'Microsoft Corp.' : '微软 (MSFT)',
        market: 'US' as const,
        assetClass: 'equity_us' as const,
        currency: 'USD' as const,
        priceUnit: 'share' as const,
        qtyScaled: 25_00000000,
        buyPriceScaled: 410_000000,
        curPriceScaled: 448_000000,
        grossMinor: 1_025_000,
        feeMinor: 199,
        fxBuy: 7_180_000,
        tags: ['core_long_term', 'satellite_theme'],
        goal: 'retirement_fund'
      },
      {
        accountId: accUs.id,
        symbol: 'VOO',
        name: isEn ? 'Vanguard S&P 500 ETF' : '标普500 ETF (VOO)',
        market: 'US' as const,
        assetClass: 'etf' as const,
        currency: 'USD' as const,
        priceUnit: 'share' as const,
        qtyScaled: 30_00000000,
        buyPriceScaled: 510_000000,
        curPriceScaled: 558_000000,
        grossMinor: 1_530_000,
        feeMinor: 100,
        fxBuy: 7_180_000,
        tags: ['core_long_term'],
        goal: 'education_fund'
      },
      {
        accountId: accCn.id,
        symbol: '600519',
        name: isEn ? 'Kweichow Moutai' : '贵州茅台',
        market: 'CN_A' as const,
        assetClass: 'equity_cn' as const,
        currency: 'CNY' as const,
        priceUnit: 'share' as const,
        qtyScaled: 100_00000000,
        buyPriceScaled: 1480_000000,
        curPriceScaled: 1568_000000,
        grossMinor: 14_800_000,
        feeMinor: 2200,
        fxBuy: 1_000_000,
        tags: ['core_long_term'],
        goal: 'retirement_fund'
      },
      {
        accountId: accCn.id,
        symbol: '510300',
        name: isEn ? 'CSI 300 ETF' : '沪深300ETF',
        market: 'CN_ETF' as const,
        assetClass: 'etf' as const,
        currency: 'CNY' as const,
        priceUnit: 'share' as const,
        qtyScaled: 30000_00000000,
        buyPriceScaled: 3_950000,
        curPriceScaled: 4_220000,
        grossMinor: 11_850_000,
        feeMinor: 1185,
        fxBuy: 1_000_000,
        tags: ['core_long_term'],
        goal: 'education_fund'
      },
      {
        accountId: accHk.id,
        symbol: '00700',
        name: isEn ? 'Tencent Holdings' : '腾讯控股',
        market: 'HK' as const,
        assetClass: 'equity_hk' as const,
        currency: 'HKD' as const,
        priceUnit: 'share' as const,
        qtyScaled: 200_00000000,
        buyPriceScaled: 385_000000,
        curPriceScaled: 428_000000,
        grossMinor: 7_700_000,
        feeMinor: 3200,
        fxBuy: 920_000,
        tags: ['satellite_theme'],
        goal: 'retirement_fund'
      },
      {
        accountId: accFund.id,
        symbol: '110011',
        name: isEn ? 'E Fund Small & Mid Cap' : '易方达中小盘混合',
        market: 'CN_OTC_FUND' as const,
        assetClass: 'mutual_fund' as const,
        currency: 'CNY' as const,
        priceUnit: 'unit_nav' as const,
        qtyScaled: 12000_00000000,
        buyPriceScaled: 4_000000,
        curPriceScaled: 4_350000,
        grossMinor: 4_800_000,
        feeMinor: 7200,
        fxBuy: 1_000_000,
        tags: ['satellite_theme'],
        goal: 'education_fund'
      }
    ]

    const createdAssetBySymbol = new Map<string, ReturnType<typeof repos.portfolio.upsertAsset>>()
    for (const item of assetsToCreate) {
      const asset = repos.portfolio.upsertAsset({
        symbol: item.symbol,
        name: item.name,
        market: item.market,
        assetClass: item.assetClass,
        currency: item.currency,
        priceUnit: item.priceUnit,
        quoteMode: 'manual',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: item.accountId,
        groupId: defaultGroup.id,
        metadataJson: mergeAssetStrategyTagsIntoMetadata(null, {
          strategyTags: item.tags,
          goalBucket: item.goal
        })
      })
      createdAssetBySymbol.set(item.symbol, asset)

      repos.portfolio.recordTrade({
        eventType: 'BUY',
        eventDate: buyDate,
        accountId: item.accountId,
        assetId: asset.id,
        cashAccountId: item.accountId,
        linkCashAccount: true,
        quantityScaled: item.qtyScaled,
        unitPriceScaled: item.buyPriceScaled,
        grossAmountMinor: item.grossMinor,
        feeMinor: item.feeMinor,
        currency: item.currency,
        txFxRateMicros: item.fxBuy,
        note: isEn ? 'Demo seed opening trade' : '演示持仓建仓'
      })

      repos.portfolio.saveQuotesBatch([
        {
          assetId: asset.id,
          officialPriceScaled: item.curPriceScaled,
          prevCloseScaled: item.buyPriceScaled,
          changeBps: null,
          currency: item.currency,
          priceUnit: item.priceUnit,
          quoteAt: anchorNowIso,
          fetchedAt: anchorNowIso,
          navDate: anchorDate,
          source: 'demo_seed_v1',
          priceType: 'close',
          isStale: false,
          manualOverridePriceScaled: null,
          manualOverrideAt: null
        }
      ])
    }

    // 5. 6 TTM Regular Dividend Receipts + 2 Future Announced Payouts
    const aapl = createdAssetBySymbol.get('AAPL')!
    const msft = createdAssetBySymbol.get('MSFT')!
    const voo = createdAssetBySymbol.get('VOO')!
    const moutai = createdAssetBySymbol.get('600519')!
    const tencent = createdAssetBySymbol.get('00700')!

    const dividendSeeds = [
      { asset: aapl, accId: accUs.id, daysAgo: 150, gross: 1250, tax: 125, ccy: 'USD' as const, fx: 7_200_000 },
      { asset: aapl, accId: accUs.id, daysAgo: 60, gross: 1300, tax: 130, ccy: 'USD' as const, fx: 7_230_000 },
      { asset: msft, accId: accUs.id, daysAgo: 120, gross: 2075, tax: 208, ccy: 'USD' as const, fx: 7_210_000 },
      { asset: voo, accId: accUs.id, daysAgo: 95, gross: 5100, tax: 510, ccy: 'USD' as const, fx: 7_220_000 },
      { asset: moutai, accId: accCn.id, daysAgo: 75, gross: 238820, tax: 0, ccy: 'CNY' as const, fx: 1_000_000 },
      { asset: tencent, accId: accHk.id, daysAgo: 110, gross: 68000, tax: 13600, ccy: 'HKD' as const, fx: 925_000 }
    ]
    for (const d of dividendSeeds) {
      repos.portfolio.recordTrade({
        eventType: 'DIVIDEND',
        eventDate: addDaysUtc(anchorDate, -d.daysAgo),
        accountId: d.accId,
        assetId: d.asset.id,
        cashAccountId: d.accId,
        linkCashAccount: true,
        grossAmountMinor: d.gross,
        taxMinor: d.tax,
        currency: d.ccy,
        txFxRateMicros: d.fx,
        note: isEn ? 'Demo regular dividend' : '演示常规现金分红'
      })
    }

    const insertAnn = engine.prepare(
      `INSERT INTO income_announcements (
        id, asset_id, kind, ex_date, pay_date, currency, per_unit_gross_scaled,
        estimated_total_gross_minor, is_special, source, note, created_at
      ) VALUES (?, ?, 'dividend', ?, ?, ?, ?, ?, 0, 'demo_seed_v1', ?, ?)`
    )
    insertAnn.run(
      'demo-ann-voo-1',
      voo.id,
      addDaysUtc(anchorDate, 20),
      addDaysUtc(anchorDate, 30),
      'USD',
      1_750_000,
      5_250,
      isEn ? 'Demo announced VOO quarterly dividend' : '演示已公告 VOO 季度分红',
      anchorNowIso
    )
    insertAnn.run(
      'demo-ann-aapl-1',
      aapl.id,
      addDaysUtc(anchorDate, 45),
      addDaysUtc(anchorDate, 55),
      'USD',
      260_000,
      1_300,
      isEn ? 'Demo announced AAPL quarterly dividend' : '演示已公告 AAPL 季度分红',
      anchorNowIso
    )

    // 6. 1 Upcoming Mandatory Reserve Obligation (for Investable Cash & What-If Shortfall demo)
    const dueDate = addDaysUtc(anchorDate, 12)
    const dayOfMonth = Number.parseInt(dueDate.slice(8, 10), 10)
    repos.obligations.upsertRecurringObligation({
      name: isEn ? 'Quarterly Property & Insurance Reserve' : '季度房租与保险刚性预留',
      kind: 'other_mandatory',
      linkedCashAccountId: accCash.id,
      amountMinor: 3_500_000, // ¥35,000
      currency: 'CNY',
      dayOfMonth,
      repayMode: 'manual',
      remindDays: [7, 3, 1, 0],
      remindTimeHhmm: '09:00',
      active: true
    })
    repos.obligations.ensureMonthlyInstances(anchorDate)

    // 7. 185 Days of Continuous Unbroken Daily Portfolio Snapshots + Cached Benchmarks (^GSPC, ^NDX, 000300.SH)
    const insertSnap = engine.prepare(
      `INSERT OR REPLACE INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version, valuation_as_of,
        total_assets_minor, total_liabilities_minor, net_worth_minor, bod_external_cashflow_minor,
        nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES (?, ?, 'ALL', ?, 'CNY', 1, ?, ?, 0, ?, 0, ?, 0, NULL)`
    )
    const insertBmPt = engine.prepare(
      `INSERT OR REPLACE INTO benchmark_points (
        benchmark_id, point_date, value_scaled, currency, source, is_manual, first_available_at
      ) VALUES (?, ?, ?, ?, 'demo_seed_v1', 0, ?)`
    )

    const basePortfolioMinor = 82_000_000 // ¥820,000 starting equity
    let nav = 1.0
    for (let i = 0; i <= 185; i += 1) {
      const dt = addDaysUtc(anchorDate, i - 185)
      const drift = 0.00048
      const cycle = Math.sin(i / 11) * 0.0045 + Math.cos(i / 23) * 0.0025
      if (i > 0) {
        nav = nav * (1 + drift + cycle)
      }
      const nw = Math.round(basePortfolioMinor * nav)
      const navMicros = Math.round(nav * 1_000_000)
      const valAt = `${dt}T16:00:00.000Z`
      insertSnap.run(`demo-snap-nw-${dt}`, 'net_worth', dt, valAt, nw, nw, navMicros)
      insertSnap.run(`demo-snap-inv-${dt}`, 'investment', dt, valAt, nw - 5_500_000, nw - 5_500_000, navMicros)

      // Benchmarks: bm-sp500 (^GSPC), bm-ndx100 (^NDX), bm-csi300 (000300.SH)
      const spClose = Math.round((5600 + i * 2.1 + Math.sin(i / 9) * 85) * 1_000_000)
      const ndxClose = Math.round((19800 + i * 9.8 + Math.sin(i / 8) * 360) * 1_000_000)
      const csiClose = Math.round((3850 + i * 1.4 + Math.cos(i / 12) * 75) * 1_000_000)
      insertBmPt.run('bm-sp500', dt, spClose, 'USD', valAt)
      insertBmPt.run('bm-ndx100', dt, ndxClose, 'USD', valAt)
      insertBmPt.run('bm-csi300', dt, csiClose, 'CNY', valAt)
    }

    // 8. Pre-generated localized sample AI Weekly Brief (`ai_weekly_brief_v1`)
    const sampleBrief = buildDeterministicWeeklyBrief({
      nowIso: anchorNowIso,
      locale,
      sourceDevice: isEn ? 'Demo Sandbox' : '演示沙盒',
      auditIssues: [],
      rebalanceDriftMaxBps: 360,
      topDriftedBucketLabel: isEn ? 'US Equities' : '美股成长',
      upcomingEarnings: [
        { symbol: 'AAPL', reportDate: addDaysUtc(anchorDate, 4), companyName: 'Apple Inc.' },
        { symbol: 'MSFT', reportDate: addDaysUtc(anchorDate, 6), companyName: 'Microsoft Corp.' }
      ],
      cumulativeTwrBps: Math.round((nav - 1) * 10_000),
      hasCashShortfall: false
    })
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      AI_WEEKLY_BRIEFS_META_KEY,
      JSON.stringify([sampleBrief]),
      anchorNowIso
    )

    return engine
  } catch (err) {
    if (engine.isOpen()) engine.close()
    deleteDemoSandboxFiles(paths)
    throw err
  }
}
