package io.github.suirinx.gildstep.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CompareArrows
import androidx.compose.material.icons.rounded.EventRepeat
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.analytics.DataQuality
import io.github.suirinx.gildstep.domain.analytics.FundDiscoveryWizardEngine
import io.github.suirinx.gildstep.domain.analytics.MatchedCalendarEvent
import io.github.suirinx.gildstep.domain.analytics.QdiiReferenceEstimate
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.FundMultiQuarterEvolution
import io.github.suirinx.gildstep.market.FundTopHoldingsDisclosure
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.PersistedValuationDeviation
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

/**
 * Round 5 Batch 3: Modular **12-Section Fund-Specific Detail Chain** rendered inside [AssetDetailScreen]
 * for mutual funds, QDII funds, and ETFs.
 */
@Composable
fun FundDetailExtendedSections(
    holding: ComputedHolding,
    privacyMasked: Boolean,
    estimate: QdiiReferenceEstimate?,
    disclosure: FundTopHoldingsDisclosure?,
    priorDisclosure: FundTopHoldingsDisclosure?,
    allDisclosures: List<FundTopHoldingsDisclosure>,
    quotaItem: QdiiQuotaItem?,
    isQuotaWatched: Boolean,
    persistedDeviations: List<PersistedValuationDeviation>,
    upcomingCalendarEvents: List<MatchedCalendarEvent>,
    fundSipPlan: DcaPlanRecord?,
    fundEvolution: FundMultiQuarterEvolution? = null,
    onOpenOfficialReturns: () -> Unit,
    onOpenCompareFunds: (String) -> Unit,
    onToggleQuotaWatch: (String) -> Unit,
    onRefreshQuota: (String) -> Unit = {},
    onOpenSipManager: () -> Unit,
    onOpenCalibration: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val fundCode = holding.symbol.trim().uppercase().removeSuffix(".OF")
    var holdingsTab by rememberSaveable { mutableStateOf("top10") } // "top10" | "full"
    var showQuarterHistory by rememberSaveable { mutableStateOf(false) }
    var showShareDialog by rememberSaveable { mutableStateOf(false) }

    val shareClassTag = when {
        holding.name.endsWith("A", ignoreCase = true) -> if (isZh) "A类份额" else "Class A"
        holding.name.endsWith("C", ignoreCase = true) -> if (isZh) "C类份额" else "Class C"
        holding.market == "CN_ETF" -> "ETF"
        else -> if (isZh) "场外基金" else "Fund"
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("section_fund_detail_12"),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Section 1 & 2: Share Class Badge + Reference Estimate vs Official NAV Confirmation Banner
        SectionCard(
            title = if (isZh) "净值估算与官方确认" else "Reference Estimate vs Official NAV",
            borderColor = colors.accentBorder,
            trailing = {
                StatusPill(
                    text = shareClassTag,
                    color = colors.accent,
                    backgroundColor = colors.accentSoft,
                )
            },
        ) {
            if (estimate != null && estimate.dataQuality != DataQuality.UNAVAILABLE) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text(
                            text = if (isZh) "盘中/夜盘参考估值（仅供参考）" else "Reference Estimate (Non-Official)",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                        )
                        Text(
                            text = PrivacyFormatters.formatPriceScaled(estimate.estimatedNavScaled, holding.currency, privacyMasked = false),
                            style = GildstepType.metricValue.copy(fontWeight = FontWeight.Bold),
                            color = colors.inkPrimary,
                        )
                    }
                    PnlBadge(bps = estimate.estimatedChangeBps)
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = if (isZh) {
                        "覆盖率 ${"%.1f".format(estimate.coverageBps / 100.0)}% · ${estimate.sessionLabelZh} · 正式收益严格以基金公司公布净值为准"
                    } else {
                        "Coverage ${"%.1f".format(estimate.coverageBps / 100.0)}% · ${estimate.sessionLabelEn} · Official NAV governs realized P&L"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            } else {
                Text(
                    text = if (isZh) {
                        "当前处于休市或缺少盘中底层穿透行情，参考估值暂不可用；最新官方确认净值：${PrivacyFormatters.formatPriceScaled(holding.marketPriceScaled, holding.currency, false)}。"
                    } else {
                        "Intraday reference estimate pending market quotes. Latest confirmed official NAV: ${PrivacyFormatters.formatPriceScaled(holding.marketPriceScaled, holding.currency, false)}."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            }
        }

        // Section 3: Clickable Official Returns Detail Entry (`正式收益明细 >`)
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = colors.card,
            border = BorderStroke(1.dp, colors.border),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("btn_fund_detail_official_returns")
                .clickable(onClick = onOpenOfficialReturns),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        text = if (isZh) "正式收益明细" else "Official Returns Breakdown",
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    Text(
                        text = if (isZh) "按日/周/月查看本基金的官方净值收益贡献" else "Inspect daily/weekly/monthly official return contribution",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                }
                Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = colors.accent)
            }
        }

        // Section 4: 2-Column `我的持仓` Key Metrics Grid
        SectionCard(title = if (isZh) "我的持仓明细" else "My Position Metrics") {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CompactInfoTile(
                    label = if (isZh) "持仓成本净值" else "Avg Cost NAV",
                    value = PrivacyFormatters.formatPriceScaled(holding.avgCostUnitPriceScaled, holding.currency, privacyMasked),
                    modifier = Modifier.weight(1f),
                )
                CompactInfoTile(
                    label = if (isZh) "最新官方净值" else "Official NAV",
                    value = PrivacyFormatters.formatPriceScaled(holding.marketPriceScaled, holding.currency, false),
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CompactInfoTile(
                    label = if (isZh) "上一交易日净值" else "Prev Official NAV",
                    value = PrivacyFormatters.formatPriceScaled(holding.prevClosePriceScaled, holding.currency, false),
                    modifier = Modifier.weight(1f),
                )
                CompactInfoTile(
                    label = if (isZh) "估值置信度" else "Estimate Confidence",
                    value = estimate?.takeIf { it.dataQuality != DataQuality.UNAVAILABLE }?.let {
                        "${"%.0f".format(it.coverageBps / 100.0)}%"
                    } ?: PrivacyFormatters.PLACEHOLDER_EMPTY,
                    modifier = Modifier.weight(1f),
                )
            }
        }

        // Section 5: Single-Fund Valuation Deviation Review
        val fundDevs = persistedDeviations.filter { it.fundCode.equals(fundCode, ignoreCase = true) }
        SectionCard(
            title = if (isZh) "单基金估值误差复盘" else "Single-Fund Deviation Review",
            trailing = {
                Text(
                    text = if (isZh) "校准中心" else "Calibration",
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.accent,
                    modifier = Modifier.clickable(onClick = onOpenCalibration),
                )
            },
        ) {
            if (fundDevs.isEmpty()) {
                Text(
                    text = if (isZh) {
                        "暂未累积本基金的历史估算-官方净值残差样本（需累积 >= 10 个真实交易日样本后方可开启自动偏置校准）。"
                    } else {
                        "No persisted estimate-vs-official residual observations yet (>= 10 real trading days required for calibration)."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            } else {
                val maeBps = fundDevs.map { kotlin.math.abs(it.deviationBps) }.average().toInt()
                Text(
                    text = if (isZh) {
                        "已记录 ${fundDevs.size} 期真实样本 · 平均绝对误差 ${"%.2f".format(maeBps / 100.0)}%"
                    } else {
                        "${fundDevs.size} real observations · MAE ${"%.2f".format(maeBps / 100.0)}%"
                    },
                    style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.inkPrimary,
                )
                Spacer(modifier = Modifier.height(6.dp))
                fundDevs.take(5).forEach { d ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 2.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(d.tradeDate, style = GildstepType.tabularLabel, color = colors.inkMuted)
                        Text(
                            text = if (isZh) {
                                "估 ${PrivacyFormatters.formatReturnBps(d.estimatedChangeBps)} / 实 ${PrivacyFormatters.formatReturnBps(d.officialChangeBps)} (差 ${PrivacyFormatters.formatReturnBps(d.deviationBps)})"
                            } else {
                                "Est ${PrivacyFormatters.formatReturnBps(d.estimatedChangeBps)} / Act ${PrivacyFormatters.formatReturnBps(d.officialChangeBps)}"
                            },
                            style = GildstepType.tabularLabel,
                            color = colors.inkSecondary,
                        )
                    }
                }
            }
        }

        // Section 6 & 7: Quarterly Top-10 (`新进` / `较上季±%` / `本期未列`) + `完整持仓` + Region Stacked Bar + History + Compare up to 10
        if (disclosure != null) {
            val diff = FundDiscoveryWizardEngine.computeQuarterHoldingDiff(disclosure, priorDisclosure)
            SectionCard(
                title = if (isZh) "季度持仓与重仓股变化" else "Disclosed Holdings & QoQ Diff",
                subtitle = if (diff.hasPriorQuarter) {
                    "${diff.currentPeriod} vs ${diff.previousPeriod} · ${if (isZh) "覆盖" else "Cov."} ${"%.1f".format(disclosure.coverageBps / 100.0)}%"
                } else {
                    "${diff.currentPeriod} · ${if (isZh) "缺少上期对比报告" else "No prior quarter report"}"
                },
            ) {
                SegmentedPillBar(
                    items = listOf("top10", "full"),
                    selectedItem = holdingsTab,
                    onSelect = { holdingsTab = it },
                    labelProvider = { tab ->
                        if (tab == "top10") {
                            if (isZh) "前十大重仓" else "Top 10"
                        } else {
                            if (isZh) "完整持仓（半年/年报）" else "Full Holdings"
                        }
                    },
                )
                Spacer(modifier = Modifier.height(8.dp))

                if (holdingsTab == "full") {
                    val fullList = fundEvolution?.fullHoldingsPositions.orEmpty()
                    if (fullList.isNotEmpty()) {
                        val dateNote = fundEvolution?.fullHoldingsDisclosureDate?.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
                        Text(
                            text = if (isZh) {
                                "完整披露（${fundEvolution?.fullHoldingsPeriod.orEmpty()}$dateNote · 共 ${fullList.size} 只成分股，完整展示）"
                            } else {
                                "Full Filing (${fundEvolution?.fullHoldingsPeriod.orEmpty()}$dateNote · All ${fullList.size} holdings)"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.sageAccent,
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        // Round 6 Batch 6: NEVER truncate semi-annual/annual full holdings to 20 rows!
                        fullList.forEachIndexed { idx, p ->
                            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 4.dp))
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(
                                    text = "${p.name} (${p.symbol})",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkPrimary,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text("${"%.2f".format(p.weightBps / 100.0)}%", style = GildstepType.tabularLabel, color = colors.accent)
                            }
                        }
                    } else {
                        Text(
                            text = if (isZh) {
                                "当前仅获取到最近季报前 ${disclosure.positions.size} 大重仓披露；半年报/年报发布后可在此查看完整股票明细。"
                            } else {
                                "Showing latest quarterly top ${disclosure.positions.size} holdings; full stock schedules appear once semi-annual/annual filings publish."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkMuted,
                        )
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                }

                diff.rows.forEachIndexed { idx, row ->
                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 5.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${if (isZh) row.nameZh else row.nameEn} (${row.symbol})",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val tag = when (row.status) {
                                FundDiscoveryWizardEngine.QuarterDiffStatus.NEW_ENTRY -> if (isZh) "新进" else "New"
                                FundDiscoveryWizardEngine.QuarterDiffStatus.INCREASED -> if (isZh) "较上季 +${"%.2f".format((row.deltaWeightBps ?: 0) / 100.0)}%" else "+${"%.2f".format((row.deltaWeightBps ?: 0) / 100.0)}% QoQ"
                                FundDiscoveryWizardEngine.QuarterDiffStatus.DECREASED -> if (isZh) "较上季 ${"%.2f".format((row.deltaWeightBps ?: 0) / 100.0)}%" else "${"%.2f".format((row.deltaWeightBps ?: 0) / 100.0)}% QoQ"
                                FundDiscoveryWizardEngine.QuarterDiffStatus.UNCHANGED -> if (isZh) "较上季持平" else "Flat QoQ"
                                FundDiscoveryWizardEngine.QuarterDiffStatus.NO_PRIOR_REPORT -> if (isZh) "暂无上期报告" else "No prior qtr"
                                FundDiscoveryWizardEngine.QuarterDiffStatus.NOT_IN_CURRENT_TOP10 -> if (isZh) "本期未列" else "Not in Top 10"
                            }
                            Text(text = tag, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                        }
                        Text(
                            text = "${"%.2f".format((row.currentWeightBps ?: 0) / 100.0)}%",
                            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.accent,
                        )
                    }
                }

                if (diff.notInTop10Rows.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = if (isZh) {
                            "上期前十但本期未列（不代表已清仓）：${diff.notInTop10Rows.joinToString("、") { it.symbol }}"
                        } else {
                            "Not in current Top 10 (unconfirmed exit): ${diff.notInTop10Rows.joinToString(", ") { it.symbol }}"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.statusWarn,
                    )
                }

                // Region Stacked Bar (pure Canvas)
                val regionWeights = disclosure.positions
                    .groupBy { it.region?.takeIf { r -> r.isNotBlank() } ?: it.market }
                    .mapValues { (_, list) -> list.sumOf { it.weightBps } }
                    .entries
                    .sortedByDescending { it.value }
                if (regionWeights.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = if (isZh) "披露重仓区域分布" else "Disclosed Region Allocation",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.inkSecondary,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    val palette = listOf(colors.series1, colors.series2, colors.series3, colors.series4, colors.series5)
                    val totalBps = regionWeights.sumOf { it.value }.coerceAtLeast(1)
                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp),
                    ) {
                        var cursorX = 0f
                        regionWeights.forEachIndexed { idx, (_, w) ->
                            val segW = size.width * (w.toFloat() / totalBps.toFloat())
                            drawRoundRect(
                                color = palette[idx % palette.size],
                                topLeft = Offset(cursorX, 0f),
                                size = Size(segW.coerceAtLeast(2f), size.height),
                                cornerRadius = CornerRadius(4.dp.toPx()),
                            )
                            cursorX += segW
                        }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = regionWeights.take(4).joinToString(" · ") { (reg, w) ->
                            "$reg ${"%.1f".format(w / 100.0)}%"
                        },
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = { showQuarterHistory = !showQuarterHistory },
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 44.dp),
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, colors.borderStrong),
                    ) {
                        Icon(
                            imageVector = if (showQuarterHistory) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (isZh) "历史季度" else "History", maxLines = 1)
                    }
                    Button(
                        onClick = { onOpenCompareFunds(fundCode) },
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 44.dp)
                            .testTag("btn_fund_compare_up_to_10"),
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accent,
                            contentColor = colors.onAccent,
                        ),
                    ) {
                        Icon(Icons.Rounded.CompareArrows, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (isZh) "对比(最多10只)" else "Compare (≤10)", maxLines = 1)
                    }
                }

                AnimatedVisibility(visible = showQuarterHistory) {
                    Column(
                        modifier = Modifier.padding(top = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = if (isZh) {
                                "当前披露报告期：${disclosure.reportPeriod}（披露日 ${disclosure.disclosureDate}，前十大合计 ${"%.1f".format(disclosure.coverageBps / 100.0)}%）"
                            } else {
                                "Latest filing: ${disclosure.reportPeriod} (filed ${disclosure.disclosureDate}, Top-10 ${"%.1f".format(disclosure.coverageBps / 100.0)}%)"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                        if (fundEvolution != null && fundEvolution.quarters.size > 1) {
                            fundEvolution.quarters.forEach { q ->
                                Text(
                                    text = "${q.reportPeriod} · ${if (isZh) "前十合计" else "Top-10"} ${"%.1f".format(q.coverageBps / 100.0)}% (${q.positions.take(3).joinToString(" / ") { it.symbol }})",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkSecondary,
                                )
                            }
                        } else if (priorDisclosure != null) {
                            Text(
                                text = if (isZh) {
                                    "上期对比报告期：${priorDisclosure.reportPeriod}（前十大合计 ${"%.1f".format(priorDisclosure.coverageBps / 100.0)}%）"
                                } else {
                                    "Prior filing: ${priorDisclosure.reportPeriod} (Top-10 ${"%.1f".format(priorDisclosure.coverageBps / 100.0)}%)"
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                }
            }
        }

        // Section 8: Similar Funds Comparator
        val similarPeers = if (disclosure != null) {
            val myDir = FundDiscoveryWizardEngine.inferDirection(disclosure, quotaItem)
            allDisclosures
                .filter { it.fundCode != disclosure.fundCode && FundDiscoveryWizardEngine.inferDirection(it, null) == myDir }
                .take(4)
        } else emptyList()
        if (similarPeers.isNotEmpty()) {
            SectionCard(title = if (isZh) "同方向基金对比推荐" else "Similar Direction Funds") {
                similarPeers.forEachIndexed { idx, peer ->
                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenCompareFunds(peer.fundCode) },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = peer.displayName(isZh),
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.inkPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "${peer.fundCode} · ${peer.reportPeriod}",
                                style = GildstepType.tabularLabel,
                                color = colors.inkMuted,
                            )
                        }
                        Text(
                            text = if (isZh) "加入对比" else "Compare",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.accent,
                        )
                    }
                }
            }
        }

        // Section 9: On-Demand Single-Fund Quota Status (Addendum A1 & R6-26: ONLY inside Fund Detail; NEVER fake "不限额"!)
        if (holding.market == "CN_OTC_FUND" || quotaItem != null) {
            SectionCard(
                title = if (isZh) "当前基金申购状态与限额" else "Fund Subscription Status & Cap",
                trailing = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(
                            onClick = { onRefreshQuota(fundCode) },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = if (isZh) "刷新申购限额" else "Refresh quota",
                                tint = colors.accent,
                            )
                        }
                        if (quotaItem != null) {
                            IconButton(
                                onClick = { onToggleQuotaWatch(quotaItem.fundCode) },
                                modifier = Modifier.size(40.dp),
                            ) {
                                Icon(
                                    imageVector = if (isQuotaWatched) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                    contentDescription = if (isZh) "额度提醒" else "Quota alert",
                                    tint = if (isQuotaWatched) colors.accent else colors.inkMuted,
                                )
                            }
                        }
                    }
                },
            ) {
                if (quotaItem == null || !quotaItem.isLive) {
                    Text(
                        text = if (isZh) {
                            "限额待联网核实，点击右上角刷新按需查询本基金最新申购限额。"
                        } else {
                            "Subscription limit pending live check. Tap refresh to query this fund on demand."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                } else {
                    val limitStr = when {
                        quotaItem.status == QdiiQuotaStatus.SUSPENDED ->
                            if (isZh) "暂停申购" else "Suspended"
                        quotaItem.limitVerified && quotaItem.dailyLimitMinor != null && quotaItem.dailyLimitMinor > 0L -> {
                            val cap = MoneyMath.formatCanonicalMinor(quotaItem.dailyLimitMinor, quotaItem.currency)
                            if (isZh) "单日限额 $cap ${quotaItem.currency}" else "Daily cap $cap ${quotaItem.currency}"
                        }
                        quotaItem.status == QdiiQuotaStatus.OPEN && quotaItem.isConfirmedUnlimited ->
                            if (isZh) "开放申购 · 官方确认不限额" else "Open · Confirmed Unlimited"
                        quotaItem.status == QdiiQuotaStatus.OPEN ->
                            if (isZh) "可申购 · 限额待核实" else "Open · Cap Unverified"
                        else ->
                            if (isZh) "限大额申购 · 限额待核实" else "Capped · Amount Unverified"
                    }
                    val dateSuffix = quotaItem.updatedDate.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
                    Text(
                        text = "$limitStr$dateSuffix",
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                        color = colors.inkPrimary,
                    )
                    val notice = if (isZh) quotaItem.limitChangedNoticeZh else quotaItem.limitChangedNoticeEn
                    if (!notice.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(3.dp))
                        Text(
                            text = notice,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                        )
                    }
                }
            }
        }

        // Section 10: Top Holdings Upcoming Earnings
        val heldSymbols = disclosure?.positions?.map { it.symbol.uppercase() }?.toSet().orEmpty()
        val matchedEarnings = upcomingCalendarEvents.filter { ev ->
            val sym = ev.event.symbol?.uppercase()
            sym != null && sym in heldSymbols
        }.take(4)
        if (matchedEarnings.isNotEmpty()) {
            SectionCard(title = if (isZh) "重仓股近期财报与事件" else "Top Holdings Upcoming Events") {
                matchedEarnings.forEachIndexed { idx, ev ->
                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 5.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = if (isZh) ev.event.titleZh else ev.event.titleEn,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkPrimary,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = ev.event.dateIso,
                            style = GildstepType.tabularLabel,
                            color = colors.inkMuted,
                        )
                    }
                }
            }
        }

        // Section 11: Single-Fund Auto-SIP Plan Card
        SectionCard(
            title = if (isZh) "单基金自动定投计划" else "Auto-SIP Plan",
            trailing = {
                Text(
                    text = if (fundSipPlan != null) {
                        if (isZh) "管理" else "Manage"
                    } else {
                        if (isZh) "立即设置" else "Set Up"
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.accent,
                    modifier = Modifier.clickable(onClick = onOpenSipManager),
                )
            },
        ) {
            if (fundSipPlan != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Rounded.EventRepeat, contentDescription = null, tint = colors.accent)
                        Column {
                            Text(
                                text = "${fundSipPlan.frequency} · ${if (isZh) "下次扣款" else "Next"} ${fundSipPlan.nextRunDate}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (fundSipPlan.autoPostOnNav) {
                                    if (isZh) "已开启官方净值自动结算记账" else "Auto-posts shares on official NAV"
                                } else {
                                    if (isZh) "仅提醒定投日" else "Reminder only"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                            )
                        }
                    }
                    MaskedAmountText(
                        amountMinor = fundSipPlan.amountMinor,
                        currency = fundSipPlan.currency,
                        privacyMasked = privacyMasked,
                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.SemiBold),
                        animated = false,
                    )
                }
            } else {
                Text(
                    text = if (isZh) "尚未给本基金配置自动定投计划，点击右上角可按日/周/月自动扣款并按官方净值自动计算份额。" else "No Auto-SIP plan for this fund yet. Tap Set Up to schedule recurring purchases.",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            }
        }

        // Section 12: Privacy-Safe Share Card CTA
        OutlinedButton(
            onClick = { showShareDialog = true },
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .testTag("btn_fund_privacy_share_card"),
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, colors.accentBorder),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
        ) {
            Icon(Icons.Rounded.Share, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text(if (isZh) "生成隐私安全基金卡片" else "Privacy-Safe Fund Share Card")
        }
    }

    if (showShareDialog && !LocalAppLocked.current) {
        val totalHoldingPnl = (holding.unrealizedPnlBaseMinor ?: 0L) +
            holding.realizedPricePnlBaseMinor +
            holding.realizedFxPnlBaseMinor +
            holding.dividendGrossBaseMinor -
            holding.uncapitalizedFeeBaseMinor
        val shareText = FundDiscoveryWizardEngine.formatPrivacySafeShareCard(
            fundName = holding.name,
            fundCode = holding.symbol,
            officialNavText = PrivacyFormatters.formatPriceScaled(holding.marketPriceScaled, holding.currency, false),
            estimateChangeBps = estimate?.takeIf { it.dataQuality != DataQuality.UNAVAILABLE }?.estimatedChangeBps,
            returnBps = holding.returnBps,
            holdingValueMinor = holding.marketValueBaseMinor,
            holdingPnlMinor = totalHoldingPnl,
            currency = holding.currency,
            privacyMasked = privacyMasked,
            isZh = isZh,
        )
        AlertDialog(
            onDismissRequest = { showShareDialog = false },
            containerColor = colors.card,
            title = { Text(if (isZh) "隐私安全分享卡片" else "Privacy-Safe Share Card", color = colors.inkPrimary) },
            text = {
                Text(
                    text = shareText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkSecondary,
                    modifier = Modifier.testTag("text_privacy_share_card"),
                )
            },
            confirmButton = {
                TextButton(onClick = { showShareDialog = false }) {
                    Text(if (isZh) "关闭" else "Close", color = colors.accent)
                }
            },
        )
    }
}

@Composable
private fun CompactInfoTile(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        color = colors.elevated,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted, maxLines = 1)
            Spacer(modifier = Modifier.height(3.dp))
            Text(
                text = value,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = colors.inkPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
