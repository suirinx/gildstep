package io.github.suirinx.gildstep.ui.screens.market

import android.content.Intent
import android.net.Uri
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.OpenInNew
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.market.InstitutionStyle
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

private enum class DisclosureDirTab {
    INST_13F,
    FORM_4,
    PTR,
}

/**
 * Batch 4: **`持仓与交易披露` (22 Flagship 13F + Custom CIK / Form 4 Executives / Compliant PTR Importer)** Screen.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DisclosuresDirectoryScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val context = LocalContext.current

    var activeTab by rememberSaveable { mutableStateOf(DisclosureDirTab.INST_13F) }
    var selectedStyle by rememberSaveable { mutableStateOf<String?>(null) } // null = All
    var showAddCikDialog by rememberSaveable { mutableStateOf(false) }
    var customCik by rememberSaveable { mutableStateOf("") }
    var customName by rememberSaveable { mutableStateOf("") }
    var showImportPtrDialog by rememberSaveable { mutableStateOf(false) }
    var ptrImportText by rememberSaveable { mutableStateOf("") }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_disclosures_directory"),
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
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = stringResource(R.string.action_back), tint = colors.inkPrimary)
                    }
                },
                title = { Text(if (isZh) "公开持仓与交易披露" else "Public Disclosures") },
                actions = {
                    if (activeTab == DisclosureDirTab.INST_13F) {
                        IconButton(onClick = { showAddCikDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "添加自定义 CIK" else "Add CIK", tint = colors.accent)
                        }
                    } else if (activeTab == DisclosureDirTab.PTR) {
                        IconButton(onClick = { showImportPtrDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.UploadFile, contentDescription = if (isZh) "导入 PTR" else "Import PTR", tint = colors.accent)
                        }
                    }
                },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                SegmentedPillBar(
                    items = DisclosureDirTab.entries,
                    selectedItem = activeTab,
                    onSelect = { activeTab = it },
                    labelProvider = { t ->
                        when (t) {
                            DisclosureDirTab.INST_13F -> if (isZh) "机构持仓 13F" else "13F Filers"
                            DisclosureDirTab.FORM_4 -> if (isZh) "高管 Form 4" else "Form 4"
                            DisclosureDirTab.PTR -> if (isZh) "议员 PTR" else "PTR"
                        }
                    },
                )
            }

            when (activeTab) {
                DisclosureDirTab.INST_13F -> {
                    item {
                        val styles: List<String?> = listOf(null) + InstitutionStyle.entries.map { it.key }
                        SegmentedPillBar(
                            items = styles,
                            selectedItem = selectedStyle,
                            onSelect = { selectedStyle = it },
                            labelProvider = { key ->
                                if (key == null) {
                                    if (isZh) "全部 (${state.institutions13F.size})" else "All (${state.institutions13F.size})"
                                } else {
                                    val st = InstitutionStyle.entries.first { it.key == key }
                                    if (isZh) st.labelZh else st.labelEn
                                }
                            },
                        )
                    }
                    if (state.isLoading13FDetail) {
                        item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent) }
                    }
                    val filteredInsts = state.institutions13F.filter { selectedStyle == null || it.style == selectedStyle }
                    items(filteredInsts, key = { it.cik }) { inst ->
                        val subscribed = inst.cik in state.disclosureSubscriptions
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { viewModel.inspect13FInstitution(inst) },
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (isZh) "${inst.nameZh} · ${inst.managerZh}" else "${inst.nameEn} · ${inst.managerEn}",
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = "CIK ${inst.cik} · ${if (isZh) inst.bioZh else inst.bioEn}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkMuted,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                IconButton(onClick = { viewModel.toggleDisclosureSubscription(inst.cik) }, modifier = Modifier.size(44.dp)) {
                                    Icon(
                                        imageVector = if (subscribed) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                        contentDescription = if (isZh) "订阅更新提醒" else "Subscribe",
                                        tint = if (subscribed) colors.accent else colors.inkMuted,
                                    )
                                }
                            }
                        }
                    }
                }

                DisclosureDirTab.FORM_4 -> {
                    items(state.form4Directory, key = { it.personId }) { exec ->
                        val subscribed = exec.personId in state.disclosureSubscriptions
                        val actionLabel = when (exec.latestActionCode.uppercase()) {
                            "P" -> if (isZh) "买入 (P)" else "Buy (P)"
                            "S" -> if (isZh) "卖出 (S)" else "Sale (S)"
                            "A" -> if (isZh) "授予 (A)" else "Grant (A)"
                            "M" -> if (isZh) "行权 (M)" else "Exercise (M)"
                            else -> exec.latestActionCode
                        }
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "${exec.personName} · ${exec.companySymbol}",
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                        )
                                        Text(
                                            text = "${exec.companyName} · ${exec.roleTitle}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    StatusPill(text = actionLabel, color = colors.accent, backgroundColor = colors.accentSoft)
                                    IconButton(onClick = { viewModel.toggleDisclosureSubscription(exec.personId) }, modifier = Modifier.size(40.dp)) {
                                        Icon(
                                            imageVector = if (subscribed) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                            contentDescription = null,
                                            tint = if (subscribed) colors.accent else colors.inkMuted,
                                        )
                                    }
                                }
                                Text(
                                    text = "${exec.latestDateIso} · ${if (isZh) exec.summaryZh else exec.summaryEn}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                                Text(
                                    text = if (isZh) "查看 SEC EDGAR 原文 >" else "Open SEC EDGAR Filing >",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.accent,
                                    modifier = Modifier.clickable {
                                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(exec.secUrl))) }
                                    },
                                )
                            }
                        }
                    }
                }

                DisclosureDirTab.PTR -> {
                    item {
                        SectionCard(borderColor = colors.accentBorder) {
                            Text(
                                text = if (isZh) {
                                    "议员 PTR 披露严格遵循官方合规路径，展示原始美元区间并提供官方原文链接；可点击右上角导入您下载的官方 PTR JSON/CSV 披露文件。"
                                } else {
                                    "PTR disclosures show raw official dollar ranges and official filing links. Tap the upload button above to import your own PTR JSON/CSV."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                    val grouped = state.ptrTrades.groupBy { it.personName }
                    grouped.forEach { (person, trades) ->
                        item(key = "ptr_$person") {
                            val first = trades.first()
                            SectionCard(
                                title = "$person (${first.party} · ${first.chamber} ${first.districtOrState})",
                                subtitle = if (isZh) "共 ${trades.size} 笔披露记录" else "${trades.size} disclosed trade(s)",
                            ) {
                                trades.forEachIndexed { idx, t ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = "${t.ticker} · ${t.txType} · ${t.txDateIso}",
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = colors.inkPrimary,
                                            )
                                            Text(
                                                text = t.amountRangeRaw,
                                                style = GildstepType.tabularLabel,
                                                color = colors.accent,
                                            )
                                        }
                                        IconButton(
                                            onClick = {
                                                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(t.officialUrl))) }
                                            },
                                            modifier = Modifier.size(40.dp),
                                        ) {
                                            Icon(Icons.Rounded.OpenInNew, null, tint = colors.inkSecondary, modifier = Modifier.size(18.dp))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Live 13F-HR Quarterly Diff Modal (4 KPIs + Separate Share % vs Weight ppt!)
    val detail = state.selected13FDetail
    if (detail != null) {
        AlertDialog(
            onDismissRequest = { viewModel.clearSelected13FDetail() },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (isZh) detail.institution.nameZh else detail.institution.nameEn,
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (detail.dataQuality == DataQuality.UNAVAILABLE) {
                        Text(
                            text = if (isZh) detail.errorNoteZh.orEmpty() else detail.errorNoteEn.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    } else {
                        Text(
                            text = "${detail.latestReportPeriod ?: "—"} vs ${detail.priorReportPeriod ?: "—"} · " +
                                (if (isZh) "新建 ${detail.newCount} · 增持 ${detail.increasedCount} · 减持 ${detail.decreasedCount} · 清仓 ${detail.exitedCount}"
                                else "New ${detail.newCount} · Inc ${detail.increasedCount} · Dec ${detail.decreasedCount} · Exit ${detail.exitedCount}"),
                            style = GildstepType.tabularLabel,
                            color = colors.accent,
                        )
                        detail.largestAdd?.let { add ->
                            Text(
                                text = if (isZh) "最大加仓：${add.issuerName} (占比 ${formatPpt(add.weightDeltaBps)})"
                                else "Largest Add: ${add.issuerName} (${formatPpt(add.weightDeltaBps)})",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.pnlUp,
                            )
                        }
                        detail.largestCut?.let { cut ->
                            Text(
                                text = if (isZh) "最大减仓：${cut.issuerName} (占比 ${formatPpt(cut.weightDeltaBps)})"
                                else "Largest Cut: ${cut.issuerName} (${formatPpt(cut.weightDeltaBps)})",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.pnlDown,
                            )
                        }
                        HorizontalDivider(color = colors.border)
                        detail.holdings.take(8).forEach { h ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(h.issuerName, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    val shareTxt = h.shareChangePctX100?.let { String.format(Locale.US, "股数 %+.1f%%", it / 100.0) } ?: h.actionTag
                                    val wtTxt = h.weightDeltaBps?.let { "占比 ${formatPpt(it)}" }.orEmpty()
                                    Text("$shareTxt · $wtTxt", style = GildstepType.tabularLabel, color = colors.inkMuted)
                                }
                                Text(
                                    text = "${"%.2f".format(h.weightBps / 100.0)}%",
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                    color = colors.inkPrimary,
                                )
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(detail.institution.secBrowseUrl)))
                        }
                    },
                ) {
                    Text("SEC EDGAR", color = colors.accent)
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.clearSelected13FDetail() }) {
                    Text(stringResource(R.string.action_close), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showAddCikDialog) {
        AlertDialog(
            onDismissRequest = { showAddCikDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "添加自定义 13F 机构 (CIK)" else "Add Custom 13F Filer (CIK)", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = customCik,
                        onValueChange = { customCik = it },
                        label = { Text("SEC CIK (e.g. 0001067983)") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = customName,
                        onValueChange = { customName = it },
                        label = { Text(if (isZh) "机构名称" else "Institution Name") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.addCustom13FCik(customCik, customName)
                        customCik = ""
                        customName = ""
                        showAddCikDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) { Text(stringResource(R.string.action_save)) }
            },
            dismissButton = {
                TextButton(onClick = { showAddCikDialog = false }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }

    if (showImportPtrDialog) {
        AlertDialog(
            onDismissRequest = { showImportPtrDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "导入议员 PTR JSON / CSV" else "Import PTR JSON / CSV", color = colors.inkPrimary) },
            text = {
                OutlinedTextField(
                    value = ptrImportText,
                    onValueChange = { ptrImportText = it },
                    label = { Text(if (isZh) "粘贴 JSON 数组或 CSV 行" else "Paste JSON array or CSV lines") },
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp),
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.importPtrDisclosures(ptrImportText)
                        ptrImportText = ""
                        showImportPtrDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) { Text(if (isZh) "导入" else "Import") }
            },
            dismissButton = {
                TextButton(onClick = { showImportPtrDialog = false }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
}

private fun formatPpt(bps: Int?): String {
    if (bps == null) return "—"
    return String.format(Locale.US, "%+.2fppt", bps / 100.0)
}
