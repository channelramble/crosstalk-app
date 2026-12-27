package app.crosstalk.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.UiAutomation
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.PixelCopy
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray

internal fun UiAutomation.includeAppWindows() {
    serviceInfo?.let { info ->
        info.flags = info.flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        serviceInfo = info
    }
}

// A notification or a system prompt can temporarily own the active window.
internal fun UiAutomation.appRoots(app: String, active: AccessibilityNodeInfo? = rootInActiveWindow) =
    (listOfNotNull(active) + windows.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
        .mapNotNull { it.root }).filter { it.packageName?.toString() == app }.distinctBy { it.windowId }

// Counts and flags only. Never print an address, a pairing value, a chat name or page text.
private data class WindowState(
    val focus: Boolean, val visible: Boolean, val fixture: Boolean, val alpha: Float?,
    val rows: Int?, val garden: Boolean,
)

private fun ActivityScenario<MainActivity>.windowState(): WindowState {
    var state: WindowState? = null
    onActivity { activity ->
        val web = activity.window.decorView.webView()
        val rows = activity.visibleList?.sections?.flatMap { it.rows }
        state = WindowState(activity.hasWindowFocus(), web?.isShown == true,
            web != null && HubAddress.application(web.url.orEmpty(), "http://127.0.0.1:8451"),
            web?.alpha, rows?.size, rows?.any { it.title == "Garden planner" } == true)
    }
    return checkNotNull(state)
}

internal fun ActivityScenario<MainActivity>.awaitStack(list: Boolean, timeout: Long = 25_000, tick: () -> Unit = {}) {
    var last: String? = null
    awaitCondition(timeout, pause = 250) {
        tick()
        val state = windowState()
        val summary = state.toString()
        if (last != summary) {
            fixtureStage(summary)
            last = summary
        }
        state.visible && state.fixture && if (list) state.garden && state.alpha == 0f else state.alpha == 1f
    }
}

// Presence in the DOM alone does not prove visibility. A collapsed scroller
// can still have the toolbar padding and thousands of pixels of hidden text.
internal fun ActivityScenario<MainActivity>.awaitViewport(scene: String) {
    var expected = 0
    onActivity { activity ->
        val web = activity.window.decorView.webView()
        expected = ((web?.height ?: 0) / activity.resources.displayMetrics.density).toInt()
    }
    var last = ""
    waitForPage("Visible content in $scene", timeout = 12_000, accept = { raw ->
        val metrics = runCatching { JSONArray(raw) }.getOrNull()
        if (metrics == null || metrics.length() != 13) false else {
            val (client, inner, visual, app) = List(4) { metrics.optInt(it) }
            val width = metrics.optInt(4)
            val messages = metrics.optInt(5)
            val readable = metrics.optInt(6)
            val items = metrics.optInt(7)
            val composer = metrics.optInt(8)
            val sheet = metrics.optInt(9)
            val body = metrics.optInt(10)
            val settings = metrics.optInt(11)
            val rows = metrics.optInt(12)
            val info = "$scene native=$expected client=$client inner=$inner visual=$visual app=$app " +
                "messages=${width}x$messages readable=$readable items=$items composer=$composer " +
                "dialog=$sheet body=$body settings=$settings rows=$rows"
            if (last != info) { fixtureStage(info); last = info }
            val tall = expected > 300 && client >= expected * .9 && app >= expected * .9
            tall && when (scene) {
                "list" -> true // awaitStack separately requires the native chat list.
                "sheet" -> sheet > 160 && body > 120
                "settings" -> settings > 160 && rows > 0
                else -> width > 200 && readable > 100 && composer >= 30 && (scene == "composer" || items > 0)
            }
        }
    }) {
        """
        const find = selector => document.querySelector(selector);
        const height = node => node?.clientHeight || 0;
        const usable = node => {
          if (!node) return 0;
          const style = getComputedStyle(node);
          return height(node) - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        };
        const count = (view, selector) => {
          if (!view) return 0;
          const rect = view.getBoundingClientRect();
          const top = rect.top + parseFloat(getComputedStyle(view).paddingTop);
          return [...view.querySelectorAll(selector)].filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && Math.min(r.bottom, rect.bottom) - Math.max(r.top, top) > 12;
          }).length;
        };
        const messages = find('.messages'), page = find('.main > .page');
        return [height(document.documentElement), innerHeight, visualViewport?.height || 0,
          height(find('.app')), messages?.clientWidth || 0, height(messages), usable(messages),
          count(messages, '.msg, .approval'), height(find('.composer textarea')),
          height(find('.dialog')), usable(find('.dialog-body')), usable(page),
          count(page, '.settings-page-row')].map(Math.round);
        """
    }
}

// A visible DOM can precede the first frame drawn by WebView. PixelCopy can
// succeed with just the native bars and an empty rectangle between them.
private fun Bitmap.hasBody(): Boolean {
    val first = getPixel(width / 8, height / 4)
    for (y in height / 4 until height * 3 / 4 step 7) {
        for (x in width / 8 until width * 7 / 8 step 7) {
            if (getPixel(x, y) != first) return true
        }
    }
    return false
}

// Copy the application's own composited pixels. Global focus can belong to an
// emulator overlay, which must not appear in the screenshots or block capture.
internal fun ActivityScenario<MainActivity>.saveWindow(scene: String) {
    requireEmulator()
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val destination = File(instrumentation.targetContext.filesDir, "a-android-$scene.png")
    repeat(5) { attempt ->
        val copied = CountDownLatch(1)
        var result = PixelCopy.ERROR_SOURCE_NO_DATA
        var buffer: Bitmap? = null
        var mode = Configuration.UI_MODE_NIGHT_UNDEFINED
        onActivity { activity ->
            mode = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
            val view = activity.window.decorView
            val web = view.webView()
            val expectedContent = if (scene == "ended-light") web == null
                else web != null && HubAddress.application(web.url.orEmpty(), "http://127.0.0.1:8451")
            if (!expectedContent || view.width <= 0 || view.height <= view.width || !view.isAttachedToWindow) {
                copied.countDown()
                return@onActivity
            }
            val image = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            buffer = image
            try {
                PixelCopy.request(activity.window, image, { code ->
                    result = code
                    copied.countDown()
                }, Handler(Looper.getMainLooper()))
            } catch (_: IllegalArgumentException) {
                copied.countDown()
            }
        }
        check(copied.await(15, TimeUnit.SECONDS)) { "Timed out copying the app window" }
        val image = buffer
        try {
            if (result == PixelCopy.SUCCESS && image != null) {
                if (!scene.startsWith("diagnostic-")) {
                    if (!image.hasBody()) {
                        check(attempt < 4) { "The middle of $scene stayed blank" }
                        fixtureStage("Waiting for the first painted frame of $scene")
                        SystemClock.sleep(350)
                        return@repeat
                    }
                    val expected = when (scene.substringAfterLast('-')) {
                        "dark" -> Configuration.UI_MODE_NIGHT_YES
                        "light" -> Configuration.UI_MODE_NIGHT_NO
                        else -> error("Missing capture scheme")
                    }
                    check(mode == expected) { "Android changed appearance before $scene" }
                }
                destination.outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                fixtureStage("Captured $scene")
                return
            }
        } finally { image?.recycle() }
        SystemClock.sleep(350)
    }
    error("Could not copy the paired app window")
}

internal fun ActivityScenario<MainActivity>.diagnose(scene: String) {
    runCatching { fixtureStage(windowState().toString()) }
    runCatching { saveWindow("diagnostic-$scene") }
        .onFailure { fixtureStage("No paired window for $scene") }
}
