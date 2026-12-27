package app.crosstalk.android

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import java.io.File
import java.util.UUID
import kotlinx.coroutines.sync.Mutex
import org.json.JSONArray
import org.json.JSONObject

/** The caller of an Android picker, never an external share intent's suggestion. */
internal class PickTarget(val owner: String, val machine: String, val room: String) {
    fun destination(session: Session): Destination? {
        if (session.byKey("")?.id != owner || session.byId(machine) == null || !roomId.matches(room)) return null
        return Destination(machine, room, "Current chat", "")
    }
}

internal class StagedFile(val file: File, val name: String, val folder: Boolean)
internal class ShareDraft(val id: String, val text: String, val files: List<StagedFile>,
    val preferred: String?, val picked: PickTarget?) {
    var committing = false
    var attempted = false
}

/** Persist a chooser queue before letting temporary URI grants lapse. Only
 * the selected destination's normal upload code can publish an attachment. */
internal class ShareInbox(private val context: Context) {
    companion object { val lock = Mutex() }
    private val resolver = context.contentResolver
    private val root = File(context.noBackupFilesDir, "incoming")
    private fun rows() = ReplyDrafts.incoming(context)
    private fun write(rows: List<JSONObject>) = ReplyDrafts.updateIncoming(context, rows)

    private fun read(row: JSONObject): ShareDraft {
        val id = UUID.fromString(row.getString("id")).toString()
        val picked = row.optJSONObject("picked")?.let {
            PickTarget(it.getString("owner"), it.getString("machine"), it.getString("room"))
        }
        val files = row.array("files").mapIndexed { number, item ->
            StagedFile(File(root, "$id/$number"), item.getString("name"), item.getBoolean("folder"))
        }
        return ShareDraft(id, row.text("text"), files, row.text("preferred").ifBlank { null }, picked)
    }

    fun restore(): List<ShareDraft> {
        val drafts = rows().map(::read)
        val live = drafts.map { it.id }.toSet()
        // Remove orphaned staging files after a stopped copy or handoff.
        root.listFiles()?.filterNot { it.name in live }?.forEach { it.deleteRecursively() }
        return drafts
    }

    /** Consume the one automatic picker attempt *before* opening a connection.
     * Cancel, an upload failure or a process restart leaves an ordinary share. */
    fun requireManualRetry(id: String) {
        val items = rows()
        val item = items.single { it.text("id") == id }
        if (item.remove("picked") != null) write(items)
    }

    fun remove(id: String) {
        write(rows().filterNot { it.text("id") == id })
        release(id)
    }

    fun release(id: String) {
        File(root, UUID.fromString(id).toString()).deleteRecursively()
    }

    fun clear() {
        write(emptyList())
        root.deleteRecursively()
    }

    suspend fun stage(text: String, files: List<Uri>, preferred: String?, target: PickTarget?,
        camera: File?, lease: TransferLease, skipped: MutableSet<String>): ShareDraft {
        val id = UUID.randomUUID().toString()
        val directory = File(root, id)
        val items = JSONArray()
        val row = JSONObject().put("id", id).put("text", text).put("preferred", preferred).put("files", items)
        if (target != null) row.put("picked", JSONObject().put("owner", target.owner)
            .put("machine", target.machine).put("room", target.room))
        try {
            val previous = rows()
            check(previous.size < 100)
            if (files.isNotEmpty() || camera != null) check(directory.mkdirs())
            if (camera != null) {
                check(camera.isFile && camera.length() > 0)
                camera.copyTo(File(directory, "0"))
                items.put(JSONObject().put("name", camera.name).put("folder", false))
            }
            for (source in files) {
                lease.check()
                val targetFile = File(directory, items.length().toString())
                val tree = DocumentsContract.isTreeUri(source) && source.pathSegments.size == 2
                if (tree || resolver.getType(source) == DocumentsContract.Document.MIME_TYPE_DIR) {
                    val packed = packFolder(DocumentFolder(resolver, source, lease), directory)
                    check(packed.file.renameTo(targetFile))
                    packed.file.parentFile?.delete()
                    skipped.addAll(packed.skipped)
                    items.put(JSONObject().put("name", packed.file.name).put("folder", true))
                } else {
                    val name = resolver.query(source, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                        ?.use { if (it.moveToFirst()) it.getString(0) else null }?.let(::fileName) ?: "attachment"
                    lease.stream(checkNotNull(resolver.openInputStream(source))).use { input ->
                        targetFile.outputStream().use { output ->
                            val block = ByteArray(64 * 1024)
                            var chunks = 0
                            while (true) {
                                val count = input.read(block)
                                if (count < 0) break
                                if (chunks++ % 16 == 0) check(directory.usableSpace > 64L * 1024 * 1024)
                                output.write(block, 0, count)
                            }
                        }
                    }
                    items.put(JSONObject().put("name", name).put("folder", false))
                }
            }
            lease.check()
            val staged = read(row)
            write(previous + row)
            return staged
        } catch (error: Exception) {
            directory.deleteRecursively()
            throw error
        }
    }
}
