package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.domain.analytics.AllocationBucketInput
import io.github.suirinx.gildstep.domain.analytics.DividendAnnouncementInput
import io.github.suirinx.gildstep.domain.analytics.DividendCalendarEngine
import io.github.suirinx.gildstep.domain.analytics.DividendCalendarResult
import io.github.suirinx.gildstep.domain.analytics.DividendHoldingInput
import io.github.suirinx.gildstep.domain.analytics.DividendTaxPreset
import io.github.suirinx.gildstep.domain.analytics.LumpSumVsDcaResult
import io.github.suirinx.gildstep.domain.analytics.StressCashBucketInput
import io.github.suirinx.gildstep.domain.analytics.StressHoldingInput
import io.github.suirinx.gildstep.domain.analytics.StressScenarioInput
import io.github.suirinx.gildstep.domain.analytics.StressTestResult
import io.github.suirinx.gildstep.domain.analytics.TrailingDividendPayoutInput
import io.github.suirinx.gildstep.domain.analytics.WhatIfStressEngine
import io.github.suirinx.gildstep.domain.ledger.AttributionCalculator
import io.github.suirinx.gildstep.domain.ledger.BenchmarkOverlayResult
import io.github.suirinx.gildstep.domain.ledger.CashFlowPoint
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.PeriodHoldingAttributionInput
import io.github.suirinx.gildstep.domain.ledger.PeriodThreeFactorAttributionResult
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.domain.ledger.TwrrMwrrComparison
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.TrackingMode
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class DeepAnalyticsTab {
    BENCHMARK,
    ATTRIBUTION,
    DIVIDENDS,
    WHAT_IF,
}

@Immutable
data class DeepAnalyticsUiState(
    val isLoading: Boolean = true,
    val activeTab: DeepAnalyticsTab = DeepAnalyticsTab.BENCHMARK,
    val baseCurrency: String = "CNY",
    val selectedBenchmarkSymbol: String = "^GSPC",
    val benchmarkOverlay: BenchmarkOverlayResult? = null,
    val twrrVsMwrr: TwrrMwrrComparison? = null,
    val threeFactorAttribution: PeriodThreeFactorAttributionResult? = null,
    val dividendCalendar: DividendCalendarResult? = null,
    val selectedTaxPreset: DividendTaxPreset = DividendTaxPreset.US_W8BEN_10,
    val selectedScenarioId: String = WhatIfStressEngine.BUILTIN_SCENARIOS.first().scenarioId,
    val customUsShockBps: Int = -3_000,
    val customCnShockBps: Int = -1_000,
    val customHkShockBps: Int = -1_500,
    val customUsdFxShockBps: Int = -500,
    val stressResult: StressTestResult? = null,
    val dcaDeployAmountMajor: Long = 100_000L,
    val dcaMonthsN: Int = 6,
    val lumpSumVsDca: LumpSumVsDcaResult? = null,
)

class DeepAnalyticsViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(DeepAnalyticsUiState())
    val uiState: StateFlow<DeepAnalyticsUiState> = _uiState.asStateFlow()

    private val paramsTrigger = MutableStateFlow(0L)

    init {
        viewModelScope.launch {
            combine(
                container.ledgerRevision,
                container.marketRevision,
                container.preferencesRevision,
                paramsTrigger,
            ) { a, b, c, d -> "$a:$b:$c:$d" }.collectLatest {
                recompute()
            }
        }
    }

    fun selectTab(tab: DeepAnalyticsTab) {
        _uiState.update { it.copy(activeTab = tab) }
    }

    fun selectBenchmark(symbol: String) {
        _uiState.update { it.copy(selectedBenchmarkSymbol = symbol) }
        paramsTrigger.value += 1L
    }

    fun selectTaxPreset(preset: DividendTaxPreset) {
        _uiState.update { it.copy(selectedTaxPreset = preset) }
        paramsTrigger.value += 1L
    }

    fun selectStressScenario(scenarioId: String) {
        val preset = WhatIfStressEngine.BUILTIN_SCENARIOS.firstOrNull { it.scenarioId == scenarioId }
        _uiState.update {
            it.copy(
                selectedScenarioId = scenarioId,
                customUsShockBps = preset?.marketShockBps?.get("US") ?: it.customUsShockBps,
                customCnShockBps = preset?.marketShockBps?.get("CN_A") ?: it.customCnShockBps,
                customHkShockBps = preset?.marketShockBps?.get("HK") ?: it.customHkShockBps,
                customUsdFxShockBps = preset?.fxShockBpsByCurrency?.get("USD") ?: it.customUsdFxShockBps,
            )
        }
        paramsTrigger.value += 1L
    }

    fun updateCustomStressShocks(
        usBps: Int = _uiState.value.customUsShockBps,
        cnBps: Int = _uiState.value.customCnShockBps,
        hkBps: Int = _uiState.value.customHkShockBps,
        usdFxBps: Int = _uiState.value.customUsdFxShockBps,
    ) {
        _uiState.update {
            it.copy(
                selectedScenarioId = "custom",
                customUsShockBps = usBps.coerceIn(-9_000, 10_000),
                customCnShockBps = cnBps.coerceIn(-9_000, 10_000),
                customHkShockBps = hkBps.coerceIn(-9_000, 10_000),
                customUsdFxShockBps = usdFxBps.coerceIn(-3_000, 3_000),
            )
        }
        paramsTrigger.value += 1L
    }

    fun updateDcaParams(deployAmountMajor: Long, monthsN: Int) {
        _uiState.update {
            it.copy(
                dcaDeployAmountMajor = deployAmountMajor.coerceIn(1_000L, 100_000_000L),
                dcaMonthsN = monthsN.coerceIn(2, 36),
            )
        }
        paramsTrigger.value += 1L
    }

    private suspend fun recompute() {
        if (container.recoveryGuard.isWriteBlocked) return
        val cur = _uiState.value
        val computed = withContext(Dispatchers.Default) {
            val prefs = container.preferencesRepo.preferences.value
            val baseCcy = prefs.baseCurrency.uppercase()
            val today = LocalDate.now().toString()

            val accounts = container.accountRepo.listAccounts(includeArchived = false)
            val assets = container.accountRepo.listAssets().filter { !it.archived }
            val instruments = container.accountRepo.listInstruments()
            val events = container.ledgerRepo.listAllEvents()
            val posEntries = container.ledgerRepo.listAllPositionEntries()
            val cashEntries = container.ledgerRepo.listAllCashEntries()
            val quoteSnaps = container.ledgerRepo.listQuoteSnapshots()
            val fxSnaps = container.ledgerRepo.listFxSnapshots()
            val announcements = container.ledgerRepo.listIncomeAnnouncements()
            val taxRules = container.ledgerRepo.listDividendTaxRules()
            val obligations = container.ledgerRepo.listObligations()

            val summary = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.INVESTMENT,
                asOfDate = today,
                baseCurrency = baseCcy,
                accounts = accounts,
                assets = assets,
                events = events,
                positionEntries = posEntries,
                cashEntries = cashEntries,
                quoteSnapshots = quoteSnaps,
                fxSnapshots = fxSnaps,
                instruments = instruments,
            )

            // 1. TWRR vs MWRR + Benchmark Overlay
            val snapshots = container.ledgerRepo.listValuationSnapshots("investment", baseCcy).ifEmpty {
                if (summary.netWorthBaseMinor > 0L) {
                    listOf(DailyValuationPoint(today, summary.netWorthBaseMinor, 0L))
                } else {
                    emptyList()
                }
            }
            val bmSeries = container.ledgerRepo.listBenchmarkSeries(cur.selectedBenchmarkSymbol)
            val overlay = ReturnsCalculator.computeTwrAndBenchmarkOverlay(
                snapshots = snapshots,
                benchmarkSymbol = cur.selectedBenchmarkSymbol,
                benchmarkSeries = bmSeries,
                fxAdjusted = false,
            )

            val eventById = events.associateBy { it.id }
            val extFlows = cashEntries.mapNotNull { ce ->
                val evt = eventById[ce.eventId] ?: return@mapNotNull null
                if (evt.materializedStatus != "active") return@mapNotNull null
                when (evt.eventType) {
                    "DEPOSIT", "CONTRIBUTION" -> CashFlowPoint(evt.businessDate, -kotlin.math.abs(ce.baseAmountMinor))
                    "WITHDRAW", "REDEMPTION" -> CashFlowPoint(evt.businessDate, kotlin.math.abs(ce.baseAmountMinor))
                    else -> null
                }
            }
            val trackingMode = if (accounts.any { it.defaultTrackingMode == TrackingMode.HOLDINGS_SNAPSHOT }) {
                TrackingMode.HOLDINGS_SNAPSHOT
            } else {
                TrackingMode.TRANSACTIONS_FULL
            }
            val twrrVsMwrr = ReturnsCalculator.computeTwrrVsMwrr(
                asOfDate = today,
                endingValueMinor = summary.netWorthBaseMinor.takeIf { it > 0L },
                investorCashflows = extFlows,
                twrSnapshots = snapshots,
                trackingMode = trackingMode,
                hasCompleteExternalCashflowHistory = extFlows.isNotEmpty() && trackingMode == TrackingMode.TRANSACTIONS_FULL,
            )

            // 2. 3-Factor Return Attribution (Price / FX / Net Dividend - Fee)
            val fxMap = buildMap<String, Long> {
                put("$baseCcy/$baseCcy", MoneyMath.FX_SCALE)
                for ((pair, fx) in fxSnaps) {
                    put(pair.uppercase(), fx.rateMicros)
                }
            }
            val divByAsset = posEntries
                .filter { entry ->
                    val ev = eventById[entry.eventId]
                    ev?.materializedStatus == "active" && ev.eventType in setOf("DIVIDEND", "INTEREST")
                }
                .groupBy { it.assetId }
            val feeByAsset = posEntries
                .filter { eventById[it.eventId]?.materializedStatus == "active" }
                .groupBy { it.assetId }

            val attrInputs = summary.holdings.mapNotNull { h ->
                if (h.quantityScaled <= 0L) return@mapNotNull null
                val ccy = h.currency.uppercase()
                val endFx = if (ccy == baseCcy) MoneyMath.FX_SCALE else fxMap["$ccy/$baseCcy"] ?: return@mapNotNull null
                val avgCostUnitPrice = h.avgCostUnitPriceScaled
                val endPrice = h.marketPriceScaled ?: avgCostUnitPrice
                val firstTxFx = posEntries
                    .firstOrNull { it.assetId == h.assetId && it.txFxRateMicros > 0L }
                    ?.txFxRateMicros
                    ?: endFx
                val startFx = if (ccy == baseCcy) MoneyMath.FX_SCALE else firstTxFx
                val divRows = divByAsset[h.assetId].orEmpty()
                val divGross = divRows.sumOf { it.grossAmountMinor }
                val divTax = divRows.sumOf { it.taxMinor }
                val feeTotal = feeByAsset[h.assetId].orEmpty().sumOf { it.feeMinor }
                PeriodHoldingAttributionInput(
                    symbol = h.symbol,
                    currency = ccy,
                    qtyScaled = h.quantityScaled,
                    startPriceScaled = avgCostUnitPrice,
                    endPriceScaled = endPrice,
                    startFxMicros = startFx,
                    endFxMicros = endFx,
                    dividendGrossNativeMinor = divGross,
                    dividendTaxNativeMinor = divTax,
                    dividendFxMicros = endFx,
                    feeNativeMinor = feeTotal,
                    feeFxMicros = endFx,
                )
            }
            val attribution = AttributionCalculator.computeThreeFactorPeriodAttribution(baseCcy, attrInputs)

            // 3. 24M Dividend Calendar + 12M Forecast + YoC
            val annByAsset = announcements.groupBy { it.assetId }
            val divInputs = assets.mapNotNull { asset ->
                val holding = summary.holdings.firstOrNull { it.assetId == asset.id }
                val trailing = divByAsset[asset.id].orEmpty().mapNotNull { pe ->
                    val ev = eventById[pe.eventId] ?: return@mapNotNull null
                    val qtyRef = holding?.quantityScaled?.takeIf { it > 0L } ?: MoneyMath.QTY_SCALE
                    TrailingDividendPayoutInput(
                        id = ev.id,
                        eventDate = ev.businessDate,
                        grossMinor = pe.grossAmountMinor,
                        taxMinor = pe.taxMinor,
                        qtyAtEventScaled = qtyRef,
                        subsequentSplitFactorMicros = MoneyMath.FX_SCALE,
                        isSpecial = false,
                    )
                }
                val assetAnns = annByAsset[asset.id].orEmpty().mapNotNull { ann ->
                    val perUnit = ann.perUnitGrossScaled ?: return@mapNotNull null
                    DividendAnnouncementInput(
                        id = ann.id,
                        payDate = ann.payDate,
                        perUnitGrossScaled = perUnit,
                        currency = ann.currency,
                        isSpecial = ann.isSpecial,
                    )
                }
                if (trailing.isEmpty() && assetAnns.isEmpty()) return@mapNotNull null
                val taxBps = taxRules["symbol:${asset.symbol.uppercase()}"]
                    ?: taxRules["market:${asset.market.uppercase()}"]
                    ?: cur.selectedTaxPreset.withholdingBps
                DividendHoldingInput(
                    assetId = asset.id,
                    symbol = asset.symbol,
                    currency = asset.currency,
                    currentQtyScaled = holding?.quantityScaled ?: 0L,
                    costBasisMinor = holding?.costBasisNativeMinor ?: 0L,
                    taxWithholdingBps = taxBps,
                    trailingPayouts = trailing,
                    announcements = assetAnns,
                )
            }
            val divCalendar = DividendCalendarEngine.compute(
                asOfDate = today,
                baseCurrency = baseCcy,
                fxRatesMicros = fxMap,
                holdings = divInputs,
            )

            // 4. What-If Stress Test + Lump-Sum vs DCA Sandbox
            val activeScenario = if (cur.selectedScenarioId == "custom") {
                StressScenarioInput(
                    scenarioId = "custom",
                    marketShockBps = mapOf(
                        "US" to cur.customUsShockBps,
                        "CN_A" to cur.customCnShockBps,
                        "CN_ETF" to cur.customCnShockBps,
                        "CN_OTC_FUND" to cur.customCnShockBps,
                        "HK" to cur.customHkShockBps,
                    ),
                    assetClassShockBps = mapOf("gold" to 400, "cash" to 0),
                    fxShockBpsByCurrency = mapOf("USD" to cur.customUsdFxShockBps, "HKD" to cur.customUsdFxShockBps),
                )
            } else {
                WhatIfStressEngine.BUILTIN_SCENARIOS.firstOrNull { it.scenarioId == cur.selectedScenarioId }
                    ?: WhatIfStressEngine.BUILTIN_SCENARIOS.first()
            }

            val stressHoldings = summary.holdings.map { h ->
                StressHoldingInput(
                    symbol = h.symbol,
                    market = h.market,
                    assetClass = h.assetClass,
                    currency = h.currency,
                    currentValueBaseMinor = h.marketValueBaseMinor ?: 0L,
                )
            }
            val stressCash = summary.cashBuckets.map { cb ->
                val ccy = cb.currency.uppercase()
                val fx = if (ccy == baseCcy) MoneyMath.FX_SCALE else fxMap["$ccy/$baseCcy"] ?: MoneyMath.FX_SCALE
                val availBase = MoneyMath.convertCurrencyMinor(cb.availableNativeMinor, ccy, baseCcy, fx) ?: cb.availableNativeMinor
                val frozenBase = MoneyMath.convertCurrencyMinor(cb.frozenNativeMinor, ccy, baseCcy, fx) ?: cb.frozenNativeMinor
                StressCashBucketInput(currency = ccy, availableBaseMinor = availBase, frozenBaseMinor = frozenBase)
            }
            val mandatoryReserved = summary.reservedObligationsBaseMinor.takeIf { it > 0L } ?: obligations
                .filter { it.active }
                .sumOf { ob ->
                    val ccy = ob.currency.uppercase()
                    val fx = if (ccy == baseCcy) MoneyMath.FX_SCALE else fxMap["$ccy/$baseCcy"] ?: MoneyMath.FX_SCALE
                    MoneyMath.convertCurrencyMinor(ob.amountMinor, ccy, baseCcy, fx) ?: ob.amountMinor
                }
            val stressResult = WhatIfStressEngine.runStressTest(
                baseCurrency = baseCcy,
                liabilitiesBaseMinor = summary.totalLiabilitiesBaseMinor,
                mandatoryReservedBaseMinor = mandatoryReserved,
                holdings = stressHoldings,
                cashBuckets = stressCash,
                scenario = activeScenario,
            )

            // Lump-Sum vs N-Month DCA on 3 macro buckets (US/Global, CN/HK, Cash/FI)
            val usVal = summary.holdings.filter { it.market == "US" }.sumOf { it.marketValueBaseMinor ?: 0L }
            val cnHkVal = summary.holdings.filter { it.market in setOf("CN_A", "CN_ETF", "CN_OTC_FUND", "HK") }.sumOf { it.marketValueBaseMinor ?: 0L }
            val stableVal = (summary.liquidAvailableCashBaseMinor + summary.holdings.filter { it.assetClass in setOf("fixed_income", "gold", "cash") }.sumOf { it.marketValueBaseMinor ?: 0L }).coerceAtLeast(0L)
            val dcaBuckets = listOf(
                AllocationBucketInput("equity_us", usVal, 4500),
                AllocationBucketInput("equity_cn_hk", cnHkVal, 3500),
                AllocationBucketInput("fixed_income_cash", stableVal, 2000),
            )
            val minorFactor = if (baseCcy == "JPY" || baseCcy == "KRW") 1L else 100L
            val lsVsDca = WhatIfStressEngine.runLumpSumVsDca(
                baseCurrency = baseCcy,
                deployAmountBaseMinor = cur.dcaDeployAmountMajor * minorFactor,
                monthsN = cur.dcaMonthsN,
                feeBps = 5,
                cashMonthlyReturnBps = 15,
                buckets = dcaBuckets,
                monthlyReturnBpsByBucket = mapOf(
                    "equity_us" to 75,
                    "equity_cn_hk" to 55,
                    "fixed_income_cash" to 25,
                ),
            )

            cur.copy(
                isLoading = false,
                baseCurrency = baseCcy,
                benchmarkOverlay = overlay,
                twrrVsMwrr = twrrVsMwrr,
                threeFactorAttribution = attribution,
                dividendCalendar = divCalendar,
                stressResult = stressResult,
                lumpSumVsDca = lsVsDca,
            )
        }
        _uiState.value = computed
    }
}
