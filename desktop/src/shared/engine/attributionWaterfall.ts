// Pure deterministic Return Attribution Waterfall, Data Health Summary,
// and Four-Bucket Liquidity/Purpose View engine (v0.7).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { tShared } from '../i18n/core'
import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  AssetClass,
  BackupDrillStatus,
  BackupSandboxDrillResult,
  CurrencyCode,
  DataHealthGrade,
  DataHealthIssue,
  DataHealthSummary,
  FourBucketHoldingItem,
  FourBucketId,
  FourBucketItem,
  FourBucketLiquidityResult,
  ReturnAttributionWaterfallItem,
  ReturnAttributionWaterfallResult,
  ReturnAttributionWaterfallStep,
  ViewScope
} from '../types/domain'
import { FOUR_BUCKET_IDS } from '../types/domain'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

// ---------------------------------------------------------------------------
// 1. Expandable Return Attribution Waterfall (Exact BigInt Conservation)
// ---------------------------------------------------------------------------

export interface WaterfallBreakdownInputItem {
  assetId?: string | null
  symbol?: string | null
  label: string
  amountBaseMinor: number
}

export interface ComputeReturnAttributionWaterfallInput {
  scope: ViewScope
  groupScopeKey: string
  fromDate: string | null
  toDate: string | null
  baseCurrency: CurrencyCode
  openingNetWorthMinor: number
  closingNetWorthMinor: number
  netExternalFlowMinor: number
  priceGainMinor: number
  fxGainMinor: number
  incomeMinor: number
  /** Positive magnitude of fees and taxes subtracted from net worth change */
  feeAndTaxMinor: number
  flowBreakdown?: WaterfallBreakdownInputItem[]
  priceBreakdown?: WaterfallBreakdownInputItem[]
  fxBreakdown?: WaterfallBreakdownInputItem[]
  incomeBreakdown?: WaterfallBreakdownInputItem[]
  feeBreakdown?: WaterfallBreakdownInputItem[]
  residualBreakdown?: WaterfallBreakdownInputItem[]
  hasSufficientHistory?: boolean
  hasScopedHistory?: boolean
  openingValuationComplete?: boolean
  closingValuationComplete?: boolean
  /** Explicitly identifies whether opening net worth comes from an established prior snapshot or only an initial checkpoint */
  openingBaselineMode?: 'established' | 'initial_checkpoint_only' | 'missing'
  hasUnexplainedOpeningCheckpoint?: boolean
  /** Non-return calibration/checkpoint adjustment separated outside investmentReturnMinor */
  calibrationAdjustmentMinor?: number
  insufficientReason?: string | null
}

function buildBreakdownItems(
  items: WaterfallBreakdownInputItem[] | undefined,
  stepTotalBig: bigint
): ReturnAttributionWaterfallItem[] {
  if (!items || items.length === 0) return []
  const absTotal = stepTotalBig < 0n ? -stepTotalBig : stepTotalBig

  return items
    .filter((item) => item.amountBaseMinor !== 0)
    .map((item) => {
      const amtBig = BigInt(Math.trunc(item.amountBaseMinor))
      const shareOfStepBps =
        absTotal > 0n
          ? toSafeNumber(mulDivHalfEven(amtBig, BPS_SCALE_BIGINT, absTotal), 'waterfall.shareBps')
          : null
      return {
        assetId: item.assetId ?? null,
        symbol: item.symbol ?? null,
        label: item.label,
        amountBaseMinor: toSafeNumber(amtBig, 'waterfall.itemAmount'),
        shareOfStepBps
      }
    })
    .sort((a, b) => Math.abs(b.amountBaseMinor) - Math.abs(a.amountBaseMinor))
}

/**
 * Computes the expandable Return Attribution Waterfall with exact integer conservation:
 * `openingNetWorthMinor + netExternalFlowMinor + priceGainMinor + fxGainMinor + incomeMinor - feeAndTaxMinor + residualMinor === closingNetWorthMinor`
 */
export function computeReturnAttributionWaterfall(
  input: ComputeReturnAttributionWaterfallInput,
  locale: AppLocale = getAppLocale()
): ReturnAttributionWaterfallResult {
  const hasScopedHistory =
    input.hasScopedHistory !== undefined
      ? input.hasScopedHistory
      : input.hasSufficientHistory !== false
  const openingValuationComplete = input.openingValuationComplete !== false
  const closingValuationComplete = input.closingValuationComplete !== false
  const openingBaselineMode: 'established' | 'initial_checkpoint_only' | 'missing' =
    input.openingBaselineMode ??
    (input.hasUnexplainedOpeningCheckpoint === true
      ? 'initial_checkpoint_only'
      : !hasScopedHistory || !input.fromDate
        ? 'missing'
        : 'established')
  const calibrationAdjBig = BigInt(Math.trunc(input.calibrationAdjustmentMinor ?? 0))

  const openingBig = BigInt(Math.trunc(input.openingNetWorthMinor))
  const closingBig = BigInt(Math.trunc(input.closingNetWorthMinor))

  const isEndpointDataInsufficient =
    !hasScopedHistory ||
    !openingValuationComplete ||
    !closingValuationComplete ||
    openingBaselineMode !== 'established' ||
    !input.fromDate ||
    !input.toDate

  if (isEndpointDataInsufficient) {
    const reasons: string[] = []
    if (openingBaselineMode === 'initial_checkpoint_only') {
      reasons.push(tShared(locale, 'backend:attributionCheckpoint'))
    } else if (!hasScopedHistory || !input.fromDate || !input.toDate || openingBaselineMode === 'missing') {
      reasons.push(tShared(locale, 'backend:attributionMissingSnapshot'))
    }
    if (!openingValuationComplete) {
      reasons.push(tShared(locale, 'backend:attributionOpeningGap'))
    }
    if (!closingValuationComplete) {
      reasons.push(tShared(locale, 'backend:attributionClosingGap'))
    }

    const zeroSteps: ReturnAttributionWaterfallStep[] = [
      {
        kind: 'opening',
        label: tShared(locale, 'backend:attributionOpening'),
        signedContributionMinor: openingValuationComplete
          ? toSafeNumber(openingBig, 'waterfall.opening')
          : 0,
        amountMinor: openingValuationComplete
          ? toSafeNumber(openingBig < 0n ? -openingBig : openingBig, 'waterfall.openingAbs')
          : 0,
        runningTotalMinor: openingValuationComplete
          ? toSafeNumber(openingBig, 'waterfall.running.opening')
          : 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'net_external_flow',
        label: tShared(locale, 'backend:attributionNetFlows'),
        signedContributionMinor: 0,
        amountMinor: 0,
        runningTotalMinor: 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'price_gain',
        label: tShared(locale, 'backend:attributionPrice'),
        signedContributionMinor: 0,
        amountMinor: 0,
        runningTotalMinor: 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'fx_gain',
        label: tShared(locale, 'backend:attributionCurrency'),
        signedContributionMinor: 0,
        amountMinor: 0,
        runningTotalMinor: 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'income',
        label: tShared(locale, 'backend:attributionIncome'),
        signedContributionMinor: 0,
        amountMinor: 0,
        runningTotalMinor: 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'fee_and_tax',
        label: tShared(locale, 'backend:attributionFees'),
        signedContributionMinor: 0,
        amountMinor: 0,
        runningTotalMinor: 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'residual',
        label: tShared(locale, 'backend:attributionResidual'),
        signedContributionMinor: 0,
        amountMinor: 0,
        runningTotalMinor: 0,
        expandable: false,
        breakdown: []
      },
      {
        kind: 'closing',
        label: tShared(locale, 'backend:attributionClosing'),
        signedContributionMinor: closingValuationComplete
          ? toSafeNumber(closingBig, 'waterfall.closing')
          : 0,
        amountMinor: closingValuationComplete
          ? toSafeNumber(closingBig < 0n ? -closingBig : closingBig, 'waterfall.closingAbs')
          : 0,
        runningTotalMinor: closingValuationComplete
          ? toSafeNumber(closingBig, 'waterfall.running.closing')
          : 0,
        expandable: false,
        breakdown: []
      }
    ]

    return {
      scope: input.scope,
      groupScopeKey: input.groupScopeKey,
      fromDate: input.fromDate,
      toDate: input.toDate,
      baseCurrency: input.baseCurrency,
      openingNetWorthMinor: openingValuationComplete
        ? toSafeNumber(openingBig, 'waterfall.openingNetWorthMinor')
        : 0,
      netExternalFlowMinor: 0,
      priceGainMinor: 0,
      fxGainMinor: 0,
      incomeMinor: 0,
      feeAndTaxMinor: 0,
      residualMinor: 0,
      closingNetWorthMinor: closingValuationComplete
        ? toSafeNumber(closingBig, 'waterfall.closingNetWorthMinor')
        : 0,
      conservationExact: false,
      hasScopedHistory,
      openingValuationComplete,
      closingValuationComplete,
      openingBaselineMode,
      calibrationAdjustmentMinor: toSafeNumber(calibrationAdjBig, 'waterfall.calibrationAdj'),
      netChangeMinor: 0,
      investmentReturnMinor: 0,
      steps: zeroSteps,
      status: 'insufficient_data',
      statusReason:
        input.insufficientReason ??
        tShared(locale, 'backend:attributionPaused', { reasons: reasons.join(locale === 'en' ? '. ' : '，') })
    }
  }

  const netFlowBig = BigInt(Math.trunc(input.netExternalFlowMinor))
  const priceBig = BigInt(Math.trunc(input.priceGainMinor))
  const fxBig = BigInt(Math.trunc(input.fxGainMinor))
  const incomeBig = BigInt(Math.trunc(input.incomeMinor))
  const feeAndTaxBig = BigInt(Math.trunc(input.feeAndTaxMinor))

  const explainedClosingBig =
    openingBig + netFlowBig + priceBig + fxBig + incomeBig - feeAndTaxBig + calibrationAdjBig
  const residualBig = closingBig - explainedClosingBig

  const conservedBig =
    openingBig +
    netFlowBig +
    priceBig +
    fxBig +
    incomeBig -
    feeAndTaxBig +
    calibrationAdjBig +
    residualBig
  const conservationExact = conservedBig === closingBig

  const netChangeBig = closingBig - openingBig
  // calibrationAdjustmentMinor is excluded from investmentReturnMinor so initial/manual checkpoints never inflate returns
  const investmentReturnBig = priceBig + fxBig + incomeBig - feeAndTaxBig + residualBig

  let running = openingBig
  const steps: ReturnAttributionWaterfallStep[] = [
    {
      kind: 'opening',
      label: tShared(locale, 'backend:attributionOpening'),
      signedContributionMinor: toSafeNumber(openingBig, 'waterfall.opening'),
      amountMinor: toSafeNumber(openingBig < 0n ? -openingBig : openingBig, 'waterfall.openingAbs'),
      runningTotalMinor: toSafeNumber(running, 'waterfall.running.opening'),
      expandable: false,
      breakdown: []
    }
  ]

  const pushDeltaStep = (
    kind: ReturnAttributionWaterfallStep['kind'],
    label: string,
    signedDeltaBig: bigint,
    rawItems?: WaterfallBreakdownInputItem[]
  ): void => {
    running += signedDeltaBig
    const breakdown = buildBreakdownItems(rawItems, signedDeltaBig)
    steps.push({
      kind,
      label,
      signedContributionMinor: toSafeNumber(signedDeltaBig, `waterfall.${kind}`),
      amountMinor: toSafeNumber(
        signedDeltaBig < 0n ? -signedDeltaBig : signedDeltaBig,
        `waterfall.${kind}.abs`
      ),
      runningTotalMinor: toSafeNumber(running, `waterfall.running.${kind}`),
      expandable: breakdown.length > 0,
      breakdown
    })
  }

  pushDeltaStep('net_external_flow', tShared(locale, 'backend:attributionNetFlows'), netFlowBig, input.flowBreakdown)
  pushDeltaStep('price_gain', tShared(locale, 'backend:attributionPrice'), priceBig, input.priceBreakdown)
  pushDeltaStep('fx_gain', tShared(locale, 'backend:attributionCurrency'), fxBig, input.fxBreakdown)
  pushDeltaStep('income', tShared(locale, 'backend:attributionIncome'), incomeBig, input.incomeBreakdown)
  pushDeltaStep('fee_and_tax', tShared(locale, 'backend:attributionFees'), -feeAndTaxBig, input.feeBreakdown)
  pushDeltaStep('residual', tShared(locale, 'backend:attributionResidual'), calibrationAdjBig + residualBig, input.residualBreakdown)

  steps.push({
    kind: 'closing',
    label: tShared(locale, 'backend:attributionClosing'),
    signedContributionMinor: toSafeNumber(closingBig, 'waterfall.closing'),
    amountMinor: toSafeNumber(closingBig < 0n ? -closingBig : closingBig, 'waterfall.closingAbs'),
    runningTotalMinor: toSafeNumber(closingBig, 'waterfall.running.closing'),
    expandable: false,
    breakdown: []
  })

  return {
    scope: input.scope,
    groupScopeKey: input.groupScopeKey,
    fromDate: input.fromDate,
    toDate: input.toDate,
    baseCurrency: input.baseCurrency,
    openingNetWorthMinor: toSafeNumber(openingBig, 'waterfall.openingNetWorthMinor'),
    netExternalFlowMinor: toSafeNumber(netFlowBig, 'waterfall.netExternalFlowMinor'),
    priceGainMinor: toSafeNumber(priceBig, 'waterfall.priceGainMinor'),
    fxGainMinor: toSafeNumber(fxBig, 'waterfall.fxGainMinor'),
    incomeMinor: toSafeNumber(incomeBig, 'waterfall.incomeMinor'),
    feeAndTaxMinor: toSafeNumber(feeAndTaxBig, 'waterfall.feeAndTaxMinor'),
    residualMinor: toSafeNumber(residualBig, 'waterfall.residualMinor'),
    closingNetWorthMinor: toSafeNumber(closingBig, 'waterfall.closingNetWorthMinor'),
    conservationExact,
    hasScopedHistory,
    openingValuationComplete,
    closingValuationComplete,
    openingBaselineMode,
    calibrationAdjustmentMinor: toSafeNumber(calibrationAdjBig, 'waterfall.calibrationAdj'),
    netChangeMinor: toSafeNumber(netChangeBig, 'waterfall.netChangeMinor'),
    investmentReturnMinor: toSafeNumber(investmentReturnBig, 'waterfall.investmentReturnMinor'),
    steps,
    status: 'ok',
    statusReason: null
  }
}

// ---------------------------------------------------------------------------
// 2. Data Health Summary
// ---------------------------------------------------------------------------

export interface ComputeDataHealthSummaryInput {
  asOfDate: string
  totalTrackedAssets: number
  valuedAssetsCount: number
  staleQuoteCount: number
  missingPriceCount: number
  missingFxCount?: number
  staleFxCount?: number
  snapshotDates: string[]
  dirtySnapshotCount?: number
  lastBackupDrill: BackupSandboxDrillResult | null
  retroEditWarningCount?: number
  maxSnapshotGapDays?: number
  maxBackupDrillAgeDays?: number
}

function diffIsoDays(earlierIsoDate: string, laterIsoDate: string): number {
  const a = Date.parse(`${earlierIsoDate.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${laterIsoDate.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

/**
 * Computes portfolio data health metrics and grades overall data reliability
 * as `healthy | attention | degraded`.
 */
export function computeDataHealthSummary(
  input: ComputeDataHealthSummaryInput,
  locale: AppLocale = getAppLocale()
): DataHealthSummary {
  const totalTracked = Math.max(0, Math.trunc(input.totalTrackedAssets))
  const valuedCount = Math.max(0, Math.min(totalTracked, Math.trunc(input.valuedAssetsCount)))
  const staleQuoteCount = Math.max(0, Math.trunc(input.staleQuoteCount))
  const missingPriceCount = Math.max(0, Math.trunc(input.missingPriceCount))
  const missingFxCount = Math.max(0, Math.trunc(input.missingFxCount ?? 0))
  const staleFxCount = Math.max(0, Math.trunc(input.staleFxCount ?? 0))
  const dirtySnapshotCount = Math.max(0, Math.trunc(input.dirtySnapshotCount ?? 0))
  const retroEditWarningCount = Math.max(0, Math.trunc(input.retroEditWarningCount ?? 0))
  const maxGapDays = Math.max(1, Math.trunc(input.maxSnapshotGapDays ?? 7))
  const maxDrillAgeDays = Math.max(1, Math.trunc(input.maxBackupDrillAgeDays ?? 30))

  const valuationCoverageBps =
    totalTracked === 0
      ? 10_000
      : toSafeNumber(
          mulDivHalfEven(BigInt(valuedCount), BPS_SCALE_BIGINT, BigInt(totalTracked)),
          'dataHealth.valuationCoverageBps'
        )
  const valuationCoveragePct = Number((valuationCoverageBps / 100).toFixed(2))

  // Deduplicate and sort snapshot dates ascending
  const uniqueDates = Array.from(
    new Set(input.snapshotDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
  ).sort()

  let snapshotGapCount = 0
  for (let i = 1; i < uniqueDates.length; i++) {
    if (diffIsoDays(uniqueDates[i - 1], uniqueDates[i]) > maxGapDays) {
      snapshotGapCount += 1
    }
  }
  const lastSnapshotDate = uniqueDates.length > 0 ? uniqueDates[uniqueDates.length - 1] : null
  if (lastSnapshotDate && diffIsoDays(lastSnapshotDate, input.asOfDate) > maxGapDays) {
    snapshotGapCount += 1
  }

  let lastBackupDrillStatus: BackupDrillStatus = 'never'
  let lastBackupDrillAt: string | null = null
  let backupDrillOverdue = false
  if (input.lastBackupDrill) {
    lastBackupDrillStatus = input.lastBackupDrill.passed ? 'passed' : 'failed'
    lastBackupDrillAt = input.lastBackupDrill.executedAt
    const ageDays = diffIsoDays(input.lastBackupDrill.executedAt, input.asOfDate)
    if (ageDays > maxDrillAgeDays) {
      backupDrillOverdue = true
    }
  }

  const issues: DataHealthIssue[] = []

  if (missingPriceCount > 0) {
    issues.push({
      code: 'missing_price',
      severity: 'critical',
      title: tShared(locale, 'backend:healthPrices'),
      detail: tShared(locale, 'backend:healthPricesDetail', { missingPriceCount }),
      count: missingPriceCount
    })
  }
  if (missingFxCount > 0) {
    issues.push({
      code: 'missing_fx',
      severity: 'critical',
      title: tShared(locale, 'backend:healthFx'),
      detail: tShared(locale, 'backend:healthFxDetail', { missingFxCount }),
      count: missingFxCount
    })
  }
  if (lastBackupDrillStatus === 'failed') {
    issues.push({
      code: 'backup_drill_failed',
      severity: 'critical',
      title: tShared(locale, 'backend:healthDrillFailed'),
      detail: input.lastBackupDrill?.errorMessage ?? tShared(locale, 'backend:healthDrillFailedDetail'),
      count: 1
    })
  }
  if (staleQuoteCount > 0) {
    issues.push({
      code: 'stale_quote',
      severity: 'warning',
      title: tShared(locale, 'backend:healthStaleQuotes'),
      detail: tShared(locale, 'backend:healthStaleQuotesDetail', { staleQuoteCount }),
      count: staleQuoteCount
    })
  }
  if (staleFxCount > 0) {
    issues.push({
      code: 'stale_fx',
      severity: 'warning',
      title: tShared(locale, 'backend:healthStaleRates'),
      detail: tShared(locale, 'backend:healthStaleRatesDetail', { staleFxCount }),
      count: staleFxCount
    })
  }
  if (snapshotGapCount > 0) {
    issues.push({
      code: 'snapshot_gap',
      severity: 'warning',
      title: tShared(locale, 'backend:healthSnapshotGap'),
      detail: tShared(locale, 'backend:healthSnapshotGapDetail', { snapshotGapCount, maxGapDays }),
      count: snapshotGapCount
    })
  }
  if (dirtySnapshotCount > 0) {
    issues.push({
      code: 'dirty_snapshots',
      severity: 'warning',
      title: tShared(locale, 'backend:healthDirty'),
      detail: tShared(locale, 'backend:healthDirtyDetail', { dirtySnapshotCount }),
      count: dirtySnapshotCount
    })
  }
  if (retroEditWarningCount > 0) {
    issues.push({
      code: 'retro_edit_after_lock',
      severity: 'warning',
      title: tShared(locale, 'backend:healthRetroEdits'),
      detail: tShared(locale, 'backend:healthRetroEditsDetail', { retroEditWarningCount }),
      count: retroEditWarningCount
    })
  }
  if (lastBackupDrillStatus === 'never' || backupDrillOverdue) {
    issues.push({
      code: 'backup_drill_overdue',
      severity: 'warning',
      title: lastBackupDrillStatus === 'never' ? tShared(locale, 'backend:healthNoTest') : tShared(locale, 'backend:healthOldTest'),
      detail:
        lastBackupDrillStatus === 'never'
          ? tShared(locale, 'backend:healthNoTestDetail')
          : tShared(locale, 'backend:healthOldTestDetail', { maxDrillAgeDays }),
      count: 1
    })
  }

  let grade: DataHealthGrade = 'healthy'
  if (
    missingPriceCount > 0 ||
    missingFxCount > 0 ||
    lastBackupDrillStatus === 'failed' ||
    valuationCoverageBps < 9000
  ) {
    grade = 'degraded'
  } else if (issues.length > 0) {
    grade = 'attention'
  }

  return {
    asOfDate: input.asOfDate,
    grade,
    totalTrackedAssets: totalTracked,
    valuedAssetsCount: valuedCount,
    valuationCoverageBps,
    valuationCoveragePct,
    staleQuoteCount,
    missingPriceCount,
    missingFxCount,
    staleFxCount,
    snapshotGapCount,
    dirtySnapshotCount,
    lastSnapshotDate,
    lastBackupDrillStatus,
    lastBackupDrillAt,
    retroEditWarningCount,
    issues
  }
}

// ---------------------------------------------------------------------------
// 3. Four-Bucket Liquidity / Purpose View (Zero Double-Counting, BigInt Exact)
// ---------------------------------------------------------------------------

export function getFourBucketMeta(locale: AppLocale = getAppLocale()): Record<FourBucketId, { name: string; description: string }> {
  return {
    liquid_cash: {
      name: tShared(locale, 'backend:bucketLiquid'),
      description: tShared(locale, 'backend:bucketLiquidDetail')
    },
    stable_income: {
      name: tShared(locale, 'backend:bucketIncome'),
      description: tShared(locale, 'backend:bucketIncomeDetail')
    },
    long_term_growth: {
      name: tShared(locale, 'backend:bucketGrowth'),
      description: tShared(locale, 'backend:bucketGrowthDetail')
    },
    mandatory_reserve: {
      name: tShared(locale, 'backend:bucketReserve'),
      description: tShared(locale, 'backend:bucketReserveDetail')
    }
  }
}

export const FOUR_BUCKET_META = getFourBucketMeta('zh-CN')

export interface FourBucketCashInput {
  accountId: string
  label: string
  /** Backward-compatible total cash in base minor units (used as available cash when availableCashBaseMinor & frozenCashBaseMinor are omitted) */
  valueBaseMinor?: number
  /** Free spendable cash in base minor units */
  availableCashBaseMinor?: number
  /** Frozen / restricted cash in base minor units (NEVER treated as spendable liquid_cash) */
  frozenCashBaseMinor?: number
  isLiquidCash?: boolean
}

export interface FourBucketHoldingInput {
  assetId: string
  symbol: string
  name: string
  assetClass: AssetClass
  valueBaseMinor: number
  /** Optional taxonomy-derived bucket split weights in bps (sum <= 10000); remainder falls back to assetClass */
  taxonomyBucketWeightsBps?: Partial<Record<FourBucketId, number>> | null
}

export interface ComputeFourBucketLiquidityInput {
  scope: ViewScope
  groupScopeKey: string
  asOfDate: string
  baseCurrency: CurrencyCode
  cashBalances: FourBucketCashInput[]
  holdings: FourBucketHoldingInput[]
  mandatoryObligationsBaseMinor: number
  /** False when any mandatory obligation currency lacks FX conversion; suppresses definitive reserve/investable cash */
  obligationFxComplete?: boolean
  missingFxCurrencies?: CurrencyCode[]
  /** Credit card liabilities (not represented as holdings) */
  creditCardDebtBaseMinor?: number
  /** Other non-credit-card liabilities. Set `otherLiabilitiesIncludesLiabilityHoldings: true` if this already includes `assetClass === 'liability'` holdings so they are NOT double-counted. */
  otherLiabilitiesBaseMinor?: number
  otherLiabilitiesIncludesLiabilityHoldings?: boolean
  /** Backward-compatible alias for additional non-holding liabilities */
  extraLiabilitiesBaseMinor?: number
}

export function defaultBucketForAssetClass(assetClass: AssetClass): FourBucketId {
  switch (assetClass) {
    case 'cash':
      return 'liquid_cash'
    case 'fixed_income':
    case 'bank_wealth':
      return 'stable_income'
    default:
      return 'long_term_growth'
  }
}

/**
 * Exact BigInt largest-remainder distribution of an integer total across non-negative weights.
 * Guarantees `sum(allocated) === total` whenever `total >= 0` and `sum(weights) > 0`.
 */
export function allocateBigIntLargestRemainder<K extends string>(
  total: bigint,
  weights: Array<{ key: K; weight: bigint }>
): Record<K, bigint> {
  const result = {} as Record<K, bigint>
  for (const w of weights) {
    result[w.key] = 0n
  }
  const positiveWeights = weights.filter((w) => w.weight > 0n)
  if (total <= 0n || positiveWeights.length === 0) {
    return result
  }

  let weightSum = 0n
  for (const w of positiveWeights) {
    weightSum += w.weight
  }
  if (weightSum <= 0n) return result

  const parts = positiveWeights.map((w, index) => {
    const num = total * w.weight
    const floor = num / weightSum
    const rem = num % weightSum
    return { key: w.key, floor, rem, index }
  })

  let assigned = 0n
  for (const p of parts) {
    result[p.key] += p.floor
    assigned += p.floor
  }

  let leftover = total - assigned
  parts.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1
    return a.index - b.index
  })

  let idx = 0
  while (leftover > 0n && parts.length > 0) {
    result[parts[idx % parts.length].key] += 1n
    leftover -= 1n
    idx += 1
  }

  return result
}

/**
 * Computes the Four-Bucket Liquidity/Purpose allocation from available/frozen cash, holdings,
 * optional taxonomy bucket splits, and mandatory obligations WITHOUT double counting.
 *
 * Conservation guarantees:
 * 1. Frozen cash NEVER enters spendable `liquid_cash` or covers `mandatory_reserve`; it is preserved
 *    explicitly as `frozenCashBaseMinor` outside spendable liquidity.
 * 2. `sum(buckets.valueBaseMinor) + frozenCashBaseMinor === totalPositiveAssetsBaseMinor`.
 * 3. `totalPositiveAssetsBaseMinor - totalLiabilitiesBaseMinor === netWorthBaseMinor`.
 * 4. Liability holdings (`assetClass === 'liability'`) are never double-counted with `otherLiabilitiesBaseMinor`.
 */
export function computeFourBucketLiquidity(
  input: ComputeFourBucketLiquidityInput,
  locale: AppLocale = getAppLocale()
): FourBucketLiquidityResult {
  const bucketMeta = getFourBucketMeta(locale)
  const bucketItems: Record<FourBucketId, FourBucketHoldingItem[]> = {
    liquid_cash: [],
    stable_income: [],
    long_term_growth: [],
    mandatory_reserve: []
  }
  const bucketTotalsBig: Record<FourBucketId, bigint> = {
    liquid_cash: 0n,
    stable_income: 0n,
    long_term_growth: 0n,
    mandatory_reserve: 0n
  }

  let negativeCashLiabilitiesBig = 0n
  let liabilityHoldingsBig = 0n
  let frozenCashTotalBig = 0n
  let totalAvailableLiquidCashBig = 0n
  const liquidCashAccounts: Array<{ accountId: string; label: string; valueBig: bigint }> = []

  // 1. Process cash balances (strictly separating available vs frozen cash)
  for (const cash of input.cashBalances) {
    const hasSplit =
      cash.availableCashBaseMinor !== undefined || cash.frozenCashBaseMinor !== undefined
    const availBig = BigInt(
      Math.trunc(hasSplit ? (cash.availableCashBaseMinor ?? 0) : (cash.valueBaseMinor ?? 0))
    )
    const frozenBig = BigInt(
      Math.max(0, Math.trunc(hasSplit ? (cash.frozenCashBaseMinor ?? 0) : 0))
    )

    if (frozenBig > 0n) {
      frozenCashTotalBig += frozenBig
    }

    if (availBig < 0n) {
      negativeCashLiabilitiesBig += -availBig
      continue
    }
    if (availBig === 0n) continue

    if (cash.isLiquidCash === false) {
      bucketTotalsBig.stable_income += availBig
      bucketItems.stable_income.push({
        key: `cash:${cash.accountId}`,
        label: cash.label,
        sourceKind: 'cash_account',
        accountId: cash.accountId,
        assetClass: 'cash',
        valueBaseMinor: toSafeNumber(availBig, 'fourBuckets.nonLiquidCash')
      })
    } else {
      totalAvailableLiquidCashBig += availBig
      liquidCashAccounts.push({
        accountId: cash.accountId,
        label: cash.label,
        valueBig: availBig
      })
    }
  }

  // 2. Carve mandatory reserve cleanly from AVAILABLE liquid cash ONLY (frozen cash cannot pay bills!)
  // When obligationFxComplete === false, suppress definitive reserve carveout & real investable cash
  const obligationFxComplete = input.obligationFxComplete !== false
  const mandatoryObligationsBig = BigInt(Math.max(0, Math.trunc(input.mandatoryObligationsBaseMinor)))
  const mandatoryCoveredBig = obligationFxComplete
    ? mandatoryObligationsBig <= totalAvailableLiquidCashBig
      ? mandatoryObligationsBig
      : totalAvailableLiquidCashBig
    : 0n
  const mandatoryShortfallBig = obligationFxComplete
    ? mandatoryObligationsBig - mandatoryCoveredBig
    : 0n
  const netLiquidCashBig = totalAvailableLiquidCashBig - mandatoryCoveredBig

  if (mandatoryCoveredBig > 0n) {
    bucketTotalsBig.mandatory_reserve += mandatoryCoveredBig
    bucketItems.mandatory_reserve.push({
      key: 'mandatory:reserve',
      label: tShared(locale, 'backend:bucketBills'),
      sourceKind: 'mandatory_carveout',
      valueBaseMinor: toSafeNumber(mandatoryCoveredBig, 'fourBuckets.mandatoryCovered')
    })
  }

  if (netLiquidCashBig > 0n && liquidCashAccounts.length > 0) {
    // Proportionally attribute net spendable liquid cash across liquid cash accounts with exact BigInt conservation
    const alloc = allocateBigIntLargestRemainder(
      netLiquidCashBig,
      liquidCashAccounts.map((acc) => ({ key: acc.accountId, weight: acc.valueBig }))
    )
    for (const acc of liquidCashAccounts) {
      const share = alloc[acc.accountId] ?? 0n
      if (share <= 0n) continue
      bucketTotalsBig.liquid_cash += share
      bucketItems.liquid_cash.push({
        key: `cash:${acc.accountId}`,
        label: acc.label,
        sourceKind: 'cash_account',
        accountId: acc.accountId,
        assetClass: 'cash',
        valueBaseMinor: toSafeNumber(share, 'fourBuckets.liquidCashItem')
      })
    }
  }

  // 3. Process non-liability holdings (supporting optional taxonomy bucket overrides without double counting)
  for (const holding of input.holdings) {
    const valBig = BigInt(Math.trunc(holding.valueBaseMinor))
    if (holding.assetClass === 'liability') {
      liabilityHoldingsBig += valBig < 0n ? -valBig : valBig
      continue
    }
    if (valBig <= 0n) continue

    const taxWeights = holding.taxonomyBucketWeightsBps
    let usedTaxonomySplit = false

    if (taxWeights) {
      const entries: Array<{ key: FourBucketId; weight: bigint }> = []
      let sumWeight = 0n
      for (const bucketId of FOUR_BUCKET_IDS) {
        const w = Math.max(0, Math.trunc(taxWeights[bucketId] ?? 0))
        if (w > 0) {
          entries.push({ key: bucketId, weight: BigInt(w) })
          sumWeight += BigInt(w)
        }
      }
      if (sumWeight > 0n) {
        usedTaxonomySplit = true
        // If taxonomy weights sum to < 10000, assign unallocated remainder to assetClass default bucket
        if (sumWeight < BPS_SCALE_BIGINT) {
          const fallbackBucket = defaultBucketForAssetClass(holding.assetClass)
          const existing = entries.find((e) => e.key === fallbackBucket)
          const remWeight = BPS_SCALE_BIGINT - sumWeight
          if (existing) {
            existing.weight += remWeight
          } else {
            entries.push({ key: fallbackBucket, weight: remWeight })
          }
        }
        const split = allocateBigIntLargestRemainder(valBig, entries)
        for (const bucketId of FOUR_BUCKET_IDS) {
          const part = split[bucketId] ?? 0n
          if (part <= 0n) continue
          bucketTotalsBig[bucketId] += part
          bucketItems[bucketId].push({
            key: `holding:${holding.assetId}:${bucketId}`,
            label: `${holding.name} (${holding.symbol})`,
            sourceKind: 'holding',
            assetId: holding.assetId,
            assetClass: holding.assetClass,
            valueBaseMinor: toSafeNumber(part, 'fourBuckets.holdingSplit')
          })
        }
      }
    }

    if (!usedTaxonomySplit) {
      const targetBucket = defaultBucketForAssetClass(holding.assetClass)
      bucketTotalsBig[targetBucket] += valBig
      bucketItems[targetBucket].push({
        key: `holding:${holding.assetId}`,
        label: `${holding.name} (${holding.symbol})`,
        sourceKind: 'holding',
        assetId: holding.assetId,
        assetClass: holding.assetClass,
        valueBaseMinor: toSafeNumber(valBig, 'fourBuckets.holdingValue')
      })
    }
  }

  // 4. Compute non-double-counted liabilities
  const creditCardDebtBig = BigInt(Math.max(0, Math.trunc(input.creditCardDebtBaseMinor ?? 0)))
  const otherLiabBig = BigInt(Math.max(0, Math.trunc(input.otherLiabilitiesBaseMinor ?? 0)))
  const extraLiabBig = BigInt(Math.max(0, Math.trunc(input.extraLiabilitiesBaseMinor ?? 0)))

  let totalLiabilitiesBig: bigint
  if (input.otherLiabilitiesIncludesLiabilityHoldings === true) {
    // Caller's otherLiabilitiesBaseMinor already includes liability holdings; take max to avoid double-counting or under-counting
    const dedupOtherBig = otherLiabBig >= liabilityHoldingsBig ? otherLiabBig : liabilityHoldingsBig
    totalLiabilitiesBig =
      creditCardDebtBig + dedupOtherBig + extraLiabBig + negativeCashLiabilitiesBig
  } else {
    totalLiabilitiesBig =
      liabilityHoldingsBig +
      creditCardDebtBig +
      otherLiabBig +
      extraLiabBig +
      negativeCashLiabilitiesBig
  }

  // 5. Compute exact positive assets total & largest-remainder weightBps (across 4 buckets + frozen cash)
  let sumBucketsBig = 0n
  for (const bucketId of FOUR_BUCKET_IDS) {
    sumBucketsBig += bucketTotalsBig[bucketId]
  }
  const totalPositiveAssetsBig = sumBucketsBig + frozenCashTotalBig

  type WeightKey = FourBucketId | '__frozen_cash'
  const weightInputs: Array<{ key: WeightKey; weight: bigint }> = [
    ...FOUR_BUCKET_IDS.map((id) => ({ key: id as WeightKey, weight: bucketTotalsBig[id] })),
    { key: '__frozen_cash', weight: frozenCashTotalBig }
  ]

  const weightAlloc =
    totalPositiveAssetsBig > 0n
      ? allocateBigIntLargestRemainder(BPS_SCALE_BIGINT, weightInputs)
      : ({
          liquid_cash: 0n,
          stable_income: 0n,
          long_term_growth: 0n,
          mandatory_reserve: 0n,
          __frozen_cash: 0n
        } as Record<WeightKey, bigint>)

  const buckets: FourBucketItem[] = FOUR_BUCKET_IDS.map((bucketId) => {
    const items = bucketItems[bucketId].sort((a, b) => b.valueBaseMinor - a.valueBaseMinor)
    return {
      bucketId,
      name: bucketMeta[bucketId].name,
      description: bucketMeta[bucketId].description,
      valueBaseMinor: toSafeNumber(bucketTotalsBig[bucketId], `fourBuckets.${bucketId}`),
      weightBps: toSafeNumber(weightAlloc[bucketId], `fourBuckets.weight.${bucketId}`),
      itemCount: items.length,
      items
    }
  })

  const bucketsSumCheckBig = buckets.reduce((acc, b) => acc + BigInt(b.valueBaseMinor), 0n)
  const netWorthBig = totalPositiveAssetsBig - totalLiabilitiesBig

  return {
    scope: input.scope,
    groupScopeKey: input.groupScopeKey,
    asOfDate: input.asOfDate,
    baseCurrency: input.baseCurrency,
    totalPositiveAssetsBaseMinor: toSafeNumber(
      totalPositiveAssetsBig,
      'fourBuckets.totalPositiveAssets'
    ),
    frozenCashBaseMinor: toSafeNumber(frozenCashTotalBig, 'fourBuckets.frozenCash'),
    frozenCashWeightBps: toSafeNumber(weightAlloc.__frozen_cash, 'fourBuckets.frozenCashWeightBps'),
    totalLiabilitiesBaseMinor: toSafeNumber(totalLiabilitiesBig, 'fourBuckets.totalLiabilities'),
    liabilityHoldingsBaseMinor: toSafeNumber(
      liabilityHoldingsBig,
      'fourBuckets.liabilityHoldings'
    ),
    netWorthBaseMinor: toSafeNumber(netWorthBig, 'fourBuckets.netWorth'),
    totalMandatoryObligationsBaseMinor: toSafeNumber(
      mandatoryObligationsBig,
      'fourBuckets.totalMandatory'
    ),
    mandatoryCoveredByCashBaseMinor: toSafeNumber(
      mandatoryCoveredBig,
      'fourBuckets.mandatoryCovered'
    ),
    mandatoryShortfallBaseMinor: toSafeNumber(
      mandatoryShortfallBig,
      'fourBuckets.mandatoryShortfall'
    ),
    obligationFxComplete,
    mandatoryReserveCoverageComplete: obligationFxComplete,
    mandatoryReserveBaseMinor: obligationFxComplete
      ? toSafeNumber(mandatoryObligationsBig, 'fourBuckets.mandatoryReserve')
      : null,
    realInvestableCashBaseMinor: obligationFxComplete
      ? toSafeNumber(netLiquidCashBig, 'fourBuckets.realInvestableCash')
      : null,
    investableCashBreakdown: {
      totalCashBase: toSafeNumber(
        totalAvailableLiquidCashBig + frozenCashTotalBig,
        'fourBuckets.investableBreakdown.totalCash'
      ),
      unsettledObligationsBase: toSafeNumber(
        mandatoryObligationsBig,
        'fourBuckets.investableBreakdown.unsettledObligations'
      ),
      reservedCashBase: toSafeNumber(
        frozenCashTotalBig,
        'fourBuckets.investableBreakdown.reservedCash'
      ),
      investableCashBase: obligationFxComplete
        ? toSafeNumber(netLiquidCashBig, 'fourBuckets.investableBreakdown.investableCash')
        : null,
      missingFxCurrencies: obligationFxComplete ? [] : [...(input.missingFxCurrencies ?? [])]
    },
    conservationExact:
      bucketsSumCheckBig + frozenCashTotalBig === totalPositiveAssetsBig &&
      totalPositiveAssetsBig - totalLiabilitiesBig === netWorthBig,
    buckets
  }
}
