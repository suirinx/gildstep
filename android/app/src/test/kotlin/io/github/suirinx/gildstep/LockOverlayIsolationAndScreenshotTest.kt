package io.github.suirinx.gildstep

import android.app.Dialog
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.TrackingMode
import io.github.suirinx.gildstep.security.DeviceLockState
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.security.LockAccessMode
import io.github.suirinx.gildstep.security.PinUnlockResult
import io.github.suirinx.gildstep.ui.GildstepApp
import io.github.suirinx.gildstep.ui.RetainedAuthScopeViewModel
import io.github.suirinx.gildstep.ui.components.ClearAllLedgerHistoryDialog
import io.github.suirinx.gildstep.ui.components.CreditCardEditorDialog
import io.github.suirinx.gildstep.ui.components.DeleteHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.EditHoldingPositionDialog
import io.github.suirinx.gildstep.ui.components.FailClosedLockDialog
import io.github.suirinx.gildstep.ui.components.FindFundWizardSheet
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.theme.GildstepTheme
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.time.Duration
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

/**
 * Regression tests for the P1 Android Lock Bypass & Privacy Leak fix:
 * 1. Verifies `FailClosedLockDialog` renders in a full-screen, non-dismissible, `FLAG_SECURE`,
 *    no-dim top-most Android `Dialog` window strictly above any previously opened modal.
 * 2. Verifies `LocalAppLocked` suppresses child-screen `AlertDialog` / reusable editor dialog
 *    windows while locked AND preserves in-progress dialog state on unlock.
 * 3. Verifies normal unlocked Activity windows NEVER inherit `FLAG_SECURE` from the lock dialog,
 *    keeping normal unlocked screenshot capability intact.
 * 4. Verifies `GildstepApp` keeps `RetainedAuthScopeViewModel` alive across lock/unlock cycles.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LockOverlayIsolationAndScreenshotTest {

    private class MainLooperFrameClock : MonotonicFrameClock {
        private val handler = Handler(Looper.getMainLooper())
        private var frameNanos = 0L

        override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R =
            suspendCancellableCoroutine { cont ->
                val runnable = Runnable {
                    frameNanos += 16_000_000L
                    cont.resumeWith(runCatching { onFrame(frameNanos) })
                }
                handler.postDelayed(runnable, 16L)
                cont.invokeOnCancellation { handler.removeCallbacks(runnable) }
            }
    }

    private fun withComposeHost(
        content: @Composable () -> Unit,
        assertions: (activity: ComponentActivity, pump: () -> Unit) -> Unit,
    ) {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val activity = controller.get()
        val job = Job()
        val scope = CoroutineScope(Dispatchers.Main.immediate + job + MainLooperFrameClock())
        val recomposer = Recomposer(scope.coroutineContext)
        scope.launch { recomposer.runRecomposeAndApplyChanges() }

        val pump: () -> Unit = {
            val mainLooper = shadowOf(Looper.getMainLooper())
            repeat(5) {
                Snapshot.sendApplyNotifications()
                mainLooper.idle()
                mainLooper.idleFor(Duration.ofMillis(16))
            }
            mainLooper.idle()
        }

        try {
            activity.setContent(parent = recomposer, content = content)
            pump()
            assertions(activity, pump)
        } finally {
            recomposer.cancel()
            job.cancel()
            controller.pause().stop().destroy()
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    private fun showingDialogs(): List<Dialog> =
        ShadowDialog.getShownDialogs().filter { it.isShowing }

    private fun WindowManager.LayoutParams.hasFlag(flag: Int): Boolean =
        (flags and flag) != 0

    @Test
    fun lockDialogIsFullScreenSecureNonDismissibleAndLocalAppLockedPreservesChildModalState() {
        var isLocked by mutableStateOf(false)
        var showChildDialog by mutableStateOf(false)
        var observedDraftOnReopen: String? = null

        withComposeHost(
            content = {
                GildstepTheme(
                    themeMode = ThemeMode.DARK,
                    themePreset = AppThemePreset.K2_CHAMPAGNE,
                    colorConvention = ColorConvention.CN_RED_UP,
                ) {
                    CompositionLocalProvider(LocalAppLocked provides isLocked) {
                        var inProgressNote by rememberSaveable { mutableStateOf("draft-order-42") }
                        if (showChildDialog && !LocalAppLocked.current) {
                            observedDraftOnReopen = inProgressNote
                            AlertDialog(
                                onDismissRequest = { showChildDialog = false },
                                title = { Text("Child Modal") },
                                text = { Text(inProgressNote) },
                                confirmButton = {
                                    TextButton(onClick = { showChildDialog = false }) { Text("OK") }
                                },
                            )
                        }
                    }
                    if (isLocked) {
                        FailClosedLockDialog(
                            lockState = DeviceLockState(
                                isLocked = true,
                                accessMode = LockAccessMode.LOCKED,
                                pinConfigured = true,
                                keystoreAvailable = true,
                            ),
                            onRequestBiometricUnlock = {},
                            onSubmitPin = {},
                        )
                    }
                }
            },
        ) { activity, pumpUi ->
            // 1. Normal unlocked state: ZERO dialogs, Activity window ALLOWS screenshots (no FLAG_SECURE).
            assertEquals(0, showingDialogs().size)
            assertFalse(
                "Unlocked Activity window must allow screenshots by default",
                activity.window.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
            )

            // 2. Open child screen modal while unlocked.
            showChildDialog = true
            pumpUi()
            val childDialogs = showingDialogs()
            assertEquals("Child AlertDialog should be showing while unlocked", 1, childDialogs.size)
            val childDialog = childDialogs.single()
            assertFalse(
                "Normal child dialog while unlocked must not force FLAG_SECURE on Activity",
                activity.window.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
            )

            // 3. Lock the app -> child AlertDialog MUST disappear while FailClosedLockDialog mounts on top!
            isLocked = true
            pumpUi()

            assertFalse("Child AlertDialog window must be dismissed while LocalAppLocked == true", childDialog.isShowing)
            val lockDialogs = showingDialogs()
            assertEquals("Only FailClosedLockDialog may be shown while locked", 1, lockDialogs.size)
            val lockDialog = lockDialogs.single()
            val lockWindow = requireNotNull(lockDialog.window) { "Lock Dialog must have a Window" }
            assertEquals(
                "Lock Dialog width must be MATCH_PARENT",
                ViewGroup.LayoutParams.MATCH_PARENT,
                lockWindow.attributes.width,
            )
            assertEquals(
                "Lock Dialog height must be MATCH_PARENT",
                ViewGroup.LayoutParams.MATCH_PARENT,
                lockWindow.attributes.height,
            )
            assertTrue(
                "Lock Dialog window MUST set FLAG_SECURE while locked",
                lockWindow.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
            )
            assertFalse(
                "Lock Dialog window MUST clear FLAG_DIM_BEHIND",
                lockWindow.attributes.hasFlag(WindowManager.LayoutParams.FLAG_DIM_BEHIND),
            )
            assertEquals(0f, lockWindow.attributes.dimAmount, 0.001f)

            // Verify non-dismissible via Back press (dismissOnBackPress = false, onDismissRequest = {}).
            @Suppress("DEPRECATION")
            lockDialog.onBackPressed()
            pumpUi()
            assertTrue("Back press MUST NOT dismiss FailClosedLockDialog", lockDialog.isShowing)

            // 4. Unlock -> Lock Dialog disappears, child modal restores with intact state, screenshots allowed!
            observedDraftOnReopen = null
            isLocked = false
            pumpUi()

            assertFalse("FailClosedLockDialog must dismiss immediately upon unlock", lockDialog.isShowing)
            assertTrue("Child dialog state flag must remain true across lock/unlock", showChildDialog)
            assertEquals("In-progress dialog draft must survive lock/unlock intact", "draft-order-42", observedDraftOnReopen)
            assertEquals("Child AlertDialog should re-appear cleanly on unlock", 1, showingDialogs().size)
            assertFalse(
                "Activity window must still allow screenshots after unlock",
                activity.window.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
            )
        }
    }

    @Test
    fun failClosedLockDialogStacksStrictlyAbovePreExistingUnGatedDialog() {
        var isLocked by mutableStateOf(false)

        withComposeHost(
            content = {
                GildstepTheme(
                    themeMode = ThemeMode.LIGHT,
                    themePreset = AppThemePreset.IVORY_DAYLIGHT,
                    colorConvention = ColorConvention.INTL_GREEN_UP,
                ) {
                    // Intentionally ungated rogue dialog to verify WindowManager Z-order defense-in-depth.
                    AlertDialog(
                        onDismissRequest = {},
                        title = { Text("Pre-Existing Modal") },
                        text = { Text("Opened before lock") },
                        confirmButton = { TextButton(onClick = {}) { Text("OK") } },
                    )
                    if (isLocked) {
                        FailClosedLockDialog(
                            lockState = DeviceLockState(
                                isLocked = true,
                                accessMode = LockAccessMode.LOCKED,
                                pinConfigured = true,
                            ),
                            onRequestBiometricUnlock = {},
                            onSubmitPin = {},
                        )
                    }
                }
            },
        ) { _, pumpUi ->
            val beforeLock = showingDialogs()
            assertEquals(1, beforeLock.size)
            val rogueDialog = beforeLock.single()

            isLocked = true
            pumpUi()

            val afterLock = showingDialogs()
            assertEquals(2, afterLock.size)
            val topMostDialog = afterLock.last()
            assertTrue(
                "FailClosedLockDialog must be created after and stacked above pre-existing dialogs",
                topMostDialog !== rogueDialog,
            )
            val topWindow = requireNotNull(topMostDialog.window)
            assertTrue(
                "Top-most dialog must be the FLAG_SECURE FailClosedLockDialog",
                topWindow.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
            )
            assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, topWindow.attributes.width)
            assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, topWindow.attributes.height)
        }
    }

    @Test
    fun reusableModalsAndBottomSheetsSuppressWindowsWhileLocked() {
        var isLocked by mutableStateOf(false)
        var activeModal by mutableStateOf("edit")

        val sampleAccount = AccountRecord(
            id = "acc-1",
            name = "Primary Broker",
            institution = "Broker",
            accountType = AccountType.BROKER,
            defaultCurrency = "USD",
            defaultTrackingMode = TrackingMode.TRANSACTIONS_FULL,
            includeInInvestment = true,
            groupId = "group-investment",
            notes = null,
            archived = false,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )
        val sampleHolding = ComputedHolding(
            assetId = "asset-aapl",
            instrumentId = "inst-aapl",
            accountId = "acc-1",
            symbol = "AAPL",
            name = "Apple Inc.",
            market = "US",
            assetClass = "equity_us",
            currency = "USD",
            includeInInvestment = true,
            quantityScaled = 10_000_000L,
            costBasisNativeMinor = 180_000L,
            costBasisBaseMinor = 180_000L,
            avgCostUnitPriceScaled = 180_000_000L,
            marketPriceScaled = 200_000_000L,
            prevClosePriceScaled = 198_000_000L,
            marketValueNativeMinor = 200_000L,
            marketValueBaseMinor = 200_000L,
            unrealizedPnlBaseMinor = 20_000L,
            unrealizedPricePnlBaseMinor = 20_000L,
            unrealizedFxPnlBaseMinor = 0L,
            returnBps = 1111,
            dailyPnlBaseMinor = 2_000L,
            realizedPricePnlBaseMinor = 0L,
            realizedFxPnlBaseMinor = 0L,
            dividendGrossBaseMinor = 0L,
            uncapitalizedFeeBaseMinor = 0L,
            missingPrice = false,
            missingFx = false,
        )

        withComposeHost(
            content = {
                GildstepTheme(
                    themeMode = ThemeMode.DARK,
                    themePreset = AppThemePreset.K2_CHAMPAGNE,
                    colorConvention = ColorConvention.CN_RED_UP,
                ) {
                    CompositionLocalProvider(LocalAppLocked provides isLocked) {
                        when (activeModal) {
                            "edit" -> EditHoldingPositionDialog(
                                holding = sampleHolding,
                                accounts = listOf(sampleAccount),
                                privacyMasked = false,
                                isZh = false,
                                onDismiss = {},
                                onSave = { _, _, _, _ -> },
                            )
                            "delete" -> DeleteHoldingPositionDialog(
                                holding = sampleHolding,
                                isZh = false,
                                onDismiss = {},
                                onConfirmDelete = {},
                            )
                            "clear" -> ClearAllLedgerHistoryDialog(
                                activeEventCount = 5,
                                isZh = false,
                                onDismiss = {},
                                onConfirmClear = {},
                            )
                            "card" -> CreditCardEditorDialog(
                                title = "Edit Card",
                                initialAccount = null,
                                isZh = false,
                                privacyMasked = false,
                                onDismiss = {},
                                onSave = { _, _, _, _ -> },
                            )
                            "sheet" -> FindFundWizardSheet(
                                searchQuery = "",
                                searchResults = emptyList(),
                                isSearching = false,
                                onSearchQueryChanged = {},
                                onDismiss = {},
                                onAddHolding = { _, _, _, _ -> },
                                onOpenOcrImport = {},
                            )
                        }
                    }
                }
            },
        ) { _, pumpUi ->
            for (modalKey in listOf("edit", "delete", "clear", "card", "sheet")) {
                activeModal = modalKey
                isLocked = false
                pumpUi()
                assertEquals("Modal '$modalKey' must render when unlocked", 1, showingDialogs().size)

                isLocked = true
                pumpUi()
                assertEquals("Modal '$modalKey' must suppress its Dialog/Sheet window when locked", 0, showingDialogs().size)

                isLocked = false
                pumpUi()
                assertEquals("Modal '$modalKey' must resume seamlessly when unlocked", 1, showingDialogs().size)
            }
        }
    }

    @Test
    fun gildstepAppKeepsRetainedAuthScopeAliveAcrossLockUnlockAndOnlyLocksDialogWindow() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val suffix = UUID.randomUUID().toString().take(8)
        val dbName = "lock_iso_$suffix.db"
        val cacheName = "lock_iso_c_$suffix.db"
        val container = GildstepAppContainer(
            appContext = appContext,
            dbName = dbName,
            cacheDbName = cacheName,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
        )
        runBlocking {
            container.ledgerDbHelper.writableDatabase
            container.ledgerRepo.initializeFreshVaultIdentity()
            assertTrue(container.lockManager.configureLocalPin("2468").isSuccess)
            container.preferencesRepo.update {
                it.copy(
                    onboardingCompleted = true,
                    pinLockEnabled = true,
                    blockScreenshots = false,
                )
            }
            container.boot()
            assertEquals(PinUnlockResult.UnlockedFull, container.lockManager.verifyPinAndUnlock("2468"))
        }

        try {
            withComposeHost(
                content = {
                    GildstepApp(container = container)
                },
            ) { activity, pumpUi ->
                assertFalse(container.lockManager.isLocked)
                assertEquals("No lock dialog while unlocked", 0, showingDialogs().size)
                assertFalse(
                    "Unlocked Activity window must NOT have FLAG_SECURE",
                    activity.window.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
                )

                val retainedVmBefore = ViewModelProvider(activity)[RetainedAuthScopeViewModel::class.java]
                val storeBefore = retainedVmBefore.storeFor(container)
                assertNotNull(storeBefore)

                // Trigger app lock (equivalent to Activity.onPause() locking the vault)
                container.lockManager.lockApp("App moved to background")
                pumpUi()

                val shownWhileLocked = showingDialogs()
                assertEquals("GildstepApp must mount exactly 1 top-most FailClosedLockDialog while locked", 1, shownWhileLocked.size)
                val lockWindow = requireNotNull(shownWhileLocked.single().window)
                assertTrue(
                    "Lock Dialog window must have FLAG_SECURE",
                    lockWindow.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
                )
                assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, lockWindow.attributes.width)
                assertEquals(ViewGroup.LayoutParams.MATCH_PARENT, lockWindow.attributes.height)

                // Unlock with valid local PIN -> Lock Dialog dismissed, RetainedAuthScopeViewModel preserved!
                assertEquals(PinUnlockResult.UnlockedFull, container.lockManager.verifyPinAndUnlock("2468"))
                pumpUi()

                assertEquals("Lock Dialog must be dismissed after unlock", 0, showingDialogs().size)
                val retainedVmAfter = ViewModelProvider(activity)[RetainedAuthScopeViewModel::class.java]
                val storeAfter = retainedVmAfter.storeFor(container)
                assertSame("RetainedAuthScopeViewModel instance must survive lock/unlock", retainedVmBefore, retainedVmAfter)
                assertSame("Authenticated ViewModelStore must stay alive across lock/unlock", storeBefore, storeAfter)
                assertFalse(
                    "Unlocked Activity window must remain screenshot-capable after unlock",
                    activity.window.attributes.hasFlag(WindowManager.LayoutParams.FLAG_SECURE),
                )
                assertNotNull(shadowOf(activity.window))
            }
        } finally {
            runCatching { container.close() }
            runCatching { appContext.deleteDatabase(dbName) }
            runCatching { appContext.deleteDatabase(cacheName) }
        }
    }
}
