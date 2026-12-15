package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.domain.NlBookkeepingParser
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NlBookkeepingParserTest {

    private val fixedToday = LocalDate.of(2026, 12, 15)

    @Test
    fun parsesChineseBuyWithSymbolQuantityPriceAndFeeAt1e6PriceScale() {
        val res = NlBookkeepingParser.parse(
            input = "今天买入 1000 股 510300 价格 4.02 手续费 5 元",
            today = fixedToday,
        )
        assertEquals("transaction_draft", res.draftKind)
        assertEquals("BUY", res.eventType)
        assertEquals("510300", res.symbol)
        assertEquals("CN_ETF", res.market)
        assertEquals("CNY", res.currency)
        assertEquals(1_000L * 100_000_000L, res.quantityScaled)
        // P0-01 fixed: PRICE_SCALE = 1e6 -> 4.02 * 1e6 = 4_020_000L
        assertEquals(4_020_000L, res.unitPriceScaled)
        assertEquals(402_000L, res.amountMinor)
        assertEquals(500L, res.feeMinor)
        assertEquals(0L, res.taxMinor)
        assertEquals("2026-12-15", res.eventDate)
        assertTrue(res.confidence >= 0.9f)
    }

    @Test
    fun parsesBse920xxxAndJpyZeroDecimalAccurately() {
        val bse = NlBookkeepingParser.parse(
            input = "今天买入 100 股 920001 价格 12.34 元",
            today = fixedToday,
        )
        assertEquals("920001", bse.symbol)
        assertEquals("CN_A", bse.market)
        assertEquals(12_340_000L, bse.unitPriceScaled)
        assertEquals(123_400L, bse.amountMinor)

        val jpy = NlBookkeepingParser.parse(
            input = "Buy 100 shares 7203.T at 2543 JPY",
            today = fixedToday,
        )
        assertEquals("JPY", jpy.currency)
        assertEquals(2_543_000_000L, jpy.unitPriceScaled)
        assertEquals(254_300L, jpy.amountMinor)
    }

    @Test
    fun parsesChineseSellHkWithExplicitDateFeeAndTax() {
        val res = NlBookkeepingParser.parse(
            input = "2026-12-10 卖出 200 股 00700 港币 价格 412.5 佣金 18 印花税 82.5",
            today = fixedToday,
        )
        assertEquals("transaction_draft", res.draftKind)
        assertEquals("SELL", res.eventType)
        assertEquals("00700", res.symbol)
        assertEquals("HK", res.market)
        assertEquals("HKD", res.currency)
        assertEquals(200L * 100_000_000L, res.quantityScaled)
        assertEquals(412_500_000L, res.unitPriceScaled)
        assertEquals(8_250_000L, res.amountMinor)
        assertEquals(1_800L, res.feeMinor)
        assertEquals(8_250L, res.taxMinor)
        assertEquals("2026-12-10", res.eventDate)
    }

    @Test
    fun parsesEnglishBuyAndSellUsEquities() {
        val buy = NlBookkeepingParser.parse(
            input = "Buy 10 shares VOO at $520.40 fee $1.50",
            today = fixedToday,
        )
        assertEquals("transaction_draft", buy.draftKind)
        assertEquals("BUY", buy.eventType)
        assertEquals("VOO", buy.symbol)
        assertEquals("US", buy.market)
        assertEquals("USD", buy.currency)
        assertEquals(10L * 100_000_000L, buy.quantityScaled)
        assertEquals(520_400_000L, buy.unitPriceScaled)
        assertEquals(520_400L, buy.amountMinor)
        assertEquals(150L, buy.feeMinor)

        val sell = NlBookkeepingParser.parse(
            input = "Yesterday sell 5 MSFT @ 430 USD tax 2.50",
            today = fixedToday,
        )
        assertEquals("transaction_draft", sell.draftKind)
        assertEquals("SELL", sell.eventType)
        assertEquals("MSFT", sell.symbol)
        assertEquals("US", sell.market)
        assertEquals("USD", sell.currency)
        assertEquals(5L * 100_000_000L, sell.quantityScaled)
        assertEquals(430_000_000L, sell.unitPriceScaled)
        assertEquals(215_000L, sell.amountMinor)
        assertEquals(250L, sell.taxMinor)
        assertEquals("2026-12-14", sell.eventDate)
    }

    @Test
    fun parsesDividendsInterestCashFlowsAndJournalNotes() {
        val cnDiv = NlBookkeepingParser.parse("510300 分红 1280.50 元", today = fixedToday)
        assertEquals("transaction_draft", cnDiv.draftKind)
        assertEquals("DIVIDEND", cnDiv.eventType)
        assertEquals("510300", cnDiv.symbol)
        assertEquals(128_050L, cnDiv.amountMinor)
        assertEquals("CNY", cnDiv.currency)

        val enDiv = NlBookkeepingParser.parse("Dividend 245.80 USD from VOO", today = fixedToday)
        assertEquals("transaction_draft", enDiv.draftKind)
        assertEquals("DIVIDEND", enDiv.eventType)
        assertEquals("VOO", enDiv.symbol)
        assertEquals(24_580L, enDiv.amountMinor)
        assertEquals("USD", enDiv.currency)

        val interest = NlBookkeepingParser.parse("收到利息 320 元", today = fixedToday)
        assertEquals("transaction_draft", interest.draftKind)
        assertEquals("INTEREST", interest.eventType)
        assertEquals(32_000L, interest.amountMinor)

        val deposit = NlBookkeepingParser.parse("昨天存入 2万 人民币", today = fixedToday)
        assertEquals("cash_flow_draft", deposit.draftKind)
        assertEquals("DEPOSIT", deposit.eventType)
        assertEquals(2_000_000L, deposit.amountMinor)
        assertEquals("CNY", deposit.currency)
        assertEquals("2026-12-14", deposit.eventDate)
        assertNull(deposit.symbol)

        val withdraw = NlBookkeepingParser.parse("Withdraw 1500 CNY", today = fixedToday)
        assertEquals("cash_flow_draft", withdraw.draftKind)
        assertEquals("WITHDRAW", withdraw.eventType)
        assertEquals(150_000L, withdraw.amountMinor)
        assertEquals("CNY", withdraw.currency)

        val cnNote = NlBookkeepingParser.parse("复盘：今天沪深300放量突破，严格遵守定投纪律", today = fixedToday)
        assertEquals("journal_note_draft", cnNote.draftKind)
        assertEquals("NOTE", cnNote.eventType)
        assertEquals(0L, cnNote.amountMinor)
        assertEquals("今天沪深300放量突破，严格遵守定投纪律", cnNote.note)

        val enNote = NlBookkeepingParser.parse("Note: Rebalanced bond sleeve after CPI release", today = fixedToday)
        assertEquals("journal_note_draft", enNote.draftKind)
        assertEquals("NOTE", enNote.eventType)
        assertEquals("Rebalanced bond sleeve after CPI release", enNote.note)
    }
}
