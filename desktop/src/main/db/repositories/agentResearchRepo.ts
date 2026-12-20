// Local Agent Research Reports, Decision Signals, 3d/7d/30d/60d Auditable Outcomes
// & Research Memory repository (Schema v7 -> v9, v0.11). Enforces instrument-level identity
// (preventing cross-market symbol collisions), strict Asia/Shanghai UTC+8 anti-lookahead
// availability cutoffs, authoritative market baseline pricing, benchmark excess return,
// MFE/MAE excursion tracking, and as-of active-signal date filtering.

import crypto from 'node:crypto'
import type {
  AgentPrivacyMode,
  AgentProviderId,
  CurrencyCode,
  DecisionSignalAction,
  DecisionSignalRecord,
  DecisionSignalStatsResult,
  DecisionSignalStatus,
  Market,
  MarketCacheStatus,
  OhlcvAdjustmentMode,
  OhlcvBarRecord,
  PriceUnit,
  ProfileId,
  ResearchArtifactPayload,
  ResearchArtifactRecord,
  ResearchMemoryRecord,
  SignalHorizonEvaluation,
  SignalOutcomeHorizon,
  SignalOutcomeVerdict,
  StrategyLensId,
  SymbolThesisDriftAccuracyBucket,
  SymbolThesisDriftPoint,
  SymbolThesisDriftResult,
  ViewScope
} from '../../../shared/types/domain'
import { SIGNAL_OUTCOME_HORIZONS } from '../../../shared/types/domain'
import type {
  EvaluateDecisionSignalOutcomesInput,
  EvaluateDecisionSignalOutcomesResult,
  GetDecisionSignalStatsInput,
  ListDecisionSignalsInput,
  ListResearchMemoryInput,
  ListResearchReportsInput,
  RunLocalAgentAnalysisResult,
  UpdateDecisionSignalStatusInput
} from '../../../shared/types/ipc'
import {
  HORIZON_DAYS,
  addCalendarDays,
  addWeekdayTradingDays,
  canTransitionSignalStatus,
  computeDecisionSignalStats,
  createInitialSignalOutcomes,
  evaluateSignalOutcome,
  findExpiredActiveSignals,
  reconcileActiveSignalsOnNewSignal
} from '../../../shared/engine/decisionSignals'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import type { AgentPromptScopeBinding } from '../../../shared/engine/agentContext'
import { getAppLocale, tShared } from '../../../shared/i18n/core'
import { META_KEYS } from '../schema'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryOptions, type RepositoryWriteGate } from './settingsAlertsRepo'

export interface MarketCacheReadLike {
  getBars(input: {
    market: Market
    symbol: string
    adjMode?: OhlcvAdjustmentMode
    limit?: number
    fromDate?: string
    toDate?: string
  }): OhlcvBarRecord[]
  addTradingDays(
    market: Market,
    startDate: string,
    tradingDays: number
  ): { targetDate: string; calendarMode: 'trading_day' | 'calendar_day' }
  getStatus?: () => MarketCacheStatus
}

export interface AgentResearchRepositoryOptions extends RepositoryOptions {
  marketCache?: MarketCacheReadLike | null
}

export interface ListResearchMemoryQuery extends ListResearchMemoryInput {
  /** Optional strict anti-lookahead upper bound (`as_of_date <= asOfDate`). */
  asOfDate?: string
  /** Optional list of symbols to filter by (`UPPER(symbol) IN (...)`). */
  symbols?: readonly string[]
}

export interface SaveAnalysisResultArgs {
  payload: ResearchArtifactPayload
  warnings: string[]
  provider: AgentProviderId
  modelLabel: string | null
  strategyLens: StrategyLensId
  scope: ViewScope
  groupScopeKey: string
  privacyMode: AgentPrivacyMode
  includeAmounts: boolean
  asOfDate: string
  rawResponseText: string | null
  promptHash: string
  contextPackSummary: unknown
  /** Optional focus-symbol allowlist enforced on persisted signals for watchlist_batch / single_symbol runs. */
  allowedFocusSymbols?: string[]
  /** Optional market-aware scope binding & ratio-only reverse symbol map (main-process only). */
  scopeBinding?: AgentPromptScopeBinding | null
}

export interface InstrumentLookupIdentity {
  assetId?: string | null
  symbol: string
  market?: Market | null
  currency?: CurrencyCode | null
  priceUnit?: PriceUnit | null
}

interface ResolvedInstrument {
  ambiguous: boolean
  assetId: string | null
  instrumentId: string | null
  market: Market | null
  currency: CurrencyCode | null
  priceUnit: PriceUnit | null
}

interface ReportRow {
  id: string
  profile: ProfileId
  target_type: string
  symbol: string | null
  asset_name: string | null
  strategy_lens: StrategyLensId
  provider: AgentProviderId
  model_label: string | null
  scope: ViewScope
  group_scope_key: string
  privacy_mode: AgentPrivacyMode
  include_amounts: number
  as_of_date: string
  title: string
  summary: string
  artifact_json: string
  raw_response_text: string | null
  prompt_hash: string
  signal_count: number
  created_at: string
}

interface SignalRow {
  id: string
  report_id: string
  asset_id: string | null
  symbol: string
  asset_name: string
  market: Market | null
  currency: CurrencyCode | null
  price_unit: PriceUnit | null
  strategy_lens: StrategyLensId
  raw_score: number
  adjusted_score: number
  raw_action: string
  final_action: DecisionSignalAction
  guardrail_applied: number
  guardrail_reason: string | null
  confidence: 'high' | 'medium' | 'low'
  thesis: string
  invalidation_condition: string | null
  status: DecisionSignalStatus
  status_reason: string | null
  horizon_days: number
  entry_date: string
  entry_price_scaled: number | null
  entry_currency: string | null
  target_price_scaled: number | null
  stop_loss_price_scaled: number | null
  expires_at: string | null
  invalidated_by_signal_id: string | null
  invalidation_reason: string | null
  created_at: string
  updated_at: string
}

interface OutcomeRow {
  id: string
  signal_id: string
  horizon: SignalOutcomeHorizon
  horizon_days: number
  target_eval_date: string
  observed_date: string | null
  evaluated_at: string | null
  observed_price_scaled: number | null
  return_bps: number | null
  outcome_status: SignalOutcomeVerdict
  eval_calendar_mode?: 'trading_day' | 'calendar_day' | null
  baseline_price_scaled?: number | null
  benchmark_code?: string | null
  benchmark_return_bps?: number | null
  excess_return_bps?: number | null
  mfe_bps?: number | null
  mae_bps?: number | null
}

interface ResearchMemoryRow {
  id: string
  symbol: string
  market: Market | null
  strategy_lens: StrategyLensId
  report_id: string | null
  signal_id: string | null
  as_of_date: string
  action: DecisionSignalAction
  adjusted_score: number
  thesis_summary: string
  invalidation_condition: string | null
  key_risks_json: string
  key_catalysts_json: string
  technical_regime: string | null
  outcome_30d_verdict: SignalOutcomeVerdict | null
  outcome_30d_return_bps: number | null
  created_at: string
}

const DEFAULT_BENCHMARK_CODE_BY_MARKET: Readonly<Partial<Record<Market, string>>> = {
  CN_A: 'CSI300',
  CN_ETF: 'CSI300',
  CN_OTC_FUND: 'CSI300',
  HK: 'HSI',
  US: 'SP500',
  JP: 'N225',
  KR: 'KOSPI',
  GOLD_CN: 'GOLD_CN',
  GOLD_INTL: 'GOLD_INTL'
}

const BENCHMARK_CODE_TO_CACHE_TARGET: Readonly<
  Record<string, { market: Market; symbol: string }>
> = {
  CSI300: { market: 'CN_A', symbol: '000300' },
  CSIDIV: { market: 'CN_A', symbol: '000922' },
  HSI: { market: 'HK', symbol: '^HSI' },
  SP500: { market: 'US', symbol: '^GSPC' },
  NDX100: { market: 'US', symbol: '^NDX' },
  N225: { market: 'JP', symbol: '^N225' },
  KOSPI: { market: 'KR', symbol: '^KS11' },
  GOLD_CN: { market: 'GOLD_CN', symbol: 'AU9999' },
  GOLD_INTL: { market: 'GOLD_INTL', symbol: 'XAUUSD' }
}

export function resolveDefaultBenchmarkCodeForMarket(
  market: Market | null | undefined
): string | null {
  if (!market) return null
  return DEFAULT_BENCHMARK_CODE_BY_MARKET[market] ?? null
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string')
    }
  } catch {
    // ignore malformed json
  }
  return []
}

function mapResearchMemoryRow(r: ResearchMemoryRow): ResearchMemoryRecord {
  return {
    id: r.id,
    symbol: r.symbol,
    market: r.market,
    strategyLens: r.strategy_lens,
    reportId: r.report_id,
    signalId: r.signal_id,
    asOfDate: r.as_of_date,
    action: r.action,
    adjustedScore: r.adjusted_score,
    thesisSummary: r.thesis_summary,
    invalidationCondition: r.invalidation_condition,
    keyRisks: safeParseStringArray(r.key_risks_json),
    keyCatalysts: safeParseStringArray(r.key_catalysts_json),
    technicalRegime: r.technical_regime,
    outcome30dVerdict: r.outcome_30d_verdict,
    outcome30dReturnBps: r.outcome_30d_return_bps,
    createdAt: r.created_at
  }
}

const EMPTY_PAYLOAD_FALLBACK = (title: string, summary: string): ResearchArtifactPayload => ({
  schemaVersion: 1,
  title,
  summary,
  marketRegime: tShared(getAppLocale(), 'agent:unspecified'),
  portfolioDiagnosis: [],
  actionPlan: [],
  riskWarnings: [],
  signals: [],
  disclaimer: ''
})

function safeParsePayload(raw: string, title: string, summary: string): ResearchArtifactPayload {
  try {
    const parsed = JSON.parse(raw) as ResearchArtifactPayload
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.signals)) {
      return parsed
    }
  } catch {
    // fall through
  }
  return EMPTY_PAYLOAD_FALLBACK(title, summary)
}

function mapReportRow(r: ReportRow): ResearchArtifactRecord {
  return {
    id: r.id,
    profile: r.profile,
    provider: r.provider,
    modelLabel: r.model_label,
    strategyLens: r.strategy_lens,
    scope: r.scope,
    groupScopeKey: r.group_scope_key,
    privacyMode: r.privacy_mode,
    asOfDate: r.as_of_date,
    title: r.title,
    summary: r.summary,
    payload: safeParsePayload(r.artifact_json, r.title, r.summary),
    rawResponseText: r.raw_response_text,
    promptHash: r.prompt_hash,
    signalCount: r.signal_count,
    createdAt: r.created_at
  }
}

function emptyOutcomes(entryDate: string): Record<SignalOutcomeHorizon, SignalHorizonEvaluation> {
  return createInitialSignalOutcomes(entryDate)
}

function mapOutcomeRow(o: OutcomeRow): SignalHorizonEvaluation {
  return {
    horizon: o.horizon,
    targetDate: o.target_eval_date,
    observedDate: o.observed_date,
    observedPriceScaled: o.observed_price_scaled,
    returnBps: o.return_bps,
    verdict: o.outcome_status,
    evaluatedAt: o.evaluated_at,
    calendarMode: o.eval_calendar_mode ?? 'trading_day',
    baselinePriceScaled: o.baseline_price_scaled ?? null,
    benchmarkCode: o.benchmark_code ?? null,
    benchmarkReturnBps: o.benchmark_return_bps ?? null,
    excessReturnBps: o.excess_return_bps ?? null,
    mfeBps: o.mfe_bps ?? null,
    maeBps: o.mae_bps ?? null
  }
}

function mapSignalRow(r: SignalRow, outcomeRows: OutcomeRow[]): DecisionSignalRecord {
  const outcomes = emptyOutcomes(r.entry_date)
  for (const o of outcomeRows) {
    if ((SIGNAL_OUTCOME_HORIZONS as readonly string[]).includes(o.horizon)) {
      outcomes[o.horizon] = mapOutcomeRow(o)
    }
  }
  return {
    id: r.id,
    reportId: r.report_id,
    assetId: r.asset_id ?? null,
    symbol: r.symbol,
    name: r.asset_name,
    market: r.market,
    currency: r.currency ?? (r.entry_currency as CurrencyCode | null) ?? null,
    priceUnit: r.price_unit ?? null,
    strategyLens: r.strategy_lens,
    rawScore: r.raw_score,
    adjustedScore: r.adjusted_score,
    rawAction: r.raw_action,
    finalAction: r.final_action,
    guardrailApplied: r.guardrail_applied === 1,
    guardrailReason: r.guardrail_reason,
    confidence: r.confidence,
    thesis: r.thesis,
    invalidationCondition: r.invalidation_condition,
    status: r.status,
    statusReason: r.status_reason,
    supersededBySignalId: r.invalidated_by_signal_id,
    entryDate: r.entry_date,
    entryPriceScaled: r.entry_price_scaled,
    targetPriceScaled: r.target_price_scaled,
    stopLossPriceScaled: r.stop_loss_price_scaled,
    expiresAtDate: r.expires_at,
    outcomes,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase()
}

/** Converts an ISO timestamp or YYYY-MM-DD into Asia/Shanghai (UTC+8) calendar date matching portfolio valuation rules. */
function toMarketCalendarDate(isoOrDate: string | null | undefined): string | null {
  if (!isoOrDate || typeof isoOrDate !== 'string') return null
  const trimmed = isoOrDate.trim()
  if (!trimmed) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return null
  return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai')
}

export class AgentResearchRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string
  private marketCache: MarketCacheReadLike | null

  constructor(engine: SqliteEngine, options: AgentResearchRepositoryOptions = {}) {
    this.engine = engine
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
    this.marketCache = options.marketCache ?? null
  }

  public setMarketCache(marketCache: MarketCacheReadLike | null): void {
    this.marketCache = marketCache
  }

  private resolveHorizonTarget(
    market: Market | null | undefined,
    entryDate: string,
    days: number
  ): { targetDate: string; calendarMode: 'trading_day' | 'calendar_day' } {
    if (this.marketCache && market) {
      try {
        return this.marketCache.addTradingDays(market, entryDate, days)
      } catch {
        // fall through to deterministic weekday trading days
      }
    }
    return {
      targetDate: addWeekdayTradingDays(entryDate, days),
      calendarMode: 'trading_day'
    }
  }

  private getMarketCacheBars(
    market: Market,
    symbol: string,
    range: { fromDate?: string; toDate?: string; limit?: number } = {}
  ): OhlcvBarRecord[] {
    if (!this.marketCache) return []
    const sym = normalizeSymbol(symbol)
    if (!sym) return []
    for (const adjMode of ['qfq', 'none'] as const) {
      try {
        const bars = this.marketCache.getBars({
          market,
          symbol: sym,
          adjMode,
          fromDate: range.fromDate,
          toDate: range.toDate,
          limit: range.limit
        })
        if (bars.length > 0) return bars
      } catch {
        // ignore cache read failures and degrade cleanly
      }
    }
    return []
  }

  private todayIso(): string {
    return getTodayIsoInTimezone(this.nowProvider(), 'Asia/Shanghai')
  }

  private readProfile(): ProfileId {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.PROFILE
    )
    try {
      const parsed = row ? (JSON.parse(row.value_json) as unknown) : null
      return parsed === 'demo' ? 'demo' : 'real'
    } catch {
      return 'real'
    }
  }

  // -------------------------------------------------------------------------
  // Instrument Identity Resolution (prevents cross-market symbol collisions)
  // -------------------------------------------------------------------------

  private resolveInstrument(query: InstrumentLookupIdentity): ResolvedInstrument {
    const sym = normalizeSymbol(query.symbol)
    if (query.assetId) {
      const row = this.engine.get<{
        id: string
        instrument_id: string | null
        market: Market
        currency: CurrencyCode
        price_unit: PriceUnit
      }>(
        'SELECT id, instrument_id, market, currency, price_unit FROM assets WHERE id = ?',
        query.assetId
      )
      if (row) {
        return {
          ambiguous: false,
          assetId: row.id,
          instrumentId: row.instrument_id,
          market: row.market,
          currency: row.currency,
          priceUnit: row.price_unit
        }
      }
    }

    const instWhere: string[] = ['UPPER(symbol) = ?']
    const instParams: string[] = [sym]
    if (query.market) {
      instWhere.push('market = ?')
      instParams.push(query.market)
    }
    if (query.currency) {
      instWhere.push('currency = ?')
      instParams.push(query.currency)
    }
    if (query.priceUnit) {
      instWhere.push('price_unit = ?')
      instParams.push(query.priceUnit)
    }

    const instRows = this.engine.all<{
      id: string
      market: Market
      currency: CurrencyCode
      price_unit: PriceUnit
    }>(
      `SELECT id, market, currency, price_unit FROM instruments WHERE ${instWhere.join(' AND ')}`,
      ...instParams
    )

    const assetRows = this.engine.all<{
      id: string
      instrument_id: string | null
      market: Market
      currency: CurrencyCode
      price_unit: PriceUnit
    }>(
      `SELECT id, instrument_id, market, currency, price_unit FROM assets WHERE ${instWhere.join(' AND ')}`,
      ...instParams
    )

    const wlRows = this.engine.all<{
      instrument_id: string | null
      market: Market
      currency: CurrencyCode
      price_unit: PriceUnit
    }>(
      `SELECT instrument_id, market, currency, price_unit FROM watchlist_items WHERE ${instWhere.join(' AND ')}`,
      ...instParams
    )

    // Deduplicate distinct canonical instrument keys `(market|currency|price_unit)`
    const distinctKeys = new Map<
      string,
      {
        instrumentId: string | null
        assetId: string | null
        market: Market
        currency: CurrencyCode
        priceUnit: PriceUnit
      }
    >()

    for (const i of instRows) {
      const key = `${i.market}|${i.currency}|${i.price_unit}`
      distinctKeys.set(key, {
        instrumentId: i.id,
        assetId: null,
        market: i.market,
        currency: i.currency,
        priceUnit: i.price_unit
      })
    }
    for (const a of assetRows) {
      const key = `${a.market}|${a.currency}|${a.price_unit}`
      const prev = distinctKeys.get(key)
      distinctKeys.set(key, {
        instrumentId: prev?.instrumentId ?? a.instrument_id,
        assetId: prev?.assetId ?? a.id,
        market: a.market,
        currency: a.currency,
        priceUnit: a.price_unit
      })
    }
    for (const w of wlRows) {
      const key = `${w.market}|${w.currency}|${w.price_unit}`
      if (!distinctKeys.has(key)) {
        distinctKeys.set(key, {
          instrumentId: w.instrument_id,
          assetId: null,
          market: w.market,
          currency: w.currency,
          priceUnit: w.price_unit
        })
      }
    }

    if (distinctKeys.size > 1) {
      return {
        ambiguous: true,
        assetId: null,
        instrumentId: null,
        market: query.market ?? null,
        currency: query.currency ?? null,
        priceUnit: query.priceUnit ?? null
      }
    }

    if (distinctKeys.size === 1) {
      const only = Array.from(distinctKeys.values())[0]
      return {
        ambiguous: false,
        assetId: only.assetId,
        instrumentId: only.instrumentId,
        market: only.market,
        currency: only.currency,
        priceUnit: only.priceUnit
      }
    }

    return {
      ambiguous: false,
      assetId: query.assetId ?? null,
      instrumentId: null,
      market: query.market ?? null,
      currency: query.currency ?? null,
      priceUnit: query.priceUnit ?? null
    }
  }

  // -------------------------------------------------------------------------
  // Price lookups (strict Asia/Shanghai UTC+8 anti-lookahead + instrument isolation)
  // -------------------------------------------------------------------------

  /**
   * Latest known price for the resolved instrument on or before `onOrBeforeDate`,
   * strictly enforcing Asia/Shanghai UTC+8 availability (`first_available_at` / `fetched_at` /
   * `manual_override_at` <= `availableAsOfDate`). Returns null if instrument match is ambiguous.
   */
  public lookupPriceOnOrBefore(
    symbolOrIdentity: string | InstrumentLookupIdentity,
    onOrBeforeDate: string,
    availableAsOfDate: string = onOrBeforeDate
  ): { priceScaled: number; observedDate: string; currency: CurrencyCode | null } | null {
    const query: InstrumentLookupIdentity =
      typeof symbolOrIdentity === 'string' ? { symbol: symbolOrIdentity } : symbolOrIdentity
    const resolved = this.resolveInstrument(query)
    if (resolved.ambiguous) return null

    const sym = normalizeSymbol(query.symbol)
    const candidates: Array<{
      priceScaled: number
      observedDate: string
      currency: CurrencyCode | null
    }> = []

    // 1. Non-manual price observations (excludes shared manual observations to prevent cross-account bleed, P1-01;
    //    enforces first_available_at <= availableAsOfDate in Asia/Shanghai!)
    const obsRows = resolved.instrumentId
      ? this.engine.all<{
          price_scaled: number
          trade_date: string
          observed_at: string
          price_type: string
          first_available_at: string
          currency: CurrencyCode
        }>(
          `SELECT price_scaled, trade_date, observed_at, price_type, first_available_at, currency
           FROM price_observations
           WHERE instrument_id = ?
             AND is_manual = 0
             AND price_type != 'manual'
             AND trade_date <= ?
             AND price_scaled > 0
           ORDER BY trade_date DESC, observed_at DESC`,
          resolved.instrumentId,
          onOrBeforeDate
        )
      : this.engine.all<{
          price_scaled: number
          trade_date: string
          observed_at: string
          price_type: string
          first_available_at: string
          currency: CurrencyCode
        }>(
          `SELECT po.price_scaled, po.trade_date, po.observed_at, po.price_type, po.first_available_at, po.currency
           FROM price_observations po
           JOIN instruments i ON i.id = po.instrument_id
           WHERE UPPER(i.symbol) = ?
             ${resolved.market ? 'AND i.market = ?' : ''}
             AND po.is_manual = 0
             AND po.price_type != 'manual'
             AND po.trade_date <= ?
             AND po.price_scaled > 0
           ORDER BY po.trade_date DESC, po.observed_at DESC`,
          ...(resolved.market ? [sym, resolved.market, onOrBeforeDate] : [sym, onOrBeforeDate])
        )
    for (const o of obsRows) {
      const availDate = toMarketCalendarDate(o.first_available_at)
      if (!availDate || availDate > availableAsOfDate) continue
      const effObsDate =
        o.price_type === 'official_nav' || o.price_type === 'close'
          ? o.trade_date
          : toMarketCalendarDate(o.observed_at)
      if (!effObsDate || effObsDate > onOrBeforeDate) continue
      candidates.push({
        priceScaled: o.price_scaled,
        observedDate: effObsDate,
        currency: o.currency
      })
      break
    }

    // 1b. Per-asset manual override / manual quote history ONLY for resolved.assetId (NEVER cross-account, P1-01)
    let sawAssetOverrideHistory = false
    if (resolved.assetId) {
      try {
        const histRow = this.engine.get<{ value_json: string }>(
          "SELECT value_json FROM app_meta WHERE key = 'asset_manual_override_history_v1'"
        )
        const parsed = histRow?.value_json ? JSON.parse(histRow.value_json) : null
        const entries: Array<{
          at: string
          effectiveDate: string
          priceScaled: number | null
          kind: 'override' | 'manual_quote'
        }> = Array.isArray(parsed?.[resolved.assetId]) ? parsed[resolved.assetId] : []
        let latestOverride: { at: string; effectiveDate: string; priceScaled: number | null } | null = null
        let latestManualQuote: { at: string; effectiveDate: string; priceScaled: number } | null = null
        for (const e of entries) {
          const atDate = toMarketCalendarDate(e.at)
          if (!atDate || atDate > availableAsOfDate || e.effectiveDate > onOrBeforeDate) continue
          if (e.kind === 'override') {
            sawAssetOverrideHistory = true
            if (!latestOverride || e.at >= latestOverride.at) latestOverride = e
          } else if (e.kind === 'manual_quote' && e.priceScaled !== null && e.priceScaled > 0) {
            if (
              !latestManualQuote ||
              e.effectiveDate > latestManualQuote.effectiveDate ||
              (e.effectiveDate === latestManualQuote.effectiveDate && e.at >= latestManualQuote.at)
            ) {
              latestManualQuote = { at: e.at, effectiveDate: e.effectiveDate, priceScaled: e.priceScaled }
            }
          }
        }
        const assetCcyRow = this.engine.get<{ currency: CurrencyCode }>(
          'SELECT currency FROM assets WHERE id = ?',
          resolved.assetId
        )
        const ccy = assetCcyRow?.currency ?? resolved.currency ?? 'CNY'
        if (latestOverride && latestOverride.priceScaled !== null && latestOverride.priceScaled > 0) {
          // Active manual override on this exact assetId takes precedence on/before onOrBeforeDate
          return {
            priceScaled: latestOverride.priceScaled,
            observedDate: latestOverride.effectiveDate,
            currency: ccy
          }
        }
        if (latestManualQuote) {
          candidates.push({
            priceScaled: latestManualQuote.priceScaled,
            observedDate: latestManualQuote.effectiveDate,
            currency: ccy
          })
        }
      } catch {
        // Ignore malformed metadata
      }
    }

    // 2. Quotes cache (checking fetched_at / manual_override_at <= availableAsOfDate in Asia/Shanghai!)
    //    Only allow manual_override when querying a specific resolved.assetId (NEVER bleed across accounts!)
    const quoteRows = resolved.assetId
      ? this.engine.all<{
          official_price_scaled: number
          manual_override_price_scaled: number | null
          manual_override_at: string | null
          nav_date: string | null
          quote_at: string
          fetched_at: string
          source: string
          currency: CurrencyCode
        }>(
          `SELECT official_price_scaled, manual_override_price_scaled, manual_override_at,
                  nav_date, quote_at, fetched_at, source, currency
           FROM quotes_cache
           WHERE asset_id = ?`,
          resolved.assetId
        )
      : this.engine.all<{
          official_price_scaled: number
          manual_override_price_scaled: number | null
          manual_override_at: string | null
          nav_date: string | null
          quote_at: string
          fetched_at: string
          source: string
          currency: CurrencyCode
        }>(
          `SELECT q.official_price_scaled, q.manual_override_price_scaled, q.manual_override_at,
                  q.nav_date, q.quote_at, q.fetched_at, q.source, q.currency
           FROM quotes_cache q
           JOIN assets a ON a.id = q.asset_id
           WHERE UPPER(a.symbol) = ? ${resolved.market ? 'AND a.market = ?' : ''}`,
          ...(resolved.market ? [sym, resolved.market] : [sym])
        )
    for (const q of quoteRows) {
      if (
        resolved.assetId &&
        !sawAssetOverrideHistory &&
        q.manual_override_price_scaled != null &&
        q.manual_override_price_scaled > 0
      ) {
        const manDate = toMarketCalendarDate(q.manual_override_at)
        if (manDate && manDate <= onOrBeforeDate && manDate <= availableAsOfDate) {
          return {
            priceScaled: q.manual_override_price_scaled,
            observedDate: manDate,
            currency: q.currency
          }
        }
      }
      if (q.official_price_scaled > 0 && (resolved.assetId || q.source !== 'manual')) {
        const qDate = q.nav_date ?? toMarketCalendarDate(q.quote_at)
        const fetchDate = toMarketCalendarDate(q.fetched_at)
        if (qDate && fetchDate && qDate <= onOrBeforeDate && fetchDate <= availableAsOfDate) {
          candidates.push({
            priceScaled: q.official_price_scaled,
            observedDate: qDate,
            currency: q.currency
          })
        }
      }
    }

    // 3. Watchlist quotes — NEVER treat `latest_quote_at` alone as an availability cutoff for
    // historical dates, and NEVER let metadata edits (`updated_at`) overwrite quote fetch time!
    const today = this.todayIso()
    const watchRows = this.engine.all<{
      latest_price_scaled: number | null
      latest_quote_at: string | null
      latest_quote_fetched_at: string | null
      updated_at: string | null
      currency: CurrencyCode
    }>(
      `SELECT latest_price_scaled, latest_quote_at, latest_quote_fetched_at, updated_at, currency
       FROM watchlist_items
       WHERE UPPER(symbol) = ? ${resolved.market ? 'AND market = ?' : ''}
         AND latest_price_scaled > 0 AND latest_quote_at IS NOT NULL`,
      ...(resolved.market ? [sym, resolved.market] : [sym])
    )
    for (const w of watchRows) {
      const wDate = toMarketCalendarDate(w.latest_quote_at)
      const fetchedDate = toMarketCalendarDate(w.latest_quote_fetched_at ?? w.updated_at)
      if (availableAsOfDate < today && (!fetchedDate || fetchedDate > availableAsOfDate)) {
        continue
      }
      if (
        w.latest_price_scaled &&
        wDate &&
        wDate <= onOrBeforeDate &&
        wDate <= availableAsOfDate &&
        (!fetchedDate || fetchedDate <= availableAsOfDate)
      ) {
        candidates.push({
          priceScaled: w.latest_price_scaled,
          observedDate: wDate,
          currency: w.currency
        })
      }
    }

    // 4. Optional independent market-cache.db daily close bars (strictly bar_date <= min(onOrBeforeDate, availableAsOfDate))
    if (this.marketCache && resolved.market) {
      const upperDate = onOrBeforeDate <= availableAsOfDate ? onOrBeforeDate : availableAsOfDate
      const bars = this.getMarketCacheBars(resolved.market, sym, { toDate: upperDate, limit: 10 })
      const validBars = bars
        .filter((b) => b.closeScaled > 0 && b.barDate <= upperDate)
        .sort((a, b) => b.barDate.localeCompare(a.barDate))
      if (validBars.length > 0) {
        candidates.push({
          priceScaled: validBars[0].closeScaled,
          observedDate: validBars[0].barDate,
          currency: validBars[0].currency ?? resolved.currency ?? null
        })
      }
    }

    if (candidates.length === 0) return null
    candidates.sort((a, b) => b.observedDate.localeCompare(a.observedDate))
    return candidates[0]
  }

  /**
   * First eligible price observed ON or AFTER `targetDate`, never after `asOfDate`,
   * and whose availability timestamp (`first_available_at`/`fetched_at`/`manual_override_at`)
   * in Asia/Shanghai is `<= asOfDate`. Returns null if ambiguous or not yet available.
   */
  private lookupOutcomePrice(
    identity: InstrumentLookupIdentity,
    targetDate: string,
    asOfDate: string
  ): { priceScaled: number; observedDate: string } | null {
    if (targetDate > asOfDate) return null
    const resolved = this.resolveInstrument(identity)
    if (resolved.ambiguous) return null
    const sym = normalizeSymbol(identity.symbol)

    const obsRows = resolved.instrumentId
      ? this.engine.all<{
          price_scaled: number
          trade_date: string
          observed_at: string
          price_type: string
          first_available_at: string
        }>(
          `SELECT price_scaled, trade_date, observed_at, price_type, first_available_at
           FROM price_observations
           WHERE instrument_id = ?
             AND is_manual = 0
             AND price_type != 'manual'
             AND trade_date >= ?
             AND trade_date <= ?
             AND price_scaled > 0
           ORDER BY trade_date ASC, observed_at ASC`,
          resolved.instrumentId,
          targetDate,
          asOfDate
        )
      : this.engine.all<{
          price_scaled: number
          trade_date: string
          observed_at: string
          price_type: string
          first_available_at: string
        }>(
          `SELECT po.price_scaled, po.trade_date, po.observed_at, po.price_type, po.first_available_at
           FROM price_observations po
           JOIN instruments i ON i.id = po.instrument_id
           WHERE UPPER(i.symbol) = ?
             ${resolved.market ? 'AND i.market = ?' : ''}
             AND po.is_manual = 0
             AND po.price_type != 'manual'
             AND po.trade_date >= ?
             AND po.trade_date <= ?
             AND po.price_scaled > 0
           ORDER BY po.trade_date ASC, po.observed_at ASC`,
          ...(resolved.market
            ? [sym, resolved.market, targetDate, asOfDate]
            : [sym, targetDate, asOfDate])
        )
    let obsMatch: { priceScaled: number; observedDate: string } | null = null
    for (const obs of obsRows) {
      const availDate = toMarketCalendarDate(obs.first_available_at)
      if (!availDate || availDate > asOfDate) continue
      const effDate =
        obs.price_type === 'official_nav' || obs.price_type === 'close'
          ? obs.trade_date
          : toMarketCalendarDate(obs.observed_at)
      if (!effDate || effDate < targetDate || effDate > asOfDate) continue
      obsMatch = { priceScaled: obs.price_scaled, observedDate: effDate }
      break
    }

    let cacheMatch: { priceScaled: number; observedDate: string } | null = null
    if (this.marketCache && resolved.market) {
      const bars = this.getMarketCacheBars(resolved.market, sym, {
        fromDate: targetDate,
        toDate: asOfDate
      })
      const validBars = bars
        .filter((b) => b.closeScaled > 0 && b.barDate >= targetDate && b.barDate <= asOfDate)
        .sort((a, b) => a.barDate.localeCompare(b.barDate))
      if (validBars.length > 0) {
        cacheMatch = {
          priceScaled: validBars[0].closeScaled,
          observedDate: validBars[0].barDate
        }
      }
    }

    if (obsMatch && cacheMatch) {
      return obsMatch.observedDate <= cacheMatch.observedDate ? obsMatch : cacheMatch
    }
    if (obsMatch) return obsMatch
    if (cacheMatch) return cacheMatch

    const latest = this.lookupPriceOnOrBefore(identity, asOfDate, asOfDate)
    if (latest && latest.observedDate >= targetDate) {
      return { priceScaled: latest.priceScaled, observedDate: latest.observedDate }
    }
    return null
  }

  private lookupBenchmarkPrice(
    benchmarkCode: string | null,
    targetDate: string,
    mode: 'on_or_before' | 'on_or_after',
    asOfDate: string,
    preferredObservedDate?: string
  ): number | null {
    if (!benchmarkCode) return null
    const code = benchmarkCode.trim().toUpperCase()
    if (!code) return null

    // 1. Query local benchmark_points table
    if (mode === 'on_or_before') {
      const upper = targetDate <= asOfDate ? targetDate : asOfDate
      const row = this.engine.get<{ value_scaled: number }>(
        `SELECT bp.value_scaled
         FROM benchmark_points bp
         JOIN benchmark_definitions bd ON bd.id = bp.benchmark_id
         WHERE UPPER(bd.code) = ?
           AND bp.point_date <= ?
           AND bp.value_scaled > 0
         ORDER BY bp.point_date DESC
         LIMIT 1`,
        code,
        upper
      )
      if (row && row.value_scaled > 0) return row.value_scaled
    } else {
      const upper = preferredObservedDate && preferredObservedDate <= asOfDate
        ? preferredObservedDate
        : asOfDate
      const exactOrBeforeObs = this.engine.get<{ value_scaled: number }>(
        `SELECT bp.value_scaled
         FROM benchmark_points bp
         JOIN benchmark_definitions bd ON bd.id = bp.benchmark_id
         WHERE UPPER(bd.code) = ?
           AND bp.point_date >= ?
           AND bp.point_date <= ?
           AND bp.value_scaled > 0
         ORDER BY bp.point_date DESC
         LIMIT 1`,
        code,
        targetDate,
        upper
      )
      if (exactOrBeforeObs && exactOrBeforeObs.value_scaled > 0) {
        return exactOrBeforeObs.value_scaled
      }
      const onOrAfter = this.engine.get<{ value_scaled: number }>(
        `SELECT bp.value_scaled
         FROM benchmark_points bp
         JOIN benchmark_definitions bd ON bd.id = bp.benchmark_id
         WHERE UPPER(bd.code) = ?
           AND bp.point_date >= ?
           AND bp.point_date <= ?
           AND bp.value_scaled > 0
         ORDER BY bp.point_date ASC
         LIMIT 1`,
        code,
        targetDate,
        asOfDate
      )
      if (onOrAfter && onOrAfter.value_scaled > 0) return onOrAfter.value_scaled
    }

    // 2. Fallback to independent marketCache bars for built-in index benchmark
    const cacheTarget = BENCHMARK_CODE_TO_CACHE_TARGET[code]
    if (this.marketCache && cacheTarget) {
      if (mode === 'on_or_before') {
        const upper = targetDate <= asOfDate ? targetDate : asOfDate
        const bars = this.getMarketCacheBars(cacheTarget.market, cacheTarget.symbol, {
          toDate: upper,
          limit: 10
        })
        const valid = bars
          .filter((b) => b.closeScaled > 0 && b.barDate <= upper)
          .sort((a, b) => b.barDate.localeCompare(a.barDate))
        if (valid.length > 0) return valid[0].closeScaled
      } else {
        const upper = preferredObservedDate && preferredObservedDate <= asOfDate
          ? preferredObservedDate
          : asOfDate
        const bars = this.getMarketCacheBars(cacheTarget.market, cacheTarget.symbol, {
          fromDate: targetDate,
          toDate: asOfDate
        })
        const upToObs = bars
          .filter((b) => b.closeScaled > 0 && b.barDate >= targetDate && b.barDate <= upper)
          .sort((a, b) => b.barDate.localeCompare(a.barDate))
        if (upToObs.length > 0) return upToObs[0].closeScaled
        const onOrAfter = bars
          .filter((b) => b.closeScaled > 0 && b.barDate >= targetDate && b.barDate <= asOfDate)
          .sort((a, b) => a.barDate.localeCompare(b.barDate))
        if (onOrAfter.length > 0) return onOrAfter[0].closeScaled
      }
    }

    return null
  }

  private lookupWindowExtrema(
    identity: InstrumentLookupIdentity,
    entryDate: string,
    observedDate: string,
    asOfDate: string,
    observedPriceScaled: number
  ): { windowHighPriceScaled: number; windowLowPriceScaled: number } {
    let maxHigh = observedPriceScaled
    let minLow = observedPriceScaled

    const resolved = this.resolveInstrument(identity)
    if (!resolved.ambiguous) {
      const sym = normalizeSymbol(identity.symbol)

      // 1. Market cache daily OHLCV highs/lows across [entryDate, observedDate]
      if (this.marketCache && resolved.market) {
        const bars = this.getMarketCacheBars(resolved.market, sym, {
          fromDate: entryDate,
          toDate: observedDate
        })
        for (const bar of bars) {
          if (bar.barDate < entryDate || bar.barDate > observedDate || bar.barDate > asOfDate) continue
          if (bar.highScaled > 0 && bar.highScaled > maxHigh) maxHigh = bar.highScaled
          if (bar.lowScaled > 0 && bar.lowScaled < minLow) minLow = bar.lowScaled
          if (bar.closeScaled > 0) {
            if (bar.closeScaled > maxHigh) maxHigh = bar.closeScaled
            if (bar.closeScaled < minLow) minLow = bar.closeScaled
          }
        }
      }

      // 2. Non-manual price_observations across [entryDate, observedDate] (anti-lookahead enforced)
      const obsRows = resolved.instrumentId
        ? this.engine.all<{
            price_scaled: number
            trade_date: string
            observed_at: string
            price_type: string
            first_available_at: string
          }>(
            `SELECT price_scaled, trade_date, observed_at, price_type, first_available_at
             FROM price_observations
             WHERE instrument_id = ?
               AND is_manual = 0
               AND price_type != 'manual'
               AND trade_date >= ?
               AND trade_date <= ?
               AND price_scaled > 0`,
            resolved.instrumentId,
            entryDate,
            observedDate
          )
        : this.engine.all<{
            price_scaled: number
            trade_date: string
            observed_at: string
            price_type: string
            first_available_at: string
          }>(
            `SELECT po.price_scaled, po.trade_date, po.observed_at, po.price_type, po.first_available_at
             FROM price_observations po
             JOIN instruments i ON i.id = po.instrument_id
             WHERE UPPER(i.symbol) = ?
               ${resolved.market ? 'AND i.market = ?' : ''}
               AND po.is_manual = 0
               AND po.price_type != 'manual'
               AND po.trade_date >= ?
               AND po.trade_date <= ?
               AND po.price_scaled > 0`,
            ...(resolved.market
              ? [sym, resolved.market, entryDate, observedDate]
              : [sym, entryDate, observedDate])
          )
      for (const obs of obsRows) {
        const availDate = toMarketCalendarDate(obs.first_available_at)
        if (!availDate || availDate > asOfDate) continue
        const effDate =
          obs.price_type === 'official_nav' || obs.price_type === 'close'
            ? obs.trade_date
            : toMarketCalendarDate(obs.observed_at)
        if (!effDate || effDate < entryDate || effDate > observedDate) continue
        if (obs.price_scaled > maxHigh) maxHigh = obs.price_scaled
        if (obs.price_scaled < minLow) minLow = obs.price_scaled
      }
    }

    return {
      windowHighPriceScaled: maxHigh,
      windowLowPriceScaled: minLow
    }
  }

  // -------------------------------------------------------------------------
  // Reports
  // -------------------------------------------------------------------------

  private loadOutcomesForSignals(signalIds: string[]): Map<string, OutcomeRow[]> {
    const map = new Map<string, OutcomeRow[]>()
    if (signalIds.length === 0) return map
    const CHUNK = 400
    for (let i = 0; i < signalIds.length; i += CHUNK) {
      const chunk = signalIds.slice(i, i + CHUNK)
      const rows = this.engine.all<OutcomeRow>(
        `SELECT * FROM decision_signal_outcomes
         WHERE signal_id IN (${chunk.map(() => '?').join(', ')})
         ORDER BY horizon_days ASC`,
        ...chunk
      )
      for (const r of rows) {
        const arr = map.get(r.signal_id) ?? []
        arr.push(r)
        map.set(r.signal_id, arr)
      }
    }
    return map
  }

  private mapSignalRows(rows: SignalRow[]): DecisionSignalRecord[] {
    const outcomes = this.loadOutcomesForSignals(rows.map((r) => r.id))
    return rows.map((r) => mapSignalRow(r, outcomes.get(r.id) ?? []))
  }

  public listReports(input?: ListResearchReportsInput): ResearchArtifactRecord[] {
    const where: string[] = []
    const params: Array<string | number> = []
    if (input?.strategyLens) {
      where.push('strategy_lens = ?')
      params.push(input.strategyLens)
    }
    if (input?.provider) {
      where.push('provider = ?')
      params.push(input.provider)
    }
    const limit = Math.max(1, Math.min(200, Math.trunc(input?.limit ?? 50)))
    params.push(limit)
    const rawResponseColumn =
      input?.includeRawResponse === true ? 'raw_response_text' : 'NULL AS raw_response_text'
    return this.engine
      .all<ReportRow>(
        `SELECT
           id, profile, target_type, symbol, asset_name, strategy_lens, provider, model_label,
           scope, group_scope_key, privacy_mode, include_amounts, as_of_date, title, summary,
           artifact_json, ${rawResponseColumn}, prompt_hash, signal_count, created_at
         FROM agent_analysis_reports
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY created_at DESC, id ASC
         LIMIT ?`,
        ...params
      )
      .map(mapReportRow)
  }

  public getReport(id: string): ResearchArtifactRecord | null {
    const row = this.engine.get<ReportRow>('SELECT * FROM agent_analysis_reports WHERE id = ?', id)
    return row ? mapReportRow(row) : null
  }

  public deleteReport(id: string): { deleted: boolean } {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      this.engine.run(
        `UPDATE decision_signals SET invalidated_by_signal_id = NULL
         WHERE invalidated_by_signal_id IN (SELECT id FROM decision_signals WHERE report_id = ?)
           AND report_id != ?`,
        id,
        id
      )
      const res = this.engine.run('DELETE FROM agent_analysis_reports WHERE id = ?', id)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  public saveAnalysisResult(args: SaveAnalysisResultArgs): Omit<RunLocalAgentAnalysisResult, 'durationMs'> {
    const nowIso = this.nowProvider().toISOString()
    const entryDate = /^\d{4}-\d{2}-\d{2}$/.test(args.asOfDate) ? args.asOfDate : this.todayIso()
    const reportId = this.idGenerator()
    const profile = this.readProfile()
    const warnings = [...args.warnings]

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const reverseSymbolMap = args.scopeBinding?.reverseSymbolMap ?? {}
      const allowedTargets = args.scopeBinding?.allowedTargets ?? null
      const allowedFocusSet =
        allowedTargets === null && args.allowedFocusSymbols && args.allowedFocusSymbols.length > 0
          ? new Set(args.allowedFocusSymbols.map(normalizeSymbol).filter(Boolean))
          : null

      // 1. Unmask ratio-only projected tokens (e.g. ITEM-1 -> ^HSI, FOCUS-1 -> custom symbol) using
      //    main-process-only reverseSymbolMap BEFORE allowlist validation (R3-B).
      // 2. Validate signal identity against market-aware allowedTargets (or allowedFocusSet) (#9).
      // 3. Deduplicate by (resolvedMarket, symbol) BEFORE persisting.
      const preparedSignals: Array<{
        sig: ResearchArtifactPayload['signals'][number]
        symbol: string
        resolvedInst: ResolvedInstrument
        resolvedAssetId: string | null
        resolvedMarket: Market | null
        resolvedCurrency: CurrencyCode | null
        resolvedPriceUnit: PriceUnit | null
      }> = []
      const seenSignalKeys = new Set<string>()
      const droppedOutOfScope: string[] = []
      const droppedDuplicates: string[] = []

      for (const rawSig of args.payload.signals) {
        const rawSymbol = normalizeSymbol(rawSig.symbol)
        if (!rawSymbol) continue
        const unmasked = reverseSymbolMap[rawSymbol]
        const symbol = unmasked ? normalizeSymbol(unmasked.symbol) : rawSymbol
        let effectiveSigMarket = rawSig.market ?? unmasked?.market ?? null

        if (allowedTargets !== null) {
          const matchingBySymbol = allowedTargets.filter(
            (t) => normalizeSymbol(t.symbol) === symbol
          )
          if (matchingBySymbol.length === 0) {
            droppedOutOfScope.push(symbol)
            continue
          }
          const hasWildcardMarket = matchingBySymbol.some((t) => t.market == null)
          // If the signal omitted market yet there is a UNIQUE permitted market for this symbol,
          // bind directly to that permitted market so ambiguous multi-market assets cannot bypass or fail.
          if (effectiveSigMarket === null && !hasWildcardMarket && matchingBySymbol.length === 1) {
            effectiveSigMarket = matchingBySymbol[0].market ?? null
          }
          const preResolvedInst = this.resolveInstrument({
            assetId: rawSig.assetId ?? null,
            symbol,
            market: effectiveSigMarket,
            currency: rawSig.currency ?? null,
            priceUnit: rawSig.priceUnit ?? null
          })
          const effectiveMarketForCheck = effectiveSigMarket ?? preResolvedInst.market
          if (!hasWildcardMarket) {
            // Reject when market is still ambiguous/unresolved OR does not match permitted markets (#9)
            if (
              effectiveMarketForCheck === null ||
              preResolvedInst.ambiguous ||
              !matchingBySymbol.some((t) => t.market === effectiveMarketForCheck)
            ) {
              droppedOutOfScope.push(
                effectiveMarketForCheck ? `${effectiveMarketForCheck}:${symbol}` : `AMBIGUOUS:${symbol}`
              )
              continue
            }
          }
        } else if (allowedFocusSet && !allowedFocusSet.has(symbol)) {
          droppedOutOfScope.push(symbol)
          continue
        }

        const sig: ResearchArtifactPayload['signals'][number] =
          unmasked || effectiveSigMarket !== (rawSig.market ?? null)
            ? {
                ...rawSig,
                symbol,
                market: effectiveSigMarket ?? undefined
              }
            : rawSig

        const resolvedInst = this.resolveInstrument({
          assetId: sig.assetId ?? null,
          symbol,
          market: effectiveSigMarket,
          currency: sig.currency ?? null,
          priceUnit: sig.priceUnit ?? null
        })
        const resolvedAssetId = resolvedInst.assetId ?? sig.assetId ?? null
        const resolvedMarket = resolvedInst.market ?? effectiveSigMarket ?? null
        const resolvedCurrency = resolvedInst.currency ?? sig.currency ?? null
        const resolvedPriceUnit = resolvedInst.priceUnit ?? sig.priceUnit ?? null

        const dedupeKey = `${resolvedMarket ?? ''}:${symbol}`
        if (seenSignalKeys.has(dedupeKey)) {
          droppedDuplicates.push(symbol)
          continue
        }
        seenSignalKeys.add(dedupeKey)
        preparedSignals.push({
          sig,
          symbol,
          resolvedInst,
          resolvedAssetId,
          resolvedMarket,
          resolvedCurrency,
          resolvedPriceUnit
        })
      }

      if (droppedOutOfScope.length > 0) {
        warnings.push(`Dropped out-of-scope signals: ${Array.from(new Set(droppedOutOfScope)).join(', ')}`)
      }
      if (droppedDuplicates.length > 0) {
        warnings.push(`Deduplicated duplicate signals: ${Array.from(new Set(droppedDuplicates)).join(', ')}`)
      }

      const payload: ResearchArtifactPayload = {
        ...args.payload,
        signals: preparedSignals.map((p) => p.sig)
      }
      const singleSignal = payload.signals.length === 1 ? payload.signals[0] : null

      this.engine.run(
        `INSERT INTO agent_analysis_reports (
          id, profile, target_type, symbol, asset_name, strategy_lens, provider, model_label,
          scope, group_scope_key, privacy_mode, include_amounts, as_of_date, title, summary,
          raw_score, adjusted_score, raw_action, final_action, guardrail_reason,
          artifact_json, raw_response_text, prompt_hash, signal_count, context_pack_summary_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        reportId,
        profile,
        singleSignal ? 'symbol' : 'portfolio',
        singleSignal ? normalizeSymbol(singleSignal.symbol) : null,
        singleSignal ? singleSignal.name : null,
        args.strategyLens,
        args.provider,
        args.modelLabel,
        args.scope,
        args.groupScopeKey,
        args.privacyMode,
        args.includeAmounts && args.privacyMode === 'full_amounts' ? 1 : 0,
        entryDate,
        payload.title,
        payload.summary,
        singleSignal ? singleSignal.rawScore : null,
        singleSignal ? singleSignal.adjustedScore : null,
        singleSignal ? singleSignal.rawAction : null,
        singleSignal ? singleSignal.finalAction : null,
        singleSignal ? singleSignal.guardrailReason : null,
        JSON.stringify(payload),
        args.rawResponseText,
        args.promptHash,
        payload.signals.length,
        args.contextPackSummary === undefined || args.contextPackSummary === null
          ? null
          : JSON.stringify(args.contextPackSummary),
        nowIso
      )

      const insertSignal = this.engine.prepare(
        `INSERT INTO decision_signals (
          id, report_id, asset_id, symbol, asset_name, market, currency, price_unit, strategy_lens,
          raw_score, adjusted_score, raw_action, final_action, guardrail_applied, guardrail_reason,
          confidence, thesis, invalidation_condition, status, status_reason, horizon_days,
          entry_date, entry_price_scaled, entry_currency, target_price_scaled, stop_loss_price_scaled,
          target_buy_note, stop_loss_note, expires_at, invalidated_by_signal_id, invalidation_reason,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`
      )
      const insertOutcome = this.engine.prepare(
        `INSERT INTO decision_signal_outcomes (
          id, signal_id, horizon, horizon_days, target_eval_date, observed_date, evaluated_at,
          observed_price_scaled, return_bps, outcome_status, eval_calendar_mode,
          baseline_price_scaled, benchmark_code, benchmark_return_bps, excess_return_bps,
          mfe_bps, mae_bps, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'pending', ?, ?, ?, NULL, NULL, NULL, NULL, ?)`
      )
      const insertMemory = this.engine.prepare(
        `INSERT INTO research_memory_entries (
          id, symbol, market, strategy_lens, report_id, signal_id, as_of_date,
          action, adjusted_score, thesis_summary, invalidation_condition,
          key_risks_json, key_catalysts_json, technical_regime,
          outcome_30d_verdict, outcome_30d_return_bps, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`
      )
      const invalidateSignal = this.engine.prepare(
        `UPDATE decision_signals
         SET status = 'invalidated', status_reason = ?, invalidation_reason = ?,
             invalidated_by_signal_id = ?, updated_at = ?
         WHERE id = ? AND status = 'active'`
      )

      const newSignalIds: string[] = []
      const invalidatedSignalIds: string[] = []

      for (const item of preparedSignals) {
        const { sig, symbol, resolvedAssetId, resolvedMarket, resolvedCurrency, resolvedPriceUnit } = item
        const signalId = this.idGenerator()

        // Authoritative entry baseline: prefer market-observed price on or before entryDate
        // over Agent's wishful `sig.entryPriceScaled`, while still recording `entry_price_scaled` cleanly.
        const knownMarketPrice = this.lookupPriceOnOrBefore(
          {
            assetId: resolvedAssetId,
            symbol,
            market: resolvedMarket,
            currency: resolvedCurrency,
            priceUnit: resolvedPriceUnit
          },
          entryDate,
          entryDate
        )
        const sigEntryPrice =
          sig.entryPriceScaled != null && sig.entryPriceScaled > 0
            ? Math.trunc(sig.entryPriceScaled)
            : null
        const marketBaselinePrice =
          knownMarketPrice && knownMarketPrice.priceScaled > 0
            ? Math.trunc(knownMarketPrice.priceScaled)
            : null
        const entryPrice = sigEntryPrice ?? marketBaselinePrice
        const baselinePriceScaled = marketBaselinePrice ?? sigEntryPrice
        const entryCurrency: string | null = resolvedCurrency ?? knownMarketPrice?.currency ?? null

        const horizonDays = Math.max(1, Math.min(365, Math.trunc(sig.horizonDays || 30)))
        insertSignal.run(
          signalId,
          reportId,
          resolvedAssetId,
          symbol,
          sig.name,
          resolvedMarket,
          resolvedCurrency,
          resolvedPriceUnit,
          args.strategyLens,
          sig.rawScore,
          sig.adjustedScore,
          sig.rawAction,
          sig.finalAction,
          sig.guardrailApplied ? 1 : 0,
          sig.guardrailReason,
          sig.confidence,
          sig.thesis,
          sig.invalidationCondition,
          horizonDays,
          entryDate,
          entryPrice,
          entryCurrency,
          sig.targetPriceScaled ?? null,
          sig.stopLossPriceScaled ?? null,
          null,
          null,
          addCalendarDays(entryDate, horizonDays),
          nowIso,
          nowIso
        )

        const defaultBenchmarkCode = resolveDefaultBenchmarkCodeForMarket(resolvedMarket)
        const seededOutcomes = createInitialSignalOutcomes(entryDate, {
          resolveTargetDate: (days) => this.resolveHorizonTarget(resolvedMarket, entryDate, days)
        })
        for (const h of SIGNAL_OUTCOME_HORIZONS) {
          const seeded = seededOutcomes[h]
          insertOutcome.run(
            this.idGenerator(),
            signalId,
            h,
            HORIZON_DAYS[h],
            seeded.targetDate,
            seeded.calendarMode ?? 'trading_day',
            baselinePriceScaled,
            defaultBenchmarkCode,
            nowIso
          )
        }

        // Auto-insert structured Research Memory entry for auditable longitudinal recall
        const thesisSummary = (sig.thesis || payload.summary || '').trim().slice(0, 500)
        const technicalRegime = payload.marketRegime
          ? payload.marketRegime.trim().slice(0, 120)
          : null
        insertMemory.run(
          this.idGenerator(),
          symbol,
          resolvedMarket,
          args.strategyLens,
          reportId,
          signalId,
          entryDate,
          sig.finalAction,
          sig.adjustedScore,
          thesisSummary,
          sig.invalidationCondition ?? null,
          JSON.stringify(Array.isArray(sig.risks) ? sig.risks.slice(0, 8) : []),
          JSON.stringify(Array.isArray(sig.catalysts) ? sig.catalysts.slice(0, 8) : []),
          technicalRegime,
          nowIso
        )

        // Opposite-direction active signals on the SAME instrument `(assetId | symbol+market, strategyLens)` are invalidated
        const existingRows = this.engine.all<SignalRow>(
          `SELECT * FROM decision_signals
           WHERE strategy_lens = ? AND status = 'active' AND id != ?
             AND (symbol = ? OR (? IS NOT NULL AND asset_id = ?))`,
          args.strategyLens,
          signalId,
          symbol,
          resolvedAssetId,
          resolvedAssetId
        )
        const transitions = reconcileActiveSignalsOnNewSignal(
          existingRows.map((r) => mapSignalRow(r, [])),
          {
            id: signalId,
            assetId: resolvedAssetId,
            symbol,
            market: resolvedMarket,
            strategyLens: args.strategyLens,
            finalAction: sig.finalAction
          }
        )
        for (const t of transitions) {
          invalidateSignal.run(t.statusReason, t.statusReason, signalId, nowIso, t.signalId)
          if (!invalidatedSignalIds.includes(t.signalId)) invalidatedSignalIds.push(t.signalId)
        }
        newSignalIds.push(signalId)
      }

      const report = this.getReport(reportId)
      if (!report) {
        throw new DbEngineError('INTERNAL_ERROR', 'Research report vanished after write')
      }
      const signalRows = newSignalIds.length
        ? this.engine.all<SignalRow>(
            `SELECT * FROM decision_signals WHERE report_id = ? ORDER BY created_at ASC, rowid ASC`,
            reportId
          )
        : []
      return {
        report,
        signals: this.mapSignalRows(signalRows),
        invalidatedSignalIds,
        warnings
      }
    })
  }

  // -------------------------------------------------------------------------
  // Signals
  // -------------------------------------------------------------------------

  public listSignals(input?: ListDecisionSignalsInput): DecisionSignalRecord[] {
    const where: string[] = []
    const params: Array<string | number> = []
    if (input?.reportId) {
      where.push('report_id = ?')
      params.push(input.reportId)
    }
    if (input?.symbol) {
      where.push('symbol = ?')
      params.push(normalizeSymbol(input.symbol))
    }
    if (input?.strategyLens) {
      where.push('strategy_lens = ?')
      params.push(input.strategyLens)
    }
    if (input?.status) {
      where.push('status = ?')
      params.push(input.status)
    }
    if (input?.action) {
      where.push('final_action = ?')
      params.push(input.action)
    }
    const limit = Math.max(1, Math.min(500, Math.trunc(input?.limit ?? 200)))
    params.push(limit)
    const rows = this.engine.all<SignalRow>(
      `SELECT * FROM decision_signals
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id ASC
       LIMIT ?`,
      ...params
    )
    return this.mapSignalRows(rows)
  }

  /**
   * Lists active signals valid as of `asOfDate` (filtering out future-dated signals and
   * signals whose `expires_at` is strictly before `asOfDate`).
   */
  public listActiveSignals(asOfDate?: string): DecisionSignalRecord[] {
    if (asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
      return this.mapSignalRows(
        this.engine.all<SignalRow>(
          `SELECT * FROM decision_signals
           WHERE status = 'active'
             AND entry_date <= ?
             AND (expires_at IS NULL OR expires_at >= ?)
           ORDER BY created_at DESC, id ASC`,
          asOfDate,
          asOfDate
        )
      )
    }
    return this.mapSignalRows(
      this.engine.all<SignalRow>(
        `SELECT * FROM decision_signals WHERE status = 'active' ORDER BY created_at DESC, id ASC`
      )
    )
  }

  public getSignal(id: string): DecisionSignalRecord | null {
    const row = this.engine.get<SignalRow>('SELECT * FROM decision_signals WHERE id = ?', id)
    return row ? this.mapSignalRows([row])[0] : null
  }

  public updateSignalStatus(input: UpdateDecisionSignalStatusInput): DecisionSignalRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const current = this.engine.get<SignalRow>('SELECT * FROM decision_signals WHERE id = ?', input.id)
      if (!current) {
        throw new DbEngineError('NOT_FOUND', `Decision signal ${input.id} not found`)
      }
      if (!canTransitionSignalStatus(current.status, input.status)) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Signal status cannot transition from ${current.status} to ${input.status}`
        )
      }
      const nowIso = this.nowProvider().toISOString()
      this.engine.run(
        `UPDATE decision_signals SET status = ?, status_reason = ?, updated_at = ? WHERE id = ?`,
        input.status,
        input.statusReason ?? current.status_reason ?? null,
        nowIso,
        input.id
      )
      const updated = this.getSignal(input.id)
      if (!updated) throw new DbEngineError('INTERNAL_ERROR', 'Signal vanished after update')
      return updated
    })
  }

  public evaluateOutcomes(input?: EvaluateDecisionSignalOutcomesInput): EvaluateDecisionSignalOutcomesResult {
    const asOfDate = input?.asOfDate ?? this.todayIso()
    const neutralBandBps = input?.neutralBandBps
    const filterIds = input?.signalIds && input.signalIds.length > 0 ? new Set(input.signalIds) : null

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const allRows = this.engine
        .all<SignalRow>(
          `SELECT * FROM decision_signals WHERE status != 'archived' ORDER BY created_at ASC, id ASC`
        )
        .filter((r) => !filterIds || filterIds.has(r.id))
      const existingOutcomeMap = this.loadOutcomesForSignals(allRows.map((r) => r.id))

      // Backfill missing '60d' outcome rows for legacy v7/v8 signals before evaluation
      const insertMissingOutcome = this.engine.prepare(
        `INSERT OR IGNORE INTO decision_signal_outcomes (
          id, signal_id, horizon, horizon_days, target_eval_date, observed_date, evaluated_at,
          observed_price_scaled, return_bps, outcome_status, eval_calendar_mode,
          baseline_price_scaled, benchmark_code, benchmark_return_bps, excess_return_bps,
          mfe_bps, mae_bps, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'pending', ?, ?, ?, NULL, NULL, NULL, NULL, ?)`
      )
      for (const row of allRows) {
        const existingRows = existingOutcomeMap.get(row.id) ?? []
        const has60d = existingRows.some((o) => o.horizon === '60d')
        if (!has60d) {
          const resolvedTarget = this.resolveHorizonTarget(row.market, row.entry_date, HORIZON_DAYS['60d'])
          const refRow = existingRows[0]
          const baseline =
            refRow?.baseline_price_scaled && refRow.baseline_price_scaled > 0
              ? refRow.baseline_price_scaled
              : row.entry_price_scaled && row.entry_price_scaled > 0
                ? row.entry_price_scaled
                : null
          const bmCode = refRow?.benchmark_code ?? resolveDefaultBenchmarkCodeForMarket(row.market)
          const outcomeId = this.idGenerator()
          insertMissingOutcome.run(
            outcomeId,
            row.id,
            '60d',
            HORIZON_DAYS['60d'],
            resolvedTarget.targetDate,
            resolvedTarget.calendarMode,
            baseline,
            bmCode,
            nowIso
          )
          existingRows.push({
            id: outcomeId,
            signal_id: row.id,
            horizon: '60d',
            horizon_days: HORIZON_DAYS['60d'],
            target_eval_date: resolvedTarget.targetDate,
            observed_date: null,
            evaluated_at: null,
            observed_price_scaled: null,
            return_bps: null,
            outcome_status: 'pending',
            eval_calendar_mode: resolvedTarget.calendarMode,
            baseline_price_scaled: baseline,
            benchmark_code: bmCode,
            benchmark_return_bps: null,
            excess_return_bps: null,
            mfe_bps: null,
            mae_bps: null
          })
          existingOutcomeMap.set(row.id, existingRows)
        }
      }

      const signals = allRows.map((r) => mapSignalRow(r, existingOutcomeMap.get(r.id) ?? []))

      const expiredTransitions = findExpiredActiveSignals(signals, asOfDate)
      for (const t of expiredTransitions) {
        this.engine.run(
          `UPDATE decision_signals SET status = 'expired', status_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'active'`,
          t.statusReason,
          nowIso,
          t.signalId
        )
      }

      const updateOutcome = this.engine.prepare(
        `UPDATE decision_signal_outcomes
         SET observed_date = ?,
             observed_price_scaled = ?,
             return_bps = ?,
             outcome_status = ?,
             evaluated_at = ?,
             baseline_price_scaled = ?,
             benchmark_code = ?,
             benchmark_return_bps = ?,
             excess_return_bps = ?,
             mfe_bps = ?,
             mae_bps = ?
         WHERE signal_id = ? AND horizon = ?`
      )
      const syncMemory30d = this.engine.prepare(
        `UPDATE research_memory_entries
         SET outcome_30d_verdict = ?, outcome_30d_return_bps = ?
         WHERE signal_id = ?`
      )

      let evaluatedSignalsCount = 0
      let updatedHorizonsCount = 0
      for (const sig of signals) {
        let touched = false
        const identity: InstrumentLookupIdentity = {
          assetId: sig.assetId ?? null,
          symbol: sig.symbol,
          market: sig.market ?? null,
          currency: sig.currency ?? null,
          priceUnit: sig.priceUnit ?? null
        }

        for (const h of SIGNAL_OUTCOME_HORIZONS) {
          const current = sig.outcomes[h]
          if (!current || current.verdict !== 'pending') continue
          if (current.targetDate > asOfDate) continue

          const authoritativeBaseline =
            current.baselinePriceScaled != null && current.baselinePriceScaled > 0
              ? current.baselinePriceScaled
              : sig.entryPriceScaled != null && sig.entryPriceScaled > 0
                ? sig.entryPriceScaled
                : null
          if (authoritativeBaseline == null || authoritativeBaseline <= 0) continue

          const observed = this.lookupOutcomePrice(identity, current.targetDate, asOfDate)
          if (!observed) continue

          const benchmarkCode =
            current.benchmarkCode ?? resolveDefaultBenchmarkCodeForMarket(sig.market)
          const benchmarkEntryPriceScaled = this.lookupBenchmarkPrice(
            benchmarkCode,
            sig.entryDate,
            'on_or_before',
            asOfDate
          )
          const benchmarkObservedPriceScaled =
            benchmarkEntryPriceScaled != null
              ? this.lookupBenchmarkPrice(
                  benchmarkCode,
                  current.targetDate,
                  'on_or_after',
                  asOfDate,
                  observed.observedDate
                )
              : null

          const { windowHighPriceScaled, windowLowPriceScaled } = this.lookupWindowExtrema(
            identity,
            sig.entryDate,
            observed.observedDate,
            asOfDate,
            observed.priceScaled
          )

          const evaluation = evaluateSignalOutcome({
            action: sig.finalAction,
            entryPriceScaled: sig.entryPriceScaled,
            baselinePriceScaled: authoritativeBaseline,
            observedPriceScaled: observed.priceScaled,
            horizon: h,
            targetDate: current.targetDate,
            observedDate: observed.observedDate,
            evaluatedAt: nowIso,
            neutralBandBps,
            calendarMode: current.calendarMode ?? 'trading_day',
            benchmarkCode,
            benchmarkEntryPriceScaled,
            benchmarkObservedPriceScaled,
            windowHighPriceScaled,
            windowLowPriceScaled
          })
          if (evaluation.verdict === 'pending') continue

          updateOutcome.run(
            evaluation.observedDate,
            evaluation.observedPriceScaled,
            evaluation.returnBps,
            evaluation.verdict,
            evaluation.evaluatedAt,
            evaluation.baselinePriceScaled ?? authoritativeBaseline,
            evaluation.benchmarkCode ?? benchmarkCode,
            evaluation.benchmarkReturnBps ?? null,
            evaluation.excessReturnBps ?? null,
            evaluation.mfeBps ?? null,
            evaluation.maeBps ?? null,
            sig.id,
            h
          )
          if (h === '30d') {
            syncMemory30d.run(evaluation.verdict, evaluation.returnBps, sig.id)
          }
          updatedHorizonsCount += 1
          touched = true
        }
        if (touched) evaluatedSignalsCount += 1
      }

      return {
        evaluatedSignalsCount,
        updatedHorizonsCount,
        expiredSignalsCount: expiredTransitions.length,
        asOfDate
      }
    })
  }

  public listResearchMemory(input?: ListResearchMemoryQuery): ResearchMemoryRecord[] {
    const where: string[] = []
    const params: Array<string | number> = []
    if (input?.symbol) {
      where.push('UPPER(symbol) = ?')
      params.push(normalizeSymbol(input.symbol))
    }
    if (input?.symbols && input.symbols.length > 0) {
      const normalizedSymbols = Array.from(
        new Set(input.symbols.map(normalizeSymbol).filter(Boolean))
      )
      if (normalizedSymbols.length > 0) {
        where.push(`UPPER(symbol) IN (${normalizedSymbols.map(() => '?').join(', ')})`)
        params.push(...normalizedSymbols)
      }
    }
    if (input?.market) {
      where.push('market = ?')
      params.push(input.market)
    }
    if (input?.strategyLens) {
      where.push('strategy_lens = ?')
      params.push(input.strategyLens)
    }
    if (input?.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate)) {
      where.push('as_of_date <= ?')
      params.push(input.asOfDate)
    }
    const limit = Math.max(1, Math.min(200, Math.trunc(input?.limit ?? 50)))
    params.push(limit)
    return this.engine
      .all<ResearchMemoryRow>(
        `SELECT * FROM research_memory_entries
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY as_of_date DESC, created_at DESC, id ASC
         LIMIT ?`,
        ...params
      )
      .map(mapResearchMemoryRow)
  }

  public getSignalStats(input?: GetDecisionSignalStatsInput): DecisionSignalStatsResult {
    const where: string[] = []
    const params: string[] = []
    if (!input?.includeArchived) {
      where.push("status != 'archived'")
    }
    if (input?.strategyLens) {
      where.push('strategy_lens = ?')
      params.push(input.strategyLens)
    }
    const rows = this.engine.all<SignalRow>(
      `SELECT * FROM decision_signals
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at ASC, id ASC`,
      ...params
    )
    return computeDecisionSignalStats(this.mapSignalRows(rows))
  }

  /**
   * Returns a map keyed strictly by `${market}:${SYMBOL}` for signals with confirmed market
   * (skipping ambiguous market-null signals so cross-market symbols never collide).
   */
  public getLatestReportIdByInstrumentKey(asOfDate: string): Record<string, string> {
    const rows = this.engine.all<{ market: string | null; symbol: string; report_id: string }>(
      `SELECT s.market AS market, s.symbol AS symbol, s.report_id AS report_id
       FROM decision_signals s
       JOIN agent_analysis_reports r ON r.id = s.report_id
       WHERE r.as_of_date = ? AND s.market IS NOT NULL AND TRIM(s.market) <> ''
       ORDER BY r.created_at ASC, s.created_at ASC`,
      asOfDate
    )
    const out: Record<string, string> = {}
    for (const r of rows) {
      if (!r.market) continue
      out[`${r.market.trim()}:${normalizeSymbol(r.symbol)}`] = r.report_id
    }
    return out
  }

  public getLatestReportIdBySymbol(asOfDate: string): Record<string, string> {
    return this.getLatestReportIdByInstrumentKey(asOfDate)
  }

  /**
   * Compares historical research reports & decision signals for a symbol chronologically
   * (oldest -> newest), returning stance transitions, confidence scores, score delta vs prior
   * report, and 3d / 7d / 30d realized hit-rate accuracy.
   */
  public getSymbolThesisDrift(
    symbol: string,
    options?: { market?: Market | null; limit?: number }
  ): SymbolThesisDriftResult {
    const normSymbol = normalizeSymbol(symbol)
    const emptyBucket = (): SymbolThesisDriftAccuracyBucket => ({
      evaluatedCount: 0,
      hitCount: 0,
      missCount: 0,
      neutralCount: 0,
      pendingCount: 0,
      hitRatePct: null,
      avgReturnBps: null
    })

    if (!normSymbol) {
      return {
        symbol: '',
        market: options?.market ?? null,
        totalReports: 0,
        latestAction: null,
        latestScore: null,
        netScoreChange: null,
        stanceFlipCount: 0,
        points: [],
        realizedAccuracy: {
          '3d': emptyBucket(),
          '7d': emptyBucket(),
          '30d': emptyBucket()
        }
      }
    }

    const limit = Math.max(1, Math.min(100, Math.trunc(options?.limit ?? 50)))
    const where: string[] = ['UPPER(s.symbol) = ?']
    const params: Array<string | number> = [normSymbol]
    if (options?.market) {
      where.push('s.market = ?')
      params.push(options.market)
    }
    params.push(limit)

    type DriftJoinRow = SignalRow & {
      report_as_of_date: string
      report_created_at: string
      report_provider: AgentProviderId
      report_model_label: string | null
    }

    // Fetch latest `limit` rows descending, then reverse into strict chronological order (oldest -> newest)
    const rowsDesc = this.engine.all<DriftJoinRow>(
      `SELECT s.*,
              r.as_of_date AS report_as_of_date,
              r.created_at AS report_created_at,
              r.provider AS report_provider,
              r.model_label AS report_model_label
       FROM decision_signals s
       JOIN agent_analysis_reports r ON r.id = s.report_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.as_of_date DESC, r.created_at DESC, s.created_at DESC, s.id DESC
       LIMIT ?`,
      ...params
    )
    const rows = rowsDesc.slice().reverse()
    const outcomeMap = this.loadOutcomesForSignals(rows.map((r) => r.id))

    const points: SymbolThesisDriftPoint[] = []
    let stanceFlipCount = 0

    const horizonAccum: Record<
      '3d' | '7d' | '30d',
      { hit: number; miss: number; neutral: number; pending: number; returns: number[] }
    > = {
      '3d': { hit: 0, miss: 0, neutral: 0, pending: 0, returns: [] },
      '7d': { hit: 0, miss: 0, neutral: 0, pending: 0, returns: [] },
      '30d': { hit: 0, miss: 0, neutral: 0, pending: 0, returns: [] }
    }

    const recordHorizon = (
      horizon: '3d' | '7d' | '30d',
      verdict: SignalOutcomeVerdict | null,
      returnBps: number | null
    ): void => {
      if (!verdict || verdict === 'pending') {
        horizonAccum[horizon].pending += 1
        return
      }
      if (verdict === 'hit') horizonAccum[horizon].hit += 1
      else if (verdict === 'miss') horizonAccum[horizon].miss += 1
      else if (verdict === 'neutral') horizonAccum[horizon].neutral += 1
      if (typeof returnBps === 'number' && Number.isFinite(returnBps)) {
        horizonAccum[horizon].returns.push(returnBps)
      }
    }

    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx]
      const prev = idx > 0 ? rows[idx - 1] : null
      const signalOutcomes = outcomeMap.get(row.id) ?? []
      const byH = new Map<SignalOutcomeHorizon, OutcomeRow>()
      for (const o of signalOutcomes) {
        byH.set(o.horizon, o)
      }

      const o3 = byH.get('3d')
      const o7 = byH.get('7d')
      const o30 = byH.get('30d')

      recordHorizon('3d', o3?.outcome_status ?? null, o3?.return_bps ?? null)
      recordHorizon('7d', o7?.outcome_status ?? null, o7?.return_bps ?? null)
      recordHorizon('30d', o30?.outcome_status ?? null, o30?.return_bps ?? null)

      const scoreDeltaVsPrior = prev ? row.adjusted_score - prev.adjusted_score : null
      const actionChangedVsPrior = prev ? row.final_action !== prev.final_action : false
      if (actionChangedVsPrior) stanceFlipCount += 1

      points.push({
        reportId: row.report_id,
        signalId: row.id,
        asOfDate: row.report_as_of_date,
        createdAt: row.report_created_at,
        strategyLens: row.strategy_lens,
        provider: row.report_provider,
        modelLabel: row.report_model_label,
        action: row.final_action,
        rawAction: row.raw_action,
        adjustedScore: row.adjusted_score,
        rawScore: row.raw_score,
        scoreDeltaVsPrior,
        actionChangedVsPrior,
        confidence: row.confidence,
        thesis: row.thesis,
        invalidationCondition: row.invalidation_condition,
        targetPriceScaled: row.target_price_scaled,
        stopLossPriceScaled: row.stop_loss_price_scaled,
        outcome3dVerdict: o3?.outcome_status ?? null,
        outcome3dReturnBps: o3?.return_bps ?? null,
        outcome7dVerdict: o7?.outcome_status ?? null,
        outcome7dReturnBps: o7?.return_bps ?? null,
        outcome30dVerdict: o30?.outcome_status ?? null,
        outcome30dReturnBps: o30?.return_bps ?? null
      })
    }

    const finalizeBucket = (h: '3d' | '7d' | '30d'): SymbolThesisDriftAccuracyBucket => {
      const a = horizonAccum[h]
      const evaluatedCount = a.hit + a.miss + a.neutral
      const hitRatePct =
        evaluatedCount > 0 ? Number(((a.hit / evaluatedCount) * 100).toFixed(1)) : null
      const avgReturnBps =
        a.returns.length > 0
          ? Math.round(a.returns.reduce((acc, v) => acc + v, 0) / a.returns.length)
          : null
      return {
        evaluatedCount,
        hitCount: a.hit,
        missCount: a.miss,
        neutralCount: a.neutral,
        pendingCount: a.pending,
        hitRatePct,
        avgReturnBps
      }
    }

    const latest = points.length > 0 ? points[points.length - 1] : null
    const first = points.length > 0 ? points[0] : null
    const inferredMarket =
      options?.market ??
      rows.find((r) => r.market !== null)?.market ??
      null

    return {
      symbol: normSymbol,
      market: inferredMarket,
      totalReports: points.length,
      latestAction: latest?.action ?? null,
      latestScore: latest?.adjustedScore ?? null,
      netScoreChange:
        latest && first && points.length >= 2 ? latest.adjustedScore - first.adjustedScore : null,
      stanceFlipCount,
      points,
      realizedAccuracy: {
        '3d': finalizeBucket('3d'),
        '7d': finalizeBucket('7d'),
        '30d': finalizeBucket('30d')
      }
    }
  }
}
