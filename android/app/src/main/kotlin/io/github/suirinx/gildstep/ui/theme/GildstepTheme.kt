package io.github.suirinx.gildstep.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.ColorConvention
import io.github.suirinx.gildstep.model.ThemeMode

@Immutable
data class GildstepColorTokens(
    val isDark: Boolean,
    // Architectural neutral layers
    val canvas: Color,
    val card: Color,
    val elevated: Color,
    val subtle: Color,
    val border: Color,
    val borderStrong: Color,
    val surfaceRim: Color,
    // Accessible ink hierarchy (WCAG AA >= 4.5:1)
    val inkPrimary: Color,
    val inkSecondary: Color,
    val inkMuted: Color,
    val inkInverse: Color,
    // Primary CTA pill
    val primaryButtonBg: Color,
    val primaryButtonInk: Color,
    // Orthogonal signature preset accents (never colliding with P&L)
    val accent: Color,
    val accentSoft: Color,
    val accentBorder: Color,
    val onAccent: Color,
    // P&L semantic tokens (strictly WCAG AA >= 4.5:1)
    val pnlUp: Color,
    val pnlUpSoft: Color,
    val pnlDown: Color,
    val pnlDownSoft: Color,
    val heatmapUpBg: Color,
    val heatmapUpBorder: Color,
    val heatmapDownBg: Color,
    val heatmapDownBorder: Color,
    // Status tokens
    val statusOk: Color,
    val statusOkSoft: Color,
    val statusWarn: Color,
    val statusWarnSoft: Color,
    val statusDanger: Color,
    val statusDangerSoft: Color,
    // Chart series palette
    val chartPrimary: Color,
    val chartFillTop: Color,
    val chartBaseline: Color,
    val series1: Color,
    val series2: Color,
    val series3: Color,
    val series4: Color,
    val series5: Color,
) {
    fun pnlColor(value: Long): Color = when {
        value > 0L -> pnlUp
        value < 0L -> pnlDown
        else -> inkSecondary
    }

    fun pnlColor(value: Int): Color = when {
        value > 0 -> pnlUp
        value < 0 -> pnlDown
        else -> inkSecondary
    }

    fun pnlSoftColor(value: Long): Color = when {
        value > 0L -> pnlUpSoft
        value < 0L -> pnlDownSoft
        else -> subtle
    }

    fun pnlSoftColor(value: Int): Color = when {
        value > 0 -> pnlUpSoft
        value < 0 -> pnlDownSoft
        else -> subtle
    }
}

private data class AccentBundle(
    val accent: Color,
    val accentSoft: Color,
    val accentBorder: Color,
    val onAccent: Color,
    val series1: Color,
    val series2: Color,
    val series3: Color,
    val series4: Color,
    val series5: Color,
)

private data class PnlBundle(
    val up: Color,
    val upSoft: Color,
    val down: Color,
    val downSoft: Color,
    val heatmapUpBg: Color,
    val heatmapUpBorder: Color,
    val heatmapDownBg: Color,
    val heatmapDownBorder: Color,
)

fun resolveAccentPreviewColor(preset: AppThemePreset, isDark: Boolean): Color = when (preset) {
    AppThemePreset.N1_BRASS -> if (isDark) Color(0xFFD4A96A) else Color(0xFF9B6B28)
    AppThemePreset.N2_SLATE -> if (isDark) Color(0xFF9FB4CE) else Color(0xFF475F7A)
    AppThemePreset.K1_LAVENDER -> if (isDark) Color(0xFFB6A6E8) else Color(0xFF6250A2)
    AppThemePreset.K2_STONE -> if (isDark) Color(0xFFC2B5A3) else Color(0xFF6F6253)
}

fun resolvePnlPreviewPair(convention: ColorConvention, isDark: Boolean): Pair<Color, Color> = when (convention) {
    ColorConvention.CN_RED_UP -> if (isDark) Color(0xFFE8746D) to Color(0xFF58B88C) else Color(0xFFB83227) to Color(0xFF1B7A54)
    ColorConvention.INTL_GREEN_UP -> if (isDark) Color(0xFF58B88C) to Color(0xFFE8746D) else Color(0xFF1B7A54) to Color(0xFFB83227)
    ColorConvention.KR_RED_BLUE -> if (isDark) Color(0xFFF08A7E) to Color(0xFF7AA2E3) else Color(0xFFB3261E) to Color(0xFF2563EB)
}

fun buildGildstepColors(
    isDark: Boolean,
    preset: AppThemePreset,
    convention: ColorConvention,
): GildstepColorTokens {
    val accentBundle = when (preset) {
        AppThemePreset.N1_BRASS -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFD4A96A),
                accentSoft = Color(0x24D4A96A),
                accentBorder = Color(0x57D4A96A),
                onAccent = Color(0xFF0E1013),
                series1 = Color(0xFFD4A96A),
                series2 = Color(0xFF58B88C),
                series3 = Color(0xFF9FB4CE),
                series4 = Color(0xFFB38F5C),
                series5 = Color(0xFF7A8594),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF9B6B28),
                accentSoft = Color(0x1E9B6B28),
                accentBorder = Color(0x529B6B28),
                onAccent = Color(0xFFFFFFFF),
                series1 = Color(0xFF9B6B28),
                series2 = Color(0xFF1B7A54),
                series3 = Color(0xFF475F7A),
                series4 = Color(0xFF7B6340),
                series5 = Color(0xFF6B7280),
            )
        }

        AppThemePreset.N2_SLATE -> if (isDark) {
            AccentBundle(
                accent = Color(0xFF9FB4CE),
                accentSoft = Color(0x249FB4CE),
                accentBorder = Color(0x579FB4CE),
                onAccent = Color(0xFF0E1013),
                series1 = Color(0xFF9FB4CE),
                series2 = Color(0xFF6E89AA),
                series3 = Color(0xFF58B88C),
                series4 = Color(0xFFD4A96A),
                series5 = Color(0xFF738090),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF475F7A),
                accentSoft = Color(0x1E475F7A),
                accentBorder = Color(0x52475F7A),
                onAccent = Color(0xFFFFFFFF),
                series1 = Color(0xFF475F7A),
                series2 = Color(0xFF657D99),
                series3 = Color(0xFF1B7A54),
                series4 = Color(0xFF9B6B28),
                series5 = Color(0xFF6B7280),
            )
        }

        AppThemePreset.K1_LAVENDER -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFB6A6E8),
                accentSoft = Color(0x24B6A6E8),
                accentBorder = Color(0x57B6A6E8),
                onAccent = Color(0xFF0E1013),
                series1 = Color(0xFFB6A6E8),
                series2 = Color(0xFF8A7BB8),
                series3 = Color(0xFF58B88C),
                series4 = Color(0xFF9FB4CE),
                series5 = Color(0xFF78738A),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF6250A2),
                accentSoft = Color(0x1E6250A2),
                accentBorder = Color(0x526250A2),
                onAccent = Color(0xFFFFFFFF),
                series1 = Color(0xFF6250A2),
                series2 = Color(0xFF8170B8),
                series3 = Color(0xFF1B7A54),
                series4 = Color(0xFF475F7A),
                series5 = Color(0xFF6B6878),
            )
        }

        AppThemePreset.K2_STONE -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFC2B5A3),
                accentSoft = Color(0x24C2B5A3),
                accentBorder = Color(0x57C2B5A3),
                onAccent = Color(0xFF0E1013),
                series1 = Color(0xFFC2B5A3),
                series2 = Color(0xFF948A7C),
                series3 = Color(0xFF58B88C),
                series4 = Color(0xFF9FB4CE),
                series5 = Color(0xFF706B63),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF6F6253),
                accentSoft = Color(0x1E6F6253),
                accentBorder = Color(0x526F6253),
                onAccent = Color(0xFFFFFFFF),
                series1 = Color(0xFF6F6253),
                series2 = Color(0xFF8E8272),
                series3 = Color(0xFF1B7A54),
                series4 = Color(0xFF475F7A),
                series5 = Color(0xFF726D65),
            )
        }
    }

    val pnlBundle = when (convention) {
        ColorConvention.CN_RED_UP -> if (isDark) {
            PnlBundle(
                up = Color(0xFFE8746D),
                upSoft = Color(0x24E8746D),
                down = Color(0xFF58B88C),
                downSoft = Color(0x2458B88C),
                heatmapUpBg = Color(0xFF5C2B28),
                heatmapUpBorder = Color(0xFF994A45),
                heatmapDownBg = Color(0xFF1E4433),
                heatmapDownBorder = Color(0xFF3A7B5E),
            )
        } else {
            PnlBundle(
                up = Color(0xFFB83227),
                upSoft = Color(0x1AB83227),
                down = Color(0xFF1B7A54),
                downSoft = Color(0x1A1B7A54),
                heatmapUpBg = Color(0xFFF6D9D6),
                heatmapUpBorder = Color(0xFFDF9E98),
                heatmapDownBg = Color(0xFFD6EDE2),
                heatmapDownBorder = Color(0xFF8AC4AA),
            )
        }

        ColorConvention.INTL_GREEN_UP -> if (isDark) {
            PnlBundle(
                up = Color(0xFF58B88C),
                upSoft = Color(0x2458B88C),
                down = Color(0xFFE8746D),
                downSoft = Color(0x24E8746D),
                heatmapUpBg = Color(0xFF1E4433),
                heatmapUpBorder = Color(0xFF3A7B5E),
                heatmapDownBg = Color(0xFF5C2B28),
                heatmapDownBorder = Color(0xFF994A45),
            )
        } else {
            PnlBundle(
                up = Color(0xFF1B7A54),
                upSoft = Color(0x1A1B7A54),
                down = Color(0xFFB83227),
                downSoft = Color(0x1AB83227),
                heatmapUpBg = Color(0xFFD6EDE2),
                heatmapUpBorder = Color(0xFF8AC4AA),
                heatmapDownBg = Color(0xFFF6D9D6),
                heatmapDownBorder = Color(0xFFDF9E98),
            )
        }

        ColorConvention.KR_RED_BLUE -> if (isDark) {
            PnlBundle(
                up = Color(0xFFF08A7E),
                upSoft = Color(0x24F08A7E),
                down = Color(0xFF7AA2E3),
                downSoft = Color(0x247AA2E3),
                heatmapUpBg = Color(0xFF5F2F2A),
                heatmapUpBorder = Color(0xFFA1544C),
                heatmapDownBg = Color(0xFF1F385E),
                heatmapDownBorder = Color(0xFF426EB0),
            )
        } else {
            PnlBundle(
                up = Color(0xFFB3261E),
                upSoft = Color(0x1AB3261E),
                down = Color(0xFF2563EB),
                downSoft = Color(0x1A2563EB),
                heatmapUpBg = Color(0xFFF7DAD7),
                heatmapUpBorder = Color(0xFFDF9E98),
                heatmapDownBg = Color(0xFFD9E6FC),
                heatmapDownBorder = Color(0xFF8EB0EE),
            )
        }
    }

    return if (isDark) {
        GildstepColorTokens(
            isDark = true,
            canvas = Color(0xFF0E1013),
            card = Color(0xFF14171B),
            elevated = Color(0xFF1B2026),
            subtle = Color(0xFF21272F),
            border = Color(0xFF2A3038),
            borderStrong = Color(0xFF39414C),
            surfaceRim = Color(0x14FFFFFF),
            inkPrimary = Color(0xFFF3F4F6),
            inkSecondary = Color(0xFFB6BCC6),
            inkMuted = Color(0xFF9098A4),
            inkInverse = Color(0xFF0E1013),
            primaryButtonBg = accentBundle.accent,
            primaryButtonInk = accentBundle.onAccent,
            accent = accentBundle.accent,
            accentSoft = accentBundle.accentSoft,
            accentBorder = accentBundle.accentBorder,
            onAccent = accentBundle.onAccent,
            pnlUp = pnlBundle.up,
            pnlUpSoft = pnlBundle.upSoft,
            pnlDown = pnlBundle.down,
            pnlDownSoft = pnlBundle.downSoft,
            heatmapUpBg = pnlBundle.heatmapUpBg,
            heatmapUpBorder = pnlBundle.heatmapUpBorder,
            heatmapDownBg = pnlBundle.heatmapDownBg,
            heatmapDownBorder = pnlBundle.heatmapDownBorder,
            statusOk = Color(0xFF58B88C),
            statusOkSoft = Color(0x2458B88C),
            statusWarn = Color(0xFFE8B262),
            statusWarnSoft = Color(0x26E8B262),
            statusDanger = Color(0xFFF08A7E),
            statusDangerSoft = Color(0x28F08A7E),
            chartPrimary = accentBundle.accent,
            chartFillTop = accentBundle.accent.copy(alpha = 0.24f),
            chartBaseline = Color(0xFF4A5360),
            series1 = accentBundle.series1,
            series2 = accentBundle.series2,
            series3 = accentBundle.series3,
            series4 = accentBundle.series4,
            series5 = accentBundle.series5,
        )
    } else {
        GildstepColorTokens(
            isDark = false,
            canvas = Color(0xFFF8F7F4),
            card = Color(0xFFFFFFFF),
            elevated = Color(0xFFEFECE6),
            subtle = Color(0xFFE7E2D9),
            border = Color(0xFFE2DDD3),
            borderStrong = Color(0xFFCEC7BA),
            surfaceRim = Color(0xCCFFFFFF),
            inkPrimary = Color(0xFF141619),
            inkSecondary = Color(0xFF444A52),
            inkMuted = Color(0xFF59606A),
            inkInverse = Color(0xFFFFFFFF),
            primaryButtonBg = accentBundle.accent,
            primaryButtonInk = accentBundle.onAccent,
            accent = accentBundle.accent,
            accentSoft = accentBundle.accentSoft,
            accentBorder = accentBundle.accentBorder,
            onAccent = accentBundle.onAccent,
            pnlUp = pnlBundle.up,
            pnlUpSoft = pnlBundle.upSoft,
            pnlDown = pnlBundle.down,
            pnlDownSoft = pnlBundle.downSoft,
            heatmapUpBg = pnlBundle.heatmapUpBg,
            heatmapUpBorder = pnlBundle.heatmapUpBorder,
            heatmapDownBg = pnlBundle.heatmapDownBg,
            heatmapDownBorder = pnlBundle.heatmapDownBorder,
            statusOk = Color(0xFF1B7A54),
            statusOkSoft = Color(0x1C1B7A54),
            statusWarn = Color(0xFF8A5A12),
            statusWarnSoft = Color(0x1F8A5A12),
            statusDanger = Color(0xFFB83227),
            statusDangerSoft = Color(0x1CB83227),
            chartPrimary = accentBundle.accent,
            chartFillTop = accentBundle.accent.copy(alpha = 0.18f),
            chartBaseline = Color(0xFFB5AFA4),
            series1 = accentBundle.series1,
            series2 = accentBundle.series2,
            series3 = accentBundle.series3,
            series4 = accentBundle.series4,
            series5 = accentBundle.series5,
        )
    }
}

val LocalGildstepColors = staticCompositionLocalOf {
    buildGildstepColors(
        isDark = true,
        preset = AppThemePreset.N1_BRASS,
        convention = ColorConvention.CN_RED_UP,
    )
}

object GildstepType {
    val heroAmount = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 30.sp,
        lineHeight = 36.sp,
        letterSpacing = (-0.5).sp,
        fontFeatureSettings = "tnum",
    )
    val metricValue = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
        letterSpacing = (-0.2).sp,
        fontFeatureSettings = "tnum",
    )
    val metricSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontFeatureSettings = "tnum",
    )
    val tableNumber = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 13.sp,
        lineHeight = 18.sp,
        fontFeatureSettings = "tnum",
    )
    val tabularLabel = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontFeatureSettings = "tnum",
    )
}

val GildstepTypography = Typography(
    displaySmall = GildstepType.heroAmount,
    headlineSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        letterSpacing = (-0.2).sp,
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
    ),
    titleSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 17.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.sp,
        lineHeight = 18.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 15.sp,
    ),
)

val GildstepShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(18.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

object GildstepThemeTokens {
    val colors: GildstepColorTokens
        @Composable
        @ReadOnlyComposable
        get() = LocalGildstepColors.current
}

@Composable
fun GildstepTheme(
    themeMode: ThemeMode = ThemeMode.SYSTEM,
    themePreset: AppThemePreset = AppThemePreset.N1_BRASS,
    colorConvention: ColorConvention = ColorConvention.CN_RED_UP,
    content: @Composable () -> Unit,
) {
    val isDark = when (themeMode) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
    }

    val tokens = buildGildstepColors(
        isDark = isDark,
        preset = themePreset,
        convention = colorConvention,
    )

    val materialScheme = if (isDark) {
        darkColorScheme(
            primary = tokens.accent,
            onPrimary = tokens.onAccent,
            primaryContainer = tokens.accentSoft,
            onPrimaryContainer = tokens.accent,
            secondary = tokens.series2,
            onSecondary = tokens.inkInverse,
            background = tokens.canvas,
            onBackground = tokens.inkPrimary,
            surface = tokens.card,
            onSurface = tokens.inkPrimary,
            surfaceVariant = tokens.elevated,
            onSurfaceVariant = tokens.inkSecondary,
            outline = tokens.border,
            outlineVariant = tokens.borderStrong,
            error = tokens.statusDanger,
            onError = tokens.inkInverse,
            errorContainer = tokens.statusDangerSoft,
            onErrorContainer = tokens.statusDanger,
        )
    } else {
        lightColorScheme(
            primary = tokens.accent,
            onPrimary = tokens.onAccent,
            primaryContainer = tokens.accentSoft,
            onPrimaryContainer = tokens.accent,
            secondary = tokens.series2,
            onSecondary = tokens.inkInverse,
            background = tokens.canvas,
            onBackground = tokens.inkPrimary,
            surface = tokens.card,
            onSurface = tokens.inkPrimary,
            surfaceVariant = tokens.elevated,
            onSurfaceVariant = tokens.inkSecondary,
            outline = tokens.border,
            outlineVariant = tokens.borderStrong,
            error = tokens.statusDanger,
            onError = tokens.inkInverse,
            errorContainer = tokens.statusDangerSoft,
            onErrorContainer = tokens.statusDanger,
        )
    }

    CompositionLocalProvider(LocalGildstepColors provides tokens) {
        MaterialTheme(
            colorScheme = materialScheme,
            typography = GildstepTypography,
            shapes = GildstepShapes,
            content = content,
        )
    }
}
