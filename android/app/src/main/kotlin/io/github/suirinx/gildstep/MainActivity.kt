package io.github.suirinx.gildstep

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import androidx.core.os.LocaleListCompat
import androidx.core.view.WindowCompat
import androidx.glance.appwidget.updateAll
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.ui.GildstepApp
import io.github.suirinx.gildstep.ui.theme.usesDarkPalette
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/**
 * Main entry activity for 星阶 · Gildstep.
 *
 * Security & usability invariants enforced:
 * - Edge-to-edge layout + real predictive back (`enableOnBackInvokedCallback="true"`)
 * - A01/A02: Screenshots ALLOWED by default; `FLAG_SECURE` and `setRecentsScreenshotEnabled`
 *   are decoupled from the Privacy Eye toggle and enforced ONLY when user explicitly enables
 *   `blockScreenshots` / `blurRecentsPreview`, when app is locked, or during sensitive PIN/passphrase entry
 * - Strict Fail-Closed biometrics (P0-04 & Gate #21): errors/unavailable NEVER unlock
 * - C06: Awaits widget snapshot save strictly BEFORE calling Glance `updateAll()`
 */
class MainActivity : AppCompatActivity() {

    private lateinit var container: GildstepAppContainer

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted && ::container.isInitialized) {
                container.refreshSafeWidgetStatusAsync()
            }
        }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                if (::container.isInitialized) {
                    container.lockManager.suppressNextPauseLockOnce()
                }
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        container = GildstepAppContainer.getInstance(applicationContext)
        handleIncomingPairingIntent(intent)

        // Apply initial screenshot/recents policy strictly from decoupled security settings (default: ALLOWED!)
        val initialPrefs = container.preferencesRepo.preferences.value
        val initialLocked = container.lockManager.isLocked
        applyWindowProtection(
            blockScreenshots = initialPrefs.blockScreenshots || initialLocked || container.sensitiveScreenActive.value,
            blurRecents = initialPrefs.blockScreenshots || initialPrefs.blurRecentsPreview || initialLocked,
        )

        setContent {
            val prefs by container.preferencesRepo.preferences.collectAsStateWithLifecycle()
            val lockState by container.lockManager.state.collectAsStateWithLifecycle()
            val privacyMasked by container.privacyMasked.collectAsStateWithLifecycle()
            val sensitiveScreen by container.sensitiveScreenActive.collectAsStateWithLifecycle()
            val ledgerRevision by container.ledgerRevision.collectAsStateWithLifecycle()
            val marketRevision by container.marketRevision.collectAsStateWithLifecycle()
            val preferencesRevision by container.preferencesRevision.collectAsStateWithLifecycle()
            val bootReady by container.bootReady.collectAsStateWithLifecycle()

            // A user-selected app palette may differ from the device theme.
            val darkPalette = prefs.themeMode.usesDarkPalette()
            LaunchedEffect(darkPalette) {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !darkPalette
                    isAppearanceLightNavigationBars = !darkPalette
                }
            }

            LaunchedEffect(Unit) {
                container.boot(deferWidgetCompute = true)
                // Defer WorkManager scheduling past first frame (#372)
                delay(1_500L)
                withContext(Dispatchers.IO) {
                    io.github.suirinx.gildstep.worker.AlertBriefWorker.schedule(applicationContext)
                }
            }

            // Pro P11: Prompt Android 13+ POST_NOTIFICATIONS runtime permission when user enables Ongoing Live Valuation
            LaunchedEffect(prefs.persistentTickerNotification) {
                if (prefs.persistentTickerNotification) {
                    requestNotificationPermissionIfNeeded()
                }
            }

            LaunchedEffect(prefs.blockScreenshots, prefs.blurRecentsPreview, lockState.isLocked, sensitiveScreen) {
                applyWindowProtection(
                    blockScreenshots = prefs.blockScreenshots || lockState.isLocked || sensitiveScreen,
                    blurRecents = prefs.blockScreenshots || prefs.blurRecentsPreview || lockState.isLocked,
                )
            }

            // C06 + T22 + P0-08 Privacy Canary + A4: skip premature Glance refresh before bootReady;
            // strictly await snapshot persistence (with privacyMasked & localeTag) BEFORE Glance redraw!
            LaunchedEffect(
                bootReady,
                ledgerRevision,
                marketRevision,
                preferencesRevision,
                lockState.isLocked,
                privacyMasked,
                prefs.widgetShowAmounts,
                prefs.persistentTickerNotification,
                prefs.themeMode,
                prefs.locale,
            ) {
                if (!bootReady) return@LaunchedEffect
                withContext(Dispatchers.IO) {
                    container.refreshSafeWidgetStatusSuspending()
                    try {
                        GildstepGlanceWidget().updateAll(applicationContext)
                    } catch (_: Exception) {
                        // No widget instance pinned
                    }
                }
            }

            GildstepApp(
                container = container,
                onRequestBiometricUnlock = ::triggerBiometricPromptFailClosed,
                onApplyLocale = ::applyAppLocale,
            )
        }
    }

    override fun onResume() {
        super.onResume()
        val prefs = container.preferencesRepo.preferences.value
        container.lockManager.onActivityResumed(
            biometricLockEnabled = prefs.biometricLockEnabled,
            pinLockEnabled = prefs.pinLockEnabled,
        )
        val locked = container.lockManager.isLocked
        val sensitive = container.sensitiveScreenActive.value
        applyWindowProtection(
            blockScreenshots = prefs.blockScreenshots || locked || sensitive,
            blurRecents = prefs.blockScreenshots || prefs.blurRecentsPreview || locked,
        )
        container.marketQuoteCoordinator.onAppForegrounded()
    }

    override fun onPause() {
        container.marketQuoteCoordinator.onAppBackgrounded()
        val prefs = container.preferencesRepo.preferences.value
        if (container.lockManager.shouldLockOnPause(
                biometricLockEnabled = prefs.biometricLockEnabled,
                pinLockEnabled = prefs.pinLockEnabled,
            )
        ) {
            container.lockManager.lockApp("App moved to background")
        }
        val lockedNow = container.lockManager.isLocked
        applyWindowProtection(
            blockScreenshots = prefs.blockScreenshots || prefs.blurRecentsPreview || lockedNow,
            blurRecents = prefs.blockScreenshots || prefs.blurRecentsPreview || lockedNow,
        )
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingPairingIntent(intent)
    }

    private fun handleIncomingPairingIntent(intent: Intent?) {
        val data = intent?.dataString?.trim() ?: return
        when {
            data.startsWith(if (BuildConfig.LAB_BUILD) "gildstep-lab://pair/v1" else "gildstep://pair/v1", ignoreCase = true) -> {
                container.submitPendingDeepLinkPairingUri("gildstep://" + data.substringAfter("://"))
            }
            data.startsWith(if (BuildConfig.LAB_BUILD) "gildstep-lab://schwab/callback" else "gildstep://schwab/callback", ignoreCase = true) -> {
                container.submitPendingSchwabCallbackUri(data)
            }
        }
    }

    private fun applyWindowProtection(blockScreenshots: Boolean, blurRecents: Boolean) {
        if (blockScreenshots) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(!blurRecents)
        }
    }

    private fun applyAppLocale(locale: AppLocale) {
        val targetLocales = LocaleListCompat.forLanguageTags(locale.languageTag)
        AppCompatDelegate.setApplicationLocales(targetLocales)
    }

    /**
     * STRICT FAIL-CLOSED biometric prompt (fixes P0-04).
     * NEVER unlocks on unavailable hardware, not-enrolled biometrics, cancellation, or exception.
     */
    private fun triggerBiometricPromptFailClosed() {
        val lockState = container.lockManager.state.value
        if (!lockState.biometricAllowedNow || !lockState.keystoreAvailable) {
            container.lockManager.onBiometricUnavailableOrException(
                getString(R.string.lock_biometric_unavailable_use_pin),
            )
            return
        }

        val manager = BiometricManager.from(this)
        val authenticators = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager.Authenticators.BIOMETRIC_STRONG
        } else {
            BiometricManager.Authenticators.BIOMETRIC_WEAK
        }

        val canAuth = manager.canAuthenticate(authenticators)
        if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
            // FAIL-CLOSED: Stay strictly locked and instruct user to use mandatory local PIN.
            container.lockManager.onBiometricUnavailableOrException(
                getString(R.string.lock_biometric_unavailable_use_pin),
            )
            return
        }

        val executor = ContextCompat.getMainExecutor(this)
        val prompt = BiometricPrompt(
            this,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    container.lockManager.onBiometricPromptOutcome(succeeded = true)
                    container.marketQuoteCoordinator.onAppUnlocked()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    container.lockManager.onBiometricPromptOutcome(
                        succeeded = false,
                        errorMessage = errString.toString(),
                    )
                }

                override fun onAuthenticationFailed() {
                    container.lockManager.onBiometricPromptOutcome(
                        succeeded = false,
                        errorMessage = getString(R.string.lock_biometric_failed_use_pin),
                    )
                }
            },
        )

        val promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_prompt_title))
            .setSubtitle(getString(R.string.biometric_prompt_subtitle))
            .setNegativeButtonText(getString(R.string.lock_use_pin_instead))
            .setAllowedAuthenticators(authenticators)
            .build()

        try {
            prompt.authenticate(promptInfo)
        } catch (e: Exception) {
            // FAIL-CLOSED: NEVER unlock on exception!
            container.lockManager.onBiometricUnavailableOrException(
                getString(R.string.lock_biometric_unavailable_use_pin),
            )
        }
    }
}
