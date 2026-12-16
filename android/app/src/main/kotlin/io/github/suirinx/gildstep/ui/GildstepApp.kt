package io.github.suirinx.gildstep.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalanceWallet
import androidx.compose.material.icons.rounded.AddCircle
import androidx.compose.material.icons.rounded.Assessment
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Explore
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
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.ui.components.FailClosedLockOverlay
import io.github.suirinx.gildstep.ui.components.GildstepBrandMark
import io.github.suirinx.gildstep.ui.components.SyncBadgeChip
import io.github.suirinx.gildstep.ui.screens.AssetDetailScreen
import io.github.suirinx.gildstep.ui.screens.BrokerConnectScreen
import io.github.suirinx.gildstep.ui.screens.ConflictResolutionScreen
import io.github.suirinx.gildstep.ui.screens.DataHealthScreen
import io.github.suirinx.gildstep.ui.screens.HoldingsScreen
import io.github.suirinx.gildstep.ui.screens.ImportAndOcrScreen
import io.github.suirinx.gildstep.ui.screens.LedgerScreen
import io.github.suirinx.gildstep.ui.screens.MarketHubScreen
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
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel
import io.github.suirinx.gildstep.viewmodel.LedgerViewModel
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import io.github.suirinx.gildstep.viewmodel.OnboardingViewModel
import io.github.suirinx.gildstep.viewmodel.OverviewViewModel
import io.github.suirinx.gildstep.viewmodel.PlanViewModel
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel
import io.github.suirinx.gildstep.viewmodel.ReturnsViewModel
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class PrimaryTab(
    val route: String,
    val tag: String,
    val labelRes: Int,
    val icon: ImageVector,
) {
    OVERVIEW("overview", "nav_tab_overview", R.string.nav_overview, Icons.Rounded.AccountBalanceWallet),
    HOLDINGS("holdings", "nav_tab_holdings", R.string.nav_holdings, Icons.Rounded.PieChart),
    RECORD("record", "nav_tab_record", R.string.nav_record, Icons.Rounded.AddCircle),
    LEDGER("ledger", "nav_tab_ledger", R.string.nav_ledger, Icons.Rounded.ReceiptLong),
    RETURNS("returns", "nav_tab_returns", R.string.nav_returns, Icons.Rounded.Assessment),
}

private object GildstepRoutes {
    const val OVERVIEW = "overview"
    const val HOLDINGS = "holdings"
    const val RECORD = "record"
    const val LEDGER = "ledger"
    const val RETURNS = "returns"
    const val ASSET_DETAIL = "asset_detail"
    const val MARKET_HUB = "market_hub"
    const val PLAN = "plan"
    const val DATA_HEALTH = "data_health"
    const val IMPORT_OCR = "import_ocr/{tab}"
    const val SYNC = "sync"
    const val QR_SCANNER = "qr_scanner"
    const val CONFLICTS = "conflicts"
    const val SETTINGS = "settings"
    const val BROKER_CONNECT = "broker_connect"

    fun importOcr(tab: String = "ocr"): String = "import_ocr/$tab"
}

/**
 * Root Gildstep v1.0.0 Compose shell implementing Spec §4.2, §4.4, and Wave A+B+C:
 * 1. Strict Fail-Closed Lock Screen (Biometric + Background Dispatchers.Default scrypt PIN)
 * 2. Isolated-Copy Read-Only Recovery Screen (forbids onboarding on any orphan/corrupted file)
 * 3. Zero-Demo 3-Step Onboarding Wizard (with BackHandler step unwinding & .gsbackup restore)
 * 4. Real Navigation Compose `NavHost` + Back Stack + Predictive Back (`A03`)
 * 5. Lazy ViewModel scoping gated on `bootReady` (`B11`)
 * 6. Material 3 `ModalBottomSheet` for `+` Quick Record (`B04`) preserving underlying tab scroll
 * 7. Adaptive Tablet / Landscape NavigationRail (`screenWidthDp >= 600`, `C14`)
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
    val pendingDeepLink by container.pendingDeepLinkPairingUri.collectAsStateWithLifecycle()
    val coroutineScope = rememberCoroutineScope()

    var isVerifyingPin by remember { mutableStateOf(false) }

    GildstepTheme(
        themeMode = prefs.themeMode,
        themePreset = prefs.themePreset,
        colorConvention = prefs.colorConvention,
    ) {
        val colors = GildstepThemeTokens.colors

        // Gate 1: Strict Fail-Closed Device Lock (overrides everything; runs scrypt off UI thread!)
        if (lockState.isLocked) {
            FailClosedLockOverlay(
                lockState = lockState,
                isVerifyingPin = isVerifyingPin,
                onRequestBiometricUnlock = onRequestBiometricUnlock,
                onSubmitPin = { pin ->
                    if (!isVerifyingPin) {
                        isVerifyingPin = true
                        coroutineScope.launch {
                            withContext(Dispatchers.Default) {
                                container.lockManager.verifyPinAndUnlock(pin)
                            }
                            isVerifyingPin = false
                            if (!container.lockManager.isLocked) {
                                container.marketQuoteCoordinator.onAppUnlocked()
                            }
                        }
                    }
                },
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
                    container.ledgerRepo.notifyChanged()
                },
                onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
            )
            return@GildstepTheme
        }

        // Pending post-onboarding destination chosen in Step 3
        var postOnboardingQuickRecordType by rememberSaveable { mutableStateOf<String?>(null) }
        var postOnboardingOpenImport by rememberSaveable { mutableStateOf(false) }

        // Gate 3: Zero-Demo 3-Step Self-Guided Onboarding (ONLY OnboardingViewModel instantiated here — B11!)
        val needsOnboarding = currentBoot is VaultBootState.CleanNeedsOnboarding ||
            (currentBoot is VaultBootState.HealthyExisting && !currentBoot.onboardingCompleted && !prefs.onboardingCompleted)
        if (needsOnboarding) {
            val onboardingVm = remember(container) { OnboardingViewModel(container) }
            OnboardingScreen(
                viewModel = onboardingVm,
                recoveryGuard = container.recoveryGuard,
                onApplyLocale = onApplyLocale,
                onNavigateToQuickRecord = { eventType ->
                    postOnboardingQuickRecordType = eventType
                },
                onNavigateToImport = {
                    postOnboardingOpenImport = true
                },
                onRestoredExisting = {
                    container.ledgerRepo.notifyChanged()
                },
                onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
            )
            return@GildstepTheme
        }

        // Gate 4: Main Authenticated Shell (Lazy VM instantiation ONLY after boot + onboarding complete!)
        GildstepMainNavigationShell(
            container = container,
            privacyMasked = privacyMasked,
            pendingDeepLink = pendingDeepLink,
            initialQuickRecordEventType = postOnboardingQuickRecordType,
            initialOpenImport = postOnboardingOpenImport,
            onConsumeInitialQuickRecord = { postOnboardingQuickRecordType = null },
            onConsumeInitialImport = { postOnboardingOpenImport = false },
            onApplyLocale = onApplyLocale,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GildstepMainNavigationShell(
    container: GildstepAppContainer,
    privacyMasked: Boolean,
    pendingDeepLink: String?,
    initialQuickRecordEventType: String?,
    initialOpenImport: Boolean,
    onConsumeInitialQuickRecord: () -> Unit,
    onConsumeInitialImport: () -> Unit,
    onApplyLocale: (AppLocale) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val haptic = LocalHapticFeedback.current
    val navController = rememberNavController()
    val configuration = LocalConfiguration.current
    val isTabletOrWide = configuration.screenWidthDp >= 600

    // Core tab ViewModels instantiated once inside authenticated shell; secondary VMs remain lazy!
    val overviewVm = remember(container) { OverviewViewModel(container) }
    val holdingsVm = remember(container) { HoldingsViewModel(container) }
    val ledgerVm = remember(container) { LedgerViewModel(container) }
    val returnsVm = remember(container) { ReturnsViewModel(container) }
    val quickRecordVm = remember(container) { QuickRecordViewModel(container) }

    val planVmLazy = remember(container) { lazy { PlanViewModel(container) } }
    val importOcrVmLazy = remember(container) { lazy { ImportOcrViewModel(container) } }
    val syncVmLazy = remember(container) { lazy { SyncViewModel(container) } }
    val settingsVmLazy = remember(container) { lazy { SettingsViewModel(container) } }
    val marketHubVmLazy = remember(container) { lazy { MarketHubViewModel(container) } }
    val brokerConnectVmLazy = remember(container) { lazy { BrokerConnectViewModel(container) } }
    val pendingSchwabCallback by container.pendingSchwabCallbackUri.collectAsStateWithLifecycle()

    val overviewState by overviewVm.uiState.collectAsStateWithLifecycle()
    val holdingsState by holdingsVm.uiState.collectAsStateWithLifecycle()

    var overflowExpanded by remember { mutableStateOf(false) }
    var showQuickRecordSheet by rememberSaveable { mutableStateOf(false) }

    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: GildstepRoutes.OVERVIEW
    val primaryRoutes = remember { setOf(GildstepRoutes.OVERVIEW, GildstepRoutes.HOLDINGS, GildstepRoutes.LEDGER, GildstepRoutes.RETURNS) }
    val isTopLevelRoute = currentRoute in primaryRoutes

    fun navigateToPrimaryTab(tab: PrimaryTab) {
        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        if (tab == PrimaryTab.RECORD) {
            showQuickRecordSheet = true
            return
        }
        showQuickRecordSheet = false
        navController.navigate(tab.route) {
            popUpTo(navController.graph.findStartDestination().id) {
                saveState = true
            }
            launchSingleTop = true
            restoreState = true
        }
    }

    // Honor Step 3 CTA destination if user just completed onboarding
    LaunchedEffect(initialQuickRecordEventType, initialOpenImport) {
        if (initialQuickRecordEventType != null) {
            quickRecordVm.selectEventType(initialQuickRecordEventType)
            showQuickRecordSheet = true
            onConsumeInitialQuickRecord()
        } else if (initialOpenImport) {
            navController.navigate(GildstepRoutes.importOcr("ocr")) { launchSingleTop = true }
            onConsumeInitialImport()
        }
    }

    // Handle incoming gildstep://pair/v1 deep links cleanly
    LaunchedEffect(pendingDeepLink) {
        if (!pendingDeepLink.isNullOrBlank()) {
            val uri = container.consumePendingDeepLinkPairingUri()
            if (!uri.isNullOrBlank()) {
                syncVmLazy.value.startQrPairing(uri)
                navController.navigate(GildstepRoutes.SYNC) { launchSingleTop = true }
            }
        }
    }

    // Handle incoming gildstep://schwab/callback OAuth deep links cleanly
    LaunchedEffect(pendingSchwabCallback) {
        if (!pendingSchwabCallback.isNullOrBlank()) {
            val uri = container.consumePendingSchwabCallbackUri()
            if (!uri.isNullOrBlank()) {
                brokerConnectVmLazy.value.handleSchwabCallbackUri(uri)
                navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true }
            }
        }
    }

    // A03: Predictive / System Back priority: Sheet -> non-Overview primary tab -> Overview -> exit ONLY at Overview!
    BackHandler(enabled = showQuickRecordSheet) {
        showQuickRecordSheet = false
    }
    BackHandler(enabled = !showQuickRecordSheet && isTopLevelRoute && currentRoute != GildstepRoutes.OVERVIEW) {
        navigateToPrimaryTab(PrimaryTab.OVERVIEW)
    }

    val activeTab = when {
        showQuickRecordSheet -> PrimaryTab.RECORD
        currentRoute == GildstepRoutes.HOLDINGS -> PrimaryTab.HOLDINGS
        currentRoute == GildstepRoutes.LEDGER -> PrimaryTab.LEDGER
        currentRoute == GildstepRoutes.RETURNS -> PrimaryTab.RETURNS
        else -> PrimaryTab.OVERVIEW
    }

    val shellContent: @Composable () -> Unit = {
        Scaffold(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.canvas),
            containerColor = colors.canvas,
            contentWindowInsets = WindowInsets.safeDrawing,
            topBar = {
                if (isTopLevelRoute) {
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
                                onClick = { navController.navigate(GildstepRoutes.SYNC) { launchSingleTop = true } },
                                modifier = Modifier.testTag("btn_top_sync_badge"),
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            IconButton(
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    container.togglePrivacyMask()
                                },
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
                                        text = {
                                            Text(
                                                text = if (isChineseLocale()) "行情与研究" else "Market Hub",
                                                color = colors.inkPrimary,
                                            )
                                        },
                                        leadingIcon = { Icon(Icons.Rounded.Explore, null, tint = colors.accent) },
                                        onClick = {
                                            overflowExpanded = false
                                            navController.navigate(GildstepRoutes.MARKET_HUB) { launchSingleTop = true }
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.menu_plan), color = colors.inkPrimary) },
                                        leadingIcon = { Icon(Icons.Rounded.Flag, null, tint = colors.accent) },
                                        onClick = {
                                            overflowExpanded = false
                                            navController.navigate(GildstepRoutes.PLAN) { launchSingleTop = true }
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.menu_data_health), color = colors.inkPrimary) },
                                        leadingIcon = { Icon(Icons.Rounded.HealthAndSafety, null, tint = colors.sageAccent) },
                                        onClick = {
                                            overflowExpanded = false
                                            navController.navigate(GildstepRoutes.DATA_HEALTH) { launchSingleTop = true }
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.menu_import_ocr), color = colors.inkPrimary) },
                                        leadingIcon = { Icon(Icons.Rounded.DocumentScanner, null, tint = colors.accent) },
                                        onClick = {
                                            overflowExpanded = false
                                            navController.navigate(GildstepRoutes.importOcr("ocr")) { launchSingleTop = true }
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.menu_sync), color = colors.inkPrimary) },
                                        leadingIcon = { Icon(Icons.Rounded.Sync, null, tint = colors.inkSecondary) },
                                        onClick = {
                                            overflowExpanded = false
                                            navController.navigate(GildstepRoutes.SYNC) { launchSingleTop = true }
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.menu_settings), color = colors.inkPrimary) },
                                        leadingIcon = { Icon(Icons.Rounded.Settings, null, tint = colors.inkSecondary) },
                                        onClick = {
                                            overflowExpanded = false
                                            navController.navigate(GildstepRoutes.SETTINGS) { launchSingleTop = true }
                                        },
                                    )
                                }
                            }
                        },
                    )
                }
            },
            bottomBar = {
                // Phone compact bottom nav (5 labeled tabs; Tablet uses left NavigationRail!)
                if (isTopLevelRoute && !isTabletOrWide) {
                    NavigationBar(
                        containerColor = colors.card,
                        tonalElevation = 0.dp,
                    ) {
                        PrimaryTab.entries.forEach { tab ->
                            val selected = tab == activeTab
                            val isCenterAdd = tab == PrimaryTab.RECORD
                            NavigationBarItem(
                                selected = selected,
                                onClick = { navigateToPrimaryTab(tab) },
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
                                    selectedIconColor = colors.accent,
                                    selectedTextColor = colors.accent,
                                    unselectedIconColor = if (isCenterAdd) colors.accent else colors.inkMuted,
                                    unselectedTextColor = colors.inkMuted,
                                    indicatorColor = colors.accentSoft,
                                ),
                            )
                        }
                    }
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                NavHost(
                    navController = navController,
                    startDestination = GildstepRoutes.OVERVIEW,
                    enterTransition = {
                        fadeIn(animationSpec = tween(180)) +
                            slideIntoContainer(AnimatedContentTransitionScope.SlideDirection.Start, tween(220)) { it / 6 }
                    },
                    exitTransition = {
                        fadeOut(animationSpec = tween(140))
                    },
                    popEnterTransition = {
                        fadeIn(animationSpec = tween(180))
                    },
                    popExitTransition = {
                        fadeOut(animationSpec = tween(150)) +
                            slideOutOfContainer(AnimatedContentTransitionScope.SlideDirection.End, tween(200)) { it / 6 }
                    },
                ) {
                    composable(GildstepRoutes.OVERVIEW) {
                        OverviewScreen(
                            viewModel = overviewVm,
                            privacyMasked = privacyMasked,
                            onOpenQuickRecord = { eventType ->
                                quickRecordVm.selectEventType(eventType)
                                showQuickRecordSheet = true
                            },
                            onOpenImport = { navController.navigate(GildstepRoutes.importOcr("ocr")) { launchSingleTop = true } },
                            onOpenReturns = { navigateToPrimaryTab(PrimaryTab.RETURNS) },
                            onOpenHoldings = { navigateToPrimaryTab(PrimaryTab.HOLDINGS) },
                            onOpenDataHealth = { navController.navigate(GildstepRoutes.DATA_HEALTH) { launchSingleTop = true } },
                            onOpenMarketHub = { navController.navigate(GildstepRoutes.MARKET_HUB) { launchSingleTop = true } },
                        )
                    }

                    composable(GildstepRoutes.HOLDINGS) {
                        HoldingsScreen(
                            viewModel = holdingsVm,
                            privacyMasked = privacyMasked,
                            onSelectHolding = { h ->
                                holdingsVm.openAssetDetail(h)
                                navController.navigate(GildstepRoutes.ASSET_DETAIL) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.LEDGER) {
                        LedgerScreen(
                            viewModel = ledgerVm,
                            privacyMasked = privacyMasked,
                        )
                    }

                    composable(GildstepRoutes.RETURNS) {
                        ReturnsScreen(
                            viewModel = returnsVm,
                            privacyMasked = privacyMasked,
                        )
                    }

                    composable(GildstepRoutes.ASSET_DETAIL) {
                        val selectedDetail = holdingsState.selectedDetail
                        if (selectedDetail != null) {
                            AssetDetailScreen(
                                detail = selectedDetail,
                                baseCurrency = holdingsState.baseCurrency,
                                privacyMasked = privacyMasked,
                                onBack = {
                                    holdingsVm.closeAssetDetail()
                                    navController.popBackStack()
                                },
                                onQuickAction = { eventType ->
                                    // A09 + Round 3: Strictly pass holding.accountId and live chart price if loaded
                                    // (or null so QuickRecordViewModel auto-fetches live price!).
                                    val livePriceText = selectedDetail.chartSnapshot?.lastPriceScaled
                                        ?.takeIf { it > 0L }
                                        ?.let { io.github.suirinx.gildstep.domain.money.MoneyMath.formatDisplayPrice(it) }
                                    quickRecordVm.prefillFromCandidate(
                                        eventType = eventType,
                                        symbol = selectedDetail.holding.symbol,
                                        market = selectedDetail.holding.market,
                                        name = selectedDetail.holding.name,
                                        quantityText = null,
                                        priceText = livePriceText,
                                        amountText = null,
                                        currency = selectedDetail.holding.currency,
                                        businessDate = LocalDate.now().toString(),
                                        note = null,
                                        accountId = selectedDetail.holding.accountId,
                                    )
                                    showQuickRecordSheet = true
                                },
                                onAddAlert = { kind, priceScaled ->
                                    holdingsVm.addPriceAlert(selectedDetail.holding, kind, priceScaled)
                                },
                                onSelectChartInterval = { interval ->
                                    holdingsVm.selectAssetDetailChartInterval(interval)
                                },
                                onRefreshChart = {
                                    holdingsVm.refreshAssetDetailChart()
                                },
                            )
                        }
                    }

                    composable(GildstepRoutes.MARKET_HUB) {
                        MarketHubScreen(
                            viewModel = marketHubVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onSelectSymbolForQuickRecord = { sym, name, market, cur, livePriceText ->
                                quickRecordVm.prefillFromCandidate(
                                    eventType = "BUY",
                                    symbol = sym,
                                    market = market,
                                    name = name,
                                    quantityText = null,
                                    priceText = livePriceText,
                                    amountText = null,
                                    currency = cur,
                                    businessDate = LocalDate.now().toString(),
                                    note = null,
                                )
                                showQuickRecordSheet = true
                            },
                            onOpenBrokerConnect = {
                                navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.PLAN) {
                        PlanScreen(
                            viewModel = planVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onOpenDataHealth = { navController.navigate(GildstepRoutes.DATA_HEALTH) { launchSingleTop = true } },
                        )
                    }

                    composable(GildstepRoutes.DATA_HEALTH) {
                        DataHealthScreen(
                            viewModel = planVmLazy.value,
                            isZh = isChineseLocale(),
                            onBack = { navController.popBackStack() },
                            onOpenConflicts = { navController.navigate(GildstepRoutes.CONFLICTS) { launchSingleTop = true } },
                            onOpenSync = { navController.navigate(GildstepRoutes.SYNC) { launchSingleTop = true } },
                            onOpenHoldings = {
                                navController.popBackStack()
                                navigateToPrimaryTab(PrimaryTab.HOLDINGS)
                            },
                            onOpenLedger = {
                                navController.popBackStack()
                                navigateToPrimaryTab(PrimaryTab.LEDGER)
                            },
                        )
                    }

                    composable(GildstepRoutes.IMPORT_OCR) { entry ->
                        val initialTab = entry.arguments?.getString("tab") ?: "ocr"
                        ImportAndOcrScreen(
                            viewModel = importOcrVmLazy.value,
                            accounts = quickRecordVm.uiState.collectAsStateWithLifecycle().value.accounts,
                            privacyMasked = privacyMasked,
                            initialTab = initialTab,
                            onBack = { navController.popBackStack() },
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
                                navController.popBackStack()
                                showQuickRecordSheet = true
                            },
                        )
                    }

                    composable(GildstepRoutes.SYNC) {
                        SyncSettingsScreen(
                            viewModel = syncVmLazy.value,
                            onBack = { navController.popBackStack() },
                            onOpenConflicts = { navController.navigate(GildstepRoutes.CONFLICTS) { launchSingleTop = true } },
                            onOpenQrScanner = { navController.navigate(GildstepRoutes.QR_SCANNER) { launchSingleTop = true } },
                            onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                        )
                    }

                    composable(GildstepRoutes.QR_SCANNER) {
                        QrScannerScreen(
                            onBack = { navController.popBackStack() },
                            onUriCaptured = { rawUri ->
                                syncVmLazy.value.startQrPairing(rawUri)
                                navController.popBackStack()
                            },
                        )
                    }

                    composable(GildstepRoutes.CONFLICTS) {
                        ConflictResolutionScreen(
                            viewModel = syncVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.SETTINGS) {
                        SettingsScreen(
                            viewModel = settingsVmLazy.value,
                            onBack = { navController.popBackStack() },
                            onApplyLocale = onApplyLocale,
                            onLockNow = { container.lockManager.lockApp("User tapped lock") },
                            onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                            onOpenBrokerConnect = {
                                navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.BROKER_CONNECT) {
                        BrokerConnectScreen(
                            viewModel = brokerConnectVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                        )
                    }
                }
            }
        }
    }

    // C14: Tablet / Landscape Adaptive Two-Pane Layout with NavigationRail
    if (isTabletOrWide && isTopLevelRoute) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.canvas),
        ) {
            NavigationRail(
                containerColor = colors.card,
                modifier = Modifier.fillMaxHeight(),
            ) {
                Spacer(modifier = Modifier.height(12.dp))
                PrimaryTab.entries.forEach { tab ->
                    val selected = tab == activeTab
                    val isCenterAdd = tab == PrimaryTab.RECORD
                    NavigationRailItem(
                        selected = selected,
                        onClick = { navigateToPrimaryTab(tab) },
                        alwaysShowLabel = true,
                        modifier = Modifier.testTag(tab.tag),
                        icon = {
                            Icon(
                                imageVector = tab.icon,
                                contentDescription = stringResource(tab.labelRes),
                                modifier = Modifier.size(if (isCenterAdd) 24.dp else 22.dp),
                            )
                        },
                        label = {
                            Text(
                                text = stringResource(tab.labelRes),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                        colors = NavigationRailItemDefaults.colors(
                            selectedIconColor = colors.accent,
                            selectedTextColor = colors.accent,
                            unselectedIconColor = if (isCenterAdd) colors.accent else colors.inkMuted,
                            unselectedTextColor = colors.inkMuted,
                            indicatorColor = colors.accentSoft,
                        ),
                    )
                }
            }
            Box(modifier = Modifier.weight(1f)) {
                shellContent()
            }
        }
    } else {
        shellContent()
    }

    // B04: Material 3 ModalBottomSheet for `+` Quick Record (preserves underlying tab scroll state!)
    if (showQuickRecordSheet) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { showQuickRecordSheet = false },
            sheetState = sheetState,
            containerColor = colors.canvas,
            contentColor = colors.inkPrimary,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(620.dp),
            ) {
                QuickRecordSheet(
                    viewModel = quickRecordVm,
                    privacyMasked = privacyMasked,
                    onOpenImportOcr = { initialTab ->
                        showQuickRecordSheet = false
                        navController.navigate(GildstepRoutes.importOcr(initialTab)) { launchSingleTop = true }
                    },
                )
            }
        }
    }
}
