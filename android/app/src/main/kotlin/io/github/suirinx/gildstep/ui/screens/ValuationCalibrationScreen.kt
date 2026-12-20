package io.github.suirinx.gildstep.ui.screens

import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import java.time.LocalDate
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Round 5 Batch 3: **估值误差复盘与组合校准** Screen.
 *
 * - Displays ONLY real persisted estimate-vs-official residual observations (zero synthetic samples).
 * - Enforces the `>= 10` sample gate before enabling automatic per-fund bias calibration.
 * - Includes the expandable **`组合与校准` Diagnostic Accordion** inspecting coverage, calibration eligibility,
 *   and manual disclosure overrides.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ValuationCalibrationScreen(
    viewModel: MarketHubViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    var diagnosticExpanded by rememberSaveable { mutableStateOf(false) }
    var showAddObsDialog by rememberSaveable { mutableStateOf(false) }
    var obsFundCode by rememberSaveable { mutableStateOf(state.heldFundCodes.firstOrNull().orEmpty()) }
    var obsDate by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var obsEstPct by rememberSaveable { mutableStateOf("") }
    var obsOfficialPct by rememberSaveable { mutableStateOf("") }

    val stats = state.qdiiDeviationStats
    val minSamples = MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES
    val groupedByFund = state.persistedDeviations.groupBy { it.fundCode.uppercase() }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_valuation_calibration"),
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
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(if (isZh) "估值误差复盘与组合校准" else "Valuation Deviation & Calibration") },
                actions = {
                    IconButton(
                        onClick = { showAddObsDialog = true },
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("btn_add_deviation_sample"),
                    ) {
                        Icon(Icons.Rounded.Add, contentDescription = if (isZh) "登记核验样本" else "Log sample", tint = colors.accent)
                    }
                },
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
            // Overall Residual KPI Summary
            item {
                SectionCard(
                    title = if (isZh) "历史估算误差统计（真实持久化样本）" else "Persisted Estimate Deviation Stats",
                    borderColor = colors.accentBorder,
                ) {
                    if (stats == null || stats.sampleCount == 0) {
                        Text(
                            text = if (isZh) {
                                "尚未记录任何“参考估值 vs 官方净值”真实核验样本。系统绝不伪造历史误差曲线；可点击右上角 + 登记每日官方净值发布后的真实偏差。"
                            } else {
                                "No real estimate-vs-official observations recorded yet. Tap + to record verified residuals once official NAVs publish."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            CalibrationKpiBox(
                                label = if (isZh) "真实样本数" else "Samples",
                                value = "${stats.sampleCount}",
                                modifier = Modifier.weight(1f),
                            )
                            CalibrationKpiBox(
                                label = if (isZh) "平均误差 MAE" else "MAE",
                                value = "${"%.2f".format(stats.meanAbsoluteErrorBps / 100.0)}%",
                                modifier = Modifier.weight(1f),
                            )
                            CalibrationKpiBox(
                                label = if (isZh) "均值偏置 Bias" else "Bias",
                                value = PrivacyFormatters.formatReturnBps(stats.biasBps),
                                modifier = Modifier.weight(1f),
                            )
                            CalibrationKpiBox(
                                label = if (isZh) "±0.5% 命中" else "≤50bp Hit",
                                value = "${stats.within50BpsHitRatePercent}%",
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }

            // Expandable `组合与校准` Diagnostic Accordion
            item {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = colors.card,
                    border = BorderStroke(1.dp, colors.border),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("accordion_portfolio_calibration"),
                ) {
                    Column(modifier = Modifier.padding(14.dp)) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { diagnosticExpanded = !diagnosticExpanded }
                                .padding(vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (isZh) "组合与校准诊断面板" else "Portfolio & Calibration Diagnostics",
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = if (isZh) "展开查看估算覆盖率、样本门控状态与手动重仓校准" else "Expand for coverage, sample gate & disclosure diagnostics",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                            Icon(
                                imageVector = if (diagnosticExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                contentDescription = null,
                                tint = colors.inkMuted,
                            )
                        }

                        AnimatedVisibility(visible = diagnosticExpanded) {
                            Column(
                                modifier = Modifier.padding(top = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                HorizontalDivider(color = colors.border)
                                val summary = state.qdiiPortfolioSummary
                                val totalCount = summary?.cards?.size ?: 0
                                val coveredCount = (totalCount - (summary?.unavailableFundCount ?: 0)).coerceAtLeast(0)
                                DiagnosticRow(
                                    label = if (isZh) "持仓基金参考估值覆盖" else "Fund Valuation Coverage",
                                    value = "$coveredCount/$totalCount",
                                )
                                DiagnosticRow(
                                    label = if (isZh) "自动偏置校准门控阈值" else "Calibration Gate",
                                    value = if (isZh) "每只基金 >= $minSamples 期真实样本" else ">= $minSamples real samples / fund",
                                )
                                DiagnosticRow(
                                    label = if (isZh) "已开启自动校准基金" else "Calibrated Funds",
                                    value = "${state.calibratedFundCodes.size}",
                                )
                                DiagnosticRow(
                                    label = if (isZh) "手动校准重仓披露覆盖" else "Manual Disclosure Overrides",
                                    value = "${state.manualFundOverrides.size}",
                                )
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    val canGlobalCal = (stats?.sampleCount ?: 0) >= minSamples
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (isZh) "组合级历史偏置校准" else "Portfolio-Wide Bias Calibration",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.inkPrimary,
                                        )
                                        Text(
                                            text = if (canGlobalCal) {
                                                if (isZh) "已满足 >= $minSamples 样本条件" else "Eligible (>= $minSamples samples)"
                                            } else {
                                                if (isZh) "还差 ${minSamples - (stats?.sampleCount ?: 0)} 期真实样本解锁" else "${minSamples - (stats?.sampleCount ?: 0)} more real samples required"
                                            },
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    Switch(
                                        checked = state.qdiiBiasCalibrationEnabled,
                                        enabled = canGlobalCal,
                                        onCheckedChange = { viewModel.toggleQdiiBiasCalibration() },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Per-Fund >= 10-Sample Gated Auto-Calibration Controls
            if (groupedByFund.isNotEmpty()) {
                item {
                    SectionCard(title = if (isZh) "单基金校准开关（>=10 样本门控）" else "Per-Fund Calibration (>=10 Gate)") {
                        groupedByFund.entries.forEachIndexed { idx, (code, list) ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                            val eligible = list.size >= minSamples
                            val mae = list.map { abs(it.deviationBps) }.average().roundToInt()
                            val bias = list.map { it.deviationBps }.average().roundToInt()
                            val isEnabled = code in state.calibratedFundCodes && eligible
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${list.first().fundName} ($code)",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = if (isZh) {
                                            "样本 ${list.size}/$minSamples · MAE ${"%.2f".format(mae / 100.0)}% · Bias ${PrivacyFormatters.formatReturnBps(bias)}"
                                        } else {
                                            "Samples ${list.size}/$minSamples · MAE ${"%.2f".format(mae / 100.0)}% · Bias ${PrivacyFormatters.formatReturnBps(bias)}"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                Switch(
                                    checked = isEnabled,
                                    enabled = eligible,
                                    onCheckedChange = { viewModel.toggleFundCalibration(code) },
                                    modifier = Modifier.testTag("switch_calibrate_$code"),
                                )
                            }
                        }
                    }
                }

                // Recent Residual Rows
                item {
                    Text(
                        text = if (isZh) "近期核验残差记录" else "Recent Residual Observations",
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.inkSecondary,
                    )
                }
                items(state.persistedDeviations.take(25), key = { it.id }) { obs ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${obs.fundName} (${obs.fundCode})",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = "${obs.tradeDate} · ${if (isZh) "估" else "Est"} ${PrivacyFormatters.formatReturnBps(obs.estimatedChangeBps)} / ${if (isZh) "实" else "Act"} ${PrivacyFormatters.formatReturnBps(obs.officialChangeBps)}",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkMuted,
                                )
                            }
                            StatusPill(
                                text = PrivacyFormatters.formatReturnBps(obs.deviationBps),
                                color = if (abs(obs.deviationBps) <= 50) colors.statusOk else colors.statusWarn,
                                backgroundColor = if (abs(obs.deviationBps) <= 50) colors.statusOkSoft else colors.statusWarnSoft,
                            )
                        }
                    }
                }
            }
        }
    }

    if (showAddObsDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showAddObsDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "登记官方净值核验样本" else "Log Estimate vs Official Sample", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = obsFundCode,
                        onValueChange = { obsFundCode = it },
                        label = { Text(if (isZh) "基金代码（如 016532）" else "Fund Code") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = obsDate,
                        onValueChange = { obsDate = it },
                        label = { Text(if (isZh) "交易日期 (YYYY-MM-DD)" else "Trade Date (YYYY-MM-DD)") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = obsEstPct,
                        onValueChange = { obsEstPct = it },
                        label = { Text(if (isZh) "当日估算涨跌幅 %（如 1.25）" else "Estimated Change %") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = obsOfficialPct,
                        onValueChange = { obsOfficialPct = it },
                        label = { Text(if (isZh) "官方实际涨跌幅 %（如 1.18）" else "Official Change %") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val estBps = obsEstPct.trim().toDoubleOrNull()?.times(100.0)?.roundToInt()
                        val offBps = obsOfficialPct.trim().toDoubleOrNull()?.times(100.0)?.roundToInt()
                        if (obsFundCode.isNotBlank() && estBps != null && offBps != null) {
                            val name = state.qdiiQuotas.firstOrNull {
                                it.fundCode.equals(obsFundCode.trim(), ignoreCase = true)
                            }?.displayName(isZh) ?: obsFundCode.trim()
                            viewModel.recordValuationDeviationObservation(
                                fundCode = obsFundCode.trim(),
                                fundName = name,
                                tradeDate = obsDate.trim().ifBlank { LocalDate.now().toString() },
                                estimatedChangeBps = estBps,
                                officialChangeBps = offBps,
                            )
                            obsEstPct = ""
                            obsOfficialPct = ""
                            showAddObsDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddObsDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun CalibrationKpiBox(label: String, value: String, modifier: Modifier = Modifier) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(8.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Spacer(modifier = Modifier.height(3.dp))
            Text(value, style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold), color = colors.inkPrimary)
        }
    }
}

@Composable
private fun DiagnosticRow(label: String, value: String) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
        Text(value, style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold), color = colors.inkPrimary)
    }
}
