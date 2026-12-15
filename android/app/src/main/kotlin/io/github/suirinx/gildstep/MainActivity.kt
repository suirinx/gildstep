package io.github.suirinx.gildstep

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import androidx.core.os.LocaleListCompat
import androidx.glance.appwidget.updateAll
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.ui.GildstepApp
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Main entry activity for 星阶 · Gildstep v1.0.0.
 *
 * Security invariants enforced:
 * - Edge-to-edge layout + predictive back
 * - `FLAG_SECURE` always enforced while masked, locked, or moving to background / Recents
 * - Strict Fail-Closed biometrics (P0-04 & Gate #21): errors/unavailable NEVER unlock
 * - Zero outbound network requests on cold start; ML Kit OCR stays lazy
 */
class MainActivity : AppCompatActivity() {

    private lateinit var container: GildstepAppContainer

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        applySecureFlag(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false)
        }

        container = GildstepAppContainer.getInstance(applicationContext)

        setContent {
            val privacyMasked by container.privacyMasked.collectAsStateWithLifecycle()
            val lockState by container.lockManager.state.collectAsStateWithLifecycle()
            val revision by container.ledgerRepo.revisionFlow.collectAsStateWithLifecycle()

            LaunchedEffect(Unit) {
                container.boot()
            }

            LaunchedEffect(privacyMasked, lockState.isLocked) {
                applySecureFlag(privacyMasked || lockState.isLocked)
            }

            LaunchedEffect(revision, lockState.isLocked) {
                withContext(Dispatchers.IO) {
                    container.refreshSafeWidgetStatusAsync()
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
        val masked = container.privacyMasked.value
        val locked = container.lockManager.isLocked
        applySecureFlag(masked || locked)
    }

    override fun onPause() {
        // Always set FLAG_SECURE before Recents switcher captures a snapshot
        applySecureFlag(true)
        val prefs = container.preferencesRepo.preferences.value
        if (prefs.biometricLockEnabled || prefs.pinLockEnabled) {
            container.lockManager.lockApp("App moved to background")
        }
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // Reserved for permanent QR pairing deep links in Task 12
    }

    private fun applySecureFlag(secure: Boolean) {
        if (secure) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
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
