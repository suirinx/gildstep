package io.github.suirinx.gildstep.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.AddCircleOutline
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Restore
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.ui.components.GildstepBrandMark
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.OnboardingViewModel
import java.io.File
import java.util.UUID
import kotlinx.coroutines.launch

private val COMMON_TIMEZONES = listOf(
    "Asia/Shanghai",
    "Asia/Hong_Kong",
    "Asia/Tokyo",
    "Asia/Seoul",
    "America/New_York",
    "Europe/London",
    "UTC",
)

@Composable
fun OnboardingScreen(
    viewModel: OnboardingViewModel,
    recoveryGuard: CorruptionRecoveryGuard,
    onApplyLocale: (AppLocale) -> Unit,
    onNavigateToQuickRecord: (eventType: String) -> Unit,
    onNavigateToImport: () -> Unit,
    onRestoredExisting: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val isZh = state.locale == AppLocale.ZH_CN

    var restoreMessage by rememberSaveable { mutableStateOf<String?>(null) }

    val restoreLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            restoreMessage = null
            val tmpFile = File(context.cacheDir, "restore-onboard-${UUID.randomUUID()}.db")
            try {
                context.contentResolver.openInputStream(uri)?.use { input ->
                    tmpFile.outputStream().use { output -> input.copyTo(output) }
                } ?: error("Cannot read selected file")
                recoveryGuard.restoreFromVerifiedStagingFile(tmpFile)
                onRestoredExisting()
            } catch (e: Exception) {
                restoreMessage = e.message ?: if (isZh) "备份文件校验失败" else "Backup file verification failed"
            } finally {
                tmpFile.delete()
            }
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_onboarding"),
        color = colors.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // Header row: brand + step progress + quick language switch
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (state.step > 1) {
                        IconButton(
                            onClick = { viewModel.goBackStep() },
                            modifier = Modifier.size(48.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.ArrowBack,
                                contentDescription = stringResource(R.string.action_back),
                                tint = colors.inkPrimary,
                            )
                        }
                    } else {
                        GildstepBrandMark(size = 34.dp)
                    }
                    Column {
                        Text(
                            text = stringResource(R.string.app_name),
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = stringResource(R.string.onboard_step_indicator, state.step),
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.accent,
                        )
                    }
                }
                TextButton(
                    onClick = {
                        val next = if (state.locale == AppLocale.ZH_CN) AppLocale.EN else AppLocale.ZH_CN
                        viewModel.setLocale(next)
                        onApplyLocale(next)
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(
                        text = if (state.locale == AppLocale.ZH_CN) "English" else "简体中文",
                        color = colors.accent,
                    )
                }
            }

            // Visual 3-step bar
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                for (i in 1..3) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(4.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (i <= state.step) colors.accent else colors.borderStrong),
                    )
                }
            }

            when (state.step) {
                1 -> {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = stringResource(R.string.onboard_step1_title),
                        style = MaterialTheme.typography.headlineMedium,
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = stringResource(R.string.onboard_step1_subtitle),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkSecondary,
                    )

                    SectionCard(
                        containerColor = colors.accentSoft,
                        borderColor = colors.accentBorder,
                    ) {
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Shield,
                                contentDescription = null,
                                tint = colors.accent,
                                modifier = Modifier.size(22.dp),
                            )
                            Text(
                                text = stringResource(R.string.onboard_privacy_promise),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                            )
                        }
                    }

                    Button(
                        onClick = { viewModel.startNewLedger() },
                        enabled = !state.isBusy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 54.dp)
                            .testTag("btn_onboard_create_new"),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Icon(Icons.Rounded.AddCircleOutline, contentDescription = null)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = stringResource(R.string.onboard_create_new),
                            style = MaterialTheme.typography.labelLarge,
                        )
                    }

                    OutlinedButton(
                        onClick = { restoreLauncher.launch(arrayOf("*/*")) },
                        enabled = !state.isBusy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .testTag("btn_onboard_restore"),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, colors.borderStrong),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                    ) {
                        Icon(Icons.Rounded.Restore, contentDescription = null)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(text = stringResource(R.string.onboard_open_restore))
                    }
                }

                2 -> {
                    Text(
                        text = stringResource(R.string.onboard_step2_title),
                        style = MaterialTheme.typography.headlineSmall,
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = stringResource(R.string.onboard_step2_subtitle),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkSecondary,
                    )

                    SectionCard(title = if (isZh) "1. 显示语言" else "1. Language") {
                        SegmentedPillBar(
                            items = AppLocale.entries,
                            selectedItem = state.locale,
                            onSelect = {
                                viewModel.setLocale(it)
                                onApplyLocale(it)
                            },
                            labelProvider = { loc -> if (loc == AppLocale.ZH_CN) "简体中文" else "English" },
                        )
                    }

                    SectionCard(title = if (isZh) "2. 主记账币种" else "2. Base Currency") {
                        SegmentedPillBar(
                            items = GildstepConstants.SUPPORTED_CURRENCIES,
                            selectedItem = state.baseCurrency,
                            onSelect = { viewModel.setBaseCurrency(it) },
                            labelProvider = { it },
                        )
                    }

                    SectionCard(title = if (isZh) "3. 涨跌色习惯" else "3. P&L Color Convention") {
                        SegmentedPillBar(
                            items = ColorConvention.entries,
                            selectedItem = state.colorConvention,
                            onSelect = { viewModel.setColorConvention(it) },
                            labelProvider = { c ->
                                when (c) {
                                    ColorConvention.CN_RED_UP -> if (isZh) "红涨绿跌" else "Red Up / Green Down"
                                    ColorConvention.INTL_GREEN_UP -> if (isZh) "绿涨红跌" else "Green Up / Red Down"
                                    ColorConvention.KR_RED_BLUE -> if (isZh) "红涨蓝跌" else "Red Up / Blue Down"
                                }
                            },
                        )
                    }

                    SectionCard(title = if (isZh) "4. 外观主题" else "4. Theme") {
                        SegmentedPillBar(
                            items = ThemeMode.entries,
                            selectedItem = state.themeMode,
                            onSelect = { viewModel.setThemeMode(it) },
                            labelProvider = { m ->
                                when (m) {
                                    ThemeMode.DARK -> if (isZh) "深色" else "Dark"
                                    ThemeMode.LIGHT -> if (isZh) "浅色" else "Light"
                                    ThemeMode.SYSTEM -> if (isZh) "跟随系统" else "System"
                                }
                            },
                        )
                    }

                    SectionCard(title = "5. ${stringResource(R.string.onboard_field_timezone)}") {
                        SegmentedPillBar(
                            items = COMMON_TIMEZONES,
                            selectedItem = if (state.valuationTimezone in COMMON_TIMEZONES) {
                                state.valuationTimezone
                            } else {
                                COMMON_TIMEZONES.first()
                            },
                            onSelect = { viewModel.setValuationTimezone(it) },
                            labelProvider = { it },
                        )
                    }

                    Button(
                        onClick = { viewModel.savePreferencesAndAdvance() },
                        enabled = !state.isBusy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .testTag("btn_onboard_step2_next"),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Text(text = stringResource(R.string.action_next), style = MaterialTheme.typography.labelLarge)
                    }
                }

                3 -> {
                    var accountName by rememberSaveable { mutableStateOf("") }
                    var accountType by rememberSaveable { mutableStateOf(AccountType.BROKER) }
                    var accountCurrency by rememberSaveable { mutableStateOf(state.baseCurrency) }
                    var selectedTask by rememberSaveable { mutableStateOf("OPENING_POSITION") }

                    Text(
                        text = stringResource(R.string.onboard_step3_title),
                        style = MaterialTheme.typography.headlineSmall,
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = stringResource(R.string.onboard_step3_subtitle),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkSecondary,
                    )

                    OnboardingTaskCard(
                        icon = Icons.Rounded.AccountBalanceWallet,
                        title = stringResource(R.string.onboard_action_add_holding),
                        subtitle = if (isZh) "直接填当前股数与成本价，不逼你补历史流水" else "Enter current shares & cost without backfilling history",
                        selected = selectedTask == "OPENING_POSITION",
                        onClick = { selectedTask = "OPENING_POSITION" },
                        testTag = "card_onboard_task_holding",
                    )
                    OnboardingTaskCard(
                        icon = Icons.Rounded.SwapHoriz,
                        title = stringResource(R.string.onboard_action_record_trade),
                        subtitle = if (isZh) "记录一笔买入、卖出、分红或存取款" else "Record a buy, sell, dividend, or transfer",
                        selected = selectedTask == "BUY",
                        onClick = { selectedTask = "BUY" },
                        testTag = "card_onboard_task_trade",
                    )
                    OnboardingTaskCard(
                        icon = Icons.Rounded.DocumentScanner,
                        title = stringResource(R.string.onboard_action_import_records),
                        subtitle = if (isZh) "离线截图识别或券商 CSV 账单批量导入" else "Offline screenshot OCR or broker CSV batch import",
                        selected = selectedTask == "IMPORT",
                        onClick = { selectedTask = "IMPORT" },
                        testTag = "card_onboard_task_import",
                    )

                    SectionCard(
                        title = stringResource(R.string.onboard_inline_account_title),
                        subtitle = if (isZh) "只需 3 项信息即可创建首个账户并继续" else "3 quick fields to create your first account and continue",
                    ) {
                        OutlinedTextField(
                            value = accountName,
                            onValueChange = { accountName = it },
                            label = { Text(stringResource(R.string.onboard_inline_account_name)) },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("input_onboard_account_name"),
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        SegmentedPillBar(
                            items = listOf(AccountType.BROKER, AccountType.FUND_PLATFORM, AccountType.BANK, AccountType.CRYPTO_EXCHANGE),
                            selectedItem = accountType,
                            onSelect = { accountType = it },
                            labelProvider = { t -> accountTypeLabel(t, isZh) },
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        SegmentedPillBar(
                            items = GildstepConstants.SUPPORTED_CURRENCIES.take(6),
                            selectedItem = accountCurrency,
                            onSelect = { accountCurrency = it },
                            labelProvider = { it },
                        )
                        Spacer(modifier = Modifier.height(14.dp))
                        Button(
                            onClick = {
                                viewModel.createInlineAccountAndFinish(
                                    accountName = accountName,
                                    accountType = accountType,
                                    currency = accountCurrency,
                                    trackingMode = AccountRepository.defaultTrackingModeFor(accountType),
                                ) {
                                    if (selectedTask == "IMPORT") {
                                        onNavigateToImport()
                                    } else {
                                        onNavigateToQuickRecord(selectedTask)
                                    }
                                }
                            },
                            enabled = accountName.trim().isNotEmpty() && !state.isBusy,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 52.dp)
                                .testTag("btn_onboard_finish_with_account"),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Text(
                                text = if (isZh) "创建账户并开始录入" else "Create Account & Continue",
                                style = MaterialTheme.typography.labelLarge,
                            )
                        }
                    }

                    TextButton(
                        onClick = { viewModel.finishOnboardingEmpty() },
                        enabled = !state.isBusy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_onboard_skip"),
                    ) {
                        Text(text = stringResource(R.string.action_skip), color = colors.inkSecondary)
                    }
                }
            }

            val err = state.errorMessage ?: restoreMessage
            if (err != null) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.statusDangerSoft,
                    border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.5f)),
                ) {
                    Text(
                        text = err,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusDanger,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun OnboardingTaskCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    selected: Boolean,
    onClick: () -> Unit,
    testTag: String,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) colors.accentSoft else colors.card)
            .border(
                width = if (selected) 1.5.dp else 1.dp,
                color = if (selected) colors.accent else colors.border,
                shape = RoundedCornerShape(14.dp),
            )
            .testTag(testTag)
            .clickable(onClick = onClick)
            .padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (selected) colors.accent else colors.inkSecondary,
            modifier = Modifier.size(24.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkSecondary,
            )
        }
    }
}

internal fun accountTypeLabel(type: AccountType, isZh: Boolean): String = when (type) {
    AccountType.BROKER -> if (isZh) "券商" else "Broker"
    AccountType.FUND_PLATFORM -> if (isZh) "基金平台" else "Fund"
    AccountType.BANK -> if (isZh) "银行" else "Bank"
    AccountType.CRYPTO_EXCHANGE -> if (isZh) "加密账户" else "Crypto"
    AccountType.CREDIT_CARD -> if (isZh) "信用卡" else "Credit Card"
    AccountType.CASH_WALLET -> if (isZh) "现金钱包" else "Cash"
    AccountType.OTHER -> if (isZh) "其他" else "Other"
}
