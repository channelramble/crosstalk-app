import Foundation

/// What a set of chats is doing, from the hub's own state: for an activity on screen while the page can't say it.
public struct WorkSnapshot: Decodable, Sendable {
    struct Member: Decodable { let id, roomId, status, provider: String }
    struct Approval: Decodable { let roomId: String; let createdAt: Double? }
    struct Start: Decodable { let at: Double }
    let members: [Member]
    let approvals: [Approval]
    let replyStarts: [String: Start]?

    public struct Lead: Equatable, Sendable {
        public let room, agent: String
        public let waiting: Bool
        /// Seconds since 1970; 0 when it isn't known.
        public let since: Double
        public let more: Int
    }

    /// The same rule as the hub's (workActivity.ts): what waits first, the latest to ask; then what's longest at work.
    public func lead(of rooms: some Sequence<String>) -> Lead? {
        let found: [(room: String, agent: String, waiting: Bool, at: Double)] = rooms.compactMap { room in
            let own = members.filter { $0.roomId == room }
            guard let first = own.first else { return nil }
            let agent = own.count > 1 ? "group" : first.provider
            let asked = approvals.filter { $0.roomId == room }
            if !asked.isEmpty || own.contains(where: { $0.status == "approval" }) {
                return (room, agent, true, asked.compactMap(\.createdAt).max() ?? 0)
            }
            guard own.contains(where: { ["thinking", "working", "queued"].contains($0.status) }) else { return nil }
            return (room, agent, false, own.compactMap { replyStarts?[$0.id]?.at }.min() ?? 0)
        }
        let from = { (at: Double) in at > 0 ? at : .infinity }
        guard let first = found.min(by: { a, b in
            a.waiting != b.waiting ? a.waiting : a.waiting ? a.at > b.at : from(a.at) < from(b.at)
        }) else { return nil }
        return Lead(room: first.room, agent: first.agent, waiting: first.waiting, since: (first.at / 1000).rounded(.down), more: found.count - 1)
    }
}

#if os(iOS)
/// The Live Activity's side of the hub: what its chats do now, and the hub keeping it right while the app is closed.
extension Notifications {
    private static func machine(_ key: String) -> Session.Machine? {
        (try? Profile.app.storage.read())?.machines.first { $0.key == key }
    }

    /// Nil when it couldn't be read: never infer that a reply ended from a failed read.
    public static func work(machine key: String) async -> WorkSnapshot? {
        guard let target = machine(key), let data = try? await target.api("GET", "/api/state") else { return nil }
        return try? JSONDecoder().decode(WorkSnapshot.self, from: data)
    }

    /// Whether that computer can reach this phone through Apple.
    public static func pushes(machine key: String) async -> Bool {
        guard let target = machine(key) else { return false }
        return await ApplePush.available([target])
    }

    public static func follow(machine key: String, rooms: [String], token: Data) async {
        struct Following: Encodable { let token: String; let rooms: [String] }
        guard let target = machine(key),
              let body = try? JSONEncoder().encode(Following(token: token.map { String(format: "%02x", $0) }.joined(), rooms: rooms)) else { return }
        _ = try? await target.api("PUT", "/api/push/apple/activity", body: body)
    }

    public static func unfollow(machine key: String) async {
        guard let target = machine(key) else { return }
        _ = try? await target.api("DELETE", "/api/push/apple/activity")
    }
}
#endif
