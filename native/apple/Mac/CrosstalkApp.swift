import AppKit
import CrosstalkKit
import SwiftUI
import WebKit

@main
enum Start {
    @MainActor static func main() {
        if SelfUpdate.takesOver() { return }
        CrosstalkApp.main()
    }
}

struct CrosstalkApp: App {
    @NSApplicationDelegateAdaptor(MacDesktop.self) private var desktop

    var body: some Scene {
        WindowGroup(id: "workspace", for: UUID.self) { $id in
            Workspace(desktop: desktop, id: id)
                #if CT_PREVIEW
                .modifier(PreviewAccessibility())
                #endif
        }
        .defaultSize(width: 1_108, height: 752)
        .windowToolbarStyle(.unified)
        .commands { WorkspaceCommands(desktop: desktop) }
    }
}

private struct Workspace: View {
    let desktop: MacDesktop
    let id: UUID?
    @Environment(\.openWindow) private var openWindow
    @SceneStorage("chat-bookmark") private var bookmark = ""
    @State private var restore = ""
    @State private var attached = false
    @State private var window: NSWindow?
    @ScaledMetric(relativeTo: .body) private var scaledBody = 14.0
    // A standard AppKit body label is 13 points. SwiftUI's default metric can
    // stay at its baseline even when AppKit has a different reading size.
    private var textScale: Double {
        let appKit = Double(NSFont.systemFontSize) / 13
        return appKit == 1 ? scaledBody / 14 : appKit
    }
    #if CT_PREVIEW
    @StateObject private var hub = Preview.makeHub()
    #else
    @StateObject private var hub = Hub(dialogs: true)
    #endif
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var width = 0.0
    @StateObject private var files = MacFiles()

    private var appKitContrast: Bool {
        let appearance = window?.effectiveAppearance ?? NSApp.effectiveAppearance
        let match = appearance.bestMatch(from: [.aqua, .darkAqua, .accessibilityHighContrastAqua,
                                                .accessibilityHighContrastDarkAqua])
        return NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast ||
            match == .accessibilityHighContrastAqua || match == .accessibilityHighContrastDarkAqua
    }

    private var increasedContrast: Bool {
        #if CT_PREVIEW
        // High-contrast NSAppearance names are for matching only. Exercise the
        // same colors without changing the Mac's system-wide accessibility settings.
        if Preview.simulatesMacContrast { return true }
        #endif
        return contrast == .increased || appKitContrast
    }

    private var inSheet: Bool { hub.chrome?.screen.modal == true }
    private var isWeb: Bool { hub.look?.mode == "web" }

    // Construct the split and its toolbar together, before the first list arrives.
    // A page which owns the whole screen must keep all the available width.
    private var nativeColumns: Binding<NavigationSplitViewVisibility> {
        Binding {
            hub.list == nil ? .detailOnly : columns
        } set: { next in
            guard hub.list != nil, !inSheet, hub.error == nil else { return }
            columns = next
        }
    }

    private var forcedAppearance: ColorScheme? {
        guard hub.look?.mode == "theme" || isWeb else { return nil }
        return hub.look?.scheme == "dark" ? .dark : .light
    }

    private var content: some View {
        Group {
            if !hub.paired || hub.repairing {
                PairView(hub: hub)
            } else if isWeb {
                conversation
                    .ignoresSafeArea(.container, edges: .top)
                    // The page draws its own heading in a console theme. SwiftUI
                    // can restore its title item after the NSWindow was styled.
                    // Hide just that item and retain the system window buttons.
                    .toolbar(removing: .title)
                    .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
            } else {
                NavigationSplitView(columnVisibility: nativeColumns) {
                    ChatSidebar(hub: hub, desktop: desktop, textScale: textScale, highContrast: increasedContrast)
                        .toolbar(removing: hub.list == nil ? .sidebarToggle : nil)
                        .navigationSplitViewColumnWidth(min: 250, ideal: 318, max: 440)
                        .allowsHitTesting(!inSheet && hub.error == nil)
                        .accessibilityHidden(inSheet || hub.error != nil)
                        .focusable(false)
                        .overlay {
                            if inSheet || hub.error != nil {
                                Color.black.opacity(0.30).ignoresSafeArea()
                            }
                        }
                } detail: {
                    conversation
                        .background {
                            // Only this pane needs a dim backing above WebKit.
                            // Tinting the NSWindow as well darkens the translucent
                            // sidebar a second time underneath its own overlay.
                            if inSheet { Color.black.opacity(0.30).ignoresSafeArea(.container, edges: .top) }
                        }
                        .navigationTitle(hub.chrome?.screen.title ?? "Crosstalk")
                        .navigationSubtitle(hub.chrome?.screen.subtitle ?? "")
                        .toolbar(removing: hub.list == nil ? .sidebarToggle : nil)
                        .toolbar {
                            ConversationToolbar(hub: hub, disabled: inSheet || hub.error != nil, compact: textScale >= 2)
                        }
                }
                .toolbarBackgroundVisibility(inSheet || increasedContrast || hub.look?.mode == "theme" ? .hidden : .automatic,
                                             for: .windowToolbar)
            }
        }
        .frame(minWidth: 780, minHeight: 500)
        .background(WindowReader { window in
            self.window = window
            style(window)
            let fallback = desktop.attach(window, to: hub, id: id, openWindow: openWindow)
            if !attached {
                attached = true
                restore = bookmark.isEmpty ? fallback ?? "" : bookmark
                updateChat()
            }
        })
        .modifier(ConnectionPanel(hub, notes: false))
        .sheet(item: $files.preview) { item in
            MacPreview(item: item).onDisappear { item.finish() }
        }
    }

    private func style(_ window: NSWindow) {
        let custom = hub.look?.mode == "theme" || isWeb
        window.titlebarAppearsTransparent = custom || inSheet
        window.titleVisibility = isWeb ? .hidden : .visible
        window.titlebarSeparatorStyle = custom || inSheet ? .none : .automatic
        let background = custom ? Color(rgb: hub.look?.colors["page"]).map { NSColor($0) } : nil
        window.backgroundColor = background ?? .windowBackgroundColor
    }

    private var scene: some View {
        content
            .onChange(of: hub.paired) { _, paired in
                if !paired {
                    files.finish()
                    if MacDesktop.live {
                        restore = ""
                        bookmark = ""
                        desktop.signedOut()
                    }
                }
            }
            .onChange(of: inSheet) { if let window { style(window) } }
            .onChange(of: hub.look?.mode) { if let window { style(window) } }
            .onChange(of: hub.look?.colors["page"]) { if let window { style(window) } }
            .onChange(of: hub.ready) { desktop.deliver() }
            .onChange(of: hub.list?.rev) {
                #if CT_PREVIEW
                Preview.reportContrast(environment: contrast == .increased, appearance: appKitContrast,
                                       rendered: increasedContrast)
                #endif
                updateChat()
                desktop.deliver()
            }
            #if CT_PREVIEW
            .task { await Preview.run(hub) }
            #endif
            .tint(hub.color("accent"))
            .preferredColorScheme(forcedAppearance)
            .focusedSceneObject(hub)
            .onAppear(perform: connect)
    }

    var body: some View {
        scene
            .onChange(of: textScale) { updateAppearance() }
            .onChange(of: scheme) { updateAppearance() }
            .onChange(of: contrast) { updateAppearance() }
            .onChange(of: reduceMotion) { updateAppearance() }
            .onChange(of: reduceTransparency) { updateAppearance() }
            .onChange(of: phase) { sendState() }
            .onChange(of: hub.searchRequests) { _, _ in columns = .all }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { newWidth in
                width = newWidth
                sendState()
            }
    }

    private func connect() {
        hub.onResource = { [weak hub = hub, weak files = files] item in
            guard let hub else { item.finish(); return }
            files?.present(item, in: hub)
        }
        hub.onMenu = { [weak hub = hub] request in
            guard let hub else { return }
            MenuPopup.show(request, in: hub)
        }
        hub.onSetting = { [weak desktop] action, _ in desktop?.preferences.configure(action) }
        hub.onWindow = { [weak desktop] room, machine in
            desktop?.newWindow(target: ChatTarget(room: room, machine: machine))
        }
        hub.onAlert = { [weak hub = hub, weak desktop] request in
            guard let hub else { return }
            showAlert(request, in: hub, fallback: desktop?.window(for: hub))
        }
        updateAppearance()
        desktop.deliver()
    }

    private var conversation: some View {
        // Over the page, under the window's bar: an inset round the whole window would lie over the bar's buttons.
        WebPane(webView: hub.webView)
            .overlay(alignment: .top) { ConnectionNotes(hub).allowsHitTesting(!inSheet).padding(.top, isWeb ? 44 : 0) }
    }

    private func updateChat() {
        guard MacDesktop.live, attached, let list = hub.list else { return }
        if !hub.canRestoreChat { restore = "" }
        if !restore.isEmpty, let target = list.sections.lazy.flatMap(\.rows).compactMap(\.target)
                    .first(where: { $0.bookmark == restore }) {
            restore = ""
            hub.restoreRoom(target.room, machine: target.machine)
        } else if let room = hub.selectedRoom {
            bookmark = ChatTarget(room: room, machine: hub.selectedMachine).bookmark
        }
    }

    private func updateAppearance() {
        hub.updateAppearance(dark: scheme == .dark, highContrast: increasedContrast,
                             reduceMotion: reduceMotion, reduceTransparency: reduceTransparency, textScale: textScale)
    }

    private func sendState() {
        hub.state(active: phase == .active, width: width)
    }
}

private struct WebPane: NSViewRepresentable {
    let webView: WKWebView
    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}

private struct PairView: View {
    @ObservedObject var hub: Hub
    @State private var local = false

    var body: some View {
        ScrollView {
            form.frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .disabled(hub.connecting)
    }

    private var form: some View {
        VStack(spacing: 18) {
            Image(systemName: "bubble.left.and.bubble.right.fill")
                .font(.system(size: 52))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text("Connect to Crosstalk").font(.largeTitle.bold())
            Text("On your computer, open Crosstalk in the browser: **Settings → This device → Paired devices → Pair a new device**. Or run `crosstalk-hub pair` in a terminal there.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            if let ended = hub.ended {
                Text(ended).multilineTextAlignment(.center)
                ForEach(hub.otherComputers, id: \.self) { url in
                    Button("Open \(hub.computer(url))") { hub.switchComputer(url) }.disabled(hub.needsSave)
                }
            }
            if local && !hub.repairing && !hub.needsSave && !hub.readFailed {
                Button("Crosstalk on this computer", systemImage: "desktopcomputer") { hub.pairingAddress = LocalHub.address }
                    .help("Use this Mac’s address. Enter the pairing code to connect.")
            }
            Form {
                TextField("Address", text: $hub.pairingAddress, prompt: Text("Address or pairing link"))
                    .textContentType(.URL)
                if !hub.pairingAddress.contains("#pair=") {
                    TextField("Pairing code", text: $hub.pairingCode, prompt: Text("Eight characters"))
                }
            }
            .disabled(hub.needsSave || hub.readFailed)
            .textFieldStyle(.roundedBorder)
            .controlSize(.large)
            if let error = hub.error {
                Text(error).foregroundStyle(.red).multilineTextAlignment(.center)
            }
            Button(hub.readFailed ? "Try again" : hub.connecting ? "Connecting…" : hub.needsSave ? "Try saving again" : "Connect") {
                if hub.readFailed { hub.retry(); return }
                let code = hub.pairingAddress.contains("#pair=") ? "" : hub.pairingCode
                Task { await hub.pair(address: hub.pairingAddress, code: code) }
            }
            .keyboardShortcut(.defaultAction)
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(!hub.readFailed && hub.pairingAddress.isEmpty)
            if hub.readFailed { Button("Forget the saved sign-in…") { hub.requestForget() } }
            if hub.repairing && hub.ended == nil { Button("Cancel") { hub.repair(false) }.keyboardShortcut(.cancelAction) }
        }
        .frame(width: 380)
        .padding(36)
        .task {
            guard MacDesktop.live else { return }
            local = await LocalHub.reachable()
        }
    }
}

extension Hub {
    func color(_ key: String) -> Color? {
        look?.mode == "theme" ? Color(rgb: look?.colors[key]) : nil
    }

    /// A state in words has the state's colour, as on the web: orange for what waits for the person, red for what failed.
    /// The system's own orange is too light to read on a light sidebar.
    func stateColor(_ state: String) -> Color? {
        switch state {
        case "waiting": color("warn") ?? Color(nsColor: Self.waits)
        case "error": color("danger") ?? Color(nsColor: .systemRed)
        default: nil
        }
    }
    private static let waits = NSColor(name: nil) {
        $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(srgbRed: 1, green: 0.7, blue: 0.36, alpha: 1)
            : NSColor(srgbRed: 0.62, green: 0.29, blue: 0, alpha: 1)
    }
}

extension Color {
    init?(rgb: String?) {
        guard let rgb, rgb.hasPrefix("#"), rgb.count == 7, let value = UInt32(rgb.dropFirst(), radix: 16) else { return nil }
        self.init(.sRGB, red: Double(value >> 16) / 255, green: Double((value >> 8) & 255) / 255, blue: Double(value & 255) / 255)
    }
}
