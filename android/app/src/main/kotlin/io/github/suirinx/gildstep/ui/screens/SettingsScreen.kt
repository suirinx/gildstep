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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Lock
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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.GildstepConstants
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedThemeMode
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
    onApplyLocale: (AppLocale) -> Unit,
    onLockNow: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val prefs = state.preferences
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val effectiveLocale = if (isZh) AppLocale.ZH_CN else AppLocale.EN

    var newPin by rememberSaveable { mutableStateOf("") }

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
            // Appearance & Display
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
                    Text(if (isZh) "配色方案" else "Color Palette", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                    Spacer(modifier = Modifier.height(6.dp))
                    SegmentedPillBar(
                        items = AppThemePreset.entries,
                        selectedItem = prefs.themePreset,
                        onSelect = { viewModel.setThemePreset(it) },
                        labelProvider = { preset ->
                            when (preset) {
                                AppThemePreset.K2_CHAMPAGNE -> if (isZh) "松烟香槟" else "Champagne"
                                AppThemePreset.N2_SLATE -> if (isZh) "星夜石板" else "Slate"
                                AppThemePreset.K1_LAVENDER -> if (isZh) "霜紫" else "Lavender"
                                AppThemePreset.K2_STONE -> if (isZh) "暖岩" else "Warm Stone"
                            }
                        },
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

            // Strict Fail-Closed Security & Privacy
            item {
                SectionCard(title = stringResource(R.string.settings_security)) {
                    SettingToggleRow(
                        title = if (isZh) "启动时默认隐藏金额" else "Mask Amounts by Default",
                        checked = prefs.privacyDefaultMasked,
                        onCheckedChange = { viewModel.setPrivacyDefaultMasked(it) },
                    )
                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))

                    OutlinedTextField(
                        value = newPin,
                        onValueChange = { newPin = it },
                        label = { Text(if (isZh) "设置本地解锁 PIN（6位及以上）" else "Set Local PIN (6+ digits)") },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Button(
                        onClick = {
                            if (viewModel.configureLocalPin(newPin).isSuccess) {
                                newPin = ""
                            }
                        },
                        enabled = newPin.length >= 6,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Text(
                            text = if (prefs.pinLockEnabled) {
                                if (isZh) "更新本机 PIN 码" else "Update Local PIN"
                            } else {
                                if (isZh) "启用本机 PIN 码" else "Enable Local PIN"
                            },
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    SettingToggleRow(
                        title = if (isZh) "生物识别锁（需先配置本地 PIN）" else "Biometric Lock (Requires Local PIN)",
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
                        Text(text = msg, style = MaterialTheme.typography.bodySmall, color = colors.accent)
                    }
                }
            }

            // Accounts & Default Tracking Mode
            item {
                SectionCard(title = stringResource(R.string.settings_accounts)) {
                    if (state.accounts.isEmpty()) {
                        Text(
                            text = if (isZh) "暂未创建账户。" else "No accounts created yet.",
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
                                    Text(
                                        text = "${acc.name} (${acc.defaultCurrency})",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    Switch(
                                        checked = !acc.archived,
                                        onCheckedChange = { active -> viewModel.toggleAccountArchived(acc.id, !active) },
                                    )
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

            // Local Auto Backups Count & Clean Footer
            item {
                SectionCard(title = stringResource(R.string.settings_backups)) {
                    Text(
                        text = if (isZh) {
                            "已保留本地自动快照：${state.autoBackupCount} 份"
                        } else {
                            "Retained automatic snapshots: ${state.autoBackupCount}"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                }
            }

            item {
                Text(
                    text = stringResource(R.string.footer_version_clean),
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
}

@Composable
private fun SettingToggleRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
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
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}
