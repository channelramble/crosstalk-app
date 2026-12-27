#if os(iOS)
import Foundation
import UIKit

@MainActor enum ApplePush {
    private static let path = "/api/push/apple"
    private static var tasks: [String: Task<Void, Never>] = [:]
    private static var registration: Task<Void, Never>?

    private static func configured(_ machine: Session.Machine) async -> Bool {
        struct Status: Decodable { let configured: Bool }
        guard let data = try? await machine.api("GET", path) else { return false }
        return (try? JSONDecoder().decode(Status.self, from: data).configured) == true
    }

    static func available(_ machines: [Session.Machine]) async -> Bool {
        guard AppleKeys.group != nil else { return false }
        for machine in machines where await configured(machine) { return true }
        return false
    }

    static func registerIfConfigured(_ machines: [Session.Machine]) {
        registration?.cancel()
        registration = Task {
            guard await available(machines), !Task.isCancelled else { return }
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    static func subscribe(_ machines: [Session.Machine], token: Data) {
        guard AppleKeys.group != nil else { return }
        for machine in machines {
            tasks[machine.url]?.cancel()
            tasks[machine.url] = Task {
                guard await configured(machine), !Task.isCancelled,
                      let key = AppleKeys.set(machine.url, enabled: true),
                      let keys = try? key.registration() else { return }
                struct Subscription: Encodable { let deviceToken: String; let keys: [String: String] }
                let hex = token.map { String(format: "%02x", $0) }.joined()
                guard let body = try? JSONEncoder().encode(Subscription(deviceToken: hex, keys: keys)) else { return }
                _ = try? await machine.api("PUT", path, body: body)
            }
        }
    }

    static func remove(_ machine: Session.Machine) {
        registration?.cancel()
        tasks.removeValue(forKey: machine.url)?.cancel()
        guard AppleKeys.group != nil else { return }
        _ = AppleKeys.set(machine.url, enabled: false)
        Task { _ = try? await machine.api("DELETE", path) }
    }
}
#endif
