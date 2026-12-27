package app.crosstalk.android

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class Screenshots {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test fun sampleListAndChat() {
        // Only capture in the emulator job, never a person's screen during connectedCheck.
        val scheme = InstrumentationRegistry.getArguments().getString("scheme")
        assumeTrue(scheme in listOf("light", "dark"))
        val context = instrumentation.targetContext
        for (screen in listOf("list", "chat")) {
            val intent = Intent(context, MainActivity::class.java)
                .putExtra("sample", true).putExtra("screen", screen)
            ActivityScenario.launch<MainActivity>(intent).use { scenario ->
                awaitCondition {
                    var ready = false
                    scenario.onActivity { activity ->
                        val dark = activity.resources.configuration.uiMode and
                            Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
                        assertEquals(scheme == "dark", dark)
                        val web = activity.window.decorView.webView()
                        ready = web != null && web.progress == 100 && web.url?.startsWith("https://demo.invalid") == true &&
                            (web.isShown && web.alpha == 1f) == (screen == "chat") && activity.hasWindowFocus()
                    }
                    ready
                }
                instrumentation.waitForIdleSync()
                SystemClock.sleep(1_200)
                scenario.onActivity { check(it.hasWindowFocus()) }
                val shot = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
                assertTrue(shot.width > 0 && shot.height > shot.width)
                File(context.filesDir, "phase1-android-$screen-$scheme.png").outputStream().use {
                    check(shot.compress(Bitmap.CompressFormat.PNG, 100, it))
                }
                shot.recycle()
            }
        }
    }
}

internal fun View.webView(): WebView? {
    if (this is WebView) return this
    if (this is ViewGroup) {
        for (index in 0 until childCount) getChildAt(index).webView()?.let { return it }
    }
    return null
}

internal fun awaitCondition(timeout: Long = 25_000, pause: Long = 100, predicate: () -> Boolean) {
    val end = SystemClock.elapsedRealtime() + timeout
    while (SystemClock.elapsedRealtime() < end) {
        if (predicate()) return
        SystemClock.sleep(pause)
    }
    error("Timed out waiting for the Android screen")
}
