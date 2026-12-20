package io.github.suirinx.gildstep.ui.components

import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.isUnspecified
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.core.graphics.drawable.toDrawable
import androidx.core.view.WindowCompat
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.SyncBadgeStatus
import io.github.suirinx.gildstep.security.DeviceLockState
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

@Composable
fun gildstepFieldColors(): TextFieldColors {
    val colors = GildstepThemeTokens.colors
    return OutlinedTextFieldDefaults.colors(
        focusedBorderColor = colors.accent,
        unfocusedBorderColor = colors.borderStrong,
        focusedLabelColor = colors.accent,
        unfocusedLabelColor = colors.inkSecondary,
        focusedTextColor = colors.inkPrimary,
        unfocusedTextColor = colors.inkPrimary,
        cursorColor = colors.accent,
        focusedContainerColor = colors.elevated,
        unfocusedContainerColor = colors.elevated,
    )
}

/**
 * K2 Brand Mark: pine-charcoal squircle + open champagne ring + 3 stepped ascending bars
 * (sage / warm ivory / champagne) + 4-pointed star spark above the tallest step.
 * Zero Emoji icons!
 */
@Composable
fun GildstepBrandMark(
    modifier: Modifier = Modifier,
    size: Dp = 30.dp,
) {
    val colors = GildstepThemeTokens.colors
    Canvas(modifier = modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val cr = w * 0.26f
        drawRoundRect(
            color = Color(0xFF14191B),
            topLeft = Offset.Zero,
            size = this.size,
            cornerRadius = CornerRadius(cr, cr),
        )
        drawArc(
            color = Color(0xFFD6B872),
            startAngle = -50f,
            sweepAngle = 280f,
            useCenter = false,
            topLeft = Offset(w * 0.12f, h * 0.12f),
            size = Size(w * 0.76f, h * 0.76f),
            style = Stroke(width = w * 0.065f, cap = StrokeCap.Round),
        )
        val barW = w * 0.12f
        val barCr = CornerRadius(barW * 0.4f, barW * 0.4f)
        val baseBottom = h * 0.74f
        // Bar 1 (sage)
        drawRoundRect(
            color = Color(0xFF75B89A),
            topLeft = Offset(w * 0.28f, baseBottom - h * 0.18f),
            size = Size(barW, h * 0.18f),
            cornerRadius = barCr,
        )
        // Bar 2 (warm ivory)
        drawRoundRect(
            color = Color(0xFFF0EBDD),
            topLeft = Offset(w * 0.44f, baseBottom - h * 0.27f),
            size = Size(barW, h * 0.27f),
            cornerRadius = barCr,
        )
        // Bar 3 (champagne gold)
        drawRoundRect(
            color = Color(0xFFD6B872),
            topLeft = Offset(w * 0.60f, baseBottom - h * 0.37f),
            size = Size(barW, h * 0.37f),
            cornerRadius = barCr,
        )
        // 4-pointed star spark above the tallest bar
        val cx = w * 0.66f
        val cy = h * 0.24f
        val r = w * 0.09f
        val inner = r * 0.32f
        val star = Path().apply {
            moveTo(cx, cy - r)
            lineTo(cx + inner, cy - inner)
            lineTo(cx + r, cy)
            lineTo(cx + inner, cy + inner)
            lineTo(cx, cy + r)
            lineTo(cx - inner, cy + inner)
            lineTo(cx - r, cy)
            lineTo(cx - inner, cy - inner)
            close()
        }
        drawPath(star, color = Color(0xFFD6B872))
    }
}

@Composable
fun MaskedAmountText(
    amountMinor: Long?,
    currency: String,
    privacyMasked: Boolean,
    modifier: Modifier = Modifier,
    signed: Boolean = false,
    style: TextStyle = GildstepType.metricValue,
    color: Color = GildstepThemeTokens.colors.inkPrimary,
    maxLines: Int = 1,
    animated: Boolean = true,
    autoResize: Boolean = false,
) {
    val formatted = PrivacyFormatters.formatMinorCurrency(
        amountMinor = amountMinor,
        currency = currency,
        privacyMasked = privacyMasked,
        signed = signed,
    )
    if (autoResize) {
        val baseSize = if (style.fontSize.isUnspecified) 16.sp else style.fontSize
        val minSize = 10.sp
        var scaledFontSize by remember(formatted, baseSize) { mutableStateOf(baseSize) }
        Text(
            text = formatted,
            modifier = modifier,
            style = style.copy(fontSize = scaledFontSize, fontFeatureSettings = "tnum"),
            color = color,
            maxLines = maxLines,
            softWrap = false,
            overflow = TextOverflow.Clip,
            onTextLayout = { result ->
                if (result.hasVisualOverflow && scaledFontSize > minSize) {
                    val next = (scaledFontSize.value * 0.88f).coerceAtLeast(minSize.value).sp
                    if (next != scaledFontSize) scaledFontSize = next
                }
            },
        )
    } else if (animated) {
        AnimatedContent(
            targetState = formatted,
            transitionSpec = {
                fadeIn(animationSpec = tween(200)) togetherWith fadeOut(animationSpec = tween(140))
            },
            label = "masked_amount_anim",
            modifier = modifier.semantics(mergeDescendants = true) {},
        ) { target ->
            Text(
                text = target,
                style = style.copy(fontFeatureSettings = "tnum"),
                color = color,
                maxLines = maxLines,
                overflow = TextOverflow.Ellipsis,
            )
        }
    } else {
        Text(
            text = formatted,
            modifier = modifier,
            style = style.copy(fontFeatureSettings = "tnum"),
            color = color,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * Compact live quote freshness bar (A15/A16): displays live polling / last-refresh timestamp
 * and a 1-tap refresh trigger without any raw engineering jargon.
 */
@Composable
fun QuoteFreshnessStrip(
    isRefreshing: Boolean,
    lastRefreshLabel: String?,
    pollingActive: Boolean,
    isZh: Boolean,
    onRefreshClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    val statusText = when {
        isRefreshing -> if (isZh) "正在刷新最新行情…" else "Refreshing live quotes..."
        !lastRefreshLabel.isNullOrBlank() -> if (isZh) {
            "行情更新于 $lastRefreshLabel" + if (pollingActive) " · 交易时段自动刷新" else ""
        } else {
            "Quotes updated $lastRefreshLabel" + if (pollingActive) " · Live polling" else ""
        }
        else -> if (isZh) "下拉或点击即可刷新最新行情与汇率" else "Pull or tap to refresh live quotes & FX"
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.elevated)
            .border(1.dp, colors.border, RoundedCornerShape(10.dp))
            .clickable(enabled = !isRefreshing, onClick = onRefreshClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.weight(1f),
        ) {
            if (isRefreshing) {
                CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 2.dp,
                    color = colors.accent,
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(if (pollingActive) colors.statusOk else colors.inkMuted),
                )
            }
            Text(
                text = statusText,
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        Icon(
            imageVector = Icons.Rounded.Refresh,
            contentDescription = if (isZh) "刷新行情" else "Refresh quotes",
            tint = colors.accent,
            modifier = Modifier.size(16.dp),
        )
    }
}

@Composable
fun SectionCard(
    modifier: Modifier = Modifier,
    title: String? = null,
    subtitle: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    contentPadding: PaddingValues = PaddingValues(16.dp),
    borderColor: Color = GildstepThemeTokens.colors.border,
    containerColor: Color = GildstepThemeTokens.colors.card,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
        tonalElevation = 0.dp,
    ) {
        Column(modifier = Modifier.padding(contentPadding)) {
            if (title != null || trailing != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        if (title != null) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.inkPrimary,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (subtitle != null) {
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = subtitle,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    if (trailing != null) {
                        Spacer(modifier = Modifier.width(8.dp))
                        trailing()
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
            }
            content()
        }
    }
}

/**
 * Accessible P&L pill with explicit `+`/`-` direction prefix for colorblind users.
 */
@Composable
fun PnlBadge(
    bps: Int?,
    modifier: Modifier = Modifier,
    amountMinor: Long? = null,
    currency: String? = null,
    privacyMasked: Boolean = false,
) {
    val colors = GildstepThemeTokens.colors
    val direction = when {
        bps != null && bps != 0 -> bps.toLong()
        amountMinor != null -> amountMinor
        else -> 0L
    }
    val fg = colors.pnlColor(direction)
    val bg = colors.pnlSoftColor(direction)

    val label = buildString {
        if (amountMinor != null && currency != null) {
            append(
                PrivacyFormatters.formatMinorCurrency(
                    amountMinor = amountMinor,
                    currency = currency,
                    privacyMasked = privacyMasked,
                    signed = true,
                ),
            )
            if (bps != null) {
                append(" (")
                append(PrivacyFormatters.formatReturnBps(bps))
                append(")")
            }
        } else {
            append(PrivacyFormatters.formatReturnBps(bps))
        }
    }

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
fun <T> SegmentedPillBar(
    items: List<T>,
    selectedItem: T,
    onSelect: (T) -> Unit,
    labelProvider: @Composable (T) -> String,
    modifier: Modifier = Modifier,
    itemTestTag: ((T) -> String)? = null,
    fillMaxWidth: Boolean = true,
    equalWidth: Boolean? = null,
) {
    val colors = GildstepThemeTokens.colors
    val equalWidthMode = equalWidth ?: (fillMaxWidth && items.size in 2..4)
    val horizontalPad = when {
        equalWidthMode && items.size >= 4 -> 6.dp
        equalWidthMode -> 10.dp
        else -> 14.dp
    }
    Row(
        modifier = modifier
            .then(if (fillMaxWidth) Modifier.fillMaxWidth() else Modifier)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.elevated)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
            .then(if (equalWidthMode) Modifier else Modifier.horizontalScroll(rememberScrollState()))
            .padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items.forEach { item ->
            val selected = item == selectedItem
            val pillModifier = Modifier
                .then(if (equalWidthMode) Modifier.weight(1f) else Modifier)
                .heightIn(min = 44.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(if (selected) colors.card else Color.Transparent)
                .then(
                    if (selected) Modifier.border(1.dp, colors.accentBorder, RoundedCornerShape(9.dp)) else Modifier,
                )
                .then(if (itemTestTag != null) Modifier.testTag(itemTestTag(item)) else Modifier)
                .clickable(role = Role.Tab) { onSelect(item) }
                .padding(horizontal = horizontalPad, vertical = 9.dp)

            Box(
                modifier = pillModifier,
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = labelProvider(item),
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

/**
 * Top-bar plain-language sync badge (zero jargon like `r12` or `revision`).
 * In compact mode (TopAppBar), displays a sleek minimal status dot/chip when offline/synced
 * and surfaces pending/conflict counts only when actionable.
 */
@Composable
fun SyncBadgeChip(
    status: SyncBadgeStatus,
    pendingCount: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val colors = GildstepThemeTokens.colors
    val cd = stringResource(R.string.cd_sync_status)
    val (icon, label, fg, bg) = when (status) {
        SyncBadgeStatus.OFFLINE_LOCAL -> Quad(
            Icons.Rounded.CloudOff,
            stringResource(R.string.sync_badge_offline),
            colors.inkSecondary,
            colors.elevated,
        )
        SyncBadgeStatus.SYNCING -> Quad(
            Icons.Rounded.Sync,
            stringResource(R.string.sync_badge_syncing),
            colors.accent,
            colors.accentSoft,
        )
        SyncBadgeStatus.SYNCED -> Quad(
            Icons.Rounded.CloudDone,
            stringResource(R.string.sync_badge_synced),
            colors.statusOk,
            colors.statusOkSoft,
        )
        SyncBadgeStatus.PENDING_CHANGES -> Quad(
            Icons.Rounded.Sync,
            pluralStringResource(R.plurals.sync_badge_pending, pendingCount, pendingCount),
            colors.accent,
            colors.accentSoft,
        )
        SyncBadgeStatus.CONFLICT -> Quad(
            Icons.Rounded.WarningAmber,
            stringResource(R.string.sync_badge_conflict),
            colors.statusWarn,
            colors.statusWarnSoft,
        )
        SyncBadgeStatus.ERROR -> Quad(
            Icons.Rounded.ErrorOutline,
            stringResource(R.string.sync_badge_error),
            colors.statusDanger,
            colors.statusDangerSoft,
        )
        SyncBadgeStatus.KEYSTORE_LOCKED -> Quad(
            Icons.Rounded.Lock,
            stringResource(R.string.sync_badge_locked),
            colors.statusWarn,
            colors.statusWarnSoft,
        )
    }

    val compactLabel: String? = if (!compact) {
        label
    } else {
        when {
            status == SyncBadgeStatus.PENDING_CHANGES && pendingCount > 0 -> "$pendingCount"
            status == SyncBadgeStatus.CONFLICT -> "!"
            status == SyncBadgeStatus.ERROR -> "!"
            status == SyncBadgeStatus.KEYSTORE_LOCKED -> null
            status == SyncBadgeStatus.SYNCING -> null
            else -> null
        }
    }

    Row(
        modifier = modifier
            .heightIn(min = 34.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .border(1.dp, fg.copy(alpha = 0.28f), RoundedCornerShape(999.dp))
            .semantics { contentDescription = "$cd: $label" }
            .clickable(onClick = onClick)
            .padding(horizontal = if (compact && compactLabel == null) 9.dp else 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(
                    when (status) {
                        SyncBadgeStatus.SYNCED -> colors.statusOk
                        SyncBadgeStatus.CONFLICT, SyncBadgeStatus.KEYSTORE_LOCKED -> colors.statusWarn
                        SyncBadgeStatus.ERROR -> colors.statusDanger
                        SyncBadgeStatus.PENDING_CHANGES, SyncBadgeStatus.SYNCING -> colors.accent
                        SyncBadgeStatus.OFFLINE_LOCAL -> colors.inkMuted
                    },
                ),
        )
        Icon(imageVector = icon, contentDescription = null, tint = fg, modifier = Modifier.size(14.dp))
        if (!compactLabel.isNullOrBlank()) {
            Text(
                text = compactLabel,
                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                color = fg,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

@Composable
fun StatusPill(
    text: String,
    color: Color,
    backgroundColor: Color,
    modifier: Modifier = Modifier,
    leadingCheck: Boolean = false,
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(backgroundColor)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (leadingCheck) {
            Icon(
                imageVector = Icons.Rounded.CheckCircle,
                contentDescription = null,
                tint = color,
                modifier = Modifier.size(12.dp),
            )
        }
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * Defense-in-depth lock signal provided around the mounted app shell while the app is locked.
 * Screens gate separate `Dialog` / `ModalBottomSheet` / `DropdownMenu` / `DatePickerDialog`
 * windows on `!LocalAppLocked.current` while preserving in-progress dialog/form state flags
 * so unlocking restores the user's session intact and zero modal windows can exist while locked.
 */
val LocalAppLocked = compositionLocalOf { false }

/**
 * Configures the top-most Compose [Dialog] window hosting [FailClosedLockOverlay] so it covers
 * the entire physical viewport (`MATCH_PARENT x MATCH_PARENT`), clears dim artifacts, paints an
 * opaque canvas background, aligns system bar icon contrast with the active theme, and enforces
 * `FLAG_SECURE` strictly on the Lock Dialog window while locked (never blocking screenshots when unlocked).
 */
internal fun configureFailClosedLockWindow(
    window: Window,
    decorView: View,
    backgroundColorArgb: Int,
    isDarkSurface: Boolean,
) {
    window.setLayout(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
    )
    window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    window.setDimAmount(0f)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    window.setBackgroundDrawable(backgroundColorArgb.toDrawable())
    WindowCompat.getInsetsController(window, decorView).apply {
        isAppearanceLightStatusBars = !isDarkSurface
        isAppearanceLightNavigationBars = !isDarkSurface
    }
}

/**
 * Full-screen, non-dismissible, top-most Compose [Dialog] wrapper around [FailClosedLockOverlay].
 * Because this [Dialog] is created strictly when `isLocked` becomes `true`, Android's
 * `WindowManager` stacks it ABOVE any previously opened modal/popup window, absorbing all touches,
 * Back presses, and visual visibility while leaving unlocked screenshot permissions untouched.
 */
@Composable
fun FailClosedLockDialog(
    lockState: DeviceLockState,
    onRequestBiometricUnlock: () -> Unit,
    onSubmitPin: (String) -> Unit,
    isVerifyingPin: Boolean = false,
) {
    val colors = GildstepThemeTokens.colors
    val canvasArgb = colors.canvas.toArgb()
    val isDarkSurface = colors.canvas.luminance() < 0.5f

    Dialog(
        onDismissRequest = {},
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnBackPress = false,
            dismissOnClickOutside = false,
            securePolicy = SecureFlagPolicy.SecureOn,
        ),
    ) {
        val dialogView = LocalView.current
        SideEffect {
            val window = (dialogView.parent as? DialogWindowProvider)?.window
            if (window != null) {
                configureFailClosedLockWindow(
                    window = window,
                    decorView = dialogView,
                    backgroundColorArgb = canvasArgb,
                    isDarkSurface = isDarkSurface,
                )
            }
        }
        FailClosedLockOverlay(
            lockState = lockState,
            onRequestBiometricUnlock = onRequestBiometricUnlock,
            onSubmitPin = onSubmitPin,
            isVerifyingPin = isVerifyingPin,
        )
    }
}

/**
 * Strict Fail-Closed Lock Screen Overlay (P0-04 & Gate #21):
 * - Supports Biometric prompt when Keystore & hardware are available
 * - Always provides local `scrypt` PIN unlock input
 * - NEVER offers a bypass button on error/unavailability
 */
@Composable
fun FailClosedLockOverlay(
    lockState: DeviceLockState,
    onRequestBiometricUnlock: () -> Unit,
    onSubmitPin: (String) -> Unit,
    modifier: Modifier = Modifier,
    isVerifyingPin: Boolean = false,
) {
    val colors = GildstepThemeTokens.colors
    var pinInput by rememberSaveable { mutableStateOf("") }

    // Absorb system Back while locked so underlying NavHost / sheets cannot be popped behind the lock screen.
    BackHandler(enabled = true) {}

    Surface(
        modifier = modifier
            .fillMaxSize()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = {},
            )
            .testTag("overlay_device_lock"),
        color = colors.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(28.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(colors.accentSoft)
                    .border(1.dp, colors.accentBorder, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Lock,
                    contentDescription = null,
                    tint = colors.accent,
                    modifier = Modifier.size(34.dp),
                )
            }
            Spacer(modifier = Modifier.height(18.dp))
            Text(
                text = stringResource(R.string.biometric_lock_title),
                style = MaterialTheme.typography.headlineSmall,
                color = colors.inkPrimary,
                textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.biometric_lock_subtitle),
                style = MaterialTheme.typography.bodyMedium,
                color = colors.inkSecondary,
                textAlign = TextAlign.Center,
            )

            if (!lockState.keystoreAvailable) {
                Spacer(modifier = Modifier.height(14.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.statusWarnSoft,
                    border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.5f)),
                ) {
                    Text(
                        text = stringResource(R.string.lock_keystore_degraded_banner),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.statusWarn,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            lockState.lastErrorMessage?.let { err ->
                Spacer(modifier = Modifier.height(12.dp))
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.statusDanger,
                    textAlign = TextAlign.Center,
                )
            }

            Spacer(modifier = Modifier.height(22.dp))

            if (lockState.pinConfigured) {
                OutlinedTextField(
                    value = pinInput,
                    onValueChange = { pinInput = it },
                    label = { Text(stringResource(R.string.lock_pin_label)) },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_lock_pin"),
                )
                Spacer(modifier = Modifier.height(12.dp))
                Button(
                    onClick = {
                        onSubmitPin(pinInput)
                        pinInput = ""
                    },
                    enabled = pinInput.length >= 4 && !isVerifyingPin,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .testTag("btn_pin_unlock"),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accent,
                        contentColor = colors.onAccent,
                    ),
                ) {
                    if (isVerifyingPin) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            strokeWidth = 2.dp,
                            color = colors.onAccent,
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                    }
                    Text(
                        text = stringResource(R.string.lock_pin_unlock_btn),
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }

            if (lockState.biometricAllowedNow && lockState.keystoreAvailable) {
                Spacer(modifier = Modifier.height(12.dp))
                OutlinedButton(
                    onClick = onRequestBiometricUnlock,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 52.dp)
                        .testTag("btn_biometric_unlock"),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Fingerprint,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(text = stringResource(R.string.lock_biometric_btn))
                }
            }
        }
    }
}
