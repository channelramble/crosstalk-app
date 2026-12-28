package app.crosstalk.android

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.os.SystemClock
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import org.json.JSONArray
import org.json.JSONObject

/** One controller and one conversation view survive changes between the list and the chat. */
internal class Browser(
    val context: MainActivity,
    paired: Session?,
    private val changed: (Session?) -> Unit,
    private var appearance: JSONObject,
    val isolated: Boolean = false,
    private val savePairing: suspend (Browser, Session, Boolean) -> Unit,
) {
    val demo = paired == null
    var chats by mutableStateOf<Chats?>(null)
        private set
    var chrome by mutableStateOf<Chrome?>(null)
        private set
    var previousBar: Chrome? = null
        private set
    var prompt by mutableStateOf<Prompt?>(null)
        private set
    var style by mutableStateOf<JSONObject?>(null)
        private set
    var menu by mutableStateOf<List<Item>?>(null)
    var offlineTitle by mutableStateOf<String?>(null)
        private set
    var offline by mutableStateOf<String?>(null)
        private set
    var loaded by mutableStateOf(demo)
        private set
    var history by mutableStateOf(false)
        private set
    var renderer by mutableStateOf(0)
        private set
    var missingLan by mutableStateOf(false)
    var permitLoad by mutableStateOf(demo)
    var repair by mutableStateOf(false)
    var ended by mutableStateOf<String?>(null)
        private set
    var selectedKey by mutableStateOf("")
        private set
    var routeRoom by mutableStateOf<String?>(null)
        private set
    private var reportsRoom = false
    private var loadStart = 0L
    private var failure: String? = null
    var dead by mutableStateOf(false)
        private set
    private val unreachable get() = if (missingLan && context.lanPermissionMissing())
        "Allow Crosstalk to reach devices on your network." else failure ?: "The computer may be asleep or away. Keep this screen open and we’ll keep trying."
    var disconnected by mutableStateOf<String?>(null)
        private set
    var connecting by mutableStateOf(!demo)
        private set
    var preferences by mutableStateOf(false)
    var pairSource by mutableStateOf<RelayPairing?>(null)
    private var afterPairing: RelayPairing? = null
    fun cancelRelay() {
        pairSource?.cancel()
        afterPairing?.cancel()
        pairSource = null
        afterPairing = null
    }
    var searchRequest by mutableStateOf(false)
    var demoList by mutableStateOf(true)
    val showList get() = if (demo) demoList else chrome?.inbox ?: true
    private var document: ScriptHandler? = null
    private var legacy: ScriptHandler? = null
    private val fallback by lazy { context.assets.open("legacy.js").bufferedReader().use { it.readText() } }
    var session by mutableStateOf(paired)
        private set
    var draftReceipts by mutableStateOf(DraftReceipts())
        private set
    var ready by mutableStateOf(false)
        private set
    private var active = true
    private var viewport = Viewport()
    private var view: WebView? = null
    private var generation = 0
    private var legacyProbe = -1
    private var reportedOversize = false
    val terminal get() = chrome?.id == "terminal" || view?.url?.substringAfter("#/")?.substringBefore("/") == "terminal"
    private val parser = Dispatchers.Default.limitedParallelism(1)

    private fun settings() = with(context.options) {
        androidSettings(context.notificationsAllowed(), getBoolean("push", false),
            getBoolean("connection", false), getBoolean("shortcuts", false))
    }

    fun refreshSettings() {
        if (ready) send(settings())
    }

    private fun script(web: WebView, current: Session) {
        val spec = JSONObject().put("protocol", 1).put("platform", "android")
            .put("app", JSONObject().put("version", BuildConfig.VERSION_NAME).put("build", BuildConfig.VERSION_CODE)
                .put("settings", settings().getJSONArray("items")))
            .put("previews", JSONArray(previewExtensions))
            .put("device", JSONObject().put("name", deviceName).put("os", "Android ${Build.VERSION.RELEASE}"))
            .put("can", JSONArray(listOf("haptics", "resizes", "listOutlines", "share", "save", "preview", "notes", "update.android", "update.self", "folder.zip")))
            .put("draws", JSONArray(listOf("list", "bar", "tabs", "menus", "alerts")))
            .put("look", appearance)
        val js = """
            (() => {
              if (window !== window.top || location.pathname !== '/' || location.search || location.origin !== ${JSONObject.quote(current.home)}) return;
              const transport = window.crosstalkHost;
              const freeze = o => {
                for (const v of Object.values(o)) if (v && typeof v === 'object') freeze(v);
                return Object.freeze(o);
              };
              const host = JSON.parse(${JSONObject.quote(spec.toString())});
              host.post = message => { if (typeof message === 'string') transport.postMessage(message); };
              Object.defineProperty(window, 'crosstalkNativeSession', {
                value: JSON.parse(${JSONObject.quote(current.json.toString())}), configurable: true
              });
              Object.defineProperty(window, 'crosstalkNative', { value: freeze(host) });
            })();
        """.trimIndent()
        document?.remove()
        legacy?.remove()
        document = WebViewCompat.addDocumentStartJavaScript(web, js, setOf(current.home))
        val old = """
            if (window === window.top && location.pathname === '/' && !location.search &&
                location.origin === ${JSONObject.quote(current.home)}) {
                $fallback
            }
        """.trimIndent()
        legacy = WebViewCompat.addDocumentStartJavaScript(web, old, setOf(current.home))
    }

    fun matches(web: WebView, origin: String = session?.home.orEmpty()): Boolean {
        val home = session?.home ?: return false
        return web === view && HubAddress.linksToPaired(origin, web.url, true, home)
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun makeView(): WebView {
        val web = WebView(context)
        // Tell Chromium this is a fixed viewport before the first navigation.
        // A wrapping height can measure the page from its contents, making
        // percentage heights and viewport units collapse inside a full-size view.
        web.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        view = web
        web.isSaveEnabled = false
        web.settings.apply {
            textZoom = messageTextZoom(context.resources.displayMetrics)
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
        }
        val paired = session
        val home = paired?.home
        if (home == null && BuildConfig.DEBUG) {
            fun sample(path: String) = context.assets.open(path).bufferedReader().use { it.readText() }
            chats = JSONObject(sample("fixtures/list.json")).chats()
            chrome = JSONObject(sample("fixtures/chrome.json")).chrome()
            web.settings.blockNetworkLoads = true
            web.loadDataWithBaseURL("https://demo.invalid/", sample("demo.html"), "text/html", "utf-8", null)
            return web
        }
        requireNotNull(home)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            connecting = false
            offlineTitle = "A newer WebView is needed"
            offline = "Update Android System WebView or Chrome, then reopen Crosstalk."
            return web
        }
        context.transfers.attach(this, web)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (!request.isForMainFrame) return true
                if (HubAddress.application(url, home)) return false
                if (request.hasGesture()) external(url)
                return true
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                // shouldOverrideUrlLoading alone misses POST navigations.
                val url = request.url
                val origin = HubAddress.origin(url.toString())
                if ((request.isForMainFrame && !HubAddress.application(url.toString(), home)) || (url.scheme == "http" && origin == null)) {
                    return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                }
                return null
            }

            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (view !== this@Browser.view) return
                generation++
                loadStart = SystemClock.elapsedRealtime()
                loaded = false
                history = false
                routeRoom = null
                reportsRoom = false
                draftReceipts = DraftReceipts()
                selectedKey = ""
                failure = null
                context.transfers.cancelPick()
                ready = false
                connecting = true
                disconnected = null
                chrome = null
                previousBar = null
                chats = null
                prompt = null
                menu = null
                if (!HubAddress.application(url, home)) view.stopLoading()
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (!matches(view) || failure != null || !HubAddress.application(url, home)) return
                history = view.canGoBack()
                if (!ready && !loaded && legacyProbe != generation) {
                    // A pre-bridge page can mount asynchronously after the load event.
                    val epoch = generation
                    legacyProbe = epoch
                    fun waiting() = epoch == generation && !loaded && !ready && failure == null && matches(view)
                    fun probe() {
                        if (!waiting()) return
                        view.evaluateJavascript("location.origin === " + JSONObject.quote(home) +
                            " && !window.crosstalkNativeReceive && !!document.body?.innerText.trim()") {
                            if (waiting()) {
                                if (it == "true") displayed() else view.postDelayed({ probe() }, 400)
                            }
                        }
                    }
                    probe()
                }
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                if (matches(view)) {
                    history = view.canGoBack()
                    // Older pages report the room only in browser history.
                    if (!reportsRoom) routeRoom = Uri.parse(url.orEmpty()).fragment?.removePrefix("/room/")?.substringBefore('/')
                        ?.takeIf { roomId.matches(it) && url.orEmpty().contains("#/room/") }
                }
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                if (view === this@Browser.view && !loaded && HubAddress.origin(error.url.orEmpty()) == home) {
                    failed("The certificate isn’t valid. Check the date on this phone and the certificate on the computer.",
                        "Couldn’t verify this computer")
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view !== this@Browser.view) return true
                generation++
                this@Browser.view = null
                document = null
                legacy = null
                dead = true
                context.transfers.cancelPick()
                prompt = null
                menu = null
                chrome = null
                previousBar = null
                chats = null
                disconnected = null
                failed(if (detail.didCrash()) "The chat page crashed. Try again to reopen it."
                    else "Android closed the chat page to free memory. Try again to reopen it.", "The chat page closed")
                // Compose removes this WebView before the next frame. A renderer
                // that exited must never receive another call except destroy().
                context.window.decorView.post { (view.parent as? ViewGroup)?.removeView(view); view.destroy() }
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (view === this@Browser.view && request.isForMainFrame) {
                    if (error.errorCode == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE) {
                        failed("Check the certificate and the date on this phone.", "Couldn’t verify this computer")
                    } else if (failure == null) failed(null)
                }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, error: WebResourceResponse) {
                if (view !== this@Browser.view || !request.isForMainFrame) return
                val status = error.statusCode
                val title = "Couldn’t open Crosstalk"
                failed(hubError(status, null) ?: "The computer returned an error (HTTP $status).", title)
                // WebView may omit the body of an HTTP error entirely.
                val body = error.data ?: return
                val epoch = generation
                context.lifecycleScope.launch {
                    val text = withContext(Dispatchers.IO) { runCatching { body.pairingResponse() }.getOrNull() }
                    if (generation == epoch && view === this@Browser.view && !loaded) {
                        hubError(status, text)?.let { failed(it, title) }
                    }
                }
            }
        }
        WebViewCompat.addWebMessageListener(web, "crosstalkHost", setOf(home)) { source, message, origin, main, _ ->
            if (source !== view || message.type != WebMessageCompat.TYPE_STRING ||
                !HubAddress.linksToPaired(origin.toString(), source.url, main, home)) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (data.length !in 2..4_194_304) {
                if (!reportedOversize && data.length > 4_194_304) {
                    context.tell("This computer sent more than Crosstalk can display. Try a smaller chat list.")
                    reportedOversize = true
                }
                return@addWebMessageListener
            }
            val epoch = generation
            // A serial worker preserves document order while decoding large lists.
            context.lifecycleScope.launch {
                val parsed = withContext(parser) {
                    val json = readMessage(data) ?: return@withContext null
                    runCatching { json to (if (json.text("t") == "list") json.chats() else null) }.getOrNull()
                } ?: return@launch
                if (generation == epoch && matches(source)) runCatching { receive(parsed.first, parsed.second) }
            }
        }
        script(web, requireNotNull(paired))
        dead = false
        loadStart = SystemClock.elapsedRealtime()
        web.loadUrl("$home/")
        return web
    }

    private fun displayed() {
        loaded = true
        connecting = false
        offline = null
        offlineTitle = null
        failure = null
    }

    private fun failed(reason: String?, title: String? = null) {
        loaded = false
        ready = false
        connecting = false
        failure = reason ?: "Check the address and connection."
        offlineTitle = title
        if (offline != null || reason != null) offline = reason ?: unreachable
    }

    fun showTrouble() {
        if (!loaded && offline == null) offline = unreachable
    }

    fun retry(force: Boolean = true) {
        val home = session?.home ?: return
        if (!permitLoad) return
        if (dead) {
            dead = false
            renderer++
            return
        }
        if (document == null) return
        if (loaded) {
            if (ready) send(action("connection.retry"))
            return
        }
        if (connecting && !force && SystemClock.elapsedRealtime() - loadStart < 30_000) return
        connecting = true
        loadStart = SystemClock.elapsedRealtime()
        view?.loadUrl("$home/")
    }

    fun historyBack() {
        view?.takeIf { it.canGoBack() }?.goBack()
    }

    fun navigate(machine: Machine, target: String): Boolean {
        val request = go(machine.key, target) ?: return false
        if (ready) send(request)
        else {
            val web = view ?: return false
            if (!loaded || !matches(web) || machine.key.isNotEmpty()) return false
            web.evaluateJavascript("location.hash = " + JSONObject.quote(target), null)
        }
        return true
    }

    suspend fun addMachine(pairedMachine: Session, source: RelayPairing? = null, replace: Boolean = false) {
        // A dismissed or replaced sheet may still finish its network request.
        if (source != null && source !== pairSource) return
        val current = session ?: return
        if (isolated && pairedMachine.home != current.home) {
            throw PairingFailure("Return to the home computer before pairing another one.")
        }
        val updated = if (replace || pairedMachine.home == current.home) current.repaired(pairedMachine)
            else checkNotNull(current.adding(pairedMachine))
        savePairing(this, updated, replace)
        // Repair mounts a fresh page. Never install the replacement's token
        // or reload a new origin inside the previous computer's WebView.
        if (replace) return
        if (source != null && source === pairSource) {
            pairSource = null
            afterPairing = source.takeIf { it.paired(pairedMachine) }
        } else cancelRelay()
        context.transfers.stopTransfer()
        session = updated
        view?.let { script(it, updated); it.loadUrl(updated.home + "/") }
    }

    fun signOut() {
        cancelRelay()
        val prior = session ?: return
        if (!isolated) context.stopNotices(prior)
        context.transfers.close(clearInbox = !isolated)
        ready = false
        session = null
        document?.remove()
        document = null
        legacy?.remove()
        legacy = null
        view?.apply {
            stopLoading()
            clearHistory()
            if (!isolated) clearCache(true)
        }
        changed(null)
    }

    fun dispose() {
        cancelRelay()
        val web = view ?: return
        if (!demo) context.transfers.stopTransfer()
        view = null
        ready = false
        document?.remove()
        document = null
        legacy?.remove()
        legacy = null
        if (!demo && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(web, "crosstalkHost")
        }
        web.stopLoading()
        web.destroy()
    }

    private fun receive(message: JSONObject, list: Chats?) {
        if (ended != null) return
        val type = message.text("t")
        if (type == "ready") {
            if (!ready && message.text("web").isNotBlank()) {
                ready = true
                displayed()
                state(active, viewport)
                refreshSettings()
                send(SelfUpdate.of(context).message())
                val destination = afterPairing
                afterPairing = null
                destination?.take(ready, session)?.let(::send)
            }
            return
        }
        // The in-memory compatibility shim on old hubs has no ready handshake.
        if (!ready && type != "session") return
        when (type) {
            "chrome" -> {
                val next = message.chrome()
                if ((chrome?.rev ?: -1) >= next.rev) return
                if (!next.modal) previousBar = next else menu = null
                chrome = next
            }
            "list" -> {
                val next = list ?: return
                if ((chats?.rev ?: -1) < next.rev) chats = next
            }
            "look" -> if (message.text("mode") in setOf("platform", "theme", "web")) style = message
            "session" -> {
                val current = session ?: return
                val machines = message.optJSONArray("machines") ?: return
                if (machines.length() == 0 || (message.array("machines").size == machines.length() &&
                        message.array("machines").all { it.opt("home") == false })) {
                    if (machines.length() == 0 && message.has("ended")) {
                        val words = message.text("ended").takeIf { it.isNotBlank() } ?: return
                        // This is not the owner's sign-out. The old token, settings,
                        // encrypted drafts and every other connection stay intact.
                        cancelRelay()
                        generation++
                        ready = false
                        loaded = false
                        ended = words
                    } else signOut()
                } else {
                    val updated = Session.restore(message, current.home) ?: return
                    if (updated.json.toString() == current.json.toString()) return
                    if (pairSource?.current(updated) == false || afterPairing?.current(updated) == false) cancelRelay()
                    context.transfers.stopTransfer()
                    session = updated
                    view?.let { script(it, updated) }
                    changed(updated)
                }
            }
            "composed" -> {
                val ok = draftReceipts.receive(message) { session?.byId(it) != null } ?: return
                if (ok) {
                    val app = context.applicationContext
                    val id = message.text("id")
                    context.lifecycleScope.launch(Dispatchers.IO) {
                        runCatching { ReplyDrafts.delivered(app, id) }
                    }
                } else context.tell("Couldn’t add this draft. It’s still saved on this device.")
            }
            "connection" -> {
                val status = message.connection() ?: return
                val device = session?.byKey(status.machine) ?: return
                val name = status.name.take(80)
                if (name.isNotBlank() && name != device.name && !name.contains("://") &&
                    !name.matches(Regex("[0-9a-f:.]+", RegexOption.IGNORE_CASE))) {
                    context.options.edit().putString("name." + device.id, name).apply()
                }
                if (status.active) {
                    selectedKey = device.key
                    if (status.room != null) reportsRoom = true
                    if (reportsRoom) routeRoom = status.room
                    when (status.state) {
                        "open" -> disconnected = null
                        "connecting", "closed" -> disconnected = context.options.getString("name." + device.id, null) ?: "your computer"
                    }
                }
            }
            "setting" -> when (message.text("act")) {
                "android.preferences" -> preferences = true
                "native.update.found" -> SelfUpdate.of(context).offered(message.text("value"), now = false)
                "native.update" -> if (active) SelfUpdate.of(context).offered(message.text("value"), now = true)
                "native.update.now" -> if (active) SelfUpdate.of(context).install(asked = true)
                "native.update.auto" -> (message.opt("value") as? Boolean)?.let { SelfUpdate.of(context).automatic(it) }
            }
            "share", "preview", "save" -> context.transfers.offer(this, message)
            "seen" -> session?.byKey(message.text("machine"))?.let { context.withdraw(it, message.text("tag")) }
            "open" -> external(message.text("url"))
            "haptic" -> view?.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
            "alert", "menu" -> {
                val incoming = message.prompt()
                if (prompt == null && incoming.actions.isNotEmpty()) prompt = incoming
                else send(reply(incoming.id, null))
            }
        }
    }

    /** Whether closing the page would take away what it has: files on their way, a dialog, dictation, a terminal. */
    fun busy(answer: (Boolean) -> Unit) {
        val web = view
        if (web == null || !ready || !matches(web)) return answer(false)
        web.evaluateJavascript("window.crosstalkNativeBusy?.() === true") { answer(it != "false") }
    }

    private fun external(url: String) {
        if (!HubAddress.external(url)) return
        runCatching {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
        }.onFailure { context.tell("No app can open this link. Try a different browser.") }
    }

    fun send(message: JSONObject) {
        val web = view ?: return
        val home = session?.home ?: return
        if (ready && HubAddress.application(web.url.orEmpty(), home)) {
            // The resizes capability leaves keyboard avoidance to Compose. Use
            // the actual post-IME height for the shell, dialogs and composer.
            // Keep CSS zoom live and ignore zero-sized transitional frames.
            val size = if (message.text("t") == "state" && viewport.height > 0)
                "document.documentElement.style.setProperty('--app-height', 'calc(${viewport.height}px / var(--zoom, 1))');"
            else ""
            web.evaluateJavascript(
                """if (window === window.top && location.pathname === '/' && !location.search && location.origin === ${JSONObject.quote(home)}) {
                    $size
                    window.crosstalkNativeReceive?.(${JSONObject.quote(message.toString())});
                }""",
                null,
            )
        }
    }

    suspend fun draftOccurrences(key: String, room: String, text: String): Int? {
        val web = view ?: return null
        if (!ready || !matches(web)) return null
        val id = "JSON.stringify([" + JSONObject.quote(key) + "," + JSONObject.quote(room) + "])"
        return suspendCoroutine { result ->
            web.evaluateJavascript("location.origin === " + JSONObject.quote(session?.home.orEmpty()) +
                " && location.pathname === '/' && !location.search && (localStorage.getItem('crosstalk.draft.' + " +
                id + ") || '').split(" + JSONObject.quote(text) + ").length - 1") { result.resume(it?.toIntOrNull()) }
        }
    }

    fun updateLook(next: JSONObject) {
        // Font scale can change on a running activity without changing the
        // bridge appearance, whose textScale always stays at one.
        view?.settings?.let { settings ->
            val zoom = messageTextZoom(context.resources.displayMetrics)
            if (settings.textZoom != zoom) settings.textZoom = zoom
        }
        if (appearance.toString() == next.toString()) return
        appearance = next
        view?.let { web -> session?.let { script(web, it) } }
        send(JSONObject(next.toString()).put("t", "look"))
    }

    fun state(now: Boolean, space: Viewport) {
        active = now
        viewport = space
        send(space.state(now))
    }

    fun select(item: Item) {
        if (item.disabled) return
        menu = item.items.takeIf { it.isNotEmpty() }
        if (menu != null) return
        if (demo) {
            if (item.act == "back" || item.act == "view.rooms") demoList = true
            return
        }
        if (item.act == "focus.search" && style?.text("mode") != "web") {
            searchRequest = true
            if (!showList) chats?.foot?.firstOrNull { it.act == "view.rooms" }?.let { send(action(it.act)) }
            return
        }
        send(action(item.act))
    }

    fun answer(button: Item?, text: String?) {
        val ask = prompt ?: return
        prompt = null
        val value = button?.let {
            if (ask.menu) it.act
            else JSONObject().put("button", it.act).apply { if (text != null) put("text", text) }
        }
        send(reply(ask.id, value))
    }
}

/** This app has one private WebView profile. Only a deliberate sign-out erases drafts and site data. */
internal suspend fun clearWebProfile() = suspendCoroutine<Unit> { done ->
    val storage = WebStorage.getInstance()
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
        WebStorageCompat.deleteBrowsingData(storage) { done.resume(Unit) }
    } else {
        storage.deleteAllData()
        CookieManager.getInstance().removeAllCookies { done.resume(Unit) }
    }
}
