package io.github.suirinx.gildstep.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import io.github.suirinx.gildstep.MainActivity
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.ColorConvention

val WIDGET_MASKED_KEY = booleanPreferencesKey("gildstep_widget_masked")

/**
 * Privacy-first Jetpack Glance home-screen widget (Signature Obsidian & Brass).
 * Masked (`••••••`) by default with 1-tap Eye ActionCallback toggle; tapping the card launches [MainActivity].
 */
class GildstepGlanceWidget : GlanceAppWidget() {

    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = WidgetSnapshotStore.readOrDefault(context)
        provideContent {
            val prefs = currentState<Preferences>()
            val isMasked = prefs[WIDGET_MASKED_KEY] ?: true
            GildstepWidgetContent(
                context = context,
                snapshot = snapshot,
                isMasked = isMasked,
            )
        }
    }
}

@Composable
private fun GildstepWidgetContent(
    context: Context,
    snapshot: WidgetPortfolioSnapshot,
    isMasked: Boolean,
) {
    val bgCard = Color(0xFF14171B)
    val inkPrimary = Color(0xFFF3F4F6)
    val inkMuted = Color(0xFF9098A4)
    val brassAccent = Color(0xFFD4A96A)

    val bps = snapshot.dailyChangeRatioBps
    val pnlColor = when {
        bps == null || bps == 0 -> inkMuted
        bps > 0 -> when (snapshot.colorConvention) {
            ColorConvention.CN_RED_UP -> Color(0xFFE8746D)
            ColorConvention.INTL_GREEN_UP -> Color(0xFF58B88C)
            ColorConvention.KR_RED_BLUE -> Color(0xFFF08A7E)
        }

        else -> when (snapshot.colorConvention) {
            ColorConvention.CN_RED_UP -> Color(0xFF58B88C)
            ColorConvention.INTL_GREEN_UP -> Color(0xFFE8746D)
            ColorConvention.KR_RED_BLUE -> Color(0xFF7AA2E3)
        }
    }

    val netWorthFormatted = PrivacyFormatters.formatMinorCurrency(
        amountMinor = snapshot.netWorthBaseMinor,
        currency = snapshot.baseCurrency,
        privacyMasked = isMasked,
    )
    val dailyReturnFormatted = PrivacyFormatters.formatReturnBps(bps)
    val statusText = when {
        snapshot.isDemo -> "${context.getString(R.string.mode_demo_badge)} · ${snapshot.asOfDate}"
        snapshot.revision > 0L -> "r${snapshot.revision} · ${snapshot.asOfDate}"
        else -> context.getString(R.string.widget_as_of, snapshot.asOfDate)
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
                    color = ColorProvider(brassAccent),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                ),
                modifier = GlanceModifier.defaultWeight(),
                maxLines = 1,
            )
            Image(
                provider = ImageProvider(
                    if (isMasked) R.drawable.ic_visibility_off else R.drawable.ic_visibility,
                ),
                contentDescription = context.getString(R.string.cd_widget_toggle_privacy),
                colorFilter = ColorFilter.tint(ColorProvider(brassAccent)),
                modifier = GlanceModifier
                    .size(28.dp)
                    .padding(4.dp)
                    .clickable(actionRunCallback<ToggleWidgetPrivacyAction>()),
            )
        }

        Spacer(modifier = GlanceModifier.height(4.dp))

        Text(
            text = context.getString(R.string.widget_label_net_worth),
            style = TextStyle(
                color = ColorProvider(inkMuted),
                fontSize = 11.sp,
            ),
            maxLines = 1,
        )

        Spacer(modifier = GlanceModifier.height(2.dp))

        Text(
            text = netWorthFormatted,
            style = TextStyle(
                color = ColorProvider(inkPrimary),
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
            ),
            maxLines = 1,
        )

        Spacer(modifier = GlanceModifier.height(6.dp))

        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.Vertical.CenterVertically,
        ) {
            Text(
                text = dailyReturnFormatted,
                style = TextStyle(
                    color = ColorProvider(pnlColor),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                ),
                maxLines = 1,
            )
            Spacer(modifier = GlanceModifier.width(8.dp))
            Text(
                text = statusText,
                style = TextStyle(
                    color = ColorProvider(inkMuted),
                    fontSize = 11.sp,
                ),
                maxLines = 1,
                modifier = GlanceModifier.defaultWeight(),
            )
        }
    }
}

class ToggleWidgetPrivacyAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        updateAppWidgetState(context, PreferencesGlanceStateDefinition, glanceId) { prefs ->
            prefs.toMutablePreferences().apply {
                val current = this[WIDGET_MASKED_KEY] ?: true
                this[WIDGET_MASKED_KEY] = !current
            }
        }
        GildstepGlanceWidget().update(context, glanceId)
    }
}

class GildstepWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = GildstepGlanceWidget()
}
