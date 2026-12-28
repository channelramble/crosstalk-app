import ActivityKit
import AppIntents
import Foundation

struct ChatPreview: Codable, Hashable, Identifiable, Sendable {
    let room, machine, title, status: String
    let waiting: Bool
    /// Whose chat it is, for its picture ("claude"), and since when it works or waits.
    var agent: String?
    var since: Date?
    var id: String { machine + "/" + room }
    var link: URL? { Self.link(room: room, machine: machine) }
    static func link(room: String, machine: String) -> URL? {
        var parts = URLComponents()
        parts.scheme = "crosstalk"
        parts.host = "room"
        parts.path = "/" + room
        if !machine.isEmpty { parts.queryItems = [.init(name: "machine", value: machine)] }
        return parts.url
    }

    static var file: URL? { SharedInbox.group?.appending(component: "Widget.json") }
    static var saved: [ChatPreview] {
        guard let file, let data = try? Data(contentsOf: file),
              let rows = try? JSONDecoder().decode([ChatPreview].self, from: data) else { return [] }
        return rows
    }
}

/// The chats' names, kept on the phone for what comes without them: a push says which chat it's about, and no more.
enum ChatNames {
    static var file: URL? { SharedInbox.group?.appending(component: "Names.json") }
    static func title(room: String, machine: String) -> String? {
        guard let file, let data = try? Data(contentsOf: file),
              let names = try? JSONDecoder().decode([String: String].self, from: data) else { return nil }
        return names[machine + "/" + room]
    }
}

/// The one Live Activity: what the chats opened on this phone are doing on one computer.
struct WorkActivity: ActivityAttributes {
    /// The hub sends this too (hub/src/workActivity.ts), without `title`.
    struct ContentState: Codable, Hashable, Sendable {
        /// The chat it shows: one that waits for you, else the one longest at work.
        var room: String
        var agent: String
        var waiting: Bool
        /// Seconds since 1970; 0 when it isn't known.
        var since: Double
        /// The other chats that work or wait.
        var more: Int
        var title: String?
    }
    let machine: String
}

/// Until 1.0.1 every chat had an activity of its own. What's left of those is ended.
struct ReplyActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let status: String
        let waiting: Bool
    }
    let chat: ChatPreview
}

struct NewChatIntent: AppIntent {
    static let title: LocalizedStringResource = "New Crosstalk Chat"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult {
        try SharedInbox.Draft(newChat: true).finish()
        await MainActor.run { NotificationCenter.default.post(name: .incomingDraft, object: nil) }
        return .result()
    }
}

struct AskCrosstalk: AppIntent {
    static let title: LocalizedStringResource = "Ask Crosstalk"
    static let description = IntentDescription("Prepare a draft in Crosstalk for you to review and send.")
    static let openAppWhenRun = true
    @Parameter(title: "Message") var message: String
    func perform() async throws -> some IntentResult {
        try SharedInbox.Draft(text: message).finish()
        await MainActor.run { NotificationCenter.default.post(name: .incomingDraft, object: nil) }
        return .result()
    }
}

extension Notification.Name {
    static let incomingDraft = Notification.Name("CrosstalkIncomingDraft")
}
