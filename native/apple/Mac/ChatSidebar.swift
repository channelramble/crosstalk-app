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
                            ChatRow(row: row, textScale: textScale)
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
                    if let act = section.act, !act.isEmpty {
                        Button { hub.act(act) } label: {
                            HStack(spacing: 5) {
                                Text(section.title).font(.system(size: 11 * textScale, weight: .semibold))
                                Image(systemName: section.folded ? "chevron.forward" : "chevron.down")
                                    .font(.system(size: 9, weight: .bold))
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityValue(section.folded ? "Collapsed" : "Expanded")
                    } else {
                        Text(section.title)
                            .font(.system(size: 11 * textScale, weight: .semibold))
                            .foregroundStyle(hub.color("ink") ?? Color.primary)
                            .accessibilityAddTraits(.isHeader)
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(highContrast || hub.color("panel") != nil ? .hidden : .automatic)
        .overlay {
            if list.sections.isEmpty {
                ContentUnavailableView(list.empty, systemImage: "bubble.left.and.bubble.right")
            }
        }
    }
}

private struct ChatRow: View {
    let row: Row
    let textScale: Double

    var body: some View {
        HStack(spacing: 10) {
            AgentAvatar(row: row, size: 35)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 4) {
                    Text(row.title)
                        .font(.system(size: 13 * textScale, weight: row.unread ? .bold : .semibold))
                        .lineLimit(textScale > 1.25 ? 2 : 1)
                    Spacer(minLength: 2)
                    if row.time != row.line, textScale < 1.5 {
                        Text(row.time).font(.system(size: 10 * textScale)).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                HStack(spacing: 5) {
                    stateIcon
                    Text(row.line).font(.system(size: 12 * textScale)).foregroundStyle(.secondary)
                        .lineLimit(textScale > 1.25 ? 2 : 1)
                    Spacer(minLength: 0)
                    if row.count > 0 {
                        Text(String(row.count))
                            .font(.system(size: 10 * textScale, weight: .bold))
                            .foregroundStyle(row.state == "waiting" ? Color.black : Color.white)
                            .padding(.horizontal, 5)
                            .frame(minHeight: 15)
                            .background(row.state == "waiting" ? Color.orange : Color.indigo, in: Capsule())
                    } else if row.unread {
                        Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                    } else if row.pinned {
                        Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(.vertical, 7)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text([row.title, row.line, row.time != row.line ? row.time : ""].filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityValue(Text([row.unread ? "Unread" : "", row.pinned ? "Pinned" : "",
                                  row.count > 0 ? "\(row.count) pending" : ""].filter { !$0.isEmpty }.joined(separator: ", ")))
        .help(row.line)
    }

    @ViewBuilder private var stateIcon: some View {
        switch row.state {
        case "working": Image(systemName: "waveform").foregroundStyle(.green)
        case "waiting": Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
        case "queued": Image(systemName: "clock").foregroundStyle(.indigo)
        case "error": Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
        default: EmptyView()
        }
    }
}
