package io.github.suirinx.gildstep.domain.ledger

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.PortfolioScope

data class PeriodHoldingAttributionInput(
    val symbol: String,
    val currency: String,
    val qtyScaled: Long,
    val startPriceScaled: Long,
    val endPriceScaled: Long,
    val startFxMicros: Long,
    val endFxMicros: Long,
    val dividendGrossNativeMinor: Long = 0L,
    val dividendTaxNativeMinor: Long = 0L,
    val dividendFxMicros: Long = endFxMicros,
    val feeNativeMinor: Long = 0L,
    val feeFxMicros: Long = endFxMicros,
)

data class PeriodHoldingAttributionResult(
    val symbol: String,
    val currency: String,
    val startNativeMinor: Long,
    val endNativeMinor: Long,
    val startBaseMinor: Long,
    val endBaseMinor: Long,
    val pricePnlMinor: Long,
    val fxPnlMinor: Long,
    val dividendNetMinor: Long,
    val feeMinor: Long,
    val totalPnlMinor: Long,
    val conservationExact: Boolean,
)

data class PeriodAttributionTotals(
    val startBaseMinor: Long,
    val endBaseMinor: Long,
    val pricePnlMinor: Long,
    val fxPnlMinor: Long,
    val dividendNetMinor: Long,
    val feeMinor: Long,
    val totalPnlMinor: Long,
    val conservationExact: Boolean,
)

data class PeriodThreeFactorAttributionResult(
    val baseCurrency: String,
    val holdings: List<PeriodHoldingAttributionResult>,
    val totals: PeriodAttributionTotals,
)

data class AttributionBucket(
    val key: String,
    val amountBaseMinor: Long,
    val drilldownEventIds: List<String>,
)

/**
 * Dual-scope (`INVESTMENT` / `NET_WORTH`) Plain-Language Return Attribution Waterfall:
 * `新增投入 + 价格涨跌 + 分红利息 + 汇率影响 - 费用税费 = 真实赚到的钱`
 */
data class ReturnAttributionWaterfall(
    val scope: PortfolioScope,
    val periodLabel: String,
    val baseCurrency: String,
    val netContributionBaseMinor: Long,
    val priceChangeBaseMinor: Long,
    val dividendInterestBaseMinor: Long,
    val fxImpactBaseMinor: Long,
    val feesAndTaxBaseMinor: Long,
    val netProfitBaseMinor: Long,
    val reconciled: Boolean,
    val hasMissingPrices: Boolean,
    val hasMissingFx: Boolean,
    val buckets: List<AttributionBucket>,
)

object AttributionCalculator {

    /**
     * Exact Period 3-Factor Return Attribution (`docs/V1_4_CONTRACT.md` Section A.2):
     * - Start-FX Price / End-Value FX with Zero-FX-Move Purity (`currency == base || startFx == endFx => fxPnl = 0`)
     * - Guarantees exact 0-residual integer conservation:
     *   `pricePnlMinor + fxPnlMinor + dividendNetMinor - feeMinor == totalPnlMinor`
     */
    fun computeThreeFactorPeriodAttribution(
        baseCurrency: String,
        holdings: List<PeriodHoldingAttributionInput>,
    ): PeriodThreeFactorAttributionResult {
        val normBase = baseCurrency.trim().uppercase()
        val results = ArrayList<PeriodHoldingAttributionResult>(holdings.size)

        var totalStartBase = 0L
        var totalEndBase = 0L
        var totalPricePnl = 0L
        var totalFxPnl = 0L
        var totalDividendNet = 0L
        var totalFee = 0L
        var totalPnl = 0L

        for (h in holdings) {
            val ccy = h.currency.trim().uppercase()
            val startNative = MoneyMath.calcGrossMinor(h.qtyScaled, h.startPriceScaled, ccy)
            val endNative = MoneyMath.calcGrossMinor(h.qtyScaled, h.endPriceScaled, ccy)
            val startBase = MoneyMath.convertCurrencyMinor(startNative, ccy, normBase, h.startFxMicros)
                ?: throw IllegalArgumentException("Missing start FX for $ccy->$normBase")
            val endBase = MoneyMath.convertCurrencyMinor(endNative, ccy, normBase, h.endFxMicros)
                ?: throw IllegalArgumentException("Missing end FX for $ccy->$normBase")

            val pricePnl: Long
            val fxPnl: Long
            if (ccy == normBase || h.startFxMicros == h.endFxMicros) {
                fxPnl = 0L
                pricePnl = endBase - startBase
            } else {
                pricePnl = MoneyMath.convertCurrencyMinor(endNative - startNative, ccy, normBase, h.startFxMicros)
                    ?: throw IllegalArgumentException("Missing start FX for price attribution $ccy->$normBase")
                fxPnl = (endBase - startBase) - pricePnl
            }

            val divNetNative = h.dividendGrossNativeMinor - h.dividendTaxNativeMinor
            val divNetBase = if (divNetNative == 0L) {
                0L
            } else {
                MoneyMath.convertCurrencyMinor(divNetNative, ccy, normBase, h.dividendFxMicros)
                    ?: throw IllegalArgumentException("Missing dividend FX for $ccy->$normBase")
            }

            val feeBase = if (h.feeNativeMinor == 0L) {
                0L
            } else {
                MoneyMath.convertCurrencyMinor(h.feeNativeMinor, ccy, normBase, h.feeFxMicros)
                    ?: throw IllegalArgumentException("Missing fee FX for $ccy->$normBase")
            }

            val holdingTotalPnl = (endBase - startBase) + divNetBase - feeBase
            val exact = (pricePnl + fxPnl + divNetBase - feeBase) == holdingTotalPnl

            results += PeriodHoldingAttributionResult(
                symbol = h.symbol,
                currency = ccy,
                startNativeMinor = startNative,
                endNativeMinor = endNative,
                startBaseMinor = startBase,
                endBaseMinor = endBase,
                pricePnlMinor = pricePnl,
                fxPnlMinor = fxPnl,
                dividendNetMinor = divNetBase,
                feeMinor = feeBase,
                totalPnlMinor = holdingTotalPnl,
                conservationExact = exact,
            )

            totalStartBase += startBase
            totalEndBase += endBase
            totalPricePnl += pricePnl
            totalFxPnl += fxPnl
            totalDividendNet += divNetBase
            totalFee += feeBase
            totalPnl += holdingTotalPnl
        }

        val portfolioExact = (totalPricePnl + totalFxPnl + totalDividendNet - totalFee) == totalPnl &&
            results.all { it.conservationExact }

        return PeriodThreeFactorAttributionResult(
            baseCurrency = normBase,
            holdings = results,
            totals = PeriodAttributionTotals(
                startBaseMinor = totalStartBase,
                endBaseMinor = totalEndBase,
                pricePnlMinor = totalPricePnl,
                fxPnlMinor = totalFxPnl,
                dividendNetMinor = totalDividendNet,
                feeMinor = totalFee,
                totalPnlMinor = totalPnl,
                conservationExact = portfolioExact,
            ),
        )
    }

    fun computeWaterfall(
        summary: PortfolioValuationSummary,
        events: List<LedgerEventRecord>,
        periodLabel: String,
    ): ReturnAttributionWaterfall {
        // P0-15: Include realized P&L from BOTH open and fully-closed positions!
        val priceChange = summary.realizedPricePnlBaseMinor + summary.holdings.sumOf { h ->
            h.unrealizedPricePnlBaseMinor ?: 0L
        }
        val fxImpact = summary.realizedFxPnlBaseMinor + summary.holdings.sumOf { h ->
            h.unrealizedFxPnlBaseMinor ?: 0L
        }
        val dividends = summary.dividendInterestBaseMinor
        val feesTax = summary.feesAndTaxBaseMinor
        val netContribution = summary.netCashInflowBaseMinor
        val netProfit = priceChange + dividends + fxImpact - feesTax

        val activeEvents = events.filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
        val contributionIds = activeEvents
            .filter { it.eventType in setOf("DEPOSIT", "WITHDRAW", "CONTRIBUTION", "REDEMPTION") }
            .map { it.id }
        val priceIds = activeEvents
            .filter { it.eventType in setOf("BUY", "SELL", "OPENING_POSITION", "HOLDINGS_SNAPSHOT") }
            .map { it.id }
        val dividendIds = activeEvents
            .filter { it.eventType in setOf("DIVIDEND", "INTEREST", "DRIP") }
            .map { it.id }
        val feeIds = activeEvents
            .filter { it.eventType in setOf("FEE", "DIVIDEND_TAX_ADJUSTMENT", "BUY", "SELL") }
            .map { it.id }

        val hasMissingPrices = summary.missingPriceSymbols.isNotEmpty()
        val hasMissingFx = summary.missingFxCurrencies.isNotEmpty()

        val buckets = listOf(
            AttributionBucket("net_contribution", netContribution, contributionIds),
            AttributionBucket("price_change", priceChange, priceIds),
            AttributionBucket("dividends_interest", dividends, dividendIds),
            AttributionBucket("fx_impact", fxImpact, priceIds),
            AttributionBucket("fees_tax", -feesTax, feeIds),
        )

        return ReturnAttributionWaterfall(
            scope = summary.scope,
            periodLabel = periodLabel,
            baseCurrency = summary.baseCurrency,
            netContributionBaseMinor = netContribution,
            priceChangeBaseMinor = priceChange,
            dividendInterestBaseMinor = dividends,
            fxImpactBaseMinor = fxImpact,
            feesAndTaxBaseMinor = feesTax,
            netProfitBaseMinor = netProfit,
            reconciled = !hasMissingPrices && !hasMissingFx && summary.quarantinedBucketKeys.isEmpty(),
            hasMissingPrices = hasMissingPrices,
            hasMissingFx = hasMissingFx,
            buckets = buckets,
        )
    }
}
