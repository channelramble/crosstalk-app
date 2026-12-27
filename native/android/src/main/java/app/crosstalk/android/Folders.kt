package app.crosstalk.android

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.File
import java.io.InputStream
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal const val FOLDER_INPUT = "application/vnd.crosstalk.folder"

internal class Entry(val id: String, val name: String, val directory: Boolean, val size: Long? = null)

internal interface FolderReader {
    fun root(): Entry
    fun children(id: String): List<Entry>
    fun open(id: String): InputStream
}

/** Keep the provider and tree grant fixed even when a provider supplies opaque document IDs. */
internal class DocumentFolder(private val resolver: ContentResolver, private val source: Uri,
    private val lease: TransferLease? = null) : FolderReader {
    private val tree = DocumentsContract.isTreeUri(source)
    private val authority = checkNotNull(source.authority)
    private fun document(id: String) = if (tree) DocumentsContract.buildDocumentUriUsingTree(source, id)
        else DocumentsContract.buildDocumentUri(authority, id)

    private fun entries(uri: Uri): List<Entry> {
        val fields = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
        return checkNotNull(resolver.query(uri, fields, null, null, null)).use { rows ->
            check(!rows.extras.getBoolean(DocumentsContract.EXTRA_LOADING))
            check(rows.extras.getString(DocumentsContract.EXTRA_ERROR) == null)
            buildList {
                while (rows.moveToNext()) {
                    add(Entry(rows.getString(0), rows.getString(1), rows.getString(2) == Document.MIME_TYPE_DIR,
                        if (rows.isNull(3)) null else rows.getLong(3).takeIf { it >= 0 }))
                }
            }
        }
    }

    override fun root(): Entry {
        val id = if (tree && source.pathSegments.size == 2) DocumentsContract.getTreeDocumentId(source)
            else DocumentsContract.getDocumentId(source)
        return entries(document(id)).single().also { check(it.id == id && it.directory) }
    }

    override fun children(id: String) = entries(
        if (tree) DocumentsContract.buildChildDocumentsUriUsingTree(source, id)
        else DocumentsContract.buildChildDocumentsUri(authority, id),
    )

    override fun open(id: String) = checkNotNull(resolver.openInputStream(document(id))).let { lease?.stream(it) ?: it }
}

internal class PackedFolder(val file: File, val skipped: Set<String>)

/** Match web/src/folders.ts. Never return a partial ZIP to the composer. */
internal suspend fun packFolder(reader: FolderReader, outgoing: File): PackedFolder {
    val context = currentCoroutineContext()
    fun valid(name: String): Boolean = name.isNotBlank() && name !in setOf(".", "..") &&
        name.none { it == '/' || it == '\\' || it.isISOControl() }
    val root = reader.root()
    require(root.directory && valid(root.name))
    val folder = File(outgoing, UUID.randomUUID().toString()).apply { check(mkdirs()) }
    val target = File(folder, fileName(root.name) + ".zip")
    val seen = mutableSetOf<String>()
    val skipped = linkedSetOf<String>()
    val block = ByteArray(64 * 1024)
    var count = 0
    try {
        ZipOutputStream(target.outputStream().buffered()).use { zip ->
            fun visit(dir: Entry, prefix: String, depth: Int) {
                check(seen.add(dir.id) && depth <= 100)
                for (entry in reader.children(dir.id)) {
                    context.ensureActive()
                    require(valid(entry.name))
                    val path = "$prefix/${entry.name}"
                    if (entry.directory) {
                        if (entry.name == ".git" || entry.name == "node_modules") skipped.add(entry.name)
                        else visit(entry, path, depth + 1)
                    } else if (entry.name !in setOf(".DS_Store", "desktop.ini", "Thumbs.db")) {
                        zip.putNextEntry(ZipEntry(path))
                        reader.open(entry.id).use { input ->
                            var total = 0L
                            var chunks = 0
                            while (true) {
                                context.ensureActive()
                                val length = input.read(block)
                                if (length == -1) break
                                if (chunks++ % 16 == 0) check(folder.usableSpace > 64L * 1024 * 1024)
                                zip.write(block, 0, length)
                                total += length
                            }
                            check(entry.size == null || total == entry.size)
                        }
                        zip.closeEntry()
                        count++
                    }
                }
            }
            visit(root, root.name, 0)
            check(count > 0)
        }
        return PackedFolder(target, skipped)
    } catch (error: Exception) {
        folder.deleteRecursively()
        throw error
    }
}
