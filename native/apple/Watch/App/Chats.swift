import SwiftUI
import WatchKit

/// The chats of all the person's computers: first what waits for them, then what works, then the rest.
struct ChatsView: View {
    @Environment(Model.self) private var model
    @Environment(\.scenePhase) private var phase
    @State private var asking = false

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.path) {
            Group {
                if model.computers.isEmpty { Welcome() } else { list }
            }
            .navigationTitle("Crosstalk")
            .toolbar {
                if !model.computers.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        NavigationLink(value: Place.settings) { Image(systemName: "gearshape") }.accessibilityLabel("Settings")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { asking = true } label: { Image(systemName: "square.and.pencil") }.accessibilityLabel("New chat")
                    }
                }
            }
            .navigationDestination(for: Place.self) { place in
                switch place {
                case .chat(let computer, let room): ConversationView(computer: computer, room: room).id(room)
                case .usage: UsageView()
                case .settings: SettingsView()
                }
            }
        }
        .sheet(isPresented: $asking) { NewChat() }
        .task(id: phase == .active) {
            guard phase == .active, model.computers.isEmpty, model.joining != .out else { return }
            await model.join()
        }
    }

    private struct Line: Identifiable {
        let row: ChatRow
        let computer: Computer
        var id: String { computer.id + row.id }
    }

    private var sections: [(name: String, lines: [Line])] {
        let all = model.computers.flatMap { computer in (model.lists[computer.id]?.chats ?? []).map { Line(row: $0, computer: computer) } }
        func some(_ name: String, _ order: (Line, Line) -> Bool, _ which: (ChatRow) -> Bool) -> (String, [Line])? {
            let lines = all.filter { which($0.row) }.sorted(by: order)
            return lines.isEmpty ? nil : (name, lines)
        }
        let latest: (Line, Line) -> Bool = { $0.row.at > $1.row.at }
        let needs: (ChatRow) -> Bool = { $0.state == .needs || $0.state == .error }
        return [
            some("Needs you", { ($0.row.asked ?? $0.row.at) > ($1.row.asked ?? $1.row.at) }, needs),
            some("Working", latest) { $0.state != nil && !needs($0) },
            some("Pinned", { ($0.row.pin ?? 0) < ($1.row.pin ?? 0) }) { $0.state == nil && $0.pin != nil },
            some("Recent", latest) { $0.state == nil && $0.pin == nil },
        ].compactMap(\.self)
    }

    private var list: some View {
        TimelineView(.everyMinute) { time in
            List {
                ForEach(model.computers) { Unreached(computer: $0) }
                ForEach(sections, id: \.name) { section in
                    Section {
                        ForEach(section.lines) { line in
                            NavigationLink(value: Place.chat(computer: line.computer.id, room: line.row.id)) {
                                ChatLine(row: line.row, now: max(time.date, .now), computer: model.computers.count > 1 ? line.computer.name : nil)
                            }
                        }
                    } header: {
                        HStack(spacing: 4) {
                            Text(section.name)
                            Text("\(section.lines.count)").fontWeight(.regular).opacity(0.75)
                        }
                        .foregroundStyle(section.name == "Needs you" ? Look.warn : Look.ink2)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(section.name), \(section.lines.count) \(section.lines.count == 1 ? "chat" : "chats")")
                    }
                }
                if model.lists.values.contains(where: { !$0.usage.isEmpty }) {
                    NavigationLink(value: Place.usage) { Label("Usage", systemImage: "gauge.with.needle") }
                }
            }
            .overlay {
                if sections.isEmpty, model.reach.values.contains(where: { if case .fine = $0 { true } else { false } }) {
                    ContentUnavailableView { Label("No chats yet", systemImage: "bubble.left.and.bubble.right") } actions: {
                        Button("New chat") { asking = true }
                    }
                } else if sections.isEmpty, model.reach.values.allSatisfy({ $0 == .looking || $0 == .slow }) { ProgressView() }
            }
        }
        .task(id: Watching(on: phase == .active, computers: model.computers.map(\.id))) {
            guard phase == .active else { return }
            await withTaskGroup(of: Void.self) { group in
                for computer in model.computers { group.addTask { await model.follow(computer.id) } }
            }
        }
    }
    private struct Watching: Equatable { let on: Bool; let computers: [String] }
}

private struct ChatLine: View {
    let row: ChatRow
    let now: Date
    let computer: String?

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Avatar(agents: row.agents, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title).font(.headline.weight(row.unread || row.state == .needs ? .semibold : .regular)).lineLimit(2)
                HStack(spacing: 5) {
                    StateMark(state: row.state)
                    Text(row.words(now)).foregroundStyle(row.tint)
                }
                .font(.footnote).lineLimit(1)
                if let computer { Text(computer).font(.footnote).foregroundStyle(Look.ink3).lineLimit(1) }
            }
            Spacer(minLength: 0)
            if row.unread { Circle().fill(Look.accent).frame(width: 8, height: 8).padding(.top, 5).accessibilityLabel("New reply") }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }
}

/// A computer that can't be reached, above the chats it last had. One that takes long is said, too.
private struct Unreached: View {
    let computer: Computer
    @Environment(Model.self) private var model

    var body: some View {
        Group {
            switch model.reach[computer.id] {
            case .trouble(let words):
                VStack(alignment: .leading, spacing: 2) {
                    Label(words, systemImage: "wifi.slash").font(.footnote.weight(.semibold)).foregroundStyle(Look.warn)
                    Text(computer.door == nil && !Phone.shared.near ? "To use it anywhere, turn on “Works without the iPhone” in the iPhone app: Settings, This device, Apple Watch." : "Trying again…")
                        .font(.footnote).foregroundStyle(Look.ink2)
                }
            case .slow: Label("Looking for \(computer.name)…", systemImage: "wifi").font(.footnote).foregroundStyle(Look.ink2)
            default: EmptyView()
            }
        }
        .listRowBackground(Color.clear)
    }
}

/// Before the watch knows a computer: the iPhone introduces them, once.
private struct Welcome: View {
    @Environment(Model.self) private var model

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                if model.joining == .asking || model.joining == .no {
                    ProgressView()
                    Text("Signing in with your iPhone…")
                } else {
                    Image(systemName: "iphone.gen3").font(.title).foregroundStyle(Look.accent)
                    Text(words)
                    Button(model.joining == .out ? "Sign in" : "Try again") { Task { await model.join(again: true) } }
                }
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity)
        }
    }

    private var words: String {
        switch model.joining {
        case .noApp: "Install Crosstalk on your iPhone and pair it with your computer. Then open it here again."
        case .notPaired: "Open Crosstalk on your iPhone and pair it with your computer first."
        case .failed(let words): words
        case .out: "You're signed out on this watch. Your iPhone can sign it in again."
        default: "Bring your iPhone near and open Crosstalk on it. That's needed only once."
        }
    }
}
