package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.analytics.TechnicalIndicatorEngine
import io.github.suirinx.gildstep.domain.analytics.TechnicalIndicatorSeries
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

private enum class PublicChartStyle {
    CANDLES,
    LINE,
}

private enum class KlineLookbackWindow(
    val barCount: Int?,
    val labelZh: String,
    val labelEn: String,
) {
    D30(30, "30日", "30D"),
    D60(60, "60日", "60D"),
    D200(200, "200日", "200D"),
    D250(250, "250日", "250D"),
    ALL(null, "全部", "All"),
}

private enum class KlineSubChartMode(
    val label: String,
    val paramLabel: String,
    val pillTestTag: String,
) {
    VOL("VOL", "VOL", "pill_kline_sub_vol"),
    MACD("MACD", "MACD(12,26,9)", "pill_kline_sub_macd"),
    RSI("RSI", "RSI(14)", "pill_kline_sub_rsi"),
    KDJ("KDJ", "KDJ(9,3,3)", "pill_kline_sub_kdj"),
}

private enum class KlineDragMode(val labelZh: String, val labelEn: String) {
    CROSSHAIR("十字线", "Crosshair"),
    PAN("平移窗口", "Pan"),
}

/**
 * Professional Public-Source Live Quote & Multi-Timeframe 360D+ K-Line Card (Round 7 Wave 1):
 * - Explicit source badge (`东方财富 / 腾讯行情 / Yahoo / 嘉信官方`, plus `期货参考` for read-only index futures)
 * - Full 360D+ daily history with lookback selector (`30日 | 60日 | 200日 | 250日 | 全部`) + pinch-zoom & horizontal pan
 * - Main overlays: configurable `MA` (`MA5 / MA10 / MA20 / MA30 / MA60 / MA200 / MA250`) and `BOLL(20, 2)` channel
 * - Sub-chart switcher: `VOL | MACD | RSI | KDJ` with synchronized vertical crosshair & live readout!
 */
@Composable
fun PublicQuoteKlineCard(
    symbol: String,
    displayName: String,
    market: String,
    currency: String,
    interval: PublicChartInterval,
    snapshot: PublicMarketChartSnapshot?,
    isLoading: Boolean,
    errorMessage: String? = null,
    onSelectInterval: (PublicChartInterval) -> Unit,
    onRefresh: () -> Unit,
    onQuickRecord: ((symbol: String, displayName: String, market: String, currency: String, livePriceText: String?) -> Unit)? = null,
    privacyMasked: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    // P2 #5: Match symbol, market, AND interval so stale-interval bars NEVER render under a newly selected pill!
    val matchedSnapshot = snapshot?.takeIf { it.matchesTarget(symbol, market, interval) }
    val effectiveMarket = matchedSnapshot?.market ?: market
    val effectiveCurrency = matchedSnapshot?.currency ?: currency
    val isOtcFund = effectiveMarket.equals("CN_OTC_FUND", ignoreCase = true)
    val isReferenceFutures = matchedSnapshot?.isReferenceFutures == true
    val isIndexInstrument = matchedSnapshot?.isIndex == true ||
        symbol.trim().startsWith("^") ||
        symbol.trim().endsWith("=F", ignoreCase = true)

    var chartStyle by rememberSaveable(symbol, isOtcFund) {
        mutableStateOf(if (isOtcFund) PublicChartStyle.LINE else PublicChartStyle.CANDLES)
    }
    var lookback by rememberSaveable { mutableStateOf(KlineLookbackWindow.D60) }
    var customZoomCount by rememberSaveable(symbol, interval) { mutableIntStateOf(0) }
    var panOffsetFromEnd by rememberSaveable(symbol, interval) { mutableIntStateOf(0) }
    var dragMode by rememberSaveable { mutableStateOf(KlineDragMode.CROSSHAIR) }

    // Main overlays: configurable MA periods + BOLL(20, 2)
    var showMaOverlay by rememberSaveable { mutableStateOf(true) }
    var showBollOverlay by rememberSaveable { mutableStateOf(false) }
    var enabledMaPeriodsCsv by rememberSaveable { mutableStateOf("5,20,60") }
    val enabledMaPeriods = remember(enabledMaPeriodsCsv) {
        enabledMaPeriodsCsv.split(',').mapNotNull { it.trim().toIntOrNull() }.toSet()
    }
    fun toggleMaPeriod(period: Int) {
        val next = if (period in enabledMaPeriods) enabledMaPeriods - period else enabledMaPeriods + period
        enabledMaPeriodsCsv = next.sorted().joinToString(",")
        if (next.isNotEmpty() && !showMaOverlay) showMaOverlay = true
    }

    // Sub-chart indicator mode
    var subChartMode by rememberSaveable { mutableStateOf(KlineSubChartMode.VOL) }

    var selectedBarIndex by remember(matchedSnapshot?.symbol, matchedSnapshot?.interval, matchedSnapshot?.bars?.size) {
        mutableStateOf<Int?>(null)
    }

    LaunchedEffect(matchedSnapshot?.symbol, matchedSnapshot?.interval) {
        selectedBarIndex = null
        panOffsetFromEnd = 0
        customZoomCount = 0
    }

    // P1 #10/#18: In Privacy Mask mode, ONLY allow verified public names from snapshot, else ticker symbol!
    val effectiveName = if (privacyMasked) {
        matchedSnapshot?.takeIf { it.isVerifiedPublicName }?.displayName?.takeIf { it.isNotBlank() } ?: symbol
    } else {
        matchedSnapshot?.displayName?.takeIf { it.isNotBlank() }
            ?: displayName.takeIf { it.isNotBlank() }
            ?: symbol
    }

    SectionCard(
        modifier = modifier.testTag("card_public_quote_kline"),
        borderColor = colors.accentBorder,
    ) {
        // Header: Title + Ticker + Source Badge + Refresh / Record actions
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = effectiveName,
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.inkPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "$symbol · ${io.github.suirinx.gildstep.ui.localizedMarketLabel(effectiveMarket, isZh)} · $effectiveCurrency",
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val badgeText = matchedSnapshot?.sourceBadge(isZh) ?: if (isZh) "公网免费源" else "Public Feed"
                val isOfficial = matchedSnapshot?.isOfficialBroker == true
                StatusPill(
                    text = badgeText,
                    color = when {
                        isReferenceFutures -> colors.statusWarn
                        isOfficial -> colors.sageAccent
                        else -> colors.accent
                    },
                    backgroundColor = when {
                        isReferenceFutures -> colors.statusWarnSoft
                        isOfficial -> colors.statusOkSoft
                        else -> colors.accentSoft
                    },
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                // P1 #18-Android: Block "Record Trade" on ALL index AND reference futures snapshots!
                if (onQuickRecord != null && !isReferenceFutures && !isIndexInstrument) {
                    OutlinedButton(
                        onClick = {
                            val livePriceText = matchedSnapshot?.lastPriceScaled
                                ?.takeIf { it > 0L }
                                ?.let { MoneyMath.formatDisplayPrice(it) }
                            onQuickRecord(symbol, effectiveName, effectiveMarket, effectiveCurrency, livePriceText)
                        },
                        modifier = Modifier
                            .heightIn(min = 40.dp)
                            .testTag("btn_kline_quick_record"),
                        shape = RoundedCornerShape(10.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(3.dp))
                        Text(
                            text = if (isZh) "记一笔" else "Record",
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                        )
                    }
                }
                IconButton(
                    onClick = onRefresh,
                    enabled = !isLoading,
                    modifier = Modifier
                        .size(48.dp)
                        .testTag("btn_kline_refresh"),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = if (isZh) "刷新行情" else "Refresh quote",
                        tint = colors.accent,
                    )
                }
            }
        }

        if (isLoading) {
            Spacer(modifier = Modifier.height(8.dp))
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth(),
                color = colors.accent,
                trackColor = colors.elevated,
            )
        }

        // Hero Price + Daily Change Badge + OHLC Grid
        Spacer(modifier = Modifier.height(10.dp))
        if (matchedSnapshot != null && matchedSnapshot.lastPriceScaled > 0L) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Bottom,
            ) {
                Text(
                    text = formatPublicChartHeroPrice(matchedSnapshot.lastPriceScaled, effectiveCurrency, effectiveMarket),
                    style = GildstepType.heroAmount.copy(fontWeight = FontWeight.Bold),
                    color = colors.inkPrimary,
                    maxLines = 1,
                )
                PnlBadge(bps = matchedSnapshot.changeBps)
            }

            Spacer(modifier = Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CompactMetricCell(
                    label = if (isZh) "今开" else "Open",
                    value = formatOptionalPrice(matchedSnapshot.openScaled, effectiveMarket),
                    modifier = Modifier.weight(1f),
                )
                CompactMetricCell(
                    label = if (isZh) "最高" else "High",
                    value = formatOptionalPrice(matchedSnapshot.highScaled, effectiveMarket),
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(modifier = Modifier.height(6.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CompactMetricCell(
                    label = if (isZh) "昨收" else "Prev Close",
                    value = formatOptionalPrice(matchedSnapshot.prevCloseScaled, effectiveMarket),
                    modifier = Modifier.weight(1f),
                )
                CompactMetricCell(
                    label = if (isZh) "最低" else "Low",
                    value = formatOptionalPrice(matchedSnapshot.lowScaled, effectiveMarket),
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(modifier = Modifier.height(6.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val range52 = if (matchedSnapshot.week52LowScaled != null && matchedSnapshot.week52HighScaled != null) {
                    "${formatChartAxisPrice(matchedSnapshot.week52LowScaled, effectiveMarket)} ~ ${formatChartAxisPrice(matchedSnapshot.week52HighScaled, effectiveMarket)}"
                } else {
                    "—"
                }
                CompactMetricCell(
                    label = if (isZh) "区间高低" else "Period Range",
                    value = range52,
                    modifier = Modifier.weight(1.4f),
                )
                CompactMetricCell(
                    label = if (isZh) "成交量" else "Volume",
                    value = formatCompactVolume(matchedSnapshot.volume, isZh),
                    modifier = Modifier.weight(1f),
                )
            }
        } else if (!isLoading) {
            Text(
                text = errorMessage ?: if (isZh) {
                    "暂未获取实时行情或 K 线数据，请检查网络后点击刷新重试。"
                } else {
                    "No live quote or K-line data available yet. Check network and tap refresh."
                },
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
        }

        // Timeframe Selector
        Spacer(modifier = Modifier.height(12.dp))
        val availableIntervals = if (isOtcFund) {
            listOf(PublicChartInterval.D1, PublicChartInterval.W1, PublicChartInterval.MO1)
        } else {
            PublicChartInterval.entries
        }
        SegmentedPillBar(
            items = availableIntervals,
            selectedItem = if (interval in availableIntervals) interval else PublicChartInterval.D1,
            onSelect = onSelectInterval,
            labelProvider = { if (isZh) it.labelZh else it.labelEn },
        )

        val bars = matchedSnapshot?.bars.orEmpty()
        if (bars.size >= 2) {
            // Compute ALL technical indicators over FULL bar history BEFORE slicing visible window!
            val indicators = remember(bars) { TechnicalIndicatorEngine.compute(bars) }

            // Lookback Window Pills (`30日 | 60日 | 200日 | 250日 | 全部`)
            Spacer(modifier = Modifier.height(8.dp))
            SegmentedPillBar(
                items = KlineLookbackWindow.entries,
                selectedItem = lookback,
                onSelect = { next ->
                    lookback = next
                    customZoomCount = 0
                    panOffsetFromEnd = 0
                },
                labelProvider = { if (isZh) it.labelZh else it.labelEn },
                modifier = Modifier.testTag("pills_kline_lookback"),
            )

            // Style + Overlay Toggles (`K线/走势` + `MA` + `BOLL`)
            if (!isOtcFund) {
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SegmentedPillBar(
                        items = PublicChartStyle.entries,
                        selectedItem = chartStyle,
                        onSelect = { chartStyle = it },
                        labelProvider = { st ->
                            when (st) {
                                PublicChartStyle.CANDLES -> if (isZh) "K线" else "Candles"
                                PublicChartStyle.LINE -> if (isZh) "走势" else "Line"
                            }
                        },
                        fillMaxWidth = false,
                    )
                    Spacer(modifier = Modifier.weight(1f))
                    IndicatorToggleChip(
                        label = if (showMaOverlay) "✓ MA" else "MA",
                        selected = showMaOverlay,
                        accentColor = colors.accent,
                        softColor = colors.accentSoft,
                        onClick = { showMaOverlay = !showMaOverlay },
                        modifier = Modifier.testTag("toggle_kline_ma"),
                    )
                    IndicatorToggleChip(
                        label = if (showBollOverlay) "✓ BOLL" else "BOLL",
                        selected = showBollOverlay,
                        accentColor = colors.sageAccent,
                        softColor = colors.statusOkSoft,
                        onClick = { showBollOverlay = !showBollOverlay },
                        modifier = Modifier.testTag("toggle_kline_boll"),
                    )
                }

                // Configurable MA period chips (`MA5 / MA10 / MA20 / MA30 / MA60 / MA200 / MA250`)
                if (showMaOverlay) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TechnicalIndicatorEngine.SUPPORTED_MA_PERIODS.forEach { period ->
                            val on = period in enabledMaPeriods
                            val lineCol = maColorForPeriod(period, colors.accent, colors.sageAccent)
                            IndicatorToggleChip(
                                label = if (on) "✓ MA$period" else "MA$period",
                                selected = on,
                                accentColor = lineCol,
                                softColor = lineCol.copy(alpha = 0.16f),
                                onClick = { toggleMaPeriod(period) },
                                modifier = Modifier.testTag("toggle_kline_ma$period"),
                            )
                        }
                    }
                }
            }

            // Compute visible slice from lookback + zoom + pan offset
            val desiredCount = when {
                customZoomCount > 0 -> customZoomCount
                lookback.barCount != null -> lookback.barCount!!
                else -> bars.size
            }.coerceIn(min(20, bars.size), bars.size)
            val maxPanOffset = (bars.size - desiredCount).coerceAtLeast(0)
            val safePanOffset = panOffsetFromEnd.coerceIn(0, maxPanOffset)
            val endExclusive = (bars.size - safePanOffset).coerceIn(desiredCount, bars.size)
            val startIndex = (endExclusive - desiredCount).coerceAtLeast(0)
            val displayBars = remember(bars, startIndex, endExclusive) {
                bars.subList(startIndex, endExclusive)
            }

            val activeOrigIdx = (selectedBarIndex ?: (endExclusive - 1)).coerceIn(startIndex, endExclusive - 1)
            val activeBar = bars[activeOrigIdx]

            // Crosshair Live Readout Strip (OHLC + active MA / BOLL + active Sub-Chart values!)
            Spacer(modifier = Modifier.height(8.dp))
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = colors.elevated,
                border = BorderStroke(1.dp, colors.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${activeBar.dateLabel} (${displayBars.size}/${bars.size})",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        if (isOtcFund) {
                            Text(
                                text = "${if (isZh) "净值" else "NAV"} ${formatChartAxisPrice(activeBar.close, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.accent,
                            )
                        } else {
                            Text(
                                text = formatSubChartReadout(subChartMode, activeOrigIdx, activeBar, indicators, isZh),
                                style = GildstepType.tabularLabel,
                                color = colors.accent,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    if (!isOtcFund) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(
                                text = "${if (isZh) "开" else "O"} ${formatChartAxisPrice(activeBar.open, effectiveMarket)}  ${if (isZh) "高" else "H"} ${formatChartAxisPrice(activeBar.high, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                            Text(
                                text = "${if (isZh) "收" else "C"} ${formatChartAxisPrice(activeBar.close, effectiveMarket)}  ${if (isZh) "低" else "L"} ${formatChartAxisPrice(activeBar.low, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkPrimary,
                            )
                        }

                        // Active MA / BOLL values row
                        val overlayItems = buildList<Pair<String, Color>> {
                            if (showMaOverlay) {
                                enabledMaPeriods.sorted().forEach { p ->
                                    val v = indicators.maForPeriod(p).getOrNull(activeOrigIdx)
                                    if (v != null) {
                                        add(
                                            "MA$p ${formatDoublePrice(v, effectiveMarket)}" to
                                                maColorForPeriod(p, colors.accent, colors.sageAccent),
                                        )
                                    }
                                }
                            }
                            if (showBollOverlay) {
                                val up = indicators.bollUpper.getOrNull(activeOrigIdx)
                                val mid = indicators.bollMiddle.getOrNull(activeOrigIdx)
                                val low = indicators.bollLower.getOrNull(activeOrigIdx)
                                if (up != null && mid != null && low != null) {
                                    add("UP ${formatDoublePrice(up, effectiveMarket)}" to BOLL_UPPER_COLOR)
                                    add("MID ${formatDoublePrice(mid, effectiveMarket)}" to BOLL_MID_COLOR)
                                    add("DN ${formatDoublePrice(low, effectiveMarket)}" to BOLL_LOWER_COLOR)
                                }
                            }
                        }
                        if (overlayItems.isNotEmpty()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                overlayItems.forEach { (txt, col) ->
                                    Text(text = txt, style = GildstepType.tabularLabel, color = col)
                                }
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            // Main + Sub-Chart Interactive Canvas
            val visibleLow = computeVisibleMinPrice(displayBars, indicators, startIndex, showMaOverlay, enabledMaPeriods, showBollOverlay)
            val visibleHigh = computeVisibleMaxPrice(displayBars, indicators, startIndex, showMaOverlay, enabledMaPeriods, showBollOverlay)

            Box(modifier = Modifier.fillMaxWidth()) {
                InteractiveProKlineCanvas(
                    allBars = bars,
                    startIndex = startIndex,
                    endExclusive = endExclusive,
                    indicators = indicators,
                    style = if (isOtcFund) PublicChartStyle.LINE else chartStyle,
                    showMaOverlay = !isOtcFund && showMaOverlay,
                    enabledMaPeriods = enabledMaPeriods,
                    showBollOverlay = !isOtcFund && showBollOverlay,
                    subChartMode = if (isOtcFund) KlineSubChartMode.VOL else subChartMode,
                    dragMode = dragMode,
                    selectedOrigIndex = selectedBarIndex,
                    onSelectOrigIndex = { selectedBarIndex = it },
                    onPanBarsDelta = { deltaBars ->
                        panOffsetFromEnd = (panOffsetFromEnd + deltaBars).coerceIn(0, maxPanOffset)
                    },
                    onPinchZoom = { zoomFactor ->
                        val nextCount = (desiredCount / zoomFactor).roundToInt().coerceIn(min(20, bars.size), bars.size)
                        customZoomCount = nextCount
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(if (isOtcFund) 210.dp else 264.dp)
                        .testTag("canvas_public_kline"),
                )
                Column(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(start = 4.dp, top = 2.dp),
                ) {
                    Text(
                        text = formatDoublePrice(visibleHigh, effectiveMarket),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(start = 4.dp, bottom = if (isOtcFund) 46.dp else 82.dp),
                ) {
                    Text(
                        text = formatDoublePrice(visibleLow, effectiveMarket),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
            }

            // Sub-Chart Switcher (`VOL | MACD | RSI | KDJ` — full-width 4 equal columns, zero clipping!)
            if (!isOtcFund) {
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isZh) "副图指标 · ${subChartMode.paramLabel}" else "Sub-Chart · ${subChartMode.paramLabel}",
                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkSecondary,
                    )
                    Text(
                        text = formatSubChartReadout(subChartMode, activeOrigIdx, activeBar, indicators, isZh),
                        style = GildstepType.tabularLabel,
                        color = colors.accent,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(modifier = Modifier.height(4.dp))
                SegmentedPillBar(
                    items = KlineSubChartMode.entries,
                    selectedItem = subChartMode,
                    onSelect = { subChartMode = it },
                    labelProvider = { it.label },
                    itemTestTag = { it.pillTestTag },
                    fillMaxWidth = true,
                    equalWidth = true,
                    modifier = Modifier.testTag("pills_kline_subchart"),
                )
            }

            // Date range footer + Pan controls when zoomed in
            Spacer(modifier = Modifier.height(6.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = displayBars.first().dateLabel,
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
                if (maxPanOffset > 0) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        IconButton(
                            onClick = { panOffsetFromEnd = (panOffsetFromEnd + (desiredCount / 3).coerceAtLeast(5)).coerceAtMost(maxPanOffset) },
                            enabled = safePanOffset < maxPanOffset,
                            modifier = Modifier.size(32.dp),
                        ) {
                            Icon(Icons.Rounded.ChevronLeft, contentDescription = if (isZh) "更早" else "Earlier", tint = colors.accent, modifier = Modifier.size(18.dp))
                        }
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = if (dragMode == KlineDragMode.PAN) colors.accentSoft else colors.elevated,
                            border = BorderStroke(1.dp, if (dragMode == KlineDragMode.PAN) colors.accentBorder else colors.border),
                            modifier = Modifier.clickable {
                                dragMode = if (dragMode == KlineDragMode.CROSSHAIR) KlineDragMode.PAN else KlineDragMode.CROSSHAIR
                            },
                        ) {
                            Text(
                                text = if (isZh) dragMode.labelZh else dragMode.labelEn,
                                style = MaterialTheme.typography.labelSmall,
                                color = if (dragMode == KlineDragMode.PAN) colors.accent else colors.inkSecondary,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                        IconButton(
                            onClick = { panOffsetFromEnd = (panOffsetFromEnd - (desiredCount / 3).coerceAtLeast(5)).coerceAtLeast(0) },
                            enabled = safePanOffset > 0,
                            modifier = Modifier.size(32.dp),
                        ) {
                            Icon(Icons.Rounded.ChevronRight, contentDescription = if (isZh) "更近" else "Later", tint = colors.accent, modifier = Modifier.size(18.dp))
                        }
                    }
                } else {
                    Text(
                        text = if (isZh) "点击或左右滑动查看十字线" else "Tap or drag to inspect",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                }
                Text(
                    text = displayBars.last().dateLabel,
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
            }
        }
    }
}

@Composable
private fun IndicatorToggleChip(
    label: String,
    selected: Boolean,
    accentColor: Color,
    softColor: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (selected) softColor else colors.elevated,
        border = BorderStroke(1.dp, if (selected) accentColor.copy(alpha = 0.65f) else colors.border),
        modifier = modifier
            .heightIn(min = 34.dp)
            .clickable(onClick = onClick),
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp)) {
            Text(
                text = label,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = if (selected) accentColor else colors.inkMuted,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun InteractiveProKlineCanvas(
    allBars: List<PublicKlineBar>,
    startIndex: Int,
    endExclusive: Int,
    indicators: TechnicalIndicatorSeries,
    style: PublicChartStyle,
    showMaOverlay: Boolean,
    enabledMaPeriods: Set<Int>,
    showBollOverlay: Boolean,
    subChartMode: KlineSubChartMode,
    dragMode: KlineDragMode,
    selectedOrigIndex: Int?,
    onSelectOrigIndex: (Int?) -> Unit,
    onPanBarsDelta: (Int) -> Unit,
    onPinchZoom: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val displayBars = remember(allBars, startIndex, endExclusive) {
        allBars.subList(startIndex, endExclusive)
    }
    val scale = MoneyMath.PRICE_SCALE.toDouble()

    Canvas(
        modifier = modifier
            .pointerInput(displayBars.size, startIndex) {
                detectTapGestures { offset ->
                    if (displayBars.isEmpty() || size.width <= 0) return@detectTapGestures
                    val frac = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                    val localIdx = (frac * (displayBars.size - 1)).roundToInt().coerceIn(0, displayBars.lastIndex)
                    onSelectOrigIndex(startIndex + localIdx)
                }
            }
            .pointerInput(displayBars.size, startIndex, dragMode) {
                detectHorizontalDragGestures(
                    onHorizontalDrag = { change, dragAmount ->
                        if (displayBars.isEmpty() || size.width <= 0) return@detectHorizontalDragGestures
                        if (dragMode == KlineDragMode.PAN) {
                            val pxPerBar = (size.width.toFloat() / displayBars.size.toFloat()).coerceAtLeast(3f)
                            val deltaBars = (dragAmount / pxPerBar).roundToInt()
                            if (deltaBars != 0) onPanBarsDelta(deltaBars)
                        } else {
                            val frac = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                            val localIdx = (frac * (displayBars.size - 1)).roundToInt().coerceIn(0, displayBars.lastIndex)
                            onSelectOrigIndex(startIndex + localIdx)
                        }
                    },
                )
            }
            .pointerInput(displayBars.size) {
                detectTransformGestures { _, _, zoom, _ ->
                    if (abs(zoom - 1f) > 0.04f) {
                        onPinchZoom(zoom)
                    }
                }
            },
    ) {
        if (displayBars.size < 2) return@Canvas
        val w = size.width
        val h = size.height
        val topPad = 14f
        val subRatio = 0.28f
        val gapBetweenPanels = 12f
        val priceBottom = h * (1f - subRatio) - gapBetweenPanels
        val priceHeight = (priceBottom - topPad).coerceAtLeast(1f)
        val subTop = h * (1f - subRatio)
        val subBottom = h - 4f
        val subHeight = (subBottom - subTop).coerceAtLeast(1f)

        val minP = computeVisibleMinPrice(displayBars, indicators, startIndex, showMaOverlay, enabledMaPeriods, showBollOverlay)
        val maxP = computeVisibleMaxPrice(displayBars, indicators, startIndex, showMaOverlay, enabledMaPeriods, showBollOverlay)
        val span = (maxP - minP).coerceAtLeast(1e-6)

        fun xFor(localIdx: Int): Float =
            if (displayBars.size == 1) w / 2f else (localIdx.toFloat() + 0.5f) * (w / displayBars.size.toFloat())

        fun yForPriceDouble(price: Double): Float {
            val norm = ((price - minP) / span).toFloat().coerceIn(0f, 1f)
            return topPad + priceHeight * (1f - norm)
        }

        fun yForPriceScaled(priceScaled: Long): Float = yForPriceDouble(priceScaled.toDouble() / scale)

        // Subtle horizontal gridlines
        val dashEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)
        for (step in 0..3) {
            val gy = topPad + priceHeight * (step / 3f)
            drawLine(
                color = colors.border.copy(alpha = 0.65f),
                start = Offset(0f, gy),
                end = Offset(w, gy),
                strokeWidth = 1f,
                pathEffect = dashEffect,
            )
        }
        drawLine(
            color = colors.border,
            start = Offset(0f, subTop - 5f),
            end = Offset(w, subTop - 5f),
            strokeWidth = 1f,
        )

        val stepWidth = w / displayBars.size.toFloat()
        val candleWidth = (stepWidth * 0.64f).coerceIn(1.5f, 13f)

        // BOLL(20, 2) semi-transparent channel behind candles
        if (showBollOverlay) {
            drawBollingerChannel(
                upper = indicators.bollUpper,
                middle = indicators.bollMiddle,
                lower = indicators.bollLower,
                startIndex = startIndex,
                count = displayBars.size,
                xFor = ::xFor,
                yFor = ::yForPriceDouble,
            )
        }

        // Main Price Series (Candles or Line)
        when (style) {
            PublicChartStyle.CANDLES -> {
                displayBars.forEachIndexed { idx, bar ->
                    val cx = xFor(idx)
                    val isUp = bar.close >= bar.open
                    val barColor = if (isUp) colors.pnlUp else colors.pnlDown
                    val yHigh = yForPriceScaled(bar.high)
                    val yLow = yForPriceScaled(bar.low)
                    val yOpen = yForPriceScaled(bar.open)
                    val yClose = yForPriceScaled(bar.close)

                    drawLine(
                        color = barColor,
                        start = Offset(cx, yHigh),
                        end = Offset(cx, yLow),
                        strokeWidth = if (displayBars.size > 160) 1.1f else 1.6f,
                        cap = StrokeCap.Round,
                    )
                    val bodyTop = minOf(yOpen, yClose)
                    val bodyHeight = abs(yClose - yOpen).coerceAtLeast(1.8f)
                    drawRect(
                        color = barColor,
                        topLeft = Offset(cx - candleWidth / 2f, bodyTop),
                        size = Size(candleWidth, bodyHeight),
                    )
                }
            }

            PublicChartStyle.LINE -> {
                val linePath = Path()
                val fillPath = Path()
                displayBars.forEachIndexed { idx, bar ->
                    val cx = xFor(idx)
                    val cy = yForPriceScaled(bar.close)
                    if (idx == 0) {
                        linePath.moveTo(cx, cy)
                        fillPath.moveTo(cx, priceBottom)
                        fillPath.lineTo(cx, cy)
                    } else {
                        linePath.lineTo(cx, cy)
                        fillPath.lineTo(cx, cy)
                    }
                }
                fillPath.lineTo(xFor(displayBars.lastIndex), priceBottom)
                fillPath.close()

                drawPath(
                    path = fillPath,
                    brush = Brush.verticalGradient(
                        colors = listOf(colors.chartFillTop, Color.Transparent),
                        startY = topPad,
                        endY = priceBottom,
                    ),
                )
                drawPath(
                    path = linePath,
                    color = colors.chartPrimary,
                    style = Stroke(width = 2.6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
        }

        // Configurable MA Overlays (MA5, MA10, MA20, MA30, MA60, MA200, MA250)
        if (showMaOverlay) {
            enabledMaPeriods.sorted().forEach { period ->
                drawDoubleIndicatorLine(
                    values = indicators.maForPeriod(period),
                    startIndex = startIndex,
                    count = displayBars.size,
                    color = maColorForPeriod(period, colors.accent, colors.sageAccent),
                    strokeWidth = 1.8f,
                    xFor = ::xFor,
                    yFor = ::yForPriceDouble,
                )
            }
        }

        // Dedicated Sub-Chart Panel (`VOL | MACD | RSI | KDJ`)
        when (subChartMode) {
            KlineSubChartMode.VOL -> {
                val maxVol = displayBars.maxOf { it.volume }.coerceAtLeast(1L).toFloat()
                displayBars.forEachIndexed { idx, bar ->
                    if (bar.volume > 0L) {
                        val barColor = if (bar.close >= bar.open) colors.pnlUp else colors.pnlDown
                        val vh = (bar.volume.toFloat() / maxVol) * subHeight
                        val cx = xFor(idx)
                        drawRect(
                            color = barColor.copy(alpha = 0.48f),
                            topLeft = Offset(cx - candleWidth / 2f, subBottom - vh),
                            size = Size(candleWidth, vh.coerceAtLeast(1.5f)),
                        )
                    }
                }
            }

            KlineSubChartMode.MACD -> {
                val visVals = buildList {
                    for (local in displayBars.indices) {
                        val orig = startIndex + local
                        indicators.macdDif.getOrNull(orig)?.let(::add)
                        indicators.macdDea.getOrNull(orig)?.let(::add)
                        indicators.macdHist.getOrNull(orig)?.let(::add)
                    }
                }
                val maxAbs = (visVals.maxOfOrNull { abs(it) } ?: 1.0).coerceAtLeast(1e-6)
                fun yForMacd(v: Double): Float {
                    val norm = ((v + maxAbs) / (2.0 * maxAbs)).toFloat().coerceIn(0f, 1f)
                    return subTop + subHeight * (1f - norm)
                }
                val zeroY = yForMacd(0.0)
                drawLine(colors.border.copy(alpha = 0.8f), Offset(0f, zeroY), Offset(w, zeroY), strokeWidth = 1f, pathEffect = dashEffect)
                for (local in displayBars.indices) {
                    val hist = indicators.macdHist.getOrNull(startIndex + local) ?: continue
                    val cx = xFor(local)
                    val hy = yForMacd(hist)
                    val col = if (hist >= 0.0) colors.pnlUp.copy(alpha = 0.65f) else colors.pnlDown.copy(alpha = 0.65f)
                    val topY = minOf(zeroY, hy)
                    val barH = abs(hy - zeroY).coerceAtLeast(1.2f)
                    drawRect(col, Offset(cx - candleWidth / 2f, topY), Size(candleWidth, barH))
                }
                drawDoubleIndicatorLine(indicators.macdDif, startIndex, displayBars.size, colors.accent, 1.8f, ::xFor, ::yForMacd)
                drawDoubleIndicatorLine(indicators.macdDea, startIndex, displayBars.size, Color(0xFF64B5F6), 1.8f, ::xFor, ::yForMacd)
            }

            KlineSubChartMode.RSI -> {
                fun yForRsi(v: Double): Float {
                    val norm = (v / 100.0).toFloat().coerceIn(0f, 1f)
                    return subTop + subHeight * (1f - norm)
                }
                val y70 = yForRsi(70.0)
                val y30 = yForRsi(30.0)
                drawLine(colors.statusWarn.copy(alpha = 0.45f), Offset(0f, y70), Offset(w, y70), strokeWidth = 1f, pathEffect = dashEffect)
                drawLine(colors.sageAccent.copy(alpha = 0.45f), Offset(0f, y30), Offset(w, y30), strokeWidth = 1f, pathEffect = dashEffect)
                drawDoubleIndicatorLine(indicators.rsi14, startIndex, displayBars.size, colors.accent, 2f, ::xFor, ::yForRsi)
            }

            KlineSubChartMode.KDJ -> {
                val visVals = buildList {
                    for (local in displayBars.indices) {
                        val orig = startIndex + local
                        indicators.kdjK.getOrNull(orig)?.let(::add)
                        indicators.kdjD.getOrNull(orig)?.let(::add)
                        indicators.kdjJ.getOrNull(orig)?.let(::add)
                    }
                }
                val lo = min(0.0, visVals.minOrNull() ?: 0.0)
                val hi = max(100.0, visVals.maxOrNull() ?: 100.0)
                val kSpan = (hi - lo).coerceAtLeast(1.0)
                fun yForKdj(v: Double): Float {
                    val norm = ((v - lo) / kSpan).toFloat().coerceIn(0f, 1f)
                    return subTop + subHeight * (1f - norm)
                }
                drawLine(colors.statusWarn.copy(alpha = 0.4f), Offset(0f, yForKdj(80.0)), Offset(w, yForKdj(80.0)), strokeWidth = 1f, pathEffect = dashEffect)
                drawLine(colors.sageAccent.copy(alpha = 0.4f), Offset(0f, yForKdj(20.0)), Offset(w, yForKdj(20.0)), strokeWidth = 1f, pathEffect = dashEffect)
                drawDoubleIndicatorLine(indicators.kdjK, startIndex, displayBars.size, colors.accent, 1.7f, ::xFor, ::yForKdj)
                drawDoubleIndicatorLine(indicators.kdjD, startIndex, displayBars.size, Color(0xFF64B5F6), 1.7f, ::xFor, ::yForKdj)
                drawDoubleIndicatorLine(indicators.kdjJ, startIndex, displayBars.size, Color(0xFFBA87E8), 1.7f, ::xFor, ::yForKdj)
            }
        }

        // Synchronized Crosshair Line across Main + Sub-Chart!
        val localSelected = selectedOrigIndex?.let { it - startIndex }
            ?.takeIf { it in displayBars.indices }
        if (localSelected != null) {
            val bar = displayBars[localSelected]
            val cx = xFor(localSelected)
            val cy = yForPriceScaled(bar.close)
            drawLine(
                color = colors.accent.copy(alpha = 0.85f),
                start = Offset(cx, topPad),
                end = Offset(cx, subBottom),
                strokeWidth = 1.5f,
                pathEffect = dashEffect,
            )
            drawCircle(color = colors.card, radius = 6.5f, center = Offset(cx, cy))
            drawCircle(color = colors.accent, radius = 4.2f, center = Offset(cx, cy))
        }
    }
}

private val BOLL_UPPER_COLOR = Color(0xFFE8A45E)
private val BOLL_MID_COLOR = Color(0xFF7FA6C9)
private val BOLL_LOWER_COLOR = Color(0xFF75B89A)

private fun maColorForPeriod(period: Int, accent: Color, sage: Color): Color = when (period) {
    5 -> accent
    10 -> Color(0xFF64B5F6)
    20 -> sage
    30 -> Color(0xFFE8A45E)
    60 -> Color(0xFFBA87E8)
    200 -> Color(0xFFE57373)
    250 -> Color(0xFF4DB6AC)
    else -> accent
}

private fun DrawScope.drawBollingerChannel(
    upper: List<Double?>,
    middle: List<Double?>,
    lower: List<Double?>,
    startIndex: Int,
    count: Int,
    xFor: (Int) -> Float,
    yFor: (Double) -> Float,
) {
    val validIndices = (0 until count).filter { local ->
        val orig = startIndex + local
        upper.getOrNull(orig) != null && lower.getOrNull(orig) != null
    }
    if (validIndices.size >= 2) {
        val fillPath = Path()
        validIndices.forEachIndexed { idx, local ->
            val orig = startIndex + local
            val x = xFor(local)
            val y = yFor(upper[orig]!!)
            if (idx == 0) fillPath.moveTo(x, y) else fillPath.lineTo(x, y)
        }
        for (idx in validIndices.lastIndex downTo 0) {
            val local = validIndices[idx]
            val orig = startIndex + local
            fillPath.lineTo(xFor(local), yFor(lower[orig]!!))
        }
        fillPath.close()
        drawPath(path = fillPath, color = BOLL_MID_COLOR.copy(alpha = 0.12f))
    }
    drawDoubleIndicatorLine(upper, startIndex, count, BOLL_UPPER_COLOR, 1.5f, xFor, yFor)
    drawDoubleIndicatorLine(middle, startIndex, count, BOLL_MID_COLOR, 1.4f, xFor, yFor)
    drawDoubleIndicatorLine(lower, startIndex, count, BOLL_LOWER_COLOR, 1.5f, xFor, yFor)
}

private fun DrawScope.drawDoubleIndicatorLine(
    values: List<Double?>,
    startIndex: Int,
    count: Int,
    color: Color,
    strokeWidth: Float,
    xFor: (Int) -> Float,
    yFor: (Double) -> Float,
) {
    val path = Path()
    var started = false
    for (local in 0 until count) {
        val v = values.getOrNull(startIndex + local)
        if (v != null && v.isFinite()) {
            val x = xFor(local)
            val y = yFor(v)
            if (!started) {
                path.moveTo(x, y)
                started = true
            } else {
                path.lineTo(x, y)
            }
        }
    }
    if (started) {
        drawPath(
            path = path,
            color = color.copy(alpha = 0.88f),
            style = Stroke(width = strokeWidth, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

private fun computeVisibleMinPrice(
    displayBars: List<PublicKlineBar>,
    indicators: TechnicalIndicatorSeries,
    startIndex: Int,
    showMa: Boolean,
    enabledMaPeriods: Set<Int>,
    showBoll: Boolean,
): Double {
    val scale = MoneyMath.PRICE_SCALE.toDouble()
    var lo = displayBars.minOf { it.low }.toDouble() / scale
    if (showBoll) {
        for (i in displayBars.indices) {
            indicators.bollLower.getOrNull(startIndex + i)?.let { if (it < lo) lo = it }
        }
    }
    if (showMa) {
        for (p in enabledMaPeriods) {
            val s = indicators.maForPeriod(p)
            for (i in displayBars.indices) {
                s.getOrNull(startIndex + i)?.let { if (it < lo) lo = it }
            }
        }
    }
    return lo
}

private fun computeVisibleMaxPrice(
    displayBars: List<PublicKlineBar>,
    indicators: TechnicalIndicatorSeries,
    startIndex: Int,
    showMa: Boolean,
    enabledMaPeriods: Set<Int>,
    showBoll: Boolean,
): Double {
    val scale = MoneyMath.PRICE_SCALE.toDouble()
    var hi = displayBars.maxOf { it.high }.toDouble() / scale
    if (showBoll) {
        for (i in displayBars.indices) {
            indicators.bollUpper.getOrNull(startIndex + i)?.let { if (it > hi) hi = it }
        }
    }
    if (showMa) {
        for (p in enabledMaPeriods) {
            val s = indicators.maForPeriod(p)
            for (i in displayBars.indices) {
                s.getOrNull(startIndex + i)?.let { if (it > hi) hi = it }
            }
        }
    }
    return hi
}

private fun formatSubChartReadout(
    mode: KlineSubChartMode,
    origIdx: Int,
    bar: PublicKlineBar,
    ind: TechnicalIndicatorSeries,
    isZh: Boolean,
): String = when (mode) {
    KlineSubChartMode.VOL -> "${if (isZh) "量" else "VOL"} ${formatCompactVolume(bar.volume, isZh)}"
    KlineSubChartMode.MACD -> {
        val dif = ind.macdDif.getOrNull(origIdx)
        val dea = ind.macdDea.getOrNull(origIdx)
        val hist = ind.macdHist.getOrNull(origIdx)
        if (dif != null && dea != null && hist != null) {
            String.format(Locale.US, "DIF %.2f  DEA %.2f  M %.2f", dif, dea, hist)
        } else {
            "MACD —"
        }
    }
    KlineSubChartMode.RSI -> {
        val rsi = ind.rsi14.getOrNull(origIdx)
        rsi?.let { String.format(Locale.US, "RSI(14) %.1f", it) } ?: "RSI(14) —"
    }
    KlineSubChartMode.KDJ -> {
        val k = ind.kdjK.getOrNull(origIdx)
        val d = ind.kdjD.getOrNull(origIdx)
        val j = ind.kdjJ.getOrNull(origIdx)
        if (k != null && d != null && j != null) {
            String.format(Locale.US, "K %.1f  D %.1f  J %.1f", k, d, j)
        } else {
            "KDJ —"
        }
    }
}

@Composable
private fun CompactMetricCell(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = value,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private fun formatPublicChartHeroPrice(priceScaled: Long, currency: String, market: String): String {
    val num = formatChartAxisPrice(priceScaled, market)
    val sym = MoneyMath.currencySymbol(currency)
    return "$sym$num"
}

private fun formatOptionalPrice(priceScaled: Long?, market: String): String =
    if (priceScaled == null || priceScaled <= 0L) "--" else formatChartAxisPrice(priceScaled, market)

private fun formatDoublePrice(value: Double, market: String): String {
    val scaled = (value * MoneyMath.PRICE_SCALE.toDouble()).roundToLong()
    return formatChartAxisPrice(scaled, market)
}

private fun formatChartAxisPrice(priceScaled: Long, market: String): String {
    val bd = BigDecimal.valueOf(priceScaled, MoneyMath.PRICE_DECIMALS)
    val decimals = when {
        market.equals("CN_OTC_FUND", ignoreCase = true) -> 4
        priceScaled < 10_000_000L && bd.stripTrailingZeros().scale() > 2 -> 4
        else -> 2
    }
    return bd.setScale(decimals, RoundingMode.HALF_EVEN).toPlainString()
}

private fun formatCompactVolume(volume: Long?, isZh: Boolean): String {
    if (volume == null || volume <= 0L) return "--"
    return if (isZh) {
        when {
            volume >= 100_000_000L -> String.format(Locale.US, "%.2f亿", volume / 100_000_000.0)
            volume >= 10_000L -> String.format(Locale.US, "%.1f万", volume / 10_000.0)
            else -> volume.toString()
        }
    } else {
        when {
            volume >= 1_000_000_000L -> String.format(Locale.US, "%.2fB", volume / 1_000_000_000.0)
            volume >= 1_000_000L -> String.format(Locale.US, "%.2fM", volume / 1_000_000.0)
            volume >= 1_000L -> String.format(Locale.US, "%.1fK", volume / 1_000.0)
            else -> volume.toString()
        }
    }
}
