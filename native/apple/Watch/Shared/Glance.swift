import Foundation

/// All computers' chats in one look: how many wait for you, how many work, and the one to say first.
struct Glance: Equatable, Sendable {
    var needs = 0, working = 0
    var first: ChatRow?
    var computer: String?

    init(_ lists: [String: ChatList]) {
        let rows = lists.flatMap { id, list in list.chats.map { (id, $0) } }
        needs = rows.filter { $0.1.state == .needs }.count
        working = rows.filter { [.busy, .helpers].contains($0.1.state) }.count
        let order: [ChatRow.State] = [.needs, .error, .busy, .helpers]
        let top = rows.min { a, b in
            func rank(_ row: ChatRow) -> (Int, Double) { (row.state.flatMap(order.firstIndex) ?? (row.unread ? 4 : 5), -(row.asked ?? row.at)) }
            return rank(a.1) < rank(b.1)
        }
        first = top?.1
        computer = top?.0
    }

    var words: String {
        let parts = [needs == 0 ? nil : needs == 1 ? "1 needs you" : "\(needs) need you", working == 0 ? nil : "\(working) working"]
        return parts.compactMap(\.self).joined(separator: " · ")
    }

    /// In the gallery of watch faces, before there's anything to show.
    static let example = Glance(["": ChatList(name: "", chats: [
        ChatRow(id: "", title: "Garden plan", agents: ["claude"], who: nil, folder: nil, state: .needs, asks: 1, questions: nil, helpers: nil,
                asked: nil, since: nil, back: nil, at: Date.now.timeIntervalSince1970 * 1000, unread: false, pin: nil),
    ], start: [], usage: [], notes: nil)])
}
