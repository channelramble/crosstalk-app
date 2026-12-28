#if os(macOS)
import AppKit
import Foundation
import Security

/// Puts a newer Crosstalk in place of the running one. `AppUpdate` fetches it and checks it against Crosstalk's own key.
/// Here it's unpacked, looked at once more as an app, and swapped in while nobody uses this one; the new one then opens
/// with the same chat. One that doesn't start is taken out again.
@MainActor public final class SelfUpdate {
    public static let shared = SelfUpdate(place: Bundle.main.bundleURL, folder: URL.applicationSupportDirectory
        .appending(components: Bundle.main.bundleIdentifier ?? "app.crosstalk", "Updates", directoryHint: .isDirectory))

    enum Step: Equatable { case none, getting(Int?), ready, installing, failed(String) }
    struct Problem: LocalizedError {
        let errorDescription: String?
        init(_ words: String) { errorDescription = words }
    }

    /// Whether the app is out of use as far as its windows know. The pages are asked as well.
    public var quiet: () -> Bool = { false }

    private(set) var step = Step.none { didSet { if step != oldValue { tell() } } }
    private(set) var version: String?
    private let place: URL
    private let folder: URL
    private let settings: UserDefaults
    private var tag: String?
    private var app: URL?
    private var wanted = false
    private var task: Task<Void, Never>?

    init(place: URL, folder: URL, settings: UserDefaults = .standard) {
        self.place = place
        self.folder = folder
        self.settings = settings
    }

    private enum Key { static let manual = "updates-by-hand", tried = "update-tried", failed = "update-failed" }

    var automatic: Bool {
        get { !settings.bool(forKey: Key.manual) }
        set {
            settings.set(!newValue, forKey: Key.manual)
            if newValue, step == .ready { wait() }
            tell()
        }
    }

    private static var current: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0" }

    /// How it stands, as the page hears it.
    var message: [String: Any] {
        var words: [String: Any] = ["t": "update", "auto": automatic]
        if let version { words["version"] = version }
        switch step {
        case .none: words["step"] = "none"
        case .getting(let percent):
            words["step"] = "getting"
            if let percent { words["percent"] = percent }
        case .ready: words["step"] = "ready"
        case .installing: words["step"] = "installing"
        case .failed(let why):
            words["step"] = "failed"
            words["why"] = why
        }
        return words
    }

    private func tell() {
        for hub in Profile.app.windows.allObjects { hub.sendUpdate() }
    }

    // MARK: - Getting it

    /// A release has a newer app. `now`: the person asked for it, so it goes in as soon as it's here.
    func offered(_ update: AppUpdate, now: Bool) {
        if now { wanted = true }
        switch step {
        case .getting, .installing: return
        case .ready where tag == update.tag:
            if now { Task { await install(visible: true) } }
            return
        case .none, .ready, .failed: break
        }
        // One that didn't start isn't fetched again and again by itself.
        guard now || (automatic && settings.string(forKey: Key.failed) != update.tag) else { return }
        tag = update.tag
        version = nil
        step = .getting(nil)
        task = Task { [weak self] in
            do {
                guard let self else { return }
                _ = try Self.replaceable(place)
                let folder = try fresh()
                let (zip, version) = try await update.fetch(current: Self.current, to: folder) { [weak self] done, all in
                    self?.step = .getting(all > 0 ? min(99, Int(done * 100 / all)) : nil)
                }
                self.version = version
                app = try await Self.unpack(zip, in: folder, as: Bundle.main.bundleIdentifier, version: version)
                step = .ready
                if wanted { await install(visible: true) } else { wait() }
            } catch {
                guard let self else { return }
                wanted = false
                step = Task.isCancelled ? .none : .failed((error as? Problem)?.errorDescription
                    ?? "Couldn’t get a verified update. Check your connection and free space, then try again.")
            }
        }
    }

    private func fresh() throws -> URL {
        let files = FileManager.default
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return folder
    }

    /// The app's own place, when it can be changed there.
    nonisolated static func replaceable(_ bundle: URL) throws -> URL {
        let app = bundle.resolvingSymlinksInPath()
        let parent = app.deletingLastPathComponent()
        // Opened straight from a download, macOS runs a copy of the app that nothing can change.
        if app.pathExtension != "app" || app.path.contains("/AppTranslocation/") || app.path.hasPrefix("/Volumes/Crosstalk") {
            throw Problem("Move Crosstalk to your Applications folder and open it from there. Then it can update itself.")
        }
        guard FileManager.default.isWritableFile(atPath: parent.path), FileManager.default.isWritableFile(atPath: app.path) else {
            throw Problem("This account can’t change the folder Crosstalk is in (\(parent.path)). Move Crosstalk to the Applications folder in your home folder, or update it with an administrator’s account.")
        }
        return app
    }

    nonisolated static func unpack(_ zip: URL, in folder: URL, as identifier: String?, version: String) async throws -> URL {
        let unpacked = folder.appending(component: "new", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: unpacked, withIntermediateDirectories: false)
        let ditto = Process()
        ditto.executableURL = URL(filePath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", zip.path, unpacked.path]
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            ditto.terminationHandler = { process in
                if process.terminationStatus == 0 { done.resume() }
                else { done.resume(throwing: Problem("The update couldn’t be unpacked. Check the free space on this Mac, then try again.")) }
            }
            do { try ditto.run() } catch { done.resume(throwing: error) }
        }
        try? FileManager.default.removeItem(at: zip)
        let apps = try FileManager.default.contentsOfDirectory(at: unpacked, includingPropertiesForKeys: nil).filter { $0.pathExtension == "app" }
        guard apps.count == 1, let app = apps.first else { throw Problem("The update isn’t an app, so nothing was installed.") }
        try check(app, as: identifier, version: version)
        clearQuarantine(app)
        return app
    }

    /// The right app, whole, and one this Mac can open.
    nonisolated static func check(_ app: URL, as identifier: String?, version: String) throws {
        guard let info = NSDictionary(contentsOf: app.appending(path: "Contents/Info.plist")),
              info["CFBundleIdentifier"] as? String == identifier, info["CFBundleShortVersionString"] as? String == version
        else { throw Problem("The update isn’t the Crosstalk it says it is, so nothing was installed.") }
        if let needs = info["LSMinimumSystemVersion"] as? String {
            let has = ProcessInfo.processInfo.operatingSystemVersion
            let mine = "\(has.majorVersion).\(has.minorVersion).\(has.patchVersion)"
            guard needs.compare(mine, options: .numeric) != .orderedDescending else {
                throw Problem("Crosstalk \(version) needs macOS \(needs). Update macOS first.")
            }
        }
        var code: SecStaticCode?
        let whole = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode)
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, whole, nil) == errSecSuccess
        else { throw Problem("The update isn’t complete, so nothing was installed. Try again.") }
    }

    /// The app marks what it downloads as from the internet. This one carries Crosstalk's own signature and was checked.
    nonisolated private static func clearQuarantine(_ app: URL) {
        let mark = "com.apple.quarantine"
        removexattr(app.path, mark, XATTR_NOFOLLOW)
        let all = FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil)
        while let item = all?.nextObject() as? URL { removexattr(item.path, mark, XATTR_NOFOLLOW) }
    }

    // MARK: - Putting it in

    /// Looks every minute whether anyone would notice.
    private func wait() {
        task?.cancel()
        task = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard let self, !Task.isCancelled, step == .ready, automatic else { return }
                if quiet(), await idle() { await install(visible: false) }
            }
        }
    }

    private func idle() async -> Bool {
        for hub in Profile.app.windows.allObjects where await hub.busy() { return false }
        return true
    }

    /// Changes places with the new app, quits, and has the new one opened.
    func install(visible: Bool) async {
        guard step == .ready, let app, let version else { return }
        step = .installing
        do {
            try Self.check(app, as: Bundle.main.bundleIdentifier, version: version)
            let place = try Self.replaceable(self.place)
            let old = try Self.swap(app, place)
            settings.set(version + " " + (tag ?? ""), forKey: Key.tried)
            Self.handOver(to: place)
            let windows = NSApp.windows.contains { $0.isVisible && $0.canBecomeMain }
            let how = visible ? [] : windows ? ["-g"] : ["-g", "-j"]
            let helper = Process()
            helper.executableURL = URL(filePath: "/bin/sh")
            helper.arguments = ["-c", Self.reopen, "crosstalk-update", String(ProcessInfo.processInfo.processIdentifier),
                                place.path, old.path, folder.appending(component: "started").path] + how
            helper.standardOutput = FileHandle.nullDevice
            helper.standardError = FileHandle.nullDevice
            helper.standardInput = FileHandle.nullDevice
            do { try helper.run() } catch {
                _ = try? Self.swap(old, place)
                throw error
            }
            NSApp.terminate(nil)
            // Something kept the app open: everything as it was, until the next quiet moment.
            try? await Task.sleep(for: .seconds(15))
            helper.terminate()
            settings.removeObject(forKey: Key.tried)
            self.app = try Self.swap(old, place)
            wanted = false
            step = .ready
            wait()
        } catch {
            wanted = false
            step = .failed((error as? Problem)?.errorDescription ?? "Couldn’t put the new version in place. The app stays as it is.")
        }
    }

    /// The person quits while one waits: it takes this one's place now, and is what opens next time.
    public func quitting() {
        started()
        guard step == .ready, automatic, let app, let version,
              (try? Self.check(app, as: Bundle.main.bundleIdentifier, version: version)) != nil,
              let place = try? Self.replaceable(self.place), (try? Self.swap(app, place)) != nil else { return }
        Self.handOver(to: place)
    }

    // The sign-in is in the Keychain, where only the program that put it in reads it without a question. Nobody may be there
    // to answer one, so the new version puts in its own copy before it opens: this one gives it the words through a pipe.
    nonisolated private static let takes = "--take-session"

    private static func handOver(to place: URL) {
        guard let session = Keychain().handed() else { return }
        let taker = Process(), words = Pipe(), done = DispatchSemaphore(value: 0)
        taker.executableURL = place.appending(path: "Contents/MacOS/Crosstalk")
        taker.arguments = [takes]
        taker.standardInput = words
        taker.standardOutput = FileHandle.nullDevice
        taker.standardError = FileHandle.nullDevice
        taker.terminationHandler = { _ in done.signal() }
        // One that doesn't start doesn't read either.
        signal(SIGPIPE, SIG_IGN)
        guard (try? taker.run()) != nil else { return }
        try? words.fileHandleForWriting.write(contentsOf: session)
        try? words.fileHandleForWriting.close()
        if done.wait(timeout: .now() + 8) == .timedOut { taker.terminate() }
    }

    /// Whether the version before started this one only to take over the sign-in. It opens nothing then.
    nonisolated public static func takesOver() -> Bool {
        guard CommandLine.arguments.dropFirst() == [takes] else { return false }
        guard let words = try? FileHandle.standardInput.read(upToCount: 1 << 20), (try? Keychain().take(words)) != nil else { exit(1) }
        return true
    }

    /// One step, so there's an app in its place whatever happens meanwhile. Gives back where the old one is now.
    nonisolated static func swap(_ new: URL, _ place: URL) throws -> URL {
        if renamex_np(new.path, place.path, UInt32(RENAME_SWAP)) == 0 { return new }
        guard [ENOTSUP, EXDEV, EINVAL].contains(errno) else { throw Problem("macOS didn’t let Crosstalk change its own app (\(String(cString: strerror(errno)))). Get the new version from Settings → This device in a browser.") }
        // The app is on another disk, or on one that can't swap: beside it first, then two quick steps.
        let files = FileManager.default
        let near = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: place, create: true)
        let copy = near.appending(component: place.lastPathComponent), old = near.appending(component: "old.app")
        try files.copyItem(at: new, to: copy)
        try files.moveItem(at: place, to: old)
        do { try files.moveItem(at: copy, to: place) } catch {
            try files.moveItem(at: old, to: place)
            throw error
        }
        return old
    }

    /// Runs on after the app: opens the new one, and brings the old one back if that doesn't start.
    private static let reopen = """
        pid=$1 place=$2 old=$3 started=$4; shift 4
        n=0; while /bin/kill -0 "$pid" 2>/dev/null; do n=$((n+1)); [ $n -ge 600 ] && exit 1; /bin/sleep 0.1; done
        /usr/bin/open "$@" "$place"
        n=0; while [ $n -lt 450 ]; do [ -e "$started" ] && exit 0; n=$((n+1)); /bin/sleep 0.1; done
        /usr/bin/pkill -f "$place/Contents/MacOS/"; /bin/sleep 1
        /bin/mv "$place" "$old.failed" && /bin/mv "$old" "$place"
        /usr/bin/open "$place"
        """

    // MARK: - After it

    /// The app is up. Right after an update, that tells the helper so, and the old version goes. An update that was tried
    /// and isn't this version didn't start: it's said once, and isn't tried again by itself.
    public func launched() {
        let tried = settings.string(forKey: Key.tried)?.split(separator: " ").map(String.init) ?? []
        if let version = tried.first, version != Self.current {
            settings.removeObject(forKey: Key.tried)
            settings.set(tried.count > 1 ? tried[1] : version, forKey: Key.failed)
            self.version = version
            step = .failed("It didn’t start on this Mac, so the version before it is back.")
            try? FileManager.default.removeItem(at: folder)
        }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            self?.started()
        }
    }

    private var said = false
    private func started() {
        guard !said else { return }
        said = true
        let updated = settings.string(forKey: Key.tried)?.hasPrefix(Self.current + " ") == true
        settings.removeObject(forKey: Key.tried)
        if updated {
            settings.removeObject(forKey: Key.failed)
            try? Data().write(to: folder.appending(component: "started"))
            try? Keychain().tidy()
        }
        guard step == .none else { return }
        // What an update left: the old version, or one that was fetched and never went in.
        Task { [weak self] in
            if updated { try? await Task.sleep(for: .seconds(60)) }
            guard let self, step == .none else { return }
            try? FileManager.default.removeItem(at: folder)
        }
    }

    #if CT_TRIAL
    /// Only in the build of Scripts/update.py: the next version comes from a file there, and goes in the usual way.
    public func trial() {
        let given = ProcessInfo.processInfo.environment
        if let made = given["CT_TRIAL_SESSION"] { try? Keychain().take(Data(made.utf8)) }
        settings.set((try? Keychain().read())?.home?.url ?? "none", forKey: "trial-home-" + Self.current)
        guard let zip = given["CT_TRIAL_ZIP"], let version = given["CT_TRIAL_VERSION"] else { return }
        Task {
            do {
                let folder = try fresh()
                let copy = folder.appending(component: "Crosstalk.zip")
                try FileManager.default.copyItem(at: URL(filePath: zip), to: copy)
                app = try await Self.unpack(copy, in: folder, as: Bundle.main.bundleIdentifier, version: version)
                self.version = version
                tag = "v" + version
                step = .ready
                try await Task.sleep(for: .seconds(4))
                if given["CT_TRIAL_QUIT"] != nil { NSApp.terminate(nil) } else { await install(visible: given["CT_TRIAL_SHOWN"] != nil) }
            } catch { step = .failed(error.localizedDescription) }
        }
    }
    #endif
}
#endif
