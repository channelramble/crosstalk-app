import CrosstalkKit
import SwiftUI
import WebKit

@main
struct CrosstalkApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    var body: some Scene {
        WindowGroup(for: WorkspaceRoute.self) { $route in
            Workspace(destination: route)
                #if CT_PREVIEW
                .modifier(PreviewAccessibility())
                #endif
        }
            .commands { TabletCommands() }
    }
}

private struct Workspace: View {
    let destination: WorkspaceRoute?
    @Environment(\.openWindow) private var openWindow
    @Environment(\.scenePhase) private var phase
    @SceneStorage("last-chat") private var previous = ""
    @State private var didRestore = false
    @State private var draft: SharedInbox.Draft?
    @State private var pageFrame = CGRect.null
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var create = false
    @State private var wantsNewChat = false
    @State private var offeredDrafts = Set<UUID>()
    #if CT_PREVIEW
    @StateObject private var hub = Preview.makeHub()
    #else
    @StateObject private var hub = Hub(dialogs: true)
    #endif
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @ScaledMetric(relativeTo: .body) private var scaledBody: Double = 14
    private var textScale: Double { scaledBody / 14 }
    @StateObject private var pages = PageOwner()
    @State private var alert: AlertRequest?
    @State private var menu: MenuRequest?
    @State private var text = ""
    @State private var resource: SharedResource?

    private var native: Bool { hub.look?.mode != "web" && hub.ready }
    private var covered: Bool {
        native && hub.paired && !hub.repairing && hub.list != nil &&
            hub.chrome?.screen.modal == true && hub.chrome?.screen.id != "dialog"
    }

    private var appearanceKey: String {
        "\(scheme)-\(contrast)-\(reduceMotion)-\(reduceTransparency)-\(textScale)"
    }

    private func receiveDraft() {
        #if !CT_PREVIEW
        guard phase == .active, hub.ready, !hub.repairing, draft == nil, resource == nil else { return }
        if wantsNewChat { presentNewChat(); return }
        guard let next = SharedInbox.pending().first(where: { !offeredDrafts.contains($0.id) && Extensions.claim($0) }) else { return }
        if next.newChat { next.remove(); Extensions.release(next.id); presentNewChat() }
        else { offeredDrafts.insert(next.id); draft = next }
        #endif
    }

    private func presentNewChat() {
        wantsNewChat = true
        guard hub.ready else { return }
        if hub.look?.mode == "web" {
            hub.act("chat.new")
            wantsNewChat = false
        } else if let list = hub.list, !list.new.isEmpty {
            wantsNewChat = false
            create = true
        }
    }

    private func updateWorkspace() {
        #if !CT_PREVIEW
        guard let list = hub.list else { return }
        Extensions.publish(list, active: phase == .active)
        receiveDraft()
        if !hub.canRestoreChat { didRestore = true }
        if !didRestore {
            let rows = list.sections.flatMap(\.rows)
            guard !rows.isEmpty else { return }
            if !previous.isEmpty {
                // A restored iPad scene can have navigated away from its original opening route.
                // The first snapshot may only contain the home computer's chats.
                for row in rows {
                    guard let room = row.room, let machine = row.machine,
                          WorkspaceRoute(room: room, machine: machine).digest == previous else { continue }
                    didRestore = true
                    hub.restoreRoom(room, machine: machine)
                    return
                }
                return
            } else if let destination {
                didRestore = true
                hub.restoreRoom(destination.room, machine: destination.machine)
                return
            }
            didRestore = true
        }
        if let room = hub.selectedRoom {
            previous = WorkspaceRoute(room: room, machine: hub.selectedMachine).digest
        } else if didRestore && hub.chrome?.screen.id == "home" { previous = "" }
        #endif
    }

    private func installDialogs() {
        let open = openWindow
        hub.onWindow = { [weak hub] room, machine in
            if UIDevice.current.userInterfaceIdiom == .pad { open(value: WorkspaceRoute(room: room, machine: machine)) }
            else { hub?.go(room: room, machine: machine) }
        }
        let alert = $alert, menu = $menu, text = $text, resource = $resource
        hub.onResource = { item in
            guard resource.wrappedValue == nil else { item.finish(); return }
            resource.wrappedValue = item
        }
        hub.onAlert = { [weak hub = hub] request in
            if alert.wrappedValue != nil || menu.wrappedValue != nil {
                hub?.reply(request.id, value: nil)
                return
            }
            text.wrappedValue = request.field?.value ?? ""
            alert.wrappedValue = request
        }
        hub.onMenu = { [weak hub = hub] request in
            if alert.wrappedValue != nil || menu.wrappedValue != nil {
                hub?.reply(request.id, value: nil)
                return
            }
            menu.wrappedValue = request
        }
    }

    @ViewBuilder private var contents: some View {
        if !hub.paired || hub.repairing { PairScreen(hub: hub) }
        else if native, let list = hub.list {
            if widthClass == .regular {
                NavigationSplitView(columnVisibility: Binding(get: { columns }, set: { next in
                    if hub.chrome?.screen.modal != true { columns = next }
                })) {
                    Chats(hub: hub, list: list, sidebar: true)
                        .navigationSplitViewColumnWidth(min: 296, ideal: 350, max: 450)
                        .allowsHitTesting(hub.chrome?.screen.modal != true)
                        .accessibilityHidden(hub.chrome?.screen.modal == true)
                } detail: {
                    Conversation(hub: hub, pageFrame: $pageFrame)
                        .toolbar(removing: hub.chrome?.screen.modal == true ? .sidebarToggle : nil)
                        .toolbar {
                            if columns == .detailOnly && hub.chrome?.screen.modal == true {
                                ToolbarItem(placement: .topBarLeading) {
                                    Image(systemName: "sidebar.left")
                                        .accessibilityHidden(true)
                                }
                            }
                        }
                }
                .navigationSplitViewStyle(.balanced)
            } else {
                PhoneWorkspace(hub: hub, list: list, pageFrame: $pageFrame)
            }
        } else {
            Page(hub: hub, edgeToEdge: hub.look?.mode == "web")
                .ignoresSafeArea(.container, edges: hub.look?.mode == "web" ? .bottom : [])
        }
    }

    private var workspace: some View {
        contents
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay {
            if covered {
                let back = hub.chrome?.back
                GeometryReader { geometry in
                    let bounds = geometry.frame(in: .global)
                    let hole = pageFrame.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
                    let shade = SheetShade(page: hole)
                    shade.fill(.black.opacity(0.30), style: FillStyle(eoFill: true))
                        .contentShape(shade, eoFill: true)
                        .onTapGesture {
                            guard covered, let back, hub.chrome?.back?.act == back.act else { return }
                            hub.act(back.act)
                        }
                        .accessibilityHidden(true)
                }
                .ignoresSafeArea()
            }
        }
        .background {
            if hub.paired {
                Page(hub: hub, edgeToEdge: false, standby: true)
                    .overlay(hub.themeColor("page") ?? Color(uiColor: .systemGroupedBackground))
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .environmentObject(pages)
        .modifier(ConnectionPanel(hub, notes: !(native && hub.list != nil)))
        .sheet(item: $resource) { item in
            ResourceSheet(item: item).ignoresSafeArea().onDisappear { item.finish() }
        }
    }

    private var linkedWorkspace: some View {
        workspace
        .sheet(item: $draft, onDismiss: receiveDraft) { item in
            DraftChooser(draft: item, hub: hub)
                .onDisappear { Extensions.release(item.id) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .incomingDraft)) { _ in receiveDraft() }
        .onChange(of: phase) { _, next in
            #if !CT_PREVIEW
            if next == .background { offeredDrafts.removeAll() }
            if next == .active { Notifications.resume() }
            #endif
            receiveDraft()
        }
        .onChange(of: hub.ready) { _, _ in receiveDraft() }
        .onChange(of: hub.look?.mode) { _, _ in receiveDraft() }
        .onChange(of: hub.list?.rev, initial: true) { _, _ in updateWorkspace() }
        .onOpenURL { url in
            if url.absoluteString == "crosstalk://compose" { presentNewChat() }
            else { hub.openLink(url) }
        }
        // The chat that's open on the watch.
        .onContinueUserActivity("app.crosstalk.chat") { activity in
            guard let room = activity.userInfo?["room"] as? String, let machine = activity.userInfo?["machine"] as? String else { return }
            var link = URLComponents(string: "crosstalk://room/" + room)
            link?.queryItems = [URLQueryItem(name: "machine", value: machine)]
            if let url = link?.url { hub.openLink(url) }
        }
        .confirmationDialog("New chat", isPresented: $create) {
            if let list = hub.list { Actions(items: list.new) { hub.act($0) } }
        }
        .focusedSceneObject(hub)
        .onAppear(perform: installDialogs)
        .onChange(of: appearanceKey, initial: true) { _, _ in
            hub.updateAppearance(dark: scheme == .dark, highContrast: contrast == .increased,
                                 reduceMotion: reduceMotion, reduceTransparency: reduceTransparency, textScale: textScale)
        }
        .onChange(of: hub.paired) { _, paired in
            if !paired {
                alert = nil; menu = nil; text = ""; resource?.finish(); resource = nil
                previous = ""; didRestore = false; draft = nil
                #if !CT_PREVIEW
                Extensions.clear()
                #endif
            }
        }
        #if CT_PREVIEW
        .task { await Preview.run(hub) }
        #endif
        .tint(hub.themeColor("accent"))
        .preferredColorScheme(hub.look?.mode == "theme" ? (hub.look?.scheme == "dark" ? .dark : .light) : nil)
    }

    private var showsAlert: Binding<Bool> {
        Binding(get: { alert != nil }, set: { if !$0 { alert = nil } })
    }

    private var showsMenu: Binding<Bool> {
        Binding(get: { menu != nil }, set: { if !$0 { menu = nil } })
    }

    var body: some View {
        linkedWorkspace
        .alert(alert?.title ?? "", isPresented: showsAlert, presenting: alert) { request in
            if let field = request.field { TextField(field.label ?? "", text: $text) }
            ForEach(request.buttons) { button in
                Button(button.label, role: role(button.role)) {
                    hub.reply(request.id, value: ["button":button.id, "text":text])
                    text = ""
                }
            }
        } message: { request in Text(request.body) }
        .confirmationDialog("Choose an action", isPresented: showsMenu, presenting: menu) { request in
            ForEach(request.items) { item in
                Button(item.label, role: role(item.role)) { hub.reply(request.id, value: item.act) }
                    .disabled(item.off == true)
            }
            Button("Cancel", role: .cancel) { hub.reply(request.id, value: nil) }
        }
    }
}

/// WebKit shades the document itself, including the home-indicator inset
/// below its SwiftUI slot. Only the native controls outside that area need
/// a backdrop. The same even-odd shape controls drawing and hit testing.
private struct SheetShade: Shape {
    let page: CGRect

    func path(in rect: CGRect) -> Path {
        var path = Path(rect)
        if !page.isEmpty {
            let visible = CGRect(x: page.minX, y: page.minY, width: page.width,
                                 height: max(0, rect.maxY - page.minY)).intersection(rect)
            if !visible.isEmpty { path.addRect(visible) }
        }
        return path
    }
}

func role(_ role: String?) -> ButtonRole? {
    switch role {
    case "danger": .destructive
    case "cancel": .cancel
    default: nil
    }
}

extension Color {
    init?(hex: String?) {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let value = Int(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: Double(value >> 16) / 255, green: Double((value >> 8) & 255) / 255, blue: Double(value & 255) / 255)
    }
}

/// The page's colours as a value: a view that holds them is drawn again when they change. One that holds only the hub isn't.
struct Paint: Equatable {
    var mode = "", scheme = ""
    var colors: [String: String] = [:]

    subscript(_ key: String) -> Color? { mode == "theme" ? Color(hex: colors[key]) : nil }

    /// What a chat's state is shown in, the same in every Crosstalk app: orange needs you, red failed, blue works,
    /// grey waits, green is ready.
    func state(_ state: String?) -> Color {
        switch state {
        case "waiting": self["warn"] ?? .orange
        case "error": self["danger"] ?? .red
        case "working": self["accent"] ?? .accentColor
        case "queued": self["ink3"] ?? .secondary
        default: self["good"] ?? .green
        }
    }
}

extension Hub {
    var paint: Paint { look.map { Paint(mode: $0.mode, scheme: $0.scheme, colors: $0.colors) } ?? Paint() }
    func themeColor(_ key: String) -> Color? { paint[key] }
}

private struct PairScreen: View {
    @ObservedObject var hub: Hub
    @State private var device = UIDevice.current.name
    @FocusState private var field: Field?
    private enum Field { case name, address, code }
    private var isLink: Bool { hub.pairingAddress.contains("#pair=") }

    private func connect() {
        guard !hub.connecting, hub.readFailed || !hub.pairingAddress.isEmpty else { return }
        field = nil
        if hub.readFailed { hub.retry(); return }
        hub.pairingName = device
        if !hub.needsSave, isLink, let url = URL(string: hub.pairingAddress) {
            hub.openLink(url)
            return
        }
        Task { await hub.pair(address: hub.pairingAddress, code: hub.pairingCode) }
    }

    var body: some View {
        NavigationStack {
            Form {
                if let ended = hub.ended {
                    Section {
                        Text(ended)
                        ForEach(hub.otherComputers, id: \.self) { url in
                            Button("Open \(hub.computer(url))") { hub.switchComputer(url) }.disabled(hub.needsSave)
                        }
                    }
                }
                Section {
                    // The keyboard covers the button on a small iPhone: its own key goes on to the next field, and connects at the last.
                    TextField("This device’s name", text: $device).autocorrectionDisabled()
                        .focused($field, equals: .name).submitLabel(.next).onSubmit { field = .address }
                    PairCode { url in hub.pairingName = device; hub.openLink(url) }
                    TextField("Computer address or pairing link", text: $hub.pairingAddress)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .privacySensitive()
                        .focused($field, equals: .address).submitLabel(isLink ? .go : .next)
                        .onSubmit { if isLink { connect() } else { field = .code } }
                    if !isLink {
                        TextField("Pairing code", text: $hub.pairingCode)
                            .textInputAutocapitalization(.characters).autocorrectionDisabled()
                            .textContentType(.oneTimeCode)
                            .focused($field, equals: .code).submitLabel(.go).onSubmit(connect)
                    }
                } header: {
                    Text("Connect to Crosstalk")
                } footer: {
                    Text("On your computer, open Crosstalk in the browser: **Settings → This device → Paired devices → Pair a new device**. Or run `crosstalk-hub pair` in a terminal there.")
                }
                .disabled(hub.connecting || hub.needsSave || hub.readFailed)
                Section {
                    Button(action: connect) {
                        if hub.connecting { ProgressView("Connecting…") }
                        else { Text(hub.readFailed ? "Try again" : hub.needsSave ? "Try saving again" : "Pair this device") }
                    }
                    .disabled(hub.connecting || (!hub.readFailed && hub.pairingAddress.isEmpty))
                    if hub.readFailed { Button("Forget the saved sign-in…", role: .destructive) { hub.requestForget() } }
                    if hub.repairing && hub.ended == nil { Button("Cancel") { hub.repair(false) }.disabled(hub.connecting) }
                    if let error = hub.error { Text(error).foregroundStyle(.red) }
                }
            }.navigationTitle("Crosstalk")
            .scrollDismissesKeyboard(.interactively)
            .disabled(hub.connecting)
        }
    }
}
