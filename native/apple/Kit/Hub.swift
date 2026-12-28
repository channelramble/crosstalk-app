import Combine
import Foundation
import WebKit
import Network
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// A late connection must never pull someone out of another conversation.
struct ChatRestoration {
    let opened = ContinuousClock.now
    var sawChat = false
    func allows(at instant: ContinuousClock.Instant = .now) -> Bool {
        !sawChat && instant < opened + .seconds(30)
    }
}

/// A window owns one Hub and one web view, including while the user looks through the native list.
@MainActor
public final class Hub: NSObject, ObservableObject {
    @Published public private(set) var chrome: Chrome?
    @Published public private(set) var list: ChatList?
    @Published public private(set) var look: Look?
    @Published public private(set) var ready = false
    @Published public private(set) var paired = false
    @Published public private(set) var error: String?
    @Published public private(set) var offline: String?
    @Published public private(set) var repairing = false
    @Published public private(set) var ended: String?
    public var homeAddress: String { (switchedFrom ?? session)?.home?.url ?? "" }
    private var switchedFrom: Session?
    private var pendingForget: String?
    private var loadingDeadline: Task<Void, Never>?
    private var bannerDelay: Task<Void, Never>?
    private var network: NWPathMonitor?
    private var networkWasAvailable: Bool?
    @Published public private(set) var connecting = false
    @Published public private(set) var readFailed = false
    @Published public var pairingAddress = ""
    @Published public var pairingCode = ""
    @Published private var unsavedPair: Session?
    public var needsSave: Bool { unsavedPair != nil }
    private var synchronizing = false
    @Published public private(set) var refreshNeeded = false
    func localKey(for machine: String) -> String? { session?.machines.first(where: { $0.url == machine })?.key }
    public var computerName: String { profile.names.label(origin?.string ?? "") }
    public var showingAnother: Bool { switchedFrom != nil }
    public var otherComputers: [String] {
        (switchedFrom ?? session)?.machines.compactMap { $0.url == origin?.string ? nil : $0.url } ?? []
    }
    public func computer(_ key: String) -> String {
        profile.names.label(key.isEmpty ? origin?.string ?? "" : key)
    }
    @Published public private(set) var cachedNames: [String] = []
    public static var additionalSettings: () -> [[String: Any]] = { [] }
    public var onSetting: ((String, Bool?) -> Void)?
    public var onWindow: ((String, String) -> Void)?
    public var onResource: ((SharedResource) -> Void)?
    public var selectedRoom: String? {
        let selected = selectedRow
        return activeConnection.selectedRoom(row: selected?.room, machine: selected?.machine,
                                             fragment: look?.mode == "web" ? webView.url?.fragment : nil)
    }
    public var selectedMachine: String { lastConnection?.machine ?? selectedRow?.machine ?? "" }
    private var selectedRow: Row? { list?.sections.lazy.flatMap(\.rows).first(where: \.selected) }
    private var restoration = ChatRestoration()
    public var canRestoreChat: Bool {
        restoration.allows() && selectedRoom == nil && !receivedLink && pendingLink == nil
    }
    private var receivedLink = false
    private var pendingLink: (room: String, machine: String)?
    #if os(iOS)
    private var pendingUpdate: (id: String, update: AppUpdate)?
    #endif
    private var pendingPair: (id: String, value: Pairing, previous: String)?
    private var drafts: [IncomingDraft] = []
    private var activeDraft: UUID?
    private var confirmation: (id: String, result: CheckedContinuation<Bool, Never>)?
    public var supportsDrafts: Bool { ready && !legacyPage && !repairing }
    @Published private var terminalFocused = false
    public var canUseWebShortcuts: Bool {
        ready && !legacyPage && paired && !repairing && error == nil && look?.mode == "web" && !terminalFocused
    }
    public func cancelDraft(_ id: UUID) {
        if activeDraft == id { uploadTask?.cancel() }
        else if let index = drafts.firstIndex(where: { $0.id == id }) {
            drafts.remove(at: index).completion?(false)
        }
    }
    private var reconnectTask: Task<Void, Never>?
    private var resourceTask: Task<Void, Never>?
    private var uploadTask: Task<Void, Never>?
    @Published public private(set) var downloadStatus: String?
    @Published public private(set) var uploadStatus: String?
    public private(set) var draftFailure: String?

    private func progress(_ label: String, uploading: Bool = false) -> ProgressCallback {
        let callback: ProgressCallback = { [weak self] count, total in
            guard let self, uploading ? self.uploadTask != nil : self.resourceTask != nil else { return }
            let suffix = total > 0 ? " " + String(Int(100 * Double(count) / Double(total))) + "%" : "…"
            if uploading {
                if self.uploadStatus != label + suffix { self.uploadStatus = label + suffix }
            } else if self.downloadStatus != label + suffix { self.downloadStatus = label + suffix }
        }
        callback(0, 0)
        return callback
    }

    public func cancelTransfer(upload: Bool) {
        if upload { uploadTask?.cancel() } else { resourceTask?.cancel() }
    }
    #if os(macOS)
    private var openingSidebar: (list: ChatList, chrome: Chrome?, timeout: Task<Void, Never>)?
    #endif
    @Published private var activeConnection = ActiveConnection()
    private var lastConnection: Connection? { activeConnection.current }
    private var legacyPage = false
    public let webView: WKWebView
    public var onAlert: ((AlertRequest) -> Void)?
    public var onMenu: ((MenuRequest) -> Void)?

    #if CT_PREVIEW
    var timing = StartupTiming()
    public var firstListMS: Int? { timing.firstListMS }
    public var startupMilestones: [String: Int] { timing.milestones }
    public convenience init(previewProfile id: UUID, transient: Bool) {
        let data = transient ? WKWebsiteDataStore.nonPersistent() : WKWebsiteDataStore(forIdentifier: id)
        self.init(dialogs: true, profile: Profile(data: data, storage: MemoryStore()))
    }
    func prepareBrowser(_ site: Origin) {
        origin = site
        paired = true
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "crosstalk")
    }
    public func previewHomeEnded(_ fixture: String) throws -> Bool {
        guard !profile.production, var expected = session,
              case let .session(message) = try PageMessage.decode(fixture),
              let reason = message.ended, !reason.isEmpty else { return false }
        let url = "https://garden.invalid"
        expected.machines.append(.init(key: url, name: "Review device", url: url, token: "example", home: false))
        receive(.session(expected))
        receive(.connection(.init(machine: url, name: "Garden shed", state: .open, active: false, room: nil)))
        receive(.session(message))
        return paired && repairing && ended == reason && homeAddress == expected.home?.url &&
            pairingAddress == homeAddress && otherComputers == [url] && computer(url) == "Garden shed" && (try? storage.read()) == expected
    }
    public func previewSignOut(_ fixture: String) async throws -> Bool {
        guard !profile.production else { return false }
        receive(try PageMessage.decode(fixture))
        guard error == nil, ended == nil, !repairing else { return false }
        return await clearedPreview()
    }
    public func clearedPreview() async -> Bool {
        await profile.clearing?.value
        let rows = await profile.data.dataRecords(ofTypes: [WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeIndexedDBDatabases])
        return !paired && rows.isEmpty && (try? storage.read()) == nil
    }
    #endif

    var messageRejected: ((DecodingError) -> Void)?

    private let dialogs: Bool
    private let profile: Profile
    private var storage: any SessionStorage { profile.storage }
    private var session: Session?
    private var origin: Origin?
    private var lastState: [String: Any]?
    @Published public private(set) var searchRequests = 0
    private var pendingConfirm: (id: String, result: CheckedContinuation<Bool, Never>)?
    private var appearance: [String: Any] = [
        "scheme": "light", "reduceTransparency": false, "reduceMotion": false, "contrast": false, "textScale": 1
    ]
    private let relay = PageRelay()
    public var pairingName: String?
    private var device: String {
        if let name = pairingName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty { return String(name.prefix(80)) }
        guard profile.production else { return "Review device" }
        #if os(iOS)
        return UIDevice.current.name
        #else
        return Host.current().localizedName ?? "Mac"
        #endif
    }

    public convenience init(dialogs: Bool = false) {
        self.init(dialogs: dialogs, profile: .app)
    }

    init(dialogs: Bool = false, profile: Profile) {
        self.dialogs = dialogs
        self.profile = profile
        let configuration = WKWebViewConfiguration()
        // Drafts, appearance and cached assets survive relaunch. Sign-in data stays out of web storage.
        configuration.websiteDataStore = profile.data
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        configuration.allowsPictureInPictureMediaPlayback = true
        #endif
        // The native list depends on the page even when it covers the entire web view.
        configuration.preferences.inactiveSchedulingPolicy = .none
        #if os(iOS)
        webView = KeyboardWebView(frame: .zero, configuration: configuration)
        #else
        webView = WorkspaceWebView(frame: .zero, configuration: configuration)
        #endif
        super.init()
        webView.publisher(for: \.url)
            .map { $0?.fragment == "/terminal" }
            .removeDuplicates()
            .assign(to: &$terminalFocused)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        relay.hub = self
        profile.windows.add(self)
        webView.configuration.userContentController.add(relay, name: "crosstalk")
        restore()
    }

    public func pair(address: String, code: String) async {
        await pair(address: address, code: code, approvedChange: false)
    }

    private func pair(address: String, code: String, approvedChange: Bool) async {
        guard (!paired || repairing), !connecting, !readFailed else { return }
        connecting = true
        defer { connecting = false }
        error = nil
        if needsSave { savePair(); return }
        pairingAddress = address
        pairingCode = code
        do {
            let pairing = try Pairing(address: address, code: code)
            if address.contains("#pair=") {
                pairingAddress = pairing.origin.string
                pairingCode = pairing.code
            }
            let existing = switchedFrom ?? self.session
            if existing != nil, pairing.origin.string != homeAddress, !approvedChange {
                confirmPairing(pairing)
                return
            }
            await profile.clearing?.value
            let reply = try await pairing.connect(device: device)
            guard existing?.home == (switchedFrom ?? self.session)?.home, !paired || repairing else { return }
            guard reply.valid(for: pairing.origin) else { throw Pairing.responseError(status: 200) }
            unsavedPair = reply
            savePair()
        } catch {
            let failure = error as? Pairing.Failure ?? .unavailable
            if failure.rejected { pairingCode = "" }
            self.error = failure.localizedDescription
        }
    }

    private func clearPairing() {
        pairingCode = ""
        pairingAddress = ""
        pendingPair = nil
        unsavedPair = nil
    }

    // A successful exchange consumes the code. Until Keychain accepts the result,
    // retry only this local write, preserving the latest sibling list.
    private func savePair() {
        guard let unsavedPair, let home = unsavedPair.home, let site = Origin(home.url) else { return }
        guard let result = unsavedPair.keepingPeers(from: switchedFrom ?? session, at: site) else {
            error = Pairing.Failure.address.localizedDescription
            return
        }
        do { try storage.write(result) }
        catch { self.error = Pairing.Failure.storage.localizedDescription; return }
        profile.names.retain(result.machines.map(\.url))
        for window in profile.windows.allObjects {
            if window !== self, window.showingAnother {
                window.switchedFrom = result
            } else {
                window.switchedFrom = nil
                window.start(result, at: site)
            }
        }
    }

    private func restore() {
        readFailed = false
        do {
            guard let session = try storage.read() else { return }
            guard let home = session.home, let origin = Origin(home.url), session.valid(for: origin) else {
                throw Pairing.Failure.storage
            }
            start(session, at: origin)
        } catch {
            readFailed = true
            #if os(macOS)
            self.error = "macOS didn’t let Crosstalk read your saved sign-in. Try again and choose Always Allow."
            #else
            self.error = "Couldn’t read your saved sign-in. Unlock your device and try again."
            #endif
        }
    }

    private func start(_ session: Session, at origin: Origin) {
        clearPairing()
        readFailed = false
        ready = false
        ended = nil
        repairing = false
        available()
        activeConnection = ActiveConnection()
        self.session = session
        if profile.production && switchedFrom == nil { Notifications.shared.update(session) }
        if profile.production && network == nil {
            let monitor = NWPathMonitor()
            network = monitor
            monitor.pathUpdateHandler = { [weak self] path in
                let online = path.status == .satisfied
                Task { @MainActor in
                    guard let self else { return }
                    if online, self.networkWasAvailable != nil { self.resumeConnection() }
                    self.networkWasAvailable = online
                }
            }
            monitor.start(queue: .global(qos: .utility))
        }
        self.origin = origin
        cachedNames = profile.names.read(origin.string)
        if look == nil, profile.production, switchedFrom == nil { look = Look.last }
        paired = true
        retry()
    }

    public func retry() {
        discardOpeningSidebar()
        if offline == nil { error = nil }
        guard let origin, let session, let url = URL(string: origin.string + "/") else {
            restore()
            return
        }
        installBootstrap(session: session, origin: origin)
        #if CT_PREVIEW
        timing = StartupTiming()
        #endif
        armDeadline()
        webView.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 15))
    }

    // A peer received a newer computer list. Install it immediately for any new
    // document, but never silently tear down an editor or transfer in progress.
    private func synchronize(_ updated: Session) {
        guard let origin else { return }
        session = updated
        synchronizing = true
        installBootstrap(session: updated, origin: origin)
        guard ready else { retry(); return }
        Task { [weak self] in
            guard let self else { return }
            let idle = try? await webView.evaluateJavaScript("""
                !document.querySelector('.composer-files > *, [aria-modal="true"], [contenteditable="true"]:focus') &&
                !Array.from(document.querySelectorAll('textarea,input:not([type=hidden])')).some(el => el.value.length)
                """) as? Bool
            guard synchronizing, session == updated else { return }
            if idle == true, activeDraft == nil, resourceTask == nil, chrome?.screen.id != "terminal" {
                retry()
            } else { refreshNeeded = true }
        }
    }

    /// Also the way out when the saved sign-in stays unreadable.
    public func requestForget() {
        guard paired || readFailed, pendingForget == nil, let onAlert else { return }
        let id = UUID().uuidString
        pendingForget = id
        onAlert(AlertRequest(id: id, title: readFailed ? "Forget the saved sign-in?" : "Forget this computer?",
            body: (readFailed ? "" : "Sign this device out? ") + "This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.",
            buttons: [.init(id: "cancel", label: "Cancel", role: "cancel"),
                      .init(id: "forget", label: readFailed ? "Forget sign-in" : "Forget this computer", role: "danger")], field: nil))
    }

    public func repair(_ begin: Bool) {
        guard paired else { return }
        guard begin || ended == nil else { return }
        if begin && !repairing { pairingAddress = homeAddress }
        if !begin { clearPairing() }
        repairing = begin
        error = nil
    }

    // A linked computer never receives the home token or any sibling's sign-in.
    // Its temporary document is deliberately isolated from the saved profile.
    public func switchComputer(_ key: String? = nil) {
        guard let current = switchedFrom ?? session, let machine = current.machines.first(where: {
            if let key { return $0.url == key }
            return $0.home
        }), let origin = Origin(machine.url) else { return }
        ready = false
        list = nil
        chrome = nil
        look = nil
        switchedFrom = machine.home ? nil : current
        var isolated = machine
        isolated.key = ""
        isolated.home = true
        start(machine.home ? current : Session(machines: [isolated]), at: origin)
    }

    public func reconnect() {
        guard paired else { return }
        if !ready { retry() } else { act("connection.retry") }
    }

    private func resumeConnection() {
        guard paired else { return }
        if !ready || offline != nil { reconnect() }
    }

    private func armDeadline() {
        guard !ready, offline == nil, loadingDeadline == nil else { return }
        loadingDeadline = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            guard let self, self.paired, !self.ready else { return }
            self.unavailable(self.computerName)
        }
    }

    private func unavailable(_ name: String) {
        offline = name.isEmpty ? computerName : name
        guard reconnectTask == nil else { return }
        reconnectTask = Task { [weak self] in
            var delay = 2
            while !Task.isCancelled, self?.offline != nil {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard self?.offline != nil else { return }
                if self?.webView.isLoading == false { self?.reconnect() }
                delay = min(delay * 2, 60)
            }
        }
    }

    private func available() {
        loadingDeadline?.cancel()
        loadingDeadline = nil
        bannerDelay?.cancel()
        bannerDelay = nil
        reconnectTask?.cancel()
        reconnectTask = nil
        if offline != nil { offline = nil }
    }

    private func receiveConnection(_ value: Connection) {
        guard let machine = session?.machines.first(where: { $0.key == value.machine }) else { return }
        if value.name != machine.name { profile.names.remember(value.name, for: machine.url) }
        guard value.active else { return }
        if value.machine != lastConnection?.machine {
            available()
            if lastConnection != nil || !machine.home { cachedNames = profile.names.read(machine.url) }
        }
        activeConnection.update(value)
        if value.room != nil { restoration.sawChat = true; deliverInbound() }
        if value.state == .open { available() }
        else if bannerDelay == nil, offline == nil {
            bannerDelay = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard let self, self.ready else { return }
                self.unavailable(self.computer(value.machine))
            }
        }
    }

    private func present(_ request: FileRequest, action: ResourceAction) {
        guard let session, onResource != nil else { return }
        guard resourceTask == nil else {
            notice("Download in progress", "Finish or cancel the current download, then try again.")
            return
        }
        resourceTask = Task { [weak self] in
            defer { self?.resourceTask = nil; self?.downloadStatus = nil }
            do {
                let value = try await request.load(action, session: session, progress: self?.progress("Downloading"))
                guard self?.session == session && !Task.isCancelled else { value.finish(); return }
                self?.onResource?(value)
            } catch {
                if Task.isCancelled { return }
                self?.onAlert?(AlertRequest(id: UUID().uuidString, title: "Can’t open this file",
                    body: FileFailure.describe(error),
                    buttons: [.init(id: "ok", label: "OK", role: "main")], field: nil))
            }
        }
    }

    #if os(iOS)
    private func download(_ update: AppUpdate) {
        guard let session, resourceTask == nil, onResource != nil,
              let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String else { return }
        resourceTask = Task { [weak self] in
            defer { self?.resourceTask = nil; self?.downloadStatus = nil }
            let dir = URL.temporaryDirectory.appending(component: "Crosstalk-" + UUID().uuidString)
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                let (file, _) = try await update.fetch(current: version, to: dir, progress: self?.progress("Downloading update"))
                guard !Task.isCancelled, self?.session == session, let show = self?.onResource else { throw CancellationError() }
                show(SharedResource(file, action: .save, directory: dir))
            } catch {
                try? FileManager.default.removeItem(at: dir)
                if !Task.isCancelled {
                    self?.notice("Couldn’t verify this update", "Keep your current app. Check your connection, free space and the release version, then try again.")
                }
            }
        }
    }
    #endif

    public func disconnect() {
        let unreadable = readFailed
        do { try profile.signOut() }
        catch {
            readFailed = unreadable
            self.error = "Couldn’t remove your sign-in from Keychain. Try again."
        }
    }

    func forgetSession() {
        discardOpeningSidebar()
        available()
        pendingForget = nil
        clearPairing()
        synchronizing = false
        refreshNeeded = false
        repairing = false
        readFailed = false
        ended = nil
        switchedFrom = nil
        network?.cancel()
        network = nil
        resourceTask?.cancel()
        uploadTask?.cancel()
        #if os(iOS)
        pendingUpdate = nil
        #endif
        cachedNames = []
        activeConnection = ActiveConnection()
        pendingPair = nil
        pendingLink = nil
        receivedLink = false
        for item in drafts { item.completion?(false) }
        drafts.removeAll()
        finishConfirm(false)
        webView.stopLoading()
        webView.configuration.userContentController.removeAllUserScripts()
        origin = nil
        session = nil
        ready = false
        paired = false
        list = nil
        chrome = nil
        look = nil
        error = nil
        webView.loadHTMLString("", baseURL: nil)
    }

    private var appSettings: [[String: Any]] {
        guard profile.production else { return [] }
        return Self.additionalSettings() + [
            ["act": "notifications", "label": "Notifications on this device",
             "about": "notifications", "on": Notifications.shared.enabled]
        ]
    }

    private func sendSettings() {
        if profile.production { send(["t": "settings", "items": appSettings]) }
    }

    /// How this app's own update stands. (An iPhone's comes through TestFlight, or by hand.)
    func sendUpdate() {
        #if os(macOS)
        if profile.production { send(SelfUpdate.shared.message) }
        #endif
    }

    /// Whether closing this window's page now would take something away: a file on its way, words that aren't kept yet.
    func busy() async -> Bool {
        guard activeDraft == nil, resourceTask == nil, uploadTask == nil else { return true }
        return (try? await webView.evaluateJavaScript("window.crosstalkNativeBusy?.() === true")) as? Bool ?? false
    }

    func refreshSettings() {
        guard profile.production, let session, let origin else { return }
        installBootstrap(session: session, origin: origin)
        sendSettings()
    }

    private func installBootstrap(session: Session, origin: Origin) {
        let controller = webView.configuration.userContentController
        controller.removeAllUserScripts()
        #if os(iOS)
        let platform = "ios"
        var can = ["haptics", "resizes"]
        var draws = ["bar", "list", "tabs"]
        #else
        let platform = "macos"
        var can: [String] = profile.production ? ["windows", "update.self"] : ["windows"]
        var draws = ["bar", "list", "menubar"]
        #endif
        can.append("listOutlines")
        if dialogs || onResource != nil { can += ["save", "share", "preview"] }
        if profile.production { can += ["notes", "badge", "update." + AppUpdate.target] }
        #if os(iOS)
        if profile.production && WatchLink.shared.paired { can.append("watch") }
        #endif
        if dialogs || onAlert != nil { draws.append("alerts") }
        if dialogs || onMenu != nil { draws.append("menus") }
        let host: [String: Any] = [
            "protocol": 1, "platform": platform, "draws": draws, "can": can,
            "previews": can.contains("preview") ? FileRequest.previews.sorted() : [],
            "app": ["settings": appSettings, "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1",
                    "build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"],
            "device": ["name": device, "os": ProcessInfo.processInfo.operatingSystemVersionString],
            "look": appearance
        ]
        guard let encoded = try? JSONSerialization.data(withJSONObject: host),
              let saved = try? JSONEncoder().encode(session),
              let encodedOrigin = try? JSONEncoder().encode(origin.string) else { return }
        // All interpolated values are JSON literals. This script runs only at the paired site's root.
        // The fallback sees only this origin. Older hubs read the two legacy keys from memory.
        let legacy = Bundle.main.url(forResource: "legacy", withExtension: "js")
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
        let script = """
        (() => {
          if (window !== window.top || location.origin !== \(String(decoding: encodedOrigin, as: UTF8.self))
              || location.pathname !== '/' || location.search) return;
          const host = \(String(decoding: encoded, as: UTF8.self));
          for (const key of ['app','device','draws','can','previews','look']) Object.freeze(host[key]);
          host.app.settings.forEach(Object.freeze);
          Object.freeze(host.app.settings);
          host.post = json => {
            if (typeof json === 'string') window.webkit.messageHandlers.crosstalk.postMessage(json);
          };
          Object.defineProperty(window, 'crosstalkNative', { value: Object.freeze(host) });
          if (host.platform === 'ios') document.addEventListener('DOMContentLoaded', () => {
            // Up and down only. A page from before 0.18.0 let a finger push the whole chat sideways.
            const rule = document.createElement('style');
            rule.textContent = '.messages, .dialog-body { overflow-x: hidden !important; }';
            document.head.append(rule);
          }, {once:true});
          if (host.platform === 'macos') document.addEventListener('DOMContentLoaded', () => {
            // The console theme supplies its own bar under the Mac window controls.
            const rule = document.createElement('style');
            rule.textContent = `
                html[data-native-platform="macos"][data-era] .csb-head,
                html[data-native-platform="macos"][data-era] .shell:not(:has(.chat-sidebar:not(.drawer))) .main > .topbar {
                    padding-left: max(86px, calc(86px / var(--zoom, 1))) !important;
                }
                html[data-native-platform="macos"][data-era] .csb-brand .logo { display: none; }
            `;
            document.head.append(rule);
            document.addEventListener('keydown', event => {
              if (event.defaultPrevented || event.key !== ' ' || event.repeat || event.metaKey ||
                  event.altKey || event.shiftKey || event.ctrlKey) return;
              const focused = document.activeElement;
              if (!focused?.matches('.chat-attachment > a, .chat-attachment > button.attachment-download:has(svg)')) return;
              const preview = [...focused.parentElement.querySelectorAll(':scope > button.attachment-download')]
                  .find(button => !button.disabled && button.textContent.trim() === 'Preview' && !button.querySelector('svg'));
              if (!preview) return;
              event.preventDefault();
              preview.click();
            });
          }, {once:true});
          const session = \(String(decoding: saved, as: UTF8.self));
          session.t = 'session';
          Object.defineProperty(window, 'crosstalkNativeSession', { configurable: true, value: session });
          \(legacy)
        })();
        """
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func validSource(_ view: WKWebView?, frame: WKFrameInfo) -> Bool {
        let source = frame.securityOrigin
        guard let origin, view === webView, let url = webView.url, origin.permits(url) else { return false }
        return origin.matches(scheme: source.protocol, host: source.host, port: source.port, mainFrame: frame.isMainFrame)
    }

    fileprivate func handle(_ message: WKScriptMessage) {
        guard validSource(message.webView, frame: message.frameInfo), let text = message.body as? String else { return }
        do {
            #if CT_PREVIEW
            let arrival = timing.elapsed
            #endif
            let packet = try PageMessage.decode(text)
            #if CT_PREVIEW
            if ready, firstListMS == nil, case .list(let value) = packet, value.rev >= 0,
               list.map({ value.rev > $0.rev }) ?? true {
                if value.sections.contains(where: { !$0.rows.isEmpty }) { timing.finish(arrival: arrival) }
                else { timing.mark("emptyListMs") }
            }
            #endif
            receive(packet)
        }
        catch let decoding as DecodingError { messageRejected?(decoding) }
        catch { return }
    }

    private func discardOpeningSidebar() {
        #if os(macOS)
        openingSidebar?.timeout.cancel()
        openingSidebar = nil
        #endif
    }

    #if os(macOS)
    // Moving the loaded web view into a NavigationSplitView and installing menus
    // blocks delivery of the next WebKit message. If the first list is empty, give
    // the hub's initial snapshot a chance to arrive before laying out the sidebar.
    private func collectOpeningSidebar(_ message: PageMessage) -> Bool {
        guard list == nil, chrome == nil else { return false }
        switch message {
        case .list(let value):
            guard value.rev > (openingSidebar?.list.rev ?? -1) else { return true }
            if value.sections.contains(where: { !$0.rows.isEmpty }) {
                let bar = openingSidebar?.chrome
                discardOpeningSidebar()
                if let bar { chrome = bar }
                return false
            }
            if openingSidebar != nil {
                openingSidebar?.list = value
            } else {
                // A slow connection or a genuinely empty hub still gets its full UI.
                // Subsequent empty revisions never restart this deadline.
                let timeout = Task<Void, Never> { [weak self] in
                    do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
                    guard !Task.isCancelled else { return }
                    self?.showOpeningSidebar()
                }
                openingSidebar = (value, nil, timeout)
            }
            return true
        case .chrome(let bar) where openingSidebar != nil:
            guard bar.rev > (openingSidebar?.chrome?.rev ?? -1) else { return true }
            openingSidebar?.chrome = bar
            if bar.screen.modal { showOpeningSidebar() }
            return true
        case .look(let value) where value.mode == "web":
            discardOpeningSidebar()
            return false
        default: return false
        }
    }

    private func showOpeningSidebar() {
        guard let openingSidebar else { return }
        discardOpeningSidebar()
        if let bar = openingSidebar.chrome { chrome = bar }
        list = openingSidebar.list
        deliverInbound()
    }
    #endif

    private func receive(_ message: PageMessage) {
        if case .ready = message {
            #if CT_PREVIEW
            timing.mark("readyMs")
            #endif
            if !ready { available() }
            ready = true
            deliverInbound()
            if error != nil { error = nil }
            send(appearance.merging(["t":"look"]) { _, v in v })
            if let lastState { send(lastState) }
            // Permission may have changed between script injection and this document's ready.
            sendSettings()
            sendUpdate()
            if profile.production { Notifications.shared.flush(in: self) }
            return
        }
        guard ready else { return }
        #if os(macOS)
        if collectOpeningSidebar(message) { return }
        #endif
        switch message {
        case .chrome(let value):
            if value.rev >= 0, chrome.map({ value.rev > $0.rev }) ?? true { chrome = value }
        case .list(let value):
            if value.rev >= 0, list.map({ value.rev > $0.rev }) ?? true {
                list = value
                if selectedRow?.room != nil { restoration.sawChat = true }
                deliverInbound()
                let names = value.sections.flatMap(\.rows).prefix(300).map { String($0.title.prefix(180)) }
                let key = lastConnection?.machine ?? ""
                if !names.isEmpty, value.search?.value.isEmpty != false, offline == nil, names != cachedNames,
                   let machine = session?.machines.first(where: { $0.key == key }) {
                    cachedNames = names
                    profile.names.write(names, for: machine.url)
                }
            }
        case .composed(let id, let ok):
            acknowledgeDraft(id, accepted: ok)
        case .update(let update, let now):
            #if os(macOS)
            if profile.production { SelfUpdate.shared.offered(update, now: now) }
            #else
            guard now, profile.production, let onAlert, pendingUpdate == nil, resourceTask == nil else { return }
            let id = UUID().uuidString
            pendingUpdate = (id, update)
            onAlert(AlertRequest(id: id, title: "Download the Crosstalk update?",
                body: "The app will verify the release from GitHub. Save the unsigned app to Files. You’ll need to sign it on your Mac before installing.",
                buttons: [.init(id: "cancel", label: "Cancel", role: "cancel"),
                          .init(id: "download", label: "Download", role: "main")], field: nil))
            #endif
        #if os(macOS)
        case .setting("native.update.auto", let on?):
            if profile.production { SelfUpdate.shared.automatic = on }
        case .setting("native.update.now", _):
            if profile.production { Task { await SelfUpdate.shared.install(visible: true) } }
        #endif
        case .setting("notifications", let enabled?):
            if profile.production { Task { await Notifications.shared.enable(enabled, in: self) } }
        case .setting(let act, let value):
            if profile.production && Self.additionalSettings().contains(where: { ($0["act"] as? String) == act }) {
                onSetting?(act, value)
                for window in profile.windows.allObjects { window.refreshSettings() }
            }
        case .window(let route):
            guard route.hasPrefix("#/room/") else { return }
            let room = String(route.dropFirst(7).prefix { $0 != "/" })
            guard safeIdentifier(room) else { return }
            onWindow?(room, selectedMachine)
        case .badge(let count):
            if profile.production { Notifications.shared.badge(count) }
        case .seen(let tag, let key):
            if profile.production, let machine = session?.machines.first(where: { $0.key == (key ?? "") }) {
                Notifications.shared.remove(machine: machine.url, tag: tag)
            }
        case .connection(let connection): receiveConnection(connection)
        case .file(let action, let request): present(request, action: action)
        case .look(let value):
            look = value
            if profile.production, switchedFrom == nil { Look.last = value }
            if value.mode == "web" { list = nil; chrome = nil }
        case .alert(let value):
            if let onAlert { onAlert(value) } else { reply(value.id, value: nil) }
        case .menu(let value):
            if let onMenu { onMenu(value) } else { reply(value.id, value: nil) }
        case .session(let value):
            guard let origin, !synchronizing else { return }
            if switchedFrom != nil {
                if value.home == nil { switchComputer() }
                return
            }
            if value.machines.isEmpty {
                guard let reason = value.ended else { disconnect(); return }
                // Keep the private profile, outstanding drafts and other machines' listeners.
                // A temporarily opened sibling never inherits the expired home sign-in.
                for window in profile.windows.allObjects where window.switchedFrom == nil && window.session == session {
                    window.available()
                    window.ended = reason
                    window.repair(true)
                }
                return
            }
            guard ended == nil else { return }
            guard value.valid(for: origin), value != session else { return }
            do {
                try storage.write(value)
                profile.names.retain(value.machines.map(\.url))
                for window in profile.windows.allObjects where window !== self {
                    if window.switchedFrom != nil {
                        window.switchedFrom = value
                        if !value.machines.contains(where: { $0.url == window.origin?.string }) { window.switchComputer() }
                    } else {
                        // Replace the bootstrap before another stale page can overwrite a peer's additions.
                        window.synchronize(value)
                    }
                }
                session = value
                if profile.production { Notifications.shared.update(value) }
                installBootstrap(session: value, origin: origin)
            } catch {
                notice("Couldn’t save changes to your computers", Pairing.Failure.storage.localizedDescription)
            }
        case .open(let raw):
            if let url = URL(string: raw) { openExternal(url) }
        case .haptic:
            #if os(iOS)
            UISelectionFeedbackGenerator().selectionChanged()
            #endif
        default: break
        }
    }

    private func send(_ value: [String: Any]) {
        guard ready, let origin, let url = webView.url, origin.permits(url),
              let encoded = try? JSONSerialization.data(withJSONObject: value) else { return }
        webView.callAsyncJavaScript(
            "if (window === window.top && location.origin === expected && location.pathname === '/') window.crosstalkNativeReceive?.(payload)",
            arguments: ["expected": origin.string, "payload": String(decoding: encoded, as: UTF8.self)],
            in: nil, in: .page, completionHandler: nil)
    }

    func notice(_ title: String, _ message: String) {
        onAlert?(AlertRequest(id: UUID().uuidString, title: title, body: message,
                              buttons: [.init(id: "ok", label: "OK", role: "main")], field: nil))
    }

    public func restoreRoom(_ room: String, machine: String) {
        guard !receivedLink, pendingLink == nil, safeIdentifier(room) else { return }
        pendingLink = (room, machine)
        deliverInbound()
    }

    public func openLink(_ url: URL) {
        guard let link = AppLink(url) else {
            let reason = AppLink.failure(for: url).localizedDescription
            if paired { notice("Couldn’t open the link", reason) }
            else { error = reason }
            return
        }
        switch link {
        case .room(let room, let machine):
            receivedLink = true
            guard paired else {
                notice("Connect to Crosstalk", "Pair with the computer that owns this chat first.")
                return
            }
            pendingLink = (room, machine)
            deliverInbound()
        case .pair(let value):
            guard !connecting else { return }
            confirmPairing(value)
        case .compose:
            if paired { act(PhoneNavigation.chats) }
        }
    }

    private func confirmPairing(_ value: Pairing) {
        guard pendingPair == nil, !readFailed, !needsSave, let onAlert else { return }
        let changing = paired && value.origin.string != homeAddress
        if changing && !repairing {
            notice("Already connected", "Add the computer in Settings, or choose Pair again to change your home address.")
            return
        }
        if changing && (switchedFrom ?? session)?.machines.contains(where: { $0.url == value.origin.string }) == true {
            error = "That address already belongs to another saved computer. Enter your home computer’s address."
            return
        }
        let id = UUID().uuidString
        pendingPair = (id, value, homeAddress)
        #if os(iOS)
        let nameField = AlertRequest.Field(label: "This device’s name", placeholder: nil, value: device)
        #else
        let nameField: AlertRequest.Field? = nil
        #endif
        let message = changing
            ? "Only continue if \(value.origin.string) is the new address of \(homeAddress). It will have access to your other saved sign-ins. Drafts and settings stay at the old address."
            : "Pair with " + value.origin.string + "? Only continue if you trust this computer."
        onAlert(AlertRequest(id: id, title: changing ? "Change the home address?" : "Connect to Crosstalk?",
            body: message, buttons: [.init(id: "cancel", label: "Cancel", role: "cancel"),
                .init(id: "connect", label: changing ? "Change address" : "Connect", role: changing ? "danger" : "main")],
            field: nameField))
    }

    public func openSelectedWindow() {
        guard let room = selectedRoom else { return }
        onWindow?(room, selectedMachine)
    }

    public func compose(text: String, files: [URL] = [], room: String? = nil, machine: String? = nil,
                        handoff: DraftHandoff = DraftHandoff(), completion: (@MainActor (Bool) -> Void)? = nil) {
        guard paired, text.utf16.count <= 100_000, files.count <= 100, !text.isEmpty || !files.isEmpty, room.map(safeIdentifier) != false,
              files.allSatisfy(\.isFileURL) else { completion?(false); return }
        let target = room ?? selectedRoom
        drafts.append(IncomingDraft(source: origin, handoff: handoff, text: text, files: files, room: target,
                                    machine: machine ?? (target == nil ? nil : selectedMachine), completion: completion))
        if target == nil && !files.isEmpty {
            notice("Choose a chat", "Open the conversation where you want to add these files.")
        }
        deliverInbound()
    }

    private func deliverInbound() {
        guard ready, !repairing, let session else { return }
        if let link = pendingLink {
            pendingLink = nil
            go(room: link.room, machine: link.machine)
        }
        guard activeDraft == nil, let i = drafts.firstIndex(where: { $0.source == origin }) else { return }
        let draft = drafts[i]
        let room = draft.room ?? selectedRoom
        let key = draft.machine ?? selectedMachine
        guard let machine = session.machines.first(where: { $0.key == key }) else {
            drafts.remove(at: i).completion?(false)
            return
        }
        guard draft.files.isEmpty || room != nil else { return }
        drafts.remove(at: i)
        activeDraft = draft.id
        draftFailure = nil
        uploadTask = Task {
            defer { activeDraft = nil; uploadTask = nil; uploadStatus = nil; deliverInbound() }
            do {
                guard supportsDrafts else { throw FileFailure("Update Crosstalk on your computer to add this draft.") }
                try Task.checkCancellation()
                var files: [UploadedFile] = []
                if let room, !draft.files.isEmpty {
                    if let cached = draft.handoff.uploads(on: machine, room: room, sources: draft.files) {
                        files = cached
                    } else {
                        for file in draft.files {
                            guard self.session?.machines.contains(machine) == true else { throw URLError(.cancelled) }
                            files.append(try await machine.upload(file, room: room, progress: progress("Uploading", uploading: true)))
                        }
                        try Task.checkCancellation()
                        guard self.session?.machines.contains(machine) == true else { throw URLError(.cancelled) }
                        try draft.handoff.remember(files, on: machine, room: room, sources: draft.files)
                    }
                }
                guard self.session?.machines.contains(machine) == true, ready else { throw URLError(.cancelled) }
                let target: Any = room as Any? ?? NSNull()
                let payload: [String: Any] = ["t": "compose", "room": target, "machine": key, "text": draft.text, "attachments": files.map(\.fields)]
                try Task.checkCancellation()
                try await handOff(payload, id: draft.handoff.messageID(for: payload))
                draft.completion?(true)
            } catch {
                draftFailure = Task.isCancelled ? "Cancelled. Check the chat before adding the draft again." : FileFailure.describe(error)
                draft.completion?(false)
                if !Task.isCancelled { notice("Couldn’t add the shared items", FileFailure.describe(error)) }
            }
        }
    }

    private func handOff(_ payload: [String: Any], id: String) async throws {
        guard ready, let origin, let url = webView.url, origin.permits(url) else { throw URLError(.cancelled) }
        // The page includes serialized attachment fields in its duplicate check.
        let data = try JSONSerialization.data(withJSONObject: payload.merging(["id": id]) { _, new in new },
                                              options: .sortedKeys)
        guard data.count <= 1024 * 1024 else { throw URLError(.dataLengthExceedsMaximum) }
        // Only a matching composed receipt can confirm storage. Older receivers
        // expose no durable result, so retain the native backup on timeout.
        let timeout = Task { [weak self] in
            try await Task.sleep(for: .seconds(15))
            self?.acknowledgeDraft(id, accepted: false)
        }
        defer { timeout.cancel() }
        let accepted: Bool = await withTaskCancellationHandler {
            await withCheckedContinuation { result in
                confirmation = (id, result)
                webView.callAsyncJavaScript("""
                    if (window !== window.top || location.origin !== expected || location.pathname !== '/' ||
                        typeof window.crosstalkNativeReceive !== 'function') return false;
                    await window.crosstalkNativeReceive(payload);
                    return true;
                    """, arguments: ["expected": origin.string, "payload": String(decoding: data, as: UTF8.self)],
                     in: nil, in: .page) { [weak self] delivery in
                    if (try? delivery.get() as? Bool) != true { self?.acknowledgeDraft(id, accepted: false) }
                }
            }
        } onCancel: { [weak self] in
            Task { @MainActor in self?.acknowledgeDraft(id, accepted: false) }
        }
        // Once a positive receipt arrived, a subsequent Cancel or page reload
        // must not put the same draft back into the chooser.
        if accepted { return }
        throw FileFailure("Couldn’t confirm the draft was saved. Check the chat before adding it again.")
    }

    private func acknowledgeDraft(_ id: String, accepted: Bool) {
        guard let pending = confirmation, pending.id == id else { return }
        confirmation = nil
        pending.result.resume(returning: accepted)
    }

    public func go(room: String, machine: String = "", forwardedName: String? = nil, homeLink: Bool = false) {
        guard safeIdentifier(room) else { return }
        guard let target = session?.machines.first(where: { $0.key == machine || $0.url == machine }) else {
            let name = String((forwardedName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
            let usable = !name.isEmpty && !name.contains("://") && name.rangeOfCharacter(from: .controlCharacters) == nil
            let label = usable ? name : computer(machine)
            notice("Pair with " + label, "This chat belongs to another computer. Use the pairing link from that computer in Settings, then open the chat again.")
            return
        }
        receivedLink = true
        if legacyPage {
            guard let origin, let url = webView.url, origin.permits(url) else { return }
            guard target.home else {
                notice("Open this chat on " + computer(target.key), "Update your home computer to open linked chats from this app.")
                return
            }
            webView.callAsyncJavaScript("if (location.origin === expected && location.pathname === '/') location.hash = fragment",
                arguments: ["expected": origin.string, "fragment": "#/room/" + room], in: nil, in: .page, completionHandler: nil)
            return
        }
        send(["t": "go", "url": "#/room/" + room + (homeLink ? "/home" : ""), "machine": target.key])
    }

    public func act(_ act: String, value: String? = nil) {
        if ["focus.search", "chat.new", "chats.refresh"].contains(act), chrome?.screen.modal == true { return }
        if act == "focus.search", look?.mode != "web" {
            searchRequests += 1
            return
        }
        var payload: [String: Any] = ["t": "act", "act": act]
        if let value { payload["value"] = value }
        send(payload)
    }

    public func reply(_ id: String, value: Any?) {
        if pendingForget == id {
            pendingForget = nil
            if (value as? [String: Any])?["button"] as? String == "forget" { disconnect() }
            return
        }
        #if os(iOS)
        if let pending = pendingUpdate, pending.id == id {
            pendingUpdate = nil
            if (value as? [String: Any])?["button"] as? String == "download" { download(pending.update) }
            return
        }
        #endif
        if let pair = pendingPair, pair.id == id {
            pendingPair = nil
            if (value as? [String: Any])?["button"] as? String == "connect" {
                #if os(iOS)
                if let name = (value as? [String: Any])?["text"] as? String { pairingName = name }
                #endif
                if paired { repair(true) }
                Task {
                    guard self.homeAddress == pair.previous else { return }
                    await self.pair(address: pair.value.origin.string, code: pair.value.code, approvedChange: true)
                }
            }
            return
        }
        if id == pendingConfirm?.id {
            finishConfirm((value as? [String: Any])?["button"] as? String == "continue")
            return
        }
        send(["t": "reply", "id": id, "value": value ?? NSNull()])
    }

    public func state(active: Bool, width: Double, top: Double = 0, bottom: Double = 0,
                      left: Double = 0, right: Double = 0) {
        let insets = ["top": max(0, top), "bottom": max(0, bottom),
                      "left": max(0, left), "right": max(0, right)]
        let packet: [String: Any] = ["t": "state", "active": active, "width": max(0, width), "insets": insets]
        if let lastState, NSDictionary(dictionary: lastState).isEqual(to: packet) { return }
        webView.configuration.preferences.inactiveSchedulingPolicy = active ? .none : .throttle
        let resumed = active && lastState?["active"] as? Bool == false
        lastState = packet
        if resumed { Task { [weak self] in self?.resumeConnection() } }
        send(packet)
    }

    public func updateAppearance(dark: Bool, highContrast: Bool, reduceMotion: Bool,
                                 reduceTransparency: Bool, textScale: Double) {
        appearance = ["scheme": dark ? "dark" : "light", "contrast": highContrast,
                      "reduceMotion": reduceMotion, "reduceTransparency": reduceTransparency, "textScale": textScale]
        send(appearance.merging(["t":"look"]) { _, new in new })
    }

    private func openExternal(_ url: URL) {
        guard Origin.external(url) else { return }
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }
}

@MainActor
private final class PageRelay: NSObject, WKScriptMessageHandler {
    weak var hub: Hub?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        hub?.handle(message)
    }
}

extension Hub: WKNavigationDelegate, WKUIDelegate {
    private func permitted(_ url: URL) -> Bool {
        if !paired && url.absoluteString == "about:blank" { return true }
        return origin?.permits(url) == true
    }

    public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.targetFrame?.isMainFrame == true, permitted(url) { return .allow }
        // A scripted navigation or redirect must never launch an external app.
        if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame { openExternal(url) }
        return .cancel
    }

    public func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame, let url = response.response.url, permitted(url), response.canShowMIMEType else {
            return .cancel
        }
        if let http = response.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            loadFailed(Pairing.responseError(status: http.statusCode))
            return .cancel
        }
        return .allow
    }

    // The web navigation guard uses confirm() to protect unsaved drafts.
    public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                        initiatedByFrame frame: WKFrameInfo) async -> Bool {
        let source = frame.securityOrigin
        guard pendingConfirm == nil, self.webView === webView, let onAlert, let origin,
              let url = webView.url, origin.permits(url),
              origin.matches(scheme: source.protocol, host: source.host, port: source.port, mainFrame: frame.isMainFrame)
        else { return false }
        return await withCheckedContinuation { result in
            let id = UUID().uuidString
            pendingConfirm = (id, result)
            onAlert(AlertRequest(id: id, title: "Crosstalk", body: message, buttons: [
                .init(id: "cancel", label: "Cancel", role: "cancel"),
                .init(id: "continue", label: "Continue", role: "main")
            ], field: nil))
        }
    }

    private func finishConfirm(_ confirmed: Bool) {
        let pending = pendingConfirm
        pendingConfirm = nil
        pending?.result.resume(returning: confirmed)
    }

    public func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        discardOpeningSidebar()
        #if CT_PREVIEW
        timing.mark("commitMs")
        #endif
        finishConfirm(false)
        #if os(iOS)
        pendingUpdate = nil
        #endif
        if let id = confirmation?.id { acknowledgeDraft(id, accepted: false) }
        synchronizing = false
        refreshNeeded = false
        legacyPage = false
        activeConnection = ActiveConnection()
        if ready { ready = false }
        armDeadline()
        if list != nil { list = nil }
        if chrome != nil { chrome = nil }
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard paired, let origin, let url = webView.url, origin.permits(url) else { return }
        // Old hubs have no ready event. Keep their full browser UI usable.
        if !ready {
            Task { [weak self] in
                let oldPage = try? await webView.evaluateJavaScript("""
                !("crosstalkNativeSession" in window) && !window.crosstalkNativeReceive
                """) as? Bool
                if let self, self.paired, !self.ready, oldPage == true {
                    self.available()
                    self.error = nil
                    self.legacyPage = true
                    self.ready = true
                    self.deliverInbound()
                    if self.profile.production { Notifications.shared.flush(in: self) }
                }
            }
        }

    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    private func loadFailed(_ cause: Error) {
        guard paired, (cause as NSError).code != NSURLErrorCancelled else { return }
        if ready && synchronizing { refreshNeeded = true; return }
        guard !ready else { return }
        self.error = (cause as? Pairing.Failure ?? Pairing.error(for: cause)).localizedDescription
        armDeadline()
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        finishConfirm(false)
        guard paired else { return }
        ready = false
        available()
        retry()
    }
}

#if os(iOS)
@MainActor private final class KeyboardWebView: WKWebView {
    override var inputAccessoryView: UIView? { nil }

    /// A long press on selected words picks them up to be dragged. An iPhone has nowhere to take them, and it took the
    /// press from selecting and copying. An iPad keeps it, for other apps beside this one. WebKit sets this up again with
    /// each new page, so it's looked at whenever the view is laid out.
    override func layoutSubviews() {
        super.layoutSubviews()
        guard traitCollection.userInterfaceIdiom == .phone else { return }
        for view in scrollView.subviews {
            for case let drag as UIDragInteraction in view.interactions where drag.isEnabled { drag.isEnabled = false }
        }
    }
}
#else
@MainActor private final class WorkspaceWebView: WKWebView {
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        // Let the key window’s own menu dispatch these. WebKit should never substitute its browser actions.
        if event.modifierFlags.contains(.command),
           let key = event.charactersIgnoringModifiers?.lowercased(),
           ["r", "p", "f", "n", "k", "=", "+", "-", "0", "[", "]"].contains(key) { return false }
        return super.performKeyEquivalent(with: event)
    }
}
#endif
