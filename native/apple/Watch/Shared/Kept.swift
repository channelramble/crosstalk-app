import Foundation
import Security

/// One of the person's computers, as the iPhone introduced it: `id` is what it calls this watch, `key` its public key.
struct Computer: Codable, Equatable, Sendable, Identifiable {
    /// Its address in the tailnet. The watch can't use it: it's what the iPhone knows this computer by.
    let url: String
    var name: String
    let id: String
    let key: String
    /// The small entrance for this watch on the internet, while it's switched on there.
    var door: URL?
}

/// What the watch keeps: its key and the computers it knows. In the Keychain, which the app shares with its
/// complications and its notifications, never in a file.
struct Kept: Codable, Sendable {
    var key: WatchKey.Kept
    var computers: [Computer] = []
}

enum Shelf {
    /// The Keychain group of the app and its parts. Without one (a build without a team) each part is on its own.
    private static let group: String? = {
        guard let name = Bundle.main.object(forInfoDictionaryKey: "CTPushGroup") as? String, !name.isEmpty, !name.contains("$") else { return nil }
        return name
    }()

    private static func item(_ name: String) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "Crosstalk watch",
                                    kSecAttrAccount as String: name]
        if let group { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    static func read<T: Decodable>(_ name: String, as type: T.Type = T.self) -> T? {
        var query = item(name), found: CFTypeRef?
        query[kSecReturnData as String] = true
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    static func write(_ name: String, _ value: (some Encodable)?) {
        guard let value, let data = try? JSONEncoder().encode(value) else {
            SecItemDelete(item(name) as CFDictionary)
            return
        }
        let fields: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(item(name) as CFDictionary, fields as CFDictionary) == errSecItemNotFound {
            SecItemAdd(item(name).merging(fields) { _, new in new } as CFDictionary, nil)
        }
    }

    static var kept: Kept? {
        get { read("known") }
        set { write("known", newValue) }
    }
}
