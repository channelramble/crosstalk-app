package app.crosstalk.android

import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LivePreviews {
    @Test fun capturePairedApp() {
        requireEmulator()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val scheme = InstrumentationRegistry.getArguments().getString("scheme")
        check(scheme == "light" || scheme == "dark")
        fixtureStage("Setting up $scheme previews")
        val vault = Vault(context)
        val pass = InstrumentationRegistry.getArguments().getString("pass")
        if (scheme == "light" || pass == "dark") pairFixture(vault)
        check(vault.load()?.home == "http://127.0.0.1:8451")
        val audit = InstrumentationRegistry.getArguments().getString("audit") == "yes"
        val failed = mutableListOf<String>()
        try {
            fixtureStage("Launching the paired app")
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                // onActivity executes on the application's main thread. A failed
                // assertion there kills instrumentation before it can report the step.
                var dark = false
                scenario.onActivity {
                    dark = it.resources.configuration.uiMode and
                        Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
                }
                check(dark == (scheme == "dark")) { "The emulator did not switch to $scheme mode" }
                // The two themes have a boot of their own. The software graphics the
                // hosted emulator used at first crashed on the light console theme.
                val main = listOf("list", "chat", "sheet", "settings")
                val scenes = when (pass) {
                    "themes" -> listOf("console", "custom")
                    "light" -> main
                    else -> main + listOf("custom", "console")
                }
                for (scene in scenes) {
                    fixtureStage("Preparing $scene in $scheme mode")
                    try {
                        scenario.waitForPage("Prepare $scene in $scheme mode", timeout = 65_000) {
                            if (scene != "custom") "return window.ctPreview?.('$scene','$scheme') === true;"
                            else {
                                // WebView can deliver the theme settings route again after
                                // the tile changes. Wait for persistence and drive the same
                                // destination until the real garden chat has mounted.
                                val theme = if (scheme == "dark") "ocean" else "paper"
                                """
                                if (!window.ctGarden) return false;
                                if (JSON.parse(localStorage.getItem('crosstalk.theme.v1'))?.theme !== '$theme') {
                                    window.ctPreview?.('custom','$scheme');
                                    return false;
                                }
                                if (location.hash.startsWith('#/settings')) {
                                    location.hash = '#/room/' + window.ctGarden;
                                    return false;
                                }
                                return document.documentElement.dataset.theme === '$theme'
                                  && !!document.querySelector('.approval')
                                  && !!document.querySelector('.msg.agent pre')
                                  && document.fonts.status !== 'loading';
                                """
                            }
                        }
                        scenario.awaitStack(scene == "list")
                        SystemClock.sleep(650)
                        scenario.awaitViewport(scene)
                        scenario.saveWindow("$scene-$scheme")
                        // The ordinary hosted preview uses a fresh emulator at default text size.
                        if (scene == "chat" && scheme == "dark" && pass == "dark") {
                            scenario.checkMessageScale(1f)
                        }
                    } catch (error: Throwable) {
                        if (error !is AssertionError && error !is IllegalStateException) throw error
                        failed.add(scene)
                        fixtureStage("Failed $scene in $scheme mode: ${error.javaClass.simpleName}")
                        scenario.diagnose("$scene-$scheme")
                    }
                }
                if (!dark && pass != "themes") {
                    scenario.noticeBelowBar()
                    scenario.homeEndedPairing(vault)
                }
            }
            check(failed.isEmpty()) { "Failed $scheme scenes: $failed" }
        } finally {
            // Night mode restarts instrumentation. Keep the fixture only through the audit.
            if (scheme == "dark" && !audit) {
                vault.forget()
                runBlocking(Dispatchers.Main) { clearWebProfile() }
            }
        }
    }

    private fun ActivityScenario<MainActivity>.noticeBelowBar() {
        for (scene in listOf("list", "settings")) {
            waitForPage("Restore the platform $scene") { "return window.ctPreview?.('$scene','light') === true;" }
            awaitStack(scene == "list")
        }
        // Model a new index on the disposable hub. The actual visibility event,
        // version check and page banner do all the work. Never inject UI.
        waitForPage("Check for a newer page in Settings") {
            """
            if (!document.querySelector('.settings-page-row')) return false;
            const original = window.fetch;
            window.fetch = (path, options) => {
              if (String(path) === location.origin + '/' && options?.cache === 'no-store') {
                window.fetch = original;
                return Promise.resolve(new Response('assets/index-Updated.js'));
              }
              return original.call(window, path, options);
            };
            document.dispatchEvent(new Event('visibilitychange'));
            return true;
            """
        }
        waitForPage("Update notice clears the native bar") {
            """
            const strip = document.querySelector('.main > .conn-strip.update-banner');
            const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--native-top'));
            return top > 30 && strip && strip.getBoundingClientRect().top >= top - 2 &&
              strip.querySelector('button')?.getBoundingClientRect().height > 12;
            """
        }
        SystemClock.sleep(650)
        saveWindow("notice-light")
    }

    private fun ActivityScenario<MainActivity>.homeEndedPairing(vault: Vault) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val original = checkNotNull(vault.load())
        val shed = Session.paired("https://garden.invalid", "fixture-only", "Garden shed")
        val linked = checkNotNull(original.adding(shed))
        val machine = checkNotNull(linked.byKey(shed.home))
        val key = "name." + machine.id
        val ended = context.assets.open("fixtures/signed-out-by-home.json").bufferedReader().use { JSONObject(it.readText()) }
        try {
            context.options.edit().putString(key, "Garden shed").apply()
            // Add a second machine only to the native store. This document
            // must never open a network connection to a non-fixture host.
            waitForPage("Store two pairings on the test phone") {
                "window.crosstalkNative.post(" + JSONObject.quote(linked.json.toString()) + "); return true;"
            }
            awaitCondition { vault.load()?.byId(machine.id) != null }
            // A saved share outside the automatic replay interval waits for a person.
            val share = ReplyDrafts.share(linked, machine, "garden", "Water the basil.", emptyList()).put("at", 1L)
            ReplyDrafts.saveShare(context, share, TransferLease())
            var posted = false
            onActivity { activity ->
                val web = activity.window.decorView.webView() ?: return@onActivity
                if (!HubAddress.application(web.url.orEmpty(), original.home)) return@onActivity
                web.evaluateJavascript("window.crosstalkNative.post(" + JSONObject.quote(ended.toString()) + ")", null)
                posted = true
            }
            check(posted)
            val automation = instrumentation.uiAutomation
            automation.includeAppWindows()
            fun has(node: AccessibilityNodeInfo, label: String): Boolean =
                node.text?.toString()?.contains(label) == true ||
                    (0 until node.childCount).any { node.getChild(it)?.let { child -> has(child, label) } == true }
            awaitCondition {
                automation.appRoots(context.packageName).any { root ->
                    has(root, ended.getString("ended")) && has(root, "Open Garden shed") && has(root, original.home)
                }
            }
            SystemClock.sleep(500)
            saveWindow("ended-light")
            check(vault.load()?.machines?.map { it.id } == linked.machines.map { it.id })
            check(runBlocking { ReplyDrafts.pending(context) }.single().text("serial") == share.text("serial"))
            check(context.options.getString(key, null) == "Garden shed")
            fixtureStage("Home-ended sign-in kept both machines, a draft, settings, the address and the exact reason")
        } finally {
            ReplyDrafts.clear(context)
            context.options.edit().remove(key).apply()
            vault.save(original)
        }
    }
}
