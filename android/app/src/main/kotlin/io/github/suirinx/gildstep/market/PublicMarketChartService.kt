package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

@Serializable
enum class PublicChartInterval(
    val code: String,
    val labelZh: String,
    val labelEn: String,
    val eastMoneyKlt: Int,
    val yahooInterval: String,
    val yahooRange: String,
    val eastMoneyLimit: Int = 360,
    val tencentPeriod: String? = "day",
) {
    M5("5m", "5分", "5m", 5, "5m", "5d", 180, null),
    M15("15m", "15分", "15m", 15, "15m", "5d", 180, null),
    M30("30m", "30分", "30m", 30, "30m", "1mo", 180, null),
    D1("1d", "日K", "1D", 101, "1d", "2y", 360, "day"),
    W1("1w", "周K", "1W", 102, "1wk", "5y", 260, "week"),
    MO1("1mo", "月K", "1M", 103, "1mo", "10y", 120, "month"),
    ;

    val isIntraday: Boolean
        get() = this == M5 || this == M15 || this == M30
}

@Serializable
data class PublicKlineBar(
    val timestampMs: Long,
    val dateLabel: String,
    /** Prices scaled by [MoneyMath.PRICE_SCALE] (`1_000_000L`). */
    val open: Long,
    val high: Long,
    val low: Long,
    val close: Long,
    val volume: Long,
)

@Serializable
data class PublicMarketChartSnapshot(
    val symbol: String,
    val displayName: String,
    val market: String,
    val currency: String,
    val interval: PublicChartInterval,
    val sourceId: String,
    val isOfficialBroker: Boolean,
    val lastPriceScaled: Long,
    val prevCloseScaled: Long? = null,
    val changeBps: Int? = null,
    val openScaled: Long? = null,
    val highScaled: Long? = null,
    val lowScaled: Long? = null,
    val volume: Long? = null,
    val week52HighScaled: Long? = null,
    val week52LowScaled: Long? = null,
    val bars: List<PublicKlineBar> = emptyList(),
    val fetchedAtUtc: String,
    val requestedSymbol: String = symbol,
    val isReferenceFutures: Boolean = false,
    val isIndex: Boolean = false,
    val isVerifiedPublicName: Boolean = true,
) {
    fun matchesSymbol(query: String): Boolean {
        val q = query.trim()
        return symbol.equals(q, ignoreCase = true) || requestedSymbol.equals(q, ignoreCase = true)
    }

    fun matchesTarget(querySymbol: String, queryMarket: String, queryInterval: PublicChartInterval): Boolean {
        if (!matchesSymbol(querySymbol)) return false
        if (interval != queryInterval) return false
        if (queryMarket.isNotBlank() && market.isNotBlank() && !market.equals(queryMarket, ignoreCase = true)) {
            return false
        }
        return true
    }

    fun sourceBadge(isZh: Boolean): String {
        val base = when (sourceId.lowercase(Locale.US)) {
            "schwab" -> if (isZh) "嘉信官方" else "Schwab Official"
            "eastmoney", "eastmoney_otc_nav" -> if (isZh) "公网免费源 · 东方财富" else "Public · EastMoney"
            "tencent" -> if (isZh) "公网免费源 · 腾讯行情" else "Public · Tencent"
            "yahoo" -> if (isZh) "公网免费源 · Yahoo" else "Public · Yahoo"
            else -> if (isOfficialBroker) {
                if (isZh) "券商官方源" else "Official Broker"
            } else {
                if (isZh) "公网免费源" else "Public Feed"
            }
        }
        return if (isReferenceFutures) {
            if (isZh) "期货参考 · $base" else "Futures Ref · $base"
        } else {
            base
        }
    }
}

/**
 * Free public-source live quote & multi-timeframe K-line service (Round 3 Task 2).
 *
 * Works completely OUTSIDE Broker Connect with zero login or API keys:
 * - `CN_A` / `CN_ETF` / `GOLD_CN` / CN indices: EastMoney `push2his.eastmoney.com` (Yahoo fallback)
 * - `US` / `HK` / `JP` / `KR` / `GOLD_INTL` / `CRYPTO` / global indices: Yahoo `v8/finance/chart`
 *   with EastMoney `push2his` fallback for HK & global major indices
 * - `CN_OTC_FUND`: EastMoney `api.fund.eastmoney.com/f10/lsjz` historical NAV curve
 * - Opt-in Charles Schwab override ONLY when `market == "US"` (non-index), user selected
 *   [UsMarketDataSource.SCHWAB], and [schwabChartProvider] is connected; ALWAYS falls back
 *   gracefully to free public sources if Schwab is unavailable or fails.
 *
 * Strictly enforces [NetworkPolicyId.MARKET_DATA_POLICY] on every public HTTP call and sends
 * ZERO ledger/account/credential data.
 */
class PublicMarketChartService(
    private val eastMoneyHisBaseUrl: String = DEFAULT_EASTMONEY_HIS_BASE_URL,
    private val yahooBaseUrl: String = DEFAULT_YAHOO_BASE_URL,
    private val eastMoneyFundApiBaseUrl: String = DEFAULT_EASTMONEY_FUND_API_BASE_URL,
    private val tencentKlineBaseUrl: String = DEFAULT_TENCENT_KLINE_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 8_000L, 8_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
    private val getUsMarketDataSource: () -> UsMarketDataSource = { UsMarketDataSource.PUBLIC },
    private val getMarketDataSourcePreference: () -> MarketDataSourcePreference = { MarketDataSourcePreference.AUTO },
    private val schwabChartProvider: (suspend (symbol: String, displayName: String, interval: PublicChartInterval) -> PublicMarketChartSnapshot?)? = null,
) {
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun fetchChart(
        symbol: String,
        market: String,
        interval: PublicChartInterval = PublicChartInterval.D1,
        displayName: String = "",
        currencyOverride: String? = null,
    ): PublicMarketChartSnapshot? = withContext(Dispatchers.IO) {
        val rawSymbol = symbol.trim()
        if (rawSymbol.isEmpty()) return@withContext null

        val normalizedMarket = normalizeMarket(market, rawSymbol)
        val indexSpec = resolveMajorIndexSpec(rawSymbol)
        val resolvedCurrency = currencyOverride?.takeIf { it.isNotBlank() }?.uppercase(Locale.US)
            ?: indexSpec?.currency
            ?: defaultCurrencyForMarket(normalizedMarket)
        val effectiveDisplayName = resolveEffectiveDisplayName(
            rawSymbol = rawSymbol,
            market = normalizedMarket,
            suppliedName = displayName,
            isIndex = indexSpec != null,
        )

        // 1. Opt-in Schwab official override ONLY for non-index US tickers when explicitly enabled
        if (normalizedMarket == "US" &&
            indexSpec == null &&
            getUsMarketDataSource() == UsMarketDataSource.SCHWAB &&
            schwabChartProvider != null
        ) {
            val schwabResult = runCatching {
                schwabChartProvider.invoke(rawSymbol.uppercase(Locale.US), effectiveDisplayName, interval)
            }.getOrNull()
            if (schwabResult != null && (schwabResult.bars.isNotEmpty() || schwabResult.lastPriceScaled > 0L)) {
                return@withContext schwabResult
            }
        }

        // 2. CN OTC mutual funds -> EastMoney historical NAV series
        if (normalizedMarket == "CN_OTC_FUND") {
            val identity = InstrumentIdentityResolver.resolve(rawSymbol, "CN_OTC_FUND")
            return@withContext runCatching {
                fetchEastMoneyFundNavChart(
                    fundCode = identity.standardSymbol,
                    displayName = effectiveDisplayName,
                    interval = interval,
                )
            }.getOrNull()
        }

        // 3. Major global, CN & read-only reference futures indices -> multi-source fallback respecting preference!
        if (indexSpec != null) {
            val order = resolveChartSourceOrder(
                pref = getMarketDataSourcePreference(),
                preferEastMoney = indexSpec.preferEastMoney,
            )
            for (src in order) {
                val res = when (src) {
                    "eastmoney" -> indexSpec.eastMoneySecid?.let { secid ->
                        runCatching {
                            fetchEastMoneyKlineChart(
                                symbol = indexSpec.canonicalCode,
                                secid = secid,
                                market = normalizedMarket,
                                currency = resolvedCurrency,
                                displayName = effectiveDisplayName,
                                interval = interval,
                                timezone = indexSpec.timezone,
                            )
                        }.getOrNull()
                    }
                    "tencent" -> indexSpec.tencentSymbol?.let { tSym ->
                        runCatching {
                            fetchTencentKlineChart(
                                symbol = indexSpec.canonicalCode,
                                tencentSymbol = tSym,
                                market = normalizedMarket,
                                currency = resolvedCurrency,
                                displayName = effectiveDisplayName,
                                interval = interval,
                                timezone = indexSpec.timezone,
                            )
                        }.getOrNull()
                    }
                    "yahoo" -> indexSpec.yahooSymbol?.let { ySym ->
                        runCatching {
                            fetchYahooKlineChart(
                                symbol = indexSpec.canonicalCode,
                                yahooSymbol = ySym,
                                market = normalizedMarket,
                                currency = resolvedCurrency,
                                displayName = effectiveDisplayName,
                                interval = interval,
                                isIndex = true,
                            )
                        }.getOrNull()
                    }
                    else -> null
                }
                if (res != null) {
                    return@withContext res.copy(
                        requestedSymbol = rawSymbol,
                        isReferenceFutures = indexSpec.isReferenceFutures,
                    )
                }
            }
            return@withContext null
        }

        // 4. Standard equities / ETFs / gold / crypto
        val identity = InstrumentIdentityResolver.resolve(
            symbol = rawSymbol,
            market = normalizedMarket,
            currencyOverride = resolvedCurrency,
        )
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)

        val eastMoneySecid = identity.providerSymbolMap["eastmoney"]
        val yahooSymbol = resolveYahooChartSymbol(identity)
        val tencentSymbol = resolveTencentChartSymbol(identity)
        val isCnLike = normalizedMarket in setOf("CN_A", "CN_ETF", "GOLD_CN")
        val sourceOrder = resolveChartSourceOrder(
            pref = getMarketDataSourcePreference(),
            preferEastMoney = isCnLike,
        )

        for (src in sourceOrder) {
            val res = when (src) {
                "eastmoney" -> eastMoneySecid?.let { secid ->
                    runCatching {
                        fetchEastMoneyKlineChart(
                            symbol = identity.standardSymbol,
                            secid = secid,
                            market = normalizedMarket,
                            currency = identity.currency,
                            displayName = effectiveDisplayName,
                            interval = interval,
                            timezone = identity.tradingTimezone,
                        )
                    }.getOrNull()
                }
                "tencent" -> tencentSymbol?.let { tSym ->
                    runCatching {
                        fetchTencentKlineChart(
                            symbol = identity.standardSymbol,
                            tencentSymbol = tSym,
                            market = normalizedMarket,
                            currency = identity.currency,
                            displayName = effectiveDisplayName,
                            interval = interval,
                            timezone = identity.tradingTimezone,
                        )
                    }.getOrNull()
                }
                "yahoo" -> yahooSymbol?.let { ySym ->
                    runCatching {
                        fetchYahooKlineChart(
                            symbol = identity.standardSymbol,
                            yahooSymbol = ySym,
                            market = normalizedMarket,
                            currency = identity.currency,
                            displayName = effectiveDisplayName,
                            interval = interval,
                            isIndex = false,
                        )
                    }.getOrNull()
                }
                else -> null
            }
            if (res != null) {
                return@withContext res.copy(requestedSymbol = rawSymbol)
            }
        }
        return@withContext null
    }

    private fun resolveChartSourceOrder(
        pref: MarketDataSourcePreference,
        preferEastMoney: Boolean,
    ): List<String> = when (pref) {
        MarketDataSourcePreference.TENCENT -> listOf("tencent", if (preferEastMoney) "eastmoney" else "yahoo", if (preferEastMoney) "yahoo" else "eastmoney")
        MarketDataSourcePreference.YAHOO -> listOf("yahoo", "tencent", "eastmoney")
        MarketDataSourcePreference.EASTMONEY -> listOf("eastmoney", "tencent", "yahoo")
        MarketDataSourcePreference.AUTO -> if (preferEastMoney) {
            listOf("eastmoney", "tencent", "yahoo")
        } else {
            listOf("yahoo", "tencent", "eastmoney")
        }
    }

    private fun resolveTencentChartSymbol(identity: io.github.suirinx.gildstep.domain.money.InstrumentIdentity): String? {
        identity.providerSymbolMap["tencent"]?.let { return it }
        val sym = identity.standardSymbol.trim().uppercase(Locale.US)
        return when (identity.market) {
            "CN_A", "CN_ETF" -> when {
                sym.startsWith("6") || sym.startsWith("5") -> "sh$sym"
                sym.startsWith("4") || sym.startsWith("8") || sym.startsWith("92") -> "bj$sym"
                else -> "sz$sym"
            }
            "HK" -> "hk${sym.padStart(5, '0')}"
            "US" -> "us${sym.replace('-', '.')}"
            else -> null
        }
    }

    internal fun fetchTencentKlineChart(
        symbol: String,
        tencentSymbol: String,
        market: String,
        currency: String,
        displayName: String,
        interval: PublicChartInterval,
        timezone: String = "Asia/Shanghai",
    ): PublicMarketChartSnapshot? {
        val period = interval.tencentPeriod ?: return null
        val limit = when (interval) {
            PublicChartInterval.D1 -> 360
            PublicChartInterval.W1 -> 260
            PublicChartInterval.MO1 -> 120
            else -> return null
        }
        val param = "${tencentSymbol.trim()},$period,,,$limit,qfq"
        val url = "${tencentKlineBaseUrl.trimEnd('/')}/appstock/app/fqkline/get?param=${URLEncoder.encode(param, "UTF-8")}"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .header("Referer", "https://gu.qq.com/")
            .get()
            .build()

        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseTencentKlineJson(
                body = resp.body?.string().orEmpty(),
                symbol = symbol,
                tencentSymbol = tencentSymbol,
                market = market,
                currency = currency,
                fallbackDisplayName = displayName,
                interval = interval,
                timezone = timezone,
                fetchedAt = nowProvider(),
            )
        }
    }

    internal fun parseTencentKlineJson(
        body: String,
        symbol: String,
        tencentSymbol: String,
        market: String,
        currency: String,
        fallbackDisplayName: String,
        interval: PublicChartInterval,
        timezone: String = "Asia/Shanghai",
        fetchedAt: Instant = nowProvider(),
    ): PublicMarketChartSnapshot? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val dataObj = root["data"]?.jsonObject ?: return null
        val symObj = dataObj[tencentSymbol]?.jsonObject
            ?: dataObj.entries.firstOrNull()?.value?.let { runCatching { it.jsonObject }.getOrNull() }
            ?: return null
        val period = interval.tencentPeriod ?: "day"
        val exactArr = symObj["qfq$period"]?.jsonArray ?: symObj[period]?.jsonArray
        val dailyFallbackArr = if (exactArr == null) {
            symObj["qfqday"]?.jsonArray ?: symObj["day"]?.jsonArray
        } else {
            null
        }
        val klineArr = exactArr ?: dailyFallbackArr ?: return null
        val usedDailyFallback = exactArr == null && dailyFallbackArr != null

        val zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.of("Asia/Shanghai"))
        val rawBars = mutableListOf<PublicKlineBar>()
        for (el in klineArr) {
            val cols = runCatching { el.jsonArray }.getOrNull() ?: continue
            if (cols.size < 5) continue
            val dateStr = cols[0].jsonPrimitive.content.trim()
            val openScaled = parsePriceStr(cols[1].jsonPrimitive.content) ?: continue
            val closeScaled = parsePriceStr(cols[2].jsonPrimitive.content) ?: continue
            val highScaled = parsePriceStr(cols[3].jsonPrimitive.content) ?: maxOf(openScaled, closeScaled)
            val lowScaled = parsePriceStr(cols[4].jsonPrimitive.content) ?: minOf(openScaled, closeScaled)
            val volume = cols.getOrNull(5)?.jsonPrimitive?.content?.trim()?.toDoubleOrNull()?.toLong()?.coerceAtLeast(0L) ?: 0L
            val tsMs = parseDateLabelToEpochMs(dateStr, zone)
            rawBars += PublicKlineBar(
                timestampMs = tsMs,
                dateLabel = dateStr,
                open = openScaled,
                high = maxOf(highScaled, openScaled, closeScaled),
                low = minOf(lowScaled, openScaled, closeScaled),
                close = closeScaled,
                volume = volume,
            )
        }
        if (rawBars.isEmpty()) return null

        // P1 #20: Never mislabel raw daily fallback bars as W1/MO1 — aggregate into real calendar W1/MO1 OHLC!
        val bars = if (usedDailyFallback && (interval == PublicChartInterval.W1 || interval == PublicChartInterval.MO1)) {
            aggregateDailyBarsToCalendarPeriod(rawBars, interval, zone)
        } else if (usedDailyFallback && interval.isIntraday) {
            return null
        } else {
            rawBars
        }
        if (bars.isEmpty()) return null

        val latest = bars.last()
        // P1 #19: ONLY derive daily prevClose/OHLC/volume from adjacent bars when interval == D1!
        val prevCloseScaled = if (interval == PublicChartInterval.D1 && bars.size >= 2) {
            bars[bars.lastIndex - 1].close
        } else {
            null
        }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(latest.close - prevCloseScaled, MoneyMath.BPS_SCALE, prevCloseScaled).toInt()
        } else {
            null
        }
        val isIdx = resolveMajorIndexSpec(symbol) != null
        val finalName = if (UsStockNamePolicy.isUsMarket(market) && !isIdx) {
            UsStockNamePolicy.resolveCanonicalUsName(symbol, rawName = fallbackDisplayName.ifBlank { symbol })
        } else {
            fallbackDisplayName.ifBlank { symbol }
        }

        // P2 #4: Compute 52W High/Low strictly over the trailing 365 calendar days ending at latest bar!
        val trailing52w = sliceTrailing52WeekBars(bars, interval)
        return PublicMarketChartSnapshot(
            symbol = symbol,
            displayName = finalName,
            market = market,
            currency = currency,
            interval = interval,
            sourceId = "tencent",
            isOfficialBroker = false,
            lastPriceScaled = latest.close,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            openScaled = if (interval == PublicChartInterval.D1) latest.open else null,
            highScaled = if (interval == PublicChartInterval.D1) latest.high else null,
            lowScaled = if (interval == PublicChartInterval.D1) latest.low else null,
            volume = if (interval == PublicChartInterval.D1) latest.volume else null,
            week52HighScaled = trailing52w.maxOfOrNull { it.high },
            week52LowScaled = trailing52w.minOfOrNull { it.low },
            bars = bars,
            fetchedAtUtc = fetchedAt.toString(),
            isIndex = isIdx,
        )
    }

    internal fun fetchEastMoneyKlineChart(
        symbol: String,
        secid: String,
        market: String,
        currency: String,
        displayName: String,
        interval: PublicChartInterval,
        timezone: String = "Asia/Shanghai",
    ): PublicMarketChartSnapshot? {
        val url = "${eastMoneyHisBaseUrl.trimEnd('/')}/api/qt/stock/kline/get" +
            "?secid=${URLEncoder.encode(secid, "UTF-8")}" +
            "&klt=${interval.eastMoneyKlt}" +
            "&fqt=1&beg=0&end=20500101&lmt=${interval.eastMoneyLimit}" +
            "&fields1=f1,f2,f3,f4,f5,f6" +
            "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .header("Referer", "https://quote.eastmoney.com/")
            .get()
            .build()

        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseEastMoneyKlineJson(
                body = resp.body?.string().orEmpty(),
                symbol = symbol,
                market = market,
                currency = currency,
                fallbackDisplayName = displayName,
                interval = interval,
                timezone = timezone,
                fetchedAt = nowProvider(),
            )
        }
    }

    internal fun parseEastMoneyKlineJson(
        body: String,
        symbol: String,
        market: String,
        currency: String,
        fallbackDisplayName: String,
        interval: PublicChartInterval,
        timezone: String = "Asia/Shanghai",
        fetchedAt: Instant = nowProvider(),
    ): PublicMarketChartSnapshot? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val data = root["data"]?.jsonObject ?: return null
        val klines = data["klines"]?.jsonArray ?: return null

        val zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.of("Asia/Shanghai"))
        val bars = mutableListOf<PublicKlineBar>()
        for (el in klines) {
            val rawLine = el.jsonPrimitive.content.trim()
            if (rawLine.isEmpty()) continue
            val cols = rawLine.split(',')
            if (cols.size < 6) continue
            val dateStr = cols[0].trim()
            val openScaled = parsePriceStr(cols[1]) ?: continue
            // EastMoney push2his fields2=f51,f52,f53,f54,f55,f56 -> date, open, close, high, low, volume!
            val closeScaled = parsePriceStr(cols[2]) ?: continue
            val highScaled = parsePriceStr(cols[3]) ?: maxOf(openScaled, closeScaled)
            val lowScaled = parsePriceStr(cols[4]) ?: minOf(openScaled, closeScaled)
            val volume = cols[5].trim().toDoubleOrNull()?.toLong()?.coerceAtLeast(0L) ?: 0L
            val tsMs = parseDateLabelToEpochMs(dateStr, zone)
            bars += PublicKlineBar(
                timestampMs = tsMs,
                dateLabel = dateStr,
                open = openScaled,
                high = maxOf(highScaled, openScaled, closeScaled),
                low = minOf(lowScaled, openScaled, closeScaled),
                close = closeScaled,
                volume = volume,
            )
        }
        if (bars.isEmpty()) return null

        val latest = bars.last()
        val metaPrePrice = data["prePrice"]?.jsonPrimitive?.doubleOrNull
            ?: data["preKPrice"]?.jsonPrimitive?.doubleOrNull
        // P1 #20-Android: Never fabricate daily prevClose from intraday minute bars, W1/MO1 bars, or latest.open!
        val prevCloseScaled = when {
            interval == PublicChartInterval.D1 && bars.size >= 2 -> bars[bars.lastIndex - 1].close
            metaPrePrice != null && metaPrePrice > 0.0 -> doubleToPriceScaled(metaPrePrice)
            else -> null
        }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(
                latest.close - prevCloseScaled,
                MoneyMath.BPS_SCALE,
                prevCloseScaled,
            ).toInt()
        } else {
            null
        }

        val resolvedName = fallbackDisplayName.ifBlank {
            data["name"]?.jsonPrimitive?.content?.trim().orEmpty().ifBlank { symbol }
        }
        val finalName = if (UsStockNamePolicy.isUsMarket(market) && resolveMajorIndexSpec(symbol) == null) {
            UsStockNamePolicy.resolveCanonicalUsName(symbol, rawName = resolvedName)
        } else {
            resolvedName
        }

        val trailing52w = sliceTrailing52WeekBars(bars, interval)
        val isIdx = resolveMajorIndexSpec(symbol) != null
        return PublicMarketChartSnapshot(
            symbol = symbol,
            displayName = finalName,
            market = market,
            currency = currency,
            interval = interval,
            sourceId = "eastmoney",
            isOfficialBroker = false,
            lastPriceScaled = latest.close,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            openScaled = if (interval == PublicChartInterval.D1) latest.open else null,
            highScaled = if (interval == PublicChartInterval.D1) latest.high else null,
            lowScaled = if (interval == PublicChartInterval.D1) latest.low else null,
            volume = if (interval == PublicChartInterval.D1) latest.volume else null,
            week52HighScaled = trailing52w.maxOfOrNull { it.high },
            week52LowScaled = trailing52w.minOfOrNull { it.low },
            bars = bars,
            fetchedAtUtc = fetchedAt.toString(),
            isIndex = isIdx,
        )
    }

    internal fun fetchYahooKlineChart(
        symbol: String,
        yahooSymbol: String,
        market: String,
        currency: String,
        displayName: String,
        interval: PublicChartInterval,
        isIndex: Boolean = false,
    ): PublicMarketChartSnapshot? {
        if (!isIndex) {
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(yahooSymbol)
        }
        val encoded = YahooQuoteNormalizer.encodeYahooPathSymbol(yahooSymbol)
        val url = "${yahooBaseUrl.trimEnd('/')}/v8/finance/chart/$encoded" +
            "?interval=${interval.yahooInterval}&range=${interval.yahooRange}"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseYahooKlineJson(
                body = resp.body?.string().orEmpty(),
                symbol = symbol,
                yahooSymbol = yahooSymbol,
                market = market,
                fallbackCurrency = currency,
                fallbackDisplayName = displayName,
                interval = interval,
                isIndex = isIndex,
                fetchedAt = nowProvider(),
            )
        }
    }

    internal fun parseYahooKlineJson(
        body: String,
        symbol: String,
        yahooSymbol: String,
        market: String,
        fallbackCurrency: String,
        fallbackDisplayName: String,
        interval: PublicChartInterval,
        isIndex: Boolean = false,
        fetchedAt: Instant = nowProvider(),
    ): PublicMarketChartSnapshot? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val result0 = root["chart"]?.jsonObject?.get("result")?.jsonArray?.firstOrNull()?.jsonObject ?: return null
        val meta = result0["meta"]?.jsonObject ?: return null

        val instrumentType = meta["instrumentType"]?.jsonPrimitive?.content
        if (!isIndex) {
            MarketQuoteRedlines.assertNotFuturesOrPerpetual(yahooSymbol, quoteType = instrumentType)
        }

        val tzName = meta["exchangeTimezoneName"]?.jsonPrimitive?.content ?: "America/New_York"
        val zone = runCatching { ZoneId.of(tzName) }.getOrDefault(ZoneId.of("UTC"))
        val timestamps = result0["timestamp"]?.jsonArray
        val quoteObj = result0["indicators"]?.jsonObject
            ?.get("quote")?.jsonArray
            ?.firstOrNull()?.jsonObject

        val opens = quoteObj?.get("open")?.jsonArray
        val highs = quoteObj?.get("high")?.jsonArray
        val lows = quoteObj?.get("low")?.jsonArray
        val closes = quoteObj?.get("close")?.jsonArray
        val volumes = quoteObj?.get("volume")?.jsonArray

        val dateFormatter = if (interval.isIntraday) {
            DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.US)
        } else {
            DateTimeFormatter.ISO_LOCAL_DATE
        }

        val bars = mutableListOf<PublicKlineBar>()
        if (timestamps != null && closes != null) {
            val count = minOf(timestamps.size, closes.size)
            for (i in 0 until count) {
                val tsSec = timestamps[i].jsonPrimitive.longOrNull ?: continue
                val closeVal = closes[i].jsonPrimitive.doubleOrNull ?: continue
                if (!closeVal.isFinite() || closeVal <= 0.0) continue
                val closeScaled = doubleToPriceScaled(closeVal) ?: continue
                val openVal = opens?.getOrNull(i)?.jsonPrimitive?.doubleOrNull
                val highVal = highs?.getOrNull(i)?.jsonPrimitive?.doubleOrNull
                val lowVal = lows?.getOrNull(i)?.jsonPrimitive?.doubleOrNull
                val vol = volumes?.getOrNull(i)?.jsonPrimitive?.longOrNull?.coerceAtLeast(0L) ?: 0L

                val openScaled = openVal?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) } ?: closeScaled
                val highScaled = highVal?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) }
                    ?: maxOf(openScaled, closeScaled)
                val lowScaled = lowVal?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) }
                    ?: minOf(openScaled, closeScaled)
                val instant = Instant.ofEpochSecond(tsSec)
                val label = instant.atZone(zone).format(dateFormatter)

                bars += PublicKlineBar(
                    timestampMs = tsSec * 1_000L,
                    dateLabel = label,
                    open = openScaled,
                    high = maxOf(highScaled, openScaled, closeScaled),
                    low = minOf(lowScaled, openScaled, closeScaled),
                    close = closeScaled,
                    volume = vol,
                )
            }
        }

        val metaLast = meta["regularMarketPrice"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
        val lastBar = bars.lastOrNull()
        val lastPriceScaled = metaLast ?: lastBar?.close ?: return null

        val metaMarketDate = meta["regularMarketTime"]?.jsonPrimitive?.longOrNull
            ?.takeIf { it > 0L }
            ?.let { Instant.ofEpochSecond(it).atZone(zone).format(DateTimeFormatter.ISO_LOCAL_DATE) }
        val isMetaNewerSession = !interval.isIntraday &&
            metaMarketDate != null &&
            lastBar != null &&
            metaMarketDate > lastBar.dateLabel &&
            metaLast != null &&
            metaLast != lastBar.close

        // Round 6 R6-01/R6-03: NEVER use `meta.chartPreviousClose` on multi-day ranges (`5d`, `1mo`, `6mo`, `2y`, `5y`),
        // and NEVER present last week's/month's bar close as "yesterday's close" in the header!
        val explicitMetaPrev = meta["previousClose"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
        val prevCloseScaled = explicitMetaPrev ?: when {
            interval.isIntraday && lastBar != null -> {
                val lastDayPrefix = lastBar.dateLabel.take(5)
                bars.dropLast(1).lastOrNull { it.dateLabel.take(5) != lastDayPrefix }?.close
            }
            interval == PublicChartInterval.D1 -> {
                val safeDaily = YahooQuoteNormalizer.resolveSafePreviousClose(
                    resultObj = result0,
                    rangeIsMultiDay = true,
                    fallbackZone = zone,
                )
                safeDaily?.let { doubleToPriceScaled(it) } ?: when {
                    isMetaNewerSession -> lastBar!!.close
                    bars.size >= 2 -> bars[bars.lastIndex - 1].close
                    else -> null
                }
            }
            // Weekly (W1) / Monthly (MO1): do NOT disguise last week's or last month's close as daily prevClose!
            else -> null
        }
        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(
                lastPriceScaled - prevCloseScaled,
                MoneyMath.BPS_SCALE,
                prevCloseScaled,
            ).toInt()
        } else {
            null
        }

        val metaOpen = meta["regularMarketOpen"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
        val metaHigh = meta["regularMarketDayHigh"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
        val metaLow = meta["regularMarketDayLow"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
        // P1 #20-Android: Never borrow yesterday's bar Open or intraday minute bars as daily OHLC / 52W!
        val openScaled = metaOpen ?: if (!interval.isIntraday && interval == PublicChartInterval.D1 && !isMetaNewerSession && lastBar != null &&
            (metaHigh == null || lastBar.open <= metaHigh) &&
            (metaLow == null || lastBar.open >= metaLow)
        ) {
            lastBar.open
        } else {
            null
        }
        val highScaled = metaHigh ?: if (interval == PublicChartInterval.D1) lastBar?.high else null
        val lowScaled = metaLow ?: if (interval == PublicChartInterval.D1) lastBar?.low else null
        val volume = meta["regularMarketVolume"]?.jsonPrimitive?.longOrNull
            ?: if (interval == PublicChartInterval.D1) lastBar?.volume else null
        val trailing52w = sliceTrailing52WeekBars(bars, interval)
        val week52High = meta["fiftyTwoWeekHigh"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
            ?: trailing52w.maxOfOrNull { it.high }
        val week52Low = meta["fiftyTwoWeekLow"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
            ?: trailing52w.minOfOrNull { it.low }

        val currency = meta["currency"]?.jsonPrimitive?.content?.uppercase(Locale.US)?.takeIf { it.isNotBlank() }
            ?: fallbackCurrency
        val yahooName = meta["shortName"]?.jsonPrimitive?.content?.trim()
            ?: meta["longName"]?.jsonPrimitive?.content?.trim()
        val resolvedName = fallbackDisplayName.ifBlank { yahooName.orEmpty().ifBlank { symbol } }
        val finalName = if (UsStockNamePolicy.isUsMarket(market) && !isIndex) {
            UsStockNamePolicy.resolveCanonicalUsName(symbol, rawName = yahooName ?: resolvedName)
        } else {
            resolvedName
        }

        return PublicMarketChartSnapshot(
            symbol = symbol,
            displayName = finalName,
            market = market,
            currency = currency,
            interval = interval,
            sourceId = "yahoo",
            isOfficialBroker = false,
            lastPriceScaled = lastPriceScaled,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            openScaled = openScaled,
            highScaled = highScaled,
            lowScaled = lowScaled,
            volume = volume,
            week52HighScaled = week52High,
            week52LowScaled = week52Low,
            bars = bars,
            fetchedAtUtc = fetchedAt.toString(),
            isIndex = isIndex || resolveMajorIndexSpec(symbol) != null || instrumentType.equals("INDEX", ignoreCase = true),
        )
    }

    internal fun fetchEastMoneyFundNavChart(
        fundCode: String,
        displayName: String,
        interval: PublicChartInterval,
    ): PublicMarketChartSnapshot? {
        val pageSize = when (interval) {
            PublicChartInterval.W1, PublicChartInterval.MO1 -> 360
            else -> 360
        }
        val url = "${eastMoneyFundApiBaseUrl.trimEnd('/')}/f10/lsjz" +
            "?fundCode=${URLEncoder.encode(fundCode, "UTF-8")}&pageIndex=1&pageSize=$pageSize"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("Referer", "https://fundf10.eastmoney.com/")
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            parseEastMoneyFundNavJson(
                body = resp.body?.string().orEmpty(),
                fundCode = fundCode,
                displayName = displayName,
                interval = interval,
                fetchedAt = nowProvider(),
            )
        }
    }

    internal fun parseEastMoneyFundNavJson(
        body: String,
        fundCode: String,
        displayName: String,
        interval: PublicChartInterval,
        fetchedAt: Instant = nowProvider(),
    ): PublicMarketChartSnapshot? {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val list = root["Data"]?.jsonObject?.get("LSJZList")?.jsonArray ?: return null
        val zone = ZoneId.of("Asia/Shanghai")

        val barsDesc = mutableListOf<PublicKlineBar>()
        var latestPctBps: Int? = null
        for ((idx, el) in list.withIndex()) {
            val row = el.jsonObject
            val dateStr = row["FSRQ"]?.jsonPrimitive?.content?.trim().orEmpty()
            val navScaled = parsePriceStr(row["DWJZ"]?.jsonPrimitive?.content.orEmpty()) ?: continue
            if (idx == 0) {
                row["JZZZL"]?.jsonPrimitive?.content?.trim()?.toDoubleOrNull()?.let { pct ->
                    latestPctBps = kotlin.math.round(pct * 100.0).toInt()
                }
            }
            val tsMs = parseDateLabelToEpochMs(dateStr, zone)
            barsDesc += PublicKlineBar(
                timestampMs = tsMs,
                dateLabel = dateStr,
                open = navScaled,
                high = navScaled,
                low = navScaled,
                close = navScaled,
                volume = 0L,
            )
        }
        if (barsDesc.isEmpty()) return null

        val dailyBars = barsDesc.asReversed()
        val latestDaily = dailyBars.last()
        val dailyPrevClose = if (dailyBars.size >= 2) dailyBars[dailyBars.lastIndex - 1].close else null
        val dailyChangeBps = if (dailyPrevClose != null && dailyPrevClose > 0L) {
            MoneyMath.mulDivHalfEven(latestDaily.close - dailyPrevClose, MoneyMath.BPS_SCALE, dailyPrevClose).toInt()
        } else {
            latestPctBps
        }

        // P1 #20: Aggregate EastMoney OTC fund daily NAV into real calendar W1 / MO1 OHLC bars!
        val outputBars = when (interval) {
            PublicChartInterval.W1, PublicChartInterval.MO1 ->
                aggregateDailyBarsToCalendarPeriod(dailyBars, interval, zone)
            else -> dailyBars
        }
        val trailing52w = sliceTrailing52WeekBars(dailyBars, PublicChartInterval.D1)

        return PublicMarketChartSnapshot(
            symbol = fundCode,
            displayName = displayName.ifBlank { "Fund $fundCode" },
            market = "CN_OTC_FUND",
            currency = "CNY",
            interval = interval,
            sourceId = "eastmoney_otc_nav",
            isOfficialBroker = false,
            lastPriceScaled = latestDaily.close,
            prevCloseScaled = dailyPrevClose,
            changeBps = dailyChangeBps,
            openScaled = if (interval == PublicChartInterval.D1) latestDaily.open else null,
            highScaled = if (interval == PublicChartInterval.D1) latestDaily.high else null,
            lowScaled = if (interval == PublicChartInterval.D1) latestDaily.low else null,
            volume = null,
            week52HighScaled = trailing52w.maxOfOrNull { it.high },
            week52LowScaled = trailing52w.minOfOrNull { it.low },
            bars = outputBars,
            fetchedAtUtc = fetchedAt.toString(),
        )
    }

    private fun resolveEffectiveDisplayName(
        rawSymbol: String,
        market: String,
        suppliedName: String,
        isIndex: Boolean,
    ): String {
        val cleaned = suppliedName.trim()
        return if (UsStockNamePolicy.isUsMarket(market) && !isIndex) {
            UsStockNamePolicy.resolveCanonicalUsName(rawSymbol, rawName = cleaned)
        } else {
            cleaned
        }
    }

    private fun resolveYahooChartSymbol(identity: io.github.suirinx.gildstep.domain.money.InstrumentIdentity): String? {
        identity.providerSymbolMap["yahoo"]?.let { return it }
        return when (identity.market) {
            "CRYPTO" -> "${identity.standardSymbol}-USD"
            else -> null
        }
    }

    private fun normalizeMarket(rawMarket: String, symbol: String): String {
        val m = rawMarket.trim().uppercase(Locale.US)
        if (m == "CN") return "CN_A"
        if (m.isNotEmpty()) return m
        val s = symbol.uppercase(Locale.US)
        return when {
            s.endsWith(".SH") || s.endsWith(".SZ") -> "CN_A"
            s in setOf("SPX", "NDX", "DJI", "^GSPC", "^NDX", "^DJI") -> "US"
            s in setOf("HSI", "HSTECH", "^HSI", "^HSTECH") -> "HK"
            s in setOf("N225", "^N225") -> "JP"
            s in setOf("KS11", "^KS11") -> "KR"
            else -> "US"
        }
    }

    private fun defaultCurrencyForMarket(market: String): String = when (market) {
        "CN_A", "CN_ETF", "CN_OTC_FUND", "GOLD_CN" -> "CNY"
        "HK" -> "HKD"
        "JP" -> "JPY"
        "KR" -> "KRW"
        else -> "USD"
    }

    private fun parsePriceStr(raw: String): Long? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed == "-") return null
        val d = trimmed.toDoubleOrNull() ?: return null
        if (!d.isFinite() || d <= 0.0) return null
        return doubleToPriceScaled(d)
    }

    private fun doubleToPriceScaled(v: Double): Long? {
        val formatted = String.format(Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    private fun parseDateLabelToEpochMs(dateStr: String, zone: ZoneId): Long {
        if (dateStr.length >= 16 && dateStr.contains(':')) {
            runCatching {
                val ldt = LocalDateTime.parse(dateStr.take(16), DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.US))
                return ldt.atZone(zone).toInstant().toEpochMilli()
            }
        }
        return runCatching {
            LocalDate.parse(dateStr.take(10)).atStartOfDay(zone).toInstant().toEpochMilli()
        }.getOrDefault(0L)
    }

    internal data class MajorIndexChartSpec(
        val canonicalCode: String,
        val eastMoneySecid: String?,
        val yahooSymbol: String?,
        val currency: String,
        val timezone: String,
        val preferEastMoney: Boolean,
        val tencentSymbol: String? = null,
        val isReferenceFutures: Boolean = false,
    )

    internal fun resolveMajorIndexSpec(rawSymbol: String): MajorIndexChartSpec? =
        MAJOR_INDEX_CHART_SPECS[rawSymbol.trim().uppercase(Locale.US)]

    companion object {
        const val DEFAULT_EASTMONEY_HIS_BASE_URL = "https://push2his.eastmoney.com"
        const val DEFAULT_YAHOO_BASE_URL = "https://query1.finance.yahoo.com"
        const val DEFAULT_EASTMONEY_FUND_API_BASE_URL = "https://api.fund.eastmoney.com"
        const val DEFAULT_TENCENT_KLINE_BASE_URL = "https://web.ifzq.gtimg.cn"

        private const val MIN_52W_SPAN_MS = 300L * 86_400_000L
        private const val WINDOW_52W_MS = 365L * 86_400_000L

        /**
         * Returns true ONLY when the bar series actually spans ~52 weeks (never intraday minute
         * bars and never short-span multi-day windows!), preventing fabricated 52W High/Low stats.
         */
        fun hasFull52WeekSpan(bars: List<PublicKlineBar>, interval: PublicChartInterval): Boolean {
            if (interval.isIntraday || bars.size < 2) return false
            val spanMs = bars.last().timestampMs - bars.first().timestampMs
            if (spanMs >= MIN_52W_SPAN_MS) return true
            return when (interval) {
                PublicChartInterval.D1 -> bars.size >= 245
                PublicChartInterval.W1 -> bars.size >= 48
                PublicChartInterval.MO1 -> bars.size >= 11
                else -> false
            }
        }

        /**
         * P2 #4: Slices bars strictly to the trailing 365 calendar days ending on `bars.last().timestampMs`
         * BEFORE computing 52W High/Low (returns empty if 52W coverage is absent so caller yields `null`!).
         */
        fun sliceTrailing52WeekBars(
            bars: List<PublicKlineBar>,
            interval: PublicChartInterval,
        ): List<PublicKlineBar> {
            if (!hasFull52WeekSpan(bars, interval)) return emptyList()
            val latestTs = bars.last().timestampMs
            if (latestTs <= 0L) return emptyList()
            val cutoffTs = latestTs - WINDOW_52W_MS
            return bars.filter { it.timestampMs >= cutoffTs }
        }

        /**
         * P1 #20: Aggregates chronological daily bars into authentic calendar ISO-week (`W1`) or
         * calendar-month (`MO1`) OHLC bars (open=first, high=max, low=min, close=last, volume=sum).
         */
        fun aggregateDailyBarsToCalendarPeriod(
            dailyBars: List<PublicKlineBar>,
            interval: PublicChartInterval,
            zone: ZoneId = ZoneId.of("Asia/Shanghai"),
        ): List<PublicKlineBar> {
            if (dailyBars.isEmpty()) return emptyList()
            if (interval != PublicChartInterval.W1 && interval != PublicChartInterval.MO1) return dailyBars
            val weekFields = java.time.temporal.WeekFields.ISO
            val grouped = linkedMapOf<String, MutableList<PublicKlineBar>>()
            for (bar in dailyBars) {
                val localDate = runCatching { LocalDate.parse(bar.dateLabel.take(10)) }.getOrNull()
                    ?: Instant.ofEpochMilli(bar.timestampMs).atZone(zone).toLocalDate()
                val bucketKey = if (interval == PublicChartInterval.W1) {
                    val wy = localDate.get(weekFields.weekBasedYear())
                    val wn = localDate.get(weekFields.weekOfWeekBasedYear())
                    String.format(Locale.US, "%04d-W%02d", wy, wn)
                } else {
                    String.format(Locale.US, "%04d-%02d", localDate.year, localDate.monthValue)
                }
                grouped.getOrPut(bucketKey) { mutableListOf() }.add(bar)
            }
            return grouped.values.map { bucket ->
                val first = bucket.first()
                val last = bucket.last()
                PublicKlineBar(
                    timestampMs = last.timestampMs,
                    dateLabel = last.dateLabel,
                    open = first.open,
                    high = bucket.maxOf { it.high },
                    low = bucket.minOf { it.low },
                    close = last.close,
                    volume = bucket.sumOf { it.volume },
                )
            }
        }

        private val MAJOR_INDEX_CHART_SPECS: Map<String, MajorIndexChartSpec> = mapOf(
            "000001.SH" to MajorIndexChartSpec("000001.SH", "1.000001", "000001.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000001"),
            "000001.SS" to MajorIndexChartSpec("000001.SH", "1.000001", "000001.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000001"),
            "000300.SH" to MajorIndexChartSpec("000300.SH", "1.000300", "000300.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000300"),
            "000300.SS" to MajorIndexChartSpec("000300.SH", "1.000300", "000300.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000300"),
            "CSI300" to MajorIndexChartSpec("000300.SH", "1.000300", "000300.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000300"),
            "000300" to MajorIndexChartSpec("000300.SH", "1.000300", "000300.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000300"),
            "000922.SH" to MajorIndexChartSpec("000922.SH", "1.000922", "000922.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000922"),
            "000922" to MajorIndexChartSpec("000922.SH", "1.000922", "000922.SS", "CNY", "Asia/Shanghai", true, tencentSymbol = "sh000922"),
            "399001.SZ" to MajorIndexChartSpec("399001.SZ", "0.399001", "399001.SZ", "CNY", "Asia/Shanghai", true, tencentSymbol = "sz399001"),
            "399001" to MajorIndexChartSpec("399001.SZ", "0.399001", "399001.SZ", "CNY", "Asia/Shanghai", true, tencentSymbol = "sz399001"),
            "399006.SZ" to MajorIndexChartSpec("399006.SZ", "0.399006", "399006.SZ", "CNY", "Asia/Shanghai", true, tencentSymbol = "sz399006"),
            "399006" to MajorIndexChartSpec("399006.SZ", "0.399006", "399006.SZ", "CNY", "Asia/Shanghai", true, tencentSymbol = "sz399006"),
            "HSI" to MajorIndexChartSpec("HSI", "100.HSI", "^HSI", "HKD", "Asia/Hong_Kong", false, tencentSymbol = "hkHSI"),
            "^HSI" to MajorIndexChartSpec("HSI", "100.HSI", "^HSI", "HKD", "Asia/Hong_Kong", false, tencentSymbol = "hkHSI"),
            "HSTECH" to MajorIndexChartSpec("HSTECH", "124.HSTECH", "HSTECH.HK", "HKD", "Asia/Hong_Kong", true, tencentSymbol = "hkHSTECH"),
            "^HSTECH" to MajorIndexChartSpec("HSTECH", "124.HSTECH", "HSTECH.HK", "HKD", "Asia/Hong_Kong", true, tencentSymbol = "hkHSTECH"),
            "HSTECH.HK" to MajorIndexChartSpec("HSTECH", "124.HSTECH", "HSTECH.HK", "HKD", "Asia/Hong_Kong", true, tencentSymbol = "hkHSTECH"),
            "NDX" to MajorIndexChartSpec("NDX", "100.NDX", "^NDX", "USD", "America/New_York", false, tencentSymbol = "usNDX"),
            "^NDX" to MajorIndexChartSpec("NDX", "100.NDX", "^NDX", "USD", "America/New_York", false, tencentSymbol = "usNDX"),
            "SPX" to MajorIndexChartSpec("SPX", "100.SPX", "^GSPC", "USD", "America/New_York", false, tencentSymbol = "usINX"),
            "^GSPC" to MajorIndexChartSpec("SPX", "100.SPX", "^GSPC", "USD", "America/New_York", false, tencentSymbol = "usINX"),
            "DJI" to MajorIndexChartSpec("DJI", "100.DJIA", "^DJI", "USD", "America/New_York", false, tencentSymbol = "usDJI"),
            "DJIA" to MajorIndexChartSpec("DJI", "100.DJIA", "^DJI", "USD", "America/New_York", false, tencentSymbol = "usDJI"),
            "^DJI" to MajorIndexChartSpec("DJI", "100.DJIA", "^DJI", "USD", "America/New_York", false, tencentSymbol = "usDJI"),
            "RUT" to MajorIndexChartSpec("RUT", "100.RUT", "^RUT", "USD", "America/New_York", false),
            "^RUT" to MajorIndexChartSpec("RUT", "100.RUT", "^RUT", "USD", "America/New_York", false),
            "SOX" to MajorIndexChartSpec("SOX", "100.SOX", "^SOX", "USD", "America/New_York", false),
            "^SOX" to MajorIndexChartSpec("SOX", "100.SOX", "^SOX", "USD", "America/New_York", false),
            "N225" to MajorIndexChartSpec("N225", "100.N225", "^N225", "JPY", "Asia/Tokyo", false),
            "^N225" to MajorIndexChartSpec("N225", "100.N225", "^N225", "JPY", "Asia/Tokyo", false),
            "KS11" to MajorIndexChartSpec("KS11", "100.KS11", "^KS11", "KRW", "Asia/Seoul", false),
            "^KS11" to MajorIndexChartSpec("KS11", "100.KS11", "^KS11", "KRW", "Asia/Seoul", false),
            "DAX" to MajorIndexChartSpec("DAX", "100.GDAXI", "^GDAXI", "EUR", "Europe/Berlin", false),
            "^GDAXI" to MajorIndexChartSpec("DAX", "100.GDAXI", "^GDAXI", "EUR", "Europe/Berlin", false),
            "FTSE" to MajorIndexChartSpec("FTSE", "100.FTSE", "^FTSE", "GBP", "Europe/London", false),
            "^FTSE" to MajorIndexChartSpec("FTSE", "100.FTSE", "^FTSE", "GBP", "Europe/London", false),
            // Read-only reference index futures K-lines (STRICTLY non-ledger, labeled 期货参考!)
            "NQ=F" to MajorIndexChartSpec("NQ=F", null, "NQ=F", "USD", "America/New_York", false, isReferenceFutures = true),
            "ES=F" to MajorIndexChartSpec("ES=F", null, "ES=F", "USD", "America/New_York", false, isReferenceFutures = true),
            "YM=F" to MajorIndexChartSpec("YM=F", null, "YM=F", "USD", "America/New_York", false, isReferenceFutures = true),
        )
    }
}
