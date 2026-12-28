import SwiftUI
import WatchKit

/// A new chat: whom to ask, and the first words.
struct NewChat: View {
    @Environment(Model.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("computer") private var last = ""
    @State private var starting = false
    @State private var trouble: String?
    /// Said again after it failed, it's the same chat.
    @State private var said: (text: String, agent: String, name: String)?

    private var computer: Computer? { model.computers.first { $0.id == last } ?? model.computers.first }

    var body: some View {
        NavigationStack {
            List {
                if model.computers.count > 1 {
                    Picker("Computer", selection: Binding(get: { computer?.id ?? "" }, set: { last = $0 })) {
                        ForEach(model.computers) { Text($0.name).tag($0.id) }
                    }
                }
                if starting { HStack { ProgressView().frame(width: 24); Text("Starting…") } } else {
                    if let said, trouble != nil {
                        Text(said.text).foregroundStyle(Look.ink2)
                        Button("Try again") { Task { await start(said.text, said.agent, as: said.name) } }
                    }
                    ForEach(computer.flatMap { model.lists[$0.id]?.start } ?? [], id: \.self) { agent in
                        TextFieldLink(prompt: Text("Ask \(Look.name(agent))")) {
                            HStack(spacing: 8) {
                                AgentTile(Look.agent(agent), size: 26)
                                Text("Ask \(Look.name(agent))")
                                Spacer(minLength: 0)
                                Image(systemName: "mic.fill").foregroundStyle(Look.ink2)
                            }
                        } onSubmit: { text in Task { await start(text, agent) } }
                    }
                }
                if let trouble { Text(trouble).font(.footnote).foregroundStyle(Look.danger) }
            }
            .navigationTitle("New chat")
        }
    }

    private func start(_ text: String, _ agent: String, as name: String = UUID().uuidString) async {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let computer else { return }
        said = (text, agent, name)
        starting = true
        trouble = nil
        defer { starting = false }
        do {
            let reply = try await model.ask(Asked(do: "new", text: text, as: name, agent: agent), computer.id, Done.self)
            WKInterfaceDevice.current().play(.success)
            dismiss()
            if let room = reply.value?.id { model.open(room, computer.id) }
        } catch is CancellationError {} catch {
            trouble = model.words(error, computer.id)
            WKInterfaceDevice.current().play(.failure)
        }
    }
}

/// How much of each plan is used.
struct UsageView: View {
    @Environment(Model.self) private var model

    var body: some View {
        List {
            ForEach(model.computers) { computer in
                if let usage = model.lists[computer.id]?.usage, !usage.isEmpty {
                    Section {
                        ForEach(usage, id: \.self) { plan in
                            VStack(alignment: .leading, spacing: 7) {
                                HStack(spacing: 7) {
                                    AgentTile(Look.agent(plan.agent), size: 22)
                                    Text(plan.plan ?? Look.name(plan.agent)).font(.headline).lineLimit(1)
                                }
                                ForEach(plan.limits, id: \.self) { Meter(limit: $0) }
                            }
                            .padding(.vertical, 4)
                        }
                    } header: { if model.computers.count > 1 { Text(computer.name) } }
                }
            }
        }
        .navigationTitle("Usage")
    }

    private struct Meter: View {
        let limit: Usage.Limit
        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(limit.label).lineLimit(1)
                    Spacer()
                    Text("\(limit.percent)%").monospacedDigit()
                }
                .font(.footnote)
                Gauge(value: Double(limit.percent), in: 0...100) { EmptyView() }
                    .gaugeStyle(.accessoryLinearCapacity)
                    .tint(limit.percent >= 90 ? Look.danger : limit.percent >= 70 ? Look.warn : Look.good)
                if let back = limit.back { Text("Resets \(back.date.formatted(.relative(presentation: .numeric)))").font(.caption2).foregroundStyle(Look.ink3) }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct SettingsView: View {
    @Environment(Model.self) private var model
    @State private var notices = Notices.shared
    @State private var leaving = false

    var body: some View {
        List {
            Section("Computers") {
                ForEach(model.computers) { computer in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(computer.name).font(.headline)
                        Text(how(computer)).font(.footnote).foregroundStyle(Look.ink2)
                    }
                }
                Button("Look for others") { Task { await model.join(again: true) } }.disabled(model.joining == .asking)
            }
            Section("Notifications") {
                Toggle("On this watch", isOn: Binding(get: { notices.on }, set: { on in Task { await notices.turn(on, model.computers) } }))
                if let why = notices.why { Text(why).font(.footnote).foregroundStyle(Look.ink2) }
            }
            Section {
                Button("Sign out", role: .destructive) { leaving = true }
            } footer: {
                Text("Crosstalk \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
            }
        }
        .navigationTitle("Settings")
        .confirmationDialog("Sign this watch out? Your chats stay on your computers.", isPresented: $leaving, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
        }
    }

    private func how(_ computer: Computer) -> String {
        switch model.reach[computer.id] {
        case .fine(.alone): "Reached on its own"
        case .fine(.phone): computer.door == nil ? "Through your iPhone. To use it anywhere, turn on “Works without the iPhone” in the iPhone app: Settings, This device, Apple Watch." : "Through your iPhone. It doesn't answer on its own yet."
        case .trouble(let words): words
        default: computer.door == nil ? "Only near your iPhone" : "Works without the iPhone"
        }
    }
}
