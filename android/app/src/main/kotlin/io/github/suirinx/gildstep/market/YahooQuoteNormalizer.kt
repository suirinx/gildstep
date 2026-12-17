package io.github.suirinx.gildstep.market

import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.Month
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * Shared Round 6 market quote normalizer for Android:
 * - Single-pass Yahoo path encoding (`^` -> `%5E`, `=` -> `%3D`, zero double-encoding!)
 * - Safe previous-close resolution that NEVER substitutes multi-day `chartPreviousClose` as 1-day `prevClose`
 * - Real exchange-timezone session state (`PRE`, `REGULAR`, `POST`, `OVERNIGHT`, `CLOSED`, `UNKNOWN`)
 * - Plain-language localized network error mapper (never surfaces raw `Malformed URL` or exception strings)
 */
object YahooQuoteNormalizer {

    private val NY_ZONE: ZoneId = ZoneId.of("America/New_York")
    private val SH_ZONE: ZoneId = ZoneId.of("Asia/Shanghai")
    private val HK_ZONE: ZoneId = ZoneId.of("Asia/Hong_Kong")
    private val TY_ZONE: ZoneId = ZoneId.of("Asia/Tokyo")

    /**
     * Single-pass path-segment encoder for Yahoo Finance symbols (`^NDX`, `^XNDX`, `^GSPC`, `^DJI`, `^RUT`, `ES=F`, `000300.SS`).
     * Prevents `NetworkPolicies` URI parsing failures on `^` while avoiding `%255E` double-encoding.
     */
    fun encodeYahooPathSymbol(rawSymbol: String): String {
        val trimmed = rawSymbol.trim()
        if (trimmed.isEmpty()) return ""
        // Decode any already-encoded caret/equals once so encoding is strictly idempotent (single-pass).
        val canonical = trimmed
            .replace("%5E", "^", ignoreCase = true)
            .replace("%3D", "=", ignoreCase = true)
            .replace("%2F", "/", ignoreCase = true)
            .replace("%20", " ", ignoreCase = true)
        val sb = StringBuilder(canonical.length + 6)
        for (ch in canonical) {
            when {
                ch.isLetterOrDigit() || ch == '.' || ch == '-' || ch == '_' || ch == '~' -> sb.append(ch)
                ch == '^' -> sb.append("%5E")
                ch == '=' -> sb.append("%3D")
                ch == ' ' -> sb.append("%20")
                else -> {
                    val bytes = ch.toString().toByteArray(Charsets.UTF_8)
                    for (b in bytes) {
                        sb.append(String.format(java.util.Locale.US, "%%%02X", b.toInt() and 0xFF))
                    }
                }
            }
        }
        return sb.toString()
    }

    /**
     * Safely resolves the prior completed trading day's close from a Yahoo v8 chart `result[0]` JSON object.
     *
     * Rules (R6-01, R6-02, R6-03):
     * 1. Prefer verified `meta.previousClose` ONLY when present (never `chartPreviousClose` on multi-day ranges).
     * 2. Otherwise pair `timestamp[]` + valid positive `indicators.quote[0].close[]` in exchange timezone,
     *    deduplicating by calendar trading date (keeping the latest valid bar per day).
     * 3. Determine latest trading date (`meta.regularMarketTime` in exchange TZ, or latest daily bar date).
     * 4. Pick the latest valid daily close strictly BEFORE that trading date.
     * 5. On single-day ranges (`rangeIsMultiDay == false`, e.g. `1d`), `meta.chartPreviousClose` IS yesterday's close.
     * 6. On multi-day ranges (`5d`, `1mo`, `1y`, etc.), NEVER fall back to `meta.chartPreviousClose`! Return `null`.
     */
    fun resolveSafePreviousClose(
        resultObj: JsonObject,
        rangeIsMultiDay: Boolean,
        fallbackZone: ZoneId = NY_ZONE,
    ): Double? {
        val meta = resultObj["meta"]?.jsonObject ?: return null

        val explicitPrev = meta["previousClose"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
        if (explicitPrev != null) return explicitPrev

        val tzName = meta["exchangeTimezoneName"]?.jsonPrimitive?.contentOrNull
        val zone = tzName?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: fallbackZone

        val timestamps = resultObj["timestamp"]?.jsonArray
        val closes = resultObj["indicators"]?.jsonObject
            ?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject
            ?.get("close")?.jsonArray

        val byDate = linkedMapOf<LocalDate, Double>()
        if (timestamps != null && closes != null) {
            val count = minOf(timestamps.size, closes.size)
            for (i in 0 until count) {
                val ts = timestamps[i].jsonPrimitive.longOrNull ?: continue
                val closeVal = closes[i].jsonPrimitive.doubleOrNull ?: continue
                if (!closeVal.isFinite() || closeVal <= 0.0) continue
                val d = Instant.ofEpochSecond(ts).atZone(zone).toLocalDate()
                byDate[d] = closeVal
            }
        }

        val sortedDates = byDate.keys.sorted()
        if (sortedDates.isNotEmpty()) {
            val regTimeSec = meta["regularMarketTime"]?.jsonPrimitive?.longOrNull?.takeIf { it > 1_000_000_000L }
            val currentTradeDate = regTimeSec?.let { Instant.ofEpochSecond(it).atZone(zone).toLocalDate() }
                ?: sortedDates.last()

            // Pick the last completed trading date strictly before currentTradeDate!
            val priorDate = sortedDates.lastOrNull { it.isBefore(currentTradeDate) }
            if (priorDate != null) {
                return byDate[priorDate]
            }
            if (sortedDates.size >= 2) {
                return byDate[sortedDates[sortedDates.lastIndex - 1]]
            }
        }

        // Single-day range ONLY: Yahoo `chartPreviousClose` is prior day's close.
        if (!rangeIsMultiDay) {
            val singleDayPrev = meta["chartPreviousClose"]?.jsonPrimitive?.doubleOrNull
                ?.takeIf { it.isFinite() && it > 0.0 }
            if (singleDayPrev != null) return singleDayPrev
        }
        return null
    }

    /**
     * Extracts verified 52-week high from Yahoo chart result (`meta.fiftyTwoWeekHigh` OR full `>= 180` trading-day 1Y bar high).
     * NEVER substitutes intraday `regularMarketDayHigh` for 52-week high!
     */
    fun resolveVerified52WeekHigh(
        resultObj: JsonObject,
        isOneYearRange: Boolean,
    ): Double? {
        val meta = resultObj["meta"]?.jsonObject ?: return null
        val metaHigh52 = meta["fiftyTwoWeekHigh"]?.jsonPrimitive?.doubleOrNull
            ?.takeIf { it.isFinite() && it > 0.0 }
        if (metaHigh52 != null) return metaHigh52

        if (!isOneYearRange) return null
        val highs: JsonArray = resultObj["indicators"]?.jsonObject
            ?.get("quote")?.jsonArray?.firstOrNull()?.jsonObject
            ?.get("high")?.jsonArray ?: return null
        val validHighs = highs.mapNotNull { it.jsonPrimitive.doubleOrNull?.takeIf { v -> v.isFinite() && v > 0.0 } }
        // Require a substantially complete 1Y trading window (>= 180 daily bars) before labeling 52W High!
        if (validHighs.size < 180) return null
        return validHighs.maxOrNull()
    }

    fun computeChangeBps(current: Double?, prevClose: Double?): Int? {
        if (current == null || prevClose == null || !current.isFinite() || !prevClose.isFinite() || prevClose <= 0.0) {
            return null
        }
        return (((current - prevClose) / prevClose) * 10_000.0).roundToInt()
    }

    fun computeDrawdownBps(current: Double?, high52w: Double?): Int? {
        if (current == null || high52w == null || !current.isFinite() || !high52w.isFinite() || high52w <= 0.0) {
            return null
        }
        if (current >= high52w) return 0
        return (((current - high52w) / high52w) * 10_000.0).roundToInt()
    }

    /**
     * Computes authentic exchange session state from real exchange timezone + weekday/holiday/DST clock,
     * supplemented by Yahoo `meta.marketState`.
     * NEVER returns false `CLOSED` when data fetch failed -> returns `UNKNOWN`!
     */
    fun resolveExchangeSessionState(
        market: String,
        providerMarketState: String? = null,
        nowUtc: Instant = Instant.now(),
        fetchSucceeded: Boolean = true,
    ): ExtendedSessionState {
        if (!fetchSucceeded) return ExtendedSessionState.UNKNOWN

        val providerNorm = providerMarketState?.trim()?.uppercase().orEmpty()
        when (providerNorm) {
            "REGULAR" -> return ExtendedSessionState.REGULAR
            "PRE", "PREPRE" -> if (market.equals("US", ignoreCase = true)) return ExtendedSessionState.PRE
            "POST", "POSTPOST" -> if (market.equals("US", ignoreCase = true)) return ExtendedSessionState.POST
        }

        return when (market.trim().uppercase()) {
            "US" -> computeUsSession(nowUtc.atZone(NY_ZONE))
            "CN", "CN_A", "CN_ETF", "CN_OTC_FUND" -> computeCnSession(nowUtc.atZone(SH_ZONE))
            "HK" -> computeHkSession(nowUtc.atZone(HK_ZONE))
            "JP" -> computeJpSession(nowUtc.atZone(TY_ZONE))
            else -> if (providerNorm == "CLOSED") ExtendedSessionState.CLOSED else ExtendedSessionState.UNKNOWN
        }
    }

    private fun computeUsSession(et: ZonedDateTime): ExtendedSessionState {
        val dow = et.dayOfWeek
        val date = et.toLocalDate()
        val mins = et.hour * 60 + et.minute

        // Saturday is always closed; Sunday before 20:00 ET is closed; Sunday >= 20:00 ET opens overnight session
        if (dow == DayOfWeek.SATURDAY) return ExtendedSessionState.CLOSED
        if (dow == DayOfWeek.SUNDAY) {
            return if (mins >= 20 * 60) ExtendedSessionState.OVERNIGHT else ExtendedSessionState.CLOSED
        }
        if (isUsMarketHoliday(date)) return ExtendedSessionState.CLOSED

        return when {
            mins in (4 * 60) until (9 * 60 + 30) -> ExtendedSessionState.PRE
            mins in (9 * 60 + 30) until (16 * 60) -> ExtendedSessionState.REGULAR
            mins in (16 * 60) until (20 * 60) -> ExtendedSessionState.POST
            dow == DayOfWeek.FRIDAY && mins >= 20 * 60 -> ExtendedSessionState.CLOSED
            else -> ExtendedSessionState.OVERNIGHT
        }
    }

    private fun computeCnSession(cn: ZonedDateTime): ExtendedSessionState {
        if (cn.dayOfWeek == DayOfWeek.SATURDAY || cn.dayOfWeek == DayOfWeek.SUNDAY) return ExtendedSessionState.CLOSED
        val mins = cn.hour * 60 + cn.minute
        return if (mins in (9 * 60 + 30)..(11 * 60 + 30) || mins in (13 * 60)..(15 * 60)) {
            ExtendedSessionState.REGULAR
        } else {
            ExtendedSessionState.CLOSED
        }
    }

    private fun computeHkSession(hk: ZonedDateTime): ExtendedSessionState {
        if (hk.dayOfWeek == DayOfWeek.SATURDAY || hk.dayOfWeek == DayOfWeek.SUNDAY) return ExtendedSessionState.CLOSED
        val mins = hk.hour * 60 + hk.minute
        return if (mins in (9 * 60 + 30)..(12 * 60) || mins in (13 * 60)..(16 * 60)) {
            ExtendedSessionState.REGULAR
        } else {
            ExtendedSessionState.CLOSED
        }
    }

    private fun computeJpSession(jp: ZonedDateTime): ExtendedSessionState {
        if (jp.dayOfWeek == DayOfWeek.SATURDAY || jp.dayOfWeek == DayOfWeek.SUNDAY) return ExtendedSessionState.CLOSED
        val mins = jp.hour * 60 + jp.minute
        return if (mins in (9 * 60)..(11 * 60 + 30) || mins in (12 * 60 + 30)..(15 * 60 + 30)) {
            ExtendedSessionState.REGULAR
        } else {
            ExtendedSessionState.CLOSED
        }
    }

    private fun isUsMarketHoliday(d: LocalDate): Boolean {
        val m = d.month
        val day = d.dayOfMonth
        // Major fixed/observed US equity market holidays
        if (m == Month.JANUARY && day == 1) return true
        if (m == Month.JUNE && day == 19) return true
        if (m == Month.JULY && day == 4) return true
        if (m == Month.DECEMBER && day == 25) return true
        // Thanksgiving: 4th Thursday in November
        if (m == Month.NOVEMBER && d.dayOfWeek == DayOfWeek.THURSDAY && day in 22..28) return true
        // Memorial Day: last Monday of May
        if (m == Month.MAY && d.dayOfWeek == DayOfWeek.MONDAY && day >= 25) return true
        // Labor Day: first Monday of September
        if (m == Month.SEPTEMBER && d.dayOfWeek == DayOfWeek.MONDAY && day <= 7) return true
        // MLK Day: 3rd Monday of January
        if (m == Month.JANUARY && d.dayOfWeek == DayOfWeek.MONDAY && day in 15..21) return true
        // Presidents' Day: 3rd Monday of February
        if (m == Month.FEBRUARY && d.dayOfWeek == DayOfWeek.MONDAY && day in 15..21) return true
        return false
    }

    /**
     * Converts any raw exception / HTTP failure into a clean, user-friendly localized message.
     * Strictly NEVER surfaces raw URLs, `Malformed URL`, stack traces, or internal policy codes.
     */
    fun friendlyMarketError(err: Throwable?, isZh: Boolean): String {
        val msg = err?.message.orEmpty()
        return when {
            err is SocketTimeoutException || msg.contains("timeout", ignoreCase = true) ->
                if (isZh) "行情接口响应超时，请稍后重试" else "Market feed timed out. Please retry."
            err is UnknownHostException ->
                if (isZh) "当前无法连接行情服务，请检查网络" else "Unable to reach market service. Check your connection."
            msg.contains("429") || msg.contains("514") ->
                if (isZh) "数据源请求频繁，请稍后再试" else "Data provider rate-limited. Please retry shortly."
            msg.contains("418") || msg.contains("403") ->
                if (isZh) "数据源暂时限制访问，请稍后重试" else "Data source temporarily unavailable. Please retry."
            else ->
                if (isZh) "暂未获取数据，请点击重试" else "Data temporarily unavailable. Tap to retry."
        }
    }
}
