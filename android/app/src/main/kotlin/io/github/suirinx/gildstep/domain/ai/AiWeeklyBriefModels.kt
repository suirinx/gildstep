package io.github.suirinx.gildstep.domain.ai

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Immutable
@Serializable
data class AiWeeklyBriefHighlight(
    val category: String, // performance | attribution | risk | dividend | rebalance | audit
    val severity: String, // ok | info | warn | danger
    val title: String,
    val detail: String,
)

@Immutable
@Serializable
data class AiWeeklyBriefActionItem(
    val id: String,
    val priority: String, // high | medium | low
    val title: String,
    val rationale: String,
    val targetView: String = "overview", // overview | analytics | holdings | rebalance | income | alerts | settings
    val symbol: String? = null,
)

@Immutable
@Serializable
data class AiWeeklyBriefEnvelope(
    val schemaVersion: String = SCHEMA_VERSION,
    val briefId: String,
    val generatedAt: String,
    val locale: String, // zh-CN | en
    val sourceDevice: String,
    val periodLabel: String,
    val auditIssueCount: Int = 0,
    val rebalanceDriftMaxBps: Int = 0,
    val upcomingEarningsCount: Int = 0,
    val headline: String,
    val highlights: List<AiWeeklyBriefHighlight> = emptyList(),
    val actionItems: List<AiWeeklyBriefActionItem> = emptyList(),
    val disclaimer: String,
) {
    companion object {
        const val SCHEMA_VERSION = "ai_weekly_brief_v1"
        const val MAX_UTF8_BYTES = 65_536
        const val MAX_HIGHLIGHTS = 12
        const val MAX_ACTION_ITEMS = 10
        const val MAX_HEADLINE_CHARS = 280
        const val MAX_SOURCE_DEVICE_CHARS = 64
        const val MAX_TITLE_CHARS = 120
        const val MAX_DETAIL_CHARS = 500
        const val MAX_RATIONALE_CHARS = 400
    }
}

sealed interface AiWeeklyBriefValidationResult {
    data class Valid(val brief: AiWeeklyBriefEnvelope) : AiWeeklyBriefValidationResult
    data class Invalid(val code: String, val reason: String) : AiWeeklyBriefValidationResult
}

/**
 * Fail-Closed validator and content sanitizer for `ai_weekly_brief_v1` synced via
 * E2E-encrypted `GSOP1` `AI_WEEKLY_BRIEF_UPSERT` (`docs/V1_4_CONTRACT.md` Section B.3).
 *
 * Guarantees:
 * - UTF-8 byte length <= 65,536 bytes (64 KiB)
 * - Strict schema version, array bounds, non-negative counters, sanitized `sourceDevice`
 * - Rejects raw HTML tags (`<script>`, `<iframe>`, `<img>`, etc.), `javascript:`/`data:` URIs,
 *   and remote Markdown images `![...](http...)`.
 */
object AiWeeklyBriefValidator {

    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private val VALID_CATEGORIES = setOf("performance", "attribution", "risk", "dividend", "rebalance", "audit")
    private val VALID_SEVERITIES = setOf("ok", "info", "warn", "danger")
    private val VALID_PRIORITIES = setOf("high", "medium", "low")
    private val VALID_TARGET_VIEWS = setOf("overview", "analytics", "holdings", "rebalance", "income", "alerts", "settings")

    private val DANGEROUS_HTML_RE = Regex("<\\s*/?\\s*(?:script|iframe|img|object|embed|svg|link|style|meta|form|input|a)\\b[^>]*>", RegexOption.IGNORE_CASE)
    private val ANY_HTML_TAG_RE = Regex("<\\s*[a-zA-Z][^>]*>")
    private val DANGEROUS_URI_RE = Regex("(?:javascript|vbscript|data)\\s*:", RegexOption.IGNORE_CASE)
    private val REMOTE_MD_IMAGE_RE = Regex("!\\[[^\\]]*]\\(\\s*https?://[^)]+\\)", RegexOption.IGNORE_CASE)

    fun containsUnsafeMarkup(text: String): Boolean =
        DANGEROUS_HTML_RE.containsMatchIn(text) ||
            ANY_HTML_TAG_RE.containsMatchIn(text) ||
            DANGEROUS_URI_RE.containsMatchIn(text) ||
            REMOTE_MD_IMAGE_RE.containsMatchIn(text)

    fun sanitizePlainText(raw: String, maxChars: Int): String {
        val cleaned = raw
            .replace(REMOTE_MD_IMAGE_RE, "")
            .replace(DANGEROUS_HTML_RE, "")
            .replace(ANY_HTML_TAG_RE, "")
            .replace(DANGEROUS_URI_RE, "")
            .replace('\u0000', ' ')
            .trim()
        return if (cleaned.length <= maxChars) cleaned else cleaned.take(maxChars)
    }

    fun validatePayloadJson(payload: JsonObject): AiWeeklyBriefValidationResult {
        val serializedBytes = payload.toString().toByteArray(Charsets.UTF_8)
        if (serializedBytes.size > AiWeeklyBriefEnvelope.MAX_UTF8_BYTES) {
            return AiWeeklyBriefValidationResult.Invalid(
                "AI_BRIEF_TOO_LARGE",
                "AI weekly brief payload exceeds 64 KiB (${serializedBytes.size} bytes)",
            )
        }
        val schemaVersion = payload["schemaVersion"]?.jsonPrimitive?.content?.trim().orEmpty()
        if (schemaVersion != AiWeeklyBriefEnvelope.SCHEMA_VERSION) {
            return AiWeeklyBriefValidationResult.Invalid(
                "AI_BRIEF_SCHEMA_INVALID",
                "Unsupported schemaVersion '$schemaVersion'",
            )
        }
        val briefId = payload["briefId"]?.jsonPrimitive?.content?.trim().orEmpty()
        val generatedAt = payload["generatedAt"]?.jsonPrimitive?.content?.trim().orEmpty()
        val locale = payload["locale"]?.jsonPrimitive?.content?.trim().orEmpty()
        val sourceDevice = payload["sourceDevice"]?.jsonPrimitive?.content?.trim().orEmpty()
        val periodLabel = payload["periodLabel"]?.jsonPrimitive?.content?.trim().orEmpty()
        val headline = payload["headline"]?.jsonPrimitive?.content?.trim().orEmpty()
        val disclaimer = payload["disclaimer"]?.jsonPrimitive?.content?.trim().orEmpty()

        if (briefId.isEmpty() || briefId.length > 128) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_ID_INVALID", "briefId missing or too long")
        }
        if (generatedAt.isEmpty() || generatedAt.length > 64) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_TIMESTAMP_INVALID", "generatedAt missing")
        }
        if (sourceDevice.isEmpty() || sourceDevice.length > AiWeeklyBriefEnvelope.MAX_SOURCE_DEVICE_CHARS) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_SOURCE_INVALID", "sourceDevice invalid or exceeds 64 chars")
        }
        if (headline.isEmpty() || headline.length > AiWeeklyBriefEnvelope.MAX_HEADLINE_CHARS) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_HEADLINE_INVALID", "headline missing or exceeds 280 chars")
        }
        if (disclaimer.isEmpty() || disclaimer.length > 300) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_DISCLAIMER_INVALID", "disclaimer missing or too long")
        }

        val auditIssueCount = payload["auditIssueCount"]?.jsonPrimitive?.intOrNull ?: 0
        val rebalanceDriftMaxBps = payload["rebalanceDriftMaxBps"]?.jsonPrimitive?.intOrNull ?: 0
        val upcomingEarningsCount = payload["upcomingEarningsCount"]?.jsonPrimitive?.intOrNull ?: 0
        if (auditIssueCount < 0 || rebalanceDriftMaxBps < 0 || upcomingEarningsCount < 0) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_COUNTER_NEGATIVE", "Brief counters must be non-negative")
        }

        val rawTextFields = mutableListOf(briefId, locale, sourceDevice, periodLabel, headline, disclaimer)

        val highlightsArr = (payload["highlights"] as? JsonArray) ?: JsonArray(emptyList())
        if (highlightsArr.size > AiWeeklyBriefEnvelope.MAX_HIGHLIGHTS) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_TOO_MANY_HIGHLIGHTS", "highlights exceeds 12 items")
        }
        val highlights = mutableListOf<AiWeeklyBriefHighlight>()
        for (elem in highlightsArr) {
            val obj = elem as? JsonObject
                ?: return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_HIGHLIGHT_INVALID", "highlight must be object")
            val cat = obj["category"]?.jsonPrimitive?.content?.trim().orEmpty()
            val sev = obj["severity"]?.jsonPrimitive?.content?.trim().orEmpty()
            val title = obj["title"]?.jsonPrimitive?.content?.trim().orEmpty()
            val detail = obj["detail"]?.jsonPrimitive?.content?.trim().orEmpty()
            if (cat !in VALID_CATEGORIES || sev !in VALID_SEVERITIES) {
                return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_HIGHLIGHT_ENUM", "Invalid highlight category/severity")
            }
            if (title.isEmpty() || title.length > AiWeeklyBriefEnvelope.MAX_TITLE_CHARS || detail.length > AiWeeklyBriefEnvelope.MAX_DETAIL_CHARS) {
                return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_HIGHLIGHT_BOUNDS", "Highlight title/detail exceeds bounds")
            }
            rawTextFields += title
            rawTextFields += detail
            highlights += AiWeeklyBriefHighlight(cat, sev, title, detail)
        }

        val actionsArr = (payload["actionItems"] as? JsonArray) ?: JsonArray(emptyList())
        if (actionsArr.size > AiWeeklyBriefEnvelope.MAX_ACTION_ITEMS) {
            return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_TOO_MANY_ACTIONS", "actionItems exceeds 10 items")
        }
        val actions = mutableListOf<AiWeeklyBriefActionItem>()
        for (elem in actionsArr) {
            val obj = elem as? JsonObject
                ?: return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_ACTION_INVALID", "actionItem must be object")
            val id = obj["id"]?.jsonPrimitive?.content?.trim().orEmpty()
            val priority = obj["priority"]?.jsonPrimitive?.content?.trim().orEmpty()
            val title = obj["title"]?.jsonPrimitive?.content?.trim().orEmpty()
            val rationale = obj["rationale"]?.jsonPrimitive?.content?.trim().orEmpty()
            val targetView = obj["targetView"]?.jsonPrimitive?.content?.trim().orEmpty().ifEmpty { "overview" }
            val symbol = obj["symbol"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() && it != "null" }
            if (id.isEmpty() || priority !in VALID_PRIORITIES || targetView !in VALID_TARGET_VIEWS) {
                return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_ACTION_ENUM", "Invalid actionItem id/priority/targetView")
            }
            if (title.isEmpty() || title.length > AiWeeklyBriefEnvelope.MAX_TITLE_CHARS || rationale.length > AiWeeklyBriefEnvelope.MAX_RATIONALE_CHARS) {
                return AiWeeklyBriefValidationResult.Invalid("AI_BRIEF_ACTION_BOUNDS", "actionItem title/rationale exceeds bounds")
            }
            rawTextFields += title
            rawTextFields += rationale
            if (symbol != null) rawTextFields += symbol
            actions += AiWeeklyBriefActionItem(id, priority, title, rationale, targetView, symbol)
        }

        if (rawTextFields.any { containsUnsafeMarkup(it) }) {
            return AiWeeklyBriefValidationResult.Invalid(
                "AI_BRIEF_UNSAFE_CONTENT",
                "AI weekly brief rejected due to unsafe HTML, URI scheme, or remote image markup",
            )
        }

        val envelope = AiWeeklyBriefEnvelope(
            schemaVersion = AiWeeklyBriefEnvelope.SCHEMA_VERSION,
            briefId = briefId,
            generatedAt = generatedAt,
            locale = locale.ifEmpty { "zh-CN" },
            sourceDevice = sourceDevice,
            periodLabel = periodLabel,
            auditIssueCount = auditIssueCount,
            rebalanceDriftMaxBps = rebalanceDriftMaxBps,
            upcomingEarningsCount = upcomingEarningsCount,
            headline = headline,
            highlights = highlights,
            actionItems = actions,
            disclaimer = disclaimer,
        )
        return AiWeeklyBriefValidationResult.Valid(envelope)
    }

    fun toPayloadJsonObject(brief: AiWeeklyBriefEnvelope): JsonObject = buildJsonObject {
        put("schemaVersion", JsonPrimitive(AiWeeklyBriefEnvelope.SCHEMA_VERSION))
        put("briefId", JsonPrimitive(brief.briefId))
        put("generatedAt", JsonPrimitive(brief.generatedAt))
        put("locale", JsonPrimitive(brief.locale))
        put("sourceDevice", JsonPrimitive(sanitizePlainText(brief.sourceDevice, AiWeeklyBriefEnvelope.MAX_SOURCE_DEVICE_CHARS)))
        put("periodLabel", JsonPrimitive(brief.periodLabel))
        put("auditIssueCount", JsonPrimitive(brief.auditIssueCount.coerceAtLeast(0)))
        put("rebalanceDriftMaxBps", JsonPrimitive(brief.rebalanceDriftMaxBps.coerceAtLeast(0)))
        put("upcomingEarningsCount", JsonPrimitive(brief.upcomingEarningsCount.coerceAtLeast(0)))
        put("headline", JsonPrimitive(sanitizePlainText(brief.headline, AiWeeklyBriefEnvelope.MAX_HEADLINE_CHARS)))
        put(
            "highlights",
            buildJsonArray {
                brief.highlights.take(AiWeeklyBriefEnvelope.MAX_HIGHLIGHTS).forEach { h ->
                    add(
                        buildJsonObject {
                            put("category", JsonPrimitive(h.category))
                            put("severity", JsonPrimitive(h.severity))
                            put("title", JsonPrimitive(sanitizePlainText(h.title, AiWeeklyBriefEnvelope.MAX_TITLE_CHARS)))
                            put("detail", JsonPrimitive(sanitizePlainText(h.detail, AiWeeklyBriefEnvelope.MAX_DETAIL_CHARS)))
                        },
                    )
                }
            },
        )
        put(
            "actionItems",
            buildJsonArray {
                brief.actionItems.take(AiWeeklyBriefEnvelope.MAX_ACTION_ITEMS).forEach { a ->
                    add(
                        buildJsonObject {
                            put("id", JsonPrimitive(a.id))
                            put("priority", JsonPrimitive(a.priority))
                            put("title", JsonPrimitive(sanitizePlainText(a.title, AiWeeklyBriefEnvelope.MAX_TITLE_CHARS)))
                            put("rationale", JsonPrimitive(sanitizePlainText(a.rationale, AiWeeklyBriefEnvelope.MAX_RATIONALE_CHARS)))
                            put("targetView", JsonPrimitive(a.targetView))
                            if (!a.symbol.isNullOrBlank()) put("symbol", JsonPrimitive(a.symbol))
                        },
                    )
                }
            },
        )
        put("disclaimer", JsonPrimitive(sanitizePlainText(brief.disclaimer, 300)))
    }

    fun encodeEnvelopeJson(brief: AiWeeklyBriefEnvelope): String = json.encodeToString(brief)

    fun decodeEnvelopeJson(raw: String): AiWeeklyBriefEnvelope? =
        runCatching {
            val obj = json.parseToJsonElement(raw).jsonObject
            (validatePayloadJson(obj) as? AiWeeklyBriefValidationResult.Valid)?.brief
        }.getOrNull()

    /**
     * LWW comparison for non-economic weekly brief sync (`(generatedAt, hlc, operationHash)`).
     */
    fun isNewer(
        candidateGeneratedAt: String,
        candidateHlc: String,
        candidateHash: String,
        existingGeneratedAt: String,
        existingHlc: String,
        existingHash: String,
    ): Boolean {
        val cmpGen = candidateGeneratedAt.compareTo(existingGeneratedAt)
        if (cmpGen != 0) return cmpGen > 0
        val cmpHlc = candidateHlc.compareTo(existingHlc)
        if (cmpHlc != 0) return cmpHlc > 0
        return candidateHash > existingHash
    }
}
