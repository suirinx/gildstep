package io.github.suirinx.gildstep.broker

import io.github.suirinx.gildstep.domain.money.MoneyMath
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.Serializable

@Serializable
enum class BrokerProviderId {
    SCHWAB,
    IBKR_FLEX,
    IBKR_LIVE,
}

@Serializable
enum class BrokerOrderSide {
    BUY,
    SELL,
}

@Serializable
enum class BrokerOrderType {
    MARKET,
    LIMIT,
    STOP,
    STOP_LIMIT,
}

@Serializable
enum class BrokerOrderTif {
    DAY,
    GTC,
}

@Serializable
data class BrokerOrderDraft(
    val provider: BrokerProviderId = BrokerProviderId.SCHWAB,
    val accountId: String = "",
    val symbol: String = "",
    val side: BrokerOrderSide = BrokerOrderSide.BUY,
    val orderType: BrokerOrderType = BrokerOrderType.LIMIT,
    val quantityDecimal: String = "",
    val limitPriceDecimal: String? = null,
    val stopPriceDecimal: String? = null,
    val tif: BrokerOrderTif = BrokerOrderTif.DAY,
)

@Serializable
data class BrokerOrderPreviewResult(
    val provider: BrokerProviderId,
    val accountId: String,
    val symbol: String,
    val side: BrokerOrderSide,
    val orderType: BrokerOrderType,
    val quantityDecimal: String,
    val orderAmountUsd: Double? = null,
    val commissionUsd: Double? = null,
    val estimatedTotalUsd: Double? = null,
    val commissionEstimate: String? = null,
    val warnings: List<String> = emptyList(),
    val canSubmit: Boolean = true,
    val frozenDraft: BrokerOrderDraft? = null,
    val resolvedConid: Long? = null,
    val resolvedExchange: String? = null,
    val resolvedCurrency: String? = null,
    val hasBlockingError: Boolean = false,
    val previewVersion: Long = 0L,
    val sessionVersion: Long = 0L,
    val endpointFingerprint: String = "",
    val expiresAtEpochMs: Long = 0L,
)

@Serializable
data class PendingIbkrReply(
    val replyId: String,
    val replyMessages: List<String> = emptyList(),
    val frozenDraft: BrokerOrderDraft,
    val resolvedConid: Long? = null,
    val resolvedExchange: String? = null,
    val resolvedCurrency: String? = null,
    val accountId: String,
    val sessionVersion: Long,
    val endpointFingerprint: String = "",
    val expiresAtEpochMs: Long,
)

@Serializable
data class BrokerOrderReceipt(
    val provider: BrokerProviderId,
    val accountId: String,
    val orderId: String,
    val status: String,
    val symbol: String,
    val side: BrokerOrderSide,
    val orderType: BrokerOrderType,
    val quantityDecimal: String,
    val submittedAtUtc: String,
    val replyId: String? = null,
    val replyMessage: String? = null,
    val filledQuantityDecimal: String? = null,
    val avgFillPriceDecimal: String? = null,
    val feeMinor: Long = 0L,
    val fillDateIso: String? = null,
    val executionId: String? = null,
    val resolvedConid: Long? = null,
    val verifiedExecutions: List<BrokerExecutionFillItem> = emptyList(),
    val requiresReconciliation: Boolean = false,
) {
    /**
     * Strictly true ONLY for broker-verified filled executions with authoritative execution identities
     * (never synthetic aggregate fills requiring reconciliation), positive filled qty, and positive fill price.
     */
    val isVerifiedFilledExecution: Boolean
        get() {
            if (requiresReconciliation || provider == BrokerProviderId.IBKR_FLEX ||
                orderId.isBlank() || accountId.isBlank() || symbol.isBlank() || feeMinor < 0L
            ) return false
            val st = status.trim().uppercase(Locale.US)
            if (st !in setOf("FILLED", "EXECUTED")) return false
            fun isExecutionId(id: String): Boolean =
                id.isNotEmpty() && !id.startsWith("ibkr-ord-") && !id.startsWith("schwab-agg:")
            val fq = BrokerParsingUtils.parseStrictOrderDecimal(filledQuantityDecimal) ?: return false
            val fp = BrokerParsingUtils.parseStrictOrderDecimal(avgFillPriceDecimal) ?: return false
            val ordered = BrokerParsingUtils.parseStrictOrderDecimal(quantityDecimal) ?: return false
            if (fq.signum() <= 0 || fp.signum() <= 0 || fq.compareTo(ordered) != 0) return false
            if (verifiedExecutions.isEmpty()) {
                return isExecutionId(executionId?.trim().orEmpty()) &&
                    runCatching { LocalDate.parse(fillDateIso.orEmpty()) }.isSuccess
            }

            val seenIds = hashSetOf<String>()
            var total = BigDecimal.ZERO
            var notional = BigDecimal.ZERO
            var totalFees = 0L
            for (fill in verifiedExecutions) {
                if (fill.orderId != orderId || !fill.accountId.equals(accountId, ignoreCase = true) ||
                    !fill.symbol.equals(symbol, ignoreCase = true) || !fill.side.equals(side.name, ignoreCase = true) ||
                    (resolvedConid != null && fill.conid != resolvedConid) ||
                    runCatching { LocalDate.parse(fill.fillDateIso) }.isFailure ||
                    fill.feeMinor < 0L || fill.feeMinor > Long.MAX_VALUE - totalFees
                ) return false
                val id = fill.executionId.trim()
                if (!fill.authoritative || !isExecutionId(id) || !seenIds.add(id)) return false
                val qty = BrokerParsingUtils.parseStrictOrderDecimal(fill.filledQuantityDecimal) ?: return false
                val price = BrokerParsingUtils.parseStrictOrderDecimal(fill.avgFillPriceDecimal) ?: return false
                if (qty.signum() <= 0 || price.signum() <= 0) return false
                total = total.add(qty)
                notional = notional.add(qty.multiply(price))
                totalFees += fill.feeMinor
            }
            return total.compareTo(fq) == 0 && totalFees == feeMinor &&
                notional.divide(total, 4, RoundingMode.HALF_EVEN).compareTo(fp) == 0
        }
}

@Serializable
enum class IbkrLiveConnectionMode {
    OAUTH2_DIRECT,
    CLIENT_PORTAL_GATEWAY,
}

@Serializable
data class IbkrLiveConfig(
    val mode: IbkrLiveConnectionMode = IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY,
    val gatewayBaseUrl: String = "https://localhost:5000",
    val allowSelfSignedLanCert: Boolean = false,
    val pinnedCertSha256: String = "",
    val oauthClientId: String = "",
    val oauthKeyId: String = "",
    val accountId: String = "",
)

@Serializable
enum class BrokerPriceHistoryInterval(
    val apiPeriodType: String,
    val apiPeriod: Int,
    val apiFrequencyType: String,
    val apiFrequency: Int,
    val label: String,
) {
    M1(apiPeriodType = "day", apiPeriod = 1, apiFrequencyType = "minute", apiFrequency = 1, label = "1m"),
    M5(apiPeriodType = "day", apiPeriod = 5, apiFrequencyType = "minute", apiFrequency = 5, label = "5m"),
    M15(apiPeriodType = "day", apiPeriod = 10, apiFrequencyType = "minute", apiFrequency = 15, label = "15m"),
    M30(apiPeriodType = "day", apiPeriod = 10, apiFrequencyType = "minute", apiFrequency = 30, label = "30m"),
    D1(apiPeriodType = "year", apiPeriod = 1, apiFrequencyType = "daily", apiFrequency = 1, label = "1D"),
    W1(apiPeriodType = "year", apiPeriod = 5, apiFrequencyType = "weekly", apiFrequency = 1, label = "1W"),
    MO1(apiPeriodType = "year", apiPeriod = 10, apiFrequencyType = "monthly", apiFrequency = 1, label = "1M"),
}

class BrokerReadOnlyLockedException(
    val errorCode: String = "ORDER_LIMIT_ZERO_LOCKED",
    override val message: String = "Broker order submission is locked (Order Limit = 0)",
) : IllegalStateException(message)

class BrokerApiException(
    val errorCode: String,
    override val message: String,
    val httpStatus: Int? = null,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

@Serializable
data class BrokerPositionItem(
    val symbol: String,
    val assetName: String,
    val assetType: String,
    val market: String = "US",
    val currency: String = "USD",
    val quantityScaled: Long,
    val averagePriceScaled: Long,
    val marketPriceScaled: Long? = null,
    val marketValueMinor: Long? = null,
    val unrealizedPnlMinor: Long? = null,
    val underlyingSymbol: String? = null,
    val optionType: String? = null,
    val strikePriceScaled: Long? = null,
    val expirationDate: String? = null,
    val multiplier: Int = 1,
)

@Serializable
data class BrokerAccountSnapshot(
    val provider: BrokerProviderId,
    val accountId: String,
    val accountHash: String = "",
    val accountName: String,
    val currency: String = "USD",
    val netLiquidationMinor: Long = 0L,
    val cashBalanceMinor: Long = 0L,
    val buyingPowerMinor: Long = 0L,
    val maintenanceRequirementMinor: Long = 0L,
    val excessLiquidityMinor: Long = 0L,
    val positions: List<BrokerPositionItem> = emptyList(),
    val fetchedAtUtc: String,
    val hasNetLiquidation: Boolean = true,
    val hasCashBalance: Boolean = true,
    val hasBuyingPower: Boolean = true,
    val positionsTruncated: Boolean = false,
) {
    val netLiquidationMinorOpt: Long? get() = if (hasNetLiquidation) netLiquidationMinor else null
    val cashBalanceMinorOpt: Long? get() = if (hasCashBalance) cashBalanceMinor else null
    val buyingPowerMinorOpt: Long? get() = if (hasBuyingPower) buyingPowerMinor else null
}

@Serializable
data class BrokerTransactionItem(
    val externalId: String,
    val provider: BrokerProviderId,
    val accountId: String,
    val eventType: String,
    val businessDate: String,
    val symbol: String? = null,
    val assetName: String? = null,
    val assetType: String? = null,
    val market: String = "US",
    val currency: String = "USD",
    val quantityScaled: Long? = null,
    val unitPriceScaled: Long? = null,
    val grossAmountMinor: Long,
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val note: String? = null,
    val secondaryExternalIds: List<String> = emptyList(),
    val namespacedExternalIds: List<String> = emptyList(),
    val externalIdAuthoritative: Boolean = true,
)

@Serializable
data class BrokerWorkingOrderItem(
    val orderId: String,
    val symbol: String,
    val side: String,
    val orderType: String,
    val status: String,
    val quantityScaled: Long,
    val filledQuantityScaled: Long = 0L,
    val limitPriceScaled: Long? = null,
    val enteredTimeUtc: String = "",
    val accountId: String = "",
    val conid: Long? = null,
    val secType: String = "UNKNOWN",
    val isSupportedSingleLegEquity: Boolean = true,
) {
    val isCancellable: Boolean
        get() = status.trim().uppercase(Locale.US) in CANCELLABLE_ORDER_STATUSES &&
            side.trim().uppercase(Locale.US) in setOf("BUY", "SELL") &&
            isSupportedSingleLegEquity

    companion object {
        private val CANCELLABLE_ORDER_STATUSES = setOf(
            "WORKING",
            "SUBMITTED",
            "PRESUBMITTED",
            "PENDING_SUBMIT",
            "PENDING_ACTIVATION",
            "QUEUED",
            "ACCEPTED",
            "PARTIALLY_FILLED",
            "AWAITING_PARENT_ORDER",
            "AWAITING_CONDITION",
            "AWAITING_MANUAL_REVIEW",
        )
    }
}

@Serializable
data class BrokerOrderCancelResult(
    val status: String, // "CANCEL_REQUESTED" | "CANCELLED" | "UNVERIFIED_RECONCILE_REQUIRED"
    val orderId: String,
    val accountId: String,
    val message: String? = null,
)

@Serializable
data class BrokerExecutionFillItem(
    val executionId: String,
    val orderId: String,
    val accountId: String,
    val symbol: String,
    val side: String,
    val filledQuantityDecimal: String,
    val avgFillPriceDecimal: String,
    val feeMinor: Long = 0L,
    val fillDateIso: String,
    val filledAtEpochMs: Long = 0L,
    val conid: Long? = null,
    val orderRef: String? = null,
    val authoritative: Boolean = true,
)

@Serializable
data class SchwabReadableScopes(
    val accountsAndBalances: Boolean = true,
    val positions: Boolean = true,
    val orders: Boolean = true,
    val transactions: Boolean = true,
    val quotes: Boolean = false,
    val priceHistory: Boolean = false,
    val optionChains: Boolean = true,
    val movers: Boolean = false,
    val marketHours: Boolean = false,
    val instrumentsAndFundamentals: Boolean = false,
)

@Serializable
data class IbkrGatewayReadableScopes(
    val accountsAndBalances: Boolean = true,
    val positions: Boolean = true,
    val orders: Boolean = true,
    val executionsAndTrades: Boolean = true,
    val quotes: Boolean = false,
    val priceHistory: Boolean = false,
    val contractInfo: Boolean = true,
    val fyiNotifications: Boolean = false,
)

@Serializable
data class IbkrFlexReadableScopes(
    val openPositions: Boolean = true,
    val trades: Boolean = true,
    val cashTransactions: Boolean = true,
    val corporateActions: Boolean = true,
    val accountSummary: Boolean = true,
)

@Serializable
data class BrokerReadableScopesConfig(
    val schwab: SchwabReadableScopes = SchwabReadableScopes(),
    val ibkrGateway: IbkrGatewayReadableScopes = IbkrGatewayReadableScopes(),
    val ibkrFlex: IbkrFlexReadableScopes = IbkrFlexReadableScopes(),
) {
    companion object {
        fun defaults(): BrokerReadableScopesConfig = BrokerReadableScopesConfig()

        fun allReadable(): BrokerReadableScopesConfig = BrokerReadableScopesConfig(
            schwab = SchwabReadableScopes(
                accountsAndBalances = true,
                positions = true,
                orders = true,
                transactions = true,
                quotes = true,
                priceHistory = true,
                optionChains = true,
                movers = true,
                marketHours = true,
                instrumentsAndFundamentals = true,
            ),
            ibkrGateway = IbkrGatewayReadableScopes(
                accountsAndBalances = true,
                positions = true,
                orders = true,
                executionsAndTrades = true,
                quotes = true,
                priceHistory = true,
                contractInfo = true,
                fyiNotifications = true,
            ),
            ibkrFlex = IbkrFlexReadableScopes(
                openPositions = true,
                trades = true,
                cashTransactions = true,
                corporateActions = true,
                accountSummary = true,
            ),
        )

        fun reconcileOnly(): BrokerReadableScopesConfig = BrokerReadableScopesConfig(
            schwab = SchwabReadableScopes(
                accountsAndBalances = true,
                positions = true,
                orders = true,
                transactions = true,
                quotes = false,
                priceHistory = false,
                optionChains = false,
                movers = false,
                marketHours = false,
                instrumentsAndFundamentals = false,
            ),
            ibkrGateway = IbkrGatewayReadableScopes(
                accountsAndBalances = true,
                positions = true,
                orders = true,
                executionsAndTrades = true,
                quotes = false,
                priceHistory = false,
                contractInfo = true,
                fyiNotifications = false,
            ),
            ibkrFlex = IbkrFlexReadableScopes(
                openPositions = true,
                trades = true,
                cashTransactions = true,
                corporateActions = true,
                accountSummary = true,
            ),
        )
    }
}

@Serializable
data class BrokerMoverItem(
    val symbol: String,
    val description: String = "",
    val lastPriceScaled: Long? = null,
    val changeBps: Int? = null,
    val volume: Long? = null,
    val direction: String = "",
)

@Serializable
data class BrokerMarketHoursItem(
    val marketType: String,
    val productName: String = "",
    val isOpen: Boolean = false,
    val dateIso: String = "",
    val regularHoursLabel: String = "",
)

@Serializable
data class BrokerFundamentalSnapshot(
    val symbol: String,
    val description: String = "",
    val exchange: String = "",
    val peRatio: Double? = null,
    val eps: Double? = null,
    val divYieldPct: Double? = null,
    val marketCapUsd: Double? = null,
    val week52High: Double? = null,
    val week52Low: Double? = null,
)

@Serializable
data class IbkrFyiNotificationItem(
    val id: String,
    val title: String,
    val body: String = "",
    val timestampUtc: String = "",
    val unread: Boolean = true,
)

@Serializable
data class BrokerReadableFeedSnapshot(
    val provider: BrokerProviderId,
    val moversStatus: String = "not_requested",
    val movers: List<BrokerMoverItem> = emptyList(),
    val marketHoursStatus: String = "not_requested",
    val marketHours: List<BrokerMarketHoursItem> = emptyList(),
    val fundamentalsStatus: String = "not_requested",
    val fundamentals: BrokerFundamentalSnapshot? = null,
    val executionsStatus: String = "not_requested",
    val executions: List<BrokerExecutionFillItem> = emptyList(),
    val fyiStatus: String = "not_requested",
    val fyiUnreadCount: Int = 0,
    val fyiNotifications: List<IbkrFyiNotificationItem> = emptyList(),
    val unsupportedCapabilities: List<String> = emptyList(),
    val fetchedAtUtc: String = "",
)

@Serializable
data class BrokerExtendedQuote(
    val symbol: String,
    val assetName: String,
    val currency: String = "USD",
    val lastPriceScaled: Long,
    val prevCloseScaled: Long? = null,
    val bidPriceScaled: Long? = null,
    val askPriceScaled: Long? = null,
    val volume: Long? = null,
    val preMarketPriceScaled: Long? = null,
    val preMarketChangeBps: Int? = null,
    val afterHoursPriceScaled: Long? = null,
    val afterHoursChangeBps: Int? = null,
    val peRatioMillis: Long? = null,
    val divYieldBps: Int? = null,
    val week52HighScaled: Long? = null,
    val week52LowScaled: Long? = null,
    val epsMinor: Long? = null,
    val marketCapMinor: Long? = null,
    val marketTradeDate: String,
    val fetchedAtUtc: String,
)

@Serializable
data class BrokerOptionContract(
    val contractSymbol: String,
    val underlyingSymbol: String,
    val putCall: String,
    val expirationDate: String,
    val strikePriceScaled: Long,
    val bidScaled: Long? = null,
    val askScaled: Long? = null,
    val markScaled: Long? = null,
    val impliedVolatilityBps: Int? = null,
    val deltaMillis: Int? = null,
    val gammaMillis: Int? = null,
    val thetaMillis: Int? = null,
    val vegaMillis: Int? = null,
    val openInterest: Long = 0L,
    val volume: Long = 0L,
    val inTheMoney: Boolean = false,
)

@Serializable
data class BrokerOptionChainSnapshot(
    val underlyingSymbol: String,
    val underlyingPriceScaled: Long? = null,
    val expirationDates: List<String>,
    val calls: List<BrokerOptionContract>,
    val puts: List<BrokerOptionContract>,
    val fetchedAtUtc: String,
)

@Serializable
data class BrokerPriceHistoryBar(
    val timestampEpochMs: Long,
    val dateIso: String,
    val openScaled: Long,
    val highScaled: Long,
    val lowScaled: Long,
    val closeScaled: Long,
    val volume: Long,
)

@Serializable
data class BrokerPriceHistoryResponse(
    val symbol: String,
    val interval: BrokerPriceHistoryInterval,
    val bars: List<BrokerPriceHistoryBar>,
    val fetchedAtUtc: String,
)

data class BrokerConnectionStatus(
    val provider: BrokerProviderId,
    val connected: Boolean,
    val accountLabel: String? = null,
    val tokenExpiresAtEpochMs: Long? = null,
    val lastError: String? = null,
)

internal data class ParsedOccOptionSymbol(
    val underlyingSymbol: String,
    val expirationDate: String,
    val putCall: String,
    val strikePriceScaled: Long,
)

/**
 * Deterministic fixed-point numeric, date, URL, and OCC option parsing helpers shared by
 * [AndroidSchwabClient] and [AndroidIbkrFlexClient].
 *
 * Uses exact [BigDecimal] + Banker's Rounding (`RoundingMode.HALF_EVEN`) aligned with
 * [MoneyMath.PRICE_SCALE], [MoneyMath.QTY_SCALE], and [MoneyMath.currencyDecimals].
 */
internal object BrokerParsingUtils {

    private val LONG_MIN_BI = BigInteger.valueOf(Long.MIN_VALUE)
    private val LONG_MAX_BI = BigInteger.valueOf(Long.MAX_VALUE)
    private val INT_MIN_BI = BigInteger.valueOf(Int.MIN_VALUE.toLong())
    private val INT_MAX_BI = BigInteger.valueOf(Int.MAX_VALUE.toLong())
    private val SENTINEL_ABS_THRESHOLD = BigDecimal("900")
    private val IV_PERCENT_THRESHOLD = BigDecimal("2")
    private val SAFE_PATH_SEGMENT_RE = Regex("^[A-Za-z0-9._~-]{1,256}$")
    private val STRICT_ORDER_DECIMAL_RE = Regex("^\\d+(?:\\.\\d+)?$")
    private val POSITIVE_NUMERIC_ORDER_ID_RE = Regex("^[1-9][0-9]{0,19}$")
    private val OCC_OPTION_RE = Regex("^([A-Z]{1,6})\\s*(\\d{2})(\\d{2})(\\d{2})([CP])(\\d{8})$")
    private val ISO_DATE_PREFIX_RE = Regex("^(\\d{4}-\\d{2}-\\d{2}).*$")
    private val COMPACT_DATE_PREFIX_RE = Regex("^(\\d{4})(\\d{2})(\\d{2})(?:[;T\\s].*)?$")
    private val US_SLASH_DATE_RE = Regex("^(\\d{1,2})/(\\d{1,2})/(\\d{4}).*$")
    private val LEADING_ISIN_TICKER_RE = Regex("^([A-Z0-9.]{1,10})\\([A-Z0-9]{9,12}\\)")
    internal val US_EASTERN_ZONE: ZoneId = ZoneId.of("America/New_York")
    private val ISO_DATE_FMT: DateTimeFormatter = DateTimeFormatter.ISO_LOCAL_DATE

    /**
     * Strict live-order decimal parser (P0-7):
     * Accepts ONLY ASCII unsigned decimal strings matching `^\d+(\.\d{1,maxDecimals})?$`,
     * strictly `> 0` and `<= maxValue`. Rejects commas (`"1,5"`), spaces, underscores,
     * currency symbols, scientific notation, negatives, zero, and overflow.
     */
    fun parseStrictOrderDecimal(
        raw: String?,
        maxDecimals: Int = 4,
        maxValue: BigDecimal = BigDecimal("1000000000"),
    ): BigDecimal? {
        if (raw == null) return null
        val trimmed = raw.trim()
        if (!STRICT_ORDER_DECIMAL_RE.matches(trimmed)) return null
        val dotIdx = trimmed.indexOf('.')
        if (dotIdx >= 0 && (trimmed.length - dotIdx - 1) > maxDecimals) return null
        val bd = try {
            BigDecimal(trimmed)
        } catch (_: NumberFormatException) {
            return null
        }
        if (bd.signum() <= 0 || bd > maxValue) return null
        return bd
    }

    /**
     * Validates a single-order broker numeric ID (`^[1-9][0-9]{0,19}$`), explicitly
     * rejecting IBKR reserved cancel-all `-1`, `0`, and non-numeric strings (P0-3).
     */
    fun isValidPositiveNumericOrderId(raw: String?): Boolean {
        val trimmed = raw?.trim() ?: return false
        return POSITIVE_NUMERIC_ORDER_ID_RE.matches(trimmed)
    }

    fun parseBigDecimal(raw: String?): BigDecimal? {
        if (raw == null) return null
        val trimmed = raw.trim()
        if (trimmed.isEmpty() ||
            trimmed.equals("null", ignoreCase = true) ||
            trimmed.equals("NaN", ignoreCase = true) ||
            trimmed.equals("Infinity", ignoreCase = true) ||
            trimmed.equals("-Infinity", ignoreCase = true) ||
            trimmed == "--"
        ) {
            return null
        }
        val cleaned = MoneyMath.sanitizeNumericInput(trimmed)
        if (cleaned.isEmpty()) return null
        return try {
            BigDecimal(cleaned)
        } catch (_: NumberFormatException) {
            null
        }
    }

    fun parsePriceScaled(raw: String?): Long? {
        val bd = parseBigDecimal(raw) ?: return null
        return scaleToLongHalfEven(bd, MoneyMath.PRICE_DECIMALS)
    }

    fun parseQuantityScaled(raw: String?): Long? {
        val bd = parseBigDecimal(raw) ?: return null
        return scaleToLongHalfEven(bd, MoneyMath.QTY_DECIMALS)
    }

    fun parseMinorUnits(raw: String?, currency: String = "USD"): Long? {
        val bd = parseBigDecimal(raw) ?: return null
        val decimals = MoneyMath.currencyDecimals(currency)
        return scaleToLongHalfEven(bd, decimals)
    }

    fun parseLong(raw: String?): Long? {
        val bd = parseBigDecimal(raw) ?: return null
        return scaleToLongHalfEven(bd, 0)
    }

    fun parseMillisLong(raw: String?): Long? {
        val bd = parseBigDecimal(raw) ?: return null
        return scaleToLongHalfEven(bd, 3)
    }

    fun parseGreekMillisInt(raw: String?): Int? {
        val bd = parseBigDecimal(raw) ?: return null
        if (bd.abs() >= SENTINEL_ABS_THRESHOLD) return null
        return scaleToIntHalfEven(bd, 3)
    }

    /**
     * Converts a percentage point figure (e.g. `0.52` meaning `0.52%`, or `-1.35` meaning `-1.35%`)
     * into basis points (`52`, `-135`).
     */
    fun parsePercentToBps(raw: String?): Int? {
        val bd = parseBigDecimal(raw) ?: return null
        return scaleToIntHalfEven(bd, 2)
    }

    /**
     * Converts Schwab option implied volatility into basis points.
     * Supports both percentage points (e.g. `28.45` -> `2845` bps) and decimal ratio (`0.2845` -> `2845` bps),
     * while rejecting Schwab's `-999.0` sentinel.
     */
    fun parseImpliedVolatilityToBps(raw: String?): Int? {
        val bd = parseBigDecimal(raw) ?: return null
        if (bd.signum() < 0) return null
        return if (bd > IV_PERCENT_THRESHOLD) {
            scaleToIntHalfEven(bd, 2)
        } else {
            scaleToIntHalfEven(bd, 4)
        }
    }

    fun computeChangeBps(currentScaled: Long, referenceScaled: Long?): Int? {
        if (referenceScaled == null || referenceScaled <= 0L) return null
        val diff = BigInteger.valueOf(currentScaled).subtract(BigInteger.valueOf(referenceScaled))
        val bps = MoneyMath.mulDivHalfEven(
            diff,
            BigInteger.valueOf(MoneyMath.BPS_SCALE),
            BigInteger.valueOf(referenceScaled),
        )
        if (bps < INT_MIN_BI || bps > INT_MAX_BI) return null
        return bps.toInt()
    }

    fun calcGrossMinor(
        quantityScaled: Long,
        unitPriceScaled: Long,
        multiplier: Int = 1,
        currency: String = "USD",
    ): Long {
        val safeMult = if (multiplier > 0) multiplier.toLong() else 1L
        val factor = BigInteger.valueOf(MoneyMath.currencyMinorFactor(currency))
        val num = BigInteger.valueOf(kotlin.math.abs(quantityScaled))
            .multiply(BigInteger.valueOf(kotlin.math.abs(unitPriceScaled)))
            .multiply(BigInteger.valueOf(safeMult))
            .multiply(factor)
        val denom = BigInteger.valueOf(MoneyMath.QTY_SCALE)
            .multiply(BigInteger.valueOf(MoneyMath.PRICE_SCALE))
        return bigIntegerToLongOrNull(MoneyMath.mulDivHalfEven(num, BigInteger.ONE, denom)) ?: 0L
    }

    fun deriveUnitPriceScaled(
        marketValueMinor: Long?,
        quantityScaled: Long,
        multiplier: Int = 1,
        currency: String = "USD",
    ): Long? {
        if (marketValueMinor == null || quantityScaled == 0L) return null
        val safeMult = if (multiplier > 0) multiplier.toLong() else 1L
        val factor = BigInteger.valueOf(MoneyMath.currencyMinorFactor(currency))
        val num = BigInteger.valueOf(kotlin.math.abs(marketValueMinor))
            .multiply(BigInteger.valueOf(MoneyMath.PRICE_SCALE))
            .multiply(BigInteger.valueOf(MoneyMath.QTY_SCALE))
        val denom = BigInteger.valueOf(kotlin.math.abs(quantityScaled))
            .multiply(BigInteger.valueOf(safeMult))
            .multiply(factor)
        if (denom == BigInteger.ZERO) return null
        return bigIntegerToLongOrNull(MoneyMath.mulDivHalfEven(num, BigInteger.ONE, denom))
    }

    fun normalizeBrokerDate(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null

        fun validated(date: String): String? = runCatching { LocalDate.parse(date).toString() }.getOrNull()
        ISO_DATE_PREFIX_RE.matchEntire(trimmed)?.let { m ->
            return validated(m.groupValues[1])
        }
        COMPACT_DATE_PREFIX_RE.matchEntire(trimmed)?.let { m ->
            return validated("${m.groupValues[1]}-${m.groupValues[2]}-${m.groupValues[3]}")
        }
        US_SLASH_DATE_RE.matchEntire(trimmed)?.let { m ->
            val month = m.groupValues[1].padStart(2, '0')
            val day = m.groupValues[2].padStart(2, '0')
            val year = m.groupValues[3]
            return validated("$year-$month-$day")
        }
        return null
    }

    fun epochMsToTradeDate(epochMs: Long?, zone: ZoneId = US_EASTERN_ZONE): String {
        if (epochMs == null || epochMs <= 0L) {
            return LocalDate.now(ZoneOffset.UTC).format(ISO_DATE_FMT)
        }
        return Instant.ofEpochMilli(epochMs).atZone(zone).toLocalDate().format(ISO_DATE_FMT)
    }

    fun parseOccOptionSymbol(rawSymbol: String): ParsedOccOptionSymbol? {
        val normalized = rawSymbol.trim().uppercase(Locale.US)
        val match = OCC_OPTION_RE.matchEntire(normalized) ?: return null
        val underlying = match.groupValues[1]
        val yy = match.groupValues[2]
        val mm = match.groupValues[3]
        val dd = match.groupValues[4]
        val cp = if (match.groupValues[5] == "P") "PUT" else "CALL"
        val strikeRawThousandths = match.groupValues[6].toLongOrNull() ?: return null
        // OCC strike is 5 integer digits + 3 fractional digits (1/1000 USD); PRICE_SCALE is 1e6 -> multiply by 1000
        val strikePriceScaled = strikeRawThousandths * 1_000L
        return ParsedOccOptionSymbol(
            underlyingSymbol = underlying,
            expirationDate = "20$yy-$mm-$dd",
            putCall = cp,
            strikePriceScaled = strikePriceScaled,
        )
    }

    fun extractLeadingTickerFromDescription(description: String?): String? {
        val trimmed = description?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        return LEADING_ISIN_TICKER_RE.find(trimmed)?.groupValues?.getOrNull(1)
    }

    fun inferMarket(symbol: String, exchange: String?, currency: String): String {
        val ex = exchange?.trim()?.uppercase(Locale.US).orEmpty()
        val cur = currency.trim().uppercase(Locale.US)
        return when {
            ex.contains("SEHK") && !ex.contains("NTL") && !ex.contains("SZSE") -> "HK"
            ex.contains("SEHKNTL") || ex.contains("SEHKSZSE") || ex == "SSE" || ex == "SZSE" -> "CN"
            ex == "TSEJ" || ex == "TSE" && cur == "JPY" -> "JP"
            ex == "LSE" || ex == "LSEETF" -> "UK"
            cur == "HKD" -> "HK"
            cur == "CNY" || cur == "CNH" -> "CN"
            cur == "JPY" -> "JP"
            cur == "GBP" -> "UK"
            cur == "EUR" -> "EU"
            symbol.endsWith(".HK", ignoreCase = true) -> "HK"
            else -> "US"
        }
    }

    fun normalizeCurrency(raw: String?, fallback: String = "USD"): String {
        val trimmed = raw?.trim()?.uppercase(Locale.US).orEmpty()
        return if (trimmed.length == 3 && trimmed.all { it in 'A'..'Z' }) trimmed else fallback
    }

    fun normalizeOptionPutCall(raw: String?): String? {
        return when (raw?.trim()?.uppercase(Locale.US)) {
            "C", "CALL" -> "CALL"
            "P", "PUT" -> "PUT"
            else -> null
        }
    }

    fun assertSafePathSegment(segment: String, label: String): String {
        val trimmed = segment.trim()
        if (!SAFE_PATH_SEGMENT_RE.matches(trimmed)) {
            throw BrokerApiException(
                errorCode = "INVALID_PARAMETER",
                message = "Invalid broker $label format",
            )
        }
        return trimmed
    }

    fun urlEncode(value: String): String = URLEncoder.encode(value, "UTF-8")

    fun urlDecodeQueryComponent(value: String): String =
        URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")

    fun redactUrlForLog(rawUrl: String): String {
        return try {
            val uri = URI(rawUrl.trim())
            val scheme = uri.scheme ?: "https"
            val host = uri.host ?: "unknown"
            val portPart = if (uri.port != -1) ":${uri.port}" else ""
            val path = uri.rawPath.orEmpty()
            "$scheme://$host$portPart$path"
        } catch (_: Exception) {
            "[invalid-url]"
        }
    }

    private fun scaleToLongHalfEven(value: BigDecimal, decimals: Int): Long? {
        return try {
            val scaled = value.movePointRight(decimals).setScale(0, RoundingMode.HALF_EVEN)
            bigIntegerToLongOrNull(scaled.toBigInteger())
        } catch (_: ArithmeticException) {
            null
        }
    }

    private fun scaleToIntHalfEven(value: BigDecimal, decimals: Int): Int? {
        return try {
            val scaled = value.movePointRight(decimals).setScale(0, RoundingMode.HALF_EVEN).toBigInteger()
            if (scaled < INT_MIN_BI || scaled > INT_MAX_BI) null else scaled.toInt()
        } catch (_: ArithmeticException) {
            null
        }
    }

    private fun bigIntegerToLongOrNull(value: BigInteger): Long? {
        if (value < LONG_MIN_BI || value > LONG_MAX_BI) return null
        return value.toLong()
    }
}
