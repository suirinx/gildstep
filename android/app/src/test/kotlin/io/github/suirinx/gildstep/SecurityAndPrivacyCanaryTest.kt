package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.VaultStateMode
import io.github.suirinx.gildstep.security.DeviceLockManager
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.security.KeystoreVaultKeyWrapper
import io.github.suirinx.gildstep.security.LockAccessMode
import io.github.suirinx.gildstep.security.PinUnlockResult
import io.github.suirinx.gildstep.widget.WidgetSafeStatus
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import java.io.File
import java.security.GeneralSecurityException
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Verifies Task 8 strict Fail-Closed security (P0-04, Gate #21), immediate OCR/AI job cancellation
 * on lock (Review Focus #5), and Privacy Canary `8362517` zero-leak across formatters, validation
 * errors, and Glance Widget disk snapshots (Gate #26).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SecurityAndPrivacyCanaryTest {

    private class BrokenKeystoreCipher : SecretCipher {
        override fun encrypt(plaintext: ByteArray): ByteArray {
            throw GeneralSecurityException("Simulated Android Keystore hardware permanently invalidated")
        }

        override fun decrypt(ciphertext: ByteArray): ByteArray {
            throw GeneralSecurityException("Simulated Android Keystore hardware permanently invalidated")
        }
    }

    @Test
    fun failClosedBiometricNeverUnlocksOnExceptionOrUnavailableAndRequiresLocalPin() {
        val pinStore = InMemoryPinEnvelopeStorage()
        val keyWrapper = KeystoreVaultKeyWrapper(InMemorySecretCipher())
        val lockManager = DeviceLockManager(keyWrapper, pinStore)

        // Enabling biometric WITHOUT mandatory local PIN MUST fail
        assertTrue(lockManager.setBiometricLockEnabled(true).isFailure)

        // Configure mandatory scrypt PIN first, then enable biometrics
        assertTrue(lockManager.configureLocalPin("654321").isSuccess)
        assertTrue(lockManager.setBiometricLockEnabled(true).isSuccess)

        // Re-initialize as cold boot -> strictly locked
        lockManager.initialize(biometricLockEnabled = true, pinLockEnabled = true)
        assertTrue(lockManager.isLocked)

        // P0-04: Biometric unavailable or runtime exception MUST NEVER unlock!
        lockManager.onBiometricUnavailableOrException("No biometric hardware")
        assertTrue("Biometric unavailable must remain locked", lockManager.isLocked)
        assertFalse(lockManager.onBiometricPromptOutcome(succeeded = false, errorMessage = "BIOMETRIC_ERROR_HW_UNAVAILABLE"))
        assertTrue("Biometric error must remain locked", lockManager.isLocked)

        // Wrong PIN stays locked
        assertEquals(PinUnlockResult.WrongPin, lockManager.verifyPinAndUnlock("000000"))
        assertTrue(lockManager.isLocked)

        // Correct local scrypt PIN unlocks cleanly
        assertEquals(PinUnlockResult.UnlockedFull, lockManager.verifyPinAndUnlock("654321"))
        assertFalse(lockManager.isLocked)
        assertEquals(LockAccessMode.UNLOCKED_FULL, lockManager.state.value.accessMode)
    }

    @Test
    fun keystoreFailureLocksSyncOauthBiometricAllowsOfflinePinReadAndFailsClosedOnCorruptedPin() {
        val pinStore = InMemoryPinEnvelopeStorage()
        // Setup local PIN while healthy
        val healthyMgr = DeviceLockManager(KeystoreVaultKeyWrapper(InMemorySecretCipher()), pinStore)
        assertTrue(healthyMgr.configureLocalPin("246810").isSuccess)

        // Simulate Keystore hardware failure on next boot (Gate #21)
        val degradedMgr = DeviceLockManager(KeystoreVaultKeyWrapper(BrokenKeystoreCipher()), pinStore)
        degradedMgr.initialize(biometricLockEnabled = true, pinLockEnabled = true)

        assertTrue(degradedMgr.isLocked)
        assertFalse(degradedMgr.state.value.keystoreAvailable)
        assertTrue("Sync & OAuth must be locked when Keystore fails", degradedMgr.state.value.syncAndOAuthLocked)
        assertFalse("Biometric must be disabled when Keystore fails", degradedMgr.state.value.biometricAllowedNow)

        // Local scrypt PIN still unlocks read-only/offline mode while sync/OAuth stay locked
        assertEquals(PinUnlockResult.UnlockedOfflineKeystoreDegraded, degradedMgr.verifyPinAndUnlock("246810"))
        assertEquals(LockAccessMode.UNLOCKED_OFFLINE_KEYSTORE_DEGRADED, degradedMgr.state.value.accessMode)
        assertTrue(degradedMgr.state.value.syncAndOAuthLocked)

        // Corrupted PIN envelope under Keystore failure -> STRICTLY FAIL-CLOSED LOCKED!
        pinStore.saveEnvelopeJson("{corrupted-pin-json")
        val corruptedPinMgr = DeviceLockManager(KeystoreVaultKeyWrapper(BrokenKeystoreCipher()), pinStore)
        corruptedPinMgr.initialize(biometricLockEnabled = true, pinLockEnabled = true)
        assertTrue(corruptedPinMgr.isLocked)
        assertEquals(PinUnlockResult.PinCorruptedOrMissing, corruptedPinMgr.verifyPinAndUnlock("246810"))
        assertTrue("Corrupted PIN must never unlock", corruptedPinMgr.isLocked)
    }

    @Test
    fun appLockImmediatelyCancelsRunningOcrAndAiCoroutines() = runBlocking {
        val pinStore = InMemoryPinEnvelopeStorage()
        val lockManager = DeviceLockManager(KeystoreVaultKeyWrapper(InMemorySecretCipher()), pinStore)
        assertTrue(lockManager.configureLocalPin("135790").isSuccess)

        val ocrJob = launch { delay(60_000L) }
        val aiJob = launch { delay(60_000L) }

        lockManager.registerSensitiveJob("ocr_screenshot", ocrJob)
        lockManager.registerSensitiveJob("ai_parse", aiJob)
        assertEquals(2, lockManager.activeSensitiveJobCount())

        // Locking app MUST immediately cancel all active OCR/AI jobs (Review Focus #5)
        lockManager.lockApp("App backgrounded")
        assertTrue(lockManager.isLocked)
        assertTrue("OCR job must be cancelled on lock", ocrJob.isCancelled)
        assertTrue("AI job must be cancelled on lock", aiJob.isCancelled)
        assertEquals(0, lockManager.activeSensitiveJobCount())
    }

    @Test
    fun privacyCanary8362517ZeroLeakAcrossFormattersErrorsAndWidgetSnapshotDiskFile() {
        val canary = "8362517"

        // 1. PrivacyFormatters when masked
        val maskedCurrency = PrivacyFormatters.formatMinorCurrency(836_251_700L, "CNY", privacyMasked = true)
        val maskedQty = PrivacyFormatters.formatQuantityScaled(83_625_170_000_000L, privacyMasked = true)
        val maskedPrice = PrivacyFormatters.formatPriceScaled(8_362_517_000_000L, "CNY", privacyMasked = true)
        val maskedText = PrivacyFormatters.maskSensitiveText("Secret $canary", privacyMasked = true)
        for (s in listOf(maskedCurrency, maskedQty, maskedPrice, maskedText)) {
            assertFalse("Canary leaked in $s", s.contains(canary))
            assertFalse("Raw digit leaked in $s", s.any { it.isDigit() })
        }

        // 2. MoneyMath precision rejection errors on canary inputs
        val priceErr = MoneyMath.parseScaledPrice("8362517.1234567") as MoneyParseResult.Err
        val jpyErr = MoneyMath.parseMinorUnits("¥8,362,517.50", "JPY") as MoneyParseResult.Err
        for (err in listOf(priceErr, jpyErr)) {
            assertFalse(err.messageEn.contains(canary))
            assertFalse(err.messageZh.contains(canary))
            assertFalse(err.messageEn.contains("8,362,517"))
        }

        // 3. Glance Widget disk snapshot NEVER stores plaintext balances, returns, or demo figures
        val context: Context = ApplicationProvider.getApplicationContext()
        WidgetSnapshotStore.saveSafeStatus(
            context,
            WidgetSafeStatus(
                stateMode = VaultStateMode.READY,
                pendingOutboxCount = 2,
                openConflictCount = 0,
                colorConvention = ColorConvention.CN_RED_UP,
                isDarkTheme = true,
                updatedAt = Instant.now().toString(),
            ),
        )
        val widgetDiskFile = File(context.filesDir, "widget/widget-status-safe.json")
        assertTrue(widgetDiskFile.isFile)
        val rawWidgetDisk = widgetDiskFile.readText(Charsets.UTF_8)
        assertFalse(rawWidgetDisk.contains(canary))
        assertFalse(rawWidgetDisk.contains("netWorth"))
        assertFalse(rawWidgetDisk.contains("dailyPnl"))
        assertFalse(rawWidgetDisk.contains("holding"))

        // 4. Redacted notification text never leaks canary digits or balances
        val notifEn = WidgetSnapshotStore.formatZeroPlaintextNotificationBody(isZh = false, pendingOutboxCount = 2, openConflictCount = 0)
        val notifZh = WidgetSnapshotStore.formatZeroPlaintextNotificationBody(isZh = true, pendingOutboxCount = 0, openConflictCount = 1)
        assertFalse(notifEn.contains(canary))
        assertFalse(notifZh.contains(canary))
    }
}
