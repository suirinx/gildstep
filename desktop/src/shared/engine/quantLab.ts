// Pure deterministic Zero-LLM Quant Engine Facade for Gildstep.
// Re-exports 100% of public types, constants, screeners, rotation, and backtest engines
// from cohesive sibling modules (quantLabShared / quantLabScreener / quantLabBacktest / quantLabCustomBacktest).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

export type {
  CustomStrategySimulationMode,
  PointInTimeFundamentalRecord
} from './strategyRegistry'

export {
  BUILTIN_QUANT_ETF_UNIVERSE,
  getLocalizedBuiltinQuantEtfName,
  type BuiltinQuantEtfDefinition
} from './quantLabShared'

export {
  computeEtfDualMomentumRotationPure,
  runMultiFactorScreenerPure,
  type ComputeEtfRotationInput,
  type EtfRotationEntryInput,
  type QuantScreenerEnhancedItem,
  type QuantScreenerEnhancedResult,
  type QuantScreenerEntryInput,
  type QuantScreenerFactorSource,
  type QuantScreenerFundamentalsInput,
  type RunMultiFactorScreenerInput
} from './quantLabScreener'

export {
  computeWalkForwardSplitPure,
  runCostAwareBacktestPure,
  type RunCostAwareBacktestInput
} from './quantLabBacktest'

export {
  runCustomStrategyBacktestPure,
  type CustomStrategyBacktestBlockedReason,
  type CustomStrategyBacktestComputeMode,
  type CustomStrategyBacktestEquityPoint,
  type CustomStrategyBacktestExecutionMode,
  type CustomStrategyBacktestExitReason,
  type CustomStrategyBacktestInput,
  type CustomStrategyBacktestResult,
  type CustomStrategyBacktestSummary,
  type CustomStrategyBacktestTrade,
  type CustomStrategyOverfitRisk,
  type CustomStrategyWalkForwardReport,
  type CustomStrategyWalkForwardRollingWindow,
  type CustomStrategyWalkForwardSegment,
  type CustomStrategyWalkForwardValidationKind,
  type CustomStrategyWorkerExecutionInfo
} from './quantLabCustomBacktest'
