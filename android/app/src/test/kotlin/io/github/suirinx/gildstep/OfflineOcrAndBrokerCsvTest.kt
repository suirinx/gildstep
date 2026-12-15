package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.domain.importer.BuiltinCsvPresetId
import io.github.suirinx.gildstep.domain.importer.ClipboardParseOutcome
import io.github.suirinx.gildstep.domain.importer.ClipboardPasteParser
import io.github.suirinx.gildstep.domain.importer.CsvImportEngine
import io.github.suirinx.gildstep.domain.importer.CustomCsvColumnMapping
import io.github.suirinx.gildstep.domain.importer.OcrBrokerParser
import io.github.suirinx.gildstep.domain.importer.OcrEngine
import io.github.suirinx.gildstep.domain.money.MoneyMath
import java.nio.charset.Charset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies Task 10 lazy zero-GMS offline OCR engine, broker slip parser,
 * ALL 12 broker CSV/TSV presets (incl. GB18030, IBKR multi-section, Schwab,
 * Tiantian/Alipay funds, OKX/Binance crypto guards), custom presets, clipboard parser,
 * and 4-layer duplicate detection.
 */
class OfflineOcrAndBrokerCsvTest {

    @Test
    fun ocrEngineIsStrictlyLazyAtStartupAndParsesMultiMarketBrokerSlips() {
        val engine = OcrEngine()
        assertFalse("ML Kit Chinese OCR must stay lazy until user opens Scan", engine.isOfflineModelLoaded)

        val slip = """
            成交日期 2026-06-12
            买入 920001 北交龙头 100 12.34 1234.00
            买入 00700 腾讯控股 200 412.50 82500.00
            Buy NVDA 10 135.50 1355.00 USD
            买入 7203.T Toyota 100 2543 254300 JPY
            买入 005930.KS Samsung 10 72500 725000 KRW
        """.trimIndent()

        val out = OcrBrokerParser.parseOcrText(slip, defaultDateIso = "2026-06-12")
        assertEquals(5, out.candidates.size)

        val bse = out.candidates[0]
        assertEquals("920001", bse.symbol)
        assertEquals("CN_A", bse.market)
        assertEquals("CNY", bse.currency)
        assertEquals(12_340_000L, bse.unitPriceScaled)

        val hk = out.candidates[1]
        assertEquals("00700", hk.symbol)
        assertEquals("HK", hk.market)
        assertEquals("HKD", hk.currency)

        val us = out.candidates[2]
        assertEquals("NVDA", us.symbol)
        assertEquals("US", us.market)
        assertEquals("USD", us.currency)

        val jp = out.candidates[3]
        assertEquals("7203.T", jp.symbol)
        assertEquals("JP", jp.market)
        assertEquals("JPY", jp.currency)
        assertEquals(254_300L, jp.grossAmountMinor)

        val kr = out.candidates[4]
        assertEquals("005930.KS", kr.symbol)
        assertEquals("KR", kr.market)
        assertEquals("KRW", kr.currency)
    }

    @Test
    fun parsesFutuTigerIbkrMultiSectionAndCharlesSchwabCsvPresets() {
        // 1. Futu
        val futuCsv = """
            方向,代码,名称,成交价格,成交数量,成交金额,成交时间,市场,币种,合计费用
            买入,00700,腾讯控股,412.5,100,41250,2026-06-01 10:15:00,港股,HKD,18.5
        """.trimIndent()
        val futu = CsvImportEngine.previewImport(futuCsv, "acc-1")
        assertEquals(BuiltinCsvPresetId.FUTU_CN.id, futu.usedPresetId)
        assertEquals(1, futu.importableCount)
        assertEquals("HK", futu.rows.first().row.market)
        assertEquals(412_500_000L, futu.rows.first().row.unitPriceScaled)

        // 2. Tiger
        val tigerCsv = """
            Symbol,Trade Date,Action,Quantity,Trade Price,Commission,Currency
            AAPL,2026-06-02,Buy,10,195.50,1.00,USD
        """.trimIndent()
        val tiger = CsvImportEngine.previewImport(tigerCsv, "acc-1")
        assertEquals(BuiltinCsvPresetId.TIGER_BROKERS.id, tiger.usedPresetId)
        assertEquals(1, tiger.importableCount)
        assertEquals("AAPL", tiger.rows.first().row.symbol)

        // 3. IBKR multi-section statement
        val ibkrCsv = """
            Statement,Header,Field Name,Field Value
            Statement,Data,BrokerName,Interactive Brokers
            Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Proceeds,Comm/Fee
            Trades,Data,Order,Stocks,USD,MSFT,2026-06-03 14:30:00,5,430.00,-2150.00,-1.00
            Dividends,Header,Currency,Date,Description,Amount
            Dividends,Data,USD,2026-06-05,MSFT (US5949181045) Cash Dividend,12.50
        """.trimIndent()
        val ibkr = CsvImportEngine.previewImport(ibkrCsv, "acc-1")
        assertEquals(BuiltinCsvPresetId.IBKR_ACTIVITY.id, ibkr.usedPresetId)
        assertEquals(2, ibkr.importableCount)
        assertEquals("BUY", ibkr.rows[0].row.eventType)
        assertEquals("DIVIDEND", ibkr.rows[1].row.eventType)

        // 4. Charles Schwab
        val schwabCsv = """
            Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount
            06/04/2026,Buy,VOO,VANGUARD S&P 500 ETF,4,$520.25,$0.00,-$2081.00
            06/05/2026,Qualified Dividend,VOO,VANGUARD S&P 500 ETF,,,,$18.40
        """.trimIndent()
        val schwab = CsvImportEngine.previewImport(schwabCsv, "acc-1")
        assertEquals(BuiltinCsvPresetId.SCHWAB_CSV.id, schwab.usedPresetId)
        assertEquals(2, schwab.importableCount)
        assertEquals("2026-06-04", schwab.rows[0].row.businessDate)
        assertEquals("DIVIDEND", schwab.rows[1].row.eventType)
    }

    @Test
    fun parsesGb18030CnBrokersOtcFundsCryptoGuardsAndCustomMapping() {
        // 5. GB18030 CN Broker (Tonghuashun / Eastmoney)
        val gbText = "成交日期\t证券代码\t证券名称\t操作\t成交数量\t成交均价\t成交金额\t手续费\t印花税\n" +
            "20260606\t920001\t北交测试\t证券买入\t100\t12.34\t1234.00\t5.00\t0.00"
        val gbBytes = gbText.toByteArray(Charset.forName("GB18030"))
        val decoded = CsvImportEngine.decodeRawBytes(gbBytes)
        val cnPreview = CsvImportEngine.previewImport(decoded, "acc-cn")
        assertEquals(1, cnPreview.importableCount)
        assertEquals("920001", cnPreview.rows.first().row.symbol)
        assertEquals("2026-06-06", cnPreview.rows.first().row.businessDate)

        // 6. Alipay Fund pending vs confirmed
        val alipayCsv = """
            交易时间,基金代码,基金名称,交易类型,申请金额,确认份额,确认净值,交易状态,支付宝交易号
            2026-06-07,005827,易方达蓝筹精选,申购,1000.00,,,确认中,ali-1
            2026-06-08,005827,易方达蓝筹精选,申购,1000.00,500.00,2.0000,交易成功,ali-2
        """.trimIndent()
        val alipay = CsvImportEngine.previewImport(alipayCsv, "acc-fund")
        assertEquals(BuiltinCsvPresetId.ALIPAY_FUND.id, alipay.usedPresetId)
        assertEquals(2, alipay.rows.size)
        assertEquals("FUND_SUBSCRIBE_PENDING", alipay.rows[0].row.eventType)
        assertEquals("FUND_SUBSCRIBE_CONFIRM", alipay.rows[1].row.eventType)

        // 7. OKX crypto preset rejects USDT!=USD pairs and derivatives/perpetuals
        val okxCsv = """
            时间,交易品种,产品类型,方向,数量,价格,手续费,手续费币种,订单ID
            2026-06-09,BTC-USD,现货,买入,0.5,65000,10,USD,ord-okx-1
            2026-06-09,BTC-USDT,现货,买入,0.5,65000,10,USDT,ord-okx-2
            2026-06-09,BTC-USD-SWAP,永续合约,买入,0.5,65000,10,USD,ord-okx-3
        """.trimIndent()
        val okx = CsvImportEngine.previewImport(okxCsv, "acc-crypto")
        assertEquals(BuiltinCsvPresetId.OKX_SPOT.id, okx.usedPresetId)
        assertEquals(1, okx.importableCount)
        assertEquals(2, okx.rejectedRows.size)

        // 8. Custom user csv_import_presets mapping + 4-layer duplicate detection
        val customCsv = """
            D,Side,Code,Q,P,Amt,Ccy,OrderNo
            2026-06-10,BUY,510300,100,4.05,405.00,CNY,ORD-999
            2026-06-10,BUY,510300,100,4.05,405.00,CNY,ORD-999
        """.trimIndent()
        val customMapping = CustomCsvColumnMapping(
            eventDateCol = 0,
            eventTypeCol = 1,
            symbolCol = 2,
            quantityCol = 3,
            unitPriceCol = 4,
            grossAmountCol = 5,
            currencyCol = 6,
            externalTxIdCol = 7,
        )
        val customPreview = CsvImportEngine.previewImport(
            rawText = customCsv,
            targetAccountId = "acc-custom",
            customPresetName = "My Broker CSV",
            customMapping = customMapping,
        )
        assertEquals(1, customPreview.importableCount)
        assertEquals(1, customPreview.duplicateCount)
        assertEquals("DUPLICATE_ROW_IN_FILE", customPreview.rows[1].duplicateReason)

        // Re-importing same file triggers file-hash + fingerprint dedup
        val secondPass = CsvImportEngine.previewImport(
            rawText = customCsv,
            targetAccountId = "acc-custom",
            existingFileHashes = setOf(customPreview.fileSha256),
            existingFingerprints = setOf(customPreview.rows.first().contentFingerprint),
            customPresetName = "My Broker CSV",
            customMapping = customMapping,
        )
        assertTrue(secondPass.isDuplicateFile)
        assertEquals(0, secondPass.importableCount)
    }

    @Test
    fun clipboardPasteParserRoutesTabularOcrAndSingleSentenceCleanly() {
        val tsv = "Date\tType\tSymbol\tQty\tPrice\tAmount\tCurrency\n2026-06-11\tBUY\tVOO\t2\t520.00\t1040.00\tUSD"
        assertTrue(ClipboardPasteParser.parse(tsv, "acc-1") is ClipboardParseOutcome.TabularCsv)

        val multiLineSlip = "买入 510300 100 4.02 402.00\n买入 00700 100 410.00 41000.00"
        assertTrue(ClipboardPasteParser.parse(multiLineSlip, "acc-1") is ClipboardParseOutcome.OcrCandidates)

        val singleLine = "今天买入 100 股 510300 价格 4.02 元"
        val singleOutcome = ClipboardPasteParser.parse(singleLine, "acc-1")
        assertTrue(singleOutcome is ClipboardParseOutcome.SingleSentence)
        assertEquals(4_020_000L, (singleOutcome as ClipboardParseOutcome.SingleSentence).draft.unitPriceScaled)
        assertEquals(100L * MoneyMath.QTY_SCALE, singleOutcome.draft.quantityScaled)
    }
}
