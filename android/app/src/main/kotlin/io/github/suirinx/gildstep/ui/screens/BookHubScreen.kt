package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.HoldingsViewModel
import io.github.suirinx.gildstep.viewmodel.LedgerViewModel
import io.github.suirinx.gildstep.viewmodel.ReturnsViewModel

enum class BookSegment(val testTagName: String) {
    HOLDINGS("book_seg_holdings"),
    LEDGER("book_seg_ledger"),
    RETURNS("book_seg_returns"),
}

/**
 * Round 5 Batch 2: Unified **账本 (Book)** Hub Screen.
 *
 * Fixed top 3-segment switcher (`持仓 | 流水 | 收益`) wrapping [HoldingsScreen], [LedgerScreen],
 * and [ReturnsScreen] while preserving each segment's independent [LazyListState] and active
 * account filter across tab switches.
 */
@Composable
fun BookHubScreen(
    selectedSegment: BookSegment,
    onSelectSegment: (BookSegment) -> Unit,
    holdingsViewModel: HoldingsViewModel,
    ledgerViewModel: LedgerViewModel,
    returnsViewModel: ReturnsViewModel,
    privacyMasked: Boolean,
    hideTrendCharts: Boolean,
    onSelectHolding: (ComputedHolding) -> Unit,
    onOpenAddHolding: () -> Unit,
    onOpenQuickRecordForCard: (eventType: String, creditCardAccountId: String) -> Unit = { _, _ -> },
    onOpenBrokerConnect: () -> Unit = {},
    onOpenBrokerOrders: (broker: String) -> Unit = { onOpenBrokerConnect() },
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    val holdingsListState = rememberLazyListState()
    val ledgerListState = rememberLazyListState()
    val returnsListState = rememberLazyListState()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_book_hub"),
    ) {
        // Fixed top 3-segment pill (`持仓 | 流水 | 收益`)
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            shape = RoundedCornerShape(14.dp),
            color = colors.card,
            border = BorderStroke(1.dp, colors.border),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BookSegment.entries.forEach { seg ->
                    val selected = seg == selectedSegment
                    val label = when (seg) {
                        BookSegment.HOLDINGS -> if (isZh) "持仓" else "Holdings"
                        BookSegment.LEDGER -> if (isZh) "流水" else "Ledger"
                        BookSegment.RETURNS -> if (isZh) "收益" else "Returns"
                    }
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 44.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .testTag(seg.testTagName)
                            .clickable { onSelectSegment(seg) },
                        shape = RoundedCornerShape(10.dp),
                        color = if (selected) colors.accentSoft else colors.card,
                        border = if (selected) BorderStroke(1.dp, colors.accentBorder) else null,
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelLarge.copy(
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                ),
                                color = if (selected) colors.accent else colors.inkSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        Box(modifier = Modifier.weight(1f)) {
            when (selectedSegment) {
                BookSegment.HOLDINGS -> HoldingsScreen(
                    viewModel = holdingsViewModel,
                    privacyMasked = privacyMasked,
                    onSelectHolding = onSelectHolding,
                    onOpenAddHolding = onOpenAddHolding,
                    onOpenQuickRecordForCard = onOpenQuickRecordForCard,
                    onOpenBrokerConnect = onOpenBrokerConnect,
                    onOpenBrokerOrders = onOpenBrokerOrders,
                    listState = holdingsListState,
                )

                BookSegment.LEDGER -> LedgerScreen(
                    viewModel = ledgerViewModel,
                    privacyMasked = privacyMasked,
                    listState = ledgerListState,
                )

                BookSegment.RETURNS -> ReturnsScreen(
                    viewModel = returnsViewModel,
                    privacyMasked = privacyMasked,
                    hideTrendCharts = hideTrendCharts,
                    listState = returnsListState,
                )
            }
        }
    }
}
