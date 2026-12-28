import ActivityKit
import AppIntents
import CryptoKit
import CrosstalkKit
import SwiftUI
import WidgetKit

struct Shortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskCrosstalk(), phrases: ["Ask \(.applicationName)"],
                    shortTitle: "Ask Crosstalk", systemImageName: "bubble.left")
        AppShortcut(intent: NewChatIntent(), phrases: ["Start a chat in \(.applicationName)"],
                    shortTitle: "New Chat", systemImageName: "square.and.pencil")
    }
}

struct WorkspaceRoute: Codable, Hashable {
    let room, machine: String
    var digest: String { Data(SHA256.hash(data: Data((machine + "\0" + room).utf8))).base64EncodedString() }
}

@MainActor enum Extensions {
    // A share belongs to one scene at a time, even in a pair of active iPad windows.
    private static var claimed = Set<UUID>()
    static func claim(_ draft: SharedInbox.Draft) -> Bool { claimed.insert(draft.id).inserted }
    static func release(_ id: UUID) { claimed.remove(id) }

    private static var last: [ChatPreview]?
    private static var names: [String: String]?

    /// What the widgets draw, and the chats' names for what comes without them.
    static func publish(_ list: ChatList?, active: Bool) {
        let rows = list?.sections.flatMap(\.rows) ?? []
        let visible: [ChatPreview] = rows.compactMap { row in
            guard let room = row.room, let machine = row.machine,
                  row.state == "working" || row.state == "waiting" else { return nil }
            return ChatPreview(room: room, machine: machine, title: String(row.title.prefix(100)), status: row.stateWords,
                               waiting: row.state == "waiting", agent: row.mark?.name, since: row.since.map { Date(timeIntervalSince1970: $0 / 1000) })
        }
        if visible != last, save(Array(visible.prefix(10)), to: ChatPreview.file) {
            last = visible
            WidgetCenter.shared.reloadTimelines(ofKind: "CrosstalkChats")
        }
        // A search shows only some of the chats: the names of the others stay.
        var known = list == nil ? [:] : names ?? [:]
        for row in rows { if let room = row.room, let machine = row.machine { known[machine + "/" + room] = String(row.title.prefix(100)) } }
        if known.count > 1000 { known = known.filter { entry in rows.contains { entry.key == ($0.machine ?? "") + "/" + ($0.room ?? "") } } }
        if known != names, save(known, to: ChatNames.file) { names = known }
        WorkStatus.shared.update(rows, signedOut: list == nil, active: active)
    }

    private static func save(_ value: some Encodable, to file: URL?) -> Bool {
        guard let directory = SharedInbox.group, let file else { return false }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch { return false }
    }

    static func clear() {
        claimed.removeAll()
        publish(nil, active: false)
        for draft in SharedInbox.pending() { draft.remove() }
    }
}

/// The one Live Activity. It starts when a chat that's open here is at work, takes in the others opened while they work,
/// and ends with the last of them. The page says what they do while the app is open; the hub does once it isn't.
@MainActor final class WorkStatus {
    static let shared = WorkStatus()
    private static let saved = "activity.rooms"
    /// The chats it's about, all on the activity's computer.
    private var rooms = UserDefaults.standard.stringArray(forKey: saved) ?? [] {
        didSet { if rooms != oldValue { UserDefaults.standard.set(rooms, forKey: Self.saved) } }
    }
    private var token: Data?
    private var watching: String?
    private var task: Task<Void, Never>?

    private var current: Activity<WorkActivity>? {
        Activity<WorkActivity>.activities.first { $0.activityState == .active || $0.activityState == .stale }
    }

    func update(_ rows: [Row], signedOut: Bool, active: Bool) {
        task?.cancel()
        task = Task {
            await Self.endOld()
            guard !Task.isCancelled else { return }
            if signedOut { await end(); return }
            let open = rows.first { $0.selected && ($0.state == "working" || $0.state == "waiting") }
            if let activity = current {
                let machine = activity.attributes.machine
                if active, let open, open.machine == machine, let room = open.room, !rooms.contains(room) {
                    rooms.append(room)
                    await follow(machine)
                }
                watch(activity)
                let mine = rows.filter { $0.machine == machine && rooms.contains($0.room ?? "") }
                // A search, a folded section or another computer's first snapshot can leave a chat out: then the hub is asked.
                if Set(mine.compactMap(\.room)).isSuperset(of: rooms) { await show(Self.state(mine)) }
                else { await refresh() }
                return
            }
            guard active, let open, open.state == "working", let room = open.room, let machine = open.machine,
                  ActivityAuthorizationInfo().areActivitiesEnabled, let state = Self.state([open]) else { return }
            rooms = [room]
            let attributes = WorkActivity(machine: machine), pushes = await Notifications.pushes(machine: machine)
            guard !Task.isCancelled else { return }
            let started = try? Activity.request(attributes: attributes, content: Self.content(state, pushes: pushes), pushType: pushes ? .token : nil)
            if let started { watch(started) }
        }
    }

    /// While the app sleeps and iOS lets it look (Notifications.swift).
    func refresh() async {
        guard let activity = current else { return }
        guard let snapshot = await Notifications.work(machine: activity.attributes.machine), !Task.isCancelled else { return }
        guard let lead = snapshot.lead(of: rooms) else { await end(); return }
        await show(.init(room: lead.room, agent: lead.agent, waiting: lead.waiting, since: lead.since, more: lead.more,
                         title: SharedInbox.group == nil ? activity.content.state.title : nil))
    }

    private static func state(_ rows: [Row]) -> WorkActivity.ContentState? {
        let busy = rows.filter { $0.state == "working" || $0.state == "waiting" }
        guard let first = busy.min(by: { a, b in
            if a.state != b.state { return a.state == "waiting" }
            return a.state == "waiting" ? (a.since ?? 0) > (b.since ?? 0) : (a.since ?? .infinity) < (b.since ?? .infinity)
        }), let room = first.room else { return nil }
        // Only a build without an App Group has to carry the name: the others look it up.
        return .init(room: room, agent: first.mark?.name ?? "", waiting: first.state == "waiting", since: ((first.since ?? 0) / 1000).rounded(.down),
                     more: busy.count - 1, title: SharedInbox.group == nil ? String(first.title.prefix(100)) : nil)
    }

    private static func content(_ state: WorkActivity.ContentState, pushes: Bool) -> ActivityContent<WorkActivity.ContentState> {
        // Nobody tells it more once the app is closed, unless the hub can: then it says soon that it may be old.
        .init(state: state, staleDate: Date().addingTimeInterval(pushes ? 90 * 60 : 180), relevanceScore: state.waiting ? 100 : 50)
    }

    private func show(_ state: WorkActivity.ContentState?) async {
        guard let activity = current else { return }
        guard let state else { await end(); return }
        let pushed = activity.pushToken != nil
        guard activity.content.state != state || (activity.content.staleDate?.timeIntervalSinceNow ?? 0) < (pushed ? 30 * 60 : 90) else { return }
        await Self.change(activity.id, to: Self.content(state, pushes: pushed))
    }

    // Activities can't cross to where they're changed: only their ids do.
    private nonisolated static func change(_ id: String, to content: ActivityContent<WorkActivity.ContentState>?) async {
        guard let activity = Activity<WorkActivity>.activities.first(where: { $0.id == id }) else { return }
        if let content { await activity.update(content) } else { await activity.end(nil, dismissalPolicy: .immediate) }
    }
    private nonisolated static func endOld() async {
        for old in Activity<ReplyActivity>.activities { await old.end(nil, dismissalPolicy: .immediate) }
    }

    private func end() async {
        rooms = []
        token = nil
        watching = nil
        for (id, machine, pushed) in Activity<WorkActivity>.activities.map({ ($0.id, $0.attributes.machine, $0.pushToken != nil) }) {
            await Self.change(id, to: nil)
            if pushed { await Notifications.unfollow(machine: machine) }
        }
    }

    /// Apple's number for this activity, which the hub needs to change it: it comes a moment after the start, and may change.
    private func watch(_ activity: Activity<WorkActivity>) {
        guard watching != activity.id else { return }
        watching = activity.id
        let id = activity.id, machine = activity.attributes.machine
        Task { [weak self] in
            guard let updates = Activity<WorkActivity>.activities.first(where: { $0.id == id })?.pushTokenUpdates else { return }
            for await next in updates {
                guard let self, self.watching == id else { return }
                self.token = next
                await self.follow(machine)
            }
        }
    }

    private func follow(_ machine: String) async {
        guard let token, !rooms.isEmpty else { return }
        await Notifications.follow(machine: machine, rooms: rooms, token: token)
    }
}

struct DraftChooser: View {
    let draft: SharedInbox.Draft
    @ObservedObject var hub: Hub
    @Environment(\.dismiss) private var dismiss
    @State private var uploading = false
    @State private var failure: String?

    private func add(room: String, machine: String) {
        guard !uploading, hub.supportsDrafts else { return }
        uploading = true
        failure = nil
        let handoff = DraftHandoff(id: draft.id, stagedAt: draft.directory)
        hub.compose(text: draft.text, files: draft.files, room: room, machine: machine, handoff: handoff) { success in
            uploading = false
            if success { draft.remove(); dismiss() }
            else { failure = hub.draftFailure ?? "Couldn’t add your draft. Check the chat before adding it again." }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if !draft.text.isEmpty { Text(draft.text).lineLimit(4).privacySensitive() }
                if !draft.names.isEmpty {
                    ForEach(draft.names, id: \.self) { Label($0, systemImage: "doc") }
                }
                if let failure { Text(failure).foregroundStyle(.red) }
                if uploading {
                    HStack {
                        ProgressView()
                        Text(hub.uploadStatus ?? "Adding draft…")
                    }
                } else if !hub.supportsDrafts {
                    Text("Update Crosstalk on your computer to add a shared draft. Your saved copy stays here.")
                    if !draft.text.isEmpty { Button("Copy Text") { UIPasteboard.general.string = draft.text } }
                } else if hub.look?.mode == "web", let room = hub.selectedRoom {
                    Button("Add to current chat") { add(room: room, machine: hub.selectedMachine) }
                } else if hub.look?.mode == "web" {
                    Text("Open the chat where you want to add this draft, then return to Crosstalk.")
                } else if let list = hub.list {
                    ForEach(list.sections) { section in
                        Section(section.title) {
                            ForEach(section.rows) { row in
                                if let room = row.room, let machine = row.machine {
                                    Button(row.title) { add(room: room, machine: machine) }
                                }
                            }
                        }
                    }
                }
                if !uploading { Button("Discard Draft", role: .destructive) { draft.remove(); dismiss() } }
            }
            .navigationTitle(uploading ? "Adding draft…" : "Choose a chat")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if uploading { Button("Cancel") { hub.cancelDraft(draft.id) } }
                    else { Button("Later") { dismiss() } }
                }
            }
            .interactiveDismissDisabled(uploading)
        }
    }
}

extension SharedInbox.Draft: Identifiable {}
