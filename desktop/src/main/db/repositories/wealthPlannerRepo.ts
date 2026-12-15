// Wealth Planning, Activities Explorer, After-Tax Income Forecast, Portfolio X-Ray,
// Core Holdings Correlation, Fees Drag & Persistent AI Copilot Repository (Schema v11, v1.9.0).

import crypto from 'node:crypto'
import type {
  AfterTaxIncomeForecastResult,
  AppendCopilotMessageInput,
  BatchTagActivitiesInput,
  BatchTagActivitiesResult,
  ContributionLimitCategory,
  ContributionLimitRecord,
  CopilotMessageRecord,
  CopilotMessageRole,
  CopilotThreadRecord,
  CreateCopilotThreadInput,
  CurrencyCode,
  DividendTaxRuleRecord,
  DividendTaxScopeKind,
  EditLedgerActivityInput,
  EditLedgerActivityResult,
  ExecuteSipPlanInput,
  ExecuteSipPlanResult,
  FeesDragSummaryResult,
  GetReturnCalendarInput,
  LedgerActivityItem,
  LedgerEventRecord,
  LedgerEventType,
  LedgerEventWithEntries,
  LinkTransferPairsInput,
  LinkTransferPairsResult,
  LinkedTransferPairReceipt,
  ListLedgerActivitiesInput,
  ListLedgerActivitiesResult,
  PortfolioXrayResult,
  PriceObservationRecord,
  ProfileId,
  ReturnCalendarResult,
  ReverseLedgerActivityInput,
  ScanUnmatchedTransfersInput,
  ScanUnmatchedTransfersResult,
  SipFrequency,
  SipPlanRecord,
  UpsertContributionLimitInput,
  UpsertDividendTaxRuleInput,
  UpsertSipPlanInput,
  UpsertWealthGoalInput,
  ViewScope,
  WealthCorrelationMatrixResult,
  WealthGoalCategory,
  WealthGoalProgress,
  WealthGoalRecord
} from '../../../shared/types/domain'
import { ALL_GROUP_SCOPE_KEY } from '../../../shared/types/domain'
import {
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  calcGrossMinor,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import {
  computeAfterTaxIncomeForecast,
  computeGoalProgressAndProjections,
  computeNextSipDate,
  computeReturnCalendar
} from '../../../shared/engine/wealthPlanner'
import {
  computeCorrelationMatrix,
  computeFeesDragSummary,
  computePortfolioXray
} from '../../../shared/engine/portfolioXray'
import {
  detectUnmatchedTransferPairs,
  type TransferMatchEventInput
} from '../../../shared/engine/transferMatching'
import { createVerifiedBackupSync } from '../backup'
import { DbEngineError, type SqliteEngine } from '../engine'
import type { PortfolioRepository } from './portfolioRepo'
import type { ObligationsRepository } from './obligationsRepo'
import {
  mapAccountRow,
  mapAssetRow,
  mapCashEntryRow,
  mapEventRow,
  mapIncomeAnnouncementRow,
  mapPositionEntryRow,
  mapPriceObservationRow,
  mapSnapshotRow,
  type AccountRow,
  type AssetRow,
  type CashEntryRow,
  type IncomeAnnouncementRow,
  type LedgerEventRow,
  type PositionEntryRow,
  type PriceObservationRow,
  type SnapshotRow
} from './portfolioRowMappers'
import { runAtomicWrite, type RepositoryOptions, type RepositoryWriteGate } from './settingsAlertsRepo'

// ---------------------------------------------------------------------------
// Raw SQLite Row Types
// ---------------------------------------------------------------------------

interface WealthGoalRow {
  id: string
  name: string
  category: WealthGoalCategory
  target_amount_minor: number
  currency: CurrencyCode
  target_date: string
  linked_account_ids_json: string
  linked_group_id: string | null
  monthly_contribution_minor: number
  expected_annual_return_bps: number
  notes: string | null
  archived: number
  created_at: string
  updated_at: string
}

interface ContributionLimitRow {
  id: string
  name: string
  tax_year: number
  category: ContributionLimitCategory
  annual_limit_minor: number
  contributed_minor: number
  currency: CurrencyCode
  linked_account_id: string | null
  notes: string | null
  updated_at: string
}

interface SipPlanJoinRow {
  id: string
  asset_id: string
  account_id: string
  asset_symbol: string
  asset_name: string
  account_name: string
  amount_minor: number
  currency: CurrencyCode
  frequency: SipFrequency
  day_of_period: number
  next_run_date: string
  active: number
  note: string | null
  last_executed_at: string | null
  created_at: string
  updated_at: string
}

interface DividendTaxRuleRow {
  id: string
  scope_kind: DividendTaxScopeKind
  scope_key: string
  withholding_bps: number
  updated_at: string
}

interface CopilotThreadRow {
  id: string
  title: string
  context_scope: string
  created_at: string
  updated_at: string
  message_count?: number
}

interface CopilotMessageRow {
  id: string
  thread_id: string
  role: CopilotMessageRole
  content: string
  provider: string | null
  model_label: string | null
  proposed_actions_json: string | null
  cited_symbols_json: string | null
  created_at: string
}

interface ActivityEventRow extends LedgerEventRow {
  tags_json?: string | null
}

// ---------------------------------------------------------------------------
// Normalization & Mapping Helpers
// ---------------------------------------------------------------------------

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  } catch {
    return []
  }
}

function normalizeTags(rawTags: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const tag of rawTags) {
    const clean = tag.trim().slice(0, 40)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= 20) break
  }
  return out
}

function mapWealthGoalRow(row: WealthGoalRow): WealthGoalRecord {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    targetAmountMinor: Number(row.target_amount_minor),
    currency: row.currency,
    targetDate: row.target_date,
    linkedAccountIds: safeParseStringArray(row.linked_account_ids_json),
    linkedGroupId: row.linked_group_id,
    monthlyContributionMinor: Number(row.monthly_contribution_minor),
    expectedAnnualReturnBps: Number(row.expected_annual_return_bps),
    notes: row.notes,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapContributionLimitRow(row: ContributionLimitRow): ContributionLimitRecord {
  const annual = Number(row.annual_limit_minor)
  const contributed = Number(row.contributed_minor)
  const remaining = Math.max(0, annual - contributed)
  const progressPct = annual > 0 ? Number(((contributed / annual) * 100).toFixed(2)) : 0
  return {
    id: row.id,
    name: row.name,
    taxYear: Number(row.tax_year),
    category: row.category,
    annualLimitMinor: annual,
    contributedMinor: contributed,
    remainingMinor: remaining,
    progressPct,
    currency: row.currency,
    linkedAccountId: row.linked_account_id,
    notes: row.notes,
    updatedAt: row.updated_at
  }
}

function mapSipPlanRow(row: SipPlanJoinRow): SipPlanRecord {
  return {
    id: row.id,
    assetId: row.asset_id,
    accountId: row.account_id,
    assetSymbol: row.asset_symbol,
    assetName: row.asset_name,
    accountName: row.account_name,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    frequency: row.frequency,
    dayOfPeriod: Number(row.day_of_period),
    nextRunDate: row.next_run_date,
    active: row.active === 1,
    note: row.note,
    lastExecutedAt: row.last_executed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapDividendTaxRuleRow(row: DividendTaxRuleRow): DividendTaxRuleRecord {
  return {
    id: row.id,
    scopeKind: row.scope_kind,
    scopeKey: row.scope_key,
    withholdingBps: Number(row.withholding_bps),
    updatedAt: row.updated_at
  }
}

function mapCopilotThreadRow(row: CopilotThreadRow): CopilotThreadRecord {
  return {
    id: row.id,
    title: row.title,
    contextScope: row.context_scope,
    messageCount: Number(row.message_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapCopilotMessageRow(row: CopilotMessageRow): CopilotMessageRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    role: row.role,
    content: row.content,
    provider: row.provider,
    modelLabel: row.model_label,
    proposedActionsJson: row.proposed_actions_json,
    citedSymbols: safeParseStringArray(row.cited_symbols_json),
    createdAt: row.created_at
  }
}

// ---------------------------------------------------------------------------
// WealthPlannerRepository
// ---------------------------------------------------------------------------

export class WealthPlannerRepository {
  private readonly engine: SqliteEngine
  private readonly portfolio: PortfolioRepository
  private readonly obligations: ObligationsRepository
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string

  constructor(
    engine: SqliteEngine,
    portfolio: PortfolioRepository,
    obligations: ObligationsRepository,
    options: RepositoryOptions = {}
  ) {
    this.engine = engine
    this.portfolio = portfolio
    this.obligations = obligations
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
  }

  private todayIso(): string {
    return getTodayIsoInTimezone(this.nowProvider(), 'Asia/Shanghai')
  }

  // -------------------------------------------------------------------------
  // 1. Activities Explorer (Search, Filter, Batch Tag, Safe Reversal)
  // -------------------------------------------------------------------------

  public listLedgerActivities(
    filter: ListLedgerActivitiesInput = {}
  ): ListLedgerActivitiesResult {
    const baseCurrency = this.portfolio.getBaseCurrency()
    const accounts = this.engine.all<AccountRow>('SELECT * FROM accounts').map(mapAccountRow)
    const assets = this.engine.all<AssetRow>('SELECT * FROM assets').map(mapAssetRow)
    const accountById = new Map(accounts.map((a) => [a.id, a]))
    const assetById = new Map(assets.map((a) => [a.id, a]))

    const eventRows = this.engine.all<ActivityEventRow>(
      `SELECT * FROM ledger_events
       ORDER BY event_date DESC, seq_in_day DESC, id DESC`
    )

    const reversedIds = new Set<string>()
    const allTagSet = new Set<string>()
    for (const ev of eventRows) {
      if (ev.event_type === 'REVERSAL' && ev.reverses_event_id) {
        reversedIds.add(ev.reverses_event_id)
      }
      for (const tag of safeParseStringArray(ev.tags_json)) {
        allTagSet.add(tag)
      }
    }

    const posRows = this.engine.all<PositionEntryRow>('SELECT * FROM position_entries')
    const cashRows = this.engine.all<CashEntryRow>('SELECT * FROM cash_entries')
    const cpRows = this.engine.all<{
      event_id: string
      account_id: string
      currency: CurrencyCode
      observed_total_balance_minor: number
    }>(
      'SELECT event_id, account_id, currency, observed_total_balance_minor FROM cash_checkpoints'
    )
    const calRows = this.engine.all<{
      event_id: string
      asset_id: string
      observed_balance_minor: number
      linked_cash_account_id: string | null
    }>(
      'SELECT event_id, asset_id, observed_balance_minor, linked_cash_account_id FROM calibration_entries'
    )

    const posByEvent = new Map<string, PositionEntryRow[]>()
    for (const r of posRows) {
      const list = posByEvent.get(r.event_id)
      if (list) list.push(r)
      else posByEvent.set(r.event_id, [r])
    }
    const cashByEvent = new Map<string, CashEntryRow[]>()
    for (const r of cashRows) {
      const list = cashByEvent.get(r.event_id)
      if (list) list.push(r)
      else cashByEvent.set(r.event_id, [r])
    }
    const cpByEvent = new Map<string, (typeof cpRows)[number]>()
    for (const r of cpRows) {
      if (!cpByEvent.has(r.event_id)) cpByEvent.set(r.event_id, r)
    }
    const calByEvent = new Map<string, (typeof calRows)[number]>()
    for (const r of calRows) {
      if (!calByEvent.has(r.event_id)) calByEvent.set(r.event_id, r)
    }

    const typeFilter =
      filter.eventTypes && filter.eventTypes.length > 0 ? new Set(filter.eventTypes) : null
    const searchLower = filter.search?.trim().toLowerCase() ?? ''
    const tagLower = filter.tag?.trim().toLowerCase() ?? ''
    const includeReversed = filter.includeReversed ?? true

    const matched: LedgerActivityItem[] = []

    for (const evRow of eventRows) {
      const isReversed = reversedIds.has(evRow.id)
      if (!includeReversed && (isReversed || evRow.event_type === 'REVERSAL')) {
        continue
      }
      if (filter.dateFrom && evRow.event_date < filter.dateFrom) continue
      if (filter.dateTo && evRow.event_date > filter.dateTo) continue
      if (typeFilter && !typeFilter.has(evRow.event_type as LedgerEventType)) continue

      const peList = posByEvent.get(evRow.id) ?? []
      const ceList = cashByEvent.get(evRow.id) ?? []
      const cp = cpByEvent.get(evRow.id) ?? null
      const cal = calByEvent.get(evRow.id) ?? null

      // Account / Asset membership checks across ALL legs of the event
      if (filter.accountId) {
        const hasAccount =
          peList.some((p) => p.account_id === filter.accountId) ||
          ceList.some((c) => c.account_id === filter.accountId) ||
          cp?.account_id === filter.accountId ||
          cal?.linked_cash_account_id === filter.accountId ||
          (cal ? assetById.get(cal.asset_id)?.accountId === filter.accountId : false)
        if (!hasAccount) continue
      }

      if (filter.assetId) {
        const hasAsset =
          peList.some((p) => p.asset_id === filter.assetId) || cal?.asset_id === filter.assetId
        if (!hasAsset) continue
      }

      const primaryPe = peList[0] ?? null
      const primaryCe = ceList[0] ?? null
      const assetId = primaryPe?.asset_id ?? cal?.asset_id ?? null
      const asset = assetId ? (assetById.get(assetId) ?? null) : null
      const accountId =
        primaryPe?.account_id ??
        primaryCe?.account_id ??
        cp?.account_id ??
        cal?.linked_cash_account_id ??
        asset?.accountId ??
        null
      const account = accountId ? (accountById.get(accountId) ?? null) : null

      const tags = safeParseStringArray(evRow.tags_json)
      if (tagLower && !tags.some((t) => t.toLowerCase() === tagLower)) continue

      if (searchLower) {
        const haystack = [
          evRow.event_type,
          evRow.note ?? '',
          asset?.symbol ?? '',
          asset?.name ?? '',
          account?.name ?? '',
          account?.institution ?? '',
          ...tags
        ]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(searchLower)) continue
      }

      const feeMinor = peList.reduce((sum, p) => sum + Number(p.fee_minor), 0)
      const taxMinor = peList.reduce((sum, p) => sum + Number(p.tax_minor), 0)
      const netCashDeltaMinor =
        ceList.length > 0 ? ceList.reduce((sum, c) => sum + Number(c.amount_delta_minor), 0) : null
      const grossAmountMinor = primaryPe
        ? Number(primaryPe.gross_amount_minor)
        : primaryCe
          ? Math.abs(Number(primaryCe.amount_delta_minor))
          : cal
            ? Number(cal.observed_balance_minor)
            : cp
              ? Number(cp.observed_total_balance_minor)
              : 0
      const baseAmountMinor = primaryPe
        ? Number(primaryPe.base_amount_minor)
        : primaryCe
          ? Number(primaryCe.base_amount_minor)
          : grossAmountMinor
      const currency: CurrencyCode =
        primaryPe?.currency ??
        primaryCe?.currency ??
        cp?.currency ??
        asset?.currency ??
        account?.defaultCurrency ??
        baseCurrency

      matched.push({
        eventId: evRow.id,
        eventType: evRow.event_type as LedgerEventType,
        eventDate: evRow.event_date,
        seqInDay: Number(evRow.seq_in_day),
        accountId,
        accountName: account?.name ?? null,
        assetId,
        symbol: asset?.symbol ?? null,
        assetName: asset?.name ?? null,
        market: asset?.market ?? null,
        quantityDeltaScaled: primaryPe ? Number(primaryPe.quantity_delta_scaled) : null,
        unitPriceScaled: primaryPe ? Number(primaryPe.unit_price_scaled) : null,
        grossAmountMinor,
        feeMinor,
        taxMinor,
        netCashDeltaMinor,
        baseAmountMinor,
        currency,
        source: evRow.source as LedgerEventRecord['source'],
        note: evRow.note,
        tags,
        reversesEventId: evRow.reverses_event_id,
        isReversed,
        canReverse: evRow.event_type !== 'REVERSAL' && !isReversed,
        createdAt: evRow.created_at
      })
    }

    const totalCount = matched.length
    const limit = Math.max(1, Math.min(500, Math.trunc(filter.limit ?? 100)))
    const offset = Math.max(0, Math.trunc(filter.offset ?? 0))

    return {
      items: matched.slice(offset, offset + limit),
      totalCount,
      allTags: Array.from(allTagSet).sort((a, b) => a.localeCompare(b)),
      limit,
      offset
    }
  }

  public batchTagActivities(input: BatchTagActivitiesInput): BatchTagActivitiesResult {
    const cleanEventIds = Array.from(
      new Set(input.eventIds.map((id) => id.trim()).filter((id) => id.length > 0))
    )
    if (cleanEventIds.length === 0) {
      return { updatedCount: 0, updatedEventIds: [] }
    }
    const incomingTags = normalizeTags(input.tags)

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const selectStmt = this.engine.prepare('SELECT id, tags_json FROM ledger_events WHERE id = ?')
      const updateStmt = this.engine.prepare('UPDATE ledger_events SET tags_json = ? WHERE id = ?')
      const updatedEventIds: string[] = []

      for (const eventId of cleanEventIds) {
        const existing = selectStmt.get(eventId) as { id: string; tags_json: string | null } | undefined
        if (!existing) continue
        const nextTags =
          input.mode === 'replace'
            ? incomingTags
            : normalizeTags([...safeParseStringArray(existing.tags_json), ...incomingTags])
        updateStmt.run(JSON.stringify(nextTags), eventId)
        updatedEventIds.push(eventId)
      }

      if (updatedEventIds.length > 0) {
        this.portfolio.invalidateReadCache()
      }

      return {
        updatedCount: updatedEventIds.length,
        updatedEventIds
      }
    })
  }

  public reverseLedgerActivity(input: ReverseLedgerActivityInput): LedgerEventWithEntries {
    return this.portfolio.reverseEvent(input.eventId, input.reason ?? null)
  }

  /**
   * Atomically edits an existing ledger activity inside ONE SQLite `BEGIN IMMEDIATE`
   * transaction by reversing the original event (`REVERSAL`) and inserting the replacement
   * event preserving immutable double-entry provenance (`event_type`, `account_id`, `asset_id`,
   * `currency`, `tx_fx_rate_micros`, `tags_json`, `source`). Any validation or chronological
   * oversell failure rolls back the entire transaction so the original entry remains untouched.
   */
  public editLedgerActivity(input: EditLedgerActivityInput): EditLedgerActivityResult {
    const cleanEventId = input.eventId?.trim() ?? ''
    if (!cleanEventId) {
      throw new DbEngineError('VALIDATION_ERROR', 'eventId is required')
    }

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const rawRow = this.engine.get<ActivityEventRow>(
        'SELECT * FROM ledger_events WHERE id = ?',
        cleanEventId
      )
      if (!rawRow) {
        throw new DbEngineError('NOT_FOUND', `Ledger event not found: ${cleanEventId}`)
      }

      const original = this.portfolio.getEventWithEntries(cleanEventId)
      if (!original) {
        throw new DbEngineError('NOT_FOUND', `Ledger event not found: ${cleanEventId}`)
      }

      const origType = original.event.eventType
      if (origType === 'REVERSAL') {
        throw new DbEngineError('VALIDATION_ERROR', 'Cannot edit a REVERSAL ledger event')
      }
      if (origType === 'SPLIT') {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Cannot edit a SPLIT corporate action event; reverse and re-apply split instead'
        )
      }
      if (
        origType === 'REPAYMENT' ||
        origType === 'FUND_SUBSCRIBE_CONFIRM' ||
        origType === 'DIVIDEND_TAX_ADJUSTMENT' ||
        origType === 'DRIP'
      ) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Ledger event type "${origType}" cannot be edited inline`
        )
      }

      const existingRev = this.engine.get<{ id: string }>(
        `SELECT id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id = ?
         LIMIT 1`,
        cleanEventId
      )
      if (existingRev) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Ledger event ${cleanEventId} has already been reversed and cannot be edited`
        )
      }

      // Reject editing half of an atomic DRIP pair (DIVIDEND + BUY sharing transfer_pair_id)
      if (
        original.event.transferPairId &&
        (origType === 'DIVIDEND' || origType === 'BUY')
      ) {
        const sibling = this.engine.get<{ id: string }>(
          `SELECT id FROM ledger_events
           WHERE transfer_pair_id = ? AND id != ? AND event_type IN ('DIVIDEND', 'BUY')
           LIMIT 1`,
          original.event.transferPairId,
          cleanEventId
        )
        if (sibling) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            'Paired DRIP events cannot be edited individually; reverse and re-record instead'
          )
        }
      }

      const originalTagsJson = rawRow.tags_json ?? '[]'
      const nextEventDate = input.eventDate?.trim() || original.event.eventDate
      const nextNote =
        input.note === undefined
          ? original.event.note
          : input.note === null
            ? null
            : input.note.trim() || null
      const reversalReason = input.reason?.trim() || 'Edited by user'

      const primaryPe = original.positionEntries[0] ?? null
      const primaryCe = original.cashEntries[0] ?? null
      const primaryCal = original.calibrationEntries[0] ?? null
      const primaryCp = original.cashCheckpoints[0] ?? null

      const tradeMeta = {
        source: original.event.source,
        institutionCode: original.event.institutionCode,
        externalAccountRef: original.event.externalAccountRef,
        externalTxId: null
      }

      const insertReplacement = (): LedgerEventWithEntries => {
        let created: LedgerEventWithEntries

        // 1. Track B Calibration Events (CONTRIBUTION / REDEMPTION / VALUATION / CALIBRATION)
        if (primaryCal) {
          const origFlow = primaryPe?.grossAmountMinor ?? null
          let observedBalanceMinor = primaryCal.observedBalanceMinor
          let principalCostMinor = primaryCal.principalCostMinor
          let flowAmountMinor: number | undefined

          if (input.amountMinor !== undefined && input.amountMinor !== null) {
            if (primaryCal.entryKind === 'CONTRIBUTION' && origFlow !== null) {
              if (input.amountMinor <= 0) {
                throw new DbEngineError('VALIDATION_ERROR', 'CONTRIBUTION amountMinor must be > 0')
              }
              const delta = input.amountMinor - origFlow
              observedBalanceMinor = Math.max(0, primaryCal.observedBalanceMinor + delta)
              principalCostMinor = Math.max(0, primaryCal.principalCostMinor + delta)
              flowAmountMinor = input.amountMinor
            } else if (primaryCal.entryKind === 'REDEMPTION' && origFlow !== null) {
              if (input.amountMinor <= 0) {
                throw new DbEngineError('VALIDATION_ERROR', 'REDEMPTION amountMinor must be > 0')
              }
              const delta = input.amountMinor - origFlow
              observedBalanceMinor = Math.max(0, primaryCal.observedBalanceMinor - delta)
              principalCostMinor = Math.max(0, primaryCal.principalCostMinor - delta)
              flowAmountMinor = input.amountMinor
            } else {
              observedBalanceMinor = input.amountMinor
            }
          } else if (origFlow !== null && (primaryCal.entryKind === 'CONTRIBUTION' || primaryCal.entryKind === 'REDEMPTION')) {
            flowAmountMinor = origFlow
          }

          created = this.portfolio.recordCalibration({
            assetId: primaryCal.assetId,
            entryKind: primaryCal.entryKind,
            observedDate: nextEventDate,
            observedBalanceMinor,
            principalCostMinor,
            flowAmountMinor,
            linkedCashAccountId: primaryCal.linkedCashAccountId,
            txFxRateMicros: primaryPe?.txFxRateMicros ?? primaryCe?.txFxRateMicros,
            note: nextNote
          })

          this.engine.run(
            `UPDATE ledger_events
             SET source = ?, institution_code = ?, external_account_ref = ?, tags_json = ?
             WHERE id = ?`,
            original.event.source,
            original.event.institutionCode,
            original.event.externalAccountRef,
            originalTagsJson,
            created.event.id
          )
          return created
        }

        // 2. Cash Checkpoint Events (CALIBRATION with cash_checkpoints)
        if (primaryCp) {
          const nextObserved =
            input.amountMinor !== undefined && input.amountMinor !== null
              ? input.amountMinor
              : primaryCp.observedTotalBalanceMinor
          created = this.portfolio.recordCashCheckpoint({
            accountId: primaryCp.accountId,
            currency: primaryCp.currency,
            observedDate: nextEventDate,
            observedTotalBalanceMinor: nextObserved,
            frozenBalanceMinor: Math.min(primaryCp.frozenBalanceMinor, Math.max(0, nextObserved)),
            note: nextNote
          })
          this.engine.run(
            `UPDATE ledger_events
             SET source = ?, institution_code = ?, external_account_ref = ?, tags_json = ?
             WHERE id = ?`,
            original.event.source,
            original.event.institutionCode,
            original.event.externalAccountRef,
            originalTagsJson,
            created.event.id
          )
          return created
        }

        // 3. DEPOSIT / WITHDRAW
        if (origType === 'DEPOSIT' || origType === 'WITHDRAW') {
          if (!primaryCe) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `${origType} event ${cleanEventId} has no cash entry`
            )
          }
          const nextAmount =
            input.amountMinor !== undefined && input.amountMinor !== null
              ? input.amountMinor
              : Math.abs(primaryCe.amountDeltaMinor)
          if (nextAmount <= 0) {
            throw new DbEngineError('VALIDATION_ERROR', `${origType} requires amountMinor > 0`)
          }
          created = this.portfolio.recordTrade(
            {
              eventType: origType,
              eventDate: nextEventDate,
              accountId: primaryCe.accountId,
              cashAccountId: primaryCe.accountId,
              linkCashAccount: true,
              grossAmountMinor: nextAmount,
              currency: primaryCe.currency,
              txFxRateMicros: primaryCe.txFxRateMicros,
              note: nextNote
            },
            tradeMeta
          )
          this.engine.run(
            'UPDATE ledger_events SET tags_json = ? WHERE id = ?',
            originalTagsJson,
            created.event.id
          )
          return created
        }

        // 4. Position-priced events (BUY / SELL / OPENING_POSITION / LEGACY_MATCHED / TRANSFER_EXTERNAL)
        if (
          origType === 'BUY' ||
          origType === 'SELL' ||
          origType === 'OPENING_POSITION' ||
          origType === 'LEGACY_MATCHED' ||
          origType === 'TRANSFER_EXTERNAL'
        ) {
          if (!primaryPe) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `${origType} event ${cleanEventId} has no position entry`
            )
          }
          const origQty = Math.abs(primaryPe.quantityDeltaScaled)
          const qtyProvided = input.quantityScaled !== undefined && input.quantityScaled !== null
          const priceProvided = input.unitPriceScaled !== undefined && input.unitPriceScaled !== null
          const amountProvided = input.amountMinor !== undefined && input.amountMinor !== null

          const nextQty = qtyProvided ? input.quantityScaled! : origQty
          if (nextQty <= 0) {
            throw new DbEngineError('VALIDATION_ERROR', `${origType} requires positive quantityScaled`)
          }

          const nextFee =
            input.feeMinor !== undefined && input.feeMinor !== null
              ? input.feeMinor
              : primaryPe.feeMinor
          const nextTax =
            input.taxMinor !== undefined && input.taxMinor !== null
              ? input.taxMinor
              : primaryPe.taxMinor

          let nextUnitPrice: number | undefined
          let nextGrossMinor: number
          if (amountProvided) {
            if (input.amountMinor! <= 0) {
              throw new DbEngineError('VALIDATION_ERROR', `${origType} requires positive amountMinor`)
            }
            nextGrossMinor = input.amountMinor!
            nextUnitPrice =
              priceProvided && input.unitPriceScaled! > 0 ? input.unitPriceScaled! : undefined
          } else if (qtyProvided || priceProvided) {
            const effPrice = priceProvided ? input.unitPriceScaled! : primaryPe.unitPriceScaled
            if (effPrice <= 0) {
              throw new DbEngineError(
                'VALIDATION_ERROR',
                `${origType} requires positive unitPriceScaled or amountMinor`
              )
            }
            nextUnitPrice = effPrice
            nextGrossMinor = calcGrossMinor(nextQty, effPrice, primaryPe.currency)
          } else {
            nextUnitPrice = primaryPe.unitPriceScaled > 0 ? primaryPe.unitPriceScaled : undefined
            nextGrossMinor = primaryPe.grossAmountMinor
          }

          const isBackfill =
            origType === 'OPENING_POSITION' ||
            origType === 'LEGACY_MATCHED' ||
            origType === 'TRANSFER_EXTERNAL'
          const preserveCostBasis =
            isBackfill &&
            !qtyProvided &&
            !priceProvided &&
            !amountProvided &&
            input.feeMinor === undefined &&
            input.taxMinor === undefined

          created = this.portfolio.recordTrade(
            {
              eventType: origType,
              eventDate: nextEventDate,
              accountId: primaryPe.accountId,
              assetId: primaryPe.assetId,
              cashAccountId: primaryCe?.accountId ?? primaryPe.accountId,
              linkCashAccount:
                origType === 'BUY' ? true : isBackfill ? false : original.cashEntries.length > 0,
              quantityScaled: nextQty,
              unitPriceScaled: nextUnitPrice,
              grossAmountMinor: nextGrossMinor,
              feeMinor: nextFee,
              taxMinor: nextTax,
              currency: primaryPe.currency,
              txFxRateMicros: primaryPe.txFxRateMicros,
              costBasisOverrideMinor: preserveCostBasis ? primaryPe.costBasisOverrideMinor : null,
              note: nextNote
            },
            tradeMeta
          )
          this.engine.run(
            'UPDATE ledger_events SET tags_json = ? WHERE id = ?',
            originalTagsJson,
            created.event.id
          )
          return created
        }

        // 5. TRANSFER_INTERNAL (asset or cash)
        if (origType === 'TRANSFER_INTERNAL') {
          if (original.positionEntries.length >= 2) {
            const outPe = original.positionEntries.find((p) => p.quantityDeltaScaled < 0)
            const inPe = original.positionEntries.find((p) => p.quantityDeltaScaled > 0)
            if (!outPe || !inPe) {
              throw new DbEngineError(
                'VALIDATION_ERROR',
                `Asset TRANSFER_INTERNAL ${cleanEventId} is missing source or destination leg`
              )
            }
            const qtyProvided = input.quantityScaled !== undefined && input.quantityScaled !== null
            const priceProvided =
              input.unitPriceScaled !== undefined && input.unitPriceScaled !== null
            const amountProvided = input.amountMinor !== undefined && input.amountMinor !== null
            const nextQty = qtyProvided ? input.quantityScaled! : Math.abs(outPe.quantityDeltaScaled)
            const nextUnitPrice = priceProvided
              ? input.unitPriceScaled!
              : outPe.unitPriceScaled > 0
                ? outPe.unitPriceScaled
                : undefined
            const nextGross = amountProvided
              ? input.amountMinor!
              : qtyProvided || priceProvided
                ? calcGrossMinor(nextQty, nextUnitPrice ?? outPe.unitPriceScaled, outPe.currency)
                : outPe.grossAmountMinor

            created = this.portfolio.recordTrade(
              {
                eventType: 'TRANSFER_INTERNAL',
                eventDate: nextEventDate,
                accountId: outPe.accountId,
                assetId: outPe.assetId,
                targetAccountId: inPe.accountId,
                targetAssetId: inPe.assetId,
                linkCashAccount: false,
                quantityScaled: nextQty,
                unitPriceScaled: nextUnitPrice,
                grossAmountMinor: nextGross,
                currency: outPe.currency,
                txFxRateMicros: outPe.txFxRateMicros,
                costBasisOverrideMinor:
                  !qtyProvided && !priceProvided && !amountProvided
                    ? outPe.costBasisOverrideMinor
                    : null,
                note: nextNote
              },
              tradeMeta
            )
            this.engine.run(
              'UPDATE ledger_events SET tags_json = ? WHERE id = ?',
              originalTagsJson,
              created.event.id
            )
            return created
          }

          const outCe = original.cashEntries.find((c) => c.amountDeltaMinor < 0)
          const inCe = original.cashEntries.find((c) => c.amountDeltaMinor > 0)
          if (!outCe || !inCe) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `Cash TRANSFER_INTERNAL ${cleanEventId} is missing source or destination leg`
            )
          }
          const nextAmount =
            input.amountMinor !== undefined && input.amountMinor !== null
              ? input.amountMinor
              : Math.abs(outCe.amountDeltaMinor)
          created = this.portfolio.recordTrade(
            {
              eventType: 'TRANSFER_INTERNAL',
              eventDate: nextEventDate,
              accountId: outCe.accountId,
              targetAccountId: inCe.accountId,
              linkCashAccount: true,
              grossAmountMinor: nextAmount,
              currency: outCe.currency,
              txFxRateMicros: outCe.txFxRateMicros,
              note: nextNote
            },
            tradeMeta
          )
          this.engine.run(
            'UPDATE ledger_events SET tags_json = ? WHERE id = ?',
            originalTagsJson,
            created.event.id
          )
          return created
        }

        // 6. DIVIDEND / INTEREST / FEE / FUND_SUBSCRIBE_PENDING
        if (
          origType === 'DIVIDEND' ||
          origType === 'INTEREST' ||
          origType === 'FEE' ||
          origType === 'FUND_SUBSCRIBE_PENDING'
        ) {
          const accountId = primaryPe?.accountId ?? primaryCe?.accountId
          const currency = primaryPe?.currency ?? primaryCe?.currency
          const txFxRateMicros = primaryPe?.txFxRateMicros ?? primaryCe?.txFxRateMicros
          if (!accountId || !currency) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `${origType} event ${cleanEventId} is missing account or currency context`
            )
          }
          const origGross = primaryPe
            ? origType === 'FEE'
              ? primaryPe.feeMinor || primaryPe.grossAmountMinor
              : primaryPe.grossAmountMinor
            : Math.abs(primaryCe?.amountDeltaMinor ?? 0)
          const nextAmount =
            input.amountMinor !== undefined && input.amountMinor !== null
              ? input.amountMinor
              : origGross
          let nextFee =
            input.feeMinor !== undefined && input.feeMinor !== null
              ? input.feeMinor
              : (primaryPe?.feeMinor ?? 0)
          let nextTax =
            input.taxMinor !== undefined && input.taxMinor !== null
              ? input.taxMinor
              : (primaryPe?.taxMinor ?? 0)
          let nextGross = nextAmount

          if (origType === 'FEE') {
            if (input.feeMinor !== undefined && input.feeMinor !== null) {
              nextFee = input.feeMinor
              nextGross = input.amountMinor ?? input.feeMinor
            } else if (input.amountMinor !== undefined && input.amountMinor !== null) {
              nextFee = input.amountMinor
              nextGross = input.amountMinor
              nextTax = input.taxMinor ?? 0
            }
          }

          created = this.portfolio.recordTrade(
            {
              eventType: origType,
              eventDate: nextEventDate,
              accountId,
              assetId: primaryPe?.assetId ?? null,
              cashAccountId: primaryCe?.accountId ?? accountId,
              linkCashAccount: original.cashEntries.length > 0,
              grossAmountMinor: nextGross,
              feeMinor: nextFee,
              taxMinor: nextTax,
              currency,
              txFxRateMicros,
              isSpecialDistribution: original.event.isSpecialDistribution,
              taxUnknown: original.event.taxUnknown,
              note: nextNote
            },
            tradeMeta
          )
          this.engine.run(
            'UPDATE ledger_events SET tags_json = ? WHERE id = ?',
            originalTagsJson,
            created.event.id
          )
          return created
        }

        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Ledger event type "${origType}" is not supported for inline editing`
        )
      }

      // Execute REVERSAL + REPLACEMENT atomically inside the single outer BEGIN IMMEDIATE tx.
      // If reversing a positive-qty acquisition (e.g. BUY) first temporarily trips the oversell
      // guard due to a later SELL, reverseEvent's inner SAVEPOINT rolls back cleanly and we
      // insert the replacement first, then reverse the original so the chronological oversell
      // guard validates the FINAL net state (and rolls back the entire outer tx if still oversold!).
      let reversal: LedgerEventWithEntries
      let replacement: LedgerEventWithEntries
      try {
        reversal = this.portfolio.reverseEvent(cleanEventId, reversalReason)
        replacement = insertReplacement()
      } catch (err) {
        if (
          err instanceof DbEngineError &&
          err.code === 'OVERSELL_ERROR' &&
          primaryPe !== null &&
          primaryPe.quantityDeltaScaled > 0
        ) {
          this.portfolio.invalidateReadCache()
          replacement = insertReplacement()
          reversal = this.portfolio.reverseEvent(cleanEventId, reversalReason)
        } else {
          throw err
        }
      }

      this.portfolio.invalidateReadCache()

      return {
        reversedEventId: reversal.event.id,
        newEventId: replacement.event.id,
        originalEventId: cleanEventId
      }
    })
  }

  // -------------------------------------------------------------------------
  // 1b. Monthly & Yearly Return Calendar (v1.9.4, Strictly Snapshot-Backed)
  // -------------------------------------------------------------------------

  public getReturnCalendar(input: GetReturnCalendarInput = {}): ReturnCalendarResult {
    const scope: ViewScope = input.scope ?? 'net_worth'
    const groupScopeKey = input.groupScopeKey?.trim() || ALL_GROUP_SCOPE_KEY
    const baseCurrency = this.portfolio.getBaseCurrency()

    const rows = this.engine.all<SnapshotRow>(
      `SELECT * FROM portfolio_snapshots
       WHERE scope = ? AND group_scope_key = ? AND base_currency = ?
       ORDER BY snapshot_date ASC, version ASC`,
      scope,
      groupScopeKey,
      baseCurrency
    )
    const snapshots = rows.map(mapSnapshotRow)

    return computeReturnCalendar({
      snapshots,
      currency: baseCurrency,
      scope,
      year: input.year,
      month: input.month,
      fallbackDate: this.nowProvider().toISOString().slice(0, 10)
    })
  }

  // -------------------------------------------------------------------------
  // 2. Wealth Goals CRUD & Live Progress Projections
  // -------------------------------------------------------------------------

  public listGoals(options?: {
    includeArchived?: boolean
    asOfDate?: string
  }): WealthGoalProgress[] {
    const asOfDate = options?.asOfDate ?? this.todayIso()
    const whereSql = options?.includeArchived ? '' : 'WHERE archived = 0'
    const rows = this.engine.all<WealthGoalRow>(
      `SELECT * FROM wealth_goals ${whereSql} ORDER BY archived ASC, target_date ASC, created_at ASC`
    )
    const goals = rows.map(mapWealthGoalRow)
    if (goals.length === 0) return []

    const baseCurrency = this.portfolio.getBaseCurrency()
    const positions = this.portfolio.listPositions({ scope: 'net_worth', asOfDate })
    const cashBalances = this.portfolio.listCashBalances({ asOfDate })
    const fxMap = this.portfolio.getValuationFxMapForDate(asOfDate)

    return computeGoalProgressAndProjections({
      goals,
      asOfDate,
      baseCurrency,
      positions,
      cashBalances,
      fxMap
    })
  }

  public upsertGoal(input: UpsertWealthGoalInput): WealthGoalRecord {
    const name = input.name.trim()
    if (!name) {
      throw new DbEngineError('VALIDATION_ERROR', 'Wealth goal name is required')
    }
    if (!Number.isSafeInteger(input.targetAmountMinor) || input.targetAmountMinor <= 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'Wealth goal targetAmountMinor must be > 0')
    }
    const monthlyContributionMinor = Math.max(0, Math.trunc(input.monthlyContributionMinor ?? 0))
    const expectedAnnualReturnBps = Math.max(
      -2000,
      Math.min(5000, Math.trunc(input.expectedAnnualReturnBps ?? 600))
    )
    const linkedAccountIds = Array.from(
      new Set((input.linkedAccountIds ?? []).map((id) => id.trim()).filter(Boolean))
    )
    const linkedGroupId = input.linkedGroupId?.trim() || null

    return runAtomicWrite(this.engine, this.writeGate, () => {
      if (linkedGroupId) {
        const grp = this.engine.get<{ id: string }>(
          'SELECT id FROM portfolio_groups WHERE id = ?',
          linkedGroupId
        )
        if (!grp) {
          throw new DbEngineError('NOT_FOUND', `Portfolio group not found: ${linkedGroupId}`)
        }
      }

      const nowIso = this.nowProvider().toISOString()
      const existing = input.id
        ? this.engine.get<WealthGoalRow>('SELECT * FROM wealth_goals WHERE id = ?', input.id)
        : undefined
      const id = existing ? existing.id : (input.id?.trim() || this.idGenerator())
      const archived = input.archived ? 1 : 0

      if (existing) {
        this.engine.run(
          `UPDATE wealth_goals
           SET name = ?, category = ?, target_amount_minor = ?, currency = ?, target_date = ?,
               linked_account_ids_json = ?, linked_group_id = ?, monthly_contribution_minor = ?,
               expected_annual_return_bps = ?, notes = ?, archived = ?, updated_at = ?
           WHERE id = ?`,
          name,
          input.category,
          input.targetAmountMinor,
          input.currency,
          input.targetDate,
          JSON.stringify(linkedAccountIds),
          linkedGroupId,
          monthlyContributionMinor,
          expectedAnnualReturnBps,
          input.notes?.trim() || null,
          archived,
          nowIso,
          id
        )
      } else {
        this.engine.run(
          `INSERT INTO wealth_goals (
            id, name, category, target_amount_minor, currency, target_date,
            linked_account_ids_json, linked_group_id, monthly_contribution_minor,
            expected_annual_return_bps, notes, archived, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          name,
          input.category,
          input.targetAmountMinor,
          input.currency,
          input.targetDate,
          JSON.stringify(linkedAccountIds),
          linkedGroupId,
          monthlyContributionMinor,
          expectedAnnualReturnBps,
          input.notes?.trim() || null,
          archived,
          nowIso,
          nowIso
        )
      }

      const saved = this.engine.get<WealthGoalRow>('SELECT * FROM wealth_goals WHERE id = ?', id)!
      return mapWealthGoalRow(saved)
    })
  }

  public deleteGoal(id: string): { deleted: boolean } {
    const cleanId = id.trim()
    if (!cleanId) return { deleted: false }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM wealth_goals WHERE id = ?', cleanId)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  // -------------------------------------------------------------------------
  // 3. Annual Contribution Limits CRUD
  // -------------------------------------------------------------------------

  public listContributionLimits(options?: { taxYear?: number }): ContributionLimitRecord[] {
    const rows =
      typeof options?.taxYear === 'number'
        ? this.engine.all<ContributionLimitRow>(
            'SELECT * FROM contribution_limits WHERE tax_year = ? ORDER BY tax_year DESC, name ASC',
            options.taxYear
          )
        : this.engine.all<ContributionLimitRow>(
            'SELECT * FROM contribution_limits ORDER BY tax_year DESC, name ASC'
          )
    return rows.map(mapContributionLimitRow)
  }

  public upsertContributionLimit(input: UpsertContributionLimitInput): ContributionLimitRecord {
    const name = input.name.trim()
    if (!name) {
      throw new DbEngineError('VALIDATION_ERROR', 'Contribution limit name is required')
    }
    if (!Number.isSafeInteger(input.annualLimitMinor) || input.annualLimitMinor <= 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'annualLimitMinor must be > 0')
    }
    const contributedMinor = Math.max(0, Math.trunc(input.contributedMinor ?? 0))
    const linkedAccountId = input.linkedAccountId?.trim() || null

    return runAtomicWrite(this.engine, this.writeGate, () => {
      if (linkedAccountId) {
        const acc = this.engine.get<{ id: string }>(
          'SELECT id FROM accounts WHERE id = ?',
          linkedAccountId
        )
        if (!acc) {
          throw new DbEngineError('NOT_FOUND', `Account not found: ${linkedAccountId}`)
        }
      }
      const nowIso = this.nowProvider().toISOString()
      const existing = input.id
        ? this.engine.get<ContributionLimitRow>(
            'SELECT * FROM contribution_limits WHERE id = ?',
            input.id
          )
        : undefined
      const id = existing ? existing.id : (input.id?.trim() || this.idGenerator())

      if (existing) {
        this.engine.run(
          `UPDATE contribution_limits
           SET name = ?, tax_year = ?, category = ?, annual_limit_minor = ?,
               contributed_minor = ?, currency = ?, linked_account_id = ?, notes = ?, updated_at = ?
           WHERE id = ?`,
          name,
          input.taxYear,
          input.category,
          input.annualLimitMinor,
          contributedMinor,
          input.currency,
          linkedAccountId,
          input.notes?.trim() || null,
          nowIso,
          id
        )
      } else {
        this.engine.run(
          `INSERT INTO contribution_limits (
            id, name, tax_year, category, annual_limit_minor, contributed_minor,
            currency, linked_account_id, notes, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          name,
          input.taxYear,
          input.category,
          input.annualLimitMinor,
          contributedMinor,
          input.currency,
          linkedAccountId,
          input.notes?.trim() || null,
          nowIso
        )
      }

      const saved = this.engine.get<ContributionLimitRow>(
        'SELECT * FROM contribution_limits WHERE id = ?',
        id
      )!
      return mapContributionLimitRow(saved)
    })
  }

  public deleteContributionLimit(id: string): { deleted: boolean } {
    const cleanId = id.trim()
    if (!cleanId) return { deleted: false }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM contribution_limits WHERE id = ?', cleanId)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  // -------------------------------------------------------------------------
  // 4. Recurring SIP / DCA Plans CRUD & Atomic Execution
  // -------------------------------------------------------------------------

  private querySipPlanById(id: string): SipPlanRecord | null {
    const row = this.engine.get<SipPlanJoinRow>(
      `SELECT sp.*,
              a.symbol AS asset_symbol,
              a.name AS asset_name,
              acc.name AS account_name
       FROM sip_plans sp
       JOIN assets a ON a.id = sp.asset_id
       JOIN accounts acc ON acc.id = sp.account_id
       WHERE sp.id = ?`,
      id
    )
    return row ? mapSipPlanRow(row) : null
  }

  public listSipPlans(options?: { activeOnly?: boolean }): SipPlanRecord[] {
    const whereSql = options?.activeOnly ? 'WHERE sp.active = 1' : ''
    const rows = this.engine.all<SipPlanJoinRow>(
      `SELECT sp.*,
              a.symbol AS asset_symbol,
              a.name AS asset_name,
              acc.name AS account_name
       FROM sip_plans sp
       JOIN assets a ON a.id = sp.asset_id
       JOIN accounts acc ON acc.id = sp.account_id
       ${whereSql}
       ORDER BY sp.active DESC, sp.next_run_date ASC, sp.created_at ASC`
    )
    return rows.map(mapSipPlanRow)
  }

  public upsertSipPlan(input: UpsertSipPlanInput): SipPlanRecord {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'SIP plan amountMinor must be > 0')
    }
    const maxDay = input.frequency === 'monthly' ? 31 : 7
    const dayOfPeriod = Math.max(1, Math.min(maxDay, Math.trunc(input.dayOfPeriod)))

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const asset = this.portfolio.getAssetById(input.assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      }
      const account = this.portfolio.getAccountById(input.accountId)
      if (!account) {
        throw new DbEngineError('NOT_FOUND', `Account not found: ${input.accountId}`)
      }
      if (input.currency !== asset.currency) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `SIP plan currency "${input.currency}" must match asset "${asset.symbol}" currency "${asset.currency}"`
        )
      }

      const nowIso = this.nowProvider().toISOString()
      const todayIso = this.todayIso()
      const nextRunDate =
        input.nextRunDate?.trim() || computeNextSipDate(input.frequency, dayOfPeriod, todayIso)
      const active = input.active === false ? 0 : 1

      const existing = input.id
        ? this.engine.get<{ id: string }>('SELECT id FROM sip_plans WHERE id = ?', input.id)
        : undefined
      const id = existing ? existing.id : (input.id?.trim() || this.idGenerator())

      if (existing) {
        this.engine.run(
          `UPDATE sip_plans
           SET asset_id = ?, account_id = ?, amount_minor = ?, currency = ?,
               frequency = ?, day_of_period = ?, next_run_date = ?, active = ?,
               note = ?, updated_at = ?
           WHERE id = ?`,
          asset.id,
          account.id,
          input.amountMinor,
          input.currency,
          input.frequency,
          dayOfPeriod,
          nextRunDate,
          active,
          input.note?.trim() || null,
          nowIso,
          id
        )
      } else {
        this.engine.run(
          `INSERT INTO sip_plans (
            id, asset_id, account_id, amount_minor, currency, frequency, day_of_period,
            next_run_date, active, note, last_executed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          id,
          asset.id,
          account.id,
          input.amountMinor,
          input.currency,
          input.frequency,
          dayOfPeriod,
          nextRunDate,
          active,
          input.note?.trim() || null,
          nowIso,
          nowIso
        )
      }

      return this.querySipPlanById(id)!
    })
  }

  public deleteSipPlan(id: string): { deleted: boolean } {
    const cleanId = id.trim()
    if (!cleanId) return { deleted: false }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM sip_plans WHERE id = ?', cleanId)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  /**
   * Atomically executes a SIP/DCA plan by recording a BUY (Track A ledger asset) or
   * CONTRIBUTION (Track B calibration asset) event AND advancing `next_run_date` inside
   * a single SQLite transaction. Any validation/ledger failure rolls back both cleanly.
   */
  public executeSipPlanNow(input: ExecuteSipPlanInput): ExecuteSipPlanResult {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const plan = this.querySipPlanById(input.planId)
      if (!plan) {
        throw new DbEngineError('NOT_FOUND', `SIP plan not found: ${input.planId}`)
      }
      const asset = this.portfolio.getAssetById(plan.assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `SIP asset not found: ${plan.assetId}`)
      }

      const execDate = input.executionDate?.trim() || this.todayIso()
      const nowIso = this.nowProvider().toISOString()
      const note =
        input.note?.trim() || plan.note || `SIP ${plan.frequency} ${asset.symbol}`
      const linkCashAccount = input.linkCashAccount ?? true

      let event: LedgerEventWithEntries

      if (asset.trackingMode === 'ledger') {
        let unitPriceScaled =
          typeof input.unitPriceScaled === 'number' && input.unitPriceScaled > 0
            ? Math.trunc(input.unitPriceScaled)
            : null

        if (unitPriceScaled === null) {
          const quoteRow = this.engine.get<{
            manual_override_price_scaled: number | null
            official_price_scaled: number
          }>(
            'SELECT manual_override_price_scaled, official_price_scaled FROM quotes_cache WHERE asset_id = ?',
            asset.id
          )
          const cached = quoteRow?.manual_override_price_scaled ?? quoteRow?.official_price_scaled
          if (typeof cached === 'number' && cached > 0) {
            unitPriceScaled = cached
          }
        }

        if (unitPriceScaled === null && asset.instrumentId) {
          const obsRow = this.engine.get<{ price_scaled: number }>(
            `SELECT price_scaled FROM price_observations
             WHERE instrument_id = ? AND trade_date <= ?
             ORDER BY trade_date DESC, observed_at DESC
             LIMIT 1`,
            asset.instrumentId,
            execDate
          )
          if (obsRow && obsRow.price_scaled > 0) {
            unitPriceScaled = obsRow.price_scaled
          }
        }

        if (unitPriceScaled === null || unitPriceScaled <= 0) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Missing quote price for SIP asset "${asset.symbol}"; supply unitPriceScaled or refresh quotes before executing`
          )
        }

        const minorFactor = BigInt(currencyMinorFactor(asset.currency))
        const quantityScaled = Math.max(
          1,
          toSafeNumber(
            mulDivHalfEven(
              BigInt(plan.amountMinor) * QTY_SCALE_BIGINT,
              PRICE_SCALE_BIGINT,
              BigInt(unitPriceScaled) * minorFactor
            ),
            'sipQuantityScaled'
          )
        )

        event = this.portfolio.recordTrade({
          eventType: 'BUY',
          eventDate: execDate,
          accountId: asset.accountId,
          assetId: asset.id,
          cashAccountId: plan.accountId,
          linkCashAccount,
          quantityScaled,
          unitPriceScaled,
          grossAmountMinor: plan.amountMinor,
          feeMinor: Math.max(0, Math.trunc(input.feeMinor ?? 0)),
          currency: asset.currency,
          note
        })
      } else {
        const prevCal = this.engine.get<{
          observed_balance_minor: number
          principal_cost_minor: number
        }>(
          `SELECT observed_balance_minor, principal_cost_minor
           FROM calibration_entries
           WHERE asset_id = ?
             AND event_id NOT IN (
               SELECT reverses_event_id FROM ledger_events
               WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
             )
           ORDER BY observed_date DESC, seq_in_day DESC, id DESC
           LIMIT 1`,
          asset.id
        )
        const baseBal = prevCal?.observed_balance_minor ?? 0
        const basePrincipal = prevCal?.principal_cost_minor ?? 0

        event = this.portfolio.recordCalibration({
          assetId: asset.id,
          entryKind: 'CONTRIBUTION',
          observedDate: execDate,
          observedBalanceMinor: baseBal + plan.amountMinor,
          principalCostMinor: basePrincipal + plan.amountMinor,
          flowAmountMinor: plan.amountMinor,
          linkedCashAccountId: linkCashAccount ? plan.accountId : null,
          note
        })
      }

      const previousNextRunDate = plan.nextRunDate
      const advanceAnchor = execDate >= previousNextRunDate ? execDate : previousNextRunDate
      const newNextRunDate = computeNextSipDate(plan.frequency, plan.dayOfPeriod, advanceAnchor)

      this.engine.run(
        `UPDATE sip_plans
         SET next_run_date = ?, last_executed_at = ?, updated_at = ?
         WHERE id = ?`,
        newNextRunDate,
        nowIso,
        nowIso,
        plan.id
      )

      const updatedPlan = this.querySipPlanById(plan.id)!
      return {
        plan: updatedPlan,
        event,
        previousNextRunDate,
        newNextRunDate
      }
    })
  }

  // -------------------------------------------------------------------------
  // 5. Dividend Tax Rules & 12-Month After-Tax Income Forecast
  // -------------------------------------------------------------------------

  public listDividendTaxRules(): DividendTaxRuleRecord[] {
    const rows = this.engine.all<DividendTaxRuleRow>(
      `SELECT * FROM dividend_tax_rules
       ORDER BY scope_kind ASC, scope_key ASC`
    )
    return rows.map(mapDividendTaxRuleRow)
  }

  public upsertDividendTaxRule(input: UpsertDividendTaxRuleInput): DividendTaxRuleRecord {
    const scopeKey = input.scopeKey.trim().toUpperCase()
    if (!scopeKey) {
      throw new DbEngineError('VALIDATION_ERROR', 'Dividend tax rule scopeKey is required')
    }
    const withholdingBps = Math.max(0, Math.min(10_000, Math.trunc(input.withholdingBps)))

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const existingByScope = this.engine.get<DividendTaxRuleRow>(
        'SELECT * FROM dividend_tax_rules WHERE scope_kind = ? AND scope_key = ?',
        input.scopeKind,
        scopeKey
      )
      const existingById =
        !existingByScope && input.id
          ? this.engine.get<DividendTaxRuleRow>(
              'SELECT * FROM dividend_tax_rules WHERE id = ?',
              input.id
            )
          : undefined
      const target = existingByScope ?? existingById
      const id = target ? target.id : (input.id?.trim() || this.idGenerator())

      if (target) {
        this.engine.run(
          `UPDATE dividend_tax_rules
           SET scope_kind = ?, scope_key = ?, withholding_bps = ?, updated_at = ?
           WHERE id = ?`,
          input.scopeKind,
          scopeKey,
          withholdingBps,
          nowIso,
          id
        )
      } else {
        this.engine.run(
          `INSERT INTO dividend_tax_rules (id, scope_kind, scope_key, withholding_bps, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          id,
          input.scopeKind,
          scopeKey,
          withholdingBps,
          nowIso
        )
      }

      const saved = this.engine.get<DividendTaxRuleRow>(
        'SELECT * FROM dividend_tax_rules WHERE id = ?',
        id
      )!
      return mapDividendTaxRuleRow(saved)
    })
  }

  public deleteDividendTaxRule(id: string): { deleted: boolean } {
    const cleanId = id.trim()
    if (!cleanId) return { deleted: false }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM dividend_tax_rules WHERE id = ?', cleanId)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  public getAfterTaxIncomeForecast(options?: {
    asOfDate?: string
  }): AfterTaxIncomeForecastResult {
    const asOfDate = options?.asOfDate ?? this.todayIso()
    const baseCurrency = this.portfolio.getBaseCurrency()
    const assets = this.engine.all<AssetRow>('SELECT * FROM assets').map(mapAssetRow)
    const positions = this.portfolio.listPositions({ scope: 'net_worth', asOfDate })
    const events = this.engine.all<LedgerEventRow>('SELECT * FROM ledger_events').map(mapEventRow)
    const positionEntries = this.engine
      .all<PositionEntryRow>('SELECT * FROM position_entries')
      .map(mapPositionEntryRow)
    const cashEntries = this.engine
      .all<CashEntryRow>('SELECT * FROM cash_entries')
      .map(mapCashEntryRow)
    const announcements = this.engine
      .all<IncomeAnnouncementRow>('SELECT * FROM income_announcements')
      .map(mapIncomeAnnouncementRow)
    const fxMap = this.portfolio.getValuationFxMapForDate(asOfDate)
    const taxRules = this.listDividendTaxRules()

    return computeAfterTaxIncomeForecast({
      asOfDate,
      baseCurrency,
      assets,
      positions,
      events,
      positionEntries,
      cashEntries,
      announcements,
      fxMap,
      taxRules
    })
  }

  // -------------------------------------------------------------------------
  // 6. Portfolio X-Ray, Core Holdings Correlation Matrix & Fees Drag Summary
  // -------------------------------------------------------------------------

  public getFeesDragSummary(options?: {
    scope?: ViewScope
    groupScopeKey?: string
    fromDate?: string
    toDate?: string
    asOfDate?: string
  }): FeesDragSummaryResult {
    const asOfDate = options?.asOfDate ?? this.todayIso()
    const scope = options?.scope ?? 'investment'
    const groupScopeKey = options?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const baseCurrency = this.portfolio.getBaseCurrency()
    const accounts = this.engine.all<AccountRow>('SELECT * FROM accounts').map(mapAccountRow)
    const assets = this.engine.all<AssetRow>('SELECT * FROM assets').map(mapAssetRow)
    const positions = this.portfolio.listPositions({ scope, groupScopeKey, asOfDate })
    const overview = this.portfolio.getOverview({ scope, groupScopeKey, asOfDate })
    const events = this.engine.all<LedgerEventRow>('SELECT * FROM ledger_events').map(mapEventRow)
    const positionEntries = this.engine
      .all<PositionEntryRow>('SELECT * FROM position_entries')
      .map(mapPositionEntryRow)
    const cashEntries = this.engine
      .all<CashEntryRow>('SELECT * FROM cash_entries')
      .map(mapCashEntryRow)

    return computeFeesDragSummary({
      asOfDate,
      baseCurrency,
      accounts,
      assets,
      positions,
      events,
      positionEntries,
      cashEntries,
      totalPortfolioValueBaseMinor: overview.totalAssetsBaseMinor,
      fromDate: options?.fromDate ?? null,
      toDate: options?.toDate ?? null
    })
  }

  public getCorrelationMatrix(options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }): WealthCorrelationMatrixResult {
    const asOfDate = options?.asOfDate ?? this.todayIso()
    const scope = options?.scope ?? 'investment'
    const groupScopeKey = options?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const positions = this.portfolio.listPositions({ scope, groupScopeKey, asOfDate })

    const instrumentIds = Array.from(
      new Set(
        positions
          .map((p) => p.asset.instrumentId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      )
    )

    const obsByInst = new Map<string, PriceObservationRecord[]>()
    if (instrumentIds.length > 0) {
      const ph = instrumentIds.map(() => '?').join(', ')
      const rows = this.engine.all<PriceObservationRow>(
        `SELECT * FROM price_observations
         WHERE instrument_id IN (${ph}) AND trade_date <= ?
         ORDER BY trade_date ASC, observed_at ASC`,
        ...instrumentIds,
        asOfDate
      )
      for (const r of rows) {
        const mapped = mapPriceObservationRow(r)
        const list = obsByInst.get(mapped.instrumentId)
        if (list) list.push(mapped)
        else obsByInst.set(mapped.instrumentId, [mapped])
      }
    }

    return computeCorrelationMatrix({
      asOfDate,
      positions,
      observationsByInstrumentId: obsByInst
    })
  }

  public getPortfolioXray(options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }): PortfolioXrayResult {
    const asOfDate = options?.asOfDate ?? this.todayIso()
    const scope = options?.scope ?? 'investment'
    const groupScopeKey = options?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY

    const summary = this.portfolio.getOverview({ scope, groupScopeKey, asOfDate })
    const positions = this.portfolio.listPositions({ scope, groupScopeKey, asOfDate })
    const assets = this.engine.all<AssetRow>('SELECT * FROM assets').map(mapAssetRow)
    const events = this.engine.all<LedgerEventRow>('SELECT * FROM ledger_events').map(mapEventRow)
    const positionEntries = this.engine
      .all<PositionEntryRow>('SELECT * FROM position_entries')
      .map(mapPositionEntryRow)
    const feesDrag = this.getFeesDragSummary({ scope, groupScopeKey, asOfDate })
    const cashMetrics = this.obligations.getCashMetrics(asOfDate, 30)

    const statements = this.obligations.listStatementsWithRemaining({ asOfDate })
    const instances = this.obligations.listObligationInstancesWithRemaining()
    const overdueCount =
      statements.filter((s) => s.isOverdue && s.remainingMinor > 0).length +
      instances.filter((i) => i.status === 'overdue' && i.remainingMinor > 0).length

    return computePortfolioXray({
      asOfDate,
      scope,
      groupScopeKey,
      summary,
      positions,
      assets,
      events,
      positionEntries,
      feesDrag,
      upcomingObligations30dBaseMinor: cashMetrics.totalMandatoryReservedBaseMinor,
      overdueObligationsCount: overdueCount
    })
  }

  // -------------------------------------------------------------------------
  // 7. Persistent AI Copilot Threads & Messages
  // -------------------------------------------------------------------------

  public listCopilotThreads(options?: { limit?: number }): CopilotThreadRecord[] {
    const limit = Math.max(1, Math.min(200, Math.trunc(options?.limit ?? 50)))
    const rows = this.engine.all<CopilotThreadRow>(
      `SELECT t.id, t.title, t.context_scope, t.created_at, t.updated_at,
              COUNT(m.id) AS message_count
       FROM ai_copilot_threads t
       LEFT JOIN ai_copilot_messages m ON m.thread_id = t.id
       GROUP BY t.id
       ORDER BY t.updated_at DESC, t.created_at DESC
       LIMIT ?`,
      limit
    )
    return rows.map(mapCopilotThreadRow)
  }

  public createCopilotThread(input: CreateCopilotThreadInput = {}): CopilotThreadRecord {
    const title = (input.title?.trim() || 'New Copilot Thread').slice(0, 120)
    const contextScope = (input.contextScope?.trim() || 'overview').slice(0, 80)

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const id = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()
      this.engine.run(
        `INSERT INTO ai_copilot_threads (id, title, context_scope, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        id,
        title,
        contextScope,
        nowIso,
        nowIso
      )
      return {
        id,
        title,
        contextScope,
        messageCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    })
  }

  public getCopilotMessages(threadId: string): CopilotMessageRecord[] {
    const cleanId = threadId.trim()
    if (!cleanId) return []
    const rows = this.engine.all<CopilotMessageRow>(
      `SELECT * FROM ai_copilot_messages
       WHERE thread_id = ?
       ORDER BY created_at ASC, rowid ASC`,
      cleanId
    )
    return rows.map(mapCopilotMessageRow)
  }

  public appendCopilotMessage(input: AppendCopilotMessageInput): CopilotMessageRecord {
    const threadId = input.threadId.trim()
    const content = input.content.trim()
    if (!threadId) {
      throw new DbEngineError('VALIDATION_ERROR', 'threadId is required')
    }
    if (!content) {
      throw new DbEngineError('VALIDATION_ERROR', 'Message content is required')
    }

    const citedSymbols = Array.from(
      new Set(
        (input.citedSymbols ?? [])
          .map((s) => s.trim().toUpperCase())
          .filter((s) => s.length > 0)
      )
    ).slice(0, 30)

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const thread = this.engine.get<{ id: string }>(
        'SELECT id FROM ai_copilot_threads WHERE id = ?',
        threadId
      )
      if (!thread) {
        throw new DbEngineError('NOT_FOUND', `Copilot thread not found: ${threadId}`)
      }

      const id = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()
      this.engine.run(
        `INSERT INTO ai_copilot_messages (
          id, thread_id, role, content, provider, model_label,
          proposed_actions_json, cited_symbols_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        threadId,
        input.role,
        content,
        input.provider ?? null,
        input.modelLabel ?? null,
        input.proposedActionsJson ?? null,
        JSON.stringify(citedSymbols),
        nowIso
      )
      this.engine.run(
        'UPDATE ai_copilot_threads SET updated_at = ? WHERE id = ?',
        nowIso,
        threadId
      )

      const saved = this.engine.get<CopilotMessageRow>(
        'SELECT * FROM ai_copilot_messages WHERE id = ?',
        id
      )!
      return mapCopilotMessageRow(saved)
    })
  }

  public deleteCopilotThread(threadId: string): { deleted: boolean } {
    const cleanId = threadId.trim()
    if (!cleanId) return { deleted: false }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM ai_copilot_threads WHERE id = ?', cleanId)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  // -------------------------------------------------------------------------
  // 8. Cross-Account Transfer Matching & Atomic Linking (v1.9.5)
  // -------------------------------------------------------------------------

  public scanUnmatchedTransfers(
    input: ScanUnmatchedTransfersInput = {}
  ): ScanUnmatchedTransfersResult {
    const accounts = this.engine.all<AccountRow>('SELECT * FROM accounts').map(mapAccountRow)
    const accountNameById = new Map(accounts.map((a) => [a.id, a.name]))

    const reversedRows = this.engine.all<{ reverses_event_id: string }>(
      `SELECT reverses_event_id FROM ledger_events
       WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL`
    )
    const reversedSet = new Set(reversedRows.map((r) => r.reverses_event_id))

    const rows = this.engine.all<{
      event_id: string
      event_type: string
      event_date: string
      transfer_pair_id: string | null
      note: string | null
      account_id: string
      currency: CurrencyCode
      amount_delta_minor: number
    }>(
      `SELECT le.id AS event_id,
              le.event_type,
              le.event_date,
              le.transfer_pair_id,
              le.note,
              ce.account_id,
              ce.currency,
              ce.amount_delta_minor
       FROM ledger_events le
       JOIN cash_entries ce ON ce.event_id = le.id
       WHERE le.event_type IN ('DEPOSIT', 'WITHDRAW')
         AND le.transfer_pair_id IS NULL
       ORDER BY le.event_date ASC, le.seq_in_day ASC, le.id ASC`
    )

    const candidates: TransferMatchEventInput[] = []
    const seenEventIds = new Set<string>()
    for (const r of rows) {
      if (reversedSet.has(r.event_id) || seenEventIds.has(r.event_id)) continue
      seenEventIds.add(r.event_id)
      const absAmount = Math.abs(Number(r.amount_delta_minor))
      if (!Number.isSafeInteger(absAmount) || absAmount <= 0) continue
      candidates.push({
        eventId: r.event_id,
        eventType: r.event_type,
        eventDate: r.event_date,
        accountId: r.account_id,
        accountName: accountNameById.get(r.account_id) ?? null,
        currency: r.currency,
        amountMinor: absAmount,
        transferPairId: r.transfer_pair_id,
        isReversed: false,
        note: r.note
      })
    }

    const pairs = detectUnmatchedTransferPairs(candidates, {
      maxDayGap: input.maxDayGap ?? 3
    })

    return {
      scannedAt: this.nowProvider().toISOString(),
      pairs,
      totalCandidateEvents: candidates.length
    }
  }

  /**
   * Atomically converts selected external WITHDRAW + DEPOSIT pairs across two different
   * accounts into reversed external legs + one internal `TRANSFER_INTERNAL` event inside ONE
   * `BEGIN IMMEDIATE` transaction (with pre-write verified backup), preserving exact account
   * cash balances while keeping net external cashflows & XIRR exact.
   */
  public linkTransferPairs(
    input: LinkTransferPairsInput,
    options?: { preWriteBackupDir?: string; expectedProfile?: ProfileId }
  ): LinkTransferPairsResult {
    const pairs = input.pairs ?? []
    if (pairs.length === 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'At least one transfer pair must be provided')
    }

    const usedIds = new Set<string>()
    for (const p of pairs) {
      const outId = p.outflowEventId.trim()
      const inId = p.inflowEventId.trim()
      if (!outId || !inId || outId === inId) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Each transfer pair requires distinct outflowEventId and inflowEventId'
        )
      }
      if (usedIds.has(outId) || usedIds.has(inId)) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Duplicate eventId across transfer pairs is not allowed'
        )
      }
      usedIds.add(outId)
      usedIds.add(inId)
    }

    const validatePairInDb = (outId: string, inId: string) => {
      const outEv = this.portfolio.getEventWithEntries(outId)
      const inEv = this.portfolio.getEventWithEntries(inId)
      if (!outEv) {
        throw new DbEngineError('NOT_FOUND', `Outflow ledger event not found: ${outId}`)
      }
      if (!inEv) {
        throw new DbEngineError('NOT_FOUND', `Inflow ledger event not found: ${inId}`)
      }
      if (outEv.event.eventType !== 'WITHDRAW') {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Outflow event ${outId} must be WITHDRAW, got ${outEv.event.eventType}`
        )
      }
      if (inEv.event.eventType !== 'DEPOSIT') {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Inflow event ${inId} must be DEPOSIT, got ${inEv.event.eventType}`
        )
      }
      if (outEv.event.transferPairId || inEv.event.transferPairId) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Transfer pair already linked (${outId} / ${inId})`
        )
      }
      const alreadyRev = this.engine.get<{ id: string }>(
        `SELECT id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id IN (?, ?)
         LIMIT 1`,
        outId,
        inId
      )
      if (alreadyRev) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Cannot link already-reversed ledger event (${outId} / ${inId})`
        )
      }
      const outCe = outEv.cashEntries[0]
      const inCe = inEv.cashEntries[0]
      if (!outCe || !inCe) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Both transfer legs must contain cash entries (${outId} / ${inId})`
        )
      }
      if (outCe.accountId === inCe.accountId) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Cross-account transfer linking requires two different accounts'
        )
      }
      if (outCe.currency !== inCe.currency) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Transfer currency mismatch: ${outCe.currency} vs ${inCe.currency}`
        )
      }
      const outAmt = Math.abs(outCe.amountDeltaMinor)
      const inAmt = Math.abs(inCe.amountDeltaMinor)
      if (outAmt <= 0 || outAmt !== inAmt) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Transfer amount mismatch: ${outAmt} vs ${inAmt}`
        )
      }
      const outMs = Date.parse(`${outEv.event.eventDate}T00:00:00Z`)
      const inMs = Date.parse(`${inEv.event.eventDate}T00:00:00Z`)
      const dayGap = Math.abs(Math.round((inMs - outMs) / 86_400_000))
      if (!Number.isFinite(dayGap) || dayGap > 14) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Transfer pair date gap (${dayGap} days) exceeds 14-day safety limit`
        )
      }
      return { outEv, inEv, outCe, inCe, amountMinor: outAmt }
    }

    // Pre-validate every pair before taking pre-write backup
    for (const p of pairs) {
      validatePairInDb(p.outflowEventId.trim(), p.inflowEventId.trim())
    }

    let preWriteBackupPath: string | null = null
    if (options?.preWriteBackupDir && this.engine.dbPath !== ':memory:') {
      const backup = createVerifiedBackupSync(this.engine, options.preWriteBackupDir, 'auto', {
        now: this.nowProvider(),
        expectedProfile: options.expectedProfile,
        prefixOverride: 'pre-link-transfer'
      })
      preWriteBackupPath = backup.fullPath
    }

    const receipts = runAtomicWrite(this.engine, this.writeGate, () => {
      const outReceipts: LinkedTransferPairReceipt[] = []

      for (const p of pairs) {
        const outId = p.outflowEventId.trim()
        const inId = p.inflowEventId.trim()
        const { outEv, inEv, outCe, inCe, amountMinor } = validatePairInDb(outId, inId)
        const transferPairId = `xfer-link-${this.idGenerator()}`
        const transferDate =
          outEv.event.eventDate <= inEv.event.eventDate
            ? outEv.event.eventDate
            : inEv.event.eventDate
        const linkNote =
          p.note?.trim() ||
          `Linked cross-account transfer (${outId.slice(0, 8)} -> ${inId.slice(0, 8)})`

        const revOut = this.portfolio.reverseEvent(
          outId,
          `Converted to internal transfer (${transferPairId})`
        )
        const revIn = this.portfolio.reverseEvent(
          inId,
          `Converted to internal transfer (${transferPairId})`
        )

        const internalTransfer = this.portfolio.recordTrade(
          {
            eventType: 'TRANSFER_INTERNAL',
            eventDate: transferDate,
            accountId: outCe.accountId,
            targetAccountId: inCe.accountId,
            linkCashAccount: true,
            grossAmountMinor: amountMinor,
            currency: outCe.currency,
            txFxRateMicros: outCe.txFxRateMicros,
            note: linkNote
          },
          {
            source: 'system'
          }
        )

        this.engine.run(
          'UPDATE ledger_events SET transfer_pair_id = ? WHERE id IN (?, ?, ?, ?, ?)',
          transferPairId,
          outId,
          inId,
          revOut.event.id,
          revIn.event.id,
          internalTransfer.event.id
        )

        outReceipts.push({
          transferPairId,
          outflowEventId: outId,
          inflowEventId: inId,
          reversedOutflowEventId: revOut.event.id,
          reversedInflowEventId: revIn.event.id,
          transferEventId: internalTransfer.event.id,
          amountMinor,
          currency: outCe.currency,
          eventDate: transferDate
        })
      }

      this.portfolio.invalidateReadCache()
      return outReceipts
    })

    return {
      linkedCount: receipts.length,
      preWriteBackupPath,
      receipts
    }
  }
}
