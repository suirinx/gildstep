package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.broker.PendingBrokerOrderCheck
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val LOCAL_TIMESTAMP_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")

/**
 * Converts an ISO-8601 UTC timestamp string into the user's local timezone (`ZoneId.systemDefault()`).
 * Falls back cleanly if input is blank or unparseable.
 */
internal fun formatLocalTimestamp(
    isoTimestamp: String?,
    zoneId: ZoneId = ZoneId.systemDefault(),
): String {
    val raw = isoTimestamp?.trim().orEmpty()
    if (raw.isEmpty()) return ""
    return runCatching {
        Instant.parse(raw).atZone(zoneId).format(LOCAL_TIMESTAMP_FMT)
    }.getOrElse { raw }
}

/**
 * Prominent Pending Order Check Center card surfaced on Holdings and Broker screens whenever
 * [io.github.suirinx.gildstep.broker.BrokerOrderGuard.needsCheck] is true.
 * Strictly masks account suffix & order details under Privacy Mode.
 */
@Composable
fun PendingOrderCheckCard(
    pendingCheck: PendingBrokerOrderCheck?,
    privacyMasked: Boolean,
    isZh: Boolean,
    onAcknowledge: () -> Unit,
    modifier: Modifier = Modifier,
    isBusy: Boolean = false,
    onViewBrokerOrders: ((broker: String) -> Unit)? = null,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        title = if (isZh) "待核对订单" else "Pending Order Check",
        subtitle = if (isZh) {
            "上一笔委托响应超时或状态不明。请先在券商核对委托与成交，核对前已暂停新的下单与撤单。"
        } else {
            "The last order timed out or returned an unclear status. Verify orders and fills at your broker before placing or canceling new orders."
        },
        borderColor = colors.statusWarn,
        modifier = modifier.testTag("card_pending_order_check"),
        trailing = {
            Icon(
                imageVector = Icons.Rounded.WarningAmber,
                contentDescription = null,
                tint = colors.statusWarn,
                modifier = Modifier.size(20.dp),
            )
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (pendingCheck != null) {
                val detailLine = if (privacyMasked) {
                    if (isZh) {
                        "订单详情已在隐私模式下隐藏（${PrivacyFormatters.PRIVACY_MASK}）"
                    } else {
                        "Order details hidden in Privacy Mode (${PrivacyFormatters.PRIVACY_MASK})"
                    }
                } else {
                    buildList {
                        if (pendingCheck.broker.isNotBlank()) add(pendingCheck.broker)
                        if (pendingCheck.maskedAccountSuffix.isNotBlank()) add(pendingCheck.maskedAccountSuffix)
                        val action = listOf(pendingCheck.side, pendingCheck.symbol)
                            .filter { it.isNotBlank() }
                            .joinToString(" ")
                        if (action.isNotBlank()) add(action)
                        if (!pendingCheck.orderId.isNullOrBlank()) {
                            add(if (isZh) "单号 ${pendingCheck.orderId}" else "Order ${pendingCheck.orderId}")
                        }
                        val localTs = formatLocalTimestamp(pendingCheck.timestampIso)
                        if (localTs.isNotBlank()) {
                            add(localTs)
                        }
                    }.joinToString(" · ")
                }
                if (detailLine.isNotBlank()) {
                    Text(
                        text = detailLine,
                        style = GildstepType.tabularLabel,
                        color = colors.inkPrimary,
                        modifier = Modifier.testTag("text_pending_order_check_detail"),
                    )
                }
            }

            if (onViewBrokerOrders != null) {
                Button(
                    onClick = { onViewBrokerOrders(pendingCheck?.broker.orEmpty()) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("btn_pending_order_view_broker"),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.statusWarn,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    Icon(Icons.Rounded.AccountBalance, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = if (isZh) "查看券商委托" else "View Broker Orders",
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            OutlinedButton(
                onClick = onAcknowledge,
                enabled = !isBusy && !privacyMasked,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("btn_pending_order_acknowledge"),
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.7f)),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.inkPrimary),
            ) {
                Icon(Icons.Rounded.CheckCircle, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.statusWarn)
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = if (isZh) "我已在券商核对" else "I've Verified at Broker",
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (privacyMasked) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = if (isZh) "关闭隐私模式以查看详情并确认核对。" else "Disable Privacy Mode to review details and confirm.",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                }
            }
        }
    }
}
