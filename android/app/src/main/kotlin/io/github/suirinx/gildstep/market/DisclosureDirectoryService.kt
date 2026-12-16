package io.github.suirinx.gildstep.market

import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.StringReader
import java.util.concurrent.TimeUnit
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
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
    val weightDeltaBps: Int? = null, // Separate portfolio weight ppt change in bps (e.g. +120 = +1.20 ppt)
    val actionTag: String = "UNCHANGED", // "NEW" | "INCREASED" | "DECREASED" | "EXITED" | "UNCHANGED"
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
    val largestAdd: Sec13FHoldingLine?,
    val largestCut: Sec13FHoldingLine?,
    val holdings: List<Sec13FHoldingLine>,
    val dataQuality: DataQuality,
    val errorNoteZh: String? = null,
    val errorNoteEn: String? = null,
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

/**
 * **22-Institution 13F Directory + XXE-Safe Live SEC EDGAR 13F-HR Parser + Form 4 & Compliant PTR Importer**
 * (Round 5 Batch 4).
 *
 * - Strictly routed through `MARKET_INTEL_POLICY` (`data.sec.gov` / `www.sec.gov`).
 * - Skips `13F-NT` notice filings so only full `13F-HR` holdings reports are compared.
 * - Reports share-count % change AND portfolio weight ppt change separately — never conflating!
 * - PTR supports official reference links + user-imported JSON/CSV disclosures (zero unauthorized scraping!).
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

    /**
     * Fetches the latest two `13F-HR` filings (explicitly skipping `13F-NT`) from SEC EDGAR
     * and computes 4-KPI quarterly diff with separate share-count % vs weight ppt changes.
     */
    suspend fun fetch13FQuarterlyDetail(
        institution: Flagship13FInstitution,
        allowOnline: Boolean = true,
    ): Sec13FQuarterlyDetail = withContext(Dispatchers.IO) {
        if (!allowOnline) {
            return@withContext unavailable13F(
                institution,
                "当前处于离线模式，无法直连 SEC EDGAR 拉取 13F-HR 报告。",
                "Offline mode; unable to fetch live SEC EDGAR 13F-HR filings.",
            )
        }
        val cik10 = institution.cik.trim().padStart(10, '0')
        val subUrl = "$secDataBaseUrl/submissions/CIK$cik10.json"
        val subRaw = runCatching { fetchSecText(subUrl) }.getOrElse { err ->
            return@withContext unavailable13F(
                institution,
                "SEC EDGAR 暂不可达（${err.message?.take(42) ?: "网络异常"}），点击重试。",
                "SEC EDGAR unavailable (${err.message?.take(42) ?: "network error"}).",
            )
        }

        val filings = runCatching { extract13FHRFilingsFromSubmissions(subRaw) }.getOrDefault(emptyList())
        if (filings.isEmpty()) {
            return@withContext unavailable13F(
                institution,
                "未在该 CIK 下找到公开 13F-HR 持仓申报（已自动跳过 13F-NT 通知表）。",
                "No 13F-HR holdings filings found for CIK $cik10 (13F-NT notices skipped).",
            )
        }

        val latest = filings.first()
        val prior = filings.getOrNull(1)

        val latestRows = runCatching { fetchInfoTableRows(cik10, latest.accessionNo) }.getOrDefault(emptyList())
        if (latestRows.isEmpty()) {
            return@withContext unavailable13F(
                institution,
                "已定位到 ${latest.reportDate} 13F-HR 申报，但暂未解析到 XML 持仓明细。",
                "Located ${latest.reportDate} 13F-HR filing, but XML info table could not be parsed.",
            )
        }
        val priorRows = prior?.let { p -> runCatching { fetchInfoTableRows(cik10, p.accessionNo) }.getOrDefault(emptyList()) }

        compute13FDiff(
            institution = institution,
            latestFilingDate = latest.filingDate,
            latestReportPeriod = latest.reportDate,
            priorReportPeriod = prior?.reportDate,
            latestRows = latestRows,
            priorRows = priorRows,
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
            // Strictly accept 13F-HR / 13F-HR/A and SKIP 13F-NT!
            if (form != "13F-HR" && form != "13F-HR/A") continue
            val acc = accs.getOrNull(i)?.jsonPrimitive?.contentOrNull ?: continue
            val fd = fDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty()
            val rd = rDates.getOrNull(i)?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { fd }
            out += Sec13FFilingRef(form = form, accessionNo = acc, filingDate = fd, reportDate = rd)
        }
        return out.distinctBy { it.reportDate }.take(2)
    }

    /**
     * XXE-safe XML parser for SEC 13F Information Table XML (`<infoTable>`).
     * Aggregates duplicate CUSIP lots cleanly (e.g. multiple investment discretion rows).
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

    fun compute13FDiff(
        institution: Flagship13FInstitution,
        latestFilingDate: String?,
        latestReportPeriod: String?,
        priorReportPeriod: String?,
        latestRows: List<Raw13FPosition>,
        priorRows: List<Raw13FPosition>?,
    ): Sec13FQuarterlyDetail {
        val totalLatest = latestRows.sumOf { it.valueThousandsUsd }.coerceAtLeast(1L)
        val totalPrior = priorRows?.sumOf { it.valueThousandsUsd }?.coerceAtLeast(1L) ?: 0L
        val priorByCusip = priorRows.orEmpty().associateBy { it.cusip.uppercase() }
        val latestCusips = hashSetOf<String>()

        var newCount = 0
        var incCount = 0
        var decCount = 0
        var exitCount = 0

        val lines = latestRows.map { cur ->
            val key = cur.cusip.uppercase()
            latestCusips += key
            val curWeight = ((cur.valueThousandsUsd.toDouble() / totalLatest.toDouble()) * 10_000.0).roundToInt()
            val prev = priorByCusip[key]
            val prevWeight = if (prev != null && totalPrior > 0L) {
                ((prev.valueThousandsUsd.toDouble() / totalPrior.toDouble()) * 10_000.0).roundToInt()
            } else null

            val sharePctX100 = when {
                priorRows == null -> null
                prev == null -> null
                prev.shares > 0L -> (((cur.shares - prev.shares).toDouble() / prev.shares.toDouble()) * 10_000.0).roundToInt()
                else -> null
            }
            val weightDelta = if (priorRows != null && prevWeight != null) curWeight - prevWeight else if (priorRows != null && prev == null) curWeight else null

            val action = when {
                priorRows == null -> "UNCHANGED"
                prev == null -> {
                    newCount += 1; "NEW"
                }
                cur.shares > prev.shares -> {
                    incCount += 1; "INCREASED"
                }
                cur.shares < prev.shares -> {
                    decCount += 1; "DECREASED"
                }
                else -> "UNCHANGED"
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

        if (priorRows != null && totalPrior > 0L) {
            for (p in priorRows) {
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

        val largestAdd = lines.filter { (it.weightDeltaBps ?: 0) > 0 }.maxByOrNull { it.weightDeltaBps ?: 0 }
        val largestCut = lines.filter { (it.weightDeltaBps ?: 0) < 0 }.minByOrNull { it.weightDeltaBps ?: 0 }

        return Sec13FQuarterlyDetail(
            institution = institution,
            latestFilingDate = latestFilingDate,
            latestReportPeriod = latestReportPeriod,
            priorReportPeriod = priorReportPeriod,
            totalValueThousandsUsd = totalLatest,
            newCount = newCount,
            increasedCount = incCount,
            decreasedCount = decCount,
            exitedCount = exitCount,
            largestAdd = largestAdd,
            largestCut = largestCut,
            holdings = lines.sortedWith(compareByDescending<Sec13FHoldingLine> { it.weightBps }.thenBy { it.actionTag }),
            dataQuality = DataQuality.CONFIRMED,
        )
    }

    /**
     * Compliant user-imported PTR JSON or CSV parser (strictly zero unauthorized scraping!).
     */
    fun importPtrText(rawText: String): List<PtrPoliticianTrade> {
        val trimmed = rawText.trim()
        if (trimmed.isEmpty()) return emptyList()
        if (trimmed.startsWith("[")) {
            return runCatching {
                val arr = json.parseToJsonElement(trimmed).jsonArray
                arr.mapIndexedNotNull { idx, el ->
                    val o = el as? JsonObject ?: return@mapIndexedNotNull null
                    val person = o["personName"]?.jsonPrimitive?.contentOrNull ?: o["politician"]?.jsonPrimitive?.contentOrNull ?: return@mapIndexedNotNull null
                    val ticker = o["ticker"]?.jsonPrimitive?.contentOrNull?.uppercase() ?: return@mapIndexedNotNull null
                    PtrPoliticianTrade(
                        id = o["id"]?.jsonPrimitive?.contentOrNull ?: "ptr-json-$idx",
                        personName = person.trim(),
                        chamber = o["chamber"]?.jsonPrimitive?.contentOrNull ?: "House",
                        districtOrState = o["districtOrState"]?.jsonPrimitive?.contentOrNull ?: o["state"]?.jsonPrimitive?.contentOrNull ?: "US",
                        party = o["party"]?.jsonPrimitive?.contentOrNull ?: "—",
                        ticker = ticker,
                        txType = o["txType"]?.jsonPrimitive?.contentOrNull ?: o["type"]?.jsonPrimitive?.contentOrNull ?: "Purchase",
                        amountRangeRaw = o["amountRangeRaw"]?.jsonPrimitive?.contentOrNull ?: o["amount"]?.jsonPrimitive?.contentOrNull ?: "$1,001 - $15,000",
                        txDateIso = o["txDateIso"]?.jsonPrimitive?.contentOrNull ?: o["date"]?.jsonPrimitive?.contentOrNull ?: "",
                        officialUrl = o["officialUrl"]?.jsonPrimitive?.contentOrNull ?: "https://disclosures-clerk.house.gov/",
                    )
                }
            }.getOrDefault(emptyList())
        }
        // CSV fallback: person,chamber,district,party,ticker,type,amountRange,date
        val lines = trimmed.lines().filter { it.isNotBlank() }
        val dataLines = if (lines.firstOrNull()?.lowercase()?.contains("ticker") == true) lines.drop(1) else lines
        return dataLines.mapIndexedNotNull { idx, line ->
            val cols = line.split(",").map { it.trim().trim('"') }
            if (cols.size < 6) return@mapIndexedNotNull null
            PtrPoliticianTrade(
                id = "ptr-csv-$idx",
                personName = cols[0],
                chamber = cols.getOrElse(1) { "House" }.ifBlank { "House" },
                districtOrState = cols.getOrElse(2) { "US" }.ifBlank { "US" },
                party = cols.getOrElse(3) { "—" }.ifBlank { "—" },
                ticker = cols[4].uppercase(),
                txType = cols.getOrElse(5) { "Purchase" },
                amountRangeRaw = cols.getOrElse(6) { "$1,001 - $15,000" },
                txDateIso = cols.getOrElse(7) { "" },
                officialUrl = if (cols.getOrElse(1) { "" }.equals("Senate", ignoreCase = true)) {
                    "https://efdsearch.senate.gov/"
                } else {
                    "https://disclosures-clerk.house.gov/"
                },
            )
        }
    }

    fun defaultForm4Directory(): List<Form4ExecutiveGroup> = listOf(
        Form4ExecutiveGroup(
            personId = "f4-nvda-jensen",
            personName = "Jensen Huang",
            companySymbol = "NVDA",
            companyName = "NVIDIA Corporation",
            roleTitle = "President & CEO",
            tradeCount = 1,
            latestActionCode = "S",
            latestDateIso = "2026-09-15",
            summaryZh = "10b5-1 计划减持申报（详见 SEC Form 4 原文）",
            summaryEn = "Rule 10b5-1 scheduled filing (see SEC Form 4 source)",
            secUrl = "https://www.sec.gov/edgar/browse/?CIK=0001045810",
        ),
        Form4ExecutiveGroup(
            personId = "f4-msft-satya",
            personName = "Satya Nadella",
            companySymbol = "MSFT",
            companyName = "Microsoft Corporation",
            roleTitle = "Chairman & CEO",
            tradeCount = 1,
            latestActionCode = "A",
            latestDateIso = "2026-09-02",
            summaryZh = "股权激励归属与税务代扣申报（详见 SEC Form 4 原文）",
            summaryEn = "Equity award vesting & tax withholding filing (see SEC Form 4)",
            secUrl = "https://www.sec.gov/edgar/browse/?CIK=0000789019",
        ),
        Form4ExecutiveGroup(
            personId = "f4-aapl-cook",
            personName = "Tim Cook",
            companySymbol = "AAPL",
            companyName = "Apple Inc.",
            roleTitle = "CEO",
            tradeCount = 1,
            latestActionCode = "M",
            latestDateIso = "2026-10-01",
            summaryZh = "RSU 归属行权申报（详见 SEC Form 4 原文）",
            summaryEn = "RSU vesting conversion filing (see SEC Form 4)",
            secUrl = "https://www.sec.gov/edgar/browse/?CIK=0000320193",
        ),
    )

    fun defaultPtrDirectory(): List<PtrPoliticianTrade> = listOf(
        PtrPoliticianTrade(
            id = "ptr-ref-1",
            personName = "Nancy Pelosi",
            chamber = "House",
            districtOrState = "CA-11",
            party = "D",
            ticker = "NVDA",
            txType = "Purchase",
            amountRangeRaw = "$250,001 - $500,000",
            txDateIso = "2026-06-20",
            officialUrl = "https://disclosures-clerk.house.gov/FinancialDisclosure",
        ),
        PtrPoliticianTrade(
            id = "ptr-ref-2",
            personName = "Tommy Tuberville",
            chamber = "Senate",
            districtOrState = "AL",
            party = "R",
            ticker = "MSFT",
            txType = "Sale",
            amountRangeRaw = "$15,001 - $50,000",
            txDateIso = "2026-07-12",
            officialUrl = "https://efdsearch.senate.gov/search/",
        ),
    )

    private fun fetchInfoTableRows(cik10: String, accessionNo: String): List<Raw13FPosition> {
        val cikNoLeadingZero = cik10.trimStart('0').ifBlank { "0" }
        val accNoDash = accessionNo.replace("-", "")
        val indexUrl = "$secArchiveBaseUrl/Archives/edgar/data/$cikNoLeadingZero/$accNoDash/index.json"
        val idxRaw = fetchSecText(indexUrl)
        val idxRoot = json.parseToJsonElement(idxRaw).jsonObject
        val items = idxRoot["directory"]?.jsonObject?.get("item")?.jsonArray.orEmpty()
        val xmlName = items.mapNotNull { (it as? JsonObject)?.get("name")?.jsonPrimitive?.contentOrNull }
            .firstOrNull { name ->
                val lower = name.lowercase()
                lower.endsWith(".xml") && !lower.contains("primary_doc") && !lower.contains("xsl")
            } ?: return emptyList()
        val xmlUrl = "$secArchiveBaseUrl/Archives/edgar/data/$cikNoLeadingZero/$accNoDash/$xmlName"
        val xmlText = fetchSecText(xmlUrl)
        return parse13FInfoTableXml(xmlText)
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
        largestAdd = null,
        largestCut = null,
        holdings = emptyList(),
        dataQuality = DataQuality.UNAVAILABLE,
        errorNoteZh = zh,
        errorNoteEn = en,
    )

    private fun fetchSecText(url: String): String {
        NetworkPolicies.assertOutboundUrl(
            policy = NetworkPolicyId.MARKET_INTEL_POLICY,
            rawUrl = url,
            options = PolicyValidationOptions(allowLoopbackForTest = allowLoopbackForTest),
        )
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "GildstepOpenSource/1.0 (contact@gildstep.local)")
            .header("Accept", "application/json, application/xml, text/xml")
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.string().orEmpty()
        }
    }

    companion object {
        val FLAGSHIP_22_13F: List<Flagship13FInstitution> = listOf(
            // Long-Term Value (6)
            Flagship13FInstitution("0001067983", "伯克希尔哈撒韦", "Berkshire Hathaway", "沃伦·巴菲特", "Warren Buffett", InstitutionStyle.LONG_TERM_VALUE.key, "超长期护城河与现金流价值投资标杆。", "Flagship long-term value compounder."),
            Flagship13FInstitution("0001709323", "喜马拉雅资本", "Himalaya Capital", "李录", "Li Lu", InstitutionStyle.LONG_TERM_VALUE.key, "深度基本面与集中持股价值投资。", "Concentrated deep-value compounder."),
            Flagship13FInstitution("0001336528", "潘兴广场资本", "Pershing Square", "比尔·阿克曼", "Bill Ackman", InstitutionStyle.LONG_TERM_VALUE.key, "高度集中优质大型消费与科技龙头。", "Concentrated quality activist portfolio."),
            Flagship13FInstitution("0001649339", "赛昂资产管理", "Scion Asset Management", "迈克尔·伯里", "Michael Burry", InstitutionStyle.LONG_TERM_VALUE.key, "逆向深度价值与周期折价机会。", "Contrarian deep-value special situations."),
            Flagship13FInstitution("0001061768", "鲍波斯特集团", "Baupost Group", "塞斯·卡拉曼", "Seth Klarman", InstitutionStyle.LONG_TERM_VALUE.key, "安全边际导向的价值与困境资产投资。", "Margin-of-safety value investing."),
            Flagship13FInstitution("0001166559", "比尔及梅琳达·盖茨信托", "Gates Foundation Trust", "信托管理团队", "Trust Managers", InstitutionStyle.LONG_TERM_VALUE.key, "稳健蓝筹与长期红利复利组合。", "Endowment blue-chip compounding portfolio."),
            // Growth (6)
            Flagship13FInstitution("0001088875", "柏基投资", "Baillie Gifford", "柏基全球成长团队", "Baillie Gifford Team", InstitutionStyle.GROWTH.key, "十年周期全球创新成长股长期持有者。", "Long-horizon global innovation growth."),
            Flagship13FInstitution("0001697748", "方舟投资", "ARK Invest", "凯茜·伍德", "Cathie Wood", InstitutionStyle.GROWTH.key, "聚焦人工智能、机器人与颠覆式科技。", "Disruptive innovation & AI growth."),
            Flagship13FInstitution("0001167483", "老虎环球基金", "Tiger Global", "蔡斯·科尔曼", "Chase Coleman", InstitutionStyle.GROWTH.key, "全球互联网、云计算与软件成长投资。", "Global internet, cloud & software growth."),
            Flagship13FInstitution("0001135730", "科图资本", "Coatue Management", "菲利普·拉丰", "Philippe Laffont", InstitutionStyle.GROWTH.key, "科技与半导体产业链深度研究基金。", "Technology & semiconductor growth fund."),
            Flagship13FInstitution("0001535392", "孤松资本", "Lone Pine Capital", "孤松投研团队", "Lone Pine Team", InstitutionStyle.GROWTH.key, "自下而上高质量成长股多空策略。", "Bottom-up quality growth equities."),
            Flagship13FInstitution("0001568820", "阿尔蒂米特资本", "Altimeter Capital", "布拉德·格斯特纳", "Brad Gerstner", InstitutionStyle.GROWTH.key, "聚焦 AI 基础设施与头部科技平台。", "Concentrated AI & software platforms."),
            // Macro & Multi-Strategy (5)
            Flagship13FInstitution("0001350694", "桥水基金", "Bridgewater Associates", "桥水投委会", "Bridgewater Team", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "全天候宏观资产配置与跨市场轮动。", "All-Weather macro allocation leader."),
            Flagship13FInstitution("0001536411", "杜肯家族办公室", "Duquesne Family Office", "斯坦利·德鲁肯米勒", "Stanley Druckenmiller", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "灵活宏观趋势与 AI 科技龙头配置。", "Flexible macro & secular tech trends."),
            Flagship13FInstitution("0001656456", "阿帕卢萨资产", "Appaloosa Management", "大卫·泰珀", "David Tepper", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "全球科技与中国资产周期配置。", "Event-driven & global tech/China macro."),
            Flagship13FInstitution("0001029160", "索罗斯基金管理", "Soros Fund Management", "唐·菲茨帕特里克", "Dawn Fitzpatrick", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "全球宏观与事件驱动多策略配置。", "Global macro & opportunistic multi-asset."),
            Flagship13FInstitution("0001040273", "第三点基金", "Third Point", "丹·勒布", "Dan Loeb", InstitutionStyle.MACRO_MULTI_STRATEGY.key, "事件驱动、科技与信用多策略投资。", "Event-driven equity & credit."),
            // Quant & Other (5)
            Flagship13FInstitution("0001037389", "文艺复兴科技", "Renaissance Technologies", "量化研究团队", "Quant Research", InstitutionStyle.QUANT_OTHER.key, "全球量化统计套利与系统化选股先锋。", "Systematic quantitative equity pioneer."),
            Flagship13FInstitution("0001423053", "城堡投资", "Citadel Advisors", "肯·格里芬", "Ken Griffin", InstitutionStyle.QUANT_OTHER.key, "多策略量化、做市与基本面股票平台。", "Multi-strategy quantitative & equities."),
            Flagship13FInstitution("0001179392", "双西格玛投资", "Two Sigma Investments", "量化系统团队", "Two Sigma Team", InstitutionStyle.QUANT_OTHER.key, "数据科学与机器学习驱动量化投资。", "Data-science driven systematic investing."),
            Flagship13FInstitution("0001009207", "德劭集团", "D. E. Shaw & Co.", "量化与多策略团队", "D. E. Shaw Team", InstitutionStyle.QUANT_OTHER.key, "全球多资产量化与计算金融先驱。", "Computational finance & multi-strategy."),
            Flagship13FInstitution("0001273087", "千禧管理", "Millennium Management", "伊齐·英格兰德", "Izzy Englander", InstitutionStyle.QUANT_OTHER.key, "全球多团队绝对收益对冲平台。", "Global multi-pod absolute return platform."),
        )
    }
}
