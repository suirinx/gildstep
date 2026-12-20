// Strict Operation Log v1 Validator (Eliminates P0-06).
// Enforces zero default account fallback, zero unknown opType -> BUY coercion,
// zero missing quantity -> 1 guessing, strict fixed-scale decimal boundaries,
// Ed25519 authenticity, active non-revoked device membership, and hash-chain integrity.

import crypto from 'node:crypto'
import { canonicalJsonStringify } from '../../../shared/engine/ledger'
import {
  MoneyMathError,
  parseDecimalToScaledBigIntStrict,
  parseStrictMinorUnits,
  parseStrictScaledPrice
} from '../../../shared/engine/money'
import { CURRENCIES, type CurrencyCode } from '../../../shared/types/domain'
import { validateAndSanitizeWeeklyBriefV1 } from '../../../shared/engine/weeklyBrief'
import { verifyOperationSignature } from './KeyManager'
import type { ConflictKind } from './SyncContracts'

export const KNOWN_V1_OP_TYPES = new Set<string>([
  // Economic events
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'DIVIDEND_TAX_ADJUSTMENT',
  'DRIP',
  'FEE',
  'SPLIT',
  'CORPORATE_ACTION',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL',
  'OPENING_POSITION',
  'OPENING_SNAPSHOT',
  'LEGACY_MATCHED',
  'DEPOSIT',
  'WITHDRAW',
  'CONTRIBUTION',
  'REDEMPTION',
  'VALUATION',
  'FUND_SUBSCRIBE_PENDING',
  'FUND_SUBSCRIBE_CONFIRM',
  'REPAYMENT',
  'CALIBRATION',
  'CALIBRATE_SHARES',
  'ADJUSTMENT',
  'REVERSAL',
  'EDIT_ECONOMIC',
  'EDIT_NON_ECONOMIC',
  // Structural entities
  'ACCOUNT_CREATE',
  'ACCOUNT_UPDATE',
  'ACCOUNT_ARCHIVE',
  'INSTRUMENT_UPSERT',
  'ASSET_UPSERT',
  'HOLDINGS_SNAPSHOT_SET',
  'CASH_CHECKPOINT_SET',
  'RECONCILIATION_LOCK_SET',
  'RECONCILIATION_LOCK_RELEASE',
  // CRDT sets & planning/analytics
  'TAG_ADD',
  'TAG_REMOVE',
  'WATCHLIST_ADD',
  'WATCHLIST_REMOVE',
  'GOAL_UPSERT',
  'DCA_PLAN_UPSERT',
  'OBLIGATION_UPSERT',
  'ALERT_RULE_UPSERT',
  'FUND_DISCLOSURE_UPSERT',
  'REBALANCE_TARGET_UPSERT',
  'CSV_PRESET_UPSERT',
  'AI_WEEKLY_BRIEF_UPSERT',
  // Sync governance
  'CONFLICT_RESOLVE',
  'DEVICE_PAIR',
  'DEVICE_REVOKE',
  'KEY_EPOCH_ROTATE'
])

const QTY_REQUIRED_OP_TYPES = new Set([
  'BUY',
  'SELL',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL',
  'DRIP'
])

const ACCOUNT_REQUIRED_OP_TYPES = new Set([
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'DEPOSIT',
  'WITHDRAW',
  'TRANSFER_INTERNAL',
  'OPENING_POSITION',
  'HOLDINGS_SNAPSHOT_SET',
  'CASH_CHECKPOINT_SET'
])

const SIGNED_AMOUNT_OP_TYPES = new Set([
  'TRANSFER_INTERNAL',
  'CALIBRATION',
  'CALIBRATE_SHARES',
  'ADJUSTMENT',
  'DIVIDEND_TAX_ADJUSTMENT'
])

const VALID_CURRENCIES = new Set<string>(CURRENCIES)
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const HEX_64_RE = /^[a-f0-9]{64}$/

export interface TrustedDeviceAuthInfo {
  deviceId: string
  ed25519PublicKeyRaw: Uint8Array
  status: 'active' | 'revoked'
  revokedAtKeyEpoch?: number | null
}

export interface OperationValidationContext {
  expectedLedgerId: string
  trustedDevices: ReadonlyMap<string, TrustedDeviceAuthInfo>
  existingAccountIds?: ReadonlySet<string>
  existingAssetIds?: ReadonlySet<string>
  expectedPreviousHash?: string | null
  existingSameIdHash?: string | null
}

export type OperationValidationResult =
  | { status: 'valid' }
  | { status: 'pending'; pendingReason: 'MISSING_PREREQUISITE_ENTITY' | 'MISSING_PREDECESSOR_SEQ'; detail: string }
  | { status: 'quarantined'; conflictKind: ConflictKind; errorCode: string; detail: string }
  | { status: 'rejected'; errorCode: string; detail: string }

export function validateIncomingOperation(
  rawOp: unknown,
  ctx: OperationValidationContext
): OperationValidationResult {
  if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
    return { status: 'rejected', errorCode: 'INVALID_SCHEMA', detail: 'Operation must be an object' }
  }
  const op = rawOp as Record<string, unknown>

  // 1. Envelope version & ledger identity checks
  if (op.protocolVersion !== 1) {
    return {
      status: 'quarantined',
      conflictKind: 'unknown_op_type',
      errorCode: 'UNSUPPORTED_PROTOCOL_VERSION',
      detail: `Unsupported protocolVersion: ${String(op.protocolVersion)}`
    }
  }
  if (op.rulesVersion !== 1) {
    return {
      status: 'quarantined',
      conflictKind: 'unknown_op_type',
      errorCode: 'UNSUPPORTED_RULES_VERSION',
      detail: `Unsupported rulesVersion: ${String(op.rulesVersion)}`
    }
  }
  if (op.ledgerId !== ctx.expectedLedgerId) {
    return { status: 'rejected', errorCode: 'LEDGER_MISMATCH', detail: 'Operation belongs to a different vault' }
  }
  if (
    typeof op.operationId !== 'string' ||
    op.operationId.length === 0 ||
    typeof op.actorId !== 'string' ||
    !HEX_64_RE.test(op.actorId) ||
    typeof op.actorEpoch !== 'number' ||
    !Number.isSafeInteger(op.actorEpoch) ||
    op.actorEpoch < 1 ||
    typeof op.actorSequence !== 'number' ||
    !Number.isSafeInteger(op.actorSequence) ||
    op.actorSequence < 1 ||
    typeof op.keyEpoch !== 'number' ||
    !Number.isSafeInteger(op.keyEpoch) ||
    op.keyEpoch < 1 ||
    typeof op.businessDate !== 'string' ||
    !ISO_DATE_RE.test(op.businessDate) ||
    typeof op.previousHash !== 'string' ||
    !HEX_64_RE.test(op.previousHash) ||
    typeof op.operationHash !== 'string' ||
    !HEX_64_RE.test(op.operationHash) ||
    typeof op.actorSignatureB64 !== 'string' ||
    typeof op.opType !== 'string' ||
    typeof op.entityType !== 'string' ||
    typeof op.entityId !== 'string' ||
    !op.payload ||
    typeof op.payload !== 'object' ||
    Array.isArray(op.payload)
  ) {
    return { status: 'rejected', errorCode: 'INVALID_SCHEMA', detail: 'Operation missing required canonical fields' }
  }

  // 2. Active trusted device membership check (blocks revoked devices!)
  const device = ctx.trustedDevices.get(op.actorId)
  if (!device) {
    return { status: 'rejected', errorCode: 'UNTRUSTED_DEVICE', detail: 'Originating device is not in trusted_devices' }
  }
  if (
    device.status === 'revoked' &&
    (device.revokedAtKeyEpoch == null || op.keyEpoch >= device.revokedAtKeyEpoch)
  ) {
    return { status: 'rejected', errorCode: 'DEVICE_REVOKED', detail: 'Originating device has been revoked' }
  }

  // 3. Recompute canonical operationHash (Conflict Case #14 tamper detection)
  // Omit null/undefined batchSize & batchIndex to match buildImmutableOperation() & Kotlin WireLedgerOperation
  const bodyWithoutHashAndSig: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(op)) {
    if (k === 'operationHash' || k === 'actorSignatureB64') continue
    if ((k === 'batchSize' || k === 'batchIndex') && (v === null || v === undefined)) continue
    bodyWithoutHashAndSig[k] = v
  }
  const expectedHash = crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(bodyWithoutHashAndSig), 'utf8')
    .digest('hex')
  if (expectedHash !== op.operationHash) {
    return {
      status: 'quarantined',
      conflictKind: 'operation_hash_tampering',
      errorCode: 'HASH_MISMATCH',
      detail: 'Recomputed canonical operationHash does not match declared operationHash'
    }
  }
  if (ctx.existingSameIdHash && ctx.existingSameIdHash !== op.operationHash) {
    return {
      status: 'quarantined',
      conflictKind: 'operation_hash_tampering',
      errorCode: 'DUPLICATE_ID_HASH_MISMATCH',
      detail: 'Same operationId observed with conflicting content hash'
    }
  }

  // 4. Verify Ed25519 signature under device's pinned public key
  if (!verifyOperationSignature(op.operationHash, op.actorSignatureB64, device.ed25519PublicKeyRaw)) {
    return { status: 'rejected', errorCode: 'INVALID_SIGNATURE', detail: 'Ed25519 operation signature invalid' }
  }

  // 5. Verify per-device hash chain continuity when predecessor is known
  if (op.actorSequence === 1 && op.previousHash !== '0'.repeat(64)) {
    return {
      status: 'quarantined',
      conflictKind: 'operation_hash_tampering',
      errorCode: 'BROKEN_HASH_CHAIN',
      detail: 'actorSequence 1 must reference zero previousHash'
    }
  }
  if (ctx.expectedPreviousHash && op.previousHash !== ctx.expectedPreviousHash) {
    return {
      status: 'quarantined',
      conflictKind: 'operation_hash_tampering',
      errorCode: 'BROKEN_HASH_CHAIN',
      detail: 'previousHash breaks device operation hash chain'
    }
  }

  // 6. Unknown future opType -> safe quarantine (Conflict Case #13; NEVER coerce to BUY!)
  if (!KNOWN_V1_OP_TYPES.has(op.opType)) {
    return {
      status: 'quarantined',
      conflictKind: 'unknown_op_type',
      errorCode: 'UNKNOWN_OP_TYPE',
      detail: `Unknown opType "${op.opType}" requires a newer client version`
    }
  }

  // 7. Atomic batchId field consistency
  if (op.batchId !== null && op.batchId !== undefined) {
    if (
      typeof op.batchId !== 'string' ||
      op.batchId.length === 0 ||
      typeof op.batchSize !== 'number' ||
      !Number.isSafeInteger(op.batchSize) ||
      op.batchSize < 2 ||
      typeof op.batchIndex !== 'number' ||
      !Number.isSafeInteger(op.batchIndex) ||
      op.batchIndex < 0 ||
      op.batchIndex >= op.batchSize
    ) {
      return { status: 'rejected', errorCode: 'INVALID_BATCH_META', detail: 'Malformed atomic batchId metadata' }
    }
  }

  const payload = op.payload as Record<string, unknown>

  // 7b. v1.4 AI Weekly Brief envelope validation (<= 64 KiB, sanitized, non-economic)
  if (op.opType === 'AI_WEEKLY_BRIEF_UPSERT') {
    const briefCheck = validateAndSanitizeWeeklyBriefV1(payload, { rejectUnsafeMarkup: true })
    if (!briefCheck.ok) {
      return {
        status: 'rejected',
        errorCode: briefCheck.errorCode ?? 'INVALID_BRIEF_PAYLOAD',
        detail: briefCheck.error ?? 'AI_WEEKLY_BRIEF_UPSERT payload failed strict validation'
      }
    }
    return { status: 'valid' }
  }

  // 8. Strict economic payload schema & precision validation (ZERO default guessing!)
  if (payload.currency !== undefined && payload.currency !== null) {
    if (typeof payload.currency !== 'string' || !VALID_CURRENCIES.has(payload.currency)) {
      return { status: 'rejected', errorCode: 'INVALID_CURRENCY', detail: 'Unsupported currency in operation payload' }
    }
  }

  const currency =
    typeof payload.currency === 'string' && VALID_CURRENCIES.has(payload.currency)
      ? (payload.currency as CurrencyCode)
      : null

  if (QTY_REQUIRED_OP_TYPES.has(op.opType)) {
    if (typeof payload.quantity !== 'string' || payload.quantity.trim().length === 0) {
      return {
        status: 'rejected',
        errorCode: 'INVALID_PAYLOAD',
        detail: `${op.opType} requires explicit canonical decimal string quantity`
      }
    }
    try {
      const qtyBig = parseDecimalToScaledBigIntStrict(payload.quantity, 8, 'quantity')
      if (qtyBig <= 0n) {
        return { status: 'rejected', errorCode: 'INVALID_PAYLOAD', detail: `${op.opType} quantity must be positive` }
      }
    } catch (err) {
      const code = err instanceof MoneyMathError ? err.code : 'INVALID_PAYLOAD'
      return { status: 'rejected', errorCode: code, detail: 'Invalid quantity precision' }
    }
  }

  if (payload.unitPrice !== undefined && payload.unitPrice !== null) {
    if (typeof payload.unitPrice !== 'string') {
      return { status: 'rejected', errorCode: 'INVALID_PAYLOAD', detail: 'unitPrice must be a canonical decimal string' }
    }
    try {
      const price = parseStrictScaledPrice(payload.unitPrice)
      if (price < 0) {
        return { status: 'rejected', errorCode: 'NEGATIVE_NOT_ALLOWED', detail: 'unitPrice cannot be negative' }
      }
    } catch (err) {
      const code = err instanceof MoneyMathError ? err.code : 'INVALID_PAYLOAD'
      return { status: 'rejected', errorCode: code, detail: 'Unit price exceeded supported precision' }
    }
  }

  if (currency) {
    for (const moneyField of ['grossAmount', 'amount', 'fee', 'tax'] as const) {
      const rawVal = payload[moneyField]
      if (rawVal === undefined || rawVal === null) continue
      if (typeof rawVal !== 'string') {
        return {
          status: 'rejected',
          errorCode: 'INVALID_PAYLOAD',
          detail: `${moneyField} must be a canonical decimal string`
        }
      }
      try {
        const trimmedVal = rawVal.trim()
        const normalizedVal =
          SIGNED_AMOUNT_OP_TYPES.has(op.opType) &&
          (moneyField === 'grossAmount' ||
            moneyField === 'amount' ||
            (op.opType === 'DIVIDEND_TAX_ADJUSTMENT' && moneyField === 'tax')) &&
          trimmedVal.startsWith('-')
            ? trimmedVal.slice(1)
            : trimmedVal
        parseStrictMinorUnits(normalizedVal, currency)
      } catch (err) {
        const code = err instanceof MoneyMathError ? err.code : 'INVALID_PAYLOAD'
        return { status: 'rejected', errorCode: code, detail: `Monetary field ${moneyField} failed strict precision check` }
      }
    }
  }

  if (payload.txFxRate !== undefined && payload.txFxRate !== null) {
    if (typeof payload.txFxRate !== 'string') {
      return { status: 'rejected', errorCode: 'INVALID_FX_RATE', detail: 'txFxRate must be a canonical decimal string' }
    }
    try {
      const fx = parseDecimalToScaledBigIntStrict(payload.txFxRate, 6, 'txFxRate')
      if (fx <= 0n) {
        return { status: 'rejected', errorCode: 'INVALID_FX_RATE', detail: 'txFxRate must be positive' }
      }
    } catch (err) {
      const code = err instanceof MoneyMathError ? err.code : 'INVALID_FX_RATE'
      return { status: 'rejected', errorCode: code, detail: 'txFxRate exceeded 6-decimal precision' }
    }
  }

  // 9. Strict referential integrity check (missing parent -> Pending; NEVER fall back to accounts[0]!)
  if (ACCOUNT_REQUIRED_OP_TYPES.has(op.opType)) {
    const accountId = payload.accountId
    if (typeof accountId !== 'string' || accountId.trim().length === 0) {
      return { status: 'rejected', errorCode: 'INVALID_PAYLOAD', detail: `${op.opType} requires explicit accountId` }
    }
    if (ctx.existingAccountIds && !ctx.existingAccountIds.has(accountId)) {
      return {
        status: 'pending',
        pendingReason: 'MISSING_PREREQUISITE_ENTITY',
        detail: `Account "${accountId}" has not been synchronized yet`
      }
    }
  }

  if (
    typeof payload.assetId === 'string' &&
    payload.assetId.trim().length > 0 &&
    ctx.existingAssetIds &&
    !ctx.existingAssetIds.has(payload.assetId)
  ) {
    return {
      status: 'pending',
      pendingReason: 'MISSING_PREREQUISITE_ENTITY',
      detail: `Asset "${payload.assetId}" has not been synchronized yet`
    }
  }

  return { status: 'valid' }
}
