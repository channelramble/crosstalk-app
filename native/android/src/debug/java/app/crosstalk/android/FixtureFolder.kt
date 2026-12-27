package app.crosstalk.android

import android.content.ContentProvider
import android.content.ContentValues
import android.database.MatrixCursor
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document

/** A private, read-only document tree for the emulator's end-to-end test. No disk access. */
class FixtureFolder : ContentProvider() {
    private val sample = "Basil and thyme".toByteArray()
    override fun onCreate() = true
    override fun getType(uri: Uri) = if (uri.lastPathSegment == "plan") "text/plain" else Document.MIME_TYPE_DIR
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?): MatrixCursor {
        check(Build.HARDWARE in setOf("ranchu", "goldfish"))
        val row = when (uri.path) {
            "/tree/garden/document/garden" -> arrayOf<Any?>("garden", "Seeds", Document.MIME_TYPE_DIR, null)
            "/tree/garden/document/garden/children" -> arrayOf<Any?>("herbs", "Herbs", Document.MIME_TYPE_DIR, null)
            "/tree/garden/document/herbs/children" -> arrayOf<Any?>("plan", "plan.txt", "text/plain", sample.size)
            else -> error("Unknown fixture document")
        }
        return MatrixCursor(checkNotNull(projection)).apply { addRow(row) }
    }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        check(mode == "r" && uri.path == "/tree/garden/document/plan")
        val (input, output) = ParcelFileDescriptor.createPipe()
        ParcelFileDescriptor.AutoCloseOutputStream(output).use { it.write(sample) }
        return input
    }
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
