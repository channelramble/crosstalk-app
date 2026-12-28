import Foundation
import Security

/// The canonical web origin. Never accept paths, user info or clever URL spellings as an address.
struct Origin: Equatable, Sendable {
    let scheme: String
    let host: String
    let port: Int
    var standardPort: Int { scheme == "https" ? 443 : 80 }
    var string: String {
        let authority = host.contains(":") ? "[\(host)]" : host
        return "\(scheme)://\(authority)" + (port == standardPort ? "" : ":\(port)")
    }

    init?(_ address: String) {
        guard !address.contains("\\"), !address.contains("%"),
              let url = URLComponents(string: address),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path == "" || url.path == "/",
              let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = url.url?.host()?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]")),
              !host.isEmpty, !host.hasSuffix("."), !host.contains(" ") else { return nil }
        self.host = host
        self.scheme = scheme
        self.port = url.port ?? (scheme == "https" ? 443 : 80)
        guard (1...65535).contains(port), scheme == "https" || Self.local(host) else { return nil }
    }

    private static func local(_ host: String) -> Bool {
        if host.contains(":") {
            var address = in6_addr()
            guard inet_pton(AF_INET6, host, &address) == 1 else { return false }
            return withUnsafeBytes(of: address) { bytes in
                (bytes.dropLast().allSatisfy { $0 == 0 } && bytes.last == 1)
                    || (bytes[0] == 0xfe && bytes[1] & 0xc0 == 0x80)
                    || (bytes[0] & 0xfe == 0xfc)
            }
        }
        if !host.contains(".") {
            // Browsers interpret numeric and hexadecimal single labels as IPv4.
            return !host.hasPrefix("0x") && host.contains(where: { $0.isLetter })
        }
        if host.hasSuffix(".local") { return true }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        let octets = labels.compactMap { UInt8($0) }
        guard labels.count == 4, octets.map({ String($0) }) == labels.map(String.init) else { return false }
        let a = octets[0], b = octets[1]
        return a == 127 || a == 10 || (a == 172 && (16...31).contains(b))
            || (a == 192 && b == 168) || (a == 169 && b == 254)
    }

    func matches(scheme: String, host: String, port: Int, mainFrame: Bool) -> Bool {
        mainFrame && scheme.lowercased() == self.scheme
            && host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]")) == self.host
            && (port == 0 ? standardPort : port) == self.port
    }

    func permits(_ url: URL) -> Bool {
        guard url.user == nil, url.password == nil, url.port != 0, let host = url.host, let scheme = url.scheme else { return false }
        // The app changes screens through fragments. Never inject the session into an attachment.
        return (url.path.isEmpty || url.path == "/") && url.query == nil
            && matches(scheme: scheme, host: host, port: url.port ?? 0, mainFrame: true)
    }

    static func external(_ url: URL) -> Bool {
        guard url.user == nil, url.password == nil else { return false }
        switch url.scheme?.lowercased() {
        case "http", "https": return !(url.host ?? "").isEmpty
        case "mailto", "tel": return url.host == nil && !url.path.isEmpty
        default: return false
        }
    }
}

struct Pairing {
    let origin: Origin
    let code: String

    init(address: String, code: String) throws {
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !address.isEmpty else { throw Failure.address }
        var entered = code
        var url = address
        if !url.contains("://") {
            let address = String(url.prefix { $0 != "#" })
            url = (Origin("http://" + address) != nil ? "http://" : "https://") + url
        }
        if let index = url.firstIndex(of: "#") {
            let fragment = url[url.index(after: index)...]
            if fragment.hasPrefix("pair=") {
                if entered.isEmpty { entered = String(fragment.dropFirst(5)) }
            } else if !fragment.hasPrefix("/") { throw Failure.address }
            url = String(url[..<index])
        }
        guard let origin = Origin(url) else {
            if url.lowercased().hasPrefix("http://") { throw Failure.httpsRequired }
            throw Failure.address
        }
        let compact = entered.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard compact.count == 8, compact.allSatisfy({ $0.isASCII && ($0.isNumber || $0.isLetter) }) else {
            throw address.contains("#pair=") ? Failure.incomplete : Failure.code
        }
        self.origin = origin
        self.code = compact
    }

    enum Failure: LocalizedError, Equatable {
        case address, code, invalid, unavailable, storage, httpsRequired, certificate, incomplete

        case response(status: Int, message: String)

        var rejected: Bool {
            if case .response(let status, _) = self { return status == 401 }
            return self == .invalid
        }

        var errorDescription: String? {
            switch self {
            case .response(_, let message): message
            case .httpsRequired: "This address requires HTTPS. Use the secure address shown on your computer."
            case .certificate: "Check this device’s date and the security certificate on your computer."
            case .incomplete: "This pairing link isn’t complete. Copy it again."
            case .address: "Enter your computer’s HTTPS address or a local network address."
            case .code: "Enter the eight characters in your pairing code."
            case .invalid: "The code expired or wasn’t accepted. Make a new code and try again."
            case .unavailable: "Couldn’t reach Crosstalk. Check the address and connection. On your home network, allow Local Network access in Settings."
            case .storage:
                #if os(macOS)
                "Couldn’t save your sign-in in Keychain. Try again and choose Always Allow."
                #else
                "Couldn’t save your sign-in. Unlock your device and try again."
                #endif
            }
        }
    }

    /// Keep the one-time code at the chosen host, even on a redirect. Use the system's normal trust checks.
    final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    static func error(for cause: Error) -> Failure {
        switch (cause as? URLError)?.code {
        case .appTransportSecurityRequiresSecureConnection: .httpsRequired
        case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
             .serverCertificateUntrusted, .serverCertificateHasUnknownRoot: .certificate
        default: .unavailable
        }
    }

    static func message(in data: Data) -> String? {
        struct Body: Decodable { let error: String }
        guard data.count <= 64 * 1024,
              let text = try? JSONDecoder().decode(Body.self, from: data).error.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return nil }
        return String(text.prefix(500))
    }

    static func responseError(status: Int, data: Data = Data()) -> Failure {
        if let message = message(in: data) { return .response(status: status, message: message) }
        if status == 421, data.count <= 2048,
           let explanation = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !explanation.isEmpty, !explanation.contains("<"), !explanation.hasPrefix("{"),
           explanation.rangeOfCharacter(from: .controlCharacters) == nil {
            return .response(status: status, message: explanation)
        }
        let message = [502, 503].contains(status) ? "Crosstalk isn’t running on this computer."
            : "The computer returned an unexpected response (HTTP \(status)). Check its address."
        return .response(status: status, message: message)
    }

    func connect(device: String) async throws -> Session {
        guard let url = URL(string: origin.string + "/api/pair") else { throw Failure.address }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        #if os(iOS)
        let platform = "iOS app"
        #else
        let platform = "Mac app"
        #endif
        request.httpBody = try JSONEncoder().encode(["name": device, "platform": platform, "code": code])
        let client = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
        defer { client.finishTasksAndInvalidate() }
        let data: Data, response: URLResponse
        do { (data, response) = try await client.data(for: request) }
        catch { throw Self.error(for: error) }
        guard let http = response as? HTTPURLResponse, http.url == url else { throw Failure.unavailable }
        guard http.statusCode == 200 else {
            if http.statusCode == 401, Self.message(in: data) == nil { throw Failure.invalid }
            throw Self.responseError(status: http.statusCode, data: data)
        }
        struct Reply: Decodable { let token: String }
        guard let result = try? JSONDecoder().decode(Reply.self, from: data),
              !result.token.isEmpty else { throw Self.responseError(status: http.statusCode) }
        return Session(machines: [.init(key: "", name: device, url: origin.string, token: result.token, home: true)])
    }
}

extension Session {
    func keepingPeers(from previous: Session?, at origin: Origin) -> Session? {
        guard machines.count == 1 else { return nil }
        var result = self
        result.machines += previous?.machines.filter { !$0.home } ?? []
        return result.valid(for: origin) ? result : nil
    }

    func valid(for origin: Origin) -> Bool {
        guard ended == nil, machines.filter(\.home).count == 1, let home, home.key.isEmpty, home.url == origin.string,
              Set(machines.map(\.key)).count == machines.count else { return false }
        return machines.allSatisfy { machine in
            Origin(machine.url)?.string == machine.url
                && (machine.home || (machine.key == machine.url && machine.url != origin.string))
                && !machine.token.isEmpty && machine.token.utf8.count <= 4096
                && !machine.token.contains(where: { $0.isWhitespace || $0.isNewline })
        }
    }
}

protocol SessionStorage {
    func read() throws -> Session?
    func write(_ session: Session?) throws
}

/// This client's private Keychain item. Neither the address nor the token appears in its metadata.
struct Keychain: SessionStorage {
    #if os(macOS)
    // An app without a developer team can't use the data protection keychain. In the old one only the program that put an
    // item in reads it without a question, and to macOS each version of such an app is another program. So each version
    // has an item of its own: SelfUpdate lets the new one put in its own, and the one before can still read its own if it
    // has to come back.
    private static let account = "paired-" + (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")
    #else
    private static let account = "paired"
    #endif

    private var every: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "app.crosstalk") + ".session"]
    }
    private func selector(_ account: String = Self.account) -> [String: Any] {
        var query = every
        query[kSecAttrAccount as String] = account
        #if os(iOS)
        query[kSecUseDataProtectionKeychain as String] = true
        #endif
        return query
    }

    func read() throws -> Session? {
        #if os(macOS)
        if let own = try read(Self.account) { return own }
        // From a version that was replaced by hand: macOS asks for this one, once.
        guard let earlier = others().first, let session = try read(earlier) else { return nil }
        try write(session)
        return session
        #else
        let session = try read(Self.account)
        #if os(iOS)
        // Migrate existing installations on the first successful, unlocked read.
        if session != nil {
            let attributes = [kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
            _ = SecItemUpdate(selector() as CFDictionary, attributes as CFDictionary)
        }
        #endif
        return session
        #endif
    }

    private func read(_ account: String) throws -> Session? {
        var query = selector(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw Pairing.Failure.storage }
        return try JSONDecoder().decode(Session.self, from: data)
    }

    func write(_ session: Session?) throws {
        if let session { try put(session) } else { try delete(Self.account) }
        #if os(macOS)
        try tidy()
        #endif
    }

    private func put(_ session: Session) throws {
        var fields: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(session)]
        #if os(iOS)
        fields[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        #endif
        var status = SecItemUpdate(selector() as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(selector().merging(fields) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Pairing.Failure.storage }
    }

    private func delete(_ account: String) throws {
        let status = SecItemDelete(selector(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Pairing.Failure.storage }
    }

    #if os(macOS)
    /// The items of other versions, the newest first. Their names only, so macOS asks nothing.
    private func others() -> [String] {
        var query = every
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var items: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &items) == errSecSuccess, let found = items as? [[String: Any]] else { return [] }
        func changed(_ item: [String: Any]) -> Date { item[kSecAttrModificationDate as String] as? Date ?? .distantPast }
        return found.sorted { changed($0) > changed($1) }.compactMap { $0[kSecAttrAccount as String] as? String }.filter { $0 != Self.account }
    }

    /// What other versions of the app left. Once this one is up, nothing goes back to them.
    func tidy() throws { for account in others() { try delete(account) } }

    /// The sign-in as another version of the app takes it over, and that version putting it in for itself.
    func handed() -> Data? { (try? read()).flatMap { try? JSONEncoder().encode($0) } }
    func take(_ data: Data) throws { try put(JSONDecoder().decode(Session.self, from: data)) }
    #endif
}
