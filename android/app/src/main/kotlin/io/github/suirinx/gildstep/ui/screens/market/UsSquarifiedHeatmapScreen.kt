package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.analytics.MarketRadarAnalytics
import io.github.suirinx.gildstep.domain.analytics.PortfolioCompositionEngine
import io.github.suirinx.gildstep.domain.analytics.SquarifiedTreemapLayout
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapCategory
import io.github.suirinx.gildstep.domain.analytics.UsHeatmapQuoteTile
import io.github.suirinx.gildstep.domain.money.UsStockNamePolicy
import io.github.suirinx.gildstep.market.Round5MarketFeedService
import io.github.suirinx.gildstep.market.UsExtendedQuoteSnapshot
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max

enum class HeatmapAreaMode(val prefKey: String) {
    BY_CHANGE_ABS("change_abs"),
    BY_MARKET_CAP("market_cap"),
    MY_HOLDINGS("my_holdings");

    companion object {
        fun fromPrefKey(raw: String?): HeatmapAreaMode =
            entries.firstOrNull { it.prefKey.equals(raw, ignoreCase = true) } ?: BY_CHANGE_ABS
    }
}

private enum class HeatmapViewMode {
    TREEMAP,
    LIST,
}

/**
 * Pure helper verified by R6-08, R6-09 & Round 7 Wave 1 golden tests:
 * - Supports ALL **Top 30** flagship US tickers (`NVDA..GLD`) with real live `%` & Tencent/Yahoo `marketCapUsd`!
 * - 3 instant area weighting modes:
 *   1. `BY_CHANGE_ABS`: `areaWeight = max(0.35, abs(changeBps / 100.0))`
 *   2. `BY_MARKET_CAP`: real `marketCapUsd` (NEVER mixes USD market cap with manual catalog weight bps!)
 *   3. `MY_HOLDINGS`: direct + look-through holding weight (NEVER puts holding portfolio weight in the daily `%` slot!)
 */
object UsHeatmapModelBuilder {
    data class NormalizedTile(
        val input: SquarifiedTreemapLayout.TreemapInputItem,
        val displayName: String,
        val market: String,
        val holdingWeightBps: Int? = null,
        val marketCapUsd: Double? = null,
        val isSyntheticBucket: Boolean = false,
        val canOpenKline: Boolean = true,
    )

    fun buildHotUsTiles(
        usTiles: List<UsHeatmapQuoteTile>,
        extendedQuotes: Map<String, UsExtendedQuoteSnapshot>,
        isZh: Boolean,
        limit: Int = 30,
        areaMode: HeatmapAreaMode = HeatmapAreaMode.BY_MARKET_CAP,
    ): List<NormalizedTile> {
        val tileBySym = usTiles.associateBy { it.symbol.uppercase(Locale.US) }
        val catalogBySym = MarketRadarAnalytics.US_HEATMAP_CATALOG.associateBy { it.symbol.uppercase(Locale.US) }
        val orderedSymbols: List<String> = if (usTiles.isNotEmpty() && limit <= 28 && areaMode == HeatmapAreaMode.BY_MARKET_CAP &&
            usTiles.none { it.symbol.uppercase(Locale.US) == "VOO" }
        ) {
            usTiles.take(limit).map { it.symbol.uppercase(Locale.US) }
        } else {
            (Round5MarketFeedService.TOP_30_US_HEATMAP_SYMBOLS + usTiles.map { it.symbol.uppercase(Locale.US) })
                .distinct()
                .take(limit)
        }

        val resolvedRows = orderedSymbols.map { sym ->
            val t = tileBySym[sym]
            val catItem = catalogBySym[sym]
            val ext = extendedQuotes[sym]
            val liveChangeBps = ext?.regularChangeBps ?: t?.takeIf { it.isLive }?.changeBps
            val capUsd = ext?.marketCapUsd?.takeIf { it.isFinite() && it > 0.0 }
            val name = t?.officialName
                ?: catItem?.officialName
                ?: UsStockNamePolicy.resolveCanonicalUsName(sym, rawName = sym)
            val category = t?.category ?: catItem?.category ?: when (sym) {
                "QQQ", "SPY", "VOO", "SMH", "SOXX", "GLD" -> UsHeatmapCategory.ETF
                else -> UsHeatmapCategory.POPULAR
            }
            QuadRow(sym, name, category, liveChangeBps, capUsd)
        }

        return when (areaMode) {
            HeatmapAreaMode.BY_CHANGE_ABS -> resolvedRows.map { r ->
                val absPct = r.liveChangeBps?.let { abs(it / 100.0) } ?: 0.0
                val area = max(0.35, absPct)
                NormalizedTile(
                    input = SquarifiedTreemapLayout.TreemapInputItem(
                        id = r.symbol,
                        label = r.symbol,
                        groupKey = if (isZh) r.category.labelZh else r.category.labelEn,
                        areaWeight = area,
                        changeBps = r.liveChangeBps,
                        subLabel = r.name,
                    ),
                    displayName = r.name,
                    market = "US",
                    marketCapUsd = r.capUsd,
                )
            }

            HeatmapAreaMode.BY_MARKET_CAP -> {
                val capped = resolvedRows.filter { (it.capUsd ?: 0.0) > 0.0 }
                // R6-09 Honesty: NEVER mix real USD market caps with manual bps!
                // If ALL rows have real caps -> use real caps on all.
                // If a strong subset (>= 12 equities, e.g. Top 24 stocks excluding commodity/index ETFs) has real caps ->
                // weight strictly those capped equities by real USD market cap so `按市值` shows authentic cap-sized tiles!
                // Otherwise (e.g. partial 1-2 mock quotes) -> pass null so honest equal-area fallback triggers!
                val useRealCaps = capped.size == resolvedRows.size && resolvedRows.isNotEmpty()
                val useCappedEquitiesOnly = !useRealCaps && capped.size >= 12
                val targetRows = if (useCappedEquitiesOnly) capped else resolvedRows
                targetRows.map { r ->
                    NormalizedTile(
                        input = SquarifiedTreemapLayout.TreemapInputItem(
                            id = r.symbol,
                            label = r.symbol,
                            groupKey = if (isZh) r.category.labelZh else r.category.labelEn,
                            areaWeight = if (useRealCaps || useCappedEquitiesOnly) r.capUsd else null,
                            changeBps = r.liveChangeBps,
                            subLabel = r.name,
                        ),
                        displayName = r.name,
                        market = "US",
                        marketCapUsd = r.capUsd,
                    )
                }
            }

            HeatmapAreaMode.MY_HOLDINGS -> emptyList()
        }
    }

    private data class QuadRow(
        val symbol: String,
        val name: String,
        val category: UsHeatmapCategory,
        val liveChangeBps: Int?,
        val capUsd: Double?,
    )

    private val SYNTHETIC_BUCKET_PREFIXES = listOf("__index_tail_", "__cash_buffer__", "__other_", "__undisclosed__")
    private val VALID_TICKER_RE = Regex("^[A-Z0-9]{1,8}(?:[.-][A-Z0-9]{1,3})?$")

    internal fun isSyntheticCompositionKey(key: String): Boolean {
        val lower = key.trim().lowercase(Locale.US)
        return lower.startsWith("__") || SYNTHETIC_BUCKET_PREFIXES.any { lower.startsWith(it) }
    }

    fun buildMyHoldingsTiles(
        composition: PortfolioCompositionEngine.PortfolioCompositionSnapshot?,
        extendedQuotes: Map<String, UsExtendedQuoteSnapshot>,
        usTiles: List<UsHeatmapQuoteTile>,
        isZh: Boolean,
    ): List<NormalizedTile> {
        val tileBySym = usTiles.associateBy { it.symbol.uppercase() }
        val slices = composition?.byLookthrough.orEmpty()
            .filter { it.valueBaseMinor > 0L }
        return slices.map { s ->
            val synthetic = isSyntheticCompositionKey(s.key)
            // Extract structured symbol directly from canonical slice key (NEVER regex-scrape displayName!)
            val rawKey = s.key.trim().uppercase(Locale.US)
            val keyParts = rawKey.split(':')
            val (sym, explicitMarket) = when {
                synthetic -> rawKey to "NON_STANDARD"
                keyParts.size >= 4 -> keyParts.last() to keyParts.first()
                keyParts.size == 2 -> keyParts[1] to keyParts[0]
                else -> rawKey to ""
            }
            val validNavigableTicker = !synthetic && VALID_TICKER_RE.matches(sym)
            val ext = if (validNavigableTicker) extendedQuotes[sym] else null
            val t = if (validNavigableTicker) tileBySym[sym] else null
            val realDailyChangeBps = ext?.regularChangeBps ?: t?.takeIf { it.isLive }?.changeBps
            val resolvedMarket = when {
                explicitMarket.isNotEmpty() -> explicitMarket
                synthetic -> "NON_STANDARD"
                sym.all { it.isDigit() } && sym.length == 6 -> "CN_A"
                sym.all { it.isDigit() } && sym.length == 5 -> "HK"
                else -> "US"
            }
            val tileLabel = if (synthetic) {
                (if (isZh) s.labelZh else s.labelEn).take(10)
            } else {
                sym
            }
            NormalizedTile(
                input = SquarifiedTreemapLayout.TreemapInputItem(
                    id = s.key,
                    label = tileLabel,
                    groupKey = if (synthetic) {
                        if (isZh) "汇总/现金项" else "Summary Bucket"
                    } else {
                        if (isZh) "穿透重仓" else "Look-Through"
                    },
                    areaWeight = s.valueBaseMinor.toDouble(),
                    changeBps = realDailyChangeBps, // NEVER substitute holding weight % here!
                    subLabel = s.labelZh,
                ),
                displayName = if (isZh) s.labelZh else s.labelEn,
                market = resolvedMarket,
                holdingWeightBps = s.weightBps,
                isSyntheticBucket = synthetic,
                canOpenKline = validNavigableTicker,
            )
        }
    }
}

/**
 * Round 7 Wave 1: **3-Mode Top-30 US Squarified Heatmap (`美股热力图`)**.
 *
 * - Top bar supports 3 instant 1-tap area modes: **`按涨跌幅 | 按市值 | 我的持仓`** (persisted!)
 * - Real market caps (`marketCapUsd`) + real daily `%` across Top 30 flagship US stocks & ETFs
 * - High-contrast >= 4.5:1 text on semantic gain/loss backgrounds + List View alternative
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UsSquarifiedHeatmapScreen(
    usTiles: List<UsHeatmapQuoteTile>,
    extendedQuotes: Map<String, UsExtendedQuoteSnapshot>,
    composition: PortfolioCompositionEngine.PortfolioCompositionSnapshot?,
    onBack: () -> Unit,
    onOpenKline: (symbol: String, name: String, market: String) -> Unit,
    initialAreaModeKey: String = "change_abs",
    onSelectAreaMode: (String) -> Unit = {},
    privacyMasked: Boolean = false,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var areaMode by rememberSaveable(initialAreaModeKey) {
        mutableStateOf(HeatmapAreaMode.fromPrefKey(initialAreaModeKey))
    }
    var viewMode by rememberSaveable { mutableStateOf(HeatmapViewMode.TREEMAP) }
    var bucketExplanationNote by remember { mutableStateOf<String?>(null) }

    val normalizedTiles = remember(areaMode, usTiles, extendedQuotes, composition, isZh) {
        when (areaMode) {
            HeatmapAreaMode.BY_CHANGE_ABS -> UsHeatmapModelBuilder.buildHotUsTiles(
                usTiles = usTiles,
                extendedQuotes = extendedQuotes,
                isZh = isZh,
                limit = 30,
                areaMode = HeatmapAreaMode.BY_CHANGE_ABS,
            )
            HeatmapAreaMode.BY_MARKET_CAP -> UsHeatmapModelBuilder.buildHotUsTiles(
                usTiles = usTiles,
                extendedQuotes = extendedQuotes,
                isZh = isZh,
                limit = 30,
                areaMode = HeatmapAreaMode.BY_MARKET_CAP,
            )
            HeatmapAreaMode.MY_HOLDINGS -> UsHeatmapModelBuilder.buildMyHoldingsTiles(
                composition = composition,
                extendedQuotes = extendedQuotes,
                usTiles = usTiles,
                isZh = isZh,
            )
        }
    }
    val tileMetaById = remember(normalizedTiles) { normalizedTiles.associateBy { it.input.id } }

    val treemap = remember(normalizedTiles) {
        SquarifiedTreemapLayout.computeGrouped(normalizedTiles.map { it.input }, width = 1f, height = 1f)
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_us_squarified_heatmap"),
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
                title = { Text(if (isZh) "美股热力图 · Top 30" else "US Stock Heatmap · Top 30") },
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
            // 3 Instant 1-Tap Area Weighting Modes (`按涨跌幅 | 按市值 | 我的持仓`)
            item {
                SegmentedPillBar(
                    items = HeatmapAreaMode.entries,
                    selectedItem = areaMode,
                    onSelect = { next ->
                        areaMode = next
                        onSelectAreaMode(next.prefKey)
                    },
                    labelProvider = { m ->
                        when (m) {
                            HeatmapAreaMode.BY_CHANGE_ABS -> if (isZh) "按涨跌幅" else "By Move %"
                            HeatmapAreaMode.BY_MARKET_CAP -> if (isZh) "按市值" else "By Mkt Cap"
                            HeatmapAreaMode.MY_HOLDINGS -> if (isZh) "我的持仓" else "My Holdings"
                        }
                    },
                    modifier = Modifier.testTag("pills_heatmap_area_mode"),
                )
            }

            item {
                SegmentedPillBar(
                    items = HeatmapViewMode.entries,
                    selectedItem = viewMode,
                    onSelect = { viewMode = it },
                    labelProvider = { m ->
                        when (m) {
                            HeatmapViewMode.TREEMAP -> if (isZh) "热力图" else "Heatmap"
                            HeatmapViewMode.LIST -> if (isZh) "列表视图" else "List View"
                        }
                    },
                )
            }

            if (areaMode == HeatmapAreaMode.BY_MARKET_CAP && treemap.usedEqualWeightFallback && treemap.rects.isNotEmpty() && viewMode == HeatmapViewMode.TREEMAP) {
                item {
                    SectionCard(borderColor = colors.statusWarn) {
                        Text(
                            text = if (isZh) {
                                "提示：当前离线或实时市值尚未返回，已暂按等面积展示（联网刷新或切换「按涨跌幅」即可按波动加权）。"
                            } else {
                                "Notice: Live market cap pending; showing equal-area grid until quotes refresh."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    }
                }
            }

            if (bucketExplanationNote != null) {
                item {
                    SectionCard(borderColor = colors.accentBorder) {
                        Text(
                            text = bucketExplanationNote.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }

            if (normalizedTiles.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (areaMode == HeatmapAreaMode.MY_HOLDINGS) {
                                if (isZh) "当前暂无可穿透计价的持仓，先在记一笔中添加持仓后即可查看。" else "No valued direct or look-through holdings yet."
                            } else {
                                if (isZh) "暂未获取行情数据，请联网刷新后重试。" else "No heatmap tiles available; connect to refresh."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkMuted,
                        )
                    }
                }
            } else if (viewMode == HeatmapViewMode.TREEMAP) {
                item {
                    val weightedCount = normalizedTiles.count { !it.isSyntheticBucket }
                    val cardTitle = when {
                        areaMode == HeatmapAreaMode.BY_CHANGE_ABS ->
                            if (isZh) "面积按涨跌幅强度加权 · 共 $weightedCount 只（点击看 K 线）" else "Sized by Move % · $weightedCount stocks (Tap for K-Line)"
                        areaMode == HeatmapAreaMode.MY_HOLDINGS ->
                            if (isZh) "面积按持仓/穿透占比加权 · 含 $weightedCount 项证券" else "Sized by Portfolio Weight · $weightedCount securities"
                        treemap.usedEqualWeightFallback ->
                            if (isZh) "等面积热力图 · 共 $weightedCount 只" else "Equal-Area Heatmap · $weightedCount stocks"
                        else ->
                            if (isZh) "面积按真实美股市值加权 · 共 $weightedCount 只" else "Sized by Real Market Cap · $weightedCount stocks"
                    }
                    SectionCard(title = cardTitle) {
                        BoxWithConstraints(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(460.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.elevated)
                                .testTag("canvas_squarified_treemap"),
                        ) {
                            val totalW = maxWidth
                            val totalH = maxHeight
                            treemap.rects.forEach { rect ->
                                val bps = rect.item.changeBps
                                val hasChange = bps != null
                                val intensity = if (bps != null) (abs(bps).toFloat() / 350f).coerceIn(0.45f, 0.92f) else 0f
                                val tileBg = when {
                                    !hasChange || bps == 0 -> colors.card
                                    bps > 0 -> lerpColor(Color(0xFF2B3538), colors.pnlUp, intensity * 0.72f)
                                    else -> lerpColor(Color(0xFF2B3538), colors.pnlDown, intensity * 0.72f)
                                }
                                val tileFg = if (hasChange && bps != 0) Color(0xFFF7F8F9) else colors.inkPrimary
                                val tileSubFg = if (hasChange && bps != 0) Color(0xFFE8ECEE) else colors.inkSecondary

                                val tileW = totalW * rect.width
                                val tileH = totalH * rect.height
                                val meta = tileMetaById[rect.item.id]
                                Box(
                                    modifier = Modifier
                                        .offset(x = totalW * rect.x, y = totalH * rect.y)
                                        .size(width = tileW, height = tileH)
                                        .padding(1.5.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(tileBg)
                                        .border(0.75.dp, colors.border, RoundedCornerShape(6.dp))
                                        .clickable {
                                            if (meta?.isSyntheticBucket == true || meta?.canOpenKline == false) {
                                                bucketExplanationNote = if (privacyMasked) {
                                                    if (isZh) "该色块为组合汇总/现金缓冲项（隐私模式下已隐藏明细），无独立个股 K 线。" else "Summary/cash bucket (details hidden in Privacy mode); no individual K-line."
                                                } else if (isZh) {
                                                    "「${meta.displayName}」为组合汇总或现金/尾仓项，不含单一可交易个股 K 线。"
                                                } else {
                                                    "\"${meta.displayName}\" is a portfolio aggregate/cash bucket without a single-stock K-line."
                                                }
                                            } else if (privacyMasked && areaMode == HeatmapAreaMode.MY_HOLDINGS) {
                                                // P1 #18: Never leak private holding metadata across navigation while privacyMasked is ON
                                                bucketExplanationNote = if (isZh) {
                                                    "隐私脱敏已开启：已屏蔽个人持仓热图跳转，关闭隐私脱敏后即可查看对应 K 线。"
                                                } else {
                                                    "Privacy Mask active: private holding K-line navigation is disabled until unmasked."
                                                }
                                            } else {
                                                bucketExplanationNote = null
                                                val safeName = if (privacyMasked) rect.item.label else (meta?.displayName ?: rect.item.label)
                                                onOpenKline(rect.item.label, safeName, meta?.market ?: "US")
                                            }
                                        }
                                        .padding(3.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    if (tileW >= 34.dp && tileH >= 24.dp) {
                                        val maskHoldingTile = privacyMasked && areaMode == HeatmapAreaMode.MY_HOLDINGS
                                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                            Text(
                                                text = if (maskHoldingTile) "****" else rect.item.label,
                                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                                color = tileFg,
                                                maxLines = 1,
                                            )
                                            if (tileW >= 56.dp && tileH >= 42.dp) {
                                                val pctTxt = if (maskHoldingTile) {
                                                    "****"
                                                } else {
                                                    bps?.let { String.format(Locale.US, "%+.1f%%", it / 100.0) } ?: "—"
                                                }
                                                Text(
                                                    text = pctTxt,
                                                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                                    color = tileSubFg,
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
            } else {
                itemsIndexed(normalizedTiles, key = { idx, tile -> "${tile.input.id}_$idx" }) { _, tile ->
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                if (tile.isSyntheticBucket || !tile.canOpenKline) {
                                    bucketExplanationNote = if (privacyMasked) {
                                        if (isZh) "该项为组合汇总/现金缓冲项（隐私模式下已隐藏明细）。" else "Summary/cash bucket (masked)."
                                    } else if (isZh) {
                                        "「${tile.displayName}」为组合汇总或现金/尾仓项，不含单一可交易个股 K 线。"
                                    } else {
                                        "\"${tile.displayName}\" is a portfolio aggregate/cash bucket without a single-stock K-line."
                                    }
                                } else if (privacyMasked && areaMode == HeatmapAreaMode.MY_HOLDINGS) {
                                    bucketExplanationNote = if (isZh) {
                                        "隐私脱敏已开启：已屏蔽个人持仓跳转，关闭隐私脱敏后即可查看对应 K 线。"
                                    } else {
                                        "Privacy Mask active: private holding K-line navigation is disabled."
                                    }
                                } else {
                                    bucketExplanationNote = null
                                    val safeName = if (privacyMasked) tile.input.label else tile.displayName
                                    onOpenKline(tile.input.label, safeName, tile.market)
                                }
                            },
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            val maskHoldingRow = privacyMasked && areaMode == HeatmapAreaMode.MY_HOLDINGS
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = if (maskHoldingRow) "**** · ****" else "${tile.input.label} · ${tile.displayName}",
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val subHint = when {
                                    tile.holdingWeightBps != null ->
                                        if (privacyMasked) {
                                            if (isZh) "穿透占比 ****" else "Weight ****"
                                        } else if (isZh) {
                                            "穿透占比 ${String.format(Locale.US, "%.1f%%", tile.holdingWeightBps / 100.0)}"
                                        } else {
                                            "Weight ${String.format(Locale.US, "%.1f%%", tile.holdingWeightBps / 100.0)}"
                                        }
                                    tile.marketCapUsd != null ->
                                        "${tile.input.groupKey} · ${formatMarketCapUsd(tile.marketCapUsd, isZh)}"
                                    else -> tile.input.groupKey
                                }
                                Text(
                                    text = subHint,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkMuted,
                                    maxLines = 1,
                                )
                            }
                            if (maskHoldingRow) {
                                Text("****", style = GildstepType.tabularLabel, color = colors.inkMuted)
                            } else {
                                PnlBadge(bps = tile.input.changeBps)
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun formatMarketCapUsd(capUsd: Double, isZh: Boolean): String = when {
    capUsd >= 1_000_000_000_000.0 ->
        if (isZh) String.format(Locale.US, "市值 $%.2f万亿", capUsd / 1_000_000_000_000.0)
        else String.format(Locale.US, "Cap $%.2fT", capUsd / 1_000_000_000_000.0)
    capUsd >= 1_000_000_000.0 ->
        if (isZh) String.format(Locale.US, "市值 $%.0f亿", capUsd / 100_000_000.0)
        else String.format(Locale.US, "Cap $%.0fB", capUsd / 1_000_000_000.0)
    else -> String.format(Locale.US, "$%.0fM", capUsd / 1_000_000.0)
}

private fun lerpColor(a: Color, b: Color, t: Float): Color {
    val clamped = t.coerceIn(0f, 1f)
    return Color(
        red = a.red + (b.red - a.red) * clamped,
        green = a.green + (b.green - a.green) * clamped,
        blue = a.blue + (b.blue - a.blue) * clamped,
        alpha = 1f,
    )
}
