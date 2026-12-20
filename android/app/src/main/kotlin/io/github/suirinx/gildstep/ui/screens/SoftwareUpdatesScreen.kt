package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.SettingsViewModel

/**
 * Standalone Software Updates Screen reachable in 1 tap from both [MoreScreen] and [SettingsScreen].
 * Displays current edition & version, persisted last check timestamp, update summary,
 * verified download/install flow, and fallback GitHub Releases link.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SoftwareUpdatesScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_software_updates"),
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
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(if (isZh) "软件更新" else "Software Updates") },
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
            item(key = "software-update-card") {
                SoftwareUpdateCard(
                    isZh = isZh,
                    lastCheckedAtUtc = state.preferences.lastUpdateCheckAt,
                    onCheckedSuccess = { ts -> viewModel.recordSoftwareUpdateChecked(ts) },
                )
            }
            item(key = "software-update-safety-note") {
                SectionCard(title = if (isZh) "更新说明" else "Update Notes") {
                    Text(
                        text = if (isZh) {
                            "更新仅在您主动点击检查和安装时进行。安装包下载完成后会自动校验摘要，安装前建议先备份本机账本。"
                        } else {
                            "Updates only run when you explicitly check and install. Downloaded packages are verified by SHA-256 digest; backing up your ledger before installing is recommended."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                }
            }
        }
    }
}
