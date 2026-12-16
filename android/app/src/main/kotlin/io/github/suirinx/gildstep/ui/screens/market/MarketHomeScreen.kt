package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.Poll
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.TableChart
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.market.SocialChannelStatus
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

private enum class MarketHomeTopTab {
    OVERVIEW,
    WATCHLIST,
    FUND_QUOTA,
    LIVE_NEWS,
}

private enum class WatchlistSortMode {
    CUSTOM,
    CHANGE_DESC,
    CHANGE_ASC,
}

/**
 * Batch 4: Clean 4-Layer **行情首页 (Market Home)** Screen replacing the cramped 8-tab strip:
 * - Top 4 clean pills: `市场概览 | 自选 | 基金额度 | 快讯`
 * - Top 3 Major Index Cards (`纳斯达克100`, `标普500`, `道琼斯`) w/ 52W peak drawdown -> Categorized Indices Directory
 * - Pro P1 US Overnight / Extended Quotes session strip
 * - **2×3 Market Tools Grid** (`纳指月度表现`, `美股热力图`, `热门概念`, `市场日历`, `持仓与交易披露`, `预测市场`)
 * - **`美股市场情绪`** (`FearGreedWithTrendCard`: `当前 | 1年趋势`)
 * - **`社交渠道情绪`** card -> `SocialSentimentScreen`
 * - **`自选`** Custom Fund Watchlist Editor (`自定义 | 涨幅↓ | 涨幅↑ | 编辑`)
 */
@Composable
fun MarketHomeScreen(
    marketHubVm: MarketHubViewModel,
    proVm: Round5ProViewModel,
    hideTrendCharts: Boolean,
    onOpenIndicesDirectory: () -> Unit,
    onOpenXndxMatrix: () -> Unit,
    onOpenUsHeatmap: () -> Unit,
    onOpenHotConcepts: () -> Unit,
    onOpenCalendar: () -> Unit,
    onOpenDisclosures: () -> Unit,
    onOpenPredictions: () -> Unit,
    onOpenSocialSentiment: () -> Unit,
    onOpenFundQuota: () -> Unit,
    onOpenFindFund: () -> Unit,
    onOpenKline: (symbol: String, name: String, market: String) -> Unit,
) {
    val hubState by marketHubVm.uiState.collectAsStateWithLifecycle()
    val proState by proVm.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()

    var activeTopTab by rememberSaveable { mutableStateOf(MarketHomeTopTab.OVERVIEW) }
    var watchlistSort by rememberSaveable { mutableStateOf(WatchlistSortMode.CUSTOM) }
    var editingWatchlist by rememberSaveable { mutableStateOf(false) }
    var showAddWatchDialog by rememberSaveable { mutableStateOf(false) }
    var addWatchCode by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(Unit) {
        if (proState.extendedUsQuotes.isEmpty()) {
            proVm.refreshIndicesAndOvernight()
        }
        if (proState.socialSnapshot == null) {
            proVm.loadSocialSentiment()
        }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_market_hub"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (hubState.isRefreshing || proState.isLoading) {
            item {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent, trackColor = colors.elevated)
            }
        }

        // Clean 4-Pill Top Switcher: 市场概览 | 自选 | 基金额度 | 快讯
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SegmentedPillBar(
                    items = MarketHomeTopTab.entries,
                    selectedItem = activeTopTab,
                    onSelect = { next ->
                        if (next == MarketHomeTopTab.FUND_QUOTA) {
                            onOpenFundQuota()
                        } else {
                            activeTopTab = next
                        }
                    },
                    labelProvider = { tab ->
                        when (tab) {
                            MarketHomeTopTab.OVERVIEW -> if (isZh) "市场概览" else "Market"
                            MarketHomeTopTab.WATCHLIST -> if (isZh) "自选" else "Watchlist"
                            MarketHomeTopTab.FUND_QUOTA -> if (isZh) "基金额度" else "Quotas"
                            MarketHomeTopTab.LIVE_NEWS -> if (isZh) "快讯" else "News"
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = {
                        marketHubVm.refreshLive()
                        proVm.refreshIndicesAndOvernight()
                    },
                    modifier = Modifier.size(44.dp),
                ) {
                    Icon(Icons.Rounded.Refresh, contentDescription = if (isZh) "刷新" else "Refresh", tint = colors.accent)
                }
            }
        }

        when (activeTopTab) {
            MarketHomeTopTab.OVERVIEW -> {
                // Layer 1: Top 3 Major Index Cards (`纳斯达克100`, `标普500`, `道琼斯`) w/ 52W drawdown -> Directory
                item {
                    val top3Codes = listOf("NDX", "SPX", "DJI")
                    val idxByCode = proState.categorizedIndices.associateBy { it.code.uppercase() }
                    val hubByCode = hubState.majorIndices.associateBy { it.code.uppercase() }
                    SectionCard(
                        title = if (isZh) "全球核心市场指数" else "Major Market Indices",
                        trailing = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .testTag("btn_market_all_indices")
                                    .clickable(onClick = onOpenIndicesDirectory),
                            ) {
                                Text(if (isZh) "全部指数" else "All", style = MaterialTheme.typography.labelMedium, color = colors.accent)
                                Icon(Icons.Rounded.ChevronRight, null, tint = colors.accent, modifier = Modifier.size(18.dp))
                            }
                        },
                    ) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            top3Codes.forEach { code ->
                                val dirItem = idxByCode[code]
                                val hubItem = hubByCode[code]
                                val title = when (code) {
                                    "NDX" -> if (isZh) "纳指100" else "NDX"
                                    "SPX" -> if (isZh) "标普500" else "SPX"
                                    else -> if (isZh) "道琼斯" else "DJI"
                                }
                                val changeBps = dirItem?.changeBps ?: hubItem?.takeIf { it.isLive }?.changeBps
                                val ddBps = dirItem?.drawdown52wBps ?: hubItem?.drawdownFromPeakBps
                                Surface(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clickable(onClick = onOpenIndicesDirectory),
                                    shape = RoundedCornerShape(12.dp),
                                    color = colors.elevated,
                                    border = BorderStroke(1.dp, colors.border),
                                ) {
                                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Text(title, style = MaterialTheme.typography.labelMedium, color = colors.inkPrimary, maxLines = 1)
                                        PnlBadge(bps = changeBps)
                                        Text(
                                            text = ddBps?.let { "52W ${PrivacyFormatters.formatReturnBps(it)}" } ?: "52W —",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                            maxLines = 1,
                                        )
                                    }
                                }
                            }
                        }

                        // Pro P1 US Overnight / Extended Session Strip
                        val qqqExt = proState.extendedUsQuotes["QQQ"]
                        if (qqqExt != null) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                StatusPill(
                                    text = if (isZh) "美股 ${qqqExt.sessionState.labelZh}" else "US ${qqqExt.sessionState.labelEn}",
                                    color = colors.accent,
                                    backgroundColor = colors.accentSoft,
                                )
                                val extText = when {
                                    qqqExt.postMarketChangeBps != null -> "QQQ ${if (isZh) "盘后" else "Post"} ${PrivacyFormatters.formatReturnBps(qqqExt.postMarketChangeBps)}"
                                    qqqExt.preMarketChangeBps != null -> "QQQ ${if (isZh) "盘前" else "Pre"} ${PrivacyFormatters.formatReturnBps(qqqExt.preMarketChangeBps)}"
                                    qqqExt.degradedFromOvernight -> if (isZh) "夜盘源未开放，展示最近收盘参考" else "Overnight unavailable; showing latest close"
                                    else -> "QQQ ${qqqExt.regularChangeBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—"}"
                                }
                                Text(extText, style = GildstepType.tabularLabel, color = colors.inkSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }

                // Layer 2: 2×3 Market Tools Grid
                item {
                    SectionCard(
                        modifier = Modifier.testTag("grid_market_tools_2x3"),
                        title = if (isZh) "专业行情工具" else "Market Research Suite",
                        trailing = {
                            Text(
                                text = if (isZh) "找基金 >" else "Find Fund >",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.accent,
                                modifier = Modifier.clickable(onClick = onOpenFindFund),
                            )
                        },
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketToolTile(
                                    icon = Icons.Rounded.TableChart,
                                    title = if (isZh) "纳指月度表现" else "XNDX Matrix",
                                    subtitle = if (isZh) "XNDX 全收益矩阵" else "Total return grid",
                                    onClick = onOpenXndxMatrix,
                                    testTag = "tool_market_xndx",
                                    modifier = Modifier.weight(1f),
                                )
                                MarketToolTile(
                                    icon = Icons.Rounded.GridView,
                                    title = if (isZh) "美股热力图" else "US Heatmap",
                                    subtitle = if (isZh) "市值加权·持仓穿透" else "Squarified treemap",
                                    onClick = onOpenUsHeatmap,
                                    testTag = "tool_market_heatmap",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketToolTile(
                                    icon = Icons.Rounded.LocalFireDepartment,
                                    title = if (isZh) "热门概念" else "Hot Concepts",
                                    subtitle = if (isZh) "AI·芯片·云成分" else "Sector themes",
                                    onClick = onOpenHotConcepts,
                                    testTag = "tool_market_concepts",
                                    modifier = Modifier.weight(1f),
                                )
                                MarketToolTile(
                                    icon = Icons.Rounded.CalendarMonth,
                                    title = if (isZh) "市场日历" else "Calendar",
                                    subtitle = if (isZh) "FOMC·财报·与我相关" else "Macro & earnings",
                                    onClick = onOpenCalendar,
                                    testTag = "tool_market_calendar",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketToolTile(
                                    icon = Icons.Rounded.AccountBalance,
                                    title = if (isZh) "持仓与交易披露" else "Disclosures",
                                    subtitle = if (isZh) "22家13F·高管·PTR" else "13F · Form 4 · PTR",
                                    onClick = onOpenDisclosures,
                                    testTag = "tool_market_disclosures",
                                    modifier = Modifier.weight(1f),
                                )
                                MarketToolTile(
                                    icon = Icons.Rounded.Poll,
                                    title = if (isZh) "预测市场" else "Predictions",
                                    subtitle = if (isZh) "Polymarket 只读概率" else "Read-only odds",
                                    onClick = onOpenPredictions,
                                    testTag = "tool_market_predictions",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }

                // Layer 3: 美股市场情绪 (`当前 | 1年趋势`)
                item {
                    FearGreedWithTrendCard(
                        currentSnapshot = hubState.fearGreed,
                        trendResult = proState.fearGreedTrend,
                        isLoadingTrend = proState.isLoadingFearGreedTrend,
                        hideTrendCharts = hideTrendCharts,
                        onRequestLoadTrend = { proVm.loadFearGreed1YTrend() },
                    )
                }

                // Layer 4: 社交渠道情绪 Card -> Drilldown `美股情绪榜`
                item {
                    val snap = proState.socialSnapshot
                    SectionCard(
                        modifier = Modifier
                            .testTag("card_social_sentiment_preview")
                            .clickable(onClick = onOpenSocialSentiment),
                        title = if (isZh) "社交渠道情绪与美股情绪榜" else "Social Sentiment & Leaderboard",
                        trailing = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(if (isZh) "情绪榜" else "Board", style = MaterialTheme.typography.labelMedium, color = colors.accent)
                                Icon(Icons.Rounded.ChevronRight, null, tint = colors.accent, modifier = Modifier.size(18.dp))
                            }
                        },
                    ) {
                        if (snap == null) {
                            Text(
                                text = if (isZh) "点击查看 Reddit / X 美股讨论情绪分布与偏多/偏空 Top 15。" else "Tap to inspect Reddit & X US stock sentiment rankings.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        } else {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                snap.channels.forEach { ch ->
                                    Surface(
                                        modifier = Modifier.weight(1f),
                                        shape = RoundedCornerShape(10.dp),
                                        color = colors.elevated,
                                        border = BorderStroke(1.dp, colors.border),
                                    ) {
                                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Icon(Icons.Rounded.Forum, null, tint = colors.accent, modifier = Modifier.size(14.dp))
                                                Text(if (isZh) ch.labelZh else ch.labelEn, style = MaterialTheme.typography.labelMedium, color = colors.inkPrimary)
                                            }
                                            Text(
                                                text = when (ch.status) {
                                                    SocialChannelStatus.AVAILABLE -> if (isZh) "偏多 ${ch.bullishPct}% · 热度 ${ch.mentionCount7d}" else "Bull ${ch.bullishPct}% · ${ch.mentionCount7d}"
                                                    SocialChannelStatus.KEY_REQUIRED -> if (isZh) "需配置个人 Key" else "Key Required"
                                                    SocialChannelStatus.RATE_LIMITED -> if (isZh) "频控限流" else "Rate Limited"
                                                    SocialChannelStatus.UNAVAILABLE -> if (isZh) "暂不可用" else "Unavailable"
                                                },
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                                maxLines = 1,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            MarketHomeTopTab.WATCHLIST -> {
                // Custom Fund Watchlist Editor (`自定义 | 涨幅↓ | 涨幅↑ | 编辑`)
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SegmentedPillBar(
                            items = WatchlistSortMode.entries,
                            selectedItem = watchlistSort,
                            onSelect = { watchlistSort = it },
                            labelProvider = { m ->
                                when (m) {
                                    WatchlistSortMode.CUSTOM -> if (isZh) "自定义" else "Custom"
                                    WatchlistSortMode.CHANGE_DESC -> if (isZh) "涨幅↓" else "Top ↓"
                                    WatchlistSortMode.CHANGE_ASC -> if (isZh) "涨幅↑" else "Low ↑"
                                }
                            },
                            modifier = Modifier.weight(1f),
                        )
                        OutlinedButton(
                            onClick = { editingWatchlist = !editingWatchlist },
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                        ) {
                            Icon(Icons.Rounded.Edit, null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (editingWatchlist) (if (isZh) "完成" else "Done") else (if (isZh) "编辑" else "Edit"))
                        }
                        IconButton(onClick = { showAddWatchDialog = true }, modifier = Modifier.size(44.dp)) {
                            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "添加自选" else "Add", tint = colors.accent)
                        }
                    }
                }
                val quotaByCode = hubState.qdiiQuotas.associateBy { it.fundCode.uppercase() }
                val estByCode = (hubState.qdiiEstimates + hubState.hotQdiiEstimates).associateBy { it.fundCode.uppercase() }
                val sortedCodes = when (watchlistSort) {
                    WatchlistSortMode.CUSTOM -> proState.customWatchlistCodes
                    WatchlistSortMode.CHANGE_DESC -> proState.customWatchlistCodes.sortedByDescending { estByCode[it]?.estimatedChangeBps ?: Int.MIN_VALUE }
                    WatchlistSortMode.CHANGE_ASC -> proState.customWatchlistCodes.sortedBy { estByCode[it]?.estimatedChangeBps ?: Int.MAX_VALUE }
                }
                items(sortedCodes, key = { it }) { code ->
                    val q = quotaByCode[code]
                    val est = estByCode[code]
                    val isHeld = code in hubState.heldFundCodes
                    val idxInCustom = proState.customWatchlistCodes.indexOf(code)
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, if (isHeld) colors.accentBorder else colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                onOpenKline(code, q?.displayName(isZh) ?: code, if (code.all { it.isDigit() }) "CN_OTC_FUND" else "US")
                            },
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = q?.displayName(isZh) ?: code,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (isHeld) {
                                        StatusPill(text = if (isZh) "已持仓" else "Held", color = colors.accent, backgroundColor = colors.accentSoft)
                                    }
                                }
                                Text(code, style = GildstepType.tabularLabel, color = colors.inkMuted)
                            }
                            if (editingWatchlist) {
                                Row {
                                    IconButton(
                                        onClick = { proVm.moveWatchlistCode(code, moveUp = true) },
                                        enabled = idxInCustom > 0,
                                        modifier = Modifier.size(36.dp),
                                    ) { Icon(Icons.Rounded.ArrowUpward, null, tint = colors.inkSecondary) }
                                    IconButton(
                                        onClick = { proVm.moveWatchlistCode(code, moveUp = false) },
                                        enabled = idxInCustom in 0 until proState.customWatchlistCodes.lastIndex,
                                        modifier = Modifier.size(36.dp),
                                    ) { Icon(Icons.Rounded.ArrowDownward, null, tint = colors.inkSecondary) }
                                    IconButton(
                                        onClick = { proVm.removeWatchlistCode(code) },
                                        modifier = Modifier.size(36.dp),
                                    ) { Icon(Icons.Rounded.Delete, null, tint = colors.statusDanger) }
                                }
                            } else {
                                PnlBadge(bps = est?.estimatedChangeBps)
                            }
                        }
                    }
                }
            }

            MarketHomeTopTab.LIVE_NEWS -> {
                if (hubState.newsflashes.isEmpty()) {
                    item {
                        SectionCard {
                            Text(
                                text = if (isZh) "暂无实时财经快讯，请联网后点击右上角刷新。" else "No live newsflashes yet; tap Refresh online.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                } else {
                    items(hubState.newsflashes, key = { it.id }) { news ->
                        SectionCard(contentPadding = PaddingValues(12.dp)) {
                            Text(
                                text = news.displayTitle,
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "${if (isZh) news.sourceNameZh else news.sourceNameEn} · ${news.publishedAtUtc.take(16).replace('T', ' ')}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkMuted,
                            )
                        }
                    }
                }
            }

            MarketHomeTopTab.FUND_QUOTA -> Unit
        }
    }

    if (showAddWatchDialog) {
        AlertDialog(
            onDismissRequest = { showAddWatchDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "添加基金 / 股票到自选" else "Add to Watchlist", color = colors.inkPrimary) },
            text = {
                OutlinedTextField(
                    value = addWatchCode,
                    onValueChange = { addWatchCode = it },
                    label = { Text(if (isZh) "基金代码或美股代号（如 016532 / QQQ）" else "Fund code or ticker") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        proVm.addWatchlistCode(addWatchCode)
                        addWatchCode = ""
                        showAddWatchDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) { Text(stringResource(R.string.action_save)) }
            },
            dismissButton = {
                TextButton(onClick = { showAddWatchDialog = false }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
}

@Composable
private fun MarketToolTile(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    testTag: String,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier
            .heightIn(min = 74.dp)
            .testTag(testTag)
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(icon, contentDescription = null, tint = colors.accent, modifier = Modifier.size(22.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.inkPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
