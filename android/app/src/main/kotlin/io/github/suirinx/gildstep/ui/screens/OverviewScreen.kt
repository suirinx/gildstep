package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.ui.components.AnnualAttributionCard
import io.github.suirinx.gildstep.ui.components.GildstepBrandMark
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PendingReviewNoticeBanner
import io.github.suirinx.gildstep.ui.components.PerformanceCurveChart
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.ReturnCalendarCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.SyncStatusChip
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.GildstepUiState

@Composable
fun OverviewScreen(
    uiState: GildstepUiState,
    onTogglePrivacy: () -> Unit,
    onOpenSyncTab: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val portfolio = uiState.portfolio
    val base = portfolio.baseProjection
    val overview = portfolio.overview
    val cash = portfolio.cashMetrics
    val currency = base.displayCurrency.ifBlank { base.baseCurrency }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("screen_overview"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Brand Top Bar
        item(key = "top_bar") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    GildstepBrandMark(size = 30.dp)
                    Column {
                        Text(
                            text = stringResource(R.string.app_name),
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.inkPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = stringResource(R.string.overview_as_of, base.asOfDate),
                            style = GildstepType.tabularLabel,
                            color = colors.inkMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    SyncStatusChip(
                        mode = uiState.mode,
                        syncState = uiState.syncState,
                        lastLoadedRevision = uiState.lastLoadedRevision,
                        onClick = onOpenSyncTab,
                        modifier = Modifier.testTag("chip_sync_status"),
                    )
                    IconButton(
                        onClick = onTogglePrivacy,
                        modifier = Modifier
                            .size(48.dp)
                            .testTag("btn_privacy_toggle"),
                    ) {
                        Icon(
                            imageVector = if (uiState.privacyMasked) {
                                Icons.Rounded.VisibilityOff
                            } else {
                                Icons.Rounded.Visibility
                            },
                            contentDescription = stringResource(R.string.cd_toggle_privacy),
                            tint = if (uiState.privacyMasked) colors.accent else colors.inkSecondary,
                        )
                    }
                }
            }
        }

        // Hero Net Worth Card
        item(key = "hero_net_worth") {
            SectionCard(
                modifier = Modifier.testTag("card_hero_net_worth"),
                borderColor = colors.accentBorder,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.overview_net_worth),
                        style = MaterialTheme.typography.labelLarge,
                        color = colors.inkSecondary,
                    )
                    if (portfolio.hasPendingDrafts) {
                        StatusPill(
                            text = stringResource(R.string.badge_pending_count, portfolio.activePendingDrafts.size),
                            color = colors.accent,
                            backgroundColor = colors.accentSoft,
                        )
                    }
                }

                Spacer(modifier = Modifier.height(6.dp))

                MaskedAmountText(
                    amountMinor = overview.netWorthBaseMinor,
                    currency = currency,
                    privacyMasked = uiState.privacyMasked,
                    style = GildstepType.heroAmount,
                    color = colors.inkPrimary,
                    modifier = Modifier.testTag("text_net_worth"),
                )

                Spacer(modifier = Modifier.height(10.dp))

                // Daily change badge row
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.overview_daily_change),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    PnlBadge(
                        bps = overview.dailyChangeRatioBps,
                        amountMinor = overview.dailyChangeBaseMinor,
                        currency = currency,
                        privacyMasked = uiState.privacyMasked,
                    )
                    if (overview.dailyChangeIsStale) {
                        StatusPill(
                            text = stringResource(R.string.overview_stale_tag),
                            color = colors.statusWarn,
                            backgroundColor = colors.statusWarnSoft,
                        )
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                // Real Investable Cash Callout
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(colors.elevated)
                        .border(1.dp, colors.border, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .width(3.dp)
                            .height(36.dp)
                            .clip(RoundedCornerShape(2.dp))
                            .background(colors.accent),
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.overview_investable_cash),
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.inkSecondary,
                        )
                        Text(
                            text = stringResource(
                                R.string.overview_investable_cash_sub,
                                cash.reserveWindowDays,
                            ),
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.inkMuted,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    MaskedAmountText(
                        amountMinor = cash.trueInvestableCashBaseMinor,
                        currency = currency,
                        privacyMasked = uiState.privacyMasked,
                        style = GildstepType.metricValue,
                        color = colors.accent,
                        modifier = Modifier.testTag("text_investable_cash"),
                    )
                }

                Spacer(modifier = Modifier.height(12.dp))

                // Assets / Liabilities / Portfolio / Cash 2x2 Strip
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    CompactMetricTile(
                        label = stringResource(R.string.overview_total_assets),
                        amountMinor = overview.totalAssetsBaseMinor,
                        currency = currency,
                        privacyMasked = uiState.privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                    CompactMetricTile(
                        label = stringResource(R.string.overview_total_liabilities),
                        amountMinor = overview.totalLiabilitiesBaseMinor,
                        currency = currency,
                        privacyMasked = uiState.privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    CompactMetricTile(
                        label = stringResource(R.string.overview_portfolio_value),
                        amountMinor = overview.portfolioMarketValueBaseMinor,
                        currency = currency,
                        privacyMasked = uiState.privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                    CompactMetricTile(
                        label = stringResource(R.string.overview_liquid_cash),
                        amountMinor = cash.cashTotalBaseMinor,
                        currency = currency,
                        privacyMasked = uiState.privacyMasked,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        if (portfolio.hasPendingDrafts) {
            item(key = "pending_notice") {
                PendingReviewNoticeBanner(pendingCount = portfolio.activePendingDrafts.size)
            }
        }

        // Net Worth Performance Curve Chart (1M | 3M | YTD | 1Y)
        val perfSeries = base.performanceSeries.orEmpty()
        if (perfSeries.isNotEmpty()) {
            item(key = "performance_curve") {
                PerformanceCurveChart(
                    series = perfSeries,
                    currency = currency,
                    privacyMasked = uiState.privacyMasked,
                )
            }
        }

        // Return Calendar (Monthly / Yearly)
        base.returnCalendar?.takeIf { it.months.isNotEmpty() }?.let { calendar ->
            item(key = "return_calendar") {
                ReturnCalendarCard(
                    calendar = calendar,
                    currency = currency,
                    privacyMasked = uiState.privacyMasked,
                )
            }
        }

        // Annual Return Attribution
        base.annualAttribution?.let { attribution ->
            item(key = "annual_attribution") {
                AnnualAttributionCard(
                    attribution = attribution,
                    currency = currency,
                    privacyMasked = uiState.privacyMasked,
                )
            }
        }

        item(key = "bottom_spacer") {
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

@Composable
private fun CompactMetricTile(
    label: String,
    amountMinor: Long,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.elevated.copy(alpha = 0.65f))
            .padding(horizontal = 10.dp, vertical = 8.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = colors.inkMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(3.dp))
        MaskedAmountText(
            amountMinor = amountMinor,
            currency = currency,
            privacyMasked = privacyMasked,
            style = GildstepType.metricSmall.copy(fontWeight = FontWeight.SemiBold),
            color = colors.inkPrimary,
        )
    }
}
