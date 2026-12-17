package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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
import kotlin.math.roundToInt

private enum class PublicChartStyle {
    CANDLES,
    LINE,
}

/**
 * Reusable free public-source live quote & multi-timeframe K-line card (Round 3 Task 2).
 *
 * Works completely outside Broker Connect across Market Hub (`行情·K线`) and `AssetDetailScreen`:
 * - Explicit source badge (`公网免费源 · 东方财富` / `公网免费源 · Yahoo` / `嘉信官方`)
 * - Hero price + `PnlBadge` + 2×3 intraday/52W metrics grid
 * - 6 timeframe pills (`5分/15分/30分/日K/周K/月K`) + `K线`/`走势` toggle
 * - Interactive Compose Canvas candlesticks + MA5/MA20 + volume histogram + tap/drag crosshair readout
 * - Optional 1-tap `记一笔` callback prefilling symbol, market, currency, and live price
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
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    // Round 6 H-03 (R6-19): Strictly match snapshot to active symbol so stale prices never carry over!
    val matchedSnapshot = snapshot?.takeIf { it.symbol.equals(symbol, ignoreCase = true) }
    val effectiveMarket = matchedSnapshot?.market ?: market
    val effectiveCurrency = matchedSnapshot?.currency ?: currency
    val isOtcFund = effectiveMarket.equals("CN_OTC_FUND", ignoreCase = true)

    var chartStyle by rememberSaveable(symbol, isOtcFund) {
        mutableStateOf(if (isOtcFund) PublicChartStyle.LINE else PublicChartStyle.CANDLES)
    }
    // Round 6 Batch 3: Independent clickable MA5 & MA20 toggles (both can be OFF, persisted across config changes!)
    var showMa5 by rememberSaveable { mutableStateOf(true) }
    var showMa20 by rememberSaveable { mutableStateOf(true) }
    var selectedBarIndex by remember(matchedSnapshot?.symbol, matchedSnapshot?.interval, matchedSnapshot?.bars?.size) {
        mutableStateOf<Int?>(null)
    }

    LaunchedEffect(matchedSnapshot?.symbol, matchedSnapshot?.interval) {
        selectedBarIndex = null
    }

    val effectiveName = (matchedSnapshot?.displayName?.takeIf { it.isNotBlank() }
        ?: displayName.takeIf { it.isNotBlank() }
        ?: symbol)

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
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = "$symbol · ${io.github.suirinx.gildstep.ui.localizedMarketLabel(effectiveMarket, isZh)} · $effectiveCurrency",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                val badgeText = matchedSnapshot?.sourceBadge(isZh) ?: if (isZh) "公网免费源" else "Public Feed"
                val isOfficial = matchedSnapshot?.isOfficialBroker == true
                StatusPill(
                    text = badgeText,
                    color = if (isOfficial) colors.sageAccent else colors.accent,
                    backgroundColor = if (isOfficial) colors.statusOkSoft else colors.accentSoft,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                if (onQuickRecord != null) {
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

        // Hero Price + Daily Change Badge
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

            // Round 6 Batch 3: Clean 2-row 4-cell OHLC grid + dedicated full-width Range & Volume row (ZERO truncation!)
            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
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
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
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
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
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

        // Timeframe Selector + Chart Style Toggle + Independent Clickable MA5 / MA20 Pills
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

        if (!isOtcFund) {
            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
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
                // Independent clickable MA5 / MA20 toggle pills!
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = if (showMa5) colors.accentSoft else colors.elevated,
                    border = BorderStroke(1.dp, if (showMa5) colors.accentBorder else colors.border),
                    modifier = Modifier
                        .heightIn(min = 36.dp)
                        .testTag("toggle_kline_ma5")
                        .clickable { showMa5 = !showMa5 },
                ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                        Text(
                            text = if (showMa5) "✓ MA5" else "MA5",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = if (showMa5) colors.accent else colors.inkMuted,
                        )
                    }
                }
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = if (showMa20) colors.statusOkSoft else colors.elevated,
                    border = BorderStroke(1.dp, if (showMa20) colors.sageAccent.copy(alpha = 0.55f) else colors.border),
                    modifier = Modifier
                        .heightIn(min = 36.dp)
                        .testTag("toggle_kline_ma20")
                        .clickable { showMa20 = !showMa20 },
                ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                        Text(
                            text = if (showMa20) "✓ MA20" else "MA20",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = if (showMa20) colors.sageAccent else colors.inkMuted,
                        )
                    }
                }
            }
        }

        // Interactive K-Line / Line Chart Canvas + Clean 2-Row OHLC + MA5/MA20 Crosshair Readout
        val bars = matchedSnapshot?.bars.orEmpty()
        if (bars.size >= 2) {
            val displayBars = remember(bars) { if (bars.size > 90) bars.takeLast(90) else bars }
            val offsetInOriginal = bars.size - displayBars.size
            // Compute MA5 & MA20 on FULL history BEFORE slicing visible window!
            val fullMa5 = remember(bars) { computeMovingAverage(bars, 5) }
            val fullMa20 = remember(bars) { computeMovingAverage(bars, 20) }
            val activeOrigIdx = (selectedBarIndex ?: bars.lastIndex).coerceIn(0, bars.lastIndex)
            val activeBar = bars[activeOrigIdx]
            val activeMa5 = fullMa5.getOrNull(activeOrigIdx)
            val activeMa20 = fullMa20.getOrNull(activeOrigIdx)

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
                    ) {
                        Text(
                            text = activeBar.dateLabel,
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        if (!isOtcFund && (showMa5 || showMa20)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                if (showMa5 && activeMa5 != null) {
                                    Text(
                                        text = "MA5 ${formatChartAxisPrice(activeMa5, effectiveMarket)}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.accent,
                                    )
                                }
                                if (showMa20 && activeMa20 != null) {
                                    Text(
                                        text = "MA20 ${formatChartAxisPrice(activeMa20, effectiveMarket)}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.sageAccent,
                                    )
                                }
                            }
                        }
                    }
                    if (isOtcFund) {
                        Text(
                            text = if (isZh) {
                                "单位净值 ${formatChartAxisPrice(activeBar.close, effectiveMarket)}"
                            } else {
                                "NAV ${formatChartAxisPrice(activeBar.close, effectiveMarket)}"
                            },
                            style = GildstepType.tabularLabel,
                            color = colors.inkSecondary,
                        )
                    } else {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(
                                text = "${if (isZh) "开盘" else "O"} ${formatChartAxisPrice(activeBar.open, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                            Text(
                                text = "${if (isZh) "最高" else "H"} ${formatChartAxisPrice(activeBar.high, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(
                                text = "${if (isZh) "收盘" else "C"} ${formatChartAxisPrice(activeBar.close, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = "${if (isZh) "最低" else "L"} ${formatChartAxisPrice(activeBar.low, effectiveMarket)}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(6.dp))
            val minPrice = displayBars.minOf { it.low }
            val maxPrice = displayBars.maxOf { it.high }

            Box(modifier = Modifier.fillMaxWidth()) {
                InteractivePublicKlineCanvas(
                    bars = bars,
                    style = if (isOtcFund) PublicChartStyle.LINE else chartStyle,
                    showMa5 = !isOtcFund && showMa5,
                    showMa20 = !isOtcFund && showMa20,
                    selectedIndex = selectedBarIndex,
                    onSelectIndex = { selectedBarIndex = it },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(210.dp)
                        .testTag("canvas_public_kline"),
                )
                // Top-left & bottom-left price scale labels
                Column(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(start = 4.dp, top = 2.dp),
                ) {
                    Text(
                        text = formatChartAxisPrice(maxPrice, effectiveMarket),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(start = 4.dp, bottom = 46.dp),
                ) {
                    Text(
                        text = formatChartAxisPrice(minPrice, effectiveMarket),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
            }

            // Date range footer aligned strictly with visible `displayBars`!
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = displayBars.first().dateLabel,
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
                Text(
                    text = if (isZh) "点击或左右滑动查看十字线明细" else "Tap or drag to inspect OHLCV",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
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
private fun InteractivePublicKlineCanvas(
    bars: List<PublicKlineBar>,
    style: PublicChartStyle,
    showMa5: Boolean,
    showMa20: Boolean,
    selectedIndex: Int?,
    onSelectIndex: (Int?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val displayBars = remember(bars) {
        if (bars.size > 90) bars.takeLast(90) else bars
    }
    val offsetInOriginal = bars.size - displayBars.size
    // Round 6 Batch 3: Compute MA5 & MA20 over FULL history before slicing visible 90-bar window!
    val ma5 = remember(bars) { computeMovingAverage(bars, 5).drop(offsetInOriginal) }
    val ma20 = remember(bars) { computeMovingAverage(bars, 20).drop(offsetInOriginal) }

    Canvas(
        modifier = modifier
            .pointerInput(displayBars.size, offsetInOriginal) {
                detectTapGestures { offset ->
                    if (displayBars.isEmpty() || size.width <= 0) return@detectTapGestures
                    val frac = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                    val localIdx = (frac * (displayBars.size - 1)).roundToInt().coerceIn(0, displayBars.lastIndex)
                    onSelectIndex(offsetInOriginal + localIdx)
                }
            }
            .pointerInput(displayBars.size, offsetInOriginal) {
                detectHorizontalDragGestures(
                    onHorizontalDrag = { change, _ ->
                        if (displayBars.isEmpty() || size.width <= 0) return@detectHorizontalDragGestures
                        val frac = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                        val localIdx = (frac * (displayBars.size - 1)).roundToInt().coerceIn(0, displayBars.lastIndex)
                        onSelectIndex(offsetInOriginal + localIdx)
                    },
                )
            },
    ) {
        if (displayBars.size < 2) return@Canvas
        val w = size.width
        val h = size.height
        val topPad = 14f
        val volRatio = 0.22f
        val gapBetweenPanels = 10f
        val priceBottom = h * (1f - volRatio) - gapBetweenPanels
        val priceHeight = (priceBottom - topPad).coerceAtLeast(1f)
        val volTop = h * (1f - volRatio)
        val volHeight = (h - volTop - 4f).coerceAtLeast(1f)

        val minP = displayBars.minOf { it.low }.toDouble()
        val maxP = displayBars.maxOf { it.high }.toDouble()
        val span = (maxP - minP).coerceAtLeast(1.0)
        val maxVol = displayBars.maxOf { it.volume }.coerceAtLeast(1L).toFloat()

        fun xFor(idx: Int): Float =
            if (displayBars.size == 1) w / 2f else (idx.toFloat() + 0.5f) * (w / displayBars.size.toFloat())

        fun yForPrice(priceScaled: Long): Float {
            val norm = ((priceScaled.toDouble() - minP) / span).toFloat().coerceIn(0f, 1f)
            return topPad + priceHeight * (1f - norm)
        }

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
            start = Offset(0f, volTop - 4f),
            end = Offset(w, volTop - 4f),
            strokeWidth = 1f,
        )

        val stepWidth = w / displayBars.size.toFloat()
        val candleWidth = (stepWidth * 0.64f).coerceIn(2f, 14f)

        // Volume histogram in bottom strip
        displayBars.forEachIndexed { idx, bar ->
            if (bar.volume > 0L) {
                val barColor = if (bar.close >= bar.open) colors.pnlUp else colors.pnlDown
                val vh = (bar.volume.toFloat() / maxVol) * volHeight
                val cx = xFor(idx)
                drawRect(
                    color = barColor.copy(alpha = 0.42f),
                    topLeft = Offset(cx - candleWidth / 2f, h - vh - 2f),
                    size = Size(candleWidth, vh.coerceAtLeast(1.5f)),
                )
            }
        }

        when (style) {
            PublicChartStyle.CANDLES -> {
                displayBars.forEachIndexed { idx, bar ->
                    val cx = xFor(idx)
                    val isUp = bar.close >= bar.open
                    val barColor = if (isUp) colors.pnlUp else colors.pnlDown
                    val yHigh = yForPrice(bar.high)
                    val yLow = yForPrice(bar.low)
                    val yOpen = yForPrice(bar.open)
                    val yClose = yForPrice(bar.close)

                    // Wick
                    drawLine(
                        color = barColor,
                        start = Offset(cx, yHigh),
                        end = Offset(cx, yLow),
                        strokeWidth = 1.6f,
                        cap = StrokeCap.Round,
                    )
                    // Body
                    val bodyTop = minOf(yOpen, yClose)
                    val bodyHeight = kotlin.math.abs(yClose - yOpen).coerceAtLeast(2f)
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
                    val cy = yForPrice(bar.close)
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
                    style = Stroke(width = 3f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
        }

        // Moving average overlays (respect independent toggles — both can be OFF!)
        if (showMa5) {
            drawMovingAverageLine(ma5, colors.accent, ::xFor, ::yForPrice)
        }
        if (showMa20) {
            drawMovingAverageLine(ma20, colors.sageAccent, ::xFor, ::yForPrice)
        }

        // Interactive crosshair vertical indicator
        val localSelected = selectedIndex?.let { it - offsetInOriginal }
            ?.takeIf { it in displayBars.indices }
        if (localSelected != null) {
            val bar = displayBars[localSelected]
            val cx = xFor(localSelected)
            val cy = yForPrice(bar.close)
            drawLine(
                color = colors.accent.copy(alpha = 0.85f),
                start = Offset(cx, topPad),
                end = Offset(cx, h - 2f),
                strokeWidth = 1.5f,
                pathEffect = dashEffect,
            )
            drawCircle(color = colors.card, radius = 6.5f, center = Offset(cx, cy))
            drawCircle(color = colors.accent, radius = 4.2f, center = Offset(cx, cy))
        }
    }
}

private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawMovingAverageLine(
    values: List<Long?>,
    color: Color,
    xFor: (Int) -> Float,
    yForPrice: (Long) -> Float,
) {
    val path = Path()
    var started = false
    values.forEachIndexed { idx, v ->
        if (v != null && v > 0L) {
            val x = xFor(idx)
            val y = yForPrice(v)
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
            color = color.copy(alpha = 0.85f),
            style = Stroke(width = 2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

private fun computeMovingAverage(bars: List<PublicKlineBar>, period: Int): List<Long?> {
    if (bars.size < period) return List(bars.size) { null }
    val out = MutableList<Long?>(bars.size) { null }
    var rolling = 0L
    for (i in bars.indices) {
        rolling += bars[i].close
        if (i >= period) {
            rolling -= bars[i - period].close
        }
        if (i >= period - 1) {
            out[i] = rolling / period.toLong()
        }
    }
    return out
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
