package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

data class MarketSourceProbeResult(
    val sourceId: String,
    val labelZh: String,
    val labelEn: String,
    val ok: Boolean,
    val httpStatus: Int?,
    val latencyMs: Long,
    val checkedAtUtc: String,
    val detailZh: String,
    val detailEn: String,
)

/**
 * Round 7 Wave 1: Live Public Market Data Source Connectivity & Latency Probe Service.
 *
 * Tests 6 core public endpoints concurrently (Yahoo, Tencent, EastMoney, SEC EDGAR, Nasdaq, CNN)
 * strictly enforcing `MARKET_QUOTE_POLICY` / `MARKET_INTEL_POLICY` and sending ZERO user/ledger data.
 */
class MarketSourceProbeService(
    private val quoteClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_QUOTE_POLICY, 4_500L, 5_000L),
    private val intelClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 4_500L, 5_000L),
    private val yahooBaseUrl: String = "https://query1.finance.yahoo.com",
    private val tencentBaseUrl: String = "https://qt.gtimg.cn",
    private val eastMoneyBaseUrl: String = "https://push2his.eastmoney.com",
    private val secBaseUrl: String = "https://data.sec.gov",
    private val nasdaqBaseUrl: String = "https://api.nasdaq.com",
    private val cnnBaseUrl: String = "https://production.dataviz.cnn.io",
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private data class ProbeSpec(
        val id: String,
        val labelZh: String,
        val labelEn: String,
        val url: String,
        val policy: NetworkPolicyId,
        val client: OkHttpClient,
        val headers: Map<String, String>,
    )

    suspend fun probeAll(): List<MarketSourceProbeResult> = withContext(Dispatchers.IO) {
        val specs = listOf(
            ProbeSpec(
                id = "tencent",
                labelZh = "腾讯行情",
                labelEn = "Tencent Quotes",
                url = "${tencentBaseUrl.trimEnd('/')}/q=sh000300,usAAPL",
                policy = NetworkPolicyId.MARKET_QUOTE_POLICY,
                client = quoteClient,
                headers = mapOf("User-Agent" to CHROME_UA),
            ),
            ProbeSpec(
                id = "yahoo",
                labelZh = "Yahoo Finance",
                labelEn = "Yahoo Finance",
                url = "${yahooBaseUrl.trimEnd('/')}/v8/finance/chart/AAPL?range=1d&interval=1d",
                policy = NetworkPolicyId.MARKET_QUOTE_POLICY,
                client = quoteClient,
                headers = mapOf("User-Agent" to CHROME_UA),
            ),
            ProbeSpec(
                id = "eastmoney",
                labelZh = "东方财富",
                labelEn = "EastMoney",
                url = "${eastMoneyBaseUrl.trimEnd('/')}/api/qt/stock/kline/get?secid=1.000300&klt=101&fqt=1&beg=0&end=20500101&lmt=2&fields1=f1&fields2=f51,f53",
                policy = NetworkPolicyId.MARKET_QUOTE_POLICY,
                client = quoteClient,
                headers = mapOf("User-Agent" to CHROME_UA, "Referer" to "https://quote.eastmoney.com/"),
            ),
            ProbeSpec(
                id = "sec_edgar",
                labelZh = "SEC EDGAR",
                labelEn = "SEC EDGAR",
                url = "${secBaseUrl.trimEnd('/')}/submissions/CIK0001067983.json",
                policy = NetworkPolicyId.MARKET_INTEL_POLICY,
                client = intelClient,
                headers = mapOf("User-Agent" to SEC_UA, "Accept" to "application/json"),
            ),
            ProbeSpec(
                id = "nasdaq",
                labelZh = "Nasdaq 日历",
                labelEn = "Nasdaq Calendar",
                url = "${nasdaqBaseUrl.trimEnd('/')}/api/analyst/AAPL/earnings-date",
                policy = NetworkPolicyId.MARKET_INTEL_POLICY,
                client = intelClient,
                headers = mapOf("User-Agent" to CHROME_UA, "Accept" to "application/json"),
            ),
            ProbeSpec(
                id = "cnn",
                labelZh = "CNN 市场情绪",
                labelEn = "CNN Sentiment",
                url = "${cnnBaseUrl.trimEnd('/')}/index/fearandgreed/graphdata",
                policy = NetworkPolicyId.MARKET_INTEL_POLICY,
                client = intelClient,
                headers = mapOf(
                    "User-Agent" to CHROME_UA,
                    "Referer" to "https://www.cnn.com/markets/fear-and-greed",
                    "Accept" to "application/json",
                ),
            ),
        )

        coroutineScope {
            specs.map { spec ->
                async { probeOne(spec) }
            }.awaitAll()
        }
    }

    private fun probeOne(spec: ProbeSpec): MarketSourceProbeResult {
        val checkedAt = nowProvider().toString()
        val startNs = System.nanoTime()
        return runCatching {
            NetworkPolicies.assertOutboundUrl(spec.policy, spec.url, validationOptions)
            val reqBuilder = Request.Builder().url(spec.url).get()
            spec.headers.forEach { (k, v) -> reqBuilder.header(k, v) }
            spec.client.newCall(reqBuilder.build()).execute().use { resp ->
                val elapsedMs = ((System.nanoTime() - startNs) / 1_000_000L).coerceAtLeast(1L)
                val bodyNonEmpty = (resp.body?.contentLength() ?: 1L) != 0L
                val ok = resp.isSuccessful && bodyNonEmpty
                MarketSourceProbeResult(
                    sourceId = spec.id,
                    labelZh = spec.labelZh,
                    labelEn = spec.labelEn,
                    ok = ok,
                    httpStatus = resp.code,
                    latencyMs = elapsedMs,
                    checkedAtUtc = checkedAt,
                    detailZh = if (ok) "连通正常 (${elapsedMs} ms)" else "HTTP ${resp.code} (${elapsedMs} ms)",
                    detailEn = if (ok) "Reachable (${elapsedMs} ms)" else "HTTP ${resp.code} (${elapsedMs} ms)",
                )
            }
        }.getOrElse { err ->
            val elapsedMs = ((System.nanoTime() - startNs) / 1_000_000L).coerceAtLeast(1L)
            MarketSourceProbeResult(
                sourceId = spec.id,
                labelZh = spec.labelZh,
                labelEn = spec.labelEn,
                ok = false,
                httpStatus = null,
                latencyMs = elapsedMs,
                checkedAtUtc = checkedAt,
                detailZh = YahooQuoteNormalizer.friendlyMarketError(err, isZh = true),
                detailEn = YahooQuoteNormalizer.friendlyMarketError(err, isZh = false),
            )
        }
    }

    companion object {
        private const val CHROME_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        private const val SEC_UA = "GildstepPersonalResearch/1.0 (contact@gildstep.local)"
    }
}
