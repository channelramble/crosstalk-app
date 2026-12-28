import Foundation

public struct Icon: Decodable, Sendable {
    public let name: String
    public let path: String?
}

public struct Mark: Decodable, Sendable {
    /// The colours the page draws this agent's picture in, in the look that's on.
    public struct Tile: Decodable, Sendable { public let ink, fill, edge: String }
    public let name: String
    public let label: String
    public let color, path, box: String?
    public var tile: Tile?
}

public struct Item: Decodable, Identifiable, Sendable {
    public var id: String { act + "\u{0}" + label }
    public let act, label: String
    public let icon: Icon?
    public let key, role, hint: String?
    public let on, off: Bool?
    public let count: Int?
    public let items: [Item]?

    public var symbolName: String {
        switch icon?.name {
        case "plus", "add": "plus"
        case "new", "edit", "compose": "square.and.pencil"
        case "sliders": "slider.horizontal.3"
        case "settings": "gearshape"
        case "search": "magnifyingglass"
        case "pin": "pin"
        case "unpin": "pin.slash"
        case "archive": "archivebox"
        case "trash", "delete": "trash"
        case "bookmark", "bookmarks": "bookmark"
        case "share": "square.and.arrow.up"
        case "download": "square.and.arrow.down"
        case "open": "eye"
        case "group": "person.2"
        case "back": "chevron.backward"
        case "close": "xmark"
        case "computer", "machine": "desktopcomputer"
        case "devices": "ipad.and.iphone"
        case "sidebar", "list": "sidebar.left"
        case "copy": "doc.on.doc"
        case "home": "house"
        case "chat", "chats": "bubble.left.and.bubble.right"
        case "terminal": "terminal"
        case "screen": "display"
        case "info": "info.circle"
        case "refresh": "arrow.clockwise"
        case "check": "checkmark"
        case "bell": "bell"
        case "folder": "folder"
        case "more": "ellipsis"
        default: "circle.dashed"
        }
    }
}

public struct Screen: Decodable, Sendable {
    public let id, title: String
    public let subtitle, state, titleAct: String?
    public let mark: Mark?
    public let modal: Bool
}

public struct Search: Decodable, Sendable {
    public let act, label, value: String
}

public struct CommandGroup: Decodable, Identifiable, Sendable {
    public let id, label: String
    public let items: [Item]
}

public struct Chrome: Decodable, Sendable {
    public let rev: Int
    public let screen: Screen
    public let back: Item?
    public let leading, trailing, more, segments, tabs: [Item]
    public let search: Search?
    public let commands: [CommandGroup]
}

public struct Swipe: Decodable, Sendable {
    public let start, end: [Item]
}

public struct Row: Decodable, Identifiable, Sendable {
    public let id, title, line, time, state, stateWords, act: String
    public let room, machine: String?
    public fileprivate(set) var mark: Mark?
    public fileprivate(set) var marks: [Mark]?
    /// Since when its reply runs, or since its newest request came (ms).
    public let since: Double?
    public let unread, pinned, selected: Bool
    public let count: Int
    public let menu: [Item]
    #if !os(macOS)
    // The desktop list uses context menus. Avoid decoding the same actions a second time for every row.
    public let swipe: Swipe
    #endif
}

public struct ChatSection: Decodable, Identifiable, Sendable {
    public let id, title: String
    /// The chats in it, folded or not.
    public let count: Int?
    public let folded: Bool
    public let act: String?
    public fileprivate(set) var rows: [Row]
}

/// An agent to work with, above the chats: what it's doing and how much of its plan is used.
public struct AgentCard: Decodable, Identifiable, Sendable {
    public struct Limit: Decodable, Sendable {
        public let label, level, line: String
        public let percent: Int
    }
    public var id: String { act }
    public let act, title, line: String
    public fileprivate(set) var mark: Mark
    public let note, busy: String?
    public let limits: [Limit]
}

public struct ChatList: Decodable, Sendable {
    public fileprivate(set) var agents: [AgentCard]?
    public let rev: Int
    public let search: Search?
    public let new, machines, foot: [Item]
    public fileprivate(set) var sections: [ChatSection]
    fileprivate struct Outline: Decodable, Sendable { let path, box: String }
    fileprivate let outlines: [String: Outline]?
    public let empty: String
}

public struct Look: Codable, Sendable {
    public let mode, scheme: String
    public let colors: [String: String]

    /// The theme from last time: the app opens in it, and doesn't flash in the system's colours until the page is there.
    static var last: Look? {
        get { UserDefaults.standard.data(forKey: "look").flatMap { try? JSONDecoder().decode(Look.self, from: $0) } }
        set {
            if let newValue, newValue.mode == "theme" { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: "look") }
            else { UserDefaults.standard.removeObject(forKey: "look") }
        }
    }
}

public struct MenuRequest: Decodable, Sendable {
    public struct Rect: Decodable, Sendable { public let x, y, w, h: Double }
    public let id: String
    public let at: Rect
    public let items: [Item]
}

public struct AlertRequest: Decodable, Identifiable, Sendable {
    public struct Button: Decodable, Identifiable, Sendable {
        public let id, label: String
        public let role: String?
    }
    public struct Field: Decodable, Sendable {
        public let label, placeholder, value: String?
    }
    public let id, title, body: String
    public let buttons: [Button]
    public let field: Field?
}

struct Session: Codable, Equatable, Sendable {
    struct Machine: Codable, Equatable, Sendable {
        var key, name, url, token: String
        var home: Bool
    }
    var machines: [Machine]
    var ended: String?
    var home: Machine? { machines.first(where: \.home) }
}

struct Connection: Decodable, Sendable {
    enum State: String, Decodable { case open, closed, connecting }
    let machine, name: String
    let state: State
    let active: Bool
    let room: String?
}

/// A page-owned theme sends no list. Once the document has reported a room,
/// its next active event without a room means the person left the conversation.
struct ActiveConnection {
    private(set) var current: Connection?
    private var reportsRoom = false

    mutating func update(_ event: Connection) {
        guard event.active else { return }
        current = event
        if event.room != nil { reportsRoom = true }
    }

    func selectedRoom(row: String?, machine: String?, fragment: String?) -> String? {
        if reportsRoom {
            guard let room = current?.room, safeIdentifier(room) else { return nil }
            return room
        }
        // Older pages only report connection state. Never combine a stale
        // selection from another computer with the active computer's key.
        if let row, safeIdentifier(row), current == nil || machine == current?.machine { return row }
        guard let fragment, fragment.hasPrefix("/room/") else { return nil }
        let raw = String(fragment.dropFirst(6))
        let room = raw.hasSuffix("/home") ? String(raw.dropLast(5)) : raw
        return safeIdentifier(room) ? room : nil
    }
}

enum PageMessage: Decodable {
    case ready, chrome(Chrome), list(ChatList), look(Look)
    case menu(MenuRequest), alert(AlertRequest), session(Session)
    case open(String), haptic(String), badge(Int), seen(String, String?)
    case file(ResourceAction, FileRequest), connection(Connection)
    /// A release with a newer app: the person wants it now, or the page noticed it.
    case update(AppUpdate, now: Bool)
    case composed(String, Bool)
    case setting(String, Bool?)
    case window(String)
    case unknown

    static func decode(_ json: String) throws -> Self {
        guard json.utf8.count <= 8_388_608 else { return .unknown }
        return try JSONDecoder().decode(Self.self, from: Data(json.utf8))
    }

    init(from decoder: Decoder) throws {
        self = try Self.read(from: decoder)
    }

    // Read the envelope and its payload from one parsed document. A list can contain hundreds of chats.
    private static func read(from decoder: Decoder) throws -> Self {
        struct Header: Decodable { let t: String }
        func parse<T: Decodable>(_ type: T.Type) throws -> T { try type.init(from: decoder) }
        let type = try parse(Header.self).t
        switch type {
        case "composed":
            struct Receipt: Decodable { let id: String; let ok: Bool }
            let receipt = try parse(Receipt.self)
            return .composed(receipt.id, receipt.ok)
        case "ready":
            struct Ready: Decodable { let web: String }
            _ = try parse(Ready.self)
            return .ready
        case "chrome": return .chrome(try parse(Chrome.self))
        case "list":
            var list = try parse(ChatList.self)
            if let outlines = list.outlines {
                func whole(_ mark: Mark) -> Mark {
                    guard mark.path == nil, let shared = outlines[mark.name] else { return mark }
                    return Mark(name: mark.name, label: mark.label, color: mark.color, path: shared.path, box: shared.box, tile: mark.tile)
                }
                for i in list.sections.indices {
                    for j in list.sections[i].rows.indices {
                        list.sections[i].rows[j].mark = list.sections[i].rows[j].mark.map(whole)
                        list.sections[i].rows[j].marks = list.sections[i].rows[j].marks?.map(whole)
                    }
                }
                for i in (list.agents ?? []).indices { list.agents![i].mark = whole(list.agents![i].mark) }
            }
            return .list(list)
        case "look":
            // A system appearance update (in the other direction) has no "mode".
            struct Mode: Decodable { let mode: String? }
            guard let mode = try parse(Mode.self).mode, ["platform", "theme", "web"].contains(mode) else { return .unknown }
            return .look(try parse(Look.self))
        case "menu": return .menu(try parse(MenuRequest.self))
        case "alert": return .alert(try parse(AlertRequest.self))
        case "session": return .session(try parse(Session.self))
        case "open":
            struct Open: Decodable { let url: String }
            return .open(try parse(Open.self).url)
        case "haptic":
            struct Haptic: Decodable { let kind: String }
            return .haptic(try parse(Haptic.self).kind)
        case "badge":
            struct Badge: Decodable { let count: Int }
            return .badge(try parse(Badge.self).count)
        case "seen":
            struct Seen: Decodable { let tag: String; let machine: String? }
            let note = try parse(Seen.self)
            return .seen(note.tag, note.machine)
        case "setting":
            struct Action: Decodable { let act: String }
            let act = try parse(Action.self).act
            if act == "native.update" || act == "native.update.found" {
                struct Update: Decodable { let value: String }
                guard let update = AppUpdate(try parse(Update.self).value) else { return .unknown }
                return .update(update, now: act == "native.update")
            }
            struct Setting: Decodable { let act: String; let value: Bool? }
            let setting = try parse(Setting.self)
            return .setting(setting.act, setting.value)
        case "connection": return .connection(try parse(Connection.self))
        case "share", "save", "preview":
            guard let action = ResourceAction(rawValue: type) else { return .unknown }
            return .file(action, try parse(FileRequest.self))
        case "window":
            struct Resource: Decodable { let url: String }
            return .window(try parse(Resource.self).url)
        default: return .unknown
        }
    }
}
