package io.github.suirinx.gildstep.ui.screens

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.net.toUri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import io.github.suirinx.gildstep.BuildConfig
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.update.ReleaseInfo
import io.github.suirinx.gildstep.update.ReleaseUpdates
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow

internal enum class Stage { IDLE, CHECKING, CHECK_FAILED, RESULT, DOWNLOADING, FAILED, READY, VERIFYING, PERMISSION, NO_INSTALLER }

@Suppress("DEPRECATION")
private fun checkPackage(context: Context, file: File, release: ReleaseInfo) {
    ReleaseUpdates.verify(file, requireNotNull(release.apk))
    val pm = context.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val candidate = requireNotNull(pm.getPackageArchiveInfo(file.path, flags))
    val current = pm.getPackageInfo(context.packageName, flags)
    check(candidate.packageName == context.packageName && candidate.versionName == release.version)
    if (Build.VERSION.SDK_INT >= 28) {
        check(candidate.longVersionCode > current.longVersionCode)
        val signers = candidate.signingInfo?.apkContentsSigners.orEmpty().toSet()
        check(signers.isNotEmpty() && signers == current.signingInfo?.apkContentsSigners.orEmpty().toSet())
    } else {
        check(candidate.versionCode > current.versionCode)
        val signers = candidate.signatures.orEmpty().toSet()
        check(signers.isNotEmpty() && signers == current.signatures.orEmpty().toSet())
    }
}

internal class ReleaseViewModel : ViewModel() {
    var stage by mutableStateOf(Stage.IDLE)
    var info by mutableStateOf<ReleaseInfo?>(null)
    val progress = MutableStateFlow(0)
    var verifiedDigest by mutableStateOf<String?>(null)
    private var task: Job? = null

    fun check(onCheckedSuccess: (String) -> Unit = {}) {
        runStep(Stage.CHECKING, Stage.CHECK_FAILED) {
            val result = withContext(Dispatchers.IO) { ReleaseUpdates.checkLatest() }
            info = result
            onCheckedSuccess(Instant.now().toString())
            Stage.RESULT
        }
    }

    fun runStep(next: Stage, failure: Stage, action: suspend () -> Stage) {
        if (task?.isActive == true) return
        stage = next
        task = viewModelScope.launch {
            stage = try {
                action()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (failure == Stage.FAILED) verifiedDigest = null
                failure
            }
        }
    }

}

private const val RELEASES_PAGE_URL = "https://github.com/suirinx/gildstep/releases"
private val UPDATE_CHECK_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")

@Composable
internal fun SoftwareUpdateCard(
    isZh: Boolean,
    lastCheckedAtUtc: String? = null,
    onCheckedSuccess: (String) -> Unit = {},
    model: ReleaseViewModel = viewModel(),
) {
    val zh = isZh
    val stage = model.stage
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val context = LocalContext.current
    val onScreen = remember { java.util.concurrent.atomic.AtomicBoolean(true) }
    DisposableEffect(Unit) { onDispose { onScreen.set(false) } }
    val release = model.info
    val percent by model.progress.collectAsState()
    val busy = stage in setOf(Stage.CHECKING, Stage.DOWNLOADING, Stage.VERIFYING)
    val ready = stage in setOf(Stage.READY, Stage.PERMISSION, Stage.NO_INSTALLER) ||
        (stage in setOf(Stage.RESULT, Stage.CHECK_FAILED) && release?.apk?.let {
            model.verifiedDigest == it.digest
        } == true)
    val colors = GildstepThemeTokens.colors
    val status = when (stage) {
        Stage.IDLE -> if (zh) "检查是否有新版本。下载和安装都需要你确认。" else "Check for a new release. You decide when to download and install."
        Stage.CHECKING -> if (zh) "正在检查更新…" else "Checking for updates…"
        Stage.CHECK_FAILED -> if (zh) "暂时无法检查更新，请稍后再试。" else "Can’t check for updates right now. Try again later."
        Stage.DOWNLOADING -> if (zh) "正在下载 $percent%" else "Downloading $percent%"
        Stage.VERIFYING -> if (zh) "正在核对安装包…" else "Checking the package…"
        Stage.PERMISSION -> if (zh) "允许从此应用安装后，返回这里再点一次安装。" else "Allow installs from this app. Return here and tap Install again."
        Stage.NO_INSTALLER -> if (zh) "未能打开系统安装界面，请检查设备设置。" else "Couldn’t open the installer. Check your device settings."
        Stage.READY -> if (zh) "安装包已校验。安装前，建议先备份账本。" else "Package verified. We recommend backing up your ledger before installing."
        Stage.FAILED -> if (zh) "下载或校验未完成，未安装更新。请重新下载。" else "Download or verification failed. Nothing was installed. Try downloading again."
        Stage.RESULT -> when {
            release?.newer != true -> if (zh) "暂无更新。" else "No updates available."
            release.apk == null -> if (zh) "新版本尚未提供适合当前应用的安装包。" else "This release has no compatible package for your edition yet."
            else -> if (zh) "有新版本可用。" else "An update is available."
        }
    }
    SectionCard(title = if (zh) "软件更新" else "Software updates") {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            val edition = if (BuildConfig.LAB_BUILD) "Gildstep Lab" else "Gildstep"
            Text("$edition  v" + BuildConfig.VERSION_NAME, color = colors.inkPrimary, style = MaterialTheme.typography.titleSmall)
            val lastCheckedLabel = lastCheckedAtUtc?.let { iso ->
                runCatching {
                    Instant.parse(iso).atZone(ZoneId.systemDefault()).format(UPDATE_CHECK_FMT)
                }.getOrNull()
            }
            Text(
                text = if (lastCheckedLabel != null) {
                    if (zh) "上次检查：$lastCheckedLabel" else "Last checked: $lastCheckedLabel"
                } else {
                    if (zh) "上次检查：暂无记录" else "Last checked: Never"
                },
                color = colors.inkMuted,
                style = MaterialTheme.typography.labelSmall,
                modifier = Modifier.testTag("text_software_update_last_checked"),
            )
            Text(status, color = colors.inkMuted, style = MaterialTheme.typography.bodyMedium)
            if (release?.newer == true) {
                Text("v" + release.version, color = colors.accent, style = MaterialTheme.typography.titleSmall)
                if (release.notes.isNotBlank()) Text(release.notes, color = colors.inkPrimary, style = MaterialTheme.typography.bodyMedium)
            }
            if (stage == Stage.DOWNLOADING) LinearProgressIndicator(progress = { percent / 100f }, modifier = Modifier.fillMaxWidth())
            if (release?.apk != null && !busy) {
                val asset = release.apk
                val file = File(context.cacheDir, "updates/" + asset.digest + ".apk")
                Button(
                    onClick = {
                        if (ready) {
                            model.runStep(Stage.VERIFYING, Stage.FAILED) {
                                withContext(Dispatchers.IO) { checkPackage(context, file, release) }
                                if (!onScreen.get() || lifecycle.currentState != Lifecycle.State.RESUMED) return@runStep Stage.READY
                                try {
                                    if (!context.packageManager.canRequestPackageInstalls()) {
                                        context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, ("package:" + context.packageName).toUri()))
                                        Stage.PERMISSION
                                    } else {
                                        val uri = FileProvider.getUriForFile(context, context.packageName + ".updates", file)
                                        context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                                        Stage.READY
                                    }
                                } catch (_: Exception) { Stage.NO_INSTALLER }
                            }
                        } else {
                            model.progress.value = 0
                            model.runStep(Stage.DOWNLOADING, Stage.FAILED) {
                                withContext(Dispatchers.IO) {
                                    ReleaseUpdates.download(asset, file) { model.progress.value = it }
                                    checkPackage(context, file, release)
                                }
                                model.verifiedDigest = asset.digest
                                Stage.READY
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) {
                    val mb = (asset.size + 999999) / 1000000
                    Text(if (ready) { if (zh) "安装更新" else "Install update" }
                        else if (zh) "下载并校验 · $mb MB" else "Download and verify · $mb MB")
                }
            }
            OutlinedButton(
                onClick = { model.check(onCheckedSuccess) },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("check-software-update"),
            ) { Text(if (zh) "检查更新" else "Check for updates") }
            TextButton(
                onClick = {
                    runCatching {
                        context.startActivity(Intent(Intent.ACTION_VIEW, RELEASES_PAGE_URL.toUri()))
                    }
                },
                modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).testTag("btn-open-releases-page"),
            ) { Text(if (zh) "前往 GitHub 发布页" else "Open Releases Page", color = colors.accent) }
        }
    }
}
