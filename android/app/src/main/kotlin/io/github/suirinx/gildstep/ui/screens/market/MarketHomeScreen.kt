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
import androidx.compose.foundation.lazy.itemsIndexed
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
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.Poll
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.TableChart
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.ExtendedSessionState
import io.github.suirinx.gildstep.market.TranslationStatus
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedMarketDataSourcePreference
import io.github.suirinx.gildstep.ui.localizedMarketLabel
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private enum class MarketHomeTopTab {
    OVERVIEW,
    WATCHLIST,
    LIVE_NEWS,
}

private enum class WatchlistSortMode {
    CUSTOM,
    CHANGE_DESC,
    CHANGE_ASC,
}

private enum class WatchlistMetricDisplay {
    TODAY_CHANGE,
    ONE_YEAR_RETURN,
}

private val MARKET_TIME_FMT = DateTimeFormatter.ofPattern("HH:mm")
private val NEWS_LOCAL_TIME_FMT = DateTimeFormatter.ofPattern("MM-dd HH:mm")

/**
 * Round 6 + Addendum A1 & #2 **行情首页 (Market Home)**:
 * - Clean 3-Pill Top Switcher: `市场概览 | 自选 | 快讯` (NO standalone 基金额度 tab!)
 * - Top 3 Major Index Cards (`纳指100`, `标普500`, `道琼斯`) showing real level, daily %, verified 52W drawdown & timestamp
 * - US Extended Session Strip (`美股盘中 / 盘前 / 盘后 / 夜盘 / 休市 / 状态未知`)
 * - 2×3 Market Tools Grid (`月度涨跌`, `美股热力图`, `热门板块`, `市场日历`, `持仓披露`, `事件概率`) — zero truncation!
 * - Unified `美股市场情绪` (`当前 | 近一年走势`) with interactive horizontal scrub crosshair
 * - Empty-by-default `自选` Watchlist with `今日涨跌 | 近一年` display toggle & type-to-match live stock/fund search
 * - Zero Social Sentiment card!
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
    onOpenFindFund: () -> Unit,
    onOpenKline: (symbol: String, name: String, market: String, currency: String) -> Unit,
    privacyMasked: Boolean = false,
) {
    val hubState by marketHubVm.uiState.collectAsStateWithLifecycle()
    val proState by proVm.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current

    var activeTopTab by rememberSaveable { mutableStateOf(MarketHomeTopTab.OVERVIEW) }
    var watchlistSort by rememberSaveable { mutableStateOf(WatchlistSortMode.CUSTOM) }
    var watchlistMetric by rememberSaveable { mutableStateOf(WatchlistMetricDisplay.TODAY_CHANGE) }
    var editingWatchlist by rememberSaveable { mutableStateOf(false) }
    var showAddWatchDialog by rememberSaveable { mutableStateOf(false) }
    var showDataSourceDialog by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        if (proState.extendedUsQuotes.isEmpty()) {
            proVm.refreshIndicesAndOvernight()
        }
        if (proState.sentimentCockpit.isEmpty() && !proState.isLoadingSentimentCockpit) {
            proVm.loadSentimentCockpit()
        }
        if (proState.watchlistEntries.isNotEmpty() && proState.watchlistQuotesBySymbol.isEmpty()) {
            proVm.refreshWatchlistQuotes()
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

        // Clean 3-Pill Top Switcher: 市场概览 | 自选 | 快讯
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SegmentedPillBar(
                    items = MarketHomeTopTab.entries,
                    selectedItem = activeTopTab,
                    onSelect = { activeTopTab = it },
                    labelProvider = { tab ->
                        when (tab) {
                            MarketHomeTopTab.OVERVIEW -> if (isZh) "市场概览" else "Market"
                            MarketHomeTopTab.WATCHLIST -> if (isZh) "自选" else "Watchlist"
                            MarketHomeTopTab.LIVE_NEWS -> if (isZh) "快讯" else "News"
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = colors.elevated,
                    border = BorderStroke(1.dp, colors.accentBorder),
                    modifier = Modifier
                        .heightIn(min = 38.dp)
                        .testTag("btn_market_quick_source")
                        .clickable { showDataSourceDialog = true },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = localizedMarketDataSourcePreference(proState.marketDataSourcePreference, isZh),
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.accent,
                            maxLines = 1,
                        )
                    }
                }
                IconButton(
                    onClick = {
                        marketHubVm.refreshLive()
                        proVm.refreshIndicesAndOvernight()
                        proVm.loadSentimentCockpit()
                        proVm.refreshWatchlistQuotes()
                    },
                    modifier = Modifier.size(44.dp),
                ) {
                    Icon(Icons.Rounded.Refresh, contentDescription = if (isZh) "刷新" else "Refresh", tint = colors.accent)
                }
            }
        }

        when (activeTopTab) {
            MarketHomeTopTab.OVERVIEW -> {
                // Layer 1: Top 3 Major Index Cards (`纳指100`, `标普500`, `道琼斯`) w/ level, change %, verified 52W drawdown & timestamp
                item {
                    val top3Codes = listOf("NDX", "SPX", "DJI")
                    val idxByCode = proState.categorizedIndices.associateBy { it.code.uppercase() }
                    val hubByCode = hubState.majorIndices.associateBy { it.code.uppercase() }
                    val latestFetchedTime = top3Codes
                        .mapNotNull { idxByCode[it]?.fetchedAtUtc }
                        .maxOrNull()
                        ?.let { formatUtcToLocalTime(it) }

                    SectionCard(
                        title = if (isZh) "全球核心市场指数" else "Major Market Indices",
                        subtitle = latestFetchedTime?.let {
                            if (isZh) "最近更新 $it · 点击查看全部指数" else "Updated $it · Tap for all indices"
                        },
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
                                val levelNum: Double? = dirItem?.lastPrice
                                    ?: hubItem?.takeIf { it.isLive && it.priceScaled > 0L }?.let { it.priceScaled / 1_000_000.0 }
                                val changeBps = dirItem?.changeBps ?: hubItem?.takeIf { it.isLive }?.changeBps
                                val ddBps = when {
                                    dirItem != null && dirItem.peak52wVerified -> dirItem.drawdown52wBps
                                    hubItem != null && hubItem.isLive && hubItem.peak52wVerified -> hubItem.drawdownFromPeakBps
                                    else -> null
                                }
                                Surface(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clickable(onClick = onOpenIndicesDirectory),
                                    shape = RoundedCornerShape(12.dp),
                                    color = colors.elevated,
                                    border = BorderStroke(1.dp, colors.border),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 10.dp),
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Text(
                                            text = title,
                                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = levelNum?.let { String.format(Locale.US, "%,.2f", it) } ?: "—",
                                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.Bold),
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                        )
                                        PnlBadge(bps = changeBps)
                                        Text(
                                            text = ddBps?.let {
                                                if (isZh) "距高点 ${PrivacyFormatters.formatReturnBps(it)}" else "52W ${PrivacyFormatters.formatReturnBps(it)}"
                                            } ?: if (isZh) "52周高点 —" else "52W —",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }

                        // US Extended / Overnight Session Strip
                        val qqqExt = proState.extendedUsQuotes["QQQ"]
                        val ndxSession = idxByCode["NDX"]?.sessionState ?: qqqExt?.sessionState ?: ExtendedSessionState.UNKNOWN
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StatusPill(
                                text = if (isZh) ndxSession.labelZh else ndxSession.labelEn,
                                color = colors.accent,
                                backgroundColor = colors.accentSoft,
                            )
                            val extText = when {
                                qqqExt == null -> if (isZh) "QQQ 参考待联网" else "QQQ pending"
                                qqqExt.postMarketChangeBps != null -> "QQQ ${if (isZh) "盘后" else "Post"} ${PrivacyFormatters.formatReturnBps(qqqExt.postMarketChangeBps)}"
                                qqqExt.preMarketChangeBps != null -> "QQQ ${if (isZh) "盘前" else "Pre"} ${PrivacyFormatters.formatReturnBps(qqqExt.preMarketChangeBps)}"
                                qqqExt.degradedFromOvernight -> if (isZh) "夜盘源未开放，展示最近收盘参考" else "Overnight unavailable; showing latest close"
                                else -> "QQQ ${qqqExt.regularChangeBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "—"}"
                            }
                            Text(
                                text = extText,
                                style = GildstepType.tabularLabel,
                                color = colors.inkSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                // Layer 2: 2×3 Market Tools Grid (concise crisp labels — ZERO ellipsis!)
                item {
                    SectionCard(
                        modifier = Modifier.testTag("grid_market_tools_2x3"),
                        title = if (isZh) "行情研究工具" else "Market Research Suite",
                        trailing = {
                            Text(
                                text = if (isZh) "添持仓 >" else "Add Holding >",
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
                                    title = if (isZh) "月度涨跌" else "Monthly Grid",
                                    subtitle = if (isZh) "纳指·标普历史" else "NDX & SPX history",
                                    onClick = onOpenXndxMatrix,
                                    testTag = "tool_market_xndx",
                                    modifier = Modifier.weight(1f),
                                )
                                MarketToolTile(
                                    icon = Icons.Rounded.GridView,
                                    title = if (isZh) "美股热力图" else "US Heatmap",
                                    subtitle = if (isZh) "市值·持仓视图" else "Cap & holdings",
                                    onClick = onOpenUsHeatmap,
                                    testTag = "tool_market_heatmap",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketToolTile(
                                    icon = Icons.Rounded.LocalFireDepartment,
                                    title = if (isZh) "热门板块" else "Hot Sectors",
                                    subtitle = if (isZh) "AI·芯片·云主题" else "Sector themes",
                                    onClick = onOpenHotConcepts,
                                    testTag = "tool_market_concepts",
                                    modifier = Modifier.weight(1f),
                                )
                                MarketToolTile(
                                    icon = Icons.Rounded.CalendarMonth,
                                    title = if (isZh) "市场日历" else "Calendar",
                                    subtitle = if (isZh) "宏观·财报日程" else "Macro & earnings",
                                    onClick = onOpenCalendar,
                                    testTag = "tool_market_calendar",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                MarketToolTile(
                                    icon = Icons.Rounded.AccountBalance,
                                    title = if (isZh) "持仓披露" else "Disclosures",
                                    subtitle = if (isZh) "13F·高管·议员" else "13F · Form 4 · PTR",
                                    onClick = onOpenDisclosures,
                                    testTag = "tool_market_disclosures",
                                    modifier = Modifier.weight(1f),
                                )
                                MarketToolTile(
                                    icon = Icons.Rounded.Poll,
                                    title = if (isZh) "事件概率" else "Predictions",
                                    subtitle = if (isZh) "宏观事件赔率" else "Read-only odds",
                                    onClick = onOpenPredictions,
                                    testTag = "tool_market_predictions",
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }

                // Layer 3: 美股市场情绪 · 8 维监测台 (CNN / VIX / VIX期限 / SKEW / HYG/TLT / 10Y / 标普200D / 加密恐贪)
                item {
                    FearGreedWithTrendCard(
                        currentSnapshot = hubState.fearGreed,
                        trendResult = proState.fearGreedTrend,
                        isLoadingTrend = proState.isLoadingSentimentCockpit || proState.isLoadingFearGreedTrend,
                        hideTrendCharts = hideTrendCharts,
                        onRequestLoadTrend = { proVm.loadSentimentCockpit() },
                        sentimentCockpit = proState.sentimentCockpit,
                    )
                }
            }

            MarketHomeTopTab.WATCHLIST -> {
                // Empty-by-default Custom Watchlist (`自定义 | 涨幅↓ | 涨幅↑` + `今日涨跌 | 近一年` + live type-to-match add)
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
                            if (proState.watchlistEntries.isNotEmpty()) {
                                OutlinedButton(
                                    onClick = { editingWatchlist = !editingWatchlist },
                                    shape = RoundedCornerShape(10.dp),
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                ) {
                                    Icon(Icons.Rounded.Edit, null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(if (editingWatchlist) (if (isZh) "完成" else "Done") else (if (isZh) "编辑" else "Edit"))
                                }
                            }
                            IconButton(
                                onClick = {
                                    proVm.onWatchlistSearchQueryChanged("")
                                    showAddWatchDialog = true
                                },
                                modifier = Modifier
                                    .size(44.dp)
                                    .testTag("btn_add_watchlist"),
                            ) {
                                Icon(Icons.Rounded.Add, contentDescription = if (isZh) "添加自选" else "Add", tint = colors.accent)
                            }
                        }
                        if (proState.watchlistEntries.isNotEmpty()) {
                            SegmentedPillBar(
                                items = WatchlistMetricDisplay.entries,
                                selectedItem = watchlistMetric,
                                onSelect = { watchlistMetric = it },
                                labelProvider = { m ->
                                    when (m) {
                                        WatchlistMetricDisplay.TODAY_CHANGE -> if (isZh) "今日涨跌" else "Daily %"
                                        WatchlistMetricDisplay.ONE_YEAR_RETURN -> if (isZh) "近一年" else "1Y Return"
                                    }
                                },
                            )
                        }
                    }
                }

                if (proState.watchlistEntries.isEmpty()) {
                    item {
                        SectionCard(
                            title = if (isZh) "暂无自选标的" else "Your Watchlist Is Empty",
                            subtitle = if (isZh) "可按代码或名称实时搜索并添加股票、ETF 或基金，系统绝不预置推荐列表。" else "Search live by ticker or name to add stocks, ETFs, or funds.",
                        ) {
                            Button(
                                onClick = {
                                    proVm.onWatchlistSearchQueryChanged("")
                                    showAddWatchDialog = true
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_empty_watchlist_add"),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Icon(Icons.Rounded.Search, null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(if (isZh) "搜索添加自选股票 / 基金" else "Search & Add Stock / Fund")
                            }
                        }
                    }
                } else {
                    val quotaByCode = hubState.qdiiQuotas.associateBy { it.fundCode.uppercase() }
                    val estByCode = (hubState.qdiiEstimates + hubState.hotQdiiEstimates).associateBy { it.fundCode.uppercase() }

                    fun displayChangeBps(market: String, code: String): Int? {
                        val upper = code.uppercase()
                        val wlKey = Round5ProViewModel.watchlistKey(market, upper)
                        return when (watchlistMetric) {
                            WatchlistMetricDisplay.TODAY_CHANGE -> {
                                proState.watchlistQuotesBySymbol[wlKey]?.changeBps
                                    ?: proState.watchlistQuotesBySymbol[upper]?.changeBps
                                    ?: (if (market.equals("US", ignoreCase = true)) proState.extendedUsQuotes[upper]?.regularChangeBps else null)
                                    ?: estByCode[upper]?.takeIf { it.dataQuality != DataQuality.UNAVAILABLE }?.estimatedChangeBps
                            }
                            WatchlistMetricDisplay.ONE_YEAR_RETURN -> {
                                quotaByCode[upper]?.takeIf { it.return1YVerified }?.oneYearReturnBps
                            }
                        }
                    }

                    fun displayLivePriceText(market: String, code: String, currency: String): String? {
                        val upper = code.uppercase()
                        val wlKey = Round5ProViewModel.watchlistKey(market, upper)
                        val wl = proState.watchlistQuotesBySymbol[wlKey] ?: proState.watchlistQuotesBySymbol[upper]
                        if (wl != null && wl.priceScaled > 0L) {
                            return "${MoneyMath.currencySymbol(wl.currency)}${MoneyMath.formatDisplayPrice(wl.priceScaled)}"
                        }
                        val ext = if (market.equals("US", ignoreCase = true)) {
                            proState.extendedUsQuotes[upper]?.regularPrice?.takeIf { it > 0.0 }
                        } else null
                        if (ext != null) {
                            return "${MoneyMath.currencySymbol(currency)}${String.format(Locale.US, "%.2f", ext)}"
                        }
                        return null
                    }

                    val sortedEntries = when (watchlistSort) {
                        WatchlistSortMode.CUSTOM -> proState.watchlistEntries
                        WatchlistSortMode.CHANGE_DESC -> proState.watchlistEntries.sortedByDescending { displayChangeBps(it.market, it.symbol) ?: Int.MIN_VALUE }
                        WatchlistSortMode.CHANGE_ASC -> proState.watchlistEntries.sortedBy { displayChangeBps(it.market, it.symbol) ?: Int.MAX_VALUE }
                    }

                    itemsIndexed(sortedEntries, key = { idx, entry -> "${entry.market}_${entry.symbol}_$idx" }) { _, entry ->
                        val code = entry.symbol.uppercase()
                        val q = quotaByCode[code]
                        val isHeld = code in hubState.heldFundCodes
                        val idxInCustom = proState.watchlistEntries.indexOfFirst {
                            it.symbol.equals(code, ignoreCase = true) && it.market.equals(entry.market, ignoreCase = true)
                        }
                        // P1 #10: In Privacy Mask mode, NEVER display user-customized local watchlist names or held badges!
                        val titleName = if (privacyMasked) {
                            q?.displayName(isZh)?.takeIf { it.isNotBlank() } ?: code
                        } else {
                            entry.name.takeIf { it.isNotBlank() && !it.equals(code, ignoreCase = true) }
                                ?: q?.displayName(isZh)
                                ?: code
                        }
                        val bps = displayChangeBps(entry.market, code)

                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = colors.card,
                            border = BorderStroke(1.dp, if (isHeld && !privacyMasked) colors.accentBorder else colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    onOpenKline(code, if (privacyMasked) code else titleName, entry.market, entry.currency)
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
                                            text = if (privacyMasked && isHeld) io.github.suirinx.gildstep.domain.PrivacyFormatters.PRIVACY_MASK else titleName,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                        if (isHeld && !privacyMasked) {
                                            StatusPill(text = if (isZh) "已持仓" else "Held", color = colors.accent, backgroundColor = colors.accentSoft)
                                        }
                                    }
                                    Text(
                                        text = "${if (privacyMasked && isHeld) io.github.suirinx.gildstep.domain.PrivacyFormatters.PRIVACY_MASK else code} · ${localizedMarketLabel(entry.market, isZh)} · ${entry.currency}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                if (editingWatchlist) {
                                    Row {
                                        IconButton(
                                            onClick = { proVm.moveWatchlistCode(code, moveUp = true, market = entry.market) },
                                            enabled = idxInCustom > 0,
                                            modifier = Modifier.size(36.dp),
                                        ) { Icon(Icons.Rounded.ArrowUpward, null, tint = colors.inkSecondary) }
                                        IconButton(
                                            onClick = { proVm.moveWatchlistCode(code, moveUp = false, market = entry.market) },
                                            enabled = idxInCustom in 0 until proState.watchlistEntries.lastIndex,
                                            modifier = Modifier.size(36.dp),
                                        ) { Icon(Icons.Rounded.ArrowDownward, null, tint = colors.inkSecondary) }
                                        IconButton(
                                            onClick = { proVm.removeWatchlistCode(code, market = entry.market) },
                                            modifier = Modifier.size(36.dp),
                                        ) { Icon(Icons.Rounded.Delete, null, tint = colors.statusDanger) }
                                    }
                                } else {
                                    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        displayLivePriceText(entry.market, code, entry.currency)?.let { pxText ->
                                            Text(
                                                text = pxText,
                                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                            )
                                        }
                                        PnlBadge(bps = bps)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            MarketHomeTopTab.LIVE_NEWS -> {
                if (hubState.isLoadingNews && hubState.newsflashes.isEmpty()) {
                    item {
                        SectionCard {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent)
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = if (isZh) "正在拉取近 48 小时 7×24 实时财经快讯…" else "Loading live 48h financial wire…",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                } else if (hubState.newsflashes.isEmpty()) {
                    item {
                        SectionCard {
                            Text(
                                text = if (isZh) "近 48 小时暂无实时财经快讯，请联网后点击右上角刷新。" else "No live 48h newsflashes yet; tap Refresh online.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                } else {
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isZh) "近 48 小时 7×24 实时快讯 (${hubState.newsflashes.size})" else "Last 48h Live Wire (${hubState.newsflashes.size})",
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkSecondary,
                            )
                            StatusPill(
                                text = if (isZh) "新浪 · 东财 · Yahoo" else "Sina · EM · Yahoo",
                                color = colors.accent,
                                backgroundColor = colors.accentSoft,
                            )
                        }
                    }
                    itemsIndexed(hubState.newsflashes, key = { idx, news -> "${news.id}_$idx" }) { _, news ->
                        val expanded = news.id in hubState.expandedOriginalNewsIds
                        SectionCard(contentPadding = PaddingValues(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "${if (isZh) news.sourceNameZh else news.sourceNameEn} · ${formatNewsLocalTime(news.publishedAtUtc)}",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkMuted,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (news.titleStatus != TranslationStatus.NATIVE) {
                                    val (stLabel, stFg, stBg) = when (news.titleStatus) {
                                        TranslationStatus.TRANSLATED, TranslationStatus.CACHED, TranslationStatus.L1_TEMPLATE ->
                                            Triple(if (isZh) "已翻译" else "Translated", colors.statusOk, colors.statusOkSoft)
                                        TranslationStatus.UNTRANSLATED ->
                                            Triple(if (isZh) "原文" else "Original", colors.inkMuted, colors.elevated)
                                        TranslationStatus.NATIVE ->
                                            Triple("", colors.inkMuted, colors.elevated)
                                    }
                                    if (stLabel.isNotEmpty()) {
                                        StatusPill(text = stLabel, color = stFg, backgroundColor = stBg)
                                    }
                                }
                            }
                            Spacer(modifier = Modifier.height(5.dp))
                            Text(
                                text = news.displayTitle,
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                            )
                            if (news.displaySummary.isNotBlank() && news.displaySummary != news.displayTitle) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = news.displaySummary,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                    maxLines = if (expanded) 12 else 3,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (news.hasOriginalToggle) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = if (expanded) {
                                        if (isZh) "收起原文" else "Hide Original"
                                    } else {
                                        if (isZh) "查看原文" else "Show Original"
                                    },
                                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.accent,
                                    modifier = Modifier.clickable { marketHubVm.toggleOriginalNews(news.id) },
                                )
                                if (expanded) {
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Surface(
                                        shape = RoundedCornerShape(8.dp),
                                        color = colors.elevated,
                                        border = BorderStroke(1.dp, colors.border),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                            Text(news.originalTitle, style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                                            if (news.originalSummary.isNotBlank() && news.originalSummary != news.originalTitle) {
                                                Text(news.originalSummary, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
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
    }

    // Type-to-Match Live Stock & Fund Search Dialog (ZERO bare pre-listed recommendations before typing!)
    if (showAddWatchDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = {
                showAddWatchDialog = false
                proVm.onWatchlistSearchQueryChanged("")
            },
            containerColor = colors.card,
            title = { Text(if (isZh) "搜索添加自选标的" else "Search & Add to Watchlist", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = proState.watchlistSearchQuery,
                        onValueChange = { proVm.onWatchlistSearchQueryChanged(it) },
                        label = { Text(if (isZh) "股票 / ETF / 基金代码或名称" else "Ticker, fund code or name") },
                        leadingIcon = { Icon(Icons.Rounded.Search, null, tint = colors.inkMuted) },
                        trailingIcon = {
                            if (proState.isSearchingWatchlist) {
                                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.accent)
                            }
                        },
                        visualTransformation = if (privacyMasked) PasswordVisualTransformation() else VisualTransformation.None,
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_watchlist_search"),
                    )
                    val trimmed = proState.watchlistSearchQuery.trim()
                    if (trimmed.isEmpty()) {
                        Text(
                            text = if (isZh) {
                                "输入股票、ETF 或基金代码/名称（如 QQQ、NVDA、513100、016532），下方将实时匹配结果。"
                            } else {
                                "Type a stock, ETF, or fund symbol/name to see live matches below."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else if (proState.watchlistSearchResults.isEmpty() && !proState.isSearchingWatchlist) {
                        Text(
                            text = if (isZh) "未找到匹配标的，请检查代码或开启联网搜索。" else "No matches found.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                            border = BorderStroke(1.dp, colors.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(max = 260.dp),
                        ) {
                            LazyColumn {
                                val resultsVersion = proState.watchlistSearchResultsVersion
                                val isResultsFresh = resultsVersion == proState.watchlistSearchQueryVersion
                                val dedupedWatchResults = if (isResultsFresh) {
                                    proState.watchlistSearchResults
                                        .distinctBy { "${it.market.trim().uppercase()}_${it.symbol.trim().uppercase()}" }
                                        .take(10)
                                } else {
                                    emptyList()
                                }
                                itemsIndexed(dedupedWatchResults, key = { idx, res -> "${res.market}_${res.symbol}_${resultsVersion}_$idx" }) { _, res ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable(enabled = isResultsFresh) {
                                                if (proVm.uiState.value.watchlistSearchQueryVersion == resultsVersion) {
                                                    proVm.addWatchlistItem(res)
                                                    showAddWatchDialog = false
                                                }
                                            }
                                            .padding(horizontal = 12.dp, vertical = 10.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = if (privacyMasked && res.isLocalHolding) "****" else res.displayName(isZh),
                                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = if (privacyMasked && res.isLocalHolding) {
                                                    "**** · ${localizedMarketLabel(res.market, isZh)} · ${res.currency}"
                                                } else {
                                                    "${res.symbol} · ${localizedMarketLabel(res.market, isZh)} · ${res.currency}"
                                                },
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                            )
                                        }
                                        Text(
                                            text = if (isZh) "+ 自选" else "+ Watch",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = colors.accent,
                                        )
                                    }
                                    HorizontalDivider(color = colors.border)
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showAddWatchDialog = false
                        proVm.onWatchlistSearchQueryChanged("")
                    },
                ) {
                    Text(stringResource(R.string.action_close), color = colors.accent)
                }
            },
        )
    }
    // Quick Data Source Switcher + Live 6-Source Connectivity Probe Dialog
    if (showDataSourceDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showDataSourceDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "首选行情来源" else "Preferred quote source", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = if (isZh) "首选来源暂时不可用时，会尝试其他可用来源。" else "If your preferred source is unavailable, we’ll try another one.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    SegmentedPillBar(
                        items = MarketDataSourcePreference.entries,
                        selectedItem = proState.marketDataSourcePreference,
                        onSelect = { pref ->
                            proVm.setMarketDataSourcePreference(pref)
                            marketHubVm.refreshLive()
                        },
                        labelProvider = { localizedMarketDataSourcePreference(it, isZh) },
                    )
                    OutlinedButton(
                        onClick = { proVm.runMarketSourceProbes() },
                        enabled = !proState.isProbingSources,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        if (proState.isProbingSources) {
                            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.accent)
                            Spacer(modifier = Modifier.width(6.dp))
                        }
                        Text(if (isZh) "检查各来源的连接速度" else "Check connection speeds")
                    }
                    if (proState.marketSourceProbes.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                            proState.marketSourceProbes.forEach { probe ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (isZh) probe.labelZh else probe.labelEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkPrimary,
                                        modifier = Modifier.weight(1f),
                                    )
                                    StatusPill(
                                        text = if (isZh) probe.detailZh else probe.detailEn,
                                        color = if (probe.ok) colors.statusOk else colors.statusDanger,
                                        backgroundColor = if (probe.ok) colors.statusOkSoft else colors.statusDangerSoft,
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showDataSourceDialog = false }) {
                    Text(stringResource(R.string.action_close), color = colors.accent)
                }
            },
        )
    }
}

private fun formatUtcToLocalTime(isoUtc: String): String? =
    runCatching {
        Instant.parse(isoUtc).atZone(ZoneId.systemDefault()).format(MARKET_TIME_FMT)
    }.getOrNull()

private fun formatNewsLocalTime(isoUtc: String): String =
    runCatching {
        Instant.parse(isoUtc).atZone(ZoneId.systemDefault()).format(NEWS_LOCAL_TIME_FMT)
    }.getOrElse { isoUtc.take(16).replace('T', ' ') }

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
            .heightIn(min = 76.dp)
            .testTag(testTag)
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            Icon(icon, contentDescription = null, tint = colors.accent, modifier = Modifier.size(21.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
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
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
