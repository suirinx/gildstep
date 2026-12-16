// Unified Data Credibility & Provenance Metadata Model for Gildstep Round 5.
// Guarantees every market quote, fund valuation, quota probe, calendar event, sentiment gauge,
// and analytics panel declares explicit provenance, timestamps, coverage, and honest degradation.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type { CurrencyCode } from '../types/domain'

export const DATA_QUALITY_LEVELS = [
  'CONFIRMED',
  'REALTIME_ESTIMATE',
  'DELAYED',
  'CACHED',
  'PARTIAL',
  'UNAVAILABLE'
] as const

export type DataQualityLevel = (typeof DATA_QUALITY_LEVELS)[number]

export interface DataCredibilityMetadata {
  /** Authoritative data provider or computation engine identifier (e.g. 'eastmoney_nav', 'yahoo_chart', 'gildstep_val_engine'). */
  source: string
  /** Optional public source URL (strictly public endpoints; never contains credentials or PII). */
  sourceUrl?: string | null
  /** ISO-8601 UTC timestamp when the underlying market event/price was observed. */
  observedAt?: string | null
  /** ISO-8601 UTC timestamp when the provider officially published the record (e.g. official NAV publish time). */
  publishedAt?: string | null
  /** ISO-8601 UTC timestamp when Gildstep fetched or computed this payload. */
  fetchedAt?: string | null
  /** Business / trading date (`YYYY-MM-DD`) to which the value applies. */
  effectiveDate?: string | null
  /** Point-in-time ISO-8601 UTC timestamp when this datum first became observable (anti-lookahead anchor). */
  firstAvailableAt?: string | null
  /** Honest data truthfulness grade. */
  dataQuality: DataQualityLevel
  /** Optional disclosed/covered weight ratio in basis points (0..10000). */
  coverageBps?: number | null
  /** Optional ISO currency code of monetary values. */
  currency?: CurrencyCode | null
  /** Short machine/human-readable methodology label (e.g. 'weighted_basket_plus_fx', 'official_nav'). */
  methodology?: string | null
  /** Deterministic model/schema version tag (e.g. 'gildstep-val-v2'). */
  modelVersion?: string | null
  /** Structured failure/degradation code when `dataQuality` is `PARTIAL` or `UNAVAILABLE`. */
  unavailableReasonCode?: string | null
  /** Localized Chinese explanation when degraded or unavailable. */
  unavailableReasonZh?: string | null
  /** Localized English explanation when degraded or unavailable (strictly 0 Han characters). */
  unavailableReasonEn?: string | null
}

export const DATA_QUALITY_LABELS: Readonly<
  Record<DataQualityLevel, { zh: string; en: string; severity: number }>
> = {
  CONFIRMED: { zh: '官方确认', en: 'Confirmed', severity: 0 },
  REALTIME_ESTIMATE: { zh: '实时参考估值', en: 'Realtime Estimate', severity: 1 },
  DELAYED: { zh: '延迟行情', en: 'Delayed', severity: 2 },
  CACHED: { zh: '本地缓存', en: 'Cached', severity: 3 },
  PARTIAL: { zh: '部分可用', en: 'Partial', severity: 4 },
  UNAVAILABLE: { zh: '暂不可用', en: 'Unavailable', severity: 5 }
}

const QUALITY_RANK: Readonly<Record<DataQualityLevel, number>> = {
  CONFIRMED: 0,
  REALTIME_ESTIMATE: 1,
  DELAYED: 2,
  CACHED: 3,
  PARTIAL: 4,
  UNAVAILABLE: 5
}

export function createCredibilityMetadata(
  input: DataCredibilityMetadata
): DataCredibilityMetadata {
  const coverageBps =
    typeof input.coverageBps === 'number' && Number.isFinite(input.coverageBps)
      ? Math.max(0, Math.min(10_000, Math.round(input.coverageBps)))
      : (input.coverageBps ?? null)

  return {
    source: input.source.trim() || 'unknown',
    sourceUrl: input.sourceUrl ?? null,
    observedAt: input.observedAt ?? null,
    publishedAt: input.publishedAt ?? null,
    fetchedAt: input.fetchedAt ?? null,
    effectiveDate: input.effectiveDate ?? null,
    firstAvailableAt: input.firstAvailableAt ?? input.publishedAt ?? input.observedAt ?? null,
    dataQuality: input.dataQuality,
    coverageBps,
    currency: input.currency ?? null,
    methodology: input.methodology ?? null,
    modelVersion: input.modelVersion ?? null,
    unavailableReasonCode: input.unavailableReasonCode ?? null,
    unavailableReasonZh: input.unavailableReasonZh ?? null,
    unavailableReasonEn: input.unavailableReasonEn ?? null
  }
}

export function createUnavailableCredibility(input: {
  source: string
  reasonCode: string
  reasonZh: string
  reasonEn: string
  sourceUrl?: string | null
  fetchedAt?: string | null
  effectiveDate?: string | null
  currency?: CurrencyCode | null
  methodology?: string | null
  modelVersion?: string | null
}): DataCredibilityMetadata {
  return createCredibilityMetadata({
    source: input.source,
    sourceUrl: input.sourceUrl ?? null,
    fetchedAt: input.fetchedAt ?? null,
    effectiveDate: input.effectiveDate ?? null,
    currency: input.currency ?? null,
    methodology: input.methodology ?? null,
    modelVersion: input.modelVersion ?? null,
    dataQuality: 'UNAVAILABLE',
    coverageBps: 0,
    unavailableReasonCode: input.reasonCode,
    unavailableReasonZh: input.reasonZh,
    unavailableReasonEn: input.reasonEn
  })
}

/**
 * Combines multiple `DataQualityLevel` tags conservatively:
 * - Empty input returns `'UNAVAILABLE'`.
 * - If all inputs are `'UNAVAILABLE'`, returns `'UNAVAILABLE'`.
 * - If some inputs are `'UNAVAILABLE'` and others are valid, returns `'PARTIAL'`.
 * - Otherwise returns the worst (highest-severity) quality grade among valid inputs.
 */
export function combineDataQuality(levels: readonly DataQualityLevel[]): DataQualityLevel {
  if (levels.length === 0) return 'UNAVAILABLE'
  let availableCount = 0
  let unavailableCount = 0
  let worstAvailable: DataQualityLevel = 'CONFIRMED'

  for (const level of levels) {
    if (level === 'UNAVAILABLE') {
      unavailableCount += 1
      continue
    }
    availableCount += 1
    if (QUALITY_RANK[level] > QUALITY_RANK[worstAvailable]) {
      worstAvailable = level
    }
  }

  if (availableCount === 0) return 'UNAVAILABLE'
  if (unavailableCount > 0) return 'PARTIAL'
  return worstAvailable
}

export function isActionableDataQuality(quality: DataQualityLevel): boolean {
  return quality !== 'UNAVAILABLE'
}
