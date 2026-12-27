import Foundation
import WebKit
import CryptoKit
#if os(macOS)
import AppKit
#endif

public enum ResourceAction: String, Sendable { case save, share, preview }

/// A file is temporary until a system picker copies it to a location the user chose.
@MainActor public final class SharedResource: Identifiable {
    public let id = UUID()
    public let url: URL
    public let action: ResourceAction
    private var temporaryDirectory: URL?
    private let verifiedHash: String?

    public var isMacUpdate: Bool { verifiedHash != nil && AppUpdate.target == "macos" }

    /// Only the native updater can construct this capability. A name alone never opens a download.
    public func matchesUpdate(_ copy: URL) -> Bool {
        guard isMacUpdate, let verifiedHash, copy.pathExtension.lowercased() == "zip",
              let data = try? Data(contentsOf: copy, options: .mappedIfSafe) else { return false }
        return AppUpdate.digest(SHA256.hash(data: data)) == verifiedHash
    }

    init(_ url: URL, action: ResourceAction, directory: URL? = nil, verifiedHash: String? = nil) {
        self.url = url
        self.action = action
        self.verifiedHash = verifiedHash
        temporaryDirectory = directory
    }

    public func finish() {
        if let temporaryDirectory { try? FileManager.default.removeItem(at: temporaryDirectory) }
        temporaryDirectory = nil
    }

    deinit {
        if let temporaryDirectory { try? FileManager.default.removeItem(at: temporaryDirectory) }
    }
}

extension Session.Machine {
    func request(_ path: String, timeout: Double = 30) throws -> URLRequest {
        guard path.hasPrefix("/api/"), let url = URL(string: url + path, encodingInvalidCharacters: false),
              url.absoluteString == self.url + path else { throw URLError(.badURL) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        return request
    }

    func api(_ method: String, _ path: String, body: Data? = nil, deadline: TimeInterval? = nil) async throws -> Data {
        var request = try request(path, timeout: deadline ?? 30)
        request.httpMethod = method
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let configuration = URLSessionConfiguration.ephemeral
        if let deadline { configuration.timeoutIntervalForResource = deadline }
        let client = URLSession(configuration: configuration, delegate: Pairing.NoRedirect(), delegateQueue: nil)
        defer { client.finishTasksAndInvalidate() }
        let (data, response) = try await client.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode), http.url == request.url
        else { throw URLError(.badServerResponse) }
        return data
    }
}

struct FileRequest: Decodable, Sendable {
    let url, name: String

    static let previews: Set<String> = [
        "pdf", "md", "txt", "csv", "png", "jpg", "jpeg", "gif", "heic", "webp",
        "mp4", "m4v", "mov", "mp3", "m4a", "aac", "wav", "aiff"
    ]

    static func safeName(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count < 240 && text.first != "." && text.last != "." &&
            text == text.trimmingCharacters(in: .whitespacesAndNewlines) &&
            text.rangeOfCharacter(from: CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:*?\"<>|"))) == nil
    }

    private static func reserved(_ text: String) -> Bool {
        text.range(of: #"^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)"#,
                   options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func cleanName(_ raw: String) -> String {
        let bad = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:*?\"<>|"))
        var text = raw.components(separatedBy: bad).joined(separator: "_")
        let edges = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "."))
        text = text.trimmingCharacters(in: edges)
        var size = 0
        let tail = text.reversed().prefix { character in
            size += String(character).utf8.count
            return size <= 220
        }
        text = String(tail.reversed()).trimmingCharacters(in: edges)
        if text.isEmpty { return "download" }
        if reserved(text) { text = "_" + text }
        if ["lnk", "desktop", "command", "url"].contains((text as NSString).pathExtension.lowercased()) {
            text += ".download"
        }
        return text
    }

    var canPreview: Bool {
        let safe = Self.cleanName(name)
        return !Self.reserved(name) && Self.safeName(safe) && Self.previews.contains((safe as NSString).pathExtension.lowercased())
    }

    /// Validate the complete raw path. A room link is text for a share sheet, never an authorized request.
    func resolve(_ action: ResourceAction, session: Session) -> (URL, Session.Machine?)? {
        guard url.utf8.count < 16384, !url.contains("\\"), let target = URL(string: url, encodingInvalidCharacters: false),
              target.absoluteString == url, let parts = URLComponents(url: target, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil,
              let machine = session.machines.first(where: { url.hasPrefix($0.url + "/") }) else { return nil }
        if action == .share, let room = parts.fragment, room.hasPrefix("/room/"),
           safeIdentifier(String(room.dropFirst(6))), url == machine.url + "/#" + room { return (target, nil) }
        guard parts.fragment == nil, action != .preview || canPreview else { return nil }
        let segments = parts.percentEncodedPath.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard segments.count >= 4, segments[0] == "api", safeIdentifier(segments[2]) else { return nil }
        func segment(_ value: String) -> Bool {
            guard let decoded = value.removingPercentEncoding, !decoded.isEmpty, decoded != ".", decoded != "..",
                  !decoded.contains("/"), !decoded.contains("\\"),
                  decoded.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
            // A percent in a name is valid. A second encoded separator is not.
            return decoded.range(of: #"%(?:2f|5c|2e|00)"#, options: [.regularExpression, .caseInsensitive]) == nil
        }
        func query(_ key: String) -> Bool {
            guard let items = parts.queryItems, items.count == 1, items[0].name == key, let value = items[0].value else { return false }
            return !value.isEmpty && value.rangeOfCharacter(from: .controlCharacters) == nil
        }
        switch (segments[1], segments[3], segments.count) {
        case ("rooms", "uploads", 5) where segment(segments[4]) && parts.query == nil,
             ("chats", "export.md", 4) where parts.query == nil,
             ("rooms", "files", 4) where query("path"),
             ("rooms", "folders", 6) where segment(segments[4]) && segment(segments[5]) && query("file"):
            return (target, machine)
        default: return nil
        }
    }

    @MainActor func load(_ action: ResourceAction, session: Session,
                         progress: ProgressCallback? = nil) async throws -> SharedResource {
        if action == .preview && !canPreview { throw FileFailure.preview }
        guard let (url, source) = resolve(action, session: session) else { throw URLError(.badURL) }
        guard let source else { return SharedResource(url, action: .share) }
        let request = try source.request(String(url.absoluteString.dropFirst(source.url.count)), timeout: 120)
        let observer = FileTransfer(progress)
        let client = URLSession(configuration: .ephemeral, delegate: observer, delegateQueue: nil)
        defer { client.finishTasksAndInvalidate() }
        let download: URL, response: URLResponse
        do { (download, response) = try await client.download(for: request) }
        catch { if observer.exceeded { throw FileFailure.size }; throw error }
        defer { try? FileManager.default.removeItem(at: download) }
        if response.expectedContentLength > FileTransfer.maximum ||
            ((try? download.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) > FileTransfer.maximum { throw FileFailure.size }
        guard let http = response as? HTTPURLResponse, http.url == url,
              let size = try download.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw FileFailure.missing }
        guard http.statusCode == 200 else {
            let data = size <= 64 * 1024 ? (try? Data(contentsOf: download)) : nil
            throw FileFailure.refused(status: http.statusCode, data: data ?? Data(), upload: false)
        }
        try Task.checkCancellation()
        let dir = URL.temporaryDirectory.appending(component: "Crosstalk-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let result = SharedResource(dir.appending(component: Self.cleanName(name)), action: action, directory: dir)
        try FileManager.default.moveItem(at: download, to: result.url)
        return result
    }
}

extension Hub {
    #if os(macOS)
    public func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                        initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        guard validSource(webView, frame: frame), let window = webView.window else { return nil }
        let picker = NSOpenPanel()
        picker.canChooseFiles = true
        picker.canChooseDirectories = parameters.allowsDirectories
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        let result = await picker.beginSheetModal(for: window)
        return result == .OK && validSource(webView, frame: frame) ? picker.urls : nil
    }
    #endif

    public func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                        initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        guard validSource(webView, frame: frame), frame.securityOrigin.host == origin.host,
              frame.securityOrigin.port == origin.port, frame.securityOrigin.protocol == origin.protocol else { return .deny }
        return .prompt
    }
}
