// Pure Desktop UI-to-Sync Operation Outbox Emitter helpers (A20 / P0-17).
// Translates committed PortfolioRepository writes (accounts, assets, trades, transfers,
// splits, pending confirms, reversals, CSV imports) into canonical reconciled Operation Log v1
// payloads matching Android 100%, stamping `source_operation_id` + `operation_hash` inside the
// SAME SQLite transaction so MergeEngine never double-materializes local Desktop ops.

import type { SqliteEngine } from '../../db/engine'
import type {
  AccountRecord,
  ApplyStockSplitInput,
  ApplyStockSplitResponse,
  AssetRecord,
  LedgerEventWithEntries
} from '../../../shared/types/domain'
import type { LedgerWritePlan } from '../../../shared/engine/ledger'
import {
  fromFxMicros,
  fromMinorUnits,
  fromScaledPrice,
  fromScaledQty
} from '../../../shared/engine/money'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import { brokerAliasWireKey, brokerImportChannel } from '../../../shared/engine/brokerSyncReconciler'
import type { SyncOutboxWriter } from './SyncContracts'

const registeredSyncOutboxWritersByEngine = new WeakMap<SqliteEngine, SyncOutboxWriter>()
const pendingBrokerSyncAliasesByEngine = new WeakMap<SqliteEngine, string[]>()

export function registerSyncOutboxWriterForEngine(
  engine: SqliteEngine,
  writer: SyncOutboxWriter | null
): void {
  if (writer) {
    registeredSyncOutboxWritersByEngine.set(engine, writer)
  } else {
    registeredSyncOutboxWritersByEngine.delete(engine)
  }
}

export function resolveSyncOutboxWriter(
  portfolioRepo: unknown,
  engine: SqliteEngine
): SyncOutboxWriter | null {
  const fromRepo = (portfolioRepo as { syncOutboxWriter?: SyncOutboxWriter | null } | null)
    ?.syncOutboxWriter
  if (fromRepo) {
    registeredSyncOutboxWritersByEngine.set(engine, fromRepo)
    return fromRepo
  }
  return registeredSyncOutboxWritersByEngine.get(engine) ?? null
}

export function withPendingBrokerSyncAliases<T>(
  engine: SqliteEngine,
  aliases: readonly string[],
  fn: () => T
): T {
  const cleaned = [...new Set(aliases.map((a) => a.trim()).filter((a) => a.length > 0))].sort()
  const prev = pendingBrokerSyncAliasesByEngine.get(engine)
  pendingBrokerSyncAliasesByEngine.set(engine, cleaned)
  try {
    return fn()
  } finally {
    if (prev) {
      pendingBrokerSyncAliasesByEngine.set(engine, prev)
    } else {
      pendingBrokerSyncAliasesByEngine.delete(engine)
    }
  }
}

export function emitSyncedBrokerAliasesUpdateOp(params: {
  writer: SyncOutboxWriter
  businessDate: string
  eventId: string
  institutionCode: string
  externalAccountRef: string
  brokerAliases: readonly string[]
  brokerEventType?: 'DIVIDEND_TAX_ADJUSTMENT'
}): void {
  const cleaned = [
    ...new Set(params.brokerAliases.map((a) => a.trim()).filter((a) => a.length > 0))
  ].sort()
  if (cleaned.length === 0) return
  params.writer.emitOperation({
    businessDate: params.businessDate,
    opType: 'EDIT_NON_ECONOMIC',
    entityType: 'ledger_event',
    entityId: params.eventId,
    payload: {
      targetEntityId: params.eventId,
      institutionCode: params.institutionCode,
      externalAccountRef: params.externalAccountRef,
      brokerAliases: cleaned,
      ...(params.brokerEventType ? { brokerEventType: params.brokerEventType } : {})
    }
  })
}

export function emitSyncedDividendTaxAdjustmentOp(params: {
  writer: SyncOutboxWriter
  engine: SqliteEngine
  eventId: string
  originalDividendEventId: string
  eventDate: string
  seqInDay: number
  account: AccountRecord
  asset: AssetRecord | null
  taxAmountMinor: number
  currency: AccountRecord['defaultCurrency']
  txFxRateMicros: number
  note: string | null
  institutionCode?: string | null
  externalAccountRef?: string | null
  externalTxId?: string | null
  brokerAliases?: readonly string[]
}): void {
  const {
    writer,
    engine,
    eventId,
    originalDividendEventId,
    eventDate,
    seqInDay,
    account,
    asset,
    taxAmountMinor,
    currency,
    txFxRateMicros,
    note,
    institutionCode,
    externalAccountRef,
    externalTxId,
    brokerAliases
  } = params
  registeredSyncOutboxWritersByEngine.set(engine, writer)
  const taxStr = fromMinorUnits(taxAmountMinor, currency)
  const payload: Record<string, unknown> = {
    accountId: account.id,
    accountName: account.name,
    currency,
    grossAmount: '0',
    tax: taxStr,
    amount: taxStr,
    txFxRate: fromFxMicros(txFxRateMicros),
    linkCashAccount: true,
    settleCashAutomatically: true,
    originalDividendEventId,
    relatedEventId: originalDividendEventId,
    note
  }
  if (asset) {
    const norm = normalizeInstrumentIdentity({
      symbol: asset.symbol,
      market: asset.market,
      currency: asset.currency
    })
    payload.assetId = asset.id
    payload.instrumentId = asset.instrumentId ?? norm.identityKey
    payload.instrumentIdentityKey = norm.identityKey
    payload.symbol = asset.symbol
    payload.market = asset.market
    payload.assetName = asset.name
    payload.assetClass = asset.assetClass
  }
  if (institutionCode) {
    payload.institutionCode = institutionCode
    payload.brokerImportChannel = brokerImportChannel(institutionCode)
  }
  if (externalAccountRef) payload.externalAccountRef = externalAccountRef
  if (externalTxId) {
    payload.externalTxId = externalTxId
    payload.brokerOrderId = externalTxId
  }
  const cleanedAliases = [
    ...new Set((brokerAliases ?? []).map((a) => a.trim()).filter((a) => a.length > 0))
  ].sort()
  if (cleanedAliases.length > 0) {
    payload.brokerAliases = cleanedAliases
  }

  const op = writer.emitOperation({
    businessDate: eventDate,
    opType: 'DIVIDEND_TAX_ADJUSTMENT',
    entityType: 'ledger_event',
    entityId: eventId,
    intradaySequence: seqInDay,
    payload
  })

  engine.run(
    `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
    op.operationId,
    op.operationHash,
    eventId
  )
}

export function emitSyncedAccountOp(
  writer: SyncOutboxWriter,
  businessDate: string,
  account: AccountRecord,
  isUpdate: boolean
): void {
  writer.emitOperation({
    businessDate,
    opType: isUpdate ? 'ACCOUNT_UPDATE' : 'ACCOUNT_CREATE',
    entityType: 'account',
    entityId: account.id,
    payload: {
      accountId: account.id,
      name: account.name,
      institution: account.institution,
      accountType: account.accountType,
      defaultCurrency: account.defaultCurrency,
      defaultTrackingMode: account.defaultTrackingMode,
      isLiquidCash: account.isLiquidCash,
      includeInInvestment: account.includeInInvestment,
      archived: account.archived,
      notes: account.notes
    }
  })
}

export function emitSyncedAccountArchiveOp(
  writer: SyncOutboxWriter,
  businessDate: string,
  account: AccountRecord,
  archived: boolean
): void {
  writer.emitOperation({
    businessDate,
    opType: archived ? 'ACCOUNT_ARCHIVE' : 'ACCOUNT_UPDATE',
    entityType: 'account',
    entityId: account.id,
    payload: {
      accountId: account.id,
      name: account.name,
      archived: account.archived
    }
  })
}

export function emitSyncedAssetOp(
  writer: SyncOutboxWriter,
  businessDate: string,
  asset: AssetRecord
): void {
  const norm = normalizeInstrumentIdentity({
    symbol: asset.symbol,
    market: asset.market,
    currency: asset.currency
  })
  writer.emitOperation({
    businessDate,
    opType: 'ASSET_UPSERT',
    entityType: 'asset',
    entityId: asset.id,
    payload: {
      accountId: asset.accountId,
      assetId: asset.id,
      instrumentId: asset.instrumentId ?? norm.identityKey,
      instrumentIdentityKey: norm.identityKey,
      symbol: asset.symbol,
      market: asset.market,
      assetClass: asset.assetClass,
      assetName: asset.name,
      name: asset.name,
      currency: asset.currency,
      priceUnit: asset.priceUnit,
      trackingMode: asset.trackingMode,
      includeInInvestment: asset.includeInInvestment
    }
  })
}

export function emitSyncedSplitOp(
  writer: SyncOutboxWriter,
  engine: SqliteEngine,
  input: ApplyStockSplitInput,
  result: ApplyStockSplitResponse,
  asset: AssetRecord
): void {
  const norm = normalizeInstrumentIdentity({
    symbol: asset.symbol,
    market: asset.market,
    currency: asset.currency
  })
  const op = writer.emitOperation({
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
  engine.run(
    `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
    op.operationId,
    op.operationHash,
    result.eventId
  )
}

export function emitSyncedReversalOps(
  writer: SyncOutboxWriter,
  engine: SqliteEngine,
  reversedEvents: readonly LedgerEventWithEntries[],
  reversalPlans: readonly LedgerWritePlan[],
  note: string | null
): void {
  for (let i = 0; i < reversedEvents.length; i += 1) {
    const orig = reversedEvents[i]
    const revEv = reversalPlans[i]?.events[0]
    if (!revEv) continue
    const op = writer.emitOperation({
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
    engine.run(
      `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
      op.operationId,
      op.operationHash,
      revEv.id
    )
  }
}

export function emitSyncedWritePlan(params: {
  writer: SyncOutboxWriter
  engine: SqliteEngine
  idGenerator: () => string
  getAccountById: (id: string) => AccountRecord | null
  getAssetById: (id: string) => AssetRecord | null
  plan: LedgerWritePlan
  sourceAccount: AccountRecord
  targetAccount?: AccountRecord | null
  asset?: AssetRecord | null
}): void {
  const {
    writer,
    engine,
    idGenerator,
    getAccountById,
    getAssetById,
    plan,
    sourceAccount,
    targetAccount = null,
    asset = null
  } = params

  registeredSyncOutboxWritersByEngine.set(engine, writer)
  const pendingAliases = pendingBrokerSyncAliasesByEngine.get(engine) ?? []

  for (const ev of plan.events) {
    const posForEvent = plan.positionEntries.filter((p) => p.eventId === ev.id)
    const cashForEvent = plan.cashEntries.filter((c) => c.eventId === ev.id)

    // Atomic two-leg cash TRANSFER_INTERNAL -> emit 2 signed batchId legs matching Android wire schema
    if (
      ev.eventType === 'TRANSFER_INTERNAL' &&
      posForEvent.length === 0 &&
      cashForEvent.length === 2
    ) {
      const outLeg = cashForEvent.find((c) => c.amountDeltaMinor < 0) ?? cashForEvent[0]
      const inLeg = cashForEvent.find((c) => c.amountDeltaMinor > 0) ?? cashForEvent[1]
      const batchId = ev.transferPairId ?? idGenerator()
      const outAbs = Math.abs(outLeg.amountDeltaMinor)
      const inAbs = Math.abs(inLeg.amountDeltaMinor)
      const outGrossStr = `-${fromMinorUnits(outAbs, outLeg.currency)}`
      const inGrossStr = fromMinorUnits(inAbs, inLeg.currency)

      const outOp = writer.emitOperation({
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

      writer.emitOperation({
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

      engine.run(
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
          ? getAssetById(primaryPos.assetId)
          : asset
    const resolvedAccount =
      primaryPos && primaryPos.accountId !== sourceAccount.id
        ? (getAccountById(primaryPos.accountId) ?? sourceAccount)
        : primaryCash && primaryCash.accountId !== sourceAccount.id
          ? (getAccountById(primaryCash.accountId) ?? sourceAccount)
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
      payload.grossAmount = ev.eventType === 'DIVIDEND_TAX_ADJUSTMENT' ? '0' : amtStr
      if (ev.eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
        payload.tax = fromMinorUnits(-primaryCash.amountDeltaMinor, primaryCash.currency)
      }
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
    if (ev.institutionCode) {
      payload.institutionCode = ev.institutionCode
      if (pendingBrokerSyncAliasesByEngine.has(engine)) {
        payload.brokerImportChannel = brokerImportChannel(ev.institutionCode)
      }
    }
    if (ev.externalAccountRef) payload.externalAccountRef = ev.externalAccountRef
    if (ev.externalTxId) {
      payload.externalTxId = ev.externalTxId
      payload.brokerOrderId = ev.externalTxId
    }
    if (pendingAliases.length > 0) {
      payload.brokerAliases = [...pendingAliases]
    } else if (ev.institutionCode) {
      const hasAliasTable = engine.get<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'broker_sync_id_aliases'`
      )
      if (hasAliasTable && Number(hasAliasTable.cnt) > 0) {
        const storedAliases = engine
          .all<{ alias_key: string }>(
            'SELECT alias_key FROM broker_sync_id_aliases WHERE event_id = ? ORDER BY alias_key ASC',
            ev.id
          )
          .map((r) => brokerAliasWireKey(r.alias_key.trim()))
          .filter((a) => a.length > 0)
        if (storedAliases.length > 0) {
          payload.brokerAliases = storedAliases
        }
      }
    }

    const op = writer.emitOperation({
      businessDate: ev.eventDate,
      opType: ev.eventType,
      entityType: 'ledger_event',
      entityId: ev.id,
      intradaySequence: ev.seqInDay,
      payload
    })

    engine.run(
      `UPDATE ledger_events SET source_operation_id = ?, operation_hash = ? WHERE id = ?`,
      op.operationId,
      op.operationHash,
      ev.id
    )
  }
}
