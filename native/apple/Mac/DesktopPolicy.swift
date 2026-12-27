import CryptoKit
import Foundation

struct ChatTarget: Hashable, Sendable {
    let room: String
    let machine: String

    // Scene state and defaults must not duplicate the address book or reveal chat names.
    var bookmark: String {
        SHA256.hash(data: Data((machine + "\u{0}" + room).utf8)).withUnsafeBytes { Data($0).base64EncodedString() }
    }
}

final class LocalHub: NSObject, URLSessionTaskDelegate {
    static let address = "http://127.0.0.1:7420"

    static func reachable() async -> Bool {
        guard let url = URL(string: address + "/api/health") else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 2
        let session = URLSession(configuration: config, delegate: LocalHub(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (bytes, response) = try await session.bytes(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url else { return false }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 4096 else { return false }
                data.append(byte)
            }
            return isCrosstalk(data)
        } catch { return false }
    }

    static func isCrosstalk(_ data: Data) -> Bool {
        struct Health: Decodable { let ok: Bool; let name: String }
        guard let health = try? JSONDecoder().decode(Health.self, from: data) else { return false }
        return health.ok && health.name == "crosstalk"
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
