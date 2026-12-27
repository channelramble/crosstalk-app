import Foundation

public enum ReplyState: Equatable, Sendable {
    case working, waiting, ended
}

struct ActivitySnapshot: Decodable {
    struct Member: Decodable { let roomId, status: String }
    struct Approval: Decodable { let roomId: String }
    let members: [Member]
    let approvals: [Approval]

    func status(of room: String) -> ReplyState {
        let statuses = members.filter { $0.roomId == room }.map(\.status)
        if approvals.contains(where: { $0.roomId == room }) || statuses.contains("approval") { return .waiting }
        if statuses.contains(where: { ["thinking", "working", "queued"].contains($0) }) { return .working }
        return .ended
    }
}

#if os(iOS)
extension Notifications {
    // Limit this check to a real, displayed Live Activity. Never infer completion from a failed read.
    public static func replyState(machine: String, room: String) async -> ReplyState? {
        guard safeIdentifier(room), let session = try? Profile.app.storage.read(),
              let target = session.machines.first(where: { $0.key == machine }),
              let data = try? await target.api("GET", "/api/state"),
              let snapshot = try? JSONDecoder().decode(ActivitySnapshot.self, from: data) else { return nil }
        return snapshot.status(of: room)
    }
}
#endif
