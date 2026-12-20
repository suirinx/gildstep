package io.github.suirinx.gildstep.domain.importer

import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import java.time.LocalDate
import kotlin.math.abs
import kotlinx.serialization.Serializable

enum class BuiltinCsvPresetId(
    val id: String,
    val displayNameZh: String,
    val displayNameEn: String,
    val defaultInstitutionCode: String,
    val defaultCurrency: String,
) {
    GENERIC("generic", "通用 CSV / TSV", "Generic CSV / TSV", "GENERIC", "CNY"),
    FUTU_CN("futu_cn", "富途牛牛 / moomoo", "Futu / moomoo", "FUTU", "HKD"),
    TIGER_BROKERS("tiger_brokers", "老虎证券 (Tiger Trade)", "Tiger Brokers", "TIGER", "USD"),
    IBKR_ACTIVITY("ibkr_activity", "盈透证券 (IBKR)", "Interactive Brokers (IBKR)", "IBKR", "USD"),
    SCHWAB_CSV("schwab_csv", "嘉信理财 (Charles Schwab)", "Charles Schwab", "SCHWAB", "USD"),
    CN_BROKER_GB("cn_broker_gb", "A股通用交割单", "China A-Share Broker Slip", "CN_BROKER", "CNY"),
    EASTMONEY_CN("eastmoney_cn", "东方财富证券", "Eastmoney Securities", "EASTMONEY", "CNY"),
    TONGHUASHUN_CN("tonghuashun_cn", "同花顺 (10jqka)", "Tonghuashun (10jqka)", "THS_10JQKA", "CNY"),
    TIANTIAN_FUND("tiantian_fund", "天天基金", "Tiantian Fund (OTC)", "TIANTIAN_FUND", "CNY"),
    ALIPAY_FUND("alipay_fund", "支付宝 / 蚂蚁财富", "Alipay Wealth Fund", "ALIPAY_FUND", "CNY"),
    OKX_SPOT("okx_spot", "OKX 现货", "OKX Spot", "OKX", "USD"),
    BINANCE_SPOT("binance_spot", "Binance 现货", "Binance Spot", "BINANCE", "USD"),
    SNOWBALL_X("snowball_x", "雪盈证券 (Snowball X)", "Snowball X Securities", "SNOWBALL_X", "USD"),
    HUATAI_CN("huatai_cn", "华泰证券 (涨乐财富通)", "Huatai Securities (ZLCFT)", "HUATAI_CN", "CNY"),
    CMB_SEC_CN("cmb_sec_cn", "招商证券 (智远一户通)", "China Merchants Securities", "CMB_SEC_CN", "CNY"),
    CITIC_CN("citic_cn", "中信证券 (信e投)", "CITIC Securities", "CITIC_CN", "CNY"),
    WECHAT_LCT("wechat_lct", "微信理财通", "WeChat Wealth (Licaitong)", "WECHAT_LCT", "CNY"),
    DANJUAN_FUND("danjuan_fund", "蛋卷基金 / 雪球基金", "Danjuan & Xueqiu Fund", "DANJUAN_FUND", "CNY"),
}

@Serializable
data class CustomCsvColumnMapping(
    val eventDateCol: Int = -1,
    val eventTypeCol: Int = -1,
    val symbolCol: Int = -1,
    val quantityCol: Int = -1,
    val unitPriceCol: Int = -1,
    val grossAmountCol: Int = -1,
    val feeCol: Int = -1,
    val taxCol: Int = -1,
    val currencyCol: Int = -1,
    val externalTxIdCol: Int = -1,
    val noteCol: Int = -1,
    val txFxRateCol: Int = -1,
    val defaultMarket: String? = null,
    val defaultCurrency: String = "CNY",
    val institutionCode: String = "CUSTOM",
)

data class DelimitedTable(
    val headers: List<String>,
    val rows: List<List<String>>,
    val delimiter: Char,
)

data class PresetDetectionResult(
    val presetId: BuiltinCsvPresetId,
    val confidence: String, // "high" | "medium" | "low"
    val reason: String,
)

data class NormalizedCsvRow(
    val rowIndex: Int,
    val businessDate: String,
    val eventType: String,
    val rawEventType: String,
    val symbol: String,
    val market: String?,
    val quantityScaled: Long,
    val unitPriceScaled: Long,
    val grossAmountMinor: Long,
    val feeMinor: Long,
    val taxMinor: Long,
    val currency: String,
    val externalTxId: String?,
    val note: String?,
    val explicitTxFxRateMicros: Long?,
    val institutionCode: String,
    val rawRow: List<String>,
)

data class RejectedCsvRow(
    val rowIndex: Int,
    val errorCode: String,
    val errorField: String,
    val errorMessage: String,
    val rawRow: List<String>,
)

data class CsvNormalizationOutput(
    val presetId: String,
    val headers: List<String>,
    val normalizedRows: List<NormalizedCsvRow>,
    val rejectedRows: List<RejectedCsvRow>,
    val warnings: List<String>,
)

/**
 * Full Kotlin port of Desktop `importPresets.ts` + `brokerParserSchwab.ts` + custom `csv_import_presets` mapping.
 *
 * Enforces all financial redlines:
 * - `PRICE_SCALE = 1e6`, `QTY_SCALE = 1e8`, JPY/KRW 0-decimal
 * - BSE `920xxx -> BJ`
 * - Rejects options/futures/derivatives on spot ledger
 * - Strictly rejects USDT/USDC stablecoin quotes masquerading as USD fiat!
 */
object CsvImportPresets {

    private val VALID_FIAT = setOf("CNY", "USD", "HKD", "EUR", "GBP", "SGD", "JPY", "KRW")
    private val STABLECOINS_OR_CRYPTO = setOf(
        "USDT", "USDC", "FDUSD", "BUSD", "TUSD", "DAI", "USDE", "USDD", "PYUSD", "UST",
        "BTC", "ETH", "BNB", "OKB", "SOL", "TRX", "XRP",
    )
    private val ORDERED_CRYPTO_QUOTES = listOf(
        "FDUSD", "PYUSD", "USDT", "USDC", "BUSD", "TUSD", "USDE", "USDD", "USTC",
        "USD", "EUR", "GBP", "SGD", "HKD", "JPY", "KRW", "CNY", "DAI", "UST", "BTC", "ETH", "BNB", "OKB", "SOL",
    )

    private val CURRENCY_ALIASES = mapOf(
        "CNY" to "CNY", "RMB" to "CNY", "人民币" to "CNY", "元" to "CNY", "RMB(元)" to "CNY",
        "USD" to "USD", "美元" to "USD", "美金" to "USD", "US$" to "USD",
        "HKD" to "HKD", "港币" to "HKD", "港元" to "HKD", "HK$" to "HKD",
        "EUR" to "EUR", "欧元" to "EUR",
        "JPY" to "JPY", "日元" to "JPY",
        "GBP" to "GBP", "英镑" to "GBP",
        "SGD" to "SGD", "新加坡元" to "SGD", "新币" to "SGD",
        "KRW" to "KRW", "韩元" to "KRW", "韩币" to "KRW", "₩" to "KRW", "KR₩" to "KRW",
    )

    private val EVENT_ALIASES = mapOf(
        "买入" to "BUY", "证券买入" to "BUY", "申购" to "BUY", "买" to "BUY", "BUY" to "BUY",
        "BOT" to "BUY", "ETF申购" to "BUY", "定投申购" to "BUY", "REINVEST SHARES" to "BUY",
        "卖出" to "SELL", "证券卖出" to "SELL", "赎回" to "SELL", "卖" to "SELL", "SELL" to "SELL",
        "SLD" to "SELL", "ETF赎回" to "SELL",
        "分红" to "DIVIDEND", "现金分红" to "DIVIDEND", "现金股息" to "DIVIDEND", "股息" to "DIVIDEND",
        "红利入账" to "DIVIDEND", "派息" to "DIVIDEND", "DIVIDEND" to "DIVIDEND", "QUALIFIED DIVIDEND" to "DIVIDEND",
        "CASH DIVIDEND" to "DIVIDEND",
        "利息" to "INTEREST", "INTEREST" to "INTEREST",
        "红利再投" to "DRIP", "红利再投资" to "DRIP", "DRIP" to "DRIP",
        "手续费" to "FEE", "佣金" to "FEE", "税费" to "FEE", "FEE" to "FEE",
        "拆股" to "SPLIT", "送转" to "SPLIT", "送股" to "SPLIT", "SPLIT" to "SPLIT",
        "银证转入" to "DEPOSIT", "资金转入" to "DEPOSIT", "转入" to "DEPOSIT", "入金" to "DEPOSIT",
        "存入" to "DEPOSIT", "DEPOSIT" to "DEPOSIT", "WIRE RECEIVED" to "DEPOSIT",
        "银证转出" to "WITHDRAW", "资金转出" to "WITHDRAW", "转出" to "WITHDRAW", "出金" to "WITHDRAW",
        "取出" to "WITHDRAW", "WITHDRAW" to "WITHDRAW", "WITHDRAWAL" to "WITHDRAW", "WIRE SENT" to "WITHDRAW",
        "期初持仓" to "OPENING_POSITION", "OPENING_POSITION" to "OPENING_POSITION",
        "申购扣款" to "FUND_SUBSCRIBE_PENDING", "申购申请" to "FUND_SUBSCRIBE_PENDING",
        "份额确认" to "FUND_SUBSCRIBE_CONFIRM", "申购确认" to "FUND_SUBSCRIBE_CONFIRM",
    )

    private val SYMBOL_OPTIONAL_EVENTS = setOf(
        "DEPOSIT", "WITHDRAW", "REPAYMENT", "FEE", "TRANSFER_INTERNAL", "TRANSFER_EXTERNAL", "INTEREST",
    )

    fun parseDelimitedTable(rawText: String, forcedDelimiter: Char? = null): DelimitedTable {
        val text = rawText.removePrefix("\uFEFF")
        if (text.isBlank()) return DelimitedTable(emptyList(), emptyList(), forcedDelimiter ?: ',')
        val delimiter = forcedDelimiter ?: detectDelimiter(text)
        val records = parseWithDelimiter(text, delimiter)
        if (records.isEmpty()) return DelimitedTable(emptyList(), emptyList(), delimiter)
        return DelimitedTable(
            headers = records.first(),
            rows = records.drop(1),
            delimiter = delimiter,
        )
    }

    fun detectPreset(
        headers: List<String>,
        sampleRows: List<List<String>> = emptyList(),
    ): PresetDetectionResult {
        val normSet = headers.map { normalizeKey(it) }.toSet()
        fun hasAny(vararg keys: String): Boolean = keys.any { normalizeKey(it) in normSet }

        val first = headers.firstOrNull()?.trim().orEmpty()
        val second = headers.getOrNull(1)?.trim().orEmpty()

        // 1. IBKR Activity Statement
        val isIbkrMulti = (first in setOf("Statement", "Trades", "Dividends", "Deposits & Withdrawals")) &&
            (second in setOf("Header", "Data") || sampleRows.any {
                it.firstOrNull()?.trim() in setOf("Trades", "Dividends", "Deposits & Withdrawals") &&
                    it.getOrNull(1)?.trim() in setOf("Header", "Data")
            })
        val isIbkrFlat = hasAny("Asset Category", "DataDiscriminator", "T. Price", "Comm/Fee", "FXRateToBase") &&
            hasAny("Symbol", "Date/Time", "Proceeds", "Quantity")
        if (isIbkrMulti || isIbkrFlat) {
            return PresetDetectionResult(BuiltinCsvPresetId.IBKR_ACTIVITY, "high", "Matched IBKR Activity columns")
        }

        // 2. Charles Schwab Transactions CSV
        if (hasAny("Fees & Comm") && hasAny("Action") && hasAny("Symbol") && hasAny("Amount")) {
            return PresetDetectionResult(BuiltinCsvPresetId.SCHWAB_CSV, "high", "Matched Charles Schwab Transactions columns")
        }

        // 3. OKX Spot
        if (hasAny("instId", "billId", "ordId", "subType", "fillPx", "fillSz", "feeCcy") ||
            (hasAny("交易品种", "产品类型") && hasAny("手续费币种", "订单ID", "账单ID"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.OKX_SPOT, "high", "Matched OKX Spot columns")
        }

        // 4. Binance Spot
        if ((hasAny("Date(UTC)") && hasAny("Pair", "Market") && hasAny("Executed", "Amount", "Total")) ||
            (hasAny("UTC_Time") && hasAny("Operation") && hasAny("Coin") && hasAny("Change")) ||
            (hasAny("交易对") && hasAny("成交额") && hasAny("手续费币种", "手续费") && hasAny("方向"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.BINANCE_SPOT, "high", "Matched Binance Spot columns")
        }

        // 5. WeChat Wealth (Licaitong)
        if (hasAny("理财通单号") ||
            (hasAny("产品代码") && hasAny("交易金额(元)") && hasAny("确认份额", "确认净值"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.WECHAT_LCT, "high", "Matched WeChat Wealth (Licaitong) columns")
        }

        // 6. Danjuan / Xueqiu Fund
        if (hasAny("蛋卷单号") ||
            (hasAny("基金代码") && hasAny("组合名称") && hasAny("下单金额(元)", "确认金额(元)"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.DANJUAN_FUND, "high", "Matched Danjuan / Xueqiu Fund columns")
        }

        // 7. Tiantian Fund
        if (hasAny("基金代码") && hasAny("交易渠道", "确认金额(元)", "确认份额(份)", "手续费(元)", "订单状态", "净值日期")) {
            return PresetDetectionResult(BuiltinCsvPresetId.TIANTIAN_FUND, "high", "Matched Tiantian Fund columns")
        }

        // 8. Alipay Fund
        if (hasAny("基金代码", "产品代码", "理财代码") &&
            hasAny("确认份额", "确认净值", "申请金额", "确认金额", "交易状态", "支付宝交易号")
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.ALIPAY_FUND, "high", "Matched Alipay Wealth Fund columns")
        }

        // 9. Snowball X Securities
        if (hasAny("雪盈佣金") ||
            (hasAny("标的类别") && hasAny("平台费") && hasAny("监管费") && hasAny("股票代码"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.SNOWBALL_X, "high", "Matched Snowball X Securities columns")
        }

        // 10. Tiger Brokers
        if ((hasAny("SEC费", "SEC Fee", "清算费", "Clearing Fee", "交易类别", "Sec Type", "结算币种") &&
                hasAny("标的", "Symbol", "代码", "股票代码")) ||
            (hasAny("Trade Time", "Trade Date", "成交时间") && hasAny("Action", "交易方向") &&
                hasAny("Platform Fee", "平台费", "Trade Price", "Commission"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.TIGER_BROKERS, "high", "Matched Tiger Brokers columns")
        }

        // 11. Futu / moomoo
        if (hasAny("平台使用费", "交收费", "交易系统使用费", "合计费用", "Platform Fee", "Settlement Fee") ||
            (hasAny("方向", "买卖方向", "Side", "Direction") && hasAny("市场", "交易市场", "Market") && hasAny("代码", "股票代码", "Code", "Symbol"))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.FUTU_CN, "high", "Matched Futu / moomoo columns")
        }

        // 12. Huatai Securities (ZLCFT)
        if (hasAny("证券代码") &&
            ((hasAny("净佣金") && hasAny("规费")) || (hasAny("净佣金") && hasAny("资金账号") && hasAny("发生金额")))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.HUATAI_CN, "high", "Matched Huatai Securities columns")
        }

        // 13. China Merchants Securities (CMB)
        if (hasAny("证券代码") &&
            ((hasAny("业务标志") && hasAny("交收编号", "清算金额")) ||
                (hasAny("交收编号") && hasAny("经手费") && hasAny("证管费")))
        ) {
            return PresetDetectionResult(BuiltinCsvPresetId.CMB_SEC_CN, "high", "Matched China Merchants Securities columns")
        }

        // 14. CITIC Securities
        if (hasAny("证券代码") && hasAny("交割日期") && hasAny("标准佣金", "市场名称")) {
            return PresetDetectionResult(BuiltinCsvPresetId.CITIC_CN, "high", "Matched CITIC Securities columns")
        }

        // 15. Eastmoney Securities
        if (hasAny("证券代码") && (hasAny("资金发生数", "席位代码") || (hasAny("股东代码") && hasAny("买卖标志", "业务名称")))) {
            return PresetDetectionResult(BuiltinCsvPresetId.EASTMONEY_CN, "high", "Matched Eastmoney Securities columns")
        }

        // 16. Tonghuashun 10jqka
        if (hasAny("证券代码") && (hasAny("股东账户", "交易所名称", "资金账号") || (hasAny("成交均价") && hasAny("操作")))) {
            return PresetDetectionResult(BuiltinCsvPresetId.TONGHUASHUN_CN, "high", "Matched Tonghuashun 10jqka columns")
        }

        // 17. Generic CN Broker
        if (hasAny("发生日期", "成交日期", "交割日期") && hasAny("证券代码") && hasAny("业务名称", "买卖标志", "业务标志", "业务类型", "操作")) {
            return PresetDetectionResult(BuiltinCsvPresetId.CN_BROKER_GB, "high", "Matched China A-share broker columns")
        }

        return PresetDetectionResult(BuiltinCsvPresetId.GENERIC, "low", "Fallback to generic CSV/TSV column mapping")
    }

    fun normalizeTable(
        presetId: BuiltinCsvPresetId,
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String? = null,
    ): CsvNormalizationOutput = when (presetId) {
        BuiltinCsvPresetId.IBKR_ACTIVITY -> normalizeIbkr(headers, rows, defaultCurrency ?: "USD")
        BuiltinCsvPresetId.SCHWAB_CSV -> normalizeSchwab(headers, rows, defaultCurrency ?: "USD")
        BuiltinCsvPresetId.FUTU_CN -> normalizeFutuOrTiger(presetId, headers, rows, defaultCurrency ?: "HKD")
        BuiltinCsvPresetId.TIGER_BROKERS,
        BuiltinCsvPresetId.SNOWBALL_X,
        -> normalizeFutuOrTiger(presetId, headers, rows, defaultCurrency ?: "USD")
        BuiltinCsvPresetId.CN_BROKER_GB,
        BuiltinCsvPresetId.EASTMONEY_CN,
        BuiltinCsvPresetId.TONGHUASHUN_CN,
        BuiltinCsvPresetId.HUATAI_CN,
        BuiltinCsvPresetId.CMB_SEC_CN,
        BuiltinCsvPresetId.CITIC_CN,
        -> normalizeCnBroker(presetId, headers, rows, defaultCurrency ?: "CNY")
        BuiltinCsvPresetId.TIANTIAN_FUND,
        BuiltinCsvPresetId.ALIPAY_FUND,
        BuiltinCsvPresetId.WECHAT_LCT,
        BuiltinCsvPresetId.DANJUAN_FUND,
        -> normalizeOtcFund(presetId, headers, rows, defaultCurrency ?: "CNY")
        BuiltinCsvPresetId.OKX_SPOT -> normalizeCryptoSpot(presetId, headers, rows, defaultCurrency ?: "USD")
        BuiltinCsvPresetId.BINANCE_SPOT -> normalizeCryptoSpot(presetId, headers, rows, defaultCurrency ?: "USD")
        BuiltinCsvPresetId.GENERIC -> normalizeCustomMapping(
            presetName = BuiltinCsvPresetId.GENERIC.id,
            headers = headers,
            rows = rows,
            mapping = suggestGenericMapping(headers, defaultCurrency ?: "CNY"),
        )
    }

    fun normalizeCustomMapping(
        presetName: String,
        headers: List<String>,
        rows: List<List<String>>,
        mapping: CustomCsvColumnMapping,
    ): CsvNormalizationOutput {
        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()

        for ((idx, row) in rows.withIndex()) {
            val date = normalizeDate(cell(row, mapping.eventDateCol))
            if (date == null) {
                rejected += RejectedCsvRow(idx, "INVALID_DATE", "eventDate", "Invalid or missing date", row)
                continue
            }
            val rawType = cell(row, mapping.eventTypeCol)
            val eventType = normalizeEventType(rawType)
            if (eventType == null) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported action type", row)
                continue
            }
            val curCell = cell(row, mapping.currencyCol)
            val currency = if (curCell.isBlank()) {
                mapping.defaultCurrency
            } else {
                classifyFiatCurrency(curCell) ?: run {
                    rejected += RejectedCsvRow(idx, "UNSUPPORTED_CURRENCY", "currency", "Unsupported currency", row)
                    continue
                }
            }
            val symbol = cell(row, mapping.symbolCol).uppercase()
            if (symbol.isBlank() && eventType !in SYMBOL_OPTIONAL_EVENTS) {
                rejected += RejectedCsvRow(idx, "MISSING_SYMBOL", "symbol", "Missing symbol", row)
                continue
            }
            val qty = parseOptionalQty(cell(row, mapping.quantityCol))
            val price = parseOptionalPrice(cell(row, mapping.unitPriceCol))
            val gross = parseOptionalMinor(cell(row, mapping.grossAmountCol), currency)
                ?: if (qty > 0L && price > 0L) MoneyMath.calcGrossMinor(qty, price, currency) else 0L
            val fee = parseOptionalMinor(cell(row, mapping.feeCol), currency) ?: 0L
            val tax = parseOptionalMinor(cell(row, mapping.taxCol), currency) ?: 0L
            val fx = parseOptionalFx(cell(row, mapping.txFxRateCol))
            val market = mapping.defaultMarket ?: inferMarket(symbol, currency)
            val canonicalSym = if (symbol.isNotBlank() && market != null) {
                InstrumentIdentityResolver.resolve(symbol, market).displaySymbol
            } else {
                symbol
            }

            out += NormalizedCsvRow(
                rowIndex = idx,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawType,
                symbol = canonicalSym,
                market = market,
                quantityScaled = abs(qty),
                unitPriceScaled = abs(price),
                grossAmountMinor = abs(gross),
                feeMinor = abs(fee),
                taxMinor = abs(tax),
                currency = currency,
                externalTxId = cell(row, mapping.externalTxIdCol).takeIf { it.isNotBlank() },
                note = cell(row, mapping.noteCol).takeIf { it.isNotBlank() },
                explicitTxFxRateMicros = fx,
                institutionCode = mapping.institutionCode,
                rawRow = row,
            )
        }
        return CsvNormalizationOutput(presetName, headers, out, rejected, emptyList())
    }

    fun suggestGenericMapping(headers: List<String>, defaultCurrency: String = "CNY"): CustomCsvColumnMapping =
        CustomCsvColumnMapping(
            eventDateCol = findCol(headers, "日期", "交易日期", "发生日期", "成交日期", "date", "eventDate", "event_date"),
            eventTypeCol = findCol(headers, "操作", "类型", "业务名称", "方向", "type", "eventType", "event_type", "side", "action"),
            symbolCol = findCol(headers, "代码", "标的代码", "证券代码", "基金代码", "symbol", "ticker", "code"),
            quantityCol = findCol(headers, "数量", "份额", "成交数量", "qty", "quantity"),
            unitPriceCol = findCol(headers, "价格", "单价", "成交价格", "净值", "price", "unitPrice", "unit_price"),
            grossAmountCol = findCol(headers, "金额", "成交金额", "发生金额", "gross", "amount", "grossAmount", "gross_amount"),
            feeCol = findCol(headers, "手续费", "佣金", "fee", "commission"),
            taxCol = findCol(headers, "税费", "印花税", "tax"),
            currencyCol = findCol(headers, "币种", "货币", "currency"),
            externalTxIdCol = findCol(headers, "流水号", "订单号", "合同编号", "tx_id", "externalTxId", "orderId"),
            noteCol = findCol(headers, "备注", "说明", "摘要", "note", "memo", "description"),
            txFxRateCol = findCol(headers, "汇率", "成交汇率", "fxRate", "FXRateToBase"),
            defaultCurrency = defaultCurrency,
            institutionCode = "GENERIC",
        )

    private fun normalizeCnBroker(
        preset: BuiltinCsvPresetId,
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String,
    ): CsvNormalizationOutput {
        val dateCol = findCol(headers, "交割日期", "发生日期", "成交日期", "交收日期", "委托日期", "日期")
        val symCol = findCol(headers, "证券代码", "股票代码", "代码")
        val nameCol = findCol(headers, "证券名称", "股票名称", "名称")
        val typeCol = findCol(headers, "业务标志", "业务类型", "业务名称", "买卖标志", "操作", "交易类型")
        val priceCol = findCol(headers, "成交价格", "成交均价", "价格")
        val qtyCol = findCol(headers, "成交数量", "发生数量", "数量")
        val tradeGrossCol = findCol(headers, "成交金额")
        val settleGrossCol = findCol(headers, "发生金额", "清算金额", "资金发生数", "金额")
        val feeCols = listOf(
            findCol(headers, "标准佣金", "净佣金", "佣金", "手续费"),
            findCol(headers, "过户费"),
            findCol(headers, "规费"),
            findCol(headers, "经手费"),
            findCol(headers, "证管费"),
            findCol(headers, "其他费用", "其他费"),
        ).filter { it >= 0 }.distinct()
        val stampCol = findCol(headers, "印花税")
        val divTaxCol = findCol(headers, "红利税", "股息税", "税费")
        val curCol = findCol(headers, "币种", "货币")
        val txIdCol = findCol(headers, "交收编号", "成交编号", "合同编号", "流水号", "委托编号")
        val noteCol = findCol(headers, "备注", "摘要", "说明")

        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()

        for ((idx, row) in rows.withIndex()) {
            val date = normalizeDate(cell(row, dateCol)) ?: run {
                rejected += RejectedCsvRow(idx, "INVALID_DATE", "eventDate", "Invalid date", row)
                continue
            }
            val rawType = cell(row, typeCol)
            if (containsAny(rawType, "融券", "期权", "期货", "两融强平", "卖空", "窝轮", "牛熊证", "SHORT", "OPT", "OPTION", "FUTURE", "WARRANT")) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_ASSET", "eventType", "Derivatives/short selling unsupported on spot ledger", row)
                continue
            }
            if (containsAny(rawType, "担保品划转", "质押回购", "国债逆回购")) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported non-spot action", row)
                continue
            }
            val eventType = normalizeEventType(rawType) ?: run {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported action type", row)
                continue
            }
            val curRaw = cell(row, curCol)
            val currency = if (curRaw.isBlank()) defaultCurrency else classifyFiatCurrency(curRaw) ?: run {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_CURRENCY", "currency", "Unsupported currency", row)
                continue
            }
            val rawSym = cell(row, symCol).uppercase()
                .replace(Regex("^(?:SH|SZ|BJ)\\.?(\\d{6})$"), "$1")
                .replace(Regex("^(\\d{6})\\.(?:SH|SZ|SS|BJ)$"), "$1")
            if (rawSym.isBlank() && eventType !in SYMBOL_OPTIONAL_EVENTS) {
                rejected += RejectedCsvRow(idx, "MISSING_SYMBOL", "symbol", "Missing security symbol", row)
                continue
            }
            val market = if (rawSym.isNotBlank()) inferMarket(rawSym, currency) else null
            val canonicalSym = if (rawSym.isNotBlank() && market != null) {
                InstrumentIdentityResolver.resolve(rawSym, market).displaySymbol
            } else {
                rawSym
            }
            val qty = parseOptionalQty(cell(row, qtyCol))
            val price = parseOptionalPrice(cell(row, priceCol))
            val tradeGross = parseOptionalMinor(cell(row, tradeGrossCol), currency)
            val settleGross = parseOptionalMinor(cell(row, settleGrossCol), currency)
            val gross = when {
                eventType == "BUY" || eventType == "SELL" ->
                    tradeGross?.takeIf { it > 0L }
                        ?: if (qty > 0L && price > 0L) MoneyMath.calcGrossMinor(qty, price, currency) else settleGross ?: 0L
                else ->
                    tradeGross?.takeIf { it > 0L }
                        ?: settleGross?.takeIf { it > 0L }
                        ?: if (qty > 0L && price > 0L) MoneyMath.calcGrossMinor(qty, price, currency) else 0L
            }
            val fee = feeCols.sumOf { parseOptionalMinor(cell(row, it), currency) ?: 0L }
            val tax = listOf(stampCol, divTaxCol).filter { it >= 0 }.distinct()
                .sumOf { parseOptionalMinor(cell(row, it), currency) ?: 0L }
            val note = listOf(cell(row, nameCol), cell(row, noteCol)).filter { it.isNotBlank() }.joinToString(" · ").takeIf { it.isNotBlank() }

            out += NormalizedCsvRow(
                rowIndex = idx,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawType,
                symbol = canonicalSym,
                market = market,
                quantityScaled = abs(qty),
                unitPriceScaled = abs(price),
                grossAmountMinor = abs(gross),
                feeMinor = abs(fee),
                taxMinor = abs(tax),
                currency = currency,
                externalTxId = cell(row, txIdCol).takeIf { it.isNotBlank() },
                note = note,
                explicitTxFxRateMicros = null,
                institutionCode = preset.defaultInstitutionCode,
                rawRow = row,
            )
        }
        return CsvNormalizationOutput(preset.id, headers, out, rejected, emptyList())
    }

    private fun normalizeFutuOrTiger(
        preset: BuiltinCsvPresetId,
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String,
    ): CsvNormalizationOutput {
        val dateCol = findCol(headers, "成交时间", "交易时间", "交收日期", "成交日期", "日期", "Date", "Trade Date", "Trade Time", "Fill Time", "Date/Time")
        val typeCol = findCol(headers, "方向", "买卖方向", "交易方向", "操作", "Side", "Direction", "Action")
        val marketCol = findCol(headers, "市场", "交易市场", "Market")
        val assetTypeCol = findCol(headers, "标的类别", "资产类别", "交易类别", "证券类型", "产品类型", "Sec Type", "Asset Category")
        val symCol = findCol(headers, "代码", "股票代码", "标的", "标的代码", "Symbol", "Code")
        val nameCol = findCol(headers, "名称", "股票名称", "标的名称", "Name")
        val qtyCol = findCol(headers, "成交数量", "数量", "Quantity", "Fill Qty", "Qty")
        val priceCol = findCol(headers, "成交价格", "成交均价", "价格", "Avg Price", "Fill Price", "Trade Price", "Price")
        val grossCol = findCol(headers, "成交金额", "交易金额", "发生金额", "金额", "Fill Amount", "Amount", "Proceeds", "Total")
        val curCol = findCol(headers, "币种", "结算币种", "货币", "Currency")
        val feeCols = listOf(
            findCol(headers, "雪盈佣金", "佣金", "Commission"),
            findCol(headers, "平台使用费", "平台费", "Platform Fee"),
            findCol(headers, "SEC费", "SEC Fee", "监管费"),
            findCol(headers, "清算费", "交收费", "结算费", "交易系统使用费", "Clearing Fee", "Settlement Fee"),
            findCol(headers, "其他费用", "手续费", "Fee", "Other Fee"),
        ).filter { it >= 0 }.distinct()
        val taxCols = listOf(
            findCol(headers, "印花税", "Stamp Duty"),
            findCol(headers, "股息税", "预扣税", "税费", "Tax", "Withholding Tax"),
        ).filter { it >= 0 }.distinct()
        val txIdCol = findCol(headers, "订单号", "订单编号", "成交编号", "Order ID", "Order No", "Trade ID")
        val noteCol = findCol(headers, "备注", "说明", "Note", "Description")

        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()

        for ((idx, row) in rows.withIndex()) {
            val date = normalizeDate(cell(row, dateCol)) ?: run {
                rejected += RejectedCsvRow(idx, "INVALID_DATE", "eventDate", "Invalid date", row)
                continue
            }
            val rawAssetType = cell(row, assetTypeCol)
            val rawType = cell(row, typeCol)
            val rawName = cell(row, nameCol)
            if (containsAny("$rawAssetType $rawType $rawName", "期权", "窝轮", "牛熊证", "期货", "OPT", "OPTION", "WARRANT", "FUTURE")) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_ASSET", "assetType", "Options/warrants/futures unsupported", row)
                continue
            }
            val eventType = normalizeEventType(rawType) ?: run {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported action", row)
                continue
            }
            val rawMarket = cell(row, marketCol)
            val curRaw = cell(row, curCol)
            val currency = when {
                curRaw.isNotBlank() -> classifyFiatCurrency(curRaw) ?: run {
                    rejected += RejectedCsvRow(idx, "UNSUPPORTED_CURRENCY", "currency", "Unsupported currency", row)
                    continue
                }
                containsAny(rawMarket, "美股", "US") -> "USD"
                containsAny(rawMarket, "港股", "HK") -> "HKD"
                containsAny(rawMarket, "A股", "沪", "深", "CN", "SH", "SZ") -> "CNY"
                else -> defaultCurrency
            }
            val rawSym = cell(row, symCol)
            if (rawSym.isBlank() && eventType !in SYMBOL_OPTIONAL_EVENTS) {
                rejected += RejectedCsvRow(idx, "MISSING_SYMBOL", "symbol", "Missing symbol", row)
                continue
            }
            val market = when {
                containsAny(rawMarket, "港", "HK") || rawSym.uppercase().startsWith("HK.") || rawSym.uppercase().endsWith(".HK") -> "HK"
                containsAny(rawMarket, "美", "US") || rawSym.uppercase().startsWith("US.") || rawSym.uppercase().endsWith(".US") -> "US"
                containsAny(rawMarket, "A股", "沪", "深", "CN") -> inferMarket(rawSym, "CNY")
                else -> inferMarket(rawSym, currency)
            }
            val canonicalSym = if (rawSym.isNotBlank() && market != null) {
                InstrumentIdentityResolver.resolve(rawSym, market).displaySymbol
            } else {
                rawSym.uppercase()
            }
            val qty = parseOptionalQty(cell(row, qtyCol))
            val price = parseOptionalPrice(cell(row, priceCol))
            val gross = parseOptionalMinor(cell(row, grossCol), currency) ?: MoneyMath.calcGrossMinor(qty, price, currency)
            val fee = feeCols.filter { it >= 0 }.sumOf { parseOptionalMinor(cell(row, it), currency) ?: 0L }
            val tax = taxCols.filter { it >= 0 }.sumOf { parseOptionalMinor(cell(row, it), currency) ?: 0L }
            val note = listOf(cell(row, noteCol), rawName).filter { it.isNotBlank() }.joinToString(" · ").takeIf { it.isNotBlank() }

            out += NormalizedCsvRow(
                rowIndex = idx,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawType,
                symbol = canonicalSym,
                market = market,
                quantityScaled = abs(qty),
                unitPriceScaled = abs(price),
                grossAmountMinor = abs(gross),
                feeMinor = abs(fee),
                taxMinor = abs(tax),
                currency = currency,
                externalTxId = cell(row, txIdCol).takeIf { it.isNotBlank() },
                note = note,
                explicitTxFxRateMicros = null,
                institutionCode = preset.defaultInstitutionCode,
                rawRow = row,
            )
        }
        return CsvNormalizationOutput(preset.id, headers, out, rejected, emptyList())
    }

    private fun normalizeIbkr(
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String,
    ): CsvNormalizationOutput {
        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()
        val warnings = mutableListOf<String>()

        val first = headers.firstOrNull()?.trim().orEmpty()
        val isMulti = first in setOf("Statement", "Trades", "Dividends", "Deposits & Withdrawals") ||
            headers.getOrNull(1)?.trim() == "Header"

        fun processTrade(rowIndex: Int, rawRow: List<String>, cells: List<String>, cols: List<String>) {
            val assetCat = cell(cells, findCol(cols, "Asset Category", "AssetClass"))
            if (containsAny(assetCat, "option", "opt", "future", "fut", "fop", "warrant", "cfd", "forex")) {
                rejected += RejectedCsvRow(rowIndex, "UNSUPPORTED_ASSET", "assetCategory", "Derivatives unsupported", rawRow)
                return
            }
            val date = normalizeDate(cell(cells, findCol(cols, "Date/Time", "TradeDate", "Date"))) ?: run {
                rejected += RejectedCsvRow(rowIndex, "INVALID_DATE", "eventDate", "Invalid date", rawRow)
                return
            }
            val curRaw = cell(cells, findCol(cols, "Currency"))
            val currency = if (curRaw.isBlank()) defaultCurrency else classifyFiatCurrency(curRaw) ?: run {
                rejected += RejectedCsvRow(rowIndex, "UNSUPPORTED_CURRENCY", "currency", "Unsupported currency", rawRow)
                return
            }
            val symbol = cell(cells, findCol(cols, "Symbol")).uppercase()
            if (symbol.isBlank()) {
                rejected += RejectedCsvRow(rowIndex, "MISSING_SYMBOL", "symbol", "Missing symbol", rawRow)
                return
            }
            val qtyStr = cell(cells, findCol(cols, "Quantity"))
            val signedQty = parseSignedQty(qtyStr) ?: run {
                rejected += RejectedCsvRow(rowIndex, "INVALID_QUANTITY", "quantity", "Invalid quantity", rawRow)
                return
            }
            val price = parseOptionalPrice(cell(cells, findCol(cols, "T. Price", "TradePrice", "Price")))
            val proceeds = parseOptionalMinor(cell(cells, findCol(cols, "Proceeds", "NetCash")), currency)
                ?: MoneyMath.calcGrossMinor(abs(signedQty), price, currency)
            val fee = parseOptionalMinor(cell(cells, findCol(cols, "Comm/Fee", "IBCommission", "Fee")), currency) ?: 0L
            val fx = parseOptionalFx(cell(cells, findCol(cols, "FXRateToBase", "FX Rate")))
            val rawSide = cell(cells, findCol(cols, "Buy/Sell", "Side", "Code")).uppercase()
            val eventType = when (rawSide) {
                "BUY", "BOT" -> "BUY"
                "SELL", "SLD" -> "SELL"
                else -> if (signedQty < 0L) "SELL" else "BUY"
            }
            val market = inferMarket(symbol, currency)
            val canonicalSym = if (market != null) InstrumentIdentityResolver.resolve(symbol, market).displaySymbol else symbol
            out += NormalizedCsvRow(
                rowIndex = rowIndex,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawSide.ifBlank { eventType },
                symbol = canonicalSym,
                market = market,
                quantityScaled = abs(signedQty),
                unitPriceScaled = abs(price),
                grossAmountMinor = abs(proceeds),
                feeMinor = abs(fee),
                taxMinor = 0L,
                currency = currency,
                externalTxId = cell(cells, findCol(cols, "TradeID", "IBExecID", "OrderID")).takeIf { it.isNotBlank() },
                note = cell(cells, findCol(cols, "Description", "Notes/Codes")).takeIf { it.isNotBlank() },
                explicitTxFxRateMicros = fx,
                institutionCode = BuiltinCsvPresetId.IBKR_ACTIVITY.defaultInstitutionCode,
                rawRow = rawRow,
            )
        }

        if (isMulti) {
            val all = listOf(-1 to headers) + rows.mapIndexed { i, r -> i to r }
            val sectionHeaders = mutableMapOf<String, List<String>>()
            for ((idx, r) in all) {
                val section = r.firstOrNull()?.trim().orEmpty()
                val disc = r.getOrNull(1)?.trim().orEmpty()
                if (disc == "Header") {
                    sectionHeaders[section] = r.drop(2).map { it.trim() }
                    continue
                }
                if (disc != "Data") continue
                val cols = sectionHeaders[section] ?: continue
                val payload = r.drop(2)
                when (section) {
                    "Trades" -> {
                        val dd = cell(payload, findCol(cols, "DataDiscriminator"))
                        if (dd.isNotBlank() && dd !in setOf("Order", "Trade", "TradeCancel")) continue
                        processTrade(idx, r, payload, cols)
                    }
                    "Dividends", "Withholding Tax" -> {
                        val rawCur = cell(payload, findCol(cols, "Currency"))
                        if (rawCur.lowercase().startsWith("total")) continue
                        val date = normalizeDate(cell(payload, findCol(cols, "Date"))) ?: continue
                        val currency = classifyFiatCurrency(rawCur) ?: continue
                        val amt = parseOptionalMinor(cell(payload, findCol(cols, "Amount")), currency) ?: continue
                        val desc = cell(payload, findCol(cols, "Description"))
                        val sym = cell(payload, findCol(cols, "Symbol")).uppercase().ifBlank {
                            Regex("^([A-Z0-9.]{1,12})\\(").find(desc.uppercase())?.groupValues?.get(1).orEmpty()
                        }
                        val isTax = section == "Withholding Tax"
                        out += NormalizedCsvRow(
                            rowIndex = idx,
                            businessDate = date,
                            eventType = if (isTax) "FEE" else "DIVIDEND",
                            rawEventType = section,
                            symbol = sym,
                            market = inferMarket(sym, currency),
                            quantityScaled = 0L,
                            unitPriceScaled = 0L,
                            grossAmountMinor = if (isTax) 0L else abs(amt),
                            feeMinor = 0L,
                            taxMinor = if (isTax) abs(amt) else 0L,
                            currency = currency,
                            externalTxId = null,
                            note = desc.ifBlank { section },
                            explicitTxFxRateMicros = parseOptionalFx(cell(payload, findCol(cols, "FXRateToBase"))),
                            institutionCode = BuiltinCsvPresetId.IBKR_ACTIVITY.defaultInstitutionCode,
                            rawRow = r,
                        )
                    }
                    "Deposits & Withdrawals" -> {
                        val rawCur = cell(payload, findCol(cols, "Currency"))
                        if (rawCur.lowercase().startsWith("total")) continue
                        val date = normalizeDate(cell(payload, findCol(cols, "Settle Date", "Date"))) ?: continue
                        val currency = classifyFiatCurrency(rawCur) ?: continue
                        val signedAmt = parseSignedMinor(cell(payload, findCol(cols, "Amount")), currency) ?: continue
                        out += NormalizedCsvRow(
                            rowIndex = idx,
                            businessDate = date,
                            eventType = if (signedAmt >= 0L) "DEPOSIT" else "WITHDRAW",
                            rawEventType = if (signedAmt >= 0L) "Deposit" else "Withdrawal",
                            symbol = "",
                            market = null,
                            quantityScaled = 0L,
                            unitPriceScaled = 0L,
                            grossAmountMinor = abs(signedAmt),
                            feeMinor = 0L,
                            taxMinor = 0L,
                            currency = currency,
                            externalTxId = null,
                            note = cell(payload, findCol(cols, "Description")).ifBlank { section },
                            explicitTxFxRateMicros = null,
                            institutionCode = BuiltinCsvPresetId.IBKR_ACTIVITY.defaultInstitutionCode,
                            rawRow = r,
                        )
                    }
                }
            }
        } else {
            for ((idx, r) in rows.withIndex()) {
                processTrade(idx, r, r, headers)
            }
        }
        return CsvNormalizationOutput(BuiltinCsvPresetId.IBKR_ACTIVITY.id, headers, out, rejected, warnings)
    }

    private fun normalizeSchwab(
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String,
    ): CsvNormalizationOutput {
        val dateCol = findCol(headers, "Date")
        val actionCol = findCol(headers, "Action")
        val symCol = findCol(headers, "Symbol")
        val descCol = findCol(headers, "Description")
        val qtyCol = findCol(headers, "Quantity")
        val priceCol = findCol(headers, "Price")
        val feeCol = findCol(headers, "Fees & Comm", "Fees")
        val amountCol = findCol(headers, "Amount")

        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()

        for ((idx, row) in rows.withIndex()) {
            val rawAction = cell(row, actionCol)
            val rawDate = cell(row, dateCol)
            if (rawAction.isBlank() || rawAction.lowercase().contains("total") || rawDate.lowercase().contains("total")) continue
            val date = normalizeDate(rawDate.substringBefore(" as of ")) ?: run {
                rejected += RejectedCsvRow(idx, "INVALID_DATE", "eventDate", "Invalid Schwab date", row)
                continue
            }
            val desc = cell(row, descCol)
            val signedAmt = parseSignedMinor(cell(row, amountCol), defaultCurrency)
            val eventType = mapSchwabAction(rawAction, desc, signedAmt) ?: run {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported Schwab action", row)
                continue
            }
            val rawSym = cell(row, symCol).uppercase()
            // Reject OCC options (e.g. "AAPL 01/17/2026 200.00 C")
            if (Regex("^[A-Z]{1,6}\\s+\\d{2}/\\d{2}/\\d{4}\\s+[\\d.]+\\s+[CP]$").matches(rawSym)) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_ASSET", "symbol", "Options unsupported on spot ledger", row)
                continue
            }
            val market = if (rawSym.isNotBlank()) inferMarket(rawSym, defaultCurrency) else null
            val canonicalSym = if (rawSym.isNotBlank() && market != null) {
                InstrumentIdentityResolver.resolve(rawSym, market).displaySymbol
            } else {
                rawSym
            }
            val qty = parseOptionalQty(cell(row, qtyCol))
            val price = parseOptionalPrice(cell(row, priceCol))
            val fee = parseOptionalMinor(cell(row, feeCol), defaultCurrency) ?: 0L
            val gross = if ((eventType == "BUY" || eventType == "SELL") && qty > 0L && price > 0L) {
                MoneyMath.calcGrossMinor(qty, price, defaultCurrency)
            } else {
                abs(signedAmt ?: 0L)
            }
            val tax = if (eventType == "DIVIDEND_TAX_ADJUSTMENT") abs(signedAmt ?: 0L) else 0L

            out += NormalizedCsvRow(
                rowIndex = idx,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawAction,
                symbol = canonicalSym,
                market = market,
                quantityScaled = abs(qty),
                unitPriceScaled = abs(price),
                grossAmountMinor = if (eventType == "DIVIDEND_TAX_ADJUSTMENT") 0L else gross,
                feeMinor = abs(fee),
                taxMinor = tax,
                currency = defaultCurrency,
                externalTxId = "schwab-$date-$eventType-${canonicalSym.ifBlank { "CASH" }}-$idx",
                note = listOf(rawAction, desc).filter { it.isNotBlank() }.joinToString(" · "),
                explicitTxFxRateMicros = null,
                institutionCode = BuiltinCsvPresetId.SCHWAB_CSV.defaultInstitutionCode,
                rawRow = row,
            )
        }
        return CsvNormalizationOutput(BuiltinCsvPresetId.SCHWAB_CSV.id, headers, out, rejected, emptyList())
    }

    private fun normalizeOtcFund(
        preset: BuiltinCsvPresetId,
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String,
    ): CsvNormalizationOutput {
        val dateCol = findCol(headers, "确认日期", "净值日期")
        val applyDateCol = findCol(headers, "下单日期", "交易日期", "申请日期", "交易时间", "日期")
        val symCol = findCol(headers, "基金代码", "产品代码", "理财代码", "代码")
        val nameCol = findCol(headers, "基金名称", "产品名称", "理财产品", "名称")
        val typeCol = findCol(headers, "交易类型", "业务类型", "操作类型", "类型")
        val statusCol = findCol(headers, "交易状态", "订单状态", "确认状态", "状态")
        val confirmedAmtCol = findCol(headers, "确认金额(元)", "确认金额")
        val orderAmtCol = findCol(headers, "下单金额(元)", "交易金额(元)", "申请金额(元)", "申请金额", "交易金额", "金额")
        val sharesCol = findCol(headers, "确认份额(份)", "确认份额", "成交份额", "份额", "数量")
        val navCol = findCol(headers, "确认净值", "单位净值", "份额净值", "净值", "价格")
        val feeCol = findCol(headers, "手续费(元)", "手续费", "申购费", "赎回费", "费用")
        val txIdCol = findCol(headers, "理财通单号", "蛋卷单号", "交易单号", "申请编号", "支付宝交易号", "订单号", "流水号")
        val divModeCol = findCol(headers, "分红方式")
        val noteCol = findCol(headers, "组合名称", "备注", "交易渠道", "说明")

        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()

        for ((idx, row) in rows.withIndex()) {
            val rawType = cell(row, typeCol)
            val status = cell(row, statusCol)
            if (containsAny(rawType, "组合调仓", "基金转换", "一键调仓", "货币转换")) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_INCOMPLETE_ENTRY", "eventType", "Ambiguous multi-leg fund swap unsupported", row)
                continue
            }
            if (containsAny(status, "失败", "撤单", "已撤单", "取消", "已取消", "作废")) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "status", "Cancelled/failed fund order skipped", row)
                continue
            }
            val date = normalizeDate(cell(row, dateCol).ifBlank { cell(row, applyDateCol) }) ?: run {
                rejected += RejectedCsvRow(idx, "INVALID_DATE", "eventDate", "Invalid date", row)
                continue
            }
            val rawSym = cell(row, symCol)
            if (rawSym.isBlank()) {
                rejected += RejectedCsvRow(idx, "MISSING_SYMBOL", "symbol", "Missing fund code", row)
                continue
            }
            val resolved = InstrumentIdentityResolver.resolve(rawSym, "CN_OTC_FUND")
            val qty = parseOptionalQty(cell(row, sharesCol))
            val nav = parseOptionalPrice(cell(row, navCol))
            val confirmedAmt = parseOptionalMinor(cell(row, confirmedAmtCol), defaultCurrency)?.takeIf { it > 0L }
            val orderAmt = parseOptionalMinor(cell(row, orderAmtCol), defaultCurrency)
            val gross = confirmedAmt ?: orderAmt ?: MoneyMath.calcGrossMinor(qty, nav, defaultCurrency)
            val fee = parseOptionalMinor(cell(row, feeCol), defaultCurrency) ?: 0L
            val divMode = cell(row, divModeCol)

            val eventType = when {
                containsAny(rawType, "红利再投", "份额分红") -> "DRIP"
                containsAny(rawType, "分红", "派息", "收益发放") ->
                    if (containsAny(divMode, "红利再投", "份额分红")) "DRIP" else "DIVIDEND"
                containsAny(rawType, "赎回", "卖出", "取出", "计划卖出", "快速取出", "普通取出") -> "SELL"
                containsAny(rawType, "份额确认", "申购确认", "定投确认") -> "FUND_SUBSCRIBE_CONFIRM"
                containsAny(rawType, "申购扣款", "申购申请") -> "FUND_SUBSCRIBE_PENDING"
                containsAny(rawType, "申购", "定投", "买入", "认购", "计划买入", "一键买入") -> {
                    // Redline #7 + Section D.2: NEVER fabricate confirmed shares when pending,
                    // and NEVER let metadata column 分红方式=红利再投 override 买入/申购/定投!
                    if (containsAny(status, "待确认", "确认中", "处理中", "在途", "已扣款", "受理") || qty <= 0L) {
                        "FUND_SUBSCRIBE_PENDING"
                    } else {
                        "FUND_SUBSCRIBE_CONFIRM"
                    }
                }
                else -> normalizeEventType(rawType)
            } ?: run {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported fund event", row)
                continue
            }

            out += NormalizedCsvRow(
                rowIndex = idx,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawType,
                symbol = resolved.displaySymbol,
                market = "CN_OTC_FUND",
                quantityScaled = if (eventType == "FUND_SUBSCRIBE_PENDING") 0L else abs(qty),
                unitPriceScaled = abs(nav),
                grossAmountMinor = abs(gross),
                feeMinor = abs(fee),
                taxMinor = 0L,
                currency = defaultCurrency,
                externalTxId = cell(row, txIdCol).takeIf { it.isNotBlank() },
                note = listOf(cell(row, nameCol), status, cell(row, noteCol)).filter { it.isNotBlank() }.joinToString(" · ").takeIf { it.isNotBlank() },
                explicitTxFxRateMicros = null,
                institutionCode = preset.defaultInstitutionCode,
                rawRow = row,
            )
        }
        return CsvNormalizationOutput(preset.id, headers, out, rejected, emptyList())
    }

    private fun normalizeCryptoSpot(
        preset: BuiltinCsvPresetId,
        headers: List<String>,
        rows: List<List<String>>,
        defaultCurrency: String,
    ): CsvNormalizationOutput {
        val dateCol = findCol(headers, "Date(UTC)", "成交时间", "时间", "日期", "UTC_Time", "ts", "Time", "Date")
        val pairCol = findCol(headers, "Pair", "Market", "交易品种", "交易对", "币对", "instId", "Instrument")
        val typeCol = findCol(headers, "Side", "Type", "方向", "买卖方向", "subType", "side")
        val instTypeCol = findCol(headers, "产品类型", "instType", "Account", "Product")
        val priceCol = findCol(headers, "Price", "成交均价", "成交价", "价格", "fillPx")
        val qtyCol = findCol(headers, "Executed", "Quantity", "成交数量", "数量", "fillSz", "Size")
        val grossCol = findCol(headers, "Amount", "Total", "Quote Amount", "成交额", "金额")
        val feeCol = findCol(headers, "Fee", "手续费", "fee")
        val feeCcyCol = findCol(headers, "Fee Coin", "Fee Currency", "手续费币种", "feeCcy")
        val txIdCol = findCol(headers, "Order No.", "Order ID", "订单ID", "账单ID", "ordId", "billId", "Trade ID")

        val out = mutableListOf<NormalizedCsvRow>()
        val rejected = mutableListOf<RejectedCsvRow>()

        for ((idx, row) in rows.withIndex()) {
            val rawPair = cell(row, pairCol)
            val rawType = cell(row, typeCol)
            val rawInstType = cell(row, instTypeCol)
            if (containsAny("$rawPair $rawType $rawInstType", "SWAP", "PERP", "FUTURE", "OPTION", "MARGIN", "永续", "合约", "期权", "杠杆")) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_ASSET", "symbol", "Derivatives/margin unsupported", row)
                continue
            }
            val date = normalizeDate(cell(row, dateCol)) ?: run {
                rejected += RejectedCsvRow(idx, "INVALID_DATE", "eventDate", "Invalid date", row)
                continue
            }
            val (base, quote) = splitCryptoPair(rawPair) ?: run {
                rejected += RejectedCsvRow(idx, "MISSING_SYMBOL", "symbol", "Unable to parse crypto spot pair", row)
                continue
            }
            // FX/Crypto Redline #3: STRICTLY reject USDT/USDC equated to USD fiat!
            if (quote in STABLECOINS_OR_CRYPTO) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_CURRENCY", "currency", "Stablecoin/crypto quote ($quote) cannot be treated as USD fiat", row)
                continue
            }
            val currency = classifyFiatCurrency(quote) ?: run {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_CURRENCY", "currency", "Unsupported quote currency", row)
                continue
            }
            val eventType = when {
                containsAny(rawType, "buy", "买入", "买") -> "BUY"
                containsAny(rawType, "sell", "卖出", "卖") -> "SELL"
                else -> {
                    rejected += RejectedCsvRow(idx, "UNSUPPORTED_EVENT_TYPE", "eventType", "Unsupported side", row)
                    continue
                }
            }
            val feeRaw = cell(row, feeCol)
            val feeCcy = cell(row, feeCcyCol).uppercase()
            val feeNum = parseOptionalMinor(feeRaw, currency) ?: 0L
            if (feeNum > 0L && feeCcy.isNotBlank() && feeCcy != currency) {
                rejected += RejectedCsvRow(idx, "UNSUPPORTED_FEE_CURRENCY", "fee", "Third-currency fee unsupported", row)
                continue
            }
            val qty = parseOptionalQty(cell(row, qtyCol))
            val price = parseOptionalPrice(cell(row, priceCol))
            val gross = parseOptionalMinor(cell(row, grossCol), currency) ?: MoneyMath.calcGrossMinor(qty, price, currency)

            out += NormalizedCsvRow(
                rowIndex = idx,
                businessDate = date,
                eventType = eventType,
                rawEventType = rawType,
                symbol = base,
                market = "CRYPTO",
                quantityScaled = abs(qty),
                unitPriceScaled = abs(price),
                grossAmountMinor = abs(gross),
                feeMinor = abs(feeNum),
                taxMinor = 0L,
                currency = currency,
                externalTxId = cell(row, txIdCol).takeIf { it.isNotBlank() },
                note = null,
                explicitTxFxRateMicros = null,
                institutionCode = preset.defaultInstitutionCode,
                rawRow = row,
            )
        }
        return CsvNormalizationOutput(preset.id, headers, out, rejected, emptyList())
    }

    private fun mapSchwabAction(action: String, desc: String, signedAmountMinor: Long?): String? {
        val a = action.lowercase()
        val d = desc.lowercase()
        return when {
            a.contains("nra tax") || a.contains("foreign tax") || a.contains("withholding") -> "DIVIDEND_TAX_ADJUSTMENT"
            a == "buy" || a.startsWith("buy ") || a == "reinvest shares" -> "BUY"
            a == "sell" || a.startsWith("sell ") -> "SELL"
            a.contains("dividend") || a.contains("cap gain") || a.contains("cash div") -> "DIVIDEND"
            a.contains("interest") -> "INTEREST"
            a.contains("wire received") || a.contains("deposit") || a.contains("funds received") -> "DEPOSIT"
            a.contains("wire sent") || a.contains("withdraw") -> "WITHDRAW"
            a.contains("moneylink") || a.contains("ach") || a.contains("journal") || a.contains("transfer") ->
                if (d.contains("withdraw") || (signedAmountMinor ?: 0L) < 0L) "WITHDRAW" else "DEPOSIT"
            a.contains("fee") || a.contains("adr mgmt") -> "FEE"
            a.contains("split") -> "SPLIT"
            else -> null
        }
    }

    private fun splitCryptoPair(rawPair: String): Pair<String, String>? {
        val clean = rawPair.trim().uppercase()
        if (clean.isEmpty()) return null
        if (clean.contains('-') || clean.contains('/') || clean.contains('_')) {
            val parts = clean.split('-', '/', '_').filter { it.isNotEmpty() }
            return if (parts.size == 2) parts[0] to parts[1] else null
        }
        for (q in ORDERED_CRYPTO_QUOTES) {
            if (clean.endsWith(q) && clean.length > q.length) {
                return clean.removeSuffix(q) to q
            }
        }
        return null
    }

    fun normalizeDate(raw: String): String? {
        val s = raw.trim()
        if (s.isEmpty()) return null
        // YYYY-MM-DD or YYYY/M/D (optionally with time or comma)
        Regex("^(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})(?:[\\sT,].*)?$").matchEntire(s)?.let { m ->
            return safeIsoDate(m.groupValues[1].toInt(), m.groupValues[2].toInt(), m.groupValues[3].toInt())
        }
        // MM/DD/YYYY (Charles Schwab US CSV format)
        Regex("^(\\d{1,2})/(\\d{1,2})/(\\d{4})(?:\\s.*)?$").matchEntire(s)?.let { m ->
            return safeIsoDate(m.groupValues[3].toInt(), m.groupValues[1].toInt(), m.groupValues[2].toInt())
        }
        // Compact YYYYMMDD
        Regex("^(\\d{4})(\\d{2})(\\d{2})(?:\\s.*)?$").matchEntire(s)?.let { m ->
            return safeIsoDate(m.groupValues[1].toInt(), m.groupValues[2].toInt(), m.groupValues[3].toInt())
        }
        return null
    }

    private fun safeIsoDate(y: Int, mo: Int, d: Int): String? =
        if (y in 1970..2200) runCatching { LocalDate.of(y, mo, d).toString() }.getOrNull() else null

    fun normalizeEventType(raw: String): String? {
        val t = raw.trim()
        if (t.isEmpty()) return null
        val u = t.uppercase()
        return EVENT_ALIASES[t] ?: EVENT_ALIASES[u]
    }

    fun classifyFiatCurrency(raw: String): String? {
        val t = raw.trim()
        val u = t.uppercase()
        if (u in VALID_FIAT) return u
        return CURRENCY_ALIASES[t] ?: CURRENCY_ALIASES[u]
    }

    private fun inferMarket(symbol: String, currency: String): String? {
        val s = symbol.trim().uppercase()
        if (s.isEmpty()) return null
        return when {
            s.endsWith(".KS") || s.endsWith(".KQ") || currency == "KRW" -> "KR"
            s.endsWith(".T") || currency == "JPY" -> "JP"
            s.endsWith(".HK") || (currency == "HKD" && Regex("^\\d{1,5}$").matches(s)) -> "HK"
            Regex("^(?:51|52|56|58|15|16)\\d{4}$").matches(s) -> "CN_ETF"
            Regex("^(?:60|68|00|30|92|83|87|43|90)\\d{4}$").matches(s) -> "CN_A"
            currency == "CNY" && Regex("^\\d{6}$").matches(s) -> "CN_OTC_FUND"
            else -> "US"
        }
    }

    private fun normalizeKey(header: String): String =
        header.trim().lowercase().replace(Regex("\\s+"), "")

    private fun findCol(headers: List<String>, vararg aliases: String): Int {
        val normAliases = aliases.map { normalizeKey(it) }.toSet()
        return headers.indexOfFirst { normalizeKey(it) in normAliases }
    }

    private fun cell(row: List<String>, col: Int): String =
        if (col in row.indices) row[col].trim() else ""

    private fun containsAny(haystack: String, vararg needles: String): Boolean {
        val lower = haystack.lowercase()
        return needles.any { lower.contains(it.lowercase()) }
    }

    private fun stripOptionalUnit(raw: String): String {
        val s = MoneyMath.sanitizeNumericInput(raw)
        if (s.isEmpty() || s == "--" || s == "-") return ""
        return Regex("^([+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+))").find(s)?.groupValues?.get(1).orEmpty()
    }

    private fun parseOptionalQty(raw: String): Long {
        val num = stripOptionalUnit(raw)
        if (num.isEmpty()) return 0L
        return (MoneyMath.parseScaledQty(num, allowNegative = true) as? MoneyParseResult.Ok)?.value?.let { abs(it) } ?: 0L
    }

    private fun parseSignedQty(raw: String): Long? {
        val num = stripOptionalUnit(raw)
        if (num.isEmpty()) return null
        return (MoneyMath.parseScaledQty(num, allowNegative = true) as? MoneyParseResult.Ok)?.value
    }

    private fun parseOptionalPrice(raw: String): Long {
        val num = stripOptionalUnit(raw)
        if (num.isEmpty()) return 0L
        return (MoneyMath.parseScaledPrice(num, allowNegative = true) as? MoneyParseResult.Ok)?.value?.let { abs(it) } ?: 0L
    }

    private fun parseOptionalMinor(raw: String, currency: String): Long? {
        val num = stripOptionalUnit(raw)
        if (num.isEmpty()) return null
        return (MoneyMath.parseMinorUnits(num, currency, allowNegative = true) as? MoneyParseResult.Ok)?.value?.let { abs(it) }
    }

    private fun parseSignedMinor(raw: String, currency: String): Long? {
        val num = stripOptionalUnit(raw)
        if (num.isEmpty()) return null
        return (MoneyMath.parseMinorUnits(num, currency, allowNegative = true) as? MoneyParseResult.Ok)?.value
    }

    private fun parseOptionalFx(raw: String): Long? {
        val num = stripOptionalUnit(raw)
        if (num.isEmpty()) return null
        return (MoneyMath.parseFxMicros(num) as? MoneyParseResult.Ok)?.value?.takeIf { it > 0L }
    }

    private fun detectDelimiter(text: String): Char {
        val sample = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.take(5).toList()
        if (sample.isEmpty()) return ','
        var tabs = 0
        var commas = 0
        for (line in sample) {
            tabs += countUnquoted(line, '\t')
            commas += countUnquoted(line, ',')
        }
        return if (tabs > 0 && tabs >= commas) '\t' else ','
    }

    private fun countUnquoted(line: String, delim: Char): Int {
        var inQ = false
        var count = 0
        var i = 0
        while (i < line.length) {
            val ch = line[i]
            if (inQ) {
                if (ch == '"') {
                    if (i + 1 < line.length && line[i + 1] == '"') {
                        i += 2
                        continue
                    }
                    inQ = false
                }
            } else if (ch == '"') {
                inQ = true
            } else if (ch == delim) {
                count += 1
            }
            i += 1
        }
        return count
    }

    private fun parseWithDelimiter(text: String, delim: Char): List<List<String>> {
        val records = mutableListOf<List<String>>()
        val currentRow = mutableListOf<String>()
        val field = StringBuilder()
        var inQ = false
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            if (inQ) {
                if (ch == '"') {
                    if (i + 1 < text.length && text[i + 1] == '"') {
                        field.append('"')
                        i += 2
                        continue
                    }
                    inQ = false
                } else {
                    field.append(ch)
                }
            } else {
                when (ch) {
                    '"' -> if (field.isEmpty()) inQ = true else field.append(ch)
                    delim -> {
                        currentRow.add(field.toString())
                        field.setLength(0)
                    }
                    '\r' -> {
                        if (i + 1 < text.length && text[i + 1] == '\n') i += 1
                        currentRow.add(field.toString())
                        field.setLength(0)
                        records.add(currentRow.toList())
                        currentRow.clear()
                    }
                    '\n' -> {
                        currentRow.add(field.toString())
                        field.setLength(0)
                        records.add(currentRow.toList())
                        currentRow.clear()
                    }
                    else -> field.append(ch)
                }
            }
            i += 1
        }
        if (inQ || field.isNotEmpty() || currentRow.isNotEmpty()) {
            currentRow.add(field.toString())
            records.add(currentRow.toList())
        }
        return records.dropWhile { r -> r.all { it.isBlank() } }.dropLastWhile { r -> r.all { it.isBlank() } }
    }
}
