// CSV import deduplication, atomic batch commit, and versioned Import Rules CRUD helpers
// extracted from `portfolioRepo.ts` for Gildstep v1.6.0 modularization.

import type {
  AccountRecord,
  AccountType,
  AssetClass,
  AssetRecord,
  CalibrationEntryRecord,
  CreateImportRuleInput,
  CsvRowOverride,
  CurrencyCode,
  ImportFeeHandling,
  ImportRuleRecord,
  LedgerEventRecord,
  Market,
  PriceUnit,
  RepaymentPaymentRecord,
  UpdateImportRuleInput
} from '../../../shared/types/domain'
import { isNonInvestmentAssetClass } from '../../../shared/types/domain'
import type {
  CsvCommitImportInput,
  RecordTradeInput,
  UpsertAccountInput,
  UpsertAssetInput
} from '../../../shared/types/ipc'
import { FX_SCALE } from '../../../shared/engine/money'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import {
  buildCalibrationEventPlan,
  buildTradeEventPlan,
  collectCancelledEventIds,
  compareChronological,
  type LedgerWritePlan
} from '../../../shared/engine/ledger'
import { computeAssetPositions } from '../../../shared/engine/accounting'
import { buildContentFingerprint, buildExternalTxKey } from '../../../shared/engine/csvFingerprint'
import { checkBrokerImport } from '../brokerImportPolicy'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  POSITION_PRICED_EVENT_TYPES,
  mapImportRuleRow,
  translateEngineError,
  type ImportRuleRow,
  type LedgerDataSnapshot
} from './portfolioRowMappers'

export interface PortfolioImportDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getBaseCurrency: () => CurrencyCode
  loadAllLedgerData: () => LedgerDataSnapshot
  getAccountById: (id: string) => AccountRecord | null
  lookupHistoricalFxRate: (
    currency: CurrencyCode,
    eventDate: string,
    baseCurrency: CurrencyCode
  ) => { rateMicros: number } | null
  persistWritePlan: (
    plan: LedgerWritePlan,
    provenance?: {
      matchedRuleId?: string | null
      matchedRuleVersion?: number | null
      importPresetId?: string | null
    }
  ) => void
  syncSplitDeltasForAssets: (assetIds: Iterable<string>) => void
  markSnapshotsDirtyFrom: (fromDate: string) => void
  bumpDbLedgerGeneration: () => number
  /** A12 / P0-07: Optional entity upserters invoked inside the SAME CSV import transaction. */
  upsertAccountForImport?: (input: UpsertAccountInput) => AccountRecord
  upsertAssetForImport?: (input: UpsertAssetInput) => AssetRecord
  /** A20 / P0-17: Optional atomic sync emission hook per imported plan inside the SAME SQLite tx. */
  onImportedPlanCommitted?: (ctx: {
    plan: LedgerWritePlan
    sourceAccount: AccountRecord
    asset: AssetRecord | null
    linkCashAccount: boolean
  }) => void
}

// ---------------------------------------------------------------------------
// CSV Import Deduplication & Atomic Batch Commit
// ---------------------------------------------------------------------------

export function getExistingCsvDedupeSetsHelper(engine: SqliteEngine): {
  existingExternalKeys: Set<string>
  reversedExternalKeys: Set<string>
  existingFingerprints: Set<string>
} {
  // P1-03: SQLite UNIQUE index `idx_ledger_events_external_idempotency` still covers reversed
  // original rows! NEVER exclude reversed original events from `existingExternalKeys` so CSV
  // preview marks them cleanly as duplicates and commit never crashes with UNIQUE constraint failed.
  const rows = engine.all<{
    institution_code: string | null
    external_account_ref: string | null
    external_tx_id: string | null
    content_fingerprint: string
    is_reversed: number
  }>(
    `SELECT le.institution_code,
            le.external_account_ref,
            le.external_tx_id,
            le.content_fingerprint,
            CASE
              WHEN EXISTS (
                SELECT 1 FROM ledger_events rev
                WHERE rev.event_type = 'REVERSAL'
                  AND rev.reverses_event_id = le.id
              ) THEN 1
              ELSE 0
            END AS is_reversed
     FROM ledger_events le
     WHERE le.event_type != 'REVERSAL'`
  )
  const existingExternalKeys = new Set<string>()
  const reversedExternalKeys = new Set<string>()
  const existingFingerprints = new Set<string>()
  for (const r of rows) {
    const isReversed = Number(r.is_reversed) === 1
    const extKey = buildExternalTxKey(r.institution_code, r.external_account_ref, r.external_tx_id)
    if (extKey) {
      existingExternalKeys.add(extKey)
      if (isReversed) {
        reversedExternalKeys.add(extKey)
      }
    }
    if (!isReversed && r.content_fingerprint) {
      existingFingerprints.add(r.content_fingerprint)
    }
  }

  // Also include canonical CSV content fingerprints reconstructed from existing manual position events
  // Exclude Track B frozen flow rows (CONTRIBUTION / REDEMPTION) and REVERSALs (Invariant:)
  const posRows = engine.all<{
    account_id: string
    event_date: string
    event_type: LedgerEventRecord['eventType']
    symbol: string
    quantity_delta_scaled: number
    unit_price_scaled: number
    gross_amount_minor: number
    fee_minor: number
    tax_minor: number
    currency: CurrencyCode
  }>(
    `SELECT pe.account_id, le.event_date, le.event_type, a.symbol,
            pe.quantity_delta_scaled, pe.unit_price_scaled, pe.gross_amount_minor,
            pe.fee_minor, pe.tax_minor, pe.currency
     FROM position_entries pe
     JOIN ledger_events le ON le.id = pe.event_id
     JOIN assets a ON a.id = pe.asset_id
     WHERE le.event_type NOT IN ('REVERSAL', 'CONTRIBUTION', 'REDEMPTION')
       AND le.id NOT IN (
         SELECT reverses_event_id FROM ledger_events
         WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
       )`
  )
  for (const pr of posRows) {
    existingFingerprints.add(
      buildContentFingerprint({
        accountId: pr.account_id,
        eventDate: pr.event_date,
        eventType: pr.event_type,
        symbol: pr.symbol,
        quantityScaled: Math.abs(pr.quantity_delta_scaled),
        unitPriceScaled: pr.unit_price_scaled,
        grossAmountMinor: Math.abs(pr.gross_amount_minor),
        currency: pr.currency,
        feeMinor: Math.abs(pr.fee_minor),
        taxMinor: Math.abs(pr.tax_minor)
      })
    )
  }

  return { existingExternalKeys, reversedExternalKeys, existingFingerprints }
}

export function commitCsvImportHelper(
  deps: PortfolioImportDeps,
  input: CsvCommitImportInput
): {
  importedCount: number
  skippedCount: number
  createdAccountIds?: string[]
  createdAssetIds?: string[]
} {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      // Invariant: Load catalog & ledger state ONCE before the import loop
      const { existingExternalKeys } = getExistingCsvDedupeSetsHelper(deps.engine)
      const baseCurrency = deps.getBaseCurrency()
      const data = deps.loadAllLedgerData()
      const nowIso = deps.nowProvider().toISOString()

      const workingAccounts = [...data.accounts]
      const workingAssets = [...data.assets]
      const accountsById = new Map(workingAccounts.map((a) => [a.id, a]))
      // Invariant: Strict per-account asset map — NEVER borrow another account's asset
      const assetsByAccountAndSymbol = new Map<string, AssetRecord>()
      for (const a of workingAssets) {
        if (a.archived) continue
        const key = `${a.accountId}::${a.symbol.toUpperCase()}`
        if (!assetsByAccountAndSymbol.has(key)) {
          assetsByAccountAndSymbol.set(key, a)
        }
      }

      const maxSeqByDate = new Map<string, number>()
      for (const ev of data.events) {
        const prev = maxSeqByDate.get(ev.eventDate) ?? 0
        if (ev.seqInDay > prev) {
          maxSeqByDate.set(ev.eventDate, ev.seqInDay)
        }
      }
      const allocateSeqInDay = (eventDate: string): number => {
        const next = (maxSeqByDate.get(eventDate) ?? 0) + 1
        maxSeqByDate.set(eventDate, next)
        return next
      }

      const allEvents = [...data.events]
      const allPositionEntries = [...data.positionEntries]
      const allCashEntries = [...data.cashEntries]
      const allCalibrationEntries = [...data.calibrationEntries]
      const affectedAssetIds = new Set<string>()

      let importedCount = 0
      let skippedCount = 0
      const createdAccountIds: string[] = []
      const createdAssetIds: string[] = []
      let earliestDate: string | null = null
      const autoCreate = input.autoCreateMissingEntities === true

      const inferMarketAndClass = (
        symbol: string,
        currency: CurrencyCode,
        hintMarket?: Market,
        hintAssetClass?: AssetClass
      ): { market: Market; assetClass: AssetClass } => {
        const up = symbol.trim().toUpperCase()
        const guessedMarket: Market =
          hintMarket ??
          (/^(?:SH|SZ|BJ)?[.:]?\d{6}(?:\.(?:SH|SZ|SS|BJ))?$/.test(up)
            ? /^(?:51|52|56|58|15|16)\d{4}$/.test(up)
              ? 'CN_ETF'
              : 'CN_A'
            : /^\d{4,5}(?:\.HK)?$/.test(up) && currency === 'HKD'
              ? 'HK'
              : currency === 'USD'
                ? 'US'
                : currency === 'JPY'
                  ? 'JP'
                  : currency === 'KRW'
                    ? 'KR'
                    : currency === 'HKD'
                      ? 'HK'
                      : 'CN_A')
        const identity = normalizeInstrumentIdentity({
          symbol,
          market: guessedMarket,
          currency
        })
        const resolvedMarket = (hintMarket ?? identity.market) as Market
        let resolvedClass: AssetClass = hintAssetClass ?? 'equity_global'
        if (!hintAssetClass) {
          if (identity.assetType === 'etf') resolvedClass = 'etf'
          else if (identity.assetType === 'fund') resolvedClass = 'mutual_fund'
          else if (resolvedMarket === 'CN_A') resolvedClass = 'equity_cn'
          else if (resolvedMarket === 'HK') resolvedClass = 'equity_hk'
          else if (resolvedMarket === 'US') resolvedClass = 'equity_us'
          else if (resolvedMarket === 'GOLD_CN' || resolvedMarket === 'GOLD_INTL') resolvedClass = 'gold'
          else if (resolvedMarket === 'CRYPTO') resolvedClass = 'crypto'
          else if (resolvedMarket === 'CASH_FI') resolvedClass = 'fixed_income'
        }
        return { market: resolvedMarket, assetClass: resolvedClass }
      }

      // Optional row overrides (highest precedence)
      const overridesByRowIndex = new Map<number, CsvRowOverride>()
      for (const ov of input.rowOverrides ?? []) {
        overridesByRowIndex.set(ov.rowIndex, ov)
      }

      const resolveCsvRowHistoricalFx = (
        rowIndex: number,
        currency: CurrencyCode,
        eventDate: string,
        explicitRate: number | null | undefined
      ): number => {
        if (currency === baseCurrency) {
          return FX_SCALE
        }
        if (
          typeof explicitRate === 'number' &&
          Number.isSafeInteger(explicitRate) &&
          explicitRate > 0
        ) {
          return explicitRate
        }
        const historical = deps.lookupHistoricalFxRate(currency, eventDate, baseCurrency)
        if (historical && historical.rateMicros > 0) {
          return historical.rateMicros
        }
        throw new DbEngineError(
          'MISSING_HISTORICAL_FX',
          `CSV row ${rowIndex}: missing historical FX rate for ${currency}/${baseCurrency} on or before ${eventDate}; refusing silent spot fallback`
        )
      }

      // Sort chronologically so BUY precedes SELL within the same CSV batch
      const sortedRows = [...input.rows].sort((a, b) =>
        a.eventDate === b.eventDate
          ? a.rowIndex - b.rowIndex
          : a.eventDate.localeCompare(b.eventDate)
      )

      const checkedAccounts = new Set<string>()
      for (const rawRow of sortedRows) {
        const rowOverride = overridesByRowIndex.get(rawRow.rowIndex)
        if (rowOverride?.skip === true) {
          skippedCount += 1
          continue
        }

        const row = rowOverride
          ? {
              ...rawRow,
              eventType: rowOverride.eventType ?? rawRow.eventType,
              accountId: rowOverride.accountId ?? rawRow.accountId,
              repaymentResolution:
                rowOverride.repaymentResolution ?? rawRow.repaymentResolution,
              linkedPaymentId:
                rowOverride.linkedPaymentId !== undefined
                  ? rowOverride.linkedPaymentId
                  : rawRow.linkedPaymentId,
              txFxRateMicros:
                rowOverride.txFxRateMicros != null
                  ? rowOverride.txFxRateMicros
                  : rawRow.txFxRateMicros
            }
          : rawRow

        if (!checkedAccounts.has(row.accountId)) {
          checkBrokerImport(deps.engine, row.accountId, 'csv')
          checkedAccounts.add(row.accountId)
        }

        if (row.fxStatus === 'unsupported_currency' || row.unsupportedReason) {
          throw new DbEngineError(
            'UNSUPPORTED_ASSET',
            `CSV row ${row.rowIndex}: ${row.unsupportedReason ?? 'unsupported currency or derivative asset'}`
          )
        }

        const extKey = buildExternalTxKey(
          row.institutionCode,
          row.externalAccountRef,
          row.externalTxId
        )
        if (extKey && existingExternalKeys.has(extKey)) {
          skippedCount += 1
          continue
        }

        let sourceAccount = accountsById.get(row.accountId)
        if (!sourceAccount) {
          if (autoCreate && deps.upsertAccountForImport) {
            const defaultGroup =
              deps.engine.get<{ id: string }>(
                "SELECT id FROM portfolio_groups WHERE scope = 'investment' ORDER BY is_default DESC, sort_order ASC LIMIT 1"
              ) ??
              deps.engine.get<{ id: string }>(
                'SELECT id FROM portfolio_groups ORDER BY is_default DESC, sort_order ASC LIMIT 1'
              )
            const accType: AccountType = row.accountType ?? 'broker'
            sourceAccount = deps.upsertAccountForImport({
              id: row.accountId,
              name: row.accountName?.trim() || row.accountId,
              institution: row.institutionCode?.trim() || 'Imported',
              accountType: accType,
              defaultCurrency: row.currency,
              defaultTrackingMode: 'transactions_full',
              isLiquidCash:
                accType === 'bank' || accType === 'broker' || accType === 'cash_wallet',
              includeInInvestment: accType !== 'credit_card',
              groupId: defaultGroup?.id ?? 'grp-investment'
            })
            accountsById.set(sourceAccount.id, sourceAccount)
            workingAccounts.push(sourceAccount)
            createdAccountIds.push(sourceAccount.id)
          } else {
            throw new DbEngineError(
              'NOT_FOUND',
              `CSV row ${row.rowIndex}: account not found (${row.accountId})`
            )
          }
        }

        const provenance = {
          matchedRuleId: row.matchedRuleId ?? null,
          matchedRuleVersion: row.matchedRuleVersion ?? null,
          importPresetId: row.presetId ?? null
        }

        // Invariant:& R2 #27: Strict REPAYMENT resolution — support explicit 'skip' or explicit linkedPaymentId;
        // NEVER fuzzy match or silently downgrade to WITHDRAW!
        if (row.eventType === 'REPAYMENT') {
          const override = input.repaymentResolutions?.[row.rowIndex]
          const resolution = override?.resolution ?? row.repaymentResolution
          const linkedPaymentId = override?.linkedPaymentId ?? row.linkedPaymentId ?? null

          if (resolution === 'skip') {
            skippedCount += 1
            continue
          }

          if (!linkedPaymentId || resolution === 'new_unmatched') {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `CSV row ${row.rowIndex}: unmatched REPAYMENT row requires explicit linkedPaymentId or resolution='skip'; refusing fuzzy match or downgrade to WITHDRAW`
            )
          }

          const matched = deps.engine.get<{
            id: string
            ledger_event_id: string
            cash_currency: CurrencyCode
            cash_deducted_minor: number
            status: RepaymentPaymentRecord['status']
            account_id: string
            external_tx_id: string | null
          }>(
            `SELECT rp.id,
                    rp.ledger_event_id,
                    rp.cash_currency,
                    rp.cash_deducted_minor,
                    rp.status,
                    ce.account_id,
                    le.external_tx_id
             FROM repayment_payments rp
             JOIN ledger_events le ON le.id = rp.ledger_event_id
             JOIN cash_entries ce ON ce.event_id = le.id
             WHERE rp.id = ?
             LIMIT 1`,
            linkedPaymentId
          )

          if (!matched || matched.status !== 'active') {
            throw new DbEngineError(
              'NOT_FOUND',
              `CSV row ${row.rowIndex}: linked active repayment "${linkedPaymentId}" not found`
            )
          }
          if (
            matched.account_id !== row.accountId ||
            matched.cash_currency !== row.currency ||
            matched.cash_deducted_minor !== row.grossAmountMinor
          ) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `CSV row ${row.rowIndex}: linked repayment "${linkedPaymentId}" does not match row account, currency, or cash amount`
            )
          }
          if (
            matched.external_tx_id &&
            row.externalTxId &&
            matched.external_tx_id !== row.externalTxId
          ) {
            throw new DbEngineError(
              'CONFLICT',
              `CSV row ${row.rowIndex}: linked repayment "${linkedPaymentId}" is already bound to a different externalTxId`
            )
          }

          if (row.externalTxId && !matched.external_tx_id) {
            deps.engine.run(
              `UPDATE ledger_events
               SET institution_code = ?, external_account_ref = ?, external_tx_id = ?
               WHERE id = ?`,
              row.institutionCode,
              row.externalAccountRef,
              row.externalTxId,
              matched.ledger_event_id
            )
          }
          if (extKey) existingExternalKeys.add(extKey)
          skippedCount += 1
          continue
        }

        // Hardening: Shared executable contract for Track B CALIBRATION rows via calibration_entries
        if (row.eventType === 'CALIBRATION') {
          const trimmedSymbol = row.symbol.trim()
          if (!trimmedSymbol) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `CSV row ${row.rowIndex}: CALIBRATION row requires an active calibration asset symbol`
            )
          }
          const calAsset = assetsByAccountAndSymbol.get(
            `${row.accountId}::${trimmedSymbol.toUpperCase()}`
          )
          if (!calAsset) {
            throw new DbEngineError(
              'NOT_FOUND',
              `CSV row ${row.rowIndex}: active calibration asset "${trimmedSymbol}" not found in account "${row.accountId}"`
            )
          }
          if (calAsset.trackingMode !== 'calibration') {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `CSV row ${row.rowIndex}: asset "${calAsset.symbol}" uses ledger tracking mode and cannot accept CALIBRATION row`
            )
          }
          if (row.currency !== calAsset.currency) {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `CSV row ${row.rowIndex}: row currency "${row.currency}" does not match calibration asset "${calAsset.symbol}" currency "${calAsset.currency}"`
            )
          }
          const calFxRateMicros = resolveCsvRowHistoricalFx(
            row.rowIndex,
            row.currency,
            row.eventDate,
            row.txFxRateMicros
          )
          const seqInDay = allocateSeqInDay(row.eventDate)
          const { reversedEventIds: revSet } = collectCancelledEventIds(allEvents)
          let prevCal: CalibrationEntryRecord | null = null
          for (const c of allCalibrationEntries) {
            if (c.assetId !== calAsset.id || revSet.has(c.eventId)) continue
            if (
              c.observedDate < row.eventDate ||
              (c.observedDate === row.eventDate && c.seqInDay < seqInDay)
            ) {
              if (
                !prevCal ||
                compareChronological(
                  c.observedDate,
                  c.seqInDay,
                  c.id,
                  prevCal.observedDate,
                  prevCal.seqInDay,
                  prevCal.id
                ) > 0
              ) {
                prevCal = c
              }
            }
          }
          const calPlan = buildCalibrationEventPlan({
            input: {
              assetId: calAsset.id,
              entryKind: 'VALUATION',
              observedDate: row.eventDate,
              observedBalanceMinor: row.grossAmountMinor,
              principalCostMinor: prevCal?.principalCostMinor ?? row.grossAmountMinor,
              linkedCashAccountId: null,
              txFxRateMicros: calFxRateMicros,
              note: row.note
            },
            asset: calAsset,
            assetAccount: sourceAccount,
            linkedCashAccount: null,
            baseCurrency,
            seqInDay,
            previousCalibration: prevCal,
            source: 'csv',
            idGenerator: deps.idGenerator,
            nowIso
          })
          if (calPlan.events.length > 0) {
            calPlan.events[0] = {
              ...calPlan.events[0],
              institutionCode: row.institutionCode,
              externalAccountRef: row.externalAccountRef,
              externalTxId: row.externalTxId,
              contentFingerprint: row.contentFingerprint || calPlan.events[0].contentFingerprint
            }
          }
          deps.persistWritePlan(calPlan, provenance)
          allEvents.push(...calPlan.events)
          allPositionEntries.push(...calPlan.positionEntries)
          allCashEntries.push(...calPlan.cashEntries)
          allCalibrationEntries.push(...calPlan.calibrationEntries)
          if (extKey) existingExternalKeys.add(extKey)
          if (!earliestDate || row.eventDate < earliestDate) {
            earliestDate = row.eventDate
          }
          importedCount += 1
          continue
        }

        const isPureCashEvent =
          row.eventType === 'DEPOSIT' ||
          row.eventType === 'WITHDRAW' ||
          (row.eventType === 'FEE' && row.symbol.trim() === '')

        let asset: AssetRecord | null = null
        if (!isPureCashEvent) {
          let foundAsset = assetsByAccountAndSymbol.get(
            `${row.accountId}::${row.symbol.trim().toUpperCase()}`
          )
          if (!foundAsset) {
            if (autoCreate && deps.upsertAssetForImport && row.symbol.trim().length > 0) {
              const inferred = inferMarketAndClass(
                row.symbol.trim(),
                row.currency,
                row.market,
                row.assetClass
              )
              const priceUnit: PriceUnit =
                inferred.market === 'GOLD_CN'
                  ? 'gram'
                  : inferred.market === 'GOLD_INTL'
                    ? 'oz'
                    : inferred.market === 'CN_OTC_FUND' || inferred.assetClass === 'mutual_fund'
                      ? 'unit_nav'
                      : inferred.market === 'CRYPTO'
                        ? 'coin'
                        : inferred.market === 'CASH_FI'
                          ? 'fiat'
                          : 'share'
              const includeInInv = isNonInvestmentAssetClass(inferred.assetClass)
                ? false
                : sourceAccount.includeInInvestment
              foundAsset = deps.upsertAssetForImport({
                symbol: row.symbol.trim(),
                market: inferred.market,
                assetClass: inferred.assetClass,
                name: row.assetName?.trim() || row.symbol.trim(),
                currency: row.currency,
                priceUnit,
                quoteMode: 'auto',
                trackingMode: 'ledger',
                includeInInvestment: includeInInv,
                accountId: sourceAccount.id,
                groupId: sourceAccount.groupId
              })
              assetsByAccountAndSymbol.set(
                `${sourceAccount.id}::${foundAsset.symbol.trim().toUpperCase()}`,
                foundAsset
              )
              assetsByAccountAndSymbol.set(
                `${row.accountId}::${row.symbol.trim().toUpperCase()}`,
                foundAsset
              )
              workingAssets.push(foundAsset)
              createdAssetIds.push(foundAsset.id)
            } else {
              throw new DbEngineError(
                'NOT_FOUND',
                `CSV row ${row.rowIndex}: active asset symbol "${row.symbol}" not found in account "${row.accountId}"`
              )
            }
          }
          if (foundAsset.trackingMode !== 'ledger') {
            throw new DbEngineError(
              'VALIDATION_ERROR',
              `CSV row ${row.rowIndex}: asset "${foundAsset.symbol}" uses calibration mode and cannot accept CSV trade "${row.eventType}"`
            )
          }
          asset = foundAsset
        }

        // Spec §4.1: If CSV imports BUY with linkCashAccount = false, classify as LEGACY_MATCHED
        const normalizedType: RecordTradeInput['eventType'] =
          row.eventType === 'BUY' && !input.linkCashAccount
            ? 'LEGACY_MATCHED'
            : (row.eventType as RecordTradeInput['eventType'])

        if (
          asset &&
          normalizedType !== 'CALIBRATE_SHARES' &&
          POSITION_PRICED_EVENT_TYPES.has(normalizedType) &&
          row.currency !== asset.currency
        ) {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `CSV row ${row.rowIndex}: row currency "${row.currency}" does not match asset "${asset.symbol}" currency "${asset.currency}"`
          )
        }

        // Schema v3 strict historical FX resolution: explicit override/row FX -> historical fx_history <= eventDate -> THROW MISSING_HISTORICAL_FX (NEVER spot fallback!)
        const txFxRateMicros = resolveCsvRowHistoricalFx(
          row.rowIndex,
          row.currency,
          row.eventDate,
          row.txFxRateMicros
        )

        const seqInDay = allocateSeqInDay(row.eventDate)
        let currentPositionQtyScaled: number | undefined
        let currentPositionCostBasisMinor: number | undefined
        if (
          asset &&
          (normalizedType === 'SELL' ||
            normalizedType === 'SPLIT' ||
            normalizedType === 'TRANSFER_INTERNAL')
        ) {
          const posList = computeAssetPositions(
            [asset],
            allEvents,
            allPositionEntries,
            allCalibrationEntries,
            data.quotes,
            data.fxRateMap,
            baseCurrency,
            {
              accounts: data.accounts,
              cashEntries: allCashEntries,
              asOfCutoff: { date: row.eventDate, seqInDay, inclusive: false }
            }
          )
          currentPositionQtyScaled = posList[0]?.quantityScaled ?? 0
          currentPositionCostBasisMinor = posList[0]?.costBasisMinor ?? 0
        }

        const plan = buildTradeEventPlan({
          input: {
            eventType: normalizedType,
            eventDate: row.eventDate,
            accountId: row.accountId,
            assetId: asset?.id ?? null,
            cashAccountId: row.accountId,
            linkCashAccount:
              normalizedType === 'OPENING_POSITION' ||
              normalizedType === 'LEGACY_MATCHED' ||
              normalizedType === 'TRANSFER_EXTERNAL'
                ? false
                : input.linkCashAccount,
            quantityScaled: row.quantityScaled,
            unitPriceScaled: row.unitPriceScaled,
            grossAmountMinor: row.grossAmountMinor,
            feeMinor: row.feeMinor,
            taxMinor: row.taxMinor,
            currency: row.currency,
            txFxRateMicros,
            costBasisOverrideMinor:
              normalizedType === 'LEGACY_MATCHED'
                ? row.grossAmountMinor + row.feeMinor + row.taxMinor
                : null,
            note: row.note
          },
          sourceAccount,
          cashAccount: sourceAccount,
          targetAccount: null,
          asset,
          targetAsset: null,
          baseCurrency,
          seqInDay,
          currentPositionQtyScaled,
          currentPositionCostBasisMinor,
          source: 'csv',
          institutionCode: row.institutionCode,
          externalAccountRef: row.externalAccountRef,
          externalTxId: row.externalTxId,
          idGenerator: deps.idGenerator,
          nowIso
        })

        if (row.contentFingerprint && plan.events.length > 0) {
          plan.events[0] = {
            ...plan.events[0],
            contentFingerprint: row.contentFingerprint
          }
        }

        deps.persistWritePlan(plan, provenance)
        deps.onImportedPlanCommitted?.({
          plan,
          sourceAccount,
          asset,
          linkCashAccount:
            normalizedType === 'OPENING_POSITION' ||
            normalizedType === 'LEGACY_MATCHED' ||
            normalizedType === 'TRANSFER_EXTERNAL'
              ? false
              : input.linkCashAccount
        })

        // Keep in-memory ledger state up to date for subsequent rows & final batch verification
        allEvents.push(...plan.events)
        allPositionEntries.push(...plan.positionEntries)
        allCashEntries.push(...plan.cashEntries)
        allCalibrationEntries.push(...plan.calibrationEntries)
        for (const pe of plan.positionEntries) {
          affectedAssetIds.add(pe.assetId)
        }
        // Account for multi-event plans (e.g. DRIP consumes seqInDay + 1)
        for (const ev of plan.events) {
          const curMax = maxSeqByDate.get(ev.eventDate) ?? 0
          if (ev.seqInDay > curMax) {
            maxSeqByDate.set(ev.eventDate, ev.seqInDay)
          }
        }

        if (extKey) existingExternalKeys.add(extKey)
        if (!earliestDate || row.eventDate < earliestDate) {
          earliestDate = row.eventDate
        }
        importedCount += 1
      }

      // Single end-of-batch split sync & full chronological oversell verification across all affected assets
      if (affectedAssetIds.size > 0) {
        deps.syncSplitDeltasForAssets(affectedAssetIds)
        const affectedAssets = data.assets.filter((a) => affectedAssetIds.has(a.id))
        computeAssetPositions(
          affectedAssets,
          allEvents,
          allPositionEntries,
          allCalibrationEntries,
          data.quotes,
          data.fxRateMap,
          baseCurrency,
          { accounts: data.accounts, cashEntries: allCashEntries }
        )
      }

      if (earliestDate) {
        deps.markSnapshotsDirtyFrom(earliestDate)
      }
      if (importedCount > 0) {
        deps.bumpDbLedgerGeneration()
      }

      if (autoCreate) {
        return { importedCount, skippedCount, createdAccountIds, createdAssetIds }
      }
      return { importedCount, skippedCount }
    })
  } catch (err) {
    translateEngineError(err)
  }
}

// ---------------------------------------------------------------------------
// Schema v3: Import Rules CRUD (Deterministic, ReDoS-Free, Versioned)
// ---------------------------------------------------------------------------

export function listImportRulesHelper(engine: SqliteEngine): ImportRuleRecord[] {
  return engine
    .all<ImportRuleRow>('SELECT * FROM import_rules ORDER BY priority ASC, id ASC')
    .map(mapImportRuleRow)
}

export function createImportRuleHelper(
  deps: Pick<
    PortfolioImportDeps,
    'engine' | 'writeGate' | 'nowProvider' | 'idGenerator' | 'getAccountById'
  >,
  input: CreateImportRuleInput
): ImportRuleRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const name = input.name.trim()
    const pattern = input.pattern.trim()
    if (!name || !pattern) {
      throw new DbEngineError('VALIDATION_ERROR', 'Import rule name and pattern are required')
    }
    const actionFeeHandling: ImportFeeHandling = input.actionFeeHandling ?? 'source_included'
    const actionFeeBps = input.actionFeeBps ?? null
    if (
      actionFeeHandling === 'rule_added_bps' &&
      (actionFeeBps === null ||
        !Number.isSafeInteger(actionFeeBps) ||
        actionFeeBps <= 0 ||
        actionFeeBps > 10_000)
    ) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'actionFeeBps must be between 1 and 10000 when actionFeeHandling is "rule_added_bps"'
      )
    }
    if (input.actionAccountId) {
      const acct = deps.getAccountById(input.actionAccountId)
      if (!acct) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Import rule actionAccountId not found: ${input.actionAccountId}`
        )
      }
    }

    const id = deps.idGenerator()
    const nowIso = deps.nowProvider().toISOString()
    const institutionFilter =
      input.institutionFilter && input.institutionFilter.trim().length > 0
        ? input.institutionFilter.trim()
        : null

    deps.engine.run(
      `INSERT INTO import_rules (
        id, name, enabled, priority, institution_filter, match_field, match_operator,
        pattern, action_event_type, action_account_id, action_fee_handling,
        action_fee_bps, action_note_append, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      id,
      name,
      (input.enabled ?? true) ? 1 : 0,
      input.priority ?? 100,
      institutionFilter,
      input.matchField,
      input.matchOperator,
      pattern,
      input.actionEventType ?? null,
      input.actionAccountId ?? null,
      actionFeeHandling,
      actionFeeBps,
      input.actionNoteAppend ?? null,
      nowIso,
      nowIso
    )
    return mapImportRuleRow(
      deps.engine.get<ImportRuleRow>('SELECT * FROM import_rules WHERE id = ?', id)!
    )
  })
}

export function updateImportRuleHelper(
  deps: Pick<PortfolioImportDeps, 'engine' | 'writeGate' | 'nowProvider' | 'getAccountById'>,
  input: UpdateImportRuleInput
): ImportRuleRecord {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const existing = deps.engine.get<ImportRuleRow>(
      'SELECT * FROM import_rules WHERE id = ?',
      input.id
    )
    if (!existing) {
      throw new DbEngineError('NOT_FOUND', `Import rule not found: ${input.id}`)
    }

    const name = input.name !== undefined ? input.name.trim() : existing.name
    const pattern = input.pattern !== undefined ? input.pattern.trim() : existing.pattern
    if (!name || !pattern) {
      throw new DbEngineError('VALIDATION_ERROR', 'Import rule name and pattern cannot be empty')
    }

    const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled
    const priority = input.priority ?? existing.priority
    const institutionFilter =
      input.institutionFilter !== undefined
        ? input.institutionFilter && input.institutionFilter.trim().length > 0
          ? input.institutionFilter.trim()
          : null
        : existing.institution_filter
    const matchField = input.matchField ?? existing.match_field
    const matchOperator = input.matchOperator ?? existing.match_operator
    const actionEventType =
      input.actionEventType !== undefined ? input.actionEventType : existing.action_event_type
    const actionAccountId =
      input.actionAccountId !== undefined ? input.actionAccountId : existing.action_account_id
    const actionFeeHandling = input.actionFeeHandling ?? existing.action_fee_handling
    const actionFeeBps =
      input.actionFeeBps !== undefined ? input.actionFeeBps : existing.action_fee_bps
    const actionNoteAppend =
      input.actionNoteAppend !== undefined ? input.actionNoteAppend : existing.action_note_append

    if (
      actionFeeHandling === 'rule_added_bps' &&
      (actionFeeBps === null ||
        !Number.isSafeInteger(actionFeeBps) ||
        actionFeeBps <= 0 ||
        actionFeeBps > 10_000)
    ) {
      throw new DbEngineError(
        'VALIDATION_ERROR',
        'actionFeeBps must be between 1 and 10000 when actionFeeHandling is "rule_added_bps"'
      )
    }
    if (actionAccountId) {
      const acct = deps.getAccountById(actionAccountId)
      if (!acct) {
        throw new DbEngineError(
          'NOT_FOUND',
          `Import rule actionAccountId not found: ${actionAccountId}`
        )
      }
    }

    const nextVersion = existing.version + 1
    const nowIso = deps.nowProvider().toISOString()

    deps.engine.run(
      `UPDATE import_rules
       SET name = ?,
           enabled = ?,
           priority = ?,
           institution_filter = ?,
           match_field = ?,
           match_operator = ?,
           pattern = ?,
           action_event_type = ?,
           action_account_id = ?,
           action_fee_handling = ?,
           action_fee_bps = ?,
           action_note_append = ?,
           version = ?,
           updated_at = ?
       WHERE id = ?`,
      name,
      enabled,
      priority,
      institutionFilter,
      matchField,
      matchOperator,
      pattern,
      actionEventType,
      actionAccountId,
      actionFeeHandling,
      actionFeeBps,
      actionNoteAppend,
      nextVersion,
      nowIso,
      existing.id
    )

    return mapImportRuleRow(
      deps.engine.get<ImportRuleRow>('SELECT * FROM import_rules WHERE id = ?', existing.id)!
    )
  })
}

export function deleteImportRuleHelper(
  deps: Pick<PortfolioImportDeps, 'engine' | 'writeGate'>,
  ruleId: string
): { deleted: boolean } {
  return runAtomicWrite(deps.engine, deps.writeGate, () => {
    const res = deps.engine.run('DELETE FROM import_rules WHERE id = ?', ruleId)
    return { deleted: Number(res.changes) > 0 }
  })
}
