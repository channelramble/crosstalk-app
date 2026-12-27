import Foundation
import CryptoKit

enum AppLink {
    case pair(Pairing)
    case room(id: String, machine: String)
    case compose

    static func failure(for url: URL) -> Pairing.Failure {
        let address: String?
        if url.scheme == "http" || url.scheme == "https" { address = url.absoluteString }
        else if url.scheme == "crosstalk", url.host == "pair" {
            address = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "url" })?.value
        } else { address = nil }
        if let address {
            do { _ = try Pairing(address: address, code: "") }
            catch Pairing.Failure.httpsRequired { return .httpsRequired }
            catch { return .incomplete }
        }
        return .incomplete
    }

    init?(_ url: URL) {
        guard url.user == nil, url.password == nil, url.port == nil || url.scheme != "crosstalk",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        if url.scheme == "https" || url.scheme == "http" {
            guard let pair = try? Pairing(address: url.absoluteString, code: "") else { return nil }
            self = .pair(pair)
            return
        }
        guard url.scheme == "crosstalk", let action = url.host else { return nil }
        let query = parts.queryItems ?? []
        switch action {
        case "pair":
            guard parts.path.isEmpty, query.count == 1, query[0].name == "url", let address = query[0].value,
                  Origin(address) != nil, let fragment = parts.fragment, fragment.hasPrefix("pair="),
                  let pair = try? Pairing(address: address, code: String(fragment.dropFirst(5))) else { return nil }
            self = .pair(pair)
        case "room":
            guard parts.path.hasPrefix("/"), parts.fragment == nil, !parts.percentEncodedPath.contains("%"),
                  query.isEmpty || (query.count == 1 && query[0].name == "machine") else { return nil }
            let id = String(parts.path.dropFirst())
            let machine = query.first?.value ?? ""
            guard safeIdentifier(id), machine.isEmpty || Origin(machine)?.string == machine else { return nil }
            self = .room(id: id, machine: machine)
        case "compose":
            guard parts.path.isEmpty, query.isEmpty, parts.fragment == nil else { return nil }
            self = .compose
        default: return nil
        }
    }
}

/// One delivery survives an interrupted attempt. A share staged by an
/// extension keeps its upload references beside the staged files until the
/// entire private handoff folder is removed. A transient Mac panel uses RAM.
@MainActor public final class DraftHandoff {
    public let id: UUID
    private let record: URL?
    private struct Uploads: Codable {
        let id: UUID
        let at: Date
        let binding: Data
        let files: [UploadedFile]
    }
    private var prepared: Uploads?

    public init(id: UUID = UUID(), stagedAt directory: URL? = nil) {
        self.id = id
        record = directory?.appending(component: ".uploaded")
    }

    // Do not put a token or local path in the shared inbox. An old pairing
    // at the same address and a different selection must both miss the cache.
    private func binding(on machine: Session.Machine, room: String, sources: [URL], files: [UploadedFile]) throws -> Data {
        var parts = [[id.uuidString, machine.url, machine.key, room]]
        for url in sources {
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let path = url.standardizedFileURL.path
            let stat = try FileManager.default.attributesOfItem(atPath: path)
            guard let inode = stat[.systemFileNumber] as? NSNumber,
                  let bytes = stat[.size] as? NSNumber, let changed = stat[.modificationDate] as? Date else {
                throw CocoaError(.fileReadUnknown)
            }
            parts.append([path, inode.stringValue, bytes.stringValue, String(changed.timeIntervalSinceReferenceDate.bitPattern)])
        }
        for file in files { parts.append([file.name, file.url, String(file.folder)]) }
        let key = SymmetricKey(data: Data(machine.token.utf8))
        return Data(HMAC<SHA256>.authenticationCode(for: try JSONEncoder().encode(parts), using: key))
    }

    func uploads(on machine: Session.Machine, room: String, sources: [URL]) -> [UploadedFile]? {
        if prepared == nil, let record, let data = try? Data(contentsOf: record) {
            prepared = try? JSONDecoder().decode(Uploads.self, from: data)
        }
        guard let prepared, prepared.id == id, prepared.at.timeIntervalSinceNow > -86400,
              prepared.files.count == sources.count,
              let expected = try? binding(on: machine, room: room, sources: sources, files: prepared.files),
              expected == prepared.binding,
              prepared.files.allSatisfy({ item in
                  item.url.hasPrefix("/api/rooms/" + room + "/uploads/") &&
                  FileRequest(url: machine.url + item.url, name: item.name)
                      .resolve(.save, session: Session(machines: [machine])) != nil
              }) else { return nil }
        return prepared.files
    }

    func remember(_ files: [UploadedFile], on machine: Session.Machine, room: String, sources: [URL]) throws {
        let signature = try binding(on: machine, room: room, sources: sources, files: files)
        let uploads = Uploads(id: id, at: Date(), binding: signature, files: files)
        if let record {
            let data = try JSONEncoder().encode(uploads)
            #if os(iOS)
            try data.write(to: record, options: [.atomic, .completeFileProtection])
            #else
            try data.write(to: record, options: .atomic)
            #endif
        }
        prepared = uploads
    }

    func messageID(for payload: [String: Any]) throws -> String {
        // A late receipt must not confirm an edit or a different destination.
        let canonical = try JSONSerialization.data(withJSONObject: payload, options: .sortedKeys)
        return Data(SHA256.hash(data: Data(id.uuidString.utf8) + canonical)).base64EncodedString()
    }
}

@MainActor struct IncomingDraft {
    let source: Origin?
    let handoff: DraftHandoff
    var id: UUID { handoff.id }
    let text: String
    let files: [URL]
    let room: String?
    let machine: String?
    let completion: (@MainActor (Bool) -> Void)?
}

struct UploadedFile: Codable, Sendable {
    let name, url: String
    let folder: Bool
    var fields: [String: Any] { ["name": name, "url": url, "folder": folder] }
}

struct FolderArchive {
    let directory: URL
    let file: URL

    static func prepare(_ source: URL) throws -> FolderArchive {
        let fm = FileManager.default
        let keys: [URLResourceKey] = [.isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey, .isPackageKey]
        guard source.isFileURL, try source.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false,
              let tree = fm.enumerator(at: source, includingPropertiesForKeys: keys, options: []) else {
            throw CocoaError(.fileReadUnsupportedScheme)
        }
        for case let url as URL in tree {
            try Task.checkCancellation()
            let values = try url.resourceValues(forKeys: Set(keys))
            guard values.isSymbolicLink == false, values.isRegularFile == true || values.isDirectory == true else {
                throw FileFailure("This folder contains a link or special file. Choose a folder of regular files.")
            }
        }
        let directory = URL.temporaryDirectory.appending(component: "Crosstalk-" + UUID().uuidString)
        try fm.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let destination = directory.appending(component: FileRequest.cleanName(source.lastPathComponent + ".zip"))
        // NSFileCoordinator supplies a system ZIP of the chosen folder for the duration of its callback.
        var coordination: NSError?
        var failure: Error?
        NSFileCoordinator().coordinate(readingItemAt: source, options: .forUploading, error: &coordination) { archive in
            do { try fm.copyItem(at: archive, to: destination) }
            catch { failure = error }
        }
        if let error = failure ?? coordination {
            try? fm.removeItem(at: directory)
            throw error
        }
        return FolderArchive(directory: directory, file: destination)
    }
}

extension Session.Machine {
    /// Only app-selected files enter this path. The web bridge cannot supply filesystem addresses.
    func upload(_ file: URL, room: String, progress: ProgressCallback? = nil) async throws -> UploadedFile {
        guard file.isFileURL, safeIdentifier(room) else { throw URLError(.badURL) }
        let scope = file.startAccessingSecurityScopedResource()
        defer { if scope { file.stopAccessingSecurityScopedResource() } }
        let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
        guard values.isSymbolicLink != true, values.isRegularFile == true || values.isDirectory == true else {
            throw URLError(.fileIsDirectory)
        }
        let archive = values.isDirectory == true ? try FolderArchive.prepare(file) : nil
        defer { if let archive { try? FileManager.default.removeItem(at: archive.directory) } }
        try Task.checkCancellation()
        let source = archive?.file ?? file
        if let size = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > FileTransfer.maximum {
            throw FileFailure.size
        }
        let raw = source.lastPathComponent
        let filename = FileRequest.cleanName(raw)
        guard let name = filename.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { throw URLError(.badURL) }
        let endpoint = "/api/rooms/" + room + "/uploads"
        var request = try request(endpoint + "?name=" + name, timeout: 120)
        request.httpMethod = "POST"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let client = URLSession(configuration: .ephemeral, delegate: FileTransfer(progress), delegateQueue: nil)
        defer { client.finishTasksAndInvalidate() }
        let (data, response) = try await client.upload(for: request, fromFile: source)
        guard let http = response as? HTTPURLResponse, http.url == request.url else { throw FileFailure.missing }
        guard (200...299).contains(http.statusCode) else {
            throw FileFailure.refused(status: http.statusCode, data: data, upload: true)
        }
        struct Uploaded: Decodable { let url: String }
        let attachment = try JSONDecoder().decode(Uploaded.self, from: data)
        let remote = FileRequest(url: url + attachment.url, name: filename)
        guard attachment.url.hasPrefix(endpoint + "/"), remote.resolve(.save, session: Session(machines: [self])) != nil
        else { throw URLError(.badServerResponse) }
        return UploadedFile(name: filename, url: attachment.url, folder: archive != nil)
    }
}
