package io.github.suirinx.gildstep.domain.ledger

import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.PortfolioScope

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
