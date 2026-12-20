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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.MenuBook
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.BuildConfig
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.data.repositories.AccountLinkedCounts
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.CreditCardProfileCodec
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.model.UserPreferences
import io.github.suirinx.gildstep.ui.components.ClearAllLedgerHistoryDialog
import io.github.suirinx.gildstep.ui.components.CreditCardFormFieldsState
import io.github.suirinx.gildstep.ui.components.CreditCardMetaFieldsSection
import io.github.suirinx.gildstep.ui.components.LiveThemePreviewGrid
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAccountType
import io.github.suirinx.gildstep.ui.localizedMarketDataSourcePreference
import io.github.suirinx.gildstep.ui.localizedOverviewSection
import io.github.suirinx.gildstep.ui.localizedThemeMode
import io.github.suirinx.gildstep.ui.localizedThemePreset
import io.github.suirinx.gildstep.ui.localizedUsMarketDataSource
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel

private val REFRESH_INTERVAL_OPTIONS = listOf(15, 30, 60, 120)
private val OVERVIEW_CUSTOM_SECTIONS = (UserPreferences.DEFAULT_OVERVIEW_SECTIONS + "curve").distinct()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
    onApplyLocale: (AppLocale) -> Unit,
    onLockNow: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit = {},
    onOpenBrokerConnect: () -> Unit = {},
    onOpenUserManual: () -> Unit = {},
    onOpenSoftwareUpdates: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val prefs = state.preferences
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val effectiveLocale = if (isZh) AppLocale.ZH_CN else AppLocale.EN

    var newPin by rememberSaveable { mutableStateOf("") }
    var showCreateAccountDialog by rememberSaveable { mutableStateOf(false) }
    var showEnableBetaLiveConfirm by rememberSaveable { mutableStateOf(false) }
    var showUnlockBrokerConfirm by rememberSaveable { mutableStateOf(false) }
    var editingAccount by remember { mutableStateOf<AccountRecord?>(null) }
    var deletingAccount by remember { mutableStateOf<AccountRecord?>(null) }
    var deletingAccountCounts by remember { mutableStateOf<AccountLinkedCounts?>(null) }
    var deletingAccountStep by rememberSaveable { mutableIntStateOf(1) }
    var showClearAllDialog by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(deletingAccount?.id) {
        val acc = deletingAccount
        if (acc != null) {
            deletingAccountCounts = viewModel.countLinkedRecordsForAccount(acc.id)
        } else {
            deletingAccountCounts = null
            deletingAccountStep = 1
        }
    }

    // A02: Enforce FLAG_SECURE only while user is actively typing a new PIN
    DisposableEffect(newPin.isNotEmpty()) {
        onSensitiveScreenChanged(newPin.isNotEmpty())
        onDispose { onSensitiveScreenChanged(false) }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .testTag("screen_settings"),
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
                title = { Text(stringResource(R.string.settings_title)) },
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
            // 1. Appearance & 5 Curated Themes
            item {
                SectionCard(title = stringResource(R.string.settings_appearance)) {
                    Text(if (isZh) "明暗模式" else "Theme Mode", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = ThemeMode.entries,
                        selectedItem = prefs.themeMode,
                        onSelect = { viewModel.setThemeMode(it) },
                        labelProvider = { localizedThemeMode(it, isZh) },
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(if (isZh) "精选配色主题（实时预览）" else "Curated Theme Presets (Live Preview)", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                    Spacer(modifier = Modifier.height(8.dp))
                    LiveThemePreviewGrid(
                        selectedPreset = prefs.themePreset,
                        themeMode = prefs.themeMode,
                        colorConvention = prefs.colorConvention,
                        onSelectPreset = { viewModel.setThemePreset(it) },
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(if (isZh) "涨跌色习惯" else "P&L Color Convention", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = ColorConvention.entries,
                        selectedItem = prefs.colorConvention,
                        onSelect = { viewModel.setColorConvention(it) },
                        labelProvider = { c ->
                            when (c) {
                                ColorConvention.CN_RED_UP -> if (isZh) "红涨绿跌" else "Red Up / Green Down"
                                ColorConvention.INTL_GREEN_UP -> if (isZh) "绿涨红跌" else "Green Up / Red Down"
                                ColorConvention.KR_RED_BLUE -> if (isZh) "红涨蓝跌" else "Red Up / Blue Down"
                            }
                        },
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(if (isZh) "显示语言" else "Language", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = AppLocale.entries,
                        selectedItem = effectiveLocale,
                        onSelect = { viewModel.setLocale(it, onApplyLocale) },
                        labelProvider = { if (it == AppLocale.ZH_CN) "简体中文" else "English" },
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(if (isZh) "主记账币种" else "Base Currency", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = GildstepConstants.SUPPORTED_CURRENCIES,
                        selectedItem = prefs.baseCurrency,
                        onSelect = { viewModel.setBaseCurrency(it) },
                        labelProvider = { it },
                    )
                }
            }

            item(key = "software-update") {
                SectionCard(
                    title = if (isZh) "软件更新" else "Software Updates",
                    subtitle = if (isZh) {
                        "当前版本 v${BuildConfig.VERSION_NAME}"
                    } else {
                        "Current version v${BuildConfig.VERSION_NAME}"
                    },
                ) {
                    OutlinedButton(
                        onClick = onOpenSoftwareUpdates,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_settings_software_updates"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(Icons.Rounded.SystemUpdate, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (isZh) "检查与管理软件更新" else "Check & Manage Software Updates")
                    }
                }
            }

            // 2. Live Quotes, Online Search, Real-Time News Translation & Broker Quote Switch (A06/A15/C01/T24/T25)
            item {
                SectionCard(title = if (isZh) "行情、翻译与券商连接" else "Market Quotes, Translation & Brokers") {
                    SettingToggleRow(
                        title = if (isZh) "允许联网搜索标的与公开行情" else "Allow Online Symbol Search & Quotes",
                        checked = prefs.allowOnlineSymbolSearch,
                        onCheckedChange = { viewModel.setAllowOnlineSymbolSearch(it) },
                    )
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                    SettingToggleRow(
                        title = if (isZh) "实时讯息自动同步翻译" else "Real-Time Market News Translation",
                        checked = prefs.realtimeTranslationEnabled,
                        onCheckedChange = { viewModel.setRealtimeTranslationEnabled(it) },
                    )
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                    SettingToggleRow(
                        title = if (isZh) "启用 QDII / 场外基金盘中参考估值" else "Enable QDII / OTC Reference Estimates",
                        checked = prefs.qdiiEstimateEnabled,
                        onCheckedChange = { viewModel.setQdiiEstimateEnabled(it) },
                    )
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                    Text(
                        text = if (isZh) "首选行情来源" else "Preferred quote source",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = MarketDataSourcePreference.entries,
                        selectedItem = prefs.marketDataSourcePreference,
                        onSelect = { viewModel.setMarketDataSourcePreference(it) },
                        labelProvider = { localizedMarketDataSourcePreference(it, isZh) },
                        modifier = Modifier.testTag("pills_settings_data_source"),
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(
                        onClick = { viewModel.runMarketSourceProbes() },
                        enabled = !state.isProbingSources,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .testTag("btn_settings_probe_sources"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        if (state.isProbingSources) {
                            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.accent)
                            Spacer(modifier = Modifier.width(8.dp))
                        }
                        Text(if (isZh) "检查各来源的连接速度" else "Check connection speeds")
                    }
                    if (state.marketSourceProbes.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            state.marketSourceProbes.forEach { probe ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (isZh) probe.labelZh else probe.labelEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkPrimary,
                                        modifier = Modifier.weight(1f),
                                    )
                                    StatusPill(
                                        text = if (isZh) probe.detailZh else probe.detailEn,
                                        color = if (probe.ok) colors.statusOk else colors.statusDanger,
                                        backgroundColor = if (probe.ok) colors.statusOkSoft else colors.statusDangerSoft,
                                    )
                                }
                            }
                        }
                    }
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                    Text(
                        text = if (isZh) "美股行情来源" else "US quote source",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = UsMarketDataSource.entries,
                        selectedItem = prefs.usMarketDataSource,
                        onSelect = { viewModel.setUsMarketDataSource(it) },
                        labelProvider = { localizedUsMarketDataSource(it, isZh) },
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(
                                text = if (isZh) "券商实盘下单（Beta）" else "Broker Live Trading (Beta)",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.inkPrimary,
                            )
                            StatusPill(
                                text = "Beta",
                                color = colors.statusWarn,
                                backgroundColor = colors.statusWarnSoft,
                            )
                        }
                        Spacer(modifier = Modifier.width(12.dp))
                        Switch(
                            checked = prefs.brokerLiveTradingBetaEnabled,
                            onCheckedChange = { wantEnable ->
                                if (wantEnable) {
                                    showEnableBetaLiveConfirm = true
                                } else {
                                    viewModel.setBrokerLiveTradingBetaEnabled(false)
                                }
                            },
                            modifier = Modifier.testTag("switch_settings_broker_live_beta"),
                        )
                    }
                    Text(
                        text = if (isZh) {
                            "默认关闭。开启后可在券商页面解锁并发送实盘委托或撤单（仅建议用于测试）；关闭时仍可正常查账、导入对账单、看期权链与行情。"
                        } else {
                            "Off by default. Opt in to test live order placement and cancellation; read-only sync, statement imports, option chains, and quotes remain available when off."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    if (prefs.brokerLiveTradingBetaEnabled) {
                        Spacer(modifier = Modifier.height(8.dp))
                        SettingToggleRow(
                            title = if (isZh) "券商只读模式（默认开启）" else "Read-only broker access (default)",
                            checked = prefs.brokerReadOnlyLock,
                            onCheckedChange = { wantLocked ->
                                if (wantLocked) {
                                    viewModel.setBrokerReadOnlyLock(true)
                                } else {
                                    showUnlockBrokerConfirm = true
                                }
                            },
                        )
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(
                        onClick = onOpenBrokerConnect,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_settings_broker_connect"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(Icons.Rounded.AccountBalance, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (isZh) "管理券商官方连接（嘉信理财 / 盈透证券）" else "Manage Broker Connections (Schwab / IBKR Flex)")
                    }
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                    Text(
                        text = if (isZh) "交易时段前台刷新间隔" else "Market-Hours Refresh Interval",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = REFRESH_INTERVAL_OPTIONS,
                        selectedItem = prefs.quoteRefreshIntervalSec,
                        onSelect = { viewModel.setQuoteRefreshIntervalSec(it) },
                        labelProvider = { s -> if (isZh) "${s} 秒" else "${s}s" },
                    )
                }
            }

            // 3. Privacy, Screenshot Policy (A01/A02) & Fail-Closed Security (B17 background scrypt)
            item {
                SectionCard(title = stringResource(R.string.settings_security)) {
                    SettingToggleRow(
                        title = if (isZh) "启动时默认隐藏金额（隐私模式）" else "Mask Amounts by Default on Startup",
                        checked = prefs.privacyDefaultMasked,
                        onCheckedChange = { viewModel.setPrivacyDefaultMasked(it) },
                    )
                    SettingToggleRow(
                        title = if (isZh) "禁止截屏与录屏" else "Block Screenshots & Screen Recording",
                        checked = prefs.blockScreenshots,
                        onCheckedChange = { viewModel.setBlockScreenshots(it) },
                    )
                    SettingToggleRow(
                        title = if (isZh) "后台切换时模糊应用预览" else "Blur Preview in App Switcher",
                        checked = prefs.blurRecentsPreview,
                        onCheckedChange = { viewModel.setBlurRecentsPreview(it) },
                    )
                    SettingToggleRow(
                        title = if (isZh) "桌面小组件显示脱敏汇总金额" else "Show Totals on Home-Screen Widget",
                        checked = prefs.widgetShowAmounts,
                        onCheckedChange = { viewModel.setWidgetShowAmounts(it) },
                    )
                    SettingToggleRow(
                        title = if (isZh) "通知栏常驻行情状态（隐私安全）" else "Privacy-Safe Persistent Market Notification",
                        checked = prefs.persistentTickerNotification,
                        onCheckedChange = { viewModel.setPersistentTickerNotification(it) },
                    )
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))

                    OutlinedTextField(
                        value = newPin,
                        onValueChange = { newPin = it },
                        label = { Text(if (isZh) "设置本地解锁安全密码（6位及以上）" else "Set Local PIN (6+ digits)") },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Button(
                        onClick = {
                            viewModel.configureLocalPinAsync(newPin) { res ->
                                if (res.isSuccess) newPin = ""
                            }
                        },
                        enabled = newPin.length >= 6 && !state.isPinBusy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        if (state.isPinBusy) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.onAccent)
                            Spacer(modifier = Modifier.width(8.dp))
                        }
                        Text(
                            text = if (prefs.pinLockEnabled) {
                                if (isZh) "更新本机安全密码" else "Update Local PIN"
                            } else {
                                if (isZh) "启用本机安全密码" else "Enable Local PIN"
                            },
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    SettingToggleRow(
                        title = if (isZh) "生物识别锁（需先配置本地安全密码）" else "Biometric Lock (Requires Local PIN)",
                        checked = prefs.biometricLockEnabled,
                        onCheckedChange = { viewModel.setBiometricLockEnabled(it) },
                    )

                    if (prefs.pinLockEnabled || prefs.biometricLockEnabled) {
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = onLockNow,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Icon(Icons.Rounded.Lock, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "立即锁定账本" else "Lock Ledger Now")
                        }
                    }

                    state.statusMessage?.let { msg ->
                        Spacer(modifier = Modifier.height(8.dp))
                        val displayMsg = when {
                            msg == "PIN_CONFIGURED" -> if (isZh) "本机安全密码已保存。" else "Local PIN saved."
                            msg == "ACCOUNT_CREATED" -> if (isZh) "已新建账户。" else "Account created."
                            msg == "ACCOUNT_UPDATED" -> if (isZh) "账户信息已更新。" else "Account updated."
                            msg == "ACCOUNT_DELETED" -> if (isZh) "已自动备份并删除账户。" else "Backed up and deleted account."
                            msg.startsWith("CLEARED:") -> {
                                val parts = msg.split(":")
                                val cnt = parts.getOrNull(1) ?: "0"
                                if (isZh) "已自动备份并清空 $cnt 条历史记录。" else "Backed up and cleared $cnt entries."
                            }
                            else -> msg
                        }
                        Text(text = displayMsg, style = MaterialTheme.typography.bodySmall, color = colors.accent)
                    }
                }
            }

            // 4. C15: Customizable Overview Sections
            item {
                SectionCard(
                    title = if (isZh) "总览模块定制" else "Customize Overview Sections",
                    trailing = {
                        TextButton(onClick = { viewModel.resetOverviewSections() }) {
                            Text(if (isZh) "恢复默认" else "Reset", color = colors.accent)
                        }
                    },
                ) {
                    OVERVIEW_CUSTOM_SECTIONS.forEach { key ->
                        SettingToggleRow(
                            title = localizedOverviewSection(key, isZh),
                            checked = key in prefs.overviewVisibleSections,
                            onCheckedChange = { viewModel.toggleOverviewSection(key) },
                        )
                    }
                }
            }

            // 4b. Round 7.2b: Credit Card Feature & Due-Date Reminders Toggles (never deletes user data)
            item {
                SectionCard(title = if (isZh) "信用卡功能与到期提醒" else "Credit Card Features & Reminders") {
                    SettingToggleRow(
                        title = if (isZh) "启用信用卡功能" else "Enable Credit Card Features",
                        checked = prefs.creditCardFeatureEnabled,
                        onCheckedChange = { viewModel.setCreditCardFeatureEnabled(it) },
                        switchTestTag = "switch_settings_cc_feature",
                    )
                    if (prefs.creditCardFeatureEnabled) {
                        SettingToggleRow(
                            title = if (isZh) "开启信用卡还款日提醒（本地通知与首页横幅）" else "Enable Credit Card Due-Date Reminders",
                            checked = prefs.creditCardRemindersEnabled,
                            onCheckedChange = { viewModel.setCreditCardRemindersEnabled(it) },
                            switchTestTag = "switch_settings_cc_reminders",
                        )
                    } else {
                        Text(
                            text = if (isZh) {
                                "关闭后仅隐藏信用卡管理入口与提醒，您已有的信用卡账户与历史流水会完整保留，随时可重新开启。"
                            } else {
                                "Disabling only hides credit card UI & reminders; existing accounts and history stay intact and can be re-enabled anytime."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                }
            }

            // 5. A05: Full Multi-Account CRUD & Tracking Modes
            item {
                SectionCard(
                    title = stringResource(R.string.settings_accounts),
                    trailing = {
                        IconButton(
                            onClick = { showCreateAccountDialog = true },
                            modifier = Modifier
                                .size(48.dp)
                                .testTag("btn_settings_add_account"),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = null, tint = colors.accent)
                        }
                    },
                ) {
                    if (state.accounts.isEmpty()) {
                        Text(
                            text = if (isZh) "暂未创建账户，点击右上角 + 新建账户。" else "No accounts created yet. Tap + to create one.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.accounts.forEachIndexed { idx, acc ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "${acc.name} (${acc.defaultCurrency})",
                                            style = MaterialTheme.typography.titleSmall,
                                            color = if (acc.archived) colors.inkMuted else colors.inkPrimary,
                                        )
                                        val sub = listOfNotNull(
                                            localizedAccountType(acc.accountType, isZh),
                                            acc.institution.takeIf { it.isNotBlank() },
                                        ).joinToString(" · ")
                                        Text(sub, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                                        if (acc.accountType == AccountType.CREDIT_CARD) {
                                            val ccMeta = CreditCardProfileCodec.decode(acc.notes, acc.defaultCurrency, acc.institution)
                                            val cardBrief = listOfNotNull(
                                                ccMeta.billingDay?.let { if (isZh) "账单日 ${it}日" else "Bill D$it" },
                                                ccMeta.dueDay?.let { if (isZh) "还款日 ${it}日" else "Due D$it" },
                                                ccMeta.last4.takeIf { it.length == 4 }?.let { if (isZh) "尾号 $it" else "••$it" },
                                                ccMeta.memo.takeIf { it.isNotBlank() }?.let {
                                                    PrivacyFormatters.maskSensitiveText(it, prefs.privacyDefaultMasked)
                                                },
                                            ).joinToString(" · ")
                                            if (cardBrief.isNotBlank()) {
                                                Text(
                                                    text = cardBrief,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.accent,
                                                )
                                            }
                                        }
                                    }
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        IconButton(onClick = { editingAccount = acc }, modifier = Modifier.size(40.dp)) {
                                            Icon(Icons.Rounded.Edit, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                                        }
                                        IconButton(onClick = { deletingAccount = acc }, modifier = Modifier.size(40.dp)) {
                                            Icon(Icons.Rounded.Delete, contentDescription = if (isZh) "删除账户" else "Delete account", tint = colors.statusDanger, modifier = Modifier.size(18.dp))
                                        }
                                        Switch(
                                            checked = !acc.archived,
                                            onCheckedChange = { active -> viewModel.toggleAccountArchived(acc.id, !active) },
                                        )
                                    }
                                }
                                SegmentedPillBar(
                                    items = TrackingMode.entries,
                                    selectedItem = acc.defaultTrackingMode,
                                    onSelect = { mode -> viewModel.updateAccountTrackingMode(acc.id, mode) },
                                    labelProvider = { mode ->
                                        when (mode) {
                                            TrackingMode.BALANCE_ONLY -> if (isZh) "仅余额" else "Balance"
                                            TrackingMode.HOLDINGS_SNAPSHOT -> if (isZh) "持仓快照" else "Snapshot"
                                            TrackingMode.TRANSACTIONS_FULL -> if (isZh) "完整流水" else "Full Tx"
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // 6. Data Management, User Manual & Local Auto Backups
            item {
                SectionCard(title = if (isZh) "数据管理与使用指南" else "Data Management & User Manual") {
                    Text(
                        text = if (isZh) {
                            "已保留本地自动快照：${state.autoBackupCount} 份 · 当前有效流水 ${state.activeEventCount} 笔"
                        } else {
                            "Retained automatic snapshots: ${state.autoBackupCount} · Active entries: ${state.activeEventCount}"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = onOpenUserManual,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_settings_user_manual"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Icon(Icons.Rounded.MenuBook, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (isZh) "查看星阶使用指南（6 章操作手册）" else "Open User Manual (6 Chapters)")
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedButton(
                        onClick = { showClearAllDialog = true },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("btn_settings_clear_all"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.55f)),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.statusDanger),
                    ) {
                        Icon(Icons.Rounded.DeleteSweep, null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(if (isZh) "一键清空历史流水（两步确认+自动备份）" else "Clear All Ledger History (2-Step + Auto Backup)")
                    }
                }
            }

            item {
                Text(
                    text = stringResource(R.string.footer_version_clean, BuildConfig.VERSION_NAME),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 8.dp),
                )
            }
        }
    }

    // Explicit Beta opt-in confirmation dialog before enabling Broker Live Trading (Beta)
    if (showEnableBetaLiveConfirm && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showEnableBetaLiveConfirm = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (isZh) "开启券商实盘下单（Beta）？" else "Enable Broker Live Trading (Beta)?",
                    color = colors.inkPrimary,
                )
            },
            text = {
                Text(
                    text = if (isZh) {
                        "此功能目前为 Beta 测试版本，仍在持续验证中，可能存在边界场景问题，仅建议用于测试目的。\n\n" +
                            "如提交委托或撤单后响应超时、结果不明，请务必先登录券商官方客户端核对实际委托与成交，切勿盲目重试。"
                    } else {
                        "This is a Beta experimental feature currently under testing and may have edge-case bugs. It is recommended for testing purposes only.\n\n" +
                            "If an order or cancellation times out or returns an unclear status, always verify orders and fills directly at your broker before retrying."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.setBrokerLiveTradingBetaEnabled(true)
                        showEnableBetaLiveConfirm = false
                    },
                    modifier = Modifier.testTag("btn_confirm_enable_broker_live_beta"),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusWarn, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "了解风险并开启 Beta" else "Understand & Enable Beta")
                }
            },
            dismissButton = {
                TextButton(onClick = { showEnableBetaLiveConfirm = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // Risk confirmation dialog before disabling Read-only broker access (default)
    if (showUnlockBrokerConfirm && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showUnlockBrokerConfirm = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (isZh) "开启实盘交易？" else "Enable live trading?",
                    color = colors.inkPrimary,
                )
            },
            text = {
                Text(
                    text = if (isZh) {
                        "关闭只读模式后，确认的委托和撤单会影响真实账户。如果只想查账、看行情或导入对账单，请保留只读模式。"
                    } else {
                        "Turning off read-only access lets you send real orders and cancellations. Keep read-only access for balances, quotes and statement imports."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.setBrokerReadOnlyLock(false)
                        showUnlockBrokerConfirm = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusWarn, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "开启实盘交易" else "Enable live trading")
                }
            },
            dismissButton = {
                TextButton(onClick = { showUnlockBrokerConfirm = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // Create Account Dialog
    if (showCreateAccountDialog) {
        AccountEditorDialog(
            title = if (isZh) "新建账户" else "Create Account",
            initialName = "",
            initialInstitution = "",
            initialType = AccountType.BROKER,
            initialCurrency = prefs.baseCurrency,
            initialTrackingMode = TrackingMode.TRANSACTIONS_FULL,
            initialIncludeInInvestment = true,
            initialNotes = null,
            isCreate = true,
            isZh = isZh,
            privacyMasked = prefs.privacyDefaultMasked,
            creditCardFeatureEnabled = prefs.creditCardFeatureEnabled,
            onDismiss = { showCreateAccountDialog = false },
            onSave = { name, inst, type, currency, mode, includeInv, notes ->
                viewModel.createAccount(
                    name = name,
                    institution = inst,
                    accountType = type,
                    defaultCurrency = currency,
                    defaultTrackingMode = mode,
                    includeInInvestment = includeInv,
                    notes = notes,
                )
                showCreateAccountDialog = false
            },
        )
    }

    // Edit Existing Account Dialog
    editingAccount?.let { acc ->
        AccountEditorDialog(
            title = if (isZh) "编辑账户" else "Edit Account",
            initialName = acc.name,
            initialInstitution = acc.institution,
            initialType = acc.accountType,
            initialCurrency = acc.defaultCurrency,
            initialTrackingMode = acc.defaultTrackingMode,
            initialIncludeInInvestment = acc.includeInInvestment,
            initialNotes = acc.notes,
            isCreate = false,
            isZh = isZh,
            privacyMasked = prefs.privacyDefaultMasked,
            creditCardFeatureEnabled = prefs.creditCardFeatureEnabled,
            onDismiss = { editingAccount = null },
            onSave = { name, inst, _, currency, mode, includeInv, notes ->
                viewModel.updateAccountDetails(
                    accountId = acc.id,
                    name = name,
                    institution = inst,
                    defaultCurrency = currency,
                    defaultTrackingMode = mode,
                    includeInInvestment = includeInv,
                    notes = notes,
                )
                editingAccount = null
            },
        )
    }

    deletingAccount?.takeIf { !isAppLocked }?.let { acc ->
        val counts = deletingAccountCounts
        AlertDialog(
            onDismissRequest = { deletingAccount = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (deletingAccountStep == 1) {
                        if (isZh) "删除账户 · ${acc.name}" else "Delete Account · ${acc.name}"
                    } else {
                        if (isZh) "二次确认：永久删除账户" else "Final Confirmation: Delete Account"
                    },
                    color = colors.statusDanger,
                )
            },
            text = {
                Text(
                    text = if (deletingAccountStep == 1) {
                        if (isZh) {
                            "该账户包含 ${counts?.assetCount ?: 0} 项持仓、${counts?.eventCount ?: 0} 笔交易流水。删除前系统会自动创建本地快照。"
                        } else {
                            "This account has ${counts?.assetCount ?: 0} holding(s) and ${counts?.eventCount ?: 0} ledger entries. An automatic backup is created first."
                        }
                    } else {
                        if (isZh) {
                            "确认永久删除账户「${acc.name}」及其全部关联记录？"
                        } else {
                            "Permanently delete ${acc.name} and all linked records?"
                        }
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            },
            confirmButton = {
                if (deletingAccountStep == 1) {
                    Button(
                        onClick = { deletingAccountStep = 2 },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "下一步" else "Next")
                    }
                } else {
                    Button(
                        onClick = {
                            viewModel.deleteAccountCascade(acc.id, hardDelete = true)
                            deletingAccount = null
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    ) {
                        Text(if (isZh) "确认删除" else "Delete")
                    }
                }
            },
            dismissButton = {
                TextButton(onClick = { if (deletingAccountStep == 2) deletingAccountStep = 1 else deletingAccount = null }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showClearAllDialog) {
        ClearAllLedgerHistoryDialog(
            activeEventCount = state.activeEventCount,
            isZh = isZh,
            onDismiss = { showClearAllDialog = false },
            onConfirmClear = { keepAccounts ->
                showClearAllDialog = false
                viewModel.clearAllLedgerHistory(keepAccounts = keepAccounts)
            },
        )
    }
}

@Composable
private fun AccountEditorDialog(
    title: String,
    initialName: String,
    initialInstitution: String,
    initialType: AccountType,
    initialCurrency: String,
    initialTrackingMode: TrackingMode,
    initialIncludeInInvestment: Boolean,
    initialNotes: String?,
    isCreate: Boolean,
    isZh: Boolean,
    privacyMasked: Boolean,
    creditCardFeatureEnabled: Boolean = true,
    onDismiss: () -> Unit,
    onSave: (String, String, AccountType, String, TrackingMode, Boolean, String?) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    var name by rememberSaveable { mutableStateOf(initialName) }
    var institution by rememberSaveable { mutableStateOf(initialInstitution) }
    var type by rememberSaveable { mutableStateOf(initialType) }
    var currency by rememberSaveable { mutableStateOf(initialCurrency) }
    var trackingMode by rememberSaveable { mutableStateOf(initialTrackingMode) }
    var includeInv by rememberSaveable { mutableStateOf(initialIncludeInInvestment) }
    var cardFields by remember(initialNotes, initialCurrency, initialInstitution) {
        mutableStateOf(
            if (initialType == AccountType.CREDIT_CARD) {
                CreditCardFormFieldsState.fromMeta(
                    CreditCardProfileCodec.decode(initialNotes, initialCurrency, initialInstitution),
                    initialCurrency,
                )
            } else {
                CreditCardFormFieldsState()
            },
        )
    }

    if (LocalAppLocked.current) return

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = { Text(title, color = colors.inkPrimary) },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(if (isZh) "账户名称" else "Account Name") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = institution,
                    onValueChange = { institution = it },
                    label = { Text(if (isZh) "所属机构 / 发卡行（可选）" else "Institution / Issuer (Optional)") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
                if (isCreate) {
                    val accountTypeChoices = if (creditCardFeatureEnabled) {
                        listOf(AccountType.BROKER, AccountType.FUND_PLATFORM, AccountType.BANK, AccountType.CRYPTO_EXCHANGE, AccountType.CREDIT_CARD)
                    } else {
                        listOf(AccountType.BROKER, AccountType.FUND_PLATFORM, AccountType.BANK, AccountType.CRYPTO_EXCHANGE)
                    }
                    SegmentedPillBar(
                        items = accountTypeChoices,
                        selectedItem = type,
                        onSelect = { nextType ->
                            type = nextType
                            if (nextType == AccountType.CREDIT_CARD) {
                                includeInv = false
                                trackingMode = TrackingMode.BALANCE_ONLY
                            }
                        },
                        labelProvider = { localizedAccountType(it, isZh) },
                    )
                }
                SegmentedPillBar(
                    items = GildstepConstants.SUPPORTED_CURRENCIES.take(6),
                    selectedItem = currency,
                    onSelect = { currency = it },
                    labelProvider = { it },
                )
                if (type == AccountType.CREDIT_CARD) {
                    CreditCardMetaFieldsSection(
                        fields = cardFields,
                        onFieldsChange = { cardFields = it },
                        isZh = isZh,
                        privacyMasked = privacyMasked,
                        showIssuerField = false,
                    )
                } else {
                    SegmentedPillBar(
                        items = TrackingMode.entries,
                        selectedItem = trackingMode,
                        onSelect = { trackingMode = it },
                        labelProvider = { mode ->
                            when (mode) {
                                TrackingMode.BALANCE_ONLY -> if (isZh) "仅余额" else "Balance"
                                TrackingMode.HOLDINGS_SNAPSHOT -> if (isZh) "持仓快照" else "Snapshot"
                                TrackingMode.TRANSACTIONS_FULL -> if (isZh) "完整流水" else "Full Tx"
                            }
                        },
                    )
                    SettingToggleRow(
                        title = if (isZh) "计入「投资资产」口径" else "Include in Investment Scope",
                        checked = includeInv,
                        onCheckedChange = { includeInv = it },
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val encodedNotes = if (type == AccountType.CREDIT_CARD) {
                        val meta = cardFields.toProfileMeta(currency = currency, fallbackIssuer = institution)
                        CreditCardProfileCodec.encode(meta)
                    } else {
                        initialNotes
                    }
                    val resolvedInst = if (type == AccountType.CREDIT_CARD) {
                        institution.trim().ifEmpty { cardFields.issuer.trim() }
                    } else {
                        institution
                    }
                    onSave(name, resolvedInst, type, currency, trackingMode, includeInv, encodedNotes)
                },
                enabled = name.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
            ) {
                Text(stringResource(R.string.action_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
            }
        },
    )
}

@Composable
private fun SettingToggleRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    switchTestTag: String? = null,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.inkPrimary,
            modifier = Modifier.weight(1f),
        )
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            modifier = if (switchTestTag != null) Modifier.testTag(switchTestTag) else Modifier,
        )
    }
}
