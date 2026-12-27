import ActivityKit
import AppIntents
import Foundation

struct ChatPreview: Codable, Hashable, Identifiable, Sendable {
    let room, machine, title, status: String
    let waiting: Bool
    var id: String { machine + "/" + room }
    var link: URL? {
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
