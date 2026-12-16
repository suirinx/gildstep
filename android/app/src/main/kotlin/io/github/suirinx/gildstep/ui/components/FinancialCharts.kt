package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.ledger.DailyAssetContribution
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.ReturnAttributionWaterfall
import io.github.suirinx.gildstep.domain.ledger.ReturnCalendarDay
import io.github.suirinx.gildstep.domain.ledger.ReturnCalendarMonth
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.OverviewCurvePeriod
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.WeekFields
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max

@Composable
fun AssetCurveCard(
    points: List<DailyValuationPoint>,
    selectedPeriod: OverviewCurvePeriod,
    onSelectPeriod: (OverviewCurvePeriod) -> Unit,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val filtered = remember(points, selectedPeriod) {
        if (points.isEmpty()) return@remember emptyList()
        when (selectedPeriod) {
            OverviewCurvePeriod.W1 -> points.takeLast(7)
            OverviewCurvePeriod.M1 -> points.takeLast(30)
            OverviewCurvePeriod.YTD -> {
                val yr = points.last().date.take(4)
                points.filter { it.date.startsWith(yr) }.ifEmpty { points }
            }
            OverviewCurvePeriod.ALL -> points
        }
    }

    SectionCard(
        modifier = modifier.testTag("card_asset_curve"),
        title = stringResource(R.string.chart_performance_title),
    ) {
        SegmentedPillBar(
            items = OverviewCurvePeriod.entries,
            selectedItem = selectedPeriod,
            onSelect = onSelectPeriod,
            labelProvider = { p ->
                when (p) {
                    OverviewCurvePeriod.W1 -> stringResource(R.string.chart_range_1w)
                    OverviewCurvePeriod.M1 -> stringResource(R.string.chart_range_1m)
                    OverviewCurvePeriod.YTD -> stringResource(R.string.chart_range_ytd)
                    OverviewCurvePeriod.ALL -> stringResource(R.string.chart_range_all)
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

        val minVal = remember(filtered) { filtered.minOf { it.closingNetWorthMinor } }
        val maxVal = remember(filtered) { filtered.maxOf { it.closingNetWorthMinor } }
        val span = max(1L, maxVal - minVal)

        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(156.dp),
        ) {
            val padY = 12.dp.toPx()
            val usableH = (size.height - padY * 2).coerceAtLeast(1f)
            val stepX = size.width / (filtered.size - 1).coerceAtLeast(1).toFloat()
            fun yFor(v: Long): Float = padY + usableH * (1f - ((v - minVal).toFloat() / span.toFloat()))

            val baseY = yFor(filtered.first().closingNetWorthMinor)
            drawLine(
                color = colors.chartBaseline,
                start = Offset(0f, baseY),
                end = Offset(size.width, baseY),
                strokeWidth = 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 10f)),
            )

            val coords = filtered.mapIndexed { idx, pt -> Offset(idx * stepX, yFor(pt.closingNetWorthMinor)) }
            val line = Path().apply { moveTo(coords.first().x, coords.first().y) }
            val fill = Path().apply {
                moveTo(coords.first().x, size.height)
                lineTo(coords.first().x, coords.first().y)
            }
            for (i in 0 until coords.lastIndex) {
                val p0 = coords[i]
                val p1 = coords[i + 1]
                val mx = (p0.x + p1.x) / 2f
                line.cubicTo(mx, p0.y, mx, p1.y, p1.x, p1.y)
                fill.cubicTo(mx, p0.y, mx, p1.y, p1.x, p1.y)
            }
            fill.lineTo(coords.last().x, size.height)
            fill.close()

            drawPath(
                path = fill,
                brush = Brush.verticalGradient(listOf(colors.chartFillTop, Color.Transparent), padY, size.height),
            )
            drawPath(
                path = line,
                color = colors.chartPrimary,
                style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
            drawCircle(color = colors.card, radius = 5.dp.toPx(), center = coords.last())
            drawCircle(color = colors.chartPrimary, radius = 3.2.dp.toPx(), center = coords.last())
        }

        Spacer(modifier = Modifier.height(6.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(text = filtered.first().date, style = GildstepType.tabularLabel, color = colors.inkMuted)
            MaskedAmountText(
                amountMinor = filtered.last().closingNetWorthMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
            )
            Text(text = filtered.last().date, style = GildstepType.tabularLabel, color = colors.inkMuted)
        }
    }
}

@Composable
fun ReturnAttributionWaterfallCard(
    waterfall: ReturnAttributionWaterfall,
    privacyMasked: Boolean,
    onSelectBucket: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val rows = listOf(
        Triple("net_contribution", stringResource(R.string.returns_contribution), waterfall.netContributionBaseMinor),
        Triple("price_change", stringResource(R.string.returns_price), waterfall.priceChangeBaseMinor),
        Triple("dividends_interest", stringResource(R.string.returns_dividends), waterfall.dividendInterestBaseMinor),
        Triple("fx_impact", stringResource(R.string.returns_fx), waterfall.fxImpactBaseMinor),
        Triple("fees_tax", stringResource(R.string.returns_fees_tax), -waterfall.feesAndTaxBaseMinor),
    )
    val maxMag = rows.maxOfOrNull { abs(it.third) }?.coerceAtLeast(1L) ?: 1L

    SectionCard(
        modifier = modifier.testTag("card_return_waterfall"),
        title = stringResource(R.string.returns_waterfall_title),
        subtitle = waterfall.periodLabel,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            rows.forEach { (key, label, minor) ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { onSelectBucket(key) }
                        .padding(vertical = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = label,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkSecondary,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        MaskedAmountText(
                            amountMinor = minor,
                            currency = waterfall.baseCurrency,
                            privacyMasked = privacyMasked,
                            signed = true,
                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                            color = if (key == "net_contribution") colors.inkPrimary else colors.pnlColor(minor),
                        )
                    }
                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(8.dp),
                    ) {
                        val center = size.width / 2f
                        drawRoundRect(colors.elevated, Offset.Zero, size, CornerRadius(4.dp.toPx()))
                        val frac = (abs(minor).toFloat() / maxMag.toFloat()).coerceIn(0.03f, 1f)
                        val barLen = (size.width / 2f - 2.dp.toPx()) * frac
                        val left = if (minor >= 0L) center else center - barLen
                        val barColor = if (key == "net_contribution") colors.accent else colors.pnlColor(minor)
                        drawRoundRect(barColor, Offset(left, 0f), Size(barLen, size.height), CornerRadius(4.dp.toPx()))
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
                    text = stringResource(R.string.returns_net_profit),
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkPrimary,
                )
                MaskedAmountText(
                    amountMinor = waterfall.netProfitBaseMinor,
                    currency = waterfall.baseCurrency,
                    privacyMasked = privacyMasked,
                    signed = true,
                    style = GildstepType.metricValue,
                    color = colors.pnlColor(waterfall.netProfitBaseMinor),
                )
            }
        }
    }
}

internal data class NaturalCalendarSlot(
    val dateIso: String,
    val dayOfMonth: Int,
    val data: ReturnCalendarDay?,
)

/**
 * Pure Mon–Sun natural calendar layout builder (P0-07):
 * Places day 1 at its true weekday column (`Monday = 0 .. Sunday = 6`) and renders EVERY
 * natural calendar day `1..lengthOfMonth()` so weekends/non-trading days NEVER collapse or shift
 * subsequent dates into the wrong weekday column.
 */
internal fun buildNaturalMonthCalendarSlots(
    yearMonth: String,
    days: List<ReturnCalendarDay>,
): List<NaturalCalendarSlot?> {
    val ym = runCatching { YearMonth.parse(yearMonth) }.getOrNull() ?: return emptyList()
    val dayByDate = days.associateBy { it.date }
    val firstOffset = ym.atDay(1).dayOfWeek.value - 1 // Monday=0 .. Sunday=6
    val slots = ArrayList<NaturalCalendarSlot?>(firstOffset + ym.lengthOfMonth())
    repeat(firstOffset) { slots += null }
    for (dom in 1..ym.lengthOfMonth()) {
        val iso = ym.atDay(dom).toString()
        slots += NaturalCalendarSlot(
            dateIso = iso,
            dayOfMonth = dom,
            data = dayByDate[iso],
        )
    }
    return slots
}

private enum class ReturnViewMode {
    CALENDAR,
    LIST,
}

private enum class ReturnGranularity {
    DAY,
    WEEK,
    MONTH,
}

private enum class ReturnMetricMode {
    AMOUNT,
    RATE,
}

private data class ReturnPeriodBucket(
    val key: String,
    val label: String,
    val pnlMinor: Long,
    val returnBps: Int?,
    val contributions: List<DailyAssetContribution>,
)

private fun aggregateAssetContributions(days: List<ReturnCalendarDay>): List<DailyAssetContribution> {
    if (days.isEmpty()) return emptyList()
    data class Acc(val assetId: String, val symbol: String, val name: String, var pnl: Long, var weightBps: Int?)
    val map = linkedMapOf<String, Acc>()
    for (d in days) {
        for (c in d.assetContributions) {
            val prev = map[c.assetId]
            if (prev == null) {
                map[c.assetId] = Acc(c.assetId, c.symbol, c.name, c.pnlBaseMinor, c.weightBps)
            } else {
                prev.pnl += c.pnlBaseMinor
                if (c.weightBps != null) prev.weightBps = c.weightBps
            }
        }
    }
    return map.values
        .map { DailyAssetContribution(it.assetId, it.symbol, it.name, it.pnl, it.weightBps) }
        .sortedByDescending { abs(it.pnlBaseMinor) }
}

private fun buildWeeklyReturnBuckets(days: List<ReturnCalendarDay>): List<ReturnPeriodBucket> {
    if (days.isEmpty()) return emptyList()
    val wf = WeekFields.ISO
    val grouped = linkedMapOf<String, MutableList<ReturnCalendarDay>>()
    for (d in days) {
        val ld = runCatching { LocalDate.parse(d.date) }.getOrNull() ?: continue
        val wk = ld.get(wf.weekOfWeekBasedYear())
        val wy = ld.get(wf.weekBasedYear())
        val key = "$wy-W${wk.toString().padStart(2, '0')}"
        grouped.getOrPut(key) { mutableListOf() } += d
    }
    return grouped.entries.map { (key, list) ->
        val pnl = list.sumOf { it.pnlMinor }
        val firstStart = list.first().closingNetWorthMinor - list.first().pnlMinor
        val bps = if (firstStart > 0L) ((pnl.toDouble() / firstStart.toDouble()) * 10_000.0).toInt() else null
        ReturnPeriodBucket(
            key = key,
            label = "$key (${list.first().date.takeLast(5)}~${list.last().date.takeLast(5)})",
            pnlMinor = pnl,
            returnBps = bps,
            contributions = aggregateAssetContributions(list),
        )
    }.reversed()
}

@Composable
fun ReturnCalendarSection(
    months: List<ReturnCalendarMonth>,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    if (months.isEmpty()) return
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val latestYm = months.lastOrNull()?.yearMonth.orEmpty()
    var monthIndex by rememberSaveable(latestYm, months.size) { mutableIntStateOf(months.lastIndex) }
    val safeIdx = monthIndex.coerceIn(0, months.lastIndex)
    val current = months[safeIdx]

    var viewMode by rememberSaveable { mutableStateOf(ReturnViewMode.CALENDAR) }
    var granularity by rememberSaveable { mutableStateOf(ReturnGranularity.DAY) }
    var metricMode by rememberSaveable { mutableStateOf(ReturnMetricMode.AMOUNT) }
    var selectedDate by remember(current.yearMonth) { mutableStateOf(current.days.lastOrNull()?.date) }
    val allDays = remember(months) { months.flatMap { it.days } }
    val weeklyBuckets = remember(allDays) { buildWeeklyReturnBuckets(allDays) }
    val monthlyBuckets = remember(months) {
        months.reversed().map { m ->
            ReturnPeriodBucket(
                key = m.yearMonth,
                label = m.yearMonth,
                pnlMinor = m.monthPnlMinor,
                returnBps = m.monthReturnBps,
                contributions = aggregateAssetContributions(m.days),
            )
        }
    }
    var selectedPeriodKey by remember(granularity, months.size) {
        mutableStateOf(
            when (granularity) {
                ReturnGranularity.DAY -> current.days.lastOrNull()?.date
                ReturnGranularity.WEEK -> weeklyBuckets.firstOrNull()?.key
                ReturnGranularity.MONTH -> monthlyBuckets.firstOrNull()?.key
            },
        )
    }

    SectionCard(
        modifier = modifier.testTag("card_return_calendar"),
        title = stringResource(R.string.returns_calendar_title),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SegmentedPillBar(
                items = ReturnViewMode.entries,
                selectedItem = viewMode,
                onSelect = { viewMode = it },
                labelProvider = { m ->
                    when (m) {
                        ReturnViewMode.CALENDAR -> if (isZh) "日历" else "Calendar"
                        ReturnViewMode.LIST -> if (isZh) "列表" else "List"
                    }
                },
                modifier = Modifier
                    .weight(1f)
                    .testTag("seg_returns_view_mode"),
            )
            SegmentedPillBar(
                items = ReturnMetricMode.entries,
                selectedItem = metricMode,
                onSelect = { metricMode = it },
                labelProvider = { m ->
                    when (m) {
                        ReturnMetricMode.AMOUNT -> if (isZh) "金额" else "Amount"
                        ReturnMetricMode.RATE -> if (isZh) "收益率" else "Rate"
                    }
                },
                modifier = Modifier
                    .weight(1f)
                    .testTag("seg_returns_metric_mode"),
            )
        }

        Spacer(modifier = Modifier.height(8.dp))
        SegmentedPillBar(
            items = ReturnGranularity.entries,
            selectedItem = granularity,
            onSelect = {
                granularity = it
                selectedPeriodKey = when (it) {
                    ReturnGranularity.DAY -> selectedDate ?: current.days.lastOrNull()?.date
                    ReturnGranularity.WEEK -> weeklyBuckets.firstOrNull()?.key
                    ReturnGranularity.MONTH -> monthlyBuckets.firstOrNull()?.key
                }
            },
            labelProvider = { g ->
                when (g) {
                    ReturnGranularity.DAY -> if (isZh) "按日" else "Day"
                    ReturnGranularity.WEEK -> if (isZh) "按周" else "Week"
                    ReturnGranularity.MONTH -> if (isZh) "按月" else "Month"
                }
            },
            modifier = Modifier
                .fillMaxWidth()
                .testTag("seg_returns_granularity"),
        )

        Spacer(modifier = Modifier.height(8.dp))

        if (granularity == ReturnGranularity.DAY && viewMode == ReturnViewMode.CALENDAR) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                IconButton(
                    onClick = { monthIndex = (safeIdx - 1).coerceAtLeast(0) },
                    enabled = safeIdx > 0,
                    modifier = Modifier.size(48.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ChevronLeft,
                        contentDescription = stringResource(R.string.cd_previous_month),
                        tint = if (safeIdx > 0) colors.inkPrimary else colors.inkMuted.copy(alpha = 0.4f),
                    )
                }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = current.yearMonth,
                        style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (metricMode == ReturnMetricMode.AMOUNT) {
                            MaskedAmountText(
                                amountMinor = current.monthPnlMinor,
                                currency = currency,
                                privacyMasked = privacyMasked,
                                signed = true,
                                style = GildstepType.tabularLabel,
                                color = colors.pnlColor(current.monthPnlMinor),
                            )
                        }
                        current.monthReturnBps?.let { mBps ->
                            PnlBadge(bps = mBps)
                        }
                    }
                }
                IconButton(
                    onClick = { monthIndex = (safeIdx + 1).coerceAtMost(months.lastIndex) },
                    enabled = safeIdx < months.lastIndex,
                    modifier = Modifier.size(48.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ChevronRight,
                        contentDescription = stringResource(R.string.cd_next_month),
                        tint = if (safeIdx < months.lastIndex) colors.inkPrimary else colors.inkMuted.copy(alpha = 0.4f),
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))
            val weekdayHeaders = if (isZh) {
                listOf("一", "二", "三", "四", "五", "六", "日")
            } else {
                listOf("M", "T", "W", "T", "F", "S", "S")
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                weekdayHeaders.forEach { label ->
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            Spacer(modifier = Modifier.height(4.dp))
            val maxAbs = remember(current.days) {
                current.days.maxOfOrNull { abs(it.pnlMinor) }?.coerceAtLeast(1L) ?: 1L
            }
            val slots = remember(current.yearMonth, current.days) {
                buildNaturalMonthCalendarSlots(current.yearMonth, current.days)
            }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                slots.chunked(7).forEach { week ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        for (col in 0 until 7) {
                            val slot = week.getOrNull(col)
                            if (slot == null) {
                                Spacer(modifier = Modifier.weight(1f).aspectRatio(1f))
                            } else {
                                val day = slot.data
                                if (day == null) {
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .aspectRatio(1f)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(colors.subtle.copy(alpha = 0.45f)),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(
                                            text = "${slot.dayOfMonth}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted.copy(alpha = 0.55f),
                                        )
                                    }
                                } else {
                                    val selected = day.date == selectedDate
                                    val intensity = (abs(day.pnlMinor).toFloat() / maxAbs.toFloat()).coerceIn(0.18f, 0.85f)
                                    val bg = when {
                                        day.pnlMinor > 0L -> colors.pnlUp.copy(alpha = intensity * 0.35f)
                                        day.pnlMinor < 0L -> colors.pnlDown.copy(alpha = intensity * 0.35f)
                                        else -> colors.elevated
                                    }
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .aspectRatio(1f)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(bg)
                                            .border(
                                                width = if (selected) 1.5.dp else 0.5.dp,
                                                color = if (selected) colors.accent else colors.border,
                                                shape = RoundedCornerShape(8.dp),
                                            )
                                            .clickable {
                                                selectedDate = day.date
                                                selectedPeriodKey = day.date
                                            },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                            Text(
                                                text = "${slot.dayOfMonth}",
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkPrimary,
                                            )
                                            if (metricMode == ReturnMetricMode.RATE && day.returnBps != null) {
                                                Text(
                                                    text = String.format(Locale.US, "%+.1f%%", day.returnBps / 100.0),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.pnlColor(day.returnBps),
                                                    maxLines = 1,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            val buckets: List<ReturnPeriodBucket> = when (granularity) {
                ReturnGranularity.DAY -> current.days.reversed().map { d ->
                    ReturnPeriodBucket(
                        key = d.date,
                        label = d.date,
                        pnlMinor = d.pnlMinor,
                        returnBps = d.returnBps,
                        contributions = d.assetContributions,
                    )
                }
                ReturnGranularity.WEEK -> weeklyBuckets.take(12)
                ReturnGranularity.MONTH -> monthlyBuckets.take(12)
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                buckets.forEach { b ->
                    val isSel = b.key == selectedPeriodKey
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (isSel) colors.accentSoft else colors.elevated)
                            .border(
                                width = 1.dp,
                                color = if (isSel) colors.accentBorder else colors.border,
                                shape = RoundedCornerShape(10.dp),
                            )
                            .clickable {
                                selectedPeriodKey = b.key
                                if (granularity == ReturnGranularity.DAY) selectedDate = b.key
                            }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = b.label,
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Medium),
                            color = colors.inkPrimary,
                            modifier = Modifier.weight(1f),
                        )
                        if (metricMode == ReturnMetricMode.AMOUNT) {
                            PnlBadge(
                                bps = b.returnBps,
                                amountMinor = b.pnlMinor,
                                currency = currency,
                                privacyMasked = privacyMasked,
                            )
                        } else {
                            PnlBadge(bps = b.returnBps)
                        }
                    }
                }
            }
        }

        val inspectedBucket: ReturnPeriodBucket? = when (granularity) {
            ReturnGranularity.DAY -> {
                val d = current.days.firstOrNull { it.date == (selectedDate ?: selectedPeriodKey) }
                d?.let {
                    ReturnPeriodBucket(
                        key = it.date,
                        label = it.date,
                        pnlMinor = it.pnlMinor,
                        returnBps = it.returnBps,
                        contributions = it.assetContributions,
                    )
                }
            }
            ReturnGranularity.WEEK -> weeklyBuckets.firstOrNull { it.key == selectedPeriodKey } ?: weeklyBuckets.firstOrNull()
            ReturnGranularity.MONTH -> monthlyBuckets.firstOrNull { it.key == selectedPeriodKey } ?: monthlyBuckets.firstOrNull()
        }

        if (inspectedBucket != null) {
            Spacer(modifier = Modifier.height(10.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.elevated)
                    .border(1.dp, colors.border, RoundedCornerShape(12.dp))
                    .padding(12.dp)
                    .testTag("card_selected_period_contributions"),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = inspectedBucket.label,
                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    PnlBadge(
                        bps = inspectedBucket.returnBps,
                        amountMinor = inspectedBucket.pnlMinor,
                        currency = currency,
                        privacyMasked = privacyMasked,
                    )
                }

                if (inspectedBucket.contributions.isNotEmpty()) {
                    HorizontalDivider(color = colors.border)
                    Text(
                        text = if (isZh) "收益贡献明细（按基金 / 资产）" else "Return Contribution by Asset",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkSecondary,
                    )
                    inspectedBucket.contributions.take(8).forEach { contrib ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "${contrib.name} (${contrib.symbol})",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            MaskedAmountText(
                                amountMinor = contrib.pnlBaseMinor,
                                currency = currency,
                                privacyMasked = privacyMasked,
                                signed = true,
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.pnlColor(contrib.pnlBaseMinor),
                                animated = false,
                            )
                        }
                    }
                } else {
                    Text(
                        text = if (isZh) "该周期暂无单资产拆分记录（可查看上方归因瀑布图）。" else "No per-asset breakdown recorded for this period.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                }
            }
        }
    }
}
