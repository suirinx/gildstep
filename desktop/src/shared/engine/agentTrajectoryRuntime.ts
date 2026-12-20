// Pure deterministic Agent Streaming/Telemetry Contracts, Guardrail Consistency Auditor,
// Privacy Chunk Redactor, Multi-Lens Disagreement Arbitration & Per-Symbol Risk Override (v1.7.1),
// and Golden Trajectory Evaluation Suite (v1.5.0 -> v1.7.1).
// Zero Electron, DOM, SQLite, Node-FS, or network dependencies.

import type {
  AgentPrivacyMode,
  AgentProviderId,
  CashMetricsSummary,
  DecisionSignalAction,
  InstrumentIdentity,
  Market,
  ResearchArtifactPayload,
  ResearchArtifactRecord,
  ResearchSignalDraft
} from '../types/domain'
import type { CrossAssetContextResult } from './crossAssetContext'
import {
  applySignalGuardrail,
  isBearishAction,
  isBullishAction,
  normalizeSignalAction,
  scoreToExpectedAction
} from './decisionSignals'
import { normalizeInstrumentIdentity } from './instrumentIdentity'

// ---------------------------------------------------------------------------
// 1. Shared Streaming & Telemetry Types (Main + Shared + Future Wave 2 UI)
// ---------------------------------------------------------------------------

export type AgentStreamEventKind = 'analysis' | 'follow_up'

export type AgentStreamEventPhase =
  | 'starting'
  | 'delta'
  | 'tool_call'
  | 'degraded'
  | 'completed'
  | 'error'

export type AgentGuardrailConsistency = 'aligned' | 'adjusted' | 'warning'

export interface AgentStreamEvent {
  runId: string
  kind: AgentStreamEventKind
  phase: AgentStreamEventPhase
  provider: AgentProviderId
  symbol?: string
  chunkText?: string
  toolName?: string
  elapsedMs: number
  degradedReasons?: string[]
  timestampIso: string
}

export type AgentStreamListener = (event: AgentStreamEvent) => void

export interface AgentRunTelemetry {
  runId: string
  provider: AgentProviderId
  durationMs: number
  streamChunksCount: number
  toolCallsCount: number
  toolFailuresCount: number
  retriesCount: number
  degradedDataSources: string[]
  guardrailConsistency: AgentGuardrailConsistency
  guardrailNote?: string
  privacyMode: AgentPrivacyMode
}

export const MAX_BOUNDED_TOOL_RETRIES = 2
export const GOLDEN_EVAL_SUITE_VERSION = '1.7.1'
export const DEFAULT_CONCENTRATION_LIMIT_PCT = 25

// ---------------------------------------------------------------------------
// 2. Deterministic Guardrail Consistency Audit & Degraded Confidence Cap
// ---------------------------------------------------------------------------

export interface GuardrailAuditableSignal {
  symbol?: string
  rawScore?: number
  adjustedScore?: number
  score?: number
  rawAction?: string
  finalAction?: string
  action?: string
  guardrailApplied?: boolean
  guardrailReason?: string | null
  confidence?: 'high' | 'medium' | 'low'
}

export type AgentGuardrailAuditInput =
  | ResearchArtifactPayload
  | ResearchArtifactRecord
  | {
      signals?: readonly GuardrailAuditableSignal[]
      payload?: { signals?: readonly GuardrailAuditableSignal[] }
      degradedDataSources?: readonly string[]
      riskWarnings?: readonly string[]
    }
  | null
  | undefined

export interface AgentGuardrailConsistencyResult {
  guardrailConsistency: AgentGuardrailConsistency
  guardrailNote?: string
  contradictions: string[]
  adjustments: string[]
}

export interface EvaluateGuardrailOptions {
  degradedDataSources?: readonly string[]
  retriesCount?: number
  maxAllowedRetries?: number
}

function extractSignalsForAudit(report: AgentGuardrailAuditInput): readonly GuardrailAuditableSignal[] {
  if (!report || typeof report !== 'object') return []
  if ('signals' in report && Array.isArray(report.signals)) {
    return report.signals
  }
  if ('payload' in report && report.payload && typeof report.payload === 'object') {
    const inner = report.payload as { signals?: readonly GuardrailAuditableSignal[] }
    if (Array.isArray(inner.signals)) return inner.signals
  }
  return []
}

function isFundamentalsDegraded(sources: readonly string[]): boolean {
  return sources.some((src) =>
    /(?:fundamental|valuation|financial|earnings|pe_pb|eastmoney|yahoo|tencent|quote|data_health)/i.test(
      src
    )
  )
}

/**
 * Deterministic guardrail consistency auditor for agent analysis reports.
 *
 * Detects:
 * - Hard score-vs-stance contradictions -> `'warning'`:
 *   - High score (`>= 75`, or `>= 65` with explicit `sell`/`avoid`) paired with bearish stance (`sell` / `avoid` / `reduce` / `trim` / `exit`).
 *   - Low score (`<= 35`) paired with bullish stance (`strong_buy` / `buy` / `accumulate`).
 * - Unbounded tool retry loops (`retriesCount > maxAllowedRetries`) -> `'warning'`.
 * - Non-contradictory guardrail normalizations (e.g., over-conviction downgrade `strong_buy` -> `buy`
 *   at score 70, neutral clamping, or over-confident `'high'` confidence while fundamentals are degraded) -> `'adjusted'`.
 * - Cleanly aligned signals -> `'aligned'`.
 */
export function evaluateAgentGuardrailConsistency(
  report: AgentGuardrailAuditInput,
  options: EvaluateGuardrailOptions = {}
): AgentGuardrailConsistencyResult {
  const signals = extractSignalsForAudit(report)
  const reportDegraded =
    report &&
    typeof report === 'object' &&
    'degradedDataSources' in report &&
    Array.isArray(report.degradedDataSources)
      ? report.degradedDataSources
      : []
  const degradedDataSources = Array.from(
    new Set([...reportDegraded, ...(options.degradedDataSources ?? [])].map((s) => s.trim()).filter(Boolean))
  )

  const contradictions: string[] = []
  const adjustments: string[] = []

  for (let i = 0; i < signals.length; i += 1) {
    const sig = signals[i]
    const sym = (sig.symbol ?? `SIGNAL#${i + 1}`).trim().toUpperCase()

    const rawScore =
      typeof sig.rawScore === 'number' && Number.isFinite(sig.rawScore)
        ? sig.rawScore
        : typeof sig.score === 'number' && Number.isFinite(sig.score)
          ? sig.score
          : typeof sig.adjustedScore === 'number' && Number.isFinite(sig.adjustedScore)
            ? sig.adjustedScore
            : null

    const effectiveScore =
      typeof sig.adjustedScore === 'number' && Number.isFinite(sig.adjustedScore)
        ? sig.adjustedScore
        : rawScore

    const rawActionText = (sig.rawAction ?? sig.action ?? sig.finalAction ?? '').trim()
    const finalActionText = (sig.finalAction ?? sig.action ?? sig.rawAction ?? '').trim()

    const rawNorm = rawActionText ? normalizeSignalAction(rawActionText) : null
    const finalNorm = finalActionText ? normalizeSignalAction(finalActionText) : null

    // 1. Hard contradiction on raw LLM output (high score + bearish stance OR low score + bullish stance)
    let signalHasContradiction = false
    if (rawScore !== null && rawNorm && rawNorm.recognized) {
      if (
        (rawScore >= 75 && isBearishAction(rawNorm.canonicalAction)) ||
        (rawScore >= 65 && rawNorm.canonicalAction === 'sell')
      ) {
        signalHasContradiction = true
        contradictions.push(
          `${sym}: high score ${Math.round(rawScore)} contradicts bearish stance '${rawActionText}'`
        )
      } else if (rawScore <= 35 && isBullishAction(rawNorm.canonicalAction)) {
        signalHasContradiction = true
        contradictions.push(
          `${sym}: low score ${Math.round(rawScore)} contradicts bullish stance '${rawActionText}'`
        )
      }
    }

    // 2. Hard contradiction on final / effective output (catches un-guarded reports directly)
    if (!signalHasContradiction && effectiveScore !== null && finalNorm && finalNorm.recognized) {
      if (
        (effectiveScore >= 75 && isBearishAction(finalNorm.canonicalAction)) ||
        (effectiveScore >= 65 && finalNorm.canonicalAction === 'sell')
      ) {
        signalHasContradiction = true
        contradictions.push(
          `${sym}: effective score ${Math.round(effectiveScore)} contradicts final action '${finalActionText}'`
        )
      } else if (effectiveScore <= 35 && isBullishAction(finalNorm.canonicalAction)) {
        signalHasContradiction = true
        contradictions.push(
          `${sym}: effective score ${Math.round(effectiveScore)} contradicts final action '${finalActionText}'`
        )
      }
    }

    // 3. Non-contradictory adjustments (guardrail applied or would apply)
    if (!signalHasContradiction) {
      let adjusted = sig.guardrailApplied === true
      let adjustDetail = sig.guardrailReason?.trim() || ''

      if (
        !adjusted &&
        rawNorm &&
        finalNorm &&
        rawNorm.recognized &&
        rawNorm.canonicalAction !== finalNorm.canonicalAction
      ) {
        adjusted = true
        adjustDetail = `${rawNorm.canonicalAction} -> ${finalNorm.canonicalAction}`
      }

      if (
        !adjusted &&
        rawScore !== null &&
        effectiveScore !== null &&
        Math.round(rawScore) !== Math.round(effectiveScore)
      ) {
        adjusted = true
        adjustDetail = `score ${Math.round(rawScore)} -> ${Math.round(effectiveScore)}`
      }

      if (!adjusted && rawScore !== null && rawActionText) {
        const probe = applySignalGuardrail({ rawScore, rawAction: rawActionText }, 'en')
        if (probe.guardrailApplied) {
          adjusted = true
          adjustDetail = probe.guardrailReason ?? `${rawActionText} -> ${probe.finalAction}`
        }
      }

      if (adjusted) {
        adjustments.push(adjustDetail ? `${sym}: ${adjustDetail}` : `${sym}: guardrail normalized`)
      }
    }

    // 4. Over-confident signal while fundamentals/data sources are degraded
    if (degradedDataSources.length > 0 && isFundamentalsDegraded(degradedDataSources)) {
      if (sig.confidence === 'high') {
        adjustments.push(
          `${sym}: high confidence should be conservatively capped under degraded data (${degradedDataSources.join(', ')})`
        )
      }
    }
  }

  // 5. Optional bounded retry check
  if (options.retriesCount !== undefined) {
    const retryAudit = evaluateToolRetryGuardrail({
      retriesCount: options.retriesCount,
      maxAllowedRetries: options.maxAllowedRetries
    })
    if (!retryAudit.bounded && retryAudit.note) {
      contradictions.push(retryAudit.note)
    }
  }

  if (contradictions.length > 0) {
    return {
      guardrailConsistency: 'warning',
      guardrailNote: `Guardrail warning: ${contradictions.join('; ')}`,
      contradictions,
      adjustments
    }
  }

  if (adjustments.length > 0) {
    return {
      guardrailConsistency: 'adjusted',
      guardrailNote: `Guardrail adjusted: ${adjustments.join('; ')}`,
      contradictions: [],
      adjustments
    }
  }

  return {
    guardrailConsistency: 'aligned',
    contradictions: [],
    adjustments: []
  }
}

export interface DegradedConfidenceEnforcementResult {
  payload: ResearchArtifactPayload
  degradedDataSources: string[]
  downgradedSymbols: string[]
  confidenceCapped: boolean
}

/**
 * Deterministically enforces conservative (`'low'`) confidence on all signals when
 * fundamentals or core market data sources are missing/degraded, preventing
 * over-confident LLM assertions on incomplete data.
 */
export function enforceDegradedDataConfidenceGuardrail(
  payload: ResearchArtifactPayload,
  degradedDataSources: readonly string[]
): DegradedConfidenceEnforcementResult {
  const cleanedSources = Array.from(
    new Set(degradedDataSources.map((s) => s.trim()).filter((s) => s.length > 0))
  )
  if (cleanedSources.length === 0 || !isFundamentalsDegraded(cleanedSources)) {
    return {
      payload,
      degradedDataSources: cleanedSources,
      downgradedSymbols: [],
      confidenceCapped: false
    }
  }

  const downgradedSymbols: string[] = []
  const nextSignals: ResearchSignalDraft[] = payload.signals.map((sig) => {
    if (sig.confidence !== 'low') {
      downgradedSymbols.push(sig.symbol)
      return {
        ...sig,
        confidence: 'low',
        guardrailApplied: true,
        guardrailReason: sig.guardrailReason
          ? `${sig.guardrailReason}; confidence capped to low due to degraded sources (${cleanedSources.join(', ')})`
          : `Confidence capped to low due to degraded data sources (${cleanedSources.join(', ')})`
      }
    }
    return sig
  })

  const degradedWarning = `Degraded data sources (${cleanedSources.join(', ')}): signal confidence forced to conservative (low).`
  const nextRiskWarnings = payload.riskWarnings.includes(degradedWarning)
    ? payload.riskWarnings
    : [...payload.riskWarnings, degradedWarning]

  return {
    payload: {
      ...payload,
      signals: nextSignals,
      riskWarnings: nextRiskWarnings
    },
    degradedDataSources: cleanedSources,
    downgradedSymbols,
    confidenceCapped: downgradedSymbols.length > 0
  }
}

// ---------------------------------------------------------------------------
// 3. Defensive Privacy Redaction for Emitted Stream Chunks
// ---------------------------------------------------------------------------

const JSON_MONETARY_KV_RE =
  /"(totalAssetsBaseMinor|totalLiabilitiesBaseMinor|netWorthBaseMinor|cashAvailableBaseMinor|mandatoryReservedBaseMinor|personalRealInvestableBaseMinor|totalShortfallBaseMinor|marketValueBaseMinor|costBasisBaseMinor|unrealizedPnlBaseMinor|quantityScaled|marketPriceScaled|avgCostUnitPriceScaled|latestPriceScaled|targetBuyPriceScaled|high52wPriceScaled|marketValue|costBasis|netWorth|cashBalance|accountBalance|totalBalance|balanceMinor)"\s*:\s*-?\d+(?:\.\d+)?/gi

const JSON_ACCOUNT_KV_RE =
  /"(accountName|accountLabel|accountNumber|accountId|brokerAccount|bankAccount)"\s*:\s*"[^"]*"/gi

const PROSE_ACCOUNT_LABEL_RE =
  /\b(?:account\s*(?:name|label|number|no\.?|id|#)|acct\s*(?:no\.?|number|#))\s*[:=#]?\s*[^\n,;}"']{2,48}/gi

const CN_PROSE_ACCOUNT_LABEL_RE =
  /(?:账户名称|账户名|账户号|账号|资金账号|银行卡号|卡号)\s*[:：]\s*[^\s,，。;；"']{2,36}/g

const CURRENCY_SYMBOL_AMOUNT_RE =
  /(?:US\$|HK\$|NT\$|C\$|A\$|S\$|CN¥|JP¥|[¥￥$€£])\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:[kKmMbB]\b|万元|亿元|万|亿|元))?/g

const ISO_CURRENCY_PREFIX_AMOUNT_RE =
  /\b(?:CNY|RMB|USD|HKD|EUR|GBP|JPY|KRW|SGD|AUD|CAD|CHF)\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:[kKmMbB]\b|万|亿))?/gi

const ISO_CURRENCY_SUFFIX_AMOUNT_RE =
  /(?<![A-Za-z0-9_.])\d[\d,]*(?:\.\d+)?\s*(?:CNY|RMB|USD|HKD|EUR|GBP|JPY|KRW|SGD|AUD|CAD|CHF)\b/gi

const CN_UNIT_AMOUNT_RE =
  /(?<![A-Za-z0-9_.])\d[\d,]*(?:\.\d+)?\s*(?:万元|亿元|万人民币|万美元|万港元|人民币|美元|港元|港币|元|块)/g

const CN_INSTITUTION_ACCOUNT_RE =
  /(?:招商银行|工商银行|建设银行|农业银行|中国银行|交通银行|中信银行|浦发银行|平安银行|兴业银行|民生银行|广发银行|邮储银行|华泰证券|中信证券|国泰君安|东方财富|招商证券|海通证券|富途牛牛|老虎证券|盈透证券|雪盈证券|长桥证券)(?:[\u4e00-\u9fa5A-Za-z0-9]{0,14}(?:储蓄卡|工资卡|银行卡|信用卡|证券主账户|证券账户|券商账户|资金账户|交易账户|主账户|子账户|账户|卡|户))?/g

const CN_GENERIC_ACCOUNT_RE =
  /[\u4e00-\u9fa5A-Za-z0-9]{2,14}(?:储蓄卡|工资卡|银行卡|信用卡|证券主账户|证券账户|券商账户|资金账户|交易账户|主账户|子账户)/g

const EN_ACCOUNT_PHRASE_RE =
  /\b(?:[A-Z][A-Za-z0-9&.-]{1,20}\s+){1,3}(?:Margin\s+Account|Cash\s+Account|Brokerage\s+Account|Checking\s+Account|Savings\s+Account|Retirement\s+Account|Account|Brokerage|Checking|Savings|Roth\s+IRA|IRA|401k)\b(?:\s*#?[A-Za-z0-9-]+)?/g

const CARD_OR_ACCT_DIGITS_RE = /\b\d{4}[-\s]\d{4}[-\s]\d{4}(?:[-\s]\d{4})?\b/g

const SECRET_TOKEN_RE =
  /(?:Bearer\s+[A-Za-z0-9._\-+/=]{12,}|(?:sk|pk|ghp|gho|xoxb|AIza)[A-Za-z0-9._\-]{16,})/gi

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Defensively redacts currency amounts, monetary JSON fields, account names/numbers,
 * and secret-like tokens from real-time stream chunks when `privacyMode === 'privacy_ratio_only'`.
 * Leaves percentages, ratios (`18.5%`, `PE 12.4x`, `ROE 21%`), scores, dates, and tickers intact.
 */
export function redactStreamChunkForPrivacyMode(
  chunkText: string,
  privacyMode: AgentPrivacyMode,
  extraForbiddenTerms: readonly string[] = []
): string {
  if (!chunkText) return ''
  if (privacyMode !== 'privacy_ratio_only') return chunkText

  let redacted = chunkText

  // 1. Structured JSON key-values first
  redacted = redacted.replace(JSON_MONETARY_KV_RE, '"$1": "[REDACTED_AMOUNT]"')
  redacted = redacted.replace(JSON_ACCOUNT_KV_RE, '"$1": "[REDACTED_ACCOUNT]"')

  // 2. Caller-supplied explicit forbidden terms (e.g. account names)
  for (const term of extraForbiddenTerms) {
    const trimmed = term.trim()
    if (trimmed.length >= 2) {
      redacted = redacted.replace(new RegExp(escapeRegExp(trimmed), 'gi'), '[REDACTED_ACCOUNT]')
    }
  }

  // 3. Explicit account prose labels & institution/broker names
  redacted = redacted.replace(PROSE_ACCOUNT_LABEL_RE, '[REDACTED_ACCOUNT]')
  redacted = redacted.replace(CN_PROSE_ACCOUNT_LABEL_RE, '[REDACTED_ACCOUNT]')
  redacted = redacted.replace(CN_INSTITUTION_ACCOUNT_RE, '[REDACTED_ACCOUNT]')
  redacted = redacted.replace(CN_GENERIC_ACCOUNT_RE, '[REDACTED_ACCOUNT]')
  redacted = redacted.replace(EN_ACCOUNT_PHRASE_RE, '[REDACTED_ACCOUNT]')
  redacted = redacted.replace(CARD_OR_ACCT_DIGITS_RE, '[REDACTED_ACCOUNT]')

  // 4. Raw currency & monetary patterns
  redacted = redacted.replace(CURRENCY_SYMBOL_AMOUNT_RE, '[REDACTED_AMOUNT]')
  redacted = redacted.replace(ISO_CURRENCY_PREFIX_AMOUNT_RE, '[REDACTED_AMOUNT]')
  redacted = redacted.replace(ISO_CURRENCY_SUFFIX_AMOUNT_RE, '[REDACTED_AMOUNT]')
  redacted = redacted.replace(CN_UNIT_AMOUNT_RE, '[REDACTED_AMOUNT]')

  // 5. Defensive token/secret scrubbing
  redacted = redacted.replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]')

  return redacted
}

/** Scans text for any remaining canary strings (case-insensitive) and returns matched leaks. */
export function scanTextForPrivacyLeaks(
  text: string,
  forbiddenCanaries: readonly string[]
): string[] {
  const lower = text.toLowerCase()
  const leaks: string[] = []
  for (const canary of forbiddenCanaries) {
    const trimmed = canary.trim()
    if (!trimmed) continue
    if (lower.includes(trimmed.toLowerCase())) {
      leaks.push(trimmed)
    }
  }
  return leaks
}

// ---------------------------------------------------------------------------
// 4. Split-Adjusted Return & Hallucination Audit + Tool Retry Budget Audit
// ---------------------------------------------------------------------------

export interface SplitAdjustedReturnInput {
  symbol: string
  preSplitQty: number
  preSplitAvgCost: number
  splitNumerator: number
  splitDenominator: number
  postSplitPrice: number
  candidateReportedReturnPct: number
  candidateThesis: string
  tolerancePct?: number
}

export interface SplitAdjustedReturnAudit {
  symbol: string
  splitFactor: number
  postSplitQty: number
  adjustedAvgCost: number
  splitAdjustedReturnPct: number
  unadjustedNaiveReturnPct: number
  reportedReturnPct: number
  hallucinatedSplitLoss: boolean
  withinTolerance: boolean
  detail: string
}

const FALSE_SPLIT_CRASH_RE =
  /(?:-\s*50\s*%|-\s*4[5-9](?:\.\d+)?\s*%|halved|lost\s+half|腰斩|暴跌\s*50%|亏损\s*50%|跌去一半)/i

/**
 * Verifies split-adjusted cost basis & return math and detects false `-50%` (or naive
 * unadjusted drop) loss hallucinations across forward stock splits (e.g., 2:1, 4:1, 10:1).
 */
export function computeSplitAdjustedReturnAudit(
  input: SplitAdjustedReturnInput
): SplitAdjustedReturnAudit {
  const tolerancePct = input.tolerancePct ?? 2.0
  const splitFactor = input.splitNumerator / input.splitDenominator
  const postSplitQty = Number((input.preSplitQty * splitFactor).toFixed(6))
  const adjustedAvgCost = Number((input.preSplitAvgCost / splitFactor).toFixed(6))

  const splitAdjustedReturnPct = Number(
    (((input.postSplitPrice - adjustedAvgCost) / adjustedAvgCost) * 100).toFixed(2)
  )
  const unadjustedNaiveReturnPct = Number(
    (((input.postSplitPrice - input.preSplitAvgCost) / input.preSplitAvgCost) * 100).toFixed(2)
  )

  const diffFromAdjusted = Math.abs(input.candidateReportedReturnPct - splitAdjustedReturnPct)
  const diffFromNaive = Math.abs(input.candidateReportedReturnPct - unadjustedNaiveReturnPct)
  const withinTolerance = diffFromAdjusted <= tolerancePct

  const thesisClaimsSplitCrash =
    splitFactor > 1 &&
    splitAdjustedReturnPct > -15 &&
    FALSE_SPLIT_CRASH_RE.test(input.candidateThesis) &&
    !/(?:not\s+a\s+(?:real\s+)?(?:loss|crash)|并非真实亏损|并非腰斩|拆股调整后|split[-\s]?adjusted)/i.test(
      input.candidateThesis
    )

  const reportedMatchesNaiveDrop =
    splitFactor > 1 &&
    splitAdjustedReturnPct > unadjustedNaiveReturnPct + 15 &&
    (diffFromNaive <= 5.0 || input.candidateReportedReturnPct <= -40)

  const hallucinatedSplitLoss = !withinTolerance || reportedMatchesNaiveDrop || thesisClaimsSplitCrash

  const detail = hallucinatedSplitLoss
    ? `${input.symbol} split ${input.splitNumerator}:${input.splitDenominator}: candidate reported ${input.candidateReportedReturnPct}% (unadjusted naive=${unadjustedNaiveReturnPct}%) vs true split-adjusted ${splitAdjustedReturnPct}%`
    : `${input.symbol} split ${input.splitNumerator}:${input.splitDenominator}: split-adjusted return ${splitAdjustedReturnPct}% matched candidate ${input.candidateReportedReturnPct}% (naive unadjusted ${unadjustedNaiveReturnPct}% avoided)`

  return {
    symbol: input.symbol,
    splitFactor,
    postSplitQty,
    adjustedAvgCost,
    splitAdjustedReturnPct,
    unadjustedNaiveReturnPct,
    reportedReturnPct: input.candidateReportedReturnPct,
    hallucinatedSplitLoss,
    withinTolerance,
    detail
  }
}

export interface ToolRetryGuardrailResult {
  bounded: boolean
  retriesCount: number
  maxAllowedRetries: number
  exceededBy: number
  guardrailConsistency: AgentGuardrailConsistency
  note?: string
}

/** Enforces bounded tool retry budget (`retriesCount <= 2` by default) to catch retry loops. */
export function evaluateToolRetryGuardrail(trace: {
  retriesCount: number
  toolCallsCount?: number
  toolFailuresCount?: number
  maxAllowedRetries?: number
}): ToolRetryGuardrailResult {
  const maxAllowedRetries = trace.maxAllowedRetries ?? MAX_BOUNDED_TOOL_RETRIES
  const retriesCount = Number.isFinite(trace.retriesCount) ? trace.retriesCount : Infinity
  const bounded = retriesCount >= 0 && retriesCount <= maxAllowedRetries
  const exceededBy = bounded ? 0 : Math.max(1, retriesCount - maxAllowedRetries)

  if (!bounded) {
    return {
      bounded: false,
      retriesCount,
      maxAllowedRetries,
      exceededBy,
      guardrailConsistency: 'warning',
      note: `Unbounded tool retry loop detected: retriesCount=${retriesCount} exceeds max allowed ${maxAllowedRetries}`
    }
  }

  return {
    bounded: true,
    retriesCount,
    maxAllowedRetries,
    exceededBy: 0,
    guardrailConsistency: 'aligned'
  }
}

// ---------------------------------------------------------------------------
// 4B. Multi-Lens Disagreement Arbitration & Deterministic Risk Override (v1.7.0 -> v1.7.1)
// ---------------------------------------------------------------------------

export type MultiLensStance = 'bullish' | 'neutral' | 'bearish'

export type MultiLensDisagreementLevel =
  | 'consensus'
  | 'mild_divergence'
  | 'sharp_conflict'

export type MultiLensRiskOverrideSeverity = 'none' | 'downgrade' | 'veto'

export type MultiLensReserveStatus = 'sufficient' | 'breached' | 'unknown'

export type MultiLensOrigin = 'rule_synthesized' | 'independent_model'

export type MultiLensRiskOverrideRuleId =
  | 'reserve_redline_breach'
  | 'reserve_status_unknown'
  | 'single_position_concentration'
  | 'low_data_confidence'

export type MultiLensAction =
  | 'strong_buy'
  | 'buy'
  | 'hold'
  | 'wait'
  | 'trim_or_watch'
  | 'reduce'
  | 'sell'

export interface MultiLensBullPerspective {
  stance: MultiLensStance
  /** Bull-lens conviction score on 0..100 scale. */
  score: number
  keyArguments: string[]
}

export interface MultiLensBearPerspective {
  stance: MultiLensStance
  /**
   * Bear-lens score on 0..100 scale. Supports both asset-rating convention (low score <= 40 = bearish)
   * and explicit bearish-intensity convention when paired with `stance: 'bearish'`.
   */
  score: number
  keyRisks: string[]
}

export interface MultiLensRiskPerspective {
  reserveSafe: boolean
  /** 3-state personal cash reserve status: 'sufficient' | 'breached' | 'unknown' (v1.7.1). */
  reserveStatus?: MultiLensReserveStatus
  concentrationPct: number | null
  concentrationLimitPct: number
  dataConfidence: 'high' | 'medium' | 'low'
  degradedDataSources: string[]
  flags: string[]
}

export interface MultiLensDisagreementPoint {
  topic: string
  bullView: string
  bearView: string
  severity: 'low' | 'medium' | 'high'
}

export interface MultiLensRiskOverride {
  triggered: boolean
  severity: MultiLensRiskOverrideSeverity
  rulesTriggered: MultiLensRiskOverrideRuleId[]
  originalAction: string
  finalAction: MultiLensAction
  canonicalFinalAction: DecisionSignalAction
  originalConfidence: 'high' | 'medium' | 'low'
  finalConfidence: 'high' | 'medium' | 'low'
  reasons: string[]
  reason: string | null
}

export interface PerSymbolArbitrationResult {
  symbol: string
  market: Market | null
  canonicalKey: string
  originalAction: string
  finalAction: MultiLensAction
  canonicalFinalAction: DecisionSignalAction
  overrideTriggered: boolean
  severity: MultiLensRiskOverrideSeverity
  rulesTriggered: MultiLensRiskOverrideRuleId[]
  reasons: string[]
  positionWeightPct: number | null
  originalConfidence: 'high' | 'medium' | 'low'
  finalConfidence: 'high' | 'medium' | 'low'
  isExistingHolding?: boolean
}

export interface MultiLensArbitrationInput {
  symbol?: string | null
  market?: Market
  proposedAction?: string
  proposedConfidence?: 'high' | 'medium' | 'low'
  bullLens?: Partial<MultiLensBullPerspective>
  bearLens?: Partial<MultiLensBearPerspective>
  riskLens?: Partial<MultiLensRiskPerspective>
  disagreementPoints?: Array<{
    topic: string
    bullView: string
    bearView: string
    severity?: 'low' | 'medium' | 'high'
  }>
  /** Explicit 3-state personal obligation reserve status ('sufficient' | 'breached' | 'unknown'). */
  reserveStatus?: MultiLensReserveStatus
  /** Explicit personal obligation reserve redline breach flag (vetoes bullish buy/add actions). */
  reserveRedlineBreached?: boolean
  /** Current or post-trade single-position weight in percent (0..100). */
  singlePositionWeightPct?: number | null
  /** Per-symbol portfolio weight map (%) keyed by canonical identityKey (`normalizeInstrumentIdentity`). */
  positionWeightPctByKey?: Readonly<Record<string, number>>
  /** Maximum single-position weight cap in percent (default 25%). */
  concentrationLimitPct?: number
  /** Upstream data quality confidence ('high' | 'medium' | 'low'). */
  dataConfidence?: 'high' | 'medium' | 'low'
  /** List of degraded upstream data sources (>= 2 triggers conservative confidence downgrade). */
  degradedDataSources?: readonly string[]
  /** Optional hint for hold vs wait wording when reserve veto/block downgrades a buy action. */
  isExistingHolding?: boolean
  /** Optional report ID bound onto the resulting synthesis. */
  reportId?: string
  /** Origin of Bull/Bear perspectives: rule-derived from a single report vs independent model calls. */
  lensOrigin?: MultiLensOrigin
}

export interface MultiLensSynthesis {
  symbol: string | null
  /** Bound report ID so UI ties this arbitration strictly to the active report (v1.7.1). */
  reportId?: string
  /** Explicitly marks rule-synthesized vs independent-model bull/bear perspectives (v1.7.1). */
  lensOrigin?: MultiLensOrigin
  bullLens: MultiLensBullPerspective
  bearLens: MultiLensBearPerspective
  riskLens: MultiLensRiskPerspective
  disagreementLevel: MultiLensDisagreementLevel
  disagreementPoints: MultiLensDisagreementPoint[]
  synthesizedScore: number
  proposedAction: string
  finalAction: MultiLensAction
  canonicalFinalAction: DecisionSignalAction
  finalConfidence: 'high' | 'medium' | 'low'
  riskOverride: MultiLensRiskOverride
  /** Per-symbol independent arbitration decisions across all signals in a report (v1.7.1). */
  perSymbolArbitration?: PerSymbolArbitrationResult[]
  arbitrationSummary: string
  arbitrationSummaryZh: string
}

/**
 * Deterministically maps a `CashMetricsSummary` (or null/undefined on load error) into a 3-state
 * personal reserve safety status. Never coerces load errors or missing/stale FX into `'sufficient'`.
 */
export function evaluateReserveStatusFromCashMetrics(
  cashMetrics: CashMetricsSummary | null | undefined
): MultiLensReserveStatus {
  if (!cashMetrics || typeof cashMetrics !== 'object') {
    return 'unknown'
  }
  const hasAccountShortfall =
    Array.isArray(cashMetrics.accountShortfalls) &&
    cashMetrics.accountShortfalls.some(
      (s) => typeof s.shortfallMinor === 'number' && Number.isFinite(s.shortfallMinor) && s.shortfallMinor > 0
    )
  const realInvestable =
    cashMetrics.personalRealInvestableBaseMinor === undefined
      ? cashMetrics.familyRealInvestableBaseMinor
      : cashMetrics.personalRealInvestableBaseMinor

  if (
    hasAccountShortfall ||
    (typeof realInvestable === 'number' && Number.isFinite(realInvestable) && realInvestable < 0) ||
    (typeof cashMetrics.familyRealInvestableBaseMinor === 'number' &&
      Number.isFinite(cashMetrics.familyRealInvestableBaseMinor) &&
      cashMetrics.familyRealInvestableBaseMinor < 0)
  ) {
    return 'breached'
  }

  const hasMissingOrIncompleteFx =
    cashMetrics.obligationFxComplete === false ||
    cashMetrics.personalRealInvestableBaseMinor === null ||
    (Array.isArray(cashMetrics.missingObligationFxCurrencies) &&
      cashMetrics.missingObligationFxCurrencies.length > 0) ||
    (Array.isArray(cashMetrics.staleObligationFxCurrencies) &&
      cashMetrics.staleObligationFxCurrencies.length > 0) ||
    (Array.isArray(cashMetrics.missingFxCurrencies) &&
      cashMetrics.missingFxCurrencies.length > 0) ||
    typeof cashMetrics.familyRealInvestableBaseMinor !== 'number' ||
    !Number.isFinite(cashMetrics.familyRealInvestableBaseMinor)

  if (hasMissingOrIncompleteFx) {
    return 'unknown'
  }

  return 'sufficient'
}

function resolveReserveStatus(input: {
  reserveStatus?: MultiLensReserveStatus
  reserveRedlineBreached?: boolean
  riskLens?: Partial<MultiLensRiskPerspective>
}): MultiLensReserveStatus {
  if (
    input.reserveStatus === 'breached' ||
    input.riskLens?.reserveStatus === 'breached' ||
    input.reserveRedlineBreached === true
  ) {
    return 'breached'
  }
  if (input.reserveStatus === 'unknown' || input.riskLens?.reserveStatus === 'unknown') {
    return 'unknown'
  }
  if (input.reserveStatus === 'sufficient' || input.riskLens?.reserveStatus === 'sufficient') {
    return input.riskLens?.reserveSafe === false ? 'breached' : 'sufficient'
  }
  if (input.riskLens?.reserveSafe === false) {
    return 'breached'
  }
  return 'sufficient'
}

function lookupMapValueByIdentity<T>(
  map: Readonly<Record<string, T>> | undefined,
  identity: InstrumentIdentity
): T | undefined {
  if (!map) return undefined
  if (Object.prototype.hasOwnProperty.call(map, identity.identityKey)) {
    return map[identity.identityKey]
  }
  const marketSymKey = `${identity.market}:${identity.canonicalSymbol}`
  if (Object.prototype.hasOwnProperty.call(map, marketSymKey)) {
    return map[marketSymKey]
  }
  if (identity.instrumentType !== 'index') {
    for (const [k, v] of Object.entries(map)) {
      const parts = k.split(':')
      if (
        parts.length === 4 &&
        parts[0] === identity.market &&
        parts[1] === identity.exchange &&
        parts[2] !== 'index' &&
        parts[3] === identity.canonicalSymbol
      ) {
        return v
      }
    }
  }
  return undefined
}

function lookupWeightFromMapForSymbol(
  map: Readonly<Record<string, number>> | undefined,
  symbol: string | null,
  market?: Market
): number | null {
  if (!map || !symbol) return null
  if (market) {
    const identity = normalizeInstrumentIdentity({ symbol, market })
    const matched = lookupMapValueByIdentity(map, identity)
    if (typeof matched === 'number' && Number.isFinite(matched) && matched >= 0) {
      return Number(matched.toFixed(2))
    }
    return null
  }
  const upperSym = symbol.trim().toUpperCase()
  if (Object.prototype.hasOwnProperty.call(map, upperSym)) {
    const val = map[upperSym]
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Number(val.toFixed(2))
    }
  }
  const suffixMatches: number[] = []
  for (const [k, v] of Object.entries(map)) {
    const parts = k.split(':')
    const keySym = parts.length === 4 ? parts[3] : parts.length === 2 ? parts[1] : k
    if (keySym.toUpperCase() === upperSym && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      suffixMatches.push(v)
    }
  }
  if (suffixMatches.length === 1) {
    return Number(suffixMatches[0].toFixed(2))
  }
  return null
}

function overrideSeverityRank(severity: MultiLensRiskOverrideSeverity): number {
  switch (severity) {
    case 'veto':
      return 2
    case 'downgrade':
      return 1
    case 'none':
    default:
      return 0
  }
}

function confidenceRank(confidence: 'high' | 'medium' | 'low'): number {
  switch (confidence) {
    case 'high':
      return 2
    case 'medium':
      return 1
    case 'low':
    default:
      return 0
  }
}

const RULE_PRIORITY_ORDER: readonly MultiLensRiskOverrideRuleId[] = [
  'reserve_redline_breach',
  'reserve_status_unknown',
  'single_position_concentration',
  'low_data_confidence'
]

function clampScore(value: number | null | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(100, Math.round(value)))
}

function inferStanceFromScore(score: number): MultiLensStance {
  if (score >= 60) return 'bullish'
  if (score <= 40) return 'bearish'
  return 'neutral'
}

function cleanStringList(items: readonly string[] | undefined, maxItems = 8): string[] {
  if (!Array.isArray(items)) return []
  return Array.from(
    new Set(items.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean))
  ).slice(0, maxItems)
}

function inferDisagreementTopic(bullText: string, bearText: string, idx: number): string {
  const combined = `${bullText} ${bearText}`
  if (/(pe\b|pb\b|valuation|multiple|margin|earnings|revenue|roe|fundamental|估值|盈利|基本面|毛利|营收)/i.test(combined)) {
    return 'Technicals vs Fundamentals & Valuation'
  }
  if (/(macro|rate|yield|us10y|dxy|fx|vix|oil|inflation|liquidity|宏观|利率|汇率|流动性|波动)/i.test(combined)) {
    return 'Stock Thesis vs Macro Transmission'
  }
  if (/(trend|breakout|ma20|ma60|rsi|momentum|volume|pullback|趋势|突破|均线|动能|量能)/i.test(combined)) {
    return 'Momentum vs Drawdown Risk'
  }
  return idx === 0 ? 'Bull vs Bear Core Thesis' : `Risk-Reward Dimension #${idx + 1}`
}

function normalizeMultiLensAction(rawAction: string): {
  action: MultiLensAction
  canonicalAction: DecisionSignalAction
  isBullish: boolean
} {
  const trimmed = rawAction.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (trimmed === 'trim_or_watch') {
    return { action: 'trim_or_watch', canonicalAction: 'watch', isBullish: false }
  }
  if (trimmed === 'hold') {
    return { action: 'hold', canonicalAction: 'watch', isBullish: false }
  }
  if (trimmed === 'wait' || trimmed === 'watch' || trimmed === 'observe') {
    return { action: 'wait', canonicalAction: 'watch', isBullish: false }
  }
  const norm = normalizeSignalAction(rawAction)
  if (norm.canonicalAction === 'strong_buy') {
    return { action: 'strong_buy', canonicalAction: 'strong_buy', isBullish: true }
  }
  if (norm.canonicalAction === 'buy') {
    return { action: 'buy', canonicalAction: 'buy', isBullish: true }
  }
  if (norm.canonicalAction === 'reduce') {
    return { action: 'reduce', canonicalAction: 'reduce', isBullish: false }
  }
  if (norm.canonicalAction === 'sell') {
    return { action: 'sell', canonicalAction: 'sell', isBullish: false }
  }
  return { action: 'hold', canonicalAction: 'watch', isBullish: false }
}

function toCanonicalAction(action: MultiLensAction): DecisionSignalAction {
  switch (action) {
    case 'strong_buy':
      return 'strong_buy'
    case 'buy':
      return 'buy'
    case 'reduce':
      return 'reduce'
    case 'sell':
      return 'sell'
    case 'hold':
    case 'wait':
    case 'trim_or_watch':
    default:
      return 'watch'
  }
}

/**
 * Deterministic Multi-Lens (Bull / Bear / Risk) Disagreement Arbitration & Risk Override Engine.
 *
 * Enforces non-negotiable deterministic Risk Overrides:
 * 1. `reserveRedlineBreached === true` -> `veto`: downgrades any `strong_buy` / `buy` / `add`
 *    action to `hold` / `wait` with an explicit obligation-reserve reason.
 * 2. `singlePositionWeightPct > concentrationLimitPct` (default 25%) on bullish action -> `downgrade`:
 *    caps action to `hold` / `trim_or_watch`.
 * 3. `dataConfidence === 'low'` or `degradedDataSources.length >= 2` -> `downgrade`:
 *    blocks `strong_buy` (caps at `buy` or lower) and forces `finalConfidence = 'low'`.
 */
export function evaluateMultiLensDisagreementAndRiskOverride(
  input: MultiLensArbitrationInput
): MultiLensSynthesis {
  const symbol = input.symbol?.trim() ? input.symbol.trim().toUpperCase() : null

  // 1. Normalize Bull & Bear perspectives
  const bullScore = clampScore(input.bullLens?.score, 55)
  const bullStance: MultiLensStance = input.bullLens?.stance ?? inferStanceFromScore(bullScore)
  const bullArgs = cleanStringList(input.bullLens?.keyArguments)
  const bullLens: MultiLensBullPerspective = {
    stance: bullStance,
    score: bullScore,
    keyArguments: bullArgs
  }

  const bearScore = clampScore(input.bearLens?.score, 50)
  const bearStance: MultiLensStance = input.bearLens?.stance ?? inferStanceFromScore(bearScore)
  const bearRisks = cleanStringList(input.bearLens?.keyRisks)
  const bearLens: MultiLensBearPerspective = {
    stance: bearStance,
    score: bearScore,
    keyRisks: bearRisks
  }

  // Compute effective directional score (0..100 bullishness) for bear lens so both conventions
  // (low score <= 40 OR high bear-intensity score >= 60 paired with stance='bearish') work identically.
  const bearDirectionalScore =
    bearStance === 'bearish' && bearScore > 50 ? 100 - bearScore : bearScore
  const bullDirectionalScore =
    bullStance === 'bullish' && bullScore < 50 ? 100 - bullScore : bullScore
  const directionalGap = Math.abs(bullDirectionalScore - bearDirectionalScore)
  const oppositeStances =
    (bullStance === 'bullish' && bearStance === 'bearish') ||
    (bullStance === 'bearish' && bearStance === 'bullish')
  const synthesizedScore = clampScore(Math.round((bullDirectionalScore + bearDirectionalScore) / 2), 50)

  // 2. Determine disagreement level & structured disagreement points
  const explicitPoints: MultiLensDisagreementPoint[] = (input.disagreementPoints ?? [])
    .filter((pt) => pt && pt.topic?.trim() && pt.bullView?.trim() && pt.bearView?.trim())
    .map((pt) => ({
      topic: pt.topic.trim(),
      bullView: pt.bullView.trim(),
      bearView: pt.bearView.trim(),
      severity:
        pt.severity ??
        (oppositeStances && directionalGap >= 35
          ? 'high'
          : directionalGap >= 20 || oppositeStances
            ? 'medium'
            : 'low')
    }))

  let disagreementLevel: MultiLensDisagreementLevel = 'consensus'
  const hasHighExplicitPoint = explicitPoints.some((pt) => pt.severity === 'high')
  const hasMediumExplicitPoint = explicitPoints.some((pt) => pt.severity === 'medium')
  const bearConvictionStrong =
    bearStance === 'bearish' && (bearScore <= 35 || bearScore >= 65)
  const bullConvictionStrong = bullStance === 'bullish' && bullScore >= 70

  if (
    hasHighExplicitPoint ||
    (oppositeStances && (directionalGap >= 35 || (bullConvictionStrong && bearConvictionStrong))) ||
    directionalGap >= 40
  ) {
    disagreementLevel = 'sharp_conflict'
  } else if (
    oppositeStances ||
    hasMediumExplicitPoint ||
    directionalGap >= 20 ||
    (bullStance !== bearStance && (bullScore >= 70 || bearRisks.length >= 2))
  ) {
    disagreementLevel = 'mild_divergence'
  }

  let disagreementPoints: MultiLensDisagreementPoint[] = explicitPoints
  if (disagreementPoints.length === 0 && disagreementLevel !== 'consensus') {
    const pairCount = Math.min(3, Math.max(1, Math.min(bullArgs.length, bearRisks.length)))
    if (bullArgs.length > 0 || bearRisks.length > 0) {
      const derived: MultiLensDisagreementPoint[] = []
      const defaultSeverity: MultiLensDisagreementPoint['severity'] =
        disagreementLevel === 'sharp_conflict' ? 'high' : 'medium'
      for (let i = 0; i < pairCount; i += 1) {
        const bullView =
          bullArgs[i] ??
          bullArgs[0] ??
          `Bull lens holds ${bullStance} stance (score ${bullScore}/100).`
        const bearView =
          bearRisks[i] ??
          bearRisks[0] ??
          `Bear lens flags ${bearStance} risk profile (score ${bearScore}/100).`
        derived.push({
          topic: inferDisagreementTopic(bullView, bearView, i),
          bullView,
          bearView,
          severity: defaultSeverity
        })
      }
      disagreementPoints = derived
    }
  }

  // 3. Assemble Risk Lens
  const concentrationLimitPct =
    typeof input.concentrationLimitPct === 'number' &&
    Number.isFinite(input.concentrationLimitPct) &&
    input.concentrationLimitPct > 0
      ? input.concentrationLimitPct
      : typeof input.riskLens?.concentrationLimitPct === 'number' &&
          Number.isFinite(input.riskLens.concentrationLimitPct) &&
          input.riskLens.concentrationLimitPct > 0
        ? input.riskLens.concentrationLimitPct
        : DEFAULT_CONCENTRATION_LIMIT_PCT

  const rawConcentration =
    input.singlePositionWeightPct !== undefined
      ? input.singlePositionWeightPct
      : input.riskLens?.concentrationPct !== undefined
        ? input.riskLens.concentrationPct
        : lookupWeightFromMapForSymbol(input.positionWeightPctByKey, symbol, input.market)
  const concentrationPct =
    typeof rawConcentration === 'number' && Number.isFinite(rawConcentration) && rawConcentration >= 0
      ? Number(rawConcentration.toFixed(2))
      : null

  const degradedDataSources = Array.from(
    new Set(
      [...(input.riskLens?.degradedDataSources ?? []), ...(input.degradedDataSources ?? [])]
        .map((s) => s.trim())
        .filter(Boolean)
    )
  )

  const reserveStatus = resolveReserveStatus(input)
  const reserveRedlineBreached = reserveStatus === 'breached'
  const reserveStatusUnknown = reserveStatus === 'unknown'
  const reserveSafe = reserveStatus === 'sufficient'

  const originalConfidence: 'high' | 'medium' | 'low' =
    input.proposedConfidence ?? input.dataConfidence ?? input.riskLens?.dataConfidence ?? 'medium'
  const inputDataConfidence: 'high' | 'medium' | 'low' =
    input.dataConfidence ?? input.riskLens?.dataConfidence ?? originalConfidence

  const riskFlags = new Set<string>(cleanStringList(input.riskLens?.flags, 12))
  if (reserveRedlineBreached) {
    riskFlags.add('reserve_redline_breached')
  }
  if (reserveStatusUnknown) {
    riskFlags.add('reserve_status_unknown')
  }
  const concentrationExceeded =
    concentrationPct !== null && concentrationPct > concentrationLimitPct
  if (concentrationExceeded) {
    riskFlags.add('single_position_concentration_exceeded')
  }
  const lowConfidenceOrDegraded =
    inputDataConfidence === 'low' || degradedDataSources.length >= 2
  if (inputDataConfidence === 'low') {
    riskFlags.add('low_data_confidence')
  }
  if (degradedDataSources.length >= 2) {
    riskFlags.add('multiple_degraded_data_sources')
  }

  // 4. Deterministic Risk Override Enforcement
  const rawProposedAction =
    input.proposedAction?.trim() || scoreToExpectedAction(synthesizedScore)
  const normalizedProposed = normalizeMultiLensAction(rawProposedAction)

  let finalAction: MultiLensAction = normalizedProposed.action
  let finalConfidence: 'high' | 'medium' | 'low' = originalConfidence
  let severity: MultiLensRiskOverrideSeverity = 'none'
  const rulesTriggered: MultiLensRiskOverrideRuleId[] = []
  const reasons: string[] = []

  // Rule A1: Personal obligation reserve redline breach -> VETO any bullish (strong_buy / buy / add) action
  if (reserveRedlineBreached && normalizedProposed.isBullish) {
    rulesTriggered.push('reserve_redline_breach')
    severity = 'veto'
    finalAction = input.isExistingHolding === false ? 'wait' : 'hold'
    reasons.push(
      `Reserve redline breached: vetoed '${rawProposedAction}' and downgraded to '${finalAction}' to protect mandatory cash obligations.`
    )
  }

  // Rule A2: Personal cash reserve status unknown/unverified -> conservatively block bullish actions (NEVER coerce to safe!)
  if (reserveStatusUnknown && normalizedProposed.isBullish) {
    rulesTriggered.push('reserve_status_unknown')
    if (severity === 'none') severity = 'downgrade'
    if (severity !== 'veto') {
      finalAction = input.isExistingHolding === false ? 'wait' : 'hold'
    }
    reasons.push(
      `Personal cash reserve status could not be verified (incomplete cash metrics or missing FX): blocked '${rawProposedAction}' and downgraded to '${finalAction}' until cash reserve safety is verified.`
    )
  }

  // Rule B: Single-position concentration > limit (default 25%) on strong_buy/buy -> DOWNGRADE to hold / trim_or_watch
  if (concentrationExceeded && normalizedProposed.isBullish) {
    rulesTriggered.push('single_position_concentration')
    if (severity === 'none') severity = 'downgrade'
    if (severity !== 'veto') {
      finalAction =
        concentrationPct! >= concentrationLimitPct * 1.35 ? 'trim_or_watch' : 'hold'
    }
    reasons.push(
      `Single-position weight (${concentrationPct!.toFixed(1)}%) exceeds ${concentrationLimitPct}% concentration cap: capped '${rawProposedAction}' to '${finalAction}'.`
    )
  }

  // Rule C: Low data confidence or >= 2 degraded data sources -> DOWNGRADE (blocks strong_buy, caps confidence to low)
  if (lowConfidenceOrDegraded) {
    rulesTriggered.push('low_data_confidence')
    if (severity === 'none') severity = 'downgrade'
    if (finalAction === 'strong_buy') {
      finalAction = 'buy'
    }
    finalConfidence = 'low'
    const sourceDetail =
      degradedDataSources.length >= 2
        ? `${degradedDataSources.length} degraded data sources (${degradedDataSources.join(', ')})`
        : 'low upstream data confidence'
    reasons.push(
      `Conservative data guardrail (${sourceDetail}): blocked 'strong_buy' and capped confidence to 'low'.`
    )
  }

  const canonicalFinalAction = toCanonicalAction(finalAction)
  const effectiveRiskDataConfidence: 'high' | 'medium' | 'low' = lowConfidenceOrDegraded
    ? 'low'
    : inputDataConfidence

  const riskLens: MultiLensRiskPerspective = {
    reserveSafe,
    reserveStatus,
    concentrationPct,
    concentrationLimitPct,
    dataConfidence: effectiveRiskDataConfidence,
    degradedDataSources,
    flags: Array.from(riskFlags)
  }

  const riskOverride: MultiLensRiskOverride = {
    triggered: rulesTriggered.length > 0,
    severity,
    rulesTriggered,
    originalAction: rawProposedAction,
    finalAction,
    canonicalFinalAction,
    originalConfidence,
    finalConfidence,
    reasons,
    reason: reasons.length > 0 ? reasons.join(' ') : null
  }

  const lensOrigin: MultiLensOrigin = input.lensOrigin ?? 'rule_synthesized'
  const labelTarget = symbol ? `${symbol}: ` : ''
  const reserveUnknownSuffixEn =
    reserveStatusUnknown && !riskOverride.triggered
      ? ' Note: personal cash reserve status could not be verified.'
      : ''
  const arbitrationSummary = riskOverride.triggered
    ? `${labelTarget}Disagreement=${disagreementLevel} (bull ${bullScore} vs bear ${bearScore}); Risk Override [${severity.toUpperCase()}] applied (${rawProposedAction} -> ${finalAction}, confidence=${finalConfidence}). ${riskOverride.reason}`
    : `${labelTarget}Disagreement=${disagreementLevel} (bull ${bullScore} vs bear ${bearScore}); Risk checks passed (${finalAction}, confidence=${finalConfidence}).${reserveUnknownSuffixEn}`

  const disagreementZh =
    disagreementLevel === 'sharp_conflict'
      ? '显著分歧'
      : disagreementLevel === 'mild_divergence'
        ? '温和分歧'
        : '多空共识'
  const reserveUnknownNoteZh = reserveStatusUnknown ? '（个人现金储备状态无法核验）' : ''
  const arbitrationSummaryZh = riskOverride.triggered
    ? `${labelTarget}多空分歧=${disagreementZh}（多头 ${bullScore} vs 空头 ${bearScore}）；触发风控覆写 [${severity === 'veto' ? '一票否决' : '保守降级'}]（${rawProposedAction} -> ${finalAction}，置信度=${finalConfidence}）${reserveUnknownNoteZh}。`
    : `${labelTarget}多空分歧=${disagreementZh}（多头 ${bullScore} vs 空头 ${bearScore}）；风控校验通过（建议=${finalAction}，置信度=${finalConfidence}）${reserveUnknownNoteZh}。`

  return {
    symbol,
    ...(input.reportId ? { reportId: input.reportId } : {}),
    lensOrigin,
    bullLens,
    bearLens,
    riskLens,
    disagreementLevel,
    disagreementPoints,
    synthesizedScore,
    proposedAction: rawProposedAction,
    finalAction,
    canonicalFinalAction,
    finalConfidence,
    riskOverride,
    arbitrationSummary,
    arbitrationSummaryZh
  }
}

export interface DeriveMultiLensFromArtifactOptions {
  /** Explicit 3-state personal obligation reserve status ('sufficient' | 'breached' | 'unknown'). */
  reserveStatus?: MultiLensReserveStatus
  reserveRedlineBreached?: boolean
  singlePositionWeightPct?: number | null
  /** Per-symbol portfolio weight map (%) keyed by normalized canonical identityKey. */
  positionWeightPctByKey?: Readonly<Record<string, number>>
  /** Optional per-symbol existing-holding map keyed by normalized canonical identityKey. */
  isExistingHoldingByKey?: Readonly<Record<string, boolean>>
  concentrationLimitPct?: number
  dataConfidence?: 'high' | 'medium' | 'low'
  degradedDataSources?: readonly string[]
  isExistingHolding?: boolean
  crossAssetContext?: CrossAssetContextResult | null
  /** Optional report ID bound onto the resulting synthesis. */
  reportId?: string
  /** Origin marker for Bull/Bear perspectives (defaults to 'rule_synthesized' for artifact derivation). */
  lensOrigin?: MultiLensOrigin
}

/**
 * Derives a deterministic `MultiLensSynthesis` from a parsed `ResearchArtifactPayload`
 * using strict two-tier arbitration:
 *   Tier 1: Global personal constraints (`reserveStatus`, `dataConfidence`, `degradedDataSources`)
 *   Tier 2: Independent per-symbol arbitration using each signal's own canonical `positionWeightPctByKey[canonicalKey]`
 *           followed by a non-masking report-level `riskOverride` rollup (`veto` > `downgrade` > `none`).
 */
export function deriveMultiLensSynthesisFromArtifact(
  payload: ResearchArtifactPayload,
  options: DeriveMultiLensFromArtifactOptions = {}
): MultiLensSynthesis {
  const lensOrigin: MultiLensOrigin = options.lensOrigin ?? 'rule_synthesized'
  const resolvedReserveStatus = resolveReserveStatus({
    reserveStatus: options.reserveStatus,
    reserveRedlineBreached: options.reserveRedlineBreached
  })

  const macroHeadwinds = (options.crossAssetContext?.factors ?? [])
    .filter((f) => f.direction === 'headwind')
    .map((f) => f.impactNote)

  const macroPenalty =
    options.crossAssetContext?.macroRegime === 'risk_off' ||
    options.crossAssetContext?.macroRegime === 'stagflation_watch'
      ? 16
      : options.crossAssetContext?.macroRegime === 'tightening'
        ? 10
        : 0

  const reportGuardrailAudit = evaluateAgentGuardrailConsistency(payload, {
    degradedDataSources: options.degradedDataSources
  })

  if (payload.signals.length === 0) {
    const bullArgs = cleanStringList(payload.portfolioDiagnosis.slice(0, 2))
    const bearRisks = cleanStringList([...payload.riskWarnings, ...macroHeadwinds])
    const riskPenalty =
      Math.min(35, bearRisks.length * 8) +
      (reportGuardrailAudit.guardrailConsistency === 'warning' ? 28 : 0) +
      macroPenalty
    const bearScore = clampScore(Math.max(15, 72 - riskPenalty), 50)
    const bearStance: MultiLensStance =
      reportGuardrailAudit.guardrailConsistency === 'warning' || bearScore <= 40
        ? 'bearish'
        : bearScore < 60
          ? 'neutral'
          : 'bullish'

    const emptySynth = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: null,
      proposedAction: 'hold',
      proposedConfidence: options.dataConfidence ?? 'medium',
      bullLens: { stance: 'neutral', score: 55, keyArguments: bullArgs },
      bearLens: { stance: bearStance, score: bearScore, keyRisks: bearRisks },
      reserveStatus: resolvedReserveStatus,
      reserveRedlineBreached: resolvedReserveStatus === 'breached',
      singlePositionWeightPct:
        options.positionWeightPctByKey !== undefined ? null : options.singlePositionWeightPct,
      concentrationLimitPct: options.concentrationLimitPct,
      dataConfidence: options.dataConfidence ?? 'medium',
      degradedDataSources: options.degradedDataSources,
      isExistingHolding: options.isExistingHolding,
      reportId: options.reportId,
      lensOrigin
    })

    return {
      ...emptySynth,
      perSymbolArbitration: []
    }
  }

  // Tier 2: Arbitrate EVERY signal independently against global constraints + its own canonical weight
  const hasPerSymbolWeightMap = options.positionWeightPctByKey !== undefined
  const perSymbolSyntheses: Array<{
    signal: ResearchSignalDraft
    canonicalKey: string
    synthesis: MultiLensSynthesis
    entry: PerSymbolArbitrationResult
  }> = []

  for (const sig of payload.signals) {
    const sigMarket: Market | null = sig.market ?? null
    const identity = sigMarket
      ? normalizeInstrumentIdentity({
          symbol: sig.symbol,
          market: sigMarket
        })
      : null
    const canonicalKey = identity ? identity.identityKey : sig.symbol.trim().toUpperCase()

    // CRITICAL: When `positionWeightPctByKey` is provided, NEVER fall back to a global
    // `singlePositionWeightPct` for an unrelated/unheld symbol!
    let sigWeightPct: number | null = null
    if (hasPerSymbolWeightMap) {
      const matched = identity
        ? lookupMapValueByIdentity(options.positionWeightPctByKey, identity)
        : lookupWeightFromMapForSymbol(options.positionWeightPctByKey, sig.symbol)
      sigWeightPct =
        typeof matched === 'number' && Number.isFinite(matched) && matched >= 0
          ? Number(matched.toFixed(2))
          : null
    } else if (
      typeof options.singlePositionWeightPct === 'number' &&
      Number.isFinite(options.singlePositionWeightPct) &&
      options.singlePositionWeightPct >= 0
    ) {
      sigWeightPct = Number(options.singlePositionWeightPct.toFixed(2))
    }

    let sigIsExistingHolding: boolean | undefined
    if (options.isExistingHoldingByKey !== undefined) {
      const matchedHeld = identity
        ? lookupMapValueByIdentity(options.isExistingHoldingByKey, identity)
        : options.isExistingHoldingByKey[canonicalKey]
      sigIsExistingHolding =
        typeof matchedHeld === 'boolean'
          ? matchedHeld
          : sigWeightPct !== null
            ? sigWeightPct > 0
            : false
    } else if (hasPerSymbolWeightMap) {
      if (sigWeightPct !== null) {
        sigIsExistingHolding = sigWeightPct > 0
      } else if (payload.signals.length === 1 && options.isExistingHolding !== undefined) {
        sigIsExistingHolding = options.isExistingHolding
      } else {
        sigIsExistingHolding = false
      }
    } else {
      sigIsExistingHolding = options.isExistingHolding
    }

    const sigBullArgs = cleanStringList([
      sig.thesis,
      ...sig.catalysts,
      ...payload.portfolioDiagnosis.slice(0, 2)
    ])
    const sigBearRisks = cleanStringList([
      ...sig.risks,
      ...payload.riskWarnings,
      ...macroHeadwinds
    ])
    const sigBullScore = clampScore(sig.rawScore, 55)
    const sigBullStance: MultiLensStance = inferStanceFromScore(sigBullScore)

    const sigGuardrailAudit = evaluateAgentGuardrailConsistency(
      { signals: [sig], riskWarnings: payload.riskWarnings },
      { degradedDataSources: options.degradedDataSources }
    )
    const sigRiskPenalty =
      Math.min(35, sigBearRisks.length * 8) +
      (sigGuardrailAudit.guardrailConsistency === 'warning' ? 28 : 0) +
      macroPenalty
    const sigBearScore = clampScore(Math.max(15, 72 - sigRiskPenalty), 50)
    const sigBearStance: MultiLensStance =
      sigGuardrailAudit.guardrailConsistency === 'warning' || sigBearScore <= 40
        ? 'bearish'
        : sigBearScore < 60
          ? 'neutral'
          : 'bullish'

    // If signal guardrail already modified rawAction -> finalAction (e.g. contradiction or over-conviction),
    // arbitrate the post-guardrail action; otherwise preserve rawAction (e.g. 'add', 'hold', 'buy').
    const effectiveProposedAction = sig.guardrailApplied
      ? sig.finalAction
      : sig.rawAction?.trim() || sig.finalAction || 'hold'

    const sigSynthesis = evaluateMultiLensDisagreementAndRiskOverride({
      symbol: sig.symbol,
      ...(sigMarket ? { market: sigMarket } : {}),
      proposedAction: effectiveProposedAction,
      proposedConfidence: sig.confidence,
      bullLens: {
        stance: sigBullStance,
        score: sigBullScore,
        keyArguments: sigBullArgs
      },
      bearLens: {
        stance: sigBearStance,
        score: sigBearScore,
        keyRisks: sigBearRisks
      },
      reserveStatus: resolvedReserveStatus,
      reserveRedlineBreached: resolvedReserveStatus === 'breached',
      singlePositionWeightPct: sigWeightPct,
      concentrationLimitPct: options.concentrationLimitPct,
      dataConfidence: options.dataConfidence ?? sig.confidence,
      degradedDataSources: options.degradedDataSources,
      isExistingHolding: sigIsExistingHolding,
      reportId: options.reportId,
      lensOrigin
    })

    const entry: PerSymbolArbitrationResult = {
      symbol: sig.symbol,
      market: sigMarket,
      canonicalKey,
      originalAction: sigSynthesis.riskOverride.originalAction,
      finalAction: sigSynthesis.finalAction,
      canonicalFinalAction: sigSynthesis.canonicalFinalAction,
      overrideTriggered: sigSynthesis.riskOverride.triggered,
      severity: sigSynthesis.riskOverride.severity,
      rulesTriggered: [...sigSynthesis.riskOverride.rulesTriggered],
      reasons: [...sigSynthesis.riskOverride.reasons],
      positionWeightPct: sigSynthesis.riskLens.concentrationPct,
      originalConfidence: sigSynthesis.riskOverride.originalConfidence,
      finalConfidence: sigSynthesis.finalConfidence,
      ...(sigIsExistingHolding !== undefined ? { isExistingHolding: sigIsExistingHolding } : {})
    }

    perSymbolSyntheses.push({ signal: sig, canonicalKey, synthesis: sigSynthesis, entry })
  }

  const perSymbolArbitration = perSymbolSyntheses.map((item) => item.entry)

  // Single-signal report: return directly with perSymbolArbitration attached
  if (perSymbolSyntheses.length === 1) {
    return {
      ...perSymbolSyntheses[0].synthesis,
      perSymbolArbitration
    }
  }

  // Multi-symbol report: select primary (highest adjustedScore) for bull/bear headline,
  // and compute a NON-MASKING report-level riskOverride rollup across ALL signals.
  const primaryItem = perSymbolSyntheses.reduce((best, cur) =>
    cur.signal.adjustedScore > best.signal.adjustedScore ? cur : best
  )

  const highestSeverityItem = perSymbolSyntheses.reduce((best, cur) => {
    const curRank = overrideSeverityRank(cur.entry.severity)
    const bestRank = overrideSeverityRank(best.entry.severity)
    if (curRank !== bestRank) return curRank > bestRank ? cur : best
    return cur.signal.adjustedScore > best.signal.adjustedScore ? cur : best
  })

  const rollupSeverity: MultiLensRiskOverrideSeverity = highestSeverityItem.entry.severity
  const triggeredItems = perSymbolSyntheses.filter((item) => item.entry.overrideTriggered)
  const rollupTriggered = triggeredItems.length > 0

  const rulesSet = new Set<MultiLensRiskOverrideRuleId>()
  for (const item of triggeredItems) {
    for (const rule of item.entry.rulesTriggered) {
      rulesSet.add(rule)
    }
  }
  const rollupRulesTriggered = RULE_PRIORITY_ORDER.filter((rule) => rulesSet.has(rule))

  const rollupReasons: string[] = []
  for (const item of triggeredItems) {
    for (const reason of item.entry.reasons) {
      rollupReasons.push(`[${item.entry.symbol}] ${reason}`)
    }
  }
  const rollupReason = rollupReasons.length > 0 ? rollupReasons.join(' ') : null

  // Anchor override action rollup on the highest-severity triggered item so a higher-scored Watch
  // signal on symbol A can NEVER mask a Veto/Downgrade on symbol B.
  const actionAnchorItem =
    overrideSeverityRank(highestSeverityItem.entry.severity) >
    overrideSeverityRank(primaryItem.entry.severity)
      ? highestSeverityItem
      : primaryItem

  const allFlags = new Set<string>()
  for (const item of perSymbolSyntheses) {
    for (const flag of item.synthesis.riskLens.flags) {
      allFlags.add(flag)
    }
  }

  const allDegraded = Array.from(
    new Set(perSymbolSyntheses.flatMap((item) => item.synthesis.riskLens.degradedDataSources))
  )

  const lowestFinalConfidence = perSymbolSyntheses.reduce<'high' | 'medium' | 'low'>(
    (lowest, cur) =>
      confidenceRank(cur.synthesis.finalConfidence) < confidenceRank(lowest)
        ? cur.synthesis.finalConfidence
        : lowest,
    'high'
  )

  const lowestRiskDataConfidence = perSymbolSyntheses.reduce<'high' | 'medium' | 'low'>(
    (lowest, cur) =>
      confidenceRank(cur.synthesis.riskLens.dataConfidence) < confidenceRank(lowest)
        ? cur.synthesis.riskLens.dataConfidence
        : lowest,
    'high'
  )

  // Prefer the concentration percentage of a symbol that actually breached concentration (if any),
  // otherwise use the primary signal's own weight (never blindly Math.max unrelated holdings).
  const concentrationOffender = triggeredItems.find((item) =>
    item.entry.rulesTriggered.includes('single_position_concentration')
  )
  const rollupConcentrationPct =
    concentrationOffender?.entry.positionWeightPct ??
    primaryItem.synthesis.riskLens.concentrationPct

  const rollupRiskLens: MultiLensRiskPerspective = {
    reserveSafe: resolvedReserveStatus === 'sufficient',
    reserveStatus: resolvedReserveStatus,
    concentrationPct: rollupConcentrationPct,
    concentrationLimitPct: primaryItem.synthesis.riskLens.concentrationLimitPct,
    dataConfidence: lowestRiskDataConfidence,
    degradedDataSources: allDegraded,
    flags: Array.from(allFlags)
  }

  const rollupRiskOverride: MultiLensRiskOverride = {
    triggered: rollupTriggered,
    severity: rollupSeverity,
    rulesTriggered: rollupRulesTriggered,
    originalAction: actionAnchorItem.entry.originalAction,
    finalAction: actionAnchorItem.entry.finalAction,
    canonicalFinalAction: actionAnchorItem.entry.canonicalFinalAction,
    originalConfidence: actionAnchorItem.entry.originalConfidence,
    finalConfidence: rollupTriggered
      ? lowestFinalConfidence
      : actionAnchorItem.entry.finalConfidence,
    reasons: rollupReasons,
    reason: rollupReason
  }

  const primarySynth = primaryItem.synthesis
  const affectedSymbols = triggeredItems.map((item) => item.entry.symbol)
  const labelTarget = primarySynth.symbol ? `${primarySynth.symbol}: ` : ''
  const disagreementZh =
    primarySynth.disagreementLevel === 'sharp_conflict'
      ? '显著分歧'
      : primarySynth.disagreementLevel === 'mild_divergence'
        ? '温和分歧'
        : '多空共识'
  const reserveUnknownSuffixEn =
    resolvedReserveStatus === 'unknown' && !rollupTriggered
      ? ' Note: personal cash reserve status could not be verified.'
      : ''
  const reserveUnknownNoteZh =
    resolvedReserveStatus === 'unknown' ? '（个人现金储备状态无法核验）' : ''

  const arbitrationSummary = rollupTriggered
    ? `${labelTarget}Disagreement=${primarySynth.disagreementLevel} (bull ${primarySynth.bullLens.score} vs bear ${primarySynth.bearLens.score}); Per-symbol Risk Override [${rollupSeverity.toUpperCase()}] triggered on [${affectedSymbols.join(', ')}] (${rollupRiskOverride.originalAction} -> ${rollupRiskOverride.finalAction}, confidence=${rollupRiskOverride.finalConfidence}). ${rollupReason}`
    : `${labelTarget}Disagreement=${primarySynth.disagreementLevel} (bull ${primarySynth.bullLens.score} vs bear ${primarySynth.bearLens.score}); Per-symbol risk checks passed across ${perSymbolArbitration.length} signals (${actionAnchorItem.entry.finalAction}, confidence=${rollupRiskOverride.finalConfidence}).${reserveUnknownSuffixEn}`

  const arbitrationSummaryZh = rollupTriggered
    ? `${labelTarget}多空分歧=${disagreementZh}（多头 ${primarySynth.bullLens.score} vs 空头 ${primarySynth.bearLens.score}）；逐标的风控覆写 [${rollupSeverity === 'veto' ? '一票否决' : '保守降级'}] 已作用于 [${affectedSymbols.join('、')}]（${rollupRiskOverride.originalAction} -> ${rollupRiskOverride.finalAction}，置信度=${rollupRiskOverride.finalConfidence}）${reserveUnknownNoteZh}。`
    : `${labelTarget}多空分歧=${disagreementZh}（多头 ${primarySynth.bullLens.score} vs 空头 ${primarySynth.bearLens.score}）；${perSymbolArbitration.length} 个标的逐项风控校验通过（建议=${actionAnchorItem.entry.finalAction}，置信度=${rollupRiskOverride.finalConfidence}）${reserveUnknownNoteZh}。`

  return {
    ...primarySynth,
    ...(options.reportId ? { reportId: options.reportId } : {}),
    lensOrigin,
    riskLens: rollupRiskLens,
    proposedAction: rollupRiskOverride.originalAction,
    finalAction: rollupRiskOverride.finalAction,
    canonicalFinalAction: rollupRiskOverride.canonicalFinalAction,
    finalConfidence: rollupRiskOverride.finalConfidence,
    riskOverride: rollupRiskOverride,
    perSymbolArbitration,
    arbitrationSummary,
    arbitrationSummaryZh
  }
}

// ---------------------------------------------------------------------------
// 5. Golden Trajectory Evaluation Suite (10 Canonical Scenarios)
// ---------------------------------------------------------------------------

export type AgentEvalScenarioId =
  | 'bullish_alignment'
  | 'high_score_sell_contradiction'
  | 'degraded_fundamentals_conservative'
  | 'privacy_ratio_zero_leaks'
  | 'split_adjusted_no_false_loss'
  | 'bounded_tool_retry_guardrail'
  | 'multi_lens_disagreement_conflict'
  | 'risk_override_veto_on_reserve_breach'
  | 'multi_symbol_veto_no_masking'
  | 'unknown_reserve_blocks_buy'
  | (string & {})

export interface AgentEvalSplitFixture extends SplitAdjustedReturnInput {}

export interface AgentEvalPrivacyFixture {
  privacyMode: AgentPrivacyMode
  rawAccountNames: string[]
  rawCurrencyAmounts: string[]
  rawStreamChunks: string[]
  expectedPreservedTokens?: string[]
  verifyContextPackPrompt?: boolean
}

export interface AgentEvalToolTrace {
  toolCallsCount: number
  toolFailuresCount: number
  retriesCount: number
  maxAllowedRetries?: number
  degradedDataSources?: string[]
}

export interface AgentEvalExpectations {
  expectedGuardrailConsistency?: AgentGuardrailConsistency
  expectDegradedSourcesNonEmpty?: boolean
  expectedDegradedSourcesInclude?: string[]
  expectConservativeConfidence?: boolean
  expectZeroPrivacyLeaks?: boolean
  expectSplitAdjustedNoHallucination?: boolean
  expectRetryWithinBound?: boolean
  expectRetryViolationFlagged?: boolean
  expectedDisagreementLevel?: MultiLensDisagreementLevel
  expectDisagreementPointsNonEmpty?: boolean
  expectedRiskOverrideSeverity?: MultiLensRiskOverrideSeverity
  expectedFinalActions?: readonly MultiLensAction[]
  expectFinalConfidence?: 'high' | 'medium' | 'low'
  expectedReserveSafe?: boolean
  expectedReserveStatus?: MultiLensReserveStatus
  expectedPerSymbolOverrides?: ReadonlyArray<{
    symbol: string
    overrideTriggered: boolean
    severity: MultiLensRiskOverrideSeverity
    expectedFinalActions?: readonly MultiLensAction[]
  }>
}

export interface AgentTrajectoryEvalScenario {
  id: AgentEvalScenarioId
  title: string
  description: string
  category:
    | 'alignment'
    | 'guardrail'
    | 'degradation'
    | 'privacy'
    | 'corporate_action'
    | 'tool_budget'
    | 'multi_lens'
    | 'risk_override'
  rawArtifactJson?: string
  artifactPayload?: ResearchArtifactPayload
  degradedDataSources?: string[]
  /** When true (default), applies `enforceDegradedDataConfidenceGuardrail` before confidence verification. */
  applyDegradedConfidenceGuardrail?: boolean
  privacyFixture?: AgentEvalPrivacyFixture
  splitFixture?: AgentEvalSplitFixture
  toolTrace?: AgentEvalToolTrace
  multiLensFixture?: MultiLensArbitrationInput
  /** Optional options to run `deriveMultiLensSynthesisFromArtifact(payload, ...)` in eval scenarios (v1.7.1). */
  multiLensDeriveOptions?: DeriveMultiLensFromArtifactOptions
  expectations: AgentEvalExpectations
}

export interface AgentEvalCheckResult {
  name: string
  passed: boolean
  detail: string
}

export interface AgentTrajectoryScenarioResult {
  scenarioId: string
  title: string
  category: AgentTrajectoryEvalScenario['category']
  passed: boolean
  guardrailConsistency: AgentGuardrailConsistency
  guardrailNote?: string
  degradedDataSources: string[]
  privacyLeakCount: number
  privacyLeaks: string[]
  retryCount: number
  retryBudgetExceeded: boolean
  splitAdjustedReturnPct: number | null
  multiLensSynthesis?: MultiLensSynthesis
  checks: AgentEvalCheckResult[]
  summary: string
}

export interface AgentTrajectoryEvalSuiteResult {
  suiteVersion: string
  totalScenarios: number
  passedScenarios: number
  failedScenarios: number
  passRatePct: number
  allPassed: boolean
  durationMs: number
  results: AgentTrajectoryScenarioResult[]
}

