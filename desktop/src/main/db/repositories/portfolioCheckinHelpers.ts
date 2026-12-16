// Schema v3 Quick Monthly Check-in draft assembly and idempotent atomic batch commit helpers
// extracted from `portfolioRepo.ts` for Gildstep v1.6.0 modularization.

import type {
  AccountRecord,
  AssetRecord,
  CalibrationEntryRecord,
  CashAccountBalance,
  CashCheckpointRecord,
  CurrencyCode,
  FxRateRecord,
  PortfolioSnapshotRecord,
  QuickCheckinCalibrationItem,
  QuickCheckinCardItem,
  QuickCheckinCashItem,
  QuickCheckinCommitInput,
  QuickCheckinCommitResult,
  QuickCheckinDraft
} from '../../../shared/types/domain'
import { FX_SCALE, convertMinorCurrency, toSafeNumber } from '../../../shared/engine/money'
import {
  buildCalibrationEventPlan,
  buildCashCheckpointPlan,
  collectCancelledEventIds,
  compareChronological,
  computeAllCashAccountBalances,
  computeContentFingerprint,
  effectiveAssetGroupId,
  effectiveAssetIncludeInInvestment,
  type LedgerWritePlan
} from '../../../shared/engine/ledger'
import { computeStatementDates, parseIsoDate } from '../../../shared/engine/obligations'
import { getAppLocale } from '../../../shared/i18n/locale'
import { computeQuickCheckinPreview } from '../../../shared/engine/checkin'
import { DbEngineError, type SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import {
  mapCalibrationRow,
  translateEngineError,
  type CalibrationEntryRow,
  type CardRow,
  type CheckinBatchRow,
  type LedgerDataSnapshot,
  type StatementRow
} from './portfolioRowMappers'

export interface PortfolioCheckinDeps {
  engine: SqliteEngine
  writeGate?: RepositoryWriteGate
  nowProvider: () => Date
  idGenerator: () => string
  getLedgerGenerationCallback?: () => number
  getCurrentLedgerGeneration: () => number
  bumpDbLedgerGeneration: () => number
  getBaseCurrency: () => CurrencyCode
  loadAllLedgerData: () => LedgerDataSnapshot
  getFxRates: () => FxRateRecord[]
  getAssetById: (id: string) => AssetRecord | null
  getAccountById: (id: string) => AccountRecord | null
  resolveTxFxForDate: (
    currency: CurrencyCode,
    baseCurrency: CurrencyCode,
    eventDate: string,
    liveFxRates: readonly FxRateRecord[]
  ) => number | null
  nextSeqInDay: (eventDate: string) => number
  persistWritePlan: (plan: LedgerWritePlan) => void
  markSnapshotsDirtyFrom: (fromDate: string) => void
  recordDailySnapshot: (asOfDate?: string) => PortfolioSnapshotRecord[]
}

export function getQuickCheckinDraftHelper(
  deps: Pick<PortfolioCheckinDeps, 'engine' | 'getCurrentLedgerGeneration' | 'loadAllLedgerData'>,
  asOfDate: string
): QuickCheckinDraft {
  try {
    parseIsoDate(asOfDate)
  } catch {
    throw new DbEngineError(
      'VALIDATION_ERROR',
      `Invalid asOfDate for quick check-in draft: "${asOfDate}"`
    )
  }

  const baseGeneration = deps.getCurrentLedgerGeneration()
  const data = deps.loadAllLedgerData()
  const accountsById = new Map(data.accounts.map((a) => [a.id, a]))
  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(data.events, asOfDate)

  // 1. Cash items (active liquid non-card accounts + any active account-currency pairs with balances)
  const cashBalances = computeAllCashAccountBalances(
    data.accounts,
    data.events,
    data.cashCheckpoints,
    data.cashEntries,
    asOfDate
  )
  const balanceByKey = new Map<string, CashAccountBalance>()
  for (const bal of cashBalances) {
    balanceByKey.set(`${bal.accountId}:${bal.currency}`, bal)
  }

  const latestCheckpointByKey = new Map<string, CashCheckpointRecord>()
  for (const cp of data.cashCheckpoints) {
    if (cp.observedDate > asOfDate) continue
    if (reversedEventIds.has(cp.eventId) || reversalEventIds.has(cp.eventId)) continue
    const key = `${cp.accountId}:${cp.currency}`
    const prev = latestCheckpointByKey.get(key)
    if (
      !prev ||
      compareChronological(
        cp.observedDate,
        cp.seqInDay,
        cp.id,
        prev.observedDate,
        prev.seqInDay,
        prev.id
      ) > 0
    ) {
      latestCheckpointByKey.set(key, cp)
    }
  }

  const cashTargetKeys = new Map<string, { account: AccountRecord; currency: CurrencyCode }>()
  for (const acc of data.accounts) {
    if (acc.archived || acc.accountType === 'credit_card') continue
    if (acc.isLiquidCash) {
      cashTargetKeys.set(`${acc.id}:${acc.defaultCurrency}`, {
        account: acc,
        currency: acc.defaultCurrency
      })
    }
  }
  for (const bal of cashBalances) {
    const acc = accountsById.get(bal.accountId)
    if (!acc || acc.archived || acc.accountType === 'credit_card') continue
    cashTargetKeys.set(`${bal.accountId}:${bal.currency}`, {
      account: acc,
      currency: bal.currency
    })
  }

  const cashItems: QuickCheckinCashItem[] = Array.from(cashTargetKeys.entries())
    .map(([key, { account, currency }]): QuickCheckinCashItem => {
      const bal = balanceByKey.get(key)
      const latestCp = latestCheckpointByKey.get(key) ?? null
      const currentComputedTotalMinor = bal?.totalMinor ?? 0
      const lastFrozenMinor = bal?.frozenMinor ?? latestCp?.frozenBalanceMinor ?? 0
      const currentAvailableMinor =
        bal?.availableMinor ??
        toSafeNumber(
          BigInt(currentComputedTotalMinor) - BigInt(lastFrozenMinor),
          'currentAvailableMinor'
        )
      return {
        accountId: account.id,
        accountName: account.name,
        institution: account.institution,
        currency,
        lastObservedDate: latestCp?.observedDate ?? null,
        lastObservedTotalMinor: latestCp?.observedTotalBalanceMinor ?? null,
        lastFrozenMinor,
        currentComputedTotalMinor,
        currentAvailableMinor,
        expectedPriorTotalMinor: currentComputedTotalMinor,
        expectedPriorFrozenMinor: lastFrozenMinor
      }
    })
    .sort((a, b) => {
      if (a.accountName !== b.accountName) return a.accountName.localeCompare(b.accountName)
      if (a.accountId !== b.accountId) return a.accountId.localeCompare(b.accountId)
      return a.currency.localeCompare(b.currency)
    })

  // 2. Calibration items (all active Track B calibration assets)
  const latestCalByAssetId = new Map<string, CalibrationEntryRecord>()
  for (const cal of data.calibrationEntries) {
    if (cal.observedDate > asOfDate) continue
    if (reversedEventIds.has(cal.eventId) || reversalEventIds.has(cal.eventId)) continue
    const prev = latestCalByAssetId.get(cal.assetId)
    if (
      !prev ||
      compareChronological(
        cal.observedDate,
        cal.seqInDay,
        cal.id,
        prev.observedDate,
        prev.seqInDay,
        prev.id
      ) > 0
    ) {
      latestCalByAssetId.set(cal.assetId, cal)
    }
  }

  const calibrationItems: QuickCheckinCalibrationItem[] = data.assets
    .filter((a) => !a.archived && a.trackingMode === 'calibration')
    .map((asset): QuickCheckinCalibrationItem => {
      const account = accountsById.get(asset.accountId)
      const latestCal = latestCalByAssetId.get(asset.id) ?? null
      const isDepositOrFixed =
        asset.assetClass === 'fixed_income' ||
        asset.assetClass === 'bank_wealth' ||
        asset.market === 'CASH_FI'
      return {
        assetId: asset.id,
        assetName: asset.name,
        symbol: asset.symbol,
        assetClass: asset.assetClass,
        accountId: asset.accountId,
        accountName: account?.name ?? '',
        currency: asset.currency,
        lastObservedDate: latestCal?.observedDate ?? null,
        lastObservedBalanceMinor: latestCal?.observedBalanceMinor ?? null,
        lastPrincipalCostMinor: latestCal?.principalCostMinor ?? null,
        expectedPriorBalanceMinor: latestCal?.observedBalanceMinor ?? 0,
        isDepositOrFixed
      }
    })
    .sort((a, b) => {
      if (a.assetName !== b.assetName) return a.assetName.localeCompare(b.assetName)
      return a.assetId.localeCompare(b.assetId)
    })

  // 3. Credit card items (all active credit cards for current cycle of asOfDate)
  const { year, month } = parseIsoDate(asOfDate)
  const cycleKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
  const cardRows = deps.engine.all<CardRow>(
    'SELECT * FROM credit_cards WHERE active = 1 ORDER BY issuer ASC, card_name ASC, id ASC'
  )
  const stmtByCardId = new Map<string, StatementRow>()
  for (const st of deps.engine.all<StatementRow>(
    'SELECT * FROM credit_card_statements WHERE cycle_key = ?',
    cycleKey
  )) {
    stmtByCardId.set(st.card_id, st)
  }

  const cardItems: QuickCheckinCardItem[] = cardRows.map((c): QuickCheckinCardItem => {
    const stmt = stmtByCardId.get(c.id) ?? null
    const cycleDates = computeStatementDates(
      {
        statementDay: c.statement_day,
        dueDayType: c.due_day_type,
        dueDayValue: c.due_day_value,
        dueMonthOffset: c.due_month_offset,
        calendarTz: c.calendar_tz
      },
      year,
      month
    )
    const hasFormalStatement =
      stmt !== null &&
      (stmt.status !== 'open' ||
        stmt.new_charges_minor > 0 ||
        stmt.prior_balance_carried_minor > 0 ||
        stmt.statement_total_minor > 0)
    return {
      cardId: c.id,
      cardName: c.card_name,
      issuer: c.issuer,
      last4: c.last4,
      currency: c.currency,
      cycleKey,
      statementId: stmt?.id ?? null,
      statementStatus: stmt?.status ?? null,
      statementDate: stmt?.statement_date ?? cycleDates.statementDate,
      dueDate: stmt?.due_date ?? cycleDates.dueDate,
      priorBalanceCarriedMinor: stmt?.prior_balance_carried_minor ?? 0,
      // Include adjustments_minor inside newChargesMinor so priorBalanceCarried + newCharges === statementTotal
      newChargesMinor: stmt ? stmt.new_charges_minor + stmt.adjustments_minor : 0,
      statementTotalMinor: stmt?.statement_total_minor ?? 0,
      currentUnbilledMinor: stmt?.unbilled_amount_minor ?? 0,
      unbilledObservedAt: stmt?.unbilled_observed_at ?? null,
      unbilledIncludesPrepayment: Number(stmt?.unbilled_includes_prepayment ?? 0) === 1,
      hasFormalStatement
    }
  })

  return {
    asOfDate,
    baseGeneration,
    cashItems,
    calibrationItems,
    cardItems
  }
}

export function commitQuickCheckinBatchHelper(
  deps: PortfolioCheckinDeps,
  input: QuickCheckinCommitInput
): QuickCheckinCommitResult {
  try {
    return runAtomicWrite(deps.engine, deps.writeGate, () => {
      const trimmedKey = input.idempotencyKey?.trim() ?? ''
      if (trimmedKey.length === 0) {
        throw new DbEngineError(
          'VALIDATION_ERROR',
          'Quick check-in batch commit requires a non-empty idempotencyKey'
        )
      }

      // 1. Idempotency replay check FIRST (safe even after generation has advanced!)
      const existingBatch = deps.engine.get<CheckinBatchRow>(
        'SELECT * FROM checkin_batches WHERE idempotency_key = ?',
        trimmedKey
      )
      if (existingBatch) {
        const parsed = JSON.parse(existingBatch.result_json) as QuickCheckinCommitResult
        return {
          ...parsed,
          idempotentReplay: true
        }
      }

      // 2. Build authoritative write-locked draft & run pure validation (optimistic concurrency + baselines + invariants)
      const draft = getQuickCheckinDraftHelper(deps, input.asOfDate)
      const preview = computeQuickCheckinPreview(draft, input)
      if (!preview.ok) {
        const staleGenErr = preview.errors.find((e) => e.code === 'STALE_GENERATION')
        if (staleGenErr) {
          throw new DbEngineError('STALE_GENERATION', staleGenErr.message)
        }
        const staleBaseErr = preview.errors.find((e) => e.code === 'STALE_BASELINE')
        if (staleBaseErr) {
          throw new DbEngineError('CONFLICT', staleBaseErr.message)
        }
        throw new DbEngineError(
          'VALIDATION_ERROR',
          preview.errors.map((e) => `${e.section}:${e.targetKey}: ${e.message}`).join('; ')
        )
      }

      const baseCurrency = deps.getBaseCurrency()
      const nowIso = deps.nowProvider().toISOString()
      const liveFxMap = new Map(deps.getFxRates().map((f) => [f.pair, f]))

      const createdEventIds: string[] = []
      let calibrationUpdatedCount = 0
      let cashUpdatedCount = 0
      let cardUpdatedCount = 0

      const calPreviewByAssetId = new Map(
        preview.calibrationPreviews.map((p) => [p.assetId, p])
      )

      // 3a. Execute calibration updates FIRST (so linked cash flows precede cash checkpoints in seq_in_day!)
      for (const update of input.calibrationUpdates) {
        if (update.unchanged) continue

        const asset = deps.getAssetById(update.assetId)
        if (!asset) {
          throw new DbEngineError('NOT_FOUND', `Calibration asset not found: ${update.assetId}`)
        }
        if (asset.trackingMode !== 'calibration') {
          throw new DbEngineError(
            'VALIDATION_ERROR',
            `Asset "${asset.symbol}" is not a Track B calibration asset`
          )
        }
        const assetAccount = deps.getAccountById(asset.accountId)
        if (!assetAccount) {
          throw new DbEngineError('NOT_FOUND', `Asset account not found: ${asset.accountId}`)
        }
        const linkedCashAccount = update.linkedCashAccountId
          ? deps.getAccountById(update.linkedCashAccountId)
          : null
        if (update.linkedCashAccountId && !linkedCashAccount) {
          throw new DbEngineError(
            'NOT_FOUND',
            `Linked cash account not found: ${update.linkedCashAccountId}`
          )
        }

        let txFxRateMicros = FX_SCALE
        if (asset.currency !== baseCurrency) {
          const resolvedFx = deps.resolveTxFxForDate(
            asset.currency,
            baseCurrency,
            input.asOfDate,
            Array.from(liveFxMap.values())
          )
          if (resolvedFx === null) {
            throw new DbEngineError(
              'MISSING_HISTORICAL_FX',
              `Missing historical FX rate for ${asset.currency}/${baseCurrency} on or before ${input.asOfDate}; refusing silent spot fallback`
            )
          }
          txFxRateMicros = resolvedFx
        }

        const calPrev = calPreviewByAssetId.get(asset.id)!
        const principalDelta = update.principalDeltaMinor ?? 0
        const maturedInterest = update.maturedInterestMinor ?? 0
        const nextPrincipal = calPrev.nextPrincipalCostMinor
        const finalObserved = update.observedBalanceMinor
        const itemNote =
          update.note ??
          input.note ??
          (getAppLocale() === 'en' ? 'Month-end quick check-in calibration' : '月底快速盘点校准')

        const findPrevCalibration = (seq: number): CalibrationEntryRecord | null => {
          const row = deps.engine.get<CalibrationEntryRow>(
            `SELECT ce.*
             FROM calibration_entries ce
             WHERE ce.asset_id = ?
               AND (ce.observed_date < ? OR (ce.observed_date = ? AND ce.seq_in_day < ?))
               AND ce.event_id NOT IN (
                 SELECT reverses_event_id FROM ledger_events
                 WHERE event_type = 'REVERSAL' AND reverses_event_id IS NOT NULL
               )
             ORDER BY ce.observed_date DESC, ce.seq_in_day DESC, ce.id DESC
             LIMIT 1`,
            asset.id,
            input.asOfDate,
            input.asOfDate,
            seq
          )
          return row ? mapCalibrationRow(row) : null
        }

        let lastRecordedBalance: number | null = null

        // Principal flow leg (CONTRIBUTION / REDEMPTION)
        if (principalDelta !== 0) {
          const seq = deps.nextSeqInDay(input.asOfDate)
          const prevCal = findPrevCalibration(seq)
          const entryKind: 'CONTRIBUTION' | 'REDEMPTION' =
            principalDelta > 0 ? 'CONTRIBUTION' : 'REDEMPTION'
          const flowAmountMinor = Math.abs(principalDelta)
          const intermediateBalance =
            calPrev.impliedValuationDeltaMinor === 0
              ? finalObserved
              : Math.max(0, calPrev.priorBalanceMinor + principalDelta)

          const plan = buildCalibrationEventPlan({
            input: {
              assetId: asset.id,
              entryKind,
              observedDate: input.asOfDate,
              observedBalanceMinor: intermediateBalance,
              principalCostMinor: nextPrincipal,
              flowAmountMinor,
              linkedCashAccountId: linkedCashAccount?.id ?? null,
              txFxRateMicros,
              note: itemNote
            },
            asset,
            assetAccount,
            linkedCashAccount,
            baseCurrency,
            seqInDay: seq,
            previousCalibration: prevCal,
            source: 'manual',
            idGenerator: deps.idGenerator,
            nowIso
          })
          deps.persistWritePlan(plan)
          createdEventIds.push(...plan.events.map((e) => e.id))
          lastRecordedBalance = intermediateBalance
        }

        // Matured interest cash payout leg (DIVIDEND crediting linkedCashAccount without double-counting principal)
        if (maturedInterest > 0 && linkedCashAccount) {
          const seq = deps.nextSeqInDay(input.asOfDate)
          const divEventId = deps.idGenerator()
          const baseInterestMinor = convertMinorCurrency(
            maturedInterest,
            asset.currency,
            baseCurrency,
            txFxRateMicros
          )
          const divPlan: LedgerWritePlan = {
            events: [
              {
                id: divEventId,
                eventType: 'DIVIDEND',
                eventDate: input.asOfDate,
                seqInDay: seq,
                reversesEventId: null,
                transferPairId: null,
                source: 'manual',
                institutionCode: null,
                externalAccountRef: null,
                externalTxId: null,
                contentFingerprint: computeContentFingerprint({
                  eventType: 'DIVIDEND',
                  assetId: asset.id,
                  linkedCashAccountId: linkedCashAccount.id,
                  eventDate: input.asOfDate,
                  maturedInterestMinor: maturedInterest,
                  idempotencyKey: trimmedKey
                }),
                note:
                  update.note ??
                  input.note ??
                  (getAppLocale() === 'en'
                    ? 'Month-end quick check-in: matured interest credited'
                    : '月底快速盘点：到期利息入账'),
                createdAt: nowIso
              }
            ],
            positionEntries: [
              {
                id: deps.idGenerator(),
                eventId: divEventId,
                assetId: asset.id,
                accountId: asset.accountId,
                groupIdSnapshot: effectiveAssetGroupId(asset, assetAccount),
                includeInInvestmentSnapshot: effectiveAssetIncludeInInvestment(asset),
                quantityDeltaScaled: 0,
                unitPriceScaled: 0,
                grossAmountMinor: maturedInterest,
                feeMinor: 0,
                taxMinor: 0,
                currency: asset.currency,
                txFxRateMicros,
                baseAmountMinor: baseInterestMinor,
                costBasisOverrideMinor: null,
                pendingStatus: 'settled'
              }
            ],
            cashEntries: [
              {
                id: deps.idGenerator(),
                eventId: divEventId,
                accountId: linkedCashAccount.id,
                groupIdSnapshot: linkedCashAccount.groupId,
                includeInInvestmentSnapshot: linkedCashAccount.includeInInvestment,
                currency: asset.currency,
                amountDeltaMinor: maturedInterest,
                txFxRateMicros,
                baseAmountMinor: baseInterestMinor,
                settlementStatus: 'settled',
                entryRole: 'dividend'
              }
            ],
            cashCheckpoints: [],
            calibrationEntries: [],
            journal: null
          }
          deps.persistWritePlan(divPlan)
          createdEventIds.push(divEventId)
        }

        // Final observed valuation leg (VALUATION) if not already captured at exact finalObserved
        if (lastRecordedBalance === null || lastRecordedBalance !== finalObserved) {
          const seq = deps.nextSeqInDay(input.asOfDate)
          const prevCal = findPrevCalibration(seq)
          const valPlan = buildCalibrationEventPlan({
            input: {
              assetId: asset.id,
              entryKind: 'VALUATION',
              observedDate: input.asOfDate,
              observedBalanceMinor: finalObserved,
              principalCostMinor: nextPrincipal,
              linkedCashAccountId: null,
              txFxRateMicros,
              note: itemNote
            },
            asset,
            assetAccount,
            linkedCashAccount: null,
            baseCurrency,
            seqInDay: seq,
            previousCalibration: prevCal,
            source: 'manual',
            idGenerator: deps.idGenerator,
            nowIso
          })
          deps.persistWritePlan(valPlan)
          createdEventIds.push(...valPlan.events.map((e) => e.id))
        }

        calibrationUpdatedCount += 1
      }

      // 3b. Execute cash checkpoints (single frozen deduction: available = observedTotal - frozen)
      for (const update of input.cashUpdates) {
        if (update.unchanged) continue

        const account = deps.getAccountById(update.accountId)
        if (!account) {
          throw new DbEngineError('NOT_FOUND', `Cash account not found: ${update.accountId}`)
        }
        const plan = buildCashCheckpointPlan({
          input: {
            accountId: update.accountId,
            currency: update.currency,
            observedDate: input.asOfDate,
            observedTotalBalanceMinor: update.observedTotalMinor,
            frozenBalanceMinor: update.frozenBalanceMinor,
            note:
              update.note ??
              input.note ??
              (getAppLocale() === 'en' ? 'Month-end quick check-in' : '月底快速盘点')
          },
          account,
          seqInDay: deps.nextSeqInDay(input.asOfDate),
          source: 'manual',
          idGenerator: deps.idGenerator,
          nowIso
        })
        deps.persistWritePlan(plan)
        createdEventIds.push(...plan.events.map((e) => e.id))
        cashUpdatedCount += 1
      }

      // 3c. Execute credit card unbilled observations (creating 'open' placeholder cycle row if none exists)
      const observedAtIso = `${input.asOfDate}T23:59:59.000Z`
      for (const update of input.cardUpdates) {
        if (update.unchanged) continue

        const cardRow = deps.engine.get<CardRow>(
          'SELECT * FROM credit_cards WHERE id = ?',
          update.cardId
        )
        if (!cardRow) {
          throw new DbEngineError('NOT_FOUND', `Credit card not found: ${update.cardId}`)
        }

        const existingStmt = deps.engine.get<StatementRow>(
          'SELECT * FROM credit_card_statements WHERE card_id = ? AND cycle_key = ?',
          update.cardId,
          update.cycleKey
        )
        if (existingStmt) {
          deps.engine.run(
            `UPDATE credit_card_statements
             SET unbilled_amount_minor = ?,
                 unbilled_observed_at = ?,
                 unbilled_includes_prepayment = ?
             WHERE id = ?`,
            update.unbilledAmountMinor,
            observedAtIso,
            update.unbilledIncludesPrepayment ? 1 : 0,
            existingStmt.id
          )
        } else {
          const [yStr, mStr] = update.cycleKey.split('-')
          const cycleDates = computeStatementDates(
            {
              statementDay: cardRow.statement_day,
              dueDayType: cardRow.due_day_type,
              dueDayValue: cardRow.due_day_value,
              dueMonthOffset: cardRow.due_month_offset,
              calendarTz: cardRow.calendar_tz
            },
            Number.parseInt(yStr, 10),
            Number.parseInt(mStr, 10)
          )
          deps.engine.run(
            `INSERT INTO credit_card_statements (
              id, card_id, cycle_key, statement_date, due_date, currency,
              linked_cash_account_id_snapshot, prior_balance_carried_minor,
              new_charges_minor, adjustments_minor, statement_total_minor,
              unbilled_amount_minor, unbilled_observed_at, unbilled_includes_prepayment, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, 'open')`,
            deps.idGenerator(),
            cardRow.id,
            update.cycleKey,
            cycleDates.statementDate,
            cycleDates.dueDate,
            cardRow.currency,
            cardRow.default_cash_account_id,
            update.unbilledAmountMinor,
            observedAtIso,
            update.unbilledIncludesPrepayment ? 1 : 0
          )
        }
        cardUpdatedCount += 1
      }

      // 4. Mark affected snapshots dirty & optionally record daily snapshot inside the SAME atomic tx
      deps.markSnapshotsDirtyFrom(input.asOfDate)

      let snapshotTaken = false
      if (input.takeSnapshotAfter) {
        deps.recordDailySnapshot(input.asOfDate)
        snapshotTaken = true
      }

      const nextGeneration = deps.getLedgerGenerationCallback
        ? deps.getLedgerGenerationCallback() + 1
        : deps.bumpDbLedgerGeneration()

      const batchId = deps.idGenerator()
      const result: QuickCheckinCommitResult = {
        batchId,
        idempotentReplay: false,
        cashUpdatedCount,
        calibrationUpdatedCount,
        cardUpdatedCount,
        createdEventIds,
        unexplainedGapAccounts: preview.unexplainedGapAccounts,
        snapshotTaken,
        ledgerGeneration: nextGeneration
      }

      deps.engine.run(
        `INSERT INTO checkin_batches (id, idempotency_key, as_of_date, result_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        batchId,
        trimmedKey,
        input.asOfDate,
        JSON.stringify(result),
        nowIso
      )

      return result
    })
  } catch (err) {
    translateEngineError(err)
  }
}
