import SwiftUI
import WatchKit

/// What an agent waits for: your OK, or an answer.
struct RequestCard: View {
    let request: Request
    let computer: String
    let answered: () -> Void
    @Environment(Model.self) private var model
    @State private var chosen: [String: [String]] = [:]
    @State private var busy = false
    @State private var trouble: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(request.questions == nil ? "Needs your OK" : "Asks you", systemImage: request.questions == nil ? "hand.raised.fill" : "questionmark.bubble.fill")
                .font(.headline).foregroundStyle(Look.warn)
            if let questions = request.questions { answer(questions) } else { approve }
            if let trouble { Text(trouble).font(.footnote).foregroundStyle(Look.danger) }
        }
        .padding(10)
        .background(Look.warn.opacity(0.13), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Look.warn.opacity(0.35)) }
        .disabled(busy)
        .onAppear { for q in request.questions ?? [] { if let first = q.first, chosen[q.id] == nil { chosen[q.id] = [first] } } }
    }

    @ViewBuilder private var approve: some View {
        Text(request.who).font(.footnote).foregroundStyle(Look.ink2)
        if request.kind == "command" { CodeBlock(request.title) } else { Text(request.title) }
        if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(Look.ink2) }
        if request.elsewhere == true {
            Text("There's more to it than a watch can show. Approve it on your iPhone or computer.").font(.footnote).foregroundStyle(Look.ink2)
        } else {
            Button { decide("approve") } label: { Text("Approve").fontWeight(.semibold).foregroundStyle(.black).frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent).tint(Look.ink)
        }
        Button { decide("deny") } label: { Text("Deny").frame(maxWidth: .infinity) }.buttonStyle(.bordered).tint(Look.danger)
        if let always = request.always, request.elsewhere != true {
            Button { decide("approve_always") } label: { Text(Words.inline(always)).font(.footnote).frame(maxWidth: .infinity) }
                .buttonStyle(.bordered)
        }
    }

    /// The card's words without the command said again.
    private var detail: String {
        request.detail.components(separatedBy: "\n").filter { $0.trimmingCharacters(in: .whitespaces) != request.title.trimmingCharacters(in: .whitespaces) }
            .joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @ViewBuilder private func answer(_ questions: [Request.Question]) -> some View {
        ForEach(questions) { q in
            VStack(alignment: .leading, spacing: 6) {
                Text(Words.inline(q.question)).font(.body.weight(.medium))
                if request.elsewhere != true {
                    ForEach(q.options, id: \.self) { option in
                        let on = chosen[q.id]?.contains(option.label) == true
                        Button { choose(option.label, q) } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 7) {
                                Image(systemName: on ? (q.several ? "checkmark.square.fill" : "checkmark.circle.fill") : (q.several ? "square" : "circle")).foregroundStyle(on ? Look.accent : Look.ink3)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(option.label)
                                    if !option.about.isEmpty { Text(option.about).font(.footnote).foregroundStyle(Look.ink2) }
                                }
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).padding(.vertical, 3)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                    if q.other || q.options.isEmpty {
                        let own = chosen[q.id]?.first { said in !q.options.contains { $0.label == said } }
                        TextFieldLink(prompt: Text(q.header)) { Label(own ?? "Say it yourself", systemImage: "mic.fill").lineLimit(2) } onSubmit: { text in
                            let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !text.isEmpty { chosen[q.id] = (q.several ? (chosen[q.id] ?? []).filter { said in q.options.contains { $0.label == said } } : []) + [text] }
                        }
                    }
                }
            }
        }
        if request.elsewhere == true {
            Text("Answer it on your iPhone or computer.").font(.footnote).foregroundStyle(Look.ink2)
        } else {
            Button { decide("approve") } label: { Text("Send answer").fontWeight(.semibold).foregroundStyle(.black).frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent).tint(Look.ink)
                .disabled(questions.contains { chosen[$0.id]?.isEmpty != false })
        }
        Button { decide("deny") } label: { Text("Skip").frame(maxWidth: .infinity) }.buttonStyle(.bordered)
    }

    private func choose(_ label: String, _ q: Request.Question) {
        guard q.several else { chosen[q.id] = [label]; return }
        var now = chosen[q.id] ?? []
        if let at = now.firstIndex(of: label) { now.remove(at: at) } else { now.append(label) }
        chosen[q.id] = now
    }

    private func decide(_ decision: String) {
        busy = true
        trouble = nil
        Task {
            defer { busy = false }
            do {
                _ = try await model.ask(Asked(do: "decide", id: request.id, decision: decision, answers: request.questions == nil || decision == "deny" ? nil : chosen), computer, Done.self)
                WKInterfaceDevice.current().play(.success)
                answered()
            } catch is CancellationError {} catch {
                trouble = model.words(error, computer)
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}
