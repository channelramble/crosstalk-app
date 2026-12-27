package app.crosstalk.android

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import android.view.accessibility.AccessibilityNodeInfo
import android.os.SystemClock
import org.junit.Test
import org.junit.runner.RunWith

/** Observe recovery from outside the Compose hierarchy on an intentionally closed port. */
@RunWith(AndroidJUnit4::class)
class ColdStartAudit {
    @Test fun retryAndCancelForget() {
        requireEmulator()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val vault = Vault(context)
        check(vault.load() == null)
        val asleep = Session.paired("http://127.0.0.1:1", "isolated-test")
        vault.save(asleep)
        val file = java.io.File(context.noBackupFilesDir, "paired.bin")
        val damaged = file.readBytes()
        damaged[damaged.lastIndex] = (damaged.last().toInt() xor 1).toByte()
        file.writeBytes(damaged)
        check(runCatching { vault.loadForStartup() }.exceptionOrNull() is UnreadablePairing)
        check(!file.exists())
        vault.save(asleep)
        check(vault.loadForStartup()?.home == asleep.home)
        fixtureStage("Recovered a damaged disposable sign-in with a new Keystore key")
        val inbox = ShareInbox(context)
        val machine = asleep.machines.single()
        val target = PickTarget(machine.id, machine.id, "garden")
        val item = kotlinx.coroutines.runBlocking {
            inbox.stage("Water the basil.", emptyList(), null, target, null, TransferLease(), linkedSetOf())
        }
        check(ShareInbox(context).restore().single().picked?.destination(asleep)?.room == target.room)
        inbox.requireManualRetry(item.id)
        val cancelled = TransferLease().apply { close() }
        val offer = ReplyDrafts.share(asleep, machine, target.room, item.text, emptyList())
        check(runCatching { ReplyDrafts.saveShare(context, offer, cancelled, item.id) }
            .exceptionOrNull() is java.io.InterruptedIOException)
        val restored = ShareInbox(context).restore().single()
        check(restored.id == item.id && restored.text == item.text && restored.picked == null)
        inbox.remove(item.id)
        fixtureStage("Cancelled picker item survived a reload without automatic upload")
        fun find(node: AccessibilityNodeInfo, label: String, parent: AccessibilityNodeInfo? = null): AccessibilityNodeInfo? {
            val button = if (node.isClickable && node.isEnabled) node else parent
            if (node.isVisibleToUser && node.text?.toString() == label) return button
            for (index in 0 until node.childCount) {
                val match = node.getChild(index)?.let { find(it, label, button) }
                if (match != null) return match
            }
            return null
        }
        fun tap(label: String) {
            awaitCondition(timeout = 35_000, pause = 300) {
                val root = instrumentation.uiAutomation.rootInActiveWindow
                root != null && root.packageName?.toString() == context.packageName &&
                    find(root, label)?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
            }
        }
        try {
            ActivityScenario.launch(MainActivity::class.java).use {
                tap("Try again")
                SystemClock.sleep(300)
                tap("Forget this computer")
                tap("Cancel")
                check(vault.load()?.home == asleep.home)
                tap("Pair again")
                tap("Cancel")
                fixtureStage("Live: offline retry, cancel forget and cancel pairing")
            }
        } finally { vault.forget() }
    }
}
