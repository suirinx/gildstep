import type { AppLocale } from '../../../shared/i18n'
import { getAppLocale } from '../../../shared/i18n/locale'
import crypto from 'node:crypto'
import type { AccountTrackingMode } from '../../../shared/types/domain'
import {
  buildImmutableOperation,
  computeStockSplitRatioMicros,
  type ImmutableLedgerOperation
} from '../../../shared/engine/ledger'
import {
  detectOpeningSnapshotOverlap,
  type CandidateBackfillTrade,
  type OpeningSnapshotOverlapPreview
} from '../../../shared/engine/ordering'
import {
  fromFxMicros,
  fromMinorUnits,
  fromScaledPrice,
  fromScaledQty
} from '../../../shared/engine/money'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import type { SyncOutboxWriter } from '../../services/sync/SyncContracts'
import {
  queryBenchmarkPointsMapForRegime,
  queryBenchmarkPulse
} from './benchmarkPulseHelpers'
import {
  computeWatchlistNextActionsPure,
  mapWatchlistItemRow,
  type WatchlistItemRow
} from './watchlistRepoHelpers'
import {
  compareIsoTimestamps,
  mapAccountRow,
  mapAssetRow,
  mapCalibrationRow,
  mapCashCheckpointRow,
  mapCashEntryRow,
  mapEventRow,
  mapFundDisclosureRow,
  mapFxRow,
  mapGroupRow,
  mapIncomeAnnouncementRow,
  mapInstrumentRow,
  mapPositionEntryRow,
  mapPriceObservationRow,
  mapQuoteRow,
  type AccountRow,
  type AssetRow,
  type CalibrationEntryRow,
  type CashCheckpointRow,
  type CashEntryRow,
  type ExportedLedgerLegRow,
  type FundDisclosureRow,
  type FxRow,
  type GroupRow,
  type IncomeAnnouncementRow,
  type InstrumentRow,
  type LedgerDataSnapshot,
  type LedgerEventRow,
  type PositionEntryRow,
  type PriceObservationRow,
  type QuoteRow
} from './portfolioRowMappers'
import {
  appendAssetManualPriceHistory,
  getOverviewHelper,
  getTwrSeriesHelper,
  loadHistoricalFxForDate,
  recordDailySnapshotHelper,
  resolveTxFxForDate as resolveTxFxForDateHelper,
  resolveValuationFxForDate,
  type AssetManualPriceHistoryEntry
} from './portfolioValuationHelpers'
import {
  createBlendBenchmarkHelper,
  deleteBenchmarkHelper,
  getAssetReviewDrawerHelper,
  getBenchmarkComparisonHelper,
  getBuyAndHoldComparisonHelper,
  getHeatmapAndRiskHelper,
  getHoldingContributionsHelper,
  getSankeyAndXrayHelper,
  importBenchmarkPointsHelper,
  listBenchmarksHelper,
  loadBenchmarkPointsHelper,
  saveBenchmarkPointsBatchHelper,
  type PortfolioAnalyticsDeps
} from './portfolioAnalyticsHelpers'
import {
  commitCsvImportHelper,
  createImportRuleHelper,
  deleteImportRuleHelper,
  getExistingCsvDedupeSetsHelper,
  listImportRulesHelper,
  updateImportRuleHelper,
  type PortfolioImportDeps
} from './portfolioImportHelpers'
import {
  commitQuickCheckinBatchHelper,
  getQuickCheckinDraftHelper,
  type PortfolioCheckinDeps
} from './portfolioCheckinHelpers'
import {
  createTaxonomyDimensionHelper,
  createTaxonomyNodeHelper,
  getRebalanceTargetHelper,
  getTaxonomyBreakdownHelper,
  listRebalanceTargetsHelper,
  listTaxonomyHelper,
  saveRebalanceTargetHelper,
  setAssetTaxonomyAssignmentsHelper,
  simulateRebalanceHelper,
  simulateTaxonomyRebalanceHelper,
  type PortfolioRebalanceTaxonomyDeps
} from './portfolioRebalanceTaxonomyHelpers'
import {
  addCustomIntelFeedHelper,
  buildEmergencyKitDataHelper,
  deleteIntelFeedHelper,
  deleteKolPortfolioHelper,
  getShareCardPayloadHelper,
  importCustomKolPortfolioHelper,
  listIntelFeedsHelper,
  listIntelItemsHelper,
  listKolPortfoliosHelper,
  saveIntelItemsBatchHelper,
  simulateKolPortfolioHelper,
  toggleIntelFeedHelper,
  updateIntelFeedFetchStateHelper,
  upsertSec13fPortfolioHelper,
  type PortfolioIntelShareDeps
} from './portfolioIntelShareHelpers'
import {
  applyStockSplitHelper,
  confirmPendingFundHelper,
  editTradeEventHelper,
  exportAllLedgerRowsHelper,
  getEventWithEntriesHelper,
  listCashBalancesHelper,
  listEventsHelper,
  listPendingFundSubscriptionsHelper,
  listPositionsHelper,
  recordCalibrationHelper,
  recordCashCheckpointHelper,
  recordTradeHelper,
  reverseEventHelper,
  type PortfolioTxLedgerDeps
} from './portfolioTxLedgerHelpers'
import { getAnnualAttributionHelper } from './portfolioAttributionHelpers'
import type {
  AccountRecord,
  AnnualAttributionReport,
  AppSettings,
  ApplyStockSplitInput,
  ApplyStockSplitResponse,
  AssetClass,
  AssetRecord,
  AssetReviewDrawerData,
  AssetTaxonomyAssignmentRecord,
  BenchmarkComparisonResult,
  BenchmarkDefinitionRecord,
  BenchmarkPointRecord,
  BenchmarkPulseItem,
  BuyAndHoldComparisonResult,
  CashAccountBalance,
  ComputedPosition,
  CreateBlendBenchmarkInput,
  CreateImportRuleInput,
  CreateIncomeAnnouncementInput,
  CreateTaxonomyDimensionInput,
  CreateTaxonomyNodeInput,
  CreateWatchlistItemInput,
  CurrencyCode,
  CustomCsvMappingProfile,
  EmergencyKitExportInput,
  EmergencyKitStructure,
  ExternalCashflowItem,
  FourBucketLiquidityResult,
  FundDisclosureHolding,
  FundDisclosureRecord,
  FundWeightDenominator,
  FxRateRecord,
  GetHoldingsAsOfDateInput,
  HeatmapAndRiskResult,
  HoldingContributionResult,
  ImportBenchmarkPointsInput,
  ImportFundDisclosureInput,
  ImportRuleRecord,
  IncomeAnnouncementRecord,
  IncomeCalendarResult,
  InstrumentRecord,
  IntelFeedSourceRecord,
  IntelItemRecord,
  KolPortfolioRecord,
  KolSimulationInput,
  KolSimulationResult,
  SaveCustomCsvMappingInput,
  TimeMachineHoldingItem,
  TimeMachineHoldingsResult,
  LedgerEventRecord,
  LedgerEventWithEntries,
  LookthroughResult,
  Market,
  PendingFundSubscriptionItem,
  PortfolioGroupRecord,
  PortfolioRiskExposureResult,
  PortfolioSnapshotRecord,
  PortfolioSummary,
  PriceObservationRecord,
  PriceObservationType,
  PriceUnit,
  ProfileId,
  QuickCheckinCommitInput,
  QuickCheckinCommitResult,
  QuickCheckinDraft,
  QuoteCacheRecord,
  RebalancePlanResult,
  RebalanceTargetLevel,
  RebalanceTargetRecord,
  RecordTaxAdjustmentInput,
  ResearchArtifactRecord,
  SankeyAndXrayResult,
  SetAssetTaxonomyAssignmentsInput,
  ShareCardRequestInput,
  ShareCardWhitelistPayload,
  TaxonomyBreakdownResult,
  TaxonomyDimensionRecord,
  TaxonomyNodeRecord,
  TaxonomyOverviewResult,
  TaxonomyRebalanceInput,
  TaxonomyRebalanceResult,
  TwrSeriesResult,
  UpdateImportRuleInput,
  UpdateWatchlistItemInput,
  ViewScope,
  WatchlistItemRecord,
  WatchlistNextActionItem,
  WaterfallAndHealthBundle
} from '../../../shared/types/domain'
import {
  ALL_GROUP_SCOPE_KEY,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_APP_SETTINGS,
  isNonInvestmentAssetClass
} from '../../../shared/types/domain'
import type {
  AddCustomIntelFeedInput,
  ComputeLookthroughRequestInput,
  ConfirmPendingFundInput,
  CsvCommitImportInput,
  GetAssetReviewInput,
  GetAnnualAttributionInput,
  GetBenchmarkComparisonInput,
  GetBuyAndHoldInput,
  GetFourBucketsInput,
  GetHeatmapAndRiskInput,
  GetHoldingContributionsInput,
  GetIncomeCalendarInput,
  GetOverviewInput,
  GetRiskExposureInput,
  GetSankeyAndXrayInput,
  GetTaxonomyBreakdownInput,
  GetWaterfallAndHealthInput,
  ImportBenchmarkPointsResult,
  ImportCustomKolInput,
  ListBenchmarksInput,
  ListEventsFilter,
  ListFundDisclosuresInput,
  ListIntelItemsInput,
  ListResearchReportsInput,
  RecordCalibrationInput,
  RecordCashCheckpointInput,
  RecordTradeInput,
  SaveRebalanceTargetInput,
  SimulateRebalanceInput,
  ToggleIntelFeedInput,
  UpdateSettingsInput,
  UpsertAccountInput,
  UpsertAssetInput,
  UpsertGroupInput
} from '../../../shared/types/ipc'
import {
  BPS_SCALE,
  FX_SCALE,
  FX_SCALE_BIGINT,
  MoneyMathError,
  QTY_SCALE,
  convertMinorCurrency,
  mulDivHalfEven,
  toSafeNumber
} from '../../../shared/engine/money'
import {
  LedgerEngineError,
  buildTaxAdjustmentPlan,
  effectiveAssetGroupId,
  effectiveAssetIncludeInInvestment,
  extractExternalCashflows,
  isInScope,
  type LedgerWritePlan,
  type ScopeFilter
} from '../../../shared/engine/ledger'
import { computeAssetPositions, resolveFxRateMicros } from '../../../shared/engine/accounting'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import { buildInstrumentCanonicalKey, normalizeInstrumentSymbol } from '../../../shared/engine/checkin'
import { localizeBenchmark } from '../../../shared/engine/analytics'
import { computeIncomeCalendar } from '../../../shared/engine/income'
import {
  computeSingleLayerLookthrough,
  normalizeUnderlyingKey,
  parseFundDisclosureCsv
} from '../../../shared/engine/lookthrough'
import { META_KEYS } from '../schema'
import { DbEngineError, type SqliteEngine } from '../engine'
import { PortfolioReadCache, type ReadCacheStats } from './portfolioReadCache'
import { ReconciliationRepository } from './reconciliationRepo'
import { AgentResearchRepository } from './agentResearchRepo'
import { ObligationsRepository } from './obligationsRepo'
import { PortfolioInsights } from './portfolioInsights'
import {
  runAtomicWrite,
  type RepositoryOptions,
  type RepositoryWriteGate
} from './settingsAlertsRepo'

export type { ExportedLedgerLegRow, LedgerDataSnapshot } from './portfolioRowMappers'

/**
 * Primary SQLite repository for portfolio settings, groups, accounts, assets,
 * unified economic events, valuation overview, Forward-Only TWR snapshots,
 * dual-mode rebalance simulation, quotes/FX caching, and atomic CSV imports.
 */
export class PortfolioRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string
  private readonly getLedgerGenerationCallback?: () => number
  private syncOutboxWriter: SyncOutboxWriter | null = null
  private lastCleanSnapshotCache: {
    snapshotDate: string
    baseCurrency: CurrencyCode
    totalChanges: number
    snapshots: PortfolioSnapshotRecord[]
  } | null = null

  constructor(engine: SqliteEngine, options: RepositoryOptions = {}) {
    this.engine = engine
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID())
    this.getLedgerGenerationCallback = options.getLedgerGeneration
    this.ledgerReadCache = new PortfolioReadCache<LedgerDataSnapshot>(engine, (d) =>
      structuredClone(d)
    )
  }

  /** Revision-keyed ledger snapshot cache shared by back-to-back dashboard reads (v0.7). */
  private readonly ledgerReadCache: PortfolioReadCache<LedgerDataSnapshot>

  /** Explicitly drops the cached ledger read snapshot (also implicit on any write). */
  public invalidateReadCache(): void {
    this.ledgerReadCache.invalidate()
  }

  /** Read-cache telemetry (hits / misses / bypasses) for diagnostics & tests. */
  public getReadCacheStats(): ReadCacheStats {
    return this.ledgerReadCache.getStats()
  }

  /**
   * Attaches the Desktop SyncEngine's signed outbox writer so EVERY normal Desktop UI mutation
   * (accounts, assets, trades, transfers, splits, pending confirms, reversals, CSV imports)
   * atomically writes a signed `ledger_operations` row + `GSOP1` `sync_outbox` packet inside
   * the SAME SQLite transaction (A20 / P0-17).
   */
  public setSyncOutboxWriter(writer: SyncOutboxWriter | null): void {
    this.syncOutboxWriter = writer
  }

  private emitSyncedWritePlanInternal(ctx: {
    plan: LedgerWritePlan
    sourceAccount: AccountRecord
    targetAccount?: AccountRecord | null
    asset?: AssetRecord | null
    targetAsset?: AssetRecord | null
    linkCashAccount?: boolean
  }): void {
    if (!this.syncOutboxWriter) return
    const { plan, sourceAccount, targetAccount = null, asset = null } = ctx

    for (const ev of plan.events) {
      const posForEvent = plan.positionEntries.filter((p) => p.eventId === ev.id)
      const cashForEvent = plan.cashEntries.filter((c) => c.eventId === ev.id)

      // Atomic two-leg cash TRANSFER_INTERNAL -> emit 2 signed batchId legs matching Android wire schema
      if (ev.eventType === 'TRANSFER_INTERNAL' && posForEvent.length === 0 && cashForEvent.length === 2) {
        const outLeg = cashForEvent.find((c) => c.amountDeltaMinor < 0) ?? cashForEvent[0]
        const inLeg = cashForEvent.find((c) => c.amountDeltaMinor > 0) ?? cashForEvent[1]
        const batchId = ev.transferPairId ?? this.idGenerator()
        const outAbs = Math.abs(outLeg.amountDeltaMinor)
        const inAbs = Math.abs(inLeg.amountDeltaMinor)
        const outGrossStr = `-${fromMinorUnits(outAbs, outLeg.currency)}`
        const inGrossStr = fromMinorUnits(inAbs, inLeg.currency)

        const outOp = this.syncOutboxWriter.emitOperation({
          businessDate: ev.eventDate,
          opType: 'TRANSFER_INTERNAL',
          entityType: 'ledger_event',
          entityId: `${ev.id}:out`,
          batchId,
          batchSize: 2,
          batchIndex: 0,
          intradaySequence: ev.seqInDay,
          payload: {
            leg: 'outgoing',
            transferDirection: 'out',
            direction: 'out',
            accountId: outLeg.accountId,
            counterpartyAccountId: inLeg.accountId,
            currency: outLeg.currency,
            grossAmount: outGrossStr,
            amount: outGrossStr,
            txFxRate: fromFxMicros(outLeg.txFxRateMicros),
            note: ev.note
          }
        })

        this.syncOutboxWriter.emitOperation({
          businessDate: ev.eventDate,
          opType: 'TRANSFER_INTERNAL',
          entityType: 'ledger_event',
          entityId: `${ev.id}:in`,
          batchId,
          batchSize: 2,
          batchIndex: 1,
          intradaySequence: ev.seqInDay,
          payload: {
            leg: 'incoming',
            transferDirection: 'in',
            direction: 'in',
            accountId: inLeg.accountId,
            counterpartyAccountId: outLeg.accountId,
            currency: inLeg.currency,
            grossAmount: inGrossStr,
            amount: inGrossStr,
            txFxRate: fromFxMicros(inLeg.txFxRateMicros),
            note: ev.note
          }
        })

        this.engine.run(
          `UPDATE ledger_events
           SET source_operation_id = ?, operation_hash = ?, batch_id = ?
           WHERE id = ?`,
          outOp.operationId,
          outOp.operationHash,
          batchId,
          ev.id
        )
        continue
      }

      const primaryPos = posForEvent[0] ?? null
      const primaryCash = cashForEvent[0] ?? null
      const resolvedAsset =
        primaryPos && asset && primaryPos.assetId === asset.id
          ? asset
          : primaryPos
            ? this.getAssetById(primaryPos.assetId)
            : asset
      const resolvedAccount =
        primaryPos && primaryPos.accountId !== sourceAccount.id
          ? (this.getAccountById(primaryPos.accountId) ?? sourceAccount)
          : primaryCash && primaryCash.accountId !== sourceAccount.id
            ? (this.getAccountById(primaryCash.accountId) ?? sourceAccount)
            : sourceAccount

      const payload: Record<string, unknown> = {
        accountId: resolvedAccount.id,
        accountName: resolvedAccount.name,
        note: ev.note
      }

      if (primaryPos) {
        const currency = primaryPos.currency
        const qtyStr =
          ev.eventType === 'CALIBRATION'
            ? fromScaledQty(primaryPos.quantityDeltaScaled, true)
            : fromScaledQty(Math.abs(primaryPos.quantityDeltaScaled), true)
        payload.currency = currency
        payload.quantity = qtyStr
        payload.unitPrice = fromScaledPrice(primaryPos.unitPriceScaled, 2)
        payload.grossAmount = fromMinorUnits(Math.abs(primaryPos.grossAmountMinor), currency)
        payload.fee = fromMinorUnits(primaryPos.feeMinor, currency)
        payload.tax = fromMinorUnits(primaryPos.taxMinor, currency)
        payload.txFxRate = fromFxMicros(primaryPos.txFxRateMicros)
        const hasCashSettlement = cashForEvent.length > 0
        payload.linkCashAccount = hasCashSettlement
        payload.settleCashAutomatically = hasCashSettlement
        if (primaryPos.splitRatioMicros != null && primaryPos.splitRatioMicros > 0) {
          payload.splitRatio = fromFxMicros(primaryPos.splitRatioMicros)
          payload.splitRatioMicros = primaryPos.splitRatioMicros
        }
        if (resolvedAsset) {
          const norm = normalizeInstrumentIdentity({
            symbol: resolvedAsset.symbol,
            market: resolvedAsset.market,
            currency: resolvedAsset.currency
          })
          payload.assetId = resolvedAsset.id
          payload.instrumentId = resolvedAsset.instrumentId ?? norm.identityKey
          payload.instrumentIdentityKey = norm.identityKey
          payload.symbol = resolvedAsset.symbol
          payload.market = resolvedAsset.market
          payload.assetName = resolvedAsset.name
          payload.assetClass = resolvedAsset.assetClass
        }
      } else if (primaryCash) {
        const absAmt = Math.abs(primaryCash.amountDeltaMinor)
        const amtStr = fromMinorUnits(absAmt, primaryCash.currency)
        payload.currency = primaryCash.currency
        payload.grossAmount = amtStr
        payload.amount = amtStr
        payload.txFxRate = fromFxMicros(primaryCash.txFxRateMicros)
        payload.linkCashAccount = true
        payload.settleCashAutomatically = true
      }

      if (targetAccount && ev.eventType === 'TRANSFER_INTERNAL') {
        payload.counterpartyAccountId = targetAccount.id
      }
      if (ev.transferPairId && ev.eventType === 'FUND_SUBSCRIBE_CONFIRM') {
        payload.pendingEventId = ev.transferPairId
      }
      if (ev.institutionCode) payload.institutionCode = ev.institutionCode
      if (ev.externalAccountRef) payload.externalAccountRef = ev.externalAccountRef
      if (ev.externalTxId) {
        payload.externalTxId = ev.externalTxId
        payload.brokerOrderId = ev.externalTxId
      }

      const op = this.syncOutboxWriter.emitOperation({
        businessDate: ev.eventDate,
        opType: ev.eventType,
        entityType: 'ledger_event',
        entityId: ev.id,
        intradaySequence: ev.seqInDay,
        payload
      })

      this.engine.run(
        `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
        op.operationId,
        op.operationHash,
        ev.id
      )
    }
  }

  private getCurrentLedgerGeneration(): number {
    if (this.getLedgerGenerationCallback) {
      return this.getLedgerGenerationCallback()
    }
    const raw = this.readMetaJson<number>(META_KEYS.LEDGER_GENERATION)
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1 ? raw : 1
  }

  private bumpDbLedgerGeneration(): number {
    const raw = this.readMetaJson<number>(META_KEYS.LEDGER_GENERATION)
    const current = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1 ? raw : 1
    const next = current + 1
    const nowIso = this.nowProvider().toISOString()
    this.engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      META_KEYS.LEDGER_GENERATION,
      JSON.stringify(next),
      nowIso
    )
    this.ledgerReadCache.invalidate()
    return next
  }

  private getTodayIso(): string {
    return getTodayIsoInTimezone(this.nowProvider(), 'Asia/Shanghai')
  }

  private toMarketCalendarDate(isoTimestamp: string): string {
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoTimestamp)) return isoTimestamp
    const ms = Date.parse(isoTimestamp)
    if (!Number.isFinite(ms)) return isoTimestamp.slice(0, 10)
    return getTodayIsoInTimezone(new Date(ms), 'Asia/Shanghai')
  }

  private readMetaJson<T>(key: string): T | null {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      key
    )
    if (!row) return null
    try {
      return JSON.parse(row.value_json) as T
    } catch {
      return null
    }
  }

  private nextSeqInDay(_eventDate: string): number {
    // P1-01: Local MAX+1 intraday sequencing is disabled; deterministic replay relies on
    // causal dependencies -> optional explicit intradaySequence -> op priority rank -> operationHash ASC.
    return 0
  }

  private markSnapshotsDirtyFrom(fromDate: string): void {
    this.engine.run(
      'UPDATE portfolio_snapshots SET recalc_dirty = 1 WHERE snapshot_date >= ?',
      fromDate
    )
  }

  private persistWritePlan(
    plan: LedgerWritePlan,
    provenance?: {
      matchedRuleId?: string | null
      matchedRuleVersion?: number | null
      importPresetId?: string | null
    }
  ): void {
    const insertEvent = this.engine.prepare(
      `INSERT INTO ledger_events (
        id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
        related_event_id, is_special_distribution, tax_unknown,
        source, institution_code, external_account_ref, external_tx_id,
        content_fingerprint, note, matched_rule_id, matched_rule_version, import_preset_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (let idx = 0; idx < plan.events.length; idx += 1) {
      const ev = plan.events[idx]
      // For multi-event atomic splits (e.g. DRIP -> DIVIDEND + BUY), keep external_tx_id on primary leg only
      // so the partial UNIQUE(institution_code, external_account_ref, external_tx_id) index does not collide.
      const extTxId = idx === 0 ? ev.externalTxId : null
      insertEvent.run(
        ev.id,
        ev.eventType,
        ev.eventDate,
        ev.seqInDay,
        ev.reversesEventId,
        ev.transferPairId,
        ev.relatedEventId ?? null,
        ev.isSpecialDistribution ? 1 : 0,
        ev.taxUnknown ? 1 : 0,
        ev.source,
        ev.institutionCode,
        ev.externalAccountRef,
        extTxId,
        ev.contentFingerprint,
        ev.note,
        provenance?.matchedRuleId ?? null,
        provenance?.matchedRuleVersion ?? null,
        provenance?.importPresetId ?? null,
        ev.createdAt
      )
    }

    const insertPos = this.engine.prepare(
      `INSERT INTO position_entries (
        id, event_id, asset_id, account_id, group_id_snapshot,
        include_in_investment_snapshot, quantity_delta_scaled, unit_price_scaled,
        gross_amount_minor, fee_minor, tax_minor, currency, tx_fx_rate_micros,
        base_amount_minor, cost_basis_override_minor, split_ratio_micros, pending_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const p of plan.positionEntries) {
      insertPos.run(
        p.id,
        p.eventId,
        p.assetId,
        p.accountId,
        p.groupIdSnapshot,
        p.includeInInvestmentSnapshot ? 1 : 0,
        p.quantityDeltaScaled,
        p.unitPriceScaled,
        p.grossAmountMinor,
        p.feeMinor,
        p.taxMinor,
        p.currency,
        p.txFxRateMicros,
        p.baseAmountMinor,
        p.costBasisOverrideMinor,
        p.splitRatioMicros ?? null,
        p.pendingStatus
      )
    }

    const insertCash = this.engine.prepare(
      `INSERT INTO cash_entries (
        id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
        currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
        settlement_status, entry_role
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const c of plan.cashEntries) {
      insertCash.run(
        c.id,
        c.eventId,
        c.accountId,
        c.groupIdSnapshot,
        c.includeInInvestmentSnapshot ? 1 : 0,
        c.currency,
        c.amountDeltaMinor,
        c.txFxRateMicros,
        c.baseAmountMinor,
        c.settlementStatus,
        c.entryRole
      )
    }

    const insertCp = this.engine.prepare(
      `INSERT INTO cash_checkpoints (
        id, event_id, account_id, currency, observed_total_balance_minor,
        frozen_balance_minor, observed_date, seq_in_day, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const cp of plan.cashCheckpoints) {
      insertCp.run(
        cp.id,
        cp.eventId,
        cp.accountId,
        cp.currency,
        cp.observedTotalBalanceMinor,
        cp.frozenBalanceMinor,
        cp.observedDate,
        cp.seqInDay,
        cp.note
      )
    }

    const insertCal = this.engine.prepare(
      `INSERT INTO calibration_entries (
        id, event_id, asset_id, entry_kind, observed_date, seq_in_day,
        observed_balance_minor, principal_cost_minor, linked_cash_account_id, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const cal of plan.calibrationEntries) {
      insertCal.run(
        cal.id,
        cal.eventId,
        cal.assetId,
        cal.entryKind,
        cal.observedDate,
        cal.seqInDay,
        cal.observedBalanceMinor,
        cal.principalCostMinor,
        cal.linkedCashAccountId,
        cal.note
      )
    }

    if (plan.journal) {
      const j = plan.journal
      this.engine.run(
        `INSERT INTO trade_journals (
          id, event_id, thesis, strategy_tag, emotion_tag,
          target_price_scaled, stop_loss_price_scaled, review_notes, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        j.id,
        j.eventId,
        j.thesis,
        j.strategyTag,
        j.emotionTag,
        j.targetPriceScaled,
        j.stopLossPriceScaled,
        j.reviewNotes,
        j.reviewedAt
      )
    }
  }

  /**
   * Synchronizes cached `quantity_delta_scaled` on active `SPLIT` rows that store
   * `split_ratio_micros` so SQL aggregates (e.g. `verifyCandidateDatabase`) and exports
   * match exact multiplicative replay after backdated buys or prior-buy reversals (Hardening:).
   */
  private syncSplitDeltasForAssets(_assetIds: Iterable<string>): void {
    // P1-01: Historical position_entries are immutable; stock splits live in corporate_actions
    // and replay multiplicatively from split_ratio_micros without in-place row mutations.
  }

  private loadAllLedgerData(): LedgerDataSnapshot {
    return this.ledgerReadCache.getOrLoad(() => this.loadAllLedgerDataUncached())
  }

  private loadAllLedgerDataUncached(): LedgerDataSnapshot {
    const accounts = this.engine.all<AccountRow & { default_tracking_mode?: AccountTrackingMode }>('SELECT * FROM accounts').map((r) => this.mapAccountRowWithTrackingMode(r))
    const assets = this.engine.all<AssetRow>('SELECT * FROM assets').map(mapAssetRow)
    const events = this.engine
      .all<LedgerEventRow>(
        'SELECT * FROM ledger_events ORDER BY event_date ASC, seq_in_day ASC, id ASC'
      )
      .map(mapEventRow)
    const positionEntries = this.engine
      .all<PositionEntryRow>('SELECT * FROM position_entries')
      .map(mapPositionEntryRow)
    const cashEntries = this.engine
      .all<CashEntryRow>('SELECT * FROM cash_entries')
      .map(mapCashEntryRow)
    const cashCheckpoints = this.engine
      .all<CashCheckpointRow>('SELECT * FROM cash_checkpoints')
      .map(mapCashCheckpointRow)
    const calibrationEntries = this.engine
      .all<CalibrationEntryRow>('SELECT * FROM calibration_entries')
      .map(mapCalibrationRow)
    const quotes = this.engine.all<QuoteRow>('SELECT * FROM quotes_cache').map(mapQuoteRow)
    const fxRates = this.engine.all<FxRow>('SELECT * FROM fx_rates').map(mapFxRow)

    const fxRecordMap: Record<string, number> = {}
    const fxRateMap = new Map<string, FxRateRecord>()
    for (const fx of fxRates) {
      fxRecordMap[fx.pair] = fx.manualOverrideMicros ?? fx.rateMicros
      fxRateMap.set(fx.pair, fx)
    }

    return {
      accounts,
      assets,
      events,
      positionEntries,
      cashEntries,
      cashCheckpoints,
      calibrationEntries,
      quotes,
      fxRates,
      fxRecordMap,
      fxRateMap
    }
  }

  private getTxLedgerDeps(): PortfolioTxLedgerDeps {
    return {
      engine: this.engine,
      writeGate: this.writeGate,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator,
      getBaseCurrency: () => this.getBaseCurrency(),
      getTodayIso: () => this.getTodayIso(),
      loadAllLedgerData: () => this.loadAllLedgerData(),
      getFxRates: () => this.getFxRates(),
      getAccountById: (id) => this.getAccountById(id),
      getAssetById: (id) => this.getAssetById(id),
      ensureInstrumentForAssetInternal: (asset) => this.ensureInstrumentForAssetInternal(asset),
      resolveTxFxForDate: (currency, baseCurrency, eventDate, liveFxRates) =>
        this.resolveTxFxForDate(currency, baseCurrency, eventDate, liveFxRates),
      nextSeqInDay: (eventDate) => this.nextSeqInDay(eventDate),
      persistWritePlan: (plan) => this.persistWritePlan(plan),
      syncSplitDeltasForAssets: (assetIds) => this.syncSplitDeltasForAssets(assetIds),
      markSnapshotsDirtyFrom: (fromDate) => this.markSnapshotsDirtyFrom(fromDate),
      bumpDbLedgerGeneration: () => this.bumpDbLedgerGeneration(),
      onTradeCommitted: ({ plan, sourceAccount, targetAccount, asset, targetAsset }) => {
        this.emitSyncedWritePlanInternal({
          plan,
          sourceAccount,
          targetAccount,
          asset,
          targetAsset
        })
      },
      onSplitApplied: ({ input, result, asset }) => {
        if (!this.syncOutboxWriter) return
        const norm = normalizeInstrumentIdentity({
          symbol: asset.symbol,
          market: asset.market,
          currency: asset.currency
        })
        const op = this.syncOutboxWriter.emitOperation({
          businessDate: input.eventDate,
          opType: 'SPLIT',
          entityType: 'ledger_event',
          entityId: result.eventId,
          payload: {
            accountId: asset.accountId,
            assetId: asset.id,
            instrumentId: asset.instrumentId ?? norm.identityKey,
            instrumentIdentityKey: norm.identityKey,
            symbol: asset.symbol,
            market: asset.market,
            assetName: asset.name,
            currency: asset.currency,
            ratioNumerator: String(input.ratioNumerator),
            ratioDenominator: String(input.ratioDenominator),
            splitRatio: fromFxMicros(result.splitRatioMicros),
            splitRatioMicros: result.splitRatioMicros,
            note: input.note ?? null
          }
        })
        this.engine.run(
          `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
          op.operationId,
          op.operationHash,
          result.eventId
        )
      },
      onPendingFundConfirmed: ({ plan, asset }) => {
        if (!this.syncOutboxWriter) return
        const acc = asset ? this.getAccountById(asset.accountId) : null
        if (!acc) return
        this.emitSyncedWritePlanInternal({
          plan,
          sourceAccount: acc,
          asset
        })
      },
      onEventsReversed: ({ reversedEvents, reversalPlans, note }) => {
        if (!this.syncOutboxWriter) return
        for (let i = 0; i < reversedEvents.length; i += 1) {
          const orig = reversedEvents[i]
          const revEv = reversalPlans[i]?.events[0]
          if (!revEv) continue
          const op = this.syncOutboxWriter.emitOperation({
            businessDate: revEv.eventDate,
            opType: 'REVERSAL',
            entityType: 'ledger_event',
            entityId: revEv.id,
            payload: {
              reversesEventId: orig.event.id,
              reversesEntityId: orig.event.id,
              reason: note ?? 'Reversed',
              note: note ?? null
            }
          })
          this.engine.run(
            `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
            op.operationId,
            op.operationHash,
            revEv.id
          )
        }
      }
    }
  }

  private getAnalyticsDeps(): PortfolioAnalyticsDeps {
    return {
      engine: this.engine,
      writeGate: this.writeGate,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator,
      getBaseCurrency: () => this.getBaseCurrency(),
      getSettings: () => this.getSettings(),
      getTodayIso: () => this.getTodayIso(),
      loadAllLedgerData: () => this.loadAllLedgerData(),
      getFxRates: () => this.getFxRates(),
      getAssetById: (id) => this.getAssetById(id),
      getTwrSeries: (input) => this.getTwrSeries(input),
      resolveTxFxForDate: (currency, baseCurrency, eventDate, liveFxRates) =>
        this.resolveTxFxForDate(currency, baseCurrency, eventDate, liveFxRates)
    }
  }

  private getImportDeps(): PortfolioImportDeps {
    return {
      engine: this.engine,
      writeGate: this.writeGate,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator,
      getBaseCurrency: () => this.getBaseCurrency(),
      loadAllLedgerData: () => this.loadAllLedgerData(),
      getAccountById: (id) => this.getAccountById(id),
      lookupHistoricalFxRate: (currency, eventDate, baseCurrency) =>
        this.lookupHistoricalFxRate(currency, eventDate, baseCurrency),
      persistWritePlan: (plan, provenance) => this.persistWritePlan(plan, provenance),
      syncSplitDeltasForAssets: (assetIds) => this.syncSplitDeltasForAssets(assetIds),
      markSnapshotsDirtyFrom: (fromDate) => this.markSnapshotsDirtyFrom(fromDate),
      bumpDbLedgerGeneration: () => this.bumpDbLedgerGeneration(),
      autoCreateAccountForImport: (accInput) => {
        const defaultGroup =
          this.engine.get<{ id: string }>(
            "SELECT id FROM portfolio_groups WHERE scope = 'investment' ORDER BY is_default DESC, sort_order ASC LIMIT 1"
          ) ??
          this.engine.get<{ id: string }>(
            'SELECT id FROM portfolio_groups ORDER BY is_default DESC, sort_order ASC LIMIT 1'
          )
        const groupId = defaultGroup?.id ?? 'grp-investment'
        return this.upsertAccount({
          id: accInput.id,
          name: accInput.name,
          institution: accInput.institution,
          accountType: accInput.accountType,
          defaultCurrency: accInput.defaultCurrency,
          defaultTrackingMode: 'transactions_full',
          isLiquidCash:
            accInput.accountType === 'bank' ||
            accInput.accountType === 'broker' ||
            accInput.accountType === 'cash_wallet',
          includeInInvestment: accInput.accountType !== 'credit_card',
          groupId
        })
      },
      autoCreateAssetForImport: (assetInput) => {
        const priceUnit: PriceUnit =
          assetInput.market === 'GOLD_CN'
            ? 'gram'
            : assetInput.market === 'GOLD_INTL'
              ? 'oz'
              : assetInput.market === 'CN_OTC_FUND' || assetInput.assetClass === 'mutual_fund'
                ? 'unit_nav'
                : assetInput.market === 'CRYPTO'
                  ? 'coin'
                  : assetInput.market === 'CASH_FI'
                    ? 'fiat'
                    : 'share'
        const acc = this.getAccountById(assetInput.accountId)
        const includeInInv = isNonInvestmentAssetClass(assetInput.assetClass)
          ? false
          : (acc?.includeInInvestment ?? true)
        return this.upsertAsset({
          symbol: assetInput.symbol,
          market: assetInput.market,
          assetClass: assetInput.assetClass,
          name: assetInput.name,
          currency: assetInput.currency,
          priceUnit,
          quoteMode: 'auto',
          trackingMode: assetInput.trackingMode,
          includeInInvestment: includeInInv,
          accountId: assetInput.accountId,
          groupId: acc?.groupId ?? null
        })
      },
      onImportedPlanCommitted: ({ plan, sourceAccount, asset, linkCashAccount }) => {
        this.emitSyncedWritePlanInternal({
          plan,
          sourceAccount,
          asset,
          linkCashAccount
        })
      }
    }
  }

  private getCheckinDeps(): PortfolioCheckinDeps {
    return {
      engine: this.engine,
      writeGate: this.writeGate,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator,
      getLedgerGenerationCallback: this.getLedgerGenerationCallback,
      getCurrentLedgerGeneration: () => this.getCurrentLedgerGeneration(),
      bumpDbLedgerGeneration: () => this.bumpDbLedgerGeneration(),
      getBaseCurrency: () => this.getBaseCurrency(),
      loadAllLedgerData: () => this.loadAllLedgerData(),
      getFxRates: () => this.getFxRates(),
      getAssetById: (id) => this.getAssetById(id),
      getAccountById: (id) => this.getAccountById(id),
      resolveTxFxForDate: (currency, baseCurrency, eventDate, liveFxRates) =>
        this.resolveTxFxForDate(currency, baseCurrency, eventDate, liveFxRates),
      nextSeqInDay: (eventDate) => this.nextSeqInDay(eventDate),
      persistWritePlan: (plan) => this.persistWritePlan(plan),
      markSnapshotsDirtyFrom: (fromDate) => this.markSnapshotsDirtyFrom(fromDate),
      recordDailySnapshot: (asOfDate) => this.recordDailySnapshot(asOfDate)
    }
  }

  private getRebalanceTaxonomyDeps(): PortfolioRebalanceTaxonomyDeps {
    return {
      engine: this.engine,
      writeGate: this.writeGate,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator,
      getBaseCurrency: () => this.getBaseCurrency(),
      getSettings: () => this.getSettings(),
      getTodayIso: () => this.getTodayIso(),
      loadAllLedgerData: () => this.loadAllLedgerData(),
      getAssetById: (id) => this.getAssetById(id),
      listPositions: (options) => this.listPositions(options)
    }
  }

  private getIntelShareDeps(): PortfolioIntelShareDeps {
    return {
      engine: this.engine,
      writeGate: this.writeGate,
      nowProvider: this.nowProvider,
      idGenerator: this.idGenerator,
      getBaseCurrency: () => this.getBaseCurrency(),
      getTodayIso: () => this.getTodayIso(),
      readMetaJson: <T>(key: string) => this.readMetaJson<T>(key),
      listGroups: () => this.listGroups(),
      listAccounts: (options) => this.listAccounts(options),
      listAssets: (options) => this.listAssets(options),
      listPositions: (options) => this.listPositions(options),
      getOverview: (input) => this.getOverview(input),
      getHeatmapAndRisk: (input) => this.getHeatmapAndRisk(input),
      getBenchmarkComparison: (input) => this.getBenchmarkComparison(input)
    }
  }

  private appendAssetManualPriceHistory(
    assetId: string,
    entry: AssetManualPriceHistoryEntry,
    preUpgradeExisting?: QuoteRow
  ): void {
    appendAssetManualPriceHistory(this.engine, this.nowProvider, assetId, entry, preUpgradeExisting)
  }

  private loadHistoricalFxForDate(
    targetDate: string,
    storedAuditFx?: Record<string, number>,
    sameDateLiveFxRates?: readonly FxRateRecord[]
  ): { fxRateMap: Map<string, FxRateRecord>; fxRecordMap: Record<string, number> } {
    return loadHistoricalFxForDate(
      this.engine,
      this.getTodayIso(),
      targetDate,
      storedAuditFx,
      sameDateLiveFxRates
    )
  }

  private resolveTxFxForDate(
    currency: CurrencyCode,
    baseCurrency: CurrencyCode,
    eventDate: string,
    liveFxRates: readonly FxRateRecord[]
  ): number | null {
    return resolveTxFxForDateHelper(
      {
        engine: this.engine,
        getTodayIso: () => this.getTodayIso(),
        lookupHistoricalFxRate: (ccy, dt, base) => this.lookupHistoricalFxRate(ccy, dt, base)
      },
      currency,
      baseCurrency,
      eventDate,
      liveFxRates
    )
  }

  // -------------------------------------------------------------------------
  // 1. Settings (Immutable Ledger Base Currency)
  // -------------------------------------------------------------------------

  public getBaseCurrency(): CurrencyCode {
    return this.readMetaJson<CurrencyCode>(META_KEYS.BASE_CURRENCY) ?? DEFAULT_APP_SETTINGS.baseCurrency
  }

  public getSettings(): AppSettings {
    const saved = this.readMetaJson<Partial<AppSettings>>(META_KEYS.SETTINGS) ?? {}
    const immutableBaseCurrency = this.getBaseCurrency()
    const profile = this.readMetaJson<ProfileId>(META_KEYS.PROFILE) ?? DEFAULT_APP_SETTINGS.activeProfile
    const schemaVersion =
      this.readMetaJson<number>(META_KEYS.SCHEMA_VERSION) ?? CURRENT_SCHEMA_VERSION

    return {
      ...DEFAULT_APP_SETTINGS,
      ...saved,
      proxy: {
        ...DEFAULT_APP_SETTINGS.proxy,
        ...(saved.proxy ?? {})
      },
      // Strictly immutable fields always come from dedicated canonical meta keys
      baseCurrency: immutableBaseCurrency,
      activeProfile: profile,
      schemaVersion
    }
  }

  public updateSettings(input: UpdateSettingsInput): AppSettings {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const current = this.getSettings()
      // Never permit mutating immutable baseCurrency, schemaVersion, or activeProfile
      const next: AppSettings = {
        ...current,
        displayCurrency: input.displayCurrency ?? current.displayCurrency,
        colorConvention: input.colorConvention ?? current.colorConvention,
        theme: input.theme ?? current.theme,
        quoteRefreshIntervalMinutes:
          input.quoteRefreshIntervalMinutes ?? current.quoteRefreshIntervalMinutes,
        proxy: input.proxy ? { ...current.proxy, ...input.proxy } : current.proxy,
        privacyBlurDefault: input.privacyBlurDefault ?? current.privacyBlurDefault,
        privacyBlurOnUnfocus: input.privacyBlurOnUnfocus ?? current.privacyBlurOnUnfocus,
        autoLockIdleMinutes: input.autoLockIdleMinutes ?? current.autoLockIdleMinutes,
        lockOnSystemSleep: input.lockOnSystemSleep ?? current.lockOnSystemSleep,
        minimizeToTray: input.minimizeToTray ?? current.minimizeToTray ?? false,
        sidebarCollapsed: input.sidebarCollapsed ?? current.sidebarCollapsed ?? false,
        densityMode: input.densityMode ?? current.densityMode ?? 'comfortable',
        themePalette: input.themePalette ?? current.themePalette ?? 'pine-champagne',
        qdiiEstimateEnabled: input.qdiiEstimateEnabled ?? current.qdiiEstimateEnabled ?? true,
        allowOnlineSymbolSearch:
          input.allowOnlineSymbolSearch ?? current.allowOnlineSymbolSearch ?? true,
        quoteRefreshIntervalSec:
          input.quoteRefreshIntervalSec ?? current.quoteRefreshIntervalSec ?? 30,
        overviewModules: input.overviewModules ?? current.overviewModules,
        valuationTimezone: input.valuationTimezone ?? current.valuationTimezone ?? 'Asia/Shanghai',
        obligationReserveWindowDays:
          input.obligationReserveWindowDays ?? current.obligationReserveWindowDays,
        baseCurrency: current.baseCurrency,
        schemaVersion: current.schemaVersion,
        activeProfile: current.activeProfile
      }

      const nowIso = this.nowProvider().toISOString()
      this.engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.SETTINGS,
        JSON.stringify(next),
        nowIso
      )
      return next
    })
  }

  // -------------------------------------------------------------------------
  // 2. Portfolio Groups, Accounts & Assets
  // -------------------------------------------------------------------------

  public listGroups(): PortfolioGroupRecord[] {
    const rows = this.engine.all<GroupRow>(
      'SELECT * FROM portfolio_groups ORDER BY sort_order ASC, name ASC, id ASC'
    )
    return rows.map(mapGroupRow)
  }

  public upsertGroup(input: UpsertGroupInput): PortfolioGroupRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = input.id
        ? this.engine.get<GroupRow>('SELECT * FROM portfolio_groups WHERE id = ?', input.id)
        : undefined
      if (existing) {
        this.engine.run(
          `UPDATE portfolio_groups
           SET name = ?, scope = ?, color = ?, sort_order = ?
           WHERE id = ?`,
          input.name,
          input.scope,
          input.color,
          input.sortOrder ?? existing.sort_order,
          existing.id
        )
        return mapGroupRow(
          this.engine.get<GroupRow>('SELECT * FROM portfolio_groups WHERE id = ?', existing.id)!
        )
      }

      const id = input.id ?? this.idGenerator()
      const nextSort =
        input.sortOrder ??
        ((this.engine.get<{ m: number }>(
          'SELECT COALESCE(MAX(sort_order), 0) AS m FROM portfolio_groups'
        )?.m ?? 0) + 1)

      this.engine.run(
        `INSERT INTO portfolio_groups (id, name, scope, color, sort_order, is_default)
         VALUES (?, ?, ?, ?, ?, 0)`,
        id,
        input.name,
        input.scope,
        input.color,
        nextSort
      )
      return mapGroupRow(
        this.engine.get<GroupRow>('SELECT * FROM portfolio_groups WHERE id = ?', id)!
      )
    })
  }

  public deleteGroup(id: string): { deleted: boolean } {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<GroupRow>(
        'SELECT * FROM portfolio_groups WHERE id = ?',
        id
      )
      if (!existing) return { deleted: false }
      if (Number(existing.is_default) === 1) {
        throw new DbEngineError('CONFLICT', 'Default portfolio group cannot be deleted')
      }
      const refs = this.engine.get<{ cnt: number }>(
        `SELECT (
           (SELECT COUNT(*) FROM accounts WHERE group_id = ?) +
           (SELECT COUNT(*) FROM assets WHERE group_id = ?) +
           (SELECT COUNT(*) FROM position_entries WHERE group_id_snapshot = ?) +
           (SELECT COUNT(*) FROM cash_entries WHERE group_id_snapshot = ?)
         ) AS cnt`,
        id,
        id,
        id,
        id
      )
      if ((refs?.cnt ?? 0) > 0) {
        throw new DbEngineError(
          'CONFLICT',
          'Cannot delete portfolio group that is referenced by accounts, assets, or historical ledger entries'
        )
      }
      const res = this.engine.run('DELETE FROM portfolio_groups WHERE id = ?', id)
      return { deleted: Number(res.changes) > 0 }
    })
  }

  private mapAccountRowWithTrackingMode(
    row: AccountRow & { default_tracking_mode?: AccountTrackingMode | null }
  ): AccountRecord {
    return {
      ...mapAccountRow(row),
      defaultTrackingMode: row.default_tracking_mode ?? 'transactions_full'
    }
  }

  public listAccounts(options?: { includeArchived?: boolean }): AccountRecord[] {
    const whereSql = options?.includeArchived ? '' : 'WHERE archived = 0'
    const rows = this.engine.all<AccountRow & { default_tracking_mode?: AccountTrackingMode }>(
      `SELECT * FROM accounts ${whereSql} ORDER BY name ASC, id ASC`
    )
    return rows.map((r) => this.mapAccountRowWithTrackingMode(r))
  }

  public getAccountById(id: string): AccountRecord | null {
    const row = this.engine.get<AccountRow & { default_tracking_mode?: AccountTrackingMode }>(
      'SELECT * FROM accounts WHERE id = ?',
      id
    )
    return row ? this.mapAccountRowWithTrackingMode(row) : null
  }

  public upsertAccount(input: UpsertAccountInput): AccountRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = input.id
        ? this.engine.get<AccountRow & { default_tracking_mode?: AccountTrackingMode }>(
            'SELECT * FROM accounts WHERE id = ?',
            input.id
          )
        : undefined
      const trackingMode: AccountTrackingMode =
        input.defaultTrackingMode ?? existing?.default_tracking_mode ?? 'transactions_full'
      if (existing) {
        this.engine.run(
          `UPDATE accounts
           SET name = ?, institution = ?, account_type = ?, default_currency = ?,
               default_tracking_mode = ?, is_liquid_cash = ?, include_in_investment = ?,
               group_id = ?, notes = ?
           WHERE id = ?`,
          input.name,
          input.institution,
          input.accountType,
          input.defaultCurrency,
          trackingMode,
          input.isLiquidCash ? 1 : 0,
          input.includeInInvestment ? 1 : 0,
          input.groupId,
          input.notes ?? null,
          existing.id
        )
        const updatedAcc = this.mapAccountRowWithTrackingMode(
          this.engine.get<AccountRow & { default_tracking_mode?: AccountTrackingMode }>(
            'SELECT * FROM accounts WHERE id = ?',
            existing.id
          )!
        )
        if (this.syncOutboxWriter) {
          this.syncOutboxWriter.emitOperation({
            businessDate: this.getTodayIso(),
            opType: 'ACCOUNT_UPDATE',
            entityType: 'account',
            entityId: updatedAcc.id,
            payload: {
              accountId: updatedAcc.id,
              name: updatedAcc.name,
              institution: updatedAcc.institution,
              accountType: updatedAcc.accountType,
              defaultCurrency: updatedAcc.defaultCurrency,
              defaultTrackingMode: updatedAcc.defaultTrackingMode,
              isLiquidCash: updatedAcc.isLiquidCash,
              includeInInvestment: updatedAcc.includeInInvestment,
              archived: updatedAcc.archived,
              notes: updatedAcc.notes
            }
          })
        }
        return updatedAcc
      }

      const id = input.id ?? this.idGenerator()
      this.engine.run(
        `INSERT INTO accounts (
          id, name, institution, account_type, default_currency, default_tracking_mode,
          is_liquid_cash, include_in_investment, group_id, notes, archived
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        id,
        input.name,
        input.institution,
        input.accountType,
        input.defaultCurrency,
        trackingMode,
        input.isLiquidCash ? 1 : 0,
        input.includeInInvestment ? 1 : 0,
        input.groupId,
        input.notes ?? null
      )
      const createdAcc = this.mapAccountRowWithTrackingMode(
        this.engine.get<AccountRow & { default_tracking_mode?: AccountTrackingMode }>(
          'SELECT * FROM accounts WHERE id = ?',
          id
        )!
      )
      if (this.syncOutboxWriter) {
        this.syncOutboxWriter.emitOperation({
          businessDate: this.getTodayIso(),
          opType: 'ACCOUNT_CREATE',
          entityType: 'account',
          entityId: createdAcc.id,
          payload: {
            accountId: createdAcc.id,
            name: createdAcc.name,
            institution: createdAcc.institution,
            accountType: createdAcc.accountType,
            defaultCurrency: createdAcc.defaultCurrency,
            defaultTrackingMode: createdAcc.defaultTrackingMode,
            isLiquidCash: createdAcc.isLiquidCash,
            includeInInvestment: createdAcc.includeInInvestment,
            archived: false,
            notes: createdAcc.notes
          }
        })
      }
      return createdAcc
    })
  }

  public archiveAccount(id: string, archived: boolean): AccountRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id)
      if (!existing) {
        throw new DbEngineError('NOT_FOUND', `Account not found: ${id}`)
      }
      this.engine.run('UPDATE accounts SET archived = ? WHERE id = ?', archived ? 1 : 0, id)
      const updated = this.mapAccountRowWithTrackingMode(
        this.engine.get<AccountRow & { default_tracking_mode?: AccountTrackingMode }>(
          'SELECT * FROM accounts WHERE id = ?',
          id
        )!
      )
      if (this.syncOutboxWriter) {
        this.syncOutboxWriter.emitOperation({
          businessDate: this.getTodayIso(),
          opType: archived ? 'ACCOUNT_ARCHIVE' : 'ACCOUNT_UPDATE',
          entityType: 'account',
          entityId: updated.id,
          payload: {
            accountId: updated.id,
            name: updated.name,
            archived: updated.archived
          }
        })
      }
      return updated
    })
  }

  public listAssets(options?: { includeArchived?: boolean }): AssetRecord[] {
    const whereSql = options?.includeArchived ? '' : 'WHERE archived = 0'
    const rows = this.engine.all<AssetRow>(
      `SELECT * FROM assets ${whereSql} ORDER BY market ASC, symbol ASC, id ASC`
    )
    return rows.map(mapAssetRow)
  }

  public getAssetById(id: string): AssetRecord | null {
    const row = this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', id)
    return row ? mapAssetRow(row) : null
  }

  public upsertAsset(input: UpsertAssetInput): AssetRecord {
    // Spec §3.3 hard guard: real_estate & liability MUST NEVER enter investment scope
    if (isNonInvestmentAssetClass(input.assetClass) && input.includeInInvestment) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        `Asset class "${input.assetClass}" cannot have includeInInvestment = true`
      )
    }
    if (input.market === 'GOLD_CN' && (input.currency !== 'CNY' || input.priceUnit !== 'gram')) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'GOLD_CN assets must use currency CNY and priceUnit "gram"'
      )
    }
    if (input.market === 'GOLD_INTL' && (input.currency !== 'USD' || input.priceUnit !== 'oz')) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'GOLD_INTL assets must use currency USD and priceUnit "oz"'
      )
    }

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = input.id
        ? this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', input.id)
        : undefined
      const includeInInvestment = isNonInvestmentAssetClass(input.assetClass)
        ? false
        : input.includeInInvestment

      if (existing) {
        // Hardening: Lock accounting & identity-defining fields once the asset has any ledger or calibration history
        if (
          input.trackingMode !== existing.tracking_mode ||
          input.currency !== existing.currency ||
          input.accountId !== existing.account_id ||
          input.symbol.trim().toUpperCase() !== existing.symbol.trim().toUpperCase() ||
          input.market !== existing.market
        ) {
          const histRefs = this.engine.get<{ cnt: number }>(
            `SELECT (
               (SELECT COUNT(*) FROM position_entries WHERE asset_id = ?) +
               (SELECT COUNT(*) FROM calibration_entries WHERE asset_id = ?)
             ) AS cnt`,
            existing.id,
            existing.id
          )
          if ((histRefs?.cnt ?? 0) > 0) {
            throw new DbEngineError(
              'CONFLICT',
              `Cannot modify symbol, market, trackingMode, currency, or accountId on asset "${existing.symbol}" because it already has historical ledger or calibration entries`
            )
          }
        }

        const instrument = this.ensureInstrumentForAssetInternal({
          market: input.market,
          symbol: input.symbol,
          name: input.name,
          currency: input.currency,
          priceUnit: input.priceUnit,
          assetClass: input.assetClass
        })

        this.engine.run(
          `UPDATE assets
           SET symbol = ?, market = ?, asset_class = ?, name = ?, currency = ?,
               price_unit = ?, quote_mode = ?, tracking_mode = ?, lot_size_scaled = ?,
               allow_fractional = ?, min_trade_minor = ?, default_fee_bps = ?,
               include_in_investment = ?, account_id = ?, group_id = ?, instrument_id = ?, metadata_json = ?
           WHERE id = ?`,
          input.symbol,
          input.market,
          input.assetClass,
          input.name,
          input.currency,
          input.priceUnit,
          input.quoteMode,
          input.trackingMode,
          input.lotSizeScaled ?? existing.lot_size_scaled,
          (input.allowFractional ?? Number(existing.allow_fractional) === 1) ? 1 : 0,
          input.minTradeMinor ?? existing.min_trade_minor,
          input.defaultFeeBps ?? existing.default_fee_bps,
          includeInInvestment ? 1 : 0,
          input.accountId,
          input.groupId ?? null,
          instrument.id,
          input.metadataJson ?? null,
          existing.id
        )
        const updatedAsset = mapAssetRow(
          this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', existing.id)!
        )
        if (this.syncOutboxWriter) {
          const norm = normalizeInstrumentIdentity({
            symbol: updatedAsset.symbol,
            market: updatedAsset.market,
            currency: updatedAsset.currency
          })
          this.syncOutboxWriter.emitOperation({
            businessDate: this.getTodayIso(),
            opType: 'ASSET_UPSERT',
            entityType: 'asset',
            entityId: updatedAsset.id,
            payload: {
              accountId: updatedAsset.accountId,
              assetId: updatedAsset.id,
              instrumentId: updatedAsset.instrumentId ?? norm.identityKey,
              instrumentIdentityKey: norm.identityKey,
              symbol: updatedAsset.symbol,
              market: updatedAsset.market,
              assetClass: updatedAsset.assetClass,
              assetName: updatedAsset.name,
              name: updatedAsset.name,
              currency: updatedAsset.currency,
              priceUnit: updatedAsset.priceUnit,
              trackingMode: updatedAsset.trackingMode,
              includeInInvestment: updatedAsset.includeInInvestment
            }
          })
        }
        return updatedAsset
      }

      const id = input.id ?? this.idGenerator()
      const instrument = this.ensureInstrumentForAssetInternal({
        market: input.market,
        symbol: input.symbol,
        name: input.name,
        currency: input.currency,
        priceUnit: input.priceUnit,
        assetClass: input.assetClass
      })
      this.engine.run(
        `INSERT INTO assets (
          id, symbol, market, asset_class, name, currency, price_unit, quote_mode,
          tracking_mode, lot_size_scaled, allow_fractional, min_trade_minor,
          default_fee_bps, include_in_investment, account_id, group_id, instrument_id, metadata_json, archived
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        id,
        input.symbol,
        input.market,
        input.assetClass,
        input.name,
        input.currency,
        input.priceUnit,
        input.quoteMode,
        input.trackingMode,
        input.lotSizeScaled ?? QTY_SCALE,
        (input.allowFractional ?? true) ? 1 : 0,
        input.minTradeMinor ?? 0,
        input.defaultFeeBps ?? 0,
        includeInInvestment ? 1 : 0,
        input.accountId,
        input.groupId ?? null,
        instrument.id,
        input.metadataJson ?? null
      )
      const createdAsset = mapAssetRow(
        this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', id)!
      )
      if (this.syncOutboxWriter) {
        const norm = normalizeInstrumentIdentity({
          symbol: createdAsset.symbol,
          market: createdAsset.market,
          currency: createdAsset.currency
        })
        this.syncOutboxWriter.emitOperation({
          businessDate: this.getTodayIso(),
          opType: 'ASSET_UPSERT',
          entityType: 'asset',
          entityId: createdAsset.id,
          payload: {
            accountId: createdAsset.accountId,
            assetId: createdAsset.id,
            instrumentId: createdAsset.instrumentId ?? norm.identityKey,
            instrumentIdentityKey: norm.identityKey,
            symbol: createdAsset.symbol,
            market: createdAsset.market,
            assetClass: createdAsset.assetClass,
            assetName: createdAsset.name,
            name: createdAsset.name,
            currency: createdAsset.currency,
            priceUnit: createdAsset.priceUnit,
            trackingMode: createdAsset.trackingMode,
            includeInInvestment: createdAsset.includeInInvestment
          }
        })
      }
      return createdAsset
    })
  }

  public archiveAsset(id: string, archived: boolean): AssetRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', id)
      if (!existing) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${id}`)
      }
      this.engine.run('UPDATE assets SET archived = ? WHERE id = ?', archived ? 1 : 0, id)
      return mapAssetRow(this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', id)!)
    })
  }

  // -------------------------------------------------------------------------
  // 3. Unified Economic Event Ledger & Reversals (delegated to portfolioTxLedgerHelpers)
  // -------------------------------------------------------------------------

  public getEventWithEntries(eventId: string): LedgerEventWithEntries | null {
    return getEventWithEntriesHelper(this.engine, eventId)
  }

  public listEvents(filter?: ListEventsFilter): LedgerEventWithEntries[] {
    return listEventsHelper(this.engine, filter)
  }

  public listPendingFundSubscriptions(): PendingFundSubscriptionItem[] {
    return listPendingFundSubscriptionsHelper(this.engine)
  }

  public exportAllLedgerRows(
    filter?: Omit<ListEventsFilter, 'limit' | 'offset'>
  ): ExportedLedgerLegRow[] {
    return exportAllLedgerRowsHelper(this.engine, filter)
  }

  public listPositions(options?: {
    scope?: ViewScope
    groupScopeKey?: string
    asOfDate?: string
  }): ComputedPosition[] {
    return listPositionsHelper(this.getTxLedgerDeps(), options)
  }

  public listCashBalances(options?: { asOfDate?: string }): CashAccountBalance[] {
    return listCashBalancesHelper(this.getTxLedgerDeps(), options)
  }

  public recordTrade(
    input: RecordTradeInput,
    meta?: {
      source?: LedgerEventRecord['source']
      institutionCode?: string | null
      externalAccountRef?: string | null
      externalTxId?: string | null
      contentFingerprintOverride?: string | null
    }
  ): LedgerEventWithEntries {
    return recordTradeHelper(this.getTxLedgerDeps(), input, meta)
  }

  public applyStockSplit(input: ApplyStockSplitInput): ApplyStockSplitResponse {
    return applyStockSplitHelper(this.getTxLedgerDeps(), input)
  }

  public confirmPendingFund(input: ConfirmPendingFundInput): LedgerEventWithEntries {
    return confirmPendingFundHelper(this.getTxLedgerDeps(), input)
  }

  public recordCalibration(input: RecordCalibrationInput): LedgerEventWithEntries {
    return recordCalibrationHelper(this.getTxLedgerDeps(), input)
  }

  public recordCashCheckpoint(input: RecordCashCheckpointInput): LedgerEventWithEntries {
    return recordCashCheckpointHelper(this.getTxLedgerDeps(), input)
  }

  public recordTradeWithOverlapCalibration(
    input: RecordTradeInput,
    meta?: {
      source?: LedgerEventRecord['source']
      institutionCode?: string | null
      externalAccountRef?: string | null
      externalTxId?: string | null
      contentFingerprintOverride?: string | null
    }
  ): LedgerEventWithEntries {
    return recordTradeHelper(
      this.getTxLedgerDeps(),
      { ...input, calibrateOpeningSnapshot: true },
      meta
    )
  }

  public editTradeEvent(
    eventId: string,
    replacementInput: RecordTradeInput,
    note?: string | null
  ): {
    reversal: LedgerEventWithEntries
    replacement: LedgerEventWithEntries
  } {
    return editTradeEventHelper(this.getTxLedgerDeps(), eventId, replacementInput, note)
  }

  public reverseEvent(eventId: string, note?: string | null): LedgerEventWithEntries {
    return reverseEventHelper(this.getTxLedgerDeps(), eventId, note)
  }

  // -------------------------------------------------------------------------
  // 4. Overview, Forward-Only TWR & Daily Snapshots (delegated to portfolioValuationHelpers)
  // -------------------------------------------------------------------------

  public getTwrSeries(input: { scope: ViewScope; groupScopeKey?: string }): TwrSeriesResult {
    return getTwrSeriesHelper(
      { engine: this.engine, getBaseCurrency: () => this.getBaseCurrency() },
      input
    )
  }

  public getOverview(input: GetOverviewInput): PortfolioSummary {
    return getOverviewHelper(
      {
        engine: this.engine,
        getBaseCurrency: () => this.getBaseCurrency(),
        getSettings: () => this.getSettings(),
        getTodayIso: () => this.getTodayIso(),
        loadAllLedgerData: () => this.loadAllLedgerData()
      },
      input
    )
  }

  public getValuationFxMapForDate(asOfDate?: string): Map<string, FxRateRecord> {
    const todayIso = this.getTodayIso()
    const targetDate = asOfDate ?? todayIso
    return resolveValuationFxForDate(this.engine, todayIso, targetDate, this.getFxRates()).fxRateMap
  }

  public recordDailySnapshot(asOfDate?: string): PortfolioSnapshotRecord[] {
    return recordDailySnapshotHelper(
      {
        engine: this.engine,
        writeGate: this.writeGate,
        nowProvider: this.nowProvider,
        idGenerator: this.idGenerator,
        getTodayIso: () => this.getTodayIso(),
        getSettings: () => this.getSettings(),
        loadAllLedgerData: () => this.loadAllLedgerData(),
        listGroups: () => this.listGroups(),
        getLastCleanSnapshotCache: () => this.lastCleanSnapshotCache,
        setLastCleanSnapshotCache: (cache) => {
          this.lastCleanSnapshotCache = cache
        }
      },
      asOfDate
    )
  }

  // -------------------------------------------------------------------------
  // 5. Dual-Mode Rebalance Targets & Simulation (delegated to portfolioRebalanceTaxonomyHelpers)
  // -------------------------------------------------------------------------

  public getRebalanceTarget(
    groupScopeKey: string,
    targetLevel: RebalanceTargetLevel
  ): RebalanceTargetRecord | null {
    return getRebalanceTargetHelper(this.engine, groupScopeKey, targetLevel)
  }

  public listRebalanceTargets(): RebalanceTargetRecord[] {
    return listRebalanceTargetsHelper(this.engine)
  }

  public saveRebalanceTarget(input: SaveRebalanceTargetInput): RebalanceTargetRecord {
    return saveRebalanceTargetHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  public simulateRebalance(input: SimulateRebalanceInput): RebalancePlanResult {
    return simulateRebalanceHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  // -------------------------------------------------------------------------
  // 6. Quotes Cache & FX Rates (Preserving Manual Overrides Separately!)
  // -------------------------------------------------------------------------

  public getQuotesCache(): QuoteCacheRecord[] {
    return this.engine
      .all<QuoteRow>('SELECT * FROM quotes_cache ORDER BY asset_id ASC')
      .map(mapQuoteRow)
  }

  public saveQuotesBatch(quotes: readonly QuoteCacheRecord[]): QuoteCacheRecord[] {
    if (quotes.length === 0) return []
    return runAtomicWrite(this.engine, this.writeGate, () => {
      // Spec §3.3 + Hardening: Official quotes never overwrite manual overrides AND
      // slower older quotes/NAVs never overwrite newer official nav_date / quote_at!
      const selectExisting = this.engine.prepare(
        'SELECT nav_date, quote_at, source FROM quotes_cache WHERE asset_id = ?'
      )
      const upsertStmt = this.engine.prepare(
        `INSERT INTO quotes_cache (
          asset_id, official_price_scaled, prev_close_scaled, change_bps, currency,
          price_unit, quote_at, fetched_at, nav_date, source,
          manual_override_price_scaled, manual_override_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(asset_id) DO UPDATE SET
          official_price_scaled = excluded.official_price_scaled,
          prev_close_scaled = excluded.prev_close_scaled,
          change_bps = excluded.change_bps,
          currency = excluded.currency,
          price_unit = excluded.price_unit,
          quote_at = excluded.quote_at,
          fetched_at = excluded.fetched_at,
          nav_date = COALESCE(excluded.nav_date, quotes_cache.nav_date),
          source = excluded.source`
      )
      for (const q of quotes) {
        const existing = selectExisting.get(q.assetId) as
          | { nav_date: string | null; quote_at: string; source: string }
          | undefined
        if (existing && !(existing.source === 'manual' && q.source !== 'manual')) {
          let accept = true
          if (existing.nav_date && q.navDate) {
            if (q.navDate < existing.nav_date) {
              accept = false
            } else if (
              q.navDate === existing.nav_date &&
              compareIsoTimestamps(q.quoteAt, existing.quote_at) < 0
            ) {
              accept = false
            }
          } else if (existing.nav_date && !q.navDate) {
            if (
              q.quoteAt.slice(0, 10) < existing.nav_date ||
              compareIsoTimestamps(q.quoteAt, existing.quote_at) < 0
            ) {
              accept = false
            }
          } else if (compareIsoTimestamps(q.quoteAt, existing.quote_at) < 0) {
            accept = false
          }
          if (!accept) continue
        }

        upsertStmt.run(
          q.assetId,
          q.officialPriceScaled,
          q.prevCloseScaled,
          q.changeBps,
          q.currency,
          q.priceUnit,
          q.quoteAt,
          q.fetchedAt,
          q.navDate,
          q.source,
          q.manualOverridePriceScaled,
          q.manualOverrideAt
        )

        // Schema v3: Record forward price_observations linked to canonical shared instrument
        if (q.officialPriceScaled > 0) {
          const assetRow = this.engine.get<AssetRow>('SELECT * FROM assets WHERE id = ?', q.assetId)
          if (assetRow) {
            let instrumentId = assetRow.instrument_id ?? null
            if (!instrumentId) {
              const inst = this.ensureInstrumentForAssetInternal({
                market: assetRow.market,
                symbol: assetRow.symbol,
                name: assetRow.name,
                currency: assetRow.currency,
                priceUnit: assetRow.price_unit,
                assetClass: assetRow.asset_class
              })
              instrumentId = inst.id
              this.engine.run(
                'UPDATE assets SET instrument_id = ? WHERE id = ?',
                instrumentId,
                assetRow.id
              )
            }
            // Use explicit navDate for OTC funds and Asia/Shanghai calendar date for spot quotes
            // so US overnight close timestamps align with buildHistoricalQuotesForDate (R3-A).
            const tradeDate = q.navDate ?? this.toMarketCalendarDate(q.quoteAt)
            const priceType: PriceObservationType = q.navDate
              ? 'official_nav'
              : q.source === 'manual'
                ? 'manual'
                : 'spot'
            this.recordPriceObservationInternal({
              instrumentId,
              tradeDate,
              observedAt: q.quoteAt,
              firstAvailableAt: q.fetchedAt,
              priceScaled: q.officialPriceScaled,
              prevCloseScaled:
                q.prevCloseScaled !== null && q.prevCloseScaled > 0 ? q.prevCloseScaled : null,
              currency: q.currency,
              priceUnit: q.priceUnit,
              priceType,
              source: q.source,
              isStale: false,
              isManual: q.source === 'manual'
            })
            if (q.source === 'manual' && q.officialPriceScaled > 0) {
              this.appendAssetManualPriceHistory(q.assetId, {
                at: q.fetchedAt,
                effectiveDate: tradeDate,
                priceScaled: q.officialPriceScaled,
                kind: 'manual_quote'
              })
            }
          }
        }
      }
      return this.getQuotesCache()
    })
  }

  public setManualQuoteOverride(assetId: string, priceScaled: number): QuoteCacheRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const asset = this.getAssetById(assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found for manual quote override: ${assetId}`)
      }
      const nowIso = this.nowProvider().toISOString()
      const existing = this.engine.get<QuoteRow>(
        'SELECT * FROM quotes_cache WHERE asset_id = ?',
        assetId
      )
      if (existing) {
        this.engine.run(
          `UPDATE quotes_cache
           SET manual_override_price_scaled = ?, manual_override_at = ?
           WHERE asset_id = ?`,
          priceScaled,
          nowIso,
          assetId
        )
      } else {
        this.engine.run(
          `INSERT INTO quotes_cache (
            asset_id, official_price_scaled, prev_close_scaled, change_bps, currency,
            price_unit, quote_at, fetched_at, nav_date, source,
            manual_override_price_scaled, manual_override_at
          ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, NULL, 'manual', ?, ?)`,
          assetId,
          priceScaled,
          asset.currency,
          asset.priceUnit,
          nowIso,
          nowIso,
          priceScaled,
          nowIso
        )
      }

      if (priceScaled > 0) {
        this.appendAssetManualPriceHistory(
          assetId,
          {
            at: nowIso,
            effectiveDate: this.toMarketCalendarDate(nowIso),
            priceScaled,
            kind: 'override'
          },
          existing
        )
        let instrumentId = asset.instrumentId ?? null
        if (!instrumentId) {
          const inst = this.ensureInstrumentForAssetInternal({
            market: asset.market,
            symbol: asset.symbol,
            name: asset.name,
            currency: asset.currency,
            priceUnit: asset.priceUnit,
            assetClass: asset.assetClass
          })
          instrumentId = inst.id
          this.engine.run('UPDATE assets SET instrument_id = ? WHERE id = ?', instrumentId, asset.id)
        }
        this.recordPriceObservationInternal({
          instrumentId,
          tradeDate: this.getTodayIso(),
          observedAt: nowIso,
          firstAvailableAt: nowIso,
          priceScaled,
          prevCloseScaled: null,
          currency: asset.currency,
          priceUnit: asset.priceUnit,
          priceType: 'manual',
          source: 'manual_override',
          isStale: false,
          isManual: true
        })
      }

      return mapQuoteRow(
        this.engine.get<QuoteRow>('SELECT * FROM quotes_cache WHERE asset_id = ?', assetId)!
      )
    })
  }

  public clearManualQuoteOverride(assetId: string): QuoteCacheRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<QuoteRow>(
        'SELECT * FROM quotes_cache WHERE asset_id = ?',
        assetId
      )
      if (!existing) {
        throw new DbEngineError('NOT_FOUND', `Quote cache record not found: ${assetId}`)
      }
      const nowIso = this.nowProvider().toISOString()
      this.engine.run(
        `UPDATE quotes_cache
         SET manual_override_price_scaled = NULL, manual_override_at = NULL
         WHERE asset_id = ?`,
        assetId
      )
      this.appendAssetManualPriceHistory(
        assetId,
        {
          at: nowIso,
          effectiveDate: this.toMarketCalendarDate(nowIso),
          priceScaled: null,
          kind: 'override'
        },
        existing
      )
      return mapQuoteRow(
        this.engine.get<QuoteRow>('SELECT * FROM quotes_cache WHERE asset_id = ?', assetId)!
      )
    })
  }

  public getFxRates(): FxRateRecord[] {
    return this.engine
      .all<FxRow>('SELECT * FROM fx_rates ORDER BY pair ASC')
      .map(mapFxRow)
  }

  public saveFxBatch(rates: readonly FxRateRecord[], recordHistoryDate?: string): FxRateRecord[] {
    if (rates.length === 0) return []
    return runAtomicWrite(this.engine, this.writeGate, () => {
      // Hardening: Only accept FX updates with quoteAt >= existing; write fx_history ONLY when accepted!
      const selectExisting = this.engine.prepare(
        'SELECT quote_at, source FROM fx_rates WHERE pair = ?'
      )
      const upsertFx = this.engine.prepare(
        `INSERT INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(pair) DO UPDATE SET
           rate_micros = excluded.rate_micros,
           quote_at = excluded.quote_at,
           fetched_at = excluded.fetched_at,
           source = excluded.source`
      )
      const upsertHist = this.engine.prepare(
        `INSERT INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(pair, rate_date) DO UPDATE SET
           rate_micros = excluded.rate_micros,
           source = excluded.source,
           observed_at = excluded.observed_at,
           first_available_at = CASE
             WHEN fx_history.rate_micros = excluded.rate_micros
               THEN COALESCE(fx_history.first_available_at, excluded.first_available_at)
             ELSE excluded.first_available_at
           END,
           is_manual = excluded.is_manual`
      )
      const histDate = recordHistoryDate ?? this.getTodayIso()

      for (const fx of rates) {
        const existing = selectExisting.get(fx.pair) as
          | { quote_at: string; source: string }
          | undefined
        if (
          existing &&
          !(existing.source === 'manual' && fx.source !== 'manual') &&
          compareIsoTimestamps(fx.quoteAt, existing.quote_at) < 0
        ) {
          continue
        }

        upsertFx.run(
          fx.pair,
          fx.rateMicros,
          fx.quoteAt,
          fx.fetchedAt,
          fx.source,
          fx.manualOverrideMicros
        )
        upsertHist.run(
          fx.pair,
          histDate,
          fx.rateMicros,
          fx.source,
          fx.quoteAt,
          fx.fetchedAt,
          fx.source === 'manual' ? 1 : 0
        )
      }
      return this.getFxRates()
    })
  }

  public setManualFxOverride(pair: string, rateMicros: number | null): FxRateRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<FxRow>('SELECT * FROM fx_rates WHERE pair = ?', pair)
      const nowIso = this.nowProvider().toISOString()
      if (existing) {
        this.engine.run(
          'UPDATE fx_rates SET manual_override_micros = ? WHERE pair = ?',
          rateMicros,
          pair
        )
      } else {
        if (rateMicros === null) {
          throw new DbEngineError('NOT_FOUND', `FX pair not found to clear override: ${pair}`)
        }
        this.engine.run(
          `INSERT INTO fx_rates (pair, rate_micros, quote_at, fetched_at, source, manual_override_micros)
           VALUES (?, ?, ?, ?, 'manual', ?)`,
          pair,
          rateMicros,
          nowIso,
          nowIso,
          rateMicros
        )
      }

      if (rateMicros !== null && rateMicros > 0) {
        const histDate = this.getTodayIso()
        this.engine.run(
          `INSERT INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
           VALUES (?, ?, ?, 'manual_override', ?, ?, 1)
           ON CONFLICT(pair, rate_date) DO UPDATE SET
             rate_micros = excluded.rate_micros,
             source = excluded.source,
             observed_at = excluded.observed_at,
             first_available_at = CASE
               WHEN fx_history.rate_micros = excluded.rate_micros
                 THEN COALESCE(fx_history.first_available_at, excluded.first_available_at)
               ELSE excluded.first_available_at
             END,
             is_manual = 1`,
          pair,
          histDate,
          rateMicros,
          nowIso,
          nowIso
        )
      }

      return mapFxRow(this.engine.get<FxRow>('SELECT * FROM fx_rates WHERE pair = ?', pair)!)
    })
  }

  // -------------------------------------------------------------------------
  // 7. CSV Import Deduplication & Atomic Batch Commit (delegated to portfolioImportHelpers)
  // -------------------------------------------------------------------------

  public getExistingCsvDedupeSets(): {
    existingExternalKeys: Set<string>
    reversedExternalKeys: Set<string>
    existingFingerprints: Set<string>
  } {
    return getExistingCsvDedupeSetsHelper(this.engine)
  }

  public commitCsvImport(input: CsvCommitImportInput): {
    importedCount: number
    skippedCount: number
    createdAccountIds?: string[]
    createdAssetIds?: string[]
  } {
    return commitCsvImportHelper(this.getImportDeps(), input)
  }

  // -------------------------------------------------------------------------
  // 8. Schema v3: Shared Instruments, Forward Price/FX Observations & Historical FX
  // -------------------------------------------------------------------------

  public listInstruments(): InstrumentRecord[] {
    return this.engine
      .all<InstrumentRow>('SELECT * FROM instruments ORDER BY market ASC, symbol ASC, id ASC')
      .map(mapInstrumentRow)
  }

  public listPriceObservations(input: {
    instrumentId: string
    fromDate?: string
    toDate?: string
    limit?: number
  }): PriceObservationRecord[] {
    const clauses: string[] = ['instrument_id = ?']
    const params: Array<string | number> = [input.instrumentId]
    if (input.fromDate) {
      clauses.push('trade_date >= ?')
      params.push(input.fromDate)
    }
    if (input.toDate) {
      clauses.push('trade_date <= ?')
      params.push(input.toDate)
    }
    const limit = Math.max(1, Math.min(5000, input.limit ?? 500))
    const rows = this.engine.all<PriceObservationRow>(
      `SELECT * FROM price_observations
       WHERE ${clauses.join(' AND ')}
       ORDER BY trade_date DESC, observed_at DESC, id DESC${input.toDate ? '' : '\n       LIMIT ?'}`,
      ...(input.toDate ? params : [...params, limit])
    )
    const mapped = rows.map(mapPriceObservationRow)
    if (!input.toDate) {
      return mapped
    }
    const cutoffDate = input.toDate
    return mapped
      .filter(
        (obs) => !obs.firstAvailableAt || this.toMarketCalendarDate(obs.firstAvailableAt) <= cutoffDate
      )
      .slice(0, limit)
  }

  private ensureInstrumentForAssetInternal(asset: {
    market: Market
    symbol: string
    name: string
    currency: CurrencyCode
    priceUnit: PriceUnit
    assetClass: AssetClass
  }): InstrumentRecord {
    const canonicalKey = buildInstrumentCanonicalKey(
      asset.market,
      asset.symbol,
      asset.currency,
      asset.priceUnit
    )
    const existing = this.engine.get<InstrumentRow>(
      'SELECT * FROM instruments WHERE canonical_key = ?',
      canonicalKey
    )
    if (existing) {
      return mapInstrumentRow(existing)
    }

    const nowIso = this.nowProvider().toISOString()
    const id = this.idGenerator()
    const normalizedSymbol =
      normalizeInstrumentSymbol(asset.market, asset.symbol) || asset.symbol.trim().toUpperCase()
    this.engine.run(
      `INSERT INTO instruments (
        id, canonical_key, market, symbol, name, currency, price_unit, asset_class, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      canonicalKey,
      asset.market,
      normalizedSymbol,
      asset.name,
      asset.currency,
      asset.priceUnit,
      asset.assetClass,
      nowIso,
      nowIso
    )
    return mapInstrumentRow(
      this.engine.get<InstrumentRow>('SELECT * FROM instruments WHERE id = ?', id)!
    )
  }

  public ensureInstrumentForAsset(asset: {
    market: Market
    symbol: string
    name: string
    currency: CurrencyCode
    priceUnit: PriceUnit
    assetClass: AssetClass
  }): InstrumentRecord {
    return runAtomicWrite(this.engine, this.writeGate, () =>
      this.ensureInstrumentForAssetInternal(asset)
    )
  }

  private recordPriceObservationInternal(input: {
    instrumentId: string
    tradeDate: string
    observedAt: string
    firstAvailableAt?: string
    priceScaled: number
    prevCloseScaled?: number | null
    currency: CurrencyCode
    priceUnit: PriceUnit
    priceType: PriceObservationType
    source: string
    isStale?: boolean
    isManual?: boolean
  }): PriceObservationRecord {
    if (!Number.isSafeInteger(input.priceScaled) || input.priceScaled <= 0) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        `priceScaled must be a positive safe integer, got ${String(input.priceScaled)}`
      )
    }
    const prevCloseScaled =
      input.prevCloseScaled != null &&
      Number.isSafeInteger(input.prevCloseScaled) &&
      input.prevCloseScaled > 0
        ? input.prevCloseScaled
        : null
    const nowIso = this.nowProvider().toISOString()
    const firstAvailableAt = input.firstAvailableAt ?? input.observedAt
    const isStale = input.isStale ? 1 : 0
    const isManual = (input.isManual ?? input.priceType === 'manual') ? 1 : 0

    const existing = this.engine.get<PriceObservationRow>(
      `SELECT * FROM price_observations
       WHERE instrument_id = ? AND trade_date = ? AND price_type = ?`,
      input.instrumentId,
      input.tradeDate,
      input.priceType
    )

    if (existing) {
      const shouldUpdate =
        isManual === 1 || compareIsoTimestamps(input.observedAt, existing.observed_at) >= 0
      if (!shouldUpdate) {
        return mapPriceObservationRow(existing)
      }
      const priceChanged = existing.price_scaled !== input.priceScaled
      // Never backdate a newly changed price to an earlier intraday visibility timestamp;
      // only preserve the earliest first_available_at when the price value itself is unchanged.
      const effectiveFirstAvailable = priceChanged
        ? compareIsoTimestamps(firstAvailableAt, existing.first_available_at) >= 0
          ? firstAvailableAt
          : existing.first_available_at
        : compareIsoTimestamps(firstAvailableAt, existing.first_available_at) < 0
          ? firstAvailableAt
          : existing.first_available_at
      this.engine.run(
        `UPDATE price_observations
         SET observed_at = ?,
             first_available_at = ?,
             price_scaled = ?,
             prev_close_scaled = ?,
             currency = ?,
             price_unit = ?,
             source = ?,
             is_stale = ?,
             is_manual = ?
         WHERE id = ?`,
        input.observedAt,
        effectiveFirstAvailable,
        input.priceScaled,
        prevCloseScaled,
        input.currency,
        input.priceUnit,
        input.source,
        isStale,
        isManual,
        existing.id
      )
      return mapPriceObservationRow(
        this.engine.get<PriceObservationRow>(
          'SELECT * FROM price_observations WHERE id = ?',
          existing.id
        )!
      )
    }

    const id = this.idGenerator()
    this.engine.run(
      `INSERT INTO price_observations (
        id, instrument_id, trade_date, observed_at, first_available_at,
        price_scaled, prev_close_scaled, currency, price_unit, price_type,
        source, is_stale, is_manual, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.instrumentId,
      input.tradeDate,
      input.observedAt,
      firstAvailableAt,
      input.priceScaled,
      prevCloseScaled,
      input.currency,
      input.priceUnit,
      input.priceType,
      input.source,
      isStale,
      isManual,
      nowIso
    )
    return mapPriceObservationRow(
      this.engine.get<PriceObservationRow>('SELECT * FROM price_observations WHERE id = ?', id)!
    )
  }

  public recordPriceObservation(input: {
    instrumentId: string
    tradeDate: string
    observedAt: string
    firstAvailableAt?: string
    priceScaled: number
    prevCloseScaled?: number | null
    currency: CurrencyCode
    priceUnit: PriceUnit
    priceType: PriceObservationType
    source: string
    isStale?: boolean
    isManual?: boolean
  }): PriceObservationRecord {
    return runAtomicWrite(this.engine, this.writeGate, () =>
      this.recordPriceObservationInternal(input)
    )
  }

  public lookupHistoricalFxRate(
    currency: CurrencyCode,
    eventDate: string,
    baseCurrency?: CurrencyCode
  ): { rateMicros: number; rateDate: string; source: string } | null {
    const targetBase = baseCurrency ?? this.getBaseCurrency()
    if (currency === targetBase) {
      return {
        rateMicros: FX_SCALE,
        rateDate: eventDate,
        source: 'base_currency'
      }
    }

    const directPair = `${currency}/${targetBase}`
    const inversePair = `${targetBase}/${currency}`

    const directRows = this.engine.all<{
      rate_micros: number
      rate_date: string
      source: string
      first_available_at: string | null
    }>(
      `SELECT rate_micros, rate_date, source, first_available_at
       FROM fx_history
       WHERE pair = ? AND rate_date <= ?
       ORDER BY rate_date DESC, first_available_at DESC`,
      directPair,
      eventDate
    )
    const direct = directRows.find(
      (r) =>
        r.rate_micros > 0 &&
        (!r.first_available_at || this.toMarketCalendarDate(r.first_available_at) <= eventDate)
    )

    const inverseRows = this.engine.all<{
      rate_micros: number
      rate_date: string
      source: string
      first_available_at: string | null
    }>(
      `SELECT rate_micros, rate_date, source, first_available_at
       FROM fx_history
       WHERE pair = ? AND rate_date <= ?
       ORDER BY rate_date DESC, first_available_at DESC`,
      inversePair,
      eventDate
    )
    const inverse = inverseRows.find(
      (r) =>
        r.rate_micros > 0 &&
        (!r.first_available_at || this.toMarketCalendarDate(r.first_available_at) <= eventDate)
    )

    if (direct && direct.rate_micros > 0 && (!inverse || direct.rate_date >= inverse.rate_date)) {
      return {
        rateMicros: direct.rate_micros,
        rateDate: direct.rate_date,
        source: direct.source
      }
    }

    if (inverse && inverse.rate_micros > 0) {
      const inverted = mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(inverse.rate_micros))
      if (inverted > 0n) {
        return {
          rateMicros: toSafeNumber(inverted, 'inverseHistoricalFxMicros'),
          rateDate: inverse.rate_date,
          source: `${inverse.source}:inverse`
        }
      }
    }

    // Try historical cross-currency triangulation strictly from fx_history <= eventDate
    const histAll = this.loadHistoricalFxForDate(eventDate)
    const crossMicros = resolveFxRateMicros(currency, targetBase, histAll.fxRateMap)
    if (crossMicros !== null && crossMicros > 0) {
      return {
        rateMicros: crossMicros,
        rateDate: eventDate,
        source: 'fx_history:cross'
      }
    }

    // NEVER fabricate 1:1 or fall back to today's spot fx_rates when fx_history has no record <= eventDate!
    return null
  }

  // -------------------------------------------------------------------------
  // 9. Schema v3: Import Rules CRUD (delegated to portfolioImportHelpers)
  // -------------------------------------------------------------------------

  public listImportRules(): ImportRuleRecord[] {
    return listImportRulesHelper(this.engine)
  }

  public createImportRule(input: CreateImportRuleInput): ImportRuleRecord {
    return createImportRuleHelper(this.getImportDeps(), input)
  }

  public updateImportRule(input: UpdateImportRuleInput): ImportRuleRecord {
    return updateImportRuleHelper(this.getImportDeps(), input)
  }

  public deleteImportRule(ruleId: string): { deleted: boolean } {
    return deleteImportRuleHelper(this.getImportDeps(), ruleId)
  }

  // -------------------------------------------------------------------------
  // 10. Schema v3: Quick Monthly Check-in (delegated to portfolioCheckinHelpers)
  // -------------------------------------------------------------------------

  public getQuickCheckinDraft(asOfDate: string): QuickCheckinDraft {
    return getQuickCheckinDraftHelper(this.getCheckinDeps(), asOfDate)
  }

  public commitQuickCheckinBatch(input: QuickCheckinCommitInput): QuickCheckinCommitResult {
    return commitQuickCheckinBatchHelper(this.getCheckinDeps(), input)
  }

  // -------------------------------------------------------------------------
  // 11. Schema v4: Benchmarks & Visual Analytics Workbench (delegated to portfolioAnalyticsHelpers)
  // -------------------------------------------------------------------------

  public listBenchmarks(input?: ListBenchmarksInput): BenchmarkDefinitionRecord[] {
    return listBenchmarksHelper(this.engine, input)
  }

  public getBenchmarkPulse(locale: AppLocale = getAppLocale()): BenchmarkPulseItem[] {
    return queryBenchmarkPulse(
      {
        engine: this.engine,
        listBenchmarks: (opts) => this.listBenchmarks(opts),
        nowProvider: this.nowProvider,
        localizeBenchmark
      },
      locale
    )
  }

  public getBenchmarkPointsMapForRegime(options?: {
    toDate?: string
    limitPerBenchmark?: number
  }): Map<string, Array<{ date: string; valueScaled: number }>> {
    return queryBenchmarkPointsMapForRegime(
      {
        listBenchmarks: (opts) => this.listBenchmarks(opts),
        loadBenchmarkPoints: (benchmarkId, fromDate, toDate) =>
          loadBenchmarkPointsHelper(this.engine, benchmarkId, fromDate, toDate)
      },
      options
    )
  }

  public createBlendBenchmark(input: CreateBlendBenchmarkInput): BenchmarkDefinitionRecord {
    return createBlendBenchmarkHelper(this.getAnalyticsDeps(), input)
  }

  public deleteBenchmark(benchmarkId: string): { deleted: boolean } {
    return deleteBenchmarkHelper(this.getAnalyticsDeps(), benchmarkId)
  }

  public importBenchmarkPoints(input: ImportBenchmarkPointsInput): ImportBenchmarkPointsResult {
    return importBenchmarkPointsHelper(this.getAnalyticsDeps(), input)
  }

  public saveBenchmarkPointsBatch(points: readonly BenchmarkPointRecord[]): { savedCount: number } {
    return saveBenchmarkPointsBatchHelper(this.getAnalyticsDeps(), points)
  }

  public getBenchmarkComparison(
    input: GetBenchmarkComparisonInput & { groupId?: string | null }
  ): BenchmarkComparisonResult {
    return getBenchmarkComparisonHelper(this.getAnalyticsDeps(), input)
  }

  public getBuyAndHoldComparison(
    input?: GetBuyAndHoldInput & { groupId?: string | null }
  ): BuyAndHoldComparisonResult {
    return getBuyAndHoldComparisonHelper(this.getAnalyticsDeps(), input)
  }

  public getHeatmapAndRisk(
    input?: GetHeatmapAndRiskInput & { groupId?: string | null }
  ): HeatmapAndRiskResult {
    return getHeatmapAndRiskHelper(this.getAnalyticsDeps(), input)
  }

  public getHoldingContributions(
    input?: GetHoldingContributionsInput & { groupId?: string | null }
  ): HoldingContributionResult {
    return getHoldingContributionsHelper(this.getAnalyticsDeps(), input)
  }

  public getSankeyAndXray(
    input?: GetSankeyAndXrayInput & { groupId?: string | null }
  ): SankeyAndXrayResult {
    return getSankeyAndXrayHelper(this.getAnalyticsDeps(), input)
  }

  public getAssetReviewDrawer(input: GetAssetReviewInput): AssetReviewDrawerData {
    return getAssetReviewDrawerHelper(this.getAnalyticsDeps(), input)
  }

  // -------------------------------------------------------------------------
  // 10. Schema v5: Income Calendar, Announcements & Dividend Tax Adjustments
  // -------------------------------------------------------------------------

  public getIncomeCalendar(input?: GetIncomeCalendarInput): IncomeCalendarResult {
    const baseCurrency = this.getBaseCurrency()
    const asOfDate = input?.asOfDate ?? this.getTodayIso()
    const scope: ViewScope = input?.scope ?? 'investment'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const target: ScopeFilter = { scope, groupScopeKey }

    const data = this.loadAllLedgerData()
    const accountsById = new Map(data.accounts.map((a) => [a.id, a]))

    const allPositions = computeAssetPositions(
      data.assets,
      data.events,
      data.positionEntries,
      data.calibrationEntries,
      data.quotes,
      data.fxRateMap,
      baseCurrency,
      { accounts: data.accounts, cashEntries: data.cashEntries, asOfDate }
    )

    const scopedAssets = data.assets.filter((asset) => {
      const acc = accountsById.get(asset.accountId)
      const includeInInv = effectiveAssetIncludeInInvestment(asset)
      const groupId = effectiveAssetGroupId(asset, acc)
      return isInScope(includeInInv, groupId, target)
    })
    const scopedAssetIds = new Set(scopedAssets.map((a) => a.id))

    const scopedPositions = allPositions.filter((pos) => scopedAssetIds.has(pos.assetId))
    const scopedPositionEntries = data.positionEntries.filter((pe) => scopedAssetIds.has(pe.assetId))
    const scopedCashEntries = data.cashEntries.filter((ce) =>
      isInScope(ce.includeInInvestmentSnapshot, ce.groupIdSnapshot, target)
    )

    const announcements = this.engine
      .all<IncomeAnnouncementRow>(
        'SELECT * FROM income_announcements ORDER BY pay_date ASC, created_at ASC'
      )
      .map(mapIncomeAnnouncementRow)
      .filter((ann) => scopedAssetIds.has(ann.assetId))

    return computeIncomeCalendar({
      asOfDate,
      baseCurrency,
      assets: scopedAssets,
      positions: scopedPositions,
      events: data.events,
      positionEntries: scopedPositionEntries,
      cashEntries: scopedCashEntries,
      announcements,
      fxMap: data.fxRateMap,
      forecastTaxBpsByAssetId: input?.forecastTaxBpsByAssetId,
      defaultTaxPreset: input?.defaultTaxPreset,
      customTaxRateBps: input?.customTaxRateBps
    })
  }

  public createIncomeAnnouncement(input: CreateIncomeAnnouncementInput): IncomeAnnouncementRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const asset = this.getAssetById(input.assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      }
      if (!Number.isSafeInteger(input.estimatedTotalGrossMinor) || input.estimatedTotalGrossMinor <= 0) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Income announcement requires positive estimatedTotalGrossMinor'
        )
      }
      if (
        input.perUnitGrossScaled !== undefined &&
        input.perUnitGrossScaled !== null &&
        (!Number.isSafeInteger(input.perUnitGrossScaled) || input.perUnitGrossScaled <= 0)
      ) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Income announcement perUnitGrossScaled must be a positive integer when provided'
        )
      }

      const id = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()
      const instrumentId = input.instrumentId ?? asset.instrumentId ?? null
      const source = input.source?.trim() || 'manual'

      this.engine.run(
        `INSERT INTO income_announcements (
          id, asset_id, instrument_id, kind, ex_date, pay_date,
          per_unit_gross_scaled, estimated_total_gross_minor, currency,
          is_special, source, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        asset.id,
        instrumentId,
        input.kind,
        input.exDate ?? null,
        input.payDate,
        input.perUnitGrossScaled ?? null,
        input.estimatedTotalGrossMinor,
        input.currency,
        input.isSpecial ? 1 : 0,
        source,
        input.note ?? null,
        nowIso
      )

      return mapIncomeAnnouncementRow(
        this.engine.get<IncomeAnnouncementRow>('SELECT * FROM income_announcements WHERE id = ?', id)!
      )
    })
  }

  public deleteIncomeAnnouncement(id: string): { deleted: boolean } {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM income_announcements WHERE id = ?', id)
      return { deleted: Number(res.changes ?? 0) > 0 }
    })
  }

  public recordDividendTaxAdjustment(input: RecordTaxAdjustmentInput): LedgerEventWithEntries {
    try {
      return runAtomicWrite(this.engine, this.writeGate, () => {
        const origRow = this.engine.get<LedgerEventRow>(
          'SELECT * FROM ledger_events WHERE id = ?',
          input.originalDividendEventId
        )
        if (!origRow) {
          throw new DbEngineError(
            'NOT_FOUND',
            `Original dividend event not found: ${input.originalDividendEventId}`
          )
        }
        const originalEvent = mapEventRow(origRow)
        if (originalEvent.eventType !== 'DIVIDEND' && originalEvent.eventType !== 'DRIP') {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Tax adjustment can only link to an active DIVIDEND or DRIP event, got ${originalEvent.eventType}`
          )
        }

        const reversedRow = this.engine.get<{ id: string }>(
          `SELECT id FROM ledger_events
           WHERE event_type = 'REVERSAL' AND reverses_event_id = ?
           LIMIT 1`,
          originalEvent.id
        )
        if (reversedRow) {
          throw new DbEngineError(
            'CONFLICT',
            `Original dividend event "${originalEvent.id}" has already been reversed`
          )
        }

        const linkedCashAccount = this.getAccountById(input.linkedCashAccountId)
        if (!linkedCashAccount) {
          throw new DbEngineError(
            'NOT_FOUND',
            `Linked cash account not found: ${input.linkedCashAccountId}`
          )
        }

        const origPosRow = this.engine.get<PositionEntryRow>(
          'SELECT * FROM position_entries WHERE event_id = ? LIMIT 1',
          originalEvent.id
        )
        const originalPositionEntry = origPosRow ? mapPositionEntryRow(origPosRow) : null

        const baseCurrency = this.getBaseCurrency()
        const seqInDay = this.nextSeqInDay(input.eventDate)
        const nowIso = this.nowProvider().toISOString()

        const plan = buildTaxAdjustmentPlan({
          input,
          originalEvent,
          originalPositionEntry,
          linkedCashAccount,
          baseCurrency,
          seqInDay,
          idGenerator: this.idGenerator,
          nowIso
        })

        this.persistWritePlan(plan)
        this.markSnapshotsDirtyFrom(input.eventDate)
        this.bumpDbLedgerGeneration()

        return {
          event: plan.events[0],
          positionEntries: plan.positionEntries,
          cashEntries: plan.cashEntries,
          cashCheckpoints: plan.cashCheckpoints,
          calibrationEntries: plan.calibrationEntries,
          journal: plan.journal
        }
      })
    } catch (err) {
      if (err instanceof DbEngineError) throw err
      if (err instanceof LedgerEngineError) {
        throw new DbEngineError(err.code, err.message, err)
      }
      if (err instanceof MoneyMathError) {
        throw new DbEngineError(
          err.code === 'OVERSELL_ERROR' ? 'OVERSELL_ERROR' : 'VALIDATION_ERROR',
          err.message,
          err
        )
      }
      throw err
    }
  }

  // -------------------------------------------------------------------------
  // 11. Schema v5: Multi-Dimensional Taxonomy, Free Tags & Rebalance (delegated)
  // -------------------------------------------------------------------------

  public listTaxonomy(): TaxonomyOverviewResult {
    return listTaxonomyHelper(this.engine)
  }

  public createTaxonomyDimension(input: CreateTaxonomyDimensionInput): TaxonomyDimensionRecord {
    return createTaxonomyDimensionHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  public createTaxonomyNode(input: CreateTaxonomyNodeInput): TaxonomyNodeRecord {
    return createTaxonomyNodeHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  public setAssetTaxonomyAssignments(
    input: SetAssetTaxonomyAssignmentsInput
  ): AssetTaxonomyAssignmentRecord[] {
    return setAssetTaxonomyAssignmentsHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  public getTaxonomyBreakdown(input: GetTaxonomyBreakdownInput): TaxonomyBreakdownResult {
    return getTaxonomyBreakdownHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  public simulateTaxonomyRebalance(input: TaxonomyRebalanceInput): TaxonomyRebalanceResult {
    return simulateTaxonomyRebalanceHelper(this.getRebalanceTaxonomyDeps(), input)
  }

  // -------------------------------------------------------------------------
  // 12. Schema v5: Watchlist (Strictly Isolated from Holdings & Net Worth!)
  // -------------------------------------------------------------------------

  public listWatchlist(): WatchlistItemRecord[] {
    return this.engine
      .all<WatchlistItemRow>('SELECT * FROM watchlist_items ORDER BY created_at DESC, id ASC')
      .map(mapWatchlistItemRow)
  }

  public addWatchlistItem(input: CreateWatchlistItemInput): WatchlistItemRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const symbol = input.symbol.trim().toUpperCase()
      const name = input.name.trim()
      if (!symbol || !name) {
        throw new DbEngineError('VALIDATION_ERROR', 'Watchlist symbol and name are required')
      }

      const dup = this.engine.get<{ id: string }>(
        'SELECT id FROM watchlist_items WHERE market = ? AND symbol = ? AND currency = ?',
        input.market,
        symbol,
        input.currency
      )
      if (dup) {
        throw new DbEngineError(
          'CONFLICT',
          `Watchlist item "${input.market}:${symbol}:${input.currency}" already exists`
        )
      }

      // Link shared instrument WITHOUT creating any `assets` row!
      const instrumentId =
        input.instrumentId ??
        this.ensureInstrumentForAssetInternal({
          market: input.market,
          symbol,
          name,
          currency: input.currency,
          priceUnit: input.priceUnit,
          assetClass: input.assetClass
        }).id

      const id = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()

      this.engine.run(
        `INSERT INTO watchlist_items (
          id, instrument_id, market, symbol, name, currency, price_unit, asset_class,
          target_buy_price_scaled, drawdown_from_high_bps, high_52w_price_scaled,
          thesis_note, strategy_tag, latest_price_scaled, latest_quote_at,
          alert_rule_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
        id,
        instrumentId,
        input.market,
        symbol,
        name,
        input.currency,
        input.priceUnit,
        input.assetClass,
        input.targetBuyPriceScaled ?? null,
        input.drawdownFromHighBps ?? null,
        input.high52wPriceScaled ?? null,
        input.thesisNote ?? null,
        input.strategyTag ?? null,
        nowIso,
        nowIso
      )

      return mapWatchlistItemRow(
        this.engine.get<WatchlistItemRow>('SELECT * FROM watchlist_items WHERE id = ?', id)!
      )
    })
  }

  public updateWatchlistItem(input: UpdateWatchlistItemInput): WatchlistItemRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<WatchlistItemRow>(
        'SELECT * FROM watchlist_items WHERE id = ?',
        input.id
      )
      if (!existing) {
        throw new DbEngineError('NOT_FOUND', `Watchlist item not found: ${input.id}`)
      }

      const nowIso = this.nowProvider().toISOString()
      const nextQuoteFetchedAt =
        input.latestPriceScaled !== undefined || input.latestQuoteAt !== undefined
          ? nowIso
          : (existing.latest_quote_fetched_at ?? null)
      this.engine.run(
        `UPDATE watchlist_items
         SET name = ?,
             target_buy_price_scaled = ?,
             drawdown_from_high_bps = ?,
             high_52w_price_scaled = ?,
             thesis_note = ?,
             strategy_tag = ?,
             latest_price_scaled = ?,
             latest_quote_at = ?,
             latest_quote_fetched_at = ?,
             alert_rule_id = ?,
             updated_at = ?
         WHERE id = ?`,
        input.name !== undefined ? input.name.trim() : existing.name,
        input.targetBuyPriceScaled !== undefined
          ? input.targetBuyPriceScaled
          : existing.target_buy_price_scaled,
        input.drawdownFromHighBps !== undefined
          ? input.drawdownFromHighBps
          : existing.drawdown_from_high_bps,
        input.high52wPriceScaled !== undefined
          ? input.high52wPriceScaled
          : existing.high_52w_price_scaled,
        input.thesisNote !== undefined ? input.thesisNote : existing.thesis_note,
        input.strategyTag !== undefined ? input.strategyTag : existing.strategy_tag,
        input.latestPriceScaled !== undefined
          ? input.latestPriceScaled
          : existing.latest_price_scaled,
        input.latestQuoteAt !== undefined ? input.latestQuoteAt : existing.latest_quote_at,
        nextQuoteFetchedAt,
        input.alertRuleId !== undefined ? input.alertRuleId : existing.alert_rule_id,
        nowIso,
        existing.id
      )

      return mapWatchlistItemRow(
        this.engine.get<WatchlistItemRow>('SELECT * FROM watchlist_items WHERE id = ?', existing.id)!
      )
    })
  }

  public removeWatchlistItem(id: string): { deleted: boolean } {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM watchlist_items WHERE id = ?', id)
      return { deleted: Number(res.changes ?? 0) > 0 }
    })
  }

  public saveWatchlistQuotesBatch(
    updates: ReadonlyArray<{
      itemId: string
      instrumentId: string | null
      priceScaled: number
      quoteAt: string
      fetchedAt?: string
      source: string
    }>
  ): { updatedCount: number; triggeredCount: number; items: WatchlistItemRecord[] } {
    if (updates.length === 0) {
      return { updatedCount: 0, triggeredCount: 0, items: [] }
    }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const updateStmt = this.engine.prepare(
        `UPDATE watchlist_items
         SET latest_price_scaled = ?, latest_quote_at = ?, latest_quote_fetched_at = ?, latest_quote_source = ?, updated_at = ?
         WHERE id = ?`
      )
      const selectStmt = this.engine.prepare('SELECT * FROM watchlist_items WHERE id = ?')

      const updatedItems: WatchlistItemRecord[] = []
      let triggeredCount = 0

      for (const u of updates) {
        if (!Number.isSafeInteger(u.priceScaled) || u.priceScaled <= 0) continue
        const existing = selectStmt.get(u.itemId) as WatchlistItemRow | undefined
        if (!existing) continue
        if (
          existing.latest_quote_at &&
          compareIsoTimestamps(existing.latest_quote_at, u.quoteAt) > 0
        ) {
          // Reject stale/older incoming quote so out-of-order responses never regress latest_price_scaled (P1-08)
          continue
        }
        const fetchedIso = u.fetchedAt ?? nowIso
        const sourceVal = typeof u.source === 'string' && u.source.trim().length > 0 ? u.source.trim() : null
        const res = updateStmt.run(u.priceScaled, u.quoteAt, fetchedIso, sourceVal, nowIso, u.itemId)
        if (Number(res.changes ?? 0) > 0) {
          const row = selectStmt.get(u.itemId) as WatchlistItemRow | undefined
          if (row) {
            const mapped = mapWatchlistItemRow(row)
            updatedItems.push(mapped)
            if (mapped.triggerStatus !== 'watching') {
              triggeredCount += 1
            }
          }
        }
      }

      return {
        updatedCount: updatedItems.length,
        triggeredCount,
        items: updatedItems
      }
    })
  }

  // -------------------------------------------------------------------------
  // 13. Schema v5: Fund Quarterly Disclosures & Single-Layer Look-Through
  // -------------------------------------------------------------------------

  public listFundDisclosures(input?: ListFundDisclosuresInput): FundDisclosureRecord[] {
    const rows = this.engine
      .all<FundDisclosureRow>(
        'SELECT * FROM fund_disclosures ORDER BY disclosed_at DESC, report_period DESC, created_at DESC'
      )
      .map(mapFundDisclosureRow)

    return rows.filter((d) => {
      if (input?.instrumentId && d.instrumentId !== input.instrumentId) {
        return false
      }
      if (input?.fundSymbol) {
        const wantKey = normalizeUnderlyingKey(input.fundSymbol)
        const gotKey = normalizeUnderlyingKey(d.fundSymbol)
        if (wantKey !== gotKey && d.fundSymbol.toUpperCase() !== input.fundSymbol.trim().toUpperCase()) {
          return false
        }
      }
      return true
    })
  }

  public importFundDisclosure(input: ImportFundDisclosureInput): FundDisclosureRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const fundSymbol = input.fundSymbol.trim().toUpperCase()
      const fundName = input.fundName.trim()
      const reportPeriod = input.reportPeriod.trim()
      const disclosedAt = input.disclosedAt.trim()
      if (!fundSymbol || !fundName || !reportPeriod || !disclosedAt) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'fundSymbol, fundName, reportPeriod, and disclosedAt are required'
        )
      }

      let holdings: FundDisclosureHolding[] = []
      let templateVersion = input.templateVersion?.trim() || 'standard-v1'
      let coverageBps = 0

      if (input.rawCsvText && input.rawCsvText.trim().length > 0) {
        const parsed = parseFundDisclosureCsv(input.rawCsvText)
        if (parsed.errors.length > 0) {
          throw new DbEngineError('VALIDATION_ERROR', parsed.errors.join('; '))
        }
        holdings = parsed.holdings
        coverageBps = parsed.coverageBps
        if (!input.templateVersion) {
          templateVersion = parsed.templateVersion
        }
      } else if (Array.isArray(input.holdings)) {
        holdings = input.holdings.map((h, idx) => ({
          rank: Number.isSafeInteger(h.rank) && h.rank > 0 ? h.rank : idx + 1,
          underlyingSymbol: h.underlyingSymbol.trim(),
          underlyingName: h.underlyingName.trim() || h.underlyingSymbol.trim(),
          market: h.market ?? null,
          weightBps: Math.trunc(h.weightBps)
        }))
        for (const h of holdings) {
          if (!h.underlyingSymbol || !Number.isSafeInteger(h.weightBps) || h.weightBps <= 0) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `Invalid holding entry for "${h.underlyingSymbol}" (weightBps=${h.weightBps})`
            )
          }
        }
        coverageBps = holdings.reduce((acc, h) => acc + h.weightBps, 0)
      }

      if (holdings.length === 0) {
        throw new DbEngineError('VALIDATION_ERROR', 'Fund disclosure requires at least one holding')
      }
      if (coverageBps < 0 || coverageBps > BPS_SCALE) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          `Fund disclosure coverage (${coverageBps} bps) exceeds 10000 bps`
        )
      }

      const weightDenominator: FundWeightDenominator = input.weightDenominator ?? 'nav'
      const sourceName = input.sourceName?.trim() || (input.rawCsvText ? 'csv_import' : 'manual')
      const nowIso = this.nowProvider().toISOString()

      const existing = this.engine.get<FundDisclosureRow>(
        'SELECT * FROM fund_disclosures WHERE fund_symbol = ? AND report_period = ?',
        fundSymbol,
        reportPeriod
      )

      const id = existing?.id ?? this.idGenerator()
      this.engine.run(
        `INSERT INTO fund_disclosures (
          id, instrument_id, fund_symbol, fund_name, report_period, disclosed_at,
          template_version, weight_denominator, coverage_bps, source_url, source_name,
          holdings_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(fund_symbol, report_period) DO UPDATE SET
          instrument_id = COALESCE(excluded.instrument_id, fund_disclosures.instrument_id),
          fund_name = excluded.fund_name,
          disclosed_at = excluded.disclosed_at,
          template_version = excluded.template_version,
          weight_denominator = excluded.weight_denominator,
          coverage_bps = excluded.coverage_bps,
          source_url = excluded.source_url,
          source_name = excluded.source_name,
          holdings_json = excluded.holdings_json`,
        id,
        input.instrumentId ?? null,
        fundSymbol,
        fundName,
        reportPeriod,
        disclosedAt,
        templateVersion,
        weightDenominator,
        coverageBps,
        input.sourceUrl ?? null,
        sourceName,
        JSON.stringify(holdings),
        nowIso
      )

      return mapFundDisclosureRow(
        this.engine.get<FundDisclosureRow>(
          'SELECT * FROM fund_disclosures WHERE fund_symbol = ? AND report_period = ?',
          fundSymbol,
          reportPeriod
        )!
      )
    })
  }

  public computeLookthrough(input?: ComputeLookthroughRequestInput): LookthroughResult {
    const asOfDate = input?.asOfDate ?? this.getTodayIso()
    const scope: ViewScope = input?.scope ?? 'investment'
    const groupScopeKey = input?.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const positions = this.listPositions({ scope, groupScopeKey, asOfDate })
    const disclosures = this.listFundDisclosures()

    return computeSingleLayerLookthrough({
      asOfDate,
      positions,
      disclosures,
      cashBaseMinor: 0
    })
  }

  // -------------------------------------------------------------------------
  // 14. Schema v6: Market Intel Feeds & Cache, KOL / 13F Sandbox,
  //                Privacy-Safe Share Card & Personal Emergency Kit Data (delegated)
  // -------------------------------------------------------------------------

  public listIntelFeeds(): IntelFeedSourceRecord[] {
    return listIntelFeedsHelper(this.engine)
  }

  public addCustomIntelFeed(input: AddCustomIntelFeedInput): IntelFeedSourceRecord {
    return addCustomIntelFeedHelper(this.getIntelShareDeps(), input)
  }

  public toggleIntelFeed(input: ToggleIntelFeedInput): IntelFeedSourceRecord {
    return toggleIntelFeedHelper(this.getIntelShareDeps(), input)
  }

  public deleteIntelFeed(feedId: string): { deleted: boolean } {
    return deleteIntelFeedHelper(this.getIntelShareDeps(), feedId)
  }

  public updateIntelFeedFetchState(
    feedId: string,
    state: {
      etag?: string | null
      lastModified?: string | null
      lastSuccessAt?: string | null
      pausedUntil?: string | null
      lastError?: string | null
    }
  ): void {
    updateIntelFeedFetchStateHelper(this.getIntelShareDeps(), feedId, state)
  }

  public saveIntelItemsBatch(
    feedId: string,
    items: readonly IntelItemRecord[]
  ): { savedCount: number } {
    return saveIntelItemsBatchHelper(this.getIntelShareDeps(), feedId, items)
  }

  public listIntelItems(
    input?: ListIntelItemsInput & { onlyMatched?: boolean }
  ): IntelItemRecord[] {
    return listIntelItemsHelper(this.getIntelShareDeps(), input)
  }

  public listKolPortfolios(): KolPortfolioRecord[] {
    return listKolPortfoliosHelper(this.engine)
  }

  public importCustomKolPortfolio(input: ImportCustomKolInput): KolPortfolioRecord {
    return importCustomKolPortfolioHelper(this.getIntelShareDeps(), input)
  }

  public upsertSec13fPortfolio(
    record: Omit<KolPortfolioRecord, 'id' | 'createdAt' | 'updatedAt'>
  ): KolPortfolioRecord {
    return upsertSec13fPortfolioHelper(this.getIntelShareDeps(), record)
  }

  public deleteKolPortfolio(id: string): { deleted: boolean } {
    return deleteKolPortfolioHelper(this.getIntelShareDeps(), id)
  }

  public simulateKolPortfolio(input: KolSimulationInput): KolSimulationResult {
    return simulateKolPortfolioHelper(this.getIntelShareDeps(), input)
  }

  public getShareCardPayload(input?: ShareCardRequestInput): ShareCardWhitelistPayload {
    return getShareCardPayloadHelper(this.getIntelShareDeps(), input)
  }

  public buildEmergencyKitData(
    input: Omit<EmergencyKitExportInput, 'passphrase'>
  ): EmergencyKitStructure {
    return buildEmergencyKitDataHelper(this.getIntelShareDeps(), input)
  }

  // -------------------------------------------------------------------------
  // v0.7 Reconciliation, Insights (Waterfall/Health, Four-Buckets, Risk Exposure),
  // Watchlist Next-Actions & Local Agent Research (delegated cohesive modules)
  // -------------------------------------------------------------------------

  private v7Modules: {
    reconciliation: ReconciliationRepository
    agentResearch: AgentResearchRepository
    obligations: ObligationsRepository
    insights: PortfolioInsights
  } | null = null

  private getV7Modules(): NonNullable<PortfolioRepository['v7Modules']> {
    if (!this.v7Modules) {
      const options: RepositoryOptions = {
        writeGate: this.writeGate,
        nowProvider: this.nowProvider,
        idGenerator: this.idGenerator,
        getLedgerGeneration: this.getLedgerGenerationCallback
      }
      const reconciliation = new ReconciliationRepository(this.engine, {
        ...options,
        computeExpectedForDate: ({ scope, groupScopeKey, asOfDate }) =>
          this.computeReconciliationExpectedForDate(scope, groupScopeKey, asOfDate)
      })
      const agentResearch = new AgentResearchRepository(this.engine, options)
      const obligations = new ObligationsRepository(this.engine, options)
      const insights = new PortfolioInsights({
        engine: this.engine,
        portfolio: this,
        obligations,
        reconciliation,
        agentResearch,
        now: this.nowProvider
      })
      this.v7Modules = { reconciliation, agentResearch, obligations, insights }
    }
    return this.v7Modules
  }

  /** Month-end reconciliation lock repository sharing this connection. */
  public get reconciliation(): ReconciliationRepository {
    return this.getV7Modules().reconciliation
  }

  /** Local agent research reports / decision signals repository sharing this connection. */
  public get agentResearch(): AgentResearchRepository {
    return this.getV7Modules().agentResearch
  }

  /** v0.7 insight query helper (waterfall/health, four buckets, risk exposure, watchlist). */
  public get insights(): PortfolioInsights {
    return this.getV7Modules().insights
  }

  /** Obligations repository sharing this connection (cash metrics for insights / agent context). */
  public get obligationsForInsights(): ObligationsRepository {
    return this.getV7Modules().obligations
  }

  /** External (investor) cashflows in base currency within `[fromDate, toDate]` for a scope/group. */
  public getExternalCashflowsBetween(input: {
    scope: ViewScope
    groupScopeKey?: string
    fromDate: string
    toDate: string
  }): ExternalCashflowItem[] {
    const baseCurrency = this.getBaseCurrency()
    const groupScopeKey = input.groupScopeKey ?? ALL_GROUP_SCOPE_KEY
    const data = this.loadAllLedgerData()
    const assetsById = new Map(data.assets.map((a) => [a.id, a]))
    const accountsById = new Map(data.accounts.map((a) => [a.id, a]))
    return extractExternalCashflows(
      data.events,
      data.positionEntries,
      data.cashEntries,
      { scope: input.scope, groupScopeKey },
      {
        calibrationEntries: data.calibrationEntries,
        assetsById,
        accountsById,
        baseCurrency,
        fxRatesByPair: data.fxRecordMap,
        fromDate: input.fromDate,
        toDate: input.toDate
      }
    )
  }

  public getRiskExposure(
    input?: GetRiskExposureInput,
    locale: AppLocale = getAppLocale(),
    todayIsoOverride?: string
  ): PortfolioRiskExposureResult {
    return this.insights.getRiskExposure(input, locale, todayIsoOverride)
  }

  public getFourBuckets(input?: GetFourBucketsInput): FourBucketLiquidityResult {
    return this.insights.getFourBuckets(input)
  }

  public getWaterfallAndHealth(input?: GetWaterfallAndHealthInput): WaterfallAndHealthBundle {
    return this.insights.getWaterfallAndHealth(input)
  }

  public getAnnualAttribution(
    input?: GetAnnualAttributionInput,
    locale: AppLocale = getAppLocale()
  ): AnnualAttributionReport {
    return getAnnualAttributionHelper(
      {
        engine: this.engine,
        portfolio: this,
        getTodayIso: () => this.getTodayIso(),
        loadAllLedgerData: () => this.loadAllLedgerData()
      },
      input,
      locale
    )
  }

  public getWatchlistNextActions(locale: AppLocale = getAppLocale()): WatchlistNextActionItem[] {
    const today = this.getTodayIso()
    return computeWatchlistNextActionsPure(
      {
        watchlist: this.listWatchlist(),
        activeSignals: this.agentResearch.listActiveSignals(today),
        latestReportIdByInstrumentKey: this.agentResearch.getLatestReportIdByInstrumentKey(today)
      },
      locale
    )
  }

  public listResearchReports(input?: ListResearchReportsInput): ResearchArtifactRecord[] {
    return this.agentResearch.listReports(input)
  }

  /** Computes historical expected net worth & per-account balances strictly as of `asOfDate` for Reconciliation Lock. */
  public computeReconciliationExpectedForDate(
    scope: ViewScope,
    groupScopeKey: string,
    asOfDate: string
  ): {
    expectedNetWorthBaseMinorForDate: number | null
    expectedByAccountForDate: Record<string, number>
  } {
    const overview = this.getOverview({ scope, groupScopeKey, asOfDate })
    const positions = this.listPositions({ scope, groupScopeKey, asOfDate })
    const cashBalances = this.listCashBalances({ asOfDate })
    const baseCurrency = overview.baseCurrency
    const fxMap = this.getValuationFxMapForDate(asOfDate)

    const byAccountBig = new Map<string, bigint>()
    const addAcc = (accId: string, delta: number): void => {
      byAccountBig.set(accId, (byAccountBig.get(accId) ?? 0n) + BigInt(Math.trunc(delta)))
    }

    let missingAny = (overview.missingFxCurrencies?.length ?? 0) > 0
    for (const p of positions) {
      if (p.quantityScaled <= 0 && (p.marketValueBaseMinor == null || p.marketValueBaseMinor === 0)) {
        continue
      }
      if (p.missingPrice || p.missingFx || p.marketValueBaseMinor == null) {
        missingAny = true
        continue
      }
      const signed = p.asset.assetClass === 'liability' ? -Math.abs(p.marketValueBaseMinor) : p.marketValueBaseMinor
      addAcc(p.accountId, signed)
    }
    for (const c of cashBalances) {
      if (scope === 'investment' && !c.includeInInvestment) continue
      if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && c.groupId !== groupScopeKey) continue
      if (c.totalMinor === 0) continue
      if (c.currency === baseCurrency) {
        addAcc(c.accountId, c.totalMinor)
      } else {
        const fx = resolveFxRateMicros(c.currency, baseCurrency, fxMap)
        if (fx === null) {
          missingAny = true
          continue
        }
        addAcc(c.accountId, convertMinorCurrency(c.totalMinor, c.currency, baseCurrency, fx))
      }
    }

    const expectedByAccountForDate: Record<string, number> = {}
    for (const [accId, valBig] of byAccountBig.entries()) {
      expectedByAccountForDate[accId] = toSafeNumber(valBig, `reconciliation.expectedByAccount.${accId}`)
    }
    return {
      expectedNetWorthBaseMinorForDate: missingAny ? null : overview.netWorthBaseMinor,
      expectedByAccountForDate
    }
  }

  // -------------------------------------------------------------------------
  // v1.9.5 Saved Custom CSV Mapping Profiles (`app_meta` key `custom_csv_mappings_v1`)
  // -------------------------------------------------------------------------

  public listCustomCsvMappings(): CustomCsvMappingProfile[] {
    try {
      const row = this.engine.get<{ value_json: string }>(
        "SELECT value_json FROM app_meta WHERE key = 'custom_csv_mappings_v1'"
      )
      if (!row?.value_json) return []
      const parsed = JSON.parse(row.value_json) as unknown
      if (!Array.isArray(parsed)) return []
      return (parsed as CustomCsvMappingProfile[])
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    } catch {
      return []
    }
  }

  public saveCustomCsvMapping(input: SaveCustomCsvMappingInput): CustomCsvMappingProfile {
    const cleanName = input.name.trim()
    if (!cleanName) {
      throw new DbEngineError('VALIDATION_ERROR', 'Custom CSV mapping profile name is required')
    }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existingList = this.listCustomCsvMappings()
      const nowIso = this.nowProvider().toISOString()
      const targetId = input.id?.trim() || this.idGenerator()
      const nextProfile: CustomCsvMappingProfile = {
        id: targetId,
        name: cleanName.slice(0, 80),
        mapping: { ...input.mapping },
        feeHandling: input.feeHandling ?? 'source_included',
        defaultCurrency: input.defaultCurrency ?? this.getBaseCurrency(),
        updatedAt: nowIso
      }
      const filtered = existingList.filter((p) => p.id !== targetId)
      const nextList = [nextProfile, ...filtered].slice(0, 50)
      this.engine.run(
        "INSERT OR REPLACE INTO app_meta (key, value_json, updated_at) VALUES ('custom_csv_mappings_v1', ?, ?)",
        JSON.stringify(nextList),
        nowIso
      )
      return nextProfile
    })
  }

  public deleteCustomCsvMapping(id: string): { deleted: boolean } {
    const cleanId = id.trim()
    if (!cleanId) return { deleted: false }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existingList = this.listCustomCsvMappings()
      const nextList = existingList.filter((p) => p.id !== cleanId)
      if (nextList.length === existingList.length) {
        return { deleted: false }
      }
      this.engine.run(
        "INSERT OR REPLACE INTO app_meta (key, value_json, updated_at) VALUES ('custom_csv_mappings_v1', ?, ?)",
        JSON.stringify(nextList),
        this.nowProvider().toISOString()
      )
      return { deleted: true }
    })
  }

  // -------------------------------------------------------------------------
  // v1.9.5 Portfolio Time Machine (Historical Holdings Snapshot Replay)
  // -------------------------------------------------------------------------

  public getHoldingsAsOfDate(input: GetHoldingsAsOfDateInput): TimeMachineHoldingsResult {
    const asOfDate = input.asOfDate.trim()
    const scope: ViewScope = input.scope ?? 'net_worth'
    const groupScopeKey = input.groupScopeKey?.trim() || ALL_GROUP_SCOPE_KEY
    const baseCurrency = this.getBaseCurrency()

    const accounts = this.listAccounts({ includeArchived: true })
    const accountNameById = new Map(accounts.map((a) => [a.id, a.name]))
    const positions = this.listPositions({ scope, groupScopeKey, asOfDate })
    const cashBalances = this.listCashBalances({ asOfDate })
    const fxMap = this.getValuationFxMapForDate(asOfDate)

    const activePositions = positions.filter(
      (p) =>
        p.quantityScaled > 0 ||
        p.pendingBuyAmountMinor > 0 ||
        (p.asset.trackingMode === 'calibration' && (p.marketValueMinor ?? 0) > 0)
    )

    let totalMarketValueBig = 0n
    let totalCostBasisBig = 0n
    let totalLiabilitiesBig = 0n
    let missingPriceCount = 0
    const missingFxSet = new Set<CurrencyCode>()

    for (const pos of activePositions) {
      totalCostBasisBig += BigInt(Math.trunc(pos.costBasisBaseMinor))
      if (pos.missingPrice) missingPriceCount += 1
      if (pos.missingFx && pos.asset.currency !== baseCurrency) {
        missingFxSet.add(pos.asset.currency)
      }
      if (pos.marketValueBaseMinor !== null) {
        if (pos.asset.assetClass === 'liability') {
          totalLiabilitiesBig += BigInt(Math.abs(Math.trunc(pos.marketValueBaseMinor)))
        } else {
          totalMarketValueBig += BigInt(Math.trunc(pos.marketValueBaseMinor))
        }
      }
    }

    let totalCashBig = 0n
    for (const bal of cashBalances) {
      if (scope === 'investment' && !bal.includeInInvestment) continue
      if (groupScopeKey !== ALL_GROUP_SCOPE_KEY && bal.groupId !== groupScopeKey) continue
      if (bal.totalMinor === 0) continue
      if (bal.currency === baseCurrency) {
        totalCashBig += BigInt(Math.trunc(bal.totalMinor))
      } else {
        const fx = resolveFxRateMicros(bal.currency, baseCurrency, fxMap)
        if (fx === null) {
          missingFxSet.add(bal.currency)
          continue
        }
        totalCashBig += BigInt(convertMinorCurrency(bal.totalMinor, bal.currency, baseCurrency, fx))
      }
    }

    const totalMarketValueBaseMinor = toSafeNumber(totalMarketValueBig, 'timeMachine.totalMarketValue')
    const totalCostBasisBaseMinor = toSafeNumber(totalCostBasisBig, 'timeMachine.totalCostBasis')
    const totalCashBaseMinor = toSafeNumber(totalCashBig, 'timeMachine.totalCash')
    const totalLiabilitiesBaseMinor = toSafeNumber(totalLiabilitiesBig, 'timeMachine.totalLiabilities')
    const totalNetWorthBaseMinor =
      totalMarketValueBaseMinor + totalCashBaseMinor - totalLiabilitiesBaseMinor
    const weightDenominator =
      totalMarketValueBaseMinor + Math.max(0, totalCashBaseMinor)

    const holdings: TimeMachineHoldingItem[] = activePositions
      .map((pos): TimeMachineHoldingItem => {
        const mvBase = pos.marketValueBaseMinor !== null ? Math.trunc(pos.marketValueBaseMinor) : null
        const weightBps =
          mvBase !== null && weightDenominator > 0 && pos.asset.assetClass !== 'liability'
            ? Math.round((mvBase / weightDenominator) * 10_000)
            : null
        const returnRatioBps =
          pos.returnRatio !== null && Number.isFinite(pos.returnRatio)
            ? Math.round(pos.returnRatio * 10_000)
            : null
        const priceDate = pos.navDate ?? (pos.quoteAt ? pos.quoteAt.slice(0, 10) : null)

        return {
          assetId: pos.assetId,
          accountId: pos.accountId,
          accountName: accountNameById.get(pos.accountId) ?? pos.accountId,
          symbol: pos.asset.symbol,
          name: pos.asset.name,
          market: pos.asset.market,
          assetClass: pos.asset.assetClass,
          currency: pos.asset.currency,
          quantityScaled: Math.trunc(pos.quantityScaled),
          avgCostUnitPriceScaled: Math.trunc(pos.avgCostUnitPriceScaled),
          costBasisMinor: Math.trunc(pos.costBasisMinor),
          costBasisBaseMinor: Math.trunc(pos.costBasisBaseMinor),
          marketPriceScaled:
            pos.marketPriceScaled !== null ? Math.trunc(pos.marketPriceScaled) : null,
          priceSource: pos.priceSource,
          priceDate,
          marketValueMinor:
            pos.marketValueMinor !== null ? Math.trunc(pos.marketValueMinor) : null,
          marketValueBaseMinor: mvBase,
          unrealizedPnlBaseMinor:
            mvBase !== null ? Math.trunc(pos.unrealizedPnlBaseMinor) : null,
          returnRatioBps,
          weightBps,
          missingPrice: Boolean(pos.missingPrice),
          missingFx: Boolean(pos.missingFx)
        }
      })
      .sort(
        (a, b) =>
          (b.marketValueBaseMinor ?? -1) - (a.marketValueBaseMinor ?? -1) ||
          b.costBasisBaseMinor - a.costBasisBaseMinor ||
          a.symbol.localeCompare(b.symbol)
      )

    return {
      asOfDate,
      scope,
      groupScopeKey,
      baseCurrency,
      totalMarketValueBaseMinor,
      totalCostBasisBaseMinor,
      totalCashBaseMinor,
      totalNetWorthBaseMinor,
      missingPriceCount,
      missingFxCurrencies: Array.from(missingFxSet).sort(),
      holdings
    }
  }

  // -------------------------------------------------------------------------
  // Immutable Operation Log v1 Writers (Task 4 — P1-01 Elimination)
  // -------------------------------------------------------------------------

  private getOrInitLocalActorMeta(): { ledgerId: string; actorId: string; actorEpoch: number } {
    const ledgerId =
      this.readMetaJson<string>(META_KEYS.LEDGER_ID) ??
      (() => {
        const fresh = crypto.randomBytes(32).toString('hex')
        this.engine.run(
          `INSERT INTO app_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          META_KEYS.LEDGER_ID,
          JSON.stringify(fresh),
          this.nowProvider().toISOString()
        )
        return fresh
      })()

    const actorId =
      this.readMetaJson<string>(META_KEYS.LOCAL_ACTOR_ID) ??
      (() => {
        const fresh = crypto.randomBytes(32).toString('hex')
        this.engine.run(
          `INSERT INTO app_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          META_KEYS.LOCAL_ACTOR_ID,
          JSON.stringify(fresh),
          this.nowProvider().toISOString()
        )
        return fresh
      })()

    const actorEpoch = this.readMetaJson<number>(META_KEYS.LOCAL_ACTOR_EPOCH) ?? 1
    return { ledgerId, actorId, actorEpoch }
  }

  public appendLedgerOperation(input: {
    businessDate: string
    opType: string
    entityType: string
    entityId: string
    payload: Record<string, unknown>
    batchId?: string | null
    batchSize?: number | null
    batchIndex?: number | null
    baseVersion?: string | null
    intradaySequence?: number | null
    keyEpoch?: number
    dependencies?: Record<string, number>
  }): ImmutableLedgerOperation {
    if (this.syncOutboxWriter) {
      return this.syncOutboxWriter.emitOperation({
        businessDate: input.businessDate,
        opType: input.opType,
        entityType: input.entityType,
        entityId: input.entityId,
        payload: input.payload,
        batchId: input.batchId ?? null,
        batchSize: input.batchSize ?? null,
        batchIndex: input.batchIndex ?? null,
        baseVersion: input.baseVersion ?? null,
        intradaySequence: input.intradaySequence ?? null,
        dependencies: input.dependencies
      })
    }
    const { ledgerId, actorId, actorEpoch } = this.getOrInitLocalActorMeta()
    const lastRow = this.engine.get<{ actor_seq: number; operation_hash: string }>(
      `SELECT actor_seq, operation_hash
       FROM ledger_operations
       WHERE actor_id = ? AND actor_epoch = ?
       ORDER BY actor_seq DESC
       LIMIT 1`,
      actorId,
      actorEpoch
    )
    const nextSeq = (lastRow?.actor_seq ?? 0) + 1
    const previousHash = lastRow?.operation_hash ?? '0'.repeat(64)
    const nowIso = this.nowProvider().toISOString()
    const hlc = `${nowIso}-0000-${actorId.slice(0, 8)}`
    const op = buildImmutableOperation({
      ledgerId,
      operationId: this.idGenerator(),
      keyEpoch: input.keyEpoch ?? 1,
      actorId,
      actorEpoch,
      actorSequence: nextSeq,
      dependencies: input.dependencies ?? {},
      hlc,
      batchId: input.batchId ?? null,
      batchSize: input.batchSize ?? null,
      batchIndex: input.batchIndex ?? null,
      baseVersion: input.baseVersion ?? null,
      businessDate: input.businessDate,
      intradaySequence: input.intradaySequence ?? null,
      opType: input.opType,
      entityType: input.entityType,
      entityId: input.entityId,
      payload: input.payload,
      recordedAtUtc: nowIso,
      previousHash,
      sha256Hex: (str) => crypto.createHash('sha256').update(str, 'utf8').digest('hex')
    })

    this.engine.run(
      `INSERT INTO ledger_operations (
        operation_id, protocol_version, ledger_id, key_epoch,
        actor_id, actor_epoch, actor_seq, dependencies_json, hlc,
        batch_id, batch_size, batch_index, base_version,
        business_date, intraday_sequence, rules_version,
        op_type, entity_type, entity_id, payload_json,
        recorded_at_utc, previous_hash, operation_hash, actor_signature_b64, apply_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied')`,
      op.operationId,
      op.protocolVersion,
      op.ledgerId,
      op.keyEpoch,
      op.actorId,
      op.actorEpoch,
      op.actorSequence,
      JSON.stringify(op.dependencies),
      op.hlc,
      op.batchId,
      op.batchSize ?? null,
      op.batchIndex ?? null,
      op.baseVersion,
      op.businessDate,
      op.intradaySequence,
      op.rulesVersion,
      op.opType,
      op.entityType,
      op.entityId,
      JSON.stringify(op.payload),
      op.recordedAtUtc,
      op.previousHash,
      op.operationHash,
      op.actorSignatureB64
    )

    return op
  }

  /**
   * Records an atomic two-legged cross-account / cross-currency cash transfer linked by a shared
   * `batchId` so multi-transport sync never produces half-legged cash distortion.
   */
  public recordAtomicTransfer(input: {
    businessDate: string
    sourceAccountId: string
    targetAccountId: string
    sourceCurrency: CurrencyCode
    sourceAmountMinor: number
    targetCurrency: CurrencyCode
    targetAmountMinor: number
    txFxRateMicros?: number
    note?: string | null
  }): { batchId: string; eventId: string; operations: [ImmutableLedgerOperation, ImmutableLedgerOperation] } {
    if (input.sourceAccountId === input.targetAccountId && input.sourceCurrency === input.targetCurrency) {
      throw new DbEngineError('VALIDATION_ERROR', 'Transfer source and target cannot be identical')
    }
    if (input.sourceAmountMinor <= 0 || input.targetAmountMinor <= 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'Transfer amounts must be positive')
    }

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const srcAcc = this.getAccountById(input.sourceAccountId)
      const dstAcc = this.getAccountById(input.targetAccountId)
      if (!srcAcc || !dstAcc) {
        throw new DbEngineError('NOT_FOUND', 'Transfer source or target account not found')
      }

      const baseCurrency = this.getBaseCurrency()
      const txFxMicros = input.txFxRateMicros ?? 1_000_000
      const batchId = this.idGenerator()
      const eventId = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()

      const srcBaseMinor =
        input.sourceCurrency === baseCurrency
          ? input.sourceAmountMinor
          : convertMinorCurrency(input.sourceAmountMinor, input.sourceCurrency, baseCurrency, txFxMicros)
      const dstBaseMinor =
        input.targetCurrency === baseCurrency
          ? input.targetAmountMinor
          : convertMinorCurrency(input.targetAmountMinor, input.targetCurrency, baseCurrency, txFxMicros)

      const outOp = this.appendLedgerOperation({
        businessDate: input.businessDate,
        opType: 'TRANSFER_INTERNAL',
        entityType: 'ledger_event',
        entityId: eventId,
        batchId,
        batchSize: 2,
        batchIndex: 0,
        payload: {
          leg: 'outgoing',
          accountId: srcAcc.id,
          counterpartyAccountId: dstAcc.id,
          currency: input.sourceCurrency,
          amount: fromMinorUnits(-input.sourceAmountMinor, input.sourceCurrency),
          txFxRate: fromFxMicros(txFxMicros),
          note: input.note ?? null
        }
      })

      const inOp = this.appendLedgerOperation({
        businessDate: input.businessDate,
        opType: 'TRANSFER_INTERNAL',
        entityType: 'ledger_event',
        entityId: eventId,
        batchId,
        batchSize: 2,
        batchIndex: 1,
        payload: {
          leg: 'incoming',
          accountId: dstAcc.id,
          counterpartyAccountId: srcAcc.id,
          currency: input.targetCurrency,
          amount: fromMinorUnits(input.targetAmountMinor, input.targetCurrency),
          txFxRate: fromFxMicros(txFxMicros),
          note: input.note ?? null
        }
      })

      this.engine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, reverses_event_id, transfer_pair_id,
          batch_id, source_operation_id, operation_hash, op_priority_rank,
          source, content_fingerprint, note, created_at
        ) VALUES (?, 'TRANSFER_INTERNAL', ?, 0, NULL, ?, ?, ?, ?, 20, 'manual', ?, ?, ?)`,
        eventId,
        input.businessDate,
        batchId,
        batchId,
        outOp.operationId,
        outOp.operationHash,
        outOp.operationHash.slice(0, 16),
        input.note ?? null,
        nowIso
      )

      this.engine.run(
        `INSERT INTO cash_entries (
          id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
          currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
          settlement_status, entry_role
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'settled', 'internal_transfer')`,
        this.idGenerator(),
        eventId,
        srcAcc.id,
        srcAcc.groupId,
        srcAcc.includeInInvestment ? 1 : 0,
        input.sourceCurrency,
        -input.sourceAmountMinor,
        txFxMicros,
        -srcBaseMinor
      )

      this.engine.run(
        `INSERT INTO cash_entries (
          id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
          currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor,
          settlement_status, entry_role
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'settled', 'internal_transfer')`,
        this.idGenerator(),
        eventId,
        dstAcc.id,
        dstAcc.groupId,
        dstAcc.includeInInvestment ? 1 : 0,
        input.targetCurrency,
        input.targetAmountMinor,
        txFxMicros,
        dstBaseMinor
      )

      this.markSnapshotsDirtyFrom(input.businessDate)
      this.bumpDbLedgerGeneration()
      return { batchId, eventId, operations: [outOp, inOp] }
    })
  }

  /**
   * Records a stock split as an immutable `corporate_actions` + `ledger_operations` entry
   * WITHOUT mutating any historical `position_entries` row (P1-01).
   */
  public recordCorporateActionSplit(input: {
    assetId: string
    exDate: string
    ratioNumerator: number
    ratioDenominator: number
    note?: string | null
  }): {
    operation: ImmutableLedgerOperation
    corporateAction: {
      id: string
      assetId: string
      actionType: 'SPLIT'
      exDate: string
      splitRatioMicros: number
    }
  } {
    const splitRatioMicros = computeStockSplitRatioMicros(input.ratioNumerator, input.ratioDenominator)
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const asset = this.getAssetById(input.assetId)
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      }
      const actionId = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()

      const operation = this.appendLedgerOperation({
        businessDate: input.exDate,
        opType: 'SPLIT',
        entityType: 'corporate_action',
        entityId: actionId,
        payload: {
          assetId: asset.id,
          instrumentId: asset.instrumentId ?? null,
          accountId: asset.accountId,
          actionType: 'SPLIT',
          exDate: input.exDate,
          ratioNumerator: String(input.ratioNumerator),
          ratioDenominator: String(input.ratioDenominator),
          splitRatioMicros,
          note: input.note ?? null
        }
      })

      this.engine.run(
        `INSERT INTO corporate_actions (
          id, source_operation_id, instrument_id, asset_id, account_id,
          action_type, ex_date, ratio_numerator, ratio_denominator,
          split_ratio_micros, currency, status, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'SPLIT', ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
        actionId,
        operation.operationId,
        asset.instrumentId ?? null,
        asset.id,
        asset.accountId,
        input.exDate,
        String(input.ratioNumerator),
        String(input.ratioDenominator),
        splitRatioMicros,
        asset.currency,
        input.note ?? null,
        nowIso,
        nowIso
      )

      this.markSnapshotsDirtyFrom(input.exDate)
      this.bumpDbLedgerGeneration()
      return {
        operation,
        corporateAction: {
          id: actionId,
          assetId: asset.id,
          actionType: 'SPLIT',
          exDate: input.exDate,
          splitRatioMicros
        }
      }
    })
  }

  /**
   * Records an opening holdings snapshot with mandatory `asOfDate` for overlap calibration detection.
   */
  public recordOpeningHoldingsSnapshot(input: {
    accountId: string
    assetId: string
    asOfDate: string
    quantityScaled: number
    costBasisMinor: number | null
    marketValueMinor?: number | null
    currency: CurrencyCode
    txFxRateMicros?: number
    note?: string | null
  }): { id: string; asOfDate: string; operationId: string } {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate)) {
      throw new DbEngineError('VALIDATION_ERROR', 'Opening holdings snapshot requires valid asOfDate (YYYY-MM-DD)')
    }
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const asset = this.getAssetById(input.assetId)
      if (!asset) throw new DbEngineError('NOT_FOUND', `Asset not found: ${input.assetId}`)
      const id = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()

      const op = this.appendLedgerOperation({
        businessDate: input.asOfDate,
        opType: 'HOLDINGS_SNAPSHOT_SET',
        entityType: 'holdings_snapshot',
        entityId: id,
        payload: {
          accountId: input.accountId,
          assetId: input.assetId,
          asOfDate: input.asOfDate,
          quantity: fromScaledQty(input.quantityScaled, false),
          costBasis:
            input.costBasisMinor !== null ? fromMinorUnits(input.costBasisMinor, input.currency) : null,
          currency: input.currency
        }
      })

      this.engine.run(
        `INSERT INTO holdings_snapshots (
          id, source_operation_id, account_id, asset_id, instrument_id,
          as_of_date, quantity_scaled, cost_basis_minor, market_value_minor,
          currency, tx_fx_rate_micros, is_opening_snapshot, overlap_calibrated,
          note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
        id,
        op.operationId,
        input.accountId,
        input.assetId,
        asset.instrumentId ?? null,
        input.asOfDate,
        input.quantityScaled,
        input.costBasisMinor,
        input.marketValueMinor ?? null,
        input.currency,
        input.txFxRateMicros ?? 1_000_000,
        input.note ?? null,
        nowIso,
        nowIso
      )

      this.markSnapshotsDirtyFrom(input.asOfDate)
      this.bumpDbLedgerGeneration()
      return { id, asOfDate: input.asOfDate, operationId: op.operationId }
    })
  }

  /**
   * Checks whether a candidate backfilled trade overlaps an existing opening holdings snapshot
   * and returns the exact calibration preview before commit (Review Focus #4).
   */
  public previewBackfillOverlap(
    accountId: string,
    assetId: string,
    candidateTrade: CandidateBackfillTrade
  ): OpeningSnapshotOverlapPreview | null {
    const snap = this.engine.get<{
      as_of_date: string
      quantity_scaled: number
      cost_basis_minor: number | null
      currency: CurrencyCode
    }>(
      `SELECT as_of_date, quantity_scaled, cost_basis_minor, currency
       FROM holdings_snapshots
       WHERE account_id = ? AND asset_id = ? AND is_opening_snapshot = 1
       ORDER BY as_of_date DESC
       LIMIT 1`,
      accountId,
      assetId
    )
    if (!snap) return null
    const asset = this.getAssetById(assetId)
    const instrumentKey = asset
      ? normalizeInstrumentIdentity({ symbol: asset.symbol, market: asset.market }).identityKey
      : assetId
    return detectOpeningSnapshotOverlap(
      {
        accountId,
        instrumentKey,
        asOfDate: snap.as_of_date,
        quantityScaled: snap.quantity_scaled,
        costBasisMinor: snap.cost_basis_minor ?? 0,
        currency: snap.currency
      },
      candidateTrade
    )
  }

  /**
   * CRDT OR-Set tag add/remove via immutable TAG_ADD / TAG_REMOVE operations (P1-01).
   */
  public addEntityTag(
    entityType: 'ledger_event' | 'asset' | 'account' | 'watchlist',
    entityId: string,
    tagName: string
  ): ImmutableLedgerOperation {
    const cleaned = tagName.trim()
    if (!cleaned) throw new DbEngineError('VALIDATION_ERROR', 'Tag name cannot be empty')
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      let tagRow = this.engine.get<{ id: string }>('SELECT id FROM tags WHERE name = ?', cleaned)
      if (!tagRow) {
        const tagId = this.idGenerator()
        this.engine.run(
          'INSERT INTO tags (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
          tagId,
          cleaned,
          nowIso,
          nowIso
        )
        tagRow = { id: tagId }
      }
      const op = this.appendLedgerOperation({
        businessDate: nowIso.slice(0, 10),
        opType: 'TAG_ADD',
        entityType: 'tag',
        entityId: `${entityType}:${entityId}:${tagRow.id}`,
        payload: { entityType, entityId, tagId: tagRow.id, tagName: cleaned }
      })
      this.engine.run(
        `INSERT OR IGNORE INTO entity_tags (entity_type, entity_id, tag_id, add_op_id, remove_op_id)
         VALUES (?, ?, ?, ?, NULL)`,
        entityType,
        entityId,
        tagRow.id,
        op.operationId
      )
      return op
    })
  }

  public removeEntityTag(
    entityType: 'ledger_event' | 'asset' | 'account' | 'watchlist',
    entityId: string,
    tagName: string
  ): ImmutableLedgerOperation | null {
    const cleaned = tagName.trim()
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const tagRow = this.engine.get<{ id: string }>('SELECT id FROM tags WHERE name = ?', cleaned)
      if (!tagRow) return null
      const activeAddOps = this.engine.all<{ add_op_id: string }>(
        `SELECT add_op_id FROM entity_tags
         WHERE entity_type = ? AND entity_id = ? AND tag_id = ? AND remove_op_id IS NULL`,
        entityType,
        entityId,
        tagRow.id
      )
      if (activeAddOps.length === 0) return null
      const nowIso = this.nowProvider().toISOString()
      const op = this.appendLedgerOperation({
        businessDate: nowIso.slice(0, 10),
        opType: 'TAG_REMOVE',
        entityType: 'tag',
        entityId: `${entityType}:${entityId}:${tagRow.id}`,
        payload: {
          entityType,
          entityId,
          tagId: tagRow.id,
          tagName: cleaned,
          observedAddOpIds: activeAddOps.map((r) => r.add_op_id)
        }
      })
      this.engine.run(
        `UPDATE entity_tags SET remove_op_id = ?
         WHERE entity_type = ? AND entity_id = ? AND tag_id = ? AND remove_op_id IS NULL`,
        op.operationId,
        entityType,
        entityId,
        tagRow.id
      )
      return op
    })
  }

  public listEntityTags(
    entityType: 'ledger_event' | 'asset' | 'account' | 'watchlist',
    entityId: string
  ): string[] {
    const rows = this.engine.all<{ name: string }>(
      `SELECT DISTINCT t.name
       FROM entity_tags et
       JOIN tags t ON t.id = et.tag_id
       WHERE et.entity_type = ? AND et.entity_id = ? AND et.remove_op_id IS NULL AND t.is_deleted = 0
       ORDER BY t.name ASC`,
      entityType,
      entityId
    )
    return rows.map((r) => r.name)
  }

}
