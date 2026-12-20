package io.github.suirinx.gildstep.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.material.icons.rounded.Restore
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.formatLocalTimestamp
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedDeviceStatus
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.SyncViewModel
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SyncSettingsScreen(
    viewModel: SyncViewModel,
    privacyMasked: Boolean = false,
    onBack: () -> Unit,
    onOpenConflicts: () -> Unit,
    onOpenQrScanner: () -> Unit = {},
    onSensitiveScreenChanged: (Boolean) -> Unit = {},
    onBeforeExternalActivity: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    var moreOptionsExpanded by rememberSaveable { mutableStateOf(false) }
    var showCreateGsbackupDialog by rememberSaveable { mutableStateOf(false) }
    var backupPassphrase by rememberSaveable { mutableStateOf("") }
    var pendingRestoreBytes by remember { mutableStateOf<ByteArray?>(null) }
    var restorePassphrase by rememberSaveable { mutableStateOf("") }

    DisposableEffect(showCreateGsbackupDialog || pendingRestoreBytes != null) {
        onSensitiveScreenChanged(showCreateGsbackupDialog || pendingRestoreBytes != null)
        onDispose { onSensitiveScreenChanged(false) }
    }

    val gsbackupRestoreLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val bytes = withContext(Dispatchers.IO) {
                context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            }
            if (bytes != null) {
                pendingRestoreBytes = bytes
                restorePassphrase = ""
            }
        }
    }

    // Use ONLY the shared DirectPeerTargetValidator-approved active destination for the hero card!
    // Never allow a revoked, disabled, or key-mismatched peer to show as syncable from the hero card.
    val activeHeroPeer = state.destinationProgress.firstOrNull { it.canSync }
    val hasIneligiblePeer = activeHeroPeer == null && state.destinationProgress.isNotEmpty()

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
                        title = if (isZh) "核对 6 位安全确认码" else "Verify 6-Digit Safety Code",
                        subtitle = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else state.pendingPeerEndpoint.orEmpty(),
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
                            text = if (isZh) {
                                "请确认手机与电脑端显示完全一致的 6 位数字后再信任此设备。"
                            } else {
                                "Confirm that this 6-digit code matches Gildstep on your computer before trusting this device."
                            },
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
                                Text(stringResource(R.string.action_cancel))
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
                                Text(if (isZh) "确认一致" else "Confirm Match", maxLines = 1, overflow = TextOverflow.Ellipsis)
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
                val pendingLabel = when {
                    state.syncAndOAuthLockedByKeystore -> if (isZh) "已暂停" else "Paused"
                    state.isSyncing -> if (isZh) "同步中" else "Syncing"
                    hasIneligiblePeer -> if (isZh) "需重新配对" else "Re-pair required"
                    activeHeroPeer == null -> if (isZh) "未配对" else "Not paired"
                    activeHeroPeer.status == "error" -> if (isZh) "未完成" else "Incomplete"
                    (activeHeroPeer.pendingUploadCount ?: state.pendingOutboxCount) > 0 -> if (isZh) "待同步" else "Pending"
                    activeHeroPeer.status == "synced" -> if (isZh) "已同步" else "Synced"
                    else -> if (isZh) "已配对" else "Paired"
                }
                SectionCard(
                    title = stringResource(R.string.sync_tailscale_title),
                    subtitle = stringResource(R.string.sync_tailscale_desc),
                    borderColor = colors.accentBorder,
                    trailing = {
                        StatusPill(
                            text = pendingLabel,
                            color = colors.accent,
                            backgroundColor = colors.accentSoft,
                        )
                    },
                ) {
                    val ledgerLabel = if (isZh) {
                        "账本 ${state.ledgerIdShort.ifBlank { "本机" }} · ${state.pendingOutboxCount} 条本地更改待发送"
                    } else {
                        "Ledger ${state.ledgerIdShort.ifBlank { "Local" }} · Pending changes ${state.pendingOutboxCount}"
                    }
                    Text(
                        text = ledgerLabel,
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                    state.statusNotice?.let { notice ->
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = localizedSyncNotice(notice, isZh),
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
                            Text(
                                text = stringResource(R.string.qr_scanner_title),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (activeHeroPeer != null) {
                            OutlinedButton(
                                onClick = {
                                    viewModel.syncDirectPeerNow(
                                        endpointUrl = activeHeroPeer.endpointUrl,
                                        isTailscale = activeHeroPeer.isTailscale,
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
                                Text(
                                    text = if (isZh) "立即同步" else "Sync Now",
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }

            // Per-Destination Sync Progress (one clean row per configured peer/target)
            if (state.destinationProgress.isNotEmpty()) {
                item(key = "card_sync_destinations") {
                    SectionCard(
                        title = if (isZh) "逐目标同步进度" else "Sync Destinations",
                        subtitle = if (isZh) {
                            "按已配对设备分别展示上次成功同步与待上传状态（隐私模式下隐藏设备名与地址）。"
                        } else {
                            "Per-target last successful sync and pending upload status (device names & hosts masked in Privacy Mode)."
                        },
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            state.destinationProgress.forEachIndexed { idx, dest ->
                                if (idx > 0) HorizontalDivider(color = colors.border)
                                val isTargetSyncing = state.isSyncing && state.syncingTransportId == dest.transportId
                                val statusLabel = when {
                                    state.syncAndOAuthLockedByKeystore -> if (isZh) "已暂停" else "Paused"
                                    dest.status == "revoked" -> if (isZh) "已撤销" else "Revoked"
                                    dest.status == "inactive" -> if (isZh) "未激活" else "Inactive"
                                    isTargetSyncing -> if (isZh) "同步中" else "Syncing"
                                    dest.status == "error" -> if (isZh) "需重试" else "Needs retry"
                                    (dest.pendingUploadCount ?: 0) > 0 -> if (isZh) "待上传" else "Pending"
                                    dest.status == "synced" -> if (isZh) "已同步" else "Synced"
                                    else -> if (isZh) "已配对" else "Paired"
                                }
                                val pillColor = when {
                                    dest.status == "error" || !dest.canSync -> colors.statusDanger
                                    (dest.pendingUploadCount ?: 0) > 0 || isTargetSyncing -> colors.statusWarn
                                    else -> colors.statusOk
                                }
                                val pillBg = when {
                                    dest.status == "error" || !dest.canSync -> colors.statusDangerSoft
                                    (dest.pendingUploadCount ?: 0) > 0 || isTargetSyncing -> colors.statusWarnSoft
                                    else -> colors.statusOkSoft
                                }
                                val channelTag = if (dest.isTailscale) "Tailscale" else if (isZh) "局域网" else "LAN"
                                val displayTarget = formatSyncDestinationDisplayLabel(
                                    index = idx + 1,
                                    targetName = dest.targetName,
                                    channelTag = channelTag,
                                    privacyMasked = privacyMasked,
                                    isZh = isZh,
                                )
                                val lastSyncText = dest.lastSuccessAt?.let {
                                    formatLocalTimestamp(it, ZoneId.systemDefault())
                                } ?: if (isZh) "尚未同步" else "Never synced"
                                val pendingText = when (val pending = dest.pendingUploadCount) {
                                    null -> if (isZh) "待上传：首次同步后确认" else "Pending: confirmed after first sync"
                                    0 -> if (isZh) "待上传：0 条" else "Pending: 0"
                                    else -> if (isZh) "待上传：$pending 条" else "Pending: $pending"
                                }

                                Column(
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("row_sync_dest_${dest.transportId}"),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = displayTarget,
                                                style = MaterialTheme.typography.titleSmall,
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = if (isZh) "上次成功同步：$lastSyncText" else "Last synced: $lastSyncText",
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = if (!dest.canSync) {
                                                    if (isZh) "设备授权已失效，请重新扫码配对。" else "Device authorization inactive — pair again."
                                                } else {
                                                    pendingText
                                                },
                                                style = GildstepType.tabularLabel,
                                                color = if (!dest.canSync) colors.statusDanger else colors.inkSecondary,
                                            )
                                        }
                                        Spacer(modifier = Modifier.width(8.dp))
                                        StatusPill(
                                            text = statusLabel,
                                            color = pillColor,
                                            backgroundColor = pillBg,
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.End,
                                    ) {
                                        OutlinedButton(
                                            onClick = {
                                                viewModel.syncDirectPeerNow(
                                                    endpointUrl = dest.endpointUrl,
                                                    isTailscale = dest.isTailscale,
                                                )
                                            },
                                            enabled = dest.canSync && !state.syncAndOAuthLockedByKeystore && !state.isSyncing,
                                            modifier = Modifier
                                                .heightIn(min = 42.dp)
                                                .testTag("btn_sync_dest_${dest.transportId}"),
                                            shape = RoundedCornerShape(10.dp),
                                            border = BorderStroke(1.dp, colors.accentBorder),
                                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                                        ) {
                                            Icon(Icons.Rounded.Sync, null, modifier = Modifier.size(16.dp))
                                            Spacer(modifier = Modifier.width(6.dp))
                                            Text(
                                                text = when {
                                                    !dest.canSync -> if (isZh) "需重新配对" else "Re-pair required"
                                                    dest.status == "error" -> if (isZh) "重试同步" else "Retry"
                                                    else -> if (isZh) "立即同步" else "Sync"
                                                },
                                            )
                                        }
                                    }
                                }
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
                            text = if (isZh) "暂不支持设置" else "Setup unavailable",
                            color = colors.inkSecondary,
                            backgroundColor = colors.elevated,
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

            // Collapsible More Sync Options (Plain-language, zero protocol jargon)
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
                            text = if (isZh) {
                                "两台设备接入同一局域网，或都连接到 Tailscale 后，即可扫码配对。\n\n" +
                                    "手机版暂时不能设置 WebDAV 或同步文件夹。如需单独保存账本，请使用下方的加密备份。"
                            } else {
                                "Pair your devices on the same local network or connect both to Tailscale.\n\n" +
                                    "WebDAV and synced folders cannot be set up on mobile yet. To save a copy of your ledger, create an encrypted backup below."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }

            // Trusted Paired Devices
            item {
                SectionCard(
                    title = if (isZh) "已信任设备（${state.trustedDevices.size}）" else "Trusted Devices (${state.trustedDevices.size})",
                ) {
                    if (state.trustedDevices.isEmpty()) {
                        Text(
                            text = if (isZh) {
                                "暂未配对其他设备，可通过扫码或私有组网直连与电脑端星阶建立永久加密配对。"
                            } else {
                                "No paired devices yet. Pair with Gildstep on your computer via QR code or Tailscale."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        state.trustedDevices.forEachIndexed { idx, dev ->
                            val platformName = when (dev.platform.lowercase()) {
                                "windows" -> "Windows"
                                "macos" -> "macOS"
                                "android" -> "Android"
                                "ios" -> "iOS"
                                "linux" -> "Linux"
                                else -> dev.platform
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = formatTrustedDeviceDisplayLabel(
                                        index = idx + 1,
                                        displayName = dev.displayName,
                                        platformName = platformName,
                                        privacyMasked = privacyMasked,
                                        isZh = isZh,
                                    ),
                                    color = colors.inkPrimary,
                                )
                                StatusPill(
                                    text = localizedDeviceStatus(dev.status, isZh),
                                    color = if (dev.status == "active") colors.statusOk else colors.inkMuted,
                                    backgroundColor = if (dev.status == "active") colors.statusOkSoft else colors.elevated,
                                )
                            }
                        }
                    }
                }
            }

            // P0-18: Clear Separation of Local Quick Snapshot (.sqlite.bak) vs Portable Encrypted Backup (.gsbackup)
            item {
                val lastBackupFormatted = state.lastBackupAt?.let { formatLocalTimestamp(it, ZoneId.systemDefault()) }
                val lastBackupLabel = if (lastBackupFormatted.isNullOrBlank()) {
                    if (isZh) "上次备份：暂无" else "Last backup: Never"
                } else {
                    if (isZh) "上次备份：$lastBackupFormatted" else "Last backup: $lastBackupFormatted"
                }
                SectionCard(
                    title = stringResource(R.string.settings_backups),
                    subtitle = lastBackupLabel,
                ) {
                    Text(
                        text = if (isZh) {
                            "• 本机快速快照（.sqlite.bak）：仅存本机应用私有目录，用于快速回滚。\n" +
                                "• 便携加密备份（.gsbackup）：采用口令端到端加密（scrypt + AES-256-GCM），支持与桌面端互导恢复。"
                        } else {
                            "• Local Snapshot (.sqlite.bak): Private on-device SQLite copy for quick rollback.\n" +
                                "• Portable Encrypted Backup (.gsbackup): Passphrase-encrypted (scrypt + AES-256-GCM), compatible with Desktop & Android restore."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Button(
                        onClick = { showCreateGsbackupDialog = true },
                        enabled = !state.isBackupBusy,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 50.dp)
                            .testTag("btn_sync_encrypted_gsbackup"),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Icon(Icons.Rounded.Lock, null)
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(if (isZh) "创建口令加密备份（.gsbackup）" else "Create Encrypted Backup (.gsbackup)")
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = { viewModel.triggerLocalAutoBackup() },
                            enabled = !state.isBackupBusy,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .testTag("btn_sync_manual_backup"),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                        ) {
                            Icon(Icons.Rounded.Backup, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "本机快照" else "Local Snapshot", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                gsbackupRestoreLauncher.launch(arrayOf("*/*"))
                            },
                            enabled = !state.isBackupBusy,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .testTag("btn_sync_restore_gsbackup"),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Icon(Icons.Rounded.Restore, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "恢复 .gsbackup" else "Restore .gsbackup", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }

    if (showCreateGsbackupDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showCreateGsbackupDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "设置加密备份口令" else "Set Backup Passphrase", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (isZh) "请设置至少 8 位口令，恢复时必须凭此口令解密（星阶不存储口令）。" else "Choose a passphrase of at least 8 characters. Required to decrypt when restoring.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    OutlinedTextField(
                        value = backupPassphrase,
                        onValueChange = { backupPassphrase = it },
                        label = { Text(if (isZh) "恢复口令（8位及以上）" else "Passphrase (8+ chars)") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val pwd = backupPassphrase
                        backupPassphrase = ""
                        showCreateGsbackupDialog = false
                        viewModel.createPassphraseEncryptedGsbackup(pwd)
                    },
                    enabled = backupPassphrase.length >= 8,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "生成加密备份" else "Create Encrypted Backup")
                }
            },
            dismissButton = {
                TextButton(onClick = { showCreateGsbackupDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    pendingRestoreBytes?.takeIf { !isAppLocked }?.let { bytes ->
        AlertDialog(
            onDismissRequest = { pendingRestoreBytes = null },
            containerColor = colors.card,
            title = { Text(if (isZh) "解密并恢复 .gsbackup" else "Decrypt & Restore .gsbackup", color = colors.inkPrimary) },
            text = {
                OutlinedTextField(
                    value = restorePassphrase,
                    onValueChange = { restorePassphrase = it },
                    label = { Text(if (isZh) "恢复口令" else "Passphrase") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        val pwd = restorePassphrase
                        pendingRestoreBytes = null
                        restorePassphrase = ""
                        viewModel.restorePassphraseEncryptedGsbackup(bytes, pwd)
                    },
                    enabled = restorePassphrase.isNotEmpty(),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "解密并恢复" else "Decrypt & Restore")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingRestoreBytes = null }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

internal fun formatSyncDestinationDisplayLabel(
    index: Int,
    targetName: String,
    channelTag: String,
    privacyMasked: Boolean,
    isZh: Boolean,
): String = if (privacyMasked) {
    if (isZh) "已配对设备 #$index · $channelTag" else "Paired Device #$index · $channelTag"
} else {
    "$targetName · $channelTag"
}

internal fun formatTrustedDeviceDisplayLabel(
    index: Int,
    displayName: String,
    platformName: String,
    privacyMasked: Boolean,
    isZh: Boolean,
): String = if (privacyMasked) {
    if (isZh) "设备 #$index ($platformName)" else "Device #$index ($platformName)"
} else {
    "$displayName ($platformName)"
}

internal fun localizedSyncNotice(raw: String, isZh: Boolean): String = when {
    raw == "BACKUP_SAVED" -> if (isZh) "已完成本机快照备份。" else "Local snapshot backup saved."
    raw.startsWith("SQLITE_SNAPSHOT_SAVED:") -> if (isZh) "已保存本机快照。" else "Local snapshot saved."
    raw.startsWith("GSBACKUP_SAVED:") -> if (isZh) "已生成口令加密备份（${raw.substringAfter(":")}）。" else "Encrypted .gsbackup archive created (${raw.substringAfter(":")})."
    raw == "GSBACKUP_RESTORED" -> if (isZh) "已从加密备份安全恢复账本。" else "Ledger restored cleanly from encrypted backup."
    raw == "PASSPHRASE_TOO_SHORT" -> if (isZh) "恢复口令至少需要 8 个字符。" else "Passphrase must be at least 8 characters."
    raw == "PAIRING_COMPLETE" -> if (isZh) "设备配对完成，后续同步无需再次扫码。" else "Device paired permanently. Future syncs need no QR code."
    raw == "SAS_READY" -> if (isZh) "请核对上方 6 位安全确认码是否与电脑端一致。" else "Compare the 6-digit safety code above with your computer."
    raw == "CONFLICT_RESOLVED" -> if (isZh) "冲突已处理并重新计算账本。" else "Conflict resolved and ledger updated."
    raw == "KEYSTORE_LOCKED" -> if (isZh) "硬件密钥库不可用，同步已锁定保护。" else "Hardware keystore unavailable; sync remains locked."
    raw == "GDRIVE_BYO_SAVED" -> if (isZh) "已保存自有云盘配置。" else "Custom Drive client ID saved."
    raw == "PAIRING_FAILED" -> if (isZh) "配对连接失败，请检查网络与二维码后重试。" else "Pairing failed. Check network reachability and retry."
    raw == "SAS_CONFIRM_FAILED" -> if (isZh) "安全确认码核对未完成，请重新扫码配对。" else "Safety code confirmation failed. Please scan again."
    raw == "INTEGRITY_ERROR" -> if (isZh) "有些记录未能确认，请检查两端的同步状态后重试。" else "Some changes could not be confirmed. Check both devices and try again."
    raw == "SYNC_PENDING" -> if (isZh) "还有记录未收齐，请让两台设备保持联网后再次同步。" else "Some changes are still missing. Keep both devices online and sync again."
    raw == "SYNC_CONFLICTS" -> if (isZh) "部分记录需要你确认，请查看上方的冲突提醒。" else "Some changes need your review. Open the conflicts above."
    raw == "SYNC_FAILED" || raw == "NETWORK_ERROR" || raw == "SERVER_ERROR" -> if (isZh) "同步未完成，请确认电脑端已开启同步服务后重试。" else "Sync did not complete. Ensure your paired peer is online and retry."
    raw == "AUTH_REQUIRED" || raw == "AUTH_REVOKED" || raw == "DEVICE_REVOKED" -> if (isZh) "设备授权已失效，请重新扫码配对。" else "Device authorization expired. Please pair again."
    raw == "DB_READONLY" -> if (isZh) "当前处于只读恢复模式，已暂停写入同步。" else "Read-only recovery mode active; sync writes are paused."
    raw == "LOCKED" -> if (isZh) "硬件密钥库已锁定，同步暂不可用。" else "Keystore is locked; sync unavailable."
    raw == "CONFLICT_RESOLVE_FAILED" -> if (isZh) "冲突处理未完成，请刷新后重试。" else "Could not resolve conflict. Please refresh and retry."
    raw == "BACKUP_FAILED" -> if (isZh) "本地备份未完成，请检查存储空间后重试。" else "Local backup failed. Check available storage and retry."
    raw == "RESTORE_FAILED" -> if (isZh) "备份恢复失败，请检查口令与文件完整性。" else "Backup restore failed. Check your passphrase and archive integrity."
    raw == "GDRIVE_SAVE_FAILED" -> if (isZh) "云盘配置保存失败，请检查输入格式。" else "Could not save Drive client ID."
    raw.startsWith("SYNC_OK:") -> if (isZh) "同步完成。" else "Sync completed."
    else -> if (isZh) "同步未完成，请稍后重试。" else "Sync did not finish. Please try again."
}
