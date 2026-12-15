package io.github.suirinx.gildstep.market.providers

import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.nio.charset.Charset
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Tencent real-time spot quote provider (`qt.gtimg.cn`) under `MARKET_DATA_POLICY`:
 * - Supports `CN_A` (incl. `bj920xxx`), `CN_ETF`, `HK` (`hk00700`), and `US` (`usAAPL`).
 * - Decodes GBK/UTF-8 tilde-delimited payloads cleanly without fabricating missing timestamps.
 */
class TencentProvider(
    private val baseUrl: String = DEFAULT_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    val sourceId: String = "tencent"

    suspend fun fetchQuote(identity: InstrumentIdentity): UnifiedQuote? = withContext(Dispatchers.IO) {
        val tcSym = identity.providerSymbolMap["tencent"] ?: return@withContext null
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(tcSym)

        val url = "${baseUrl.trimEnd('/')}/q=$tcSym"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)

        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()

        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@withContext null
            val rawBytes = resp.body?.bytes() ?: return@withContext null
            val text = decodeGbkOrUtf8(rawBytes)
            parseTencentLine(identity, tcSym, text, nowProvider())
        }
    }

    internal fun parseTencentLine(
        identity: InstrumentIdentity,
        tcSym: String,
        body: String,
        fetchedInstant: Instant,
    ): UnifiedQuote? {
        val quoteStart = body.indexOf('"')
        val quoteEnd = body.lastIndexOf('"')
        if (quoteStart < 0 || quoteEnd <= quoteStart) return null
        val fields = body.substring(quoteStart + 1, quoteEnd).split('~')
        if (fields.size < 5) return null

        val priceStr = fields.getOrNull(3)?.trim().orEmpty()
        val prevCloseStr = fields.getOrNull(4)?.trim().orEmpty()
        val priceScaled = (MoneyMath.parseScaledPrice(priceStr) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L } ?: return null
        val prevCloseScaled = (MoneyMath.parseScaledPrice(prevCloseStr) as? MoneyParseResult.Ok)?.value
            ?.takeIf { it > 0L }

        val changeBps = if (prevCloseScaled != null && prevCloseScaled > 0L) {
            MoneyMath.mulDivHalfEven(priceScaled - prevCloseScaled, MoneyMath.BPS_SCALE, prevCloseScaled).toInt()
        } else {
            null
        }

        // Field 30 is timestamp in YYYYMMDDHHmmss (CN/HK) or YYYY-MM-DD HH:mm:ss (US); null if absent/blank
        val zone = runCatching { ZoneId.of(identity.tradingTimezone) }.getOrDefault(ZoneId.of("Asia/Shanghai"))
        val rawTs = fields.getOrNull(30)?.trim().orEmpty()
        val observedInstant = parseTencentTimestamp(rawTs, zone)
        val observedAt = observedInstant?.toString()
        val fetchedAt = fetchedInstant.toString()
        val tradeDate = (observedInstant ?: fetchedInstant).atZone(zone).toLocalDate()
            .format(DateTimeFormatter.ISO_LOCAL_DATE)

        return UnifiedQuote(
            instrumentId = identity.identityKey,
            source = sourceId,
            originalSymbol = tcSym,
            market = identity.market,
            currency = identity.currency,
            priceUnit = identity.quoteUnit,
            priceScaled = priceScaled,
            prevCloseScaled = prevCloseScaled,
            changeBps = changeBps,
            priceType = "spot",
            marketTradeDate = tradeDate,
            observedAt = observedAt,
            fetchedAt = fetchedAt,
            quality = "live",
            firstAvailableAt = observedAt ?: fetchedAt,
        )
    }

    private fun parseTencentTimestamp(raw: String, zone: ZoneId): Instant? {
        if (raw.isBlank()) return null
        return runCatching {
            when {
                Regex("^\\d{14}$").matches(raw) -> {
                    LocalDateTime.parse(raw, DateTimeFormatter.ofPattern("yyyyMMddHHmmss")).atZone(zone).toInstant()
                }
                Regex("^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}$").matches(raw) -> {
                    LocalDateTime.parse(raw, DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")).atZone(zone).toInstant()
                }
                Regex("^\\d{4}/\\d{2}/\\d{2} \\d{2}:\\d{2}:\\d{2}$").matches(raw) -> {
                    LocalDateTime.parse(raw, DateTimeFormatter.ofPattern("yyyy/MM/dd HH:mm:ss")).atZone(zone).toInstant()
                }
                else -> null
            }
        }.getOrNull()
    }

    private fun decodeGbkOrUtf8(bytes: ByteArray): String =
        runCatching { String(bytes, Charset.forName("GBK")) }.getOrElse { String(bytes, Charsets.UTF_8) }

    companion object {
        const val DEFAULT_BASE_URL = "https://qt.gtimg.cn"
    }
}
