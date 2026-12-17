package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.ByteArrayInputStream
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import org.w3c.dom.Element

/**
 * Raw public market newsflash or RSS headline prior to locale translation (T24 + Round 7 Wave 1).
 */
@Serializable
data class RawMarketNewsflashItem(
    val id: String,
    val title: String,
    val summary: String,
    val sourceLanguage: String, // "zh" | "en"
    val sourceNameZh: String,
    val sourceNameEn: String,
    val publishedAtUtc: String,
    val relatedSymbols: List<String> = emptyList(),
    val url: String? = null,
    val isLive: Boolean = false,
)

/**
 * Round 7 Wave 1: Real 48-Hour Public Financial Newsflash Aggregator strictly governed by
 * [NetworkPolicyId.MARKET_INTEL_POLICY]:
 * - Sina Finance Live 7×24 (`zhibo.sina.com.cn/api/zhibo/feed?zhibo_id=152`, paginated pages 1..3)
 * - EastMoney 7×24 Chinese fast news (`np-listapi.eastmoney.com`)
 * - Yahoo Finance US market headline RSS (`feeds.finance.yahoo.com`)
 *
 * Truthfulness Redlines:
 * - Strictly filters ALL items to the **last 48 hours** (`publishedAt >= now - 48h`).
 * - ZERO static fake-timestamp fallback articles! When offline or all sources fail, returns `emptyList()`.
 * - Strictly ZERO user portfolio, ledger, or account identifiers are ever transmitted.
 */
class MarketNewsflashService(
    private val eastMoneyNewsBaseUrl: String = DEFAULT_EASTMONEY_NEWS_BASE_URL,
    private val yahooRssBaseUrl: String = DEFAULT_YAHOO_RSS_BASE_URL,
    private val sinaLiveBaseUrl: String = DEFAULT_SINA_LIVE_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 6_000L, 7_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    suspend fun fetchNewsflashes(
        allowOnline: Boolean = true,
        limit: Int = 40,
        windowHours: Long = DEFAULT_WINDOW_HOURS,
    ): List<RawMarketNewsflashItem> {
        if (!allowOnline) return emptyList()

        return withContext(Dispatchers.IO) {
            val nowUtc = nowProvider()
            val cutoff = nowUtc.minusSeconds(windowHours.coerceAtLeast(1L) * 3_600L)

            val collected = coroutineScope {
                val sinaDef = async { runCatching { fetchSinaLive724(pages = 3) }.getOrDefault(emptyList()) }
                val emDef = async { runCatching { fetchEastMoney724() }.getOrDefault(emptyList()) }
                val yahooDef = async { runCatching { fetchYahooUsRss() }.getOrDefault(emptyList()) }
                listOf(sinaDef, emDef, yahooDef).awaitAll().flatten()
            }

            filterLastWindow(collected, cutoff, nowUtc)
                .distinctBy { it.id }
                .distinctBy { "${it.sourceLanguage}:${it.title.trim().take(36)}" }
                .sortedByDescending { it.publishedAtUtc }
                .take(limit.coerceAtLeast(1))
        }
    }

    internal fun filterLastWindow(
        items: List<RawMarketNewsflashItem>,
        cutoffUtc: Instant,
        nowUtc: Instant = nowProvider(),
    ): List<RawMarketNewsflashItem> = items.filter { item ->
        val ts = runCatching { Instant.parse(item.publishedAtUtc) }.getOrNull() ?: return@filter false
        !ts.isBefore(cutoffUtc) && !ts.isAfter(nowUtc.plusSeconds(300L))
    }

    private fun fetchSinaLive724(pages: Int = 3): List<RawMarketNewsflashItem> {
        val out = mutableListOf<RawMarketNewsflashItem>()
        val cutoff = nowProvider().minusSeconds(DEFAULT_WINDOW_HOURS * 3_600L)
        for (page in 1..pages.coerceIn(1, 4)) {
            val url = "${sinaLiveBaseUrl.trimEnd('/')}/api/zhibo/feed?page=$page&page_size=25&zhibo_id=152"
            NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", CHROME_UA)
                .header("Referer", "https://finance.sina.com.cn/7x24/")
                .get()
                .build()
            val batch = client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use emptyList()
                parseSinaLive724Json(resp.body?.string().orEmpty())
            }
            if (batch.isEmpty()) break
            out += batch
            val oldest = batch.mapNotNull { runCatching { Instant.parse(it.publishedAtUtc) }.getOrNull() }.minOrNull()
            if (oldest != null && oldest.isBefore(cutoff)) break
        }
        return out
    }

    internal fun parseSinaLive724Json(body: String): List<RawMarketNewsflashItem> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val list = root["result"]?.jsonObject
            ?.get("data")?.jsonObject
            ?.get("feed")?.jsonObject
            ?.get("list")?.jsonArray ?: return emptyList()

        val out = mutableListOf<RawMarketNewsflashItem>()
        for (el in list) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val rawId = obj["id"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val richText = stripHtmlTags(obj["rich_text"]?.jsonPrimitive?.contentOrNull.orEmpty())
            if (richText.isBlank()) continue
            val createTime = obj["create_time"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val isoTime = parseBeijingTimestamp(createTime) ?: continue
            val docUrl = obj["docurl"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.startsWith("http") }

            val bracketTitle = Regex("^【([^】]{4,80})】").find(richText)?.groupValues?.getOrNull(1)?.trim()
            val title = bracketTitle ?: richText.take(64).let { if (richText.length > 64) "$it…" else it }
            val summary = if (bracketTitle != null) {
                richText.removePrefix("【$bracketTitle】").trim().ifBlank { richText }
            } else {
                richText
            }
            out += RawMarketNewsflashItem(
                id = "sina724:${rawId.ifBlank { title.hashCode().toString() }}",
                title = title,
                summary = summary,
                sourceLanguage = "zh",
                sourceNameZh = "新浪财经 7×24 快讯",
                sourceNameEn = "Sina Finance 7x24 Wire",
                publishedAtUtc = isoTime,
                relatedSymbols = extractKnownTickers("$title $summary"),
                url = docUrl,
                isLive = true,
            )
        }
        return out
    }

    private fun fetchEastMoney724(): List<RawMarketNewsflashItem> {
        val url = "${eastMoneyNewsBaseUrl.trimEnd('/')}/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=30&req_trace=1"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", CHROME_UA)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseEastMoney724Json(resp.body?.string().orEmpty())
        }
    }

    private fun fetchYahooUsRss(): List<RawMarketNewsflashItem> {
        val url = "${yahooRssBaseUrl.trimEnd('/')}/rss/2.0/headline?s=NVDA,AAPL,MSFT,AMZN,GOOGL,META,TSLA,SPY,QQQ&region=US&lang=en-US"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", CHROME_UA)
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseYahooRssXml(resp.body?.string().orEmpty())
        }
    }

    internal fun parseEastMoney724Json(body: String): List<RawMarketNewsflashItem> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val data = root["data"]?.jsonObject ?: return emptyList()
        val list = data["fastNewsList"]?.jsonArray ?: return emptyList()
        val out = mutableListOf<RawMarketNewsflashItem>()
        for (el in list) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val code = obj["code"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val summary = obj["summary"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val showTime = obj["showTime"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val effectiveTitle = title.ifBlank { summary.take(80) }
            if (effectiveTitle.isBlank()) continue
            val isoTime = parseBeijingTimestamp(showTime) ?: continue
            out += RawMarketNewsflashItem(
                id = "em724:${code.ifBlank { effectiveTitle.hashCode().toString() }}",
                title = effectiveTitle,
                summary = summary.ifBlank { effectiveTitle },
                sourceLanguage = "zh",
                sourceNameZh = "东方财富 7×24 快讯",
                sourceNameEn = "EastMoney 7x24 Wire",
                publishedAtUtc = isoTime,
                relatedSymbols = extractKnownTickers("$effectiveTitle $summary"),
                isLive = true,
            )
        }
        return out
    }

    internal fun parseYahooRssXml(xmlBody: String): List<RawMarketNewsflashItem> {
        if (xmlBody.isBlank()) return emptyList()
        return runCatching {
            val factory = DocumentBuilderFactory.newInstance().apply {
                runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
                runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
                runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
                isExpandEntityReferences = false
            }
            val doc = factory.newDocumentBuilder().parse(ByteArrayInputStream(xmlBody.toByteArray(Charsets.UTF_8)))
            val items = doc.getElementsByTagName("item")
            val out = mutableListOf<RawMarketNewsflashItem>()
            for (i in 0 until items.length) {
                val elem = items.item(i) as? Element ?: continue
                val title = childText(elem, "title").trim()
                if (title.isBlank()) continue
                val desc = stripHtmlTags(childText(elem, "description")).trim().ifBlank { title }
                val guid = childText(elem, "guid").trim().ifBlank { "item-$i-${title.hashCode()}" }
                val link = childText(elem, "link").trim().ifBlank { null }
                val pubDateRaw = childText(elem, "pubDate").trim()
                val isoTime = if (pubDateRaw.isNotBlank()) {
                    runCatching {
                        ZonedDateTime.parse(pubDateRaw, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toString()
                    }.getOrNull() ?: continue
                } else {
                    nowProvider().toString()
                }
                out += RawMarketNewsflashItem(
                    id = "yahoo:$guid",
                    title = title,
                    summary = desc,
                    sourceLanguage = "en",
                    sourceNameZh = "雅虎财经美股快讯",
                    sourceNameEn = "Yahoo Finance US Wire",
                    publishedAtUtc = isoTime,
                    relatedSymbols = extractKnownTickers("$title $desc"),
                    url = link,
                    isLive = true,
                )
            }
            out
        }.getOrDefault(emptyList())
    }

    private fun childText(parent: Element, tag: String): String {
        val nodes = parent.getElementsByTagName(tag)
        if (nodes.length == 0) return ""
        return nodes.item(0)?.textContent.orEmpty()
    }

    private fun stripHtmlTags(raw: String): String =
        raw.replace(Regex("<[^>]+>"), " ").replace(Regex("\\s+"), " ").trim()

    private fun parseBeijingTimestamp(raw: String): String? {
        if (raw.length < 16) return null
        val normalized = raw.trim().replace(" ", "T").let { s ->
            if (s.length == 16) "$s:00+08:00" else "$s+08:00"
        }
        return runCatching { ZonedDateTime.parse(normalized).toInstant().toString() }.getOrNull()
    }

    private fun extractKnownTickers(text: String): List<String> {
        val candidates = listOf(
            "NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "AMD", "TSM",
            "PLTR", "QQQ", "SPY", "VOO", "600519", "00700",
        )
        val upper = text.uppercase(Locale.ROOT)
        return candidates.filter { sym ->
            Regex("""(?<![A-Z0-9])${Regex.escape(sym)}(?![A-Z0-9])""").containsMatchIn(upper)
        }
    }

    companion object {
        const val DEFAULT_WINDOW_HOURS: Long = 48L
        const val DEFAULT_EASTMONEY_NEWS_BASE_URL = "https://np-listapi.eastmoney.com"
        const val DEFAULT_YAHOO_RSS_BASE_URL = "https://feeds.finance.yahoo.com"
        const val DEFAULT_SINA_LIVE_BASE_URL = "https://zhibo.sina.com.cn"
        private const val CHROME_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    }
}
