import { describe, expect, it } from 'vitest'
import {
  CANDLESTICK_PATTERN_IDS,
  detectConfirmedCandlestickPatternsPure
} from '../../src/shared/engine/candlestickPatterns'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  DECLARATIVE_STRATEGY_IDS,
  declarativeStrategyDefinitionSchema,
  evaluateDeclarativeStrategiesPure
} from '../../src/shared/engine/strategyRegistry'
import {
  computeBayesianStrategyCredibilityPure,
  reassessActiveSignalsPure
} from '../../src/shared/engine/strategyCalibration'
import { createInitialSignalOutcomes } from '../../src/shared/engine/decisionSignals'
import { normalizeInstrumentIdentity } from '../../src/shared/engine/instrumentIdentity'
import { toScaledPrice } from '../../src/shared/engine/money'
import {
  STRATEGY_LENS_IDS,
  type CurrencyCode,
  type DecisionSignalAction,
  type DecisionSignalRecord,
  type DecisionSignalStatsBucket,
  type DecisionSignalStatsResult,
  type FundamentalsSnapshotRecord,
  type Market,
  type OhlcvBarRecord,
  type StrategyLensId
} from '../../src/shared/types/domain'

const EMOJI_RE = /\p{Extended_Pictographic}/u
const HAN_RE = /[\u4e00-\u9fff]/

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

function makeBar(
  barDate: string,
  close: number,
  options: {
    open?: number
    high?: number
    low?: number
    volume?: number | null
    barStatus?: 'confirmed' | 'provisional'
    market?: Market
    symbol?: string
    currency?: CurrencyCode
  } = {}
): OhlcvBarRecord {
  const open = options.open ?? close
  const high = options.high ?? Math.max(open, close) * 1.005
  const low = options.low ?? Math.min(open, close) * 0.995
  return {
    market: options.market ?? 'CN_A',
    symbol: options.symbol ?? '600519',
    adjMode: 'qfq',
    barDate,
    openScaled: toScaledPrice(open),
    highScaled: toScaledPrice(high),
    lowScaled: toScaledPrice(low),
    closeScaled: toScaledPrice(close),
    adjCloseScaled: toScaledPrice(close),
    volume: options.volume === undefined ? 1_000_000 : options.volume,
    turnoverMinor: null,
    currency: options.currency ?? 'CNY',
    source: 'test_fixture',
    fetchedAt: '2026-12-13T10:00:00.000Z',
    barStatus: options.barStatus ?? 'confirmed'
  }
}

function makeFundamentals(
  overrides: Partial<FundamentalsSnapshotRecord> = {}
): FundamentalsSnapshotRecord {
  return {
    symbol: '600519',
    market: 'CN_A',
    name: 'Kweichow Moutai',
    currency: 'CNY',
    peTtm: 22.5,
    pbRatio: 5.2,
    dividendYieldPct: 3.8,
    roePct: 24.5,
    totalMarketCap: 2_000_000_000_000,
    floatMarketCap: 2_000_000_000_000,
    valuationBand: 'fair',
    source: 'eastmoney_test',
    offlineFallback: false,
    fetchedAt: '2026-12-13T10:00:00.000Z',
    ...overrides
  }
}

function makeEmptyBucket(key: string): DecisionSignalStatsBucket {
  return {
    key,
    totalSignals: 0,
    evaluatedCount: 0,
    hitCount: 0,
    missCount: 0,
    neutralCount: 0,
    pendingCount: 0,
    hitRateBps: null,
    avgReturnBps: null,
    avgExcessReturnBps: null,
    avgMfeBps: null,
    avgMaeBps: null,
    sampleSufficient: false
  }
}

function makeSignalStats(
  lensOverrides: Partial<Record<StrategyLensId, Partial<DecisionSignalStatsBucket>>>
): DecisionSignalStatsResult {
  const byStrategyLens = {} as Record<StrategyLensId, DecisionSignalStatsBucket>
  for (const lens of STRATEGY_LENS_IDS) {
    byStrategyLens[lens] = {
      ...makeEmptyBucket(lens),
      ...(lensOverrides[lens] ?? {})
    }
  }
  return {
    totalSignals: 0,
    activeCount: 0,
    byHorizon: {
      '3d': makeEmptyBucket('3d'),
      '7d': makeEmptyBucket('7d'),
      '30d': makeEmptyBucket('30d'),
      '60d': makeEmptyBucket('60d')
    },
    byAction: {
      strong_buy: makeEmptyBucket('strong_buy'),
      buy: makeEmptyBucket('buy'),
      watch: makeEmptyBucket('watch'),
      reduce: makeEmptyBucket('reduce'),
      sell: makeEmptyBucket('sell')
    },
    byStrategyLens
  }
}

function makeSignal(
  overrides: Partial<DecisionSignalRecord> & {
    id: string
    symbol: string
    finalAction?: DecisionSignalAction
  }
): DecisionSignalRecord {
  const entryDate = overrides.entryDate ?? '2026-12-01'
  return {
    id: overrides.id,
    reportId: 'rpt-1',
    assetId: overrides.assetId ?? null,
    symbol: overrides.symbol,
    name: overrides.name ?? overrides.symbol,
    market: overrides.market === undefined ? 'CN_A' : overrides.market,
    currency: 'CNY',
    priceUnit: 'share',
    strategyLens: overrides.strategyLens ?? 'rebalance_value',
    rawScore: 78,
    adjustedScore: 78,
    rawAction: 'buy',
    finalAction: overrides.finalAction ?? 'buy',
    guardrailApplied: false,
    guardrailReason: null,
    confidence: 'high',
    thesis: 'Test deterministic thesis',
    invalidationCondition: null,
    status: overrides.status ?? 'active',
    statusReason: null,
    supersededBySignalId: null,
    entryDate,
    entryPriceScaled: overrides.entryPriceScaled === undefined ? toScaledPrice(100) : overrides.entryPriceScaled,
    targetPriceScaled:
      overrides.targetPriceScaled === undefined ? toScaledPrice(120) : overrides.targetPriceScaled,
    stopLossPriceScaled:
      overrides.stopLossPriceScaled === undefined
        ? toScaledPrice(90)
        : overrides.stopLossPriceScaled,
    expiresAtDate: overrides.expiresAtDate === undefined ? '2027-01-15' : overrides.expiresAtDate,
    outcomes: createInitialSignalOutcomes(entryDate),
    createdAt: overrides.createdAt ?? `${entryDate}T08:00:00.000Z`,
    updatedAt: overrides.updatedAt ?? `${entryDate}T08:00:00.000Z`
  }
}

describe('Gildstep v1.2.0 — Confirmed Candlestick Pattern Evidence Engine', () => {
  it('detects hammer after pullback and shooting_star after rally', () => {
    const dates = makeWeekdayDates(12)
    // Pullback bars 0..3 -> bar 4 hammer (body=1, lowerShadow=4, upperShadow=0.1)
    const hammerSeries: OhlcvBarRecord[] = [
      makeBar(dates[0], 106, { open: 108, high: 108.5, low: 105.5 }),
      makeBar(dates[1], 103, { open: 106, high: 106.5, low: 102.5 }),
      makeBar(dates[2], 100, { open: 103, high: 103.5, low: 99.5 }),
      makeBar(dates[3], 97, { open: 100, high: 100.5, low: 96.5 }),
      makeBar(dates[4], 97.5, { open: 96.5, high: 97.6, low: 92.5, volume: 1_800_000 })
    ]

    const hammerPatterns = detectConfirmedCandlestickPatternsPure(hammerSeries, { locale: 'en' })
    const hammer = hammerPatterns.find((p) => p.patternId === 'hammer')
    expect(hammer).toBeDefined()
    expect(hammer?.barDate).toBe(dates[4])
    expect(hammer?.bias).toBe('bullish')
    expect(HAN_RE.test(hammer!.name)).toBe(false)
    expect(HAN_RE.test(hammer!.description)).toBe(false)
    expect(EMOJI_RE.test(hammer!.name + hammer!.description)).toBe(false)

    // Rally bars 0..3 -> bar 4 shooting_star (body=1, upperShadow=4, lowerShadow=0.1)
    const starSeries: OhlcvBarRecord[] = [
      makeBar(dates[0], 94, { open: 92, high: 94.5, low: 91.5 }),
      makeBar(dates[1], 97, { open: 94, high: 97.5, low: 93.5 }),
      makeBar(dates[2], 101, { open: 97, high: 101.5, low: 96.5 }),
      makeBar(dates[3], 105, { open: 101, high: 105.5, low: 100.5 }),
      makeBar(dates[4], 105.5, { open: 106.5, high: 110.5, low: 105.4, volume: 1_900_000 })
    ]

    const starPatterns = detectConfirmedCandlestickPatternsPure(starSeries, { locale: 'zh-CN' })
    const star = starPatterns.find((p) => p.patternId === 'shooting_star')
    expect(star).toBeDefined()
    expect(star?.barDate).toBe(dates[4])
    expect(star?.bias).toBe('bearish')
    expect(EMOJI_RE.test(star!.name + star!.description)).toBe(false)
  })

  it('detects bullish_engulfing and bearish_engulfing patterns accurately', () => {
    const dates = makeWeekdayDates(6)
    const bars: OhlcvBarRecord[] = [
      makeBar(dates[0], 100, { open: 100, high: 101, low: 99 }),
      // Bearish bar followed by bullish engulfing bar
      makeBar(dates[1], 98, { open: 100, high: 100.5, low: 97.5 }),
      makeBar(dates[2], 102, { open: 97.5, high: 102.5, low: 97 }),
      // Bullish bar followed by bearish engulfing bar
      makeBar(dates[3], 105, { open: 103, high: 105.5, low: 102.5 }),
      makeBar(dates[4], 101, { open: 105.5, high: 106, low: 100.5 })
    ]

    const patterns = detectConfirmedCandlestickPatternsPure(bars, { locale: 'en' })
    const bull = patterns.find((p) => p.patternId === 'bullish_engulfing')
    const bear = patterns.find((p) => p.patternId === 'bearish_engulfing')

    expect(bull).toBeDefined()
    expect(bull?.barDate).toBe(dates[2])
    expect(bull?.bias).toBe('bullish')

    expect(bear).toBeDefined()
    expect(bear?.barDate).toBe(dates[4])
    expect(bear?.bias).toBe('bearish')
  })

  it('detects 3-bar morning_star, evening_star, and neutral doji_reversal', () => {
    const dates = makeWeekdayDates(10)
    const bars: OhlcvBarRecord[] = [
      // Morning star on dates[0..2]: strong red (106->100), small star (99.4->99.7), strong green (100->104.5 > mid 103)
      makeBar(dates[0], 100, { open: 106, high: 106.5, low: 99.5 }),
      makeBar(dates[1], 99.7, { open: 99.4, high: 100.2, low: 98.8 }),
      makeBar(dates[2], 104.5, { open: 100, high: 105, low: 99.8 }),
      // Neutral doji_reversal on dates[3]: range 6 (108..102), body 0.2 (<= 10%), balanced shadows
      makeBar(dates[3], 105.1, { open: 104.9, high: 108, low: 102 }),
      // Evening star on dates[4..6]: strong green (105->111), small star (111.3->111.0), strong red (110.5->106.5 < mid 108)
      makeBar(dates[4], 111, { open: 105, high: 111.5, low: 104.8 }),
      makeBar(dates[5], 111.0, { open: 111.3, high: 112.1, low: 110.6 }),
      makeBar(dates[6], 106.5, { open: 110.5, high: 110.8, low: 106.2 })
    ]

    const patterns = detectConfirmedCandlestickPatternsPure(bars, { locale: 'en' })
    expect(patterns.some((p) => p.patternId === 'morning_star' && p.barDate === dates[2])).toBe(true)
    expect(
      patterns.some(
        (p) => p.patternId === 'doji_reversal' && p.barDate === dates[3] && p.bias === 'neutral'
      )
    ).toBe(true)
    expect(patterns.some((p) => p.patternId === 'evening_star' && p.barDate === dates[6])).toBe(true)
  })

  it('detects volume_breakout_bar strictly when verified positive volume >= 1.5x avg20', () => {
    const dates = makeWeekdayDates(25)
    const baseBars: OhlcvBarRecord[] = []
    for (let i = 0; i < 20; i += 1) {
      baseBars.push(
        makeBar(dates[i], 100 + (i % 3) * 0.4, {
          open: 99.8,
          high: 102,
          low: 99,
          volume: 1_000_000
        })
      )
    }

    const withVolume = [
      ...baseBars,
      makeBar(dates[20], 105.5, { open: 101.5, high: 106, low: 101.2, volume: 2_100_000 })
    ]
    const detected = detectConfirmedCandlestickPatternsPure(withVolume, { locale: 'en' })
    const breakout = detected.find((p) => p.patternId === 'volume_breakout_bar')
    expect(breakout).toBeDefined()
    expect(breakout?.confirmedVolume).toBe(true)
    expect(breakout?.strength).toBe('strong')

    // Missing/null volume or zero volume MUST NOT fire volume_breakout_bar (DSA #2819 parity)
    const withNullVolume = [
      ...baseBars,
      makeBar(dates[20], 105.5, { open: 101.5, high: 106, low: 101.2, volume: null })
    ]
    const withZeroVolume = [
      ...baseBars,
      makeBar(dates[20], 105.5, { open: 101.5, high: 106, low: 101.2, volume: 0 })
    ]
    expect(
      detectConfirmedCandlestickPatternsPure(withNullVolume).some(
        (p) => p.patternId === 'volume_breakout_bar'
      )
    ).toBe(false)
    expect(
      detectConfirmedCandlestickPatternsPure(withZeroVolume).some(
        (p) => p.patternId === 'volume_breakout_bar'
      )
    ).toBe(false)
  })

  it('detects shrink_pullback_bar in uptrend and strictly ignores provisional bars', () => {
    const dates = makeWeekdayDates(66)
    const bars: OhlcvBarRecord[] = []
    // Steady uptrend for 63 bars (MA20 > MA60)
    for (let i = 0; i < 63; i += 1) {
      const c = 80 + i * 0.6
      bars.push(makeBar(dates[i], c, { open: c - 0.3, high: c + 0.5, low: c - 0.5, volume: 1_000_000 }))
    }
    // Pullback bar near MA20 (~111.5) with volume = 0.55x avg20
    const approxMa20 = 80 + 53 * 0.6 // ~111.8
    bars.push(
      makeBar(dates[63], approxMa20 + 0.4, {
        open: approxMa20 + 1.2,
        high: approxMa20 + 1.5,
        low: approxMa20 - 0.2,
        volume: 550_000
      })
    )
    // Trailing provisional bar that would form a huge volume_breakout_bar if NOT filtered out!
    bars.push(
      makeBar(dates[64], 150, {
        open: 112,
        high: 152,
        low: 111,
        volume: 5_000_000,
        barStatus: 'provisional'
      })
    )

    const patterns = detectConfirmedCandlestickPatternsPure(bars, { lookbackBars: 10, locale: 'en' })
    expect(patterns.some((p) => p.patternId === 'shrink_pullback_bar' && p.barDate === dates[63])).toBe(
      true
    )
    expect(patterns.some((p) => p.barDate === dates[64])).toBe(false)
    expect(CANDLESTICK_PATTERN_IDS).toHaveLength(9)
  })
})

describe('Gildstep v1.2.0 — Declarative Local Strategy Registry (22 Strategies)', () => {
  it('validates all 22 BUILTIN_DECLARATIVE_STRATEGIES via Zod with clean bilingual copy', () => {
    expect(BUILTIN_DECLARATIVE_STRATEGIES).toHaveLength(22)
    expect(BUILTIN_DECLARATIVE_STRATEGIES.map((s) => s.strategyId)).toEqual([
      ...DECLARATIVE_STRATEGY_IDS
    ])

    for (const def of BUILTIN_DECLARATIVE_STRATEGIES) {
      expect(() => declarativeStrategyDefinitionSchema.parse(def)).not.toThrow()
      expect(HAN_RE.test(def.nameEn)).toBe(false)
      expect(HAN_RE.test(def.descriptionEn)).toBe(false)
      expect(HAN_RE.test(def.invalidationEn)).toBe(false)
      expect(
        EMOJI_RE.test(
          `${def.nameEn}${def.nameZh}${def.descriptionEn}${def.descriptionZh}${def.invalidationEn}${def.invalidationZh}`
        )
      ).toBe(false)
    }

    // Malformed definition rejected by Zod
    expect(() =>
      declarativeStrategyDefinitionSchema.parse({
        strategyId: 'unknown_strategy',
        nameEn: 'X',
        nameZh: 'X',
        category: 'trend',
        minBars: -1,
        requiresFundamentals: false,
        descriptionEn: 'short',
        descriptionZh: '短',
        invalidationEn: 'short',
        invalidationZh: '短'
      })
    ).toThrow()
  })

  it('triggers ma_golden_cross on fresh MA5 > MA20 cross with MA20 >= MA60 and ignores provisional bar', () => {
    const dates = makeWeekdayDates(70)
    const bars: OhlcvBarRecord[] = []
    // First 40 bars rising from 70 -> 110 (sets MA20 well above MA60)
    for (let i = 0; i < 40; i += 1) {
      bars.push(makeBar(dates[i], 70 + i, { volume: 1_000_000 }))
    }
    // Next 22 bars mild pullback 110 -> 104 so MA5 dips slightly below MA20 while MA20 stays > MA60
    for (let i = 40; i < 62; i += 1) {
      const c = 110 - (i - 39) * 0.35
      bars.push(makeBar(dates[i], c, { volume: 900_000 }))
    }
    // Last 3 confirmed bars rebound sharply so MA5 crosses freshly above MA20
    bars.push(makeBar(dates[62], 106.5, { open: 103.5, volume: 1_200_000 }))
    bars.push(makeBar(dates[63], 109.5, { open: 106.5, volume: 1_300_000 }))
    bars.push(makeBar(dates[64], 112.5, { open: 109.5, volume: 1_500_000 }))
    // Add a crashing provisional bar that must be excluded
    bars.push(
      makeBar(dates[65], 50, { open: 112, high: 112, low: 50, volume: 9_000_000, barStatus: 'provisional' })
    )

    const result = evaluateDeclarativeStrategiesPure({
      symbol: '600519',
      market: 'CN_A',
      bars,
      locale: 'en',
      nowIso: '2026-12-13T12:00:00.000Z'
    })

    expect(result.confirmedBarCount).toBe(65)
    expect(result.asOfDate).toBe(dates[64])
    expect(result.strategies).toHaveLength(22)

    const golden = result.strategies.find((s) => s.strategyId === 'ma_golden_cross')!
    expect(golden.triggered).toBe(true)
    expect(golden.score).toBeGreaterThanOrEqual(75)
    expect(golden.confidence).toBe('high')
  })

  it('triggers rsi_mean_reversion on oversold stabilization and holds off during free-fall', () => {
    const dates = makeWeekdayDates(30)
    const fallingBars: OhlcvBarRecord[] = []
    let price = 120
    for (let i = 0; i < 24; i += 1) {
      const next = i < 6 ? price + 0.5 : price - 1.8
      fallingBars.push(
        makeBar(dates[i], next, {
          open: next + 1.0,
          high: next + 1.2,
          low: next - 0.4,
          volume: 1_000_000
        })
      )
      price = next
    }

    // Still free-falling on last bar -> not yet stabilized
    const fallingRes = evaluateDeclarativeStrategiesPure({
      symbol: '00700',
      market: 'HK',
      bars: fallingBars,
      locale: 'en'
    })
    const fallingRsi = fallingRes.strategies.find((s) => s.strategyId === 'rsi_mean_reversion')!
    expect(fallingRsi.triggered).toBe(false)

    // Add green stabilization bar while RSI14 remains <= 35
    const stabilizedBars = [
      ...fallingBars,
      makeBar(dates[24], price + 0.8, {
        open: price - 0.2,
        high: price + 1.0,
        low: price - 0.5,
        volume: 1_100_000
      })
    ]
    const stabRes = evaluateDeclarativeStrategiesPure({
      symbol: '00700',
      market: 'HK',
      bars: stabilizedBars,
      locale: 'en'
    })
    const stabRsi = stabRes.strategies.find((s) => s.strategyId === 'rsi_mean_reversion')!
    expect(stabRsi.triggered).toBe(true)
    expect(stabRsi.score).toBeGreaterThanOrEqual(74)
  })

  it('triggers volume_breakout, turtle_donchian, and shrink_pullback accurately while gating missing volume', () => {
    const dates = makeWeekdayDates(66)
    const breakoutBars: OhlcvBarRecord[] = []
    for (let i = 0; i < 25; i += 1) {
      breakoutBars.push(
        makeBar(dates[i], 100 + (i % 4) * 0.3, {
          open: 100,
          high: 102,
          low: 99,
          volume: 1_000_000
        })
      )
    }
    breakoutBars.push(
      makeBar(dates[25], 105.5, { open: 101.5, high: 106, low: 101.2, volume: 2_000_000 })
    )

    const breakoutRes = evaluateDeclarativeStrategiesPure({
      symbol: 'AAPL',
      market: 'US',
      bars: breakoutBars,
      locale: 'en'
    })
    expect(breakoutRes.strategies.find((s) => s.strategyId === 'volume_breakout')!.triggered).toBe(
      true
    )
    expect(breakoutRes.strategies.find((s) => s.strategyId === 'turtle_donchian')!.triggered).toBe(
      true
    )

    // Same breakout without verified volume -> volume_breakout MUST NOT trigger and discloses missingDataNotes
    const noVolBars = breakoutBars.map((b) => ({ ...b, volume: null }))
    const noVolRes = evaluateDeclarativeStrategiesPure({
      symbol: 'AAPL',
      market: 'US',
      bars: noVolBars,
      locale: 'en'
    })
    const volStrat = noVolRes.strategies.find((s) => s.strategyId === 'volume_breakout')!
    expect(volStrat.triggered).toBe(false)
    expect(volStrat.confidence).toBe('low')
    expect(volStrat.missingDataNotes.length).toBeGreaterThan(0)

    // Uptrend shrink_pullback
    const pullbackBars: OhlcvBarRecord[] = []
    for (let i = 0; i < 62; i += 1) {
      const c = 80 + i * 0.55
      pullbackBars.push(makeBar(dates[i], c, { volume: 1_000_000 }))
    }
    const ma20Approx = 80 + 52 * 0.55
    pullbackBars.push(
      makeBar(dates[62], ma20Approx + 0.3, {
        open: ma20Approx + 1.0,
        high: ma20Approx + 1.2,
        low: ma20Approx - 0.3,
        volume: 620_000
      })
    )
    const pullRes = evaluateDeclarativeStrategiesPure({
      symbol: '600519',
      market: 'CN_A',
      bars: pullbackBars,
      locale: 'zh-CN'
    })
    expect(pullRes.strategies.find((s) => s.strategyId === 'shrink_pullback')!.triggered).toBe(true)
  })

  it('triggers bollinger_squeeze on compressed bandwidth and vcp_breakout on 3-stage contraction + pivot breakout', () => {
    const dates = makeWeekdayDates(70)
    // Wide swings in first 45 bars -> ultra-tight coil in last 22 bars
    const squeezeBars: OhlcvBarRecord[] = []
    for (let i = 0; i < 45; i += 1) {
      const c = 100 + (i % 2 === 0 ? 12 : -12)
      squeezeBars.push(makeBar(dates[i], c, { high: c + 2, low: c - 2, volume: 1_000_000 }))
    }
    for (let i = 45; i < 67; i += 1) {
      const c = 100 + (i % 2 === 0 ? 0.3 : -0.3)
      squeezeBars.push(makeBar(dates[i], c, { high: c + 0.4, low: c - 0.4, volume: 800_000 }))
    }

    const sqRes = evaluateDeclarativeStrategiesPure({
      symbol: 'MSFT',
      market: 'US',
      bars: squeezeBars,
      locale: 'en'
    })
    const sqStrat = sqRes.strategies.find((s) => s.strategyId === 'bollinger_squeeze')!
    expect(sqStrat.triggered).toBe(true)
    expect(sqStrat.score).toBeGreaterThanOrEqual(72)

    // VCP 3-stage progressive contraction: W1 ~22%, W2 ~11%, W3 ~4% -> final breakout close above W3 high
    const vcpBars: OhlcvBarRecord[] = []
    for (let i = 0; i < 15; i += 1) {
      const c = 100 + (i % 2 === 0 ? 10 : -10)
      vcpBars.push(makeBar(dates[i], c, { high: c + 1, low: c - 1, volume: 1_000_000 }))
    }
    for (let i = 15; i < 30; i += 1) {
      const c = 102 + (i % 2 === 0 ? 5 : -5)
      vcpBars.push(makeBar(dates[i], c, { high: c + 0.5, low: c - 0.5, volume: 900_000 }))
    }
    for (let i = 30; i < 45; i += 1) {
      const c = 104 + (i % 2 === 0 ? 1.5 : -1.5)
      vcpBars.push(makeBar(dates[i], c, { high: c + 0.3, low: c - 0.3, volume: 750_000 }))
    }
    // Breakout above stage-3 pivot high (105.8)
    vcpBars.push(makeBar(dates[45], 108.5, { open: 105.0, high: 109.0, low: 104.8, volume: 1_800_000 }))

    const vcpRes = evaluateDeclarativeStrategiesPure({
      symbol: 'NVDA',
      market: 'US',
      bars: vcpBars,
      locale: 'en'
    })
    const vcpStrat = vcpRes.strategies.find((s) => s.strategyId === 'vcp_breakout')!
    expect(vcpStrat.triggered).toBe(true)
    expect(vcpStrat.confidence).toBe('high')
  })

  it('strictly discloses missing fundamentals for growth_quality & low_vol_dividend without faking scores, and triggers on verified data', () => {
    const dates = makeWeekdayDates(65)
    // Low-volatility gentle price drift (annualized vol << 25%)
    const lowVolBars = dates.map((d, i) =>
      makeBar(d, 50 + Math.sin(i / 5) * 0.3, {
        open: 50 + Math.sin(i / 5) * 0.25,
        high: 50.5,
        low: 49.5,
        volume: 1_000_000
      })
    )

    // Case 1: No fundamentals at all -> MUST NOT trigger, low confidence, explicit missingDataNotes
    const noFundRes = evaluateDeclarativeStrategiesPure({
      symbol: '601088',
      market: 'CN_A',
      bars: lowVolBars,
      fundamentals: null,
      locale: 'en'
    })
    expect(noFundRes.fundamentalsUsed).toBe(false)

    const gqMissing = noFundRes.strategies.find((s) => s.strategyId === 'growth_quality')!
    expect(gqMissing.triggered).toBe(false)
    expect(gqMissing.score).toBe(0)
    expect(gqMissing.confidence).toBe('low')
    expect(gqMissing.missingDataNotes.length).toBeGreaterThan(0)

    const divMissing = noFundRes.strategies.find((s) => s.strategyId === 'low_vol_dividend')!
    expect(divMissing.triggered).toBe(false)
    expect(divMissing.score).toBeLessThanOrEqual(25)
    expect(divMissing.confidence).toBe('low')
    expect(divMissing.missingDataNotes.some((n) => n.toLowerCase().includes('dividend'))).toBe(true)

    // Case 2: Partial fundamentals (PE present, ROE & dividendYieldPct missing) -> still low confidence & no fake score
    const partialRes = evaluateDeclarativeStrategiesPure({
      symbol: '601088',
      market: 'CN_A',
      bars: lowVolBars,
      fundamentals: makeFundamentals({ roePct: null, dividendYieldPct: null, pbRatio: null }),
      locale: 'en'
    })
    const gqPartial = partialRes.strategies.find((s) => s.strategyId === 'growth_quality')!
    expect(gqPartial.triggered).toBe(false)
    expect(gqPartial.confidence).toBe('low')
    expect(gqPartial.score).toBeLessThanOrEqual(25)
    expect(gqPartial.missingDataNotes.length).toBeGreaterThanOrEqual(2)

    // Case 3: Verified complete fundamentals -> both growth_quality & low_vol_dividend trigger cleanly!
    const fullRes = evaluateDeclarativeStrategiesPure({
      symbol: '601088',
      market: 'CN_A',
      bars: lowVolBars,
      fundamentals: makeFundamentals({ peTtm: 14.2, pbRatio: 1.9, roePct: 18.5, dividendYieldPct: 5.4 }),
      locale: 'en'
    })
    expect(fullRes.fundamentalsUsed).toBe(true)
    const gqFull = fullRes.strategies.find((s) => s.strategyId === 'growth_quality')!
    expect(gqFull.triggered).toBe(true)
    expect(gqFull.confidence).toBe('high')
    expect(gqFull.score).toBeGreaterThanOrEqual(80)

    const divFull = fullRes.strategies.find((s) => s.strategyId === 'low_vol_dividend')!
    expect(divFull.triggered).toBe(true)
    expect(divFull.confidence).toBe('high')
    expect(divFull.score).toBeGreaterThanOrEqual(85)
  })

  it('triggers portfolio_rebalance on underweight drift, moderates chase risk, and respects target band', () => {
    const dates = makeWeekdayDates(30)
    // Neutral oscillating bars (RSI14 ~50, buyZoneSignal === 'neutral')
    const neutralBars = dates.map((d, i) =>
      makeBar(d, 100 + (i % 2 === 0 ? 0.5 : -0.5), { volume: 1_000_000 })
    )

    // Underweight by -350 bps (current 6.50% vs target 10.00%) in neutral buy zone -> high rebalance score
    const underRes = evaluateDeclarativeStrategiesPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: neutralBars,
      currentWeightBps: 650,
      targetWeightBps: 1000,
      locale: 'en'
    })
    const underRebal = underRes.strategies.find((s) => s.strategyId === 'portfolio_rebalance')!
    expect(underRebal.triggered).toBe(true)
    expect(underRebal.score).toBeGreaterThanOrEqual(75)
    expect(underRebal.confidence).toBe('high')
    expect(underRebal.evidence.some((e) => e.includes('-3.50%'))).toBe(true)

    // Underweight during overextended monotone rally (RSI=100 chase risk) -> still triggers but moderates score
    const chaseBars = dates.map((d, i) => makeBar(d, 100 + i * 0.5, { volume: 1_000_000 }))
    const chaseRes = evaluateDeclarativeStrategiesPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: chaseBars,
      currentWeightBps: 650,
      targetWeightBps: 1000,
      locale: 'en'
    })
    const chaseRebal = chaseRes.strategies.find((s) => s.strategyId === 'portfolio_rebalance')!
    expect(chaseRebal.triggered).toBe(true)
    expect(chaseRebal.score).toBeLessThan(70)
    expect(chaseRebal.evidence.some((e) => e.toLowerCase().includes('chase'))).toBe(true)

    // Within +-200 bps band (current 9.20% vs target 10.00%) -> does NOT trigger
    const balancedRes = evaluateDeclarativeStrategiesPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: neutralBars,
      currentWeightBps: 920,
      targetWeightBps: 1000,
      locale: 'en'
    })
    const balRebal = balancedRes.strategies.find((s) => s.strategyId === 'portfolio_rebalance')!
    expect(balRebal.triggered).toBe(false)

    // Missing weights -> low confidence & missingDataNotes
    const noWeightsRes = evaluateDeclarativeStrategiesPure({
      symbol: '510300',
      market: 'CN_ETF',
      bars: neutralBars,
      locale: 'en'
    })
    const noW = noWeightsRes.strategies.find((s) => s.strategyId === 'portfolio_rebalance')!
    expect(noW.triggered).toBe(false)
    expect(noW.confidence).toBe('low')
    expect(noW.missingDataNotes.length).toBeGreaterThan(0)
  })

  it('produces zero Han characters in en locale and zero Emoji in both locales across all 22 strategies', () => {
    const dates = makeWeekdayDates(65)
    const bars = dates.map((d, i) =>
      makeBar(d, 100 + Math.sin(i / 4) * 2 + i * 0.1, { volume: 1_000_000 })
    )

    for (const locale of ['en', 'zh-CN'] as const) {
      for (const fundamentals of [null, makeFundamentals()]) {
        const res = evaluateDeclarativeStrategiesPure({
          symbol: '600519',
          market: 'CN_A',
          bars,
          fundamentals,
          currentWeightBps: 600,
          targetWeightBps: 1000,
          locale
        })
        expect(res.strategies).toHaveLength(22)
        for (const strat of res.strategies) {
          const allText = [
            strat.name,
            strat.invalidation,
            ...strat.evidence,
            ...strat.missingDataNotes
          ].join(' ')
          expect(EMOJI_RE.test(allText)).toBe(false)
          if (locale === 'en') {
            expect(HAN_RE.test(allText)).toBe(false)
          }
        }
      }
    }
  })
})

describe('Gildstep v1.2.0 — Bayesian Strategy Credibility Calibration', () => {
  it('enforces neutral weight 1.0 when N < 10 and smoothly calibrates within [0.5, 1.5] when N >= 10', () => {
    const stats = makeSignalStats({
      rebalance_value: {
        totalSignals: 8,
        evaluatedCount: 6,
        hitCount: 6,
        missCount: 0,
        hitRateBps: 10_000,
        avgExcessReturnBps: 420
      },
      quality_growth: {
        totalSignals: 22,
        evaluatedCount: 20,
        hitCount: 16,
        missCount: 4,
        hitRateBps: 8000,
        avgExcessReturnBps: 310
      },
      trend_anti_chase: {
        totalSignals: 20,
        evaluatedCount: 20,
        hitCount: 2,
        missCount: 18,
        hitRateBps: 1000,
        avgExcessReturnBps: -280
      },
      crisis_hedge: {
        totalSignals: 50,
        evaluatedCount: 50,
        hitCount: 50,
        missCount: 0,
        hitRateBps: 10_000,
        avgExcessReturnBps: 650
      },
      dividend_cashflow: {
        totalSignals: 100,
        evaluatedCount: 100,
        hitCount: 0,
        missCount: 100,
        hitRateBps: 0,
        avgExcessReturnBps: -500
      }
    })

    const summaryEn = computeBayesianStrategyCredibilityPure(stats, {
      locale: 'en',
      nowIso: '2026-12-13T12:00:00.000Z'
    })

    expect(summaryEn.priorHitRatePct).toBe(50)
    expect(summaryEn.priorWeightN).toBe(10)
    expect(summaryEn.resetSupported).toBe(true)
    expect(summaryEn.buckets).toHaveLength(STRATEGY_LENS_IDS.length)

    // N = 6 < 10 -> strictly neutral fallback weight 1.0 despite 100% raw hit rate!
    const rebal = summaryEn.buckets.find((b) => b.strategyLens === 'rebalance_value')!
    expect(rebal.isSampleSufficient).toBe(false)
    expect(rebal.suggestedWeight).toBe(1.0)
    expect(rebal.rawHitRatePct).toBe(100)
    // (6 + 5) / (6 + 10) = 11 / 16 = 68.75%
    expect(rebal.smoothedHitRatePct).toBe(68.75)

    // N = 20, 16 hits -> smoothed = (16 + 5) / (20 + 10) = 21 / 30 = 70.00% -> weight = 1 + (20/50)*0.5 = 1.2
    const growth = summaryEn.buckets.find((b) => b.strategyLens === 'quality_growth')!
    expect(growth.isSampleSufficient).toBe(true)
    expect(growth.smoothedHitRatePct).toBe(70)
    expect(growth.suggestedWeight).toBe(1.2)
    expect(growth.avgExcessReturnBps).toBe(310)

    // N = 20, 2 hits -> smoothed = (2 + 5) / 30 = 23.33% -> weight = 1 + (-26.67/50)*0.5 = 0.7333
    const trend = summaryEn.buckets.find((b) => b.strategyLens === 'trend_anti_chase')!
    expect(trend.isSampleSufficient).toBe(true)
    expect(trend.smoothedHitRatePct).toBe(23.33)
    expect(trend.suggestedWeight).toBeCloseTo(0.7333, 3)

    // Bounded strictly inside [0.5, 1.5] for extreme 50/50 and 0/100 lenses
    for (const bucket of summaryEn.buckets) {
      expect(bucket.suggestedWeight).toBeGreaterThanOrEqual(0.5)
      expect(bucket.suggestedWeight).toBeLessThanOrEqual(1.5)
      expect(HAN_RE.test(bucket.rationale)).toBe(false)
      expect(EMOJI_RE.test(bucket.rationale)).toBe(false)
    }

    // Verify zh-CN localization has 0 Emoji
    const summaryZh = computeBayesianStrategyCredibilityPure(stats, { locale: 'zh-CN' })
    for (const bucket of summaryZh.buckets) {
      expect(EMOJI_RE.test(bucket.rationale)).toBe(false)
      expect(bucket.rationale.length).toBeGreaterThan(5)
    }
  })
})

describe('Gildstep v1.2.0 — Active Signal Reassessment Engine', () => {
  it('classifies stop_breached, target_reached, stale_review, thesis_weakened, and keep_active deterministically', () => {
    const id600519 = normalizeInstrumentIdentity({ symbol: '600519', market: 'CN_A' }).identityKey
    const idAapl = normalizeInstrumentIdentity({ symbol: 'AAPL', market: 'US' }).identityKey

    const signals: DecisionSignalRecord[] = [
      // 1. Stop-loss breached (current 88 <= stop 90)
      makeSignal({
        id: 'sig-stop',
        symbol: '600519',
        market: 'CN_A',
        entryPriceScaled: toScaledPrice(100),
        targetPriceScaled: toScaledPrice(125),
        stopLossPriceScaled: toScaledPrice(90)
      }),
      // 2. Target reached (current 132 >= target 130)
      makeSignal({
        id: 'sig-target',
        symbol: 'AAPL',
        market: 'US',
        entryPriceScaled: toScaledPrice(100),
        targetPriceScaled: toScaledPrice(130),
        stopLossPriceScaled: toScaledPrice(90)
      }),
      // 3. Stale review via past expiresAtDate
      makeSignal({
        id: 'sig-expired',
        symbol: '00700',
        market: 'HK',
        entryDate: '2026-12-01',
        expiresAtDate: '2026-12-10',
        entryPriceScaled: toScaledPrice(400),
        targetPriceScaled: toScaledPrice(480),
        stopLossPriceScaled: toScaledPrice(360)
      }),
      // 4. Stale review via age > staleAfterDays (entry 45 days ago)
      makeSignal({
        id: 'sig-old',
        symbol: '510300',
        market: 'CN_ETF',
        entryDate: '2026-10-25',
        expiresAtDate: null,
        entryPriceScaled: toScaledPrice(4.0),
        targetPriceScaled: toScaledPrice(5.0),
        stopLossPriceScaled: toScaledPrice(3.5)
      }),
      // 5. Thesis weakened (> 12% adverse drop from entry without stop-loss: 100 -> 85 = -15%)
      makeSignal({
        id: 'sig-weakened',
        symbol: 'NVDA',
        market: 'US',
        entryPriceScaled: toScaledPrice(100),
        targetPriceScaled: toScaledPrice(135),
        stopLossPriceScaled: null
      }),
      // 6. Keep active (within guardrails: entry 100, current 104, stop 90, target 120)
      makeSignal({
        id: 'sig-active',
        symbol: 'MSFT',
        market: 'US',
        entryPriceScaled: toScaledPrice(100),
        targetPriceScaled: toScaledPrice(120),
        stopLossPriceScaled: toScaledPrice(90)
      }),
      // 7. Non-active signal must be ignored completely
      makeSignal({
        id: 'sig-closed',
        symbol: '600519',
        market: 'CN_A',
        status: 'closed'
      })
    ]

    const latestPriceByKey = new Map<string, number>([
      [id600519, 88],
      [idAapl, 132],
      ['HK:00700', 405],
      ['CN_ETF:510300', 4.1],
      ['US:NVDA', 85],
      ['US:MSFT', 104]
    ])

    const items = reassessActiveSignalsPure({
      signals,
      latestPriceByKey,
      nowIso: '2026-12-13T12:00:00.000Z',
      staleAfterDays: 30,
      locale: 'en'
    })

    // Closed signal skipped -> 6 active items evaluated
    expect(items).toHaveLength(6)
    const byId = new Map(items.map((item) => [item.signalId, item]))

    expect(byId.get('sig-stop')?.recommendedStatus).toBe('stop_breached')
    expect(byId.get('sig-stop')?.currentPrice).toBe(88)

    expect(byId.get('sig-target')?.recommendedStatus).toBe('target_reached')
    expect(byId.get('sig-target')?.currentPrice).toBe(132)

    expect(byId.get('sig-expired')?.recommendedStatus).toBe('stale_review')
    expect(byId.get('sig-old')?.recommendedStatus).toBe('stale_review')

    expect(byId.get('sig-weakened')?.recommendedStatus).toBe('thesis_weakened')
    expect(byId.get('sig-weakened')?.currentPrice).toBe(85)

    expect(byId.get('sig-active')?.recommendedStatus).toBe('keep_active')
    expect(byId.get('sig-active')?.currentPrice).toBe(104)

    for (const item of items) {
      expect(item.reasons.length).toBeGreaterThan(0)
      expect(item.evaluatedAt).toBe('2026-12-13T12:00:00.000Z')
      for (const reason of item.reasons) {
        expect(HAN_RE.test(reason)).toBe(false)
        expect(EMOJI_RE.test(reason)).toBe(false)
      }
    }
  })

  it('handles missing quotes gracefully and produces clean zh-CN reasons', () => {
    const sig = makeSignal({
      id: 'sig-no-quote',
      symbol: '7203.T',
      market: 'JP',
      entryDate: '2026-12-05',
      expiresAtDate: '2027-01-10'
    })
    const items = reassessActiveSignalsPure({
      signals: [sig],
      latestPriceByKey: new Map(),
      nowIso: '2026-12-13T12:00:00.000Z',
      locale: 'zh-CN'
    })
    expect(items).toHaveLength(1)
    expect(items[0].recommendedStatus).toBe('keep_active')
    expect(items[0].currentPrice).toBeNull()
    expect(items[0].reasons.length).toBe(1)
    expect(EMOJI_RE.test(items[0].reasons[0])).toBe(false)
  })
})
