import CryptoKit
import Foundation

/// The watch's half of hub/src/watchSeal.ts: what it asks passes through others on its way (the iPhone beside it, or an
/// address the whole internet can reach), so it's sealed with keys only this watch and the person's computer can work out.
/// Both are tested with native/protocol/fixtures/seal.json.
struct Seal: Sendable {
    struct Envelope: Codable, Equatable, Sendable {
        var v = 1
        let id: String
        let at: Int64
        let iv, box: String

        fileprivate var bound: Data { Data("\(id)\n\(at)".utf8) }
        fileprivate var answerBound: Data { bound + Data("\n\(iv)".utf8) }
    }
    struct Answer: Codable, Sendable { let iv, box: String }
    enum Broken: Error { case box }

    private let id: String
    private let ask, answer: SymmetricKey

    /// `id`: what the computer calls this watch. `computer`: the computer's public key.
    init(id: String, secret: WatchKey, computer: String) throws {
        guard let raw = Data(base64url: computer) else { throw Broken.box }
        let agreed = try secret.agree(with: P256.KeyAgreement.PublicKey(x963Representation: raw))
        let salt = secret.publicKey + raw
        func key(_ use: String) -> SymmetricKey {
            agreed.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: Data("crosstalk watch 1 \(use)".utf8), outputByteCount: 32)
        }
        self.id = id
        ask = key("ask")
        answer = key("answer")
    }

    func seal(_ value: Data, at: Date) throws -> Envelope {
        let nonce = AES.GCM.Nonce(), at = Int64(at.timeIntervalSince1970 * 1000)
        let bound = Envelope(id: id, at: at, iv: "", box: "").bound
        let sealed = try AES.GCM.seal((value as NSData).compressed(using: .zlib) as Data, using: ask, nonce: nonce, authenticating: bound)
        return Envelope(id: id, at: at, iv: nonce.withUnsafeBytes { Data($0) }.base64url, box: (sealed.ciphertext + sealed.tag).base64url)
    }

    /// Opens only what the computer answered to this one request.
    func open(_ reply: Answer, to asked: Envelope) throws -> Data {
        try Self.open(reply.box, iv: reply.iv, key: answer, bound: asked.answerBound)
    }

    /// For the tests: what the computer reads.
    func opened(_ asked: Envelope) throws -> Data { try Self.open(asked.box, iv: asked.iv, key: ask, bound: asked.bound) }

    private static func open(_ box: String, iv: String, key: SymmetricKey, bound: Data) throws -> Data {
        guard let box = Data(base64url: box), let iv = Data(base64url: iv), box.count > 16 else { throw Broken.box }
        let sealed = try AES.GCM.SealedBox(nonce: .init(data: iv), ciphertext: box.dropLast(16), tag: box.suffix(16))
        return try (AES.GCM.open(sealed, using: key, authenticating: bound) as NSData).decompressed(using: .zlib) as Data
    }
}

/// This watch's own key. It's made here and stays here: in the Secure Enclave, where there is one.
enum WatchKey: Sendable {
    case enclave(SecureEnclave.P256.KeyAgreement.PrivateKey)
    case plain(P256.KeyAgreement.PrivateKey)

    init() throws {
        if SecureEnclave.isAvailable,
           let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil),
           let key = try? SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access) {
            self = .enclave(key)
        } else { self = .plain(.init()) }
    }

    /// What's kept of it: for the enclave's, only a note that nothing but this watch's enclave can use.
    struct Kept: Codable { let enclave: Bool; let data: Data }
    init(_ kept: Kept) throws {
        self = kept.enclave ? .enclave(try .init(dataRepresentation: kept.data)) : .plain(try .init(rawRepresentation: kept.data))
    }
    var kept: Kept {
        switch self {
        case .enclave(let key): Kept(enclave: true, data: key.dataRepresentation)
        case .plain(let key): Kept(enclave: false, data: key.rawRepresentation)
        }
    }

    var publicKey: Data {
        switch self {
        case .enclave(let key): key.publicKey.x963Representation
        case .plain(let key): key.publicKey.x963Representation
        }
    }
    func agree(with other: P256.KeyAgreement.PublicKey) throws -> SharedSecret {
        switch self {
        case .enclave(let key): try key.sharedSecretFromKeyAgreement(with: other)
        case .plain(let key): try key.sharedSecretFromKeyAgreement(with: other)
        }
    }
}
