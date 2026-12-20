package io.github.suirinx.gildstep.ui

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.ui.components.DeleteHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.EditHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.FailClosedLockDialog
import io.github.suirinx.gildstep.ui.components.FindFundWizardSheet
import io.github.suirinx.gildstep.ui.components.GildstepBrandMark
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SyncBadgeChip
import io.github.suirinx.gildstep.ui.screens.AiStewardScreen
import io.github.suirinx.gildstep.ui.screens.AssetDetailScreen
import io.github.suirinx.gildstep.ui.screens.BookHubScreen
import io.github.suirinx.gildstep.ui.screens.BookSegment
import io.github.suirinx.gildstep.ui.screens.BrokerConnectScreen
import io.github.suirinx.gildstep.ui.screens.ConflictResolutionScreen
import io.github.suirinx.gildstep.ui.screens.DataHealthScreen
import io.github.suirinx.gildstep.ui.screens.DeepAnalyticsScreen
import io.github.suirinx.gildstep.ui.screens.ImportAndOcrScreen
import io.github.suirinx.gildstep.ui.screens.MarketHubScreen
import io.github.suirinx.gildstep.ui.screens.MoreScreen
import io.github.suirinx.gildstep.ui.screens.OnboardingScreen
import io.github.suirinx.gildstep.ui.screens.OverviewScreen
import io.github.suirinx.gildstep.ui.screens.PlanScreen
import io.github.suirinx.gildstep.ui.screens.PortfolioCompositionScreen
import io.github.suirinx.gildstep.ui.screens.PortfolioRiskBacktestScreen
import io.github.suirinx.gildstep.ui.screens.ProAlertsAndBriefScreen
import io.github.suirinx.gildstep.ui.screens.ProAlertsHubTab
import io.github.suirinx.gildstep.ui.screens.QrScannerScreen
import io.github.suirinx.gildstep.ui.screens.QuickRecordSheet
import io.github.suirinx.gildstep.ui.screens.RecoveryScreen
import io.github.suirinx.gildstep.ui.screens.SettingsScreen
import io.github.suirinx.gildstep.ui.screens.SoftwareUpdatesScreen
import io.github.suirinx.gildstep.ui.screens.StrategyRebalanceScreen
import io.github.suirinx.gildstep.ui.screens.SyncSettingsScreen
import io.github.suirinx.gildstep.ui.screens.UiCustomizationScreen
import io.github.suirinx.gildstep.ui.screens.UserManualScreen
import io.github.suirinx.gildstep.ui.screens.ValuationCalibrationScreen
import io.github.suirinx.gildstep.ui.screens.market.DisclosuresDirectoryScreen
import io.github.suirinx.gildstep.ui.screens.market.MarketHomeScreen
import io.github.suirinx.gildstep.ui.screens.market.MarketIndicesDirectoryScreen
import io.github.suirinx.gildstep.ui.screens.market.PredictionMarketsScreen
import io.github.suirinx.gildstep.ui.screens.market.UsSquarifiedHeatmapScreen
import io.github.suirinx.gildstep.ui.screens.market.XndxMonthlyMatrixScreen
import io.github.suirinx.gildstep.ui.theme.GildstepTheme
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.AiStewardViewModel
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.DeepAnalyticsViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import io.github.suirinx.gildstep.viewmodel.ImportOcrViewModel
import io.github.suirinx.gildstep.viewmodel.LedgerViewModel
import io.github.suirinx.gildstep.viewmodel.MarketHubSection
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import io.github.suirinx.gildstep.viewmodel.OnboardingViewModel
import io.github.suirinx.gildstep.viewmodel.OverviewViewModel
import io.github.suirinx.gildstep.viewmodel.PlanViewModel
import io.github.suirinx.gildstep.viewmodel.QuickRecordViewModel
import io.github.suirinx.gildstep.viewmodel.ReturnsViewModel
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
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
    VALUATION("valuation", "nav_tab_valuation", R.string.nav_valuation, GildstepIcons.TrendingUp),
    MARKET("market", "nav_tab_market", R.string.nav_market, GildstepIcons.Explore),
    RECORD("record", "nav_tab_record", R.string.nav_record, GildstepIcons.AddCircle),
    BOOK("book", "nav_tab_book", R.string.nav_book, GildstepIcons.MenuBook),
    MORE("more", "nav_tab_more", R.string.nav_more, GildstepIcons.Widgets),
}

private object GildstepRoutes {
    const val VALUATION = "valuation"
    const val MARKET = "market"
    const val RECORD = "record"
    const val BOOK = "book"
    const val MORE = "more"
    const val ASSET_DETAIL = "asset_detail"
    const val PORTFOLIO_COMPOSITION = "portfolio_composition"
    const val VALUATION_CALIBRATION = "valuation_calibration"
    const val UI_CUSTOMIZATION = "ui_customization"
    const val MARKET_RESEARCH_DETAIL = "market_research_detail"
    const val INDICES_DIRECTORY = "indices_directory"
    const val XNDX_MATRIX = "xndx_matrix"
    const val US_HEATMAP = "us_heatmap"
    const val DISCLOSURES_DIRECTORY = "disclosures_directory"
    const val PREDICTION_MARKETS = "prediction_markets"
    const val PORTFOLIO_RISK_BACKTEST = "portfolio_risk_backtest"
    const val PRO_ALERTS_BRIEF = "pro_alerts_brief/{tab}"
    const val PLAN = "plan"
    const val STRATEGY_REBALANCE = "strategy_rebalance"
    const val USER_MANUAL = "user_manual"

    fun proAlertsBrief(tab: String = "drawdown"): String = "pro_alerts_brief/$tab"
    const val DATA_HEALTH = "data_health"
    const val IMPORT_OCR = "import_ocr/{tab}"
    const val SYNC = "sync"
    const val QR_SCANNER = "qr_scanner"
    const val CONFLICTS = "conflicts"
    const val SETTINGS = "settings"
    const val SOFTWARE_UPDATES = "software_updates"
    const val BROKER_CONNECT = "broker_connect"
    const val DEEP_ANALYTICS = "deep_analytics"
    const val AI_STEWARD = "ai_steward"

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
    val bootReady by container.bootReady.collectAsStateWithLifecycle()
    val lockState by container.lockManager.state.collectAsStateWithLifecycle()
    val privacyMasked by container.privacyMasked.collectAsStateWithLifecycle()
    val pendingDeepLink by container.pendingDeepLinkPairingUri.collectAsStateWithLifecycle()
    val coroutineScope = rememberCoroutineScope()

    var isVerifyingPin by remember { mutableStateOf(false) }
    var hasUnlockedSinceLaunch by rememberSaveable { mutableStateOf(!lockState.isLocked) }
    LaunchedEffect(lockState.isLocked) {
        if (!lockState.isLocked) {
            hasUnlockedSinceLaunch = true
        }
    }

    // Pending post-onboarding destination chosen in Step 3
    var postOnboardingQuickRecordType by rememberSaveable { mutableStateOf<String?>(null) }
    var postOnboardingOpenImport by rememberSaveable { mutableStateOf(false) }

    GildstepTheme(
        themeMode = prefs.themeMode,
        themePreset = prefs.themePreset,
        colorConvention = prefs.colorConvention,
    ) {
        val colors = GildstepThemeTokens.colors

        Box(modifier = Modifier.fillMaxSize()) {
            // Keep authenticated shell / active screens mounted once unlocked so locking/backgrounding
            // never discards NavHost state or in-progress forms; broadcast LocalAppLocked so child
            // modals suppress separate Dialog/Popup windows without losing state, strip underlying
            // semantics while locked, and cover with a full-screen top-most FailClosedLockDialog (P1-20).
            if (!lockState.isLocked || hasUnlockedSinceLaunch) {
                CompositionLocalProvider(LocalAppLocked provides lockState.isLocked) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .then(
                                if (lockState.isLocked) {
                                    Modifier.clearAndSetSemantics {}
                                } else {
                                    Modifier
                                },
                            ),
                    ) {
                        // Gate 2: Fail-Closed Read-Only Recovery (forbids first-run onboarding!)
                        val currentBoot = bootState
                        if (currentBoot is VaultBootState.CorruptedReadOnly) {
                            RecoveryScreen(
                                corruptedState = currentBoot,
                                recoveryGuard = container.recoveryGuard,
                                onRecoveredOrReset = {
                                    container.ledgerRepo.notifyChanged()
                                },
                                onRestoreStagingFile = { staging ->
                                    container.restoreLedgerFromStagingFile(staging)
                                },
                                onRestoreGsbackup = { bytes, passphrase ->
                                    container.restoreLedgerFromGsbackupBytes(bytes, passphrase)
                                },
                                onBeforeExternalActivity = {
                                    container.lockManager.suppressNextPauseLockOnce()
                                },
                                onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                            )
                        } else if (!bootReady) {
                            // Gate 2.5 (A4): Hold onboarding/main ViewModel creation until async boot() completes so 8 VMs aren't created prematurely!
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .background(colors.canvas),
                                contentAlignment = Alignment.Center,
                            ) {
                                GildstepBrandMark(size = 56.dp)
                            }
                        } else {
                            // Gate 3: Zero-Demo 3-Step Self-Guided Onboarding (ONLY OnboardingViewModel instantiated here — B11!)
                            val needsOnboarding = currentBoot is VaultBootState.CleanNeedsOnboarding ||
                                (currentBoot is VaultBootState.HealthyExisting && !currentBoot.onboardingCompleted && !prefs.onboardingCompleted)
                            if (needsOnboarding) {
                                val onboardingStore = remember(container) { ViewModelStore() }
                                DisposableEffect(onboardingStore) {
                                    onDispose { onboardingStore.clear() }
                                }
                                val onboardingVm = remember(onboardingStore) {
                                    ViewModelProvider(onboardingStore, GildstepContainerViewModelFactory(container))[OnboardingViewModel::class.java]
                                }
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
                                    onBeforeExternalActivity = {
                                        container.lockManager.suppressNextPauseLockOnce()
                                    },
                                    onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                                )
                            } else {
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
                    }
                }
            }

            // Gate 1: Strict Fail-Closed Device Lock.
            // 1) Shield the underlying Activity surface opaquely so zero financial pixels render
            //    behind the Dialog window or during window transitions.
            // 2) Render FailClosedLockOverlay inside a full-screen, non-dismissible, FLAG_SECURE
            //    top-most Compose Dialog so WindowManager stacks it strictly ABOVE any child
            //    AlertDialog / ModalBottomSheet / DropdownMenu (runs scrypt off UI thread!).
            if (lockState.isLocked) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(colors.canvas)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        ),
                )
                FailClosedLockDialog(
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
            }
        }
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
    val density = LocalDensity.current
    val windowWidthDp = with(density) { LocalWindowInfo.current.containerSize.width.toDp() }
    val isTabletOrWide = windowWidthDp >= 600.dp

    // P1-20: Host authVmStore inside an Activity-retained ViewModel so rotation, split-screen,
    // foldable resize, and font-scale changes NEVER destroy all 12 authenticated ViewModels, while
    // Activity finish still clears every ViewModelStore cleanly.
    val activityStoreOwner = LocalViewModelStoreOwner.current
    val retainedScopeVm = remember(activityStoreOwner) {
        activityStoreOwner?.let { owner ->
            ViewModelProvider(owner)[RetainedAuthScopeViewModel::class.java]
        }
    }
    val fallbackVmStore = remember(container, retainedScopeVm) {
        if (retainedScopeVm == null) ViewModelStore() else null
    }
    val authVmStore = remember(container, retainedScopeVm, fallbackVmStore) {
        retainedScopeVm?.storeFor(container) ?: fallbackVmStore!!
    }
    val authVmFactory = remember(container) { GildstepContainerViewModelFactory(container) }
    val authVmProvider = remember(authVmStore, authVmFactory) { ViewModelProvider(authVmStore, authVmFactory) }

    // Startup optimization (#372): Eagerly initialize ONLY OverviewViewModel on cold start;
    // ALL secondary ViewModels are lazily instantiated strictly when their tab/route/sheet opens!
    val overviewVm = remember(authVmProvider) { authVmProvider[OverviewViewModel::class.java] }
    val holdingsVmLazy = remember(authVmProvider) { lazy { authVmProvider[HoldingsViewModel::class.java] } }
    val ledgerVmLazy = remember(authVmProvider) { lazy { authVmProvider[LedgerViewModel::class.java] } }
    val returnsVmLazy = remember(authVmProvider) { lazy { authVmProvider[ReturnsViewModel::class.java] } }
    val quickRecordVmLazy = remember(authVmProvider) { lazy { authVmProvider[QuickRecordViewModel::class.java] } }
    val marketHubVmLazy = remember(authVmProvider) { lazy { authVmProvider[MarketHubViewModel::class.java] } }
    val round5ProVmLazy = remember(authVmProvider) { lazy { authVmProvider[Round5ProViewModel::class.java] } }
    val settingsVmLazy = remember(authVmProvider) { lazy { authVmProvider[SettingsViewModel::class.java] } }
    val planVmLazy = remember(authVmProvider) { lazy { authVmProvider[PlanViewModel::class.java] } }
    val importOcrVmLazy = remember(authVmProvider) { lazy { authVmProvider[ImportOcrViewModel::class.java] } }
    val syncVmLazy = remember(authVmProvider) { lazy { authVmProvider[SyncViewModel::class.java] } }
    val brokerConnectVmLazy = remember(authVmProvider) { lazy { authVmProvider[BrokerConnectViewModel::class.java] } }
    val deepAnalyticsVmLazy = remember(authVmProvider) { lazy { authVmProvider[DeepAnalyticsViewModel::class.java] } }
    val aiStewardVmLazy = remember(authVmProvider) { lazy { authVmProvider[AiStewardViewModel::class.java] } }
    val pendingSchwabCallback by container.pendingSchwabCallbackUri.collectAsStateWithLifecycle()
    val lockStateInShell by container.lockManager.state.collectAsStateWithLifecycle()
    val isDemoMode by container.isDemoMode.collectAsStateWithLifecycle()
    val shellScope = rememberCoroutineScope()

    LaunchedEffect(lockStateInShell.isLocked) {
        if (lockStateInShell.isLocked && brokerConnectVmLazy.isInitialized()) {
            brokerConnectVmLazy.value.revokeSensitiveStateOnLock()
        }
    }
    if (fallbackVmStore != null) {
        DisposableEffect(fallbackVmStore) {
            onDispose {
                if (brokerConnectVmLazy.isInitialized()) {
                    brokerConnectVmLazy.value.revokeSensitiveStateOnLock()
                }
                fallbackVmStore.clear()
            }
        }
    }

    val prefs by container.preferencesRepo.preferences.collectAsStateWithLifecycle()
    val overviewState by overviewVm.uiState.collectAsStateWithLifecycle()

    var showQuickRecordSheet by rememberSaveable { mutableStateOf(false) }
    var showFindFundSheet by rememberSaveable { mutableStateOf(false) }
    var activeBookSegment by rememberSaveable { mutableStateOf(BookSegment.HOLDINGS) }
    var overviewEditingHolding by remember { mutableStateOf<ComputedHolding?>(null) }
    var overviewDeletingHolding by remember { mutableStateOf<ComputedHolding?>(null) }
    val topBarScrollBehavior = TopAppBarDefaults.enterAlwaysScrollBehavior()

    val visiblePrimaryTabs = remember(prefs.hiddenBottomTabs) {
        val hidden = prefs.hiddenBottomTabs.map { it.lowercase() }.toSet()
        PrimaryTab.entries.filter { tab ->
            tab == PrimaryTab.VALUATION || tab == PrimaryTab.RECORD || tab == PrimaryTab.MORE || tab.route !in hidden
        }
    }
    val initialLandingRoute = remember {
        val prefTab = prefs.defaultLandingTab.lowercase()
        val allowed = setOf(GildstepRoutes.VALUATION, GildstepRoutes.MARKET, GildstepRoutes.BOOK, GildstepRoutes.MORE)
        if (prefTab in allowed && prefTab !in prefs.hiddenBottomTabs) prefTab else GildstepRoutes.VALUATION
    }

    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: initialLandingRoute
    val primaryRoutes = remember {
        setOf(GildstepRoutes.VALUATION, GildstepRoutes.MARKET, GildstepRoutes.BOOK, GildstepRoutes.MORE)
    }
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

    fun openBookAt(segment: BookSegment) {
        activeBookSegment = segment
        navigateToPrimaryTab(PrimaryTab.BOOK)
    }

    // Honor Step 3 CTA destination if user just completed onboarding
    LaunchedEffect(initialQuickRecordEventType, initialOpenImport) {
        if (initialQuickRecordEventType != null) {
            quickRecordVmLazy.value.selectEventType(initialQuickRecordEventType)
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

    // A03: Predictive / System Back priority: FindFundSheet -> QuickRecordSheet -> non-Valuation primary tab -> Valuation
    BackHandler(enabled = showFindFundSheet) {
        showFindFundSheet = false
    }
    BackHandler(enabled = !showFindFundSheet && showQuickRecordSheet) {
        showQuickRecordSheet = false
    }
    BackHandler(enabled = !showFindFundSheet && !showQuickRecordSheet && isTopLevelRoute && currentRoute != GildstepRoutes.VALUATION) {
        navigateToPrimaryTab(PrimaryTab.VALUATION)
    }

    val activeTab = when {
        showQuickRecordSheet -> PrimaryTab.RECORD
        currentRoute == GildstepRoutes.MARKET -> PrimaryTab.MARKET
        currentRoute == GildstepRoutes.BOOK -> PrimaryTab.BOOK
        currentRoute == GildstepRoutes.MORE -> PrimaryTab.MORE
        else -> PrimaryTab.VALUATION
    }

    val shellContent: @Composable () -> Unit = {
        Scaffold(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.canvas)
                .then(
                    if (isTopLevelRoute) Modifier.nestedScroll(topBarScrollBehavior.nestedScrollConnection) else Modifier,
                ),
            containerColor = colors.canvas,
            contentWindowInsets = if (isTopLevelRoute) WindowInsets.safeDrawing else WindowInsets(0, 0, 0, 0),
            topBar = {
                if (isTopLevelRoute) {
                    // Round 7 Wave 2: Collapsible compact TopAppBar + minimal Sync status dot/chip
                    TopAppBar(
                        scrollBehavior = topBarScrollBehavior,
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = colors.canvas,
                            scrolledContainerColor = colors.canvas,
                            titleContentColor = colors.inkPrimary,
                        ),
                        title = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                GildstepBrandMark(size = 26.dp)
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
                                compact = true,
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
                                    imageVector = if (privacyMasked) GildstepIcons.VisibilityOff else GildstepIcons.Visibility,
                                    contentDescription = stringResource(R.string.cd_toggle_privacy),
                                    tint = if (privacyMasked) colors.accent else colors.inkSecondary,
                                )
                            }
                        },
                    )
                }
            },
            bottomBar = {
                // Phone compact bottom nav (5 labeled tabs: 估值 · 行情 · ＋记一笔 · 账本 · 更多; Tablet uses left NavigationRail!)
                if (isTopLevelRoute && !isTabletOrWide) {
                    NavigationBar(
                        containerColor = colors.card,
                        tonalElevation = 0.dp,
                    ) {
                        visiblePrimaryTabs.forEach { tab ->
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
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                // Persistent Non-Dismissible Top Demo Sandbox Banner across ALL screens (Section C.4)
                if (isDemoMode) {
                    val isZhBanner = isChineseLocale()
                    Surface(
                        color = colors.statusWarnSoft,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("banner_demo_sandbox_persistent"),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(GildstepIcons.Science, contentDescription = null, tint = colors.statusWarn, modifier = Modifier.size(16.dp))
                                Text(
                                    text = if (isZhBanner) "演示沙盒模式 · 独立库已隔离同步与实盘" else "Demo Sandbox · Isolated DB (Sync & Brokers Blocked)",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.inkPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            TextButton(
                                onClick = { shellScope.launch { container.exitDemoMode() } },
                                modifier = Modifier.testTag("btn_exit_demo_banner"),
                            ) {
                                Text(
                                    text = if (isZhBanner) "退出演示" else "Exit Demo",
                                    color = colors.statusWarn,
                                )
                            }
                        }
                    }
                }

                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                NavHost(
                    navController = navController,
                    startDestination = initialLandingRoute,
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
                    composable(GildstepRoutes.VALUATION) {
                        val mhState = if (marketHubVmLazy.isInitialized()) {
                            marketHubVmLazy.value.uiState.collectAsStateWithLifecycle().value
                        } else {
                            null
                        }
                        OverviewScreen(
                            viewModel = overviewVm,
                            privacyMasked = privacyMasked,
                            onOpenQuickRecord = { eventType ->
                                quickRecordVmLazy.value.selectEventType(eventType)
                                showQuickRecordSheet = true
                            },
                            onOpenImport = { navController.navigate(GildstepRoutes.importOcr("ocr")) { launchSingleTop = true } },
                            onOpenReturns = { openBookAt(BookSegment.RETURNS) },
                            onOpenHoldings = { openBookAt(BookSegment.HOLDINGS) },
                            onOpenDataHealth = { navController.navigate(GildstepRoutes.DATA_HEALTH) { launchSingleTop = true } },
                            onOpenMarketHub = { navigateToPrimaryTab(PrimaryTab.MARKET) },
                            qdiiPortfolioSummary = mhState?.qdiiPortfolioSummary,
                            qdiiEstimates = mhState?.qdiiEstimates.orEmpty(),
                            onOpenPortfolioComposition = {
                                navController.navigate(GildstepRoutes.PORTFOLIO_COMPOSITION) { launchSingleTop = true }
                            },
                            onOpenFindFund = {
                                round5ProVmLazy.value.onWatchlistSearchQueryChanged("")
                                showFindFundSheet = true
                            },
                            onOpenValuationCalibration = {
                                navController.navigate(GildstepRoutes.VALUATION_CALIBRATION) { launchSingleTop = true }
                            },
                            onOpenDeepAnalytics = {
                                navController.navigate(GildstepRoutes.DEEP_ANALYTICS) { launchSingleTop = true }
                            },
                            onOpenAiSteward = {
                                navController.navigate(GildstepRoutes.AI_STEWARD) { launchSingleTop = true }
                            },
                            onSelectHolding = { h ->
                                holdingsVmLazy.value.openAssetDetail(h)
                                navController.navigate(GildstepRoutes.ASSET_DETAIL) { launchSingleTop = true }
                            },
                            onEditHolding = { h -> overviewEditingHolding = h },
                            onDeleteHolding = { h -> overviewDeletingHolding = h },
                        )
                    }

                    composable(GildstepRoutes.MARKET) {
                        val mhVm = marketHubVmLazy.value
                        val r5Vm = round5ProVmLazy.value
                        MarketHomeScreen(
                            marketHubVm = mhVm,
                            proVm = r5Vm,
                            hideTrendCharts = prefs.hideTrendCharts,
                            privacyMasked = privacyMasked,
                            onOpenIndicesDirectory = {
                                navController.navigate(GildstepRoutes.INDICES_DIRECTORY) { launchSingleTop = true }
                            },
                            onOpenXndxMatrix = {
                                navController.navigate(GildstepRoutes.XNDX_MATRIX) { launchSingleTop = true }
                            },
                            onOpenUsHeatmap = {
                                navController.navigate(GildstepRoutes.US_HEATMAP) { launchSingleTop = true }
                            },
                            onOpenHotConcepts = {
                                mhVm.openHotConcepts()
                                navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                            },
                            onOpenCalendar = {
                                mhVm.selectSection(MarketHubSection.CALENDAR)
                                navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                            },
                            onOpenDisclosures = {
                                navController.navigate(GildstepRoutes.DISCLOSURES_DIRECTORY) { launchSingleTop = true }
                            },
                            onOpenPredictions = {
                                navController.navigate(GildstepRoutes.PREDICTION_MARKETS) { launchSingleTop = true }
                            },
                            onOpenFindFund = {
                                r5Vm.onWatchlistSearchQueryChanged("")
                                showFindFundSheet = true
                            },
                            onOpenKline = { sym, name, market, cur ->
                                val safeName = if (privacyMasked) sym else name
                                mhVm.selectChartSymbol(sym, safeName, safeName, market, cur, switchToTab = true)
                                mhVm.selectSection(MarketHubSection.QUOTES_AND_KLINE)
                                navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.MARKET_RESEARCH_DETAIL) {
                        val mhVm = marketHubVmLazy.value
                        val r5Vm = round5ProVmLazy.value
                        MarketHubScreen(
                            viewModel = mhVm,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onSelectSymbolForQuickRecord = { sym, name, market, cur, livePriceText ->
                                quickRecordVmLazy.value.prefillFromCandidate(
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
                            embeddedInMainTabs = false,
                            onOpenFindFund = {
                                r5Vm.onWatchlistSearchQueryChanged("")
                                showFindFundSheet = true
                            },
                            proViewModel = r5Vm,
                            onOpenDisclosuresDirectory = {
                                navController.navigate(GildstepRoutes.DISCLOSURES_DIRECTORY) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.INDICES_DIRECTORY) {
                        val mhVm = marketHubVmLazy.value
                        MarketIndicesDirectoryScreen(
                            viewModel = round5ProVmLazy.value,
                            onBack = { navController.popBackStack() },
                            onOpenKline = { sym, nameZh, nameEn, mkt, cur ->
                                mhVm.selectChartSymbol(sym, nameZh, nameEn, mkt, cur, switchToTab = true)
                                mhVm.selectSection(MarketHubSection.QUOTES_AND_KLINE)
                                navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.XNDX_MATRIX) {
                        XndxMonthlyMatrixScreen(
                            viewModel = round5ProVmLazy.value,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.US_HEATMAP) {
                        val mhVm = marketHubVmLazy.value
                        val r5Vm = round5ProVmLazy.value
                        val mhState by mhVm.uiState.collectAsStateWithLifecycle()
                        val r5State by r5Vm.uiState.collectAsStateWithLifecycle()
                        UsSquarifiedHeatmapScreen(
                            usTiles = mhState.usHeatmapTiles,
                            extendedQuotes = r5State.extendedUsQuotes,
                            composition = mhState.portfolioComposition,
                            onBack = { navController.popBackStack() },
                            onOpenKline = { sym, name, mkt ->
                                val safeName = if (privacyMasked) sym else name
                                mhVm.selectChartSymbol(sym, safeName, safeName, mkt, "USD", switchToTab = true)
                                mhVm.selectSection(MarketHubSection.QUOTES_AND_KLINE)
                                navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                            },
                            initialAreaModeKey = r5State.preferredHeatmapAreaMode,
                            onSelectAreaMode = { modeKey -> r5Vm.setPreferredHeatmapAreaMode(modeKey) },
                            privacyMasked = privacyMasked,
                        )
                    }

                    composable(GildstepRoutes.DISCLOSURES_DIRECTORY) {
                        DisclosuresDirectoryScreen(
                            viewModel = round5ProVmLazy.value,
                            onBack = { navController.popBackStack() },
                            privacyMasked = privacyMasked,
                        )
                    }

                    composable(GildstepRoutes.PREDICTION_MARKETS) {
                        PredictionMarketsScreen(
                            viewModel = round5ProVmLazy.value,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.PORTFOLIO_RISK_BACKTEST) {
                        PortfolioRiskBacktestScreen(
                            viewModel = round5ProVmLazy.value,
                            hideTrendCharts = prefs.hideTrendCharts,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.PRO_ALERTS_BRIEF) { entry ->
                        val tabArg = entry.arguments?.getString("tab") ?: "drawdown"
                        val initTab = when (tabArg) {
                            "inbox" -> ProAlertsHubTab.DISCLOSURE_INBOX
                            "brief" -> ProAlertsHubTab.DAILY_BRIEF
                            else -> ProAlertsHubTab.DRAWDOWN_ALERTS
                        }
                        ProAlertsAndBriefScreen(
                            viewModel = round5ProVmLazy.value,
                            privacyMasked = privacyMasked,
                            initialTab = initTab,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.BOOK) {
                        val hVm = holdingsVmLazy.value
                        BookHubScreen(
                            selectedSegment = activeBookSegment,
                            onSelectSegment = { activeBookSegment = it },
                            holdingsViewModel = hVm,
                            ledgerViewModel = ledgerVmLazy.value,
                            returnsViewModel = returnsVmLazy.value,
                            privacyMasked = privacyMasked,
                            hideTrendCharts = prefs.hideTrendCharts,
                            onSelectHolding = { h ->
                                hVm.openAssetDetail(h)
                                navController.navigate(GildstepRoutes.ASSET_DETAIL) { launchSingleTop = true }
                            },
                            onOpenAddHolding = {
                                round5ProVmLazy.value.onWatchlistSearchQueryChanged("")
                                showFindFundSheet = true
                            },
                            onOpenBrokerConnect = {
                                navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true }
                            },
                            onOpenBrokerOrders = { broker ->
                                brokerConnectVmLazy.value.focusBrokerOrders(broker)
                                navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true }
                            },
                            onOpenDeepAnalytics = {
                                navController.navigate(GildstepRoutes.DEEP_ANALYTICS) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.MORE) {
                        val r5Unread = if (round5ProVmLazy.isInitialized()) {
                            round5ProVmLazy.value.uiState.collectAsStateWithLifecycle().value.disclosureInbox.count { !it.read }
                        } else {
                            0
                        }
                        MoreScreen(
                            preferences = prefs,
                            privacyMasked = privacyMasked,
                            openConflictCount = overviewState.openConflictCount,
                            unreadInboxCount = r5Unread,
                            onTogglePrivacy = { container.togglePrivacyMask() },
                            onToggleHideTrendCharts = { settingsVmLazy.value.setHideTrendCharts(it) },
                            onTogglePersistentNotification = { settingsVmLazy.value.setPersistentTickerNotification(it) },
                            onOpenSettings = { navController.navigate(GildstepRoutes.SETTINGS) { launchSingleTop = true } },
                            onOpenSoftwareUpdates = { navController.navigate(GildstepRoutes.SOFTWARE_UPDATES) { launchSingleTop = true } },
                            onOpenUiCustomization = { navController.navigate(GildstepRoutes.UI_CUSTOMIZATION) { launchSingleTop = true } },
                            onOpenFindFund = {
                                round5ProVmLazy.value.onWatchlistSearchQueryChanged("")
                                showFindFundSheet = true
                            },
                            onOpenOcrImport = { navController.navigate(GildstepRoutes.importOcr("ocr")) { launchSingleTop = true } },
                            onOpenCsvImport = { navController.navigate(GildstepRoutes.importOcr("csv")) { launchSingleTop = true } },
                            onOpenBrokerConnect = { navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true } },
                            onOpenPlanAutoSip = { navController.navigate(GildstepRoutes.PLAN) { launchSingleTop = true } },
                            onOpenPortfolioComposition = { navController.navigate(GildstepRoutes.PORTFOLIO_COMPOSITION) { launchSingleTop = true } },
                            onOpenPortfolioRiskBacktest = { navController.navigate(GildstepRoutes.PORTFOLIO_RISK_BACKTEST) { launchSingleTop = true } },
                            onOpenFundCompare = {
                                marketHubVmLazy.value.selectSection(MarketHubSection.FUND_OVERLAP_AND_DISCOVERY)
                                navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                            },
                            onOpenValuationCalibration = { navController.navigate(GildstepRoutes.VALUATION_CALIBRATION) { launchSingleTop = true } },
                            onOpenDrawdownAlerts = { navController.navigate(GildstepRoutes.proAlertsBrief("drawdown")) { launchSingleTop = true } },
                            onOpenDisclosureInbox = { navController.navigate(GildstepRoutes.proAlertsBrief("inbox")) { launchSingleTop = true } },
                            onOpenDailyBrief = { navController.navigate(GildstepRoutes.proAlertsBrief("brief")) { launchSingleTop = true } },
                            onOpenDisclosures = { navController.navigate(GildstepRoutes.DISCLOSURES_DIRECTORY) { launchSingleTop = true } },
                            onOpenDataHealth = { navController.navigate(GildstepRoutes.DATA_HEALTH) { launchSingleTop = true } },
                            onOpenSync = { navController.navigate(GildstepRoutes.SYNC) { launchSingleTop = true } },
                            onOpenConflicts = { navController.navigate(GildstepRoutes.CONFLICTS) { launchSingleTop = true } },
                            onOpenStrategyRebalance = { navController.navigate(GildstepRoutes.STRATEGY_REBALANCE) { launchSingleTop = true } },
                            onOpenUserManual = { navController.navigate(GildstepRoutes.USER_MANUAL) { launchSingleTop = true } },
                            onOpenDeepAnalytics = { navController.navigate(GildstepRoutes.DEEP_ANALYTICS) { launchSingleTop = true } },
                            onOpenAiSteward = { navController.navigate(GildstepRoutes.AI_STEWARD) { launchSingleTop = true } },
                        )
                    }

                    composable(GildstepRoutes.DEEP_ANALYTICS) {
                        DeepAnalyticsScreen(
                            viewModel = deepAnalyticsVmLazy.value,
                            privacyMasked = privacyMasked,
                            isZh = isChineseLocale(),
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.AI_STEWARD) {
                        AiStewardScreen(
                            viewModel = aiStewardVmLazy.value,
                            privacyMasked = privacyMasked,
                            isZh = isChineseLocale(),
                            onBack = { navController.popBackStack() },
                            onNavigateTarget = { target ->
                                when (target) {
                                    "analytics", "income" -> navController.navigate(GildstepRoutes.DEEP_ANALYTICS) { launchSingleTop = true }
                                    "holdings" -> openBookAt(BookSegment.HOLDINGS)
                                    "rebalance" -> navController.navigate(GildstepRoutes.STRATEGY_REBALANCE) { launchSingleTop = true }
                                    "settings" -> navController.navigate(GildstepRoutes.SETTINGS) { launchSingleTop = true }
                                    else -> navigateToPrimaryTab(PrimaryTab.VALUATION)
                                }
                            },
                        )
                    }

                    composable(GildstepRoutes.PORTFOLIO_COMPOSITION) {
                        val mhState by marketHubVmLazy.value.uiState.collectAsStateWithLifecycle()
                        PortfolioCompositionScreen(
                            snapshot = mhState.portfolioComposition,
                            privacyMasked = privacyMasked,
                            hideTrendCharts = prefs.hideTrendCharts,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.VALUATION_CALIBRATION) {
                        ValuationCalibrationScreen(
                            viewModel = marketHubVmLazy.value,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.UI_CUSTOMIZATION) {
                        UiCustomizationScreen(
                            viewModel = settingsVmLazy.value,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.ASSET_DETAIL) {
                        val hVm = holdingsVmLazy.value
                        val hState by hVm.uiState.collectAsStateWithLifecycle()
                        val mhVm = marketHubVmLazy.value
                        val mhState by mhVm.uiState.collectAsStateWithLifecycle()
                        val r5Vm = round5ProVmLazy.value
                        val r5State by r5Vm.uiState.collectAsStateWithLifecycle()
                        val selectedDetail = hState.selectedDetail
                        if (selectedDetail != null) {
                            val cleanCode = selectedDetail.holding.symbol.trim().uppercase().removeSuffix(".OF")
                            val fundEst = mhState.qdiiEstimates.firstOrNull { it.fundCode.equals(cleanCode, ignoreCase = true) }
                            val fundDisc = mhState.fundDisclosures.firstOrNull { it.fundCode.equals(cleanCode, ignoreCase = true) }
                            val fundQuota = r5State.singleFundQuotaByCode[cleanCode]
                                ?: mhState.qdiiQuotas.firstOrNull { it.fundCode.equals(cleanCode, ignoreCase = true) }
                            val planState = planVmLazy.value.uiState.collectAsStateWithLifecycle().value
                            val fundSip = planState.dcaPlans.firstOrNull { it.assetId == selectedDetail.holding.assetId }
                            LaunchedEffect(cleanCode) {
                                if (cleanCode.length == 6 && cleanCode.all { it.isDigit() }) {
                                    if (cleanCode !in r5State.fundEvolutionByCode) {
                                        r5Vm.loadFundEvolution(cleanCode)
                                    }
                                    if (selectedDetail.holding.market == "CN_OTC_FUND" && cleanCode !in r5State.singleFundQuotaByCode) {
                                        r5Vm.loadSingleFundQuota(cleanCode)
                                    }
                                }
                            }
                            AssetDetailScreen(
                                detail = selectedDetail,
                                baseCurrency = hState.baseCurrency,
                                privacyMasked = privacyMasked,
                                onBack = {
                                    hVm.closeAssetDetail()
                                    navController.popBackStack()
                                },
                                onQuickAction = { eventType ->
                                    val livePriceText = selectedDetail.chartSnapshot?.lastPriceScaled
                                        ?.takeIf { it > 0L }
                                        ?.let { io.github.suirinx.gildstep.domain.money.MoneyMath.formatDisplayPrice(it) }
                                    quickRecordVmLazy.value.prefillFromCandidate(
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
                                    hVm.addPriceAlert(selectedDetail.holding, kind, priceScaled)
                                },
                                onSelectChartInterval = { interval ->
                                    hVm.selectAssetDetailChartInterval(interval)
                                },
                                onRefreshChart = {
                                    hVm.refreshAssetDetailChart()
                                },
                                hideTrendCharts = prefs.hideTrendCharts,
                                fundEstimate = fundEst,
                                fundDisclosure = fundDisc,
                                allFundDisclosures = mhState.fundDisclosures,
                                quotaItem = fundQuota,
                                isQuotaWatched = cleanCode in mhState.quotaAlertFundCodes,
                                persistedDeviations = mhState.persistedDeviations,
                                upcomingCalendarEvents = mhState.calendarEvents,
                                fundSipPlan = fundSip,
                                fundEvolution = r5State.fundEvolutionByCode[cleanCode],
                                onOpenOfficialReturns = {
                                    navController.popBackStack()
                                    openBookAt(BookSegment.RETURNS)
                                },
                                onOpenCompareFunds = { code ->
                                    mhVm.toggleOverlapFundSelection(code)
                                    mhVm.selectSection(MarketHubSection.FUND_OVERLAP_AND_DISCOVERY)
                                    navController.navigate(GildstepRoutes.MARKET_RESEARCH_DETAIL) { launchSingleTop = true }
                                },
                                onToggleQuotaWatch = { code -> mhVm.toggleQuotaAlert(code) },
                                onRefreshQuota = { code -> r5Vm.loadSingleFundQuota(code) },
                                onOpenSipManager = { navController.navigate(GildstepRoutes.PLAN) { launchSingleTop = true } },
                                onOpenCalibration = { navController.navigate(GildstepRoutes.VALUATION_CALIBRATION) { launchSingleTop = true } },
                                accounts = hState.accounts,
                                onEditHoldingPosition = { sharesScaled, avgCostScaled, accId, customName ->
                                    hVm.editHoldingPosition(
                                        assetId = selectedDetail.holding.assetId,
                                        targetSharesScaled = sharesScaled,
                                        avgCostScaled = avgCostScaled,
                                        accountId = accId,
                                        customName = customName,
                                    )
                                },
                                onDeleteHoldingPosition = { purgeAll ->
                                    hVm.deleteHoldingPosition(
                                        assetId = selectedDetail.holding.assetId,
                                        purgeAll = purgeAll,
                                        closePriceScaled = selectedDetail.holding.marketPriceScaled,
                                        onCompleted = { navController.popBackStack() },
                                    )
                                },
                                onClickRelatedLedgerItem = { ledgerItem ->
                                    ledgerVmLazy.value.selectItem(ledgerItem)
                                    navController.popBackStack()
                                    openBookAt(BookSegment.LEDGER)
                                },
                                onTradeViaBroker = if (prefs.brokerLiveTradingBetaEnabled) {
                                    { sym ->
                                        brokerConnectVmLazy.value.prefillOrderDraft(symbol = sym)
                                        navController.navigate(GildstepRoutes.BROKER_CONNECT) { launchSingleTop = true }
                                    }
                                } else {
                                    null
                                },
                            )
                        }
                    }

                    composable(GildstepRoutes.PLAN) {
                        PlanScreen(
                            viewModel = planVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onOpenDataHealth = { navController.navigate(GildstepRoutes.DATA_HEALTH) { launchSingleTop = true } },
                            onOpenStrategyRebalance = { navController.navigate(GildstepRoutes.STRATEGY_REBALANCE) { launchSingleTop = true } },
                        )
                    }

                    composable(GildstepRoutes.STRATEGY_REBALANCE) {
                        StrategyRebalanceScreen(
                            container = container,
                            overviewViewModel = overviewVm,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.USER_MANUAL) {
                        UserManualScreen(
                            onBack = { navController.popBackStack() },
                            onReplayOnboarding = {
                                navController.popBackStack()
                                settingsVmLazy.value.replayOnboardingGuide()
                            },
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
                                openBookAt(BookSegment.HOLDINGS)
                            },
                            onOpenLedger = {
                                navController.popBackStack()
                                openBookAt(BookSegment.LEDGER)
                            },
                            onOpenLedgerFiltered = { label, eventType, affectedIds ->
                                ledgerVmLazy.value.applyHealthFilter(
                                    filterLabel = label,
                                    eventType = eventType,
                                    affectedEventOrSymbolIds = affectedIds,
                                )
                                navController.popBackStack()
                                openBookAt(BookSegment.LEDGER)
                            },
                        )
                    }

                    composable(GildstepRoutes.IMPORT_OCR) { entry ->
                        val initialTab = entry.arguments?.getString("tab") ?: "ocr"
                        val qrVm = quickRecordVmLazy.value
                        ImportAndOcrScreen(
                            viewModel = importOcrVmLazy.value,
                            accounts = qrVm.uiState.collectAsStateWithLifecycle().value.accounts,
                            privacyMasked = privacyMasked,
                            initialTab = initialTab,
                            onBack = { navController.popBackStack() },
                            onSendCandidateToQuickRecord = { candidate ->
                                qrVm.prefillFromCandidate(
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
                            onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
                        )
                    }

                    composable(GildstepRoutes.SYNC) {
                        SyncSettingsScreen(
                            viewModel = syncVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onOpenConflicts = { navController.navigate(GildstepRoutes.CONFLICTS) { launchSingleTop = true } },
                            onOpenQrScanner = { navController.navigate(GildstepRoutes.QR_SCANNER) { launchSingleTop = true } },
                            onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                            onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
                        )
                    }

                    composable(GildstepRoutes.QR_SCANNER) {
                        QrScannerScreen(
                            onBack = { navController.popBackStack() },
                            onUriCaptured = { rawUri ->
                                syncVmLazy.value.startQrPairing(rawUri)
                                navController.popBackStack()
                            },
                            onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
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
                            onOpenUserManual = {
                                navController.navigate(GildstepRoutes.USER_MANUAL) { launchSingleTop = true }
                            },
                            onOpenSoftwareUpdates = {
                                navController.navigate(GildstepRoutes.SOFTWARE_UPDATES) { launchSingleTop = true }
                            },
                        )
                    }

                    composable(GildstepRoutes.SOFTWARE_UPDATES) {
                        SoftwareUpdatesScreen(
                            viewModel = settingsVmLazy.value,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(GildstepRoutes.BROKER_CONNECT) {
                        BrokerConnectScreen(
                            viewModel = brokerConnectVmLazy.value,
                            privacyMasked = privacyMasked,
                            onBack = { navController.popBackStack() },
                            onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                            onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
                        )
                    }
                }
                }
            }
        }
    }

    // C14: Tablet / Landscape Adaptive Two-Pane Layout with NavigationRail (5 tabs: 估值 · 行情 · ＋记一笔 · 账本 · 更多)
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
                visiblePrimaryTabs.forEach { tab ->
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

    // Clean 2-Tab Full-Market Search & Add Holding Bottom Sheet (Addendum A1 & #2)
    // Suppress separate Popup/Dialog windows while locked via LocalAppLocked + lockStateInShell;
    // boolean flags, retained ViewModel state, and in-dialog form state stay intact across lock/unlock!
    val isAppLocked = LocalAppLocked.current || lockStateInShell.isLocked
    if (showFindFundSheet) {
        val r5Vm = round5ProVmLazy.value
        val r5State by r5Vm.uiState.collectAsStateWithLifecycle()
        FindFundWizardSheet(
            searchQuery = r5State.watchlistSearchQuery,
            searchResults = r5State.watchlistSearchResults,
            isSearching = r5State.isSearchingWatchlist,
            onSearchQueryChanged = { r5Vm.onWatchlistSearchQueryChanged(it) },
            onDismiss = {
                r5Vm.onWatchlistSearchQueryChanged("")
                showFindFundSheet = false
            },
            onAddHolding = { sym, name, market, currency ->
                quickRecordVmLazy.value.prefillFromCandidate(
                    eventType = "OPENING_POSITION",
                    symbol = sym,
                    market = market,
                    name = name,
                    quantityText = null,
                    priceText = null,
                    amountText = null,
                    currency = currency,
                    businessDate = LocalDate.now().toString(),
                    note = null,
                )
                showQuickRecordSheet = true
            },
            onAddToWatchlist = { res ->
                r5Vm.addWatchlistItem(res)
            },
            onOpenOcrImport = {
                navController.navigate(GildstepRoutes.importOcr("ocr")) { launchSingleTop = true }
            },
            privacyMasked = privacyMasked,
        )
    }

    // B04: Material 3 ModalBottomSheet for `+` Quick Record (preserves underlying tab scroll state & returns to original tab!)
    if (showQuickRecordSheet && !isAppLocked) {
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
                    viewModel = quickRecordVmLazy.value,
                    privacyMasked = privacyMasked,
                    onOpenImportOcr = { initialTab ->
                        showQuickRecordSheet = false
                        navController.navigate(GildstepRoutes.importOcr(initialTab)) { launchSingleTop = true }
                    },
                )
            }
        }
    }

    // EditHoldingPositionDialog & DeleteHoldingPositionDialog internally suppress their AlertDialog
    // windows while LocalAppLocked.current == true so in-progress form fields survive lock/unlock!
    overviewEditingHolding?.let { h ->
        val hVm = holdingsVmLazy.value
        val hState by hVm.uiState.collectAsStateWithLifecycle()
        EditHoldingPositionDialog(
            holding = h,
            accounts = hState.accounts,
            privacyMasked = privacyMasked,
            isZh = isChineseLocale(),
            onDismiss = { overviewEditingHolding = null },
            onSave = { sharesScaled, avgCostScaled, accId, customName ->
                hVm.editHoldingPosition(
                    assetId = h.assetId,
                    targetSharesScaled = sharesScaled,
                    avgCostScaled = avgCostScaled,
                    accountId = accId,
                    customName = customName,
                )
                overviewEditingHolding = null
            },
        )
    }

    overviewDeletingHolding?.let { h ->
        val hVm = holdingsVmLazy.value
        DeleteHoldingPositionDialog(
            holding = h,
            isZh = isChineseLocale(),
            onDismiss = { overviewDeletingHolding = null },
            onConfirmDelete = { purgeAll ->
                hVm.deleteHoldingPosition(
                    assetId = h.assetId,
                    purgeAll = purgeAll,
                    closePriceScaled = h.marketPriceScaled,
                )
                overviewDeletingHolding = null
            },
        )
    }
}

/**
 * Activity-retained ViewModel owning the authenticated shell's [ViewModelStore] (P1-20) so
 * rotation, split-screen, foldable resize, and font-scale changes preserve all 12 ViewModels,
 * while Activity destruction deterministically invokes `clear()` on every scoped ViewModel.
 */
internal class RetainedAuthScopeViewModel : ViewModel() {
    private val storesByContainerId = mutableMapOf<Int, ViewModelStore>()

    fun storeFor(container: GildstepAppContainer): ViewModelStore {
        val key = System.identityHashCode(container)
        return storesByContainerId.getOrPut(key) { ViewModelStore() }
    }

    override fun onCleared() {
        storesByContainerId.values.forEach { it.clear() }
        storesByContainerId.clear()
    }
}

/**
 * Factory scoping every authenticated ViewModel to a real `ViewModelStore` whose `clear()`
 * cancels every `viewModelScope` deterministically on lock/sign-out/shell exit (P1 #19).
 */
internal class GildstepContainerViewModelFactory(
    private val container: GildstepAppContainer,
) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T = when (modelClass) {
        OnboardingViewModel::class.java -> OnboardingViewModel(container) as T
        OverviewViewModel::class.java -> OverviewViewModel(container) as T
        HoldingsViewModel::class.java -> HoldingsViewModel(container) as T
        LedgerViewModel::class.java -> LedgerViewModel(container) as T
        ReturnsViewModel::class.java -> ReturnsViewModel(container) as T
        QuickRecordViewModel::class.java -> QuickRecordViewModel(container) as T
        MarketHubViewModel::class.java -> MarketHubViewModel(container) as T
        Round5ProViewModel::class.java -> Round5ProViewModel(container) as T
        SettingsViewModel::class.java -> SettingsViewModel(container) as T
        PlanViewModel::class.java -> PlanViewModel(container) as T
        ImportOcrViewModel::class.java -> ImportOcrViewModel(container) as T
        SyncViewModel::class.java -> SyncViewModel(container) as T
        BrokerConnectViewModel::class.java -> BrokerConnectViewModel(container) as T
        DeepAnalyticsViewModel::class.java -> DeepAnalyticsViewModel(container) as T
        AiStewardViewModel::class.java -> AiStewardViewModel(container) as T
        else -> throw IllegalArgumentException("Unsupported ViewModel class: ${modelClass.name}")
    }
}
