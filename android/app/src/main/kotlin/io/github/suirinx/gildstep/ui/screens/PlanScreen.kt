package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.formatTargetWeightsHumanReadable
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedDcaFrequency
import io.github.suirinx.gildstep.ui.localizedTargetLevel
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.PlanViewModel
import java.time.LocalDate

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlanScreen(
    viewModel: PlanViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onOpenDataHealth: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var showAddGoalDialog by rememberSaveable { mutableStateOf(false) }
    var goalName by rememberSaveable { mutableStateOf("") }
    var goalAmount by rememberSaveable { mutableStateOf("") }
    var goalDate by rememberSaveable { mutableStateOf(LocalDate.now().plusYears(3).toString()) }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_plan"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = colors.canvas,
                    titleContentColor = colors.inkPrimary,
                ),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                        Icon(
                            imageVector = Icons.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(stringResource(R.string.plan_title)) },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Shortcut to 11-item Data Health Center
            item {
                val report = state.healthReport
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = colors.card,
                    border = BorderStroke(1.dp, colors.accentBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onOpenDataHealth),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 60.dp)
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(Icons.Rounded.HealthAndSafety, null, tint = colors.sageAccent)
                            Column {
                                Text(
                                    text = stringResource(R.string.health_title),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                                if (report != null) {
                                    Text(
                                        text = stringResource(R.string.health_score_summary, report.passedCount, report.totalCount),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkMuted,
                                    )
                                }
                            }
                        }
                        Icon(Icons.Rounded.ChevronRight, null, tint = colors.inkMuted)
                    }
                }
            }

            // Goals
            item {
                SectionCard(
                    title = stringResource(R.string.plan_goals_section),
                    trailing = {
                        IconButton(onClick = { showAddGoalDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.Add, contentDescription = null, tint = colors.accent)
                        }
                    },
                ) {
                    if (state.goals.isEmpty()) {
                        Text(
                            text = if (isZh) "暂无财务目标，点击右上角 + 添加目标。" else "No goals yet. Tap + to create a financial target.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.goals.forEachIndexed { idx, goal ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(goal.name, style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                    Text(goal.targetDate, style = GildstepType.tabularLabel, color = colors.inkMuted)
                                }
                                MaskedAmountText(
                                    amountMinor = goal.targetAmountMinor,
                                    currency = goal.currency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                )
                            }
                        }
                    }
                }
            }

            // DCA Plans
            item {
                SectionCard(title = stringResource(R.string.plan_dca_section)) {
                    if (state.dcaPlans.isEmpty()) {
                        Text(
                            text = if (isZh) "暂无定投计划。" else "No recurring investment plans configured.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.dcaPlans.forEach { plan ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (isZh) {
                                        "${localizedDcaFrequency(plan.frequency, true)} · 下次 ${plan.nextRunDate}"
                                    } else {
                                        "${localizedDcaFrequency(plan.frequency, false)} · Next ${plan.nextRunDate}"
                                    },
                                    color = colors.inkPrimary,
                                )
                                MaskedAmountText(
                                    amountMinor = plan.amountMinor,
                                    currency = plan.currency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.tableNumber,
                                )
                            }
                        }
                    }
                }
            }

            // Obligations
            item {
                SectionCard(title = stringResource(R.string.plan_obligations_section)) {
                    if (state.obligations.isEmpty()) {
                        Text(
                            text = if (isZh) "暂无固定账单或定期支出。" else "No recurring bills or obligations added.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.obligations.forEach { ob ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (isZh) "${ob.name}（每月 ${ob.dayOfMonth} 日）" else "${ob.name} (Day ${ob.dayOfMonth})",
                                    color = colors.inkPrimary,
                                )
                                MaskedAmountText(
                                    amountMinor = ob.amountMinor,
                                    currency = ob.currency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.tableNumber,
                                )
                            }
                        }
                    }
                }
            }

            // Rebalance Targets (`rebalance_targets`)
            item {
                SectionCard(title = stringResource(R.string.plan_rebalance_section)) {
                    if (state.rebalanceTargets.isEmpty()) {
                        Text(
                            text = if (isZh) "设置资产大类目标比例，自动提醒持仓偏离。" else "Set an asset-class target allocation to track portfolio drift.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = {
                                viewModel.saveRebalanceTarget(
                                    """{"equity_cn":3500,"equity_us":3500,"fixed_income":2000,"cash":1000}""",
                                    driftThresholdBps = 500,
                                )
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Text(if (isZh) "一键应用 70/30 均衡配置模板" else "Apply Balanced 70/30 Template")
                        }
                    } else {
                        state.rebalanceTargets.forEach { target ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${target.templateName ?: if (isZh) "自定义配置" else "Custom"} · ${localizedTargetLevel(target.targetLevel, isZh)}",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = formatTargetWeightsHumanReadable(target.targetWeightsJson, isZh),
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                StatusPill(
                                    text = "±${target.driftThresholdBps / 100}%",
                                    color = colors.accent,
                                    backgroundColor = colors.accentSoft,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showAddGoalDialog) {
        AlertDialog(
            onDismissRequest = { showAddGoalDialog = false },
            containerColor = colors.card,
            title = { Text(stringResource(R.string.plan_goals_section), color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = goalName,
                        onValueChange = { goalName = it },
                        label = { Text(if (isZh) "目标名称" else "Goal Name") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = goalAmount,
                        onValueChange = { goalAmount = it },
                        label = { Text(stringResource(R.string.field_amount)) },
                        visualTransformation = sensitiveInputVisualTransformation(privacyMasked),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = goalDate,
                        onValueChange = { goalDate = it },
                        label = { Text(stringResource(R.string.field_date)) },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val parsed = MoneyMath.parseMinorUnits(goalAmount, state.baseCurrency)
                        if (goalName.isNotBlank() && parsed is MoneyParseResult.Ok && parsed.value > 0L) {
                            viewModel.createGoal(
                                name = goalName,
                                category = "general",
                                targetMinor = parsed.value,
                                currency = state.baseCurrency,
                                targetDate = goalDate.trim(),
                            )
                            goalName = ""
                            goalAmount = ""
                            showAddGoalDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddGoalDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}
