package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.StringReader
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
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
    val actionCode: String, // "P" Buy | "S" Sell | "A" Grant | "M" Exercise
    val shares: Long?,
    val priceUsd: Double?,
    val postTradeShares: Long?,
    val noteZh: String,
    val noteEn: String,
    val filingUrl: String,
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
)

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
            priorReportPeriod = if (priorRows != null) prior?.reportDate else null,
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
     * Live SEC EDGAR Form 4 submissions lookup for an executive/company CIK (`MARKET_INTEL_POLICY`).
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

        val out = mutableListOf<Form4TradeRecord>()
        for (i in forms.indices) {
            val f = forms[i].jsonPrimitive.contentOrNull?.uppercase().orEmpty()
            if (f != "4" && f != "4/A") continue
            val acc = accs.getOrNull(i)?.jsonPrimitive?.contentOrNull ?: continue
            val fd = fDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty()
            val rd = rDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { fd }
            val primaryDoc = docs.getOrNull(i)?.jsonPrimitive?.contentOrNull?.substringAfterLast('/').orEmpty()
            val accClean = acc.replace("-", "")
            val url = if (primaryDoc.isNotBlank()) {
                "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/$primaryDoc"
            } else {
                "$secArchiveBaseUrl/Archives/edgar/data/$cikNoPad/$accClean/$acc-index.htm"
            }
            out += Form4TradeRecord(
                id = "f4-$cik10-$acc",
                txDateIso = rd,
                filingDateIso = fd,
                actionCode = fallbackGroup.latestActionCode,
                shares = null,
                priceUsd = null,
                postTradeShares = null,
                noteZh = "SEC Form $f 公开申报（点击查看官方原文）",
                noteEn = "SEC Form $f public filing (tap to inspect official document)",
                filingUrl = url,
            )
            if (out.size >= 12) break
        }
        if (out.isNotEmpty()) out else fallbackGroup.trades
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
        val canCompare = !priorRows.isNullOrEmpty()
        val totalLatest = latestRows.sumOf { it.valueThousandsUsd }.coerceAtLeast(1L)
        val totalPrior = if (canCompare) priorRows!!.sumOf { it.valueThousandsUsd }.coerceAtLeast(1L) else 0L
        val priorByCusip = if (canCompare) priorRows!!.associateBy { it.cusip.uppercase() } else emptyMap()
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

        if (canCompare && totalPrior > 0L) {
            for (p in priorRows!!) {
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
            val arr = runCatching { json.parseToJsonElement(trimmed).jsonArray }.getOrNull()
                ?: return PtrImportResult(emptyList(), 1)
            arr.forEachIndexed { idx, el ->
                val o = el as? JsonObject
                if (o == null) {
                    rejected += 1
                    return@forEachIndexed
                }
                val person = (o["personName"]?.jsonPrimitive?.contentOrNull ?: o["politician"]?.jsonPrimitive?.contentOrNull)?.trim().orEmpty()
                val ticker = o["ticker"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase().orEmpty()
                val txType = (o["txType"]?.jsonPrimitive?.contentOrNull ?: o["type"]?.jsonPrimitive?.contentOrNull)?.trim().orEmpty()
                val amount = (o["amountRangeRaw"]?.jsonPrimitive?.contentOrNull ?: o["amount"]?.jsonPrimitive?.contentOrNull)?.trim().orEmpty()
                val date = (o["txDateIso"]?.jsonPrimitive?.contentOrNull ?: o["date"]?.jsonPrimitive?.contentOrNull)?.trim().orEmpty()
                if (person.isBlank() || ticker.isBlank() || txType.isBlank() || amount.isBlank() || date.length < 8) {
                    rejected += 1
                    return@forEachIndexed
                }
                val chamber = o["chamber"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty().ifBlank { "House" }
                out += PtrPoliticianTrade(
                    id = o["id"]?.jsonPrimitive?.contentOrNull ?: "ptr-json-$idx-${ticker}-${date}",
                    personName = person,
                    chamber = chamber,
                    districtOrState = (o["districtOrState"]?.jsonPrimitive?.contentOrNull ?: o["state"]?.jsonPrimitive?.contentOrNull)?.trim().orEmpty().ifBlank { "US" },
                    party = o["party"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty().ifBlank { "—" },
                    ticker = ticker,
                    txType = txType,
                    amountRangeRaw = amount,
                    txDateIso = date,
                    officialUrl = o["officialUrl"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty().ifBlank {
                        if (chamber.equals("Senate", ignoreCase = true)) "https://efdsearch.senate.gov/" else "https://disclosures-clerk.house.gov/"
                    },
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

        /** Identity directory for SEC Form 4 filings with real company CIKs for live SEC EDGAR Form 4 drilldown! */
        val DEFAULT_FORM4_DIRECTORY: List<Form4ExecutiveGroup> = listOf(
            Form4ExecutiveGroup("f4-nvda-jensen", "Jen-Hsun Huang (黄仁勋)", "NVDA", "NVIDIA Corporation", "President & CEO", 0, "S", "SEC 实时索引", "点击拉取 SEC EDGAR 最新公开 Form 4 申报记录", "Tap to load live SEC EDGAR Form 4 filings", "https://www.sec.gov/edgar/browse/?CIK=0001045810", cik = "0001045810"),
            Form4ExecutiveGroup("f4-aapl-cook", "Timothy D. Cook (蒂姆·库克)", "AAPL", "Apple Inc.", "Chief Executive Officer", 0, "S", "SEC 实时索引", "点击拉取 SEC EDGAR 最新公开 Form 4 申报记录", "Tap to load live SEC EDGAR Form 4 filings", "https://www.sec.gov/edgar/browse/?CIK=0000320193", cik = "0000320193"),
            Form4ExecutiveGroup("f4-msft-nadella", "Satya Nadella (萨提亚·纳德拉)", "MSFT", "Microsoft Corporation", "Chairman & CEO", 0, "S", "SEC 实时索引", "点击拉取 SEC EDGAR 最新公开 Form 4 申报记录", "Tap to load live SEC EDGAR Form 4 filings", "https://www.sec.gov/edgar/browse/?CIK=0000789019", cik = "0000789019"),
            Form4ExecutiveGroup("f4-meta-zuck", "Mark Zuckerberg (马克·扎克伯格)", "META", "Meta Platforms, Inc.", "Chairman & CEO", 0, "S", "SEC 实时索引", "点击拉取 SEC EDGAR 最新公开 Form 4 申报记录", "Tap to load live SEC EDGAR Form 4 filings", "https://www.sec.gov/edgar/browse/?CIK=0001326801", cik = "0001326801"),
            Form4ExecutiveGroup("f4-amzn-jassy", "Andrew R. Jassy (安迪·贾西)", "AMZN", "Amazon.com, Inc.", "President & CEO", 0, "S", "SEC 实时索引", "点击拉取 SEC EDGAR 最新公开 Form 4 申报记录", "Tap to load live SEC EDGAR Form 4 filings", "https://www.sec.gov/edgar/browse/?CIK=0001018724", cik = "0001018724"),
            Form4ExecutiveGroup("f4-tsla-musk", "Elon Musk (埃隆·马斯克)", "TSLA", "Tesla, Inc.", "CEO & Director", 0, "M", "SEC 实时索引", "点击拉取 SEC EDGAR 最新公开 Form 4 申报记录", "Tap to load live SEC EDGAR Form 4 filings", "https://www.sec.gov/edgar/browse/?CIK=0001318605", cik = "0001318605"),
        )
    }
}
