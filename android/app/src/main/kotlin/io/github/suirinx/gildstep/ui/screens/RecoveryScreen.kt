package io.github.suirinx.gildstep.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Restore
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.data.database.CorruptionRecoveryGuard
import io.github.suirinx.gildstep.data.database.VaultBootState
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedRecoveryReason
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Strict Fail-Closed Read-Only Recovery Screen (Spec §4.2 & Review Focus #1):
 * - Preserves original DB, `-wal`, `-shm`, and any unrecognized ledger traces untouched
 * - Provides Export Diagnostic Copy, Restore from Backup, and 2-step checkbox-confirmed Archive & Start Fresh
 * - NEVER silently wipes data or opens first-run onboarding automatically
 */
@Composable
fun RecoveryScreen(
    corruptedState: VaultBootState.CorruptedReadOnly,
    recoveryGuard: CorruptionRecoveryGuard,
    onRecoveredOrReset: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit = {},
    onRestoreStagingFile: (suspend (File) -> Unit)? = null,
    onRestoreGsbackup: (suspend (ByteArray, String) -> Unit)? = null,
    onBeforeExternalActivity: () -> Unit = {},
) {
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current

    var statusNotice by rememberSaveable { mutableStateOf<String?>(null) }
    var showArchiveConfirmDialog by rememberSaveable { mutableStateOf(false) }
    var confirmChecked by rememberSaveable { mutableStateOf(false) }
    var pendingGsbackupBytes by remember { mutableStateOf<ByteArray?>(null) }
    var gsbackupPassphrase by rememberSaveable { mutableStateOf("") }

    DisposableEffect(pendingGsbackupBytes != null) {
        onSensitiveScreenChanged(pendingGsbackupBytes != null)
        onDispose { onSensitiveScreenChanged(false) }
    }

    val restorePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val bytes = withContext(Dispatchers.IO) {
                    context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: error("Cannot read selected backup")
                }
                val magic = "GSBACKUP".toByteArray(Charsets.US_ASCII)
                if (bytes.size >= magic.size && bytes.copyOfRange(0, magic.size).contentEquals(magic)) {
                    pendingGsbackupBytes = bytes
                    gsbackupPassphrase = ""
                } else {
                    val tmp = File(context.cacheDir, "recovery-restore-${UUID.randomUUID()}.db")
                    try {
                        withContext(Dispatchers.IO) { tmp.writeBytes(bytes) }
                        if (onRestoreStagingFile != null) {
                            onRestoreStagingFile(tmp)
                        } else {
                            recoveryGuard.restoreFromVerifiedStagingFile(tmp)
                        }
                        onRecoveredOrReset()
                    } finally {
                        tmp.delete()
                    }
                }
            } catch (e: Exception) {
                statusNotice = e.message ?: if (isZh) "备份文件校验未通过" else "Backup file verification failed"
            }
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_recovery"),
        color = colors.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(52.dp)
                        .clip(CircleShape)
                        .background(colors.statusWarnSoft)
                        .border(1.dp, colors.statusWarn.copy(alpha = 0.5f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.WarningAmber,
                        contentDescription = null,
                        tint = colors.statusWarn,
                        modifier = Modifier.size(28.dp),
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.recovery_title),
                        style = MaterialTheme.typography.headlineSmall,
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = localizedRecoveryReason(corruptedState.reasonCode, isZh),
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.statusWarn,
                    )
                }
            }

            SectionCard(
                containerColor = colors.statusWarnSoft,
                borderColor = colors.statusWarn.copy(alpha = 0.45f),
            ) {
                Text(
                    text = stringResource(R.string.recovery_subtitle),
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkPrimary,
                )
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = stringResource(
                        R.string.recovery_detected_files,
                        corruptedState.detectedFiles.joinToString(", "),
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = if (isZh) {
                        "建议先导出原始诊断副本或从已有备份恢复；切勿强行覆盖原始数据。"
                    } else {
                        "Export a diagnostic copy or restore from a verified backup first; original files remain untouched."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            }

            Button(
                onClick = {
                    scope.launch {
                        runCatching {
                            val exportDir = File(context.filesDir, "diagnostics/export-${System.currentTimeMillis()}")
                            val files = recoveryGuard.exportDiagnosticCopy(exportDir)
                            if (isZh) {
                                "已导出 ${files.size} 份只读诊断文件至 ${exportDir.name}"
                            } else {
                                "Exported ${files.size} diagnostic file(s) to ${exportDir.name}"
                            }
                        }.onSuccess { msg -> statusNotice = msg }
                            .onFailure { err -> statusNotice = err.message }
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .testTag("btn_recovery_export"),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.accent,
                    contentColor = colors.onAccent,
                ),
            ) {
                Icon(Icons.Rounded.Download, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(text = stringResource(R.string.recovery_export_btn))
            }

            OutlinedButton(
                onClick = {
                    onBeforeExternalActivity()
                    restorePicker.launch(arrayOf("*/*"))
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .testTag("btn_recovery_restore"),
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, colors.accentBorder),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
            ) {
                Icon(Icons.Rounded.Restore, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(text = stringResource(R.string.recovery_restore_btn))
            }

            OutlinedButton(
                onClick = {
                    confirmChecked = false
                    showArchiveConfirmDialog = true
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .testTag("btn_recovery_archive_reset"),
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.6f)),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.statusDanger),
            ) {
                Icon(Icons.Rounded.Archive, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(text = stringResource(R.string.recovery_archive_reset_btn))
            }

            statusNotice?.let { notice ->
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.elevated,
                    border = BorderStroke(1.dp, colors.border),
                ) {
                    Text(
                        text = notice,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkPrimary,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }
        }
    }

    if (showArchiveConfirmDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showArchiveConfirmDialog = false },
            containerColor = colors.card,
            title = { Text(stringResource(R.string.recovery_confirm_title), color = colors.inkPrimary) },
            text = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Checkbox(
                        checked = confirmChecked,
                        onCheckedChange = { confirmChecked = it },
                    )
                    Text(
                        text = stringResource(R.string.recovery_confirm_checkbox),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showArchiveConfirmDialog = false
                        scope.launch {
                            recoveryGuard.archiveCorruptedAndStartFresh()
                            onRecoveredOrReset()
                        }
                    },
                    enabled = confirmChecked,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.statusDanger,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Text(stringResource(R.string.action_confirm))
                }
            },
            dismissButton = {
                TextButton(onClick = { showArchiveConfirmDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    pendingGsbackupBytes?.takeIf { !isAppLocked }?.let { archiveBytes ->
        AlertDialog(
            onDismissRequest = { pendingGsbackupBytes = null },
            containerColor = colors.card,
            title = { Text(if (isZh) "解密便携加密备份 (.gsbackup)" else "Decrypt Portable Backup (.gsbackup)", color = colors.inkPrimary) },
            text = {
                OutlinedTextField(
                    value = gsbackupPassphrase,
                    onValueChange = { gsbackupPassphrase = it },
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
                        val pwd = gsbackupPassphrase
                        pendingGsbackupBytes = null
                        gsbackupPassphrase = ""
                        scope.launch {
                            runCatching {
                                withContext(Dispatchers.Default) {
                                    if (onRestoreGsbackup != null) {
                                        onRestoreGsbackup(archiveBytes, pwd)
                                    } else {
                                        recoveryGuard.restoreFromGsbackupBytes(archiveBytes, pwd)
                                    }
                                }
                            }.onSuccess { onRecoveredOrReset() }
                                .onFailure { err ->
                                    statusNotice = err.message ?: if (isZh) "解密或校验失败" else "Decryption or verification failed"
                                }
                        }
                    },
                    enabled = gsbackupPassphrase.isNotEmpty(),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "解密并恢复" else "Decrypt & Restore")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingGsbackupBytes = null }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}
