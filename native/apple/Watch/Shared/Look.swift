import SwiftUI

/// The web app's black look (web/src/styles.css): a watch's screen is always black, so it has only this one.
enum Look {
    static let ink = Color(tile: 0xF5F5F7), ink2 = Color(tile: 0xA1A1A6), ink3 = Color(tile: 0x7E7E83)
    static let accent = Color(tile: 0x3D95FF), good = Color(tile: 0x3EC468), warn = Color(tile: 0xFFA73A), danger = Color(tile: 0xFF5A5F)
    static let raised = Color(tile: 0x1F1F23), code = Color(tile: 0x161619)

    static func agent(_ name: String?) -> AgentTile.Agent { name.flatMap(AgentTile.Agent.init(rawValue:)) ?? .other }
    static func name(_ agent: String) -> String { ["claude": "Claude Code", "codex": "Codex"][agent] ?? agent.capitalized }
}

/// A chat's picture: its agent's tile, or a group's first two.
struct Avatar: View {
    let agents: [String]
    let size: CGFloat
    var body: some View {
        ZStack {
            if agents.count > 1 {
                let part = size * 0.7, step = size * 0.15
                AgentTile(Look.agent(agents[1]), size: part).offset(x: step, y: -step)
                AgentTile(Look.agent(agents[0]), size: part)
                    .background { RoundedRectangle(cornerRadius: part * 0.3 + 1.5, style: .continuous).fill(.black).padding(-1.5) }
                    .offset(x: -step, y: step)
            } else { AgentTile(Look.agent(agents.first), size: size) }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension ChatRow {
    var tint: Color {
        switch state {
        case .needs: Look.warn
        case .error: Look.danger
        case .busy, .helpers, .waiting: Look.ink2
        case nil: Look.ink3
        }
    }

    /// What the web app's list says about it (web/src/chatList.ts, rowStateWords), as short as a watch needs it.
    func words(_ now: Date) -> String {
        switch state {
        case .needs:
            let count = asks ?? 1, questions = questions ?? 0
            if count > 1 { return questions == count ? "\(count) questions" : "Needs your OK · \(count)" }
            return questions > 0 ? "Has a question" : "Needs your OK"
        case .error: return "Failed"
        case .busy:
            let worked = since.map { Self.worked(now.timeIntervalSince($0.date)) } ?? ""
            return worked.isEmpty ? "Working" : "Working · " + worked
        case .helpers: return (helpers ?? 1) == 1 ? "1 helper working" : "\(helpers ?? 1) helpers working"
        case .waiting: return back.map { "Back at " + $0.date.formatted(date: Calendar.current.isDate($0.date, inSameDayAs: now) ? .omitted : .abbreviated, time: .shortened) } ?? "Back soon"
        case nil: return [who ?? folder, Self.ago(now.timeIntervalSince(at.date))].compactMap(\.self).joined(separator: " · ")
        }
    }

    static func ago(_ seconds: TimeInterval) -> String {
        if seconds < 45 { return "just now" }
        let (n, unit) = seconds < 3600 ? (seconds / 60, "m") : seconds < 86400 ? (seconds / 3600, "h") : (seconds / 86400, "d")
        return "\(Int(n.rounded()))\(unit) ago"
    }

    private static func worked(_ seconds: TimeInterval) -> String {
        let minutes = Int(seconds / 60), hours = minutes / 60
        if minutes < 1 { return "" }
        return [hours > 0 ? "\(hours)h" : "", minutes % 60 > 0 || hours == 0 ? "\(minutes % 60)m" : ""].filter { !$0.isEmpty }.joined(separator: " ")
    }
}

/// The mark before a chat's words: a dot when something waits for you or went wrong, a turning ring while it works.
struct StateMark: View {
    let state: ChatRow.State?
    var size: CGFloat = 8
    @State private var turned = false
    @Environment(\.accessibilityReduceMotion) private var calm
    /// The wrist is down: the screen shows a still picture.
    @Environment(\.isLuminanceReduced) private var dimmed
    private var still: Bool { calm || dimmed }

    var body: some View {
        switch state {
        case .needs: Circle().fill(Look.warn).frame(width: size, height: size)
        case .error: Circle().fill(Look.danger).frame(width: size, height: size)
        case .busy, .helpers:
            Circle().trim(from: 0, to: 0.72).stroke(Look.accent, style: .init(lineWidth: size / 5, lineCap: .round))
                .frame(width: size, height: size)
                .rotationEffect(.degrees(turned ? 360 : 0))
                .animation(still ? nil : .linear(duration: 1).repeatForever(autoreverses: false), value: turned)
                .onAppear { turned = !still }
                .onChange(of: still) { turned = !still }
        case .waiting: Circle().stroke(Look.ink3, lineWidth: size / 5).frame(width: size, height: size)
        case nil: EmptyView()
        }
    }
}
