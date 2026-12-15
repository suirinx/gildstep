package io.github.suirinx.gildstep.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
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
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import io.github.suirinx.gildstep.MainActivity
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.VaultStateMode

/**
 * Zero-demo, zero-plaintext Jetpack Glance home-screen widget (K2 Charcoal & Champagne).
 *
 * Strictly NEVER renders plaintext financial figures or sensitive memos on the home screen
 * (Gate #26 & Spec §5.3 #6). Shows K2 brand header, masked placeholder, honest vault/sync
 * status (`Empty / Ready / Unsynced / Locked / Corrupted / Unknown`), and 1-tap open.
 */
class GildstepGlanceWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val status = WidgetSnapshotStore.readSafeStatus(context)
        provideContent {
            GildstepZeroPlaintextWidgetContent(
                context = context,
                status = status,
            )
        }
    }
}

@Composable
private fun GildstepZeroPlaintextWidgetContent(
    context: Context,
    status: WidgetSafeStatus,
) {
    val bgCard = if (status.isDarkTheme) Color(0xFF121718) else Color(0xFFF7F4EC)
    val inkPrimary = if (status.isDarkTheme) Color(0xFFF0EBDD) else Color(0xFF14191B)
    val inkMuted = if (status.isDarkTheme) Color(0xFF99A5A1) else Color(0xFF55605D)
    val champagne = if (status.isDarkTheme) Color(0xFFD6B872) else Color(0xFF8A6518)
    val sage = if (status.isDarkTheme) Color(0xFF75B89A) else Color(0xFF1F6E52)
    val warn = if (status.isDarkTheme) Color(0xFFE8B262) else Color(0xFF8A5A12)

    val (statusLabel, badgeColor) = when (status.stateMode) {
        VaultStateMode.EMPTY -> context.getString(R.string.widget_state_empty) to inkMuted
        VaultStateMode.LOCKED -> context.getString(R.string.widget_state_locked) to champagne
        VaultStateMode.CORRUPTED -> context.getString(R.string.widget_state_recovery) to warn
        VaultStateMode.UNSYNCED -> context.getString(R.string.widget_state_pending, status.pendingOutboxCount) to champagne
        VaultStateMode.UNKNOWN -> context.getString(R.string.widget_state_unknown) to inkMuted
        VaultStateMode.READY -> if (status.openConflictCount > 0) {
            context.getString(R.string.widget_state_conflict, status.openConflictCount) to warn
        } else {
            context.getString(R.string.widget_state_ready) to sage
        }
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
            text = context.getString(R.string.widget_privacy_protected_label),
            style = TextStyle(
                color = ColorProvider(inkMuted),
                fontSize = 11.sp,
            ),
            maxLines = 1,
        )

        Spacer(modifier = GlanceModifier.height(2.dp))

        Text(
            text = PrivacyFormatters.PRIVACY_MASK,
            style = TextStyle(
                color = ColorProvider(inkPrimary),
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
            ),
            maxLines = 1,
        )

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
