// Pure deterministic cross-account transfer pair matcher (v1.9.5).
// Detects opposite-direction same-currency same-amount external cashflow legs
// across different accounts within a small date window so users can review and
// atomically convert them into internal transfers (preserving exact XIRR / TWR!).

import type {
  CurrencyCode,
  UnmatchedTransferCandidateLeg,
  UnmatchedTransferPair
} from '../types/domain'

export interface TransferMatchEventInput {
  eventId: string
  eventType: string
  eventDate: string // YYYY-MM-DD
  accountId: string
  accountName?: string | null
  currency: CurrencyCode
  amountMinor: number
  transferPairId?: string | null
  isReversed?: boolean
  note?: string | null
}

export interface DetectTransferPairsOptions {
  maxDayGap?: number
}

const INFLOW_TYPES = new Set(['DEPOSIT', 'CASH_IN'])
const OUTFLOW_TYPES = new Set(['WITHDRAW', 'WITHDRAWAL', 'CASH_OUT'])
const TRANSFER_KEYWORD_RE = /(transfer|wire|ach|internal|转[账入出]|银证|划转|入金|出金|资金调拨)/i

function parseIsoDateUtcDays(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim())
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null
}

function normalizeEventType(raw: string): string {
  return raw.trim().toUpperCase()
}

function toLeg(ev: TransferMatchEventInput): UnmatchedTransferCandidateLeg {
  return {
    eventId: ev.eventId,
    eventType: normalizeEventType(ev.eventType),
    eventDate: ev.eventDate,
    accountId: ev.accountId,
    accountName: ev.accountName ?? null,
    currency: ev.currency,
    amountMinor: Math.trunc(ev.amountMinor),
    note: ev.note ?? null
  }
}

/**
 * Pure deterministic matcher finding candidate opposite-direction same-currency
 * same-amount cashflow pairs (`amountMinor > 0`, `<= maxDayGap` days apart,
 * different `accountId`, unlinked, non-reversed) with confidence score & warnings.
 */
export function detectUnmatchedTransferPairs(
  events: readonly TransferMatchEventInput[],
  options: DetectTransferPairsOptions = {}
): UnmatchedTransferPair[] {
  const maxDayGap =
    typeof options.maxDayGap === 'number' && Number.isInteger(options.maxDayGap) && options.maxDayGap >= 0
      ? Math.min(14, options.maxDayGap)
      : 3

  const outflows: Array<{ ev: TransferMatchEventInput; dayNum: number }> = []
  const inflows: Array<{ ev: TransferMatchEventInput; dayNum: number }> = []

  for (const ev of events) {
    if (!ev || ev.isReversed) continue
    if (ev.transferPairId && ev.transferPairId.trim().length > 0) continue
    if (!Number.isSafeInteger(ev.amountMinor) || ev.amountMinor <= 0) continue
    if (!ev.accountId || !ev.eventId) continue
    const dayNum = parseIsoDateUtcDays(ev.eventDate)
    if (dayNum === null) continue
    const normType = normalizeEventType(ev.eventType)
    if (OUTFLOW_TYPES.has(normType)) {
      outflows.push({ ev, dayNum })
    } else if (INFLOW_TYPES.has(normType)) {
      inflows.push({ ev, dayNum })
    }
  }

  if (outflows.length === 0 || inflows.length === 0) {
    return []
  }

  interface ScoredCandidate {
    outflow: TransferMatchEventInput
    inflow: TransferMatchEventInput
    outDay: number
    inDay: number
    dayGap: number
    baseScore: number
    inflowPrecedesOutflow: boolean
  }

  const rawCandidates: ScoredCandidate[] = []
  const outflowMatchCount = new Map<string, number>()
  const inflowMatchCount = new Map<string, number>()

  for (const outItem of outflows) {
    for (const inItem of inflows) {
      if (outItem.ev.eventId === inItem.ev.eventId) continue
      if (outItem.ev.accountId === inItem.ev.accountId) continue
      if (outItem.ev.currency !== inItem.ev.currency) continue
      if (outItem.ev.amountMinor !== inItem.ev.amountMinor) continue
      const dayGap = Math.abs(inItem.dayNum - outItem.dayNum)
      if (dayGap > maxDayGap) continue

      const inflowPrecedesOutflow = inItem.dayNum < outItem.dayNum
      let score = dayGap === 0 ? 95 : dayGap === 1 ? 88 : dayGap === 2 ? 80 : Math.max(60, 72 - (dayGap - 3) * 4)

      const outNote = outItem.ev.note ?? ''
      const inNote = inItem.ev.note ?? ''
      const hasTransferKeyword = TRANSFER_KEYWORD_RE.test(outNote) || TRANSFER_KEYWORD_RE.test(inNote)
      const mentionsCounterparty =
        Boolean(inItem.ev.accountName && outNote.includes(inItem.ev.accountName)) ||
        Boolean(outItem.ev.accountName && inNote.includes(outItem.ev.accountName))
      if (hasTransferKeyword || mentionsCounterparty) {
        score = Math.min(100, score + 5)
      }
      if (inflowPrecedesOutflow) {
        score = Math.max(40, score - 8)
      }

      rawCandidates.push({
        outflow: outItem.ev,
        inflow: inItem.ev,
        outDay: outItem.dayNum,
        inDay: inItem.dayNum,
        dayGap,
        baseScore: score,
        inflowPrecedesOutflow
      })
      outflowMatchCount.set(outItem.ev.eventId, (outflowMatchCount.get(outItem.ev.eventId) ?? 0) + 1)
      inflowMatchCount.set(inItem.ev.eventId, (inflowMatchCount.get(inItem.ev.eventId) ?? 0) + 1)
    }
  }

  // Deterministically rank best candidates first before greedy 1-to-1 assignment
  rawCandidates.sort(
    (a, b) =>
      b.baseScore - a.baseScore ||
      a.dayGap - b.dayGap ||
      Number(a.inflowPrecedesOutflow) - Number(b.inflowPrecedesOutflow) ||
      a.outflow.eventDate.localeCompare(b.outflow.eventDate) ||
      a.outflow.eventId.localeCompare(b.outflow.eventId) ||
      a.inflow.eventId.localeCompare(b.inflow.eventId)
  )

  const usedOutflows = new Set<string>()
  const usedInflows = new Set<string>()
  const pairs: UnmatchedTransferPair[] = []

  for (const cand of rawCandidates) {
    if (usedOutflows.has(cand.outflow.eventId) || usedInflows.has(cand.inflow.eventId)) {
      continue
    }
    usedOutflows.add(cand.outflow.eventId)
    usedInflows.add(cand.inflow.eventId)

    const warnings: string[] = []
    let finalScore = cand.baseScore
    if (cand.inflowPrecedesOutflow) {
      warnings.push('inflow_precedes_outflow')
    }
    const ambiguous =
      (outflowMatchCount.get(cand.outflow.eventId) ?? 0) > 1 ||
      (inflowMatchCount.get(cand.inflow.eventId) ?? 0) > 1
    if (ambiguous) {
      warnings.push('ambiguous_multiple_matches')
      finalScore = Math.max(35, finalScore - 10)
    }
    if (cand.dayGap >= 2) {
      warnings.push('multi_day_settlement_gap')
    }

    pairs.push({
      pairId: `xfer-${cand.outflow.eventId}__${cand.inflow.eventId}`,
      outflowLeg: toLeg(cand.outflow),
      inflowLeg: toLeg(cand.inflow),
      currency: cand.outflow.currency,
      amountMinor: Math.trunc(cand.outflow.amountMinor),
      dayGap: cand.dayGap,
      confidenceScore: Math.max(0, Math.min(100, Math.round(finalScore))),
      warnings
    })
  }

  pairs.sort(
    (a, b) =>
      b.confidenceScore - a.confidenceScore ||
      a.dayGap - b.dayGap ||
      b.outflowLeg.eventDate.localeCompare(a.outflowLeg.eventDate) ||
      a.pairId.localeCompare(b.pairId)
  )

  return pairs
}
