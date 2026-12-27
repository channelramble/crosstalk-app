package app.crosstalk.android

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** One page's offers. No draft text or tokens. The serial also protects a
 * later reply that happens to have exactly the same text as an earlier one. */
internal class DraftReceipts {
    private val offered = mutableMapOf<String, String>()
    private val finished = mutableSetOf<String>()
    private val rejected = mutableSetOf<String>()
    var supported = false
        private set

    fun offer(id: String, machine: String): Boolean =
        id.isNotBlank() && id !in finished && offered.putIfAbsent(id, machine) == null

    fun waiting(id: String) = id in offered && id !in finished

    fun retry(id: String, machine: String): Boolean {
        if (id !in offered) return offer(id, machine)
        if (offered[id] != machine) return false
        if (rejected.remove(id)) finished.remove(id)
        return waiting(id)
    }

    fun cancel(id: String) {
        rejected.remove(id)
        finished.add(id)
    }

    fun receive(message: JSONObject, paired: (String) -> Boolean): Boolean? {
        if (message.text("t") != "composed") return null
        val id = message.text("id")
        val ok = message.opt("ok") as? Boolean ?: return null
        val machine = offered[id] ?: return null
        if (!waiting(id) || !paired(machine)) return null
        supported = true
        finished.add(id)
        if (!ok) rejected.add(id)
        return ok
    }

    // Older bridge pages give no receipt. Require a measured increase in
    // the stored draft for this exact chat. A JS return value is not enough.
    fun stored(id: String, baseline: Int?, observed: Int?): Boolean {
        if (supported || !waiting(id) || baseline == null || observed == null || observed <= baseline) return false
        return finished.add(id)
    }
}

/** Keep replies and shares under the same no-backup protection as the pairing. */
internal object ReplyDrafts {
    val revision = MutableStateFlow(0L)
    private fun file(context: Context) = PrivateJson(context, "replies.bin", "crosstalk.replies.v1")
    // Without its key nothing in the file can be read again. Start over instead of refusing every later share.
    private fun saved(context: Context) = try { file(context).loadSession() } catch (_: UnreadablePairing) { null }
    @Synchronized private fun entries(context: Context) = saved(context)?.array("pending").orEmpty()
    @Synchronized fun incoming(context: Context) = saved(context)?.array("incoming").orEmpty()
    @Synchronized fun updateIncoming(context: Context, items: List<JSONObject>) = replace(context, entries(context), items)

    // Keep the incoming and uploaded queues in the same encrypted atomic file.
    // A restart during handoff sees the incoming item or its receipt, never both.
    @Synchronized private fun replace(context: Context, rows: List<JSONObject>, items: List<JSONObject> = incoming(context)) {
        if (rows.isEmpty() && items.isEmpty()) file(context).forget()
        else file(context).save(JSONObject().put("pending", JSONArray(rows)).put("incoming", JSONArray(items)))
    }

    fun entry(id: String, room: String, body: String) = JSONObject().put("machine", id).put("room", room)
        .put("body", body).put("serial", UUID.randomUUID().toString())

    // Bind the insertion to both the page and the destination pairing. A linked
    // machine opened as a standalone page has different storage and a different key.
    fun share(session: Session, machine: Machine, room: String, text: String, attachments: List<JSONObject>): JSONObject {
        require(session.byKey(machine.key)?.id == machine.id && roomId.matches(room))
        require(text.isNotBlank() || attachments.isNotEmpty())
        require(attachments.all { it.text("url").startsWith("/api/rooms/$room/uploads/") })
        val row = entry(machine.id, room, text)
        val message = JSONObject().put("t", "compose").put("id", row.text("serial"))
            .put("machine", machine.key).put("room", room).put("text", text).put("attachments", JSONArray(attachments))
        return row.put("owner", checkNotNull(session.byKey("")).id).put("at", System.currentTimeMillis())
            .put("share", message)
    }

    fun packet(row: JSONObject, session: Session?, manual: Boolean = false): JSONObject? {
        val message = row.optJSONObject("share") ?: return null
        if (session == null || session.byKey("")?.id != row.text("owner") ||
            session.byKey(message.text("machine"))?.id != row.text("machine")) return null
        // The page remembers delivered IDs for one day. Never insert an older
        // share automatically, even when the app next starts after a long absence.
        if (!manual && System.currentTimeMillis() - row.optLong("at") !in 0L until 86_400_000L) return null
        return message
    }

    @Synchronized fun saveShare(context: Context, row: JSONObject, lease: TransferLease, incomingId: String? = null) {
        val paired = checkNotNull(Vault(context).load())
        check(paired.byId(row.text("machine")) != null && paired.byId(row.text("owner")) != null)
        val previous = entries(context)
        val items = incoming(context)
        if (incomingId != null) check(items.any { it.text("id") == incomingId })
        lease.check()
        replace(context, previous + row, items.filterNot { it.text("id") == incomingId })
        try {
            lease.check()
        } catch (cancelled: java.io.InterruptedIOException) {
            replace(context, previous, items)
            throw cancelled
        }
        revision.value++
    }

    @Synchronized fun save(context: Context, machine: Machine, room: String, body: String) {
        if (Vault(context).load()?.byId(machine.id) == null) return
        replace(context, entries(context) + entry(machine.id, room, body))
        revision.value++
    }

    @Synchronized fun clear(context: Context, id: String? = null) {
        if (id == null) file(context).forget()
        else replace(context, entries(context).filterNot { it.text("machine") == id || it.text("owner") == id })
        revision.value++
    }

    @Synchronized private fun marker(context: Context, serial: String, baseline: Int) {
        val rows = entries(context)
        rows.firstOrNull { it.text("serial") == serial }?.put("baseline", baseline) ?: return
        replace(context, rows)
    }

    @Synchronized fun delivered(context: Context, serial: String) {
        val rows = entries(context)
        if (rows.any { it.text("serial") == serial }) {
            replace(context, rows.filterNot { it.text("serial") == serial })
            revision.value++
        }
    }

    suspend fun pending(context: Context) = withContext(Dispatchers.IO) {
        runCatching { entries(context) }.getOrDefault(emptyList())
    }

    suspend fun restore(host: Browser) {
        val app = host.context.applicationContext
        val receipts = host.draftReceipts
        // Shares already have their exact uploaded URLs. Never upload again,
        // or infer delivery of a file from the occurrence of its caption.
        val (shares, replies) = pending(app).partition { it.has("share") }
        for (row in shares) {
            val message = packet(row, host.session) ?: continue
            if (!host.ready || receipts !== host.draftReceipts) return
            if (receipts.offer(row.text("serial"), row.text("machine"))) host.send(message)
        }
        for (row in replies) {
            val machine = host.session?.byId(row.text("machine")) ?: continue
            val room = row.text("room")
            val text = row.text("body")
            val id = row.text("serial")
            if (!roomId.matches(room) || text.isBlank() || id.isBlank()) continue
            fun current() = host.ready && receipts === host.draftReceipts && host.session?.byId(machine.id) != null
            if (!current()) return
            val observed = if (receipts.supported) null else host.draftOccurrences(machine.key, room, text)
            val baseline = (row.opt("baseline") as? Number)?.toInt() ?: observed
            if (!row.has("baseline") && baseline != null) {
                withContext(Dispatchers.IO) { marker(app, id, baseline) }
            }
            if (!current()) return
            if (receipts.offer(id, machine.id)) {
                if (receipts.stored(id, baseline, observed)) {
                    withContext(Dispatchers.IO) { delivered(app, id) }
                    continue
                }
                host.send(JSONObject().put("t", "compose").put("id", id).put("machine", machine.key)
                    .put("room", room).put("text", text).put("attachments", JSONArray()))
            }
            // The receiver also handles late receipts while a sheet is open,
            // after this bounded compatibility probe or a new reply arrives.
            if (baseline == null) continue
            for (attempt in 0..39) {
                if (!current()) return
                if (!receipts.waiting(id) || receipts.supported) break
                delay(250)
                if (!current()) return
                if (!receipts.waiting(id) || receipts.supported) break
                val count = host.draftOccurrences(machine.key, room, text)
                if (current() && receipts.stored(id, baseline, count)) {
                    withContext(Dispatchers.IO) { delivered(app, id) }
                    break
                }
            }
        }
    }
}
