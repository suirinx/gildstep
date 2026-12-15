package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.domain.ledger.AttributionCalculator
import io.github.suirinx.gildstep.domain.ledger.CandidateBackfillTrade
import io.github.suirinx.gildstep.domain.ledger.DataHealthEngine
import io.github.suirinx.gildstep.domain.ledger.HealthCheckId
import io.github.suirinx.gildstep.domain.ledger.HealthSeverity
import io.github.suirinx.gildstep.domain.ledger.IntradayOrdering
import io.github.suirinx.gildstep.domain.ledger.OrderableOperation
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.OpeningSnapshotAnchor
import io.github.suirinx.gildstep.domain.ledger.OverlapDetector
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.ledger.WacSimulationResult
import io.github.suirinx.gildstep.domain.ledger.WacStepInput
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.CashEntryRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.PositionEntryRecord
import io.github.suirinx.gildstep.model.QuoteHistoryRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import java.io.File
import java.math.BigInteger
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test

/**
 * Verifies 100% parity of the Android Kotlin financial kernel against
 * `docs/financial-golden-vectors.json` plus dual-scope (`investment` vs `net_worth`),
 * Attribution Waterfall, and 11-item Data Health Center invariants.
 */
class FinancialGoldenVectorTest {

    companion object {
        private lateinit var vectors: JsonObject

        @JvmStatic
        @BeforeClass
        fun loadGoldenVectors() {
            var dir: File? = File(System.getProperty("user.dir") ?: ".").canonicalFile
            var found: File? = null
            while (dir != null) {
                val candidate = File(dir, "docs/financial-golden-vectors.json")
                if (candidate.isFile) {
                    found = candidate
                    break
                }
                dir = dir.parentFile
            }
            requireNotNull(found) { "Unable to locate docs/financial-golden-vectors.json walking up from user.dir" }
            vectors = Json.parseToJsonElement(found.readText(Charsets.UTF_8)).jsonObject
        }
    }

    @Test
    fun constantsMatchGoldenContract() {
        val c = vectors.getValue("constants").jsonObject
        assertEquals(c.getValue("QTY_SCALE").jsonPrimitive.long, MoneyMath.QTY_SCALE)
        assertEquals(c.getValue("QTY_DECIMALS").jsonPrimitive.int, MoneyMath.QTY_DECIMALS)
        assertEquals(c.getValue("PRICE_SCALE").jsonPrimitive.long, MoneyMath.PRICE_SCALE)
        assertEquals(c.getValue("PRICE_DECIMALS").jsonPrimitive.int, MoneyMath.PRICE_DECIMALS)
        assertEquals(c.getValue("FX_SCALE").jsonPrimitive.long, MoneyMath.FX_SCALE)
        assertEquals(c.getValue("FX_DECIMALS").jsonPrimitive.int, MoneyMath.FX_DECIMALS)
        assertEquals(c.getValue("BPS_SCALE").jsonPrimitive.long, MoneyMath.BPS_SCALE)

        val decimals = c.getValue("currencyMinorDecimals").jsonObject
        val factors = c.getValue("currencyMinorFactors").jsonObject
        for ((ccy, decEl) in decimals) {
            assertEquals("decimals $ccy", decEl.jsonPrimitive.int, MoneyMath.currencyDecimals(ccy))
            assertEquals("factor $ccy", factors.getValue(ccy).jsonPrimitive.long, MoneyMath.currencyMinorFactor(ccy))
        }
    }

    @Test
    fun scalingAndRoundTripVectorsPass100Percent() {
        for (el in vectors.getValue("scalingAndRoundTrip").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            when (val kind = v.getValue("kind").jsonPrimitive.content) {
                "price" -> {
                    val res = MoneyMath.parseScaledPrice(v.getValue("input").jsonPrimitive.content)
                    assertTrue(id, res is MoneyParseResult.Ok)
                    val ok = res as MoneyParseResult.Ok
                    assertEquals(id, v.getValue("expectedScaled").jsonPrimitive.long, ok.value)
                    assertEquals(id, v.getValue("expectedCanonicalWire").jsonPrimitive.content, ok.canonicalWire)
                    v["expectedDisplay"]?.jsonPrimitive?.content?.let { expDisp ->
                        assertEquals(id, expDisp, MoneyMath.formatDisplayPrice(ok.value))
                    }
                }

                "quantity" -> {
                    val res = MoneyMath.parseScaledQty(v.getValue("input").jsonPrimitive.content)
                    assertTrue(id, res is MoneyParseResult.Ok)
                    val ok = res as MoneyParseResult.Ok
                    assertEquals(id, v.getValue("expectedScaled").jsonPrimitive.long, ok.value)
                    assertEquals(id, v.getValue("expectedCanonicalWire").jsonPrimitive.content, ok.canonicalWire)
                }

                "fx" -> {
                    val res = MoneyMath.parseFxMicros(v.getValue("input").jsonPrimitive.content)
                    assertTrue(id, res is MoneyParseResult.Ok)
                    val ok = res as MoneyParseResult.Ok
                    assertEquals(id, v.getValue("expectedScaled").jsonPrimitive.long, ok.value)
                    assertEquals(id, v.getValue("expectedCanonicalWire").jsonPrimitive.content, ok.canonicalWire)
                }

                "fx_per_100_normalization" -> {
                    val res = MoneyMath.normalizePer100FxQuote(
                        rawPer100 = v.getValue("rawPer100Quote").jsonPrimitive.content,
                        divisor = v.getValue("divisor").jsonPrimitive.long,
                    )
                    assertTrue(id, res is MoneyParseResult.Ok)
                    val ok = res as MoneyParseResult.Ok
                    assertEquals(id, v.getValue("expectedFxMicros").jsonPrimitive.long, ok.value)
                    assertEquals(id, v.getValue("expectedCanonicalWire").jsonPrimitive.content, ok.canonicalWire)
                }

                else -> error("Unexpected vector kind: $kind")
            }
        }
    }

    @Test
    fun precisionRejectionAndZeroDigitLeakCanaryPass100Percent() {
        for (el in vectors.getValue("precisionRejection").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            val field = v.getValue("field").jsonPrimitive.content
            val rawInput = v.getValue("rawInput").jsonPrimitive.content
            val expectOk = v["expectedOk"]?.jsonPrimitive?.booleanOrNull == true

            v["sanitizedInput"]?.jsonPrimitive?.content?.let { expectedSanitized ->
                assertEquals(id, expectedSanitized, MoneyMath.sanitizeNumericInput(rawInput))
            }

            val result = when (field) {
                "price" -> MoneyMath.parseScaledPrice(rawInput)
                "minor_amount" -> MoneyMath.parseMinorUnits(rawInput, v.getValue("currency").jsonPrimitive.content)
                else -> error("Unknown field $field")
            }

            if (expectOk) {
                assertTrue(id, result is MoneyParseResult.Ok)
                val ok = result as MoneyParseResult.Ok
                assertEquals(id, v.getValue("expectedMinor").jsonPrimitive.long, ok.value)
                assertEquals(id, v.getValue("expectedCanonicalWire").jsonPrimitive.content, ok.canonicalWire)
            } else {
                assertTrue(id, result is MoneyParseResult.Err)
                val err = result as MoneyParseResult.Err
                assertEquals(id, v.getValue("expectedErrorCode").jsonPrimitive.content, err.code.name)
                for (forbidden in v.getValue("forbiddenSubstringsInLocalizedError").jsonArray) {
                    val sub = forbidden.jsonPrimitive.content
                    assertFalse("$id EN leaked $sub", err.messageEn.contains(sub))
                    assertFalse("$id ZH leaked $sub", err.messageZh.contains(sub))
                }
            }
        }
    }

    @Test
    fun halfEvenMulDivGrossFeeAndCurrencyConversionsPass100Percent() {
        for (el in vectors.getValue("halfEvenMulDiv").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            val actual = MoneyMath.mulDivHalfEven(
                BigInteger(v.getValue("a").jsonPrimitive.content),
                BigInteger(v.getValue("b").jsonPrimitive.content),
                BigInteger(v.getValue("denom").jsonPrimitive.content),
            )
            assertEquals(id, BigInteger(v.getValue("expected").jsonPrimitive.content), actual)
        }

        for (el in vectors.getValue("grossAndFeeRounding").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            if (v["kind"]?.jsonPrimitive?.content == "fee") {
                val fee = MoneyMath.calcFeeMinor(
                    v.getValue("grossMinor").jsonPrimitive.long,
                    v.getValue("feeBps").jsonPrimitive.int,
                )
                assertEquals(id, v.getValue("expectedFeeMinor").jsonPrimitive.long, fee)
            } else {
                val ccy = v.getValue("currency").jsonPrimitive.content
                val gross = MoneyMath.calcGrossMinor(
                    v.getValue("qtyScaled").jsonPrimitive.long,
                    v.getValue("unitPriceScaled").jsonPrimitive.long,
                    ccy,
                )
                assertEquals(id, v.getValue("expectedGrossMinor").jsonPrimitive.long, gross)
                assertEquals(id, v.getValue("expectedGrossCanonical").jsonPrimitive.content, MoneyMath.formatCanonicalMinor(gross, ccy))
            }
        }

        for (el in vectors.getValue("currencyConversions").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            val toCcy = v.getValue("toCurrency").jsonPrimitive.content
            val converted = MoneyMath.convertCurrencyMinor(
                amountMinor = v.getValue("amountMinor").jsonPrimitive.long,
                fromCurrency = v.getValue("fromCurrency").jsonPrimitive.content,
                toCurrency = toCcy,
                fxRateMicros = v.getValue("fxRateMicros").jsonPrimitive.long,
            )
            assertEquals(id, v.getValue("expectedMinor").jsonPrimitive.long, converted)
            assertEquals(id, v.getValue("expectedCanonical").jsonPrimitive.content, MoneyMath.formatCanonicalMinor(converted!!, toCcy))
        }
    }

    @Test
    fun allInstrumentIdentityVectorsPass100PercentIncludingBse920AndIndexGuard() {
        for (el in vectors.getValue("instrumentIdentityVectors").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            val expected = v.getValue("expected").jsonObject

            val inputs = mutableListOf<JsonObject>()
            v["input"]?.jsonObject?.let { inputs += it }
            v["equivalentInputs"]?.jsonArray?.forEach { inputs += it.jsonObject }

            for (inp in inputs) {
                assertIdentityMatches(id, inp, expected)
            }

            v["mustNotMatch"]?.jsonObject?.let { other ->
                val resolvedOther = InstrumentIdentityResolver.resolve(
                    symbol = other.getValue("symbol").jsonPrimitive.content,
                    market = other.getValue("market").jsonPrimitive.content,
                    assetType = other["assetType"]?.jsonPrimitive?.content,
                    isIndex = other["isIndex"]?.jsonPrimitive?.booleanOrNull == true,
                )
                assertNotEquals("$id mustNotMatch", expected.getValue("identityKey").jsonPrimitive.content, resolvedOther.identityKey)
            }

            v["companionKosdaq"]?.jsonObject?.let { comp ->
                assertIdentityMatches("$id-kosdaq", comp.getValue("input").jsonObject, comp.getValue("expected").jsonObject)
            }
        }
    }

    private fun assertIdentityMatches(id: String, inp: JsonObject, expected: JsonObject) {
        val res = InstrumentIdentityResolver.resolve(
            symbol = inp.getValue("symbol").jsonPrimitive.content,
            market = inp.getValue("market").jsonPrimitive.content,
            assetType = inp["assetType"]?.jsonPrimitive?.content,
            isIndex = inp["isIndex"]?.jsonPrimitive?.booleanOrNull == true,
        )
        assertEquals("$id market", expected.getValue("market").jsonPrimitive.content, res.market)
        assertEquals("$id exchange", expected.getValue("exchange").jsonPrimitive.content, res.exchange)
        assertEquals("$id standardSymbol", expected.getValue("standardSymbol").jsonPrimitive.content, res.standardSymbol)
        assertEquals("$id assetType", expected.getValue("assetType").jsonPrimitive.content, res.assetType)
        assertEquals("$id currency", expected.getValue("currency").jsonPrimitive.content, res.currency)
        assertEquals("$id quoteUnit", expected.getValue("quoteUnit").jsonPrimitive.content, res.quoteUnit)
        assertEquals("$id tradingTimezone", expected.getValue("tradingTimezone").jsonPrimitive.content, res.tradingTimezone)
        assertEquals("$id displaySymbol", expected.getValue("displaySymbol").jsonPrimitive.content, res.displaySymbol)
        assertEquals("$id identityKey", expected.getValue("identityKey").jsonPrimitive.content, res.identityKey)

        val expMap = expected.getValue("providerSymbolMap").jsonObject
        for ((k, v) in expMap) {
            assertEquals("$id provider[$k]", v.jsonPrimitive.content, res.providerSymbolMap[k])
        }
    }

    @Test
    fun intradayOrderingVectorsPass100PercentClockFree() {
        val intraday = vectors.getValue("intradayOrdering").jsonObject
        for ((opType, rankEl) in intraday.getValue("priorityRanks").jsonObject) {
            assertEquals("rank $opType", rankEl.jsonPrimitive.int, IntradayOrdering.priorityRank(opType))
        }

        for (caseEl in intraday.getValue("cases").jsonArray) {
            val c = caseEl.jsonObject
            val id = c.getValue("id").jsonPrimitive.content
            val ops = c.getValue("operations").jsonArray.map { opEl ->
                val o = opEl.jsonObject
                val deps = o.getValue("dependencies").jsonObject.mapValues { it.value.jsonPrimitive.long }
                OrderableOperation(
                    operationId = o.getValue("operationId").jsonPrimitive.content,
                    actorId = o.getValue("actorId").jsonPrimitive.content,
                    actorEpoch = o.getValue("actorEpoch").jsonPrimitive.int,
                    actorSequence = o.getValue("actorSequence").jsonPrimitive.long,
                    dependencies = deps,
                    businessDate = o.getValue("businessDate").jsonPrimitive.content,
                    intradaySequence = o["intradaySequence"]?.jsonPrimitive?.intOrNull,
                    opType = o.getValue("opType").jsonPrimitive.content,
                    operationHash = o.getValue("operationHash").jsonPrimitive.content,
                )
            }
            val orderedIds = IntradayOrdering.sortDeterministically(ops).map { it.operationId }
            val expectedIds = c.getValue("expectedOrder").jsonArray.map { it.jsonPrimitive.content }
            assertEquals(id, expectedIds, orderedIds)
        }
    }

    @Test
    fun ledgerAccountingWacOversellAndConcurrentReversalVectorsPass100Percent() {
        val acct = vectors.getValue("ledgerAccounting").jsonObject

        // 1-3: WAC simulations
        for (caseKey in listOf("wacCnyWithSplitAndFullClose", "wacUsdInCnyPriceAndFxAttribution", "wacJpyZeroDecimalInCny")) {
            val v = acct.getValue(caseKey).jsonObject
            val steps = parseWacSteps(v.getValue("steps").jsonArray)
            val result = LedgerEngine.simulatePositionBucket(
                currency = v.getValue("currency").jsonPrimitive.content,
                baseCurrency = v.getValue("baseCurrency").jsonPrimitive.content,
                steps = steps,
            )
            assertTrue(caseKey, result is WacSimulationResult.Ok)
            val ok = result as WacSimulationResult.Ok
            val expCps = v.getValue("expected").jsonObject.getValue("checkpoints").jsonArray
            assertEquals(caseKey, expCps.size, ok.checkpoints.size)
            for (i in expCps.indices) {
                val exp = expCps[i].jsonObject
                val act = ok.checkpoints[i]
                assertEquals("$caseKey[$i] id", exp.getValue("afterStepId").jsonPrimitive.content, act.afterStepId)
                assertEquals("$caseKey[$i] qty", exp.getValue("qtyScaled").jsonPrimitive.long, act.qtyScaled)
                assertEquals("$caseKey[$i] costNative", exp.getValue("costBasisNativeMinor").jsonPrimitive.long, act.costBasisNativeMinor)
                assertEquals("$caseKey[$i] costBase", exp.getValue("costBasisBaseMinor").jsonPrimitive.long, act.costBasisBaseMinor)
                assertEquals("$caseKey[$i] avgCost", exp.getValue("avgCostUnitPriceScaled").jsonPrimitive.long, act.avgCostUnitPriceScaled)
                assertEquals("$caseKey[$i] realizedPrice", exp.getValue("realizedPricePnlBaseMinor").jsonPrimitive.long, act.realizedPricePnlBaseMinor)
                assertEquals("$caseKey[$i] realizedFx", exp.getValue("realizedFxPnlBaseMinor").jsonPrimitive.long, act.realizedFxPnlBaseMinor)
                assertEquals("$caseKey[$i] divGross", exp.getValue("dividendGrossBaseMinor").jsonPrimitive.long, act.dividendGrossBaseMinor)
                assertEquals("$caseKey[$i] uncapFee", exp.getValue("uncapitalizedFeeBaseMinor").jsonPrimitive.long, act.uncapitalizedFeeBaseMinor)
                assertEquals("$caseKey[$i] netRealized", exp.getValue("netRealizedPnlBaseMinor").jsonPrimitive.long, act.netRealizedPnlBaseMinor)
            }
        }

        // 4: Oversell detection & quarantine
        val oversell = acct.getValue("oversellDetectionAndQuarantine").jsonObject
        val oversellRes = LedgerEngine.simulatePositionBucket(
            currency = oversell.getValue("currency").jsonPrimitive.content,
            baseCurrency = oversell.getValue("baseCurrency").jsonPrimitive.content,
            steps = parseWacSteps(oversell.getValue("steps").jsonArray),
        )
        assertTrue(oversellRes is WacSimulationResult.OversellError)
        val err = oversellRes as WacSimulationResult.OversellError
        val expErr = oversell.getValue("expected").jsonObject
        assertEquals(expErr.getValue("errorCode").jsonPrimitive.content, err.errorCode)
        assertEquals(expErr.getValue("failedStepId").jsonPrimitive.content, err.failedStepId)
        assertEquals(expErr.getValue("availableQtyScaled").jsonPrimitive.long, err.availableQtyScaled)
        assertEquals(expErr.getValue("attemptedSellQtyScaled").jsonPrimitive.long, err.attemptedSellQtyScaled)
        assertEquals(expErr.getValue("quarantineBucketType").jsonPrimitive.content, err.quarantineBucketType)

        // 5: Concurrent reversal idempotency
        val rev = acct.getValue("concurrentReversalIdempotency").jsonObject
        val initOp = rev.getValue("initialOp").jsonObject
        val revSteps = mutableListOf(
            WacStepInput(
                id = initOp.getValue("id").jsonPrimitive.content,
                businessDate = "2026-01-10",
                opType = initOp.getValue("opType").jsonPrimitive.content,
                quantityScaled = initOp.getValue("quantityScaled").jsonPrimitive.long,
                unitPriceScaled = initOp.getValue("unitPriceScaled").jsonPrimitive.long,
                grossAmountMinor = initOp.getValue("grossAmountMinor").jsonPrimitive.long,
                feeMinor = initOp.getValue("feeMinor").jsonPrimitive.long,
            ),
        )
        for (rEl in rev.getValue("concurrentReversals").jsonArray) {
            val r = rEl.jsonObject
            revSteps += WacStepInput(
                id = r.getValue("id").jsonPrimitive.content,
                businessDate = "2026-01-11",
                opType = "REVERSAL",
                reversesStepId = r.getValue("reversesOpId").jsonPrimitive.content,
            )
        }
        val revRes = LedgerEngine.simulatePositionBucket(
            currency = rev.getValue("currency").jsonPrimitive.content,
            baseCurrency = rev.getValue("baseCurrency").jsonPrimitive.content,
            steps = revSteps,
        ) as WacSimulationResult.Ok
        assertEquals(rev.getValue("expectedFinalQtyScaled").jsonPrimitive.long, revRes.finalState?.qtyScaled ?: 0L)
        assertEquals(rev.getValue("expectedEffectiveReversalCount").jsonPrimitive.int, revRes.effectiveReversalCount)
    }

    @Test
    fun overlapCalibrationAndValuationPoliciesPass100Percent() {
        for (el in vectors.getValue("overlapCalibration").jsonArray) {
            val v = el.jsonObject
            val id = v.getValue("id").jsonPrimitive.content
            val snap = v.getValue("snapshot").jsonObject
            val trade = v.getValue("candidateTrade").jsonObject
            val exp = v.getValue("expectedPreview").jsonObject

            val preview = OverlapDetector.previewBackfill(
                snapshot = OpeningSnapshotAnchor(
                    accountId = snap.getValue("accountId").jsonPrimitive.content,
                    instrumentKey = snap.getValue("instrumentKey").jsonPrimitive.content,
                    asOfDate = snap.getValue("asOfDate").jsonPrimitive.content,
                    quantityScaled = snap.getValue("quantityScaled").jsonPrimitive.long,
                    costBasisMinor = snap["costBasisMinor"]?.jsonPrimitive?.longOrNull,
                    currency = snap.getValue("currency").jsonPrimitive.content,
                ),
                trade = CandidateBackfillTrade(
                    opType = trade.getValue("opType").jsonPrimitive.content,
                    businessDate = trade.getValue("businessDate").jsonPrimitive.content,
                    quantityScaled = trade.getValue("quantityScaled").jsonPrimitive.long,
                    grossAmountMinor = trade.getValue("grossAmountMinor").jsonPrimitive.long,
                    feeMinor = trade.getValue("feeMinor").jsonPrimitive.long,
                    taxMinor = trade.getValue("taxMinor").jsonPrimitive.long,
                    currency = trade.getValue("currency").jsonPrimitive.content,
                ),
            )
            assertEquals("$id overlap", exp.getValue("overlapDetected").jsonPrimitive.boolean, preview.overlapDetected)
            exp["exceedsSnapshotQty"]?.jsonPrimitive?.booleanOrNull?.let {
                assertEquals("$id exceeds", it, preview.exceedsSnapshotQty)
            }
            exp["naiveDoubleCountQtyScaled"]?.jsonPrimitive?.longOrNull?.let {
                assertEquals("$id naiveDouble", it, preview.naiveDoubleCountQtyScaled)
            }
            if (exp.containsKey("calibratedResidualOpeningQtyScaled")) {
                assertEquals("$id residualQty", exp["calibratedResidualOpeningQtyScaled"]?.jsonPrimitive?.longOrNull, preview.calibratedResidualOpeningQtyScaled)
            }
            exp["calibratedResidualOpeningCostMinor"]?.jsonPrimitive?.longOrNull?.let {
                assertEquals("$id residualCost", it, preview.calibratedResidualOpeningCostMinor)
            }
            exp["excessQtyScaled"]?.jsonPrimitive?.longOrNull?.let {
                assertEquals("$id excessQty", it, preview.excessQtyScaled)
            }
            exp["recommendedAction"]?.jsonPrimitive?.content?.let {
                assertEquals("$id action", it, preview.recommendedAction)
            }
            exp["resultingQtyAfterTradeScaled"]?.jsonPrimitive?.longOrNull?.let {
                assertEquals("$id afterQty", it, preview.resultingQtyAfterTradeScaled)
            }
            exp["resultingCostAfterTradeMinor"]?.jsonPrimitive?.longOrNull?.let {
                assertEquals("$id afterCost", it, preview.resultingCostAfterTradeMinor)
            }
        }

        val policies = vectors.getValue("valuationAndReturnsPolicies").jsonObject

        // Policy 1: XIRR hidden on incomplete snapshot history
        val xirrPolicy = policies.getValue("xirrHiddenOnIncompleteSnapshotHistory").jsonObject
        val xirr = ReturnsCalculator.computeXirr(
            trackingMode = TrackingMode.fromDb(xirrPolicy.getValue("accountTrackingMode").jsonPrimitive.content),
            hasCompleteExternalCashflowHistory = xirrPolicy.getValue("hasCompleteExternalCashflowHistory").jsonPrimitive.boolean,
            cashFlows = emptyList(),
        )
        assertEquals(xirrPolicy.getValue("expectedXirrAvailable").jsonPrimitive.boolean, xirr.available)
        assertNull(xirr.xirrBps)
        assertEquals(xirrPolicy.getValue("expectedReasonCode").jsonPrimitive.content, xirr.reasonCode)

        // Policy 2: Missing FX never falls back to 1:1
        val fxPolicy = policies.getValue("missingFxNeverFallsBackToOneToOne").jsonObject
        val converted = MoneyMath.convertCurrencyMinor(
            amountMinor = 100_000L,
            fromCurrency = fxPolicy.getValue("holdingCurrency").jsonPrimitive.content,
            toCurrency = fxPolicy.getValue("baseCurrency").jsonPrimitive.content,
            fxRateMicros = null,
        )
        assertNull("Missing FX must return null, NEVER 1:1", converted)

        // Policy 3: No look-ahead bias in historical valuation
        val lookAhead = policies.getValue("noLookAheadBiasHistoricalValuation").jsonObject
        val obs = lookAhead.getValue("observations").jsonArray.mapIndexed { idx, oEl ->
            val o = oEl.jsonObject
            QuoteHistoryRecord(
                id = "qh-$idx",
                instrumentId = "inst-1",
                marketTradeDate = o.getValue("tradeDate").jsonPrimitive.content,
                firstAvailableAt = o.getValue("firstAvailableAt").jsonPrimitive.content,
                priceScaled = o.getValue("priceScaled").jsonPrimitive.long,
                currency = "CNY",
                priceUnit = "share",
                source = "test",
            )
        }
        val selected = LedgerEngine.selectHistoricalQuoteNoLookAhead(
            observations = obs,
            valuationDate = lookAhead.getValue("valuationDate").jsonPrimitive.content,
            asOfTimestampUtc = lookAhead.getValue("asOfTimestampUtc").jsonPrimitive.content,
        )
        assertNotNull(selected)
        assertEquals(lookAhead.getValue("expectedSelectedPriceScaled").jsonPrimitive.long, selected!!.priceScaled)
        assertEquals(lookAhead.getValue("expectedSelectedTradeDate").jsonPrimitive.content, selected.marketTradeDate)
    }

    @Test
    fun investmentScopeStrictlyIsolatesNetWorthOnlyAccountsAndEvaluatesAll11HealthChecks() {
        val now = "2026-06-01T10:00:00Z"
        val brokerAcc = AccountRecord(
            id = "acc-inv",
            name = "Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "CNY",
            includeInInvestment = true,
            groupId = "grp_investment",
            createdAt = now,
            updatedAt = now,
        )
        val bankAcc = AccountRecord(
            id = "acc-nw",
            name = "Mortgage/Living",
            accountType = AccountType.BANK,
            defaultCurrency = "CNY",
            includeInInvestment = false,
            groupId = "grp_net_worth_only",
            createdAt = now,
            updatedAt = now,
        )
        val asset = AssetRecord(
            id = "ast-1",
            instrumentId = "inst-1",
            accountId = "acc-inv",
            symbol = "510300",
            market = "CN_ETF",
            assetClass = "etf",
            name = "HS300 ETF",
            currency = "CNY",
            quoteUnit = "share",
            includeInInvestment = true,
            createdAt = now,
            updatedAt = now,
        )
        val ev1 = LedgerEventRecord(
            id = "ev-1",
            eventType = "BUY",
            businessDate = "2026-06-01",
            operationHash = "a".repeat(64),
            recordedAtUtc = now,
            contentFingerprint = "fp1",
        )
        val ev2 = LedgerEventRecord(
            id = "ev-2",
            eventType = "DEPOSIT",
            businessDate = "2026-06-01",
            operationHash = "b".repeat(64),
            recordedAtUtc = now,
            contentFingerprint = "fp2",
        )
        val pos = PositionEntryRecord(
            id = "pos-1",
            eventId = "ev-1",
            assetId = "ast-1",
            instrumentId = "inst-1",
            accountId = "acc-inv",
            groupIdSnapshot = "grp_investment",
            includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 1_000L * MoneyMath.QTY_SCALE,
            unitPriceScaled = 4_000_000L,
            grossAmountMinor = 400_000L,
            currency = "CNY",
            baseAmountMinor = 400_000L,
        )
        val cashLiving = CashEntryRecord(
            id = "cash-nw",
            eventId = "ev-2",
            accountId = "acc-nw",
            groupIdSnapshot = "grp_net_worth_only",
            includeInInvestmentSnapshot = false,
            currency = "CNY",
            amountDeltaMinor = 5_000_000L,
            baseAmountMinor = 5_000_000L,
            entryRole = "deposit_withdraw",
        )
        val quotes = mapOf(
            "inst-1" to QuoteSnapshotRecord(
                instrumentId = "inst-1",
                source = "test",
                originalSymbol = "510300",
                market = "CN_ETF",
                currency = "CNY",
                priceUnit = "share",
                priceScaled = 4_500_000L,
                prevCloseScaled = 4_400_000L,
                marketTradeDate = "2026-06-01",
                firstAvailableAt = now,
                fetchedAt = now,
            ),
        )

        val invSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-06-01",
            baseCurrency = "CNY",
            accounts = listOf(brokerAcc, bankAcc),
            assets = listOf(asset),
            events = listOf(ev1, ev2),
            positionEntries = listOf(pos),
            cashEntries = listOf(cashLiving),
            quoteSnapshots = quotes,
            fxSnapshots = emptyMap(),
        )
        val nwSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.NET_WORTH,
            asOfDate = "2026-06-01",
            baseCurrency = "CNY",
            accounts = listOf(brokerAcc, bankAcc),
            assets = listOf(asset),
            events = listOf(ev1, ev2),
            positionEntries = listOf(pos),
            cashEntries = listOf(cashLiving),
            quoteSnapshots = quotes,
            fxSnapshots = emptyMap(),
        )

        assertEquals(450_000L, invSummary.netWorthBaseMinor)
        assertEquals(5_450_000L, nwSummary.netWorthBaseMinor)

        val waterfall = AttributionCalculator.computeWaterfall(invSummary, listOf(ev1, ev2), "2026")
        assertEquals(50_000L, waterfall.priceChangeBaseMinor)
        assertEquals(50_000L, waterfall.netProfitBaseMinor)

        val health = DataHealthEngine.evaluate(
            summary = nwSummary,
            events = listOf(ev1, ev2),
            cashCheckpoints = emptyList(),
            corporateActions = emptyList(),
            fxSnapshots = emptyMap(),
            openConflicts = emptyList(),
            lastBackupAtUtc = null,
            databaseCorruptedOrWarning = null,
        )
        assertEquals(11, health.checks.size)
        val backupCheck = health.checks.first { it.id == HealthCheckId.BACKUP_STALE_OR_MISSING }
        assertEquals(HealthSeverity.WARN, backupCheck.severity)
    }

    @Test
    fun crossCurrencyHoldingUnderUsdWithNoFxNeverFabricatesOneToOne() {
        val now = "2026-12-16T00:00:00Z"
        val brokerAcc = AccountRecord(
            id = "acc-cn",
            name = "CN Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "CNY",
            defaultTrackingMode = TrackingMode.TRANSACTIONS_FULL,
            isLiquidCash = true,
            includeInInvestment = true,
            groupId = "grp-inv",
            createdAt = now,
            updatedAt = now,
        )
        val bseAsset = AssetRecord(
            id = "ast-920001",
            instrumentId = "inst-920001",
            accountId = "acc-cn",
            groupId = "grp-inv",
            symbol = "920001",
            market = "CN_A",
            assetClass = "equity_cn",
            name = "920001",
            currency = "CNY",
            quoteUnit = "share",
            includeInInvestment = true,
            createdAt = now,
            updatedAt = now,
        )
        val buyEvt = LedgerEventRecord(
            id = "evt-buy-920001",
            eventType = "BUY",
            businessDate = "2026-12-16",
            operationHash = "a".repeat(64),
            recordedAtUtc = now,
            source = "sync",
            contentFingerprint = "fp-920001",
        )
        // Recorded on a CNY-base Desktop with same-currency default txFxRateMicros = 1_000_000
        val pos = PositionEntryRecord(
            id = "pos-920001",
            eventId = "evt-buy-920001",
            assetId = "ast-920001",
            instrumentId = "inst-920001",
            accountId = "acc-cn",
            groupIdSnapshot = "grp-inv",
            includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 100L * MoneyMath.QTY_SCALE,
            unitPriceScaled = 12_340_000L, // ¥12.34 CNY
            grossAmountMinor = 123_400L, // ¥1,234.00 CNY
            currency = "CNY",
            txFxRateMicros = MoneyMath.FX_SCALE,
            baseAmountMinor = 123_400L,
        )

        // 1. Viewed under baseCurrency="USD" with empty quotes & empty fxSnapshots -> MUST NOT fabricate $1,234.00!
        val missingFxSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.NET_WORTH,
            asOfDate = "2026-12-16",
            baseCurrency = "USD",
            accounts = listOf(brokerAcc),
            assets = listOf(bseAsset),
            events = listOf(buyEvt),
            positionEntries = listOf(pos),
            cashEntries = emptyList(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
        )
        assertEquals(1, missingFxSummary.holdings.size)
        val h = missingFxSummary.holdings.single()
        assertTrue("Cross-currency holding without FX MUST flag missingFx=true", h.missingFx)
        assertTrue(h.missingPrice)
        assertNull("marketValueBaseMinor MUST be null when FX/price missing", h.marketValueBaseMinor)
        assertNull("costBasisBaseMinor MUST be null (NEVER 1:1 $1,234.00!)", h.costBasisBaseMinor)
        assertEquals("Native CNY cost basis preserved exactly", 123_400L, h.costBasisNativeMinor)
        assertEquals("Native avg cost preserved exactly", 12_340_000L, h.avgCostUnitPriceScaled)
        assertTrue("CNY" in missingFxSummary.missingFxCurrencies)
        assertNull(
            "Holdings group subtotal MUST be null when FX/price missing (NEVER $1,234.00!)",
            HoldingsViewModel.computeGroupSubtotalBaseMinor(missingFxSummary.holdings),
        )

        // 2. Once quote (¥13.00) AND real CNY/USD FX (0.140000) arrive, USD valuation computes cleanly ($182.00)
        val valuedSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.NET_WORTH,
            asOfDate = "2026-12-16",
            baseCurrency = "USD",
            accounts = listOf(brokerAcc),
            assets = listOf(bseAsset),
            events = listOf(buyEvt),
            positionEntries = listOf(pos),
            cashEntries = emptyList(),
            quoteSnapshots = mapOf(
                "inst-920001" to QuoteSnapshotRecord(
                    instrumentId = "inst-920001",
                    source = "test",
                    originalSymbol = "920001",
                    market = "CN_A",
                    currency = "CNY",
                    priceUnit = "share",
                    priceScaled = 13_000_000L,
                    marketTradeDate = "2026-12-16",
                    observedAt = now,
                    firstAvailableAt = now,
                    fetchedAt = now,
                ),
            ),
            fxSnapshots = mapOf(
                "CNY/USD" to FxSnapshotRecord(
                    pair = "CNY/USD",
                    fromCurrency = "CNY",
                    toCurrency = "USD",
                    rateMicros = 140_000L,
                    source = "test",
                    observedAt = now,
                    firstAvailableAt = now,
                    fetchedAt = now,
                ),
            ),
        )
        val vh = valuedSummary.holdings.single()
        assertFalse(vh.missingFx)
        assertFalse(vh.missingPrice)
        assertEquals(18_200L, vh.marketValueBaseMinor) // 100 * 13.00 * 0.14 = $182.00
        assertEquals(18_200L, HoldingsViewModel.computeGroupSubtotalBaseMinor(valuedSummary.holdings))
    }

    private fun parseWacSteps(arr: JsonArray): List<WacStepInput> = arr.map { el ->
        val o = el.jsonObject
        WacStepInput(
            id = o.getValue("id").jsonPrimitive.content,
            businessDate = o.getValue("businessDate").jsonPrimitive.content,
            opType = o.getValue("opType").jsonPrimitive.content,
            quantityScaled = o["quantityScaled"]?.jsonPrimitive?.longOrNull ?: 0L,
            unitPriceScaled = o["unitPriceScaled"]?.jsonPrimitive?.longOrNull ?: 0L,
            grossAmountMinor = o["grossAmountMinor"]?.jsonPrimitive?.longOrNull,
            feeMinor = o["feeMinor"]?.jsonPrimitive?.longOrNull ?: 0L,
            taxMinor = o["taxMinor"]?.jsonPrimitive?.longOrNull ?: 0L,
            txFxRateMicros = o["txFxRateMicros"]?.jsonPrimitive?.longOrNull ?: MoneyMath.FX_SCALE,
            splitRatioMicros = o["splitRatioMicros"]?.jsonPrimitive?.longOrNull,
        )
    }
}
