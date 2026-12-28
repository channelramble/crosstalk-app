import SwiftUI
import WatchKit

/// The end of one chat: what was said last, what the agent does, what it waits for, and a way to answer.
struct ConversationView: View {
    let computer, room: String
    @Environment(Model.self) private var model
    @Environment(\.scenePhase) private var phase
    @State private var page: ChatPage?
    @State private var older: [ChatPage.Said] = []
    @State private var before: Int64?
    @State private var trouble: String?
    @State private var stopping = false
    @State private var quick = false
    @State private var again = 0
    @State private var goal = Goal()
    /// Follows what's said: from your own words on, and while the end is on the screen. Not for someone who scrolled up to read.
    @State private var atEnd = false
    @State private var seesEnd = true

    private var row: ChatRow? { model.lists[computer]?.chats.first { $0.id == room } }
    private var unsent: [Model.Unsent] { model.unsent[room] ?? [] }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                // Not a lazy stack: it has to know where everything is to open at the right place.
                VStack(alignment: .leading, spacing: 12) {
                    content
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 6)
            }
            .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height + $0.contentInsets.bottom - $0.visibleRect.maxY < 24 } action: { _, end in seesEnd = end }
            .onScrollPhaseChange { old, new in if new == .idle, old != .animating { atEnd = seesEnd } }
            // What you say is seen, and then what's answered.
            .onChange(of: unsent) {
                atEnd = true
                scroll("end", .bottom)
            }
            .task(id: goal) {
                // What just came has its size a moment later. A chat that opens is at its place at once.
                if goal.n > 1 { try? await Task.sleep(for: .milliseconds(60)) }
                guard goal.n > 0, !Task.isCancelled else { return }
                withAnimation(goal.n > 1 ? .default : nil) { proxy.scrollTo(goal.id, anchor: goal.anchor) }
            }
        }
        .navigationTitle { Text(page?.chat.title ?? row?.title ?? "").foregroundStyle(Look.ink) }
        .sheet(isPresented: $quick) { QuickAnswers { text in Task { await say(text) } } }
        // On the iPhone or a Mac beside it, the same chat is one tap away.
        .userActivity("app.crosstalk.chat") { activity in
            guard let at = model.computer(computer)?.url else { return }
            activity.title = page?.chat.title ?? row?.title
            activity.isEligibleForHandoff = true
            activity.addUserInfoEntries(from: ["room": room, "machine": at])
        }
        .task(id: Following(on: phase == .active, again: again)) {
            guard phase == .active else { return }
            await follow()
        }
    }
    @ViewBuilder private var content: some View {
        if let page {
            if let before { Button("Earlier messages") { Task { await earlier(before) } }.font(.footnote) }
            ForEach(older + page.messages) { Message(said: $0, group: page.chat.agents.count > 1).id($0.id) }
            ForEach(unsent) { said in
                Waiting(said: said, again: { Task { await say(said.text, as: said.id) } }, drop: { model.unsent[room]?.removeAll { $0.id == said.id } })
            }
            ForEach(page.requests) { RequestCard(request: $0, computer: computer) { again += 1 }.id($0.id) }
            if older.isEmpty, page.messages.isEmpty, unsent.isEmpty, page.requests.isEmpty {
                Text("Nothing said yet.").font(.footnote).foregroundStyle(Look.ink3)
            }
            // What waits for an answer is answered on its card. Nothing lies over what's being read.
            if page.requests.isEmpty {
                Doing(page: page)
                answers(page)
            }
        } else if trouble == nil { ProgressView().frame(maxWidth: .infinity) }
        if let trouble {
            Label(trouble, systemImage: "wifi.slash").font(.footnote).foregroundStyle(Look.warn)
        }
    }

    /// Where to scroll once what's new is laid out. Counted: the same place a second time is a new wish.
    private struct Goal: Equatable { var id = "end"; var anchor = UnitPoint.bottom; var n = 0 }
    private func scroll(_ id: String, _ anchor: UnitPoint) { goal = Goal(id: id, anchor: anchor, n: goal.n + 1) }

    private struct Following: Equatable { let on: Bool; let again: Int }

    private func answers(_ page: ChatPage) -> some View {
        HStack(spacing: 6) {
            Group {
                if page.chat.working {
                    Button { Task { await stop() } } label: { Image(systemName: "stop.fill") }.disabled(stopping).accessibilityLabel("Stop")
                } else {
                    Button { quick = true } label: { Image(systemName: "text.bubble") }.accessibilityLabel("Quick answers")
                }
            }
            .frame(width: 52)
            TextFieldLink(prompt: Text("Message")) { Label("Reply", systemImage: "mic.fill").frame(maxWidth: .infinity) } onSubmit: { text in Task { await say(text) } }
                .handGestureShortcut(.primaryAction)
        }
        .buttonStyle(.bordered)
    }

    private func follow() async {
        var rev: String?, pause = 1.0
        while !Task.isCancelled {
            do {
                let reply = try await model.ask(Asked(do: "chat", id: room, rev: rev, wait: rev == nil ? nil : 25), computer, ChatPage.self)
                rev = reply.rev
                trouble = nil
                pause = 1
                guard let next = reply.value else { continue }
                let news = page.map { old in next.requests.contains { new in !old.requests.contains { $0.id == new.id } } } ?? false
                // More was said than one page holds: what goes off its top stays on the screen.
                if let page, let first = next.messages.first { older += page.messages.filter { $0.seq < first.seq } }
                let opens = page == nil, follows = atEnd || seesEnd
                if opens { before = next.before }
                withAnimation(opens ? nil : .default) { page = next }
                if opens { show(next) } else if follows { scroll("end", .bottom) }
                if news { WKInterfaceDevice.current().play(.notification) }
                if next.chat.unread == true || !next.requests.isEmpty { _ = try? await model.ask(Asked(do: "seen", id: room), computer, Done.self) }
                Notices.shared.seen(room)
            } catch is CancellationError { return } catch {
                if case .said(_, code: "gone")? = error as? Trouble {
                    trouble = "This chat isn't there any more."
                    return
                }
                trouble = model.words(error, computer)
                rev = nil
                try? await Task.sleep(for: .seconds(pause))
                pause = min(20, pause * 2)
            }
        }
    }

    /// Opens at what's to be answered, or where the last answer starts: a small screen shows little of either.
    private func show(_ page: ChatPage) {
        if let request = page.requests.first { scroll(request.id, .top) }
        else if let last = page.messages.last, last.from == "agent", last.status != "streaming" { scroll(last.id, .top) }
        else { scroll("end", .bottom) }
    }

    private func earlier(_ seq: Int64) async {
        guard let reply = try? await model.ask(Asked(do: "chat", id: room, before: seq), computer, ChatPage.self), let page = reply.value else { return }
        older = page.messages + older
        before = page.before
    }

    private func say(_ text: String, as name: String = UUID().uuidString) async { await model.say(text, in: room, computer, as: name) }

    private func stop() async {
        stopping = true
        defer { stopping = false }
        do {
            _ = try await model.ask(Asked(do: "stop", id: room), computer, Done.self)
            WKInterfaceDevice.current().play(.stop)
        } catch {
            trouble = model.words(error, computer)
            WKInterfaceDevice.current().play(.failure)
        }
    }
}

private struct Message: View {
    let said: ChatPage.Said
    let group: Bool

    var body: some View {
        switch said.from {
        case "you":
            Text(Words.inline(said.text)).font(.body)
                .padding(.horizontal, 11).padding(.vertical, 7)
                .background(Look.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .padding(.leading, 18)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .accessibilityLabel("You: " + said.text)
        case "note":
            Text(Words.inline(said.text)).font(.footnote).foregroundStyle(Look.ink3).frame(maxWidth: .infinity, alignment: .leading)
        default:
            VStack(alignment: .leading, spacing: 4) {
                if group, let name = said.name {
                    HStack(spacing: 5) {
                        AgentTile(Look.agent(said.agent), size: 16)
                        Text(name).font(.footnote.weight(.semibold)).foregroundStyle(Look.ink2)
                    }
                }
                if said.status == "streaming", said.cut == true { Text("…").foregroundStyle(Look.ink3) }
                Words(said.text)
                if said.cut == true, said.status != "streaming" { Text("The rest is on your iPhone and computer.").font(.footnote).foregroundStyle(Look.ink3) }
                if said.status == "stopped" { Text("Stopped").font(.footnote).foregroundStyle(Look.ink3) }
                if said.status == "error" { Label("Failed", systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Look.danger) }
            }
        }
    }
}

/// Something you said that's on its way, or didn't arrive.
private struct Waiting: View {
    let said: Model.Unsent
    let again, drop: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            Text(said.text)
                .padding(.horizontal, 11).padding(.vertical, 7)
                .background(Look.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .opacity(said.failed == nil ? 0.6 : 1)
            if let failed = said.failed {
                Text("Not sent. " + failed).font(.footnote).foregroundStyle(Look.danger).multilineTextAlignment(.trailing)
                HStack {
                    Button("Discard", role: .destructive, action: drop)
                    Button("Send again", action: again)
                }
                .font(.footnote).buttonStyle(.bordered).controlSize(.small)
            }
        }
        .padding(.leading, 18)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// What the agent is at, under the last message.
private struct Doing: View {
    let page: ChatPage

    var body: some View {
        switch page.chat.status {
        case "thinking", "working", "queued", "approval":
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    StateMark(state: .busy, size: 11)
                    Text(page.chat.status == "queued" ? "Waiting its turn" : "Working")
                    if let since = page.chat.since { Text(since.date, style: .timer).monospacedDigit().foregroundStyle(Look.ink3) }
                }
                .font(.footnote.weight(.semibold)).foregroundStyle(Look.ink2)
                if let doing = page.doing { Text(doing).font(.footnote).foregroundStyle(Look.ink3).lineLimit(2) }
            }
        case "waiting":
            Text(page.chat.back.map { "Out of messages. It carries on by itself at " + $0.date.formatted(date: .omitted, time: .shortened) + "." } ?? "Out of messages. It carries on by itself.")
                .font(.footnote).foregroundStyle(Look.ink2)
        case "error" where page.messages.last?.status != "error":
            Label("Failed", systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Look.danger)
        default: EmptyView()
        }
    }
}

private struct QuickAnswers: View {
    let say: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    private let answers = ["Yes", "No", "Continue", "Looks good", "Explain that shortly", "What's left?"]

    var body: some View {
        List(answers, id: \.self) { answer in
            Button(answer) {
                say(answer)
                dismiss()
            }
        }
        .navigationTitle("Send")
    }
}
