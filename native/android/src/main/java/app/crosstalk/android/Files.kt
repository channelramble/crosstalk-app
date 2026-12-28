package app.crosstalk.android

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.DocumentsContract
import android.view.DragAndDropPermissions
import android.view.DragEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import java.io.File
import java.io.InputStream
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONObject

// A folder result has arrived before its asynchronous packing job starts.
// Restoring that callback as an outstanding picker would block all future picks.
internal fun awaitingPicker(restored: Boolean, callback: Boolean, packing: Boolean) =
    restored || (callback && !packing)

internal class Voice(val host: Browser, val view: WebView, val request: PermissionRequest)
internal class Preview(val file: File, val mime: String) {
    fun picture(): Bitmap? {
        if (!mime.startsWith("image/") || mime == "image/svg+xml") return null
        val dimensions = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, dimensions)
        val longest = maxOf(dimensions.outWidth, dimensions.outHeight)
        if (longest !in 1..100_000 || dimensions.outMimeType?.startsWith("image/") != true) return null
        var sample = 1
        while (longest / sample > 1536) sample *= 2
        return BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
    }
}

/** The file picker and Android share sheet are the only routes into and out of app-private files. */
internal class Files(private val activity: MainActivity) {
    var voice by mutableStateOf<Voice?>(null)
    private val inbox by lazy { ShareInbox(activity.applicationContext) }
    private val waiting = androidx.compose.runtime.mutableStateListOf<ShareDraft>()
    private val deferred = ArrayDeque<ShareDraft>()
    private val staging = androidx.compose.runtime.mutableStateListOf<TransferLease>()
    val preparing get() = staging.isNotEmpty()
    val draft get() = waiting.firstOrNull()
    private var inboxGeneration = 0
    private var pickTarget: PickTarget? = null
    private var restoredPicker = false
    var preview by mutableStateOf<Preview?>(null)
    var busy by mutableStateOf(false)
    /** Something is on its way, or another app was opened to choose, take or save something for this one. */
    val occupied get() = busy || preparing || choice != null || capture != null || saving != null || packing?.isActive == true ||
        uploadJob?.isActive == true || voice != null || preview != null
    private var choice: ValueCallback<Array<Uri>>? = null
    private var capture: Uri? = null
    private var captureName: String? = null
    private var currentFile: Preview? = null
    private var uploadJob: Job? = null
    private var pickedFor: (() -> Boolean)? = null
    private var packing: Job? = null
    private var saving: Pair<Browser, FileRequest>? = null
    private var transfer: TransferLease? = null
    private var player: View? = null
    private var dismissPlayer: WebChromeClient.CustomViewCallback? = null
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = closePlayer()
    }
    private val resolver get() = activity.contentResolver
    private val outgoing get() = File(activity.cacheDir, "outgoing")
    private fun uri(file: File): Uri = FileProvider.getUriForFile(activity, activity.packageName + ".files", file)

    private val files = activity.registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { finishPick(it) }
    private val folder = activity.registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { root ->
        val current = pickedFor
        if (current == null) {
            finishPick(listOfNotNull(root))
            return@registerForActivityResult
        }
        if (root == null || !externalContent(root) || !current()) {
            finishPick(emptyList())
            return@registerForActivityResult
        }
        busy = true
        val lease = TransferLease().also { transfer = it }
        packing = activity.lifecycleScope.launch {
            try {
                val packed = withContext(Dispatchers.IO) { packFolder(DocumentFolder(resolver, root, lease), outgoing) }
                if (current()) {
                    reportSkipped(packed)
                    finishPick(listOf(uri(packed.file)), generated = true)
                } else {
                    packed.file.parentFile?.deleteRecursively()
                    finishPick(emptyList())
                }
            } catch (_: Exception) {
                if (pickedFor === current) {
                    finishPick(emptyList())
                    activity.tell("Couldn’t read this entire folder. Check its files and available storage, or attach a ZIP.")
                }
            } finally {
                if (transfer === lease) { transfer = null; busy = false; packing = null }
            }
        }
    }

    private fun reportSkipped(packed: PackedFolder) {
        if (packed.skipped.isNotEmpty()) activity.tell("Folder attached without " + packed.skipped.joinToString(", ") + ".")
    }

    private val oneFile = activity.registerForActivityResult(ActivityResultContracts.OpenDocument()) { finishPick(listOfNotNull(it)) }
    private val photo = activity.registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { finishPick(listOfNotNull(it)) }
    private val photos = activity.registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { finishPick(it) }
    fun rememberPicker(state: Bundle) {
        state.putString("cameraFile", captureName)
        state.putBoolean("pickerOpen", awaitingPicker(restoredPicker, choice != null, packing != null))
        pickTarget?.let {
            state.putString("pickerOwner", it.owner)
            state.putString("pickerMachine", it.machine)
            state.putString("pickerRoom", it.room)
        }
    }
    fun restorePicker(state: Bundle?) {
        restoredPicker = state?.getBoolean("pickerOpen") == true
        if (restoredPicker && state != null) {
            val owner = state.getString("pickerOwner")
            val machine = state.getString("pickerMachine")
            val room = state.getString("pickerRoom")
            if (owner != null && machine != null && room != null) pickTarget = PickTarget(owner, machine, room)
        }
        captureName = state?.getString("cameraFile")?.takeIf { it.matches(Regex("Camera-[0-9]+[.]jpg")) }
    }
    private val camera = activity.registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok && choice == null) {
            val recovered = captureName?.let { File(outgoing, it) }?.takeIf { it.isFile }
            if (recovered != null && restoredPicker) stage("", emptyList(), picked = pickTarget, camera = recovered)
            else activity.tell("The camera closed while Crosstalk restarted. Take the photo again.")
            restoredPicker = false
            pickTarget = null
        } else finishPick(listOfNotNull(capture.takeIf { ok }), generated = true)
        capture = null
        captureName = null
    }
    private val cameraAccess = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it && (choice != null || restoredPicker)) takePhoto()
        else {
            finishPick(emptyList())
            if (!it) activity.cameraDenied()
        }
    }
    private val microphone = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { finishVoice(it) }
    private val save = activity.registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { dest ->
        val request = saving
        val local = currentFile
        saving = null
        currentFile = null
        if (dest == null || !externalContent(dest)) return@registerForActivityResult
        when {
            local != null -> saveCopy(local, dest)
            request != null && request.first.session?.byId(request.second.machine.id) != null ->
                fetch(request.first, request.second, "save", dest)
            else -> {
                activity.lifecycleScope.launch(Dispatchers.IO) { removePartial(dest) }
                activity.tell("Crosstalk restarted while choosing a file. Please save it again.")
            }
        }
    }

    private fun externalContent(uri: Uri): Boolean =
        uri.scheme == "content" && !uri.authority.isNullOrBlank() && '@' !in uri.authority.orEmpty() &&
            uri.authority != activity.packageName + ".files"

    private fun closePlayer() {
        back.remove()
        player?.let { (it.parent as? ViewGroup)?.removeView(it) }
        player = null
        dismissPlayer?.onCustomViewHidden()
        dismissPlayer = null
    }

    fun cancelPick() {
        if (packing != null) {
            transfer?.close()
            transfer = null
            busy = false
        }
        packing?.cancel()
        packing = null
        // A newly mounted page has no callback, but Android can still be
        // about to return a result to the recreated Activity.
        if (choice != null) finishPick(emptyList())
    }

    internal fun finishPick(uris: List<Uri>, generated: Boolean = false) {
        val result = if (generated) uris else uris.filter(::externalContent)
        val callback = choice
        choice = null
        pickedFor = null
        if (callback == null && restoredPicker && result.isNotEmpty() && !generated) {
            if (result.size <= 50) stage("", result, picked = pickTarget)
            else activity.tell("Choose up to 50 files at once.")
        }
        pickTarget = null
        restoredPicker = false
        callback?.onReceiveValue(result.toTypedArray().takeIf { it.isNotEmpty() })
    }

    private fun takePhoto() {
        runCatching {
            outgoing.mkdirs()
            val file = File.createTempFile("Camera-", ".jpg", outgoing)
            captureName = file.name
            capture = uri(file)
            camera.launch(checkNotNull(capture))
        }.onFailure { finishPick(emptyList()); activity.tell("No camera is available. Choose a photo instead.") }
    }

    fun requestVoice() {
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) finishVoice(true)
        else microphone.launch(Manifest.permission.RECORD_AUDIO)
    }

    fun finishVoice(allowed: Boolean) {
        val pending = voice ?: return
        voice = null
        if (allowed && pending.host.matches(pending.view, pending.request.origin.toString())) {
            pending.host.session?.byKey("")?.let { activity.options.edit().putBoolean("voice." + it.id, true).apply() }
            pending.request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else pending.request.deny()
    }

    fun attach(host: Browser, web: WebView) {
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                if (player != null || !host.matches(web)) { callback.onCustomViewHidden(); return }
                player = view
                dismissPlayer = callback
                activity.addContentView(view, ViewGroup.LayoutParams(-1, -1))
                back.isEnabled = true
                activity.onBackPressedDispatcher.addCallback(activity, back)
            }
            override fun onHideCustomView() = closePlayer()

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (busy || choice != null || restoredPicker || !host.matches(view)) return false
                choice = callback
                val account = host.session
                val room = host.routeRoom
                val owner = account?.byKey("")
                val machine = account?.byKey(host.selectedKey)
                pickTarget = if (room != null && owner != null && machine != null) PickTarget(owner.id, machine.id, room)
                    else null
                val kinds = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }.filter { '/' in it }
                val multi = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                runCatching {
                    when {
                        kinds == listOf(FOLDER_INPUT) -> {
                            val page = view.url
                            val session = host.session
                            pickedFor = { host.matches(view) && view.url == page && host.session === session }
                            folder.launch(null)
                        }
                        params.isCaptureEnabled && kinds.any { it.startsWith("image/") } -> {
                            if (activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) takePhoto()
                            else cameraAccess.launch(Manifest.permission.CAMERA)
                        }
                        kinds.isNotEmpty() && kinds.all { it == "image/*" || it == "video/*" } -> {
                            val filter = when (kinds.toSet()) {
                                setOf("image/*") -> ActivityResultContracts.PickVisualMedia.ImageOnly
                                setOf("video/*") -> ActivityResultContracts.PickVisualMedia.VideoOnly
                                else -> ActivityResultContracts.PickVisualMedia.ImageAndVideo
                            }
                            val request = PickVisualMediaRequest(filter)
                            if (multi) photos.launch(request) else photo.launch(request)
                        }
                        else -> {
                            val types = kinds.ifEmpty { listOf("*/*") }.toTypedArray()
                            if (multi) files.launch(types) else oneFile.launch(types)
                        }
                    }
                }.onFailure { finishPick(emptyList()); activity.tell("Couldn’t open that picker. Choose another source.") }
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                if (voice != null || !host.matches(web, request.origin.toString()) ||
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) request.deny()
                else {
                    voice = Voice(host, web, request)
                    val home = host.session?.byKey("")
                    if (home != null && activity.options.getBoolean("voice." + home.id, false)) requestVoice()
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (voice?.request === request) voice = null
            }
        }
        web.setOnDragListener { _, event ->
            when (event.action) {
                DragEvent.ACTION_DRAG_STARTED -> event.clipDescription?.hasMimeType("*/*") == true
                DragEvent.ACTION_DROP -> {
                    val acquired = activity.requestDragAndDropPermissions(event)
                    if (receive(event.clipData, null, grant = acquired)) true
                    else { acquired?.release(); false }
                }
                else -> true
            }
        }
    }

    fun restoreInbox() {
        val generation = inboxGeneration
        activity.lifecycleScope.launch {
            try {
                ShareInbox.lock.withLock {
                    val saved = withContext(Dispatchers.IO) { inbox.restore() }
                    if (generation == inboxGeneration) waiting.addAll(saved)
                }
            } catch (_: Exception) {
                activity.tell("Couldn’t open your saved shares. Unlock this phone and reopen Crosstalk.")
            }
        }
    }

    fun cancelPreparation() { staging.firstOrNull()?.close() }

    private fun stage(text: String, sources: List<Uri>, preferred: String? = null,
        picked: PickTarget? = null, camera: File? = null, grant: DragAndDropPermissions? = null) {
        val lease = TransferLease()
        val generation = inboxGeneration
        staging.add(lease)
        activity.lifecycleScope.launch {
            val skipped = linkedSetOf<String>()
            try {
                ShareInbox.lock.withLock {
                    if (generation != inboxGeneration) return@withLock
                    val item = withContext(Dispatchers.IO) {
                        inbox.stage(text, sources, preferred, picked, camera, lease, skipped)
                    }
                    if (generation == inboxGeneration) {
                        waiting.add(item)
                        if (skipped.isNotEmpty()) activity.tell("Folder added without " + skipped.joinToString(", ") + ".")
                    }
                }
            } catch (_: Exception) {
                if (generation == inboxGeneration && runCatching { lease.check() }.isSuccess) {
                    activity.tell("Couldn’t keep this share. Check the files and available space, then share again.")
                }
            } finally {
                grant?.release()
                staging.remove(lease)
            }
        }
    }

    private fun receive(data: ClipData?, target: String?, explicitText: String = "",
        grant: DragAndDropPermissions? = null): Boolean {
        val items = (0 until (data?.itemCount ?: 0)).map { data!!.getItemAt(it) }
        val files = items.mapNotNull { it.uri?.takeIf(::externalContent) }.distinct()
        val text = explicitText.ifBlank { items.mapNotNull { it.text }.joinToString("\n") }
        if (files.isEmpty() && text.isBlank()) return false
        if (files.size > 50 || text.length > 100_000) {
            activity.tell("Share up to 50 files or 100,000 characters at a time.")
            return false
        }
        stage(text, files, target, grant = grant)
        return true
    }

    @Suppress("DEPRECATION")
    fun incoming(intent: Intent) {
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
        val clip = intent.clipData ?: run {
            val uris = if (intent.action == Intent.ACTION_SEND_MULTIPLE)
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
            else listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
            uris.firstOrNull()?.let {
                ClipData.newRawUri("", it).apply { uris.drop(1).forEach { item -> addItem(ClipData.Item(item)) } }
            }
        }
        val shortcut = intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID)
        if (!receive(clip, shortcut, text)) activity.tell("Share text or up to 50 files with Crosstalk.")
    }

    fun paste() {
        if (!receive(activity.getSystemService(ClipboardManager::class.java)?.primaryClip, null)) {
            activity.tell("Copy text or a picture, then try again.")
        }
    }

    fun defer(item: ShareDraft) {
        if (item !== draft || item.committing) return
        if (item.picked != null) {
            item.attempted = true
            activity.lifecycleScope.launch {
                runCatching { requireManualRetry(item) }
                    .onFailure { activity.tell("Couldn’t save the change to this share. Check storage and try again.") }
            }
        }
        deferred.addLast(waiting.removeAt(0))
    }

    fun reopen() {
        waiting.addAll(deferred)
        deferred.clear()
    }

    fun discard(item: ShareDraft) {
        if (item !== draft || item.committing) return
        waiting.removeAt(0)
        activity.lifecycleScope.launch {
            runCatching {
                ShareInbox.lock.withLock { withContext(NonCancellable + Dispatchers.IO) { inbox.remove(item.id) } }
            }.onFailure { activity.tell("Couldn’t remove this share from the phone. It may appear again.") }
        }
    }

    fun stopTransfer() {
        transfer?.close()
        transfer = null
        busy = false
        uploadJob?.cancel()
        uploadJob = null
        currentFile = null
        saving = null
        cancelPick()
    }

    fun close(clearInbox: Boolean = true) {
        stopTransfer()
        closePlayer()
        finishVoice(false)
        preview = null
        restoredPicker = false
        pickTarget = null
        // Leaving a temporary computer returns to the original profile.
        if (!clearInbox) return
        inboxGeneration++
        staging.forEach { it.close() }
        waiting.clear()
        deferred.clear()
    }

    private fun upload(machine: Machine, room: String, source: StagedFile, lease: TransferLease): JSONObject {
        check(roomId.matches(room))
        val name = source.name
        val request = machine.request("/api/rooms/$room/uploads?name=" + Uri.encode(name))
            .post(object : RequestBody() {
                override fun contentType() = "application/octet-stream".toMediaType()
                override fun isOneShot() = true
                override fun writeTo(sink: BufferedSink) {
                    val input = source.file.inputStream()
                    lease.stream(input).source().use { sink.writeAll(it) }
                }
            }).build()
        val call = network.newCall(request)
        lease.bind { call.cancel() }
        return call.execute().use { response ->
            check(response.isSuccessful)
            val url = JSONObject(response.body.string()).getString("url")
            check(url.startsWith("/api/rooms/$room/uploads/") && '/' !in url.substringAfter("/uploads/") && '?' !in url && '#' !in url)
            JSONObject().put("name", name).put("url", url).apply { if (source.folder) put("folder", true) }
        }
    }

    private suspend fun requireManualRetry(item: ShareDraft) {
        withContext(NonCancellable) {
            ShareInbox.lock.withLock { withContext(Dispatchers.IO) { inbox.requireManualRetry(item.id) } }
        }
    }

    fun place(host: Browser, chat: Destination) {
        val data = draft ?: return
        val session = host.session ?: return
        val machine = session.byId(chat.machine) ?: return
        if (busy || data.committing || !host.ready || !roomId.matches(chat.room)) return
        busy = true
        val lease = TransferLease().also { transfer = it }
        uploadJob = activity.lifecycleScope.launch {
            try {
                if (data.picked != null) requireManualRetry(data)
                lease.check()
                val attachments = data.files.map { source ->
                    check(host.session?.byId(machine.id) != null && draft === data)
                    withContext(Dispatchers.IO) { upload(machine, chat.room, source, lease) }
                }
                lease.check()
                check(host.session?.byId(machine.id) != null && draft === data)
                // Finish the handoff even if the Activity is recreated during the
                // atomic write. The lease still lets Cancel stop that write.
                val row = ReplyDrafts.share(session, machine, chat.room, data.text, attachments)
                data.committing = true
                withContext(NonCancellable) {
                    ShareInbox.lock.withLock {
                        withContext(Dispatchers.IO) {
                            ReplyDrafts.saveShare(activity.applicationContext, row, lease, data.id)
                            inbox.release(data.id)
                        }
                        if (draft === data) waiting.removeAt(0)
                    }
                }
            } catch (_: Exception) {
                if (transfer === lease) activity.tell("Couldn’t save this draft. Check the connection and available space, then try again.")
            } finally {
                data.committing = false
                if (transfer === lease) { transfer = null; busy = false }
            }
        }
    }

    fun offer(host: Browser, msg: JSONObject) {
        val action = msg.text("t")
        val request = host.session?.fileRequest(msg.text("url"), msg.text("name"), action == "share") ?: return
        if (busy || saving != null || currentFile != null) {
            activity.tell("Wait for the current transfer or cancel it first.")
            return
        }
        if (request.link) {
            choose(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, request.path))
        } else if (action == "save") {
            saving = host to request
            runCatching { save.launch(request.name) }.onFailure { saving = null; activity.tell("Choose a files app to save this item.") }
        } else fetch(host, request, action, null)
    }

    private fun removePartial(dest: Uri) {
        // This destination came from ACTION_CREATE_DOCUMENT. It is a new document,
        // never an existing file selected through a read/open request.
        if (runCatching { DocumentsContract.deleteDocument(resolver, dest) }.getOrDefault(false)) return
        runCatching { resolver.delete(dest, null, null) }
    }

    fun savePreview(file: Preview) {
        if (busy || currentFile != null || saving != null) return
        currentFile = file
        runCatching { save.launch(file.file.name) }.onFailure {
            currentFile = null
            activity.tell("Choose a files app to save this item.")
        }
    }

    private fun saveCopy(file: Preview, dest: Uri) {
        busy = true
        preview = null
        val lease = TransferLease().also { transfer = it }
        activity.lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    file.file.inputStream().use { source ->
                        checkNotNull(resolver.openOutputStream(dest, "wt")).use { lease.watchOutput(it); lease.stream(source).copyTo(it) }
                    }
                    lease.check()
                }
                activity.tell("File saved.")
            } catch (_: Exception) {
                withContext(NonCancellable + Dispatchers.IO) { removePartial(dest) }
                if (transfer === lease) activity.tell("Couldn’t save this file. Check the folder and available space.")
            } finally {
                if (transfer === lease) { transfer = null; busy = false }
            }
        }
    }

    private fun fetch(host: Browser, request: FileRequest, action: String, destination: Uri?) {
        if (host.session?.byId(request.machine.id) == null) return
        busy = true
        val lease = TransferLease().also { transfer = it }
        activity.lifecycleScope.launch {
            try {
                val local = withContext(Dispatchers.IO) {
                    val call = network.newCall(request.machine.request(request.path).build())
                    lease.bind { call.cancel() }
                    call.execute().use { response ->
                        check(response.isSuccessful)
                        lease.check()
                        val data = lease.stream(response.body.byteStream())
                        if (destination != null) {
                            checkNotNull(resolver.openOutputStream(destination, "wt")).use { lease.watchOutput(it); data.copyTo(it) }
                            lease.check()
                            null
                        } else store(data, request.name)
                    }
                }
                if (transfer !== lease || host.session?.byId(request.machine.id) == null) {
                    local?.file?.parentFile?.deleteRecursively()
                    return@launch
                }
                when {
                    local == null -> activity.tell("File saved.")
                    action == "share" -> open(local, share = true)
                    else -> preview = local
                }
            } catch (_: Exception) {
                if (destination != null) withContext(NonCancellable + Dispatchers.IO) { removePartial(destination) }
                if (transfer === lease) activity.tell("Couldn’t download this file. Check your connection and available storage.")
            } finally {
                if (transfer === lease) { transfer = null; busy = false }
            }
        }
    }

    private fun store(input: InputStream, name: String): Preview {
        val folder = File(outgoing, UUID.randomUUID().toString()).apply { check(mkdirs()) }
        val file = File(folder, name)
        try {
            file.outputStream().buffered().use { out ->
                val buffer = ByteArray(65536)
                var counter = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (++counter % 16 == 1) check(folder.usableSpace > 64L * 1024 * 1024)
                    out.write(buffer, 0, count)
                }
            }
        } catch (e: Exception) { folder.deleteRecursively(); throw e }
        val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
        return Preview(file, type ?: "application/octet-stream")
    }

    fun canOpen(file: Preview) = file.mime in listOf("application/pdf", "text/plain", "text/markdown") ||
        file.mime.substringBefore('/') in listOf("image", "audio", "video") && file.mime != "image/svg+xml"

    fun open(file: Preview, share: Boolean) {
        preview = null
        val link = uri(file.file)
        val action = if (share) Intent(Intent.ACTION_SEND).setType(file.mime).putExtra(Intent.EXTRA_STREAM, link)
        else if (canOpen(file)) Intent(Intent.ACTION_VIEW).setDataAndType(link, file.mime) else return
        action.clipData = ClipData.newRawUri(file.file.name, link)
        choose(action.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }

    fun copy(file: Preview) {
        preview = null
        activity.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(
            ClipData.newUri(resolver, file.file.name, uri(file.file)),
        )
    }

    private fun choose(intent: Intent) {
        runCatching { activity.startActivity(Intent.createChooser(intent, null)) }
            .onFailure { activity.tell("Install an app that can handle this file and try again.") }
    }

    suspend fun prune(all: Boolean = false) {
        if (all) ShareInbox.lock.withLock { inbox.clear() }
        val cutoff = System.currentTimeMillis() - 24L * 3600 * 1000
        outgoing.listFiles()?.filter { all || it.lastModified() < cutoff }?.forEach { it.deleteRecursively() }
    }
}
