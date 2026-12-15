package io.github.suirinx.gildstep.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.AddCircle
import androidx.compose.material.icons.rounded.Assessment
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Flag
import androidx.compose.material.icons.rounded.HealthAndSafety
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.PieChart
import androidx.compose.material.icons.rounded.ReceiptLong
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.ui.components.FailClosedLockOverlay
import io.github.suirinx.gildstep.ui.components.GildstepBrandMark
import io.github.suirinx.gildstep.ui.components.SyncBadgeChip
import io.github.suirinx.gildstep.ui.screens.AssetDetailScreen
import io.github.suirinx.gildstep.ui.screens.ConflictResolutionScreen
import io.github.suirinx.gildstep.ui.screens.DataHealthScreen
import io.github.suirinx.gildstep.ui.screens.HoldingsScreen
import io.github.suirinx.gildstep.ui.screens.ImportAndOcrScreen
import io.github.suirinx.gildstep.ui.screens.LedgerScreen
import io.github.suirinx.gildstep.ui.screens.OnboardingScreen
import io.github.suirinx.gildstep.ui.screens.OverviewScreen
import io.github.suirinx.gildstep.ui.screens.PlanScreen
import io.github.suirinx.gildstep.ui.screens.QrScannerScreen
import io.github.suirinx.gildstep.ui.screens.QuickRecordSheet
import io.github.suirinx.gildstep.ui.screens.RecoveryScreen
import io.github.suirinx.gildstep.ui.screens.ReturnsScreen
import io.github.suirinx.gildstep.ui.screens.SettingsScreen
import io.github.suirinx.gildstep.ui.screens.SyncSettingsScreen
import io.github.suirinx.gildstep.ui.theme.GildstepTheme
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel
import io.github.suirinx.gildstep.viewmodel.LedgerViewModel
import io.github.suirinx.gildstep.viewmodel.OnboardingViewModel
import io.github.suirinx.gildstep.viewmodel.OverviewViewModel
import io.github.suirinx.gildstep.viewmodel.PlanViewModel
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel
import io.github.suirinx.gildstep.viewmodel.ReturnsViewModel
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel
import io.github.suirinx.gildstep.viewmodel.SyncViewModel

enum class PrimaryTab(
    val tag: String,
    val labelRes: Int,
    val icon: ImageVector,
) {
    OVERVIEW("nav_tab_overview", R.string.nav_overview, Icons.Rounded.AccountBalanceWallet),
    HOLDINGS("nav_tab_holdings", R.string.nav_holdings, Icons.Rounded.PieChart),
    RECORD("nav_tab_record", R.string.nav_record, Icons.Rounded.AddCircle),
    LEDGER("nav_tab_ledger", R.string.nav_ledger, Icons.Rounded.ReceiptLong),
    RETURNS("nav_tab_returns", R.string.nav_returns, Icons.Rounded.Assessment),
}

enum class SecondaryOverlay {
    NONE,
    PLAN,
    DATA_HEALTH,
    IMPORT_OCR,
    SYNC,
    QR_SCANNER,
    CONFLICTS,
    SETTINGS,
}

/**
 * Root Gildstep v1.0.0 Compose shell implementing Spec §4.2 & §4.4:
 * 1. Strict Fail-Closed Lock Screen (Biometric + Mandatory local PIN)
 * 2. Isolated-Copy Read-Only Recovery Screen (forbids onboarding on any orphan/corrupted file!)
 * 3. Zero-Demo 3-Step Onboarding Wizard
 * 4. 5-Tab Labeled Everyday Scaffold (`总览 · 持仓 · ＋ · 流水 · 收益`) + Top Overflow Menu
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GildstepApp(
    container: GildstepAppContainer,
    onRequestBiometricUnlock: () -> Unit = {},
    onApplyLocale: (AppLocale) -> Unit = {},
) {
    val prefs by container.preferencesRepo.preferences.collectAsStateWithLifecycle()
    val bootState by container.recoveryGuard.bootState.collectAsStateWithLifecycle()
    val lockState by container.lockManager.state.collectAsStateWithLifecycle()
    val privacyMasked by container.privacyMasked.collectAsStateWithLifecycle()

    val onboardingVm = remember(container) { OnboardingViewModel(container) }
    val overviewVm = remember(container) { OverviewViewModel(container) }
    val holdingsVm = remember(container) { HoldingsViewModel(container) }
    val ledgerVm = remember(container) { LedgerViewModel(container) }
    val returnsVm = remember(container) { ReturnsViewModel(container) }
    val planVm = remember(container) { PlanViewModel(container) }
    val quickRecordVm = remember(container) { QuickRecordViewModel(container) }
    val importOcrVm = remember(container) { ImportOcrViewModel(container) }
    val syncVm = remember(container) { SyncViewModel(container) }
    val settingsVm = remember(container) { SettingsViewModel(container) }

    GildstepTheme(
        themeMode = prefs.themeMode,
        themePreset = prefs.themePreset,
        colorConvention = prefs.colorConvention,
    ) {
        val colors = GildstepThemeTokens.colors

        // Gate 1: Strict Fail-Closed Device Lock (overrides everything!)
        if (lockState.isLocked) {
            FailClosedLockOverlay(
                lockState = lockState,
                onRequestBiometricUnlock = onRequestBiometricUnlock,
                onSubmitPin = { pin -> container.lockManager.verifyPinAndUnlock(pin) },
            )
            return@GildstepTheme
        }

        // Gate 2: Fail-Closed Read-Only Recovery (forbids first-run onboarding!)
        val currentBoot = bootState
        if (currentBoot is VaultBootState.CorruptedReadOnly) {
            RecoveryScreen(
                corruptedState = currentBoot,
                recoveryGuard = container.recoveryGuard,
                onRecoveredOrReset = {
                    overviewVm.refresh()
                },
            )
            return@GildstepTheme
        }

        // Lift navigation state above onboarding so Step 3 CTAs land directly on the chosen route
        var activeTab by rememberSaveable { mutableStateOf(PrimaryTab.OVERVIEW) }
        var overlay by rememberSaveable { mutableStateOf(SecondaryOverlay.NONE) }
        var overflowExpanded by remember { mutableStateOf(false) }

        // Gate 3: Zero-Demo 3-Step Self-Guided Onboarding
        val needsOnboarding = currentBoot is VaultBootState.CleanNeedsOnboarding ||
            (currentBoot is VaultBootState.HealthyExisting && !currentBoot.onboardingCompleted && !prefs.onboardingCompleted)
        if (needsOnboarding) {
            OnboardingScreen(
                viewModel = onboardingVm,
                recoveryGuard = container.recoveryGuard,
                onApplyLocale = onApplyLocale,
                onNavigateToQuickRecord = { eventType ->
                    quickRecordVm.updateField { it.copy(eventType = eventType) }
                    overlay = SecondaryOverlay.NONE
                    activeTab = PrimaryTab.RECORD
                },
                onNavigateToImport = {
                    overlay = SecondaryOverlay.IMPORT_OCR
                },
                onRestoredExisting = {
                    overviewVm.refresh()
                    holdingsVm.refresh()
                    ledgerVm.reload()
                },
            )
            return@GildstepTheme
        }

        // Gate 4: 5-Tab Labeled Everyday Scaffold

        val overviewState by overviewVm.uiState.collectAsStateWithLifecycle()
        val holdingsState by holdingsVm.uiState.collectAsStateWithLifecycle()

        // Asset detail full-screen overlay
        val selectedDetail = holdingsState.selectedDetail
        if (selectedDetail != null) {
            AssetDetailScreen(
                detail = selectedDetail,
                baseCurrency = holdingsState.baseCurrency,
                privacyMasked = privacyMasked,
                onBack = { holdingsVm.closeAssetDetail() },
                onQuickAction = { eventType ->
                    holdingsVm.closeAssetDetail()
                    quickRecordVm.prefillFromCandidate(
                        eventType = eventType,
                        symbol = selectedDetail.holding.symbol,
                        market = selectedDetail.holding.market,
                        name = selectedDetail.holding.name,
                        quantityText = null,
                        priceText = null,
                        amountText = null,
                        currency = selectedDetail.holding.currency,
                        businessDate = java.time.LocalDate.now().toString(),
                        note = null,
                    )
                    activeTab = PrimaryTab.RECORD
                },
                onAddAlert = { kind, priceScaled ->
                    holdingsVm.addPriceAlert(selectedDetail.holding, kind, priceScaled)
                },
            )
            return@GildstepTheme
        }

        // Secondary overlays launched from Top Overflow Menu or Sync Badge
        when (overlay) {
            SecondaryOverlay.PLAN -> {
                PlanScreen(
                    viewModel = planVm,
                    privacyMasked = privacyMasked,
                    onBack = { overlay = SecondaryOverlay.NONE },
                    onOpenDataHealth = { overlay = SecondaryOverlay.DATA_HEALTH },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.DATA_HEALTH -> {
                DataHealthScreen(
                    viewModel = planVm,
                    isZh = isChineseLocale(),
                    onBack = { overlay = SecondaryOverlay.NONE },
                    onOpenConflicts = { overlay = SecondaryOverlay.CONFLICTS },
                    onOpenSync = { overlay = SecondaryOverlay.SYNC },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.IMPORT_OCR -> {
                ImportAndOcrScreen(
                    viewModel = importOcrVm,
                    accounts = quickRecordVm.uiState.collectAsStateWithLifecycle().value.accounts,
                    privacyMasked = privacyMasked,
                    onBack = { overlay = SecondaryOverlay.NONE },
                    onSendCandidateToQuickRecord = { candidate ->
                        quickRecordVm.prefillFromCandidate(
                            eventType = candidate.eventType,
                            symbol = candidate.symbol,
                            market = candidate.market,
                            name = candidate.name,
                            quantityText = candidate.quantityText,
                            priceText = candidate.priceText,
                            amountText = candidate.amountText,
                            currency = candidate.currency,
                            businessDate = candidate.businessDate,
                            note = "OCR: ${candidate.name}",
                        )
                        overlay = SecondaryOverlay.NONE
                        activeTab = PrimaryTab.RECORD
                    },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.SYNC -> {
                SyncSettingsScreen(
                    viewModel = syncVm,
                    onBack = { overlay = SecondaryOverlay.NONE },
                    onOpenConflicts = { overlay = SecondaryOverlay.CONFLICTS },
                    onOpenQrScanner = { overlay = SecondaryOverlay.QR_SCANNER },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.QR_SCANNER -> {
                QrScannerScreen(
                    onBack = { overlay = SecondaryOverlay.SYNC },
                    onUriCaptured = { rawUri ->
                        syncVm.startQrPairing(rawUri)
                        overlay = SecondaryOverlay.SYNC
                    },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.CONFLICTS -> {
                ConflictResolutionScreen(
                    viewModel = syncVm,
                    privacyMasked = privacyMasked,
                    onBack = { overlay = SecondaryOverlay.SYNC },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.SETTINGS -> {
                SettingsScreen(
                    viewModel = settingsVm,
                    onBack = { overlay = SecondaryOverlay.NONE },
                    onApplyLocale = onApplyLocale,
                    onLockNow = { container.lockManager.lockApp("User tapped lock") },
                )
                return@GildstepTheme
            }

            SecondaryOverlay.NONE -> Unit
        }

        Scaffold(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.canvas),
            containerColor = colors.canvas,
            contentWindowInsets = WindowInsets.safeDrawing,
            topBar = {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = colors.canvas,
                        titleContentColor = colors.inkPrimary,
                    ),
                    title = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            GildstepBrandMark(size = 28.dp)
                            Text(
                                text = stringResource(R.string.app_name),
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    },
                    actions = {
                        SyncBadgeChip(
                            status = overviewState.syncBadge,
                            pendingCount = overviewState.pendingOutboxCount,
                            onClick = { overlay = SecondaryOverlay.SYNC },
                            modifier = Modifier.testTag("btn_top_sync_badge"),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        IconButton(
                            onClick = { container.togglePrivacyMask() },
                            modifier = Modifier
                                .size(48.dp)
                                .testTag("btn_privacy_toggle"),
                        ) {
                            Icon(
                                imageVector = if (privacyMasked) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                contentDescription = stringResource(R.string.cd_toggle_privacy),
                                tint = if (privacyMasked) colors.accent else colors.inkSecondary,
                            )
                        }
                        Box {
                            IconButton(
                                onClick = { overflowExpanded = true },
                                modifier = Modifier
                                    .size(48.dp)
                                    .testTag("btn_overflow_menu"),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.MoreVert,
                                    contentDescription = stringResource(R.string.cd_more_menu),
                                    tint = colors.inkPrimary,
                                )
                            }
                            DropdownMenu(
                                expanded = overflowExpanded,
                                onDismissRequest = { overflowExpanded = false },
                                containerColor = colors.card,
                            ) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.menu_plan), color = colors.inkPrimary) },
                                    leadingIcon = { Icon(Icons.Rounded.Flag, null, tint = colors.accent) },
                                    onClick = {
                                        overflowExpanded = false
                                        overlay = SecondaryOverlay.PLAN
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.menu_data_health), color = colors.inkPrimary) },
                                    leadingIcon = { Icon(Icons.Rounded.HealthAndSafety, null, tint = colors.sageAccent) },
                                    onClick = {
                                        overflowExpanded = false
                                        overlay = SecondaryOverlay.DATA_HEALTH
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.menu_import_ocr), color = colors.inkPrimary) },
                                    leadingIcon = { Icon(Icons.Rounded.DocumentScanner, null, tint = colors.accent) },
                                    onClick = {
                                        overflowExpanded = false
                                        overlay = SecondaryOverlay.IMPORT_OCR
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.menu_sync), color = colors.inkPrimary) },
                                    leadingIcon = { Icon(Icons.Rounded.Sync, null, tint = colors.inkSecondary) },
                                    onClick = {
                                        overflowExpanded = false
                                        overlay = SecondaryOverlay.SYNC
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.menu_settings), color = colors.inkPrimary) },
                                    leadingIcon = { Icon(Icons.Rounded.Settings, null, tint = colors.inkSecondary) },
                                    onClick = {
                                        overflowExpanded = false
                                        overlay = SecondaryOverlay.SETTINGS
                                    },
                                )
                            }
                        }
                    },
                )
            },
            bottomBar = {
                // 5-Tab Labeled Bottom Navigation (ALL 5 labels ALWAYS visible!)
                NavigationBar(
                    containerColor = colors.card,
                    tonalElevation = 0.dp,
                ) {
                    PrimaryTab.entries.forEach { tab ->
                        val selected = tab == activeTab
                        val isCenterAdd = tab == PrimaryTab.RECORD
                        NavigationBarItem(
                            selected = selected,
                            onClick = { activeTab = tab },
                            alwaysShowLabel = true,
                            modifier = Modifier.testTag(tab.tag),
                            icon = {
                                Box(
                                    modifier = Modifier.size(24.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        imageVector = tab.icon,
                                        contentDescription = stringResource(tab.labelRes),
                                        modifier = Modifier.size(if (isCenterAdd) 24.dp else 22.dp),
                                    )
                                }
                            },
                            label = {
                                Text(
                                    text = stringResource(tab.labelRes),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = if (isCenterAdd) colors.accent else colors.accent,
                                selectedTextColor = colors.accent,
                                unselectedIconColor = if (isCenterAdd) colors.accent else colors.inkMuted,
                                unselectedTextColor = colors.inkMuted,
                                indicatorColor = colors.accentSoft,
                            ),
                        )
                    }
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                when (activeTab) {
                    PrimaryTab.OVERVIEW -> OverviewScreen(
                        viewModel = overviewVm,
                        privacyMasked = privacyMasked,
                        onOpenQuickRecord = { eventType ->
                            quickRecordVm.updateField { it.copy(eventType = eventType) }
                            activeTab = PrimaryTab.RECORD
                        },
                        onOpenImport = { overlay = SecondaryOverlay.IMPORT_OCR },
                        onOpenReturns = { activeTab = PrimaryTab.RETURNS },
                        onOpenHoldings = { activeTab = PrimaryTab.HOLDINGS },
                        onOpenDataHealth = { overlay = SecondaryOverlay.DATA_HEALTH },
                    )

                    PrimaryTab.HOLDINGS -> HoldingsScreen(
                        viewModel = holdingsVm,
                        privacyMasked = privacyMasked,
                        onSelectHolding = { h -> holdingsVm.openAssetDetail(h) },
                    )

                    PrimaryTab.RECORD -> QuickRecordSheet(
                        viewModel = quickRecordVm,
                        privacyMasked = privacyMasked,
                        onOpenImportOcr = { overlay = SecondaryOverlay.IMPORT_OCR },
                    )

                    PrimaryTab.LEDGER -> LedgerScreen(
                        viewModel = ledgerVm,
                        privacyMasked = privacyMasked,
                    )

                    PrimaryTab.RETURNS -> ReturnsScreen(
                        viewModel = returnsVm,
                        privacyMasked = privacyMasked,
                    )
                }
            }
        }
    }
}
