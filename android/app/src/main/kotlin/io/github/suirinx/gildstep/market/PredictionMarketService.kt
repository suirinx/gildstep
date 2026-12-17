package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

enum class PredictionCategory(val key: String, val labelZh: String, val labelEn: String) {
    HOT("hot", "财经热门", "Finance Hot"),
    US_ECONOMY("us_economy", "美国经济", "US Economy"),
    STOCKS_COMPANIES("stocks_companies", "美股与公司", "Stocks & Cos"),
    TECH("tech", "科技", "Tech"),
    BOOKMARKED("bookmarked", "已收藏", "Saved"),
}

enum class PredictionHistoryRange(val key: String, val labelZh: String, val labelEn: String, val intervalParam: String) {
    D1("1d", "1天", "1D", "1d"),
    W1("1w", "1周", "1W", "1w"),
    M1("1m", "1月", "1M", "1m"),
    ALL("all", "全部", "ALL", "max"),
}

data class PredictionOutcomeSnapshot(
    val id: String,
    val label: String,
    val labelZh: String = label,
    val clobTokenId: String?,
    val impliedProbBps: Int, // 0..10_000 (e.g. 6450 = 64.5%)
    val change24hBps: Int? = null,
)

data class PredictionEventSummary(
    val eventId: String,
    val slug: String,
    val title: String,
    val titleZh: String = title,
    val category: PredictionCategory,
    val deadlineBeijing: String,
    val volume24hUsd: Double,
    val totalVolumeUsd: Double,
    val outcomes: List<PredictionOutcomeSnapshot>,
    val officialUrl: String,
) {
    fun displayTitle(isZh: Boolean, showOriginalEn: Boolean = false): String =
        if (isZh && !showOriginalEn) titleZh.ifBlank { title } else title
}

data class PredictionPricePoint(
    val epochSec: Long,
    val dateLabel: String,
    val probBps: Int,
)

data class PredictionOutcomeHistorySeries(
    val outcomeId: String,
    val label: String,
    val points: List<PredictionPricePoint>,
)

data class PredictionMarketsFeedResult(
    val events: List<PredictionEventSummary>,
    val dataQuality: DataQuality,
    val errorZh: String? = null,
    val errorEn: String? = null,
)

/**
 * Round 6 Batch 5: Strictly read-only Polymarket client (`gamma-api.polymarket.com` + `clob.polymarket.com`)
 * routed exclusively through `MARKET_INTEL_POLICY`.
 *
 * - R6-10: Filters `closed == true || active == false` on BOTH multi-outcome AND single-market events BEFORE sorting!
 * - R6-11: Extracts exact `'Yes'` index & matching `clobTokenIds[yesIdx]` even when `["No", "Yes"]` is reversed!
 * - Filters sports/NBA/NFL/entertainment out of Finance Hot tab so only macro/markets/stocks/tech appear!
 * - Provides clean offline Chinese templates for common Fed/macro/US-stock/crypto markets (preserving original English)!
 * - Fetches bookmarked event IDs independently via `/events/{id}` so saved events never vanish when leaving Hot list!
 */
class PredictionMarketService(
    private val httpClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 8_000L, 10_000L),
    private val gammaBaseUrl: String = "https://gamma-api.polymarket.com",
    private val clobBaseUrl: String = "https://clob.polymarket.com",
    private val allowLoopbackForTest: Boolean = false,
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val beijingZone = ZoneId.of("Asia/Shanghai")
    private val beijingFmt = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm 'UTC+8'")

    suspend fun fetchEvents(
        allowOnline: Boolean = true,
        limit: Int = 60,
        bookmarkedIds: Set<String> = emptySet(),
    ): PredictionMarketsFeedResult = withContext(Dispatchers.IO) {
        if (!allowOnline) {
            return@withContext PredictionMarketsFeedResult(
                events = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "当前处于离线模式，无法获取事件概率公开数据。",
                errorEn = "Offline mode enabled; prediction market feed unavailable.",
            )
        }
        val url = "$gammaBaseUrl/events?active=true&closed=false&limit=$limit&order=volume24hr&ascending=false"
        val raw = runCatching { fetchText(url) }.getOrElse { err ->
            return@withContext PredictionMarketsFeedResult(
                events = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = YahooQuoteNormalizer.friendlyMarketError(err, isZh = true),
                errorEn = YahooQuoteNormalizer.friendlyMarketError(err, isZh = false),
            )
        }
        val parsed = runCatching { parseGammaEventsJson(raw) }.getOrDefault(emptyList()).toMutableList()
        val seenIds = parsed.map { it.eventId }.toHashSet()

        // Independently fetch bookmarked event IDs that dropped off the top-volume Hot feed!
        val missingBookmarks = bookmarkedIds.filter { it.isNotBlank() && it !in seenIds }.take(15)
        if (missingBookmarks.isNotEmpty()) {
            val extra = coroutineScope {
                missingBookmarks.map { eid ->
                    async {
                        runCatching {
                            val enc = YahooQuoteNormalizer.encodeYahooPathSymbol(eid)
                            val body = fetchText("$gammaBaseUrl/events/$enc")
                            parseSingleGammaEventJson(body)
                        }.getOrNull()
                    }
                }.awaitAll().filterNotNull()
            }
            parsed += extra
        }

        if (parsed.isEmpty()) {
            PredictionMarketsFeedResult(
                events = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "暂未获取到有效财经事件概率，请稍后重试。",
                errorEn = "No active financial prediction events returned; please retry.",
            )
        } else {
            PredictionMarketsFeedResult(
                events = parsed,
                dataQuality = DataQuality.CONFIRMED,
            )
        }
    }

    suspend fun fetchOutcomeHistories(
        outcomes: List<PredictionOutcomeSnapshot>,
        range: PredictionHistoryRange,
        allowOnline: Boolean = true,
    ): List<PredictionOutcomeHistorySeries> = withContext(Dispatchers.IO) {
        if (!allowOnline) return@withContext emptyList()
        val fidelity = when (range) {
            PredictionHistoryRange.D1 -> 15
            PredictionHistoryRange.W1 -> 60
            PredictionHistoryRange.M1 -> 360
            PredictionHistoryRange.ALL -> 1440
        }
        outcomes.take(4).mapNotNull { out ->
            val token = out.clobTokenId?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val url = "$clobBaseUrl/prices-history?market=$token&interval=${range.intervalParam}&fidelity=$fidelity"
            val body = runCatching { fetchText(url) }.getOrNull() ?: return@mapNotNull null
            val pts = runCatching { parseClobHistoryJson(body) }.getOrDefault(emptyList())
            if (pts.size < 2) null else PredictionOutcomeHistorySeries(out.id, out.label, pts)
        }
    }

    fun parseGammaEventsJson(rawJson: String): List<PredictionEventSummary> {
        val arr = json.parseToJsonElement(rawJson).jsonArray
        val out = mutableListOf<PredictionEventSummary>()
        for (el in arr) {
            val obj = el as? JsonObject ?: continue
            val parsed = parseGammaEventObject(obj, allowNonFinance = false) ?: continue
            out += parsed
        }
        return out
    }

    internal fun parseSingleGammaEventJson(rawJson: String): PredictionEventSummary? {
        val obj = runCatching { json.parseToJsonElement(rawJson).jsonObject }.getOrNull() ?: return null
        return parseGammaEventObject(obj, allowNonFinance = true)
    }

    private fun parseGammaEventObject(obj: JsonObject, allowNonFinance: Boolean): PredictionEventSummary? {
        // Event-level active/closed check
        if (obj["closed"]?.jsonPrimitive?.booleanOrNull == true) return null
        if (obj["active"]?.jsonPrimitive?.booleanOrNull == false) return null

        val id = obj["id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: return null
        val slug = obj["slug"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotBlank() } ?: return null
        val tags = obj["tags"] as? JsonArray
        if (!allowNonFinance && isSportsOrEntertainment(title, tags)) return null

        val endDateRaw = obj["endDate"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val deadlineBj = formatBeijingDeadline(endDateRaw)
        val vol24h = obj["volume24hr"]?.jsonPrimitive?.doubleOrNull ?: 0.0
        val totalVol = obj["volume"]?.jsonPrimitive?.doubleOrNull ?: vol24h
        val category = classifyCategory(title, tags)

        val markets = (obj["markets"] as? JsonArray).orEmpty()
        val outcomes = extractActiveTopOutcomes(markets)
        if (outcomes.isEmpty()) return null

        return PredictionEventSummary(
            eventId = id,
            slug = slug,
            title = title,
            titleZh = localizeEventTitleZh(title),
            category = category,
            deadlineBeijing = deadlineBj,
            volume24hUsd = vol24h,
            totalVolumeUsd = totalVol,
            outcomes = outcomes.take(4),
            officialUrl = if (slug.isNotBlank()) "https://polymarket.com/event/$slug" else "https://polymarket.com",
        )
    }

    fun parseClobHistoryJson(rawJson: String): List<PredictionPricePoint> {
        val root = json.parseToJsonElement(rawJson).jsonObject
        val hist = root["history"]?.jsonArray ?: return emptyList()
        val fmt = DateTimeFormatter.ofPattern("MM-dd HH:mm")
        return hist.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val t = o["t"]?.jsonPrimitive?.contentOrNull?.toLongOrNull() ?: return@mapNotNull null
            val p = o["p"]?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
            val bps = (p * 10_000.0).roundToInt().coerceIn(0, 10_000)
            val label = runCatching {
                Instant.ofEpochSecond(t).atZone(beijingZone).format(fmt)
            }.getOrDefault(t.toString())
            PredictionPricePoint(epochSec = t, dateLabel = label, probBps = bps)
        }
    }

    /**
     * R6-10 & R6-11:
     * - Strictly filters out `closed == true || active == false` sub-markets BEFORE sorting (kills resolved 100% items!).
     * - Finds exact `"Yes"` index in `outcomes[]` and extracts matching `outcomePrices[yesIdx]` AND `clobTokenIds[yesIdx]`
     *   even when Gamma returns `["No", "Yes"]` in reversed order!
     */
    private fun extractActiveTopOutcomes(markets: List<kotlinx.serialization.json.JsonElement>): List<PredictionOutcomeSnapshot> {
        val activeMarkets = markets.mapNotNull { it as? JsonObject }.filter { m ->
            val isClosed = m["closed"]?.jsonPrimitive?.booleanOrNull == true
            val isInactive = m["active"]?.jsonPrimitive?.booleanOrNull == false
            !isClosed && !isInactive
        }
        if (activeMarkets.isEmpty()) return emptyList()

        if (activeMarkets.size > 1) {
            val multi = mutableListOf<PredictionOutcomeSnapshot>()
            for ((idx, m) in activeMarkets.withIndex()) {
                val label = m["groupItemTitle"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
                    ?: m["question"]?.jsonPrimitive?.contentOrNull?.take(40)
                    ?: continue
                val names = parseStringifiedArray(m["outcomes"]?.jsonPrimitive?.contentOrNull)
                val prices = parseStringifiedArray(m["outcomePrices"]?.jsonPrimitive?.contentOrNull)
                val tokens = parseStringifiedArray(m["clobTokenIds"]?.jsonPrimitive?.contentOrNull)
                val yesIdx = names.indexOfFirst { it.equals("Yes", ignoreCase = true) }.takeIf { it >= 0 } ?: 0
                val yesProb = prices.getOrNull(yesIdx)?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: continue
                val delta24h = m["oneDayPriceChange"]?.jsonPrimitive?.doubleOrNull?.times(10_000.0)?.roundToInt()
                multi += PredictionOutcomeSnapshot(
                    id = m["id"]?.jsonPrimitive?.contentOrNull ?: "m-$idx",
                    label = label,
                    labelZh = localizeOutcomeLabelZh(label),
                    clobTokenId = tokens.getOrNull(yesIdx),
                    impliedProbBps = (yesProb * 10_000.0).roundToInt().coerceIn(0, 10_000),
                    change24hBps = delta24h,
                )
            }
            if (multi.isNotEmpty()) {
                return multi.sortedByDescending { it.impliedProbBps }
            }
        }

        // Single binary/categorical market (already filtered active && !closed!)
        val first = activeMarkets.first()
        val names = parseStringifiedArray(first["outcomes"]?.jsonPrimitive?.contentOrNull)
        val prices = parseStringifiedArray(first["outcomePrices"]?.jsonPrimitive?.contentOrNull)
        val tokens = parseStringifiedArray(first["clobTokenIds"]?.jsonPrimitive?.contentOrNull)
        val delta24h = first["oneDayPriceChange"]?.jsonPrimitive?.doubleOrNull?.times(10_000.0)?.roundToInt()
        val yesIdx = names.indexOfFirst { it.equals("Yes", ignoreCase = true) }

        val mapped = names.indices.mapNotNull { i ->
            val p = prices.getOrNull(i)?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return@mapNotNull null
            val isYes = if (yesIdx >= 0) i == yesIdx else i == 0
            PredictionOutcomeSnapshot(
                id = "${first["id"]?.jsonPrimitive?.contentOrNull ?: "o"}-$i",
                label = names[i],
                labelZh = localizeOutcomeLabelZh(names[i]),
                clobTokenId = tokens.getOrNull(i),
                impliedProbBps = (p * 10_000.0).roundToInt().coerceIn(0, 10_000),
                change24hBps = if (isYes) delta24h else delta24h?.let { -it },
            )
        }
        // Put "Yes" first when present so binary cards always foreground the Yes probability cleanly!
        return if (yesIdx >= 0 && mapped.size == 2) {
            listOfNotNull(mapped.getOrNull(yesIdx), mapped.getOrNull(1 - yesIdx))
        } else {
            mapped.sortedByDescending { it.impliedProbBps }
        }
    }

    private fun parseStringifiedArray(raw: String?): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            json.parseToJsonElement(raw).jsonArray.mapNotNull { it.jsonPrimitive.contentOrNull }
        }.getOrDefault(emptyList())
    }

    private fun isSportsOrEntertainment(title: String, tags: JsonArray?): Boolean {
        val text = buildTagSearchText(title, tags)
        return SPORTS_ENTERTAINMENT_KEYWORDS.any { kw -> kw in text }
    }

    private fun buildTagSearchText(title: String, tags: JsonArray?): String = buildString {
        append(' ').append(title.lowercase()).append(' ')
        tags?.forEach { t ->
            val slug = (t as? JsonObject)?.get("slug")?.jsonPrimitive?.contentOrNull.orEmpty()
            val lbl = (t as? JsonObject)?.get("label")?.jsonPrimitive?.contentOrNull.orEmpty()
            append(slug.lowercase()).append(' ').append(lbl.lowercase()).append(' ')
        }
    }

    private fun classifyCategory(title: String, tags: JsonArray?): PredictionCategory {
        val text = buildTagSearchText(title, tags)
        return when {
            listOf("fed", "fomc", "cpi", "inflation", "gdp", "recession", "rate cut", "rate hike", "interest rate", "tariff", "treasury", "payroll")
                .any { it in text } -> PredictionCategory.US_ECONOMY
            listOf("nvda", "nvidia", "apple", "tesla", "tsla", "msft", "microsoft", "amazon", "meta", "earnings", "ipo", "s&p", "nasdaq", "stock", "market cap")
                .any { it in text } -> PredictionCategory.STOCKS_COMPANIES
            listOf("ai ", "artificial intelligence", "llm", "chip", "semiconductor", "gpu", "cloud", "robotics", "spacex", "tech", "bitcoin", "btc", "ethereum")
                .any { it in text } -> PredictionCategory.TECH
            else -> PredictionCategory.HOT
        }
    }

    /** Clean offline Chinese localization for common finance/macro prediction markets (preserving original English!). */
    fun localizeEventTitleZh(title: String): String {
        val t = title.trim()
        val fedMonth = Regex("(?i)fed\\s+(?:rate\\s+)?decision\\s+in\\s+([a-z]+)(?:\\s+(\\d{4}))?").find(t)
        if (fedMonth != null) {
            val m = MONTH_ZH[fedMonth.groupValues[1].lowercase()] ?: fedMonth.groupValues[1]
            val yr = fedMonth.groupValues[2].takeIf { it.isNotBlank() }?.let { "${it}年" }.orEmpty()
            return "美联储${yr}${m}利率决议"
        }
        val btcPrice = Regex("(?i)what\\s+price\\s+will\\s+bitcoin\\s+hit\\s+in\\s+(\\d{4})").find(t)
        if (btcPrice != null) {
            return "${btcPrice.groupValues[1]}年比特币可能触及哪些价格？"
        }
        val recession = Regex("(?i)us\\s+recession\\s+in\\s+(\\d{4})").find(t)
        if (recession != null) {
            return "${recession.groupValues[1]}年美国是否会陷入经济衰退？"
        }
        val rateCuts = Regex("(?i)how\\s+many\\s+fed\\s+rate\\s+cuts\\s+in\\s+(\\d{4})").find(t)
        if (rateCuts != null) {
            return "${rateCuts.groupValues[1]}年美联储将降息几次？"
        }
        return t
    }

    fun localizeOutcomeLabelZh(label: String): String {
        val l = label.trim()
        return when {
            l.equals("Yes", ignoreCase = true) -> "是 (Yes)"
            l.equals("No", ignoreCase = true) -> "否 (No)"
            l.equals("No change", ignoreCase = true) -> "维持利率不变"
            Regex("(?i)^(\\d+)\\+?\\s*bps\\s+decrease$").matches(l) -> {
                val bps = Regex("(\\d+)").find(l)?.groupValues?.get(1) ?: ""
                "降息 $bps 个基点"
            }
            Regex("(?i)^(\\d+)\\+?\\s*bps\\s+increase$").matches(l) -> {
                val bps = Regex("(\\d+)").find(l)?.groupValues?.get(1) ?: ""
                "加息 $bps 个基点"
            }
            else -> l
        }
    }

    fun formatBeijingDeadline(isoUtc: String): String {
        if (isoUtc.isBlank()) return "—"
        return runCatching {
            Instant.parse(isoUtc).atZone(beijingZone).format(beijingFmt)
        }.getOrElse {
            isoUtc.take(16).replace('T', ' ')
        }
    }

    private fun fetchText(url: String): String {
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_INTEL_POLICY,
            rawUrl = url,
            options = io.github.suirinx.gildstep.sync.PolicyValidationOptions(
                allowLoopbackForTest = allowLoopbackForTest,
            ),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Gildstep/1.0")
            .header("Accept", "application/json")
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.string().orEmpty()
        }
    }

    companion object {
        private val SPORTS_ENTERTAINMENT_KEYWORDS = listOf(
            " nba ", " nfl ", " mlb ", " nhl ", " ufc ", " fifa ", " premier league", " champions league",
            " super bowl", " world cup", " soccer", " football", " basketball", " baseball", " tennis",
            " golf", " boxing", " formula 1", " f1 ", " olympics", " sports", " oscars", " grammy",
            " eurovision", " bachelor", " survivor", " reality tv", " mvp ", " playoffs",
        )

        private val MONTH_ZH = mapOf(
            "january" to "1月", "february" to "2月", "march" to "3月", "april" to "4月",
            "may" to "5月", "june" to "6月", "july" to "7月", "august" to "8月",
            "september" to "9月", "october" to "10月", "november" to "11月", "december" to "12月",
        )
    }
}
