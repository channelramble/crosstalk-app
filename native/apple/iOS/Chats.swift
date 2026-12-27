import CrosstalkKit
import SwiftUI

struct Chats: View {
    @ObservedObject var hub: Hub
    let list: ChatList
    let sidebar: Bool
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var query = ""
    @FocusState private var searching: Bool

    var body: some View {
        List {
            ForEach(list.sections) { section in
                Section {
                    if !section.folded {
                        ForEach(section.rows) { row in
                            Button {
                                hub.act(row.act)
                            } label: {
                                ChatLabel(row: row, hub: hub)
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(background(selected: sidebar && row.selected))
                            .accessibilityElement(children: .combine)
                            .accessibilityAddTraits(sidebar && row.selected ? [.isSelected] : [])
                            .contextMenu { Actions(items: row.menu) { hub.act($0) } }
                            .swipeActions(edge: .leading, allowsFullSwipe: false) {
                                Actions(items: row.swipe.start) { hub.act($0) }.tint(.orange)
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Actions(items: row.swipe.end) { hub.act($0) }.tint(.indigo)
                            }
                        }
                    }
                } header: {
                    if !section.title.isEmpty {
                        if let act = section.act, !act.isEmpty {
                            Button { hub.act(act) } label: {
                                HStack {
                                    Text(section.title)
                                    Image(systemName: section.folded ? "chevron.forward" : "chevron.down")
                                        .font(.caption2.bold())
                                }
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(hub.themeColor("ink") ?? Color.primary)
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityValue(section.folded ? "Collapsed" : "Expanded")
                        } else {
                            Text(section.title)
                                .foregroundStyle(hub.themeColor("ink") ?? Color.primary)
                                .accessibilityAddTraits(.isHeader)
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(hub.themeColor("page") == nil ? .automatic : .hidden)
        .background {
            if let page = hub.themeColor("page") { page.ignoresSafeArea(.container) }
        }
        .overlay {
            if list.sections.isEmpty {
                ContentUnavailableView(list.empty, systemImage: "bubble.left.and.bubble.right")
            }
        }
        .navigationTitle("Chats")
        .modifier(SidebarBackdrop(color: sidebar ? hub.themeColor("page") : nil))
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: textSize.isAccessibilitySize ? nil : Text(list.search?.label ?? "Search chats"))
        .searchFocused($searching)
        .onChange(of: hub.searchRequests) { _, _ in searching = true }
        .onChange(of: list.search?.value, initial: true) { _, value in
            if !searching, let value, query != value { query = value }
        }
        .onChange(of: query) { _, value in
            if let search = list.search, search.value != value { hub.act(search.act, value: value) }
        }
        .refreshable { hub.act("chats.refresh") }
        .toolbar(removing: sidebar && hub.chrome?.screen.modal == true ? .sidebarToggle : nil)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Menu {
                    Actions(items: list.machines, pick: navigate)
                    if sidebar, hub.selectedRoom != nil {
                        Button("Open chat in new window", systemImage: "plus.rectangle.on.rectangle") { hub.openSelectedWindow() }
                    }
                    if sidebar, !list.foot.isEmpty {
                        Divider()
                        Actions(items: list.foot, pick: navigate)
                    }
                } label: {
                    Label("Workspace and settings", systemImage: "ellipsis.circle")
                }
                .accessibilityLabel("Workspace and settings")
            }
            if let first = list.new.first {
                ToolbarItem(placement: .topBarTrailing) {
                    if list.new.count == 1 && first.items?.isEmpty != false {
                        Button(action: { navigate(first.act) }) {
                            Label(first.label, systemImage: "square.and.pencil")
                        }
                        .disabled(first.off == true)
                    } else {
                        Menu {
                            Actions(items: list.new, pick: navigate)
                        } label: {
                            Label("New chat", systemImage: "square.and.pencil")
                        }
                    }
                }
            }
            if sidebar && hub.chrome?.screen.modal == true {
                // The system toggle sits outside the disabled list. Keep its
                // position while a sheet is open, without a live target behind it.
                ToolbarItem(placement: .topBarTrailing) {
                    Image(systemName: "sidebar.left")
                        .accessibilityHidden(true)
                }
            }
        }
    }

    private func navigate(_ act: String) {
        hub.act(act)
    }

    private func background(selected: Bool) -> Color {
        if selected { return (hub.themeColor("accent") ?? Color.accentColor).opacity(0.15) }
        return hub.themeColor("panel") ?? Color(uiColor: .secondarySystemGroupedBackground)
    }
}

private struct SidebarBackdrop: ViewModifier {
    let color: Color?

    @ViewBuilder func body(content: Content) -> some View {
        if let color {
            content.toolbarBackground(color, for: .navigationBar)
                .toolbarBackground(.visible, for: .navigationBar)
        } else { content }
    }
}

private struct ChatLabel: View {
    let row: Row
    let hub: Hub
    @Environment(\.dynamicTypeSize) private var typeSize

    @Environment(\.colorSchemeContrast) private var contrast

    private var secondaryText: Color {
        contrast == .increased ? .primary : hub.themeColor("ink2") ?? Color.primary.opacity(0.72)
    }

    private var state: Color {
        switch row.state {
        case "working": .green
        case "waiting": .orange
        case "queued": .indigo
        case "error": hub.themeColor("danger") ?? .red
        default: .clear
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            if !typeSize.isAccessibilitySize {
                AgentAvatar(row: row, size: 44)
                    .overlay(alignment: .bottomTrailing) {
                        if row.state != "idle" {
                            Circle().fill(state).frame(width: 12, height: 12)
                                .overlay(Circle().stroke(hub.themeColor("panel") ?? Color(uiColor: .secondarySystemGroupedBackground), lineWidth: 2))
                        }
                    }
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(row.title)
                        .font(.body.weight(.semibold))
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    Spacer(minLength: 0)
                    if !typeSize.isAccessibilitySize && row.time != row.line {
                        Text(row.time).font(.caption)
                            .foregroundStyle(secondaryText)
                            .fontWeight(row.unread ? .semibold : .regular)
                            .fixedSize()
                    }
                }
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text(row.line)
                        .font(.subheadline)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                        .foregroundStyle(secondaryText)
                    Spacer(minLength: 0)
                    if row.unread {
                        if row.count > 0 {
                            Text(row.count, format: .number)
                                .font(.caption2.weight(.bold))
                                .padding(.horizontal, 6).frame(minHeight: 18)
                                .foregroundStyle(.white)
                                .background(Color.accentColor, in: Capsule())
                        } else { Circle().fill(Color.accentColor).frame(width: 9, height: 9) }
                    } else if row.pinned {
                        Image(systemName: "pin.fill").font(.caption2)
                            .foregroundStyle(.secondary).accessibilityLabel("Pinned")
                    }
                }
            }
        }
        .foregroundStyle(hub.themeColor("ink") ?? Color.primary)
        .contentShape(Rectangle())
        .padding(.vertical, 5)
        .accessibilityValue([row.unread ? "Unread" : "", row.stateWords].filter { !$0.isEmpty }.joined(separator: ", "))
    }
}

/// Recursive native menus share the same action IDs as the page's controls.
struct Actions: View {
    let items: [Item]
    var shortcuts = false
    var covered = false
    let pick: (String) -> Void

    var body: some View {
        ForEach(items) { item in
            if let children = item.items, !children.isEmpty {
                Menu {
                    Actions(items: children, shortcuts: shortcuts, covered: covered, pick: pick)
                } label: {
                    Label { Text(item.label) } icon: { ActionSymbol(item) }
                }.disabled(!covered && item.off == true)
            } else {
                Button(role: role(item.role)) { pick(item.act) } label: {
                    if item.on == true { Label(item.label, systemImage: "checkmark") }
                    else if item.symbolName == "circle.dashed", item.icon?.path == nil { Text(item.label) }
                    else { Label { Text(item.label) } icon: { ActionSymbol(item) } }
                }
                .disabled(!covered && item.off == true)
                .keyboardShortcut(shortcuts ? item.shortcut : nil)
                .accessibilityHint(item.hint ?? "")
            }
        }
    }
}

struct TabletCommands: Commands {
    @FocusedObject private var hub: Hub?

    var body: some Commands {
        CommandMenu("Crosstalk") {
            if let hub, hub.canUseWebShortcuts {
                Button("New Chat") { hub.act("chat.new") }.keyboardShortcut("n", modifiers: .command)
                Button("Search Chats") { hub.act("focus.search") }.keyboardShortcut("k", modifiers: .command)
            } else if let hub, hub.look?.mode != "web", hub.ready, hub.error == nil, !hub.repairing,
                      let bar = hub.chrome, !bar.screen.modal, bar.screen.id != "terminal" {
                ForEach(bar.commands) { group in
                    Section(group.label) {
                        Actions(items: group.items, shortcuts: true) { hub.act($0) }
                    }
                }
            }
        }
    }
}
