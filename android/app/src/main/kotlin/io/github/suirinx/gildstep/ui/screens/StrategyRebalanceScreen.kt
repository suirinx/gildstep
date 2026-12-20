package io.github.suirinx.gildstep.ui.screens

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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.BookmarkAdd
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.analytics.PortfolioRebalanceEngine
import io.github.suirinx.gildstep.domain.analytics.RebalanceActionItem
import io.github.suirinx.gildstep.domain.analytics.RebalanceStrategyMode
import io.github.suirinx.gildstep.domain.analytics.RebalanceTargetKind
import io.github.suirinx.gildstep.domain.analytics.RebalanceTargetLine
import io.github.suirinx.gildstep.domain.analytics.SavedRebalanceStrategy
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedAssetClassLabel
import io.github.suirinx.gildstep.ui.localizedMarketLabel
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import io.github.suirinx.gildstep.viewmodel.OverviewViewModel
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private val ASSET_CLASS_CHOICES = listOf(
    "equity_us",
    "equity_cn",
    "equity_hk",
    "etf",
    "mutual_fund",
    "gold",
    "fixed_income",
    "cash",
    "crypto",
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StrategyRebalanceScreen(
    container: GildstepAppContainer,
    overviewViewModel: OverviewViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
) {
    val overviewState by overviewViewModel.uiState.collectAsStateWithLifecycle()
    val prefs by container.preferencesRepo.preferences.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val snackbarHostState = remember { SnackbarHostState() }
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)

    val baseCurrency = overviewState.baseCurrency
    val holdings = overviewState.allHoldings
    val liquidCashMinor = overviewState.summary?.totalCashBaseMinor ?: 0L

    var savedStrategies by remember { mutableStateOf<List<SavedRebalanceStrategy>>(emptyList()) }
    var activeStrategyId by rememberSaveable { mutableStateOf<String?>(null) }
    var targetKind by rememberSaveable { mutableStateOf(RebalanceTargetKind.HOLDING) }
    var mode by rememberSaveable { mutableStateOf(RebalanceStrategyMode.INCREMENTAL_BUY_ONLY) }
    var mergeEquivalentIndices by rememberSaveable { mutableStateOf(true) }
    var newCashText by rememberSaveable { mutableStateOf("10000") }

    var targets by remember {
        mutableStateOf(
            listOf(
                RebalanceTargetLine(key = "US:QQQ", symbol = "QQQ", displayName = "Invesco QQQ (纳斯达克100)", market = "US", targetBps = 5000),
                RebalanceTargetLine(key = "US:VOO", symbol = "VOO", displayName = "Vanguard S&P 500 (标普500)", market = "US", targetBps = 5000),
            ),
        )
    }

    var showAddTargetDialog by rememberSaveable { mutableStateOf(false) }
    var showSaveStrategyDialog by rememberSaveable { mutableStateOf(false) }
    var saveStrategyName by rememberSaveable { mutableStateOf("") }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var searchResults by remember { mutableStateOf<List<SymbolSearchResult>>(emptyList()) }

    LaunchedEffect(Unit) {
        val loaded = container.preferencesRepo.listSavedRebalanceStrategies()
        savedStrategies = loaded
        if (loaded.isNotEmpty() && activeStrategyId == null) {
            val first = loaded.first()
            activeStrategyId = first.id
            targetKind = first.targetKind
            mergeEquivalentIndices = first.mergeEquivalentIndices
            targets = first.targets
        }
    }

    LaunchedEffect(searchQuery, showAddTargetDialog, targetKind) {
        if (!showAddTargetDialog || targetKind != RebalanceTargetKind.HOLDING) return@LaunchedEffect
        val q = searchQuery.trim()
        val localAssets = withContext(Dispatchers.IO) { container.accountRepo.listAssets() }
        if (q.isEmpty()) {
            searchResults = localAssets.take(10).map { a ->
                SymbolSearchResult(
                    symbol = a.symbol,
                    name = a.name,
                    market = a.market,
                    exchange = a.market,
                    assetClass = a.assetClass,
                    currency = a.currency,
                    identityKey = "${a.market}:${a.symbol}",
                    pinyinFull = "",
                    pinyinInitials = "",
                    isLocalHolding = true,
                    nameEn = a.name,
                )
            }
        } else {
            val local = withContext(Dispatchers.Default) {
                container.symbolSearchService.searchLocal(q, localAssets, limit = 12)
            }
            searchResults = local
            if (prefs.allowOnlineSymbolSearch && q.length >= 2) {
                val online = runCatching {
                    withContext(Dispatchers.IO) {
                        container.symbolSearchService.searchOnline(
                            query = q,
                            allowOnline = prefs.allowOnlineSymbolSearch,
                            limit = 10,
                        )
                    }
                }.getOrDefault(emptyList())
                if (online.isNotEmpty()) {
                    searchResults = (local + online).distinctBy { "${it.market}:${it.symbol.uppercase()}" }.take(15)
                }
            }
        }
    }

    val newCashMinor = remember(newCashText, baseCurrency) {
        if (newCashText.isBlank()) {
            0L
        } else {
            (MoneyMath.parseMinorUnits(newCashText, baseCurrency) as? MoneyParseResult.Ok)?.value?.coerceAtLeast(0L) ?: 0L
        }
    }

    val computation = remember(
        holdings,
        targets,
        targetKind,
        mode,
        mergeEquivalentIndices,
        newCashMinor,
        liquidCashMinor,
    ) {
        PortfolioRebalanceEngine.compute(
            holdings = holdings,
            targets = targets,
            targetKind = targetKind,
            mode = mode,
            mergeEquivalentIndices = mergeEquivalentIndices,
            incrementalCashBaseMinor = newCashMinor,
            cashBaseMinor = liquidCashMinor,
        )
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .testTag("screen_strategy_rebalance"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        snackbarHost = { SnackbarHost(snackbarHostState) },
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
                title = { Text(if (isZh) "策略配比与再平衡" else "Strategy & Rebalance") },
                actions = {
                    IconButton(
                        onClick = {
                            saveStrategyName = savedStrategies.firstOrNull { it.id == activeStrategyId }?.name.orEmpty()
                            showSaveStrategyDialog = true
                        },
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("btn_save_rebalance_strategy"),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.BookmarkAdd,
                            contentDescription = if (isZh) "保存策略" else "Save strategy",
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
            // Saved Strategies Strip
            if (savedStrategies.isNotEmpty()) {
                item {
                    SectionCard(title = if (isZh) "已保存的目标策略" else "Saved Strategies") {
                        SegmentedPillBar(
                            items = savedStrategies.map { it.id },
                            selectedItem = activeStrategyId ?: savedStrategies.first().id,
                            onSelect = { id ->
                                val picked = savedStrategies.firstOrNull { it.id == id } ?: return@SegmentedPillBar
                                activeStrategyId = picked.id
                                targetKind = picked.targetKind
                                mergeEquivalentIndices = picked.mergeEquivalentIndices
                                targets = picked.targets
                            },
                            labelProvider = { id ->
                                savedStrategies.firstOrNull { it.id == id }?.name ?: id
                            },
                        )
                        activeStrategyId?.let { curId ->
                            val curStrat = savedStrategies.firstOrNull { it.id == curId }
                            if (curStrat != null) {
                                Spacer(modifier = Modifier.height(6.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End,
                                ) {
                                    TextButton(
                                        onClick = {
                                            scope.launch {
                                                val remaining = container.preferencesRepo.deleteRebalanceStrategy(curId)
                                                savedStrategies = remaining
                                                activeStrategyId = remaining.firstOrNull()?.id
                                                snackbarHostState.showSnackbar(
                                                    if (isZh) "已删除策略「${curStrat.name}」" else "Deleted strategy ${curStrat.name}",
                                                )
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Rounded.Delete, null, tint = colors.statusDanger, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text(if (isZh) "删除当前策略" else "Delete Strategy", color = colors.statusDanger)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Target Mode + Rebalance Mode + Index Merge
            item {
                SectionCard(
                    title = if (isZh) "配置维度与执行策略" else "Target Granularity & Strategy Mode",
                    borderColor = colors.accentBorder,
                ) {
                    SegmentedPillBar(
                        items = RebalanceTargetKind.entries,
                        selectedItem = targetKind,
                        onSelect = { nextKind ->
                            if (nextKind != targetKind) {
                                targetKind = nextKind
                                targets = if (nextKind == RebalanceTargetKind.HOLDING) {
                                    listOf(
                                        RebalanceTargetLine("US:QQQ", "QQQ", "Invesco QQQ (纳斯达克100)", "US", 5000),
                                        RebalanceTargetLine("US:VOO", "VOO", "Vanguard S&P 500 (标普500)", "US", 5000),
                                    )
                                } else {
                                    listOf(
                                        RebalanceTargetLine("equity_us", null, localizedAssetClassLabel("equity_us", isZh), "US", 5000, assetClass = "equity_us"),
                                        RebalanceTargetLine("equity_cn", null, localizedAssetClassLabel("equity_cn", isZh), "CN_A", 2000, assetClass = "equity_cn"),
                                        RebalanceTargetLine("gold", null, localizedAssetClassLabel("gold", isZh), "GOLD_CN", 1500, assetClass = "gold"),
                                        RebalanceTargetLine("cash", null, localizedAssetClassLabel("cash", isZh), "CASH_FI", 1500, assetClass = "cash"),
                                    )
                                }
                            }
                        },
                        labelProvider = { k ->
                            when (k) {
                                RebalanceTargetKind.HOLDING -> if (isZh) "单个标的配比" else "By Holding"
                                RebalanceTargetKind.ASSET_CLASS -> if (isZh) "资产大类配比" else "By Asset Class"
                            }
                        },
                        itemTestTag = { "rebal_kind_${it.name.lowercase()}" },
                    )

                    Spacer(modifier = Modifier.height(10.dp))
                    SegmentedPillBar(
                        items = RebalanceStrategyMode.entries,
                        selectedItem = mode,
                        onSelect = { mode = it },
                        labelProvider = { m ->
                            when (m) {
                                RebalanceStrategyMode.FULL_REBALANCE -> if (isZh) "变动现有资金（全量）" else "Full Rebalance"
                                RebalanceStrategyMode.INCREMENTAL_BUY_ONLY -> if (isZh) "纯后续补仓（只买不卖）" else "Buy-Only New Cash"
                            }
                        },
                        itemTestTag = { "rebal_mode_${it.name.lowercase()}" },
                    )

                    if (targetKind == RebalanceTargetKind.HOLDING) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (isZh) "合并同跟踪指数标的" else "Merge Equivalent Index Vehicles",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = if (isZh) "如已持有的 513100 / 016532 自动并入 QQQ 目标权重" else "Aggregates held 513100/016532 into QQQ target weight",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                            Switch(
                                checked = mergeEquivalentIndices,
                                onCheckedChange = { mergeEquivalentIndices = it },
                                modifier = Modifier.testTag("switch_rebal_index_merge"),
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = newCashText,
                        onValueChange = { newCashText = it },
                        label = {
                            Text(
                                if (mode == RebalanceStrategyMode.INCREMENTAL_BUY_ONLY) {
                                    if (isZh) "本次新增补仓资金 ($baseCurrency)" else "New Cash to Invest ($baseCurrency)"
                                } else {
                                    if (isZh) "同时追加的新增资金（可选，$baseCurrency）" else "Optional Additional Cash ($baseCurrency)"
                                },
                            )
                        },
                        visualTransformation = sensitiveTransformation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("input_rebal_new_cash"),
                    )
                }
            }

            // Target Weights Editor Card
            item {
                SectionCard(
                    title = if (isZh) "目标权重配置" else "Target Allocation Weights",
                    subtitle = if (computation.isTargetSumValid) {
                        if (isZh) "权重合计 100.0% · 支持已持有与未持有标的" else "Total 100.0% · Supports held & unheld targets"
                    } else {
                        val pct = computation.targetSumBps / 100.0
                        if (isZh) "当前合计 ${String.format(java.util.Locale.US, "%.1f", pct)}%，需严格等于 100%" else "Current sum ${String.format(java.util.Locale.US, "%.1f", pct)}%; must equal 100%"
                    },
                    trailing = {
                        IconButton(
                            onClick = { showAddTargetDialog = true },
                            modifier = Modifier
                                .size(48.dp)
                                .testTag("btn_rebal_add_target"),
                        ) {
                            Icon(Icons.Rounded.Add, contentDescription = if (isZh) "添加目标" else "Add target", tint = colors.accent)
                        }
                    },
                ) {
                    // Quick preset actions
                    if (targetKind == RebalanceTargetKind.HOLDING) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedButton(
                                onClick = {
                                    targets = listOf(
                                        RebalanceTargetLine("US:QQQ", "QQQ", "Invesco QQQ (纳斯达克100)", "US", 5000),
                                        RebalanceTargetLine("US:VOO", "VOO", "Vanguard S&P 500 (标普500)", "US", 5000),
                                    )
                                },
                                modifier = Modifier.weight(1f).heightIn(min = 40.dp),
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = PaddingValues(horizontal = 8.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                            ) {
                                Text("QQQ 50% / VOO 50%", style = MaterialTheme.typography.labelSmall, color = colors.inkPrimary, maxLines = 1)
                            }
                            if (holdings.isNotEmpty()) {
                                OutlinedButton(
                                    onClick = {
                                        val top = holdings.filter { (it.marketValueBaseMinor ?: 0L) > 0L }.take(8)
                                        if (top.isNotEmpty()) {
                                            val raw = top.map { h ->
                                                RebalanceTargetLine(
                                                    key = "${h.market}:${h.symbol}",
                                                    symbol = h.symbol,
                                                    displayName = h.name,
                                                    market = h.market,
                                                    targetBps = (10_000 / top.size).coerceAtLeast(100),
                                                )
                                            }
                                            targets = PortfolioRebalanceEngine.normalizeTargetsTo10000Bps(raw)
                                        }
                                    },
                                    modifier = Modifier.weight(1f).heightIn(min = 40.dp),
                                    shape = RoundedCornerShape(10.dp),
                                    contentPadding = PaddingValues(horizontal = 8.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                ) {
                                    Text(if (isZh) "从当前持仓导入" else "Import Holdings", style = MaterialTheme.typography.labelSmall, color = colors.accent, maxLines = 1)
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                    }

                    targets.forEachIndexed { idx, line ->
                        if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                        val pctVal = line.targetBps / 100f
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = line.displayName,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    line.symbol?.let { sym ->
                                        Text(
                                            text = "$sym · ${localizedMarketLabel(line.market, isZh)}",
                                            style = GildstepType.tabularLabel,
                                            color = colors.inkMuted,
                                        )
                                    }
                                }
                                StatusPill(
                                    text = "${String.format(java.util.Locale.US, "%.0f", pctVal)}%",
                                    color = colors.accent,
                                    backgroundColor = colors.accentSoft,
                                )
                                if (targets.size > 1) {
                                    IconButton(
                                        onClick = { targets = targets.filterIndexed { i, _ -> i != idx } },
                                        modifier = Modifier.size(36.dp),
                                    ) {
                                        Icon(Icons.Rounded.Delete, null, tint = colors.inkMuted, modifier = Modifier.size(18.dp))
                                    }
                                }
                            }
                            Slider(
                                value = pctVal.coerceIn(0f, 100f),
                                onValueChange = { nextPct ->
                                    val bps = (nextPct.roundToInt().coerceIn(0, 100)) * 100
                                    targets = targets.mapIndexed { i, t -> if (i == idx) t.copy(targetBps = bps) else t }
                                },
                                valueRange = 0f..100f,
                                colors = SliderDefaults.colors(
                                    thumbColor = colors.accent,
                                    activeTrackColor = colors.accent,
                                    inactiveTrackColor = colors.elevated,
                                ),
                            )
                        }
                    }

                    if (!computation.isTargetSumValid && targets.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Button(
                            onClick = { targets = PortfolioRebalanceEngine.normalizeTargetsTo10000Bps(targets) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp)
                                .testTag("btn_rebal_normalize"),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                        ) {
                            Icon(Icons.Rounded.Tune, null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (isZh) "一键归一化至 100%" else "Normalize Weights to 100%")
                        }
                    }
                }
            }

            // Computation Output Plan
            item {
                SectionCard(
                    title = if (isZh) "执行建议明细" else "Execution Action Plan",
                    subtitle = if (mode == RebalanceStrategyMode.INCREMENTAL_BUY_ONLY) {
                        if (isZh) "严格只买不卖，优先补足最欠配标的" else "Strictly buy-only, prioritizing most underweight targets"
                    } else {
                        if (isZh) "按目标比例动态买卖调仓" else "Sell overweight & buy underweight to reach target weights"
                    },
                    borderColor = colors.accentBorder,
                    trailing = {
                        OutlinedButton(
                            onClick = {
                                val text = PortfolioRebalanceEngine.formatChecklistText(
                                    result = computation,
                                    currency = baseCurrency,
                                    privacyMasked = privacyMasked,
                                    isZh = isZh,
                                )
                                clipboard.setText(AnnotatedString(text))
                                scope.launch {
                                    snackbarHostState.showSnackbar(
                                        if (isZh) "已复制再平衡执行清单" else "Copied rebalance checklist",
                                    )
                                }
                            },
                            modifier = Modifier
                                .heightIn(min = 40.dp)
                                .testTag("btn_rebal_copy_checklist"),
                            shape = RoundedCornerShape(10.dp),
                            contentPadding = PaddingValues(horizontal = 10.dp),
                            border = BorderStroke(1.dp, colors.accentBorder),
                        ) {
                            Icon(Icons.Rounded.ContentCopy, null, tint = colors.accent, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(if (isZh) "复制清单" else "Copy", color = colors.accent, style = MaterialTheme.typography.labelMedium)
                        }
                    },
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        RebalanceKpiTile(
                            label = if (isZh) "当前组合" else "Current",
                            amountMinor = computation.totalCurrentValueBaseMinor,
                            currency = baseCurrency,
                            privacyMasked = privacyMasked,
                            modifier = Modifier.weight(1f),
                        )
                        RebalanceKpiTile(
                            label = if (isZh) "预计买入" else "Total Buy",
                            amountMinor = computation.totalBuyAmountBaseMinor,
                            currency = baseCurrency,
                            privacyMasked = privacyMasked,
                            accentColor = colors.statusOk,
                            modifier = Modifier.weight(1f),
                        )
                        if (mode == RebalanceStrategyMode.FULL_REBALANCE) {
                            RebalanceKpiTile(
                                label = if (isZh) "预计卖出" else "Total Sell",
                                amountMinor = computation.totalSellAmountBaseMinor,
                                currency = baseCurrency,
                                privacyMasked = privacyMasked,
                                accentColor = colors.statusWarn,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    if (!computation.isTargetSumValid) {
                        Text(
                            text = if (isZh) "请先点击「一键归一化至 100%」使权重总和等于 100%。" else "Tap Normalize to make target weights sum to 100%.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    } else if (computation.actions.isEmpty()) {
                        Text(
                            text = if (isZh) "暂无可执行建议，请添加目标标的或输入新增资金。" else "Add targets or new cash to compute actions.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    } else {
                        computation.actions.forEachIndexed { idx, action ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                            RebalanceActionRow(
                                item = action,
                                baseCurrency = baseCurrency,
                                privacyMasked = privacyMasked,
                                isZh = isZh,
                            )
                        }
                    }
                }
            }
        }
    }

    // Add Target Dialog (Holding Search or Asset Class Picker)
    if (showAddTargetDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showAddTargetDialog = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = if (targetKind == RebalanceTargetKind.HOLDING) {
                        if (isZh) "添加目标标的（支持未持有）" else "Add Target Holding (Held or Unheld)"
                    } else {
                        if (isZh) "添加资产大类目标" else "Add Asset Class Target"
                    },
                    color = colors.inkPrimary,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (targetKind == RebalanceTargetKind.HOLDING) {
                        OutlinedTextField(
                            value = searchQuery,
                            onValueChange = { searchQuery = it },
                            leadingIcon = { Icon(Icons.Rounded.Search, null, tint = colors.inkMuted) },
                            label = { Text(if (isZh) "搜索代码或名称（如 QQQ / VOO / 513100）" else "Search ticker or name (QQQ / VOO / 513100)") },
                            singleLine = true,
                            colors = gildstepFieldColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        searchResults.take(6).forEach { res ->
                            Surface(
                                shape = RoundedCornerShape(10.dp),
                                color = colors.elevated,
                                border = BorderStroke(1.dp, colors.border),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        val key = "${res.market}:${res.symbol.uppercase()}"
                                        if (targets.none { it.key.equals(key, ignoreCase = true) }) {
                                            targets = targets + RebalanceTargetLine(
                                                key = key,
                                                symbol = res.symbol.uppercase(),
                                                displayName = res.displayName(isZh),
                                                market = res.market,
                                                targetBps = 2000,
                                            )
                                        }
                                        searchQuery = ""
                                        showAddTargetDialog = false
                                    },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(res.displayName(isZh), style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text("${res.symbol} · ${localizedMarketLabel(res.market, isZh)}", style = GildstepType.tabularLabel, color = colors.inkMuted)
                                    }
                                    if (res.isLocalHolding) {
                                        StatusPill(text = if (isZh) "已持有" else "Held", color = colors.accent, backgroundColor = colors.accentSoft)
                                    }
                                }
                            }
                        }
                        if (searchQuery.trim().isNotEmpty() && searchResults.none { it.symbol.equals(searchQuery.trim(), ignoreCase = true) }) {
                            OutlinedButton(
                                onClick = {
                                    val sym = searchQuery.trim().uppercase()
                                    val mkt = if (sym.length == 6 && sym.all { it.isDigit() }) "CN_ETF" else "US"
                                    val key = "$mkt:$sym"
                                    if (targets.none { it.key.equals(key, ignoreCase = true) }) {
                                        targets = targets + RebalanceTargetLine(key, sym, sym, mkt, 2000)
                                    }
                                    searchQuery = ""
                                    showAddTargetDialog = false
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(if (isZh) "直接添加代码「${searchQuery.trim().uppercase()}」" else "Add Ticker ${searchQuery.trim().uppercase()}")
                            }
                        }
                    } else {
                        ASSET_CLASS_CHOICES.filter { cls -> targets.none { it.key == cls } }.forEach { cls ->
                            OutlinedButton(
                                onClick = {
                                    targets = targets + RebalanceTargetLine(
                                        key = cls,
                                        symbol = null,
                                        displayName = localizedAssetClassLabel(cls, isZh),
                                        market = "GLOBAL",
                                        targetBps = 1000,
                                        assetClass = cls,
                                    )
                                    showAddTargetDialog = false
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(localizedAssetClassLabel(cls, isZh), color = colors.inkPrimary)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showAddTargetDialog = false }) {
                    Text(stringResource(R.string.action_close), color = colors.inkSecondary)
                }
            },
        )
    }

    // Save Strategy Dialog
    if (showSaveStrategyDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showSaveStrategyDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "保存自定义策略" else "Save Custom Strategy", color = colors.inkPrimary) },
            text = {
                OutlinedTextField(
                    value = saveStrategyName,
                    onValueChange = { saveStrategyName = it },
                    label = { Text(if (isZh) "策略名称（如 美股双核 50/50）" else "Strategy Name") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    enabled = saveStrategyName.isNotBlank() && targets.isNotEmpty(),
                    onClick = {
                        val normalized = PortfolioRebalanceEngine.normalizeTargetsTo10000Bps(targets)
                        targets = normalized
                        val strategy = SavedRebalanceStrategy(
                            id = activeStrategyId ?: "strat-${UUID.randomUUID().toString().take(8)}",
                            name = saveStrategyName.trim(),
                            targetKind = targetKind,
                            mergeEquivalentIndices = mergeEquivalentIndices,
                            targets = normalized,
                            updatedAtUtc = Instant.now().toString(),
                        )
                        scope.launch {
                            val updated = container.preferencesRepo.saveRebalanceStrategy(strategy)
                            savedStrategies = updated
                            activeStrategyId = strategy.id
                            showSaveStrategyDialog = false
                            snackbarHostState.showSnackbar(
                                if (isZh) "已保存策略「${strategy.name}」" else "Saved strategy ${strategy.name}",
                            )
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(stringResource(R.string.action_save))
                }
            },
            dismissButton = {
                TextButton(onClick = { showSaveStrategyDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun RebalanceKpiTile(
    label: String,
    amountMinor: Long,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
    accentColor: androidx.compose.ui.graphics.Color? = null,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Spacer(modifier = Modifier.height(4.dp))
            MaskedAmountText(
                amountMinor = amountMinor,
                currency = currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                color = accentColor ?: colors.inkPrimary,
                animated = false,
            )
        }
    }
}

@Composable
private fun RebalanceActionRow(
    item: RebalanceActionItem,
    baseCurrency: String,
    privacyMasked: Boolean,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    val (pillLabel, pillFg, pillBg) = when (item.actionKind) {
        PortfolioRebalanceEngine.ACTION_BUY -> Triple(
            if (isZh) "买入" else "BUY",
            colors.statusOk,
            colors.statusOkSoft,
        )
        PortfolioRebalanceEngine.ACTION_SELL -> Triple(
            if (isZh) "卖出" else "SELL",
            colors.statusWarn,
            colors.statusWarnSoft,
        )
        else -> Triple(
            if (isZh) "持有" else "HOLD",
            colors.inkSecondary,
            colors.elevated,
        )
    }
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                StatusPill(text = pillLabel, color = pillFg, backgroundColor = pillBg)
                Text(
                    text = item.displayName,
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.inkPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val curPct = String.format(java.util.Locale.US, "%.1f%%", item.currentWeightBps / 100.0)
            val tgtPct = String.format(java.util.Locale.US, "%.1f%%", item.targetWeightBps / 100.0)
            val postPct = String.format(java.util.Locale.US, "%.1f%%", item.postActionWeightBps / 100.0)
            Text(
                text = if (isZh) "当前 $curPct → 目标 $tgtPct（调后 $postPct）" else "$curPct → $tgtPct (Post $postPct)",
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
            )
            if (item.mergedSourceSymbols.isNotEmpty()) {
                Text(
                    text = if (isZh) "已合并同指数持仓：${item.mergedSourceSymbols.joinToString(", ")}" else "Merged index holdings: ${item.mergedSourceSymbols.joinToString(", ")}",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.accent,
                )
            }
        }
        Spacer(modifier = Modifier.width(8.dp))
        Column(horizontalAlignment = Alignment.End) {
            MaskedAmountText(
                amountMinor = item.suggestedAmountBaseMinor,
                currency = baseCurrency,
                privacyMasked = privacyMasked,
                style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                color = if (item.actionKind == PortfolioRebalanceEngine.ACTION_HOLD) colors.inkMuted else pillFg,
                animated = false,
            )
            if (!privacyMasked && item.estimatedShares != null && item.estimatedShares > 0.0 && item.actionKind != PortfolioRebalanceEngine.ACTION_HOLD) {
                Text(
                    text = if (isZh) "约 ${String.format(java.util.Locale.US, "%.2f", item.estimatedShares)} 份" else "~${String.format(java.util.Locale.US, "%.2f", item.estimatedShares)} sh",
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
            }
        }
    }
}
