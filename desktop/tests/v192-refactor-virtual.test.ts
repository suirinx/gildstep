import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as strategyRegistry from '@shared/engine/strategyRegistry'
import * as strategyRegistryBuiltins from '@shared/engine/strategyRegistryBuiltins'
import * as strategyRegistryCustom from '@shared/engine/strategyRegistryCustom'
import * as strategyRegistryEvaluator from '@shared/engine/strategyRegistryEvaluator'
import type {
  CustomStrategyBarSignalsResult,
  CustomStrategyDefinition,
  CustomStrategyDefinitionInput,
  CustomStrategyEffectiveExitMode,
  CustomStrategyEvaluation,
  CustomStrategyMetric,
  CustomStrategyOperator,
  CustomStrategyRule,
  CustomStrategySimulationMode,
  DeclarativeStrategyCategory,
  DeclarativeStrategyDefinition,
  DeclarativeStrategyEvaluation,
  DeclarativeStrategyId,
  EvaluateCustomStrategyBarSignalsOptions,
  EvaluateDeclarativeStrategiesInput,
  InstrumentStrategiesAndPatternsResult,
  MergedDeclarativeStrategyDefinition,
  ParseCustomStrategyDocumentResult,
  PointInTimeFundamentalRecord,
  PrecomputedBarIndicatorSeries,
  StrategyDefinitionSource
} from '@shared/engine/strategyRegistry'
import * as quantLab from '@shared/engine/quantLab'
import * as quantLabShared from '@shared/engine/quantLabShared'
import * as quantLabScreener from '@shared/engine/quantLabScreener'
import * as quantLabBacktest from '@shared/engine/quantLabBacktest'
import * as quantLabCustomBacktest from '@shared/engine/quantLabCustomBacktest'
import type {
  BuiltinQuantEtfDefinition,
  ComputeEtfRotationInput,
  CustomStrategyBacktestBlockedReason,
  CustomStrategyBacktestComputeMode,
  CustomStrategyBacktestEquityPoint,
  CustomStrategyBacktestExecutionMode,
  CustomStrategyBacktestExitReason,
  CustomStrategyBacktestInput,
  CustomStrategyBacktestResult,
  CustomStrategyBacktestSummary,
  CustomStrategyBacktestTrade,
  CustomStrategyOverfitRisk,
  CustomStrategyWalkForwardReport,
  CustomStrategyWalkForwardRollingWindow,
  CustomStrategyWalkForwardSegment,
  CustomStrategyWalkForwardValidationKind,
  CustomStrategyWorkerExecutionInfo,
  EtfRotationEntryInput,
  QuantScreenerEnhancedItem,
  QuantScreenerEnhancedResult,
  QuantScreenerEntryInput,
  QuantScreenerFactorSource,
  QuantScreenerFundamentalsInput,
  RunCostAwareBacktestInput,
  RunMultiFactorScreenerInput
} from '@shared/engine/quantLab'
import * as brokerSyncParsers from '@shared/engine/brokerSyncParsers'
import * as brokerParserUtils from '@shared/engine/brokerParserUtils'
import * as brokerParserIbkr from '@shared/engine/brokerParserIbkr'
import * as brokerParserSchwab from '@shared/engine/brokerParserSchwab'
import * as brokerParserFirstrade from '@shared/engine/brokerParserFirstrade'
import type {
  BrokerNormalizedOptionPosition,
  BrokerNormalizedSnapshot,
  BrokerOptionPutCall,
  BrokerOptionSide,
  BrokerOptionStrategyHint,
  ParsedOccOptionSymbol
} from '@shared/engine/brokerSyncParsers'
import {
  DEFAULT_VIRTUAL_OVERSCAN,
  DEFAULT_VIRTUAL_THRESHOLD,
  computeVirtualWindow
} from '@shared/engine/virtualWindow'

const ENGINE_DIR = path.resolve(__dirname, '../src/shared/engine')
const RENDERER_DIR = path.resolve(__dirname, '../src/renderer')

function countFileLines(filePath: string): number {
  return fs.readFileSync(filePath, 'utf8').split(/\r?\n/).length
}

describe('Gildstep v1.9.2 Monolith Modularization & Export Parity', () => {
  it('enforces line-count ceilings on strategyRegistry.ts, quantLab.ts, and brokerSyncParsers.ts', () => {
    const strategyLines = countFileLines(path.join(ENGINE_DIR, 'strategyRegistry.ts'))
    const quantLines = countFileLines(path.join(ENGINE_DIR, 'quantLab.ts'))
    const brokerLines = countFileLines(path.join(ENGINE_DIR, 'brokerSyncParsers.ts'))

    expect(strategyLines).toBeLessThan(1000)
    expect(quantLines).toBeLessThan(1000)
    expect(brokerLines).toBeLessThan(900)

    const extractedSiblings = [
      'strategyRegistryBuiltins.ts',
      'strategyRegistryCustom.ts',
      'strategyRegistryEvaluator.ts',
      'quantLabShared.ts',
      'quantLabScreener.ts',
      'quantLabBacktest.ts',
      'quantLabCustomBacktest.ts',
      'brokerParserUtils.ts',
      'brokerParserIbkr.ts',
      'brokerParserSchwab.ts',
      'brokerParserFirstrade.ts'
    ]
    for (const rel of extractedSiblings) {
      expect(fs.existsSync(path.join(ENGINE_DIR, rel)), `${rel} must exist`).toBe(true)
    }
  })

  it('guarantees 100% runtime & type export parity for strategyRegistry.ts', () => {
    const expectedValueExports = [
      'BUILTIN_BACKTESTABLE_STRATEGIES',
      'BUILTIN_DECLARATIVE_STRATEGIES',
      'CUSTOM_STRATEGY_METRICS',
      'CUSTOM_STRATEGY_OPERATORS',
      'DECLARATIVE_STRATEGY_CATEGORIES',
      'DECLARATIVE_STRATEGY_IDS',
      'FUNDAMENTAL_STRATEGY_METRICS',
      'MAX_CUSTOM_STRATEGIES_PER_DOC',
      'MAX_CUSTOM_STRATEGY_DOC_BYTES',
      'PORTFOLIO_STATE_STRATEGY_METRICS',
      'classifyStrategyEvaluationBias',
      'computeStrategyConsensus',
      'customStrategyDefinitionSchema',
      'customStrategyRuleSchema',
      'declarativeStrategyDefinitionSchema',
      'evaluateCustomStrategiesPure',
      'evaluateCustomStrategyBarSignals',
      'evaluateDeclarativeStrategiesPure',
      'getReferencedNonBarMetrics',
      'isBuiltinDeclarativeStrategyId',
      'mergeCustomStrategies',
      'parseCustomStrategyDocument',
      'precomputeBarIndicatorSeries',
      'resolveBacktestableDeclarativeStrategy',
      'serializeStrategiesToJson',
      'serializeStrategiesToYaml'
    ]

    expect(Object.keys(strategyRegistry).sort()).toEqual(expectedValueExports)

    // Reference identity against cohesive sibling modules
    expect(strategyRegistry.BUILTIN_DECLARATIVE_STRATEGIES).toBe(
      strategyRegistryBuiltins.BUILTIN_DECLARATIVE_STRATEGIES
    )
    expect(strategyRegistry.evaluateDeclarativeStrategiesPure).toBe(
      strategyRegistryBuiltins.evaluateDeclarativeStrategiesPure
    )
    expect(strategyRegistry.parseCustomStrategyDocument).toBe(
      strategyRegistryCustom.parseCustomStrategyDocument
    )
    expect(strategyRegistry.mergeCustomStrategies).toBe(
      strategyRegistryCustom.mergeCustomStrategies
    )
    expect(strategyRegistry.evaluateCustomStrategyBarSignals).toBe(
      strategyRegistryEvaluator.evaluateCustomStrategyBarSignals
    )
    expect(strategyRegistry.evaluateCustomStrategiesPure).toBe(
      strategyRegistryEvaluator.evaluateCustomStrategiesPure
    )
    expect(strategyRegistry.BUILTIN_BACKTESTABLE_STRATEGIES).toBe(
      strategyRegistryEvaluator.BUILTIN_BACKTESTABLE_STRATEGIES
    )

    // Compile-time type parity assertions
    const typeChecks: {
      cat: DeclarativeStrategyCategory
      id: DeclarativeStrategyId
      metric: CustomStrategyMetric
      op: CustomStrategyOperator
      src: StrategyDefinitionSource
      simMode: CustomStrategySimulationMode
      exitMode: CustomStrategyEffectiveExitMode
      def?: DeclarativeStrategyDefinition
      evalInput?: EvaluateDeclarativeStrategiesInput
      evalRes?: DeclarativeStrategyEvaluation
      patRes?: InstrumentStrategiesAndPatternsResult
      rule?: CustomStrategyRule
      customDef?: CustomStrategyDefinition
      customDefIn?: CustomStrategyDefinitionInput
      merged?: MergedDeclarativeStrategyDefinition
      parseRes?: ParseCustomStrategyDocumentResult
      customEval?: CustomStrategyEvaluation
      series?: PrecomputedBarIndicatorSeries
      pit?: PointInTimeFundamentalRecord
      sigOpts?: EvaluateCustomStrategyBarSignalsOptions
      sigRes?: CustomStrategyBarSignalsResult
    } = {
      cat: 'trend',
      id: 'ma_golden_cross',
      metric: 'close',
      op: 'gt',
      src: 'custom',
      simMode: 'historical_strict',
      exitMode: 'explicit_exit_rules'
    }
    expect(typeChecks.cat).toBe('trend')
  })

  it('guarantees 100% runtime & type export parity for quantLab.ts', () => {
    const expectedValueExports = [
      'BUILTIN_QUANT_ETF_UNIVERSE',
      'computeEtfDualMomentumRotationPure',
      'computeWalkForwardSplitPure',
      'getLocalizedBuiltinQuantEtfName',
      'runCostAwareBacktestPure',
      'runCustomStrategyBacktestPure',
      'runMultiFactorScreenerPure'
    ]

    expect(Object.keys(quantLab).sort()).toEqual(expectedValueExports)

    expect(quantLab.BUILTIN_QUANT_ETF_UNIVERSE).toBe(quantLabShared.BUILTIN_QUANT_ETF_UNIVERSE)
    expect(quantLab.getLocalizedBuiltinQuantEtfName).toBe(
      quantLabShared.getLocalizedBuiltinQuantEtfName
    )
    expect(quantLab.runMultiFactorScreenerPure).toBe(quantLabScreener.runMultiFactorScreenerPure)
    expect(quantLab.computeEtfDualMomentumRotationPure).toBe(
      quantLabScreener.computeEtfDualMomentumRotationPure
    )
    expect(quantLab.computeWalkForwardSplitPure).toBe(quantLabBacktest.computeWalkForwardSplitPure)
    expect(quantLab.runCostAwareBacktestPure).toBe(quantLabBacktest.runCostAwareBacktestPure)
    expect(quantLab.runCustomStrategyBacktestPure).toBe(
      quantLabCustomBacktest.runCustomStrategyBacktestPure
    )

    // Compile-time type parity assertions
    const typeChecks: {
      factorSource: QuantScreenerFactorSource
      execMode: CustomStrategyBacktestExecutionMode
      exitReason: CustomStrategyBacktestExitReason
      overfit: CustomStrategyOverfitRisk
      blocked: CustomStrategyBacktestBlockedReason
      computeMode: CustomStrategyBacktestComputeMode
      wfKind: CustomStrategyWalkForwardValidationKind
      etf?: BuiltinQuantEtfDefinition
      fundIn?: QuantScreenerFundamentalsInput
      scrItem?: QuantScreenerEnhancedItem
      scrRes?: QuantScreenerEnhancedResult
      scrEntry?: QuantScreenerEntryInput
      scrIn?: RunMultiFactorScreenerInput
      rotEntry?: EtfRotationEntryInput
      rotIn?: ComputeEtfRotationInput
      btIn?: RunCostAwareBacktestInput
      rollWin?: CustomStrategyWalkForwardRollingWindow
      workerInfo?: CustomStrategyWorkerExecutionInfo
      customBtIn?: CustomStrategyBacktestInput
      eqPt?: CustomStrategyBacktestEquityPoint
      trade?: CustomStrategyBacktestTrade
      summary?: CustomStrategyBacktestSummary
      wfSeg?: CustomStrategyWalkForwardSegment
      wfRep?: CustomStrategyWalkForwardReport
      customBtRes?: CustomStrategyBacktestResult
    } = {
      factorSource: 'real_fundamentals',
      execMode: 'next_open',
      exitReason: 'strategy_exit',
      overfit: 'low',
      blocked: 'missing_point_in_time_fundamentals',
      computeMode: 'inline',
      wfKind: 'holdout_70_30_plus_rolling'
    }
    expect(typeChecks.execMode).toBe('next_open')
  })

  it('guarantees 100% runtime & type export parity for brokerSyncParsers.ts', () => {
    const expectedValueExports = [
      'classifyOptionPositions',
      'cleanNumericToken',
      'computeOptionDteDays',
      'inferBrokerMarket',
      'normalizeBrokerCurrency',
      'normalizeBrokerDate',
      'normalizeBrokerSymbol',
      'parseBrokerExportContent',
      'parseFirstradeExport',
      'parseIbkrFlexXml',
      'parseOccOptionSymbol',
      'parseSchwabExport'
    ]

    expect(Object.keys(brokerSyncParsers).sort()).toEqual(expectedValueExports)

    expect(brokerSyncParsers.normalizeBrokerCurrency).toBe(
      brokerParserUtils.normalizeBrokerCurrency
    )
    expect(brokerSyncParsers.parseOccOptionSymbol).toBe(brokerParserUtils.parseOccOptionSymbol)
    expect(brokerSyncParsers.classifyOptionPositions).toBe(
      brokerParserUtils.classifyOptionPositions
    )
    expect(brokerSyncParsers.parseIbkrFlexXml).toBe(brokerParserIbkr.parseIbkrFlexXml)
    expect(brokerSyncParsers.parseSchwabExport).toBe(brokerParserSchwab.parseSchwabExport)
    expect(brokerSyncParsers.parseFirstradeExport).toBe(
      brokerParserFirstrade.parseFirstradeExport
    )

    // Compile-time type parity assertions
    const typeChecks: {
      putCall: BrokerOptionPutCall
      side: BrokerOptionSide
      hint: BrokerOptionStrategyHint
      parsed?: ParsedOccOptionSymbol
      optPos?: BrokerNormalizedOptionPosition
      snap?: BrokerNormalizedSnapshot
    } = {
      putCall: 'CALL',
      side: 'LONG',
      hint: 'covered_call'
    }
    expect(typeChecks.putCall).toBe('CALL')
  })
})

describe('Gildstep v1.9.2 Zero-Dependency Windowed Virtual Table Math', () => {
  it('exports default constants and re-exports computeVirtualWindow from useVirtualRows hook', () => {
    expect(DEFAULT_VIRTUAL_OVERSCAN).toBe(10)
    expect(DEFAULT_VIRTUAL_THRESHOLD).toBe(60)
    const hookSrc = fs.readFileSync(path.join(RENDERER_DIR, 'hooks/useVirtualRows.ts'), 'utf8')
    expect(hookSrc).toContain('export function useVirtualRows')
    expect(hookSrc).toContain('computeVirtualWindow')
  })

  it('passes through full unwindowed range when itemCount <= threshold', () => {
    const empty = computeVirtualWindow({
      itemCount: 0,
      rowHeight: 56,
      scrollTop: 0,
      viewportHeight: 600
    })
    expect(empty).toEqual({
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
      isVirtualized: false
    })

    const atThreshold = computeVirtualWindow({
      itemCount: 60,
      rowHeight: 56,
      scrollTop: 500,
      viewportHeight: 560,
      overscan: 10,
      threshold: 60
    })
    expect(atThreshold).toEqual({
      startIndex: 0,
      endIndex: 60,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 60 * 56,
      isVirtualized: false
    })
  })

  it('passes through full unwindowed range in SSR / test environments where viewportHeight === 0', () => {
    const ssr5000 = computeVirtualWindow({
      itemCount: 5000,
      rowHeight: 56,
      scrollTop: 0,
      viewportHeight: 0,
      overscan: 10,
      threshold: 60
    })
    expect(ssr5000).toEqual({
      startIndex: 0,
      endIndex: 5000,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 5000 * 56,
      isVirtualized: false
    })
  })

  it('computes exact visible window slice and top/bottom spacer pixels for a 5,000-row table', () => {
    const rowHeight = 52
    const itemCount = 5000
    const viewportHeight = 520 // 10 visible rows
    const overscan = 10

    // 1. Top of scroll container
    const topWin = computeVirtualWindow({
      itemCount,
      rowHeight,
      scrollTop: 0,
      viewportHeight,
      overscan,
      threshold: 60
    })
    expect(topWin.isVirtualized).toBe(true)
    expect(topWin.startIndex).toBe(0)
    expect(topWin.endIndex).toBe(20) // 10 visible + 10 bottom overscan
    expect(topWin.topSpacerPx).toBe(0)
    expect(topWin.bottomSpacerPx).toBe((itemCount - 20) * rowHeight)
    expect(
      topWin.topSpacerPx + (topWin.endIndex - topWin.startIndex) * rowHeight + topWin.bottomSpacerPx
    ).toBe(itemCount * rowHeight)

    // 2. Deep mid-scroll (row 1000)
    const midWin = computeVirtualWindow({
      itemCount,
      rowHeight,
      scrollTop: 1000 * rowHeight,
      viewportHeight,
      overscan,
      threshold: 60
    })
    expect(midWin.isVirtualized).toBe(true)
    expect(midWin.startIndex).toBe(990)
    expect(midWin.endIndex).toBe(1020)
    expect(midWin.topSpacerPx).toBe(990 * rowHeight)
    expect(midWin.bottomSpacerPx).toBe((itemCount - 1020) * rowHeight)
    expect(midWin.endIndex - midWin.startIndex).toBe(30) // minimal DOM nodes
    expect(
      midWin.topSpacerPx + (midWin.endIndex - midWin.startIndex) * rowHeight + midWin.bottomSpacerPx
    ).toBe(itemCount * rowHeight)

    // 3. Sub-row partial scroll offset covers both partially visible top and bottom rows
    const partialWin = computeVirtualWindow({
      itemCount,
      rowHeight: 52,
      scrollTop: 26,
      viewportHeight: 500,
      overscan: 0,
      threshold: 60
    })
    expect(partialWin.startIndex).toBe(0)
    expect(partialWin.endIndex).toBe(11) // ceil((26 + 500) / 52) === 11
    expect(partialWin.topSpacerPx).toBe(0)
    expect(partialWin.bottomSpacerPx).toBe((itemCount - 11) * 52)

    // 4. Bottom / overscroll clamp
    const bottomWin = computeVirtualWindow({
      itemCount,
      rowHeight,
      scrollTop: 999_999_999,
      viewportHeight,
      overscan,
      threshold: 60
    })
    expect(bottomWin.isVirtualized).toBe(true)
    expect(bottomWin.startIndex).toBe(4980)
    expect(bottomWin.endIndex).toBe(5000)
    expect(bottomWin.topSpacerPx).toBe(4980 * rowHeight)
    expect(bottomWin.bottomSpacerPx).toBe(0)
    expect(
      bottomWin.topSpacerPx +
        (bottomWin.endIndex - bottomWin.startIndex) * rowHeight +
        bottomWin.bottomSpacerPx
    ).toBe(itemCount * rowHeight)

    // 5. Defensive clamping for negative scrollTop
    const negScrollWin = computeVirtualWindow({
      itemCount,
      rowHeight,
      scrollTop: -200,
      viewportHeight,
      overscan,
      threshold: 60
    })
    expect(negScrollWin).toEqual(topWin)
  })

  it('wires useVirtualRows into ActivitiesExplorerPanel.tsx and HoldingsView.tsx', () => {
    const activitiesSrc = fs.readFileSync(
      path.join(RENDERER_DIR, 'components/v19/ActivitiesExplorerPanel.tsx'),
      'utf8'
    )
    const holdingsSrc = fs.readFileSync(path.join(RENDERER_DIR, 'views/HoldingsView.tsx'), 'utf8')

    expect(activitiesSrc).toContain('useVirtualRows')
    expect(activitiesSrc).toContain('data-virtual-spacer="top"')
    expect(activitiesSrc).toContain('data-virtual-spacer="bottom"')

    expect(holdingsSrc).toContain('useVirtualRows')
    expect(holdingsSrc).toContain('data-virtual-spacer="top"')
    expect(holdingsSrc).toContain('data-virtual-spacer="bottom"')
    // Preserve critical HoldingsView tabs & Split modal untouched
    expect(holdingsSrc).toContain('holdings-insights-tab')
    expect(holdingsSrc).toContain('holdings-activities-tab')
    expect(holdingsSrc).toContain('holdings-broker-live-tab')
    expect(holdingsSrc).toContain('StockSplitModal')
  })
})
