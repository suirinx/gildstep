// Pure Custom Strategy Tags & Goal Buckets engine (Gildstep v1.4.0).
// Built-in presets (核心长期 / 卫星主题 / 养老金 / 教育金 / 流动备用) + user custom tags,
// persisted cleanly on assets (`metadata_json.strategyTags` / `metadata_json.goalBucket`)
// and aggregated into exact minor-unit + bps portfolio summaries.

import type { AssetRecord, ComputedPosition, CurrencyCode } from '../types/domain'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

export const CUSTOM_STRATEGY_TAGS_META_KEY = 'custom_strategy_tags_v1' as const

export interface StrategyTagDefinition {
  id: string
  nameZh: string
  nameEn: string
  kind: 'strategy' | 'goal_bucket'
  color: string
  isBuiltin: boolean
}

export const BUILTIN_STRATEGY_TAGS: readonly StrategyTagDefinition[] = [
  {
    id: 'core_long_term',
    nameZh: '核心长期',
    nameEn: 'Core Long-Term',
    kind: 'strategy',
    color: '#0F766E',
    isBuiltin: true
  },
  {
    id: 'satellite_theme',
    nameZh: '卫星主题',
    nameEn: 'Satellite Theme',
    kind: 'strategy',
    color: '#6366F1',
    isBuiltin: true
  },
  {
    id: 'retirement_fund',
    nameZh: '养老金',
    nameEn: 'Retirement',
    kind: 'goal_bucket',
    color: '#2563EB',
    isBuiltin: true
  },
  {
    id: 'education_fund',
    nameZh: '教育金',
    nameEn: 'Education Fund',
    kind: 'goal_bucket',
    color: '#D97706',
    isBuiltin: true
  },
  {
    id: 'liquid_reserve',
    nameZh: '流动备用',
    nameEn: 'Liquid Reserve',
    kind: 'goal_bucket',
    color: '#0EA5E9',
    isBuiltin: true
  }
] as const

export interface AssetStrategyTagsMeta {
  strategyTags: string[]
  goalBucket: string | null
}

export function extractAssetStrategyTags(metadataJson: string | null | undefined): AssetStrategyTagsMeta {
  if (!metadataJson) return { strategyTags: [], goalBucket: null }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { strategyTags: [], goalBucket: null }
    }
    const rawTags = Array.isArray(parsed.strategyTags) ? parsed.strategyTags : []
    const strategyTags = Array.from(
      new Set(
        rawTags
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.trim())
          .filter((t) => t.length > 0 && t.length <= 48)
      )
    ).slice(0, 12)
    const goalBucket =
      typeof parsed.goalBucket === 'string' && parsed.goalBucket.trim().length > 0
        ? parsed.goalBucket.trim().slice(0, 48)
        : null
    return { strategyTags, goalBucket }
  } catch {
    return { strategyTags: [], goalBucket: null }
  }
}

export function mergeAssetStrategyTagsIntoMetadata(
  existingMetadataJson: string | null | undefined,
  update: { strategyTags: readonly string[]; goalBucket?: string | null }
): string {
  let base: Record<string, unknown> = {}
  if (existingMetadataJson) {
    try {
      const parsed = JSON.parse(existingMetadataJson)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = { ...(parsed as Record<string, unknown>) }
      }
    } catch {
      base = {}
    }
  }
  const cleanTags = Array.from(
    new Set(
      update.strategyTags
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && t.length <= 48)
    )
  ).slice(0, 12)
  base.strategyTags = cleanTags
  if (update.goalBucket !== undefined) {
    const gb = update.goalBucket?.trim() || null
    base.goalBucket = gb ? gb.slice(0, 48) : null
  }
  return JSON.stringify(base)
}

export interface StrategyTagBucketSummary {
  tagId: string
  label: string
  kind: 'strategy' | 'goal_bucket' | 'custom'
  color: string
  holdingCount: number
  symbols: string[]
  marketValueBaseMinor: number
  costBasisBaseMinor: number
  unrealizedPnlBaseMinor: number
  weightBps: number
}

export interface StrategyTagsOverviewResult {
  baseCurrency: CurrencyCode
  totalValuedBaseMinor: number
  definitions: StrategyTagDefinition[]
  summaries: StrategyTagBucketSummary[]
  untaggedHoldingCount: number
  untaggedMarketValueBaseMinor: number
}

export function computeStrategyTagsSummary(input: {
  baseCurrency: CurrencyCode
  positions: readonly ComputedPosition[]
  customTags: readonly StrategyTagDefinition[]
  locale?: 'zh-CN' | 'en'
}): StrategyTagsOverviewResult {
  const isEn = input.locale === 'en'
  const defsMap = new Map<string, StrategyTagDefinition>()
  for (const b of BUILTIN_STRATEGY_TAGS) defsMap.set(b.id, b)
  for (const c of input.customTags) defsMap.set(c.id, c)

  const openPositions = input.positions.filter(
    (p) => p.quantityScaled > 0 && p.asset.assetClass !== 'liability'
  )

  let totalValuedBig = 0n
  for (const pos of openPositions) {
    if (pos.marketValueBaseMinor !== null && pos.marketValueBaseMinor > 0) {
      totalValuedBig += BigInt(pos.marketValueBaseMinor)
    }
  }

  const aggMap = new Map<
    string,
    {
      symbols: Set<string>
      mv: bigint
      cost: bigint
      pnl: bigint
      count: number
    }
  >()
  let untaggedCount = 0
  let untaggedMv = 0n

  for (const pos of openPositions) {
    const meta = extractAssetStrategyTags((pos.asset as AssetRecord).metadataJson)
    const keys = new Set<string>(meta.strategyTags)
    if (meta.goalBucket) keys.add(meta.goalBucket)

    const mv = BigInt(Math.max(0, pos.marketValueBaseMinor ?? 0))
    const cost = BigInt(Math.max(0, pos.costBasisBaseMinor ?? 0))
    const pnl = BigInt(pos.unrealizedPnlBaseMinor ?? 0)

    if (keys.size === 0) {
      untaggedCount += 1
      untaggedMv += mv
      continue
    }

    for (const tagKey of keys) {
      const prev = aggMap.get(tagKey) ?? {
        symbols: new Set<string>(),
        mv: 0n,
        cost: 0n,
        pnl: 0n,
        count: 0
      }
      prev.symbols.add(pos.asset.symbol)
      prev.mv += mv
      prev.cost += cost
      prev.pnl += pnl
      prev.count += 1
      aggMap.set(tagKey, prev)
    }
  }

  const summaries: StrategyTagBucketSummary[] = []
  const allKeys = new Set<string>([...defsMap.keys(), ...aggMap.keys()])
  for (const key of allKeys) {
    const def = defsMap.get(key)
    const agg = aggMap.get(key)
    const mv = agg?.mv ?? 0n
    const weightBps =
      totalValuedBig > 0n && mv > 0n
        ? toSafeNumber(mulDivHalfEven(mv, BPS_SCALE_BIGINT, totalValuedBig), 'strategyTagWeightBps')
        : 0
    summaries.push({
      tagId: key,
      label: def ? (isEn ? def.nameEn : def.nameZh) : key,
      kind: def ? def.kind : 'custom',
      color: def?.color ?? '#64748B',
      holdingCount: agg?.count ?? 0,
      symbols: agg ? Array.from(agg.symbols).sort() : [],
      marketValueBaseMinor: toSafeNumber(mv, 'strategyTagMv'),
      costBasisBaseMinor: toSafeNumber(agg?.cost ?? 0n, 'strategyTagCost'),
      unrealizedPnlBaseMinor: toSafeNumber(agg?.pnl ?? 0n, 'strategyTagPnl'),
      weightBps
    })
  }

  summaries.sort((a, b) => b.marketValueBaseMinor - a.marketValueBaseMinor || a.label.localeCompare(b.label))

  return {
    baseCurrency: input.baseCurrency,
    totalValuedBaseMinor: toSafeNumber(totalValuedBig, 'totalValuedBaseMinor'),
    definitions: Array.from(defsMap.values()),
    summaries,
    untaggedHoldingCount: untaggedCount,
    untaggedMarketValueBaseMinor: toSafeNumber(untaggedMv, 'untaggedMv')
  }
}
