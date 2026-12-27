package app.crosstalk.android

import android.animation.ValueAnimator
import android.app.UiModeManager
import android.os.Build
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.size
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.graphics.PathParser
import org.json.JSONObject

@Composable
internal fun deviceColors(): ColorScheme {
    val context = LocalContext.current
    val dark = isSystemInDarkTheme()
    return if (Build.VERSION.SDK_INT >= 31) {
        if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
    } else if (dark) darkColorScheme(
        primary = Color(0xFF83DBBD), onPrimary = Color(0xFF00382B),
        primaryContainer = Color(0xFF00513F), onPrimaryContainer = Color(0xFF9FF7D9),
        surface = Color(0xFF101513), onSurface = Color(0xFFE0E5E1),
        surfaceContainer = Color(0xFF1D2522), surfaceContainerHigh = Color(0xFF27302C),
    ) else lightColorScheme(
        primary = Color(0xFF006B54), onPrimary = Color.White,
        primaryContainer = Color(0xFFAEF0D7), onPrimaryContainer = Color(0xFF00382B),
        surface = Color(0xFFF5FAF7), onSurface = Color(0xFF151D1A),
        surfaceContainer = Color(0xFFE9F1EB), surfaceContainerHigh = Color(0xFFE2ECE7),
    )
}

internal fun isDark(colors: ColorScheme) = colors.surface.luminance() < 0.4f

/** Keep the accent where it reads as text against the actual list background. */
internal fun ColorScheme.headingColor(): Color {
    val paper = background.luminance() + 0.05f
    fun ratio(ink: Color): Float {
        val text = ink.luminance() + 0.05f
        return maxOf(paper, text) / minOf(paper, text)
    }
    return when {
        ratio(primary) >= 4.5f -> primary
        ratio(onBackground) >= 4.5f -> onBackground
        ratio(Color.Black) > ratio(Color.White) -> Color.Black
        else -> Color.White
    }
}

private fun Color.hex() = "#%06X".format(toArgb() and 0xFFFFFF)

@Composable
internal fun deviceAppearance(colors: ColorScheme): JSONObject = JSONObject()
    .put("scheme", if (isSystemInDarkTheme()) "dark" else "light")
    .put("accent", colors.primary.hex())
    .put("palette", JSONObject()
        .put("page", colors.surface.hex()).put("panel", colors.surfaceContainer.hex())
        .put("raised", colors.surfaceContainerHigh.hex()).put("ink", colors.onSurface.hex())
        .put("ink2", colors.onSurfaceVariant.hex()).put("accent", colors.primary.hex())
        .put("onAccent", colors.onPrimary.hex()).put("line", colors.outlineVariant.hex())
        .put("danger", colors.error.hex()))
    .put("contrast", Build.VERSION.SDK_INT >= 34 && (LocalContext.current.getSystemService(UiModeManager::class.java)?.contrast ?: 0f) > 0f)
    .put("reduceTransparency", false)
    .put("reduceMotion", !ValueAnimator.areAnimatorsEnabled()).put("textScale", 1) // Android WebView applies the system font size.

internal fun color(value: String, fallback: Color): Color =
    if (value.matches(Regex("#[a-fA-F0-9]{6}"))) Color(android.graphics.Color.parseColor(value)) else fallback

internal fun colorsFor(style: JSONObject?, base: ColorScheme): ColorScheme {
    if (style == null || style.text("mode") == "platform") return base
    val palette = style.optJSONObject("colors") ?: return base
    fun get(key: String, fallback: Color) = color(palette.text(key), fallback)
    val accent = get("accent", base.primary)
    val ink = get("ink", base.onSurface)
    val sheet = get("panel", base.surfaceContainer)
    val page = get("page", base.surface)
    return base.copy(
        background = page, onBackground = ink,
        surface = page, onSurface = ink, onSurfaceVariant = get("ink2", base.onSurfaceVariant),
        surfaceContainerLow = lerp(page, sheet, .82f), surfaceContainerLowest = page,
        surfaceContainer = sheet, surfaceContainerHigh = get("raised", base.surfaceContainerHigh),
        surfaceContainerHighest = get("raised", sheet), primary = accent, onPrimary = get("onAccent", base.onPrimary),
        primaryContainer = lerp(sheet, accent, 0.18f), onPrimaryContainer = ink,
        secondary = accent, onSecondary = get("onAccent", base.onPrimary),
        secondaryContainer = lerp(sheet, accent, 0.16f), onSecondaryContainer = ink,
        outlineVariant = get("line", base.outlineVariant), error = get("danger", base.error),
    )
}

// Outlines use the bridge's 24-unit viewbox. Unrecognized names can carry an outline from a newer hub.
private val outlines = mapOf(
    "plus" to "M12 5V19 M5 12H19",
    "more" to "M12 5h.02 M12 12h.02 M12 19h.02",
    "back" to "M20 12H4 M11 5L4 12L11 19",
    "search" to "M16.6 16.6L21 21 M18 11A7 7 0 1 1 4 11A7 7 0 1 1 18 11",
    "pin" to "M8 4H16 M9 4V10L6 14H18L15 10V4 M12 14V21",
    "sliders" to "M3 7H7 M11 7H21 M3 17H13 M17 17H21 M7 5H11V9H7Z M13 15H17V19H13Z",
    "bookmark" to "M6 21V4Q6 3 7 3H17Q18 3 18 4V21L12 17Z",
    "archive" to "M3 4H21V8H3Z M5 8V20H19V8 M10 12H14",
    "edit" to "M4 16L16 4L20 8L8 20H4Z M13 7L17 11",
    "paste" to "M8 5H5Q4 5 4 6V20Q4 21 5 21H19Q20 21 20 20V6Q20 5 19 5H16 M9 3H15V7H9Z M8 12H16M8 16H13",
    "share" to "M8 11L16 6 M8 13L16 18 M8 12A2.5 2.5 0 1 0 3 12A2.5 2.5 0 1 0 8 12 M21 5A2.5 2.5 0 1 0 16 5A2.5 2.5 0 1 0 21 5 M21 19A2.5 2.5 0 1 0 16 19A2.5 2.5 0 1 0 21 19",
    "computer" to "M3 5H21V17H3Z M12 17V20 M8 20H16",
    "screen" to "M4 4H20Q22 4 22 6V15Q22 17 20 17H4Q2 17 2 15V6Q2 4 4 4Z M12 17V20 M8 20H16",
    "terminal" to "M5 4H19Q21 4 21 6V18Q21 20 19 20H5Q3 20 3 18V6Q3 4 5 4Z M7 9L10 12L7 15 M13 15H17",
    "list" to "M4 6H5 M9 6H20 M4 12H5 M9 12H20 M4 18H5 M9 18H20",
    "up" to "M6 15L12 9L18 15",
    "chat" to "M5 4H19Q21 4 21 6V15Q21 17 19 17H10L4 21V17Q3 17 3 15V6Q3 4 5 4Z M8 9H16 M8 13H13",
    "check" to "M4 12L10 18L20 6",
    "close" to "M6 6L18 18M18 6L6 18",
    "settings" to "M10 3H14L15 6L18 6L20.5 10L18.5 12L20.5 14L18 18L15 18L14 21H10L9 18L6 18L3.5 14L5.5 12L3.5 10L6 6L9 6Z M15 12A3 3 0 1 0 9 12A3 3 0 1 0 15 12",
    "group" to "M13 8A4 4 0 1 0 5 8A4 4 0 1 0 13 8 M2 20Q2 14 9 14Q16 14 16 20 M16 5Q21 8 16 11 M18 14Q22 15 22 20",
    "down" to "M6 9L12 15L18 9",
    "right" to "M9 6L15 12L9 18",
    "waiting" to "M12 7V13 M12 17H12.1 M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12",
    "queued" to "M12 6V12L16 14 M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12",
)

@Composable
internal fun Symbol(name: String, path: String = "", tint: Color = LocalContentColor.current, size: Int = 24) {
    val outline = remember(name, path) {
        val data = outlines[name] ?: path.takeIf { it.length in 1..16384 } ?: outlines.getValue("more")
        runCatching { PathParser.createPathFromPathData(data).asComposePath() }
            .getOrElse { PathParser.createPathFromPathData(outlines.getValue("more")).asComposePath() }
    }
    Canvas(Modifier.size(size.dp)) {
        val reverse = layoutDirection == LayoutDirection.Rtl && name in setOf("back", "right")
        withTransform({
            if (reverse) translate(this@Canvas.size.width, 0f)
            scale(this@Canvas.size.width / (if (reverse) -24f else 24f), this@Canvas.size.height / 24f, androidx.compose.ui.geometry.Offset.Zero)
        }) {
            drawPath(outline, tint, style = Stroke(if (name == "more") 3.7f else 1.95f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

/** Agent artwork uses a filled SVG with holes. No XML, resources or script are accepted. */
@Composable
internal fun AgentGlyph(mark: Mark?, size: Int, tint: Color) {
    val glyph = remember(mark?.path, mark?.box) {
        val box = IconBox.read(mark?.box.orEmpty()) ?: return@remember null
        val path = mark?.path?.takeIf { it.length in 1..65536 } ?: return@remember null
        runCatching {
            val outline = PathParser.createPathFromPathData(path).asComposePath()
            outline.fillType = PathFillType.EvenOdd
            outline to box
        }.getOrNull()
    }
    if (glyph == null) {
        Symbol(if (mark?.name == "group") "group" else "chat", tint = tint, size = size)
        return
    }
    Canvas(Modifier.size(size.dp).clipToBounds()) {
        val (outline, box) = glyph
        val ratio = this.size.minDimension / maxOf(box.width, box.height)
        withTransform({
            translate(center.x - ratio * (box.x + box.width / 2), center.y - ratio * (box.y + box.height / 2))
            scale(ratio, ratio, Offset.Zero)
        }) { drawPath(outline, tint) }
    }
}
