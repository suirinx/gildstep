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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Balance
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.AutoSipSettlementEngine
import io.github.suirinx.gildstep.domain.analytics.DcaBacktestFrequency
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.ObligationRecord
import io.github.suirinx.gildstep.ui.components.CreditCardDueReminderBanner
import io.github.suirinx.gildstep.ui.components.CreditCardEditorDialog
import io.github.suirinx.gildstep.ui.components.CreditCardSummaryCard
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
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

private val DCA_BENCHMARKS = listOf("nasdaq100", "sp500", "csi300", "hstech", "gold", "dividend")
private val DCA_WINDOWS = listOf(1, 2, 3, 5, 10)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlanScreen(
    viewModel: PlanViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onOpenDataHealth: () -> Unit,
    onOpenStrategyRebalance: () -> Unit = {},
    onOpenQuickRecordForCard: (eventType: String, creditCardAccountId: String) -> Unit = { _, _ -> },
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)
    var showAddGoalDialog by rememberSaveable { mutableStateOf(false) }
    var goalName by rememberSaveable { mutableStateOf("") }
    var goalAmount by rememberSaveable { mutableStateOf("") }
    var goalDate by rememberSaveable { mutableStateOf(LocalDate.now().plusYears(3).toString()) }

    // Round 7.2: Credit Card Create/Edit Dialog State
    var showCreditCardDialog by rememberSaveable { mutableStateOf(false) }
    var editingCreditCardAccount by remember { mutableStateOf<AccountRecord?>(null) }

    // Obligations CRUD Dialog State (fixed bills & credit card statements)
    var showObligationDialog by rememberSaveable { mutableStateOf(false) }
    var editingObligationId by rememberSaveable { mutableStateOf<String?>(null) }
    var obName by rememberSaveable { mutableStateOf("") }
    var obKind by rememberSaveable { mutableStateOf("credit_card_bill") }
    var obAccountId by rememberSaveable { mutableStateOf("") }
    var obAmountText by rememberSaveable { mutableStateOf("") }
    var obDayText by rememberSaveable { mutableStateOf("10") }
    var obRepayMode by rememberSaveable { mutableStateOf("manual") }

    fun openNewObligationDialog() {
        editingObligationId = null
        obName = ""
        obKind = "credit_card_bill"
        obAccountId = state.accounts.firstOrNull()?.id.orEmpty()
        obAmountText = ""
        obDayText = "10"
        obRepayMode = "manual"
        showObligationDialog = true
    }

    fun openEditObligationDialog(ob: ObligationRecord) {
        editingObligationId = ob.id
        obName = ob.name
        obKind = ob.kind
        obAccountId = ob.linkedCashAccountId
        obAmountText = MoneyMath.formatCanonicalMinor(ob.amountMinor, ob.currency)
        obDayText = ob.dayOfMonth.toString()
        obRepayMode = ob.repayMode
        showObligationDialog = true
    }

    // Multi-Fund Auto-SIP Create/Edit Dialog State
    var showSipDialog by rememberSaveable { mutableStateOf(false) }
    var editingSipId by rememberSaveable { mutableStateOf<String?>(null) }
    var sipAssetId by rememberSaveable { mutableStateOf("") }
    var sipAccountId by rememberSaveable { mutableStateOf("") }
    var sipAmountText by rememberSaveable { mutableStateOf("500") }
    var sipFrequency by rememberSaveable { mutableStateOf(AutoSipSettlementEngine.FREQ_DAILY_TRADING_DAY) }
    var sipDayOfPeriodText by rememberSaveable { mutableStateOf("1") }
    var sipNextRunDate by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var sipAutoPostOnNav by rememberSaveable { mutableStateOf(true) }
    var sipNote by rememberSaveable { mutableStateOf("") }

    fun openNewSipDialog() {
        editingSipId = null
        val defaultAsset = state.assetsById.values.firstOrNull()
        sipAssetId = defaultAsset?.id.orEmpty()
        sipAccountId = defaultAsset?.accountId ?: state.accounts.firstOrNull()?.id.orEmpty()
        sipAmountText = "500"
        sipFrequency = AutoSipSettlementEngine.FREQ_DAILY_TRADING_DAY
        sipDayOfPeriodText = "1"
        sipNextRunDate = LocalDate.now().toString()
        sipAutoPostOnNav = true
        sipNote = ""
        showSipDialog = true
    }

    fun openEditSipDialog(plan: DcaPlanRecord) {
        editingSipId = plan.id
        sipAssetId = plan.assetId
        sipAccountId = plan.accountId
        sipAmountText = MoneyMath.formatCanonicalMinor(plan.amountMinor, plan.currency)
        sipFrequency = plan.frequency
        sipDayOfPeriodText = plan.dayOfPeriod.toString()
        sipNextRunDate = plan.nextRunDate
        sipAutoPostOnNav = plan.autoPostOnNav
        sipNote = plan.note.orEmpty()
        showSipDialog = true
    }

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
            // Round 7.2: In-App Credit Card Due-Date Reminder Banner (`<= 3 days` or overdue, click-to-dismiss)
            if (state.creditCardFeatureEnabled && state.urgentCreditCardSnapshots.isNotEmpty()) {
                item(key = "banner_plan_cc_due") {
                    CreditCardDueReminderBanner(
                        urgentCards = state.urgentCreditCardSnapshots,
                        privacyMasked = privacyMasked,
                        isZh = isZh,
                        onRepayCard = { snap -> onOpenQuickRecordForCard("CREDIT_CARD_REPAY", snap.accountId) },
                        onEditCard = { snap ->
                            editingCreditCardAccount = state.accounts.firstOrNull { it.id == snap.accountId }
                            if (editingCreditCardAccount != null) showCreditCardDialog = true
                        },
                        onDismiss = { viewModel.dismissCreditCardDueBanners(state.urgentCreditCardSnapshots) },
                    )
                }
            }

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
                                        text = pluralStringResource(R.plurals.health_score_summary, report.totalCount, report.passedCount, report.totalCount),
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

            // Wave C: Interactive DCA Historical Backtest
            item {
                SectionCard(
                    title = if (isZh) "定投历史回测" else "DCA Historical Backtest",
                    subtitle = if (isZh) state.dcaBacktestLabelZh else state.dcaBacktestLabelEn,
                    borderColor = colors.accentBorder,
                ) {
                    SegmentedPillBar(
                        items = DCA_BENCHMARKS,
                        selectedItem = state.dcaPresetId,
                        onSelect = { viewModel.updateDcaBacktestParams(presetId = it) },
                        labelProvider = { themeLabel(it, isZh) },
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    SegmentedPillBar(
                        items = DCA_WINDOWS,
                        selectedItem = state.dcaWindowYears,
                        onSelect = { viewModel.updateDcaBacktestParams(windowYears = it) },
                        labelProvider = { y -> if (isZh) "${y}年" else "${y}Y" },
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    SegmentedPillBar(
                        items = DcaBacktestFrequency.entries,
                        selectedItem = state.dcaFrequency,
                        onSelect = { viewModel.updateDcaBacktestParams(frequency = it) },
                        labelProvider = { f -> if (isZh) f.labelZh else f.labelEn },
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = state.dcaInitialLumpText,
                            onValueChange = { viewModel.updateDcaBacktestParams(initialLumpText = it) },
                            label = { Text(if (isZh) "初始投入" else "Initial") },
                            visualTransformation = sensitiveTransformation,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.weight(1f),
                        )
                        OutlinedTextField(
                            value = state.dcaPeriodicAmountText,
                            onValueChange = { viewModel.updateDcaBacktestParams(periodicAmountText = it) },
                            label = { Text(if (isZh) "每期定投" else "Periodic") },
                            visualTransformation = sensitiveTransformation,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.weight(1f),
                        )
                    }

                    if (state.isRunningDcaBacktest) {
                        Spacer(modifier = Modifier.height(10.dp))
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth(),
                            color = colors.accent,
                            trackColor = colors.elevated,
                        )
                    }

                    val dcaError = if (isZh) state.dcaErrorZh else state.dcaErrorEn
                    if (!state.isRunningDcaBacktest && !dcaError.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = dcaError,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                                OutlinedButton(
                                    onClick = { viewModel.runDcaBacktest() },
                                    modifier = Modifier.heightIn(min = 44.dp),
                                    shape = RoundedCornerShape(10.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                                ) {
                                    Text(if (isZh) "重试拉取历史行情" else "Retry Historical Fetch")
                                }
                            }
                        }
                    }

                    state.dcaBacktestResult?.takeIf { !it.isUnavailable }?.let { res ->
                        Spacer(modifier = Modifier.height(12.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            DcaMetricBox(
                                label = if (isZh) "累计投入" else "Invested",
                                amountMinor = res.totalInvestedBaseMinor,
                                currency = res.baseCurrency,
                                privacyMasked = privacyMasked,
                                modifier = Modifier.weight(1f),
                            )
                            DcaMetricBox(
                                label = if (isZh) "期末市值" else "End Value",
                                amountMinor = res.endingValueBaseMinor,
                                currency = res.baseCurrency,
                                privacyMasked = privacyMasked,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column {
                                Text(if (isZh) "累计收益与收益率" else "Total Profit & Return", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                                Spacer(modifier = Modifier.height(4.dp))
                                PnlBadge(
                                    bps = res.simpleReturnBps,
                                    amountMinor = res.totalProfitBaseMinor,
                                    currency = res.baseCurrency,
                                    privacyMasked = privacyMasked,
                                )
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    text = "XIRR: " + (res.xirrAnnualizedBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "--"),
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.accent,
                                )
                                Text(
                                    text = (if (isZh) "最大回撤 -" else "Max DD -") + PrivacyFormatters.formatReturnBps(res.maxDrawdownBps).removePrefix("+"),
                                    style = GildstepType.tabularLabel,
                                    color = colors.statusWarn,
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = if (isZh) {
                                "共定投 ${res.installmentCount} 期（${res.startDate} → ${res.endDate}）· 基于真实历史行情测算。"
                            } else {
                                "${res.installmentCount} runs (${res.startDate} → ${res.endDate}) · Computed from real historical bars."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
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
                                    animated = false,
                                )
                            }
                        }
                    }
                }
            }

            // Round 5 Batch 3: Multi-Fund Auto-SIP Management Workbench
            item {
                val kpis = state.sipSummaryKpis
                val dueCount = state.dueSettlementCandidates.count { !it.alreadySettled && !it.quotaWarning.isPaused }
                SectionCard(
                    modifier = Modifier.testTag("card_auto_sip_manager"),
                    title = if (isZh) "多基金自动定投管理" else "Multi-Fund Auto-SIP Plans",
                    subtitle = if (isZh) {
                        "活跃 ${kpis.activePlanCount} 个 · 暂停 ${kpis.pausedPlanCount} 个 · 本月进度 ${kpis.monthActualCount}/${kpis.monthPlannedCount}"
                    } else {
                        "${kpis.activePlanCount} active · ${kpis.pausedPlanCount} paused · Month ${kpis.monthActualCount}/${kpis.monthPlannedCount}"
                    },
                    borderColor = colors.accentBorder,
                    trailing = {
                        IconButton(
                            onClick = { openNewSipDialog() },
                            modifier = Modifier
                                .size(48.dp)
                                .testTag("btn_add_sip_plan"),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "新建定投计划" else "New SIP plan", tint = colors.accent)
                        }
                    },
                ) {
                    // Top Summary Row: 每日计划投入金额 / 今日实记 / 本月进度
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Surface(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                        ) {
                            Column(modifier = Modifier.padding(8.dp)) {
                                Text(if (isZh) "每日计划投入" else "Daily Planned", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                                MaskedAmountText(
                                    amountMinor = kpis.dailyPlannedMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                    animated = false,
                                )
                            }
                        }
                        Surface(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                        ) {
                            Column(modifier = Modifier.padding(8.dp)) {
                                Text(if (isZh) "今日实记" else "Posted Today", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                                MaskedAmountText(
                                    amountMinor = kpis.todayActualPostedMinor,
                                    currency = state.baseCurrency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                    color = colors.sageAccent,
                                    animated = false,
                                )
                            }
                        }
                        Surface(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                        ) {
                            Column(modifier = Modifier.padding(8.dp)) {
                                Text(if (isZh) "本月进度" else "Month", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                                Text(
                                    text = "${kpis.monthActualCount}/${kpis.monthPlannedCount}",
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                    color = colors.inkPrimary,
                                )
                            }
                        }
                    }

                    if (dueCount > 0) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Button(
                            onClick = { viewModel.settleDueAutoSipPlansNow() },
                            enabled = !state.isRepairing,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("btn_settle_due_sip"),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Text(
                                text = if (isZh) {
                                    "按官方确认净值自动结算到期定投 ($dueCount 笔)"
                                } else {
                                    "Auto-Settle Due SIPs on Official NAV ($dueCount)"
                                },
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    if (state.dcaPlans.isEmpty()) {
                        Text(
                            text = if (isZh) {
                                "暂无自动定投计划。点击右上角 + 为不同基金分别设置“每个交易日 / 每周 / 双周 / 每月”自动定投，节假日自动顺延并在官方净值公布后按“金额 ÷ 官方净值”自动幂等记账。"
                            } else {
                                "No recurring Auto-SIP plans yet. Tap + to create per-fund daily/weekly/biweekly/monthly schedules with holiday deferral and idempotent official-NAV settlement."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.dcaPlans.forEachIndexed { idx, plan ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                            val asset = state.assetsById[plan.assetId]
                            val normCode = asset?.symbol?.trim()?.uppercase()?.removeSuffix(".OF").orEmpty()
                            val quotaWarn = AutoSipSettlementEngine.evaluateQuotaWarning(plan, state.quotaByFundCode[normCode])
                            val freqText = when (plan.frequency.lowercase()) {
                                AutoSipSettlementEngine.FREQ_DAILY_TRADING_DAY -> if (isZh) "每个交易日" else "Trading Day"
                                AutoSipSettlementEngine.FREQ_BIWEEKLY -> if (isZh) "每两周" else "Biweekly"
                                else -> localizedDcaFrequency(plan.frequency, isZh)
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = asset?.let { "${it.name} (${it.symbol})" } ?: if (isZh) "定投计划资产" else "SIP Asset",
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = if (plan.active) colors.inkPrimary else colors.inkMuted,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = if (isZh) {
                                                "$freqText · 下次 ${plan.nextRunDate}" +
                                                    (if (plan.autoPostOnNav) " · 官方净值自动记账" else "") +
                                                    (if (!plan.active) " · 已暂停" else "")
                                            } else {
                                                "$freqText · Next ${plan.nextRunDate}" +
                                                    (if (plan.autoPostOnNav) " · Auto-NAV" else "") +
                                                    (if (!plan.active) " · Paused" else "")
                                            },
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    MaskedAmountText(
                                        amountMinor = plan.amountMinor,
                                        currency = plan.currency,
                                        privacyMasked = privacyMasked,
                                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                        animated = false,
                                    )
                                }

                                if (quotaWarn.exceedsDailyLimit) {
                                    val msg = if (isZh) quotaWarn.messageZh else quotaWarn.messageEn
                                    if (!msg.isNullOrBlank()) {
                                        Text(
                                            text = msg,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.statusWarn,
                                        )
                                    }
                                }

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End,
                                ) {
                                    IconButton(onClick = { openEditSipDialog(plan) }, modifier = Modifier.size(40.dp)) {
                                        Icon(Icons.Rounded.Edit, contentDescription = if (isZh) "编辑" else "Edit", tint = colors.inkSecondary)
                                    }
                                    IconButton(onClick = { viewModel.toggleDcaPlanActive(plan) }, modifier = Modifier.size(40.dp)) {
                                        Icon(
                                            imageVector = if (plan.active) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                            contentDescription = if (plan.active) (if (isZh) "暂停" else "Pause") else (if (isZh) "恢复" else "Resume"),
                                            tint = colors.accent,
                                        )
                                    }
                                    IconButton(onClick = { viewModel.skipNextDcaPlanRun(plan) }, modifier = Modifier.size(40.dp)) {
                                        Icon(Icons.Rounded.SkipNext, contentDescription = if (isZh) "跳过本期" else "Skip next", tint = colors.inkSecondary)
                                    }
                                    IconButton(onClick = { viewModel.deleteDcaPlan(plan) }, modifier = Modifier.size(40.dp)) {
                                        Icon(Icons.Rounded.Delete, contentDescription = if (isZh) "删除" else "Delete", tint = colors.statusDanger)
                                    }
                                }
                            }
                        }
                    }

                    if (state.dcaPlanHistory.isNotEmpty()) {
                        HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                        Text(
                            text = if (isZh) "定投调整与结算日志" else "SIP Edit & Settlement History",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.inkSecondary,
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        state.dcaPlanHistory.take(5).forEach { h ->
                            val actionLabel = when (h.action.uppercase()) {
                                "CREATED" -> if (isZh) "已创建" else "Created"
                                "UPDATED" -> if (isZh) "已更新" else "Updated"
                                "SETTLED" -> if (isZh) "已入账" else "Settled"
                                "SKIPPED" -> if (isZh) "已跳过本期" else "Skipped"
                                "PAUSED" -> if (isZh) "已暂停" else "Paused"
                                "RESUMED" -> if (isZh) "已恢复" else "Resumed"
                                "DELETED" -> if (isZh) "已删除" else "Deleted"
                                else -> h.action
                            }
                            Text(
                                text = "${h.recordedAtUtc.take(10)} · ${h.assetSymbol} · $actionLabel · ${h.summary}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkMuted,
                            )
                        }
                    }
                }
            }

            // Round 7.2: Credit Cards Management Section (Billing Day, Due Day, Limit, Notes & Reminders)
            if (state.creditCardFeatureEnabled) {
                item(key = "section_plan_credit_cards") {
                    SectionCard(
                        title = if (isZh) "信用卡管理（额度 · 账单日 · 还款日 · 备注）" else "Credit Cards (Limit · Cycle · Notes)",
                        borderColor = colors.accentBorder,
                    ) {
                        if (state.creditCardSnapshots.isEmpty()) {
                            Text(
                                text = if (isZh) {
                                    "暂未添加信用卡。添加后可集中管理信用额度、账单日/还款日、手打备注，并在离线状态下自动触发还款日到期提醒。"
                                } else {
                                    "No credit cards yet. Add cards to track credit limits, billing/due cycles, custom notes, and offline due-date reminders."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                state.creditCardSnapshots.forEach { cardSnap ->
                                    CreditCardSummaryCard(
                                        snapshot = cardSnap,
                                        privacyMasked = privacyMasked,
                                        isZh = isZh,
                                        onRecordSpend = { onOpenQuickRecordForCard("CREDIT_CARD_SPEND", cardSnap.accountId) },
                                        onRecordRepay = { onOpenQuickRecordForCard("CREDIT_CARD_REPAY", cardSnap.accountId) },
                                        onEditCard = {
                                            editingCreditCardAccount = state.accounts.firstOrNull { it.id == cardSnap.accountId }
                                            if (editingCreditCardAccount != null) showCreditCardDialog = true
                                        },
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = {
                                editingCreditCardAccount = null
                                showCreditCardDialog = true
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("btn_plan_add_credit_card"),
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Icon(Icons.Rounded.Add, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.size(6.dp))
                            Text(if (isZh) "添加信用卡" else "Add Credit Card")
                        }
                    }
                }
            }

            // Obligations
            item {
                SectionCard(title = stringResource(R.string.plan_obligations_section)) {
                    if (state.obligations.isEmpty()) {
                        Text(
                            text = if (isZh) "暂无固定账单或信用卡账单，点击下方按钮添加。" else "No recurring bills or credit card statements yet.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.obligations.forEachIndexed { idx, ob ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 2.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(
                                            text = ob.name,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = if (ob.active) colors.inkPrimary else colors.inkMuted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (!ob.active) {
                                            StatusPill(
                                                text = if (isZh) "已结清" else "Paid",
                                                color = colors.statusOk,
                                                backgroundColor = colors.statusOkSoft,
                                            )
                                        }
                                    }
                                    val kindLabel = when (ob.kind) {
                                        "credit_card_bill" -> if (isZh) "信用卡账单" else "Card Bill"
                                        "fixed_maturity" -> if (isZh) "固定负债" else "Fixed Debt"
                                        "dca" -> if (isZh) "定期扣款" else "Recurring"
                                        else -> if (isZh) "刚性支出" else "Mandatory"
                                    }
                                    Text(
                                        text = if (isZh) "$kindLabel · 每月 ${ob.dayOfMonth} 日" else "$kindLabel · Day ${ob.dayOfMonth}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                MaskedAmountText(
                                    amountMinor = ob.amountMinor,
                                    currency = ob.currency,
                                    privacyMasked = privacyMasked,
                                    style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                    color = if (ob.active) colors.inkPrimary else colors.inkMuted,
                                    animated = false,
                                )
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    IconButton(
                                        onClick = { viewModel.toggleObligationActive(ob) },
                                        modifier = Modifier.size(36.dp),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.CheckCircle,
                                            contentDescription = if (isZh) "标记已还/待还" else "Mark paid/active",
                                            tint = if (ob.active) colors.inkMuted else colors.statusOk,
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                    IconButton(
                                        onClick = { openEditObligationDialog(ob) },
                                        modifier = Modifier.size(36.dp),
                                    ) {
                                        Icon(Icons.Rounded.Edit, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                                    }
                                    IconButton(
                                        onClick = { viewModel.deleteObligation(ob.id) },
                                        modifier = Modifier.size(36.dp),
                                    ) {
                                        Icon(Icons.Rounded.Delete, contentDescription = null, tint = colors.statusDanger, modifier = Modifier.size(18.dp))
                                    }
                                }
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = { openNewObligationDialog() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .testTag("btn_add_obligation"),
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(Icons.Rounded.Add, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.size(6.dp))
                        Text(if (isZh) "添加固定账单 / 信用卡账单" else "Add Fixed Bill / Card Statement")
                    }
                }
            }

            // Rebalance Targets & Holding-Level Dual-Mode Strategy Workbench
            item {
                SectionCard(
                    title = stringResource(R.string.plan_rebalance_section),
                    borderColor = colors.accentBorder,
                ) {
                    Button(
                        onClick = onOpenStrategyRebalance,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_plan_open_strategy_rebalance"),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    ) {
                        Icon(Icons.Rounded.Balance, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.size(6.dp))
                        Text(if (isZh) "打开单标的 / 双模式再平衡工作台" else "Open Holding-Level Dual-Mode Rebalance")
                    }
                    Spacer(modifier = Modifier.height(10.dp))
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

    if (showSipDialog && !isAppLocked) {
        val assetOptions = state.assetsById.values.toList()
        AlertDialog(
            onDismissRequest = { showSipDialog = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (editingSipId == null) {
                        if (isZh) "新建自动定投计划" else "New Auto-SIP Plan"
                    } else {
                        if (isZh) "编辑自动定投计划" else "Edit Auto-SIP Plan"
                    },
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (assetOptions.isEmpty()) {
                        Text(
                            text = if (isZh) "请先在账本中添加至少 1 只基金或持仓资产后再设置定投计划。" else "Add at least one holding asset first before creating a SIP plan.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    } else {
                        SegmentedPillBar(
                            items = assetOptions.map { it.id },
                            selectedItem = sipAssetId.ifBlank { assetOptions.first().id },
                            onSelect = { id ->
                                sipAssetId = id
                                state.assetsById[id]?.let { sipAccountId = it.accountId }
                            },
                            labelProvider = { id ->
                                val a = state.assetsById[id]
                                if (a != null) "${a.name.take(10)} (${a.symbol})" else id
                            },
                        )
                    }
                    SegmentedPillBar(
                        items = AutoSipSettlementEngine.SUPPORTED_FREQUENCIES,
                        selectedItem = sipFrequency,
                        onSelect = { sipFrequency = it },
                        labelProvider = { f ->
                            when (f) {
                                AutoSipSettlementEngine.FREQ_DAILY_TRADING_DAY -> if (isZh) "交易日" else "Daily"
                                AutoSipSettlementEngine.FREQ_WEEKLY -> if (isZh) "每周" else "Weekly"
                                AutoSipSettlementEngine.FREQ_BIWEEKLY -> if (isZh) "双周" else "2W"
                                else -> if (isZh) "每月" else "Monthly"
                            }
                        },
                    )
                    OutlinedTextField(
                        value = sipAmountText,
                        onValueChange = { sipAmountText = it },
                        label = { Text(if (isZh) "每期定投金额" else "Amount Per Run") },
                        visualTransformation = sensitiveTransformation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = sipNextRunDate,
                        onValueChange = { sipNextRunDate = it },
                        label = { Text(if (isZh) "下次扣款日 (YYYY-MM-DD，节假日自动顺延)" else "Next Run Date (YYYY-MM-DD)") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (isZh) "官方净值公布后自动记账" else "Auto-post on Official NAV",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkPrimary,
                        )
                        Switch(checked = sipAutoPostOnNav, onCheckedChange = { sipAutoPostOnNav = it })
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = assetOptions.isNotEmpty(),
                    onClick = {
                        val chosenAsset = state.assetsById[sipAssetId] ?: assetOptions.firstOrNull() ?: return@Button
                        val parsed = MoneyMath.parseMinorUnits(sipAmountText, chosenAsset.currency)
                        if (parsed is MoneyParseResult.Ok && parsed.value > 0L) {
                            viewModel.saveDcaPlan(
                                existingId = editingSipId,
                                assetId = chosenAsset.id,
                                accountId = sipAccountId.ifBlank { chosenAsset.accountId },
                                amountMinor = parsed.value,
                                currency = chosenAsset.currency,
                                frequency = sipFrequency,
                                dayOfPeriod = sipDayOfPeriodText.toIntOrNull() ?: 1,
                                nextRunDate = sipNextRunDate.trim().ifBlank { LocalDate.now().toString() },
                                autoPostOnNav = sipAutoPostOnNav,
                                note = sipNote,
                            )
                            showSipDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showSipDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showAddGoalDialog && !isAppLocked) {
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
                        visualTransformation = sensitiveTransformation,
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

    // Add / Edit Obligation Dialog (Fixed Bills & Credit Card Statements)
    if (showObligationDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showObligationDialog = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (editingObligationId == null) {
                        if (isZh) "新增固定账单 / 信用卡账单" else "Add Fixed Bill / Card Statement"
                    } else {
                        if (isZh) "编辑账单" else "Edit Bill"
                    },
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (state.accounts.isEmpty()) {
                        Text(
                            text = if (isZh) "请先创建至少一个付款账户后再添加固定账单。" else "Create at least one account before adding obligations.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    } else {
                        OutlinedTextField(
                            value = obName,
                            onValueChange = { obName = it },
                            label = { Text(if (isZh) "账单名称（如 招行信用卡/房租）" else "Bill Name") },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        SegmentedPillBar(
                            items = listOf("credit_card_bill", "other_mandatory", "fixed_maturity"),
                            selectedItem = obKind,
                            onSelect = { obKind = it },
                            labelProvider = { k ->
                                when (k) {
                                    "credit_card_bill" -> if (isZh) "信用卡账单" else "Card Bill"
                                    "fixed_maturity" -> if (isZh) "固定负债" else "Fixed Debt"
                                    else -> if (isZh) "日常刚性" else "Mandatory"
                                }
                            },
                        )
                        SegmentedPillBar(
                            items = state.accounts.map { it.id },
                            selectedItem = obAccountId.takeIf { id -> state.accounts.any { it.id == id } } ?: state.accounts.first().id,
                            onSelect = { obAccountId = it },
                            labelProvider = { id -> state.accounts.firstOrNull { it.id == id }?.name ?: id },
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedTextField(
                                value = obAmountText,
                                onValueChange = { obAmountText = it },
                                label = { Text(if (isZh) "账单金额" else "Amount") },
                                visualTransformation = sensitiveTransformation,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.weight(1.4f),
                            )
                            OutlinedTextField(
                                value = obDayText,
                                onValueChange = { obDayText = it },
                                label = { Text(if (isZh) "每月日(1-31)" else "Day") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = state.accounts.isNotEmpty() && obName.isNotBlank() && obAmountText.isNotBlank(),
                    onClick = {
                        val acc = state.accounts.firstOrNull { it.id == obAccountId } ?: state.accounts.firstOrNull() ?: return@Button
                        val parsed = MoneyMath.parseMinorUnits(obAmountText, acc.defaultCurrency)
                        if (parsed is MoneyParseResult.Ok && parsed.value > 0L) {
                            viewModel.saveObligation(
                                existingId = editingObligationId,
                                name = obName,
                                kind = obKind,
                                linkedCashAccountId = acc.id,
                                amountMinor = parsed.value,
                                currency = acc.defaultCurrency,
                                dayOfMonth = obDayText.toIntOrNull()?.coerceIn(1, 31) ?: 10,
                                repayMode = obRepayMode,
                            )
                            showObligationDialog = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showObligationDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showCreditCardDialog) {
        val editing = editingCreditCardAccount
        CreditCardEditorDialog(
            title = if (editing != null) {
                if (isZh) "编辑信用卡" else "Edit Credit Card"
            } else {
                if (isZh) "添加信用卡" else "Add Credit Card"
            },
            initialAccount = editing,
            defaultCurrency = editing?.defaultCurrency ?: state.baseCurrency,
            isZh = isZh,
            privacyMasked = privacyMasked,
            onDismiss = {
                showCreditCardDialog = false
                editingCreditCardAccount = null
            },
            onSave = { name, inst, currency, encodedNotes ->
                if (editing != null) {
                    viewModel.updateCreditCardAccount(
                        accountId = editing.id,
                        name = name,
                        institution = inst,
                        currency = currency,
                        encodedNotes = encodedNotes,
                    )
                } else {
                    viewModel.createCreditCardAccount(
                        name = name,
                        institution = inst,
                        currency = currency,
                        encodedNotes = encodedNotes,
                    )
                }
                showCreditCardDialog = false
                editingCreditCardAccount = null
            },
        )
    }
}

@Composable
private fun DcaMetricBox(
    label: String,
    amountMinor: Long,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
            Spacer(modifier = Modifier.height(4.dp))
            MaskedAmountText(
                amountMinor = amountMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                animated = false,
            )
        }
    }
}
