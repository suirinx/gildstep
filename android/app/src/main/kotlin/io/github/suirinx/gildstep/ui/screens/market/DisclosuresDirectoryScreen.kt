package io.github.suirinx.gildstep.ui.screens.market

import android.content.Intent
import androidx.core.net.toUri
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.market.Form4ExecutiveGroup
import io.github.suirinx.gildstep.market.HouseMemberPtrDirectoryItem
import io.github.suirinx.gildstep.market.InstitutionStyle
import io.github.suirinx.gildstep.market.PtrPoliticianTrade
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

private enum class DisclosureMainTab {
    INSTITUTIONAL_13F,
    INSIDER_FORM4,
    CONGRESS_PTR,
}

/**
 * Round 6 Batch 5: **`持仓披露` (机构季度持仓 13F / 高管持股变动 Form 4 / 议员交易申报 PTR)** Screen.
 *
 * - EXACT 22 live-verified active SEC 13F-HR institutions (`canonical_22_13f.json`) + custom CIK
 * - ALL 3 tabs are clickable to open FULL in-app scrollable detail bottom sheets:
 *   - 13F: full holdings list (NO 8-item cap!), filterable `全部 / 新建 / 增持 / 减持 / 清仓`, separate share % vs weight `个百分点`
 *   - Form 4: live SEC EDGAR Form 4 filing records + direct filing links
 *   - PTR: person-grouped trade details + strict JSON/CSV importer rejecting incomplete rows!
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DisclosuresDirectoryScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
    privacyMasked: Boolean = false,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val context = LocalContext.current

    var mainTab by rememberSaveable { mutableStateOf(DisclosureMainTab.INSTITUTIONAL_13F) }
    var styleFilter by rememberSaveable { mutableStateOf("all") }
    var query by rememberSaveable { mutableStateOf("") }
    var form4Query by rememberSaveable { mutableStateOf("") }
    var ptrQuery by rememberSaveable { mutableStateOf("") }
    var holdingActionFilter by rememberSaveable { mutableStateOf("ALL") }
    var showAddCikDialog by rememberSaveable { mutableStateOf(false) }
    var customCik by rememberSaveable { mutableStateOf("") }
    var customName by rememberSaveable { mutableStateOf("") }
    var showImportPtrDialog by rememberSaveable { mutableStateOf(false) }
    var ptrImportText by rememberSaveable { mutableStateOf("") }
    var ptrFeedback by rememberSaveable { mutableStateOf<String?>(null) }
    var selectedPtrPerson by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(mainTab) {
        if (mainTab == DisclosureMainTab.CONGRESS_PTR && state.housePtrDirectory.isEmpty() && !state.isLoadingHousePtrDirectory) {
            viewModel.loadHouseClerkPtrDirectory()
        }
    }

    val openUrl: (String) -> Unit = { url ->
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) }
    }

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
                title = { Text(if (isZh) "持仓披露" else "Public Disclosures") },
                actions = {
                    if (mainTab == DisclosureMainTab.INSTITUTIONAL_13F) {
                        IconButton(onClick = { showAddCikDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "添加机构 CIK" else "Add CIK", tint = colors.accent)
                        }
                    } else if (mainTab == DisclosureMainTab.CONGRESS_PTR) {
                        IconButton(onClick = { showImportPtrDialog = true }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.UploadFile, contentDescription = if (isZh) "导入议员申报" else "Import PTR", tint = colors.accent)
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
                    items = DisclosureMainTab.entries,
                    selectedItem = mainTab,
                    onSelect = { mainTab = it },
                    labelProvider = { tab ->
                        when (tab) {
                            DisclosureMainTab.INSTITUTIONAL_13F -> if (isZh) "机构持仓 (13F)" else "Institutions (13F)"
                            DisclosureMainTab.INSIDER_FORM4 -> if (isZh) "高管交易 (Form 4)" else "Insiders (Form 4)"
                            DisclosureMainTab.CONGRESS_PTR -> if (isZh) "议员申报 (PTR)" else "Congress (PTR)"
                        }
                    },
                )
            }

            if (state.isLoading13FDetail || state.isLoadingForm4Detail || state.isLoadingHousePtrDirectory) {
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent) }
            }

            when (mainTab) {
                DisclosureMainTab.INSTITUTIONAL_13F -> {
                    item {
                        OutlinedTextField(
                            value = query,
                            onValueChange = { query = it },
                            label = { Text(if (isZh) "搜索机构、基金经理或 CIK" else "Search institution, manager, or CIK") },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        SegmentedPillBar(
                            items = listOf("all") + InstitutionStyle.entries.map { it.key },
                            selectedItem = styleFilter,
                            onSelect = { styleFilter = it },
                            labelProvider = { key ->
                                when (key) {
                                    "all" -> if (isZh) "全部 (${state.institutions13F.size})" else "All (${state.institutions13F.size})"
                                    else -> InstitutionStyle.entries.firstOrNull { it.key == key }
                                        ?.let { if (isZh) it.labelZh else it.labelEn } ?: key
                                }
                            },
                        )
                    }

                    val needle = query.trim().lowercase()
                    val filtered = state.institutions13F.filter { inst ->
                        val styleOk = styleFilter == "all" || inst.style == styleFilter
                        val qOk = needle.isEmpty() ||
                            inst.nameZh.lowercase().contains(needle) ||
                            inst.nameEn.lowercase().contains(needle) ||
                            inst.managerZh.lowercase().contains(needle) ||
                            inst.managerEn.lowercase().contains(needle) ||
                            inst.cik.contains(needle)
                        styleOk && qOk
                    }

                    itemsIndexed(filtered, key = { idx, inst -> "${inst.cik}_$idx" }) { _, inst ->
                        val isSub = inst.cik in state.disclosureSubscriptions
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, if (isSub) colors.accentBorder else colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("inst_13f_card_${inst.cik}")
                                .clickable {
                                    holdingActionFilter = "ALL"
                                    viewModel.inspect13FInstitution(inst)
                                },
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text(
                                        text = if (isZh) inst.nameZh else inst.nameEn,
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = "${if (isZh) inst.managerZh else inst.managerEn} · CIK ${inst.cik}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                    Text(
                                        text = if (isZh) inst.bioZh else inst.bioEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                IconButton(
                                    onClick = { viewModel.toggleDisclosureSubscription(inst.cik) },
                                    modifier = Modifier.size(44.dp),
                                ) {
                                    Icon(
                                        imageVector = if (isSub) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                        contentDescription = if (isZh) "订阅更新" else "Subscribe",
                                        tint = if (isSub) colors.accent else colors.inkMuted,
                                    )
                                }
                            }
                        }
                    }
                }

                DisclosureMainTab.INSIDER_FORM4 -> {
                    item {
                        SectionCard {
                            Text(
                                text = if (isZh) {
                                    "覆盖 22+ 美股科技/消费/金融龙头高管与你持仓的美股公司；点击任意卡片实时解析 SEC Form 4 XML 交易后持股余额与买卖变动。"
                                } else {
                                    "22+ flagship US leaders plus your held US tickers; tap any card to parse live SEC Form 4 XML post-trade holdings & trades."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = form4Query,
                                onValueChange = { form4Query = it },
                                label = { Text(if (isZh) "搜索高管姓名、公司或代码 (如 NVDA / Cook)" else "Search executive, company, or ticker") },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                    val f4Needle = form4Query.trim().lowercase()
                    val filteredForm4 = state.form4Directory.filter { grp ->
                        f4Needle.isEmpty() ||
                            grp.personName.lowercase().contains(f4Needle) ||
                            grp.companySymbol.lowercase().contains(f4Needle) ||
                            grp.companyName.lowercase().contains(f4Needle) ||
                            grp.roleTitle.lowercase().contains(f4Needle)
                    }
                    itemsIndexed(filteredForm4, key = { idx, grp -> "${grp.personId}_$idx" }) { _, grp ->
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, if (grp.isHeldCompany) colors.accentBorder else colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("form4_card_${grp.personId}")
                                .clickable { viewModel.inspectForm4Executive(grp) },
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(
                                                text = grp.personName,
                                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            if (grp.isHeldCompany) {
                                                StatusPill(
                                                    text = if (isZh) "已持仓" else "Held",
                                                    color = colors.statusOk,
                                                    backgroundColor = colors.statusOkSoft,
                                                )
                                            }
                                        }
                                        Text(
                                            text = "${grp.companySymbol} · ${grp.companyName} · ${grp.roleTitle}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    StatusPill(
                                        text = if (isZh) "解析 XML" else "Parse XML",
                                        color = colors.accent,
                                        backgroundColor = colors.accentSoft,
                                    )
                                }
                                Text(
                                    text = if (isZh) grp.summaryZh else grp.summaryEn,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                        }
                    }
                }

                DisclosureMainTab.CONGRESS_PTR -> {
                    item {
                        SectionCard(
                            title = if (isZh) "美国国会议员 2026 公开交易申报 (House Clerk PTR)" else "US Congress 2026 PTR Disclosures (House Clerk)",
                            subtitle = if (isZh) {
                                "直连美国众议院 2026FD.zip 官方公开索引；电子 PDF 自动提取标的与原始金额区间，扫描件支持一键离线 ML Kit OCR 或导入 CSV/JSON。"
                            } else {
                                "Live 2026 House Clerk index; native electronic PDF parsing + 1-tap offline ML Kit OCR for scanned PDFs + CSV/JSON import."
                            },
                            trailing = {
                                IconButton(
                                    onClick = { viewModel.loadHouseClerkPtrDirectory() },
                                    enabled = !state.isLoadingHousePtrDirectory,
                                    modifier = Modifier.size(40.dp),
                                ) {
                                    Icon(Icons.Rounded.Refresh, contentDescription = if (isZh) "刷新众议院索引" else "Refresh House index", tint = colors.accent)
                                }
                            },
                        ) {
                            OutlinedTextField(
                                value = ptrQuery,
                                onValueChange = { ptrQuery = it },
                                label = { Text(if (isZh) "搜索议员姓名或州区 (如 Pelosi / Khanna / CA)" else "Search member or state (e.g. Pelosi / CA)") },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = { openUrl("https://disclosures-clerk.house.gov/FinancialDisclosure") },
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text(if (isZh) "众议院官网" else "House Clerk", maxLines = 1)
                                }
                                OutlinedButton(
                                    onClick = { openUrl("https://efdsearch.senate.gov/") },
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text(if (isZh) "参议院官网" else "Senate EFD", maxLines = 1)
                                }
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedButton(
                                onClick = { showImportPtrDialog = true },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Icon(Icons.Rounded.UploadFile, null, modifier = Modifier.size(16.dp))
                                Text(if (isZh) " 导入议员申报 (CSV / JSON)" else " Import PTR (CSV / JSON)")
                            }
                            ptrFeedback?.let { fb ->
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(text = fb, style = MaterialTheme.typography.labelSmall, color = colors.accent)
                            }
                        }
                    }

                    // Live searchable 2026 U.S. House Clerk PTR Directory
                    val pNeedle = ptrQuery.trim().lowercase()
                    val filteredHouse = state.housePtrDirectory.filter { m ->
                        pNeedle.isEmpty() ||
                            m.memberName.lowercase().contains(pNeedle) ||
                            m.stateDst.lowercase().contains(pNeedle)
                    }.take(60)

                    if (filteredHouse.isNotEmpty()) {
                        itemsIndexed(filteredHouse, key = { idx, m -> "${m.memberKey}_$idx" }) { _, member: HouseMemberPtrDirectoryItem ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = colors.card,
                                border = BorderStroke(1.dp, if (member.isFeatured) colors.accentBorder else colors.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("house_ptr_member_${member.memberKey}")
                                    .clickable { viewModel.inspectHouseMember(member) },
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(
                                                text = member.memberName,
                                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            if (member.isFeatured) {
                                                StatusPill(
                                                    text = if (isZh) "重点追踪" else "Featured",
                                                    color = colors.accent,
                                                    backgroundColor = colors.accentSoft,
                                                )
                                            }
                                        }
                                        Text(
                                            text = "House ${member.stateDst} · ${if (isZh) "最新申报" else "Latest"} ${member.latestFilingDateIso}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    StatusPill(
                                        text = if (isZh) "${member.filingCount} 份 · 查看" else "${member.filingCount} · View",
                                        color = colors.accent,
                                        backgroundColor = colors.accentSoft,
                                    )
                                }
                            }
                        }
                    }

                    val byPerson = state.ptrTrades.groupBy { it.personName }
                    if (byPerson.isEmpty() && filteredHouse.isEmpty() && !state.isLoadingHousePtrDirectory) {
                        item {
                            SectionCard {
                                Text(
                                    text = if (isZh) {
                                        "暂未加载到 2026 众议院 PTR 实时目录，可点击右上角刷新或使用上方按钮导入官方 CSV/JSON。"
                                    } else {
                                        "No live 2026 House PTR filings loaded yet. Tap refresh or import official CSV/JSON above."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    } else if (byPerson.isNotEmpty()) {
                        itemsIndexed(byPerson.entries.toList(), key = { idx, e -> "imported-${e.key}-$idx" }) { _, (person, trades) ->
                            val first = trades.first()
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = colors.card,
                                border = BorderStroke(1.dp, colors.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { selectedPtrPerson = person },
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = "$person (${first.party} · ${first.chamber} ${first.districtOrState})",
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                            modifier = Modifier.weight(1f),
                                        )
                                        StatusPill(
                                            text = if (isZh) "${trades.size} 笔 · 已解析" else "${trades.size} · Parsed",
                                            color = colors.statusOk,
                                            backgroundColor = colors.statusOkSoft,
                                        )
                                    }
                                    Text(
                                        text = if (privacyMasked) {
                                            "${first.txDateIso} · ${first.ticker} · ${first.txType} · ****"
                                        } else {
                                            "${first.txDateIso} · ${first.ticker} · ${first.txType} · ${first.amountRangeRaw}"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkSecondary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // FULL 13F Quarterly Detail Bottom Sheet (NO 8-item cap, filterable by action, separate share % vs weight 个百分点!)
    state.selected13FDetail?.takeIf { !isAppLocked }?.let { detail ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { viewModel.clearSelected13FDetail() },
            sheetState = sheetState,
            containerColor = colors.card,
        ) {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 620.dp),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item {
                    Text(
                        text = if (isZh) detail.institution.nameZh else detail.institution.nameEn,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = colors.inkPrimary,
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = if (isZh) {
                            "报告期 ${detail.latestReportPeriod ?: "—"} · 披露日 ${detail.latestFilingDate ?: "—"} · 对比上期 ${detail.priorReportPeriod ?: "无法比较"}"
                        } else {
                            "Period ${detail.latestReportPeriod ?: "—"} · Filed ${detail.latestFilingDate ?: "—"} · Prior ${detail.priorReportPeriod ?: "N/A"}"
                        },
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }

                if (detail.dataQuality == DataQuality.UNAVAILABLE) {
                    item {
                        Text(
                            text = if (isZh) detail.errorNoteZh.orEmpty() else detail.errorNoteEn.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    }
                } else {
                    if (!detail.comparisonAvailable) {
                        item {
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = colors.statusWarnSoft,
                                border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.45f)),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = if (isZh) detail.errorNoteZh.orEmpty() else detail.errorNoteEn.orEmpty(),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.statusWarn,
                                    modifier = Modifier.padding(10.dp),
                                )
                            }
                        }
                    } else {
                        item {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                KpiTiny(if (isZh) "新建" else "New", "${detail.newCount}", colors.accent, Modifier.weight(1f))
                                KpiTiny(if (isZh) "增持" else "Inc", "${detail.increasedCount}", colors.pnlUp, Modifier.weight(1f))
                                KpiTiny(if (isZh) "减持" else "Dec", "${detail.decreasedCount}", colors.pnlDown, Modifier.weight(1f))
                                KpiTiny(if (isZh) "清仓" else "Exit", "${detail.exitedCount}", colors.inkMuted, Modifier.weight(1f))
                                KpiTiny(if (isZh) "持平" else "Hold", "${detail.unchangedCount}", colors.inkSecondary, Modifier.weight(1f))
                            }
                        }
                        item {
                            SegmentedPillBar(
                                items = listOf("ALL", "NEW", "INCREASED", "DECREASED", "EXITED"),
                                selectedItem = holdingActionFilter,
                                onSelect = { holdingActionFilter = it },
                                labelProvider = { tag ->
                                    when (tag) {
                                        "ALL" -> if (isZh) "全部 (${detail.holdings.size})" else "All (${detail.holdings.size})"
                                        "NEW" -> if (isZh) "新建" else "New"
                                        "INCREASED" -> if (isZh) "增持" else "Inc"
                                        "DECREASED" -> if (isZh) "减持" else "Dec"
                                        else -> if (isZh) "清仓" else "Exit"
                                    }
                                },
                            )
                        }
                    }

                    val visibleHoldings = detail.holdings.filter {
                        holdingActionFilter == "ALL" || it.actionTag == holdingActionFilter
                    }
                    itemsIndexed(visibleHoldings, key = { idx, line -> "${line.cusip}-${line.actionTag}-$idx" }) { _, line ->
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = line.issuerName,
                                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    val localizedAction = localize13FAction(line.actionTag, isZh)
                                    Text(
                                        text = localizedAction,
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = when (line.actionTag) {
                                            "NEW", "INCREASED" -> colors.pnlUp
                                            "DECREASED", "EXITED" -> colors.pnlDown
                                            else -> colors.inkSecondary
                                        },
                                    )
                                }
                                val wPct = String.format(Locale.US, "%.2f%%", line.weightBps / 100.0)
                                val shareChg = line.shareChangePctX100?.let {
                                    if (isZh) "股数变化 ${String.format(Locale.US, "%+.1f%%", it / 100.0)}" else "Shares ${String.format(Locale.US, "%+.1f%%", it / 100.0)}"
                                }
                                val wDelta = line.weightDeltaBps?.let {
                                    if (isZh) "权重 ${String.format(Locale.US, "%+.2f 个百分点", it / 100.0)}" else "Weight ${String.format(Locale.US, "%+.2f ppt", it / 100.0)}"
                                }
                                Text(
                                    text = listOfNotNull(
                                        if (isZh) "当前占比 $wPct" else "Weight $wPct",
                                        if (isZh) "持股 ${String.format(Locale.US, "%,d", line.shares)}" else "Shares ${String.format(Locale.US, "%,d", line.shares)}",
                                    ).joinToString(" · "),
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkSecondary,
                                )
                                if (shareChg != null || wDelta != null) {
                                    Text(
                                        text = listOfNotNull(shareChg, wDelta).joinToString(" · "),
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                            }
                        }
                    }
                }

                item {
                    OutlinedButton(
                        onClick = { openUrl(detail.filingUrl ?: detail.institution.secBrowseUrl) },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, modifier = Modifier.size(16.dp))
                        Text(if (isZh) " 查看 SEC 申报原文" else " Open SEC EDGAR Filing")
                    }
                    Spacer(modifier = Modifier.height(16.dp))
                }
            }
        }
    }

    // FULL Form 4 Executive Detail Bottom Sheet (Real XML Post-Trade Shareholdings + Buy/Sell/Exercise Changes!)
    state.selectedForm4Detail?.takeIf { !isAppLocked }?.let { grp: Form4ExecutiveGroup ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { viewModel.clearSelectedForm4Detail() },
            sheetState = sheetState,
            containerColor = colors.card,
        ) {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 600.dp),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item {
                    Text(
                        text = grp.personName,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = "${grp.companySymbol} · ${grp.companyName} · ${grp.roleTitle}",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                    grp.latestPostTradeShares?.let { postShares ->
                        Spacer(modifier = Modifier.height(8.dp))
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.accentSoft,
                            border = BorderStroke(1.dp, colors.accentBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = if (isZh) "最新申报交易后持股数" else "Latest Post-Trade Shareholdings",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.inkSecondary,
                                )
                                Text(
                                    text = "${String.format(Locale.US, "%,d", postShares)} ${if (isZh) "股" else "shs"}",
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                    color = colors.accent,
                                )
                            }
                        }
                    }
                }
                if (state.isLoadingForm4Detail) {
                    item {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                    }
                }
                if (grp.trades.isEmpty() && !state.isLoadingForm4Detail) {
                    item {
                        Text(
                            text = if (isZh) "暂未拉取到最新 Form 4 申报列表，可点击下方按钮直达 SEC 官网查看。" else "No Form 4 records fetched; open SEC EDGAR directly below.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                } else {
                    itemsIndexed(grp.trades, key = { idx, tr -> "${tr.id}_$idx" }) { _, tr ->
                        val isBuyLike = tr.actionCode.uppercase() in setOf("P", "A", "M")
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { openUrl(tr.filingUrl) },
                        ) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = tr.reportingOwnerName.ifBlank { grp.personName },
                                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    StatusPill(
                                        text = localizeForm4Code(tr.actionCode, isZh),
                                        color = if (isBuyLike) colors.statusOk else colors.statusDanger,
                                        backgroundColor = if (isBuyLike) colors.statusOkSoft else colors.statusDangerSoft,
                                    )
                                }
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(
                                        text = if (isZh) "交易日 ${tr.txDateIso}" else "Tx ${tr.txDateIso}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                    Text(
                                        text = if (isZh) "申报日 ${tr.filingDateIso}" else "Filed ${tr.filingDateIso}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                if (tr.shares != null || tr.priceUsd != null || tr.postTradeShares != null) {
                                    val parts = buildList {
                                        tr.shares?.let { add(if (isZh) "变动 ${String.format(Locale.US, "%,d", it)} 股" else "Chg ${String.format(Locale.US, "%,d", it)} shs") }
                                        tr.priceUsd?.takeIf { it > 0.0 }?.let { add(String.format(Locale.US, "@ $%.2f", it)) }
                                        tr.postTradeShares?.let { add(if (isZh) "交易后 ${String.format(Locale.US, "%,d", it)} 股" else "Post ${String.format(Locale.US, "%,d", it)}") }
                                    }
                                    Text(
                                        text = parts.joinToString(" · "),
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.accent,
                                    )
                                } else {
                                    Text(
                                        text = if (isZh) tr.noteZh else tr.noteEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                }
                            }
                        }
                    }
                }
                item {
                    OutlinedButton(onClick = { openUrl(grp.secUrl) }, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, modifier = Modifier.size(16.dp))
                        Text(if (isZh) " 打开 SEC EDGAR 官方申报页" else " Open SEC EDGAR Filings")
                    }
                    Spacer(modifier = Modifier.height(16.dp))
                }
            }
        }
    }

    // LIVE 2026 House Member PTR Detail Bottom Sheet (Electronic PDF Trades + Scanned PDF 1-Tap Offline ML Kit OCR!)
    state.selectedHouseMember?.takeIf { !isAppLocked }?.let { member ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val memberParsedResults = member.filings.mapNotNull { state.parsedPtrByDocId[it.docId] }
        val aggregatedTickers = memberParsedResults.flatMap { it.activeDisclosedTickers }.distinct()
        ModalBottomSheet(
            onDismissRequest = { viewModel.clearSelectedHouseMember() },
            sheetState = sheetState,
            containerColor = colors.card,
        ) {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 620.dp),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item {
                    Text(
                        text = "${member.memberName} (House ${member.stateDst})",
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = if (isZh) {
                            "2026 公开申报 ${member.filingCount} 份 · 仅展示原始金额区间，不推算精确持仓。"
                        } else {
                            "${member.filingCount} public filings in 2026 · Displays raw disclosed dollar bands only."
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                    if (aggregatedTickers.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = (if (isZh) "已识别披露标的：" else "Disclosed Tickers: ") + aggregatedTickers.joinToString(" · "),
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.accent,
                        )
                    }
                }

                itemsIndexed(member.filings, key = { idx, f -> "${f.docId}_$idx" }) { _, filing ->
                    val parsed = state.parsedPtrByDocId[filing.docId]
                    val isOcrBusy = filing.docId in state.ocrBusyDocIds
                    var expandOcrPreview by remember(filing.docId) { mutableStateOf(false) }
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "${if (filing.filingType == "P") "PTR" else "FD"} #${filing.docId} · ${filing.filingDateIso}",
                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                    modifier = Modifier.weight(1f),
                                )
                                when {
                                    parsed == null -> StatusPill(
                                        text = if (isZh) "官方 PDF" else "Official PDF",
                                        color = colors.inkSecondary,
                                        backgroundColor = colors.card,
                                    )
                                    parsed.trades.isNotEmpty() -> StatusPill(
                                        text = if (isZh) "已提取 ${parsed.trades.size} 笔" else "${parsed.trades.size} trades",
                                        color = colors.statusOk,
                                        backgroundColor = colors.statusOkSoft,
                                    )
                                    parsed.ocrErrorDetail != null -> StatusPill(
                                        text = if (isZh) "OCR 失败" else "OCR Failed",
                                        color = colors.statusDanger,
                                        backgroundColor = colors.statusDangerSoft,
                                    )
                                    parsed.ocrAttempted && parsed.rawExtractedPreview.isNotBlank() -> StatusPill(
                                        text = if (isZh) "已识别原文" else "Text Recognized",
                                        color = colors.accent,
                                        backgroundColor = colors.accentSoft,
                                    )
                                    parsed.isScannedPdf -> StatusPill(
                                        text = if (isZh) "扫描件原件" else "Scanned PDF",
                                        color = colors.statusWarn,
                                        backgroundColor = colors.statusWarnSoft,
                                    )
                                    else -> StatusPill(
                                        text = if (isZh) "无股票交易" else "No Trades",
                                        color = colors.inkMuted,
                                        backgroundColor = colors.card,
                                    )
                                }
                            }

                            if (isOcrBusy) {
                                Text(
                                    text = if (isZh) "正在离线渲染 PDF 页面并执行本地 OCR 识别（最多 5 页）…" else "Rendering PDF & running offline OCR (up to 5 pages)…",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.accent,
                                )
                            }

                            if (parsed != null && parsed.trades.isNotEmpty()) {
                                parsed.trades.forEach { tr ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = "${tr.ticker} · ${tr.txType} · ${tr.txDateIso}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkPrimary,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Text(
                                            text = if (privacyMasked) "****" else tr.amountRangeRaw,
                                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.accent,
                                        )
                                    }
                                }
                            }

                            // Transparent OCR feedback when failed or 0 structured trades matched
                            if (parsed?.ocrErrorDetail != null) {
                                val errMsg = if (privacyMasked) {
                                    if (isZh) "离线识别暂未完成（隐私模式下已隐藏错误详情）。" else "Offline OCR failed (detail hidden in Privacy Mask mode)."
                                } else {
                                    when {
                                        parsed.ocrErrorDetail.startsWith("DOWNLOAD_FAILED") ->
                                            if (isZh) "下载官方 PDF 失败，请检查网络连接后重试或点击「查看官方 PDF」。" else "Failed to download official PDF. Check network and retry or open PDF directly."
                                        parsed.ocrErrorDetail.startsWith("PDF_RENDER_FAILED") ->
                                            if (isZh) "PDF 页面渲染失败，建议直接查看官方原件。" else "PDF rendering failed. Open official PDF directly."
                                        else ->
                                            if (isZh) "本地 OCR 引擎异常，可重试或直接查看官方 PDF。" else "Offline OCR error. Retry or open official PDF."
                                    }
                                }
                                Text(
                                    text = errMsg,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.statusDanger,
                                )
                            } else if (parsed != null && parsed.ocrAttempted && parsed.trades.isEmpty()) {
                                Text(
                                    text = if (parsed.rawExtractedPreview.isNotBlank()) {
                                        if (isZh) {
                                            "已扫描 ${parsed.pagesScanned} 页并识别出原文，但未匹配到标准股票代码与金额区间（可能为手写体、市政债或非上市资产），可展开下方原文核对。"
                                        } else {
                                            "Scanned ${parsed.pagesScanned} page(s) and extracted text, but no standard stock ticker & dollar band matched (handwritten or non-equity filing). Expand preview below."
                                        }
                                    } else {
                                        if (isZh) {
                                            "已扫描 ${parsed.pagesScanned} 页但未识别出可读文字，请点击「查看官方 PDF」查阅原件。"
                                        } else {
                                            "Scanned ${parsed.pagesScanned} page(s) with no readable text detected. Tap Open PDF to inspect."
                                        }
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }

                            if (parsed != null && parsed.rawExtractedPreview.isNotBlank() && !privacyMasked) {
                                Surface(
                                    shape = RoundedCornerShape(8.dp),
                                    color = colors.card,
                                    border = BorderStroke(1.dp, colors.border),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { expandOcrPreview = !expandOcrPreview },
                                ) {
                                    Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(
                                            text = if (expandOcrPreview) {
                                                if (isZh) "收起离线 OCR 原文预览" else "Hide Offline OCR Text Preview"
                                            } else {
                                                if (isZh) "展开离线 OCR 原文预览 (${parsed.rawExtractedPreview.length} 字)" else "Expand Offline OCR Text Preview (${parsed.rawExtractedPreview.length} chars)"
                                            },
                                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.accent,
                                        )
                                        if (expandOcrPreview) {
                                            Text(
                                                text = parsed.rawExtractedPreview,
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkSecondary,
                                            )
                                        }
                                    }
                                }
                            }

                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = { openUrl(filing.pdfUrl) },
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, modifier = Modifier.size(15.dp))
                                    Text(if (isZh) " 查看官方 PDF" else " Open PDF", maxLines = 1)
                                }
                                if (parsed == null || parsed.isScannedPdf || parsed.ocrErrorDetail != null || parsed.trades.isEmpty() || parsed.isPartialOcr) {
                                    OutlinedButton(
                                        onClick = { viewModel.runOfflineOcrOnScannedPtrPdf(filing) },
                                        enabled = !isOcrBusy,
                                        modifier = Modifier.weight(1f),
                                    ) {
                                        if (isOcrBusy) {
                                            CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = colors.accent)
                                        } else {
                                            Icon(Icons.Rounded.DocumentScanner, null, modifier = Modifier.size(15.dp))
                                        }
                                        Text(
                                            text = if (parsed?.ocrAttempted == true) {
                                                if (isZh) " 重试 OCR" else " Retry OCR"
                                            } else {
                                                if (isZh) " 离线 OCR 提取" else " Offline OCR"
                                            },
                                            maxLines = 1,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                item {
                    Spacer(modifier = Modifier.height(16.dp))
                }
            }
        }
    }

    // FULL PTR Person Detail Bottom Sheet!
    selectedPtrPerson?.takeIf { !isAppLocked }?.let { person ->
        val personTrades: List<PtrPoliticianTrade> = state.ptrTrades.filter { it.personName == person }
        if (personTrades.isNotEmpty()) {
            val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
            ModalBottomSheet(
                onDismissRequest = { selectedPtrPerson = null },
                sheetState = sheetState,
                containerColor = colors.card,
            ) {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 560.dp),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val head = personTrades.first()
                    item {
                        Text(
                            text = "$person (${head.party} · ${head.chamber} ${head.districtOrState})",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                            color = colors.inkPrimary,
                        )
                        Text(
                            text = if (isZh) "仅展示原始申报区间，不推算精确交易额或完整个人持仓。" else "Displays raw disclosed dollar bands only.",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                        )
                    }
                    itemsIndexed(personTrades, key = { idx, tr -> "${tr.id}_$idx" }) { _, tr ->
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { openUrl(tr.officialUrl) },
                        ) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(
                                        text = "${tr.ticker} · ${tr.txType}",
                                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    Text(tr.txDateIso, style = GildstepType.tabularLabel, color = colors.inkMuted)
                                }
                                Text(
                                    text = if (privacyMasked) {
                                        if (isZh) "申报金额区间：****" else "Disclosed Band: ****"
                                    } else {
                                        if (isZh) "申报金额区间：${tr.amountRangeRaw}" else "Disclosed Band: ${tr.amountRangeRaw}"
                                    },
                                    style = GildstepType.tabularLabel,
                                    color = colors.accent,
                                )
                            }
                        }
                    }
                    item {
                        OutlinedButton(onClick = { openUrl(head.officialUrl) }, modifier = Modifier.fillMaxWidth()) {
                            Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, modifier = Modifier.size(16.dp))
                            Text(if (isZh) " 前往官方披露网站" else " Open Official Portal")
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }
            }
        }
    }

    if (showAddCikDialog && !isAppLocked) {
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
                        visualTransformation = if (privacyMasked) PasswordVisualTransformation() else VisualTransformation.None,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = customName,
                        onValueChange = { customName = it },
                        label = { Text(if (isZh) "机构名称" else "Institution Name") },
                        singleLine = true,
                        visualTransformation = if (privacyMasked) PasswordVisualTransformation() else VisualTransformation.None,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.addCustom13FCik(customCik, customName)
                        customCik = ""
                        customName = ""
                        showAddCikDialog = false
                    },
                ) {
                    Text(if (isZh) "添加" else "Add", color = colors.accent)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddCikDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    if (showImportPtrDialog && !isAppLocked) {
        val importScope = rememberCoroutineScope()
        var isImportingPtr by remember { mutableStateOf(false) }
        var ptrDialogError by remember { mutableStateOf<String?>(null) }
        AlertDialog(
            onDismissRequest = { if (!isImportingPtr) showImportPtrDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "导入议员交易申报 (CSV / JSON)" else "Import PTR Disclosures", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = ptrImportText,
                        onValueChange = { ptrImportText = it; ptrDialogError = null },
                        label = { Text("person,chamber,district,party,ticker,type,amountRange,date") },
                        minLines = 4,
                        maxLines = 8,
                        enabled = !isImportingPtr,
                        visualTransformation = if (privacyMasked) PasswordVisualTransformation() else VisualTransformation.None,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    ptrDialogError?.let { err ->
                        Text(
                            text = err,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusDanger,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !isImportingPtr && ptrImportText.isNotBlank(),
                    onClick = {
                        isImportingPtr = true
                        ptrDialogError = null
                        importScope.launch {
                            val outcome = viewModel.importPtrDisclosuresStrictAwait(ptrImportText)
                            isImportingPtr = false
                            if (!outcome.persisted) {
                                // P2 #7: Keep draft intact and allow Retry on persistence error!
                                ptrDialogError = if (isZh) {
                                    "保存失败，输入内容已保留，请重试。"
                                } else {
                                    "Persistence failed; draft preserved. Please retry."
                                }
                            } else {
                                ptrFeedback = if (privacyMasked) {
                                    if (isZh) "已完成导入保存（隐私模式下已隐藏明细统计）。" else "Import saved (details masked in Privacy mode)."
                                } else if (isZh) {
                                    "已新增保存 ${outcome.newlySavedCount} 条记录" +
                                        (if (outcome.duplicateSkippedCount > 0) "（跳过 ${outcome.duplicateSkippedCount} 条重复）" else "") +
                                        (if (outcome.rejectedRowCount > 0) "（拒绝 ${outcome.rejectedRowCount} 条不完整行）" else "")
                                } else {
                                    "Saved ${outcome.newlySavedCount} new row(s)" +
                                        (if (outcome.duplicateSkippedCount > 0) " (${outcome.duplicateSkippedCount} duplicates skipped)" else "") +
                                        (if (outcome.rejectedRowCount > 0) " (${outcome.rejectedRowCount} incomplete rejected)" else "")
                                }
                                ptrImportText = ""
                                showImportPtrDialog = false
                            }
                        }
                    },
                ) {
                    Text(
                        text = if (isImportingPtr) {
                            if (isZh) "保存中…" else "Saving…"
                        } else if (ptrDialogError != null) {
                            if (isZh) "重试保存" else "Retry"
                        } else {
                            if (isZh) "解析并导入" else "Import"
                        },
                        color = colors.accent,
                    )
                }
            },
            dismissButton = {
                TextButton(enabled = !isImportingPtr, onClick = { showImportPtrDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

private fun localize13FAction(tag: String, isZh: Boolean): String = when (tag.uppercase()) {
    "NEW" -> if (isZh) "新建仓" else "New"
    "INCREASED" -> if (isZh) "增持" else "Increased"
    "DECREASED" -> if (isZh) "减持" else "Decreased"
    "EXITED" -> if (isZh) "清仓" else "Exited"
    "UNCOMPARABLE" -> if (isZh) "无法比较" else "N/A"
    else -> if (isZh) "持平" else "Unchanged"
}

private fun localizeForm4Code(code: String, isZh: Boolean): String = when (code.uppercase()) {
    "P" -> if (isZh) "买入 (P)" else "Buy (P)"
    "S" -> if (isZh) "卖出 (S)" else "Sell (S)"
    "M" -> if (isZh) "行权 (M)" else "Exercise (M)"
    "A" -> if (isZh) "授予 (A)" else "Grant (A)"
    "F" -> if (isZh) "代扣税 (F)" else "Tax (F)"
    "G" -> if (isZh) "赠与 (G)" else "Gift (G)"
    "H" -> if (isZh) "持仓快照" else "Holding"
    else -> code
}

@Composable
private fun KpiTiny(label: String, value: String, color: androidx.compose.ui.graphics.Color, modifier: Modifier = Modifier) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(8.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
            Text(value, style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold), color = color)
        }
    }
}
