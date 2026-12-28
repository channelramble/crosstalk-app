package app.crosstalk.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.result.contract.ActivityResultContracts
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// A late session write must never undo a sign-out or race an Activity recreation.
private val profileLock = Mutex()

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
class MainActivity : ComponentActivity() {
    internal val transfers = Files(this)
    private var pending by mutableStateOf<AppLink?>(null)
    private var newChat by mutableStateOf(false)
    private var localId by mutableStateOf<String?>(null)
    private var current: Browser? = null
    internal val visibleList: Chats? get() = current?.takeIf { it.showList }?.chats
    private var scanningRelay: RelayPairing? = null
    private val scanner = registerForActivityResult(ScanContract()) { scan ->
        val source = scanningRelay
        scanningRelay = null
        if (source != null && current?.pairSource !== source) return@registerForActivityResult
        if (source != null && scan.contents == null) current?.cancelRelay()
        scan.contents?.let { value ->
            val link = appLink(value)?.takeIf { it.pairing }
            if (link == null) tell("Scan the pairing code shown in Crosstalk under Paired devices.")
            else pending = link
        }
    }
    private val scanAccess = registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (!allowed) {
            scanningRelay = null
            cameraDenied()
        } else if (scanningRelay == null || scanningRelay === current?.pairSource) startScanner()
    }
    private var askCamera by mutableStateOf(false)
    internal fun cameraDenied() { askCamera = true }

    internal fun scan() {
        scanningRelay = current?.pairSource
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startScanner()
        else scanAccess.launch(Manifest.permission.CAMERA)
    }
    private fun startScanner() {
        scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setBeepEnabled(false).setOrientationLocked(false)
            .setPrompt("Scan your Crosstalk pairing code"))
    }

    private fun receive(input: Intent) {
        when (input.action) {
            "app.crosstalk.android.NEW_CHAT" -> newChat = true
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> runCatching { transfers.incoming(input) }
                .onFailure { tell("Couldn’t read that share. Open the chat and attach it instead.") }
            Intent.ACTION_VIEW -> {
                val data = input.data ?: return
                if (data.scheme == "ct-open" && data.isHierarchical && data.authority != null) {
                    localId = data.authority
                    val from = data.getQueryParameter("from").orEmpty()
                    if (from.isNotBlank() && HubAddress.origin(from) != from) { localId = null; return }
                    pending = AppLink("#" + data.fragment, from)
                } else {
                    localId = null
                    pending = appLink(data.toString())
                    if (pending == null) tell("This link isn’t valid. Ask for a new Crosstalk link.")
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == Intent.ACTION_VIEW || intent.action == "app.crosstalk.android.NEW_CHAT" ||
            intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) {
            current?.cancelRelay()
            pending = null
            localId = null
        }
        receive(intent)
    }

    override fun dispatchKeyShortcutEvent(event: KeyEvent): Boolean {
        val host = current
        if (host != null && host.loaded && event.isCtrlPressed && !event.isAltPressed && !event.isMetaPressed &&
            event.action == KeyEvent.ACTION_DOWN && !host.terminal &&
            host.prompt == null && host.menu == null && !host.preferences) {
            val character = event.getUnicodeChar(0).toChar().lowercaseChar()
            val shortcut = "mod+" + (if (event.isShiftPressed) "shift+" else "") + character
            if (host.ready && host.style?.text("mode") != "web") host.chrome?.commandFor(shortcut)?.let {
                if (event.repeatCount == 0) host.select(it)
                return true
            }
            if (host.ready && host.style?.text("mode") == "web" && !event.isShiftPressed && character in "fn") {
                if (event.repeatCount == 0) host.send(action(if (character == 'f') "focus.search" else "chat.new"))
                return true
            }
            if (character in "fpr+-=0" && currentFocus is android.webkit.WebView) return true
        }
        return super.dispatchKeyShortcutEvent(event)
    }

    internal var inFront = false
        private set

    override fun onStart() {
        super.onStart()
        inFront = true
        SelfUpdate.of(this).seen(this)
    }

    override fun onStop() {
        inFront = false
        SelfUpdate.of(this).left()
        super.onStop()
    }

    override fun onDestroy() {
        SelfUpdate.of(this).run { if (window === this@MainActivity) window = null }
        super.onDestroy()
    }

    internal fun tellUpdate(words: org.json.JSONObject) { current?.send(words) }
    internal fun pageBusy(answer: (Boolean) -> Unit) = current?.busy(answer) ?: answer(false)

    override fun onSaveInstanceState(outState: Bundle) {
        transfers.rememberPicker(outState)
        super.onSaveInstanceState(outState)
    }

    // Everything this app keeps. The chats stay on their machines.
    private suspend fun erase(vault: Vault) {
        withContext(Dispatchers.IO) {
            vault.forget()
            ReplyDrafts.clear(applicationContext)
            transfers.prune(true)
            ChatIndex(applicationContext).write(emptyList(), signingOut = true)
        }
        clearWebProfile()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        transfers.restorePicker(savedInstanceState)
        enableEdgeToEdge()
        val sample = BuildConfig.DEBUG && intent.getBooleanExtra("sample", false)
        val screen = if (sample) intent.getStringExtra("screen") else null
        if (!sample) {
            transfers.restoreInbox()
            if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) receive(intent)
            lifecycleScope.launch(Dispatchers.IO) { transfers.prune() }
        }
        setContent {
            val vault = remember { Vault(applicationContext) }
            val scope = rememberCoroutineScope()
            var loading by remember { mutableStateOf(!sample) }
            var readAttempts by remember { mutableIntStateOf(0) }
            var readFailed by remember { mutableStateOf(false) }
            var clearing by remember { mutableStateOf(false) }
            var session by remember { mutableStateOf<Session?>(null) }
            var demo by remember { mutableStateOf(sample) }
            var issue by remember { mutableStateOf<String?>(null) }
            var browser by remember { mutableStateOf<Browser?>(null) }
            var temporary by remember { mutableStateOf<String?>(null) }
            var offerNotifications by remember { mutableStateOf(false) }
            var generation by remember { mutableIntStateOf(0) }
            var repaired by remember { mutableStateOf<Session?>(null) }
            var previous by remember { mutableStateOf<Session?>(null) }
            LaunchedEffect(session) {
                session?.let { refreshNotices(it, previous, keepDrafts = repaired === it) }
                repaired = null
                previous = session
            }
            val style = browser?.style
            val system = deviceColors()
            val colors = colorsFor(style, system)
            val appearance = deviceAppearance(system)
            SideEffect {
                val light = !isDark(colors)
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = light
                    isAppearanceLightNavigationBars = light
                }
            }
            LaunchedEffect(readAttempts) {
                if (!sample) {
                    val result = withContext(Dispatchers.IO) {
                        profileLock.withLock { readPairing(vault::loadForStartup) }
                    }
                    readFailed = result === StartupPairing.Retry
                    if (result is StartupPairing.Loaded) session = result.session
                    issue = if (result === StartupPairing.Reset)
                        "This phone can no longer read the saved sign-in. Pair again with a new code." else null
                    loading = false
                }
            }
            MaterialExpressiveTheme(colorScheme = colors) {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Box(Modifier.imePadding()) {
                        when {
                            loading -> Text("Opening Crosstalk…", Modifier.align(Alignment.Center))
                            readFailed -> Column(
                                Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
                            ) {
                                Text("Couldn’t read your saved sign-in. Unlock the phone and try again.")
                                Button(onClick = { loading = true; readAttempts++ }) { Text("Try again") }
                                TextButton(onClick = { clearing = true }) { Text("Clear saved data…") }
                                if (clearing) AlertDialog(
                                    onDismissRequest = { clearing = false },
                                    title = { Text("Sign this device out?") },
                                    text = { Text("This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.") },
                                    confirmButton = { TextButton(onClick = {
                                        clearing = false
                                        loading = true
                                        transfers.close()
                                        scope.launch {
                                            val cleared = withContext(NonCancellable) {
                                                runCatching { profileLock.withLock { erase(vault) } }.isSuccess
                                            }
                                            if (cleared) readFailed = false
                                            else tell("Couldn’t clear the saved data. Restart the phone and try again.")
                                            loading = false
                                        }
                                    }) { Text("Clear saved data") } },
                                    dismissButton = { TextButton(onClick = { clearing = false }) { Text("Cancel") } })
                            }
                            session == null && !demo -> PairScreen(issue, pending?.takeIf { it.pairing }?.target, ::scan, { demo = true }) { paired ->
                                withContext(Dispatchers.IO) { profileLock.withLock { vault.save(paired) } }
                                issue = null
                                if (pending?.pairing == true) pending = null
                                session = paired
                                offerNotifications = true
                            }
                            else -> {
                                val opened = temporary?.let { session?.isolated(it) }
                                val window = opened ?: session
                                val host = remember(demo, window?.home, generation) {
                                    Browser(this@MainActivity, window, { fromPage ->
                                        // Never promote a fallback page to trusted home. It can
                                        // refresh or remove its own row only, not other sign-ins.
                                        val updated = if (opened == null) fromPage
                                            else if (fromPage == null) session?.without(opened.home)
                                            else fromPage.isolated(opened.home)?.let { session?.adding(it) }
                                        if (fromPage == null) temporary = null
                                        if (updated == null) loading = true
                                        scope.launch {
                                            val saved = withContext(NonCancellable) {
                                                runCatching {
                                                    profileLock.withLock {
                                                        if (updated == null) erase(vault)
                                                        else withContext(Dispatchers.IO) { vault.save(updated) }
                                                    }
                                                }.isSuccess
                                            }
                                            if (!saved) issue = "Couldn’t update this pairing. Check available storage, then pair again."
                                            session = updated
                                            if (updated == null) loading = false
                                        }
                                    }, appearance, isolated = opened != null) { owner, next, replace ->
                                        profileLock.withLock {
                                            check(current === owner && owner.session != null)
                                            val saved = if (opened == null) next else {
                                                check(next.home == opened.home)
                                                checkNotNull(session?.adding(next))
                                            }
                                            withContext(Dispatchers.IO) { vault.save(saved) }
                                            session = saved
                                            if (replace) {
                                                repaired = saved
                                                generation++
                                            }
                                        }
                                    }.also { if (demo) it.demoList = screen != "chat" }
                                }
                                DisposableEffect(host) {
                                    browser = host
                                    current = host
                                    onDispose { browser = null; current = null; host.dispose() }
                                }
                                SideEffect { host.updateLook(appearance) }
                                LaunchedEffect(host.loaded, host.chats, host.style, newChat) {
                                    if (host.loaded && newChat) {
                                        val choices = host.chats?.new
                                        if (!host.ready) {
                                            host.session?.byKey("")?.let { host.navigate(it, "#/rooms") }
                                            tell("Choose New chat from the chat list.")
                                        } else if (host.style?.text("mode") == "web") host.send(action("chat.new"))
                                        else if (choices.isNullOrEmpty()) return@LaunchedEffect
                                        else host.menu = choices
                                        newChat = false
                                    }
                                }
                                val revision by ReplyDrafts.revision.collectAsState()
                                LaunchedEffect(host, host.ready, host.draftReceipts, revision) {
                                    if (host.ready) ReplyDrafts.restore(host)
                                }
                                LaunchedEffect(host, host.loaded, host.ready, pending) {
                                    val link = pending ?: return@LaunchedEffect
                                    if (host.loaded && !link.pairing) {
                                        val machine = if (localId == null) {
                                            val target = session?.byKey(link.machine)?.id
                                            host.session?.byId(target)
                                        }
                                            else host.session?.byId(localId)
                                        if (opened != null && machine == null) {
                                            temporary = null
                                            return@LaunchedEffect
                                        }
                                        if (localId != null && link.machine.isNotBlank()) {
                                            // A relay's home room can have the same ID as the original.
                                            // Never fall through to it on an older page or malformed route.
                                            val target = link.relayTarget(host.ready && machine != null, host.session)
                                            if (target != null) host.send(target)
                                            else if (machine != null && host.ready && !host.isolated && HubAddress.origin(link.machine) == link.machine &&
                                                host.session?.machines?.none { it.origin == link.machine } == true) {
                                                host.pairSource = RelayPairing.create(link, machine.id)
                                            } else tell("Open this chat on its original computer or update Crosstalk there.")
                                        } else if (machine == null || !host.navigate(machine, link.target)) {
                                            tell("Open the paired computer in Crosstalk, then try the link again.")
                                        }
                                        pending = null
                                        localId = null
                                    }
                                }
                                key(host) {
                                    Column(Modifier.fillMaxSize()) {
                                        if (opened != null) TextButton(onClick = { temporary = null },
                                            modifier = Modifier.statusBarsPadding()) { Text("Return to home computer") }
                                        Box(Modifier.weight(1f)) {
                                            val ended = host.ended
                                            if (ended != null || host.repair) {
                                                val cancel: (() -> Unit)? = if (ended == null) ({
                                                    pending = null
                                                    generation++
                                                }) else null
                                                LaunchedEffect(host) { host.dispose() }
                                                PairScreen(ended, pending?.takeIf { it.pairing }?.target, ::scan, null,
                                                    initialAddress = window?.home.orEmpty(), dismiss = cancel,
                                                    alternatives = host.session?.machines.orEmpty().filter { it.key.isNotEmpty() },
                                                    open = { pending = null; temporary = it }) { next ->
                                                    host.addMachine(next, replace = true)
                                                    pending = null
                                                }
                                            } else Workspace(host, switch = { temporary = it }) {
                                                if (demo) demo = false else host.signOut()
                                            }
                                        }
                                    }
                                    if (!demo && host.ended == null && !host.repair) DeviceControls(host, pending?.takeIf { it.pairing }) { pending = null }
                                    if (offerNotifications && host.ready) AlertDialog(
                                        onDismissRequest = { offerNotifications = false },
                                        title = { Text("Get chat notifications?") },
                                        text = { Text("Know when a reply is ready or a chat needs your OK. You can change this in Settings.") },
                                        confirmButton = { Button(onClick = { offerNotifications = false; host.preferences = true }) { Text("Choose alerts") } },
                                        dismissButton = { TextButton(onClick = { offerNotifications = false }) { Text("Not now") } })
                                }
                            }
                        }
                    }
                }
                if (askCamera) AlertDialog(
                    onDismissRequest = { askCamera = false },
                    title = { Text("Camera access is off") },
                    text = { Text("To scan a pairing code or take a photo, open Android settings and allow Camera under Permissions.") },
                    confirmButton = { Button(onClick = {
                        askCamera = false
                        runCatching { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.fromParts("package", packageName, null))) }
                            .onFailure { tell("Open Android settings and choose Apps, then Crosstalk and Permissions.") }
                    }) { Text("Open settings") } },
                    dismissButton = { TextButton(onClick = { askCamera = false }) { Text("Cancel") } },
                ) else notices.firstOrNull()?.let { message ->
                    val close = { notices.remove(message); Unit }
                    AlertDialog(
                        onDismissRequest = close,
                        text = { Text(message, Modifier.verticalScroll(rememberScrollState())) },
                        confirmButton = { TextButton(onClick = close) { Text("OK") } },
                    )
                }
            }
        }
    }
}

// Long messages need room for system text sizes. Keep messages from services
// until the next foreground window can show them.
private val notices = mutableStateListOf<String>()
internal fun android.content.Context.tell(words: String) {
    if (words.length <= 16 && '\n' !in words) {
        android.widget.Toast.makeText(this, words, android.widget.Toast.LENGTH_SHORT).show()
    } else if (words !in notices && notices.size < 8) {
        notices.add(words)
        if (this !is MainActivity) android.widget.Toast.makeText(this, "Open Crosstalk", android.widget.Toast.LENGTH_SHORT).show()
    }
}

@Composable
internal fun PairScreen(initialIssue: String?, link: String?, scan: () -> Unit, demo: (() -> Unit)?,
    initialAddress: String = "", dismiss: (() -> Unit)? = null,
    alternatives: List<Machine> = emptyList(), open: (String) -> Unit = {}, connected: suspend (Session) -> Unit) {
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf(initialAddress) }
    var code by remember { mutableStateOf("") }
    var error by remember(initialIssue) { mutableStateOf<String?>(null) }
    // Freeze what was confirmed while Android asks for LAN access. A second
    // incoming pairing link must never change the host behind that prompt.
    var submission by remember { mutableStateOf<Pair<String, String>?>(null) }
    val submitting = submission != null
    val attempt = remember { PairingAttempt() }
    if (dismiss != null) BackHandler { if (!submitting) dismiss() }
    LaunchedEffect(link) {
        if (submitting) return@LaunchedEffect
        link?.let { HubAddress.parse(it, "") }?.let { (home, key) ->
            address = home
            code = key.replace("-", "")
        }
    }
    val target = HubAddress.parse(address, code)
    var confirm by remember(target) { mutableStateOf(false) }
    val connect = rememberLanAccess { allowed ->
        scope.launch {
            try {
                val (host, key) = submission ?: return@launch
                attempt.submit(host, key, { withContext(Dispatchers.IO) { pair(host, key) } }, connected)
            } catch (failure: PairingFailure) {
                if (failure.rejected) code = ""
                error = failure.reason
            } catch (_: Exception) {
                error = attempt.failure(allowed)
            } finally {
                submission = null
            }
        }
    }
    fun submit() {
        submission = address to code
        error = null
        connect(if (attempt.canRetry(target)) null else target?.first)
    }
    if (confirm && target != null) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("Change the home computer?") },
        text = { Text("Pairing with ${target.first} gives that computer access to all your other paired computers. Continue only if you trust it.") },
        confirmButton = { Button(onClick = { confirm = false; submit() }) { Text("Change and pair") } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } },
    )
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Column(Modifier.widthIn(max = 480.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            if (initialIssue == null) Box(
                Modifier.size(64.dp).background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(22.dp)),
                contentAlignment = Alignment.Center,
            ) { Symbol("chat", tint = MaterialTheme.colorScheme.onPrimaryContainer, size = 32) }
            dismiss?.let { TextButton(onClick = it, enabled = !submitting) { Text("Cancel") } }
            Text(if (initialIssue != null && initialAddress.isNotEmpty()) "Pair again" else "Connect to Crosstalk",
                style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.SemiBold)
            initialIssue?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            val options = androidx.compose.ui.platform.LocalContext.current.options
            for (machine in alternatives) {
                val name = options.getString("name." + machine.id, null) ?: machine.origin.substringAfter("://")
                OutlinedButton(onClick = { open(machine.origin) }, enabled = !submitting) { Text("Open $name") }
            }
            Text("On your computer, open Crosstalk in the browser. Go to Settings → This device → Paired devices → Pair a new device. Or run crosstalk-hub pair in a terminal there.",
                style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = scan, enabled = !submitting, modifier = Modifier.fillMaxWidth()) { Text("Scan a QR code") }
            OutlinedTextField(
                value = address,
                onValueChange = { value ->
                    val link = HubAddress.parse(value, "")
                    if (link != null) code = link.second.replace("-", "")
                    address = link?.first ?: value.trim()
                },
                label = { Text("Computer address or pairing link") }, singleLine = true,
                enabled = !submitting, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = code,
                onValueChange = { code = it.filter(Char::isLetterOrDigit).uppercase().take(8) },
                label = { Text("Pairing code") }, singleLine = true, enabled = !submitting,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false), modifier = Modifier.fillMaxWidth(),
            )
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(
                onClick = {
                    if (alternatives.isNotEmpty() && target != null && target.first != initialAddress &&
                        !attempt.canRetry(target)) confirm = true else submit()
                },
                enabled = !submitting && address.isNotBlank(),
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
            ) { Text(if (submitting) "Connecting…" else if (attempt.canRetry(target)) "Try saving again" else if (target != null) "Pair with ${target.first.substringAfter("://")}" else "Pair device") }
            if (BuildConfig.DEBUG && demo != null) TextButton(onClick = demo, enabled = !submitting, modifier = Modifier.fillMaxWidth()) { Text("Explore sample chats") }
        }
    }
}
