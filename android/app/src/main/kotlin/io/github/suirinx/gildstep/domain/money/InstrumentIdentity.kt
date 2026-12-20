package io.github.suirinx.gildstep.domain.money

import kotlinx.serialization.Serializable

/**
 * Canonical 8-field global [InstrumentIdentity] aligned 100% with Desktop `instrumentIdentity.ts`
 * and `docs/financial-golden-vectors.json`.
 *
 * Includes the BSE `920xxx -> BJ` fix (plus `8xxxxx` and `43xxxx` -> `BJ`, while SSE B-shares `900xxx` stay `SH`).
 */
@Serializable
data class InstrumentIdentity(
    val market: String,
    val exchange: String,
    val standardSymbol: String,
    val assetType: String,
    val currency: String,
    val quoteUnit: String,
    val tradingTimezone: String,
    val providerSymbolMap: Map<String, String>,
    val displaySymbol: String,
    val identityKey: String,
    val defaultAssetClass: String,
)

object InstrumentIdentityResolver {

    private val COINGECKO_SLUGS: Map<String, String> = mapOf(
        "BTC" to "bitcoin",
        "ETH" to "ethereum",
        "SOL" to "solana",
        "BNB" to "binancecoin",
        "XRP" to "ripple",
        "DOGE" to "dogecoin",
        "ADA" to "cardano",
        "AVAX" to "avalanche-2",
        "DOT" to "polkadot",
        "LINK" to "chainlink",
        "LTC" to "litecoin",
        "TON" to "the-open-network",
        "TRX" to "tron",
        "OKB" to "okb",
    )

    private val PROTECTED_STABLECOIN_SYMBOLS: Set<String> = setOf(
        "USDT", "USDC", "BUSD", "TUSD", "FDUSD", "PYUSD", "USDD", "USDP", "GUSD", "EURC",
    )

    private val DELIMITED_CRYPTO_QUOTE_SUFFIXES = listOf(
        "-USDT", "/USDT", "_USDT",
        "-USDC", "/USDC", "_USDC",
        "-USD", "/USD", "_USD",
    )

    private val COMPACT_CRYPTO_QUOTE_SUFFIXES = listOf(
        "USDT", "USDC", "USD",
    )

    private val CN_PREFIX_RE = Regex("^(SH|SZ|BJ)[:.]?(\\d{6})$")
    private val CN_SUFFIX_RE = Regex("^(\\d{6})\\.(SH|SZ|SS|BJ)$")
    private val US_CLASS_SHARE_RE = Regex("^([A-Z]{1,4})[\\s-]+([A-Z])$")

    fun resolve(
        symbol: String,
        market: String,
        assetType: String? = null,
        isIndex: Boolean = false,
        currencyOverride: String? = null,
    ): InstrumentIdentity {
        val raw = symbol.trim()
        val normMarket = market.trim().uppercase()
        val effectiveIsIndex = isIndex || assetType.equals("index", ignoreCase = true) || raw.startsWith("^")

        return when (normMarket) {
            "CN_A" -> resolveCnA(raw, assetType, effectiveIsIndex)
            "CN_ETF" -> resolveCnEtf(raw, assetType)
            "CN_OTC_FUND" -> resolveCnOtcFund(raw)
            "HK" -> resolveHk(raw, assetType, effectiveIsIndex)
            "US" -> resolveUs(raw, assetType, effectiveIsIndex)
            "JP" -> resolveJp(raw, assetType, effectiveIsIndex)
            "KR" -> resolveKr(raw, assetType, effectiveIsIndex)
            "GOLD_CN" -> resolveGoldCn(raw)
            "GOLD_INTL" -> resolveGoldIntl(raw)
            "CRYPTO" -> resolveCrypto(raw)
            "CASH_FI" -> resolveCashOrNonStandard(raw, "CASH_FI", assetType ?: "cash", currencyOverride ?: "CNY", "fiat", "cash")
            else -> resolveCashOrNonStandard(raw, "NON_STANDARD", assetType ?: "other", currencyOverride ?: "CNY", "share", "other")
        }
    }

    private fun resolveCnA(raw: String, assetTypeArg: String?, isIndex: Boolean): InstrumentIdentity {
        val upper = raw.uppercase()
        var explicitEx: String? = null
        var code = upper

        val prefixMatch = CN_PREFIX_RE.matchEntire(upper)
        val suffixMatch = CN_SUFFIX_RE.matchEntire(upper)
        if (prefixMatch != null) {
            explicitEx = prefixMatch.groupValues[1]
            code = prefixMatch.groupValues[2]
        } else if (suffixMatch != null) {
            code = suffixMatch.groupValues[1]
            explicitEx = if (suffixMatch.groupValues[2] == "SS") "SH" else suffixMatch.groupValues[2]
        }

        val resolvedAssetType = when {
            isIndex || assetTypeArg.equals("index", ignoreCase = true) -> "index"
            assetTypeArg != null -> assetTypeArg.lowercase()
            else -> "stock"
        }

        val exchange = if (resolvedAssetType == "index") {
            explicitEx ?: when {
                code.startsWith("399") -> "SZ"
                code.startsWith("899") -> "BJ"
                else -> "SH"
            }
        } else {
            explicitEx ?: classifyCnStockExchange(code)
        }

        val emPrefix = if (exchange == "SH") "1" else "0"
        val tencentPrefix = exchange.lowercase()
        val yahooSuffix = when (exchange) {
            "SH" -> "SS"
            "SZ" -> "SZ"
            else -> "BJ"
        }

        val providerMap = linkedMapOf(
            "eastmoney" to "$emPrefix.$code",
            "tencent" to "$tencentPrefix$code",
            "yahoo" to "$code.$yahooSuffix",
        )

        return InstrumentIdentity(
            market = "CN_A",
            exchange = exchange,
            standardSymbol = code,
            assetType = resolvedAssetType,
            currency = "CNY",
            quoteUnit = "share",
            tradingTimezone = "Asia/Shanghai",
            providerSymbolMap = providerMap,
            displaySymbol = code,
            identityKey = "CN_A:$exchange:$resolvedAssetType:$code",
            defaultAssetClass = "equity_cn",
        )
    }

    /**
     * Classifies 6-digit China A/B/BSE stock codes (aligned with Desktop `inferCnExchange`).
     * CRITICAL: `920xxx`/`921xxx` (`92xxxx`), `8xxxxx`, and `4xxxxx` (`40xxxx`/`42xxxx`/`43xxxx`)
     * map strictly to `BJ` (Beijing Stock Exchange / NEEQ), while SSE B-shares `900xxx` and
     * Shanghai `6xxxxx`/`5xxxxx` remain `SH`.
     */
    fun classifyCnStockExchange(code: String): String = when {
        code.startsWith("92") || code.startsWith("8") || code.startsWith("4") -> "BJ"
        code.startsWith("6") || code.startsWith("900") || code.startsWith("5") -> "SH"
        else -> "SZ"
    }

    private fun resolveCnEtf(raw: String, assetTypeArg: String?): InstrumentIdentity {
        val upper = raw.uppercase()
        var explicitEx: String? = null
        var code = upper

        val prefixMatch = CN_PREFIX_RE.matchEntire(upper)
        val suffixMatch = CN_SUFFIX_RE.matchEntire(upper)
        if (prefixMatch != null) {
            explicitEx = prefixMatch.groupValues[1]
            code = prefixMatch.groupValues[2]
        } else if (suffixMatch != null) {
            code = suffixMatch.groupValues[1]
            explicitEx = if (suffixMatch.groupValues[2] == "SS") "SH" else suffixMatch.groupValues[2]
        }

        val exchange = explicitEx ?: if (code.startsWith("5")) "SH" else "SZ"
        val resolvedAssetType = assetTypeArg?.lowercase() ?: "etf"
        val emPrefix = if (exchange == "SH") "1" else "0"
        val tencentPrefix = exchange.lowercase()
        val yahooSuffix = if (exchange == "SH") "SS" else "SZ"

        return InstrumentIdentity(
            market = "CN_ETF",
            exchange = exchange,
            standardSymbol = code,
            assetType = resolvedAssetType,
            currency = "CNY",
            quoteUnit = "share",
            tradingTimezone = "Asia/Shanghai",
            providerSymbolMap = linkedMapOf(
                "eastmoney" to "$emPrefix.$code",
                "tencent" to "$tencentPrefix$code",
                "yahoo" to "$code.$yahooSuffix",
            ),
            displaySymbol = code,
            identityKey = "CN_ETF:$exchange:$resolvedAssetType:$code",
            defaultAssetClass = "etf",
        )
    }

    private fun resolveCnOtcFund(raw: String): InstrumentIdentity {
        val cleaned = raw.uppercase()
            .removePrefix("OF.")
            .removePrefix("OF:")
            .removeSuffix(".OF")
        val code = if (cleaned.all { it.isDigit() } && cleaned.length in 1..6) {
            cleaned.padStart(6, '0')
        } else {
            cleaned
        }
        return InstrumentIdentity(
            market = "CN_OTC_FUND",
            exchange = "CN_OTC",
            standardSymbol = code,
            assetType = "fund",
            currency = "CNY",
            quoteUnit = "unit_nav",
            tradingTimezone = "Asia/Shanghai",
            providerSymbolMap = linkedMapOf("eastmoney_otc_nav" to code),
            displaySymbol = code,
            identityKey = "CN_OTC_FUND:CN_OTC:fund:$code",
            defaultAssetClass = "mutual_fund",
        )
    }

    private fun resolveHk(raw: String, assetTypeArg: String?, isIndex: Boolean): InstrumentIdentity {
        val upper = raw.uppercase()
        if (isIndex) {
            return InstrumentIdentity(
                market = "HK",
                exchange = "HKEX",
                standardSymbol = upper,
                assetType = "index",
                currency = "HKD",
                quoteUnit = "share",
                tradingTimezone = "Asia/Hong_Kong",
                providerSymbolMap = if (upper.isNotEmpty()) linkedMapOf("yahoo" to upper) else emptyMap(),
                displaySymbol = upper,
                identityKey = "HK:HKEX:index:$upper",
                defaultAssetClass = "equity_hk",
            )
        }
        var core = upper
            .removePrefix("HK.")
            .removePrefix("HK:")
            .removeSuffix(".HK")
        if (core.startsWith("HK") && core.length > 2 && core.substring(2).all { it.isDigit() }) {
            core = core.substring(2)
        }
        val padded5 = if (core.all { it.isDigit() } && core.length in 1..5) {
            core.padStart(5, '0')
        } else {
            core
        }
        val yahooCode = if (padded5.all { it.isDigit() }) {
            val trimmed = padded5.trimStart('0').ifEmpty { "0" }
            if (trimmed.length >= 4) trimmed else trimmed.padStart(4, '0')
        } else {
            padded5
        }
        val resolvedAssetType = assetTypeArg?.lowercase() ?: "stock"
        return InstrumentIdentity(
            market = "HK",
            exchange = "HKEX",
            standardSymbol = padded5,
            assetType = resolvedAssetType,
            currency = "HKD",
            quoteUnit = "share",
            tradingTimezone = "Asia/Hong_Kong",
            providerSymbolMap = linkedMapOf(
                "eastmoney" to "116.$padded5",
                "tencent" to "hk$padded5",
                "yahoo" to "$yahooCode.HK",
            ),
            displaySymbol = padded5,
            identityKey = "HK:HKEX:$resolvedAssetType:$padded5",
            defaultAssetClass = if (resolvedAssetType == "etf") "etf" else "equity_hk",
        )
    }

    private fun resolveUs(raw: String, assetTypeArg: String?, isIndex: Boolean): InstrumentIdentity {
        val upper = raw.uppercase()
        if (isIndex) {
            return InstrumentIdentity(
                market = "US",
                exchange = "US",
                standardSymbol = upper,
                assetType = "index",
                currency = "USD",
                quoteUnit = "share",
                tradingTimezone = "America/New_York",
                providerSymbolMap = if (upper.isNotEmpty()) linkedMapOf("yahoo" to upper) else emptyMap(),
                displaySymbol = upper,
                identityKey = "US:US:index:$upper",
                defaultAssetClass = "equity_us",
            )
        }
        // Strip explicit US prefix & Reuters/exchange suffixes (.US/.OQ/.N/.AM/.P/.K) without mangling USO/USB
        val core = upper
            .replace(Regex("^US[.:]"), "")
            .replace(Regex("\\.(?:US|OQ|N|AM|P|K)$"), "")
        // Normalize space/hyphen single-letter class shares (BRK B / BRK-B -> BRK.B) while preserving
        // preferred/warrant hyphens like BAC-PL (matching Desktop instrumentIdentity.ts)!
        val classShareMatch = US_CLASS_SHARE_RE.matchEntire(core)
        val standard = if (classShareMatch != null) {
            "${classShareMatch.groupValues[1]}.${classShareMatch.groupValues[2]}"
        } else {
            core
        }
        val yahooSymbol = standard.replace('.', '-')
        val resolvedAssetType = assetTypeArg?.lowercase() ?: "stock"
        return InstrumentIdentity(
            market = "US",
            exchange = "US",
            standardSymbol = standard,
            assetType = resolvedAssetType,
            currency = "USD",
            quoteUnit = "share",
            tradingTimezone = "America/New_York",
            providerSymbolMap = linkedMapOf(
                "tencent" to "us$standard",
                "yahoo" to yahooSymbol,
            ),
            displaySymbol = standard,
            identityKey = "US:US:$resolvedAssetType:$standard",
            defaultAssetClass = when (resolvedAssetType) {
                "etf" -> "etf"
                "option" -> "option"
                else -> "equity_us"
            },
        )
    }

    private fun resolveJp(raw: String, assetTypeArg: String?, isIndex: Boolean): InstrumentIdentity {
        val upper = raw.uppercase()
        if (isIndex) {
            return InstrumentIdentity(
                market = "JP",
                exchange = "TSE",
                standardSymbol = upper,
                assetType = "index",
                currency = "JPY",
                quoteUnit = "share",
                tradingTimezone = "Asia/Tokyo",
                providerSymbolMap = if (upper.isNotEmpty()) linkedMapOf("yahoo" to upper) else emptyMap(),
                displaySymbol = upper,
                identityKey = "JP:TSE:index:$upper",
                defaultAssetClass = "equity_global",
            )
        }
        val code = upper
            .removePrefix("TSE:")
            .removePrefix("JP:")
            .removePrefix("JP.")
            .removeSuffix(".T")
        val resolvedAssetType = assetTypeArg?.lowercase() ?: "stock"
        return InstrumentIdentity(
            market = "JP",
            exchange = "TSE",
            standardSymbol = code,
            assetType = resolvedAssetType,
            currency = "JPY",
            quoteUnit = "share",
            tradingTimezone = "Asia/Tokyo",
            providerSymbolMap = linkedMapOf("yahoo" to "$code.T"),
            displaySymbol = "$code.T",
            identityKey = "JP:TSE:$resolvedAssetType:$code",
            defaultAssetClass = "equity_global",
        )
    }

    private fun resolveKr(raw: String, assetTypeArg: String?, isIndex: Boolean): InstrumentIdentity {
        val upper = raw.uppercase()
        if (isIndex) {
            val exchange = if (upper.startsWith("^KQ")) "KOSDAQ" else "KRX"
            return InstrumentIdentity(
                market = "KR",
                exchange = exchange,
                standardSymbol = upper,
                assetType = "index",
                currency = "KRW",
                quoteUnit = "share",
                tradingTimezone = "Asia/Seoul",
                providerSymbolMap = if (upper.isNotEmpty()) linkedMapOf("yahoo" to upper) else emptyMap(),
                displaySymbol = upper,
                identityKey = "KR:$exchange:index:$upper",
                defaultAssetClass = "equity_global",
            )
        }
        val isKosdaq = upper.endsWith(".KQ") || upper.startsWith("KOSDAQ:")
        val code = upper
            .removePrefix("KRX:")
            .removePrefix("KOSDAQ:")
            .removePrefix("KR:")
            .removePrefix("KR.")
            .removeSuffix(".KS")
            .removeSuffix(".KQ")
        val exchange = if (isKosdaq) "KOSDAQ" else "KRX"
        val suffix = if (isKosdaq) "KQ" else "KS"
        val resolvedAssetType = assetTypeArg?.lowercase() ?: "stock"
        return InstrumentIdentity(
            market = "KR",
            exchange = exchange,
            standardSymbol = code,
            assetType = resolvedAssetType,
            currency = "KRW",
            quoteUnit = "share",
            tradingTimezone = "Asia/Seoul",
            providerSymbolMap = linkedMapOf("yahoo" to "$code.$suffix"),
            displaySymbol = "$code.$suffix",
            identityKey = "KR:$exchange:$resolvedAssetType:$code",
            defaultAssetClass = "equity_global",
        )
    }

    private fun resolveGoldCn(raw: String): InstrumentIdentity {
        val upper = raw.uppercase().replace("SGE_", "").replace("SGE:", "").replace(" ", "")
        val standard = when (upper) {
            "AU9999", "AU99.99" -> "AU99.99"
            "AU9995", "AU99.95" -> "AU99.95"
            "AUTD", "AU(T+D)" -> "Au(T+D)"
            else -> upper
        }
        val emCode = standard.replace(".", "").replace("(", "").replace(")", "").replace("+", "").uppercase()
        return InstrumentIdentity(
            market = "GOLD_CN",
            exchange = "SGE",
            standardSymbol = standard,
            assetType = "gold",
            currency = "CNY",
            quoteUnit = "gram",
            tradingTimezone = "Asia/Shanghai",
            providerSymbolMap = linkedMapOf("eastmoney" to "118.$emCode"),
            displaySymbol = standard,
            identityKey = "GOLD_CN:SGE:gold:$standard",
            defaultAssetClass = "gold",
        )
    }

    private fun resolveGoldIntl(raw: String): InstrumentIdentity {
        val upper = raw.uppercase().trim()
        val standard = when {
            upper.startsWith("XAU") -> "XAU"
            upper.startsWith("XAG") -> "XAG"
            else -> upper.removeSuffix("=X")
        }
        return InstrumentIdentity(
            market = "GOLD_INTL",
            exchange = "LBMA",
            standardSymbol = standard,
            assetType = "gold",
            currency = "USD",
            quoteUnit = "oz",
            tradingTimezone = "UTC",
            providerSymbolMap = linkedMapOf(
                "eastmoney" to "122.$standard",
                "yahoo" to "${standard}USD=X",
            ),
            displaySymbol = standard,
            identityKey = "GOLD_INTL:LBMA:gold:$standard",
            defaultAssetClass = "gold",
        )
    }

    private fun resolveCrypto(raw: String): InstrumentIdentity {
        var base = raw.uppercase().trim()
        var strippedDelimited = false
        for (suffix in DELIMITED_CRYPTO_QUOTE_SUFFIXES) {
            if (base.endsWith(suffix) && base.length > suffix.length) {
                base = base.removeSuffix(suffix)
                strippedDelimited = true
                break
            }
        }
        // Guard stablecoins (BUSD, TUSD, FDUSD, PYUSD, USDD, USDP, GUSD, EURC, USDT, USDC)
        // from having trailing USD/USDT/USDC stripped into broken single-letter symbols!
        if (!strippedDelimited && base !in PROTECTED_STABLECOIN_SYMBOLS) {
            for (suffix in COMPACT_CRYPTO_QUOTE_SUFFIXES) {
                if (base.endsWith(suffix) && base.length > suffix.length) {
                    val candidate = base.removeSuffix(suffix)
                    if (candidate.isNotEmpty()) {
                        base = candidate
                        break
                    }
                }
            }
        }
        val slug = COINGECKO_SLUGS[base] ?: base.lowercase()
        return InstrumentIdentity(
            market = "CRYPTO",
            exchange = "CRYPTO",
            standardSymbol = base,
            assetType = "crypto",
            currency = "USD",
            quoteUnit = "coin",
            tradingTimezone = "UTC",
            providerSymbolMap = linkedMapOf(
                "okx" to "$base-USDT",
                "binance" to "${base}USDT",
                "coingecko" to slug,
            ),
            displaySymbol = base,
            identityKey = "CRYPTO:CRYPTO:crypto:$base",
            defaultAssetClass = "crypto",
        )
    }

    private fun resolveCashOrNonStandard(
        raw: String,
        market: String,
        assetType: String,
        currency: String,
        quoteUnit: String,
        assetClass: String,
    ): InstrumentIdentity {
        val sym = raw.uppercase().ifBlank { currency.uppercase() }
        return InstrumentIdentity(
            market = market,
            exchange = market,
            standardSymbol = sym,
            assetType = assetType,
            currency = currency.uppercase(),
            quoteUnit = quoteUnit,
            tradingTimezone = "UTC",
            providerSymbolMap = emptyMap(),
            displaySymbol = sym,
            identityKey = "$market:$market:$assetType:$sym",
            defaultAssetClass = assetClass,
        )
    }
}
