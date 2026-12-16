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
    ): AccountRecord = withContext(Dispatchers.IO) {
        recoveryGuard.ensureWritable()
        require(name.trim().isNotEmpty()) { "Account name cannot be blank" }
        ensureDefaultGroups()

        val now = Instant.now().toString()
        val id = idOverride ?: "acc-${UUID.randomUUID().toString().take(12)}"
        val groupId = if (includeInInvestment) DEFAULT_INVESTMENT_GROUP_ID else DEFAULT_NET_WORTH_GROUP_ID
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
