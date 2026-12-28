import SwiftUI
import WatchKit
import WidgetKit

/// Where the watch app can go from its list.
enum Place: Hashable {
    case chat(computer: String, room: String)
    case usage, settings
}

@MainActor @Observable final class Model {
    static let shared = Model()

    enum Joining: Equatable {
        case no, asking
        /// Signed out on this watch: it's signed in again when the person says so.
        case out
        /// The iPhone isn't near, or has no Crosstalk.
        case noPhone, noApp
        /// The iPhone isn't paired with a computer.
        case notPaired
        case failed(String)
    }
    enum Reach: Equatable { case looking, slow, fine(Courier.Way), trouble(String) }
    struct Unsent: Identifiable, Equatable { let id: String; let text: String; var failed: String? }

    private(set) var computers: [Computer] = Shelf.kept?.computers ?? []
    private(set) var lists: [String: ChatList] = Shelf.read("lists") ?? [:]
    private(set) var reach: [String: Reach] = [:]
    private(set) var joining = UserDefaults.standard.bool(forKey: "signed out") ? Joining.out : .no
    var path: [Place] = []
    /// What was said and hasn't arrived, by chat: it isn't lost when the chat is left.
    var unsent: [String: [Unsent]] = [:]

    private init() {}

    func start() {
        Phone.changed = { [weak self] in self?.phoneChanged() }
        Phone.shared.start()
        Task { await Courier.shared.use(phone: Phone.shared.pass) }
    }

    func computer(_ id: String) -> Computer? { computers.first { $0.id == id } }

    // MARK: Signing in

    private func phoneChanged() {
        guard joining != .out, joining != .asking else { return }
        // A sign-in is asked for once the iPhone is there, and again when it has other computers than it had.
        if Phone.shared.near { if computers.isEmpty || Phone.shared.machines != UserDefaults.standard.string(forKey: "machines") { Task { await join() } } }
        else if computers.isEmpty { joining = Phone.shared.hasApp ? .noPhone : .noApp }
    }

    /// The iPhone adds this watch to every computer it's signed in to. Asked again, it's the same watch.
    /// `again`: the person wants it, also after they signed out here.
    func join(again: Bool = false) async {
        guard joining != .asking, joining != .out || again else { return }
        guard Phone.shared.near else {
            if computers.isEmpty { joining = Phone.shared.hasApp ? .noPhone : .noApp }
            return
        }
        joining = .asking
        let machines = Phone.shared.machines
        do {
            var kept = try Shelf.kept ?? Kept(key: WatchKey().kept)
            let joined = try await Phone.shared.join(key: WatchKey(kept.key).publicKey, again: again)
            guard joining == .asking else { return }
            // One that couldn't be reached just now is kept as it was. One that signed this watch out isn't.
            let names = Set(joined.failed.filter { !$0.out }.map(\.name))
            kept.computers = joined.computers + kept.computers.filter { old in names.contains(old.name) && !joined.computers.contains { $0.url == old.url } }
            let gone = Set(computers.map(\.id)).subtracting(kept.computers.map(\.id))
            for id in gone { lists[id] = nil; reach[id] = nil }
            Shelf.kept = kept
            if computers != kept.computers { computers = kept.computers }
            UserDefaults.standard.set(joined.failed.isEmpty ? machines : nil, forKey: "machines")
            joining = !computers.isEmpty ? .no : joined.failed.isEmpty ? .notPaired
                : joined.failed.allSatisfy(\.out) ? .out : .failed(joined.failed.first { !$0.out }!.why)
            UserDefaults.standard.set(joining == .out, forKey: "signed out")
            if !computers.isEmpty { await Notices.shared.subscribe(computers) }
        } catch let trouble as Trouble {
            joining = switch trouble {
            case _ where !computers.isEmpty: .no
            case .said(_, code: "app"): .noApp
            case .said(let words, _): .failed(words)
            default: .noPhone
            }
        } catch { joining = computers.isEmpty ? .failed("The iPhone's answer wasn't readable. Update Crosstalk on it.") : .no }
    }

    func signOut() async {
        // First of all: a question that's still under way finds out it's a stranger now, and mustn't sign in again.
        joining = .out
        UserDefaults.standard.set(true, forKey: "signed out")
        for computer in computers { _ = try? await Courier.shared.ask(Asked(do: "bye"), computer, Done.self) }
        Notices.shared.forget(computers)
        Shelf.kept = nil
        Shelf.write("lists", nil as String?)
        computers = []
        lists = [:]
        reach = [:]
        path = []
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Asking

    /// One question to a computer. Its door's address is kept as it says it, so a switch flipped there reaches the watch.
    func ask<T: Decodable & Sendable>(_ what: Asked, _ id: String, _ type: T.Type = T.self) async throws -> Courier.Reply<T> {
        guard let computer = computer(id) else { throw Trouble.stranger }
        do {
            let reply = try await Courier.shared.ask(what, computer, type)
            if reach[id] != .fine(reply.way) { reach[id] = .fine(reply.way) }
            if reply.door != computer.door, let at = computers.firstIndex(where: { $0.id == id }) {
                computers[at].door = reply.door
                Shelf.kept?.computers = computers
            }
            return reply
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            // Signed out there: the iPhone, if it's near, signs it in again.
            if error as? Trouble == .stranger { Task { await join() } }
            throw error
        }
    }

    func words(_ error: Error, _ id: String) -> String {
        if case .said(let words, _)? = error as? Trouble { return words }
        let name = computer(id)?.name ?? "the computer"
        if computer(id)?.door != nil { return "Can't reach \(name)." }
        return Phone.shared.near ? "Your iPhone can't reach \(name)." : "Your iPhone isn't near."
    }

    /// Keeps one computer's chats up to date for as long as they're looked at.
    func follow(_ id: String) async {
        var rev: String?, pause = 1.0
        if reach[id] == nil || reach[id] == .slow { reach[id] = .looking }
        let clock = Task {
            try await Task.sleep(for: .seconds(3))
            if reach[id] == .looking { reach[id] = .slow }
        }
        defer { clock.cancel() }
        while !Task.isCancelled {
            do {
                let reply = try await ask(Asked(do: "chats", rev: rev, wait: rev == nil ? nil : 25), id, ChatList.self)
                rev = reply.rev
                pause = 1
                if let list = reply.value { take(list, id) }
            } catch is CancellationError { return } catch {
                reach[id] = .trouble(words(error, id))
                rev = nil
                try? await Task.sleep(for: .seconds(pause))
                pause = min(30, pause * 2)
            }
        }
    }

    private func take(_ list: ChatList, _ id: String) {
        let before = Glance(lists)
        lists[id] = list
        if let at = computers.firstIndex(where: { $0.id == id }), computers[at].name != list.name {
            computers[at].name = list.name
            Shelf.kept?.computers = computers
        }
        // Enough to open with, and what the complications show when they can't ask themselves.
        Shelf.write("lists", lists.mapValues { list in
            var short = list
            short.chats = Array(list.chats.prefix(12))
            return short
        })
        if Glance(lists) != before { WidgetCenter.shared.reloadAllTimelines() }
        if let notes = list.notes, notes.configured, !notes.subscribed { Task { await Notices.shared.subscribe(computers) } }
    }

    // MARK: Saying

    func say(_ text: String, in room: String, _ id: String, as name: String = UUID().uuidString) async {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        unsent[room, default: []].removeAll { $0.id == name }
        unsent[room, default: []].append(.init(id: name, text: text))
        do {
            _ = try await ask(Asked(do: "say", id: room, text: text, as: name), id, Done.self)
            WKInterfaceDevice.current().play(.success)
            unsent[room]?.removeAll { $0.id == name }
        } catch {
            guard let at = unsent[room]?.firstIndex(where: { $0.id == name }) else { return }
            unsent[room]?[at].failed = words(error, id)
            WKInterfaceDevice.current().play(.failure)
        }
    }

    func open(_ room: String, _ id: String) { path = [.chat(computer: id, room: room)] }
}
