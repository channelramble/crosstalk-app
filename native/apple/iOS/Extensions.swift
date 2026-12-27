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
    private static var updating: Task<Void, Never>?
    static func publish(_ list: ChatList?, active: Bool) {
        let rows = list?.sections.flatMap(\.rows) ?? []
        let visible: [ChatPreview] = rows.compactMap { row in
            guard let room = row.room, let machine = row.machine,
                  row.state == "working" || row.state == "waiting" else { return nil }
            return ChatPreview(room: room, machine: machine, title: String(row.title.prefix(100)),
                               status: row.stateWords, waiting: row.state == "waiting")
        }
        if visible != last, let directory = SharedInbox.group, let file = ChatPreview.file {
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let data = try JSONEncoder().encode(Array(visible.prefix(10)))
                try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                last = visible
                WidgetCenter.shared.reloadTimelines(ofKind: "CrosstalkChats")
            } catch { return }
        }
        let selected = rows.first(where: \.selected)
        let current = visible.first { $0.room == selected?.room && $0.machine == selected?.machine }
        updating?.cancel()
        updating = Task {
            var found = false
            for activity in Activity<ReplyActivity>.activities {
                guard !Task.isCancelled else { return }
                guard let item = visible.first(where: { $0.id == activity.attributes.chat.id }) else {
                    let chat = activity.attributes.chat
                    if list == nil || rows.contains(where: { $0.machine == chat.machine && $0.room == chat.room }) {
                        await activity.end(nil, dismissalPolicy: .immediate)
                    } else {
                        // Search, collapsed sections and other machines' first snapshots can omit a busy chat.
                        await refresh(activity.id)
                    }
                    continue
                }
                if current?.id == item.id { found = true }
                let state = ReplyActivity.ContentState(status: item.status, waiting: item.waiting)
                if activity.content.state != state || activity.content.staleDate?.timeIntervalSinceNow ?? 0 < 90 {
                    await activity.update(.init(state: state, staleDate: Date().addingTimeInterval(180)))
                }
            }
            guard !Task.isCancelled, active, !found, let current, !current.waiting,
                  ActivityAuthorizationInfo().areActivitiesEnabled else { return }
            let content = ActivityContent(state: ReplyActivity.ContentState(status: current.status, waiting: false),
                                          staleDate: Date().addingTimeInterval(180))
            _ = try? Activity.request(attributes: ReplyActivity(chat: current), content: content)
        }
    }

    static func refreshActivities() async {
        for activity in Activity<ReplyActivity>.activities { await refresh(activity.id) }
    }

    private nonisolated static func refresh(_ id: String) async {
        // Pass only the ID across the async boundary. Activity objects are not Sendable.
        guard let activity = Activity<ReplyActivity>.activities.first(where: { $0.id == id }) else { return }
        let chat = activity.attributes.chat
        guard !Task.isCancelled, let state = await Notifications.replyState(machine: chat.machine, room: chat.room),
              !Task.isCancelled else { return }
        if state == .ended {
            await activity.end(nil, dismissalPolicy: .immediate)
        } else {
            let next = ReplyActivity.ContentState(status: state == .waiting ? "Needs your OK" : "Working",
                                                  waiting: state == .waiting)
            await activity.update(.init(state: next, staleDate: Date().addingTimeInterval(180)))
        }
    }

    static func clear() {
        claimed.removeAll()
        publish(nil, active: false)
        for draft in SharedInbox.pending() { draft.remove() }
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
