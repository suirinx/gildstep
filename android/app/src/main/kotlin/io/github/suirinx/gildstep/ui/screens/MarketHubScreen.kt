package io.github.suirinx.gildstep.ui.screens

import android.content.Intent
import android.provider.CalendarContract
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.analytics.HeatmapTile
import io.github.suirinx.gildstep.domain.analytics.HoldingChangeTag
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEventKind
import io.github.suirinx.gildstep.domain.analytics.MarketHolidayStatus
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.OfficialNavStatus
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.market.TranslationStatus
import io.github.suirinx.gildstep.ui.components.DcaBacktestWorkbenchCard
import io.github.suirinx.gildstep.ui.components.FearGreedGaugeCard
import io.github.suirinx.gildstep.ui.components.HotConceptThemesCard
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.MonthlyReturnsMatrixCard
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.PublicQuoteKlineCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.UsIndicesAndFuturesReferenceCard
import io.github.suirinx.gildstep.ui.components.UsSectorHeatmapCard
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedMarketLabel
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.CalendarCategoryFilter
import io.github.suirinx.gildstep.viewmodel.DisclosureSubTab
import io.github.suirinx.gildstep.viewmodel.HeatmapMetricMode
import io.github.suirinx.gildstep.viewmodel.HeatmapViewMode
import io.github.suirinx.gildstep.viewmodel.MarketHubSection
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

/**
 * Wave C **行情与研究 (Market & Research Hub)**:
 * 1. Major Indices + 52W Peak Drawdown + 5-Market Exchange Session/Holiday Strip + Portfolio/Sector Heatmap (C04)
 * 2. QDII/OTC Multi-Session Reference Estimates (strictly isolated `isOfficialNav = false`) + Deviation Review (C01+C07) + QDII Quota Board (C08)
 * 3. Fund Top-10 Disclosures QoQ Diff + Recursive Look-Through + Multi-Fund Overlap Matrix + Fund Discovery (C02+C03+C09)
 * 4. Institutional 13F & Public Disclosures
 * 5. Market Calendar with "与我相关" toggle + 1-tap Android `CalendarContract.Events` export (C11)
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun MarketHubScreen(
    viewModel: MarketHubViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onSelectSymbolForQuickRecord: (symbol: String, name: String, market: String, currency: String, livePriceText: String?) -> Unit = { _, _, _, _, _ -> },
    onOpenBrokerConnect: () -> Unit = {},
    embeddedInMainTabs: Boolean = false,
    onOpenFundQuota: () -> Unit = {},
    onOpenFindFund: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val isZh = isChineseLocale()
    var showHotQdiiLeaderboard by rememberSaveable { mutableStateOf(false) }
    var expandedBasketFundCode by rememberSaveable { mutableStateOf<String?>(null) }
    var editingDisclosure by rememberSaveable { mutableStateOf<String?>(null) }
    var editDisclosurePeriod by rememberSaveable { mutableStateOf("2026Q4") }
    var editDisclosureText by rememberSaveable { mutableStateOf("") }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_market_hub"),
        containerColor = colors.canvas,
        contentWindowInsets = if (embeddedInMainTabs) WindowInsets(0, 0, 0, 0) else WindowInsets.safeDrawing,
        topBar = {
            if (!embeddedInMainTabs) {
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
                    title = { Text(if (isZh) "行情与研究" else "Market & Research Hub") },
                    actions = {
                        IconButton(
                            onClick = onOpenBrokerConnect,
                            modifier = Modifier
                                .size(48.dp)
                                .testTag("btn_market_hub_brokers"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.AccountBalance,
                                contentDescription = if (isZh) "券商直连" else "Broker Connect",
                                tint = colors.accent,
                            )
                        }
                        IconButton(
                            onClick = { viewModel.refreshLive() },
                            enabled = !state.isRefreshing,
                            modifier = Modifier.size(48.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = if (isZh) "刷新" else "Refresh",
                                tint = colors.accent,
                            )
                        }
                    },
                )
            }
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // High-visibility Market Quick Action Strip (Entry #2 for 基金额度 + 4-in-1 找基金 + Refresh)
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        onClick = onOpenFundQuota,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 44.dp)
                            .testTag("btn_market_open_fund_quota"),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 8.dp),
                        border = BorderStroke(1.dp, colors.accentBorder),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                    ) {
                        Text(if (isZh) "基金额度" else "Quotas", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    OutlinedButton(
                        onClick = onOpenFindFund,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 44.dp)
                            .testTag("btn_market_open_find_fund"),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 8.dp),
                        border = BorderStroke(1.dp, colors.borderStrong),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
                    ) {
                        Text(if (isZh) "找基金" else "Find Fund", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(
                        onClick = { viewModel.refreshLive() },
                        enabled = !state.isRefreshing,
                        modifier = Modifier.size(44.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = if (isZh) "刷新" else "Refresh",
                            tint = colors.accent,
                        )
                    }
                }
            }
            if (state.isRefreshing) {
                item {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = colors.accent,
                        trackColor = colors.elevated,
                    )
                }
            }

            // Section Selector
            item {
                SegmentedPillBar(
                    items = MarketHubSection.entries,
                    selectedItem = state.activeSection,
                    onSelect = { viewModel.selectSection(it) },
                    labelProvider = { sec ->
                        when (sec) {
                            MarketHubSection.INDICES_AND_HEATMAP -> if (isZh) "大盘·热力图" else "Indices & Map"
                            MarketHubSection.QUOTES_AND_KLINE -> if (isZh) "行情·K线" else "Quotes & K-Line"
                            MarketHubSection.LIVE_NEWS -> if (isZh) "实时快讯" else "Live News"
                            MarketHubSection.QDII_ESTIMATE_AND_QUOTA -> if (isZh) "QDII估值·限额" else "QDII & Quotas"
                            MarketHubSection.FUND_OVERLAP_AND_DISCOVERY -> if (isZh) "基金穿透·重合" else "Fund Overlap"
                            MarketHubSection.DISCLOSURES_13F -> if (isZh) "机构13F·公告" else "13F & Filings"
                            MarketHubSection.CALENDAR -> if (isZh) "财经日历" else "Calendar"
                            MarketHubSection.DCA_BACKTEST -> if (isZh) "定投回测" else "DCA Backtest"
                        }
                    },
                )
            }

            when (state.activeSection) {
                MarketHubSection.INDICES_AND_HEATMAP -> {
                    // 5-Market Exchange Session & Holiday Strip
                    if (state.marketStatuses.isNotEmpty()) {
                        item {
                            SectionCard(title = if (isZh) "全球主要市场交易状态" else "Global Exchange Sessions") {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    state.marketStatuses.forEach { st ->
                                        Surface(
                                            modifier = Modifier.weight(1f),
                                            shape = RoundedCornerShape(10.dp),
                                            color = if (st.isOpenNow) colors.statusOkSoft else colors.elevated,
                                            border = BorderStroke(
                                                1.dp,
                                                if (st.isOpenNow) colors.statusOk.copy(alpha = 0.45f) else colors.border,
                                            ),
                                        ) {
                                            Column(
                                                modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp),
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                            ) {
                                                Text(
                                                    text = st.market,
                                                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                                    color = colors.inkPrimary,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                )
                                                Text(
                                                    text = compactExchangeSessionPillLabel(st, isZh),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = if (st.isOpenNow) colors.statusOk else colors.inkMuted,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Round 4 G1: 6-cell US Indices & Index Futures Reference Strip
                    if (state.majorIndices.isNotEmpty() || state.usIndexFutures.isNotEmpty()) {
                        item {
                            UsIndicesAndFuturesReferenceCard(
                                majorIndices = state.majorIndices,
                                futuresQuotes = state.usIndexFutures,
                                isZh = isZh,
                                onOpenIndexKline = { sym, nameZh, nameEn ->
                                    viewModel.selectChartSymbol(
                                        symbol = sym,
                                        nameZh = nameZh,
                                        nameEn = nameEn,
                                        market = "US",
                                        currency = "USD",
                                        switchToTab = true,
                                    )
                                },
                            )
                        }
                    }

                    // Round 4 G5: Market Fear & Greed Sentiment Semicircle Gauge (0–100)
                    state.fearGreed?.let { fg ->
                        item {
                            FearGreedGaugeCard(snapshot = fg, isZh = isZh)
                        }
                    }

                    // 11 Major Indices + 52-Week Peak Drawdown (tap any row -> open live K-line!)
                    item {
                        SectionCard(
                            title = if (isZh) "全球主要指数与距高点回撤" else "Major Indices & Drawdown from 52W Peak",
                            subtitle = if (isZh) "点击任意指数直接查看公网免费实时行情与 K 线" else "Tap any index for free public live quotes & K-line",
                        ) {
                            state.majorIndices.forEachIndexed { idx, index ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                val idxMarket = if (index.market.equals("CN", ignoreCase = true)) "CN_A" else index.market
                                val idxCurrency = when (idxMarket.uppercase()) {
                                    "CN_A", "CN" -> "CNY"
                                    "HK" -> "HKD"
                                    "JP" -> "JPY"
                                    "KR" -> "KRW"
                                    else -> "USD"
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable {
                                            viewModel.selectChartSymbol(
                                                symbol = index.code,
                                                nameZh = index.nameZh,
                                                nameEn = index.nameEn,
                                                market = idxMarket,
                                                currency = idxCurrency,
                                                switchToTab = true,
                                            )
                                        }
                                        .padding(vertical = 2.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (isZh) "${index.nameZh} (${index.code})" else "${index.nameEn} (${index.code})",
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                         Text(
                                             text = if (isZh) {
                                                 val peakPrefix = if (index.peak52wVerified) "距52周高点 " else "距日内高点 "
                                                 "$peakPrefix${PrivacyFormatters.formatReturnBps(index.drawdownFromPeakBps)} · ${index.sessionStatusZh}"
                                             } else {
                                                 val peakPrefix = if (index.peak52wVerified) "From 52W peak " else "From day high "
                                                 "$peakPrefix${PrivacyFormatters.formatReturnBps(index.drawdownFromPeakBps)} · ${index.sessionStatusEn}"
                                             },
                                             style = GildstepType.tabularLabel,
                                             color = colors.inkMuted,
                                         )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            text = formatIndexLevel2dp(index.priceScaled),
                                            style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                        )
                                        Spacer(modifier = Modifier.height(2.dp))
                                        PnlBadge(bps = index.changeBps)
                                    }
                                }
                            }
                        }
                    }

                    // Round 4 G3: 80+ US Stock Sector Heatmap (tapping any tile opens live public K-line!)
                    if (state.usHeatmapTiles.isNotEmpty()) {
                        item {
                            UsSectorHeatmapCard(
                                tiles = state.usHeatmapTiles,
                                selectedCategory = state.selectedUsHeatmapCategory,
                                sessionMode = state.usHeatmapSessionMode,
                                isZh = isZh,
                                onSelectCategory = { viewModel.setUsHeatmapCategory(it) },
                                onSelectSessionMode = { viewModel.setUsHeatmapSessionMode(it) },
                                onTapStockTile = { sym, officialName ->
                                    viewModel.selectChartSymbol(
                                        symbol = sym,
                                        nameZh = officialName,
                                        nameEn = officialName,
                                        market = "US",
                                        currency = "USD",
                                        switchToTab = true,
                                    )
                                },
                            )
                        }
                    }

                    // Round 4 G4: 10 Hot US Concept Themes + Nasdaq-100 / S&P 500 Monthly Returns Matrix
                    if (state.hotConceptThemes.isNotEmpty()) {
                        item {
                            HotConceptThemesCard(
                                themes = state.hotConceptThemes,
                                isZh = isZh,
                                onTapConstituent = { sym, officialName ->
                                    viewModel.selectChartSymbol(
                                        symbol = sym,
                                        nameZh = officialName,
                                        nameEn = officialName,
                                        market = "US",
                                        currency = "USD",
                                        switchToTab = true,
                                    )
                                },
                            )
                        }
                    }

                    item {
                        MonthlyReturnsMatrixCard(
                            selectedSymbol = state.selectedMonthlyMatrixSymbol,
                            matrix = state.monthlyReturnsMatrixBySymbol[state.selectedMonthlyMatrixSymbol],
                            isZh = isZh,
                            onSelectSymbol = { viewModel.selectMonthlyMatrixSymbol(it) },
                        )
                    }

                    // Interactive Portfolio & Sector Heatmap
                    item {
                        SectionCard(
                            title = if (isZh) "组合与行业热力图" else "Portfolio & Sector Heatmap",
                        ) {
                            SegmentedPillBar(
                                items = HeatmapViewMode.entries,
                                selectedItem = state.heatmapMode,
                                onSelect = { viewModel.setHeatmapMode(it) },
                                labelProvider = { m ->
                                    when (m) {
                                        HeatmapViewMode.PORTFOLIO_DIRECT -> if (isZh) "直接持仓" else "Direct"
                                        HeatmapViewMode.PORTFOLIO_LOOKTHROUGH -> if (isZh) "基金穿透" else "Look-Through"
                                        HeatmapViewMode.MARKET_SECTORS -> if (isZh) "市场板块" else "Sectors"
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            SegmentedPillBar(
                                items = HeatmapMetricMode.entries,
                                selectedItem = state.heatmapMetric,
                                onSelect = { viewModel.setHeatmapMetric(it) },
                                labelProvider = { m ->
                                    when (m) {
                                        HeatmapMetricMode.DAILY_CHANGE -> if (isZh) "当日涨跌" else "Daily %"
                                        HeatmapMetricMode.CUMULATIVE_RETURN -> if (isZh) "累计收益" else "Cumulative %"
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            HeatmapGrid(
                                tiles = state.heatmapTiles.take(12),
                                metricMode = state.heatmapMetric,
                                isZh = isZh,
                            )
                        }
                    }
                }

                MarketHubSection.QUOTES_AND_KLINE -> {
                    item {
                        SectionCard(
                            title = if (isZh) "公网免费行情与多周期 K 线" else "Free Public Quotes & Multi-Timeframe K-Line",
                            subtitle = if (isZh) "无需连接任何券商，免费直连东方财富与 Yahoo 查看 A 股 / 港股 / 美股 / 场外基金 / 全球指数行情。" else "No broker login needed — inspect A-shares, HK, US, CN OTC funds, and global indices via free public feeds.",
                        ) {
                            OutlinedTextField(
                                value = state.chartSearchQuery,
                                onValueChange = { viewModel.onChartSearchQueryChanged(it) },
                                label = {
                                    Text(
                                        if (isZh) "搜索任意股票 / ETF / 基金 / 指数（代码或名称）" else "Search stock / ETF / fund / index",
                                    )
                                },
                                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = colors.inkMuted) },
                                trailingIcon = {
                                    if (state.isSearchingChartSymbols) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(16.dp),
                                            strokeWidth = 2.dp,
                                            color = colors.accent,
                                        )
                                    }
                                },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("input_market_kline_search"),
                            )

                            if (state.chartSearchResults.isNotEmpty()) {
                                Spacer(modifier = Modifier.height(6.dp))
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = colors.elevated,
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column {
                                        state.chartSearchResults.take(6).forEachIndexed { idx, res ->
                                            if (idx > 0) HorizontalDivider(color = colors.border)
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .clickable {
                                                        viewModel.selectChartSymbol(
                                                            symbol = res.symbol,
                                                            nameZh = res.displayName(true),
                                                            nameEn = res.displayName(false),
                                                            market = res.market,
                                                            currency = res.currency,
                                                        )
                                                    }
                                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(
                                                        text = "${res.displayName(isZh)} (${res.symbol})",
                                                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                                        color = colors.inkPrimary,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    Text(
                                                        text = "${localizedMarketLabel(res.market, isZh)} · ${res.currency}",
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.inkMuted,
                                                    )
                                                }
                                                StatusPill(
                                                    text = if (isZh) "看K线" else "Chart",
                                                    color = colors.accent,
                                                    backgroundColor = colors.accentSoft,
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(10.dp))
                            LazyRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                items(state.quickChartTargets, key = { "${it.market}_${it.symbol}" }) { target ->
                                    val selected = target.symbol.equals(state.chartSymbol, ignoreCase = true)
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = if (selected) colors.accentSoft else colors.elevated,
                                        border = BorderStroke(
                                            1.dp,
                                            if (selected) colors.accentBorder else colors.border,
                                        ),
                                        modifier = Modifier
                                            .heightIn(min = 38.dp)
                                            .clickable {
                                                viewModel.selectChartSymbol(
                                                    symbol = target.symbol,
                                                    nameZh = target.nameZh,
                                                    nameEn = target.nameEn,
                                                    market = target.market,
                                                    currency = target.currency,
                                                )
                                            },
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Text(
                                                text = target.symbol,
                                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                color = if (selected) colors.accent else colors.inkPrimary,
                                            )
                                            val shortName = target.displayName(isZh)
                                            if (!shortName.equals(target.symbol, ignoreCase = true)) {
                                                Text(
                                                    text = shortName.take(10),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = if (selected) colors.accent else colors.inkMuted,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    item {
                        PublicQuoteKlineCard(
                            symbol = state.chartSymbol,
                            displayName = if (isZh) state.chartDisplayNameZh else state.chartDisplayNameEn,
                            market = state.chartMarket,
                            currency = state.chartCurrency,
                            interval = state.chartInterval,
                            snapshot = state.chartSnapshot,
                            isLoading = state.isLoadingChart,
                            errorMessage = state.chartError,
                            onSelectInterval = { viewModel.selectChartInterval(it) },
                            onRefresh = { viewModel.refreshChart() },
                            onQuickRecord = { sym, name, mkt, cur, livePriceText ->
                                onSelectSymbolForQuickRecord(sym, name, mkt, cur, livePriceText)
                            },
                        )
                    }
                }

                MarketHubSection.LIVE_NEWS -> {
                    item {
                        SectionCard(
                            title = if (isZh) "全球市场实时快讯" else "Global Live Market Wire",
                            subtitle = if (isZh) {
                                if (state.realtimeTranslationEnabled) {
                                    "已启用实时双向同步翻译（美股官方英文名与代码原样保留，绝不上传个人账本数据）。"
                                } else {
                                    "已在设置中暂停联网翻译，仅展示本地金融模板与原文。"
                                }
                            } else {
                                if (state.realtimeTranslationEnabled) {
                                    "Real-time bidirectional translation active (US stock official names & tickers preserved verbatim; zero ledger data sent)."
                                } else {
                                    "Online translation paused in Settings; showing offline templates and original text."
                                }
                            },
                            borderColor = colors.accentBorder,
                        ) {
                            if (state.newsflashes.isEmpty()) {
                                Text(
                                    text = if (isZh) "暂无最新快讯，点击右上角刷新获取公开市场快讯。" else "No live headlines yet. Tap refresh to fetch public market wire.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            } else {
                                state.newsflashes.forEachIndexed { idx, news ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 10.dp))
                                    val expanded = news.id in state.expandedOriginalNewsIds
                                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = news.displaySourceName(isZh),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                                modifier = Modifier.weight(1f),
                                            )
                                            when (news.titleStatus) {
                                                TranslationStatus.UNTRANSLATED -> StatusPill(
                                                    text = if (isZh) "原文" else "Original",
                                                    color = colors.statusWarn,
                                                    backgroundColor = colors.statusWarnSoft,
                                                )
                                                TranslationStatus.L1_TEMPLATE,
                                                TranslationStatus.CACHED,
                                                TranslationStatus.TRANSLATED,
                                                -> StatusPill(
                                                    text = if (isZh) "已同步翻译" else "Translated",
                                                    color = colors.accent,
                                                    backgroundColor = colors.accentSoft,
                                                )
                                                TranslationStatus.NATIVE -> Unit
                                            }
                                        }
                                        Text(
                                            text = news.displayTitle,
                                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.inkPrimary,
                                        )
                                        if (news.displaySummary.isNotBlank() && news.displaySummary != news.displayTitle) {
                                            Text(
                                                text = news.displaySummary,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.inkSecondary,
                                            )
                                        }
                                        if (news.hasOriginalToggle) {
                                            Row(
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(8.dp))
                                                    .clickable { viewModel.toggleOriginalNews(news.id) }
                                                    .padding(vertical = 4.dp, horizontal = 2.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Rounded.Translate,
                                                    contentDescription = null,
                                                    tint = colors.accent,
                                                    modifier = Modifier.size(14.dp),
                                                )
                                                Text(
                                                    text = if (expanded) {
                                                        if (isZh) "收起原文" else "Hide Original"
                                                    } else {
                                                        if (isZh) "查看原文" else "Original"
                                                    },
                                                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                                    color = colors.accent,
                                                )
                                            }
                                            if (expanded) {
                                                Surface(
                                                    shape = RoundedCornerShape(10.dp),
                                                    color = colors.elevated,
                                                    border = BorderStroke(1.dp, colors.border),
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) {
                                                    Column(
                                                        modifier = Modifier.padding(10.dp),
                                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                                    ) {
                                                        Text(
                                                            text = news.originalTitle,
                                                            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                                                            color = colors.inkSecondary,
                                                        )
                                                        if (news.originalSummary.isNotBlank() && news.originalSummary != news.originalTitle) {
                                                            Text(
                                                                text = news.originalSummary,
                                                                style = MaterialTheme.typography.labelSmall,
                                                                color = colors.inkMuted,
                                                            )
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

                MarketHubSection.QDII_ESTIMATE_AND_QUOTA -> {
                    // Round 4 G2: Top QDII Portfolio 3-State Summary Card + Bias Calibration Toggle
                    state.qdiiPortfolioSummary?.let { qSummary ->
                        item {
                            SectionCard(
                                title = if (isZh) "QDII 组合三态参考估值总览" else "QDII Portfolio 3-State Estimate Summary",
                                subtitle = if (isZh) {
                                    "仅供参考估算（非官方净值），绝不计入正式账本、TWR/XIRR 或份额确认。"
                                } else {
                                    "Reference estimate only (not official NAV). Strictly excluded from ledger & returns."
                                },
                                borderColor = colors.accentBorder,
                                modifier = Modifier.testTag("card_qdii_3state_summary"),
                            ) {
                                if (qSummary.cards.isEmpty()) {
                                    Text(
                                        text = if (isZh) {
                                            "尚未添加 QDII 或场外基金持仓。记录真实持仓后，将按跨账户合并份额与公开披露重仓展示参考估值。"
                                        } else {
                                            "No QDII or OTC fund holdings yet. Add holdings to view full-portfolio reference estimates."
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkMuted,
                                    )
                                } else {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column {
                                            Text(
                                                text = if (isZh) "今日预估总盈亏" else "Est. Today P&L",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                            )
                                            MaskedAmountText(
                                                amountMinor = qSummary.totalEstimatedPnlBaseMinor,
                                                currency = qSummary.baseCurrency,
                                                privacyMasked = privacyMasked,
                                                style = GildstepType.metricSmall.copy(fontWeight = FontWeight.Bold),
                                                color = colors.pnlColor(qSummary.totalEstimatedPnlBaseMinor),
                                                animated = false,
                                            )
                                        }
                                        PnlBadge(bps = qSummary.totalEstimatedChangeBps)
                                    }

                                    Spacer(modifier = Modifier.height(8.dp))
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = colors.elevated,
                                        border = BorderStroke(1.dp, colors.border),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 10.dp, vertical = 8.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = if (isZh) "盘前 / 夜盘期货情绪参考" else "Extended / Overnight Ref",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkSecondary,
                                            )
                                            Text(
                                                text = PrivacyFormatters.formatReturnBps(qSummary.overnightChangeBps),
                                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.pnlColor(qSummary.overnightChangeBps),
                                            )
                                        }
                                    }

                                    if (qSummary.usdShareFundCount > 0) {
                                        Spacer(modifier = Modifier.height(6.dp))
                                        Text(
                                            text = if (isZh) {
                                                if (qSummary.missingFxFundCount > 0) {
                                                    "含 ${qSummary.usdShareFundCount} 只美元份额基金，其中 ${qSummary.missingFxFundCount} 只因缺少实时汇率暂未折算为 ${qSummary.baseCurrency}"
                                                } else {
                                                    "含 ${qSummary.usdShareFundCount} 只美元现汇份额基金（已按实时汇率折算至 ${qSummary.baseCurrency}）"
                                                }
                                            } else {
                                                if (qSummary.missingFxFundCount > 0) {
                                                    "Includes ${qSummary.usdShareFundCount} USD-share fund(s); ${qSummary.missingFxFundCount} missing live FX for ${qSummary.baseCurrency} conversion"
                                                } else {
                                                    "Includes ${qSummary.usdShareFundCount} USD-share fund(s) converted to ${qSummary.baseCurrency} via live FX"
                                                }
                                            },
                                            style = MaterialTheme.typography.labelSmall,
                                            color = if (qSummary.missingFxFundCount > 0) colors.statusWarn else colors.inkMuted,
                                        )
                                    }

                                    Spacer(modifier = Modifier.height(8.dp))
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = if (isZh) "历史误差均值校准（±1.5% 上限）" else "Historical Bias Calibration (±1.5% cap)",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = if (qSummary.canCalibrateBias) colors.inkPrimary else colors.inkMuted,
                                            )
                                            if (!qSummary.canCalibrateBias) {
                                                Text(
                                                    text = if (isZh) {
                                                        "需累计至少 ${MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES} 个真实估值误差复盘样本后方可启用"
                                                    } else {
                                                        "Requires at least ${MarketRadarAnalytics.MIN_BIAS_CALIBRATION_SAMPLES} real deviation samples to enable"
                                                    },
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.inkMuted,
                                                )
                                            } else if (qSummary.isCalibratedReference) {
                                                Text(
                                                    text = if (isZh) {
                                                        "已应用参考偏移 ${PrivacyFormatters.formatReturnBps(qSummary.appliedBiasShiftBps)}（不影响正式账本）"
                                                    } else {
                                                        "Calibrated shift ${PrivacyFormatters.formatReturnBps(qSummary.appliedBiasShiftBps)} (reference only)"
                                                    },
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.accent,
                                                )
                                            }
                                        }
                                        Switch(
                                            checked = state.qdiiBiasCalibrationEnabled && qSummary.canCalibrateBias,
                                            enabled = qSummary.canCalibrateBias,
                                            onCheckedChange = { viewModel.toggleQdiiBiasCalibration() },
                                        )
                                    }

                                    // 3-State Per-Fund Cards
                                    Spacer(modifier = Modifier.height(8.dp))
                                    qSummary.cards.forEachIndexed { idx, card ->
                                        if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                        Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(
                                                        text = "${card.fundName} (${card.fundCode})",
                                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                                        color = colors.inkPrimary,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    Text(
                                                        text = if (isZh) {
                                                            "${card.sessionLabelZh} · ${card.asOfBeijingTime} · 覆盖 ${card.coverageBps / 100}%"
                                                        } else {
                                                            "${card.sessionLabelEn} · ${card.asOfBeijingTime} · Cov ${card.coverageBps / 100}%"
                                                        },
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.inkMuted,
                                                    )
                                                }
                                                StatusPill(
                                                    text = when {
                                                        card.dataQuality == DataQuality.UNAVAILABLE -> if (isZh) "暂不可估" else "Unavailable"
                                                        card.missingFx -> if (isZh) "缺少汇率" else "FX Missing"
                                                        card.isCalibratedReference -> if (isZh) "已校准参考" else "Calibrated Ref"
                                                        else -> if (isZh) "参考估算" else "Ref Est"
                                                    },
                                                    color = if (card.dataQuality == DataQuality.UNAVAILABLE) colors.inkMuted else colors.statusWarn,
                                                    backgroundColor = if (card.dataQuality == DataQuality.UNAVAILABLE) colors.elevated else colors.statusWarnSoft,
                                                )
                                            }
                                            val cardReason = if (isZh) card.unavailableReasonZh else card.unavailableReasonEn
                                            if (!cardReason.isNullOrBlank()) {
                                                Text(
                                                    text = cardReason,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.statusWarn,
                                                )
                                            }
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                ThreeStateChip(
                                                    label = if (isZh) "预估涨跌" else "Est Chg",
                                                    value = if (card.dataQuality == DataQuality.UNAVAILABLE) "--" else PrivacyFormatters.formatReturnBps(card.closeOrIntradayChangeBps),
                                                    valueColor = if (card.dataQuality == DataQuality.UNAVAILABLE) colors.inkMuted else colors.pnlColor(card.closeOrIntradayChangeBps),
                                                    modifier = Modifier.weight(1f),
                                                )
                                                ThreeStateChip(
                                                    label = if (isZh) "夜盘参考" else "Overnight",
                                                    value = card.extendedOvernightChangeBps?.let { PrivacyFormatters.formatReturnBps(it) } ?: "--",
                                                    valueColor = card.extendedOvernightChangeBps?.let { colors.pnlColor(it) } ?: colors.inkMuted,
                                                    modifier = Modifier.weight(1f),
                                                )
                                                ThreeStateChip(
                                                    label = if (isZh) "官方净值" else "Official",
                                                    value = if (card.officialNavStatus == OfficialNavStatus.UPDATED && card.officialChangeBps != null) {
                                                        PrivacyFormatters.formatReturnBps(card.officialChangeBps)
                                                    } else {
                                                        if (isZh) "待更新" else "Pending"
                                                    },
                                                    valueColor = if (card.officialNavStatus == OfficialNavStatus.UPDATED) colors.statusOk else colors.inkMuted,
                                                    modifier = Modifier.weight(1f),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Round 4 G2: Expandable 24 Hot QDII Multi-Session Estimate Leaderboard
                    if (state.hotQdiiEstimates.isNotEmpty()) {
                        item {
                            SectionCard(
                                title = if (isZh) "热门 ${state.hotQdiiEstimates.size} 只 QDII 多时段估值榜" else "Top ${state.hotQdiiEstimates.size} Hot QDII Estimates",
                                trailing = {
                                    TextButton(onClick = { showHotQdiiLeaderboard = !showHotQdiiLeaderboard }) {
                                        Text(
                                            text = if (showHotQdiiLeaderboard) {
                                                if (isZh) "收起" else "Collapse"
                                            } else {
                                                if (isZh) "展开全部" else "Expand"
                                            },
                                            color = colors.accent,
                                        )
                                    }
                                },
                            ) {
                                val visibleHot = if (showHotQdiiLeaderboard) state.hotQdiiEstimates else state.hotQdiiEstimates.take(4)
                                visibleHot.forEachIndexed { idx, est ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable {
                                                viewModel.selectChartSymbol(
                                                    symbol = est.fundCode,
                                                    nameZh = est.fundName,
                                                    nameEn = est.fundName,
                                                    market = "CN_OTC_FUND",
                                                    currency = "CNY",
                                                    switchToTab = true,
                                                )
                                            },
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = "${est.fundName} (${est.fundCode})",
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = (if (isZh) est.sessionLabelZh else est.sessionLabelEn) +
                                                    (est.ytdReturnBps?.let {
                                                        val ytdPrefix = if (isZh) " · 今年以来 " else " · YTD "
                                                        ytdPrefix + PrivacyFormatters.formatReturnBps(it)
                                                    } ?: ""),
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                            )
                                        }
                                        if (est.dataQuality == DataQuality.UNAVAILABLE) {
                                            StatusPill(
                                                text = if (isZh) "待联网" else "Offline",
                                                color = colors.inkMuted,
                                                backgroundColor = colors.elevated,
                                            )
                                        } else {
                                            PnlBadge(bps = est.estimatedChangeBps)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // C07: Estimate vs Official NAV Deviation Review
                    state.qdiiDeviationStats?.let { stats ->
                        item {
                            SectionCard(
                                title = if (isZh) "估值误差复盘（参考估值 vs 官方净值）" else "Estimate Accuracy Review (vs Official NAV)",
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = if (isZh) "平均绝对误差 ${stats.meanAbsoluteErrorBps / 100.0}%" else "MAE ${stats.meanAbsoluteErrorBps / 100.0}%",
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    StatusPill(
                                        text = if (isZh) "±0.5% 命中率 ${stats.within50BpsHitRatePercent}%" else "±50bps Hit ${stats.within50BpsHitRatePercent}%",
                                        color = colors.statusOk,
                                        backgroundColor = colors.statusOkSoft,
                                    )
                                }
                                Spacer(modifier = Modifier.height(6.dp))
                                stats.recentRecords.take(5).forEach { rec ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(vertical = 3.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text("${rec.date} · ${rec.fundCode}", style = GildstepType.tabularLabel, color = colors.inkMuted)
                                        Text(
                                            text = if (isZh) {
                                                "估 ${PrivacyFormatters.formatReturnBps(rec.estimatedChangeBps)} / 实 ${PrivacyFormatters.formatReturnBps(rec.officialChangeBps)} (差 ${PrivacyFormatters.formatReturnBps(rec.errorBps)})"
                                            } else {
                                                "Est ${PrivacyFormatters.formatReturnBps(rec.estimatedChangeBps)} / Act ${PrivacyFormatters.formatReturnBps(rec.officialChangeBps)}"
                                            },
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkSecondary,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // C08 + Round 4 G7: Full 52-Fund QDII Subscription Quota & Purchase Limit Board
                    item {
                        SectionCard(
                            title = if (isZh) "QDII 申购额度与限购看板 (${state.qdiiQuotas.size} 只)" else "QDII Subscription Quota Board (${state.qdiiQuotas.size} Funds)",
                            modifier = Modifier.testTag("card_qdii_quota_board"),
                        ) {
                            val categories: List<QdiiCategory?> = listOf(null) + QdiiCategory.entries
                            SegmentedPillBar(
                                items = categories,
                                selectedItem = if (state.onlyMyQdiiHoldings) null else state.selectedQdiiCategory,
                                onSelect = { viewModel.setQdiiCategory(it) },
                                labelProvider = { c ->
                                    when (c) {
                                        null -> if (isZh) "全部" else "All"
                                        QdiiCategory.NASDAQ100 -> if (isZh) "纳指100" else "Nasdaq100"
                                        QdiiCategory.SP500 -> if (isZh) "标普500" else "S&P500"
                                        QdiiCategory.TECH -> if (isZh) "科技" else "Tech"
                                        QdiiCategory.GLOBAL -> if (isZh) "全球" else "Global"
                                        QdiiCategory.GOLD -> if (isZh) "黄金" else "Gold"
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            val statuses: List<QdiiQuotaStatus?> = listOf(null) + QdiiQuotaStatus.entries
                            SegmentedPillBar(
                                items = statuses,
                                selectedItem = state.qdiiStatusFilter,
                                onSelect = { viewModel.setQdiiStatusFilter(it) },
                                labelProvider = { st ->
                                    when (st) {
                                        null -> if (isZh) "全部状态" else "All Status"
                                        QdiiQuotaStatus.OPEN -> if (isZh) "开放" else "Open"
                                        QdiiQuotaStatus.LIMITED -> if (isZh) "限购" else "Limited"
                                        QdiiQuotaStatus.SUSPENDED -> if (isZh) "暂停" else "Paused"
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = if (isZh) "仅看我持有的基金" else "Only My Held Funds",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                                Switch(
                                    checked = state.onlyMyQdiiHoldings,
                                    onCheckedChange = { viewModel.toggleOnlyMyQdiiHoldings() },
                                )
                            }
                            Spacer(modifier = Modifier.height(6.dp))
                            val filteredQuotas = state.qdiiQuotas.filter { q ->
                                val matchMine = !state.onlyMyQdiiHoldings || q.fundCode in state.heldFundCodes
                                val matchCat = state.selectedQdiiCategory == null || q.category == state.selectedQdiiCategory
                                val matchSt = state.qdiiStatusFilter == null || q.status == state.qdiiStatusFilter
                                matchMine && matchCat && matchSt
                            }
                            if (filteredQuotas.isEmpty()) {
                                Text(
                                    text = if (isZh) "当前筛选条件下暂无 QDII 限额条目。" else "No matching QDII quota entries.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            } else {
                                filteredQuotas.forEachIndexed { idx, q ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                    val alertOn = q.fundCode in state.quotaAlertFundCodes
                                    val (stLabel, stFg, stBg) = when (q.status) {
                                        QdiiQuotaStatus.OPEN -> Triple(if (isZh) "开放申购" else "Open", colors.statusOk, colors.statusOkSoft)
                                        QdiiQuotaStatus.LIMITED -> Triple(if (isZh) "单日限额" else "Limited", colors.statusWarn, colors.statusWarnSoft)
                                        QdiiQuotaStatus.SUSPENDED -> Triple(if (isZh) "暂停申购" else "Paused", colors.statusDanger, colors.statusDangerSoft)
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                            Text(
                                                text = "${q.displayName(isZh)} (${q.fundCode})",
                                                style = MaterialTheme.typography.titleSmall,
                                                color = colors.inkPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            val companyText = q.displayCompany(isZh)
                                            val ytdPart = q.ytdReturnBps?.let { (if (isZh) "今年以来 " else "YTD ") + PrivacyFormatters.formatReturnBps(it) }
                                            val oneYPart = if (q.return1YVerified) {
                                                q.oneYearReturnBps?.let { (if (isZh) "近1年 " else "1Y ") + PrivacyFormatters.formatReturnBps(it) }
                                            } else {
                                                null
                                            }
                                            val metaLine = listOfNotNull(companyText.takeIf { it.isNotBlank() }, ytdPart, oneYPart).joinToString(" · ")
                                            if (metaLine.isNotEmpty()) {
                                                Text(
                                                    text = metaLine,
                                                    style = GildstepType.tabularLabel,
                                                    color = colors.inkMuted,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                val displayStatusLabel = when {
                                                    !q.isLive -> if (isZh) "待核实" else "Unverified"
                                                    q.status == QdiiQuotaStatus.OPEN && !q.limitVerified -> if (isZh) "可申购·限额待核实" else "Open · Cap Unverified"
                                                    else -> stLabel
                                                }
                                                StatusPill(
                                                    text = displayStatusLabel,
                                                    color = if (q.isLive) stFg else colors.inkMuted,
                                                    backgroundColor = if (q.isLive) stBg else colors.elevated,
                                                )
                                                if (q.limitVerified && q.dailyLimitMinor != null && q.dailyLimitMinor > 0L) {
                                                    MaskedAmountText(
                                                        amountMinor = q.dailyLimitMinor,
                                                        currency = q.currency,
                                                        privacyMasked = privacyMasked,
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.inkSecondary,
                                                        animated = false,
                                                    )
                                                }
                                            }
                                            val notice = if (isZh) q.limitChangedNoticeZh else q.limitChangedNoticeEn
                                            if (!notice.isNullOrBlank()) {
                                                Text(
                                                    text = notice,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.inkMuted,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                        IconButton(onClick = { viewModel.toggleQuotaAlert(q.fundCode) }, modifier = Modifier.size(48.dp)) {
                                            Icon(
                                                imageVector = if (alertOn) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                                contentDescription = if (isZh) "额度提醒" else "Quota alert",
                                                tint = if (alertOn) colors.accent else colors.inkMuted,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                MarketHubSection.FUND_OVERLAP_AND_DISCOVERY -> {
                    // C03 + Round 4 G8: Interactive Custom Multi-Fund Overlap Selector & Matrix
                    item {
                        SectionCard(
                            title = if (isZh) "自选多基金重合度对比" else "Custom Multi-Fund Overlap Comparer",
                            subtitle = if (isZh) "点选 2–10 只基金计算共同重仓交集、行业与区域权重分布" else "Pick 2–10 funds to compute shared holdings overlap, sector & region exposure",
                            borderColor = colors.accentBorder,
                            modifier = Modifier.testTag("card_custom_fund_overlap"),
                        ) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                state.fundDisclosures.forEach { disc ->
                                    val selected = disc.fundCode in state.selectedOverlapFundCodes
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = if (selected) colors.accentSoft else colors.elevated,
                                        border = BorderStroke(1.dp, if (selected) colors.accentBorder else colors.border),
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(10.dp))
                                            .clickable { viewModel.toggleOverlapFundSelection(disc.fundCode) },
                                    ) {
                                        Text(
                                            text = "${disc.fundCode} ${disc.displayName(isZh).take(8)}",
                                            style = MaterialTheme.typography.labelSmall.copy(
                                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                            ),
                                            color = if (selected) colors.accent else colors.inkSecondary,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                        )
                                    }
                                }
                            }

                            state.customOverlapResult?.let { custom ->
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (isZh) {
                                            "所选 ${custom.selectedFundCodes.size} 只基金共同重仓重合度"
                                        } else {
                                            "Combined Intersection (${custom.selectedFundCodes.size} funds)"
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                    StatusPill(
                                        text = "${custom.combinedTopOverlapBps / 100.0}%",
                                        color = if (custom.combinedTopOverlapBps >= 2500) colors.statusWarn else colors.accent,
                                        backgroundColor = if (custom.combinedTopOverlapBps >= 2500) colors.statusWarnSoft else colors.accentSoft,
                                    )
                                }
                                if (custom.commonHoldingsAcrossAll.isNotEmpty()) {
                                    Spacer(modifier = Modifier.height(6.dp))
                                    Text(
                                        text = (if (isZh) "共同持有：" else "Shared across all: ") +
                                            custom.commonHoldingsAcrossAll.take(5).joinToString(" · ") { "${it.name}(${it.symbol})" },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkPrimary,
                                    )
                                }
                                custom.pairwiseMatrix.pairs.take(4).forEachIndexed { idx, pair ->
                                    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = "${pair.fundNameA} × ${pair.fundNameB}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkPrimary,
                                            modifier = Modifier.weight(1f),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${pair.overlapBps / 100.0}%",
                                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.accent,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // C02 + Round 4 G8: Fund Top-10 Disclosures with Weight Progress Bars, QoQ ppt Diff, Estimate Basket & Manual Calibration
                    state.fundDisclosures.take(4).forEach { disc ->
                        item {
                            val showBasket = expandedBasketFundCode == disc.fundCode
                            SectionCard(
                                title = "${disc.displayName(isZh)} (${disc.fundCode})",
                                subtitle = if (isZh) {
                                    "${disc.reportPeriod} 季报前十重仓 · 披露覆盖 ${disc.coverageBps / 100}%" +
                                        if (disc.isUserCalibrated) " · 已手动校准" else ""
                                } else {
                                    "${disc.reportPeriod} Top-10 · Disclosed ${disc.coverageBps / 100}%" +
                                        if (disc.isUserCalibrated) " · Calibrated" else ""
                                },
                                trailing = {
                                    IconButton(
                                        onClick = {
                                            editingDisclosure = disc.fundCode
                                            editDisclosurePeriod = disc.reportPeriod.substringBefore(" ·").ifBlank { "2026Q4" }
                                            editDisclosureText = disc.positions.joinToString("\n") { p ->
                                                String.format(Locale.US, "%s,%.2f,%s", p.symbol, p.weightBps / 100.0, p.displayName(isZh))
                                            }
                                        },
                                        modifier = Modifier.size(44.dp),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Edit,
                                            contentDescription = if (isZh) "手动校准持仓" else "Calibrate holdings",
                                            tint = colors.accent,
                                        )
                                    }
                                },
                            ) {
                                val maxWeight = disc.positions.maxOfOrNull { it.weightBps }?.coerceAtLeast(100) ?: 1000
                                val visiblePos = if (showBasket) disc.positions else disc.positions.take(5)
                                visiblePos.forEachIndexed { idx, p ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 5.dp))
                                    val (chgLabel, chgFg, chgBg) = when (p.changeTag) {
                                        HoldingChangeTag.NEW -> Triple(if (isZh) "新进" else "New", colors.statusOk, colors.statusOkSoft)
                                        HoldingChangeTag.INCREASED -> Triple(if (isZh) "加仓" else "Up", colors.accent, colors.accentSoft)
                                        HoldingChangeTag.DECREASED -> Triple(if (isZh) "减仓" else "Down", colors.statusWarn, colors.statusWarnSoft)
                                        HoldingChangeTag.EXITED -> Triple(if (isZh) "退出" else "Exit", colors.statusDanger, colors.statusDangerSoft)
                                        HoldingChangeTag.UNCHANGED -> Triple(if (isZh) "不变" else "Flat", colors.inkMuted, colors.elevated)
                                    }
                                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = "${p.displayName(isZh)} (${p.symbol})",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.inkPrimary,
                                                modifier = Modifier.weight(1f),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                StatusPill(chgLabel, chgFg, chgBg)
                                                p.deltaBps?.takeIf { it != 0 }?.let { delta ->
                                                    Text(
                                                        text = MarketRadarAnalytics.formatPptDelta(delta),
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.pnlColor(delta),
                                                    )
                                                }
                                                Text(
                                                    text = String.format(Locale.US, "%.2f%%", p.weightBps / 100.0),
                                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                    color = colors.inkPrimary,
                                                )
                                            }
                                        }
                                        // Horizontal weight progress bar (G8)
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(4.dp)
                                                .clip(RoundedCornerShape(2.dp))
                                                .background(colors.elevated),
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxWidth((p.weightBps.toFloat() / maxWeight.toFloat()).coerceIn(0.04f, 1f))
                                                    .height(4.dp)
                                                    .clip(RoundedCornerShape(2.dp))
                                                    .background(colors.accent),
                                            )
                                        }
                                    }
                                }
                                if (disc.positions.size > 5) {
                                    Spacer(modifier = Modifier.height(6.dp))
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable {
                                                expandedBasketFundCode = if (showBasket) null else disc.fundCode
                                            },
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = if (showBasket) {
                                                if (isZh) "收起估值组合明细" else "Hide Estimate Basket"
                                            } else {
                                                if (isZh) "查看完整估值组合 (${disc.positions.size} 只重仓)" else "View Full Estimate Basket (${disc.positions.size})"
                                            },
                                            style = MaterialTheme.typography.labelMedium,
                                            color = colors.accent,
                                        )
                                        Icon(
                                            imageVector = if (showBasket) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                            contentDescription = null,
                                            tint = colors.accent,
                                            modifier = Modifier.size(18.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // C09 + Round 4 G8: 4-in-1 Fund Discovery & Quick Add Card
                    item {
                        SectionCard(
                            title = if (isZh) "找基金与添持仓（按方向 / 按持仓公司）" else "Discover & Add Funds (Theme / Company)",
                            subtitle = if (isZh) "支持按主题方向、底层重仓股反查基金，点击一键去记一笔" else "Find funds by theme or constituent company; tap to record directly",
                        ) {
                            SegmentedPillBar(
                                items = SymbolSearchService.SUPPORTED_FUND_THEMES,
                                selectedItem = state.selectedDiscoveryTheme,
                                onSelect = { viewModel.selectDiscoveryTheme(it) },
                                labelProvider = { themeLabel(it, isZh) },
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = state.discoveryCompanyQuery,
                                onValueChange = { viewModel.searchFundsByCompany(it) },
                                label = { Text(if (isZh) "按公司搜索含该股的基金（如 NVDA / 腾讯 / 茅台）" else "Search company held inside funds (e.g. NVDA, AAPL)") },
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            state.discoveredFunds.take(6).forEachIndexed { idx, fund ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            onSelectSymbolForQuickRecord(fund.symbol, fund.displayName(isZh), fund.market, fund.currency, null)
                                        }
                                        .padding(vertical = 4.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("${fund.displayName(isZh)} (${fund.symbol})", style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                        Text("${localizedMarketLabel(fund.market, isZh)} · ${fund.currency}", style = GildstepType.tabularLabel, color = colors.inkMuted)
                                    }
                                    StatusPill(
                                        text = if (isZh) "去记一笔" else "Record",
                                        color = colors.accent,
                                        backgroundColor = colors.accentSoft,
                                    )
                                }
                            }
                        }
                    }
                }

                MarketHubSection.DISCLOSURES_13F -> {
                    // Round 4 G6: 3 Sub-Pills (Institutional 13F | US Congress | Insider Form 4) + Relevance Toggle
                    item {
                        SectionCard(
                            title = if (isZh) "机构 13F · 国会议员 · 高管披露" else "13F · US Congress · Insider Form 4",
                            trailing = {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = if (isZh) "与我相关" else "Relevant",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.accent,
                                    )
                                    Switch(
                                        checked = state.onlyRelevantDisclosures,
                                        onCheckedChange = { viewModel.toggleOnlyRelevantDisclosures() },
                                    )
                                }
                            },
                            borderColor = colors.accentBorder,
                            modifier = Modifier.testTag("card_unified_disclosures"),
                        ) {
                            SegmentedPillBar(
                                items = DisclosureSubTab.entries,
                                selectedItem = state.activeDisclosureSubTab,
                                onSelect = { viewModel.selectDisclosureSubTab(it) },
                                labelProvider = { tab ->
                                    when (tab) {
                                        DisclosureSubTab.INSTITUTIONAL_13F -> if (isZh) "机构 13F" else "13F Filings"
                                        DisclosureSubTab.CONGRESS -> if (isZh) "国会议员申报" else "US Congress"
                                        DisclosureSubTab.INSIDER_FORM4 -> if (isZh) "高管 Form 4" else "Insider Form 4"
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.height(10.dp))

                            when (state.activeDisclosureSubTab) {
                                DisclosureSubTab.INSTITUTIONAL_13F -> {
                                    val list = if (state.onlyRelevantDisclosures) {
                                        state.institutional13FPositions.filter {
                                            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol) in state.portfolioRelevantSymbols
                                        }
                                    } else {
                                        state.institutional13FPositions
                                    }
                                    if (list.isEmpty()) {
                                        Text(
                                            text = if (isZh) "当前持仓暂未匹配到公开 13F 机构持仓记录。" else "No 13F filings matching your current portfolio.",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkMuted,
                                        )
                                    } else {
                                        val maxW = list.maxOfOrNull { it.weightBps }?.coerceAtLeast(100) ?: 2600
                                        list.forEachIndexed { idx, pos ->
                                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                    verticalAlignment = Alignment.CenterVertically,
                                                ) {
                                                    Text(
                                                        text = "${pos.displayInstitution(isZh)} · ${pos.companyName} (${pos.symbol})",
                                                        style = MaterialTheme.typography.titleSmall,
                                                        color = colors.inkPrimary,
                                                        modifier = Modifier.weight(1f),
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                                        if (pos.qoqWeightDeltaBps != 0) {
                                                            Text(
                                                                text = MarketRadarAnalytics.formatPptDelta(pos.qoqWeightDeltaBps),
                                                                style = GildstepType.tabularLabel,
                                                                color = colors.pnlColor(pos.qoqWeightDeltaBps),
                                                            )
                                                        }
                                                        StatusPill(
                                                            text = String.format(Locale.US, "%.2f%%", pos.weightBps / 100.0),
                                                            color = colors.accent,
                                                            backgroundColor = colors.accentSoft,
                                                        )
                                                    }
                                                }
                                                Box(
                                                    modifier = Modifier
                                                        .fillMaxWidth()
                                                        .height(4.dp)
                                                        .clip(RoundedCornerShape(2.dp))
                                                        .background(colors.elevated),
                                                ) {
                                                    Box(
                                                        modifier = Modifier
                                                            .fillMaxWidth((pos.weightBps.toFloat() / maxW.toFloat()).coerceIn(0.04f, 1f))
                                                            .height(4.dp)
                                                            .clip(RoundedCornerShape(2.dp))
                                                            .background(colors.accent),
                                                    )
                                                }
                                                Text(
                                                    text = pos.displaySummary(isZh),
                                                    style = MaterialTheme.typography.bodySmall,
                                                    color = colors.inkSecondary,
                                                )
                                                Text(
                                                    text = "${pos.filingQuarter} · ${pos.filingDate} · ${pos.displaySource(isZh)}",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.inkMuted,
                                                )
                                            }
                                        }
                                    }
                                }

                                DisclosureSubTab.CONGRESS -> {
                                    val list = if (state.onlyRelevantDisclosures) {
                                        state.congressTrades.filter {
                                            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol) in state.portfolioRelevantSymbols
                                        }
                                    } else {
                                        state.congressTrades
                                    }
                                    if (list.isEmpty()) {
                                        Text(
                                            text = if (isZh) "当前持仓暂未匹配到美国国会议员公开申报。" else "No US Congress disclosures matching your current portfolio.",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkMuted,
                                        )
                                    } else {
                                        list.forEachIndexed { idx, tr ->
                                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                            val isBuy = tr.tradeType.equals("buy", ignoreCase = true)
                                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                    verticalAlignment = Alignment.CenterVertically,
                                                ) {
                                                    Text(
                                                        text = "${tr.displayRepresentative(isZh)} · ${tr.companyName} (${tr.symbol})",
                                                        style = MaterialTheme.typography.titleSmall,
                                                        color = colors.inkPrimary,
                                                        modifier = Modifier.weight(1f),
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    StatusPill(
                                                        text = tr.displayTradeType(isZh),
                                                        color = if (isBuy) colors.statusOk else colors.statusDanger,
                                                        backgroundColor = if (isBuy) colors.statusOkSoft else colors.statusDangerSoft,
                                                    )
                                                }
                                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                                    StatusPill(tr.amountRangeLabel, colors.accent, colors.accentSoft)
                                                    StatusPill(tr.displayOwnerTag(isZh), colors.inkSecondary, colors.elevated)
                                                    if (tr.isDerivative) {
                                                        StatusPill(if (isZh) "期权/衍生品" else "Option/Deriv", colors.statusWarn, colors.statusWarnSoft)
                                                    }
                                                }
                                                Text(
                                                    text = "${tr.displayChamberParty(isZh)} · ${tr.tradeDate} (${if (isZh) "披露" else "Filed"} ${tr.disclosedDate}) · ${tr.displaySource(isZh)}",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.inkMuted,
                                                )
                                            }
                                        }
                                    }
                                }

                                DisclosureSubTab.INSIDER_FORM4 -> {
                                    val list = if (state.onlyRelevantDisclosures) {
                                        state.insiderForm4Disclosures.filter {
                                            FundLookthroughAndOverlapEngine.normalizeSymbolKey(it.symbol) in state.portfolioRelevantSymbols
                                        }
                                    } else {
                                        state.insiderForm4Disclosures
                                    }
                                    if (list.isEmpty()) {
                                        Text(
                                            text = if (isZh) "当前持仓暂未匹配到公司高管 Form 4 披露。" else "No corporate insider Form 4 filings matching your portfolio.",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkMuted,
                                        )
                                    } else {
                                        list.forEachIndexed { idx, ins ->
                                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                            val isBuy = ins.tradeType.equals("buy", ignoreCase = true)
                                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                    verticalAlignment = Alignment.CenterVertically,
                                                ) {
                                                    Text(
                                                        text = "${ins.insiderName} · ${ins.companyName} (${ins.symbol})",
                                                        style = MaterialTheme.typography.titleSmall,
                                                        color = colors.inkPrimary,
                                                        modifier = Modifier.weight(1f),
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    StatusPill(
                                                        text = ins.displayTradeType(isZh),
                                                        color = if (isBuy) colors.statusOk else colors.statusDanger,
                                                        backgroundColor = if (isBuy) colors.statusOkSoft else colors.statusDangerSoft,
                                                    )
                                                }
                                                Text(
                                                    text = "${ins.displayRole(isZh)} · ${String.format(Locale.US, "%,d", ins.shares)} ${if (isZh) "股" else "shs"} · \$${String.format(Locale.US, "%,d", ins.valueUsd)}",
                                                    style = GildstepType.tabularLabel,
                                                    color = colors.inkSecondary,
                                                )
                                                Text(
                                                    text = "${ins.tradeDate} · ${ins.displaySource(isZh)}",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = colors.inkMuted,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    item {
                        SectionCard(title = if (isZh) "交易所与基金公开公告" else "Public Market & Fund Disclosures") {
                            state.publicDisclosures.forEachIndexed { idx, d ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = if (isZh) d.titleZh else d.titleEn,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                            modifier = Modifier.weight(1f),
                                        )
                                        StatusPill(
                                            text = if (isZh) d.categoryZh else d.categoryEn,
                                            color = colors.sageAccent,
                                            backgroundColor = colors.elevated,
                                        )
                                    }
                                    Text(
                                        text = if (isZh) d.summaryZh else d.summaryEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                    Text(
                                        text = "${d.dateIso} · ${d.displayEntityName(isZh)} (${d.symbol}) · ${d.displaySourceName(isZh)}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                    )
                                }
                            }
                        }
                    }
                }

                MarketHubSection.CALENDAR -> {
                    item {
                        SectionCard(
                            title = if (isZh) "全球财经与财报日历" else "Global Market Calendar",
                            trailing = {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = if (isZh) "与我相关" else "Related to Me",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.accent,
                                    )
                                    Switch(
                                        checked = state.onlyRelevantCalendar,
                                        onCheckedChange = { viewModel.toggleOnlyRelevantCalendar() },
                                    )
                                }
                            },
                        ) {
                            // Round 4 G9: 3-Tab Category Filter + Today Jump Pill
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                SegmentedPillBar(
                                    items = CalendarCategoryFilter.entries,
                                    selectedItem = state.calendarCategoryFilter,
                                    onSelect = { viewModel.setCalendarCategoryFilter(it) },
                                    labelProvider = { f ->
                                        when (f) {
                                            CalendarCategoryFilter.ALL -> if (isZh) "全部" else "All"
                                            CalendarCategoryFilter.MACRO_EVENTS -> if (isZh) "经济事件" else "Macro"
                                            CalendarCategoryFilter.EARNINGS -> if (isZh) "公司财报" else "Earnings"
                                        }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = if (state.calendarOnlyTodayOrUpcoming) colors.accentSoft else colors.elevated,
                                    border = BorderStroke(
                                        1.dp,
                                        if (state.calendarOnlyTodayOrUpcoming) colors.accentBorder else colors.border,
                                    ),
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .clickable { viewModel.toggleCalendarOnlyTodayOrUpcoming() },
                                ) {
                                    Text(
                                        text = if (isZh) "今天" else "Today",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = if (state.calendarOnlyTodayOrUpcoming) colors.accent else colors.inkSecondary,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(10.dp))

                            val todayIso = LocalDate.now().toString()
                            val filteredCal = state.calendarEvents.filter { matched ->
                                val matchCat = when (state.calendarCategoryFilter) {
                                    CalendarCategoryFilter.ALL -> true
                                    CalendarCategoryFilter.MACRO_EVENTS ->
                                        matched.event.kind == MarketCalendarEventKind.MACRO || matched.event.kind == MarketCalendarEventKind.HOLIDAY
                                    CalendarCategoryFilter.EARNINGS ->
                                        matched.event.kind == MarketCalendarEventKind.EARNINGS || matched.event.kind == MarketCalendarEventKind.DIVIDEND
                                }
                                val matchDate = !state.calendarOnlyTodayOrUpcoming || matched.event.dateIso >= todayIso
                                matchCat && matchDate
                            }

                            if (filteredCal.isEmpty()) {
                                Text(
                                    text = if (isZh) "当前筛选条件下暂无近期财经与财报日历事件。" else "No calendar events matching current filters.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            } else {
                                filteredCal.forEachIndexed { idx, matched ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                    val ev = matched.event
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    text = if (isZh) ev.titleZh else ev.titleEn,
                                                    style = MaterialTheme.typography.titleSmall,
                                                    color = colors.inkPrimary,
                                                )
                                                val timeNote = if (isZh) ev.timeLabelZh else ev.timeLabelEn
                                                Text(
                                                    text = listOfNotNull(
                                                        ev.dateIso,
                                                        timeNote,
                                                        localizedMarketLabel(ev.market, isZh),
                                                        calendarKindLabel(ev.kind, isZh),
                                                    ).joinToString(" · "),
                                                    style = GildstepType.tabularLabel,
                                                    color = colors.inkMuted,
                                                )
                                            }
                                            val canExportCalendar = ev.verified && ev.dataQuality != DataQuality.UNAVAILABLE
                                            OutlinedButton(
                                                onClick = {
                                                    if (canExportCalendar) {
                                                        runCatching {
                                                            context.startActivity(buildSystemCalendarInsertIntent(ev, isZh))
                                                        }
                                                    }
                                                },
                                                enabled = canExportCalendar,
                                                modifier = Modifier.heightIn(min = 40.dp),
                                                contentPadding = PaddingValues(horizontal = 10.dp),
                                                shape = RoundedCornerShape(10.dp),
                                                border = BorderStroke(1.dp, if (canExportCalendar) colors.accentBorder else colors.border),
                                            ) {
                                                Icon(
                                                    Icons.Rounded.CalendarMonth,
                                                    null,
                                                    tint = if (canExportCalendar) colors.accent else colors.inkMuted,
                                                    modifier = Modifier.size(16.dp),
                                                )
                                                Spacer(modifier = Modifier.width(4.dp))
                                                Text(
                                                    text = if (isZh) "加日历" else "Add",
                                                    color = if (canExportCalendar) colors.accent else colors.inkMuted,
                                                    style = MaterialTheme.typography.labelSmall,
                                                )
                                            }
                                        }
                                        Text(
                                            text = if (isZh) ev.summaryZh else ev.summaryEn,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkSecondary,
                                        )
                                        if (matched.isRelevantToMe) {
                                            FlowRow(
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                verticalArrangement = Arrangement.spacedBy(4.dp),
                                            ) {
                                                if (matched.isDirectHolding) {
                                                    StatusPill(if (isZh) "直接持有" else "Direct Holding", colors.statusOk, colors.statusOkSoft)
                                                }
                                                if (matched.heldByFundCount > 0) {
                                                    StatusPill(
                                                        text = if (isZh) {
                                                            "你持有的 ${matched.heldByFundCount} 只基金披露了该公司持仓"
                                                        } else {
                                                            "${matched.heldByFundCount} of your held fund(s) disclose this company"
                                                        },
                                                        color = colors.accent,
                                                        backgroundColor = colors.accentSoft,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                MarketHubSection.DCA_BACKTEST -> {
                    item {
                        DcaBacktestWorkbenchCard(
                            symbol = state.dcaSymbol,
                            market = state.dcaMarket,
                            currency = state.dcaCurrency,
                            initialLumpSumText = state.dcaInitialLumpSumText,
                            periodicAmountText = state.dcaPeriodicAmountText,
                            frequency = state.dcaFrequency,
                            windowYears = state.dcaWindowYears,
                            result = state.dcaResult,
                            sourceLabelZh = state.dcaSourceLabelZh,
                            sourceLabelEn = state.dcaSourceLabelEn,
                            isRunning = state.isRunningDcaBacktest,
                            privacyMasked = privacyMasked,
                            isZh = isZh,
                            errorMessage = if (isZh) state.dcaErrorZh else state.dcaErrorEn,
                            onSelectPreset = { viewModel.selectDcaPreset(it) },
                            onSymbolChanged = { viewModel.updateDcaSymbol(it) },
                            onInitialLumpSumChanged = { viewModel.updateDcaInitialLumpSum(it) },
                            onPeriodicAmountChanged = { viewModel.updateDcaPeriodicAmount(it) },
                            onFrequencyChanged = { viewModel.updateDcaFrequency(it) },
                            onWindowYearsChanged = { viewModel.updateDcaWindowYears(it) },
                            onRunBacktest = { viewModel.runDcaBacktest() },
                        )
                    }
                }
            }
        }
    }

    // Round 4 G8: Manual Top-10 Quarterly Fund Disclosure Calibration Dialog
    editingDisclosure?.let { targetFundCode ->
        val baseDisc = state.fundDisclosures.firstOrNull { it.fundCode == targetFundCode }
        AlertDialog(
            onDismissRequest = { editingDisclosure = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (isZh) "手动校准季报持仓 ($targetFundCode)" else "Calibrate Quarterly Holdings ($targetFundCode)",
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (isZh) {
                            "每行输入「代码,权重%,名称」（例如 NVDA,9.50,NVIDIA Corp.），仅保存在本机。"
                        } else {
                            "Enter one holding per line as 'SYMBOL,WEIGHT%,NAME' (e.g. NVDA,9.50,NVIDIA Corp.). Saved locally."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkSecondary,
                    )
                    OutlinedTextField(
                        value = editDisclosurePeriod,
                        onValueChange = { editDisclosurePeriod = it },
                        label = { Text(if (isZh) "报告期（如 2026Q4）" else "Report Period (e.g. 2026Q4)") },
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = editDisclosureText,
                        onValueChange = { editDisclosureText = it },
                        label = { Text(if (isZh) "重仓列表" else "Holdings List") },
                        minLines = 4,
                        maxLines = 8,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val parsed = parseManualDisclosureLines(editDisclosureText)
                        if (parsed.isNotEmpty()) {
                            viewModel.saveManualFundDisclosure(
                                fundCode = targetFundCode,
                                fundName = baseDisc?.displayName(isZh) ?: "Fund $targetFundCode",
                                reportPeriod = editDisclosurePeriod,
                                positions = parsed,
                            )
                            editingDisclosure = null
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "保存校准" else "Save Calibration")
                }
            },
            dismissButton = {
                TextButton(onClick = { editingDisclosure = null }) {
                    Text(if (isZh) "取消" else "Cancel", color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun ThreeStateChip(
    label: String,
    value: String,
    valueColor: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(8.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Text(
                text = value,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = valueColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private fun parseManualDisclosureLines(raw: String): List<DisclosedStockPosition> =
    raw.lines().mapNotNull { line ->
        val parts = line.split(',', '，').map { it.trim() }.filter { it.isNotEmpty() }
        if (parts.size < 2) return@mapNotNull null
        val sym = parts[0].uppercase(Locale.US)
        val pct = parts[1].removeSuffix("%").toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 } ?: return@mapNotNull null
        val name = parts.getOrNull(2)?.takeIf { it.isNotBlank() } ?: sym
        val mkt = when {
            sym.length == 6 && sym.all { it.isDigit() } -> "CN_A"
            sym.length == 5 && sym.all { it.isDigit() } -> "HK"
            else -> "US"
        }
        DisclosedStockPosition(
            symbol = sym,
            name = name,
            market = mkt,
            weightBps = kotlin.math.round(pct * 100.0).toInt().coerceIn(1, 10_000),
            nameEn = name,
        )
    }

@Composable
private fun HeatmapGrid(
    tiles: List<HeatmapTile>,
    metricMode: HeatmapMetricMode,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        tiles.chunked(2).forEach { rowTiles ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowTiles.forEach { tile ->
                    val bps = when (metricMode) {
                        HeatmapMetricMode.DAILY_CHANGE -> tile.changeBps
                        HeatmapMetricMode.CUMULATIVE_RETURN -> tile.cumulativeReturnBps ?: tile.changeBps
                    }
                    val fg = colors.pnlColor(bps.toLong())
                    val bg = colors.pnlSoftColor(bps.toLong())
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(12.dp))
                            .background(bg)
                            .border(1.dp, fg.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
                            .padding(10.dp),
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = tile.monogram,
                                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                    color = fg,
                                )
                                Text(
                                    text = "${tile.weightBps / 100.0}%",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkMuted,
                                )
                            }
                            Text(
                                text = tile.displayName(isZh),
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = PrivacyFormatters.formatReturnBps(bps),
                                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                                color = fg,
                            )
                        }
                    }
                }
                if (rowTiles.size == 1) {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

private fun calendarKindLabel(kind: MarketCalendarEventKind, isZh: Boolean): String = when (kind) {
    MarketCalendarEventKind.EARNINGS -> if (isZh) "财报" else "Earnings"
    MarketCalendarEventKind.DIVIDEND -> if (isZh) "分红" else "Dividend"
    MarketCalendarEventKind.MACRO -> if (isZh) "宏观" else "Macro"
    MarketCalendarEventKind.HOLIDAY -> if (isZh) "休市" else "Holiday"
}

internal fun buildSystemCalendarInsertIntent(event: MarketCalendarEvent, isZh: Boolean): Intent {
    val (startMillis, endMillis) = if (event.startEpochMs != null && event.endEpochMs != null && event.endEpochMs > event.startEpochMs) {
        event.startEpochMs to event.endEpochMs
    } else {
        val zone = when (event.market.uppercase()) {
            "US" -> ZoneId.of("America/New_York")
            "JP" -> ZoneId.of("Asia/Tokyo")
            "KR" -> ZoneId.of("Asia/Seoul")
            else -> ZoneId.of("Asia/Shanghai")
        }
        val start = runCatching {
            LocalDate.parse(event.dateIso).atTime(9, 30).atZone(zone).toInstant().toEpochMilli()
        }.getOrDefault(System.currentTimeMillis())
        start to (start + 3_600_000L)
    }
    return Intent(Intent.ACTION_INSERT).apply {
        data = CalendarContract.Events.CONTENT_URI
        putExtra(CalendarContract.Events.TITLE, if (isZh) event.titleZh else event.titleEn)
        putExtra(CalendarContract.Events.DESCRIPTION, if (isZh) event.summaryZh else event.summaryEn)
        putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, false)
        putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMillis)
        putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMillis)
    }
}

internal fun compactExchangeSessionPillLabel(status: MarketHolidayStatus, isZh: Boolean): String {
    if (isZh) {
        return when {
            status.isOpenNow -> "开盘"
            status.statusLabelZh.contains("午") -> "午休"
            status.statusLabelZh.contains("盘前") -> "盘前"
            status.statusLabelZh.contains("盘后") -> "盘后"
            status.statusLabelZh.contains("节假") -> "假日"
            else -> "休市"
        }
    }
    val en = status.statusLabelEn
    return when {
        status.isOpenNow -> "Open"
        en.contains("Pre", ignoreCase = true) -> "Pre"
        en.contains("Midday", ignoreCase = true) || en.contains("Lunch", ignoreCase = true) -> "Lunch"
        en.contains("After", ignoreCase = true) -> "After"
        en.contains("Holiday", ignoreCase = true) -> "Holiday"
        else -> "Closed"
    }
}

internal fun formatIndexLevel2dp(priceScaled: Long): String {
    val hundredths = MoneyMath.mulDivHalfEven(priceScaled, 100L, MoneyMath.PRICE_SCALE)
    val neg = hundredths < 0L
    val abs = kotlin.math.abs(hundredths)
    val whole = abs / 100L
    val frac = (abs % 100L).toString().padStart(2, '0')
    val grouped = formatThousands(whole)
    return if (neg) "-$grouped.$frac" else "$grouped.$frac"
}

internal fun formatNavLevel4dp(priceScaled: Long): String {
    val tenThousandths = MoneyMath.mulDivHalfEven(priceScaled, 10_000L, MoneyMath.PRICE_SCALE)
    val neg = tenThousandths < 0L
    val abs = kotlin.math.abs(tenThousandths)
    val whole = abs / 10_000L
    val frac = (abs % 10_000L).toString().padStart(4, '0')
    return if (neg) "-$whole.$frac" else "$whole.$frac"
}

private fun formatThousands(value: Long): String {
    val raw = value.toString()
    if (raw.length <= 3) return raw
    val sb = StringBuilder(raw.length + raw.length / 3)
    var firstGroup = raw.length % 3
    if (firstGroup == 0) firstGroup = 3
    sb.append(raw, 0, firstGroup)
    var i = firstGroup
    while (i < raw.length) {
        sb.append(',')
        sb.append(raw, i, i + 3)
        i += 3
    }
    return sb.toString()
}
