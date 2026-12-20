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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Backup
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Restore
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.ledger.HealthCheckId
import io.github.suirinx.gildstep.domain.ledger.HealthCheckItem
import io.github.suirinx.gildstep.domain.ledger.HealthSeverity
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.localizedMarketDataSourcePreference
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.PlanViewModel

private enum class HealthRepairSheetKind {
    MISSING_PRICE,
    STALE_FX,
    MISSING_COST_BASIS,
    DATABASE_RECOVERY,
}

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
    onOpenLedgerFiltered: (label: String, eventType: String?, affectedIds: List<String>) -> Unit = { _, _, _ -> onOpenLedger() },
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isAppLocked = LocalAppLocked.current
    val report = state.healthReport
    val snackbarHostState = remember { SnackbarHostState() }
    var activeRepairSheet by rememberSaveable { mutableStateOf<HealthRepairSheetKind?>(null) }

    val formattedStatusMessage = remember(state.statusMessage, isZh) {
        formatHealthStatusMessage(state.statusMessage, isZh)
    }

    LaunchedEffect(state.statusMessage) {
        val msg = formatHealthStatusMessage(state.statusMessage, isZh)
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
        }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .testTag("screen_data_health"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        snackbarHost = { SnackbarHost(snackbarHostState) },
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
            if (!formattedStatusMessage.isNullOrBlank()) {
                item(key = "health_status_banner") {
                    val isErr = state.statusMessage?.startsWith("ERROR:") == true ||
                        state.statusMessage?.startsWith("INTEGRITY_FAIL:") == true
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (isErr) colors.statusDangerSoft else colors.statusOkSoft,
                        border = BorderStroke(1.dp, (if (isErr) colors.statusDanger else colors.statusOk).copy(alpha = 0.45f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("banner_health_status"),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = formattedStatusMessage,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { viewModel.clearStatusMessage() }) {
                                Text(stringResource(R.string.action_close), color = colors.accent)
                            }
                        }
                    }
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
                                    text = pluralStringResource(R.plurals.health_score_summary, report.totalCount, report.passedCount, report.totalCount),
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
                                HealthCheckId.MISSING_PRICE -> activeRepairSheet = HealthRepairSheetKind.MISSING_PRICE
                                HealthCheckId.STALE_FX -> activeRepairSheet = HealthRepairSheetKind.STALE_FX
                                HealthCheckId.MISSING_COST_BASIS -> activeRepairSheet = HealthRepairSheetKind.MISSING_COST_BASIS
                                HealthCheckId.SYNC_CONFLICTS -> onOpenConflicts()
                                HealthCheckId.BACKUP_STALE_OR_MISSING -> viewModel.runManualLocalBackupNow()
                                // Round 7 Wave 2: NEVER route DATABASE_ANOMALY to onOpenSync()! Open Database Recovery & Integrity Sheet!
                                HealthCheckId.DATABASE_ANOMALY -> activeRepairSheet = HealthRepairSheetKind.DATABASE_RECOVERY
                                HealthCheckId.DUPLICATE_IMPORT -> onOpenLedgerFiltered(
                                    if (isZh) "疑似重复录入" else "Suspected Duplicates",
                                    null,
                                    check.affectedIds,
                                )
                                HealthCheckId.UNPAIRED_TRANSFER -> onOpenLedgerFiltered(
                                    if (isZh) "未配对转账" else "Unpaired Transfers",
                                    "TRANSFER_INTERNAL",
                                    check.affectedIds,
                                )
                                HealthCheckId.PENDING_OTC_FUND_NAV -> onOpenLedgerFiltered(
                                    if (isZh) "场外基金待确认" else "Pending OTC NAV",
                                    "FUND_SUBSCRIBE_PENDING",
                                    check.affectedIds,
                                )
                                HealthCheckId.BALANCE_MISMATCH -> onOpenLedgerFiltered(
                                    if (isZh) "余额差异账户" else "Balance Mismatch",
                                    null,
                                    check.affectedIds,
                                )
                                HealthCheckId.UNCONFIRMED_CORPORATE_ACTION -> onOpenLedgerFiltered(
                                    if (isZh) "待确认公司行动" else "Unconfirmed Corp Actions",
                                    "CORPORATE_ACTION",
                                    check.affectedIds,
                                )
                            }
                        },
                        onDismiss = { viewModel.dismissHealthCheck(check.id) },
                    )
                }
            }
        }
    }

    // Actionable Repair BottomSheets for MISSING_PRICE, STALE_FX, MISSING_COST_BASIS, DATABASE_ANOMALY
    activeRepairSheet?.takeIf { !isAppLocked }?.let { kind ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { activeRepairSheet = null },
            sheetState = sheetState,
            containerColor = colors.card,
        ) {
            when (kind) {
                HealthRepairSheetKind.MISSING_PRICE -> {
                    val priceDrafts = remember { mutableStateMapOf<String, String>() }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = if (isZh) "缺失行情价一键修复" else "Repair Missing Market Prices",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = if (isZh) {
                                "当前数据源：${localizedMarketDataSourcePreference(state.activeDataSourcePreference, true)}。可以刷新行情、换个来源，或手动填写参考价。"
                            } else {
                                "Active source: ${localizedMarketDataSourcePreference(state.activeDataSourcePreference, false)}. Retry live fetch, switch provider, or enter a manual price."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = { viewModel.repairQuotesAndFxNow() },
                                enabled = !state.isRepairing,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .testTag("btn_health_retry_quotes"),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(if (isZh) "一键重新拉取" else "Retry Fetch", maxLines = 1)
                            }
                            OutlinedButton(
                                onClick = { viewModel.switchDataSourceAndRetryQuotes() },
                                enabled = !state.isRepairing,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .testTag("btn_health_switch_source_retry"),
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, colors.accentBorder),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                            ) {
                                Icon(Icons.Rounded.SwapHoriz, null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(if (isZh) "切换源重试" else "Switch Source", maxLines = 1)
                            }
                        }

                        HorizontalDivider(color = colors.border)

                        if (state.missingPriceHoldings.isEmpty()) {
                            Text(
                                text = if (isZh) "全部持仓均已拥有有效行情价！" else "All holdings now have valid market prices!",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.statusOk,
                            )
                        } else {
                            state.missingPriceHoldings.take(8).forEach { h ->
                                val draft = priceDrafts[h.assetId] ?: ""
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    OutlinedTextField(
                                        value = draft,
                                        onValueChange = { priceDrafts[h.assetId] = it },
                                        label = { Text("${h.name} (${h.symbol} · ${h.currency})") },
                                        placeholder = { Text(if (isZh) "输入最新单价" else "Enter price") },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                        singleLine = true,
                                        colors = gildstepFieldColors(),
                                        modifier = Modifier.weight(1f),
                                    )
                                    Button(
                                        onClick = { viewModel.saveManualQuotePrice(h, draft) },
                                        enabled = draft.isNotBlank(),
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                    ) {
                                        Text(stringResource(R.string.action_save))
                                    }
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }

                HealthRepairSheetKind.STALE_FX -> {
                    val fxDrafts = remember { mutableStateMapOf<String, String>() }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = if (isZh) "汇率缺失 / 过期修复" else "Repair Missing or Stale FX",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        Button(
                            onClick = { viewModel.repairQuotesAndFxNow() },
                            enabled = !state.isRepairing,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "立即联网更新全部汇率" else "Refresh All FX Rates Online")
                        }
                        HorizontalDivider(color = colors.border)
                        if (state.staleFxPairs.isEmpty()) {
                            Text(
                                text = if (isZh) "全部外币汇率均在有效期内！" else "All FX rates are fresh!",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.statusOk,
                            )
                        } else {
                            state.staleFxPairs.forEach { pair ->
                                val draft = fxDrafts[pair] ?: ""
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    OutlinedTextField(
                                        value = draft,
                                        onValueChange = { fxDrafts[pair] = it },
                                        label = { Text("$pair (${if (isZh) "手动汇率" else "Manual FX"})") },
                                        placeholder = { Text("7.25") },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                        singleLine = true,
                                        colors = gildstepFieldColors(),
                                        modifier = Modifier.weight(1f),
                                    )
                                    Button(
                                        onClick = { viewModel.saveManualFxRate(pair, draft) },
                                        enabled = draft.isNotBlank(),
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                    ) {
                                        Text(stringResource(R.string.action_save))
                                    }
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }

                HealthRepairSheetKind.MISSING_COST_BASIS -> {
                    val costDrafts = remember { mutableStateMapOf<String, String>() }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = if (isZh) "补录持仓买入均价" else "Fill Missing Cost Basis",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = if (isZh) "录入成本均价后将立即重新计算浮盈与收益率，不扣减账户现金。" else "Updates cost basis and recalculates unrealized P&L with zero cash impact.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        if (state.missingCostHoldings.isEmpty()) {
                            Text(
                                text = if (isZh) "全部持仓均已完整记录成本均价！" else "All holdings have complete cost basis!",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.statusOk,
                            )
                        } else {
                            state.missingCostHoldings.take(8).forEach { h ->
                                val draft = costDrafts[h.assetId] ?: ""
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    OutlinedTextField(
                                        value = draft,
                                        onValueChange = { costDrafts[h.assetId] = it },
                                        label = { Text("${h.name} (${h.symbol} · ${h.currency})") },
                                        placeholder = { Text(if (isZh) "输入买入均价" else "Avg cost") },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                        singleLine = true,
                                        colors = gildstepFieldColors(),
                                        modifier = Modifier.weight(1f),
                                    )
                                    Button(
                                        onClick = { viewModel.repairMissingCostBasis(h, draft) },
                                        enabled = draft.isNotBlank(),
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                    ) {
                                        Text(stringResource(R.string.action_save))
                                    }
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }

                HealthRepairSheetKind.DATABASE_RECOVERY -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = if (isZh) "数据库完整性核查与本地恢复" else "Database Integrity & Local Recovery",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = if (isZh) {
                                "在隔离副本上运行 SQLite PRAGMA integrity_check 与外键核查，绝不破坏原始文件；支持从本地自动快照一键恢复。"
                            } else {
                                "Runs isolated-copy integrity & foreign-key verification without mutating active files; supports restoring from local auto-backups."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = { viewModel.runDatabaseIntegrityCheck() },
                                enabled = !state.isRepairing,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .testTag("btn_health_run_integrity"),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Text(if (isZh) "运行完整性检查" else "Run Integrity Check", maxLines = 1)
                            }
                            OutlinedButton(
                                onClick = { viewModel.runManualLocalBackupNow() },
                                enabled = !state.isRepairing,
                                modifier = Modifier.weight(1f).heightIn(min = 44.dp),
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, colors.accentBorder),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                            ) {
                                Icon(Icons.Rounded.Backup, null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(if (isZh) "创建本地快照" else "Backup Now", maxLines = 1)
                            }
                        }
                        state.dbIntegrityDetail?.let { detail ->
                            val nice = formatHealthStatusMessage(detail, isZh) ?: detail
                            Text(
                                text = nice,
                                style = MaterialTheme.typography.bodySmall,
                                color = if (detail.startsWith("INTEGRITY_OK")) colors.statusOk else colors.statusDanger,
                            )
                        }
                        HorizontalDivider(color = colors.border)
                        Text(
                            text = if (isZh) "本地自动快照备份 (${state.localAutoBackups.size})" else "Local Auto Backups (${state.localAutoBackups.size})",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.inkMuted,
                        )
                        if (state.localAutoBackups.isEmpty()) {
                            Text(
                                text = if (isZh) "暂无本地自动快照，可点击上方按钮立即创建。" else "No local snapshots yet. Tap Backup Now above.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        } else {
                            state.localAutoBackups.take(5).forEach { file ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(file.name, style = GildstepType.tabularLabel, color = colors.inkPrimary)
                                        Text("${(file.length() / 1024L).coerceAtLeast(1L)} KB", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                                    }
                                    if (file.name.endsWith(".sqlite.bak")) {
                                        OutlinedButton(
                                            onClick = { viewModel.restoreFromLocalBackup(file) },
                                            enabled = !state.isRepairing,
                                            modifier = Modifier.heightIn(min = 40.dp),
                                            shape = RoundedCornerShape(10.dp),
                                            border = BorderStroke(1.dp, colors.accentBorder),
                                        ) {
                                            Icon(Icons.Rounded.Restore, null, tint = colors.accent, modifier = Modifier.size(16.dp))
                                            Spacer(modifier = Modifier.width(4.dp))
                                            Text(if (isZh) "恢复" else "Restore", color = colors.accent)
                                        }
                                    }
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }
            }
        }
    }
}

private fun formatHealthStatusMessage(raw: String?, isZh: Boolean): String? {
    if (raw.isNullOrBlank()) return null
    val parts = raw.split(":")
    return when {
        raw.startsWith("QUOTES_REFRESHED:") -> {
            val q = parts.getOrNull(1) ?: "0"
            val f = parts.getOrNull(2)?.toIntOrNull() ?: 0
            val fx = parts.getOrNull(3) ?: "0"
            if (isZh) {
                "刷新完成：更新 $q 项行情、$fx 组汇率" + if (f > 0) "（仍有 $f 项暂无报价，可切源重试或手动填价）" else "。"
            } else {
                "Refreshed $q quote(s) and $fx FX pair(s)" + if (f > 0) " ($f still unavailable; switch source or enter manually)." else "."
            }
        }
        raw == "BACKUP_OK" -> if (isZh) "已创建并校验本地 SQLite 备份快照。" else "Verified local SQLite backup created."
        raw.startsWith("MANUAL_PRICE_SAVED:") -> if (isZh) "已保存 ${parts.getOrNull(1)} 手动最新价并重算估值。" else "Saved manual price for ${parts.getOrNull(1)}."
        raw.startsWith("MANUAL_FX_SAVED:") -> if (isZh) "已保存 ${parts.getOrNull(1)} 手动汇率并重算估值。" else "Saved manual FX rate for ${parts.getOrNull(1)}."
        raw.startsWith("COST_BASIS_SAVED:") -> if (isZh) "已补录 ${parts.getOrNull(1)} 持仓买入均价。" else "Saved cost basis for ${parts.getOrNull(1)}."
        raw.startsWith("INTEGRITY_OK:") -> if (isZh) "隔离副本自检通过（${parts.getOrNull(1)} 个账户，${parts.getOrNull(2)} 条流水，外键完整）。" else "Integrity passed (${parts.getOrNull(1)} accounts, ${parts.getOrNull(2)} events)."
        raw.startsWith("INTEGRITY_FAIL:") -> if (isZh) "完整性检查发现异常：${raw.removePrefix("INTEGRITY_FAIL:")}" else "Integrity issue: ${raw.removePrefix("INTEGRITY_FAIL:")}"
        raw.startsWith("BACKUP_RESTORED:") -> if (isZh) "已校验并恢复快照：${parts.getOrNull(1)}" else "Verified and restored snapshot: ${parts.getOrNull(1)}"
        raw == "ERROR:INVALID_PRICE" -> if (isZh) "请输入合法的正数单价。" else "Enter a valid positive price."
        raw == "ERROR:INVALID_FX" -> if (isZh) "请输入合法的正数汇率。" else "Enter a valid positive FX rate."
        raw == "ERROR:INVALID_COST" -> if (isZh) "请输入合法的正数买入均价。" else "Enter a valid positive average cost."
        raw.startsWith("ERROR:") -> raw.removePrefix("ERROR:")
        else -> raw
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

        if (item.severity != HealthSeverity.OK || item.id == HealthCheckId.DATABASE_ANOMALY) {
            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = onPrimaryAction,
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("btn_health_action_${item.id.name.lowercase()}"),
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Text(
                        if (item.id == HealthCheckId.DATABASE_ANOMALY && item.severity == HealthSeverity.OK) {
                            if (isZh) "检查与恢复" else "Check & Restore"
                        } else {
                            if (isZh) item.actionLabelZh else item.actionLabelEn
                        },
                    )
                }
                if (item.severity != HealthSeverity.OK && item.id != HealthCheckId.DATABASE_ANOMALY) {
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
