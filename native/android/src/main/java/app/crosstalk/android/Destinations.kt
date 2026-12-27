package app.crosstalk.android

import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.service.quicksettings.TileService
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Column
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject

internal fun shortcutId(machine: String, room: String) = "chat-$machine-$room"

internal fun Context.destination(id: String, route: String, from: String? = null) =
    Intent(this, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
        .setData(Uri.Builder().scheme("ct-open").authority(id).apply { if (from != null) appendQueryParameter("from", from) }.fragment(route.removePrefix("#")).build())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

internal data class Destination(val machine: String, val room: String, val title: String, val state: String,
    val whenUpdated: Long = System.currentTimeMillis(), val tag: String = "") {
    val id get() = shortcutId(machine, room)
    fun open(context: Context) = context.destination(machine, "#/room/$room")
}

internal fun Chats.destinations(session: Session) = sections.flatMap { section ->
    section.rows.mapNotNull { row ->
        val machine = session.byKey(row.machine) ?: return@mapNotNull null
        if (!roomId.matches(row.room) || row.title.isBlank()) return@mapNotNull null
        Destination(machine.id, row.room, row.title.take(128), row.status)
    }
}.distinctBy { it.id }

internal fun canPublishConversation(sdk: Int, enabled: Boolean) = sdk >= 30 && enabled

internal fun mergeDestinations(previous: List<Destination>, incoming: List<Destination>, signingOut: Boolean): List<Destination> {
    if (signingOut) return emptyList()
    if (incoming.isEmpty()) return previous
    val tags = previous.associateBy { it.id }
    return incoming.map { row ->
        val pending = tags[row.id]
        if (row.state == "waiting" && pending?.state == "waiting" && pending.tag.isNotEmpty())
            row.copy(tag = pending.tag) else row
    }
}

private fun Context.conversation(row: Destination) = ShortcutInfo.Builder(this, row.id)
    .setShortLabel(row.title).setIcon(Icon.createWithResource(this, R.drawable.launcher))
    .setCategories(setOf("app.crosstalk.android.CHAT")).setIntent(row.open(this))
    .apply {
        if (Build.VERSION.SDK_INT >= 29) {
            setLongLived(true)
            setPerson(Person.Builder().setKey(row.id).setName(row.title).build())
        }
    }

internal fun Context.publishConversation(row: Destination): Boolean {
    if (!canPublishConversation(Build.VERSION.SDK_INT, options.getBoolean("shortcuts", false))) return false
    val manager = getSystemService(ShortcutManager::class.java) ?: return false
    manager.pushDynamicShortcut(conversation(row).build())
    return true
}

/** No conversation text or account addresses are copied into widgets, shortcuts or offline rows. */
internal class ChatIndex(private val context: Context) {
    private val file = PrivateJson(context, "rooms.bin", "crosstalk.rooms.v1")
    private val shortcuts get() = context.getSystemService(ShortcutManager::class.java)
    private companion object { val lock = Any() }
    fun load(): List<Destination> = runCatching {
        file.load()?.array("rooms")?.map { Destination(it.text("machine"), it.text("room"), it.text("title"), it.text("state"), it.optLong("when"), it.text("tag")) }
    }.getOrNull().orEmpty()

    private fun save(rows: List<Destination>) {
        if (rows.isEmpty()) file.forget()
        else {
            val names = JSONArray(rows.map { JSONObject().put("machine", it.machine).put("room", it.room)
                .put("title", it.title).put("state", it.state).put("when", it.whenUpdated).put("tag", it.tag) })
            file.save(JSONObject().put("rooms", names))
        }
    }

    suspend fun update(machine: String, room: String?, tag: String, state: String) {
        runCatching {
            synchronized(lock) {
                val rows = load()
                if (rows.isEmpty()) return
                val now = System.currentTimeMillis()
                val next = rows.map { row ->
                    if (row.machine != machine || (if (room == null) row.tag != tag else row.room != room)) row
                    else row.copy(state = state, whenUpdated = now, tag = tag)
                }
                if (next == rows) return
                save(next)
            }
            ChatsWidget().updateAll(context)
        }
    }

    suspend fun write(incoming: List<Destination>, signingOut: Boolean = false) {
        val rows = synchronized(lock) {
            val paired = if (signingOut) null else (Vault(context).load() ?: return)
            val previous = if (signingOut) emptyList() else load().filter { paired?.byId(it.machine) != null }
            mergeDestinations(previous, incoming.filter { paired?.byId(it.machine) != null }, signingOut).also { save(it) }
        }
        runCatching { ChatsWidget().updateAll(context) }
        runCatching {
            val manager = shortcuts ?: return
            val shown = if (context.options.getBoolean("shortcuts", false)) rows.take(minOf(4, (manager.maxShortcutCountPerActivity - 1).coerceAtLeast(0)))
                else emptyList()
            val obsolete = manager.dynamicShortcuts.map { it.id } - shown.map { it.id }.toSet()
            if (obsolete.isNotEmpty()) {
                manager.removeDynamicShortcuts(obsolete)
                // Keep Android’s per-conversation settings when recent chats rotate.
            }
            if (signingOut && Build.VERSION.SDK_INT >= 30) {
                val cached = manager.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).map { it.id }
                if (cached.isNotEmpty()) manager.removeLongLivedShortcuts(cached)
            }
            if (shown.isNotEmpty()) manager.dynamicShortcuts = shown.map { context.conversation(it).build() }
        }
    }
}

class ChatsWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = ChatsWidget()
}

class ChatsWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val rows = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { ChatIndex(context).load() }
        provideContent {
            GlanceTheme {
                Column(GlanceModifier.fillMaxSize().background(GlanceTheme.colors.surface).padding(12.dp)) {
                    Text("Crosstalk", modifier = GlanceModifier.fillMaxWidth()
                        .clickable(actionStartActivity(Intent(context, MainActivity::class.java))).padding(6.dp),
                        style = TextStyle(color = GlanceTheme.colors.primary, fontSize = 16.sp, fontWeight = FontWeight.Bold))
                    rows.take(5).forEach { row ->
                        val status = if (System.currentTimeMillis() - row.whenUpdated !in 0L..1_800_000L) "" else when (row.state) {
                            "waiting" -> " · Needs you"
                            "working" -> " · Working"
                            "error" -> " · Stopped"
                            else -> ""
                        }
                        Text(row.title + status, modifier = GlanceModifier.fillMaxWidth()
                            .clickable(actionStartActivity(row.open(context))).padding(8.dp),
                            style = TextStyle(color = GlanceTheme.colors.onSurface), maxLines = 1)
                    }
                }
            }
        }
    }
}

class ChatsTile : TileService() {
    @Suppress("DEPRECATION")
    override fun onClick() {
        super.onClick()
        val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        unlockAndRun {
            if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
            else startActivityAndCollapse(open)
        }
    }
}
