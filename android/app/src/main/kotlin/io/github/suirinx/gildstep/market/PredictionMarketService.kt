package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

enum class PredictionCategory(val key: String, val labelZh: String, val labelEn: String) {
    HOT("hot", "热门", "Hot"),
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
    val clobTokenId: String?,
    val impliedProbBps: Int, // 0..10_000 (e.g. 6450 = 64.5%)
    val change24hBps: Int? = null,
)

data class PredictionEventSummary(
    val eventId: String,
    val slug: String,
    val title: String,
    val category: PredictionCategory,
    val deadlineBeijing: String,
    val volume24hUsd: Double,
    val totalVolumeUsd: Double,
    val outcomes: List<PredictionOutcomeSnapshot>,
    val officialUrl: String,
)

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
 * Strictly read-only Polymarket client (`gamma-api.polymarket.com` + `clob.polymarket.com`)
 * routed exclusively through `MARKET_INTEL_POLICY` (Round 5 Batch 4).
 *
 * ZERO wallet/order/trading endpoints; honest `UNAVAILABLE` on offline or provider error.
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
        limit: Int = 36,
    ): PredictionMarketsFeedResult = withContext(Dispatchers.IO) {
        if (!allowOnline) {
            return@withContext PredictionMarketsFeedResult(
                events = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "当前处于离线模式，无法拉取预测市场公开数据。",
                errorEn = "Offline mode enabled; prediction market feed unavailable.",
            )
        }
        val url = "$gammaBaseUrl/events?active=true&closed=false&limit=$limit&order=volume24hr&ascending=false"
        val raw = runCatching { fetchText(url) }.getOrElse { err ->
            return@withContext PredictionMarketsFeedResult(
                events = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "预测市场公开接口暂不可用（${err.message?.take(48) ?: "网络异常"}），点击重试。",
                errorEn = "Prediction market feed temporarily unavailable (${err.message?.take(48) ?: "network error"}).",
            )
        }
        val parsed = runCatching { parseGammaEventsJson(raw) }.getOrDefault(emptyList())
        if (parsed.isEmpty()) {
            PredictionMarketsFeedResult(
                events = emptyList(),
                dataQuality = DataQuality.UNAVAILABLE,
                errorZh = "未解析到有效公开预测事件，请稍后重试。",
                errorEn = "No active prediction events returned; please retry.",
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
            if (pts.isEmpty()) null else PredictionOutcomeHistorySeries(out.id, out.label, pts)
        }
    }

    fun parseGammaEventsJson(rawJson: String): List<PredictionEventSummary> {
        val arr = json.parseToJsonElement(rawJson).jsonArray
        val out = mutableListOf<PredictionEventSummary>()
        for (el in arr) {
            val obj = el as? JsonObject ?: continue
            val id = obj["id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: continue
            val slug = obj["slug"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotBlank() } ?: continue
            val endDateRaw = obj["endDate"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val deadlineBj = formatBeijingDeadline(endDateRaw)
            val vol24h = obj["volume24hr"]?.jsonPrimitive?.doubleOrNull ?: 0.0
            val totalVol = obj["volume"]?.jsonPrimitive?.doubleOrNull ?: vol24h
            val category = classifyCategory(title, obj["tags"] as? JsonArray)

            val markets = (obj["markets"] as? JsonArray).orEmpty()
            val outcomes = extractTopOutcomes(markets)
            if (outcomes.isEmpty()) continue

            out += PredictionEventSummary(
                eventId = id,
                slug = slug,
                title = title,
                category = category,
                deadlineBeijing = deadlineBj,
                volume24hUsd = vol24h,
                totalVolumeUsd = totalVol,
                outcomes = outcomes.take(4),
                officialUrl = if (slug.isNotBlank()) "https://polymarket.com/event/$slug" else "https://polymarket.com",
            )
        }
        return out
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

    private fun extractTopOutcomes(markets: List<kotlinx.serialization.json.JsonElement>): List<PredictionOutcomeSnapshot> {
        if (markets.isEmpty()) return emptyList()
        // Multi-outcome event (e.g. Fed cuts 0/25/50 bps) vs single Yes/No binary market
        val multi = mutableListOf<PredictionOutcomeSnapshot>()
        if (markets.size > 1) {
            for ((idx, mEl) in markets.withIndex()) {
                val m = mEl as? JsonObject ?: continue
                val label = m["groupItemTitle"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
                    ?: m["question"]?.jsonPrimitive?.contentOrNull?.take(32)
                    ?: continue
                val prices = parseStringifiedArray(m["outcomePrices"]?.jsonPrimitive?.contentOrNull)
                val tokens = parseStringifiedArray(m["clobTokenIds"]?.jsonPrimitive?.contentOrNull)
                val yesProb = prices.firstOrNull()?.toDoubleOrNull() ?: continue
                val delta24h = m["oneDayPriceChange"]?.jsonPrimitive?.doubleOrNull?.times(10_000.0)?.roundToInt()
                multi += PredictionOutcomeSnapshot(
                    id = m["id"]?.jsonPrimitive?.contentOrNull ?: "m-$idx",
                    label = label,
                    clobTokenId = tokens.firstOrNull(),
                    impliedProbBps = (yesProb * 10_000.0).roundToInt().coerceIn(0, 10_000),
                    change24hBps = delta24h,
                )
            }
            if (multi.isNotEmpty()) {
                return multi.sortedByDescending { it.impliedProbBps }
            }
        }
        val first = markets.firstOrNull() as? JsonObject ?: return emptyList()
        val names = parseStringifiedArray(first["outcomes"]?.jsonPrimitive?.contentOrNull)
        val prices = parseStringifiedArray(first["outcomePrices"]?.jsonPrimitive?.contentOrNull)
        val tokens = parseStringifiedArray(first["clobTokenIds"]?.jsonPrimitive?.contentOrNull)
        val delta24h = first["oneDayPriceChange"]?.jsonPrimitive?.doubleOrNull?.times(10_000.0)?.roundToInt()
        return names.indices.mapNotNull { i ->
            val p = prices.getOrNull(i)?.toDoubleOrNull() ?: return@mapNotNull null
            PredictionOutcomeSnapshot(
                id = "${first["id"]?.jsonPrimitive?.contentOrNull ?: "o"}-$i",
                label = names[i],
                clobTokenId = tokens.getOrNull(i),
                impliedProbBps = (p * 10_000.0).roundToInt().coerceIn(0, 10_000),
                change24hBps = if (i == 0) delta24h else delta24h?.let { -it },
            )
        }
    }

    private fun parseStringifiedArray(raw: String?): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            json.parseToJsonElement(raw).jsonArray.mapNotNull { it.jsonPrimitive.contentOrNull }
        }.getOrDefault(emptyList())
    }

    private fun classifyCategory(title: String, tags: JsonArray?): PredictionCategory {
        val text = buildString {
            append(title.lowercase())
            tags?.forEach { t ->
                val slug = (t as? JsonObject)?.get("slug")?.jsonPrimitive?.contentOrNull.orEmpty()
                append(' ').append(slug.lowercase())
            }
        }
        return when {
            listOf("fed", "fomc", "cpi", "inflation", "gdp", "recession", "rate cut", "tariff", "treasury", "payroll")
                .any { it in text } -> PredictionCategory.US_ECONOMY
            listOf("nvda", "nvidia", "apple", "tesla", "tsla", "msft", "microsoft", "amazon", "meta", "earnings", "ipo", "s&p", "nasdaq", "stock", "market cap")
                .any { it in text } -> PredictionCategory.STOCKS_COMPANIES
            listOf("ai ", "artificial intelligence", "llm", "chip", "semiconductor", "gpu", "cloud", "robotics", "spacex", "tech")
                .any { it in text } -> PredictionCategory.TECH
            else -> PredictionCategory.HOT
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
}
