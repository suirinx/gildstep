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
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import org.w3c.dom.Element

/**
 * Raw public market newsflash or RSS headline prior to locale translation (T24).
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
 * Public read-only financial newsflash & US market RSS fetcher strictly governed by
 * [NetworkPolicyId.MARKET_DATA_POLICY]:
 * - EastMoney 7×24 Chinese fast news (`np-listapi.eastmoney.com`)
 * - Yahoo Finance US market headline RSS (`feeds.finance.yahoo.com`)
 * - Graceful deterministic offline curated fallback (mix of English US/SEC headlines & Chinese macro/QDII flashes)
 *   so bidirectional translation + "查看原文 / Original" always work seamlessly offline or online.
 *
 * Strictly ZERO user portfolio, ledger, or account identifiers are ever transmitted.
 */
class MarketNewsflashService(
    private val eastMoneyNewsBaseUrl: String = DEFAULT_EASTMONEY_NEWS_BASE_URL,
    private val yahooRssBaseUrl: String = DEFAULT_YAHOO_RSS_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 5_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun fetchNewsflashes(
        allowOnline: Boolean = true,
        limit: Int = 12,
    ): List<RawMarketNewsflashItem> {
        if (!allowOnline) return curatedFallbackNewsflashes(nowProvider()).take(limit)

        return withContext(Dispatchers.IO) {
            val collected = mutableListOf<RawMarketNewsflashItem>()
            collected += runCatching { fetchEastMoney724() }.getOrDefault(emptyList())
            collected += runCatching { fetchYahooUsRss() }.getOrDefault(emptyList())
            if (collected.isEmpty()) {
                curatedFallbackNewsflashes(nowProvider()).take(limit)
            } else {
                // Live newsflashes ALWAYS take top priority; curated fallbacks only fill remaining slots
                val liveSorted = collected.distinctBy { it.id }.sortedByDescending { it.publishedAtUtc }
                val liveIds = liveSorted.map { it.id }.toSet()
                val padding = curatedFallbackNewsflashes(nowProvider()).filter { it.id !in liveIds }
                (liveSorted + padding).take(limit)
            }
        }
    }

    private fun fetchEastMoney724(): List<RawMarketNewsflashItem> {
        val url = "${eastMoneyNewsBaseUrl.trimEnd('/')}/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=8&req_trace=1"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseEastMoney724Json(resp.body?.string().orEmpty())
        }
    }

    private fun fetchYahooUsRss(): List<RawMarketNewsflashItem> {
        val url = "${yahooRssBaseUrl.trimEnd('/')}/rss/2.0/headline?s=NVDA,AAPL,MSFT,SPY,QQQ&region=US&lang=en-US"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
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
            val code = obj["code"]?.jsonPrimitive?.content?.trim().orEmpty()
            val title = obj["title"]?.jsonPrimitive?.content?.trim().orEmpty()
            val summary = obj["summary"]?.jsonPrimitive?.content?.trim().orEmpty()
            val showTime = obj["showTime"]?.jsonPrimitive?.content?.trim().orEmpty()
            val effectiveTitle = title.ifBlank { summary.take(80) }
            if (effectiveTitle.isBlank()) continue
            val isoTime = parseEastMoneyShowTime(showTime) ?: nowProvider().toString()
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
                val isoTime = runCatching {
                    ZonedDateTime.parse(pubDateRaw, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toString()
                }.getOrElse { nowProvider().toString() }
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

    private fun parseEastMoneyShowTime(raw: String): String? {
        if (raw.length < 16) return null
        // Format: "2026-12-16 14:30:05" (Asia/Shanghai)
        val normalized = raw.replace(" ", "T") + "+08:00"
        return runCatching { ZonedDateTime.parse(normalized).toInstant().toString() }.getOrNull()
    }

    private fun extractKnownTickers(text: String): List<String> {
        val candidates = listOf("NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "QQQ", "SPY", "VOO", "600519", "00700")
        val upper = text.uppercase(Locale.ROOT)
        return candidates.filter { sym ->
            Regex("""(?<![A-Z0-9])${Regex.escape(sym)}(?![A-Z0-9])""").containsMatchIn(upper)
        }
    }

    companion object {
        const val DEFAULT_EASTMONEY_NEWS_BASE_URL = "https://np-listapi.eastmoney.com"
        const val DEFAULT_YAHOO_RSS_BASE_URL = "https://feeds.finance.yahoo.com"

        fun curatedFallbackNewsflashes(nowUtc: Instant = Instant.now()): List<RawMarketNewsflashItem> = listOf(
            RawMarketNewsflashItem(
                id = "curated:us:sec8k-nvda",
                title = "NVIDIA Corp. (NVDA) Form 8-K Item 2.02: Quarterly Financial Results Filed",
                summary = "NVIDIA Corp. filed Form 8-K with SEC reporting quarterly data center revenue and gross margin guidance.",
                sourceLanguage = "en",
                sourceNameZh = "SEC 公开公告摘要",
                sourceNameEn = "SEC Filing Wire",
                publishedAtUtc = nowUtc.minusSeconds(300).toString(),
                relatedSymbols = listOf("NVDA", "QQQ", "SPY"),
                isLive = false,
            ),
            RawMarketNewsflashItem(
                id = "curated:us:div-aapl",
                title = "Apple Inc. (AAPL) Quarterly Cash Dividend Ex-Date Notice",
                summary = "Apple Inc. confirmed quarterly cash dividend schedule for common shareholders with no changes to buyback authorization.",
                sourceLanguage = "en",
                sourceNameZh = "美股市场快讯",
                sourceNameEn = "Yahoo Finance US Wire",
                publishedAtUtc = nowUtc.minusSeconds(900).toString(),
                relatedSymbols = listOf("AAPL", "QQQ", "VOO"),
                isLive = false,
            ),
            RawMarketNewsflashItem(
                id = "curated:zh:qdii-quota",
                title = "多家公募基金调整纳指100与标普500相关QDII单日申购限额，赎回业务正常办理",
                summary = "受外汇投资额度统筹安排影响，部分QDII联接基金维持单日单账户100元至1000元限额，投资者可关注场内ETF溢价率变化。",
                sourceLanguage = "zh",
                sourceNameZh = "东方财富 7×24 快讯",
                sourceNameEn = "EastMoney 7x24 Wire",
                publishedAtUtc = nowUtc.minusSeconds(1500).toString(),
                relatedSymbols = listOf("016532", "270042", "050025", "513100"),
                isLive = false,
            ),
            RawMarketNewsflashItem(
                id = "curated:zh:lpr-macro",
                title = "全国银行间同业拆借中心公布最新贷款市场报价利率（LPR），1年期与5年期保持平稳",
                summary = "央行公开市场流动性维持合理充裕，高股息红利板块与核心宽基ETF资金流入延续。",
                sourceLanguage = "zh",
                sourceNameZh = "东方财富 7×24 快讯",
                sourceNameEn = "EastMoney 7x24 Wire",
                publishedAtUtc = nowUtc.minusSeconds(2400).toString(),
                relatedSymbols = listOf("510300", "510880", "600519"),
                isLive = false,
            ),
            RawMarketNewsflashItem(
                id = "curated:us:msft-10q",
                title = "Microsoft Corp. (MSFT) Form 10-Q: Cloud Segment Margin Expands",
                summary = "Microsoft Corp. published Form 10-Q detailing intelligent cloud growth and capital expenditure trajectory.",
                sourceLanguage = "en",
                sourceNameZh = "SEC 公开公告摘要",
                sourceNameEn = "SEC Filing Wire",
                publishedAtUtc = nowUtc.minusSeconds(3600).toString(),
                relatedSymbols = listOf("MSFT", "QQQ", "SPY"),
                isLive = false,
            ),
        )
    }
}
