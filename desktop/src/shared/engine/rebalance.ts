// Pure dual-mode portfolio rebalancing engine (Spec V2.2 §4.3).
// Enforces portfolio-cash vs external-cash boundary, non-investment exclusion,
// holding-level lot rounding + fee bps, and post-rounding bill-reserve re-validation.
// Zero Electron / DOM / Node-FS dependencies.

import { tShared, getAppLocale, formatMoney, formatPercent, formatQuantity, type AppLocale } from '../i18n/core'
import type {
  AssetClass,
  AssetRecord,
  ComputedPosition,
  CurrencyCode,
  RebalanceFundingSource,
  RebalanceOrderSuggestion,
  RebalancePlanResult,
  RebalanceStrategy,
  RebalanceTargetLevel,
  RebalanceTemplate
} from '../types/domain'
import { isNonInvestmentAssetClass } from '../types/domain'
import {
  BPS_SCALE,
  BPS_SCALE_BIGINT,
  FX_SCALE,
  FX_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  QTY_SCALE,
  QTY_SCALE_BIGINT,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'

// ---------------------------------------------------------------------------
// 5 Built-in Asset-Class Rebalance Templates (Strictly summing to 10,000 bps)
// ---------------------------------------------------------------------------

export function getRebalanceTemplates(locale: AppLocale = getAppLocale()): readonly RebalanceTemplate[] {
  return [
    {
      id: 'global_balanced',
      name: tShared(locale, 'planning:balanced'),
      description: tShared(locale, 'planning:balancedDetails'),
      weightsBps: {
        equity_us: 3000,
        equity_cn: 1500,
        equity_hk: 1000,
        equity_global: 1000,
        fixed_income: 2000,
        gold: 1000,
        cash: 500
      }
    },
    {
      id: 'classic_60_40',
      name: tShared(locale, 'planning:classic'),
      description: tShared(locale, 'planning:classicDetails'),
      weightsBps: {
        equity_us: 4000,
        equity_cn: 2000,
        fixed_income: 4000
      }
    },
    {
      id: 'all_weather',
      name: tShared(locale, 'planning:allWeather'),
      description: tShared(locale, 'planning:allWeatherDetails'),
      weightsBps: {
        equity_global: 3000,
        fixed_income: 5500,
        gold: 1500
      }
    },
    {
      id: 'permanent_portfolio',
      name: tShared(locale, 'planning:permanent'),
      description: tShared(locale, 'planning:permanentDetails'),
      weightsBps: {
        equity_global: 2500,
        fixed_income: 2500,
        gold: 2500,
        cash: 2500
      }
    },
    {
      id: 'equity_bond_crypto',
      name: tShared(locale, 'planning:crypto'),
      description: tShared(locale, 'planning:cryptoDetails'),
      weightsBps: {
        equity_us: 3500,
        equity_cn: 1500,
        fixed_income: 2500,
        gold: 1000,
        crypto: 1000,
        cash: 500
      }
    }
  ]
}

export const REBALANCE_TEMPLATES = getRebalanceTemplates('zh-CN')

function getAssetClassLabels(locale: AppLocale): Record<AssetClass, string> {
  return {
    equity_cn: tShared(locale, 'backend:classMainland'),
    equity_hk: tShared(locale, 'backend:classHk'),
    equity_us: tShared(locale, 'backend:classUs'),
    equity_global: tShared(locale, 'backend:reportGlobal'),
    etf: tShared(locale, 'backend:classListedEtf'),
    mutual_fund: tShared(locale, 'backend:classMutualFund'),
    cash: tShared(locale, 'backend:reportCash'),
    fixed_income: tShared(locale, 'backend:reportFixed'),
    gold: tShared(locale, 'backend:reportGold'),
    crypto: tShared(locale, 'backend:reportCrypto'),
    bank_wealth: tShared(locale, 'backend:classBank'),
    real_estate: tShared(locale, 'backend:reportProperty'),
    liability: tShared(locale, 'backend:classDebt'),
    other: tShared(locale, 'backend:classOther')
  }
}

export function validateTargetWeightsBps(weightsBps: Readonly<Record<string, number>>): void {
  const entries = Object.entries(weightsBps)
  if (entries.length === 0) {
    throw new Error('Target weights cannot be empty')
  }
  let sum = 0
  for (const [key, w] of entries) {
    if (!Number.isSafeInteger(w) || w < 0 || w > BPS_SCALE) {
      throw new Error(`Invalid target weight for "${key}": ${w} (must be integer 0..${BPS_SCALE})`)
    }
    sum += w
  }
  if (sum !== BPS_SCALE) {
    throw new Error(`Target weights must sum to ${BPS_SCALE} bps (100.00%), got ${sum}`)
  }
}

export interface RebalancePlanInput {
  mode: RebalanceTargetLevel
  fundingSource: RebalanceFundingSource
  strategy: RebalanceStrategy
  positions: ReadonlyArray<ComputedPosition>
  /** Optional metadata for target holdings with zero current position */
  catalogAssets?: ReadonlyArray<AssetRecord>
  portfolioCashTotalBaseMinor: number
  /** Settled available cash (total - frozen). Defaults to portfolioCashTotalBaseMinor. */
  portfolioCashAvailableBaseMinor?: number
  reservedBillsBaseMinor: number
  /** Optional sum of per-account-currency shortfalls (accounts where reserved > available) */
  portfolioBillShortfallBaseMinor?: number
  /** User-requested cash to deploy (portfolio_cash) or inject (external_cash). */
  requestedCashBaseMinor?: number
  /** Optional caller-supplied unvalued non-zero asset symbols (R2 #23) */
  unvaluedAssetSymbols?: ReadonlyArray<string>
  targetWeightsBps: Readonly<Record<string, number>>
  driftThresholdBps: number
  minTradeMinor: number
  baseCurrency: CurrencyCode
  defaultAssetClassFeeBps?: number
}

interface HoldingOrderContext {
  asset: AssetRecord
  marketPriceScaled: number | null
  fxRateToBaseMicros: number | null
  heldQtyScaled: number
  lotQtyScaled: number
  allowFractional: boolean
  feeBps: number
  effectiveMinTradeBaseMinor: number
}

interface WorkingOrder {
  order: RebalanceOrderSuggestion
  holdingCtx: HoldingOrderContext | null
  isCashBucket: boolean
}

function calcHoldingTradeBase(
  qtyScaled: number,
  marketPriceScaled: number,
  assetCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRateToBaseMicros: number,
  feeBps: number
): { grossBaseMinor: number; feeBaseMinor: number } {
  if (qtyScaled <= 0) {
    return { grossBaseMinor: 0, feeBaseMinor: 0 }
  }
  const nativeGross = calcGrossMinor(qtyScaled, marketPriceScaled, assetCurrency)
  const grossBaseMinor =
    assetCurrency === baseCurrency
      ? nativeGross
      : convertMinorCurrency(nativeGross, assetCurrency, baseCurrency, fxRateToBaseMicros)
  const feeBaseMinor = calcFeeMinor(grossBaseMinor, feeBps)
  return { grossBaseMinor, feeBaseMinor }
}

function sizeHoldingBuyToBudget(
  budgetBaseMinor: number,
  ctx: HoldingOrderContext,
  baseCurrency: CurrencyCode
): { qtyScaled: number; grossBaseMinor: number; feeBaseMinor: number } {
  if (
    budgetBaseMinor <= 0 ||
    ctx.marketPriceScaled === null ||
    ctx.marketPriceScaled <= 0 ||
    ctx.fxRateToBaseMicros === null ||
    ctx.fxRateToBaseMicros <= 0
  ) {
    return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
  }

  if (!ctx.allowFractional) {
    const oneLot = calcHoldingTradeBase(
      ctx.lotQtyScaled,
      ctx.marketPriceScaled,
      ctx.asset.currency,
      baseCurrency,
      ctx.fxRateToBaseMicros,
      ctx.feeBps
    )
    const oneLotAllIn = oneLot.grossBaseMinor + oneLot.feeBaseMinor
    if (oneLotAllIn <= 0) {
      return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
    }
    let lots = Math.floor(budgetBaseMinor / oneLotAllIn)
    if (lots < 0) lots = 0

    let qtyScaled = toSafeNumber(BigInt(lots) * BigInt(ctx.lotQtyScaled), 'buyLotQtyScaled')
    let trade = calcHoldingTradeBase(
      qtyScaled,
      ctx.marketPriceScaled,
      ctx.asset.currency,
      baseCurrency,
      ctx.fxRateToBaseMicros,
      ctx.feeBps
    )

    // Adjust down if aggregate fee rounding pushes all-in over budget
    while (lots > 0 && trade.grossBaseMinor + trade.feeBaseMinor > budgetBaseMinor) {
      lots -= 1
      qtyScaled = toSafeNumber(BigInt(lots) * BigInt(ctx.lotQtyScaled), 'buyLotQtyScaled')
      trade = calcHoldingTradeBase(
        qtyScaled,
        ctx.marketPriceScaled,
        ctx.asset.currency,
        baseCurrency,
        ctx.fxRateToBaseMicros,
        ctx.feeBps
      )
    }

    // Check if +1 lot actually fits cleanly (when aggregate Half-Even fee is smaller)
    const nextQty = toSafeNumber(BigInt(lots + 1) * BigInt(ctx.lotQtyScaled), 'buyLotQtyScaledNext')
    const nextTrade = calcHoldingTradeBase(
      nextQty,
      ctx.marketPriceScaled,
      ctx.asset.currency,
      baseCurrency,
      ctx.fxRateToBaseMicros,
      ctx.feeBps
    )
    if (nextTrade.grossBaseMinor + nextTrade.feeBaseMinor <= budgetBaseMinor) {
      qtyScaled = nextQty
      trade = nextTrade
    }

    return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
  }

  // Fractional shares allowed: back out max grossBaseMinor such that gross + fee <= budgetBaseMinor
  let maxGrossBase = toSafeNumber(
    mulDivHalfEven(BigInt(budgetBaseMinor), BPS_SCALE_BIGINT, BPS_SCALE_BIGINT + BigInt(ctx.feeBps)),
    'maxGrossBase'
  )
  while (maxGrossBase > 0 && maxGrossBase + calcFeeMinor(maxGrossBase, ctx.feeBps) > budgetBaseMinor) {
    maxGrossBase -= 1
  }
  if (maxGrossBase <= 0) {
    return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
  }

  // Convert base gross -> native gross -> scaled qty
  let nativeGrossMinor: number
  if (ctx.asset.currency === baseCurrency) {
    nativeGrossMinor = maxGrossBase
  } else {
    const invFx = mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(ctx.fxRateToBaseMicros))
    nativeGrossMinor = convertMinorCurrency(maxGrossBase, baseCurrency, ctx.asset.currency, toSafeNumber(invFx, 'invFx'))
  }

  const minorFactor = BigInt(currencyMinorFactor(ctx.asset.currency))
  let qtyScaled = toSafeNumber(
    mulDivHalfEven(
      BigInt(nativeGrossMinor) * QTY_SCALE_BIGINT,
      PRICE_SCALE_BIGINT,
      minorFactor * BigInt(ctx.marketPriceScaled)
    ),
    'fractionalQtyScaled'
  )
  if (qtyScaled <= 0) {
    return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
  }

  let trade = calcHoldingTradeBase(
    qtyScaled,
    ctx.marketPriceScaled,
    ctx.asset.currency,
    baseCurrency,
    ctx.fxRateToBaseMicros,
    ctx.feeBps
  )
  while (qtyScaled > 0 && trade.grossBaseMinor + trade.feeBaseMinor > budgetBaseMinor) {
    // Trim proportionally using BigInt arithmetic to avoid safe-integer overflow
    const overshoot = BigInt(trade.grossBaseMinor + trade.feeBaseMinor - budgetBaseMinor)
    const denom = BigInt(Math.max(1, trade.grossBaseMinor))
    const rawStep = (BigInt(qtyScaled) * overshoot) / denom
    const step = rawStep > 0n ? toSafeNumber(rawStep, 'trimStep') : 1
    qtyScaled = Math.max(0, qtyScaled - step)
    trade = calcHoldingTradeBase(
      qtyScaled,
      ctx.marketPriceScaled,
      ctx.asset.currency,
      baseCurrency,
      ctx.fxRateToBaseMicros,
      ctx.feeBps
    )
  }

  return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
}

function sizeHoldingSellToTarget(
  targetSellBaseMinor: number,
  ctx: HoldingOrderContext,
  baseCurrency: CurrencyCode
): { qtyScaled: number; grossBaseMinor: number; feeBaseMinor: number } {
  if (
    targetSellBaseMinor <= 0 ||
    ctx.heldQtyScaled <= 0 ||
    ctx.marketPriceScaled === null ||
    ctx.marketPriceScaled <= 0 ||
    ctx.fxRateToBaseMicros === null ||
    ctx.fxRateToBaseMicros <= 0
  ) {
    return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
  }

  if (!ctx.allowFractional) {
    const oneLot = calcHoldingTradeBase(
      ctx.lotQtyScaled,
      ctx.marketPriceScaled,
      ctx.asset.currency,
      baseCurrency,
      ctx.fxRateToBaseMicros,
      ctx.feeBps
    )
    if (oneLot.grossBaseMinor <= 0) {
      return { qtyScaled: 0, grossBaseMinor: 0, feeBaseMinor: 0 }
    }
    const maxLotsHeld = Math.floor(ctx.heldQtyScaled / ctx.lotQtyScaled)
    const desiredLots = Math.floor(targetSellBaseMinor / oneLot.grossBaseMinor)
    const lots = Math.max(0, Math.min(desiredLots, maxLotsHeld))
    const qtyScaled = toSafeNumber(BigInt(lots) * BigInt(ctx.lotQtyScaled), 'sellLotQtyScaled')
    const trade = calcHoldingTradeBase(
      qtyScaled,
      ctx.marketPriceScaled,
      ctx.asset.currency,
      baseCurrency,
      ctx.fxRateToBaseMicros,
      ctx.feeBps
    )
    return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
  }

  let nativeTargetMinor: number
  if (ctx.asset.currency === baseCurrency) {
    nativeTargetMinor = targetSellBaseMinor
  } else {
    const invFx = mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(ctx.fxRateToBaseMicros))
    nativeTargetMinor = convertMinorCurrency(
      targetSellBaseMinor,
      baseCurrency,
      ctx.asset.currency,
      toSafeNumber(invFx, 'invFx')
    )
  }
  const minorFactor = BigInt(currencyMinorFactor(ctx.asset.currency))
  const desiredQty = toSafeNumber(
    mulDivHalfEven(
      BigInt(nativeTargetMinor) * QTY_SCALE_BIGINT,
      PRICE_SCALE_BIGINT,
      minorFactor * BigInt(ctx.marketPriceScaled)
    ),
    'sellFractionalQty'
  )
  const qtyScaled = Math.max(0, Math.min(desiredQty, ctx.heldQtyScaled))
  const trade = calcHoldingTradeBase(
    qtyScaled,
    ctx.marketPriceScaled,
    ctx.asset.currency,
    baseCurrency,
    ctx.fxRateToBaseMicros,
    ctx.feeBps
  )
  return { qtyScaled, grossBaseMinor: trade.grossBaseMinor, feeBaseMinor: trade.feeBaseMinor }
}

export function computeRebalancePlan(input: RebalancePlanInput, locale: AppLocale = getAppLocale()): RebalancePlanResult {
  const assetClassLabels = getAssetClassLabels(locale)
  validateTargetWeightsBps(input.targetWeightsBps)

  const warnings: string[] = []
  // R2 #23: Preserve signed portfolio cash balances (NEVER clamp negative cash balances to 0!)
  const portfolioCashTotal = input.portfolioCashTotalBaseMinor
  const rawPortfolioCashAvailable =
    input.portfolioCashAvailableBaseMinor ?? input.portfolioCashTotalBaseMinor
  // Settled available cash can never exceed total cash (frozen >= 0)
  const portfolioCashAvailable = Math.min(portfolioCashTotal, rawPortfolioCashAvailable)
  const reservedBills = Math.max(0, input.reservedBillsBaseMinor)
  // Invariant:& R2 #23: Exact cash/bill shortfall that MUST be covered BEFORE any sell proceeds can fund BUY orders
  const initialBillShortfall = Math.max(
    0,
    reservedBills - portfolioCashAvailable,
    input.portfolioBillShortfallBaseMinor ?? 0
  )
  const driftThresholdBps = Math.max(0, input.driftThresholdBps)
  const planMinTradeMinor = Math.max(0, input.minTradeMinor)
  const assetClassFeeBps = Math.max(0, input.defaultAssetClassFeeBps ?? 0)

  // Strictly filter out real_estate, liability, and any non-investment positions
  const eligiblePositions = input.positions.filter(
    (p) => p.includeInInvestment && !isNonInvestmentAssetClass(p.asset.assetClass)
  )

  // R2 #23: Detect ANY in-scope non-zero holding lacking price or spot FX valuation
  const unvaluedSymbolSet = new Set<string>()
  for (const sym of input.unvaluedAssetSymbols ?? []) {
    const trimmed = sym.trim()
    if (trimmed.length > 0) unvaluedSymbolSet.add(trimmed)
  }
  for (const pos of eligiblePositions) {
    const hasNonZeroExposure =
      pos.quantityScaled !== 0 || pos.pendingBuyAmountMinor !== 0 || pos.costBasisBaseMinor !== 0
    const lacksValuation =
      pos.marketValueBaseMinor === null || pos.missingPrice || pos.missingFx
    if (hasNonZeroExposure && lacksValuation) {
      unvaluedSymbolSet.add(pos.asset.symbol || pos.assetId)
    }
  }
  const unvaluedAssetSymbols = Array.from(unvaluedSymbolSet).sort()
  const valuationIncomplete = unvaluedAssetSymbols.length > 0
  if (valuationIncomplete) {
    warnings.push(
      tShared(locale, 'planning:unvalued', { symbols: unvaluedAssetSymbols.join(locale === 'en' ? ', ' : '、') })
    )
  }

  const securitiesTotalBaseMinor = toSafeNumber(
    eligiblePositions.reduce((acc, p) => acc + BigInt(p.marketValueBaseMinor ?? 0), 0n),
    'securitiesTotalBaseMinor'
  )
  const preTotalBaseMinor = toSafeNumber(
    BigInt(securitiesTotalBaseMinor) + BigInt(portfolioCashTotal),
    'preTotalBaseMinor'
  )

  let maxDeployableCashBaseMinor: number
  let deployBudgetBaseMinor: number
  let postTotalBaseMinor: number

  if (input.fundingSource === 'portfolio_cash') {
    if (portfolioCashAvailable < 0) {
      warnings.push(tShared(locale, 'planning:negativeBalance'))
    } else if (portfolioCashAvailable < reservedBills) {
      warnings.push(tShared(locale, 'planning:belowReserve'))
    }
    maxDeployableCashBaseMinor = Math.max(0, portfolioCashAvailable - reservedBills)
    if (input.requestedCashBaseMinor !== undefined) {
      const requested = Math.max(0, input.requestedCashBaseMinor)
      if (requested > maxDeployableCashBaseMinor) {
        warnings.push(tShared(locale, 'planning:limit'))
      }
      deployBudgetBaseMinor = Math.min(requested, maxDeployableCashBaseMinor)
    } else {
      deployBudgetBaseMinor = maxDeployableCashBaseMinor
    }
    // Spec §4.3: Deploying existing portfolio cash NEVER inflates portfolio total value
    postTotalBaseMinor = preTotalBaseMinor
  } else {
    maxDeployableCashBaseMinor = Math.max(0, input.requestedCashBaseMinor ?? 0)
    deployBudgetBaseMinor = maxDeployableCashBaseMinor
    // Spec §4.3: Only external new money increases post-rebalance portfolio total value
    postTotalBaseMinor = toSafeNumber(
      BigInt(preTotalBaseMinor) + BigInt(deployBudgetBaseMinor),
      'postTotalBaseMinor'
    )
    if (portfolioCashAvailable < 0) {
      warnings.push(tShared(locale, 'planning:overdraft'))
    } else if (portfolioCashAvailable < reservedBills) {
      warnings.push(tShared(locale, 'planning:insufficient'))
    }
  }

  const targetKeys = Object.keys(input.targetWeightsBps)
  const includesCashTarget = input.mode === 'asset_class' && targetKeys.includes('cash')

  // Target valuation base for computing target amounts (floored at 0 when negative cash exceeds securities)
  const rawTargetValuationBaseMinor = includesCashTarget
    ? postTotalBaseMinor
    : toSafeNumber(
        BigInt(securitiesTotalBaseMinor) + BigInt(deployBudgetBaseMinor),
        'targetValuationBaseMinor'
      )
  const targetValuationBaseMinor = Math.max(0, rawTargetValuationBaseMinor)

  const workingOrders: WorkingOrder[] = []

  if (input.mode === 'asset_class') {
    const currentByClass = new Map<string, bigint>()
    for (const pos of eligiblePositions) {
      const cls = pos.asset.assetClass
      currentByClass.set(cls, (currentByClass.get(cls) ?? 0n) + BigInt(pos.marketValueBaseMinor ?? 0))
    }
    if (includesCashTarget) {
      currentByClass.set('cash', (currentByClass.get('cash') ?? 0n) + BigInt(portfolioCashTotal))
    }

    const allClassKeys = new Set<string>([...targetKeys, ...currentByClass.keys()])
    for (const clsKey of allClassKeys) {
      const targetWeightBps = input.targetWeightsBps[clsKey] ?? 0
      const currentVal = toSafeNumber(currentByClass.get(clsKey) ?? 0n, 'classCurrentVal')
      const targetVal = toSafeNumber(
        mulDivHalfEven(BigInt(targetValuationBaseMinor), BigInt(targetWeightBps), BPS_SCALE_BIGINT),
        'classTargetVal'
      )
      const currentWeightBps =
        targetValuationBaseMinor > 0
          ? toSafeNumber(
              mulDivHalfEven(BigInt(currentVal), BPS_SCALE_BIGINT, BigInt(targetValuationBaseMinor)),
              'currentWeightBps'
            )
          : 0
      const driftBps = currentWeightBps - targetWeightBps
      const rawDeltaBaseMinor = targetVal - currentVal
      const isCashBucket = clsKey === 'cash'
      const label = assetClassLabels[clsKey as AssetClass] ?? clsKey

      workingOrders.push({
        isCashBucket,
        holdingCtx: null,
        order: {
          targetKey: clsKey,
          label,
          assetId: null,
          assetClass: clsKey as AssetClass,
          currentValueBaseMinor: currentVal,
          targetValueBaseMinor: targetVal,
          currentWeightBps,
          targetWeightBps,
          driftBps,
          action: 'HOLD',
          rawDeltaBaseMinor,
          suggestedAmountBaseMinor: 0,
          suggestedQtyScaled: null,
          estimatedFeeBaseMinor: 0,
          unitPriceScaled: null,
          currency: input.baseCurrency,
          note: null
        }
      })
    }
  } else {
    // Holding mode
    const posByAssetId = new Map<string, ComputedPosition>()
    for (const pos of eligiblePositions) {
      posByAssetId.set(pos.assetId, pos)
    }
    const catalogById = new Map<string, AssetRecord>()
    for (const a of input.catalogAssets ?? []) {
      if (a.includeInInvestment && !isNonInvestmentAssetClass(a.assetClass)) {
        catalogById.set(a.id, a)
      }
    }

    const allAssetIds = new Set<string>([...targetKeys, ...posByAssetId.keys()])
    for (const assetId of allAssetIds) {
      const pos = posByAssetId.get(assetId)
      const asset = pos?.asset ?? catalogById.get(assetId)
      const targetWeightBps = input.targetWeightsBps[assetId] ?? 0
      const currentVal = pos?.marketValueBaseMinor ?? 0
      const targetVal = toSafeNumber(
        mulDivHalfEven(BigInt(targetValuationBaseMinor), BigInt(targetWeightBps), BPS_SCALE_BIGINT),
        'holdingTargetVal'
      )
      const currentWeightBps =
        targetValuationBaseMinor > 0
          ? toSafeNumber(
              mulDivHalfEven(BigInt(currentVal), BPS_SCALE_BIGINT, BigInt(targetValuationBaseMinor)),
              'holdingCurrentWeightBps'
            )
          : 0
      const driftBps = currentWeightBps - targetWeightBps
      const rawDeltaBaseMinor = targetVal - currentVal

      let holdingCtx: HoldingOrderContext | null = null
      if (asset) {
        const fxRate = asset.currency === input.baseCurrency ? FX_SCALE : (pos?.fxRateToBaseMicros ?? null)
        const assetMinTradeBase =
          asset.minTradeMinor > 0 && fxRate !== null && fxRate > 0
            ? convertMinorCurrency(asset.minTradeMinor, asset.currency, input.baseCurrency, fxRate)
            : 0
        holdingCtx = {
          asset,
          marketPriceScaled: pos?.marketPriceScaled ?? null,
          fxRateToBaseMicros: fxRate,
          heldQtyScaled: pos?.quantityScaled ?? 0,
          lotQtyScaled: asset.lotSizeScaled > 0 ? asset.lotSizeScaled : QTY_SCALE,
          allowFractional: asset.allowFractional,
          feeBps: asset.defaultFeeBps,
          effectiveMinTradeBaseMinor: Math.max(planMinTradeMinor, assetMinTradeBase)
        }
      }

      workingOrders.push({
        isCashBucket: false,
        holdingCtx,
        order: {
          targetKey: assetId,
          label: asset ? `${asset.symbol} · ${asset.name}` : assetId,
          assetId,
          assetClass: asset?.assetClass ?? null,
          currentValueBaseMinor: currentVal,
          targetValueBaseMinor: targetVal,
          currentWeightBps,
          targetWeightBps,
          driftBps,
          action: 'HOLD',
          rawDeltaBaseMinor,
          suggestedAmountBaseMinor: 0,
          suggestedQtyScaled: null,
          estimatedFeeBaseMinor: 0,
          unitPriceScaled: pos?.marketPriceScaled ?? null,
          currency: asset?.currency ?? input.baseCurrency,
          note: null
        }
      })
    }
  }

  // Step 1: Process SELL orders (only in full_rebalance strategy, and NEVER when valuation is incomplete)
  let netSellProceedsBaseMinor = 0
  if (valuationIncomplete) {
    for (const w of workingOrders) {
      if (!w.isCashBucket) {
        w.order.note = tShared(locale, 'planning:incomplete')
      }
    }
  } else if (input.strategy === 'full_rebalance') {
    for (const w of workingOrders) {
      if (w.isCashBucket) continue
      if (w.order.rawDeltaBaseMinor >= 0) continue
      if (Math.abs(w.order.driftBps) < driftThresholdBps) {
        w.order.note = tShared(locale, 'planning:withinThreshold')
        continue
      }
      const desiredSell = -w.order.rawDeltaBaseMinor
      const minTrade = w.holdingCtx ? w.holdingCtx.effectiveMinTradeBaseMinor : planMinTradeMinor
      if (desiredSell < minTrade) {
        w.order.note = tShared(locale, 'planning:minimum')
        continue
      }

      if (input.mode === 'holding' && w.holdingCtx) {
        if (w.holdingCtx.marketPriceScaled === null || w.holdingCtx.fxRateToBaseMicros === null) {
          w.order.note = tShared(locale, 'planning:quantityUnavailable')
          warnings.push(tShared(locale, 'planning:skipped', { label: w.order.label }))
          continue
        }
        const sized = sizeHoldingSellToTarget(desiredSell, w.holdingCtx, input.baseCurrency)
        if (sized.qtyScaled > 0 && sized.grossBaseMinor >= minTrade) {
          w.order.action = 'SELL'
          w.order.suggestedQtyScaled = sized.qtyScaled
          w.order.suggestedAmountBaseMinor = sized.grossBaseMinor
          w.order.estimatedFeeBaseMinor = sized.feeBaseMinor
          netSellProceedsBaseMinor += Math.max(0, sized.grossBaseMinor - sized.feeBaseMinor)
        } else {
          w.order.note = tShared(locale, 'planning:smallLot')
        }
      } else {
        const fee = calcFeeMinor(desiredSell, assetClassFeeBps)
        w.order.action = 'SELL'
        w.order.suggestedAmountBaseMinor = desiredSell
        w.order.estimatedFeeBaseMinor = fee
        netSellProceedsBaseMinor += Math.max(0, desiredSell - fee)
      }
    }
  }

  // Step 2: Allocate BUY budget proportionally across underweight non-cash targets.
  // Invariant: In full_rebalance, net sell proceeds MUST cover any bill reserve shortfall FIRST
  // before any remainder can be spent on BUY orders!
  const sellProceedsAfterShortfall = Math.max(0, netSellProceedsBaseMinor - initialBillShortfall)
  const uncoveredShortfallAfterSells = Math.max(0, initialBillShortfall - netSellProceedsBaseMinor)
  const effectiveDeployForBuys =
    uncoveredShortfallAfterSells > 0
      ? 0
      : deployBudgetBaseMinor
  const totalBuyCashCeiling = effectiveDeployForBuys + sellProceedsAfterShortfall

  if (initialBillShortfall > 0 && netSellProceedsBaseMinor > 0) {
    warnings.push(
      uncoveredShortfallAfterSells > 0
        ? tShared(locale, 'planning:blocked')
        : tShared(locale, 'planning:priority')
    )
  }

  const buyCandidates = workingOrders.filter((w) => {
    if (w.isCashBucket) return false
    if (w.order.rawDeltaBaseMinor <= 0) return false
    if (driftThresholdBps > 0 && Math.abs(w.order.driftBps) < driftThresholdBps) {
      w.order.note = tShared(locale, 'planning:withinThreshold')
      return false
    }
    return true
  })

  const totalPositiveDeficit = buyCandidates.reduce(
    (acc, w) => acc + BigInt(w.order.rawDeltaBaseMinor),
    0n
  )

  if (!valuationIncomplete && totalBuyCashCeiling > 0 && totalPositiveDeficit > 0n) {
    const budgetToDistribute =
      BigInt(totalBuyCashCeiling) < totalPositiveDeficit
        ? totalBuyCashCeiling
        : toSafeNumber(totalPositiveDeficit, 'totalPositiveDeficit')

    let remainingBudget = budgetToDistribute
    // Sort by largest deficit first so remainder minor units go to the most underweight target
    const orderedBuyCandidates = [...buyCandidates].sort(
      (a, b) => b.order.rawDeltaBaseMinor - a.order.rawDeltaBaseMinor
    )

    for (let i = 0; i < orderedBuyCandidates.length; i++) {
      const w = orderedBuyCandidates[i]
      if (remainingBudget <= 0) break

      const rawShare =
        i === orderedBuyCandidates.length - 1
          ? Math.min(remainingBudget, w.order.rawDeltaBaseMinor)
          : Math.min(
              remainingBudget,
              w.order.rawDeltaBaseMinor,
              toSafeNumber(
                mulDivHalfEven(
                  BigInt(budgetToDistribute),
                  BigInt(w.order.rawDeltaBaseMinor),
                  totalPositiveDeficit
                ),
                'buyShare'
              )
            )

      const minTrade = w.holdingCtx ? w.holdingCtx.effectiveMinTradeBaseMinor : planMinTradeMinor
      if (rawShare < minTrade) {
        w.order.note = tShared(locale, 'planning:minimum')
        continue
      }

      if (input.mode === 'holding') {
        if (!w.holdingCtx || w.holdingCtx.marketPriceScaled === null || w.holdingCtx.fxRateToBaseMicros === null) {
          w.order.note = tShared(locale, 'planning:quantityUnavailable')
          warnings.push(tShared(locale, 'planning:skipped', { label: w.order.label }))
          continue
        }
        const sized = sizeHoldingBuyToBudget(rawShare, w.holdingCtx, input.baseCurrency)
        if (sized.qtyScaled > 0 && sized.grossBaseMinor >= minTrade) {
          w.order.action = 'BUY'
          w.order.suggestedQtyScaled = sized.qtyScaled
          w.order.suggestedAmountBaseMinor = sized.grossBaseMinor
          w.order.estimatedFeeBaseMinor = sized.feeBaseMinor
          remainingBudget -= sized.grossBaseMinor + sized.feeBaseMinor
        } else {
          w.order.note = tShared(locale, 'planning:unaffordable')
        }
      } else {
        // Asset-class mode: keep gross + fee <= rawShare
        let gross = toSafeNumber(
          mulDivHalfEven(BigInt(rawShare), BPS_SCALE_BIGINT, BPS_SCALE_BIGINT + BigInt(assetClassFeeBps)),
          'assetClassBuyGross'
        )
        while (gross > 0 && gross + calcFeeMinor(gross, assetClassFeeBps) > rawShare) {
          gross -= 1
        }
        const fee = calcFeeMinor(gross, assetClassFeeBps)
        if (gross >= minTrade && gross > 0) {
          w.order.action = 'BUY'
          w.order.suggestedAmountBaseMinor = gross
          w.order.estimatedFeeBaseMinor = fee
          remainingBudget -= gross + fee
        } else {
          w.order.note = tShared(locale, 'planning:minimum')
        }
      }
    }
  }

  // Step 3: Post-rounding strict safety re-check (Invariant:)!
  // Guarantee:
  // 1. Sell proceeds cover `initialBillShortfall` FIRST (`sellProceedsAfterShortfall`)
  // 2. If `uncoveredShortfallAfterSells > 0`, ZERO executable BUY orders are permitted (`hardCashCeiling = 0`)
  // 3. In portfolio_cash mode: `usedCashBaseMinor + reservedBills <= portfolioCashAvailable + netSellProceedsBaseMinor`
  const hardCashCeiling =
    uncoveredShortfallAfterSells > 0
      ? 0
      : input.fundingSource === 'portfolio_cash'
        ? Math.max(
            0,
            Math.min(
              deployBudgetBaseMinor + sellProceedsAfterShortfall,
              portfolioCashAvailable + netSellProceedsBaseMinor - reservedBills
            )
          )
        : deployBudgetBaseMinor + sellProceedsAfterShortfall

  const computeBuyOutlayWithFees = (): number =>
    workingOrders
      .filter((w) => w.order.action === 'BUY')
      .reduce((acc, w) => acc + w.order.suggestedAmountBaseMinor + w.order.estimatedFeeBaseMinor, 0)

  let safetyGuard = 0
  while (computeBuyOutlayWithFees() > hardCashCeiling && safetyGuard < 10_000) {
    safetyGuard += 1
    // Trim from the BUY order with smallest absolute drift first
    const activeBuys = workingOrders
      .filter((w) => w.order.action === 'BUY' && w.order.suggestedAmountBaseMinor > 0)
      .sort((a, b) => Math.abs(a.order.driftBps) - Math.abs(b.order.driftBps))
    if (activeBuys.length === 0) break

    const victim = activeBuys[0]
    if (input.mode === 'holding' && victim.holdingCtx && victim.order.suggestedQtyScaled !== null) {
      if (!victim.holdingCtx.allowFractional) {
        const nextQty = Math.max(0, victim.order.suggestedQtyScaled - victim.holdingCtx.lotQtyScaled)
        if (nextQty === 0) {
          victim.order.action = 'HOLD'
          victim.order.suggestedQtyScaled = null
          victim.order.suggestedAmountBaseMinor = 0
          victim.order.estimatedFeeBaseMinor = 0
          victim.order.note = tShared(locale, 'planning:rounding')
        } else {
          const trade = calcHoldingTradeBase(
            nextQty,
            victim.holdingCtx.marketPriceScaled!,
            victim.holdingCtx.asset.currency,
            input.baseCurrency,
            victim.holdingCtx.fxRateToBaseMicros!,
            victim.holdingCtx.feeBps
          )
          victim.order.suggestedQtyScaled = nextQty
          victim.order.suggestedAmountBaseMinor = trade.grossBaseMinor
          victim.order.estimatedFeeBaseMinor = trade.feeBaseMinor
        }
      } else {
        const excess = computeBuyOutlayWithFees() - hardCashCeiling
        const targetBudget = Math.max(
          0,
          victim.order.suggestedAmountBaseMinor + victim.order.estimatedFeeBaseMinor - excess
        )
        const resized = sizeHoldingBuyToBudget(targetBudget, victim.holdingCtx, input.baseCurrency)
        if (resized.qtyScaled <= 0) {
          victim.order.action = 'HOLD'
          victim.order.suggestedQtyScaled = null
          victim.order.suggestedAmountBaseMinor = 0
          victim.order.estimatedFeeBaseMinor = 0
        } else {
          victim.order.suggestedQtyScaled = resized.qtyScaled
          victim.order.suggestedAmountBaseMinor = resized.grossBaseMinor
          victim.order.estimatedFeeBaseMinor = resized.feeBaseMinor
        }
      }
    } else {
      const excess = computeBuyOutlayWithFees() - hardCashCeiling
      const nextAllIn = Math.max(
        0,
        victim.order.suggestedAmountBaseMinor + victim.order.estimatedFeeBaseMinor - excess
      )
      let nextGross = toSafeNumber(
        mulDivHalfEven(BigInt(nextAllIn), BPS_SCALE_BIGINT, BPS_SCALE_BIGINT + BigInt(assetClassFeeBps)),
        'trimmedGross'
      )
      while (nextGross > 0 && nextGross + calcFeeMinor(nextGross, assetClassFeeBps) > nextAllIn) {
        nextGross -= 1
      }
      if (nextGross <= 0) {
        victim.order.action = 'HOLD'
        victim.order.suggestedAmountBaseMinor = 0
        victim.order.estimatedFeeBaseMinor = 0
      } else {
        victim.order.suggestedAmountBaseMinor = nextGross
        victim.order.estimatedFeeBaseMinor = calcFeeMinor(nextGross, assetClassFeeBps)
      }
    }
  }

  const totalBuyOutlayWithFees = computeBuyOutlayWithFees()
  const usedCashBaseMinor = Math.max(0, totalBuyOutlayWithFees - sellProceedsAfterShortfall)

  const postAvailableForBills =
    portfolioCashAvailable + netSellProceedsBaseMinor - totalBuyOutlayWithFees
  let billReserveSafe =
    !valuationIncomplete &&
    uncoveredShortfallAfterSells === 0 &&
    (input.fundingSource === 'portfolio_cash'
      ? postAvailableForBills >= reservedBills &&
        usedCashBaseMinor <= deployBudgetBaseMinor
      : portfolioCashAvailable + netSellProceedsBaseMinor >= reservedBills &&
        usedCashBaseMinor <= deployBudgetBaseMinor)

  // Hard invariant: NEVER emit executable BUY orders if valuation is incomplete or bill reserve would be violated
  if (!billReserveSafe) {
    let cancelledAny = false
    for (const w of workingOrders) {
      if (w.order.action === 'BUY') {
        w.order.action = 'HOLD'
        w.order.suggestedQtyScaled = null
        w.order.suggestedAmountBaseMinor = 0
        w.order.estimatedFeeBaseMinor = 0
        w.order.note = valuationIncomplete
          ? tShared(locale, 'planning:missingValuation')
          : tShared(locale, 'planning:shortfall')
        cancelledAny = true
      }
    }
    if (cancelledAny && !valuationIncomplete) {
      billReserveSafe =
        uncoveredShortfallAfterSells === 0 &&
        portfolioCashAvailable + netSellProceedsBaseMinor >= reservedBills
    }
  }

  const finalTotalBuyOutlayWithFees = computeBuyOutlayWithFees()
  const finalUsedCashBaseMinor = Math.max(0, finalTotalBuyOutlayWithFees - sellProceedsAfterShortfall)
  const finalLeftoverCashBaseMinor = Math.max(0, deployBudgetBaseMinor - finalUsedCashBaseMinor)
  const finalEstimatedTotalFeeBaseMinor = workingOrders.reduce(
    (acc, w) => acc + w.order.estimatedFeeBaseMinor,
    0
  )

  const orders = workingOrders
    .map((w) => w.order)
    .sort((a, b) => {
      const rank = (act: RebalanceOrderSuggestion['action']): number =>
        act === 'SELL' ? 0 : act === 'BUY' ? 1 : 2
      if (rank(a.action) !== rank(b.action)) return rank(a.action) - rank(b.action)
      return Math.abs(b.driftBps) - Math.abs(a.driftBps)
    })

  return {
    mode: input.mode,
    fundingSource: input.fundingSource,
    strategy: input.strategy,
    preTotalBaseMinor,
    postTotalBaseMinor,
    maxDeployableCashBaseMinor,
    usedCashBaseMinor: finalUsedCashBaseMinor,
    leftoverCashBaseMinor: finalLeftoverCashBaseMinor,
    estimatedTotalFeeBaseMinor: finalEstimatedTotalFeeBaseMinor,
    reservedBillsBaseMinor: reservedBills,
    billReserveSafe,
    ...(valuationIncomplete ? { valuationIncomplete: true, unvaluedAssetSymbols } : { valuationIncomplete: false, unvaluedAssetSymbols: [] }),
    orders,
    warnings
  }
}

export function formatRebalanceChecklistMarkdown(
  plan: RebalancePlanResult,
  options: { baseCurrency: CurrencyCode; privacyBlur: boolean; title?: string },
  locale: AppLocale = getAppLocale()
): string {
  const mask = '••••••'
  const money = (minor: number): string =>
    options.privacyBlur ? mask : formatMoney(locale, minor, options.baseCurrency)
  const pct = (bps: number): string => formatPercent(locale, bps / BPS_SCALE)
  const actions = {
    BUY: tShared(locale, 'planning:buy'),
    SELL: tShared(locale, 'planning:sell'),
    HOLD: tShared(locale, 'planning:hold')
  }

  const lines: string[] = [
    `# ${options.title ?? tShared(locale, 'planning:checklistTitle')}`,
    '',
    plan.mode === 'asset_class'
      ? tShared(locale, 'planning:checklistClasses')
      : tShared(locale, 'planning:checklistSecurities'),
    plan.fundingSource === 'portfolio_cash'
      ? tShared(locale, 'planning:checklistExistingCash')
      : tShared(locale, 'planning:checklistNewCash'),
    plan.strategy === 'incremental_buy_only'
      ? tShared(locale, 'planning:checklistBuyOnly')
      : tShared(locale, 'planning:checklistFull'),
    tShared(locale, 'planning:checklistValue', { before: money(plan.preTotalBaseMinor), after: money(plan.postTotalBaseMinor) }),
    tShared(locale, 'planning:checklistCash', { used: money(plan.usedCashBaseMinor), leftover: money(plan.leftoverCashBaseMinor) }),
    tShared(locale, 'planning:checklistReserve', {
      fees: money(plan.estimatedTotalFeeBaseMinor),
      reserve: money(plan.reservedBillsBaseMinor),
      status: plan.valuationIncomplete
        ? tShared(locale, 'planning:checklistIncomplete')
        : plan.billReserveSafe ? tShared(locale, 'planning:checklistSafe') : tShared(locale, 'planning:checklistShort')
    }),
    ...(plan.valuationIncomplete
      ? [
          tShared(locale, 'planning:checklistPaused', {
            symbols: (plan.unvaluedAssetSymbols ?? []).join(locale === 'en' ? ', ' : '、') ||
              tShared(locale, 'planning:checklistMissing')
          })
        ]
      : []),
    '',
    tShared(locale, 'planning:checklistHeader'),
    '| :--- | :---: | ---: | ---: | ---: | ---: | ---: | :--- |'
  ]

  for (const o of plan.orders) {
    const qtyCell =
      o.suggestedQtyScaled === null
        ? '-'
        : options.privacyBlur
          ? mask
          : formatQuantity(locale, o.suggestedQtyScaled)
    const amountCell = o.action === 'HOLD' ? '-' : money(o.suggestedAmountBaseMinor)
    lines.push(
      `| ${o.label.replace(/\|/g, '\\|')} | ${actions[o.action]} | ${pct(o.currentWeightBps)} | ${pct(o.targetWeightBps)} | ${pct(o.driftBps)} | ${amountCell} | ${qtyCell} | ${(o.note ?? '-').replace(/\|/g, '\\|')} |`
    )
  }

  return lines.join('\n')
}
