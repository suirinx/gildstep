package io.github.suirinx.gildstep.sync.operations

import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidationResult
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidator
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable
private data class WireLedgerOperationSurrogate(
    val operationId: String,
    val protocolVersion: Int = 1,
    val ledgerId: String,
    val keyEpoch: Int = 1,
    val actorId: String,
    val actorEpoch: Int = 1,
    val actorSequence: Long,
    val dependencies: Map<String, Long> = emptyMap(),
    val hlc: String,
    val batchId: String? = null,
    val batchSize: Int? = null,
    val batchIndex: Int? = null,
    val baseVersion: String? = null,
    val businessDate: String,
    val intradaySequence: Int? = null,
    val rulesVersion: Int = 1,
    val opType: String,
    val entityType: String,
    val entityId: String,
    val payload: JsonObject,
    val recordedAtUtc: String,
    val previousHash: String,
    val operationHash: String,
    val actorSignatureB64: String,
)

/**
 * Canonical Operation Log v1 wire serializer matching Desktop TS `buildImmutableOperation()`
 * and `docs/sync-crypto-golden-vectors.json` byte-for-byte:
 * - Always omits `batchSize` and `batchIndex` when null
 * - Always preserves `baseVersion: null`, `batchId: null`, `intradaySequence: null`, `dependencies: {}`
 * - Accepts both omitted and explicit-null `batchSize`/`batchIndex` on deserialization.
 */
object WireLedgerOperationSerializer : KSerializer<WireLedgerOperation> {
    override val descriptor: SerialDescriptor = WireLedgerOperationSurrogate.serializer().descriptor

    override fun serialize(encoder: Encoder, value: WireLedgerOperation) {
        val jsonEncoder = encoder as? JsonEncoder
        if (jsonEncoder != null) {
            jsonEncoder.encodeJsonElement(value.toWireJsonObject())
        } else {
            WireLedgerOperationSurrogate.serializer().serialize(
                encoder,
                WireLedgerOperationSurrogate(
                    operationId = value.operationId,
                    protocolVersion = value.protocolVersion,
                    ledgerId = value.ledgerId,
                    keyEpoch = value.keyEpoch,
                    actorId = value.actorId,
                    actorEpoch = value.actorEpoch,
                    actorSequence = value.actorSequence,
                    dependencies = value.dependencies,
                    hlc = value.hlc,
                    batchId = value.batchId,
                    batchSize = value.batchSize,
                    batchIndex = value.batchIndex,
                    baseVersion = value.baseVersion,
                    businessDate = value.businessDate,
                    intradaySequence = value.intradaySequence,
                    rulesVersion = value.rulesVersion,
                    opType = value.opType,
                    entityType = value.entityType,
                    entityId = value.entityId,
                    payload = value.payload,
                    recordedAtUtc = value.recordedAtUtc,
                    previousHash = value.previousHash,
                    operationHash = value.operationHash,
                    actorSignatureB64 = value.actorSignatureB64,
                ),
            )
        }
    }

    override fun deserialize(decoder: Decoder): WireLedgerOperation {
        val s = WireLedgerOperationSurrogate.serializer().deserialize(decoder)
        return WireLedgerOperation(
            operationId = s.operationId,
            protocolVersion = s.protocolVersion,
            ledgerId = s.ledgerId,
            keyEpoch = s.keyEpoch,
            actorId = s.actorId,
            actorEpoch = s.actorEpoch,
            actorSequence = s.actorSequence,
            dependencies = s.dependencies,
            hlc = s.hlc,
            batchId = s.batchId,
            batchSize = s.batchSize,
            batchIndex = s.batchIndex,
            baseVersion = s.baseVersion,
            businessDate = s.businessDate,
            intradaySequence = s.intradaySequence,
            rulesVersion = s.rulesVersion,
            opType = s.opType,
            entityType = s.entityType,
            entityId = s.entityId,
            payload = s.payload,
            recordedAtUtc = s.recordedAtUtc,
            previousHash = s.previousHash,
            operationHash = s.operationHash,
            actorSignatureB64 = s.actorSignatureB64,
        )
    }
}

@Serializable(with = WireLedgerOperationSerializer::class)
data class WireLedgerOperation(
    val operationId: String,
    val protocolVersion: Int = 1,
    val ledgerId: String,
    val keyEpoch: Int = 1,
    val actorId: String,
    val actorEpoch: Int = 1,
    val actorSequence: Long,
    val dependencies: Map<String, Long> = emptyMap(),
    val hlc: String,
    val batchId: String? = null,
    val batchSize: Int? = null,
    val batchIndex: Int? = null,
    val baseVersion: String? = null,
    val businessDate: String,
    val intradaySequence: Int? = null,
    val rulesVersion: Int = 1,
    val opType: String,
    val entityType: String,
    val entityId: String,
    val payload: JsonObject,
    val recordedAtUtc: String,
    val previousHash: String,
    val operationHash: String,
    val actorSignatureB64: String,
) {
    fun toBodyWithoutHashOrSig(): JsonObject = buildJsonObject {
        put("actorEpoch", JsonPrimitive(actorEpoch))
        put("actorId", JsonPrimitive(actorId))
        put("actorSequence", JsonPrimitive(actorSequence))
        put("baseVersion", baseVersion?.let { JsonPrimitive(it) } ?: JsonNull)
        put("batchId", batchId?.let { JsonPrimitive(it) } ?: JsonNull)
        if (batchIndex != null) put("batchIndex", JsonPrimitive(batchIndex))
        if (batchSize != null) put("batchSize", JsonPrimitive(batchSize))
        put("businessDate", JsonPrimitive(businessDate))
        put(
            "dependencies",
            buildJsonObject {
                for ((k, v) in dependencies.toSortedMap()) {
                    put(k, JsonPrimitive(v))
                }
            },
        )
        put("entityId", JsonPrimitive(entityId))
        put("entityType", JsonPrimitive(entityType))
        put("hlc", JsonPrimitive(hlc))
        put("intradaySequence", intradaySequence?.let { JsonPrimitive(it) } ?: JsonNull)
        put("keyEpoch", JsonPrimitive(keyEpoch))
        put("ledgerId", JsonPrimitive(ledgerId))
        put("opType", JsonPrimitive(opType))
        put("operationId", JsonPrimitive(operationId))
        put("payload", payload)
        put("previousHash", JsonPrimitive(previousHash))
        put("protocolVersion", JsonPrimitive(protocolVersion))
        put("recordedAtUtc", JsonPrimitive(recordedAtUtc))
        put("rulesVersion", JsonPrimitive(rulesVersion))
    }

    /**
     * Canonical wire JSON object matching [toBodyWithoutHashOrSig] + `actorSignatureB64` + `operationHash`,
     * strictly omitting null `batchSize` and `batchIndex` while preserving explicit `null` for
     * `baseVersion`, `batchId`, and `intradaySequence`.
     */
    fun toWireJsonObject(): JsonObject = buildJsonObject {
        put("actorEpoch", JsonPrimitive(actorEpoch))
        put("actorId", JsonPrimitive(actorId))
        put("actorSequence", JsonPrimitive(actorSequence))
        put("actorSignatureB64", JsonPrimitive(actorSignatureB64))
        put("baseVersion", baseVersion?.let { JsonPrimitive(it) } ?: JsonNull)
        put("batchId", batchId?.let { JsonPrimitive(it) } ?: JsonNull)
        if (batchIndex != null) put("batchIndex", JsonPrimitive(batchIndex))
        if (batchSize != null) put("batchSize", JsonPrimitive(batchSize))
        put("businessDate", JsonPrimitive(businessDate))
        put(
            "dependencies",
            buildJsonObject {
                for ((k, v) in dependencies.toSortedMap()) {
                    put(k, JsonPrimitive(v))
                }
            },
        )
        put("entityId", JsonPrimitive(entityId))
        put("entityType", JsonPrimitive(entityType))
        put("hlc", JsonPrimitive(hlc))
        put("intradaySequence", intradaySequence?.let { JsonPrimitive(it) } ?: JsonNull)
        put("keyEpoch", JsonPrimitive(keyEpoch))
        put("ledgerId", JsonPrimitive(ledgerId))
        put("opType", JsonPrimitive(opType))
        put("operationHash", JsonPrimitive(operationHash))
        put("operationId", JsonPrimitive(operationId))
        put("payload", payload)
        put("previousHash", JsonPrimitive(previousHash))
        put("protocolVersion", JsonPrimitive(protocolVersion))
        put("recordedAtUtc", JsonPrimitive(recordedAtUtc))
        put("rulesVersion", JsonPrimitive(rulesVersion))
    }
}

data class TrustedDeviceAuthInfo(
    val deviceId: String,
    val ed25519PublicKeyRaw: ByteArray,
    val status: String, // "active" | "revoked"
    val maxKeyEpoch: Int = Int.MAX_VALUE,
)

data class OperationValidationContext(
    val expectedLedgerId: String,
    val trustedDevices: Map<String, TrustedDeviceAuthInfo>,
    val existingSameIdHash: String? = null,
)

sealed interface OperationValidationResult {
    data object Valid : OperationValidationResult
    data class Rejected(
        val code: String,
        val conflictKind: String?,
        val reason: String,
    ) : OperationValidationResult
}

/**
 * Strict Operation Log v1 validator eliminating P0-06:
 * - Zero unknown `opType -> BUY` coercion
 * - Zero missing `accountId` -> default account fallback
 * - Zero missing `quantity` -> `1` guessing
 * - Enforces Ed25519 signature authenticity, active non-revoked device membership,
 *   canonical `operationHash`, same-ID tampering check, and fixed-scale decimal validation.
 */
object OperationValidator {

    val KNOWN_V1_OP_TYPES: Set<String> = setOf(
        "BUY", "SELL", "DIVIDEND", "INTEREST", "DIVIDEND_TAX_ADJUSTMENT", "DRIP", "FEE",
        "SPLIT", "CORPORATE_ACTION", "TRANSFER_INTERNAL", "TRANSFER_EXTERNAL",
        "OPENING_POSITION", "OPENING_SNAPSHOT", "LEGACY_MATCHED",
        "DEPOSIT", "WITHDRAW", "CONTRIBUTION", "REDEMPTION", "VALUATION",
        "FUND_SUBSCRIBE_PENDING", "FUND_SUBSCRIBE_CONFIRM", "REPAYMENT", "CALIBRATION", "CALIBRATE_SHARES",
        "ADJUSTMENT", "REVERSAL", "EDIT_ECONOMIC", "EDIT_NON_ECONOMIC",
        "ACCOUNT_CREATE", "ACCOUNT_UPDATE", "ACCOUNT_ARCHIVE",
        "INSTRUMENT_UPSERT", "ASSET_UPSERT", "HOLDINGS_SNAPSHOT_SET",
        "CASH_CHECKPOINT_SET", "RECONCILIATION_LOCK_SET", "RECONCILIATION_LOCK_RELEASE",
        "TAG_ADD", "TAG_REMOVE", "WATCHLIST_ADD", "WATCHLIST_REMOVE",
        "GOAL_UPSERT", "DCA_PLAN_UPSERT", "OBLIGATION_UPSERT", "ALERT_RULE_UPSERT",
        "FUND_DISCLOSURE_UPSERT", "REBALANCE_TARGET_UPSERT", "CSV_PRESET_UPSERT",
        "AI_WEEKLY_BRIEF_UPSERT",
        "CONFLICT_RESOLVE", "DEVICE_PAIR", "DEVICE_REVOKE", "KEY_EPOCH_ROTATE",
    )

    private val QTY_REQUIRED_OPS = setOf(
        "BUY", "SELL", "OPENING_POSITION", "LEGACY_MATCHED", "TRANSFER_EXTERNAL", "DRIP",
    )

    private val ACCOUNT_REQUIRED_OPS = setOf(
        "BUY", "SELL", "DIVIDEND", "INTEREST", "FEE", "DEPOSIT", "WITHDRAW",
        "TRANSFER_INTERNAL", "OPENING_POSITION", "HOLDINGS_SNAPSHOT_SET", "CASH_CHECKPOINT_SET",
    )

    private val VALID_CURRENCIES = GildstepConstants.SUPPORTED_CURRENCIES.toSet()
    private val ISO_DATE_RE = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private val HEX_64_RE = Regex("^[a-f0-9]{64}$")

    fun validate(
        op: WireLedgerOperation,
        ctx: OperationValidationContext,
    ): OperationValidationResult {
        if (op.protocolVersion != 1) {
            return OperationValidationResult.Rejected("UNSUPPORTED_PROTOCOL", null, "Unsupported protocolVersion ${op.protocolVersion}")
        }
        if (op.ledgerId != ctx.expectedLedgerId) {
            return OperationValidationResult.Rejected("LEDGER_ID_MISMATCH", null, "Operation belongs to a different ledgerId")
        }
        if (op.opType !in KNOWN_V1_OP_TYPES) {
            return OperationValidationResult.Rejected("UNKNOWN_OP_TYPE", "unknown_op_type", "Unknown opType '${op.opType}' rejected (never coerced to BUY)")
        }
        if (!ISO_DATE_RE.matches(op.businessDate)) {
            return OperationValidationResult.Rejected("INVALID_DATE", "other", "Invalid businessDate '${op.businessDate}'")
        }
        if (op.actorSequence < 1L || op.actorEpoch < 1 || op.keyEpoch < 1) {
            return OperationValidationResult.Rejected("INVALID_SEQUENCE", "other", "Non-positive actorSequence/actorEpoch/keyEpoch")
        }
        if (!HEX_64_RE.matches(op.operationHash) || !HEX_64_RE.matches(op.previousHash)) {
            return OperationValidationResult.Rejected("INVALID_HASH_FORMAT", "operation_hash_tampering", "Malformed operationHash or previousHash")
        }

        // Same operationId with differing operationHash -> tampering!
        if (ctx.existingSameIdHash != null && ctx.existingSameIdHash != op.operationHash) {
            return OperationValidationResult.Rejected(
                code = "OPERATION_TAMPERING",
                conflictKind = "operation_hash_tampering",
                reason = "Duplicate operationId '${op.operationId}' with mismatched operationHash",
            )
        }

        // Verify canonical hash matches body
        val recomputedHash = SyncCrypto.computeOperationHash(op.toBodyWithoutHashOrSig())
        if (recomputedHash != op.operationHash) {
            return OperationValidationResult.Rejected(
                code = "HASH_MISMATCH",
                conflictKind = "operation_hash_tampering",
                reason = "Canonical operationHash mismatch",
            )
        }

        // Verify actor is a trusted, active (non-revoked for this epoch) device and signature matches Ed25519 key
        val device = ctx.trustedDevices[op.actorId]
            ?: return OperationValidationResult.Rejected("UNTRUSTED_ACTOR", "operation_hash_tampering", "Actor '${op.actorId}' is not in trusted_devices")
        if (device.status == "revoked" && op.keyEpoch >= device.maxKeyEpoch) {
            return OperationValidationResult.Rejected("REVOKED_ACTOR", "operation_hash_tampering", "Revoked device cannot sign operations in epoch ${op.keyEpoch}")
        }
        if (!SyncCrypto.verifyOperationSignature(op.operationHash, op.actorSignatureB64, device.ed25519PublicKeyRaw)) {
            return OperationValidationResult.Rejected("INVALID_SIGNATURE", "operation_hash_tampering", "Ed25519 operation signature invalid")
        }

        // Strict payload schema checks (P0-06 elimination)
        val payload = op.payload
        if (op.opType == "AI_WEEKLY_BRIEF_UPSERT") {
            when (val res = AiWeeklyBriefValidator.validatePayloadJson(payload)) {
                is AiWeeklyBriefValidationResult.Valid -> return OperationValidationResult.Valid
                is AiWeeklyBriefValidationResult.Invalid -> {
                    return OperationValidationResult.Rejected(res.code, "other", res.reason)
                }
            }
        }
        if (op.opType in ACCOUNT_REQUIRED_OPS) {
            val accId = payload.stringField("accountId")
            if (accId.isNullOrBlank()) {
                return OperationValidationResult.Rejected("MISSING_ACCOUNT_ID", "missing_prerequisite_entity", "Missing required accountId (zero default fallback)")
            }
        }
        if (op.opType in QTY_REQUIRED_OPS) {
            val qtyStr = payload.stringField("quantity")
                ?: return OperationValidationResult.Rejected("MISSING_QUANTITY", "other", "Missing required quantity (never guesses 1)")
            val parsedQty = MoneyMath.parseScaledQty(qtyStr)
            if (parsedQty !is MoneyParseResult.Ok || parsedQty.value <= 0L) {
                return OperationValidationResult.Rejected("INVALID_QUANTITY", "other", "Quantity must be positive 1e8 decimal")
            }
        }
        payload.stringField("currency")?.let { ccy ->
            if (ccy.uppercase() !in VALID_CURRENCIES) {
                return OperationValidationResult.Rejected("INVALID_CURRENCY", "other", "Unsupported currency '$ccy'")
            }
            payload.stringField("grossAmount")?.let { g ->
                if (MoneyMath.parseMinorUnits(
                        g,
                        ccy,
                        allowNegative = op.opType in setOf("ADJUSTMENT", "TRANSFER_INTERNAL", "DIVIDEND_TAX_ADJUSTMENT"),
                    ) !is MoneyParseResult.Ok
                ) {
                    return OperationValidationResult.Rejected("INVALID_AMOUNT", "other", "Invalid minor precision for currency $ccy")
                }
            }
            payload.stringField("fee")?.let { f ->
                if (MoneyMath.parseMinorUnits(f, ccy) !is MoneyParseResult.Ok) {
                    return OperationValidationResult.Rejected("INVALID_FEE", "other", "Invalid fee minor precision for $ccy")
                }
            }
            payload.stringField("tax")?.let { t ->
                if (MoneyMath.parseMinorUnits(
                        t,
                        ccy,
                        allowNegative = op.opType == "DIVIDEND_TAX_ADJUSTMENT",
                    ) !is MoneyParseResult.Ok
                ) {
                    return OperationValidationResult.Rejected("INVALID_TAX", "other", "Invalid tax minor precision for $ccy")
                }
            }
        }
        payload.stringField("unitPrice")?.let { p ->
            if (MoneyMath.parseScaledPrice(p) !is MoneyParseResult.Ok) {
                return OperationValidationResult.Rejected("INVALID_PRICE", "other", "Unit price exceeds 1e6 (6dp) precision")
            }
        }
        payload.stringField("txFxRate")?.let { fx ->
            val r = MoneyMath.parseFxMicros(fx)
            if (r !is MoneyParseResult.Ok || r.value <= 0L) {
                return OperationValidationResult.Rejected("INVALID_FX", "other", "Invalid txFxRate")
            }
        }

        // Batch validation
        if (op.batchId != null) {
            val bs = op.batchSize
            val bi = op.batchIndex
            if (bs != null && (bs < 2 || bi == null || bi < 0 || bi >= bs)) {
                return OperationValidationResult.Rejected("INVALID_BATCH", "other", "Malformed atomic batchId metadata")
            }
        }

        return OperationValidationResult.Valid
    }
}

internal fun JsonObject.stringField(key: String): String? {
    val el: JsonElement = this[key] ?: return null
    if (el is JsonNull) return null
    return runCatching { el.jsonPrimitive.content }.getOrNull()
}
