#if os(iOS)
import CryptoKit
import UIKit
@preconcurrency import WatchConnectivity

/// The iPhone's half of the watch app (Watch/App/Phone.swift). It introduces the watch to the computers this iPhone is
/// signed in to, and passes on what the watch asks them when the watch can't reach them itself. That's sealed between
/// the watch and the computer: this iPhone can't read it.
public final class WatchLink: NSObject, WCSessionDelegate, Sendable {
    public static let shared = WatchLink()

    public func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Settings has its watch part once there's a watch.
    var paired: Bool { WCSession.isSupported() && WCSession.default.activationState == .activated && WCSession.default.isPaired }

    /// The watch asks again when this iPhone signed in somewhere, or out.
    @MainActor func machinesChanged() {
        guard paired, WCSession.default.isWatchAppInstalled else { return }
        let session: Session?
        do { session = try Profile.app.storage.read() } catch { return }
        let all = (session?.machines ?? []).map { $0.url + " " + $0.token }.sorted().joined(separator: "\n")
        let sign = Data(SHA256.hash(data: Data(all.utf8)).prefix(9)).base64EncodedString()
        if WCSession.default.applicationContext["machines"] as? String != sign { try? WCSession.default.updateApplicationContext(["machines": sign]) }
    }

    // MARK: What the watch asks

    private struct Ask: Decodable {
        /// `again`: the person asked for it on the watch, also after it was signed out.
        struct Join: Decodable { let name, key: String; let again: Bool? }
        struct Envelope: Codable { let v: Int; let id: String; let at: Int64; let iv, box: String }
        let join: Join?
        let pass: Envelope?
        let to: String?
    }
    private struct Computer: Encodable { let url, name, id, key: String; let door: String? }
    private struct Joined: Encodable {
        struct Failed: Encodable { let name, why: String; let out: Bool }
        var computers: [Computer] = []
        var failed: [Failed] = []
    }
    private struct Trouble: Encodable, Error { let error: String }

    @MainActor private static func answer(_ data: Data) async -> Data {
        // The watch may have woken the app for this: it stays awake until it's answered, or until iOS wants the time back.
        // An app that holds on to it then is closed.
        var time = UIBackgroundTaskIdentifier.invalid
        func rest() { UIApplication.shared.endBackgroundTask(time); time = .invalid }
        time = UIApplication.shared.beginBackgroundTask { rest() }
        defer { rest() }
        do {
            let ask = try JSONDecoder().decode(Ask.self, from: data)
            // Not readable before the first unlock: the computers are there all the same.
            let session: Session?
            do { session = try Profile.app.storage.read() } catch { throw Trouble(error: "away") }
            let machines = session?.machines ?? []
            if let join = ask.join { return try JSONEncoder().encode(await add(join, to: machines)) }
            guard let pass = ask.pass, let to = ask.to else { throw Trouble(error: "Update Crosstalk on your iPhone.") }
            guard let machine = machines.first(where: { $0.url == to }) else { throw Trouble(error: "stranger") }
            let (status, reply) = try await post("/api/watch", JSONEncoder().encode(pass), to: machine)
            if status == 200 { return reply }
            throw Trouble(error: status == 404 ? "stranger" : "away")
        } catch {
            return (try? JSONEncoder().encode(error as? Trouble ?? Trouble(error: "away"))) ?? Data()
        }
    }

    @MainActor private static func add(_ watch: Ask.Join, to machines: [Session.Machine]) async -> Joined {
        struct New: Encodable { let name, key: String; let again: Bool }
        struct Added: Decodable { let id, key, name: String; let door: String? }
        guard let body = try? JSONEncoder().encode(New(name: watch.name, key: watch.key, again: watch.again == true)) else { return Joined() }
        var all = Joined()
        await withTaskGroup(of: (Int, Session.Machine, Int, Data).self) { group in
            for (at, machine) in machines.enumerated() {
                group.addTask {
                    let (status, reply) = (try? await post("/api/watches", body, to: machine)) ?? (0, Data())
                    return (at, machine, status, reply)
                }
            }
            var done: [(Int, Session.Machine, Int, Data)] = []
            for await one in group { done.append(one) }
            for (_, machine, status, reply) in done.sorted(by: { $0.0 < $1.0 }) {
                if status == 200, let new = try? JSONDecoder().decode(Added.self, from: reply) {
                    all.computers.append(.init(url: machine.url, name: new.name, id: new.id, key: new.key, door: new.door))
                } else {
                    let name = Profile.app.names.label(machine.url)
                    let why = switch status {
                    case 0: "Your iPhone can't reach \(name)."
                    case 404: "Update Crosstalk on \(name): it doesn't know watches yet."
                    case 401: "Your iPhone isn't signed in to \(name) any more."
                    default: Pairing.message(in: reply) ?? "\(name) didn't add this watch."
                    }
                    all.failed.append(.init(name: name, why: why, out: status == 409))
                }
            }
        }
        return all
    }

    private static func post(_ path: String, _ body: Data, to machine: Session.Machine) async throws -> (Int, Data) {
        var request = try machine.request(path, timeout: 25)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let client = URLSession(configuration: .ephemeral, delegate: Pairing.NoRedirect(), delegateQueue: nil)
        defer { client.finishTasksAndInvalidate() }
        let (data, response) = try await client.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    // MARK: WCSessionDelegate

    private struct Reply: @unchecked Sendable { let send: (Data) -> Void }
    public func session(_ session: WCSession, didReceiveMessageData data: Data, replyHandler: @escaping (Data) -> Void) {
        let reply = Reply(send: replyHandler)
        Task { reply.send(await Self.answer(data)) }
    }

    private func watchChanged() {
        Task { @MainActor in
            for window in Profile.app.windows.allObjects { window.refreshSettings() }
            machinesChanged()
        }
    }
    public func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) { watchChanged() }
    public func sessionWatchStateDidChange(_ session: WCSession) { watchChanged() }
    public func sessionDidBecomeInactive(_ session: WCSession) {}
    /// Another watch took this one's place.
    public func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
#endif
