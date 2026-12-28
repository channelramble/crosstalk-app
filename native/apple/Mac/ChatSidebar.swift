import AppKit
import CrosstalkKit
import SwiftUI

struct ChatSidebar: View {
    @ObservedObject var hub: Hub
    let desktop: MacDesktop
    let textScale: Double
    let highContrast: Bool
    @State private var query = ""
    @FocusState private var searching: Bool

    var body: some View {
        VStack(spacing: 0) {
            if let list = hub.list {
                if let search = list.search {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        TextField(search.label, text: $query)
                            .textFieldStyle(.plain)
                            .focused($searching)
                            .onChange(of: hub.searchRequests) { _, _ in searching = true }
                            .onSubmit { searching = false }
                            .onChange(of: query) { _, value in
                                if value != search.value { hub.act(search.act, value: value) }
                            }
                            .onChange(of: search.value, initial: true) { _, value in
                                if !searching && value != query { query = value }
                            }
                        if !query.isEmpty {
                            Button { query = "" } label: {
                                Label("Clear search", systemImage: "xmark.circle.fill")
                            }.buttonStyle(.plain).labelStyle(.iconOnly).foregroundStyle(.secondary)
                        }
                    }
                    .font(.system(size: 13 * textScale))
                    .padding(.horizontal, 10)
                    .frame(minHeight: max(30, 18 * textScale))
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                }
                conversations(list)
                Divider().padding(.horizontal, 12)
                HStack(spacing: 14) {
                    if let current = list.machines.first(where: { $0.on == true }) ?? list.machines.first {
                        Menu {
                            NativeActions(items: list.machines, hub: hub)
                        } label: {
                            Label(current.label, systemImage: current.symbolName).lineLimit(1)
                        }
                        .menuStyle(.borderlessButton)
                        .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    ForEach(list.foot.filter { $0.act != PhoneNavigation.chats }) { item in
                        ActionControl(item: item, hub: hub)
                            .labelStyle(.iconOnly)
                            .buttonStyle(.borderless)
                            .foregroundStyle(item.on == true ? Color.accentColor : Color.primary)
                    }
                }
                .font(.body)
                .padding(.horizontal, 18)
                .frame(minHeight: 46)
            } else {
                ProgressView("Loading chats…")
            }
        }
        .background {
            if highContrast { Color(nsColor: .textBackgroundColor).ignoresSafeArea() }
            else if let panel = hub.color("panel") { panel.ignoresSafeArea() }
        }
        .foregroundStyle(highContrast ? Color(nsColor: .textColor) : hub.color("ink") ?? .primary)
        .navigationTitle("Chats")
    }

    private func conversations(_ list: ChatList) -> some View {
        let selected = list.sections.lazy.flatMap(\.rows).first(where: \.selected)?.id
        let selection = Binding<String?>(get: { selected }, set: { id in
            if let id, id != selected, let row = list.sections.lazy.flatMap(\.rows).first(where: { $0.id == id }) {
                hub.act(row.act)
            }
        })
        return List(selection: selection) {
            ForEach(list.sections) { section in
                Section {
                    if !section.folded {
                        ForEach(section.rows) { row in
                            ChatRow(row: row, hub: hub, textScale: textScale)
                                .tag(row.id)
                                .contextMenu {
                                    if let target = row.target {
                                        Button("Open in New Tab") { desktop.newWindow(tab: true, target: target) }
                                        Button("Open in New Window") { desktop.newWindow(target: target) }
                                        Divider()
                                    }
                                    NativeActions(items: row.menu, hub: hub)
                                }
                                .accessibilityActions {
                                    if let target = row.target {
                                        Button("Open in New Tab") { desktop.newWindow(tab: true, target: target) }
                                        Button("Open in New Window") { desktop.newWindow(target: target) }
                                    }
                                    NativeActions(items: row.menu, hub: hub)
                                }
                        }
                    }
                } header: {
                    heading(section)
                }
            }
        }
        .listStyle(.sidebar)
        .contentMargins(.top, 6, for: .scrollContent)
        .scrollContentBackground(highContrast || hub.color("panel") != nil ? .hidden : .automatic)
        .overlay {
            if list.sections.isEmpty {
                ContentUnavailableView(list.empty, systemImage: "bubble.left.and.bubble.right")
            }
        }
    }

    /// A section's name and how many chats it holds. Needs you is the one in colour: the same orange its chats' words have.
    @ViewBuilder private func heading(_ section: ChatSection) -> some View {
        let count = section.count ?? section.rows.count
        let ink = section.id == "needs" ? hub.stateColor("waiting") ?? .primary : hub.color("ink2") ?? .secondary
        let words = HStack(spacing: 5) {
            if section.id == "pinned" { Image(systemName: "pin").font(.system(size: 10 * textScale, weight: .semibold)).accessibilityHidden(true) }
            Text(section.title).fontWeight(.semibold)
            Text(count, format: .number).monospacedDigit().opacity(section.id == "needs" ? 1 : 0.75)
        }
        .font(.system(size: 11.5 * textScale))
        .foregroundStyle(ink)
        if let act = section.act, !act.isEmpty {
            Button { hub.act(act) } label: {
                HStack {
                    words
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(section.folded ? -90 : 0))
                }
                .padding(.trailing, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(section.title), \(count) \(count == 1 ? "chat" : "chats")")
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(section.folded ? "Collapsed" : "Expanded")
        } else {
            words.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
        }
    }
}

/// A chat: its agent's picture, its name (bold with a reply no one has read) and its state in words, in the state's colour.
private struct ChatRow: View {
    let row: Row
    let hub: Hub
    let textScale: Double
    /// On the row that's picked, in the system's strong colour, only its own white reads well.
    @Environment(\.backgroundProminence) private var prominence

    private var ink: Color? { prominence == .increased ? nil : hub.stateColor(row.state) }

    var body: some View {
        HStack(spacing: 10) {
            AgentAvatar(row: row, size: 34, ground: hub.color("panel"))
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(.system(size: 13 * textScale, weight: row.unread ? .bold : .medium))
                    .lineLimit(textScale > 1.25 ? 2 : 1)
                HStack(spacing: 5) {
                    stateMark
                    Text(row.line).font(.system(size: 11.5 * textScale))
                        .foregroundStyle(ink.map(AnyShapeStyle.init) ?? AnyShapeStyle(.secondary))
                        .lineLimit(textScale > 1.25 ? 2 : 1)
                }
            }
            Spacer(minLength: 0)
            if row.unread {
                Circle().fill(prominence == .increased ? AnyShapeStyle(.primary) : AnyShapeStyle(.tint)).frame(width: 8, height: 8)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text([row.title, row.line, row.time != row.line ? row.time : ""].filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityValue(Text([row.unread ? "Unread" : "", row.pinned ? "Pinned" : "",
                                  row.count > 0 ? "\(row.count) pending" : ""].filter { !$0.isEmpty }.joined(separator: ", ")))
        .help(row.title)
    }

    /// A dot in the state's colour, or a ring for an agent that's working (it turns) or waits for a limit.
    @ViewBuilder private var stateMark: some View {
        switch row.state {
        case "working": ProgressView().controlSize(.mini).accessibilityHidden(true)
        case "queued": Circle().strokeBorder(.secondary, lineWidth: 1.5).frame(width: 9, height: 9).accessibilityHidden(true)
        case "waiting", "error":
            Circle().fill(ink.map(AnyShapeStyle.init) ?? AnyShapeStyle(.primary)).frame(width: 7, height: 7).accessibilityHidden(true)
        default: EmptyView()
        }
    }
}
