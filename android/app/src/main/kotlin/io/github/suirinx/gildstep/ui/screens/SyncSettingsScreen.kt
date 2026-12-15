package io.github.suirinx.gildstep.ui.screens

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.AppMode
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.LocalDraftUploadStatus
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.SyncState
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.SyncStatusChip
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.ui.theme.resolveAccentPreviewColor
import io.github.suirinx.gildstep.ui.theme.resolvePnlPreviewPair
import io.github.suirinx.gildstep.viewmodel.GildstepUiState

@Composable
fun SyncSettingsScreen(
    uiState: GildstepUiState,
    onSwitchMode: (AppMode) -> Unit,
    onSyncNow: (Boolean) -> Unit,
    onOpenQrScanner: () -> Unit,
    onBindSafFolder: (String) -> Unit,
    onSavePassphrase: (String) -> Unit,
    onSaveWebdavCredentials: (String, String?) -> Unit,
    onSaveLanToken: (String) -> Unit,
    onSetThemeMode: (ThemeMode) -> Unit,
    onSetThemePreset: (AppThemePreset) -> Unit,
    onSetColorConvention: (ColorConvention) -> Unit,
    onSetLocale: (AppLocale) -> Unit,
    onSetDefaultPrivacyMasked: (Boolean) -> Unit,
    onSetBiometricLock: (Boolean) -> Unit,
    onSetBackgroundReminder: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val colors = GildstepThemeTokens.colors
    val prefs = uiState.preferences
    val pairing = uiState.pairingConfig

    val safFolderLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree(),
    ) { treeUri ->
        if (treeUri != null) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
            } catch (_: SecurityException) {
                // Provider may not support persistable grants in test/sandbox contexts
            }
            onBindSafFolder(treeUri.toString())
        }
    }

    var passphraseInput by rememberSaveable { mutableStateOf("") }
    var showPassphrase by rememberSaveable { mutableStateOf(false) }

    val pairedWebdav = pairing as? PairingConfig.WebDav
    var webdavUserInput by rememberSaveable(pairedWebdav?.username) {
        mutableStateOf(pairedWebdav?.username.orEmpty())
    }
    var webdavPassInput by rememberSaveable { mutableStateOf("") }
    var showWebdavPass by rememberSaveable { mutableStateOf(false) }

    var lanTokenInput by rememberSaveable { mutableStateOf("") }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("screen_sync"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "sync_header") {
            Text(
                text = stringResource(R.string.sync_title),
                style = MaterialTheme.typography.headlineSmall,
                color = colors.inkPrimary,
            )
        }

        // 1. Portfolio Mode Toggle (Demo Preview | Paired Real Vault)
        item(key = "mode_card") {
            SectionCard(title = stringResource(R.string.sync_mode_section)) {
                SegmentedPillBar(
                    items = listOf(AppMode.DEMO, AppMode.REAL),
                    selectedItem = uiState.mode,
                    onSelect = onSwitchMode,
                    modifier = Modifier.testTag("toggle_app_mode"),
                    itemTestTag = { m -> if (m == AppMode.DEMO) "mode_pill_demo" else "mode_pill_real" },
                    labelProvider = { m ->
                        stringResource(if (m == AppMode.DEMO) R.string.mode_demo_full else R.string.mode_real_full)
                    },
                )
            }
        }

        // 2. Desktop Sync Status + Sync Now + Scan Desktop QR
        item(key = "sync_status_card") {
            SectionCard(
                title = stringResource(R.string.sync_status_card_title),
                trailing = {
                    SyncStatusChip(
                        mode = uiState.mode,
                        syncState = uiState.syncState,
                        lastLoadedRevision = uiState.lastLoadedRevision,
                    )
                },
            ) {
                Text(
                    text = if (pairing != null) {
                        stringResource(R.string.sync_paired_device, pairing.deviceName)
                    } else {
                        stringResource(R.string.sync_not_paired)
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkPrimary,
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = if (uiState.lastLoadedRevision > 0L) {
                        stringResource(R.string.sync_last_revision, uiState.lastLoadedRevision)
                    } else {
                        stringResource(R.string.sync_never_synced)
                    },
                    style = GildstepType.tabularLabel,
                    color = colors.inkSecondary,
                )
                uiState.lastSyncedAt?.let { syncedAt ->
                    Text(
                        text = stringResource(R.string.sync_last_time, syncedAt.take(19).replace('T', ' ')),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }

                // Revision Hash Conflict explicit user confirmation card
                val conflict = uiState.syncState as? SyncState.RevisionHashConflict
                if (conflict != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(colors.statusWarnSoft)
                            .border(1.dp, colors.statusWarn.copy(alpha = 0.45f), RoundedCornerShape(12.dp))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.sync_conflict_title, conflict.revision),
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.statusWarn,
                        )
                        Text(
                            text = stringResource(
                                R.string.sync_conflict_body,
                                conflict.remoteSha256.take(12),
                                conflict.expectedSha256.take(12),
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkPrimary,
                        )
                        Button(
                            onClick = { onSyncNow(true) },
                            modifier = Modifier.heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.statusWarn,
                                contentColor = colors.inkInverse,
                            ),
                        ) {
                            Text(text = stringResource(R.string.sync_conflict_confirm))
                        }
                    }
                }

                val syncError = uiState.syncState as? SyncState.Error
                if (syncError != null) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = "${syncError.code}: ${syncError.message}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusDanger,
                    )
                }

                Spacer(modifier = Modifier.height(12.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Button(
                        onClick = { onSyncNow(false) },
                        enabled = uiState.syncState !is SyncState.Syncing,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .testTag("btn_sync_now"),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Sync,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.action_sync_now),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    OutlinedButton(
                        onClick = onOpenQrScanner,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .testTag("btn_scan_qr"),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.QrCodeScanner,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.sync_scan_qr),
                            color = colors.accent,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }

        // 3. Three Sync Channel Cards
        item(key = "channels_header") {
            Text(
                text = stringResource(R.string.sync_channels_title),
                style = MaterialTheme.typography.titleMedium,
                color = colors.inkPrimary,
            )
        }

        // 3a. LAN Wi-Fi 1-Tap Sync
        item(key = "channel_lan") {
            val lanCfg = pairing as? PairingConfig.Lan
            ChannelCard(
                icon = Icons.Rounded.Wifi,
                title = stringResource(R.string.channel_lan_title),
                description = stringResource(R.string.channel_lan_desc),
                isActive = lanCfg != null,
            ) {
                Text(
                    text = if (lanCfg != null) {
                        stringResource(R.string.channel_lan_url_label, lanCfg.lanUrl)
                    } else {
                        stringResource(R.string.channel_lan_unconfigured)
                    },
                    style = GildstepType.tabularLabel,
                    color = colors.inkSecondary,
                )
                Spacer(modifier = Modifier.height(6.dp))
                StatusPill(
                    text = stringResource(
                        if (uiState.hasLanTokenSaved) R.string.channel_lan_token_saved else R.string.channel_lan_token_missing,
                    ),
                    color = if (uiState.hasLanTokenSaved) colors.statusOk else colors.inkMuted,
                    backgroundColor = if (uiState.hasLanTokenSaved) colors.statusOkSoft else colors.elevated,
                    leadingCheck = uiState.hasLanTokenSaved,
                )
                if (lanCfg != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = lanTokenInput,
                            onValueChange = { lanTokenInput = it },
                            modifier = Modifier.weight(1f),
                            label = { Text(stringResource(R.string.channel_lan_token_hint)) },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                        )
                        OutlinedButton(
                            onClick = {
                                if (lanTokenInput.isNotBlank()) {
                                    onSaveLanToken(lanTokenInput.trim())
                                    lanTokenInput = ""
                                }
                            },
                            enabled = lanTokenInput.isNotBlank(),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text(text = stringResource(R.string.action_save))
                        }
                    }
                }
            }
        }

        // 3b. HTTPS WebDAV
        item(key = "channel_webdav") {
            ChannelCard(
                icon = Icons.Rounded.CloudSync,
                title = stringResource(R.string.channel_webdav_title),
                description = stringResource(R.string.channel_webdav_desc),
                isActive = pairedWebdav != null,
            ) {
                Text(
                    text = if (pairedWebdav != null) {
                        stringResource(
                            R.string.channel_webdav_target,
                            pairedWebdav.webdavOrigin,
                            pairedWebdav.webdavBasePath,
                            pairedWebdav.webdavRemoteDir,
                        )
                    } else {
                        stringResource(R.string.channel_webdav_unconfigured)
                    },
                    style = GildstepType.tabularLabel,
                    color = colors.inkSecondary,
                )
                if (pairedWebdav != null) {
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = webdavUserInput,
                        onValueChange = { webdavUserInput = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text(stringResource(R.string.channel_webdav_username)) },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = webdavPassInput,
                        onValueChange = { webdavPassInput = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text(stringResource(R.string.channel_webdav_password)) },
                        singleLine = true,
                        visualTransformation = if (showWebdavPass) VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = {
                            IconButton(onClick = { showWebdavPass = !showWebdavPass }) {
                                Icon(
                                    imageVector = if (showWebdavPass) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                    contentDescription = stringResource(R.string.cd_toggle_secret_visibility),
                                )
                            }
                        },
                        colors = gildstepFieldColors(),
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (uiState.hasWebdavPasswordSaved) {
                            StatusPill(
                                text = stringResource(R.string.channel_webdav_password_saved),
                                color = colors.statusOk,
                                backgroundColor = colors.statusOkSoft,
                                leadingCheck = true,
                            )
                        } else {
                            Spacer(modifier = Modifier.width(1.dp))
                        }
                        OutlinedButton(
                            onClick = {
                                onSaveWebdavCredentials(
                                    webdavUserInput.trim(),
                                    webdavPassInput.takeIf { it.isNotEmpty() },
                                )
                                webdavPassInput = ""
                            },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text(text = stringResource(R.string.channel_webdav_save_creds))
                        }
                    }
                }
            }
        }

        // 3c. SAF Sync Folder
        item(key = "channel_saf") {
            val folderCfg = pairing as? PairingConfig.Folder
            ChannelCard(
                icon = Icons.Rounded.FolderOpen,
                title = stringResource(R.string.channel_saf_title),
                description = stringResource(R.string.channel_saf_desc),
                isActive = folderCfg != null,
            ) {
                val boundUri = folderCfg?.treeUri
                Text(
                    text = if (!boundUri.isNullOrBlank()) {
                        stringResource(R.string.channel_saf_bound, boundUri.takeLast(42))
                    } else {
                        stringResource(R.string.channel_saf_unbound)
                    },
                    style = GildstepType.tabularLabel,
                    color = colors.inkSecondary,
                )
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedButton(
                    onClick = { safFolderLauncher.launch(null) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("btn_pick_saf_folder"),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.FolderOpen,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.channel_saf_pick),
                        color = colors.accent,
                    )
                }
            }
        }

        // 4. End-to-End Sync Passphrase Card
        item(key = "passphrase_card") {
            SectionCard(
                title = stringResource(R.string.passphrase_card_title),
                trailing = {
                    StatusPill(
                        text = stringResource(
                            if (uiState.hasPassphraseSaved) R.string.passphrase_saved_badge else R.string.passphrase_missing_badge,
                        ),
                        color = if (uiState.hasPassphraseSaved) colors.statusOk else colors.statusWarn,
                        backgroundColor = if (uiState.hasPassphraseSaved) colors.statusOkSoft else colors.statusWarnSoft,
                        leadingCheck = uiState.hasPassphraseSaved,
                    )
                },
            ) {
                Text(
                    text = stringResource(R.string.passphrase_card_notice),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedTextField(
                    value = passphraseInput,
                    onValueChange = { passphraseInput = it },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_sync_passphrase"),
                    label = { Text(stringResource(R.string.passphrase_input_label)) },
                    singleLine = true,
                    visualTransformation = if (showPassphrase) VisualTransformation.None else PasswordVisualTransformation(),
                    trailingIcon = {
                        IconButton(onClick = { showPassphrase = !showPassphrase }) {
                            Icon(
                                imageVector = if (showPassphrase) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                contentDescription = stringResource(R.string.cd_toggle_secret_visibility),
                            )
                        }
                    },
                    colors = gildstepFieldColors(),
                )
                Spacer(modifier = Modifier.height(10.dp))
                Button(
                    onClick = {
                        onSavePassphrase(passphraseInput)
                        passphraseInput = ""
                    },
                    enabled = passphraseInput.length >= 6,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("btn_save_passphrase"),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Key,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(text = stringResource(R.string.passphrase_save_btn))
                }
            }
        }

        // 5. Pending Drafts Queue Card
        item(key = "pending_drafts_card") {
            SectionCard(
                modifier = Modifier.testTag("card_pending_drafts"),
                title = stringResource(R.string.drafts_queue_title, uiState.pendingDrafts.size),
            ) {
                if (uiState.pendingDrafts.isEmpty()) {
                    Text(
                        text = stringResource(R.string.drafts_queue_empty),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        uiState.pendingDrafts.forEach { draft ->
                            val (statusRes, stColor, stBg) = when (draft.uploadStatus) {
                                LocalDraftUploadStatus.QUEUED_LOCAL -> Triple(
                                    R.string.draft_status_local,
                                    colors.accent,
                                    colors.accentSoft,
                                )

                                LocalDraftUploadStatus.UPLOADED_AWAITING_REVIEW -> Triple(
                                    R.string.draft_status_uploaded,
                                    colors.statusOk,
                                    colors.statusOkSoft,
                                )

                                LocalDraftUploadStatus.UPLOAD_FAILED -> Triple(
                                    R.string.draft_status_failed,
                                    colors.statusDanger,
                                    colors.statusDangerSoft,
                                )
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(colors.elevated)
                                    .padding(10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${draft.draftPayload.draftKind} · ${draft.draftPayload.payload.eventDate}",
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = draft.fileName,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Spacer(modifier = Modifier.width(8.dp))
                                StatusPill(
                                    text = stringResource(statusRes),
                                    color = stColor,
                                    backgroundColor = stBg,
                                )
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.drafts_queue_footer),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
            }
        }

        // 6. Appearance & Conventions Card
        item(key = "appearance_card") {
            SectionCard(title = stringResource(R.string.appearance_card_title)) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        text = stringResource(R.string.appearance_theme_mode),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.inkSecondary,
                    )
                    SegmentedPillBar(
                        items = listOf(ThemeMode.SYSTEM, ThemeMode.DARK, ThemeMode.LIGHT),
                        selectedItem = prefs.themeMode,
                        onSelect = onSetThemeMode,
                        labelProvider = { m ->
                            when (m) {
                                ThemeMode.SYSTEM -> stringResource(R.string.theme_mode_system)
                                ThemeMode.DARK -> stringResource(R.string.theme_mode_dark)
                                ThemeMode.LIGHT -> stringResource(R.string.theme_mode_light)
                            }
                        },
                    )

                    Text(
                        text = stringResource(R.string.appearance_preset),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.inkSecondary,
                    )
                    val presets = AppThemePreset.entries
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        presets.chunked(2).forEach { pair ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                pair.forEach { preset ->
                                    val selected = prefs.themePreset == preset
                                    val swatch = resolveAccentPreviewColor(preset, colors.isDark)
                                    Row(
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 48.dp)
                                            .clip(RoundedCornerShape(12.dp))
                                            .background(if (selected) colors.accentSoft else colors.elevated)
                                            .border(
                                                width = if (selected) 1.5.dp else 1.dp,
                                                color = if (selected) colors.accent else colors.border,
                                                shape = RoundedCornerShape(12.dp),
                                            )
                                            .clickable { onSetThemePreset(preset) }
                                            .padding(horizontal = 12.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(16.dp)
                                                .clip(CircleShape)
                                                .background(swatch),
                                        )
                                        Text(
                                            text = when (preset) {
                                                AppThemePreset.N1_BRASS -> stringResource(R.string.preset_n1_brass)
                                                AppThemePreset.N2_SLATE -> stringResource(R.string.preset_n2_slate)
                                                AppThemePreset.K1_LAVENDER -> stringResource(R.string.preset_k1_lavender)
                                                AppThemePreset.K2_STONE -> stringResource(R.string.preset_k2_stone)
                                            },
                                            style = MaterialTheme.typography.labelLarge,
                                            color = if (selected) colors.accent else colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Text(
                        text = stringResource(R.string.appearance_pnl),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.inkSecondary,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        ColorConvention.entries.forEach { conv ->
                            val selected = prefs.colorConvention == conv
                            val (upColor, downColor) = resolvePnlPreviewPair(conv, colors.isDark)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(if (selected) colors.accentSoft else colors.elevated)
                                    .border(
                                        width = if (selected) 1.5.dp else 1.dp,
                                        color = if (selected) colors.accent else colors.border,
                                        shape = RoundedCornerShape(12.dp),
                                    )
                                    .clickable { onSetColorConvention(conv) }
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = when (conv) {
                                        ColorConvention.CN_RED_UP -> stringResource(R.string.pnl_cn_red_up)
                                        ColorConvention.INTL_GREEN_UP -> stringResource(R.string.pnl_intl_green_up)
                                        ColorConvention.KR_RED_BLUE -> stringResource(R.string.pnl_kr_red_blue)
                                    },
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (selected) colors.accent else colors.inkPrimary,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Box(modifier = Modifier.size(12.dp).clip(CircleShape).background(upColor))
                                    Box(modifier = Modifier.size(12.dp).clip(CircleShape).background(downColor))
                                }
                            }
                        }
                    }

                    Text(
                        text = stringResource(R.string.appearance_language),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.inkSecondary,
                    )
                    SegmentedPillBar(
                        items = listOf(AppLocale.ZH_CN, AppLocale.EN),
                        selectedItem = prefs.locale,
                        onSelect = onSetLocale,
                        labelProvider = { loc ->
                            stringResource(if (loc == AppLocale.ZH_CN) R.string.lang_zh_cn else R.string.lang_en)
                        },
                    )
                }
            }
        }

        // 7. Security & Automation Card
        item(key = "security_card") {
            SectionCard(title = stringResource(R.string.security_card_title)) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SettingsToggleRow(
                        title = stringResource(R.string.security_default_privacy_title),
                        subtitle = stringResource(R.string.security_default_privacy_desc),
                        checked = prefs.privacyDefaultMasked,
                        onCheckedChange = onSetDefaultPrivacyMasked,
                    )
                    HorizontalDivider(color = colors.border)
                    SettingsToggleRow(
                        title = stringResource(R.string.security_biometric_title),
                        subtitle = stringResource(R.string.security_biometric_desc),
                        checked = prefs.biometricLockEnabled,
                        onCheckedChange = onSetBiometricLock,
                    )
                    HorizontalDivider(color = colors.border)
                    SettingsToggleRow(
                        title = stringResource(R.string.security_bg_reminder_title),
                        subtitle = stringResource(R.string.security_bg_reminder_desc),
                        checked = prefs.backgroundReminderEnabled,
                        onCheckedChange = onSetBackgroundReminder,
                    )
                }
            }
        }

        // Footer
        item(key = "device_footer") {
            Text(
                text = stringResource(R.string.footer_device_id, uiState.deviceId),
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 8.dp),
            )
        }
    }
}

@Composable
private fun ChannelCard(
    icon: ImageVector,
    title: String,
    description: String,
    isActive: Boolean,
    content: @Composable () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        borderColor = if (isActive) colors.accentBorder else colors.border,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (isActive) colors.accentSoft else colors.elevated),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = if (isActive) colors.accent else colors.inkSecondary,
                    modifier = Modifier.size(20.dp),
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkPrimary,
                )
                Text(
                    text = description,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            }
            if (isActive) {
                StatusPill(
                    text = stringResource(R.string.channel_active_badge),
                    color = colors.accent,
                    backgroundColor = colors.accentSoft,
                )
            }
        }
        Spacer(modifier = Modifier.height(10.dp))
        content()
    }
}

@Composable
private fun SettingsToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable { onCheckedChange(!checked) }
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = colors.inkPrimary,
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = colors.onAccent,
                checkedTrackColor = colors.accent,
                uncheckedThumbColor = colors.inkSecondary,
                uncheckedTrackColor = colors.elevated,
                uncheckedBorderColor = colors.borderStrong,
            ),
        )
    }
}
