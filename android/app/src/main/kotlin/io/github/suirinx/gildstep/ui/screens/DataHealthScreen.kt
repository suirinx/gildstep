package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.ledger.HealthCheckId
import io.github.suirinx.gildstep.domain.ledger.HealthCheckItem
import io.github.suirinx.gildstep.domain.ledger.HealthSeverity
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.PlanViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DataHealthScreen(
    viewModel: PlanViewModel,
    isZh: Boolean,
    onBack: () -> Unit,
    onOpenConflicts: () -> Unit,
    onOpenSync: () -> Unit,
    onOpenHoldings: () -> Unit = {},
    onOpenLedger: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val report = state.healthReport

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_data_health"),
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
                title = { Text(stringResource(R.string.health_title)) },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.isRepairing) {
                item {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = colors.accent,
                        trackColor = colors.elevated,
                    )
                }
            }
            if (report != null) {
                item {
                    SectionCard(borderColor = colors.accentBorder) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column {
                                Text(
                                    text = "${report.score} / 100",
                                    style = GildstepType.heroAmount,
                                    color = if (report.score >= 85) colors.statusOk else colors.accent,
                                )
                                Text(
                                    text = stringResource(R.string.health_score_summary, report.passedCount, report.totalCount),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                            StatusPill(
                                text = if (isZh) "${report.totalCount} 项检查" else "${report.totalCount} Checks",
                                color = colors.accent,
                                backgroundColor = colors.accentSoft,
                            )
                        }
                    }
                }

                items(report.checks, key = { it.id.name }) { check ->
                    HealthCheckCard(
                        item = check,
                        isZh = isZh,
                        onPrimaryAction = {
                            when (check.id) {
                                HealthCheckId.MISSING_PRICE, HealthCheckId.STALE_FX -> viewModel.repairQuotesAndFxNow()
                                HealthCheckId.SYNC_CONFLICTS -> onOpenConflicts()
                                HealthCheckId.BACKUP_STALE_OR_MISSING -> viewModel.runManualLocalBackupNow()
                                HealthCheckId.DATABASE_ANOMALY -> onOpenSync()
                                HealthCheckId.MISSING_COST_BASIS -> onOpenHoldings()
                                HealthCheckId.DUPLICATE_IMPORT,
                                HealthCheckId.UNPAIRED_TRANSFER,
                                HealthCheckId.PENDING_OTC_FUND_NAV,
                                HealthCheckId.BALANCE_MISMATCH,
                                HealthCheckId.UNCONFIRMED_CORPORATE_ACTION,
                                -> onOpenLedger()
                            }
                        },
                        onDismiss = { viewModel.dismissHealthCheck(check.id) },
                    )
                }
            }
        }
    }
}

@Composable
private fun HealthCheckCard(
    item: HealthCheckItem,
    isZh: Boolean,
    onPrimaryAction: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    var showDetail by remember(item.id) { mutableStateOf(false) }

    val (icon, tint, soft) = when (item.severity) {
        HealthSeverity.OK -> Triple(Icons.Rounded.CheckCircle, colors.statusOk, colors.statusOkSoft)
        HealthSeverity.WARN -> Triple(Icons.Rounded.WarningAmber, colors.statusWarn, colors.statusWarnSoft)
        HealthSeverity.CRITICAL -> Triple(Icons.Rounded.ErrorOutline, colors.statusDanger, colors.statusDangerSoft)
    }

    SectionCard(
        borderColor = if (item.severity == HealthSeverity.CRITICAL) colors.statusDanger.copy(alpha = 0.5f) else colors.border,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(imageVector = icon, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isZh) item.titleZh else item.titleEn,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.inkPrimary,
                )
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = if (isZh) item.summaryZh else item.summaryEn,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            }
            if (item.issueCount > 0) {
                StatusPill(text = "${item.issueCount}", color = tint, backgroundColor = soft)
            }
        }

        if (item.severity != HealthSeverity.OK) {
            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = onPrimaryAction,
                    modifier = Modifier.heightIn(min = 48.dp),
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Text(if (isZh) item.actionLabelZh else item.actionLabelEn)
                }
                if (item.id != HealthCheckId.DATABASE_ANOMALY) {
                    TextButton(
                        onClick = onDismiss,
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(if (isZh) "暂不提醒" else "Dismiss", color = colors.inkMuted)
                    }
                }
                if (!item.technicalDetail.isNullOrBlank()) {
                    TextButton(
                        onClick = { showDetail = !showDetail },
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(if (isZh) "详情" else "Details", color = colors.inkSecondary)
                    }
                }
            }
        }

        if (showDetail && !item.technicalDetail.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = item.technicalDetail,
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
            )
        }
    }
}
