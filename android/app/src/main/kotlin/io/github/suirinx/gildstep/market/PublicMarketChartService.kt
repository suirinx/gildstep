package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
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
) {
    M5("5m", "5分", "5m", 5, "5m", "5d"),
    M15("15m", "15分", "15m", 15, "15m", "5d"),
    M30("30m", "30分", "30m", 30, "30m", "1mo"),
    D1("1d", "日K", "1D", 101, "1d", "6mo"),
    W1("1w", "周K", "1W", 102, "1wk", "2y"),
    MO1("1mo", "月K", "1M", 103, "1mo", "5y"),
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
) {
    fun sourceBadge(isZh: Boolean): String = when (sourceId.lowercase(Locale.US)) {
        "schwab" -> if (isZh) "嘉信官方" else "Schwab Official"
        "eastmoney", "eastmoney_otc_nav" -> if (isZh) "公网免费源 · 东方财富" else "Public · EastMoney"
        "yahoo" -> if (isZh) "公网免费源 · Yahoo" else "Public · Yahoo"
        else -> if (isOfficialBroker) {
            if (isZh) "券商官方源" else "Official Broker"
        } else {
            if (isZh) "公网免费源" else "Public Feed"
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
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 8_000L, 8_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
    private val getUsMarketDataSource: () -> UsMarketDataSource = { UsMarketDataSource.PUBLIC },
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

        // 3. Major global & CN indices -> try primary + fallback seamlessly
        if (indexSpec != null) {
            val isCnOrHstech = indexSpec.preferEastMoney
            if (isCnOrHstech) {
                runCatching {
                    fetchEastMoneyKlineChart(
                        symbol = indexSpec.canonicalCode,
                        secid = indexSpec.eastMoneySecid,
                        market = normalizedMarket,
                        currency = resolvedCurrency,
                        displayName = effectiveDisplayName,
                        interval = interval,
                        timezone = indexSpec.timezone,
                    )
                }.getOrNull()?.let { return@withContext it }

                indexSpec.yahooSymbol?.let { ySym ->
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
                    }.getOrNull()?.let { return@withContext it }
                }
            } else {
                indexSpec.yahooSymbol?.let { ySym ->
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
                    }.getOrNull()?.let { return@withContext it }
                }

                runCatching {
                    fetchEastMoneyKlineChart(
                        symbol = indexSpec.canonicalCode,
                        secid = indexSpec.eastMoneySecid,
                        market = normalizedMarket,
                        currency = resolvedCurrency,
                        displayName = effectiveDisplayName,
                        interval = interval,
                        timezone = indexSpec.timezone,
                    )
                }.getOrNull()?.let { return@withContext it }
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

        return@withContext when (normalizedMarket) {
            "CN_A", "CN_ETF", "GOLD_CN" -> {
                (eastMoneySecid?.let { secid ->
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
                }) ?: yahooSymbol?.let { ySym ->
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
            }

            "HK" -> {
                (yahooSymbol?.let { ySym ->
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
                }) ?: eastMoneySecid?.let { secid ->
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
            }

            else -> {
                (yahooSymbol?.let { ySym ->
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
                }) ?: eastMoneySecid?.let { secid ->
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
            }
        }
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
            "&fqt=1&beg=0&end=20500101&lmt=120" +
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
        val prevCloseScaled = when {
            interval == PublicChartInterval.D1 && bars.size >= 2 -> bars[bars.lastIndex - 1].close
            metaPrePrice != null && metaPrePrice > 0.0 -> doubleToPriceScaled(metaPrePrice)
            bars.size >= 2 -> bars[bars.lastIndex - 1].close
            else -> latest.open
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
            openScaled = latest.open,
            highScaled = latest.high,
            lowScaled = latest.low,
            volume = latest.volume,
            week52HighScaled = bars.maxOf { it.high },
            week52LowScaled = bars.minOf { it.low },
            bars = bars,
            fetchedAtUtc = fetchedAt.toString(),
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
        // Never borrow yesterday's bar Open when displaying today's live DayHigh/DayLow
        val openScaled = metaOpen ?: if (!isMetaNewerSession && lastBar != null &&
            (metaHigh == null || lastBar.open <= metaHigh) &&
            (metaLow == null || lastBar.open >= metaLow)
        ) {
            lastBar.open
        } else {
            null
        }
        val highScaled = metaHigh ?: lastBar?.high
        val lowScaled = metaLow ?: lastBar?.low
        val volume = meta["regularMarketVolume"]?.jsonPrimitive?.longOrNull
            ?: lastBar?.volume
        val week52High = meta["fiftyTwoWeekHigh"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
            ?: bars.maxOfOrNull { it.high }
        val week52Low = meta["fiftyTwoWeekLow"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let { doubleToPriceScaled(it) }
            ?: bars.minOfOrNull { it.low }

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
        )
    }

    internal fun fetchEastMoneyFundNavChart(
        fundCode: String,
        displayName: String,
        interval: PublicChartInterval,
    ): PublicMarketChartSnapshot? {
        val pageSize = when (interval) {
            PublicChartInterval.W1, PublicChartInterval.MO1 -> 120
            else -> 60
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

        val bars = barsDesc.asReversed()
        val latest = bars.last()
        val prevClose = if (bars.size >= 2) bars[bars.lastIndex - 1].close else null
        val changeBps = if (prevClose != null && prevClose > 0L) {
            MoneyMath.mulDivHalfEven(latest.close - prevClose, MoneyMath.BPS_SCALE, prevClose).toInt()
        } else {
            latestPctBps
        }

        return PublicMarketChartSnapshot(
            symbol = fundCode,
            displayName = displayName.ifBlank { "Fund $fundCode" },
            market = "CN_OTC_FUND",
            currency = "CNY",
            interval = interval,
            sourceId = "eastmoney_otc_nav",
            isOfficialBroker = false,
            lastPriceScaled = latest.close,
            prevCloseScaled = prevClose,
            changeBps = changeBps,
            openScaled = latest.open,
            highScaled = latest.high,
            lowScaled = latest.low,
            volume = null,
            week52HighScaled = bars.maxOf { it.high },
            week52LowScaled = bars.minOf { it.low },
            bars = bars,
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

    private data class MajorIndexChartSpec(
        val canonicalCode: String,
        val eastMoneySecid: String,
        val yahooSymbol: String?,
        val currency: String,
        val timezone: String,
        val preferEastMoney: Boolean,
    )

    private fun resolveMajorIndexSpec(rawSymbol: String): MajorIndexChartSpec? =
        MAJOR_INDEX_CHART_SPECS[rawSymbol.trim().uppercase(Locale.US)]

    companion object {
        const val DEFAULT_EASTMONEY_HIS_BASE_URL = "https://push2his.eastmoney.com"
        const val DEFAULT_YAHOO_BASE_URL = "https://query1.finance.yahoo.com"
        const val DEFAULT_EASTMONEY_FUND_API_BASE_URL = "https://api.fund.eastmoney.com"

        private val MAJOR_INDEX_CHART_SPECS: Map<String, MajorIndexChartSpec> = mapOf(
            "000001.SH" to MajorIndexChartSpec("000001.SH", "1.000001", "000001.SS", "CNY", "Asia/Shanghai", true),
            "000300.SH" to MajorIndexChartSpec("000300.SH", "1.000300", "000300.SS", "CNY", "Asia/Shanghai", true),
            "000300" to MajorIndexChartSpec("000300.SH", "1.000300", "000300.SS", "CNY", "Asia/Shanghai", true),
            "000922.SH" to MajorIndexChartSpec("000922.SH", "1.000922", "000922.SS", "CNY", "Asia/Shanghai", true),
            "000922" to MajorIndexChartSpec("000922.SH", "1.000922", "000922.SS", "CNY", "Asia/Shanghai", true),
            "399001.SZ" to MajorIndexChartSpec("399001.SZ", "0.399001", "399001.SZ", "CNY", "Asia/Shanghai", true),
            "399001" to MajorIndexChartSpec("399001.SZ", "0.399001", "399001.SZ", "CNY", "Asia/Shanghai", true),
            "399006.SZ" to MajorIndexChartSpec("399006.SZ", "0.399006", "399006.SZ", "CNY", "Asia/Shanghai", true),
            "399006" to MajorIndexChartSpec("399006.SZ", "0.399006", "399006.SZ", "CNY", "Asia/Shanghai", true),
            "HSI" to MajorIndexChartSpec("HSI", "100.HSI", "^HSI", "HKD", "Asia/Hong_Kong", false),
            "^HSI" to MajorIndexChartSpec("HSI", "100.HSI", "^HSI", "HKD", "Asia/Hong_Kong", false),
            "HSTECH" to MajorIndexChartSpec("HSTECH", "124.HSTECH", "HSTECH.HK", "HKD", "Asia/Hong_Kong", true),
            "^HSTECH" to MajorIndexChartSpec("HSTECH", "124.HSTECH", "HSTECH.HK", "HKD", "Asia/Hong_Kong", true),
            "NDX" to MajorIndexChartSpec("NDX", "100.NDX", "^NDX", "USD", "America/New_York", false),
            "^NDX" to MajorIndexChartSpec("NDX", "100.NDX", "^NDX", "USD", "America/New_York", false),
            "SPX" to MajorIndexChartSpec("SPX", "100.SPX", "^GSPC", "USD", "America/New_York", false),
            "^GSPC" to MajorIndexChartSpec("SPX", "100.SPX", "^GSPC", "USD", "America/New_York", false),
            "DJI" to MajorIndexChartSpec("DJI", "100.DJIA", "^DJI", "USD", "America/New_York", false),
            "DJIA" to MajorIndexChartSpec("DJI", "100.DJIA", "^DJI", "USD", "America/New_York", false),
            "^DJI" to MajorIndexChartSpec("DJI", "100.DJIA", "^DJI", "USD", "America/New_York", false),
            "N225" to MajorIndexChartSpec("N225", "100.N225", "^N225", "JPY", "Asia/Tokyo", false),
            "^N225" to MajorIndexChartSpec("N225", "100.N225", "^N225", "JPY", "Asia/Tokyo", false),
            "KS11" to MajorIndexChartSpec("KS11", "100.KS11", "^KS11", "KRW", "Asia/Seoul", false),
            "^KS11" to MajorIndexChartSpec("KS11", "100.KS11", "^KS11", "KRW", "Asia/Seoul", false),
        )
    }
}
