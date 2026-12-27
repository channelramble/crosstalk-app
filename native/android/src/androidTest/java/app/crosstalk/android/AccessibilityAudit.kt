package app.crosstalk.android

import android.animation.ValueAnimator
import android.app.UiModeManager
import android.os.SystemClock
import android.view.View
import androidx.compose.ui.test.junit4.accessibility.enableAccessibilityChecks
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.tryPerformAccessibilityChecks
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AccessibilityAudit {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = createAndroidComposeRule<MainActivity>()
    private val isolated = object : ExternalResource() {
        override fun before() {
            requireEmulator()
            if (InstrumentationRegistry.getArguments().getString("pass") == "accessibility") {
                pairFixture(Vault(instrumentation.targetContext))
            }
            check(Vault(instrumentation.targetContext).load()?.home == "http://127.0.0.1:8451")
        }
        override fun after() {
            Vault(instrumentation.targetContext).forget()
            runBlocking(Dispatchers.Main) { clearWebProfile() }
        }
    }

    // Check the emulator and the synthetic pairing before the activity may start.
    @get:Rule val rules: RuleChain = RuleChain.outerRule(isolated).around(app)

    @Test fun largeTextAndRightToLeft() {
        val scenario = app.activityRule.scenario
        // The v2 Compose rule owns the frame clock. Sleeping and polling the
        // WebView alone never advances the loading → session → AndroidView
        // recompositions after the keyring and network checks return.
        val tick: () -> Unit = { app.mainClock.advanceTimeBy(200L) }
        scenario.waitForPage("Open accessible list", timeout = 75_000, tick = tick) {
            "return window.ctPreview?.('list','dark') === true;"
        }
        scenario.awaitStack(list = true, tick = tick)
        app.waitForIdle()
        SystemClock.sleep(800)
        scenario.awaitViewport("list")
        scenario.saveWindow("accessibility-dark")
        app.enableAccessibilityChecks()
        // A scanner finding on the list should not discard the chat picture.
        val listCheck = runCatching { app.onRoot().tryPerformAccessibilityChecks() }
        var scale = 0f
        var rtl = false
        var contrast = 0f
        var motion = true
        scenario.onActivity {
            val configuration = it.resources.configuration
            scale = configuration.fontScale
            rtl = configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
            contrast = it.getSystemService(UiModeManager::class.java)?.contrast ?: 0f
            motion = ValueAnimator.areAnimatorsEnabled()
        }
        fixtureStage("Accessibility scale=$scale rtl=$rtl contrast=$contrast animations=$motion")
        scenario.waitForPage("Open accessible chat", tick = tick) {
            "return window.ctPreview?.('chat','dark') === true;"
        }
        scenario.awaitStack(list = false, tick = tick)
        app.waitForIdle()
        SystemClock.sleep(800)
        scenario.saveWindow("accessibility-chat-dark")
        val chatCheck = runCatching { app.onRoot().tryPerformAccessibilityChecks() }
        check(scale >= 1.99f) { "Expected Android's largest text size" }
        check(rtl) { "Expected RTL layout" }
        check(contrast > 0f) { "Expected high contrast" }
        check(!motion) { "Expected reduced motion" }
        listCheck.getOrThrow()
        chatCheck.getOrThrow()
    }
}
