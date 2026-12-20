// Pure deterministic 12-Rule Historical Order Contradiction Auditor for Gildstep.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.
// Detects mathematical, chronological, corporate-action, FX, credit-card, snapshot,
// and reconciliation contradictions with beginner-friendly bilingual explanations
// and strict privacy-mode redaction (`redactAuditReportForPrivacy`).

import type {
  AccountRecord,
  AssetRecord,
  CardStatementRecord,
  CreditCardRecord,
  CurrencyCode,
  FxRateRecord,
  LedgerEventWithEntries,
  Market,
  PortfolioSnapshotRecord,
  QuoteCacheRecord,
  ReconciliationLockRecord,
  RepaymentPaymentRecord,
  StatementRemainingInfo
} from '../types/domain'
import { resolveFxRateMicros } from './accounting'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  PRICE_SCALE,
  QTY_SCALE,
  calcGrossMinor,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'

// ---------------------------------------------------------------------------
// Public Types & Rule Catalog
// ---------------------------------------------------------------------------

export const CONTRADICTION_RULE_CODES = [
  'amount_formula_mismatch',
  'price_vs_ohlcv_outlier',
  'split_unadjusted_ledger_jump',
  'broad_and_near_duplicates',
  'chronological_oversell_or_same_day_order',
  'intermediate_negative_cash',
  'orphan_or_dangling_records',
  'missing_or_stale_tx_fx',
  'abnormal_fee_or_tax_ratio',
  'credit_card_statement_drift',
  'snapshot_vs_replay_drift',
  'reconciliation_lock_breach'
] as const

export type ContradictionRuleCode = (typeof CONTRADICTION_RULE_CODES)[number]

export type ContradictionSeverity = 'error' | 'warn' | 'info'

export type ContradictionRepairAction =
  | 'edit_ledger_event'
  | 'reverse_ledger_event'
  | 'apply_stock_split'
  | 'confirm_pending_fund'
  | 'set_manual_fx'
  | 'link_transfer_pairs'
  | 'reconcile_credit_card'
  | 'refresh_snapshots'
  | 'review_manually'

export interface ContradictionRepairSuggestion {
  action: ContradictionRepairAction
  dryRunSupported: boolean
  params: Record<string, unknown>
}

export interface ContradictionFinding {
  id: string
  ruleCode: ContradictionRuleCode
  severity: ContradictionSeverity
  titleZh: string
  titleEn: string
  plainExplanationZh: string
  plainExplanationEn: string
  eventIds: string[]
  assetId?: string
  accountId?: string
  symbol?: string
  market?: Market
  eventDate?: string
  evidence: Record<string, unknown>
  repairSuggestion?: ContradictionRepairSuggestion
}

export interface OhlcvBarLite {
  barDate: string
  open?: number
  high: number
  low: number
  close: number
}

export interface RepaymentAllocationLite {
  paymentId: string
  statementId: string
  allocatedMinor: number
}

export interface ContradictionAuditInput {
  events: readonly LedgerEventWithEntries[]
  accounts: readonly AccountRecord[]
  assets: readonly AssetRecord[]
  baseCurrency: CurrencyCode
  asOfDate: string // YYYY-MM-DD
  fxRates?: readonly FxRateRecord[]
  ohlcvBySymbol?:
    | ReadonlyMap<string, readonly OhlcvBarLite[]>
    | Readonly<Record<string, readonly OhlcvBarLite[]>>
  creditCards?: readonly CreditCardRecord[]
  cardStatements?: readonly CardStatementRecord[]
  statementsWithRemaining?: readonly StatementRemainingInfo[]
  repaymentPayments?: readonly RepaymentPaymentRecord[]
  repaymentAllocations?: readonly RepaymentAllocationLite[]
  snapshots?: readonly PortfolioSnapshotRecord[]
  replayedNetWorthByDate?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  reconciliationLocks?: readonly ReconciliationLockRecord[]
  quotes?: readonly QuoteCacheRecord[]
  rulesFilter?: readonly ContradictionRuleCode[]
  nowIso?: string
}

export interface ContradictionAuditSummary {
  totalFindings: number
  errorCount: number
  warnCount: number
  infoCount: number
  byRule: Record<ContradictionRuleCode, number>
  healthScore: number
}

export interface ContradictionAuditReport {
  auditedAt: string
  asOfDate: string
  totalEventsScanned: number
  rulesEvaluated: ContradictionRuleCode[]
  summary: ContradictionAuditSummary
  findings: ContradictionFinding[]
  redacted: boolean
}

export interface RedactAuditReportOptions {
  sensitiveLabels?: readonly string[]
  trustedNumericTickers?: ReadonlySet<string>
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

const DUPLICATE_TARGET_TYPES = new Set([
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'DEPOSIT',
  'WITHDRAW',
  'FEE',
  'OPENING_POSITION'
])

const GIFT_NOTE_RE = /(?:gift|bonus|free|airdrop|espp|rsu|vest|赠股|送股|红股|派股|免费|空投)/i

const COMMON_SPLIT_RATIOS: ReadonlyArray<{ num: number; den: number; factor: number }> = [
  { num: 2, den: 1, factor: 2 },
  { num: 3, den: 1, factor: 3 },
  { num: 4, den: 1, factor: 4 },
  { num: 5, den: 1, factor: 5 },
  { num: 10, den: 1, factor: 10 },
  { num: 20, den: 1, factor: 20 },
  { num: 3, den: 2, factor: 1.5 },
  { num: 1, den: 2, factor: 0.5 },
  { num: 1, den: 5, factor: 0.2 },
  { num: 1, den: 10, factor: 0.1 }
]

const NON_CREDIT_TYPES = new Set([
  'bank',
  'broker',
  'fund_platform',
  'crypto_exchange',
  'cash_wallet',
  'other'
])

function parseIsoDayMs(isoDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null
  const ms = Date.parse(`${isoDate}T00:00:00Z`)
  return Number.isFinite(ms) ? ms : null
}

function diffCalendarDays(aIso: string, bIso: string): number | null {
  const aMs = parseIsoDayMs(aIso)
  const bMs = parseIsoDayMs(bIso)
  if (aMs === null || bMs === null) return null
  return Math.round((bMs - aMs) / 86_400_000)
}

function countWeekdaysBetween(startIso: string, endIso: string): number {
  const startMs = parseIsoDayMs(startIso)
  const endMs = parseIsoDayMs(endIso)
  if (startMs === null || endMs === null || endMs <= startMs) return 0
  let count = 0
  for (let ms = startMs + 86_400_000; ms <= endMs; ms += 86_400_000) {
    const day = new Date(ms).getUTCDay()
    if (day !== 0 && day !== 6) count += 1
  }
  return count
}

function makeFindingId(ruleCode: ContradictionRuleCode, parts: readonly string[]): string {
  const clean = parts
    .map((p) => p.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48))
    .filter((p) => p.length > 0)
    .join(':')
  return `${ruleCode}:${clean || 'item'}`
}

function sortEventsChrono(events: readonly LedgerEventWithEntries[]): LedgerEventWithEntries[] {
  return [...events].sort((a, b) => {
    const d = a.event.eventDate.localeCompare(b.event.eventDate)
    if (d !== 0) return d
    const s = a.event.seqInDay - b.event.seqInDay
    if (s !== 0) return s
    const c = a.event.createdAt.localeCompare(b.event.createdAt)
    if (c !== 0) return c
    return a.event.id.localeCompare(b.event.id)
  })
}

function collectReversedEventIds(events: readonly LedgerEventWithEntries[]): Set<string> {
  const reversed = new Set<string>()
  for (const item of events) {
    if (item.event.eventType === 'REVERSAL' && item.event.reversesEventId) {
      reversed.add(item.event.reversesEventId)
    }
  }
  return reversed
}

function lookupOhlcvBars(
  mapOrRecord: ContradictionAuditInput['ohlcvBySymbol'],
  asset: AssetRecord | undefined
): readonly OhlcvBarLite[] | null {
  if (!mapOrRecord || !asset) return null
  const sym = asset.symbol.trim().toUpperCase()
  const keys = [`${asset.market}:${sym}`, sym, asset.symbol.trim()]
  for (const key of keys) {
    if (mapOrRecord instanceof Map) {
      const hit = mapOrRecord.get(key)
      if (hit && hit.length > 0) return hit
    } else {
      const hit = (mapOrRecord as Record<string, readonly OhlcvBarLite[] | undefined>)[key]
      if (hit && hit.length > 0) return hit
    }
  }
  return null
}

function findBarForDate(bars: readonly OhlcvBarLite[], eventDate: string): OhlcvBarLite | null {
  const exact = bars.find((b) => b.barDate === eventDate)
  if (exact) return exact
  // Fallback to closest trading bar within ±3 calendar days (holiday / timezone offset)
  let best: OhlcvBarLite | null = null
  let bestDist = 4
  for (const bar of bars) {
    const d = diffCalendarDays(bar.barDate, eventDate)
    if (d !== null && Math.abs(d) < bestDist) {
      bestDist = Math.abs(d)
      best = bar
    }
  }
  return best
}

function nearestSplitRatio(priceRatio: number): { num: number; den: number; factor: number } | null {
  // For a 2:1 forward split, newPrice / oldPrice ≈ 0.5 -> factor ≈ 2.0
  if (!Number.isFinite(priceRatio) || priceRatio <= 0) return null
  const impliedFactor = 1 / priceRatio
  let best: { num: number; den: number; factor: number } | null = null
  let bestRelErr = 0.18
  for (const candidate of COMMON_SPLIT_RATIOS) {
    const relErr = Math.abs(impliedFactor - candidate.factor) / candidate.factor
    if (relErr < bestRelErr) {
      bestRelErr = relErr
      best = candidate
    }
  }
  return best
}

function roundPct(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

function buildEmptyRuleCounts(): Record<ContradictionRuleCode, number> {
  return {
    amount_formula_mismatch: 0,
    price_vs_ohlcv_outlier: 0,
    split_unadjusted_ledger_jump: 0,
    broad_and_near_duplicates: 0,
    chronological_oversell_or_same_day_order: 0,
    intermediate_negative_cash: 0,
    orphan_or_dangling_records: 0,
    missing_or_stale_tx_fx: 0,
    abnormal_fee_or_tax_ratio: 0,
    credit_card_statement_drift: 0,
    snapshot_vs_replay_drift: 0,
    reconciliation_lock_breach: 0
  }
}

// ---------------------------------------------------------------------------
// Core 12-Rule Contradiction Auditor
// ---------------------------------------------------------------------------

export function auditLedgerContradictions(input: ContradictionAuditInput): ContradictionAuditReport {
  const auditedAt = input.nowIso ?? `${input.asOfDate}T00:00:00.000Z`
  const enabledRules = new Set<ContradictionRuleCode>(
    input.rulesFilter && input.rulesFilter.length > 0
      ? input.rulesFilter
      : CONTRADICTION_RULE_CODES
  )

  const assetById = new Map<string, AssetRecord>(input.assets.map((a) => [a.id, a]))
  const accountById = new Map<string, AccountRecord>(input.accounts.map((a) => [a.id, a]))
  const fxMap = new Map<string, FxRateRecord>((input.fxRates ?? []).map((f) => [f.pair, f]))
  const quoteByAssetId = new Map<string, QuoteCacheRecord>(
    (input.quotes ?? []).map((q) => [q.assetId, q])
  )

  const sortedEvents = sortEventsChrono(input.events)
  const reversedIds = collectReversedEventIds(sortedEvents)
  const activeEvents = sortedEvents.filter(
    (e) => e.event.eventType !== 'REVERSAL' && !reversedIds.has(e.event.id)
  )

  const findings: ContradictionFinding[] = []
  const seenFindingIds = new Set<string>()
  const pushFinding = (finding: ContradictionFinding): void => {
    if (seenFindingIds.has(finding.id)) return
    seenFindingIds.add(finding.id)
    findings.push(finding)
  }

  // -------------------------------------------------------------------------
  // Rule 1: amount_formula_mismatch
  // -------------------------------------------------------------------------
  if (enabledRules.has('amount_formula_mismatch')) {
    for (const item of activeEvents) {
      if (item.event.eventType !== 'BUY' && item.event.eventType !== 'SELL') continue
      for (const pos of item.positionEntries) {
        if (pos.pendingStatus === 'cancelled') continue
        const absQty = Math.abs(pos.quantityDeltaScaled)
        if (absQty <= 0 || pos.unitPriceScaled <= 0 || pos.grossAmountMinor <= 0) continue

        let expectedGross: number
        try {
          expectedGross = calcGrossMinor(absQty, pos.unitPriceScaled, pos.currency)
        } catch {
          continue
        }
        if (expectedGross <= 0) continue

        const diffGross = Math.abs(pos.grossAmountMinor - expectedGross)
        const expectedPlusFeeTax = expectedGross + pos.feeMinor + pos.taxMinor
        const expectedMinusFeeTax = Math.max(0, expectedGross - pos.feeMinor - pos.taxMinor)
        const minDiff = Math.min(
          diffGross,
          Math.abs(pos.grossAmountMinor - expectedPlusFeeTax),
          Math.abs(pos.grossAmountMinor - expectedMinusFeeTax)
        )
        const tolerance = Math.max(100, Math.round(expectedGross * 0.015))
        if (minDiff <= tolerance) continue

        const ratio = pos.grossAmountMinor / expectedGross
        const is100xScale =
          (ratio >= 80 && ratio <= 125) || (ratio >= 0.008 && ratio <= 0.0125)
        const is10xScale =
          !is100xScale && ((ratio >= 8 && ratio <= 12.5) || (ratio >= 0.08 && ratio <= 0.125))
        const deviationPct = roundPct((diffGross / expectedGross) * 100)
        const asset = assetById.get(pos.assetId)
        const symLabel = asset?.symbol ?? pos.assetId

        pushFinding({
          id: makeFindingId('amount_formula_mismatch', [item.event.id, pos.id]),
          ruleCode: 'amount_formula_mismatch',
          severity: is100xScale || deviationPct >= 25 ? 'error' : 'warn',
          titleZh: is100xScale
            ? `疑似 100 倍单位/元角分录入错误 (${symLabel})`
            : `成交金额与「数量 × 单价」不一致 (${symLabel})`,
          titleEn: is100xScale
            ? `Suspected 100x unit/scale entry mismatch (${symLabel})`
            : `Trade amount does not match quantity × unit price (${symLabel})`,
          plainExplanationZh: is100xScale
            ? `这笔 ${item.event.eventDate} 的 ${symLabel} 记录中，总金额与「数量 × 单价」相差约 ${roundPct(ratio)} 倍，很可能是手数/股数或元/分单位多打或少打了两位小数。`
            : `这笔 ${item.event.eventDate} 的 ${symLabel} 记录中，填报的总金额与「数量 × 单价」偏差达到 ${deviationPct}%，会导致持仓成本和收益率计算失真。`,
          plainExplanationEn: is100xScale
            ? `On ${item.event.eventDate} for ${symLabel}, the recorded trade total differs from quantity × unit price by ~${roundPct(ratio)}x — likely a lot-vs-share or cents-vs-dollars decimal shift.`
            : `On ${item.event.eventDate} for ${symLabel}, the recorded trade total diverges from quantity × unit price by ${deviationPct}%, which distorts cost basis and returns.`,
          eventIds: [item.event.id],
          assetId: pos.assetId,
          accountId: pos.accountId,
          symbol: asset?.symbol,
          market: asset?.market,
          eventDate: item.event.eventDate,
          evidence: {
            expectedGrossMinor: expectedGross,
            recordedGrossMinor: pos.grossAmountMinor,
            feeMinor: pos.feeMinor,
            taxMinor: pos.taxMinor,
            quantityScaled: absQty,
            unitPriceScaled: pos.unitPriceScaled,
            currency: pos.currency,
            ratio: roundPct(ratio),
            deviationPct,
            suspectedScaleError: is100xScale ? '100x' : is10xScale ? '10x' : 'none'
          },
          repairSuggestion: {
            action: 'edit_ledger_event',
            dryRunSupported: true,
            params: {
              eventId: item.event.id,
              amountMinor: expectedGross
            }
          }
        })
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 2: price_vs_ohlcv_outlier
  // -------------------------------------------------------------------------
  if (enabledRules.has('price_vs_ohlcv_outlier')) {
    const tradesByAsset = new Map<
      string,
      Array<{ eventId: string; eventDate: string; unitPriceScaled: number; accountId: string }>
    >()
    const splitDatesByAsset = new Map<string, Set<string>>()
    for (const item of activeEvents) {
      if (item.event.eventType === 'SPLIT') {
        for (const pos of item.positionEntries) {
          const set = splitDatesByAsset.get(pos.assetId) ?? new Set<string>()
          set.add(item.event.eventDate)
          splitDatesByAsset.set(pos.assetId, set)
        }
      }
    }

    for (const item of activeEvents) {
      if (item.event.eventType !== 'BUY' && item.event.eventType !== 'SELL') continue
      for (const pos of item.positionEntries) {
        if (pos.pendingStatus === 'cancelled' || pos.unitPriceScaled <= 0) continue
        const asset = assetById.get(pos.assetId)
        const bars = lookupOhlcvBars(input.ohlcvBySymbol, asset)
        const unitPrice = pos.unitPriceScaled / PRICE_SCALE
        const bar = bars ? findBarForDate(bars, item.event.eventDate) : null

        if (bar && bar.low > 0 && bar.high > 0) {
          const lowBound = bar.low * 0.85
          const highBound = bar.high * 1.15
          if (unitPrice < lowBound || unitPrice > highBound) {
            const refPrice = unitPrice < lowBound ? bar.low : bar.high
            const deviationPct = roundPct((Math.abs(unitPrice - refPrice) / refPrice) * 100)
            const symLabel = asset?.symbol ?? pos.assetId
            pushFinding({
              id: makeFindingId('price_vs_ohlcv_outlier', [item.event.id, pos.id]),
              ruleCode: 'price_vs_ohlcv_outlier',
              severity: deviationPct >= 30 ? 'error' : 'warn',
              titleZh: `成交价偏离当日历史行情区间 (${symLabel})`,
              titleEn: `Trade price outside historical OHLCV range (${symLabel})`,
              plainExplanationZh: `这笔 ${item.event.eventDate} 的 ${symLabel} 成交单价偏离当日历史行情高低区间 ${deviationPct}%，可能是小数点录错、币种填错或未按复权口径核对。`,
              plainExplanationEn: `The ${item.event.eventDate} trade price for ${symLabel} falls ${deviationPct}% outside that session's historical high-low range — check for a decimal typo, currency mix-up, or unadjusted split price.`,
              eventIds: [item.event.id],
              assetId: pos.assetId,
              accountId: pos.accountId,
              symbol: asset?.symbol,
              market: asset?.market,
              eventDate: item.event.eventDate,
              evidence: {
                mode: 'ohlcv',
                barDate: bar.barDate,
                unitPriceScaled: pos.unitPriceScaled,
                barLowScaled: Math.round(bar.low * PRICE_SCALE),
                barHighScaled: Math.round(bar.high * PRICE_SCALE),
                deviationPct
              },
              repairSuggestion: {
                action: 'edit_ledger_event',
                dryRunSupported: true,
                params: {
                  eventId: item.event.id,
                  unitPriceScaled: Math.round(bar.close * PRICE_SCALE)
                }
              }
            })
            continue
          }
        }

        const list = tradesByAsset.get(pos.assetId) ?? []
        list.push({
          eventId: item.event.id,
          eventDate: item.event.eventDate,
          unitPriceScaled: pos.unitPriceScaled,
          accountId: pos.accountId
        })
        tradesByAsset.set(pos.assetId, list)
      }
    }

    // Fallback check vs adjacent trades within 30 days when no OHLCV bar flagged it
    for (const [assetId, list] of tradesByAsset.entries()) {
      if (list.length < 2) continue
      const asset = assetById.get(assetId)
      const splitDates = splitDatesByAsset.get(assetId)
      for (let i = 1; i < list.length; i += 1) {
        const prev = list[i - 1]
        const curr = list[i]
        const dayGap = diffCalendarDays(prev.eventDate, curr.eventDate)
        if (dayGap === null || dayGap > 30) continue
        const hasSplitBetween =
          splitDates &&
          Array.from(splitDates).some((d) => d >= prev.eventDate && d <= curr.eventDate)
        if (hasSplitBetween) continue
        const ratio = curr.unitPriceScaled / prev.unitPriceScaled
        if (ratio >= 3 || ratio <= 1 / 3) {
          // If it looks like a clean split ratio and split rule is enabled, still flag price jump if within 30d
          const symLabel = asset?.symbol ?? assetId
          const deviationPct = roundPct(Math.abs(ratio - 1) * 100)
          pushFinding({
            id: makeFindingId('price_vs_ohlcv_outlier', [prev.eventId, curr.eventId]),
            ruleCode: 'price_vs_ohlcv_outlier',
            severity: 'warn',
            titleZh: `相邻成交单价出现异常跳变 (${symLabel})`,
            titleEn: `Extreme price outlier vs adjacent trade (${symLabel})`,
            plainExplanationZh: `${symLabel} 在 ${prev.eventDate} 与 ${curr.eventDate} 两笔相邻交易之间的单价变化达到 ${roundPct(ratio)} 倍，请核对是否录错了单价或漏记拆合股。`,
            plainExplanationEn: `Consecutive trades for ${symLabel} on ${prev.eventDate} and ${curr.eventDate} jump by ${roundPct(ratio)}x in unit price — verify for an entry typo or missing split.`,
            eventIds: [prev.eventId, curr.eventId],
            assetId,
            accountId: curr.accountId,
            symbol: asset?.symbol,
            market: asset?.market,
            eventDate: curr.eventDate,
            evidence: {
              mode: 'adjacent_trade',
              prevDate: prev.eventDate,
              currDate: curr.eventDate,
              dayGap,
              priceRatio: roundPct(ratio),
              deviationPct
            },
            repairSuggestion: {
              action: 'review_manually',
              dryRunSupported: false,
              params: { eventIds: [prev.eventId, curr.eventId] }
            }
          })
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 3: split_unadjusted_ledger_jump
  // -------------------------------------------------------------------------
  if (enabledRules.has('split_unadjusted_ledger_jump')) {
    const tradesByAsset = new Map<
      string,
      Array<{
        eventId: string
        eventDate: string
        unitPriceScaled: number
        qtyScaled: number
        accountId: string
      }>
    >()
    const splitDatesByAsset = new Map<string, string[]>()

    for (const item of activeEvents) {
      if (item.event.eventType === 'SPLIT') {
        for (const pos of item.positionEntries) {
          const list = splitDatesByAsset.get(pos.assetId) ?? []
          list.push(item.event.eventDate)
          splitDatesByAsset.set(pos.assetId, list)
        }
        continue
      }
      if (
        item.event.eventType !== 'BUY' &&
        item.event.eventType !== 'SELL' &&
        item.event.eventType !== 'OPENING_POSITION'
      ) {
        continue
      }
      for (const pos of item.positionEntries) {
        if (pos.pendingStatus === 'cancelled' || pos.unitPriceScaled <= 0) continue
        const absQty = Math.abs(pos.quantityDeltaScaled)
        if (absQty <= 0) continue
        const list = tradesByAsset.get(pos.assetId) ?? []
        list.push({
          eventId: item.event.id,
          eventDate: item.event.eventDate,
          unitPriceScaled: pos.unitPriceScaled,
          qtyScaled: absQty,
          accountId: pos.accountId
        })
        tradesByAsset.set(pos.assetId, list)
      }
    }

    for (const [assetId, list] of tradesByAsset.entries()) {
      if (list.length < 2) continue
      const asset = assetById.get(assetId)
      const splitDates = splitDatesByAsset.get(assetId) ?? []

      for (let i = 1; i < list.length; i += 1) {
        const prev = list[i - 1]
        const curr = list[i]
        if (curr.eventDate <= prev.eventDate) continue
        const coveredBySplit = splitDates.some((d) => d > prev.eventDate && d <= curr.eventDate)
        if (coveredBySplit) continue

        const priceRatio = curr.unitPriceScaled / prev.unitPriceScaled
        if (priceRatio > 0.55 && priceRatio < 1.9) continue

        const suggested = nearestSplitRatio(priceRatio)
        if (!suggested) continue

        const qtyRatio = curr.qtyScaled / prev.qtyScaled
        const symLabel = asset?.symbol ?? assetId
        const ratioLabel = `${suggested.num}:${suggested.den}`

        pushFinding({
          id: makeFindingId('split_unadjusted_ledger_jump', [assetId, prev.eventId, curr.eventId]),
          ruleCode: 'split_unadjusted_ledger_jump',
          severity: 'warn',
          titleZh: `疑似漏记拆股/合股导致价格断层 (${symLabel})`,
          titleEn: `Suspected unadjusted stock split jump (${symLabel})`,
          plainExplanationZh: `${symLabel} 在 ${prev.eventDate} 之后到 ${curr.eventDate} 期间，成交单价突变至原来的 ${roundPct(priceRatio * 100)}%，非常符合 ${ratioLabel} 拆股/合股特征，但账本中缺少对应的拆合股记录。`,
          plainExplanationEn: `Between ${prev.eventDate} and ${curr.eventDate}, ${symLabel}'s trade price shifted to ${roundPct(priceRatio * 100)}% of its prior level (matching a ${ratioLabel} split) with no SPLIT corporate action recorded.`,
          eventIds: [prev.eventId, curr.eventId],
          assetId,
          accountId: curr.accountId,
          symbol: asset?.symbol,
          market: asset?.market,
          eventDate: curr.eventDate,
          evidence: {
            prevDate: prev.eventDate,
            currDate: curr.eventDate,
            priceRatio: roundPct(priceRatio),
            qtyRatio: roundPct(qtyRatio),
            suggestedNumerator: suggested.num,
            suggestedDenominator: suggested.den
          },
          repairSuggestion: {
            action: 'apply_stock_split',
            dryRunSupported: true,
            params: {
              assetId,
              splitDate: curr.eventDate,
              numerator: suggested.num,
              denominator: suggested.den
            }
          }
        })
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 4: broad_and_near_duplicates
  // -------------------------------------------------------------------------
  if (enabledRules.has('broad_and_near_duplicates')) {
    interface DupSample {
      eventId: string
      eventType: string
      eventDate: string
      accountId: string
      assetId: string
      currency: string
      absQty: number
      absAmount: number
      symbol?: string
      market?: Market
    }

    const samples: DupSample[] = []
    for (const item of activeEvents) {
      if (!DUPLICATE_TARGET_TYPES.has(item.event.eventType)) continue
      const pos = item.positionEntries[0]
      const cash = item.cashEntries[0]
      if (!pos && !cash) continue
      const assetId = pos?.assetId ?? 'CASH'
      const accountId = pos?.accountId ?? cash?.accountId ?? ''
      const currency = pos?.currency ?? cash?.currency ?? input.baseCurrency
      const absQty = pos ? Math.abs(pos.quantityDeltaScaled) : 0
      const absAmount = pos ? Math.abs(pos.grossAmountMinor) : Math.abs(cash?.amountDeltaMinor ?? 0)
      const asset = pos ? assetById.get(pos.assetId) : undefined
      samples.push({
        eventId: item.event.id,
        eventType: item.event.eventType,
        eventDate: item.event.eventDate,
        accountId,
        assetId,
        currency,
        absQty,
        absAmount,
        symbol: asset?.symbol,
        market: asset?.market
      })
    }

    const exactPairs = new Set<string>()
    for (let i = 0; i < samples.length; i += 1) {
      for (let j = i + 1; j < samples.length; j += 1) {
        const a = samples[i]
        const b = samples[j]
        if (
          a.eventType !== b.eventType ||
          a.accountId !== b.accountId ||
          a.assetId !== b.assetId ||
          a.currency !== b.currency
        ) {
          continue
        }
        const dayGap = diffCalendarDays(a.eventDate, b.eventDate)
        if (dayGap === null || Math.abs(dayGap) > 1) continue

        const isExact =
          dayGap === 0 && a.absQty === b.absQty && a.absAmount === b.absAmount
        const maxAmt = Math.max(a.absAmount, b.absAmount, 1)
        const maxQty = Math.max(a.absQty, b.absQty, 1)
        const amtDiffPct = Math.abs(a.absAmount - b.absAmount) / maxAmt
        const qtyDiffPct =
          a.absQty === 0 && b.absQty === 0 ? 0 : Math.abs(a.absQty - b.absQty) / maxQty
        const isNear = !isExact && amtDiffPct <= 0.02 && qtyDiffPct <= 0.02

        if (!isExact && !isNear) continue
        const pairKey = `${a.eventId}|${b.eventId}`
        if (exactPairs.has(pairKey)) continue
        exactPairs.add(pairKey)

        const label = a.symbol ?? a.eventType
        pushFinding({
          id: makeFindingId('broad_and_near_duplicates', [a.eventId, b.eventId]),
          ruleCode: 'broad_and_near_duplicates',
          severity: isExact ? 'error' : 'warn',
          titleZh: isExact
            ? `发现完全重复的账本记录 (${label})`
            : `发现疑似相近重复记录 (${label})`,
          titleEn: isExact
            ? `Exact duplicate ledger record detected (${label})`
            : `Near-duplicate ledger record within ±1 day (${label})`,
          plainExplanationZh: isExact
            ? `${a.eventDate} 存在两条日期、类型、数量和金额完全一致的 ${label} 记录，通常是重复导入或手滑多记了一次，建议冲正多余的一条。`
            : `${a.eventDate} 与 ${b.eventDate} 存在两条间隔不超过 1 天且金额/数量几乎相同的 ${label} 记录，请核对是否来自同一笔真实交易。`,
          plainExplanationEn: isExact
            ? `Two identical ${label} ${a.eventType} entries exist on ${a.eventDate} with the exact same quantity and amount — likely a duplicate import or double entry.`
            : `Two ${label} ${a.eventType} entries within ±1 day (${a.eventDate} / ${b.eventDate}) have nearly identical quantity and amount — confirm whether one is redundant.`,
          eventIds: [a.eventId, b.eventId],
          assetId: a.assetId !== 'CASH' ? a.assetId : undefined,
          accountId: a.accountId || undefined,
          symbol: a.symbol,
          market: a.market,
          eventDate: b.eventDate,
          evidence: {
            duplicateKind: isExact ? 'exact' : 'near',
            eventType: a.eventType,
            dayGap: Math.abs(dayGap),
            amountDiffPct: roundPct(amtDiffPct * 100),
            quantityDiffPct: roundPct(qtyDiffPct * 100)
          },
          repairSuggestion: {
            action: 'reverse_ledger_event',
            dryRunSupported: true,
            params: {
              eventId: b.eventId,
              reason: isExact ? 'Duplicate ledger event cleanup' : 'Near-duplicate review reversal'
            }
          }
        })
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 5: chronological_oversell_or_same_day_order
  // -------------------------------------------------------------------------
  if (enabledRules.has('chronological_oversell_or_same_day_order')) {
    interface PosStep {
      eventId: string
      eventType: string
      eventDate: string
      seqInDay: number
      assetId: string
      accountId: string
      qtyDeltaScaled: number
      splitRatioMicros?: number | null
    }
    const stepsByAsset = new Map<string, PosStep[]>()
    for (const item of activeEvents) {
      for (const pos of item.positionEntries) {
        if (pos.pendingStatus !== 'settled') continue
        const list = stepsByAsset.get(pos.assetId) ?? []
        list.push({
          eventId: item.event.id,
          eventType: item.event.eventType,
          eventDate: item.event.eventDate,
          seqInDay: item.event.seqInDay,
          assetId: pos.assetId,
          accountId: pos.accountId,
          qtyDeltaScaled: pos.quantityDeltaScaled,
          splitRatioMicros: pos.splitRatioMicros
        })
        stepsByAsset.set(pos.assetId, list)
      }
    }

    for (const [assetId, steps] of stepsByAsset.entries()) {
      const asset = assetById.get(assetId)
      const symLabel = asset?.symbol ?? assetId
      let runningQty = 0n

      for (let i = 0; i < steps.length; i += 1) {
        const st = steps[i]
        if (st.eventType === 'SPLIT' && st.splitRatioMicros && st.splitRatioMicros > 0) {
          runningQty = mulDivHalfEven(runningQty, BigInt(st.splitRatioMicros), FX_SCALE_BIGINT)
          continue
        }
        const nextQty = runningQty + BigInt(st.qtyDeltaScaled)
        if (nextQty < 0n && st.qtyDeltaScaled < 0) {
          // Check if a same-day supply (BUY/OPENING_POSITION/DRIP/TRANSFER_INTERNAL) appears AFTER this SELL
          let sameDayLaterSupply = 0n
          const sameDaySupplyIds: string[] = []
          for (let k = i + 1; k < steps.length; k += 1) {
            if (steps[k].eventDate !== st.eventDate) break
            if (steps[k].qtyDeltaScaled > 0) {
              sameDayLaterSupply += BigInt(steps[k].qtyDeltaScaled)
              sameDaySupplyIds.push(steps[k].eventId)
            }
          }
          const isSameDayOrderIssue = sameDaySupplyIds.length > 0 && nextQty + sameDayLaterSupply >= 0n
          pushFinding({
            id: makeFindingId('chronological_oversell_or_same_day_order', [assetId, st.eventId]),
            ruleCode: 'chronological_oversell_or_same_day_order',
            severity: isSameDayOrderIssue ? 'warn' : 'error',
            titleZh: isSameDayOrderIssue
              ? `同日买卖顺序颠倒 (${symLabel})`
              : `历史时间轴出现超卖/负持仓 (${symLabel})`,
            titleEn: isSameDayOrderIssue
              ? `Same-day SELL sequenced before BUY (${symLabel})`
              : `Chronological oversell detected (${symLabel})`,
            plainExplanationZh: isSameDayOrderIssue
              ? `${st.eventDate} 当天 ${symLabel} 的卖出记录排在了买入之前，导致盘中一度出现负持仓；调整同日先后顺序即可恢复正常。`
              : `截至 ${st.eventDate}，${symLabel} 按时间顺序累计卖出超过了当时已记录的持仓数量，通常是漏记了更早的期初持仓、买入或拆股记录。`,
            plainExplanationEn: isSameDayOrderIssue
              ? `On ${st.eventDate}, a SELL of ${symLabel} is sequenced ahead of a same-day BUY; reordering the intraday sequence resolves the temporary negative position.`
              : `On ${st.eventDate}, cumulative sales of ${symLabel} exceed recorded holdings at that point in time — typically due to a missing earlier buy, opening position, or split.`,
            eventIds: isSameDayOrderIssue ? [st.eventId, ...sameDaySupplyIds] : [st.eventId],
            assetId,
            accountId: st.accountId,
            symbol: asset?.symbol,
            market: asset?.market,
            eventDate: st.eventDate,
            evidence: {
              kind: isSameDayOrderIssue ? 'same_day_order' : 'intermediate_oversell',
              eventDate: st.eventDate,
              seqInDay: st.seqInDay,
              shortfallQtyRatioPct:
                st.qtyDeltaScaled !== 0
                  ? roundPct((Number(-nextQty) / Math.abs(st.qtyDeltaScaled)) * 100)
                  : 100,
              deficitQtyScaled: toSafeNumber(-nextQty, 'oversellDeficit')
            },
            repairSuggestion: {
              action: 'review_manually',
              dryRunSupported: false,
              params: {
                eventId: st.eventId,
                assetId,
                kind: isSameDayOrderIssue ? 'reorder_same_day' : 'add_missing_opening_or_buy'
              }
            }
          })
        }
        runningQty = nextQty
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 6: intermediate_negative_cash
  // -------------------------------------------------------------------------
  if (enabledRules.has('intermediate_negative_cash')) {
    const runningCash = new Map<string, number>()
    const accountsWithCashEntries = new Set<string>()
    for (const item of activeEvents) {
      for (const ce of item.cashEntries) {
        accountsWithCashEntries.add(ce.accountId)
      }
    }

    const negativeFlagged = new Set<string>()
    for (const item of activeEvents) {
      for (const ce of item.cashEntries) {
        const account = accountById.get(ce.accountId)
        if (account && !NON_CREDIT_TYPES.has(account.accountType)) continue
        const key = `${ce.accountId}:${ce.currency}`
        const nextBal = (runningCash.get(key) ?? 0) + ce.amountDeltaMinor
        runningCash.set(key, nextBal)

        if (nextBal < -100 && !negativeFlagged.has(`${key}:${item.event.eventDate}`)) {
          negativeFlagged.add(`${key}:${item.event.eventDate}`)
          pushFinding({
            id: makeFindingId('intermediate_negative_cash', [ce.accountId, ce.currency, item.event.id]),
            ruleCode: 'intermediate_negative_cash',
            severity: 'warn',
            titleZh: `历史日期现金余额跌破零 (${ce.currency})`,
            titleEn: `Intermediate negative cash balance (${ce.currency})`,
            plainExplanationZh: `非信用账户在 ${item.event.eventDate} 发生这笔流水后，${ce.currency} 现金余额短暂变为负数，通常是因为漏记了一笔入金或转账记录。`,
            plainExplanationEn: `A non-credit account dipped into a negative ${ce.currency} cash balance on ${item.event.eventDate} — usually caused by a missing earlier deposit or transfer.`,
            eventIds: [item.event.id],
            accountId: ce.accountId,
            eventDate: item.event.eventDate,
            evidence: {
              kind: 'negative_cash_spike',
              currency: ce.currency,
              runningBalanceMinor: nextBal,
              eventDeltaMinor: ce.amountDeltaMinor
            },
            repairSuggestion: {
              action: 'review_manually',
              dryRunSupported: false,
              params: {
                accountId: ce.accountId,
                currency: ce.currency,
                eventDate: item.event.eventDate
              }
            }
          })
        }
      }

      // Check BUY/SELL missing expected cash leg on accounts that track cash
      if (
        (item.event.eventType === 'BUY' || item.event.eventType === 'SELL') &&
        item.positionEntries.length > 0 &&
        item.cashEntries.length === 0
      ) {
        const pos = item.positionEntries[0]
        const account = accountById.get(pos.accountId)
        if (
          pos.pendingStatus === 'settled' &&
          pos.grossAmountMinor > 0 &&
          account &&
          account.isLiquidCash &&
          NON_CREDIT_TYPES.has(account.accountType) &&
          accountsWithCashEntries.has(account.id)
        ) {
          const asset = assetById.get(pos.assetId)
          const symLabel = asset?.symbol ?? pos.assetId
          pushFinding({
            id: makeFindingId('intermediate_negative_cash', ['missing_cash_leg', item.event.id]),
            ruleCode: 'intermediate_negative_cash',
            severity: 'info',
            titleZh: `交易缺少对应的现金结算分录 (${symLabel})`,
            titleEn: `Trade missing expected cash settlement leg (${symLabel})`,
            plainExplanationZh: `${item.event.eventDate} 这笔 ${symLabel} 交易所在账户启用了现金追踪，但该交易未关联扣款/回款现金分录，可能导致账户现金偏高或偏低。`,
            plainExplanationEn: `The ${item.event.eventDate} ${item.event.eventType} for ${symLabel} belongs to a cash-tracked account but has no cash settlement leg, which can skew cash balances.`,
            eventIds: [item.event.id],
            assetId: pos.assetId,
            accountId: pos.accountId,
            symbol: asset?.symbol,
            market: asset?.market,
            eventDate: item.event.eventDate,
            evidence: {
              kind: 'missing_cash_leg',
              eventType: item.event.eventType,
              currency: pos.currency
            },
            repairSuggestion: {
              action: 'review_manually',
              dryRunSupported: false,
              params: { eventId: item.event.id }
            }
          })
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 7: orphan_or_dangling_records
  // -------------------------------------------------------------------------
  if (enabledRules.has('orphan_or_dangling_records')) {
    const eventById = new Map(sortedEvents.map((e) => [e.event.id, e]))
    const reversalsByTarget = new Map<string, string[]>()

    for (const item of sortedEvents) {
      const ev = item.event
      // 7a. Orphan events with zero position + cash + checkpoint + calibration entries
      if (
        ev.eventType !== 'REVERSAL' &&
        ev.eventType !== 'CALIBRATION' &&
        ev.eventType !== 'VALUATION' &&
        ev.eventType !== 'REPAYMENT' &&
        item.positionEntries.length === 0 &&
        item.cashEntries.length === 0 &&
        (item.cashCheckpoints?.length ?? 0) === 0 &&
        (item.calibrationEntries?.length ?? 0) === 0
      ) {
        pushFinding({
          id: makeFindingId('orphan_or_dangling_records', ['orphan_event', ev.id]),
          ruleCode: 'orphan_or_dangling_records',
          severity: 'warn',
          titleZh: `发现空壳孤立事件 (${ev.eventType})`,
          titleEn: `Orphan ledger event with zero entries (${ev.eventType})`,
          plainExplanationZh: `${ev.eventDate} 的一条 ${ev.eventType} 记录下没有任何持仓或现金分录，属于残余空壳记录，建议清理或核对。`,
          plainExplanationEn: `A ${ev.eventType} event on ${ev.eventDate} contains zero position and cash entries and has no accounting effect.`,
          eventIds: [ev.id],
          eventDate: ev.eventDate,
          evidence: { kind: 'empty_event', eventType: ev.eventType },
          repairSuggestion: {
            action: 'reverse_ledger_event',
            dryRunSupported: true,
            params: { eventId: ev.id, reason: 'Clean up orphan ledger event' }
          }
        })
      }

      // 7b. Dangling or duplicate REVERSAL target
      if (ev.eventType === 'REVERSAL') {
        const targetId = ev.reversesEventId
        if (!targetId || !eventById.has(targetId)) {
          pushFinding({
            id: makeFindingId('orphan_or_dangling_records', ['dangling_reversal', ev.id]),
            ruleCode: 'orphan_or_dangling_records',
            severity: 'error',
            titleZh: '冲正记录指向不存在的原交易',
            titleEn: 'REVERSAL points to missing target event',
            plainExplanationZh: `${ev.eventDate} 的一条冲正记录找不到对应的原始交易，可能原记录已被删除或数据损坏。`,
            plainExplanationEn: `A REVERSAL event on ${ev.eventDate} references a missing original event ID.`,
            eventIds: [ev.id],
            eventDate: ev.eventDate,
            evidence: { kind: 'dangling_reversal', missingTargetId: targetId ?? null },
            repairSuggestion: {
              action: 'review_manually',
              dryRunSupported: false,
              params: { eventId: ev.id }
            }
          })
        } else {
          const list = reversalsByTarget.get(targetId) ?? []
          list.push(ev.id)
          reversalsByTarget.set(targetId, list)
        }
      }

      // 7c. FUND_SUBSCRIBE_PENDING stuck > 7 trading days
      if (!reversedIds.has(ev.id)) {
        const pendingPos = item.positionEntries.find((p) => p.pendingStatus === 'pending_confirm')
        if (ev.eventType === 'FUND_SUBSCRIBE_PENDING' || pendingPos) {
          const tradingDaysElapsed = countWeekdaysBetween(ev.eventDate, input.asOfDate)
          if (tradingDaysElapsed > 7) {
            const asset = pendingPos ? assetById.get(pendingPos.assetId) : undefined
            const symLabel = asset?.symbol ?? pendingPos?.assetId ?? 'FUND'
            pushFinding({
              id: makeFindingId('orphan_or_dangling_records', ['stuck_pending_fund', ev.id]),
              ruleCode: 'orphan_or_dangling_records',
              severity: 'warn',
              titleZh: `在途基金申购长期未确认 (${symLabel})`,
              titleEn: `Pending fund subscription stuck > 7 trading days (${symLabel})`,
              plainExplanationZh: `${ev.eventDate} 发起的 ${symLabel} 基金申购已超过 ${tradingDaysElapsed} 个交易日仍处于「待确认」状态，期间不会计入正式持仓收益，建议按官方净值确认或取消。`,
              plainExplanationEn: `A pending fund subscription for ${symLabel} from ${ev.eventDate} has remained unconfirmed for ${tradingDaysElapsed} trading days — confirm with official NAV or cancel.`,
              eventIds: [ev.id],
              assetId: pendingPos?.assetId,
              accountId: pendingPos?.accountId,
              symbol: asset?.symbol,
              market: asset?.market,
              eventDate: ev.eventDate,
              evidence: {
                kind: 'stuck_pending_fund',
                tradingDaysElapsed,
                pendingEventDate: ev.eventDate
              },
              repairSuggestion: {
                action: 'confirm_pending_fund',
                dryRunSupported: false,
                params: { pendingEventId: ev.id }
              }
            })
          }
        }
      }
    }

    for (const [targetId, revIds] of reversalsByTarget.entries()) {
      if (revIds.length <= 1) continue
      pushFinding({
        id: makeFindingId('orphan_or_dangling_records', ['double_reversal', targetId]),
        ruleCode: 'orphan_or_dangling_records',
        severity: 'error',
        titleZh: '同一笔交易被重复冲正',
        titleEn: 'Event reversed more than once',
        plainExplanationZh: `同一笔原始交易关联了 ${revIds.length} 条冲正记录，这会导致持仓或现金被重复抵消。`,
        plainExplanationEn: `The same original event is referenced by ${revIds.length} REVERSAL records, which can double-reverse balances.`,
        eventIds: [targetId, ...revIds],
        evidence: { kind: 'double_reversal', reversalCount: revIds.length },
        repairSuggestion: {
          action: 'review_manually',
          dryRunSupported: false,
          params: { targetEventId: targetId, reversalEventIds: revIds }
        }
      })
    }

    // 7d. Duplicate active assets for same (accountId, canonical instrument)
    const activeAssetsByCanon = new Map<string, AssetRecord[]>()
    for (const asset of input.assets) {
      if (asset.archived) continue
      const ident = normalizeInstrumentIdentity({ symbol: asset.symbol, market: asset.market })
      const key = `${asset.accountId}::${ident.identityKey}`
      const list = activeAssetsByCanon.get(key) ?? []
      list.push(asset)
      activeAssetsByCanon.set(key, list)
    }
    for (const group of activeAssetsByCanon.values()) {
      if (group.length <= 1) continue
      const primary = group[0]
      pushFinding({
        id: makeFindingId('orphan_or_dangling_records', ['dup_asset', primary.accountId, primary.symbol]),
        ruleCode: 'orphan_or_dangling_records',
        severity: 'warn',
        titleZh: `同一账户存在重复标的资产 (${primary.symbol})`,
        titleEn: `Duplicate active assets for same account & instrument (${primary.symbol})`,
        plainExplanationZh: `同一账户下存在 ${group.length} 个指向同一标的 ${primary.symbol} 的活跃资产条目，会分散持仓成本与收益统计。`,
        plainExplanationEn: `Found ${group.length} active asset records for ${primary.symbol} in the same account, splitting cost basis and analytics.`,
        eventIds: [],
        assetId: primary.id,
        accountId: primary.accountId,
        symbol: primary.symbol,
        market: primary.market,
        evidence: {
          kind: 'duplicate_account_asset',
          duplicateAssetIds: group.map((g) => g.id),
          count: group.length
        },
        repairSuggestion: {
          action: 'review_manually',
          dryRunSupported: false,
          params: { assetIds: group.map((g) => g.id) }
        }
      })
    }
  }

  // -------------------------------------------------------------------------
  // Rule 8: missing_or_stale_tx_fx
  // -------------------------------------------------------------------------
  if (enabledRules.has('missing_or_stale_tx_fx')) {
    for (const item of activeEvents) {
      for (const pos of item.positionEntries) {
        if (pos.pendingStatus === 'cancelled' || pos.currency === input.baseCurrency) continue
        const refFx = resolveFxRateMicros(pos.currency, input.baseCurrency, fxMap)
        const isUnconvertedPlaceholder =
          pos.txFxRateMicros === FX_SCALE &&
          (pos.baseAmountMinor === 0 ||
            (refFx !== null && Math.abs(refFx - FX_SCALE) / FX_SCALE > 0.15))
        const fxDeviationRatio =
          refFx !== null && refFx > 0 && pos.txFxRateMicros > 0
            ? pos.txFxRateMicros / refFx
            : null
        const isExtremeDeviation =
          !isUnconvertedPlaceholder &&
          fxDeviationRatio !== null &&
          (fxDeviationRatio > 1.4 || fxDeviationRatio < 0.6)

        if (!isUnconvertedPlaceholder && !isExtremeDeviation) continue
        const asset = assetById.get(pos.assetId)
        const symLabel = asset?.symbol ?? pos.assetId
        const pair = `${pos.currency}/${input.baseCurrency}`

        pushFinding({
          id: makeFindingId('missing_or_stale_tx_fx', [item.event.id, pos.id]),
          ruleCode: 'missing_or_stale_tx_fx',
          severity: isUnconvertedPlaceholder ? 'error' : 'warn',
          titleZh: isUnconvertedPlaceholder
            ? `外币交易缺少成交汇率 (${pair})`
            : `外币交易汇率偏离参考汇率过大 (${pair})`,
          titleEn: isUnconvertedPlaceholder
            ? `Foreign-currency trade missing transaction FX (${pair})`
            : `Foreign-currency trade FX rate deviates sharply (${pair})`,
          plainExplanationZh: isUnconvertedPlaceholder
            ? `${item.event.eventDate} 的 ${symLabel} (${pos.currency}) 记录仍使用默认 1.0 占位汇率且未折算为基准币种 ${input.baseCurrency}，会导致总资产与汇兑收益失真。`
            : `${item.event.eventDate} 的 ${symLabel} (${pair}) 成交汇率与当前参考汇率偏差超过 40%，请核对是否录反了汇率方向或填错小数位。`,
          plainExplanationEn: isUnconvertedPlaceholder
            ? `The ${item.event.eventDate} ${symLabel} (${pos.currency}) trade still uses a 1.0 placeholder FX rate against base currency ${input.baseCurrency}, distorting net worth and FX attribution.`
            : `The ${item.event.eventDate} ${symLabel} (${pair}) transaction FX rate deviates by >40% from the reference rate — check for an inverted or mistyped FX rate.`,
          eventIds: [item.event.id],
          assetId: pos.assetId,
          accountId: pos.accountId,
          symbol: asset?.symbol,
          market: asset?.market,
          eventDate: item.event.eventDate,
          evidence: {
            kind: isUnconvertedPlaceholder ? 'missing_tx_fx' : 'extreme_tx_fx_deviation',
            pair,
            txFxRateMicros: pos.txFxRateMicros,
            referenceFxRateMicros: refFx,
            baseAmountMinor: pos.baseAmountMinor,
            fxRatioPct: fxDeviationRatio !== null ? roundPct(fxDeviationRatio * 100) : null
          },
          repairSuggestion: {
            action: 'set_manual_fx',
            dryRunSupported: refFx !== null && Number.isSafeInteger(refFx) && refFx > 0,
            params: {
              pair,
              ...(refFx !== null ? { rateMicros: refFx } : {})
            }
          }
        })
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 9: abnormal_fee_or_tax_ratio
  // -------------------------------------------------------------------------
  if (enabledRules.has('abnormal_fee_or_tax_ratio')) {
    for (const item of activeEvents) {
      if (item.event.eventType !== 'BUY' && item.event.eventType !== 'SELL') continue
      const isGift = GIFT_NOTE_RE.test(item.event.note ?? '')
      for (const pos of item.positionEntries) {
        if (pos.pendingStatus === 'cancelled') continue
        const asset = assetById.get(pos.assetId)
        const symLabel = asset?.symbol ?? pos.assetId

        if (pos.unitPriceScaled <= 0 && !isGift) {
          pushFinding({
            id: makeFindingId('abnormal_fee_or_tax_ratio', ['zero_price', item.event.id, pos.id]),
            ruleCode: 'abnormal_fee_or_tax_ratio',
            severity: 'error',
            titleZh: `非赠股买卖单价为零 (${symLabel})`,
            titleEn: `Zero unit price on non-gift trade (${symLabel})`,
            plainExplanationZh: `${item.event.eventDate} 的 ${symLabel} ${item.event.eventType} 记录成交单价为 0 且备注未标明赠股/送股，会导致成本价严重失真。`,
            plainExplanationEn: `The ${item.event.eventDate} ${item.event.eventType} for ${symLabel} has a zero unit price without a gift/bonus note, which skews average cost.`,
            eventIds: [item.event.id],
            assetId: pos.assetId,
            accountId: pos.accountId,
            symbol: asset?.symbol,
            market: asset?.market,
            eventDate: item.event.eventDate,
            evidence: {
              kind: 'zero_unit_price',
              eventType: item.event.eventType,
              unitPriceScaled: pos.unitPriceScaled
            },
            repairSuggestion: {
              action: 'edit_ledger_event',
              dryRunSupported: false,
              params: { eventId: item.event.id }
            }
          })
          continue
        }

        const feeAndTax = Math.max(0, pos.feeMinor) + Math.max(0, pos.taxMinor)
        if (pos.grossAmountMinor > 0 && feeAndTax / pos.grossAmountMinor > 0.1) {
          const feePct = roundPct((feeAndTax / pos.grossAmountMinor) * 100)
          pushFinding({
            id: makeFindingId('abnormal_fee_or_tax_ratio', ['high_fee', item.event.id, pos.id]),
            ruleCode: 'abnormal_fee_or_tax_ratio',
            severity: feePct >= 25 ? 'error' : 'warn',
            titleZh: `交易手续费/税费占比过高 (${symLabel})`,
            titleEn: `Abnormal fee/tax ratio > 10% (${symLabel})`,
            plainExplanationZh: `${item.event.eventDate} 这笔 ${symLabel} 交易的手续费与税费合计占成交额的 ${feePct}%，远超正常水平（10% 警戒线），请检查是否把金额填进了费用栏。`,
            plainExplanationEn: `Fees and taxes on the ${item.event.eventDate} ${symLabel} trade equal ${feePct}% of gross trade value (above the 10% threshold) — check for swapped fields or a decimal typo.`,
            eventIds: [item.event.id],
            assetId: pos.assetId,
            accountId: pos.accountId,
            symbol: asset?.symbol,
            market: asset?.market,
            eventDate: item.event.eventDate,
            evidence: {
              kind: 'abnormal_fee_ratio',
              feeTaxRatioPct: feePct,
              feeMinor: pos.feeMinor,
              taxMinor: pos.taxMinor,
              grossAmountMinor: pos.grossAmountMinor
            },
            repairSuggestion: {
              action: 'edit_ledger_event',
              dryRunSupported: false,
              params: { eventId: item.event.id }
            }
          })
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 10: credit_card_statement_drift
  // -------------------------------------------------------------------------
  if (enabledRules.has('credit_card_statement_drift')) {
    const cardById = new Map((input.creditCards ?? []).map((c) => [c.id, c]))
    const statements = input.cardStatements ?? []

    // 10a. Arithmetic drift on statements
    for (const st of statements) {
      const expectedTotal =
        st.priorBalanceCarriedMinor + st.newChargesMinor + st.adjustmentsMinor
      if (st.statementTotalMinor !== expectedTotal) {
        const card = cardById.get(st.cardId)
        pushFinding({
          id: makeFindingId('credit_card_statement_drift', ['stmt_math', st.id]),
          ruleCode: 'credit_card_statement_drift',
          severity: 'error',
          titleZh: `信用卡账单合计与明细不一致 (${st.cycleKey})`,
          titleEn: `Credit card statement total arithmetic drift (${st.cycleKey})`,
          plainExplanationZh: `${st.cycleKey} 期信用卡账单的总额与「上期结转 + 本期新增消费 + 调整项」之和不相等，可能存在账单记录漂移。`,
          plainExplanationEn: `Credit card statement ${st.cycleKey} total does not equal prior balance + new charges + adjustments.`,
          eventIds: [],
          accountId: card?.accountId,
          eventDate: st.statementDate,
          evidence: {
            kind: 'statement_total_mismatch',
            statementId: st.id,
            cardId: st.cardId,
            cycleKey: st.cycleKey,
            statementTotalMinor: st.statementTotalMinor,
            expectedTotalMinor: expectedTotal
          },
          repairSuggestion: {
            action: 'reconcile_credit_card',
            dryRunSupported: false,
            params: { statementId: st.id, cardId: st.cardId }
          }
        })
      }

      // 10b. Statement newChargesMinor vs linked card account outflow events in cycle
      const card = cardById.get(st.cardId)
      if (card) {
        let linkedCardChargesMinor = 0
        let linkedEventCount = 0
        const linkedIds: string[] = []
        for (const item of activeEvents) {
          const daysBeforeStmt = diffCalendarDays(item.event.eventDate, st.statementDate)
          if (daysBeforeStmt === null || daysBeforeStmt < 0 || daysBeforeStmt > 31) continue
          for (const ce of item.cashEntries) {
            if (
              ce.accountId === card.accountId &&
              ce.currency === st.currency &&
              ce.amountDeltaMinor < 0 &&
              ce.entryRole !== 'repayment'
            ) {
              linkedCardChargesMinor += Math.abs(ce.amountDeltaMinor)
              linkedEventCount += 1
              linkedIds.push(item.event.id)
            }
          }
        }
        if (linkedEventCount > 0) {
          const drift = Math.abs(linkedCardChargesMinor - st.newChargesMinor)
          const tol = Math.max(100, Math.round(Math.max(linkedCardChargesMinor, st.newChargesMinor) * 0.02))
          if (drift > tol) {
            pushFinding({
              id: makeFindingId('credit_card_statement_drift', ['stmt_events', st.id]),
              ruleCode: 'credit_card_statement_drift',
              severity: 'warn',
              titleZh: `信用卡账单与关联消费流水存在差额 (${st.cycleKey})`,
              titleEn: `Credit card statement drifts from linked card events (${st.cycleKey})`,
              plainExplanationZh: `${st.cycleKey} 期信用卡账单的新增消费金额与卡片账户同周期记录的 ${linkedEventCount} 笔消费流水合计不一致，建议核对是否漏记或重复记账。`,
              plainExplanationEn: `Statement ${st.cycleKey} new charges diverge from the ${linkedEventCount} linked card expense events in that billing cycle.`,
              eventIds: linkedIds,
              accountId: card.accountId,
              eventDate: st.statementDate,
              evidence: {
                kind: 'statement_vs_card_events_drift',
                statementId: st.id,
                cardId: st.cardId,
                cycleKey: st.cycleKey,
                linkedEventCount,
                statementNewChargesMinor: st.newChargesMinor,
                linkedCardChargesMinor,
                driftMinor: drift
              },
              repairSuggestion: {
                action: 'reconcile_credit_card',
                dryRunSupported: false,
                params: { statementId: st.id, cardId: st.cardId }
              }
            })
          }
        }
      }
    }

    // 10c. Unallocated repayments
    const activeRepayments = (input.repaymentPayments ?? []).filter(
      (rp) => rp.status === 'active' && rp.targetKind === 'card_statement'
    )
    if (activeRepayments.length > 0 && input.repaymentAllocations !== undefined) {
      const allocSumByPayment = new Map<string, number>()
      for (const alloc of input.repaymentAllocations) {
        allocSumByPayment.set(
          alloc.paymentId,
          (allocSumByPayment.get(alloc.paymentId) ?? 0) + alloc.allocatedMinor
        )
      }
      for (const rp of activeRepayments) {
        const allocated = allocSumByPayment.get(rp.id) ?? 0
        if (allocated !== rp.billOffsetMinor) {
          pushFinding({
            id: makeFindingId('credit_card_statement_drift', ['unalloc_repay', rp.id]),
            ruleCode: 'credit_card_statement_drift',
            severity: 'error',
            titleZh: `信用卡还款未完整核销到账单 (${rp.cycleKey})`,
            titleEn: `Unallocated credit card repayment (${rp.cycleKey})`,
            plainExplanationZh: `有一笔 ${rp.cycleKey} 的信用卡还款记录未能完整分配到对应账单，会导致剩余应还金额显示不准确。`,
            plainExplanationEn: `An active card repayment for cycle ${rp.cycleKey} is not fully allocated to card statements, skewing remaining due balances.`,
            eventIds: rp.ledgerEventId ? [rp.ledgerEventId] : [],
            eventDate: rp.paidAt.slice(0, 10),
            evidence: {
              kind: 'unallocated_repayment',
              paymentId: rp.id,
              billOffsetMinor: rp.billOffsetMinor,
              allocatedMinor: allocated
            },
            repairSuggestion: {
              action: 'reconcile_credit_card',
              dryRunSupported: false,
              params: { paymentId: rp.id, statementId: rp.statementId }
            }
          })
        }
      }
    }

    // 10d. Overdue unpaid statements
    const remList = input.statementsWithRemaining ?? []
    for (const st of remList) {
      const overdue = (st.isOverdue || st.dueDate < input.asOfDate) && st.remainingMinor > 0
      if (!overdue) continue
      const daysOverdue = Math.max(0, diffCalendarDays(st.dueDate, input.asOfDate) ?? 0)
      const card = cardById.get(st.cardId)
      pushFinding({
        id: makeFindingId('credit_card_statement_drift', ['overdue', st.statementId]),
        ruleCode: 'credit_card_statement_drift',
        severity: 'error',
        titleZh: `信用卡账单已逾期未还 (${st.cycleKey})`,
        titleEn: `Overdue unpaid credit card statement (${st.cycleKey})`,
        plainExplanationZh: `${st.cycleKey} 期账单已过最后还款日（${st.dueDate}，已逾期 ${daysOverdue} 天）且仍有未还余额，请及时核对还款记录或补录还款。`,
        plainExplanationEn: `Card statement ${st.cycleKey} passed its due date (${st.dueDate}, ${daysOverdue} day(s) overdue) with an unpaid balance — record the repayment or verify allocation.`,
        eventIds: [],
        accountId: card?.accountId,
        eventDate: st.dueDate,
        evidence: {
          kind: 'overdue_unpaid_statement',
          statementId: st.statementId,
          cardId: st.cardId,
          cycleKey: st.cycleKey,
          dueDate: st.dueDate,
          daysOverdue,
          remainingMinor: st.remainingMinor,
          currency: st.currency
        },
        repairSuggestion: {
          action: 'reconcile_credit_card',
          dryRunSupported: false,
          params: { statementId: st.statementId, cardId: st.cardId }
        }
      })
    }
  }

  // -------------------------------------------------------------------------
  // Rule 11: snapshot_vs_replay_drift
  // -------------------------------------------------------------------------
  if (enabledRules.has('snapshot_vs_replay_drift')) {
    const cleanSnapshots = (input.snapshots ?? []).filter(
      (s) => !s.recalcDirty && s.scope === 'net_worth' && s.groupScopeKey === 'ALL'
    )

    const resolveReplayedNetWorth = (snapshotDate: string): number | null => {
      if (input.replayedNetWorthByDate) {
        if (input.replayedNetWorthByDate instanceof Map) {
          const hit = input.replayedNetWorthByDate.get(snapshotDate)
          if (hit !== undefined && Number.isFinite(hit)) return hit
        } else {
          const hit = (input.replayedNetWorthByDate as Record<string, number | undefined>)[
            snapshotDate
          ]
          if (hit !== undefined && Number.isFinite(hit)) return hit
        }
      }

      // Lightweight fallback replay as of snapshotDate using ledger events + quotes/cost basis
      const upToDate = activeEvents.filter((e) => e.event.eventDate <= snapshotDate)
      if (upToDate.length === 0) return null
      let cashBase = 0
      const qtyByAsset = new Map<string, bigint>()
      const costBaseByAsset = new Map<string, number>()

      for (const item of upToDate) {
        for (const ce of item.cashEntries) {
          cashBase += ce.baseAmountMinor
        }
        for (const pos of item.positionEntries) {
          if (pos.pendingStatus !== 'settled') continue
          const prevQty = qtyByAsset.get(pos.assetId) ?? 0n
          if (item.event.eventType === 'SPLIT' && pos.splitRatioMicros && pos.splitRatioMicros > 0) {
            qtyByAsset.set(
              pos.assetId,
              mulDivHalfEven(prevQty, BigInt(pos.splitRatioMicros), FX_SCALE_BIGINT)
            )
          } else {
            qtyByAsset.set(pos.assetId, prevQty + BigInt(pos.quantityDeltaScaled))
            costBaseByAsset.set(
              pos.assetId,
              (costBaseByAsset.get(pos.assetId) ?? 0) +
                (pos.quantityDeltaScaled >= 0 ? pos.baseAmountMinor : -pos.baseAmountMinor)
            )
          }
        }
      }

      let holdingsBase = 0
      for (const [assetId, qty] of qtyByAsset.entries()) {
        if (qty <= 0n) continue
        const asset = assetById.get(assetId)
        const quote = quoteByAssetId.get(assetId)
        const priceScaled = quote?.manualOverridePriceScaled ?? quote?.officialPriceScaled ?? 0
        if (asset && priceScaled > 0) {
          const fx = resolveFxRateMicros(asset.currency, input.baseCurrency, fxMap) ?? FX_SCALE
          const factor = BigInt(currencyMinorFactor(asset.currency))
          const mvNative = toSafeNumber(
            mulDivHalfEven(qty * BigInt(priceScaled), factor, BigInt(QTY_SCALE) * BigInt(PRICE_SCALE)),
            'replayMvNative'
          )
          const mvBase = toSafeNumber(
            mulDivHalfEven(BigInt(mvNative), BigInt(fx), FX_SCALE_BIGINT),
            'replayMvBase'
          )
          holdingsBase += mvBase
        } else {
          holdingsBase += Math.max(0, costBaseByAsset.get(assetId) ?? 0)
        }
      }

      return cashBase + holdingsBase
    }

    for (const snap of cleanSnapshots) {
      const replayed = resolveReplayedNetWorth(snap.snapshotDate)
      if (replayed === null) continue
      const diff = Math.abs(snap.netWorthMinor - replayed)
      const denom = Math.max(Math.abs(replayed), Math.abs(snap.netWorthMinor), 1)
      const driftPct = roundPct((diff / denom) * 100)
      if (diff <= 500 || driftPct <= 5) continue

      pushFinding({
        id: makeFindingId('snapshot_vs_replay_drift', [snap.id]),
        ruleCode: 'snapshot_vs_replay_drift',
        severity: driftPct >= 15 ? 'error' : 'warn',
        titleZh: `历史资产快照与账本重放存在漂移 (${snap.snapshotDate})`,
        titleEn: `Portfolio snapshot drifts from ledger replay (${snap.snapshotDate})`,
        plainExplanationZh: `${snap.snapshotDate} 的每日净值快照未被标记为待重算，但与按历史流水重放的结果相差 ${driftPct}%，建议重新生成历史快照以恢复净值曲线准确性。`,
        plainExplanationEn: `The non-dirty portfolio snapshot on ${snap.snapshotDate} diverges from historical ledger replay by ${driftPct}% — refresh snapshots to restore an accurate equity curve.`,
        eventIds: [],
        eventDate: snap.snapshotDate,
        evidence: {
          snapshotId: snap.id,
          snapshotDate: snap.snapshotDate,
          snapshotNetWorthMinor: snap.netWorthMinor,
          replayedNetWorthMinor: replayed,
          diffMinor: diff,
          driftPct
        },
        repairSuggestion: {
          action: 'refresh_snapshots',
          dryRunSupported: false,
          params: { snapshotDate: snap.snapshotDate }
        }
      })
    }
  }

  // -------------------------------------------------------------------------
  // Rule 12: reconciliation_lock_breach
  // -------------------------------------------------------------------------
  if (enabledRules.has('reconciliation_lock_breach')) {
    const locks = input.reconciliationLocks ?? []
    for (const lock of locks) {
      const lockAtMs = Date.parse(lock.lockedAt)
      if (!Number.isFinite(lockAtMs)) continue

      const breachingEvents: string[] = []
      let earliestBreachDate: string | undefined
      for (const item of sortedEvents) {
        if (item.event.eventDate > lock.lockedThroughDate) continue
        const createdMs = Date.parse(item.event.createdAt)
        if (!Number.isFinite(createdMs) || createdMs <= lockAtMs) continue

        // Scope check when lock is restricted to a specific groupScopeKey or investment scope
        if (lock.groupScopeKey !== 'ALL' || lock.scope === 'investment') {
          const matchesLeg =
            item.positionEntries.some(
              (p) =>
                (lock.groupScopeKey === 'ALL' || p.groupIdSnapshot === lock.groupScopeKey) &&
                (lock.scope !== 'investment' || p.includeInInvestmentSnapshot)
            ) ||
            item.cashEntries.some(
              (c) =>
                (lock.groupScopeKey === 'ALL' || c.groupIdSnapshot === lock.groupScopeKey) &&
                (lock.scope !== 'investment' || c.includeInInvestmentSnapshot)
            )
          if (!matchesLeg) continue
        }

        breachingEvents.push(item.event.id)
        if (!earliestBreachDate || item.event.eventDate < earliestBreachDate) {
          earliestBreachDate = item.event.eventDate
        }
      }

      if (breachingEvents.length > 0) {
        pushFinding({
          id: makeFindingId('reconciliation_lock_breach', [lock.id]),
          ruleCode: 'reconciliation_lock_breach',
          severity: 'error',
          titleZh: `已封账期间被事后修改 (${lock.lockedThroughDate})`,
          titleEn: `Reconciliation lock period modified after sealing (${lock.lockedThroughDate})`,
          plainExplanationZh: `您在 ${lock.lockedAt.slice(0, 10)} 已将截至 ${lock.lockedThroughDate} 的账目封账，但之后又新增或修改了 ${breachingEvents.length} 条该期间内的历史流水，建议复核并重新封账。`,
          plainExplanationEn: `${breachingEvents.length} historical event(s) dated on or before sealed date ${lock.lockedThroughDate} were created after the lock timestamp (${lock.lockedAt.slice(0, 10)}) — review and re-seal.`,
          eventIds: breachingEvents,
          eventDate: earliestBreachDate ?? lock.lockedThroughDate,
          evidence: {
            lockId: lock.id,
            lockedThroughDate: lock.lockedThroughDate,
            lockedAt: lock.lockedAt,
            scope: lock.scope,
            groupScopeKey: lock.groupScopeKey,
            breachingEventCount: breachingEvents.length
          },
          repairSuggestion: {
            action: 'review_manually',
            dryRunSupported: false,
            params: { lockId: lock.id, eventIds: breachingEvents }
          }
        })
      }
    }
  }

  // -------------------------------------------------------------------------
  // Aggregate Summary & Health Score
  // -------------------------------------------------------------------------
  const byRule = buildEmptyRuleCounts()
  let errorCount = 0
  let warnCount = 0
  let infoCount = 0

  for (const f of findings) {
    byRule[f.ruleCode] += 1
    if (f.severity === 'error') errorCount += 1
    else if (f.severity === 'warn') warnCount += 1
    else infoCount += 1
  }

  const penalty = Math.min(100, errorCount * 15 + warnCount * 6 + infoCount * 2)
  const healthScore = Math.max(0, 100 - penalty)

  return {
    auditedAt,
    asOfDate: input.asOfDate,
    totalEventsScanned: input.events.length,
    rulesEvaluated: Array.from(enabledRules),
    summary: {
      totalFindings: findings.length,
      errorCount,
      warnCount,
      infoCount,
      byRule,
      healthScore
    },
    findings,
    redacted: false
  }
}

// ---------------------------------------------------------------------------
// Privacy-Mode Redaction (Zero Monetary Amounts / Account Names / Canaries)
// ---------------------------------------------------------------------------

const PRIVACY_KEY_SUFFIX_RE = /(Minor|Scaled|Micros)$/i
const PRIVACY_SENSITIVE_KEY_RE =
  /(amount|price|balance|networth|gross|fee|tax|cost|diffminor|qty|quantity|accountname|institution|note|path|filepath|dbpath)/i

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function redactAuditText(
  text: string,
  sensitiveLabels: readonly string[],
  trustedTickers: ReadonlySet<string>
): string {
  let out = text
    .replace(/[A-Za-z]:\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/(?:\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|AppData)\/[^\s"'`,;)\]}]+)/gi, '[local-path]')
    .replace(/(?:¥|\$|HK\$|JP¥|S\$|€|£|₩|CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW)\s*[\d,]+(?:\.\d+)?/gi, '[amount]')
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, '[redacted]')

  for (const label of sensitiveLabels) {
    if (label.length < 2) continue
    out = out.replace(new RegExp(escapeRegExp(label), 'gi'), '[redacted]')
  }

  // Strip standalone 5+ digit numbers unless recognized ticker
  out = out.replace(/(?<!\d)\d{5,}(?:\.\d+)?(?!\d)/g, (match) =>
    trustedTickers.has(match) ? match : '[redacted]'
  )
  return out
}

function redactRecordDeep(
  value: unknown,
  sensitiveLabels: readonly string[],
  trustedTickers: ReadonlySet<string>,
  depth = 0
): unknown {
  if (depth > 12) return null
  if (typeof value === 'string') {
    return redactAuditText(value, sensitiveLabels, trustedTickers)
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactRecordDeep(v, sensitiveLabels, trustedTickers, depth + 1))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PRIVACY_KEY_SUFFIX_RE.test(k)) continue
      if (PRIVACY_SENSITIVE_KEY_RE.test(k.toLowerCase()) && typeof v === 'number') continue
      if (k.toLowerCase() === 'accountname' || k.toLowerCase() === 'note') continue
      out[k] = redactRecordDeep(v, sensitiveLabels, trustedTickers, depth + 1)
    }
    return out
  }
  return value
}

export function redactAuditReportForPrivacy(
  report: ContradictionAuditReport,
  options: RedactAuditReportOptions = {}
): ContradictionAuditReport {
  const labels = [...(options.sensitiveLabels ?? [])].sort((a, b) => b.length - a.length)
  const trustedTickers = options.trustedNumericTickers ?? new Set<string>()

  return {
    ...report,
    redacted: true,
    findings: report.findings.map((f) => ({
      ...f,
      titleZh: redactAuditText(f.titleZh, labels, trustedTickers),
      titleEn: redactAuditText(f.titleEn, labels, trustedTickers),
      plainExplanationZh: redactAuditText(f.plainExplanationZh, labels, trustedTickers),
      plainExplanationEn: redactAuditText(f.plainExplanationEn, labels, trustedTickers),
      evidence: redactRecordDeep(f.evidence, labels, trustedTickers) as Record<string, unknown>,
      ...(f.repairSuggestion
        ? {
            repairSuggestion: {
              ...f.repairSuggestion,
              dryRunSupported: false,
              params: {}
            }
          }
        : {})
    }))
  }
}
