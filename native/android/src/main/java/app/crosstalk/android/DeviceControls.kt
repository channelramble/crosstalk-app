@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.crosstalk.android

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.PersistableBundle
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush

@Composable
internal fun DeviceControls(host: Browser, link: AppLink?, dismiss: () -> Unit) {
    val activity = host.context
    val files = activity.transfers
    val account = host.session ?: return
    val list = host.chats
    var shortcuts by remember { mutableStateOf(activity.options.getBoolean("shortcuts", false)) }
    DisposableEffect(host) {
        // Registration can fail after the chooser has closed.
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
            if (key == "push" || key == "connection" || key == "shortcuts") host.refreshSettings()
        }
        activity.options.registerOnSharedPreferenceChangeListener(listener)
        onDispose { activity.options.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val names = remember(list, account) { list?.destinations(account) }
    var cached by remember { mutableStateOf(emptyList<Destination>()) }
    LaunchedEffect(names, shortcuts) {
        if (host.isolated || list == null || names == null || list.search.value.isNotBlank() || host.disconnected != null) return@LaunchedEffect
        delay(500)
        withContext(Dispatchers.IO) { runCatching { ChatIndex(activity).write(names) } }
    }

    val revision by ReplyDrafts.revision.collectAsState()
    val receipts = host.draftReceipts
    var copies by remember(receipts, host.ready, account, revision) { mutableStateOf(emptyList<JSONObject>()) }
    var retry by remember(receipts) { mutableIntStateOf(0) }
    LaunchedEffect(receipts, host.loaded, host.ready, account, revision, retry) {
        if (host.loaded) {
            if (host.ready) delay(10_000)
            copies = ReplyDrafts.pending(activity.applicationContext).filter { row ->
                when {
                    row.has("share") -> !host.isolated || ReplyDrafts.packet(row, account, manual = true) != null
                    !host.ready -> account.byId(row.text("machine")) != null && row.text("body").isNotBlank()
                    else -> !host.isolated && account.byId(row.text("machine")) == null && row.text("body").isNotBlank()
                }
            }
        }
    }
    val scope = rememberCoroutineScope()
    fun copyText(text: String, success: () -> Unit) {
        if (host.session !== account) return
        runCatching {
            val clip = ClipData.newPlainText("Draft", text)
            clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            checkNotNull(activity.getSystemService(ClipboardManager::class.java)).setPrimaryClip(clip)
            success()
        }.onFailure { activity.tell("Couldn’t copy this text. Try again.") }
    }
    val copy = copies.firstOrNull()
    val pairSource = host.pairSource
    val updateTag = host.updateTag
    val voice = files.voice
    val preview = files.preview
    val draft = files.draft
    LaunchedEffect(host.routeRoom, host.selectedKey) { if (host.routeRoom != null) files.reopen() }
    LaunchedEffect(host.loaded, host.ready, draft, files.busy) {
        if (draft != null && host.ready && !files.busy) {
            val target = draft.picked?.destination(account)
            if (target != null && !draft.attempted) {
                draft.attempted = true
                files.place(host, target)
            } else cached = withContext(Dispatchers.IO) { ChatIndex(activity).load() }
        }
    }
    when {
        files.busy -> AlertDialog(onDismissRequest = { files.stopTransfer() },
            properties = androidx.compose.ui.window.DialogProperties(dismissOnClickOutside = false),
            title = { Text(if (draft != null) "Adding to draft…" else "Transferring file…") },
            text = { LinearProgressIndicator(Modifier.fillMaxWidth()) },
            confirmButton = { TextButton(onClick = { files.stopTransfer() }) { Text("Cancel") } })
        draft == null && files.preparing -> AlertDialog(onDismissRequest = files::cancelPreparation,
            properties = androidx.compose.ui.window.DialogProperties(dismissOnClickOutside = false),
            title = { Text("Saving the share on this phone…") },
            text = { LinearProgressIndicator(Modifier.fillMaxWidth()) },
            confirmButton = { TextButton(onClick = files::cancelPreparation) { Text("Cancel") } })
        updateTag != null -> UpdatePrompt(host, updateTag)
        voice != null -> AlertDialog(
            onDismissRequest = { files.finishVoice(false) },
            title = { Text("Allow dictation?") },
            text = { Text("Allow ${account.home.substringAfter("://")} to use your microphone for dictation? You can change this in Android notifications and shortcuts.") },
            confirmButton = { Button(onClick = files::requestVoice) { Text("Allow") } },
            dismissButton = { TextButton(onClick = { files.finishVoice(false) }) { Text("Cancel") } },
        )
        link != null -> key(link) { PairConfirmation(host, link, dismiss) }
        pairSource != null -> key(pairSource) {
            val cancel: () -> Unit = { if (host.pairSource === pairSource) host.cancelRelay() }
            ModalBottomSheet(onDismissRequest = cancel) {
                PairScreen(null, null, activity::scan, null, initialAddress = pairSource.origin,
                    dismiss = cancel) { paired -> host.addMachine(paired, pairSource) }
            }
        }
        draft != null && host.loaded && !host.ready -> AlertDialog(
            onDismissRequest = { files.defer(draft) },
            title = { Text("Update Crosstalk on this computer") },
            text = { Text("Your share is saved on this phone. You can also copy the text into a chat.") },
            confirmButton = {
                if (draft.text.isNotBlank()) Button(onClick = { copyText(draft.text) { files.defer(draft) } }) { Text("Copy text") }
            },
            dismissButton = {
                TextButton(onClick = { files.defer(draft) }) { Text("Keep for later") }
                TextButton(onClick = { files.discard(draft) }) { Text("Remove") }
            },
        )
        copy != null && host.loaded && draft == null -> {
            val id = copy.text("serial")
            val resend = host.ready && ReplyDrafts.packet(copy, account, manual = true) != null
            val next = { copies = copies.drop(1) }
            AlertDialog(
                onDismissRequest = next,
                title = { Text("Your draft is saved on this phone") },
                text = {
                    Column {
                        Text(when {
                            resend -> "Check the chat before trying again. Removing this copy stops retries and leaves the chat unchanged."
                            !host.ready -> "Update Crosstalk on the computer to restore this draft."
                            else -> "The sign-in changed. Copy the text into the right chat and choose any attachments again."
                        })
                        Text(copy.text("body").take(280).ifBlank { "Attachments" }, maxLines = 2)
                    }
                },
                confirmButton = {
                    if (resend) Button(onClick = {
                        val message = ReplyDrafts.packet(copy, host.session, manual = true)
                        if (host.ready && host.draftReceipts === receipts && message != null &&
                            receipts.retry(id, copy.text("machine"))) {
                            host.send(message)
                            retry++
                        }
                        next()
                    }) { Text("Try again") }
                    else if (copy.text("body").isNotBlank()) Button(onClick = { copyText(copy.text("body"), next) }) { Text("Copy text") }
                },
                dismissButton = {
                    TextButton(onClick = next) { Text("Keep for later") }
                    TextButton(onClick = {
                        receipts.cancel(id)
                        next()
                        scope.launch {
                            runCatching {
                                withContext(NonCancellable + Dispatchers.IO) { ReplyDrafts.delivered(activity.applicationContext, id) }
                            }.onFailure { activity.tell("Couldn’t remove this copy. Try again.") }
                        }
                    }) { Text("Remove copy") }
                }
            )
        }
        preview != null -> ModalBottomSheet(onDismissRequest = { files.preview = null }) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(preview.file.name, style = MaterialTheme.typography.titleMedium)
                val picture by produceState<android.graphics.Bitmap?>(null, preview) {
                    value = withContext(Dispatchers.IO) { runCatching { preview.picture() }.getOrNull() }
                }
                picture?.let { Image(it.asImageBitmap(), preview.file.name, Modifier.fillMaxWidth().heightIn(max = 380.dp)) }
                if (!files.canOpen(preview)) Text("Save this file or share it with another app to view it.")
                Button(onClick = { files.savePreview(preview) }) { Text("Save as…") }
                if (files.canOpen(preview)) Button(onClick = { files.open(preview, false) }) { Text("Open with…") }
                if (preview.mime.startsWith("image/")) TextButton(onClick = { files.copy(preview) }) { Text("Copy picture") }
                TextButton(onClick = { files.open(preview, true) }) { Text("Share…") }
            }
        }
        draft != null && host.ready && !draft.attempted && draft.picked?.destination(account) != null -> Unit
        draft != null && host.ready -> key(draft.id) {
            ModalBottomSheet(onDismissRequest = { files.defer(draft) }) {
                val known = names.orEmpty().ifEmpty { cached.filter { account.byId(it.machine) != null } }
                val current = host.routeRoom?.let { room -> account.byKey(host.selectedKey)?.let { machine ->
                    Destination(machine.id, room, "Current chat", "")
                } }
                val chats = (known + listOfNotNull(current)).distinctBy { it.id }
                val preferred = chats.firstOrNull { it.id == draft.preferred }
                Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Add to a draft", style = MaterialTheme.typography.titleLarge)
                    if (draft.text.isNotBlank()) Text(draft.text.take(280), maxLines = 3)
                    if (draft.files.isNotEmpty()) Text("Attachments (${draft.files.size})")
                    Text(if (draft.files.isEmpty()) "Review your message before sending."
                        else "Choosing a chat uploads the files to its computer. Review the draft before sending.")
                    if (chats.isEmpty()) Text("Keep this share and open a chat to add it there.")
                    Row {
                        TextButton(onClick = { files.defer(draft) }) { Text("Keep for later") }
                        TextButton(onClick = { files.discard(draft) }) { Text("Remove") }
                    }
                    LazyColumn {
                        items(listOfNotNull(preferred) + chats.filter { it != preferred }, key = { it.id }) { row ->
                            Column(Modifier.fillMaxWidth().clickable(enabled = !files.busy) { files.place(host, row) }
                                .padding(vertical = 16.dp)) {
                                Text(row.title, style = MaterialTheme.typography.titleMedium)
                                Text(account.byId(row.machine)!!.origin.substringAfter("://"),
                                    style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
            }
        }
        host.preferences -> Preferences(host, account, shortcuts) { enabled ->
            activity.options.edit().putBoolean("shortcuts", enabled).apply()
            if (!enabled) {
                // Opting out must also work while a console theme or an active
                // search prevents the next unfiltered list from arriving.
                runCatching {
                    activity.getSystemService(android.content.pm.ShortcutManager::class.java)
                        ?.removeAllDynamicShortcuts()
                }
            }
            shortcuts = enabled
        }
    }
}

@Composable
private fun PairConfirmation(host: Browser, link: AppLink, dismiss: () -> Unit) {
    val target = HubAddress.parse(link.target, "") ?: return
    val source = remember(link) { host.pairSource }
    fun cancel() {
        if (source != null && host.pairSource === source) host.cancelRelay()
        dismiss()
    }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    val attempt = remember { PairingAttempt() }
    var problem by remember { mutableStateOf<String?>(null) }
    val connect = rememberLanAccess { allowed ->
        scope.launch {
            try {
                attempt.submit(target.first, target.second,
                    { withContext(Dispatchers.IO) { pair(target.first, target.second) } },
                    { host.addMachine(it, source) })
                dismiss()
            } catch (failure: PairingFailure) {
                if (failure.rejected) { cancel(); host.context.tell(failure.reason) }
                else problem = failure.reason
            } catch (_: Exception) { problem = attempt.failure(allowed) }
            finally { busy = false }
        }
    }
    AlertDialog(
        onDismissRequest = { if (!busy) cancel() }, title = { Text("Pair another computer?") },
        text = { Column {
            Text("Connect to ${target.first}? Crosstalk will reopen your saved chats.")
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        } },
        confirmButton = {
            Button(enabled = !busy, onClick = {
                busy = true
                connect(if (attempt.canRetry(target)) null else target.first)
            }) { Text(if (attempt.canRetry(target)) "Try saving again" else "Pair") }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = ::cancel) { Text("Cancel") } },
    )
}

@Composable
private fun Preferences(host: Browser, session: Session, shortcuts: Boolean, changeShortcuts: (Boolean) -> Unit) {
    val activity = host.context
    val options = activity.options
    var push by remember { mutableStateOf(options.getBoolean("push", false)) }
    var quiet by remember { mutableStateOf(options.getBoolean("connection", false)) }
    var pending by remember { mutableStateOf("") }
    DisposableEffect(options) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { source, _ ->
            push = source.getBoolean("push", false)
            quiet = source.getBoolean("connection", false)
        }
        options.registerOnSharedPreferenceChangeListener(listener)
        onDispose { options.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    @Suppress("DEPRECATION")
    val available = remember {
        activity.packageManager.queryBroadcastReceivers(Intent("org.unifiedpush.android.distributor.REGISTER"), 0)
            .map { it.activityInfo.packageName }.distinct().any { it != activity.packageName }
    }
    fun start(kind: String) {
        if (!activity.notificationsAllowed()) {
            activity.tell("Allow chat notifications in Android settings first.")
            return
        }
        if (kind == "connection") {
            quiet = true
            options.edit().putBoolean("connection", true).apply()
            activity.refreshNotices(session)
        } else {
            val picked: (Boolean) -> Unit = { ok ->
                if (ok && host.session != null) {
                    push = true
                    options.edit().putBoolean("push", true).apply()
                    activity.refreshNotices(session, requested = true)
                } else activity.tell("No notification app is available. Use the background connection instead.")
            }
            if (kind == "pick") UnifiedPush.tryPickDistributor(activity, picked)
            else UnifiedPush.tryUseCurrentOrDefaultDistributor(activity, picked)
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) start(pending) else activity.tell("Allow notifications in Android settings to receive chat alerts.")
        host.refreshSettings()
    }
    fun enable(kind: String) {
        pending = kind
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else start(kind)
    }
    @Composable fun toggle(label: String, detail: String, checked: Boolean, update: (Boolean) -> Unit) {
        Row(Modifier.fillMaxWidth().toggleable(checked, role = Role.Switch, onValueChange = update)
            .padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(label, style = MaterialTheme.typography.titleMedium)
                Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(checked, onCheckedChange = null)
        }
    }
    ModalBottomSheet(onDismissRequest = { host.preferences = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp)) {
            Text("Android", style = MaterialTheme.typography.headlineSmall)
            toggle("Chat alerts", "Get notifications through Google Play services or another installed notification app.", push) {
                if (it) enable("push") else { push = false; activity.stopPush(session) }
            }
            if (available) TextButton(onClick = { enable("pick") }) { Text("Choose a notification app") }
            toggle("Keep listening in the background", "Stay connected to your computers with a silent, ongoing notification.", quiet) {
                if (it) enable("connection") else {
                    quiet = false
                    options.edit().putBoolean("connection", false).apply()
                    activity.refreshNotices(session)
                }
            }
            toggle("Chat shortcuts", "Show recent chat names on the launcher and Android share sheet.", shortcuts, changeShortcuts)
            TextButton(onClick = {
                activity.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
            }) { Text("Android notification settings") }
            session.byKey("")?.let { home ->
                val key = "voice." + home.id
                var allowed by remember(key) { mutableStateOf(options.getBoolean(key, false)) }
                if (allowed) TextButton(onClick = { options.edit().remove(key).apply(); allowed = false }) {
                    Text("Ask again before dictation")
                }
            }
            TextButton(onClick = { host.preferences = false; activity.scan() }) { Text("Scan another pairing code") }
            Button(onClick = { host.preferences = false }) { Text("Done") }
        }
    }
}
