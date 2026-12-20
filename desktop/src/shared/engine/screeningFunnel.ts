// Pure deterministic 5-Tier Controlled Screening Funnel Engine for Gildstep v1.3.0.
// Combines tiered universe screening (L1 Holdings -> L2 Watchlist -> L3 Core ETFs -> L4 CN/US Sectors),
// US sector presets, strict confirmed-bar strategy evaluation, transparent bar coverage disclosure,
// and Gildstep personal constraints (direct holdings weight, ETF/fund look-through overlap, and
// bill-reserve investable cash safety).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import {
  SCREENING_FUNNEL_TIERS,
  US_SECTOR_PRESETS,
  type CurrencyCode,
  type DeclarativeStrategyId,
  type FundamentalsSnapshotRecord,
  type LookthroughResult,
  type Market,
  type OhlcvBarRecord,
  type ScreeningEvidenceItem,
  type ScreeningFunnelCandidate,
  type ScreeningFunnelRequest,
  type ScreeningFunnelResult,
  type ScreeningFunnelTier,
  type TechnicalBuyZoneSignal,
  type UsSectorPresetId
} from '../types/domain'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { normalizeUnderlyingKey } from './lookthrough'
import { detectSplitLikeDailyJumps } from './marketCalendar'
import { PRICE_SCALE } from './money'
import { BUILTIN_QUANT_ETF_UNIVERSE, getLocalizedBuiltinQuantEtfName } from './quantLabShared'
import { buildWhyNowEvidence } from './quantLabScreener'
import { computeLookbackReturnBps, normalizeCleanBars } from './quantLabShared'
import { evaluateDeclarativeStrategiesPure } from './strategyRegistry'
import { computeTechnicalIndicators } from './technicalIndicators'

import {
  BUILTIN_L4_SECTOR_UNIVERSE,
  findBuiltinL4SectorDefinition,
  getLocalizedL4SectorName,
  type BuiltinL4SectorDefinition,
  type L4ConcreteUsSector
} from './screeningFunnelUniverse'

export {
  BUILTIN_L4_SECTOR_UNIVERSE,
  findBuiltinL4SectorDefinition,
  getLocalizedL4SectorName,
  type BuiltinL4SectorDefinition,
  type L4ConcreteUsSector
}

// ---------------------------------------------------------------------------
// Prewarm Target Builder (One-Click Incremental OHLCV Prewarm)
// ---------------------------------------------------------------------------

export interface ScreeningUniversePrewarmTarget {
  market: Market
  symbol: string
  name: string
  currency?: CurrencyCode
  tier?: ScreeningFunnelTier
  usSector?: L4ConcreteUsSector
}

export interface GetScreeningUniversePrewarmTargetsInput {
  tiers?: readonly ScreeningFunnelTier[]
  markets?: readonly Market[]
  usSector?: UsSectorPresetId
  includeBuiltinEtfs?: boolean
  includeL4Universe?: boolean
  extraTargets?: readonly {
    market: Market
    symbol: string
    name: string
    currency?: CurrencyCode
    tier?: ScreeningFunnelTier
  }[]
  locale?: AppLocale
  limit?: number
}

/**
 * Returns deduplicated `{ market, symbol, name }[]` targets across requested screening tiers
 * (extra user holdings/watchlist -> L3 Core ETFs -> L4 84-symbol multi-market leaders) for
 * one-click incremental OHLCV prewarm.
 */
export function getScreeningUniversePrewarmTargets(
  input: GetScreeningUniversePrewarmTargetsInput = {}
): ScreeningUniversePrewarmTarget[] {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const tierSet =
    input.tiers && input.tiers.length > 0 ? new Set<ScreeningFunnelTier>(input.tiers) : null
  const marketSet =
    input.markets && input.markets.length > 0 ? new Set<Market>(input.markets) : null
  const usSector: UsSectorPresetId =
    input.usSector && VALID_US_SECTOR_SET.has(input.usSector) ? input.usSector : 'all'

  const includeBuiltinEtfs =
    input.includeBuiltinEtfs ?? (tierSet ? tierSet.has('L3_core_etfs') : true)
  const includeL4Universe =
    input.includeL4Universe ?? (tierSet ? tierSet.has('L4_cn_us_sectors') : true)

  const seen = new Set<string>()
  const targets: ScreeningUniversePrewarmTarget[] = []

  const tryPush = (candidate: ScreeningUniversePrewarmTarget): void => {
    const cleanSymbol = candidate.symbol.trim()
    if (!cleanSymbol) return
    if (marketSet && !marketSet.has(candidate.market)) return
    const identity = normalizeInstrumentIdentity({
      symbol: cleanSymbol,
      market: candidate.market
    })
    const dedupeKey =
      identity.canonicalSymbol.length > 0
        ? `${candidate.market}:${identity.canonicalSymbol}`
        : `${candidate.market}:${cleanSymbol.toUpperCase()}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    targets.push({
      ...candidate,
      symbol: cleanSymbol,
      name: candidate.name.trim() || cleanSymbol
    })
  }

  if (input.extraTargets) {
    for (const extra of input.extraTargets) {
      if (!extra) continue
      if (tierSet && extra.tier && !tierSet.has(extra.tier)) continue
      tryPush({
        market: extra.market,
        symbol: extra.symbol,
        name: extra.name,
        currency: extra.currency,
        tier: extra.tier
      })
    }
  }

  if (includeBuiltinEtfs) {
    for (const etf of BUILTIN_QUANT_ETF_UNIVERSE) {
      tryPush({
        market: etf.market,
        symbol: etf.symbol,
        name: getLocalizedBuiltinQuantEtfName(etf, locale),
        currency: etf.currency,
        tier: 'L3_core_etfs'
      })
    }
  }

  if (includeL4Universe) {
    for (const def of BUILTIN_L4_SECTOR_UNIVERSE) {
      if (usSector !== 'all' && def.usSector !== usSector) continue
      tryPush({
        market: def.market,
        symbol: def.symbol,
        name: getLocalizedL4SectorName(def, locale),
        currency: def.currency,
        tier: 'L4_cn_us_sectors',
        usSector: def.usSector
      })
    }
  }

  if (typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0) {
    return targets.slice(0, Math.trunc(input.limit))
  }
  return targets
}

// ---------------------------------------------------------------------------
// Input Interfaces
// ---------------------------------------------------------------------------

export interface ScreeningFunnelEntryInput {
  symbol: string
  market: Market
  name: string
  tier: ScreeningFunnelTier
  sectorTag?: string | null
  usSector?: L4ConcreteUsSector | null
  bars: readonly OhlcvBarRecord[]
  fundamentals?: FundamentalsSnapshotRecord | null
  currentWeightBps?: number | null
  targetWeightBps?: number | null
}

export interface ScreeningFunnelPersonalHoldingsOverlay {
  directWeightBpsByKey?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  lookThroughWeightBpsByKey?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  heldKeys?: ReadonlySet<string> | readonly string[]
}

export interface RunControlledScreeningFunnelInput {
  request?: ScreeningFunnelRequest
  entries: readonly ScreeningFunnelEntryInput[]
  personalOverlay?: ScreeningFunnelPersonalHoldingsOverlay
  directWeightBpsBySymbol?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  lookThroughOverlapBpsBySymbol?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  lookthrough?: LookthroughResult | null
  personalRealInvestableBaseMinor?: number | null
  reserveWindowDays?: number
  locale?: AppLocale
  nowIso?: string
}

// ---------------------------------------------------------------------------
// Pure Helpers
// ---------------------------------------------------------------------------

const MIN_CONFIRMED_BARS = 20
const VALID_TIER_SET = new Set<string>(SCREENING_FUNNEL_TIERS)
const VALID_US_SECTOR_SET = new Set<string>(US_SECTOR_PRESETS)

const TIER_PRIORITY: Readonly<Record<ScreeningFunnelTier, number>> = {
  L1_holdings: 0,
  L2_watchlist: 1,
  L3_core_etfs: 2,
  L4_cn_us_sectors: 3
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function addWeightEntriesToMap(
  target: Map<string, number>,
  source: ReadonlyMap<string, number> | Readonly<Record<string, number>> | undefined
): void {
  if (!source) return
  const pairs: Iterable<[string, number]> =
    source instanceof Map ? source.entries() : Object.entries(source)

  for (const [rawKey, rawVal] of pairs) {
    if (!Number.isFinite(rawVal) || rawVal < 0) continue
    const val = Math.round(rawVal)
    const trimmed = rawKey.trim().toUpperCase()
    if (!trimmed) continue
    target.set(trimmed, val)
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
      const mkt = trimmed.slice(0, colonIdx) as Market
      const sym = trimmed.slice(colonIdx + 1)
      const norm = normalizeUnderlyingKey(sym, mkt)
      if (norm) {
        target.set(`${mkt}:${norm}`, val)
        if (!target.has(norm)) {
          target.set(norm, val)
        }
      }
    } else {
      const norm = normalizeUnderlyingKey(trimmed)
      if (norm) {
        target.set(norm, val)
      }
    }
  }
}

function lookupWeightBps(
  map: ReadonlyMap<string, number>,
  symbol: string,
  market: Market
): number {
  const upper = symbol.trim().toUpperCase()
  const norm = normalizeUnderlyingKey(symbol, market)
  const marketNorm = `${market}:${norm}`
  const marketUpper = `${market}:${upper}`
  if (map.has(marketNorm)) return map.get(marketNorm)!
  if (map.has(marketUpper)) return map.get(marketUpper)!
  if (norm && map.has(norm)) return map.get(norm)!
  if (map.has(upper)) return map.get(upper)!
  return 0
}

function inferUsSectorFromMeta(
  symbol: string,
  market: Market,
  sectorTag?: string | null,
  name?: string | null
): L4ConcreteUsSector | null {
  const builtin = findBuiltinL4SectorDefinition(symbol, market)
  if (builtin) return builtin.usSector
  const text = `${sectorTag ?? ''} ${name ?? ''}`.toLowerCase()
  if (/semi|chip|tech|software|cloud|ai|半导体|芯片|科技|软件|人工智能|算力/.test(text)) {
    return 'tech_semi'
  }
  if (/health|pharma|biotech|medical|医药|医疗|生物|健康/.test(text)) {
    return 'healthcare'
  }
  if (/bank|financ|insur|payment|broker|银行|金融|保险|证券/.test(text)) {
    return 'financials'
  }
  if (/consumer|retail|baijiu|food|beverage|appliance|消费|白酒|零售|食品|家电/.test(text)) {
    return 'consumer'
  }
  if (/energy|oil|industrial|machin|mining|metal|能源|石油|工业|制造|矿业|机械/.test(text)) {
    return 'energy_industrial'
  }
  if (/dividend|utilit|staple|defensive|yield|power|红利|股息|公用|电力|必选|防守/.test(text)) {
    return 'dividend_defensive'
  }
  return null
}

function resolveDefaultSectorTag(
  entry: ScreeningFunnelEntryInput,
  builtin: BuiltinL4SectorDefinition | null,
  locale: AppLocale
): string {
  if (entry.sectorTag && entry.sectorTag.trim().length > 0) {
    return entry.sectorTag.trim()
  }
  if (builtin) {
    return builtin.sectorTag
  }
  const isEn = locale === 'en'
  if (entry.tier === 'L3_core_etfs' || entry.market === 'CN_ETF') {
    return isEn ? 'Core ETF' : '核心 ETF'
  }
  if (entry.market === 'US') return isEn ? 'US Equity' : '美股标的'
  if (entry.market === 'HK') return isEn ? 'HK Equity' : '港股标的'
  if (entry.market === 'CN_A') return isEn ? 'CN A-Share' : 'A 股标的'
  if (entry.market === 'JP') return isEn ? 'JP Equity' : '日股标的'
  if (entry.market === 'KR') return isEn ? 'KR Equity' : '韩股标的'
  return isEn ? 'Multi-Asset' : '综合资产'
}

/**
 * Evaluates personal bill-reserve safety for a candidate's planned allocation against
 * real investable cash after deducting upcoming mandatory credit-card & recurring obligations.
 */
export function evaluateReserveSafetyStatus(
  plannedAmountBaseMinor: number | null | undefined,
  personalRealInvestableBaseMinor: number | null | undefined
): ScreeningFunnelCandidate['reserveSafetyStatus'] {
  if (
    personalRealInvestableBaseMinor === null ||
    personalRealInvestableBaseMinor === undefined ||
    !Number.isFinite(personalRealInvestableBaseMinor)
  ) {
    return 'unknown'
  }
  if (personalRealInvestableBaseMinor <= 0) {
    return 'shortfall'
  }
  const planned =
    plannedAmountBaseMinor !== null &&
    plannedAmountBaseMinor !== undefined &&
    Number.isFinite(plannedAmountBaseMinor) &&
    plannedAmountBaseMinor > 0
      ? plannedAmountBaseMinor
      : 0

  if (planned > personalRealInvestableBaseMinor) {
    return 'shortfall'
  }
  // Caution when planned allocation exceeds 60% of real investable cash
  if (planned > 0 && planned * 100 > personalRealInvestableBaseMinor * 60) {
    return 'caution'
  }
  return 'safe'
}

function filterConfirmedUniqueBars(bars: readonly OhlcvBarRecord[]): {
  confirmedBars: OhlcvBarRecord[]
  provisionalSkipped: number
} {
  const byDate = new Map<string, OhlcvBarRecord>()
  let provisionalSkipped = 0
  for (const bar of bars) {
    if (!bar) continue
    if (bar.barStatus === 'provisional') {
      provisionalSkipped += 1
      continue
    }
    if (typeof bar.barDate !== 'string' || bar.barDate.trim().length === 0) continue
    if (!Number.isFinite(bar.closeScaled) || bar.closeScaled <= 0) continue
    byDate.set(bar.barDate.trim(), bar)
  }
  const confirmedBars = Array.from(byDate.values()).sort((a, b) =>
    a.barDate.localeCompare(b.barDate)
  )
  return { confirmedBars, provisionalSkipped }
}

function formatBuyZoneLabel(signal: TechnicalBuyZoneSignal, locale: AppLocale): string {
  const isEn = locale === 'en'
  switch (signal) {
    case 'oversold_pullback':
      return isEn ? 'Oversold Pullback' : '超卖回踩区'
    case 'trend_pullback':
      return isEn ? 'Trend Pullback' : '趋势低吸区'
    case 'breakout_watch':
      return isEn ? 'Breakout Watch' : '突破观察区'
    case 'overextended_chase_risk':
      return isEn ? 'Overextended Chase Risk' : '追高风险区'
    case 'downtrend_caution':
      return isEn ? 'Downtrend Caution' : '下行谨慎区'
    case 'neutral':
    default:
      return isEn ? 'Neutral' : '中性观察区'
  }
}

// ---------------------------------------------------------------------------
// Main Pure Engine: Controlled 5-Tier Screening Funnel
// ---------------------------------------------------------------------------

export function runControlledScreeningFunnelPure(
  input: RunControlledScreeningFunnelInput
): ScreeningFunnelResult {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const executedAt = input.nowIso ?? new Date().toISOString()
  const request = input.request ?? {}

  const requestedTiers =
    request.tiers && request.tiers.length > 0
      ? request.tiers.filter((t): t is ScreeningFunnelTier => VALID_TIER_SET.has(t))
      : [...SCREENING_FUNNEL_TIERS]
  const tiersIncluded: ScreeningFunnelTier[] = Array.from(new Set(requestedTiers)).sort(
    (a, b) => TIER_PRIORITY[a] - TIER_PRIORITY[b]
  )
  const tierSet = new Set<ScreeningFunnelTier>(tiersIncluded)

  const usSector: UsSectorPresetId =
    request.usSector && VALID_US_SECTOR_SET.has(request.usSector) ? request.usSector : 'all'
  const strategyFilter: DeclarativeStrategyId | 'all' = request.strategyFilter ?? 'all'
  const maxResults = clampInt(request.maxResults ?? 25, 1, 100)
  const plannedAmountBaseMinor = request.plannedAmountBaseMinor
  const reserveWindowDays = clampInt(input.reserveWindowDays ?? 30, 1, 365)
  const personalRealInvestableBaseMinor =
    input.personalRealInvestableBaseMinor !== undefined &&
    input.personalRealInvestableBaseMinor !== null &&
    Number.isFinite(input.personalRealInvestableBaseMinor)
      ? Math.round(input.personalRealInvestableBaseMinor)
      : null

  // Build unified personal direct & look-through overlap maps
  const directWeightMap = new Map<string, number>()
  const lookThroughWeightMap = new Map<string, number>()
  const heldKeySet = new Set<string>()

  if (input.lookthrough) {
    for (const item of input.lookthrough.items) {
      const key = item.underlyingKey.trim().toUpperCase()
      if (!key) continue
      if (item.directWeightBps > 0) {
        directWeightMap.set(key, Math.round(item.directWeightBps))
        heldKeySet.add(key)
      }
      if (item.indirectWeightBps > 0) {
        lookThroughWeightMap.set(key, Math.round(item.indirectWeightBps))
      }
    }
  }

  addWeightEntriesToMap(directWeightMap, input.personalOverlay?.directWeightBpsByKey)
  addWeightEntriesToMap(directWeightMap, input.directWeightBpsBySymbol)
  addWeightEntriesToMap(lookThroughWeightMap, input.personalOverlay?.lookThroughWeightBpsByKey)
  addWeightEntriesToMap(lookThroughWeightMap, input.lookThroughOverlapBpsBySymbol)

  if (input.personalOverlay?.heldKeys) {
    for (const k of input.personalOverlay.heldKeys) {
      const upper = k.trim().toUpperCase()
      if (!upper) continue
      heldKeySet.add(upper)
      const norm = normalizeUnderlyingKey(upper)
      if (norm) heldKeySet.add(norm)
    }
  }

  // Deduplicate entries by (market:normalizedSymbol), keeping highest-priority tier (L1 > L2 > L3 > L4)
  // while inheriting sector metadata from L4 if an earlier tier omitted it.
  const dedupedByKey = new Map<string, ScreeningFunnelEntryInput>()
  for (const entry of input.entries) {
    if (!entry || !tierSet.has(entry.tier)) continue
    const identity = normalizeInstrumentIdentity({ symbol: entry.symbol, market: entry.market })
    const normSym = identity.canonicalSymbol || normalizeUnderlyingKey(entry.symbol, entry.market)
    if (!normSym) continue
    const dedupeKey = `${entry.market}:${normSym}`
    const existing = dedupedByKey.get(dedupeKey)
    if (!existing) {
      dedupedByKey.set(dedupeKey, { ...entry })
    } else if (TIER_PRIORITY[entry.tier] < TIER_PRIORITY[existing.tier]) {
      dedupedByKey.set(dedupeKey, {
        ...entry,
        sectorTag: entry.sectorTag ?? existing.sectorTag,
        usSector: entry.usSector ?? existing.usSector,
        fundamentals: entry.fundamentals ?? existing.fundamentals,
        bars: entry.bars.length >= existing.bars.length ? entry.bars : existing.bars
      })
    } else {
      dedupedByKey.set(dedupeKey, {
        ...existing,
        sectorTag: existing.sectorTag ?? entry.sectorTag,
        usSector: existing.usSector ?? entry.usSector,
        fundamentals: existing.fundamentals ?? entry.fundamentals,
        bars: existing.bars.length >= entry.bars.length ? existing.bars : entry.bars
      })
    }
  }

  // Apply US / L4 sector preset filter
  const filteredEntries: ScreeningFunnelEntryInput[] = []
  for (const entry of dedupedByKey.values()) {
    if (usSector !== 'all' && (entry.tier === 'L4_cn_us_sectors' || entry.market === 'US')) {
      const resolvedSector =
        entry.usSector ??
        inferUsSectorFromMeta(entry.symbol, entry.market, entry.sectorTag, entry.name)
      if (resolvedSector !== usSector) {
        continue
      }
    }
    filteredEntries.push(entry)
  }

  const totalUniverseCount = filteredEntries.length
  let coveredWithBarsCount = 0
  let skippedInsufficientCount = 0
  let l4TotalCount = 0
  let l4InsufficientCount = 0
  const reserveSafetyStatus = evaluateReserveSafetyStatus(
    plannedAmountBaseMinor,
    personalRealInvestableBaseMinor
  )

  const candidates: ScreeningFunnelCandidate[] = []

  for (const entry of filteredEntries) {
    if (entry.tier === 'L4_cn_us_sectors') {
      l4TotalCount += 1
    }

    const { confirmedBars, provisionalSkipped } = filterConfirmedUniqueBars(entry.bars)
    if (confirmedBars.length < MIN_CONFIRMED_BARS) {
      skippedInsufficientCount += 1
      if (entry.tier === 'L4_cn_us_sectors') {
        l4InsufficientCount += 1
      }
      continue
    }

    coveredWithBarsCount += 1

    const normSym = normalizeUnderlyingKey(entry.symbol, entry.market)
    const upperSym = entry.symbol.trim().toUpperCase()
    const overlayDirectBps = lookupWeightBps(directWeightMap, entry.symbol, entry.market)
    const entryDirectBps =
      typeof entry.currentWeightBps === 'number' &&
      Number.isFinite(entry.currentWeightBps) &&
      entry.currentWeightBps > 0
        ? Math.round(entry.currentWeightBps)
        : 0
    const userWeightBps = Math.max(overlayDirectBps, entryDirectBps)
    const userAlreadyHeld =
      entry.tier === 'L1_holdings' ||
      userWeightBps > 0 ||
      heldKeySet.has(`${entry.market}:${normSym}`) ||
      heldKeySet.has(`${entry.market}:${upperSym}`) ||
      heldKeySet.has(normSym) ||
      heldKeySet.has(upperSym)

    const lookThroughOverlapBps = lookupWeightBps(lookThroughWeightMap, entry.symbol, entry.market)

    const strategyResult = evaluateDeclarativeStrategiesPure({
      symbol: entry.symbol,
      market: entry.market,
      bars: confirmedBars,
      fundamentals: entry.fundamentals ?? null,
      currentWeightBps: userWeightBps > 0 ? userWeightBps : entry.currentWeightBps,
      targetWeightBps: entry.targetWeightBps,
      locale,
      nowIso: executedAt
    })

    const { snapshot } = computeTechnicalIndicators({
      symbol: entry.symbol,
      market: entry.market,
      bars: confirmedBars
    })

    const triggeredEvals = strategyResult.strategies
      .filter((s) => s.triggered)
      .sort((a, b) => b.score - a.score || a.strategyId.localeCompare(b.strategyId))
    const matchedStrategies: DeclarativeStrategyId[] = triggeredEvals.map((s) => s.strategyId)

    let strategyScore = 0
    if (strategyFilter !== 'all') {
      const targetEval = strategyResult.strategies.find((s) => s.strategyId === strategyFilter)
      if (!targetEval || !targetEval.triggered) {
        continue
      }
      strategyScore = clamp(Math.round(targetEval.score), 0, 100)
    } else if (triggeredEvals.length > 0) {
      const topScore = triggeredEvals[0].score
      const confluenceBonus = Math.min(10, (triggeredEvals.length - 1) * 4)
      strategyScore = clamp(Math.round(topScore + confluenceBonus), 0, 100)
    } else {
      const nonZeroScores = strategyResult.strategies
        .map((s) => s.score)
        .filter((s) => s > 0)
        .sort((a, b) => b - a)
      const avgTop =
        nonZeroScores.length > 0
          ? nonZeroScores.slice(0, 2).reduce((acc, v) => acc + v, 0) /
            Math.min(2, nonZeroScores.length)
          : 25
      let zoneAdj = 0
      if (
        snapshot.buyZoneSignal === 'trend_pullback' ||
        snapshot.buyZoneSignal === 'oversold_pullback'
      ) {
        zoneAdj = 5
      } else if (snapshot.buyZoneSignal === 'overextended_chase_risk') {
        zoneAdj = -8
      } else if (snapshot.buyZoneSignal === 'downtrend_caution') {
        zoneAdj = -5
      }
      strategyScore = clamp(Math.round(avgTop + zoneAdj), 0, 100)
    }

    const builtin = findBuiltinL4SectorDefinition(entry.symbol, entry.market)
    const sectorTag = resolveDefaultSectorTag(entry, builtin, locale)

    // Transparent bilingual reasons & cautions (zero Emoji, zero Han in EN) with provenance
    const whySelectedEvidence: ScreeningEvidenceItem[] = []
    const cautions: string[] = []

    const selectedReasonsSource =
      strategyFilter !== 'all'
        ? triggeredEvals.filter((s) => s.strategyId === strategyFilter)
        : triggeredEvals.slice(0, 2)

    for (const ev of selectedReasonsSource) {
      const firstEvidence = ev.evidence[0]
      whySelectedEvidence.push({
        code: `strategy_${ev.strategyId}`,
        text: firstEvidence
          ? `${ev.name} (${ev.score}): ${firstEvidence}`
          : `${ev.name} (${ev.score})`,
        source:
          ev.category === 'fundamental' ? 'fundamentals_strategy' : 'declarative_strategy_engine',
        evidenceKind: 'observed'
      })
    }

    if (
      snapshot.buyZoneSignal === 'trend_pullback' ||
      snapshot.buyZoneSignal === 'oversold_pullback' ||
      snapshot.buyZoneSignal === 'breakout_watch'
    ) {
      whySelectedEvidence.push({
        code: `technical_buy_zone_${snapshot.buyZoneSignal}`,
        text: isEn
          ? `Technical zone: ${formatBuyZoneLabel(snapshot.buyZoneSignal, locale)}`
          : `技术区间：${formatBuyZoneLabel(snapshot.buyZoneSignal, locale)}`,
        source: 'technical_buy_zone_model',
        evidenceKind: 'inferred'
      })
    }

    if (whySelectedEvidence.length === 0) {
      whySelectedEvidence.push({
        code: 'funnel_composite_evaluation',
        text: isEn
          ? `Evaluated on ${confirmedBars.length} confirmed daily bars (composite score ${strategyScore})`
          : `基于 ${confirmedBars.length} 根已确认日线评估（策略综合分 ${strategyScore}）`,
        source: 'funnel_strategy_composite',
        evidenceKind: 'inferred'
      })
    }

    const cappedWhySelectedEvidence = whySelectedEvidence.slice(0, 4)
    const reasons = cappedWhySelectedEvidence.map((ev) => ev.text)
    const cleanBars = normalizeCleanBars(confirmedBars)
    const return20dBps = computeLookbackReturnBps(
      cleanBars.map((b) => b.close),
      20
    )
    const whyNowEvidence = buildWhyNowEvidence({
      cleanBars,
      snapshot,
      return20dBps,
      locale
    })

    if (snapshot.overextendedAboveMa5 || snapshot.buyZoneSignal === 'overextended_chase_risk') {
      const biasText =
        snapshot.biasMa5Pct !== null ? `+${snapshot.biasMa5Pct.toFixed(1)}%` : '>5%'
      cautions.push(
        isEn
          ? `Overextended ${biasText} above MA5; avoid chasing highs`
          : `高于 MA5 偏离 ${biasText}，注意追高回撤风险`
      )
    } else if (snapshot.buyZoneSignal === 'downtrend_caution') {
      cautions.push(
        isEn
          ? 'Bearish MA structure; wait for stabilization before sizing up'
          : '均线呈空头下行结构，建议等待企稳信号'
      )
    }

    if (userAlreadyHeld) {
      const wtPct = roundTo(userWeightBps / 100, 2)
      cautions.push(
        isEn
          ? `Already held directly in portfolio${userWeightBps > 0 ? ` (${wtPct.toFixed(2)}% weight)` : ''}`
          : `组合已直接持有该标的${userWeightBps > 0 ? `（当前占比 ${wtPct.toFixed(2)}%）` : ''}`
      )
    }

    if (lookThroughOverlapBps > 0) {
      const overlapPct = roundTo(lookThroughOverlapBps / 100, 2)
      cautions.push(
        isEn
          ? `Indirect ETF/fund look-through overlap detected (${overlapPct.toFixed(2)}% of portfolio)`
          : `穿透持仓重叠提醒：已通过基金/ETF 间接持有约 ${overlapPct.toFixed(2)}% 敞口`
      )
    }

    if (reserveSafetyStatus === 'shortfall') {
      cautions.push(
        isEn
          ? `Planned order exceeds post-reserve investable cash (${reserveWindowDays}d bill reserve protected)`
          : `计划投入超过扣减近 ${reserveWindowDays} 日刚性账单预留后的真实可投现金`
      )
    } else if (reserveSafetyStatus === 'caution') {
      cautions.push(
        isEn
          ? `Planned order uses >60% of post-reserve investable cash (${reserveWindowDays}d buffer)`
          : `计划投入超过真实可投现金的 60%（近 ${reserveWindowDays} 日账单预留后），建议分批`
      )
    }

    const splitJumps = detectSplitLikeDailyJumps(
      confirmedBars.map((b) => ({
        barDate: b.barDate,
        close: b.closeScaled / PRICE_SCALE
      }))
    )
    if (splitJumps.length > 0) {
      cautions.push(
        isEn
          ? `Detected ${splitJumps.length} split-like daily price jump(s); verify QFQ adjustment`
          : `检测到 ${splitJumps.length} 处疑似未复权除权跳变，请核验前复权数据`
      )
    }

    if (provisionalSkipped > 0) {
      cautions.push(
        isEn
          ? `Excluded ${provisionalSkipped} unconfirmed intraday bar(s) from signal evaluation`
          : `已自动过滤 ${provisionalSkipped} 根盘中未收盘临时 K 线`
      )
    }

    candidates.push({
      symbol: entry.symbol,
      market: entry.market,
      name: entry.name,
      sectorTag,
      tier: entry.tier,
      strategyScore,
      matchedStrategies,
      buyZoneSignal: snapshot.buyZoneSignal,
      latestClose: snapshot.latestClose,
      rsi14: snapshot.rsi14,
      userAlreadyHeld,
      userWeightBps,
      lookThroughOverlapBps,
      reserveSafetyStatus,
      dataDate: strategyResult.asOfDate,
      reasons,
      whySelectedEvidence: cappedWhySelectedEvidence,
      whyNowEvidence,
      cautions: cautions.slice(0, 5)
    })
  }

  candidates.sort((a, b) => {
    if (b.strategyScore !== a.strategyScore) return b.strategyScore - a.strategyScore
    if (b.matchedStrategies.length !== a.matchedStrategies.length) {
      return b.matchedStrategies.length - a.matchedStrategies.length
    }
    if (TIER_PRIORITY[a.tier] !== TIER_PRIORITY[b.tier]) {
      return TIER_PRIORITY[a.tier] - TIER_PRIORITY[b.tier]
    }
    const symCmp = a.symbol.localeCompare(b.symbol)
    return symCmp !== 0 ? symCmp : a.market.localeCompare(b.market)
  })

  const coveragePct =
    totalUniverseCount > 0 ? Math.round((coveredWithBarsCount / totalUniverseCount) * 100) : 0

  const degradedNotes: string[] = []
  if (totalUniverseCount === 0) {
    degradedNotes.push(
      isEn
        ? 'No candidate instruments matched the selected tiers and sector filters.'
        : '当前所选分层与板块筛选条件下暂无候选标的。'
    )
  } else if (coveragePct < 50) {
    degradedNotes.push(
      isEn
        ? `Low OHLCV coverage: ${coveredWithBarsCount}/${totalUniverseCount} (${coveragePct}%) symbols have >= ${MIN_CONFIRMED_BARS} confirmed daily bars; ${skippedInsufficientCount} skipped.`
        : `本地 K 线覆盖率偏低：仅 ${coveredWithBarsCount}/${totalUniverseCount}（${coveragePct}%）只标的具备 >= ${MIN_CONFIRMED_BARS} 根已确认日线，已跳过 ${skippedInsufficientCount} 只。`
    )
  }

  if (tiersIncluded.includes('L4_cn_us_sectors') && l4InsufficientCount > 0) {
    degradedNotes.push(
      isEn
        ? `L4 sector pool sync incomplete: ${l4InsufficientCount}/${l4TotalCount} L4 sector symbols lack >= ${MIN_CONFIRMED_BARS} synced daily bars. Run Batch K-Line Sync to expand coverage.`
        : `L4 核心板块池尚未完成同步：${l4InsufficientCount}/${l4TotalCount} 只板块标的不足 ${MIN_CONFIRMED_BARS} 根已确认日线，请先执行批量 K 线同步。`
    )
  }

  if (personalRealInvestableBaseMinor === null) {
    degradedNotes.push(
      isEn
        ? 'Personal investable cash after obligation reserves is unavailable; reserve safety status marked unknown.'
        : '暂未获取扣减账单预留后的真实可投现金，预留安全状态标记为未知（unknown）。'
    )
  } else if (personalRealInvestableBaseMinor <= 0) {
    degradedNotes.push(
      isEn
        ? `Post-reserve investable cash is depleted over the next ${reserveWindowDays} days; new buys carry reserve shortfall risk.`
        : `扣减未来 ${reserveWindowDays} 日刚性账单预留后真实可投现金已不足，新增买入存在现金流缺口风险。`
    )
  }

  return {
    executedAt,
    tiersIncluded,
    usSector,
    strategyFilter,
    totalUniverseCount,
    coveredWithBarsCount,
    coveragePct,
    skippedInsufficientCount,
    candidates: candidates.slice(0, maxResults),
    reserveWindowDays,
    personalRealInvestableBaseMinor,
    degradedNotes
  }
}
