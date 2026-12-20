package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import androidx.core.database.sqlite.transaction
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefEnvelope
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidator
import io.github.suirinx.gildstep.domain.ledger.BenchmarkSeriesPoint
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.IntradayOrdering
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.ActivityPageItem
import io.github.suirinx.gildstep.model.AlertRuleRecord
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.CashCheckpointRecord
import io.github.suirinx.gildstep.model.CashEntryRecord
import io.github.suirinx.gildstep.model.CorporateActionRecord
import io.github.suirinx.gildstep.model.CsvImportPresetRecord
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.FundDisclosureRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.GoalRecord
import io.github.suirinx.gildstep.model.HoldingsSnapshotRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.ObligationRecord
import io.github.suirinx.gildstep.model.PositionEntryRecord
import io.github.suirinx.gildstep.model.QuoteHistoryRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.RebalanceTargetRecord
import io.github.suirinx.gildstep.model.WatchlistItemRecord
import io.github.suirinx.gildstep.sync.merge.MergeEvaluationState
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.merge.brokerCashGross
import io.github.suirinx.gildstep.sync.merge.hasBrokerCashId
import io.github.suirinx.gildstep.sync.merge.reversalTarget
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.operations.stringField
import io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.protocol.VaultKeyManager
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable
private data class SingleOpOutboxEnvelope(
    val operations: List<WireLedgerOperation>,
)

data class ClearLedgerHistoryReport(
    val deletedEventsCount: Int,
    val deletedAssetsCount: Int,
    val deletedAccountsCount: Int,
    val backupFileName: String?,
)

data class RecordEconomicEventInput(
    val accountId: String,
    val eventType: String, // BUY, SELL, DIVIDEND, INTEREST, FEE, DEPOSIT, WITHDRAW, OPENING_POSITION, HOLDINGS_SNAPSHOT, SPLIT, FUND_SUBSCRIBE_PENDING, FUND_SUBSCRIBE_CONFIRM
    val businessDate: String,
    val currency: String,
    val symbol: String? = null,
    val market: String? = null,
    val assetName: String? = null,
    val assetType: String? = null,
    val quantityScaled: Long = 0L,
    val unitPriceScaled: Long = 0L,
    val grossAmountMinor: Long = 0L,
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val txFxRateMicros: Long = MoneyMath.FX_SCALE,
    val txBaseCurrency: String? = null,
    val splitRatioMicros: Long? = null,
    val intradaySequence: Int? = null,
    val source: String = "manual",
    val institutionCode: String? = null,
    val externalAccountRef: String? = null,
    val brokerOrderId: String? = null,
    val secondaryBrokerOrderIds: List<String> = emptyList(),
    val namespacedBrokerOrderIds: List<String> = emptyList(),
    val brokerChannelKind: String = "statement", // "statement" | "live_fill" | "manual_fill"
    val externalIdAuthoritative: Boolean = true,
    val note: String? = null,
    val batchId: String? = null,
    val batchSize: Int? = null,
    val batchIndex: Int? = null,
    val settleCashAutomatically: Boolean = true,
    val pendingConfirmation: Boolean = false,
    val cutoffWindow: String? = null, // "BEFORE_1500" | "AFTER_1500"
    val allowShortOrOversell: Boolean = false,
)

data class CommittedOperationReceipt(
    val operationId: String,
    val eventId: String,
    val operationHash: String,
    val actorSeq: Long,
)

/**
 * Atomic single-transaction economic ledger repository backed by `gildstep_ledger.db` (WAL)
 * and `gildstep_market_cache.db`.
 *
 * Every economic write atomically inserts the immutable `ledger_operations` record (chained via
 * `previous_hash` + `operation_hash`), materializes `ledger_events` + `position_entries` +
 * `cash_entries` (+ optional `holdings_snapshots`), and enqueues an encrypted `sync_outbox` packet
 * inside ONE SQLite WAL transaction — guaranteeing crash-atomic zero data loss (Gate #04 & #05).
 */
class LedgerRepository(
    private val dbHelper: GildstepLedgerDbHelper,
    private val marketCacheDbHelper: MarketCacheDbHelper,
    private val accountRepo: AccountRepository,
    private val recoveryGuard: CorruptionRecoveryGuard,
    private val outboxEncryptor: ((ByteArray) -> ByteArray)? = null,
    private val identityProvider: (() -> DeviceIdentityKeys)? = null,
    private val keyManagerProvider: ((String) -> VaultKeyManager)? = null,
    private val localDisplayName: String = "Android Device",
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    private val fallbackIdentity: DeviceIdentityKeys by lazy {
        SyncCrypto.generateDeviceIdentityKeys()
    }

    private val fallbackKeyManagers = LinkedHashMap<String, VaultKeyManager>()

    init {
        dbHelper.projectBrokerResolutionInTx = ::projectBrokerResolutionInTx
    }

    private fun resolveIdentity(): DeviceIdentityKeys =
        identityProvider?.invoke() ?: fallbackIdentity

    @Synchronized
    private fun resolveKeyManager(ledgerId: String): VaultKeyManager {
        keyManagerProvider?.let { return it(ledgerId) }
        fallbackKeyManagers[ledgerId]?.let { return it }
        while (fallbackKeyManagers.size >= MAX_FALLBACK_KEY_MANAGERS) {
            val eldest = fallbackKeyManagers.keys.firstOrNull() ?: break
            fallbackKeyManagers.remove(eldest)?.wipeAll()
        }
        return VaultKeyManager(ledgerId).apply {
            setMasterKey(1, SyncCrypto.randomBytes(32), makeActive = true)
        }.also { fallbackKeyManagers[ledgerId] = it }
    }

    private val _revisionFlow = MutableStateFlow(0L)
    val revisionFlow: StateFlow<Long> = _revisionFlow.asStateFlow()

    fun notifyChanged() {
        _revisionFlow.value = _revisionFlow.value + 1L
    }

    /**
     * Initializes local vault identity metadata (`ledger_id`, `local_actor_id` = Ed25519 deviceId,
     * `local_actor_epoch=1`) inside `app_meta` and registers this device in `trusted_devices`
     * without creating ANY demo accounts or fake assets.
     */
    suspend fun initializeFreshVaultIdentity(): String = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        accountRepo.ensureDefaultGroups()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()
        val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
        setMetaInTx(db, "local_actor_id", identity.deviceId, now)
        getOrCreateMeta(db, "local_actor_epoch", now) { "1" }
        getOrCreateMeta(db, "active_key_epoch", now) { "1" }
        ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch = 1, now = now)
        notifyChanged()
        ledgerId
    }

    suspend fun getLedgerId(): String? = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        db.rawQuery("SELECT value_json FROM app_meta WHERE key = 'ledger_id'", null).use { c ->
            if (c.moveToFirst()) c.getString(0).trim('"') else null
        }
    }

    /**
     * Commits a single economic operation and projects all materialized ledger tables atomically,
     * signing with local Ed25519 [DeviceIdentityKeys] and encrypting the `sync_outbox` packet via `GSOP1`.
     * Supports an optional [simulateCrashBeforeCommit] hook for durability rollback tests.
     */
    suspend fun writeOperationAndProject(
        input: RecordEconomicEventInput,
        simulateCrashBeforeCommit: Boolean = false,
    ): CommittedOperationReceipt = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        if (input.importChannel() != null) {
            return@withContext writeBrokerBatchIdempotentInSingleTx(listOf(input)).singleOrNull()
                ?: error("BROKER_BATCH_CONFLICT")
        }
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        val receipt = db.run {
            beginTransaction()
            try {
                if (input.source == "csv") checkBrokerImport(listOf(input), identity.deviceId)
                val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
                val keyManager = resolveKeyManager(ledgerId)
                val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
                val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                    .coerceAtLeast(1)
                setMetaInTx(db, "local_actor_id", identity.deviceId, now)
                ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

                val out = writeOperationInTx(
                    db = db,
                    input = input,
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    now = now,
                )

                if (simulateCrashBeforeCommit) {
                    throw RuntimeException("Simulated process crash prior to SQLite WAL commit")
                }

                setTransactionSuccessful()
                out
            } finally {
                endTransaction()
            }
        }
        // P0-10: Fire revision notification strictly AFTER SQLite WAL commit completes!
        notifyChanged()
        receipt
    }

    data class BrokerBatchAccountSpec(
        val institutionCode: String,
        val externalAccountRef: String,
        val preferredName: String,
        val currency: String,
    )

    data class BrokerBatchCommitResult(
        val committed: List<CommittedOperationReceipt>,
        val skippedActiveCount: Int = 0,
        val skippedReversedCount: Int = 0,
        val skippedOverlapReconcileCount: Int = 0,
    )

    private sealed interface AuthoritativeMatchResult {
        data object NoMatch : AuthoritativeMatchResult
        data class ExactMatch(
            val eventId: String,
            val status: String,
            val promotedWithholding: Boolean = false,
        ) : AuthoritativeMatchResult
        data object EconomicConflict : AuthoritativeMatchResult
        data class Replacement(val aliases: List<String>, val dependencies: Map<String, Long>) : AuthoritativeMatchResult
    }

    private fun brokerImportRow(input: RecordEconomicEventInput): RecordEconomicEventInput {
        val primary = input.brokerOrderId.orEmpty().trim()
        if (input.source == "manual" || input.brokerChannelKind == "manual_fill") {
            check(input.source == "manual" && isSyntheticOrNonAuthoritativeBrokerId(primary) &&
                input.namespacedBrokerOrderIds.isEmpty() && input.secondaryBrokerOrderIds.isEmpty()
            ) { "MANUAL_BROKER_FILL_DISABLED" }
            return input
        }
        if (input.source == "csv") return input
        check(input.importChannel() != null) { "BROKER_IMPORT_CHANNEL_LOCKED" }
        val keys = if (input.externalIdAuthoritative && !isSyntheticOrNonAuthoritativeBrokerId(primary)) {
            collectAuthoritativeAliasKeys(input, primary)
        } else emptyList()
        return input.copy(
            institutionCode = input.institutionCode?.trim()?.lowercase(),
            externalAccountRef = input.externalAccountRef?.trim(),
            namespacedBrokerOrderIds = keys,
        ).canonicalBrokerCash()
    }

    internal suspend fun previewBrokerImport(rows: List<RecordEconomicEventInput>) = withContext(Dispatchers.IO) {
        dbHelper.readableDatabase.checkBrokerImport(rows.map(::brokerImportRow), resolveIdentity().deviceId)
    }

    data class ImportBatchReceiptInput(
        val fileSha256: String,
        val presetId: String?,
        val rowCount: Int,
        val skippedDuplicateCount: Int,
        val rowHashesJson: String,
    )

    /** Repeat the preview guard under the writer lock, then commit every compatible row or none. */
    suspend fun writeBrokerBatchWithAccountMappingInSingleTx(
        items: List<Pair<BrokerBatchAccountSpec?, RecordEconomicEventInput>>,
        importBatchReceipt: ImportBatchReceiptInput? = null,
    ): BrokerBatchCommitResult = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        if (items.isEmpty()) return@withContext BrokerBatchCommitResult(emptyList())
        val db = dbHelper.writableDatabase
        recoverBrokerDecisionsOnFirstUse(db)
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        val committed = mutableListOf<CommittedOperationReceipt>()
        val insertedEventIdsThisBatch = hashSetOf<String>()
        val matchedOverlapEventIdsThisBatch = hashSetOf<String>()
        var skippedActive = 0
        var skippedReversed = 0
        var skippedOverlapReconcile = 0
        val resolvedAccountsInTx = hashMapOf<String, String>()
        db.transaction {
            val rows = items.map { (spec, input) ->
                if (spec != null) {
                    check(spec.institutionCode.trim().equals(input.institutionCode?.trim(), true) &&
                        spec.externalAccountRef.trim() == input.externalAccountRef?.trim()
                    ) { "INVALID_ACCOUNT_ID" }
                }
                brokerImportRow(if (spec == null) input else input.copy(accountId = ""))
            }
            db.checkBrokerImport(rows, identity.deviceId)
            removeOrphanBrokerAliasesInTx(db)
            db.restoreBrokerAliases(rows)
            val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
            val keyManager = resolveKeyManager(ledgerId)
            val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
            val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) {
                keyManager.activeKeyEpoch.coerceAtLeast(1).toString()
            }.toIntOrNull() ?: 1).coerceAtLeast(1)
            setMetaInTx(db, "local_actor_id", identity.deviceId, now)
            ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

            val aliases = statementAliasComponents(rows) { it.namespacedBrokerOrderIds }
            // P1 #8: Pre-commit intra-batch conflict validation before writing any row!
            val seenIntraBatchByAlias = hashMapOf<String, String>()
            for ((idx, r) in rows.withIndex()) {
                val instNorm = r.institutionCode?.trim()?.lowercase().orEmpty()
                if (instNorm.isEmpty()) continue
                val extRef = r.externalAccountRef?.trim().orEmpty()
                val evTypeNorm = mapToLedgerEventType(r.eventType.trim().uppercase())
                val econSig = listOf(
                    r.businessDate,
                    r.symbol?.trim()?.uppercase().orEmpty(),
                    r.currency.trim().uppercase(),
                    r.quantityScaled.toString(),
                    r.unitPriceScaled.toString(),
                    r.grossAmountMinor.toString(),
                    r.feeMinor.toString(),
                    r.taxMinor.toString(),
                ).joinToString("|")
                val rowAliasKeys = aliases[idx].ifEmpty {
                    val rawId = r.brokerOrderId?.trim().orEmpty()
                    if (rawId.isNotEmpty() && r.externalIdAuthoritative && !isSyntheticOrNonAuthoritativeBrokerId(rawId)) {
                        listOf("id:$rawId")
                    } else {
                        emptyList()
                    }
                }
                for (ak in rowAliasKeys) {
                    val composite = "$instNorm|$extRef|$evTypeNorm|$ak"
                    val prevSig = seenIntraBatchByAlias.putIfAbsent(composite, econSig)
                    if (prevSig != null && prevSig != econSig) {
                        error("BROKER_BATCH_CONFLICT")
                    }
                }
            }
            val redundantFees = db.checkBrokerTypesAndFindRedundantFees(rows, aliases)
            skippedActive += redundantFees.size
            for ((index, rawInput) in rows.withIndex()) {
                if (index in redundantFees) continue
                val acctSpec = items[index].first
                val inst = rawInput.institutionCode?.trim().orEmpty()
                val extAcct = rawInput.externalAccountRef?.trim().orEmpty()
                val orderId = rawInput.brokerOrderId?.trim().orEmpty()
                var authoritativeAliasKeys = aliases[index]
                val primaryIsAuthoritative = authoritativeAliasKeys.isNotEmpty()
                var observedReversals = emptyMap<String, Long>()

                if (inst.isNotEmpty() && primaryIsAuthoritative) {
                    when (
                        val match = findExistingAuthoritativeEventInTx(
                            db = db,
                            institutionCode = inst,
                            externalAccountRef = extAcct,
                            primaryOrderId = orderId,
                            aliasKeys = authoritativeAliasKeys,
                            input = rawInput,
                        )
                    ) {
                        is AuthoritativeMatchResult.ExactMatch -> {
                            val newlyPersisted = persistBrokerAliasesInTx(
                                db = db,
                                institutionCode = inst,
                                externalAccountRef = extAcct,
                                aliasKeys = authoritativeAliasKeys,
                                eventId = match.eventId,
                            )
                            if (newlyPersisted.isNotEmpty() || match.promotedWithholding) {
                                emitSignedBrokerAliasUpdateInTx(
                                    db = db,
                                    ledgerId = ledgerId,
                                    identity = identity,
                                    keyManager = keyManager,
                                    actorEpoch = actorEpoch,
                                    keyEpoch = keyEpoch,
                                    targetEventId = match.eventId,
                                    businessDate = rawInput.businessDate,
                                    institutionCode = inst,
                                    externalAccountRef = extAcct,
                                    brokerAliases = if (match.promotedWithholding) db.brokerAliasesOf(match.eventId) else newlyPersisted,
                                    now = now,
                                    promotedWithholding = match.promotedWithholding,
                                )
                            }
                            if (match.status.equals("reversed", ignoreCase = true)) {
                                skippedReversed += 1
                            } else {
                                skippedActive += 1
                            }
                            continue
                        }
                        AuthoritativeMatchResult.EconomicConflict -> error("BROKER_BATCH_CONFLICT")
                        is AuthoritativeMatchResult.Replacement -> {
                            authoritativeAliasKeys = match.aliases
                            observedReversals = match.dependencies
                        }
                        AuthoritativeMatchResult.NoMatch -> Unit
                    }
                }
                val finalAccountId = if (acctSpec != null) {
                    val cacheKey = "${acctSpec.institutionCode.lowercase()}|${acctSpec.externalAccountRef.trim()}"
                    resolvedAccountsInTx.getOrPut(cacheKey) {
                        accountRepo.resolveOrCreateMappedBrokerAccountInTx(
                            db = db,
                            institutionCode = acctSpec.institutionCode,
                            externalAccountRef = acctSpec.externalAccountRef,
                            preferredName = acctSpec.preferredName,
                            currency = acctSpec.currency,
                            now = now,
                        )
                    }
                } else {
                    rawInput.accountId
                }

                // P0 #6, P0 #7, P0 #8: Detect active cross-channel / synthetic economic-fingerprint overlap
                // from the SAME broker (comparing signed cash effect incl. fee/tax for zero-gross rows).
                if (inst.isNotEmpty() && hasActiveCrossChannelBrokerOverlapInTx(
                        db = db,
                        institutionCode = inst,
                        externalAccountRef = extAcct,
                        accountId = finalAccountId,
                        input = rawInput,
                        insertedEventIdsThisBatch = insertedEventIdsThisBatch,
                        matchedOverlapEventIdsThisBatch = matchedOverlapEventIdsThisBatch,
                    )
                ) {
                    skippedOverlapReconcile += 1
                    continue
                }

                val persistedBrokerOrderId = if (primaryIsAuthoritative) {
                    allocateBrokerOrderIdInTx(db, inst, extAcct, orderId, authoritativeAliasKeys, rawInput.eventType)
                } else null

                val effectiveInput = rawInput.copy(
                    accountId = finalAccountId,
                    brokerOrderId = persistedBrokerOrderId,
                    namespacedBrokerOrderIds = authoritativeAliasKeys,
                )
                val receipt = writeOperationInTx(
                    db = db,
                    input = effectiveInput,
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    now = now,
                    dependencies = observedReversals,
                )
                if (inst.isNotEmpty() && primaryIsAuthoritative) {
                    persistBrokerAliasesInTx(
                        db = db,
                        institutionCode = inst,
                        externalAccountRef = extAcct,
                        aliasKeys = authoritativeAliasKeys,
                        eventId = receipt.eventId,
                        transferReversed = observedReversals.isNotEmpty(),
                    )
                }
                insertedEventIdsThisBatch += receipt.eventId
                committed += receipt
            }
            if (items.any { it.second.eventType in setOf("DIVIDEND", "FEE", WITHHOLDING) }) db.linkBrokerWithholding()
            if (importBatchReceipt != null) {
                val batchCv = ContentValues().apply {
                    put("id", "imp-${UUID.randomUUID().toString().take(12)}")
                    put("file_sha256", importBatchReceipt.fileSha256)
                    put("preset_id", importBatchReceipt.presetId)
                    put("row_count", importBatchReceipt.rowCount)
                    put("imported_count", committed.size)
                    put(
                        "skipped_duplicate_count",
                        importBatchReceipt.skippedDuplicateCount + skippedActive + skippedReversed + skippedOverlapReconcile,
                    )
                    put("row_hashes_json", importBatchReceipt.rowHashesJson)
                    put("imported_at", now)
                }
                db.insertOrThrow("import_batches", null, batchCv)
            }
        }
        if (committed.isNotEmpty()) {
            notifyChanged()
        }
        BrokerBatchCommitResult(
            committed = committed,
            skippedActiveCount = skippedActive,
            skippedReversedCount = skippedReversed,
            skippedOverlapReconcileCount = skippedOverlapReconcile,
        )
    }

    private fun removeOrphanBrokerAliasesInTx(db: SQLiteDatabase) {
        db.execSQL("DELETE FROM broker_id_aliases WHERE event_id NOT IN (SELECT id FROM ledger_events)")
    }

    // A legacy UNIQUE index spans all namespaces and event types. This storage key never
    // substitutes for the authoritative aliases carried by the operation.
    private fun allocateBrokerOrderIdInTx(
        db: SQLiteDatabase,
        institutionCode: String,
        externalAccountRef: String,
        orderId: String,
        aliases: List<String>,
        eventType: String,
    ): String {
        fun available(candidate: String) = !db.rawQuery(
            "SELECT 1 FROM ledger_events WHERE institution_code = ? AND COALESCE(external_account_ref, '') = ? AND broker_order_id = ? LIMIT 1",
            arrayOf(institutionCode, externalAccountRef, candidate),
        ).use { it.moveToFirst() }
        if (available(orderId)) return orderId
        val qualified = aliases.firstOrNull() ?: orderId
        if (qualified != orderId && available(qualified)) return qualified
        val typed = "${mapToLedgerEventType(eventType.trim().uppercase()).lowercase()}:$qualified"
        if (available(typed)) return typed
        var suffix = 2
        while (!available("$typed#$suffix")) suffix++
        return "$typed#$suffix"
    }

    private fun collectAuthoritativeAliasKeys(
        input: RecordEconomicEventInput,
        primaryOrderId: String,
    ): List<String> {
        val out = linkedSetOf<String>()
        if (input.namespacedBrokerOrderIds.isNotEmpty()) {
            for (raw in input.namespacedBrokerOrderIds) {
                val clean = raw.trim()
                val valuePart = clean.substringAfter(':', clean)
                if (clean.isNotEmpty() && valuePart.isNotEmpty() && !isSyntheticOrNonAuthoritativeBrokerId(valuePart)) {
                    out += clean
                }
            }
        } else {
            val rawCandidates = buildList {
                if (primaryOrderId.isNotEmpty()) add(primaryOrderId)
                for (sec in input.secondaryBrokerOrderIds) {
                    val s = sec.trim()
                    if (s.isNotEmpty() && !isSyntheticOrNonAuthoritativeBrokerId(s)) add(s)
                }
            }
            for (cid in rawCandidates) {
                val hasKnownNs = KNOWN_ALIAS_NAMESPACES.any { cid.startsWith(it) }
                out += if (hasKnownNs) cid else "id:$cid"
            }
        }
        return out.toList()
    }

    private fun persistBrokerAliasesInTx(
        db: SQLiteDatabase,
        institutionCode: String,
        externalAccountRef: String,
        aliasKeys: List<String>,
        eventId: String,
        transferReversed: Boolean = false,
    ): List<String> {
        val eventType = db.rawQuery("SELECT event_type FROM ledger_events WHERE id = ?", arrayOf(eventId)).use {
            check(it.moveToFirst()) { "Missing broker alias owner" }
            it.getString(0)
        }
        val newlyInserted = mutableListOf<String>()
        for (key in aliasKeys) {
            if (transferReversed) {
                db.execSQL(
                    """
                    UPDATE broker_id_aliases SET event_id = ?
                    WHERE institution_code = ? AND external_account_ref = ? AND alias_key = ? AND event_id != ?
                      AND EXISTS (SELECT 1 FROM ledger_events WHERE id = event_id AND materialized_status = 'reversed')
                    """.trimIndent(),
                    arrayOf(eventId, institutionCode, externalAccountRef, "$eventType|$key", eventId),
                )
            }
            val cv = ContentValues().apply {
                put("institution_code", institutionCode)
                put("external_account_ref", externalAccountRef)
                put("alias_key", "$eventType|$key")
                put("event_id", eventId)
            }
            val rowId = db.insertWithOnConflict("broker_id_aliases", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
            if (rowId != -1L) {
                newlyInserted += key
            }
        }
        return newlyInserted
    }

    private fun emitSignedBrokerAliasUpdateInTx(
        db: SQLiteDatabase,
        ledgerId: String,
        identity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        actorEpoch: Int,
        keyEpoch: Int,
        targetEventId: String,
        businessDate: String,
        institutionCode: String,
        externalAccountRef: String,
        brokerAliases: List<String>,
        now: String,
        promotedWithholding: Boolean = false,
    ) {
        if (brokerAliases.isEmpty()) return
        val opId = "op-alias-${UUID.randomUUID().toString().take(12)}"
        val (prevSeq, prevHash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
        val nextSeq = prevSeq + 1L
        val aliasesArray = kotlinx.serialization.json.buildJsonArray {
            brokerAliases.distinct().sorted().forEach { add(JsonPrimitive(it)) }
        }
        val payloadObj = buildJsonObject {
            put("brokerAliases", aliasesArray)
            if (promotedWithholding) put("brokerEventType", JsonPrimitive(WITHHOLDING))
            put("externalAccountRef", JsonPrimitive(externalAccountRef))
            put("institutionCode", JsonPrimitive(institutionCode))
        }
        val signedOp = buildSignedWireOperation(
            opId = opId,
            ledgerId = ledgerId,
            keyEpoch = keyEpoch,
            identity = identity,
            actorEpoch = actorEpoch,
            actorSeq = nextSeq,
            businessDate = businessDate,
            opType = "EDIT_NON_ECONOMIC",
            entityType = "ledger_event",
            entityId = targetEventId,
            payloadObj = payloadObj,
            recordedAtUtc = now,
            previousHash = prevHash,
            dependencies = db.eventDependencies(targetEventId),
        )
        insertWireOperationAndOutboxInTx(db, signedOp, keyManager, now)
    }

    private fun findExistingAuthoritativeEventInTx(
        db: SQLiteDatabase,
        institutionCode: String,
        externalAccountRef: String,
        primaryOrderId: String,
        aliasKeys: List<String>,
        input: RecordEconomicEventInput,
    ): AuthoritativeMatchResult {
        val incomingEvType = mapToLedgerEventType(input.eventType.trim().uppercase())
        val owners = linkedMapOf<String, String>()
        var pending = false
        for (key in aliasKeys) {
            db.rawQuery(
                """
                SELECT le.id, le.materialized_status, bia.pending
                FROM (
                    SELECT institution_code, external_account_ref, alias_key, event_id, 0 AS pending FROM broker_id_aliases
                    UNION ALL
                    SELECT institution_code, external_account_ref, alias_key, event_id, 1 FROM broker_pending_aliases
                ) bia
                INNER JOIN ledger_events le ON le.id = bia.event_id
                WHERE bia.institution_code = ? AND bia.external_account_ref = ?
                  AND bia.alias_key = ? AND le.event_type = ?
                """.trimIndent(),
                arrayOf(institutionCode, externalAccountRef, "$incomingEvType|$key", incomingEvType),
            ).use { c ->
                while (c.moveToNext()) {
                    owners[c.getString(0)] = c.getString(1)
                    if (c.getInt(2) != 0) pending = true
                }
            }
        }

        // Recover pre-alias records, including a separate fee whose alias was previously
        // occupied by the trade. Never use a bare ID to override an explicit namespace.
        if (owners.isEmpty()) {
            val candidates = linkedSetOf(primaryOrderId, "${incomingEvType.lowercase()}:$primaryOrderId")
            candidates += aliasKeys
            candidates += input.secondaryBrokerOrderIds.map { it.trim() }.filterNot { isSyntheticOrNonAuthoritativeBrokerId(it) }
            for (candidate in candidates) {
                db.rawQuery(
                    """
                    SELECT le.id, le.materialized_status FROM ledger_events le
                    WHERE le.institution_code = ? AND COALESCE(le.external_account_ref, '') = ?
                      AND le.broker_order_id = ? AND le.event_type = ?
                      AND (? = 'legacy' OR NOT EXISTS (
                        SELECT 1 FROM broker_id_aliases bia WHERE bia.event_id = le.id
                          AND bia.alias_key NOT LIKE '%|id:%'
                      ))
                    """.trimIndent(),
                    arrayOf(institutionCode, externalAccountRef, candidate, incomingEvType,
                        if (aliasKeys.all { it.startsWith("id:") }) "legacy" else "explicit"),
                ).use { c ->
                    while (c.moveToNext()) owners[c.getString(0)] = c.getString(1)
                }
            }
        }
        if (owners.isEmpty()) {
            val legacy = db.matchLegacyWithholding(input, aliasKeys) ?: return AuthoritativeMatchResult.NoMatch
            if (!legacy.compatible) return AuthoritativeMatchResult.EconomicConflict
            val matchingId = legacy.owners.single()
            val promoted = incomingEvType == WITHHOLDING &&
                db.promoteBrokerWithholding(matchingId, institutionCode, externalAccountRef)
            return AuthoritativeMatchResult.ExactMatch(matchingId, "active", promoted)
        }
        val owner = owners.entries.first()
        if (owners.size == 1 && owner.value == "reversed") {
            // Require a real cancellation. A migration or calibration status alone
            // is not permission to repost, and cannot establish causal precedence.
            val observed = db.eventDependencies(owner.key, reversals = true)
            if (observed.isNotEmpty()) {
                return AuthoritativeMatchResult.Replacement((aliasKeys + db.brokerAliasesOf(owner.key)).distinct(), observed)
            }
        }
        if (pending || owners.size != 1 || owner.value == "quarantined" || !isEconomicallyCompatibleEventInTx(db, owner.key, input)) {
            return AuthoritativeMatchResult.EconomicConflict
        }
        return AuthoritativeMatchResult.ExactMatch(owner.key, owner.value)
    }

    private fun isEconomicallyCompatibleEventInTx(
        db: SQLiteDatabase,
        existingEventId: String,
        input: RecordEconomicEventInput,
    ): Boolean {
        val evType = mapToLedgerEventType(input.eventType.trim().uppercase())
        val currency = input.currency.trim().uppercase()
        val cleanSym = input.symbol?.trim()?.uppercase().orEmpty()
        val absQty = kotlin.math.abs(input.quantityScaled)
        val resolvedGross = if (input.grossAmountMinor == 0L && input.quantityScaled > 0L && input.unitPriceScaled > 0L) {
            MoneyMath.calcGrossMinor(input.quantityScaled, input.unitPriceScaled, currency)
        } else input.grossAmountMinor
        val expectedCash = computeCashDeltaAndRole(
            input.eventType.trim().uppercase(), resolvedGross, input.feeMinor, input.taxMinor, input.settleCashAutomatically,
        )?.first
        val payload = db.rawQuery(
            """
            SELECT op.payload_json FROM ledger_events e
            LEFT JOIN ledger_operations op ON op.operation_id = e.source_operation_id
            WHERE e.id = ? AND e.event_type = ? AND e.business_date = ?
            """.trimIndent(),
            arrayOf(existingEventId, evType, input.businessDate),
        ).use { c ->
            if (!c.moveToFirst()) return false
            if (c.isNull(0)) null else json.parseToJsonElement(c.getString(0)).jsonObject
        }
        db.rawQuery(
            "SELECT currency, amount_delta_minor FROM cash_entries WHERE event_id = ?",
            arrayOf(existingEventId),
        ).use { c ->
            if (expectedCash == null) {
                if (c.moveToFirst()) return false
            } else if (!c.moveToFirst() || c.getString(0) != currency || c.getLong(1) != expectedCash || c.moveToNext()) {
                return false
            }
        }
        if (cleanSym.isNotEmpty() && evType in POSITION_OP_TYPES) {
            val mkt = input.market?.takeIf { it.isNotBlank() } ?: inferMarketFromSymbol(cleanSym)
            val resolvedStdSym = InstrumentIdentityResolver.resolve(
                symbol = cleanSym,
                market = mkt,
                assetType = input.assetType,
                currencyOverride = input.currency,
            ).standardSymbol.uppercase()
            return db.rawQuery(
                """
                SELECT 1
                FROM position_entries pe
                INNER JOIN instruments i ON i.id = pe.instrument_id
                WHERE pe.event_id = ?
                  AND (UPPER(i.standard_symbol) = ? OR UPPER(i.standard_symbol) = ? OR UPPER(i.display_symbol) = ?)
                  AND pe.quantity_delta_scaled = CAST(? AS INTEGER)
                  AND pe.unit_price_scaled = CAST(? AS INTEGER)
                  AND pe.gross_amount_minor = CAST(? AS INTEGER)
                  AND pe.fee_minor = CAST(? AS INTEGER)
                  AND pe.tax_minor = CAST(? AS INTEGER)
                  AND pe.currency = ?
                LIMIT 1
                """.trimIndent(),
                arrayOf(
                    existingEventId,
                    cleanSym,
                    resolvedStdSym,
                    cleanSym,
                    (if (evType == "SELL" || evType == "REDEMPTION") -absQty else absQty).toString(),
                    kotlin.math.abs(input.unitPriceScaled).toString(),
                    kotlin.math.abs(resolvedGross).toString(),
                    input.feeMinor.toString(),
                    input.taxMinor.toString(),
                    currency,
                ),
            ).use { it.moveToFirst() }
        }
        // Cash rows carry only the net effect. Verify the breakdown against their immutable operation.
        if (payload == null || evType in setOf("BUY", "SELL")) return false
        // Reclassified legacy fees have already passed the exact cash, date and identity checks.
        if (evType == WITHHOLDING) {
            val priorSymbol = payload.stringField("symbol").orEmpty().trim().uppercase()
            return cleanSym.isEmpty() || priorSymbol.isEmpty() || priorSymbol == cleanSym
        }
        fun minor(raw: String?): Long? =
            (MoneyMath.parseMinorUnits(raw ?: "0", currency, allowNegative = true) as? MoneyParseResult.Ok)?.value
        return minor(payload.stringField("grossAmount") ?: payload.stringField("amount")) == resolvedGross &&
            minor(payload.stringField("fee")) == input.feeMinor &&
            minor(payload.stringField("tax")) == input.taxMinor
    }


    private fun isSyntheticOrNonAuthoritativeBrokerId(rawId: String?): Boolean {
        val clean = rawId?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return true
        return SYNTHETIC_BROKER_ID_PREFIXES.any { clean.startsWith(it) }
    }

    private fun hasActiveCrossChannelBrokerOverlapInTx(
        db: SQLiteDatabase,
        institutionCode: String,
        externalAccountRef: String,
        accountId: String,
        input: RecordEconomicEventInput,
        insertedEventIdsThisBatch: Set<String>,
        matchedOverlapEventIdsThisBatch: MutableSet<String>,
    ): Boolean {
        // P0 #2, P0 #6, P0 #7, P0 #8:
        // - When BOTH existing row AND incoming row carry authoritative broker-issued IDs (`E1` vs `E2`, `DEP-1` vs `DEP-2`),
        //   they are TWO DISTINCT VERIFIED EXECUTIONS / TRANSACTIONS -> NEVER suppress on economic similarity!
        // - Only trigger economic-overlap reconciliation when AT LEAST ONE side is non-authoritative / synthetic / manual!
        val incomingIsAuthoritative = input.externalIdAuthoritative &&
            !isSyntheticOrNonAuthoritativeBrokerId(input.brokerOrderId) &&
            input.source != "manual" &&
            input.brokerChannelKind != "manual_fill"

        fun rowMatchesUnresolvedOverlap(
            eventId: String,
            existingSource: String?,
            existingBrokerId: String?,
            existingNote: String?,
        ): Boolean {
            if (eventId in insertedEventIdsThisBatch || eventId in matchedOverlapEventIdsThisBatch) return false
            val existingIsAuthoritative = existingSource != "manual" &&
                !isSyntheticOrNonAuthoritativeBrokerId(existingBrokerId) &&
                !existingNote.orEmpty().startsWith("[Pending Reconcile]")
            // BOTH sides carry distinct authoritative broker IDs -> preserve BOTH distinct executions!
            if (incomingIsAuthoritative && existingIsAuthoritative) return false
            matchedOverlapEventIdsThisBatch += eventId
            return true
        }

        val cleanSym = input.symbol?.trim()?.uppercase().orEmpty()
        val resolvedStdSym = if (cleanSym.isNotEmpty()) {
            val mkt = input.market?.takeIf { it.isNotBlank() } ?: inferMarketFromSymbol(cleanSym)
            InstrumentIdentityResolver.resolve(
                symbol = cleanSym,
                market = mkt,
                assetType = input.assetType,
                currencyOverride = input.currency,
            ).standardSymbol.uppercase()
        } else {
            ""
        }
        val evType = mapToLedgerEventType(input.eventType.trim().uppercase())
        val currency = input.currency.trim().uppercase()
        val absQty = kotlin.math.abs(input.quantityScaled)
        val absGross = kotlin.math.abs(input.grossAmountMinor)
        if (cleanSym.isNotEmpty() && absQty > 0L) {
            return db.rawQuery(
                """
                SELECT le.id, le.source, le.broker_order_id, le.note
                FROM ledger_events le
                INNER JOIN position_entries pe ON pe.event_id = le.id
                INNER JOIN instruments i ON i.id = pe.instrument_id
                WHERE le.materialized_status = 'active'
                  AND le.institution_code = ?
                  AND COALESCE(le.external_account_ref, '') = ?
                  AND le.event_type = ?
                  AND le.business_date = ?
                  AND pe.account_id = ?
                  AND (UPPER(i.standard_symbol) = ? OR UPPER(i.standard_symbol) = ? OR UPPER(i.display_symbol) = ?)
                  AND ABS(pe.quantity_delta_scaled) = CAST(? AS INTEGER)
                  AND ABS(pe.gross_amount_minor) = CAST(? AS INTEGER)
                  AND pe.currency = ?
                """.trimIndent(),
                arrayOf(
                    institutionCode,
                    externalAccountRef,
                    evType,
                    input.businessDate,
                    accountId,
                    cleanSym,
                    resolvedStdSym,
                    cleanSym,
                    absQty.toString(),
                    absGross.toString(),
                    currency,
                ),
            ).use { c ->
                while (c.moveToNext()) {
                    if (rowMatchesUnresolvedOverlap(c.getString(0), c.getString(1), c.getString(2), c.getString(3))) {
                        return@use true
                    }
                }
                false
            }
        }
        // P0 #7: Compare the ACTUAL signed cash delta (including `feeMinor` & `taxMinor` for zero-gross FEE /
        // DIVIDEND_TAX_ADJUSTMENT rows!) so shifted unnumbered fee/withholding rows deduplicate cleanly!
        val expectedSignedCashDelta = computeCashDeltaAndRole(
            opType = input.eventType.trim().uppercase(),
            grossMinor = input.grossAmountMinor,
            feeMinor = input.feeMinor,
            taxMinor = input.taxMinor,
            settleCash = input.settleCashAutomatically,
        )?.first
        if (expectedSignedCashDelta != null && expectedSignedCashDelta != 0L) {
            return db.rawQuery(
                """
                SELECT le.id, le.source, le.broker_order_id, le.note
                FROM ledger_events le
                INNER JOIN cash_entries ce ON ce.event_id = le.id
                WHERE le.materialized_status = 'active'
                  AND le.institution_code = ?
                  AND COALESCE(le.external_account_ref, '') = ?
                  AND le.event_type = ?
                  AND le.business_date = ?
                  AND ce.account_id = ?
                  AND ce.amount_delta_minor = CAST(? AS INTEGER)
                  AND ce.currency = ?
                """.trimIndent(),
                arrayOf(
                    institutionCode,
                    externalAccountRef,
                    evType,
                    input.businessDate,
                    accountId,
                    expectedSignedCashDelta.toString(),
                    currency,
                ),
            ).use { c ->
                while (c.moveToNext()) {
                    if (rowMatchesUnresolvedOverlap(c.getString(0), c.getString(1), c.getString(2), c.getString(3))) {
                        return@use true
                    }
                }
                false
            }
        }
        return false
    }

    suspend fun writeBrokerBatchIdempotentInSingleTx(
        inputs: List<RecordEconomicEventInput>,
    ): List<CommittedOperationReceipt> =
        writeBrokerBatchWithAccountMappingInSingleTx(inputs.map { null to it }).committed

    /**
     * Atomically commits a backfilled historical trade AND calibrates the overlapping opening snapshot
     * (`holdings_snapshots`, `position_entries`, plus signed `CALIBRATION` operation + `GSOP1` outbox)
     * inside ONE SQLite WAL transaction so shares are NEVER double-counted (Review Focus #4).
     */
    suspend fun writeBackfillWithOverlapCalibration(
        input: RecordEconomicEventInput,
        overlappingSnapshot: HoldingsSnapshotRecord,
        calibratedResidualQtyScaled: Long,
        calibratedResidualCostMinor: Long?,
    ): CommittedOperationReceipt = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(calibratedResidualQtyScaled >= 0L) { "Calibrated residual snapshot quantity cannot be negative" }

        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        db.beginTransaction()
        try {
            val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
            val keyManager = resolveKeyManager(ledgerId)
            val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
            val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                .coerceAtLeast(1)
            setMetaInTx(db, "local_actor_id", identity.deviceId, now)
            ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

            // 1. Write the backfilled trade operation & projections
            val tradeReceipt = writeOperationInTx(
                db = db,
                input = input,
                ledgerId = ledgerId,
                identity = identity,
                keyManager = keyManager,
                actorEpoch = actorEpoch,
                keyEpoch = keyEpoch,
                now = now,
            )

            // 2. Calibrate the overlapping opening snapshot in holdings_snapshots + position_entries
            val safeResidualCost = (calibratedResidualCostMinor ?: 0L).coerceAtLeast(0L)
            val snapUpd = ContentValues().apply {
                put("quantity_scaled", calibratedResidualQtyScaled)
                put("cost_basis_minor", safeResidualCost)
                put("market_value_minor", safeResidualCost)
                put("overlap_calibrated", 1)
                put("updated_at", now)
            }
            db.update("holdings_snapshots", snapUpd, "id = ?", arrayOf(overlappingSnapshot.id))

            val snapEventId = overlappingSnapshot.eventId
            if (!snapEventId.isNullOrBlank()) {
                if (calibratedResidualQtyScaled == 0L) {
                    val evtUpd = ContentValues().apply { put("materialized_status", "reversed") }
                    db.update("ledger_events", evtUpd, "id = ?", arrayOf(snapEventId))
                } else {
                    val unitPriceResidual = if (safeResidualCost > 0L) {
                        MoneyMath.calcAvgUnitPriceScaled(safeResidualCost, calibratedResidualQtyScaled, overlappingSnapshot.currency)
                    } else {
                        0L
                    }
                    val activeBaseCurrency = readActiveBaseCurrencyInTx(db)
                    val effectiveFxMicros = if (overlappingSnapshot.currency.equals(activeBaseCurrency, ignoreCase = true)) {
                        MoneyMath.FX_SCALE
                    } else {
                        overlappingSnapshot.txFxRateMicros
                    }
                    val residualBase = MoneyMath.convertCurrencyMinor(
                        safeResidualCost,
                        overlappingSnapshot.currency,
                        activeBaseCurrency,
                        effectiveFxMicros,
                    ) ?: safeResidualCost
                    val posUpd = ContentValues().apply {
                        put("quantity_delta_scaled", calibratedResidualQtyScaled)
                        put("unit_price_scaled", unitPriceResidual)
                        put("gross_amount_minor", safeResidualCost)
                        put("fee_minor", 0L)
                        put("tax_minor", 0L)
                        put("tx_fx_rate_micros", effectiveFxMicros)
                        put("base_amount_minor", residualBase)
                    }
                    db.update("position_entries", posUpd, "event_id = ?", arrayOf(snapEventId))
                }
            }

            // 3. Record a signed CALIBRATION audit operation into ledger_operations + GSOP1 sync_outbox
            val (prevSeq, prevHash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
            val calSeq = prevSeq + 1L
            val calOpId = UUID.randomUUID().toString()
            val calPayloadObj = buildJsonObject {
                put("accountId", JsonPrimitive(overlappingSnapshot.accountId))
                put("backfillOperationId", JsonPrimitive(tradeReceipt.operationId))
                put("calibratedResidualCost", JsonPrimitive(MoneyMath.formatCanonicalMinor(safeResidualCost, overlappingSnapshot.currency)))
                put("calibratedResidualQuantity", JsonPrimitive(MoneyMath.formatCanonicalQty(calibratedResidualQtyScaled)))
                put("currency", JsonPrimitive(overlappingSnapshot.currency))
                put("snapshotId", JsonPrimitive(overlappingSnapshot.id))
                if (!snapEventId.isNullOrBlank()) put("targetEventId", JsonPrimitive(snapEventId))
            }
            val signedCalOp = buildSignedWireOperation(
                opId = calOpId,
                ledgerId = ledgerId,
                keyEpoch = keyEpoch,
                identity = identity,
                actorEpoch = actorEpoch,
                actorSeq = calSeq,
                businessDate = overlappingSnapshot.asOfDate,
                opType = "CALIBRATION",
                entityType = "holdings_snapshot",
                entityId = overlappingSnapshot.id,
                payloadObj = calPayloadObj,
                recordedAtUtc = now,
                previousHash = prevHash,
            )
            insertWireOperationAndOutboxInTx(db, signedCalOp, keyManager, now)

            db.setTransactionSuccessful()
            tradeReceipt
        } finally {
            db.endTransaction()
        }.also {
            notifyChanged()
        }
    }

    /**
     * Records an atomic two-legged cross-account transfer sharing one `batchId` inside ONE SINGLE
     * SQLite WAL transaction (Gate #05 & Gate #11).
     */
    suspend fun recordAtomicTransfer(
        fromAccountId: String,
        toAccountId: String,
        businessDate: String,
        fromCurrency: String,
        fromAmountMinor: Long,
        toCurrency: String = fromCurrency,
        toAmountMinor: Long = fromAmountMinor,
        feeMinor: Long = 0L,
        note: String? = null,
        simulateCrashOnSecondLeg: Boolean = false,
    ): String = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()
        val batchId = UUID.randomUUID().toString()

        db.beginTransaction()
        try {
            val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
            val keyManager = resolveKeyManager(ledgerId)
            val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
            val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                .coerceAtLeast(1)
            setMetaInTx(db, "local_actor_id", identity.deviceId, now)
            ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

            writeOperationInTx(
                db = db,
                input = RecordEconomicEventInput(
                    accountId = fromAccountId,
                    eventType = "TRANSFER_INTERNAL",
                    businessDate = businessDate,
                    currency = fromCurrency,
                    grossAmountMinor = -kotlin.math.abs(fromAmountMinor),
                    feeMinor = feeMinor,
                    note = note,
                    batchId = batchId,
                    batchSize = 2,
                    batchIndex = 0,
                ),
                ledgerId = ledgerId,
                identity = identity,
                keyManager = keyManager,
                actorEpoch = actorEpoch,
                keyEpoch = keyEpoch,
                now = now,
            )

            if (simulateCrashOnSecondLeg) {
                throw RuntimeException("Simulated crash on second transfer leg before atomic commit")
            }

            writeOperationInTx(
                db = db,
                input = RecordEconomicEventInput(
                    accountId = toAccountId,
                    eventType = "TRANSFER_INTERNAL",
                    businessDate = businessDate,
                    currency = toCurrency,
                    grossAmountMinor = kotlin.math.abs(toAmountMinor),
                    note = note,
                    batchId = batchId,
                    batchSize = 2,
                    batchIndex = 1,
                ),
                ledgerId = ledgerId,
                identity = identity,
                keyManager = keyManager,
                actorEpoch = actorEpoch,
                keyEpoch = keyEpoch,
                now = now,
            )

            db.setTransactionSuccessful()
            batchId
        } finally {
            db.endTransaction()
        }.also {
            notifyChanged()
        }
    }

    /**
     * Idempotently reverses a prior ledger event via a signed immutable `REVERSAL` operation
     * AND enqueues its `GSOP1`-encrypted packet into `sync_outbox` inside one transaction (Gate #10).
     *
     * P0-10 Fix: Reversing EITHER leg of an atomic two-leg `TRANSFER_INTERNAL` (`batch_id != null`)
     * atomically reverses BOTH legs inside the SAME SQLite WAL transaction!
     */
    suspend fun reverseEvent(targetEventId: String, reason: String): CommittedOperationReceipt = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        val receipt = db.run {
            beginTransaction()
            try {
                val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
                val keyManager = resolveKeyManager(ledgerId)
                val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
                val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                    .coerceAtLeast(1)
                setMetaInTx(db, "local_actor_id", identity.deviceId, now)
                ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

                val out = reverseEventInTx(
                    db = db,
                    targetEventId = targetEventId,
                    reason = reason,
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    now = now,
                )
                setTransactionSuccessful()
                out
            } finally {
                endTransaction()
            }
        }
        notifyChanged()
        receipt
    }

    /**
     * P0-10 Atomic Transaction Edit: reverses [targetEventId] and writes [replacementInput]
     * inside ONE single SQLite WAL transaction so no intermediate orphan state can ever occur.
     */
    suspend fun editEventAtomically(
        targetEventId: String,
        replacementInput: RecordEconomicEventInput,
        reason: String = "Edited transaction",
    ): CommittedOperationReceipt = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        val receipt = db.run {
            beginTransaction()
            try {
                val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
                val keyManager = resolveKeyManager(ledgerId)
                val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
                val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                    .coerceAtLeast(1)
                setMetaInTx(db, "local_actor_id", identity.deviceId, now)
                ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now, actorEpoch)

                val affectedBuckets = queryPositionBucketsForEventInTx(db, targetEventId).toMutableSet()
                reverseEventInTx(
                    db = db,
                    targetEventId = targetEventId,
                    reason = reason,
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    now = now,
                    validateDownstreamOversell = false,
                )
                val newReceipt = writeOperationInTx(
                    db = db,
                    input = replacementInput,
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    now = now,
                )
                if (!replacementInput.allowShortOrOversell) {
                    affectedBuckets += queryPositionBucketsForEventInTx(db, newReceipt.eventId)
                    for ((accId, instId) in affectedBuckets) {
                        validateChronologicalPositionInTx(
                            db = db,
                            accountId = accId,
                            instrumentId = instId,
                            errorMessage = "Edited event would cause a subsequent sale to exceed available holding",
                        )
                    }
                }
                setTransactionSuccessful()
                newReceipt
            } finally {
                endTransaction()
            }
        }
        notifyChanged()
        receipt
    }

    /**
     * A08 First-Class Share Calibration (`校准总份额`):
     * Atomically adjusts an account's holding for [symbol]/[market] to exact [targetQuantityScaled]
     * without deducting or fabricating cash!
     */
    suspend fun calibrateSharesAtomically(
        accountId: String,
        symbol: String,
        market: String,
        assetName: String?,
        targetQuantityScaled: Long,
        unitPriceScaled: Long,
        currency: String,
        businessDate: String,
        note: String? = null,
    ): CommittedOperationReceipt = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(targetQuantityScaled >= 0L) { "Target share quantity cannot be negative" }
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        val receipt = db.run {
            beginTransaction()
            try {
                val account = readAccountInTx(db, accountId)
                    ?: throw IllegalArgumentException("Unknown account: $accountId")
                val resolvedId = InstrumentIdentityResolver.resolve(symbol, market, currencyOverride = currency)
                val inst = accountRepo.upsertInstrumentInTx(
                    db = db,
                    resolved = resolvedId,
                    name = assetName?.takeIf { it.isNotBlank() } ?: resolvedId.displaySymbol,
                    assetClass = resolvedId.defaultAssetClass,
                    now = now,
                )
                val currentHeld = queryActiveHeldQuantityInTx(db, account.id, inst.id)
                val deltaQty = targetQuantityScaled - currentHeld
                if (deltaQty == 0L) {
                    throw IllegalArgumentException("Current shares already match target quantity")
                }

                val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
                val keyManager = resolveKeyManager(ledgerId)
                val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
                val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                    .coerceAtLeast(1)
                setMetaInTx(db, "local_actor_id", identity.deviceId, now)
                ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

                val absDelta = kotlin.math.abs(deltaQty)
                val grossMinor = if (unitPriceScaled > 0L) {
                    MoneyMath.calcGrossMinor(absDelta, unitPriceScaled, currency)
                } else {
                    0L
                }
                // P1-5: Downward calibration with unitPriceScaled == 0L emits canonical CALIBRATE_SHARES
                // (proportional cost-basis adjustment) instead of booking a fake 0-proceeds SELL / 100% realized loss!
                val opType = when {
                    deltaQty > 0L -> "OPENING_POSITION"
                    unitPriceScaled == 0L -> "CALIBRATE_SHARES"
                    else -> "SELL"
                }
                val qtyForOp = if (opType == "CALIBRATE_SHARES") deltaQty else absDelta
                val out = writeOperationInTx(
                    db = db,
                    input = RecordEconomicEventInput(
                        accountId = account.id,
                        eventType = opType,
                        businessDate = businessDate,
                        currency = currency,
                        symbol = symbol,
                        market = market,
                        assetName = assetName,
                        quantityScaled = qtyForOp,
                        unitPriceScaled = unitPriceScaled,
                        grossAmountMinor = grossMinor,
                        settleCashAutomatically = false,
                        note = note?.takeIf { it.isNotBlank() } ?: "Share calibration",
                    ),
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    now = now,
                )
                setTransactionSuccessful()
                out
            } finally {
                endTransaction()
            }
        }
        notifyChanged()
        receipt
    }

    private fun reverseEventInTx(
        db: SQLiteDatabase,
        targetEventId: String,
        reason: String,
        ledgerId: String,
        identity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        actorEpoch: Int,
        keyEpoch: Int,
        now: String,
        validateDownstreamOversell: Boolean = true,
    ): CommittedOperationReceipt {
        data class TargetLeg(val id: String, val businessDate: String, val eventType: String, val batchId: String?)

        val primary = db.rawQuery(
            "SELECT id, business_date, event_type, batch_id FROM ledger_events WHERE id = ?",
            arrayOf(targetEventId),
        ).use { c ->
            if (!c.moveToFirst()) throw IllegalArgumentException("Event not found: $targetEventId")
            TargetLeg(
                id = c.getString(0),
                businessDate = c.getString(1),
                eventType = c.getString(2),
                batchId = if (c.isNull(3)) null else c.getString(3),
            )
        }

        // P0-10 & Round 7: Reversing either leg of an atomic two-leg TRANSFER_INTERNAL or paired REPAYMENT reverses BOTH legs!
        val targets = if (primary.eventType in setOf("TRANSFER_INTERNAL", "REPAYMENT") && !primary.batchId.isNullOrBlank()) {
            val legs = mutableListOf<TargetLeg>()
            db.rawQuery(
                "SELECT id, business_date, event_type, batch_id FROM ledger_events WHERE batch_id = ? AND event_type = ? AND materialized_status = 'active'",
                arrayOf(primary.batchId, primary.eventType),
            ).use { c ->
                while (c.moveToNext()) {
                    legs += TargetLeg(c.getString(0), c.getString(1), c.getString(2), primary.batchId)
                }
            }
            if (legs.isEmpty()) listOf(primary) else legs
        } else {
            listOf(primary)
        }

        var firstReceipt: CommittedOperationReceipt? = null
        val affectedBuckets = linkedSetOf<Pair<String, String>>()
        if (validateDownstreamOversell) {
            for (leg in targets) {
                affectedBuckets += queryPositionBucketsForEventInTx(db, leg.id)
            }
        }
        for (leg in targets) {
            val disputed = db.rawQuery(
                """
                SELECT e.source_operation_id FROM ledger_events e JOIN broker_pending_aliases p ON p.event_id = e.id
                WHERE e.id = ? AND e.materialized_status = 'active' LIMIT 1
                """.trimIndent(),
                arrayOf(leg.id),
            ).use { if (it.moveToFirst()) it.getString(0) else null }
            if (disputed != null) {
                val store = OperationStore(dbHelper, recoveryGuard)
                val operations = store.listAllOperations()
                val byId = operations.associateBy { it.operationId }
                val evaluation = MergeEngine(store, ledgerId).evaluateDeterministically(operations)
                val posting = pendingBrokerOwners(evaluation)[disputed]
                for (decision in posting?.reviewedCopies(byId).orEmpty()) {
                    val (seq, hash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
                    val review = buildSignedWireOperation(
                        opId = "op-review-${UUID.randomUUID()}", ledgerId = ledgerId,
                        keyEpoch = keyEpoch, identity = identity, actorEpoch = actorEpoch,
                        actorSeq = seq + 1L, businessDate = leg.businessDate,
                        opType = "CONFLICT_RESOLVE", entityType = "conflict",
                        entityId = requireNotNull(decision.stringField("conflictId")),
                        payloadObj = decision, recordedAtUtc = now, previousHash = hash,
                        dependencies = store.computeContiguousVersionVector(),
                    )
                    insertWireOperationAndOutboxInTx(db, review, keyManager, now)
                }
            }
            val (prevSeq, prevHash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
            val nextSeq = prevSeq + 1L
            val opId = UUID.randomUUID().toString()
            val revEventId = "evt-rev-${UUID.randomUUID().toString().take(10)}"
            val payloadObj = buildJsonObject {
                put("reason", JsonPrimitive(reason))
                put("reversesEntityId", JsonPrimitive(leg.id))
                put("reversesEventId", JsonPrimitive(leg.id))
            }

            val signedOp = buildSignedWireOperation(
                opId = opId,
                ledgerId = ledgerId,
                keyEpoch = keyEpoch,
                identity = identity,
                actorEpoch = actorEpoch,
                actorSeq = nextSeq,
                businessDate = leg.businessDate,
                opType = "REVERSAL",
                entityType = "ledger_event",
                entityId = revEventId,
                payloadObj = payloadObj,
                recordedAtUtc = now,
                previousHash = prevHash,
                dependencies = db.eventDependencies(leg.id),
            )
            insertWireOperationAndOutboxInTx(db, signedOp, keyManager, now)

            val evtCv = ContentValues().apply {
                put("id", revEventId)
                put("source_operation_id", opId)
                put("event_type", "REVERSAL")
                put("business_date", leg.businessDate)
                put("op_priority_rank", IntradayOrdering.priorityRank("REVERSAL"))
                put("operation_hash", signedOp.operationHash)
                put("recorded_at_utc", now)
                put("reverses_event_id", leg.id)
                put("source", "manual")
                put("content_fingerprint", "rev|${leg.id}|${opId.take(6)}")
                put("note", reason)
                put("materialized_status", "active")
            }
            db.insertOrThrow("ledger_events", null, evtCv)

            val upd = ContentValues().apply { put("materialized_status", "reversed") }
            db.update("ledger_events", upd, "id = ?", arrayOf(leg.id))
            db.releaseReversedBrokerClaims()

            if (firstReceipt == null) {
                firstReceipt = CommittedOperationReceipt(opId, revEventId, signedOp.operationHash, nextSeq)
            }
        }
        if (validateDownstreamOversell) {
            for ((accId, instId) in affectedBuckets) {
                validateChronologicalPositionInTx(
                    db = db,
                    accountId = accId,
                    instrumentId = instId,
                    errorMessage = "Cannot reverse event because a subsequent sale would exceed available holding",
                )
            }
        }
        return firstReceipt!!
    }

    private data class ChronoPositionStep(
        val eventType: String,
        val businessDate: String,
        val intradaySequence: Int?,
        val opPriorityRank: Int,
        val operationHash: String,
        val quantityDeltaScaled: Long,
        val splitRatioMicros: Long?,
    )

    private fun queryPositionBucketsForEventInTx(db: SQLiteDatabase, eventId: String): List<Pair<String, String>> {
        val out = mutableListOf<Pair<String, String>>()
        db.rawQuery(
            "SELECT DISTINCT account_id, instrument_id FROM position_entries WHERE event_id = ?",
            arrayOf(eventId),
        ).use { c ->
            while (c.moveToNext()) out += c.getString(0) to c.getString(1)
        }
        return out
    }

    /**
     * P1-4: Replays active settled position entries chronologically (respecting `business_date`,
     * `intraday_sequence`, `op_priority_rank`, `operation_hash`, and multiplicative `split_ratio_micros`).
     * Returns `null` if ANY step in the timeline (including downstream SELLs!) oversells below zero.
     */
    private fun replayPositionChronologicallyInTx(
        db: SQLiteDatabase,
        accountId: String,
        instrumentId: String,
        extraStep: ChronoPositionStep? = null,
    ): Long? {
        val steps = mutableListOf<ChronoPositionStep>()
        db.rawQuery(
            """
            SELECT e.event_type, e.business_date, e.intraday_sequence, e.op_priority_rank,
                   e.operation_hash, p.quantity_delta_scaled, p.split_ratio_micros
            FROM position_entries p
            JOIN ledger_events e ON e.id = p.event_id
            WHERE p.account_id = ?
              AND p.instrument_id = ?
              AND p.pending_status = 'settled'
              AND e.materialized_status = 'active'
              AND e.event_type != 'REVERSAL'
            """.trimIndent(),
            arrayOf(accountId, instrumentId),
        ).use { c ->
            while (c.moveToNext()) {
                steps += ChronoPositionStep(
                    eventType = c.getString(0),
                    businessDate = c.getString(1),
                    intradaySequence = if (c.isNull(2)) null else c.getInt(2),
                    opPriorityRank = c.getInt(3),
                    operationHash = c.getString(4),
                    quantityDeltaScaled = c.getLong(5),
                    splitRatioMicros = if (c.isNull(6)) null else c.getLong(6),
                )
            }
        }
        if (extraStep != null) {
            steps += extraStep
        }
        steps.sortWith(
            compareBy<ChronoPositionStep>(
                { it.businessDate },
                { it.intradaySequence ?: Int.MAX_VALUE },
                { it.opPriorityRank },
                { it.operationHash },
            ),
        )
        var heldQty = 0L
        for (step in steps) {
            when (step.eventType.trim().uppercase()) {
                "SPLIT", "CORPORATE_ACTION" -> {
                    val ratio = step.splitRatioMicros
                    if (ratio != null && ratio > 0L) {
                        if (heldQty > 0L) {
                            heldQty = MoneyMath.mulDivHalfEven(heldQty, ratio, MoneyMath.FX_SCALE)
                        }
                    } else if (step.quantityDeltaScaled != 0L) {
                        heldQty += step.quantityDeltaScaled
                        if (heldQty < 0L) return null
                    }
                }

                "SELL", "REDEMPTION" -> {
                    val sellQty = kotlin.math.abs(step.quantityDeltaScaled)
                    if (sellQty > heldQty) return null
                    heldQty -= sellQty
                }

                "CALIBRATION", "CALIBRATE_SHARES", "TRANSFER_INTERNAL" -> {
                    val nextQty = heldQty + step.quantityDeltaScaled
                    if (nextQty < 0L) return null
                    heldQty = nextQty
                }

                "BUY", "OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT",
                "LEGACY_MATCHED", "TRANSFER_EXTERNAL", "FUND_SUBSCRIBE_CONFIRM", "DRIP" -> {
                    heldQty += kotlin.math.abs(step.quantityDeltaScaled)
                }
            }
        }
        return heldQty
    }

    private fun validateChronologicalPositionInTx(
        db: SQLiteDatabase,
        accountId: String,
        instrumentId: String,
        extraStep: ChronoPositionStep? = null,
        errorMessage: String = "Sell quantity exceeds available holding in this account",
    ) {
        val finalQty = replayPositionChronologicallyInTx(db, accountId, instrumentId, extraStep)
        if (finalQty == null) {
            throw IllegalArgumentException(errorMessage)
        }
    }

    private fun queryActiveHeldQuantityInTx(db: SQLiteDatabase, accountId: String, instrumentId: String): Long =
        replayPositionChronologicallyInTx(db, accountId, instrumentId) ?: 0L

    /**
     * Round 7 Wave 2: Direct edit of an existing holding's shares, average cost basis, optional account,
     * and custom display name inside ONE SQLite transaction with zero unintended cash distortion.
     */
    suspend fun editHoldingPosition(
        assetId: String,
        targetSharesScaled: Long,
        avgCostScaled: Long,
        accountId: String? = null,
        customName: String? = null,
        businessDate: String = LocalDate.now().toString(),
    ): CommittedOperationReceipt? = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(targetSharesScaled >= 0L) { "Target shares cannot be negative" }
        require(avgCostScaled >= 0L) { "Average cost cannot be negative" }

        val existing = accountRepo.getAssetById(assetId)
            ?: throw IllegalArgumentException("Holding asset not found: $assetId")
        val targetAccId = accountId?.trim()?.takeIf { it.isNotEmpty() } ?: existing.accountId
        val effectiveName = customName?.trim()?.takeIf { it.isNotEmpty() } ?: existing.name

        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()

        val receipt = db.run {
            beginTransaction()
            try {
                val targetAccount = readAccountInTx(db, targetAccId)
                    ?: throw IllegalArgumentException("Unknown target account: $targetAccId")

                val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
                val keyManager = resolveKeyManager(ledgerId)
                val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
                val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                    .coerceAtLeast(1)
                setMetaInTx(db, "local_actor_id", identity.deviceId, now)
                ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now, actorEpoch)

                // If moving to a different account that does not already have this instrument, migrate asset row directly
                val existingInTarget = if (targetAccId != existing.accountId) {
                    db.rawQuery(
                        "SELECT id FROM assets WHERE account_id = ? AND instrument_id = ? LIMIT 1",
                        arrayOf(targetAccId, existing.instrumentId),
                    ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
                } else {
                    existing.id
                }

                // P1-2: Collect all prior active non-reversal events of the superseded asset(s), preserve their
                // settled cash impact via compensating ADJUSTMENT op(s), and emit canonical REVERSAL operations
                // into ledger_operations + sync_outbox so cross-device sync NEVER 2x double-counts!
                val supersededAssetIds = buildList {
                    add(existing.id)
                    if (existingInTarget != null && existingInTarget != existing.id) add(existingInTarget)
                }
                val priorActiveEventIds = linkedSetOf<String>()
                for (aid in supersededAssetIds) {
                    db.rawQuery(
                        """
                        SELECT DISTINCT p.event_id
                        FROM position_entries p
                        JOIN ledger_events e ON e.id = p.event_id
                        WHERE p.asset_id = ?
                          AND p.pending_status = 'settled'
                          AND e.materialized_status = 'active'
                          AND e.event_type != 'REVERSAL'
                        ORDER BY e.business_date ASC, COALESCE(e.intraday_sequence, 999999) ASC, e.op_priority_rank ASC, e.operation_hash ASC
                        """.trimIndent(),
                        arrayOf(aid),
                    ).use { c ->
                        while (c.moveToNext()) priorActiveEventIds += c.getString(0)
                    }
                }
                val cashDeltaByAccountCurrency = linkedMapOf<Pair<String, String>, Long>()
                for (eid in priorActiveEventIds) {
                    db.rawQuery(
                        "SELECT account_id, currency, amount_delta_minor FROM cash_entries WHERE event_id = ?",
                        arrayOf(eid),
                    ).use { c ->
                        while (c.moveToNext()) {
                            val key = c.getString(0) to c.getString(1)
                            cashDeltaByAccountCurrency[key] = (cashDeltaByAccountCurrency[key] ?: 0L) + c.getLong(2)
                        }
                    }
                }
                for (eid in priorActiveEventIds) {
                    val stillActive = db.rawQuery(
                        "SELECT materialized_status FROM ledger_events WHERE id = ?",
                        arrayOf(eid),
                    ).use { c -> c.moveToFirst() && c.getString(0) == "active" }
                    if (stillActive) {
                        reverseEventInTx(
                            db = db,
                            targetEventId = eid,
                            reason = "Edited holding position",
                            ledgerId = ledgerId,
                            identity = identity,
                            keyManager = keyManager,
                            actorEpoch = actorEpoch,
                            keyEpoch = keyEpoch,
                            now = now,
                            validateDownstreamOversell = false,
                        )
                    }
                }

                // Cancel prior settled position_entries and opening snapshots on superseded asset(s)
                val cancelCv = ContentValues().apply { put("pending_status", "cancelled") }
                for (aid in supersededAssetIds) {
                    db.update("position_entries", cancelCv, "asset_id = ? AND pending_status = 'settled'", arrayOf(aid))
                }
                val snapCalCv = ContentValues().apply {
                    put("overlap_calibrated", 1)
                    put("quantity_scaled", 0L)
                    put("updated_at", now)
                }
                for (aid in supersededAssetIds) {
                    db.update("holdings_snapshots", snapCalCv, "asset_id = ?", arrayOf(aid))
                }

                // Preserve broker cash balance across local + remote sync when reversed prior BUY/SELL had cash legs
                for ((accCcy, netCashDelta) in cashDeltaByAccountCurrency) {
                    if (netCashDelta != 0L) {
                        writeOperationInTx(
                            db = db,
                            input = RecordEconomicEventInput(
                                accountId = accCcy.first,
                                eventType = "ADJUSTMENT",
                                businessDate = businessDate,
                                currency = accCcy.second,
                                grossAmountMinor = netCashDelta,
                                note = "Preserve cash balance after holding edit",
                            ),
                            ledgerId = ledgerId,
                            identity = identity,
                            keyManager = keyManager,
                            actorEpoch = actorEpoch,
                            keyEpoch = keyEpoch,
                            now = now,
                        )
                    }
                }

                val targetAssetId = when {
                    existingInTarget == existing.id -> {
                        val assetUpd = ContentValues().apply {
                            put("name", effectiveName)
                            put("account_id", targetAccount.id)
                            put("group_id", targetAccount.groupId)
                            put(
                                "include_in_investment",
                                if (targetAccount.includeInInvestment && existing.assetClass !in setOf("real_estate", "liability")) 1 else 0,
                            )
                            put("archived", if (targetSharesScaled == 0L) 1 else 0)
                            put("updated_at", now)
                        }
                        db.update("assets", assetUpd, "id = ?", arrayOf(existing.id))
                        existing.id
                    }

                    existingInTarget != null -> {
                        // Target account already owns this instrument: archive old asset shell and update target name
                        val oldArch = ContentValues().apply {
                            put("archived", 1)
                            put("updated_at", now)
                        }
                        db.update("assets", oldArch, "id = ?", arrayOf(existing.id))
                        val targetNameUpd = ContentValues().apply {
                            put("name", effectiveName)
                            put("archived", if (targetSharesScaled == 0L) 1 else 0)
                            put("updated_at", now)
                        }
                        db.update("assets", targetNameUpd, "id = ?", arrayOf(existingInTarget))
                        emitAssetUpsertInTx(
                            db = db,
                            ledgerId = ledgerId,
                            identity = identity,
                            keyManager = keyManager,
                            actorEpoch = actorEpoch,
                            keyEpoch = keyEpoch,
                            assetId = existing.id,
                            accountId = existing.accountId,
                            symbol = existing.symbol,
                            market = existing.market,
                            assetName = existing.name,
                            assetClass = existing.assetClass,
                            currency = existing.currency,
                            includeInInvestment = existing.includeInInvestment,
                            archived = true,
                            businessDate = businessDate,
                            now = now,
                        )
                        existingInTarget
                    }

                    else -> {
                        val moveUpd = ContentValues().apply {
                            put("name", effectiveName)
                            put("account_id", targetAccount.id)
                            put("group_id", targetAccount.groupId)
                            put(
                                "include_in_investment",
                                if (targetAccount.includeInInvestment && existing.assetClass !in setOf("real_estate", "liability")) 1 else 0,
                            )
                            put("archived", if (targetSharesScaled == 0L) 1 else 0)
                            put("updated_at", now)
                        }
                        db.update("assets", moveUpd, "id = ?", arrayOf(existing.id))
                        existing.id
                    }
                }

                emitAssetUpsertInTx(
                    db = db,
                    ledgerId = ledgerId,
                    identity = identity,
                    keyManager = keyManager,
                    actorEpoch = actorEpoch,
                    keyEpoch = keyEpoch,
                    assetId = targetAssetId,
                    accountId = targetAccount.id,
                    symbol = existing.symbol,
                    market = existing.market,
                    assetName = effectiveName,
                    assetClass = existing.assetClass,
                    currency = existing.currency,
                    includeInInvestment = targetAccount.includeInInvestment && existing.assetClass !in setOf("real_estate", "liability"),
                    archived = targetSharesScaled == 0L,
                    businessDate = businessDate,
                    now = now,
                )

                val out = if (targetSharesScaled > 0L) {
                    val grossMinor = if (avgCostScaled > 0L) {
                        MoneyMath.calcGrossMinor(targetSharesScaled, avgCostScaled, existing.currency)
                    } else {
                        0L
                    }
                    writeOperationInTx(
                        db = db,
                        input = RecordEconomicEventInput(
                            accountId = targetAccount.id,
                            eventType = "OPENING_POSITION",
                            businessDate = businessDate,
                            currency = existing.currency,
                            symbol = existing.symbol,
                            market = existing.market,
                            assetName = effectiveName,
                            quantityScaled = targetSharesScaled,
                            unitPriceScaled = avgCostScaled,
                            grossAmountMinor = grossMinor,
                            settleCashAutomatically = false,
                            note = "Edited holding position",
                        ),
                        ledgerId = ledgerId,
                        identity = identity,
                        keyManager = keyManager,
                        actorEpoch = actorEpoch,
                        keyEpoch = keyEpoch,
                        now = now,
                    )
                } else {
                    null
                }
                setTransactionSuccessful()
                out
            } finally {
                endTransaction()
            }
        }
        notifyChanged()
        receipt
    }

    /**
     * Round 7 Wave 2: Delete or close out an existing holding position.
     * - [purgeAll] == false: records a clean full-close `SELL` (preserving historical realized P&L ledger events).
     * - [purgeAll] == true: automatically creates a verified local backup snapshot FIRST, then atomically
     *   purges the asset and all strictly linked position entries, snapshots, and trade events.
     */
    suspend fun deleteHoldingPosition(
        assetId: String,
        purgeAll: Boolean,
        businessDate: String = LocalDate.now().toString(),
        closePriceScaled: Long? = null,
    ): String? = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val existing = accountRepo.getAssetById(assetId)
            ?: throw IllegalArgumentException("Holding asset not found: $assetId")

        if (!purgeAll) {
            val db = dbHelper.writableDatabase
            val now = Instant.now().toString()
            val identity = resolveIdentity()
            db.transaction {
                val heldQty = queryActiveHeldQuantityInTx(db, existing.accountId, existing.instrumentId)
                if (heldQty > 0L) {
                    val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
                    val keyManager = resolveKeyManager(ledgerId)
                    val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
                    val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                        .coerceAtLeast(1)
                    setMetaInTx(db, "local_actor_id", identity.deviceId, now)
                    ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

                    val effectivePrice = closePriceScaled?.takeIf { it > 0L } ?: 0L
                    val gross = if (effectivePrice > 0L) {
                        MoneyMath.calcGrossMinor(heldQty, effectivePrice, existing.currency)
                    } else {
                        0L
                    }
                    writeOperationInTx(
                        db = db,
                        input = RecordEconomicEventInput(
                            accountId = existing.accountId,
                            eventType = "SELL",
                            businessDate = businessDate,
                            currency = existing.currency,
                            symbol = existing.symbol,
                            market = existing.market,
                            assetName = existing.name,
                            quantityScaled = heldQty,
                            unitPriceScaled = effectivePrice,
                            grossAmountMinor = gross,
                            settleCashAutomatically = effectivePrice > 0L,
                            note = "Close position",
                        ),
                        ledgerId = ledgerId,
                        identity = identity,
                        keyManager = keyManager,
                        actorEpoch = actorEpoch,
                        keyEpoch = keyEpoch,
                        now = now,
                    )
                }
                val archCv = ContentValues().apply {
                    put("archived", 1)
                    put("updated_at", now)
                }
                db.update("assets", archCv, "id = ?", arrayOf(existing.id))
            }
            notifyChanged()
            return@withContext null
        }

        // Hard purge: ALWAYS create an automatic local backup FIRST!
        val backupName = runCatching {
            recoveryGuard.createAutomaticLocalBackup(
                dbHelper = dbHelper,
                trigger = AutoBackupTrigger.PRE_BULK_RECALC,
            ).file.name
        }.getOrNull()

        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val identity = resolveIdentity()
        db.transaction {
            val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
            val keyManager = resolveKeyManager(ledgerId)
            val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
            val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                .coerceAtLeast(1)
            setMetaInTx(db, "local_actor_id", identity.deviceId, now)
            ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now, actorEpoch)

            val exclusiveEventIds = mutableListOf<String>()
            db.rawQuery(
                """
                SELECT DISTINCT p.event_id
                FROM position_entries p
                WHERE p.asset_id = ?
                  AND NOT EXISTS (
                      SELECT 1 FROM position_entries p2
                      WHERE p2.event_id = p.event_id AND p2.asset_id != ?
                  )
                """.trimIndent(),
                arrayOf(existing.id, existing.id),
            ).use { c ->
                while (c.moveToNext()) exclusiveEventIds += c.getString(0)
            }

            // P1-2: Emit canonical REVERSAL operations (and ASSET_UPSERT archived=true) into
            // ledger_operations + sync_outbox BEFORE purging local projection rows so the next
            // sync or paired device NEVER resurrects purged holdings!
            val activeEventsToReverse = linkedSetOf<String>()
            db.rawQuery(
                """
                SELECT DISTINCT p.event_id
                FROM position_entries p
                JOIN ledger_events e ON e.id = p.event_id
                WHERE p.asset_id = ?
                  AND e.materialized_status = 'active'
                  AND e.event_type != 'REVERSAL'
                """.trimIndent(),
                arrayOf(existing.id),
            ).use { c ->
                while (c.moveToNext()) activeEventsToReverse += c.getString(0)
            }
            for (eid in activeEventsToReverse) {
                val stillActive = db.rawQuery(
                    "SELECT materialized_status FROM ledger_events WHERE id = ?",
                    arrayOf(eid),
                ).use { c -> c.moveToFirst() && c.getString(0) == "active" }
                if (stillActive) {
                    reverseEventInTx(
                        db = db,
                        targetEventId = eid,
                        reason = "Purged holding position",
                        ledgerId = ledgerId,
                        identity = identity,
                        keyManager = keyManager,
                        actorEpoch = actorEpoch,
                        keyEpoch = keyEpoch,
                        now = now,
                        validateDownstreamOversell = false,
                    )
                }
            }
            emitAssetUpsertInTx(
                db = db,
                ledgerId = ledgerId,
                identity = identity,
                keyManager = keyManager,
                actorEpoch = actorEpoch,
                keyEpoch = keyEpoch,
                assetId = existing.id,
                accountId = existing.accountId,
                symbol = existing.symbol,
                market = existing.market,
                assetName = existing.name,
                assetClass = existing.assetClass,
                currency = existing.currency,
                includeInInvestment = existing.includeInInvestment,
                archived = true,
                businessDate = businessDate,
                now = now,
            )

            val extraRevs = mutableListOf<String>()
            for (eid in exclusiveEventIds) {
                db.rawQuery("SELECT id FROM ledger_events WHERE reverses_event_id = ?", arrayOf(eid)).use { c ->
                    while (c.moveToNext()) extraRevs += c.getString(0)
                }
            }
            val allEvents = (exclusiveEventIds + extraRevs).distinct()

            db.execSQL("DELETE FROM alert_events WHERE rule_id IN (SELECT id FROM alert_rules WHERE asset_id = ?)", arrayOf(existing.id))
            db.delete("alert_rules", "asset_id = ?", arrayOf(existing.id))
            db.delete("dca_plans", "asset_id = ?", arrayOf(existing.id))
            db.execSQL("DELETE FROM obligation_instances WHERE obligation_id IN (SELECT id FROM obligations WHERE target_asset_id = ?)", arrayOf(existing.id))
            db.delete("obligations", "target_asset_id = ?", arrayOf(existing.id))
            db.delete("asset_taxonomy_assignments", "asset_id = ?", arrayOf(existing.id))
            db.delete("calibration_entries", "asset_id = ?", arrayOf(existing.id))
            db.delete("holdings_snapshots", "asset_id = ?", arrayOf(existing.id))
            db.delete("corporate_actions", "asset_id = ?", arrayOf(existing.id))
            db.delete("position_entries", "asset_id = ?", arrayOf(existing.id))
            for (eid in allEvents) {
                db.delete("cash_entries", "event_id = ?", arrayOf(eid))
                db.delete("trade_journals", "event_id = ?", arrayOf(eid))
                db.delete("calibration_entries", "event_id = ?", arrayOf(eid))
                db.delete("cash_checkpoints", "event_id = ?", arrayOf(eid))
                db.delete("holdings_snapshots", "event_id = ?", arrayOf(eid))
                db.execSQL("DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM repayment_payments WHERE ledger_event_id = ?)", arrayOf(eid))
                db.execSQL("UPDATE repayment_payments SET reverses_payment_id = NULL WHERE reverses_payment_id IN (SELECT id FROM repayment_payments WHERE ledger_event_id = ?)", arrayOf(eid))
                db.delete("repayment_payments", "ledger_event_id = ?", arrayOf(eid))
                db.execSQL("UPDATE ledger_events SET reverses_event_id = NULL WHERE reverses_event_id = ?", arrayOf(eid))
                db.execSQL("UPDATE ledger_events SET related_event_id = NULL WHERE related_event_id = ?", arrayOf(eid))
            }
            for (eid in allEvents) {
                db.delete("ledger_events", "id = ?", arrayOf(eid))
            }
            db.delete("assets", "id = ?", arrayOf(existing.id))
        }
        notifyChanged()
        backupName
    }

    /**
     * Round 7 Wave 2: One-click Clear All Ledger History (always preceded by a verified automatic
     * local backup snapshot). Preserves `local_preferences` and vault identity metadata.
     */
    suspend fun clearAllLedgerHistory(keepAccounts: Boolean): ClearLedgerHistoryReport = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val backupName = runCatching {
            recoveryGuard.createAutomaticLocalBackup(
                dbHelper = dbHelper,
                trigger = AutoBackupTrigger.PRE_BULK_RECALC,
            ).file.name
        }.getOrNull()

        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        var deletedEvents = 0
        var deletedAssets = 0
        var deletedAccounts = 0

        db.transaction {
            deletedEvents = db.rawQuery("SELECT COUNT(*) FROM ledger_events", null)
                .use { if (it.moveToFirst()) it.getInt(0) else 0 }
            deletedAssets = db.rawQuery("SELECT COUNT(*) FROM assets", null)
                .use { if (it.moveToFirst()) it.getInt(0) else 0 }
            deletedAccounts = if (!keepAccounts) {
                db.rawQuery("SELECT COUNT(*) FROM accounts", null)
                    .use { if (it.moveToFirst()) it.getInt(0) else 0 }
            } else {
                0
            }

            db.delete("payment_allocations", null, null)
            db.execSQL("UPDATE repayment_payments SET reverses_payment_id = NULL")
            db.delete("repayment_payments", null, null)
            db.delete("obligation_instances", null, null)
            db.delete("trade_journals", null, null)
            db.delete("calibration_entries", null, null)
            db.delete("cash_checkpoints", null, null)
            db.delete("holdings_snapshots", null, null)
            db.delete("corporate_actions", null, null)
            db.delete("cash_entries", null, null)
            db.delete("position_entries", null, null)
            db.delete("dca_plans", null, null)
            db.delete("asset_taxonomy_assignments", null, null)
            db.execSQL("DELETE FROM alert_events WHERE rule_id IN (SELECT id FROM alert_rules WHERE asset_id IS NOT NULL)")
            db.delete("alert_rules", "asset_id IS NOT NULL", null)
            db.delete("obligations", "target_asset_id IS NOT NULL", null)
            db.execSQL("UPDATE ledger_events SET reverses_event_id = NULL, related_event_id = NULL")
            db.delete("broker_id_aliases", null, null)
            db.delete("ledger_events", null, null)
            db.delete("assets", null, null)
            db.delete("import_batches", null, null)
            db.delete("sync_conflicts", null, null)
            db.delete("sync_outbox", null, null)
            db.delete("ledger_operations", null, null)
            db.delete("sync_cursors", null, null)
            db.delete("sync_checkpoints", null, null)
            db.delete("trusted_devices", null, null)
            db.delete("vault_key_ring", null, null)

            // P1-2: Rotate ledger_id (fresh 64-hex vault ID) AND advance local_actor_epoch cleanly when wiping
            // history so resetting actorSeq back to 1 NEVER collides or forks the hash chain with paired devices!
            val prevActorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
            val nextActorEpoch = (prevActorEpoch + 1).coerceAtLeast(2)
            val rotatedLedgerId = randomHex(32)
            val identity = resolveIdentity()
            setMetaInTx(db, "ledger_id", rotatedLedgerId, now)
            setMetaInTx(db, "local_actor_epoch", nextActorEpoch.toString(), now)
            setMetaInTx(db, "active_key_epoch", "1", now)
            setMetaInTx(db, "local_actor_id", identity.deviceId, now)
            ensureLocalTrustedDeviceInTx(db, rotatedLedgerId, identity, keyEpoch = 1, now = now, actorEpoch = nextActorEpoch)

            if (!keepAccounts) {
                db.delete("alert_events", null, null)
                db.delete("alert_rules", null, null)
                db.delete("obligations", null, null)
                db.delete("credit_card_statements", null, null)
                db.delete("credit_cards", null, null)
                db.execSQL("UPDATE import_rules SET action_account_id = NULL")
                db.execSQL("UPDATE contribution_limits SET linked_account_id = NULL")
                db.delete("accounts", null, null)
                accountRepo.ensureDefaultGroupsInTx(db, now)
            }
        }
        notifyChanged()
        ClearLedgerHistoryReport(
            deletedEventsCount = deletedEvents,
            deletedAssetsCount = deletedAssets,
            deletedAccountsCount = deletedAccounts,
            backupFileName = backupName,
        )
    }

    /**
     * P0-17 Reconciled Wire Contract (#47): Emits signed `ACCOUNT_CREATE` / `ACCOUNT_UPDATE` / `ACCOUNT_ARCHIVE`
     * operations into `ledger_operations` + `sync_outbox` so Desktop & peer devices receive full account metadata.
     */
    fun emitAccountOperationSync(
        opType: String,
        account: io.github.suirinx.gildstep.model.AccountRecord,
    ) {
        if (recoveryGuard.isWriteBlocked) return
        val normalizedOp = opType.trim().uppercase()
        if (normalizedOp !in setOf("ACCOUNT_CREATE", "ACCOUNT_UPDATE", "ACCOUNT_ARCHIVE")) return
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val today = java.time.LocalDate.now().toString()
        val identity = resolveIdentity()

        db.transaction {
            val ledgerId = getOrCreateMeta(db, "ledger_id", now) { randomHex(32) }
            val keyManager = resolveKeyManager(ledgerId)
            val actorEpoch = getOrCreateMeta(db, "local_actor_epoch", now) { "1" }.toIntOrNull() ?: 1
            val keyEpoch = (getOrCreateMeta(db, "active_key_epoch", now) { keyManager.activeKeyEpoch.coerceAtLeast(1).toString() }.toIntOrNull() ?: 1)
                .coerceAtLeast(1)
            setMetaInTx(db, "local_actor_id", identity.deviceId, now)
            ensureLocalTrustedDeviceInTx(db, ledgerId, identity, keyEpoch, now)

            val (prevSeq, prevHash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
            val nextSeq = prevSeq + 1L
            val opId = UUID.randomUUID().toString()
            val payloadObj = buildJsonObject {
                put("accountId", JsonPrimitive(account.id))
                put("accountType", JsonPrimitive(account.accountType.dbValue))
                put("archived", JsonPrimitive(account.archived))
                put("defaultCurrency", JsonPrimitive(account.defaultCurrency))
                put("defaultTrackingMode", JsonPrimitive(account.defaultTrackingMode.dbValue))
                put("includeInInvestment", JsonPrimitive(account.includeInInvestment))
                put("institution", JsonPrimitive(account.institution))
                put("isLiquidCash", JsonPrimitive(account.isLiquidCash))
                put("name", JsonPrimitive(account.name))
                account.notes?.let { put("notes", JsonPrimitive(it)) }
            }
            val signedOp = buildSignedWireOperation(
                opId = opId,
                ledgerId = ledgerId,
                keyEpoch = keyEpoch,
                identity = identity,
                actorEpoch = actorEpoch,
                actorSeq = nextSeq,
                businessDate = today,
                opType = normalizedOp,
                entityType = "account",
                entityId = account.id,
                payloadObj = payloadObj,
                recordedAtUtc = now,
                previousHash = prevHash,
            )
            insertWireOperationAndOutboxInTx(db, signedOp, keyManager, now)
        }
    }

    @Volatile private var checkedBrokerDatabase: SQLiteDatabase? = null

    // Earlier builds could close a conflict while leaving its original projection
    // quarantined. Replay only affected broker groups, never unrelated deleted history.
    private fun recoverBrokerDecisionsOnFirstUse(db: SQLiteDatabase) {
        if (checkedBrokerDatabase === db || db.isReadOnly || recoveryGuard.isWriteBlocked || db.inTransaction()) return
        val hasLegacyDecision = db.rawQuery(
            """
            SELECT 1 FROM sync_conflicts WHERE conflict_kind = 'broker_order_mismatch' AND status = 'resolved'
              AND EXISTS (SELECT 1 FROM ledger_events WHERE materialized_status = 'quarantined') LIMIT 1
            """.trimIndent(), null,
        ).use { it.moveToFirst() }
        if (hasLegacyDecision) {
            val store = OperationStore(dbHelper, recoveryGuard)
            store.runInTransaction {
                val operations = store.listAllOperations()
                if (operations.isEmpty()) return@runInTransaction
                val state = MergeEngine(store, operations.first().ledgerId).evaluateDeterministically(operations)
                val affected = brokerResolutions(operations.associateBy { it.operationId }, state).resolved.filter { resolution ->
                    !resolution.posting.reversed && resolution.posting.operationIds.any { id ->
                        db.rawQuery(
                            """
                            SELECT 1 FROM ledger_events WHERE source_operation_id = ? AND materialized_status = 'quarantined'
                              AND EXISTS (SELECT 1 FROM sync_conflicts WHERE conflict_id = ? AND status = 'resolved')
                            """.trimIndent(), arrayOf(id, resolution.conflictId),
                        ).use { it.moveToFirst() }
                    }
                }
                if (affected.isNotEmpty()) {
                    val decisions = affected.mapTo(hashSetOf()) { it.operation.operationId }
                    materializeEvaluatedOperationsSync(operations, state.copy(
                        appliedOperationIds = decisions, quarantinedOperationIds = emptySet(),
                        nonEconomicFieldsByEntity = emptyMap(), brokerPostingGroups = emptyList(),
                    ))
                }
            }
        }
        checkedBrokerDatabase = db
    }

    private fun projectBrokerResolutionInTx(conflictId: String, intentId: String) {
        val db = dbHelper.writableDatabase
        check(db.inTransaction())
        val store = OperationStore(dbHelper, recoveryGuard)
        val byId = store.listAllOperations().associateBy { it.operationId }
        val intent = byId.getValue(intentId)
        val engine = MergeEngine(store, intent.ledgerId)
        val evaluation = engine.evaluateDeterministically(byId.values.toList())
        val resolution = brokerResolutions(byId, evaluation).resolved.single { it.conflictId == conflictId }
        check(resolution.operation.operationId == intentId)
        val identity = resolveIdentity()
        store.updateOperationApplyStatus(intentId, "applied")
        if (identity.deviceId == intent.actorId) {
            val keyManager = resolveKeyManager(intent.ledgerId)
            val now = Instant.now().toString()
            enqueueWireOperationInTx(db, intent, keyManager, now)
            // Preserve the original intent unmodified. Its causal successor carries the
            // exact membership and winner, so another peer need not interpret "local".
            val payload = buildJsonObject {
                for ((key, value) in resolution.explicitDecision) put(key, value)
                resolution.posting.operationIds.singleOrNull { it != resolution.winner }?.let {
                    put("suppressedOpId", JsonPrimitive(it))
                }
            }
            val decision = buildSignedWireOperation(
                opId = "op-choice-${UUID.randomUUID()}", ledgerId = intent.ledgerId,
                keyEpoch = intent.keyEpoch, identity = identity, actorEpoch = intent.actorEpoch,
                actorSeq = intent.actorSequence + 1L, businessDate = intent.businessDate,
                opType = "CONFLICT_RESOLVE", entityType = "conflict", entityId = conflictId,
                payloadObj = payload, recordedAtUtc = now, previousHash = intent.operationHash,
                dependencies = store.computeContiguousVersionVector(),
            )
            check(store.insertOperationIfAbsent(decision))
            store.updateOperationApplyStatus(decision.operationId, "applied")
            enqueueWireOperationInTx(db, decision, keyManager, now)
        }
        val operations = store.listAllOperations()
        materializeEvaluatedOperationsSync(operations, engine.evaluateDeterministically(operations))
    }

    /**
     * Deterministically and idempotently materializes applied remote/synced operations from
     * `MergeEngine` into local SQLite ledger projection tables (`accounts`, `instruments`, `assets`,
     * `ledger_events`, `position_entries`, `cash_entries`, `holdings_snapshots`) so Overview,
     * Holdings, Ledger, and Returns immediately render synced multi-device holdings and cash.
     */
    fun materializeEvaluatedOperationsSync(
        allOps: List<WireLedgerOperation>,
        evaluation: MergeEvaluationState,
    ) {
        if (recoveryGuard.isWriteBlocked) return
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val opById = allOps.associateBy { it.operationId }
        val decisions = brokerResolutions(opById, evaluation)
        val resolutions = decisions.resolved.associateBy { it.winner }
        val disputed = decisions.disputed.values.flatten().toSet()
        val protectedPostings = pendingBrokerOwners(evaluation).filterValues { it.operationIds.none(disputed::contains) } +
            resolutions.mapValues { it.value.posting }
        val decided = resolutions.values.flatMapTo(hashSetOf()) { it.posting.operationIds }
        val protectedIds = protectedPostings.values.flatMapTo(hashSetOf()) { it.operationIds } + disputed
        val materializableIds = evaluation.materializableOperationIds - protectedIds + protectedPostings.keys
        val orderedApplied = buildList {
            val seen = linkedSetOf<String>()
            for (id in evaluation.orderedOperationIds) {
                if (id in materializableIds && seen.add(id)) {
                    opById[id]?.let { add(it) }
                }
            }
            for (op in allOps) {
                if (op.operationId in materializableIds && seen.add(op.operationId)) {
                    add(op)
                }
            }
        }

        var mutated = false
        db.transaction {
            removeOrphanBrokerAliasesInTx(db)
            accountRepo.ensureDefaultGroupsInTx(db, now)

            // Pass 1: Structural account ops (ACCOUNT_CREATE / ACCOUNT_UPDATE / ACCOUNT_ARCHIVE / ASSET_UPSERT)
            data class AssetMetadataState(val name: String?, val archived: Boolean?)
            val latestAssetMetaByKey = linkedMapOf<Pair<String, String>, AssetMetadataState>()
            val latestAssetMetaById = linkedMapOf<String, AssetMetadataState>()
            for (op in orderedApplied) {
                when (op.opType.uppercase()) {
                    "ACCOUNT_CREATE", "ACCOUNT_UPDATE" -> {
                        if (upsertSyncedAccountInTx(db, op, now)) mutated = true
                    }
                    "ACCOUNT_ARCHIVE" -> {
                        val accId = op.payload.stringField("accountId") ?: op.entityId
                        if (accId.isNotBlank()) {
                            val cv = ContentValues().apply {
                                put("archived", 1)
                                put("updated_at", now)
                            }
                            if (db.update("accounts", cv, "id = ?", arrayOf(accId)) > 0) mutated = true
                        }
                    }
                    "ASSET_UPSERT" -> {
                        val accId = op.payload.stringField("accountId")
                        val archivedFlag = op.payload["archived"]?.jsonPrimitive?.booleanOrNull
                        val explicitName = op.payload.stringField("assetName") ?: op.payload.stringField("name")
                        if (!accId.isNullOrBlank()) {
                            val ccy = op.payload.stringField("currency")?.trim()?.uppercase()
                                ?.takeIf { it in GildstepConstants.SUPPORTED_CURRENCIES }
                                ?: readAccountInTx(db, accId)?.defaultCurrency
                                ?: "CNY"
                            val acc = readAccountInTx(db, accId) ?: ensureSyncedPlaceholderAccountInTx(
                                db = db,
                                accountId = accId,
                                nameHint = op.payload.stringField("accountName"),
                                currency = ccy,
                                now = now,
                            )
                            val resolved = resolveInstrumentFromRemotePayload(op.payload, ccy)
                            if (resolved != null) {
                                val displayName = explicitName ?: resolved.displaySymbol
                                val assetClass = op.payload.stringField("assetClass") ?: resolved.defaultAssetClass
                                val includeInv = op.payload["includeInInvestment"]?.jsonPrimitive?.booleanOrNull
                                    ?: (acc.includeInInvestment && assetClass !in setOf("real_estate", "liability"))
                                val inst = accountRepo.upsertInstrumentInTx(db, resolved, displayName, assetClass, now)
                                val asset = accountRepo.upsertAssetInTx(db, inst, acc, displayName, assetClass, includeInv, null, now)
                                val updCv = ContentValues().apply {
                                    if (!explicitName.isNullOrBlank()) put("name", explicitName)
                                    if (archivedFlag != null) put("archived", if (archivedFlag) 1 else 0)
                                    put("updated_at", now)
                                }
                                db.update("assets", updCv, "id = ?", arrayOf(asset.id))
                                val metaState = AssetMetadataState(explicitName, archivedFlag)
                                latestAssetMetaByKey[acc.id to inst.id] = metaState
                                if (op.entityId.isNotBlank()) latestAssetMetaById[op.entityId] = metaState
                                latestAssetMetaById[asset.id] = metaState
                                mutated = true
                            }
                        } else if (op.entityId.isNotBlank() && (explicitName != null || archivedFlag != null)) {
                            val metaState = AssetMetadataState(explicitName, archivedFlag)
                            latestAssetMetaById[op.entityId] = metaState
                            val updCv = ContentValues().apply {
                                if (!explicitName.isNullOrBlank()) put("name", explicitName)
                                if (archivedFlag != null) put("archived", if (archivedFlag) 1 else 0)
                                put("updated_at", now)
                            }
                            if (db.update("assets", updCv, "id = ?", arrayOf(op.entityId)) > 0) mutated = true
                        }
                    }
                }
            }

            // Pass 2: a later signed alias can join postings which have already been
            // projected independently. Keep one local event ID and remap all references.
            val eventBySource = hashMapOf<String, String>()
            db.rawQuery("SELECT source_operation_id, id FROM ledger_events WHERE source_operation_id IS NOT NULL", null).use { c ->
                while (c.moveToNext()) eventBySource[c.getString(0)] = c.getString(1)
            }
            val eventByEntity = hashMapOf<String, String>()
            val postings = evaluation.brokerPostingGroups.filterNot { it.operationIds.first() in protectedIds }
                .associateBy { it.operationIds.first() } + protectedPostings
            for ((winner, group) in postings) {
                // Conflicting rows have different economics. Only a matching winner can be reused.
                // Materialize it first, then transfer references from any existing losing rows.
                if (winner in protectedPostings) {
                    eventBySource[winner]?.let { survivor ->
                        for (member in group.operationIds) eventByEntity[opById.getValue(member).entityId] = survivor
                    }
                    continue
                }
                val existing = group.operationIds.mapNotNull { eventBySource[it] }.distinct()
                val survivor = existing.firstOrNull() ?: continue
                for (duplicate in existing.drop(1)) {
                    consolidateBrokerProjectionInTx(db, survivor, duplicate)
                    mutated = true
                }
                eventBySource[winner] = survivor
                for (member in group.operationIds) {
                    eventByEntity[opById.getValue(member).entityId] = survivor
                }
            }
            // Project reversals last so even backdated replacements and remote duplicate
            // targets have a concrete local event ID before their references are bound.
            for (op in orderedApplied.sortedBy { it.opType == "REVERSAL" }) {
                val opType = if (op.isStandaloneWithholding()) WITHHOLDING else op.opType.trim().uppercase()
                if (opType !in MATERIALIZABLE_ECONOMIC_OP_TYPES) continue
                val existingId = eventBySource[op.operationId]
                if (opType == "REVERSAL") {
                    val rawTargetEventId = op.reversalTarget()
                    val resolvedTargetEventId = eventByEntity[rawTargetEventId]
                        ?: rawTargetEventId.takeIf { eventIdExistsInTx(db, it) }
                        ?: eventBySource[rawTargetEventId]
                    if (existingId != null) {
                        if (resolvedTargetEventId != null) {
                            db.execSQL("UPDATE ledger_events SET reverses_event_id = ? WHERE id = ? AND reverses_event_id IS NOT ?",
                                arrayOf(resolvedTargetEventId, existingId, resolvedTargetEventId))
                            db.execSQL("UPDATE ledger_events SET materialized_status = 'reversed' WHERE id = ? AND materialized_status != 'reversed'",
                                arrayOf(resolvedTargetEventId))
                        }
                        continue
                    }

                    val revEventId = op.entityId.takeIf { it.isNotBlank() && !eventIdExistsInTx(db, it) }
                        ?: "evt-sync-rev-${op.operationId}"
                    val revCv = ContentValues().apply {
                        put("id", revEventId)
                        put("source_operation_id", op.operationId)
                        put("event_type", "REVERSAL")
                        put("business_date", op.businessDate)
                        put("intraday_sequence", op.intradaySequence)
                        put("op_priority_rank", IntradayOrdering.priorityRank("REVERSAL"))
                        put("operation_hash", op.operationHash)
                        put("recorded_at_utc", op.recordedAtUtc)
                        put("reverses_event_id", resolvedTargetEventId)
                        put("batch_id", op.batchId)
                        put("source", "sync")
                        put("content_fingerprint", "rev|sync|${resolvedTargetEventId ?: rawTargetEventId}|${op.operationId.take(8)}")
                        put("note", op.payload.stringField("reason") ?: op.payload.stringField("note"))
                        put("materialized_status", "active")
                    }
                    db.insertOrThrow("ledger_events", null, revCv)
                    if (resolvedTargetEventId != null) {
                        val upd = ContentValues().apply { put("materialized_status", "reversed") }
                        db.update("ledger_events", upd, "id = ?", arrayOf(resolvedTargetEventId))
                    }
                    mutated = true
                    continue
                }

                if (existingId != null) {
                    eventByEntity[op.entityId] = existingId
                    if (opType == WITHHOLDING) {
                        val group = postings[op.operationId]
                        if (group != null && db.promoteBrokerWithholding(existingId, group.institutionCode, group.externalAccountRef)) {
                            mutated = true
                        }
                    }
                    if (op.operationId in resolutions && !resolutions.getValue(op.operationId).posting.reversed) {
                        val active = ContentValues().apply { put("materialized_status", "active") }
                        if (db.update("ledger_events", active, "id = ? AND materialized_status = 'quarantined'", arrayOf(existingId)) > 0) {
                            mutated = true
                        }
                    }
                    continue
                }
                val accId = op.payload.stringField("accountId") ?: continue
                val currencyRaw = op.payload.stringField("currency")?.trim()?.uppercase()
                val currency = if (currencyRaw != null && currencyRaw in GildstepConstants.SUPPORTED_CURRENCIES) {
                    currencyRaw
                } else {
                    readAccountInTx(db, accId)?.defaultCurrency ?: "CNY"
                }

                val account = readAccountInTx(db, accId) ?: ensureSyncedPlaceholderAccountInTx(
                    db = db,
                    accountId = accId,
                    nameHint = op.payload.stringField("accountName"),
                    currency = currency,
                    now = now,
                )

                val qtyScaled = (op.payload.stringField("quantity") ?: op.payload.stringField("quantityDelta"))
                    ?.let { (MoneyMath.parseScaledQty(it, allowNegative = true) as? MoneyParseResult.Ok)?.value }
                    ?: 0L
                val unitPriceScaled = op.payload.stringField("unitPrice")
                    ?.let { (MoneyMath.parseScaledPrice(it) as? MoneyParseResult.Ok)?.value }
                    ?: 0L
                val parsedGross = (op.payload.stringField("grossAmount") ?: op.payload.stringField("amount"))
                    ?.let { (MoneyMath.parseMinorUnits(it, currency, allowNegative = true) as? MoneyParseResult.Ok)?.value }
                val resolvedGross = when {
                    parsedGross != null && parsedGross != 0L -> parsedGross
                    qtyScaled != 0L && unitPriceScaled > 0L ->
                        MoneyMath.calcGrossMinor(kotlin.math.abs(qtyScaled), unitPriceScaled, currency)
                    else -> parsedGross ?: 0L
                }
                val feeMinor = op.payload.stringField("fee")
                    ?.let { (MoneyMath.parseMinorUnits(it, currency) as? MoneyParseResult.Ok)?.value }
                    ?: 0L
                val taxMinor = op.payload.stringField("tax")
                    ?.let { (MoneyMath.parseMinorUnits(it, currency, allowNegative = opType == "DIVIDEND_TAX_ADJUSTMENT") as? MoneyParseResult.Ok)?.value }
                    ?: 0L
                val txFxRateMicros = op.payload.stringField("txFxRate")
                    ?.let { (MoneyMath.parseFxMicros(it) as? MoneyParseResult.Ok)?.value }
                    ?.takeIf { it > 0L }
                    ?: MoneyMath.FX_SCALE
                val splitRatioMicros = op.payload.stringField("splitRatio")
                    ?.let { (MoneyMath.parseFxMicros(it) as? MoneyParseResult.Ok)?.value }
                    ?.takeIf { it > 0L }
                val note = op.payload.stringField("note") ?: op.payload.stringField("memo")
                val settleCash = op.payload["settleCashAutomatically"]?.jsonPrimitive?.booleanOrNull ?: true

                val resolvedInstrumentIdentity = resolveInstrumentFromRemotePayload(op.payload, currency)
                val instrumentAsset = resolvedInstrumentIdentity?.let { identityRes ->
                    val displayName = op.payload.stringField("assetName")
                        ?: op.payload.stringField("name")
                        ?: identityRes.displaySymbol
                    val inst = accountRepo.upsertInstrumentInTx(
                        db = db,
                        resolved = identityRes,
                        name = displayName,
                        assetClass = identityRes.defaultAssetClass,
                        now = now,
                    )
                    val asset = accountRepo.upsertAssetInTx(
                        db = db,
                        instrument = inst,
                        account = account,
                        name = displayName,
                        assetClass = inst.assetClass,
                        includeInInvestment = account.includeInInvestment && inst.assetClass !in setOf("real_estate", "liability"),
                        trackingModeOverride = null,
                        now = now,
                    )
                    inst to asset
                }

                val eventId = op.entityId.takeIf { it.isNotBlank() && !eventIdExistsInTx(db, it) }
                    ?: "evt-sync-${op.operationId}"
                val fingerprint = buildContentFingerprint(
                    accountId = account.id,
                    businessDate = op.businessDate,
                    eventType = opType,
                    symbol = instrumentAsset?.first?.standardSymbol ?: "",
                    quantityScaled = kotlin.math.abs(qtyScaled),
                    unitPriceScaled = unitPriceScaled,
                    grossAmountMinor = resolvedGross,
                    currency = currency,
                    feeMinor = feeMinor,
                    taxMinor = taxMinor,
                )
                val posting = postings[op.operationId]
                val syncInstCode = (posting?.institutionCode ?: op.payload.stringField("institutionCode"))?.trim()?.takeIf { it.isNotEmpty() }
                val syncExtAcctRef = (posting?.externalAccountRef ?: op.payload.stringField("externalAccountRef"))?.trim()?.takeIf { it.isNotEmpty() }
                val syncBrokerOrderId = (op.payload.stringField("brokerOrderId") ?: op.payload.stringField("externalTxId"))
                    ?.trim()?.takeIf { it.isNotEmpty() }?.let { orderId ->
                        allocateBrokerOrderIdInTx(db, syncInstCode.orEmpty(), syncExtAcctRef.orEmpty(), orderId, posting?.aliases.orEmpty(), opType)
                    }

                val evtCv = ContentValues().apply {
                    put("id", eventId)
                    put("source_operation_id", op.operationId)
                    put("event_type", mapToLedgerEventType(opType))
                    put("business_date", op.businessDate)
                    put("intraday_sequence", op.intradaySequence)
                    put("op_priority_rank", IntradayOrdering.priorityRank(opType))
                    put("operation_hash", op.operationHash)
                    put("recorded_at_utc", op.recordedAtUtc)
                    put("batch_id", op.batchId)
                    put("source", "sync")
                    put("institution_code", syncInstCode)
                    put("external_account_ref", syncExtAcctRef)
                    put("broker_order_id", syncBrokerOrderId)
                    put("content_fingerprint", fingerprint)
                    put("note", note)
                    put("materialized_status", "active")
                }
                db.insertOrThrow("ledger_events", null, evtCv)
                eventBySource[op.operationId] = eventId
                eventByEntity[op.entityId] = eventId
                posting?.operationIds?.forEach { eventByEntity[opById.getValue(it).entityId] = eventId }

                val transferDir = (
                    op.payload.stringField("transferDirection")
                        ?: op.payload.stringField("direction")
                        ?: op.payload.stringField("leg")
                    )?.trim()?.lowercase()
                val directedGross = if (op.hasBrokerCashId()) {
                    brokerCashGross(resolvedGross, feeMinor, taxMinor)
                } else if (opType == WITHHOLDING && resolvedGross == taxMinor && feeMinor == 0L) {
                    0L
                } else if (opType == "TRANSFER_INTERNAL" && resolvedGross > 0L &&
                    transferDir in setOf("out", "outgoing")
                ) {
                    -resolvedGross
                } else {
                    resolvedGross
                }
                val absGross = kotlin.math.abs(directedGross)
                val baseAmount = absGross

                if (instrumentAsset != null && opType in POSITION_OP_TYPES) {
                    val (inst, asset) = instrumentAsset
                    val signedQty = when (opType) {
                        "SELL", "REDEMPTION" -> -kotlin.math.abs(qtyScaled)
                        "CALIBRATION", "CALIBRATE_SHARES" -> qtyScaled
                        "TRANSFER_INTERNAL" -> if (qtyScaled > 0L && transferDir in setOf("out", "outgoing")) -qtyScaled else qtyScaled
                        else -> kotlin.math.abs(qtyScaled)
                    }
                    val posCv = ContentValues().apply {
                        put("id", "pos-sync-${op.operationId}")
                        put("event_id", eventId)
                        put("asset_id", asset.id)
                        put("instrument_id", inst.id)
                        put("account_id", account.id)
                        put("group_id_snapshot", account.groupId)
                        put("include_in_investment_snapshot", if (asset.includeInInvestment) 1 else 0)
                        put("quantity_delta_scaled", signedQty)
                        put("unit_price_scaled", kotlin.math.abs(unitPriceScaled))
                        put("gross_amount_minor", if (opType == "DIVIDEND_TAX_ADJUSTMENT") directedGross else absGross)
                        put("fee_minor", feeMinor)
                        put("tax_minor", taxMinor)
                        put("currency", currency)
                        put("tx_fx_rate_micros", txFxRateMicros)
                        put("base_amount_minor", baseAmount)
                        put("split_ratio_micros", splitRatioMicros)
                        val isPendingOp = opType == "FUND_SUBSCRIBE_PENDING" ||
                            runCatching { op.payload["pendingConfirmation"]?.jsonPrimitive?.content }.getOrNull()?.equals("true", ignoreCase = true) == true
                        put("pending_status", if (isPendingOp) "pending_confirm" else "settled")
                    }
                    db.insertOrThrow("position_entries", null, posCv)

                    if (opType in setOf("OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT")) {
                        val snapCv = ContentValues().apply {
                            put("id", "hsnap-sync-${op.operationId}")
                            put("source_operation_id", op.operationId)
                            put("event_id", eventId)
                            put("account_id", account.id)
                            put("asset_id", asset.id)
                            put("instrument_id", inst.id)
                            put("as_of_date", op.businessDate)
                            put("quantity_scaled", kotlin.math.abs(qtyScaled))
                            put("cost_basis_minor", absGross + feeMinor + taxMinor)
                            put("market_value_minor", absGross)
                            put("currency", currency)
                            put("tx_fx_rate_micros", txFxRateMicros)
                            put("is_opening_snapshot", 1)
                            put("overlap_calibrated", 0)
                            put("note", note)
                            put("created_at", now)
                            put("updated_at", now)
                        }
                        db.insertOrThrow("holdings_snapshots", null, snapCv)
                    }
                }

                val cashDeltaAndRole = computeCashDeltaAndRole(opType, directedGross, feeMinor, taxMinor, settleCash)
                if (cashDeltaAndRole != null) {
                    val (cashDelta, entryRole) = cashDeltaAndRole
                    val cashBase = cashDelta
                    val cashCv = ContentValues().apply {
                        put("id", "cash-sync-${op.operationId}")
                        put("event_id", eventId)
                        put("account_id", account.id)
                        put("group_id_snapshot", account.groupId)
                        put("include_in_investment_snapshot", if (account.includeInInvestment) 1 else 0)
                        put("currency", currency)
                        put("amount_delta_minor", cashDelta)
                        put("tx_fx_rate_micros", txFxRateMicros)
                        put("base_amount_minor", cashBase)
                        put("settlement_status", "settled")
                        put("entry_role", entryRole)
                    }
                    db.insertOrThrow("cash_entries", null, cashCv)
                }

                mutated = true
            }

            for ((winner, group) in protectedPostings) {
                val survivor = checkNotNull(eventBySource[winner]) { "Missing resolved broker event" }
                for (loser in group.operationIds) {
                    val duplicate = eventBySource[loser] ?: continue
                    if (duplicate != survivor) {
                        consolidateBrokerProjectionInTx(db, survivor, duplicate)
                        mutated = true
                    }
                }
                resolutions[winner]?.let { db.persistBrokerResolution(it) }
            }
            if (decided.isNotEmpty()) {
                val actors = (decided - evaluation.appliedOperationIds).mapTo(hashSetOf()) { id ->
                    val op = opById.getValue(id)
                    op.actorId to op.actorEpoch
                }
                db.refreshDecidedCursors(OperationStore(dbHelper, recoveryGuard), actors)
            }

            // Pass 3: Propagate quarantine status & non-economic LWW field updates to materialized ledger_events
            for ((conflict, ids) in decisions.disputed) {
                val store = OperationStore(dbHelper, recoveryGuard)
                store.upsertConflict(conflict)
                for (id in ids) store.updateOperationApplyStatus(id, "quarantined", conflict.conflictId)
            }
            for (qOpId in evaluation.quarantinedOperationIds - decided + disputed) {
                val cv = ContentValues().apply { put("materialized_status", "quarantined") }
                if (db.update("ledger_events", cv, "source_operation_id = ? AND materialized_status != 'quarantined'", arrayOf(qOpId)) > 0) {
                    mutated = true
                }
            }
            for ((entityId, fields) in evaluation.nonEconomicFieldsByEntity) {
                val updatedNote = fields["note"] ?: fields["memo"] ?: continue
                val cv = ContentValues().apply { put("note", updatedNote) }
                if (db.update("ledger_events", cv, "id = ?", arrayOf(eventByEntity[entityId] ?: entityId)) > 0) {
                    mutated = true
                }
            }
            // The evaluation includes aliases contributed by every duplicate and metadata
            // edit. Only the newest lifetime may take ownership from a reversed event.
            for ((winner, group) in postings) {
                if (group.institutionCode.isEmpty() || group.aliases.isEmpty()) continue
                val eventId = eventBySource[winner] ?: continue
                val inserted = persistBrokerAliasesInTx(
                    db, group.institutionCode, group.externalAccountRef, group.aliases, eventId, transferReversed = true,
                )
                if (inserted.isNotEmpty()) mutated = true
            }
            for (op in orderedApplied) {
                if (op.opType != "EDIT_NON_ECONOMIC") continue
                val target = op.payload.stringField("targetEntityId") ?: op.entityId
                val eventId = eventByEntity[target] ?: continue
                val institution = op.payload.stringField("institutionCode").orEmpty()
                val account = op.payload.stringField("externalAccountRef").orEmpty()
                if (op.payload.stringField("brokerEventType") == WITHHOLDING &&
                    db.promoteBrokerWithholding(eventId, institution, account)
                ) mutated = true
                val pending = op.payload["pendingBrokerAliases"] as? JsonArray ?: continue
                val aliases = pending.mapNotNull {
                    (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.content?.trim()?.takeIf(String::isNotEmpty)
                }
                if (db.reserveBrokerAliases(institution, account, eventId, aliases)) mutated = true
            }
            db.releaseReversedBrokerClaims()
            db.linkBrokerWithholding(eventByEntity)

            // Re-apply latest ASSET_UPSERT metadata (custom name / archived) after Pass 2 so
            // archived or purged assets are never un-archived if Pass 2 re-materialized a reversed op.
            for ((accInst, meta) in latestAssetMetaByKey) {
                val updCv = ContentValues().apply {
                    if (!meta.name.isNullOrBlank()) put("name", meta.name)
                    if (meta.archived != null) put("archived", if (meta.archived) 1 else 0)
                    put("updated_at", now)
                }
                if (db.update("assets", updCv, "account_id = ? AND instrument_id = ?", arrayOf(accInst.first, accInst.second)) > 0) {
                    mutated = true
                }
            }
            for ((aid, meta) in latestAssetMetaById) {
                val updCv = ContentValues().apply {
                    if (!meta.name.isNullOrBlank()) put("name", meta.name)
                    if (meta.archived != null) put("archived", if (meta.archived) 1 else 0)
                    put("updated_at", now)
                }
                if (db.update("assets", updCv, "id = ?", arrayOf(aid)) > 0) {
                    mutated = true
                }
            }

            // Materialize synced AI Weekly Briefs (non-economic LWW, <= 64 KiB, sanitized)
            for ((_, brief) in evaluation.aiWeeklyBriefsById) {
                upsertAiWeeklyBriefInTx(db, brief, now)
                mutated = true
            }
        }

        if (mutated && !db.inTransaction()) {
            notifyChanged()
        }
    }

    internal fun bumpRevisionAfterSyncCommit() {
        notifyChanged()
    }

    private fun consolidateBrokerProjectionInTx(db: SQLiteDatabase, survivor: String, duplicate: String) {
        val ids = arrayOf(survivor, duplicate)
        db.execSQL("UPDATE ledger_events SET reverses_event_id = ? WHERE reverses_event_id = ?", ids)
        db.execSQL("UPDATE ledger_events SET related_event_id = ? WHERE related_event_id = ?", ids)
        db.execSQL("UPDATE trade_journals SET event_id = ? WHERE event_id = ?", ids)
        db.execSQL("UPDATE repayment_payments SET ledger_event_id = ? WHERE ledger_event_id = ?", ids)
        db.execSQL("UPDATE broker_id_aliases SET event_id = ? WHERE event_id = ?", ids)
        db.execSQL("UPDATE OR IGNORE broker_pending_aliases SET event_id = ? WHERE event_id = ?", ids)
        db.delete("position_entries", "event_id = ?", arrayOf(duplicate))
        db.delete("cash_entries", "event_id = ?", arrayOf(duplicate))
        db.delete("holdings_snapshots", "event_id = ?", arrayOf(duplicate))
        db.delete("calibration_entries", "event_id = ?", arrayOf(duplicate))
        db.delete("cash_checkpoints", "event_id = ?", arrayOf(duplicate))
        db.delete("ledger_events", "id = ?", arrayOf(duplicate))
    }

    private fun upsertSyncedAccountInTx(
        db: SQLiteDatabase,
        op: WireLedgerOperation,
        now: String,
    ): Boolean {
        val accId = op.payload.stringField("accountId") ?: op.entityId
        if (accId.isBlank()) return false
        val existing = readAccountInTx(db, accId)
        val name = op.payload.stringField("name")
            ?: op.payload.stringField("accountName")
            ?: existing?.name
            ?: accId
        val institution = op.payload.stringField("institution") ?: existing?.institution ?: ""
        val rawAccountType = op.payload.stringField("accountType") ?: op.payload.stringField("type")
        val accountType = rawAccountType
            ?.let { io.github.suirinx.gildstep.model.AccountType.fromDb(it) }
            ?: existing?.accountType
            ?: io.github.suirinx.gildstep.model.AccountType.BROKER
        val rawCcy = (op.payload.stringField("defaultCurrency") ?: op.payload.stringField("currency"))?.trim()?.uppercase()
        val defaultCurrency = if (rawCcy != null && rawCcy in GildstepConstants.SUPPORTED_CURRENCIES) {
            rawCcy
        } else {
            existing?.defaultCurrency ?: "CNY"
        }
        val trackingMode = (op.payload.stringField("defaultTrackingMode") ?: op.payload.stringField("trackingMode"))
            ?.let { io.github.suirinx.gildstep.model.TrackingMode.fromDb(it) }
            ?: existing?.defaultTrackingMode
            ?: io.github.suirinx.gildstep.model.TrackingMode.TRANSACTIONS_FULL
        val includeInInvestment = op.payload["includeInInvestment"]?.jsonPrimitive?.booleanOrNull
            ?: existing?.includeInInvestment
            // Retired legacy account kind (v1.3.0) never joins the investment scope by default.
            ?: (rawAccountType?.trim() != "credit_card")
        val isLiquidCash = op.payload["isLiquidCash"]?.jsonPrimitive?.booleanOrNull
            ?: existing?.isLiquidCash
            ?: (accountType in setOf(
                io.github.suirinx.gildstep.model.AccountType.BANK,
                io.github.suirinx.gildstep.model.AccountType.BROKER,
                io.github.suirinx.gildstep.model.AccountType.CASH_WALLET,
            ))
        val archived = op.payload["archived"]?.jsonPrimitive?.booleanOrNull ?: existing?.archived ?: false
        val notes = op.payload.stringField("notes") ?: op.payload.stringField("note") ?: existing?.notes
        val groupId = if (includeInInvestment) {
            AccountRepository.DEFAULT_INVESTMENT_GROUP_ID
        } else {
            AccountRepository.DEFAULT_NET_WORTH_GROUP_ID
        }

        val cv = ContentValues().apply {
            put("id", accId)
            put("name", name)
            put("institution", institution)
            put("account_type", accountType.dbValue)
            put("default_currency", defaultCurrency)
            put("default_tracking_mode", trackingMode.dbValue)
            put("is_liquid_cash", if (isLiquidCash) 1 else 0)
            put("include_in_investment", if (includeInInvestment) 1 else 0)
            put("group_id", groupId)
            put("notes", notes)
            put("archived", if (archived) 1 else 0)
            put("created_at", existing?.createdAt ?: op.recordedAtUtc.ifBlank { now })
            put("updated_at", now)
        }
        if (existing == null) {
            db.insertWithOnConflict("accounts", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        } else {
            db.update("accounts", cv, "id = ?", arrayOf(accId))
        }
        return true
    }

    private fun ensureSyncedPlaceholderAccountInTx(
        db: SQLiteDatabase,
        accountId: String,
        nameHint: String?,
        currency: String,
        now: String,
    ): io.github.suirinx.gildstep.model.AccountRecord {
        val displayName = nameHint?.trim()?.takeIf { it.isNotEmpty() } ?: accountId
        val cv = ContentValues().apply {
            put("id", accountId)
            put("name", displayName)
            put("institution", "")
            put("account_type", io.github.suirinx.gildstep.model.AccountType.BROKER.dbValue)
            put("default_currency", currency)
            put("default_tracking_mode", io.github.suirinx.gildstep.model.TrackingMode.TRANSACTIONS_FULL.dbValue)
            put("is_liquid_cash", 1)
            put("include_in_investment", 1)
            put("group_id", AccountRepository.DEFAULT_INVESTMENT_GROUP_ID)
            put("notes", null as String?)
            put("archived", 0)
            put("created_at", now)
            put("updated_at", now)
        }
        db.insertWithOnConflict("accounts", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        return readAccountInTx(db, accountId)!!
    }

    private fun eventIdExistsInTx(db: SQLiteDatabase, eventId: String): Boolean =
        db.rawQuery("SELECT 1 FROM ledger_events WHERE id = ? LIMIT 1", arrayOf(eventId)).use {
            it.moveToFirst()
        }

    private fun resolveInstrumentFromRemotePayload(
        payload: JsonObject,
        currency: String,
    ): io.github.suirinx.gildstep.domain.money.InstrumentIdentity? {
        val rawKey = payload.stringField("instrumentIdentityKey")
            ?: payload.stringField("instrumentId")
            ?: payload.stringField("symbol")
            ?: return null
        val trimmed = rawKey.trim()
        if (trimmed.isEmpty()) return null

        // Canonical 4-field identity key: "<MARKET>:<EXCHANGE>:<ASSET_TYPE>:<SYMBOL>" (e.g. "CN_A:BJ:stock:920001")
        val colonParts = trimmed.split(':')
        if (colonParts.size >= 4) {
            val mkt = colonParts[0].trim().uppercase()
            val assetType = colonParts[2].trim().lowercase().takeIf { it.isNotEmpty() }
            val sym = colonParts.drop(3).joinToString(":").trim()
            if (sym.isNotEmpty()) {
                return InstrumentIdentityResolver.resolve(
                    symbol = sym,
                    market = mkt,
                    assetType = assetType,
                    currencyOverride = currency,
                )
            }
        }

        val explicitMarket = payload.stringField("market")?.trim()?.takeIf { it.isNotEmpty() }
        val resolvedMarket = explicitMarket ?: inferMarketFromSymbol(trimmed)
        val assetType = payload.stringField("assetType") ?: payload.stringField("assetClass")
        return InstrumentIdentityResolver.resolve(
            symbol = trimmed,
            market = resolvedMarket,
            assetType = assetType,
            currencyOverride = currency,
        )
    }

    private fun writeOperationInTx(
        db: SQLiteDatabase,
        input: RecordEconomicEventInput,
        ledgerId: String,
        identity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        actorEpoch: Int,
        keyEpoch: Int,
        now: String,
        dependencies: Map<String, Long> = emptyMap(),
    ): CommittedOperationReceipt {
        val account = readAccountInTx(db, input.accountId)
            ?: throw IllegalArgumentException("Unknown account: ${input.accountId}")
        val opType = input.eventType.trim().uppercase()

        val (prevSeq, prevHash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
        val nextSeq = prevSeq + 1L
        val opId = UUID.randomUUID().toString()
        val eventId = "evt-${UUID.randomUUID().toString().take(12)}"

        val resolvedGross = if (input.grossAmountMinor != 0L) {
            input.grossAmountMinor
        } else if (input.quantityScaled > 0L && input.unitPriceScaled > 0L) {
            MoneyMath.calcGrossMinor(input.quantityScaled, input.unitPriceScaled, input.currency)
        } else {
            0L
        }

        val instrumentAsset = if (!input.symbol.isNullOrBlank()) {
            val mkt = input.market?.takeIf { it.isNotBlank() } ?: inferMarketFromSymbol(input.symbol)
            val identityRes = InstrumentIdentityResolver.resolve(
                symbol = input.symbol,
                market = mkt,
                assetType = input.assetType,
                currencyOverride = input.currency,
            )
            val inst = accountRepo.upsertInstrumentInTx(
                db = db,
                resolved = identityRes,
                name = input.assetName?.takeIf { it.isNotBlank() } ?: identityRes.displaySymbol,
                assetClass = identityRes.defaultAssetClass,
                now = now,
            )
            val asset = accountRepo.upsertAssetInTx(
                db = db,
                instrument = inst,
                account = account,
                name = input.assetName?.takeIf { it.isNotBlank() } ?: inst.name,
                assetClass = inst.assetClass,
                includeInInvestment = account.includeInInvestment && inst.assetClass !in setOf("real_estate", "liability"),
                trackingModeOverride = null,
                now = now,
            )
            inst to asset
        } else {
            null
        }

        // P0-10 + Round 6 H-03 (R6-28) + P1-4: Chronological Oversell Guard (respects business_date,
        // intraday_sequence, multiplicative split_ratio_micros, AND checks downstream SELLs!) with ZERO digit leak.
        if (instrumentAsset != null && !input.allowShortOrOversell) {
            val isReductionOrSplit = opType in setOf("SELL", "REDEMPTION", "SPLIT", "CORPORATE_ACTION") ||
                (opType in setOf("CALIBRATION", "CALIBRATE_SHARES", "TRANSFER_INTERNAL") && input.quantityScaled < 0L)
            if (isReductionOrSplit) {
                val hypotheticalDelta = when (opType) {
                    "SELL", "REDEMPTION" -> -kotlin.math.abs(input.quantityScaled)
                    else -> input.quantityScaled
                }
                val hypotheticalStep = ChronoPositionStep(
                    eventType = mapToLedgerEventType(opType),
                    businessDate = input.businessDate,
                    intradaySequence = input.intradaySequence,
                    opPriorityRank = IntradayOrdering.priorityRank(opType),
                    operationHash = "f".repeat(64),
                    quantityDeltaScaled = hypotheticalDelta,
                    splitRatioMicros = input.splitRatioMicros,
                )
                validateChronologicalPositionInTx(
                    db = db,
                    accountId = account.id,
                    instrumentId = instrumentAsset.first.id,
                    extraStep = hypotheticalStep,
                    errorMessage = "Sell quantity exceeds available holding in this account",
                )
            }
        }

        // Round 6 H-02: Case-insensitive 15:00 cutoff handling (`after_1500` == `AFTER_1500`)!
        val normalizedCutoff = input.cutoffWindow?.trim()?.uppercase()
        val effectiveNote = listOfNotNull(
            input.note?.trim()?.takeIf { it.isNotEmpty() },
            normalizedCutoff?.takeIf { it.isNotBlank() }?.let { cw ->
                if (cw == "AFTER_1500") "[15:00后·次交易日确认]" else "[15:00前·当交易日确认]"
            },
        ).joinToString(" ").takeIf { it.isNotEmpty() }

        // Round 6 H-02 (R6-18): Pending OTC fund BUY emits canonical `FUND_SUBSCRIBE_PENDING` AND preserves
        // `pendingConfirmation: true` in op-log payload so Desktop sync NEVER turns pending orders into confirmed shares!
        val effectiveWireOpType = if (input.pendingConfirmation && opType == "BUY") {
            "FUND_SUBSCRIBE_PENDING"
        } else {
            opType
        }

        val activeBaseCcy = readActiveBaseCurrencyInTx(db)
        val effectiveTxBaseCurrency: String? = when {
            !input.txBaseCurrency.isNullOrBlank() -> input.txBaseCurrency.trim().uppercase()
            input.currency.equals(activeBaseCcy, ignoreCase = true) -> activeBaseCcy
            input.txFxRateMicros > 0L && input.txFxRateMicros != MoneyMath.FX_SCALE -> activeBaseCcy
            else -> null
        }

        val opBrokerAliases = if (
            input.externalIdAuthoritative &&
            !input.brokerOrderId.isNullOrBlank() &&
            !isSyntheticOrNonAuthoritativeBrokerId(input.brokerOrderId) &&
            input.source != "manual" &&
            input.brokerChannelKind != "manual_fill"
        ) {
            collectAuthoritativeAliasKeys(input, input.brokerOrderId.trim())
        } else {
            emptyList()
        }
        val payloadCanonical = buildCanonicalOpPayload(
            accountId = account.id,
            accountName = account.name,
            opType = effectiveWireOpType,
            businessDate = input.businessDate,
            currency = input.currency,
            instrumentKey = instrumentAsset?.first?.identityKey,
            instrumentId = instrumentAsset?.first?.id,
            symbol = instrumentAsset?.first?.standardSymbol,
            market = instrumentAsset?.first?.market,
            assetName = instrumentAsset?.second?.name,
            quantityScaled = input.quantityScaled,
            unitPriceScaled = input.unitPriceScaled,
            grossAmountMinor = resolvedGross,
            feeMinor = input.feeMinor,
            taxMinor = input.taxMinor,
            txFxRateMicros = input.txFxRateMicros,
            txBaseCurrency = effectiveTxBaseCurrency,
            settleCashAutomatically = input.settleCashAutomatically,
            note = effectiveNote,
            pendingConfirmation = input.pendingConfirmation || effectiveWireOpType == "FUND_SUBSCRIBE_PENDING",
            cutoffWindow = normalizedCutoff,
            institutionCode = input.institutionCode,
            externalAccountRef = input.externalAccountRef,
            brokerOrderId = input.brokerOrderId,
            brokerAliases = opBrokerAliases,
            brokerImportChannel = input.importChannel(),
        )
        val payloadObj = json.parseToJsonElement(payloadCanonical).jsonObject

        val signedOp = buildSignedWireOperation(
            opId = opId,
            ledgerId = ledgerId,
            keyEpoch = keyEpoch,
            identity = identity,
            actorEpoch = actorEpoch,
            actorSeq = nextSeq,
            businessDate = input.businessDate,
            opType = effectiveWireOpType,
            entityType = "ledger_event",
            entityId = eventId,
            payloadObj = payloadObj,
            recordedAtUtc = now,
            previousHash = prevHash,
            batchId = input.batchId,
            batchSize = input.batchSize,
            batchIndex = input.batchIndex,
            intradaySequence = input.intradaySequence,
            dependencies = dependencies,
        )

        // 1. Insert immutable signed ledger_operations row + GSOP1 sync_outbox row
        insertWireOperationAndOutboxInTx(db, signedOp, keyManager, now)

        // 2. Materialize ledger_events
        val fingerprint = buildContentFingerprint(
            accountId = account.id,
            businessDate = input.businessDate,
            eventType = effectiveWireOpType,
            symbol = instrumentAsset?.first?.standardSymbol ?: "",
            quantityScaled = input.quantityScaled,
            unitPriceScaled = input.unitPriceScaled,
            grossAmountMinor = resolvedGross,
            currency = input.currency,
            feeMinor = input.feeMinor,
            taxMinor = input.taxMinor,
        )
        val evtCv = ContentValues().apply {
            put("id", eventId)
            put("source_operation_id", opId)
            put("event_type", mapToLedgerEventType(effectiveWireOpType))
            put("business_date", input.businessDate)
            put("intraday_sequence", input.intradaySequence)
            put("op_priority_rank", IntradayOrdering.priorityRank(effectiveWireOpType))
            put("operation_hash", signedOp.operationHash)
            put("recorded_at_utc", now)
            put("batch_id", input.batchId)
            put("source", input.source)
            put("institution_code", input.institutionCode)
            put("external_account_ref", input.externalAccountRef)
            put("broker_order_id", input.brokerOrderId)
            put("content_fingerprint", fingerprint)
            put("note", effectiveNote)
            put("materialized_status", "active")
        }
        db.insertOrThrow("ledger_events", null, evtCv)

        // 3. Materialize position_entries & holdings_snapshots when applicable
        // Round 6 H-03 (R6-20): NEVER fabricate 1:1 base_amount_minor for cross-currency events when FX is missing!
        val absGross = kotlin.math.abs(resolvedGross)
        val isSameAsAccountBase = input.currency.equals(account.defaultCurrency, ignoreCase = true)
        val baseAmount = when {
            input.txFxRateMicros > 0L && input.txFxRateMicros != MoneyMath.FX_SCALE ->
                MoneyMath.mulDivHalfEven(absGross, input.txFxRateMicros, MoneyMath.FX_SCALE)
            isSameAsAccountBase -> absGross
            else -> 0L // Cross-currency with missing explicit FX -> never fabricate 1:1 projection!
        }

        if (instrumentAsset != null && effectiveWireOpType in POSITION_OP_TYPES) {
            val (inst, asset) = instrumentAsset
            val signedQty = when (effectiveWireOpType) {
                "SELL", "REDEMPTION" -> -kotlin.math.abs(input.quantityScaled)
                "CALIBRATION", "CALIBRATE_SHARES", "TRANSFER_INTERNAL" -> input.quantityScaled
                else -> kotlin.math.abs(input.quantityScaled)
            }
            val posCv = ContentValues().apply {
                put("id", "pos-${UUID.randomUUID().toString().take(12)}")
                put("event_id", eventId)
                put("asset_id", asset.id)
                put("instrument_id", inst.id)
                put("account_id", account.id)
                put("group_id_snapshot", account.groupId)
                put("include_in_investment_snapshot", if (asset.includeInInvestment) 1 else 0)
                put("quantity_delta_scaled", signedQty)
                put("unit_price_scaled", kotlin.math.abs(input.unitPriceScaled))
                put("gross_amount_minor", if (effectiveWireOpType == "DIVIDEND_TAX_ADJUSTMENT") resolvedGross else absGross)
                put("fee_minor", input.feeMinor)
                put("tax_minor", input.taxMinor)
                put("currency", input.currency)
                put("tx_fx_rate_micros", input.txFxRateMicros)
                put("base_amount_minor", baseAmount)
                put("split_ratio_micros", input.splitRatioMicros)
                put("pending_status", if (effectiveWireOpType == "FUND_SUBSCRIBE_PENDING" || input.pendingConfirmation) "pending_confirm" else "settled")
            }
            db.insertOrThrow("position_entries", null, posCv)

            if (effectiveWireOpType in setOf("OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT")) {
                val snapCv = ContentValues().apply {
                    put("id", "hsnap-${UUID.randomUUID().toString().take(12)}")
                    put("source_operation_id", opId)
                    put("event_id", eventId)
                    put("account_id", account.id)
                    put("asset_id", asset.id)
                    put("instrument_id", inst.id)
                    put("as_of_date", input.businessDate)
                    put("quantity_scaled", kotlin.math.abs(input.quantityScaled))
                    put("cost_basis_minor", absGross + input.feeMinor + input.taxMinor)
                    put("market_value_minor", absGross)
                    put("currency", input.currency)
                    put("tx_fx_rate_micros", input.txFxRateMicros)
                    put("is_opening_snapshot", 1)
                    put("overlap_calibrated", 0)
                    put("note", input.note)
                    put("created_at", now)
                    put("updated_at", now)
                }
                db.insertOrThrow("holdings_snapshots", null, snapCv)
            }
        }

        // 4. Materialize cash_entries
        val cashDeltaAndRole = computeCashDeltaAndRole(effectiveWireOpType, resolvedGross, input.feeMinor, input.taxMinor, input.settleCashAutomatically)
        if (cashDeltaAndRole != null) {
            val (cashDelta, entryRole) = cashDeltaAndRole
            val cashBase = when {
                input.txFxRateMicros > 0L && input.txFxRateMicros != MoneyMath.FX_SCALE ->
                    MoneyMath.mulDivHalfEven(cashDelta, input.txFxRateMicros, MoneyMath.FX_SCALE)
                isSameAsAccountBase -> cashDelta
                else -> 0L
            }
            val cashCv = ContentValues().apply {
                put("id", "cash-${UUID.randomUUID().toString().take(12)}")
                put("event_id", eventId)
                put("account_id", account.id)
                put("group_id_snapshot", account.groupId)
                put("include_in_investment_snapshot", if (account.includeInInvestment) 1 else 0)
                put("currency", input.currency)
                put("amount_delta_minor", cashDelta)
                put("tx_fx_rate_micros", input.txFxRateMicros)
                put("base_amount_minor", cashBase)
                put("settlement_status", "settled")
                put("entry_role", entryRole)
            }
            db.insertOrThrow("cash_entries", null, cashCv)
        }

        return CommittedOperationReceipt(
            operationId = opId,
            eventId = eventId,
            operationHash = signedOp.operationHash,
            actorSeq = nextSeq,
        )
    }

    private fun buildSignedWireOperation(
        opId: String,
        ledgerId: String,
        keyEpoch: Int,
        identity: DeviceIdentityKeys,
        actorEpoch: Int,
        actorSeq: Long,
        businessDate: String,
        opType: String,
        entityType: String,
        entityId: String,
        payloadObj: kotlinx.serialization.json.JsonObject,
        recordedAtUtc: String,
        previousHash: String,
        batchId: String? = null,
        batchSize: Int? = null,
        batchIndex: Int? = null,
        intradaySequence: Int? = null,
        dependencies: Map<String, Long> = emptyMap(),
    ): WireLedgerOperation {
        val hlc = "$recordedAtUtc-0000-${identity.deviceId.take(8)}"
        val unsigned = WireLedgerOperation(
            operationId = opId,
            protocolVersion = GildstepConstants.SYNC_PROTOCOL_VERSION,
            ledgerId = ledgerId,
            keyEpoch = keyEpoch,
            actorId = identity.deviceId,
            actorEpoch = actorEpoch,
            actorSequence = actorSeq,
            dependencies = dependencies,
            hlc = hlc,
            batchId = batchId,
            batchSize = batchSize,
            batchIndex = batchIndex,
            baseVersion = null,
            businessDate = businessDate,
            intradaySequence = intradaySequence,
            rulesVersion = GildstepConstants.RULES_VERSION,
            opType = opType,
            entityType = entityType,
            entityId = entityId,
            payload = payloadObj,
            recordedAtUtc = recordedAtUtc,
            previousHash = previousHash,
            operationHash = "0".repeat(64),
            actorSignatureB64 = "",
        )
        val opHash = SyncCrypto.computeOperationHash(unsigned.toBodyWithoutHashOrSig())
        val sigB64 = SyncCrypto.signOperationHash(opHash, identity.ed25519SeedRaw)
        return unsigned.copy(operationHash = opHash, actorSignatureB64 = sigB64)
    }

    private fun insertWireOperationAndOutboxInTx(
        db: SQLiteDatabase,
        signedOp: WireLedgerOperation,
        keyManager: VaultKeyManager,
        now: String,
    ) {
        val opCv = ContentValues().apply {
            put("operation_id", signedOp.operationId)
            put("protocol_version", signedOp.protocolVersion)
            put("ledger_id", signedOp.ledgerId)
            put("key_epoch", signedOp.keyEpoch)
            put("actor_id", signedOp.actorId)
            put("actor_epoch", signedOp.actorEpoch)
            put("actor_seq", signedOp.actorSequence)
            put("dependencies_json", JsonObject(signedOp.dependencies.mapValues { JsonPrimitive(it.value) }).toString())
            put("hlc", signedOp.hlc)
            put("batch_id", signedOp.batchId)
            put("batch_size", signedOp.batchSize)
            put("batch_index", signedOp.batchIndex)
            put("business_date", signedOp.businessDate)
            put("intraday_sequence", signedOp.intradaySequence)
            put("rules_version", signedOp.rulesVersion)
            put("op_type", signedOp.opType)
            put("entity_type", signedOp.entityType)
            put("entity_id", signedOp.entityId)
            put("payload_json", signedOp.payload.toString())
            put("recorded_at_utc", signedOp.recordedAtUtc)
            put("previous_hash", signedOp.previousHash)
            put("operation_hash", signedOp.operationHash)
            put("actor_signature_b64", signedOp.actorSignatureB64)
            put("apply_status", "applied")
        }
        db.insertOrThrow("ledger_operations", null, opCv)
        enqueueWireOperationInTx(db, signedOp, keyManager, now)
    }

    private fun enqueueWireOperationInTx(
        db: SQLiteDatabase,
        signedOp: WireLedgerOperation,
        keyManager: VaultKeyManager,
        now: String,
    ) {
        val envelopeBytes = json.encodeToString(
            SingleOpOutboxEnvelope.serializer(),
            SingleOpOutboxEnvelope(listOf(signedOp)),
        ).toByteArray(Charsets.UTF_8)
        val blobBytes = outboxEncryptor?.invoke(envelopeBytes)
            ?: keyManager.encodePacket(
                kind = "op_batch",
                plaintext = envelopeBytes,
                keyEpoch = signedOp.keyEpoch,
                compression = "gzip",
            ).packet

        val outboxCv = ContentValues().apply {
            put("id", "out-${UUID.randomUUID().toString().take(12)}")
            put("operation_id", signedOp.operationId)
            put("batch_id", signedOp.batchId)
            put("key_epoch", signedOp.keyEpoch)
            put("packet_hash", SyncCrypto.sha256Hex(blobBytes))
            put("encrypted_blob", blobBytes)
            put("byte_length", blobBytes.size)
            put("state", "queued")
            put("retry_count", 0)
            put("created_at", now)
            put("updated_at", now)
        }
        db.insertOrThrow("sync_outbox", null, outboxCv)
    }

    private fun ensureLocalTrustedDeviceInTx(
        db: SQLiteDatabase,
        ledgerId: String,
        identity: DeviceIdentityKeys,
        keyEpoch: Int,
        now: String,
        actorEpoch: Int = 1,
    ) {
        val cv = ContentValues().apply {
            put("device_id", identity.deviceId)
            put("ledger_id", ledgerId)
            put("display_name", localDisplayName)
            put("platform", "android")
            put("ed25519_public_key_b64", SyncCrypto.b64Encode(identity.ed25519PublicKeyRaw))
            put("x25519_public_key_b64", SyncCrypto.b64Encode(identity.x25519PublicKeyRaw))
            put("current_actor_epoch", actorEpoch.coerceAtLeast(1))
            put("min_key_epoch", 1)
            put("max_key_epoch", keyEpoch)
            put("status", "active")
            put("paired_at", now)
            put("last_seen_at", now)
        }
        db.insertWithOnConflict("trusted_devices", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    }

    private fun emitAssetUpsertInTx(
        db: SQLiteDatabase,
        ledgerId: String,
        identity: DeviceIdentityKeys,
        keyManager: VaultKeyManager,
        actorEpoch: Int,
        keyEpoch: Int,
        assetId: String,
        accountId: String,
        symbol: String,
        market: String,
        assetName: String,
        assetClass: String,
        currency: String,
        includeInInvestment: Boolean,
        archived: Boolean,
        businessDate: String,
        now: String,
    ) {
        val (prevSeq, prevHash) = readActorHeadInTx(db, identity.deviceId, actorEpoch)
        val nextSeq = prevSeq + 1L
        val opId = UUID.randomUUID().toString()
        val resolved = InstrumentIdentityResolver.resolve(
            symbol = symbol,
            market = market,
            assetType = if (assetClass == "etf") "etf" else null,
            currencyOverride = currency,
        )
        val payloadObj = buildJsonObject {
            put("accountId", JsonPrimitive(accountId))
            put("archived", JsonPrimitive(archived))
            put("assetClass", JsonPrimitive(assetClass))
            put("assetId", JsonPrimitive(assetId))
            put("assetName", JsonPrimitive(assetName))
            put("currency", JsonPrimitive(currency))
            put("includeInInvestment", JsonPrimitive(includeInInvestment))
            put("instrumentIdentityKey", JsonPrimitive(resolved.identityKey))
            put("market", JsonPrimitive(resolved.market))
            put("symbol", JsonPrimitive(resolved.standardSymbol))
        }
        val signedOp = buildSignedWireOperation(
            opId = opId,
            ledgerId = ledgerId,
            keyEpoch = keyEpoch,
            identity = identity,
            actorEpoch = actorEpoch,
            actorSeq = nextSeq,
            businessDate = businessDate,
            opType = "ASSET_UPSERT",
            entityType = "asset",
            entityId = assetId,
            payloadObj = payloadObj,
            recordedAtUtc = now,
            previousHash = prevHash,
        )
        insertWireOperationAndOutboxInTx(db, signedOp, keyManager, now)
    }

    private fun readActiveBaseCurrencyInTx(db: SQLiteDatabase): String {
        val raw = db.rawQuery(
            "SELECT value_json FROM local_preferences WHERE key = ?",
            arrayOf(PreferencesRepository.KEY_USER_PREFERENCES),
        ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
        val parsed = raw?.let { str ->
            runCatching {
                json.parseToJsonElement(str).jsonObject.stringField("baseCurrency")
            }.getOrNull()
        }?.trim()?.uppercase()
        return if (parsed != null && parsed in GildstepConstants.SUPPORTED_CURRENCIES) parsed else "CNY"
    }

    private fun extractTxBaseCurrency(payloadJson: String?): String? {
        if (payloadJson.isNullOrBlank() || !payloadJson.contains("txBaseCurrency")) return null
        return runCatching {
            json.parseToJsonElement(payloadJson).jsonObject.stringField("txBaseCurrency")
        }.getOrNull()?.trim()?.uppercase()?.takeIf { it in GildstepConstants.SUPPORTED_CURRENCIES }
    }

    private fun setMetaInTx(db: SQLiteDatabase, key: String, value: String, now: String) {
        val cv = ContentValues().apply {
            put("key", key)
            put("value_json", "\"$value\"")
            put("updated_at", now)
        }
        db.insertWithOnConflict("app_meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun readAccountInTx(db: SQLiteDatabase, accountId: String): io.github.suirinx.gildstep.model.AccountRecord? =
        db.rawQuery(
            """
            SELECT id, name, institution, account_type, default_currency, default_tracking_mode,
                   is_liquid_cash, include_in_investment, group_id, notes, archived, created_at, updated_at
            FROM accounts WHERE id = ?
            """.trimIndent(),
            arrayOf(accountId),
        ).use { c ->
            if (!c.moveToFirst()) null else io.github.suirinx.gildstep.model.AccountRecord(
                id = c.getString(0),
                name = c.getString(1),
                institution = c.getString(2),
                accountType = io.github.suirinx.gildstep.model.AccountType.fromDb(c.getString(3)),
                defaultCurrency = c.getString(4),
                defaultTrackingMode = io.github.suirinx.gildstep.model.TrackingMode.fromDb(c.getString(5)),
                isLiquidCash = c.getInt(6) == 1,
                includeInInvestment = c.getInt(7) == 1,
                groupId = c.getString(8),
                notes = if (c.isNull(9)) null else c.getString(9),
                archived = c.getInt(10) == 1,
                createdAt = c.getString(11),
                updatedAt = c.getString(12),
            )
        }

    /**
     * Paginated activity query capable of smooth scrolling across 100,000+ ledger rows.
     */
    suspend fun queryActivityPage(
        limit: Int = 50,
        offset: Int = 0,
        searchQuery: String? = null,
        accountIdFilter: String? = null,
        eventTypeFilter: String? = null,
    ): List<ActivityPageItem> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        recoverBrokerDecisionsOnFirstUse(db)
        val args = mutableListOf<String>()
        val whereClauses = mutableListOf("e.event_type != 'REVERSAL'")

        if (!eventTypeFilter.isNullOrBlank()) {
            whereClauses += "e.event_type = ?"
            args += eventTypeFilter
        }
        if (!accountIdFilter.isNullOrBlank()) {
            whereClauses += "(p.account_id = ? OR c.account_id = ?)"
            args += accountIdFilter
            args += accountIdFilter
        }
        if (!searchQuery.isNullOrBlank()) {
            val like = "%${searchQuery.trim()}%"
            whereClauses += "(COALESCE(a.symbol, '') LIKE ? OR COALESCE(a.name, '') LIKE ? OR COALESCE(e.note, '') LIKE ? OR COALESCE(acc.name, '') LIKE ?)"
            repeat(4) { args += like }
        }

        args += limit.toString()
        args += offset.toString()

        val sql = """
            SELECT e.id, e.source_operation_id, e.event_type, e.business_date, e.intraday_sequence,
                   e.op_priority_rank, e.operation_hash, e.recorded_at_utc, e.reverses_event_id,
                   e.batch_id, e.related_event_id, e.is_special_distribution, e.tax_unknown,
                   e.source, e.institution_code, e.external_account_ref, e.broker_order_id,
                   e.content_fingerprint, e.note, e.import_preset_id, e.materialized_status,
                   COALESCE(p.account_id, c.account_id, '') AS acc_id,
                   COALESCE(acc.name, '') AS acc_name,
                   a.symbol, a.name, a.market,
                   p.quantity_delta_scaled, p.unit_price_scaled,
                   COALESCE(p.gross_amount_minor, ABS(c.amount_delta_minor), 0) AS gross_minor,
                   COALESCE(p.fee_minor, 0) AS fee_minor,
                   COALESCE(p.tax_minor, 0) AS tax_minor,
                   COALESCE(p.currency, c.currency, 'CNY') AS cur,
                   COALESCE(c.amount_delta_minor, 0) AS cash_delta
            FROM ledger_events e
            LEFT JOIN position_entries p ON p.event_id = e.id
            LEFT JOIN cash_entries c ON c.event_id = e.id
            LEFT JOIN assets a ON a.id = p.asset_id
            LEFT JOIN accounts acc ON acc.id = COALESCE(p.account_id, c.account_id)
            WHERE ${whereClauses.joinToString(" AND ")}
            ORDER BY e.business_date DESC, COALESCE(e.intraday_sequence, 999999) DESC, e.op_priority_rank DESC, e.operation_hash DESC
            LIMIT ? OFFSET ?
        """.trimIndent()

        val out = mutableListOf<ActivityPageItem>()
        db.rawQuery(sql, args.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                val evt = LedgerEventRecord(
                    id = c.getString(0),
                    sourceOperationId = if (c.isNull(1)) null else c.getString(1),
                    eventType = c.getString(2),
                    businessDate = c.getString(3),
                    intradaySequence = if (c.isNull(4)) null else c.getInt(4),
                    opPriorityRank = c.getInt(5),
                    operationHash = c.getString(6),
                    recordedAtUtc = c.getString(7),
                    reversesEventId = if (c.isNull(8)) null else c.getString(8),
                    batchId = if (c.isNull(9)) null else c.getString(9),
                    relatedEventId = if (c.isNull(10)) null else c.getString(10),
                    isSpecialDistribution = c.getInt(11) == 1,
                    taxUnknown = c.getInt(12) == 1,
                    source = c.getString(13),
                    institutionCode = if (c.isNull(14)) null else c.getString(14),
                    externalAccountRef = if (c.isNull(15)) null else c.getString(15),
                    brokerOrderId = if (c.isNull(16)) null else c.getString(16),
                    contentFingerprint = c.getString(17),
                    note = if (c.isNull(18)) null else c.getString(18),
                    importPresetId = if (c.isNull(19)) null else c.getString(19),
                    materializedStatus = c.getString(20),
                )
                out += ActivityPageItem(
                    event = evt,
                    accountId = c.getString(21),
                    accountName = c.getString(22),
                    symbol = if (c.isNull(23)) null else c.getString(23),
                    assetName = if (c.isNull(24)) null else c.getString(24),
                    market = if (c.isNull(25)) null else c.getString(25),
                    quantityScaled = if (c.isNull(26)) null else kotlin.math.abs(c.getLong(26)),
                    unitPriceScaled = if (c.isNull(27)) null else c.getLong(27),
                    grossAmountMinor = c.getLong(28),
                    feeMinor = c.getLong(29),
                    taxMinor = c.getLong(30),
                    currency = c.getString(31),
                    cashDeltaMinor = c.getLong(32),
                    isReversed = evt.materializedStatus == "reversed",
                    isQuarantined = evt.materializedStatus == "quarantined",
                )
            }
        }
        out
    }

    suspend fun countLedgerEvents(): Int = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        db.rawQuery("SELECT COUNT(*) FROM ledger_events WHERE event_type != 'REVERSAL'", null).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    suspend fun listAllEvents(): List<LedgerEventRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        recoverBrokerDecisionsOnFirstUse(db)
        val out = mutableListOf<LedgerEventRecord>()
        db.rawQuery(
            """
            SELECT id, source_operation_id, event_type, business_date, intraday_sequence,
                   op_priority_rank, operation_hash, recorded_at_utc, reverses_event_id,
                   batch_id, related_event_id, is_special_distribution, tax_unknown,
                   source, institution_code, external_account_ref, broker_order_id,
                   content_fingerprint, note, import_preset_id, materialized_status
            FROM ledger_events
            ORDER BY business_date ASC, COALESCE(intraday_sequence, 999999) ASC, op_priority_rank ASC, operation_hash ASC
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += LedgerEventRecord(
                    id = c.getString(0),
                    sourceOperationId = if (c.isNull(1)) null else c.getString(1),
                    eventType = c.getString(2),
                    businessDate = c.getString(3),
                    intradaySequence = if (c.isNull(4)) null else c.getInt(4),
                    opPriorityRank = c.getInt(5),
                    operationHash = c.getString(6),
                    recordedAtUtc = c.getString(7),
                    reversesEventId = if (c.isNull(8)) null else c.getString(8),
                    batchId = if (c.isNull(9)) null else c.getString(9),
                    relatedEventId = if (c.isNull(10)) null else c.getString(10),
                    isSpecialDistribution = c.getInt(11) == 1,
                    taxUnknown = c.getInt(12) == 1,
                    source = c.getString(13),
                    institutionCode = if (c.isNull(14)) null else c.getString(14),
                    externalAccountRef = if (c.isNull(15)) null else c.getString(15),
                    brokerOrderId = if (c.isNull(16)) null else c.getString(16),
                    contentFingerprint = c.getString(17),
                    note = if (c.isNull(18)) null else c.getString(18),
                    importPresetId = if (c.isNull(19)) null else c.getString(19),
                    materializedStatus = c.getString(20),
                )
            }
        }
        out
    }

    suspend fun listAllPositionEntries(): List<PositionEntryRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        recoverBrokerDecisionsOnFirstUse(db)
        val out = mutableListOf<PositionEntryRecord>()
        db.rawQuery(
            """
            SELECT p.id, p.event_id, p.asset_id, p.instrument_id, p.account_id, p.group_id_snapshot,
                   p.include_in_investment_snapshot, p.quantity_delta_scaled, p.unit_price_scaled,
                   p.gross_amount_minor, p.fee_minor, p.tax_minor, p.currency, p.tx_fx_rate_micros,
                   p.base_amount_minor, p.cost_basis_override_minor, p.split_ratio_micros, p.pending_status,
                   o.payload_json
            FROM position_entries p
            LEFT JOIN ledger_events e ON e.id = p.event_id
            LEFT JOIN ledger_operations o ON o.operation_id = e.source_operation_id
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += PositionEntryRecord(
                    id = c.getString(0),
                    eventId = c.getString(1),
                    assetId = c.getString(2),
                    instrumentId = c.getString(3),
                    accountId = c.getString(4),
                    groupIdSnapshot = c.getString(5),
                    includeInInvestmentSnapshot = c.getInt(6) == 1,
                    quantityDeltaScaled = c.getLong(7),
                    unitPriceScaled = c.getLong(8),
                    grossAmountMinor = c.getLong(9),
                    feeMinor = c.getLong(10),
                    taxMinor = c.getLong(11),
                    currency = c.getString(12),
                    txFxRateMicros = c.getLong(13),
                    baseAmountMinor = c.getLong(14),
                    costBasisOverrideMinor = if (c.isNull(15)) null else c.getLong(15),
                    splitRatioMicros = if (c.isNull(16)) null else c.getLong(16),
                    pendingStatus = c.getString(17),
                    txBaseCurrency = if (c.isNull(18)) null else extractTxBaseCurrency(c.getString(18)),
                )
            }
        }
        out
    }

    suspend fun listAllCashEntries(): List<CashEntryRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        recoverBrokerDecisionsOnFirstUse(db)
        val out = mutableListOf<CashEntryRecord>()
        db.rawQuery(
            """
            SELECT c.id, c.event_id, c.account_id, c.group_id_snapshot, c.include_in_investment_snapshot,
                   c.currency, c.amount_delta_minor, c.tx_fx_rate_micros, c.base_amount_minor,
                   c.settlement_status, c.entry_role, o.payload_json
            FROM cash_entries c
            LEFT JOIN ledger_events e ON e.id = c.event_id
            LEFT JOIN ledger_operations o ON o.operation_id = e.source_operation_id
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += CashEntryRecord(
                    id = c.getString(0),
                    eventId = c.getString(1),
                    accountId = c.getString(2),
                    groupIdSnapshot = c.getString(3),
                    includeInInvestmentSnapshot = c.getInt(4) == 1,
                    currency = c.getString(5),
                    amountDeltaMinor = c.getLong(6),
                    txFxRateMicros = c.getLong(7),
                    baseAmountMinor = c.getLong(8),
                    settlementStatus = c.getString(9),
                    entryRole = c.getString(10),
                    txBaseCurrency = if (c.isNull(11)) null else extractTxBaseCurrency(c.getString(11)),
                )
            }
        }
        out
    }

    suspend fun listOpeningSnapshots(accountId: String, instrumentId: String): List<HoldingsSnapshotRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val out = mutableListOf<HoldingsSnapshotRecord>()
        db.rawQuery(
            """
            SELECT id, source_operation_id, event_id, account_id, asset_id, instrument_id, as_of_date,
                   quantity_scaled, cost_basis_minor, market_value_minor, currency, tx_fx_rate_micros,
                   is_opening_snapshot, overlap_calibrated, note, created_at, updated_at
            FROM holdings_snapshots
            WHERE account_id = ? AND instrument_id = ? AND is_opening_snapshot = 1
            ORDER BY as_of_date DESC
            """.trimIndent(),
            arrayOf(accountId, instrumentId),
        ).use { c ->
            while (c.moveToNext()) {
                out += HoldingsSnapshotRecord(
                    id = c.getString(0),
                    sourceOperationId = if (c.isNull(1)) null else c.getString(1),
                    eventId = if (c.isNull(2)) null else c.getString(2),
                    accountId = c.getString(3),
                    assetId = c.getString(4),
                    instrumentId = c.getString(5),
                    asOfDate = c.getString(6),
                    quantityScaled = c.getLong(7),
                    costBasisMinor = if (c.isNull(8)) null else c.getLong(8),
                    marketValueMinor = if (c.isNull(9)) null else c.getLong(9),
                    currency = c.getString(10),
                    txFxRateMicros = c.getLong(11),
                    isOpeningSnapshot = c.getInt(12) == 1,
                    overlapCalibrated = c.getInt(13) == 1,
                    note = if (c.isNull(14)) null else c.getString(14),
                    createdAt = c.getString(15),
                    updatedAt = c.getString(16),
                )
            }
        }
        out
    }

    suspend fun listCashCheckpoints(): List<CashCheckpointRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val out = mutableListOf<CashCheckpointRecord>()
        db.rawQuery(
            "SELECT id, source_operation_id, event_id, account_id, currency, observed_total_balance_minor, frozen_balance_minor, observed_date, intraday_sequence, note FROM cash_checkpoints",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += CashCheckpointRecord(
                    id = c.getString(0),
                    sourceOperationId = if (c.isNull(1)) null else c.getString(1),
                    eventId = c.getString(2),
                    accountId = c.getString(3),
                    currency = c.getString(4),
                    observedTotalBalanceMinor = c.getLong(5),
                    frozenBalanceMinor = c.getLong(6),
                    observedDate = c.getString(7),
                    intradaySequence = if (c.isNull(8)) null else c.getInt(8),
                    note = if (c.isNull(9)) null else c.getString(9),
                )
            }
        }
        out
    }

    suspend fun listCorporateActions(): List<CorporateActionRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val out = mutableListOf<CorporateActionRecord>()
        db.rawQuery(
            "SELECT id, source_operation_id, instrument_id, asset_id, account_id, action_type, ex_date, split_ratio_micros, cash_per_unit_scaled, currency, status, note, created_at, updated_at FROM corporate_actions ORDER BY ex_date DESC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += CorporateActionRecord(
                    id = c.getString(0),
                    sourceOperationId = if (c.isNull(1)) null else c.getString(1),
                    instrumentId = c.getString(2),
                    assetId = if (c.isNull(3)) null else c.getString(3),
                    accountId = if (c.isNull(4)) null else c.getString(4),
                    actionType = c.getString(5),
                    exDate = c.getString(6),
                    splitRatioMicros = if (c.isNull(7)) null else c.getLong(7),
                    cashPerUnitScaled = if (c.isNull(8)) null else c.getLong(8),
                    currency = if (c.isNull(9)) null else c.getString(9),
                    status = c.getString(10),
                    note = if (c.isNull(11)) null else c.getString(11),
                    createdAt = c.getString(12),
                    updatedAt = c.getString(13),
                )
            }
        }
        out
    }

    // --- Planning, Disclosures, Rebalance Targets, Custom CSV Presets ---

    suspend fun upsertGoal(goal: GoalRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", goal.id)
            put("name", goal.name)
            put("category", goal.category)
            put("target_amount_minor", goal.targetAmountMinor)
            put("currency", goal.currency)
            put("target_date", goal.targetDate)
            put("linked_account_ids_json", goal.linkedAccountIdsJson)
            put("linked_group_id", goal.linkedGroupId)
            put("monthly_contribution_minor", goal.monthlyContributionMinor)
            put("expected_annual_return_bps", goal.expectedAnnualReturnBps)
            put("notes", goal.notes)
            put("archived", if (goal.archived) 1 else 0)
            put("created_at", goal.createdAt)
            put("updated_at", goal.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("goals", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listGoals(): List<GoalRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<GoalRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, name, category, target_amount_minor, currency, target_date, linked_account_ids_json, linked_group_id, monthly_contribution_minor, expected_annual_return_bps, notes, archived, created_at, updated_at FROM goals WHERE archived = 0 ORDER BY target_date ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += GoalRecord(
                    id = c.getString(0),
                    name = c.getString(1),
                    category = c.getString(2),
                    targetAmountMinor = c.getLong(3),
                    currency = c.getString(4),
                    targetDate = c.getString(5),
                    linkedAccountIdsJson = c.getString(6),
                    linkedGroupId = if (c.isNull(7)) null else c.getString(7),
                    monthlyContributionMinor = c.getLong(8),
                    expectedAnnualReturnBps = c.getInt(9),
                    notes = if (c.isNull(10)) null else c.getString(10),
                    archived = c.getInt(11) == 1,
                    createdAt = c.getString(12),
                    updatedAt = c.getString(13),
                )
            }
        }
        out
    }

    suspend fun upsertDcaPlan(plan: DcaPlanRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", plan.id)
            put("asset_id", plan.assetId)
            put("account_id", plan.accountId)
            put("amount_minor", plan.amountMinor)
            put("currency", plan.currency)
            put("frequency", plan.frequency.lowercase())
            put("day_of_period", plan.dayOfPeriod)
            put("next_run_date", plan.nextRunDate)
            put("active", if (plan.active) 1 else 0)
            put("auto_post_on_nav", if (plan.autoPostOnNav) 1 else 0)
            put("last_settled_nav_date", plan.lastSettledNavDate)
            put("note", plan.note)
            put("last_executed_at", plan.lastExecutedAt)
            put("created_at", plan.createdAt)
            put("updated_at", plan.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("dca_plans", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun deleteDcaPlan(planId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        dbHelper.writableDatabase.delete("dca_plans", "id = ?", arrayOf(planId))
        notifyChanged()
    }

    /**
     * Idempotently settles a single Auto-SIP candidate when a confirmed official NAV has arrived.
     * Guarded by both `dca_plans.last_settled_nav_date` AND `brokerOrderId = "autosip:<planId>:<navDate>"`
     * so re-running NEVER double-posts shares or cash!
     */
    suspend fun settleAutoSipCandidate(
        candidate: io.github.suirinx.gildstep.domain.analytics.AutoSipSettlementEngine.AutoSipSettlementCandidate,
    ): io.github.suirinx.gildstep.model.AutoSipSettlementReceipt? = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        if (candidate.alreadySettled) return@withContext null

        // Re-check persisted last_settled_nav_date inside IO to prevent concurrent double-settlement
        val latestPlans = listDcaPlans(includePaused = true)
        val persisted = latestPlans.firstOrNull { it.id == candidate.plan.id } ?: return@withContext null
        if (!persisted.active || !persisted.autoPostOnNav) return@withContext null
        if (persisted.lastSettledNavDate != null && persisted.lastSettledNavDate >= candidate.navDate) {
            return@withContext null
        }

        val orderKey = "autosip:${persisted.id}:${candidate.navDate}"
        val alreadyExists = dbHelper.readableDatabase.rawQuery(
            "SELECT id FROM ledger_events WHERE broker_order_id = ? AND materialized_status = 'active' LIMIT 1",
            arrayOf(orderKey),
        ).use { it.moveToFirst() }
        if (alreadyExists) return@withContext null

        val commit = writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = persisted.accountId,
                eventType = "BUY",
                businessDate = candidate.navDate,
                currency = persisted.currency,
                symbol = candidate.asset.symbol,
                market = candidate.asset.market,
                assetName = candidate.asset.name,
                assetType = candidate.asset.assetClass,
                quantityScaled = candidate.computedSharesScaled,
                unitPriceScaled = candidate.officialNavScaled,
                grossAmountMinor = persisted.amountMinor,
                feeMinor = 0L,
                taxMinor = 0L,
                source = "system",
                brokerOrderId = orderKey,
                note = "Auto-SIP ${candidate.navDate}",
                settleCashAutomatically = true,
            ),
        )

        val now = Instant.now().toString()
        upsertDcaPlan(
            persisted.copy(
                nextRunDate = candidate.nextRunDateAfterSettle,
                lastSettledNavDate = candidate.navDate,
                lastExecutedAt = now,
                updatedAt = now,
            ),
        )

        io.github.suirinx.gildstep.model.AutoSipSettlementReceipt(
            planId = persisted.id,
            assetId = persisted.assetId,
            symbol = candidate.asset.symbol,
            navDate = candidate.navDate,
            amountMinor = persisted.amountMinor,
            currency = persisted.currency,
            officialNavScaled = candidate.officialNavScaled,
            sharesScaled = candidate.computedSharesScaled,
            eventId = commit.eventId,
        )
    }

    suspend fun listDcaPlans(includePaused: Boolean = true): List<DcaPlanRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<DcaPlanRecord>()
        val whereClause = if (includePaused) "" else "WHERE active = 1 "
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, asset_id, account_id, amount_minor, currency, frequency, day_of_period, next_run_date, active, auto_post_on_nav, last_settled_nav_date, note, last_executed_at, created_at, updated_at FROM dca_plans ${whereClause}ORDER BY active DESC, next_run_date ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += DcaPlanRecord(
                    id = c.getString(0),
                    assetId = c.getString(1),
                    accountId = c.getString(2),
                    amountMinor = c.getLong(3),
                    currency = c.getString(4),
                    frequency = c.getString(5),
                    dayOfPeriod = c.getInt(6),
                    nextRunDate = c.getString(7),
                    active = c.getInt(8) == 1,
                    autoPostOnNav = c.getInt(9) == 1,
                    lastSettledNavDate = if (c.isNull(10)) null else c.getString(10),
                    note = if (c.isNull(11)) null else c.getString(11),
                    lastExecutedAt = if (c.isNull(12)) null else c.getString(12),
                    createdAt = c.getString(13),
                    updatedAt = c.getString(14),
                )
            }
        }
        out
    }

    suspend fun upsertObligation(ob: ObligationRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", ob.id)
            put("name", ob.name)
            put("kind", ob.kind)
            put("target_asset_id", ob.targetAssetId)
            put("linked_cash_account_id", ob.linkedCashAccountId)
            put("amount_minor", ob.amountMinor)
            put("currency", ob.currency)
            put("day_of_month", ob.dayOfMonth)
            put("repay_mode", ob.repayMode)
            put("active", if (ob.active) 1 else 0)
            put("created_at", ob.createdAt)
            put("updated_at", ob.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("obligations", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listObligations(includeInactive: Boolean = false): List<ObligationRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<ObligationRecord>()
        val whereClause = if (includeInactive) "" else "WHERE active = 1 "
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, name, kind, target_asset_id, linked_cash_account_id, amount_minor, currency, day_of_month, repay_mode, active, created_at, updated_at FROM obligations ${whereClause}ORDER BY active DESC, day_of_month ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += ObligationRecord(
                    id = c.getString(0),
                    name = c.getString(1),
                    kind = c.getString(2),
                    targetAssetId = if (c.isNull(3)) null else c.getString(3),
                    linkedCashAccountId = c.getString(4),
                    amountMinor = c.getLong(5),
                    currency = c.getString(6),
                    dayOfMonth = c.getInt(7),
                    repayMode = c.getString(8),
                    active = c.getInt(9) == 1,
                    createdAt = c.getString(10),
                    updatedAt = c.getString(11),
                )
            }
        }
        out
    }

    suspend fun setObligationActive(obligationId: String, active: Boolean) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("active", if (active) 1 else 0)
            put("updated_at", Instant.now().toString())
        }
        dbHelper.writableDatabase.update("obligations", cv, "id = ?", arrayOf(obligationId))
        notifyChanged()
    }

    suspend fun deleteObligation(obligationId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        db.transaction {
            db.execSQL(
                "UPDATE repayment_payments SET reverses_payment_id = NULL WHERE obligation_instance_id IN (SELECT id FROM obligation_instances WHERE obligation_id = ?)",
                arrayOf(obligationId),
            )
            db.execSQL(
                "DELETE FROM repayment_payments WHERE obligation_instance_id IN (SELECT id FROM obligation_instances WHERE obligation_id = ?)",
                arrayOf(obligationId),
            )
            db.delete("obligation_instances", "obligation_id = ?", arrayOf(obligationId))
            db.delete("obligations", "id = ?", arrayOf(obligationId))
        }
        notifyChanged()
    }

    suspend fun upsertFundDisclosure(rec: FundDisclosureRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", rec.id)
            put("instrument_id", rec.instrumentId)
            put("fund_symbol", rec.fundSymbol)
            put("fund_name", rec.fundName)
            put("report_period", rec.reportPeriod)
            put("disclosed_at", rec.disclosedAt)
            put("template_version", rec.templateVersion)
            put("weight_denominator", rec.weightDenominator)
            put("coverage_bps", rec.coverageBps)
            put("source_url", rec.sourceUrl)
            put("source_name", rec.sourceName)
            put("holdings_json", rec.holdingsJson)
            put("created_at", rec.createdAt)
            put("updated_at", rec.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("fund_disclosures", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun getLatestFundDisclosure(fundSymbol: String): FundDisclosureRecord? = withContext(Dispatchers.IO) {
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, instrument_id, fund_symbol, fund_name, report_period, disclosed_at, template_version, weight_denominator, coverage_bps, source_url, source_name, holdings_json, created_at, updated_at FROM fund_disclosures WHERE fund_symbol = ? ORDER BY report_period DESC LIMIT 1",
            arrayOf(fundSymbol),
        ).use { c ->
            if (!c.moveToFirst()) return@use null
            FundDisclosureRecord(
                id = c.getString(0),
                instrumentId = if (c.isNull(1)) null else c.getString(1),
                fundSymbol = c.getString(2),
                fundName = c.getString(3),
                reportPeriod = c.getString(4),
                disclosedAt = c.getString(5),
                templateVersion = c.getString(6),
                weightDenominator = c.getString(7),
                coverageBps = c.getInt(8),
                sourceUrl = if (c.isNull(9)) null else c.getString(9),
                sourceName = c.getString(10),
                holdingsJson = c.getString(11),
                createdAt = c.getString(12),
                updatedAt = c.getString(13),
            )
        }
    }

    suspend fun upsertRebalanceTarget(target: RebalanceTargetRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", target.id)
            put("group_scope_key", target.groupScopeKey)
            put("target_level", target.targetLevel)
            put("template_name", target.templateName)
            put("target_weights_json", target.targetWeightsJson)
            put("drift_threshold_bps", target.driftThresholdBps)
            put("min_trade_minor", target.minTradeMinor)
            put("updated_at", target.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("rebalance_targets", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listRebalanceTargets(): List<RebalanceTargetRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<RebalanceTargetRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, group_scope_key, target_level, template_name, target_weights_json, drift_threshold_bps, min_trade_minor, updated_at FROM rebalance_targets",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += RebalanceTargetRecord(
                    id = c.getString(0),
                    groupScopeKey = c.getString(1),
                    targetLevel = c.getString(2),
                    templateName = if (c.isNull(3)) null else c.getString(3),
                    targetWeightsJson = c.getString(4),
                    driftThresholdBps = c.getInt(5),
                    minTradeMinor = c.getLong(6),
                    updatedAt = c.getString(7),
                )
            }
        }
        out
    }

    suspend fun upsertWatchlistItem(item: WatchlistItemRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", item.id)
            put("instrument_id", item.instrumentId)
            put("market", item.market)
            put("symbol", item.symbol)
            put("name", item.name)
            put("currency", item.currency)
            put("quote_unit", item.quoteUnit)
            put("asset_class", item.assetClass)
            put("target_buy_price_scaled", item.targetBuyPriceScaled)
            put("thesis_note", item.thesisNote)
            put("is_deleted", if (item.isDeleted) 1 else 0)
            put("created_at", item.createdAt)
            put("updated_at", item.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("watchlist", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listWatchlist(): List<WatchlistItemRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<WatchlistItemRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, instrument_id, market, symbol, name, currency, quote_unit, asset_class, target_buy_price_scaled, thesis_note, is_deleted, created_at, updated_at FROM watchlist WHERE is_deleted = 0",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += WatchlistItemRecord(
                    id = c.getString(0),
                    instrumentId = if (c.isNull(1)) null else c.getString(1),
                    market = c.getString(2),
                    symbol = c.getString(3),
                    name = c.getString(4),
                    currency = c.getString(5),
                    quoteUnit = c.getString(6),
                    assetClass = c.getString(7),
                    targetBuyPriceScaled = if (c.isNull(8)) null else c.getLong(8),
                    thesisNote = if (c.isNull(9)) null else c.getString(9),
                    isDeleted = c.getInt(10) == 1,
                    createdAt = c.getString(11),
                    updatedAt = c.getString(12),
                )
            }
        }
        out
    }

    suspend fun upsertAlertRule(rule: AlertRuleRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", rule.id)
            put("name", rule.name)
            put("kind", rule.kind)
            put("asset_id", rule.assetId)
            put("instrument_id", rule.instrumentId)
            put("account_id", rule.accountId)
            put("threshold_value", rule.thresholdValue)
            put("cooldown_minutes", rule.cooldownMinutes)
            put("enabled", if (rule.enabled) 1 else 0)
            put("created_at", rule.createdAt)
            put("updated_at", rule.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("alert_rules", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listAlertRules(instrumentId: String? = null): List<AlertRuleRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<AlertRuleRecord>()
        val sql = if (instrumentId != null) {
            "SELECT id, name, kind, asset_id, instrument_id, account_id, threshold_value, cooldown_minutes, enabled, created_at, updated_at FROM alert_rules WHERE instrument_id = ?"
        } else {
            "SELECT id, name, kind, asset_id, instrument_id, account_id, threshold_value, cooldown_minutes, enabled, created_at, updated_at FROM alert_rules"
        }
        val args = if (instrumentId != null) arrayOf(instrumentId) else null
        dbHelper.readableDatabase.rawQuery(sql, args).use { c ->
            while (c.moveToNext()) {
                out += AlertRuleRecord(
                    id = c.getString(0),
                    name = c.getString(1),
                    kind = c.getString(2),
                    assetId = if (c.isNull(3)) null else c.getString(3),
                    instrumentId = if (c.isNull(4)) null else c.getString(4),
                    accountId = if (c.isNull(5)) null else c.getString(5),
                    thresholdValue = c.getLong(6),
                    cooldownMinutes = c.getInt(7),
                    enabled = c.getInt(8) == 1,
                    createdAt = c.getString(9),
                    updatedAt = c.getString(10),
                )
            }
        }
        out
    }

    suspend fun upsertCustomCsvPreset(preset: CsvImportPresetRecord) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", preset.id)
            put("name", preset.name)
            put("broker_code", preset.brokerCode)
            put("delimiter", preset.delimiter)
            put("encoding", preset.encoding)
            put("header_row_index", preset.headerRowIndex)
            put("column_mapping_json", preset.columnMappingJson)
            put("default_market", preset.defaultMarket)
            put("default_currency", preset.defaultCurrency)
            put("date_format", preset.dateFormat)
            put("is_builtin", if (preset.isBuiltin) 1 else 0)
            put("archived", if (preset.archived) 1 else 0)
            put("created_at", preset.createdAt)
            put("updated_at", preset.updatedAt)
        }
        dbHelper.writableDatabase.insertWithOnConflict("csv_import_presets", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listCustomCsvPresets(): List<CsvImportPresetRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<CsvImportPresetRecord>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT id, name, broker_code, delimiter, encoding, header_row_index, column_mapping_json, default_market, default_currency, date_format, is_builtin, archived, created_at, updated_at FROM csv_import_presets WHERE archived = 0",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += CsvImportPresetRecord(
                    id = c.getString(0),
                    name = c.getString(1),
                    brokerCode = if (c.isNull(2)) null else c.getString(2),
                    delimiter = c.getString(3),
                    encoding = c.getString(4),
                    headerRowIndex = c.getInt(5),
                    columnMappingJson = c.getString(6),
                    defaultMarket = if (c.isNull(7)) null else c.getString(7),
                    defaultCurrency = if (c.isNull(8)) null else c.getString(8),
                    dateFormat = c.getString(9),
                    isBuiltin = c.getInt(10) == 1,
                    archived = c.getInt(11) == 1,
                    createdAt = c.getString(12),
                    updatedAt = c.getString(13),
                )
            }
        }
        out
    }

    suspend fun recordImportBatch(
        fileSha256: String,
        presetId: String?,
        rowCount: Int,
        importedCount: Int,
        skippedDuplicateCount: Int,
        rowHashesJson: String,
    ) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cv = ContentValues().apply {
            put("id", "imp-${UUID.randomUUID().toString().take(12)}")
            put("file_sha256", fileSha256)
            put("preset_id", presetId)
            put("row_count", rowCount)
            put("imported_count", importedCount)
            put("skipped_duplicate_count", skippedDuplicateCount)
            put("row_hashes_json", rowHashesJson)
            put("imported_at", Instant.now().toString())
        }
        dbHelper.writableDatabase.insertOrThrow("import_batches", null, cv)
    }

    suspend fun hasImportBatchFileSha(fileSha256: String): Boolean = withContext(Dispatchers.IO) {
        dbHelper.readableDatabase.rawQuery(
            "SELECT 1 FROM import_batches WHERE file_sha256 = ? LIMIT 1",
            arrayOf(fileSha256),
        ).use { c -> c.moveToFirst() }
    }

    suspend fun listActiveEventFingerprints(): Set<String> = withContext(Dispatchers.IO) {
        val out = hashSetOf<String>()
        dbHelper.readableDatabase.rawQuery(
            "SELECT content_fingerprint FROM ledger_events WHERE materialized_status = 'active'",
            null,
        ).use { c ->
            while (c.moveToNext()) out += c.getString(0)
        }
        out
    }

    // --- Rebuildable Market Cache DB (gildstep_market_cache.db) ---

    suspend fun upsertQuoteSnapshot(quote: QuoteSnapshotRecord) = withContext(Dispatchers.IO) {
        val cv = ContentValues().apply {
            put("instrument_id", quote.instrumentId)
            put("source", quote.source)
            put("original_symbol", quote.originalSymbol)
            put("market", quote.market)
            put("currency", quote.currency)
            put("price_unit", quote.priceUnit)
            put("price_scaled", quote.priceScaled)
            put("prev_close_scaled", quote.prevCloseScaled)
            put("change_bps", quote.changeBps)
            put("price_type", quote.priceType)
            put("market_trade_date", quote.marketTradeDate)
            put("observed_at", quote.observedAt)
            put("first_available_at", quote.firstAvailableAt)
            put("fetched_at", quote.fetchedAt)
            put("quality", quote.quality)
        }
        marketCacheDbHelper.writableDatabase.insertWithOnConflict("quote_snapshots", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listQuoteSnapshots(): Map<String, QuoteSnapshotRecord> = withContext(Dispatchers.IO) {
        val out = linkedMapOf<String, QuoteSnapshotRecord>()
        marketCacheDbHelper.readableDatabase.rawQuery(
            "SELECT instrument_id, source, original_symbol, market, currency, price_unit, price_scaled, prev_close_scaled, change_bps, price_type, market_trade_date, observed_at, first_available_at, fetched_at, quality FROM quote_snapshots",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val rec = QuoteSnapshotRecord(
                    instrumentId = c.getString(0),
                    source = c.getString(1),
                    originalSymbol = c.getString(2),
                    market = c.getString(3),
                    currency = c.getString(4),
                    priceUnit = c.getString(5),
                    priceScaled = c.getLong(6),
                    prevCloseScaled = if (c.isNull(7)) null else c.getLong(7),
                    changeBps = if (c.isNull(8)) null else c.getInt(8),
                    priceType = c.getString(9),
                    marketTradeDate = c.getString(10),
                    observedAt = c.getString(11),
                    firstAvailableAt = c.getString(12),
                    fetchedAt = c.getString(13),
                    quality = c.getString(14),
                )
                out[rec.instrumentId] = rec
            }
        }
        out
    }

    suspend fun upsertFxSnapshot(fx: FxSnapshotRecord) = withContext(Dispatchers.IO) {
        val cv = ContentValues().apply {
            put("pair", fx.pair)
            put("from_currency", fx.fromCurrency)
            put("to_currency", fx.toCurrency)
            put("rate_micros", fx.rateMicros)
            put("source", fx.source)
            put("is_cnh_offshore", if (fx.isCnhOffshore) 1 else 0)
            put("reference_type", fx.referenceType)
            put("observed_at", fx.observedAt)
            put("first_available_at", fx.firstAvailableAt)
            put("fetched_at", fx.fetchedAt)
            put("quality", fx.quality)
        }
        marketCacheDbHelper.writableDatabase.insertWithOnConflict("fx_snapshots", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listFxSnapshots(): Map<String, FxSnapshotRecord> = withContext(Dispatchers.IO) {
        val out = linkedMapOf<String, FxSnapshotRecord>()
        marketCacheDbHelper.readableDatabase.rawQuery(
            "SELECT pair, from_currency, to_currency, rate_micros, source, is_cnh_offshore, reference_type, observed_at, first_available_at, fetched_at, quality FROM fx_snapshots",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val rec = FxSnapshotRecord(
                    pair = c.getString(0),
                    fromCurrency = c.getString(1),
                    toCurrency = c.getString(2),
                    rateMicros = c.getLong(3),
                    source = c.getString(4),
                    isCnhOffshore = c.getInt(5) == 1,
                    referenceType = c.getString(6),
                    observedAt = c.getString(7),
                    firstAvailableAt = c.getString(8),
                    fetchedAt = c.getString(9),
                    quality = c.getString(10),
                )
                out[rec.pair] = rec
            }
        }
        out
    }

    suspend fun listQuoteHistory(): Map<String, List<QuoteHistoryRecord>> = withContext(Dispatchers.IO) {
        val out = linkedMapOf<String, MutableList<QuoteHistoryRecord>>()
        marketCacheDbHelper.readableDatabase.rawQuery(
            "SELECT id, instrument_id, market_trade_date, observed_at, first_available_at, price_scaled, prev_close_scaled, currency, price_unit, price_type, source FROM quote_history ORDER BY market_trade_date ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val rec = QuoteHistoryRecord(
                    id = c.getString(0),
                    instrumentId = c.getString(1),
                    marketTradeDate = c.getString(2),
                    observedAt = c.getString(3),
                    firstAvailableAt = c.getString(4),
                    priceScaled = c.getLong(5),
                    prevCloseScaled = if (c.isNull(6)) null else c.getLong(6),
                    currency = c.getString(7),
                    priceUnit = c.getString(8),
                    priceType = c.getString(9),
                    source = c.getString(10),
                )
                out.getOrPut(rec.instrumentId) { mutableListOf() }.add(rec)
            }
        }
        out
    }

    suspend fun upsertFxHistory(record: io.github.suirinx.gildstep.model.FxHistoryRecord) = withContext(Dispatchers.IO) {
        val cv = ContentValues().apply {
            put("pair", record.pair)
            put("rate_date", record.rateDate)
            put("rate_micros", record.rateMicros)
            put("source", record.source)
            put("is_cnh_offshore", if (record.isCnhOffshore) 1 else 0)
            put("observed_at", record.observedAt)
            put("first_available_at", record.firstAvailableAt)
            put("is_manual", if (record.isManual) 1 else 0)
        }
        marketCacheDbHelper.writableDatabase.insertWithOnConflict("fx_history", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    suspend fun listFxHistory(): Map<String, List<io.github.suirinx.gildstep.model.FxHistoryRecord>> = withContext(Dispatchers.IO) {
        val out = linkedMapOf<String, MutableList<io.github.suirinx.gildstep.model.FxHistoryRecord>>()
        marketCacheDbHelper.readableDatabase.rawQuery(
            "SELECT pair, rate_date, rate_micros, source, is_cnh_offshore, observed_at, first_available_at, is_manual FROM fx_history ORDER BY rate_date ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val rec = io.github.suirinx.gildstep.model.FxHistoryRecord(
                    pair = c.getString(0),
                    rateDate = c.getString(1),
                    rateMicros = c.getLong(2),
                    source = c.getString(3),
                    isCnhOffshore = c.getInt(4) == 1,
                    observedAt = c.getString(5),
                    firstAvailableAt = c.getString(6),
                    isManual = c.getInt(7) == 1,
                )
                out.getOrPut(rec.pair.uppercase()) { mutableListOf() }.add(rec)
            }
        }
        out
    }

    private fun readActorHeadInTx(db: SQLiteDatabase, actorId: String, actorEpoch: Int): Pair<Long, String> {
        db.rawQuery(
            "SELECT actor_seq, operation_hash FROM ledger_operations WHERE actor_id = ? AND actor_epoch = ? ORDER BY actor_seq DESC LIMIT 1",
            arrayOf(actorId, actorEpoch.toString()),
        ).use { c ->
            return if (c.moveToFirst()) {
                c.getLong(0) to c.getString(1)
            } else {
                0L to "0".repeat(64)
            }
        }
    }

    private fun getOrCreateMeta(db: SQLiteDatabase, key: String, now: String, creator: () -> String): String {
        db.rawQuery("SELECT value_json FROM app_meta WHERE key = ?", arrayOf(key)).use { c ->
            if (c.moveToFirst()) return c.getString(0).trim('"')
        }
        val created = creator()
        val cv = ContentValues().apply {
            put("key", key)
            put("value_json", "\"$created\"")
            put("updated_at", now)
        }
        db.insertWithOnConflict("app_meta", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        return created
    }

    private fun computeCashDeltaAndRole(
        opType: String,
        grossMinor: Long,
        feeMinor: Long,
        taxMinor: Long,
        settleCash: Boolean,
    ): Pair<Long, String>? = when (opType) {
        "BUY", "FUND_SUBSCRIBE_PENDING" -> if (settleCash) (-(grossMinor + feeMinor + taxMinor)) to "trade_settlement" else null
        "SELL", "REDEMPTION" -> if (settleCash) (grossMinor - feeMinor - taxMinor) to "trade_settlement" else null
        "DIVIDEND", "INTEREST" -> (grossMinor - feeMinor - taxMinor) to "dividend"
        "FEE", "DIVIDEND_TAX_ADJUSTMENT" -> (-(grossMinor + feeMinor + taxMinor)) to "fee_tax"
        "DEPOSIT" -> kotlin.math.abs(grossMinor) to "deposit_withdraw"
        "WITHDRAW" -> -kotlin.math.abs(grossMinor) to "deposit_withdraw"
        "CONTRIBUTION" -> kotlin.math.abs(grossMinor) to "contribution_redemption"
        "REPAYMENT" -> -kotlin.math.abs(grossMinor) to "repayment"
        // Retired v1.3.0 op types: replay-only so historical operation logs keep projecting identical balances.
        "CREDIT_CARD_SPEND" -> -kotlin.math.abs(grossMinor) to "reconcile_adj"
        "CREDIT_CARD_REPAY" -> kotlin.math.abs(grossMinor) to "repayment"
        "ADJUSTMENT" -> if (grossMinor != 0L) grossMinor to "reconcile_adj" else null
        "TRANSFER_INTERNAL" -> (grossMinor - feeMinor) to "internal_transfer"
        else -> null
    }

    private fun mapToLedgerEventType(opType: String): String = when (opType) {
        "OPENING_SNAPSHOT" -> "HOLDINGS_SNAPSHOT"
        // Retired v1.3.0 op types (replay-only).
        "CREDIT_CARD_SPEND" -> "ADJUSTMENT"
        "CREDIT_CARD_REPAY" -> "REPAYMENT"
        "CALIBRATE_SHARES" -> "CALIBRATION"
        else -> opType
    }

    private fun buildCanonicalOpPayload(
        accountId: String,
        accountName: String,
        opType: String,
        businessDate: String,
        currency: String,
        instrumentKey: String?,
        instrumentId: String?,
        symbol: String?,
        market: String?,
        assetName: String?,
        quantityScaled: Long,
        unitPriceScaled: Long,
        grossAmountMinor: Long,
        feeMinor: Long,
        taxMinor: Long,
        txFxRateMicros: Long,
        txBaseCurrency: String? = null,
        settleCashAutomatically: Boolean,
        note: String?,
        pendingConfirmation: Boolean = false,
        cutoffWindow: String? = null,
        institutionCode: String? = null,
        externalAccountRef: String? = null,
        brokerOrderId: String? = null,
        brokerAliases: List<String> = emptyList(),
        brokerImportChannel: String? = null,
    ): String {
        val fields = linkedMapOf(
            "accountId" to escapeJson(accountId),
            "accountName" to escapeJson(accountName),
            "assetName" to if (assetName != null) escapeJson(assetName) else "null",
            "businessDate" to escapeJson(businessDate),
            "currency" to escapeJson(currency),
            "fee" to escapeJson(MoneyMath.formatCanonicalMinor(feeMinor, currency)),
            "grossAmount" to escapeJson(MoneyMath.formatCanonicalMinor(grossAmountMinor, currency)),
            "instrumentId" to if (instrumentId != null) escapeJson(instrumentId) else "null",
            "instrumentIdentityKey" to if (instrumentKey != null) escapeJson(instrumentKey) else "null",
            "market" to if (market != null) escapeJson(market) else "null",
            "note" to if (note != null) escapeJson(note) else "null",
            "opType" to escapeJson(opType),
            "quantity" to escapeJson(MoneyMath.formatCanonicalQty(quantityScaled)),
            "settleCashAutomatically" to if (settleCashAutomatically) "true" else "false",
            "symbol" to if (symbol != null) escapeJson(symbol) else "null",
            "tax" to escapeJson(MoneyMath.formatCanonicalMinor(taxMinor, currency)),
            "txFxRate" to escapeJson(MoneyMath.formatCanonicalFx(txFxRateMicros)),
            "unitPrice" to escapeJson(MoneyMath.formatCanonicalPrice(unitPriceScaled)),
        )
        if (!txBaseCurrency.isNullOrBlank()) {
            fields["txBaseCurrency"] = escapeJson(txBaseCurrency.trim().uppercase())
        }
        if (pendingConfirmation) {
            fields["pendingConfirmation"] = "true"
        }
        if (!cutoffWindow.isNullOrBlank()) {
            fields["cutoffWindow"] = escapeJson(cutoffWindow)
        }
        // P1 #11: Include exact camelCase broker identity fields matching Desktop MergeEngine.ts:251
        if (!institutionCode.isNullOrBlank()) {
            fields["institutionCode"] = escapeJson(institutionCode.trim())
        }
        if (!externalAccountRef.isNullOrBlank()) {
            fields["externalAccountRef"] = escapeJson(externalAccountRef.trim())
        }
        if (!brokerOrderId.isNullOrBlank()) {
            fields["brokerOrderId"] = escapeJson(brokerOrderId.trim())
        }
        if (brokerImportChannel != null) fields["brokerImportChannel"] = escapeJson(brokerImportChannel)
        val cleanAliases = brokerAliases.map { it.trim() }.filter { it.isNotEmpty() }.distinct().sorted()
        if (cleanAliases.isNotEmpty()) {
            fields["brokerAliases"] = cleanAliases.joinToString(prefix = "[", postfix = "]") { escapeJson(it) }
        }
        return fields.entries.sortedBy { it.key }.joinToString(prefix = "{", postfix = "}") { (k, v) ->
            "\"$k\":$v"
        }
    }

    private fun inferMarketFromSymbol(symbol: String): String {
        val s = symbol.trim().uppercase()
        return when {
            Regex("^(?:51|52|56|58|15|16)\\d{4}(?:\\.(?:SH|SZ|SS))?$").matches(s) -> "CN_ETF"
            Regex("^(?:60|68|00|30|920|83|87|43)\\d{3,4}(?:\\.(?:SH|SZ|SS|BJ))?$").matches(s) -> "CN_A"
            s.endsWith(".SH") || s.endsWith(".SZ") || s.endsWith(".SS") || s.endsWith(".BJ") -> "CN_A"
            Regex("^0\\d{4}$").matches(s) || s.endsWith(".HK") -> "HK"
            s.endsWith(".T") || s.endsWith(".JP") -> "JP"
            s.endsWith(".KS") || s.endsWith(".KQ") -> "KR"
            s.contains("AU99") -> "GOLD_CN"
            s.startsWith("XAU") -> "GOLD_INTL"
            else -> "US"
        }
    }

    // =========================================================================
    // v1.4.0: AI Weekly Briefs, Strategy Tags / Goal Buckets, Deep Analytics History
    // =========================================================================

    private fun upsertAiWeeklyBriefInTx(db: SQLiteDatabase, brief: AiWeeklyBriefEnvelope, now: String) {
        val cv = ContentValues().apply {
            put("brief_id", brief.briefId)
            put("schema_version", brief.schemaVersion)
            put("generated_at", brief.generatedAt)
            put("locale", brief.locale)
            put("source_device", AiWeeklyBriefValidator.sanitizePlainText(brief.sourceDevice, AiWeeklyBriefEnvelope.MAX_SOURCE_DEVICE_CHARS))
            put("period_label", brief.periodLabel)
            put("audit_issue_count", brief.auditIssueCount.coerceAtLeast(0))
            put("rebalance_drift_max_bps", brief.rebalanceDriftMaxBps.coerceAtLeast(0))
            put("upcoming_earnings_count", brief.upcomingEarningsCount.coerceAtLeast(0))
            put("headline", AiWeeklyBriefValidator.sanitizePlainText(brief.headline, AiWeeklyBriefEnvelope.MAX_HEADLINE_CHARS))
            put("envelope_json", AiWeeklyBriefValidator.encodeEnvelopeJson(brief))
            put("updated_at", now)
        }
        db.insertWithOnConflict("ai_weekly_briefs", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    suspend fun upsertAiWeeklyBrief(brief: AiWeeklyBriefEnvelope) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val now = Instant.now().toString()
        dbHelper.writableDatabase.transaction {
            upsertAiWeeklyBriefInTx(this, brief, now)
        }
        notifyChanged()
    }

    suspend fun listAiWeeklyBriefs(limit: Int = 20): List<AiWeeklyBriefEnvelope> = withContext(Dispatchers.IO) {
        val out = mutableListOf<AiWeeklyBriefEnvelope>()
        runCatching {
            dbHelper.readableDatabase.rawQuery(
                "SELECT envelope_json FROM ai_weekly_briefs ORDER BY generated_at DESC LIMIT ?",
                arrayOf(limit.coerceIn(1, 100).toString()),
            ).use { c ->
                while (c.moveToNext()) {
                    AiWeeklyBriefValidator.decodeEnvelopeJson(c.getString(0))?.let { out += it }
                }
            }
        }
        out
    }

    suspend fun getLatestAiWeeklyBrief(preferredLocale: String? = null): AiWeeklyBriefEnvelope? = withContext(Dispatchers.IO) {
        val all = listAiWeeklyBriefs(limit = 20)
        if (all.isEmpty()) return@withContext null
        if (!preferredLocale.isNullOrBlank()) {
            all.firstOrNull { it.locale.equals(preferredLocale, ignoreCase = true) }?.let { return@withContext it }
        }
        all.first()
    }

    data class StrategyTagRecord(
        val id: String,
        val name: String,
        val color: String,
    )

    suspend fun listStrategyTags(): List<StrategyTagRecord> = withContext(Dispatchers.IO) {
        val out = mutableListOf<StrategyTagRecord>()
        runCatching {
            dbHelper.readableDatabase.rawQuery(
                "SELECT id, name, color FROM tags WHERE is_deleted = 0 ORDER BY name ASC",
                null,
            ).use { c ->
                while (c.moveToNext()) {
                    out += StrategyTagRecord(c.getString(0), c.getString(1), c.getString(2))
                }
            }
        }
        out
    }

    suspend fun createStrategyTag(name: String, color: String = "#1D7A5F"): StrategyTagRecord = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val cleanName = name.trim().take(40)
        require(cleanName.isNotEmpty()) { "TAG_NAME_REQUIRED" }
        val cleanColor = color.trim().takeIf { Regex("^#[0-9A-Fa-f]{6}$").matches(it) } ?: "#1D7A5F"
        val now = Instant.now().toString()
        val db = dbHelper.writableDatabase
        var result: StrategyTagRecord? = null
        db.transaction {
            db.rawQuery("SELECT id, color FROM tags WHERE name = ?", arrayOf(cleanName)).use { c ->
                if (c.moveToFirst()) {
                    val existingId = c.getString(0)
                    val cv = ContentValues().apply {
                        put("color", cleanColor)
                        put("is_deleted", 0)
                        put("updated_at", now)
                    }
                    db.update("tags", cv, "id = ?", arrayOf(existingId))
                    result = StrategyTagRecord(existingId, cleanName, cleanColor)
                }
            }
            if (result == null) {
                val id = "tag-${UUID.randomUUID().toString().take(12)}"
                val cv = ContentValues().apply {
                    put("id", id)
                    put("name", cleanName)
                    put("color", cleanColor)
                    put("is_deleted", 0)
                    put("created_at", now)
                    put("updated_at", now)
                }
                db.insertOrThrow("tags", null, cv)
                result = StrategyTagRecord(id, cleanName, cleanColor)
            }
        }
        notifyChanged()
        result!!
    }

    suspend fun deleteStrategyTag(tagId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val now = Instant.now().toString()
        dbHelper.writableDatabase.transaction {
            val cv = ContentValues().apply {
                put("is_deleted", 1)
                put("updated_at", now)
            }
            update("tags", cv, "id = ?", arrayOf(tagId))
            delete("entity_tags", "tag_id = ?", arrayOf(tagId))
        }
        notifyChanged()
    }

    suspend fun assignStrategyTagToAsset(assetId: String, tagId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val addOpId = "local-tag-${UUID.randomUUID().toString().take(12)}"
        dbHelper.writableDatabase.transaction {
            val exists = rawQuery(
                "SELECT 1 FROM entity_tags WHERE entity_type = 'asset' AND entity_id = ? AND tag_id = ? AND remove_op_id IS NULL LIMIT 1",
                arrayOf(assetId, tagId),
            ).use { it.moveToFirst() }
            if (!exists) {
                val cv = ContentValues().apply {
                    put("entity_type", "asset")
                    put("entity_id", assetId)
                    put("tag_id", tagId)
                    put("add_op_id", addOpId)
                }
                insertWithOnConflict("entity_tags", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
            }
        }
        notifyChanged()
    }

    suspend fun removeStrategyTagFromAsset(assetId: String, tagId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        dbHelper.writableDatabase.transaction {
            delete(
                "entity_tags",
                "entity_type = 'asset' AND entity_id = ? AND tag_id = ?",
                arrayOf(assetId, tagId),
            )
        }
        notifyChanged()
    }

    suspend fun listAssetStrategyTagAssignments(): Map<String, List<StrategyTagRecord>> = withContext(Dispatchers.IO) {
        val map = linkedMapOf<String, MutableList<StrategyTagRecord>>()
        runCatching {
            dbHelper.readableDatabase.rawQuery(
                """
                SELECT DISTINCT et.entity_id, t.id, t.name, t.color
                FROM entity_tags et
                JOIN tags t ON t.id = et.tag_id
                WHERE et.entity_type = 'asset' AND et.remove_op_id IS NULL AND t.is_deleted = 0
                ORDER BY t.name ASC
                """.trimIndent(),
                null,
            ).use { c ->
                while (c.moveToNext()) {
                    val assetId = c.getString(0)
                    val tag = StrategyTagRecord(c.getString(1), c.getString(2), c.getString(3))
                    map.getOrPut(assetId) { mutableListOf() }.add(tag)
                }
            }
        }
        map
    }

    suspend fun listValuationSnapshots(
        scope: String = "investment",
        baseCurrency: String = "CNY",
    ): List<DailyValuationPoint> = withContext(Dispatchers.IO) {
        val out = mutableListOf<DailyValuationPoint>()
        runCatching {
            marketCacheDbHelper.readableDatabase.rawQuery(
                """
                SELECT snapshot_date, net_worth_minor, bod_external_cashflow_minor, valuation_audit_json
                FROM valuation_snapshots
                WHERE scope = ? AND base_currency = ? AND group_scope_key = 'ALL'
                ORDER BY snapshot_date ASC
                """.trimIndent(),
                arrayOf(scope, baseCurrency.uppercase()),
            ).use { c ->
                while (c.moveToNext()) {
                    out += DailyValuationPoint(
                        date = c.getString(0),
                        closingNetWorthMinor = c.getLong(1),
                        bodExternalCashflowMinor = c.getLong(2),
                        valuationAuditIssue = if (c.isNull(3)) null else c.getString(3)?.takeIf { it.isNotBlank() },
                    )
                }
            }
        }
        out
    }

    suspend fun listBenchmarkSeries(benchmarkSymbol: String): List<BenchmarkSeriesPoint> = withContext(Dispatchers.IO) {
        val out = mutableListOf<BenchmarkSeriesPoint>()
        runCatching {
            marketCacheDbHelper.readableDatabase.rawQuery(
                """
                SELECT bp.point_date, bp.value_scaled
                FROM benchmark_points bp
                JOIN benchmark_definitions bd ON bd.id = bp.benchmark_id
                WHERE bd.symbol = ? OR bd.code = ?
                ORDER BY bp.point_date ASC
                """.trimIndent(),
                arrayOf(benchmarkSymbol, benchmarkSymbol),
            ).use { c ->
                while (c.moveToNext()) {
                    out += BenchmarkSeriesPoint(
                        date = c.getString(0),
                        closeScaled = c.getLong(1),
                    )
                }
            }
        }
        out
    }

    data class IncomeAnnouncementRow(
        val id: String,
        val assetId: String,
        val payDate: String,
        val perUnitGrossScaled: Long?,
        val estimatedTotalGrossMinor: Long,
        val currency: String,
        val isSpecial: Boolean,
        val source: String,
    )

    suspend fun listIncomeAnnouncements(): List<IncomeAnnouncementRow> = withContext(Dispatchers.IO) {
        val out = mutableListOf<IncomeAnnouncementRow>()
        runCatching {
            dbHelper.readableDatabase.rawQuery(
                """
                SELECT id, asset_id, pay_date, per_unit_gross_scaled, estimated_total_gross_minor, currency, is_special, source
                FROM income_announcements
                WHERE kind = 'dividend'
                ORDER BY pay_date ASC
                """.trimIndent(),
                null,
            ).use { c ->
                while (c.moveToNext()) {
                    out += IncomeAnnouncementRow(
                        id = c.getString(0),
                        assetId = c.getString(1),
                        payDate = c.getString(2),
                        perUnitGrossScaled = if (c.isNull(3)) null else c.getLong(3),
                        estimatedTotalGrossMinor = c.getLong(4),
                        currency = c.getString(5),
                        isSpecial = c.getInt(6) == 1,
                        source = c.getString(7),
                    )
                }
            }
        }
        out
    }

    suspend fun listDividendTaxRules(): Map<String, Int> = withContext(Dispatchers.IO) {
        val out = linkedMapOf<String, Int>()
        runCatching {
            dbHelper.readableDatabase.rawQuery(
                "SELECT scope_kind, scope_key, withholding_bps FROM dividend_tax_rules",
                null,
            ).use { c ->
                while (c.moveToNext()) {
                    out["${c.getString(0)}:${c.getString(1).uppercase()}"] = c.getInt(2)
                }
            }
        }
        out
    }

    suspend fun upsertDividendTaxRule(scopeKind: String, scopeKey: String, withholdingBps: Int) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val now = Instant.now().toString()
        val id = "dtax-${scopeKind.lowercase()}-${scopeKey.uppercase()}"
        val cv = ContentValues().apply {
            put("id", id)
            put("scope_kind", scopeKind)
            put("scope_key", scopeKey.uppercase())
            put("withholding_bps", withholdingBps.coerceIn(0, 10_000))
            put("updated_at", now)
        }
        dbHelper.writableDatabase.insertWithOnConflict("dividend_tax_rules", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        notifyChanged()
    }

    companion object {
        private const val MAX_FALLBACK_KEY_MANAGERS = 8
        private val KNOWN_ALIAS_NAMESPACES = listOf("exec:", "trade:", "tx:", "act:", "id:")
        private val SYNTHETIC_BROKER_ID_PREFIXES = listOf(
            "synthetic:",
            "manual-fill:",
            "schwab-agg:",
            "schwab-api-",
            "schwab-tx-",
            "flex-cash-row-",
            "ibkr-cash-",
            "ibkr-trade-",
            "ibkr-ord-",
            "snap:",
        )
        private val POSITION_OP_TYPES = setOf(
            "BUY", "SELL", "DIVIDEND", "INTEREST", "DRIP", "SPLIT", "CORPORATE_ACTION",
            "OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT", "LEGACY_MATCHED",
            "TRANSFER_INTERNAL", "TRANSFER_EXTERNAL", "FUND_SUBSCRIBE_PENDING", "FUND_SUBSCRIBE_CONFIRM",
            "REDEMPTION", "CALIBRATION", "CALIBRATE_SHARES",
        )

        private val MATERIALIZABLE_ECONOMIC_OP_TYPES = setOf(
            "BUY", "SELL", "DIVIDEND", "INTEREST", "DIVIDEND_TAX_ADJUSTMENT", "DRIP", "FEE",
            "SPLIT", "CORPORATE_ACTION", "TRANSFER_INTERNAL", "TRANSFER_EXTERNAL",
            "OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT", "LEGACY_MATCHED",
            "DEPOSIT", "WITHDRAW", "CONTRIBUTION", "REDEMPTION", "VALUATION",
            "FUND_SUBSCRIBE_PENDING", "FUND_SUBSCRIBE_CONFIRM", "REPAYMENT",
            "CREDIT_CARD_SPEND", "CREDIT_CARD_REPAY", "CALIBRATION", "CALIBRATE_SHARES",
            "ADJUSTMENT", "REVERSAL",
        )

        private val RNG = SecureRandom()

        fun buildContentFingerprint(
            accountId: String,
            businessDate: String,
            eventType: String,
            symbol: String,
            quantityScaled: Long,
            unitPriceScaled: Long,
            grossAmountMinor: Long,
            currency: String,
            feeMinor: Long = 0L,
            taxMinor: Long = 0L,
        ): String = listOf(
            "fp",
            accountId.trim(),
            businessDate,
            eventType,
            symbol.trim().uppercase(),
            quantityScaled.toString(),
            unitPriceScaled.toString(),
            grossAmountMinor.toString(),
            currency.uppercase(),
            feeMinor.toString(),
            taxMinor.toString(),
        ).joinToString("|")

        private fun randomHex(numBytes: Int): String {
            val buf = ByteArray(numBytes)
            RNG.nextBytes(buf)
            return buf.joinToString("") { "%02x".format(it) }
        }

        private fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

        private fun escapeJson(raw: String): String = buildString(raw.length + 2) {
            append('"')
            for (ch in raw) {
                when (ch) {
                    '"' -> append("\\\"")
                    '\\' -> append("\\\\")
                    '\n' -> append("\\n")
                    '\r' -> append("\\r")
                    '\t' -> append("\\t")
                    else -> append(ch)
                }
            }
            append('"')
        }
    }
}
