import { describe, expect, it } from 'vitest'
import { toScaledPrice } from '../src/shared/engine/money'
import {
  BUILTIN_QUANT_ETF_UNIVERSE,
  runMultiFactorScreenerPure,
  type QuantScreenerEntryInput
} from '../src/shared/engine/quantLab'
import {
  BUILTIN_L4_SECTOR_UNIVERSE,
  findBuiltinL4SectorDefinition,
  getLocalizedL4SectorName,
  getScreeningUniversePrewarmTargets,
  runControlledScreeningFunnelPure
} from '../src/shared/engine/screeningFunnel'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  DECLARATIVE_STRATEGY_IDS,
  MAX_CUSTOM_STRATEGY_DOC_BYTES,
  customStrategyDefinitionSchema,
  evaluateCustomStrategiesPure,
  mergeCustomStrategies,
  parseCustomStrategyDocument,
  serializeStrategiesToJson,
  serializeStrategiesToYaml,
  type CustomStrategyDefinition
} from '../src/shared/engine/strategyRegistry'
import type {
  CurrencyCode,
  FundamentalsSnapshotRecord,
  Market,
  OhlcvBarRecord
} from '../src/shared/types/domain'

const EMOJI_RE = /\p{Extended_Pictographic}/u
const HAN_RE = /[\u4E00-\u9FFF]/

function makeWeekdayDates(count: number, startIso = '2026-01-05'): string[] {
  const [y, m, d] = startIso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const out: string[] = []
  while (out.length < count) {
    const dow = dt.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      out.push(dt.toISOString().slice(0, 10))
    }
    dt.setUTCDate(dt.getUTCDate() + 1)
  }
  return out
}

function makeBars(
  closes: readonly number[],
  opts: {
    symbol: string
    market: Market
    currency?: CurrencyCode
    volume?: number | readonly number[]
    barStatuses?: ReadonlyArray<'confirmed' | 'provisional'>
  }
): OhlcvBarRecord[] {
  const dates = makeWeekdayDates(closes.length)
  const currency = opts.currency ?? (opts.market === 'US' ? 'USD' : 'CNY')
  return dates.map((barDate, idx) => {
    const close = closes[idx]
    const open = close * 0.996
    const high = Math.max(open, close) * 1.006
    const low = Math.min(open, close) * 0.994
    const vol = Array.isArray(opts.volume) ? (opts.volume[idx] ?? 1_200_000) : (opts.volume ?? 1_200_000)
    return {
      market: opts.market,
      symbol: opts.symbol,
      adjMode: 'qfq',
      barDate,
      openScaled: toScaledPrice(open),
      highScaled: toScaledPrice(high),
      lowScaled: toScaledPrice(low),
      closeScaled: toScaledPrice(close),
      adjCloseScaled: toScaledPrice(close),
      volume: vol,
      turnoverMinor: Math.round(close * vol * 100),
      barStatus: opts.barStatuses?.[idx] ?? 'confirmed',
      currency,
      source: 'test_fixture',
      fetchedAt: '2026-12-14T08:00:00.000Z'
    }
  })
}

function makeValidCustomStrategy(
  overrides: Partial<CustomStrategyDefinition> = {}
): CustomStrategyDefinition {
  return customStrategyDefinitionSchema.parse({
    strategyId: 'custom_rsi_pullback',
    nameEn: 'Custom RSI Pullback',
    nameZh: '自定义 RSI 低吸策略',
    category: 'mean_reversion',
    minBars: 20,
    requiresFundamentals: false,
    enabled: true,
    descriptionEn: 'Flags oversold pullbacks with RSI14 <= 35 and healthy volume.',
    descriptionZh: '监测 RSI14 <= 35 且量能温和的超卖回踩窗口。',
    invalidationEn: 'Invalidated if close breaks recent swing low on heavy volume.',
    invalidationZh: '若放量跌破近期低点则策略失效。',
    ruleCombinator: 'all',
    rules: [
      { metric: 'rsi14', operator: 'lte', value: 35, weight: 60 },
      { metric: 'volume_ratio_20d', operator: 'between', valueMin: 0.5, valueMax: 2.0, weight: 40 }
    ],
    version: 1,
    tags: ['swing', 'pullback'],
    ...overrides
  })
}

// ---------------------------------------------------------------------------
// A) Real Fundamentals Wiring in quantLab.ts
// ---------------------------------------------------------------------------

describe('v1.5.0 QuantLab Real Fundamentals Screener Wiring', () => {
  const steadyCloses = Array.from({ length: 70 }, (_, i) => 100 + i * 0.12 + Math.sin(i / 4) * 0.6)

  it('scores quality_value using real PE-TTM, PB, and ROE while falling back cleanly when absent', () => {
    const barsA = makeBars(steadyCloses, { symbol: '600036', market: 'CN_A' })
    const barsB = makeBars(steadyCloses, { symbol: '688001', market: 'CN_A' })
    const barsC = makeBars(steadyCloses, { symbol: '600519', market: 'CN_A' })

    const entries: QuantScreenerEntryInput[] = [
      {
        symbol: '600036',
        market: 'CN_A',
        name: 'Value Quality Leader',
        sourceBucket: 'watchlist',
        bars: barsA,
        fundamentals: {
          peTtm: 10.8,
          pb: 1.35,
          roePct: 23.5,
          dividendYieldPct: 4.5,
          marketCapMinor: 90_000_000_000_00,
          confidence: 'high'
        }
      },
      {
        symbol: '688001',
        market: 'CN_A',
        name: 'Expensive Weak Profitability',
        sourceBucket: 'watchlist',
        bars: barsB,
        fundamentals: {
          peTtm: 82.0,
          pb: 12.4,
          roePct: 2.5,
          dividendYieldPct: 0.1,
          confidence: 'high'
        }
      },
      {
        symbol: '600519',
        market: 'CN_A',
        name: 'No Fundamentals Fallback',
        sourceBucket: 'watchlist',
        bars: barsC
      }
    ]

    const enRes = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    expect(enRes.qualifiedCount).toBe(3)
    const strong = enRes.items.find((i) => i.symbol === '600036')!
    const weak = enRes.items.find((i) => i.symbol === '688001')!
    const fallback = enRes.items.find((i) => i.symbol === '600519')!

    expect(strong.rank).toBe(1)
    expect(strong.score).toBeGreaterThan(weak.score + 20)
    expect(strong.factorSource).toBe('real_fundamentals')
    expect(weak.factorSource).toBe('real_fundamentals')
    expect(fallback.factorSource).toBe('price_heuristic_fallback')

    expect(strong.fundamentalHighlights).toEqual([
      'PE-TTM 10.8x',
      'PB 1.35x',
      'ROE 23.5%',
      'Dividend Yield 4.5%'
    ])
    expect(fallback.fundamentalHighlights).toEqual([])
    expect(weak.whyCaution.some((c) => /valuation|PE-TTM/i.test(c))).toBe(true)

    // Bilingual hygiene: zero Han in EN, zero Emoji
    for (const item of enRes.items) {
      const text = [
        ...item.whySelected,
        ...item.whyCaution,
        ...(item.fundamentalHighlights ?? [])
      ].join(' ')
      expect(HAN_RE.test(text)).toBe(false)
      expect(EMOJI_RE.test(text)).toBe(false)
    }

    // zh-CN highlights and evidence also work cleanly without Emoji
    const zhRes = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries: [entries[0]],
      locale: 'zh-CN',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    expect(zhRes.items[0].fundamentalHighlights).toEqual([
      'PE-TTM 10.8倍',
      'PB 1.35倍',
      'ROE 23.5%',
      '股息率 4.5%'
    ])
    expect(EMOJI_RE.test(zhRes.items[0].whySelected.join(' '))).toBe(false)
  })

  it('uses actual dividendYieldPct + payout/volatility stability in low_vol_dividend instead of name regex alone', () => {
    const lowVolCloses = Array.from({ length: 70 }, (_, i) => 50 + i * 0.04 + Math.sin(i / 5) * 0.25)

    const entries: QuantScreenerEntryInput[] = [
      {
        // Generic name without "dividend" or "红利", but verified 5.8% real dividend yield!
        symbol: '600900',
        market: 'CN_A',
        name: 'ACME Hydro Power',
        sourceBucket: 'watchlist',
        bars: makeBars(lowVolCloses, { symbol: '600900', market: 'CN_A' }),
        fundamentals: {
          dividendYieldPct: 5.8,
          peTtm: 14.5,
          roePct: 15.2,
          confidence: 'high'
        }
      },
      {
        // Name triggers legacy INCOME_NAME_RE ("Dividend"), but verified real yield is only 0.2%!
        symbol: 'DIVF',
        market: 'US',
        name: 'Super Dividend Growth Corp',
        sourceBucket: 'watchlist',
        bars: makeBars(lowVolCloses, { symbol: 'DIVF', market: 'US' }),
        fundamentals: {
          dividendYieldPct: 0.2,
          peTtm: 32.0,
          roePct: 11.0,
          confidence: 'high'
        }
      },
      {
        // Verified 0% dividend yield must still be treated as real fundamentals (NOT heuristic fallback!)
        symbol: 'ZERO',
        market: 'US',
        name: 'Bond Yield Zero Corp',
        sourceBucket: 'watchlist',
        bars: makeBars(lowVolCloses, { symbol: 'ZERO', market: 'US' }),
        fundamentals: {
          dividendYieldPct: 0,
          confidence: 'high'
        }
      },
      {
        // High yield paired with negative earnings -> payout sustainability caution & penalty
        symbol: 'TRAP',
        market: 'US',
        name: 'Distressed Yield Co',
        sourceBucket: 'watchlist',
        bars: makeBars(lowVolCloses, { symbol: 'TRAP', market: 'US' }),
        fundamentals: {
          dividendYieldPct: 5.8,
          peTtm: -9.5,
          roePct: -6.0,
          confidence: 'high'
        }
      }
    ]

    const res = runMultiFactorScreenerPure({
      strategyId: 'low_vol_dividend',
      entries,
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    const realDiv = res.items.find((i) => i.symbol === '600900')!
    const fakeName = res.items.find((i) => i.symbol === 'DIVF')!
    const zeroYield = res.items.find((i) => i.symbol === 'ZERO')!
    const trap = res.items.find((i) => i.symbol === 'TRAP')!

    expect(realDiv.rank).toBe(1)
    expect(realDiv.factorSource).toBe('real_fundamentals')
    expect(fakeName.factorSource).toBe('real_fundamentals')
    expect(zeroYield.factorSource).toBe('real_fundamentals')

    // Real 5.8% yield decisively beats deceptive name with 0.2% real yield
    expect(realDiv.factorScores.incomeOrYieldScore).toBeGreaterThan(
      fakeName.factorScores.incomeOrYieldScore + 40
    )
    expect(realDiv.score).toBeGreaterThan(fakeName.score + 15)
    expect(zeroYield.factorScores.incomeOrYieldScore).toBeLessThan(40)

    // Healthy profitable dividend payer beats negative-earnings yield trap at same yield
    expect(realDiv.factorScores.incomeOrYieldScore).toBeGreaterThan(
      trap.factorScores.incomeOrYieldScore + 10
    )
    expect(trap.whyCaution.some((c) => /negative|PE-TTM/i.test(c))).toBe(true)
    expect(fakeName.whyCaution.some((c) => /low verified dividend/i.test(c))).toBe(true)
  })

  it('moderates low-confidence fundamentals and matches legacy output identically when fundamentals are null/NaN', () => {
    const bars = makeBars(steadyCloses, { symbol: 'AAPL', market: 'US' })

    const noFund = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries: [{ symbol: 'AAPL', market: 'US', name: 'Apple', sourceBucket: 'watchlist', bars }],
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    const emptyNullFund = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries: [
        {
          symbol: 'AAPL',
          market: 'US',
          name: 'Apple',
          sourceBucket: 'watchlist',
          bars,
          fundamentals: { peTtm: null, pb: Number.NaN, roePct: undefined, dividendYieldPct: null }
        }
      ],
      locale: 'en',
      nowIso: '2026-12-14T10:00:00.000Z'
    })

    expect(emptyNullFund.items[0]).toEqual(noFund.items[0])
    expect(emptyNullFund.items[0].factorSource).toBe('price_heuristic_fallback')

    // High confidence vs low confidence on identical strong fundamentals
    const highConf = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries: [
        {
          symbol: 'AAPL',
          market: 'US',
          name: 'Apple',
          sourceBucket: 'watchlist',
          bars,
          fundamentals: { peTtm: 10, pbRatio: 1.2, roePct: 28, confidence: 'high' }
        }
      ],
      locale: 'en'
    })
    const lowConf = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      entries: [
        {
          symbol: 'AAPL',
          market: 'US',
          name: 'Apple',
          sourceBucket: 'watchlist',
          bars,
          fundamentals: { peTtm: 10, pbRatio: 1.2, roePct: 28, confidence: 'low' }
        }
      ],
      locale: 'en'
    })

    expect(highConf.items[0].score).toBeGreaterThanOrEqual(lowConf.items[0].score)
    expect(lowConf.items[0].fundamentalHighlights).toContain('Low fundamental confidence')
    expect(lowConf.items[0].whyCaution.some((c) => /low confidence/i.test(c))).toBe(true)

    // momentum_anti_chase stays price-driven even when fundamentals are attached (highlights still surfaced)
    const momWithout = runMultiFactorScreenerPure({
      strategyId: 'momentum_anti_chase',
      entries: [{ symbol: 'AAPL', market: 'US', name: 'Apple', sourceBucket: 'watchlist', bars }],
      locale: 'en'
    })
    const momWith = runMultiFactorScreenerPure({
      strategyId: 'momentum_anti_chase',
      entries: [
        {
          symbol: 'AAPL',
          market: 'US',
          name: 'Apple',
          sourceBucket: 'watchlist',
          bars,
          fundamentals: { peTtm: 28.5, roePct: 35.0, dividendYieldPct: 0.5 }
        }
      ],
      locale: 'en'
    })
    expect(momWith.items[0].score).toBe(momWithout.items[0].score)
    expect(momWith.items[0].factorSource).toBe('price_heuristic_fallback')
    expect(momWith.items[0].fundamentalHighlights).toEqual([
      'PE-TTM 28.5x',
      'ROE 35%',
      'Dividend Yield 0.5%'
    ])
  })
})

// ---------------------------------------------------------------------------
// B) Expanded 84-Instrument L4 Multi-Market Universe & Prewarm Targets
// ---------------------------------------------------------------------------

describe('v1.5.0 Expanded 84-Instrument L4 Universe & Prewarm Helper', () => {
  it('contains exactly 84 unique liquid multi-market sector leaders across CN_A, HK, US, JP, KR and all 6 presets', () => {
    expect(BUILTIN_L4_SECTOR_UNIVERSE.length).toBe(84)

    const marketSymbolKeys = new Set(BUILTIN_L4_SECTOR_UNIVERSE.map((d) => `${d.market}:${d.symbol}`))
    expect(marketSymbolKeys.size).toBe(84)

    const rawSymbols = new Set(BUILTIN_L4_SECTOR_UNIVERSE.map((d) => d.symbol))
    expect(rawSymbols.size).toBe(84)

    const byMarket = new Map<Market, number>()
    const bySector = new Map<string, number>()
    for (const def of BUILTIN_L4_SECTOR_UNIVERSE) {
      byMarket.set(def.market, (byMarket.get(def.market) ?? 0) + 1)
      bySector.set(def.usSector, (bySector.get(def.usSector) ?? 0) + 1)

      expect(def.name.trim().length).toBeGreaterThan(0)
      expect(def.nameZh).toBe(def.name)
      expect(def.nameEn.trim().length).toBeGreaterThan(0)
      expect(def.sector.trim().length).toBeGreaterThan(0)
      expect(def.sectorTag).toBe(def.sector)
      expect(getLocalizedL4SectorName(def, 'en')).toBe(def.nameEn)
      expect(getLocalizedL4SectorName(def, 'zh-CN')).toBe(def.nameZh)
      expect(HAN_RE.test(def.nameEn)).toBe(false)
      expect(HAN_RE.test(def.sector)).toBe(false)
      expect(EMOJI_RE.test(`${def.nameEn}${def.nameZh}${def.sector}`)).toBe(false)
    }

    // All 5 target markets covered substantially
    expect(byMarket.get('US')).toBe(40)
    expect(byMarket.get('CN_A')).toBe(22)
    expect(byMarket.get('HK')).toBe(10)
    expect(byMarket.get('JP')).toBe(6)
    expect(byMarket.get('KR')).toBe(6)

    // All 6 sector presets covered
    expect(Array.from(bySector.keys()).sort()).toEqual([
      'consumer',
      'dividend_defensive',
      'energy_industrial',
      'financials',
      'healthcare',
      'tech_semi'
    ])

    // Cross-market representative lookups including canonical aliases
    expect(findBuiltinL4SectorDefinition('7203', 'JP')?.symbol).toBe('7203.T')
    expect(findBuiltinL4SectorDefinition('7203.T', 'JP')?.usSector).toBe('consumer')
    expect(findBuiltinL4SectorDefinition('005930', 'KR')?.symbol).toBe('005930.KS')
    expect(findBuiltinL4SectorDefinition('700', 'HK')?.symbol).toBe('00700')
    expect(findBuiltinL4SectorDefinition('BRK-B', 'US')?.symbol).toBe('BRK.B')
    expect(findBuiltinL4SectorDefinition('SH600519', 'CN_A')?.symbol).toBe('600519')
  })

  it('builds deduplicated prewarm targets via getScreeningUniversePrewarmTargets with filtering & canonical dedupe', () => {
    const allDefault = getScreeningUniversePrewarmTargets({ locale: 'en' })
    // 12 built-in ETFs + 84 L4 symbols - 1 shared US:SCHD = 95 unique targets
    expect(allDefault.length).toBe(BUILTIN_QUANT_ETF_UNIVERSE.length + BUILTIN_L4_SECTOR_UNIVERSE.length - 1)

    const schdMatches = allDefault.filter((t) => t.market === 'US' && t.symbol === 'SCHD')
    expect(schdMatches).toHaveLength(1)

    // Every target has { market, symbol, name } with zero Han in EN
    for (const target of allDefault) {
      expect(target.symbol.length).toBeGreaterThan(0)
      expect(target.name.length).toBeGreaterThan(0)
      expect(HAN_RE.test(target.name)).toBe(false)
    }

    // Extra targets deduplicate cleanly against built-in canonical equivalents (HK:700 === HK:00700, JP:7203 === JP:7203.T)
    const withExtras = getScreeningUniversePrewarmTargets({
      extraTargets: [
        { market: 'HK', symbol: '700', name: 'My Held Tencent', tier: 'L1_holdings' },
        { market: 'JP', symbol: '7203', name: 'My Held Toyota', tier: 'L1_holdings' },
        { market: 'US', symbol: 'PLTR', name: 'Palantir Watch', tier: 'L2_watchlist' }
      ],
      locale: 'en'
    })
    expect(withExtras.length).toBe(allDefault.length + 1)
    expect(withExtras[0]).toMatchObject({ market: 'HK', symbol: '700', name: 'My Held Tencent' })
    expect(withExtras.filter((t) => t.market === 'HK' && (t.symbol === '700' || t.symbol === '00700'))).toHaveLength(1)
    expect(withExtras.filter((t) => t.market === 'JP' && (t.symbol === '7203' || t.symbol === '7203.T'))).toHaveLength(1)

    // Filter by market + tier + sector + limit
    const jpKrOnly = getScreeningUniversePrewarmTargets({
      tiers: ['L4_cn_us_sectors'],
      markets: ['JP', 'KR'],
      locale: 'zh-CN'
    })
    expect(jpKrOnly).toHaveLength(12)
    expect(jpKrOnly.every((t) => t.market === 'JP' || t.market === 'KR')).toBe(true)

    const techSemiLimited = getScreeningUniversePrewarmTargets({
      includeBuiltinEtfs: false,
      usSector: 'tech_semi',
      limit: 5,
      locale: 'en'
    })
    expect(techSemiLimited).toHaveLength(5)
    expect(techSemiLimited.every((t) => t.usSector === 'tech_semi')).toBe(true)
  })

  it('deduplicates JP/KR canonical equivalents in runControlledScreeningFunnelPure keeping L1 priority', () => {
    const closes = Array.from({ length: 65 }, (_, i) => 2000 + i * 5)
    const barsJp = makeBars(closes, { symbol: '7203.T', market: 'JP', currency: 'JPY' })
    const barsKr = makeBars(closes, { symbol: '005930.KS', market: 'KR', currency: 'KRW' })

    const res = runControlledScreeningFunnelPure({
      request: { tiers: ['L1_holdings', 'L4_cn_us_sectors'], usSector: 'all' },
      entries: [
        { symbol: '7203', market: 'JP', name: 'Toyota Motor', tier: 'L1_holdings', bars: barsJp },
        { symbol: '7203.T', market: 'JP', name: 'Toyota Motor L4', tier: 'L4_cn_us_sectors', bars: [] },
        { symbol: '005930.KS', market: 'KR', name: 'Samsung Electronics', tier: 'L4_cn_us_sectors', bars: barsKr }
      ],
      locale: 'en'
    })

    expect(res.totalUniverseCount).toBe(2)
    const toyota = res.candidates.find((c) => c.market === 'JP')!
    expect(toyota.tier).toBe('L1_holdings')
    expect(toyota.userAlreadyHeld).toBe(true)
    expect(res.candidates.some((c) => c.market === 'KR' && c.symbol === '005930.KS')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// C) Custom Declarative Strategy Import / Export (JSON & YAML) & Merging
// ---------------------------------------------------------------------------

describe('v1.5.0 Custom Declarative Strategy Schema, JSON/YAML I/O & Safe Merging', () => {
  it('parses valid JSON in wrapper, array, and single-object shapes and round-trips losslessly', () => {
    const strat1 = makeValidCustomStrategy({
      strategyId: 'custom_rsi_pullback',
      descriptionEn: 'Signal: RSI14 <= 35 with volume ratio [0.5, 2.0] and "#1" guard.'
    })
    const strat2 = makeValidCustomStrategy({
      strategyId: 'custom_garp_value',
      nameEn: 'Custom GARP Value',
      nameZh: '自定义 GARP 价值成长',
      category: 'fundamental',
      minBars: 0,
      requiresFundamentals: true,
      enabled: true,
      descriptionEn: 'Selects profitable stocks with ROE >= 15% and PE-TTM between 5 and 28.',
      descriptionZh: '筛选 ROE >= 15% 且 PE-TTM 处于 5 到 28 倍的优质标的。',
      invalidationEn: 'Invalidated if ROE drops below 12% or PE-TTM exceeds 35.',
      invalidationZh: '若 ROE 跌破 12% 或 PE-TTM 超过 35 倍则失效。',
      ruleCombinator: 'all',
      rules: [
        { metric: 'roe_pct', operator: 'gte', value: 15, weight: 50 },
        { metric: 'pe_ttm', operator: 'between', valueMin: 5, valueMax: 28, weight: 50 }
      ],
      tags: ['value', 'garp']
    })

    // 1. Wrapper object via serializeStrategiesToJson
    const jsonDoc = serializeStrategiesToJson([strat1, strat2])
    const parsedJson = parseCustomStrategyDocument(jsonDoc)
    expect(parsedJson.ok).toBe(true)
    if (parsedJson.ok) {
      expect(parsedJson.strategies).toEqual([strat1, strat2])
    }

    // 2. Top-level array JSON
    const parsedArray = parseCustomStrategyDocument(JSON.stringify([strat1]))
    expect(parsedArray.ok).toBe(true)
    if (parsedArray.ok) {
      expect(parsedArray.strategies).toEqual([strat1])
    }

    // 3. Single strategy JSON object
    const parsedSingle = parseCustomStrategyDocument(JSON.stringify(strat2))
    expect(parsedSingle.ok).toBe(true)
    if (parsedSingle.ok) {
      expect(parsedSingle.strategies).toEqual([strat2])
    }
  })

  it('parses YAML subset with comments, quotes, nested objects, lists, flow collections, and round-trips cleanly', () => {
    const yamlInput = `---
# Leading comment: Gildstep custom strategy bundle
formatVersion: 1
strategies:
  - strategyId: custom_ma_cross_pro # inline comment on scalar
    nameEn: "MA5/MA20 Pro: #1 Cross" # comment after quoted string
    nameZh: '均线金叉增强 ''专业版'''
    category: trend
    minBars: 60
    requiresFundamentals: false
    enabled: true
    descriptionEn: |
      Detects MA5 crossing above MA20 with RSI14 in a constructive band.
    descriptionZh: "识别 MA5 上穿 MA20 且 RSI14 处于健康区间的趋势机会。"
    invalidationEn: "Invalidated when close falls below MA20."
    invalidationZh: "收盘跌破 MA20 则策略失效。"
    ruleCombinator: all
    version: 2
    tags: [trend, "ma_cross", 'swing']
    rules:
      - metric: ma5
        operator: cross_above
        compareMetric: ma20
        weight: 60
      - { metric: rsi14, operator: between, valueMin: 40, valueMax: 68, weight: 40 }
...
`

    const parsed = parseCustomStrategyDocument(yamlInput)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.strategies).toHaveLength(1)
    const s = parsed.strategies[0]
    expect(s.strategyId).toBe('custom_ma_cross_pro')
    expect(s.nameEn).toBe('MA5/MA20 Pro: #1 Cross')
    expect(s.nameZh).toBe("均线金叉增强 '专业版'")
    expect(s.minBars).toBe(60)
    expect(s.requiresFundamentals).toBe(false)
    expect(s.enabled).toBe(true)
    expect(s.version).toBe(2)
    expect(s.tags).toEqual(['trend', 'ma_cross', 'swing'])
    expect(s.rules).toEqual([
      { metric: 'ma5', operator: 'cross_above', compareMetric: 'ma20', weight: 60 },
      { metric: 'rsi14', operator: 'between', valueMin: 40, valueMax: 68, weight: 40 }
    ])

    // Full YAML serialize -> parse round-trip preserves exact equality
    const yamlOut = serializeStrategiesToYaml(parsed.strategies)
    const reparsed = parseCustomStrategyDocument(yamlOut)
    expect(reparsed.ok).toBe(true)
    if (reparsed.ok) {
      expect(reparsed.strategies).toEqual(parsed.strategies)
    }

    // Indentless YAML sequence style also parses cleanly
    const indentlessYaml = `
strategyId: custom_indentless
nameEn: "Indentless Sequence Strategy"
nameZh: "无缩进列表策略"
category: breakout
minBars: 20
requiresFundamentals: false
enabled: true
descriptionEn: "Tests indentless YAML list parsing under rules key."
descriptionZh: "验证无缩进列表语法的解析能力。"
invalidationEn: "Invalidated if volume ratio drops below 0.8."
invalidationZh: "量比低于 0.8 则失效。"
rules:
- metric: volume_ratio_20d
  operator: gte
  value: 1.5
  weight: 100
`
    const indentlessRes = parseCustomStrategyDocument(indentlessYaml)
    expect(indentlessRes.ok).toBe(true)
    if (indentlessRes.ok) {
      expect(indentlessRes.strategies[0].strategyId).toBe('custom_indentless')
      expect(indentlessRes.strategies[0].rules[0].value).toBe(1.5)
    }

    // Bare-dash YAML list item + escaped unicode + commas inside quoted flow array + negative float
    const bareDashYaml = `
strategies:
  -
    strategyId: custom_bare_dash
    nameEn: "Bare Dash \\"Quoted\\" Strategy"
    nameZh: "\\u81ea\\u5b9a\\u4e49\\u7b56\\u7565"
    category: mean_reversion
    minBars: 20
    requiresFundamentals: false
    enabled: true
    descriptionEn: "Handles bare dash list objects and negative float thresholds."
    descriptionZh: "验证裸短横线列表对象与负浮点数阈值解析。"
    invalidationEn: "Invalidated if drawdown exceeds -25%."
    invalidationZh: "若回撤超过 -25% 则失效。"
    tags: ["a,b", 'c,d']
    rules:
      - metric: drawdown_180d_pct
        operator: lte
        value: -12.5
        weight: 100
`
    const bareRes = parseCustomStrategyDocument(bareDashYaml)
    expect(bareRes.ok).toBe(true)
    if (bareRes.ok) {
      expect(bareRes.strategies[0].nameEn).toBe('Bare Dash "Quoted" Strategy')
      expect(bareRes.strategies[0].nameZh).toBe('自定义策略')
      expect(bareRes.strategies[0].tags).toEqual(['a,b', 'c,d'])
      expect(bareRes.strategies[0].rules[0].value).toBe(-12.5)
    }

    // Empty serializers produce valid syntax that cleanly rejects on empty import
    expect(serializeStrategiesToYaml([])).toContain('strategies: []')
    expect(parseCustomStrategyDocument(serializeStrategiesToYaml([])).ok).toBe(false)
    expect(parseCustomStrategyDocument(serializeStrategiesToJson([])).ok).toBe(false)
  })

  it('rejects oversized >50KB docs, executable code/eval fields, YAML tags/anchors, prototype pollution, and invalid schemas', () => {
    // 1. > 50KB document rejected
    const oversized = `${'# a'.repeat(Math.ceil((MAX_CUSTOM_STRATEGY_DOC_BYTES + 100) / 3))}`
    const sizeRes = parseCustomStrategyDocument(oversized)
    expect(sizeRes.ok).toBe(false)
    if (!sizeRes.ok) {
      expect(sizeRes.errors[0]).toMatch(/50KB/i)
    }

    // 2. Unknown executable property (`eval` / `script`) rejected by strict Zod schema
    const withCodeField = JSON.stringify({
      ...makeValidCustomStrategy(),
      script: 'return true'
    })
    expect(parseCustomStrategyDocument(withCodeField).ok).toBe(false)

    // 3. Embedded JS/script payload inside text field rejected
    const withEmbeddedEval = JSON.stringify({
      ...makeValidCustomStrategy(),
      descriptionEn: 'Run eval(process.env.SECRET) to evaluate score'
    })
    const evalRes = parseCustomStrategyDocument(withEmbeddedEval)
    expect(evalRes.ok).toBe(false)

    // 4. YAML custom tag (!!js/function) rejected
    const yamlTagPayload = `
strategyId: evil_tag
nameEn: !!js/function "function(){ return 1 }"
nameZh: "恶意标签"
category: trend
descriptionEn: "Attempts YAML tag execution attack."
descriptionZh: "尝试 YAML 标签攻击。"
invalidationEn: "Never valid in Gildstep."
invalidationZh: "永不生效。"
rules:
  - metric: rsi14
    operator: lte
    value: 30
`
    const tagRes = parseCustomStrategyDocument(yamlTagPayload)
    expect(tagRes.ok).toBe(false)
    if (!tagRes.ok) {
      expect(tagRes.errors[0]).toMatch(/tags, anchors/i)
    }

    // 5. Prototype pollution keys rejected in BOTH JSON and YAML
    const protoJson = '{"__proto__":{"polluted":true},"strategyId":"ok_id"}'
    expect(parseCustomStrategyDocument(protoJson).ok).toBe(false)

    const protoYaml = `__proto__:\n  polluted: true\n`
    expect(parseCustomStrategyDocument(protoYaml).ok).toBe(false)

    // 6. Tab indentation rejected in YAML
    const tabYaml = `strategies:\n\t- strategyId: tab_bad\n`
    const tabRes = parseCustomStrategyDocument(tabYaml)
    expect(tabRes.ok).toBe(false)
    if (!tabRes.ok) {
      expect(tabRes.errors[0]).toMatch(/Tab indentation/i)
    }

    // 7. Invalid `between` rule (valueMin > valueMax) rejected
    const badBetween = customStrategyDefinitionSchema.safeParse({
      ...makeValidCustomStrategy(),
      rules: [{ metric: 'rsi14', operator: 'between', valueMin: 70, valueMax: 30, weight: 50 }]
    })
    expect(badBetween.success).toBe(false)

    // 8. Duplicate strategyId in same document rejected
    const dupJson = serializeStrategiesToJson([
      makeValidCustomStrategy({ strategyId: 'dup_strat' }),
      makeValidCustomStrategy({ strategyId: 'dup_strat', nameEn: 'Duplicate Name' })
    ])
    const dupRes = parseCustomStrategyDocument(dupJson)
    expect(dupRes.ok).toBe(false)
    if (!dupRes.ok) {
      expect(dupRes.errors.some((e) => /Duplicate strategyId/i.test(e))).toBe(true)
    }

    // 9. Empty document rejected
    expect(parseCustomStrategyDocument('   # comment only \n').ok).toBe(false)
  })

  it('merges enabled custom strategies with 10 built-ins without allowing built-in overwrites and marks source accurately', () => {
    const collidingBuiltin = makeValidCustomStrategy({
      strategyId: 'ma_golden_cross',
      nameEn: 'Hijacked Golden Cross'
    })
    const enabledCustom = makeValidCustomStrategy({
      strategyId: 'custom_swing_alpha',
      nameEn: 'Custom Swing Alpha',
      enabled: true
    })
    const disabledCustom = makeValidCustomStrategy({
      strategyId: 'custom_disabled_beta',
      nameEn: 'Custom Disabled Beta',
      enabled: false
    })
    const duplicateEnabled = makeValidCustomStrategy({
      strategyId: 'custom_swing_alpha',
      nameEn: 'Duplicate Swing Alpha',
      enabled: true
    })

    const merged = mergeCustomStrategies([
      collidingBuiltin,
      enabledCustom,
      disabledCustom,
      duplicateEnabled
    ])

    // 22 immutable built-ins + 1 valid enabled non-colliding custom strategy = 23
    expect(merged).toHaveLength(23)

    const builtins = merged.filter((s) => s.source === 'builtin')
    const customs = merged.filter((s) => s.source === 'custom')
    expect(builtins).toHaveLength(22)
    expect(builtins.map((b) => b.strategyId)).toEqual([...DECLARATIVE_STRATEGY_IDS])

    // Built-in ma_golden_cross was NOT overwritten by colliding custom strategy!
    const golden = merged.find((s) => s.strategyId === 'ma_golden_cross')!
    expect(golden.source).toBe('builtin')
    expect(golden.nameEn).toBe(
      BUILTIN_DECLARATIVE_STRATEGIES.find((b) => b.strategyId === 'ma_golden_cross')!.nameEn
    )

    // Enabled custom included, disabled custom excluded
    expect(customs).toHaveLength(1)
    expect(customs[0].strategyId).toBe('custom_swing_alpha')
    expect(customs[0].nameEn).toBe('Custom Swing Alpha')
    expect(merged.some((s) => s.strategyId === 'custom_disabled_beta')).toBe(false)
  })

  it('evaluates custom declarative rules safely (zero eval), ignoring provisional bars and disclosing missing data', () => {
    const dates = makeWeekdayDates(66)
    const closes: number[] = []
    for (let i = 0; i < 40; i += 1) closes.push(80 + i * 0.6)
    for (let i = 40; i < 62; i += 1) closes.push(104 - (i - 39) * 0.4)
    closes.push(102, 105, 110)

    const confirmedBars = makeBars(closes, { symbol: '600519', market: 'CN_A' })
    // Append crashing provisional bar that MUST be ignored
    const withProvisional: OhlcvBarRecord[] = [
      ...confirmedBars,
      {
        ...confirmedBars[confirmedBars.length - 1],
        barDate: dates[65],
        closeScaled: toScaledPrice(40),
        barStatus: 'provisional'
      }
    ]

    const garpCustom = makeValidCustomStrategy({
      strategyId: 'custom_garp_check',
      category: 'fundamental',
      minBars: 20,
      requiresFundamentals: true,
      rules: [
        { metric: 'roe_pct', operator: 'gte', value: 18, weight: 50 },
        { metric: 'pe_ttm', operator: 'between', valueMin: 8, valueMax: 25, weight: 50 }
      ]
    })

    const fundamentals: FundamentalsSnapshotRecord = {
      symbol: '600519',
      market: 'CN_A',
      name: 'Kweichow Moutai',
      currency: 'CNY',
      peTtm: 19.5,
      pbRatio: 5.0,
      dividendYieldPct: 3.6,
      roePct: 24.0,
      totalMarketCap: 2_000_000_000_000,
      floatMarketCap: 2_000_000_000_000,
      valuationBand: 'fair',
      source: 'test',
      offlineFallback: false,
      fetchedAt: '2026-12-14T08:00:00.000Z'
    }

    const withFund = evaluateCustomStrategiesPure([garpCustom], {
      symbol: '600519',
      market: 'CN_A',
      bars: withProvisional,
      fundamentals,
      locale: 'en'
    })
    expect(withFund).toHaveLength(1)
    expect(withFund[0].source).toBe('custom')
    expect(withFund[0].triggered).toBe(true)
    expect(withFund[0].score).toBe(100)
    expect(withFund[0].confidence).toBe('high')
    expect(HAN_RE.test(withFund[0].evidence.join(' '))).toBe(false)

    // Without fundamentals -> never triggers, discloses missingDataNotes
    const withoutFund = evaluateCustomStrategiesPure([garpCustom], {
      symbol: '600519',
      market: 'CN_A',
      bars: confirmedBars,
      fundamentals: null,
      locale: 'en'
    })
    expect(withoutFund[0].triggered).toBe(false)
    expect(withoutFund[0].score).toBe(0)
    expect(withoutFund[0].confidence).toBe('low')
    expect(withoutFund[0].missingDataNotes.length).toBeGreaterThanOrEqual(2)

    // Cross-above rule on MA5 vs MA20 triggers cleanly when confirmed MA5 crosses above MA20 on latest bar
    const crossCloses: number[] = []
    for (let i = 0; i < 20; i += 1) crossCloses.push(100)
    for (let i = 0; i < 6; i += 1) crossCloses.push(98) // pull MA5 below MA20
    crossCloses.push(115) // sharp confirmed rally crosses MA5 strictly above MA20 on the final bar
    const crossBars = makeBars(crossCloses, { symbol: 'NVDA', market: 'US' })

    const crossCustom = makeValidCustomStrategy({
      strategyId: 'custom_ma5_cross_ma20',
      category: 'trend',
      minBars: 20,
      requiresFundamentals: false,
      rules: [{ metric: 'ma5', operator: 'cross_above', compareMetric: 'ma20', weight: 100 }]
    })
    const crossEval = evaluateCustomStrategiesPure([crossCustom], {
      symbol: 'NVDA',
      market: 'US',
      bars: crossBars,
      locale: 'en'
    })
    expect(crossEval[0].triggered).toBe(true)
    expect(crossEval[0].score).toBe(100)
  })
})
