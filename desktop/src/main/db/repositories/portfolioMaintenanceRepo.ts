// Brand-new Sibling Maintenance Repository (Round 7 Item 7).
// Strictly keeps `portfolioRepo.ts` FROZEN (zero modifications to `portfolioRepo.ts`).
// Uses the existing `SqliteEngine`, `RepositoryWriteGate`, `runAtomicWrite`, and `createVerifiedBackupSync`
// to provide safe, atomic holding edit/delete, ledger clear, account archive/hard-delete, manual quote
// override, and credit-card charge/repayment activity synced with `credit_card_statements`.

import crypto from 'node:crypto'
import type {
  CurrencyCode,
  Market,
  PriceUnit,
  ProfileId
} from '../../../shared/types/domain'
import {
  FX_SCALE,
  PRICE_SCALE_BIGINT,
  QTY_SCALE_BIGINT,
  convertMinorCurrency,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from '../../../shared/engine/money'
import { computeContentFingerprint } from '../../../shared/engine/ledger'
import { META_KEYS } from '../schema'
import { DbEngineError, type SqliteEngine } from '../engine'
import { createVerifiedBackupSync } from '../backup'
import {
  runAtomicWrite,
  type RepositoryOptions,
  type RepositoryWriteGate
} from './settingsAlertsRepo'

export interface PortfolioMaintenanceRepoOptions extends RepositoryOptions {
  /** Directory where automatic pre-delete / pre-clear verified SQLite backups are stored. */
  backupDir?: string | null
  profile?: ProfileId
  /** Optional callback triggered after any write to invalidate read caches in `PortfolioRepository`. */
  onMutated?: () => void
}

export interface EditHoldingPositionInput {
  assetId: string
  accountId?: string
  targetSharesScaled?: number
  avgCostScaled?: number
  name?: string
  moveAccountId?: string
  note?: string
  asOfDate?: string
}

export interface EditHoldingPositionResult {
  assetId: string
  accountId: string
  name: string
  previousSharesScaled: number
  targetSharesScaled: number
  costBasisOverrideMinor: number | null
  calibrationEventId: string | null
  updatedAt: string
}

export interface DeleteHoldingPositionInput {
  assetId: string
  mode: 'close_out' | 'purge_all'
  closePriceScaled?: number
  date?: string
  note?: string
}

export interface DeleteHoldingPositionResult {
  assetId: string
  mode: 'close_out' | 'purge_all'
  closedEventId: string | null
  deletedPositionEntries: number
  deletedLedgerEvents: number
  backupPath: string | null
  completedAt: string
}

export interface ClearAllLedgerHistoryInput {
  keepAccounts: boolean
  reason?: string
}

export interface ClearAllLedgerHistoryResult {
  keepAccounts: boolean
  backupPath: string | null
  deletedLedgerEvents: number
  deletedPositionEntries: number
  deletedCashEntries: number
  deletedSnapshots: number
  deletedAssets: number
  deletedAccounts: number
  clearedAt: string
}

export interface DeleteAccountCascadeInput {
  accountId: string
  mode: 'archive' | 'hard_delete'
}

export interface DeleteAccountCascadeResult {
  accountId: string
  mode: 'archive' | 'hard_delete'
  backupPath: string | null
  deletedAssets: number
  deletedLedgerEvents: number
  completedAt: string
}

export interface SaveManualQuoteOverrideInput {
  symbol: string
  market?: Market
  priceScaled: number
  currency: CurrencyCode
  asOfDate?: string
  priceUnit?: PriceUnit
}

export interface SaveManualQuoteOverrideResult {
  symbol: string
  market: Market
  priceScaled: number
  currency: CurrencyCode
  asOfDate: string
  updatedAssetIds: string[]
  instrumentId: string
  updatedAt: string
}

export interface RecordCreditCardActivityInput {
  accountId: string
  kind: 'charge' | 'repayment'
  amountMinor: number
  currency: CurrencyCode
  fromCashAccountId?: string
  date: string
  note?: string
  statementId?: string
}

export interface RecordCreditCardActivityResult {
  ledgerEventId: string
  cardId: string
  statementId: string
  kind: 'charge' | 'repayment'
  amountMinor: number
  currency: CurrencyCode
  newChargesMinor: number
  statementTotalMinor: number
  paidAmountMinor: number
  remainingDueMinor: number
  statementStatus: 'open' | 'billed' | 'partial' | 'paid' | 'overdue'
  recordedAt: string
}

interface AssetDbRow {
  id: string
  symbol: string
  market: Market
  asset_class: string
  name: string
  currency: CurrencyCode
  price_unit: PriceUnit
  include_in_investment: number
  account_id: string
  group_id: string | null
  instrument_id: string | null
  archived: number
}

interface AccountDbRow {
  id: string
  name: string
  account_type: string
  default_currency: CurrencyCode
  include_in_investment: number
  group_id: string
  archived: number
}

interface CreditCardDbRow {
  id: string
  account_id: string
  card_name: string
  currency: CurrencyCode
  statement_day: number
  due_day_type: 'fixed_day' | 'days_after_statement'
  due_day_value: number
  due_month_offset: 'same_month' | 'next_month' | 'auto'
  default_cash_account_id: string
}

interface StatementDbRow {
  id: string
  card_id: string
  cycle_key: string
  statement_date: string
  due_date: string
  currency: CurrencyCode
  linked_cash_account_id_snapshot: string
  prior_balance_carried_minor: number
  new_charges_minor: number
  adjustments_minor: number
  statement_total_minor: number
  unbilled_amount_minor: number
  status: 'open' | 'billed' | 'partial' | 'paid' | 'overdue'
}

const MAINTENANCE_AUDIT_META_KEY = 'maintenance_audit_log'

export class PortfolioMaintenanceRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly backupDir?: string | null
  private readonly profile?: ProfileId
  private readonly onMutated?: () => void

  constructor(engine: SqliteEngine, options: PortfolioMaintenanceRepoOptions = {}) {
    this.engine = engine
    this.writeGate = options.writeGate
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.backupDir = options.backupDir ?? null
    this.profile = options.profile
    this.onMutated = options.onMutated
  }

  private createPreMutationBackup(tag: string): string | null {
    if (!this.backupDir) return null
    const entry = createVerifiedBackupSync(this.engine, this.backupDir, 'auto', {
      now: this.nowProvider(),
      expectedProfile: this.profile,
      prefixOverride: `pre-${tag}`
    })
    return entry.fullPath
  }

  private getBaseCurrency(): CurrencyCode {
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      META_KEYS.BASE_CURRENCY
    )
    if (row?.value_json) {
      try {
        const parsed = JSON.parse(row.value_json) as CurrencyCode
        if (typeof parsed === 'string' && parsed.length === 3) return parsed
      } catch {
        // Fallback below
      }
    }
    return 'CNY'
  }

  private resolveFxToBaseMicros(currency: CurrencyCode, baseCurrency: CurrencyCode): number {
    if (currency === baseCurrency) return FX_SCALE
    const direct = this.engine.get<{ rate_micros: number; manual_override_micros: number | null }>(
      'SELECT rate_micros, manual_override_micros FROM fx_rates WHERE pair = ?',
      `${currency}/${baseCurrency}`
    )
    if (direct) return direct.manual_override_micros ?? direct.rate_micros
    const inverse = this.engine.get<{ rate_micros: number; manual_override_micros: number | null }>(
      'SELECT rate_micros, manual_override_micros FROM fx_rates WHERE pair = ?',
      `${baseCurrency}/${currency}`
    )
    if (inverse) {
      const invRate = inverse.manual_override_micros ?? inverse.rate_micros
      if (invRate > 0) {
        return toSafeNumber(
          mulDivHalfEven(BigInt(FX_SCALE) * BigInt(FX_SCALE), 1n, BigInt(invRate)),
          'inverseFxMicros'
        )
      }
    }
    return FX_SCALE
  }

  private nextSeqInDay(dateIso: string): number {
    const row = this.engine.get<{ max_seq: number | null }>(
      'SELECT MAX(seq_in_day) AS max_seq FROM ledger_events WHERE event_date = ?',
      dateIso
    )
    return (row?.max_seq ?? -1) + 1
  }

  private appendAuditLog(entry: Record<string, unknown>, nowIso: string): void {
    const existing = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      MAINTENANCE_AUDIT_META_KEY
    )
    let list: Array<Record<string, unknown>> = []
    if (existing?.value_json) {
      try {
        const parsed = JSON.parse(existing.value_json)
        if (Array.isArray(parsed)) list = parsed as Array<Record<string, unknown>>
      } catch {
        list = []
      }
    }
    list.push({ ...entry, recordedAt: nowIso })
    const trimmed = list.slice(-100)
    this.engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      MAINTENANCE_AUDIT_META_KEY,
      JSON.stringify(trimmed),
      nowIso
    )
  }

  private deleteOrphanLedgerEvents(): number {
    const orphans = this.engine.all<{ id: string }>(
      `SELECT le.id
       FROM ledger_events le
       WHERE NOT EXISTS (SELECT 1 FROM position_entries pe WHERE pe.event_id = le.id)
         AND NOT EXISTS (SELECT 1 FROM cash_entries ce WHERE ce.event_id = le.id)
         AND NOT EXISTS (SELECT 1 FROM cash_checkpoints cc WHERE cc.event_id = le.id)
         AND NOT EXISTS (SELECT 1 FROM calibration_entries cal WHERE cal.event_id = le.id)
         AND NOT EXISTS (SELECT 1 FROM repayment_payments rp WHERE rp.ledger_event_id = le.id)`
    )
    if (orphans.length === 0) return 0
    for (const o of orphans) {
      this.engine.run(
        'UPDATE ledger_events SET reverses_event_id = NULL WHERE reverses_event_id = ?',
        o.id
      )
      this.engine.run(
        'UPDATE ledger_events SET related_event_id = NULL WHERE related_event_id = ?',
        o.id
      )
      this.engine.run('DELETE FROM trade_journals WHERE event_id = ?', o.id)
      this.engine.run('DELETE FROM ledger_events WHERE id = ?', o.id)
    }
    return orphans.length
  }

  /**
   * 1. Atomically edits a holding's shares, average cost basis, display name, or linked account.
   */
  public editHoldingPosition(input: EditHoldingPositionInput): EditHoldingPositionResult {
    const assetId = input.assetId.trim()
    if (!assetId) {
      throw new DbEngineError('VALIDATION_ERROR', 'assetId is required')
    }

    const result = runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const asOfDate =
        input.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate)
          ? input.asOfDate
          : nowIso.slice(0, 10)

      const asset = this.engine.get<AssetDbRow>(
        'SELECT id, symbol, market, asset_class, name, currency, price_unit, include_in_investment, account_id, group_id, instrument_id, archived FROM assets WHERE id = ?',
        assetId
      )
      if (!asset) {
        throw new DbEngineError('NOT_FOUND', `Asset "${assetId}" not found`)
      }

      let activeAccountId = asset.account_id
      let activeGroupId = asset.group_id

      if (input.moveAccountId && input.moveAccountId.trim() && input.moveAccountId.trim() !== asset.account_id) {
        const targetAccId = input.moveAccountId.trim()
        const targetAcc = this.engine.get<AccountDbRow>(
          'SELECT id, name, account_type, default_currency, include_in_investment, group_id, archived FROM accounts WHERE id = ?',
          targetAccId
        )
        if (!targetAcc || targetAcc.archived === 1) {
          throw new DbEngineError('VALIDATION_ERROR', `Target account "${targetAccId}" not found or archived`)
        }
        activeAccountId = targetAcc.id
        activeGroupId = targetAcc.group_id
        this.engine.run(
          'UPDATE assets SET account_id = ?, group_id = ? WHERE id = ?',
          activeAccountId,
          activeGroupId,
          assetId
        )
        this.engine.run(
          'UPDATE position_entries SET account_id = ?, group_id_snapshot = ? WHERE asset_id = ?',
          activeAccountId,
          activeGroupId,
          assetId
        )
      }

      let activeName = asset.name
      if (input.name && input.name.trim() && input.name.trim() !== asset.name) {
        activeName = input.name.trim()
        this.engine.run('UPDATE assets SET name = ? WHERE id = ?', activeName, assetId)
      }

      const qtyRow = this.engine.get<{ total_qty: number | null }>(
        `SELECT SUM(quantity_delta_scaled) AS total_qty
         FROM position_entries
         WHERE asset_id = ? AND pending_status = 'settled'`,
        assetId
      )
      const currentSharesScaled = Math.max(0, Math.trunc(qtyRow?.total_qty ?? 0))
      const targetSharesScaled =
        input.targetSharesScaled !== undefined
          ? Math.trunc(input.targetSharesScaled)
          : currentSharesScaled

      if (!Number.isSafeInteger(targetSharesScaled) || targetSharesScaled < 0) {
        throw new DbEngineError('VALIDATION_ERROR', 'targetSharesScaled must be a non-negative safe integer')
      }

      const deltaQty = targetSharesScaled - currentSharesScaled
      let costBasisOverrideMinor: number | null = null
      if (input.avgCostScaled !== undefined) {
        const avgCost = Math.trunc(input.avgCostScaled)
        if (!Number.isSafeInteger(avgCost) || avgCost < 0) {
          throw new DbEngineError('VALIDATION_ERROR', 'avgCostScaled must be a non-negative safe integer')
        }
        const minorFactor = BigInt(currencyMinorFactor(asset.currency))
        costBasisOverrideMinor =
          targetSharesScaled > 0
            ? toSafeNumber(
                mulDivHalfEven(
                  BigInt(targetSharesScaled) * BigInt(avgCost) * minorFactor,
                  1n,
                  QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
                ),
                'editHoldingCostBasisMinor'
              )
            : 0
      }

      let calibrationEventId: string | null = null
      if (deltaQty !== 0 || costBasisOverrideMinor !== null) {
        const account = this.engine.get<AccountDbRow>(
          'SELECT id, name, account_type, default_currency, include_in_investment, group_id, archived FROM accounts WHERE id = ?',
          activeAccountId
        )
        if (!account) {
          throw new DbEngineError('NOT_FOUND', `Account "${activeAccountId}" not found`)
        }
        const baseCurrency = this.getBaseCurrency()
        const txFxRateMicros = this.resolveFxToBaseMicros(asset.currency, baseCurrency)
        const eventId = `ev-edit-${crypto.randomUUID()}`
        const posId = `pos-edit-${crypto.randomUUID()}`
        const seqInDay = this.nextSeqInDay(asOfDate)
        const minorFactor = BigInt(currencyMinorFactor(asset.currency))
        const unitPriceScaled =
          input.avgCostScaled !== undefined && input.avgCostScaled > 0
            ? Math.trunc(input.avgCostScaled)
            : 0
        const grossMinor =
          unitPriceScaled > 0 && deltaQty !== 0
            ? toSafeNumber(
                mulDivHalfEven(
                  BigInt(Math.abs(deltaQty)) * BigInt(unitPriceScaled) * minorFactor,
                  1n,
                  QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
                ),
                'editHoldingGrossMinor'
              )
            : 0
        const baseAmt =
          grossMinor > 0
            ? convertMinorCurrency(grossMinor, asset.currency, baseCurrency, txFxRateMicros)
            : 0

        const fingerprint = computeContentFingerprint({
          action: 'editHoldingPosition',
          assetId,
          asOfDate,
          seqInDay,
          deltaQty,
          costBasisOverrideMinor: costBasisOverrideMinor ?? ''
        })

        this.engine.run(
          `INSERT INTO ledger_events (
            id, event_type, event_date, seq_in_day, source, content_fingerprint, note, tags_json, created_at
          ) VALUES (?, 'CALIBRATION', ?, ?, 'manual', ?, ?, '["maintenance_edit"]', ?)`,
          eventId,
          asOfDate,
          seqInDay,
          fingerprint,
          input.note?.trim() || 'Manual holding adjustment',
          nowIso
        )

        this.engine.run(
          `INSERT INTO position_entries (
            id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot,
            quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor,
            currency, tx_fx_rate_micros, base_amount_minor, cost_basis_override_minor, pending_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, 'settled')`,
          posId,
          eventId,
          assetId,
          activeAccountId,
          activeGroupId ?? account.group_id,
          asset.include_in_investment,
          deltaQty,
          unitPriceScaled,
          grossMinor,
          asset.currency,
          txFxRateMicros,
          deltaQty >= 0 ? baseAmt : -baseAmt,
          costBasisOverrideMinor
        )
        calibrationEventId = eventId
      }

      this.appendAuditLog(
        {
          action: 'edit_holding_position',
          assetId,
          accountId: activeAccountId,
          previousSharesScaled: currentSharesScaled,
          targetSharesScaled,
          costBasisOverrideMinor
        },
        nowIso
      )

      return {
        assetId,
        accountId: activeAccountId,
        name: activeName,
        previousSharesScaled: currentSharesScaled,
        targetSharesScaled,
        costBasisOverrideMinor,
        calibrationEventId,
        updatedAt: nowIso
      }
    })

    this.onMutated?.()
    return result
  }

  /**
   * 2. Deletes a holding safely:
   * - `'close_out'`: records a closing SELL event for any remaining shares and archives the asset.
   * - `'purge_all'`: creates a verified pre-delete local backup first, then atomically purges the
   *   asset and all of its dependent records + orphan ledger events.
   */
  public deleteHoldingPosition(input: DeleteHoldingPositionInput): DeleteHoldingPositionResult {
    const assetId = input.assetId.trim()
    if (!assetId) {
      throw new DbEngineError('VALIDATION_ERROR', 'assetId is required')
    }

    const exists = this.engine.get<AssetDbRow>(
      'SELECT id, symbol, market, asset_class, name, currency, price_unit, include_in_investment, account_id, group_id, instrument_id, archived FROM assets WHERE id = ?',
      assetId
    )
    if (!exists) {
      throw new DbEngineError('NOT_FOUND', `Asset "${assetId}" not found`)
    }

    const backupPath =
      input.mode === 'purge_all' ? this.createPreMutationBackup('delete-holding') : null

    const result = runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const dateIso =
        input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : nowIso.slice(0, 10)

      if (input.mode === 'close_out') {
        const qtyRow = this.engine.get<{ total_qty: number | null }>(
          `SELECT SUM(quantity_delta_scaled) AS total_qty
           FROM position_entries
           WHERE asset_id = ? AND pending_status = 'settled'`,
          assetId
        )
        const remainingQty = Math.max(0, Math.trunc(qtyRow?.total_qty ?? 0))
        let closedEventId: string | null = null

        if (remainingQty > 0) {
          const account = this.engine.get<AccountDbRow>(
            'SELECT id, name, account_type, default_currency, include_in_investment, group_id, archived FROM accounts WHERE id = ?',
            exists.account_id
          )
          const quoteRow = this.engine.get<{
            official_price_scaled: number
            manual_override_price_scaled: number | null
          }>(
            'SELECT official_price_scaled, manual_override_price_scaled FROM quotes_cache WHERE asset_id = ?',
            assetId
          )
          const unitPriceScaled =
            input.closePriceScaled && input.closePriceScaled > 0
              ? Math.trunc(input.closePriceScaled)
              : quoteRow?.manual_override_price_scaled ?? quoteRow?.official_price_scaled ?? 0
          const baseCurrency = this.getBaseCurrency()
          const txFxRateMicros = this.resolveFxToBaseMicros(exists.currency, baseCurrency)
          const minorFactor = BigInt(currencyMinorFactor(exists.currency))
          const grossMinor =
            unitPriceScaled > 0
              ? toSafeNumber(
                  mulDivHalfEven(
                    BigInt(remainingQty) * BigInt(unitPriceScaled) * minorFactor,
                    1n,
                    QTY_SCALE_BIGINT * PRICE_SCALE_BIGINT
                  ),
                  'closeOutGrossMinor'
                )
              : 0
          const baseAmt =
            grossMinor > 0
              ? convertMinorCurrency(grossMinor, exists.currency, baseCurrency, txFxRateMicros)
              : 0

          const eventId = `ev-close-${crypto.randomUUID()}`
          const posId = `pos-close-${crypto.randomUUID()}`
          const seqInDay = this.nextSeqInDay(dateIso)
          const fingerprint = computeContentFingerprint({
            action: 'deleteHoldingCloseOut',
            assetId,
            dateIso,
            seqInDay,
            remainingQty
          })

          this.engine.run(
            `INSERT INTO ledger_events (
              id, event_type, event_date, seq_in_day, source, content_fingerprint, note, tags_json, created_at
            ) VALUES (?, 'SELL', ?, ?, 'manual', ?, ?, '["maintenance_close_out"]', ?)`,
            eventId,
            dateIso,
            seqInDay,
            fingerprint,
            input.note?.trim() || 'Close out holding position',
            nowIso
          )

          this.engine.run(
            `INSERT INTO position_entries (
              id, event_id, asset_id, account_id, group_id_snapshot, include_in_investment_snapshot,
              quantity_delta_scaled, unit_price_scaled, gross_amount_minor, fee_minor, tax_minor,
              currency, tx_fx_rate_micros, base_amount_minor, cost_basis_override_minor, pending_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NULL, 'settled')`,
            posId,
            eventId,
            assetId,
            exists.account_id,
            exists.group_id ?? account?.group_id ?? 'default',
            exists.include_in_investment,
            -remainingQty,
            unitPriceScaled,
            grossMinor,
            exists.currency,
            txFxRateMicros,
            baseAmt
          )
          closedEventId = eventId
        }

        this.engine.run('UPDATE assets SET archived = 1 WHERE id = ?', assetId)
        this.appendAuditLog(
          { action: 'delete_holding_close_out', assetId, closedEventId },
          nowIso
        )

        return {
          assetId,
          mode: 'close_out' as const,
          closedEventId,
          deletedPositionEntries: 0,
          deletedLedgerEvents: 0,
          backupPath: null,
          completedAt: nowIso
        }
      }

      // Hard purge_all inside single atomic transaction
      const posCountRow = this.engine.get<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM position_entries WHERE asset_id = ?',
        assetId
      )
      const deletedPositionEntries = posCountRow?.cnt ?? 0

      this.engine.run('DELETE FROM quotes_cache WHERE asset_id = ?', assetId)
      this.engine.run('DELETE FROM income_announcements WHERE asset_id = ?', assetId)
      this.engine.run('DELETE FROM asset_taxonomy_assignments WHERE asset_id = ?', assetId)
      this.engine.run('DELETE FROM sip_plans WHERE asset_id = ?', assetId)
      this.engine.run('UPDATE recurring_obligations SET target_asset_id = NULL WHERE target_asset_id = ?', assetId)
      this.engine.run('DELETE FROM alert_rules WHERE asset_id = ?', assetId)
      this.engine.run('DELETE FROM calibration_entries WHERE asset_id = ?', assetId)
      this.engine.run('DELETE FROM position_entries WHERE asset_id = ?', assetId)
      this.engine.run('DELETE FROM assets WHERE id = ?', assetId)
      const deletedLedgerEvents = this.deleteOrphanLedgerEvents()

      this.appendAuditLog(
        {
          action: 'delete_holding_purge_all',
          assetId,
          symbol: exists.symbol,
          deletedPositionEntries,
          deletedLedgerEvents,
          backupPath
        },
        nowIso
      )

      return {
        assetId,
        mode: 'purge_all' as const,
        closedEventId: null,
        deletedPositionEntries,
        deletedLedgerEvents,
        backupPath,
        completedAt: nowIso
      }
    })

    this.onMutated?.()
    return result
  }

  /**
   * 3. Clears all ledger history atomically (always taking a verified pre-clear local SQLite backup first!).
   */
  public clearAllLedgerHistory(input: ClearAllLedgerHistoryInput): ClearAllLedgerHistoryResult {
    const backupPath = this.createPreMutationBackup('clear-history')

    const result = runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()

      const countOf = (table: string): number => {
        const row = this.engine.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM ${table}`)
        return row?.cnt ?? 0
      }

      const deletedLedgerEvents = countOf('ledger_events')
      const deletedPositionEntries = countOf('position_entries')
      const deletedCashEntries = countOf('cash_entries')
      const deletedSnapshots = countOf('portfolio_snapshots')

      this.engine.run('DELETE FROM payment_allocations')
      this.engine.run('UPDATE repayment_payments SET reverses_payment_id = NULL')
      this.engine.run('DELETE FROM repayment_payments')
      this.engine.run('DELETE FROM trade_journals')
      this.engine.run('DELETE FROM calibration_entries')
      this.engine.run('DELETE FROM cash_checkpoints')
      this.engine.run('DELETE FROM cash_entries')
      this.engine.run('DELETE FROM position_entries')
      this.engine.run('UPDATE ledger_events SET reverses_event_id = NULL, related_event_id = NULL')
      this.engine.run('DELETE FROM ledger_events')
      this.engine.run('DELETE FROM portfolio_snapshots')
      this.engine.run('DELETE FROM checkin_batches')
      this.engine.run('DELETE FROM reconciliation_locks')
      this.engine.run('DELETE FROM obligation_instances')
      this.engine.run('DELETE FROM credit_card_statements')

      let deletedAssets = 0
      let deletedAccounts = 0

      if (!input.keepAccounts) {
        deletedAssets = countOf('assets')
        deletedAccounts = countOf('accounts')
        this.engine.run('DELETE FROM quotes_cache')
        this.engine.run('DELETE FROM income_announcements')
        this.engine.run('DELETE FROM asset_taxonomy_assignments')
        this.engine.run('DELETE FROM sip_plans')
        this.engine.run('DELETE FROM alert_events')
        this.engine.run('DELETE FROM alert_rules')
        this.engine.run('DELETE FROM recurring_obligations')
        this.engine.run('DELETE FROM credit_cards')
        this.engine.run('DELETE FROM rebalance_targets')
        this.engine.run('UPDATE import_rules SET action_account_id = NULL')
        this.engine.run('UPDATE contribution_limits SET linked_account_id = NULL')
        this.engine.run('DELETE FROM assets')
        this.engine.run('DELETE FROM accounts')
      }

      this.appendAuditLog(
        {
          action: 'clear_all_ledger_history',
          keepAccounts: input.keepAccounts,
          reason: input.reason?.trim() || null,
          backupPath,
          deletedLedgerEvents,
          deletedPositionEntries,
          deletedCashEntries,
          deletedSnapshots,
          deletedAssets,
          deletedAccounts
        },
        nowIso
      )

      return {
        keepAccounts: input.keepAccounts,
        backupPath,
        deletedLedgerEvents,
        deletedPositionEntries,
        deletedCashEntries,
        deletedSnapshots,
        deletedAssets,
        deletedAccounts,
        clearedAt: nowIso
      }
    })

    this.onMutated?.()
    return result
  }

  /**
   * 4. Archives or atomically hard-deletes an account and all associated records (with pre-delete backup).
   */
  public deleteAccountCascade(input: DeleteAccountCascadeInput): DeleteAccountCascadeResult {
    const accountId = input.accountId.trim()
    if (!accountId) {
      throw new DbEngineError('VALIDATION_ERROR', 'accountId is required')
    }

    const account = this.engine.get<AccountDbRow>(
      'SELECT id, name, account_type, default_currency, include_in_investment, group_id, archived FROM accounts WHERE id = ?',
      accountId
    )
    if (!account) {
      throw new DbEngineError('NOT_FOUND', `Account "${accountId}" not found`)
    }

    const backupPath =
      input.mode === 'hard_delete' ? this.createPreMutationBackup('delete-account') : null

    const result = runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()

      if (input.mode === 'archive') {
        this.engine.run('UPDATE accounts SET archived = 1 WHERE id = ?', accountId)
        this.appendAuditLog({ action: 'delete_account_archive', accountId }, nowIso)
        return {
          accountId,
          mode: 'archive' as const,
          backupPath: null,
          deletedAssets: 0,
          deletedLedgerEvents: 0,
          completedAt: nowIso
        }
      }

      const accountAssets = this.engine.all<{ id: string }>(
        'SELECT id FROM assets WHERE account_id = ?',
        accountId
      )
      const cardRows = this.engine.all<{ id: string }>(
        'SELECT id FROM credit_cards WHERE account_id = ? OR default_cash_account_id = ?',
        accountId,
        accountId
      )
      const statementRows = this.engine.all<{ id: string }>(
        `SELECT id FROM credit_card_statements
         WHERE linked_cash_account_id_snapshot = ?
            OR card_id IN (SELECT id FROM credit_cards WHERE account_id = ? OR default_cash_account_id = ?)`,
        accountId,
        accountId,
        accountId
      )
      const obligationRows = this.engine.all<{ id: string }>(
        'SELECT id FROM recurring_obligations WHERE linked_cash_account_id = ?',
        accountId
      )
      const instanceRows = this.engine.all<{ id: string }>(
        `SELECT id FROM obligation_instances
         WHERE linked_cash_account_id_snapshot = ?
            OR obligation_id IN (SELECT id FROM recurring_obligations WHERE linked_cash_account_id = ?)`,
        accountId,
        accountId
      )

      for (const st of statementRows) {
        this.engine.run('DELETE FROM payment_allocations WHERE statement_id = ?', st.id)
        this.engine.run(
          'UPDATE repayment_payments SET reverses_payment_id = NULL WHERE statement_id = ? OR reverses_payment_id IN (SELECT id FROM repayment_payments WHERE statement_id = ?)',
          st.id,
          st.id
        )
        this.engine.run(
          'DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM repayment_payments WHERE statement_id = ?)',
          st.id
        )
        this.engine.run('DELETE FROM repayment_payments WHERE statement_id = ?', st.id)
        this.engine.run('DELETE FROM credit_card_statements WHERE id = ?', st.id)
      }

      for (const inst of instanceRows) {
        this.engine.run(
          'UPDATE repayment_payments SET reverses_payment_id = NULL WHERE obligation_instance_id = ? OR reverses_payment_id IN (SELECT id FROM repayment_payments WHERE obligation_instance_id = ?)',
          inst.id,
          inst.id
        )
        this.engine.run('DELETE FROM repayment_payments WHERE obligation_instance_id = ?', inst.id)
        this.engine.run('DELETE FROM obligation_instances WHERE id = ?', inst.id)
      }

      for (const ob of obligationRows) {
        this.engine.run('DELETE FROM recurring_obligations WHERE id = ?', ob.id)
      }

      for (const card of cardRows) {
        this.engine.run('DELETE FROM credit_cards WHERE id = ?', card.id)
      }

      for (const a of accountAssets) {
        this.engine.run('DELETE FROM quotes_cache WHERE asset_id = ?', a.id)
        this.engine.run('DELETE FROM income_announcements WHERE asset_id = ?', a.id)
        this.engine.run('DELETE FROM asset_taxonomy_assignments WHERE asset_id = ?', a.id)
        this.engine.run('DELETE FROM sip_plans WHERE asset_id = ?', a.id)
        this.engine.run('UPDATE recurring_obligations SET target_asset_id = NULL WHERE target_asset_id = ?', a.id)
        this.engine.run('DELETE FROM alert_rules WHERE asset_id = ?', a.id)
        this.engine.run('DELETE FROM calibration_entries WHERE asset_id = ?', a.id)
        this.engine.run('DELETE FROM position_entries WHERE asset_id = ?', a.id)
        this.engine.run('DELETE FROM assets WHERE id = ?', a.id)
      }

      this.engine.run('DELETE FROM sip_plans WHERE account_id = ?', accountId)
      this.engine.run('DELETE FROM alert_rules WHERE account_id = ?', accountId)
      this.engine.run('UPDATE import_rules SET action_account_id = NULL WHERE action_account_id = ?', accountId)
      this.engine.run('UPDATE contribution_limits SET linked_account_id = NULL WHERE linked_account_id = ?', accountId)
      this.engine.run('UPDATE calibration_entries SET linked_cash_account_id = NULL WHERE linked_cash_account_id = ?', accountId)
      this.engine.run('DELETE FROM position_entries WHERE account_id = ?', accountId)
      this.engine.run('DELETE FROM cash_checkpoints WHERE account_id = ?', accountId)
      this.engine.run('DELETE FROM cash_entries WHERE account_id = ?', accountId)
      this.engine.run('DELETE FROM accounts WHERE id = ?', accountId)
      const deletedLedgerEvents = this.deleteOrphanLedgerEvents()

      this.appendAuditLog(
        {
          action: 'delete_account_hard_delete',
          accountId,
          accountName: account.name,
          deletedAssets: accountAssets.length,
          deletedLedgerEvents,
          backupPath
        },
        nowIso
      )

      return {
        accountId,
        mode: 'hard_delete' as const,
        backupPath,
        deletedAssets: accountAssets.length,
        deletedLedgerEvents,
        completedAt: nowIso
      }
    })

    this.onMutated?.()
    return result
  }

  /**
   * 5. Saves a manual quote override into both `quotes_cache` (for all matching assets) and
   * `price_observations` so Data Health Center's manual-price repair immediately clears missing-price alerts.
   */
  public saveManualQuoteOverride(input: SaveManualQuoteOverrideInput): SaveManualQuoteOverrideResult {
    const symbol = input.symbol.trim().toUpperCase()
    const priceScaled = Math.trunc(input.priceScaled)
    if (!symbol) {
      throw new DbEngineError('VALIDATION_ERROR', 'symbol is required')
    }
    if (!Number.isSafeInteger(priceScaled) || priceScaled <= 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'priceScaled must be a positive safe integer')
    }

    const result = runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const asOfDate =
        input.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate)
          ? input.asOfDate
          : nowIso.slice(0, 10)
      const quoteAt = `${asOfDate}T16:00:00.000Z`

      const matchingAssets = input.market
        ? this.engine.all<AssetDbRow>(
            'SELECT id, symbol, market, asset_class, name, currency, price_unit, include_in_investment, account_id, group_id, instrument_id, archived FROM assets WHERE UPPER(symbol) = ? AND market = ?',
            symbol,
            input.market
          )
        : this.engine.all<AssetDbRow>(
            'SELECT id, symbol, market, asset_class, name, currency, price_unit, include_in_investment, account_id, group_id, instrument_id, archived FROM assets WHERE UPPER(symbol) = ?',
            symbol
          )

      const resolvedMarket: Market = input.market ?? matchingAssets[0]?.market ?? 'US'
      const resolvedPriceUnit: PriceUnit =
        input.priceUnit ??
        matchingAssets[0]?.price_unit ??
        (resolvedMarket === 'CN_OTC_FUND' ? 'unit_nav' : 'share')

      const updatedAssetIds: string[] = []
      for (const a of matchingAssets) {
        this.engine.run(
          `INSERT INTO quotes_cache (
            asset_id, official_price_scaled, prev_close_scaled, change_bps, currency, price_unit,
            quote_at, fetched_at, nav_date, source, manual_override_price_scaled, manual_override_at
          ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, 'manual_override', ?, ?)
          ON CONFLICT(asset_id) DO UPDATE SET
            official_price_scaled = excluded.official_price_scaled,
            currency = excluded.currency,
            quote_at = excluded.quote_at,
            fetched_at = excluded.fetched_at,
            nav_date = excluded.nav_date,
            source = 'manual_override',
            manual_override_price_scaled = excluded.manual_override_price_scaled,
            manual_override_at = excluded.manual_override_at`,
          a.id,
          priceScaled,
          input.currency,
          a.price_unit,
          quoteAt,
          nowIso,
          asOfDate,
          priceScaled,
          nowIso
        )
        updatedAssetIds.push(a.id)
      }

      const canonicalKey = `${resolvedMarket}:${symbol}:${input.currency}`
      const inst = this.engine.get<{ id: string }>(
        'SELECT id FROM instruments WHERE canonical_key = ? OR (UPPER(symbol) = ? AND market = ?) LIMIT 1',
        canonicalKey,
        symbol,
        resolvedMarket
      )
      let instrumentId: string
      if (inst) {
        instrumentId = inst.id
      } else {
        instrumentId = `inst-manual-${crypto.randomUUID()}`
        const inferredClass =
          resolvedMarket === 'CN_OTC_FUND'
            ? 'mutual_fund'
            : resolvedMarket === 'CN_A'
              ? 'equity_cn'
              : resolvedMarket === 'HK'
                ? 'equity_hk'
                : resolvedMarket === 'CRYPTO'
                  ? 'crypto'
                  : resolvedMarket === 'GOLD_CN' || resolvedMarket === 'GOLD_INTL'
                    ? 'gold'
                    : 'equity_us'
        this.engine.run(
          `INSERT INTO instruments (
            id, canonical_key, market, symbol, name, currency, price_unit, asset_class, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          instrumentId,
          canonicalKey,
          resolvedMarket,
          symbol,
          matchingAssets[0]?.name ?? symbol,
          input.currency,
          resolvedPriceUnit,
          inferredClass,
          nowIso,
          nowIso
        )
      }

      const obsId = `obs-manual-${crypto.randomUUID()}`
      this.engine.run(
        `INSERT INTO price_observations (
          id, instrument_id, trade_date, observed_at, first_available_at, price_scaled,
          prev_close_scaled, currency, price_unit, price_type, source, is_stale, is_manual, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 'manual', 'manual_override', 0, 1, ?)
        ON CONFLICT(instrument_id, trade_date, price_type) DO UPDATE SET
          price_scaled = excluded.price_scaled,
          observed_at = excluded.observed_at,
          currency = excluded.currency,
          is_stale = 0,
          is_manual = 1,
          source = 'manual_override'`,
        obsId,
        instrumentId,
        asOfDate,
        nowIso,
        nowIso,
        priceScaled,
        input.currency,
        resolvedPriceUnit,
        nowIso
      )

      return {
        symbol,
        market: resolvedMarket,
        priceScaled,
        currency: input.currency,
        asOfDate,
        updatedAssetIds,
        instrumentId,
        updatedAt: nowIso
      }
    })

    this.onMutated?.()
    return result
  }

  /**
   * 6. Records a credit-card charge or repayment into the ledger AND atomically updates
   * the linked `credit_card_statements` (`new_charges_minor` / `statement_total_minor` / `status`)
   * and `repayment_payments` / `payment_allocations`.
   */
  public recordCreditCardActivity(input: RecordCreditCardActivityInput): RecordCreditCardActivityResult {
    const accountId = input.accountId.trim()
    const amountMinor = Math.trunc(input.amountMinor)
    if (!accountId) {
      throw new DbEngineError('VALIDATION_ERROR', 'accountId is required')
    }
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw new DbEngineError('VALIDATION_ERROR', 'amountMinor must be a positive integer')
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
      throw new DbEngineError('VALIDATION_ERROR', 'date must be YYYY-MM-DD')
    }

    const result = runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const cardAccount = this.engine.get<AccountDbRow>(
        'SELECT id, name, account_type, default_currency, include_in_investment, group_id, archived FROM accounts WHERE id = ?',
        accountId
      )
      if (!cardAccount) {
        throw new DbEngineError('NOT_FOUND', `Credit card account "${accountId}" not found`)
      }

      const card = this.engine.get<CreditCardDbRow>(
        `SELECT id, account_id, card_name, currency, statement_day, due_day_type, due_day_value, due_month_offset, default_cash_account_id
         FROM credit_cards
         WHERE account_id = ?
         ORDER BY active DESC, id ASC
         LIMIT 1`,
        accountId
      )
      if (!card) {
        throw new DbEngineError('NOT_FOUND', `No credit card profile linked to account "${accountId}"`)
      }

      let stmt: StatementDbRow | undefined
      if (input.statementId?.trim()) {
        stmt = this.engine.get<StatementDbRow>(
          'SELECT * FROM credit_card_statements WHERE id = ? AND card_id = ?',
          input.statementId.trim(),
          card.id
        )
      }
      if (!stmt) {
        stmt = this.engine.get<StatementDbRow>(
          `SELECT * FROM credit_card_statements
           WHERE card_id = ? AND status IN ('open', 'billed', 'partial', 'overdue')
           ORDER BY statement_date DESC, cycle_key DESC
           LIMIT 1`,
          card.id
        )
      }
      if (!stmt) {
        stmt = this.engine.get<StatementDbRow>(
          `SELECT * FROM credit_card_statements
           WHERE card_id = ?
           ORDER BY statement_date DESC, cycle_key DESC
           LIMIT 1`,
          card.id
        )
      }
      if (!stmt) {
        const cycleKey = input.date.slice(0, 7)
        const [yy, mm] = cycleKey.split('-').map((n) => Number.parseInt(n, 10))
        const clampedStmtDay = Math.min(28, Math.max(1, card.statement_day))
        const stmtDate = `${cycleKey}-${String(clampedStmtDay).padStart(2, '0')}`
        const dueDateObj = new Date(Date.UTC(yy, mm - 1, clampedStmtDay + 20))
        const dueDate = dueDateObj.toISOString().slice(0, 10)
        const newStmtId = `stmt-auto-${crypto.randomUUID()}`
        this.engine.run(
          `INSERT INTO credit_card_statements (
            id, card_id, cycle_key, statement_date, due_date, currency, linked_cash_account_id_snapshot,
            prior_balance_carried_minor, new_charges_minor, adjustments_minor, statement_total_minor,
            unbilled_amount_minor, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 'open')`,
          newStmtId,
          card.id,
          cycleKey,
          stmtDate,
          dueDate,
          card.currency,
          card.default_cash_account_id
        )
        stmt = this.engine.get<StatementDbRow>(
          'SELECT * FROM credit_card_statements WHERE id = ?',
          newStmtId
        )!
      }

      const baseCurrency = this.getBaseCurrency()
      const txFxRateMicros = this.resolveFxToBaseMicros(input.currency, baseCurrency)
      const baseAmountMinor = convertMinorCurrency(amountMinor, input.currency, baseCurrency, txFxRateMicros)
      const seqInDay = this.nextSeqInDay(input.date)
      const ledgerEventId = `ev-cc-${crypto.randomUUID()}`
      const fingerprint = computeContentFingerprint({
        action: 'recordCreditCardActivity',
        accountId,
        cardId: card.id,
        statementId: stmt.id,
        kind: input.kind,
        amountMinor,
        date: input.date,
        seqInDay
      })

      const getActivePaidMinor = (stmtId: string): number => {
        const row = this.engine.get<{ paid: number | null }>(
          `SELECT COALESCE(SUM(pa.allocated_minor), 0) AS paid
           FROM payment_allocations pa
           INNER JOIN repayment_payments rp ON rp.id = pa.payment_id
           WHERE pa.statement_id = ? AND rp.status = 'active'`,
          stmtId
        )
        return row?.paid ?? 0
      }

      if (input.kind === 'charge') {
        this.engine.run(
          `INSERT INTO ledger_events (
            id, event_type, event_date, seq_in_day, source, content_fingerprint, note, tags_json, created_at
          ) VALUES (?, 'FEE', ?, ?, 'manual', ?, ?, '["credit_card_charge"]', ?)`,
          ledgerEventId,
          input.date,
          seqInDay,
          fingerprint,
          input.note?.trim() || `Credit card charge (${card.card_name})`,
          nowIso
        )

        this.engine.run(
          `INSERT INTO cash_entries (
            id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
            currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'settled', 'fee_tax')`,
          `ce-cc-${crypto.randomUUID()}`,
          ledgerEventId,
          cardAccount.id,
          cardAccount.group_id,
          cardAccount.include_in_investment,
          input.currency,
          -amountMinor,
          txFxRateMicros,
          -baseAmountMinor
        )

        const nextNewCharges = stmt.new_charges_minor + amountMinor
        const nextTotal = stmt.prior_balance_carried_minor + nextNewCharges + stmt.adjustments_minor
        const paidMinor = getActivePaidMinor(stmt.id)
        const nextStatus: StatementDbRow['status'] =
          paidMinor >= nextTotal
            ? 'paid'
            : paidMinor > 0
              ? 'partial'
              : stmt.status === 'paid'
                ? 'open'
                : stmt.status

        this.engine.run(
          `UPDATE credit_card_statements
           SET new_charges_minor = ?, statement_total_minor = ?, status = ?
           WHERE id = ?`,
          nextNewCharges,
          nextTotal,
          nextStatus,
          stmt.id
        )

        return {
          ledgerEventId,
          cardId: card.id,
          statementId: stmt.id,
          kind: 'charge' as const,
          amountMinor,
          currency: input.currency,
          newChargesMinor: nextNewCharges,
          statementTotalMinor: nextTotal,
          paidAmountMinor: paidMinor,
          remainingDueMinor: Math.max(0, nextTotal - paidMinor),
          statementStatus: nextStatus,
          recordedAt: nowIso
        }
      }

      const cashAccountId = input.fromCashAccountId?.trim() || card.default_cash_account_id
      const cashAccount = this.engine.get<AccountDbRow>(
        'SELECT id, name, account_type, default_currency, include_in_investment, group_id, archived FROM accounts WHERE id = ?',
        cashAccountId
      )
      if (!cashAccount) {
        throw new DbEngineError('NOT_FOUND', `Source cash account "${cashAccountId}" not found`)
      }

      this.engine.run(
        `INSERT INTO ledger_events (
          id, event_type, event_date, seq_in_day, source, content_fingerprint, note, tags_json, created_at
        ) VALUES (?, 'REPAYMENT', ?, ?, 'repayment', ?, ?, '["credit_card_repayment"]', ?)`,
        ledgerEventId,
        input.date,
        seqInDay,
        fingerprint,
        input.note?.trim() || `Credit card repayment (${card.card_name})`,
        nowIso
      )

      this.engine.run(
        `INSERT INTO cash_entries (
          id, event_id, account_id, group_id_snapshot, include_in_investment_snapshot,
          currency, amount_delta_minor, tx_fx_rate_micros, base_amount_minor, settlement_status, entry_role
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'settled', 'repayment')`,
        `ce-cc-out-${crypto.randomUUID()}`,
        ledgerEventId,
        cashAccount.id,
        cashAccount.group_id,
        cashAccount.include_in_investment,
        input.currency,
        -amountMinor,
        txFxRateMicros,
        -baseAmountMinor
      )

      const paymentId = `pay-cc-${crypto.randomUUID()}`
      const idempotencyKey = `cc-repay-${stmt.id}-${paymentId}`
      this.engine.run(
        `INSERT INTO repayment_payments (
          id, target_kind, statement_id, obligation_instance_id, cycle_key, ledger_event_id,
          idempotency_key, bill_currency, bill_offset_minor, cash_currency, cash_deducted_minor,
          fx_rate_micros, paid_at, status
        ) VALUES (?, 'card_statement', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        paymentId,
        stmt.id,
        stmt.cycle_key,
        ledgerEventId,
        idempotencyKey,
        stmt.currency,
        amountMinor,
        input.currency,
        amountMinor,
        FX_SCALE,
        `${input.date}T12:00:00.000Z`
      )

      this.engine.run(
        `INSERT INTO payment_allocations (payment_id, statement_id, allocated_minor)
         VALUES (?, ?, ?)`,
        paymentId,
        stmt.id,
        amountMinor
      )

      const paidMinor = getActivePaidMinor(stmt.id)
      const nextStatus: StatementDbRow['status'] =
        stmt.statement_total_minor > 0 && paidMinor >= stmt.statement_total_minor
          ? 'paid'
          : paidMinor > 0
            ? 'partial'
            : stmt.status

      this.engine.run(
        'UPDATE credit_card_statements SET status = ? WHERE id = ?',
        nextStatus,
        stmt.id
      )

      return {
        ledgerEventId,
        cardId: card.id,
        statementId: stmt.id,
        kind: 'repayment' as const,
        amountMinor,
        currency: input.currency,
        newChargesMinor: stmt.new_charges_minor,
        statementTotalMinor: stmt.statement_total_minor,
        paidAmountMinor: paidMinor,
        remainingDueMinor: Math.max(0, stmt.statement_total_minor - paidMinor),
        statementStatus: nextStatus,
        recordedAt: nowIso
      }
    })

    this.onMutated?.()
    return result
  }
}
