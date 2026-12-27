package app.crosstalk.android

import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Test
import org.junit.runner.RunWith

/** Starts in another process after HubSmoke so neither a live WebView nor memory can satisfy this check. */
@RunWith(AndroidJUnit4::class)
class RestoreSmoke {
    @Test fun restoreThenForget() {
        requireEmulator()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val vault = Vault(context)
        val fixture = checkNotNull(vault.load())
        check(fixture.home == "http://127.0.0.1:8451")
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.waitForPage("Restore the selected theme, room and unsent draft") {
                    """
                    return JSON.parse(localStorage.getItem('crosstalk.theme.v1'))?.theme === 'paper' &&
                        document.querySelector('textarea[aria-label="Message"]')?.value === 'Remember the basil.';
                    """
                }
                // Signing out destroys the WebView, sometimes before its JS
                // callback can run. Post once and observe the native result.
                val frame = context.assets.open("fixtures/signed-out.json").bufferedReader().use { it.readText() }
                var requested = false
                scenario.onActivity { activity ->
                    val web = activity.window.decorView.webView() ?: return@onActivity
                    if (!web.isShown || !HubAddress.application(web.url.orEmpty(), fixture.home)) return@onActivity
                    web.evaluateJavascript("""
                        if (location.origin === 'http://127.0.0.1:8451' && location.pathname === '/' && !location.search) {
                            window.crosstalkNative.post(${org.json.JSONObject.quote(frame)});
                        }
                    """.trimIndent(), null)
                    requested = true
                }
                check(requested)
                fun pairing(node: AccessibilityNodeInfo): Boolean =
                    (node.isVisibleToUser && node.text?.toString() == "Connect to Crosstalk") ||
                        (0 until node.childCount).any { node.getChild(it)?.let(::pairing) == true }
                val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
                automation.includeAppWindows()
                awaitCondition {
                    var closed = false
                    scenario.onActivity { closed = it.window.decorView.webView() == null }
                    // The pairing screen appears only after clearing the WebView profile.
                    closed && !File(context.noBackupFilesDir, "paired.bin").exists() &&
                        automation.appRoots(context.packageName).any(::pairing)
                }
                fixtureStage("Sign-out closed the page, removed the pairing and returned to Connect")
            }
            check(vault.load() == null)
            // Same disposable origin, account and WebView profile. No prior site data may survive.
            vault.save(fixture)
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.waitForPage("Confirm sign-out cleared stored drafts and theme") {
                    """
                    return !!window.crosstalkNativeReceive && !!document.querySelector('.main .topbar') &&
                      !localStorage.getItem('crosstalk.theme.v1') &&
                      !Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.')) &&
                      !localStorage.getItem('crosstalk.machines.v1') &&
                      !localStorage.getItem('crosstalk.conn.v1');
                    """
                }
            }
        } finally {
            vault.forget()
        }
    }
}
