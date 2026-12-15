import fs from 'node:fs'
import path from 'node:path'
import React, { type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { toScaledPrice } from '../src/shared/engine/money'
import {
  HANZI_PINYIN_TABLE_SIZE,
  matchesPinyinQuery,
  searchQuickAddInstruments,
  toPinyinFull,
  toPinyinInitials
} from '../src/shared/engine/pinyinSearch'
import {
  BUILTIN_BACKTESTABLE_STRATEGIES,
  BUILTIN_DECLARATIVE_STRATEGIES,
  DECLARATIVE_STRATEGY_IDS,
  computeStrategyConsensus,
  declarativeStrategyDefinitionSchema,
  evaluateDeclarativeStrategiesPure
} from '../src/shared/engine/strategyRegistry'
import { runMultiFactorScreenerPure } from '../src/shared/engine/quantLabScreener'
import { runControlledScreeningFunnelPure } from '../src/shared/engine/screeningFunnel'
import {
  DECLARATIVE_STRATEGY_LENS_MAP,
  buildPosteriorWeightsMap,
  computeBayesianStrategyCredibilityPure
} from '../src/shared/engine/strategyCalibration'
import { computeTechnicalIndicators } from '../src/shared/engine/technicalIndicators'
import {
  STRATEGY_LENS_IDS,
  type DecisionSignalStatsBucket,
  type DecisionSignalStatsResult,
  type DeclarativeStrategyEvaluation,
  type FundamentalsSnapshotRecord,
  type InstrumentDossierData,
  type OhlcvBarRecord,
  type OhlcvWithIndicatorsResult,
  type StrategyCalibrationAndReassessmentResult,
  type StrategyLensId
} from '../src/shared/types/domain'

const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const CANARY = '8362517'
const CANARY_PRICE = 83625.17
const CANARY_PRICE_FMT = '83,625.17'

// Runtime loader helper keeps tsconfig.node.json (no DOM/JSX) clean while executing full React SSR in Vitest.
async function loadRendererModule<T = Record<string, unknown>>(relFromTests: string): Promise<T> {
  const modPath: string = relFromTests
  return (await import(modPath)) as T
}

interface RendererHarness {
  setLocale: (locale: 'zh-CN' | 'en') => void
  applyStoreState: (patch: Record<string, unknown>) => void
  reset: () => void
  INITIAL_SECURITY_STATUS: Record<string, unknown>
  DossierTechnicalPanel: ComponentType<Record<string, unknown>>
  KlineOverlayChart: ComponentType<Record<string, unknown>>
  AssetReviewDrawer: ComponentType<Record<string, unknown>>
  QuantLabPanel: ComponentType<Record<string, unknown>>
  StrategyConsensusBar: ComponentType<Record<string, unknown>>
  extractSniperLevelsFromDossier: (params: {
    dossier?: InstrumentDossierData | null
    ohlcv?: OhlcvWithIndicatorsResult | null
  }) => {
    idealBuy?: number | null
    secondaryBuy?: number | null
    stopLoss?: number | null
    takeProfit?: number | null
  } | null
}

let cachedHarness: RendererHarness | null = null

async function getRendererHarness(): Promise<RendererHarness> {
  if (cachedHarness) return cachedHarness

  const i18nMod = await loadRendererModule<{
    setRendererLocale: (locale: 'zh-CN' | 'en') => void
  }>('../src/renderer/i18n')
  const storeMod = await loadRendererModule<{
    useAppStore: {
      getInitialState: () => Record<string, unknown>
      setState: (patch: Record<string, unknown>, replace?: boolean) => void
    }
    INITIAL_SECURITY_STATUS: Record<string, unknown>
  }>('../src/renderer/stores/useAppStore')
  const techMod = await loadRendererModule<{
    DossierTechnicalPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/DossierTechnicalPanel')
  const klineMod = await loadRendererModule<{
    KlineOverlayChart: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/dossier/KlineOverlayChart')
  const helpersMod = await loadRendererModule<{
    extractSniperLevelsFromDossier: RendererHarness['extractSniperLevelsFromDossier']
  }>('../src/renderer/components/dossier/dossierHelpers')
  const drawerMod = await loadRendererModule<{
    AssetReviewDrawer: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/modals/AssetReviewDrawer')
  const quantMod = await loadRendererModule<{
    QuantLabPanel: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/quant/QuantLabPanel')
  const consensusMod = await loadRendererModule<{
    StrategyConsensusBar: ComponentType<Record<string, unknown>>
  }>('../src/renderer/components/v195/StrategyConsensusBar')

  const originalInitial = { ...storeMod.useAppStore.getInitialState() }

  const applyStoreState = (patch: Record<string, unknown>) => {
    Object.assign(storeMod.useAppStore.getInitialState(), patch)
    storeMod.useAppStore.setState(patch)
  }

  cachedHarness = {
    setLocale: (locale) => {
      applyStoreState({
        localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
      })
      i18nMod.setRendererLocale(locale)
    },
    applyStoreState,
    reset: () => {
      Object.assign(storeMod.useAppStore.getInitialState(), originalInitial)
      storeMod.useAppStore.setState(originalInitial)
      i18nMod.setRendererLocale('en')
    },
    INITIAL_SECURITY_STATUS: storeMod.INITIAL_SECURITY_STATUS,
    DossierTechnicalPanel: techMod.DossierTechnicalPanel,
    KlineOverlayChart: klineMod.KlineOverlayChart,
    AssetReviewDrawer: drawerMod.AssetReviewDrawer,
    QuantLabPanel: quantMod.QuantLabPanel,
    StrategyConsensusBar: consensusMod.StrategyConsensusBar,
    extractSniperLevelsFromDossier: helpersMod.extractSniperLevelsFromDossier
  }

  return cachedHarness
}

function makeDates(count: number, startYear = 2026): string[] {
  const dates: string[] = []
  const d = new Date(Date.UTC(startYear, 0, 2))
  while (dates.length < count) {
    const day = d.getUTCDay()
    if (day !== 0 && day !== 6) {
      dates.push(d.toISOString().slice(0, 10))
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return dates
}

function makeBar(
  barDate: string,
  close: number,
  opts: {
    open?: number
    high?: number
    low?: number
    volume?: number | null
    symbol?: string
    market?: OhlcvBarRecord['market']
    barStatus?: 'confirmed' | 'provisional'
  } = {}
): OhlcvBarRecord {
  const open = opts.open ?? close * 0.995
  const high = opts.high ?? Math.max(open, close) * 1.008
  const low = opts.low ?? Math.min(open, close) * 0.992
  return {
    market: opts.market ?? 'CN_A',
    symbol: opts.symbol ?? '600519',
    adjMode: 'qfq',
    barDate,
    openScaled: toScaledPrice(open),
    highScaled: toScaledPrice(high),
    lowScaled: toScaledPrice(low),
    closeScaled: toScaledPrice(close),
    adjCloseScaled: toScaledPrice(close),
    volume: opts.volume === undefined ? 1_000_000 : opts.volume,
    turnoverMinor: null,
    currency: 'CNY',
    source: 'synthetic',
    fetchedAt: '2026-12-15T00:00:00Z',
    barStatus: opts.barStatus ?? 'confirmed'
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
    peTtm: 20.5,
    pbRatio: 3.8,
    dividendYieldPct: 3.6,
    roePct: 24.5,
    totalMarketCap: 2_000_000_000_000,
    floatMarketCap: 2_000_000_000_000,
    valuationBand: 'fair',
    source: 'synthetic',
    offlineFallback: false,
    fetchedAt: '2026-12-15T00:00:00Z',
    ...overrides
  }
}

function makeOhlcvResult(bars: OhlcvBarRecord[]): OhlcvWithIndicatorsResult {
  const { series, snapshot } = computeTechnicalIndicators({
    symbol: bars[0]?.symbol ?? 'AAPL',
    market: bars[0]?.market ?? 'US',
    bars
  })
  return {
    symbol: bars[0]?.symbol ?? 'AAPL',
    market: bars[0]?.market ?? 'US',
    currency: 'USD',
    adjMode: 'qfq',
    bars,
    series,
    snapshot,
    lastSyncedAt: '2026-12-15T00:00:00Z',
    source: 'synthetic'
  }
}

afterEach(() => {
  cachedHarness?.reset()
})

describe('v1.9.5 Wave 1A — 22 Built-In Deterministic Strategies & Consensus Engine', () => {
  it('registers and Zod-validates all 22 built-in strategies + backtestable definitions with zero Emoji/Han-in-En', () => {
    expect(DECLARATIVE_STRATEGY_IDS).toHaveLength(22)
    expect(BUILTIN_DECLARATIVE_STRATEGIES).toHaveLength(22)
    expect(BUILTIN_BACKTESTABLE_STRATEGIES).toHaveLength(22)

    const expectedNew12 = [
      'vcp_volatility_contraction',
      'bollinger_squeeze_release',
      'turtle_donchian_breakout',
      'shrink_volume_pullback',
      'bottom_volume_accumulation',
      'box_range_oscillation',
      'one_yang_three_yin',
      'chan_divergence_pivot',
      'wave_impulse_pullback',
      'momentum_quality_rank',
      'dragon_head_leader',
      'expectation_repricing_catalyst'
    ] as const
    for (const id of expectedNew12) {
      expect(DECLARATIVE_STRATEGY_IDS).toContain(id)
    }

    for (const def of BUILTIN_DECLARATIVE_STRATEGIES) {
      expect(() => declarativeStrategyDefinitionSchema.parse(def)).not.toThrow()
      expect(HAN_RE.test(`${def.nameEn} ${def.descriptionEn} ${def.invalidationEn}`)).toBe(false)
      expect(
        EMOJI_RE.test(
          `${def.nameEn}${def.nameZh}${def.descriptionEn}${def.descriptionZh}${def.invalidationEn}${def.invalidationZh}`
        )
      ).toBe(false)
    }
  })

  it('honestly returns unavailable / zero fabricated scores when bars or volume are missing', () => {
    const emptyRes = evaluateDeclarativeStrategiesPure({
      symbol: '600519',
      market: 'CN_A',
      bars: [],
      fundamentals: null,
      locale: 'en'
    })
    expect(emptyRes.strategies).toHaveLength(22)
    expect(emptyRes.strategies.every((s) => !s.triggered)).toBe(true)
    expect(emptyRes.strategies.every((s) => s.score === 0)).toBe(true)
    expect(emptyRes.strategies.every((s) => s.status === 'unavailable')).toBe(true)
    expect(emptyRes.strategies.every((s) => s.missingDataNotes.length > 0)).toBe(true)

    const emptyConsensus = computeStrategyConsensus(emptyRes.strategies)
    expect(emptyConsensus).toMatchObject({
      total: 22,
      evaluated: 0,
      bullishCount: 0,
      neutralCount: 0,
      bearishCount: 0,
      unavailableCount: 22,
      overallStance: 'insufficient',
      scorePct: 0,
      weightedScorePct: 0,
      weightedBullishShare: 0,
      weightedBearishShare: 0,
      weightedStance: 'insufficient',
      calibratedStrategyCount: 0
    })
    expect(Object.values(emptyConsensus.appliedWeightsById).every((w) => w === 1)).toBe(true)

    // Volume-dependent new strategies must return unavailable when volume is null
    const dates = makeDates(70)
    const noVolBars = dates.map((d, i) => makeBar(d, 100 + i * 0.2, { volume: null }))
    const noVolRes = evaluateDeclarativeStrategiesPure({
      symbol: '600519',
      market: 'CN_A',
      bars: noVolBars,
      locale: 'en'
    })
    const volumeRequiredIds = [
      'vcp_volatility_contraction',
      'shrink_volume_pullback',
      'bottom_volume_accumulation',
      'one_yang_three_yin',
      'expectation_repricing_catalyst'
    ] as const
    for (const id of volumeRequiredIds) {
      const ev = noVolRes.strategies.find((s) => s.strategyId === id)!
      expect(ev.triggered).toBe(false)
      expect(ev.score).toBe(0)
      expect(ev.status).toBe('unavailable')
      expect(ev.missingDataNotes.length).toBeGreaterThan(0)
    }
  })

  it('deterministically triggers each of the 12 new built-in strategies on tailored OHLCV setups', () => {
    // 11. vcp_volatility_contraction: wide 30D swings -> tight 10D range + dry-up -> pivot breakout
    {
      const dates = makeDates(46)
      const bars: OhlcvBarRecord[] = []
      for (let i = 0; i < 35; i += 1) {
        const swing = i % 2 === 0 ? 110 : 92
        bars.push(
          makeBar(dates[i], swing, {
            open: swing - 1,
            high: swing + 4,
            low: swing - 4,
            volume: 1_500_000
          })
        )
      }
      for (let i = 35; i < 45; i += 1) {
        const tight = 101 + (i % 2 === 0 ? 0.4 : -0.4)
        bars.push(
          makeBar(dates[i], tight, {
            open: tight - 0.1,
            high: 102,
            low: 100,
            volume: 600_000
          })
        )
      }
      bars.push(
        makeBar(dates[45], 104.5, {
          open: 101.8,
          high: 105,
          low: 101.5,
          volume: 1_900_000
        })
      )
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '300750',
        market: 'CN_A',
        bars,
        locale: 'en'
      })
      const vcp = res.strategies.find((s) => s.strategyId === 'vcp_volatility_contraction')!
      expect(vcp.triggered).toBe(true)
      expect(vcp.bias).toBe('bullish')
      expect(vcp.score).toBeGreaterThanOrEqual(80)
    }

    // 12. bollinger_squeeze_release & 13. turtle_donchian_breakout
    {
      const dates = makeDates(72)
      const bars: OhlcvBarRecord[] = []
      for (let i = 0; i < 40; i += 1) {
        const c = 100 + Math.sin(i * 0.9) * 14
        bars.push(makeBar(dates[i], c, { high: c + 2, low: c - 2, volume: 1_000_000 }))
      }
      for (let i = 40; i < 71; i += 1) {
        const c = 105 + (i % 2 === 0 ? 0.15 : -0.15)
        bars.push(makeBar(dates[i], c, { high: 105.5, low: 104.5, volume: 800_000 }))
      }
      bars.push(
        makeBar(dates[71], 122, { open: 106, high: 123, low: 106, volume: 2_200_000 })
      )
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '510300',
        market: 'CN_ETF',
        bars,
        locale: 'en'
      })
      expect(res.strategies.find((s) => s.strategyId === 'bollinger_squeeze_release')!.triggered).toBe(
        true
      )
      expect(res.strategies.find((s) => s.strategyId === 'turtle_donchian_breakout')!.triggered).toBe(
        true
      )
    }

    // 14. shrink_volume_pullback
    {
      const dates = makeDates(65)
      const bars = dates.map((d, i) => {
        const c = i < 60 ? 80 + i * 0.6 : 115 - (i - 59) * 1.1
        const vol = i === 64 ? 500_000 : 1_200_000
        return makeBar(d, c, { volume: vol })
      })
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '600036',
        market: 'CN_A',
        bars,
        locale: 'en'
      })
      const sp = res.strategies.find((s) => s.strategyId === 'shrink_volume_pullback')!
      expect(sp.triggered).toBe(true)
      expect(sp.bias).toBe('bullish')
    }

    // 15. bottom_volume_accumulation
    {
      const dates = makeDates(65)
      const bars = dates.map((d, i) => {
        if (i < 30) return makeBar(d, 140 - i * 1.2, { volume: 1_000_000 })
        if (i < 64) return makeBar(d, 102 - (i - 30) * 0.25, { volume: 1_000_000 })
        return makeBar(d, 96.5, { open: 93.2, high: 97, low: 93, volume: 2_400_000 })
      })
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '000858',
        market: 'CN_A',
        bars,
        locale: 'en'
      })
      const bva = res.strategies.find((s) => s.strategyId === 'bottom_volume_accumulation')!
      expect(bva.triggered).toBe(true)
      expect(bva.bias).toBe('bullish')
    }

    // 16. box_range_oscillation
    {
      const dates = makeDates(45)
      const bars = dates.map((d, i) => {
        const c = i === 44 ? 96.2 : 100 + Math.sin(i * 0.65) * 4.5
        return makeBar(d, c, { high: c + 0.5, low: c - 0.5, volume: 1_000_000 })
      })
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '601398',
        market: 'CN_A',
        bars,
        locale: 'en'
      })
      expect(res.strategies.find((s) => s.strategyId === 'box_range_oscillation')!.triggered).toBe(
        true
      )
    }

    // 17. one_yang_three_yin & 22. expectation_repricing_catalyst
    {
      const dates = makeDates(25)
      const bars = dates.map((d, i) => {
        if (i < 24) {
          const c = 100 + (i % 2 === 0 ? 0.3 : -0.3)
          return makeBar(d, c, { open: c, high: 100.8, low: 99.4, volume: 1_000_000 })
        }
        return makeBar(d, 104.5, { open: 99.1, high: 105, low: 99, volume: 2_300_000 })
      })
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '002594',
        market: 'CN_A',
        bars,
        fundamentals: makeFundamentals({ peTtm: 22 }),
        locale: 'en'
      })
      expect(res.strategies.find((s) => s.strategyId === 'one_yang_three_yin')!.triggered).toBe(true)
      expect(
        res.strategies.find((s) => s.strategyId === 'expectation_repricing_catalyst')!.triggered
      ).toBe(true)
    }

    // 18. chan_divergence_pivot
    {
      const dates = makeDates(55)
      const closes: number[] = []
      for (let i = 0; i < 25; i += 1) closes.push(130)
      for (let i = 0; i < 10; i += 1) closes.push(130 - (i + 1) * 3.0)
      for (let i = 0; i < 6; i += 1) closes.push(100 + (i + 1) * 1.4)
      for (let i = 0; i < 12; i += 1) closes.push(108.4 - (i + 1) * 0.9)
      closes.push(98.5, 99.6)
      const bars = closes.map((c, idx) =>
        makeBar(dates[idx], c, { open: idx === closes.length - 1 ? 98.4 : c, volume: 1_000_000 })
      )
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '00700',
        market: 'HK',
        bars,
        locale: 'en'
      })
      const chan = res.strategies.find((s) => s.strategyId === 'chan_divergence_pivot')!
      expect(chan.triggered).toBe(true)
      expect(chan.bias).toBe('bullish')
    }

    // 19. wave_impulse_pullback
    {
      const dates = makeDates(62)
      const bars = dates.map((d, i) => {
        if (i < 48) {
          const c = 100 + (i / 47) * 40
          return makeBar(d, c, { high: c + 0.5, low: c - 0.5, volume: 1_000_000 })
        }
        const progress = (i - 47) / 14
        const c = 140 - progress * 20
        return makeBar(d, c, { high: c + 0.5, low: c - 0.5, volume: 900_000 })
      })
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '601318',
        market: 'CN_A',
        bars,
        locale: 'en'
      })
      const wave = res.strategies.find((s) => s.strategyId === 'wave_impulse_pullback')!
      expect(wave.triggered).toBe(true)
      expect(wave.bias).toBe('bullish')
    }

    // 20. momentum_quality_rank & 21. dragon_head_leader
    {
      const dates = makeDates(125)
      const bars = dates.map((d, i) => {
        const base = i < 104 ? 100 + i * 0.22 : 122.88 + (i - 103) * 0.85
        return makeBar(d, base, { high: base + 0.3, low: base - 0.3, volume: 1_200_000 })
      })
      const res = evaluateDeclarativeStrategiesPure({
        symbol: '600519',
        market: 'CN_A',
        bars,
        fundamentals: makeFundamentals({ roePct: 26 }),
        locale: 'en'
      })
      const mom = res.strategies.find((s) => s.strategyId === 'momentum_quality_rank')!
      const leader = res.strategies.find((s) => s.strategyId === 'dragon_head_leader')!
      expect(mom.triggered).toBe(true)
      expect(mom.confidence).toBe('high')
      expect(leader.triggered).toBe(true)
      expect(leader.bias).toBe('bullish')
    }
  })

  it('computes accurate multi-strategy consensus across bullish, neutral, bearish & insufficient scenarios', () => {
    const mk = (
      idx: number,
      bias: 'bullish' | 'neutral' | 'bearish' | 'unavailable'
    ): DeclarativeStrategyEvaluation => ({
      strategyId: DECLARATIVE_STRATEGY_IDS[idx % DECLARATIVE_STRATEGY_IDS.length],
      name: `Strategy ${idx}`,
      category: 'trend',
      triggered: bias === 'bullish',
      score: bias === 'bullish' ? 84 : bias === 'neutral' ? 48 : bias === 'bearish' ? 20 : 0,
      confidence: bias === 'unavailable' ? 'low' : 'high',
      evidence: bias === 'unavailable' ? [] : ['Verified metric'],
      invalidation: 'Stop rule',
      missingDataNotes: bias === 'unavailable' ? ['Missing data'] : [],
      status: bias === 'unavailable' ? 'unavailable' : 'evaluated',
      bias
    })

    const bullishSet = [
      ...Array.from({ length: 11 }, (_, i) => mk(i, 'bullish')),
      ...Array.from({ length: 7 }, (_, i) => mk(i + 11, 'neutral')),
      ...Array.from({ length: 4 }, (_, i) => mk(i + 18, 'bearish'))
    ]
    expect(computeStrategyConsensus(bullishSet)).toMatchObject({
      total: 22,
      evaluated: 22,
      bullishCount: 11,
      neutralCount: 7,
      bearishCount: 4,
      unavailableCount: 0,
      overallStance: 'bullish',
      scorePct: 66,
      weightedScorePct: 66,
      weightedBullishShare: 0.5,
      weightedBearishShare: 0.1818,
      weightedStance: 'bullish',
      calibratedStrategyCount: 0
    })

    const bearishSet = [
      ...Array.from({ length: 3 }, (_, i) => mk(i, 'bullish')),
      ...Array.from({ length: 5 }, (_, i) => mk(i + 3, 'neutral')),
      ...Array.from({ length: 12 }, (_, i) => mk(i + 8, 'bearish')),
      ...Array.from({ length: 2 }, (_, i) => mk(i + 20, 'unavailable'))
    ]
    expect(computeStrategyConsensus(bearishSet)).toMatchObject({
      total: 22,
      evaluated: 20,
      bullishCount: 3,
      neutralCount: 5,
      bearishCount: 12,
      unavailableCount: 2,
      overallStance: 'bearish',
      scorePct: 28,
      weightedScorePct: 28,
      weightedBullishShare: 0.15,
      weightedBearishShare: 0.6,
      weightedStance: 'bearish',
      calibratedStrategyCount: 0
    })

    const neutralSet = [
      ...Array.from({ length: 6 }, (_, i) => mk(i, 'bullish')),
      ...Array.from({ length: 10 }, (_, i) => mk(i + 6, 'neutral')),
      ...Array.from({ length: 6 }, (_, i) => mk(i + 16, 'bearish'))
    ]
    expect(computeStrategyConsensus(neutralSet)).toMatchObject({
      total: 22,
      evaluated: 22,
      bullishCount: 6,
      neutralCount: 10,
      bearishCount: 6,
      unavailableCount: 0,
      overallStance: 'neutral',
      scorePct: 50,
      weightedScorePct: 50,
      weightedBullishShare: 0.2727,
      weightedBearishShare: 0.2727,
      weightedStance: 'neutral',
      calibratedStrategyCount: 0
    })
  })
})

describe('v1.9.5 Wave 1A Supplement — Structured Screening Evidence & Posterior-Weighted Consensus', () => {
  const makeStatsBucket = (key: string): DecisionSignalStatsBucket => ({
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
  })

  const makeStats = (
    overrides: Partial<Record<StrategyLensId, Partial<DecisionSignalStatsBucket>>>
  ): DecisionSignalStatsResult => {
    const byStrategyLens = {} as Record<StrategyLensId, DecisionSignalStatsBucket>
    for (const lens of STRATEGY_LENS_IDS) {
      byStrategyLens[lens] = { ...makeStatsBucket(lens), ...(overrides[lens] ?? {}) }
    }
    return {
      totalSignals: 0,
      activeCount: 0,
      byHorizon: {
        '3d': makeStatsBucket('3d'),
        '7d': makeStatsBucket('7d'),
        '30d': makeStatsBucket('30d'),
        '60d': makeStatsBucket('60d')
      },
      byAction: {
        strong_buy: makeStatsBucket('strong_buy'),
        buy: makeStatsBucket('buy'),
        watch: makeStatsBucket('watch'),
        reduce: makeStatsBucket('reduce'),
        sell: makeStatsBucket('sell')
      },
      byStrategyLens
    }
  }

  it('emits structured whySelectedEvidence (observed/inferred) and zero-fabrication whyNowEvidence (unknown when quiet)', () => {
    const dates = makeDates(70)
    // 1. Quiet flat low-vol instrument -> NO recent 5-20D breakout, volume thrust, or catalyst!
    const quietBars = dates.map((d, i) => {
      const c = 100 + Math.sin(i * 0.4) * 0.2
      return makeBar(d, c, { open: c, high: c + 0.15, low: c - 0.15, volume: 1_000_000, symbol: 'QUIET1' })
    })
    // 2. Breakout + volume thrust + catalyst instrument -> observed Why Now triggers!
    const breakoutBars = dates.map((d, i) => {
      if (i < 65) {
        const c = 100 + (i % 3) * 0.25
        return makeBar(d, c, { open: c, high: c + 0.3, low: c - 0.3, volume: 1_000_000, symbol: 'BRK1' })
      }
      const c = 101 + (i - 64) * 1.9
      return makeBar(d, c, {
        open: c - 1.2,
        high: c + 0.4,
        low: c - 1.3,
        volume: i === 69 ? 2_400_000 : 1_300_000,
        symbol: 'BRK1'
      })
    })

    const enRes = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      locale: 'en',
      nowIso: '2026-12-15T10:00:00Z',
      entries: [
        {
          symbol: 'QUIET1',
          market: 'US',
          name: 'Quiet Value Corp',
          sourceBucket: 'watchlist',
          bars: quietBars,
          fundamentals: { peTtm: 12.0, pb: 1.4, roePct: 22.0, dividendYieldPct: 3.4, confidence: 'high' }
        },
        {
          symbol: 'BRK1',
          market: 'US',
          name: 'Breakout Leader Inc',
          sourceBucket: 'holding',
          bars: breakoutBars,
          fundamentals: { peTtm: 16.5, pb: 2.2, roePct: 24.0, confidence: 'high' },
          recentCatalysts: ['Q4 revenue beat guidance by 12%']
        }
      ]
    })

    const quiet = enRes.items.find((i) => i.symbol === 'QUIET1')!
    const brk = enRes.items.find((i) => i.symbol === 'BRK1')!

    // Backward-compatible whySelected strings match structured whySelectedEvidence 1:1
    expect(quiet.whySelected).toEqual(quiet.whySelectedEvidence.map((e) => e.text))
    expect(brk.whySelected).toEqual(brk.whySelectedEvidence.map((e) => e.text))

    // Provenance tags distinguish observed fundamentals/metrics vs inferred pullback/heuristic model
    expect(quiet.whySelectedEvidence.some((e) => e.evidenceKind === 'observed' && e.source === 'fundamentals_snapshot')).toBe(true)
    expect(quiet.whySelectedEvidence.some((e) => e.evidenceKind === 'inferred')).toBe(true)

    // Quiet candidate MUST honestly emit 'unknown' awaiting-evidence (ZERO fabrication!)
    expect(quiet.whyNowEvidence).toHaveLength(1)
    expect(quiet.whyNowEvidence[0].evidenceKind).toBe('unknown')
    expect(quiet.whyNowEvidence[0].code).toBe('why_now_awaiting_evidence')

    // Breakout candidate MUST emit observed 20D breakout, volume thrust, 5D momentum & catalyst
    expect(brk.whyNowEvidence.some((e) => e.code === 'recent_catalyst_event' && e.evidenceKind === 'observed')).toBe(true)
    expect(brk.whyNowEvidence.some((e) => e.code === 'recent_20d_breakout' && e.evidenceKind === 'observed')).toBe(true)
    expect(brk.whyNowEvidence.some((e) => e.code === 'recent_volume_thrust' && e.evidenceKind === 'observed')).toBe(true)
    expect(brk.whyNowEvidence.every((e) => e.evidenceKind !== 'unknown')).toBe(true)

    // Bilingual hygiene across both EN and zh-CN
    for (const item of enRes.items) {
      const joined = [...item.whySelectedEvidence, ...item.whyNowEvidence].map((e) => e.text).join(' ')
      expect(HAN_RE.test(joined)).toBe(false)
      expect(EMOJI_RE.test(joined)).toBe(false)
    }

    const zhRes = runMultiFactorScreenerPure({
      strategyId: 'quality_value',
      locale: 'zh-CN',
      nowIso: '2026-12-15T10:00:00Z',
      entries: [
        {
          symbol: 'QUIET1',
          market: 'US',
          name: 'Quiet Value Corp',
          sourceBucket: 'watchlist',
          bars: quietBars
        }
      ]
    })
    expect(zhRes.items[0].whyNowEvidence[0].evidenceKind).toBe('unknown')
    expect(EMOJI_RE.test(zhRes.items[0].whyNowEvidence[0].text)).toBe(false)

    // Screening funnel also emits structured evidence
    const funnelRes = runControlledScreeningFunnelPure({
      locale: 'en',
      nowIso: '2026-12-15T10:00:00Z',
      entries: [
        {
          symbol: 'QUIET1',
          market: 'US',
          name: 'Quiet Value Corp',
          tier: 'L2_watchlist',
          bars: quietBars
        }
      ]
    })
    expect(funnelRes.candidates).toHaveLength(1)
    expect(funnelRes.candidates[0].whySelectedEvidence?.length).toBeGreaterThan(0)
    expect(funnelRes.candidates[0].whyNowEvidence?.[0].evidenceKind).toBe('unknown')
  })

  it('computes posterior-weighted consensus bounded in [0.5, 1.5] with strict 1.00x fallback when N < 10 and bridges strategyCalibration', () => {
    // 1. Verify DECLARATIVE_STRATEGY_LENS_MAP covers all 22 strategies
    expect(Object.keys(DECLARATIVE_STRATEGY_LENS_MAP)).toHaveLength(22)
    for (const id of DECLARATIVE_STRATEGY_IDS) {
      expect(STRATEGY_LENS_IDS).toContain(DECLARATIVE_STRATEGY_LENS_MAP[id])
    }

    // 2. Build Bayesian credibility summary: quality_growth N=20 (16/20 -> 1.20x),
    //    trend_anti_chase N=20 (2/20 -> 0.7333x), rebalance_value N=6 < 10 -> strictly 1.00x!
    const credibility = computeBayesianStrategyCredibilityPure(
      makeStats({
        quality_growth: { totalSignals: 22, evaluatedCount: 20, hitCount: 16, missCount: 4, hitRateBps: 8000 },
        trend_anti_chase: { totalSignals: 20, evaluatedCount: 20, hitCount: 2, missCount: 18, hitRateBps: 1000 },
        rebalance_value: { totalSignals: 8, evaluatedCount: 6, hitCount: 6, missCount: 0, hitRateBps: 10_000 }
      }),
      { locale: 'en', nowIso: '2026-12-15T10:00:00Z' }
    )
    const bridgedWeights = buildPosteriorWeightsMap(credibility)
    expect(bridgedWeights.growth_quality.weight).toBe(1.2)
    expect(bridgedWeights.growth_quality.evaluatedSamples).toBe(20)
    expect(bridgedWeights.ma_golden_cross.weight).toBeCloseTo(0.7333, 3)
    expect(bridgedWeights.rsi_mean_reversion.weight).toBe(1.0)
    expect(bridgedWeights.rsi_mean_reversion.evaluatedSamples).toBe(6)

    // 3. Direct computeStrategyConsensus math:
    //    Equal-weight tie: 2 bullish vs 2 bearish => scorePct=50, overallStance='neutral'
    const tieEvals: DeclarativeStrategyEvaluation[] = [
      {
        strategyId: 'growth_quality',
        name: 'Quality Growth',
        category: 'fundamental',
        triggered: true,
        score: 85,
        confidence: 'high',
        evidence: ['ROE 24%'],
        invalidation: 'ROE < 10%',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bullish'
      },
      {
        strategyId: 'momentum_quality_rank',
        name: 'Quality Momentum',
        category: 'fundamental',
        triggered: true,
        score: 82,
        confidence: 'high',
        evidence: ['60D momentum strong'],
        invalidation: '60D < 0',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bullish'
      },
      {
        strategyId: 'ma_golden_cross',
        name: 'MA Golden Cross',
        category: 'trend',
        triggered: false,
        score: 18,
        confidence: 'medium',
        evidence: ['Death cross'],
        invalidation: 'MA5 > MA20',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bearish'
      },
      {
        strategyId: 'turtle_donchian',
        name: 'Turtle Donchian',
        category: 'trend',
        triggered: false,
        score: 20,
        confidence: 'medium',
        evidence: ['Below channel'],
        invalidation: 'Break high',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bearish'
      }
    ]

    // Strict N < 10 guard MUST force 1.00x even if raw weight = 1.48 or 0.52!
    const lowSampleConsensus = computeStrategyConsensus(tieEvals, {
      weightsByStrategyId: {
        growth_quality: { weight: 1.48, evaluatedSamples: 9, smoothedHitRatePct: 98 },
        momentum_quality_rank: { weight: 1.48, evaluatedSamples: 5, smoothedHitRatePct: 95 },
        ma_golden_cross: { weight: 0.52, evaluatedSamples: 9, smoothedHitRatePct: 5 },
        turtle_donchian: { weight: 0.52, evaluatedSamples: 0, smoothedHitRatePct: 50 }
      }
    })
    expect(lowSampleConsensus.scorePct).toBe(50)
    expect(lowSampleConsensus.weightedScorePct).toBe(50)
    expect(lowSampleConsensus.overallStance).toBe('neutral')
    expect(lowSampleConsensus.weightedStance).toBe('neutral')
    expect(lowSampleConsensus.calibratedStrategyCount).toBe(0)
    expect(lowSampleConsensus.appliedWeightsById).toEqual({
      growth_quality: 1,
      momentum_quality_rank: 1,
      ma_golden_cross: 1,
      turtle_donchian: 1
    })

    // Calibrated (N >= 10) + out-of-range clamping [0.5, 1.5] flips neutral tie -> bullish!
    // Bullish weight = 1.5 + 1.5 = 3.0; Bearish weight = 0.5 + 0.5 = 1.0 -> weightedScorePct = 75%
    const calibratedConsensus = computeStrategyConsensus(tieEvals, {
      weightsByStrategyId: {
        growth_quality: { weight: 2.4, evaluatedSamples: 25, smoothedHitRatePct: 88 },
        momentum_quality_rank: { weight: 1.5, evaluatedSamples: 15, smoothedHitRatePct: 80 },
        ma_golden_cross: { weight: 0.1, evaluatedSamples: 20, smoothedHitRatePct: 12 },
        turtle_donchian: { weight: 0.5, evaluatedSamples: 10, smoothedHitRatePct: 15 }
      }
    })
    expect(calibratedConsensus.scorePct).toBe(50)
    expect(calibratedConsensus.overallStance).toBe('neutral')
    expect(calibratedConsensus.weightedScorePct).toBe(75)
    expect(calibratedConsensus.weightedBullishShare).toBe(0.75)
    expect(calibratedConsensus.weightedBearishShare).toBe(0.25)
    expect(calibratedConsensus.weightedStance).toBe('bullish')
    expect(calibratedConsensus.calibratedStrategyCount).toBe(4)
    expect(calibratedConsensus.appliedWeightsById).toEqual({
      growth_quality: 1.5,
      momentum_quality_rank: 1.5,
      ma_golden_cross: 0.5,
      turtle_donchian: 0.5
    })

    // Bridged credibility buckets from computeBayesianStrategyCredibilityPure also shift consensus cleanly
    const bridgedConsensus = computeStrategyConsensus(tieEvals, {
      weightsByStrategyId: bridgedWeights
    })
    expect(bridgedConsensus.calibratedStrategyCount).toBe(4)
    expect(bridgedConsensus.weightedScorePct).toBeGreaterThan(bridgedConsensus.scorePct)
    expect(bridgedConsensus.weightedStance).toBe('bullish')
  })

  it('renders StrategyConsensusBar weight toggle, multiplier pills, QuantLab Why Selected / Why Now provenance pills & masks 8362517 canary', async () => {
    const h = await getRendererHarness()
    h.setLocale('en')

    const evals: DeclarativeStrategyEvaluation[] = [
      {
        strategyId: 'growth_quality',
        name: 'Quality Growth (GARP)',
        category: 'fundamental',
        triggered: true,
        score: 88,
        confidence: 'high',
        evidence: [`Verified ROE 25% for account ${CANARY}.`],
        invalidation: `Stop if ROE < 10% (${CANARY}).`,
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bullish'
      },
      {
        strategyId: 'ma_golden_cross',
        name: 'MA5/MA20 Golden Cross',
        category: 'trend',
        triggered: false,
        score: 20,
        confidence: 'high',
        evidence: ['Bearish MA crossover.'],
        invalidation: 'MA5 > MA20.',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bearish'
      }
    ]

    // 1. StrategyConsensusBar in Posterior Weighted mode with calibrated + <10 fallback weights
    const posteriorHtml = renderToStaticMarkup(
      React.createElement(h.StrategyConsensusBar, {
        strategies: evals,
        locale: 'en',
        privacyBlur: false,
        defaultExpanded: true,
        defaultWeightMode: 'posterior',
        weightsByStrategyId: {
          growth_quality: { weight: 1.38, evaluatedSamples: 24, smoothedHitRatePct: 74 },
          ma_golden_cross: { weight: 1.42, evaluatedSamples: 6, smoothedHitRatePct: 80 }
        }
      })
    )
    expect(posteriorHtml).toContain('data-testid="strategy-consensus-weight-toggle"')
    expect(posteriorHtml).toContain('data-testid="strategy-consensus-mode-equal"')
    expect(posteriorHtml).toContain('data-testid="strategy-consensus-mode-posterior"')
    expect(posteriorHtml).toContain('data-consensus-weight-mode="posterior"')
    expect(posteriorHtml).toContain('data-calibrated-count="1"')
    expect(posteriorHtml).toContain('data-testid="strategy-consensus-calibration-note"')
    expect(posteriorHtml).toContain('1/2 posterior-calibrated')
    expect(posteriorHtml).toContain('data-testid="strategy-consensus-weight-growth_quality"')
    expect(posteriorHtml).toContain('1.38x')
    // ma_golden_cross has N=6 < 10 -> MUST render neutral 1.00x multiplier!
    expect(posteriorHtml).toContain('data-testid="strategy-consensus-weight-ma_golden_cross"')
    expect(posteriorHtml).toContain('1.00x')
    expect(posteriorHtml).not.toMatch(HEX_COLOR_RE)
    expect(posteriorHtml).not.toMatch(HAN_RE)
    expect(posteriorHtml).not.toMatch(EMOJI_RE)

    // 2. Neutral <10 fallback note when no calibration records exist
    const neutralFallbackHtml = renderToStaticMarkup(
      React.createElement(h.StrategyConsensusBar, {
        strategies: evals,
        locale: 'en',
        privacyBlur: false,
        defaultExpanded: true
      })
    )
    expect(neutralFallbackHtml).toContain('data-calibrated-count="0"')
    expect(neutralFallbackHtml).toContain('neutral 1.00x fallback')

    // 3. Live store wiring into DossierTechnicalPanel & QuantLabPanel + Why Selected / Why Now provenance + 8362517 privacy canary
    const calibrationState: StrategyCalibrationAndReassessmentResult = {
      credibility: {
        computedAt: '2026-12-15T10:00:00Z',
        priorHitRatePct: 50,
        priorWeightN: 10,
        resetSupported: true,
        buckets: [
          {
            strategyLens: 'quality_growth',
            totalSamples: 25,
            evaluatedSamples: 22,
            rawHitRatePct: 77.27,
            smoothedHitRatePct: 68.75,
            avgExcessReturnBps: 310,
            suggestedWeight: 1.24,
            isSampleSufficient: true,
            rationale: 'Calibrated quality growth'
          }
        ]
      },
      reassessments: []
    }

    h.applyStoreState({
      security: {
        ...h.INITIAL_SECURITY_STATUS,
        isLocked: false,
        privacyBlur: false
      },
      strategyCalibration: calibrationState,
      instrumentStrategies: {
        symbol: '600519',
        market: 'CN_A',
        asOfDate: '2026-12-15',
        confirmedBarCount: 65,
        strategies: evals,
        patterns: [],
        fundamentalsUsed: true,
        generatedAt: '2026-12-15T10:00:00Z'
      },
      quantScreener: {
        strategyId: 'quality_value',
        universeCount: 1,
        qualifiedCount: 1,
        insufficientDataCount: 0,
        computedAt: '2026-12-15T10:00:00Z',
        items: [
          {
            symbol: '600519',
            market: 'CN_A',
            name: `Private Leader ${CANARY}`,
            sourceBucket: 'holding',
            score: 88,
            rank: 1,
            factorScores: {
              trendScore: 84,
              volatilityScore: 86,
              pullbackScore: 82,
              liquidityScore: 90,
              incomeOrYieldScore: 85
            },
            metrics: {
              return20dBps: 520,
              return60dBps: 1120,
              annualizedVolBps: 1820,
              drawdown180dPct: -6.5,
              biasMa5Pct: 0.8,
              rsi14: 52,
              buyZoneSignal: 'trend_pullback'
            },
            whySelected: [`Real ROE 25% on ${CANARY}`],
            whySelectedEvidence: [
              {
                code: 'fundamentals_quality_value',
                text: `Real ROE 25% on ${CANARY}`,
                source: 'fundamentals_snapshot',
                evidenceKind: 'observed'
              },
              {
                code: 'pullback_anti_chase_zone',
                text: `Model pullback discipline ${CANARY}`,
                source: 'factor_model_pullback',
                evidenceKind: 'inferred'
              }
            ],
            whyNowEvidence: [
              {
                code: 'why_now_awaiting_evidence',
                text: `Awaiting catalyst for ${CANARY}`,
                source: 'honesty_guard',
                evidenceKind: 'unknown'
              }
            ],
            whyCaution: [`Monitor exposure ${CANARY}`],
            barCount: 180,
            asOfDate: '2026-12-15',
            factorSource: 'real_fundamentals',
            fundamentalHighlights: [`ROE 25.0% (${CANARY})`]
          }
        ]
      }
    })

    const quantHtml = renderToStaticMarkup(
      React.createElement(h.QuantLabPanel, { initialSubTab: 'screener' })
    )
    expect(quantHtml).toContain('data-testid="strategy-consensus-weight-toggle"')
    expect(quantHtml).toContain('data-calibrated-count="1"')
    expect(quantHtml).toContain('data-testid="screener-why-selected-600519"')
    expect(quantHtml).toContain('data-testid="screener-why-now-600519"')
    expect(quantHtml).toContain('data-testid="evidence-provenance-observed"')
    expect(quantHtml).toContain('data-testid="evidence-provenance-inferred"')
    expect(quantHtml).toContain('data-testid="evidence-provenance-unknown"')
    expect(quantHtml).toContain('var(--status-ok-soft)')
    expect(quantHtml).toContain('var(--accent-soft)')
    expect(quantHtml).toContain('var(--ink-muted)')
    expect(quantHtml).toContain(CANARY)
    expect(quantHtml).not.toMatch(HAN_RE)
    expect(quantHtml).not.toMatch(EMOJI_RE)

    const dossierHtml = renderToStaticMarkup(
      React.createElement(h.DossierTechnicalPanel, {
        view: 'strategies',
        locale: 'en',
        privacyBlur: false,
        strategies: {
          symbol: '600519',
          market: 'CN_A',
          asOfDate: '2026-12-15',
          confirmedBarCount: 65,
          strategies: evals,
          patterns: [],
          fundamentalsUsed: true,
          generatedAt: '2026-12-15T10:00:00Z'
        }
      })
    )
    expect(dossierHtml).toContain('data-testid="strategy-consensus-weight-toggle"')
    expect(dossierHtml).toContain('data-calibrated-count="1"')

    // Privacy Blur ON: ZERO leakage of 8362517 across QuantLab Why Selected / Why Now / cautions / highlights!
    h.applyStoreState({
      security: {
        ...h.INITIAL_SECURITY_STATUS,
        isLocked: false,
        privacyBlur: true
      }
    })
    const maskedQuantHtml = renderToStaticMarkup(
      React.createElement(h.QuantLabPanel, { initialSubTab: 'screener' })
    )
    expect(maskedQuantHtml).toContain('data-testid="screener-why-selected-600519"')
    expect(maskedQuantHtml).toContain('data-testid="screener-why-now-600519"')
    expect(maskedQuantHtml).not.toContain(CANARY)
  })
})

describe('v1.9.5 Wave 1A — StrategyConsensusBar SSR, Mounting & Privacy Canary', () => {
  it('renders StrategyConsensusBar with N1 CSS vars, category breakdown, and strictly masks 8362517 under privacyBlur', async () => {
    const h = await getRendererHarness()
    h.setLocale('en')

    const sampleStrategies: DeclarativeStrategyEvaluation[] = [
      {
        strategyId: 'ma_golden_cross',
        name: 'MA5/MA20 Golden Cross',
        category: 'trend',
        triggered: true,
        score: 88,
        confidence: 'high',
        evidence: [`Confirmed breakout above ${CANARY} notional pivot.`],
        invalidation: `Stop if position ${CANARY} falls below MA20.`,
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bullish'
      },
      {
        strategyId: 'bollinger_squeeze_release',
        name: 'Bollinger Band Squeeze Release',
        category: 'breakout',
        triggered: false,
        score: 48,
        confidence: 'medium',
        evidence: ['Bandwidth near 60D median.'],
        invalidation: 'Close below mid-band.',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'neutral'
      },
      {
        strategyId: 'chan_divergence_pivot',
        name: 'Pivot Structure MACD Divergence',
        category: 'mean_reversion',
        triggered: false,
        score: 18,
        confidence: 'high',
        evidence: ['Bearish divergence at highs.'],
        invalidation: 'New MACD peak.',
        missingDataNotes: [],
        status: 'evaluated',
        bias: 'bearish'
      }
    ]

    const html = renderToStaticMarkup(
      React.createElement(h.StrategyConsensusBar, {
        strategies: sampleStrategies,
        locale: 'en',
        privacyBlur: false,
        symbolLabel: `ACCT-${CANARY}`,
        defaultExpanded: true
      })
    )
    expect(html).toContain('data-testid="strategy-consensus-bar"')
    expect(html).toContain('data-testid="strategy-consensus-meter"')
    expect(html).toContain('var(--pnl-up)')
    expect(html).toContain('var(--ink-muted)')
    expect(html).toContain('var(--pnl-down)')
    expect(html).toContain('data-testid="strategy-consensus-pill-ma_golden_cross"')
    expect(html).toContain('data-testid="strategy-consensus-inspector"')
    expect(html).toContain(CANARY)
    expect(html).not.toMatch(HEX_COLOR_RE)
    expect(html).not.toMatch(HAN_RE)
    expect(html).not.toMatch(EMOJI_RE)

    const maskedHtml = renderToStaticMarkup(
      React.createElement(h.StrategyConsensusBar, {
        strategies: sampleStrategies,
        locale: 'en',
        privacyBlur: true,
        symbolLabel: `ACCT-${CANARY}`,
        defaultExpanded: true
      })
    )
    expect(maskedHtml).toContain('data-testid="strategy-consensus-bar"')
    expect(maskedHtml).not.toContain(CANARY)

    const dossierHtml = renderToStaticMarkup(
      React.createElement(h.DossierTechnicalPanel, {
        view: 'strategies',
        locale: 'en',
        privacyBlur: false,
        strategies: {
          symbol: '600519',
          market: 'CN_A',
          asOfDate: '2026-12-15',
          confirmedBarCount: 65,
          strategies: sampleStrategies,
          patterns: [],
          fundamentalsUsed: false,
          generatedAt: '2026-12-15T00:00:00Z'
        }
      })
    )
    expect(dossierHtml).toContain('data-testid="strategy-consensus-bar"')

    const quantHtml = renderToStaticMarkup(React.createElement(h.QuantLabPanel))
    expect(quantHtml).toContain('data-testid="strategy-consensus-bar"')
    expect(quantHtml).not.toMatch(HAN_RE)
    expect(quantHtml).not.toMatch(EMOJI_RE)
  })
})

describe('v1.9.5 Wave 1A — K-Line AI Sniper Price Levels Overlay & Privacy Guard', () => {
  it('renders kline-sniper-levels-toggle and all 4 semantic dashed reference lines, hiding strictly under privacyBlur', async () => {
    const h = await getRendererHarness()
    h.setLocale('en')
    const dates = makeDates(30)
    const bars = dates.map((d, i) => makeBar(d, 190 + i * 0.6, { symbol: 'AAPL', market: 'US' }))
    const ohlcv = makeOhlcvResult(bars)

    const html = renderToStaticMarkup(
      React.createElement(h.KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        sniperLevels: {
          idealBuy: 196.5,
          secondaryBuy: 188.0,
          stopLoss: 181.25,
          takeProfit: 228.5
        },
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(html).toContain('data-testid="kline-sniper-levels-toggle"')
    expect(html).toContain('data-testid="kline-sniper-levels-group"')
    expect(html).toContain('data-testid="kline-sniper-line-ideal-buy"')
    expect(html).toContain('data-testid="kline-sniper-line-secondary-buy"')
    expect(html).toContain('data-testid="kline-sniper-line-stop-loss"')
    expect(html).toContain('data-testid="kline-sniper-line-take-profit"')
    expect(html).toContain('stroke="var(--pnl-up)"')
    expect(html).toContain('stroke="var(--accent)"')
    expect(html).toContain('stroke="var(--pnl-down)"')
    expect(html).toContain('stroke="var(--status-warn)"')
    expect(html).toContain('196.50')
    expect(html).toContain('188.00')
    expect(html).toContain('181.25')
    expect(html).toContain('228.50')
    expect(html).not.toMatch(HAN_RE)
    expect(html).not.toMatch(EMOJI_RE)

    const maskedHtml = renderToStaticMarkup(
      React.createElement(h.KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        sniperLevels: {
          idealBuy: CANARY_PRICE,
          secondaryBuy: 188.0,
          stopLoss: 181.25,
          takeProfit: 228.5
        },
        privacyBlur: true,
        onSync: () => {}
      })
    )
    expect(maskedHtml).not.toContain('data-testid="kline-sniper-levels-group"')
    expect(maskedHtml).not.toContain('data-testid="kline-sniper-line-ideal-buy"')
    expect(maskedHtml).not.toContain(CANARY_PRICE_FMT)
    expect(maskedHtml).not.toContain(CANARY)

    const noLevelsHtml = renderToStaticMarkup(
      React.createElement(h.KlineOverlayChart, {
        data: ohlcv,
        loading: false,
        syncing: false,
        sniperLevels: null,
        privacyBlur: false,
        onSync: () => {}
      })
    )
    expect(noLevelsHtml).not.toContain('data-testid="kline-sniper-levels-toggle"')
    expect(noLevelsHtml).not.toContain('data-testid="kline-sniper-levels-group"')
  })

  it('extracts sniper levels from saved dossier report/signals and wires them into AssetReviewDrawer K-line tab', async () => {
    const h = await getRendererHarness()
    h.setLocale('en')
    const dates = makeDates(30)
    const bars = dates.map((d, i) => makeBar(d, 190 + i * 0.5, { symbol: 'AAPL', market: 'US' }))
    const ohlcv = makeOhlcvResult(bars)

    const dossierData: InstrumentDossierData = {
      symbol: 'AAPL',
      name: 'Apple Inc.',
      market: 'US',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      assetId: 'ast-aapl',
      instrumentId: 'inst-aapl',
      watchlistItem: null,
      positionSummary: null,
      assetReview: null,
      signals: [
        {
          id: 'sig-1',
          reportId: 'rep-1',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          market: 'US',
          currency: 'USD',
          strategyLens: 'trend_anti_chase',
          rawScore: 80,
          adjustedScore: 80,
          rawAction: 'buy',
          finalAction: 'buy',
          guardrailApplied: false,
          guardrailReason: null,
          confidence: 'high',
          thesis: 'Pullback entry',
          invalidationCondition: 'Break below 182',
          status: 'active',
          statusReason: null,
          supersededBySignalId: null,
          entryDate: '2026-12-15',
          entryPriceScaled: toScaledPrice(198.0),
          targetPriceScaled: toScaledPrice(230.0),
          stopLossPriceScaled: toScaledPrice(182.0),
          expiresAtDate: null,
          outcomes: {
            '3d': {
              horizon: '3d',
              targetDate: '2026-12-18',
              observedDate: null,
              observedPriceScaled: null,
              returnBps: null,
              verdict: 'pending',
              evaluatedAt: null
            },
            '7d': {
              horizon: '7d',
              targetDate: '2026-12-22',
              observedDate: null,
              observedPriceScaled: null,
              returnBps: null,
              verdict: 'pending',
              evaluatedAt: null
            },
            '30d': {
              horizon: '30d',
              targetDate: '2027-01-14',
              observedDate: null,
              observedPriceScaled: null,
              returnBps: null,
              verdict: 'pending',
              evaluatedAt: null
            },
            '60d': {
              horizon: '60d',
              targetDate: '2027-02-13',
              observedDate: null,
              observedPriceScaled: null,
              returnBps: null,
              verdict: 'pending',
              evaluatedAt: null
            }
          },
          createdAt: '2026-12-15T00:00:00Z',
          updatedAt: '2026-12-15T00:00:00Z'
        }
      ],
      reports: [
        {
          id: 'rep-1',
          asOfDate: '2026-12-15',
          createdAt: '2026-12-15T00:00:00Z',
          strategyLens: 'trend_anti_chase',
          provider: 'manual_paste',
          modelLabel: null,
          privacyMode: 'privacy_ratio_only',
          title: 'AAPL Plan',
          summary: 'Sniper plan',
          signalAction: 'buy',
          signalScore: 80,
          signalConfidence: 'high',
          thesis: 'Pullback entry',
          invalidationCondition: 'Close below 182',
          targetPriceScaled: toScaledPrice(232.0),
          stopLossPriceScaled: toScaledPrice(182.5),
          catalysts: [],
          risks: []
        }
      ],
      latestReportDiff: null,
      multiLensConsensus: {
        symbol: 'AAPL',
        market: 'US',
        lensCount: 0,
        consensusState: 'none',
        buyCount: 0,
        watchCount: 0,
        sellCount: 0,
        avgScore: null,
        minScore: null,
        maxScore: null,
        scoreSpread: null,
        signals: []
      },
      matchedIntelItems: []
    }

    const extracted = h.extractSniperLevelsFromDossier({ dossier: dossierData, ohlcv })
    expect(extracted).not.toBeNull()
    expect(extracted!.idealBuy).toBeCloseTo(198.0, 2)
    expect(extracted!.takeProfit).toBeCloseTo(232.0, 2)
    expect(extracted!.stopLoss).toBeCloseTo(182.5, 2)

    h.applyStoreState({
      security: {
        ...h.INITIAL_SECURITY_STATUS,
        isLocked: false,
        privacyBlur: false
      },
      instrumentDossierRequest: { assetId: 'ast-aapl', symbol: 'AAPL', market: 'US' },
      instrumentDossierData: dossierData,
      instrumentOhlcv: ohlcv
    })

    const drawerHtml = renderToStaticMarkup(
      React.createElement(h.AssetReviewDrawer, { initialTab: 'kline' })
    )
    expect(drawerHtml).toContain('data-testid="kline-sniper-levels-toggle"')
    expect(drawerHtml).toContain('data-testid="kline-sniper-levels-group"')
    expect(drawerHtml).toContain('232.00')
    expect(drawerHtml).toContain('182.50')

    h.applyStoreState({
      security: {
        ...h.INITIAL_SECURITY_STATUS,
        isLocked: false,
        privacyBlur: true
      }
    })
    const maskedDrawerHtml = renderToStaticMarkup(
      React.createElement(h.AssetReviewDrawer, { initialTab: 'kline' })
    )
    expect(maskedDrawerHtml).not.toContain('data-testid="kline-sniper-levels-group"')
    expect(maskedDrawerHtml).not.toContain('232.00')
  })
})

describe('v1.9.5 Wave 1A — Offline Zero-Dependency Chinese Pinyin Search & Static Guard', () => {
  it('matches Chinese financial names via Pinyin initials, full Pinyin, case-insensitivity & ASCII fallback', () => {
    expect(HANZI_PINYIN_TABLE_SIZE).toBeGreaterThanOrEqual(400)

    expect(toPinyinInitials('贵州茅台')).toBe('gzmt')
    expect(toPinyinFull('贵州茅台')).toBe('guizhoumaotai')
    expect(toPinyinInitials('腾讯控股')).toBe('txkg')
    expect(toPinyinFull('腾讯控股')).toBe('tengxunkonggu')
    expect(toPinyinInitials('沪深300')).toBe('hs300')
    expect(toPinyinFull('沪深300')).toBe('hushen300')
    expect(toPinyinInitials('宁德时代')).toBe('ndsd')
    expect(toPinyinInitials('招商银行')).toBe('zsyh')
    expect(toPinyinInitials('比亚迪')).toBe('byd')
    expect(toPinyinInitials('中国平安')).toBe('zgpa')
    expect(toPinyinInitials('易方达')).toBe('yfd')
    expect(toPinyinInitials('工商银行')).toBe('gsyh')
    expect(toPinyinInitials('五粮液')).toBe('wly')
    expect(toPinyinInitials('上海黄金')).toBe('shhj')

    expect(matchesPinyinQuery('贵州茅台', 'gzmt')).toBe(true)
    expect(matchesPinyinQuery('贵州茅台', 'GZMT')).toBe(true)
    expect(matchesPinyinQuery('贵州茅台', 'guizhoumaotai')).toBe(true)
    expect(matchesPinyinQuery('贵州茅台', 'guizhoumt')).toBe(true)
    expect(matchesPinyinQuery('腾讯控股', 'txkg')).toBe(true)
    expect(matchesPinyinQuery('腾讯控股', 'TengXun')).toBe(true)
    expect(matchesPinyinQuery('招商银行', 'zsyh')).toBe(true)
    expect(matchesPinyinQuery('招商银行', 'zhaoshang')).toBe(true)
    expect(matchesPinyinQuery('沪深300', 'hs')).toBe(true)
    expect(matchesPinyinQuery('沪深300', 'hs300')).toBe(true)
    expect(matchesPinyinQuery('沪深300', 'hushen')).toBe(true)
    expect(matchesPinyinQuery('宁德时代', 'ndsd')).toBe(true)
    expect(matchesPinyinQuery('比亚迪', 'byd')).toBe(true)
    expect(matchesPinyinQuery('中国平安', 'zgpa')).toBe(true)
    expect(matchesPinyinQuery('易方达', 'yfd')).toBe(true)
    expect(matchesPinyinQuery('工商银行', 'gsyh')).toBe(true)
    expect(matchesPinyinQuery('五粮液', 'wly')).toBe(true)
    expect(matchesPinyinQuery('上海黄金', 'shhj')).toBe(true)

    // ASCII fallback & non-match guard
    expect(matchesPinyinQuery('Apple Inc. (AAPL)', 'aapl')).toBe(true)
    expect(matchesPinyinQuery('Apple Inc. (AAPL)', 'APPLE')).toBe(true)
    expect(matchesPinyinQuery('贵州茅台', 'txkg')).toBe(false)
    expect(matchesPinyinQuery('', 'gzmt')).toBe(false)

    // Offline quick-add resolver
    expect(searchQuickAddInstruments('gzmt').some((i) => i.symbol === '600519')).toBe(true)
    expect(searchQuickAddInstruments('txkg').some((i) => i.symbol === '00700')).toBe(true)
    expect(searchQuickAddInstruments('shhj').some((i) => i.symbol === 'AU9999')).toBe(true)
    expect(searchQuickAddInstruments('yfd').some((i) => i.symbol === '110011')).toBe(true)
  })

  it('guarantees zero hardcoded Han characters and zero Emoji in all modified/added TSX files', () => {
    const root = path.resolve(__dirname, '..')
    const tsxFiles = [
      'src/renderer/components/v195/StrategyConsensusBar.tsx',
      'src/renderer/components/dossier/DossierTechnicalPanel.tsx',
      'src/renderer/components/dossier/KlineOverlayChart.tsx',
      'src/renderer/components/modals/AssetReviewDrawer.tsx',
      'src/renderer/components/quant/QuantLabPanel.tsx',
      'src/renderer/components/common/CommandPaletteModal.tsx',
      'src/renderer/components/v4/WatchlistPanel.tsx'
    ]
    for (const rel of tsxFiles) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8')
      expect(HAN_RE.test(content), `${rel} must contain zero Han characters`).toBe(false)
      expect(EMOJI_RE.test(content), `${rel} must contain zero Emoji`).toBe(false)
    }
  })
})
