package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Backup
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SyncSettingsScreen(
    viewModel: SyncViewModel,
    onBack: () -> Unit,
    onOpenConflicts: () -> Unit,
    onOpenQrScanner: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    var moreOptionsExpanded by rememberSaveable { mutableStateOf(false) }

    val pairedPeerConfig = state.transportConfigs.firstOrNull {
        it.transportId == "tailscale" || it.transportId == "lan"
    }
    val pairedEndpoint = pairedPeerConfig?.let { cfg ->
        runCatching {
            Json.parseToJsonElement(cfg.configJson).jsonObject["endpointUrl"]?.jsonPrimitive?.content
        }.getOrNull()
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_sync"),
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
                title = { Text(stringResource(R.string.sync_screen_title)) },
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
            // Keystore degraded lock notice (Gate #21)
            if (state.syncAndOAuthLockedByKeystore) {
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.statusWarnSoft,
                        border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.55f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.Lock, null, tint = colors.statusWarn)
                            Text(
                                text = stringResource(R.string.lock_keystore_degraded_banner),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                            )
                        }
                    }
                }
            }

            // Active 6-digit SAS Pairing Confirmation Card
            state.pendingSasCode?.let { sas ->
                item {
                    SectionCard(
                        title = "Verify 6-Digit Pairing Code",
                        subtitle = state.pendingPeerEndpoint.orEmpty(),
                        borderColor = colors.accent,
                    ) {
                        Text(
                            text = sas.chunked(3).joinToString(" "),
                            style = GildstepType.heroAmount,
                            color = colors.accent,
                            modifier = Modifier.testTag("text_pairing_sas_code"),
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(
                            text = "Confirm that this 6-digit code matches Desktop Gildstep before trusting this device.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            OutlinedButton(
                                onClick = { viewModel.cancelPendingPairing() },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp),
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                            ) {
                                Text("Cancel")
                            }
                            Button(
                                onClick = { viewModel.confirmSasAndCompletePairing() },
                                enabled = !state.isSyncing,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_confirm_sas"),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = colors.accent,
                                    contentColor = colors.onAccent,
                                ),
                            ) {
                                Icon(Icons.Rounded.CheckCircle, null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Confirm Match")
                            }
                        }
                    }
                }
            }

            // Open Conflicts Entry
            if (state.openConflicts.isNotEmpty()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.statusWarnSoft,
                        border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.6f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(onClick = onOpenConflicts),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 56.dp)
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(Icons.Rounded.WarningAmber, null, tint = colors.statusWarn)
                                Text(
                                    text = stringResource(R.string.sync_conflicts_title, state.openConflicts.size),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                            }
                            Icon(Icons.Rounded.ChevronRight, null, tint = colors.inkPrimary)
                        }
                    }
                }
            }

            // Primary Recommended: Tailscale Direct E2EE Peer Sync + QR Pairing
            item {
                SectionCard(
                    title = stringResource(R.string.sync_tailscale_title),
                    subtitle = stringResource(R.string.sync_tailscale_desc),
                    borderColor = colors.accentBorder,
                    trailing = {
                        StatusPill(
                            text = if (state.pendingOutboxCount > 0) "${state.pendingOutboxCount} Pending" else "Ready",
                            color = colors.accent,
                            backgroundColor = colors.accentSoft,
                        )
                    },
                ) {
                    Text(
                        text = "Ledger ID: ${state.ledgerIdShort.ifBlank { "Local" }} · Outbox: ${state.pendingOutboxCount}",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                    state.statusNotice?.let { notice ->
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = notice,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.sageAccent,
                        )
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Button(
                            onClick = onOpenQrScanner,
                            enabled = !state.syncAndOAuthLockedByKeystore && !state.isSyncing,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .testTag("btn_sync_qr_pair"),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                            ),
                        ) {
                            Icon(Icons.Rounded.QrCodeScanner, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(stringResource(R.string.qr_scanner_title), maxLines = 1)
                        }
                        if (!pairedEndpoint.isNullOrBlank()) {
                            OutlinedButton(
                                onClick = {
                                    viewModel.syncDirectPeerNow(
                                        endpointUrl = pairedEndpoint,
                                        isTailscale = pairedPeerConfig.transportId == "tailscale",
                                    )
                                },
                                enabled = !state.syncAndOAuthLockedByKeystore && !state.isSyncing,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_sync_peer_now"),
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                            ) {
                                Icon(Icons.Rounded.Sync, null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Sync Now", maxLines = 1)
                            }
                        }
                    }
                }
            }

            // Google Drive E2EE Sync (with honest prebuilt disclosure)
            item {
                SectionCard(
                    title = stringResource(R.string.sync_gdrive_title),
                    trailing = {
                        StatusPill(
                            text = if (state.googleDriveClientConfigured) "Configured" else "Self-Build OAuth",
                            color = if (state.googleDriveClientConfigured) colors.statusOk else colors.inkSecondary,
                            backgroundColor = if (state.googleDriveClientConfigured) colors.statusOkSoft else colors.elevated,
                        )
                    },
                ) {
                    Text(
                        text = stringResource(R.string.sync_gdrive_prebuilt_note),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                }
            }

            // Collapsible More Sync Options (LAN · WebDAV · SAF Folder)
            item {
                SectionCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clickable { moreOptionsExpanded = !moreOptionsExpanded },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = stringResource(R.string.sync_more_options),
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.inkPrimary,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(
                            imageVector = if (moreOptionsExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            tint = colors.inkSecondary,
                        )
                    }
                    if (moreOptionsExpanded) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Text(
                            text = "• LAN Direct Peer Sync (mDNS / QR Pairing)\n" +
                                "• WebDAV Encrypted Object Store (HTTPS, RFC 9110 ETag)\n" +
                                "• Synced Folder (SAF DocumentTree / Portable .gsbackup)",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }

            // Trusted Paired Devices
            item {
                SectionCard(title = "Trusted Devices (${state.trustedDevices.size})") {
                    if (state.trustedDevices.isEmpty()) {
                        Text(
                            text = "No paired devices yet. Pair with Desktop Gildstep via QR code or Tailscale.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.trustedDevices.forEach { dev ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("${dev.displayName} (${dev.platform})", color = colors.inkPrimary)
                                StatusPill(
                                    text = dev.status,
                                    color = if (dev.status == "active") colors.statusOk else colors.inkMuted,
                                    backgroundColor = if (dev.status == "active") colors.statusOkSoft else colors.elevated,
                                )
                            }
                        }
                    }
                }
            }

            // Manual Local Backup Trigger
            item {
                SectionCard(
                    title = stringResource(R.string.settings_backups),
                    subtitle = "Last backup: ${state.lastBackupAt ?: "Never"}",
                ) {
                    Button(
                        onClick = { viewModel.triggerLocalAutoBackup() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 50.dp)
                            .testTag("btn_sync_manual_backup"),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Icon(Icons.Rounded.Backup, null)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(stringResource(R.string.action_backup_now))
                    }
                }
            }
        }
    }
}
