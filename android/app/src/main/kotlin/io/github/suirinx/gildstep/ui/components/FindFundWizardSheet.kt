package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CompareArrows
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.analytics.FundDiscoveryWizardEngine
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

enum class FindFundWizardMode {
    BY_DIRECTION,
    BY_COMPANY,
    SEARCH_ADD,
    OCR_IMPORT,
}

/**
 * Round 5 Batch 3: Unified 4-in-1 **找基金 / 添加持仓** Material 3 Bottom Sheet:
 * 1. `按方向找基金` (3-step wizard with fund counts -> filters -> ranked results)
 * 2. `按公司找基金` (4-step wizard picking up to 8 companies -> ALL/ANY match -> filters -> ranked results)
 * 3. `搜索添加` (direct code/name search into Quick Record)
 * 4. `截图导入持仓` (offline ML Kit OCR)
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun FindFundWizardSheet(
    disclosures: List<FundTopHoldingsDisclosure>,
    quotaItems: List<QdiiQuotaItem>,
    onDismiss: () -> Unit,
    onAddHolding: (symbol: String, name: String, market: String, currency: String) -> Unit,
    onCompareFunds: (List<String>) -> Unit,
    onOpenOcrImport: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    var activeMode by rememberSaveable { mutableStateOf(FindFundWizardMode.BY_DIRECTION) }
    var selectedDirection by rememberSaveable { mutableStateOf(FundDiscoveryWizardEngine.FundDirection.NASDAQ100) }
    var onlyAvailableQuota by rememberSaveable { mutableStateOf(false) }
    var shareClassFilter by rememberSaveable { mutableStateOf("ALL") }

    // By-company wizard state (up to 8 companies)
    var companySearchQuery by rememberSaveable { mutableStateOf("") }
    var selectedCompanies by remember { mutableStateOf<List<String>>(emptyList()) }
    var matchMode by rememberSaveable { mutableStateOf(FundDiscoveryWizardEngine.CompanyMatchMode.ALL) }

    // Direct search state
    var directSearchQuery by rememberSaveable { mutableStateOf("") }

    val directionCounts = remember(disclosures, quotaItems) {
        FundDiscoveryWizardEngine.computeDirectionCounts(disclosures, quotaItems)
    }
    val directionResults = remember(selectedDirection, disclosures, quotaItems, onlyAvailableQuota, shareClassFilter) {
        FundDiscoveryWizardEngine.findByDirection(
            direction = selectedDirection,
            disclosures = disclosures,
            quotaItems = quotaItems,
            onlyAvailableQuota = onlyAvailableQuota,
            shareClassFilter = shareClassFilter,
        )
    }
    val selectableCompanies = remember(disclosures, companySearchQuery) {
        FundDiscoveryWizardEngine.extractSelectableCompanies(disclosures, companySearchQuery)
    }
    val companyResults = remember(selectedCompanies, matchMode, disclosures, quotaItems, onlyAvailableQuota) {
        FundDiscoveryWizardEngine.findByCompanies(
            selectedSymbols = selectedCompanies,
            matchMode = matchMode,
            disclosures = disclosures,
            quotaItems = quotaItems,
            onlyAvailableQuota = onlyAvailableQuota,
        )
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.card,
        modifier = Modifier.testTag("sheet_find_fund_4in1"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = if (isZh) "找基金与添加持仓" else "Find Fund & Add Holding",
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                color = colors.inkPrimary,
            )

            // 4-in-1 Mode Selector
            SegmentedPillBar(
                items = FindFundWizardMode.entries,
                selectedItem = activeMode,
                onSelect = { activeMode = it },
                labelProvider = { m ->
                    when (m) {
                        FindFundWizardMode.BY_DIRECTION -> if (isZh) "按方向" else "Direction"
                        FindFundWizardMode.BY_COMPANY -> if (isZh) "按公司" else "Company"
                        FindFundWizardMode.SEARCH_ADD -> if (isZh) "搜索添加" else "Search"
                        FindFundWizardMode.OCR_IMPORT -> if (isZh) "截图导入" else "OCR"
                    }
                },
            )

            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 520.dp),
                contentPadding = PaddingValues(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when (activeMode) {
                    FindFundWizardMode.BY_DIRECTION -> {
                        item {
                            Text(
                                text = if (isZh) "步骤 1：选择投资方向（显示当前库内基金数）" else "Step 1: Choose Direction",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkSecondary,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                directionCounts.forEach { opt ->
                                    val selected = opt.direction == selectedDirection
                                    FilterChip(
                                        selected = selected,
                                        onClick = { selectedDirection = opt.direction },
                                        label = {
                                            Text(
                                                text = "${if (isZh) opt.direction.labelZh else opt.direction.labelEn} (${opt.fundCount})",
                                            )
                                        },
                                    )
                                }
                            }
                        }

                        item {
                            Text(
                                text = if (isZh) "步骤 2：份额与申购额度筛选" else "Step 2: Filters",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkSecondary,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                SegmentedPillBar(
                                    items = listOf("ALL", "A", "C"),
                                    selectedItem = shareClassFilter,
                                    onSelect = { shareClassFilter = it },
                                    labelProvider = { sc ->
                                        when (sc) {
                                            "A" -> if (isZh) "A类" else "Class A"
                                            "C" -> if (isZh) "C类" else "Class C"
                                            else -> if (isZh) "全部份额" else "All"
                                        }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = if (isZh) "仅可申购" else "Open",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkSecondary,
                                    )
                                    Switch(
                                        checked = onlyAvailableQuota,
                                        onCheckedChange = { onlyAvailableQuota = it },
                                    )
                                }
                            }
                        }

                        item {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = if (isZh) "步骤 3：匹配基金（${directionResults.size} 只）" else "Step 3: Results (${directionResults.size})",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.inkSecondary,
                                )
                                if (directionResults.size >= 2) {
                                    OutlinedButton(
                                        onClick = {
                                            onCompareFunds(directionResults.take(FundDiscoveryWizardEngine.MAX_COMPARE_FUNDS).map { it.fundCode })
                                            onDismiss()
                                        },
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                        shape = RoundedCornerShape(10.dp),
                                    ) {
                                        Icon(Icons.Rounded.CompareArrows, null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text(if (isZh) "批量对比" else "Compare", maxLines = 1)
                                    }
                                }
                            }
                        }

                        items(directionResults, key = { it.fundCode }) { res ->
                            DiscoveredFundResultCard(
                                item = res,
                                isZh = isZh,
                                onAdd = {
                                    onAddHolding(
                                        res.fundCode,
                                        if (isZh) res.fundNameZh else res.fundNameEn,
                                        "CN_OTC_FUND",
                                        res.quotaItem?.currency ?: "CNY",
                                    )
                                    onDismiss()
                                },
                                onCompare = {
                                    onCompareFunds(listOf(res.fundCode))
                                    onDismiss()
                                },
                            )
                        }
                    }

                    FindFundWizardMode.BY_COMPANY -> {
                        item {
                            Text(
                                text = if (isZh) {
                                    "步骤 1：搜索并勾选心仪重仓公司（已选 ${selectedCompanies.size}/${FundDiscoveryWizardEngine.MAX_SELECTED_COMPANIES} 家）"
                                } else {
                                    "Step 1: Pick up to ${FundDiscoveryWizardEngine.MAX_SELECTED_COMPANIES} companies (${selectedCompanies.size} selected)"
                                },
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkSecondary,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            OutlinedTextField(
                                value = companySearchQuery,
                                onValueChange = { companySearchQuery = it },
                                leadingIcon = { Icon(Icons.Rounded.Search, null, tint = colors.inkMuted) },
                                placeholder = { Text(if (isZh) "搜索 NVDA / AAPL / MSFT / 腾讯..." else "Search NVDA, AAPL, MSFT...") },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                selectableCompanies.take(18).forEach { co ->
                                    val selected = co.symbol in selectedCompanies
                                    FilterChip(
                                        selected = selected,
                                        onClick = {
                                            selectedCompanies = if (selected) {
                                                selectedCompanies - co.symbol
                                            } else if (selectedCompanies.size < FundDiscoveryWizardEngine.MAX_SELECTED_COMPANIES) {
                                                selectedCompanies + co.symbol
                                            } else {
                                                selectedCompanies
                                            }
                                        },
                                        leadingIcon = if (selected) {
                                            { Icon(Icons.Rounded.Check, null, modifier = Modifier.size(16.dp)) }
                                        } else null,
                                        label = { Text("${co.symbol} (${co.fundCount})") },
                                    )
                                }
                            }
                        }

                        item {
                            Text(
                                text = if (isZh) "步骤 2 & 3：匹配规则与申购筛选" else "Step 2 & 3: Match Mode & Quota",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkSecondary,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                SegmentedPillBar(
                                    items = FundDiscoveryWizardEngine.CompanyMatchMode.entries,
                                    selectedItem = matchMode,
                                    onSelect = { matchMode = it },
                                    labelProvider = { m ->
                                        when (m) {
                                            FundDiscoveryWizardEngine.CompanyMatchMode.ALL -> if (isZh) "全部包含 (ALL)" else "Match ALL"
                                            FundDiscoveryWizardEngine.CompanyMatchMode.ANY -> if (isZh) "任一包含 (ANY)" else "Match ANY"
                                        }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(if (isZh) "仅可申购" else "Open", style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
                                    Switch(checked = onlyAvailableQuota, onCheckedChange = { onlyAvailableQuota = it })
                                }
                            }
                        }

                        item {
                            Text(
                                text = if (isZh) "步骤 4：按命中家数与合计权重排序（${companyResults.size} 只）" else "Step 4: Ranked Matches (${companyResults.size})",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.inkSecondary,
                            )
                        }

                        if (selectedCompanies.isEmpty()) {
                            item {
                                Text(
                                    text = if (isZh) "请先在上方点选至少 1 家重仓公司。" else "Select at least one company above to find matching funds.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        } else if (companyResults.isEmpty()) {
                            item {
                                Text(
                                    text = if (isZh) "暂无同时满足条件的基金，可切换为“任一包含 (ANY)”扩大范围。" else "No funds match all selected companies. Try switching to Match ANY.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        } else {
                            items(companyResults, key = { it.fundCode }) { res ->
                                DiscoveredFundResultCard(
                                    item = res,
                                    isZh = isZh,
                                    onAdd = {
                                        onAddHolding(
                                            res.fundCode,
                                            if (isZh) res.fundNameZh else res.fundNameEn,
                                            "CN_OTC_FUND",
                                            res.quotaItem?.currency ?: "CNY",
                                        )
                                        onDismiss()
                                    },
                                    onCompare = {
                                        onCompareFunds(listOf(res.fundCode))
                                        onDismiss()
                                    },
                                )
                            }
                        }
                    }

                    FindFundWizardMode.SEARCH_ADD -> {
                        item {
                            OutlinedTextField(
                                value = directSearchQuery,
                                onValueChange = { directSearchQuery = it },
                                leadingIcon = { Icon(Icons.Rounded.Search, null, tint = colors.inkMuted) },
                                placeholder = { Text(if (isZh) "输入基金代码 / 股票代码 / 名称（如 016532 / QQQ / NVDA）" else "Enter fund code or ticker (e.g. 016532, QQQ, NVDA)") },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            val qTrim = directSearchQuery.trim()
                            if (qTrim.isNotEmpty()) {
                                val inferredMarket = when {
                                    qTrim.length == 6 && qTrim.all { it.isDigit() } -> "CN_OTC_FUND"
                                    qTrim.length == 5 && qTrim.all { it.isDigit() } -> "HK"
                                    else -> "US"
                                }
                                val inferredCurrency = when (inferredMarket) {
                                    "CN_OTC_FUND" -> "CNY"
                                    "HK" -> "HKD"
                                    else -> "USD"
                                }
                                Button(
                                    onClick = {
                                        onAddHolding(qTrim.uppercase(), qTrim.uppercase(), inferredMarket, inferredCurrency)
                                        onDismiss()
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Icon(Icons.Rounded.Add, null)
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(if (isZh) "直接添加 $qTrim 到持仓" else "Add $qTrim to Holdings")
                                }
                            }
                        }
                        val matchedCatalog = quotaItems.filter { q ->
                            val needle = directSearchQuery.trim().lowercase()
                            needle.isBlank() ||
                                q.fundCode.lowercase().contains(needle) ||
                                q.fundName.lowercase().contains(needle) ||
                                q.fundNameEn.lowercase().contains(needle)
                        }.take(10)
                        items(matchedCatalog, key = { it.fundCode }) { q ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = colors.elevated,
                                border = BorderStroke(1.dp, colors.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        onAddHolding(q.fundCode, q.displayName(isZh), "CN_OTC_FUND", q.currency)
                                        onDismiss()
                                    },
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = q.displayName(isZh),
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${q.fundCode} · ${q.currency}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    Text(
                                        text = if (isZh) "+ 添加" else "+ Add",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.accent,
                                    )
                                }
                            }
                        }
                    }

                    FindFundWizardMode.OCR_IMPORT -> {
                        item {
                            SectionCard(
                                title = if (isZh) "端侧离线截图识别持仓" else "Offline Screenshot OCR Import",
                                subtitle = if (isZh) "使用内置离线中文 OCR 模型解析支付宝、天天基金及主流券商持仓截图，绝不上传云端。" else "Bundled on-device offline OCR parses brokerage & fund screenshots with zero cloud upload.",
                            ) {
                                Button(
                                    onClick = {
                                        onDismiss()
                                        onOpenOcrImport()
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 50.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Icon(Icons.Rounded.DocumentScanner, null)
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(if (isZh) "选择持仓截图立即识别" else "Pick Screenshot to Scan")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DiscoveredFundResultCard(
    item: FundDiscoveryWizardEngine.DiscoveredFundResult,
    isZh: Boolean,
    onAdd: () -> Unit,
    onCompare: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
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
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (isZh) item.fundNameZh else item.fundNameEn,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "${item.fundCode} · ${item.reportPeriod} · ${if (isZh) "覆盖" else "Cov."} ${"%.1f".format(item.coverageBps / 100.0)}%",
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }
                item.quotaItem?.let { q ->
                    val statusLabel = when (q.status) {
                        QdiiQuotaStatus.OPEN -> if (isZh) "可申购" else "Open"
                        QdiiQuotaStatus.LIMITED -> if (q.dailyLimitMinor != null && q.dailyLimitMinor > 0L) {
                            "限 ${io.github.suirinx.gildstep.domain.money.MoneyMath.formatCanonicalMinor(q.dailyLimitMinor, q.currency)}"
                        } else {
                            if (isZh) "限购" else "Limited"
                        }
                        QdiiQuotaStatus.SUSPENDED -> if (isZh) "暂停" else "Paused"
                    }
                    StatusPill(
                        text = statusLabel,
                        color = if (q.status == QdiiQuotaStatus.SUSPENDED) colors.statusDanger else colors.accent,
                        backgroundColor = if (q.status == QdiiQuotaStatus.SUSPENDED) colors.statusDangerSoft else colors.accentSoft,
                    )
                }
            }

            if (item.matchedCompanyLabels.isNotEmpty()) {
                Text(
                    text = if (isZh) {
                        "命中 ${item.matchedCompanyCount} 家（合计 ${"%.1f".format(item.matchedWeightBps / 100.0)}%）：${item.matchedCompanyLabels.joinToString(" · ")}"
                    } else {
                        "Matched ${item.matchedCompanyCount} (${"%.1f".format(item.matchedWeightBps / 100.0)}%): ${item.matchedCompanyLabels.joinToString(", ")}"
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.sageAccent,
                )
            } else if (item.topHoldingsPreview.isNotEmpty()) {
                Text(
                    text = item.topHoldingsPreview.joinToString(" · "),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            HorizontalDivider(color = colors.border)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onCompare,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(vertical = 6.dp),
                ) {
                    Text(if (isZh) "加入对比" else "Compare", maxLines = 1)
                }
                Button(
                    onClick = onAdd,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(vertical = 6.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "+ 添加持仓" else "+ Add Holding", maxLines = 1)
                }
            }
        }
    }
}
