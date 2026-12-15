package io.github.suirinx.gildstep.domain.importer

import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import java.time.LocalDate
import kotlin.math.abs

data class OcrCandidateRecord(
    val rowIndex: Int,
    val businessDate: String,
    val eventType: String, // BUY | SELL | DIVIDEND | INTEREST | OPENING_POSITION
    val symbol: String?,
    val market: String?,
    val name: String,
    val currency: String,
    val quantityText: String?,
    val priceText: String?,
    val amountText: String?,
    val quantityScaled: Long?,
    val unitPriceScaled: Long?,
    val grossAmountMinor: Long?,
    val confidence: String, // "high" | "medium" | "low"
    val rawLine: String,
)

data class OcrBrokerParseOutput(
    val candidates: List<OcrCandidateRecord>,
    val csvPreviewText: String,
)

/**
 * Pure offline broker execution slip & holdings screenshot parser aligned with Desktop `ocrParser.ts`.
 * Strictly read-only: outputs structured candidates that funnel into the unified Quick Record
 * confirmation form (Confirm-Once rule; AI Redline #2).
 */
object OcrBrokerParser {

    // Includes BSE 920xxx / 83xxxx / 87xxxx / 43xxxx alongside SSE/SZSE/ETF/Fund 6-digit codes
    private val CN_CODE_RE = Regex("(?<![0-9.])((?:60|68|00|30|51|52|56|58|15|16|11|12|92|83|87|43)\\d{4})(?![0-9.])")
    private val KR_CODE_RE = Regex("(?<![A-Za-z0-9.])(\\d{6}\\.(?:KS|KQ))(?![A-Za-z0-9])", RegexOption.IGNORE_CASE)
    private val JP_CODE_RE = Regex("(?<![A-Za-z0-9.])(\\d{4}\\.T)(?![A-Za-z0-9])", RegexOption.IGNORE_CASE)
    private val HK_CODE_RE = Regex("(?<![0-9.])(0\\d{4})(?:\\.HK)?(?![0-9.])", RegexOption.IGNORE_CASE)
    private val US_TICKER_RE = Regex("\\b([A-Z]{2,5}(?:\\.[A-Z])?)\\b")
    private val DATE_RE = Regex("\\b(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})\\b")
    private val TIME_RE = Regex("\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\b")
    private val PCT_RE = Regex("[+-]?\\d+(?:\\.\\d+)?%")
    private val NUM_RE = Regex("\\b\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?\\b|\\b\\d+(?:\\.\\d+)?\\b")
    private val HEADER_NOISE_RE = Regex("^(?:名称|代码|证券|标的|持仓|市值|盈亏|Name|Symbol|Ticker|Qty|Price)", RegexOption.IGNORE_CASE)
    private val CJK_NAME_RE = Regex("[\\u4e00-\\u9fffA-Za-z0-9·-]{2,24}")

    private val NON_TICKER_WORDS = setOf(
        "BUY", "SELL", "DIV", "USD", "CNY", "HKD", "EUR", "JPY", "GBP", "SGD", "KRW", "RMB",
        "ETF", "NAV", "QTY", "AMT", "FEE", "TAX", "AVG", "COST", "PNL", "TOT", "SUM", "DATE",
        "TIME", "TYPE", "CODE", "NAME", "PRICE", "SHARES", "TOTAL", "STOCK", "FUND", "CASH",
        "HOLD", "OPEN", "CLOSE", "ORDER", "TRADE", "FILL", "FILLED", "STATUS", "SIDE", "MARKET",
    )

    fun parseOcrText(
        rawText: String,
        defaultDateIso: String = LocalDate.now().toString(),
    ): OcrBrokerParseOutput {
        val lines = rawText
            .replace("\r\n", "\n")
            .replace("\r", "\n")
            .split('\n')
            .map { it.trim() }
            .filter { it.isNotEmpty() }

        // Detect an optional slip-level date (e.g. header line "成交日期 2026-05-12")
        val documentDate = lines.firstNotNullOfOrNull { extractDate(it) } ?: defaultDateIso

        val candidates = mutableListOf<OcrCandidateRecord>()
        for (rawLine in lines) {
            if (HEADER_NOISE_RE.containsMatchIn(rawLine) && !rawLine.any { it.isDigit() }) {
                continue
            }

            val lineDate = extractDate(rawLine) ?: documentDate
            val (symbol, market, matchedToken) = extractSymbolAndMarket(rawLine)
            val nums = extractNumbers(rawLine, matchedToken)

            if (symbol == null && nums.size < 2) continue

            var quantityText: String? = null
            var priceText: String? = null
            var amountText: String? = null

            when {
                nums.size >= 3 -> {
                    val n0 = nums[0].toDoubleOrNull() ?: 0.0
                    val n1 = nums[1].toDoubleOrNull() ?: 0.0
                    val n2 = nums[2].toDoubleOrNull() ?: 0.0
                    if (n0 > 0 && n1 > 0 && n2 > 0 && abs(n0 * n1 - n2) / n2 <= 0.05) {
                        quantityText = nums[0]
                        priceText = nums[1]
                        amountText = nums[2]
                    } else if (n0 > 0 && n1 > 0 && n2 > 0 && abs(n1 * n2 - n0) / n0 <= 0.05) {
                        amountText = nums[0]
                        quantityText = nums[1]
                        priceText = nums[2]
                    } else {
                        quantityText = nums[0]
                        priceText = nums[1]
                        amountText = nums[2]
                    }
                }

                nums.size == 2 -> {
                    quantityText = nums[0]
                    priceText = nums[1]
                }

                nums.size == 1 -> {
                    amountText = nums[0]
                }
            }

            val eventType = detectEventType(rawLine)
            val currency = detectCurrency(rawLine, symbol, market)
            val resolvedSymbol = if (symbol != null && market != null) {
                InstrumentIdentityResolver.resolve(symbol, market).displaySymbol
            } else {
                symbol
            }
            val name = extractName(rawLine, resolvedSymbol)

            val qtyScaled = quantityText?.let { (MoneyMath.parseScaledQty(it) as? MoneyParseResult.Ok)?.value }
            val priceScaled = priceText?.let { (MoneyMath.parseScaledPrice(it) as? MoneyParseResult.Ok)?.value }
            val grossMinor = amountText?.let { (MoneyMath.parseMinorUnits(it, currency) as? MoneyParseResult.Ok)?.value }
                ?: if (qtyScaled != null && priceScaled != null) {
                    MoneyMath.calcGrossMinor(qtyScaled, priceScaled, currency)
                } else {
                    null
                }
            val finalAmountText = amountText ?: grossMinor?.let { MoneyMath.formatCanonicalMinor(it, currency) }

            val confidence = when {
                resolvedSymbol != null && nums.size >= 2 -> "high"
                resolvedSymbol != null || nums.size >= 2 -> "medium"
                else -> "low"
            }

            candidates += OcrCandidateRecord(
                rowIndex = candidates.size,
                businessDate = lineDate,
                eventType = eventType,
                symbol = resolvedSymbol,
                market = market,
                name = name,
                currency = currency,
                quantityText = quantityText,
                priceText = priceText,
                amountText = finalAmountText,
                quantityScaled = qtyScaled,
                unitPriceScaled = priceScaled,
                grossAmountMinor = grossMinor,
                confidence = confidence,
                rawLine = rawLine,
            )
        }

        val csvLines = mutableListOf("date,event_type,symbol,quantity,unit_price,gross_amount,currency,note")
        for (row in candidates) {
            csvLines += listOf(
                row.businessDate,
                row.eventType,
                row.symbol.orEmpty(),
                row.quantityText.orEmpty(),
                row.priceText.orEmpty(),
                row.amountText.orEmpty(),
                row.currency,
                "OCR:${row.name}",
            ).joinToString(",") { csvEscape(it) }
        }

        return OcrBrokerParseOutput(
            candidates = candidates,
            csvPreviewText = csvLines.joinToString("\n"),
        )
    }

    private fun extractDate(line: String): String? {
        val m = DATE_RE.find(line) ?: return null
        val y = m.groupValues[1].toIntOrNull() ?: return null
        val mo = m.groupValues[2].toIntOrNull() ?: return null
        val d = m.groupValues[3].toIntOrNull() ?: return null
        return runCatching { LocalDate.of(y, mo, d).toString() }.getOrNull()
    }

    private fun detectEventType(line: String): String {
        val upper = line.uppercase()
        return when {
            Regex("卖出|减仓|\\bSELL\\b|赎回").containsMatchIn(upper) -> "SELL"
            Regex("买入|建仓|加仓|\\bBUY\\b|申购").containsMatchIn(upper) -> "BUY"
            Regex("分红|派息|股息|\\bDIVIDEND\\b|\\bDIV\\b").containsMatchIn(upper) -> "DIVIDEND"
            Regex("利息|\\bINTEREST\\b").containsMatchIn(upper) -> "INTEREST"
            else -> "OPENING_POSITION"
        }
    }

    private fun detectCurrency(line: String, symbol: String?, market: String?): String {
        val upper = line.uppercase()
        return when {
            Regex("KRW|₩|韩元|韩币|\\.(?:KS|KQ)\\b").containsMatchIn(upper) -> "KRW"
            Regex("JPY|JP¥|日元|\\.T\\b").containsMatchIn(upper) -> "JPY"
            Regex("HKD|HK\\$|港币|港元|\\.HK\\b").containsMatchIn(upper) -> "HKD"
            Regex("USD|US\\$|\\$|美元").containsMatchIn(upper) -> "USD"
            Regex("CNY|RMB|¥|￥|人民币").containsMatchIn(upper) -> "CNY"
            market == "KR" -> "KRW"
            market == "JP" -> "JPY"
            market == "HK" -> "HKD"
            market == "US" -> "USD"
            market in setOf("CN_A", "CN_ETF", "CN_OTC_FUND", "GOLD_CN") -> "CNY"
            symbol != null && Regex("^[A-Z]{2,5}(\\.[A-Z])?$").matches(symbol) -> "USD"
            else -> "CNY"
        }
    }

    private fun extractSymbolAndMarket(line: String): Triple<String?, String?, String?> {
        KR_CODE_RE.find(line)?.let { m ->
            return Triple(m.groupValues[1].uppercase(), "KR", m.value)
        }
        JP_CODE_RE.find(line)?.let { m ->
            return Triple(m.groupValues[1].uppercase(), "JP", m.value)
        }
        CN_CODE_RE.find(line)?.let { m ->
            val code = m.groupValues[1]
            val market = when {
                code.startsWith("51") || code.startsWith("52") || code.startsWith("56") ||
                    code.startsWith("58") || code.startsWith("15") || code.startsWith("16") -> "CN_ETF"
                code.startsWith("11") || code.startsWith("12") -> "CN_OTC_FUND"
                else -> "CN_A"
            }
            return Triple(code, market, m.value)
        }
        HK_CODE_RE.find(line)?.let { m ->
            return Triple(m.groupValues[1], "HK", m.value)
        }
        for (m in US_TICKER_RE.findAll(line)) {
            val cand = m.groupValues[1]
            if (cand !in NON_TICKER_WORDS) {
                return Triple(cand, "US", m.value)
            }
        }
        return Triple(null, null, null)
    }

    private fun extractNumbers(line: String, excludeToken: String?): List<String> {
        var working = line
        if (excludeToken != null) {
            working = working.replaceFirst(excludeToken, " ")
        }
        working = DATE_RE.replace(working, " ")
        working = TIME_RE.replace(working, " ")
        working = PCT_RE.replace(working, " ")
        return NUM_RE.findAll(working).map { it.value.replace(",", "") }.toList()
    }

    private fun extractName(line: String, symbol: String?): String {
        for (m in CJK_NAME_RE.findAll(line)) {
            val tok = m.value
            if (tok.any { it in '\u4e00'..'\u9fff' }) {
                val cleaned = tok.replace(Regex("(买入|卖出|持仓|分红|市值|成本)$"), "").trim()
                if (cleaned.length >= 2) return cleaned
            }
        }
        return symbol ?: line.take(24).trim()
    }

    private fun csvEscape(value: String): String =
        if (value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r')) {
            "\"${value.replace("\"", "\"\"")}\""
        } else {
            value
        }
}
