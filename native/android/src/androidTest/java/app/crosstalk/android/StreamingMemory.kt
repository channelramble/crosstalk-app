package app.crosstalk.android

import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.WindowManager
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith

/** Separate from routine previews. Only on an otherwise idle disposable emulator. */
@RunWith(AndroidJUnit4::class)
class StreamingMemory {
    private val instrument = InstrumentationRegistry.getInstrumentation()

    private fun report(message: String) {
        instrument.sendStatus(0, Bundle().apply { putString("stream", "$message\n") })
    }

    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(instrument.uiAutomation.executeShellCommand(command))
            .bufferedReader().use { it.readText() }

    private fun sample(minute: Int) {
        val pid = android.os.Process.myPid()
        val app = instrument.targetContext.packageName
        val processes = shell("ps -A -o PID,ARGS").lineSequence().mapNotNull { line ->
            val parts = line.trim().split(Regex("""\s+"""), limit = 2)
            val id = parts.firstOrNull()?.toIntOrNull() ?: return@mapNotNull null
            val name = parts.getOrNull(1)?.substringBefore(' ') ?: return@mapNotNull null
            if (id == pid || name.startsWith("$app:") ||
                ("webview" in name && (":sandboxed_process" in name || ":privileged_process" in name || ":webview_service" in name)))
                id to name else null
        }.toMap()
        check(pid in processes && processes.values.any { ":sandboxed_process" in it }) { "Could not identify WebView renderer" }
        val pss = processes.mapValues { (id, _) ->
            val data = shell("dumpsys meminfo -s $id")
            checkNotNull(Regex("""TOTAL PSS:\s*(\d+)""").find(data)).groupValues[1].toLong()
        }
        report("Android PSS at $minute min: app=${pss[pid]} KiB, app and WebView=${pss.values.sum()} KiB (${pss.size} processes)")
    }

    @Test fun measureStreamingGarden() {
        requireEmulator()
        val vault = Vault(instrument.targetContext)
        pairFixture(vault)
        try {
            val start = SystemClock.elapsedRealtime()
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { it.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
                var act: String? = null
                awaitCondition(pause = 20) {
                    scenario.onActivity {
                        val chats = it.visibleList?.sections?.flatMap { part -> part.rows }.orEmpty()
                        if (chats.size >= 300 && it.window.decorView.webView()?.alpha == 0f) {
                            act = chats.firstOrNull { chat -> chat.title == "Garden planner" }?.act
                        }
                    }
                    act != null
                }
                report("Cold launch to 300 chats: ${SystemClock.elapsedRealtime() - start} ms")
                scenario.waitForPage("Measure opening chat and typing while streaming", timeout = 45_000) {
                    """
                    if (!window.ctMeasure) return false;
                    if (!window.ctTiming) {
                        window.ctTiming = {};
                        window.ctMeasure(${JSONObject.quote(checkNotNull(act))}).then(value => window.ctTiming = value);
                    }
                    return Number.isFinite(window.ctTiming.inputP95Ms);
                    """
                }
                scenario.onActivity {
                    checkNotNull(it.window.decorView.webView()).evaluateJavascript(
                        "[window.ctTiming.navigationToListMs,window.ctTiming.chatMs,window.ctTiming.inputP95Ms]",
                    ) { values -> report("Navigation to list, chat open, input p95 (ms): $values") }
                }
                val opened = SystemClock.elapsedRealtime()
                for (minute in listOf(0, 5, 10, 15, 20)) {
                    val target = opened + TimeUnit.MINUTES.toMillis(minute.toLong())
                    SystemClock.sleep((target - SystemClock.elapsedRealtime()).coerceAtLeast(0L))
                    scenario.waitForPage("Check the long reply is still streaming") {
                        """
                        const length = document.querySelector(".messages")?.textContent.length ?? 0;
                        if (!window.ctTiming || length <= (window.lastLength || 0)) return false;
                        window.lastLength = length;
                        return true;
                        """
                    }
                    sample(minute)
                }
            }
        } finally {
            vault.forget()
            runBlocking(Dispatchers.Main) { clearWebProfile() }
        }
    }
}
