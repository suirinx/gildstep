// Pure alerts evaluation engine with cooldown enforcement and strictly privacy-safe OS notifications.
// Spec V2.2 §3.3 & §5.3: OS notification titles & bodies MUST NEVER contain monetary amounts.
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
import type {
  AccountShortfallItem,
  AlertRuleKind,
  AlertRuleRecord,
  CashAccountBalance,
  ComputedPosition,
  CurrencyCode,
  QuoteCacheRecord,
  RebalanceTargetRecord,
  TriggeredAlert
} from '../types/domain'
import { ALL_GROUP_SCOPE_KEY, isNonInvestmentAssetClass } from '../types/domain'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from './money'

// ---------------------------------------------------------------------------
// Privacy-Safe OS Notification Builders (ZERO monetary amounts / symbols / digits)
// ---------------------------------------------------------------------------

const SENSITIVE_NOTIFICATION_PATTERN = /[¥$€£₩\d]|HK\$|JP¥|S\$|\b(?:CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW)\b/

export function isNotificationTextPrivacySafe(text: string): boolean {
  return !SENSITIVE_NOTIFICATION_PATTERN.test(text)
}

export function buildSafeAlertNotification(
  kind: AlertRuleKind,
  locale: AppLocale = getAppLocale()
): { title: string; body: string } {
  const title = tShared(locale, `alerts:${kind}Title`)
  const body = tShared(locale, `alerts:${kind}Body`)
  if (!isNotificationTextPrivacySafe(title + ' ' + body)) throw new Error('Unsafe notification text')
  return { title, body }
}

// ---------------------------------------------------------------------------
// Drift Calculation Helper for `drift_bps` Rules
// ---------------------------------------------------------------------------

export function computeScopeMaxDriftBps(
  groupScopeKey: string,
  positions: ReadonlyArray<ComputedPosition>,
  target: RebalanceTargetRecord
): { maxAbsDriftBps: number; worstTargetKey: string | null; incompleteValuation: boolean } {
  let weights: Record<string, number>
  try {
    weights = JSON.parse(target.targetWeightsJson) as Record<string, number>
  } catch {
    return { maxAbsDriftBps: 0, worstTargetKey: null, incompleteValuation: false }
  }

  const scopedPositions = positions.filter(
    (p) =>
      p.includeInInvestment &&
      !isNonInvestmentAssetClass(p.asset.assetClass) &&
      (groupScopeKey === ALL_GROUP_SCOPE_KEY || p.effectiveGroupId === groupScopeKey)
  )

  // Fail closed when any active holding or pending fund subscription in scope lacks a valid quote
  // or FX valuation: treating missing marketValueBaseMinor as 0 fabricates false drift alerts.
  const hasMissingValuation = scopedPositions.some(
    (p) =>
      (p.marketValueBaseMinor === null || p.missingPrice || p.missingFx) &&
      (p.quantityScaled > 0 || p.pendingBuyAmountMinor > 0 || p.asset.trackingMode === 'calibration')
  )
  if (hasMissingValuation) {
    return { maxAbsDriftBps: 0, worstTargetKey: null, incompleteValuation: true }
  }

  const totalBaseBigInt = scopedPositions.reduce(
    (acc, p) => acc + BigInt(p.marketValueBaseMinor ?? 0),
    0n
  )
  if (totalBaseBigInt <= 0n) {
    return { maxAbsDriftBps: 0, worstTargetKey: null, incompleteValuation: false }
  }

  const valueByKey = new Map<string, bigint>()
  for (const pos of scopedPositions) {
    const key = target.targetLevel === 'asset_class' ? pos.asset.assetClass : pos.assetId
    valueByKey.set(key, (valueByKey.get(key) ?? 0n) + BigInt(pos.marketValueBaseMinor ?? 0))
  }

  const allKeys = new Set<string>([...Object.keys(weights), ...valueByKey.keys()])
  let maxAbsDriftBps = 0
  let worstTargetKey: string | null = null

  for (const key of allKeys) {
    const targetWeightBps = weights[key] ?? 0
    const curVal = valueByKey.get(key) ?? 0n
    const currentWeightBps = toSafeNumber(
      mulDivHalfEven(curVal, BPS_SCALE_BIGINT, totalBaseBigInt),
      'alertCurrentWeightBps'
    )
    const absDrift = Math.abs(currentWeightBps - targetWeightBps)
    if (absDrift > maxAbsDriftBps) {
      maxAbsDriftBps = absDrift
      worstTargetKey = key
    }
  }

  return { maxAbsDriftBps, worstTargetKey, incompleteValuation: false }
}

// ---------------------------------------------------------------------------
// Alert Rule Evaluation Engine
// ---------------------------------------------------------------------------

/** Default maximum age (in minutes) of `quoteAsOf` vs `evaluatedAt` for price/move alerts (24h). */
export const DEFAULT_QUOTE_ALERT_FRESHNESS_MINUTES = 24 * 60

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export type AlertRuleWithFreshness = AlertRuleRecord & {
  /** Optional per-rule quote freshness window in minutes (overrides default 24h window). */
  freshnessWindowMinutes?: number | null
}

export interface ResolvedQuoteAsOf {
  /** Actual quote trade/observation ISO timestamp, strictly distinct from `fetchedAt` and `evaluatedAt`. */
  quoteAsOf: string
  /** UTC calendar date (`YYYY-MM-DD`) of the quote observation. */
  quoteAsOfDate: string
  /** Epoch milliseconds of `quoteAsOf`. */
  quoteAsOfMs: number
}

export type PreviousAlertEventLike =
  | (Pick<TriggeredAlert, 'ruleId' | 'metrics'> & { kind?: AlertRuleKind })
  | { ruleId: string; kind?: AlertRuleKind; metricsJson?: string | null }

export interface EvaluateAlertRulesInput {
  rules: ReadonlyArray<AlertRuleWithFreshness>
  quotes: ReadonlyArray<QuoteCacheRecord>
  positions: ReadonlyArray<ComputedPosition>
  rebalanceTargets?: ReadonlyArray<RebalanceTargetRecord>
  cashBalances: ReadonlyArray<CashAccountBalance>
  shortfalls: ReadonlyArray<AccountShortfallItem>
  /** Optional lookup of accountId -> defaultCurrency when rule.thresholdCurrency is unset (Invariant:) */
  accountDefaultCurrencyById?: Readonly<Record<string, CurrencyCode>>
  /** Optional lookup of assetId -> canonical symbol for `(ruleId, symbol, quoteAsOf)` deduplication. */
  symbolByAssetId?: Readonly<Record<string, string>>
  /** Map or Record of ruleId -> ISO timestamp when the rule last fired */
  lastFiredMap: Readonly<Record<string, string | undefined>> | ReadonlyMap<string, string>
  /**
   * Optional previously dispatched quote-alert dedupe keys (`ruleId|SYMBOL|quoteAsOf` or
   * `ruleId|SYMBOL|quoteAsOfDate`) to prevent re-firing on the same quote observation.
   */
  seenQuoteAlertKeys?: ReadonlySet<string> | ReadonlyArray<string>
  /**
   * Optional previously triggered/persisted alert events whose `(ruleId, symbol, quoteAsOf)` keys
   * are automatically extracted for deduplication.
   */
  previousAlertEvents?: ReadonlyArray<PreviousAlertEventLike>
  /**
   * Maximum allowed age (in minutes) between `quoteAsOf` and `nowIso` (`evaluatedAt`) for
   * quote-driven rules (`price_above`, `price_below`, `daily_change_pct`).
   * Defaults to `DEFAULT_QUOTE_ALERT_FRESHNESS_MINUTES` (1440 minutes = 24 hours).
   */
  maxQuoteAgeMinutes?: number
  /** Optional per-rule quote freshness overrides (ruleId -> max age in minutes). */
  ruleFreshnessMinutesByRuleId?: Readonly<Record<string, number>>
  nowIso: string
}

function parseValidIsoMs(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Resolves the true quote observation timestamp (`quoteAsOf`) from a `QuoteCacheRecord`,
 * strictly distinguishing `quoteAsOf` from cache `fetchedAt` and alert `evaluatedAt`.
 * Fails closed (`null`) if neither a valid `quoteAt`, `navDate`, nor `manualOverrideAt` exists.
 */
export function resolveQuoteAsOf(quote: QuoteCacheRecord): ResolvedQuoteAsOf | null {
  if (quote.manualOverridePriceScaled !== null) {
    const overrideMs = parseValidIsoMs(quote.manualOverrideAt)
    if (overrideMs !== null && quote.manualOverrideAt) {
      return {
        quoteAsOf: quote.manualOverrideAt,
        quoteAsOfDate: new Date(overrideMs).toISOString().slice(0, 10),
        quoteAsOfMs: overrideMs
      }
    }
  }

  const quoteAtMs = parseValidIsoMs(quote.quoteAt)
  const navDate = typeof quote.navDate === 'string' && ISO_DATE_RE.test(quote.navDate.trim())
    ? quote.navDate.trim()
    : null

  if (navDate !== null) {
    if (quoteAtMs !== null) {
      const quoteAtDate = new Date(quoteAtMs).toISOString().slice(0, 10)
      if (quoteAtDate === navDate) {
        return {
          quoteAsOf: quote.quoteAt,
          quoteAsOfDate: navDate,
          quoteAsOfMs: quoteAtMs
        }
      }
    }
    const anchoredIso = `${navDate}T16:00:00.000Z`
    const anchoredMs = Date.parse(anchoredIso)
    if (Number.isFinite(anchoredMs)) {
      return {
        quoteAsOf: anchoredIso,
        quoteAsOfDate: navDate,
        quoteAsOfMs: anchoredMs
      }
    }
  }

  if (quoteAtMs !== null) {
    return {
      quoteAsOf: quote.quoteAt,
      quoteAsOfDate: new Date(quoteAtMs).toISOString().slice(0, 10),
      quoteAsOfMs: quoteAtMs
    }
  }

  return null
}

export function isQuoteFreshForAlert(
  quoteAsOf: ResolvedQuoteAsOf,
  evaluatedAtMs: number,
  freshnessWindowMinutes: number
): boolean {
  if (!Number.isFinite(freshnessWindowMinutes) || freshnessWindowMinutes <= 0) {
    return false
  }
  const ageMs = evaluatedAtMs - quoteAsOf.quoteAsOfMs
  const maxAgeMs = freshnessWindowMinutes * 60_000
  return ageMs <= maxAgeMs
}

export function buildQuoteAlertDedupeKey(params: {
  ruleId: string
  symbol: string
  quoteAsOf: string
}): string {
  const normalizedSymbol = params.symbol.trim().toUpperCase()
  return `${params.ruleId}|${normalizedSymbol}|${params.quoteAsOf.trim()}`
}

function getLastFiredIso(
  map: EvaluateAlertRulesInput['lastFiredMap'],
  ruleId: string
): string | undefined {
  if (map instanceof Map) {
    return map.get(ruleId)
  }
  return (map as Readonly<Record<string, string | undefined>>)[ruleId]
}

function isWithinCooldown(lastFiredIso: string | undefined, cooldownMinutes: number, nowMs: number): boolean {
  if (!lastFiredIso) return false
  const lastMs = Date.parse(lastFiredIso)
  if (!Number.isFinite(lastMs)) return false
  if (nowMs < lastMs) return true
  const cooldownMs = Math.max(0, cooldownMinutes) * 60_000
  return nowMs - lastMs < cooldownMs
}

function collectSeenQuoteAlertKeys(input: EvaluateAlertRulesInput): Set<string> {
  const seen = new Set<string>()
  if (input.seenQuoteAlertKeys) {
    for (const key of input.seenQuoteAlertKeys) {
      if (typeof key === 'string' && key.trim().length > 0) {
        seen.add(key.trim())
      }
    }
  }

  if (input.previousAlertEvents) {
    for (const ev of input.previousAlertEvents) {
      let metrics: Record<string, unknown> | null = null
      if ('metrics' in ev && ev.metrics && typeof ev.metrics === 'object') {
        metrics = ev.metrics
      } else if ('metricsJson' in ev && typeof ev.metricsJson === 'string' && ev.metricsJson.trim().length > 0) {
        try {
          const parsed = JSON.parse(ev.metricsJson) as unknown
          if (parsed && typeof parsed === 'object') {
            metrics = parsed as Record<string, unknown>
          }
        } catch {
          metrics = null
        }
      }
      if (!metrics) continue

      const isDailyMove =
        ev.kind === 'daily_change_pct' || typeof metrics.changeBps === 'number'

      if (typeof metrics.dedupeKey === 'string' && metrics.dedupeKey.trim().length > 0) {
        seen.add(metrics.dedupeKey.trim())
      }
      if (
        isDailyMove &&
        typeof metrics.dedupeDateKey === 'string' &&
        metrics.dedupeDateKey.trim().length > 0
      ) {
        seen.add(metrics.dedupeDateKey.trim())
      }

      const rawSymbol =
        typeof metrics.symbol === 'string' && metrics.symbol.trim().length > 0
          ? metrics.symbol
          : typeof metrics.assetId === 'string' && metrics.assetId.trim().length > 0
            ? metrics.assetId
            : null
      if (rawSymbol) {
        if (typeof metrics.quoteAsOf === 'string' && metrics.quoteAsOf.trim().length > 0) {
          seen.add(
            buildQuoteAlertDedupeKey({
              ruleId: ev.ruleId,
              symbol: rawSymbol,
              quoteAsOf: metrics.quoteAsOf
            })
          )
        }
        if (
          isDailyMove &&
          typeof metrics.quoteAsOfDate === 'string' &&
          metrics.quoteAsOfDate.trim().length > 0
        ) {
          seen.add(
            buildQuoteAlertDedupeKey({
              ruleId: ev.ruleId,
              symbol: rawSymbol,
              quoteAsOf: metrics.quoteAsOfDate
            })
          )
        }
      }
    }
  }

  return seen
}

function resolveRuleFreshnessWindowMinutes(
  rule: AlertRuleWithFreshness,
  input: EvaluateAlertRulesInput
): number {
  const perRule = rule.freshnessWindowMinutes
  if (typeof perRule === 'number' && Number.isFinite(perRule) && perRule > 0) {
    return perRule
  }
  const byMap = input.ruleFreshnessMinutesByRuleId?.[rule.id]
  if (typeof byMap === 'number' && Number.isFinite(byMap) && byMap > 0) {
    return byMap
  }
  if (
    typeof input.maxQuoteAgeMinutes === 'number' &&
    Number.isFinite(input.maxQuoteAgeMinutes) &&
    input.maxQuoteAgeMinutes > 0
  ) {
    return input.maxQuoteAgeMinutes
  }
  return DEFAULT_QUOTE_ALERT_FRESHNESS_MINUTES
}

export function evaluateAlertRules(
  input: EvaluateAlertRulesInput,
  locale: AppLocale = getAppLocale()
): TriggeredAlert[] {
  const nowMs = Date.parse(input.nowIso)
  if (!Number.isFinite(nowMs)) {
    throw new Error(`Invalid nowIso timestamp: "${input.nowIso}"`)
  }

  const quoteByAssetId = new Map<string, QuoteCacheRecord>()
  for (const q of input.quotes) {
    quoteByAssetId.set(q.assetId, q)
  }

  const symbolByAssetId = new Map<string, string>()
  for (const pos of input.positions) {
    if (pos.asset?.symbol) {
      symbolByAssetId.set(pos.assetId, pos.asset.symbol)
    }
  }
  if (input.symbolByAssetId) {
    for (const [assetId, sym] of Object.entries(input.symbolByAssetId)) {
      if (typeof sym === 'string' && sym.trim().length > 0) {
        symbolByAssetId.set(assetId, sym.trim())
      }
    }
  }

  const seenQuoteKeys = collectSeenQuoteAlertKeys(input)
  const triggered: TriggeredAlert[] = []

  for (const rule of input.rules) {
    if (!rule.enabled) continue

    const lastFiredIso = getLastFiredIso(input.lastFiredMap, rule.id)
    if (isWithinCooldown(lastFiredIso, rule.cooldownMinutes, nowMs)) {
      continue
    }

    const safeNotif = buildSafeAlertNotification(rule.kind, locale)

    switch (rule.kind) {
      case 'price_above': {
        if (!rule.assetId || rule.thresholdValue <= 0) break
        const quote = quoteByAssetId.get(rule.assetId)
        if (!quote) break

        const quoteAsOf = resolveQuoteAsOf(quote)
        if (!quoteAsOf) break
        const freshnessMinutes = resolveRuleFreshnessWindowMinutes(rule, input)
        if (!isQuoteFreshForAlert(quoteAsOf, nowMs, freshnessMinutes)) break

        const resolvedSymbol = symbolByAssetId.get(rule.assetId) ?? rule.assetId
        const dedupeKey = buildQuoteAlertDedupeKey({
          ruleId: rule.id,
          symbol: resolvedSymbol,
          quoteAsOf: quoteAsOf.quoteAsOf
        })
        const dedupeDateKey = buildQuoteAlertDedupeKey({
          ruleId: rule.id,
          symbol: resolvedSymbol,
          quoteAsOf: quoteAsOf.quoteAsOfDate
        })
        if (seenQuoteKeys.has(dedupeKey) || seenQuoteKeys.has(dedupeDateKey)) break

        const effectivePrice = quote.manualOverridePriceScaled ?? quote.officialPriceScaled
        if (effectivePrice >= rule.thresholdValue) {
          seenQuoteKeys.add(dedupeKey)
          triggered.push({
            ruleId: rule.id,
            ruleName: rule.name,
            kind: rule.kind,
            triggeredAt: input.nowIso,
            contextSummary: tShared(locale, 'alerts:price_aboveDetail', { id: rule.assetId }),
            safeNotificationTitle: safeNotif.title,
            safeNotificationBody: safeNotif.body,
            metrics: {
              assetId: rule.assetId,
              symbol: resolvedSymbol,
              currentPriceScaled: effectivePrice,
              thresholdPriceScaled: rule.thresholdValue,
              currency: quote.currency,
              quoteAsOf: quoteAsOf.quoteAsOf,
              quoteAsOfDate: quoteAsOf.quoteAsOfDate,
              fetchedAt: quote.fetchedAt,
              evaluatedAt: input.nowIso,
              dedupeKey,
              dedupeDateKey
            }
          })
        }
        break
      }

      case 'price_below': {
        if (!rule.assetId || rule.thresholdValue <= 0) break
        const quote = quoteByAssetId.get(rule.assetId)
        if (!quote) break

        const quoteAsOf = resolveQuoteAsOf(quote)
        if (!quoteAsOf) break
        const freshnessMinutes = resolveRuleFreshnessWindowMinutes(rule, input)
        if (!isQuoteFreshForAlert(quoteAsOf, nowMs, freshnessMinutes)) break

        const resolvedSymbol = symbolByAssetId.get(rule.assetId) ?? rule.assetId
        const dedupeKey = buildQuoteAlertDedupeKey({
          ruleId: rule.id,
          symbol: resolvedSymbol,
          quoteAsOf: quoteAsOf.quoteAsOf
        })
        const dedupeDateKey = buildQuoteAlertDedupeKey({
          ruleId: rule.id,
          symbol: resolvedSymbol,
          quoteAsOf: quoteAsOf.quoteAsOfDate
        })
        if (seenQuoteKeys.has(dedupeKey) || seenQuoteKeys.has(dedupeDateKey)) break

        const effectivePrice = quote.manualOverridePriceScaled ?? quote.officialPriceScaled
        if (effectivePrice > 0 && effectivePrice <= rule.thresholdValue) {
          seenQuoteKeys.add(dedupeKey)
          triggered.push({
            ruleId: rule.id,
            ruleName: rule.name,
            kind: rule.kind,
            triggeredAt: input.nowIso,
            contextSummary: tShared(locale, 'alerts:price_belowDetail', { id: rule.assetId }),
            safeNotificationTitle: safeNotif.title,
            safeNotificationBody: safeNotif.body,
            metrics: {
              assetId: rule.assetId,
              symbol: resolvedSymbol,
              currentPriceScaled: effectivePrice,
              thresholdPriceScaled: rule.thresholdValue,
              currency: quote.currency,
              quoteAsOf: quoteAsOf.quoteAsOf,
              quoteAsOfDate: quoteAsOf.quoteAsOfDate,
              fetchedAt: quote.fetchedAt,
              evaluatedAt: input.nowIso,
              dedupeKey,
              dedupeDateKey
            }
          })
        }
        break
      }

      case 'daily_change_pct': {
        if (!rule.assetId || rule.thresholdValue === 0) break
        const quote = quoteByAssetId.get(rule.assetId)
        if (!quote) break

        const quoteAsOf = resolveQuoteAsOf(quote)
        if (!quoteAsOf) break
        const freshnessMinutes = resolveRuleFreshnessWindowMinutes(rule, input)
        if (!isQuoteFreshForAlert(quoteAsOf, nowMs, freshnessMinutes)) break

        // Guardrail: a daily_change_pct rule that already fired at or after this quote's trade
        // observation timestamp (`quoteAsOf`) MUST NOT re-fire once cooldown elapses on the same stale quote.
        const lastFiredMs = parseValidIsoMs(lastFiredIso)
        if (lastFiredMs !== null && lastFiredMs >= quoteAsOf.quoteAsOfMs) {
          break
        }

        const resolvedSymbol = symbolByAssetId.get(rule.assetId) ?? rule.assetId
        const dedupeKey = buildQuoteAlertDedupeKey({
          ruleId: rule.id,
          symbol: resolvedSymbol,
          quoteAsOf: quoteAsOf.quoteAsOf
        })
        const dedupeDateKey = buildQuoteAlertDedupeKey({
          ruleId: rule.id,
          symbol: resolvedSymbol,
          quoteAsOf: quoteAsOf.quoteAsOfDate
        })
        if (seenQuoteKeys.has(dedupeKey) || seenQuoteKeys.has(dedupeDateKey)) break

        let changeBps: number | null = quote.changeBps
        if (changeBps === null && quote.prevCloseScaled !== null && quote.prevCloseScaled > 0) {
          const effectivePrice = quote.manualOverridePriceScaled ?? quote.officialPriceScaled
          changeBps = toSafeNumber(
            mulDivHalfEven(
              BigInt(effectivePrice - quote.prevCloseScaled),
              BPS_SCALE_BIGINT,
              BigInt(quote.prevCloseScaled)
            ),
            'computedChangeBps'
          )
        }
        if (changeBps === null) break

        const matched =
          rule.thresholdValue > 0
            ? Math.abs(changeBps) >= rule.thresholdValue
            : changeBps <= rule.thresholdValue

        if (matched) {
          seenQuoteKeys.add(dedupeKey)
          seenQuoteKeys.add(dedupeDateKey)
          triggered.push({
            ruleId: rule.id,
            ruleName: rule.name,
            kind: rule.kind,
            triggeredAt: input.nowIso,
            contextSummary: tShared(locale, 'alerts:daily_change_pctDetail', { id: rule.assetId, change: (changeBps / 100).toFixed(2) }),
            safeNotificationTitle: safeNotif.title,
            safeNotificationBody: safeNotif.body,
            metrics: {
              assetId: rule.assetId,
              symbol: resolvedSymbol,
              changeBps,
              thresholdBps: rule.thresholdValue,
              quoteAsOf: quoteAsOf.quoteAsOf,
              quoteAsOfDate: quoteAsOf.quoteAsOfDate,
              fetchedAt: quote.fetchedAt,
              evaluatedAt: input.nowIso,
              dedupeKey,
              dedupeDateKey
            }
          })
        }
        break
      }

      case 'drift_bps': {
        if (rule.thresholdValue <= 0) break
        const scopeKey = rule.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
        const matchingTargets = (input.rebalanceTargets ?? []).filter(
          (t) => t.groupScopeKey === scopeKey
        )
        let worstDrift = 0
        let worstKey: string | null = null
        let hasIncompleteValuation = false
        for (const t of matchingTargets) {
          const res = computeScopeMaxDriftBps(scopeKey, input.positions, t)
          if (res.incompleteValuation) {
            hasIncompleteValuation = true
            break
          }
          if (res.maxAbsDriftBps > worstDrift) {
            worstDrift = res.maxAbsDriftBps
            worstKey = res.worstTargetKey
          }
        }
        if (!hasIncompleteValuation && worstDrift >= rule.thresholdValue) {
          triggered.push({
            ruleId: rule.id,
            ruleName: rule.name,
            kind: rule.kind,
            triggeredAt: input.nowIso,
            contextSummary: tShared(locale, 'alerts:drift_bpsDetail', { id: scopeKey, change: (worstDrift / 100).toFixed(2) }),
            safeNotificationTitle: safeNotif.title,
            safeNotificationBody: safeNotif.body,
            metrics: {
              groupScopeKey: scopeKey,
              maxAbsDriftBps: worstDrift,
              worstTargetKey: worstKey,
              thresholdBps: rule.thresholdValue
            }
          })
        }
        break
      }

      case 'low_balance': {
        // Invariant: NEVER compare minor units across mismatched currencies (e.g. JPY 0-dec vs CNY 2-dec)
        const targetCurrency: CurrencyCode | null =
          rule.thresholdCurrency ??
          (rule.accountId ? input.accountDefaultCurrencyById?.[rule.accountId] ?? null : null)

        const accountFiltered = rule.accountId
          ? input.cashBalances.filter((b) => b.accountId === rule.accountId)
          : input.cashBalances.filter((b) => b.isLiquidCash)

        const candidates = targetCurrency
          ? accountFiltered.filter((b) => b.currency === targetCurrency)
          : accountFiltered.length > 0 && new Set(accountFiltered.map((b) => b.currency)).size === 1
            ? accountFiltered
            : accountFiltered.filter((b) => b.currency === 'CNY')

        const breached = candidates.find((b) => b.availableMinor < rule.thresholdValue)
        if (breached) {
          triggered.push({
            ruleId: rule.id,
            ruleName: rule.name,
            kind: rule.kind,
            triggeredAt: input.nowIso,
            contextSummary: tShared(locale, 'alerts:low_balanceDetail', { id: breached.accountId, currency: breached.currency }),
            safeNotificationTitle: safeNotif.title,
            safeNotificationBody: safeNotif.body,
            metrics: {
              accountId: breached.accountId,
              currency: breached.currency,
              availableMinor: breached.availableMinor,
              thresholdMinor: rule.thresholdValue,
              thresholdCurrency: targetCurrency ?? breached.currency
            }
          })
        }
        break
      }

      case 'shortfall': {
        // Invariant: Strict currency alignment for shortfall thresholds (e.g. JPY vs CNY)
        const minShortfall = Math.max(1, rule.thresholdValue)
        const targetCurrency: CurrencyCode | null =
          rule.thresholdCurrency ??
          (rule.accountId ? input.accountDefaultCurrencyById?.[rule.accountId] ?? null : null)

        const accountFiltered = rule.accountId
          ? input.shortfalls.filter((s) => s.accountId === rule.accountId)
          : input.shortfalls

        const candidates = targetCurrency
          ? accountFiltered.filter((s) => s.currency === targetCurrency)
          : accountFiltered.length > 0 && new Set(accountFiltered.map((s) => s.currency)).size === 1
            ? accountFiltered
            : rule.thresholdValue <= 1
              ? accountFiltered // Any-shortfall trigger (>= 1 minor unit) applies to all currencies
              : accountFiltered.filter((s) => s.currency === 'CNY')

        const breached = candidates.find((s) => s.shortfallMinor >= minShortfall)
        if (breached) {
          triggered.push({
            ruleId: rule.id,
            ruleName: rule.name,
            kind: rule.kind,
            triggeredAt: input.nowIso,
            contextSummary: tShared(locale, 'alerts:shortfallDetail', { id: breached.accountId, currency: breached.currency }),
            safeNotificationTitle: safeNotif.title,
            safeNotificationBody: safeNotif.body,
            metrics: {
              accountId: breached.accountId,
              currency: breached.currency,
              shortfallMinor: breached.shortfallMinor,
              totalDueMinor: breached.totalDueMinor,
              availableCashMinor: breached.availableCashMinor,
              thresholdCurrency: targetCurrency ?? breached.currency
            }
          })
        }
        break
      }
    }
  }

  return triggered
}
