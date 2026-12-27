package app.crosstalk.android

import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONObject

internal val network by lazy {
    OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS).build()
}

internal val roomId = Regex("[A-Za-z0-9_-]{1,160}")
private val route = Regex("""#/(?:room/[\w-]+(?:/home)?|settings(?:/[\w-]+)?|rooms|bookmarks|terminal|screen|devices|setup|usage)""")
internal fun go(machine: String, url: String): JSONObject? =
    if (route.matches(url)) JSONObject().put("t", "go").put("machine", machine).put("url", url) else null

// Use a stable installation-local identifier in PendingIntents and shortcuts. Never
// send the bearer token, a machine address, or a device name to a distributor.
internal class Machine(val origin: String, val key: String, val name: String, private val token: String) {
    val id = Base64.getUrlEncoder().withoutPadding().encodeToString(
        MessageDigest.getInstance("SHA-256").digest("$origin\n$token".toByteArray()),
    )

    fun request(path: String): Request.Builder {
        require(path.startsWith("/api/") && !path.contains('#') && !path.contains('\\'))
        val url = origin + path
        require(HubAddress.origin(url) == origin)
        val builder = Request.Builder().url(url)
        // OkHttp and java.net must agree on the destination before the header is added.
        require(HubAddress.origin(builder.build().url.toString()) == origin)
        return builder.header("Authorization", "Bearer $token")
    }

    fun call(path: String, body: JSONObject? = null, deadlineSeconds: Long? = null): JSONObject {
        val request = request(path)
        if (body != null) request.post(body.toString().toRequestBody("application/json".toMediaType()))
        val call = network.newCall(request.build())
        if (deadlineSeconds != null) call.timeout().timeout(deadlineSeconds, TimeUnit.SECONDS)
        return call.execute().use {
            check(it.isSuccessful)
            // Approval and message replies can include long histories we never need.
            if (body != null) JSONObject() else JSONObject(it.body.string())
        }
    }
}

internal class FileRequest(val machine: Machine, val path: String, val name: String, val link: Boolean)
private val filePath = Regex("""/api/rooms/[\w-]+/uploads/[^/]+""")
private val folderPath = Regex("""/api/rooms/[\w-]+/folders/[\w-]+/[^/]+""")
private val chatPath = Regex("""/api/chats/[\w-]+/export\.md""")
private val projectFile = Regex("""/api/rooms/[\w-]+/files""")
private val unsafeName = Regex("""[\p{Cc}\p{Cf}/\\:*?"<>|]""")

internal fun fileName(value: String): String = value.replace(unsafeName, "_")
    .trim().trim('.').takeLast(120).trim(' ', '.').ifBlank { "download" }
    .let { if (it.substringBefore('.').matches(Regex("(?i)CON|PRN|AUX|NUL|LPT[0-9]|COM[0-9]"))) "_$it" else it }
    .let { if (it.substringAfterLast('.').lowercase() in setOf("lnk", "desktop", "command", "url", "apk", "apks", "exe", "bat", "cmd")) "$it.download" else it }

internal fun Session.fileRequest(url: String, name: String, sharing: Boolean): FileRequest? = runCatching {
    val machine = machines.singleOrNull { url.startsWith(it.origin + "/") } ?: return null
    val uri = URI(url)
    if (HubAddress.origin(url) != machine.origin || uri.rawUserInfo != null || '\\' in url) return null
    val raw = uri.rawPath
    val query = uri.rawQuery
    if (sharing && raw == "/" && query == null && uri.rawFragment?.matches(Regex("""/room/[\w-]+(?:/home)?""")) == true) {
        return FileRequest(machine, url, fileName(name), true)
    }
    if (uri.rawFragment != null || Regex("%(?:2e|2f|5c|00)", RegexOption.IGNORE_CASE).containsMatchIn(raw) ||
        raw.substringAfterLast("/") in setOf(".", "..")) return null
    fun parameter(key: String) = query != null && query.startsWith("$key=") && query.length > key.length + 1 &&
        '&' !in query && !query.contains("%00", true)
    if (!(query == null && (filePath.matches(raw) || chatPath.matches(raw)) ||
        folderPath.matches(raw) && parameter("file") || projectFile.matches(raw) && parameter("path"))) return null
    FileRequest(machine, url.removePrefix(machine.origin), fileName(name), false)
}.getOrNull()

internal class AppLink(val target: String, val machine: String = "", val pairing: Boolean = false)

internal fun AppLink.relayTarget(ready: Boolean, session: Session?): JSONObject? {
    if (!ready || HubAddress.origin(machine) != machine) return null
    // A forwarded address can be this page's home. Only a saved pairing
    // determines the page key, which is the empty string for that home.
    val source = session?.machines?.singleOrNull { it.origin == machine } ?: return null
    return go(source.key, target)
}

/** Keep the destination in memory through pairing and the following page
 * reload. A replacement sign-in at the same address is a different source. */
internal class RelayPairing private constructor(private val link: AppLink, private val relay: String) {
    val origin get() = link.machine
    private var source: String? = null
    private var finished = false

    fun cancel() {
        finished = true
        source = null
    }

    fun paired(account: Session): Boolean {
        if (finished || source != null) return false
        source = account.machines.singleOrNull()?.takeIf { it.origin == origin }?.id
        if (source == null) cancel()
        return source != null
    }

    fun current(session: Session): Boolean {
        if (finished || session.byId(relay) == null) return false
        val expected = source ?: return session.machines.none { it.origin == origin }
        return session.byId(expected)?.origin == origin
    }

    fun take(ready: Boolean, session: Session?): JSONObject? {
        if (!ready || source == null) return null
        val valid = session != null && current(session)
        cancel()
        return if (valid) link.relayTarget(ready, session) else null
    }

    companion object {
        fun create(link: AppLink, relay: String): RelayPairing? =
            if (!link.pairing && HubAddress.origin(link.machine) == link.machine && go(link.machine, link.target) != null)
                RelayPairing(link, relay) else null
    }
}

internal fun appLink(value: String): AppLink? = runCatching {
    val uri = URI(value)
    if (uri.scheme != "crosstalk") {
        val (origin, code) = HubAddress.parse(value, "") ?: return null
        return AppLink("$origin/#pair=$code", pairing = true)
    }
    if (uri.rawUserInfo != null || uri.port != -1) return null
    fun query(key: String): String? {
        val raw = uri.rawQuery ?: return ""
        if (!raw.startsWith("$key=") || raw.length <= key.length + 1 || '&' in raw) return null
        return URLDecoder.decode(raw.substringAfter('='), "UTF-8")
    }
    when (uri.host) {
        "pair" -> {
            val raw = query("url") ?: return null
            if (uri.rawPath !in setOf("", "/") || raw.trimEnd('/') != HubAddress.origin(raw)) return null
            val (origin, code) = HubAddress.parse(raw.trimEnd('/') + "/#" + uri.rawFragment, "") ?: return null
            AppLink("$origin/#pair=$code", pairing = true)
        }
        "room" -> {
            val machine = query("machine") ?: return null
            if (uri.rawFragment != null || !roomId.matches(uri.rawPath.removePrefix("/"))) return null
            if (machine != "" && HubAddress.origin(machine) != machine) return null
            AppLink("#/room" + uri.rawPath, machine)
        }
        else -> null
    }
}.getOrNull()

internal class ChatNote(
    val tag: String, val title: String, val body: String, val url: String, val room: String?,
    val approval: String?, val canReply: Boolean, val from: String?, val needsDecision: Boolean,
) {
    // Only the originating hub can tell us that a pending request has expired.
    val directRequest get() = needsDecision && from == null
}

internal fun noteFrom(event: JSONObject): ChatNote? {
    val note = if (event.text("t") == "note") event.optJSONObject("note") ?: return null else event
    val tag = note.text("tag").takeIf { it.length in 1..240 } ?: return null
    val title = note.text("title").takeIf { it.isNotBlank() } ?: return null
    val url = note.text("url").removePrefix("./")
    val room = note.text("room").takeIf { roomId.matches(it) && (url == "#/room/$it" || url == "#/room/$it/home") }
    val source = note.optJSONObject("from") ?: event.optJSONObject("from")
    val from = source?.text("url")?.takeIf { HubAddress.origin(it) == it }
    val relayed = note.has("from") || event.has("from")
    if (relayed && from == null) return null
    val body = note.text("body")
    val intact = body.isNotBlank() && body.length <= 150 && body.lines().size <= 3 &&
        "…" !in body && !body.trimEnd().endsWith("...") && '\u2028' !in body && '\u2029' !in body &&
        !body.any { Character.getType(it) == Character.FORMAT.toInt() || it.isISOControl() && it != '\n' }
    val request = note.optJSONObject("approval")
    // A truncated request has no approval object. It remains a pending
    // request for channel selection, silent replay and withdrawal.
    val pending = note.optBoolean("request") || note.has("approval") || note.optBoolean("question") ||
        note.has("questions") || tag.startsWith("ap_")
    // The hub labels questions separately. An unrecognized action is navigable only.
    val approval = request?.text("id")?.takeIf { id ->
        !relayed && intact && room != null && roomId.matches(id) && id == tag &&
            request.text("kind") in setOf("command", "file_change", "tool", "permission") &&
            !request.has("questions") && !note.has("questions") && !note.optBoolean("question")
    }
    return ChatNote(tag, title.take(180), note.text("body").take(1800), url.takeIf { route.matches(it) } ?: "#/rooms",
        room, approval, !relayed && room != null && !pending && note.optBoolean("reply") && tag == "done-$room",
        from, pending)
}
