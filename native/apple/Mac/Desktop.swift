import AppKit
import CrosstalkKit
import SwiftUI

/// The desktop owns delivery and OS callbacks. The scene always owns its Hub and web view.
@MainActor final class MacDesktop: NSObject, NSApplicationDelegate, ObservableObject {
    static weak var current: MacDesktop?
    #if CT_PREVIEW
    static let live = false
    #else
    static let live = true
    #endif

    let preferences = MacPreferences()
    private let windows = NSMapTable<NSWindow, Hub>.weakToWeakObjects()
    private weak var last: NSWindow?
    private var open: OpenWindowAction?
    private var openings = [UUID: (tab: NSWindow?, target: ChatTarget?)]()
    private var pendingURLs = [URL]()
    private var drafts = [MacDraft]()
    private var submitting: UUID?
    private var handoffs = Set<UUID>()
    private var panel: AskPanel?
    private weak var panelHub: Hub?
    private var resigned = Date()
    private let lastChat = "last-chat"
    private let windowFrame = "Crosstalk Workspace"

    override init() {
        super.init()
        Self.current = self
        if Self.live { Hub.additionalSettings = { MacPreferences.items } }
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        guard Self.live else { return }
        Notifications.openWindow = { [weak self] in self?.newWindow() }
        Notifications.start()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(closing(_:)), name: NSWindow.willCloseNotification, object: nil)
        center.addObserver(self, selector: #selector(focused(_:)), name: NSWindow.didBecomeKeyNotification, object: nil)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard Self.live else { return }
        NSApp.servicesProvider = self
        preferences.restore()
        SelfUpdate.shared.quiet = { [weak self] in self?.unattended ?? false }
        SelfUpdate.shared.launched()
        #if CT_TRIAL
        SelfUpdate.shared.trial()
        #endif
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(shared(_:)),
                                                             name: SharedInbox.signal, object: nil, suspensionBehavior: .deliverImmediately)
        receiveShares()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard Self.live, !flag else { return true }
        raise()
        return false
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if Self.live { Notifications.resume(); receiveShares() }
    }

    func applicationDidResignActive(_ notification: Notification) { resigned = Date() }

    func applicationWillTerminate(_ notification: Notification) {
        guard Self.live else { return }
        preferences.stop()
        if let front { remember(front) }
        SelfUpdate.shared.quitting()
    }

    /// Nobody would notice a restart: another app has been in front for five minutes, or nobody has touched this Mac for
    /// twenty, and no draft or question is open.
    private var unattended: Bool {
        let anything = CGEventType(rawValue: ~0)!
        let away = !NSApp.isActive && Date().timeIntervalSince(resigned) > 300
        return (away || CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anything) > 1200) &&
            NSApp.modalWindow == nil && !NSApp.windows.contains { $0.attachedSheet != nil } &&
            panel == nil && drafts.isEmpty && submitting == nil
    }

    private var front: NSWindow? {
        if let key = NSApp.keyWindow, windows.object(forKey: key) != nil { return key }
        if let last, windows.object(forKey: last) != nil { return last }
        return windows.keyEnumerator().nextObject() as? NSWindow
    }

    func window(for hub: Hub) -> NSWindow? {
        windows.keyEnumerator().allObjects.compactMap { $0 as? NSWindow }.first { windows.object(forKey: $0) === hub }
    }

    @objc private func focused(_ note: Notification) {
        guard let window = note.object as? NSWindow, windows.object(forKey: window) != nil else { return }
        last = window
        remember(window)
    }

    @objc private func closing(_ note: Notification) {
        guard let window = note.object as? NSWindow else { return }
        if window === panel {
            panel = nil
            panelHub = nil
            if !drafts.isEmpty { discard(drafts.removeFirst()) }
            Task { @MainActor in self.presentDraft() }
        } else if let hub = windows.object(forKey: window) {
            if last === window { remember(window) }
            windows.removeObject(forKey: window)
            if hub === panelHub { panel?.close() }
        }
    }

    private func remember(_ window: NSWindow) {
        guard Self.live, let hub = windows.object(forKey: window) else { return }
        window.saveFrame(usingName: windowFrame)
        if let room = hub.selectedRoom {
            UserDefaults.standard.set(ChatTarget(room: room, machine: hub.selectedMachine).bookmark, forKey: lastChat)
        }
    }

    func attach(_ window: NSWindow, to hub: Hub, id: UUID?, openWindow: OpenWindowAction) -> String? {
        guard windows.object(forKey: window) == nil else { return nil }
        open = openWindow
        let first = front == nil
        windows.setObject(hub, forKey: window)
        window.tabbingIdentifier = "Crosstalk"
        window.tabbingMode = .automatic
        if window.isKeyWindow || first { last = window }
        let request = id.flatMap { openings.removeValue(forKey: $0) }
        if let tab = request?.tab, tab !== window, windows.object(forKey: tab) != nil {
            if tab.tabGroup !== window.tabGroup || tab.tabGroup == nil { tab.addTabbedWindow(window, ordered: .above) }
            window.makeKeyAndOrderFront(nil)
        }
        guard Self.live else { return nil }
        if let target = request?.target { hub.restoreRoom(target.room, machine: target.machine) }
        let restore = first && request?.target == nil && pendingURLs.isEmpty && hub.paired
        if first && id == nil { _ = window.setFrameUsingName(windowFrame) }
        Task { @MainActor in self.deliver() }
        return restore ? UserDefaults.standard.string(forKey: lastChat) : nil
    }

    func newWindow(tab: Bool = false, target: ChatTarget? = nil) {
        guard let open else { return } // SwiftUI makes the initial workspace at launch.
        let id = UUID()
        openings[id] = (tab ? front : nil, target)
        open(id: "workspace", value: id)
        NSApp.activate()
    }

    private func raise() {
        if let window = front {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        } else if openings.isEmpty { newWindow() }
        NSApp.activate()
    }

    func signedOut() {
        guard Self.live else { return }
        UserDefaults.standard.removeObject(forKey: lastChat)
        pendingURLs.removeAll()
        submitting = nil
        for draft in drafts { discard(draft) }
        drafts.removeAll()
        panel?.close()
    }

    func deliver() {
        guard Self.live, let window = front, let hub = windows.object(forKey: window), hub.onAlert != nil else { return }
        let links = pendingURLs
        pendingURLs.removeAll()
        for url in links { hub.openLink(url) }
        presentDraft()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard Self.live else { return }
        let files = urls.filter(\.isFileURL)
        if !files.isEmpty { accept(MacDraft(files: files)) }
        for url in urls where url.scheme == "crosstalk" {
            switch url.absoluteString {
            case "crosstalk://inbox": receiveShares()
            case "crosstalk://compose": ask()
            default: pendingURLs.append(url)
            }
        }
        if !pendingURLs.isEmpty { raise(); deliver() }
    }

    @objc func addToCrosstalk(_ pasteboard: NSPasteboard, userData: String?, error: AutoreleasingUnsafeMutablePointer<NSString?>) {
        guard Self.live else { return }
        let files = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        let text = files.isEmpty ? pasteboard.string(forType: .string) ?? pasteboard.string(forType: .URL) ?? "" : ""
        guard !text.isEmpty || !files.isEmpty else { error.pointee = "Select some text or files to add to Crosstalk."; return }
        accept(MacDraft(text: text, files: files))
    }

    @objc private func shared(_ note: Notification) { receiveShares() }

    private func receiveShares() {
        guard let inbox = SharedInbox.configured else { return }
        for item in inbox.pending() where handoffs.insert(item.id).inserted {
            accept(MacDraft(text: item.text, files: item.files, handoff: item.id,
                            delivery: DraftHandoff(id: item.id, stagedAt: item.directory)))
        }
    }

    private func discard(_ draft: MacDraft) {
        guard let id = draft.handoff else { return }
        SharedInbox.configured?.discard(id)
        handoffs.remove(id)
    }

    private func accept(_ draft: MacDraft) {
        if let issue = SharedInbox.selectionIssue(draft.files, text: draft.text) {
            let alert = NSAlert()
            alert.messageText = "Couldn’t add these items"
            alert.informativeText = issue
            alert.runModal()
            return
        }
        drafts.append(draft)
        if front.flatMap({ windows.object(forKey: $0) })?.paired != true { raise() }
        presentDraft()
    }

    @objc func ask() {
        guard Self.live else { return }
        if let panel { NSApp.activate(); panel.makeKeyAndOrderFront(nil) }
        else if drafts.isEmpty { accept(MacDraft()) }
        else { raise(); presentDraft() }
    }

    private func presentDraft() {
        guard panel == nil, submitting == nil, let draft = drafts.first, let window = front, let hub = windows.object(forKey: window),
              hub.paired, hub.ready, !hub.repairing else { return }
        let picker = AskPanel(hub: hub, draft: draft)
        panel = picker
        panelHub = hub
        NSApp.activate()
        picker.makeKeyAndOrderFront(nil)
    }

    func addDraft(to hub: Hub, text: String, target: ChatTarget) {
        guard hub === panelHub, submitting == nil, !drafts.isEmpty, let window = window(for: hub) else { return }
        let draft = drafts.removeFirst()
        let transfer = UUID()
        submitting = transfer
        // Once the user confirms, the upload completion owns the handoff's temporary files.
        let submitted = panel
        panel = nil
        panelHub = nil
        submitted?.close()
        window.makeKeyAndOrderFront(nil)
        hub.go(room: target.room, machine: target.machine)
        hub.compose(text: text, files: draft.files, room: target.room, machine: target.machine, handoff: draft.delivery) { [weak self] success in
            guard let self else { return }
            guard self.submitting == transfer else { self.discard(draft); return }
            self.submitting = nil
            if success { self.discard(draft) }
            else {
                var saved = draft
                saved.text = text
                self.drafts.insert(saved, at: 0)
            }
            self.presentDraft()
        }
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        guard Self.live else { return nil }
        let menu = NSMenu()
        func add(_ title: String, action: Selector, target: ChatTarget? = nil) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            item.representedObject = target
            menu.addItem(item)
        }
        add("Ask Crosstalk…", action: #selector(ask))
        add("New Window", action: #selector(newFromDock))
        if let window = front, let hub = windows.object(forKey: window), hub.offline == nil, !hub.destinations.isEmpty {
            menu.addItem(.separator())
            for row in hub.destinations.prefix(8) { add(row.title, action: #selector(openFromDock(_:)), target: row.target) }
        }
        return menu
    }

    @objc private func newFromDock() { newWindow() }
    @objc private func openFromDock(_ item: NSMenuItem) {
        guard let target = item.representedObject as? ChatTarget else { return }
        if let window = front, let hub = windows.object(forKey: window), hub.destinations.contains(where: { $0.target == target }) {
            raise()
            hub.go(room: target.room, machine: target.machine)
        } else { newWindow(target: target) }
    }
}

struct WindowReader: NSViewRepresentable {
    let attach: (NSWindow) -> Void
    func makeNSView(context: Context) -> Reader {
        let view = Reader()
        view.attach = attach
        return view
    }
    func updateNSView(_ view: Reader, context: Context) { view.attach = attach }
    final class Reader: NSView {
        var attach: ((NSWindow) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            Task { @MainActor [weak self] in
                if let self, let window { attach?(window) }
            }
        }
    }
}
