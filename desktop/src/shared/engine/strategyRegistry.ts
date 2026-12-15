// Pure deterministic Zod-validated Declarative Local Strategy Registry Facade.
// Re-exports 100% of public types, schemas, parsers, serializers, and evaluators
// from cohesive sibling modules (strategyRegistryBuiltins / strategyRegistryCustom / strategyRegistryEvaluator).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

export {
  BUILTIN_DECLARATIVE_STRATEGIES,
  DECLARATIVE_STRATEGY_CATEGORIES,
  DECLARATIVE_STRATEGY_IDS,
  classifyStrategyEvaluationBias,
  computeStrategyConsensus,
  declarativeStrategyDefinitionSchema,
  evaluateDeclarativeStrategiesPure,
  type ComputeStrategyConsensusOptions,
  type DeclarativeStrategyCategory,
  type DeclarativeStrategyDefinition,
  type DeclarativeStrategyEvaluation,
  type DeclarativeStrategyId,
  type EvaluateDeclarativeStrategiesInput,
  type InstrumentStrategiesAndPatternsResult,
  type StrategyConsensusInputItem,
  type StrategyConsensusStance,
  type StrategyConsensusSummary,
  type StrategyEvaluationBias,
  type StrategyPosteriorWeightEntry,
  type StrategyPosteriorWeightsMap
} from './strategyRegistryBuiltins'

export {
  CUSTOM_STRATEGY_METRICS,
  CUSTOM_STRATEGY_OPERATORS,
  MAX_CUSTOM_STRATEGIES_PER_DOC,
  MAX_CUSTOM_STRATEGY_DOC_BYTES,
  customStrategyDefinitionSchema,
  customStrategyRuleSchema,
  isBuiltinDeclarativeStrategyId,
  mergeCustomStrategies,
  parseCustomStrategyDocument,
  serializeStrategiesToJson,
  serializeStrategiesToYaml,
  type CustomStrategyDefinition,
  type CustomStrategyDefinitionInput,
  type CustomStrategyMetric,
  type CustomStrategyOperator,
  type CustomStrategyRule,
  type MergedDeclarativeStrategyDefinition,
  type ParseCustomStrategyDocumentResult,
  type StrategyDefinitionSource
} from './strategyRegistryCustom'

export {
  BUILTIN_BACKTESTABLE_STRATEGIES,
  FUNDAMENTAL_STRATEGY_METRICS,
  PORTFOLIO_STATE_STRATEGY_METRICS,
  evaluateCustomStrategiesPure,
  evaluateCustomStrategyBarSignals,
  getReferencedNonBarMetrics,
  precomputeBarIndicatorSeries,
  resolveBacktestableDeclarativeStrategy,
  type CustomStrategyBarSignalsResult,
  type CustomStrategyEffectiveExitMode,
  type CustomStrategyEvaluation,
  type CustomStrategySimulationMode,
  type EvaluateCustomStrategyBarSignalsOptions,
  type PointInTimeFundamentalRecord,
  type PrecomputedBarIndicatorSeries
} from './strategyRegistryEvaluator'
