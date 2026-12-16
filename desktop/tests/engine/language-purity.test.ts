import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import {
  initializeFreshDatabase,
  runMigrationsIfNeededSync
} from '../../src/main/db/migrations'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import {
  CANONICAL_US_STOCK_NAMES,
  containsHanCharacters,
  lookupCanonicalUsStockName,
  protectUsStockNamesForTranslation,
  resolveCanonicalDisplayName,
  restoreProtectedUsStockNames
} from '../../src/shared/engine/usStockNamePolicy'
import {
  detectTextLanguage,
  hashTranslationKey,
  hashTranslationSource,
  needsTranslation,
  translateEastmoneyQuotaStatus,
  translateSec8kItemLabel,
  translateStructuredCatalystTitle
} from '../../src/shared/engine/realtimeTranslatorCore'
import {
  CURATED_MULTI_MARKET_SEED_CATALOG,
  findFundsByHolding,
  mergeLocalAndRemoteSearchResults,
  searchMultiMarketCatalog
} from '../../src/shared/engine/instrumentSearch'
import {
  BUILTIN_INSTRUMENT_CATALOG,
  resolveInstrumentQueryPure
} from '../../src/shared/engine/nameToCodeResolver'
import {
  COMMON_QUICK_ADD_INSTRUMENTS,
  searchQuickAddInstruments
} from '../../src/shared/engine/pinyinSearch'
import {
  BUILTIN_QUANT_ETF_UNIVERSE,
  getLocalizedBuiltinQuantEtfName
} from '../../src/shared/engine/quantLabShared'
import {
  BUILTIN_L4_SECTOR_UNIVERSE,
  getLocalizedL4SectorName,
  runControlledScreeningFunnelPure
} from '../../src/shared/engine/screeningFunnel'
import {
  getBuiltin13fFilers,
  getBuiltinIntelFeeds,
  getIntelDisclaimer
} from '../../src/shared/engine/intel'
import {
  BUILTIN_TAXONOMY_DIMENSIONS,
  BUILTIN_TAXONOMY_NODES,
  computeSingleDimensionRebalance,
  computeTaxonomyBreakdown,
  getBuiltinTaxonomyDimensions,
  getBuiltinTaxonomyNodes
} from '../../src/shared/engine/taxonomy'
import { buildShortTermSentimentSnapshotPure } from '../../src/shared/engine/shortTermSentiment'
import { computeTradingBehaviorReviewPure } from '../../src/shared/engine/tradingBehavior'
import { runCustomStrategyBacktestPure } from '../../src/shared/engine/quantLabCustomBacktest'
import {
  computeEtfDualMomentumRotationPure,
  runMultiFactorScreenerPure
} from '../../src/shared/engine/quantLabScreener'
import { evaluateCustomStrategiesPure } from '../../src/shared/engine/strategyRegistryEvaluator'
import { PRICE_SCALE } from '../../src/shared/engine/money'
import { getAppLocale, setAppLocale } from '../../src/shared/i18n'
import {
  DEFAULT_APP_SETTINGS,
  getIntelDisclaimerText,
  INTEL_DISCLAIMER_TEXT_EN,
  type CustomStrategyDefinition,
  type OhlcvBarRecord
} from '../../src/shared/types/domain'
import {
  getBrokerPriceHistorySchema,
  translateIntelItemsSchema,
  updateBrokerReadOnlyLockSchema,
  updateSettingsSchema
} from '../../src/shared/schemas/ipc'

const HAN_RE = /\p{Script=Han}/u

function makeSyntheticBars(symbol: string, market: 'US' | 'CN_A', count: number): OhlcvBarRecord[] {
  const bars: OhlcvBarRecord[] = []
  const start = new Date('2025-01-02T00:00:00Z')
  let price = 100
  for (let i = 0; i < count; i += 1) {
    const d = new Date(start.getTime() + i * 86_400_000)
    const barDate = d.toISOString().slice(0, 10)
    const drift = i % 7 === 0 ? -0.6 : 0.45
    const open = Math.max(10, price)
    const close = Math.max(10, price + drift)
    const high = Math.max(open, close) + 1.2
    const low = Math.max(5, Math.min(open, close) - 1.0)
    price = close
    bars.push({
      symbol,
      market,
      adjMode: 'qfq',
      barDate,
      openScaled: Math.round(open * PRICE_SCALE),
      highScaled: Math.round(high * PRICE_SCALE),
      lowScaled: Math.round(low * PRICE_SCALE),
      closeScaled: Math.round(close * PRICE_SCALE),
      adjCloseScaled: Math.round(close * PRICE_SCALE),
      volume: 1_000_000 + i * 10_000,
      turnoverMinor: 100_000_000,
      currency: market === 'US' ? 'USD' : 'CNY',
      source: 'test_fixture',
      fetchedAt: '2026-01-01T00:00:00Z',
      barStatus: 'confirmed'
    })
  }
  return bars
}

describe('Round 2 Language Purity, Authentic US Stock Naming & Translator Core', () => {
  it('Rule #2: enforces authentic official English names on ALL US stocks & ETFs across every shared catalog', () => {
    const usSeeds = CURATED_MULTI_MARKET_SEED_CATALOG.filter((s) => s.market === 'US')
    expect(usSeeds.length).toBeGreaterThanOrEqual(18)
    for (const s of usSeeds) {
      expect(HAN_RE.test(s.name), `instrumentSearch US seed ${s.symbol} name=${s.name}`).toBe(false)
      expect(HAN_RE.test(s.englishName), `instrumentSearch US seed ${s.symbol} englishName=${s.englishName}`).toBe(false)
    }

    const usResolver = BUILTIN_INSTRUMENT_CATALOG.filter((s) => s.market === 'US')
    expect(usResolver.length).toBeGreaterThanOrEqual(35)
    for (const s of usResolver) {
      expect(HAN_RE.test(s.name), `nameToCodeResolver US ${s.symbol} name=${s.name}`).toBe(false)
      expect(HAN_RE.test(s.nameEn), `nameToCodeResolver US ${s.symbol} nameEn=${s.nameEn}`).toBe(false)
    }

    const usQuickAdd = COMMON_QUICK_ADD_INSTRUMENTS.filter((s) => s.market === 'US')
    expect(usQuickAdd.length).toBeGreaterThanOrEqual(5)
    for (const s of usQuickAdd) {
      expect(HAN_RE.test(s.name), `pinyinSearch US ${s.symbol} name=${s.name}`).toBe(false)
      expect(HAN_RE.test(s.nameEn), `pinyinSearch US ${s.symbol} nameEn=${s.nameEn}`).toBe(false)
    }

    const usQuantEtfs = BUILTIN_QUANT_ETF_UNIVERSE.filter((s) => s.market === 'US')
    expect(usQuantEtfs.length).toBeGreaterThanOrEqual(5)
    for (const s of usQuantEtfs) {
      expect(HAN_RE.test(s.nameZh), `quantLabShared US ${s.symbol} nameZh=${s.nameZh}`).toBe(false)
      expect(HAN_RE.test(getLocalizedBuiltinQuantEtfName(s, 'zh-CN'))).toBe(false)
      expect(HAN_RE.test(getLocalizedBuiltinQuantEtfName(s, 'en'))).toBe(false)
    }

    const usL4 = BUILTIN_L4_SECTOR_UNIVERSE.filter((s) => s.market === 'US')
    expect(usL4.length).toBe(40)
    for (const s of usL4) {
      expect(HAN_RE.test(s.nameZh), `screeningFunnel US ${s.symbol} nameZh=${s.nameZh}`).toBe(false)
      expect(HAN_RE.test(s.name), `screeningFunnel US ${s.symbol} name=${s.name}`).toBe(false)
      expect(HAN_RE.test(getLocalizedL4SectorName(s, 'zh-CN'))).toBe(false)
      expect(HAN_RE.test(getLocalizedL4SectorName(s, 'en'))).toBe(false)
    }
  })

  it('Rule #2: Chinese & pinyin searches STILL resolve US stocks while returning authentic English names', () => {
    // instrumentSearch.ts
    for (const q of ['英伟达', 'ywd', 'yingweida']) {
      const hits = searchMultiMarketCatalog(q, { locale: 'zh-CN' })
      expect(hits[0]?.symbol, `query=${q}`).toBe('NVDA')
      expect(hits[0]?.name).toBe('NVIDIA Corp.')
      expect(HAN_RE.test(hits[0]?.name ?? '')).toBe(false)
    }
    const appleZh = searchMultiMarketCatalog('苹果', { locale: 'zh-CN' })
    expect(appleZh[0]?.symbol).toBe('AAPL')
    expect(appleZh[0]?.name).toBe('Apple Inc.')

    // Non-US in EN mode returns English with zero Han
    const moutaiEn = searchMultiMarketCatalog('600519', { locale: 'en' })
    expect(moutaiEn[0]?.name).toBe('Kweichow Moutai')
    expect(HAN_RE.test(moutaiEn[0]?.name ?? '')).toBe(false)

    // findFundsByHolding('英伟达') still finds NVDA-holding ETFs/funds
    const nvdaFunds = findFundsByHolding('英伟达')
    expect(nvdaFunds.some((f) => f.symbol === 'QQQ')).toBe(true)
    expect(nvdaFunds.some((f) => f.symbol === 'SMH')).toBe(true)

    // mergeLocalAndRemoteSearchResults sanitizes Chinese-named US remote hits (e.g. EastMoney)
    const merged = mergeLocalAndRemoteSearchResults(
      [],
      [
        {
          symbol: 'NVDA',
          name: '英伟达',
          market: 'US',
          exchange: 'NASDAQ',
          assetClass: 'equity_us',
          currency: 'USD',
          identityKey: 'US:NASDAQ:stock:NVDA',
          score: 800,
          source: 'remote_online',
          themes: [],
          topHoldings: []
        }
      ],
      10,
      'zh-CN'
    )
    expect(merged[0]?.name).toBe('NVIDIA Corp.')
    expect(HAN_RE.test(merged[0]?.name ?? '')).toBe(false)

    // nameToCodeResolver.ts
    const resolvedNvda = resolveInstrumentQueryPure({ query: '英伟达', locale: 'zh-CN' })
    expect(resolvedNvda[0]?.symbol).toBe('NVDA')
    expect(resolvedNvda[0]?.name).toBe('NVIDIA Corp.')
    const resolvedMoutaiEn = resolveInstrumentQueryPure({ query: '茅台', locale: 'en' })
    expect(resolvedMoutaiEn[0]?.symbol).toBe('600519')
    expect(resolvedMoutaiEn[0]?.name).toBe('Kweichow Moutai')
    expect(HAN_RE.test(resolvedMoutaiEn[0]?.name ?? '')).toBe(false)

    // pinyinSearch.ts quick-add search
    const qaNvda = searchQuickAddInstruments('英伟达', 6, 'zh-CN')
    expect(qaNvda.some((i) => i.symbol === 'NVDA' && i.name === 'NVIDIA Corp.')).toBe(true)
    const qaPg = searchQuickAddInstruments('pg', 6, 'zh-CN')
    expect(qaPg.some((i) => i.symbol === 'AAPL' && i.name === 'Apple Inc.')).toBe(true)
    const qaMoutaiEn = searchQuickAddInstruments('gzmt', 6, 'en')
    expect(qaMoutaiEn[0]?.symbol).toBe('600519')
    expect(HAN_RE.test(qaMoutaiEn[0]?.name ?? '')).toBe(false)
  })

  it('protects US stock names & tickers verbatim during bidirectional translation', () => {
    expect(lookupCanonicalUsStockName('AAPL')).toBe('Apple Inc.')
    expect(lookupCanonicalUsStockName('BRK-B')).toBe('Berkshire Hathaway B')
    expect(CANONICAL_US_STOCK_NAMES.QQQ).toBe('Invesco QQQ Trust')
    expect(containsHanCharacters('英伟达')).toBe(true)
    expect(containsHanCharacters('NVIDIA Corp.')).toBe(false)

    expect(
      resolveCanonicalDisplayName({
        symbol: 'AAPL',
        market: 'US',
        nameZh: '苹果公司',
        rawName: '苹果',
        locale: 'zh-CN'
      })
    ).toBe('Apple Inc.')

    const src = 'NVIDIA Corp. (NVDA) and Apple Inc. (AAPL) lead Invesco QQQ Trust higher.'
    const { protectedText, tokens } = protectUsStockNamesForTranslation(src)
    expect(protectedText).not.toContain('NVIDIA')
    expect(protectedText).not.toContain('Apple')
    expect(protectedText).not.toContain('Invesco QQQ Trust')
    expect(Object.keys(tokens).length).toBeGreaterThanOrEqual(4)

    // Simulate machine translation perturbing token spacing & casing
    const simulatedMt = protectedText
      .replace('__GSUS0__', '__ gsus 0 __')
      .replace('__GSUS1__', '__gsus1__')
      .replace('and', '与')
      .replace('lead', '领涨')
      .replace('higher.', '走高。')
    const restored = restoreProtectedUsStockNames(simulatedMt, tokens)
    expect(restored).toContain('NVIDIA Corp.')
    expect(restored).toContain('NVDA')
    expect(restored).toContain('Apple Inc.')
    expect(restored).toContain('AAPL')
    expect(restored).toContain('Invesco QQQ Trust')
  })

  it('runs L1 offline real-time translator core cleanly in both zh-CN and en', () => {
    expect(detectTextLanguage('NVIDIA Corp. reports strong Q4 earnings')).toBe('en')
    expect(detectTextLanguage('贵州茅台发布年度业绩快报')).toBe('zh')
    expect(detectTextLanguage('12345.67%')).toBe('other')
    expect(needsTranslation('Apple Inc. beats quarterly revenue expectations', 'zh-CN')).toBe(true)
    expect(needsTranslation('贵州茅台发布公告', 'zh-CN')).toBe(false)
    expect(needsTranslation('贵州茅台发布公告', 'en')).toBe(true)

    // SEC 8-K item labels
    expect(translateSec8kItemLabel('2.02', 'zh-CN')).toContain('经营业绩')
    expect(HAN_RE.test(translateSec8kItemLabel('2.02', 'en'))).toBe(false)
    expect(translateSec8kItemLabel('5.02', 'en')).toContain('Directors')

    // EastMoney QDII quota status
    const enQuota = translateEastmoneyQuotaStatus('暂停大额申购', 'en')
    expect(enQuota).toBe('Limited Subscription')
    expect(HAN_RE.test(enQuota)).toBe(false)

    // Structured SEC Form & catalyst titles preserve US stock names verbatim
    const zh8k = translateStructuredCatalystTitle('NVDA Form 8-K (Item 2.02, 7.01)', 'zh-CN')
    expect(zh8k).toContain('NVDA')
    expect(zh8k).toContain('经营业绩')
    expect(zh8k).not.toContain('英伟达')

    const en8k = translateStructuredCatalystTitle('AAPL 季度现金分红', 'en')
    expect(en8k).toBeTruthy()
    expect(en8k!).toContain('AAPL')
    expect(HAN_RE.test(en8k!)).toBe(false)

    // Deterministic source & locale-scoped cache hashes
    const h1 = hashTranslationSource('Apple Inc. Q4 earnings')
    const h2 = hashTranslationSource('Apple Inc. Q4 earnings')
    expect(h1).toBe(h2)
    expect(h1).toHaveLength(32)
    expect(hashTranslationKey('Apple Inc. Q4 earnings', 'zh-CN')).not.toBe(
      hashTranslationKey('Apple Inc. Q4 earnings', 'en')
    )
  })

  it('emits ZERO Han characters across shared engines when locale === "en"', () => {
    // Intel & disclaimer
    const enFeeds = getBuiltinIntelFeeds('en')
    const en13f = getBuiltin13fFilers('en')
    expect(HAN_RE.test(JSON.stringify(enFeeds))).toBe(false)
    expect(HAN_RE.test(JSON.stringify(en13f))).toBe(false)
    expect(HAN_RE.test(getIntelDisclaimer('en'))).toBe(false)
    expect(getIntelDisclaimerText('en')).toBe(INTEL_DISCLAIMER_TEXT_EN)
    expect(HAN_RE.test(INTEL_DISCLAIMER_TEXT_EN)).toBe(false)
    // zh-CN localizes Berkshire 13F filer cleanly
    const zh13f = getBuiltin13fFilers('zh-CN')
    expect(zh13f.find((f) => f.id === 'kol-13f-berkshire')?.name).toBe('伯克希尔·哈撒韦（沃伦·巴菲特）')

    // Taxonomy dimensions, nodes, breakdown & rebalance
    const enDims = getBuiltinTaxonomyDimensions('en')
    const enNodes = getBuiltinTaxonomyNodes('en')
    expect(HAN_RE.test(JSON.stringify(enDims))).toBe(false)
    expect(HAN_RE.test(JSON.stringify(enNodes))).toBe(false)
    const breakdownEn = computeTaxonomyBreakdown({
      dimension: BUILTIN_TAXONOMY_DIMENSIONS[0],
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments: [],
      positions: [],
      asOfDate: '2026-06-01',
      unassignedCashBaseMinor: 100_000,
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(breakdownEn))).toBe(false)
    const rebalanceEn = computeSingleDimensionRebalance({
      dimension: BUILTIN_TAXONOMY_DIMENSIONS[0],
      nodes: BUILTIN_TAXONOMY_NODES,
      assignments: [],
      positions: [],
      targetWeightsBps: { 'node-fb-growth': 10_000 },
      fundingMode: 'portfolio_cash',
      deployableCashBaseMinor: 0,
      baseCurrency: 'USD',
      asOfDate: '2026-06-01',
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(rebalanceEn))).toBe(false)

    // Short-term sentiment
    const sentimentEn = buildShortTermSentimentSnapshotPure({
      tradeDate: '2026-06-01',
      limitUpStocks: [],
      brokenBoardStocks: [],
      limitDownCount: 0,
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(sentimentEn))).toBe(false)

    // Trading behavior review
    const behaviorEn = computeTradingBehaviorReviewPure(
      {
        asOfDate: '2026-06-01',
        scope: 'investment',
        baseCurrency: 'USD',
        trades: [],
        ohlcvBarsByKey: new Map(),
        priceObservationsByInstrumentId: new Map()
      },
      'en'
    )
    expect(HAN_RE.test(JSON.stringify(behaviorEn))).toBe(false)

    // Quant Lab Screener, ETF Dual Momentum, Custom Backtest, Strategy Evaluator, Screening Funnel
    const bars = makeSyntheticBars('NVDA', 'US', 90)
    const customStrategy: CustomStrategyDefinition = {
      strategyId: 'custom-en-purity-test',
      nameZh: '测试均线策略',
      nameEn: 'Test Moving Average Strategy',
      descriptionZh: '收盘价站上 20 日均线测试策略',
      descriptionEn: 'Close above 20-day moving average test strategy',
      category: 'trend',
      enabled: true,
      minBars: 30,
      ruleCombinator: 'all',
      requiresFundamentals: false,
      rules: [{ metric: 'close', operator: 'gt', compareMetric: 'ma20', weight: 100 }],
      invalidationZh: '跌破均线失效',
      invalidationEn: 'Invalidated on close below MA20'
    }

    const backtestEn = runCustomStrategyBacktestPure({
      strategy: customStrategy,
      symbol: 'NVDA',
      market: 'US',
      bars,
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(backtestEn))).toBe(false)

    const evalEn = evaluateCustomStrategiesPure([customStrategy], {
      symbol: 'NVDA',
      market: 'US',
      bars,
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(evalEn))).toBe(false)

    const screenerEn = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries: [{ symbol: 'NVDA', market: 'US', name: 'NVIDIA Corp.', sourceBucket: 'builtin_etf', bars }],
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(screenerEn))).toBe(false)

    const rotationEn = computeEtfDualMomentumRotationPure({
      entries: [{ symbol: 'QQQ', market: 'US', name: 'Invesco QQQ Trust', bars }],
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(rotationEn))).toBe(false)

    const funnelEn = runControlledScreeningFunnelPure({
      entries: [
        {
          symbol: 'NVDA',
          market: 'US',
          name: 'NVIDIA Corp.',
          tier: 'L4_cn_us_sectors',
          bars
        }
      ],
      locale: 'en'
    })
    expect(HAN_RE.test(JSON.stringify(funnelEn))).toBe(false)
  })

  it('persists Round 2 settings (Order Limit = 0 default), realtime_translation_cache table, Zod schemas, and EN repo helper defaults', () => {
    expect(DEFAULT_APP_SETTINGS.realtimeTranslationEnabled).toBe(true)
    expect(DEFAULT_APP_SETTINGS.usMarketDataSource).toBe('public')
    expect(DEFAULT_APP_SETTINGS.brokerReadOnlyLock).toBe(true)

    expect(
      updateSettingsSchema.safeParse({
        realtimeTranslationEnabled: false,
        usMarketDataSource: 'schwab',
        brokerReadOnlyLock: true
      }).success
    ).toBe(true)
    expect(updateSettingsSchema.safeParse({ usMarketDataSource: 'unknown' }).success).toBe(false)
    expect(
      getBrokerPriceHistorySchema.safeParse({
        provider: 'schwab',
        symbol: 'NVDA',
        interval: '15m'
      }).success
    ).toBe(true)
    expect(
      getBrokerPriceHistorySchema.safeParse({
        provider: 'schwab',
        symbol: 'NVDA',
        interval: '7m'
      }).success
    ).toBe(false)
    expect(
      updateBrokerReadOnlyLockSchema.safeParse({
        readOnlyLock: false,
        confirmPhrase: 'UNLOCK LIVE ORDERS'
      }).success
    ).toBe(true)
    expect(
      translateIntelItemsSchema.safeParse({
        targetLocale: 'zh-CN',
        items: [{ id: '1', title: 'NVIDIA Corp. beats Q4 estimates' }]
      }).success
    ).toBe(true)

    const engine = new SqliteEngine(':memory:')
    const prevLocale = getAppLocale()
    try {
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'USD' })
      const tableCheck = engine.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'realtime_translation_cache'"
      )
      expect(tableCheck?.name).toBe('realtime_translation_cache')

      // Idempotent migration repair if existing v1 DB missed the cache table
      engine.exec('DROP TABLE realtime_translation_cache')
      runMigrationsIfNeededSync(engine, {
        preMigrationDir: os.tmpdir()
      })
      const recreated = engine.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'realtime_translation_cache'"
      )
      expect(recreated?.name).toBe('realtime_translation_cache')

      // Insert & read cache row
      engine.run(
        `INSERT INTO realtime_translation_cache (cache_key, source_hash, target_locale, translated_text, provider, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        'k1',
        'h1',
        'zh-CN',
        'NVIDIA Corp. 发布季度业绩',
        'l1_offline',
        '2026-12-16T00:00:00.000Z'
      )
      const cached = engine.get<{ translated_text: string }>(
        'SELECT translated_text FROM realtime_translation_cache WHERE cache_key = ?',
        'k1'
      )
      expect(cached?.translated_text).toBe('NVIDIA Corp. 发布季度业绩')

      const repo = new PortfolioRepository(engine)
      const initial = repo.getSettings()
      expect(initial.realtimeTranslationEnabled).toBe(true)
      expect(initial.usMarketDataSource).toBe('public')
      expect(initial.brokerReadOnlyLock).toBe(true)

      const updated = repo.updateSettings({
        realtimeTranslationEnabled: false,
        usMarketDataSource: 'ibkr',
        brokerReadOnlyLock: false
      })
      expect(updated.realtimeTranslationEnabled).toBe(false)
      expect(updated.usMarketDataSource).toBe('ibkr')
      expect(updated.brokerReadOnlyLock).toBe(false)

      // Verify repo helpers produce 0 Han in EN locale
      setAppLocale('en')
      const bm = repo.createBlendBenchmark({
        name: 'Global 60/40',
        currency: 'USD',
        rebalanceFreq: 'monthly',
        components: [
          { benchmarkId: 'bm-sp500', weightBps: 6000 },
          { benchmarkId: 'bm-gold-intl', weightBps: 4000 }
        ]
      })
      expect(HAN_RE.test(bm.licenseNote ?? '')).toBe(false)

      const kol = repo.importCustomKolPortfolio({
        name: 'Quality US Leaders',
        holdings: [{ symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US', weightBps: 10_000 }]
      })
      expect(HAN_RE.test(kol.weightScopeNote ?? '')).toBe(false)

      // Quick check-in default note in EN mode
      const groups = repo.listGroups()
      const acc = repo.upsertAccount({
        name: 'US Cash',
        accountType: 'bank',
        institution: 'Local Bank',
        defaultCurrency: 'USD',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: groups[0].id
      })
      const draft = repo.getQuickCheckinDraft('2026-06-01')
      const checkinRes = repo.commitQuickCheckinBatch({
        asOfDate: '2026-06-01',
        idempotencyKey: 'en-checkin-test',
        expectedGeneration: draft.baseGeneration,
        takeSnapshotAfter: false,
        calibrationUpdates: [],
        cashUpdates: [
          {
            accountId: acc.id,
            currency: 'USD',
            observedTotalMinor: 500_000,
            frozenBalanceMinor: 0,
            expectedPriorTotalMinor: 0,
            expectedPriorFrozenMinor: 0,
            unchanged: false
          }
        ],
        cardUpdates: []
      })
      expect(checkinRes.createdEventIds.length).toBeGreaterThan(0)
      const evRow = engine.get<{ note: string | null }>(
        'SELECT note FROM ledger_events WHERE id = ?',
        checkinRes.createdEventIds[0]
      )
      expect(evRow?.note).toBeTruthy()
      expect(HAN_RE.test(evRow?.note ?? '')).toBe(false)
    } finally {
      setAppLocale(prevLocale)
      engine.close()
    }
  })
})
