package io.github.suirinx.gildstep.ui.screens.market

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.market.CategorizedIndexItem
import io.github.suirinx.gildstep.market.IndexDirectoryCategory
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel
import java.util.Locale

/**
 * Batch 4: **Categorized `市场指数` Directory** Screen (`美股大盘 | 美股行业 | 指数期货参考 | 全球指数`)
 * with real 52W peak drawdown & 1-tap jump to native K-Line.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MarketIndicesDirectoryScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
    onOpenKline: (symbol: String, nameZh: String, nameEn: String, market: String) -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var activeCategory by rememberSaveable { mutableStateOf(IndexDirectoryCategory.US_BROAD) }

    LaunchedEffect(Unit) {
        viewModel.refreshIndicesAndOvernight()
    }

    val filtered = state.categorizedIndices.filter { it.category == activeCategory }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_indices_directory"),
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
                title = { Text(if (isZh) "全球市场指数目录" else "Global Market Indices") },
                actions = {
                    IconButton(onClick = { viewModel.refreshIndicesAndOvernight() }, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Rounded.Refresh, contentDescription = if (isZh) "刷新" else "Refresh", tint = colors.accent)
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
            if (state.isLoading) {
                item {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent, trackColor = colors.elevated)
                }
            }
            item {
                SegmentedPillBar(
                    items = IndexDirectoryCategory.entries,
                    selectedItem = activeCategory,
                    onSelect = { activeCategory = it },
                    labelProvider = { cat -> if (isZh) cat.labelZh else cat.labelEn },
                )
            }
            if (activeCategory == IndexDirectoryCategory.INDEX_FUTURES) {
                item {
                    SectionCard(borderColor = colors.accentBorder) {
                        Text(
                            text = if (isZh) {
                                "提示：NQ=F / ES=F / YM=F 仅为公开股指期货行情参考（用于盘前/夜盘情绪观察），星阶严格禁止在资产账本中记入合约或杠杆衍生品。"
                            } else {
                                "Notice: NQ=F / ES=F / YM=F are reference-only market sentiment indicators. Futures contracts are strictly excluded from ledger holdings."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }
            itemsIndexed(filtered, key = { idx, item -> "${item.code}_$idx" }) { _, item ->
                IndexDirectoryCard(
                    item = item,
                    isZh = isZh,
                    onClick = {
                        val mkt = when (item.category) {
                            IndexDirectoryCategory.GLOBAL -> if (item.code == "CSI300") "CN_A" else if (item.code.startsWith("HS")) "HK" else "US"
                            else -> "US"
                        }
                        onOpenKline(item.yahooSymbol, item.nameZh, item.nameEn, mkt)
                    },
                )
            }
        }
    }
}

@Composable
private fun IndexDirectoryCard(
    item: CategorizedIndexItem,
    isZh: Boolean,
    onClick: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = if (isZh) item.nameZh else item.nameEn,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    if (item.isReferenceFuturesOnly) {
                        StatusPill(
                            text = if (isZh) "仅供参考" else "Ref Only",
                            color = colors.statusWarn,
                            backgroundColor = colors.statusWarnSoft,
                        )
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                val ddStr = item.drawdown52wBps?.let { bps ->
                    if (isZh) "距52周高点 ${PrivacyFormatters.formatReturnBps(bps)}" else "52W DD ${PrivacyFormatters.formatReturnBps(bps)}"
                } ?: if (isZh) "52周高点待刷新" else "52W high pending"
                Text(
                    text = "${item.code} · $ddStr",
                    style = GildstepType.tabularLabel,
                    color = colors.inkMuted,
                )
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    text = item.lastPrice?.let { String.format(Locale.US, "%,.2f", it) } ?: PrivacyFormatters.PLACEHOLDER_EMPTY,
                    style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                    color = colors.inkPrimary,
                )
                Spacer(modifier = Modifier.height(2.dp))
                PnlBadge(bps = item.changeBps)
            }
        }
    }
}
