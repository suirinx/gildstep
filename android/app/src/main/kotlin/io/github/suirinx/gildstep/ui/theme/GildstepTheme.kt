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

/**
 * K2 Charcoal-Champagne (`#121718` / `#D6B872` / `#75B89A`) dark theme +
 * Warm Ivory (`#F7F4EC`) light theme with WCAG AA contrast >= 4.5:1 across all surfaces.
 */
@Immutable
data class GildstepColorTokens(
    val isDark: Boolean,
    val canvas: Color,
    val card: Color,
    val elevated: Color,
    val subtle: Color,
    val border: Color,
    val borderStrong: Color,
    val surfaceRim: Color,
    val inkPrimary: Color,
    val inkSecondary: Color,
    val inkMuted: Color,
    val inkInverse: Color,
    val primaryButtonBg: Color,
    val primaryButtonInk: Color,
    val accent: Color,
    val accentSoft: Color,
    val accentBorder: Color,
    val onAccent: Color,
    val sageAccent: Color,
    val pnlUp: Color,
    val pnlUpSoft: Color,
    val pnlDown: Color,
    val pnlDownSoft: Color,
    val statusOk: Color,
    val statusOkSoft: Color,
    val statusWarn: Color,
    val statusWarnSoft: Color,
    val statusDanger: Color,
    val statusDangerSoft: Color,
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
    val sage: Color,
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
)

fun buildGildstepColors(
    isDark: Boolean,
    preset: AppThemePreset,
    convention: ColorConvention,
): GildstepColorTokens {
    val accentBundle = when (preset) {
        AppThemePreset.K2_CHAMPAGNE -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFD6B872),
                accentSoft = Color(0x26D6B872),
                accentBorder = Color(0x5CD6B872),
                onAccent = Color(0xFF121718),
                sage = Color(0xFF75B89A),
                series1 = Color(0xFFD6B872),
                series2 = Color(0xFF75B89A),
                series3 = Color(0xFFF0EBDD),
                series4 = Color(0xFF9FB4CE),
                series5 = Color(0xFF8A9793),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF8A6518), // >= 5.2:1 on warm ivory & white
                accentSoft = Color(0x1E8A6518),
                accentBorder = Color(0x528A6518),
                onAccent = Color(0xFFFFFFFF),
                sage = Color(0xFF1F6E52),
                series1 = Color(0xFF8A6518),
                series2 = Color(0xFF1F6E52),
                series3 = Color(0xFF475F7A),
                series4 = Color(0xFF7B6340),
                series5 = Color(0xFF5A6562),
            )
        }

        AppThemePreset.IVORY_DAYLIGHT -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFE0C892),
                accentSoft = Color(0x26E0C892),
                accentBorder = Color(0x5CE0C892),
                onAccent = Color(0xFF171612),
                sage = Color(0xFF75B89A),
                series1 = Color(0xFFE0C892),
                series2 = Color(0xFF75B89A),
                series3 = Color(0xFFF3EEE2),
                series4 = Color(0xFFA7B8C8),
                series5 = Color(0xFF938D7F),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF7A5612),
                accentSoft = Color(0x1E7A5612),
                accentBorder = Color(0x527A5612),
                onAccent = Color(0xFFFFFFFF),
                sage = Color(0xFF1B6449),
                series1 = Color(0xFF7A5612),
                series2 = Color(0xFF1B6449),
                series3 = Color(0xFF3E5570),
                series4 = Color(0xFF6B5332),
                series5 = Color(0xFF565E5B),
            )
        }

        AppThemePreset.N2_SLATE -> if (isDark) {
            AccentBundle(
                accent = Color(0xFF9FB4CE),
                accentSoft = Color(0x249FB4CE),
                accentBorder = Color(0x579FB4CE),
                onAccent = Color(0xFF121718),
                sage = Color(0xFF75B89A),
                series1 = Color(0xFF9FB4CE),
                series2 = Color(0xFF75B89A),
                series3 = Color(0xFFD6B872),
                series4 = Color(0xFF6E89AA),
                series5 = Color(0xFF7A8794),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF3E5570),
                accentSoft = Color(0x1E3E5570),
                accentBorder = Color(0x523E5570),
                onAccent = Color(0xFFFFFFFF),
                sage = Color(0xFF1F6E52),
                series1 = Color(0xFF3E5570),
                series2 = Color(0xFF1F6E52),
                series3 = Color(0xFF8A6518),
                series4 = Color(0xFF657D99),
                series5 = Color(0xFF5A6562),
            )
        }

        AppThemePreset.K1_LAVENDER -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFB6A6E8),
                accentSoft = Color(0x24B6A6E8),
                accentBorder = Color(0x57B6A6E8),
                onAccent = Color(0xFF121718),
                sage = Color(0xFF75B89A),
                series1 = Color(0xFFB6A6E8),
                series2 = Color(0xFF75B89A),
                series3 = Color(0xFFD6B872),
                series4 = Color(0xFF9FB4CE),
                series5 = Color(0xFF857F98),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF5D4B9E),
                accentSoft = Color(0x1E5D4B9E),
                accentBorder = Color(0x525D4B9E),
                onAccent = Color(0xFFFFFFFF),
                sage = Color(0xFF1F6E52),
                series1 = Color(0xFF5D4B9E),
                series2 = Color(0xFF1F6E52),
                series3 = Color(0xFF8A6518),
                series4 = Color(0xFF3E5570),
                series5 = Color(0xFF635F70),
            )
        }

        AppThemePreset.K2_STONE -> if (isDark) {
            AccentBundle(
                accent = Color(0xFFC9BCA8),
                accentSoft = Color(0x24C9BCA8),
                accentBorder = Color(0x57C9BCA8),
                onAccent = Color(0xFF121718),
                sage = Color(0xFF75B89A),
                series1 = Color(0xFFC9BCA8),
                series2 = Color(0xFF75B89A),
                series3 = Color(0xFFD6B872),
                series4 = Color(0xFF9FB4CE),
                series5 = Color(0xFF7F7A70),
            )
        } else {
            AccentBundle(
                accent = Color(0xFF665A4B),
                accentSoft = Color(0x1E665A4B),
                accentBorder = Color(0x52665A4B),
                onAccent = Color(0xFFFFFFFF),
                sage = Color(0xFF1F6E52),
                series1 = Color(0xFF665A4B),
                series2 = Color(0xFF1F6E52),
                series3 = Color(0xFF8A6518),
                series4 = Color(0xFF3E5570),
                series5 = Color(0xFF6A655D),
            )
        }
    }

    val pnlBundle = when (convention) {
        ColorConvention.CN_RED_UP -> if (isDark) {
            PnlBundle(
                up = Color(0xFFEA7A72),
                upSoft = Color(0x26EA7A72),
                down = Color(0xFF75B89A),
                downSoft = Color(0x2675B89A),
            )
        } else {
            PnlBundle(
                up = Color(0xFFB52E24),
                upSoft = Color(0x1AB52E24),
                down = Color(0xFF1A6D4E),
                downSoft = Color(0x1A1A6D4E),
            )
        }

        ColorConvention.INTL_GREEN_UP -> if (isDark) {
            PnlBundle(
                up = Color(0xFF75B89A),
                upSoft = Color(0x2675B89A),
                down = Color(0xFFEA7A72),
                downSoft = Color(0x26EA7A72),
            )
        } else {
            PnlBundle(
                up = Color(0xFF1A6D4E),
                upSoft = Color(0x1A1A6D4E),
                down = Color(0xFFB52E24),
                downSoft = Color(0x1AB52E24),
            )
        }

        ColorConvention.KR_RED_BLUE -> if (isDark) {
            PnlBundle(
                up = Color(0xFFF08A7E),
                upSoft = Color(0x26F08A7E),
                down = Color(0xFF7EA8EA),
                downSoft = Color(0x267EA8EA),
            )
        } else {
            PnlBundle(
                up = Color(0xFFB3261E),
                upSoft = Color(0x1AB3261E),
                down = Color(0xFF1D4ED8),
                downSoft = Color(0x1A1D4ED8),
            )
        }
    }

    return if (isDark) {
        val surfaceColors = when (preset) {
            AppThemePreset.N2_SLATE -> listOf(
                Color(0xFF11161C), Color(0xFF171E26), Color(0xFF1E2732),
                Color(0xFF253140), Color(0xFF2C3A4A), Color(0xFF3E5066),
            )
            AppThemePreset.K2_STONE -> listOf(
                Color(0xFF181412), Color(0xFF201B18), Color(0xFF29221E),
                Color(0xFF332B26), Color(0xFF3D342E), Color(0xFF52463E),
            )
            AppThemePreset.K1_LAVENDER -> listOf(
                Color(0xFF16131B), Color(0xFF1D1924), Color(0xFF262030),
                Color(0xFF30293D), Color(0xFF3A324A), Color(0xFF4F4563),
            )
            else -> listOf(
                Color(0xFF121718), Color(0xFF171E20), Color(0xFF1E272A),
                Color(0xFF253033), Color(0xFF2C383B), Color(0xFF3C4B4F),
            )
        }
        val canvas = surfaceColors[0]
        val card = surfaceColors[1]
        val elevated = surfaceColors[2]
        val subtle = surfaceColors[3]
        val border = surfaceColors[4]
        val borderStrong = surfaceColors[5]
        GildstepColorTokens(
            isDark = true,
            canvas = canvas,
            card = card,
            elevated = elevated,
            subtle = subtle,
            border = border,
            borderStrong = borderStrong,
            surfaceRim = Color(0x14FFFFFF),
            inkPrimary = Color(0xFFF0EBDD),
            inkSecondary = Color(0xFFBAC4C0),
            inkMuted = Color(0xFF93A19C),
            inkInverse = canvas,
            primaryButtonBg = accentBundle.accent,
            primaryButtonInk = accentBundle.onAccent,
            accent = accentBundle.accent,
            accentSoft = accentBundle.accentSoft,
            accentBorder = accentBundle.accentBorder,
            onAccent = accentBundle.onAccent,
            sageAccent = accentBundle.sage,
            pnlUp = pnlBundle.up,
            pnlUpSoft = pnlBundle.upSoft,
            pnlDown = pnlBundle.down,
            pnlDownSoft = pnlBundle.downSoft,
            statusOk = Color(0xFF75B89A),
            statusOkSoft = Color(0x2475B89A),
            statusWarn = Color(0xFFE6B567),
            statusWarnSoft = Color(0x26E6B567),
            statusDanger = Color(0xFFEF837B),
            statusDangerSoft = Color(0x28EF837B),
            chartPrimary = accentBundle.accent,
            chartFillTop = accentBundle.accent.copy(alpha = 0.24f),
            chartBaseline = Color(0xFF4C5B5F),
            series1 = accentBundle.series1,
            series2 = accentBundle.series2,
            series3 = accentBundle.series3,
            series4 = accentBundle.series4,
            series5 = accentBundle.series5,
        )
    } else {
        val (canvas, elevated, subtle, border) = when (preset) {
            AppThemePreset.IVORY_DAYLIGHT -> listOf(
                Color(0xFFFAF7F0), Color(0xFFF2ECE0), Color(0xFFE8E0D1), Color(0xFFDFD7C6),
            )
            AppThemePreset.N2_SLATE -> listOf(
                Color(0xFFF3F6F9), Color(0xFFE9EFF5), Color(0xFFDDE6EF), Color(0xFFCFD9E4),
            )
            AppThemePreset.K1_LAVENDER -> listOf(
                Color(0xFFF6F4FA), Color(0xFFEDEAF4), Color(0xFFE2DDEC), Color(0xFFD4CEE2),
            )
            else -> listOf(
                Color(0xFFF7F4EC), Color(0xFFEFEAE0), Color(0xFFE5DFD2), Color(0xFFDDD6C8),
            )
        }
        GildstepColorTokens(
            isDark = false,
            canvas = canvas,
            card = Color(0xFFFFFFFF),
            elevated = elevated,
            subtle = subtle,
            border = border,
            borderStrong = Color(0xFFC8BFAE),
            surfaceRim = Color(0xCCFFFFFF),
            inkPrimary = Color(0xFF14191B),
            inkSecondary = Color(0xFF3E4745),
            inkMuted = Color(0xFF55605D),
            inkInverse = Color(0xFFFFFFFF),
            primaryButtonBg = accentBundle.accent,
            primaryButtonInk = accentBundle.onAccent,
            accent = accentBundle.accent,
            accentSoft = accentBundle.accentSoft,
            accentBorder = accentBundle.accentBorder,
            onAccent = accentBundle.onAccent,
            sageAccent = accentBundle.sage,
            pnlUp = pnlBundle.up,
            pnlUpSoft = pnlBundle.upSoft,
            pnlDown = pnlBundle.down,
            pnlDownSoft = pnlBundle.downSoft,
            statusOk = Color(0xFF1A6D4E),
            statusOkSoft = Color(0x1C1A6D4E),
            statusWarn = Color(0xFF8A5A12),
            statusWarnSoft = Color(0x1F8A5A12),
            statusDanger = Color(0xFFB52E24),
            statusDangerSoft = Color(0x1CB52E24),
            chartPrimary = accentBundle.accent,
            chartFillTop = accentBundle.accent.copy(alpha = 0.18f),
            chartBaseline = Color(0xFFB0A89B),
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
        preset = AppThemePreset.K2_CHAMPAGNE,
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
internal fun ThemeMode.usesDarkPalette(): Boolean = when (this) {
    ThemeMode.DARK -> true
    ThemeMode.LIGHT -> false
    ThemeMode.SYSTEM -> isSystemInDarkTheme()
}

@Composable
fun GildstepTheme(
    themeMode: ThemeMode = ThemeMode.DARK,
    themePreset: AppThemePreset = AppThemePreset.K2_CHAMPAGNE,
    colorConvention: ColorConvention = ColorConvention.CN_RED_UP,
    content: @Composable () -> Unit,
) {
    val isDark = themeMode.usesDarkPalette()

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
            secondary = tokens.sageAccent,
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
            secondary = tokens.sageAccent,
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
