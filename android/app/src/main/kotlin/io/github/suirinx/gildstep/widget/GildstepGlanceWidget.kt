package io.github.suirinx.gildstep.widget

import android.content.Context
import android.content.res.Configuration
import androidx.compose.runtime.Composable
import java.util.Locale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import io.github.suirinx.gildstep.MainActivity
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.VaultStateMode

/**
 * C06: Adaptive 4-size Jetpack Glance home-screen widget (K2 Charcoal & Champagne):
 * - 2×1 Compact Strip
 * - 2×2 Square Hero
 * - 4×2 Wide Summary + Status + Quick Open
 * - 4×4 Expanded Portfolio Overview
 *
 * Strictly privacy-masked by default (`showAmounts = false`, Gate #26 & Spec §5.3 #6):
 * NEVER leaks plaintext balances unless the user explicitly enables Settings -> Widget Amounts
 * while unlocked and unmasked.
 */
class GildstepGlanceWidget : GlanceAppWidget() {

    override val sizeMode: SizeMode = SizeMode.Responsive(
        setOf(SIZE_2X1, SIZE_2X2, SIZE_4X2, SIZE_4X4),
    )

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val status = WidgetSnapshotStore.readSafeStatus(context)
        val localizedContext = resolveLocalizedWidgetContext(context, status.localeTag)
        provideContent {
            GildstepAdaptiveWidgetContent(
                context = localizedContext,
                status = status,
            )
        }
    }

    private fun resolveLocalizedWidgetContext(context: Context, localeTag: String): Context {
        val tag = localeTag.trim().ifBlank { return context }
        return runCatching {
            val locale = Locale.forLanguageTag(tag)
            val cfg = Configuration(context.resources.configuration)
            cfg.setLocale(locale)
            context.createConfigurationContext(cfg)
        }.getOrDefault(context)
    }

    companion object {
        val SIZE_2X1 = DpSize(120.dp, 56.dp)
        val SIZE_2X2 = DpSize(120.dp, 120.dp)
        val SIZE_4X2 = DpSize(250.dp, 110.dp)
        val SIZE_4X4 = DpSize(250.dp, 240.dp)
    }
}

@Composable
private fun GildstepAdaptiveWidgetContent(
    context: Context,
    status: WidgetSafeStatus,
) {
    val size = LocalSize.current
    val isCompactStrip = size.height < 96.dp
    val isWide = size.width >= 220.dp
    val isTall = size.height >= 200.dp

    val bgCard = if (status.isDarkTheme) Color(0xFF121718) else Color(0xFFF7F4EC)
    val bgSubtle = if (status.isDarkTheme) Color(0xFF1A2123) else Color(0xFFEDE8DC)
    val inkPrimary = if (status.isDarkTheme) Color(0xFFF0EBDD) else Color(0xFF14191B)
    val inkMuted = if (status.isDarkTheme) Color(0xFF99A5A1) else Color(0xFF55605D)
    val champagne = if (status.isDarkTheme) Color(0xFFD6B872) else Color(0xFF8A6518)
    val sage = if (status.isDarkTheme) Color(0xFF75B89A) else Color(0xFF1F6E52)
    val warn = if (status.isDarkTheme) Color(0xFFE8B262) else Color(0xFF8A5A12)

    val pnlUpColor = if (status.colorConvention == ColorConvention.CN_RED_UP) {
        if (status.isDarkTheme) Color(0xFFE87272) else Color(0xFFB52B2B)
    } else {
        sage
    }
    val pnlDownColor = if (status.colorConvention == ColorConvention.CN_RED_UP) {
        sage
    } else {
        if (status.isDarkTheme) Color(0xFFE87272) else Color(0xFFB52B2B)
    }
    val pnlColor = when {
        status.displayTodayDirection > 0 -> pnlUpColor
        status.displayTodayDirection < 0 -> pnlDownColor
        else -> inkMuted
    }

    val (statusLabel, badgeColor) = when (status.stateMode) {
        VaultStateMode.EMPTY -> context.getString(R.string.widget_state_empty) to inkMuted
        VaultStateMode.LOCKED -> context.getString(R.string.widget_state_locked) to champagne
        VaultStateMode.CORRUPTED -> context.getString(R.string.widget_state_recovery) to warn
        VaultStateMode.UNSYNCED -> context.resources.getQuantityString(R.plurals.widget_state_pending, status.pendingOutboxCount, status.pendingOutboxCount) to champagne
        VaultStateMode.UNKNOWN -> context.getString(R.string.widget_state_unknown) to inkMuted
        VaultStateMode.READY -> if (status.openConflictCount > 0) {
            context.resources.getQuantityString(R.plurals.widget_state_conflict, status.openConflictCount, status.openConflictCount) to warn
        } else {
            context.getString(R.string.widget_state_ready) to sage
        }
    }

    val heroDisplay = if (status.showAmounts && !status.displayTotalText.isNullOrBlank()) {
        status.displayTotalText
    } else {
        PrivacyFormatters.PRIVACY_MASK
    }

    val todayDisplay = if (status.showAmounts && !status.displayTodayPnlText.isNullOrBlank()) {
        listOfNotNull(status.displayTodayPnlText, status.displayReturnText).joinToString(" ")
    } else {
        context.getString(R.string.widget_privacy_protected_label)
    }

    if (isCompactStrip) {
        // 2×1 Compact Strip
        Row(
            modifier = GlanceModifier
                .fillMaxSize()
                .cornerRadius(16.dp)
                .background(ColorProvider(bgCard))
                .clickable(actionStartActivity<MainActivity>())
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.Vertical.CenterVertically,
        ) {
            Column(modifier = GlanceModifier.defaultWeight()) {
                Text(
                    text = context.getString(R.string.app_name),
                    style = TextStyle(
                        color = ColorProvider(champagne),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    maxLines = 1,
                )
                Text(
                    text = heroDisplay,
                    style = TextStyle(
                        color = ColorProvider(inkPrimary),
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    maxLines = 1,
                )
            }
            Text(
                text = statusLabel,
                style = TextStyle(
                    color = ColorProvider(badgeColor),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                ),
                maxLines = 1,
            )
        }
        return
    }

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .cornerRadius(18.dp)
            .background(ColorProvider(bgCard))
            .clickable(actionStartActivity<MainActivity>())
            .padding(14.dp),
        verticalAlignment = Alignment.Vertical.CenterVertically,
    ) {
        // Header row
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.Vertical.CenterVertically,
        ) {
            Text(
                text = context.getString(R.string.app_name),
                style = TextStyle(
                    color = ColorProvider(champagne),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                ),
                modifier = GlanceModifier.defaultWeight(),
                maxLines = 1,
            )
            Text(
                text = statusLabel,
                style = TextStyle(
                    color = ColorProvider(badgeColor),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                ),
                maxLines = 1,
            )
        }

        Spacer(modifier = GlanceModifier.height(6.dp))

        Text(
            text = if (status.showAmounts) {
                context.getString(R.string.scope_investment)
            } else {
                context.getString(R.string.widget_privacy_protected_label)
            },
            style = TextStyle(
                color = ColorProvider(inkMuted),
                fontSize = 11.sp,
            ),
            maxLines = 1,
        )

        Spacer(modifier = GlanceModifier.height(2.dp))

        Text(
            text = heroDisplay,
            style = TextStyle(
                color = ColorProvider(inkPrimary),
                fontSize = if (isWide) 24.sp else 20.sp,
                fontWeight = FontWeight.Bold,
            ),
            maxLines = 1,
        )

        if (isWide || isTall) {
            Spacer(modifier = GlanceModifier.height(4.dp))
            Text(
                text = todayDisplay,
                style = TextStyle(
                    color = ColorProvider(if (status.showAmounts) pnlColor else inkMuted),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                ),
                maxLines = 1,
            )
            val mktLine = status.marketSummaryText?.takeIf { it.isNotBlank() }
            if (mktLine != null) {
                Spacer(modifier = GlanceModifier.height(3.dp))
                Text(
                    text = mktLine,
                    style = TextStyle(
                        color = ColorProvider(inkMuted),
                        fontSize = 11.sp,
                    ),
                    maxLines = 1,
                )
            }
        }

        if (isTall) {
            Spacer(modifier = GlanceModifier.height(10.dp))
            Row(
                modifier = GlanceModifier
                    .fillMaxWidth()
                    .cornerRadius(12.dp)
                    .background(ColorProvider(bgSubtle))
                    .padding(10.dp),
                verticalAlignment = Alignment.Vertical.CenterVertically,
            ) {
                Column(modifier = GlanceModifier.defaultWeight()) {
                    Text(
                        text = context.getString(R.string.nav_holdings),
                        style = TextStyle(color = ColorProvider(inkMuted), fontSize = 11.sp),
                        maxLines = 1,
                    )
                    Text(
                        text = "${status.positionCount}",
                        style = TextStyle(
                            color = ColorProvider(inkPrimary),
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                        ),
                        maxLines = 1,
                    )
                }
                Spacer(modifier = GlanceModifier.width(12.dp))
                Column(modifier = GlanceModifier.defaultWeight()) {
                    Text(
                        text = context.getString(R.string.menu_sync),
                        style = TextStyle(color = ColorProvider(inkMuted), fontSize = 11.sp),
                        maxLines = 1,
                    )
                    Text(
                        text = statusLabel,
                        style = TextStyle(
                            color = ColorProvider(badgeColor),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                        ),
                        maxLines = 1,
                    )
                }
            }
        }

        Spacer(modifier = GlanceModifier.height(6.dp))

        Text(
            text = context.getString(R.string.widget_tap_open),
            style = TextStyle(
                color = ColorProvider(champagne),
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
            ),
            maxLines = 1,
        )
    }
}

class GildstepWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = GildstepGlanceWidget()
}
