package io.github.suirinx.gildstep.domain.money

import java.util.Locale

/**
 * Result of protecting US tickers and authentic US company/ETF official names with immutable
 * placeholders before machine translation (Rule #2 + T23/T24).
 */
data class ProtectedTranslationText(
    val protectedText: String,
    val tokenMap: Map<String, String>,
)

/**
 * Single source of truth for Authentic US Stock & US ETF Official Naming (Rule #2 / T23 / T24):
 * - All `market == "US"` instruments ALWAYS display their authentic official English names
 *   (e.g. `NVIDIA Corp.`, `Apple Inc.`, `Invesco QQQ Trust`) in BOTH `zh-CN` and `en` locales,
 *   NEVER force-translated Chinese names.
 * - Non-US instruments display `nameEn` in `en` mode (0 Han characters) and `nameZh` in `zh-CN` mode.
 * - Protects US tickers & authentic US company/ETF names with immutable `__GSUSn__` tokens
 *   around machine translation so `Apple`/`NVIDIA` are never corrupted into Chinese words.
 */
object UsStockNamePolicy {

    /**
     * Canonical official English display names for flagship US equities & US ETFs.
     */
    val CANONICAL_US_STOCK_NAMES: Map<String, String> = linkedMapOf(
        "AAPL" to "Apple Inc.",
        "NVDA" to "NVIDIA Corp.",
        "MSFT" to "Microsoft Corp.",
        "AMZN" to "Amazon.com Inc.",
        "GOOGL" to "Alphabet Inc.",
        "GOOG" to "Alphabet Inc.",
        "META" to "Meta Platforms",
        "TSLA" to "Tesla Inc.",
        "AVGO" to "Broadcom Inc.",
        "AMD" to "Advanced Micro Devices",
        "INTC" to "Intel Corp.",
        "ORCL" to "Oracle Corp.",
        "NFLX" to "Netflix Inc.",
        "BRK.B" to "Berkshire Hathaway B",
        "BRK.A" to "Berkshire Hathaway A",
        "LLY" to "Eli Lilly",
        "JPM" to "JPMorgan Chase",
        "COST" to "Costco Wholesale",
        "TSM" to "Taiwan Semiconductor (TSM)",
        "UBER" to "Uber Technologies",
        "MCD" to "McDonald's Corp.",
        "PLTR" to "Palantir Technologies",
        "CRM" to "Salesforce Inc.",
        "ADBE" to "Adobe Inc.",
        "QCOM" to "Qualcomm Inc.",
        "TXN" to "Texas Instruments",
        "MU" to "Micron Technology",
        "ASML" to "ASML Holding",
        "V" to "Visa Inc.",
        "MA" to "Mastercard Inc.",
        "WMT" to "Walmart Inc.",
        "UNH" to "UnitedHealth Group",
        "XOM" to "Exxon Mobil Corp.",
        "JNJ" to "Johnson & Johnson",
        "PG" to "Procter & Gamble",
        "KO" to "Coca-Cola Co.",
        "DIS" to "Walt Disney Co.",
        "BA" to "Boeing Co.",
        "ARM" to "Arm Holdings",
        "SMCI" to "Super Micro Computer",
        "COIN" to "Coinbase Global",
        "MSTR" to "Strategy Inc.",
        // Flagship US ETFs
        "QQQ" to "Invesco QQQ Trust",
        "QQQM" to "Invesco NASDAQ 100 ETF",
        "SPY" to "SPDR S&P 500 ETF Trust",
        "VOO" to "Vanguard S&P 500 ETF",
        "IVV" to "iShares Core S&P 500 ETF",
        "VTI" to "Vanguard Total Stock Market ETF",
        "VT" to "Vanguard Total World Stock ETF",
        "SCHD" to "Schwab US Dividend Equity ETF",
        "SOXL" to "Direxion Daily Semiconductor Bull 3X",
        "SMH" to "VanEck Semiconductor ETF",
        "SOXX" to "iShares Semiconductor ETF",
        "XLK" to "Technology Select Sector SPDR",
        "GLD" to "SPDR Gold Shares",
        "IAU" to "iShares Gold Trust",
        "SLV" to "iShares Silver Trust",
        "TLT" to "iShares 20+ Year Treasury ETF",
        "SHV" to "iShares Short Treasury Bond ETF",
        "SGOV" to "iShares 0-3 Month Treasury Bond ETF",
        "IBIT" to "iShares Bitcoin Trust ETF",
        "FBTC" to "Fidelity Wise Origin Bitcoin Fund",
        "ARKK" to "ARK Innovation ETF",
    )

    /**
     * Multi-word authentic US entity phrases protected verbatim during translation
     * (sorted longest-first so compound names match before shorter prefixes).
     */
    private val PROTECTED_US_COMPANY_PHRASES: List<String> = listOf(
        "Direxion Daily Semiconductor Bull 3X",
        "Vanguard Total Stock Market ETF",
        "iShares 20+ Year Treasury ETF",
        "Schwab US Dividend Equity ETF",
        "iShares Bitcoin Trust ETF",
        "iShares Core S&P 500 ETF",
        "Taiwan Semiconductor (TSM)",
        "SPDR S&P 500 ETF Trust",
        "Advanced Micro Devices",
        "Palantir Technologies",
        "Vanguard S&P 500 ETF",
        "Berkshire Hathaway B",
        "Berkshire Hathaway A",
        "Berkshire Hathaway",
        "Invesco QQQ Trust",
        "Uber Technologies",
        "Micron Technology",
        "Texas Instruments",
        "Costco Wholesale",
        "SPDR Gold Shares",
        "SPDR S&P 500 ETF",
        "Meta Platforms",
        "JPMorgan Chase",
        "Microsoft Corp.",
        "Amazon.com Inc.",
        "Alphabet Inc.",
        "Broadcom Inc.",
        "Salesforce Inc.",
        "Qualcomm Inc.",
        "McDonald's Corp.",
        "NVIDIA Corp.",
        "Oracle Corp.",
        "Netflix Inc.",
        "Apple Inc.",
        "Tesla Inc.",
        "Intel Corp.",
        "Adobe Inc.",
        "Invesco QQQ",
        "Eli Lilly",
        "Amazon.com",
        "Microsoft",
        "Alphabet",
        "Broadcom",
        "Salesforce",
        "Qualcomm",
        "Palantir",
        "Costco",
        "NVIDIA",
        "Netflix",
        "Oracle",
        "Amazon",
        "Google",
        "Apple",
        "Tesla",
        "Intel",
        "Adobe",
        "Meta",
    ).sortedByDescending { it.length }

    private val PROTECTED_US_TICKERS: List<String> = (
        CANONICAL_US_STOCK_NAMES.keys + setOf("SPX", "NDX", "DJI", "IXIC")
    )
        .filter { it.length >= 2 } // Avoid false positives on single-letter English words like "V"
        .sortedByDescending { it.length }

    private val US_MARKETS: Set<String> = setOf("US", "NASDAQ", "NYSE", "AMEX", "US_ETF", "US_OPT")

    fun containsHan(text: String): Boolean =
        text.any { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }

    fun isUsMarket(market: String): Boolean = market.trim().uppercase(Locale.ROOT) in US_MARKETS

    fun normalizeUsSymbol(symbol: String): String {
        val clean = symbol.trim().uppercase(Locale.ROOT)
            .removePrefix("US.")
            .removePrefix("NASDAQ:")
            .removePrefix("NYSE:")
        return clean
    }

    /**
     * Resolves the authentic official English name for a US stock/ETF.
     * NEVER returns a Chinese-translated name.
     */
    fun resolveCanonicalUsName(
        symbol: String,
        nameEn: String = "",
        rawName: String = "",
    ): String {
        val norm = normalizeUsSymbol(symbol)
        CANONICAL_US_STOCK_NAMES[norm]?.let { return it }
        val cleanEn = nameEn.trim()
        if (cleanEn.isNotEmpty() && !containsHan(cleanEn)) return cleanEn
        val cleanRaw = rawName.trim()
        if (cleanRaw.isNotEmpty() && !containsHan(cleanRaw)) return cleanRaw
        return norm.ifEmpty { cleanRaw }
    }

    /**
     * Single canonical display name resolver across all Android screens, search, and disclosures:
     * - `market == "US"` -> ALWAYS authentic official English name (Rule #2 / T23).
     * - Non-US in `en` (`localeIsZh == false`) -> `nameEn` (ASCII fallback if blank, zero stray Han).
     * - Non-US in `zh-CN` (`localeIsZh == true`) -> `nameZh` (fallback to `nameEn` or `symbol`).
     */
    fun resolveCanonicalDisplayName(
        symbol: String,
        market: String,
        nameZh: String = "",
        nameEn: String = "",
        localeIsZh: Boolean = true,
    ): String {
        if (isUsMarket(market)) {
            return resolveCanonicalUsName(symbol = symbol, nameEn = nameEn, rawName = nameZh)
        }
        val cleanZh = nameZh.trim()
        val cleanEn = nameEn.trim()
        if (!localeIsZh) {
            if (cleanEn.isNotEmpty() && !containsHan(cleanEn)) return cleanEn
            if (cleanZh.isNotEmpty() && !containsHan(cleanZh)) return cleanZh
            return symbol.trim().uppercase(Locale.ROOT)
        }
        return cleanZh.ifEmpty { cleanEn.ifEmpty { symbol.trim().uppercase(Locale.ROOT) } }
    }

    /**
     * Wraps US official company names and uppercase US tickers in immutable `__GSUSn__` tokens
     * before sending a public news headline/summary to a machine translator (T24).
     */
    fun protectUsStockNamesForTranslation(text: String): ProtectedTranslationText {
        if (text.isBlank()) return ProtectedTranslationText(text, emptyMap())
        var working = text
        val tokenMap = linkedMapOf<String, String>()
        var nextIndex = 0

        fun protectPattern(regex: Regex) {
            working = regex.replace(working) { match ->
                val value = match.value
                // Do not double-wrap already tokenized segments
                if (value.startsWith("__GSUS") && value.endsWith("__")) {
                    value
                } else {
                    val token = "__GSUS${nextIndex}__"
                    nextIndex += 1
                    tokenMap[token] = value
                    token
                }
            }
        }

        // 1. Protect multi-word & official US company/ETF names (case-sensitive for short words like Apple/Meta/Intel,
        //    or exact case-insensitive for unambiguous names like NVIDIA/Microsoft/Alphabet).
        for (phrase in PROTECTED_US_COMPANY_PHRASES) {
            val escaped = Regex.escape(phrase)
            val regex = Regex("""(?<![A-Za-z0-9_])$escaped(?![A-Za-z0-9_])""")
            protectPattern(regex)
        }

        // 2. Protect standalone uppercase US tickers (e.g. NVDA, AAPL, MSFT, QQQ, BRK.B)
        for (ticker in PROTECTED_US_TICKERS) {
            val escaped = Regex.escape(ticker)
            val regex = Regex("""(?<![A-Za-z0-9_.])$escaped(?![A-Za-z0-9_.])""")
            protectPattern(regex)
        }

        return ProtectedTranslationText(protectedText = working, tokenMap = tokenMap)
    }

    /**
     * Restores all `__GSUSn__` placeholders back to their exact original authentic US company names / tickers,
     * tolerating minor whitespace or casing changes that public machine translators sometimes introduce.
     */
    fun restoreProtectedUsStockNames(
        translated: String,
        tokens: Map<String, String>,
    ): String {
        if (translated.isBlank() || tokens.isEmpty()) return translated
        var restored = translated
        for ((token, original) in tokens) {
            // Exact match first, then tolerant case/spacing match (e.g. "__ gsus0 __" or "__GSUS0__")
            val indexPart = token.removePrefix("__GSUS").removeSuffix("__")
            val tolerantRegex = Regex("""_{1,2}\s*GSUS\s*$indexPart\s*_{1,2}""", RegexOption.IGNORE_CASE)
            restored = restored.replace(token, original)
            restored = tolerantRegex.replace(restored) { Regex.escapeReplacement(original) }
        }
        return restored
    }
}
