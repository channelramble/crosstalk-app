package app.crosstalk.android

import android.Manifest
import android.app.UiAutomation
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.provider.DocumentsContract
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.os.ParcelFileDescriptor
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.BackEventCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The fixture hub serves the real web build and only its fake Codex driver. */
@RunWith(AndroidJUnit4::class)
class HubSmoke {
    @Test fun pairOpenSendAndApprove() {
        requireEmulator()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val vault = Vault(context)
        val paired = pairFixture(vault)
        var prepared = false
        try {
            val ciphertext = File(context.noBackupFilesDir, "paired.bin").readBytes()
            val fakeToken = paired.json.array("machines").single().text("token")
            check(fakeToken.isNotBlank() && !String(ciphertext, Charsets.ISO_8859_1).contains(fakeToken))
            check(Vault(context).load()?.home == home)
            val automation = instrumentation.uiAutomation
            automation.includeAppWindows()
            val start = SystemClock.elapsedRealtime()
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                // Click the exposed Compose row, not a hidden control in the page.
                scenario.openFixtureChat(automation, share = false)
                instrumentation.sendStatus(0, Bundle().apply {
                    putString("stream", "Launch to usable native list: ${SystemClock.elapsedRealtime() - start} ms\n")
                })
                scenario.waitForPage("Open the paired conversation") {
                    """
                    return location.hash.startsWith('#/room/') &&
                      Object.isFrozen(window.crosstalkNative) &&
                      window.crosstalkNative?.draws.includes('list') &&
                      window.crosstalkNative.previews?.includes('png') &&
                      !window.crosstalkNative.previews.includes('pdf') &&
                      window.crosstalkNative.app.settings.some(row =>
                          row.act === 'android.preferences' && row.about === 'notifications') &&
                      !('crosstalkNativeSession' in window) &&
                      !localStorage.getItem('crosstalk.machines.v1') &&
                      !localStorage.getItem('crosstalk.conn.v1');
                    """
                }
                scenario.awaitViewport("composer")
                scenario.askToRun("make")
                // Start after the request to exercise replay. Never invoke an action
                // from a different machine or from a user's notification collection.
                if (Build.VERSION.SDK_INT >= 33) {
                    automation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
                }
                context.options.edit().putBoolean("connection", true).apply()
                scenario.onActivity { it.refreshNotices(paired) }
                val manager = checkNotNull(context.getSystemService(NotificationManager::class.java))
                val prefix = paired.machines.single().id + ":"
                awaitCondition {
                    val request = manager.activeNotifications.singleOrNull {
                        it.tag?.startsWith(prefix) == true && it.notification.actions?.size == 2
                    } ?: return@awaitCondition false
                    val approve = request.notification.actions.first()
                    check(approve.title == "Approve")
                    // Try Android's actual notification list. If the runner hides
                    // actions, the fallback is deliberately logged as a fixture.
                    if (automation.approveInShade()) fixtureStage("Live: tapped Approve in Android notifications")
                    else {
                        fixtureStage("Fixture: Android hid action, invoking the PendingIntent")
                        approve.actionIntent.send()
                    }
                    true
                }
                scenario.waitForPage("Receive the decision") {
                    """
                    return [...document.querySelectorAll('.msg.agent')].some(
                      m => /Decision:\s*accept\b/.test(m.textContent));
                    """
                }
                awaitCondition { manager.activeNotifications.none { it.tag?.startsWith(prefix) == true && it.notification.actions?.size == 2 } }
                fixtureStage("Approved the first notification")
                // The hub intentionally skips live alerts on the foreground device.
                // Reconnect after the second request so it replays the pending card.
                // Only a withdrawal from the hub can dismiss this one.
                context.options.edit().putBoolean("connection", false).apply()
                check(context.stopService(Intent(context, NotesService::class.java)))
                awaitCondition { manager.activeNotifications.none { it.id == 1 } }
                scenario.askToRun("check")
                verifyRequestReplay(context, manager, paired.machines.single()) {
                    context.options.edit().putBoolean("connection", true).apply()
                    scenario.onActivity { it.refreshNotices(paired) }
                }
                var requestId = ""
                awaitCondition {
                    val notice = manager.activeNotifications.singleOrNull {
                        it.tag?.startsWith(prefix) == true && it.notification.actions?.size == 2
                    } ?: return@awaitCondition false
                    requestId = checkNotNull(notice.tag).removePrefix(prefix)
                    roomId.matches(requestId)
                }
                paired.machines.single().call("/api/approvals/$requestId", JSONObject().put("decision", "deny"))
                awaitCondition { manager.activeNotifications.none { it.tag == prefix + requestId } }
                context.options.edit().putBoolean("connection", false).apply()
                context.stopService(Intent(context, NotesService::class.java))
                fixtureStage("Withdrawal received for second notification")
                scenario.exerciseBack()
                scenario.waitForPage("Open device settings") {
                    "location.hash = '#/settings/device'; return true;"
                }
                scenario.waitForPage("Pick the Paper theme") {
                    """
                    const tile = document.querySelector('[data-theme-tile="paper"]');
                    if (!tile) return false;
                    tile.click();
                    return true;
                    """
                }
                scenario.waitForPage("Return to the conversation") {
                    """
                    if (JSON.parse(localStorage.getItem('crosstalk.theme.v1'))?.theme !== 'paper') return false;
                    location.hash = window.fixtureRoom;
                    return true;
                    """
                }
                scenario.waitForPage("Wait for a composer") {
                    "return !!document.querySelector('textarea[aria-label=\"Message\"]:enabled');"
                }
                fixtureStage("Sharing text into a draft")
                scenario.onActivity {
                    it.startActivity(Intent(it, MainActivity::class.java).setAction(Intent.ACTION_SEND)
                        .setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Basil and thyme"))
                }
                awaitCondition { ReplyDrafts.incoming(context).size == 1 }
                // Keep the next share even before the first chooser has closed.
                scenario.onActivity {
                    it.startActivity(Intent(it, MainActivity::class.java).setAction(Intent.ACTION_SEND)
                        .setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Rosemary too"))
                }
                awaitCondition { ReplyDrafts.incoming(context).size == 2 }
                check(ShareInbox(context).restore().map { it.text } == listOf("Basil and thyme", "Rosemary too"))
                scenario.onActivity {
                    it.transfers.close(clearInbox = false)
                    check(it.transfers.draft?.text == "Basil and thyme")
                }
                scenario.openFixtureChat(automation, share = true)
                scenario.waitForPage("The shared text must arrive as an unsent draft") {
                    """return document.querySelector('textarea[aria-label="Message"]')?.value.includes('Basil and thyme');"""
                }
                scenario.openFixtureChat(automation, share = true)
                scenario.waitForPage("The next saved share must follow it") {
                    """return document.querySelector('textarea[aria-label="Message"]')?.value.includes('Rosemary too');"""
                }
                val recovery = File(context.noBackupFilesDir, "replies.bin")
                awaitCondition { !recovery.exists() }
                fixtureStage("Text share completed with no native copy left")
                scenario.waitForPage("Offer the Android folder chooser") {
                    """return !!document.querySelector('input[accept="application/vnd.crosstalk.folder"]');"""
                }
                fixtureStage("Sharing the nested fixture folder")
                // The same tree permission and resolver pipeline as a dropped directory.
                // This private provider lives only in the debug APK.
                scenario.onActivity {
                    val tree = DocumentsContract.buildTreeDocumentUri(it.packageName + ".fixture-folder", "garden")
                    it.startActivity(Intent(it, MainActivity::class.java).setAction(Intent.ACTION_SEND)
                        .setType(DocumentsContract.Document.MIME_TYPE_DIR).putExtra(Intent.EXTRA_STREAM, tree))
                }
                scenario.openFixtureChat(automation, share = true)
                scenario.waitForPage("Unpack the document tree as one unsent folder") {
                    """
                    const remove = document.querySelector('button[aria-label="Remove folder Seeds"]');
                    if (!remove || !document.querySelector('.composer-files .upload-status.done')) return false;
                    remove.click();
                    return true;
                    """
                }
                awaitCondition { !recovery.exists() }
                fixtureStage("Folder share completed with no native copy left")
                var room = ""
                scenario.waitForPage("Read the fixture picker destination", accept = { raw ->
                    room = raw.trim('"')
                    roomId.matches(room) && room != "null"
                }) { "return location.hash.split('/')[2];" }
                // Android returns the result to the new Activity without a WebView callback.
                val id = paired.machines.single().id
                scenario.onActivity {
                    it.transfers.restorePicker(Bundle().apply {
                        putBoolean("pickerOpen", true)
                        putString("pickerMachine", id)
                        putString("pickerOwner", id)
                        putString("pickerRoom", room)
                    })
                    val tree = DocumentsContract.buildTreeDocumentUri(it.packageName + ".fixture-folder", "garden")
                    it.transfers.finishPick(listOf(tree))
                }
                scenario.waitForPage("Recover a picker result as a draft for the original room") {
                    """
                    const remove = document.querySelector('button[aria-label="Remove folder Seeds"]');
                    if (!remove || !document.querySelector('.composer-files .upload-status.done')) return false;
                    remove.click();
                    return true;
                    """
                }
                awaitCondition { !recovery.exists() }
                scenario.waitForPage("Keep an unsent draft") {
                    """
                    const field = document.querySelector('textarea[aria-label="Message"]:enabled');
                    if (!field) return false;
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Remember the basil.');
                    field.dispatchEvent(new Event('input', {bubbles:true}));
                    return true;
                    """
                }
                scenario.waitForPage("Save draft before restart") {
                    "return Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.') && localStorage[k] === 'Remember the basil.');"
                }
                // The test control server is outside the hub. Its 202 precedes the
                // socket drop, an outage and a new web build on the original port.
                scenario.waitForPage("Mark the original web document") {
                    "window.beforeFixtureRestart = true; return true;"
                }
                fixtureStage("Restarting the fixture hub")
                val restart = Request.Builder().url("http://127.0.0.1:8452/api/test/restart")
                    .post(ByteArray(0).toRequestBody()).build()
                network.newCall(restart).execute().use { check(it.code == 202) }
                scenario.waitForPage("Reopen after the hub returns with a newer web app", timeout = 45_000) {
                    """
                    return !window.beforeFixtureRestart &&
                        location.hash.startsWith('#/room/') &&
                        document.querySelector('textarea[aria-label="Message"]')?.value === 'Remember the basil.' &&
                        [...document.querySelectorAll('.msg.agent')].filter(
                            m => /Decision:\s*accept\b/.test(m.textContent)).length === 1 &&
                        [...document.querySelectorAll('.msg.human')].filter(
                            m => m.textContent.includes('ASK_RUN:make')).length === 1;
                    """
                }
                SystemClock.sleep(1_000)
            }
            prepared = true
        } finally {
            if (!prepared) {
                context.stopNotices(paired)
                vault.forget()
            }
        }
    }

    // Run against the existing fixture reconnect. Only its authenticated
    // pong can remove this synthetic request. No real room has this ID.
    private fun verifyRequestReplay(context: Context, manager: NotificationManager, machine: Machine, reconnect: () -> Unit) {
        val direct = "done-fixtureroom"
        val ordinary = "fixture-status"
        val relay = "rl1-$ordinary"
        val tags = listOf(direct, ordinary, relay)
        val prefix = machine.id + ":"
        fun note(tag: String) = JSONObject().put("tag", tag).put("title", "Calendar").put("body", "Check the calendar")
        fun serial(tag: String) = context.visibleSerial(prefix + tag)
        try {
            val openOnly = note(direct).put("request", true).put("room", "fixtureroom")
                .put("url", "./#/room/fixtureroom/home").put("reply", true)
            // A busy emulator can take longer to show a notification than one delivery waits for it.
            awaitCondition { context.deliver(machine, openOnly) == direct }
            val original = checkNotNull(serial(direct))
            check(manager.activeNotifications.single { it.tag == prefix + direct }.notification.actions.isNullOrEmpty())
            check(context.deliver(machine, openOnly) == direct && serial(direct) == original)
            val oldFull = JSONObject(openOnly.toString()).put("approval", JSONObject().put("id", direct).put("kind", "command"))
            check(context.deliver(machine, oldFull) == direct && serial(direct) == original)
            check(manager.activeNotifications.single { it.tag == prefix + direct }.notification.actions.isNullOrEmpty())
            awaitCondition { context.deliver(machine, note(ordinary)) == ordinary }
            val second = manager.activeNotifications.single { it.tag == prefix + ordinary }.notification
            check((second.flags and android.app.Notification.FLAG_ONLY_ALERT_ONCE) == 0)
            val status = checkNotNull(serial(ordinary))
            val forwarded = note(relay).put("request", true).put("from", JSONObject().put("url", "https://studio.invalid"))
            awaitCondition { context.deliver(machine, forwarded) == relay }
            val other = checkNotNull(serial(relay))
            reconnect()
            awaitCondition { serial(direct) == null }
            check(serial(ordinary) == status && serial(relay) == other)
            // The relay later withdraws by prefixed tag, with no from field.
            context.deliver(machine, JSONObject().put("t", "withdraw").put("tag", relay))
            awaitCondition { serial(relay) == null }
            check(serial(ordinary) == status)
            fixtureStage("Fixture: replay pong removed only the stale direct request, then the relay withdrew its own card")
        } finally {
            tags.forEach { context.withdraw(machine, it) }
            context.options.edit().apply { tags.forEach { remove("shown.$prefix$it") } }.apply()
        }
    }

    private fun ActivityScenario<MainActivity>.askToRun(command: String) {
        waitForPage("Draft a request for the fake agent") {
            """
            const field = document.querySelector('textarea[aria-label="Message"]:enabled');
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'ASK_RUN:$command');
            field.dispatchEvent(new Event('input', {bubbles:true}));
            return true;
            """
        }
        waitForPage("Send the request") {
            """
            const send = document.querySelector('button[aria-label="Send"]:enabled');
            if (!send) return false;
            send.click();
            return true;
            """
        }
        waitForPage("Wait for the fixture's approval") {
            "return !!document.querySelector('.approval:not(.done) .a-actions button.primary:enabled');"
        }
    }

    private fun ActivityScenario<MainActivity>.exerciseBack() {
        waitForPage("Remember the visible room") {
            "window.fixtureRoom = location.hash; return location.hash.startsWith('#/room/');"
        }
        onActivity {
            val dispatcher = it.onBackPressedDispatcher
            dispatcher.dispatchOnBackStarted(BackEventCompat(0f, 128f, 0f, BackEventCompat.EDGE_LEFT))
            dispatcher.dispatchOnBackProgressed(BackEventCompat(150f, 128f, .5f, BackEventCompat.EDGE_LEFT))
        }
        SystemClock.sleep(250)
        onActivity { it.onBackPressedDispatcher.dispatchOnBackCancelled() }
        SystemClock.sleep(250)
        waitForPage("Cancelling the gesture must leave the room open") {
            "return location.hash === window.fixtureRoom && !!document.querySelector('.msg.agent');"
        }
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        automation.shell("input keyevent KEYCODE_BACK")
        waitForPage("Committed Back must close the conversation for the web app") {
            "return !location.hash.startsWith('#/room/') && !document.querySelector('.msg.agent');"
        }
        awaitCondition {
            var covered = false
            onActivity { covered = it.window.decorView.webView()?.alpha == 0f }
            covered
        }
        waitForPage("Simulate an incoming link from the page") {
            "location.hash = window.fixtureRoom; return true;"
        }
        waitForPage("Restore the chat after page navigation") {
            "return location.hash === window.fixtureRoom && !!document.querySelector('.msg.agent');"
        }
        awaitCondition {
            var visible = false
            onActivity { visible = it.window.decorView.webView()?.alpha == 1f }
            visible
        }
    }

    private fun ActivityScenario<MainActivity>.openFixtureChat(automation: UiAutomation, share: Boolean) {
        val stage = if (share) "share" else "start"
        val app = InstrumentationRegistry.getInstrumentation().targetContext.packageName
        try {
            if (!share) awaitStack(list = true, timeout = 90_000)
            var previous: String? = null
            awaitCondition(timeout = 35_000, pause = 300) {
                // A permission prompt or system overlay can be the active window.
                // Click only a visible, enabled Compose row belonging to our own app.
                val active = automation.rootInActiveWindow
                val roots = automation.appRoots(app, active)
                val choices = roots.filter { !share || it.hasText("Add to a draft") }
                val state = "Native $stage windows=${roots.size} active=${active?.packageName?.toString() == app} " +
                    "eligible=${choices.size} row=${choices.any { it.hasText("Garden planner") }}"
                if (state != previous) {
                    fixtureStage(state)
                    previous = state
                }
                choices.any { it.openChat(null) }
            }
        } catch (error: IllegalStateException) {
            diagnose(stage)
            throw AssertionError("No usable native Garden planner row during $stage", error)
        }
    }

    private fun UiAutomation.shell(command: String) {
        ParcelFileDescriptor.AutoCloseInputStream(executeShellCommand(command)).use { it.readBytes() }
    }

    private fun UiAutomation.approveInShade(): Boolean {
        fun button(node: AccessibilityNodeInfo, parent: AccessibilityNodeInfo? = null): AccessibilityNodeInfo? {
            val click = if (node.isClickable && node.isEnabled) node else parent
            if (node.isVisibleToUser && node.text?.toString()?.equals("Approve", true) == true) return click
            for (index in 0 until node.childCount) {
                val candidate = node.getChild(index)?.let { button(it, click) }
                if (candidate != null) return candidate
            }
            return null
        }
        try {
            shell("cmd statusbar expand-notifications")
            repeat(12) {
                SystemClock.sleep(250)
                val root = rootInActiveWindow
                if (root?.packageName?.toString() == "com.android.systemui" && root.hasText("Garden planner")) {
                    if (button(root)?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) return true
                }
            }
            return false
        } finally {
            shell("cmd statusbar collapse")
        }
    }

    private fun AccessibilityNodeInfo.named(value: String) =
        text?.contains(value) == true || contentDescription?.contains(value) == true

    private fun AccessibilityNodeInfo.openChat(parentButton: AccessibilityNodeInfo?): Boolean {
        val button = if (isClickable && isEnabled) this else parentButton
        if (isVisibleToUser && named("Garden planner") && button != null) {
            return button.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        }
        for (index in 0 until childCount) {
            if (getChild(index)?.openChat(button) == true) return true
        }
        return false
    }

    private fun AccessibilityNodeInfo.hasText(value: String): Boolean =
        (isVisibleToUser && named(value)) || (0 until childCount).any { getChild(it)?.hasText(value) == true }
}

private const val home = "http://127.0.0.1:8451"

// Only stage names, counts and flags. Never include page text, URLs, pair codes or payloads.
internal fun fixtureStage(name: String) {
    InstrumentationRegistry.getInstrumentation().sendStatus(0, Bundle().apply {
        putString("stream", "Fixture: $name\n")
    })
}

internal fun requireEmulator() {
    assumeTrue(InstrumentationRegistry.getArguments().getString("isolatedHub") == "yes")
    check(BuildConfig.DEBUG && Build.HARDWARE in setOf("ranchu", "goldfish"))
}

internal fun pairFixture(vault: Vault): Session {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val fixture = File(context.cacheDir, "test-hub-code")
    val code = fixture.readText().trim()
    check(fixture.delete())
    check(vault.load() == null) { "Use a fresh, disposable emulator." }
    val paired = pair(home, code)
    vault.save(paired)
    return paired
}

internal fun ActivityScenario<MainActivity>.waitForPage(
    stage: String, timeout: Long = 45_000, accept: (String) -> Boolean = { it == "true" },
    tick: () -> Unit = {}, script: () -> String,
) {
    try {
        awaitCondition(timeout = timeout, pause = 200) {
            tick()
            val completed = CountDownLatch(1)
            var value = ""
            onActivity { activity ->
                val web = activity.window.decorView.webView()
                if (web == null || !web.isShown || !HubAddress.application(web.url.orEmpty(), home)) {
                    completed.countDown()
                } else {
                    val guard = "location.origin === '$home' && location.pathname === '/' && !location.search"
                    web.evaluateJavascript("$guard && (() => { ${script()} })()") { result ->
                        value = result.orEmpty()
                        completed.countDown()
                    }
                }
            }
            completed.await(2, TimeUnit.SECONDS) && accept(value)
        }
    } catch (error: IllegalStateException) {
        fixtureStage("Page timeout: $stage")
        diagnose("page")
        throw AssertionError(stage, error)
    }
}
