package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.net.URLEncoder
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

@Serializable
enum class TranslationStatus {
    NATIVE,
    L1_TEMPLATE,
    CACHED,
    TRANSLATED,
    UNTRANSLATED,
}

@Serializable
data class TranslatedTextResult(
    val displayText: String,
    val originalText: String,
    val targetLocale: AppLocale,
    val status: TranslationStatus,
    val provider: String = "",
) {
    val isTranslatedFromForeign: Boolean
        get() = status in setOf(TranslationStatus.L1_TEMPLATE, TranslationStatus.CACHED, TranslationStatus.TRANSLATED) &&
            displayText != originalText
}

@Serializable
data class TranslatedNewsflashItem(
    val id: String,
    val publishedAtUtc: String,
    val sourceNameZh: String,
    val sourceNameEn: String,
    val sourceLanguage: String,
    val relatedSymbols: List<String>,
    val displayTitle: String,
    val originalTitle: String,
    val displaySummary: String,
    val originalSummary: String,
    val titleStatus: TranslationStatus,
    val summaryStatus: TranslationStatus,
    val targetLocale: AppLocale,
    val url: String? = null,
    val isLive: Boolean = false,
) {
    fun displaySourceName(isZh: Boolean): String = if (isZh) sourceNameZh else sourceNameEn
    val hasOriginalToggle: Boolean
        get() = (displayTitle != originalTitle || displaySummary != originalSummary) &&
            (titleStatus != TranslationStatus.NATIVE || summaryStatus != TranslationStatus.NATIVE)
}

/**
 * 3-Layer Bidirectional Real-Time Financial News & Disclosure Translator (T24):
 * - **L1 (0ms Offline)**: Deterministic SEC 8-K item dictionary (all 12 codes), EastMoney `SGZT` quota
 *   notices, and structured Form 8-K / 10-Q / 10-K / 6-K / 20-F / dividend / earnings templates.
 * - **L2 (SQLite Cache)**: 7-day TTL cache in `gildstep_market_cache.db` (`realtime_translation_cache`).
 * - **L3 (Zero-Config Public Translator + US Stock Anchor Lock)**:
 *   - Wraps US official names & tickers via [UsStockNamePolicy.protectUsStockNamesForTranslation] so
 *     `NVIDIA Corp.`, `Apple Inc.`, `NVDA`, `AAPL` are NEVER mangled into Chinese!
 *   - China-reachable primary (`api.mymemory.translated.net`) + global fallback (`translate.googleapis.com`)
 *     under strict [NetworkPolicyId.MARKET_DATA_POLICY], 4s timeout, sending ONLY a single public news
 *     sentence (ZERO user portfolio, account, or ledger data!).
 *   - Respects user Settings kill-switch (`realtimeTranslationEnabled = false` -> L1 + L2 only, ZERO network!).
 */
class RealtimeTranslationService(
    private val cacheDbHelper: MarketCacheDbHelper? = null,
    private val myMemoryBaseUrl: String = DEFAULT_MYMEMORY_BASE_URL,
    private val googleTranslateBaseUrl: String = DEFAULT_GOOGLE_TRANSLATE_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 4_000L, 4_000L),
    private val nowProvider: () -> Instant = { Instant.now() },
) {
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun translateText(
        text: String,
        targetLocale: AppLocale,
        realtimeTranslationEnabled: Boolean = true,
    ): TranslatedTextResult {
        val clean = text.trim()
        if (clean.isEmpty()) {
            return TranslatedTextResult(clean, clean, targetLocale, TranslationStatus.NATIVE)
        }
        if (!needsTranslation(clean, targetLocale)) {
            return TranslatedTextResult(clean, clean, targetLocale, TranslationStatus.NATIVE)
        }

        // Layer 1: 0ms Offline Financial Dictionary & Structured Templates
        translateL1OfflineTemplate(clean, targetLocale)?.let { l1 ->
            return TranslatedTextResult(
                displayText = l1,
                originalText = clean,
                targetLocale = targetLocale,
                status = TranslationStatus.L1_TEMPLATE,
                provider = "l1_template",
            )
        }

        // Layer 2: 7-day SQLite Cache
        val cacheKey = computeCacheKey(clean, targetLocale)
        val sourceHash = SyncCrypto.sha256Hex(clean.toByteArray(Charsets.UTF_8))
        val cached = withContext(Dispatchers.IO) {
            cacheDbHelper?.readCachedTranslation(cacheKey = cacheKey, nowUtc = nowProvider())
        }
        if (cached != null && cached.translatedText.isNotBlank()) {
            return TranslatedTextResult(
                displayText = cached.translatedText,
                originalText = clean,
                targetLocale = targetLocale,
                status = TranslationStatus.CACHED,
                provider = cached.provider,
            )
        }

        // Respect Settings kill-switch: ZERO outbound network translation when disabled!
        if (!realtimeTranslationEnabled) {
            return TranslatedTextResult(
                displayText = clean,
                originalText = clean,
                targetLocale = targetLocale,
                status = TranslationStatus.UNTRANSLATED,
                provider = "disabled",
            )
        }

        // Layer 3: Public Read-Only Translator with US Stock Anchor Lock
        return withContext(Dispatchers.IO) {
            val protected = UsStockNamePolicy.protectUsStockNamesForTranslation(clean)
            val fromLang = if (targetLocale == AppLocale.ZH_CN) "en" else "zh-CN"
            val toLang = if (targetLocale == AppLocale.ZH_CN) "zh-CN" else "en"

            val primaryRaw = runCatching {
                queryMyMemory(protected.protectedText, fromLang, toLang)
            }.getOrNull()

            val (translatedRaw, providerName) = if (!primaryRaw.isNullOrBlank()) {
                primaryRaw to "mymemory"
            } else {
                val fallbackRaw = runCatching {
                    queryGoogleTranslate(protected.protectedText, fromLang, toLang)
                }.getOrNull()
                if (!fallbackRaw.isNullOrBlank()) fallbackRaw to "google_gtx" else null to ""
            }

            if (translatedRaw.isNullOrBlank()) {
                TranslatedTextResult(
                    displayText = clean,
                    originalText = clean,
                    targetLocale = targetLocale,
                    status = TranslationStatus.UNTRANSLATED,
                    provider = "fallback_original",
                )
            } else {
                val restored = UsStockNamePolicy.restoreProtectedUsStockNames(translatedRaw, protected.tokenMap).trim()
                cacheDbHelper?.writeCachedTranslation(
                    cacheKey = cacheKey,
                    sourceHash = sourceHash,
                    targetLocale = targetLocale.languageTag,
                    translatedText = restored,
                    provider = providerName,
                    nowUtc = nowProvider(),
                )
                TranslatedTextResult(
                    displayText = restored,
                    originalText = clean,
                    targetLocale = targetLocale,
                    status = TranslationStatus.TRANSLATED,
                    provider = providerName,
                )
            }
        }
    }

    suspend fun translateNewsflashes(
        items: List<RawMarketNewsflashItem>,
        targetLocale: AppLocale,
        realtimeTranslationEnabled: Boolean = true,
    ): List<TranslatedNewsflashItem> = items.map { raw ->
        val titleRes = translateText(raw.title, targetLocale, realtimeTranslationEnabled)
        val summaryRes = translateText(raw.summary, targetLocale, realtimeTranslationEnabled)
        TranslatedNewsflashItem(
            id = raw.id,
            publishedAtUtc = raw.publishedAtUtc,
            sourceNameZh = raw.sourceNameZh,
            sourceNameEn = raw.sourceNameEn,
            sourceLanguage = raw.sourceLanguage,
            relatedSymbols = raw.relatedSymbols,
            displayTitle = titleRes.displayText,
            originalTitle = raw.title,
            displaySummary = summaryRes.displayText,
            originalSummary = raw.summary,
            titleStatus = titleRes.status,
            summaryStatus = summaryRes.status,
            targetLocale = targetLocale,
            url = raw.url,
            isLive = raw.isLive,
        )
    }

    private fun queryMyMemory(text: String, fromLang: String, toLang: String): String? {
        val encodedQ = URLEncoder.encode(text.take(450), "UTF-8")
        val encodedPair = URLEncoder.encode("$fromLang|$toLang", "UTF-8")
        val url = "${myMemoryBaseUrl.trimEnd('/')}/get?q=$encodedQ&langpair=$encodedPair"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val body = resp.body?.string().orEmpty()
            val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
            val translated = root["responseData"]?.jsonObject?.get("translatedText")?.jsonPrimitive?.content?.trim()
            translated?.takeIf { it.isNotBlank() && !it.startsWith("MYMEMORY WARNING", ignoreCase = true) }
        }
    }

    private fun queryGoogleTranslate(text: String, fromLang: String, toLang: String): String? {
        val sl = if (fromLang.startsWith("zh")) "zh-CN" else "en"
        val tl = if (toLang.startsWith("zh")) "zh-CN" else "en"
        val encodedQ = URLEncoder.encode(text.take(450), "UTF-8")
        val url = "${googleTranslateBaseUrl.trimEnd('/')}/translate_a/single?client=gtx&sl=$sl&tl=$tl&dt=t&q=$encodedQ"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_INTEL_POLICY, url, validationOptions)
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "Mozilla/5.0")
            .get()
            .build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val body = resp.body?.string().orEmpty()
            val rootArr = runCatching { json.parseToJsonElement(body).jsonArray }.getOrNull() ?: return null
            val segments = rootArr.firstOrNull()?.jsonArray ?: return null
            val joined = segments.mapNotNull { seg ->
                runCatching { seg.jsonArray.firstOrNull()?.jsonPrimitive?.content }.getOrNull()
            }.joinToString("")
            joined.trim().takeIf { it.isNotBlank() }
        }
    }

    companion object {
        const val DEFAULT_MYMEMORY_BASE_URL = "https://api.mymemory.translated.net"
        const val DEFAULT_GOOGLE_TRANSLATE_BASE_URL = "https://translate.googleapis.com"

        /** All 12 core SEC Form 8-K item codes in clean Chinese & English. */
        val SEC_8K_ITEMS: Map<String, Pair<String, String>> = mapOf(
            "1.01" to ("签署重大协议" to "Entry into a Material Definitive Agreement"),
            "1.02" to ("终止重大协议" to "Termination of a Material Definitive Agreement"),
            "2.01" to ("资产收购或处置完成" to "Completion of Acquisition or Disposition of Assets"),
            "2.02" to ("季度/年度财务业绩公告" to "Results of Operations and Financial Condition"),
            "2.03" to ("新增直接债务义务" to "Creation of a Direct Financial Obligation"),
            "2.04" to ("重大债务加速到期触发" to "Triggering Events That Accelerate a Direct Financial Obligation"),
            "3.01" to ("上市合规或退市提示" to "Notice of Delisting or Listing Rule Noncompliance"),
            "4.01" to ("审计机构变更" to "Changes in Registrant's Certifying Accountant"),
            "4.02" to ("既往财报重述提示" to "Non-Reliance on Previously Issued Financial Statements"),
            "5.02" to ("董事或核心高管变动" to "Departure or Appointment of Directors or Principal Officers"),
            "7.01" to ("公平披露信息（Reg FD）" to "Regulation FD Disclosure"),
            "8.01" to ("其他重大事项公告" to "Other Material Events"),
        )

        fun detectTextLanguage(text: String): String {
            var hanCount = 0
            var latinCount = 0
            for (ch in text) {
                when {
                    Character.UnicodeScript.of(ch.code) == Character.UnicodeScript.HAN -> hanCount += 1
                    ch in 'A'..'Z' || ch in 'a'..'z' -> latinCount += 1
                }
            }
            return when {
                hanCount == 0 && latinCount == 0 -> "other"
                hanCount >= 2 && hanCount * 3 >= latinCount -> "zh"
                latinCount > 0 && hanCount == 0 -> "en"
                hanCount > latinCount -> "zh"
                else -> "en"
            }
        }

        fun needsTranslation(text: String, targetLocale: AppLocale): Boolean {
            val lang = detectTextLanguage(text)
            return when (targetLocale) {
                AppLocale.ZH_CN -> lang == "en"
                AppLocale.EN -> lang == "zh"
            }
        }

        fun computeCacheKey(text: String, targetLocale: AppLocale): String =
            SyncCrypto.sha256Hex("${targetLocale.languageTag}|${text.trim()}".toByteArray(Charsets.UTF_8))

        fun translateSec8kItemLabel(code: String, targetLocale: AppLocale): String {
            val clean = code.trim()
            val pair = SEC_8K_ITEMS[clean]
            return if (pair != null) {
                if (targetLocale == AppLocale.ZH_CN) pair.first else pair.second
            } else {
                if (targetLocale == AppLocale.ZH_CN) "重大事项 $clean" else "Material Event $clean"
            }
        }

        fun translateEastmoneyQuotaStatus(sgzt: String, targetLocale: AppLocale): String {
            val clean = sgzt.trim()
            if (targetLocale == AppLocale.ZH_CN) return clean
            return when {
                clean.contains("暂停申购") -> "Subscription Suspended"
                clean.contains("封闭") -> "Closed Period"
                clean.contains("限大额") || clean.contains("限额") -> "Daily Subscription Cap Active"
                clean.contains("开放申购") || clean.contains("开放") -> "Open for Subscription"
                else -> "Quota Status Updated"
            }
        }

        /**
         * Layer 1 (0ms offline): deterministic translator for structured SEC filings,
         * earnings/dividend notices, and EastMoney quota notices while preserving US official names verbatim.
         */
        fun translateL1OfflineTemplate(text: String, targetLocale: AppLocale): String? {
            val trimmed = text.trim()
            if (targetLocale == AppLocale.ZH_CN) {
                // Pattern 1: "<Company> (<TICKER>) Form 8-K Item <code>: ..."
                val sec8kRegex = Regex("""^(.+?)\s+Form\s+8-K\s+Item\s+(\d+\.\d+)(?::\s*(.*))?$""", RegexOption.IGNORE_CASE)
                sec8kRegex.matchEntire(trimmed)?.let { m ->
                    val entity = m.groupValues[1].trim()
                    val code = m.groupValues[2].trim()
                    val itemZh = translateSec8kItemLabel(code, AppLocale.ZH_CN)
                    return "$entity 发布 8-K 重大公告（第 $code 项：$itemZh）"
                }
                // Pattern 2: "<Company> Form 10-Q / 10-K / 6-K / 20-F: ..."
                val secFormRegex = Regex("""^(.+?)\s+Form\s+(10-Q|10-K|6-K|20-F)(?::\s*(.*))?$""", RegexOption.IGNORE_CASE)
                secFormRegex.matchEntire(trimmed)?.let { m ->
                    val entity = m.groupValues[1].trim()
                    val form = m.groupValues[2].uppercase()
                    val labelZh = when (form) {
                        "10-Q" -> "季度财报（10-Q）"
                        "10-K" -> "年度财报（10-K）"
                        "20-F" -> "海外发行人年报（20-F）"
                        else -> "重大信息披露（6-K）"
                    }
                    return "$entity 提交 $labelZh"
                }
                // Pattern 3: "<Company> Quarterly Cash Dividend Ex-Date Notice"
                val divRegex = Regex("""^(.+?)\s+Quarterly\s+Cash\s+Dividend\s+Ex-Date\s+Notice$""", RegexOption.IGNORE_CASE)
                divRegex.matchEntire(trimmed)?.let { m ->
                    return "${m.groupValues[1].trim()} 季度现金分红除权日提示"
                }
            } else {
                // Chinese -> English deterministic templates for EastMoney SGZT quota status phrases
                if (trimmed in setOf("开放申购", "暂停申购", "限大额申购", "封闭期")) {
                    return translateEastmoneyQuotaStatus(trimmed, AppLocale.EN)
                }
            }
            return null
        }
    }
}
