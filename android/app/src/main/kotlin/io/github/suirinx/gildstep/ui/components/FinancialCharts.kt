package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.MobileProjectionAnnualAttribution
import io.github.suirinx.gildstep.model.MobileProjectionHoldingItem
import io.github.suirinx.gildstep.model.MobileProjectionPerformancePoint
import io.github.suirinx.gildstep.model.MobileProjectionReturnCalendar
import io.github.suirinx.gildstep.model.MobileProjectionReturnCalendarDay
import io.github.suirinx.gildstep.model.MobileProjectionReturnCalendarMonth
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.time.LocalDate
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

enum class PerformanceRange {
    M1,
    M3,
    YTD,
    Y1,
}

@Composable
fun PerformanceCurveChart(
    series: List<MobileProjectionPerformancePoint>,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    var selectedRange by rememberSaveable { mutableStateOf(PerformanceRange.Y1) }
    var scrubbedIndex by remember(series, selectedRange) { mutableStateOf<Int?>(null) }

    val filtered = remember(series, selectedRange) {
        if (series.isEmpty()) return@remember emptyList()
        when (selectedRange) {
            PerformanceRange.M1 -> series.takeLast(30)
            PerformanceRange.M3 -> series.takeLast(90)
            PerformanceRange.YTD -> {
                val endYear = series.last().date.take(4)
                series.filter { it.date.startsWith(endYear) }.ifEmpty { series }
            }

            PerformanceRange.Y1 -> series
        }
    }

    val startPoint = filtered.firstOrNull()
    val activePoint = scrubbedIndex?.let { filtered.getOrNull(it) } ?: filtered.lastOrNull()
    val rangeReturnBps = remember(startPoint, activePoint) {
        if (startPoint != null && activePoint != null && startPoint.netWorthMinor > 0L) {
            (((activePoint.netWorthMinor - startPoint.netWorthMinor).toDouble() / startPoint.netWorthMinor.toDouble()) * 10_000.0).roundToInt()
        } else {
            activePoint?.cumulativeReturnBps
        }
    }

    SectionCard(
        modifier = modifier.testTag("card_performance_chart"),
        title = stringResource(R.string.chart_performance_title),
        trailing = {
            if (rangeReturnBps != null) {
                PnlBadge(bps = rangeReturnBps)
            }
        },
    ) {
        SegmentedPillBar(
            items = PerformanceRange.entries,
            selectedItem = selectedRange,
            onSelect = { selectedRange = it },
            labelProvider = { range ->
                when (range) {
                    PerformanceRange.M1 -> stringResource(R.string.chart_range_1m)
                    PerformanceRange.M3 -> stringResource(R.string.chart_range_3m)
                    PerformanceRange.YTD -> stringResource(R.string.chart_range_ytd)
                    PerformanceRange.Y1 -> stringResource(R.string.chart_range_1y)
                }
            },
        )

        Spacer(modifier = Modifier.height(12.dp))

        if (filtered.size < 2) {
            Text(
                text = stringResource(R.string.chart_empty),
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
            return@SectionCard
        }

        // Scrubbed / latest readout row
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.elevated)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = activePoint?.date ?: "",
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
            )
            MaskedAmountText(
                amountMinor = activePoint?.netWorthMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
            )
        }

        Spacer(modifier = Modifier.height(10.dp))

        val minVal = remember(filtered) { filtered.minOf { it.netWorthMinor } }
        val maxVal = remember(filtered) { filtered.maxOf { it.netWorthMinor } }
        val span = max(1L, maxVal - minVal)

        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(172.dp)
                .pointerInput(filtered) {
                    detectTapGestures { offset ->
                        val ratio = (offset.x / size.width.toFloat()).coerceIn(0f, 1f)
                        scrubbedIndex = (ratio * (filtered.size - 1)).roundToInt()
                    }
                }
                .pointerInput(filtered) {
                    detectHorizontalDragGestures(
                        onDragEnd = { scrubbedIndex = null },
                        onDragCancel = { scrubbedIndex = null },
                    ) { change, _ ->
                        val ratio = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                        scrubbedIndex = (ratio * (filtered.size - 1)).roundToInt()
                    }
                },
        ) {
            val padTop = 12.dp.toPx()
            val padBottom = 12.dp.toPx()
            val usableHeight = (size.height - padTop - padBottom).coerceAtLeast(1f)
            val stepX = size.width / (filtered.size - 1).coerceAtLeast(1).toFloat()

            fun yFor(minor: Long): Float {
                val norm = (minor - minVal).toFloat() / span.toFloat()
                return padTop + usableHeight * (1f - norm)
            }

            // Subtle dashed baseline at first point
            val baseY = yFor(filtered.first().netWorthMinor)
            drawLine(
                color = colors.chartBaseline,
                start = Offset(0f, baseY),
                end = Offset(size.width, baseY),
                strokeWidth = 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 10f)),
            )

            // Smooth curve path + area fill
            val linePath = Path()
            val fillPath = Path()
            val points = filtered.mapIndexed { idx, pt ->
                Offset(idx * stepX, yFor(pt.netWorthMinor))
            }

            linePath.moveTo(points.first().x, points.first().y)
            fillPath.moveTo(points.first().x, size.height)
            fillPath.lineTo(points.first().x, points.first().y)

            for (i in 0 until points.lastIndex) {
                val p0 = points[i]
                val p1 = points[i + 1]
                val midX = (p0.x + p1.x) / 2f
                linePath.cubicTo(midX, p0.y, midX, p1.y, p1.x, p1.y)
                fillPath.cubicTo(midX, p0.y, midX, p1.y, p1.x, p1.y)
            }
            fillPath.lineTo(points.last().x, size.height)
            fillPath.close()

            drawPath(
                path = fillPath,
                brush = Brush.verticalGradient(
                    colors = listOf(colors.chartFillTop, Color.Transparent),
                    startY = padTop,
                    endY = size.height,
                ),
            )
            drawPath(
                path = linePath,
                color = colors.chartPrimary,
                style = Stroke(
                    width = 2.2.dp.toPx(),
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round,
                ),
            )

            // Scrub indicator or end dot
            val markerIdx = scrubbedIndex ?: points.lastIndex
            val marker = points[markerIdx]
            if (scrubbedIndex != null) {
                drawLine(
                    color = colors.accent.copy(alpha = 0.55f),
                    start = Offset(marker.x, 0f),
                    end = Offset(marker.x, size.height),
                    strokeWidth = 1.dp.toPx(),
                )
            }
            drawCircle(
                color = colors.card,
                radius = 5.5.dp.toPx(),
                center = marker,
            )
            drawCircle(
                color = colors.chartPrimary,
                radius = 3.5.dp.toPx(),
                center = marker,
            )
        }

        Spacer(modifier = Modifier.height(6.dp))

        // Min / Max annotations (strictly masked under privacy)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            val minFormatted = PrivacyFormatters.formatMinorCurrency(minVal, currency, privacyMasked)
            val maxFormatted = PrivacyFormatters.formatMinorCurrency(maxVal, currency, privacyMasked)
            Text(
                text = stringResource(R.string.chart_min_label, minFormatted),
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
            )
            Text(
                text = stringResource(R.string.chart_max_label, maxFormatted),
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = stringResource(R.string.chart_scrub_hint),
            style = MaterialTheme.typography.labelSmall,
            color = colors.inkMuted,
        )
    }
}

private enum class CalendarDisplayMode {
    MONTHLY,
    YEARLY,
}

@Composable
fun ReturnCalendarCard(
    calendar: MobileProjectionReturnCalendar,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val months = calendar.months
    if (months.isEmpty()) return

    var displayMode by rememberSaveable { mutableStateOf(CalendarDisplayMode.MONTHLY) }
    var monthIndex by rememberSaveable(months.size) { mutableIntStateOf(months.lastIndex) }
    val safeIndex = monthIndex.coerceIn(0, months.lastIndex)
    val currentMonth = months[safeIndex]

    var selectedDayDate by remember(currentMonth.yearMonth) {
        mutableStateOf(currentMonth.days.lastOrNull()?.date)
    }
    var selectedYearlyMonthIdx by remember(months.size) { mutableIntStateOf(months.lastIndex) }

    SectionCard(
        modifier = modifier.testTag("card_return_calendar"),
        title = stringResource(R.string.calendar_title),
    ) {
        SegmentedPillBar(
            items = CalendarDisplayMode.entries,
            selectedItem = displayMode,
            onSelect = { displayMode = it },
            labelProvider = { m ->
                when (m) {
                    CalendarDisplayMode.MONTHLY -> stringResource(R.string.calendar_mode_monthly)
                    CalendarDisplayMode.YEARLY -> stringResource(R.string.calendar_mode_yearly)
                }
            },
        )

        Spacer(modifier = Modifier.height(12.dp))

        if (displayMode == CalendarDisplayMode.MONTHLY) {
            MonthlyCalendarContent(
                month = currentMonth,
                canPrev = safeIndex > 0,
                canNext = safeIndex < months.lastIndex,
                onPrev = { monthIndex = (safeIndex - 1).coerceAtLeast(0) },
                onNext = { monthIndex = (safeIndex + 1).coerceAtMost(months.lastIndex) },
                selectedDate = selectedDayDate,
                onSelectDay = { selectedDayDate = it.date },
                currency = currency,
                privacyMasked = privacyMasked,
            )
        } else {
            YearlyBarsContent(
                months = months,
                selectedIndex = selectedYearlyMonthIdx.coerceIn(0, months.lastIndex),
                onSelectIndex = { selectedYearlyMonthIdx = it },
                currency = currency,
                privacyMasked = privacyMasked,
            )
        }
    }
}

@Composable
private fun MonthlyCalendarContent(
    month: MobileProjectionReturnCalendarMonth,
    canPrev: Boolean,
    canNext: Boolean,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    selectedDate: String?,
    onSelectDay: (MobileProjectionReturnCalendarDay) -> Unit,
    currency: String,
    privacyMasked: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    // Month pager header
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        IconButton(
            onClick = onPrev,
            enabled = canPrev,
            modifier = Modifier.size(48.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.ChevronLeft,
                contentDescription = stringResource(R.string.cd_previous_month),
                tint = if (canPrev) colors.inkPrimary else colors.inkMuted.copy(alpha = 0.4f),
            )
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = month.yearMonth,
                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
            )
            Text(
                text = stringResource(R.string.calendar_win_loss, month.winDays, month.lossDays),
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
            )
        }
        IconButton(
            onClick = onNext,
            enabled = canNext,
            modifier = Modifier.size(48.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.ChevronRight,
                contentDescription = stringResource(R.string.cd_next_month),
                tint = if (canNext) colors.inkPrimary else colors.inkMuted.copy(alpha = 0.4f),
            )
        }
    }

    // Month summary pill
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.elevated)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MaskedAmountText(
            amountMinor = month.monthPnlMinor,
            currency = currency,
            privacyMasked = privacyMasked,
            signed = true,
            style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
            color = colors.pnlColor(month.monthPnlMinor),
        )
        PnlBadge(bps = month.monthReturnBps)
    }

    Spacer(modifier = Modifier.height(10.dp))

    // Weekday headers (Mon..Sun)
    val weekdays = listOf(
        stringResource(R.string.calendar_mon),
        stringResource(R.string.calendar_tue),
        stringResource(R.string.calendar_wed),
        stringResource(R.string.calendar_thu),
        stringResource(R.string.calendar_fri),
        stringResource(R.string.calendar_sat),
        stringResource(R.string.calendar_sun),
    )
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        weekdays.forEach { w ->
            Text(
                text = w,
                modifier = Modifier.weight(1f),
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
            )
        }
    }

    Spacer(modifier = Modifier.height(6.dp))

    // Build grid cells with Monday-first offset
    val firstDayOffset = remember(month.days) {
        month.days.firstOrNull()?.let { d ->
            try {
                LocalDate.parse(d.date).dayOfWeek.value - 1
            } catch (_: Exception) {
                0
            }
        } ?: 0
    }
    val maxAbsPnl = remember(month.days) {
        month.days.maxOfOrNull { abs(it.pnlMinor) }?.coerceAtLeast(1L) ?: 1L
    }
    val cells: List<MobileProjectionReturnCalendarDay?> = remember(month.days, firstDayOffset) {
        List(firstDayOffset) { null } + month.days
    }
    val rows = remember(cells) { cells.chunked(7) }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        rows.forEach { week ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                for (col in 0 until 7) {
                    val day = week.getOrNull(col)
                    if (day == null) {
                        Spacer(modifier = Modifier.weight(1f).aspectRatio(1f))
                    } else {
                        val isSelected = day.date == selectedDate
                        val intensity = (abs(day.pnlMinor).toFloat() / maxAbsPnl.toFloat()).coerceIn(0.18f, 0.92f)
                        val cellBg = when {
                            day.pnlMinor > 0L -> colors.pnlUp.copy(alpha = intensity * 0.34f)
                            day.pnlMinor < 0L -> colors.pnlDown.copy(alpha = intensity * 0.34f)
                            else -> colors.elevated
                        }
                        val dayNum = day.date.takeLast(2).trimStart('0').ifEmpty { day.date.takeLast(2) }
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .aspectRatio(1f)
                                .clip(RoundedCornerShape(8.dp))
                                .background(cellBg)
                                .border(
                                    width = if (isSelected) 1.5.dp else 0.5.dp,
                                    color = if (isSelected) colors.accent else colors.border.copy(alpha = 0.6f),
                                    shape = RoundedCornerShape(8.dp),
                                )
                                .clickable { onSelectDay(day) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = dayNum,
                                style = GildstepType.tabularLabel.copy(
                                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                                ),
                                color = colors.inkPrimary,
                            )
                        }
                    }
                }
            }
        }
    }

    // Selected day inspection pill
    val inspected = month.days.firstOrNull { it.date == selectedDate }
    Spacer(modifier = Modifier.height(10.dp))
    if (inspected != null) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.elevated)
                .border(1.dp, colors.accentBorder, RoundedCornerShape(10.dp))
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = inspected.date,
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
            )
            PnlBadge(
                bps = inspected.returnBps,
                amountMinor = inspected.pnlMinor,
                currency = currency,
                privacyMasked = privacyMasked,
            )
        }
    } else {
        Text(
            text = stringResource(R.string.calendar_tap_hint),
            style = MaterialTheme.typography.labelSmall,
            color = colors.inkMuted,
        )
    }
}

@Composable
private fun YearlyBarsContent(
    months: List<MobileProjectionReturnCalendarMonth>,
    selectedIndex: Int,
    onSelectIndex: (Int) -> Unit,
    currency: String,
    privacyMasked: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    val maxAbs = remember(months) {
        months.maxOfOrNull { abs(it.monthPnlMinor) }?.coerceAtLeast(1L) ?: 1L
    }

    Canvas(
        modifier = Modifier
            .fillMaxWidth()
            .height(150.dp)
            .pointerInput(months) {
                detectTapGestures { offset ->
                    val idx = ((offset.x / size.width.toFloat()) * months.size).toInt().coerceIn(0, months.lastIndex)
                    onSelectIndex(idx)
                }
            },
    ) {
        val midY = size.height * 0.55f
        val topRoom = midY - 10.dp.toPx()
        val bottomRoom = size.height - midY - 10.dp.toPx()
        val slotW = size.width / months.size.coerceAtLeast(1).toFloat()
        val barW = (slotW * 0.58f).coerceAtLeast(6.dp.toPx())

        // Zero axis
        drawLine(
            color = colors.borderStrong,
            start = Offset(0f, midY),
            end = Offset(size.width, midY),
            strokeWidth = 1.dp.toPx(),
        )

        months.forEachIndexed { idx, m ->
            val ratio = (abs(m.monthPnlMinor).toFloat() / maxAbs.toFloat()).coerceIn(0.06f, 1f)
            val isPositive = m.monthPnlMinor >= 0L
            val barColor = if (isPositive) colors.pnlUp else colors.pnlDown
            val left = idx * slotW + (slotW - barW) / 2f
            val h = if (isPositive) ratio * topRoom else ratio * bottomRoom
            val top = if (isPositive) midY - h else midY
            val alpha = if (idx == selectedIndex) 1f else 0.62f

            drawRoundRect(
                color = barColor.copy(alpha = alpha),
                topLeft = Offset(left, top),
                size = Size(barW, h),
                cornerRadius = CornerRadius(4.dp.toPx()),
            )
            if (idx == selectedIndex) {
                drawRoundRect(
                    color = colors.accent,
                    topLeft = Offset(left - 1.dp.toPx(), top - 1.dp.toPx()),
                    size = Size(barW + 2.dp.toPx(), h + 2.dp.toPx()),
                    cornerRadius = CornerRadius(5.dp.toPx()),
                    style = Stroke(width = 1.5.dp.toPx()),
                )
            }
        }
    }

    // Month short labels
    Row(modifier = Modifier.fillMaxWidth()) {
        months.forEachIndexed { idx, m ->
            val shortM = m.yearMonth.takeLast(2)
            Text(
                text = shortM,
                modifier = Modifier
                    .weight(1f)
                    .clickable { onSelectIndex(idx) },
                textAlign = TextAlign.Center,
                style = GildstepType.tabularLabel.copy(
                    fontWeight = if (idx == selectedIndex) FontWeight.Bold else FontWeight.Normal,
                ),
                color = if (idx == selectedIndex) colors.accent else colors.inkMuted,
                maxLines = 1,
            )
        }
    }

    Spacer(modifier = Modifier.height(10.dp))
    val selected = months[selectedIndex]
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.elevated)
            .border(1.dp, colors.accentBorder, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = selected.yearMonth,
            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
            color = colors.inkPrimary,
        )
        PnlBadge(
            bps = selected.monthReturnBps,
            amountMinor = selected.monthPnlMinor,
            currency = currency,
            privacyMasked = privacyMasked,
        )
    }
}

@Composable
fun AnnualAttributionCard(
    attribution: MobileProjectionAnnualAttribution,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val rows = listOf(
        stringResource(R.string.attribution_market_price) to attribution.marketPriceMinor,
        stringResource(R.string.attribution_dividends) to attribution.dividendsInterestMinor,
        stringResource(R.string.attribution_fx) to attribution.fxImpactMinor,
        stringResource(R.string.attribution_fees_tax) to attribution.feesTaxMinor,
    )
    val maxMagnitude = rows.maxOfOrNull { abs(it.second) }?.coerceAtLeast(1L) ?: 1L

    SectionCard(
        modifier = modifier.testTag("card_annual_attribution"),
        title = stringResource(R.string.attribution_title),
        trailing = {
            StatusPill(
                text = stringResource(
                    if (attribution.reconciled) R.string.attribution_reconciled else R.string.attribution_unreconciled,
                ),
                color = if (attribution.reconciled) colors.statusOk else colors.statusWarn,
                backgroundColor = if (attribution.reconciled) colors.statusOkSoft else colors.statusWarnSoft,
                leadingCheck = attribution.reconciled,
            )
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            rows.forEach { (label, minor) ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = label,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        MaskedAmountText(
                            amountMinor = minor,
                            currency = currency,
                            privacyMasked = privacyMasked,
                            signed = true,
                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.pnlColor(minor),
                        )
                    }
                    // Diverging horizontal bar centered at 50%
                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(8.dp),
                    ) {
                        val centerX = size.width / 2f
                        drawRoundRect(
                            color = colors.elevated,
                            topLeft = Offset.Zero,
                            size = size,
                            cornerRadius = CornerRadius(4.dp.toPx()),
                        )
                        val frac = (abs(minor).toFloat() / maxMagnitude.toFloat()).coerceIn(0.03f, 1f)
                        val barLen = (size.width / 2f - 2.dp.toPx()) * frac
                        val barLeft = if (minor >= 0L) centerX else centerX - barLen
                        drawRoundRect(
                            color = colors.pnlColor(minor),
                            topLeft = Offset(barLeft, 0f),
                            size = Size(barLen, size.height),
                            cornerRadius = CornerRadius(4.dp.toPx()),
                        )
                        drawLine(
                            color = colors.borderStrong,
                            start = Offset(centerX, 0f),
                            end = Offset(centerX, size.height),
                            strokeWidth = 1.dp.toPx(),
                        )
                    }
                }
            }

            HorizontalDivider(color = colors.border)

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.attribution_net_pnl, attribution.year),
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkPrimary,
                )
                MaskedAmountText(
                    amountMinor = attribution.netPnlMinor,
                    currency = currency,
                    privacyMasked = privacyMasked,
                    signed = true,
                    style = GildstepType.metricValue,
                    color = colors.pnlColor(attribution.netPnlMinor),
                )
            }
        }
    }
}

data class ConcentrationSlice(
    val label: String,
    val weightFraction: Float,
)

@Composable
fun SemiCircleArcGauge(
    title: String,
    slices: List<ConcentrationSlice>,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val palette = listOf(colors.series1, colors.series2, colors.series3, colors.series4, colors.series5)
    val sorted = remember(slices) { slices.sortedByDescending { it.weightFraction } }
    val topWeightPct = ((sorted.firstOrNull()?.weightFraction ?: 0f) * 100f).roundToInt()

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(colors.elevated)
            .border(1.dp, colors.border, RoundedCornerShape(14.dp))
            .padding(10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelMedium,
            color = colors.inkSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(62.dp),
            contentAlignment = Alignment.BottomCenter,
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokeW = 9.dp.toPx()
                val arcDiameter = minOf(size.width - strokeW * 2, (size.height - strokeW) * 2f).coerceAtLeast(24f)
                val left = (size.width - arcDiameter) / 2f
                val top = size.height - arcDiameter / 2f - strokeW / 2f

                // Track arc
                drawArc(
                    color = colors.border,
                    startAngle = 180f,
                    sweepAngle = 180f,
                    useCenter = false,
                    topLeft = Offset(left, top),
                    size = Size(arcDiameter, arcDiameter),
                    style = Stroke(width = strokeW, cap = StrokeCap.Round),
                )

                var startAngle = 180f
                sorted.take(5).forEachIndexed { idx, slice ->
                    val sweep = (slice.weightFraction * 180f).coerceAtLeast(2f)
                    val remaining = (360f - startAngle).coerceAtLeast(0f)
                    val clampedSweep = sweep.coerceAtMost(remaining)
                    if (clampedSweep > 0.5f) {
                        drawArc(
                            color = palette[idx % palette.size],
                            startAngle = startAngle,
                            sweepAngle = clampedSweep,
                            useCenter = false,
                            topLeft = Offset(left, top),
                            size = Size(arcDiameter, arcDiameter),
                            style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                        )
                        startAngle += clampedSweep
                    }
                }
            }
            Text(
                text = "$topWeightPct%",
                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.Bold),
                color = colors.inkPrimary,
                modifier = Modifier.padding(bottom = 2.dp),
            )
        }
        Spacer(modifier = Modifier.height(6.dp))
        sorted.take(2).forEachIndexed { idx, slice ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(palette[idx % palette.size]),
                )
                Text(
                    text = slice.label,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${(slice.weightFraction * 100f).roundToInt()}%",
                    style = GildstepType.tabularLabel,
                    color = colors.inkSecondary,
                )
            }
        }
    }
}

@Composable
fun HoldingsHeatmapGrid(
    holdings: List<MobileProjectionHoldingItem>,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val sorted = remember(holdings) {
        holdings
            .filter { (it.marketValueBaseMinor ?: 0L) > 0L }
            .sortedByDescending { it.marketValueBaseMinor ?: 0L }
    }
    if (sorted.isEmpty()) return

    val totalValue = sorted.sumOf { it.marketValueBaseMinor ?: 0L }.coerceAtLeast(1L)
    val rows = remember(sorted) {
        val result = mutableListOf<List<MobileProjectionHoldingItem>>()
        var cursor = 0
        while (cursor < sorted.size) {
            val takeCount = if (cursor == 0 && sorted.size >= 4) 2 else minOf(3, sorted.size - cursor)
            result += sorted.subList(cursor, cursor + takeCount)
            cursor += takeCount
        }
        result
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        rows.forEachIndexed { rowIdx, rowItems ->
            val rowTotal = rowItems.sumOf { it.marketValueBaseMinor ?: 0L }.coerceAtLeast(1L)
            val rowHeight = if (rowIdx == 0) 92.dp else 76.dp
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = rowHeight),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                rowItems.forEach { item ->
                    val mv = (item.marketValueBaseMinor ?: 1L).coerceAtLeast(1L)
                    val weightInRow = (mv.toFloat() / rowTotal.toFloat()).coerceAtLeast(0.22f)
                    val totalPct = ((mv.toDouble() / totalValue.toDouble()) * 100.0).roundToInt()
                    val bps = item.returnRatioBps ?: 0
                    val tileBg = when {
                        bps > 0 -> colors.heatmapUpBg
                        bps < 0 -> colors.heatmapDownBg
                        else -> colors.elevated
                    }
                    val tileBorder = when {
                        bps > 0 -> colors.heatmapUpBorder
                        bps < 0 -> colors.heatmapDownBorder
                        else -> colors.border
                    }
                    val valueInk = when {
                        bps > 0 -> colors.pnlUp
                        bps < 0 -> colors.pnlDown
                        else -> colors.inkSecondary
                    }

                    Column(
                        modifier = Modifier
                            .weight(weightInRow)
                            .heightIn(min = rowHeight)
                            .clip(RoundedCornerShape(10.dp))
                            .background(tileBg)
                            .border(1.dp, tileBorder, RoundedCornerShape(10.dp))
                            .padding(8.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = item.symbol,
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "$totalPct%",
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                        }
                        Column {
                            Text(
                                text = item.name,
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = PrivacyFormatters.formatReturnBps(bps),
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                color = valueInk,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}
