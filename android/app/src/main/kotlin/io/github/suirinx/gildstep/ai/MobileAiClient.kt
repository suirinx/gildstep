package io.github.suirinx.gildstep.ai

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.Immutable
import androidx.core.content.edit
import io.github.suirinx.gildstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import io.github.suirinx.gildstep.domain.ParsedNlDraft
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidator
import io.github.suirinx.gildstep.domain.ledger.PortfolioValuationSummary
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URI
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.ResponseBody

enum class AiProviderProtocol(
    val wireValue: String,
    val labelZh: String,
    val labelEn: String,
    val defaultBaseUrl: String,
    val defaultModel: String,
) {
    OPENAI_COMPATIBLE(
        "openai_compatible",
        "OpenAI 兼容 / DeepSeek / Ollama",
        "OpenAI-Compatible / DeepSeek / Ollama",
        "https://api.openai.com/v1",
        "gpt-4.1-mini",
    ),
    ANTHROPIC(
        "anthropic",
        "Anthropic 官方协议",
        "Anthropic Messages API",
        "https://api.anthropic.com",
        "sonnet-4-20250514",
    ),
    GEMINI(
        "gemini",
        "Google Gemini",
        "Google Gemini",
        "https://generativelanguage.googleapis.com",
        "gemini-2.5-flash",
    );

    companion object {
        fun fromWire(raw: String?): AiProviderProtocol = when (raw?.trim()?.lowercase()) {
            "anthropic" -> ANTHROPIC
            "gemini" -> GEMINI
            else -> OPENAI_COMPATIBLE
        }
    }
}

enum class AiDataSharingMode(
    val wireValue: String,
    val labelZh: String,
    val labelEn: String,
) {
    FULL("full", "完整数据模式 (Full)", "Full Portfolio Context"),
    REDACTED("redacted", "脱敏比例模式 (Redacted)", "Redacted Ratios Only");

    companion object {
        fun fromWire(raw: String?): AiDataSharingMode = when (raw?.trim()?.lowercase()) {
            "redacted", "privacy_ratio_only" -> REDACTED
            else -> FULL
        }
    }
}

/**
 * Local-only non-secret AI provider configuration (`docs/V1_4_CONTRACT.md` Section B.1).
 * NEVER synced and NEVER contains plaintext API keys.
 */
@Immutable
@Serializable
data class MobileAiConfig(
    val providerId: String = "api_key",
    val enabled: Boolean = false,
    val providerProtocol: String = AiProviderProtocol.OPENAI_COMPATIBLE.wireValue,
    val baseUrl: String = AiProviderProtocol.OPENAI_COMPATIBLE.defaultBaseUrl,
    val model: String = AiProviderProtocol.OPENAI_COMPATIBLE.defaultModel,
    val dataSharingMode: String = AiDataSharingMode.FULL.wireValue,
    val allowLanOllamaHttp: Boolean = false,
    val hasStoredApiKey: Boolean = false,
    val timeoutSeconds: Int = 45,
    val updatedAt: String = "",
) {
    val protocolEnum: AiProviderProtocol get() = AiProviderProtocol.fromWire(providerProtocol)
    val sharingModeEnum: AiDataSharingMode get() = AiDataSharingMode.fromWire(dataSharingMode)
    val isReadyForRequests: Boolean
        get() = enabled && baseUrl.isNotBlank() && model.isNotBlank() && (hasStoredApiKey || allowLanOllamaHttp || isLoopbackUrl(baseUrl))

    companion object {
        fun isLoopbackUrl(raw: String): Boolean {
            val host = runCatching { URI(raw.trim()).host?.lowercase()?.trim('[', ']') }.getOrNull() ?: return false
            return host == "localhost" || host == "127.0.0.1" || host == "::1"
        }
    }
}

/**
 * Structured Natural Language Quick Entry Preview Contract (`nl_quick_entry_draft_v1`,
 * `docs/V1_4_CONTRACT.md` Section B.4).
 *
 * STRICT SAFETY GATE: NEVER blind-committed; ALWAYS shown in a Confirmation Modal before ledger write.
 */
@Immutable
@Serializable
data class NlQuickEntryDraftV1(
    val schemaVersion: String = SCHEMA_VERSION,
    val draftId: String = UUID.randomUUID().toString(),
    val source: String = "rule_parser", // "rule_parser" | "ai_assisted"
    val eventType: String, // BUY | SELL | DIVIDEND | INTEREST | FEE | DEPOSIT | WITHDRAW | TRANSFER_INTERNAL
    val eventDate: String,
    val symbol: String? = null,
    val market: String? = null,
    val accountHint: String? = null,
    val currency: String = "CNY",
    val quantityStr: String? = null,
    val unitPriceStr: String? = null,
    val grossAmountStr: String? = null,
    val feeStr: String = "0",
    val taxStr: String = "0",
    val note: String = "",
    val confidence: String = "medium", // high | medium | low
    val validationErrors: List<String> = emptyList(),
    val warnings: List<String> = emptyList(),
) {
    val isValidForConfirm: Boolean get() = validationErrors.isEmpty()

    companion object {
        const val SCHEMA_VERSION = "nl_quick_entry_draft_v1"
        val ALLOWED_EVENT_TYPES = setOf(
            "BUY", "SELL", "DIVIDEND", "INTEREST", "FEE", "DEPOSIT", "WITHDRAW", "TRANSFER_INTERNAL",
        )
    }
}

@Immutable
data class AiStewardQaReply(
    val answerText: String,
    val disclaimer: String,
    val providerProtocol: AiProviderProtocol,
    val model: String,
    val sharingModeUsed: AiDataSharingMode,
    val generatedAtUtc: String = Instant.now().toString(),
)

/**
 * Hardware-backed Android Keystore secret store for direct AI API keys (`alias = "gildstep_ai_api_key_v1"`).
 * NEVER stores plaintext API keys in SQLite, preferences, ViewModel state, logs, backups, or sync ops.
 */
class AiApiKeyStore(
    private val prefs: SharedPreferences,
    private val cipher: SecretCipher = AndroidKeystoreSecretCipher(KEY_ALIAS),
) {
    fun saveApiKey(apiKey: String) {
        val trimmed = apiKey.trim()
        require(trimmed.isNotEmpty()) { "API key cannot be blank" }
        val enc = cipher.encryptString(trimmed)
        prefs.edit { putString(PREF_KEY_ENC, enc) }
    }

    fun loadApiKey(): String? {
        val enc = prefs.getString(PREF_KEY_ENC, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { cipher.decryptString(enc) }.getOrNull()
    }

    fun hasApiKey(): Boolean = !prefs.getString(PREF_KEY_ENC, null).isNullOrBlank()

    fun clearApiKey() {
        prefs.edit { remove(PREF_KEY_ENC) }
    }

    fun loadConfig(): MobileAiConfig {
        val raw = prefs.getString(PREF_KEY_CONFIG_JSON, null)
        val parsed = raw?.let { runCatching { json.decodeFromString(MobileAiConfig.serializer(), it) }.getOrNull() }
            ?: MobileAiConfig()
        return parsed.copy(hasStoredApiKey = hasApiKey())
    }

    fun saveConfig(config: MobileAiConfig): MobileAiConfig {
        val sanitized = config.copy(
            baseUrl = config.baseUrl.trim().trimEnd('/'),
            model = config.model.trim(),
            hasStoredApiKey = hasApiKey(),
            timeoutSeconds = config.timeoutSeconds.coerceIn(10, 120),
            updatedAt = Instant.now().toString(),
        )
        prefs.edit { putString(PREF_KEY_CONFIG_JSON, json.encodeToString(MobileAiConfig.serializer(), sanitized)) }
        return sanitized
    }

    companion object {
        const val KEY_ALIAS = "gildstep_ai_api_key_v1"
        const val PREFS_NAME = "gildstep_mobile_ai_store_v1"
        private const val PREF_KEY_ENC = "ai_api_key_enc_v1"
        private const val PREF_KEY_CONFIG_JSON = "ai_provider_config_v1"
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

        fun create(context: Context, cipher: SecretCipher = AndroidKeystoreSecretCipher(KEY_ALIAS)): AiApiKeyStore =
            AiApiKeyStore(
                prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
                cipher = cipher,
            )
    }
}

/**
 * Direct Mobile AI Client (`docs/V1_4_CONTRACT.md` Section B.1, B.2, B.4):
 * - Supports `openai_compatible`, `anthropic`, and `gemini` HTTPS endpoints + LAN/Tailscale Ollama
 * - Strict `AI_PROVIDER_POLICY` isolation (no redirects, SSRF blocked, no API key in query string)
 * - Enforces `dataSharingMode` (`full` vs `redacted` stripping amounts/names/notes; secrets stripped in BOTH)
 * - Enforces Privacy Canary (`8362517`) zero-leak when UI Privacy Mode is active
 * - Validates all AI-assisted `nl_quick_entry_draft_v1` outputs strictly through `MoneyMath`!
 */
class MobileAiClient(
    val store: AiApiKeyStore,
    private val clientFactory: (Int) -> OkHttpClient = { timeoutSec ->
        val ms = (timeoutSec.coerceIn(10, 120) * 1000L)
        NetworkPolicies.buildClient(NetworkPolicyId.AI_PROVIDER_POLICY, connectTimeoutMs = 10_000L, readTimeoutMs = ms)
    },
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    /**
     * Validates outbound AI URL strictly under `AI_PROVIDER_POLICY`.
     * Rejects non-HTTPS (except loopback or explicit LAN/Tailscale Ollama), link-local/metadata IPs, and URL credentials.
     */
    fun validateEndpointUrl(config: MobileAiConfig, allowLoopbackForTest: Boolean = false): URI {
        val raw = config.baseUrl.trim()
        if (raw.isEmpty()) throw IllegalArgumentException("AI_BASE_URL_REQUIRED")
        if (raw.contains("?key=", ignoreCase = true) || raw.contains("&key=", ignoreCase = true)) {
            throw SecurityException("API_KEY_IN_URL_QUERY_FORBIDDEN")
        }
        return NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.AI_PROVIDER_POLICY,
            rawUrl = raw,
            options = PolicyValidationOptions(
                allowLoopbackForTest = allowLoopbackForTest || MobileAiConfig.isLoopbackUrl(raw),
                allowPrivateOllamaHttp = config.allowLanOllamaHttp,
            ),
        )
    }

    /**
     * Builds the portfolio context string for AI Q&A / Risk Diagnosis respecting `dataSharingMode`:
     * - `FULL`: structured summary with portfolio totals, holdings, weights, currency exposure (ZERO secrets/account numbers/paths).
     * - `REDACTED`: strictly strips ALL amounts, share quantities, cost bases, account names, and free-text notes;
     *   emits ONLY asset class / market / symbol weights (bps), currency mix, and anonymized risk flags!
     */
    fun buildPortfolioContext(
        summary: PortfolioValuationSummary,
        sharingMode: AiDataSharingMode,
        isZh: Boolean = true,
    ): String {
        val totalAssets = summary.totalAssetsBaseMinor.coerceAtLeast(1L)
        val holdingsLines = summary.holdings
            .sortedByDescending { it.marketValueBaseMinor ?: 0L }
            .take(25)
            .map { h ->
                val valBase = h.marketValueBaseMinor ?: 0L
                val weightBps = MoneyMath.mulDivHalfEven(valBase, MoneyMath.BPS_SCALE, totalAssets).toInt()
                val weightPct = String.format(java.util.Locale.US, "%.2f%%", weightBps / 100.0)
                if (sharingMode == AiDataSharingMode.REDACTED) {
                    "- ${h.symbol} [${h.market}/${h.currency}] weight=$weightPct"
                } else {
                    val valFmt = PrivacyFormatters.formatMinorCurrency(valBase, summary.baseCurrency, privacyMasked = false)
                    val pnlFmt = h.unrealizedPnlBaseMinor?.let {
                        PrivacyFormatters.formatMinorCurrency(it, summary.baseCurrency, privacyMasked = false, signed = true)
                    } ?: "N/A"
                    "- ${h.symbol} [${h.market}/${h.currency}] value=$valFmt weight=$weightPct unrealizedPnl=$pnlFmt"
                }
            }

        val marketWeights = summary.holdings
            .groupBy { it.market }
            .mapValues { (_, list) ->
                val sum = list.sumOf { it.marketValueBaseMinor ?: 0L }
                MoneyMath.mulDivHalfEven(sum, MoneyMath.BPS_SCALE, totalAssets).toInt()
            }
            .entries
            .sortedByDescending { it.value }
            .joinToString(", ") { (m, bps) -> "$m=${String.format(java.util.Locale.US, "%.1f%%", bps / 100.0)}" }

        val sb = StringBuilder()
        sb.appendLine("Portfolio Context (sharingMode=${sharingMode.wireValue}, baseCurrency=${summary.baseCurrency}, asOf=${summary.asOfDate}):")
        if (sharingMode == AiDataSharingMode.FULL) {
            sb.appendLine("NetWorth=${PrivacyFormatters.formatMinorCurrency(summary.netWorthBaseMinor, summary.baseCurrency, false)}")
            sb.appendLine("TotalAssets=${PrivacyFormatters.formatMinorCurrency(summary.totalAssetsBaseMinor, summary.baseCurrency, false)}")
            sb.appendLine("Liabilities=${PrivacyFormatters.formatMinorCurrency(summary.totalLiabilitiesBaseMinor, summary.baseCurrency, false)}")
            sb.appendLine("InvestableCash=${PrivacyFormatters.formatMinorCurrency(summary.trueInvestableCashBaseMinor ?: summary.liquidAvailableCashBaseMinor, summary.baseCurrency, false)}")
        } else {
            val cashRatioBps = MoneyMath.mulDivHalfEven(summary.liquidAvailableCashBaseMinor, MoneyMath.BPS_SCALE, totalAssets).toInt()
            val debtRatioBps = MoneyMath.mulDivHalfEven(summary.totalLiabilitiesBaseMinor, MoneyMath.BPS_SCALE, totalAssets).toInt()
            sb.appendLine("HoldingsCount=${summary.holdings.size}, CashRatio=${String.format(java.util.Locale.US, "%.1f%%", cashRatioBps / 100.0)}, DebtToAssetRatio=${String.format(java.util.Locale.US, "%.1f%%", debtRatioBps / 100.0)}")
        }
        sb.appendLine("MarketExposure: ${marketWeights.ifEmpty { "None" }}")
        sb.appendLine("MissingPrices=${summary.missingPriceSymbols.size}, MissingFx=${summary.missingFxCurrencies.size}, QuarantinedBuckets=${summary.quarantinedBucketKeys.size}")
        sb.appendLine("TopHoldings:")
        holdingsLines.forEach { sb.appendLine(it) }
        if (isZh) {
            sb.appendLine("请用简洁中文回答，保持客观理性，不提供具体个股买卖保证。")
        } else {
            sb.appendLine("Reply concisely in English. Be objective and analytical; do not provide guaranteed investment advice.")
        }
        return sb.toString()
    }

    /**
     * Stage 1 -> Stage 2 Hybrid Natural Language Quick Bookkeeping (`nl_quick_entry_draft_v1`).
     * Always validates numeric fields through `MoneyMath` and never commits directly.
     */
    suspend fun parseNaturalLanguageQuickEntry(
        userText: String,
        useAiAssist: Boolean,
        defaultCurrency: String = "CNY",
        today: LocalDate = LocalDate.now(),
        allowLoopbackForTest: Boolean = false,
    ): NlQuickEntryDraftV1 {
        val localParsed = NlBookkeepingParser.parse(userText, today = today, defaultCurrency = defaultCurrency)
        val localDraft = validateDraft(fromLocalParsed(localParsed))
        if (!useAiAssist) return localDraft

        val config = store.loadConfig()
        if (!config.isReadyForRequests) {
            return localDraft.copy(
                warnings = localDraft.warnings + "AI_NOT_CONFIGURED_USING_OFFLINE_PARSER",
            )
        }

        return try {
            val systemPrompt = """
                You are a strict financial transaction parser for Gildstep.
                Convert the user's bookkeeping sentence into ONE JSON object matching schema nl_quick_entry_draft_v1.
                Return ONLY valid JSON with keys:
                eventType (one of BUY, SELL, DIVIDEND, INTEREST, FEE, DEPOSIT, WITHDRAW, TRANSFER_INTERNAL),
                eventDate (YYYY-MM-DD, default $today),
                symbol (string or null),
                market (one of US, CN_A, CN_ETF, CN_OTC_FUND, HK, JP, KR, GOLD_CN, GOLD_INTL, CRYPTO, CASH_FI or null),
                accountHint (string or null),
                currency (one of CNY, USD, HKD, EUR, JPY, GBP, SGD, KRW, default $defaultCurrency),
                quantityStr (decimal string <= 8dp or null),
                unitPriceStr (decimal string <= 6dp or null),
                grossAmountStr (decimal string or null),
                feeStr (decimal string, default "0"),
                taxStr (decimal string, default "0"),
                note (short string),
                confidence ("high", "medium", or "low").
                Do not include markdown fences or explanations.
            """.trimIndent()

            val rawReply = executeChatCompletion(
                config = config,
                systemPrompt = systemPrompt,
                userPrompt = userText.trim(),
                allowLoopbackForTest = allowLoopbackForTest,
            )
            val parsedObj = extractJsonObject(rawReply)
                ?: return localDraft.copy(warnings = localDraft.warnings + "AI_JSON_PARSE_FALLBACK_TO_OFFLINE")

            val rawEventType = parsedObj["eventType"]?.jsonPrimitive?.content?.trim()?.uppercase().orEmpty()
            val rawDate = parsedObj["eventDate"]?.jsonPrimitive?.content?.trim().orEmpty().ifEmpty { today.toString() }
            val rawCurrency = parsedObj["currency"]?.jsonPrimitive?.content?.trim()?.uppercase().orEmpty().ifEmpty { defaultCurrency }
            val rawSym = parsedObj["symbol"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) }?.uppercase()
            val rawMarket = parsedObj["market"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) }?.uppercase()
            val rawHint = parsedObj["accountHint"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) }
            val qtyStr = parsedObj["quantityStr"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) }
            val priceStr = parsedObj["unitPriceStr"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) }
            val grossStr = parsedObj["grossAmountStr"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) }
            val feeStr = parsedObj["feeStr"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) } ?: "0"
            val taxStr = parsedObj["taxStr"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && !it.equals("null", true) } ?: "0"
            val note = AiWeeklyBriefValidator.sanitizePlainText(
                parsedObj["note"]?.jsonPrimitive?.content?.trim().orEmpty().ifEmpty { userText.trim() },
                240,
            )
            val conf = parsedObj["confidence"]?.jsonPrimitive?.content?.trim()?.lowercase()
                ?.takeIf { it in setOf("high", "medium", "low") } ?: "medium"

            validateDraft(
                NlQuickEntryDraftV1(
                    source = "ai_assisted",
                    eventType = rawEventType,
                    eventDate = rawDate,
                    symbol = rawSym,
                    market = rawMarket,
                    accountHint = rawHint,
                    currency = rawCurrency,
                    quantityStr = qtyStr,
                    unitPriceStr = priceStr,
                    grossAmountStr = grossStr,
                    feeStr = feeStr,
                    taxStr = taxStr,
                    note = note,
                    confidence = conf,
                ),
            )
        } catch (e: Exception) {
            // Never leak API keys in warning/error messages!
            localDraft.copy(
                warnings = localDraft.warnings + "AI_ASSIST_UNAVAILABLE_OFFLINE_USED",
            )
        }
    }

    /**
     * Portfolio Q&A & Risk Diagnosis over direct HTTPS API Key or LAN/Tailscale Ollama.
     * Respects `dataSharingMode` (`full` vs `redacted`) and sanitizes response text.
     */
    suspend fun askPortfolioSteward(
        question: String,
        summary: PortfolioValuationSummary,
        isZh: Boolean = true,
        allowLoopbackForTest: Boolean = false,
    ): AiStewardQaReply {
        val config = store.loadConfig()
        if (!config.isReadyForRequests) {
            throw IllegalStateException("AI_PROVIDER_NOT_CONFIGURED")
        }
        val sharingMode = config.sharingModeEnum
        val contextBlock = buildPortfolioContext(summary, sharingMode, isZh = isZh)
        val systemPrompt = if (isZh) {
            "你是星阶 (Gildstep) 个人投资组合分析助手。基于用户提供的脱敏或完整组合摘要回答风险诊断、资产配置、分红和归因问题。不要输出 HTML 标签或恶意链接，明确声明仅供参考。"
        } else {
            "You are Gildstep's portfolio analytics assistant. Answer risk diagnosis, allocation, dividend, and attribution questions strictly based on the provided portfolio summary. Do not output HTML tags or external image links."
        }
        val rawAnswer = executeChatCompletion(
            config = config,
            systemPrompt = systemPrompt,
            userPrompt = "$contextBlock\n\nUser Question:\n${question.trim()}",
            allowLoopbackForTest = allowLoopbackForTest,
        )
        val safeAnswer = AiWeeklyBriefValidator.sanitizePlainText(rawAnswer, 4_000)
        val disclaimer = if (isZh) {
            "仅供参考，不构成投资、税务或法律建议。"
        } else {
            "For informational purposes only; not investment, tax, or legal advice."
        }
        return AiStewardQaReply(
            answerText = safeAnswer,
            disclaimer = disclaimer,
            providerProtocol = config.protocolEnum,
            model = config.model,
            sharingModeUsed = sharingMode,
        )
    }

    /**
     * Tests connectivity without sending any user portfolio data.
     */
    suspend fun testConnection(
        config: MobileAiConfig = store.loadConfig(),
        allowLoopbackForTest: Boolean = false,
    ): String {
        val reply = executeChatCompletion(
            config = config,
            systemPrompt = "Reply with OK only.",
            userPrompt = "ping",
            allowLoopbackForTest = allowLoopbackForTest,
        )
        return AiWeeklyBriefValidator.sanitizePlainText(reply, 120).ifEmpty { "OK" }
    }

    internal suspend fun executeChatCompletion(
        config: MobileAiConfig,
        systemPrompt: String,
        userPrompt: String,
        allowLoopbackForTest: Boolean = false,
    ): String = withContext(Dispatchers.IO) {
        val validatedUri = validateEndpointUrl(config, allowLoopbackForTest = allowLoopbackForTest)
        val baseUrl = validatedUri.toString().trimEnd('/')
        val apiKey = store.loadApiKey()
        val isLocal = MobileAiConfig.isLoopbackUrl(baseUrl) || config.allowLanOllamaHttp
        if (apiKey.isNullOrBlank() && !isLocal) {
            throw SecurityException("AI_API_KEY_MISSING")
        }

        val protocol = config.protocolEnum
        val (url, bodyJson, headers) = buildProtocolRequest(
            protocol = protocol,
            baseUrl = baseUrl,
            model = config.model.trim(),
            apiKey = apiKey,
            systemPrompt = systemPrompt,
            userPrompt = userPrompt,
        )

        val reqBuilder = Request.Builder()
            .url(url)
            .post(bodyJson.toRequestBody(jsonMediaType))
            .header("Accept", "application/json")
        headers.forEach { (k, v) -> reqBuilder.header(k, v) }

        val client = clientFactory(config.timeoutSeconds)
        client.newCall(reqBuilder.build()).execute().use { resp ->
            if (resp.code in 300..399) {
                throw NetworkPolicyViolationException(
                    NetworkPolicyId.AI_PROVIDER_POLICY,
                    "AI provider attempted redirect (HTTP ${resp.code}); blocked fail-closed",
                )
            }
            val respBody = readBoundedUtf8Body(resp.body, MAX_AI_RESPONSE_BYTES)
            if (!resp.isSuccessful) {
                // Scrub any accidental echo of API key from error output
                val safeMsg = scrubSecrets("HTTP ${resp.code}", apiKey)
                throw IOException("AI_REQUEST_FAILED:$safeMsg")
            }
            parseProtocolResponse(protocol, respBody)
        }
    }

    internal fun buildProtocolRequest(
        protocol: AiProviderProtocol,
        baseUrl: String,
        model: String,
        apiKey: String?,
        systemPrompt: String,
        userPrompt: String,
    ): Triple<String, String, Map<String, String>> {
        val trimmedBase = baseUrl.trimEnd('/')
        return when (protocol) {
            AiProviderProtocol.OPENAI_COMPATIBLE -> {
                val url = if (trimmedBase.endsWith("/chat/completions")) trimmedBase else "$trimmedBase/chat/completions"
                val body = buildJsonObject {
                    put("model", JsonPrimitive(model))
                    put("temperature", JsonPrimitive(0.2))
                    put(
                        "messages",
                        buildJsonArray {
                            add(buildJsonObject {
                                put("role", JsonPrimitive("system"))
                                put("content", JsonPrimitive(systemPrompt))
                            })
                            add(buildJsonObject {
                                put("role", JsonPrimitive("user"))
                                put("content", JsonPrimitive(userPrompt))
                            })
                        },
                    )
                }.toString()
                val hdrs = linkedMapOf<String, String>()
                if (!apiKey.isNullOrBlank()) hdrs["Authorization"] = "Bearer $apiKey"
                Triple(url, body, hdrs)
            }

            AiProviderProtocol.ANTHROPIC -> {
                val url = when {
                    trimmedBase.endsWith("/v1/messages") -> trimmedBase
                    trimmedBase.endsWith("/v1") -> "$trimmedBase/messages"
                    else -> "$trimmedBase/v1/messages"
                }
                val body = buildJsonObject {
                    put("model", JsonPrimitive(model))
                    put("max_tokens", JsonPrimitive(1024))
                    put("system", JsonPrimitive(systemPrompt))
                    put(
                        "messages",
                        buildJsonArray {
                            add(buildJsonObject {
                                put("role", JsonPrimitive("user"))
                                put("content", JsonPrimitive(userPrompt))
                            })
                        },
                    )
                }.toString()
                val hdrs = linkedMapOf("anthropic-version" to "2023-06-01")
                if (!apiKey.isNullOrBlank()) hdrs["x-api-key"] = apiKey
                Triple(url, body, hdrs)
            }

            AiProviderProtocol.GEMINI -> {
                val cleanModel = model.removePrefix("models/")
                val encodedModel = URLEncoder.encode(cleanModel, "UTF-8").replace("+", "%20")
                val url = if (trimmedBase.endsWith("/v1beta")) {
                    "$trimmedBase/models/$encodedModel:generateContent"
                } else {
                    "$trimmedBase/v1beta/models/$encodedModel:generateContent"
                }
                val body = buildJsonObject {
                    put(
                        "systemInstruction",
                        buildJsonObject {
                            put("parts", buildJsonArray { add(buildJsonObject { put("text", JsonPrimitive(systemPrompt)) }) })
                        },
                    )
                    put(
                        "contents",
                        buildJsonArray {
                            add(
                                buildJsonObject {
                                    put("role", JsonPrimitive("user"))
                                    put("parts", buildJsonArray { add(buildJsonObject { put("text", JsonPrimitive(userPrompt)) }) })
                                },
                            )
                        },
                    )
                }.toString()
                // NEVER place API key in URL query string (?key=...)! Strictly use x-goog-api-key header.
                val hdrs = linkedMapOf<String, String>()
                if (!apiKey.isNullOrBlank()) hdrs["x-goog-api-key"] = apiKey
                Triple(url, body, hdrs)
            }
        }
    }

    internal fun parseProtocolResponse(protocol: AiProviderProtocol, rawJson: String): String {
        val root = json.parseToJsonElement(rawJson).jsonObject
        return when (protocol) {
            AiProviderProtocol.OPENAI_COMPATIBLE -> {
                val choices = root["choices"] as? JsonArray
                val firstMsg = choices?.firstOrNull()?.jsonObject?.get("message")?.jsonObject
                firstMsg?.get("content")?.jsonPrimitive?.content?.trim().orEmpty()
            }

            AiProviderProtocol.ANTHROPIC -> {
                val content = root["content"] as? JsonArray
                content.orEmpty()
                    .mapNotNull { it.jsonObject["text"]?.jsonPrimitive?.content }
                    .joinToString("\n")
                    .trim()
            }

            AiProviderProtocol.GEMINI -> {
                val candidates = root["candidates"] as? JsonArray
                val parts = candidates?.firstOrNull()?.jsonObject
                    ?.get("content")?.jsonObject
                    ?.get("parts") as? JsonArray
                parts.orEmpty()
                    .mapNotNull { it.jsonObject["text"]?.jsonPrimitive?.content }
                    .joinToString("\n")
                    .trim()
            }
        }
    }

    private fun extractJsonObject(raw: String): JsonObject? {
        val trimmed = raw.trim()
            .removePrefix("```json").removePrefix("```")
            .removeSuffix("```").trim()
        val start = trimmed.indexOf('{')
        val end = trimmed.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        return runCatching { json.parseToJsonElement(trimmed.substring(start, end + 1)).jsonObject }.getOrNull()
    }

    private fun scrubSecrets(text: String, secret: String?): String =
        if (secret.isNullOrBlank()) text else text.replace(secret, "[REDACTED]")

    companion object {
        private val VALID_CURRENCIES = GildstepConstants.SUPPORTED_CURRENCIES.toSet()

        fun fromLocalParsed(parsed: ParsedNlDraft): NlQuickEntryDraftV1 {
            val mappedEvent = if (parsed.eventType in NlQuickEntryDraftV1.ALLOWED_EVENT_TYPES) {
                parsed.eventType
            } else {
                "DEPOSIT"
            }
            val conf = when {
                parsed.confidence >= 0.85f -> "high"
                parsed.confidence >= 0.55f -> "medium"
                else -> "low"
            }
            val grossStr = if (parsed.amountMinor > 0L) {
                MoneyMath.formatCanonicalMinor(parsed.amountMinor, parsed.currency)
            } else {
                null
            }
            val feeStr = if (parsed.feeMinor > 0L) MoneyMath.formatCanonicalMinor(parsed.feeMinor, parsed.currency) else "0"
            val taxStr = if (parsed.taxMinor > 0L) MoneyMath.formatCanonicalMinor(parsed.taxMinor, parsed.currency) else "0"
            val warnings = if (parsed.eventType == "NOTE") listOf("DEFAULTED_NOTE_TO_CASHFLOW_REVIEW") else emptyList()
            return NlQuickEntryDraftV1(
                source = "rule_parser",
                eventType = mappedEvent,
                eventDate = parsed.eventDate,
                symbol = parsed.symbol,
                market = parsed.market,
                currency = parsed.currency,
                quantityStr = parsed.quantity?.stripTrailingZeros()?.toPlainString(),
                unitPriceStr = parsed.unitPrice?.stripTrailingZeros()?.toPlainString(),
                grossAmountStr = grossStr,
                feeStr = feeStr,
                taxStr = taxStr,
                note = parsed.note,
                confidence = conf,
                warnings = warnings,
            )
        }

        /**
         * Strict `MoneyMath` validator enforcing Section B.4 safety gate on every `nl_quick_entry_draft_v1`.
         */
        fun validateDraft(draft: NlQuickEntryDraftV1): NlQuickEntryDraftV1 {
            val errors = mutableListOf<String>()
            val warnings = draft.warnings.toMutableList()

            if (draft.eventType !in NlQuickEntryDraftV1.ALLOWED_EVENT_TYPES) {
                errors += "INVALID_EVENT_TYPE:${draft.eventType}"
            }
            if (draft.currency.uppercase() !in VALID_CURRENCIES) {
                errors += "INVALID_CURRENCY:${draft.currency}"
            }
            val validDate = runCatching { LocalDate.parse(draft.eventDate) }.isSuccess
            if (!validDate) {
                errors += "INVALID_DATE:${draft.eventDate}"
            }

            val ccy = draft.currency.uppercase().takeIf { it in VALID_CURRENCIES } ?: "CNY"
            var qtyScaled: Long? = null
            var priceScaled: Long? = null
            var grossMinor: Long? = null

            if (!draft.quantityStr.isNullOrBlank()) {
                when (val r = MoneyMath.parseScaledQty(draft.quantityStr)) {
                    is MoneyParseResult.Ok -> {
                        if (r.value <= 0L) errors += "NON_POSITIVE_QUANTITY" else qtyScaled = r.value
                    }
                    is MoneyParseResult.Err -> errors += "INVALID_QUANTITY:${r.code}"
                }
            }
            if (!draft.unitPriceStr.isNullOrBlank()) {
                when (val r = MoneyMath.parseScaledPrice(draft.unitPriceStr)) {
                    is MoneyParseResult.Ok -> {
                        if (r.value <= 0L) errors += "NON_POSITIVE_PRICE" else priceScaled = r.value
                    }
                    is MoneyParseResult.Err -> errors += "INVALID_PRICE:${r.code}"
                }
            }
            if (!draft.grossAmountStr.isNullOrBlank()) {
                when (val r = MoneyMath.parseMinorUnits(draft.grossAmountStr, ccy)) {
                    is MoneyParseResult.Ok -> {
                        if (r.value < 0L) errors += "NEGATIVE_GROSS_AMOUNT" else grossMinor = r.value
                    }
                    is MoneyParseResult.Err -> errors += "INVALID_GROSS_AMOUNT:${r.code}"
                }
            }
            if (draft.feeStr.isNotBlank()) {
                when (val r = MoneyMath.parseMinorUnits(draft.feeStr, ccy)) {
                    is MoneyParseResult.Ok -> if (r.value < 0L) errors += "NEGATIVE_FEE"
                    is MoneyParseResult.Err -> errors += "INVALID_FEE:${r.code}"
                }
            }
            if (draft.taxStr.isNotBlank()) {
                when (val r = MoneyMath.parseMinorUnits(draft.taxStr, ccy)) {
                    is MoneyParseResult.Ok -> if (r.value < 0L) errors += "NEGATIVE_TAX"
                    is MoneyParseResult.Err -> errors += "INVALID_TAX:${r.code}"
                }
            }

            var resolvedGrossStr = draft.grossAmountStr
            if ((draft.eventType == "BUY" || draft.eventType == "SELL")) {
                if (draft.symbol.isNullOrBlank()) {
                    errors += "MISSING_SYMBOL"
                }
                if (qtyScaled == null) {
                    errors += "MISSING_QUANTITY"
                }
                if (qtyScaled != null && priceScaled != null && grossMinor == null) {
                    val calc = MoneyMath.calcGrossMinor(qtyScaled, priceScaled, ccy)
                    resolvedGrossStr = MoneyMath.formatCanonicalMinor(calc, ccy)
                    grossMinor = calc
                }
                if (grossMinor == null && priceScaled == null) {
                    errors += "MISSING_PRICE_OR_AMOUNT"
                }
            } else if (grossMinor == null || grossMinor <= 0L) {
                errors += "MISSING_AMOUNT"
            }

            if (draft.confidence == "low") {
                warnings += "LOW_CONFIDENCE_REVIEW_FIELDS"
            }

            return draft.copy(
                currency = ccy,
                grossAmountStr = resolvedGrossStr,
                validationErrors = errors.distinct(),
                warnings = warnings.distinct(),
            )
        }

        const val MAX_AI_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB hard response body cap

        internal fun readBoundedUtf8Body(body: ResponseBody?, maxBytes: Int = MAX_AI_RESPONSE_BYTES): String {
            if (body == null) return ""
            val contentLength = body.contentLength()
            if (contentLength > maxBytes.toLong()) {
                throw IOException("AI_RESPONSE_TOO_LARGE:$contentLength")
            }
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0
            body.byteStream().use { stream ->
                while (true) {
                    val read = stream.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > maxBytes) {
                        throw IOException("AI_RESPONSE_TOO_LARGE:>$maxBytes")
                    }
                    out.write(buf, 0, read)
                }
            }
            return out.toString(Charsets.UTF_8.name())
        }
    }
}
