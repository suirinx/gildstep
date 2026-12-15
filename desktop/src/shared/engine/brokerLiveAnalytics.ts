// Pure, Deterministic, Zero-Network Dual-Broker Portfolio Analytics Engine (v1.9.1).
// Computes:
//   - Per-broker comparison (IBKR vs Charles Schwab Net Liquidation, Cash, Buying Power, Margin)
//   - Breakdowns by Currency, Asset Class, and Sector
//   - Top Unrealized PnL Contributors (overall, gainers, losers)
//   - Cross-broker duplicate symbol overlap merger (true combined quantity, value, weight %)
//   - Options DTE Risk Buckets (0-7d / 8-30d / 31-90d / >90d) with net delta/theta/IV
//   - Live Broker vs Local Ledger position diff (matched / qty_diff / missing_in_local / missing_in_broker)
//   - Pre-Trade vs Post-Trade portfolio concentration weight impact for What-If / Plan A previews

import type {
  BrokerBreakdownSlice,
  BrokerComparisonBarItem,
  BrokerLiveAccountSummary,
  BrokerLiveLedgerDiffItem,
  BrokerLiveLedgerDiffStatus,
  BrokerLiveOptionPosition,
  BrokerLivePortfolioAnalytics,
  BrokerLivePosition,
  BrokerLiveProviderId,
  BrokerOptionsDteBucketId,
  BrokerOptionsDteBucketSummary,
  BrokerPnlContributor,
  CrossBrokerOverlapItem,
  CurrencyCode,
  Market
} from '../types/domain'
import { BROKER_OPTIONS_DTE_BUCKET_IDS } from '../types/domain'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { QTY_SCALE, currencyMinorFactor } from './money'

export interface LocalLedgerPositionForDiff {
  symbol: string
  name: string
  market: Market
  currency: CurrencyCode
  quantityScaled: number
  marketValueBaseMinor: number | null
}

export interface ComputeBrokerLiveAnalyticsInput {
  accounts: readonly BrokerLiveAccountSummary[]
  positions: readonly BrokerLivePosition[]
  optionPositions: readonly BrokerLiveOptionPosition[]
  localPositions?: readonly LocalLedgerPositionForDiff[]
  baseCurrency: CurrencyCode
  fxRatesToBase: Readonly<Record<string, number>>
}

const PROVIDER_DISPLAY_LABEL: Record<BrokerLiveProviderId, string> = {
  ibkr: 'Interactive Brokers',
  schwab: 'Charles Schwab'
}

const DTE_BUCKET_LABELS: Record<BrokerOptionsDteBucketId, string> = {
  '0_7d': '0-7d',
  '8_30d': '8-30d',
  '31_90d': '31-90d',
  gt_90d: '>90d'
}

const DIFF_STATUS_PRIORITY: Record<BrokerLiveLedgerDiffStatus, number> = {
  qty_diff: 0,
  missing_in_local: 1,
  missing_in_broker: 2,
  matched: 3
}

const QTY_MATCH_EPSILON = 0.0001

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100) / 100
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 10_000) / 10_000
}

export function classifyOptionDteBucket(dteDays: number): BrokerOptionsDteBucketId {
  if (!Number.isFinite(dteDays) || dteDays <= 7) return '0_7d'
  if (dteDays <= 30) return '8_30d'
  if (dteDays <= 90) return '31_90d'
  return 'gt_90d'
}

export function resolveFxRateToBase(
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRatesToBase: Readonly<Record<string, number>>
): number {
  if (currency === baseCurrency) return 1
  const direct = fxRatesToBase[currency]
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
    return direct
  }
  const pair = fxRatesToBase[`${currency}/${baseCurrency}`]
  if (typeof pair === 'number' && Number.isFinite(pair) && pair > 0) {
    return pair
  }
  return 1
}

export function convertMinorToBaseMinor(
  amountMinor: number,
  fromCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRatesToBase: Readonly<Record<string, number>>
): number {
  if (!Number.isFinite(amountMinor) || amountMinor === 0) return 0
  const fromFactor = currencyMinorFactor(fromCurrency)
  const toFactor = currencyMinorFactor(baseCurrency)
  const fx = resolveFxRateToBase(fromCurrency, baseCurrency, fxRatesToBase)
  const major = amountMinor / fromFactor
  return Math.round(major * fx * toFactor)
}

function pickDisplayBrokerSymbol(current: string | undefined, candidate: string, canonicalFallback: string): string {
  const next = candidate.trim().toUpperCase()
  if (!next) return current || canonicalFallback
  if (!current) return next
  // Prefer exchange-suffixed tickers (e.g. 00700.HK, 600519.SH, 7203.T) over bare numeric codes
  if (next.includes('.') && !current.includes('.')) return next
  return current
}

export function canonicalizeLiveBrokerSymbol(symbol: string, market?: Market): string {
  const trimmed = symbol.trim().toUpperCase()
  if (!trimmed) return ''
  try {
    const normalized = normalizeInstrumentIdentity({
      symbol: trimmed,
      market: market ?? (trimmed.endsWith('.HK') ? 'HK' : 'US')
    })
    return normalized.canonicalSymbol.toUpperCase()
  } catch {
    return trimmed
  }
}

function buildSortedBreakdownSlices(
  buckets: ReadonlyMap<string, { label: string; valueBaseMinor: number; count: number }>,
  denominatorBaseMinor: number
): BrokerBreakdownSlice[] {
  const entries = Array.from(buckets.entries())
    .map(([key, item]) => ({
      key,
      label: item.label,
      valueBaseMinor: Math.round(item.valueBaseMinor),
      weightPct:
        denominatorBaseMinor > 0
          ? round2((Math.max(0, item.valueBaseMinor) / denominatorBaseMinor) * 100)
          : 0,
      count: item.count
    }))
    .filter((s) => s.valueBaseMinor !== 0 || s.count > 0)
    .sort((a, b) => {
      const diff = Math.abs(b.valueBaseMinor) - Math.abs(a.valueBaseMinor)
      if (diff !== 0) return diff
      return a.key.localeCompare(b.key)
    })
  return entries
}

export function computeBrokerLiveAnalytics(
  input: ComputeBrokerLiveAnalyticsInput
): BrokerLivePortfolioAnalytics {
  const { accounts, positions, optionPositions, baseCurrency, fxRatesToBase } = input
  const localPositions = input.localPositions ?? []

  // 1. Per-Broker Comparison & Combined KPIs
  const brokerMap = new Map<
    BrokerLiveProviderId,
    {
      accountCount: number
      positionCount: number
      netLiquidationBaseMinor: number
      cashBalanceBaseMinor: number
      buyingPowerBaseMinor: number
      maintenanceMarginBaseMinor: number
      unrealizedPnlBaseMinor: number
      realizedPnlBaseMinor: number
    }
  >()

  const ensureBrokerBucket = (provider: BrokerLiveProviderId) => {
    let bucket = brokerMap.get(provider)
    if (!bucket) {
      bucket = {
        accountCount: 0,
        positionCount: 0,
        netLiquidationBaseMinor: 0,
        cashBalanceBaseMinor: 0,
        buyingPowerBaseMinor: 0,
        maintenanceMarginBaseMinor: 0,
        unrealizedPnlBaseMinor: 0,
        realizedPnlBaseMinor: 0
      }
      brokerMap.set(provider, bucket)
    }
    return bucket
  }

  for (const acct of accounts) {
    const b = ensureBrokerBucket(acct.provider)
    b.accountCount += 1
    b.netLiquidationBaseMinor += convertMinorToBaseMinor(
      acct.netLiquidationMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
    b.cashBalanceBaseMinor += convertMinorToBaseMinor(
      acct.cashBalanceMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
    b.buyingPowerBaseMinor += convertMinorToBaseMinor(
      acct.buyingPowerMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
    b.maintenanceMarginBaseMinor += convertMinorToBaseMinor(
      acct.maintenanceMarginMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
    b.unrealizedPnlBaseMinor += convertMinorToBaseMinor(
      acct.unrealizedPnlMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
    b.realizedPnlBaseMinor += convertMinorToBaseMinor(
      acct.realizedPnlMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
  }

  for (const pos of positions) {
    const b = ensureBrokerBucket(pos.provider)
    b.positionCount += 1
  }

  let combinedNetLiquidationBaseMinor = 0
  let combinedCashBaseMinor = 0
  let combinedBuyingPowerBaseMinor = 0
  let combinedMarginUsedBaseMinor = 0
  let combinedUnrealizedPnlBaseMinor = 0
  let combinedRealizedPnlBaseMinor = 0

  for (const b of brokerMap.values()) {
    combinedNetLiquidationBaseMinor += b.netLiquidationBaseMinor
    combinedCashBaseMinor += b.cashBalanceBaseMinor
    combinedBuyingPowerBaseMinor += b.buyingPowerBaseMinor
    combinedMarginUsedBaseMinor += b.maintenanceMarginBaseMinor
    combinedUnrealizedPnlBaseMinor += b.unrealizedPnlBaseMinor
    combinedRealizedPnlBaseMinor += b.realizedPnlBaseMinor
  }

  // Fallback denominator when accounts list is empty (e.g. unit tests passing only positions)
  const totalPositionsMvBaseMinor = positions.reduce(
    (sum, p) => sum + Math.max(0, p.marketValueBaseMinor),
    0
  )
  const totalOptionsMvBaseMinor = optionPositions.reduce(
    (sum, o) => sum + Math.abs(o.marketValueBaseMinor),
    0
  )
  if (accounts.length === 0 && positions.length > 0) {
    combinedNetLiquidationBaseMinor = totalPositionsMvBaseMinor + totalOptionsMvBaseMinor
    combinedUnrealizedPnlBaseMinor =
      positions.reduce((sum, p) => sum + p.unrealizedPnlBaseMinor, 0) +
      optionPositions.reduce((sum, o) => sum + o.unrealizedPnlBaseMinor, 0)
  }

  const portfolioDenominatorBaseMinor =
    combinedNetLiquidationBaseMinor > 0
      ? combinedNetLiquidationBaseMinor
      : totalPositionsMvBaseMinor + Math.max(0, combinedCashBaseMinor)

  const combinedMarginUtilizationPct =
    combinedNetLiquidationBaseMinor > 0
      ? round2((combinedMarginUsedBaseMinor / combinedNetLiquidationBaseMinor) * 100)
      : 0

  const byBroker: BrokerComparisonBarItem[] = (['ibkr', 'schwab'] as const)
    .filter((provider) => brokerMap.has(provider))
    .map((provider) => {
      const b = brokerMap.get(provider)!
      const marginUtilizationPct =
        b.netLiquidationBaseMinor > 0
          ? round2((b.maintenanceMarginBaseMinor / b.netLiquidationBaseMinor) * 100)
          : 0
      const sharePct =
        combinedNetLiquidationBaseMinor > 0
          ? round2((Math.max(0, b.netLiquidationBaseMinor) / combinedNetLiquidationBaseMinor) * 100)
          : 0
      return {
        provider,
        label: PROVIDER_DISPLAY_LABEL[provider],
        accountCount: b.accountCount,
        positionCount: b.positionCount,
        netLiquidationBaseMinor: b.netLiquidationBaseMinor,
        cashBalanceBaseMinor: b.cashBalanceBaseMinor,
        buyingPowerBaseMinor: b.buyingPowerBaseMinor,
        unrealizedPnlBaseMinor: b.unrealizedPnlBaseMinor,
        marginUtilizationPct,
        sharePct
      }
    })

  // 2. Breakdowns: Currency, Asset Class, Sector
  const currencyBuckets = new Map<string, { label: string; valueBaseMinor: number; count: number }>()
  const assetClassBuckets = new Map<
    string,
    { label: string; valueBaseMinor: number; count: number }
  >()
  const sectorBuckets = new Map<string, { label: string; valueBaseMinor: number; count: number }>()

  const addBucket = (
    map: Map<string, { label: string; valueBaseMinor: number; count: number }>,
    key: string,
    label: string,
    valueBaseMinor: number
  ) => {
    const existing = map.get(key)
    if (existing) {
      existing.valueBaseMinor += valueBaseMinor
      existing.count += 1
    } else {
      map.set(key, { label, valueBaseMinor, count: 1 })
    }
  }

  for (const pos of positions) {
    const mv = Math.max(0, pos.marketValueBaseMinor)
    addBucket(currencyBuckets, pos.currency, pos.currency, mv)
    addBucket(assetClassBuckets, pos.assetClass, pos.assetClass, mv)
    const sectorKey = (pos.sector || 'Unclassified').trim() || 'Unclassified'
    addBucket(sectorBuckets, sectorKey, sectorKey, mv)
  }

  for (const opt of optionPositions) {
    const absMv = Math.abs(opt.marketValueBaseMinor)
    addBucket(currencyBuckets, opt.currency, opt.currency, absMv)
    addBucket(assetClassBuckets, 'options', 'options', absMv)
    addBucket(sectorBuckets, 'Options', 'Options', absMv)
  }

  for (const acct of accounts) {
    const cashBase = convertMinorToBaseMinor(
      acct.cashBalanceMinor,
      acct.currency,
      baseCurrency,
      fxRatesToBase
    )
    if (cashBase > 0) {
      addBucket(currencyBuckets, acct.currency, acct.currency, cashBase)
      addBucket(assetClassBuckets, 'cash', 'cash', cashBase)
      addBucket(sectorBuckets, 'Cash', 'Cash', cashBase)
    }
  }

  const breakdownTotal = Array.from(currencyBuckets.values()).reduce(
    (s, b) => s + Math.max(0, b.valueBaseMinor),
    0
  )
  const breakdownDenom = breakdownTotal > 0 ? breakdownTotal : portfolioDenominatorBaseMinor

  const byCurrency = buildSortedBreakdownSlices(currencyBuckets, breakdownDenom)
  const byAssetClass = buildSortedBreakdownSlices(assetClassBuckets, breakdownDenom)
  const bySector = buildSortedBreakdownSlices(sectorBuckets, breakdownDenom)

  // 3. Merged Symbol Map -> Top PnL Contributors & Cross-Broker Overlap
  const symbolGroups = new Map<
    string,
    {
      symbol: string
      name: string
      market: Market
      currency: CurrencyCode
      providers: Set<BrokerLiveProviderId>
      perBroker: CrossBrokerOverlapItem['perBroker']
      mergedQuantity: number
      mergedMarketValueBaseMinor: number
      mergedCostBasisBaseMinor: number
      mergedUnrealizedPnlBaseMinor: number
    }
  >()

  for (const pos of positions) {
    if (pos.isOption) continue
    const canonicalSym = canonicalizeLiveBrokerSymbol(pos.symbol, pos.market)
    if (!canonicalSym) continue

    let group = symbolGroups.get(canonicalSym)
    if (!group) {
      group = {
        symbol: pickDisplayBrokerSymbol(undefined, pos.symbol, canonicalSym),
        name: pos.name,
        market: pos.market,
        currency: pos.currency,
        providers: new Set<BrokerLiveProviderId>(),
        perBroker: [],
        mergedQuantity: 0,
        mergedMarketValueBaseMinor: 0,
        mergedCostBasisBaseMinor: 0,
        mergedUnrealizedPnlBaseMinor: 0
      }
      symbolGroups.set(canonicalSym, group)
    } else {
      group.symbol = pickDisplayBrokerSymbol(group.symbol, pos.symbol, canonicalSym)
    }

    group.providers.add(pos.provider)
    group.perBroker.push({
      provider: pos.provider,
      accountId: pos.accountId,
      quantity: pos.quantity,
      marketValueBaseMinor: pos.marketValueBaseMinor,
      unrealizedPnlBaseMinor: pos.unrealizedPnlBaseMinor
    })
    group.mergedQuantity = round4(group.mergedQuantity + pos.quantity)
    group.mergedMarketValueBaseMinor += pos.marketValueBaseMinor
    group.mergedCostBasisBaseMinor += pos.costBasisBaseMinor
    group.mergedUnrealizedPnlBaseMinor += pos.unrealizedPnlBaseMinor
  }

  const allContributors: BrokerPnlContributor[] = Array.from(symbolGroups.values()).map((g) => {
    const pnlPct =
      g.mergedCostBasisBaseMinor > 0
        ? round2((g.mergedUnrealizedPnlBaseMinor / g.mergedCostBasisBaseMinor) * 100)
        : 0
    const weightPct =
      portfolioDenominatorBaseMinor > 0
        ? round2((Math.max(0, g.mergedMarketValueBaseMinor) / portfolioDenominatorBaseMinor) * 100)
        : 0
    return {
      symbol: g.symbol,
      name: g.name,
      providers: Array.from(g.providers).sort(),
      marketValueBaseMinor: g.mergedMarketValueBaseMinor,
      unrealizedPnlBaseMinor: g.mergedUnrealizedPnlBaseMinor,
      unrealizedPnlPct: pnlPct,
      weightPct
    }
  })

  const topPnlContributors = [...allContributors]
    .sort((a, b) => {
      const diff = Math.abs(b.unrealizedPnlBaseMinor) - Math.abs(a.unrealizedPnlBaseMinor)
      if (diff !== 0) return diff
      return a.symbol.localeCompare(b.symbol)
    })
    .slice(0, 10)

  const topPnlGainers = allContributors
    .filter((c) => c.unrealizedPnlBaseMinor > 0)
    .sort((a, b) => b.unrealizedPnlBaseMinor - a.unrealizedPnlBaseMinor)
    .slice(0, 5)

  const topPnlLosers = allContributors
    .filter((c) => c.unrealizedPnlBaseMinor < 0)
    .sort((a, b) => a.unrealizedPnlBaseMinor - b.unrealizedPnlBaseMinor)
    .slice(0, 5)

  // Cross-broker overlap: symbols held across >= 2 distinct providers (IBKR + Schwab)
  const overlaps: CrossBrokerOverlapItem[] = Array.from(symbolGroups.values())
    .filter((g) => g.providers.size >= 2)
    .map((g) => {
      const combinedWeightPct =
        portfolioDenominatorBaseMinor > 0
          ? round2(
              (Math.max(0, g.mergedMarketValueBaseMinor) / portfolioDenominatorBaseMinor) * 100
            )
          : 0
      const concentrationRisk: CrossBrokerOverlapItem['concentrationRisk'] =
        combinedWeightPct >= 20 ? 'high' : combinedWeightPct >= 10 ? 'elevated' : 'normal'
      return {
        symbol: g.symbol,
        name: g.name,
        currency: g.currency,
        providers: Array.from(g.providers).sort(),
        perBroker: [...g.perBroker].sort((a, b) => a.provider.localeCompare(b.provider)),
        mergedQuantity: g.mergedQuantity,
        mergedMarketValueBaseMinor: g.mergedMarketValueBaseMinor,
        mergedUnrealizedPnlBaseMinor: g.mergedUnrealizedPnlBaseMinor,
        combinedWeightPct,
        concentrationRisk
      }
    })
    .sort((a, b) => {
      const diff = b.mergedMarketValueBaseMinor - a.mergedMarketValueBaseMinor
      if (diff !== 0) return diff
      return a.symbol.localeCompare(b.symbol)
    })

  // 4. Options DTE Risk Buckets (0-7d / 8-30d / 31-90d / >90d)
  const dteMap = new Map<
    BrokerOptionsDteBucketId,
    {
      contractCount: number
      positionCount: number
      netMarketValueBaseMinor: number
      grossNotionalBaseMinor: number
      netDelta: number
      netTheta: number
      ivWeightedSum: number
      ivContractWeight: number
    }
  >()

  for (const id of BROKER_OPTIONS_DTE_BUCKET_IDS) {
    dteMap.set(id, {
      contractCount: 0,
      positionCount: 0,
      netMarketValueBaseMinor: 0,
      grossNotionalBaseMinor: 0,
      netDelta: 0,
      netTheta: 0,
      ivWeightedSum: 0,
      ivContractWeight: 0
    })
  }

  for (const opt of optionPositions) {
    const bucketId = classifyOptionDteBucket(opt.dteDays)
    const bucket = dteMap.get(bucketId)!
    const contracts = Math.abs(opt.contracts)
    const sign = opt.side === 'SHORT' ? -1 : 1
    bucket.contractCount += contracts
    bucket.positionCount += 1
    bucket.netMarketValueBaseMinor += opt.marketValueBaseMinor
    // Notional = strike * 100 * contracts in base minor
    const notionalMinorNative = Math.round(
      opt.strike * 100 * contracts * currencyMinorFactor(opt.currency)
    )
    bucket.grossNotionalBaseMinor += convertMinorToBaseMinor(
      notionalMinorNative,
      opt.currency,
      baseCurrency,
      fxRatesToBase
    )
    if (typeof opt.delta === 'number' && Number.isFinite(opt.delta)) {
      bucket.netDelta = round4(bucket.netDelta + opt.delta * contracts * 100)
    }
    if (typeof opt.theta === 'number' && Number.isFinite(opt.theta)) {
      bucket.netTheta = round4(bucket.netTheta + opt.theta * contracts * 100)
    }
    if (typeof opt.impliedVolatility === 'number' && Number.isFinite(opt.impliedVolatility)) {
      const ivWeight = Math.max(1, contracts)
      const ivPct = opt.impliedVolatility <= 5 ? opt.impliedVolatility * 100 : opt.impliedVolatility
      bucket.ivWeightedSum += ivPct * ivWeight
      bucket.ivContractWeight += ivWeight
    }
    void sign
  }

  const optionsDteBuckets: BrokerOptionsDteBucketSummary[] = BROKER_OPTIONS_DTE_BUCKET_IDS.map(
    (bucketId) => {
      const b = dteMap.get(bucketId)!
      const riskLevel: BrokerOptionsDteBucketSummary['riskLevel'] =
        b.contractCount === 0
          ? 'low'
          : bucketId === '0_7d'
            ? 'high'
            : bucketId === '8_30d'
              ? 'medium'
              : 'low'
      return {
        bucket: bucketId,
        label: DTE_BUCKET_LABELS[bucketId],
        contractCount: b.contractCount,
        positionCount: b.positionCount,
        netMarketValueBaseMinor: b.netMarketValueBaseMinor,
        grossNotionalBaseMinor: b.grossNotionalBaseMinor,
        netDelta: round2(b.netDelta),
        netTheta: round2(b.netTheta),
        avgIvPct:
          b.ivContractWeight > 0 ? round2(b.ivWeightedSum / b.ivContractWeight) : null,
        riskLevel
      }
    }
  )

  // 5. Live Broker vs Local Ledger Position Diff
  const localBySymbol = new Map<
    string,
    {
      symbol: string
      name: string
      market: Market
      currency: CurrencyCode
      quantity: number
      marketValueBaseMinor: number
    }
  >()

  for (const lp of localPositions) {
    const qty = lp.quantityScaled / QTY_SCALE
    if (Math.abs(qty) <= QTY_MATCH_EPSILON) continue
    const canonicalSym = canonicalizeLiveBrokerSymbol(lp.symbol, lp.market)
    if (!canonicalSym) continue
    const existing = localBySymbol.get(canonicalSym)
    if (existing) {
      existing.symbol = pickDisplayBrokerSymbol(existing.symbol, lp.symbol, canonicalSym)
      existing.quantity = round4(existing.quantity + qty)
      existing.marketValueBaseMinor += lp.marketValueBaseMinor ?? 0
    } else {
      localBySymbol.set(canonicalSym, {
        symbol: pickDisplayBrokerSymbol(undefined, lp.symbol, canonicalSym),
        name: lp.name,
        market: lp.market,
        currency: lp.currency,
        quantity: round4(qty),
        marketValueBaseMinor: lp.marketValueBaseMinor ?? 0
      })
    }
  }

  const allDiffSymbols = new Set<string>([...symbolGroups.keys(), ...localBySymbol.keys()])
  const ledgerDiff: BrokerLiveLedgerDiffItem[] = []
  let matchedCount = 0
  let qtyDiffCount = 0
  let missingInLocalCount = 0
  let missingInBrokerCount = 0

  for (const sym of allDiffSymbols) {
    const live = symbolGroups.get(sym)
    const local = localBySymbol.get(sym)
    const brokerQuantity = live ? live.mergedQuantity : 0
    const localQuantity = local ? local.quantity : 0
    const deltaQuantity = round4(brokerQuantity - localQuantity)

    let status: BrokerLiveLedgerDiffStatus
    if (live && !local) {
      status = 'missing_in_local'
      missingInLocalCount += 1
    } else if (!live && local) {
      status = 'missing_in_broker'
      missingInBrokerCount += 1
    } else if (Math.abs(deltaQuantity) <= QTY_MATCH_EPSILON) {
      status = 'matched'
      matchedCount += 1
    } else {
      status = 'qty_diff'
      qtyDiffCount += 1
    }

    ledgerDiff.push({
      symbol: live?.symbol ?? local?.symbol ?? sym,
      name: live?.name ?? local?.name ?? sym,
      market: live?.market ?? local?.market ?? 'US',
      currency: live?.currency ?? local?.currency ?? baseCurrency,
      providers: live ? Array.from(live.providers).sort() : [],
      brokerQuantity,
      localQuantity,
      deltaQuantity,
      brokerMarketValueBaseMinor: live?.mergedMarketValueBaseMinor ?? 0,
      localMarketValueBaseMinor: local?.marketValueBaseMinor ?? 0,
      status
    })
  }

  ledgerDiff.sort((a, b) => {
    const statusCmp = DIFF_STATUS_PRIORITY[a.status] - DIFF_STATUS_PRIORITY[b.status]
    if (statusCmp !== 0) return statusCmp
    const mvA = Math.max(Math.abs(a.brokerMarketValueBaseMinor), Math.abs(a.localMarketValueBaseMinor))
    const mvB = Math.max(Math.abs(b.brokerMarketValueBaseMinor), Math.abs(b.localMarketValueBaseMinor))
    if (mvB !== mvA) return mvB - mvA
    return a.symbol.localeCompare(b.symbol)
  })

  return {
    baseCurrency,
    combinedNetLiquidationBaseMinor,
    combinedCashBaseMinor,
    combinedBuyingPowerBaseMinor,
    combinedMarginUsedBaseMinor,
    combinedMarginUtilizationPct,
    combinedUnrealizedPnlBaseMinor,
    combinedRealizedPnlBaseMinor,
    totalPositionCount: positions.length,
    totalOptionPositionCount: optionPositions.length,
    crossBrokerOverlapCount: overlaps.length,
    byBroker,
    byCurrency,
    byAssetClass,
    bySector,
    topPnlContributors,
    topPnlGainers,
    topPnlLosers,
    overlaps,
    optionsDteBuckets,
    ledgerDiff,
    ledgerDiffSummary: {
      matchedCount,
      qtyDiffCount,
      missingInLocalCount,
      missingInBrokerCount
    }
  }
}

export interface ComputePostTradeWeightImpactInput {
  symbol: string
  action: 'BUY' | 'SELL' | 'REPLACE' | 'CANCEL'
  side: 'BUY' | 'SELL'
  estimatedOrderValueBaseMinor: number
  positions: readonly BrokerLivePosition[]
  combinedNetLiquidationBaseMinor: number
}

export function computePostTradeWeightImpact(input: ComputePostTradeWeightImpactInput): {
  currentPositionWeightPct: number
  postTradePositionWeightPct: number
  weightDeltaPct: number
} {
  const canonicalSym = canonicalizeLiveBrokerSymbol(input.symbol)
  const currentSymbolMv = input.positions
    .filter((p) => !p.isOption && canonicalizeLiveBrokerSymbol(p.symbol, p.market) === canonicalSym)
    .reduce((sum, p) => sum + Math.max(0, p.marketValueBaseMinor), 0)

  const totalPositionsMv = input.positions.reduce(
    (sum, p) => sum + Math.max(0, p.marketValueBaseMinor),
    0
  )
  const portfolioDenom =
    input.combinedNetLiquidationBaseMinor > 0
      ? input.combinedNetLiquidationBaseMinor
      : Math.max(totalPositionsMv, currentSymbolMv + Math.max(0, input.estimatedOrderValueBaseMinor))

  if (portfolioDenom <= 0) {
    return {
      currentPositionWeightPct: 0,
      postTradePositionWeightPct: 0,
      weightDeltaPct: 0
    }
  }

  const currentPositionWeightPct = round2((currentSymbolMv / portfolioDenom) * 100)
  if (input.action === 'CANCEL') {
    return {
      currentPositionWeightPct,
      postTradePositionWeightPct: currentPositionWeightPct,
      weightDeltaPct: 0
    }
  }

  const signedDelta =
    input.side === 'SELL'
      ? -Math.abs(input.estimatedOrderValueBaseMinor)
      : Math.abs(input.estimatedOrderValueBaseMinor)
  const postSymbolMv = Math.max(0, currentSymbolMv + signedDelta)
  const postTradePositionWeightPct = round2(Math.min(100, (postSymbolMv / portfolioDenom) * 100))
  const weightDeltaPct = round2(postTradePositionWeightPct - currentPositionWeightPct)

  return {
    currentPositionWeightPct,
    postTradePositionWeightPct,
    weightDeltaPct
  }
}
