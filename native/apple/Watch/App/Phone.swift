import Foundation
import Synchronization
import WatchConnectivity
import WatchKit

/// The iPhone beside the watch. It adds the watch to the person's computers, and passes on what the watch asks them
/// when the watch has no way of its own (Kit/WatchLink.swift is its half).
final class Phone: NSObject, WCSessionDelegate, Sendable {
    static let shared = Phone()

    struct Joined: Decodable, Sendable {
        struct Failed: Decodable, Sendable { let name, why: String; let out: Bool }
        let computers: [Computer]
        let failed: [Failed]
    }
    private struct Reply: Decodable { let error: String? }
    private struct Join: Encodable {
        struct Watch: Encodable { let name, key: String; let again: Bool }
        let join: Watch
    }
    private struct Pass: Encodable { let pass: Seal.Envelope; let to: String }

    /// The iPhone came near, or has other computers than it had.
    @MainActor static var changed: (() -> Void)?

    func start() {
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    var near: Bool { WCSession.default.activationState == .activated && WCSession.default.isReachable }
    var hasApp: Bool { WCSession.default.isCompanionAppInstalled }
    /// Which computers the iPhone is signed in to, as a mark that changes when they do.
    var machines: String? { WCSession.default.receivedApplicationContext["machines"] as? String }

    func join(key: Data, again: Bool) async throws -> Joined {
        let name = await WKInterfaceDevice.current().name
        return try JSONDecoder().decode(Joined.self, from: try await send(Join(join: .init(name: name, key: key.base64url, again: again)), limit: 30))
    }

    @Sendable func pass(_ box: Data, to url: String, limit: TimeInterval) async throws -> Data {
        try await send(Pass(pass: JSONDecoder().decode(Seal.Envelope.self, from: box), to: url), limit: limit)
    }

    /// One answer: the iPhone's, or that there was none. An iPhone that's just been switched off says nothing at all.
    private final class Once: Sendable {
        private let left = Mutex<CheckedContinuation<Data, Error>?>(nil)
        func begin(_ done: CheckedContinuation<Data, Error>) { left.withLock { $0 = done } }
        func end(_ result: Result<Data, Error>) {
            let done = left.withLock { left in defer { left = nil }; return left }
            done?.resume(with: result)
        }
    }

    private func send(_ value: some Encodable, limit: TimeInterval) async throws -> Data {
        guard near else { throw Trouble.away }
        let message = try JSONEncoder().encode(value), once = Once()
        let data = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { done in
                once.begin(done)
                if Task.isCancelled { once.end(.failure(CancellationError())) }
                WCSession.default.sendMessageData(message, replyHandler: { once.end(.success($0)) }, errorHandler: { error in
                    once.end(.failure((error as? WCError)?.code == .companionAppNotInstalled ? Trouble.said("Install Crosstalk on your iPhone.", code: "app") : Trouble.away))
                })
                DispatchQueue.global().asyncAfter(deadline: .now() + limit) { once.end(.failure(Trouble.away)) }
            }
        } onCancel: { once.end(.failure(CancellationError())) }
        switch try JSONDecoder().decode(Reply.self, from: data).error {
        case nil: return data
        case "stranger": throw Trouble.stranger
        case "away": throw Trouble.away
        case let words?: throw Trouble.said(words, code: "phone")
        }
    }

    private func tell() { Task { @MainActor in Self.changed?() } }
    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) { tell() }
    func sessionReachabilityDidChange(_ session: WCSession) { tell() }
    func sessionCompanionAppInstalledDidChange(_ session: WCSession) { tell() }
    func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) { tell() }
}
