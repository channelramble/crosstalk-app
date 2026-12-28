import Foundation
import WebKit

/// Windows share one private WebKit profile and one credential store. They have independent navigation.
@MainActor final class Profile {
    static let app = Profile(data: .default(), storage: Keychain(), app: true)
    let production: Bool
    let names: NameCache
    let data: WKWebsiteDataStore
    let storage: any SessionStorage
    let windows = NSHashTable<Hub>.weakObjects()
    private(set) var clearing: Task<Void, Never>?

    init(data: WKWebsiteDataStore, storage: any SessionStorage, app: Bool = false) {
        production = app
        names = NameCache(persist: app)
        self.data = data
        self.storage = storage
    }

    func signOut() throws {
        if production { Notifications.shared.update(nil); Look.last = nil }
        names.clear()
        let pages = windows.allObjects
        for hub in pages { hub.forgetSession() }
        // Navigate away first so unloading pages cannot put the last draft back after the wipe.
        clearing = Task { [data] in
            for _ in 0..<100 {
                if !pages.contains(where: { $0.webView.isLoading }) { break }
                try? await Task.sleep(for: .milliseconds(20))
            }
            await data.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        }
        try storage.write(nil)
        #if os(iOS)
        if production { WatchLink.shared.machinesChanged() }
        #endif
    }
}

/// Test and offline example sessions never consult the system sign-in store.
final class MemoryStore: SessionStorage {
    var value: Session?
    func read() throws -> Session? { value }
    func write(_ session: Session?) throws { value = session }
}
