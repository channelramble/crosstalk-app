import Foundation
import CryptoKit
import UserNotifications

/// Only routing fields go into a notification response. Text is never parsed as a decision.
struct Note: Codable, Sendable {
    struct Approval: Codable, Sendable { let id, kind: String }
    struct Source: Codable, Sendable { let url, name: String }
    let from: Source?
    let title, body, url, tag: String
    let room: String?
    let approval: Approval?
    let question: Bool?
    let reply: Bool?
    let request: Bool?

    var destination: String? {
        if let room, safeIdentifier(room) { return room }
        guard url.hasPrefix("./#/room/") else { return nil }
        let raw = String(url.dropFirst("./#/room/".count))
        let id = raw.hasSuffix("/home") ? String(raw.dropLast(5)) : raw
        return safeIdentifier(id) ? id : nil
    }
    var approvalID: String? {
        // Leave a margin for the system’s alert layout and keep truncated instructions inert.
        guard from == nil, !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              body.utf16.count <= 90, body.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).count <= 2,
              !body.contains("…"), !body.contains("..."),
              body.unicodeScalars.allSatisfy({ $0 == "\n" || !CharacterSet.controlCharacters.contains($0) }),
              question != true, let approval, let _ = destination, approval.id == tag, safeIdentifier(approval.id),
              ["command", "file_change", "tool", "permission"].contains(approval.kind) else { return nil }
        return approval.id
    }

    func route(machine: String, replay: Bool = false) -> NoteRoute {
        let pending = request == true || question == true || approval != nil ||
            (replay && from == nil && reply != true && destination != nil && !tag.hasPrefix("err-"))
        return NoteRoute(machine: from?.url ?? machine, tag: tag, room: destination, approval: approvalID,
                         reply: !pending && from == nil && destination != nil && reply == true,
                         relay: from == nil ? nil : machine, request: pending, sourceName: from?.name)
    }
}

func safeIdentifier(_ value: String) -> Bool {
    !value.isEmpty && value.utf8.count <= 256 && value.utf8.allSatisfy {
        (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
    }
}

struct NoteRoute: Codable, Sendable, Equatable {
    let machine, tag: String
    let room, approval: String?
    let reply: Bool
    let relay: String?
    var request: Bool? = nil
    var sourceName: String? = nil

    func expired(afterReplayFrom source: String, pending: Set<String>) -> Bool {
        machine == source && (request == true || approval != nil) && !pending.contains(tag)
    }

    func matchesRelayedWithdrawal(via connection: String, tag: String, source: String?) -> Bool {
        // The relay prefixes the tag when forwarding, then withdraws that exact
        // tag on its own connection. The withdrawal need not repeat the source.
        relay == connection && self.tag == tag && (source == nil || source == machine)
    }

    static func key(_ machine: String, _ tag: String) -> String {
        let raw = Data((machine + "\u{0}" + tag).utf8)
        return "ct." + Data(SHA256.hash(data: raw)).base64EncodedString()
    }

    var key: String { Self.key(machine, tag) }

    enum Delivery { case notify, replaceQuietly, acknowledge }

    var category: String {
        guard relay == nil, room.map(safeIdentifier) == true else { return "chat" }
        if let approval { return approval == tag && safeIdentifier(approval) ? "approval" : "chat" }
        return request != true && reply ? "reply" : "chat"
    }

    func delivery(of note: Note, shown: Bool, delivered: UNNotificationContent?, previous: NoteRoute?) -> Delivery {
        // A dismissed request stays dismissed. A still-visible one may have changed
        // since delivery, including cards written by an older version of the app.
        guard let delivered else { return shown ? .acknowledge : .notify }
        if relay != nil && previous?.relay != relay { return .acknowledge }
        if previous == self, delivered.categoryIdentifier == category,
           delivered.title == note.title, delivered.body == note.body { return .acknowledge }
        return .replaceQuietly
    }

    func apply(_ note: Note, to content: UNMutableNotificationContent, quietly: Bool = false) throws {
        content.title = note.title
        content.body = note.body
        content.threadIdentifier = Self.key(machine, room ?? tag)
        content.categoryIdentifier = category
        content.userInfo["route"] = try JSONEncoder().encode(self)
        content.userInfo["ctID"] = key
        content.sound = quietly ? nil : .default
    }
}

extension NoteRoute {
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        machine = try fields.decode(String.self, forKey: .machine)
        tag = try fields.decode(String.self, forKey: .tag)
        room = try fields.decodeIfPresent(String.self, forKey: .room)
        relay = try fields.decodeIfPresent(String.self, forKey: .relay)
        request = try fields.decodeIfPresent(Bool.self, forKey: .request)
        sourceName = try fields.decodeIfPresent(String.self, forKey: .sourceName)
        let decision = try fields.decodeIfPresent(String.self, forKey: .approval)
        let offered = try fields.decode(Bool.self, forKey: .reply)
        let direct = relay == nil && room.map(safeIdentifier) == true
        approval = direct && decision == tag && safeIdentifier(tag) ? decision : nil
        // Old versions could persist both a reply action and the open-only request marker.
        reply = direct && request != true && decision == nil && offered
    }
}

struct NoteEvent: Decodable, Sendable {
    let t: String
    let note: Note?
    let tag: String?
    let from: Note.Source?
}

#if !CT_NOTIFICATION_EXTENSION && !os(watchOS)
extension NoteRoute {
    enum Action: String { case approve, deny, reply }
    func permits(_ action: Action, current: NoteRoute?) -> Bool {
        if let current, current != self { return false }
        return category == (action == .reply ? "reply" : "approval")
    }

    func perform(_ action: Action, text: String? = nil, target: Session.Machine,
                 current: NoteRoute? = nil) async throws {
        guard permits(action, current: current), target.url == machine, let room else { throw URLError(.badURL) }
        switch action {
        case .approve, .deny:
            guard let approval else { throw URLError(.badURL) }
            let decision = try JSONEncoder().encode(["decision": action.rawValue])
            _ = try await target.api("POST", "/api/approvals/" + approval, body: decision, deadline: 10)
        case .reply:
            guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw URLError(.badURL)
            }
            let message = try JSONEncoder().encode(["text": text])
            _ = try await target.api("POST", "/api/rooms/" + room + "/messages", body: message, deadline: 10)
        }
    }
}

/// One handshake per socket. Only the pong for our first post-ready ping
/// completes a snapshot. A later heartbeat cannot expire any notifications.
struct NoteHandshake {
    enum Effect: Equatable { case ignore, ping, deliver, reconcile(Set<String>), reconnect }
    private enum Phase { case waiting, replaying, live, checking, stalled }
    private var phase = Phase.waiting
    private var pending = Set<String>()

    var connected: Bool { phase == .live || phase == .checking }
    var replaying: Bool { phase == .replaying }

    mutating func heartbeat() -> Bool {
        guard phase == .live else {
            // The hub never became ready, or the last ping went unanswered.
            phase = .stalled
            return false
        }
        phase = .checking
        return true
    }

    private mutating func malformed() -> Effect {
        // Ignoring a broken replay frame would turn a missing tag into a withdrawal.
        guard replaying else { return .ignore }
        phase = .stalled
        return .reconnect
    }

    mutating func receive(_ event: NoteEvent?) -> Effect {
        if phase == .stalled { return .reconnect }
        guard let event else { return malformed() }
        if phase == .waiting {
            guard event.t == "ready" else { return .ignore }
            phase = .replaying
            return .ping
        }
        switch event.t {
        case "pong" where replaying:
            phase = .live
            defer { pending.removeAll() }
            return .reconcile(pending)
        case "pong" where phase == .checking:
            phase = .live
            return .ignore
        case "note":
            guard let note = event.note, !note.tag.isEmpty else { return malformed() }
            if replaying && note.from == nil { pending.insert(note.tag) }
            return .deliver
        case "withdraw":
            guard let tag = event.tag, !tag.isEmpty else { return malformed() }
            if replaying && event.from == nil { pending.remove(tag) }
            return .deliver
        default: return .ignore
        }
    }
}

@MainActor final class NoteStream {
    let machine: Session.Machine
    private var worker: Task<Void, Never>?
    private var socket: URLSessionWebSocketTask?
    private var handshake = NoteHandshake()
    var connected: Bool { handshake.connected }
    var replaying: Bool { handshake.replaying }
    var onReplay: ((Set<String>) async -> Void)?
    var onRefusal: (() -> Void)?

    init(machine: Session.Machine) { self.machine = machine }

    func stop() {
        handshake = NoteHandshake()
        worker?.cancel()
        worker = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }

    func start(_ deliver: @escaping @MainActor (NoteEvent) async -> Bool) {
        stop()
        worker = Task { [weak self, machine] in
            var delay = 1
            while !Task.isCancelled {
                let client = URLSession(configuration: .ephemeral, delegate: Pairing.NoRedirect(), delegateQueue: nil)
                defer { client.invalidateAndCancel() }
                do {
                    var request = try machine.request("/api/notes/stream")
                    guard var components = request.url.flatMap({ URLComponents(url: $0, resolvingAgainstBaseURL: false) })
                    else { return }
                    components.scheme = components.scheme == "https" ? "wss" : "ws"
                    request.url = components.url
                    let socket = client.webSocketTask(with: request)
                    self?.handshake = NoteHandshake()
                    self?.socket = socket
                    socket.maximumMessageSize = 512 * 1024
                    socket.resume()
                    let heartbeat = Task { [weak self] in
                        while !Task.isCancelled {
                            do {
                                try await Task.sleep(for: .seconds(20))
                                guard let self, self.socket === socket, self.handshake.heartbeat() else {
                                    socket.cancel(with: .goingAway, reason: nil)
                                    return
                                }
                                try await socket.send(.string(#"{"t":"ping"}"#))
                            } catch { socket.cancel(with: .goingAway, reason: nil); return }
                        }
                    }
                    defer { heartbeat.cancel(); socket.cancel(with: .goingAway, reason: nil) }
                    while !Task.isCancelled {
                        let incoming = try await socket.receive()
                        let data: Data
                        switch incoming {
                        case .data(let value): data = value
                        case .string(let value): data = Data(value.utf8)
                        @unknown default: continue
                        }
                        guard !Task.isCancelled, let self, self.socket === socket else { return }
                        let event = try? JSONDecoder().decode(NoteEvent.self, from: data)
                        switch self.handshake.receive(event) {
                        case .ignore: continue
                        case .reconnect: throw URLError(.cannotParseResponse)
                        case .ping:
                            try await socket.send(.string(#"{"t":"ping"}"#))
                            continue
                        case .reconcile(let pending):
                            delay = 1
                            await self.onReplay?(pending)
                            continue
                        case .deliver: break
                        }
                        guard let event, await deliver(event), !Task.isCancelled, self.socket === socket,
                              event.t == "note", let tag = event.note?.tag else { continue }
                        let packet = try JSONEncoder().encode(["t":"got", "tag":tag])
                        try await socket.send(.string(String(decoding: packet, as: UTF8.self)))
                    }
                } catch {
                    guard !Task.isCancelled else { return }
                    self?.handshake = NoteHandshake()
                    let response = self?.socket?.response as? HTTPURLResponse
                    self?.socket = nil
                    if let response, [401, 403].contains(response.statusCode) {
                        self?.onRefusal?()
                        return
                    }
                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                    delay = min(60, delay * 2)
                }
            }
        }
    }
}
#endif
