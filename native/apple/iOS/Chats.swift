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
            // The iPad has the page's own first screen beside the list.
            if !sidebar, let agents = list.agents, !agents.isEmpty {
                AgentCards(agents: agents, hub: hub, paint: hub.paint)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 6, trailing: 16))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
            // Their names scroll along, as on the web: one that stays on top would lie over the chat beneath it.
            ForEach(list.sections) { section in
                if !section.title.isEmpty { SectionHead(section: section, hub: hub, paint: hub.paint).listRowBackground(ground).listRowSeparator(.hidden) }
                if !section.folded {
                    ForEach(section.rows) { row in
                        Button {
                            hub.act(row.act)
                        } label: {
                            ChatLabel(row: row, paint: hub.paint)
                        }
                        .buttonStyle(.plain)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        .listRowBackground(background(row))
                        .listRowSeparator(.hidden)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(sidebar && row.selected ? [.isSelected] : [])
                        .contextMenu {
                            if sidebar, let room = row.room, let machine = row.machine {
                                Button("Open in New Window", systemImage: "plus.rectangle.on.rectangle") { hub.onWindow?(room, machine) }
                                Divider()
                            }
                            Actions(items: row.menu) { hub.act($0) }
                        }
                        .swipeActions(edge: .leading, allowsFullSwipe: false) {
                            Actions(items: row.swipe.start) { hub.act($0) }.tint(.orange)
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Actions(items: row.swipe.end) { hub.act($0) }.tint(.indigo)
                        }
                    }
                }
            }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 1)
        .scrollContentBackground(.hidden)
        .background { ground.ignoresSafeArea(.container) }
        .overlay {
            if list.sections.isEmpty {
                ContentUnavailableView(list.empty, systemImage: "bubble.left.and.bubble.right")
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) { if !sidebar { ConnectionNotes(hub) } }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // As on the web: the chats themselves are right above.
            let others = list.foot.filter { $0.act != PhoneNavigation.chats }
            if sidebar, !others.isEmpty { SidebarFoot(items: others, hub: hub, paint: hub.paint) }
        }
        .navigationTitle("Chats")
        // In the bar's own row, on the left as on the web: the room below it is the chats'.
        .toolbarTitleDisplayMode(sidebar ? .automatic : .inlineLarge)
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
            if list.machines.count > 1 {
                ToolbarItem(placement: .topBarLeading) {
                    Menu { Actions(items: list.machines, pick: navigate) } label: { Label("Computers", systemImage: "desktopcomputer") }
                }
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

    private var ground: Color { hub.themeColor("page") ?? Color(uiColor: .systemBackground) }

    /// The open chat, tinted in its agent's colour (the iPad's list stays beside it).
    @ViewBuilder private func background(_ row: Row) -> some View {
        if sidebar && row.selected {
            let tint = row.mark?.color.flatMap(Color.init(hex:)) ?? hub.themeColor("accent") ?? .accentColor
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(LinearGradient(colors: [tint.opacity(0.28), tint.opacity(0.1)], startPoint: .leading, endPoint: .trailing))
                .padding(.horizontal, 8)
        } else { ground }
    }
}

/// A section's name and how many chats it holds. Needs you is the one in colour: the same orange its chats' words have.
private struct SectionHead: View {
    let section: ChatSection
    let hub: Hub
    let paint: Paint

    var body: some View {
        Group {
            if let act = section.act, !act.isEmpty {
                Button { hub.act(act) } label: {
                    HStack {
                        words
                        Spacer()
                        Image(systemName: "chevron.down").font(.footnote.weight(.semibold))
                            .foregroundStyle(paint["ink3"] ?? .secondary)
                            .rotationEffect(.degrees(section.folded ? -90 : 0))
                            .animation(.snappy(duration: 0.2), value: section.folded)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(section.folded ? "Collapsed" : "Expanded")
            } else { words.frame(maxWidth: .infinity, alignment: .leading) }
        }
        .accessibilityAddTraits(.isHeader)
        .listRowInsets(EdgeInsets(top: 20, leading: 16, bottom: 6, trailing: 16))
    }

    private var words: some View {
        let needs = section.id == "needs"
        return HStack(spacing: 6) {
            if section.id == "pinned" { Image(systemName: "pin").font(.footnote.weight(.semibold)).accessibilityHidden(true) }
            // In the largest sizes it gets a little smaller rather than broken in the middle of a word.
            Text(section.title).fontWeight(.semibold).lineLimit(1).minimumScaleFactor(0.6)
            Text(section.count ?? section.rows.count, format: .number).monospacedDigit()
                .foregroundStyle(needs ? paint.state("waiting") : paint["ink3"] ?? .secondary)
        }
        .font(.subheadline)
        .foregroundStyle(needs ? paint.state("waiting") : paint["ink2"] ?? .secondary)
    }
}

/// The agents above the chats, as on the web's first screen: whose they are, what they're doing, what's used of the plan.
private struct AgentCards: View {
    let agents: [AgentCard]
    let hub: Hub
    let paint: Paint
    @Environment(\.dynamicTypeSize) private var typeSize
    private var stacked: Bool { typeSize >= .xxxLarge || agents.count == 1 }

    var body: some View {
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        layout {
            ForEach(agents) { agent in
                Button { hub.act(agent.act) } label: { card(agent) }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityHint("Opens its accounts, limits and chats")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func card(_ agent: AgentCard) -> some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        let tint = agent.mark.color.flatMap(Color.init(hex:)) ?? .accentColor
        let ink2 = paint["ink2"] ?? .secondary
        return VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 9) {
                AgentAvatar(marks: [agent.mark], size: 32)
                VStack(alignment: .leading, spacing: 1) {
                    Text(agent.title).font(.subheadline.weight(.semibold))
                    Text(agent.busy ?? agent.line).font(.caption)
                        .foregroundStyle(agent.busy == nil ? ink2 : paint.state("working"))
                }
                .lineLimit(typeSize >= .xLarge ? 2 : 1).minimumScaleFactor(0.85)
                Spacer(minLength: 0)
            }
            if let note = agent.note { Text(note).font(.caption.weight(.medium)).foregroundStyle(paint.state("waiting")) }
            ForEach(Array(agent.limits.prefix(3).enumerated()), id: \.offset) { _, limit in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 4) {
                        Text(limit.label).foregroundStyle(ink2).lineLimit(1)
                        Spacer(minLength: 2)
                        Text("\(limit.percent)%").monospacedDigit().foregroundStyle(limit.level == "ok" ? ink2 : color(limit.level))
                    }
                    .font(.caption2)
                    GeometryReader { box in
                        Capsule().fill((paint["ink"] ?? .primary).opacity(0.12))
                        Capsule().fill(color(limit.level)).frame(width: max(4, box.size.width * CGFloat(limit.percent) / 100))
                    }
                    .frame(height: 4)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(limit.label): \(limit.percent)% used" + (limit.line.isEmpty ? "" : ", resets in \(limit.line)"))
            }
            Spacer(minLength: 0)
        }
        .foregroundStyle(paint["ink"] ?? .primary)
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background {
            shape.fill(paint["panel"] ?? Color(uiColor: .secondarySystemBackground))
            shape.fill(LinearGradient(colors: [tint.opacity(0.2), tint.opacity(0.04)], startPoint: .topLeading, endPoint: .bottomTrailing))
            shape.strokeBorder(tint.opacity(0.35), lineWidth: 1)
        }
        .contentShape(shape)
    }

    private func color(_ level: String) -> Color {
        switch level {
        case "full": paint.state("error")
        case "warn": paint.state("waiting")
        default: paint.state("working")
        }
    }
}

/// The phone's tabs, at the foot of the iPad's list.
private struct SidebarFoot: View {
    let items: [Item]
    let hub: Hub
    let paint: Paint

    var body: some View {
        HStack(spacing: 0) {
            ForEach(items) { item in
                Button { hub.act(item.act) } label: {
                    VStack(spacing: 3) {
                        ActionSymbol(item).font(.system(size: 17, weight: .medium)).symbolVariant(item.on == true ? .fill : .none).frame(height: 21)
                        Text(item.label).font(.system(size: 10, weight: .medium)).lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .foregroundStyle(item.on == true ? paint["accent"] ?? .accentColor : paint["ink"] ?? .primary)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(item.off == true)
                .accessibilityAddTraits(item.on == true ? .isSelected : [])
                .accessibilityShowsLargeContentViewer()
            }
        }
        .padding(.horizontal, 6)
        .background { Color.clear.modifier(GlassCapsule()) }
        .padding(.horizontal, 12).padding(.bottom, 8)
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

/// A chat: its agent's picture, its name (bold with a reply no one has read) and its state in words, in the state's colour.
private struct ChatLabel: View {
    let row: Row
    let paint: Paint
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorSchemeContrast) private var contrast

    private var quiet: Color { contrast == .increased ? .primary : paint["ink3"] ?? .secondary }
    private var words: Color {
        switch row.state {
        case "waiting", "error": paint.state(row.state)
        case "working": contrast == .increased ? .primary : paint["ink2"] ?? .secondary
        default: quiet
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            if !typeSize.isAccessibilitySize {
                AgentAvatar(row: row, size: 40, ground: paint["page"])
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(.body).fontWeight(row.unread ? .bold : .regular)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                HStack(spacing: 6) {
                    if row.state != "idle" { StateMark(state: row.state, paint: paint) }
                    Text(row.line).font(.subheadline).foregroundStyle(words)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                }
            }
            Spacer(minLength: 0)
            if row.unread {
                Circle().fill(paint.state("working")).frame(width: 10, height: 10).accessibilityHidden(true)
            }
        }
        .foregroundStyle(paint["ink"] ?? Color.primary)
        .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
        .contentShape(Rectangle())
        .padding(.vertical, typeSize.isAccessibilitySize ? 6 : 0)
        .accessibilityValue([row.unread ? "Unread" : "", row.stateWords].filter { !$0.isEmpty }.joined(separator: ", "))
    }
}

/// The state's colour beside its words: a dot, or a ring for an agent that's working (it turns) or waits for a limit.
struct StateMark: View {
    let state: String
    let paint: Paint
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var turned = false

    var body: some View {
        Group {
            if state == "working" || state == "queued" {
                Circle().trim(from: 0, to: state == "working" ? 0.75 : 1)
                    .stroke(paint.state(state), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .frame(width: 9, height: 9)
                    .rotationEffect(.degrees(turned ? 360 : 0))
                    .animation(turned ? .linear(duration: 1.1).repeatForever(autoreverses: false) : nil, value: turned)
                    .onAppear { turned = state == "working" && !still }
            } else { Circle().fill(paint.state(state)).frame(width: 8, height: 8) }
        }
        .accessibilityHidden(true)
    }
}

/// Recursive native menus share the same action IDs as the page's controls.
struct Actions: View {
    let items: [Item]
    var shortcuts = false
    var covered = false
    /// How wide each button in a bar is. Nothing in a menu.
    var size: CGFloat?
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
                    if let size { mark(item).frame(minWidth: size, minHeight: 44).contentShape(Rectangle()) }
                    else { mark(item) }
                }
                .disabled(!covered && item.off == true)
                .keyboardShortcut(shortcuts ? item.shortcut : nil)
                .accessibilityHint(item.hint ?? "")
            }
        }
    }

    @ViewBuilder private func mark(_ item: Item) -> some View {
        if item.on == true { Label(item.label, systemImage: "checkmark") }
        else if item.symbolName == "circle.dashed", item.icon?.path == nil { Text(item.label) }
        else { Label { Text(item.label) } icon: { ActionSymbol(item) } }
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
