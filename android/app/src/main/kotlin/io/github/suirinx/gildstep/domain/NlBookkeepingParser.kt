package io.github.suirinx.gildstep.domain

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import java.math.BigDecimal
import java.time.LocalDate

data class ParsedNlDraft(
    val draftKind: String, // "transaction_draft" | "cash_flow_draft" | "journal_note_draft"
    val eventType: String, // "BUY" | "SELL" | "DIVIDEND" | "INTEREST" | "DEPOSIT" | "WITHDRAW" | "NOTE"
    val symbol: String? = null,
    val market: String? = null,
    val quantity: BigDecimal? = null,
    val quantityScaled: Long? = null,
    val unitPrice: BigDecimal? = null,
    val unitPriceScaled: Long? = null,
    val amountMinor: Long = 0L,
    val currency: String = "CNY",
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val eventDate: String,
    val note: String,
    val confidence: Float,
)

/**
 * 100% offline deterministic Chinese + English single-sentence bookkeeping parser.
 * Uses canonical `MoneyMath` scales (`PRICE_SCALE = 1e6`, `QTY_SCALE = 1e8`, JPY/KRW 0-decimal)
 * and recognizes BSE `920xxx`/`8xxxxx`/`43xxxx` codes as `CN_A`.
 */
object NlBookkeepingParser {

    private val ISO_DATE_RE = Regex("(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})")
    private val FEE_RE = Regex("(?:手续费|佣金|费用|fee|commission)\\s*[:：]?\\s*(?:USD|CNY|HKD|EUR|JPY|KRW|HK\\$|US\\$|\\$|¥|￥|₩)?\\s*(\\d+(?:\\.\\d+)?)", RegexOption.IGNORE_CASE)
    private val TAX_RE = Regex("(?:印花税|税费|税|tax)\\s*[:：]?\\s*(?:USD|CNY|HKD|EUR|JPY|KRW|HK\\$|US\\$|\\$|¥|￥|₩)?\\s*(\\d+(?:\\.\\d+)?)", RegexOption.IGNORE_CASE)
    private val PRICE_RE = Regex("(?:价格|单价|均价|成交价|每股|at|@|price)\\s*[:：]?\\s*(?:USD|CNY|HKD|EUR|JPY|KRW|HK\\$|US\\$|\\$|¥|￥|₩)?\\s*(\\d+(?:\\.\\d+)?)", RegexOption.IGNORE_CASE)
    private val QTY_UNIT_RE = Regex("(\\d+(?:\\.\\d+)?)\\s*(?:股|份|手|张|克|盎司|shares?|shs?|units?)", RegexOption.IGNORE_CASE)
    private val ACTION_QTY_RE = Regex("(?:买入|买进|加仓|建仓|定投|卖出|减仓|清仓|buy|bought|sell|sold)\\s+(\\d+(?:\\.\\d+)?)(?=\\s+[A-Za-z0-9]{2,6}\\b)", RegexOption.IGNORE_CASE)
    private val CN_CODE_RE = Regex("(?<![0-9.])((?:51|52|56|58|15|16|60|68|00|30|920\\d|83|87|43)\\d{3,4})(?![0-9.])")
    private val CN_EXACT6_RE = Regex("(?<![0-9.])((?:51|52|56|58|15|16|60|68|00|30|92|83|87|43)\\d{4})(?![0-9.])")
    private val HK_CODE_RE = Regex("(?<![0-9.])(0\\d{4})(?![0-9.])")
    private val US_TICKER_RE = Regex("\\b([A-Z]{1,5})\\b")
    private val AMOUNT_TOKEN_RE = Regex("(?:USD|CNY|RMB|HKD|EUR|GBP|JPY|SGD|KRW|HK\\$|US\\$|\\$|¥|￥|₩)?\\s*(\\d+(?:,\\d{3})*(?:\\.\\d+)?)\\s*(?:万|元|块|美元|美金|港币|港元|人民币|欧元|日元|韩元|USD|CNY|RMB|HKD|EUR|JPY|KRW)?", RegexOption.IGNORE_CASE)

    private val NON_TICKER_WORDS = setOf(
        "BUY", "SELL", "SOLD", "AT", "FOR", "FEE", "TAX", "USD", "CNY", "RMB", "HKD", "EUR",
        "GBP", "JPY", "SGD", "KRW", "NOTE", "DIV", "FROM", "WITH", "ON", "THE", "AND", "ETF",
        "TODAY", "DCA", "CPI", "YTD", "SHS", "UNIT", "CASH", "IN", "OUT", "OF", "TO", "BY",
    )

    fun parse(
        input: String,
        today: LocalDate = LocalDate.now(),
        defaultCurrency: String = "CNY",
    ): ParsedNlDraft {
        val raw = input.trim()
        if (raw.isEmpty()) {
            return ParsedNlDraft(
                draftKind = "journal_note_draft",
                eventType = "NOTE",
                eventDate = today.toString(),
                currency = defaultCurrency,
                note = "",
                confidence = 0.0f,
            )
        }

        val lower = raw.lowercase()
        val eventDate = extractDate(raw, today)
        val (draftKind, eventType) = classifyIntent(raw, lower)

        if (draftKind == "journal_note_draft") {
            val cleanedNote = raw
                .replace(Regex("^(?:复盘|笔记|日记|随笔|note|journal)\\s*[:：]?\\s*", RegexOption.IGNORE_CASE), "")
                .trim()
                .ifEmpty { raw }
            val (sym, mkt) = extractSymbolAndMarket(raw)
            return ParsedNlDraft(
                draftKind = "journal_note_draft",
                eventType = "NOTE",
                symbol = sym,
                market = mkt,
                amountMinor = 0L,
                currency = extractCurrency(raw, mkt, defaultCurrency),
                eventDate = eventDate,
                note = cleanedNote,
                confidence = 0.88f,
            )
        }

        var working = raw
        val feeVal = FEE_RE.find(working)?.let { m ->
            working = working.replaceRange(m.range, " ")
            parseDecimal(m.groupValues[1])
        }
        val taxVal = TAX_RE.find(working)?.let { m ->
            working = working.replaceRange(m.range, " ")
            parseDecimal(m.groupValues[1])
        }
        working = ISO_DATE_RE.replace(working, " ")

        val (symbol, market) = if (draftKind == "transaction_draft") {
            extractSymbolAndMarket(working)
        } else {
            null to null
        }

        val currency = extractCurrency(raw, market, defaultCurrency)

        var amountScanText = working
        if (symbol != null) {
            amountScanText = amountScanText.replaceFirst(symbol, " ")
        }

        var unitPrice: BigDecimal? = null
        PRICE_RE.find(amountScanText)?.let { m ->
            unitPrice = parseDecimal(m.groupValues[1])
            amountScanText = amountScanText.replaceRange(m.range, " ")
        }

        var quantity: BigDecimal? = null
        val qtyUnitMatch = QTY_UNIT_RE.find(amountScanText)
        if (qtyUnitMatch != null) {
            val multiplier = if (qtyUnitMatch.value.contains("手")) BigDecimal(100) else BigDecimal.ONE
            quantity = parseDecimal(qtyUnitMatch.groupValues[1])?.multiply(multiplier)
            amountScanText = amountScanText.replaceRange(qtyUnitMatch.range, " ")
        } else if (eventType == "BUY" || eventType == "SELL") {
            ACTION_QTY_RE.find(working)?.let { m ->
                quantity = parseDecimal(m.groupValues[1])
                amountScanText = amountScanText.replaceFirst(m.groupValues[1], " ")
            }
        }

        val qtyScaled = quantity?.let { (MoneyMath.parseScaledQty(it.toPlainString()) as? MoneyParseResult.Ok)?.value }
        val priceScaled = unitPrice?.let { (MoneyMath.parseScaledPrice(it.toPlainString()) as? MoneyParseResult.Ok)?.value }

        val explicitAmount = extractPrimaryAmount(amountScanText)
        val computedMinor = when {
            (eventType == "BUY" || eventType == "SELL") && qtyScaled != null && priceScaled != null ->
                MoneyMath.calcGrossMinor(qtyScaled, priceScaled, currency)

            explicitAmount != null ->
                (MoneyMath.parseMinorUnits(explicitAmount.toPlainString(), currency) as? MoneyParseResult.Ok)?.value ?: 0L

            else -> 0L
        }

        val feeMinor = feeVal?.let {
            (MoneyMath.parseMinorUnits(it.toPlainString(), currency) as? MoneyParseResult.Ok)?.value
        } ?: 0L
        val taxMinor = taxVal?.let {
            (MoneyMath.parseMinorUnits(it.toPlainString(), currency) as? MoneyParseResult.Ok)?.value
        } ?: 0L

        val confidence = computeConfidence(
            draftKind = draftKind,
            eventType = eventType,
            symbol = symbol,
            quantity = quantity,
            unitPrice = unitPrice,
            amountMinor = computedMinor,
        )

        return ParsedNlDraft(
            draftKind = draftKind,
            eventType = eventType,
            symbol = symbol,
            market = market,
            quantity = quantity,
            quantityScaled = qtyScaled,
            unitPrice = unitPrice,
            unitPriceScaled = priceScaled,
            amountMinor = computedMinor,
            currency = currency,
            feeMinor = feeMinor,
            taxMinor = taxMinor,
            eventDate = eventDate,
            note = raw,
            confidence = confidence,
        )
    }

    private fun classifyIntent(raw: String, lower: String): Pair<String, String> {
        if (Regex("^(?:复盘|笔记|日记|随笔|note|journal)\\b", RegexOption.IGNORE_CASE).containsMatchIn(raw) ||
            raw.startsWith("复盘") || raw.startsWith("笔记")
        ) {
            return "journal_note_draft" to "NOTE"
        }
        return when {
            containsAny(lower, "卖出", "减仓", "清仓", "sell", "sold") -> "transaction_draft" to "SELL"
            containsAny(lower, "买入", "买进", "加仓", "建仓", "定投", "buy", "bought") -> "transaction_draft" to "BUY"
            containsAny(lower, "分红", "股息", "派息", "dividend") -> "transaction_draft" to "DIVIDEND"
            containsAny(lower, "利息", "interest") -> "transaction_draft" to "INTEREST"
            containsAny(lower, "转出", "取现", "提现", "取出", "withdraw", "withdrawal") -> "cash_flow_draft" to "WITHDRAW"
            containsAny(lower, "转入", "存入", "入金", "充值", "deposit") -> "cash_flow_draft" to "DEPOSIT"
            containsAny(lower, "复盘", "笔记", "note", "journal") -> "journal_note_draft" to "NOTE"
            else -> "journal_note_draft" to "NOTE"
        }
    }

    private fun extractDate(raw: String, today: LocalDate): String {
        ISO_DATE_RE.find(raw)?.let { m ->
            val y = m.groupValues[1].toIntOrNull()
            val mo = m.groupValues[2].toIntOrNull()
            val d = m.groupValues[3].toIntOrNull()
            if (y != null && mo != null && d != null) {
                runCatching { return LocalDate.of(y, mo, d).toString() }
            }
        }
        val lower = raw.lowercase()
        return when {
            raw.contains("前天") -> today.minusDays(2).toString()
            raw.contains("昨天") || lower.contains("yesterday") -> today.minusDays(1).toString()
            else -> today.toString()
        }
    }

    private fun extractSymbolAndMarket(text: String): Pair<String?, String?> {
        CN_EXACT6_RE.find(text)?.let { m ->
            val code = m.groupValues[1]
            val market = when {
                code.startsWith("51") || code.startsWith("52") || code.startsWith("56") ||
                    code.startsWith("58") || code.startsWith("15") || code.startsWith("16") -> "CN_ETF"
                else -> "CN_A"
            }
            return code to market
        }
        HK_CODE_RE.find(text)?.let { m ->
            return m.groupValues[1] to "HK"
        }
        for (m in US_TICKER_RE.findAll(text)) {
            val candidate = m.groupValues[1]
            if (candidate !in NON_TICKER_WORDS && candidate.length in 1..5) {
                return candidate to "US"
            }
        }
        return null to null
    }

    private fun extractCurrency(raw: String, market: String?, defaultCurrency: String): String {
        val lower = raw.lowercase()
        return when {
            raw.contains("港币") || raw.contains("港元") || lower.contains("hkd") || lower.contains("hk$") -> "HKD"
            raw.contains("美元") || raw.contains("美金") || lower.contains("usd") || lower.contains("us$") || raw.contains('$') -> "USD"
            raw.contains("欧元") || lower.contains("eur") || raw.contains('€') -> "EUR"
            raw.contains("英镑") || lower.contains("gbp") || raw.contains('£') -> "GBP"
            raw.contains("日元") || lower.contains("jpy") -> "JPY"
            raw.contains("新元") || raw.contains("坡币") || lower.contains("sgd") -> "SGD"
            raw.contains("韩元") || lower.contains("krw") || raw.contains('₩') -> "KRW"
            raw.contains("人民币") || raw.contains("元") || raw.contains("块") || lower.contains("cny") || lower.contains("rmb") || raw.contains('¥') || raw.contains('￥') -> "CNY"
            market == "US" -> "USD"
            market == "HK" -> "HKD"
            market == "CN_A" || market == "CN_ETF" || market == "CN_OTC_FUND" || market == "GOLD_CN" -> "CNY"
            else -> defaultCurrency
        }
    }

    private fun extractPrimaryAmount(text: String): BigDecimal? {
        val matches = AMOUNT_TOKEN_RE.findAll(text).toList()
        if (matches.isEmpty()) return null
        val prioritized = matches.firstOrNull { m ->
            val v = m.value.lowercase()
            v.contains("万") || v.contains("元") || v.contains("块") || v.contains("$") ||
                v.contains("¥") || v.contains("￥") || v.contains("₩") || v.contains("usd") ||
                v.contains("cny") || v.contains("hkd") || v.contains("jpy") || v.contains("krw") ||
                v.contains("美元") || v.contains("港币") || v.contains("人民币") || v.contains("日元") || v.contains("韩元")
        } ?: matches.first()

        val num = parseDecimal(prioritized.groupValues[1]) ?: return null
        return if (prioritized.value.contains("万")) num.multiply(BigDecimal(10_000)) else num
    }

    private fun parseDecimal(raw: String): BigDecimal? = try {
        BigDecimal(raw.replace(",", "").trim())
    } catch (_: Exception) {
        null
    }

    private fun computeConfidence(
        draftKind: String,
        eventType: String,
        symbol: String?,
        quantity: BigDecimal?,
        unitPrice: BigDecimal?,
        amountMinor: Long,
    ): Float = when (draftKind) {
        "transaction_draft" -> when (eventType) {
            "BUY", "SELL" -> {
                var score = 0.45f
                if (symbol != null) score += 0.20f
                if (quantity != null) score += 0.15f
                if (unitPrice != null) score += 0.15f
                if (amountMinor > 0L) score += 0.05f
                score.coerceAtMost(0.98f)
            }

            else -> {
                var score = 0.55f
                if (amountMinor > 0L) score += 0.30f
                if (symbol != null) score += 0.10f
                score.coerceAtMost(0.95f)
            }
        }

        "cash_flow_draft" -> if (amountMinor > 0L) 0.92f else 0.50f
        else -> 0.85f
    }

    private fun containsAny(haystack: String, vararg needles: String): Boolean =
        needles.any { needle ->
            if (needle.all { it.isLetter() && it.code < 128 }) {
                Regex("\\b${Regex.escape(needle)}\\b", RegexOption.IGNORE_CASE).containsMatchIn(haystack)
            } else {
                haystack.contains(needle)
            }
        }
}
