package io.github.suirinx.gildstep.ui.icons

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * Curated Material Rounded vector icons extracted directly from Material Icons v1.7
 * replacing the bloated `material-icons-extended` dependency (~25 MB JAR) with
 * strictly the icons used in Gildstep (zero feature/visual loss, major DEX & APK size win).
 */
object GildstepIcons {

    private var _arrowBack: ImageVector? = null
    val ArrowBack: ImageVector
        get() {
            _arrowBack?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ArrowBack",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
                autoMirror = true,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.0f, 11.0f)
                    horizontalLineTo(7.83f)
                    lineToRelative(4.88f, -4.88f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.03f, 0.0f, -1.42f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineToRelative(-6.59f, 6.59f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(6.59f, 6.59f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(7.83f, 13.0f)
                    horizontalLineTo(19.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    close()
                }
            }.build().also { _arrowBack = it }
        }

    private var _openInNew: ImageVector? = null
    val OpenInNew: ImageVector
        get() {
            _openInNew?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.OpenInNew",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
                autoMirror = true,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(18.0f, 19.0f)
                    horizontalLineTo(6.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineTo(6.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(5.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineTo(5.0f)
                    curveToRelative(-1.11f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(14.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineToRelative(-6.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(5.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                    moveTo(14.0f, 4.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(2.59f)
                    lineToRelative(-9.13f, 9.13f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineTo(19.0f, 6.41f)
                    verticalLineTo(9.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineTo(4.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-5.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _openInNew = it }
        }

    private var _send: ImageVector? = null
    val Send: ImageVector
        get() {
            _send?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Send",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
                autoMirror = true,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(3.4f, 20.4f)
                    lineToRelative(17.45f, -7.48f)
                    curveToRelative(0.81f, -0.35f, 0.81f, -1.49f, 0.0f, -1.84f)
                    lineTo(3.4f, 3.6f)
                    curveToRelative(-0.66f, -0.29f, -1.39f, 0.2f, -1.39f, 0.91f)
                    lineTo(2.0f, 9.12f)
                    curveToRelative(0.0f, 0.5f, 0.37f, 0.93f, 0.87f, 0.99f)
                    lineTo(17.0f, 12.0f)
                    lineTo(2.87f, 13.88f)
                    curveToRelative(-0.5f, 0.07f, -0.87f, 0.5f, -0.87f, 1.0f)
                    lineToRelative(0.01f, 4.61f)
                    curveToRelative(0.0f, 0.71f, 0.73f, 1.2f, 1.39f, 0.91f)
                    close()
                }
            }.build().also { _send = it }
        }

    private var _showChart: ImageVector? = null
    val ShowChart: ImageVector
        get() {
            _showChart?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ShowChart",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
                autoMirror = true,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(4.2f, 17.78f)
                    lineToRelative(5.3f, -5.3f)
                    lineToRelative(3.25f, 3.25f)
                    curveToRelative(0.41f, 0.41f, 1.07f, 0.39f, 1.45f, -0.04f)
                    lineToRelative(7.17f, -8.07f)
                    curveToRelative(0.35f, -0.39f, 0.33f, -0.99f, -0.04f, -1.37f)
                    curveToRelative(-0.4f, -0.4f, -1.07f, -0.39f, -1.45f, 0.04f)
                    lineToRelative(-6.39f, 7.18f)
                    lineToRelative(-3.29f, -3.29f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineToRelative(-6.09f, 6.1f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(0.09f, 0.09f)
                    curveToRelative(0.39f, 0.39f, 1.03f, 0.39f, 1.41f, 0.0f)
                    close()
                }
            }.build().also { _showChart = it }
        }

    private var _accountBalance: ImageVector? = null
    val AccountBalance: ImageVector
        get() {
            _accountBalance?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AccountBalance",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(4.0f, 11.5f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.83f, 0.67f, 1.5f, 1.5f, 1.5f)
                    reflectiveCurveTo(7.0f, 16.33f, 7.0f, 15.5f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -0.83f, -0.67f, -1.5f, -1.5f, -1.5f)
                    reflectiveCurveTo(4.0f, 10.67f, 4.0f, 11.5f)
                    close()
                    moveTo(10.0f, 11.5f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.83f, 0.67f, 1.5f, 1.5f, 1.5f)
                    reflectiveCurveToRelative(1.5f, -0.67f, 1.5f, -1.5f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -0.83f, -0.67f, -1.5f, -1.5f, -1.5f)
                    reflectiveCurveToRelative(-1.5f, 0.67f, -1.5f, 1.5f)
                    close()
                    moveTo(3.5f, 22.0f)
                    horizontalLineToRelative(16.0f)
                    curveToRelative(0.83f, 0.0f, 1.5f, -0.67f, 1.5f, -1.5f)
                    reflectiveCurveToRelative(-0.67f, -1.5f, -1.5f, -1.5f)
                    horizontalLineToRelative(-16.0f)
                    curveToRelative(-0.83f, 0.0f, -1.5f, 0.67f, -1.5f, 1.5f)
                    reflectiveCurveTo(2.67f, 22.0f, 3.5f, 22.0f)
                    close()
                    moveTo(16.0f, 11.5f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.83f, 0.67f, 1.5f, 1.5f, 1.5f)
                    reflectiveCurveToRelative(1.5f, -0.67f, 1.5f, -1.5f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -0.83f, -0.67f, -1.5f, -1.5f, -1.5f)
                    reflectiveCurveToRelative(-1.5f, 0.67f, -1.5f, 1.5f)
                    close()
                    moveTo(10.57f, 1.49f)
                    lineToRelative(-7.9f, 4.16f)
                    curveToRelative(-0.41f, 0.21f, -0.67f, 0.64f, -0.67f, 1.1f)
                    curveTo(2.0f, 7.44f, 2.56f, 8.0f, 3.25f, 8.0f)
                    horizontalLineToRelative(16.51f)
                    curveTo(20.44f, 8.0f, 21.0f, 7.44f, 21.0f, 6.75f)
                    curveToRelative(0.0f, -0.46f, -0.26f, -0.89f, -0.67f, -1.1f)
                    lineToRelative(-7.9f, -4.16f)
                    curveToRelative(-0.58f, -0.31f, -1.28f, -0.31f, -1.86f, 0.0f)
                    close()
                }
            }.build().also { _accountBalance = it }
        }

    private var _accountBalanceWallet: ImageVector? = null
    val AccountBalanceWallet: ImageVector
        get() {
            _accountBalanceWallet?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AccountBalanceWallet",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(10.0f, 16.0f)
                    lineTo(10.0f, 8.0f)
                    curveToRelative(0.0f, -1.1f, 0.89f, -2.0f, 2.0f, -2.0f)
                    horizontalLineToRelative(9.0f)
                    lineTo(21.0f, 5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    lineTo(5.0f, 3.0f)
                    curveToRelative(-1.11f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(14.0f)
                    curveToRelative(0.0f, 1.1f, 0.89f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineToRelative(-1.0f)
                    horizontalLineToRelative(-9.0f)
                    curveToRelative(-1.11f, 0.0f, -2.0f, -0.9f, -2.0f, -2.0f)
                    close()
                    moveTo(13.0f, 8.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(6.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(9.0f)
                    lineTo(22.0f, 8.0f)
                    horizontalLineToRelative(-9.0f)
                    close()
                    moveTo(16.0f, 13.5f)
                    curveToRelative(-0.83f, 0.0f, -1.5f, -0.67f, -1.5f, -1.5f)
                    reflectiveCurveToRelative(0.67f, -1.5f, 1.5f, -1.5f)
                    reflectiveCurveToRelative(1.5f, 0.67f, 1.5f, 1.5f)
                    reflectiveCurveToRelative(-0.67f, 1.5f, -1.5f, 1.5f)
                    close()
                }
            }.build().also { _accountBalanceWallet = it }
        }

    private var _add: ImageVector? = null
    val Add: ImageVector
        get() {
            _add?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Add",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(18.0f, 13.0f)
                    horizontalLineToRelative(-5.0f)
                    verticalLineToRelative(5.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(-1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-5.0f)
                    horizontalLineTo(6.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(5.0f)
                    verticalLineTo(6.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(5.0f)
                    horizontalLineToRelative(5.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _add = it }
        }

    private var _addAlert: ImageVector? = null
    val AddAlert: ImageVector
        get() {
            _addAlert?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AddAlert",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 22.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    horizontalLineToRelative(-4.0f)
                    curveTo(10.0f, 21.1f, 10.9f, 22.0f, 12.0f, 22.0f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.0f, 17.0f)
                    horizontalLineToRelative(-1.0f)
                    verticalLineToRelative(-7.0f)
                    curveToRelative(0.0f, -2.79f, -1.91f, -5.14f, -4.5f, -5.8f)
                    verticalLineTo(3.5f)
                    curveTo(13.5f, 2.67f, 12.83f, 2.0f, 12.0f, 2.0f)
                    reflectiveCurveToRelative(-1.5f, 0.67f, -1.5f, 1.5f)
                    verticalLineToRelative(0.7f)
                    curveTo(7.91f, 4.86f, 6.0f, 7.21f, 6.0f, 10.0f)
                    verticalLineToRelative(7.0f)
                    horizontalLineTo(5.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveTo(19.55f, 17.0f, 19.0f, 17.0f)
                    close()
                    moveTo(14.0f, 13.0f)
                    horizontalLineToRelative(-1.0f)
                    verticalLineToRelative(1.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(-1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-1.0f)
                    horizontalLineToRelative(-1.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(1.0f)
                    verticalLineToRelative(-1.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(1.0f)
                    horizontalLineToRelative(1.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveTo(14.55f, 13.0f, 14.0f, 13.0f)
                    close()
                }
            }.build().also { _addAlert = it }
        }

    private var _addCircle: ImageVector? = null
    val AddCircle: ImageVector
        get() {
            _addCircle?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AddCircle",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 2.0f)
                    curveTo(6.48f, 2.0f, 2.0f, 6.48f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.48f, 10.0f, 10.0f, 10.0f)
                    reflectiveCurveToRelative(10.0f, -4.48f, 10.0f, -10.0f)
                    reflectiveCurveTo(17.52f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(16.0f, 13.0f)
                    horizontalLineToRelative(-3.0f)
                    verticalLineToRelative(3.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(-1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-3.0f)
                    lineTo(8.0f, 13.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(3.0f)
                    lineTo(11.0f, 8.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(3.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _addCircle = it }
        }

    private var _addCircleOutline: ImageVector? = null
    val AddCircleOutline: ImageVector
        get() {
            _addCircleOutline?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AddCircleOutline",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 7.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(3.0f)
                    lineTo(8.0f, 11.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(3.0f)
                    verticalLineToRelative(3.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-3.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-3.0f)
                    lineTo(13.0f, 8.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    close()
                    moveTo(12.0f, 2.0f)
                    curveTo(6.48f, 2.0f, 2.0f, 6.48f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.48f, 10.0f, 10.0f, 10.0f)
                    reflectiveCurveToRelative(10.0f, -4.48f, 10.0f, -10.0f)
                    reflectiveCurveTo(17.52f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(12.0f, 20.0f)
                    curveToRelative(-4.41f, 0.0f, -8.0f, -3.59f, -8.0f, -8.0f)
                    reflectiveCurveToRelative(3.59f, -8.0f, 8.0f, -8.0f)
                    reflectiveCurveToRelative(8.0f, 3.59f, 8.0f, 8.0f)
                    reflectiveCurveToRelative(-3.59f, 8.0f, -8.0f, 8.0f)
                    close()
                }
            }.build().also { _addCircleOutline = it }
        }

    private var _analytics: ImageVector? = null
    val Analytics: ImageVector
        get() {
            _analytics?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Analytics",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.0f, 3.0f)
                    horizontalLineTo(5.0f)
                    curveTo(3.9f, 3.0f, 3.0f, 3.9f, 3.0f, 5.0f)
                    verticalLineToRelative(14.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineTo(5.0f)
                    curveTo(21.0f, 3.9f, 20.1f, 3.0f, 19.0f, 3.0f)
                    close()
                    moveTo(8.0f, 17.0f)
                    lineTo(8.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-3.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(3.0f)
                    curveTo(9.0f, 16.55f, 8.55f, 17.0f, 8.0f, 17.0f)
                    close()
                    moveTo(12.0f, 17.0f)
                    lineTo(12.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-1.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(1.0f)
                    curveTo(13.0f, 16.55f, 12.55f, 17.0f, 12.0f, 17.0f)
                    close()
                    moveTo(12.0f, 12.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveTo(12.55f, 12.0f, 12.0f, 12.0f)
                    close()
                    moveTo(16.0f, 17.0f)
                    lineTo(16.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineTo(8.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(8.0f)
                    curveTo(17.0f, 16.55f, 16.55f, 17.0f, 16.0f, 17.0f)
                    close()
                }
            }.build().also { _analytics = it }
        }

    private var _archive: ImageVector? = null
    val Archive: ImageVector
        get() {
            _archive?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Archive",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(20.54f, 5.23f)
                    lineToRelative(-1.39f, -1.68f)
                    curveTo(18.88f, 3.21f, 18.47f, 3.0f, 18.0f, 3.0f)
                    lineTo(6.0f, 3.0f)
                    curveToRelative(-0.47f, 0.0f, -0.88f, 0.21f, -1.16f, 0.55f)
                    lineTo(3.46f, 5.23f)
                    curveTo(3.17f, 5.57f, 3.0f, 6.02f, 3.0f, 6.5f)
                    lineTo(3.0f, 19.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(21.0f, 6.5f)
                    curveToRelative(0.0f, -0.48f, -0.17f, -0.93f, -0.46f, -1.27f)
                    close()
                    moveTo(11.65f, 17.15f)
                    lineTo(6.5f, 12.0f)
                    lineTo(10.0f, 12.0f)
                    verticalLineToRelative(-2.0f)
                    horizontalLineToRelative(4.0f)
                    verticalLineToRelative(2.0f)
                    horizontalLineToRelative(3.5f)
                    lineToRelative(-5.15f, 5.15f)
                    curveToRelative(-0.19f, 0.19f, -0.51f, 0.19f, -0.7f, 0.0f)
                    close()
                    moveTo(5.12f, 5.0f)
                    lineToRelative(0.81f, -1.0f)
                    horizontalLineToRelative(12.0f)
                    lineToRelative(0.94f, 1.0f)
                    lineTo(5.12f, 5.0f)
                    close()
                }
            }.build().also { _archive = it }
        }

    private var _arrowDownward: ImageVector? = null
    val ArrowDownward: ImageVector
        get() {
            _arrowDownward?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ArrowDownward",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(11.0f, 5.0f)
                    verticalLineToRelative(11.17f)
                    lineToRelative(-4.88f, -4.88f)
                    curveToRelative(-0.39f, -0.39f, -1.03f, -0.39f, -1.42f, 0.0f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(6.59f, 6.59f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineToRelative(6.59f, -6.59f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineTo(13.0f, 16.17f)
                    verticalLineTo(5.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _arrowDownward = it }
        }

    private var _arrowUpward: ImageVector? = null
    val ArrowUpward: ImageVector
        get() {
            _arrowUpward?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ArrowUpward",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.0f, 19.0f)
                    verticalLineTo(7.83f)
                    lineToRelative(4.88f, 4.88f)
                    curveToRelative(0.39f, 0.39f, 1.03f, 0.39f, 1.42f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineToRelative(-6.59f, -6.59f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineToRelative(-6.6f, 6.58f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineTo(11.0f, 7.83f)
                    verticalLineTo(19.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    close()
                }
            }.build().also { _arrowUpward = it }
        }

    private var _autoAwesome: ImageVector? = null
    val AutoAwesome: ImageVector
        get() {
            _autoAwesome?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AutoAwesome",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.46f, 8.0f)
                    lineToRelative(0.79f, -1.75f)
                    lineTo(22.0f, 5.46f)
                    curveToRelative(0.39f, -0.18f, 0.39f, -0.73f, 0.0f, -0.91f)
                    lineToRelative(-1.75f, -0.79f)
                    lineTo(19.46f, 2.0f)
                    curveToRelative(-0.18f, -0.39f, -0.73f, -0.39f, -0.91f, 0.0f)
                    lineToRelative(-0.79f, 1.75f)
                    lineTo(16.0f, 4.54f)
                    curveToRelative(-0.39f, 0.18f, -0.39f, 0.73f, 0.0f, 0.91f)
                    lineToRelative(1.75f, 0.79f)
                    lineTo(18.54f, 8.0f)
                    curveTo(18.72f, 8.39f, 19.28f, 8.39f, 19.46f, 8.0f)
                    close()
                    moveTo(11.5f, 9.5f)
                    lineTo(9.91f, 6.0f)
                    curveTo(9.56f, 5.22f, 8.44f, 5.22f, 8.09f, 6.0f)
                    lineTo(6.5f, 9.5f)
                    lineTo(3.0f, 11.09f)
                    curveToRelative(-0.78f, 0.36f, -0.78f, 1.47f, 0.0f, 1.82f)
                    lineToRelative(3.5f, 1.59f)
                    lineTo(8.09f, 18.0f)
                    curveToRelative(0.36f, 0.78f, 1.47f, 0.78f, 1.82f, 0.0f)
                    lineToRelative(1.59f, -3.5f)
                    lineToRelative(3.5f, -1.59f)
                    curveToRelative(0.78f, -0.36f, 0.78f, -1.47f, 0.0f, -1.82f)
                    lineTo(11.5f, 9.5f)
                    close()
                    moveTo(18.54f, 16.0f)
                    lineToRelative(-0.79f, 1.75f)
                    lineTo(16.0f, 18.54f)
                    curveToRelative(-0.39f, 0.18f, -0.39f, 0.73f, 0.0f, 0.91f)
                    lineToRelative(1.75f, 0.79f)
                    lineTo(18.54f, 22.0f)
                    curveToRelative(0.18f, 0.39f, 0.73f, 0.39f, 0.91f, 0.0f)
                    lineToRelative(0.79f, -1.75f)
                    lineTo(22.0f, 19.46f)
                    curveToRelative(0.39f, -0.18f, 0.39f, -0.73f, 0.0f, -0.91f)
                    lineToRelative(-1.75f, -0.79f)
                    lineTo(19.46f, 16.0f)
                    curveTo(19.28f, 15.61f, 18.72f, 15.61f, 18.54f, 16.0f)
                    close()
                }
            }.build().also { _autoAwesome = it }
        }

    private var _autoGraph: ImageVector? = null
    val AutoGraph: ImageVector
        get() {
            _autoGraph?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.AutoGraph",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(14.06f, 9.94f)
                    lineTo(13.0f, 9.45f)
                    curveToRelative(-0.39f, -0.18f, -0.39f, -0.73f, 0.0f, -0.91f)
                    lineToRelative(1.06f, -0.49f)
                    lineTo(14.55f, 7.0f)
                    curveToRelative(0.18f, -0.39f, 0.73f, -0.39f, 0.91f, 0.0f)
                    lineToRelative(0.49f, 1.06f)
                    lineTo(17.0f, 8.55f)
                    curveToRelative(0.39f, 0.18f, 0.39f, 0.73f, 0.0f, 0.91f)
                    lineToRelative(-1.06f, 0.49f)
                    lineTo(15.45f, 11.0f)
                    curveToRelative(-0.18f, 0.39f, -0.73f, 0.39f, -0.91f, 0.0f)
                    lineTo(14.06f, 9.94f)
                    close()
                    moveTo(4.45f, 13.0f)
                    lineToRelative(0.49f, -1.06f)
                    lineTo(6.0f, 11.45f)
                    curveToRelative(0.39f, -0.18f, 0.39f, -0.73f, 0.0f, -0.91f)
                    lineToRelative(-1.06f, -0.49f)
                    lineTo(4.45f, 9.0f)
                    curveTo(4.28f, 8.61f, 3.72f, 8.61f, 3.55f, 9.0f)
                    lineToRelative(-0.49f, 1.06f)
                    lineTo(2.0f, 10.55f)
                    curveToRelative(-0.39f, 0.18f, -0.39f, 0.73f, 0.0f, 0.91f)
                    lineToRelative(1.06f, 0.49f)
                    lineTo(3.55f, 13.0f)
                    curveTo(3.72f, 13.39f, 4.28f, 13.39f, 4.45f, 13.0f)
                    close()
                    moveTo(8.96f, 7.99f)
                    lineToRelative(0.63f, -1.4f)
                    lineToRelative(1.4f, -0.63f)
                    curveToRelative(0.39f, -0.18f, 0.39f, -0.73f, 0.0f, -0.91f)
                    lineToRelative(-1.4f, -0.63f)
                    lineToRelative(-0.63f, -1.4f)
                    curveToRelative(-0.18f, -0.39f, -0.73f, -0.39f, -0.91f, 0.0f)
                    lineToRelative(-0.63f, 1.4f)
                    lineToRelative(-1.4f, 0.63f)
                    curveToRelative(-0.39f, 0.18f, -0.39f, 0.73f, 0.0f, 0.91f)
                    lineToRelative(1.4f, 0.63f)
                    lineToRelative(0.63f, 1.4f)
                    curveTo(8.22f, 8.38f, 8.78f, 8.38f, 8.96f, 7.99f)
                    close()
                    moveTo(22.34f, 8.27f)
                    curveToRelative(-0.4f, -0.4f, -1.07f, -0.39f, -1.45f, 0.04f)
                    lineToRelative(-6.39f, 7.18f)
                    lineToRelative(-3.29f, -3.29f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineToRelative(-6.04f, 6.05f)
                    curveToRelative(-0.41f, 0.41f, -0.41f, 1.09f, 0.0f, 1.5f)
                    curveToRelative(0.41f, 0.41f, 1.09f, 0.41f, 1.5f, 0.0f)
                    lineToRelative(5.25f, -5.26f)
                    lineToRelative(3.25f, 3.25f)
                    curveToRelative(0.41f, 0.41f, 1.07f, 0.39f, 1.45f, -0.04f)
                    lineToRelative(7.17f, -8.07f)
                    curveTo(22.73f, 9.24f, 22.71f, 8.64f, 22.34f, 8.27f)
                    close()
                }
            }.build().also { _autoGraph = it }
        }

    private var _backup: ImageVector? = null
    val Backup: ImageVector
        get() {
            _backup?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Backup",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.0f, 11.0f)
                    curveToRelative(0.0f, -3.87f, -3.13f, -7.0f, -7.0f, -7.0f)
                    curveTo(8.78f, 4.0f, 6.07f, 6.18f, 5.26f, 9.15f)
                    curveTo(2.82f, 9.71f, 1.0f, 11.89f, 1.0f, 14.5f)
                    curveTo(1.0f, 17.54f, 3.46f, 20.0f, 6.5f, 20.0f)
                    curveToRelative(1.76f, 0.0f, 10.25f, 0.0f, 12.0f, 0.0f)
                    lineToRelative(0.0f, 0.0f)
                    curveToRelative(2.49f, -0.01f, 4.5f, -2.03f, 4.5f, -4.52f)
                    curveTo(23.0f, 13.15f, 21.25f, 11.26f, 19.0f, 11.0f)
                    close()
                    moveTo(13.0f, 13.0f)
                    verticalLineToRelative(2.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    horizontalLineToRelative(0.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-2.0f)
                    horizontalLineTo(9.21f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, -0.54f, -0.35f, -0.85f)
                    lineToRelative(2.79f, -2.79f)
                    curveToRelative(0.2f, -0.2f, 0.51f, -0.2f, 0.71f, 0.0f)
                    lineToRelative(2.79f, 2.79f)
                    curveToRelative(0.31f, 0.31f, 0.09f, 0.85f, -0.35f, 0.85f)
                    horizontalLineTo(13.0f)
                    close()
                }
            }.build().also { _backup = it }
        }

    private var _balance: ImageVector? = null
    val Balance: ImageVector
        get() {
            _balance?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Balance",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.0f, 19.0f)
                    verticalLineTo(7.83f)
                    curveToRelative(0.85f, -0.3f, 1.53f, -0.98f, 1.83f, -1.83f)
                    horizontalLineTo(18.0f)
                    lineToRelative(-2.78f, 6.49f)
                    curveToRelative(-0.17f, 0.39f, -0.23f, 0.84f, -0.11f, 1.25f)
                    curveToRelative(0.39f, 1.3f, 1.76f, 2.26f, 3.39f, 2.26f)
                    reflectiveCurveToRelative(3.01f, -0.96f, 3.39f, -2.26f)
                    curveToRelative(0.12f, -0.41f, 0.06f, -0.86f, -0.11f, -1.25f)
                    lineTo(19.0f, 6.0f)
                    horizontalLineToRelative(1.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-5.17f)
                    curveTo(14.42f, 2.83f, 13.31f, 2.0f, 12.0f, 2.0f)
                    reflectiveCurveTo(9.58f, 2.83f, 9.17f, 4.0f)
                    lineTo(4.0f, 4.0f)
                    curveTo(3.45f, 4.0f, 3.0f, 4.45f, 3.0f, 5.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(1.0f)
                    lineToRelative(-2.78f, 6.49f)
                    curveToRelative(-0.17f, 0.39f, -0.23f, 0.84f, -0.11f, 1.25f)
                    curveTo(2.49f, 15.04f, 3.87f, 16.0f, 5.5f, 16.0f)
                    reflectiveCurveToRelative(3.01f, -0.96f, 3.39f, -2.26f)
                    curveToRelative(0.12f, -0.41f, 0.06f, -0.86f, -0.11f, -1.25f)
                    lineTo(6.0f, 6.0f)
                    horizontalLineToRelative(3.17f)
                    curveToRelative(0.3f, 0.85f, 0.98f, 1.53f, 1.83f, 1.83f)
                    verticalLineTo(19.0f)
                    moveTo(11.0f, 19.0f)
                    horizontalLineTo(3.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(18.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-8.0f)
                    moveTo(20.37f, 13.0f)
                    horizontalLineToRelative(-3.74f)
                    lineToRelative(1.87f, -4.36f)
                    lineTo(20.37f, 13.0f)
                    close()
                    moveTo(7.37f, 13.0f)
                    horizontalLineTo(3.63f)
                    lineTo(5.5f, 8.64f)
                    lineTo(7.37f, 13.0f)
                    close()
                    moveTo(12.0f, 6.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    curveTo(13.0f, 5.55f, 12.55f, 6.0f, 12.0f, 6.0f)
                    close()
                }
            }.build().also { _balance = it }
        }

    private var _bookmark: ImageVector? = null
    val Bookmark: ImageVector
        get() {
            _bookmark?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Bookmark",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.0f, 3.0f)
                    horizontalLineTo(7.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(16.0f)
                    lineToRelative(7.0f, -3.0f)
                    lineToRelative(7.0f, 3.0f)
                    verticalLineTo(5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                }
            }.build().also { _bookmark = it }
        }

    private var _bookmarkAdd: ImageVector? = null
    val BookmarkAdd: ImageVector
        get() {
            _bookmarkAdd?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.BookmarkAdd",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(21.0f, 6.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    horizontalLineToRelative(-1.0f)
                    verticalLineToRelative(1.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(-1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineTo(7.0f)
                    horizontalLineToRelative(-1.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(1.0f)
                    verticalLineTo(4.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(1.0f)
                    horizontalLineToRelative(1.0f)
                    curveTo(20.55f, 5.0f, 21.0f, 5.45f, 21.0f, 6.0f)
                    close()
                    moveTo(19.0f, 19.48f)
                    curveToRelative(0.0f, 0.72f, -0.73f, 1.2f, -1.39f, 0.92f)
                    lineTo(12.0f, 18.0f)
                    lineToRelative(-5.61f, 2.4f)
                    curveTo(5.73f, 20.69f, 5.0f, 20.2f, 5.0f, 19.48f)
                    verticalLineTo(5.0f)
                    curveToRelative(0.0f, -1.1f, 0.9f, -2.0f, 2.0f, -2.0f)
                    lineToRelative(7.0f, 0.0f)
                    curveToRelative(-0.63f, 0.84f, -1.0f, 1.87f, -1.0f, 3.0f)
                    curveToRelative(0.0f, 2.76f, 2.24f, 5.0f, 5.0f, 5.0f)
                    curveToRelative(0.34f, 0.0f, 0.68f, -0.03f, 1.0f, -0.1f)
                    verticalLineTo(19.48f)
                    close()
                }
            }.build().also { _bookmarkAdd = it }
        }

    private var _bookmarkBorder: ImageVector? = null
    val BookmarkBorder: ImageVector
        get() {
            _bookmarkBorder?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.BookmarkBorder",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.0f, 3.0f)
                    lineTo(7.0f, 3.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(16.0f)
                    lineToRelative(7.0f, -3.0f)
                    lineToRelative(7.0f, 3.0f)
                    lineTo(19.0f, 5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(17.0f, 18.0f)
                    lineToRelative(-5.0f, -2.18f)
                    lineTo(7.0f, 18.0f)
                    lineTo(7.0f, 6.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(8.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(12.0f)
                    close()
                }
            }.build().also { _bookmarkBorder = it }
        }

    private var _calendarMonth: ImageVector? = null
    val CalendarMonth: ImageVector
        get() {
            _calendarMonth?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CalendarMonth",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.0f, 2.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(1.0f)
                    horizontalLineTo(8.0f)
                    verticalLineTo(3.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveTo(6.0f, 2.45f, 6.0f, 3.0f)
                    verticalLineToRelative(1.0f)
                    horizontalLineTo(5.0f)
                    curveTo(3.89f, 4.0f, 3.01f, 4.9f, 3.01f, 6.0f)
                    lineTo(3.0f, 20.0f)
                    curveToRelative(0.0f, 1.1f, 0.89f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineTo(6.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineToRelative(-1.0f)
                    verticalLineTo(3.0f)
                    curveTo(18.0f, 2.45f, 17.55f, 2.0f, 17.0f, 2.0f)
                    close()
                    moveTo(19.0f, 20.0f)
                    horizontalLineTo(5.0f)
                    verticalLineTo(10.0f)
                    horizontalLineToRelative(14.0f)
                    verticalLineTo(20.0f)
                    close()
                    moveTo(11.0f, 13.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveTo(11.0f, 13.55f, 11.0f, 13.0f)
                    close()
                    moveTo(7.0f, 13.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveTo(7.0f, 13.55f, 7.0f, 13.0f)
                    close()
                    moveTo(15.0f, 13.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveTo(15.0f, 13.55f, 15.0f, 13.0f)
                    close()
                    moveTo(11.0f, 17.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveTo(11.0f, 17.55f, 11.0f, 17.0f)
                    close()
                    moveTo(7.0f, 17.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveTo(7.0f, 17.55f, 7.0f, 17.0f)
                    close()
                    moveTo(15.0f, 17.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveTo(15.0f, 17.55f, 15.0f, 17.0f)
                    close()
                }
            }.build().also { _calendarMonth = it }
        }

    private var _cameraAlt: ImageVector? = null
    val CameraAlt: ImageVector
        get() {
            _cameraAlt?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CameraAlt",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 12.0f)
                    moveToRelative(-3.0f, 0.0f)
                    arcToRelative(3.0f, 3.0f, 0.0f, true, true, 6.0f, 0.0f)
                    arcToRelative(3.0f, 3.0f, 0.0f, true, true, -6.0f, 0.0f)
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(20.0f, 4.0f)
                    horizontalLineToRelative(-3.17f)
                    lineToRelative(-1.24f, -1.35f)
                    curveToRelative(-0.37f, -0.41f, -0.91f, -0.65f, -1.47f, -0.65f)
                    lineTo(9.88f, 2.0f)
                    curveToRelative(-0.56f, 0.0f, -1.1f, 0.24f, -1.48f, 0.65f)
                    lineTo(7.17f, 4.0f)
                    lineTo(4.0f, 4.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(12.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(16.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(22.0f, 6.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(12.0f, 17.0f)
                    curveToRelative(-2.76f, 0.0f, -5.0f, -2.24f, -5.0f, -5.0f)
                    reflectiveCurveToRelative(2.24f, -5.0f, 5.0f, -5.0f)
                    reflectiveCurveToRelative(5.0f, 2.24f, 5.0f, 5.0f)
                    reflectiveCurveToRelative(-2.24f, 5.0f, -5.0f, 5.0f)
                    close()
                }
            }.build().also { _cameraAlt = it }
        }

    private var _cancel: ImageVector? = null
    val Cancel: ImageVector
        get() {
            _cancel?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Cancel",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 2.0f)
                    curveTo(6.47f, 2.0f, 2.0f, 6.47f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.47f, 10.0f, 10.0f, 10.0f)
                    reflectiveCurveToRelative(10.0f, -4.47f, 10.0f, -10.0f)
                    reflectiveCurveTo(17.53f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(16.3f, 16.3f)
                    curveToRelative(-0.39f, 0.39f, -1.02f, 0.39f, -1.41f, 0.0f)
                    lineTo(12.0f, 13.41f)
                    lineTo(9.11f, 16.3f)
                    curveToRelative(-0.39f, 0.39f, -1.02f, 0.39f, -1.41f, 0.0f)
                    curveToRelative(-0.39f, -0.39f, -0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(10.59f, 12.0f)
                    lineTo(7.7f, 9.11f)
                    curveToRelative(-0.39f, -0.39f, -0.39f, -1.02f, 0.0f, -1.41f)
                    curveToRelative(0.39f, -0.39f, 1.02f, -0.39f, 1.41f, 0.0f)
                    lineTo(12.0f, 10.59f)
                    lineToRelative(2.89f, -2.89f)
                    curveToRelative(0.39f, -0.39f, 1.02f, -0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, 0.39f, 0.39f, 1.02f, 0.0f, 1.41f)
                    lineTo(13.41f, 12.0f)
                    lineToRelative(2.89f, 2.89f)
                    curveToRelative(0.38f, 0.38f, 0.38f, 1.02f, 0.0f, 1.41f)
                    close()
                }
            }.build().also { _cancel = it }
        }

    private var _checkCircle: ImageVector? = null
    val CheckCircle: ImageVector
        get() {
            _checkCircle?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CheckCircle",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 2.0f)
                    curveTo(6.48f, 2.0f, 2.0f, 6.48f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.48f, 10.0f, 10.0f, 10.0f)
                    reflectiveCurveToRelative(10.0f, -4.48f, 10.0f, -10.0f)
                    reflectiveCurveTo(17.52f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(9.29f, 16.29f)
                    lineTo(5.7f, 12.7f)
                    curveToRelative(-0.39f, -0.39f, -0.39f, -1.02f, 0.0f, -1.41f)
                    curveToRelative(0.39f, -0.39f, 1.02f, -0.39f, 1.41f, 0.0f)
                    lineTo(10.0f, 14.17f)
                    lineToRelative(6.88f, -6.88f)
                    curveToRelative(0.39f, -0.39f, 1.02f, -0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, 0.39f, 0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(-7.59f, 7.59f)
                    curveToRelative(-0.38f, 0.39f, -1.02f, 0.39f, -1.41f, 0.0f)
                    close()
                }
            }.build().also { _checkCircle = it }
        }

    private var _chevronLeft: ImageVector? = null
    val ChevronLeft: ImageVector
        get() {
            _chevronLeft?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ChevronLeft",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(14.71f, 6.71f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineTo(8.71f, 11.3f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(4.59f, 4.59f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(10.83f, 12.0f)
                    lineToRelative(3.88f, -3.88f)
                    curveToRelative(0.39f, -0.39f, 0.38f, -1.03f, 0.0f, -1.41f)
                    close()
                }
            }.build().also { _chevronLeft = it }
        }

    private var _chevronRight: ImageVector? = null
    val ChevronRight: ImageVector
        get() {
            _chevronRight?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ChevronRight",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(9.29f, 6.71f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineTo(13.17f, 12.0f)
                    lineToRelative(-3.88f, 3.88f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineToRelative(4.59f, -4.59f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(10.7f, 6.7f)
                    curveToRelative(-0.38f, -0.38f, -1.02f, -0.38f, -1.41f, 0.01f)
                    close()
                }
            }.build().also { _chevronRight = it }
        }

    private var _close: ImageVector? = null
    val Close: ImageVector
        get() {
            _close?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Close",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(18.3f, 5.71f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineTo(12.0f, 10.59f)
                    lineTo(7.11f, 5.7f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineTo(10.59f, 12.0f)
                    lineTo(5.7f, 16.89f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineTo(12.0f, 13.41f)
                    lineToRelative(4.89f, 4.89f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(13.41f, 12.0f)
                    lineToRelative(4.89f, -4.89f)
                    curveToRelative(0.38f, -0.38f, 0.38f, -1.02f, 0.0f, -1.4f)
                    close()
                }
            }.build().also { _close = it }
        }

    private var _cloudDone: ImageVector? = null
    val CloudDone: ImageVector
        get() {
            _cloudDone?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CloudDone",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.35f, 10.04f)
                    curveTo(18.67f, 6.59f, 15.64f, 4.0f, 12.0f, 4.0f)
                    curveTo(9.11f, 4.0f, 6.6f, 5.64f, 5.35f, 8.04f)
                    curveTo(2.34f, 8.36f, 0.0f, 10.91f, 0.0f, 14.0f)
                    curveToRelative(0.0f, 3.31f, 2.69f, 6.0f, 6.0f, 6.0f)
                    horizontalLineToRelative(13.0f)
                    curveToRelative(2.76f, 0.0f, 5.0f, -2.24f, 5.0f, -5.0f)
                    curveToRelative(0.0f, -2.64f, -2.05f, -4.78f, -4.65f, -4.96f)
                    close()
                    moveTo(10.71f, 16.29f)
                    curveToRelative(-0.39f, 0.39f, -1.02f, 0.39f, -1.41f, 0.0f)
                    lineTo(7.2f, 14.2f)
                    curveToRelative(-0.39f, -0.39f, -0.39f, -1.02f, 0.0f, -1.41f)
                    curveToRelative(0.39f, -0.39f, 1.02f, -0.39f, 1.41f, 0.0f)
                    lineTo(10.0f, 14.18f)
                    lineToRelative(4.48f, -4.48f)
                    curveToRelative(0.39f, -0.39f, 1.02f, -0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, 0.39f, 0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(-5.18f, 5.18f)
                    close()
                }
            }.build().also { _cloudDone = it }
        }

    private var _cloudOff: ImageVector? = null
    val CloudOff: ImageVector
        get() {
            _cloudOff?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CloudOff",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(24.0f, 15.0f)
                    curveToRelative(0.0f, -2.64f, -2.05f, -4.78f, -4.65f, -4.96f)
                    curveTo(18.67f, 6.59f, 15.64f, 4.0f, 12.0f, 4.0f)
                    curveToRelative(-1.33f, 0.0f, -2.57f, 0.36f, -3.65f, 0.97f)
                    lineToRelative(1.49f, 1.49f)
                    curveTo(10.51f, 6.17f, 11.23f, 6.0f, 12.0f, 6.0f)
                    curveToRelative(3.04f, 0.0f, 5.5f, 2.46f, 5.5f, 5.5f)
                    verticalLineToRelative(0.5f)
                    horizontalLineTo(19.0f)
                    curveToRelative(1.66f, 0.0f, 3.0f, 1.34f, 3.0f, 3.0f)
                    curveToRelative(0.0f, 0.99f, -0.48f, 1.85f, -1.21f, 2.4f)
                    lineToRelative(1.41f, 1.41f)
                    curveToRelative(1.09f, -0.92f, 1.8f, -2.27f, 1.8f, -3.81f)
                    close()
                    moveTo(3.71f, 4.56f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(2.06f, 2.06f)
                    horizontalLineToRelative(-0.42f)
                    curveToRelative(-3.28f, 0.35f, -5.76f, 3.34f, -5.29f, 6.79f)
                    curveTo(0.46f, 17.84f, 3.19f, 20.0f, 6.22f, 20.0f)
                    horizontalLineToRelative(11.51f)
                    lineToRelative(1.29f, 1.29f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(5.12f, 4.56f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    close()
                    moveTo(6.0f, 18.0f)
                    curveToRelative(-2.21f, 0.0f, -4.0f, -1.79f, -4.0f, -4.0f)
                    reflectiveCurveToRelative(1.79f, -4.0f, 4.0f, -4.0f)
                    horizontalLineToRelative(1.73f)
                    lineToRelative(8.0f, 8.0f)
                    horizontalLineTo(6.0f)
                    close()
                }
            }.build().also { _cloudOff = it }
        }

    private var _cloudUpload: ImageVector? = null
    val CloudUpload: ImageVector
        get() {
            _cloudUpload?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CloudUpload",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.35f, 10.04f)
                    curveTo(18.67f, 6.59f, 15.64f, 4.0f, 12.0f, 4.0f)
                    curveTo(9.11f, 4.0f, 6.6f, 5.64f, 5.35f, 8.04f)
                    curveTo(2.34f, 8.36f, 0.0f, 10.91f, 0.0f, 14.0f)
                    curveToRelative(0.0f, 3.31f, 2.69f, 6.0f, 6.0f, 6.0f)
                    horizontalLineToRelative(13.0f)
                    curveToRelative(2.76f, 0.0f, 5.0f, -2.24f, 5.0f, -5.0f)
                    curveToRelative(0.0f, -2.64f, -2.05f, -4.78f, -4.65f, -4.96f)
                    close()
                    moveTo(14.0f, 13.0f)
                    verticalLineToRelative(4.0f)
                    horizontalLineToRelative(-4.0f)
                    verticalLineToRelative(-4.0f)
                    horizontalLineTo(7.0f)
                    lineToRelative(4.65f, -4.65f)
                    curveToRelative(0.2f, -0.2f, 0.51f, -0.2f, 0.71f, 0.0f)
                    lineTo(17.0f, 13.0f)
                    horizontalLineToRelative(-3.0f)
                    close()
                }
            }.build().also { _cloudUpload = it }
        }

    private var _collections: ImageVector? = null
    val Collections: ImageVector
        get() {
            _collections?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Collections",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(22.0f, 16.0f)
                    lineTo(22.0f, 4.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    lineTo(8.0f, 2.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(12.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(12.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    close()
                    moveTo(11.4f, 12.53f)
                    lineToRelative(1.63f, 2.18f)
                    lineToRelative(2.58f, -3.22f)
                    curveToRelative(0.2f, -0.25f, 0.58f, -0.25f, 0.78f, 0.0f)
                    lineToRelative(2.96f, 3.7f)
                    curveToRelative(0.26f, 0.33f, 0.03f, 0.81f, -0.39f, 0.81f)
                    lineTo(9.0f, 16.0f)
                    curveToRelative(-0.41f, 0.0f, -0.65f, -0.47f, -0.4f, -0.8f)
                    lineToRelative(2.0f, -2.67f)
                    curveToRelative(0.2f, -0.26f, 0.6f, -0.26f, 0.8f, 0.0f)
                    close()
                    moveTo(2.0f, 7.0f)
                    verticalLineToRelative(13.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(13.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    lineTo(5.0f, 20.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    lineTo(4.0f, 7.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _collections = it }
        }

    private var _compareArrows: ImageVector? = null
    val CompareArrows: ImageVector
        get() {
            _compareArrows?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.CompareArrows",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(9.01f, 14.0f)
                    lineTo(3.0f, 14.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(6.01f)
                    verticalLineToRelative(1.79f)
                    curveToRelative(0.0f, 0.45f, 0.54f, 0.67f, 0.85f, 0.35f)
                    lineToRelative(2.78f, -2.79f)
                    curveToRelative(0.19f, -0.2f, 0.19f, -0.51f, 0.0f, -0.71f)
                    lineToRelative(-2.78f, -2.79f)
                    curveToRelative(-0.31f, -0.32f, -0.85f, -0.09f, -0.85f, 0.35f)
                    lineTo(9.01f, 14.0f)
                    close()
                    moveTo(14.99f, 11.79f)
                    lineTo(14.99f, 10.0f)
                    lineTo(21.0f, 10.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-6.01f)
                    lineTo(14.99f, 6.21f)
                    curveToRelative(0.0f, -0.45f, -0.54f, -0.67f, -0.85f, -0.35f)
                    lineToRelative(-2.78f, 2.79f)
                    curveToRelative(-0.19f, 0.2f, -0.19f, 0.51f, 0.0f, 0.71f)
                    lineToRelative(2.78f, 2.79f)
                    curveToRelative(0.31f, 0.31f, 0.85f, 0.09f, 0.85f, -0.36f)
                    close()
                }
            }.build().also { _compareArrows = it }
        }

    private var _contentCopy: ImageVector? = null
    val ContentCopy: ImageVector
        get() {
            _contentCopy?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ContentCopy",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(15.0f, 20.0f)
                    horizontalLineTo(5.0f)
                    verticalLineTo(7.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(0.0f)
                    curveTo(3.45f, 6.0f, 3.0f, 6.45f, 3.0f, 7.0f)
                    verticalLineToRelative(13.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(10.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(0.0f)
                    curveTo(16.0f, 20.45f, 15.55f, 20.0f, 15.0f, 20.0f)
                    close()
                    moveTo(20.0f, 16.0f)
                    verticalLineTo(4.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineTo(9.0f)
                    curveTo(7.9f, 2.0f, 7.0f, 2.9f, 7.0f, 4.0f)
                    verticalLineToRelative(12.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(9.0f)
                    curveTo(19.1f, 18.0f, 20.0f, 17.1f, 20.0f, 16.0f)
                    close()
                    moveTo(18.0f, 16.0f)
                    horizontalLineTo(9.0f)
                    verticalLineTo(4.0f)
                    horizontalLineToRelative(9.0f)
                    verticalLineTo(16.0f)
                    close()
                }
            }.build().also { _contentCopy = it }
        }

    private var _delete: ImageVector? = null
    val Delete: ImageVector
        get() {
            _delete?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Delete",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(6.0f, 19.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(8.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineTo(9.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineTo(8.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(10.0f)
                    close()
                    moveTo(18.0f, 4.0f)
                    horizontalLineToRelative(-2.5f)
                    lineToRelative(-0.71f, -0.71f)
                    curveToRelative(-0.18f, -0.18f, -0.44f, -0.29f, -0.7f, -0.29f)
                    horizontalLineTo(9.91f)
                    curveToRelative(-0.26f, 0.0f, -0.52f, 0.11f, -0.7f, 0.29f)
                    lineTo(8.5f, 4.0f)
                    horizontalLineTo(6.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(12.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    close()
                }
            }.build().also { _delete = it }
        }

    private var _deleteOutline: ImageVector? = null
    val DeleteOutline: ImageVector
        get() {
            _deleteOutline?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.DeleteOutline",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(6.0f, 19.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(8.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(18.0f, 9.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    lineTo(8.0f, 7.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(10.0f)
                    close()
                    moveTo(9.0f, 9.0f)
                    horizontalLineToRelative(6.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(8.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    lineTo(9.0f, 19.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-8.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    close()
                    moveTo(15.5f, 4.0f)
                    lineToRelative(-0.71f, -0.71f)
                    curveToRelative(-0.18f, -0.18f, -0.44f, -0.29f, -0.7f, -0.29f)
                    lineTo(9.91f, 3.0f)
                    curveToRelative(-0.26f, 0.0f, -0.52f, 0.11f, -0.7f, 0.29f)
                    lineTo(8.5f, 4.0f)
                    lineTo(6.0f, 4.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(12.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-2.5f)
                    close()
                }
            }.build().also { _deleteOutline = it }
        }

    private var _deleteSweep: ImageVector? = null
    val DeleteSweep: ImageVector
        get() {
            _deleteSweep?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.DeleteSweep",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(16.0f, 16.0f)
                    horizontalLineToRelative(2.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    horizontalLineToRelative(-2.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    close()
                    moveTo(16.0f, 8.0f)
                    horizontalLineToRelative(5.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    horizontalLineToRelative(-5.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    close()
                    moveTo(16.0f, 12.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(-0.45f, 1.0f, -1.0f, 1.0f)
                    horizontalLineToRelative(-4.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(0.45f, -1.0f, 1.0f, -1.0f)
                    close()
                    moveTo(3.0f, 18.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(6.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(13.0f, 8.0f)
                    lineTo(3.0f, 8.0f)
                    verticalLineToRelative(10.0f)
                    close()
                    moveTo(13.0f, 5.0f)
                    horizontalLineToRelative(-2.0f)
                    lineToRelative(-0.71f, -0.71f)
                    curveToRelative(-0.18f, -0.18f, -0.44f, -0.29f, -0.7f, -0.29f)
                    lineTo(6.41f, 4.0f)
                    curveToRelative(-0.26f, 0.0f, -0.52f, 0.11f, -0.7f, 0.29f)
                    lineTo(5.0f, 5.0f)
                    lineTo(3.0f, 5.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(10.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    close()
                }
            }.build().also { _deleteSweep = it }
        }

    private var _documentScanner: ImageVector? = null
    val DocumentScanner: ImageVector
        get() {
            _documentScanner?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.DocumentScanner",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(3.0f, 6.0f)
                    curveTo(2.45f, 6.0f, 2.0f, 5.55f, 2.0f, 5.0f)
                    verticalLineTo(2.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    reflectiveCurveTo(6.55f, 3.0f, 6.0f, 3.0f)
                    horizontalLineTo(4.0f)
                    verticalLineToRelative(2.0f)
                    curveTo(4.0f, 5.55f, 3.55f, 6.0f, 3.0f, 6.0f)
                    close()
                    moveTo(17.0f, 2.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(2.0f)
                    verticalLineToRelative(2.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineTo(2.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-3.0f)
                    curveTo(17.45f, 1.0f, 17.0f, 1.45f, 17.0f, 2.0f)
                    close()
                    moveTo(3.0f, 18.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(3.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineTo(4.0f)
                    verticalLineToRelative(-2.0f)
                    curveTo(4.0f, 18.45f, 3.55f, 18.0f, 3.0f, 18.0f)
                    close()
                    moveTo(17.0f, 22.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-3.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(2.0f)
                    horizontalLineToRelative(-2.0f)
                    curveTo(17.45f, 21.0f, 17.0f, 21.45f, 17.0f, 22.0f)
                    close()
                    moveTo(19.0f, 18.0f)
                    curveToRelative(0.0f, 1.1f, -0.9f, 2.0f, -2.0f, 2.0f)
                    horizontalLineTo(7.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, -0.9f, -2.0f, -2.0f)
                    verticalLineTo(6.0f)
                    curveToRelative(0.0f, -1.1f, 0.9f, -2.0f, 2.0f, -2.0f)
                    horizontalLineToRelative(10.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, 0.9f, 2.0f, 2.0f)
                    verticalLineTo(18.0f)
                    close()
                    moveTo(9.0f, 9.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-4.0f)
                    curveTo(9.45f, 8.0f, 9.0f, 8.45f, 9.0f, 9.0f)
                    close()
                    moveTo(9.0f, 12.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-4.0f)
                    curveTo(9.45f, 11.0f, 9.0f, 11.45f, 9.0f, 12.0f)
                    close()
                    moveTo(9.0f, 15.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-4.0f)
                    curveTo(9.45f, 14.0f, 9.0f, 14.45f, 9.0f, 15.0f)
                    close()
                }
            }.build().also { _documentScanner = it }
        }

    private var _donutLarge: ImageVector? = null
    val DonutLarge: ImageVector
        get() {
            _donutLarge?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.DonutLarge",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(14.07f, 5.32f)
                    curveTo(16.26f, 6.0f, 18.0f, 7.74f, 18.68f, 9.93f)
                    curveToRelative(0.19f, 0.63f, 0.76f, 1.07f, 1.41f, 1.07f)
                    horizontalLineToRelative(0.04f)
                    curveToRelative(1.0f, 0.0f, 1.72f, -0.96f, 1.43f, -1.91f)
                    curveToRelative(-0.97f, -3.18f, -3.48f, -5.69f, -6.66f, -6.66f)
                    curveToRelative(-0.94f, -0.29f, -1.9f, 0.43f, -1.9f, 1.43f)
                    verticalLineToRelative(0.04f)
                    curveToRelative(0.0f, 0.66f, 0.44f, 1.23f, 1.07f, 1.42f)
                    close()
                    moveTo(18.68f, 14.07f)
                    curveToRelative(-0.68f, 2.2f, -2.42f, 3.93f, -4.61f, 4.61f)
                    curveToRelative(-0.63f, 0.19f, -1.07f, 0.76f, -1.07f, 1.41f)
                    verticalLineToRelative(0.04f)
                    curveToRelative(0.0f, 1.0f, 0.96f, 1.72f, 1.91f, 1.43f)
                    curveToRelative(3.18f, -0.97f, 5.69f, -3.48f, 6.66f, -6.66f)
                    curveToRelative(0.29f, -0.95f, -0.43f, -1.91f, -1.42f, -1.91f)
                    horizontalLineToRelative(-0.05f)
                    curveToRelative(-0.66f, 0.01f, -1.23f, 0.45f, -1.42f, 1.08f)
                    close()
                    moveTo(11.0f, 20.11f)
                    curveToRelative(0.0f, -0.67f, -0.45f, -1.24f, -1.09f, -1.44f)
                    curveTo(7.07f, 17.78f, 5.0f, 15.13f, 5.0f, 12.0f)
                    reflectiveCurveToRelative(2.07f, -5.78f, 4.91f, -6.67f)
                    curveToRelative(0.64f, -0.2f, 1.09f, -0.77f, 1.09f, -1.44f)
                    verticalLineToRelative(-0.01f)
                    curveToRelative(0.0f, -1.0f, -0.97f, -1.74f, -1.93f, -1.44f)
                    curveTo(4.98f, 3.69f, 2.0f, 7.5f, 2.0f, 12.0f)
                    curveToRelative(0.0f, 4.5f, 2.98f, 8.31f, 7.07f, 9.56f)
                    curveToRelative(0.96f, 0.3f, 1.93f, -0.44f, 1.93f, -1.45f)
                    close()
                }
            }.build().also { _donutLarge = it }
        }

    private var _download: ImageVector? = null
    val Download: ImageVector
        get() {
            _download?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Download",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(16.59f, 9.0f)
                    horizontalLineTo(15.0f)
                    verticalLineTo(4.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-4.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(5.0f)
                    horizontalLineTo(7.41f)
                    curveToRelative(-0.89f, 0.0f, -1.34f, 1.08f, -0.71f, 1.71f)
                    lineToRelative(4.59f, 4.59f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineToRelative(4.59f, -4.59f)
                    curveToRelative(0.63f, -0.63f, 0.19f, -1.71f, -0.7f, -1.71f)
                    close()
                    moveTo(5.0f, 19.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(12.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineTo(6.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _download = it }
        }

    private var _edit: ImageVector? = null
    val Edit: ImageVector
        get() {
            _edit?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Edit",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(3.0f, 17.46f)
                    verticalLineToRelative(3.04f)
                    curveToRelative(0.0f, 0.28f, 0.22f, 0.5f, 0.5f, 0.5f)
                    horizontalLineToRelative(3.04f)
                    curveToRelative(0.13f, 0.0f, 0.26f, -0.05f, 0.35f, -0.15f)
                    lineTo(17.81f, 9.94f)
                    lineToRelative(-3.75f, -3.75f)
                    lineTo(3.15f, 17.1f)
                    curveToRelative(-0.1f, 0.1f, -0.15f, 0.22f, -0.15f, 0.36f)
                    close()
                    moveTo(20.71f, 7.04f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineToRelative(-2.34f, -2.34f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineToRelative(-1.83f, 1.83f)
                    lineToRelative(3.75f, 3.75f)
                    lineToRelative(1.83f, -1.83f)
                    close()
                }
            }.build().also { _edit = it }
        }

    private var _errorOutline: ImageVector? = null
    val ErrorOutline: ImageVector
        get() {
            _errorOutline?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ErrorOutline",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 7.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(-1.0f, -0.45f, -1.0f, -1.0f)
                    lineTo(11.0f, 8.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    close()
                    moveTo(11.99f, 2.0f)
                    curveTo(6.47f, 2.0f, 2.0f, 6.48f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.47f, 10.0f, 9.99f, 10.0f)
                    curveTo(17.52f, 22.0f, 22.0f, 17.52f, 22.0f, 12.0f)
                    reflectiveCurveTo(17.52f, 2.0f, 11.99f, 2.0f)
                    close()
                    moveTo(12.0f, 20.0f)
                    curveToRelative(-4.42f, 0.0f, -8.0f, -3.58f, -8.0f, -8.0f)
                    reflectiveCurveToRelative(3.58f, -8.0f, 8.0f, -8.0f)
                    reflectiveCurveToRelative(8.0f, 3.58f, 8.0f, 8.0f)
                    reflectiveCurveToRelative(-3.58f, 8.0f, -8.0f, 8.0f)
                    close()
                    moveTo(13.0f, 17.0f)
                    horizontalLineToRelative(-2.0f)
                    verticalLineToRelative(-2.0f)
                    horizontalLineToRelative(2.0f)
                    verticalLineToRelative(2.0f)
                    close()
                }
            }.build().also { _errorOutline = it }
        }

    private var _eventRepeat: ImageVector? = null
    val EventRepeat: ImageVector
        get() {
            _eventRepeat?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.EventRepeat",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(21.0f, 12.0f)
                    verticalLineTo(6.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineToRelative(-1.0f)
                    verticalLineTo(3.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(1.0f)
                    horizontalLineTo(8.0f)
                    verticalLineTo(3.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveTo(6.0f, 2.45f, 6.0f, 3.0f)
                    verticalLineToRelative(1.0f)
                    horizontalLineTo(5.0f)
                    curveTo(3.9f, 4.0f, 3.0f, 4.9f, 3.0f, 6.0f)
                    verticalLineToRelative(14.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(7.0f)
                    verticalLineToRelative(-2.0f)
                    horizontalLineTo(5.0f)
                    verticalLineTo(10.0f)
                    horizontalLineToRelative(14.0f)
                    verticalLineToRelative(2.0f)
                    horizontalLineTo(21.0f)
                    close()
                    moveTo(15.13f, 20.0f)
                    curveToRelative(-0.55f, 0.0f, -0.91f, 0.56f, -0.68f, 1.06f)
                    curveTo(15.23f, 22.79f, 16.97f, 24.0f, 19.0f, 24.0f)
                    curveToRelative(2.76f, 0.0f, 5.0f, -2.24f, 5.0f, -5.0f)
                    reflectiveCurveToRelative(-2.24f, -5.0f, -5.0f, -5.0f)
                    curveToRelative(-1.36f, 0.0f, -2.6f, 0.55f, -3.5f, 1.43f)
                    lineToRelative(0.0f, -0.68f)
                    curveToRelative(0.0f, -0.41f, -0.34f, -0.75f, -0.75f, -0.75f)
                    horizontalLineToRelative(0.0f)
                    curveTo(14.34f, 14.0f, 14.0f, 14.34f, 14.0f, 14.75f)
                    verticalLineTo(17.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(2.25f)
                    curveToRelative(0.41f, 0.0f, 0.75f, -0.34f, 0.75f, -0.75f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, -0.41f, -0.34f, -0.75f, -0.75f, -0.75f)
                    lineToRelative(-0.7f, 0.0f)
                    curveToRelative(0.63f, -0.62f, 1.5f, -1.0f, 2.45f, -1.0f)
                    curveToRelative(1.93f, 0.0f, 3.5f, 1.57f, 3.5f, 3.5f)
                    reflectiveCurveToRelative(-1.57f, 3.5f, -3.5f, 3.5f)
                    curveToRelative(-1.42f, 0.0f, -2.64f, -0.85f, -3.19f, -2.06f)
                    curveTo(15.69f, 20.17f, 15.42f, 20.0f, 15.13f, 20.0f)
                    close()
                }
            }.build().also { _eventRepeat = it }
        }

    private var _expandLess: ImageVector? = null
    val ExpandLess: ImageVector
        get() {
            _expandLess?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ExpandLess",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(11.29f, 8.71f)
                    lineTo(6.7f, 13.3f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineTo(12.0f, 10.83f)
                    lineToRelative(3.88f, 3.88f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(12.7f, 8.71f)
                    curveToRelative(-0.38f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    close()
                }
            }.build().also { _expandLess = it }
        }

    private var _expandMore: ImageVector? = null
    val ExpandMore: ImageVector
        get() {
            _expandMore?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.ExpandMore",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(15.88f, 9.29f)
                    lineTo(12.0f, 13.17f)
                    lineTo(8.12f, 9.29f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(4.59f, 4.59f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineToRelative(4.59f, -4.59f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    curveToRelative(-0.39f, -0.38f, -1.03f, -0.39f, -1.42f, 0.0f)
                    close()
                }
            }.build().also { _expandMore = it }
        }

    private var _explore: ImageVector? = null
    val Explore: ImageVector
        get() {
            _explore?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Explore",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 10.9f)
                    curveToRelative(-0.61f, 0.0f, -1.1f, 0.49f, -1.1f, 1.1f)
                    reflectiveCurveToRelative(0.49f, 1.1f, 1.1f, 1.1f)
                    curveToRelative(0.61f, 0.0f, 1.1f, -0.49f, 1.1f, -1.1f)
                    reflectiveCurveToRelative(-0.49f, -1.1f, -1.1f, -1.1f)
                    close()
                    moveTo(12.0f, 2.0f)
                    curveTo(6.48f, 2.0f, 2.0f, 6.48f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.48f, 10.0f, 10.0f, 10.0f)
                    reflectiveCurveToRelative(10.0f, -4.48f, 10.0f, -10.0f)
                    reflectiveCurveTo(17.52f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(14.19f, 14.19f)
                    lineTo(6.0f, 18.0f)
                    lineToRelative(3.81f, -8.19f)
                    lineTo(18.0f, 6.0f)
                    lineToRelative(-3.81f, 8.19f)
                    close()
                }
            }.build().also { _explore = it }
        }

    private var _fingerprint: ImageVector? = null
    val Fingerprint: ImageVector
        get() {
            _fingerprint?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Fingerprint",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.81f, 4.47f)
                    curveToRelative(-0.08f, 0.0f, -0.16f, -0.02f, -0.23f, -0.06f)
                    curveTo(15.66f, 3.42f, 14.0f, 3.0f, 12.01f, 3.0f)
                    curveToRelative(-1.98f, 0.0f, -3.86f, 0.47f, -5.57f, 1.41f)
                    curveToRelative(-0.24f, 0.13f, -0.54f, 0.04f, -0.68f, -0.2f)
                    curveToRelative(-0.13f, -0.24f, -0.04f, -0.55f, 0.2f, -0.68f)
                    curveTo(7.82f, 2.52f, 9.86f, 2.0f, 12.01f, 2.0f)
                    curveToRelative(2.13f, 0.0f, 3.99f, 0.47f, 6.03f, 1.52f)
                    curveToRelative(0.25f, 0.13f, 0.34f, 0.43f, 0.21f, 0.67f)
                    curveToRelative(-0.09f, 0.18f, -0.26f, 0.28f, -0.44f, 0.28f)
                    close()
                    moveTo(3.5f, 9.72f)
                    curveToRelative(-0.1f, 0.0f, -0.2f, -0.03f, -0.29f, -0.09f)
                    curveToRelative(-0.23f, -0.16f, -0.28f, -0.47f, -0.12f, -0.7f)
                    curveToRelative(0.99f, -1.4f, 2.25f, -2.5f, 3.75f, -3.27f)
                    curveTo(9.98f, 4.04f, 14.0f, 4.03f, 17.15f, 5.65f)
                    curveToRelative(1.5f, 0.77f, 2.76f, 1.86f, 3.75f, 3.25f)
                    curveToRelative(0.16f, 0.22f, 0.11f, 0.54f, -0.12f, 0.7f)
                    curveToRelative(-0.23f, 0.16f, -0.54f, 0.11f, -0.7f, -0.12f)
                    curveToRelative(-0.9f, -1.26f, -2.04f, -2.25f, -3.39f, -2.94f)
                    curveToRelative(-2.87f, -1.47f, -6.54f, -1.47f, -9.4f, 0.01f)
                    curveToRelative(-1.36f, 0.7f, -2.5f, 1.7f, -3.4f, 2.96f)
                    curveToRelative(-0.08f, 0.14f, -0.23f, 0.21f, -0.39f, 0.21f)
                    close()
                    moveTo(9.75f, 21.79f)
                    curveToRelative(-0.13f, 0.0f, -0.26f, -0.05f, -0.35f, -0.15f)
                    curveToRelative(-0.87f, -0.87f, -1.34f, -1.43f, -2.01f, -2.64f)
                    curveToRelative(-0.69f, -1.23f, -1.05f, -2.73f, -1.05f, -4.34f)
                    curveToRelative(0.0f, -2.97f, 2.54f, -5.39f, 5.66f, -5.39f)
                    reflectiveCurveToRelative(5.66f, 2.42f, 5.66f, 5.39f)
                    curveToRelative(0.0f, 0.28f, -0.22f, 0.5f, -0.5f, 0.5f)
                    reflectiveCurveToRelative(-0.5f, -0.22f, -0.5f, -0.5f)
                    curveToRelative(0.0f, -2.42f, -2.09f, -4.39f, -4.66f, -4.39f)
                    reflectiveCurveToRelative(-4.66f, 1.97f, -4.66f, 4.39f)
                    curveToRelative(0.0f, 1.44f, 0.32f, 2.77f, 0.93f, 3.85f)
                    curveToRelative(0.64f, 1.15f, 1.08f, 1.64f, 1.85f, 2.42f)
                    curveToRelative(0.19f, 0.2f, 0.19f, 0.51f, 0.0f, 0.71f)
                    curveToRelative(-0.11f, 0.1f, -0.24f, 0.15f, -0.37f, 0.15f)
                    close()
                    moveTo(16.92f, 19.94f)
                    curveToRelative(-1.19f, 0.0f, -2.24f, -0.3f, -3.1f, -0.89f)
                    curveToRelative(-1.49f, -1.01f, -2.38f, -2.65f, -2.38f, -4.39f)
                    curveToRelative(0.0f, -0.28f, 0.22f, -0.5f, 0.5f, -0.5f)
                    reflectiveCurveToRelative(0.5f, 0.22f, 0.5f, 0.5f)
                    curveToRelative(0.0f, 1.41f, 0.72f, 2.74f, 1.94f, 3.56f)
                    curveToRelative(0.71f, 0.48f, 1.54f, 0.71f, 2.54f, 0.71f)
                    curveToRelative(0.24f, 0.0f, 0.64f, -0.03f, 1.04f, -0.1f)
                    curveToRelative(0.27f, -0.05f, 0.53f, 0.13f, 0.58f, 0.41f)
                    curveToRelative(0.05f, 0.27f, -0.13f, 0.53f, -0.41f, 0.58f)
                    curveToRelative(-0.57f, 0.11f, -1.07f, 0.12f, -1.21f, 0.12f)
                    close()
                    moveTo(14.91f, 22.0f)
                    curveToRelative(-0.04f, 0.0f, -0.09f, -0.01f, -0.13f, -0.02f)
                    curveToRelative(-1.59f, -0.44f, -2.63f, -1.03f, -3.72f, -2.1f)
                    curveToRelative(-1.4f, -1.39f, -2.17f, -3.24f, -2.17f, -5.22f)
                    curveToRelative(0.0f, -1.62f, 1.38f, -2.94f, 3.08f, -2.94f)
                    reflectiveCurveToRelative(3.08f, 1.32f, 3.08f, 2.94f)
                    curveToRelative(0.0f, 1.07f, 0.93f, 1.94f, 2.08f, 1.94f)
                    reflectiveCurveToRelative(2.08f, -0.87f, 2.08f, -1.94f)
                    curveToRelative(0.0f, -3.77f, -3.25f, -6.83f, -7.25f, -6.83f)
                    curveToRelative(-2.84f, 0.0f, -5.44f, 1.58f, -6.61f, 4.03f)
                    curveToRelative(-0.39f, 0.81f, -0.59f, 1.76f, -0.59f, 2.8f)
                    curveToRelative(0.0f, 0.78f, 0.07f, 2.01f, 0.67f, 3.61f)
                    curveToRelative(0.1f, 0.26f, -0.03f, 0.55f, -0.29f, 0.64f)
                    curveToRelative(-0.26f, 0.1f, -0.55f, -0.04f, -0.64f, -0.29f)
                    curveToRelative(-0.49f, -1.31f, -0.73f, -2.61f, -0.73f, -3.96f)
                    curveToRelative(0.0f, -1.2f, 0.23f, -2.29f, 0.68f, -3.24f)
                    curveToRelative(1.33f, -2.79f, 4.28f, -4.6f, 7.51f, -4.6f)
                    curveToRelative(4.55f, 0.0f, 8.25f, 3.51f, 8.25f, 7.83f)
                    curveToRelative(0.0f, 1.62f, -1.38f, 2.94f, -3.08f, 2.94f)
                    reflectiveCurveToRelative(-3.08f, -1.32f, -3.08f, -2.94f)
                    curveToRelative(0.0f, -1.07f, -0.93f, -1.94f, -2.08f, -1.94f)
                    reflectiveCurveToRelative(-2.08f, 0.87f, -2.08f, 1.94f)
                    curveToRelative(0.0f, 1.71f, 0.66f, 3.31f, 1.87f, 4.51f)
                    curveToRelative(0.95f, 0.94f, 1.86f, 1.46f, 3.27f, 1.85f)
                    curveToRelative(0.27f, 0.07f, 0.42f, 0.35f, 0.35f, 0.61f)
                    curveToRelative(-0.05f, 0.23f, -0.26f, 0.38f, -0.47f, 0.38f)
                    close()
                }
            }.build().also { _fingerprint = it }
        }

    private var _folderOpen: ImageVector? = null
    val FolderOpen: ImageVector
        get() {
            _folderOpen?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.FolderOpen",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(20.0f, 6.0f)
                    horizontalLineToRelative(-8.0f)
                    lineToRelative(-1.41f, -1.41f)
                    curveTo(10.21f, 4.21f, 9.7f, 4.0f, 9.17f, 4.0f)
                    lineTo(4.0f, 4.0f)
                    curveToRelative(-1.1f, 0.0f, -1.99f, 0.9f, -1.99f, 2.0f)
                    lineTo(2.0f, 18.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(16.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(22.0f, 8.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(19.0f, 18.0f)
                    lineTo(5.0f, 18.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    lineTo(4.0f, 9.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(8.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _folderOpen = it }
        }

    private var _gridView: ImageVector? = null
    val GridView: ImageVector
        get() {
            _gridView?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.GridView",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(5.0f, 11.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineTo(5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineTo(5.0f)
                    curveTo(3.9f, 3.0f, 3.0f, 3.9f, 3.0f, 5.0f)
                    verticalLineToRelative(4.0f)
                    curveTo(3.0f, 10.1f, 3.9f, 11.0f, 5.0f, 11.0f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(5.0f, 21.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineTo(5.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(4.0f)
                    curveTo(3.0f, 20.1f, 3.9f, 21.0f, 5.0f, 21.0f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.0f, 5.0f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineTo(5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineToRelative(-4.0f)
                    curveTo(13.9f, 3.0f, 13.0f, 3.9f, 13.0f, 5.0f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(15.0f, 21.0f)
                    horizontalLineToRelative(4.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    horizontalLineToRelative(-4.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(4.0f)
                    curveTo(13.0f, 20.1f, 13.9f, 21.0f, 15.0f, 21.0f)
                    close()
                }
            }.build().also { _gridView = it }
        }

    private var _healthAndSafety: ImageVector? = null
    val HealthAndSafety: ImageVector
        get() {
            _healthAndSafety?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.HealthAndSafety",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(10.5f, 13.0f)
                    horizontalLineToRelative(-1.0f)
                    curveTo(8.67f, 13.0f, 8.0f, 12.33f, 8.0f, 11.5f)
                    verticalLineToRelative(0.0f)
                    curveTo(8.0f, 10.67f, 8.67f, 10.0f, 9.5f, 10.0f)
                    horizontalLineToRelative(1.0f)
                    verticalLineTo(9.0f)
                    curveToRelative(0.0f, -0.83f, 0.67f, -1.5f, 1.5f, -1.5f)
                    horizontalLineToRelative(0.0f)
                    curveToRelative(0.83f, 0.0f, 1.5f, 0.67f, 1.5f, 1.5f)
                    verticalLineToRelative(1.0f)
                    horizontalLineToRelative(1.0f)
                    curveToRelative(0.83f, 0.0f, 1.5f, 0.67f, 1.5f, 1.5f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, 0.83f, -0.67f, 1.5f, -1.5f, 1.5f)
                    horizontalLineToRelative(-1.0f)
                    verticalLineToRelative(1.0f)
                    curveToRelative(0.0f, 0.83f, -0.67f, 1.5f, -1.5f, 1.5f)
                    horizontalLineToRelative(0.0f)
                    curveToRelative(-0.83f, 0.0f, -1.5f, -0.67f, -1.5f, -1.5f)
                    verticalLineTo(13.0f)
                    close()
                    moveTo(11.3f, 2.26f)
                    lineToRelative(-6.0f, 2.25f)
                    curveTo(4.52f, 4.81f, 4.0f, 5.55f, 4.0f, 6.39f)
                    verticalLineToRelative(4.7f)
                    curveToRelative(0.0f, 5.05f, 3.41f, 9.76f, 8.0f, 10.91f)
                    curveToRelative(4.59f, -1.15f, 8.0f, -5.86f, 8.0f, -10.91f)
                    verticalLineToRelative(-4.7f)
                    curveToRelative(0.0f, -0.83f, -0.52f, -1.58f, -1.3f, -1.87f)
                    lineToRelative(-6.0f, -2.25f)
                    curveTo(12.25f, 2.09f, 11.75f, 2.09f, 11.3f, 2.26f)
                    close()
                }
            }.build().also { _healthAndSafety = it }
        }

    private var _history: ImageVector? = null
    val History: ImageVector
        get() {
            _history?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.History",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.26f, 3.0f)
                    curveTo(8.17f, 2.86f, 4.0f, 6.95f, 4.0f, 12.0f)
                    lineTo(2.21f, 12.0f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, 0.54f, -0.35f, 0.85f)
                    lineToRelative(2.79f, 2.8f)
                    curveToRelative(0.2f, 0.2f, 0.51f, 0.2f, 0.71f, 0.0f)
                    lineToRelative(2.79f, -2.8f)
                    curveToRelative(0.31f, -0.31f, 0.09f, -0.85f, -0.36f, -0.85f)
                    lineTo(6.0f, 12.0f)
                    curveToRelative(0.0f, -3.9f, 3.18f, -7.05f, 7.1f, -7.0f)
                    curveToRelative(3.72f, 0.05f, 6.85f, 3.18f, 6.9f, 6.9f)
                    curveToRelative(0.05f, 3.91f, -3.1f, 7.1f, -7.0f, 7.1f)
                    curveToRelative(-1.61f, 0.0f, -3.1f, -0.55f, -4.28f, -1.48f)
                    curveToRelative(-0.4f, -0.31f, -0.96f, -0.28f, -1.32f, 0.08f)
                    curveToRelative(-0.42f, 0.42f, -0.39f, 1.13f, 0.08f, 1.49f)
                    curveTo(9.0f, 20.29f, 10.91f, 21.0f, 13.0f, 21.0f)
                    curveToRelative(5.05f, 0.0f, 9.14f, -4.17f, 9.0f, -9.26f)
                    curveToRelative(-0.13f, -4.69f, -4.05f, -8.61f, -8.74f, -8.74f)
                    close()
                    moveTo(12.75f, 8.0f)
                    curveToRelative(-0.41f, 0.0f, -0.75f, 0.34f, -0.75f, 0.75f)
                    verticalLineToRelative(3.68f)
                    curveToRelative(0.0f, 0.35f, 0.19f, 0.68f, 0.49f, 0.86f)
                    lineToRelative(3.12f, 1.85f)
                    curveToRelative(0.36f, 0.21f, 0.82f, 0.09f, 1.03f, -0.26f)
                    curveToRelative(0.21f, -0.36f, 0.09f, -0.82f, -0.26f, -1.03f)
                    lineToRelative(-2.88f, -1.71f)
                    verticalLineToRelative(-3.4f)
                    curveToRelative(0.0f, -0.4f, -0.34f, -0.74f, -0.75f, -0.74f)
                    close()
                }
            }.build().also { _history = it }
        }

    private var _info: ImageVector? = null
    val Info: ImageVector
        get() {
            _info?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Info",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 2.0f)
                    curveTo(6.48f, 2.0f, 2.0f, 6.48f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.48f, 10.0f, 10.0f, 10.0f)
                    reflectiveCurveToRelative(10.0f, -4.48f, 10.0f, -10.0f)
                    reflectiveCurveTo(17.52f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(12.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                    moveTo(13.0f, 9.0f)
                    horizontalLineToRelative(-2.0f)
                    lineTo(11.0f, 7.0f)
                    horizontalLineToRelative(2.0f)
                    verticalLineToRelative(2.0f)
                    close()
                }
            }.build().also { _info = it }
        }

    private var _key: ImageVector? = null
    val Key: ImageVector
        get() {
            _key?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Key",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(20.59f, 10.0f)
                    horizontalLineToRelative(-7.94f)
                    curveTo(11.7f, 7.31f, 8.89f, 5.5f, 5.77f, 6.12f)
                    curveToRelative(-2.29f, 0.46f, -4.15f, 2.3f, -4.63f, 4.58f)
                    curveTo(0.32f, 14.58f, 3.26f, 18.0f, 7.0f, 18.0f)
                    curveToRelative(2.61f, 0.0f, 4.83f, -1.67f, 5.65f, -4.0f)
                    horizontalLineTo(13.0f)
                    lineToRelative(1.29f, 1.29f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineTo(17.0f, 14.0f)
                    lineToRelative(1.29f, 1.29f)
                    curveToRelative(0.39f, 0.39f, 1.03f, 0.39f, 1.42f, 0.0f)
                    lineToRelative(2.59f, -2.61f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.03f, -0.01f, -1.42f)
                    lineToRelative(-0.99f, -0.97f)
                    curveTo(21.1f, 10.1f, 20.85f, 10.0f, 20.59f, 10.0f)
                    close()
                    moveTo(7.0f, 15.0f)
                    curveToRelative(-1.65f, 0.0f, -3.0f, -1.35f, -3.0f, -3.0f)
                    curveToRelative(0.0f, -1.65f, 1.35f, -3.0f, 3.0f, -3.0f)
                    reflectiveCurveToRelative(3.0f, 1.35f, 3.0f, 3.0f)
                    curveTo(10.0f, 13.65f, 8.65f, 15.0f, 7.0f, 15.0f)
                    close()
                }
            }.build().also { _key = it }
        }

    private var _localFireDepartment: ImageVector? = null
    val LocalFireDepartment: ImageVector
        get() {
            _localFireDepartment?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.LocalFireDepartment",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 12.9f)
                    lineToRelative(-2.03f, 2.0f)
                    curveToRelative(-0.46f, 0.46f, -0.82f, 1.03f, -0.93f, 1.67f)
                    curveTo(8.74f, 18.41f, 10.18f, 20.0f, 12.0f, 20.0f)
                    reflectiveCurveToRelative(3.26f, -1.59f, 2.96f, -3.42f)
                    curveToRelative(-0.11f, -0.64f, -0.46f, -1.22f, -0.93f, -1.67f)
                    lineTo(12.0f, 12.9f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(15.56f, 6.55f)
                    lineTo(15.56f, 6.55f)
                    curveTo(14.38f, 8.02f, 12.0f, 7.19f, 12.0f, 5.3f)
                    verticalLineTo(3.77f)
                    curveToRelative(0.0f, -0.8f, -0.89f, -1.28f, -1.55f, -0.84f)
                    curveTo(8.12f, 4.49f, 4.0f, 7.97f, 4.0f, 13.0f)
                    curveToRelative(0.0f, 2.92f, 1.56f, 5.47f, 3.89f, 6.86f)
                    curveToRelative(-0.71f, -1.02f, -1.06f, -2.31f, -0.81f, -3.68f)
                    curveToRelative(0.19f, -1.04f, 0.75f, -1.98f, 1.51f, -2.72f)
                    lineToRelative(2.71f, -2.67f)
                    curveToRelative(0.39f, -0.38f, 1.01f, -0.38f, 1.4f, 0.0f)
                    lineToRelative(2.73f, 2.69f)
                    curveToRelative(0.74f, 0.73f, 1.3f, 1.65f, 1.48f, 2.68f)
                    curveToRelative(0.25f, 1.36f, -0.07f, 2.64f, -0.77f, 3.66f)
                    curveToRelative(1.89f, -1.15f, 3.29f, -3.06f, 3.71f, -5.3f)
                    curveToRelative(0.61f, -3.27f, -0.81f, -6.37f, -3.22f, -8.1f)
                    curveTo(16.3f, 6.17f, 15.83f, 6.22f, 15.56f, 6.55f)
                    close()
                }
            }.build().also { _localFireDepartment = it }
        }

    private var _lock: ImageVector? = null
    val Lock: ImageVector
        get() {
            _lock?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Lock",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(18.0f, 8.0f)
                    horizontalLineToRelative(-1.0f)
                    lineTo(17.0f, 6.0f)
                    curveToRelative(0.0f, -2.76f, -2.24f, -5.0f, -5.0f, -5.0f)
                    reflectiveCurveTo(7.0f, 3.24f, 7.0f, 6.0f)
                    verticalLineToRelative(2.0f)
                    lineTo(6.0f, 8.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(10.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(12.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(20.0f, 10.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(12.0f, 17.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, -0.9f, -2.0f, -2.0f)
                    reflectiveCurveToRelative(0.9f, -2.0f, 2.0f, -2.0f)
                    reflectiveCurveToRelative(2.0f, 0.9f, 2.0f, 2.0f)
                    reflectiveCurveToRelative(-0.9f, 2.0f, -2.0f, 2.0f)
                    close()
                    moveTo(9.0f, 8.0f)
                    lineTo(9.0f, 6.0f)
                    curveToRelative(0.0f, -1.66f, 1.34f, -3.0f, 3.0f, -3.0f)
                    reflectiveCurveToRelative(3.0f, 1.34f, 3.0f, 3.0f)
                    verticalLineToRelative(2.0f)
                    lineTo(9.0f, 8.0f)
                    close()
                }
            }.build().also { _lock = it }
        }

    private var _lockOpen: ImageVector? = null
    val LockOpen: ImageVector
        get() {
            _lockOpen?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.LockOpen",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 13.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    reflectiveCurveToRelative(0.9f, 2.0f, 2.0f, 2.0f)
                    reflectiveCurveToRelative(2.0f, -0.9f, 2.0f, -2.0f)
                    reflectiveCurveToRelative(-0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(18.0f, 8.0f)
                    horizontalLineToRelative(-1.0f)
                    lineTo(17.0f, 6.0f)
                    curveToRelative(0.0f, -2.76f, -2.24f, -5.0f, -5.0f, -5.0f)
                    curveToRelative(-2.28f, 0.0f, -4.27f, 1.54f, -4.84f, 3.75f)
                    curveToRelative(-0.14f, 0.54f, 0.18f, 1.08f, 0.72f, 1.22f)
                    curveToRelative(0.53f, 0.14f, 1.08f, -0.18f, 1.22f, -0.72f)
                    curveTo(9.44f, 3.93f, 10.63f, 3.0f, 12.0f, 3.0f)
                    curveToRelative(1.65f, 0.0f, 3.0f, 1.35f, 3.0f, 3.0f)
                    verticalLineToRelative(2.0f)
                    lineTo(6.0f, 8.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(10.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(12.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(20.0f, 10.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(18.0f, 19.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    lineTo(7.0f, 20.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-8.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(10.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(8.0f)
                    close()
                }
            }.build().also { _lockOpen = it }
        }

    private var _menuBook: ImageVector? = null
    val MenuBook: ImageVector
        get() {
            _menuBook?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.MenuBook",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.5f, 4.5f)
                    curveToRelative(-1.95f, 0.0f, -4.05f, 0.4f, -5.5f, 1.5f)
                    curveToRelative(-1.45f, -1.1f, -3.55f, -1.5f, -5.5f, -1.5f)
                    curveToRelative(-1.45f, 0.0f, -2.99f, 0.22f, -4.28f, 0.79f)
                    curveTo(1.49f, 5.62f, 1.0f, 6.33f, 1.0f, 7.14f)
                    lineToRelative(0.0f, 11.28f)
                    curveToRelative(0.0f, 1.3f, 1.22f, 2.26f, 2.48f, 1.94f)
                    curveTo(4.46f, 20.11f, 5.5f, 20.0f, 6.5f, 20.0f)
                    curveToRelative(1.56f, 0.0f, 3.22f, 0.26f, 4.56f, 0.92f)
                    curveToRelative(0.6f, 0.3f, 1.28f, 0.3f, 1.87f, 0.0f)
                    curveToRelative(1.34f, -0.67f, 3.0f, -0.92f, 4.56f, -0.92f)
                    curveToRelative(1.0f, 0.0f, 2.04f, 0.11f, 3.02f, 0.36f)
                    curveToRelative(1.26f, 0.33f, 2.48f, -0.63f, 2.48f, -1.94f)
                    lineToRelative(0.0f, -11.28f)
                    curveToRelative(0.0f, -0.81f, -0.49f, -1.52f, -1.22f, -1.85f)
                    curveTo(20.49f, 4.72f, 18.95f, 4.5f, 17.5f, 4.5f)
                    close()
                    moveTo(21.0f, 17.23f)
                    curveToRelative(0.0f, 0.63f, -0.58f, 1.09f, -1.2f, 0.98f)
                    curveToRelative(-0.75f, -0.14f, -1.53f, -0.2f, -2.3f, -0.2f)
                    curveToRelative(-1.7f, 0.0f, -4.15f, 0.65f, -5.5f, 1.5f)
                    verticalLineTo(8.0f)
                    curveToRelative(1.35f, -0.85f, 3.8f, -1.5f, 5.5f, -1.5f)
                    curveToRelative(0.92f, 0.0f, 1.83f, 0.09f, 2.7f, 0.28f)
                    curveToRelative(0.46f, 0.1f, 0.8f, 0.51f, 0.8f, 0.98f)
                    verticalLineTo(17.23f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.98f, 11.01f)
                    curveToRelative(-0.32f, 0.0f, -0.61f, -0.2f, -0.71f, -0.52f)
                    curveToRelative(-0.13f, -0.39f, 0.09f, -0.82f, 0.48f, -0.94f)
                    curveToRelative(1.54f, -0.5f, 3.53f, -0.66f, 5.36f, -0.45f)
                    curveToRelative(0.41f, 0.05f, 0.71f, 0.42f, 0.66f, 0.83f)
                    curveToRelative(-0.05f, 0.41f, -0.42f, 0.71f, -0.83f, 0.66f)
                    curveToRelative(-1.62f, -0.19f, -3.39f, -0.04f, -4.73f, 0.39f)
                    curveTo(14.13f, 10.99f, 14.05f, 11.01f, 13.98f, 11.01f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.98f, 13.67f)
                    curveToRelative(-0.32f, 0.0f, -0.61f, -0.2f, -0.71f, -0.52f)
                    curveToRelative(-0.13f, -0.39f, 0.09f, -0.82f, 0.48f, -0.94f)
                    curveToRelative(1.53f, -0.5f, 3.53f, -0.66f, 5.36f, -0.45f)
                    curveToRelative(0.41f, 0.05f, 0.71f, 0.42f, 0.66f, 0.83f)
                    curveToRelative(-0.05f, 0.41f, -0.42f, 0.71f, -0.83f, 0.66f)
                    curveToRelative(-1.62f, -0.19f, -3.39f, -0.04f, -4.73f, 0.39f)
                    curveTo(14.13f, 13.66f, 14.05f, 13.67f, 13.98f, 13.67f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.98f, 16.33f)
                    curveToRelative(-0.32f, 0.0f, -0.61f, -0.2f, -0.71f, -0.52f)
                    curveToRelative(-0.13f, -0.39f, 0.09f, -0.82f, 0.48f, -0.94f)
                    curveToRelative(1.53f, -0.5f, 3.53f, -0.66f, 5.36f, -0.45f)
                    curveToRelative(0.41f, 0.05f, 0.71f, 0.42f, 0.66f, 0.83f)
                    curveToRelative(-0.05f, 0.41f, -0.42f, 0.7f, -0.83f, 0.66f)
                    curveToRelative(-1.62f, -0.19f, -3.39f, -0.04f, -4.73f, 0.39f)
                    curveTo(14.13f, 16.32f, 14.05f, 16.33f, 13.98f, 16.33f)
                    close()
                }
            }.build().also { _menuBook = it }
        }

    private var _moreVert: ImageVector? = null
    val MoreVert: ImageVector
        get() {
            _moreVert?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.MoreVert",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 8.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    reflectiveCurveToRelative(-0.9f, -2.0f, -2.0f, -2.0f)
                    reflectiveCurveToRelative(-2.0f, 0.9f, -2.0f, 2.0f)
                    reflectiveCurveToRelative(0.9f, 2.0f, 2.0f, 2.0f)
                    close()
                    moveTo(12.0f, 10.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    reflectiveCurveToRelative(0.9f, 2.0f, 2.0f, 2.0f)
                    reflectiveCurveToRelative(2.0f, -0.9f, 2.0f, -2.0f)
                    reflectiveCurveToRelative(-0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(12.0f, 16.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    reflectiveCurveToRelative(0.9f, 2.0f, 2.0f, 2.0f)
                    reflectiveCurveToRelative(2.0f, -0.9f, 2.0f, -2.0f)
                    reflectiveCurveToRelative(-0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                }
            }.build().also { _moreVert = it }
        }

    private var _notificationsActive: ImageVector? = null
    val NotificationsActive: ImageVector
        get() {
            _notificationsActive?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.NotificationsActive",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(18.0f, 16.0f)
                    verticalLineToRelative(-5.0f)
                    curveToRelative(0.0f, -3.07f, -1.64f, -5.64f, -4.5f, -6.32f)
                    lineTo(13.5f, 4.0f)
                    curveToRelative(0.0f, -0.83f, -0.68f, -1.5f, -1.51f, -1.5f)
                    reflectiveCurveTo(10.5f, 3.17f, 10.5f, 4.0f)
                    verticalLineToRelative(0.68f)
                    curveTo(7.63f, 5.36f, 6.0f, 7.92f, 6.0f, 11.0f)
                    verticalLineToRelative(5.0f)
                    lineToRelative(-1.3f, 1.29f)
                    curveToRelative(-0.63f, 0.63f, -0.19f, 1.71f, 0.7f, 1.71f)
                    horizontalLineToRelative(13.17f)
                    curveToRelative(0.89f, 0.0f, 1.34f, -1.08f, 0.71f, -1.71f)
                    lineTo(18.0f, 16.0f)
                    close()
                    moveTo(11.99f, 22.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    horizontalLineToRelative(-4.0f)
                    curveToRelative(0.0f, 1.1f, 0.89f, 2.0f, 2.0f, 2.0f)
                    close()
                    moveTo(6.77f, 4.73f)
                    curveToRelative(0.42f, -0.38f, 0.43f, -1.03f, 0.03f, -1.43f)
                    curveToRelative(-0.38f, -0.38f, -1.0f, -0.39f, -1.39f, -0.02f)
                    curveTo(3.7f, 4.84f, 2.52f, 6.96f, 2.14f, 9.34f)
                    curveToRelative(-0.09f, 0.61f, 0.38f, 1.16f, 1.0f, 1.16f)
                    curveToRelative(0.48f, 0.0f, 0.9f, -0.35f, 0.98f, -0.83f)
                    curveToRelative(0.3f, -1.94f, 1.26f, -3.67f, 2.65f, -4.94f)
                    close()
                    moveTo(18.6f, 3.28f)
                    curveToRelative(-0.4f, -0.37f, -1.02f, -0.36f, -1.4f, 0.02f)
                    curveToRelative(-0.4f, 0.4f, -0.38f, 1.04f, 0.03f, 1.42f)
                    curveToRelative(1.38f, 1.27f, 2.35f, 3.0f, 2.65f, 4.94f)
                    curveToRelative(0.07f, 0.48f, 0.49f, 0.83f, 0.98f, 0.83f)
                    curveToRelative(0.61f, 0.0f, 1.09f, -0.55f, 0.99f, -1.16f)
                    curveToRelative(-0.38f, -2.37f, -1.55f, -4.48f, -3.25f, -6.05f)
                    close()
                }
            }.build().also { _notificationsActive = it }
        }

    private var _notificationsNone: ImageVector? = null
    val NotificationsNone: ImageVector
        get() {
            _notificationsNone?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.NotificationsNone",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.29f, 17.29f)
                    lineTo(18.0f, 16.0f)
                    verticalLineToRelative(-5.0f)
                    curveToRelative(0.0f, -3.07f, -1.64f, -5.64f, -4.5f, -6.32f)
                    lineTo(13.5f, 4.0f)
                    curveToRelative(0.0f, -0.83f, -0.67f, -1.5f, -1.5f, -1.5f)
                    reflectiveCurveToRelative(-1.5f, 0.67f, -1.5f, 1.5f)
                    verticalLineToRelative(0.68f)
                    curveTo(7.63f, 5.36f, 6.0f, 7.92f, 6.0f, 11.0f)
                    verticalLineToRelative(5.0f)
                    lineToRelative(-1.29f, 1.29f)
                    curveToRelative(-0.63f, 0.63f, -0.19f, 1.71f, 0.7f, 1.71f)
                    horizontalLineToRelative(13.17f)
                    curveToRelative(0.9f, 0.0f, 1.34f, -1.08f, 0.71f, -1.71f)
                    close()
                    moveTo(16.0f, 17.0f)
                    lineTo(8.0f, 17.0f)
                    verticalLineToRelative(-6.0f)
                    curveToRelative(0.0f, -2.48f, 1.51f, -4.5f, 4.0f, -4.5f)
                    reflectiveCurveToRelative(4.0f, 2.02f, 4.0f, 4.5f)
                    verticalLineToRelative(6.0f)
                    close()
                    moveTo(12.0f, 22.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    horizontalLineToRelative(-4.0f)
                    curveToRelative(0.0f, 1.1f, 0.89f, 2.0f, 2.0f, 2.0f)
                    close()
                }
            }.build().also { _notificationsNone = it }
        }

    private var _openInBrowser: ImageVector? = null
    val OpenInBrowser: ImageVector
        get() {
            _openInBrowser?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.OpenInBrowser",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.0f, 4.0f)
                    lineTo(5.0f, 4.0f)
                    curveToRelative(-1.11f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(12.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    lineTo(5.0f, 18.0f)
                    lineTo(5.0f, 8.0f)
                    horizontalLineToRelative(14.0f)
                    verticalLineToRelative(10.0f)
                    horizontalLineToRelative(-3.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(21.0f, 6.0f)
                    curveToRelative(0.0f, -1.1f, -0.89f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(11.65f, 10.35f)
                    lineToRelative(-2.79f, 2.79f)
                    curveToRelative(-0.32f, 0.32f, -0.1f, 0.86f, 0.35f, 0.86f)
                    lineTo(11.0f, 14.0f)
                    verticalLineToRelative(5.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-5.0f)
                    horizontalLineToRelative(1.79f)
                    curveToRelative(0.45f, 0.0f, 0.67f, -0.54f, 0.35f, -0.85f)
                    lineToRelative(-2.79f, -2.79f)
                    curveToRelative(-0.19f, -0.2f, -0.51f, -0.2f, -0.7f, -0.01f)
                    close()
                }
            }.build().also { _openInBrowser = it }
        }

    private var _palette: ImageVector? = null
    val Palette: ImageVector
        get() {
            _palette?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Palette",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 2.0f)
                    curveTo(6.49f, 2.0f, 2.0f, 6.49f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(4.49f, 10.0f, 10.0f, 10.0f)
                    curveToRelative(1.38f, 0.0f, 2.5f, -1.12f, 2.5f, -2.5f)
                    curveToRelative(0.0f, -0.61f, -0.23f, -1.2f, -0.64f, -1.67f)
                    curveToRelative(-0.08f, -0.1f, -0.13f, -0.21f, -0.13f, -0.33f)
                    curveToRelative(0.0f, -0.28f, 0.22f, -0.5f, 0.5f, -0.5f)
                    horizontalLineTo(16.0f)
                    curveToRelative(3.31f, 0.0f, 6.0f, -2.69f, 6.0f, -6.0f)
                    curveTo(22.0f, 6.04f, 17.51f, 2.0f, 12.0f, 2.0f)
                    close()
                    moveTo(17.5f, 13.0f)
                    curveToRelative(-0.83f, 0.0f, -1.5f, -0.67f, -1.5f, -1.5f)
                    curveToRelative(0.0f, -0.83f, 0.67f, -1.5f, 1.5f, -1.5f)
                    reflectiveCurveToRelative(1.5f, 0.67f, 1.5f, 1.5f)
                    curveTo(19.0f, 12.33f, 18.33f, 13.0f, 17.5f, 13.0f)
                    close()
                    moveTo(14.5f, 9.0f)
                    curveTo(13.67f, 9.0f, 13.0f, 8.33f, 13.0f, 7.5f)
                    curveTo(13.0f, 6.67f, 13.67f, 6.0f, 14.5f, 6.0f)
                    reflectiveCurveTo(16.0f, 6.67f, 16.0f, 7.5f)
                    curveTo(16.0f, 8.33f, 15.33f, 9.0f, 14.5f, 9.0f)
                    close()
                    moveTo(5.0f, 11.5f)
                    curveTo(5.0f, 10.67f, 5.67f, 10.0f, 6.5f, 10.0f)
                    reflectiveCurveTo(8.0f, 10.67f, 8.0f, 11.5f)
                    curveTo(8.0f, 12.33f, 7.33f, 13.0f, 6.5f, 13.0f)
                    reflectiveCurveTo(5.0f, 12.33f, 5.0f, 11.5f)
                    close()
                    moveTo(11.0f, 7.5f)
                    curveTo(11.0f, 8.33f, 10.33f, 9.0f, 9.5f, 9.0f)
                    reflectiveCurveTo(8.0f, 8.33f, 8.0f, 7.5f)
                    curveTo(8.0f, 6.67f, 8.67f, 6.0f, 9.5f, 6.0f)
                    reflectiveCurveTo(11.0f, 6.67f, 11.0f, 7.5f)
                    close()
                }
            }.build().also { _palette = it }
        }

    private var _pause: ImageVector? = null
    val Pause: ImageVector
        get() {
            _pause?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Pause",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(8.0f, 19.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(10.0f, 7.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    reflectiveCurveToRelative(-2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(10.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    close()
                    moveTo(14.0f, 7.0f)
                    verticalLineToRelative(10.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    reflectiveCurveToRelative(2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(18.0f, 7.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    reflectiveCurveToRelative(-2.0f, 0.9f, -2.0f, 2.0f)
                    close()
                }
            }.build().also { _pause = it }
        }

    private var _phoneAndroid: ImageVector? = null
    val PhoneAndroid: ImageVector
        get() {
            _phoneAndroid?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.PhoneAndroid",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(16.0f, 1.0f)
                    lineTo(8.0f, 1.0f)
                    curveTo(6.34f, 1.0f, 5.0f, 2.34f, 5.0f, 4.0f)
                    verticalLineToRelative(16.0f)
                    curveToRelative(0.0f, 1.66f, 1.34f, 3.0f, 3.0f, 3.0f)
                    horizontalLineToRelative(8.0f)
                    curveToRelative(1.66f, 0.0f, 3.0f, -1.34f, 3.0f, -3.0f)
                    lineTo(19.0f, 4.0f)
                    curveToRelative(0.0f, -1.66f, -1.34f, -3.0f, -3.0f, -3.0f)
                    close()
                    moveTo(13.5f, 21.0f)
                    horizontalLineToRelative(-3.0f)
                    curveToRelative(-0.28f, 0.0f, -0.5f, -0.22f, -0.5f, -0.5f)
                    reflectiveCurveToRelative(0.22f, -0.5f, 0.5f, -0.5f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.28f, 0.0f, 0.5f, 0.22f, 0.5f, 0.5f)
                    reflectiveCurveToRelative(-0.22f, 0.5f, -0.5f, 0.5f)
                    close()
                    moveTo(17.0f, 18.0f)
                    lineTo(7.0f, 18.0f)
                    lineTo(7.0f, 4.0f)
                    horizontalLineToRelative(10.0f)
                    verticalLineToRelative(14.0f)
                    close()
                }
            }.build().also { _phoneAndroid = it }
        }

    private var _pieChart: ImageVector? = null
    val PieChart: ImageVector
        get() {
            _pieChart?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.PieChart",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(11.0f, 3.18f)
                    verticalLineToRelative(17.64f)
                    curveToRelative(0.0f, 0.64f, -0.59f, 1.12f, -1.21f, 0.98f)
                    curveTo(5.32f, 20.8f, 2.0f, 16.79f, 2.0f, 12.0f)
                    reflectiveCurveToRelative(3.32f, -8.8f, 7.79f, -9.8f)
                    curveToRelative(0.62f, -0.14f, 1.21f, 0.34f, 1.21f, 0.98f)
                    close()
                    moveTo(13.03f, 3.18f)
                    verticalLineToRelative(6.81f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(6.79f)
                    curveToRelative(0.64f, 0.0f, 1.12f, -0.59f, 0.98f, -1.22f)
                    curveToRelative(-0.85f, -3.76f, -3.8f, -6.72f, -7.55f, -7.57f)
                    curveToRelative(-0.63f, -0.14f, -1.22f, 0.34f, -1.22f, 0.98f)
                    close()
                    moveTo(13.03f, 14.01f)
                    verticalLineToRelative(6.81f)
                    curveToRelative(0.0f, 0.64f, 0.59f, 1.12f, 1.22f, 0.98f)
                    curveToRelative(3.76f, -0.85f, 6.71f, -3.82f, 7.56f, -7.58f)
                    curveToRelative(0.14f, -0.62f, -0.35f, -1.22f, -0.98f, -1.22f)
                    horizontalLineToRelative(-6.79f)
                    curveToRelative(-0.56f, 0.01f, -1.01f, 0.46f, -1.01f, 1.01f)
                    close()
                }
            }.build().also { _pieChart = it }
        }

    private var _playArrow: ImageVector? = null
    val PlayArrow: ImageVector
        get() {
            _playArrow?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.PlayArrow",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(8.0f, 6.82f)
                    verticalLineToRelative(10.36f)
                    curveToRelative(0.0f, 0.79f, 0.87f, 1.27f, 1.54f, 0.84f)
                    lineToRelative(8.14f, -5.18f)
                    curveToRelative(0.62f, -0.39f, 0.62f, -1.29f, 0.0f, -1.69f)
                    lineTo(9.54f, 5.98f)
                    curveTo(8.87f, 5.55f, 8.0f, 6.03f, 8.0f, 6.82f)
                    close()
                }
            }.build().also { _playArrow = it }
        }

    private var _poll: ImageVector? = null
    val Poll: ImageVector
        get() {
            _poll?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Poll",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.0f, 3.0f)
                    lineTo(5.0f, 3.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(14.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(14.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(21.0f, 5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(8.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-5.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(5.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                    moveTo(12.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    lineTo(11.0f, 8.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(8.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                    moveTo(16.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-2.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(2.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _poll = it }
        }

    private var _qrCodeScanner: ImageVector? = null
    val QrCodeScanner: ImageVector
        get() {
            _qrCodeScanner?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.QrCodeScanner",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(9.5f, 6.5f)
                    verticalLineToRelative(3.0f)
                    horizontalLineToRelative(-3.0f)
                    verticalLineToRelative(-3.0f)
                    horizontalLineTo(9.5f)
                    moveTo(11.0f, 5.0f)
                    horizontalLineTo(5.0f)
                    verticalLineToRelative(6.0f)
                    horizontalLineToRelative(6.0f)
                    verticalLineTo(5.0f)
                    lineTo(11.0f, 5.0f)
                    close()
                    moveTo(9.5f, 14.5f)
                    verticalLineToRelative(3.0f)
                    horizontalLineToRelative(-3.0f)
                    verticalLineToRelative(-3.0f)
                    horizontalLineTo(9.5f)
                    moveTo(11.0f, 13.0f)
                    horizontalLineTo(5.0f)
                    verticalLineToRelative(6.0f)
                    horizontalLineToRelative(6.0f)
                    verticalLineTo(13.0f)
                    lineTo(11.0f, 13.0f)
                    close()
                    moveTo(17.5f, 6.5f)
                    verticalLineToRelative(3.0f)
                    horizontalLineToRelative(-3.0f)
                    verticalLineToRelative(-3.0f)
                    horizontalLineTo(17.5f)
                    moveTo(19.0f, 5.0f)
                    horizontalLineToRelative(-6.0f)
                    verticalLineToRelative(6.0f)
                    horizontalLineToRelative(6.0f)
                    verticalLineTo(5.0f)
                    lineTo(19.0f, 5.0f)
                    close()
                    moveTo(13.0f, 13.0f)
                    horizontalLineToRelative(1.5f)
                    verticalLineToRelative(1.5f)
                    horizontalLineTo(13.0f)
                    verticalLineTo(13.0f)
                    close()
                    moveTo(14.5f, 14.5f)
                    horizontalLineTo(16.0f)
                    verticalLineTo(16.0f)
                    horizontalLineToRelative(-1.5f)
                    verticalLineTo(14.5f)
                    close()
                    moveTo(16.0f, 13.0f)
                    horizontalLineToRelative(1.5f)
                    verticalLineToRelative(1.5f)
                    horizontalLineTo(16.0f)
                    verticalLineTo(13.0f)
                    close()
                    moveTo(13.0f, 16.0f)
                    horizontalLineToRelative(1.5f)
                    verticalLineToRelative(1.5f)
                    horizontalLineTo(13.0f)
                    verticalLineTo(16.0f)
                    close()
                    moveTo(14.5f, 17.5f)
                    horizontalLineTo(16.0f)
                    verticalLineTo(19.0f)
                    horizontalLineToRelative(-1.5f)
                    verticalLineTo(17.5f)
                    close()
                    moveTo(16.0f, 16.0f)
                    horizontalLineToRelative(1.5f)
                    verticalLineToRelative(1.5f)
                    horizontalLineTo(16.0f)
                    verticalLineTo(16.0f)
                    close()
                    moveTo(17.5f, 14.5f)
                    horizontalLineTo(19.0f)
                    verticalLineTo(16.0f)
                    horizontalLineToRelative(-1.5f)
                    verticalLineTo(14.5f)
                    close()
                    moveTo(17.5f, 17.5f)
                    horizontalLineTo(19.0f)
                    verticalLineTo(19.0f)
                    horizontalLineToRelative(-1.5f)
                    verticalLineTo(17.5f)
                    close()
                    moveTo(21.0f, 7.0f)
                    lineTo(21.0f, 7.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineTo(4.0f)
                    horizontalLineToRelative(-2.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(3.0f)
                    curveTo(22.0f, 6.55f, 21.55f, 7.0f, 21.0f, 7.0f)
                    close()
                    moveTo(22.0f, 21.0f)
                    verticalLineToRelative(-3.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(0.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(2.0f)
                    horizontalLineToRelative(-2.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(3.0f)
                    curveTo(21.55f, 22.0f, 22.0f, 21.55f, 22.0f, 21.0f)
                    close()
                    moveTo(3.0f, 22.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineTo(4.0f)
                    verticalLineToRelative(-2.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(0.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(3.0f)
                    curveTo(2.0f, 21.55f, 2.45f, 22.0f, 3.0f, 22.0f)
                    close()
                    moveTo(2.0f, 3.0f)
                    verticalLineToRelative(3.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(0.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineTo(4.0f)
                    horizontalLineToRelative(2.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineTo(3.0f)
                    curveTo(2.45f, 2.0f, 2.0f, 2.45f, 2.0f, 3.0f)
                    close()
                }
            }.build().also { _qrCodeScanner = it }
        }

    private var _refresh: ImageVector? = null
    val Refresh: ImageVector
        get() {
            _refresh?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Refresh",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.65f, 6.35f)
                    curveToRelative(-1.63f, -1.63f, -3.94f, -2.57f, -6.48f, -2.31f)
                    curveToRelative(-3.67f, 0.37f, -6.69f, 3.35f, -7.1f, 7.02f)
                    curveTo(3.52f, 15.91f, 7.27f, 20.0f, 12.0f, 20.0f)
                    curveToRelative(3.19f, 0.0f, 5.93f, -1.87f, 7.21f, -4.56f)
                    curveToRelative(0.32f, -0.67f, -0.16f, -1.44f, -0.9f, -1.44f)
                    curveToRelative(-0.37f, 0.0f, -0.72f, 0.2f, -0.88f, 0.53f)
                    curveToRelative(-1.13f, 2.43f, -3.84f, 3.97f, -6.8f, 3.31f)
                    curveToRelative(-2.22f, -0.49f, -4.01f, -2.3f, -4.48f, -4.52f)
                    curveTo(5.31f, 9.44f, 8.26f, 6.0f, 12.0f, 6.0f)
                    curveToRelative(1.66f, 0.0f, 3.14f, 0.69f, 4.22f, 1.78f)
                    lineToRelative(-1.51f, 1.51f)
                    curveToRelative(-0.63f, 0.63f, -0.19f, 1.71f, 0.7f, 1.71f)
                    horizontalLineTo(19.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineTo(6.41f)
                    curveToRelative(0.0f, -0.89f, -1.08f, -1.34f, -1.71f, -0.71f)
                    lineToRelative(-0.64f, 0.65f)
                    close()
                }
            }.build().also { _refresh = it }
        }

    private var _replay: ImageVector? = null
    val Replay: ImageVector
        get() {
            _replay?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Replay",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 5.0f)
                    verticalLineTo(2.21f)
                    curveToRelative(0.0f, -0.45f, -0.54f, -0.67f, -0.85f, -0.35f)
                    lineToRelative(-3.8f, 3.79f)
                    curveToRelative(-0.2f, 0.2f, -0.2f, 0.51f, 0.0f, 0.71f)
                    lineToRelative(3.79f, 3.79f)
                    curveToRelative(0.32f, 0.31f, 0.86f, 0.09f, 0.86f, -0.36f)
                    verticalLineTo(7.0f)
                    curveToRelative(3.73f, 0.0f, 6.68f, 3.42f, 5.86f, 7.29f)
                    curveToRelative(-0.47f, 2.27f, -2.31f, 4.1f, -4.57f, 4.57f)
                    curveToRelative(-3.57f, 0.75f, -6.75f, -1.7f, -7.23f, -5.01f)
                    curveToRelative(-0.07f, -0.48f, -0.49f, -0.85f, -0.98f, -0.85f)
                    curveToRelative(-0.6f, 0.0f, -1.08f, 0.53f, -1.0f, 1.13f)
                    curveToRelative(0.62f, 4.39f, 4.8f, 7.64f, 9.53f, 6.72f)
                    curveToRelative(3.12f, -0.61f, 5.63f, -3.12f, 6.24f, -6.24f)
                    curveTo(20.84f, 9.48f, 16.94f, 5.0f, 12.0f, 5.0f)
                    close()
                }
            }.build().also { _replay = it }
        }

    private var _restartAlt: ImageVector? = null
    val RestartAlt: ImageVector
        get() {
            _restartAlt?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.RestartAlt",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 5.0f)
                    verticalLineTo(3.21f)
                    curveToRelative(0.0f, -0.45f, -0.54f, -0.67f, -0.85f, -0.35f)
                    lineTo(8.35f, 5.65f)
                    curveToRelative(-0.2f, 0.2f, -0.2f, 0.51f, 0.0f, 0.71f)
                    lineToRelative(2.79f, 2.79f)
                    curveTo(11.46f, 9.46f, 12.0f, 9.24f, 12.0f, 8.79f)
                    verticalLineTo(7.0f)
                    curveToRelative(3.31f, 0.0f, 6.0f, 2.69f, 6.0f, 6.0f)
                    curveToRelative(0.0f, 2.72f, -1.83f, 5.02f, -4.31f, 5.75f)
                    curveTo(13.27f, 18.87f, 13.0f, 19.27f, 13.0f, 19.7f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, 0.65f, 0.62f, 1.16f, 1.25f, 0.97f)
                    curveTo(17.57f, 19.7f, 20.0f, 16.64f, 20.0f, 13.0f)
                    curveTo(20.0f, 8.58f, 16.42f, 5.0f, 12.0f, 5.0f)
                    close()
                }
                path(fill = SolidColor(Color.Black)) {
                    moveTo(6.0f, 13.0f)
                    curveToRelative(0.0f, -1.34f, 0.44f, -2.58f, 1.19f, -3.59f)
                    curveToRelative(0.3f, -0.4f, 0.26f, -0.95f, -0.09f, -1.31f)
                    lineToRelative(0.0f, 0.0f)
                    curveTo(6.68f, 7.68f, 5.96f, 7.72f, 5.6f, 8.2f)
                    curveTo(4.6f, 9.54f, 4.0f, 11.2f, 4.0f, 13.0f)
                    curveToRelative(0.0f, 3.64f, 2.43f, 6.7f, 5.75f, 7.67f)
                    curveTo(10.38f, 20.86f, 11.0f, 20.35f, 11.0f, 19.7f)
                    verticalLineToRelative(0.0f)
                    curveToRelative(0.0f, -0.43f, -0.27f, -0.83f, -0.69f, -0.95f)
                    curveTo(7.83f, 18.02f, 6.0f, 15.72f, 6.0f, 13.0f)
                    close()
                }
            }.build().also { _restartAlt = it }
        }

    private var _restore: ImageVector? = null
    val Restore: ImageVector
        get() {
            _restore?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Restore",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.25f, 3.0f)
                    curveToRelative(-5.09f, -0.14f, -9.26f, 3.94f, -9.26f, 9.0f)
                    lineTo(2.2f, 12.0f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, 0.54f, -0.35f, 0.85f)
                    lineToRelative(2.79f, 2.8f)
                    curveToRelative(0.2f, 0.2f, 0.51f, 0.2f, 0.71f, 0.0f)
                    lineToRelative(2.79f, -2.8f)
                    curveToRelative(0.32f, -0.31f, 0.09f, -0.85f, -0.35f, -0.85f)
                    horizontalLineToRelative(-1.8f)
                    curveToRelative(0.0f, -3.9f, 3.18f, -7.05f, 7.1f, -7.0f)
                    curveToRelative(3.72f, 0.05f, 6.85f, 3.18f, 6.9f, 6.9f)
                    curveToRelative(0.05f, 3.91f, -3.1f, 7.1f, -7.0f, 7.1f)
                    curveToRelative(-1.61f, 0.0f, -3.1f, -0.55f, -4.28f, -1.48f)
                    curveToRelative(-0.4f, -0.31f, -0.96f, -0.28f, -1.32f, 0.08f)
                    curveToRelative(-0.42f, 0.43f, -0.39f, 1.13f, 0.08f, 1.5f)
                    curveToRelative(1.52f, 1.19f, 3.44f, 1.9f, 5.52f, 1.9f)
                    curveToRelative(5.05f, 0.0f, 9.14f, -4.17f, 9.0f, -9.26f)
                    curveToRelative(-0.13f, -4.69f, -4.05f, -8.61f, -8.74f, -8.74f)
                    close()
                    moveTo(12.74f, 8.0f)
                    curveToRelative(-0.41f, 0.0f, -0.75f, 0.34f, -0.75f, 0.75f)
                    verticalLineToRelative(3.68f)
                    curveToRelative(0.0f, 0.35f, 0.19f, 0.68f, 0.49f, 0.86f)
                    lineToRelative(3.12f, 1.85f)
                    curveToRelative(0.36f, 0.21f, 0.82f, 0.09f, 1.03f, -0.26f)
                    curveToRelative(0.21f, -0.36f, 0.09f, -0.82f, -0.26f, -1.03f)
                    lineToRelative(-2.88f, -1.71f)
                    verticalLineToRelative(-3.4f)
                    curveToRelative(0.0f, -0.4f, -0.33f, -0.74f, -0.75f, -0.74f)
                    close()
                }
            }.build().also { _restore = it }
        }

    private var _science: ImageVector? = null
    val Science: ImageVector
        get() {
            _science?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Science",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(20.54f, 17.73f)
                    lineTo(15.0f, 11.0f)
                    verticalLineTo(5.0f)
                    horizontalLineToRelative(1.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineTo(8.0f)
                    curveTo(7.45f, 3.0f, 7.0f, 3.45f, 7.0f, 4.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(1.0f)
                    verticalLineToRelative(6.0f)
                    lineToRelative(-5.54f, 6.73f)
                    curveTo(3.14f, 18.12f, 3.0f, 18.56f, 3.0f, 19.0f)
                    curveToRelative(0.01f, 1.03f, 0.82f, 2.0f, 2.0f, 2.0f)
                    horizontalLineTo(19.0f)
                    curveToRelative(1.19f, 0.0f, 2.0f, -0.97f, 2.0f, -2.0f)
                    curveTo(21.0f, 18.56f, 20.86f, 18.12f, 20.54f, 17.73f)
                    close()
                }
            }.build().also { _science = it }
        }

    private var _search: ImageVector? = null
    val Search: ImageVector
        get() {
            _search?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Search",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(15.5f, 14.0f)
                    horizontalLineToRelative(-0.79f)
                    lineToRelative(-0.28f, -0.27f)
                    curveToRelative(1.2f, -1.4f, 1.82f, -3.31f, 1.48f, -5.34f)
                    curveToRelative(-0.47f, -2.78f, -2.79f, -5.0f, -5.59f, -5.34f)
                    curveToRelative(-4.23f, -0.52f, -7.79f, 3.04f, -7.27f, 7.27f)
                    curveToRelative(0.34f, 2.8f, 2.56f, 5.12f, 5.34f, 5.59f)
                    curveToRelative(2.03f, 0.34f, 3.94f, -0.28f, 5.34f, -1.48f)
                    lineToRelative(0.27f, 0.28f)
                    verticalLineToRelative(0.79f)
                    lineToRelative(4.25f, 4.25f)
                    curveToRelative(0.41f, 0.41f, 1.08f, 0.41f, 1.49f, 0.0f)
                    curveToRelative(0.41f, -0.41f, 0.41f, -1.08f, 0.0f, -1.49f)
                    lineTo(15.5f, 14.0f)
                    close()
                    moveTo(9.5f, 14.0f)
                    curveTo(7.01f, 14.0f, 5.0f, 11.99f, 5.0f, 9.5f)
                    reflectiveCurveTo(7.01f, 5.0f, 9.5f, 5.0f)
                    reflectiveCurveTo(14.0f, 7.01f, 14.0f, 9.5f)
                    reflectiveCurveTo(11.99f, 14.0f, 9.5f, 14.0f)
                    close()
                }
            }.build().also { _search = it }
        }

    private var _share: ImageVector? = null
    val Share: ImageVector
        get() {
            _share?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Share",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(18.0f, 16.08f)
                    curveToRelative(-0.76f, 0.0f, -1.44f, 0.3f, -1.96f, 0.77f)
                    lineTo(8.91f, 12.7f)
                    curveToRelative(0.05f, -0.23f, 0.09f, -0.46f, 0.09f, -0.7f)
                    reflectiveCurveToRelative(-0.04f, -0.47f, -0.09f, -0.7f)
                    lineToRelative(7.05f, -4.11f)
                    curveToRelative(0.54f, 0.5f, 1.25f, 0.81f, 2.04f, 0.81f)
                    curveToRelative(1.66f, 0.0f, 3.0f, -1.34f, 3.0f, -3.0f)
                    reflectiveCurveToRelative(-1.34f, -3.0f, -3.0f, -3.0f)
                    reflectiveCurveToRelative(-3.0f, 1.34f, -3.0f, 3.0f)
                    curveToRelative(0.0f, 0.24f, 0.04f, 0.47f, 0.09f, 0.7f)
                    lineTo(8.04f, 9.81f)
                    curveTo(7.5f, 9.31f, 6.79f, 9.0f, 6.0f, 9.0f)
                    curveToRelative(-1.66f, 0.0f, -3.0f, 1.34f, -3.0f, 3.0f)
                    reflectiveCurveToRelative(1.34f, 3.0f, 3.0f, 3.0f)
                    curveToRelative(0.79f, 0.0f, 1.5f, -0.31f, 2.04f, -0.81f)
                    lineToRelative(7.12f, 4.16f)
                    curveToRelative(-0.05f, 0.21f, -0.08f, 0.43f, -0.08f, 0.65f)
                    curveToRelative(0.0f, 1.61f, 1.31f, 2.92f, 2.92f, 2.92f)
                    reflectiveCurveToRelative(2.92f, -1.31f, 2.92f, -2.92f)
                    reflectiveCurveToRelative(-1.31f, -2.92f, -2.92f, -2.92f)
                    close()
                }
            }.build().also { _share = it }
        }

    private var _shield: ImageVector? = null
    val Shield: ImageVector
        get() {
            _shield?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Shield",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(11.3f, 2.26f)
                    lineToRelative(-6.0f, 2.25f)
                    curveTo(4.52f, 4.81f, 4.0f, 5.55f, 4.0f, 6.39f)
                    verticalLineToRelative(4.7f)
                    curveToRelative(0.0f, 4.83f, 3.13f, 9.37f, 7.43f, 10.75f)
                    curveToRelative(0.37f, 0.12f, 0.77f, 0.12f, 1.14f, 0.0f)
                    curveToRelative(4.3f, -1.38f, 7.43f, -5.91f, 7.43f, -10.75f)
                    verticalLineToRelative(-4.7f)
                    curveToRelative(0.0f, -0.83f, -0.52f, -1.58f, -1.3f, -1.87f)
                    lineToRelative(-6.0f, -2.25f)
                    curveTo(12.25f, 2.09f, 11.75f, 2.09f, 11.3f, 2.26f)
                    close()
                }
            }.build().also { _shield = it }
        }

    private var _skipNext: ImageVector? = null
    val SkipNext: ImageVector
        get() {
            _skipNext?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.SkipNext",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(7.58f, 16.89f)
                    lineToRelative(5.77f, -4.07f)
                    curveToRelative(0.56f, -0.4f, 0.56f, -1.24f, 0.0f, -1.63f)
                    lineTo(7.58f, 7.11f)
                    curveTo(6.91f, 6.65f, 6.0f, 7.12f, 6.0f, 7.93f)
                    verticalLineToRelative(8.14f)
                    curveToRelative(0.0f, 0.81f, 0.91f, 1.28f, 1.58f, 0.82f)
                    close()
                    moveTo(16.0f, 7.0f)
                    verticalLineToRelative(10.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineTo(7.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                }
            }.build().also { _skipNext = it }
        }

    private var _swapHoriz: ImageVector? = null
    val SwapHoriz: ImageVector
        get() {
            _swapHoriz?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.SwapHoriz",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(6.14f, 11.86f)
                    lineToRelative(-2.78f, 2.79f)
                    curveToRelative(-0.19f, 0.2f, -0.19f, 0.51f, 0.0f, 0.71f)
                    lineToRelative(2.78f, 2.79f)
                    curveToRelative(0.31f, 0.32f, 0.85f, 0.09f, 0.85f, -0.35f)
                    lineTo(6.99f, 16.0f)
                    lineTo(13.0f, 16.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    lineTo(6.99f, 14.0f)
                    verticalLineToRelative(-1.79f)
                    curveToRelative(0.0f, -0.45f, -0.54f, -0.67f, -0.85f, -0.35f)
                    close()
                    moveTo(20.65f, 8.65f)
                    lineToRelative(-2.78f, -2.79f)
                    curveToRelative(-0.31f, -0.32f, -0.85f, -0.09f, -0.85f, 0.35f)
                    lineTo(17.02f, 8.0f)
                    lineTo(11.0f, 8.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(6.01f)
                    verticalLineToRelative(1.79f)
                    curveToRelative(0.0f, 0.45f, 0.54f, 0.67f, 0.85f, 0.35f)
                    lineToRelative(2.78f, -2.79f)
                    curveToRelative(0.2f, -0.19f, 0.2f, -0.51f, 0.01f, -0.7f)
                    close()
                }
            }.build().also { _swapHoriz = it }
        }

    private var _swapVert: ImageVector? = null
    val SwapVert: ImageVector
        get() {
            _swapVert?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.SwapVert",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(16.0f, 17.01f)
                    verticalLineTo(11.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(6.01f)
                    horizontalLineToRelative(-1.79f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, 0.54f, -0.35f, 0.85f)
                    lineToRelative(2.79f, 2.78f)
                    curveToRelative(0.2f, 0.19f, 0.51f, 0.19f, 0.71f, 0.0f)
                    lineToRelative(2.79f, -2.78f)
                    curveToRelative(0.32f, -0.31f, 0.09f, -0.85f, -0.35f, -0.85f)
                    horizontalLineTo(16.0f)
                    close()
                    moveTo(8.65f, 3.35f)
                    lineTo(5.86f, 6.14f)
                    curveToRelative(-0.32f, 0.31f, -0.1f, 0.85f, 0.35f, 0.85f)
                    horizontalLineTo(8.0f)
                    verticalLineTo(13.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineTo(6.99f)
                    horizontalLineToRelative(1.79f)
                    curveToRelative(0.45f, 0.0f, 0.67f, -0.54f, 0.35f, -0.85f)
                    lineTo(9.35f, 3.35f)
                    curveToRelative(-0.19f, -0.19f, -0.51f, -0.19f, -0.7f, 0.0f)
                    close()
                }
            }.build().also { _swapVert = it }
        }

    private var _sync: ImageVector? = null
    val Sync: ImageVector
        get() {
            _sync?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Sync",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 4.0f)
                    lineTo(12.0f, 2.21f)
                    curveToRelative(0.0f, -0.45f, -0.54f, -0.67f, -0.85f, -0.35f)
                    lineToRelative(-2.8f, 2.79f)
                    curveToRelative(-0.2f, 0.2f, -0.2f, 0.51f, 0.0f, 0.71f)
                    lineToRelative(2.79f, 2.79f)
                    curveToRelative(0.32f, 0.31f, 0.86f, 0.09f, 0.86f, -0.36f)
                    lineTo(12.0f, 6.0f)
                    curveToRelative(3.31f, 0.0f, 6.0f, 2.69f, 6.0f, 6.0f)
                    curveToRelative(0.0f, 0.79f, -0.15f, 1.56f, -0.44f, 2.25f)
                    curveToRelative(-0.15f, 0.36f, -0.04f, 0.77f, 0.23f, 1.04f)
                    curveToRelative(0.51f, 0.51f, 1.37f, 0.33f, 1.64f, -0.34f)
                    curveToRelative(0.37f, -0.91f, 0.57f, -1.91f, 0.57f, -2.95f)
                    curveToRelative(0.0f, -4.42f, -3.58f, -8.0f, -8.0f, -8.0f)
                    close()
                    moveTo(12.0f, 18.0f)
                    curveToRelative(-3.31f, 0.0f, -6.0f, -2.69f, -6.0f, -6.0f)
                    curveToRelative(0.0f, -0.79f, 0.15f, -1.56f, 0.44f, -2.25f)
                    curveToRelative(0.15f, -0.36f, 0.04f, -0.77f, -0.23f, -1.04f)
                    curveToRelative(-0.51f, -0.51f, -1.37f, -0.33f, -1.64f, 0.34f)
                    curveTo(4.2f, 9.96f, 4.0f, 10.96f, 4.0f, 12.0f)
                    curveToRelative(0.0f, 4.42f, 3.58f, 8.0f, 8.0f, 8.0f)
                    verticalLineToRelative(1.79f)
                    curveToRelative(0.0f, 0.45f, 0.54f, 0.67f, 0.85f, 0.35f)
                    lineToRelative(2.79f, -2.79f)
                    curveToRelative(0.2f, -0.2f, 0.2f, -0.51f, 0.0f, -0.71f)
                    lineToRelative(-2.79f, -2.79f)
                    curveToRelative(-0.31f, -0.31f, -0.85f, -0.09f, -0.85f, 0.36f)
                    lineTo(12.0f, 18.0f)
                    close()
                }
            }.build().also { _sync = it }
        }

    private var _systemUpdate: ImageVector? = null
    val SystemUpdate: ImageVector
        get() {
            _systemUpdate?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.SystemUpdate",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(17.0f, 1.01f)
                    lineTo(7.0f, 1.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(18.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(10.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    lineTo(19.0f, 3.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -1.99f, -2.0f, -1.99f)
                    close()
                    moveTo(17.0f, 19.0f)
                    lineTo(7.0f, 19.0f)
                    lineTo(7.0f, 5.0f)
                    horizontalLineToRelative(10.0f)
                    verticalLineToRelative(14.0f)
                    close()
                    moveTo(14.79f, 13.0f)
                    lineTo(13.0f, 13.0f)
                    lineTo(13.0f, 9.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(4.0f)
                    lineTo(9.21f, 13.0f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, 0.54f, -0.35f, 0.85f)
                    lineToRelative(2.79f, 2.79f)
                    curveToRelative(0.2f, 0.2f, 0.51f, 0.2f, 0.71f, 0.0f)
                    lineToRelative(2.79f, -2.79f)
                    curveToRelative(0.31f, -0.31f, 0.09f, -0.85f, -0.36f, -0.85f)
                    close()
                }
            }.build().also { _systemUpdate = it }
        }

    private var _tableChart: ImageVector? = null
    val TableChart: ImageVector
        get() {
            _tableChart?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.TableChart",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(10.0f, 10.02f)
                    horizontalLineToRelative(5.0f)
                    lineTo(15.0f, 21.0f)
                    horizontalLineToRelative(-5.0f)
                    lineTo(10.0f, 10.02f)
                    close()
                    moveTo(17.0f, 21.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineToRelative(-9.0f)
                    horizontalLineToRelative(-5.0f)
                    verticalLineToRelative(11.0f)
                    close()
                    moveTo(20.0f, 3.0f)
                    lineTo(5.0f, 3.0f)
                    curveToRelative(-1.1f, 0.0f, -2.0f, 0.9f, -2.0f, 2.0f)
                    verticalLineToRelative(3.0f)
                    horizontalLineToRelative(19.0f)
                    lineTo(22.0f, 5.0f)
                    curveToRelative(0.0f, -1.1f, -0.9f, -2.0f, -2.0f, -2.0f)
                    close()
                    moveTo(3.0f, 19.0f)
                    curveToRelative(0.0f, 1.1f, 0.9f, 2.0f, 2.0f, 2.0f)
                    horizontalLineToRelative(3.0f)
                    lineTo(8.0f, 10.0f)
                    lineTo(3.0f, 10.0f)
                    verticalLineToRelative(9.0f)
                    close()
                }
            }.build().also { _tableChart = it }
        }

    private var _translate: ImageVector? = null
    val Translate: ImageVector
        get() {
            _translate?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Translate",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.65f, 15.67f)
                    curveToRelative(0.14f, -0.36f, 0.05f, -0.77f, -0.23f, -1.05f)
                    lineToRelative(-2.09f, -2.06f)
                    lineToRelative(0.03f, -0.03f)
                    curveToRelative(1.74f, -1.94f, 2.98f, -4.17f, 3.71f, -6.53f)
                    horizontalLineToRelative(1.94f)
                    curveToRelative(0.54f, 0.0f, 0.99f, -0.45f, 0.99f, -0.99f)
                    verticalLineToRelative(-0.02f)
                    curveToRelative(0.0f, -0.54f, -0.45f, -0.99f, -0.99f, -0.99f)
                    lineTo(10.0f, 4.0f)
                    lineTo(10.0f, 3.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(1.0f)
                    lineTo(1.99f, 4.0f)
                    curveToRelative(-0.54f, 0.0f, -0.99f, 0.45f, -0.99f, 0.99f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 0.99f, 0.99f, 0.99f)
                    horizontalLineToRelative(10.18f)
                    curveTo(11.5f, 7.92f, 10.44f, 9.75f, 9.0f, 11.35f)
                    curveToRelative(-0.81f, -0.89f, -1.49f, -1.86f, -2.06f, -2.88f)
                    curveToRelative(-0.16f, -0.29f, -0.45f, -0.47f, -0.78f, -0.47f)
                    curveToRelative(-0.69f, 0.0f, -1.13f, 0.75f, -0.79f, 1.35f)
                    curveToRelative(0.63f, 1.13f, 1.4f, 2.21f, 2.3f, 3.21f)
                    lineTo(3.3f, 16.87f)
                    curveToRelative(-0.4f, 0.39f, -0.4f, 1.03f, 0.0f, 1.42f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.42f, 0.0f)
                    lineTo(9.0f, 14.0f)
                    lineToRelative(2.02f, 2.02f)
                    curveToRelative(0.51f, 0.51f, 1.38f, 0.32f, 1.63f, -0.35f)
                    close()
                    moveTo(17.5f, 10.0f)
                    curveToRelative(-0.6f, 0.0f, -1.14f, 0.37f, -1.35f, 0.94f)
                    lineToRelative(-3.67f, 9.8f)
                    curveToRelative(-0.24f, 0.61f, 0.22f, 1.26f, 0.87f, 1.26f)
                    curveToRelative(0.39f, 0.0f, 0.74f, -0.24f, 0.88f, -0.61f)
                    lineToRelative(0.89f, -2.39f)
                    horizontalLineToRelative(4.75f)
                    lineToRelative(0.9f, 2.39f)
                    curveToRelative(0.14f, 0.36f, 0.49f, 0.61f, 0.88f, 0.61f)
                    curveToRelative(0.65f, 0.0f, 1.11f, -0.65f, 0.88f, -1.26f)
                    lineToRelative(-3.67f, -9.8f)
                    curveToRelative(-0.22f, -0.57f, -0.76f, -0.94f, -1.36f, -0.94f)
                    close()
                    moveTo(15.88f, 17.0f)
                    lineToRelative(1.62f, -4.33f)
                    lineTo(19.12f, 17.0f)
                    horizontalLineToRelative(-3.24f)
                    close()
                }
            }.build().also { _translate = it }
        }

    private var _trendingUp: ImageVector? = null
    val TrendingUp: ImageVector
        get() {
            _trendingUp?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.TrendingUp",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(16.85f, 6.85f)
                    lineToRelative(1.44f, 1.44f)
                    lineToRelative(-4.88f, 4.88f)
                    lineToRelative(-3.29f, -3.29f)
                    curveToRelative(-0.39f, -0.39f, -1.02f, -0.39f, -1.41f, 0.0f)
                    lineToRelative(-6.0f, 6.01f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineTo(9.41f, 12.0f)
                    lineToRelative(3.29f, 3.29f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineToRelative(5.59f, -5.58f)
                    lineToRelative(1.44f, 1.44f)
                    curveToRelative(0.31f, 0.31f, 0.85f, 0.09f, 0.85f, -0.35f)
                    verticalLineTo(6.5f)
                    curveToRelative(0.01f, -0.28f, -0.21f, -0.5f, -0.49f, -0.5f)
                    horizontalLineToRelative(-4.29f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, 0.54f, -0.36f, 0.85f)
                    close()
                }
            }.build().also { _trendingUp = it }
        }

    private var _tune: ImageVector? = null
    val Tune: ImageVector
        get() {
            _tune?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Tune",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(3.0f, 18.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(5.0f)
                    verticalLineToRelative(-2.0f)
                    lineTo(4.0f, 17.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                    moveTo(3.0f, 6.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(9.0f)
                    lineTo(13.0f, 5.0f)
                    lineTo(4.0f, 5.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                    moveTo(13.0f, 20.0f)
                    verticalLineToRelative(-1.0f)
                    horizontalLineToRelative(7.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-7.0f)
                    verticalLineToRelative(-1.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    close()
                    moveTo(7.0f, 10.0f)
                    verticalLineToRelative(1.0f)
                    lineTo(4.0f, 11.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(3.0f)
                    verticalLineToRelative(1.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-4.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                    moveTo(21.0f, 12.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-9.0f)
                    verticalLineToRelative(2.0f)
                    horizontalLineToRelative(9.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    close()
                    moveTo(16.0f, 9.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    lineTo(17.0f, 7.0f)
                    horizontalLineToRelative(3.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(-0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-3.0f)
                    lineTo(17.0f, 4.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(4.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    close()
                }
            }.build().also { _tune = it }
        }

    private var _undo: ImageVector? = null
    val Undo: ImageVector
        get() {
            _undo?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Undo",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.5f, 8.0f)
                    curveToRelative(-2.65f, 0.0f, -5.05f, 0.99f, -6.9f, 2.6f)
                    lineTo(3.71f, 8.71f)
                    curveTo(3.08f, 8.08f, 2.0f, 8.52f, 2.0f, 9.41f)
                    verticalLineTo(15.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(5.59f)
                    curveToRelative(0.89f, 0.0f, 1.34f, -1.08f, 0.71f, -1.71f)
                    lineToRelative(-1.91f, -1.91f)
                    curveToRelative(1.39f, -1.16f, 3.16f, -1.88f, 5.12f, -1.88f)
                    curveToRelative(3.16f, 0.0f, 5.89f, 1.84f, 7.19f, 4.5f)
                    curveToRelative(0.27f, 0.56f, 0.91f, 0.84f, 1.5f, 0.64f)
                    curveToRelative(0.71f, -0.23f, 1.07f, -1.04f, 0.75f, -1.72f)
                    curveTo(20.23f, 10.42f, 16.65f, 8.0f, 12.5f, 8.0f)
                    close()
                }
            }.build().also { _undo = it }
        }

    private var _uploadFile: ImageVector? = null
    val UploadFile: ImageVector
        get() {
            _uploadFile?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.UploadFile",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(19.41f, 7.41f)
                    lineToRelative(-4.83f, -4.83f)
                    curveTo(14.21f, 2.21f, 13.7f, 2.0f, 13.17f, 2.0f)
                    horizontalLineTo(6.0f)
                    curveTo(4.9f, 2.0f, 4.01f, 2.9f, 4.01f, 4.0f)
                    lineTo(4.0f, 20.0f)
                    curveToRelative(0.0f, 1.1f, 0.89f, 2.0f, 1.99f, 2.0f)
                    horizontalLineTo(18.0f)
                    curveToRelative(1.1f, 0.0f, 2.0f, -0.9f, 2.0f, -2.0f)
                    verticalLineTo(8.83f)
                    curveTo(20.0f, 8.3f, 19.79f, 7.79f, 19.41f, 7.41f)
                    close()
                    moveTo(14.8f, 15.0f)
                    horizontalLineTo(13.0f)
                    verticalLineToRelative(3.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    reflectiveCurveToRelative(-1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-3.0f)
                    horizontalLineTo(9.21f)
                    curveToRelative(-0.45f, 0.0f, -0.67f, -0.54f, -0.35f, -0.85f)
                    lineToRelative(2.8f, -2.79f)
                    curveToRelative(0.2f, -0.19f, 0.51f, -0.19f, 0.71f, 0.0f)
                    lineToRelative(2.79f, 2.79f)
                    curveTo(15.46f, 14.46f, 15.24f, 15.0f, 14.8f, 15.0f)
                    close()
                    moveTo(14.0f, 9.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineTo(3.5f)
                    lineTo(18.5f, 9.0f)
                    horizontalLineTo(14.0f)
                    close()
                }
            }.build().also { _uploadFile = it }
        }

    private var _visibility: ImageVector? = null
    val Visibility: ImageVector
        get() {
            _visibility?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Visibility",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 4.0f)
                    curveTo(7.0f, 4.0f, 2.73f, 7.11f, 1.0f, 11.5f)
                    curveTo(2.73f, 15.89f, 7.0f, 19.0f, 12.0f, 19.0f)
                    reflectiveCurveToRelative(9.27f, -3.11f, 11.0f, -7.5f)
                    curveTo(21.27f, 7.11f, 17.0f, 4.0f, 12.0f, 4.0f)
                    close()
                    moveTo(12.0f, 16.5f)
                    curveToRelative(-2.76f, 0.0f, -5.0f, -2.24f, -5.0f, -5.0f)
                    reflectiveCurveToRelative(2.24f, -5.0f, 5.0f, -5.0f)
                    reflectiveCurveToRelative(5.0f, 2.24f, 5.0f, 5.0f)
                    reflectiveCurveToRelative(-2.24f, 5.0f, -5.0f, 5.0f)
                    close()
                    moveTo(12.0f, 8.5f)
                    curveToRelative(-1.66f, 0.0f, -3.0f, 1.34f, -3.0f, 3.0f)
                    reflectiveCurveToRelative(1.34f, 3.0f, 3.0f, 3.0f)
                    reflectiveCurveToRelative(3.0f, -1.34f, 3.0f, -3.0f)
                    reflectiveCurveToRelative(-1.34f, -3.0f, -3.0f, -3.0f)
                    close()
                }
            }.build().also { _visibility = it }
        }

    private var _visibilityOff: ImageVector? = null
    val VisibilityOff: ImageVector
        get() {
            _visibilityOff?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.VisibilityOff",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 6.5f)
                    curveToRelative(2.76f, 0.0f, 5.0f, 2.24f, 5.0f, 5.0f)
                    curveToRelative(0.0f, 0.51f, -0.1f, 1.0f, -0.24f, 1.46f)
                    lineToRelative(3.06f, 3.06f)
                    curveToRelative(1.39f, -1.23f, 2.49f, -2.77f, 3.18f, -4.53f)
                    curveTo(21.27f, 7.11f, 17.0f, 4.0f, 12.0f, 4.0f)
                    curveToRelative(-1.27f, 0.0f, -2.49f, 0.2f, -3.64f, 0.57f)
                    lineToRelative(2.17f, 2.17f)
                    curveToRelative(0.47f, -0.14f, 0.96f, -0.24f, 1.47f, -0.24f)
                    close()
                    moveTo(2.71f, 3.16f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(1.97f, 1.97f)
                    curveTo(3.06f, 7.83f, 1.77f, 9.53f, 1.0f, 11.5f)
                    curveTo(2.73f, 15.89f, 7.0f, 19.0f, 12.0f, 19.0f)
                    curveToRelative(1.52f, 0.0f, 2.97f, -0.3f, 4.31f, -0.82f)
                    lineToRelative(2.72f, 2.72f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(4.13f, 3.16f)
                    curveToRelative(-0.39f, -0.39f, -1.03f, -0.39f, -1.42f, 0.0f)
                    close()
                    moveTo(12.0f, 16.5f)
                    curveToRelative(-2.76f, 0.0f, -5.0f, -2.24f, -5.0f, -5.0f)
                    curveToRelative(0.0f, -0.77f, 0.18f, -1.5f, 0.49f, -2.14f)
                    lineToRelative(1.57f, 1.57f)
                    curveToRelative(-0.03f, 0.18f, -0.06f, 0.37f, -0.06f, 0.57f)
                    curveToRelative(0.0f, 1.66f, 1.34f, 3.0f, 3.0f, 3.0f)
                    curveToRelative(0.2f, 0.0f, 0.38f, -0.03f, 0.57f, -0.07f)
                    lineTo(14.14f, 16.0f)
                    curveToRelative(-0.65f, 0.32f, -1.37f, 0.5f, -2.14f, 0.5f)
                    close()
                    moveTo(14.97f, 11.17f)
                    curveToRelative(-0.15f, -1.4f, -1.25f, -2.49f, -2.64f, -2.64f)
                    lineToRelative(2.64f, 2.64f)
                    close()
                }
            }.build().also { _visibilityOff = it }
        }

    private var _warning: ImageVector? = null
    val Warning: ImageVector
        get() {
            _warning?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Warning",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(4.47f, 21.0f)
                    horizontalLineToRelative(15.06f)
                    curveToRelative(1.54f, 0.0f, 2.5f, -1.67f, 1.73f, -3.0f)
                    lineTo(13.73f, 4.99f)
                    curveToRelative(-0.77f, -1.33f, -2.69f, -1.33f, -3.46f, 0.0f)
                    lineTo(2.74f, 18.0f)
                    curveToRelative(-0.77f, 1.33f, 0.19f, 3.0f, 1.73f, 3.0f)
                    close()
                    moveTo(12.0f, 14.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, -0.45f, -1.0f, -1.0f)
                    verticalLineToRelative(-2.0f)
                    curveToRelative(0.0f, -0.55f, 0.45f, -1.0f, 1.0f, -1.0f)
                    reflectiveCurveToRelative(1.0f, 0.45f, 1.0f, 1.0f)
                    verticalLineToRelative(2.0f)
                    curveToRelative(0.0f, 0.55f, -0.45f, 1.0f, -1.0f, 1.0f)
                    close()
                    moveTo(13.0f, 18.0f)
                    horizontalLineToRelative(-2.0f)
                    verticalLineToRelative(-2.0f)
                    horizontalLineToRelative(2.0f)
                    verticalLineToRelative(2.0f)
                    close()
                }
            }.build().also { _warning = it }
        }

    private var _warningAmber: ImageVector? = null
    val WarningAmber: ImageVector
        get() {
            _warningAmber?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.WarningAmber",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(12.0f, 5.99f)
                    lineTo(19.53f, 19.0f)
                    lineTo(4.47f, 19.0f)
                    lineTo(12.0f, 5.99f)
                    moveTo(2.74f, 18.0f)
                    curveToRelative(-0.77f, 1.33f, 0.19f, 3.0f, 1.73f, 3.0f)
                    horizontalLineToRelative(15.06f)
                    curveToRelative(1.54f, 0.0f, 2.5f, -1.67f, 1.73f, -3.0f)
                    lineTo(13.73f, 4.99f)
                    curveToRelative(-0.77f, -1.33f, -2.69f, -1.33f, -3.46f, 0.0f)
                    lineTo(2.74f, 18.0f)
                    close()
                    moveTo(11.0f, 11.0f)
                    verticalLineToRelative(2.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    reflectiveCurveToRelative(1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-2.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    reflectiveCurveToRelative(-1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                    moveTo(11.0f, 16.0f)
                    horizontalLineToRelative(2.0f)
                    verticalLineToRelative(2.0f)
                    horizontalLineToRelative(-2.0f)
                    close()
                }
            }.build().also { _warningAmber = it }
        }

    private var _widgets: ImageVector? = null
    val Widgets: ImageVector
        get() {
            _widgets?.let { return it }
            return ImageVector.Builder(
                name = "Rounded.Widgets",
                defaultWidth = 24.dp,
                defaultHeight = 24.dp,
                viewportWidth = 24.0f,
                viewportHeight = 24.0f,
            ).apply {
                path(fill = SolidColor(Color.Black)) {
                    moveTo(13.0f, 14.0f)
                    verticalLineToRelative(6.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(6.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-6.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    horizontalLineToRelative(-6.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                    moveTo(4.0f, 21.0f)
                    horizontalLineToRelative(6.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    verticalLineToRelative(-6.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    lineTo(4.0f, 13.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    verticalLineToRelative(6.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    close()
                    moveTo(3.0f, 4.0f)
                    verticalLineToRelative(6.0f)
                    curveToRelative(0.0f, 0.55f, 0.45f, 1.0f, 1.0f, 1.0f)
                    horizontalLineToRelative(6.0f)
                    curveToRelative(0.55f, 0.0f, 1.0f, -0.45f, 1.0f, -1.0f)
                    lineTo(11.0f, 4.0f)
                    curveToRelative(0.0f, -0.55f, -0.45f, -1.0f, -1.0f, -1.0f)
                    lineTo(4.0f, 3.0f)
                    curveToRelative(-0.55f, 0.0f, -1.0f, 0.45f, -1.0f, 1.0f)
                    close()
                    moveTo(15.95f, 2.4f)
                    lineTo(11.7f, 6.64f)
                    curveToRelative(-0.39f, 0.39f, -0.39f, 1.02f, 0.0f, 1.41f)
                    lineToRelative(4.25f, 4.25f)
                    curveToRelative(0.39f, 0.39f, 1.02f, 0.39f, 1.41f, 0.0f)
                    lineToRelative(4.25f, -4.25f)
                    curveToRelative(0.39f, -0.39f, 0.39f, -1.02f, 0.0f, -1.41f)
                    lineTo(17.37f, 2.4f)
                    curveToRelative(-0.39f, -0.39f, -1.03f, -0.39f, -1.42f, 0.0f)
                    close()
                }
            }.build().also { _widgets = it }
        }

}
