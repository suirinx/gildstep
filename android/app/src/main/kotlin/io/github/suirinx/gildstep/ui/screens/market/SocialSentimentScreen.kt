package io.github.suirinx.gildstep.ui.screens.market

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.market.SocialChannelStatus
import io.github.suirinx.gildstep.market.SocialSentimentDistribution
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.Round5ProViewModel

/**
 * Batch 4: **`社交渠道情绪` + `美股情绪榜`** Screen.
 *
 * - Honest per-channel status (`AVAILABLE | KEY_REQUIRED | RATE_LIMITED | UNAVAILABLE`)
 * - Dual stacked distribution bars (`按股票数` & `按讨论量`)
 * - `偏多 Top 15` & `偏空 Top 15` (canonical English US stock names, sample count, dedupe method, timestamp)
 * - Optional local encrypted API Key dialog (Reddit OAuth / X Bearer Token — masked configured status only!)
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SocialSentimentScreen(
    viewModel: Round5ProViewModel,
    onBack: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var boardSide by rememberSaveable { mutableStateOf("bullish") } // "bullish" | "bearish"
    var showKeyDialog by rememberSaveable { mutableStateOf(false) }
    var redditInput by rememberSaveable { mutableStateOf("") }
    var xInput by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(Unit) {
        if (state.socialSnapshot == null) {
            viewModel.loadSocialSentiment()
        }
    }

    val snap = state.socialSnapshot

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_social_sentiment"),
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
                title = { Text(if (isZh) "美股社交情绪榜" else "US Social Sentiment") },
                actions = {
                    IconButton(
                        onClick = { showKeyDialog = true },
                        modifier = Modifier.size(48.dp).testTag("btn_social_api_keys"),
                    ) {
                        Icon(Icons.Rounded.Key, contentDescription = if (isZh) "配置 Key" else "API Keys", tint = colors.inkSecondary)
                    }
                    IconButton(onClick = { viewModel.loadSocialSentiment() }, modifier = Modifier.size(48.dp)) {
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
            if (state.isLoadingSocial) {
                item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = colors.accent, trackColor = colors.elevated) }
            }

            if (snap != null) {
                // Per-Channel Status Health
                item {
                    SectionCard(
                        title = if (isZh) "渠道接入状态" else "Channel Status",
                        subtitle = if (isZh) snap.dedupeMethodZh else snap.dedupeMethodEn,
                    ) {
                        snap.channels.forEachIndexed { idx, ch ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 8.dp))
                            val (statusText, fg, bg) = when (ch.status) {
                                SocialChannelStatus.AVAILABLE -> Triple(if (isZh) "可用" else "Available", colors.statusOk, colors.statusOkSoft)
                                SocialChannelStatus.KEY_REQUIRED -> Triple(if (isZh) "需配置 Key" else "Key Required", colors.statusWarn, colors.statusWarnSoft)
                                SocialChannelStatus.RATE_LIMITED -> Triple(if (isZh) "限流" else "Rate Limited", colors.statusWarn, colors.statusWarnSoft)
                                SocialChannelStatus.UNAVAILABLE -> Triple(if (isZh) "不可用" else "Unavailable", colors.inkMuted, colors.elevated)
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (isZh) ch.labelZh else ch.labelEn,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                    )
                                    Text(
                                        text = if (isZh) ch.noteZh else ch.noteEn,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.inkMuted,
                                    )
                                }
                                StatusPill(text = statusText, color = fg, backgroundColor = bg)
                            }
                        }
                    }
                }

                // Dual Stacked Sentiment Distribution Bars (`按股票数` & `按讨论量`)
                item {
                    SectionCard(
                        title = if (isZh) "情绪分布（按股票数 vs 按讨论量）" else "Sentiment Distribution",
                        subtitle = if (isZh) "累计样本讨论 ${snap.totalSampleMentions} 条 · 更新 ${snap.updatedAtUtc.take(16).replace('T', ' ')}" else "${snap.totalSampleMentions} total mentions",
                    ) {
                        StackedSentimentBar(
                            label = if (isZh) "按股票数分布" else "By Stock Count",
                            dist = snap.byStockCount,
                            isZh = isZh,
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        StackedSentimentBar(
                            label = if (isZh) "按讨论量分布" else "By Mention Volume",
                            dist = snap.byMentionVolume,
                            isZh = isZh,
                        )
                    }
                }

                // Bullish Top 15 vs Bearish Top 15
                item {
                    SegmentedPillBar(
                        items = listOf("bullish", "bearish"),
                        selectedItem = boardSide,
                        onSelect = { boardSide = it },
                        labelProvider = { s ->
                            if (s == "bullish") {
                                if (isZh) "偏多 Top 15 (${snap.bullishTop15.size})" else "Bullish Top 15 (${snap.bullishTop15.size})"
                            } else {
                                if (isZh) "偏空 Top 15 (${snap.bearishTop15.size})" else "Bearish Top 15 (${snap.bearishTop15.size})"
                            }
                        },
                    )
                }

                val rows = if (boardSide == "bullish") snap.bullishTop15 else snap.bearishTop15
                if (rows.isEmpty()) {
                    item {
                        SectionCard {
                            Text(
                                text = if (isZh) "当前渠道暂无该方向的上榜样本。" else "No tickers in this sentiment bucket yet.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                } else {
                    items(rows, key = { "${boardSide}_${it.symbol}" }) { item ->
                        SectionCard(contentPadding = PaddingValues(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${item.symbol} · ${item.displayName}",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colors.inkPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = if (isZh) "讨论 ${item.mentions} · 赞 ${item.upvotes} · ${item.sourceChannel}"
                                        else "${item.mentions} mentions · ${item.upvotes} upvotes · ${item.sourceChannel}",
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                StatusPill(
                                    text = if (boardSide == "bullish") "${item.bullishPct}%" else "${item.bearishPct}%",
                                    color = if (boardSide == "bullish") colors.pnlUp else colors.pnlDown,
                                    backgroundColor = if (boardSide == "bullish") colors.pnlUpSoft else colors.pnlDownSoft,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showKeyDialog) {
        AlertDialog(
            onDismissRequest = { showKeyDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "配置个人社交 API Key（本地加密）" else "Local Encrypted Social API Keys", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (isZh) {
                            "凭据仅使用本机 Android Keystore 加密存储，绝不上传云端、绝不回显明文。留空并保存可清除。"
                        } else {
                            "Stored encrypted in Android Keystore only; never logged or echoed back. Leave blank to clear."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    OutlinedTextField(
                        value = redditInput,
                        onValueChange = { redditInput = it },
                        label = {
                            val badge = if (snap?.hasRedditKeyConfigured == true) (if (isZh) "（已配置）" else " (Configured)") else ""
                            Text("Reddit OAuth Token$badge")
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = xInput,
                        onValueChange = { xInput = it },
                        label = {
                            val badge = if (snap?.hasXKeyConfigured == true) (if (isZh) "（已配置）" else " (Configured)") else ""
                            Text("X (Twitter) Bearer Token$badge")
                        },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        colors = gildstepFieldColors(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.saveSocialProviderKeys(redditInput, xInput)
                        redditInput = ""
                        xInput = ""
                        showKeyDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) { Text(stringResource(R.string.action_save)) }
            },
            dismissButton = {
                TextButton(onClick = { showKeyDialog = false }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
}

@Composable
private fun StackedSentimentBar(
    label: String,
    dist: SocialSentimentDistribution,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkSecondary)
            Text(
                text = if (isZh) "偏多 ${dist.bullishPct}% · 中性 ${dist.neutralPct}% · 偏空 ${dist.bearishPct}%"
                else "Bull ${dist.bullishPct}% · Neutral ${dist.neutralPct}% · Bear ${dist.bearishPct}%",
                style = GildstepType.tabularLabel,
                color = colors.inkMuted,
            )
        }
        Canvas(modifier = Modifier.fillMaxWidth().height(10.dp)) {
            val total = (dist.bullishPct + dist.neutralPct + dist.bearishPct).coerceAtLeast(1).toFloat()
            val w1 = size.width * (dist.bullishPct / total)
            val w2 = size.width * (dist.neutralPct / total)
            val w3 = (size.width - w1 - w2).coerceAtLeast(0f)
            drawRoundRect(colors.pnlUp, Offset.Zero, Size(w1, size.height), CornerRadius(4.dp.toPx()))
            drawRoundRect(colors.borderStrong, Offset(w1, 0f), Size(w2, size.height), CornerRadius(2.dp.toPx()))
            drawRoundRect(colors.pnlDown, Offset(w1 + w2, 0f), Size(w3, size.height), CornerRadius(4.dp.toPx()))
        }
    }
}
