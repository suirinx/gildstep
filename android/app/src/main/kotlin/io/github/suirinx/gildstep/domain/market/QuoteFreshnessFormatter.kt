package io.github.suirinx.gildstep.domain.market

import java.time.Duration
import java.time.Instant

/**
 * Pure bilingual formatter for concise quote source + freshness labels on Holdings, Valuation,
 * and Market rows. Uses clean provider names only (never internal or generic jargon).
 *
 * Truthfulness rules:
 * - Age is ALWAYS computed from valid market `observedAtUtc` (NEVER from local `fetchedAtUtc`,
 *   so weekend refreshes never falsely display "Just now / 刚刚").
 * - `cached_stale` / `stale` / missing or invalid `observedAtUtc` renders as `Last available / 上次可用`.
 * - `Prev close / 上次收盘` is rendered ONLY for explicit close price kinds (`prev_close`, `eod`, `close`, `official_nav`).
 */
object QuoteFreshnessFormatter {

    private val STALE_QUALITIES = setOf(
        "cached_stale",
        "stale",
        "cached",
        "last_available",
        "fallback",
    )

    private val EXPLICIT_CLOSE_TYPES = setOf(
        "prev_close",
        "previous_close",
        "eod",
        "close",
        "official_nav",
    )

    fun formatSourceName(rawSource: String?, isZh: Boolean): String? {
        val norm = rawSource?.trim()?.lowercase().orEmpty()
        if (norm.isEmpty()) return null
        return when {
            norm == "manual" || norm.startsWith("manual") || norm == "user_manual" ->
                if (isZh) "手动" else "Manual"
            "yahoo" in norm -> "Yahoo"
            "tencent" in norm || "qq" in norm -> if (isZh) "腾讯" else "Tencent"
            "eastmoney" in norm || "tiantian" in norm -> if (isZh) "东方财富" else "EastMoney"
            "sina" in norm -> if (isZh) "新浪" else "Sina"
            "schwab" in norm -> if (isZh) "嘉信" else "Schwab"
            "ibkr" in norm -> if (isZh) "盈透" else "IBKR"
            "coingecko" in norm -> "CoinGecko"
            "binance" in norm -> "Binance"
            "stooq" in norm -> "Stooq"
            "frankfurter" in norm || "ecb" in norm -> "ECB"
            "er_api" in norm || "open_er" in norm -> "FX"
            norm == "public" || norm == "auto" -> null
            else -> rawSource?.trim()
        }
    }

    /**
     * Produces a crisp label such as:
     * - `"Yahoo · 3 分钟前"` / `"Yahoo · 3m ago"` (only from valid `observedAtUtc`)
     * - `"腾讯 · 上次收盘"` / `"Tencent · Prev close"` (only for explicit close priceType/quality)
     * - `"Yahoo · 上次可用"` / `"Yahoo · Last available"` (stale, `cached_stale`, >24h, or missing `observedAtUtc`)
     * - `"手动"` / `"Manual"`
     */
    fun formatQuoteBadge(
        source: String?,
        priceType: String?,
        observedAtUtc: String?,
        quality: String?,
        isZh: Boolean,
        now: Instant = Instant.now(),
    ): String? {
        val normSource = source?.trim()?.lowercase().orEmpty()
        val normType = priceType?.trim()?.lowercase().orEmpty()
        val normQuality = quality?.trim()?.lowercase().orEmpty()

        if (normSource == "manual" || normSource.startsWith("manual") || normType == "manual") {
            return if (isZh) "手动" else "Manual"
        }

        val sourceLabel = formatSourceName(source, isZh)

        val freshnessLabel: String = when {
            normQuality in STALE_QUALITIES || "stale" in normQuality ->
                if (isZh) "上次可用" else "Last available"
            normType in EXPLICIT_CLOSE_TYPES || normQuality == "prev_close" || normQuality == "eod" ->
                if (isZh) "上次收盘" else "Prev close"
            else -> formatRelativeAge(observedAtUtc, isZh, now)
                ?: if (isZh) "上次可用" else "Last available"
        }

        return if (sourceLabel != null) "$sourceLabel · $freshnessLabel" else freshnessLabel
    }

    fun formatRelativeAge(
        timestampIso: String?,
        isZh: Boolean,
        now: Instant = Instant.now(),
    ): String? {
        val raw = timestampIso?.trim().orEmpty()
        if (raw.isEmpty() || raw.equals("unknown", ignoreCase = true)) return null
        val instant = runCatching { Instant.parse(raw) }.getOrNull() ?: return null
        val seconds = Duration.between(instant, now).seconds
        if (seconds < 0L) return if (isZh) "刚刚" else "Just now"
        val minutes = seconds / 60L
        val hours = minutes / 60L
        return when {
            seconds < 60L -> if (isZh) "刚刚" else "Just now"
            minutes < 60L -> if (isZh) "$minutes 分钟前" else "${minutes}m ago"
            hours < 24L -> if (isZh) "$hours 小时前" else "${hours}h ago"
            else -> if (isZh) "上次可用" else "Last available"
        }
    }
}
