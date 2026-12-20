package io.github.suirinx.gildstep.domain.ledger

import androidx.compose.runtime.Immutable
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyMath.toLongExactCompat
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.CashEntryRecord
import io.github.suirinx.gildstep.model.FxHistoryRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.InstrumentRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.PositionEntryRecord
import io.github.suirinx.gildstep.model.QuoteHistoryRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import java.math.BigInteger
import java.time.Instant

data class WacStepInput(
    val id: String,
    val businessDate: String,
    val opType: String,
    val quantityScaled: Long = 0L,
    val unitPriceScaled: Long = 0L,
    val grossAmountMinor: Long? = null,
    val feeMinor: Long = 0L,
    val taxMinor: Long = 0L,
    val txFxRateMicros: Long = MoneyMath.FX_SCALE,
    val splitRatioMicros: Long? = null,
    val reversesStepId: String? = null,
    val costBasisOverrideMinor: Long? = null,
)

data class WacCheckpoint(
    val afterStepId: String,
    val qtyScaled: Long,
    val costBasisNativeMinor: Long,
    val costBasisBaseMinor: Long,
    val avgCostUnitPriceScaled: Long,
    val realizedPricePnlBaseMinor: Long,
    val realizedFxPnlBaseMinor: Long,
    val dividendGrossBaseMinor: Long,
    val uncapitalizedFeeBaseMinor: Long,
    val netRealizedPnlBaseMinor: Long,
)

sealed interface WacSimulationResult {
    data class Ok(
        val checkpoints: List<WacCheckpoint>,
        val finalState: WacCheckpoint?,
        val effectiveReversalCount: Int = 0,
    ) : WacSimulationResult

    data class OversellError(
        val errorCode: String = "OVERSELL_ERROR",
        val failedStepId: String,
        val availableQtyScaled: Long,
        val attemptedSellQtyScaled: Long,
        val quarantineBucketType: String = "position",
        val completedCheckpointsBeforeFailure: List<WacCheckpoint>,
    ) : WacSimulationResult
}

@Immutable
data class ComputedHolding(
    val assetId: String,
    val instrumentId: String,
    val accountId: String,
    val symbol: String,
    val name: String,
    val market: String,
    val assetClass: String,
    val currency: String,
    val includeInInvestment: Boolean,
    val quantityScaled: Long,
    val costBasisNativeMinor: Long,
    val costBasisBaseMinor: Long?,
    val avgCostUnitPriceScaled: Long,
    val marketPriceScaled: Long?,
    val prevClosePriceScaled: Long?,
    val marketValueNativeMinor: Long?,
    val marketValueBaseMinor: Long?,
    val unrealizedPnlBaseMinor: Long?,
    val unrealizedPricePnlBaseMinor: Long?,
    val unrealizedFxPnlBaseMinor: Long?,
    val returnBps: Int?,
    val dailyPnlBaseMinor: Long?,
    val realizedPricePnlBaseMinor: Long,
    val realizedFxPnlBaseMinor: Long,
    val dividendGrossBaseMinor: Long,
    val uncapitalizedFeeBaseMinor: Long,
    val missingPrice: Boolean,
    val missingFx: Boolean,
    val quarantined: Boolean = false,
    val quoteSource: String? = null,
    val quotePriceType: String? = null,
    val quoteObservedAtUtc: String? = null,
    val quoteFetchedAtUtc: String? = null,
    val quoteQuality: String? = null,
)

@Immutable
data class ComputedAccountCash(
    val accountId: String,
    val accountName: String,
    val currency: String,
    val includeInInvestment: Boolean,
    val isLiquidCash: Boolean,
    val balanceNativeMinor: Long,
    val frozenNativeMinor: Long,
    val availableNativeMinor: Long,
    val balanceBaseMinor: Long?,
    val missingFx: Boolean,
)

@Immutable
data class PortfolioValuationSummary(
    val scope: PortfolioScope,
    val asOfDate: String,
    val baseCurrency: String,
    val holdings: List<ComputedHolding>,
    val cashBuckets: List<ComputedAccountCash>,
    val totalHoldingsMarketValueBaseMinor: Long,
    val totalCashBaseMinor: Long,
    val totalAssetsBaseMinor: Long,
    val totalLiabilitiesBaseMinor: Long,
    val netWorthBaseMinor: Long,
    val dailyPnlBaseMinor: Long?,
    val dailyReturnBps: Int?,
    val realizedPnlBaseMinor: Long,
    val realizedPricePnlBaseMinor: Long = realizedPnlBaseMinor,
    val realizedFxPnlBaseMinor: Long = 0L,
    val unrealizedPnlBaseMinor: Long,
    val dividendInterestBaseMinor: Long,
    val feesAndTaxBaseMinor: Long,
    val netCashInflowBaseMinor: Long,
    val trueInvestableCashBaseMinor: Long?,
    val liquidAvailableCashBaseMinor: Long = 0L,
    val reservedObligationsBaseMinor: Long = 0L,
    val unpaidCreditCardBaseMinor: Long = 0L,
    val valuedHoldingCount: Int = holdings.count { it.marketValueBaseMinor != null },
    val totalHoldingCount: Int = holdings.size,
    val missingPriceSymbols: List<String>,
    val missingFxCurrencies: List<String>,
    val quarantinedBucketKeys: Set<String>,
)

/**
 * Pure deterministic fixed-scale accounting & valuation engine (eliminates P0-05 `OptimisticProjectionMerger`).
 *
 * Computes all 15 independent Android financial calculations using `BigInteger` + `Half-Even`:
 * 1. Current holdings qty  2. WAC cost basis  3. Market value  4. Realized P&L
 * 5. Unrealized P&L  6. Dividends & interest  7. Fees & taxes  8. Daily P&L
 * 9. Net cash inflow/outflow  10. Total assets  11. Net worth (`investment` vs `net_worth` isolated)
 * 12. True Investable Cash  13-15. Feeds PnL Calendar, TWR/XIRR, Price+FX Attribution & Time Machine.
 */
object LedgerEngine {

    /**
     * Runs deterministic WAC accounting over a single holding bucket's steps.
     * Supports concurrent reversal idempotency (Gate #10) and strict oversell quarantine (Gate #09).
     */
    fun simulatePositionBucket(
        currency: String,
        baseCurrency: String,
        steps: List<WacStepInput>,
    ): WacSimulationResult {
        // Gate #10: deduplicate concurrent reversals targeting the same stepId
        val reversedIds = linkedSetOf<String>()
        for (step in steps) {
            if (step.opType.equals("REVERSAL", ignoreCase = true) && !step.reversesStepId.isNullOrBlank()) {
                reversedIds.add(step.reversesStepId)
            }
        }
        val effectiveReversalCount = reversedIds.size

        var qtyScaled = 0L
        var costNative = 0L
        var costBase = 0L
        var realizedPriceBase = 0L
        var realizedFxBase = 0L
        var dividendGrossBase = 0L
        var uncapFeeBase = 0L

        val checkpoints = mutableListOf<WacCheckpoint>()

        for (step in steps) {
            val op = step.opType.trim().uppercase()
            if (op == "REVERSAL") continue
            if (step.id in reversedIds) continue

            val fxMicros = if (currency.equals(baseCurrency, ignoreCase = true)) {
                MoneyMath.FX_SCALE
            } else {
                step.txFxRateMicros
            }

            when (op) {
                "BUY", "OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT",
                "LEGACY_MATCHED", "TRANSFER_EXTERNAL", "FUND_SUBSCRIBE_CONFIRM" -> {
                    val grossNative = step.grossAmountMinor
                        ?: MoneyMath.calcGrossMinor(step.quantityScaled, step.unitPriceScaled, currency)
                    val addNative = step.costBasisOverrideMinor ?: (grossNative + step.feeMinor + step.taxMinor)
                    val addBase = MoneyMath.convertCurrencyMinor(addNative, currency, baseCurrency, fxMicros)
                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    qtyScaled += step.quantityScaled
                    costNative += addNative
                    costBase += addBase
                }

                "DRIP" -> {
                    // Align with Desktop accounting.ts: DRIP reinvests net after tax & fee;
                    // capitalized cost basis = grossNative - taxMinor (unless overridden),
                    // while crediting dividendGrossBase & uncapFeeBase (withholding tax).
                    if (step.quantityScaled > 0L) {
                        val grossNative = step.grossAmountMinor
                            ?: MoneyMath.calcGrossMinor(step.quantityScaled, step.unitPriceScaled, currency)
                        val addNative = step.costBasisOverrideMinor
                            ?: (grossNative - step.taxMinor).coerceAtLeast(0L)
                        val addBase = MoneyMath.convertCurrencyMinor(addNative, currency, baseCurrency, fxMicros)
                            ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                        val taxBase = if (step.taxMinor != 0L) {
                            MoneyMath.convertCurrencyMinor(step.taxMinor, currency, baseCurrency, fxMicros)
                                ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                        } else {
                            0L
                        }
                        val grossDivBase = if (step.costBasisOverrideMinor == null && grossNative >= step.taxMinor) {
                            addBase + taxBase
                        } else {
                            MoneyMath.convertCurrencyMinor(grossNative, currency, baseCurrency, fxMicros)
                                ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                        }
                        dividendGrossBase += grossDivBase
                        uncapFeeBase += taxBase
                        qtyScaled += step.quantityScaled
                        costNative += addNative
                        costBase += addBase
                    }
                }

                "CALIBRATION", "CALIBRATE_SHARES" -> {
                    // Align with Desktop accounting.ts: signed quantityScaled calibration with
                    // proportional cost-basis adjustment on downward reduction and ZERO fake realized loss.
                    val deltaQty = step.quantityScaled
                    when {
                        deltaQty == 0L -> {
                            val overrideNative = step.costBasisOverrideMinor
                            if (overrideNative != null && qtyScaled > 0L) {
                                val overrideBase = MoneyMath.convertCurrencyMinor(overrideNative, currency, baseCurrency, fxMicros)
                                    ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                                costNative = overrideNative
                                costBase = overrideBase
                            }
                        }

                        deltaQty > 0L -> {
                            qtyScaled += deltaQty
                            val overrideNative = step.costBasisOverrideMinor
                            if (overrideNative != null) {
                                val overrideBase = MoneyMath.convertCurrencyMinor(overrideNative, currency, baseCurrency, fxMicros)
                                    ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                                costNative = overrideNative
                                costBase = overrideBase
                            } else {
                                val addNative = step.grossAmountMinor
                                    ?: MoneyMath.calcGrossMinor(deltaQty, step.unitPriceScaled, currency)
                                if (addNative > 0L) {
                                    val addBase = MoneyMath.convertCurrencyMinor(addNative, currency, baseCurrency, fxMicros)
                                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                                    costNative += addNative
                                    costBase += addBase
                                }
                            }
                        }

                        else -> {
                            val reduceQty = -deltaQty
                            if (reduceQty > qtyScaled) {
                                return WacSimulationResult.OversellError(
                                    failedStepId = step.id,
                                    availableQtyScaled = qtyScaled,
                                    attemptedSellQtyScaled = reduceQty,
                                    completedCheckpointsBeforeFailure = checkpoints.toList(),
                                )
                            }
                            val remainingQty = qtyScaled - reduceQty
                            val overrideNative = step.costBasisOverrideMinor
                            when {
                                remainingQty == 0L -> {
                                    qtyScaled = 0L
                                    costNative = 0L
                                    costBase = 0L
                                }

                                overrideNative != null -> {
                                    val overrideBase = MoneyMath.convertCurrencyMinor(overrideNative, currency, baseCurrency, fxMicros)
                                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                                    qtyScaled = remainingQty
                                    costNative = overrideNative
                                    costBase = overrideBase
                                }

                                else -> {
                                    val prevQty = qtyScaled
                                    qtyScaled = remainingQty
                                    if (prevQty > 0L) {
                                        costNative = MoneyMath.mulDivHalfEven(
                                            BigInteger.valueOf(costNative),
                                            BigInteger.valueOf(remainingQty),
                                            BigInteger.valueOf(prevQty),
                                        ).toLongExactCompat()
                                        costBase = MoneyMath.mulDivHalfEven(
                                            BigInteger.valueOf(costBase),
                                            BigInteger.valueOf(remainingQty),
                                            BigInteger.valueOf(prevQty),
                                        ).toLongExactCompat()
                                    }
                                }
                            }
                        }
                    }
                }

                "TRANSFER_INTERNAL" -> {
                    // Align with Desktop accounting.ts: internal transfer carries cost basis proportionally
                    // on outgoing leg (qty < 0) without realizing P&L, and adds carried/gross cost on incoming leg (qty > 0).
                    val deltaQty = step.quantityScaled
                    if (deltaQty < 0L) {
                        val transferQty = -deltaQty
                        if (transferQty > qtyScaled) {
                            return WacSimulationResult.OversellError(
                                failedStepId = step.id,
                                availableQtyScaled = qtyScaled,
                                attemptedSellQtyScaled = transferQty,
                                completedCheckpointsBeforeFailure = checkpoints.toList(),
                            )
                        }
                        val remainingQty = qtyScaled - transferQty
                        val carriedNative = if (remainingQty == 0L) {
                            costNative
                        } else {
                            MoneyMath.mulDivHalfEven(
                                BigInteger.valueOf(costNative),
                                BigInteger.valueOf(transferQty),
                                BigInteger.valueOf(qtyScaled),
                            ).toLongExactCompat()
                        }
                        val carriedBase = if (remainingQty == 0L) {
                            costBase
                        } else {
                            MoneyMath.mulDivHalfEven(
                                BigInteger.valueOf(costBase),
                                BigInteger.valueOf(transferQty),
                                BigInteger.valueOf(qtyScaled),
                            ).toLongExactCompat()
                        }
                        qtyScaled = remainingQty
                        costNative -= carriedNative
                        costBase -= carriedBase
                        if (qtyScaled == 0L) {
                            costNative = 0L
                            costBase = 0L
                        }
                    } else if (deltaQty > 0L) {
                        val addNative = step.costBasisOverrideMinor
                            ?: step.grossAmountMinor
                            ?: MoneyMath.calcGrossMinor(deltaQty, step.unitPriceScaled, currency)
                        val addBase = MoneyMath.convertCurrencyMinor(addNative, currency, baseCurrency, fxMicros)
                            ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                        qtyScaled += deltaQty
                        costNative += addNative
                        costBase += addBase
                    }
                }

                "FUND_SUBSCRIBE_PENDING" -> {
                    // Redline #7: Pending OTC fund subscription NEVER fabricates confirmed shares
                }

                "SPLIT", "CORPORATE_ACTION" -> {
                    val ratio = step.splitRatioMicros ?: MoneyMath.FX_SCALE
                    if (qtyScaled > 0L && ratio > 0L) {
                        qtyScaled = MoneyMath.mulDivHalfEven(qtyScaled, ratio, MoneyMath.FX_SCALE)
                    }
                }

                "DIVIDEND", "INTEREST" -> {
                    val grossNative = step.grossAmountMinor ?: 0L
                    val grossBase = MoneyMath.convertCurrencyMinor(grossNative, currency, baseCurrency, fxMicros)
                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    val feeTaxBase = MoneyMath.convertCurrencyMinor(
                        step.feeMinor + step.taxMinor,
                        currency,
                        baseCurrency,
                        fxMicros,
                    ) ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    dividendGrossBase += grossBase
                    uncapFeeBase += feeTaxBase
                }

                "DIVIDEND_TAX_ADJUSTMENT" -> {
                    // Tax refunds carry negative taxMinor/grossAmountMinor: preserve negative sign
                    // so uncapFeeBase decreases and netRealized increases!
                    val taxFeeSum = step.feeMinor + step.taxMinor
                    val feeTaxNative = if (taxFeeSum != 0L) taxFeeSum else (step.grossAmountMinor ?: 0L)
                    val feeTaxBase = MoneyMath.convertCurrencyMinor(feeTaxNative, currency, baseCurrency, fxMicros)
                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    uncapFeeBase += feeTaxBase
                }

                "FEE" -> {
                    val feeTaxNative = (step.feeMinor + step.taxMinor).takeIf { it != 0L }
                        ?: (step.grossAmountMinor ?: 0L)
                    val feeTaxBase = MoneyMath.convertCurrencyMinor(feeTaxNative, currency, baseCurrency, fxMicros)
                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    uncapFeeBase += feeTaxBase
                }

                "SELL", "REDEMPTION" -> {
                    if (step.quantityScaled > qtyScaled) {
                        // Gate #09 & P0-05: NEVER clamp to zero; preserve both ops and quarantine bucket!
                        return WacSimulationResult.OversellError(
                            failedStepId = step.id,
                            availableQtyScaled = qtyScaled,
                            attemptedSellQtyScaled = step.quantityScaled,
                            completedCheckpointsBeforeFailure = checkpoints.toList(),
                        )
                    }

                    val grossNative = step.grossAmountMinor
                        ?: MoneyMath.calcGrossMinor(step.quantityScaled, step.unitPriceScaled, currency)

                    val isFullClose = step.quantityScaled == qtyScaled
                    val releasedNative = if (isFullClose) {
                        costNative
                    } else {
                        MoneyMath.mulDivHalfEven(
                            BigInteger.valueOf(costNative),
                            BigInteger.valueOf(step.quantityScaled),
                            BigInteger.valueOf(qtyScaled),
                        ).toLongExactCompat()
                    }
                    val releasedBase = if (isFullClose) {
                        costBase
                    } else {
                        MoneyMath.mulDivHalfEven(
                            BigInteger.valueOf(costBase),
                            BigInteger.valueOf(step.quantityScaled),
                            BigInteger.valueOf(qtyScaled),
                        ).toLongExactCompat()
                    }

                    val priceDiffNative = grossNative - releasedNative
                    val stepPricePnlBase = MoneyMath.convertCurrencyMinor(priceDiffNative, currency, baseCurrency, fxMicros)
                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    val releasedCostAtSellFxBase = MoneyMath.convertCurrencyMinor(releasedNative, currency, baseCurrency, fxMicros)
                        ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")
                    val stepFxPnlBase = releasedCostAtSellFxBase - releasedBase
                    val stepFeeTaxBase = MoneyMath.convertCurrencyMinor(
                        step.feeMinor + step.taxMinor,
                        currency,
                        baseCurrency,
                        fxMicros,
                    ) ?: throw IllegalStateException("Missing tx FX rate for ${step.id}")

                    qtyScaled -= step.quantityScaled
                    costNative -= releasedNative
                    costBase -= releasedBase
                    if (qtyScaled == 0L) {
                        costNative = 0L
                        costBase = 0L
                    }

                    realizedPriceBase += stepPricePnlBase
                    realizedFxBase += stepFxPnlBase
                    uncapFeeBase += stepFeeTaxBase
                }
            }

            val avgCost = if (qtyScaled > 0L) {
                MoneyMath.calcAvgUnitPriceScaled(costNative, qtyScaled, currency)
            } else {
                0L
            }
            val netRealized = realizedPriceBase + realizedFxBase + dividendGrossBase - uncapFeeBase
            checkpoints += WacCheckpoint(
                afterStepId = step.id,
                qtyScaled = qtyScaled,
                costBasisNativeMinor = costNative,
                costBasisBaseMinor = costBase,
                avgCostUnitPriceScaled = avgCost,
                realizedPricePnlBaseMinor = realizedPriceBase,
                realizedFxPnlBaseMinor = realizedFxBase,
                dividendGrossBaseMinor = dividendGrossBase,
                uncapitalizedFeeBaseMinor = uncapFeeBase,
                netRealizedPnlBaseMinor = netRealized,
            )
        }

        return WacSimulationResult.Ok(
            checkpoints = checkpoints,
            finalState = checkpoints.lastOrNull(),
            effectiveReversalCount = effectiveReversalCount,
        )
    }

    /**
     * Redline #8 (No Look-Ahead Bias): selects the latest historical quote for an instrument
     * whose `marketTradeDate <= valuationDate` AND `firstAvailableAt <= asOfTimestampUtc`.
     */
    fun selectHistoricalQuoteNoLookAhead(
        observations: List<QuoteHistoryRecord>,
        valuationDate: String,
        asOfTimestampUtc: String,
    ): QuoteHistoryRecord? {
        val cutoffInstant = Instant.parse(asOfTimestampUtc)
        return observations
            .asSequence()
            .filter { obs ->
                obs.marketTradeDate <= valuationDate &&
                    runCatching { !Instant.parse(obs.firstAvailableAt).isAfter(cutoffInstant) }
                        .getOrDefault(false)
            }
            .maxWithOrNull(compareBy<QuoteHistoryRecord> { it.marketTradeDate }.thenBy { it.firstAvailableAt })
    }

    /**
     * Evaluates a single holding valuation into [baseCurrency] respecting FX Redline #5 (zero 1:1 fallback).
     */
    fun evaluateHoldingBaseValue(
        quantityScaled: Long,
        priceScaled: Long?,
        holdingCurrency: String,
        baseCurrency: String,
        fxRateMicros: Long?,
    ): Pair<Long?, String> {
        if (priceScaled == null || priceScaled <= 0L) return null to "MISSING_PRICE"
        val nativeMinor = MoneyMath.calcGrossMinor(quantityScaled, priceScaled, holdingCurrency)
        if (holdingCurrency.equals(baseCurrency, ignoreCase = true)) {
            return nativeMinor to "OK"
        }
        if (fxRateMicros == null || fxRateMicros <= 0L) {
            return null to "MISSING_FX"
        }
        val baseMinor = MoneyMath.convertCurrencyMinor(nativeMinor, holdingCurrency, baseCurrency, fxRateMicros)
            ?: return null to "MISSING_FX"
        return baseMinor to "OK"
    }

    /**
     * Full portfolio evaluation and Point-in-Time historical replay (`asOfDate` + optional `asOfTimestampUtc`).
     * Enforces strict `PortfolioScope.INVESTMENT` vs `PortfolioScope.NET_WORTH` isolation.
     */
    fun computePortfolioSummary(
        scope: PortfolioScope,
        asOfDate: String,
        baseCurrency: String,
        accounts: List<AccountRecord>,
        assets: List<AssetRecord>,
        events: List<LedgerEventRecord>,
        positionEntries: List<PositionEntryRecord>,
        cashEntries: List<CashEntryRecord>,
        quoteSnapshots: Map<String, QuoteSnapshotRecord>,
        fxSnapshots: Map<String, FxSnapshotRecord>,
        unpaidCreditCardBaseMinor: Long = 0L,
        mandatory30dObligationsBaseMinor: Long = 0L,
        historicalQuotesByInstrument: Map<String, List<QuoteHistoryRecord>>? = null,
        asOfTimestampUtc: String? = null,
        instruments: List<InstrumentRecord> = emptyList(),
        fxHistory: Map<String, List<FxHistoryRecord>>? = null,
    ): PortfolioValuationSummary {
        val accountMap = accounts.associateBy { it.id }
        val assetMap = assets.associateBy { it.id }
        val instrumentMap = instruments.associateBy { it.id }

        // P0-12: Unified multi-key quote lookup (`instrumentId` DB UUID <-> canonical `identityKey` <-> resolved key)
        fun candidateQuoteKeys(asset: AssetRecord): List<String> = buildList {
            add(asset.instrumentId)
            instrumentMap[asset.instrumentId]?.identityKey?.let { add(it) }
            runCatching {
                InstrumentIdentityResolver.resolve(
                    symbol = asset.symbol,
                    market = asset.market,
                    assetType = if (asset.assetClass == "etf") "etf" else null,
                    currencyOverride = asset.currency,
                ).identityKey
            }.getOrNull()?.let { add(it) }
        }.distinct()

        // Deduplicate reversed events (Gate #10 idempotent reversals)
        val activeEvents = events.filter {
            it.businessDate <= asOfDate && it.materializedStatus != "quarantined"
        }
        val reversedEventIds = activeEvents
            .mapNotNull { if (it.eventType == "REVERSAL") it.reversesEventId else null }
            .toSet()

        val effectiveEvents = activeEvents
            .filter { it.eventType != "REVERSAL" && it.id !in reversedEventIds && it.materializedStatus == "active" }
            .sortedWith(
                compareBy<LedgerEventRecord>(
                    { it.businessDate },
                    { it.intradaySequence ?: Int.MAX_VALUE },
                    { it.opPriorityRank },
                    { it.operationHash },
                ),
            )
        val effectiveEventMap = effectiveEvents.associateBy { it.id }
        val effectiveOrderIndex = effectiveEvents.withIndex().associate { it.value.id to it.index }

        val missingPriceSymbols = linkedSetOf<String>()
        val missingFxCurrencies = linkedSetOf<String>()
        val quarantinedBuckets = linkedSetOf<String>()

        val cutoffInstantOrNull = asOfTimestampUtc?.let { runCatching { Instant.parse(it) }.getOrNull() }

        fun resolveDirectOrInverseSpotFx(fromCurrency: String, toCurrency: String): Long? {
            val from = fromCurrency.trim().uppercase()
            val to = toCurrency.trim().uppercase()
            if (from == to) return MoneyMath.FX_SCALE
            val direct = fxSnapshots["$from/$to"]?.rateMicros
            if (direct != null && direct > 0L) return direct
            val inverse = fxSnapshots["$to/$from"]?.rateMicros
            if (inverse != null && inverse > 0L) {
                return MoneyMath.mulDivHalfEven(
                    BigInteger.valueOf(MoneyMath.FX_SCALE),
                    BigInteger.valueOf(MoneyMath.FX_SCALE),
                    BigInteger.valueOf(inverse),
                ).toLongExactCompat().takeIf { it > 0L }
            }
            return null
        }

        fun resolveFxToBase(currency: String): Long? {
            val from = currency.trim().uppercase()
            val to = baseCurrency.trim().uppercase()
            val direct = resolveDirectOrInverseSpotFx(from, to)
            if (direct != null) return direct
            // Single-hop CNY / USD pivot triangulation matching Desktop accounting.ts
            for (pivot in listOf("CNY", "USD")) {
                if (pivot == from || pivot == to) continue
                val leg1 = resolveDirectOrInverseSpotFx(from, pivot)
                val leg2 = resolveDirectOrInverseSpotFx(pivot, to)
                if (leg1 != null && leg2 != null) {
                    val cross = MoneyMath.mulDivHalfEven(
                        BigInteger.valueOf(leg1),
                        BigInteger.valueOf(leg2),
                        BigInteger.valueOf(MoneyMath.FX_SCALE),
                    ).toLongExactCompat()
                    if (cross > 0L) return cross
                }
            }
            return null
        }

        fun resolveDirectOrInverseHistoricalFx(fromCurrency: String, toCurrency: String, date: String): Long? {
            val histMap = fxHistory ?: return null
            val from = fromCurrency.trim().uppercase()
            val to = toCurrency.trim().uppercase()
            if (from == to) return MoneyMath.FX_SCALE

            fun latestRate(pair: String): Long? = histMap[pair]
                ?.asSequence()
                ?.filter { obs ->
                    obs.rateDate <= date && obs.rateMicros > 0L && (
                        cutoffInstantOrNull == null ||
                            runCatching { !Instant.parse(obs.firstAvailableAt).isAfter(cutoffInstantOrNull) }
                                .getOrDefault(false)
                        )
                }
                ?.maxWithOrNull(compareBy<FxHistoryRecord> { it.rateDate }.thenBy { it.firstAvailableAt })
                ?.rateMicros

            val direct = latestRate("$from/$to")
            if (direct != null) return direct
            val inverse = latestRate("$to/$from")
            if (inverse != null) {
                return MoneyMath.mulDivHalfEven(
                    BigInteger.valueOf(MoneyMath.FX_SCALE),
                    BigInteger.valueOf(MoneyMath.FX_SCALE),
                    BigInteger.valueOf(inverse),
                ).toLongExactCompat().takeIf { it > 0L }
            }
            return null
        }

        fun resolveHistoricalFxToBase(currency: String, date: String): Long? {
            if (fxHistory.isNullOrEmpty()) return null
            val from = currency.trim().uppercase()
            val to = baseCurrency.trim().uppercase()
            val direct = resolveDirectOrInverseHistoricalFx(from, to, date)
            if (direct != null) return direct
            for (pivot in listOf("CNY", "USD")) {
                if (pivot == from || pivot == to) continue
                val leg1 = resolveDirectOrInverseHistoricalFx(from, pivot, date)
                val leg2 = resolveDirectOrInverseHistoricalFx(pivot, to, date)
                if (leg1 != null && leg2 != null) {
                    val cross = MoneyMath.mulDivHalfEven(
                        BigInteger.valueOf(leg1),
                        BigInteger.valueOf(leg2),
                        BigInteger.valueOf(MoneyMath.FX_SCALE),
                    ).toLongExactCompat()
                    if (cross > 0L) return cross
                }
            }
            return null
        }

        // 1. Replay each (accountId, assetId) position bucket deterministically
        val posByAsset = positionEntries
            .filter { it.eventId in effectiveEventMap && it.pendingStatus == "settled" }
            .groupBy { it.assetId }

        val computedHoldings = mutableListOf<ComputedHolding>()
        var totalRealizedBase = 0L
        var totalRealizedPriceBase = 0L
        var totalRealizedFxBase = 0L
        var totalDividendInterestBase = 0L
        var totalFeesTaxBase = 0L
        var totalUnrealizedBase = 0L
        var totalHoldingsMvBase = 0L
        var totalLiabilitiesBase = 0L
        var dailyPnlBaseAccum = 0L
        var hasAnyDailyPnl = false

        for ((assetId, entries) in posByAsset) {
            val asset = assetMap[assetId] ?: continue
            val account = accountMap[asset.accountId] ?: continue
            val inInvestment = asset.includeInInvestment &&
                account.includeInInvestment &&
                asset.assetClass !in setOf("real_estate", "liability")

            if (scope == PortfolioScope.INVESTMENT && !inInvestment) {
                continue
            }

            val orderedEntries = entries.sortedBy { effectiveOrderIndex[it.eventId] ?: Int.MAX_VALUE }
            val fxMicros = resolveFxToBase(asset.currency)
            val isSameCurrency = asset.currency.equals(baseCurrency, ignoreCase = true)
            val missingFx = !isSameCurrency && fxMicros == null

            // Gate #12 (Zero 1:1 FX Fallback) + P1-6:
            // Only apply stored `txFxRateMicros` when `txBaseCurrency == current baseCurrency`
            // (which ALSO preserves legitimate 1.0 parity rates such as EUR/USD = 1_000_000L!).
            // When `baseCurrency` changed or `txBaseCurrency` is absent, NEVER apply an old baseCurrency's
            // stored `txFxRateMicros`; derive cleanly via historical/spot FX table (with pivot triangulation).
            fun resolveEffectiveStepFx(pe: PositionEntryRecord, businessDate: String): Long? {
                if (isSameCurrency) return MoneyMath.FX_SCALE
                val recordedBase = pe.txBaseCurrency?.trim()?.uppercase()?.takeIf { it.isNotEmpty() }
                if (recordedBase != null && recordedBase == baseCurrency.trim().uppercase() && pe.txFxRateMicros > 0L) {
                    return pe.txFxRateMicros
                }
                return resolveHistoricalFxToBase(asset.currency, businessDate) ?: fxMicros?.takeIf { it > 0L }
            }

            val allStepsHaveBaseFx = isSameCurrency || orderedEntries.all { pe ->
                val evt = effectiveEventMap[pe.eventId]!!
                resolveEffectiveStepFx(pe, evt.businessDate) != null
            }
            val simBaseCurrency = if (allStepsHaveBaseFx) baseCurrency else asset.currency
            val steps = orderedEntries.map { pe ->
                val evt = effectiveEventMap[pe.eventId]!!
                val stepFx = if (allStepsHaveBaseFx) {
                    resolveEffectiveStepFx(pe, evt.businessDate) ?: MoneyMath.FX_SCALE
                } else {
                    MoneyMath.FX_SCALE
                }
                val opUpper = evt.eventType.trim().uppercase()
                val signedQtyOp = opUpper in setOf("CALIBRATION", "CALIBRATE_SHARES", "TRANSFER_INTERNAL")
                val signedGrossOp = opUpper == "DIVIDEND_TAX_ADJUSTMENT"
                WacStepInput(
                    id = pe.id,
                    businessDate = evt.businessDate,
                    opType = evt.eventType,
                    quantityScaled = if (signedQtyOp) pe.quantityDeltaScaled else kotlin.math.abs(pe.quantityDeltaScaled),
                    unitPriceScaled = pe.unitPriceScaled,
                    grossAmountMinor = if (signedGrossOp) pe.grossAmountMinor else kotlin.math.abs(pe.grossAmountMinor),
                    feeMinor = pe.feeMinor,
                    taxMinor = pe.taxMinor,
                    txFxRateMicros = stepFx,
                    splitRatioMicros = pe.splitRatioMicros,
                    costBasisOverrideMinor = pe.costBasisOverrideMinor,
                )
            }

            val sim = simulatePositionBucket(asset.currency, simBaseCurrency, steps)
            val isQuarantined = sim is WacSimulationResult.OversellError
            val finalState = when (sim) {
                is WacSimulationResult.Ok -> sim.finalState
                is WacSimulationResult.OversellError -> {
                    quarantinedBuckets.add("position:${asset.accountId}:${asset.instrumentId}")
                    sim.completedCheckpointsBeforeFailure.lastOrNull()
                }
            } ?: continue

            val costBasisBaseOrNull: Long? = if (allStepsHaveBaseFx) finalState.costBasisBaseMinor else null
            val realizedPriceBase = if (allStepsHaveBaseFx) finalState.realizedPricePnlBaseMinor else 0L
            val realizedFxBase = if (allStepsHaveBaseFx) finalState.realizedFxPnlBaseMinor else 0L
            val dividendGrossBase = if (allStepsHaveBaseFx) finalState.dividendGrossBaseMinor else 0L
            val uncapFeeBase = if (allStepsHaveBaseFx) finalState.uncapitalizedFeeBaseMinor else 0L

            totalRealizedPriceBase += realizedPriceBase
            totalRealizedFxBase += realizedFxBase
            totalRealizedBase += realizedPriceBase + realizedFxBase
            totalDividendInterestBase += dividendGrossBase
            totalFeesTaxBase += uncapFeeBase

            if (finalState.qtyScaled <= 0L) continue

            // Resolve spot or point-in-time historical price (No Look-Ahead Bias + P0-12 unified key resolution!)
            val qKeys = candidateQuoteKeys(asset)
            var matchedQuoteSource: String? = null
            var matchedQuotePriceType: String? = null
            var matchedQuoteObservedAt: String? = null
            var matchedQuoteFetchedAt: String? = null
            var matchedQuoteQuality: String? = null
            val resolvedQuotePrice: Pair<Long?, Long?> = if (historicalQuotesByInstrument != null && asOfTimestampUtc != null) {
                val obsList = qKeys.firstNotNullOfOrNull { k ->
                    historicalQuotesByInstrument[k]?.takeIf { it.isNotEmpty() }
                }.orEmpty()
                val hist = selectHistoricalQuoteNoLookAhead(
                    observations = obsList,
                    valuationDate = asOfDate,
                    asOfTimestampUtc = asOfTimestampUtc,
                )
                val histTypeNorm = hist?.priceType?.trim()?.lowercase()
                matchedQuoteSource = hist?.source
                matchedQuotePriceType = hist?.priceType
                matchedQuoteObservedAt = hist?.observedAt
                matchedQuoteFetchedAt = hist?.firstAvailableAt
                matchedQuoteQuality = when {
                    hist == null -> null
                    histTypeNorm in setOf("prev_close", "previous_close", "eod", "close", "official_nav") -> "prev_close"
                    else -> "cached_stale"
                }
                hist?.priceScaled to hist?.prevCloseScaled
            } else {
                val snap = qKeys.firstNotNullOfOrNull { k -> quoteSnapshots[k] }
                matchedQuoteSource = snap?.source
                matchedQuotePriceType = snap?.priceType
                matchedQuoteObservedAt = snap?.observedAt
                matchedQuoteFetchedAt = snap?.fetchedAt
                matchedQuoteQuality = snap?.quality
                snap?.priceScaled to snap?.prevCloseScaled
            }

            val priceScaled = resolvedQuotePrice.first
            val prevCloseScaled = resolvedQuotePrice.second

            val missingPrice = priceScaled == null || priceScaled <= 0L

            if (missingPrice) missingPriceSymbols.add(asset.symbol)
            if (missingFx) missingFxCurrencies.add(asset.currency)

            val mvNative = if (!missingPrice) {
                MoneyMath.calcGrossMinor(finalState.qtyScaled, priceScaled, asset.currency)
            } else {
                null
            }
            val mvBase = if (mvNative != null && !missingFx) {
                MoneyMath.convertCurrencyMinor(mvNative, asset.currency, baseCurrency, fxMicros)
            } else {
                null
            }

            val unrealizedBase = if (mvBase != null && costBasisBaseOrNull != null) {
                mvBase - costBasisBaseOrNull
            } else {
                null
            }
            val unrealizedPriceBase = if (mvNative != null && !missingFx) {
                MoneyMath.convertCurrencyMinor(
                    mvNative - finalState.costBasisNativeMinor,
                    asset.currency,
                    baseCurrency,
                    fxMicros,
                )
            } else {
                null
            }
            val unrealizedFxBase = if (unrealizedBase != null && unrealizedPriceBase != null) {
                unrealizedBase - unrealizedPriceBase
            } else {
                null
            }
            val returnBps = if (unrealizedBase != null && costBasisBaseOrNull != null) {
                MoneyMath.calcReturnBps(unrealizedBase, costBasisBaseOrNull)
            } else {
                null
            }

            // P0-15: Accurate same-day intraday PnL (uses execution price for shares bought on asOfDate,
            // prevClose only for shares carried over from prior trading days!)
            val dailyPnlBase = if (!missingPrice && !missingFx && mvNative != null) {
                val sameDayEntries = orderedEntries.filter { pe -> effectiveEventMap[pe.eventId]?.businessDate == asOfDate }
                val sameDayBuyQty = sameDayEntries
                    .filter { pe -> effectiveEventMap[pe.eventId]?.eventType in setOf("BUY", "DRIP", "FUND_SUBSCRIBE_CONFIRM") }
                    .sumOf { kotlin.math.abs(it.quantityDeltaScaled) }
                val carriedQty = (finalState.qtyScaled - sameDayBuyQty).coerceAtLeast(0L)
                val effectiveTodayBuyQty = (finalState.qtyScaled - carriedQty).coerceAtLeast(0L)

                if (carriedQty > 0L && prevCloseScaled != null && prevCloseScaled > 0L) {
                    val carriedPrevMv = MoneyMath.calcGrossMinor(carriedQty, prevCloseScaled, asset.currency)
                    val todayBuyCost = if (effectiveTodayBuyQty > 0L) {
                        val todayBuyGross = sameDayEntries
                            .filter { pe -> effectiveEventMap[pe.eventId]?.eventType in setOf("BUY", "DRIP", "FUND_SUBSCRIBE_CONFIRM") }
                            .sumOf { kotlin.math.abs(it.grossAmountMinor) }
                        if (sameDayBuyQty > 0L) {
                            MoneyMath.mulDivHalfEven(todayBuyGross, effectiveTodayBuyQty, sameDayBuyQty)
                        } else 0L
                    } else 0L
                    val diffNative = mvNative - carriedPrevMv - todayBuyCost
                    MoneyMath.convertCurrencyMinor(diffNative, asset.currency, baseCurrency, fxMicros)
                } else if (carriedQty == 0L && effectiveTodayBuyQty > 0L) {
                    val diffNative = mvNative - finalState.costBasisNativeMinor
                    MoneyMath.convertCurrencyMinor(diffNative, asset.currency, baseCurrency, fxMicros)
                } else {
                    null
                }
            } else {
                null
            }

            if (dailyPnlBase != null) {
                dailyPnlBaseAccum += dailyPnlBase
                hasAnyDailyPnl = true
            }

            if (mvBase != null) {
                if (asset.assetClass == "liability") {
                    totalLiabilitiesBase += kotlin.math.abs(mvBase)
                } else {
                    totalHoldingsMvBase += mvBase
                }
            }
            if (unrealizedBase != null) {
                totalUnrealizedBase += unrealizedBase
            }

            computedHoldings += ComputedHolding(
                assetId = asset.id,
                instrumentId = asset.instrumentId,
                accountId = asset.accountId,
                symbol = asset.symbol,
                name = asset.name,
                market = asset.market,
                assetClass = asset.assetClass,
                currency = asset.currency,
                includeInInvestment = inInvestment,
                quantityScaled = finalState.qtyScaled,
                costBasisNativeMinor = finalState.costBasisNativeMinor,
                costBasisBaseMinor = costBasisBaseOrNull,
                avgCostUnitPriceScaled = finalState.avgCostUnitPriceScaled,
                marketPriceScaled = priceScaled,
                prevClosePriceScaled = prevCloseScaled,
                marketValueNativeMinor = mvNative,
                marketValueBaseMinor = mvBase,
                unrealizedPnlBaseMinor = unrealizedBase,
                unrealizedPricePnlBaseMinor = unrealizedPriceBase,
                unrealizedFxPnlBaseMinor = unrealizedFxBase,
                returnBps = returnBps,
                dailyPnlBaseMinor = dailyPnlBase,
                realizedPricePnlBaseMinor = realizedPriceBase,
                realizedFxPnlBaseMinor = realizedFxBase,
                dividendGrossBaseMinor = dividendGrossBase,
                uncapitalizedFeeBaseMinor = uncapFeeBase,
                missingPrice = missingPrice,
                missingFx = missingFx,
                quarantined = isQuarantined,
                quoteSource = matchedQuoteSource,
                quotePriceType = matchedQuotePriceType,
                quoteObservedAtUtc = matchedQuoteObservedAt,
                quoteFetchedAtUtc = matchedQuoteFetchedAt,
                quoteQuality = matchedQuoteQuality,
            )
        }

        // 2. Aggregate multi-currency cash buckets + external cash inflows
        data class CashKey(val accountId: String, val currency: String)
        val cashTotals = linkedMapOf<CashKey, Long>()
        val cashFrozen = linkedMapOf<CashKey, Long>()
        val cashFrozenPositive = linkedMapOf<CashKey, Long>()
        var netExternalInflowBase = 0L

        for (ce in cashEntries) {
            if (ce.eventId !in effectiveEventMap) continue
            val account = accountMap[ce.accountId] ?: continue
            val inInv = ce.includeInInvestmentSnapshot && account.includeInInvestment
            if (scope == PortfolioScope.INVESTMENT && !inInv) continue

            val key = CashKey(ce.accountId, ce.currency)
            cashTotals[key] = (cashTotals[key] ?: 0L) + ce.amountDeltaMinor
            if (ce.settlementStatus == "frozen") {
                cashFrozen[key] = (cashFrozen[key] ?: 0L) + kotlin.math.abs(ce.amountDeltaMinor)
                // Negative frozen entries (e.g. pending buy hold) are ALREADY deducted from cashTotals;
                // only positive frozen credits need to be excluded from spendable availableNative!
                if (ce.amountDeltaMinor > 0L) {
                    cashFrozenPositive[key] = (cashFrozenPositive[key] ?: 0L) + ce.amountDeltaMinor
                }
            }
            if (ce.entryRole in setOf("deposit_withdraw", "contribution_redemption")) {
                val recordedBase = ce.txBaseCurrency?.trim()?.uppercase()?.takeIf { it.isNotEmpty() }
                val evtDate = effectiveEventMap[ce.eventId]?.businessDate
                val inflowFx = when {
                    ce.currency.equals(baseCurrency, ignoreCase = true) -> MoneyMath.FX_SCALE
                    recordedBase != null && recordedBase == baseCurrency.trim().uppercase() && ce.txFxRateMicros > 0L ->
                        ce.txFxRateMicros
                    else -> (if (evtDate != null) resolveHistoricalFxToBase(ce.currency, evtDate) else null)
                        ?: resolveFxToBase(ce.currency)
                }
                val convertedInflow = MoneyMath.convertCurrencyMinor(ce.amountDeltaMinor, ce.currency, baseCurrency, inflowFx)
                if (convertedInflow != null) {
                    netExternalInflowBase += convertedInflow
                }
            }
        }

        val computedCash = mutableListOf<ComputedAccountCash>()
        var totalCashBase = 0L
        var liquidAvailableCashBase = 0L
        var cashMissingFx = false

        for ((key, totalNative) in cashTotals) {
            val account = accountMap[key.accountId] ?: continue
            val frozenNative = cashFrozen[key] ?: 0L
            val frozenPositiveNative = cashFrozenPositive[key] ?: 0L
            val availableNative = (totalNative - frozenPositiveNative).coerceAtLeast(0L)
            val fxMicros = resolveFxToBase(key.currency)
            val missingFx = !key.currency.equals(baseCurrency, ignoreCase = true) && fxMicros == null
            if (missingFx) {
                missingFxCurrencies.add(key.currency)
                cashMissingFx = true
            }
            val balanceBase = if (!missingFx) {
                MoneyMath.convertCurrencyMinor(totalNative, key.currency, baseCurrency, fxMicros)
            } else {
                null
            }
            val availBase = if (!missingFx) {
                MoneyMath.convertCurrencyMinor(availableNative, key.currency, baseCurrency, fxMicros)
            } else {
                null
            }

            if (balanceBase != null) {
                if (account.accountType.dbValue == "credit_card" && balanceBase < 0L) {
                    totalLiabilitiesBase += kotlin.math.abs(balanceBase)
                } else {
                    totalCashBase += balanceBase
                }
            }
            if (availBase != null && account.isLiquidCash) {
                liquidAvailableCashBase += availBase
            }

            computedCash += ComputedAccountCash(
                accountId = account.id,
                accountName = account.name,
                currency = key.currency,
                includeInInvestment = account.includeInInvestment,
                isLiquidCash = account.isLiquidCash,
                balanceNativeMinor = totalNative,
                frozenNativeMinor = frozenNative,
                availableNativeMinor = availableNative,
                balanceBaseMinor = balanceBase,
                missingFx = missingFx,
            )
        }

        val totalAssets = totalHoldingsMvBase + totalCashBase
        val netWorth = totalAssets - totalLiabilitiesBase
        val trueInvestableCash = if (cashMissingFx) {
            null
        } else {
            (liquidAvailableCashBase - unpaidCreditCardBaseMinor - mandatory30dObligationsBaseMinor)
                .coerceAtLeast(0L)
        }

        val dailyPnl = if (hasAnyDailyPnl) dailyPnlBaseAccum else null
        val prevDayNetWorth = dailyPnl?.let { netWorth - it }
        val dailyReturnBps = if (dailyPnl != null && prevDayNetWorth != null && prevDayNetWorth > 0L) {
            MoneyMath.calcReturnBps(dailyPnl, prevDayNetWorth)
        } else {
            null
        }

        return PortfolioValuationSummary(
            scope = scope,
            asOfDate = asOfDate,
            baseCurrency = baseCurrency,
            holdings = computedHoldings.sortedByDescending { it.marketValueBaseMinor ?: it.costBasisBaseMinor ?: Long.MIN_VALUE },
            cashBuckets = computedCash,
            totalHoldingsMarketValueBaseMinor = totalHoldingsMvBase,
            totalCashBaseMinor = totalCashBase,
            totalAssetsBaseMinor = totalAssets,
            totalLiabilitiesBaseMinor = totalLiabilitiesBase,
            netWorthBaseMinor = netWorth,
            dailyPnlBaseMinor = dailyPnl,
            dailyReturnBps = dailyReturnBps,
            realizedPnlBaseMinor = totalRealizedBase,
            realizedPricePnlBaseMinor = totalRealizedPriceBase,
            realizedFxPnlBaseMinor = totalRealizedFxBase,
            unrealizedPnlBaseMinor = totalUnrealizedBase,
            dividendInterestBaseMinor = totalDividendInterestBase,
            feesAndTaxBaseMinor = totalFeesTaxBase,
            netCashInflowBaseMinor = netExternalInflowBase,
            trueInvestableCashBaseMinor = trueInvestableCash,
            liquidAvailableCashBaseMinor = liquidAvailableCashBase,
            reservedObligationsBaseMinor = mandatory30dObligationsBaseMinor,
            unpaidCreditCardBaseMinor = unpaidCreditCardBaseMinor,
            valuedHoldingCount = computedHoldings.count { it.marketValueBaseMinor != null },
            totalHoldingCount = computedHoldings.size,
            missingPriceSymbols = missingPriceSymbols.toList(),
            missingFxCurrencies = missingFxCurrencies.toList(),
            quarantinedBucketKeys = quarantinedBuckets.toSet(),
        )
    }
}
