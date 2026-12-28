import Foundation

// What the computer says to this watch (hub/src/watch.ts). A newer one may add to it; what's missing is left out.

struct Asked: Encodable, Sendable {
    let `do`: String
    var id, text, `as`, agent, decision: String?
    var answers: [String: [String]]?
    var at, before: Int64?
    var rev: String?
    var wait: Double?
    var token: String?
    var keys: [String: String]?
}

/// Milliseconds, as the computer counts them.
typealias Stamp = Double
extension Stamp {
    var date: Date { Date(timeIntervalSince1970: self / 1000) }
}

struct ChatRow: Codable, Hashable, Sendable, Identifiable {
    enum State: String, Codable, Sendable { case needs, busy, waiting, error, helpers }
    let id: String
    var title: String
    let agents: [String]
    let who, folder: String?
    let state: State?
    let asks, questions, helpers: Int?
    let asked, since, back: Stamp?
    let at: Stamp
    let unread: Bool
    let pin: Double?

    enum CodingKeys: String, CodingKey { case id, title, agents, who, folder = "where", state, asks, questions, helpers, asked, since, back, at, unread, pin }
}
extension ChatRow {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        agents = try c.decode([String].self, forKey: .agents)
        who = try? c.decode(String.self, forKey: .who)
        folder = try? c.decode(String.self, forKey: .folder)
        state = try? c.decode(State.self, forKey: .state)
        asks = try? c.decode(Int.self, forKey: .asks)
        questions = try? c.decode(Int.self, forKey: .questions)
        helpers = try? c.decode(Int.self, forKey: .helpers)
        asked = try? c.decode(Stamp.self, forKey: .asked)
        since = try? c.decode(Stamp.self, forKey: .since)
        back = try? c.decode(Stamp.self, forKey: .back)
        at = try c.decode(Stamp.self, forKey: .at)
        unread = (try? c.decode(Bool.self, forKey: .unread)) ?? false
        pin = try? c.decode(Double.self, forKey: .pin)
    }
}

/// A plan's limits: how much of each is used, and when it starts over.
struct Usage: Codable, Hashable, Sendable {
    struct Limit: Codable, Hashable, Sendable { let label: String; let percent: Int; let back: Stamp? }
    let agent: String
    let plan: String?
    let limits: [Limit]
}

struct ChatList: Codable, Sendable {
    struct Notes: Codable, Sendable { let configured, subscribed: Bool }
    var name: String
    var chats: [ChatRow]
    var start: [String]
    var usage: [Usage]
    var notes: Notes?
}

struct Request: Codable, Hashable, Sendable, Identifiable {
    struct Question: Codable, Hashable, Sendable, Identifiable {
        struct Option: Codable, Hashable, Sendable { let label, about: String }
        let id, header, question: String
        let options: [Option]
        let several, other: Bool
        let first: String?
    }
    let id, kind, who, title, detail: String
    let at: Stamp
    let elsewhere: Bool?
    let always: String?
    let questions: [Question]?
}

struct ChatPage: Codable, Sendable {
    struct Head: Codable, Sendable {
        let id, title: String
        let agents: [String]
        let status: String
        let since, back: Stamp?
        let at: Stamp
        let reply: Stamp?
        let unread: Bool?
        var working: Bool { ["thinking", "working", "queued", "approval"].contains(status) }
    }
    struct Said: Codable, Hashable, Sendable, Identifiable {
        let id: String
        let seq: Int64
        let at: Stamp
        let from: String
        let agent, name: String?
        let text: String
        let cut: Bool?
        let status: String?
    }
    var chat: Head
    var messages: [Said]
    let before: Int64?
    var doing: String?
    var requests: [Request]
}

struct Done: Decodable, Sendable { let id, said, status: String?; let on: Bool? }
