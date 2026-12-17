package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.FundDisclosureProfile
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.net.URLEncoder
import java.nio.charset.Charset
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Unified local + online instrument search result (A06 + C09).
 */
@Serializable
data class SymbolSearchResult(
    val symbol: String,
    val name: String,
    val market: String,
    val exchange: String,
    val assetClass: String,
    val currency: String,
    val identityKey: String,
    val pinyinFull: String,
    val pinyinInitials: String,
    val themes: List<String> = emptyList(),
    val topHoldingSymbols: List<String> = emptyList(),
    val isLocalHolding: Boolean = false,
    val isOnlineResult: Boolean = false,
    val lastPriceScaled: Long? = null,
    val nameEn: String = "",
    val searchAliases: List<String> = emptyList(),
) {
    fun displayName(isZh: Boolean): String = UsStockNamePolicy.resolveCanonicalDisplayName(
        symbol = symbol,
        market = market,
        nameZh = name,
        nameEn = nameEn,
        localeIsZh = isZh,
    )
}

/**
 * Fast offline-first instrument & fund search engine (A06 + C09):
 * - Embedded curated catalog covering 70+ popular A-shares, BSE `920xxx`, HK stocks, US megacaps,
 *   JP/KR equities, CN/HK/US ETFs, CN OTC/QDII funds, Gold, and Crypto spot.
 * - Sub-50ms in-memory [searchLocal] matching by code, Chinese/English name, full pinyin, and initials.
 * - [findFundsByTheme] ("按方向找基金") & [findFundsHoldingSymbol] ("按公司找基金").
 * - Privacy-preserving [searchOnline]: strictly respects `allowOnline`, transmits ONLY the user query
 *   string under `MARKET_DATA_POLICY` (zero ledger/holding data!), with graceful fallback across
 *   EastMoney Suggest, EastMoney Fund Suggest, Tencent Smartbox, and Yahoo Search.
 */
class SymbolSearchService(
    private val eastMoneySearchBaseUrl: String = DEFAULT_EASTMONEY_SEARCH_BASE_URL,
    private val eastMoneyFundSuggestBaseUrl: String = DEFAULT_EASTMONEY_FUND_SUGGEST_BASE_URL,
    private val tencentSmartboxBaseUrl: String = DEFAULT_TENCENT_SMARTBOX_BASE_URL,
    private val yahooSearchBaseUrl: String = DEFAULT_YAHOO_SEARCH_BASE_URL,
    private val validationOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val client: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 5_000L, 5_000L),
) {
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Pure in-memory local search (<50ms) matching code, Chinese name, English name,
     * full pinyin, pinyin initials, and theme labels.
     */
    fun searchLocal(
        query: String,
        localAssets: List<AssetRecord> = emptyList(),
        limit: Int = 30,
    ): List<SymbolSearchResult> {
        val trimmed = query.trim()
        val combinedCatalog = buildLocalMergedCatalog(localAssets)
        if (trimmed.isEmpty()) {
            return combinedCatalog
                .sortedWith(compareByDescending<SymbolSearchResult> { it.isLocalHolding })
                .take(limit.coerceAtLeast(1))
        }

        val qLower = trimmed.lowercase(Locale.ROOT)
        val qNormSym = FundLookthroughAndOverlapEngine.normalizeSymbolKey(trimmed)
        val scored = mutableListOf<Pair<Int, SymbolSearchResult>>()

        for (item in combinedCatalog) {
            val score = scoreMatch(item, qLower, qNormSym)
            if (score > 0) {
                val boost = if (item.isLocalHolding) 25 else 0
                scored += (score + boost) to item
            }
        }

        return scored
            .sortedWith(
                compareByDescending<Pair<Int, SymbolSearchResult>> { it.first }
                    .thenBy { it.second.symbol.length }
                    .thenBy { it.second.symbol },
            )
            .map { it.second }
            .take(limit.coerceAtLeast(1))
    }

    /**
     * "按方向找基金" — finds ETFs and OTC/QDII mutual funds by canonical theme key
     * (`nasdaq100`, `sp500`, `tech`, `global`, `dividend`, `gold`, `china_core`) or Chinese/English keyword.
     */
    fun findFundsByTheme(
        theme: String,
        localAssets: List<AssetRecord> = emptyList(),
    ): List<SymbolSearchResult> {
        val canonicalTheme = normalizeThemeKey(theme) ?: return emptyList()
        val localKeys = buildLocalAssetIdentityKeys(localAssets)
        return CURATED_CATALOG
            .asSequence()
            .filter { it.assetClass in FUND_ASSET_CLASSES && canonicalTheme in it.themes }
            .map { item ->
                if (item.identityKey in localKeys) item.copy(isLocalHolding = true) else item
            }
            .sortedWith(
                compareByDescending<SymbolSearchResult> { it.isLocalHolding }
                    .thenBy { if (it.market == "CN_OTC_FUND") 0 else 1 }
                    .thenBy { it.symbol },
            )
            .toList()
    }

    /**
     * "按公司找基金" — finds ETFs & mutual funds whose disclosed top holdings include [symbolOrName]
     * (accepts ticker such as `NVDA`/`AAPL`/`00700`/`600519`, Chinese name such as `英伟达`/`腾讯`/`茅台`,
     * or pinyin initials such as `gzmt`/`txkg`).
     */
    fun findFundsHoldingSymbol(
        symbolOrName: String,
        localAssets: List<AssetRecord> = emptyList(),
        extraDisclosures: List<FundDisclosureProfile> = emptyList(),
    ): List<SymbolSearchResult> {
        val trimmed = symbolOrName.trim()
        if (trimmed.isEmpty()) return emptyList()

        val targetSymbols = linkedSetOf<String>()
        val directNorm = FundLookthroughAndOverlapEngine.normalizeSymbolKey(trimmed)
        if (directNorm.isNotEmpty()) targetSymbols.add(directNorm)

        // Resolve company name / pinyin -> canonical ticker(s) from curated catalog
        val qLower = trimmed.lowercase(Locale.ROOT)
        for (entry in CURATED_CATALOG) {
            if (entry.assetClass in FUND_ASSET_CLASSES) continue
            val hit = entry.symbol.equals(trimmed, ignoreCase = true) ||
                FundLookthroughAndOverlapEngine.normalizeSymbolKey(entry.symbol, entry.market) == directNorm ||
                entry.name.lowercase(Locale.ROOT).contains(qLower) ||
                entry.nameEn.lowercase(Locale.ROOT).contains(qLower) ||
                entry.searchAliases.any { it.lowercase(Locale.ROOT).contains(qLower) } ||
                entry.pinyinFull.contains(qLower) ||
                entry.pinyinInitials == qLower ||
                (qLower.length >= 2 && entry.pinyinInitials.startsWith(qLower))
            if (hit) {
                targetSymbols.add(FundLookthroughAndOverlapEngine.normalizeSymbolKey(entry.symbol, entry.market))
            }
        }

        val localKeys = buildLocalAssetIdentityKeys(localAssets)
        val byIdentity = linkedMapOf<String, SymbolSearchResult>()

        for (entry in CURATED_CATALOG) {
            if (entry.assetClass !in FUND_ASSET_CLASSES) continue
            val holdingKeys = entry.topHoldingSymbols.map {
                FundLookthroughAndOverlapEngine.normalizeSymbolKey(it)
            }
            if (holdingKeys.any { it in targetSymbols }) {
                val marked = if (entry.identityKey in localKeys) entry.copy(isLocalHolding = true) else entry
                byIdentity[marked.identityKey] = marked
            }
        }

        // Also match any caller-supplied live FundDisclosureProfile records
        for (disc in extraDisclosures) {
            val matched = disc.holdings.any { h ->
                val normH = FundLookthroughAndOverlapEngine.normalizeSymbolKey(h.symbol, h.market)
                normH in targetSymbols || h.name.lowercase(Locale.ROOT).contains(qLower)
            }
            if (!matched) continue
            val marketGuess = if (disc.fundSymbol.startsWith("5") || disc.fundSymbol.startsWith("159")) {
                "CN_ETF"
            } else {
                "CN_OTC_FUND"
            }
            val identity = InstrumentIdentityResolver.resolve(disc.fundSymbol, marketGuess)
            if (identity.identityKey !in byIdentity) {
                byIdentity[identity.identityKey] = SymbolSearchResult(
                    symbol = identity.standardSymbol,
                    name = disc.fundName,
                    market = identity.market,
                    exchange = identity.exchange,
                    assetClass = identity.defaultAssetClass,
                    currency = identity.currency,
                    identityKey = identity.identityKey,
                    pinyinFull = "",
                    pinyinInitials = "",
                    themes = emptyList(),
                    topHoldingSymbols = disc.holdings.map { it.symbol },
                    isLocalHolding = identity.identityKey in localKeys,
                    isOnlineResult = false,
                )
            }
        }

        return byIdentity.values
            .sortedWith(compareByDescending<SymbolSearchResult> { it.isLocalHolding }.thenBy { it.symbol })
    }

    /**
     * Queries public market suggestion endpoints ONLY when [allowOnline] is `true`.
     *
     * Privacy & Policy Guarantees:
     * - When [allowOnline] is `false`, returns `emptyList()` with ZERO network activity.
     * - Sends ONLY the trimmed [query] string; zero ledger, holding, or account data is ever attached.
     * - Every outbound URL passes [NetworkPolicies.assertOutboundUrl] under [NetworkPolicyId.MARKET_DATA_POLICY].
     */
    suspend fun searchOnline(
        query: String,
        allowOnline: Boolean,
        limit: Int = 20,
    ): List<SymbolSearchResult> {
        if (!allowOnline) return emptyList()
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()

        return withContext(Dispatchers.IO) {
            val collected = linkedMapOf<String, SymbolSearchResult>()

            fun absorb(items: List<SymbolSearchResult>, preferAuthenticEnglishForUs: Boolean = false) {
                for (rawItem in items) {
                    val item = normalizeOnlineResultNaming(rawItem)
                    val dedupeKey = canonicalDedupeKey(item)
                    val existing = collected[dedupeKey]
                    if (existing == null) {
                        collected[dedupeKey] = item
                    } else {
                        collected[dedupeKey] = mergeTwoSearchResults(
                            existing = existing,
                            incoming = item,
                            preferAuthenticEnglishForUs = preferAuthenticEnglishForUs,
                        )
                    }
                }
            }

            absorb(runCatching { queryEastMoneySuggest(trimmed) }.getOrDefault(emptyList()))
            absorb(runCatching { queryEastMoneyFundSuggest(trimmed) }.getOrDefault(emptyList()))
            absorb(runCatching { queryTencentSmartbox(trimmed) }.getOrDefault(emptyList()))
            // Yahoo Search carries official English US names — ALWAYS override EastMoney/Tencent Chinese US translations!
            absorb(
                runCatching { queryYahooSearch(trimmed) }.getOrDefault(emptyList()),
                preferAuthenticEnglishForUs = true,
            )

            collected.values.take(limit.coerceAtLeast(1))
        }
    }

    /**
     * Merges local catalog/holding matches with online search results, deduplicating by canonical
     * `(market.uppercase(), symbol.uppercase())` so the same ticker (e.g. local `US:US:etf:QQQ`
     * + online `US:US:stock:QQQ`) NEVER appears twice in Compose `LazyColumn` lists!
     */
    fun mergeLocalAndOnlineResults(
        localResults: List<SymbolSearchResult>,
        onlineResults: List<SymbolSearchResult>,
        limit: Int = 30,
    ): List<SymbolSearchResult> {
        val merged = linkedMapOf<String, SymbolSearchResult>()
        for (local in localResults) {
            val key = canonicalDedupeKey(local)
            val existing = merged[key]
            merged[key] = if (existing == null) {
                local
            } else {
                mergeTwoSearchResults(existing, local, preferAuthenticEnglishForUs = false)
            }
        }
        for (rawOnline in onlineResults) {
            val online = normalizeOnlineResultNaming(rawOnline)
            val key = canonicalDedupeKey(online)
            val existing = merged[key]
            merged[key] = if (existing == null) {
                online
            } else {
                mergeTwoSearchResults(existing, online, preferAuthenticEnglishForUs = true)
            }
        }
        return merged.values.take(limit.coerceAtLeast(1))
    }

    internal fun canonicalDedupeKey(item: SymbolSearchResult): String =
        "${item.market.trim().uppercase(Locale.ROOT)}:${item.symbol.trim().uppercase(Locale.ROOT)}"

    private fun assetClassPriority(assetClass: String): Int = when (assetClass.trim().lowercase(Locale.ROOT)) {
        "etf" -> 4
        "mutual_fund", "fund" -> 3
        "crypto", "gold" -> 2
        else -> 1
    }

    private fun mergeTwoSearchResults(
        existing: SymbolSearchResult,
        incoming: SymbolSearchResult,
        preferAuthenticEnglishForUs: Boolean,
    ): SymbolSearchResult {
        val preferIncomingBase = when {
            incoming.isLocalHolding && !existing.isLocalHolding -> true
            existing.isLocalHolding && !incoming.isLocalHolding -> false
            assetClassPriority(incoming.assetClass) > assetClassPriority(existing.assetClass) -> true
            else -> false
        }
        val primary = if (preferIncomingBase) incoming else existing
        val secondary = if (preferIncomingBase) existing else incoming

        val incomingNonHan = incoming.name.takeIf { it.isNotBlank() && !UsStockNamePolicy.containsHan(it) }
        val primaryNonHan = primary.name.takeIf { it.isNotBlank() && !UsStockNamePolicy.containsHan(it) }
        val incomingEnRich = incoming.nameEn.ifBlank { incomingNonHan.orEmpty() }
            .takeIf { it.isNotBlank() && !UsStockNamePolicy.containsHan(it) }
        val primaryEnRich = primary.nameEn.ifBlank { primaryNonHan.orEmpty() }
            .takeIf { it.isNotBlank() && !UsStockNamePolicy.containsHan(it) }

        val resolvedNameEn = when {
            UsStockNamePolicy.isUsMarket(primary.market) && preferAuthenticEnglishForUs &&
                incomingEnRich != null && !incomingEnRich.equals(primary.symbol, ignoreCase = true) -> incomingEnRich
            UsStockNamePolicy.isUsMarket(primary.market) &&
                primaryEnRich.equals(primary.symbol, ignoreCase = true) &&
                incomingEnRich != null && !incomingEnRich.equals(primary.symbol, ignoreCase = true) -> incomingEnRich
            else -> primary.nameEn.ifBlank { secondary.nameEn }
        }
        val resolvedName = if (UsStockNamePolicy.isUsMarket(primary.market)) {
            val preferredRaw = if (preferAuthenticEnglishForUs && incomingNonHan != null) {
                incomingNonHan
            } else {
                primaryNonHan ?: incomingNonHan ?: secondary.name
            }
            UsStockNamePolicy.resolveCanonicalUsName(
                symbol = primary.symbol,
                nameEn = resolvedNameEn,
                rawName = preferredRaw,
            )
        } else {
            primary.name.ifBlank { secondary.name }
        }

        return primary.copy(
            name = resolvedName,
            nameEn = if (UsStockNamePolicy.isUsMarket(primary.market)) resolvedNameEn.ifBlank { resolvedName } else resolvedNameEn,
            isLocalHolding = existing.isLocalHolding || incoming.isLocalHolding,
            isOnlineResult = primary.isOnlineResult && !existing.isLocalHolding && !incoming.isLocalHolding,
            lastPriceScaled = primary.lastPriceScaled ?: secondary.lastPriceScaled,
            pinyinFull = primary.pinyinFull.ifEmpty { secondary.pinyinFull },
            pinyinInitials = primary.pinyinInitials.ifEmpty { secondary.pinyinInitials },
            themes = (primary.themes + secondary.themes).distinct(),
            topHoldingSymbols = (primary.topHoldingSymbols + secondary.topHoldingSymbols).distinct(),
            searchAliases = (primary.searchAliases + secondary.searchAliases).distinct(),
        )
    }

    private fun queryEastMoneySuggest(query: String): List<SymbolSearchResult> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val url = "${eastMoneySearchBaseUrl.trimEnd('/')}/api/suggest/get?input=$encoded&type=14&count=10"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder().url(url).header("User-Agent", "Mozilla/5.0").get().build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseEastMoneySuggestJson(resp.body?.string().orEmpty())
        }
    }

    private fun queryEastMoneyFundSuggest(query: String): List<SymbolSearchResult> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val url = "${eastMoneyFundSuggestBaseUrl.trimEnd('/')}/FundSearch/api/FundSearchAPI.ashx?m=1&key=$encoded"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder().url(url).header("User-Agent", "Mozilla/5.0").get().build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseEastMoneyFundSuggestJson(resp.body?.string().orEmpty())
        }
    }

    private fun queryTencentSmartbox(query: String): List<SymbolSearchResult> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val url = "${tencentSmartboxBaseUrl.trimEnd('/')}/s3/?v=2&q=$encoded&t=all"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder().url(url).header("User-Agent", "Mozilla/5.0").get().build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            val bytes = resp.body?.bytes() ?: return emptyList()
            val body = runCatching { String(bytes, Charset.forName("GBK")) }
                .getOrElse { String(bytes, Charsets.UTF_8) }
            parseTencentSmartboxPayload(body)
        }
    }

    private fun queryYahooSearch(query: String): List<SymbolSearchResult> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val url = "${yahooSearchBaseUrl.trimEnd('/')}/v1/finance/search?q=$encoded&quotesCount=8&newsCount=0"
        NetworkPolicies.assertOutboundUrl(NetworkPolicyId.MARKET_DATA_POLICY, url, validationOptions)
        val req = Request.Builder().url(url).header("User-Agent", "Mozilla/5.0").get().build()
        return client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            parseYahooSearchJson(resp.body?.string().orEmpty())
        }
    }

    internal fun parseEastMoneySuggestJson(body: String): List<SymbolSearchResult> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val data = root["QuotationCodeTable"]?.jsonObject?.get("Data")?.jsonArray ?: return emptyList()
        val out = mutableListOf<SymbolSearchResult>()
        for (el in data) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val code = obj["Code"]?.jsonPrimitive?.content?.trim().orEmpty()
            val name = obj["Name"]?.jsonPrimitive?.content?.trim().orEmpty()
            if (code.isEmpty() || name.isEmpty()) continue
            val classify = obj["Classify"]?.jsonPrimitive?.content?.trim().orEmpty()
            val typeName = obj["SecurityTypeName"]?.jsonPrimitive?.content?.trim().orEmpty()
            val mktNum = obj["MktNum"]?.jsonPrimitive?.content?.trim().orEmpty()
            val py = obj["PinYin"]?.jsonPrimitive?.content?.trim()?.lowercase(Locale.ROOT).orEmpty()

            if (runCatching { MarketQuoteRedlines.assertNotFuturesOrPerpetual(code) }.isFailure) continue

            val marketAndType: Pair<String, String?> = when {
                classify.equals("Fund", ignoreCase = true) || typeName.contains("基金") -> "CN_OTC_FUND" to "fund"
                typeName.contains("ETF", ignoreCase = true) || typeName.contains("LOF", ignoreCase = true) -> "CN_ETF" to "etf"
                mktNum == "116" || classify.equals("HK", ignoreCase = true) || typeName.contains("港") -> "HK" to "stock"
                mktNum in setOf("105", "106", "107") || classify.equals("UsStock", ignoreCase = true) || typeName.contains("美") -> "US" to "stock"
                mktNum in setOf("0", "1") || classify.equals("AStock", ignoreCase = true) ||
                    typeName.contains("沪A") || typeName.contains("深A") || typeName.contains("京A") || typeName.contains("北") -> {
                    if (code.startsWith("51") || code.startsWith("159") || code.startsWith("588")) {
                        "CN_ETF" to "etf"
                    } else {
                        "CN_A" to "stock"
                    }
                }
                else -> continue
            }

            val id = InstrumentIdentityResolver.resolve(code, marketAndType.first, marketAndType.second)
            val canonicalName = if (UsStockNamePolicy.isUsMarket(id.market)) {
                UsStockNamePolicy.resolveCanonicalUsName(id.standardSymbol, rawName = name)
            } else {
                name
            }
            val aliasList = if (UsStockNamePolicy.isUsMarket(id.market) && name != canonicalName) listOf(name) else emptyList()
            out += SymbolSearchResult(
                symbol = id.standardSymbol,
                name = canonicalName,
                market = id.market,
                exchange = id.exchange,
                assetClass = id.defaultAssetClass,
                currency = id.currency,
                identityKey = id.identityKey,
                pinyinFull = "",
                pinyinInitials = py,
                isLocalHolding = false,
                isOnlineResult = true,
                nameEn = if (UsStockNamePolicy.isUsMarket(id.market)) canonicalName else "",
                searchAliases = aliasList,
            )
        }
        return out
    }

    internal fun parseEastMoneyFundSuggestJson(body: String): List<SymbolSearchResult> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val datas = root["Datas"]?.jsonArray ?: return emptyList()
        val out = mutableListOf<SymbolSearchResult>()
        for (el in datas) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val code = obj["CODE"]?.jsonPrimitive?.content?.trim().orEmpty()
            val name = obj["NAME"]?.jsonPrimitive?.content?.trim().orEmpty()
            if (code.length != 6 || !code.all { it.isDigit() } || name.isEmpty()) continue
            val jp = obj["JP"]?.jsonPrimitive?.content?.trim()?.lowercase(Locale.ROOT).orEmpty()
            val dwjz = obj["FundBaseInfo"]?.jsonObject?.get("DWJZ")?.jsonPrimitive?.doubleOrNull
            val priceScaled = dwjz?.takeIf { it.isFinite() && it > 0.0 }?.let { doubleToPriceScaled(it) }

            val id = InstrumentIdentityResolver.resolve(code, "CN_OTC_FUND")
            out += SymbolSearchResult(
                symbol = id.standardSymbol,
                name = name,
                market = id.market,
                exchange = id.exchange,
                assetClass = id.defaultAssetClass,
                currency = id.currency,
                identityKey = id.identityKey,
                pinyinFull = "",
                pinyinInitials = jp,
                isLocalHolding = false,
                isOnlineResult = true,
                lastPriceScaled = priceScaled,
            )
        }
        return out
    }

    internal fun parseTencentSmartboxPayload(body: String): List<SymbolSearchResult> {
        val start = body.indexOf('"')
        val end = body.lastIndexOf('"')
        if (start < 0 || end <= start) return emptyList()
        val rawInner = unescapeUnicode(body.substring(start + 1, end))
        if (rawInner.isBlank() || rawInner == "N") return emptyList()

        val out = mutableListOf<SymbolSearchResult>()
        for (entry in rawInner.split('^')) {
            val parts = entry.split('~')
            if (parts.size < 4) continue
            val prefix = parts[0].trim().lowercase(Locale.ROOT)
            val rawCode = parts[1].trim()
            val name = parts[2].trim()
            val py = parts[3].trim().lowercase(Locale.ROOT)
            val typeTag = parts.getOrNull(4)?.trim()?.uppercase(Locale.ROOT).orEmpty()
            if (rawCode.isEmpty() || name.isEmpty()) continue

            val (cleanCode, market, assetType) = when (prefix) {
                "sh", "sz", "bj" -> {
                    val isEtf = typeTag.contains("ETF") ||
                        rawCode.startsWith("51") || rawCode.startsWith("159") || rawCode.startsWith("588")
                    Triple(rawCode, if (isEtf) "CN_ETF" else "CN_A", if (isEtf) "etf" else "stock")
                }
                "hk" -> {
                    val isEtf = typeTag.contains("ETF")
                    Triple(rawCode, "HK", if (isEtf) "etf" else "stock")
                }
                "us" -> {
                    // Preserve share-class dot tickers like `BRK.B` while stripping Tencent exchange suffixes (`BRK.B.N` -> `BRK.B`, `AAPL.OQ` -> `AAPL`)
                    val stripped = rawCode.uppercase(Locale.ROOT)
                        .replace(Regex("\\.(OQ|N|AM|P|US)$"), "")
                    val isEtf = typeTag.contains("ETF")
                    Triple(stripped, "US", if (isEtf) "etf" else "stock")
                }
                "jj" -> Triple(rawCode, "CN_OTC_FUND", "fund")
                else -> continue
            }

            if (runCatching { MarketQuoteRedlines.assertNotFuturesOrPerpetual(cleanCode) }.isFailure) continue
            val id = InstrumentIdentityResolver.resolve(cleanCode, market, assetType)
            val canonicalName = if (UsStockNamePolicy.isUsMarket(id.market)) {
                UsStockNamePolicy.resolveCanonicalUsName(id.standardSymbol, rawName = name)
            } else {
                name
            }
            val aliasList = if (UsStockNamePolicy.isUsMarket(id.market) && name != canonicalName) listOf(name) else emptyList()
            out += SymbolSearchResult(
                symbol = id.standardSymbol,
                name = canonicalName,
                market = id.market,
                exchange = id.exchange,
                assetClass = id.defaultAssetClass,
                currency = id.currency,
                identityKey = id.identityKey,
                pinyinFull = "",
                pinyinInitials = py,
                isLocalHolding = false,
                isOnlineResult = true,
                nameEn = if (UsStockNamePolicy.isUsMarket(id.market)) canonicalName else "",
                searchAliases = aliasList,
            )
        }
        return out
    }

    internal fun parseYahooSearchJson(body: String): List<SymbolSearchResult> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val quotes = root["quotes"]?.jsonArray ?: return emptyList()
        val out = mutableListOf<SymbolSearchResult>()
        for (el in quotes) {
            val obj = runCatching { el.jsonObject }.getOrNull() ?: continue
            val rawSym = obj["symbol"]?.jsonPrimitive?.content?.trim().orEmpty()
            val quoteType = obj["quoteType"]?.jsonPrimitive?.content?.trim()?.uppercase(Locale.ROOT).orEmpty()
            val name = obj["shortname"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() }
                ?: obj["longname"]?.jsonPrimitive?.content?.trim()?.takeIf { it.isNotEmpty() }
                ?: rawSym
            if (rawSym.isEmpty()) continue
            if (quoteType in setOf("FUTURE", "FUTURES", "OPTION", "SWAP", "PERPETUAL")) continue
            if (runCatching { MarketQuoteRedlines.assertNotFuturesOrPerpetual(rawSym, quoteType) }.isFailure) continue

            val upper = rawSym.uppercase(Locale.ROOT)
            val assetType = when (quoteType) {
                "ETF" -> "etf"
                "MUTUALFUND" -> "fund"
                "CRYPTOCURRENCY" -> "crypto"
                else -> "stock"
            }
            val market = when {
                upper.endsWith(".HK") -> "HK"
                upper.endsWith(".SS") || upper.endsWith(".SZ") || upper.endsWith(".BJ") -> {
                    if (assetType == "etf") "CN_ETF" else "CN_A"
                }
                upper.endsWith(".T") -> "JP"
                upper.endsWith(".KS") || upper.endsWith(".KQ") -> "KR"
                quoteType == "CRYPTOCURRENCY" || upper.endsWith("-USD") -> "CRYPTO"
                else -> "US"
            }

            val id = InstrumentIdentityResolver.resolve(upper, market, assetType)
            val canonicalName = if (UsStockNamePolicy.isUsMarket(id.market)) {
                UsStockNamePolicy.resolveCanonicalUsName(id.standardSymbol, nameEn = name, rawName = name)
            } else {
                name
            }
            out += SymbolSearchResult(
                symbol = id.standardSymbol,
                name = canonicalName,
                market = id.market,
                exchange = id.exchange,
                assetClass = id.defaultAssetClass,
                currency = id.currency,
                identityKey = id.identityKey,
                pinyinFull = canonicalName.lowercase(Locale.ROOT).filter { it in 'a'..'z' },
                pinyinInitials = "",
                isLocalHolding = false,
                isOnlineResult = true,
                nameEn = canonicalName,
            )
        }
        return out
    }

    private fun buildLocalMergedCatalog(localAssets: List<AssetRecord>): List<SymbolSearchResult> {
        val byKey = linkedMapOf<String, SymbolSearchResult>()
        for (item in CURATED_CATALOG) {
            val key = canonicalDedupeKey(item)
            val existing = byKey[key]
            byKey[key] = if (existing == null) item else mergeTwoSearchResults(existing, item, preferAuthenticEnglishForUs = false)
        }
        for (asset in localAssets) {
            if (asset.archived) continue
            val id = InstrumentIdentityResolver.resolve(
                symbol = asset.symbol,
                market = asset.market,
                assetType = inferAssetTypeFromClass(asset.assetClass),
                currencyOverride = asset.currency,
            )
            val candidate = SymbolSearchResult(
                symbol = id.standardSymbol,
                name = asset.name,
                market = id.market,
                exchange = id.exchange,
                assetClass = asset.assetClass,
                currency = asset.currency,
                identityKey = id.identityKey,
                pinyinFull = asset.name.lowercase(Locale.ROOT).filter { it in 'a'..'z' },
                pinyinInitials = "",
                isLocalHolding = true,
                isOnlineResult = false,
            )
            val key = canonicalDedupeKey(candidate)
            val existing = byKey[key]
            byKey[key] = if (existing != null) {
                mergeTwoSearchResults(
                    existing = existing.copy(isLocalHolding = true),
                    incoming = candidate,
                    preferAuthenticEnglishForUs = false,
                )
            } else {
                candidate
            }
        }
        return byKey.values.toList()
    }

    private fun buildLocalAssetIdentityKeys(localAssets: List<AssetRecord>): Set<String> =
        localAssets
            .asSequence()
            .filter { !it.archived }
            .map { asset ->
                InstrumentIdentityResolver.resolve(
                    symbol = asset.symbol,
                    market = asset.market,
                    assetType = inferAssetTypeFromClass(asset.assetClass),
                    currencyOverride = asset.currency,
                ).identityKey
            }
            .toSet()

    private fun normalizeOnlineResultNaming(item: SymbolSearchResult): SymbolSearchResult {
        if (!UsStockNamePolicy.isUsMarket(item.market)) return item
        val official = UsStockNamePolicy.resolveCanonicalUsName(
            symbol = item.symbol,
            nameEn = item.nameEn,
            rawName = item.name,
        )
        return item.copy(
            name = official,
            nameEn = official,
        )
    }

    private fun scoreMatch(item: SymbolSearchResult, qLower: String, qNormSym: String): Int {
        val symLower = item.symbol.lowercase(Locale.ROOT)
        val normItemSym = FundLookthroughAndOverlapEngine.normalizeSymbolKey(item.symbol, item.market)
        val nameLower = item.name.lowercase(Locale.ROOT)
        val nameEnLower = item.nameEn.lowercase(Locale.ROOT)
        val aliasesLower = item.searchAliases.map { it.lowercase(Locale.ROOT) }
        val pyFull = item.pinyinFull.lowercase(Locale.ROOT)
        val pyInit = item.pinyinInitials.lowercase(Locale.ROOT)

        return when {
            symLower == qLower || (qNormSym.isNotEmpty() && normItemSym == qNormSym) -> 100
            symLower.startsWith(qLower) -> 90
            nameLower == qLower || (nameEnLower.isNotEmpty() && nameEnLower == qLower) || aliasesLower.any { it == qLower } -> 88
            pyInit.isNotEmpty() && pyInit == qLower -> 85
            pyFull.isNotEmpty() && pyFull == qLower -> 82
            nameLower.startsWith(qLower) || (nameEnLower.isNotEmpty() && nameEnLower.startsWith(qLower)) || aliasesLower.any { it.startsWith(qLower) } -> 78
            pyInit.isNotEmpty() && pyInit.startsWith(qLower) -> 75
            pyFull.isNotEmpty() && pyFull.startsWith(qLower) -> 72
            nameLower.contains(qLower) || (nameEnLower.isNotEmpty() && nameEnLower.contains(qLower)) || aliasesLower.any { it.contains(qLower) } -> 65
            symLower.contains(qLower) -> 60
            pyInit.isNotEmpty() && pyInit.contains(qLower) -> 55
            pyFull.isNotEmpty() && pyFull.contains(qLower) -> 50
            item.themes.any { it.contains(qLower) } -> 40
            else -> 0
        }
    }

    private fun inferAssetTypeFromClass(assetClass: String): String = when (assetClass.lowercase(Locale.ROOT)) {
        "etf" -> "etf"
        "mutual_fund" -> "fund"
        "gold" -> "gold"
        "crypto" -> "crypto"
        "cash", "fixed_income" -> "cash"
        else -> "stock"
    }

    private fun doubleToPriceScaled(v: Double): Long? {
        val formatted = String.format(Locale.US, "%.6f", v)
        return (MoneyMath.parseScaledPrice(formatted) as? MoneyParseResult.Ok)?.value
    }

    private fun unescapeUnicode(raw: String): String {
        if (!raw.contains("\\u")) return raw
        val sb = StringBuilder(raw.length)
        var i = 0
        while (i < raw.length) {
            if (i + 5 < raw.length && raw[i] == '\\' && raw[i + 1] == 'u') {
                val hex = raw.substring(i + 2, i + 6)
                val code = hex.toIntOrNull(16)
                if (code != null) {
                    sb.append(code.toChar())
                    i += 6
                    continue
                }
            }
            sb.append(raw[i])
            i += 1
        }
        return sb.toString()
    }

    companion object {
        const val DEFAULT_EASTMONEY_SEARCH_BASE_URL = "https://searchapi.eastmoney.com"
        const val DEFAULT_EASTMONEY_FUND_SUGGEST_BASE_URL = "https://fundsuggest.eastmoney.com"
        const val DEFAULT_TENCENT_SMARTBOX_BASE_URL = "https://smartbox.gtimg.cn"
        const val DEFAULT_YAHOO_SEARCH_BASE_URL = "https://query1.finance.yahoo.com"

        val SUPPORTED_FUND_THEMES: List<String> = listOf(
            "nasdaq100",
            "sp500",
            "tech",
            "global",
            "dividend",
            "gold",
            "china_core",
        )

        private val FUND_ASSET_CLASSES = setOf("etf", "mutual_fund")

        fun normalizeThemeKey(raw: String): String? {
            val k = raw.trim().lowercase(Locale.ROOT)
            return when {
                k == "nasdaq100" || k.contains("nasdaq") || k.contains("纳指") || k.contains("纳斯达克") -> "nasdaq100"
                k == "sp500" || k.contains("s&p") || k.contains("标普") -> "sp500"
                k == "tech" || k.contains("科技") || k.contains("芯片") || k.contains("ai") || k.contains("互联网") -> "tech"
                k == "global" || k.contains("全球") || k.contains("qdii") || k.contains("海外") -> "global"
                k == "dividend" || k.contains("红利") || k.contains("高股息") || k.contains("低波") -> "dividend"
                k == "gold" || k.contains("黄金") || k.contains("贵金属") -> "gold"
                k == "china_core" || k.contains("核心") || k.contains("沪深300") || k.contains("宽基") || k.contains("中国") -> "china_core"
                else -> null
            }
        }

        private fun catalogEntry(
            symbol: String,
            name: String,
            market: String,
            pinyinFull: String,
            pinyinInitials: String,
            assetType: String? = null,
            themes: List<String> = emptyList(),
            topHoldingSymbols: List<String> = emptyList(),
            nameEn: String = "",
            searchAliases: List<String> = emptyList(),
        ): SymbolSearchResult {
            val id = InstrumentIdentityResolver.resolve(symbol, market, assetType)
            val effectiveName = if (UsStockNamePolicy.isUsMarket(id.market)) {
                UsStockNamePolicy.resolveCanonicalUsName(id.standardSymbol, nameEn = nameEn.ifBlank { name }, rawName = name)
            } else {
                name
            }
            val effectiveNameEn = if (UsStockNamePolicy.isUsMarket(id.market)) {
                effectiveName
            } else {
                nameEn.ifBlank { effectiveName }
            }
            return SymbolSearchResult(
                symbol = id.standardSymbol,
                name = effectiveName,
                market = id.market,
                exchange = id.exchange,
                assetClass = id.defaultAssetClass,
                currency = id.currency,
                identityKey = id.identityKey,
                pinyinFull = pinyinFull.lowercase(Locale.ROOT),
                pinyinInitials = pinyinInitials.lowercase(Locale.ROOT),
                themes = themes,
                topHoldingSymbols = topHoldingSymbols,
                isLocalHolding = false,
                isOnlineResult = false,
                nameEn = effectiveNameEn,
                searchAliases = searchAliases,
            )
        }

        /**
         * Curated 75-instrument offline catalog spanning CN A-shares, BSE `920xxx`, HK, US, JP, KR,
         * CN/HK/US ETFs, CN OTC & QDII funds, Gold, and Crypto spot.
         * Rule #2: ALL `market == "US"` entries use authentic official English names (0 Han);
         * Chinese/pinyin terms live ONLY in `searchAliases`/`pinyinFull`/`pinyinInitials`.
         */
        val CURATED_CATALOG: List<SymbolSearchResult> = listOf(
            // --- China A-Shares (SH / SZ) ---
            catalogEntry("600519", "贵州茅台", "CN_A", "guizhoumaotai", "gzmt", nameEn = "Kweichow Moutai"),
            catalogEntry("300750", "宁德时代", "CN_A", "ningdeshidai", "ndsd", nameEn = "CATL"),
            catalogEntry("002594", "比亚迪", "CN_A", "biyadi", "byd", nameEn = "BYD Co."),
            catalogEntry("601318", "中国平安", "CN_A", "zhongguopingan", "zgpa", nameEn = "Ping An Insurance"),
            catalogEntry("600036", "招商银行", "CN_A", "zhaoshangyinhang", "zsyh", nameEn = "China Merchants Bank"),
            catalogEntry("000858", "五粮液", "CN_A", "wuliangye", "wly", nameEn = "Wuliangye Yibin"),
            catalogEntry("600900", "长江电力", "CN_A", "changjiangdianli", "cjdl", nameEn = "China Yangtze Power"),
            catalogEntry("601899", "紫金矿业", "CN_A", "zijinkuangye", "zjky", nameEn = "Zijin Mining"),
            catalogEntry("000333", "美的集团", "CN_A", "meidijituan", "mdjt", nameEn = "Midea Group"),
            catalogEntry("600276", "恒瑞医药", "CN_A", "hengruiyiyao", "hryy", nameEn = "Hengrui Pharmaceuticals"),
            catalogEntry("601398", "工商银行", "CN_A", "gongshangyinhang", "gsyh", nameEn = "ICBC"),
            catalogEntry("688981", "中芯国际", "CN_A", "zhongxinguoji", "zxgj", nameEn = "SMIC"),
            catalogEntry("300059", "东方财富", "CN_A", "dongfangcaifu", "dfcf", nameEn = "East Money Information"),
            catalogEntry("002475", "立讯精密", "CN_A", "lixunjingmi", "lxjm", nameEn = "Luxshare Precision"),
            catalogEntry("601138", "工业富联", "CN_A", "gongyefulian", "gyfl", nameEn = "Foxconn Industrial Internet"),
            // --- Beijing Stock Exchange (BSE 920xxx -> BJ) ---
            catalogEntry("920001", "纬达光电", "CN_A", "weidaguangdian", "wdgd", nameEn = "Weida Optoelectronics"),
            catalogEntry("920002", "万达轴承", "CN_A", "wandazhoucheng", "wdzc", nameEn = "Wanda Bearing"),
            catalogEntry("920008", "成电光信", "CN_A", "chengdianguangxin", "cdgx", nameEn = "Chengdian Guangxin"),
            catalogEntry("920019", "铜冠矿建", "CN_A", "tongguankuangjian", "tgkj", nameEn = "Tongguan Mine Construction"),
            // --- Hong Kong Stocks (HKEX) ---
            catalogEntry("00700", "腾讯控股", "HK", "tengxunkonggu", "txkg", nameEn = "Tencent Holdings"),
            catalogEntry("09988", "阿里巴巴-W", "HK", "alibaba", "albb", nameEn = "Alibaba Group (HK)"),
            catalogEntry("03690", "美团-W", "HK", "meituan", "mt", nameEn = "Meituan"),
            catalogEntry("01810", "小米集团-W", "HK", "xiaomijituan", "xmjt", nameEn = "Xiaomi Corp."),
            catalogEntry("09618", "京东集团-SW", "HK", "jingdongjituan", "jdjt", nameEn = "JD.com (HK)"),
            catalogEntry("09999", "网易-S", "HK", "wangyi", "wy", nameEn = "NetEase (HK)"),
            catalogEntry("00941", "中国移动", "HK", "zhongguoyidong", "zgyd", nameEn = "China Mobile"),
            catalogEntry("00883", "中国海洋石油", "HK", "zhongguohaiyangshiyou", "zghysy", nameEn = "CNOOC Ltd."),
            catalogEntry("00981", "中芯国际(港)", "HK", "zhongxinguoji", "zxgj", nameEn = "SMIC (HK)"),
            catalogEntry("01211", "比亚迪股份", "HK", "biyadigufen", "bydgf", nameEn = "BYD Co. (HK)"),
            catalogEntry("00388", "香港交易所", "HK", "xianggangjiaoyisuo", "xgjys", nameEn = "HKEX"),
            // --- US Megacaps (Rule #2: Authentic Official English Names ONLY; Chinese/pinyin in searchAliases) ---
            catalogEntry("NVDA", "NVIDIA Corp.", "US", "yingweidanvidia", "ywd", nameEn = "NVIDIA Corp.", searchAliases = listOf("英伟达", "NVIDIA")),
            catalogEntry("AAPL", "Apple Inc.", "US", "pingguoapple", "pg", nameEn = "Apple Inc.", searchAliases = listOf("苹果", "Apple")),
            catalogEntry("MSFT", "Microsoft Corp.", "US", "weiruanmicrosoft", "wr", nameEn = "Microsoft Corp.", searchAliases = listOf("微软", "Microsoft")),
            catalogEntry("AMZN", "Amazon.com Inc.", "US", "yamaxunamazon", "ymx", nameEn = "Amazon.com Inc.", searchAliases = listOf("亚马逊", "Amazon")),
            catalogEntry("GOOGL", "Alphabet Inc.", "US", "gugealphabet", "gg", nameEn = "Alphabet Inc.", searchAliases = listOf("谷歌", "Google", "Alphabet")),
            catalogEntry("META", "Meta Platforms", "US", "metaplatforms", "meta", nameEn = "Meta Platforms", searchAliases = listOf("脸书", "Meta")),
            catalogEntry("TSLA", "Tesla Inc.", "US", "tesilatesla", "tsl", nameEn = "Tesla Inc.", searchAliases = listOf("特斯拉", "Tesla")),
            catalogEntry("AVGO", "Broadcom Inc.", "US", "botongbroadcom", "bt", nameEn = "Broadcom Inc.", searchAliases = listOf("博通", "Broadcom")),
            catalogEntry("TSM", "Taiwan Semiconductor (TSM)", "US", "taijidiantsmc", "tjd", nameEn = "Taiwan Semiconductor (TSM)", searchAliases = listOf("台积电", "TSMC")),
            catalogEntry("BRK.B", "Berkshire Hathaway B", "US", "bokexierberkshire", "bkxe", nameEn = "Berkshire Hathaway B", searchAliases = listOf("伯克希尔", "巴菲特", "Berkshire")),
            catalogEntry("LLY", "Eli Lilly", "US", "lilaielililly", "ll", nameEn = "Eli Lilly", searchAliases = listOf("礼来")),
            catalogEntry("AMD", "Advanced Micro Devices", "US", "chaoweibandaotiamd", "cwbdt", nameEn = "Advanced Micro Devices", searchAliases = listOf("超威半导体", "AMD")),
            catalogEntry("COST", "Costco Wholesale", "US", "kaishikecostco", "ksk", nameEn = "Costco Wholesale", searchAliases = listOf("开市客", "好市多", "Costco")),
            catalogEntry("NFLX", "Netflix Inc.", "US", "naifeinetflix", "nf", nameEn = "Netflix Inc.", searchAliases = listOf("奈飞", "网飞", "Netflix")),
            catalogEntry("ORCL", "Oracle Corp.", "US", "jiaguwenoracle", "jgw", nameEn = "Oracle Corp.", searchAliases = listOf("甲骨文", "Oracle")),
            catalogEntry("JPM", "JPMorgan Chase", "US", "mogendatongjpm", "mgdt", nameEn = "JPMorgan Chase", searchAliases = listOf("摩根大通", "JPMorgan")),
            // --- Japan & Korea Stocks/ETFs ---
            catalogEntry("7203", "丰田汽车", "JP", "fengtianqichetoyota", "ftqc", nameEn = "Toyota Motor Corp.", searchAliases = listOf("Toyota")),
            catalogEntry("6758", "索尼集团", "JP", "suonisony", "sn", nameEn = "Sony Group Corp.", searchAliases = listOf("Sony")),
            catalogEntry("1306", "东证指数ETF", "JP", "topixdongzhengetf", "dzetf", assetType = "etf", themes = listOf("global"), nameEn = "NEXT FUNDS TOPIX ETF", searchAliases = listOf("TOPIX")),
            catalogEntry("005930", "三星电子", "KR", "sanxingdianzisamsung", "sxdz", nameEn = "Samsung Electronics", searchAliases = listOf("Samsung")),
            catalogEntry("000660", "SK海力士", "KR", "skhailishi", "skhls", nameEn = "SK Hynix Inc.", searchAliases = listOf("SK Hynix")),
            catalogEntry("069500", "韩国KODEX 200 ETF", "KR", "kodex200etf", "kodex", assetType = "etf", themes = listOf("global"), nameEn = "KODEX 200 ETF"),
            // --- China On-Exchange ETFs ---
            catalogEntry(
                "510300", "华泰柏瑞沪深300ETF", "CN_ETF", "huataibairuihushen300etf", "hs300etf",
                themes = listOf("china_core"),
                topHoldingSymbols = listOf("600519", "300750", "601318", "600036", "600900", "002594", "000333", "601899"),
                nameEn = "Huatai-PineBridge CSI 300 ETF",
            ),
            catalogEntry(
                "510500", "南方中证500ETF", "CN_ETF", "nanfangzhongzheng500etf", "zz500etf",
                themes = listOf("china_core"),
                topHoldingSymbols = listOf("601899", "688981"),
                nameEn = "China Southern CSI 500 ETF",
            ),
            catalogEntry(
                "159915", "易方达创业板ETF", "CN_ETF", "yifangdachuangyebanetf", "cybetf",
                themes = listOf("china_core", "tech"),
                topHoldingSymbols = listOf("300750", "300059"),
                nameEn = "E Fund ChiNext ETF",
            ),
            catalogEntry(
                "588000", "华夏科创50ETF", "CN_ETF", "huaxiakechuang50etf", "kc50etf",
                themes = listOf("tech", "china_core"),
                topHoldingSymbols = listOf("688981"),
                nameEn = "ChinaAMC STAR 50 ETF",
            ),
            catalogEntry(
                "510880", "华泰柏瑞红利ETF", "CN_ETF", "huataibairuihonglietf", "hletf",
                themes = listOf("dividend", "china_core"),
                topHoldingSymbols = listOf("601398", "600900", "600036", "00941"),
                nameEn = "Huatai-PineBridge Dividend ETF",
            ),
            catalogEntry(
                "512890", "华泰柏瑞红利低波ETF", "CN_ETF", "huataibairuihonglidiboetf", "hldbetf",
                themes = listOf("dividend", "china_core"),
                topHoldingSymbols = listOf("601398", "600900", "600036"),
                nameEn = "Huatai-PineBridge Low-Vol Dividend ETF",
            ),
            catalogEntry(
                "518880", "华安黄金ETF", "CN_ETF", "huaanhuangjinetf", "hjetf",
                themes = listOf("gold"),
                topHoldingSymbols = listOf("AU99.99"),
                nameEn = "HuaAn Gold ETF",
            ),
            catalogEntry(
                "513100", "国泰纳斯达克100ETF", "CN_ETF", "guotainasidake100etf", "nsdketf",
                themes = listOf("nasdaq100", "tech", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "AVGO", "META", "GOOGL", "TSLA", "COST", "NFLX"),
                nameEn = "Guotai Nasdaq-100 ETF",
            ),
            catalogEntry(
                "513500", "博时标普500ETF", "CN_ETF", "boshibiaopu500etf", "bp500etf",
                themes = listOf("sp500", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "META", "GOOGL", "BRK.B", "AVGO", "TSLA", "LLY"),
                nameEn = "Bosera S&P 500 ETF",
            ),
            catalogEntry(
                "513180", "华夏恒生科技指数ETF", "CN_ETF", "huaxiahengshengkejizhishuetf", "hskjetf",
                themes = listOf("tech", "china_core"),
                topHoldingSymbols = listOf("00700", "09988", "03690", "01810", "09618", "09999", "00981"),
                nameEn = "ChinaAMC Hang Seng Tech ETF",
            ),
            catalogEntry(
                "513050", "易方达中概互联网ETF", "CN_ETF", "yifangdazhonggaihlwetf", "zghlwetf",
                themes = listOf("tech", "china_core", "global"),
                topHoldingSymbols = listOf("00700", "09988", "03690", "09618", "09999"),
                nameEn = "E Fund CSI Overseas China Internet ETF",
            ),
            catalogEntry(
                "513520", "华夏野村日经225ETF", "CN_ETF", "huaxiayecunrijing225etf", "rj225etf",
                themes = listOf("global"),
                topHoldingSymbols = listOf("7203", "6758"),
                nameEn = "ChinaAMC Nomura Nikkei 225 ETF",
            ),
            // --- HK & US ETFs ---
            catalogEntry(
                "02800", "盈富基金", "HK", "yingfujijin", "yfjj",
                assetType = "etf",
                themes = listOf("china_core", "dividend"),
                topHoldingSymbols = listOf("00700", "09988", "03690", "00941", "00388"),
                nameEn = "Tracker Fund of Hong Kong",
            ),
            catalogEntry(
                "03033", "南方恒生科技ETF", "HK", "nanfanghengshengkejietf", "nfhskj",
                assetType = "etf",
                themes = listOf("tech", "china_core"),
                topHoldingSymbols = listOf("00700", "09988", "03690", "01810", "09618"),
                nameEn = "CSOP Hang Seng Tech ETF",
            ),
            catalogEntry(
                "QQQ", "Invesco QQQ Trust", "US", "invescoqqqnasdaq100", "qqq",
                assetType = "etf",
                themes = listOf("nasdaq100", "tech", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "AVGO", "META", "GOOGL", "TSLA", "COST", "NFLX"),
                nameEn = "Invesco QQQ Trust",
                searchAliases = listOf("纳指100", "纳斯达克100", "景顺QQQ"),
            ),
            catalogEntry(
                "VOO", "Vanguard S&P 500 ETF", "US", "vanguardsp500etf", "voo",
                assetType = "etf",
                themes = listOf("sp500", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "META", "GOOGL", "BRK.B", "AVGO", "TSLA", "LLY"),
                nameEn = "Vanguard S&P 500 ETF",
                searchAliases = listOf("标普500", "先锋标普500"),
            ),
            catalogEntry(
                "SPY", "SPDR S&P 500 ETF Trust", "US", "spdrsp500etf", "spy",
                assetType = "etf",
                themes = listOf("sp500", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "META", "GOOGL", "BRK.B", "AVGO", "TSLA", "LLY"),
                nameEn = "SPDR S&P 500 ETF Trust",
                searchAliases = listOf("标普500", "道富标普500"),
            ),
            catalogEntry(
                "SCHD", "Schwab US Dividend Equity ETF", "US", "schwabdividendetf", "schd",
                assetType = "etf",
                themes = listOf("dividend", "global"),
                topHoldingSymbols = listOf("AVGO", "LLY"),
                nameEn = "Schwab US Dividend Equity ETF",
                searchAliases = listOf("嘉信红利", "美股红利ETF"),
            ),
            catalogEntry(
                "GLD", "SPDR Gold Shares", "US", "spdrgoldshares", "gld",
                assetType = "etf",
                themes = listOf("gold", "global"),
                topHoldingSymbols = listOf("XAU"),
                nameEn = "SPDR Gold Shares",
                searchAliases = listOf("黄金ETF", "道富黄金"),
            ),
            catalogEntry(
                "TLT", "iShares 20+ Year Treasury ETF", "US", "isharestreasurybondetf", "tlt",
                assetType = "etf",
                themes = listOf("global"),
                nameEn = "iShares 20+ Year Treasury ETF",
                searchAliases = listOf("美国长期国债", "美债ETF"),
            ),
            // --- CN OTC & QDII Mutual Funds ---
            catalogEntry(
                "016532", "嘉实纳斯达克100ETF联接(QDII)A", "CN_OTC_FUND", "jiashinasidake100etflianjie", "jsnsdk",
                themes = listOf("nasdaq100", "tech", "global"),
                topHoldingSymbols = listOf("513100", "AAPL", "NVDA", "MSFT", "AMZN", "AVGO", "META", "GOOGL", "TSLA"),
                nameEn = "Harvest Nasdaq-100 ETF Feeder (QDII) A",
            ),
            catalogEntry(
                "270042", "广发纳斯达克100ETF联接(QDII)A", "CN_OTC_FUND", "guangfanasidake100etflianjie", "gfnsdk",
                themes = listOf("nasdaq100", "tech", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "AVGO", "META", "GOOGL", "TSLA"),
                nameEn = "GF Nasdaq-100 ETF Feeder (QDII) A",
            ),
            catalogEntry(
                "040046", "华安纳斯达克100ETF联接(QDII)A", "CN_OTC_FUND", "huaannasidake100etflianjie", "hansdk",
                themes = listOf("nasdaq100", "tech", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AMZN", "AVGO", "META", "GOOGL"),
                nameEn = "HuaAn Nasdaq-100 ETF Feeder (QDII) A",
            ),
            catalogEntry(
                "050025", "博时标普500ETF联接(QDII)A", "CN_OTC_FUND", "boshibiaopu500etflianjie", "bsbp",
                themes = listOf("sp500", "global"),
                topHoldingSymbols = listOf("513500", "AAPL", "NVDA", "MSFT", "AMZN", "META", "GOOGL", "BRK.B", "LLY"),
                nameEn = "Bosera S&P 500 ETF Feeder (QDII) A",
            ),
            catalogEntry(
                "017091", "景顺长城纳斯达克科技ETF联接(QDII)A", "CN_OTC_FUND", "jingshunchangchengnasidakekeji", "jscckj",
                themes = listOf("nasdaq100", "tech", "global"),
                topHoldingSymbols = listOf("NVDA", "AAPL", "MSFT", "AVGO", "META", "GOOGL", "AMD"),
                nameEn = "Invesco Great Wall Nasdaq Tech Feeder (QDII) A",
            ),
            catalogEntry(
                "161128", "易方达标普信息科技指数(QDII-LOF)A", "CN_OTC_FUND", "yifangdabiaopuxinxikeji", "yfdbpkj",
                themes = listOf("sp500", "tech", "global"),
                topHoldingSymbols = listOf("AAPL", "NVDA", "MSFT", "AVGO", "AMD"),
                nameEn = "E Fund S&P Info Tech Index (QDII-LOF) A",
            ),
            catalogEntry(
                "110011", "易方达蓝筹精选混合", "CN_OTC_FUND", "yifangdalanchoujingxuan", "yfdlc",
                themes = listOf("china_core"),
                topHoldingSymbols = listOf("00700", "600519", "000858", "00883", "09988"),
                nameEn = "E Fund Blue Chip Select Mixed",
            ),
            catalogEntry(
                "110020", "易方达沪深300ETF联接A", "CN_OTC_FUND", "yifangdahushen300etflianjie", "yfdhs300",
                themes = listOf("china_core"),
                topHoldingSymbols = listOf("600519", "300750", "601318", "600036", "600900", "002594"),
                nameEn = "E Fund CSI 300 ETF Feeder A",
            ),
            catalogEntry(
                "000216", "华安黄金易ETF联接A", "CN_OTC_FUND", "huaanhuangjinyietflianjie", "hahjy",
                themes = listOf("gold"),
                topHoldingSymbols = listOf("518880", "AU99.99"),
                nameEn = "HuaAn Gold Easy ETF Feeder A",
            ),
            catalogEntry(
                "007466", "华泰柏瑞中证红利低波ETF联接A", "CN_OTC_FUND", "huataibairuihonglidiboetflianjie", "htbrhldb",
                themes = listOf("dividend", "china_core"),
                topHoldingSymbols = listOf("512890", "601398", "600900", "600036", "00941"),
                nameEn = "Huatai-PineBridge Low-Vol Dividend Feeder A",
            ),
            catalogEntry(
                "012348", "天弘恒生科技指数(QDII)A", "CN_OTC_FUND", "tianhonghengshengkeji", "thhskj",
                themes = listOf("tech", "china_core", "global"),
                topHoldingSymbols = listOf("00700", "09988", "03690", "01810", "09618", "09999"),
                nameEn = "TianHong Hang Seng Tech Index (QDII) A",
            ),
            catalogEntry(
                "016452", "南方全球精选配置股票(QDII)", "CN_OTC_FUND", "nanfangquanqiujingxuan", "nfqqjx",
                themes = listOf("global", "dividend"),
                topHoldingSymbols = listOf("MSFT", "AAPL", "NVDA", "00700", "7203"),
                nameEn = "China Southern Global Select Equity (QDII)",
            ),
            // --- Gold & Crypto Spot ---
            catalogEntry("AU99.99", "上海金现货", "GOLD_CN", "shanghaijinxianhuo", "shj", nameEn = "Shanghai Gold Spot AU99.99"),
            catalogEntry("XAU", "国际现货黄金", "GOLD_INTL", "guojixianhuohuangjin", "gjhj", nameEn = "Spot Gold XAU/USD"),
            catalogEntry("BTC", "比特币", "CRYPTO", "bitebibitcoin", "btb", nameEn = "Bitcoin", searchAliases = listOf("Bitcoin")),
            catalogEntry("ETH", "以太坊", "CRYPTO", "yitaifangethereum", "ytf", nameEn = "Ethereum", searchAliases = listOf("Ethereum")),
        )
    }
}
