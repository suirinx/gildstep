package io.github.suirinx.gildstep.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material3.Icon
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
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.buildGildstepColors

/**
 * Round 5 Batch 3: Zero-Demo **Live Visual Theme Preview Cards** synchronized in real time with
 * active [ThemeMode] and [ColorConvention] (gain/loss colors).
 *
 * Shared cleanly across both Onboarding Step 2 and Appearance Settings.
 */
@Composable
fun LiveThemePreviewGrid(
    selectedPreset: AppThemePreset,
    themeMode: ThemeMode,
    colorConvention: ColorConvention,
    onSelectPreset: (AppThemePreset) -> Unit,
    modifier: Modifier = Modifier,
) {
    val isZh = isChineseLocale()
    val systemDark = isSystemInDarkTheme()
    val effectiveDark = when (themeMode) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> systemDark
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("grid_live_theme_previews"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        AppThemePreset.entries.chunked(2).forEach { pair ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                pair.forEach { preset ->
                    ThemePreviewMiniCard(
                        preset = preset,
                        isDark = effectiveDark,
                        colorConvention = colorConvention,
                        selected = preset == selectedPreset,
                        isZh = isZh,
                        onClick = { onSelectPreset(preset) },
                        modifier = Modifier.weight(1f),
                    )
                }
                if (pair.size == 1) {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun ThemePreviewMiniCard(
    preset: AppThemePreset,
    isDark: Boolean,
    colorConvention: ColorConvention,
    selected: Boolean,
    isZh: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val previewColors = buildGildstepColors(
        isDark = isDark,
        preset = preset,
        convention = colorConvention,
    )
    val label = when (preset) {
        AppThemePreset.K2_CHAMPAGNE -> if (isZh) "炭黑鎏金" else "Champagne"
        AppThemePreset.IVORY_DAYLIGHT -> if (isZh) "暖白日光" else "Warm Ivory"
        AppThemePreset.N2_SLATE -> if (isZh) "石板青灰" else "Slate Blue"
        AppThemePreset.K2_STONE -> if (isZh) "温润陶石" else "Warm Stone"
        AppThemePreset.K1_LAVENDER -> if (isZh) "暮光薰衣" else "Lavender"
    }

    Surface(
        modifier = modifier
            .testTag("theme_preview_${preset.name.lowercase()}")
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = previewColors.canvas,
        border = BorderStroke(
            width = if (selected) 2.dp else 1.dp,
            color = if (selected) previewColors.accent else previewColors.borderStrong,
        ),
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                    color = previewColors.inkPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (selected) {
                    Icon(
                        imageVector = Icons.Rounded.CheckCircle,
                        contentDescription = null,
                        tint = previewColors.accent,
                        modifier = Modifier.size(16.dp),
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(previewColors.accent),
                    )
                }
            }

            // Pure abstract UI preview swatch (zero fabricated portfolio values!)
            Surface(
                shape = RoundedCornerShape(8.dp),
                color = previewColors.card,
                border = BorderStroke(0.5.dp, previewColors.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .height(6.dp)
                                .width(42.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(previewColors.accent),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(previewColors.pnlUpSoft)
                                    .padding(horizontal = 4.dp, vertical = 1.dp),
                            ) {
                                Text(
                                    text = if (isZh) "涨" else "UP",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = previewColors.pnlUp,
                                )
                            }
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(previewColors.pnlDownSoft)
                                    .padding(horizontal = 4.dp, vertical = 1.dp),
                            ) {
                                Text(
                                    text = if (isZh) "跌" else "DN",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = previewColors.pnlDown,
                                )
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(5.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(previewColors.series1),
                        )
                        Box(
                            modifier = Modifier
                                .weight(0.6f)
                                .height(5.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(previewColors.series2),
                        )
                        Box(
                            modifier = Modifier
                                .weight(0.4f)
                                .height(5.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(previewColors.series3),
                        )
                    }
                }
            }
        }
    }
}
