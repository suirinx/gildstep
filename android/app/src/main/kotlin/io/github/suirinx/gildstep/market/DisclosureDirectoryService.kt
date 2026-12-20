package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.StringReader
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.zip.Inflater
import java.util.zip.ZipInputStream
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import org.xml.sax.InputSource

enum class InstitutionStyle(val key: String, val labelZh: String, val labelEn: String) {
    LONG_TERM_VALUE("long_term_value", "长期价值", "Long-Term Value"),
    GROWTH("growth", "成长投资", "Growth"),
    MACRO_MULTI_STRATEGY("macro_multi_strategy", "宏观多策略", "Macro & Multi"),
    QUANT_OTHER("quant_other", "量化及其他", "Quant & Other"),
}

@Serializable
data class Flagship13FInstitution(
    val cik: String, // 10-digit zero-padded SEC CIK
    val nameZh: String,
    val nameEn: String,
    val managerZh: String,
    val managerEn: String,
    val style: String, // InstitutionStyle.key
    val bioZh: String,
    val bioEn: String,
    val isCustom: Boolean = false,
) {
    val secBrowseUrl: String
        get() = "https://www.sec.gov/edgar/browse/?CIK=${cik.padStart(10, '0')}"
}

data class Sec13FHoldingLine(
    val issuerName: String,
    val cusip: String,
    val valueThousandsUsd: Long,
    val shares: Long,
    val weightBps: Int,
    val prevShares: Long? = null,
    val prevWeightBps: Int? = null,
    val shareChangePctX100: Int? = null, // Separate share-count % change (e.g. +1520 = +15.20%)
    val weightDeltaBps: Int? = null, // Separate portfolio weight ppt change in bps (e.g. +120 = +1.20 个百分点)
    val actionTag: String = "UNCHANGED", // "NEW" | "INCREASED" | "DECREASED" | "EXITED" | "UNCHANGED" | "UNCOMPARABLE"
)

data class Sec13FQuarterlyDetail(
    val institution: Flagship13FInstitution,
    val latestFilingDate: String?,
    val latestReportPeriod: String?,
    val priorReportPeriod: String?,
    val totalValueThousandsUsd: Long,
    val newCount: Int,
    val increasedCount: Int,
    val decreasedCount: Int,
    val exitedCount: Int,
    val unchangedCount: Int = 0,
    val largestAdd: Sec13FHoldingLine?,
    val largestCut: Sec13FHoldingLine?,
    val holdings: List<Sec13FHoldingLine>,
    val dataQuality: DataQuality,
    val comparisonAvailable: Boolean = true,
    val errorNoteZh: String? = null,
    val errorNoteEn: String? = null,
    val filingUrl: String? = null,
)

@Serializable
data class Form4TradeRecord(
    val id: String,
    val txDateIso: String,
    val filingDateIso: String,
    val actionCode: String, // "P" Buy | "S" Sell | "A" Grant | "M" Exercise | "G" Gift | "F" Tax
    val shares: Long?,
    val priceUsd: Double?,
    val postTradeShares: Long?,
    val noteZh: String,
    val noteEn: String,
    val filingUrl: String,
    val reportingOwnerName: String = "",
    val officerTitle: String = "",
    val securityTitle: String = "",
)

@Serializable
data class Form4ExecutiveGroup(
    val personId: String,
    val personName: String,
    val companySymbol: String,
    val companyName: String,
    val roleTitle: String,
    val tradeCount: Int,
    val latestActionCode: String, // "P" Buy | "S" Sell | "A" Grant | "M" Exercise
    val latestDateIso: String,
    val summaryZh: String,
    val summaryEn: String,
    val secUrl: String,
    val cik: String = "",
    val trades: List<Form4TradeRecord> = emptyList(),
    val latestPostTradeShares: Long? = null,
    val isHeldCompany: Boolean = false,
)

@Serializable
data class HouseClerkFilingRef(
    val docId: String,
    val memberName: String,
    val stateDst: String,
    val filingType: String, // "P" Periodic Transaction Report | "A" Annual/Amendment
    val year: Int,
    val filingDateIso: String,
    val pdfUrl: String,
)

@Serializable
data class HouseMemberPtrDirectoryItem(
    val memberKey: String,
    val memberName: String,
    val stateDst: String,
    val filingCount: Int,
    val latestFilingDateIso: String,
    val filings: List<HouseClerkFilingRef>,
    val isFeatured: Boolean = false,
)

data class PtrPdfParseResult(
    val docId: String,
    val pdfUrl: String,
    val trades: List<PtrPoliticianTrade>,
    val activeDisclosedTickers: List<String>,
    val isScannedPdf: Boolean,
    val rawExtractedPreview: String = "",
    val ocrAttempted: Boolean = false,
    val ocrEngineUsed: Boolean = false,
    val ocrErrorDetail: String? = null,
    val pagesScanned: Int = 0,
    val totalPages: Int = 0,
    val succeededPages: Int = 0,
    val failedPages: Int = 0,
    val truncated: Boolean = false,
    val ocrStatus: String = "", // "" | "SUCCESS" | "PARTIAL_SUCCESS" | "FAILED" | "EMPTY"
) {
    val isPartialOcr: Boolean
        get() = ocrStatus == "PARTIAL_SUCCESS" || truncated || (failedPages > 0 && succeededPages > 0)
}

@Serializable
data class PtrPoliticianTrade(
    val id: String,
    val personName: String,
    val chamber: String, // "House" | "Senate"
    val districtOrState: String,
    val party: String,
    val ticker: String,
    val txType: String, // "Purchase" | "Sale"
    val amountRangeRaw: String, // Raw disclosed band e.g. "$15,001 - $50,000"
    val txDateIso: String,
    val officialUrl: String,
    val needsManualReview: Boolean = false,
)

data class PtrImportResult(
    val imported: List<PtrPoliticianTrade>,
    val rejectedRowCount: Int,
)

/**
 * Round 6 Batch 5:
 * **Canonical 22-Institution 13F Directory + XXE-Safe Live SEC EDGAR 13F-HR Parser + Form 4 & Strict PTR Importer**.
 *
 * - EXACT 22 live-verified active SEC 13F-HR institutions matching Desktop 100% (`canonical_22_13f.json`)!
 * - Skips `13F-NT` notice filings strictly.
 * - R6-12: If prior quarter is missing or fails to load -> `comparisonAvailable = false` (`UNCOMPARABLE`), NEVER marks all holdings `NEW`!
 * - R6-13: If current quarter fails to parse -> returns `UNAVAILABLE`, NEVER marks all holdings `EXITED`!
 * - R6-14: Keeps share-count action (`NEW/INCREASED/UNCHANGED/DECREASED/EXITED`) strictly independent of portfolio weight change (`ppt`)!
 * - Strict PTR import REJECTS incomplete rows missing ticker, amount range, or date (NEVER fabricates default values!).
 */
class DisclosureDirectoryService(
    private val httpClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_INTEL_POLICY, 10_000L, 12_000L),
    private val secDataBaseUrl: String = "https://data.sec.gov",
    private val secArchiveBaseUrl: String = "https://www.sec.gov",
    private val houseClerkBaseUrl: String = "https://disclosures-clerk.house.gov",
    private val allowLoopbackForTest: Boolean = false,
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    fun flagship22Institutions(customInstitutions: List<Flagship13FInstitution> = emptyList()): List<Flagship13FInstitution> {
        val seen = linkedMapOf<String, Flagship13FInstitution>()
        (FLAGSHIP_22_13F + customInstitutions).forEach { inst ->
            val key = inst.cik.trim().padStart(10, '0')
            seen[key] = inst.copy(cik = key)
        }
        return seen.values.toList()
    }

    suspend fun fetch13FQuarterlyDetail(
        institution: Flagship13FInstitution,
        allowOnline: Boolean = true,
    ): Sec13FQuarterlyDetail = withContext(Dispatchers.IO) {
        if (!allowOnline) {
            return@withContext unavailable13F(
                institution,
                "当前处于离线模式，暂无法获取 SEC 公开 13F 季报。",
                "Offline mode; unable to fetch live SEC EDGAR 13F-HR filings.",
            )
        }
        val cik10 = institution.cik.trim().padStart(10, '0')
        val subUrl = "$secDataBaseUrl/submissions/CIK$cik10.json"
        val subRaw = runCatching { fetchSecText(subUrl) }.getOrElse { err ->
            return@withContext unavailable13F(
                institution,
                YahooQuoteNormalizer.friendlyMarketError(err, isZh = true),
                YahooQuoteNormalizer.friendlyMarketError(err, isZh = false),
            )
        }

        val filings = runCatching { extract13FHRFilingsFromSubmissions(subRaw) }.getOrDefault(emptyList())
        if (filings.isEmpty()) {
            return@withContext unavailable13F(
                institution,
                "暂未在该机构公开记录中找到 13F-HR 持仓季报（已自动过滤 13F-NT 通知表）。",
                "No 13F-HR holdings filings found for CIK $cik10 (13F-NT notices skipped).",
            )
        }

        val latest = filings.first()
        val prior = filings.getOrNull(1)
        val cikNoPad = cik10.trimStart('0').ifEmpty { "0" }
        val latestAccCompact = latest.accessionNo.replace("-", "")
        val filingIndexUrl = "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$latestAccCompact/${latest.accessionNo}-index.htm"

        // R6-13: Current quarter failure MUST return UNAVAILABLE — NEVER report everything as EXITED!
        val latestRows = runCatching { fetchInfoTableRows(cik10, latest.accessionNo) }.getOrNull()
        if (latestRows.isNullOrEmpty()) {
            return@withContext unavailable13F(
                institution,
                "已定位到 ${latest.reportDate} 13F-HR 申报，但暂未解析到持仓明细（不会误判为清仓），请稍后重试。",
                "Located ${latest.reportDate} 13F-HR filing, but holdings XML failed to load (not marked as exited).",
            )
        }

        // R6-12: Prior quarter failure returns null (NOT emptyList()) so compute13FDiff sets comparisonAvailable = false!
        val priorRows = prior?.let { p ->
            runCatching { fetchInfoTableRows(cik10, p.accessionNo) }.getOrNull()?.takeIf { it.isNotEmpty() }
        }

        compute13FDiff(
            institution = institution,
            latestFilingDate = latest.filingDate,
            latestReportPeriod = latest.reportDate,
            priorReportPeriod = if (priorRows != null) prior.reportDate else null,
            latestRows = latestRows,
            priorRows = priorRows,
            filingUrl = filingIndexUrl,
        )
    }

    data class Raw13FPosition(
        val issuerName: String,
        val cusip: String,
        val valueThousandsUsd: Long,
        val shares: Long,
    )

    data class Sec13FFilingRef(
        val form: String,
        val accessionNo: String,
        val filingDate: String,
        val reportDate: String,
    )

    fun extract13FHRFilingsFromSubmissions(submissionsJson: String): List<Sec13FFilingRef> {
        val root = json.parseToJsonElement(submissionsJson).jsonObject
        val recent = root["filings"]?.jsonObject?.get("recent")?.jsonObject ?: return emptyList()
        val forms = recent["form"]?.jsonArray.orEmpty()
        val accs = recent["accessionNumber"]?.jsonArray.orEmpty()
        val fDates = recent["filingDate"]?.jsonArray.orEmpty()
        val rDates = recent["reportDate"]?.jsonArray.orEmpty()

        val out = mutableListOf<Sec13FFilingRef>()
        for (i in forms.indices) {
            val form = forms[i].jsonPrimitive.contentOrNull?.uppercase().orEmpty()
            if (form != "13F-HR" && form != "13F-HR/A") continue
            val acc = accs.getOrNull(i)?.jsonPrimitive?.contentOrNull ?: continue
            val fd = fDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty()
            val rd = rDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { fd }
            out += Sec13FFilingRef(form = form, accessionNo = acc, filingDate = fd, reportDate = rd)
        }
        return out.distinctBy { it.reportDate }.take(2)
    }

    /**
     * Builds the expanded 20+ Form 4 executive directory merged with any user-held US tickers
     * that map to a known SEC CIK (marking held companies clearly!).
     */
    fun buildForm4Directory(heldUsSymbols: Set<String> = emptySet()): List<Form4ExecutiveGroup> {
        val heldUpper = heldUsSymbols.map { it.trim().uppercase(Locale.US) }.toSet()
        val base = DEFAULT_FORM4_DIRECTORY.map { grp ->
            grp.copy(isHeldCompany = grp.companySymbol.uppercase(Locale.US) in heldUpper)
        }
        val existingSymbols = base.map { it.companySymbol.uppercase(Locale.US) }.toSet()
        val extras = heldUpper.filter { it !in existingSymbols }.mapNotNull { sym ->
            val cik = EXTRA_US_TICKER_CIKS[sym] ?: return@mapNotNull null
            Form4ExecutiveGroup(
                personId = "f4-held-${sym.lowercase(Locale.US)}",
                personName = "$sym Insiders (持仓公司高管)",
                companySymbol = sym,
                companyName = sym,
                roleTitle = "Executive Officers & Directors",
                tradeCount = 0,
                latestActionCode = "P",
                latestDateIso = "SEC 实时索引",
                summaryZh = "你持有的美股标的 · 点击解析最新 Form 4 XML 持股与变动",
                summaryEn = "Held US company · Tap to parse live SEC Form 4 XML",
                secUrl = "https://www.sec.gov/edgar/browse/?CIK=$cik",
                cik = cik,
                isHeldCompany = true,
            )
        }
        return (extras + base).sortedByDescending { it.isHeldCompany }
    }

    /**
     * Round 7 Wave 1: Live SEC EDGAR Form 4 submissions + real XXE-safe Form 4 XML parser!
     * Fetches up to 8 most recent Form 4/4A XML filings, strips XSLT prefixes (`xslF345X05/`),
     * and extracts actual `<rptOwnerName>`, `<officerTitle>`, `<transactionCode>`, `<transactionShares>`,
     * `<transactionPricePerShare>`, and `<sharesOwnedFollowingTransaction>`.
     */
    suspend fun fetchForm4FilingsForCik(
        cik: String,
        fallbackGroup: Form4ExecutiveGroup,
        allowOnline: Boolean = true,
    ): List<Form4TradeRecord> = withContext(Dispatchers.IO) {
        if (!allowOnline || cik.isBlank()) return@withContext fallbackGroup.trades
        val cik10 = cik.trim().padStart(10, '0')
        val cikNoPad = cik10.trimStart('0').ifEmpty { "0" }
        val raw = runCatching { fetchSecText("$secDataBaseUrl/submissions/CIK$cik10.json") }.getOrNull()
            ?: return@withContext fallbackGroup.trades
        val root = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull()
            ?: return@withContext fallbackGroup.trades
        val recent = root["filings"]?.jsonObject?.get("recent")?.jsonObject ?: return@withContext fallbackGroup.trades
        val forms = recent["form"]?.jsonArray.orEmpty()
        val accs = recent["accessionNumber"]?.jsonArray.orEmpty()
        val fDates = recent["filingDate"]?.jsonArray.orEmpty()
        val rDates = recent["reportDate"]?.jsonArray.orEmpty()
        val docs = recent["primaryDocument"]?.jsonArray.orEmpty()

        data class RawForm4Ref(
            val form: String,
            val acc: String,
            val filingDate: String,
            val reportDate: String,
            val xmlUrl: String?,
            val viewerUrl: String,
        )

        val refs = mutableListOf<RawForm4Ref>()
        for (i in forms.indices) {
            val f = forms[i].jsonPrimitive.contentOrNull?.uppercase(Locale.US).orEmpty()
            if (f != "4" && f != "4/A") continue
            val acc = accs.getOrNull(i)?.jsonPrimitive?.contentOrNull ?: continue
            val fd = fDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty()
            val rd = rDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { fd }
            val rawDoc = docs.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty()
            // Strip XSLT folder prefix (`xslF345X05/form4.xml` -> `form4.xml`) so SEC returns raw XML!
            val cleanXmlName = rawDoc.substringAfterLast('/').takeIf { it.endsWith(".xml", ignoreCase = true) }
            val accClean = acc.replace("-", "")
            val xmlUrl = cleanXmlName?.let { "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/$it" }
            val viewerUrl = if (rawDoc.isNotBlank()) {
                "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/$rawDoc"
            } else {
                "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/$acc-index.htm"
            }
            refs += RawForm4Ref(f, acc, fd, rd, xmlUrl, viewerUrl)
            if (refs.size >= 8) break
        }
        if (refs.isEmpty()) return@withContext fallbackGroup.trades

        val sem = Semaphore(3)
        val parsedAll = coroutineScope {
            refs.map { ref ->
                async {
                    sem.withPermit {
                        val xmlRecords = ref.xmlUrl?.let { url ->
                            runCatching {
                                val xmlText = fetchSecText(url)
                                parseForm4Xml(
                                    xmlText = xmlText,
                                    filingDateIso = ref.filingDate,
                                    filingUrl = ref.viewerUrl,
                                    idPrefix = "f4-$cik10-${ref.acc}",
                                )
                            }.getOrNull()
                        }.orEmpty()
                        if (xmlRecords.isNotEmpty()) {
                            xmlRecords
                        } else {
                            listOf(
                                Form4TradeRecord(
                                    id = "f4-$cik10-${ref.acc}",
                                    txDateIso = ref.reportDate,
                                    filingDateIso = ref.filingDate,
                                    actionCode = fallbackGroup.latestActionCode,
                                    shares = null,
                                    priceUsd = null,
                                    postTradeShares = null,
                                    noteZh = "SEC Form ${ref.form} 公开申报（点击查看官方原文）",
                                    noteEn = "SEC Form ${ref.form} public filing (tap to open official document)",
                                    filingUrl = ref.viewerUrl,
                                ),
                            )
                        }
                    }
                }
            }.awaitAll().flatten()
        }
        if (parsedAll.isNotEmpty()) parsedAll else fallbackGroup.trades
    }

    /**
     * XXE-safe SEC EDGAR Form 4 XML parser extracting `<rptOwnerName>`, `<officerTitle>`,
     * `<transactionDate>`, `<transactionCode>`, `<transactionShares>`, `<transactionPricePerShare>`,
     * and `<sharesOwnedFollowingTransaction>`.
     */
    fun parseForm4Xml(
        xmlText: String,
        filingDateIso: String,
        filingUrl: String,
        idPrefix: String = "f4",
    ): List<Form4TradeRecord> {
        if (xmlText.isBlank()) return emptyList()
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = false
            runCatching { setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true) }
            runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
            runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
            runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
            isExpandEntityReferences = false
        }
        val doc = runCatching { factory.newDocumentBuilder().parse(InputSource(StringReader(xmlText))) }.getOrNull()
            ?: return emptyList()

        fun firstTagText(parent: org.w3c.dom.Document, tag: String): String {
            val nodes = parent.getElementsByTagName(tag)
            return if (nodes.length > 0) nodes.item(0)?.textContent?.trim().orEmpty() else ""
        }

        fun nestedValueText(elem: org.w3c.dom.Element, tag: String): String {
            val nodes = elem.getElementsByTagName(tag)
            if (nodes.length == 0) return ""
            val el = nodes.item(0) as? org.w3c.dom.Element ?: return nodes.item(0)?.textContent?.trim().orEmpty()
            val valNodes = el.getElementsByTagName("value")
            return if (valNodes.length > 0) {
                valNodes.item(0)?.textContent?.trim().orEmpty()
            } else {
                el.textContent?.trim().orEmpty()
            }
        }

        val ownerName = firstTagText(doc, "rptOwnerName")
        val officerTitle = firstTagText(doc, "officerTitle")
        val out = mutableListOf<Form4TradeRecord>()

        val txTags = listOf("nonDerivativeTransaction", "derivativeTransaction")
        var idx = 0
        for (txTag in txTags) {
            val nodes = doc.getElementsByTagName(txTag)
            for (i in 0 until nodes.length) {
                val el = nodes.item(i) as? org.w3c.dom.Element ?: continue
                val secTitle = nestedValueText(el, "securityTitle")
                val txDate = nestedValueText(el, "transactionDate").ifBlank { filingDateIso }
                val code = el.getElementsByTagName("transactionCode").let {
                    if (it.length > 0) it.item(0)?.textContent?.trim()?.uppercase(Locale.US).orEmpty() else ""
                }.ifBlank { "S" }
                val sharesVal = nestedValueText(el, "transactionShares").replace(",", "").toDoubleOrNull()?.toLong()
                val priceVal = nestedValueText(el, "transactionPricePerShare").replace(",", "").toDoubleOrNull()
                val postSharesVal = nestedValueText(el, "sharesOwnedFollowingTransaction").replace(",", "").toDoubleOrNull()?.toLong()

                val actionZh = form4ActionLabel(code, isZh = true)
                val actionEn = form4ActionLabel(code, isZh = false)
                val sharesPartZh = sharesVal?.let { "${String.format(Locale.US, "%,d", it)} 股" } ?: "份额未详"
                val sharesPartEn = sharesVal?.let { "${String.format(Locale.US, "%,d", it)} shs" } ?: "shares N/A"
                val pricePart = priceVal?.takeIf { it > 0.0 }?.let { " @ \$${String.format(Locale.US, "%.2f", it)}" }.orEmpty()
                val postPartZh = postSharesVal?.let { " · 交易后持股 ${String.format(Locale.US, "%,d", it)} 股" }.orEmpty()
                val postPartEn = postSharesVal?.let { " · Post-trade ${String.format(Locale.US, "%,d", it)} shs" }.orEmpty()

                out += Form4TradeRecord(
                    id = "$idPrefix-tx-$idx",
                    txDateIso = txDate,
                    filingDateIso = filingDateIso,
                    actionCode = code,
                    shares = sharesVal,
                    priceUsd = priceVal,
                    postTradeShares = postSharesVal,
                    noteZh = "${ownerName.ifBlank { "申报人" }} $actionZh $sharesPartZh$pricePart$postPartZh",
                    noteEn = "${ownerName.ifBlank { "Insider" }} $actionEn $sharesPartEn$pricePart$postPartEn",
                    filingUrl = filingUrl,
                    reportingOwnerName = ownerName,
                    officerTitle = officerTitle,
                    securityTitle = secTitle,
                )
                idx += 1
            }
        }

        // If Form 4 contains ONLY holding snapshot (`nonDerivativeHolding`) with no transactions, capture post-trade balance!
        if (out.isEmpty()) {
            val holdings = doc.getElementsByTagName("nonDerivativeHolding")
            for (i in 0 until holdings.length) {
                val el = holdings.item(i) as? org.w3c.dom.Element ?: continue
                val secTitle = nestedValueText(el, "securityTitle")
                val postSharesVal = nestedValueText(el, "sharesOwnedFollowingTransaction").replace(",", "").toDoubleOrNull()?.toLong()
                    ?: continue
                out += Form4TradeRecord(
                    id = "$idPrefix-hold-$i",
                    txDateIso = filingDateIso,
                    filingDateIso = filingDateIso,
                    actionCode = "H",
                    shares = null,
                    priceUsd = null,
                    postTradeShares = postSharesVal,
                    noteZh = "${ownerName.ifBlank { "申报人" }} 持股余额披露：${String.format(Locale.US, "%,d", postSharesVal)} 股",
                    noteEn = "${ownerName.ifBlank { "Insider" }} reported holdings: ${String.format(Locale.US, "%,d", postSharesVal)} shs",
                    filingUrl = filingUrl,
                    reportingOwnerName = ownerName,
                    officerTitle = officerTitle,
                    securityTitle = secTitle,
                )
            }
        }
        return out
    }

    private fun form4ActionLabel(code: String, isZh: Boolean): String = when (code.uppercase(Locale.US)) {
        "P" -> if (isZh) "公开市场买入" else "Buy"
        "S" -> if (isZh) "公开市场卖出" else "Sell"
        "M" -> if (isZh) "期权行权" else "Exercise"
        "A" -> if (isZh) "股权授予" else "Award/Grant"
        "F" -> if (isZh) "税费代扣" else "Tax Withhold"
        "G" -> if (isZh) "赠与" else "Gift"
        "H" -> if (isZh) "持仓快照" else "Holding"
        else -> code
    }

    // -------------------------------------------------------------------------
    // Round 7 Wave 1: Official U.S. House Clerk 2026 PTR ZIP Index & Electronic PDF Extractor
    // -------------------------------------------------------------------------

    suspend fun fetchHouseClerk2026PtrDirectory(
        allowOnline: Boolean = true,
        year: Int = 2026,
    ): List<HouseMemberPtrDirectoryItem> = withContext(Dispatchers.IO) {
        if (!allowOnline) return@withContext emptyList()
        val candidateYears = listOf(year, year - 1).distinct()
        for (yr in candidateYears) {
            val zipUrl = "${houseClerkBaseUrl.trimEnd('/')}/public_disc/financial-pdfs/${yr}FD.zip"
            val bytes = runCatching { fetchIntelBytes(zipUrl) }.getOrNull() ?: continue
            val parsed = runCatching { parseHouseClerkIndexZip(bytes, yr) }.getOrDefault(emptyList())
            if (parsed.isNotEmpty()) return@withContext parsed
        }
        emptyList()
    }

    fun parseHouseClerkIndexZip(
        zipBytes: ByteArray,
        year: Int = 2026,
    ): List<HouseMemberPtrDirectoryItem> {
        var indexText: String? = null
        ZipInputStream(ByteArrayInputStream(zipBytes)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                if (!entry.isDirectory && entry.name.endsWith(".txt", ignoreCase = true)) {
                    indexText = zis.bufferedReader(Charsets.UTF_8).readText()
                    break
                }
                entry = zis.nextEntry
            }
        }
        val text = indexText ?: return emptyList()
        return parseHouseClerkIndexTsv(text, year)
    }

    fun parseHouseClerkIndexTsv(
        tsvText: String,
        year: Int = 2026,
    ): List<HouseMemberPtrDirectoryItem> {
        val lines = tsvText.lines().filter { it.isNotBlank() }
        if (lines.isEmpty()) return emptyList()
        val dataLines = if (lines.first().contains("FilingType", ignoreCase = true)) lines.drop(1) else lines
        val byMember = linkedMapOf<String, MutableList<HouseClerkFilingRef>>()
        val base = houseClerkBaseUrl.trimEnd('/')

        for (line in dataLines) {
            val cols = line.split('\t')
            if (cols.size < 9) continue
            val last = cols[1].trim()
            val first = cols[2].trim()
            val filingType = cols[4].trim().uppercase(Locale.US)
            if (filingType != "P" && filingType != "A") continue
            val stateDst = cols[5].trim()
            val rowYear = cols[6].trim().toIntOrNull() ?: year
            val rawDate = cols[7].trim()
            val docId = cols[8].trim()
            if (last.isBlank() || docId.isBlank()) continue

            val fullName = listOf(first, last).filter { it.isNotBlank() }.joinToString(" ")
            val isoDate = normalizeHouseDateToIso(rawDate)
            val pdfUrl = if (filingType == "P") {
                "$base/public_disc/ptr-pdfs/$rowYear/$docId.pdf"
            } else {
                "$base/public_disc/financial-pdfs/$rowYear/$docId.pdf"
            }
            val memberKey = "${last.uppercase(Locale.US)}|${first.uppercase(Locale.US)}|${stateDst.uppercase(Locale.US)}"
            byMember.getOrPut(memberKey) { mutableListOf() }.add(
                HouseClerkFilingRef(
                    docId = docId,
                    memberName = fullName,
                    stateDst = stateDst.ifBlank { "US" },
                    filingType = filingType,
                    year = rowYear,
                    filingDateIso = isoDate,
                    pdfUrl = pdfUrl,
                ),
            )
        }

        return byMember.entries.map { (key, list) ->
            val sorted = list.sortedByDescending { it.filingDateIso }
            val head = sorted.first()
            val isFeatured = FEATURED_HOUSE_LAST_NAMES.any { last ->
                head.memberName.contains(last, ignoreCase = true)
            }
            HouseMemberPtrDirectoryItem(
                memberKey = key,
                memberName = head.memberName,
                stateDst = head.stateDst,
                filingCount = sorted.size,
                latestFilingDateIso = head.filingDateIso,
                filings = sorted,
                isFeatured = isFeatured,
            )
        }.sortedWith(
            compareByDescending<HouseMemberPtrDirectoryItem> { it.isFeatured }
                .thenByDescending { it.latestFilingDateIso }
                .thenByDescending { it.filingCount },
        )
    }

    suspend fun downloadPtrPdfBytes(pdfUrl: String): ByteArray? = withContext(Dispatchers.IO) {
        runCatching { fetchIntelBytes(pdfUrl) }.getOrNull()
    }

    suspend fun fetchAndParsePtrPdf(
        filing: HouseClerkFilingRef,
        allowOnline: Boolean = true,
    ): PtrPdfParseResult = withContext(Dispatchers.IO) {
        if (!allowOnline) {
            return@withContext PtrPdfParseResult(
                docId = filing.docId,
                pdfUrl = filing.pdfUrl,
                trades = emptyList(),
                activeDisclosedTickers = emptyList(),
                isScannedPdf = false,
                rawExtractedPreview = "",
            )
        }
        val bytes = runCatching { fetchIntelBytes(filing.pdfUrl) }.getOrNull()
            ?: return@withContext PtrPdfParseResult(filing.docId, filing.pdfUrl, emptyList(), emptyList(), isScannedPdf = true)
        parsePtrPdfBytes(
            pdfBytes = bytes,
            docId = filing.docId,
            pdfUrl = filing.pdfUrl,
            memberName = filing.memberName,
            stateDst = filing.stateDst,
            fallbackDateIso = filing.filingDateIso,
        )
    }

    fun parsePtrPdfBytes(
        pdfBytes: ByteArray,
        docId: String,
        pdfUrl: String,
        memberName: String,
        stateDst: String,
        fallbackDateIso: String,
    ): PtrPdfParseResult {
        val extracted = extractElectronicPdfText(pdfBytes)
        return parsePtrExtractedText(
            extractedText = extracted,
            docId = docId,
            pdfUrl = pdfUrl,
            memberName = memberName,
            stateDst = stateDst,
            fallbackDateIso = fallbackDateIso,
        )
    }

    /**
     * Native zero-dependency electronic PDF text extractor:
     * Scans `stream`..`endstream` sections, inflates FlateDecode streams via `java.util.zip.Inflater`,
     * and extracts literal `(...)` & hex `<...>` PDF text operands (`Tj` / `TJ`).
     */
    fun extractElectronicPdfText(pdfBytes: ByteArray): String {
        if (pdfBytes.isEmpty()) return ""
        val latin = String(pdfBytes, Charsets.ISO_8859_1)
        val streamMarker = "stream"
        val endStreamMarker = "endstream"
        val sb = StringBuilder()
        var pos = 0

        while (pos < latin.length) {
            val sIdx = latin.indexOf(streamMarker, pos)
            if (sIdx < 0) break
            var dataStart = sIdx + streamMarker.length
            if (dataStart < latin.length && latin[dataStart] == '\r') dataStart++
            if (dataStart < latin.length && latin[dataStart] == '\n') dataStart++
            val eIdx = latin.indexOf(endStreamMarker, dataStart)
            if (eIdx < 0) break

            val rawSlice = pdfBytes.copyOfRange(dataStart, eIdx)
            val decodedBytes = inflatePdfStreamOrRaw(rawSlice)
            val streamStr = String(decodedBytes, Charsets.ISO_8859_1)
            extractPdfTextOperators(streamStr, sb)
            pos = eIdx + endStreamMarker.length
        }

        // Also scan top-level uncompressed PDF text operators if no streams yielded text
        if (sb.length < 20) {
            extractPdfTextOperators(latin, sb)
        }
        return sb.toString().replace(Regex("[ \\t]+"), " ").replace(Regex("\\n{3,}"), "\n").trim()
    }

    private fun inflatePdfStreamOrRaw(rawSlice: ByteArray): ByteArray {
        val trimmed = rawSlice
        val inflated = runCatching {
            val inflater = Inflater()
            try {
                inflater.setInput(trimmed)
                val out = ByteArrayOutputStream()
                val buf = ByteArray(4096)
                while (!inflater.finished()) {
                    val count = inflater.inflate(buf)
                    if (count <= 0) {
                        if (inflater.needsInput() || inflater.needsDictionary()) break
                        break
                    }
                    out.write(buf, 0, count)
                    if (out.size() > 2_000_000) break
                }
                val res = out.toByteArray()
                if (res.isNotEmpty()) res else null
            } finally {
                inflater.end()
            }
        }.getOrNull()
        return inflated ?: rawSlice
    }

    private fun extractPdfTextOperators(streamText: String, out: StringBuilder) {
        // PDF 1.7 §7.3.4.2 compliant character scanner handling balanced nested parentheses `(NVDA)`
        // and literal brackets `[ST]` inside `(...) Tj` and `[...] TJ` operators!
        val len = streamText.length
        var i = 0
        var found = false

        fun readLiteralString(startParen: Int): Pair<String, Int> {
            val sb = StringBuilder()
            var p = startParen + 1
            var depth = 1
            while (p < len && depth > 0) {
                val c = streamText[p]
                when {
                    c == '\\' && p + 1 < len -> {
                        when (val next = streamText[p + 1]) {
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            '(', ')', '\\' -> sb.append(next)
                            else -> sb.append(next)
                        }
                        p += 2
                    }
                    c == '(' -> {
                        depth++
                        sb.append(c)
                        p++
                    }
                    c == ')' -> {
                        depth--
                        if (depth > 0) sb.append(c)
                        p++
                    }
                    else -> {
                        sb.append(c)
                        p++
                    }
                }
            }
            return sb.toString() to p
        }

        while (i < len) {
            when (streamText[i]) {
                '[' -> {
                    val line = StringBuilder()
                    var p = i + 1
                    while (p < len && streamText[p] != ']') {
                        if (streamText[p] == '(') {
                            val (lit, nextPos) = readLiteralString(p)
                            line.append(lit)
                            p = nextPos
                        } else {
                            p++
                        }
                    }
                    if (p < len && streamText[p] == ']') {
                        var opPos = p + 1
                        while (opPos < len && streamText[opPos].isWhitespace()) opPos++
                        if (opPos + 1 < len && streamText[opPos] == 'T' && streamText[opPos + 1] == 'J') {
                            val cleaned = line.toString().trim()
                            if (cleaned.isNotEmpty()) {
                                out.append(cleaned).append('\n')
                                found = true
                            }
                            i = opPos + 2
                            continue
                        }
                    }
                    i++
                }
                '(' -> {
                    val (lit, nextPos) = readLiteralString(i)
                    var opPos = nextPos
                    while (opPos < len && streamText[opPos].isWhitespace()) opPos++
                    if (opPos + 1 < len && streamText[opPos] == 'T' && streamText[opPos + 1] == 'j') {
                        val cleaned = lit.trim()
                        if (cleaned.isNotEmpty()) {
                            out.append(cleaned).append(' ')
                            found = true
                        }
                        i = opPos + 2
                        continue
                    }
                    i = nextPos
                }
                else -> i++
            }
        }
        if (found) out.append('\n')
    }

    /**
     * Parses extracted text (from electronic PDF FlateDecode OR offline ML Kit OCR!) into structured
     * [PtrPoliticianTrade] items + aggregated active disclosed tickers, strictly preserving raw dollar bands!
     */
    fun parsePtrExtractedText(
        extractedText: String,
        docId: String,
        pdfUrl: String,
        memberName: String,
        stateDst: String,
        fallbackDateIso: String,
    ): PtrPdfParseResult {
        val cleaned = extractedText.trim()
        // Support `(NVDA)`, `[NVDA]`, spaced `( NVDA )`, and hyphen/dot class shares `(BRK.B)` / `(BRK-B)`
        val tickerRegex = Regex("[\\(\\[]\\s*([A-Z]{1,5}(?:[.\\-][A-Z])?)\\s*[\\)\\]]")
        val amountRegex = Regex("\\$[\\d,]+\\s*[-–—~]\\s*\\$[\\d,]+|Over\\s+\\$[\\d,]+", RegexOption.IGNORE_CASE)
        val dateRegex = Regex("(\\d{1,2}/\\d{1,2}/\\d{4}|\\d{4}-\\d{2}-\\d{2})")
        val txRegex = Regex("\\b(Purchase|Sale(?:\\s*\\((?:full|partial)\\))?|Exchange|P|S)\\b", RegexOption.IGNORE_CASE)
        val bareTickerRegex = Regex("\\b([A-Z]{2,5}(?:\\.[A-Z])?)\\b")

        val trades = mutableListOf<PtrPoliticianTrade>()
        val activeTickers = linkedSetOf<String>()
        val seenTradeKeys = linkedSetOf<String>()
        val capturedAmountOffsets = mutableSetOf<Int>()
        val capturedAmountEnds = mutableListOf<Int>()

        val normalized = cleaned.replace("\r\n", "\n")

        fun recordTrade(tickerRaw: String, amount: String, txType: String, txDateIso: String, needsReview: Boolean) {
            val ticker = tickerRaw.uppercase(Locale.US).replace('-', '.')
            val dedupeKey = "$ticker|$txType|$txDateIso|$amount"
            if (!seenTradeKeys.add(dedupeKey)) return
            activeTickers += ticker
            trades += PtrPoliticianTrade(
                id = "house-ptr-$docId-${trades.size}-$ticker",
                personName = memberName,
                chamber = "House",
                districtOrState = stateDst.ifBlank { "US" },
                party = "—",
                ticker = ticker,
                txType = txType,
                amountRangeRaw = amount,
                txDateIso = txDateIso,
                officialUrl = pdfUrl,
                needsManualReview = needsReview,
            )
        }

        // P1 #22/#23: Unified parenthesized AND bare-ticker line boundary detection so a bare-ticker
        // row like `AAPL Sale 01/22/2026 $1,001 - $15,000` on line 2 NEVER merges onto line 1 `(NVDA) [ST]`!
        fun lineStartsNewSecurity(line: String): Boolean {
            val hasParenOrBracketTicker = tickerRegex.findAll(line).any { m ->
                val tok = m.groupValues[1].uppercase(Locale.US).replace('-', '.')
                val isBracketed = m.value.trimStart().startsWith("[")
                !(isBracketed && tok in NON_TICKER_BRACKET_ONLY_TOKENS) && tok !in NON_TICKER_PAREN_TOKENS
            }
            if (hasParenOrBracketTicker) return true
            val amtMatch = amountRegex.find(line)
            val beforeAmt = if (amtMatch != null) line.substring(0, amtMatch.range.first) else line
            val cleanedBefore = beforeAmt.replace(Regex("\\[\\s*(?:ST|OP|OT|GS|JT|SP|DC)\\s*\\]", RegexOption.IGNORE_CASE), " ")
            return bareTickerRegex.findAll(cleanedBefore).any { m ->
                val tok = m.groupValues[1].uppercase(Locale.US)
                tok !in NON_TICKER_PAREN_TOKENS &&
                    tok !in NON_TICKER_BRACKET_ONLY_TOKENS &&
                    tok !in NON_TICKER_BARE_OCR_TOKENS
            }
        }

        val rawLines = normalized.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
        val rowSegments = mutableListOf<String>()
        var li = 0
        while (li < rawLines.size) {
            val curLine = rawLines[li]
            val curHasAmount = amountRegex.containsMatchIn(curLine)
            val nextLine = rawLines.getOrNull(li + 1)
            val nextStartsNewTicker = nextLine != null && lineStartsNewSecurity(nextLine)
            if (!curHasAmount && nextLine != null && !nextStartsNewTicker && amountRegex.containsMatchIn(nextLine)) {
                rowSegments += "$curLine $nextLine"
                li += 2
            } else {
                rowSegments += curLine
                li += 1
            }
        }

        for (segment in rowSegments) {
            val segCapturedAmountOffsets = mutableSetOf<Int>()
            val segCapturedAmountEnds = mutableListOf<Int>()

            // Pass 1: Parenthesized / bracketed tickers `(NVDA)` / `[NVDA]` / `( NVDA )` within the same logical row
            val matches = tickerRegex.findAll(segment)
                .filter { m ->
                    val tok = m.groupValues[1].uppercase(Locale.US).replace('-', '.')
                    val isBracketed = m.value.trimStart().startsWith("[")
                    if (isBracketed && tok in NON_TICKER_BRACKET_ONLY_TOKENS) {
                        false
                    } else {
                        tok !in NON_TICKER_PAREN_TOKENS
                    }
                }
                .toList()
            matches.forEachIndexed { idx, match ->
                val ticker = match.groupValues[1].uppercase(Locale.US).replace('-', '.')
                val windowEnd = matches.getOrNull(idx + 1)?.range?.first ?: minOf(segment.length, match.range.last + 260)
                val afterStart = (match.range.last + 1).coerceAtMost(windowEnd)
                val afterChunk = segment.substring(afterStart, windowEnd)

                val amountMatch = amountRegex.find(afterChunk) ?: return@forEachIndexed
                // Require an explicit Purchase / Sale / Exchange / P / S token in THIS row segment
                val rawTx = txRegex.find(afterChunk)?.groupValues?.getOrNull(1) ?: return@forEachIndexed
                segCapturedAmountOffsets += (afterStart + amountMatch.range.first)
                segCapturedAmountEnds += (afterStart + amountMatch.range.last + 1)
                val amount = amountMatch.value.replace(Regex("\\s*[–—~]\\s*"), " - ").replace(Regex("\\s+"), " ").trim()
                val txType = when {
                    rawTx.startsWith("S", ignoreCase = true) -> "Sale"
                    rawTx.startsWith("E", ignoreCase = true) -> "Exchange"
                    else -> "Purchase"
                }
                val dateRaw = dateRegex.find(afterChunk)?.groupValues?.getOrNull(1).orEmpty()
                val txDateIso = if (dateRaw.isNotBlank()) normalizeHouseDateToIso(dateRaw) else ""
                recordTrade(ticker, amount, txType, txDateIso, needsReview = txDateIso.isBlank())
            }

            // Pass 2: OCR fallback for bare uppercase tickers strictly within the same row segment
            var prevAnyAmountEnd = 0
            for (amtMatch in amountRegex.findAll(segment)) {
                val prevBound = maxOf(
                    prevAnyAmountEnd,
                    segCapturedAmountEnds.filter { it <= amtMatch.range.first }.maxOrNull() ?: 0,
                )
                prevAnyAmountEnd = amtMatch.range.last + 1
                if (amtMatch.range.first in segCapturedAmountOffsets) continue
                val winStart = maxOf(prevBound, amtMatch.range.first - 160)
                val winEnd = minOf(segment.length, amtMatch.range.last + 48)
                val chunk = segment.substring(winStart, winEnd)
                val rawTx = txRegex.find(chunk)?.groupValues?.getOrNull(1) ?: continue
                val txType = when {
                    rawTx.startsWith("S", ignoreCase = true) -> "Sale"
                    rawTx.startsWith("E", ignoreCase = true) -> "Exchange"
                    else -> "Purchase"
                }
                val beforeAmount = segment.substring(winStart, amtMatch.range.first)
                    .replace(Regex("\\[\\s*(?:ST|OP|OT|GS|JT|SP|DC)\\s*\\]", RegexOption.IGNORE_CASE), " ")
                val candidateTicker = bareTickerRegex.findAll(beforeAmount)
                    .map { it.groupValues[1].uppercase(Locale.US) }
                    .filter { tok ->
                        tok !in NON_TICKER_PAREN_TOKENS &&
                            tok !in NON_TICKER_BRACKET_ONLY_TOKENS &&
                            tok !in NON_TICKER_BARE_OCR_TOKENS
                    }
                    .lastOrNull() ?: continue
                val amount = amtMatch.value.replace(Regex("\\s*[–—~]\\s*"), " - ").replace(Regex("\\s+"), " ").trim()
                val dateRaw = dateRegex.find(chunk)?.groupValues?.getOrNull(1).orEmpty()
                val txDateIso = if (dateRaw.isNotBlank()) normalizeHouseDateToIso(dateRaw) else ""
                segCapturedAmountEnds += (amtMatch.range.last + 1)
                recordTrade(candidateTicker, amount, txType, txDateIso, needsReview = txDateIso.isBlank())
            }
        }

        val isScanned = cleaned.length < 40 || (trades.isEmpty() && !cleaned.contains("Transaction", ignoreCase = true) && !cleaned.contains("Asset", ignoreCase = true))
        return PtrPdfParseResult(
            docId = docId,
            pdfUrl = pdfUrl,
            trades = trades,
            activeDisclosedTickers = activeTickers.toList(),
            isScannedPdf = isScanned,
            rawExtractedPreview = cleaned.take(1200),
        )
    }

    private fun normalizeHouseDateToIso(raw: String): String {
        val t = raw.trim()
        if (Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(t)) return t
        val m = Regex("^(\\d{1,2})/(\\d{1,2})/(\\d{4})$").find(t) ?: return t
        return runCatching {
            LocalDate.of(m.groupValues[3].toInt(), m.groupValues[1].toInt(), m.groupValues[2].toInt()).toString()
        }.getOrDefault(t)
    }

    private fun fetchIntelBytes(url: String, maxBytes: Int = MAX_PTR_PDF_BYTES): ByteArray {
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_INTEL_POLICY,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "GildstepPersonalResearch/1.0 (contact@gildstep.local)")
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            val body = resp.body ?: return ByteArray(0)
            val contentLen = body.contentLength()
            if (contentLen > maxBytes.toLong()) {
                throw IllegalStateException("PTR PDF exceeds maximum allowed size ($maxBytes bytes)")
            }
            val stream = body.byteStream()
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0
            while (true) {
                val read = stream.read(buf)
                if (read == -1) break
                total += read
                if (total > maxBytes) {
                    throw IllegalStateException("PTR PDF exceeded maximum allowed size ($maxBytes bytes)")
                }
                out.write(buf, 0, read)
            }
            return out.toByteArray()
        }
    }

    /**
     * XXE-safe XML parser for SEC 13F Information Table XML (`<infoTable>`).
     * Aggregates duplicate CUSIP lots cleanly.
     */
    fun parse13FInfoTableXml(xmlText: String): List<Raw13FPosition> {
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = false
            runCatching { setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true) }
            runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
            runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
            runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
            isExpandEntityReferences = false
        }
        val doc = factory.newDocumentBuilder().parse(InputSource(StringReader(xmlText)))
        val nodes = doc.getElementsByTagName("*")
        data class Acc(val name: String, val cusip: String, var value: Long, var shares: Long)
        val byCusip = linkedMapOf<String, Acc>()

        for (i in 0 until nodes.length) {
            val el = nodes.item(i) as? org.w3c.dom.Element ?: continue
            val localTag = el.tagName.substringAfter(':').lowercase()
            if (localTag != "infotable") continue

            var issuer = ""
            var cusip = ""
            var value = 0L
            var shares = 0L

            val children = el.childNodes
            for (cIdx in 0 until children.length) {
                val ch = children.item(cIdx) as? org.w3c.dom.Element ?: continue
                when (ch.tagName.substringAfter(':').lowercase()) {
                    "nameofissuer" -> issuer = ch.textContent.trim()
                    "cusip" -> cusip = ch.textContent.trim().uppercase()
                    "value" -> value = ch.textContent.trim().replace(",", "").toLongOrNull() ?: 0L
                    "shrsorprnamt" -> {
                        val sub = ch.childNodes
                        for (sIdx in 0 until sub.length) {
                            val se = sub.item(sIdx) as? org.w3c.dom.Element ?: continue
                            if (se.tagName.substringAfter(':').lowercase() == "sshprnamt") {
                                shares = se.textContent.trim().replace(",", "").toLongOrNull() ?: 0L
                            }
                        }
                    }
                }
            }
            if (cusip.isBlank() || value <= 0L) continue
            val prev = byCusip[cusip]
            if (prev == null) {
                byCusip[cusip] = Acc(issuer.ifBlank { cusip }, cusip, value, shares)
            } else {
                prev.value += value
                prev.shares += shares
            }
        }
        return byCusip.values
            .map { Raw13FPosition(it.name, it.cusip, it.value, it.shares) }
            .sortedByDescending { it.valueThousandsUsd }
    }

    /**
     * Pure deterministic 13F Quarter-over-Quarter diff engine (R6-12, R6-13, R6-14):
     * - If `latestRows` is empty -> returns `DataQuality.UNAVAILABLE` (NEVER reports all prior holdings as EXITED!).
     * - If `priorRows` is null or empty -> sets `comparisonAvailable = false` & `actionTag = "UNCOMPARABLE"`
     *   (NEVER marks all holdings as `NEW`!).
     * - Strictly classifies `NEW / INCREASED / UNCHANGED / DECREASED / EXITED` by SHARE COUNT,
     *   independent of portfolio weight change (`weightDeltaBps`).
     */
    fun compute13FDiff(
        institution: Flagship13FInstitution,
        latestFilingDate: String?,
        latestReportPeriod: String?,
        priorReportPeriod: String?,
        latestRows: List<Raw13FPosition>,
        priorRows: List<Raw13FPosition>?,
        filingUrl: String? = null,
    ): Sec13FQuarterlyDetail {
        // R6-13: Missing/empty current quarter MUST NOT report all prior holdings as EXITED!
        if (latestRows.isEmpty()) {
            return unavailable13F(
                institution,
                "本期 13F 持仓解析失败，无法生成对比（不会误报为清仓）。",
                "Current quarter 13F holdings unavailable (not marked as exited).",
            )
        }

        // R6-12: Missing/empty prior quarter MUST mark comparison unavailable (NEVER mark everything NEW!)
        val nonEmptyPrior = priorRows?.takeIf { it.isNotEmpty() }
        val canCompare = nonEmptyPrior != null
        val totalLatest = latestRows.sumOf { it.valueThousandsUsd }.coerceAtLeast(1L)
        val totalPrior = nonEmptyPrior?.sumOf { it.valueThousandsUsd }?.coerceAtLeast(1L) ?: 0L
        val priorByCusip = nonEmptyPrior?.associateBy { it.cusip.uppercase() } ?: emptyMap()
        val latestCusips = hashSetOf<String>()

        var newCount = 0
        var incCount = 0
        var decCount = 0
        var exitCount = 0
        var unchangedCount = 0

        val lines = latestRows.map { cur ->
            val key = cur.cusip.uppercase()
            latestCusips += key
            val curWeight = ((cur.valueThousandsUsd.toDouble() / totalLatest.toDouble()) * 10_000.0).roundToInt()
            val prev = if (canCompare) priorByCusip[key] else null
            val prevWeight = if (canCompare && prev != null && totalPrior > 0L) {
                ((prev.valueThousandsUsd.toDouble() / totalPrior.toDouble()) * 10_000.0).roundToInt()
            } else null

            val sharePctX100 = when {
                !canCompare -> null
                prev == null -> null
                prev.shares > 0L -> (((cur.shares - prev.shares).toDouble() / prev.shares.toDouble()) * 10_000.0).roundToInt()
                else -> null
            }
            val weightDelta = when {
                !canCompare -> null
                prevWeight != null -> curWeight - prevWeight
                else -> curWeight
            }

            // R6-14: Classification strictly follows SHARE COUNT (never conflated with weight change!)
            val action = when {
                !canCompare -> "UNCOMPARABLE"
                prev == null -> {
                    newCount += 1; "NEW"
                }
                cur.shares > prev.shares -> {
                    incCount += 1; "INCREASED"
                }
                cur.shares < prev.shares -> {
                    decCount += 1; "DECREASED"
                }
                else -> {
                    unchangedCount += 1; "UNCHANGED"
                }
            }

            Sec13FHoldingLine(
                issuerName = cur.issuerName,
                cusip = cur.cusip,
                valueThousandsUsd = cur.valueThousandsUsd,
                shares = cur.shares,
                weightBps = curWeight,
                prevShares = prev?.shares,
                prevWeightBps = prevWeight,
                shareChangePctX100 = sharePctX100,
                weightDeltaBps = weightDelta,
                actionTag = action,
            )
        }.toMutableList()

        if (nonEmptyPrior != null && totalPrior > 0L) {
            for (p in nonEmptyPrior) {
                if (p.cusip.uppercase() !in latestCusips) {
                    exitCount += 1
                    val pw = ((p.valueThousandsUsd.toDouble() / totalPrior.toDouble()) * 10_000.0).roundToInt()
                    lines += Sec13FHoldingLine(
                        issuerName = p.issuerName,
                        cusip = p.cusip,
                        valueThousandsUsd = 0L,
                        shares = 0L,
                        weightBps = 0,
                        prevShares = p.shares,
                        prevWeightBps = pw,
                        shareChangePctX100 = -10_000,
                        weightDeltaBps = -pw,
                        actionTag = "EXITED",
                    )
                }
            }
        }

        val largestAdd = if (canCompare) lines.filter { (it.weightDeltaBps ?: 0) > 0 }.maxByOrNull { it.weightDeltaBps ?: 0 } else null
        val largestCut = if (canCompare) lines.filter { (it.weightDeltaBps ?: 0) < 0 }.minByOrNull { it.weightDeltaBps ?: 0 } else null

        return Sec13FQuarterlyDetail(
            institution = institution,
            latestFilingDate = latestFilingDate,
            latestReportPeriod = latestReportPeriod,
            priorReportPeriod = if (canCompare) priorReportPeriod else null,
            totalValueThousandsUsd = totalLatest,
            newCount = newCount,
            increasedCount = incCount,
            decreasedCount = decCount,
            exitedCount = exitCount,
            unchangedCount = unchangedCount,
            largestAdd = largestAdd,
            largestCut = largestCut,
            holdings = lines.sortedWith(compareByDescending<Sec13FHoldingLine> { it.weightBps }.thenBy { it.actionTag }),
            dataQuality = DataQuality.CONFIRMED,
            comparisonAvailable = canCompare,
            errorNoteZh = if (!canCompare) "缺少上一可比季度数据，本次仅展示当前持仓明细（无法比较增减）。" else null,
            errorNoteEn = if (!canCompare) "Prior comparable quarter unavailable; showing current holdings only." else null,
            filingUrl = filingUrl ?: institution.secBrowseUrl,
        )
    }

    /**
     * Strict compliant PTR JSON/CSV importer (Round 6 Batch 5):
     * REJECTS incomplete rows missing `personName`, `ticker`, `amountRangeRaw`, or valid `txDateIso`
     * — NEVER fabricates default tickers, dates, or dollar ranges!
     */
    fun importPtrTextStrict(rawText: String): PtrImportResult {
        val trimmed = rawText.trim()
        if (trimmed.isEmpty()) return PtrImportResult(emptyList(), 0)
        var rejected = 0
        val out = mutableListOf<PtrPoliticianTrade>()

        if (trimmed.startsWith("[")) {
            val arr = runCatching { json.parseToJsonElement(trimmed) as? JsonArray }.getOrNull()
                ?: return PtrImportResult(emptyList(), 1)
            fun JsonObject.safeStr(key: String): String? =
                (this[key] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

            arr.forEachIndexed { idx, el ->
                val o = el as? JsonObject
                if (o == null) {
                    rejected += 1
                    return@forEachIndexed
                }
                val person = (o.safeStr("personName") ?: o.safeStr("politician")).orEmpty()
                val ticker = o.safeStr("ticker")?.uppercase().orEmpty()
                val txType = (o.safeStr("txType") ?: o.safeStr("type")).orEmpty()
                val amount = (o.safeStr("amountRangeRaw") ?: o.safeStr("amount")).orEmpty()
                val date = (o.safeStr("txDateIso") ?: o.safeStr("date")).orEmpty()
                if (person.isBlank() || ticker.isBlank() || txType.isBlank() || amount.isBlank() || date.length < 8) {
                    rejected += 1
                    return@forEachIndexed
                }
                val chamber = o.safeStr("chamber").orEmpty().ifBlank { "House" }
                val defaultOfficial = if (chamber.equals("Senate", ignoreCase = true)) {
                    "https://efdsearch.senate.gov/"
                } else {
                    "https://disclosures-clerk.house.gov/"
                }
                val rawUrl = o.safeStr("officialUrl")
                val safeOfficialUrl = if (rawUrl != null && isAllowedOfficialPtrUrl(rawUrl)) {
                    rawUrl
                } else {
                    defaultOfficial
                }
                out += PtrPoliticianTrade(
                    id = o.safeStr("id") ?: "ptr-json-$idx-$ticker-$date",
                    personName = person,
                    chamber = chamber,
                    districtOrState = (o.safeStr("districtOrState") ?: o.safeStr("state")).orEmpty().ifBlank { "US" },
                    party = o.safeStr("party").orEmpty().ifBlank { "—" },
                    ticker = ticker,
                    txType = txType,
                    amountRangeRaw = amount,
                    txDateIso = date,
                    officialUrl = safeOfficialUrl,
                )
            }
            return PtrImportResult(out, rejected)
        }

        // CSV: person,chamber,district,party,ticker,type,amountRange,date
        val lines = trimmed.lines().filter { it.isNotBlank() }
        val dataLines = if (lines.firstOrNull()?.lowercase()?.contains("ticker") == true) lines.drop(1) else lines
        dataLines.forEachIndexed { idx, line ->
            val cols = parseCsvRow(line)
            if (cols.size < 8) {
                rejected += 1
                return@forEachIndexed
            }
            val person = cols[0].trim()
            val chamber = cols[1].trim().ifBlank { "House" }
            val district = cols[2].trim().ifBlank { "US" }
            val party = cols[3].trim().ifBlank { "—" }
            val ticker = cols[4].trim().uppercase()
            val txType = cols[5].trim()
            val amount = cols[6].trim()
            val date = cols[7].trim()
            if (person.isBlank() || ticker.isBlank() || txType.isBlank() || amount.isBlank() || date.length < 8) {
                rejected += 1
                return@forEachIndexed
            }
            out += PtrPoliticianTrade(
                id = "ptr-csv-$idx-$ticker-$date",
                personName = person,
                chamber = chamber,
                districtOrState = district,
                party = party,
                ticker = ticker,
                txType = txType,
                amountRangeRaw = amount,
                txDateIso = date,
                officialUrl = if (chamber.equals("Senate", ignoreCase = true)) {
                    "https://efdsearch.senate.gov/"
                } else {
                    "https://disclosures-clerk.house.gov/"
                },
            )
        }
        return PtrImportResult(out, rejected)
    }

    /** Backwards-compatible wrapper returning imported trades strictly rejecting incomplete rows. */
    fun importPtrText(rawText: String): List<PtrPoliticianTrade> = importPtrTextStrict(rawText).imported

    private fun parseCsvRow(line: String): List<String> {
        val out = mutableListOf<String>()
        val cur = StringBuilder()
        var inQuotes = false
        for (ch in line) {
            when {
                ch == '"' -> inQuotes = !inQuotes
                ch == ',' && !inQuotes -> {
                    out += cur.toString().trim()
                    cur.clear()
                }
                else -> cur.append(ch)
            }
        }
        out += cur.toString().trim()
        return out
    }

    private fun fetchInfoTableRows(cik10: String, accessionNo: String): List<Raw13FPosition> {
        val cikNoPad = cik10.trimStart('0').ifEmpty { "0" }
        val accClean = accessionNo.replace("-", "")
        val idxUrl = "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/index.json"
        val idxRaw = fetchSecText(idxUrl)
        val items = json.parseToJsonElement(idxRaw).jsonObject["directory"]?.jsonObject?.get("item")?.jsonArray.orEmpty()
        val xmlName = items.mapNotNull { it.jsonObject["name"]?.jsonPrimitive?.contentOrNull }
            .firstOrNull { name ->
                name.endsWith(".xml", ignoreCase = true) && !name.equals("primary_doc.xml", ignoreCase = true)
            } ?: return emptyList()
        val xmlRaw = fetchSecText("$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/$xmlName")
        return parse13FInfoTableXml(xmlRaw)
    }

    private fun unavailable13F(inst: Flagship13FInstitution, zh: String, en: String) = Sec13FQuarterlyDetail(
        institution = inst,
        latestFilingDate = null,
        latestReportPeriod = null,
        priorReportPeriod = null,
        totalValueThousandsUsd = 0L,
        newCount = 0,
        increasedCount = 0,
        decreasedCount = 0,
        exitedCount = 0,
        unchangedCount = 0,
        largestAdd = null,
        largestCut = null,
        holdings = emptyList(),
        dataQuality = DataQuality.UNAVAILABLE,
        comparisonAvailable = false,
        errorNoteZh = zh,
        errorNoteEn = en,
        filingUrl = inst.secBrowseUrl,
    )

    private fun fetchSecText(url: String): String {
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_INTEL_POLICY,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "GildstepPersonalResearch/1.0 (contact@gildstep.local)")
            .header("Accept", "application/json, application/xml, text/xml")
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.string().orEmpty()
        }
    }

    companion object {
        /**
         * EXACT 22 live-verified active SEC 13F-HR institutions (`canonical_22_13f.json`), 100% matching Desktop!
         */
        val FLAGSHIP_22_13F: List<Flagship13FInstitution> = listOf(
            // Long-Term Value (7)
            Flagship13FInstitution("0001067983", "伯克希尔·哈撒韦", "Berkshire Hathaway", "沃伦·巴菲特", "Warren Buffett", InstitutionStyle.LONG_TERM_VALUE.key, "超长期护城河与现金流价值投资标杆。", "Flagship long-term value compounder."),
            Flagship13FInstitution("0001709323", "喜马拉雅资本", "Himalaya Capital Management", "李录", "Li Lu", InstitutionStyle.LONG_TERM_VALUE.key, "深度基本面与集中持股价值投资。", "Concentrated deep-value compounder."),
            Flagship13FInstitution("0001759760", "H&H 国际投资", "H&H International Investment", "段永平", "Duan Yongping", InstitutionStyle.LONG_TERM_VALUE.key, "长期聚焦优质商业模式与现金流龙头。", "Long-term concentrated quality compounding."),
            Flagship13FInstitution("0001061768", "鲍波斯特集团", "The Baupost Group", "塞思·卡拉曼", "Seth Klarman", InstitutionStyle.LONG_TERM_VALUE.key, "安全边际导向的价值与困境资产投资。", "Margin-of-safety value investing."),
            Flagship13FInstitution("0000949509", "橡树资本", "Oaktree Capital Management", "霍华德·马克斯", "Howard Marks", InstitutionStyle.LONG_TERM_VALUE.key, "周期逆向思维与信用/困境资产专家。", "Cycle-aware contrarian credit & value leader."),
            Flagship13FInstitution("0000783412", "每日期刊公司", "Daily Journal Corp", "查理·芒格遗产组合", "Charlie Munger Legacy", InstitutionStyle.LONG_TERM_VALUE.key, "高度集中、超低换手的经典价值组合。", "Ultra-concentrated low-turnover value portfolio."),
            Flagship13FInstitution("0001336528", "潘兴广场资本", "Pershing Square Capital Management", "比尔·阿克曼", "Bill Ackman", InstitutionStyle.LONG_TERM_VALUE.key, "高度集中优质大型消费与科技龙头。", "Concentrated quality activist portfolio."),
            // Growth (6)
            Flagship13FInstitution("0002046333", "东方港湾海外基金", "Oriental Harbor Investment Master Fund", "但斌", "Dan Bin", InstitutionStyle.GROWTH.key, "聚焦 AI 算力与全球科技龙头成长投资。", "Global AI infrastructure & secular tech growth."),
            Flagship13FInstitution("0001848138", "景林资产管理", "Greenwoods Asset Management", "蒋锦志团队", "Greenwoods Team", InstitutionStyle.GROWTH.key, "深度基本面研究驱动的全球及中国龙头投资。", "Fundamental research-driven global & China leaders."),
            Flagship13FInstitution("0001762304", "高瓴 HHLR", "HHLR Advisors (Hillhouse)", "张磊团队", "HHLR Team", InstitutionStyle.GROWTH.key, "聚焦科技、医疗与全球创新龙头企业。", "Technology, healthcare & global innovation leaders."),
            Flagship13FInstitution("0001088875", "柏基投资", "Baillie Gifford & Co", "柏基投资团队", "Baillie Gifford", InstitutionStyle.GROWTH.key, "十年周期全球创新成长股长期持有者。", "Long-horizon global innovation growth."),
            Flagship13FInstitution("0001135730", "科图管理", "Coatue Management", "菲利普·拉方特", "Philippe Laffont", InstitutionStyle.GROWTH.key, "科技与半导体产业链深度研究基金。", "Technology & semiconductor growth fund."),
            Flagship13FInstitution("0001697748", "方舟投资", "ARK Investment Management", "凯西·伍德", "Cathie Wood", InstitutionStyle.GROWTH.key, "聚焦人工智能、机器人与颠覆式科技。", "Disruptive innovation & AI growth."),
            // Macro & Multi-Strategy (5)
            Flagship13FInstitution("0001350694", "桥水基金", "Bridgewater Associates", "桥水投委会", "Bridgewater Team", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "全天候宏观资产配置与跨市场轮动。", "All-Weather macro allocation leader."),
            Flagship13FInstitution("0001536411", "杜肯家族办公室", "Duquesne Family Office", "斯坦利·德鲁肯米勒", "Stanley Druckenmiller", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "灵活宏观趋势与 AI 科技龙头配置。", "Flexible macro & secular tech trends."),
            Flagship13FInstitution("0001656456", "阿帕卢萨管理", "Appaloosa Management", "大卫·泰珀", "David Tepper", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "全球科技与跨市场事件驱动周期配置。", "Event-driven & global tech macro."),
            Flagship13FInstitution("0001040273", "第三点基金", "Third Point LLC", "丹尼尔·勒布", "Daniel Loeb", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "事件驱动、科技与信用多策略投资。", "Event-driven equity & credit."),
            Flagship13FInstitution("0001029160", "索罗斯基金管理", "Soros Fund Management", "索罗斯基金团队", "Soros Fund Team", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "全球宏观与事件驱动多策略配置。", "Global macro & opportunistic multi-asset."),
            // Quant & Other (4)
            Flagship13FInstitution("0001037389", "文艺复兴科技", "Renaissance Technologies", "文艺复兴量化团队", "Renaissance Quant Team", InstitutionStyle.QUANT_OTHER.key, "全球量化统计套利与系统化选股先锋。", "Systematic quantitative equity pioneer."),
            Flagship13FInstitution("0001423053", "城堡投资", "Citadel Advisors", "肯·格里芬", "Ken Griffin", InstitutionStyle.QUANT_OTHER.key, "多策略量化、做市与基本面股票平台。", "Multi-strategy quantitative & equities."),
            Flagship13FInstitution("0001179392", "双西格玛投资", "Two Sigma Investments", "Two Sigma 团队", "Two Sigma Team", InstitutionStyle.QUANT_OTHER.key, "数据科学与机器学习驱动量化投资。", "Data-science driven systematic investing."),
            Flagship13FInstitution("0001009207", "德劭基金", "D. E. Shaw & Co", "D. E. Shaw 团队", "D. E. Shaw Team", InstitutionStyle.QUANT_OTHER.key, "全球多资产量化与计算金融先驱。", "Computational finance & multi-strategy."),
        )

        /** Expanded 22-Executive Identity Directory for live SEC EDGAR Form 4 XML drilldown! */
        val DEFAULT_FORM4_DIRECTORY: List<Form4ExecutiveGroup> = listOf(
            Form4ExecutiveGroup("f4-nvda-jensen", "Jen-Hsun Huang (黄仁勋)", "NVDA", "NVIDIA Corporation", "President & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001045810", cik = "0001045810"),
            Form4ExecutiveGroup("f4-aapl-cook", "Timothy D. Cook (蒂姆·库克)", "AAPL", "Apple Inc.", "Chief Executive Officer", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000320193", cik = "0000320193"),
            Form4ExecutiveGroup("f4-msft-nadella", "Satya Nadella (萨提亚·纳德拉)", "MSFT", "Microsoft Corporation", "Chairman & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000789019", cik = "0000789019"),
            Form4ExecutiveGroup("f4-meta-zuck", "Mark Zuckerberg (马克·扎克伯格)", "META", "Meta Platforms, Inc.", "Chairman & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001326801", cik = "0001326801"),
            Form4ExecutiveGroup("f4-amzn-jassy", "Andrew R. Jassy (安迪·贾西)", "AMZN", "Amazon.com, Inc.", "President & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001018724", cik = "0001018724"),
            Form4ExecutiveGroup("f4-googl-pichai", "Sundar Pichai (桑达尔·皮查伊)", "GOOGL", "Alphabet Inc.", "Chief Executive Officer", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001652044", cik = "0001652044"),
            Form4ExecutiveGroup("f4-tsla-musk", "Elon Musk (埃隆·马斯克)", "TSLA", "Tesla, Inc.", "CEO & Director", 0, "M", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001318605", cik = "0001318605"),
            Form4ExecutiveGroup("f4-brk-buffett", "Warren E. Buffett (沃伦·巴菲特)", "BRK.B", "Berkshire Hathaway Inc.", "Chairman & CEO", 0, "G", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001067983", cik = "0001067983"),
            Form4ExecutiveGroup("f4-jpm-dimon", "Jamie Dimon (杰米·戴蒙)", "JPM", "JPMorgan Chase & Co.", "Chairman & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000019617", cik = "0000019617"),
            Form4ExecutiveGroup("f4-amd-su", "Lisa T. Su (苏姿丰)", "AMD", "Advanced Micro Devices, Inc.", "Chair & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000002488", cik = "0000002488"),
            Form4ExecutiveGroup("f4-avgo-tan", "Hock E. Tan (陈福阳)", "AVGO", "Broadcom Inc.", "President & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001730168", cik = "0001730168"),
            Form4ExecutiveGroup("f4-orcl-catz", "Safra A. Catz (萨弗拉·卡茨)", "ORCL", "Oracle Corporation", "Chief Executive Officer", 0, "M", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001341439", cik = "0001341439"),
            Form4ExecutiveGroup("f4-crm-benioff", "Marc Benioff (马克·贝尼奥夫)", "CRM", "Salesforce, Inc.", "Chair & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001108524", cik = "0001108524"),
            Form4ExecutiveGroup("f4-pltr-karp", "Alexander C. Karp (亚历克斯·卡普)", "PLTR", "Palantir Technologies Inc.", "Chief Executive Officer", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001321655", cik = "0001321655"),
            Form4ExecutiveGroup("f4-nflx-sarandos", "Ted Sarandos (泰德·萨兰多斯)", "NFLX", "Netflix, Inc.", "Co-CEO", 0, "M", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0001065280", cik = "0001065280"),
            Form4ExecutiveGroup("f4-lly-ricks", "David A. Ricks (大卫·里克斯)", "LLY", "Eli Lilly and Company", "Chair & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000059478", cik = "0000059478"),
            Form4ExecutiveGroup("f4-wmt-mcmillon", "C. Douglas McMillon (董明伦)", "WMT", "Walmart Inc.", "President & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000104169", cik = "0000104169"),
            Form4ExecutiveGroup("f4-xom-woods", "Darren W. Woods (达伦·伍兹)", "XOM", "Exxon Mobil Corporation", "Chairman & CEO", 0, "A", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000034088", cik = "0000034088"),
            Form4ExecutiveGroup("f4-adbe-narayen", "Shantanu Narayen (山塔努·纳拉延)", "ADBE", "Adobe Inc.", "Chair & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000796343", cik = "0000796343"),
            Form4ExecutiveGroup("f4-bac-moynihan", "Brian T. Moynihan (布莱恩·莫伊尼汉)", "BAC", "Bank of America Corp.", "Chair & CEO", 0, "A", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000070858", cik = "0000070858"),
            Form4ExecutiveGroup("f4-cost-vachris", "Ron M. Vachris (罗恩·瓦克里斯)", "COST", "Costco Wholesale Corp.", "President & CEO", 0, "S", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000909832", cik = "0000909832"),
            Form4ExecutiveGroup("f4-unh-witty", "Andrew Witty (安德鲁·维蒂)", "UNH", "UnitedHealth Group Inc.", "Chief Executive Officer", 0, "P", "SEC 实时 XML", "点击解析 SEC EDGAR 最新 Form 4 XML 持股与变动", "Tap to parse live SEC Form 4 XML holdings & trades", "https://www.sec.gov/edgar/browse/?CIK=0000731766", cik = "0000731766"),
        )

        private val EXTRA_US_TICKER_CIKS: Map<String, String> = mapOf(
            "V" to "0001403161",
            "MA" to "0001141391",
            "QCOM" to "0000804328",
            "INTC" to "0000050863",
            "CSCO" to "0000858877",
            "MU" to "0000723125",
            "AMAT" to "0000006951",
            "UBER" to "0001543151",
            "COIN" to "0001679788",
            "PANW" to "0001327567",
            "CRWD" to "0001535527",
            "GS" to "0000886982",
            "BLK" to "0001364742",
            "DIS" to "0001744489",
            "JNJ" to "0000200406",
            "ABBV" to "0001551152",
        )

        private val FEATURED_HOUSE_LAST_NAMES: Set<String> = setOf(
            "Pelosi", "McCaul", "Khanna", "Gottheimer", "Greene", "Meuser",
            "Hern", "Fallon", "Green", "Crenshaw", "Jackson", "Keating",
        )

        private const val MAX_PTR_PDF_BYTES = 15 * 1024 * 1024

        internal fun isAllowedOfficialPtrUrl(rawUrl: String): Boolean {
            val trimmed = rawUrl.trim()
            return trimmed.startsWith("https://disclosures-clerk.house.gov/", ignoreCase = true) ||
                trimmed.startsWith("https://efdsearch.senate.gov/", ignoreCase = true)
        }

        // `[GS]` is a House PTR asset-type marker (Government Security), whereas `(GS)` is Goldman Sachs!
        private val NON_TICKER_BRACKET_ONLY_TOKENS: Set<String> = setOf("GS")

        private val NON_TICKER_PAREN_TOKENS: Set<String> = setOf(
            "ST", "OP", "OT", "JT", "SP", "DC", "PDF", "PTR", "LLC", "INC", "CORP", "FULL", "PART",
        )

        private val NON_TICKER_BARE_OCR_TOKENS: Set<String> = setOf(
            "OVER", "SALE", "STOCK", "CLASS", "USD", "DATE", "OWNER", "ASSET", "TYPE", "FILED",
            "HOUSE", "CLERK", "NONE", "TOTAL", "BOND", "NOTE", "FUND", "TRUST", "LTD", "BANK",
            "CALL", "PUT", "EXP", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG",
            "SEP", "OCT", "NOV", "DEC", "SHARES", "COMMON", "STATUS", "FILING", "REPORT",
            "MEMBER", "OFFICE", "PERIOD", "ANNUAL", "SIGNED", "PAGE", "YES", "NO", "NA", "TBD",
            "OCR", "ID", "TX", "US", "USA", "THE", "AND", "FOR", "WITH", "FROM", "THIS", "THAT",
            "CAP", "GAIN", "DIV", "INT", "IRA", "EST", "NEW", "OLD", "BUY", "SELL",
        )
    }
}
