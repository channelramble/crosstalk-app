package app.crosstalk.android

import android.util.DisplayMetrics
import android.util.TypedValue
import kotlin.math.roundToInt

// WebView's default zoom follows fontScale linearly. Android 14 and later
// apply a curve to sp instead. Use the platform's conversion for the normal
// message size, without adding another multiplier at the page bridge.
internal fun messageTextZoom(metrics: DisplayMetrics): Int {
    val nominal = 16f
    val pixels = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, nominal, metrics)
    return (100f * pixels / (nominal * metrics.density)).roundToInt().coerceAtLeast(1)
}
