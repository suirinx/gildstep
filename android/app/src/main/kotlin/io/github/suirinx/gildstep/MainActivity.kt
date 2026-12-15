package io.github.suirinx.gildstep

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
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
import io.github.suirinx.gildstep.viewmodel.GildstepViewModel
import io.github.suirinx.gildstep.widget.GildstepGlanceWidget
import io.github.suirinx.gildstep.widget.WidgetSnapshotStore
import io.github.suirinx.gildstep.worker.SyncReminderScheduler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private val viewModel: GildstepViewModel by viewModels {
        GildstepViewModel.Factory(applicationContext)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Secure by default on launch until privacy state is observed
        applySecureFlag(true)
        handlePairingIntent(intent)

        setContent {
            val uiState by viewModel.uiState.collectAsStateWithLifecycle()

            LaunchedEffect(uiState.privacyMasked, uiState.isLocked) {
                applySecureFlag(uiState.privacyMasked || uiState.isLocked)
            }

            // Refresh encrypted Glance widget snapshot whenever portfolio or preferences update
            LaunchedEffect(
                uiState.portfolio.overview.netWorthBaseMinor,
                uiState.portfolio.overview.dailyChangeRatioBps,
                uiState.lastLoadedRevision,
                uiState.lastSyncedAt,
                uiState.mode,
                uiState.preferences.colorConvention,
                uiState.pendingDrafts.size,
            ) {
                withContext(Dispatchers.IO) {
                    WidgetSnapshotStore.saveFromUiState(applicationContext, uiState)
                    try {
                        GildstepGlanceWidget().updateAll(applicationContext)
                    } catch (_: Exception) {
                        // Ignore when no widget instance is pinned
                    }
                }
            }

            GildstepApp(
                viewModel = viewModel,
                onRequestBiometricUnlock = ::triggerBiometricPrompt,
                onApplyLocale = ::applyAppLocale,
                onUpdateBackgroundReminderSchedule = { enabled ->
                    SyncReminderScheduler.updateSchedule(applicationContext, enabled)
                },
            )
        }
    }

    override fun onResume() {
        super.onResume()
        val state = viewModel.uiState.value
        applySecureFlag(state.privacyMasked || state.isLocked)
        if (state.isLocked) {
            triggerBiometricPrompt()
        }
    }

    override fun onPause() {
        // Always set FLAG_SECURE before entering background / Android Recents switcher
        // so OS task switcher snapshots NEVER leak plaintext financial balances.
        applySecureFlag(true)
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handlePairingIntent(intent)
    }

    private fun handlePairingIntent(intent: Intent?) {
        val data = intent?.dataString ?: return
        if (data.startsWith("gildstep://pair/v1", ignoreCase = true)) {
            viewModel.handleIncomingDeepLink(data)
        }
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

    private fun triggerBiometricPrompt() {
        val manager = BiometricManager.from(this)
        val authenticators = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
        } else {
            BiometricManager.Authenticators.BIOMETRIC_WEAK or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
        }

        val canAuth = manager.canAuthenticate(authenticators)
        if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
            // Device has no enrolled biometrics or screen lock (e.g. clean emulator):
            // avoid locking user out permanently when they explicitly tap Unlock.
            viewModel.unlockWithBiometric()
            return
        }

        val executor = ContextCompat.getMainExecutor(this)
        val prompt = BiometricPrompt(
            this,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    viewModel.unlockWithBiometric()
                }
            },
        )

        val promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_prompt_title))
            .setSubtitle(getString(R.string.biometric_prompt_subtitle))
            .setAllowedAuthenticators(authenticators)
            .build()

        try {
            prompt.authenticate(promptInfo)
        } catch (_: Exception) {
            viewModel.unlockWithBiometric()
        }
    }
}
