package io.github.suirinx.gildstep.data.repositories

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.AutoBackupTrigger
import io.github.suirinx.gildstep.model.InstrumentRecord
import io.github.suirinx.gildstep.model.PortfolioGroupRecord
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

data class AccountLinkedCounts(
    val assetCount: Int,
    val eventCount: Int,
    val cashEntryCount: Int,
)

/**
 * Typed repository for `portfolio_groups`, `accounts` (with persisted `default_tracking_mode`),
 * `instruments` (8-field canonical identity), and `assets`.
 *
 * Zero demo accounts or fake holdings are ever seeded.
 */
class AccountRepository(
    private val dbHelper: GildstepLedgerDbHelper,
    private val recoveryGuard: CorruptionRecoveryGuard,
    private val onMutated: () -> Unit = {},
    private val onAccountSyncOp: ((opType: String, account: AccountRecord) -> Unit)? = null,
) {
    private val json = Json { encodeDefaults = true }
    private val stringMapSer = MapSerializer(String.serializer(), String.serializer())

    /**
     * Ensures structural portfolio groups (`investment` and `net_worth_only`) exist
     * when a user initializes a new empty ledger (contains ZERO fake accounts or balances).
     */
    suspend fun ensureDefaultGroups(): List<PortfolioGroupRecord> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        db.beginTransaction()
        try {
            ensureDefaultGroupsInTx(db, now)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        listGroups()
    }

    internal fun ensureDefaultGroupsInTx(db: SQLiteDatabase, now: String) {
        insertGroupIfAbsent(
            db = db,
            id = DEFAULT_INVESTMENT_GROUP_ID,
            name = "投资资产",
            scope = "investment",
            color = "#D6B872",
            sortOrder = 0,
            isDefault = true,
            now = now,
        )
        insertGroupIfAbsent(
            db = db,
            id = DEFAULT_NET_WORTH_GROUP_ID,
            name = "生活与负债",
            scope = "net_worth_only",
            color = "#75B89A",
            sortOrder = 1,
            isDefault = false,
            now = now,
        )
    }

    suspend fun listGroups(): List<PortfolioGroupRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val out = mutableListOf<PortfolioGroupRecord>()
        db.rawQuery(
            "SELECT id, name, scope, color, sort_order, is_default, created_at, updated_at FROM portfolio_groups ORDER BY sort_order ASC, id ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += PortfolioGroupRecord(
                    id = c.getString(0),
                    name = c.getString(1),
                    scope = c.getString(2),
                    color = c.getString(3),
                    sortOrder = c.getInt(4),
                    isDefault = c.getInt(5) == 1,
                    createdAt = c.getString(6),
                    updatedAt = c.getString(7),
                )
            }
        }
        out
    }

    suspend fun createPortfolioGroup(
        name: String,
        scope: String = "investment",
        color: String = "#D6B872",
    ): PortfolioGroupRecord = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(name.trim().isNotEmpty()) { "Group name cannot be blank" }
        val normalizedScope = if (scope == "net_worth_only") "net_worth_only" else "investment"
        val now = Instant.now().toString()
        val id = "grp-${UUID.randomUUID().toString().take(10)}"
        val existingCount = listGroups().size
        val rec = PortfolioGroupRecord(
            id = id,
            name = name.trim(),
            scope = normalizedScope,
            color = color,
            sortOrder = existingCount,
            isDefault = false,
            createdAt = now,
            updatedAt = now,
        )
        val cv = ContentValues().apply {
            put("id", rec.id)
            put("name", rec.name)
            put("scope", rec.scope)
            put("color", rec.color)
            put("sort_order", rec.sortOrder)
            put("is_default", 0)
            put("created_at", rec.createdAt)
            put("updated_at", rec.updatedAt)
        }
        dbHelper.writableDatabase.insertOrThrow("portfolio_groups", null, cv)
        onMutated()
        rec
    }

    suspend fun createAccount(
        name: String,
        accountType: AccountType,
        defaultCurrency: String,
        defaultTrackingMode: TrackingMode = defaultTrackingModeFor(accountType),
        institution: String = "",
        includeInInvestment: Boolean = accountType != AccountType.CREDIT_CARD,
        isLiquidCash: Boolean = accountType in setOf(AccountType.BANK, AccountType.BROKER, AccountType.CASH_WALLET),
        notes: String? = null,
        idOverride: String? = null,
        groupIdOverride: String? = null,
    ): AccountRecord = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(name.trim().isNotEmpty()) { "Account name cannot be blank" }
        ensureDefaultGroups()

        val now = Instant.now().toString()
        val id = idOverride ?: "acc-${UUID.randomUUID().toString().take(12)}"
        val groupId = groupIdOverride?.takeIf { it.isNotBlank() }
            ?: if (includeInInvestment) DEFAULT_INVESTMENT_GROUP_ID else DEFAULT_NET_WORTH_GROUP_ID
        val record = AccountRecord(
            id = id,
            name = name.trim(),
            institution = institution.trim(),
            accountType = accountType,
            defaultCurrency = defaultCurrency.trim().uppercase(),
            defaultTrackingMode = defaultTrackingMode,
            isLiquidCash = isLiquidCash,
            includeInInvestment = includeInInvestment,
            groupId = groupId,
            notes = notes?.trim()?.takeIf { it.isNotEmpty() },
            archived = false,
            createdAt = now,
            updatedAt = now,
        )

        val db = dbHelper.writableDatabase
        db.beginTransaction()
        try {
            val cv = ContentValues().apply {
                put("id", record.id)
                put("name", record.name)
                put("institution", record.institution)
                put("account_type", record.accountType.dbValue)
                put("default_currency", record.defaultCurrency)
                put("default_tracking_mode", record.defaultTrackingMode.dbValue)
                put("is_liquid_cash", if (record.isLiquidCash) 1 else 0)
                put("include_in_investment", if (record.includeInInvestment) 1 else 0)
                put("group_id", record.groupId)
                put("notes", record.notes)
                put("archived", 0)
                put("created_at", record.createdAt)
                put("updated_at", record.updatedAt)
            }
            db.insertOrThrow("accounts", null, cv)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        onAccountSyncOp?.invoke("ACCOUNT_CREATE", record)
        onMutated()
        record
    }

    suspend fun updateAccount(
        accountId: String,
        name: String? = null,
        institution: String? = null,
        defaultCurrency: String? = null,
        defaultTrackingMode: TrackingMode? = null,
        includeInInvestment: Boolean? = null,
        isLiquidCash: Boolean? = null,
        notes: String? = null,
        archived: Boolean? = null,
    ): AccountRecord = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val existing = getAccountById(accountId)
            ?: throw IllegalArgumentException("Account not found: $accountId")
        val now = Instant.now().toString()
        val updated = existing.copy(
            name = name?.trim()?.takeIf { it.isNotEmpty() } ?: existing.name,
            institution = institution?.trim() ?: existing.institution,
            defaultCurrency = defaultCurrency?.trim()?.uppercase() ?: existing.defaultCurrency,
            defaultTrackingMode = defaultTrackingMode ?: existing.defaultTrackingMode,
            includeInInvestment = includeInInvestment ?: existing.includeInInvestment,
            isLiquidCash = isLiquidCash ?: existing.isLiquidCash,
            groupId = if (includeInInvestment != null) {
                if (includeInInvestment) DEFAULT_INVESTMENT_GROUP_ID else DEFAULT_NET_WORTH_GROUP_ID
            } else {
                existing.groupId
            },
            notes = notes ?: existing.notes,
            archived = archived ?: existing.archived,
            updatedAt = now,
        )
        val db = dbHelper.writableDatabase
        val cv = ContentValues().apply {
            put("name", updated.name)
            put("institution", updated.institution)
            put("default_currency", updated.defaultCurrency)
            put("default_tracking_mode", updated.defaultTrackingMode.dbValue)
            put("include_in_investment", if (updated.includeInInvestment) 1 else 0)
            put("is_liquid_cash", if (updated.isLiquidCash) 1 else 0)
            put("group_id", updated.groupId)
            put("notes", updated.notes)
            put("archived", if (updated.archived) 1 else 0)
            put("updated_at", updated.updatedAt)
        }
        db.update("accounts", cv, "id = ?", arrayOf(accountId))
        val opType = if (archived == true && !existing.archived) "ACCOUNT_ARCHIVE" else "ACCOUNT_UPDATE"
        onAccountSyncOp?.invoke(opType, updated)
        onMutated()
        updated
    }

    suspend fun getAccountById(accountId: String): AccountRecord? = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        db.rawQuery(
            """
            SELECT id, name, institution, account_type, default_currency, default_tracking_mode,
                   is_liquid_cash, include_in_investment, group_id, notes, archived, created_at, updated_at
            FROM accounts WHERE id = ?
            """.trimIndent(),
            arrayOf(accountId),
        ).use { c ->
            if (c.moveToFirst()) readAccountRow(c) else null
        }
    }

    suspend fun listAccounts(includeArchived: Boolean = true): List<AccountRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val where = if (includeArchived) "" else "WHERE archived = 0"
        val out = mutableListOf<AccountRecord>()
        db.rawQuery(
            """
            SELECT id, name, institution, account_type, default_currency, default_tracking_mode,
                   is_liquid_cash, include_in_investment, group_id, notes, archived, created_at, updated_at
            FROM accounts $where ORDER BY archived ASC, created_at ASC
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) {
                out += readAccountRow(c)
            }
        }
        out
    }

    /**
     * Exact structured broker account resolver & creator running strictly INSIDE an active SQLite
     * transaction (P1 #11/#12):
     * - Parses `notes` line-by-line for EXACT `externalAccountRef:<inst>:<ref>` (or legacy
     *   `externalAccountRef:<ref>` with matching institution) — ZERO substring/prefix matches
     *   (so `U1234567` NEVER matches `U12345678`!).
     * - Throws `IllegalStateException("AMBIGUOUS_BROKER_ACCOUNT_MAPPING")` if multiple accounts match.
     */
    internal fun resolveOrCreateMappedBrokerAccountInTx(
        db: SQLiteDatabase,
        institutionCode: String,
        externalAccountRef: String,
        preferredName: String,
        currency: String,
        now: String,
    ): String {
        val cleanInst = institutionCode.trim().lowercase()
        val cleanRef = externalAccountRef.trim()
        require(cleanInst.isNotEmpty() && cleanRef.isNotEmpty()) { "INVALID_ACCOUNT_ID" }
        val instLabel = if (cleanInst == "schwab") "Charles Schwab" else "Interactive Brokers"
        val exactToken = "externalAccountRef:$cleanInst:$cleanRef"
        val legacyToken = "externalAccountRef:$cleanRef"

        val matchedIds = mutableListOf<String>()
        db.rawQuery(
            "SELECT id, institution, notes FROM accounts WHERE archived = 0 ORDER BY created_at ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0)
                val inst = c.getString(1).orEmpty()
                val notes = c.getString(2).orEmpty()
                val tokens = notes.split('\n', ';', '|')
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                val isExact = tokens.any { it.equals(exactToken, ignoreCase = true) }
                val isLegacyExact = inst.equals(instLabel, ignoreCase = true) &&
                    tokens.any { it.equals(legacyToken, ignoreCase = true) }
                if (isExact || isLegacyExact) {
                    matchedIds += id
                }
            }
        }
        if (matchedIds.size > 1) {
            throw IllegalStateException("AMBIGUOUS_BROKER_ACCOUNT_MAPPING")
        }
        if (matchedIds.size == 1) {
            return matchedIds.single()
        }

        ensureDefaultGroupsInTx(db, now)
        val suffix = if (cleanRef.length > 4) cleanRef.takeLast(4) else cleanRef
        val displayName = preferredName.trim().ifBlank { "$instLabel ($suffix)" }
        val newId = "acc-${UUID.randomUUID().toString().take(10)}"
        val cv = ContentValues().apply {
            put("id", newId)
            put("name", displayName)
            put("institution", instLabel)
            put("account_type", AccountType.BROKER.dbValue)
            put("default_currency", currency.trim().uppercase().ifBlank { "USD" })
            put("default_tracking_mode", defaultTrackingModeFor(AccountType.BROKER).dbValue)
            put("is_liquid_cash", 0)
            put("include_in_investment", 1)
            put("group_id", DEFAULT_INVESTMENT_GROUP_ID)
            put("notes", exactToken)
            put("archived", 0)
            put("created_at", now)
            put("updated_at", now)
        }
        db.insertOrThrow("accounts", null, cv)
        return newId
    }

    /**
     * Upserts a canonical 8-field [InstrumentRecord] and its account-scoped [AssetRecord]
     * inside a single transaction. Returns `(instrument, asset)`.
     */
    suspend fun upsertInstrumentAndAsset(
        accountId: String,
        symbol: String,
        market: String,
        name: String? = null,
        assetType: String? = null,
        assetClassOverride: String? = null,
        currencyOverride: String? = null,
        includeInInvestment: Boolean = true,
        trackingModeOverride: TrackingMode? = null,
    ): Pair<InstrumentRecord, AssetRecord> = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        val account = getAccountById(accountId)
            ?: throw IllegalArgumentException("Unknown accountId: $accountId")
        val resolved: InstrumentIdentity = InstrumentIdentityResolver.resolve(
            symbol = symbol,
            market = market,
            assetType = assetType,
            currencyOverride = currencyOverride,
        )
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        val assetClass = assetClassOverride ?: resolved.defaultAssetClass
        val safeIncludeInv = if (assetClass in setOf("real_estate", "liability")) false else includeInInvestment
        val resolvedName = name?.trim()?.takeIf { it.isNotEmpty() } ?: resolved.displaySymbol

        val result = db.beginTransaction().let {
            try {
                val instrument = upsertInstrumentInTx(db, resolved, resolvedName, assetClass, now)
                val asset = upsertAssetInTx(
                    db = db,
                    instrument = instrument,
                    account = account,
                    name = resolvedName,
                    assetClass = assetClass,
                    includeInInvestment = safeIncludeInv,
                    trackingModeOverride = trackingModeOverride,
                    now = now,
                )
                db.setTransactionSuccessful()
                instrument to asset
            } finally {
                db.endTransaction()
            }
        }
        onMutated()
        result
    }

    internal fun upsertInstrumentInTx(
        db: SQLiteDatabase,
        resolved: InstrumentIdentity,
        name: String,
        assetClass: String,
        now: String,
    ): InstrumentRecord {
        db.rawQuery(
            """
            SELECT id, identity_key, market, exchange, standard_symbol, display_symbol, asset_type,
                   name, currency, quote_unit, trading_timezone, provider_symbol_map_json, asset_class, created_at, updated_at
            FROM instruments WHERE identity_key = ?
            """.trimIndent(),
            arrayOf(resolved.identityKey),
        ).use { c ->
            if (c.moveToFirst()) {
                return readInstrumentRow(c)
            }
        }

        val id = "inst-${UUID.randomUUID().toString().take(12)}"
        val providerJson = json.encodeToString(stringMapSer, resolved.providerSymbolMap)
        val record = InstrumentRecord(
            id = id,
            identityKey = resolved.identityKey,
            market = resolved.market,
            exchange = resolved.exchange,
            standardSymbol = resolved.standardSymbol,
            displaySymbol = resolved.displaySymbol,
            assetType = resolved.assetType,
            name = name,
            currency = resolved.currency,
            quoteUnit = resolved.quoteUnit,
            tradingTimezone = resolved.tradingTimezone,
            providerSymbolMapJson = providerJson,
            assetClass = assetClass,
            createdAt = now,
            updatedAt = now,
        )
        val cv = ContentValues().apply {
            put("id", record.id)
            put("identity_key", record.identityKey)
            put("market", record.market)
            put("exchange", record.exchange)
            put("standard_symbol", record.standardSymbol)
            put("display_symbol", record.displaySymbol)
            put("asset_type", record.assetType)
            put("name", record.name)
            put("currency", record.currency)
            put("quote_unit", record.quoteUnit)
            put("trading_timezone", record.tradingTimezone)
            put("provider_symbol_map_json", record.providerSymbolMapJson)
            put("asset_class", record.assetClass)
            put("created_at", record.createdAt)
            put("updated_at", record.updatedAt)
        }
        db.insertOrThrow("instruments", null, cv)
        return record
    }

    internal fun upsertAssetInTx(
        db: SQLiteDatabase,
        instrument: InstrumentRecord,
        account: AccountRecord,
        name: String,
        assetClass: String,
        includeInInvestment: Boolean,
        trackingModeOverride: TrackingMode?,
        now: String,
    ): AssetRecord {
        db.rawQuery(
            """
            SELECT id, instrument_id, account_id, group_id, symbol, market, asset_class, name, currency,
                   quote_unit, quote_mode, tracking_mode_override, lot_size_scaled, allow_fractional,
                   min_trade_minor, default_fee_bps, include_in_investment, metadata_json, archived, created_at, updated_at
            FROM assets WHERE account_id = ? AND instrument_id = ?
            """.trimIndent(),
            arrayOf(account.id, instrument.id),
        ).use { c ->
            if (c.moveToFirst()) {
                return readAssetRow(c)
            }
        }

        val id = "asset-${UUID.randomUUID().toString().take(12)}"
        val record = AssetRecord(
            id = id,
            instrumentId = instrument.id,
            accountId = account.id,
            groupId = account.groupId,
            symbol = instrument.displaySymbol,
            market = instrument.market,
            assetClass = assetClass,
            name = name,
            currency = instrument.currency,
            quoteUnit = instrument.quoteUnit,
            trackingModeOverride = trackingModeOverride,
            includeInInvestment = includeInInvestment,
            createdAt = now,
            updatedAt = now,
        )
        val cv = ContentValues().apply {
            put("id", record.id)
            put("instrument_id", record.instrumentId)
            put("account_id", record.accountId)
            put("group_id", record.groupId)
            put("symbol", record.symbol)
            put("market", record.market)
            put("asset_class", record.assetClass)
            put("name", record.name)
            put("currency", record.currency)
            put("quote_unit", record.quoteUnit)
            put("quote_mode", record.quoteMode)
            put("tracking_mode_override", record.trackingModeOverride?.dbValue)
            put("lot_size_scaled", record.lotSizeScaled)
            put("allow_fractional", if (record.allowFractional) 1 else 0)
            put("min_trade_minor", record.minTradeMinor)
            put("default_fee_bps", record.defaultFeeBps)
            put("include_in_investment", if (record.includeInInvestment) 1 else 0)
            put("metadata_json", record.metadataJson)
            put("archived", 0)
            put("created_at", record.createdAt)
            put("updated_at", record.updatedAt)
        }
        db.insertOrThrow("assets", null, cv)
        return record
    }

    suspend fun listAssets(): List<AssetRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val out = mutableListOf<AssetRecord>()
        db.rawQuery(
            """
            SELECT id, instrument_id, account_id, group_id, symbol, market, asset_class, name, currency,
                   quote_unit, quote_mode, tracking_mode_override, lot_size_scaled, allow_fractional,
                   min_trade_minor, default_fee_bps, include_in_investment, metadata_json, archived, created_at, updated_at
            FROM assets ORDER BY archived ASC, created_at ASC
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) out += readAssetRow(c)
        }
        out
    }

    suspend fun listInstruments(): List<InstrumentRecord> = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val out = mutableListOf<InstrumentRecord>()
        db.rawQuery(
            """
            SELECT id, identity_key, market, exchange, standard_symbol, display_symbol, asset_type,
                   name, currency, quote_unit, trading_timezone, provider_symbol_map_json, asset_class, created_at, updated_at
            FROM instruments ORDER BY market ASC, standard_symbol ASC
            """.trimIndent(),
            null,
        ).use { c ->
            while (c.moveToNext()) out += readInstrumentRow(c)
        }
        out
    }

    /**
     * Counts assets, linked ledger events, and cash entries belonging to [accountId]
     * so the UI can show exact impact before 2-step account deletion.
     */
    suspend fun countLinkedRecordsForAccount(accountId: String): AccountLinkedCounts = withContext(Dispatchers.IO) {
        val db = dbHelper.readableDatabase
        val assets = db.rawQuery("SELECT COUNT(*) FROM assets WHERE account_id = ?", arrayOf(accountId))
            .use { if (it.moveToFirst()) it.getInt(0) else 0 }
        val cash = db.rawQuery("SELECT COUNT(*) FROM cash_entries WHERE account_id = ?", arrayOf(accountId))
            .use { if (it.moveToFirst()) it.getInt(0) else 0 }
        val events = db.rawQuery(
            """
            SELECT COUNT(DISTINCT event_id) FROM (
                SELECT event_id FROM position_entries WHERE account_id = ?
                UNION
                SELECT event_id FROM cash_entries WHERE account_id = ?
            )
            """.trimIndent(),
            arrayOf(accountId, accountId),
        ).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        AccountLinkedCounts(assetCount = assets, eventCount = events, cashEntryCount = cash)
    }

    /**
     * Archives or permanently hard-deletes an account and all strictly linked records in one
     * FK-safe SQLite WAL transaction. Hard delete creates an automatic local backup snapshot first.
     */
    suspend fun deleteAccountCascade(
        accountId: String,
        hardDelete: Boolean,
    ): String? = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        if (!hardDelete) {
            updateAccount(accountId = accountId, archived = true)
            return@withContext null
        }

        val backupName = runCatching {
            recoveryGuard.createAutomaticLocalBackup(
                dbHelper = dbHelper,
                trigger = AutoBackupTrigger.PRE_BULK_RECALC,
            ).file.name
        }.getOrNull()

        val db = dbHelper.writableDatabase
        db.beginTransaction()
        try {
            // Collect event IDs exclusively attached to this account (do not delete partner legs of other accounts)
            val exclusiveEventIds = mutableListOf<String>()
            db.rawQuery(
                """
                SELECT DISTINCT e_id FROM (
                    SELECT event_id AS e_id FROM position_entries WHERE account_id = ?
                    UNION
                    SELECT event_id AS e_id FROM cash_entries WHERE account_id = ?
                ) cand
                WHERE NOT EXISTS (
                    SELECT 1 FROM position_entries p2 WHERE p2.event_id = cand.e_id AND p2.account_id != ?
                ) AND NOT EXISTS (
                    SELECT 1 FROM cash_entries c2 WHERE c2.event_id = cand.e_id AND c2.account_id != ?
                )
                """.trimIndent(),
                arrayOf(accountId, accountId, accountId, accountId),
            ).use { c ->
                while (c.moveToNext()) exclusiveEventIds += c.getString(0)
            }

            // Also include REVERSAL events that specifically target exclusiveEventIds
            val extraReversalIds = mutableListOf<String>()
            for (eid in exclusiveEventIds) {
                db.rawQuery("SELECT id FROM ledger_events WHERE reverses_event_id = ?", arrayOf(eid)).use { c ->
                    while (c.moveToNext()) extraReversalIds += c.getString(0)
                }
            }
            val allEventsToDelete = (exclusiveEventIds + extraReversalIds).distinct()

            val accAssetIds = mutableListOf<String>()
            db.rawQuery("SELECT id FROM assets WHERE account_id = ?", arrayOf(accountId)).use { c ->
                while (c.moveToNext()) accAssetIds += c.getString(0)
            }

            val cardIds = mutableListOf<String>()
            db.rawQuery(
                "SELECT id FROM credit_cards WHERE account_id = ? OR default_cash_account_id = ?",
                arrayOf(accountId, accountId),
            ).use { c ->
                while (c.moveToNext()) cardIds += c.getString(0)
            }

            // 1. Obligations / credit cards / repayment payments
            db.execSQL(
                """
                DELETE FROM payment_allocations WHERE statement_id IN (
                    SELECT id FROM credit_card_statements WHERE linked_cash_account_id_snapshot = ?
                    UNION SELECT id FROM credit_card_statements WHERE card_id IN (
                        SELECT id FROM credit_cards WHERE account_id = ? OR default_cash_account_id = ?
                    )
                )
                """.trimIndent(),
                arrayOf(accountId, accountId, accountId),
            )
            for (eid in allEventsToDelete) {
                db.execSQL("DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM repayment_payments WHERE ledger_event_id = ?)", arrayOf(eid))
                db.execSQL("UPDATE repayment_payments SET reverses_payment_id = NULL WHERE reverses_payment_id IN (SELECT id FROM repayment_payments WHERE ledger_event_id = ?)", arrayOf(eid))
                db.delete("repayment_payments", "ledger_event_id = ?", arrayOf(eid))
            }
            db.execSQL(
                "UPDATE repayment_payments SET reverses_payment_id = NULL WHERE obligation_instance_id IN (SELECT id FROM obligation_instances WHERE linked_cash_account_id_snapshot = ? OR obligation_id IN (SELECT id FROM obligations WHERE linked_cash_account_id = ?))",
                arrayOf(accountId, accountId),
            )
            db.execSQL(
                "DELETE FROM repayment_payments WHERE obligation_instance_id IN (SELECT id FROM obligation_instances WHERE linked_cash_account_id_snapshot = ? OR obligation_id IN (SELECT id FROM obligations WHERE linked_cash_account_id = ?))",
                arrayOf(accountId, accountId),
            )
            db.execSQL(
                "DELETE FROM obligation_instances WHERE linked_cash_account_id_snapshot = ? OR obligation_id IN (SELECT id FROM obligations WHERE linked_cash_account_id = ?)",
                arrayOf(accountId, accountId),
            )
            for (aid in accAssetIds) {
                db.execSQL("DELETE FROM obligation_instances WHERE obligation_id IN (SELECT id FROM obligations WHERE target_asset_id = ?)", arrayOf(aid))
                db.delete("obligations", "target_asset_id = ?", arrayOf(aid))
            }
            db.delete("obligations", "linked_cash_account_id = ?", arrayOf(accountId))
            for (cid in cardIds) {
                db.execSQL("DELETE FROM payment_allocations WHERE statement_id IN (SELECT id FROM credit_card_statements WHERE card_id = ?)", arrayOf(cid))
                db.execSQL("DELETE FROM repayment_payments WHERE statement_id IN (SELECT id FROM credit_card_statements WHERE card_id = ?)", arrayOf(cid))
                db.delete("credit_card_statements", "card_id = ?", arrayOf(cid))
            }
            db.delete("credit_card_statements", "linked_cash_account_id_snapshot = ?", arrayOf(accountId))
            db.delete("credit_cards", "account_id = ? OR default_cash_account_id = ?", arrayOf(accountId, accountId))

            // 2. Alerts, DCA plans, taxonomy assignments, import rules, contribution limits
            db.execSQL("DELETE FROM alert_events WHERE rule_id IN (SELECT id FROM alert_rules WHERE account_id = ?)", arrayOf(accountId))
            db.delete("alert_rules", "account_id = ?", arrayOf(accountId))
            for (aid in accAssetIds) {
                db.execSQL("DELETE FROM alert_events WHERE rule_id IN (SELECT id FROM alert_rules WHERE asset_id = ?)", arrayOf(aid))
                db.delete("alert_rules", "asset_id = ?", arrayOf(aid))
                db.delete("dca_plans", "asset_id = ?", arrayOf(aid))
                db.delete("asset_taxonomy_assignments", "asset_id = ?", arrayOf(aid))
                db.delete("calibration_entries", "asset_id = ?", arrayOf(aid))
                db.delete("holdings_snapshots", "asset_id = ?", arrayOf(aid))
                db.delete("corporate_actions", "asset_id = ?", arrayOf(aid))
            }
            db.delete("dca_plans", "account_id = ?", arrayOf(accountId))
            db.delete("calibration_entries", "linked_cash_account_id = ?", arrayOf(accountId))
            db.delete("cash_checkpoints", "account_id = ?", arrayOf(accountId))
            db.delete("holdings_snapshots", "account_id = ?", arrayOf(accountId))
            db.delete("corporate_actions", "account_id = ?", arrayOf(accountId))
            db.execSQL("UPDATE import_rules SET action_account_id = NULL WHERE action_account_id = ?", arrayOf(accountId))
            db.execSQL("UPDATE contribution_limits SET linked_account_id = NULL WHERE linked_account_id = ?", arrayOf(accountId))

            // 3. Position entries, cash entries, trade journals, and exclusive ledger events
            db.delete("position_entries", "account_id = ?", arrayOf(accountId))
            db.delete("cash_entries", "account_id = ?", arrayOf(accountId))
            for (eid in allEventsToDelete) {
                db.delete("trade_journals", "event_id = ?", arrayOf(eid))
                db.delete("calibration_entries", "event_id = ?", arrayOf(eid))
                db.delete("cash_checkpoints", "event_id = ?", arrayOf(eid))
                db.delete("holdings_snapshots", "event_id = ?", arrayOf(eid))
                db.execSQL("UPDATE ledger_events SET reverses_event_id = NULL WHERE reverses_event_id = ?", arrayOf(eid))
                db.execSQL("UPDATE ledger_events SET related_event_id = NULL WHERE related_event_id = ?", arrayOf(eid))
            }
            for (eid in allEventsToDelete) {
                db.delete("ledger_events", "id = ?", arrayOf(eid))
            }

            // 4. Assets & Account row itself
            db.delete("assets", "account_id = ?", arrayOf(accountId))
            db.delete("accounts", "id = ?", arrayOf(accountId))

            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        onMutated()
        backupName
    }

    /**
     * Deletes a custom portfolio group safely by reassigning all linked accounts/assets/snapshots
     * back to [DEFAULT_INVESTMENT_GROUP_ID] inside a single SQLite transaction.
     * Built-in default groups cannot be deleted.
     */
    suspend fun deletePortfolioGroup(groupId: String) = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(groupId != DEFAULT_INVESTMENT_GROUP_ID && groupId != DEFAULT_NET_WORTH_GROUP_ID) {
            "Default portfolio groups cannot be deleted"
        }
        val db = dbHelper.writableDatabase
        val now = Instant.now().toString()
        db.beginTransaction()
        try {
            ensureDefaultGroupsInTx(db, now)
            val fallback = DEFAULT_INVESTMENT_GROUP_ID
            db.execSQL(
                "UPDATE accounts SET group_id = ?, updated_at = ? WHERE group_id = ?",
                arrayOf(fallback, now, groupId),
            )
            db.execSQL(
                "UPDATE assets SET group_id = ?, updated_at = ? WHERE group_id = ?",
                arrayOf(fallback, now, groupId),
            )
            db.execSQL(
                "UPDATE position_entries SET group_id_snapshot = ? WHERE group_id_snapshot = ?",
                arrayOf(fallback, groupId),
            )
            db.execSQL(
                "UPDATE cash_entries SET group_id_snapshot = ? WHERE group_id_snapshot = ?",
                arrayOf(fallback, groupId),
            )
            db.execSQL("UPDATE goals SET linked_group_id = NULL WHERE linked_group_id = ?", arrayOf(groupId))
            db.delete("portfolio_groups", "id = ?", arrayOf(groupId))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        onMutated()
    }

    suspend fun getAssetById(assetId: String): AssetRecord? = withContext(Dispatchers.IO) {
        dbHelper.readableDatabase.rawQuery(
            """
            SELECT id, instrument_id, account_id, group_id, symbol, market, asset_class, name,
                   currency, quote_unit, quote_mode, tracking_mode_override, lot_size_scaled,
                   allow_fractional, min_trade_minor, default_fee_bps, include_in_investment,
                   metadata_json, archived, created_at, updated_at
            FROM assets WHERE id = ?
            """.trimIndent(),
            arrayOf(assetId),
        ).use { c -> if (c.moveToFirst()) readAssetRow(c) else null }
    }

    private fun insertGroupIfAbsent(
        db: SQLiteDatabase,
        id: String,
        name: String,
        scope: String,
        color: String,
        sortOrder: Int,
        isDefault: Boolean,
        now: String,
    ) {
        val cv = ContentValues().apply {
            put("id", id)
            put("name", name)
            put("scope", scope)
            put("color", color)
            put("sort_order", sortOrder)
            put("is_default", if (isDefault) 1 else 0)
            put("created_at", now)
            put("updated_at", now)
        }
        db.insertWithOnConflict("portfolio_groups", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    }

    private fun readAccountRow(c: android.database.Cursor): AccountRecord = AccountRecord(
        id = c.getString(0),
        name = c.getString(1),
        institution = c.getString(2),
        accountType = AccountType.fromDb(c.getString(3)),
        defaultCurrency = c.getString(4),
        defaultTrackingMode = TrackingMode.fromDb(c.getString(5)),
        isLiquidCash = c.getInt(6) == 1,
        includeInInvestment = c.getInt(7) == 1,
        groupId = c.getString(8),
        notes = if (c.isNull(9)) null else c.getString(9),
        archived = c.getInt(10) == 1,
        createdAt = c.getString(11),
        updatedAt = c.getString(12),
    )

    private fun readInstrumentRow(c: android.database.Cursor): InstrumentRecord = InstrumentRecord(
        id = c.getString(0),
        identityKey = c.getString(1),
        market = c.getString(2),
        exchange = c.getString(3),
        standardSymbol = c.getString(4),
        displaySymbol = c.getString(5),
        assetType = c.getString(6),
        name = c.getString(7),
        currency = c.getString(8),
        quoteUnit = c.getString(9),
        tradingTimezone = c.getString(10),
        providerSymbolMapJson = c.getString(11),
        assetClass = c.getString(12),
        createdAt = c.getString(13),
        updatedAt = c.getString(14),
    )

    private fun readAssetRow(c: android.database.Cursor): AssetRecord = AssetRecord(
        id = c.getString(0),
        instrumentId = c.getString(1),
        accountId = c.getString(2),
        groupId = if (c.isNull(3)) null else c.getString(3),
        symbol = c.getString(4),
        market = c.getString(5),
        assetClass = c.getString(6),
        name = c.getString(7),
        currency = c.getString(8),
        quoteUnit = c.getString(9),
        quoteMode = c.getString(10),
        trackingModeOverride = if (c.isNull(11)) null else TrackingMode.fromDb(c.getString(11)),
        lotSizeScaled = c.getLong(12),
        allowFractional = c.getInt(13) == 1,
        minTradeMinor = c.getLong(14),
        defaultFeeBps = c.getInt(15),
        includeInInvestment = c.getInt(16) == 1,
        metadataJson = if (c.isNull(17)) null else c.getString(17),
        archived = c.getInt(18) == 1,
        createdAt = c.getString(19),
        updatedAt = c.getString(20),
    )

    companion object {
        const val DEFAULT_INVESTMENT_GROUP_ID = "grp-investment-default"
        const val DEFAULT_NET_WORTH_GROUP_ID = "grp-networth-default"

        fun defaultTrackingModeFor(type: AccountType): TrackingMode = when (type) {
            AccountType.BANK, AccountType.CASH_WALLET, AccountType.CREDIT_CARD -> TrackingMode.BALANCE_ONLY
            AccountType.FUND_PLATFORM -> TrackingMode.HOLDINGS_SNAPSHOT
            AccountType.BROKER, AccountType.CRYPTO_EXCHANGE, AccountType.OTHER -> TrackingMode.TRANSACTIONS_FULL
        }
    }
}
