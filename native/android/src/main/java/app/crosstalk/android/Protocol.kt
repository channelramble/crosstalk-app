package app.crosstalk.android

import java.net.URI
import org.json.JSONArray
import org.json.JSONObject

internal data class Item(
    val act: String, val label: String, val icon: String = "", val path: String = "",
    val main: Boolean = false, val danger: Boolean = false, val selected: Boolean = false,
    val disabled: Boolean = false, val count: Int = 0, val hint: String = "",
    val items: List<Item> = emptyList(), val key: String = "",
)

/** An agent's picture as the page draws it: its mark's colour, the tile's behind it and the line's round it. */
internal data class Tile(val ink: String, val fill: String, val edge: String)
internal data class Mark(val name: String, val label: String, val color: String, val path: String, val box: String,
    val tile: Tile? = null)
internal data class IconBox(val x: Float, val y: Float, val width: Float, val height: Float) {
    companion object {
        fun read(raw: String): IconBox? {
            val parts = raw.ifBlank { "0 0 24 24" }.trim().split(Regex("""\s+"""))
            if (parts.size != 4) return null
            val (x, y, width, height) = parts.map { it.toFloatOrNull()?.takeIf { n -> n in -10000f..10000f } ?: return null }
            return IconBox(x, y, width, height).takeIf { width >= 1f && height >= 1f }
        }
    }
}
internal data class Search(val act: String, val label: String, val value: String) {
    fun display(typed: String, focused: Boolean) = if (focused) typed else value
}
internal data class Chat(
    val id: String, val title: String, val line: String, val time: String, val act: String,
    val marks: List<Mark>, val status: String, val statusText: String,
    val selected: Boolean, val pinned: Boolean, val unread: Boolean, val count: Int,
    val menu: List<Item>, val start: List<Item>, val end: List<Item>,
    val room: String, val machine: String,
)
internal data class Section(
    val id: String, val title: String, val act: String, val folded: Boolean, val rows: List<Chat>,
    /** The chats in it, folded or not. */
    val count: Int = rows.size,
)
internal data class Chats(
    val rev: Long, val search: Search, val new: List<Item>, val machines: List<Item>,
    val sections: List<Section>, val empty: String, val foot: List<Item>,
)
internal data class Chrome(
    val rev: Long, val id: String, val title: String, val subtitle: String, val mark: Mark?,
    val modal: Boolean, val titleAct: String?, val back: Item?, val leading: List<Item>,
    val trailing: List<Item>, val more: List<Item>, val search: Search?, val segments: List<Item>,
    val tabs: List<Item>, val commands: List<Item>,
) {
    // Do not guess when the page assigns the same key twice. System, terminal and
    // text editing shortcuts are handled by Android or the focused control.
    fun commandFor(shortcut: String): Item? {
        if (id == "terminal" || modal || shortcut.isBlank()) return null
        return commands.singleOrNull { it.key.equals(shortcut, true) && !it.disabled }
    }
    // A modern sheet has its own title and buttons in the page. Old pages
    // still send a separate "dialog" bar that must remain interactive.
    val sheet get() = modal && id != "dialog"
    fun behindSheet(previous: Chrome?): Chrome {
        if (!sheet) return this
        val nav = previous?.takeIf { !it.modal && it.id == id }?.back
            ?: if (id == "room") Item("", "Back", "back") else null
        return copy(modal = false, back = nav?.copy(disabled = true), titleAct = null,
            commands = emptyList(), tabs = emptyList())
    }
    val inbox get() = !modal && id in setOf("home", "chats", "rooms", "list")
    val root get() = inbox || !modal && back == null && id in setOf("settings", "screen", "bookmarks", "terminal")
    // The page owns the navigation action so that leaving a room stops marking it read.
    fun backAction(list: Chats?): Item? = back ?: if (modal || inbox) null
        else (tabs + list?.foot.orEmpty()).firstOrNull { it.act == "view.rooms" }
}

internal object Recovery {
    const val initialWait = 8_000L
    const val noticeWait = 2_000L
    fun nextDelay(prior: Long) = (prior * 2).coerceAtMost(60_000L)
}

internal data class Viewport(
    val width: Int = 0, val top: Int = 0, val bottom: Int = 0, val left: Int = 0, val right: Int = 0,
    val height: Int = 0, // Local measurement only. State on the wire stays compatible with protocol 1.
) {
    fun state(active: Boolean) = JSONObject().put("t", "state").put("active", active).put("width", width)
        .put("insets", JSONObject().put("top", top).put("bottom", bottom).put("left", left).put("right", right))
}
internal data class Prompt(
    val id: String, val title: String, val body: String, val actions: List<Item>,
    val field: String?, val initial: String, val menu: Boolean,
)

internal fun JSONObject.text(key: String) = (opt(key) as? String).orEmpty()
internal fun JSONObject.array(key: String): List<JSONObject> {
    val a = optJSONArray(key) ?: return emptyList()
    return List(a.length()) { a.optJSONObject(it) }.filterNotNull()
}

private fun JSONObject.mark(outlines: JSONObject? = null): Mark {
    val outline = outlines?.optJSONObject(text("name"))?.takeIf { text("path").isBlank() }
    return Mark(text("name"), text("label"), text("color"), outline?.text("path") ?: text("path"),
        outline?.text("box") ?: text("box"), optJSONObject("tile")?.let { Tile(it.text("ink"), it.text("fill"), it.text("edge")) })
}
private fun JSONObject.search() = Search(getString("act"), text("label"), text("value"))
private fun JSONObject.item(depth: Int = 0): Item {
    val icon = optJSONObject("icon")
    return Item(
        getString("act"), getString("label"), icon?.text("name").orEmpty(), icon?.text("path").orEmpty(),
        text("role") == "main", text("role") == "danger", optBoolean("on"), optBoolean("off"),
        optInt("count", 0), text("hint"), if (depth < 9) items("items", depth + 1) else emptyList(), text("key"),
    )
}
private fun JSONObject.items(key: String, depth: Int = 0): List<Item> =
    array(key).mapNotNull { if (it.text("act").isEmpty() || it.text("label").isEmpty()) null else it.item(depth) }

private fun JSONObject.chat(outlines: JSONObject?): Chat {
    val swipe = optJSONObject("swipe")
    return Chat(
        getString("id"), getString("title"), text("line"), text("time"), getString("act"),
        optJSONObject("mark")?.let { listOf(it.mark(outlines)) } ?: array("marks").map { it.mark(outlines) },
        text("state"), text("stateWords"), optBoolean("selected"), optBoolean("pinned"),
        optBoolean("unread"), optInt("count", 0), items("menu"),
        swipe?.items("start").orEmpty(), swipe?.items("end").orEmpty(),
        text("room"), text("machine"),
    )
}

internal fun JSONObject.chats(): Chats = Chats(
    getLong("rev"), getJSONObject("search").search(), items("new"), items("machines"),
    array("sections").map { section ->
        Section(
            section.getString("id"), section.text("title"), section.text("act"),
            section.optBoolean("folded"), section.array("rows").map { it.chat(optJSONObject("outlines")) },
            section.optInt("count", section.array("rows").size),
        )
    }, text("empty"), items("foot"),
)

internal fun JSONObject.chrome(): Chrome {
    val screen = getJSONObject("screen")
    return Chrome(
        getLong("rev"), screen.getString("id"), screen.getString("title"), screen.text("subtitle"),
        screen.optJSONObject("mark")?.mark(), screen.optBoolean("modal"), screen.text("titleAct").ifEmpty { null },
        optJSONObject("back")?.item(), items("leading"), items("trailing"), items("more"),
        optJSONObject("search")?.search(), items("segments"), items("tabs"),
        array("commands").flatMap { it.items("items") },
    )
}

internal fun JSONObject.prompt(): Prompt {
    val menu = text("t") == "menu"
    val field = optJSONObject("field")
    return Prompt(
        getString("id"), text("title"), text("body"),
        if (menu) items("items") else array("buttons").map {
            Item(it.getString("id"), it.getString("label"), main = it.text("role") == "main", danger = it.text("role") == "danger")
        }, field?.text("label"), field?.text("value").orEmpty(), menu,
    )
}

internal fun readMessage(value: String): JSONObject? {
    if (value.length !in 2..4_194_304) return null
    return runCatching { JSONObject(value).takeIf { it.text("t").isNotEmpty() } }.getOrNull()
}

// Offer only formats the built-in bitmap preview can show on every supported
// Android version. Opening another app remains a separate, explicit action.
internal val previewExtensions = listOf("jpg", "jpeg", "png", "webp", "gif", "bmp")

internal fun androidSettings(allowed: Boolean, push: Boolean, connection: Boolean, shortcuts: Boolean): JSONObject {
    val alerts = when {
        !allowed -> "Android notifications are off."
        push && connection -> "Chat alerts and background connection are on."
        connection -> "Background connection is on."
        push -> "Chat alerts are on."
        else -> "Chat alerts are off."
    }
    val hint = alerts + if (shortcuts) " Chat shortcuts are on." else " Chat shortcuts are off."
    val row = JSONObject().put("act", "android.preferences").put("about", "notifications")
        .put("label", "Android notifications and shortcuts").put("hint", hint)
    return JSONObject().put("t", "settings").put("items", JSONArray().put(row))
}

internal data class Connection(val machine: String, val name: String, val active: Boolean, val state: String, val room: String?)
internal fun JSONObject.connection(): Connection? {
    if (text("t") != "connection" || opt("machine") !is String || opt("name") !is String ||
        text("state") !in setOf("open", "connecting", "closed")) return null
    val active = opt("active") as? Boolean ?: return null
    val room = if (has("room")) text("room").takeIf { roomId.matches(it) } ?: return null else null
    return Connection(text("machine"), text("name"), active, text("state"), if (active) room else null)
}

internal fun action(act: String, value: String? = null): JSONObject =
    JSONObject().put("t", "act").put("act", act).apply { value?.let { put("value", it) } }

internal fun reply(id: String, value: Any?): JSONObject =
    JSONObject().put("t", "reply").put("id", id).put("value", value ?: JSONObject.NULL)

/** Only the normalized scheme, host and nondefault port are ever used for pairing or injection. */
internal object HubAddress {
    fun origin(input: String): String? = runCatching {
        val uri = URI(input)
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme !in setOf("http", "https") || uri.rawUserInfo != null) return null
        val host = uri.host?.lowercase() ?: return null
        if (host.isBlank() || '%' in host || uri.port == 0 || uri.port > 65535) return null
        if (scheme == "http" && !local(host)) return null
        val port = uri.port.takeUnless { it == -1 || (scheme == "https" && it == 443) || (scheme == "http" && it == 80) }
        "$scheme://$host" + (port?.let { ":$it" } ?: "")
    }.getOrNull()

    // Plain HTTP policy and Android's runtime LAN permission are different.
    // MagicDNS, VPN address space and loopback need no nearby-device grant.
    fun needsLan(home: String, resolve: (String) -> List<String>): Boolean {
        fun localIP(raw: String): Boolean {
            val host = raw.lowercase().removeSurrounding("[", "]")
            if (':' in host) return !host.startsWith("fd7a:115c:a1e0:") &&
                Regex("""^(fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):""").containsMatchIn(host)
            return !host.startsWith("127.") && !host.startsWith("100.") &&
                host.all { it.isDigit() || it == '.' } && local(host)
        }
        val host = URI(home).host.lowercase()
        if (host.endsWith(".ts.net") || host == "localhost") return false
        if (host.startsWith("[") || host.all { it.isDigit() || it == '.' }) return localIP(host)
        if (host.endsWith(".local")) return true
        val addresses = resolve(host)
        return addresses.any(::localIP) || (addresses.isEmpty() && '.' in host && local(host))
    }

    private fun local(host: String): Boolean {
        if (host.startsWith("[")) return host == "[::1]" || Regex("""^\[(fe80|f[cd][0-9a-f]{2}):""").containsMatchIn(host)
        if (listOf(".local", ".lan", ".home", ".internal", ".home.arpa").any(host::endsWith)) return true
        if ('.' !in host) return !Regex("""(?:\d+|0x[0-9a-f]+)""").matches(host)
        val ip = host.split('.').map { octet ->
            if ((octet.length > 1 && octet[0] == '0') || octet.toIntOrNull() !in 0..255) return false
            octet.toInt()
        }
        if (ip.size != 4) return false
        val (a, b) = ip
        return a == 127 || a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) ||
            (a == 169 && b == 254) || (a == 100 && b in 64..127)
    }

    // A user-uploaded document can be served by this same origin. Only the app root
    // may see the bridge. The page changes screens using URL fragments.
    fun application(page: String, home: String): Boolean {
        if (origin(page) != home) return false
        val uri = URI(page)
        return (uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") && uri.rawQuery == null
    }

    fun linksToPaired(source: String, page: String?, mainFrame: Boolean, home: String): Boolean =
        mainFrame && page != null && origin(source) == home && application(page, home)

    fun external(url: String): Boolean = runCatching {
        val uri = URI(url)
        when (uri.scheme?.lowercase()) {
            "https", "http" -> uri.host != null && uri.rawUserInfo == null
            "mailto", "tel" -> uri.isOpaque && uri.rawSchemeSpecificPart.isNotEmpty()
            else -> false
        }
    }.getOrDefault(false)

    fun parse(address: String, code: String): Pair<String, String>? {
        val raw = address.trim()
        val full = when {
            "://" in raw -> raw
            origin("http://$raw") != null -> "http://$raw"
            else -> "https://$raw"
        }
        val home = origin(full) ?: return null
        val uri = URI(full)
        if (!uri.rawPath.isNullOrEmpty() && uri.rawPath != "/" || uri.rawQuery != null) return null
        if (uri.rawFragment != null && !uri.rawFragment.startsWith("/") && !uri.rawFragment.matches(Regex("pair=[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}"))) return null
        val entered = code.ifBlank { uri.rawFragment?.takeIf { it.startsWith("pair=") }?.drop(5).orEmpty() }
        val key = entered.trim().replace("-", "").uppercase()
        if (!Regex("[A-Z0-9]{8}").matches(key)) return null
        return home to key.chunked(4).joinToString("-")
    }
}

/** Do not auto-generate a toString containing any tokens. */
internal class Session private constructor(val home: String, val json: JSONObject) {
    val machines = json.array("machines").map { Machine(it.text("url"), it.text("key"), it.text("name"), it.text("token")) }
    fun byId(id: String?) = machines.firstOrNull { it.id == id }
    fun byKey(key: String?) = machines.firstOrNull { it.key == key }

    /** A temporarily opened computer may only see its own token. */
    fun isolated(origin: String): Session? {
        val row = json.array("machines").singleOrNull { it.text("url") == origin } ?: return null
        return paired(origin, row.text("token"), row.text("name"))
    }

    fun without(origin: String): Session? {
        if (origin == home) return null
        return restore(JSONObject().put("t", "session")
            .put("machines", JSONArray(json.array("machines").filterNot { it.text("url") == origin })), home)
    }

    /** A pairing made in the recovery form replaces the home, even if it moved. */
    fun repaired(other: Session): Session {
        val fresh = other.json.array("machines").single()
        val retained = json.array("machines").filterNot { it.optBoolean("home") || it.text("url") == other.home }
        return checkNotNull(restore(JSONObject().put("t", "session")
            .put("machines", JSONArray(listOf(fresh) + retained)), other.home))
    }

    fun adding(other: Session): Session? {
        if (home == other.home) return null
        val extra = JSONObject(other.json.array("machines").single().toString()).put("home", false).put("key", other.home)
        val list = JSONArray(json.array("machines").filterNot { it.text("url") == other.home }).put(extra)
        return restore(JSONObject().put("t", "session").put("machines", list), home)
    }
    companion object {
        fun paired(home: String, token: String, name: String = "Android"): Session {
            check(token.isNotBlank() && HubAddress.origin(home) == home)
            val here = JSONObject().put("key", "").put("url", home).put("name", name)
                .put("home", true).put("token", token)
            return Session(home, JSONObject().put("t", "session").put("machines", JSONArray().put(here)))
        }

        fun restore(message: JSONObject, expected: String? = null): Session? {
            if (message.text("t") != "session") return null
            val list = message.array("machines")
            if (list.isEmpty() || list.size != message.optJSONArray("machines")?.length()) return null
            if (list.any { it.text("token").isBlank() || HubAddress.origin(it.text("url")) != it.text("url") }) return null
            if (list.any { it.opt("home") !is Boolean || it.opt("key") !is String || it.opt("name") !is String ||
                it.text("key") != (if (it.getBoolean("home")) "" else it.text("url")) }) return null
            if (list.map { it.text("url") }.distinct().size != list.size) return null
            val origin = list.singleOrNull { it.optBoolean("home") }?.text("url") ?: return null
            if (expected != null && expected != origin) return null
            return Session(origin, message)
        }
    }
}
