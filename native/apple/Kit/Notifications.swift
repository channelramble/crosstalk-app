import Foundation
import Network
@preconcurrency import UserNotifications
#if os(iOS)
import UIKit
import BackgroundTasks
#else
import AppKit
#endif

/// One notification stream per paired machine, shared by all windows. The streams live until
/// sign-out, stop or app termination. Tests and example windows never create this object.
@MainActor public final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifications()
    public static var openWindow: (() -> Void)?
    private let center = UNUserNotificationCenter.current()
    private var streams: [String: NoteStream] = [:]
    private var machines: [Session.Machine] = []
    private var pending: NoteRoute?
    private var restoring: UUID?
    private var attempted = Set<UUID>()
    private var network: NWPathMonitor?
    private var refused = Set<String>()
    private var answered = Set<String>()
    private var shown: [String] = UserDefaults.standard.stringArray(forKey: "shown-requests") ?? []
    private var currentRequests = [String: NoteRoute]()
    private var permitted = true
    private var activeActions = Set<String>()
    private var lastBadge = 0
    private var lastDelivered = 0
    private let preference = "notifications-enabled"
    private(set) var hasStarted = false
    var enabled: Bool { permitted && UserDefaults.standard.bool(forKey: preference) }
    #if os(iOS)
    private var deviceToken: Data?
    #endif

    public static func start() {
        shared.install()
        if let session = try? Profile.app.storage.read() { shared.update(session) }
        shared.recheck()
    }

    public static func resume() {
        #if os(iOS)
        shared.scheduleRefresh()
        if shared.enabled, !shared.machines.isEmpty {
            shared.stopStreams()
            shared.update(Session(machines: shared.machines))
        }
        #endif
        shared.recheck()
    }

    private func recheck() {
        Task {
            let state = await center.notificationSettings().authorizationStatus
            let access = state == .authorized || state == .provisional
            if access != permitted {
                permitted = access
                if !access { stopStreams() }
                else { update(Session(machines: machines)) }
            }
            for window in Profile.app.windows.allObjects {
                window.refreshSettings()
                if window.ready { flush(in: window) }
            }
        }
    }

    private func stopStreams() {
        for stream in streams.values { stream.stop() }
        streams.removeAll()
    }

    private func install() {
        guard !hasStarted else { return }
        hasStarted = true
        center.delegate = self
        let monitor = NWPathMonitor()
        network = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in
                guard let self, self.enabled, !self.machines.isEmpty else { return }
                self.stopStreams()
                self.update(Session(machines: self.machines))
            }
        }
        monitor.start(queue: .global(qos: .utility))
        let approve = UNNotificationAction(identifier: "approve", title: "Approve", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: "deny", title: "Deny", options: [.authenticationRequired, .destructive])
        let reply = UNTextInputNotificationAction(identifier: "reply", title: "Reply", options: [.authenticationRequired],
                                                  textInputButtonTitle: "Send", textInputPlaceholder: "Message")
        center.setNotificationCategories([
            .init(identifier: "approval", actions: [approve, deny], intentIdentifiers: [], options: []),
            .init(identifier: "reply", actions: [reply], intentIdentifiers: [], options: []),
            .init(identifier: "chat", actions: [], intentIdentifiers: [], options: [])
        ])
    }

    func update(_ session: Session?) {
        install()
        let next = session?.machines ?? []
        let removed = machines.filter { !next.contains($0) }
        machines = next
        for machine in removed {
            refused.remove(machine.url)
            streams.removeValue(forKey: machine.url)?.stop()
            if !next.contains(where: { $0.url == machine.url }) {
                // An explicit sign-out clears everything below. A home address change
                // must leave unsent replies bound to the original computer.
                if !machine.home {
                    for draft in ReplyStore.app.pending() where draft.route.machine == machine.url { ReplyStore.app.remove(draft.id) }
                }
                removeAll(for: machine.url)
            }
            #if os(iOS)
            ApplePush.remove(machine)
            #endif
        }
        #if os(iOS)
        WatchLink.shared.machinesChanged()
        #endif
        guard !next.isEmpty, enabled else {
            if next.isEmpty {
                pending = nil
                restoring = nil
                attempted.removeAll()
                answered.removeAll()
                currentRequests.removeAll()
                shown.removeAll()
                UserDefaults.standard.removeObject(forKey: "shown-requests")
                ReplyStore.app.clear()
                center.removeAllDeliveredNotifications()
                center.removeAllPendingNotificationRequests()
                badge(0)
                #if os(iOS)
                UIApplication.shared.unregisterForRemoteNotifications()
                deviceToken = nil
                scheduleRefresh()
                #endif
            }
            return
        }
        for machine in next where streams[machine.url] == nil && !refused.contains(machine.url) {
            let stream = NoteStream(machine: machine)
            streams[machine.url] = stream
            stream.onRefusal = { [weak self] in
                guard let self, self.refused.insert(machine.url).inserted else { return }
                self.streams.removeValue(forKey: machine.url)?.stop()
                Task { await self.failure("Pair this computer again", body: "Open Crosstalk and pair again to receive notifications.", route: nil) }
            }
            stream.onReplay = { [weak self, weak stream] pending in
                guard let self, let stream else { return }
                let delivered = await self.center.deliveredNotifications()
                guard self.streams[machine.url] === stream, stream.connected, self.enabled else { return }
                let expired = delivered.compactMap { item -> String? in
                    guard item.request.content.userInfo["ctID"] != nil,
                          let route = Self.route(for: item.request),
                          route.expired(afterReplayFrom: machine.url, pending: pending) else { return nil }
                    self.retire(route.key)
                    return item.request.identifier
                }
                self.center.removeDeliveredNotifications(withIdentifiers: expired)
                for route in self.currentRequests.values where route.expired(afterReplayFrom: machine.url, pending: pending) {
                    self.retire(route.key)
                }
                await self.updateDockCount()
            }
            stream.start { [weak self, weak stream] event in
                guard let self, let stream, self.enabled, self.streams[machine.url] === stream else { return false }
                switch event.t {
                case "note":
                    guard let note = event.note else { return false }
                    if let source = note.from {
                        guard Origin(source.url)?.string == source.url else { return false }
                        if self.streams[source.url]?.connected == true { return true }
                    }
                    return await self.show(note, machine: machine.url, replay: stream.replaying)
                case "withdraw":
                    if let tag = event.tag { await self.withdraw(machine: machine.url, tag: tag, source: event.from?.url) }
                default: break
                }
                return false
            }
        }
        #if os(iOS)
        scheduleRefresh()
        if let deviceToken { ApplePush.subscribe(machines, token: deviceToken) }
        else { ApplePush.registerIfConfigured(machines) }
        #endif
    }

    func enable(_ value: Bool, in hub: Hub) async {
        // The page optimistically flips its switch. Publish the actual permission
        // even if the person denies the system prompt or the request throws.
        defer { recheck() }
        if value {
            guard (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true else {
                hub.notice("Notifications are off", "Allow notifications from Crosstalk in system settings, then try again.")
                return
            }
        }
        if value { permitted = true }
        UserDefaults.standard.set(value, forKey: preference)
        if value {
            update(Session(machines: machines))
            #if os(iOS)
            if !(await ApplePush.available(machines)) {
                hub.notice("Notifications may come late",
                           "While the app is closed, iOS checks occasionally for unanswered requests only. For instant notifications, add the web app to your Home Screen.")
            }
            #endif
        } else {
            stopStreams()
            #if os(iOS)
            for machine in machines { ApplePush.remove(machine) }
            UIApplication.shared.unregisterForRemoteNotifications()
            deviceToken = nil
            scheduleRefresh()
            #endif
            center.removeAllDeliveredNotifications()
            center.removeAllPendingNotificationRequests()
            badge(0)
        }
    }

    private func withdraw(machine: String, tag: String, source: String?) async {
        if source == nil || source == machine { remove(machine: machine, tag: tag) }
        let relayed = await center.deliveredNotifications().compactMap { item -> String? in
            guard let route = Self.route(for: item.request),
                  route.matchesRelayedWithdrawal(via: machine, tag: tag, source: source) else { return nil }
            return item.request.identifier
        }
        center.removeDeliveredNotifications(withIdentifiers: relayed)
        await updateDockCount()
    }

    private func show(_ note: Note, machine: String, replay: Bool) async -> Bool {
        let content = UNMutableNotificationContent()
        let route = note.route(machine: machine, replay: replay)
        let track = route.request == true
        guard !answered.contains(route.key) else { return true }
        if track && route.relay == nil {
            // A response can already be in flight while the OS replaces a card.
            // Revoke the old controls before the first suspension point.
            if currentRequests.count >= 512, let first = currentRequests.keys.first(where: { !shown.contains($0) }) {
                currentRequests.removeValue(forKey: first)
            }
            currentRequests[route.key] = route
        }
        var replacedID: String?
        var quietly = false
        if track || route.relay != nil {
            let delivered = await center.deliveredNotifications()
            guard !answered.contains(route.key), !Task.isCancelled else { return true }
            let old = delivered.first { $0.request.content.userInfo["ctID"] as? String == route.key }?.request
            let disposition = route.delivery(of: note, shown: track && shown.contains(route.key),
                                             delivered: old?.content, previous: old.flatMap { Self.route(for: $0) })
            switch disposition {
            case .acknowledge:
                if track { remember(route.key) }
                return true
            case .replaceQuietly:
                quietly = true
                if old?.identifier != route.key { replacedID = old?.identifier }
            case .notify: break
            }
        }
        do {
            try route.apply(note, to: content, quietly: quietly)
            try await center.add(.init(identifier: route.key, content: content, trigger: nil))
            if let replacedID { center.removeDeliveredNotifications(withIdentifiers: [replacedID]) }
            guard enabled, machines.contains(where: { $0.url == machine }), !answered.contains(route.key) || !track else {
                remove(machine: route.machine, tag: note.tag)
                return false
            }
            if track { remember(route.key) }
            await updateDockCount()
            return true
        } catch { return false }
    }

    private func remember(_ key: String) {
        guard !shown.contains(key) else { return }
        shown.append(key)
        while shown.count > 512 { currentRequests.removeValue(forKey: shown.removeFirst()) }
        UserDefaults.standard.set(shown, forKey: "shown-requests")
    }

    private func updateDockCount() async {
        #if os(macOS)
        let active = NSApp.isActive
        #else
        let active = UIApplication.shared.applicationState == .active
        #endif
        let delivered = await center.deliveredNotifications()
        let count = Set(delivered.compactMap { $0.request.content.userInfo["ctID"] as? String }).count
        if !active { badge(max(count, lastBadge + count - lastDelivered)) }
        lastDelivered = count
    }

    func badge(_ count: Int) {
        let count = max(0, min(9999, count))
        lastBadge = count
        #if os(macOS)
        NSApp.dockTile.badgeLabel = count == 0 ? nil : String(count)
        #else
        if enabled || count == 0 { Task { try? await center.setBadgeCount(count) } }
        #endif
    }

    nonisolated private static func route(for request: UNNotificationRequest) -> NoteRoute? {
        #if os(iOS)
        if request.trigger is UNPushNotificationTrigger {
            guard let encrypted = request.content.userInfo["encrypted"] as? String,
                  let (machine, packet) = AppleKeys.open(encrypted),
                  let note = try? JSONDecoder().decode(Note.self, from: packet) else { return nil }
            return note.route(machine: machine)
        }
        #endif
        guard let data = request.content.userInfo["route"] as? Data,
              let route = try? JSONDecoder().decode(NoteRoute.self, from: data),
              request.identifier == route.key else { return nil }
        return route
    }

    private func retire(_ key: String) {
        if answered.count > 1024 { answered.removeAll() }
        answered.insert(key)
        currentRequests.removeValue(forKey: key)
    }

    func remove(machine: String, tag: String) {
        let key = NoteRoute.key(machine, tag)
        retire(key)
        center.removePendingNotificationRequests(withIdentifiers: [key])
        center.removeDeliveredNotifications(withIdentifiers: [key])
        // APNs assigns its own request identifier. Resolve it by the same machine-scoped tag.
        Task {
            let delivered = await center.deliveredNotifications()
            let ids = delivered.compactMap { item -> String? in
                item.request.content.userInfo["ctID"] as? String == key ? item.request.identifier : nil
            }
            center.removeDeliveredNotifications(withIdentifiers: ids)
            await updateDockCount()
        }
    }

    private func removeAll(for machine: String) {
        Task {
            let ids = await center.deliveredNotifications().compactMap { item -> String? in
                guard let data = item.request.content.userInfo["route"] as? Data,
                      let route = try? JSONDecoder().decode(NoteRoute.self, from: data),
                      route.machine == machine || route.relay == machine else { return nil }
                return item.request.identifier
            }
            center.removeDeliveredNotifications(withIdentifiers: ids)
            await updateDockCount()
        }
    }

    // Not the async forms of these two: they end on a thread of their own, and iOS closes an app that says it's done
    // with a tapped notification anywhere but on the main thread.
    nonisolated public func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                                   withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void) {
        let content = notification.request.content
        show(content.sound == nil && content.userInfo["ctID"] != nil ? [.list] : [.list, .banner, .sound])
    }

    nonisolated public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                                   withCompletionHandler done: @escaping () -> Void) {
        let route = Self.route(for: response.notification.request)
        let id = response.actionIdentifier
        let text = (response as? UNTextInputNotificationResponse)?.userText
        nonisolated(unsafe) let done = done
        Task { @MainActor in
            if let route { await respond(to: route, id: id, text: text) }
            done()
        }
    }

    private func failure(_ title: String, body: String, route: NoteRoute?) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.categoryIdentifier = "chat"
        if let route { content.userInfo["route"] = try? JSONEncoder().encode(route) }
        let identifier = route?.key ?? UUID().uuidString
        do { try await center.add(.init(identifier: identifier, content: content, trigger: nil)) }
        catch { Profile.app.windows.allObjects.first?.notice(title, body) }
    }

    private func respond(to route: NoteRoute, id: String, text: String?) async {
        guard enabled else { return }
        if machines.isEmpty, let initial = try? Profile.app.storage.read() { update(initial) }
        let target = machines.first(where: { $0.url == route.machine })
        guard target != nil || machines.contains(where: { $0.url == route.relay }) else { return }
        if let action = NoteRoute.Action(rawValue: id) {
            guard let machine = target, route.relay == nil, activeActions.insert(route.key).inserted else { return }
            defer { activeActions.remove(route.key) }
            let draft = action == .reply ? text.flatMap {
                $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : Unsent(id: UUID(), route: route, text: $0)
            } : nil
            do {
                try await ReplyStore.app.deliver(draft) {
                    guard !answered.contains(route.key) else { throw URLError(.cancelled) }
                    try await route.perform(action, text: text, target: machine, current: currentRequests[route.key])
                }
                remove(machine: route.machine, tag: route.tag)
                return
            } catch {
                guard machines.contains(machine) else { return }
                var body = "Open the chat to review the request and try again."
                if let draft {
                    body = ReplyStore.app.pending().contains(where: { $0.id == draft.id })
                        ? "Open the chat to review your saved draft." : draft.text
                }
                await failure("Couldn’t send your answer", body: body, route: route)
            }
        } else if id != UNNotificationDefaultActionIdentifier { return }
        pending = route
        if let preferred = Profile.app.windows.allObjects.first(where: {
            $0.ready && $0.selectedRoom == route.room && $0.selectedMachine == $0.localKey(for: route.machine)
        }) ?? Profile.app.windows.allObjects.first(where: { $0.ready && $0.webView.window?.isKeyWindow == true }) {
            #if os(macOS)
            NSApp.activate()
            #endif
            if flush(in: preferred) { return }
        }
        #if os(macOS)
        let windows = Profile.app.windows.allObjects.filter { hub in
            guard let window = hub.webView.window else { return false }
            return window.isVisible || window.isMiniaturized || window.tabGroup != nil
        }
        #else
        let windows = Profile.app.windows.allObjects
        #endif
        #if os(macOS)
        NSApp.activate()
        #endif
        for hub in windows where hub.ready {
            if flush(in: hub) { return }
        }
        // A temporary switched session has no authority over its siblings. Wait for a
        // loading home window, or ask the app for a new one when all are switched.
        if windows.allSatisfy({ $0.showingAnother && $0.localKey(for: route.machine) == nil }) {
            if let openWindow = Self.openWindow { openWindow() }
            else { windows.first?.switchComputer() }
        }
    }

    @discardableResult func flush(in hub: Hub) -> Bool {
        guard hub.ready, !hub.repairing else { return false }
        let unsent = restoring == nil ? ReplyStore.app.pending().first(where: { item in
            guard !activeActions.contains(item.route.key), hub.localKey(for: item.route.machine) != nil else { return false }
            if let pending { return pending.key == item.route.key }
            return !attempted.contains(item.id)
        }) : nil
        guard let route = pending ?? unsent?.route, let room = route.room, safeIdentifier(room) else { return false }
        let key = hub.localKey(for: route.machine)
        guard key != nil || (!hub.showingAnother && machines.contains(where: { $0.url == route.relay })) else { return false }
        pending = nil
        #if os(macOS)
        if let window = hub.webView.window {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        }
        #endif
        hub.go(room: room, machine: key ?? route.machine, forwardedName: route.sourceName, homeLink: route.relay == nil)
        if let unsent, let key {
            restoring = unsent.id
            attempted.insert(unsent.id)
            hub.compose(text: unsent.text, room: room, machine: key, handoff: DraftHandoff(id: unsent.id)) { [weak self] success in
                if success {
                    ReplyStore.app.remove(unsent.id)
                    self?.attempted.remove(unsent.id)
                }
                if self?.restoring == unsent.id { self?.restoring = nil }
            }
        }
        return true
    }

    #if os(iOS)
    public static let refreshTask = "app.crosstalk.ios.refresh"
    /// The app has said what runs in the background. iOS ends an app that asks for it before that.
    public static var canRefresh = false

    private func scheduleRefresh(beforeRead: Bool = false) {
        guard Self.canRefresh else { return }
        let id = Self.refreshTask
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: id)
        guard enabled, beforeRead || !machines.isEmpty else { return }
        let request = BGAppRefreshTaskRequest(identifier: id)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    public static func refresh() async {
        shared.scheduleRefresh(beforeRead: true)
        guard shared.enabled, let session = try? Profile.app.storage.read() else { return }
        // Suspended sockets can appear connected longer than the entire refresh budget.
        shared.stopStreams()
        shared.update(session)
        // The hub replays any unanswered requests when the stream connects.
        try? await Task.sleep(for: .seconds(8))
    }

    public static func register(_ token: Data) {
        guard shared.enabled, !token.isEmpty else { return }
        shared.deviceToken = token
        ApplePush.subscribe(shared.machines, token: token)
    }

    public static func background(_ payload: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        guard shared.enabled, let encrypted = payload["encrypted"] as? String,
              let (machine, packet) = AppleKeys.open(encrypted),
              let event = try? JSONDecoder().decode(NoteEvent.self, from: packet),
              event.t == "withdraw", let tag = event.tag else { return .noData }
        await shared.withdraw(machine: machine, tag: tag, source: event.from?.url)
        return .newData
    }
    #endif
}
