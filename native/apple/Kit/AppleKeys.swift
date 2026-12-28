import CryptoKit
import Foundation
import Security

extension Data {
    var base64url: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    init?(base64url value: String) {
        let replaced = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        self.init(base64Encoded: replaced + String(repeating: "=", count: (4 - replaced.count % 4) % 4))
    }
}

/// Each paired hub has its own Web Push key. The notification extension never receives login tokens.
struct PushKey: Codable, Sendable {
    let machine: String
    private let privateKey: Data
    private let auth: Data

    init(machine: String) {
        self.machine = machine
        privateKey = P256.KeyAgreement.PrivateKey().rawRepresentation
        auth = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
    }

    func registration() throws -> [String: String] {
        let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: privateKey)
        return ["p256dh": key.publicKey.x963Representation.base64url, "auth": auth.base64url]
    }

    /// RFC 8291, one final aes128gcm record. CryptoKit checks the authentication tag before parsing.
    func decrypt(_ data: Data) throws -> Data {
        guard (103...4182).contains(data.count), data[16...20].elementsEqual([0, 0, 16, 0, 65]), data[21] == 4 else {
            throw CryptoKitError.incorrectParameterSize
        }
        let salt = data.prefix(16)
        let senderBytes = data.subdata(in: 21..<86)
        let sender = try P256.KeyAgreement.PublicKey(x963Representation: senderBytes)
        let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: privateKey)
        let info = Data("WebPush: info\0".utf8) + key.publicKey.x963Representation + senderBytes
        let material = try key.sharedSecretFromKeyAgreement(with: sender)
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: auth, sharedInfo: info, outputByteCount: 32)
        func derive(_ name: String, _ length: Int) -> SymmetricKey {
            HKDF<SHA256>.deriveKey(inputKeyMaterial: material, salt: salt, info: Data(("Content-Encoding: " + name + "\0").utf8),
                                   outputByteCount: length)
        }
        let nonce = try AES.GCM.Nonce(data: derive("nonce", 12).withUnsafeBytes { Data($0) })
        let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: data.dropFirst(86).dropLast(16), tag: data.suffix(16))
        var plain = try AES.GCM.open(box, using: derive("aes128gcm", 16))
        while plain.last == 0 { plain.removeLast() }
        guard plain.popLast() == 2 else { throw CryptoKitError.incorrectParameterSize }
        return plain
    }
}

#if os(iOS) || os(watchOS)
enum AppleKeys {
    static var group: String? {
        guard let name = Bundle.main.object(forInfoDictionaryKey: "CTPushGroup") as? String,
              !name.isEmpty, !name.contains("$") else { return nil }
        return name
    }

    private static func selector() -> [String: Any]? {
        guard let group else { return nil }
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "Crosstalk notification keys",
                kSecAttrAccount as String: "receivers", kSecAttrAccessGroup as String: group,
                kSecUseDataProtectionKeychain as String: true]
    }

    private static func load() -> [PushKey]? {
        guard var query = selector() else { return nil }
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode([PushKey].self, from: data)
    }

    static func open(_ token: String) -> (String, Data)? {
        guard token.utf8.count <= 6000, let record = Data(base64url: token), let keys = load() else { return nil }
        for key in keys {
            if let body = try? key.decrypt(record) { return (key.machine, body) }
        }
        return nil
    }

    #if !CT_NOTIFICATION_EXTENSION
    static func set(_ machine: String, enabled: Bool) -> PushKey? {
        guard var keys = load(), let query = selector() else { return nil }
        if enabled, let existing = keys.first(where: { $0.machine == machine }) { return existing }
        keys.removeAll { $0.machine == machine }
        if enabled { keys.append(PushKey(machine: machine)) }
        guard !keys.isEmpty else { SecItemDelete(query as CFDictionary); return nil }
        guard let data = try? JSONEncoder().encode(keys) else { return nil }
        let fields: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var result = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(query.merging(fields) { _, new in new } as CFDictionary, nil)
        }
        guard result == errSecSuccess, enabled else { return nil }
        return keys.last
    }
    #endif
}
#endif
