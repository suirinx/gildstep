package io.github.suirinx.gildstep.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.AddCircleOutline
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.PieChartOutline
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.AddCircle
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.PieChart
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.StorageHealthState
import io.github.suirinx.gildstep.ui.components.BiometricLockOverlay
import io.github.suirinx.gildstep.ui.components.CorruptedStorageBanner
import io.github.suirinx.gildstep.ui.screens.DraftEditorPrefill
import io.github.suirinx.gildstep.ui.screens.HoldingsScreen
import io.github.suirinx.gildstep.ui.screens.OverviewScreen
import io.github.suirinx.gildstep.ui.screens.PlanScreen
import io.github.suirinx.gildstep.ui.screens.QrScannerScreen
import io.github.suirinx.gildstep.ui.screens.QuickRecordScreen
import io.github.suirinx.gildstep.ui.screens.SyncSettingsScreen
import io.github.suirinx.gildstep.ui.theme.GildstepTheme
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.GildstepViewModel

enum class GildstepTab(
    val labelRes: Int,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector,
    val testTag: String,
) {
    OVERVIEW(
        labelRes = R.string.nav_overview,
        selectedIcon = Icons.Rounded.AccountBalanceWallet,
        unselectedIcon = Icons.Outlined.AccountBalanceWallet,
        testTag = "nav_tab_overview",
    ),
    HOLDINGS(
        labelRes = R.string.nav_holdings,
        selectedIcon = Icons.Rounded.PieChart,
        unselectedIcon = Icons.Outlined.PieChartOutline,
        testTag = "nav_tab_holdings",
    ),
    PLAN(
        labelRes = R.string.nav_plan,
        selectedIcon = Icons.Rounded.CalendarMonth,
        unselectedIcon = Icons.Outlined.CalendarMonth,
        testTag = "nav_tab_plan",
    ),
    RECORD(
        labelRes = R.string.nav_record,
        selectedIcon = Icons.Rounded.AddCircle,
        unselectedIcon = Icons.Outlined.AddCircleOutline,
        testTag = "nav_tab_record",
    ),
    SYNC(
        labelRes = R.string.nav_sync,
        selectedIcon = Icons.Rounded.Sync,
        unselectedIcon = Icons.Outlined.Sync,
        testTag = "nav_tab_sync",
    ),
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun GildstepApp(
    viewModel: GildstepViewModel,
    onRequestBiometricUnlock: () -> Unit = { viewModel.unlockWithBiometric() },
    onApplyLocale: (AppLocale) -> Unit = {},
    onUpdateBackgroundReminderSchedule: (Boolean) -> Unit = {},
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val prefs = uiState.preferences

    var currentTab by rememberSaveable { mutableStateOf(GildstepTab.OVERVIEW) }
    var showQrScanner by rememberSaveable { mutableStateOf(false) }
    var draftPrefill by remember { mutableStateOf<DraftEditorPrefill>(DraftEditorPrefill.Create) }
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(uiState.statusMessage) {
        val msg = uiState.statusMessage
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearStatusMessage()
        }
    }

    GildstepTheme(
        themeMode = prefs.themeMode,
        themePreset = prefs.themePreset,
        colorConvention = prefs.colorConvention,
    ) {
        val colors = GildstepThemeTokens.colors
        Box(
            modifier = Modifier
                .fillMaxSize()
                .semantics { testTagsAsResourceId = true },
        ) {
            if (showQrScanner) {
                Scaffold(
                    contentWindowInsets = WindowInsets.safeDrawing,
                    containerColor = colors.canvas,
                ) { innerPadding ->
                    QrScannerScreen(
                        onBack = { showQrScanner = false },
                        onUriCaptured = { uri ->
                            showQrScanner = false
                            viewModel.applyPairingUri(uri)
                        },
                        modifier = Modifier.padding(innerPadding),
                    )
                }
            } else {
                Scaffold(
                    modifier = Modifier.fillMaxSize(),
                    contentWindowInsets = WindowInsets.safeDrawing,
                    containerColor = colors.canvas,
                    snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
                    bottomBar = {
                        Column {
                            HorizontalDivider(color = colors.border)
                            NavigationBar(
                                containerColor = colors.card,
                                tonalElevation = 0.dp,
                            ) {
                                GildstepTab.entries.forEach { tab ->
                                    val selected = tab == currentTab
                                    NavigationBarItem(
                                        selected = selected,
                                        onClick = { currentTab = tab },
                                        modifier = Modifier.testTag(tab.testTag),
                                        icon = {
                                            Icon(
                                                imageVector = if (selected) tab.selectedIcon else tab.unselectedIcon,
                                                contentDescription = stringResource(tab.labelRes),
                                            )
                                        },
                                        label = {
                                            Text(
                                                text = stringResource(tab.labelRes),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        },
                                        colors = NavigationBarItemDefaults.colors(
                                            selectedIconColor = colors.accent,
                                            selectedTextColor = colors.accent,
                                            indicatorColor = colors.accentSoft,
                                            unselectedIconColor = colors.inkMuted,
                                            unselectedTextColor = colors.inkMuted,
                                        ),
                                    )
                                }
                            }
                        }
                    },
                ) { innerPadding ->
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding),
                    ) {
                        val health = uiState.storageHealth
                        if (health is StorageHealthState.CorruptedReadOnly) {
                            CorruptedStorageBanner(
                                health = health,
                                onResetConfirmed = viewModel::resetCorruptedVaultAfterUserConfirmation,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                        }

                        Box(modifier = Modifier.weight(1f)) {
                            when (currentTab) {
                                GildstepTab.OVERVIEW -> OverviewScreen(
                                    uiState = uiState,
                                    onTogglePrivacy = viewModel::togglePrivacyMask,
                                    onOpenSyncTab = { currentTab = GildstepTab.SYNC },
                                )

                                GildstepTab.HOLDINGS -> HoldingsScreen(
                                    uiState = uiState,
                                    onEditActivity = { act ->
                                        draftPrefill = DraftEditorPrefill.EditActivity(act)
                                        currentTab = GildstepTab.RECORD
                                    },
                                    onReverseActivity = { act ->
                                        draftPrefill = DraftEditorPrefill.ReverseActivity(act)
                                        currentTab = GildstepTab.RECORD
                                    },
                                )

                                GildstepTab.PLAN -> PlanScreen(
                                    uiState = uiState,
                                )

                                GildstepTab.RECORD -> QuickRecordScreen(
                                    uiState = uiState,
                                    prefill = draftPrefill,
                                    onClearPrefill = { draftPrefill = DraftEditorPrefill.Create },
                                    onParseNl = { sentence -> viewModel.parseNlInput(sentence) },
                                    onSubmitTransaction = viewModel::createTransactionDraft,
                                    onSubmitCashFlow = viewModel::createCashFlowDraft,
                                    onSubmitNote = viewModel::createJournalNoteDraft,
                                    onSubmitEdit = viewModel::createEditDraft,
                                    onSubmitReverse = viewModel::createReverseDraft,
                                )

                                GildstepTab.SYNC -> SyncSettingsScreen(
                                    uiState = uiState,
                                    onSwitchMode = viewModel::switchMode,
                                    onSyncNow = { replaceConflict ->
                                        viewModel.syncNow(allowReplaceSameRevisionConflict = replaceConflict)
                                    },
                                    onOpenQrScanner = { showQrScanner = true },
                                    onBindSafFolder = { uri -> viewModel.bindSafFolderUri(uri) },
                                    onSavePassphrase = { pass ->
                                        viewModel.savePassphraseAndCredentials(passphrase = pass)
                                    },
                                    onSaveWebdavCredentials = { user, pass ->
                                        viewModel.savePassphraseAndCredentials(
                                            webdavUsername = user,
                                            webdavPassword = pass,
                                        )
                                    },
                                    onSaveLanToken = { token ->
                                        viewModel.savePassphraseAndCredentials(lanToken = token)
                                    },
                                    onSetThemeMode = viewModel::setThemeMode,
                                    onSetThemePreset = viewModel::setThemePreset,
                                    onSetColorConvention = viewModel::setColorConvention,
                                    onSetLocale = { loc ->
                                        viewModel.setLocale(loc)
                                        onApplyLocale(loc)
                                    },
                                    onSetDefaultPrivacyMasked = viewModel::setPrivacyDefaultMasked,
                                    onSetBiometricLock = viewModel::setBiometricLockEnabled,
                                    onSetBackgroundReminder = { enabled ->
                                        viewModel.setBackgroundReminderEnabled(enabled)
                                        onUpdateBackgroundReminderSchedule(enabled)
                                    },
                                )
                            }
                        }
                    }
                }
            }

            if (uiState.isLocked) {
                BiometricLockOverlay(
                    onRequestUnlock = onRequestBiometricUnlock,
                )
            }
        }
    }
}
