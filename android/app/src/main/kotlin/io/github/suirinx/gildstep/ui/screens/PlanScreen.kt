package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.EventRepeat
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.MobileProjectionGoalSummaryItem
import io.github.suirinx.gildstep.model.MobileProjectionObligationItem
import io.github.suirinx.gildstep.model.MobileProjectionResearchBriefItem
import io.github.suirinx.gildstep.model.MobileProjectionXraySummary
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.GildstepUiState
import kotlin.math.roundToInt

@Composable
fun PlanScreen(
    uiState: GildstepUiState,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val base = uiState.portfolio.baseProjection

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("screen_plan"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "plan_header") {
            Text(
                text = stringResource(R.string.nav_plan),
                style = MaterialTheme.typography.headlineSmall,
                color = colors.inkPrimary,
            )
        }

        // 1. Upcoming 30-Day Obligations / Credit Card Bills
        item(key = "obligations_card") {
            ObligationsSectionCard(
                obligations = base.obligationsUpcoming,
                privacyMasked = uiState.privacyMasked,
            )
        }

        // 2. Wealth Goals Progress
        item(key = "goals_card") {
            GoalsSectionCard(
                goals = base.goalsSummary.orEmpty(),
                privacyMasked = uiState.privacyMasked,
            )
        }

        // 3. Portfolio X-Ray Score Card
        base.xraySummary?.let { xray ->
            item(key = "xray_card") {
                XraySectionCard(xray = xray)
            }
        }

        // 4. Redacted AI Research Briefs
        item(key = "research_card") {
            ResearchBriefsSectionCard(
                briefs = base.latestResearchBriefs.orEmpty(),
            )
        }

        item(key = "bottom_spacer") {
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

@Composable
private fun ObligationsSectionCard(
    obligations: List<MobileProjectionObligationItem>,
    privacyMasked: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        modifier = Modifier.testTag("card_obligations"),
        title = stringResource(R.string.plan_obligations_title),
    ) {
        if (obligations.isEmpty()) {
            Text(
                text = stringResource(R.string.plan_obligations_empty),
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                obligations.forEachIndexed { idx, item ->
                    if (idx > 0) HorizontalDivider(color = colors.border)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        val isCard = item.kind == "credit_card_statement"
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (item.isOverdue) colors.statusDangerSoft else colors.elevated),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                imageVector = if (isCard) Icons.Rounded.CreditCard else Icons.Rounded.EventRepeat,
                                contentDescription = null,
                                tint = if (item.isOverdue) colors.statusDanger else colors.accent,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = item.title,
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(modifier = Modifier.height(2.dp))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = stringResource(R.string.plan_obligation_due, item.dueDate),
                                    style = GildstepType.tabularLabel,
                                    color = if (item.isOverdue) colors.statusDanger else colors.inkMuted,
                                )
                                StatusPill(
                                    text = stringResource(
                                        if (isCard) R.string.plan_obligation_card else R.string.plan_obligation_recurring,
                                    ),
                                    color = colors.inkSecondary,
                                    backgroundColor = colors.elevated,
                                )
                                if (item.isOverdue) {
                                    StatusPill(
                                        text = stringResource(R.string.plan_obligation_overdue),
                                        color = colors.statusDanger,
                                        backgroundColor = colors.statusDangerSoft,
                                    )
                                }
                            }
                        }
                        MaskedAmountText(
                            amountMinor = item.remainingMinor,
                            currency = item.currency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = if (item.isOverdue) colors.statusDanger else colors.inkPrimary,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun GoalsSectionCard(
    goals: List<MobileProjectionGoalSummaryItem>,
    privacyMasked: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        modifier = Modifier.testTag("card_wealth_goals"),
        title = stringResource(R.string.plan_goals_title),
    ) {
        if (goals.isEmpty()) {
            Text(
                text = stringResource(R.string.plan_goals_empty),
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                goals.forEach { goal ->
                    val progress = if (goal.targetMinor > 0L) {
                        (goal.currentMinor.toFloat() / goal.targetMinor.toFloat()).coerceIn(0f, 1f)
                    } else {
                        0f
                    }
                    val pct = (progress * 100f).roundToInt()

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.elevated)
                            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = goal.name,
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                                modifier = Modifier.weight(1f),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "$pct%",
                                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.Bold),
                                color = colors.accent,
                            )
                        }

                        // Clean linear progress track
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(8.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(colors.border),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(progress)
                                    .height(8.dp)
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(colors.accent),
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            val curStr = PrivacyFormatters.formatMinorCurrency(goal.currentMinor, goal.currency, privacyMasked)
                            val tgtStr = PrivacyFormatters.formatMinorCurrency(goal.targetMinor, goal.currency, privacyMasked)
                            Text(
                                text = stringResource(R.string.plan_goal_progress_pair, curStr, tgtStr),
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                            )
                            if (!goal.targetDate.isNullOrBlank()) {
                                Text(
                                    text = stringResource(R.string.plan_goal_target_date, goal.targetDate),
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun XraySectionCard(
    xray: MobileProjectionXraySummary,
) {
    val colors = GildstepThemeTokens.colors
    val scoreColor = when {
        xray.score >= 80 -> colors.statusOk
        xray.score >= 60 -> colors.statusWarn
        else -> colors.statusDanger
    }

    SectionCard(
        modifier = Modifier.testTag("card_xray_score"),
        title = stringResource(R.string.plan_xray_title),
        trailing = {
            StatusPill(
                text = stringResource(R.string.plan_xray_passed, xray.passedCount, xray.totalCount),
                color = scoreColor,
                backgroundColor = scoreColor.copy(alpha = 0.14f),
            )
        },
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Box(
                modifier = Modifier.size(86.dp),
                contentAlignment = Alignment.Center,
            ) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val strokeW = 9.dp.toPx()
                    val pad = strokeW / 2f
                    val arcSize = Size(size.width - strokeW, size.height - strokeW)
                    drawArc(
                        color = colors.border,
                        startAngle = 135f,
                        sweepAngle = 270f,
                        useCenter = false,
                        topLeft = Offset(pad, pad),
                        size = arcSize,
                        style = Stroke(width = strokeW, cap = StrokeCap.Round),
                    )
                    val sweep = (xray.score.coerceIn(0, 100) / 100f) * 270f
                    drawArc(
                        color = scoreColor,
                        startAngle = 135f,
                        sweepAngle = sweep,
                        useCenter = false,
                        topLeft = Offset(pad, pad),
                        size = arcSize,
                        style = Stroke(width = strokeW, cap = StrokeCap.Round),
                    )
                }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = "${xray.score}",
                        style = GildstepType.metricValue.copy(fontWeight = FontWeight.Bold),
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = stringResource(R.string.plan_xray_score_unit),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (xray.topWarnings.isEmpty()) {
                    Text(
                        text = stringResource(R.string.plan_xray_no_warnings),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusOk,
                    )
                } else {
                    xray.topWarnings.forEach { warn ->
                        val isHigh = warn.severity.equals("error", ignoreCase = true) ||
                            warn.severity.equals("high", ignoreCase = true)
                        val warnColor = if (isHigh) colors.statusDanger else colors.statusWarn
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = warnColor,
                                modifier = Modifier
                                    .padding(top = 2.dp)
                                    .size(16.dp),
                            )
                            Text(
                                text = warn.title,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ResearchBriefsSectionCard(
    briefs: List<MobileProjectionResearchBriefItem>,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        modifier = Modifier.testTag("card_research_briefs"),
        title = stringResource(R.string.plan_research_title),
    ) {
        // Explicit reference-only disclaimer
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.elevated)
                .border(1.dp, colors.border, RoundedCornerShape(10.dp))
                .padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Icon(
                imageVector = Icons.Rounded.Info,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier
                    .padding(top = 1.dp)
                    .size(16.dp),
            )
            Text(
                text = stringResource(R.string.plan_research_disclaimer),
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
            )
        }

        Spacer(modifier = Modifier.height(12.dp))

        if (briefs.isEmpty()) {
            Text(
                text = stringResource(R.string.plan_research_empty),
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                briefs.forEach { brief ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.elevated.copy(alpha = 0.65f))
                            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (!brief.symbol.isNullOrBlank()) {
                                    StatusPill(
                                        text = brief.symbol,
                                        color = colors.accent,
                                        backgroundColor = colors.accentSoft,
                                    )
                                }
                                brief.stance?.let { stance ->
                                    val (labelRes, stColor, stBg) = when (stance.lowercase()) {
                                        "constructive", "bullish" -> Triple(
                                            R.string.stance_constructive,
                                            colors.statusOk,
                                            colors.statusOkSoft,
                                        )

                                        "cautious", "defensive", "bearish" -> Triple(
                                            R.string.stance_cautious,
                                            colors.statusWarn,
                                            colors.statusWarnSoft,
                                        )

                                        else -> Triple(
                                            R.string.stance_neutral,
                                            colors.inkSecondary,
                                            colors.subtle,
                                        )
                                    }
                                    StatusPill(
                                        text = stringResource(labelRes),
                                        color = stColor,
                                        backgroundColor = stBg,
                                    )
                                }
                            }
                            Text(
                                text = brief.createdAt.take(10),
                                style = GildstepType.tabularLabel,
                                color = colors.inkMuted,
                            )
                        }

                        Text(
                            text = brief.title,
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = brief.summary,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }
        }
    }
}
