package io.github.suirinx.gildstep.ui.screens

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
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
import io.github.suirinx.gildstep.sync.CloudDriveSyncPreset
import io.github.suirinx.gildstep.sync.OverwriteSnapshotSyncEngine
import io.github.suirinx.gildstep.sync.SyncOverwriteDirection
import io.github.suirinx.gildstep.sync.transports.S3AddressingStyle
import io.github.suirinx.gildstep.sync.transports.S3ProviderPreset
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
    var cloudOverwritePassphrase by remember { mutableStateOf("") }

    DisposableEffect(showCreateGsbackupDialog || pendingRestoreBytes != null || state.pendingOverwritePreview != null) {
        onSensitiveScreenChanged(showCreateGsbackupDialog || pendingRestoreBytes != null || state.pendingOverwritePreview != null)
        onDispose {
            cloudOverwritePassphrase = ""
            onSensitiveScreenChanged(false)
        }
    }

    val safFolderPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree(),
    ) { treeUri ->
        if (treeUri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
            }
            viewModel.saveSafFolderUri(treeUri.toString())
        }
    }

    val safFilePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { fileUri ->
        if (fileUri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    fileUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
            }
            viewModel.saveSafFileUri(fileUri.toString())
        }
    }

    val safCreateSnapshotPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/octet-stream"),
    ) { fileUri ->
        if (fileUri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    fileUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
            }
            viewModel.saveSafFileUri(fileUri.toString())
        }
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
                            imageVector = GildstepIcons.ArrowBack,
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
            // Demo Sandbox Mode Hard Blocker Notice
            if (state.isDemoMode) {
                item {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.statusWarnSoft,
                        border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.6f)),
                        modifier = Modifier.fillMaxWidth().testTag("banner_sync_demo_blocked"),
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(GildstepIcons.WarningAmber, null, tint = colors.statusWarn)
                            Text(
                                text = if (isZh) {
                                    "当前处于演示沙盒模式：所有云端/局域网同步与备份均已硬阻断 (DEMO_MODE_SYNC_BLOCKED)，退出演示后恢复正常同步。"
                                } else {
                                    "Demo Sandbox active: all cloud/LAN sync & backups are hard-blocked (DEMO_MODE_SYNC_BLOCKED). Exit Demo to resume real sync."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkPrimary,
                            )
                        }
                    }
                }
            }

            // v1.4 S3-Compatible Encrypted Cloud Sync (Cloudflare R2 / Aliyun OSS / Tencent COS / AWS S3 / MinIO)
            item {
                var s3Endpoint by remember(state.s3Config.endpointUrl) { mutableStateOf(state.s3Config.endpointUrl) }
                var s3Region by remember(state.s3Config.region) { mutableStateOf(state.s3Config.region) }
                var s3Bucket by remember(state.s3Config.bucket) { mutableStateOf(state.s3Config.bucket) }
                var s3Prefix by remember(state.s3Config.prefix) { mutableStateOf(state.s3Config.prefix) }
                var s3Style by remember(state.s3Config.addressingStyle) { mutableStateOf(S3AddressingStyle.fromWire(state.s3Config.addressingStyle)) }
                var s3AccessKey by remember(state.s3Config.accessKeyId) { mutableStateOf(state.s3Config.accessKeyId) }
                var s3SecretKey by remember { mutableStateOf("") }

                SectionCard(
                    title = if (isZh) "S3 兼容对象存储加密同步 (R2 / OSS / COS / S3)" else "S3-Compatible Encrypted Sync (R2 / OSS / COS / S3)",
                    subtitle = if (isZh) {
                        "纯原生 AWS SigV4 签名，仅上传 GSOP1 端到端密文分片，SecretKey 仅存本机 Android Keystore。"
                    } else {
                        "Zero-SDK AWS SigV4 signing; uploads opaque GSOP1 ciphertext blobs only; SecretKey stays in Android Keystore."
                    },
                ) {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        S3ProviderPreset.entries.forEach { preset ->
                            FilterChip(
                                selected = false,
                                onClick = {
                                    if (s3Endpoint.isBlank()) s3Endpoint = preset.defaultEndpointHint
                                    s3Region = preset.defaultRegion
                                    s3Style = preset.addressingStyle
                                },
                                label = { Text(if (isZh) preset.labelZh else preset.labelEn) },
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = s3Endpoint,
                        onValueChange = { s3Endpoint = it },
                        label = { Text(if (isZh) "HTTPS Endpoint URL" else "HTTPS Endpoint URL") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = s3Bucket,
                            onValueChange = { s3Bucket = it },
                            label = { Text("Bucket") },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.weight(1f),
                        )
                        OutlinedTextField(
                            value = s3Region,
                            onValueChange = { s3Region = it },
                            label = { Text("Region") },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.weight(1f),
                        )
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = s3Prefix,
                            onValueChange = { s3Prefix = it },
                            label = { Text(if (isZh) "路径前缀" else "Prefix") },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.weight(1f),
                        )
                        FilterChip(
                            selected = s3Style == S3AddressingStyle.VIRTUAL_HOST,
                            onClick = {
                                s3Style = if (s3Style == S3AddressingStyle.PATH) S3AddressingStyle.VIRTUAL_HOST else S3AddressingStyle.PATH
                            },
                            label = { Text(if (s3Style == S3AddressingStyle.PATH) "Path Style" else "Virtual Host") },
                        )
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                    OutlinedTextField(
                        value = s3AccessKey,
                        onValueChange = { s3AccessKey = it },
                        label = { Text("Access Key ID") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    OutlinedTextField(
                        value = s3SecretKey,
                        onValueChange = { s3SecretKey = it },
                        label = {
                            Text(
                                if (state.s3Config.hasSecretAccessKey) {
                                    if (isZh) "Secret Access Key（已加密保存，留空不变）" else "Secret Access Key (Encrypted; leave blank to keep)"
                                } else {
                                    "Secret Access Key"
                                },
                            )
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = {
                                viewModel.saveS3Config(
                                    endpointUrl = s3Endpoint,
                                    region = s3Region,
                                    bucket = s3Bucket,
                                    prefix = s3Prefix,
                                    addressingStyle = s3Style,
                                    accessKeyId = s3AccessKey,
                                    secretAccessKeyInput = s3SecretKey.takeIf { it.isNotBlank() },
                                )
                                s3SecretKey = ""
                            },
                            enabled = !state.isDemoMode && !state.syncAndOAuthLockedByKeystore,
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                        ) {
                            Text(if (isZh) "保存 S3 配置" else "Save S3 Config")
                        }
                        Button(
                            onClick = { viewModel.syncS3Now() },
                            enabled = !state.isDemoMode && !state.isSyncing && state.s3Config.endpointUrl.isNotBlank() && state.s3Config.hasSecretAccessKey,
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(GildstepIcons.CloudUpload, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "立即 S3 同步" else "Sync S3 Now")
                        }
                    }
                }
            }

            // v1.4 Locked Snapshot Overwrite Mode & Cloud-Drive File Sync (Google Drive / OneDrive / iCloud Drive / Dropbox)
            item {
                val activePreset = state.selectedCloudDrivePreset
                val linkedUri = state.safFileUri ?: state.safTreeUri
                SectionCard(
                    title = if (isZh) "云盘文件覆盖同步 (Google Drive / OneDrive / iCloud)" else "Cloud-Drive Overwrite Sync (Google Drive / OneDrive / iCloud)",
                    subtitle = if (isZh) {
                        "已锁定快照覆盖模式 (${state.syncMode})：通过系统 SAF 选择同一端到端加密文件 ${OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME}，与电脑端零配置互传；券商 API 账户独立分区永不覆盖。"
                    } else {
                        "Locked Overwrite Mode (${state.syncMode}): syncs E2E-encrypted ${OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME} via Android SAF with Desktop; Broker API accounts remain isolated and never overwritten."
                    },
                    borderColor = colors.accentBorder,
                ) {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        CloudDriveSyncPreset.entries.forEach { preset ->
                            FilterChip(
                                selected = activePreset == preset,
                                onClick = { viewModel.selectCloudDrivePreset(preset) },
                                label = { Text(if (isZh) preset.labelZh else preset.labelEn) },
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = if (isZh) activePreset.desktopPathHintZh else activePreset.desktopPathHintEn,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Spacer(modifier = Modifier.height(8.dp))

                    // Broker API Isolated Partition Indicator
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier.fillMaxWidth().testTag("card_sync_broker_isolation"),
                    ) {
                        Row(
                            modifier = Modifier.padding(10.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(GildstepIcons.Shield, null, tint = colors.accent, modifier = Modifier.size(18.dp))
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = if (isZh) {
                                        "券商 API 独立分区保护：${state.protectedBrokerAccounts.size} 个账户（Schwab / IBKR）"
                                    } else {
                                        "Broker API Isolated Partition: ${state.protectedBrokerAccounts.size} protected account(s)"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = if (state.protectedBrokerAccounts.isEmpty()) {
                                        if (isZh) "当前无直连券商 API 账户；未来接入后将自动隔离，覆盖同步不会改动其持仓与成交。" else "No connected Broker API accounts yet; once connected they stay isolated from snapshot overwrite."
                                    } else {
                                        val names = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else state.protectedBrokerAccounts.joinToString(", ")
                                        if (isZh) "已锁定保护：$names" else "Protected: $names"
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkMuted,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))
                    if (!linkedUri.isNullOrBlank()) {
                        Text(
                            text = if (isZh) {
                                val modeTag = if (!state.safFileUri.isNullOrBlank()) "文件" else "目录"
                                "已绑定云盘$modeTag：${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else linkedUri}"
                            } else {
                                val modeTag = if (!state.safFileUri.isNullOrBlank()) "File" else "Folder"
                                "Linked $modeTag: ${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else linkedUri}"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusOk,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                    }

                    // SAF Binding Buttons: Folder Tree, Existing .gsenc File, or Create New .gsenc File
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                safFolderPicker.launch(null)
                            },
                            enabled = !state.isDemoMode,
                            modifier = Modifier.weight(1f).heightIn(min = 44.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp),
                        ) {
                            Icon(GildstepIcons.FolderOpen, null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "选目录" else "Folder", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                safFilePicker.launch(arrayOf("*/*"))
                            },
                            enabled = !state.isDemoMode,
                            modifier = Modifier.weight(1f).heightIn(min = 44.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp),
                        ) {
                            Icon(GildstepIcons.Sync, null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "选 .gsenc" else "Pick File", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = {
                                onBeforeExternalActivity()
                                safCreateSnapshotPicker.launch(OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME)
                            },
                            enabled = !state.isDemoMode,
                            modifier = Modifier.weight(1f).heightIn(min = 44.dp),
                            contentPadding = PaddingValues(horizontal = 8.dp),
                        ) {
                            Icon(GildstepIcons.Add, null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "新建文件" else "New File", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = cloudOverwritePassphrase,
                        onValueChange = { cloudOverwritePassphrase = it },
                        label = {
                            Text(
                                if (isZh) "端到端加密同步口令（8位及以上，仅内存使用）" else "E2E Sync Passphrase (8+ chars, in-memory only)",
                            )
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth().testTag("input_cloud_overwrite_passphrase"),
                    )

                    Spacer(modifier = Modifier.height(10.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { viewModel.prepareCloudOverwritePush(cloudOverwritePassphrase) },
                            enabled = !state.isDemoMode && !state.isSyncing && !linkedUri.isNullOrBlank() && cloudOverwritePassphrase.length >= 8,
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("btn_cloud_overwrite_push"),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(GildstepIcons.CloudUpload, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "推送覆盖云端" else "Push Overwrite", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(
                            onClick = { viewModel.prepareCloudOverwritePull(cloudOverwritePassphrase) },
                            enabled = !state.isDemoMode && !state.isSyncing && !linkedUri.isNullOrBlank() && cloudOverwritePassphrase.isNotEmpty(),
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("btn_cloud_overwrite_pull"),
                            border = BorderStroke(1.dp, colors.accentBorder),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                        ) {
                            Icon(GildstepIcons.Download, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "拉取覆盖本机" else "Pull Overwrite", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }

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
                            Icon(GildstepIcons.Lock, null, tint = colors.statusWarn)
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
                                Icon(GildstepIcons.CheckCircle, null, modifier = Modifier.size(18.dp))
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
                                Icon(GildstepIcons.WarningAmber, null, tint = colors.statusWarn)
                                Text(
                                    text = stringResource(R.string.sync_conflicts_title, state.openConflicts.size),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                            }
                            Icon(GildstepIcons.ChevronRight, null, tint = colors.inkPrimary)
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
                            Icon(GildstepIcons.QrCodeScanner, null, modifier = Modifier.size(18.dp))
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
                                Icon(GildstepIcons.Sync, null, modifier = Modifier.size(18.dp))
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
                                            Icon(GildstepIcons.Sync, null, modifier = Modifier.size(16.dp))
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
                            imageVector = if (moreOptionsExpanded) GildstepIcons.ExpandLess else GildstepIcons.ExpandMore,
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
                        Icon(GildstepIcons.Lock, null)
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
                            Icon(GildstepIcons.Backup, null, modifier = Modifier.size(18.dp))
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
                            Icon(GildstepIcons.Restore, null, modifier = Modifier.size(18.dp))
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

    // Mandatory Overwrite Sync Confirmation Modal (`overwrite_snapshot`)
    state.pendingOverwritePreview?.takeIf { !isAppLocked }?.let { preview ->
        val isPush = preview.direction == SyncOverwriteDirection.PUSH_OVERWRITE_REMOTE
        AlertDialog(
            onDismissRequest = { viewModel.cancelPendingOverwrite() },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (isPush) {
                        if (isZh) "确认推送覆盖云端快照" else "Confirm Push Overwrite Remote"
                    } else {
                        if (isZh) "确认拉取覆盖本机非券商账本" else "Confirm Pull Overwrite Local"
                    },
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (isZh) preview.warningZh else preview.warningEn,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusWarn,
                    )
                    HorizontalDivider(color = colors.border)
                    Text(
                        text = if (isZh) "目标位置：${preview.targetLabel}" else "Target: ${preview.targetLabel}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Text(
                        text = if (isZh) {
                            "本机非券商账本：${preview.localNonBrokerAccountCount} 账户 / ${preview.localNonBrokerEventCount} 记录"
                        } else {
                            "Local non-broker: ${preview.localNonBrokerAccountCount} accounts / ${preview.localNonBrokerEventCount} events"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = if (preview.remoteNonBrokerAccountCount != null && preview.remoteNonBrokerEventCount != null) {
                            if (isZh) {
                                "云端快照内容：${preview.remoteNonBrokerAccountCount} 账户 / ${preview.remoteNonBrokerEventCount} 记录 (${preview.remoteTimestampUtc.orEmpty().take(19)})"
                            } else {
                                "Remote snapshot: ${preview.remoteNonBrokerAccountCount} accounts / ${preview.remoteNonBrokerEventCount} events (${preview.remoteTimestampUtc.orEmpty().take(19)})"
                            }
                        } else {
                            if (isZh) "云端快照内容：尚未创建或使用不同口令" else "Remote snapshot: none yet or different passphrase"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    Text(
                        text = if (isZh) {
                            "受保护券商 API 账户（永不覆盖）：${preview.protectedBrokerAccountCount} 个"
                        } else {
                            "Protected Broker API accounts (never overwritten): ${preview.protectedBrokerAccountCount}"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusOk,
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        cloudOverwritePassphrase = ""
                        viewModel.confirmAndExecutePendingOverwrite()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("btn_confirm_overwrite_sync"),
                ) {
                    Text(if (isPush) (if (isZh) "确认覆盖云端" else "Confirm Push") else (if (isZh) "确认备份并覆盖本机" else "Backup & Overwrite Local"))
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.cancelPendingOverwrite() }) {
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
    raw.startsWith("OVERWRITE_PUSH_OK:") -> if (isZh) "已端到端加密推送覆盖云端快照（券商 API 账户已独立保护）。" else "Encrypted snapshot pushed to cloud drive (Broker API accounts isolated)."
    raw.startsWith("OVERWRITE_PULL_OK:") -> if (isZh) "已自动备份本机并从云端覆盖非券商账本（券商 API 账户完整保留）。" else "Local backup saved & non-broker ledger overwritten from cloud (Broker API accounts preserved)."
    raw == "SAF_FOLDER_SAVED" -> if (isZh) "已绑定云盘同步目录。" else "Cloud drive sync folder linked."
    raw == "SAF_FILE_SAVED" -> if (isZh) "已绑定云盘同步文件 (gildstep-sync-snapshot.gsenc)。" else "Cloud sync snapshot file linked."
    raw == "SAF_FOLDER_NOT_CONFIGURED" -> if (isZh) "请先选择云盘同步目录或 .gsenc 快照文件。" else "Select a cloud sync folder or .gsenc file first."
    raw == "REMOTE_SNAPSHOT_NOT_FOUND" -> if (isZh) "所选目录中未找到 gildstep-sync-snapshot.gsenc 快照文件。" else "gildstep-sync-snapshot.gsenc not found in selected location."
    raw == "OVERWRITE_DECRYPT_FAILED" -> if (isZh) "无法解密云端快照，请核对同步口令与文件完整性。" else "Could not decrypt remote snapshot. Check passphrase and file."
    raw == "OVERWRITE_PREVIEW_FAILED" || raw == "OVERWRITE_SYNC_FAILED" -> if (isZh) "覆盖同步未完成，请检查存储权限后重试。" else "Overwrite sync failed. Verify storage access and retry."
    raw == "DEMO_MODE_SYNC_BLOCKED" -> if (isZh) "演示沙盒模式下已禁止所有同步操作。" else "All sync operations are blocked in Demo Sandbox Mode."
    raw.startsWith("SYNC_OK:") -> if (isZh) "同步完成。" else "Sync completed."
    else -> if (isZh) "同步未完成，请稍后重试。" else "Sync did not finish. Please try again."
}
