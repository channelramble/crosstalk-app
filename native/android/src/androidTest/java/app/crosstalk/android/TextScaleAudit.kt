package app.crosstalk.android

import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/** Compare equal text in one real message and a platform label at the same nominal size. */
@RunWith(AndroidJUnit4::class)
class TextScaleAudit {
    @Test fun matchingWebAndNativeSizes() {
        requireEmulator()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        if (InstrumentationRegistry.getArguments().getString("pass")?.startsWith("scale") == true) {
            pairFixture(Vault(context))
        }
        check(Vault(context).load()?.home == "http://127.0.0.1:8451")
        val expected = checkNotNull(InstrumentationRegistry.getArguments().getString("scale")).toFloat()
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            // The list scene picks Android's own look. The app starts in Crosstalk's, whose sizes aren't Android's.
            for (scene in listOf("list", "chat")) {
                // The way there leads through Settings, which a hosted emulator with software graphics can take 20 seconds to draw.
                scenario.waitForPage("Show the $scene for the text size check", timeout = 150_000) { "return window.ctPreview?.('$scene','dark') === true;" }
            }
            scenario.checkMessageScale(expected)
        }
    }
}

internal fun ActivityScenario<MainActivity>.checkMessageScale(expected: Float) {
    var scale = 0f
    onActivity { scale = it.resources.configuration.fontScale }
    check(abs(scale - expected) < .01f)
    awaitStack(list = false)
    var pageWidth = 0.0
    var bridgeScale = 0.0
    var nominal = 0f
    waitForPage("Measure a message at the system text size", accept = { raw ->
        val metrics = runCatching { JSONArray(raw) }.getOrNull()
        if (metrics == null) false else {
            pageWidth = metrics.optDouble(0)
            bridgeScale = metrics.optDouble(1)
            nominal = metrics.optDouble(2).toFloat()
            pageWidth > 0 && bridgeScale > 0 && nominal in 12f..24f
        }
    }) {
        """
        // Measure a word in the rendered production paragraph. A hidden
        // probe with an explicitly assigned font misses inherited scaling.
        const paragraph = Array.from(document.querySelectorAll('.msg.agent .md p'))
            .find(p => p.textContent.includes('I can save the calendar'));
        if (!paragraph || document.fonts.status !== 'loaded') return false;
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        const nominal = parseFloat(getComputedStyle(paragraph).getPropertyValue('--p-type'));
        const word = 'calendar';
        while (walker.nextNode()) {
            const node = walker.currentNode, start = node.data.indexOf(word);
            if (start < 0) continue;
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, start + word.length);
            const rects = range.getClientRects();
            if (rects.length !== 1) return false;
            return [rects[0].width, window.crosstalkNative.look.textScale, nominal];
        }
        return false;
        """
    }
    var nativeWidth = 0f
    var zoom = 0
    onActivity { activity ->
        val label = TextView(activity).apply {
            textSize = nominal
            text = "calendar"
        }
        val metrics = activity.resources.displayMetrics
        nativeWidth = label.paint.measureText(label.text.toString()) / metrics.density
        zoom = messageTextZoom(metrics)
        check(abs(zoom / 100f - label.textSize / (nominal * metrics.density)) < .01f)
    }
    fixtureStage("Font scale $scale, nominal=$nominal sp, message=$pageWidth dp, Android=$nativeWidth dp, bridge=$bridgeScale, zoom=$zoom%")
    check(bridgeScale == 1.0)
    // Only font rasterization and letter spacing should differ.
    check(abs(pageWidth / nativeWidth - 1) < .08) { "Web and Android text differ at $scale" }
}
