// Pure deterministic Pre-Trade Portfolio Impact Simulator for Gildstep v0.12.0.
// Evaluates exact BigInt cash & 30-day obligation reserve impact, concentration & drift shifts,
// 6-flag risk escalations, single-layer look-through overlap, top-3 stress-test deltas,
// and MA5 anti-chase staged entry tranches without mutating any state.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import type {
  AssetClass,
  AssetRecord,
  ComputedPosition,
  CurrencyCode,
  DecisionSignalRecord,
  FundDisclosureRecord,
  Market,
  PortfolioSummary,
  PreTradeCashImpact,
  PreTradeImpactRequest,
  PreTradeImpactResult,
  PreTradeOverlapHit,
  PreTradeRiskChangeItem,
  PreTradeStressDelta,
  PreTradeTranchePlan,
  PriceUnit,
  RebalanceTargetRecord,
  RiskFlagId,
  RiskFlagStatus,
  TechnicalIndicatorSnapshot,
  ViewScope
} from '../types/domain'
import { ALL_GROUP_SCOPE_KEY, RISK_FLAG_IDS, isNonInvestmentAssetClass } from '../types/domain'
import { normalizeInstrumentSymbol } from './checkin'
import { normalizeUnderlyingKey } from './lookthrough'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE,
  PRICE_SCALE_BIGINT,
  QTY_SCALE,
  QTY_SCALE_BIGINT,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber,
  toScaledPrice
} from './money'
import {
  DEFAULT_RISK_EXPOSURE_THRESHOLDS,
  computePortfolioRiskExposure,
  type RiskExposureCashInput,
  type RiskExposurePositionInput,
  type RiskExposureThresholds
} from './riskExposure'
import { getBuiltinStressScenarios, runPortfolioStressTest } from './stressTest'

export interface PreTradeCashRowInput {
  currency: CurrencyCode
  availableBaseMinor: number
  frozenBaseMinor: number
  totalBaseMinor?: number
  missingFx?: boolean
  staleFx?: boolean
}

export interface PreTradeTargetAssetMeta {
  assetId?: string | null
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  priceUnit?: PriceUnit
  defaultFeeBps?: number
  instrumentId?: string | null
  stopLossPriceScaled?: number | null
  targetPriceScaled?: number | null
}

export interface SimulatePreTradeImpactInput {
  request: PreTradeImpactRequest
  asOfDate: string
  computedAt?: string
  scope?: ViewScope
  groupScopeKey?: string
  baseCurrency: CurrencyCode
  summary: PortfolioSummary
  positions: readonly ComputedPosition[]
  cashByCurrencyBaseMinor?: readonly PreTradeCashRowInput[]
  availableCashBaseMinor: number
  reserve30dBaseMinor: number
  reserveWindowDays?: number
  obligationFxComplete?: boolean
  missingObligationFxCurrencies?: readonly CurrencyCode[]
  targetAsset?: PreTradeTargetAssetMeta | null
  unitPriceScaled?: number | null
  fxRateToBaseMicros?: number | null
  feeBps?: number
  rebalanceTarget?: RebalanceTargetRecord | null
  fundDisclosures?: readonly FundDisclosureRecord[]
  technicalSnapshot?: TechnicalIndicatorSnapshot | null
  activeSignals?: readonly DecisionSignalRecord[]
  guardPricesByAssetId?: ReadonlyMap<string, { stopLoss: number | null; target: number | null }>
  staleAssetIds?: ReadonlySet<string>
  missingFxCount?: number
  staleFxCount?: number
  currentDrawdownRatio?: number | null
  maxDrawdownRatio?: number | null
  riskThresholds?: Partial<RiskExposureThresholds>
}

interface ProjectedCashRow {
  currency: CurrencyCode
  availableBaseMinor: number
  frozenBaseMinor: number
  totalBaseMinor: number
  missingFx: boolean
  staleFx: boolean
}

interface LookthroughUnderlyingAcc {
  underlyingKey: string
  underlyingSymbol: string
  underlyingName: string
  directValBig: bigint
  indirectValBig: bigint
  fundSymbols: Set<string>
}

interface LookthroughMapResult {
  totalPortfolioBig: bigint
  byKey: Map<string, LookthroughUnderlyingAcc>
}

export function inferAssetClassForMarket(market: Market): AssetClass {
  switch (market) {
    case 'CN_A':
      return 'equity_cn'
    case 'CN_ETF':
      return 'etf'
    case 'CN_OTC_FUND':
      return 'mutual_fund'
    case 'HK':
      return 'equity_hk'
    case 'US':
      return 'equity_us'
    case 'JP':
    case 'KR':
      return 'equity_global'
    case 'CASH_FI':
      return 'fixed_income'
    case 'GOLD_CN':
    case 'GOLD_INTL':
      return 'gold'
    case 'CRYPTO':
      return 'crypto'
    case 'NON_STANDARD':
    default:
      return 'other'
  }
}

export function inferCurrencyForMarket(market: Market): CurrencyCode {
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
    case 'CN_OTC_FUND':
    case 'CASH_FI':
    case 'GOLD_CN':
      return 'CNY'
    case 'HK':
      return 'HKD'
    case 'JP':
      return 'JPY'
    case 'KR':
      return 'KRW'
    case 'US':
    case 'GOLD_INTL':
    case 'CRYPTO':
    case 'NON_STANDARD':
    default:
      return 'USD'
  }
}

function canonicalTargetSymbol(market: Market, symbol: string): string {
  const norm = normalizeInstrumentSymbol(market, symbol)
  return norm.length > 0 ? norm : symbol.trim().toUpperCase()
}

function sameMarketSymbol(
  marketA: Market,
  symbolA: string,
  marketB: Market,
  symbolB: string
): boolean {
  if (marketA !== marketB) return false
  return canonicalTargetSymbol(marketA, symbolA) === canonicalTargetSymbol(marketB, symbolB)
}

function formatBpsPct(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}

function computeWeightBps(partBig: bigint, totalBig: bigint, label: string): number {
  if (partBig <= 0n || totalBig <= 0n) return 0
  return toSafeNumber(mulDivHalfEven(partBig, BPS_SCALE_BIGINT, totalBig), label)
}

function isRiskStatusEscalated(before: RiskFlagStatus, after: RiskFlagStatus): boolean {
  if (after === 'alert') {
    return before !== 'alert'
  }
  if (after === 'warning') {
    return before === 'normal' || before === 'unavailable'
  }
  return false
}

function buildBaselineCashRows(
  summary: PortfolioSummary,
  baseCurrency: CurrencyCode,
  inputRows?: readonly PreTradeCashRowInput[]
): ProjectedCashRow[] {
  if (inputRows && inputRows.length > 0) {
    return inputRows.map((row) => {
      const available = Math.trunc(row.availableBaseMinor)
      const frozen = Math.max(0, Math.trunc(row.frozenBaseMinor))
      const total =
        row.totalBaseMinor !== undefined ? Math.trunc(row.totalBaseMinor) : available + frozen
      return {
        currency: row.currency,
        availableBaseMinor: available,
        frozenBaseMinor: frozen,
        totalBaseMinor: total,
        missingFx: row.missingFx === true,
        staleFx: row.staleFx === true
      }
    })
  }

  if (
    summary.cashTotalBaseMinor === 0 &&
    summary.cashAvailableBaseMinor === 0 &&
    summary.cashFrozenBaseMinor === 0
  ) {
    return []
  }

  return [
    {
      currency: baseCurrency,
      availableBaseMinor: Math.trunc(summary.cashAvailableBaseMinor),
      frozenBaseMinor: Math.max(0, Math.trunc(summary.cashFrozenBaseMinor)),
      totalBaseMinor: Math.trunc(summary.cashTotalBaseMinor),
      missingFx: false,
      staleFx: false
    }
  ]
}

function projectCashRowsAfterTrade(
  baselineRows: readonly ProjectedCashRow[],
  action: 'buy' | 'sell',
  tradeCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  plannedAmountBaseMinor: number,
  estimatedFeeBaseMinor: number
): ProjectedCashRow[] {
  const rows: ProjectedCashRow[] = baselineRows.map((r) => ({ ...r }))

  if (action === 'sell') {
    const netInflow = Math.max(0, plannedAmountBaseMinor - estimatedFeeBaseMinor)
    if (netInflow <= 0) return rows

    const targetIdx = rows.findIndex((r) => r.currency === tradeCurrency)
    if (targetIdx >= 0) {
      rows[targetIdx].availableBaseMinor += netInflow
      rows[targetIdx].totalBaseMinor += netInflow
    } else {
      rows.push({
        currency: tradeCurrency,
        availableBaseMinor: netInflow,
        frozenBaseMinor: 0,
        totalBaseMinor: netInflow,
        missingFx: false,
        staleFx: false
      })
    }
    return rows
  }

  // BUY: deduct (plannedAmountBaseMinor + estimatedFeeBaseMinor) from available positive cash
  // Priority: tradeCurrency -> baseCurrency -> remaining positive rows descending
  let remainingOutflow = Math.max(0, plannedAmountBaseMinor + estimatedFeeBaseMinor)
  if (remainingOutflow <= 0) return rows

  const orderedIndices = rows
    .map((r, idx) => ({ r, idx }))
    .sort((a, b) => {
      const rank = (ccy: CurrencyCode): number => {
        if (ccy === tradeCurrency) return 0
        if (ccy === baseCurrency) return 1
        return 2
      }
      const rA = rank(a.r.currency)
      const rB = rank(b.r.currency)
      if (rA !== rB) return rA - rB
      return b.r.availableBaseMinor - a.r.availableBaseMinor
    })
    .map((item) => item.idx)

  for (const idx of orderedIndices) {
    if (remainingOutflow <= 0) break
    const row = rows[idx]
    const spendable = Math.max(0, row.availableBaseMinor)
    if (spendable <= 0) continue
    const deduct = Math.min(spendable, remainingOutflow)
    row.availableBaseMinor -= deduct
    row.totalBaseMinor = Math.max(row.frozenBaseMinor, row.totalBaseMinor - deduct)
    remainingOutflow -= deduct
  }

  return rows
}

function makeSyntheticAssetRecord(params: {
  assetId: string
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  priceUnit: PriceUnit
  defaultFeeBps: number
  accountId: string
  groupId: string
  instrumentId: string | null
}): AssetRecord {
  return {
    id: params.assetId,
    symbol: params.symbol,
    market: params.market,
    assetClass: params.assetClass,
    name: params.name,
    currency: params.currency,
    priceUnit: params.priceUnit,
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: QTY_SCALE,
    allowFractional: true,
    minTradeMinor: 0,
    defaultFeeBps: params.defaultFeeBps,
    includeInInvestment: !isNonInvestmentAssetClass(params.assetClass),
    accountId: params.accountId,
    groupId: params.groupId,
    instrumentId: params.instrumentId,
    metadataJson: null,
    archived: false
  }
}

function findMatchedPositionIndices(
  positions: readonly ComputedPosition[],
  targetAssetId: string | null,
  targetAccountId: string | null,
  targetMarket: Market,
  targetSymbol: string
): number[] {
  const matchedIndices: number[] = []
  if (targetAssetId) {
    const exactIdx = positions.findIndex((p) => p.assetId === targetAssetId)
    if (exactIdx >= 0) matchedIndices.push(exactIdx)
  }
  if (matchedIndices.length === 0) {
    for (let i = 0; i < positions.length; i += 1) {
      const p = positions[i]
      if (!sameMarketSymbol(p.asset.market, p.asset.symbol, targetMarket, targetSymbol)) continue
      if (targetAccountId && p.accountId !== targetAccountId) continue
      matchedIndices.push(i)
    }
  }
  if (matchedIndices.length === 0 && targetAccountId) {
    for (let i = 0; i < positions.length; i += 1) {
      const p = positions[i]
      if (sameMarketSymbol(p.asset.market, p.asset.symbol, targetMarket, targetSymbol)) {
        matchedIndices.push(i)
      }
    }
  }
  return matchedIndices
}

function projectPositionsAfterTrade(params: {
  positions: readonly ComputedPosition[]
  action: 'buy' | 'sell'
  targetAssetId: string | null
  targetAccountId: string | null
  targetMarket: Market
  targetSymbol: string
  targetName: string
  targetAssetClass: AssetClass
  targetCurrency: CurrencyCode
  targetPriceUnit: PriceUnit
  targetFeeBps: number
  targetInstrumentId: string | null
  plannedAmountMinor: number
  plannedAmountBaseMinor: number
  estimatedUnitPriceScaled: number | null
  estimatedQuantityScaled: number | null
  fxRateToBaseMicros: number | null
  missingFxForTrade: boolean
  groupScopeKey: string
}): {
  projectedPositions: ComputedPosition[]
  effectiveTradeDeltaBaseMinor: number
  sellExceedsHeld: boolean
} {
  const {
    positions,
    action,
    targetAssetId,
    targetAccountId,
    targetMarket,
    targetSymbol,
    targetName,
    targetAssetClass,
    targetCurrency,
    targetPriceUnit,
    targetFeeBps,
    targetInstrumentId,
    plannedAmountMinor,
    plannedAmountBaseMinor,
    estimatedUnitPriceScaled,
    estimatedQuantityScaled,
    fxRateToBaseMicros,
    missingFxForTrade,
    groupScopeKey
  } = params

  const cloned: ComputedPosition[] = positions.map((p) => ({
    ...p,
    asset: { ...p.asset }
  }))

  // Find candidate positions matching target instrument
  const matchedIndices = findMatchedPositionIndices(
    cloned,
    targetAssetId,
    targetAccountId,
    targetMarket,
    targetSymbol
  )

  if (action === 'buy') {
    if (plannedAmountBaseMinor <= 0) {
      return { projectedPositions: cloned, effectiveTradeDeltaBaseMinor: 0, sellExceedsHeld: false }
    }
    if (matchedIndices.length > 0) {
      const idx = matchedIndices[0]
      const pos = cloned[idx]
      const prevMvBase = Math.max(0, pos.marketValueBaseMinor ?? 0)
      const prevMvNative = Math.max(0, pos.marketValueMinor ?? 0)
      pos.marketValueBaseMinor = toSafeNumber(
        BigInt(prevMvBase) + BigInt(plannedAmountBaseMinor),
        'pretrade.posMvBaseAfter'
      )
      pos.marketValueMinor = toSafeNumber(
        BigInt(prevMvNative) + BigInt(plannedAmountMinor),
        'pretrade.posMvNativeAfter'
      )
      if (estimatedQuantityScaled !== null && estimatedQuantityScaled > 0) {
        pos.quantityScaled = toSafeNumber(
          BigInt(pos.quantityScaled) + BigInt(estimatedQuantityScaled),
          'pretrade.posQtyAfter'
        )
      }
      if (pos.marketPriceScaled === null && estimatedUnitPriceScaled !== null) {
        pos.marketPriceScaled = estimatedUnitPriceScaled
        pos.missingPrice = false
      }
      if (pos.missingFx && !missingFxForTrade && fxRateToBaseMicros !== null) {
        pos.fxRateToBaseMicros = fxRateToBaseMicros
        pos.missingFx = false
      }
    } else {
      const syntheticId =
        targetAssetId ?? `__pretrade__:${targetMarket}:${canonicalTargetSymbol(targetMarket, targetSymbol)}`
      const effectiveGroup =
        groupScopeKey !== ALL_GROUP_SCOPE_KEY ? groupScopeKey : 'grp-default-invest'
      const asset = makeSyntheticAssetRecord({
        assetId: syntheticId,
        symbol: canonicalTargetSymbol(targetMarket, targetSymbol),
        name: targetName,
        market: targetMarket,
        assetClass: targetAssetClass,
        currency: targetCurrency,
        priceUnit: targetPriceUnit,
        defaultFeeBps: targetFeeBps,
        accountId: targetAccountId ?? '__pretrade_account__',
        groupId: effectiveGroup,
        instrumentId: targetInstrumentId
      })
      cloned.push({
        assetId: syntheticId,
        asset,
        accountId: asset.accountId,
        effectiveGroupId: effectiveGroup,
        includeInInvestment: asset.includeInInvestment,
        quantityScaled: estimatedQuantityScaled ?? QTY_SCALE,
        pendingBuyAmountMinor: 0,
        avgCostUnitPriceScaled: estimatedUnitPriceScaled ?? 0,
        costBasisMinor: plannedAmountMinor,
        costBasisBaseMinor: plannedAmountBaseMinor,
        marketPriceScaled: estimatedUnitPriceScaled,
        priceSource: 'pretrade_sim',
        priceUnit: targetPriceUnit,
        quoteAt: null,
        navDate: null,
        isManualOverride: false,
        marketValueMinor: plannedAmountMinor,
        marketValueBaseMinor: plannedAmountBaseMinor,
        fxRateToBaseMicros: fxRateToBaseMicros,
        missingPrice: false,
        missingFx: missingFxForTrade,
        pricePnlBaseMinor: 0,
        fxPnlBaseMinor: 0,
        dividendBaseMinor: 0,
        interestBaseMinor: 0,
        uncapitalizedFeeBaseMinor: 0,
        realizedPnlBaseMinor: 0,
        unrealizedPnlBaseMinor: 0,
        totalNetPnlBaseMinor: 0,
        returnRatio: 0
      })
    }
    return {
      projectedPositions: cloned,
      effectiveTradeDeltaBaseMinor: plannedAmountBaseMinor,
      sellExceedsHeld: false
    }
  }

  // SELL: reduce across matched positions without going negative
  let remainingBase = Math.max(0, plannedAmountBaseMinor)
  let remainingNative = Math.max(0, plannedAmountMinor)
  let remainingQty = estimatedQuantityScaled ?? 0
  let totalReducedBase = 0

  for (const idx of matchedIndices) {
    if (remainingBase <= 0) break
    const pos = cloned[idx]
    if (pos.asset.assetClass === 'liability') continue
    const prevBase = Math.max(0, pos.marketValueBaseMinor ?? 0)
    if (prevBase <= 0) continue

    const deductBase = Math.min(prevBase, remainingBase)
    pos.marketValueBaseMinor = prevBase - deductBase
    remainingBase -= deductBase
    totalReducedBase += deductBase

    const prevNative = Math.max(0, pos.marketValueMinor ?? 0)
    const deductNative = Math.min(prevNative, remainingNative)
    pos.marketValueMinor = prevNative - deductNative
    remainingNative -= deductNative

    if (remainingQty > 0 && pos.quantityScaled > 0) {
      const deductQty = Math.min(pos.quantityScaled, remainingQty)
      pos.quantityScaled -= deductQty
      remainingQty -= deductQty
    } else if (pos.marketValueBaseMinor === 0) {
      pos.quantityScaled = 0
    }
  }

  const keptPositions = cloned.filter(
    (p) => (p.marketValueBaseMinor ?? 0) > 0 || p.quantityScaled > 0 || p.missingPrice
  )
  return {
    projectedPositions: keptPositions,
    effectiveTradeDeltaBaseMinor: -totalReducedBase,
    sellExceedsHeld: remainingBase > 0
  }
}

function computeConcentrationMetrics(params: {
  positions: readonly ComputedPosition[]
  cashRows: readonly ProjectedCashRow[]
  targetMarket: Market
  targetSymbol: string
  targetAssetClass: AssetClass
  targetCurrency: CurrencyCode
}): {
  totalValuedBig: bigint
  symbolWeightBps: number
  assetClassWeightBps: number
  marketWeightBps: number
  currencyWeightBps: number
} {
  const {
    positions,
    cashRows,
    targetMarket,
    targetSymbol,
    targetAssetClass,
    targetCurrency
  } = params

  let totalValuedBig = 0n
  let symbolValBig = 0n
  let classValBig = 0n
  let marketValBig = 0n
  let currencyValBig = 0n

  for (const p of positions) {
    if (p.asset.assetClass === 'liability') continue
    if (p.marketValueBaseMinor == null || p.marketValueBaseMinor <= 0) continue
    const valBig = BigInt(Math.trunc(p.marketValueBaseMinor))
    totalValuedBig += valBig

    if (sameMarketSymbol(p.asset.market, p.asset.symbol, targetMarket, targetSymbol)) {
      symbolValBig += valBig
    }
    if (p.asset.assetClass === targetAssetClass) {
      classValBig += valBig
    }
    if (p.asset.market === targetMarket) {
      marketValBig += valBig
    }
    if (p.asset.currency === targetCurrency) {
      currencyValBig += valBig
    }
  }

  for (const c of cashRows) {
    if (c.totalBaseMinor <= 0) continue
    const valBig = BigInt(Math.trunc(c.totalBaseMinor))
    totalValuedBig += valBig

    if (targetAssetClass === 'cash') {
      classValBig += valBig
    }
    if (targetMarket === 'CASH_FI') {
      marketValBig += valBig
    }
    if (c.currency === targetCurrency) {
      currencyValBig += valBig
    }
  }

  return {
    totalValuedBig,
    symbolWeightBps: computeWeightBps(symbolValBig, totalValuedBig, 'pretrade.symbolWeightBps'),
    assetClassWeightBps: computeWeightBps(classValBig, totalValuedBig, 'pretrade.classWeightBps'),
    marketWeightBps: computeWeightBps(marketValBig, totalValuedBig, 'pretrade.marketWeightBps'),
    currencyWeightBps: computeWeightBps(
      currencyValBig,
      totalValuedBig,
      'pretrade.currencyWeightBps'
    )
  }
}

function parseRebalanceTargetWeights(
  target: RebalanceTargetRecord | null | undefined
): Record<string, number> | null {
  if (!target || !target.targetWeightsJson) return null
  try {
    const parsed: unknown = JSON.parse(target.targetWeightsJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const weights: Record<string, number> = {}
    let count = 0
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        weights[k] = Math.trunc(v)
        count += 1
      }
    }
    return count > 0 ? weights : null
  } catch {
    return null
  }
}

function computeMaxDriftBps(
  positions: readonly ComputedPosition[],
  cashRows: readonly ProjectedCashRow[],
  target: RebalanceTargetRecord | null | undefined
): number | null {
  const weights = parseRebalanceTargetWeights(target)
  if (!target || !weights) return null

  const eligiblePositions = positions.filter(
    (p) =>
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (p.marketValueBaseMinor ?? 0) > 0
  )

  const cashPositiveBig = cashRows.reduce(
    (acc, c) => acc + (c.totalBaseMinor > 0 ? BigInt(Math.trunc(c.totalBaseMinor)) : 0n),
    0n
  )

  if (target.targetLevel === 'asset_class') {
    const includesCash = Object.prototype.hasOwnProperty.call(weights, 'cash')
    const byClass = new Map<string, bigint>()
    let totalBig = 0n
    for (const p of eligiblePositions) {
      const valBig = BigInt(Math.trunc(p.marketValueBaseMinor ?? 0))
      totalBig += valBig
      byClass.set(p.asset.assetClass, (byClass.get(p.asset.assetClass) ?? 0n) + valBig)
    }
    if (includesCash && cashPositiveBig > 0n) {
      totalBig += cashPositiveBig
      byClass.set('cash', (byClass.get('cash') ?? 0n) + cashPositiveBig)
    }
    if (totalBig <= 0n) return null

    const allKeys = new Set<string>([...Object.keys(weights), ...byClass.keys()])
    let maxDrift = 0
    for (const key of allKeys) {
      const actualBps = computeWeightBps(byClass.get(key) ?? 0n, totalBig, 'pretrade.driftClassBps')
      const targetBps = weights[key] ?? 0
      const drift = Math.abs(actualBps - targetBps)
      if (drift > maxDrift) maxDrift = drift
    }
    return maxDrift
  }

  // Holding level
  const byAssetId = new Map<string, bigint>()
  let totalBig = 0n
  for (const p of eligiblePositions) {
    const valBig = BigInt(Math.trunc(p.marketValueBaseMinor ?? 0))
    totalBig += valBig
    byAssetId.set(p.assetId, (byAssetId.get(p.assetId) ?? 0n) + valBig)
  }
  if (totalBig <= 0n) return null

  const allIds = new Set<string>([...Object.keys(weights), ...byAssetId.keys()])
  let maxDrift = 0
  for (const id of allIds) {
    const actualBps = computeWeightBps(byAssetId.get(id) ?? 0n, totalBig, 'pretrade.driftHoldingBps')
    const targetBps = weights[id] ?? 0
    const drift = Math.abs(actualBps - targetBps)
    if (drift > maxDrift) maxDrift = drift
  }
  return maxDrift
}

function pickLatestDisclosure(
  symbol: string,
  market: Market,
  instrumentId: string | null | undefined,
  disclosures: readonly FundDisclosureRecord[]
): FundDisclosureRecord | null {
  const normSym = normalizeUnderlyingKey(symbol, market)
  const matches = disclosures.filter((d) => {
    if (instrumentId && d.instrumentId && d.instrumentId === instrumentId) {
      return true
    }
    return normalizeUnderlyingKey(d.fundSymbol, market) === normSym
  })
  if (matches.length === 0) return null
  matches.sort((a, b) => {
    if (a.disclosedAt !== b.disclosedAt) return a.disclosedAt > b.disclosedAt ? -1 : 1
    if (a.reportPeriod !== b.reportPeriod) return a.reportPeriod > b.reportPeriod ? -1 : 1
    return b.createdAt.localeCompare(a.createdAt)
  })
  return matches[0]
}

function buildLookthroughMap(
  positions: readonly ComputedPosition[],
  cashRows: readonly ProjectedCashRow[],
  disclosures: readonly FundDisclosureRecord[]
): LookthroughMapResult {
  const eligiblePositions = positions.filter(
    (p) =>
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (p.marketValueBaseMinor ?? 0) > 0
  )

  let totalPortfolioBig = cashRows.reduce(
    (acc, c) => acc + (c.totalBaseMinor > 0 ? BigInt(Math.trunc(c.totalBaseMinor)) : 0n),
    0n
  )
  for (const p of eligiblePositions) {
    totalPortfolioBig += BigInt(Math.trunc(p.marketValueBaseMinor ?? 0))
  }

  const byKey = new Map<string, LookthroughUnderlyingAcc>()
  if (totalPortfolioBig <= 0n) {
    return { totalPortfolioBig: 0n, byKey }
  }

  const getOrCreate = (key: string, sym: string, name: string): LookthroughUnderlyingAcc => {
    let acc = byKey.get(key)
    if (!acc) {
      acc = {
        underlyingKey: key,
        underlyingSymbol: sym,
        underlyingName: name,
        directValBig: 0n,
        indirectValBig: 0n,
        fundSymbols: new Set<string>()
      }
      byKey.set(key, acc)
    }
    return acc
  }

  for (const pos of eligiblePositions) {
    const posValBig = BigInt(Math.trunc(pos.marketValueBaseMinor ?? 0))
    const disclosure = pickLatestDisclosure(
      pos.asset.symbol,
      pos.asset.market,
      pos.asset.instrumentId,
      disclosures
    )

    if (disclosure && disclosure.holdings.length > 0) {
      let remainingFundValBig = posValBig
      for (const h of disclosure.holdings) {
        if (h.weightBps <= 0 || remainingFundValBig <= 0n) continue
        const rawIndirect = mulDivHalfEven(posValBig, BigInt(h.weightBps), BPS_SCALE_BIGINT)
        const indirectValBig =
          rawIndirect <= remainingFundValBig ? rawIndirect : remainingFundValBig
        if (indirectValBig <= 0n) continue
        remainingFundValBig -= indirectValBig

        const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market)
        if (!key) continue
        const acc = getOrCreate(key, h.underlyingSymbol, h.underlyingName)
        acc.indirectValBig += indirectValBig
        acc.fundSymbols.add(disclosure.fundSymbol.trim().toUpperCase())
      }
    } else {
      const key = normalizeUnderlyingKey(pos.asset.symbol, pos.asset.market)
      if (!key) continue
      const acc = getOrCreate(key, pos.asset.symbol, pos.asset.name)
      acc.directValBig += posValBig
    }
  }

  return { totalPortfolioBig, byKey }
}

function computeOverlapHits(params: {
  beforePositions: readonly ComputedPosition[]
  afterPositions: readonly ComputedPosition[]
  beforeCashRows: readonly ProjectedCashRow[]
  afterCashRows: readonly ProjectedCashRow[]
  targetSymbol: string
  targetMarket: Market
  targetInstrumentId: string | null
  fundDisclosures: readonly FundDisclosureRecord[]
}): PreTradeOverlapHit[] {
  const {
    beforePositions,
    afterPositions,
    beforeCashRows,
    afterCashRows,
    targetSymbol,
    targetMarket,
    targetInstrumentId,
    fundDisclosures
  } = params

  if (fundDisclosures.length === 0) return []

  const beforeMap = buildLookthroughMap(beforePositions, beforeCashRows, fundDisclosures)
  const afterMap = buildLookthroughMap(afterPositions, afterCashRows, fundDisclosures)

  const targetDisclosure = pickLatestDisclosure(
    targetSymbol,
    targetMarket,
    targetInstrumentId,
    fundDisclosures
  )
  const targetNormKey = normalizeUnderlyingKey(targetSymbol, targetMarket)

  const candidateKeys = new Set<string>()
  if (targetDisclosure && targetDisclosure.holdings.length > 0) {
    for (const h of targetDisclosure.holdings) {
      const key = normalizeUnderlyingKey(h.underlyingSymbol, h.market)
      if (key) candidateKeys.add(key)
    }
  } else if (targetNormKey) {
    candidateKeys.add(targetNormKey)
  }

  const hits: PreTradeOverlapHit[] = []
  for (const key of candidateKeys) {
    const beforeAcc = beforeMap.byKey.get(key)
    const afterAcc = afterMap.byKey.get(key)
    if (!beforeAcc && !afterAcc) continue

    const allFunds = new Set<string>([
      ...(beforeAcc?.fundSymbols ?? []),
      ...(afterAcc?.fundSymbols ?? [])
    ])
    const hasDirect = (beforeAcc?.directValBig ?? 0n) > 0n || (afterAcc?.directValBig ?? 0n) > 0n
    const hasOverlap = (hasDirect && allFunds.size >= 1) || allFunds.size >= 2
    if (!hasOverlap) continue

    const existingTotalBig = (beforeAcc?.directValBig ?? 0n) + (beforeAcc?.indirectValBig ?? 0n)
    const projectedTotalBig = (afterAcc?.directValBig ?? 0n) + (afterAcc?.indirectValBig ?? 0n)
    const existingWeightBps = computeWeightBps(
      existingTotalBig,
      beforeMap.totalPortfolioBig,
      'pretrade.overlapBeforeBps'
    )
    const projectedWeightBps = computeWeightBps(
      projectedTotalBig,
      afterMap.totalPortfolioBig,
      'pretrade.overlapAfterBps'
    )
    const deltaBps = projectedWeightBps - existingWeightBps

    hits.push({
      underlyingSymbol: afterAcc?.underlyingSymbol ?? beforeAcc?.underlyingSymbol ?? key,
      underlyingName: afterAcc?.underlyingName ?? beforeAcc?.underlyingName ?? key,
      existingWeightBps,
      projectedWeightBps,
      deltaBps,
      sharedByFunds: Array.from(allFunds).sort()
    })
  }

  hits.sort((a, b) => {
    if (Math.abs(b.deltaBps) !== Math.abs(a.deltaBps)) {
      return Math.abs(b.deltaBps) - Math.abs(a.deltaBps)
    }
    if (b.projectedWeightBps !== a.projectedWeightBps) {
      return b.projectedWeightBps - a.projectedWeightBps
    }
    return a.underlyingSymbol.localeCompare(b.underlyingSymbol)
  })

  return hits.slice(0, 15)
}

function buildRiskPositionInputs(
  positions: readonly ComputedPosition[],
  guardPricesByAssetId?: ReadonlyMap<string, { stopLoss: number | null; target: number | null }>,
  staleAssetIds?: ReadonlySet<string>,
  targetAssetId?: string | null,
  targetGuard?: { stopLoss: number | null; target: number | null } | null
): RiskExposurePositionInput[] {
  return positions
    .filter((p) => p.quantityScaled > 0 || (p.marketValueBaseMinor != null && p.marketValueBaseMinor !== 0))
    .map((p) => {
      const guard =
        guardPricesByAssetId?.get(p.assetId) ??
        (targetAssetId && p.assetId === targetAssetId ? targetGuard : null)
      return {
        assetId: p.assetId,
        symbol: p.asset.symbol,
        name: p.asset.name,
        market: p.asset.market,
        assetClass: p.asset.assetClass,
        currency: p.asset.currency,
        marketValueBaseMinor: p.marketValueBaseMinor,
        marketPriceScaled: p.marketPriceScaled,
        missingPrice: p.missingPrice,
        missingFx: p.missingFx,
        staleQuote: staleAssetIds?.has(p.assetId) ?? false,
        stopLossPriceScaled: guard?.stopLoss ?? null,
        targetPriceScaled: guard?.target ?? null
      }
    })
}

function buildRiskCashInputs(cashRows: readonly ProjectedCashRow[]): RiskExposureCashInput[] {
  return cashRows
    .filter((c) => c.totalBaseMinor !== 0)
    .map((c) => ({
      currency: c.currency,
      valueBaseMinor: c.totalBaseMinor,
      missingFx: c.missingFx,
      staleFx: c.staleFx
    }))
}

function computeStressDeltas(params: {
  summary: PortfolioSummary
  beforePositions: readonly ComputedPosition[]
  afterPositions: readonly ComputedPosition[]
  beforeCashRows: readonly ProjectedCashRow[]
  afterCashRows: readonly ProjectedCashRow[]
  reserve30dBaseMinor: number
  locale: AppLocale
}): PreTradeStressDelta[] {
  const {
    summary,
    beforePositions,
    afterPositions,
    beforeCashRows,
    afterCashRows,
    reserve30dBaseMinor,
    locale
  } = params

  const sumPosBase = (list: readonly ComputedPosition[]): number =>
    toSafeNumber(
      list.reduce((acc, p) => {
        if (p.asset.assetClass === 'liability') return acc
        const mv = p.marketValueBaseMinor
        return mv !== null && mv > 0 ? acc + BigInt(Math.trunc(mv)) : acc
      }, 0n),
      'pretrade.stressPosTotal'
    )

  const sumCashTotal = (list: readonly ProjectedCashRow[]): number =>
    toSafeNumber(
      list.reduce((acc, c) => acc + BigInt(Math.trunc(c.totalBaseMinor)), 0n),
      'pretrade.stressCashTotal'
    )

  const sumCashAvail = (list: readonly ProjectedCashRow[]): number =>
    toSafeNumber(
      list.reduce((acc, c) => acc + BigInt(Math.trunc(c.availableBaseMinor)), 0n),
      'pretrade.stressCashAvail'
    )

  const beforePosTotal = sumPosBase(beforePositions)
  const beforeCashTotal = sumCashTotal(beforeCashRows)
  const residualUnshocked = Math.max(0, summary.totalAssetsBaseMinor - beforePosTotal - beforeCashTotal)

  const afterPosTotal = sumPosBase(afterPositions)
  const afterCashTotal = sumCashTotal(afterCashRows)
  const afterCashAvail = sumCashAvail(afterCashRows)
  const afterTotalAssets = toSafeNumber(
    BigInt(afterPosTotal) + BigInt(afterCashTotal) + BigInt(residualUnshocked),
    'pretrade.stressAfterAssets'
  )
  const afterSummary: PortfolioSummary = {
    ...summary,
    totalAssetsBaseMinor: afterTotalAssets,
    netWorthBaseMinor: toSafeNumber(
      BigInt(afterTotalAssets) - BigInt(Math.trunc(summary.totalLiabilitiesBaseMinor)),
      'pretrade.stressAfterNetWorth'
    ),
    cashTotalBaseMinor: afterCashTotal,
    cashAvailableBaseMinor: afterCashAvail
  }

  const scenarios = getBuiltinStressScenarios(locale)
  const evaluated = scenarios.map((scenario, originalIndex) => {
    const beforeRes = runPortfolioStressTest(
      {
        summary,
        positions: beforePositions,
        cashByCurrencyBaseMinor: beforeCashRows,
        mandatoryReservedBaseMinor: reserve30dBaseMinor,
        scenario
      },
      locale
    )
    const afterRes = runPortfolioStressTest(
      {
        summary: afterSummary,
        positions: afterPositions,
        cashByCurrencyBaseMinor: afterCashRows,
        mandatoryReservedBaseMinor: reserve30dBaseMinor,
        scenario
      },
      locale
    )

    // Signed stress PnL delta & drawdown bps (negative = loss/drawdown, negative lossDeltaMinor = deeper loss)
    const lossBeforeMinor = beforeRes.netWorthDeltaBaseMinor
    const lossAfterMinor = afterRes.netWorthDeltaBaseMinor
    const lossDeltaMinor = lossAfterMinor - lossBeforeMinor
    const drawdownBeforeBps = Math.round(beforeRes.netWorthDeltaRatio * 10_000)
    const drawdownAfterBps = Math.round(afterRes.netWorthDeltaRatio * 10_000)

    return {
      originalIndex,
      delta: {
        scenarioId: beforeRes.scenarioId,
        scenarioName: beforeRes.scenarioName,
        lossBeforeMinor,
        lossAfterMinor,
        lossDeltaMinor,
        drawdownBeforeBps,
        drawdownAfterBps
      } satisfies PreTradeStressDelta
    }
  })

  evaluated.sort((a, b) => {
    const worstA = Math.min(a.delta.lossAfterMinor, a.delta.lossBeforeMinor)
    const worstB = Math.min(b.delta.lossAfterMinor, b.delta.lossBeforeMinor)
    if (worstA !== worstB) return worstA - worstB
    if (Math.abs(b.delta.lossDeltaMinor) !== Math.abs(a.delta.lossDeltaMinor)) {
      return Math.abs(b.delta.lossDeltaMinor) - Math.abs(a.delta.lossDeltaMinor)
    }
    return a.originalIndex - b.originalIndex
  })

  return evaluated.slice(0, 3).map((item) => item.delta)
}

function buildRecommendedTranches(params: {
  action: 'buy' | 'sell'
  plannedAmountMinor: number
  currency: CurrencyCode
  requestedTranches?: number
  estimatedUnitPriceScaled: number | null
  snapshot: TechnicalIndicatorSnapshot | null | undefined
  overextendedAboveMa5: boolean
  locale: AppLocale
}): PreTradeTranchePlan[] {
  const {
    action,
    plannedAmountMinor,
    currency,
    requestedTranches,
    estimatedUnitPriceScaled,
    snapshot,
    overextendedAboveMa5,
    locale
  } = params

  const defaultTranches = action === 'buy' && overextendedAboveMa5 ? 3 : 1
  const rawTranches =
    typeof requestedTranches === 'number' && Number.isFinite(requestedTranches)
      ? Math.trunc(requestedTranches)
      : defaultTranches
  const trancheCount = Math.max(1, Math.min(5, rawTranches))

  const totalBig = BigInt(Math.max(0, Math.trunc(plannedAmountMinor)))
  const countBig = BigInt(trancheCount)
  const baseSliceBig = totalBig / countBig
  const remainderBig = totalBig % countBig

  const refPriceScaled =
    estimatedUnitPriceScaled !== null && estimatedUnitPriceScaled > 0
      ? Math.trunc(estimatedUnitPriceScaled)
      : snapshot?.latestClose != null && snapshot.latestClose > 0
        ? toScaledPrice(snapshot.latestClose)
        : null

  const ma5Scaled = snapshot?.ma5 != null && snapshot.ma5 > 0 ? toScaledPrice(snapshot.ma5) : null
  const ma10Scaled = snapshot?.ma10 != null && snapshot.ma10 > 0 ? toScaledPrice(snapshot.ma10) : null
  const ma20Scaled = snapshot?.ma20 != null && snapshot.ma20 > 0 ? toScaledPrice(snapshot.ma20) : null
  const minorFactorBig = BigInt(currencyMinorFactor(currency))

  const pullbackStepBps = [9700n, 9400n, 9000n, 8700n, 8400n]
  const normalBuyStepBps = [10000n, 9800n, 9600n, 9400n, 9200n]
  const sellStepBps = [10000n, 10200n, 10400n, 10600n, 10800n]

  const plans: PreTradeTranchePlan[] = []
  let prevPullbackPrice: number | null = null

  for (let i = 0; i < trancheCount; i += 1) {
    const index = i + 1
    const sliceBig = index === 1 ? baseSliceBig + remainderBig : baseSliceBig
    const amountMinor = toSafeNumber(sliceBig, `pretrade.trancheAmount.${index}`)

    let suggestedPriceScaled: number | null = null
    let rationale: string

    if (refPriceScaled !== null && refPriceScaled > 0) {
      const refBig = BigInt(refPriceScaled)
      if (action === 'buy' && overextendedAboveMa5) {
        let candidate: number
        let anchorLabelEn: string
        let anchorLabelZh: string
        if (i === 0) {
          const fallback = toSafeNumber(
            mulDivHalfEven(refBig, pullbackStepBps[0], BPS_SCALE_BIGINT),
            'pretrade.pullback0'
          )
          if (ma5Scaled !== null && ma5Scaled < refPriceScaled) {
            candidate = ma5Scaled
            anchorLabelEn = 'MA5 pullback zone'
            anchorLabelZh = '回踩 MA5 附近'
          } else {
            candidate = fallback
            anchorLabelEn = '3% pullback buffer'
            anchorLabelZh = '回撤 3% 缓冲位'
          }
        } else if (i === 1) {
          const fallback = toSafeNumber(
            mulDivHalfEven(refBig, pullbackStepBps[1], BPS_SCALE_BIGINT),
            'pretrade.pullback1'
          )
          if (ma10Scaled !== null && ma10Scaled < (prevPullbackPrice ?? refPriceScaled)) {
            candidate = ma10Scaled
            anchorLabelEn = 'MA10 support pullback'
            anchorLabelZh = '回踩 MA10 支撑'
          } else {
            candidate = fallback
            anchorLabelEn = '6% deeper pullback'
            anchorLabelZh = '深回踩 6% 档位'
          }
        } else if (i === 2) {
          const fallback = toSafeNumber(
            mulDivHalfEven(refBig, pullbackStepBps[2], BPS_SCALE_BIGINT),
            'pretrade.pullback2'
          )
          if (ma20Scaled !== null && ma20Scaled < (prevPullbackPrice ?? refPriceScaled)) {
            candidate = ma20Scaled
            anchorLabelEn = 'MA20 trend support'
            anchorLabelZh = '回踩 MA20 趋势支撑'
          } else {
            candidate = fallback
            anchorLabelEn = '10% staged dip'
            anchorLabelZh = '回撤 10% 分批低吸'
          }
        } else {
          candidate = toSafeNumber(
            mulDivHalfEven(refBig, pullbackStepBps[i] ?? 8400n, BPS_SCALE_BIGINT),
            `pretrade.pullback.${i}`
          )
          const discountPct = Number(10000n - (pullbackStepBps[i] ?? 8400n)) / 100
          anchorLabelEn = `${discountPct.toFixed(0)}% deep pullback reserve`
          anchorLabelZh = `回撤 ${discountPct.toFixed(0)}% 预留低吸档`
        }

        if (prevPullbackPrice !== null && candidate > prevPullbackPrice) {
          candidate = prevPullbackPrice
        }
        suggestedPriceScaled = Math.max(1, candidate)
        prevPullbackPrice = suggestedPriceScaled

        rationale =
          locale === 'en'
            ? `Anti-chase staged entry (${anchorLabelEn}) instead of chasing above MA5.`
            : `防追高分批建仓（${anchorLabelZh}），避免在偏离 5 日均线过高时一次性重仓追入。`
      } else if (action === 'buy') {
        suggestedPriceScaled = toSafeNumber(
          mulDivHalfEven(refBig, normalBuyStepBps[i] ?? 9200n, BPS_SCALE_BIGINT),
          `pretrade.buyPrice.${i}`
        )
        if (trancheCount === 1) {
          rationale =
            locale === 'en'
              ? 'Single planned entry at current reference price within personal guardrails.'
              : '按当前参考价一次性执行个人计划买入。'
        } else if (i === 0) {
          rationale =
            locale === 'en'
              ? 'Initial core tranche at current reference price.'
              : '首批按当前参考价建立底仓。'
        } else {
          const dropPct = i * 2
          rationale =
            locale === 'en'
              ? `Staged add tranche ${index} on a ${dropPct}% pullback to smooth entry cost.`
              : `第 ${index} 批逢回撤 ${dropPct}% 分批补仓，平滑个人持仓成本。`
        }
      } else {
        suggestedPriceScaled = toSafeNumber(
          mulDivHalfEven(refBig, sellStepBps[i] ?? 10800n, BPS_SCALE_BIGINT),
          `pretrade.sellPrice.${i}`
        )
        if (trancheCount === 1) {
          rationale =
            locale === 'en'
              ? 'Single planned exit at current reference price.'
              : '按当前参考价一次性执行计划减仓。'
        } else if (i === 0) {
          rationale =
            locale === 'en'
              ? 'First trim tranche at current reference price to lock in liquidity.'
              : '首批按当前参考价减仓，先锁定流动性与利润。'
        } else {
          const stepPct = i * 2
          rationale =
            locale === 'en'
              ? `Scale-out tranche ${index} at +${stepPct}% above reference to reduce sell-early regret.`
              : `第 ${index} 批在参考价上方 +${stepPct}% 逢高分批止盈，降低卖飞遗憾。`
        }
      }
    } else {
      rationale =
        locale === 'en'
          ? action === 'buy'
            ? `Staged buy tranche ${index}/${trancheCount} (reference price unavailable).`
            : `Staged sell tranche ${index}/${trancheCount} (reference price unavailable).`
          : action === 'buy'
            ? `第 ${index}/${trancheCount} 批计划买入（暂无参考单价）。`
            : `第 ${index}/${trancheCount} 批计划卖出（暂无参考单价）。`
    }

    const quantityScaled =
      suggestedPriceScaled !== null && suggestedPriceScaled > 0 && amountMinor > 0
        ? toSafeNumber(
            mulDivHalfEven(
              BigInt(amountMinor) * QTY_SCALE_BIGINT,
              PRICE_SCALE_BIGINT,
              minorFactorBig * BigInt(suggestedPriceScaled)
            ),
            `pretrade.trancheQty.${index}`
          )
        : null

    const label =
      locale === 'en' ? `Tranche ${index}/${trancheCount}` : `第 ${index}/${trancheCount} 批`

    plans.push({
      index,
      label,
      amountMinor,
      quantityScaled,
      suggestedPriceScaled,
      rationale
    })
  }

  return plans
}

/**
 * Pure deterministic Pre-Trade Portfolio Impact Simulator.
 * Computes cash/reserve redline checks, concentration & rebalance drift shifts,
 * 6-flag risk escalations, look-through underlying overlap, top-3 stress-test deltas,
 * and technical MA5 anti-chase tranches strictly in memory.
 */
export function simulatePreTradeImpactPure(
  input: SimulatePreTradeImpactInput,
  locale: AppLocale = getAppLocale()
): PreTradeImpactResult {
  const { request, asOfDate, baseCurrency, summary, positions } = input
  const scope: ViewScope = input.scope ?? request.scope ?? 'net_worth'
  const groupScopeKey = input.groupScopeKey ?? request.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
  const action = request.action
  const targetMarket = request.market
  const canonicalSymbol = canonicalTargetSymbol(targetMarket, request.symbol)

  // Match existing position (by assetId first, else by (market, canonicalSymbol))
  const matchedPosition =
    (request.assetId ? positions.find((p) => p.assetId === request.assetId) : undefined) ??
    positions.find(
      (p) =>
        sameMarketSymbol(p.asset.market, p.asset.symbol, targetMarket, canonicalSymbol) &&
        (!request.accountId || p.accountId === request.accountId)
    ) ??
    positions.find((p) =>
      sameMarketSymbol(p.asset.market, p.asset.symbol, targetMarket, canonicalSymbol)
    )

  const targetMeta = input.targetAsset ?? null
  const assetName =
    targetMeta?.name?.trim() ||
    matchedPosition?.asset.name?.trim() ||
    request.symbol.trim()
  const assetClass: AssetClass =
    targetMeta?.assetClass ??
    matchedPosition?.asset.assetClass ??
    inferAssetClassForMarket(targetMarket)
  const currency: CurrencyCode =
    request.currency ??
    targetMeta?.currency ??
    matchedPosition?.asset.currency ??
    inferCurrencyForMarket(targetMarket)
  const priceUnit: PriceUnit =
    targetMeta?.priceUnit ?? matchedPosition?.asset.priceUnit ?? 'share'
  const targetAssetId = request.assetId ?? targetMeta?.assetId ?? matchedPosition?.assetId ?? null
  const targetInstrumentId =
    targetMeta?.instrumentId ?? matchedPosition?.asset.instrumentId ?? null
  const feeBps = Math.max(
    0,
    Math.trunc(input.feeBps ?? targetMeta?.defaultFeeBps ?? matchedPosition?.asset.defaultFeeBps ?? 10)
  )

  const snapshot = input.technicalSnapshot ?? null
  const snapshotAvailable = Boolean(snapshot && snapshot.barCount > 0)

  // Resolve estimated unit price in trade currency (scaled 1e6)
  const snapshotPriceScaled =
    snapshotAvailable && snapshot!.latestClose !== null && snapshot!.latestClose > 0
      ? toScaledPrice(snapshot!.latestClose)
      : null
  const estimatedUnitPriceScaled: number | null =
    request.unitPriceScaled != null && request.unitPriceScaled > 0
      ? Math.trunc(request.unitPriceScaled)
      : input.unitPriceScaled != null && input.unitPriceScaled > 0
        ? Math.trunc(input.unitPriceScaled)
        : matchedPosition?.marketPriceScaled != null && matchedPosition.marketPriceScaled > 0
          ? Math.trunc(matchedPosition.marketPriceScaled)
          : snapshotPriceScaled

  const warnings: string[] = []

  // Resolve exact integer/BigInt plannedAmountMinor and estimatedQuantityScaled
  let plannedAmountMinor = 0
  let estimatedQuantityScaled: number | null = null

  if (request.plannedAmountMinor != null && request.plannedAmountMinor > 0) {
    plannedAmountMinor = Math.trunc(request.plannedAmountMinor)
    if (request.plannedQuantityScaled != null && request.plannedQuantityScaled > 0) {
      estimatedQuantityScaled = Math.trunc(request.plannedQuantityScaled)
    } else if (estimatedUnitPriceScaled !== null && estimatedUnitPriceScaled > 0) {
      const minorFactorBig = BigInt(currencyMinorFactor(currency))
      estimatedQuantityScaled = toSafeNumber(
        mulDivHalfEven(
          BigInt(plannedAmountMinor) * QTY_SCALE_BIGINT,
          PRICE_SCALE_BIGINT,
          minorFactorBig * BigInt(estimatedUnitPriceScaled)
        ),
        'pretrade.estimatedQty'
      )
    }
  } else if (request.plannedQuantityScaled != null && request.plannedQuantityScaled > 0) {
    estimatedQuantityScaled = Math.trunc(request.plannedQuantityScaled)
    if (estimatedUnitPriceScaled !== null && estimatedUnitPriceScaled > 0) {
      plannedAmountMinor = calcGrossMinor(
        estimatedQuantityScaled,
        estimatedUnitPriceScaled,
        currency
      )
    } else {
      warnings.push(
        locale === 'en'
          ? `No reference price available for ${canonicalSymbol}; enter a unit price or planned amount to size cash impact.`
          : `暂无 ${canonicalSymbol} 的参考单价，无法按数量精确折算成交金额，建议补充单价或直接输入计划金额。`
      )
    }
  }

  // Convert plannedAmountMinor -> baseCurrency using exact BigInt FX conversion
  const fxRateMicros: number | null =
    currency === baseCurrency
      ? FX_SCALE
      : input.fxRateToBaseMicros != null && input.fxRateToBaseMicros > 0
        ? Math.trunc(input.fxRateToBaseMicros)
        : matchedPosition?.fxRateToBaseMicros != null && matchedPosition.fxRateToBaseMicros > 0
          ? Math.trunc(matchedPosition.fxRateToBaseMicros)
          : null

  const missingFxForTrade = currency !== baseCurrency && fxRateMicros === null
  let plannedAmountBaseMinor = 0
  if (currency === baseCurrency) {
    plannedAmountBaseMinor = plannedAmountMinor
  } else if (fxRateMicros !== null) {
    plannedAmountBaseMinor = convertMinorCurrency(
      plannedAmountMinor,
      currency,
      baseCurrency,
      fxRateMicros
    )
  } else if (plannedAmountMinor > 0) {
    warnings.push(
      locale === 'en'
        ? `Missing ${currency}/${baseCurrency} FX rate; base-currency cash and concentration impact could not be converted.`
        : `缺少 ${currency}/${baseCurrency} 汇率，无法将本次计划金额折算为基准币种，请先刷新或补充汇率。`
    )
  }

  const reserveWindowDays = Math.max(1, Math.trunc(input.reserveWindowDays ?? 30))

  // P1-08: Compute sellable holding cap BEFORE projecting cash, fees, weights, risk, or stress
  let sellCappedToHolding = false
  let sellZeroHolding = false
  let effectivePlannedAmountMinor = plannedAmountMinor
  let effectivePlannedAmountBaseMinor = plannedAmountBaseMinor
  let effectiveEstimatedQuantityScaled = estimatedQuantityScaled

  if (action === 'sell') {
    const matchedIndices = findMatchedPositionIndices(
      positions,
      targetAssetId,
      request.accountId ?? null,
      targetMarket,
      canonicalSymbol
    )
    let currentSymbolValueBaseBig = 0n
    let currentSymbolValueNativeBig = 0n
    let currentSymbolQtyBig = 0n
    let allMatchedSameCurrency = matchedIndices.length > 0

    for (const idx of matchedIndices) {
      const pos = positions[idx]
      if (pos.asset.assetClass === 'liability') continue
      const mvBase = Math.max(0, Math.trunc(pos.marketValueBaseMinor ?? 0))
      const mvNative = Math.max(0, Math.trunc(pos.marketValueMinor ?? 0))
      const qty = Math.max(0, Math.trunc(pos.quantityScaled ?? 0))
      if (mvBase > 0) currentSymbolValueBaseBig += BigInt(mvBase)
      if (mvNative > 0) currentSymbolValueNativeBig += BigInt(mvNative)
      if (qty > 0) currentSymbolQtyBig += BigInt(qty)
      if (pos.asset.currency !== currency) allMatchedSameCurrency = false
    }

    const currentSymbolValueBaseMinor = toSafeNumber(
      currentSymbolValueBaseBig,
      'pretrade.currentSymbolValueBase'
    )

    const exceedsHeldBase = plannedAmountBaseMinor > currentSymbolValueBaseMinor
    const exceedsHeldNativeMissingFx =
      missingFxForTrade &&
      plannedAmountMinor > 0 &&
      BigInt(plannedAmountMinor) > currentSymbolValueNativeBig

    if (exceedsHeldBase || exceedsHeldNativeMissingFx) {
      sellCappedToHolding = true
      sellZeroHolding =
        currentSymbolValueBaseMinor <= 0 &&
        (!missingFxForTrade || currentSymbolValueNativeBig <= 0n)
      effectivePlannedAmountBaseMinor = Math.max(0, currentSymbolValueBaseMinor)

      if (sellZeroHolding) {
        effectivePlannedAmountMinor = 0
        effectiveEstimatedQuantityScaled = 0
      } else {
        if (currency === baseCurrency) {
          effectivePlannedAmountMinor = effectivePlannedAmountBaseMinor
        } else if (allMatchedSameCurrency && currentSymbolValueNativeBig > 0n) {
          const cappedNativeBig =
            currentSymbolValueNativeBig < BigInt(plannedAmountMinor)
              ? currentSymbolValueNativeBig
              : BigInt(plannedAmountMinor)
          effectivePlannedAmountMinor = toSafeNumber(cappedNativeBig, 'pretrade.effectiveNative')
        } else if (plannedAmountBaseMinor > 0) {
          effectivePlannedAmountMinor = toSafeNumber(
            mulDivHalfEven(
              BigInt(plannedAmountMinor),
              BigInt(effectivePlannedAmountBaseMinor),
              BigInt(plannedAmountBaseMinor)
            ),
            'pretrade.effectiveNativeScaled'
          )
        } else {
          effectivePlannedAmountMinor = 0
        }

        if (currentSymbolQtyBig > 0n) {
          if (effectiveEstimatedQuantityScaled !== null) {
            const qtyBig = BigInt(Math.max(0, Math.trunc(effectiveEstimatedQuantityScaled)))
            effectiveEstimatedQuantityScaled = toSafeNumber(
              qtyBig > currentSymbolQtyBig ? currentSymbolQtyBig : qtyBig,
              'pretrade.effectiveQty'
            )
          } else {
            effectiveEstimatedQuantityScaled = toSafeNumber(
              currentSymbolQtyBig,
              'pretrade.effectiveQtyAll'
            )
          }
        }
      }
    }
  }

  const estimatedFeeBaseMinor = calcFeeMinor(effectivePlannedAmountBaseMinor, feeBps)

  // 1. Cash & obligation reserve redline impact (exact BigInt math + P1-09 FX unity)
  const beforeCashRows = buildBaselineCashRows(summary, baseCurrency, input.cashByCurrencyBaseMinor)
  const obligationFxComplete = input.obligationFxComplete !== false
  const fxComplete =
    obligationFxComplete && !missingFxForTrade && !beforeCashRows.some((c) => c.missingFx)

  const availBeforeBig = BigInt(Math.trunc(input.availableCashBaseMinor))
  const reserveBig = BigInt(Math.max(0, Math.trunc(input.reserve30dBaseMinor)))
  const cashDeltaBig =
    action === 'buy'
      ? -(BigInt(effectivePlannedAmountBaseMinor) + BigInt(estimatedFeeBaseMinor))
      : BigInt(Math.max(0, effectivePlannedAmountBaseMinor - estimatedFeeBaseMinor))
  const availAfterBig = availBeforeBig + cashDeltaBig

  const rawRealInvestableBeforeBig = availBeforeBig > reserveBig ? availBeforeBig - reserveBig : 0n
  const rawRealInvestableAfterBig = availAfterBig > reserveBig ? availAfterBig - reserveBig : 0n
  const realInvestableBeforeBig = fxComplete ? rawRealInvestableBeforeBig : 0n
  const realInvestableAfterBig = fxComplete ? rawRealInvestableAfterBig : 0n
  const shortfallBeforeBig = reserveBig > availBeforeBig ? reserveBig - availBeforeBig : 0n
  const shortfallAfterBig = reserveBig > availAfterBig ? reserveBig - availAfterBig : 0n
  const shortfallDeltaBig = shortfallAfterBig - shortfallBeforeBig

  const buyBreachesReserve =
    action === 'buy' && (availAfterBig < reserveBig || shortfallDeltaBig > 0n)
  const sellHasRemainingShortfall = action === 'sell' && shortfallAfterBig > 0n
  const breachesReserveRedline = buyBreachesReserve || sellHasRemainingShortfall || !fxComplete

  const cashImpact: PreTradeCashImpact = {
    availableCashBeforeBaseMinor: toSafeNumber(availBeforeBig, 'pretrade.availBefore'),
    availableCashAfterBaseMinor: toSafeNumber(availAfterBig, 'pretrade.availAfter'),
    realInvestableBeforeBaseMinor: toSafeNumber(
      realInvestableBeforeBig,
      'pretrade.realInvestableBefore'
    ),
    realInvestableAfterBaseMinor: toSafeNumber(
      realInvestableAfterBig,
      'pretrade.realInvestableAfter'
    ),
    reserve30dBaseMinor: toSafeNumber(reserveBig, 'pretrade.reserve30d'),
    breachesReserveRedline,
    shortfallDeltaBaseMinor: toSafeNumber(shortfallDeltaBig, 'pretrade.shortfallDelta'),
    reserveWindowDays,
    fxComplete,
    sellCappedToHolding,
    effectivePlannedAmountBaseMinor
  }

  // 2. Project portfolio positions & cash before vs after trade
  const afterCashRows = projectCashRowsAfterTrade(
    beforeCashRows,
    action,
    currency,
    baseCurrency,
    effectivePlannedAmountBaseMinor,
    estimatedFeeBaseMinor
  )

  const projected = projectPositionsAfterTrade({
    positions,
    action,
    targetAssetId,
    targetAccountId: request.accountId ?? null,
    targetMarket,
    targetSymbol: canonicalSymbol,
    targetName: assetName,
    targetAssetClass: assetClass,
    targetCurrency: currency,
    targetPriceUnit: priceUnit,
    targetFeeBps: feeBps,
    targetInstrumentId,
    plannedAmountMinor: effectivePlannedAmountMinor,
    plannedAmountBaseMinor: effectivePlannedAmountBaseMinor,
    estimatedUnitPriceScaled,
    estimatedQuantityScaled: effectiveEstimatedQuantityScaled,
    fxRateToBaseMicros: fxRateMicros,
    missingFxForTrade,
    groupScopeKey
  })

  if (sellCappedToHolding) {
    if (sellZeroHolding) {
      warnings.push(
        locale === 'en'
          ? `Planned sell for ${canonicalSymbol} exceeds current sellable holding (0 held); projected proceeds and fees are capped at 0 so no phantom cash is created.`
          : `计划卖出 ${canonicalSymbol} 超过当前可卖持仓（当前无可用持仓市值），推演回笼现金与手续费已按 0 上限截断，不产生虚拟现金。`
      )
    } else {
      warnings.push(
        locale === 'en'
          ? `Planned sell amount for ${canonicalSymbol} exceeds current sellable holding value; cash proceeds, fees, weights, and stress projections are capped to actual held value.`
          : `计划卖出 ${canonicalSymbol} 的金额高于当前可卖持仓市值，现金回笼、手续费、权重与压力测试推演均已按实际可卖持仓上限截断。`
      )
    }
  } else if (projected.sellExceedsHeld) {
    warnings.push(
      locale === 'en'
        ? `Planned sell amount for ${canonicalSymbol} exceeds current held market value; projected exposure is floored at 0%.`
        : `计划卖出 ${canonicalSymbol} 的金额高于当前持仓市值，推演后该标的持仓权重按 0% 下限计。`
    )
  }

  // 3. Concentration & rebalance drift impact
  const concBefore = computeConcentrationMetrics({
    positions,
    cashRows: beforeCashRows,
    targetMarket,
    targetSymbol: canonicalSymbol,
    targetAssetClass: assetClass,
    targetCurrency: currency
  })
  const concAfter = computeConcentrationMetrics({
    positions: projected.projectedPositions,
    cashRows: afterCashRows,
    targetMarket,
    targetSymbol: canonicalSymbol,
    targetAssetClass: assetClass,
    targetCurrency: currency
  })

  const maxDriftBeforeBps = computeMaxDriftBps(positions, beforeCashRows, input.rebalanceTarget)
  const maxDriftAfterBps = computeMaxDriftBps(
    projected.projectedPositions,
    afterCashRows,
    input.rebalanceTarget
  )

  const concentrationImpact = {
    symbolWeightBeforeBps: concBefore.symbolWeightBps,
    symbolWeightAfterBps: concAfter.symbolWeightBps,
    assetClass,
    assetClassWeightBeforeBps: concBefore.assetClassWeightBps,
    assetClassWeightAfterBps: concAfter.assetClassWeightBps,
    marketWeightBeforeBps: concBefore.marketWeightBps,
    marketWeightAfterBps: concAfter.marketWeightBps,
    currencyWeightBeforeBps: concBefore.currencyWeightBps,
    currencyWeightAfterBps: concAfter.currencyWeightBps,
    maxDriftBeforeBps,
    maxDriftAfterBps
  }

  // 4. 6-Flag Risk Exposure before vs after
  const targetGuard =
    targetMeta && (targetMeta.stopLossPriceScaled != null || targetMeta.targetPriceScaled != null)
      ? {
          stopLoss: targetMeta.stopLossPriceScaled ?? null,
          target: targetMeta.targetPriceScaled ?? null
        }
      : null

  const riskThresholds: RiskExposureThresholds = {
    ...DEFAULT_RISK_EXPOSURE_THRESHOLDS,
    ...(input.riskThresholds ?? {})
  }

  const riskBefore = computePortfolioRiskExposure(
    {
      scope,
      groupScopeKey,
      asOfDate,
      baseCurrency,
      positions: buildRiskPositionInputs(
        positions,
        input.guardPricesByAssetId,
        input.staleAssetIds,
        targetAssetId,
        targetGuard
      ),
      cashBalances: buildRiskCashInputs(beforeCashRows),
      missingFxCount: input.missingFxCount,
      staleFxCount: input.staleFxCount,
      currentDrawdownRatio: input.currentDrawdownRatio,
      maxDrawdownRatio: input.maxDrawdownRatio ?? summary.twr.maxDrawdown,
      activeSignals: input.activeSignals ? [...input.activeSignals] : undefined,
      thresholds: riskThresholds
    },
    locale
  )

  const riskAfter = computePortfolioRiskExposure(
    {
      scope,
      groupScopeKey,
      asOfDate,
      baseCurrency,
      positions: buildRiskPositionInputs(
        projected.projectedPositions,
        input.guardPricesByAssetId,
        input.staleAssetIds,
        targetAssetId,
        targetGuard
      ),
      cashBalances: buildRiskCashInputs(afterCashRows),
      missingFxCount: (input.missingFxCount ?? 0) + (missingFxForTrade ? 1 : 0),
      staleFxCount: input.staleFxCount,
      currentDrawdownRatio: input.currentDrawdownRatio,
      maxDrawdownRatio: input.maxDrawdownRatio ?? summary.twr.maxDrawdown,
      activeSignals: input.activeSignals ? [...input.activeSignals] : undefined,
      thresholds: riskThresholds
    },
    locale
  )

  const beforeFlagMap = new Map(riskBefore.flags.map((f) => [f.id, f] as const))
  const afterFlagMap = new Map(riskAfter.flags.map((f) => [f.id, f] as const))

  const riskFlagChanges: PreTradeRiskChangeItem[] = RISK_FLAG_IDS.map((flagId: RiskFlagId) => {
    const bf = beforeFlagMap.get(flagId)
    const af = afterFlagMap.get(flagId)
    const statusBefore: RiskFlagStatus = bf?.status ?? 'unavailable'
    const statusAfter: RiskFlagStatus = af?.status ?? 'unavailable'
    return {
      id: flagId,
      statusBefore,
      statusAfter,
      metricBefore: bf?.metricText ?? '-',
      metricAfter: af?.metricText ?? '-',
      escalated: isRiskStatusEscalated(statusBefore, statusAfter)
    }
  })

  // 5. Look-Through Underlying Overlap
  const overlapHits = computeOverlapHits({
    beforePositions: positions,
    afterPositions: projected.projectedPositions,
    beforeCashRows,
    afterCashRows,
    targetSymbol: canonicalSymbol,
    targetMarket,
    targetInstrumentId,
    fundDisclosures: input.fundDisclosures ?? []
  })

  // 6. Top-3 Built-in Stress Test Deltas
  const stressDeltas = computeStressDeltas({
    summary,
    beforePositions: positions,
    afterPositions: projected.projectedPositions,
    beforeCashRows,
    afterCashRows,
    reserve30dBaseMinor: cashImpact.reserve30dBaseMinor,
    locale
  })

  // 7. Technical Guardrail (MA5 anti-chase + 1..5 staged tranches)
  const biasMa5Pct = snapshotAvailable ? snapshot!.biasMa5Pct : null
  const overextendedAboveMa5 =
    snapshotAvailable &&
    (biasMa5Pct !== null ? biasMa5Pct > 5 : snapshot!.overextendedAboveMa5 === true)

  const recommendedTranches = buildRecommendedTranches({
    action,
    plannedAmountMinor: effectivePlannedAmountMinor,
    currency,
    requestedTranches: request.tranches,
    estimatedUnitPriceScaled,
    snapshot,
    overextendedAboveMa5,
    locale
  })

  const technicalGuardrail = {
    available: snapshotAvailable,
    biasMa5Pct,
    overextendedAboveMa5,
    buyZoneSignal: snapshotAvailable ? snapshot!.buyZoneSignal : null,
    maAlignment: snapshotAvailable ? snapshot!.maAlignment : null,
    recommendedTranches
  }

  // 8. Assemble bilingual warnings & overallVerdict
  if (buyBreachesReserve) {
    warnings.push(
      locale === 'en'
        ? `Breaches ${reserveWindowDays}-day obligation reserve redline: post-trade available cash falls below mandatory upcoming bills (insufficient personal real investable cash).`
        : `触发未来 ${reserveWindowDays} 天必付款安全垫红线：交易后可用现金将低于必付款预留（个人真实可投现金不足），建议缩小金额或暂缓买入。`
    )
  } else if (sellHasRemainingShortfall) {
    warnings.push(
      locale === 'en'
        ? `Remaining ${reserveWindowDays}-day obligation reserve shortfall after this sell: post-trade available cash still falls below mandatory upcoming bills (personal real investable cash remains 0).`
        : `卖出后仍存在未来 ${reserveWindowDays} 天必付款安全垫缺口：交易后可用现金仍低于必付款预留（个人真实可投现金仍为 0），请留意现金流覆盖缺口。`
    )
  }

  if (!obligationFxComplete) {
    const missingCcys = (input.missingObligationFxCurrencies ?? []).filter(
      (c) => c !== baseCurrency
    )
    const ccyNoteEn = missingCcys.length > 0 ? ` (${missingCcys.join(', ')})` : ''
    const ccyNoteZh = missingCcys.length > 0 ? `（${missingCcys.join('、')}）` : ''
    warnings.push(
      locale === 'en'
        ? `Incomplete FX rates for mandatory obligations${ccyNoteEn} within the ${reserveWindowDays}-day reserve window; personal real investable cash and reserve safety cannot be confirmed.`
        : `未来 ${reserveWindowDays} 天必付款安全垫窗口存在缺失或过期汇率${ccyNoteZh}，无法确认个人真实可投现金与安全垫达标状态，请先刷新或补充汇率。`
    )
  } else if (!fxComplete && !missingFxForTrade) {
    warnings.push(
      locale === 'en'
        ? 'Missing FX rates on cash balances prevent confirming reserve coverage and personal real investable cash.'
        : '现金账户存在缺失汇率，无法完整确认安全垫覆盖与个人真实可投现金，请先刷新或补充汇率。'
    )
  }

  const singleSevereIncrease =
    action === 'buy' &&
    concentrationImpact.symbolWeightAfterBps >= riskThresholds.singleConcentrationAlertBps &&
    concentrationImpact.symbolWeightAfterBps > concentrationImpact.symbolWeightBeforeBps

  const escalatedAlertFlags = riskFlagChanges.filter((f) => f.escalated && f.statusAfter === 'alert')
  const escalatedWarnFlags = riskFlagChanges.filter(
    (f) => f.escalated && f.statusAfter === 'warning'
  )

  if (
    singleSevereIncrease ||
    escalatedAlertFlags.some((f) => f.id === 'single_concentration')
  ) {
    warnings.push(
      locale === 'en'
        ? `Single-symbol concentration reaches ${formatBpsPct(concentrationImpact.symbolWeightAfterBps)} (up from ${formatBpsPct(concentrationImpact.symbolWeightBeforeBps)}), exceeding the ${formatBpsPct(riskThresholds.singleConcentrationAlertBps)} alert threshold.`
        : `单标的集中度将从 ${formatBpsPct(concentrationImpact.symbolWeightBeforeBps)} 升至 ${formatBpsPct(concentrationImpact.symbolWeightAfterBps)}，超过 ${formatBpsPct(riskThresholds.singleConcentrationAlertBps)} 警戒线。`
    )
  } else if (escalatedWarnFlags.some((f) => f.id === 'single_concentration')) {
    warnings.push(
      locale === 'en'
        ? `Single-symbol weight rises from ${formatBpsPct(concentrationImpact.symbolWeightBeforeBps)} to ${formatBpsPct(concentrationImpact.symbolWeightAfterBps)}, entering the concentration warning zone.`
        : `单标的权重将从 ${formatBpsPct(concentrationImpact.symbolWeightBeforeBps)} 升至 ${formatBpsPct(concentrationImpact.symbolWeightAfterBps)}，进入集中度关注区间。`
    )
  }

  for (const flag of [...escalatedAlertFlags, ...escalatedWarnFlags]) {
    if (flag.id === 'single_concentration') continue
    warnings.push(
      locale === 'en'
        ? `Risk flag "${flag.id}" escalates from ${flag.statusBefore} to ${flag.statusAfter} (${flag.metricBefore} -> ${flag.metricAfter}).`
        : `组合风控项「${flag.id}」等级从 ${flag.statusBefore} 上升至 ${flag.statusAfter}（${flag.metricBefore} -> ${flag.metricAfter}）。`
    )
  }

  if (action === 'buy' && overextendedAboveMa5) {
    const biasText = biasMa5Pct !== null ? `+${biasMa5Pct.toFixed(2)}%` : '>+5.00%'
    warnings.push(
      locale === 'en'
        ? `Price is overextended at ${biasText} above MA5; consider staged pullback tranches instead of chasing in a single fill.`
        : `当前价格高于 5 日均线 ${biasText}（短线乖离偏高），建议按分批回踩档位建仓而非一次性追高。`
    )
  }

  const significantOverlapHits = overlapHits.filter((h) => h.deltaBps >= 200)
  if (significantOverlapHits.length > 0) {
    const topHit = significantOverlapHits[0]
    const fundList = topHit.sharedByFunds.join(', ')
    warnings.push(
      locale === 'en'
        ? `Look-through overlap: ${topHit.underlyingSymbol} (${topHit.underlyingName}) increases by +${formatBpsPct(topHit.deltaBps)} to ${formatBpsPct(topHit.projectedWeightBps)} across ${fundList}.`
        : `底层穿透重叠提示：${topHit.underlyingSymbol}（${topHit.underlyingName}）合计权重将增加 +${formatBpsPct(topHit.deltaBps)} 至 ${formatBpsPct(topHit.projectedWeightBps)}（重叠基金：${fundList}）。`
    )
  }

  let overallVerdict: PreTradeImpactResult['overallVerdict'] = 'clear'
  if (
    buyBreachesReserve ||
    sellZeroHolding ||
    (!fxComplete && action === 'buy') ||
    escalatedAlertFlags.length > 0 ||
    singleSevereIncrease
  ) {
    overallVerdict = 'blocked_recommended'
  } else if (
    sellCappedToHolding ||
    sellHasRemainingShortfall ||
    !fxComplete ||
    (action === 'buy' && overextendedAboveMa5) ||
    escalatedWarnFlags.length > 0 ||
    significantOverlapHits.length > 0
  ) {
    overallVerdict = 'caution'
  }

  return {
    symbol: canonicalSymbol,
    market: targetMarket,
    assetName,
    currency,
    baseCurrency,
    action,
    plannedAmountMinor,
    plannedAmountBaseMinor,
    estimatedUnitPriceScaled,
    estimatedQuantityScaled,
    estimatedFeeBaseMinor,
    cashImpact,
    concentrationImpact,
    riskFlagChanges,
    overlapHits,
    stressDeltas,
    technicalGuardrail,
    overallVerdict,
    warnings,
    computedAt: input.computedAt ?? new Date().toISOString()
  }
}
