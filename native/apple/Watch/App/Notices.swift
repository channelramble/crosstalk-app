import UserNotifications
import WatchKit

/// Notifications of the watch's own: they come over the internet, sealed, whether or not the iPhone is near. When both
/// get one, the system shows it on the one you're looking at.
@MainActor @Observable final class Notices: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notices()
    private let center = UNUserNotificationCenter.current()
    private(set) var on = UserDefaults.standard.object(forKey: "notices") as? Bool ?? true
    private(set) var why: String?
    @ObservationIgnored private var token: Data?
    @ObservationIgnored private var asked = false

    func start() {
        center.delegate = self
        let approve = UNNotificationAction(identifier: "approve", title: "Approve", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: "deny", title: "Deny", options: [.authenticationRequired, .destructive])
        let reply = UNTextInputNotificationAction(identifier: "reply", title: "Reply", options: [.authenticationRequired], textInputButtonTitle: "Send", textInputPlaceholder: "Message")
        center.setNotificationCategories([
            .init(identifier: "approval", actions: [approve, deny], intentIdentifiers: []),
            .init(identifier: "reply", actions: [reply], intentIdentifiers: []),
            .init(identifier: "chat", actions: [], intentIdentifiers: []),
        ])
    }

    func turn(_ on: Bool, _ computers: [Computer]) async {
        self.on = on
        UserDefaults.standard.set(on, forKey: "notices")
        asked = false
        if on { await subscribe(computers) } else {
            why = nil
            WKApplication.shared().unregisterForRemoteNotifications()
            for computer in computers { _ = AppleKeys.set(computer.url, enabled: false) }
            for computer in computers { _ = try? await Courier.shared.ask(Asked(do: "notify"), computer, Done.self) }
        }
    }

    /// Asks the system once for its leave, then for this watch's address at Apple, which the computers get.
    func subscribe(_ computers: [Computer]) async {
        guard on, !computers.isEmpty, AppleKeys.group != nil else { return }
        if let token { await tell(token, computers); return }
        guard !asked else { return }
        asked = true
        guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else {
            why = "Allow notifications for Crosstalk in the Watch app on your iPhone."
            return
        }
        why = nil
        WKApplication.shared().registerForRemoteNotifications()
    }

    func registered(_ token: Data) {
        self.token = token
        Task { await tell(token, Model.shared.computers) }
    }

    private func tell(_ token: Data, _ computers: [Computer]) async {
        for computer in computers {
            guard let keys = try? AppleKeys.set(computer.url, enabled: true)?.registration() else { continue }
            let hex = token.map { String(format: "%02x", $0) }.joined()
            _ = try? await Courier.shared.ask(Asked(do: "notify", token: hex, keys: keys), computer, Done.self)
        }
    }

    func forget(_ computers: [Computer]) {
        WKApplication.shared().unregisterForRemoteNotifications()
        for computer in computers { _ = AppleKeys.set(computer.url, enabled: false) }
        center.removeAllDeliveredNotifications()
        token = nil
        asked = false
    }

    /// The chat is on the screen: what was said about it is taken away.
    func seen(_ room: String) {
        Task {
            let old = await center.deliveredNotifications().filter { Self.route($0.request)?.room == room }.map(\.request.identifier)
            if !old.isEmpty { center.removeDeliveredNotifications(withIdentifiers: old) }
        }
    }

    /// Something that was asked is answered already: its notification goes.
    func background(_ payload: [AnyHashable: Any]) async -> WKBackgroundFetchResult {
        guard let sealed = payload["encrypted"] as? String, let (machine, packet) = AppleKeys.open(sealed),
              let event = try? JSONDecoder().decode(Withdrawal.self, from: packet), event.t == "withdraw" else { return .noData }
        let old = await center.deliveredNotifications().filter {
            guard let route = Self.route($0.request) else { return false }
            return route.tag == event.tag && (route.machine == machine || route.relay == machine)
        }
        center.removeDeliveredNotifications(withIdentifiers: old.map(\.request.identifier))
        return .newData
    }
    private struct Withdrawal: Decodable { let t, tag: String }

    nonisolated private static func route(_ request: UNNotificationRequest) -> NoteRoute? {
        (request.content.userInfo["route"] as? Data).flatMap { try? JSONDecoder().decode(NoteRoute.self, from: $0) }
    }

    // Not the async forms of these two: they end on a thread of their own, and the system wants to hear it on the main one.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void) {
        let room = Self.route(notification.request)?.room
        nonisolated(unsafe) let show = show
        Task { @MainActor in
            if case .chat(_, let open)? = Model.shared.path.last, open == room { show([]) } else { show([.list, .banner, .sound]) }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler done: @escaping () -> Void) {
        let route = Self.route(response.notification.request)
        let action = response.actionIdentifier
        let text = (response as? UNTextInputNotificationResponse)?.userText
        nonisolated(unsafe) let done = done
        Task { @MainActor in
            if let route { await answer(route, action, text) }
            done()
        }
    }

    private func answer(_ route: NoteRoute, _ action: String, _ text: String?) async {
        let model = Model.shared
        guard let computer = model.computers.first(where: { $0.url == route.machine }) ?? model.computers.first(where: { $0.url == route.relay }) else { return }
        switch action {
        case "approve", "deny":
            guard let id = route.approval, route.category == "approval" else { return }
            do {
                _ = try await model.ask(Asked(do: "decide", id: id, decision: action), computer.id, Done.self)
            } catch { await failed("Couldn't send your answer", model.words(error, computer.id), route) }
        case "reply":
            guard let room = route.room, let text, route.category == "reply" else { return }
            await model.say(text, in: room, computer.id)
            if model.unsent[room]?.contains(where: { $0.failed != nil }) == true { await failed("Your reply wasn't sent", "Open the chat to send it again.", route) }
        default:
            // Another computer's chat, passed on by this one: it can be opened only when the watch knows that one.
            if let room = route.room, route.relay == nil || computer.url == route.machine { model.open(room, computer.id) } else { model.path = [] }
        }
    }

    private func failed(_ title: String, _ body: String, _ route: NoteRoute) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.categoryIdentifier = "chat"
        content.userInfo["route"] = try? JSONEncoder().encode(route)
        try? await center.add(.init(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}
