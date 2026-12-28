package app.crosstalk.android

import android.Manifest
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.net.Network
import android.net.ConnectivityManager
import android.text.TextPaint
import android.text.StaticLayout
import android.util.TypedValue
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.UserManager
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

internal val Context.options get() = getSharedPreferences("android-settings", Context.MODE_PRIVATE)
private val Context.notices get() = checkNotNull(getSystemService(NotificationManager::class.java))
private val background = CoroutineScope(Dispatchers.IO + SupervisorJob())
private const val CHAT = "chat"
private const val APPROVAL = "approval"
private const val QUIET = "connection"
private const val CARD = 2
private const val INLINE = "reply"
private const val CARD_SERIAL = "app.crosstalk.android.delivery"
private const val DIRECT_REQUEST = "app.crosstalk.android.directRequest"
private val cards = NotificationActions()
private val listening = ConcurrentHashMap.newKeySet<String>()
private val requestedPush = ConcurrentHashMap.newKeySet<String>()

private fun Context.visibleCard(key: String) =
    notices.activeNotifications.firstOrNull { it.id == CARD && it.tag == key }?.notification

internal fun Context.visibleSerial(key: String) = visibleCard(key)?.extras?.getString(CARD_SERIAL)

// Old cards have no scope marker. Only a pair of decision buttons
// unambiguously identifies a direct request on those versions.
private fun Notification.isDirectRequest() =
    extras.getBoolean(DIRECT_REQUEST, channelId == APPROVAL && actions?.size == 2)

private fun Context.directRequests(): Map<String, String> = buildMap {
    for (entry in notices.activeNotifications) {
        val key = entry.tag ?: continue
        if (entry.id != CARD) continue
        val card = entry.notification
        if (!card.isDirectRequest()) continue
        put(key, card.extras.getString(CARD_SERIAL) ?: continue)
    }
}

internal fun Context.notificationsAllowed() =
    (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
        && notices.areNotificationsEnabled()

internal fun alertChannel(decision: Boolean) = if (decision) APPROVAL else CHAT

private fun notificationTag(machine: Machine, tag: String) = machine.id + ":" + tag
private fun Context.rememberRequest(key: String) {
    val entry = "shown.$key"
    if (options.getBoolean(entry, false)) return
    val known = options.all.keys.filter { it.startsWith("shown.") }
    val update = options.edit().putBoolean(entry, true)
    if (known.size >= 512) known.take(known.size - 511).forEach { update.remove(it) }
    update.apply()
}

internal fun Context.withdraw(machine: Machine, tag: String, request: Boolean = false) {
    val key = notificationTag(machine, tag)
    synchronized(cards) {
        if (request || tag.startsWith("ap_")) rememberRequest(key)
        cards.removed(key)
        notices.cancel(key, CARD)
    }
    background.launch { ChatIndex(applicationContext).update(machine.id, null, key, "") }
}

private fun Context.card(machine: Machine, note: ChatNote, serial: String): Notification {
    val tag = notificationTag(machine, note.tag)
    val launch = destination(machine.id, note.url, note.from)
    val tap = PendingIntent.getActivity(this, tag.hashCode(), launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val builder = Notification.Builder(this, alertChannel(note.needsDecision))
        .addExtras(Bundle().apply {
            putString(CARD_SERIAL, serial)
            putBoolean(DIRECT_REQUEST, note.directRequest)
        })
        .setSmallIcon(R.drawable.note).setContentTitle(note.title).setContentText(note.body)
        .setContentIntent(tap).setAutoCancel(true)
        // Only a pending request is refreshed by replay. Finished turns
        // share a room tag, but each is a new message.
        .setOnlyAlertOnce(note.needsDecision)
        .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_MESSAGE)
    val room = note.room
    if (room != null && note.from == null && !note.needsDecision) {
        @Suppress("DEPRECATION")
        val conversation = Notification.MessagingStyle("You")
            .addMessage(note.body, System.currentTimeMillis(), note.title)
        val chat = shortcutId(machine.id, room)
        builder.setStyle(conversation).setGroup(chat)
        if (runCatching { publishConversation(Destination(machine.id, room, note.title, "")) }.getOrDefault(false)) {
            builder.setShortcutId(chat)
        }
    } else builder.setStyle(Notification.BigTextStyle().bigText(note.body))

    fun action(op: String, label: String, target: String) {
        val input = op == INLINE
        val data = Uri.Builder().scheme("ct-action").authority(machine.id).appendPath(op)
            .appendPath(note.tag).appendPath(target).appendPath(serial).build()
        val intent = Intent(this, NoteAction::class.java).setData(data)
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val pending = PendingIntent.getBroadcast(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or
            (if (input) mutable else PendingIntent.FLAG_IMMUTABLE))
        val button = Notification.Action.Builder(Icon.createWithResource(this, R.drawable.note), label, pending)
        if (Build.VERSION.SDK_INT >= 31) button.setAuthenticationRequired(true)
        if (input) button.addRemoteInput(RemoteInput.Builder(INLINE).setLabel("Message").build())
        builder.addAction(button.build())
    }
    // Account for wrapping as well as line breaks. Reserve space for the
    // app icon and system controls even on a small phone with large type.
    val paint = TextPaint().apply {
        textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 15f, resources.displayMetrics)
    }
    val width = (resources.configuration.screenWidthDp.coerceAtMost(360) - 100).coerceAtLeast(1) * resources.displayMetrics.density
    val fits = note.approval != null && StaticLayout.Builder.obtain(note.body, 0, note.body.length,
        paint, width.toInt().coerceAtLeast(1)).build().lineCount <= 3
    if (note.approval != null && fits) {
        action("approve", "Approve", note.approval)
        action("deny", "Deny", note.approval)
    } else if (note.canReply && room != null) action(INLINE, "Reply", room)
    return builder.build()
}

// A push has no stream token and cannot confirm or update an existing request.
internal fun Context.deliver(machine: Machine, event: JSONObject) = deliver(machine, event, null) { true }

/** The socket receipt means Android accepted the notification, never merely that bytes arrived. */
private fun Context.deliver(
    machine: Machine, event: JSONObject, stream: NotificationActions.Replay?, valid: () -> Boolean,
): String? {
    val session = Vault(this).load() ?: return null
    if (session.byId(machine.id) == null || !valid()) return null
    if (event.text("t") == "withdraw") {
        val tag = event.text("tag").takeIf { it.length in 1..240 } ?: return null
        synchronized(cards) {
            if (valid()) withdraw(machine, tag, request = true)
        }
        return null
    }
    val note = noteFrom(event) ?: return null
    val tag = notificationTag(machine, note.tag)
    val source = session.machines.firstOrNull { it.origin == note.from }
    if (source != null && (source.id in listening || options.getBoolean("push", false) &&
            !options.getBoolean("push.failed." + source.id, false) &&
            endpoint(this, source.id).load()?.text("endpoint")?.isNotBlank() == true)) return note.tag
    notices.createNotificationChannel(NotificationChannel(CHAT, "Chats", NotificationManager.IMPORTANCE_DEFAULT))
    notices.createNotificationChannel(NotificationChannel(APPROVAL, "Needs your OK", NotificationManager.IMPORTANCE_HIGH))
    if (!notificationsAllowed() || notices.getNotificationChannel(alertChannel(note.needsDecision))?.importance ==
        NotificationManager.IMPORTANCE_NONE) return null
    val serial = UUID.randomUUID().toString()
    try {
        val ordinary = if (!note.needsDecision) card(machine, note, serial) else null
        synchronized(cards) {
            if (!valid()) return null
            val existing = if (note.needsDecision) visibleCard(tag) else null
            if (note.needsDecision) {
                val shown = options.getBoolean("shown.$tag", false)
                if (!cards.acceptRequest(stream, tag, note.directRequest, shown || existing != null)) return note.tag
                if (existing == null && shown) return note.tag
            }
            val notification = ordinary ?: card(machine, note, serial)
            if (existing != null) {
                // Android can still show a cancelled or replaced serial briefly.
                val previous = existing.extras.getString(CARD_SERIAL)
                if (previous != null && !cards.current(tag, previous, previous)) {
                    return if (options.getBoolean("shown.$tag", false)) note.tag else null
                }
                // A replay can replace a full approval with an open-only
                // request. Revoke the old buttons even when the tag matches.
                val same = existing.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == note.title &&
                    existing.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() == note.body &&
                    existing.contentIntent == notification.contentIntent &&
                    existing.isDirectRequest() == note.directRequest &&
                    (existing.actions?.size ?: 0) == (notification.actions?.size ?: 0)
                if (same) return note.tag
            }
            cards.publishing(tag, serial)
            notices.notify(tag, CARD, notification)
        }
        // The platform enqueues asynchronously. A blocked or rejected notification must
        // not suppress the hub's fallback delivery.
        repeat(8) {
            if (cards.current(tag, serial, visibleSerial(tag))) {
                if (note.needsDecision) synchronized(cards) {
                    if (valid() && cards.current(tag, serial, visibleSerial(tag))) rememberRequest(tag)
                }
                if (note.from == null && note.room != null) background.launch {
                    ChatIndex(applicationContext).update(machine.id, note.room, tag, if (note.needsDecision) "waiting" else "")
                }
                return note.tag
            }
            Thread.sleep(65)
        }
        return null
    } finally {
        cards.finishedPublishing(tag, serial)
    }
}

class NoteAction : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val data = intent.data?.takeIf { it.scheme == "ct-action" && it.pathSegments.size == 4 } ?: return
        val (op, tag, target, serial) = data.pathSegments
        if (!roomId.matches(target)) return
        val result = goAsync()
        val text = if (op == INLINE) RemoteInput.getResultsFromIntent(intent)?.getCharSequence(INLINE)?.toString() else null
        background.launch {
            var machine: Machine? = null
            var claimed = false
            val key = data.authority + ":" + tag
            fun report(words: String) {
                activityMessage(context, words)
                synchronized(cards) {
                    if (!cards.current(key, serial, context.visibleSerial(key))) return
                    if (claimed) cards.release(key, serial)
                    val active = context.notices.activeNotifications.firstOrNull { it.id == CARD && it.tag == key } ?: return
                    context.notices.notify(key, CARD, Notification.Builder.recoverBuilder(context, active.notification)
                        .setOnlyAlertOnce(true).setSubText(words).build())
                }
            }
            try {
                val recipient = Vault(context).load()?.byId(data.authority) ?: return@launch
                machine = recipient
                if (op !in setOf("approve","deny",INLINE) || (op == INLINE && text.isNullOrBlank()) ||
                    (op != INLINE && target != tag)) return@launch
                if (text != null) {
                    when (cards.reply(key, serial, context.visibleSerial(key), text)) {
                        NotificationActions.Reply.ALREADY_SENDING -> return@launch
                        NotificationActions.Reply.KEEP_DRAFT -> {
                            ReplyDrafts.save(context, recipient, target, text)
                            activityMessage(context, "The notification changed. Open the chat to finish your draft.")
                            return@launch
                        }
                        NotificationActions.Reply.SEND -> Unit
                    }
                } else if (!cards.claim(key, serial, context.visibleSerial(key))) {
                    activityMessage(context, "This request changed. Open the chat to check it.")
                    return@launch
                }
                claimed = true
                val lock = context.getSystemService(KeyguardManager::class.java)
                fun unlocked() = lock?.isDeviceLocked == false && !lock.isKeyguardLocked &&
                    context.getSystemService(UserManager::class.java)?.isUserUnlocked == true
                for (attempt in 1..50) {
                    if (unlocked()) break
                    delay(100)
                }
                if (!unlocked()) {
                    if (op == INLINE && text != null) ReplyDrafts.save(context, recipient, target, text)
                    report(when (op) {
                        "approve" -> "Unlock, then tap Approve again."
                        "deny" -> "Unlock, then tap Deny again."
                        else -> "Unlock and open Crosstalk to finish your draft."
                    })
                    return@launch
                }
                if (Vault(context).load()?.byId(recipient.id) == null) return@launch
                if (!cards.actionable(key, serial, context.visibleSerial(key))) {
                    if (text != null) {
                        ReplyDrafts.save(context, recipient, target, text)
                        activityMessage(context, "The notification changed. Open the chat to finish your draft.")
                    } else {
                        cards.release(key, serial)
                        activityMessage(context, "This request changed. Open the chat to check it.")
                    }
                    return@launch
                }
                if (op == INLINE) recipient.call("/api/rooms/$target/messages", JSONObject().put("text", text), 4)
                else recipient.call("/api/approvals/$target", JSONObject().put("decision", op), 4)
                synchronized(cards) {
                    if (cards.current(key, serial, context.visibleSerial(key))) context.withdraw(recipient, tag, request = op != INLINE)
                }
            } catch (_: Exception) {
                val failed = machine
                val saved = claimed && text != null && failed != null &&
                    runCatching { ReplyDrafts.save(context, failed, target, text) }.isSuccess
                runCatching {
                    report(if (saved) "Couldn’t send. Open the chat to finish your draft."
                        else "Couldn’t send this answer. Open Crosstalk and try again.")
                }
            } finally { result.finish() }
        }
    }
}

private fun activityMessage(context: Context, words: String) {
    android.os.Handler(context.mainLooper).post { context.tell(words) }
}

class RestoreNotes : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action !in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) return
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) SelfUpdate.of(context).replaced()
        if (!context.options.getBoolean(QUIET, false) || !context.notificationsAllowed()) return
        runCatching { context.startForegroundService(Intent(context, NotesService::class.java)) }
            .onFailure { context.restartNotice() }
    }
}

private fun Context.restartNotice() = runCatching {
    notices.createNotificationChannel(NotificationChannel(QUIET, "Background connection", NotificationManager.IMPORTANCE_LOW))
    notices.notify(3, Notification.Builder(this, QUIET).setSmallIcon(R.drawable.note)
        .setContentTitle("Open Crosstalk to resume notifications")
        .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .setAutoCancel(true).build())
}

/** User-enabled alternative to push. One authenticated stream per paired machine. */
class NotesService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val sockets = ConcurrentHashMap<String, WebSocket>()

    private val refresh = Any()
    private var saved: Session? = null
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
    private val monitor = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { scope.launch { reload(true) } }
        override fun onLost(network: Network) { scope.launch { reload(true) } }
    }

    private fun status(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, QUIET).setSmallIcon(R.drawable.note).setOngoing(true)
            .setOnlyAlertOnce(true).setContentTitle("Crosstalk").setContentText(text).setContentIntent(open).build()
    }

    private fun report(): Unit = synchronized(refresh) {
        val machines = saved?.machines ?: return@synchronized
        val paired = machines.count { it.id in listening }
        val text = when {
            machines.any { options.getBoolean("refused." + it.id, false) } -> "Pair this computer again"
            paired == 0 -> "Reconnecting to your computers…"
            paired == machines.size -> "Listening for chat notifications"
            else -> "Listening on $paired of ${machines.size} computers"
        }
        runCatching { notices.notify(1, status(text)) }
    }

    private fun reload(reset: Boolean): Unit = synchronized(refresh) {
        val session = runCatching { Vault(this).load() }.getOrNull()
        if (session == null || !options.getBoolean(QUIET, false)) {
            stopSelf()
            return@synchronized
        }
        saved = session
        sockets.keys.filter { reset || session.byId(it) == null }.forEach {
            listening.remove(it)
            sockets.remove(it)?.cancel()
            cards.abandonReplay(it)
        }
        session.machines.forEach { machine ->
            if (!sockets.containsKey(machine.id) && !options.getBoolean("refused." + machine.id, false)) connect(machine, 1)
        }
        report()
    }

    override fun onBind(intent: Intent?): IBinder? = null
    override fun onCreate() {
        super.onCreate()
        runCatching { connectivity?.registerDefaultNetworkCallback(monitor) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!options.getBoolean(QUIET, false) || !notificationsAllowed()) {
            stopSelf()
            return START_NOT_STICKY
        }
        notices.createNotificationChannel(NotificationChannel(QUIET, "Background connection", NotificationManager.IMPORTANCE_LOW)
            .apply { setShowBadge(false) })
        try {
            startForeground(1, status("Connecting to your computers…"))
            notices.cancel(3)
        } catch (_: RuntimeException) {
            restartNotice()
            stopSelf()
            return START_NOT_STICKY
        }
        scope.launch { reload(false) }
        return START_STICKY
    }

    private fun connect(machine: Machine, seconds: Long) {
        if (!options.getBoolean(QUIET, false)) return
        val req = machine.request("/api/notes/stream").build()
        val replay = synchronized(cards) {
            cards.beginReplay(machine.id, runCatching { directRequests() }.getOrDefault(emptyMap()))
        }
        val listener = object : WebSocketListener() {
            var next = seconds
            var ready = false
            var awaitingReplay = false
            @Volatile var ended = false
            override fun onMessage(webSocket: WebSocket, text: String) {
                // A local hub may answer before newWebSocket returns. Wait
                // until connect() has installed the socket under this lock.
                synchronized(refresh) {
                    if (ended || sockets[machine.id] !== webSocket) return
                }
                val event = readMessage(text) ?: return
                when (event.text("t")) {
                    "ready" -> synchronized(refresh) {
                        if (ended || ready || sockets[machine.id] !== webSocket) return
                        next = 1
                        ready = true
                        listening.add(machine.id)
                        report()
                        // The hub queues its pending requests immediately after
                        // ready. A JSON pong to our ping delimits that replay.
                        awaitingReplay = webSocket.send("""{"t":"ping"}""")
                        if (!awaitingReplay) webSocket.cancel()
                    }
                    "pong" -> synchronized(refresh) {
                        if (!awaitingReplay || sockets[machine.id] !== webSocket || saved?.byId(machine.id) == null) return
                        awaitingReplay = false
                        synchronized(cards) {
                            val visible = runCatching { directRequests() }.getOrDefault(emptyMap())
                            val expired = cards.finishReplay(replay, visible)
                            if (!options.getBoolean(QUIET, false)) return
                            for (key in expired.keys) withdraw(machine, key.removePrefix(machine.id + ":"), request = true)
                        }
                    }
                    "ping" -> webSocket.send("""{"t":"pong"}""")
                    "withdraw", "note" -> if (ready) runCatching {
                        deliver(machine, event, replay) { !ended && sockets[machine.id] === webSocket }
                    }.getOrNull()?.let {
                        webSocket.send(JSONObject().put("t", "got").put("tag", it).toString())
                    }
                }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = retry(webSocket, code == 1008)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                retry(webSocket, response?.code == 401 || response?.code == 403)

            fun retry(socket: WebSocket, refused: Boolean) {
                synchronized(refresh) {
                    if (ended || sockets[machine.id] !== socket) return
                    ended = true
                    listening.remove(machine.id)
                    awaitingReplay = false
                    cards.abandonReplay(machine.id)
                    if (refused) {
                        options.edit().putBoolean("refused." + machine.id, true).apply()
                        sockets.remove(machine.id)
                    }
                    report()
                }
                if (refused) return
                scope.launch {
                    delay(next * 1000)
                    synchronized(refresh) {
                        if (sockets.remove(machine.id, socket)) connect(machine, (next * 2).coerceAtMost(60))
                    }
                }
            }
        }
        val socket = network.newWebSocket(req, listener)
        sockets.put(machine.id, socket)?.cancel()
        scope.launch {
            // No ready or JSON pong, e.g. on an older server. Never infer a
            // withdrawal from a timeout or leave actions gated indefinitely.
            delay(30_000)
            synchronized(refresh) {
                if (!listener.ended && sockets[machine.id] === socket && (!listener.ready || listener.awaitingReplay)) {
                    listener.awaitingReplay = false
                    if (cards.retryOnTimeout(replay, listener.ready)) {
                        listener.retry(socket, false)
                        socket.cancel()
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        runCatching { connectivity?.unregisterNetworkCallback(monitor) }
        synchronized(refresh) {
            saved = null
            listening.clear()
            val closed = sockets.toMap()
            sockets.clear()
            closed.keys.forEach { cards.abandonReplay(it) }
            closed.values.forEach { it.cancel() }
        }
        super.onDestroy()
    }
}

private fun endpoint(context: Context, id: String) = PrivateJson(context, "push-$id", "crosstalk.push.$id")
private fun removeEndpoint(context: Context, machine: Machine) {
    val saved = endpoint(context, machine.id)
    val url = runCatching { saved.load()?.text("endpoint") }.getOrNull() ?: return
    saved.forget()
    runCatching { machine.call("/api/push/unsubscribe", JSONObject().put("endpoint", url)) }
}

internal fun allPushFailed(ids: List<String>, failed: (String) -> Boolean) = ids.isNotEmpty() && ids.all(failed)

private fun Context.registrationFailed(id: String) {
    if (!options.getBoolean("push", false)) return
    val session = runCatching { Vault(this).load() }.getOrNull() ?: return
    if (session.byId(id) == null) return
    options.edit().putBoolean("push.failed.$id", true).apply()
    if (!requestedPush.remove(id)) return
    if (allPushFailed(session.machines.map { it.id }) { options.getBoolean("push.failed.$it", false) }) {
        options.edit().putBoolean("push", false).apply()
        activityMessage(this, "Couldn’t enable alerts. Try the background connection instead.")
    } else activityMessage(this, "One computer couldn’t enable alerts. Other computers can still send them.")
}

internal fun Context.refreshNotices(session: Session, previous: Session? = null, requested: Boolean = false, keepDrafts: Boolean = false) {
    val app = applicationContext
    val service = Intent(app, NotesService::class.java)
    if (options.getBoolean(QUIET, false) && notificationsAllowed()) {
        runCatching { startForegroundService(service) }.onFailure { tell("Open notification settings and enable the connection again.") }
    } else stopService(service)
    background.launch {
        previous?.machines?.filter { session.byId(it.id) == null }?.forEach {
            app.discardMachine(it)
            // Old draft receipts stay bound to their exact account. A repaired
            // pairing must not erase them or deliver them to a new identity.
            if (!keepDrafts) runCatching { ReplyDrafts.clear(app, it.id) }
            options.edit().remove("voice." + it.id).remove("refused." + it.id).remove("name." + it.id).apply()
        }
        if (!options.getBoolean("push", false) || !notificationsAllowed()) return@launch
        if (requested) {
            val edit = options.edit()
            for (machine in session.machines) {
                requestedPush.add(machine.id)
                edit.remove("push.failed." + machine.id)
            }
            edit.apply()
        }
        session.machines.forEach { machine ->
            runCatching {
                val key = machine.call("/api/push/key").getString("publicKey")
                check(options.getBoolean("push", false) && Vault(app).load()?.byId(machine.id) != null)
                UnifiedPush.register(app, instance = machine.id, messageForDistributor = "Crosstalk", vapid = key)
            }.onFailure { app.registrationFailed(machine.id) }
        }
    }
}

private fun Context.discardMachine(machine: Machine) {
    notices.activeNotifications.filter { it.tag?.startsWith(machine.id + ":") == true }.forEach { notices.cancel(it.tag, it.id) }
    removePush(machine)
}

private fun Context.removePush(machine: Machine) {
    requestedPush.remove(machine.id)
    options.edit().remove("push.failed." + machine.id).apply()
    runCatching { UnifiedPush.unregister(this, machine.id) }
    removeEndpoint(this, machine)
}

internal fun Context.stopPush(session: Session) {
    val app = applicationContext
    options.edit().putBoolean("push", false).apply()
    background.launch { session.machines.forEach { app.removePush(it) } }
}

internal fun Context.stopNotices(session: Session) {
    options.edit().clear().apply()
    stopService(Intent(this, NotesService::class.java))
    notices.cancelAll()
    stopPush(session)
}

class PushDelivery : PushService() {
    private fun event(id: String, registration: Boolean = false, block: (Machine) -> Unit) {
        val app = applicationContext
        background.launch {
            runCatching {
                if (options.getBoolean("push", false)) Vault(app).load()?.byId(id)?.let(block)
            }.onFailure { if (registration) app.registrationFailed(id) }
        }
    }

    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) = event(instance, registration = true) { machine ->
        val keys = requireNotNull(endpoint.pubKeySet)
        check(endpoint.url.startsWith("https://"))
        val saved = endpoint(this, instance)
        val previous = saved.load()?.text("endpoint")
        val subscription = JSONObject().put("endpoint", endpoint.url)
            .put("keys", JSONObject().put("p256dh", keys.pubKey).put("auth", keys.auth))
        machine.call("/api/push/subscribe", subscription)
        if (!options.getBoolean("push", false) || Vault(this).load()?.byId(instance) == null) {
            machine.call("/api/push/unsubscribe", JSONObject().put("endpoint", endpoint.url))
            return@event
        }
        saved.save(JSONObject().put("endpoint", endpoint.url))
        requestedPush.remove(instance)
        options.edit().remove("push.failed.$instance").apply()
        if (previous != null && previous != endpoint.url) machine.call("/api/push/unsubscribe", JSONObject().put("endpoint", previous))
    }

    override fun onMessage(message: PushMessage, instance: String) = event(instance) { machine ->
        if (message.decrypted && message.content.size <= 65536) deliver(machine, JSONObject(String(message.content, Charsets.UTF_8)))
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        val app = applicationContext
        background.launch { app.registrationFailed(instance) }
    }

    override fun onUnregistered(instance: String) = event(instance) { machine -> removeEndpoint(this, machine) }
}
