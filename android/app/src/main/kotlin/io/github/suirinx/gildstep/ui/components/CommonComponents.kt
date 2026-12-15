package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.GppMaybe
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.PendingActions
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.AppMode
import io.github.suirinx.gildstep.model.StorageHealthState
import io.github.suirinx.gildstep.model.SyncState
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType

@Composable
fun GildstepBrandMark(
    modifier: Modifier = Modifier,
    size: Dp = 28.dp,
) {
    val colors = GildstepThemeTokens.colors
    Canvas(modifier = modifier.size(size)) {
        val strokeW = this.size.minDimension * 0.10f
        val pad = strokeW * 0.8f
        drawRoundRect(
            color = colors.accentSoft,
            topLeft = Offset.Zero,
            size = this.size,
            cornerRadius = CornerRadius(this.size.minDimension * 0.26f),
        )
        drawRoundRect(
            color = colors.accent,
            topLeft = Offset(pad, pad),
            size = Size(this.size.width - pad * 2, this.size.height - pad * 2),
            cornerRadius = CornerRadius(this.size.minDimension * 0.22f),
            style = Stroke(width = strokeW),
        )
        // Architectural 'H' balance beam motif
        val leftX = this.size.width * 0.34f
        val rightX = this.size.width * 0.66f
        val topY = this.size.height * 0.28f
        val bottomY = this.size.height * 0.72f
        val midY = this.size.height * 0.50f
        drawLine(colors.accent, Offset(leftX, topY), Offset(leftX, bottomY), strokeWidth = strokeW, cap = StrokeCap.Round)
        drawLine(colors.accent, Offset(rightX, topY), Offset(rightX, bottomY), strokeWidth = strokeW, cap = StrokeCap.Round)
        drawLine(colors.accent, Offset(leftX, midY), Offset(rightX, midY), strokeWidth = strokeW, cap = StrokeCap.Round)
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
) {
    val formatted = PrivacyFormatters.formatMinorCurrency(
        amountMinor = amountMinor,
        currency = currency,
        privacyMasked = privacyMasked,
        signed = signed,
    )
    Text(
        text = formatted,
        modifier = modifier,
        style = style.copy(fontFeatureSettings = "tnum"),
        color = color,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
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
                                maxLines = 2,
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
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.elevated)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
            .horizontalScroll(rememberScrollState())
            .padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items.forEach { item ->
            val selected = item == selectedItem
            val pillModifier = Modifier
                .heightIn(min = 40.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(if (selected) colors.card else Color.Transparent)
                .then(
                    if (selected) {
                        Modifier.border(1.dp, colors.accentBorder, RoundedCornerShape(9.dp))
                    } else {
                        Modifier
                    },
                )
                .then(
                    if (itemTestTag != null) Modifier.testTag(itemTestTag(item)) else Modifier,
                )
                .clickable(role = Role.Tab) { onSelect(item) }
                .padding(horizontal = 14.dp, vertical = 8.dp)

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

@Composable
fun SyncStatusChip(
    mode: AppMode,
    syncState: SyncState,
    lastLoadedRevision: Long,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    val colors = GildstepThemeTokens.colors
    val (icon, label, fg, bg) = when {
        mode == AppMode.DEMO -> Quad(
            Icons.Rounded.Explore,
            stringResource(R.string.sync_chip_demo),
            colors.accent,
            colors.accentSoft,
        )

        syncState is SyncState.Syncing -> Quad(
            Icons.Rounded.Sync,
            stringResource(R.string.sync_chip_syncing),
            colors.accent,
            colors.accentSoft,
        )

        syncState is SyncState.RevisionHashConflict -> Quad(
            Icons.Rounded.WarningAmber,
            stringResource(R.string.sync_chip_conflict),
            colors.statusWarn,
            colors.statusWarnSoft,
        )

        syncState is SyncState.Error -> Quad(
            Icons.Rounded.ErrorOutline,
            stringResource(R.string.sync_chip_error),
            colors.statusDanger,
            colors.statusDangerSoft,
        )

        lastLoadedRevision > 0L -> Quad(
            Icons.Rounded.CloudDone,
            stringResource(R.string.sync_chip_revision, lastLoadedRevision),
            colors.statusOk,
            colors.statusOkSoft,
        )

        else -> Quad(
            Icons.Rounded.Sync,
            stringResource(R.string.sync_chip_not_synced),
            colors.inkSecondary,
            colors.elevated,
        )
    }

    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .border(1.dp, fg.copy(alpha = 0.28f), RoundedCornerShape(999.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = fg,
            modifier = Modifier.size(14.dp),
        )
        Text(
            text = label,
            style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

@Composable
fun PendingReviewNoticeBanner(
    pendingCount: Int,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = colors.accentSoft,
        border = BorderStroke(1.dp, colors.accentBorder),
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Icon(
                imageVector = Icons.Rounded.PendingActions,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier
                    .padding(top = 2.dp)
                    .size(20.dp),
            )
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.pending_review_banner_title),
                        style = MaterialTheme.typography.labelLarge,
                        color = colors.inkPrimary,
                        modifier = Modifier.weight(1f),
                    )
                    if (pendingCount > 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(colors.accent)
                                .padding(horizontal = 8.dp, vertical = 2.dp),
                        ) {
                            Text(
                                text = stringResource(R.string.badge_pending_count, pendingCount),
                                style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.onAccent,
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = stringResource(R.string.pending_review_banner_body),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            }
        }
    }
}

@Composable
fun CorruptedStorageBanner(
    health: StorageHealthState.CorruptedReadOnly,
    onResetConfirmed: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    var dialogStep by rememberSaveable { mutableIntStateOf(0) } // 0 = closed, 1 = warning, 2 = checkbox confirm
    var confirmChecked by rememberSaveable { mutableStateOf(false) }
    val filesLabel = health.corruptedFiles.joinToString(", ")

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag("banner_corrupted_storage"),
        shape = RoundedCornerShape(14.dp),
        color = colors.statusDangerSoft,
        border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.5f)),
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.GppMaybe,
                    contentDescription = null,
                    tint = colors.statusDanger,
                    modifier = Modifier.size(20.dp),
                )
                Text(
                    text = stringResource(R.string.corrupted_banner_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.statusDanger,
                )
            }
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = stringResource(R.string.corrupted_banner_body, filesLabel),
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkPrimary,
            )
            Spacer(modifier = Modifier.height(10.dp))
            OutlinedButton(
                onClick = {
                    confirmChecked = false
                    dialogStep = 1
                },
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("btn_open_reset_vault"),
                border = BorderStroke(1.dp, colors.statusDanger),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.statusDanger),
            ) {
                Text(text = stringResource(R.string.action_reset_vault))
            }
        }
    }

    if (dialogStep == 1) {
        AlertDialog(
            onDismissRequest = { dialogStep = 0 },
            containerColor = colors.card,
            title = {
                Text(
                    text = stringResource(R.string.corrupted_dialog_step1_title),
                    color = colors.inkPrimary,
                )
            },
            text = {
                Text(
                    text = stringResource(R.string.corrupted_dialog_step1_body, filesLabel),
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkSecondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = { dialogStep = 2 },
                    modifier = Modifier.heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.statusDanger,
                        contentColor = Color.White,
                    ),
                ) {
                    Text(text = stringResource(R.string.corrupted_dialog_step1_continue))
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { dialogStep = 0 },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(text = stringResource(R.string.action_cancel))
                }
            },
        )
    } else if (dialogStep == 2) {
        AlertDialog(
            onDismissRequest = { dialogStep = 0 },
            containerColor = colors.card,
            title = {
                Text(
                    text = stringResource(R.string.corrupted_dialog_step2_title),
                    color = colors.statusDanger,
                )
            },
            text = {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { confirmChecked = !confirmChecked }
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Checkbox(
                        checked = confirmChecked,
                        onCheckedChange = { confirmChecked = it },
                        colors = CheckboxDefaults.colors(checkedColor = colors.statusDanger),
                    )
                    Text(
                        text = stringResource(R.string.corrupted_dialog_step2_checkbox),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkPrimary,
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        dialogStep = 0
                        onResetConfirmed()
                    },
                    enabled = confirmChecked,
                    modifier = Modifier.heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.statusDanger,
                        contentColor = Color.White,
                    ),
                ) {
                    Text(text = stringResource(R.string.corrupted_dialog_step2_confirm))
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { dialogStep = 0 },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(text = stringResource(R.string.action_cancel))
                }
            },
        )
    }
}

@Composable
fun BiometricLockOverlay(
    onRequestUnlock: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("overlay_biometric_lock"),
        color = colors.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(32.dp),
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
            Spacer(modifier = Modifier.height(20.dp))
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
            Spacer(modifier = Modifier.height(28.dp))
            Button(
                onClick = onRequestUnlock,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .testTag("btn_biometric_unlock"),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.accent,
                    contentColor = colors.onAccent,
                ),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Fingerprint,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.action_unlock),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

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
