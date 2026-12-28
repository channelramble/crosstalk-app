import CryptoKit
import Foundation

/// Files to be opened are selected by this binary. The hub can only suggest a release tag.
struct AppUpdate: Sendable {
    static let keys = ["MCowBQYDK2VwAyEATsmjDiyf6XOvgvjT6pLBZPL6AuyohLDMFRG8cIEuVHI="]
    #if os(macOS)
    static let target = "macos"
    static let name = "Crosstalk-macos.zip"
    #else
    /// A build uploaded with Scripts/testflight.py gets its updates there. No release has a file for it.
    static let target = Bundle.main.object(forInfoDictionaryKey: "CTUpdates") as? String == "testflight"
        ? "testflight" : "ios-unsigned"
    static let name = "Crosstalk-ios-unsigned.ipa"
    #endif
    enum Failure: Error { case invalid }
    struct Asset: Decodable, Sendable {
        let name, sha256: String
        let size: Int
    }
    struct Metadata: Decodable {
        let version: String
        let files: [String: Asset]
    }
    let tag: String
    init?(_ tag: String) {
        guard tag.first == "v", Self.version(String(tag.dropFirst())) else { return nil }
        self.tag = tag
    }
    static func version(_ value: String) -> Bool {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 3 && parts.allSatisfy { part in
            (1...8).contains(part.utf8.count) && part.utf8.allSatisfy { (48...57).contains($0) } && (part.count == 1 || part.first != "0")
        }
    }
    static func allowed(_ url: URL?) -> Bool {
        guard let url, url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443, let host = url.host else { return false }
        return ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].contains(host)
    }
    static func digest(_ hash: SHA256.Digest) -> String {
        hash.map { String(format: "%02x", $0) }.joined()
    }
    static func verify(list: Data, signature: Data, json: Data, current: String, keys: [String] = keys) throws -> Asset {
        try newer(list: list, signature: signature, json: json, current: current, keys: keys).file
    }

    /// The release's app for this system and its version, when it's newer and all of it is signed for.
    static func newer(list: Data, signature: Data, json: Data, current: String,
                      keys: [String] = keys) throws -> (file: Asset, version: String) {
        guard let encoded = String(data: signature, encoding: .utf8),
              let sig = Data(base64Encoded: encoded.trimmingCharacters(in: .whitespacesAndNewlines)),
              keys.contains(where: {
                  guard let bytes = Data(base64Encoded: $0), bytes.count == 44,
                        let key = try? Curve25519.Signing.PublicKey(rawRepresentation: bytes.suffix(32)) else { return false }
                  return key.isValidSignature(sig, for: list)
              }), let sums = String(data: list, encoding: .utf8) else { throw Failure.invalid }
        func matches(_ filename: String, _ hash: String) -> Bool {
            let lines = sums.split(whereSeparator: \.isNewline).filter { $0.dropFirst(66) == filename }
            return lines.count == 1 && hash.count == 64 && lines[0] == hash + "  " + filename
        }
        guard matches("apps.json", digest(SHA256.hash(data: json))) else { throw Failure.invalid }
        let release = try JSONDecoder().decode(Metadata.self, from: json)
        guard version(release.version), version(current), current.compare(release.version, options: .numeric) == .orderedAscending,
              let file = release.files[target], file.name == name, (1...536870912).contains(file.size),
              matches(name, file.sha256) else { throw Failure.invalid }
        return (file, release.version)
    }

    private final class Redirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(AppUpdate.allowed(request.url) ? request : nil)
        }
    }

    /// The checked file, and the version of the app in it. A separate ephemeral client has no hub headers, cookies, or
    /// stored credentials.
    func fetch(current: String, to directory: URL, progress: ProgressCallback? = nil) async throws -> (URL, String) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 60
        let session = URLSession(configuration: config, delegate: Redirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        func fetch(_ name: String, maximum: Int, consume: (Data) throws -> Void) async throws -> Int {
            let url = URL(string: "https://github.com/channelramble/crosstalk-app/releases/download/" + tag + "/" + name)!
            let (stream, response) = try await session.bytes(from: url)
            guard Self.allowed(response.url), (response as? HTTPURLResponse)?.statusCode == 200,
                  response.expectedContentLength <= maximum else { throw Failure.invalid }
            var count = 0
            var block = Data()
            for try await byte in stream {
                count += 1
                guard count <= maximum else { throw Failure.invalid }
                block.append(byte)
                if block.count == 65536 {
                    try Task.checkCancellation()
                    try consume(block)
                    if name == Self.name, let progress {
                        await progress(Int64(count), Int64(maximum))
                    }
                    block.removeAll(keepingCapacity: true)
                }
            }
            if !block.isEmpty { try consume(block) }
            return count
        }
        func metadata(_ name: String, _ max: Int) async throws -> Data {
            var data = Data()
            _ = try await fetch(name, maximum: max) { data.append($0) }
            return data
        }
        let list = try await metadata("SHA256SUMS", 131072)
        let signature = try await metadata("SHA256SUMS.sig", 1024)
        let json = try await metadata("apps.json", 32768)
        let (asset, version) = try Self.newer(list: list, signature: signature, json: json, current: current)
        let destination = directory.appending(component: Self.name)
        try Data().write(to: destination, options: .withoutOverwriting)
        let file = try FileHandle(forWritingTo: destination)
        defer { try? file.close() }
        var hash = SHA256()
        let count = try await fetch(Self.name, maximum: asset.size) {
            try file.write(contentsOf: $0)
            hash.update(data: $0)
        }
        guard count == asset.size, Self.digest(hash.finalize()) == asset.sha256 else { throw Failure.invalid }
        try file.synchronize()
        return (destination, version)
    }
}
