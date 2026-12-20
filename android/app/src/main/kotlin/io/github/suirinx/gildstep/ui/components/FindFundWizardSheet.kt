package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.BookmarkAdd
import androidx.compose.material.icons.rounded.DocumentScanner
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.market.SymbolSearchResult
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedMarketLabel
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

enum class FindFundWizardMode {
    SEARCH_ADD,
    OCR_IMPORT,
}

/**
 * Round 6 Addendum A1 & #2 (`#144` / `#145`): Clean Full-Market **搜索与添加持仓** Sheet.
 *
 * Strictly 2 tabs (`搜索添加` | `截图导入`):
 * - ZERO hardcoded "当前库内基金数" direction/company/quota filter tabs!
 * - Empty input displays ZERO pre-listed bare funds — only a crisp search prompt.
 * - As soon as the user types `>= 1` character, queries BOTH local holdings and live public
 *   market APIs (`SymbolSearchService`: A-shares, CN ETFs, CN OTC/QDII funds, HK, US stocks & ETFs)
 *   and displays instant matching items right underneath with `+ 添加持仓` & `加入自选`.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FindFundWizardSheet(
    searchQuery: String,
    searchResults: List<SymbolSearchResult>,
    isSearching: Boolean,
    onSearchQueryChanged: (String) -> Unit,
    onDismiss: () -> Unit,
    onAddHolding: (symbol: String, name: String, market: String, currency: String) -> Unit,
    onAddToWatchlist: (SymbolSearchResult) -> Unit = {},
    onOpenOcrImport: () -> Unit,
    privacyMasked: Boolean = false,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var activeMode by rememberSaveable { mutableStateOf(FindFundWizardMode.SEARCH_ADD) }

    if (LocalAppLocked.current) return

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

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
                text = if (isZh) "搜索与添加持仓" else "Search & Add Holding",
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                color = colors.inkPrimary,
            )

            // Clean 2-Tab Selector: 搜索添加 | 截图导入
            SegmentedPillBar(
                items = FindFundWizardMode.entries,
                selectedItem = activeMode,
                onSelect = { activeMode = it },
                labelProvider = { m ->
                    when (m) {
                        FindFundWizardMode.SEARCH_ADD -> if (isZh) "搜索添加" else "Search"
                        FindFundWizardMode.OCR_IMPORT -> if (isZh) "截图导入" else "OCR Import"
                    }
                },
            )

            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 500.dp),
                contentPadding = PaddingValues(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when (activeMode) {
                    FindFundWizardMode.SEARCH_ADD -> {
                        item {
                            OutlinedTextField(
                                value = searchQuery,
                                onValueChange = onSearchQueryChanged,
                                leadingIcon = { Icon(Icons.Rounded.Search, null, tint = colors.inkMuted) },
                                trailingIcon = {
                                    if (isSearching) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(18.dp),
                                            strokeWidth = 2.dp,
                                            color = colors.accent,
                                        )
                                    }
                                },
                                placeholder = {
                                    Text(
                                        if (isZh) "代码、名称或拼音（如 QQQ / 513100 / 016532 / 腾讯）"
                                        else "Ticker, fund code or name (e.g. QQQ, 513100, NVDA)",
                                    )
                                },
                                singleLine = true,
                                visualTransformation = if (privacyMasked) PasswordVisualTransformation() else VisualTransformation.None,
                                colors = gildstepFieldColors(),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("input_search_add_holding"),
                            )
                        }

                        val trimmed = searchQuery.trim()
                        if (trimmed.isEmpty()) {
                            item {
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = colors.elevated,
                                    border = BorderStroke(1.dp, colors.border),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(
                                        text = if (isZh) {
                                            "输入股票、ETF 或基金的代码、名称或拼音，下方实时匹配全市场标的（支持 A 股、场内 ETF、场外公募/QDII 基金、港股与美股）。"
                                        } else {
                                            "Type a stock, ETF, or mutual fund symbol or name to see live matches across US, HK, China A, ETF, and OTC/QDII funds."
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkSecondary,
                                        modifier = Modifier.padding(14.dp),
                                    )
                                }
                            }
                        } else {
                            val dedupedResults = searchResults
                                .distinctBy { "${it.market.trim().uppercase()}_${it.symbol.trim().uppercase()}" }
                                .take(15)
                            if (dedupedResults.isNotEmpty()) {
                                itemsIndexed(dedupedResults, key = { idx, res -> "${res.market}_${res.symbol}_$idx" }) { _, res ->
                                    Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = colors.elevated,
                                        border = BorderStroke(1.dp, colors.border),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Column(
                                            modifier = Modifier.padding(12.dp),
                                            verticalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                // P1 #10: In Privacy Mask mode, NEVER expose local custom holding names or tickers!
                                                val hideLocalPrivate = privacyMasked && res.isLocalHolding && !res.isOnlineResult
                                                val safeRowName = if (hideLocalPrivate) {
                                                    if (isZh) "本地持仓（隐私已隐藏）" else "Local Holding (Masked)"
                                                } else {
                                                    res.displayName(isZh)
                                                }
                                                val safeRowSub = if (hideLocalPrivate) {
                                                    "${io.github.suirinx.gildstep.domain.PrivacyFormatters.PRIVACY_MASK} · ${localizedMarketLabel(res.market, isZh)} · ${res.currency}"
                                                } else {
                                                    "${res.symbol} · ${localizedMarketLabel(res.market, isZh)} · ${res.currency}" +
                                                        if (res.isLocalHolding && !privacyMasked) (if (isZh) " · 已持有" else " · Held") else ""
                                                }
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(
                                                        text = safeRowName,
                                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                                        color = colors.inkPrimary,
                                                        maxLines = 2,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                    Text(
                                                        text = safeRowSub,
                                                        style = GildstepType.tabularLabel,
                                                        color = colors.inkMuted,
                                                    )
                                                }
                                                StatusPill(
                                                    text = if (res.isOnlineResult) {
                                                        if (isZh) "全市场" else "Live"
                                                    } else {
                                                        if (isZh) "本地" else "Local"
                                                    },
                                                    color = colors.accent,
                                                    backgroundColor = colors.accentSoft,
                                                )
                                            }
                                            HorizontalDivider(color = colors.border)
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                OutlinedButton(
                                                    onClick = {
                                                        onAddToWatchlist(res)
                                                        onDismiss()
                                                    },
                                                    modifier = Modifier
                                                        .weight(1f)
                                                        .heightIn(min = 42.dp),
                                                    shape = RoundedCornerShape(10.dp),
                                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                                                ) {
                                                    Icon(Icons.Rounded.BookmarkAdd, null, modifier = Modifier.size(16.dp))
                                                    Spacer(modifier = Modifier.width(4.dp))
                                                    Text(if (isZh) "加入自选" else "Watchlist", maxLines = 1)
                                                }
                                                Button(
                                                    onClick = {
                                                        onAddHolding(res.symbol, res.displayName(isZh), res.market, res.currency)
                                                        onDismiss()
                                                    },
                                                    modifier = Modifier
                                                        .weight(1f)
                                                        .heightIn(min = 42.dp),
                                                    shape = RoundedCornerShape(10.dp),
                                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                                ) {
                                                    Icon(Icons.Rounded.Add, null, modifier = Modifier.size(16.dp))
                                                    Spacer(modifier = Modifier.width(4.dp))
                                                    Text(if (isZh) "添加持仓" else "Add Holding", maxLines = 1)
                                                }
                                            }
                                        }
                                    }
                                }
                            } else if (!isSearching) {
                                item {
                                    val inferredMarket = when {
                                        trimmed.length == 6 && trimmed.all { it.isDigit() } &&
                                            (trimmed.startsWith("51") || trimmed.startsWith("159") || trimmed.startsWith("588")) -> "CN_ETF"
                                        trimmed.length == 6 && trimmed.all { it.isDigit() } -> "CN_OTC_FUND"
                                        trimmed.length == 5 && trimmed.all { it.isDigit() } -> "HK"
                                        else -> "US"
                                    }
                                    val inferredCurrency = when (inferredMarket) {
                                        "CN_OTC_FUND", "CN_ETF", "CN_A" -> "CNY"
                                        "HK" -> "HKD"
                                        else -> "USD"
                                    }
                                    val safeQueryLabel = if (privacyMasked) "****" else trimmed
                                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text(
                                            text = if (isZh) "未从公开目录匹配到 \"$safeQueryLabel\"，您仍可直接按代码录入持仓。" else "No directory matches for \"$safeQueryLabel\"; you can still add it directly by symbol.",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkMuted,
                                        )
                                        Button(
                                            onClick = {
                                                onAddHolding(trimmed.uppercase(), trimmed.uppercase(), inferredMarket, inferredCurrency)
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
                                            Text(if (isZh) "直接添加 $safeQueryLabel 到持仓" else "Add $safeQueryLabel Directly")
                                        }
                                    }
                                }
                            }
                        }
                    }

                    FindFundWizardMode.OCR_IMPORT -> {
                        item {
                            SectionCard(
                                title = if (isZh) "端侧离线截图识别持仓" else "Offline Screenshot OCR Import",
                                subtitle = if (isZh) "使用内置离线中文 OCR 模型解析持仓与成交截图，数据全程留在本地，绝不上传云端。" else "Bundled on-device offline OCR parses brokerage & fund screenshots with zero cloud upload.",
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
