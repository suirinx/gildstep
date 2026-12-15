import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  AccountShortfallItem,
  DecisionSignalRecord,
  InstrumentDossierReportSummary,
  PortfolioRiskExposureResult,
  WatchlistItemRecord,
  WatchlistNextActionItem
} from '../../src/shared/types/domain'
import {
  getChinesePinyinInitials,
  scoreInstrumentMatch
} from '../../src/shared/engine/instrumentSearch'
import {
  computeInstrumentReportDiff,
  computeMultiLensConsensus
} from '../../src/shared/engine/researchDiff'
import { buildTodayFocusSummary } from '../../src/shared/engine/todayFocus'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { SqliteEngine, type FolioStoragePaths } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { ensureStorageDirectories, resolveStoragePaths } from '../../src/main/db/profiles'
import { createRepositories } from '../../src/main/db/repositories'
import { DossierRepository } from '../../src/main/db/repositories/dossierRepo'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempStorage(): FolioStoragePaths {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-v10-dossier-'))
  tempDirs.push(dir)
  const paths = resolveStoragePaths(dir)
  ensureStorageDirectories(paths)
  return paths
}

function trackEngine(eng: SqliteEngine): SqliteEngine {
  openEngines.push(eng)
  return eng
}

function makeSignal(
  overrides: Partial<DecisionSignalRecord> &
    Pick<DecisionSignalRecord, 'id' | 'strategyLens' | 'finalAction' | 'adjustedScore'>
): DecisionSignalRecord {
  const entryDate = overrides.entryDate ?? '2026-12-12'
  const pending = (horizon: '3d' | '7d' | '30d' | '60d', targetDate: string) => ({
    horizon,
    targetDate,
    observedDate: null,
    observedPriceScaled: null,
    returnBps: null,
    verdict: 'pending' as const,
    evaluatedAt: null
  })
  return {
    reportId: 'rep-1',
    assetId: null,
    symbol: 'AAPL',
    name: 'Apple Inc.',
    market: 'US',
    currency: 'USD',
    priceUnit: 'share',
    rawScore: overrides.adjustedScore,
    rawAction: overrides.finalAction,
    guardrailApplied: false,
    guardrailReason: null,
    confidence: 'medium',
    thesis: 'Durable ecosystem cash flows',
    invalidationCondition: 'Gross margin drops below 40%',
    status: 'active',
    statusReason: null,
    supersededBySignalId: null,
    entryDate,
    entryPriceScaled: toScaledPrice(220),
    targetPriceScaled: toScaledPrice(260),
    stopLossPriceScaled: toScaledPrice(195),
    expiresAtDate: '2027-01-11',
    outcomes: {
      '3d': pending('3d', '2026-12-15'),
      '7d': pending('7d', '2026-12-19'),
      '30d': pending('30d', '2027-01-11'),
      '60d': pending('60d', '2027-02-10')
    },
    createdAt: '2026-12-12T10:00:00.000Z',
    updatedAt: '2026-12-12T10:00:00.000Z',
    ...overrides
  }
}

afterEach(() => {
  while (openEngines.length > 0) {
    try {
      openEngines.pop()?.close()
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  }
})

describe('v0.10 Instrument Search & Chinese Pinyin Initials', () => {
  it('extracts deterministic Pinyin initials including financial polyphones', () => {
    expect(getChinesePinyinInitials('贵州茅台')).toBe('gzmt')
    expect(getChinesePinyinInitials('腾讯控股')).toBe('txkg')
    expect(getChinesePinyinInitials('宁德时代')).toBe('ndsd')
    expect(getChinesePinyinInitials('招商银行')).toBe('zsyh')
    expect(getChinesePinyinInitials('长江电力')).toBe('cjdl')
    expect(getChinesePinyinInitials('阿里巴巴')).toBe('albb')
    expect(getChinesePinyinInitials('日经 225')).toBe('rj225')
    expect(getChinesePinyinInitials('沪深300')).toBe('hs300')
    expect(getChinesePinyinInitials('标普500')).toBe('bp500')
  })

  it('matches Chinese Pinyin initials, aliases, global indices, and ranks exact > prefix > alias > pinyin > name', () => {
    const moutai = { symbol: '600519', name: '贵州茅台', market: 'CN_A' as const }
    const tencent = { symbol: '00700', name: '腾讯控股', market: 'HK' as const }
    const nikkei = { symbol: '^N225', name: '日经 225', market: 'JP' as const, aliases: ['N225'] }
    const kospi = { symbol: '^KS11', name: '韩国综合指数', market: 'KR' as const, aliases: ['KOSPI'] }
    const customCn = { symbol: '300999', name: '金龙鱼', market: 'CN_A' as const }

    // Chinese Pinyin initials & aliases
    expect(scoreInstrumentMatch('gzmt', moutai)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('茅台', moutai)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('txkg', tencent)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('rj', nikkei)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('nikkei', nikkei)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('kospi', kospi)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('hg', kospi)).toBeGreaterThan(0)
    expect(scoreInstrumentMatch('jly', customCn)).toBeGreaterThan(0)

    // Strict ranking hierarchy
    const exactScore = scoreInstrumentMatch('600519', moutai)
    const prefixScore = scoreInstrumentMatch('6005', moutai)
    const aliasScore = scoreInstrumentMatch('moutai', moutai)
    const pinyinScore = scoreInstrumentMatch('jly', customCn)
    const substringNameScore = scoreInstrumentMatch('龙鱼', customCn)

    expect(exactScore).toBeGreaterThan(prefixScore)
    expect(prefixScore).toBeGreaterThan(aliasScore)
    expect(aliasScore).toBeGreaterThan(pinyinScore)
    expect(pinyinScore).toBeGreaterThan(substringNameScore)
    expect(scoreInstrumentMatch('zzzz-unmatched', moutai)).toBe(0)
  })
})

describe('v0.10 Report Diff & Multi-Lens Consensus Engine', () => {
  it('computes structured diff between latest and previous reports for the same instrument', () => {
    const older: InstrumentDossierReportSummary = {
      id: 'rep-old',
      asOfDate: '2026-12-01',
      createdAt: '2026-12-01T09:00:00.000Z',
      strategyLens: 'rebalance_value',
      provider: 'manual_paste',
      modelLabel: 'local-model',
      privacyMode: 'privacy_ratio_only',
      title: 'Dec 1 Review',
      summary: 'Initial review',
      signalAction: 'watch',
      signalScore: 55,
      signalConfidence: 'medium',
      thesis: 'Valuation fair; wait for pullback.',
      invalidationCondition: 'Margin falls below 30%',
      targetPriceScaled: toScaledPrice(1600),
      stopLossPriceScaled: toScaledPrice(1350),
      catalysts: ['Year-end demand'],
      risks: ['Channel inventory', 'Macro slowdown']
    }
    const newer: InstrumentDossierReportSummary = {
      id: 'rep-new',
      asOfDate: '2026-12-12',
      createdAt: '2026-12-12T09:00:00.000Z',
      strategyLens: 'quality_growth',
      provider: 'agy',
      modelLabel: 'local-model',
      privacyMode: 'privacy_ratio_only',
      title: 'Dec 12 Review',
      summary: 'Upgraded view',
      signalAction: 'buy',
      signalScore: 76,
      signalConfidence: 'high',
      thesis: 'Pullback completed; dividend yield attractive.',
      invalidationCondition: 'Margin falls below 30%',
      targetPriceScaled: toScaledPrice(1750),
      stopLossPriceScaled: toScaledPrice(1400),
      catalysts: ['Year-end demand', 'Special dividend hike'],
      risks: ['Macro slowdown', 'FX volatility']
    }

    expect(computeInstrumentReportDiff([])).toBeNull()
    expect(computeInstrumentReportDiff([newer])).toBeNull()

    // Works even if passed unsorted (older first)
    const diff = computeInstrumentReportDiff([older, newer])
    expect(diff).not.toBeNull()
    expect(diff!.latestReportId).toBe('rep-new')
    expect(diff!.previousReportId).toBe('rep-old')
    expect(diff!.scoreDelta).toBe(21)
    expect(diff!.actionChanged).toBe(true)
    expect(diff!.previousAction).toBe('watch')
    expect(diff!.latestAction).toBe('buy')
    expect(diff!.targetPriceDeltaScaled).toBe(toScaledPrice(150))
    expect(diff!.stopLossDeltaScaled).toBe(toScaledPrice(50))
    expect(diff!.thesisChanged).toBe(true)
    expect(diff!.invalidationChanged).toBe(false)
    expect(diff!.addedRisks).toEqual(['FX volatility'])
    expect(diff!.resolvedRisks).toEqual(['Channel inventory'])
    expect(diff!.addedCatalysts).toEqual(['Special dividend hike'])
  })

  it('computes multi-lens consensus across unanimous bullish, mixed disagreement, and single lens', () => {
    const empty = computeMultiLensConsensus('AAPL', 'US', [])
    expect(empty.consensusState).toBe('none')
    expect(empty.lensCount).toBe(0)
    expect(empty.avgScore).toBeNull()

    const single = computeMultiLensConsensus('AAPL', 'US', [
      makeSignal({
        id: 's-1',
        strategyLens: 'rebalance_value',
        finalAction: 'buy',
        adjustedScore: 72
      })
    ])
    expect(single.consensusState).toBe('single_lens')
    expect(single.lensCount).toBe(1)
    expect(single.buyCount).toBe(1)
    expect(single.scoreSpread).toBe(0)

    const bull = computeMultiLensConsensus('AAPL', 'US', [
      makeSignal({
        id: 's-b1',
        strategyLens: 'rebalance_value',
        finalAction: 'strong_buy',
        adjustedScore: 88
      }),
      makeSignal({
        id: 's-b2',
        strategyLens: 'quality_growth',
        finalAction: 'buy',
        adjustedScore: 74
      })
    ])
    expect(bull.consensusState).toBe('unanimous_bullish')
    expect(bull.buyCount).toBe(2)
    expect(bull.watchCount).toBe(0)
    expect(bull.sellCount).toBe(0)
    expect(bull.avgScore).toBe(81)
    expect(bull.minScore).toBe(74)
    expect(bull.maxScore).toBe(88)
    expect(bull.scoreSpread).toBe(14)

    const mixed = computeMultiLensConsensus('AAPL', 'US', [
      makeSignal({
        id: 's-m1',
        strategyLens: 'dividend_cashflow',
        finalAction: 'sell',
        adjustedScore: 25
      }),
      makeSignal({
        id: 's-m2',
        strategyLens: 'rebalance_value',
        finalAction: 'buy',
        adjustedScore: 75
      }),
      makeSignal({
        id: 's-m3',
        strategyLens: 'trend_anti_chase',
        finalAction: 'watch',
        adjustedScore: 50
      }),
      // Older expired signal on rebalance_value should be ignored in favor of active s-m2
      makeSignal({
        id: 's-m-old',
        strategyLens: 'rebalance_value',
        finalAction: 'sell',
        adjustedScore: 10,
        status: 'expired',
        createdAt: '2026-11-01T10:00:00.000Z'
      })
    ])
    expect(mixed.consensusState).toBe('mixed_disagreement')
    expect(mixed.lensCount).toBe(3)
    expect(mixed.buyCount).toBe(1)
    expect(mixed.watchCount).toBe(1)
    expect(mixed.sellCount).toBe(1)
    expect(mixed.minScore).toBe(25)
    expect(mixed.maxScore).toBe(75)
    expect(mixed.scoreSpread).toBe(50)
    expect(mixed.avgScore).toBe(50)
    // Canonical STRATEGY_LENS_IDS order: rebalance_value -> trend_anti_chase -> dividend_cashflow
    expect(mixed.signals.map((s) => s.strategyLens)).toEqual([
      'rebalance_value',
      'trend_anti_chase',
      'dividend_cashflow'
    ])
  })
})

describe('v0.10 Today Focus Aggregation Engine', () => {
  it('returns empty all-clear summary when nothing is urgent, and sorts/caps urgent items cleanly', () => {
    const clean = buildTodayFocusSummary({
      shortfalls: [],
      riskExposure: null,
      watchlistItems: [],
      watchlistNextActions: [],
      decisionSignals: [],
      missingPriceCount: 0,
      missingFxCount: 0,
      staleQuoteCount: 0,
      nowIso: '2026-12-12T10:00:00.000Z',
      locale: 'en'
    })
    expect(clean.items).toEqual([])
    expect(clean.dangerCount).toBe(0)
    expect(clean.warnCount).toBe(0)
    expect(clean.actionableCount).toBe(0)

    const shortfalls: AccountShortfallItem[] = [
      {
        accountId: 'acc-1',
        currency: 'CNY',
        availableCashMinor: 100_00,
        frozenCashMinor: 0,
        totalDueMinor: 500_00,
        shortfallMinor: 400_00,
        items: []
      }
    ]
    const riskExposure: PortfolioRiskExposureResult = {
      scope: 'investment',
      groupScopeKey: 'ALL',
      asOfDate: '2026-12-12',
      baseCurrency: 'CNY',
      overallStatus: 'alert',
      valuationComplete: true,
      fxQualityComplete: true,
      totalValuedAssetsBaseMinor: 100_000_00,
      flags: [
        {
          id: 'single_concentration',
          title: 'Single-holding concentration',
          status: 'alert',
          metricText: '42%',
          thresholdText: '30%',
          detail: 'NVDA is 42% of portfolio',
          affectedSymbols: ['NVDA']
        },
        {
          id: 'drawdown',
          title: 'Portfolio drawdown',
          status: 'warning',
          metricText: '-12%',
          thresholdText: '-10%',
          detail: 'Drawdown reached -12%',
          affectedSymbols: []
        }
      ],
      marketExposure: [],
      currencyExposure: [],
      assetClassExposure: []
    }
    const watchlistItems: WatchlistItemRecord[] = [
      {
        id: 'wl-1',
        instrumentId: null,
        market: 'HK',
        symbol: '00700',
        name: 'Tencent',
        currency: 'HKD',
        priceUnit: 'share',
        assetClass: 'equity_hk',
        targetBuyPriceScaled: toScaledPrice(350),
        drawdownFromHighBps: null,
        high52wPriceScaled: null,
        thesisNote: 'Cash-flow compounder',
        strategyTag: 'value',
        latestPriceScaled: toScaledPrice(340),
        latestQuoteAt: '2026-12-12T08:00:00.000Z',
        alertRuleId: null,
        triggerStatus: 'target_hit',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-12T08:00:00.000Z'
      }
    ]
    const watchlistNextActions: WatchlistNextActionItem[] = [
      {
        watchlistId: 'wl-1',
        symbol: '00700',
        name: 'Tencent',
        market: 'HK',
        currency: 'HKD',
        changeLabel: '-2.9%',
        statusLabel: 'Target entry price reached',
        nextActionLabel: 'Review staged entry',
        severity: 'opportunity',
        latestReportId: null,
        activeSignalAction: 'buy',
        activeSignalScore: 78,
        distanceToTargetBps: -286,
        drawdownFromHighBps: null
      }
    ]
    const decisionSignals: DecisionSignalRecord[] = [
      makeSignal({
        id: 'sig-sell',
        symbol: 'TSLA',
        market: 'US',
        strategyLens: 'trend_anti_chase',
        finalAction: 'sell',
        adjustedScore: 22
      }),
      makeSignal({
        id: 'sig-buy',
        symbol: '600519',
        market: 'CN_A',
        strategyLens: 'rebalance_value',
        finalAction: 'strong_buy',
        adjustedScore: 86
      }),
      makeSignal({
        id: 'sig-watch',
        symbol: 'MSFT',
        market: 'US',
        strategyLens: 'quality_growth',
        finalAction: 'watch',
        adjustedScore: 55
      })
    ]

    const summary = buildTodayFocusSummary({
      shortfalls,
      riskExposure,
      watchlistItems,
      watchlistNextActions,
      decisionSignals,
      missingPriceCount: 2,
      missingFxCount: 1,
      staleQuoteCount: 0,
      nowIso: '2026-12-12T10:00:00.000Z',
      locale: 'en'
    })

    expect(summary.dangerCount).toBe(2) // shortfall + single_concentration alert
    expect(summary.warnCount).toBe(3) // data_quality + drawdown warning + defensive sell signal
    expect(summary.items.length).toBe(7)
    // Strictly sorted by severity: danger first, then warn, then accent
    expect(summary.items.map((i) => i.severity)).toEqual([
      'danger',
      'danger',
      'warn',
      'warn',
      'warn',
      'accent',
      'accent'
    ])
    expect(summary.items[0].category).toBe('shortfall')
    expect(summary.items.some((i) => i.targetSymbol === 'MSFT')).toBe(false)
  })
})

describe('v0.10 DossierRepository (Real SQLite)', () => {
  it('assembles full research dossier for a held asset including position, review, diff, multi-lens consensus, and matched intel', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const nowDate = new Date('2026-12-12T10:00:00.000Z')
    const repos = createRepositories(engine, { nowProvider: () => nowDate })
    const dossierRepo = new DossierRepository(engine, repos.portfolio)

    const broker = repos.portfolio.upsertAccount({
      name: '中信证券主账户',
      institution: '中信证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: 'grp-default-invest'
    })
    const moutai = repos.portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: broker.id,
      groupId: 'grp-default-invest'
    })

    // Deposit cash and record BUY trade with journal + quote
    repos.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-12-01',
      accountId: broker.id,
      cashAccountId: broker.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(200000, 'CNY'),
      currency: 'CNY'
    })
    repos.portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-12-01',
      accountId: broker.id,
      assetId: moutai.id,
      cashAccountId: broker.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(1500),
      grossAmountMinor: toMinorUnits(150000, 'CNY'),
      feeMinor: toMinorUnits(50, 'CNY'),
      currency: 'CNY',
      journal: {
        thesis: 'Core consumer cashflow moat',
        strategyTag: 'value',
        emotionTag: 'calm',
        targetPriceScaled: toScaledPrice(1800),
        stopLossPriceScaled: toScaledPrice(1300)
      }
    })

    repos.portfolio.saveQuotesBatch([
      {
        assetId: moutai.id,
        officialPriceScaled: toScaledPrice(1620),
        prevCloseScaled: toScaledPrice(1600),
        changeBps: 125,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-12-12T07:00:00.000Z',
        fetchedAt: '2026-12-12T07:05:00.000Z',
        navDate: null,
        source: 'eastmoney_push2',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Save 2 reports across 2 different lenses for 600519
    repos.portfolio.agentResearch.saveAnalysisResult({
      provider: 'manual_paste',
      modelLabel: 'test-v1',
      strategyLens: 'rebalance_value',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-05',
      rawResponseText: null,
      promptHash: 'hash-1',
      contextPackSummary: null,
      warnings: [],
      payload: {
        schemaVersion: 1,
        title: 'Dec 5 Value Review',
        summary: 'Neutral on valuation',
        marketRegime: 'range',
        portfolioDiagnosis: ['Balanced'],
        actionPlan: ['Hold'],
        riskWarnings: ['Channel inventory'],
        disclaimer: 'For reference only',
        signals: [
          {
            symbol: '600519',
            name: '贵州茅台',
            assetId: moutai.id,
            market: 'CN_A',
            currency: 'CNY',
            rawScore: 58,
            adjustedScore: 58,
            rawAction: 'watch',
            finalAction: 'watch',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'medium',
            horizonDays: 30,
            thesis: 'Fair valuation on Dec 5',
            catalysts: ['Spring festival'],
            risks: ['Channel inventory'],
            invalidationCondition: 'Wholesale price below 2000',
            targetPriceScaled: toScaledPrice(1700),
            stopLossPriceScaled: toScaledPrice(1350)
          }
        ]
      }
    })

    repos.portfolio.agentResearch.saveAnalysisResult({
      provider: 'agy',
      modelLabel: 'test-v2',
      strategyLens: 'quality_growth',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-12',
      rawResponseText: null,
      promptHash: 'hash-2',
      contextPackSummary: null,
      warnings: [],
      payload: {
        schemaVersion: 1,
        title: 'Dec 12 Quality Review',
        summary: 'Upgraded to Buy',
        marketRegime: 'recovery',
        portfolioDiagnosis: ['Strong moat'],
        actionPlan: ['Add on dips'],
        riskWarnings: ['Macro demand'],
        disclaimer: 'For reference only',
        signals: [
          {
            symbol: '600519',
            name: '贵州茅台',
            assetId: moutai.id,
            market: 'CN_A',
            currency: 'CNY',
            rawScore: 80,
            adjustedScore: 80,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 30,
            thesis: 'Direct channel expansion drives margins',
            catalysts: ['Spring festival', 'Dividend payout ratio raised'],
            risks: ['Macro demand'],
            invalidationCondition: 'Wholesale price below 2000',
            targetPriceScaled: toScaledPrice(1850),
            stopLossPriceScaled: toScaledPrice(1400)
          }
        ]
      }
    })

    // Seed local intel cache with 1 matching headline & 1 unrelated headline
    engine.run(
      `INSERT INTO intel_feeds (id, name, url, kind, region, license_note, is_builtin, enabled, created_at)
       VALUES ('feed-test', 'Test Finance RSS', 'https://example.com/rss', 'finance_rss', 'cn', 'Test', 0, 1, '2026-12-01T00:00:00.000Z')`
    )
    engine.run(
      `INSERT INTO intel_items_cache (id, feed_id, feed_name, region, title, summary_text, link_url, published_at, fetched_at)
       VALUES ('item-1', 'feed-test', 'Test Finance RSS', 'cn', '贵州茅台发布年度特别分红方案', '现金分红比例进一步提升', 'https://example.com/1', '2026-12-12T08:00:00.000Z', '2026-12-12T08:10:00.000Z')`
    )
    engine.run(
      `INSERT INTO intel_items_cache (id, feed_id, feed_name, region, title, summary_text, link_url, published_at, fetched_at)
       VALUES ('item-2', 'feed-test', 'Test Finance RSS', 'global', 'European utilities outlook steady', 'No change expected', 'https://example.com/2', '2026-12-12T08:00:00.000Z', '2026-12-12T08:10:00.000Z')`
    )

    const dossier = dossierRepo.getInstrumentDossier({ assetId: moutai.id }, 'zh-CN')
    expect(dossier.assetId).toBe(moutai.id)
    expect(dossier.symbol).toBe('600519')
    expect(dossier.name).toBe('贵州茅台')
    expect(dossier.positionSummary).not.toBeNull()
    expect(dossier.positionSummary!.accountName).toBe('中信证券主账户')
    expect(dossier.positionSummary!.quantityScaled).toBe(toScaledQty(100))
    expect(dossier.positionSummary!.marketPriceScaled).toBe(toScaledPrice(1620))
    expect(dossier.assetReview).not.toBeNull()
    expect(dossier.assetReview!.tradeMarkers.length).toBe(1)
    expect(dossier.signals.length).toBe(2)
    expect(dossier.reports.length).toBe(2)
    expect(dossier.latestReportDiff).not.toBeNull()
    expect(dossier.latestReportDiff!.scoreDelta).toBe(22)
    expect(dossier.latestReportDiff!.actionChanged).toBe(true)
    expect(dossier.latestReportDiff!.targetPriceDeltaScaled).toBe(toScaledPrice(150))
    expect(dossier.latestReportDiff!.addedRisks).toEqual(['Macro demand'])
    expect(dossier.latestReportDiff!.resolvedRisks).toEqual(['Channel inventory'])
    expect(dossier.latestReportDiff!.addedCatalysts).toEqual(['Dividend payout ratio raised'])
    expect(dossier.multiLensConsensus.lensCount).toBe(2)
    expect(dossier.multiLensConsensus.consensusState).toBe('mixed_disagreement')
    expect(dossier.matchedIntelItems.length).toBe(1)
    expect(dossier.matchedIntelItems[0].id).toBe('item-1')
  })

  it('builds complete dossier for watchlist-only and benchmark-only symbols with zero crashes when assetId is null', () => {
    const paths = makeTempStorage()
    const engine = trackEngine(new SqliteEngine(paths.realDbPath))
    initializeFreshDatabase(engine, { profile: 'real' })
    const repos = createRepositories(engine, { nowProvider: () => new Date('2026-12-12T10:00:00.000Z') })
    const dossierRepo = new DossierRepository(engine, repos.portfolio)

    const wl = repos.portfolio.addWatchlistItem({
      market: 'HK',
      symbol: '00700',
      name: '腾讯控股',
      currency: 'HKD',
      priceUnit: 'share',
      assetClass: 'equity_hk',
      targetBuyPriceScaled: toScaledPrice(360),
      thesisNote: 'WeChat ecosystem and buybacks'
    })

    repos.portfolio.agentResearch.saveAnalysisResult({
      provider: 'manual_paste',
      modelLabel: 'test',
      strategyLens: 'quality_growth',
      scope: 'investment',
      groupScopeKey: 'ALL',
      privacyMode: 'privacy_ratio_only',
      includeAmounts: false,
      asOfDate: '2026-12-12',
      rawResponseText: null,
      promptHash: 'wl-hash',
      contextPackSummary: null,
      warnings: [],
      payload: {
        schemaVersion: 1,
        title: 'Tencent Watchlist Note',
        summary: 'Attractive valuation',
        marketRegime: 'neutral',
        portfolioDiagnosis: [],
        actionPlan: [],
        riskWarnings: [],
        disclaimer: 'For reference only',
        signals: [
          {
            symbol: '00700',
            name: '腾讯控股',
            market: 'HK',
            currency: 'HKD',
            rawScore: 78,
            adjustedScore: 78,
            rawAction: 'buy',
            finalAction: 'buy',
            guardrailApplied: false,
            guardrailReason: null,
            confidence: 'high',
            horizonDays: 30,
            thesis: 'Buyback yield + gaming recovery',
            catalysts: ['Mini-program ads'],
            risks: ['Macro ad spend'],
            invalidationCondition: 'FCF declines YoY',
            targetPriceScaled: toScaledPrice(450),
            stopLossPriceScaled: toScaledPrice(310)
          }
        ]
      }
    })

    const wlDossier = dossierRepo.getInstrumentDossier({ symbol: '00700', market: 'HK' }, 'zh-CN')
    expect(wlDossier.assetId).toBeNull()
    expect(wlDossier.positionSummary).toBeNull()
    expect(wlDossier.assetReview).toBeNull()
    expect(wlDossier.watchlistItem?.id).toBe(wl.id)
    expect(wlDossier.signals.length).toBe(1)
    expect(wlDossier.reports.length).toBe(1)
    expect(wlDossier.latestReportDiff).toBeNull()
    expect(wlDossier.multiLensConsensus.consensusState).toBe('single_lens')

    // Benchmark-only symbol (builtin CSI300)
    const bmDossier = dossierRepo.getInstrumentDossier({ symbol: 'CSI300' }, 'en')
    expect(bmDossier.assetId).toBeNull()
    expect(bmDossier.symbol).toBe('000300')
    expect(bmDossier.name).toBe('CSI 300')
    expect(bmDossier.currency).toBe('CNY')
    expect(bmDossier.multiLensConsensus.consensusState).toBe('none')
  })
})
