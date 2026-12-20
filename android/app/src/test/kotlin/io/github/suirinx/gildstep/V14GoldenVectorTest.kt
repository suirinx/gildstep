package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.domain.analytics.AllocationBucketInput
import io.github.suirinx.gildstep.domain.analytics.DividendAnnouncementInput
import io.github.suirinx.gildstep.domain.analytics.DividendCalendarEngine
import io.github.suirinx.gildstep.domain.analytics.DividendHoldingInput
import io.github.suirinx.gildstep.domain.analytics.StressCashBucketInput
import io.github.suirinx.gildstep.domain.analytics.StressHoldingInput
import io.github.suirinx.gildstep.domain.analytics.StressScenarioInput
import io.github.suirinx.gildstep.domain.analytics.TrailingDividendPayoutInput
import io.github.suirinx.gildstep.domain.analytics.WhatIfStressEngine
import io.github.suirinx.gildstep.domain.importer.BuiltinCsvPresetId
import io.github.suirinx.gildstep.domain.importer.CsvImportPresets
import io.github.suirinx.gildstep.domain.importer.CsvSampleTemplates
import io.github.suirinx.gildstep.domain.ledger.AttributionCalculator
import io.github.suirinx.gildstep.domain.ledger.BenchmarkSeriesPoint
import io.github.suirinx.gildstep.domain.ledger.CashFlowPoint
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.PeriodHoldingAttributionInput
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.sync.transports.AwsSigV4SignRequest
import io.github.suirinx.gildstep.sync.transports.AwsSigV4Signer
import io.github.suirinx.gildstep.sync.transports.S3AddressingStyle
import io.github.suirinx.gildstep.sync.transports.SyncTransportHelpers
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test

/**
 * Mandatory v1.4.0 Cross-Platform Golden Vector Gate:
 * Asserts 100% bit-exact / minor-unit-exact parity across ALL 23 cases in:
 * - `docs/test-vectors/analytics-core-v1.json` (8 cases)
 * - `docs/test-vectors/s3-sigv4-v1.json` (5 SigV4 vectors + opaqueVaultId)
 * - `docs/test-vectors/import-presets-v1.json` (10 cases: 6 new presets + 4 Fail-Closed)
 */
class V14GoldenVectorTest {

    companion object {
        private lateinit var analyticsVectors: JsonObject
        private lateinit var s3Vectors: JsonObject
        private lateinit var importVectors: JsonObject

        private fun locateRepoFile(relativePath: String): File {
            var dir: File? = File(System.getProperty("user.dir") ?: ".").canonicalFile
            while (dir != null) {
                val candidate = File(dir, relativePath)
                if (candidate.isFile) return candidate
                dir = dir.parentFile
            }
            error("Unable to locate $relativePath walking up from user.dir=${System.getProperty("user.dir")}")
        }

        @JvmStatic
        @BeforeClass
        fun loadAllVectors() {
            analyticsVectors = Json.parseToJsonElement(
                locateRepoFile("docs/test-vectors/analytics-core-v1.json").readText(Charsets.UTF_8),
            ).jsonObject
            s3Vectors = Json.parseToJsonElement(
                locateRepoFile("docs/test-vectors/s3-sigv4-v1.json").readText(Charsets.UTF_8),
            ).jsonObject
            importVectors = Json.parseToJsonElement(
                locateRepoFile("docs/test-vectors/import-presets-v1.json").readText(Charsets.UTF_8),
            ).jsonObject
        }

        private fun hexToBytes(hex: String): ByteArray {
            if (hex.isEmpty()) return ByteArray(0)
            require(hex.length % 2 == 0) { "Odd hex length: ${hex.length}" }
            return ByteArray(hex.length / 2) { i ->
                hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
        }
    }

    @Test
    fun analyticsCoreAll8CasesExactParity() {
        val cases = analyticsVectors["cases"]!!.jsonArray
        assertEquals("Expected 8 top-level analytics cases", 8, cases.size)

        var verifiedCount = 0
        for (elem in cases) {
            val c = elem.jsonObject
            val id = c["id"]!!.jsonPrimitive.content
            val category = c["category"]!!.jsonPrimitive.content
            val input = c["input"]!!.jsonObject
            val expected = c["expected"]!!.jsonObject

            when (category) {
                "twrr_benchmark" -> {
                    val snapshots = input["snapshots"]!!.jsonArray.map { s ->
                        val o = s.jsonObject
                        DailyValuationPoint(
                            date = o["date"]!!.jsonPrimitive.content,
                            closingNetWorthMinor = o["closingNetWorthMinor"]!!.jsonPrimitive.long,
                            bodExternalCashflowMinor = o["bodExternalCashflowMinor"]!!.jsonPrimitive.long,
                        )
                    }
                    if (input.containsKey("benchmarkSeries")) {
                        val symbol = input["benchmarkSymbol"]!!.jsonPrimitive.content
                        val fxAdjusted = input["fxAdjusted"]!!.jsonPrimitive.boolean
                        val series = input["benchmarkSeries"]!!.jsonArray.map { p ->
                            val o = p.jsonObject
                            BenchmarkSeriesPoint(
                                date = o["date"]!!.jsonPrimitive.content,
                                closeScaled = o["closeScaled"]!!.jsonPrimitive.long,
                                fxToBaseMicros = o["fxToBaseMicros"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.longOrNull,
                            )
                        }
                        val actual = ReturnsCalculator.computeTwrAndBenchmarkOverlay(
                            snapshots = snapshots,
                            benchmarkSymbol = symbol,
                            benchmarkSeries = series,
                            fxAdjusted = fxAdjusted,
                        )
                        assertBenchmarkOverlayMatches(id, expected, actual)
                        verifiedCount += 1
                    } else {
                        val benchmarks = input["benchmarks"]!!.jsonArray
                        for (bmElem in benchmarks) {
                            val bmObj = bmElem.jsonObject
                            val symbol = bmObj["symbol"]!!.jsonPrimitive.content
                            val fxAdjusted = bmObj["fxAdjusted"]!!.jsonPrimitive.boolean
                            val series = bmObj["series"]!!.jsonArray.map { p ->
                                val o = p.jsonObject
                                BenchmarkSeriesPoint(
                                    date = o["date"]!!.jsonPrimitive.content,
                                    closeScaled = o["closeScaled"]!!.jsonPrimitive.long,
                                    fxToBaseMicros = o["fxToBaseMicros"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.longOrNull,
                                )
                            }
                            val actual = ReturnsCalculator.computeTwrAndBenchmarkOverlay(
                                snapshots = snapshots,
                                benchmarkSymbol = symbol,
                                benchmarkSeries = series,
                                fxAdjusted = fxAdjusted,
                            )
                            assertBenchmarkOverlayMatches("$id/$symbol", expected[symbol]!!.jsonObject, actual)
                            verifiedCount += 1
                        }
                    }
                }

                "mwrr_xirr" -> {
                    val asOfDate = input["asOfDate"]!!.jsonPrimitive.content
                    val endingValueMinor = input["endingValueMinor"]!!.jsonPrimitive.long
                    val cashflows = input["investorCashflows"]!!.jsonArray.map { cf ->
                        val o = cf.jsonObject
                        CashFlowPoint(
                            date = o["date"]!!.jsonPrimitive.content,
                            amountMinor = o["amountMinor"]!!.jsonPrimitive.long,
                        )
                    }
                    val twrSnapshots = input["twrSnapshots"]!!.jsonArray.map { s ->
                        val o = s.jsonObject
                        DailyValuationPoint(
                            date = o["date"]!!.jsonPrimitive.content,
                            closingNetWorthMinor = o["closingNetWorthMinor"]!!.jsonPrimitive.long,
                            bodExternalCashflowMinor = o["bodExternalCashflowMinor"]!!.jsonPrimitive.long,
                        )
                    }

                    val actual = ReturnsCalculator.computeTwrrVsMwrr(
                        asOfDate = asOfDate,
                        endingValueMinor = endingValueMinor,
                        investorCashflows = cashflows,
                        twrSnapshots = twrSnapshots,
                    )
                    val expXirr = expected["xirr"]!!.jsonObject
                    assertEquals("$id status", expXirr["status"]!!.jsonPrimitive.content, actual.mwrrResult.status)
                    assertEquals("$id spanDays", expXirr["spanDays"]!!.jsonPrimitive.long, actual.mwrrResult.spanDays)
                    assertEquals(
                        "$id xirrRate",
                        expXirr["xirrRate"]!!.jsonPrimitive.double,
                        actual.mwrrResult.xirrRate!!,
                        1e-6,
                    )
                    assertEquals("$id mwrrBps", expXirr["mwrrBps"]!!.jsonPrimitive.int, actual.mwrrResult.mwrrBps)
                    assertEquals("$id cumulativeTwrBps", expected["cumulativeTwrBps"]!!.jsonPrimitive.int, actual.cumulativeTwrBps)
                    assertEquals("$id annualizedTwrrBps", expected["annualizedTwrrBps"]!!.jsonPrimitive.int, actual.annualizedTwrrBps)
                    assertEquals("$id timingGapBps", expected["timingGapBps"]!!.jsonPrimitive.int, actual.timingGapBps)

                    val failInputs = input["failClosedChecks"]!!.jsonArray
                    val failExpected = expected["failClosedChecks"]!!.jsonArray
                    for (i in failInputs.indices) {
                        val fi = failInputs[i].jsonObject
                        val fe = failExpected[i].jsonObject
                        val checkId = fi["id"]!!.jsonPrimitive.content
                        val checkRes = if (fi.containsKey("trackingMode")) {
                            val tm = if (fi["trackingMode"]!!.jsonPrimitive.content == "holdings_snapshot") {
                                TrackingMode.HOLDINGS_SNAPSHOT
                            } else {
                                TrackingMode.TRANSACTIONS_FULL
                            }
                            ReturnsCalculator.computeMwrrXirr(
                                asOfDate = asOfDate,
                                endingValueMinor = endingValueMinor,
                                investorCashflows = cashflows,
                                trackingMode = tm,
                                hasCompleteExternalCashflowHistory = fi["hasCompleteExternalCashflowHistory"]!!.jsonPrimitive.boolean,
                            )
                        } else {
                            ReturnsCalculator.computeMwrrXirr(
                                asOfDate = fi["asOfDate"]!!.jsonPrimitive.content,
                                endingValueMinor = fi["endingValueMinor"]!!.jsonPrimitive.long,
                                investorCashflows = fi["investorCashflows"]!!.jsonArray.map {
                                    CashFlowPoint(
                                        it.jsonObject["date"]!!.jsonPrimitive.content,
                                        it.jsonObject["amountMinor"]!!.jsonPrimitive.long,
                                    )
                                },
                            )
                        }
                        assertEquals("$id/$checkId status", fe["status"]!!.jsonPrimitive.content, checkRes.status)
                        assertNull("$id/$checkId rate", checkRes.xirrRate)
                    }
                    verifiedCount += 1
                }

                "three_factor_attribution" -> {
                    val baseCurrency = input["baseCurrency"]!!.jsonPrimitive.content
                    val holdings = input["holdings"]!!.jsonArray.map { h ->
                        val o = h.jsonObject
                        PeriodHoldingAttributionInput(
                            symbol = o["symbol"]!!.jsonPrimitive.content,
                            currency = o["currency"]!!.jsonPrimitive.content,
                            qtyScaled = o["qtyScaled"]!!.jsonPrimitive.long,
                            startPriceScaled = o["startPriceScaled"]!!.jsonPrimitive.long,
                            endPriceScaled = o["endPriceScaled"]!!.jsonPrimitive.long,
                            startFxMicros = o["startFxMicros"]!!.jsonPrimitive.long,
                            endFxMicros = o["endFxMicros"]!!.jsonPrimitive.long,
                            dividendGrossNativeMinor = o["dividendGrossNativeMinor"]!!.jsonPrimitive.long,
                            dividendTaxNativeMinor = o["dividendTaxNativeMinor"]!!.jsonPrimitive.long,
                            dividendFxMicros = o["dividendFxMicros"]!!.jsonPrimitive.long,
                            feeNativeMinor = o["feeNativeMinor"]!!.jsonPrimitive.long,
                            feeFxMicros = o["feeFxMicros"]!!.jsonPrimitive.long,
                        )
                    }
                    val actual = AttributionCalculator.computeThreeFactorPeriodAttribution(baseCurrency, holdings)
                    val expHoldings = expected["holdings"]!!.jsonArray
                    assertEquals("$id holdings count", expHoldings.size, actual.holdings.size)
                    for (i in expHoldings.indices) {
                        val eh = expHoldings[i].jsonObject
                        val ah = actual.holdings[i]
                        val sym = eh["symbol"]!!.jsonPrimitive.content
                        assertEquals("$id/$sym symbol", sym, ah.symbol)
                        assertEquals("$id/$sym startNativeMinor", eh["startNativeMinor"]!!.jsonPrimitive.long, ah.startNativeMinor)
                        assertEquals("$id/$sym endNativeMinor", eh["endNativeMinor"]!!.jsonPrimitive.long, ah.endNativeMinor)
                        assertEquals("$id/$sym startBaseMinor", eh["startBaseMinor"]!!.jsonPrimitive.long, ah.startBaseMinor)
                        assertEquals("$id/$sym endBaseMinor", eh["endBaseMinor"]!!.jsonPrimitive.long, ah.endBaseMinor)
                        assertEquals("$id/$sym pricePnlMinor", eh["pricePnlMinor"]!!.jsonPrimitive.long, ah.pricePnlMinor)
                        assertEquals("$id/$sym fxPnlMinor", eh["fxPnlMinor"]!!.jsonPrimitive.long, ah.fxPnlMinor)
                        assertEquals("$id/$sym dividendNetMinor", eh["dividendNetMinor"]!!.jsonPrimitive.long, ah.dividendNetMinor)
                        assertEquals("$id/$sym feeMinor", eh["feeMinor"]!!.jsonPrimitive.long, ah.feeMinor)
                        assertEquals("$id/$sym totalPnlMinor", eh["totalPnlMinor"]!!.jsonPrimitive.long, ah.totalPnlMinor)
                        assertEquals("$id/$sym conservationExact", eh["conservationExact"]!!.jsonPrimitive.boolean, ah.conservationExact)
                    }
                    val et = expected["totals"]!!.jsonObject
                    assertEquals("$id totals.startBaseMinor", et["startBaseMinor"]!!.jsonPrimitive.long, actual.totals.startBaseMinor)
                    assertEquals("$id totals.endBaseMinor", et["endBaseMinor"]!!.jsonPrimitive.long, actual.totals.endBaseMinor)
                    assertEquals("$id totals.pricePnlMinor", et["pricePnlMinor"]!!.jsonPrimitive.long, actual.totals.pricePnlMinor)
                    assertEquals("$id totals.fxPnlMinor", et["fxPnlMinor"]!!.jsonPrimitive.long, actual.totals.fxPnlMinor)
                    assertEquals("$id totals.dividendNetMinor", et["dividendNetMinor"]!!.jsonPrimitive.long, actual.totals.dividendNetMinor)
                    assertEquals("$id totals.feeMinor", et["feeMinor"]!!.jsonPrimitive.long, actual.totals.feeMinor)
                    assertEquals("$id totals.totalPnlMinor", et["totalPnlMinor"]!!.jsonPrimitive.long, actual.totals.totalPnlMinor)
                    assertTrue("$id totals.conservationExact", actual.totals.conservationExact)
                    verifiedCount += 1
                }

                "dividend_calendar_yoc" -> {
                    val asOfDate = input["asOfDate"]!!.jsonPrimitive.content
                    val baseCurrency = input["baseCurrency"]!!.jsonPrimitive.content
                    val fxMap = input["fxRatesMicros"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.long }
                    val holdings = input["holdings"]!!.jsonArray.map { hElem ->
                        val h = hElem.jsonObject
                        DividendHoldingInput(
                            assetId = h["assetId"]!!.jsonPrimitive.content,
                            symbol = h["symbol"]!!.jsonPrimitive.content,
                            currency = h["currency"]!!.jsonPrimitive.content,
                            currentQtyScaled = h["currentQtyScaled"]!!.jsonPrimitive.long,
                            costBasisMinor = h["costBasisMinor"]!!.jsonPrimitive.long,
                            taxWithholdingBps = h["taxWithholdingBps"]!!.jsonPrimitive.int,
                            trailingPayouts = h["trailingPayouts"]!!.jsonArray.map { pElem ->
                                val p = pElem.jsonObject
                                TrailingDividendPayoutInput(
                                    id = p["id"]!!.jsonPrimitive.content,
                                    eventDate = p["eventDate"]!!.jsonPrimitive.content,
                                    grossMinor = p["grossMinor"]!!.jsonPrimitive.long,
                                    taxMinor = p["taxMinor"]!!.jsonPrimitive.long,
                                    qtyAtEventScaled = p["qtyAtEventScaled"]!!.jsonPrimitive.long,
                                    subsequentSplitFactorMicros = p["subsequentSplitFactorMicros"]!!.jsonPrimitive.long,
                                    isSpecial = p["isSpecial"]!!.jsonPrimitive.boolean,
                                )
                            },
                            announcements = h["announcements"]!!.jsonArray.map { aElem ->
                                val a = aElem.jsonObject
                                DividendAnnouncementInput(
                                    id = a["id"]!!.jsonPrimitive.content,
                                    payDate = a["payDate"]!!.jsonPrimitive.content,
                                    perUnitGrossScaled = a["perUnitGrossScaled"]!!.jsonPrimitive.long,
                                    currency = a["currency"]!!.jsonPrimitive.content,
                                    isSpecial = a["isSpecial"]!!.jsonPrimitive.boolean,
                                )
                            },
                        )
                    }
                    val actual = DividendCalendarEngine.compute(asOfDate, baseCurrency, fxMap, holdings)
                    assertEquals("$id totalReceived12mBaseMinor", expected["totalReceived12mBaseMinor"]!!.jsonPrimitive.long, actual.totalReceived12mBaseMinor)
                    assertEquals("$id totalForecast12mNetBaseMinor", expected["totalForecast12mNetBaseMinor"]!!.jsonPrimitive.long, actual.totalForecast12mNetBaseMinor)

                    val expBuckets = expected["forwardActiveMonthBuckets"]!!.jsonArray
                    assertEquals("$id forwardActiveMonthBuckets.size", expBuckets.size, actual.forwardActiveMonthBuckets.size)
                    for (i in expBuckets.indices) {
                        val eb = expBuckets[i].jsonObject
                        val ab = actual.forwardActiveMonthBuckets[i]
                        assertEquals("$id bucket[$i].monthKey", eb["monthKey"]!!.jsonPrimitive.content, ab.monthKey)
                        assertEquals("$id bucket[$i].announcedNetBaseMinor", eb["announcedNetBaseMinor"]!!.jsonPrimitive.long, ab.announcedNetBaseMinor)
                        assertEquals("$id bucket[$i].estimatedNetBaseMinor", eb["estimatedNetBaseMinor"]!!.jsonPrimitive.long, ab.estimatedNetBaseMinor)
                        assertEquals("$id bucket[$i].totalNetBaseMinor", eb["totalNetBaseMinor"]!!.jsonPrimitive.long, ab.totalNetBaseMinor)
                    }

                    val expYocs = expected["yocSummaries"]!!.jsonArray
                    assertEquals("$id yocSummaries.size", expYocs.size, actual.yocSummaries.size)
                    for (i in expYocs.indices) {
                        val ey = expYocs[i].jsonObject
                        val ay = actual.yocSummaries[i]
                        assertEquals("$id yoc[$i].assetId", ey["assetId"]!!.jsonPrimitive.content, ay.assetId)
                        assertEquals("$id yoc[$i].ttmRegularGrossMinor", ey["ttmRegularGrossMinor"]!!.jsonPrimitive.long, ay.ttmRegularGrossMinor)
                        assertEquals("$id yoc[$i].ttmRegularNetMinor", ey["ttmRegularNetMinor"]!!.jsonPrimitive.long, ay.ttmRegularNetMinor)
                        assertEquals("$id yoc[$i].yocGrossBps", ey["yocGrossBps"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.intOrNull, ay.yocGrossBps)
                        assertEquals("$id yoc[$i].yocNetBps", ey["yocNetBps"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.intOrNull, ay.yocNetBps)
                        assertEquals("$id yoc[$i].forward12mEstimatedGrossMinor", ey["forward12mEstimatedGrossMinor"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.longOrNull, ay.forward12mEstimatedGrossMinor)
                        assertEquals("$id yoc[$i].forward12mEstimatedNetMinor", ey["forward12mEstimatedNetMinor"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.longOrNull, ay.forward12mEstimatedNetMinor)
                        if (ey.containsKey("announcedOverridesCount")) {
                            assertEquals("$id yoc[$i].announcedOverridesCount", ey["announcedOverridesCount"]!!.jsonPrimitive.int, ay.announcedOverridesCount)
                        }
                    }
                    verifiedCount += 1
                }

                "whatif_stress_test" -> {
                    val baseCurrency = input["baseCurrency"]!!.jsonPrimitive.content
                    val liabilities = input["liabilitiesBaseMinor"]!!.jsonPrimitive.long
                    val reserved = input["mandatoryReservedBaseMinor"]!!.jsonPrimitive.long
                    val holdings = input["holdings"]!!.jsonArray.map { hElem ->
                        val h = hElem.jsonObject
                        StressHoldingInput(
                            symbol = h["symbol"]!!.jsonPrimitive.content,
                            market = h["market"]!!.jsonPrimitive.content,
                            assetClass = h["assetClass"]!!.jsonPrimitive.content,
                            currency = h["currency"]!!.jsonPrimitive.content,
                            currentValueBaseMinor = h["currentValueBaseMinor"]!!.jsonPrimitive.long,
                        )
                    }
                    val cashBuckets = input["cashBuckets"]!!.jsonArray.map { cElem ->
                        val cb = cElem.jsonObject
                        StressCashBucketInput(
                            currency = cb["currency"]!!.jsonPrimitive.content,
                            availableBaseMinor = cb["availableBaseMinor"]!!.jsonPrimitive.long,
                            frozenBaseMinor = cb["frozenBaseMinor"]!!.jsonPrimitive.long,
                        )
                    }
                    val sc = input["scenario"]!!.jsonObject
                    val scenario = StressScenarioInput(
                        scenarioId = sc["scenarioId"]!!.jsonPrimitive.content,
                        marketShockBps = sc["marketShockBps"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.int },
                        assetClassShockBps = sc["assetClassShockBps"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.int },
                        fxShockBpsByCurrency = sc["fxShockBpsByCurrency"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.int },
                    )
                    val actual = WhatIfStressEngine.runStressTest(
                        baseCurrency = baseCurrency,
                        liabilitiesBaseMinor = liabilities,
                        mandatoryReservedBaseMinor = reserved,
                        holdings = holdings,
                        cashBuckets = cashBuckets,
                        scenario = scenario,
                    )
                    assertEquals("$id currentTotalAssetsBaseMinor", expected["currentTotalAssetsBaseMinor"]!!.jsonPrimitive.long, actual.currentTotalAssetsBaseMinor)
                    assertEquals("$id shockedTotalAssetsBaseMinor", expected["shockedTotalAssetsBaseMinor"]!!.jsonPrimitive.long, actual.shockedTotalAssetsBaseMinor)
                    assertEquals("$id liabilitiesBaseMinor", expected["liabilitiesBaseMinor"]!!.jsonPrimitive.long, actual.liabilitiesBaseMinor)
                    assertEquals("$id currentNetWorthBaseMinor", expected["currentNetWorthBaseMinor"]!!.jsonPrimitive.long, actual.currentNetWorthBaseMinor)
                    assertEquals("$id shockedNetWorthBaseMinor", expected["shockedNetWorthBaseMinor"]!!.jsonPrimitive.long, actual.shockedNetWorthBaseMinor)
                    assertEquals("$id totalDeltaMinor", expected["totalDeltaMinor"]!!.jsonPrimitive.long, actual.totalDeltaMinor)
                    assertEquals("$id netWorthDeltaBps", expected["netWorthDeltaBps"]!!.jsonPrimitive.int, actual.netWorthDeltaBps)
                    assertEquals("$id maxDrawdownImpactBps", expected["maxDrawdownImpactBps"]!!.jsonPrimitive.int, actual.maxDrawdownImpactBps)
                    assertEquals("$id currentAvailableCashBaseMinor", expected["currentAvailableCashBaseMinor"]!!.jsonPrimitive.long, actual.currentAvailableCashBaseMinor)
                    assertEquals("$id shockedAvailableCashBaseMinor", expected["shockedAvailableCashBaseMinor"]!!.jsonPrimitive.long, actual.shockedAvailableCashBaseMinor)
                    assertEquals("$id currentInvestableCashMinor", expected["currentInvestableCashMinor"]!!.jsonPrimitive.long, actual.currentInvestableCashMinor)
                    assertEquals("$id shockedInvestableCashMinor", expected["shockedInvestableCashMinor"]!!.jsonPrimitive.long, actual.shockedInvestableCashMinor)
                    assertEquals("$id investableCashImpactMinor", expected["investableCashImpactMinor"]!!.jsonPrimitive.long, actual.investableCashImpactMinor)
                    assertEquals("$id triggersCashShortfall", expected["triggersCashShortfall"]!!.jsonPrimitive.boolean, actual.triggersCashShortfall)

                    val expH = expected["holdings"]!!.jsonArray
                    assertEquals(expH.size, actual.holdings.size)
                    for (i in expH.indices) {
                        val eh = expH[i].jsonObject
                        val ah = actual.holdings[i]
                        assertEquals(eh["symbol"]!!.jsonPrimitive.content, ah.symbol)
                        assertEquals(eh["appliedPriceShockBps"]!!.jsonPrimitive.int, ah.appliedPriceShockBps)
                        assertEquals(eh["appliedFxShockBps"]!!.jsonPrimitive.int, ah.appliedFxShockBps)
                        assertEquals(eh["currentValueBaseMinor"]!!.jsonPrimitive.long, ah.currentValueBaseMinor)
                        assertEquals(eh["shockedValueBaseMinor"]!!.jsonPrimitive.long, ah.shockedValueBaseMinor)
                        assertEquals(eh["deltaBaseMinor"]!!.jsonPrimitive.long, ah.deltaBaseMinor)
                    }
                    verifiedCount += 1
                }

                "whatif_lump_sum_vs_dca" -> {
                    val actual = WhatIfStressEngine.runLumpSumVsDca(
                        baseCurrency = input["baseCurrency"]!!.jsonPrimitive.content,
                        deployAmountBaseMinor = input["deployAmountBaseMinor"]!!.jsonPrimitive.long,
                        monthsN = input["monthsN"]!!.jsonPrimitive.int,
                        feeBps = input["feeBps"]!!.jsonPrimitive.int,
                        cashMonthlyReturnBps = input["cashMonthlyReturnBps"]!!.jsonPrimitive.int,
                        buckets = input["buckets"]!!.jsonArray.map { bElem ->
                            val b = bElem.jsonObject
                            AllocationBucketInput(
                                bucketId = b["bucketId"]!!.jsonPrimitive.content,
                                currentValueBaseMinor = b["currentValueBaseMinor"]!!.jsonPrimitive.long,
                                targetWeightBps = b["targetWeightBps"]!!.jsonPrimitive.int,
                            )
                        },
                        monthlyReturnBpsByBucket = input["monthlyReturnBpsByBucket"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.int },
                    )
                    val expLs = expected["lumpSum"]!!.jsonObject
                    assertEquals("$id ls.totalFeesBaseMinor", expLs["totalFeesBaseMinor"]!!.jsonPrimitive.long, actual.lumpSum.totalFeesBaseMinor)
                    assertEquals("$id ls.postDeployMaxDriftBps", expLs["postDeployMaxDriftBps"]!!.jsonPrimitive.int, actual.lumpSum.postDeployMaxDriftBps)
                    assertEquals("$id ls.endingTotalBaseMinor", expLs["endingTotalBaseMinor"]!!.jsonPrimitive.long, actual.lumpSum.endingTotalBaseMinor)
                    assertEquals("$id ls.finalMaxDriftBps", expLs["finalMaxDriftBps"]!!.jsonPrimitive.int, actual.lumpSum.finalMaxDriftBps)
                    assertEquals(
                        "$id ls.finalWeightsBps",
                        expLs["finalWeightsBps"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.int },
                        actual.lumpSum.finalWeightsBps,
                    )

                    val expDca = expected["dca"]!!.jsonObject
                    assertEquals("$id dca.monthsN", expDca["monthsN"]!!.jsonPrimitive.int, actual.dca.monthsN)
                    assertEquals(
                        "$id dca.monthlyInstallmentsMinor",
                        expDca["monthlyInstallmentsMinor"]!!.jsonArray.map { it.jsonPrimitive.long },
                        actual.dca.monthlyInstallmentsMinor,
                    )
                    assertEquals("$id dca.totalFeesBaseMinor", expDca["totalFeesBaseMinor"]!!.jsonPrimitive.long, actual.dca.totalFeesBaseMinor)
                    assertEquals("$id dca.endingTotalBaseMinor", expDca["endingTotalBaseMinor"]!!.jsonPrimitive.long, actual.dca.endingTotalBaseMinor)
                    assertEquals("$id dca.finalMaxDriftBps", expDca["finalMaxDriftBps"]!!.jsonPrimitive.int, actual.dca.finalMaxDriftBps)
                    assertEquals(
                        "$id dca.finalWeightsBps",
                        expDca["finalWeightsBps"]!!.jsonObject.mapValues { (_, v) -> v.jsonPrimitive.int },
                        actual.dca.finalWeightsBps,
                    )

                    val expCurve = expDca["convergenceCurve"]!!.jsonArray
                    assertEquals(expCurve.size, actual.dca.convergenceCurve.size)
                    for (i in expCurve.indices) {
                        val ec = expCurve[i].jsonObject
                        val ac = actual.dca.convergenceCurve[i]
                        assertEquals("$id curve[$i].month", ec["month"]!!.jsonPrimitive.int, ac.month)
                        assertEquals("$id curve[$i].installmentMinor", ec["installmentMinor"]!!.jsonPrimitive.long, ac.installmentMinor)
                        assertEquals("$id curve[$i].deployedCumulativeMinor", ec["deployedCumulativeMinor"]!!.jsonPrimitive.long, ac.deployedCumulativeMinor)
                        assertEquals("$id curve[$i].postDeployMaxDriftBps", ec["postDeployMaxDriftBps"]!!.jsonPrimitive.int, ac.postDeployMaxDriftBps)
                        assertEquals("$id curve[$i].endOfMonthMaxDriftBps", ec["endOfMonthMaxDriftBps"]!!.jsonPrimitive.int, ac.endOfMonthMaxDriftBps)
                        assertEquals("$id curve[$i].investedPortfolioBaseMinor", ec["investedPortfolioBaseMinor"]!!.jsonPrimitive.long, ac.investedPortfolioBaseMinor)
                        assertEquals("$id curve[$i].undeployedCashBaseMinor", ec["undeployedCashBaseMinor"]!!.jsonPrimitive.long, ac.undeployedCashBaseMinor)
                    }

                    val expCmp = expected["comparison"]!!.jsonObject
                    assertEquals(
                        "$id comparison.endingValueDeltaDcaMinusLumpSumMinor",
                        expCmp["endingValueDeltaDcaMinusLumpSumMinor"]!!.jsonPrimitive.long,
                        actual.comparison.endingValueDeltaDcaMinusLumpSumMinor,
                    )
                    assertEquals(
                        "$id comparison.driftDeltaDcaMinusLumpSumBps",
                        expCmp["driftDeltaDcaMinusLumpSumBps"]!!.jsonPrimitive.int,
                        actual.comparison.driftDeltaDcaMinusLumpSumBps,
                    )
                    verifiedCount += 1
                }

                else -> error("Unknown analytics category: $category")
            }
        }
        assertEquals("Expected all 9 analytics scenarios (8 top-level cases) verified", 9, verifiedCount)
    }

    private fun assertBenchmarkOverlayMatches(
        label: String,
        expected: JsonObject,
        actual: io.github.suirinx.gildstep.domain.ledger.BenchmarkOverlayResult,
    ) {
        assertEquals("$label commonStartDate", expected["commonStartDate"]!!.jsonPrimitive.content, actual.commonStartDate)
        assertEquals("$label cumulativeTwrBps", expected["cumulativeTwrBps"]!!.jsonPrimitive.int, actual.cumulativeTwrBps)
        assertEquals("$label benchmarkReturnBps", expected["benchmarkReturnBps"]!!.jsonPrimitive.int, actual.benchmarkReturnBps)
        assertEquals("$label excessReturnBps", expected["excessReturnBps"]!!.jsonPrimitive.int, actual.excessReturnBps)
        assertEquals("$label maxDrawdownBps", expected["maxDrawdownBps"]!!.jsonPrimitive.int, actual.maxDrawdownBps)

        val expPts = expected["overlayPoints"]!!.jsonArray
        assertEquals("$label overlayPoints.size", expPts.size, actual.overlayPoints.size)
        for (i in expPts.indices) {
            val ep = expPts[i].jsonObject
            val ap = actual.overlayPoints[i]
            assertEquals("$label pt[$i].date", ep["date"]!!.jsonPrimitive.content, ap.date)
            val expPort = ep["portfolioBase100"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.doubleOrNull
            val expBm = ep["benchmarkBase100"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.doubleOrNull
            val expEx = ep["excessReturnBps"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.intOrNull
            val expGap = ep["gapReason"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content
            if (expPort == null) assertNull("$label pt[$i].portfolioBase100", ap.portfolioBase100)
            else assertEquals("$label pt[$i].portfolioBase100", expPort, ap.portfolioBase100!!, 1e-9)
            if (expBm == null) assertNull("$label pt[$i].benchmarkBase100", ap.benchmarkBase100)
            else assertEquals("$label pt[$i].benchmarkBase100", expBm, ap.benchmarkBase100!!, 1e-9)
            assertEquals("$label pt[$i].excessReturnBps", expEx, ap.excessReturnBps)
            assertEquals("$label pt[$i].gapReason", expGap, ap.gapReason)
        }
    }

    @Test
    fun s3SigV4All5VectorsAndOpaqueVaultIdBitExact() {
        val vaultVec = s3Vectors["opaqueVaultIdVector"]!!.jsonObject
        val actualVaultId = SyncTransportHelpers.computeOpaqueVaultId(
            ledgerId = vaultVec["ledgerId"]!!.jsonPrimitive.content,
            domain = vaultVec["domain"]!!.jsonPrimitive.content,
        )
        assertEquals(
            "opaqueVaultId must match bit-exact",
            vaultVec["expectedOpaqueVaultId"]!!.jsonPrimitive.content,
            actualVaultId,
        )

        val vectors = s3Vectors["vectors"]!!.jsonArray
        assertEquals("Expected 5 SigV4 vectors", 5, vectors.size)
        for (vElem in vectors) {
            val v = vElem.jsonObject
            val id = v["id"]!!.jsonPrimitive.content
            val input = v["input"]!!.jsonObject
            val expected = v["expected"]!!.jsonObject

            val queryParams = input["queryParams"]!!.jsonArray.map { pairElem ->
                val arr = pairElem.jsonArray
                arr[0].jsonPrimitive.content to arr[1].jsonPrimitive.content
            }
            val extraHeaders = input["extraHeaders"]!!.jsonObject.mapValues { (_, hv) -> hv.jsonPrimitive.content }

            val signed = AwsSigV4Signer.sign(
                AwsSigV4SignRequest(
                    addressingStyle = S3AddressingStyle.fromWire(input["addressingStyle"]!!.jsonPrimitive.content),
                    method = input["method"]!!.jsonPrimitive.content,
                    endpointUrl = input["endpointUrl"]!!.jsonPrimitive.content,
                    bucket = input["bucket"]!!.jsonPrimitive.content,
                    objectKey = input["objectKey"]!!.jsonPrimitive.content,
                    queryParams = queryParams,
                    region = input["region"]!!.jsonPrimitive.content,
                    service = input["service"]!!.jsonPrimitive.content,
                    accessKeyId = input["accessKeyId"]!!.jsonPrimitive.content,
                    secretAccessKey = input["secretAccessKey"]!!.jsonPrimitive.content,
                    amzDate = input["amzDate"]!!.jsonPrimitive.content,
                    payloadBytes = hexToBytes(input["payloadHex"]!!.jsonPrimitive.content),
                    unsignedPayload = input["payloadMode"]!!.jsonPrimitive.content == AwsSigV4Signer.UNSIGNED_PAYLOAD_LITERAL,
                    extraHeaders = extraHeaders,
                ),
            )

            assertEquals("$id requestUrl", expected["requestUrl"]!!.jsonPrimitive.content, signed.requestUrl)
            assertEquals("$id hostHeader", expected["hostHeader"]!!.jsonPrimitive.content, signed.hostHeader)
            assertEquals("$id canonicalUri", expected["canonicalUri"]!!.jsonPrimitive.content, signed.canonicalUri)
            assertEquals("$id canonicalQueryString", expected["canonicalQueryString"]!!.jsonPrimitive.content, signed.canonicalQueryString)
            assertEquals("$id canonicalHeaders", expected["canonicalHeaders"]!!.jsonPrimitive.content, signed.canonicalHeaders)
            assertEquals("$id signedHeaders", expected["signedHeaders"]!!.jsonPrimitive.content, signed.signedHeaders)
            assertEquals("$id payloadHash", expected["payloadHash"]!!.jsonPrimitive.content, signed.payloadHash)
            assertEquals("$id canonicalRequest", expected["canonicalRequest"]!!.jsonPrimitive.content, signed.canonicalRequest)
            assertEquals("$id canonicalRequestSha256", expected["canonicalRequestSha256"]!!.jsonPrimitive.content, signed.canonicalRequestSha256)
            assertEquals("$id credentialScope", expected["credentialScope"]!!.jsonPrimitive.content, signed.credentialScope)
            assertEquals("$id stringToSign", expected["stringToSign"]!!.jsonPrimitive.content, signed.stringToSign)
            assertEquals("$id signingKeyHex", expected["signingKeyHex"]!!.jsonPrimitive.content, signed.signingKeyHex)
            assertEquals("$id signature", expected["signature"]!!.jsonPrimitive.content, signed.signature)
            assertEquals("$id authorizationHeader", expected["authorizationHeader"]!!.jsonPrimitive.content, signed.authorizationHeader)
        }
    }

    @Test
    fun csvImportPresetsAll10CasesAnd18SampleTemplatesExactParity() {
        assertEquals("Total built-in presets must be 18", 18, BuiltinCsvPresetId.entries.size)

        val cases = importVectors["cases"]!!.jsonArray
        assertEquals("Expected 10 CSV import golden cases", 10, cases.size)

        for (cElem in cases) {
            val c = cElem.jsonObject
            val id = c["id"]!!.jsonPrimitive.content
            val csv = c["csv"]!!.jsonPrimitive.content
            val table = CsvImportPresets.parseDelimitedTable(csv)
            val detected = CsvImportPresets.detectPreset(table.headers, table.rows)
            val expDet = c["expectedDetection"]!!.jsonObject

            assertEquals("$id detected presetId", expDet["presetId"]!!.jsonPrimitive.content, detected.presetId.id)
            assertEquals("$id detected confidence", expDet["confidence"]!!.jsonPrimitive.content, detected.confidence)

            val out = CsvImportPresets.normalizeTable(detected.presetId, table.headers, table.rows)
            val expNorm = c["expectedNormalizedRows"]!!.jsonArray
            val expRej = c["expectedRejectedRows"]!!.jsonArray

            assertEquals("$id normalized count (rejected=${out.rejectedRows})", expNorm.size, out.normalizedRows.size)
            assertEquals("$id rejected count", expRej.size, out.rejectedRows.size)

            for (i in expNorm.indices) {
                val en = expNorm[i].jsonObject
                val an = out.normalizedRows[i]
                assertEquals("$id norm[$i].rowIndex", en["rowIndex"]!!.jsonPrimitive.int, an.rowIndex)
                assertEquals("$id norm[$i].eventDate", en["eventDate"]!!.jsonPrimitive.content, an.businessDate)
                assertEquals("$id norm[$i].eventType", en["eventType"]!!.jsonPrimitive.content, an.eventType)
                assertEquals("$id norm[$i].symbol", en["symbol"]!!.jsonPrimitive.content, an.symbol)
                val expMarket = en["market"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.content
                assertEquals("$id norm[$i].market", expMarket, an.market)
                assertEquals("$id norm[$i].quantityScaled", en["quantityScaled"]!!.jsonPrimitive.long, an.quantityScaled)
                assertEquals("$id norm[$i].unitPriceScaled", en["unitPriceScaled"]!!.jsonPrimitive.long, an.unitPriceScaled)
                assertEquals("$id norm[$i].grossAmountMinor", en["grossAmountMinor"]!!.jsonPrimitive.long, an.grossAmountMinor)
                assertEquals("$id norm[$i].feeMinor", en["feeMinor"]!!.jsonPrimitive.long, an.feeMinor)
                assertEquals("$id norm[$i].taxMinor", en["taxMinor"]!!.jsonPrimitive.long, an.taxMinor)
                assertEquals("$id norm[$i].currency", en["currency"]!!.jsonPrimitive.content, an.currency)
                assertEquals("$id norm[$i].externalTxId", en["externalTxId"]!!.jsonPrimitive.content, an.externalTxId)
                assertEquals("$id norm[$i].institutionCode", en["institutionCode"]!!.jsonPrimitive.content, an.institutionCode)
            }

            for (i in expRej.indices) {
                val er = expRej[i].jsonObject
                val ar = out.rejectedRows[i]
                assertEquals("$id rej[$i].rowIndex", er["rowIndex"]!!.jsonPrimitive.int, ar.rowIndex)
                assertEquals("$id rej[$i].errorCode", er["errorCode"]!!.jsonPrimitive.content, ar.errorCode)
                assertEquals("$id rej[$i].errorField", er["errorField"]!!.jsonPrimitive.content, ar.errorField)
            }
        }

        // Verify all 18 sample CSV templates parse cleanly with 0 rejected rows and correct preset detection
        for (preset in BuiltinCsvPresetId.entries) {
            val csvText = CsvSampleTemplates.sampleCsvFor(preset)
            assertTrue("Missing sample template for ${preset.id}", csvText.isNotBlank())
            val table = CsvImportPresets.parseDelimitedTable(csvText)
            val det = CsvImportPresets.detectPreset(table.headers, table.rows)
            assertEquals("Sample template detection mismatch for ${preset.id}", preset, det.presetId)
            val out = CsvImportPresets.normalizeTable(preset, table.headers, table.rows)
            assertTrue("Sample template ${preset.id} produced no normalized rows", out.normalizedRows.isNotEmpty())
            assertTrue("Sample template ${preset.id} had rejected rows: ${out.rejectedRows}", out.rejectedRows.isEmpty())
        }
    }
}
