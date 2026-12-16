package io.github.suirinx.gildstep.ui.screens

import android.content.Intent
import android.provider.CalendarContract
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
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Translate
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
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import io.github.suirinx.gildstep.domain.analytics.HeatmapTile
import io.github.suirinx.gildstep.domain.analytics.HoldingChangeTag
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.MarketCalendarEventKind
import io.github.suirinx.gildstep.domain.analytics.MarketHolidayStatus
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.QdiiCategory
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.market.SymbolSearchService
import io.github.suirinx.gildstep.market.TranslationStatus
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.PublicQuoteKlineCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.HeatmapMetricMode
import io.github.suirinx.gildstep.viewmodel.HeatmapViewMode
import io.github.suirinx.gildstep.viewmodel.MarketHubSection
import io.github.suirinx.gildstep.viewmodel.MarketHubViewModel
import java.time.LocalDate
import java.time.ZoneId

/**
 * Wave C **行情与研究 (Market & Research Hub)**:
 * 1. Major Indices + 52W Peak Drawdown + 5-Market Exchange Session/Holiday Strip + Portfolio/Sector Heatmap (C04)
 * 2. QDII/OTC Multi-Session Reference Estimates (strictly isolated `isOfficialNav = false`) + Deviation Review (C01+C07) + QDII Quota Board (C08)
 * 3. Fund Top-10 Disclosures QoQ Diff + Recursive Look-Through + Multi-Fund Overlap Matrix + Fund Discovery (C02+C03+C09)
 * 4. Institutional 13F & Public Disclosures
 * 5. Market Calendar with "与我相关" toggle + 1-tap Android `CalendarContract.Events` export (C11)
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MarketHubScreen(
    viewModel: MarketHubViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onSelectSymbolForQuickRecord: (symbol: String, name: String, market: String, currency: String, livePriceText: String?) -> Unit = { _, _, _, _, _ -> },
    onOpenBrokerConnect: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val isZh = isChineseLocale()

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_market_hub"),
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
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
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
                                                "距52周高点 ${PrivacyFormatters.formatReturnBps(index.drawdownFromPeakBps)} · ${index.sessionStatusZh}"
                                            } else {
                                                "From 52W peak ${PrivacyFormatters.formatReturnBps(index.drawdownFromPeakBps)} · ${index.sessionStatusEn}"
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
                                                        text = "${res.market} · ${res.currency}",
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
                    // C01 + C07: QDII Multi-Session Reference Valuation
                    item {
                        SectionCard(
                            title = if (isZh) "QDII / 场外基金盘中参考估值" else "QDII / OTC Multi-Session Reference Estimates",
                            subtitle = if (isZh) {
                                "仅供参考估算（非官方净值），严格隔离，绝不计入正式账本、收益率核算或份额确认。"
                            } else {
                                "Reference estimate only (not official NAV). Strictly isolated from official ledger, TWR/XIRR, and share confirmation."
                            },
                            borderColor = colors.accentBorder,
                        ) {
                            if (!state.qdiiEstimateEnabled) {
                                Text(
                                    text = if (isZh) "您已在设置中关闭参考估值，正式净值仍正常更新。" else "Reference estimates are turned off in Settings; official NAV remains active.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            } else {
                                state.qdiiEstimates.forEachIndexed { idx, est ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 10.dp))
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    text = "${est.fundName} (${est.fundCode})",
                                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                                    color = colors.inkPrimary,
                                                )
                                                Text(
                                                    text = if (isZh) {
                                                        "${est.sessionLabelZh} · 北京时间 ${est.asOfBeijingTime} · 覆盖 ${est.coverageBps / 100}%"
                                                    } else {
                                                        "${est.sessionLabelEn} · BJT ${est.asOfBeijingTime} · Coverage ${est.coverageBps / 100}%"
                                                    },
                                                    style = GildstepType.tabularLabel,
                                                    color = colors.inkMuted,
                                                )
                                            }
                                            StatusPill(
                                                text = if (isZh) "参考估算" else "Ref Est",
                                                color = colors.statusWarn,
                                                backgroundColor = colors.statusWarnSoft,
                                            )
                                        }
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = (if (isZh) "估算净值 " else "Est NAV ") + formatNavLevel4dp(est.estimatedNavScaled),
                                                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.inkPrimary,
                                            )
                                            PnlBadge(
                                                bps = est.estimatedChangeBps,
                                                amountMinor = est.estimatedHoldingPnlMinor,
                                                currency = state.baseCurrency,
                                                privacyMasked = privacyMasked,
                                            )
                                        }
                                        if (est.fxPair != null && est.fxChangeBps != null) {
                                            Text(
                                                text = if (isZh) {
                                                    "含汇率影响 ${est.fxPair} ${PrivacyFormatters.formatReturnBps(est.fxChangeBps)} · 披露基准日 ${est.disclosureDate}"
                                                } else {
                                                    "Includes FX ${est.fxPair} ${PrivacyFormatters.formatReturnBps(est.fxChangeBps)} · Disclosed ${est.disclosureDate}"
                                                },
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.inkMuted,
                                            )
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

                    // C08: QDII Subscription Quota & Purchase Limit Board
                    item {
                        SectionCard(
                            title = if (isZh) "QDII 申购额度与限购看板" else "QDII Subscription Quota Board",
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
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text("${q.displayName(isZh)} (${q.fundCode})", style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                StatusPill(stLabel, stFg, stBg)
                                                q.dailyLimitMinor?.let { lim ->
                                                    MaskedAmountText(
                                                        amountMinor = lim,
                                                        currency = q.currency,
                                                        privacyMasked = privacyMasked,
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.inkSecondary,
                                                        animated = false,
                                                    )
                                                }
                                            }
                                        }
                                        IconButton(onClick = { viewModel.toggleQuotaAlert(q.fundCode) }, modifier = Modifier.size(44.dp)) {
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
                    // C03: Multi-Fund Overlap Matrix
                    state.overlapMatrix?.let { matrix ->
                        item {
                            SectionCard(
                                title = if (isZh) "多基金重合度矩阵" else "Multi-Fund Overlap Matrix",
                                subtitle = if (isZh) "基于最新季度前十大重仓股计算交集重合权重，并标注披露覆盖率" else "Pairwise overlap (sum min) across latest Top-10 disclosures",
                                borderColor = colors.accentBorder,
                            ) {
                                matrix.pairs.take(6).forEachIndexed { idx, pair ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                text = "${pair.fundNameA} × ${pair.fundNameB}",
                                                style = MaterialTheme.typography.titleSmall,
                                                color = colors.inkPrimary,
                                                modifier = Modifier.weight(1f),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            StatusPill(
                                                text = if (isZh) "重合 ${pair.overlapBps / 100.0}%" else "${pair.overlapBps / 100.0}%",
                                                color = if (pair.overlapBps >= 3000) colors.statusWarn else colors.accent,
                                                backgroundColor = if (pair.overlapBps >= 3000) colors.statusWarnSoft else colors.accentSoft,
                                            )
                                        }
                                        if (pair.sharedStocks.isNotEmpty()) {
                                            Text(
                                                text = (if (isZh) "共同重仓：" else "Shared: ") +
                                                    pair.sharedStocks.take(4).joinToString(" · ") { "${it.name}(${it.symbol})" },
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.inkSecondary,
                                            )
                                        }
                                        Text(
                                            text = if (isZh) pair.coverageNoticeZh else pair.coverageNoticeEn,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // C02: Fund Top-10 Disclosures with QoQ Change Tags
                    state.fundDisclosures.take(3).forEach { disc ->
                        item {
                            SectionCard(
                                title = "${disc.displayName(isZh)} (${disc.fundCode})",
                                subtitle = if (isZh) {
                                    "${disc.reportPeriod} 季报前十重仓 · 披露覆盖 ${disc.coverageBps / 100}%"
                                } else {
                                    "${disc.reportPeriod} Top-10 · Disclosed ${disc.coverageBps / 100}%"
                                },
                            ) {
                                disc.positions.take(6).forEachIndexed { idx, p ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 5.dp))
                                    val (chgLabel, chgFg, chgBg) = when (p.changeTag) {
                                        HoldingChangeTag.NEW -> Triple(if (isZh) "新进" else "New", colors.statusOk, colors.statusOkSoft)
                                        HoldingChangeTag.INCREASED -> Triple(if (isZh) "加仓" else "Up", colors.accent, colors.accentSoft)
                                        HoldingChangeTag.DECREASED -> Triple(if (isZh) "减仓" else "Down", colors.statusWarn, colors.statusWarnSoft)
                                        HoldingChangeTag.EXITED -> Triple(if (isZh) "退出" else "Exit", colors.statusDanger, colors.statusDangerSoft)
                                        HoldingChangeTag.UNCHANGED -> Triple(if (isZh) "不变" else "Flat", colors.inkMuted, colors.elevated)
                                    }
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
                                        )
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            StatusPill(chgLabel, chgFg, chgBg)
                                            Text(
                                                text = "${p.weightBps / 100.0}%",
                                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.inkPrimary,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // C09: Fund Discovery ("按方向找基金" & "按公司找基金")
                    item {
                        SectionCard(
                            title = if (isZh) "按方向 / 按持仓公司找基金" else "Discover Funds by Theme or Company",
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
                                        Text("${fund.market} · ${fund.currency}", style = GildstepType.tabularLabel, color = colors.inkMuted)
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
                    item {
                        SectionCard(
                            title = if (isZh) "海外知名机构 13F 季报持仓动向" else "Institutional Form 13F Filings",
                        ) {
                            state.institutional13F.forEachIndexed { idx, entry ->
                                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(
                                            text = if (isZh) "${entry.institutionNameZh} · ${entry.companyName} (${entry.symbol})" else "${entry.institutionNameEn} · ${entry.companyName}",
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.inkPrimary,
                                            modifier = Modifier.weight(1f),
                                        )
                                        StatusPill(
                                            text = "${entry.portfolioWeightBps / 100.0}%",
                                            color = colors.accent,
                                            backgroundColor = colors.accentSoft,
                                        )
                                    }
                                    Text(
                                        text = if (isZh) entry.summaryZh else entry.summaryEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                    )
                                    Text(
                                        text = "${entry.filingQuarter} · ${entry.filingDate} · ${entry.displaySourceNote(isZh)}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                    )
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
                            if (state.calendarEvents.isEmpty()) {
                                Text(
                                    text = if (isZh) "当前暂无与您直接持仓或基金重仓相关的近期日历事件。" else "No upcoming calendar events matching your holdings or fund disclosures.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            } else {
                                state.calendarEvents.forEachIndexed { idx, matched ->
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
                                                Text(
                                                    text = "${ev.dateIso} · ${ev.market} · ${calendarKindLabel(ev.kind, isZh)}",
                                                    style = GildstepType.tabularLabel,
                                                    color = colors.inkMuted,
                                                )
                                            }
                                            OutlinedButton(
                                                onClick = {
                                                    runCatching {
                                                        context.startActivity(buildSystemCalendarInsertIntent(ev, isZh))
                                                    }
                                                },
                                                modifier = Modifier.heightIn(min = 40.dp),
                                                contentPadding = PaddingValues(horizontal = 10.dp),
                                                shape = RoundedCornerShape(10.dp),
                                                border = BorderStroke(1.dp, colors.accentBorder),
                                            ) {
                                                Icon(Icons.Rounded.CalendarMonth, null, tint = colors.accent, modifier = Modifier.size(16.dp))
                                                Spacer(modifier = Modifier.width(4.dp))
                                                Text(if (isZh) "加日历" else "Add", color = colors.accent, style = MaterialTheme.typography.labelSmall)
                                            }
                                        }
                                        Text(
                                            text = if (isZh) ev.summaryZh else ev.summaryEn,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkSecondary,
                                        )
                                        if (matched.isRelevantToMe) {
                                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                if (matched.isDirectHolding) {
                                                    StatusPill(if (isZh) "直接持有" else "Direct", colors.statusOk, colors.statusOkSoft)
                                                }
                                                if (matched.heldByFundCount > 0) {
                                                    StatusPill(
                                                        text = if (isZh) "关联 ${matched.heldByFundCount} 只基金" else "In ${matched.heldByFundCount} fund(s)",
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
            }
        }
    }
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

private fun buildSystemCalendarInsertIntent(event: MarketCalendarEvent, isZh: Boolean): Intent {
    val startMillis = runCatching {
        LocalDate.parse(event.dateIso).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    }.getOrDefault(System.currentTimeMillis())
    return Intent(Intent.ACTION_INSERT).apply {
        data = CalendarContract.Events.CONTENT_URI
        putExtra(CalendarContract.Events.TITLE, if (isZh) event.titleZh else event.titleEn)
        putExtra(CalendarContract.Events.DESCRIPTION, if (isZh) event.summaryZh else event.summaryEn)
        putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true)
        putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMillis)
        putExtra(CalendarContract.EXTRA_EVENT_END_TIME, startMillis + 86_400_000L)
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
