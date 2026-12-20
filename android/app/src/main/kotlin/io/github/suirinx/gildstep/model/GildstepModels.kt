package io.github.suirinx.gildstep.model

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable

object GildstepConstants {
    const val APP_ID = "io.github.suirinx.gildstep"
    val APP_VERSION_NAME = io.github.suirinx.gildstep.BuildConfig.VERSION_NAME
    const val SCHEMA_VERSION = 1
    const val SYNC_PROTOCOL_VERSION = 1
    const val RULES_VERSION = 1
    const val LEDGER_DB_NAME = "gildstep_ledger.db"
    const val MARKET_CACHE_DB_NAME = "gildstep_market_cache.db"
    const val GSBACKUP_MAGIC = "GSBACKUP"
    const val GSOP1_MAGIC = "GSOP1"

    val SUPPORTED_CURRENCIES: List<String> = listOf(
        "CNY", "USD", "HKD", "EUR", "GBP", "SGD", "JPY", "KRW",
    )

    val SUPPORTED_MARKETS: List<String> = listOf(
        "CN_A", "CN_ETF", "CN_OTC_FUND", "HK", "US", "JP", "KR",
        "CASH_FI", "GOLD_CN", "GOLD_INTL", "CRYPTO", "NON_STANDARD",
    )

    val SUPPORTED_ASSET_CLASSES: List<String> = listOf(
        "equity_cn", "equity_hk", "equity_us", "equity_global", "etf", "mutual_fund",
        "cash", "fixed_income", "gold", "crypto", "bank_wealth", "real_estate", "liability", "other",
    )
}

@Serializable
enum class AppThemePreset {
    K2_CHAMPAGNE,   // 松烟香槟 (Pine Champagne - Default)
    IVORY_DAYLIGHT, // 宣纸雅白 (Daylight Ivory)
    N2_SLATE,       // 雾灰青岚 (Misty Slate)
    K2_STONE,       // 茶墨温棕 (Warm Espresso)
    K1_LAVENDER,    // 暮梅暗紫 (Berry Plum)
}

@Serializable
enum class ThemeMode {
    SYSTEM,
    DARK,
    LIGHT,
}

@Serializable
enum class ColorConvention {
    CN_RED_UP,
    INTL_GREEN_UP,
    KR_RED_BLUE,
}

@Serializable
enum class AppLocale(val languageTag: String) {
    ZH_CN("zh-CN"),
    EN("en"),
}

@Serializable
enum class UsMarketDataSource {
    PUBLIC,
    SCHWAB,
}

@Serializable
enum class MarketDataSourcePreference {
    AUTO,
    TENCENT,
    YAHOO,
    EASTMONEY,
}

@Serializable
enum class PortfolioScope(val dbValue: String) {
    INVESTMENT("investment"),
    NET_WORTH("net_worth"),
}

@Serializable
enum class TrackingMode(val dbValue: String) {
    BALANCE_ONLY("balance_only"),
    HOLDINGS_SNAPSHOT("holdings_snapshot"),
    TRANSACTIONS_FULL("transactions_full");

    companion object {
        fun fromDb(raw: String?): TrackingMode =
            entries.firstOrNull { it.dbValue == raw } ?: TRANSACTIONS_FULL
    }
}

@Serializable
enum class AccountType(val dbValue: String) {
    BANK("bank"),
    BROKER("broker"),
    FUND_PLATFORM("fund_platform"),
    CRYPTO_EXCHANGE("crypto_exchange"),
    CREDIT_CARD("credit_card"),
    CASH_WALLET("cash_wallet"),
    OTHER("other");

    companion object {
        fun fromDb(raw: String?): AccountType =
            entries.firstOrNull { it.dbValue == raw } ?: BROKER
    }
}

@Serializable
enum class VaultStateMode {
    EMPTY,
    UNKNOWN,
    CORRUPTED,
    UNSYNCED,
    LOCKED,
    READY,
}

enum class AutoBackupTrigger(val code: String) {
    DAILY("daily"),
    PRE_SCHEMA_UPGRADE("pre_schema_upgrade"),
    PRE_BATCH_IMPORT("pre_batch_import"),
    PRE_BULK_RECALC("pre_bulk_recalc"),
}

@Serializable
data class UserPreferences(
    val locale: AppLocale = AppLocale.ZH_CN,
    val baseCurrency: String = "CNY",
    val colorConvention: ColorConvention = ColorConvention.CN_RED_UP,
    val themeMode: ThemeMode = ThemeMode.DARK,
    val themePreset: AppThemePreset = AppThemePreset.K2_CHAMPAGNE,
    val valuationTimezone: String = "Asia/Shanghai",
    val privacyDefaultMasked: Boolean = false,
    val blockScreenshots: Boolean = false,
    val blurRecentsPreview: Boolean = false,
    val biometricLockEnabled: Boolean = false,
    val pinLockEnabled: Boolean = false,
    val backgroundSyncEnabled: Boolean = false,
    val onboardingCompleted: Boolean = false,
    val allowOnlineSymbolSearch: Boolean = true,
    val qdiiEstimateEnabled: Boolean = true,
    val quoteRefreshIntervalSec: Int = 30,
    val widgetShowAmounts: Boolean = false,
    val persistentTickerNotification: Boolean = false,
    val overviewVisibleSections: List<String> = DEFAULT_OVERVIEW_SECTIONS,
    val lastBackupAt: String? = null,
    val lastBackupPath: String? = null,
    val recoveryPassphraseConfigured: Boolean = false,
    val realtimeTranslationEnabled: Boolean = true,
    val usMarketDataSource: UsMarketDataSource = UsMarketDataSource.PUBLIC,
    val marketDataSourcePreference: MarketDataSourcePreference = MarketDataSourcePreference.AUTO,
    val preferredHeatmapAreaMode: String = "change_abs",
    val brokerReadOnlyLock: Boolean = true,
    val brokerLiveTradingBetaEnabled: Boolean = false,
    val lastUpdateCheckAt: String? = null,
    // Round 5 Batch 2 & 3: UI Customization & Fund Tools Persistence
    val defaultLandingTab: String = "valuation", // "valuation" | "market" | "book" | "more"
    val hideTrendCharts: Boolean = false,
    val overviewModuleOrder: List<String> = DEFAULT_OVERVIEW_SECTIONS,
    val hiddenBottomTabs: List<String> = emptyList(),
    val watchedQuotaFundCodes: List<String> = emptyList(),
    val pinnedMoreTools: List<String> = emptyList(),
    val calibratedFundCodes: List<String> = emptyList(),
    // Round 7.2b: Granular Credit Card Feature & Due-Date Reminder Toggles (data preserved when off!)
    val creditCardFeatureEnabled: Boolean = true,
    val creditCardRemindersEnabled: Boolean = true,
) {
    companion object {
        val DEFAULT_OVERVIEW_SECTIONS: List<String> = listOf(
            "hero_net_worth",
            "qdii_reference",
            "official_returns_summary",
            "investable_cash",
            "top_holdings",
            "recent_activity",
            "market_hub_entry",
        )
    }
}

@Serializable
data class PersistedValuationDeviation(
    val id: String,
    val fundCode: String,
    val fundName: String,
    val tradeDate: String,
    val estimatedChangeBps: Int,
    val officialChangeBps: Int,
    val deviationBps: Int,
    val recordedAtUtc: String,
)

@Serializable
data class DcaPlanHistoryEntry(
    val id: String,
    val planId: String,
    val assetSymbol: String,
    val action: String, // "CREATED" | "UPDATED" | "PAUSED" | "RESUMED" | "SKIPPED" | "SETTLED" | "DELETED"
    val summary: String,
    val recordedAtUtc: String,
)

@Serializable
data class AutoSipSettlementReceipt(
    val planId: String,
    val assetId: String,
    val symbol: String,
    val navDate: String,
    val amountMinor: Long,
    val currency: String,
    val officialNavScaled: Long,
    val sharesScaled: Long,
    val eventId: String,
)

@Immutable
@Serializable
data class PortfolioGroupRecord(
    val id: String,
    val name: String,
    val scope: String, // "investment" | "net_worth_only"
    val color: String,
    val sortOrder: Int = 0,
    val isDefault: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
)

@Immutable
@Serializable
data class AccountRecord(
    val id: String,
    val name: String,
    val institution: String = "",
    val accountType: AccountType = AccountType.BROKER,
    val defaultCurrency: String = "CNY",
    val defaultTrackingMode: TrackingMode = TrackingMode.TRANSACTIONS_FULL,
    val isLiquidCash: Boolean = true,
    val includeInInvestment: Boolean = true,
    val groupId: String,
    val notes: String? = null,
    val archived: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class InstrumentRecord(
    val id: String,
    val identityKey: String,
    val market: String,
    val exchange: String,
    val standardSymbol: String,
    val displaySymbol: String,
    val assetType: String,
    val name: String,
    val currency: String,
    val quoteUnit: String,
    val tradingTimezone: String = "UTC",
    val providerSymbolMapJson: String = "{}",
    val assetClass: String,
    val createdAt: String,
    val updatedAt: String,
)

@Immutable
@Serializable
data class AssetRecord(
    val id: String,
    val instrumentId: String,
    val accountId: String,
    val groupId: String? = null,
    val symbol: String,
    val market: String,
    val assetClass: String,
    val name: String,
    val currency: String,
    val quoteUnit: String,
    val quoteMode: String = "auto",
    val trackingModeOverride: TrackingMode? = null,
    val lotSizeScaled: Long = 100_000_000L,
    val allowFractional: Boolean = true,
    val minTradeMinor: Long = 0L,
    val defaultFeeBps: Int = 0,
    val includeInInvestment: Boolean = true,
    val metadataJson: String? = null,
    val archived: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class LedgerOperationRecord(
    val operationId: String,
    val protocolVersion: Int = GildstepConstants.SYNC_PROTOCOL_VERSION,
    val ledgerId: String,
    val keyEpoch: Int = 1,
    val actorId: String,
    val actorEpoch: Int = 1,
    val actorSeq: Long,
    val dependenciesJson: String = "{}",
    val hlc: String,
    val batchId: String? = null,
    val batchSize: Int? = null,
    val batchIndex: Int? = null,
    val baseVersion: String? = null,
    val businessDate: String,
    val intradaySequence: Int? = null,
    val rulesVersion: Int = GildstepConstants.RULES_VERSION,
    val opType: String,
    val entityType: String,
    val entityId: String,
    val payloadJson: String,
    val recordedAtUtc: String,
    val previousHash: String,
    val operationHash: String,
    val actorSignatureB64: String,
    val applyStatus: String = "applied",
    val quarantineConflictId: String? = null,
)

@Serializable
data class LedgerEventRecord(
    val id: String,
    val sourceOperationId: String? = null,
    val eventType: String,
    val businessDate: String,
    val intradaySequence: Int? = null,
    val opPriorityRank: Int = 20,
    val operationHash: String,
    val recordedAtUtc: String,
    val reversesEventId: String? = null,
    val batchId: String? = null,
    val relatedEventId: String? = null,
    val isSpecialDistribution: Boolean = false,
    val taxUnknown: Boolean = false,
    val source: String = "manual",
    val institutionCode: String? = null,
    val externalAccountRef: String? = null,
    val brokerOrderId: String? = null,
    val contentFingerprint: String,
    val note: String? = null,
    val importPresetId: String? = null,
    val materializedStatus: String = "active",
)

@Serializable
data class PositionEntryRecord(
    val id: String,
    val eventId: String,
    val assetId: String,
    val instrumentId: String,
    val accountId: String,
    val groupIdSnapshot: String,
    val includeInInvestmentSnapshot: Boolean,
    val quantityDeltaScaled: Long,
    val unitPriceScaled: Long,
    val grossAmountMinor: Long,
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val currency: String,
    val txFxRateMicros: Long = 1_000_000L,
    val baseAmountMinor: Long,
    val costBasisOverrideMinor: Long? = null,
    val splitRatioMicros: Long? = null,
    val pendingStatus: String = "settled",
    val txBaseCurrency: String? = null,
)

@Serializable
data class CashEntryRecord(
    val id: String,
    val eventId: String,
    val accountId: String,
    val groupIdSnapshot: String,
    val includeInInvestmentSnapshot: Boolean,
    val currency: String,
    val amountDeltaMinor: Long,
    val txFxRateMicros: Long = 1_000_000L,
    val baseAmountMinor: Long,
    val settlementStatus: String = "settled",
    val entryRole: String,
    val txBaseCurrency: String? = null,
)

@Serializable
data class HoldingsSnapshotRecord(
    val id: String,
    val sourceOperationId: String? = null,
    val eventId: String? = null,
    val accountId: String,
    val assetId: String,
    val instrumentId: String,
    val asOfDate: String,
    val quantityScaled: Long,
    val costBasisMinor: Long? = null,
    val marketValueMinor: Long? = null,
    val currency: String,
    val txFxRateMicros: Long = 1_000_000L,
    val isOpeningSnapshot: Boolean = true,
    val overlapCalibrated: Boolean = false,
    val note: String? = null,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class CashCheckpointRecord(
    val id: String,
    val sourceOperationId: String? = null,
    val eventId: String,
    val accountId: String,
    val currency: String,
    val observedTotalBalanceMinor: Long,
    val frozenBalanceMinor: Long = 0L,
    val observedDate: String,
    val intradaySequence: Int? = null,
    val note: String? = null,
)

@Serializable
data class CorporateActionRecord(
    val id: String,
    val sourceOperationId: String? = null,
    val instrumentId: String,
    val assetId: String? = null,
    val accountId: String? = null,
    val actionType: String,
    val exDate: String,
    val splitRatioMicros: Long? = null,
    val cashPerUnitScaled: Long? = null,
    val currency: String? = null,
    val status: String = "confirmed",
    val note: String? = null,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class GoalRecord(
    val id: String,
    val name: String,
    val category: String,
    val targetAmountMinor: Long,
    val currency: String,
    val targetDate: String,
    val linkedAccountIdsJson: String = "[]",
    val linkedGroupId: String? = null,
    val monthlyContributionMinor: Long = 0L,
    val expectedAnnualReturnBps: Int = 600,
    val notes: String? = null,
    val archived: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class DcaPlanRecord(
    val id: String,
    val assetId: String,
    val accountId: String,
    val amountMinor: Long,
    val currency: String,
    val frequency: String,
    val dayOfPeriod: Int,
    val nextRunDate: String,
    val active: Boolean = true,
    val autoPostOnNav: Boolean = false,
    val lastSettledNavDate: String? = null,
    val note: String? = null,
    val lastExecutedAt: String? = null,
    val createdAt: String,
    val updatedAt: String,
)

@Immutable
@Serializable
data class ObligationRecord(
    val id: String,
    val name: String,
    val kind: String,
    val targetAssetId: String? = null,
    val linkedCashAccountId: String,
    val amountMinor: Long,
    val currency: String,
    val dayOfMonth: Int,
    val repayMode: String = "manual",
    val active: Boolean = true,
    val createdAt: String,
    val updatedAt: String,
)

@Immutable
@Serializable
data class WatchlistItemRecord(
    val id: String,
    val instrumentId: String? = null,
    val market: String,
    val symbol: String,
    val name: String,
    val currency: String,
    val quoteUnit: String = "share",
    val assetClass: String = "other",
    val targetBuyPriceScaled: Long? = null,
    val thesisNote: String? = null,
    val isDeleted: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class AlertRuleRecord(
    val id: String,
    val name: String,
    val kind: String,
    val assetId: String? = null,
    val instrumentId: String? = null,
    val accountId: String? = null,
    val thresholdValue: Long,
    val cooldownMinutes: Int = 60,
    val enabled: Boolean = true,
    val createdAt: String,
    val updatedAt: String,
)

@Immutable
@Serializable
data class FundDisclosureHoldingItem(
    val symbol: String,
    val name: String,
    val weightBps: Int,
    val market: String? = null,
)

@Serializable
data class FundDisclosureRecord(
    val id: String,
    val instrumentId: String? = null,
    val fundSymbol: String,
    val fundName: String,
    val reportPeriod: String,
    val disclosedAt: String,
    val templateVersion: String = "1",
    val weightDenominator: String = "nav",
    val coverageBps: Int,
    val sourceUrl: String? = null,
    val sourceName: String,
    val holdingsJson: String,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class RebalanceTargetRecord(
    val id: String,
    val groupScopeKey: String = "ALL",
    val targetLevel: String = "asset_class",
    val templateName: String? = null,
    val targetWeightsJson: String,
    val driftThresholdBps: Int = 500,
    val minTradeMinor: Long = 0L,
    val updatedAt: String,
)

@Serializable
data class CsvImportPresetRecord(
    val id: String,
    val name: String,
    val brokerCode: String? = null,
    val delimiter: String = ",",
    val encoding: String = "utf-8",
    val headerRowIndex: Int = 0,
    val columnMappingJson: String,
    val defaultMarket: String? = null,
    val defaultCurrency: String? = null,
    val dateFormat: String = "YYYY-MM-DD",
    val isBuiltin: Boolean = false,
    val archived: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class SyncCursorRecord(
    val transportId: String,
    val remoteActorId: String,
    val remoteActorEpoch: Int = 1,
    val receivedSeq: Long = 0L,
    val validatedSeq: Long = 0L,
    val appliedSeq: Long = 0L,
    val pendingCount: Int = 0,
    val acknowledgedSeq: Long = 0L,
    val remoteChangeToken: String? = null,
    val lastCheckpointId: String? = null,
    val lastCheckpointAckedAt: String? = null,
    val updatedAt: String,
)

@Immutable
@Serializable
data class SyncConflictRecord(
    val conflictId: String,
    val conflictKind: String,
    val bucketType: String,
    val bucketKey: String,
    val entityType: String? = null,
    val entityId: String? = null,
    val accountId: String? = null,
    val instrumentId: String? = null,
    val currency: String? = null,
    val baselineOpId: String? = null,
    val conflictingOpIdsJson: String,
    val detailsJson: String = "{}",
    val localCommittedImpacted: Boolean = false,
    val status: String = "open", // "open" | "escalated" | "resolved"
    val resolutionOpId: String? = null,
    val resolvedDecisionJson: String? = null,
    val detectedAt: String,
    val resolvedAt: String? = null,
)

@Immutable
@Serializable
data class TrustedDeviceRecord(
    val deviceId: String,
    val ledgerId: String,
    val displayName: String,
    val platform: String,
    val ed25519PublicKeyB64: String,
    val x25519PublicKeyB64: String,
    val currentActorEpoch: Int = 1,
    val minKeyEpoch: Int = 1,
    val maxKeyEpoch: Int = 1,
    val status: String = "active",
    val pairedAt: String,
    val lastSeenAt: String? = null,
    val revokedAt: String? = null,
)

@Immutable
@Serializable
data class SyncTransportConfigRecord(
    val transportId: String,
    val enabled: Boolean = false,
    val configJson: String = "{}",
    val lastSyncAt: String? = null,
    val lastStatus: String = "idle",
    val lastErrorCode: String? = null,
    val updatedAt: String,
)

@Serializable
data class QuoteSnapshotRecord(
    val instrumentId: String,
    val source: String,
    val originalSymbol: String,
    val market: String,
    val currency: String,
    val priceUnit: String,
    val priceScaled: Long,
    val prevCloseScaled: Long? = null,
    val changeBps: Int? = null,
    val priceType: String = "spot",
    val marketTradeDate: String,
    val observedAt: String = "unknown",
    val firstAvailableAt: String,
    val fetchedAt: String,
    val quality: String = "live",
)

@Serializable
data class FxSnapshotRecord(
    val pair: String,
    val fromCurrency: String,
    val toCurrency: String,
    val rateMicros: Long,
    val source: String,
    val isCnhOffshore: Boolean = false,
    val referenceType: String = "market_spot",
    val observedAt: String = "unknown",
    val firstAvailableAt: String,
    val fetchedAt: String,
    val quality: String = "live",
)

@Serializable
data class QuoteHistoryRecord(
    val id: String,
    val instrumentId: String,
    val marketTradeDate: String,
    val observedAt: String = "unknown",
    val firstAvailableAt: String,
    val priceScaled: Long,
    val prevCloseScaled: Long? = null,
    val currency: String,
    val priceUnit: String,
    val priceType: String = "close",
    val source: String,
)

@Serializable
data class FxHistoryRecord(
    val pair: String,
    val rateDate: String,
    val rateMicros: Long,
    val source: String,
    val isCnhOffshore: Boolean = false,
    val observedAt: String = "unknown",
    val firstAvailableAt: String,
    val isManual: Boolean = false,
)

@Serializable
enum class SyncBadgeStatus {
    OFFLINE_LOCAL,
    SYNCING,
    SYNCED,
    PENDING_CHANGES,
    CONFLICT,
    ERROR,
    KEYSTORE_LOCKED,
}

@Immutable
@Serializable
data class ActivityPageItem(
    val event: LedgerEventRecord,
    val accountId: String,
    val accountName: String,
    val symbol: String? = null,
    val assetName: String? = null,
    val market: String? = null,
    val quantityScaled: Long? = null,
    val unitPriceScaled: Long? = null,
    val grossAmountMinor: Long = 0L,
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val currency: String = "CNY",
    val cashDeltaMinor: Long = 0L,
    val isReversed: Boolean = false,
    val isQuarantined: Boolean = false,
)
